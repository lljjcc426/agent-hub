import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { spawn } from 'node:child_process'
import type { JsonObject, ModelUsage, ToolContext } from '../contracts/index.js'
import { ToolNotExecutedError } from '../contracts/errors.js'
import { modelUsage } from '../contracts/usage.js'

export type ExternalGrant = 'prompt-only' | 'codex-native-read-only'
export interface ExternalRequest {
  context: ToolContext
  /** Host-selected account and permission revision. */
  scopeKey: string
  grant: ExternalGrant
  prompt: string
  /** Opaque Harness session returned to the same owner on a previous turn. */
  session?: string
}
export interface ExternalResult {
  session: string
  output: string
  /** As emitted by the CLI. Some versions report cumulative counters after resume. */
  nativeUsage?: ModelUsage
}
export interface ExternalExecutor {
  readonly id: string
  readonly capabilities: {
    grant: ExternalGrant
    resume: true
    perToolReceipts: false
    hardInferenceBudget: false
  }
  run(request: ExternalRequest): Promise<ExternalResult>
}
export interface NativeExecutorOptions {
  kind: 'codex' | 'claude'
  model: string
  /** Host-owned private directory for this executable's sessions and replay receipts. */
  stateDir: string
  executable?: string
  /** Explicit environment for the native process. Ambient account keys are not inherited. */
  env?: Readonly<Record<string, string>>
  /** Optional Responses-compatible endpoint for Codex (e.g. local llama.cpp). */
  baseUrl?: string
  timeoutMs?: number
}

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu
const digest = (...values: unknown[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex')
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'
const nativeOutputLimit = 4 * 1024 * 1024

async function readRecord(path: string) {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as JsonObject
  } catch (error) {
    if (missing(error)) return undefined
    throw error
  }
}
async function replaceRecord(path: string, record: unknown) {
  const temp = path + '.' + randomUUID()
  try {
    await writeFile(temp, JSON.stringify(record), { flag: 'wx', mode: 0o600, flush: true })
    await rename(temp, path)
  } finally {
    await unlink(temp).catch((error) => {
      if (!missing(error)) throw error
    })
  }
}

function runProcess(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  prompt: string,
  signal: AbortSignal,
): Promise<string> {
  if (signal.aborted) throw new ToolNotExecutedError('Native executor cancelled before dispatch')
  return new Promise((resolve, reject) => {
    const grouped = process.platform !== 'win32'
    const child = spawn(command, args, {
      cwd,
      env,
      shell: false,
      detached: grouped,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const output: Buffer[] = []
    let bytes = 0,
      failure: Error | undefined,
      force: ReturnType<typeof setTimeout> | undefined
    function kill(groupSignal: NodeJS.Signals) {
      if (!child.pid) return
      try {
        if (grouped) process.kill(-child.pid, groupSignal)
        else child.kill(groupSignal)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH')
          failure ??= new Error('Unable to terminate native executor')
      }
    }
    function stop(reason: Error) {
      if (failure) return
      failure = reason
      kill('SIGTERM')
      force = setTimeout(() => kill('SIGKILL'), 1000).unref()
    }
    const abort = () => stop(new Error('Native executor interrupted'))
    signal.addEventListener('abort', abort, { once: true })
    child.once('spawn', () => {
      if (signal.aborted) {
        abort()
        kill('SIGTERM')
      }
    })
    child.once('error', (error) => {
      failure ??= child.pid ? error : new ToolNotExecutedError('Native CLI could not start')
    })
    child.stdin.on('error', (error) => stop(error))
    child.stdout.on('data', (part: Buffer) => {
      bytes += part.length
      if (bytes > nativeOutputLimit) stop(new Error('Native executor output exceeds the limit'))
      else output.push(part)
    })
    child.once('close', (code, terminated) => {
      signal.removeEventListener('abort', abort)
      clearTimeout(force)
      if (failure && grouped) kill('SIGKILL')
      if (failure || code !== 0 || terminated) reject(failure ?? new Error('Native executor failed'))
      else resolve(Buffer.concat(output).toString('utf8'))
    })
    child.stdin.end(prompt)
  })
}

function finalResult(kind: NativeExecutorOptions['kind'], stdout: string) {
  const rows =
    kind === 'claude'
      ? [JSON.parse(stdout)]
      : stdout
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => JSON.parse(line))
  let nativeId = '',
    output = '',
    completed = false,
    usage: ModelUsage | undefined
  if (kind === 'claude') {
    const row = rows[0]
    if (row.type !== 'result' || row.subtype !== 'success' || row.is_error || typeof row.result !== 'string')
      throw new Error('Incomplete Claude CLI result')
    nativeId = row.session_id
    output = row.result
    completed = true
    const u = row.usage
    if (u)
      usage = modelUsage({
        inputTokens: u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
        outputTokens: u.output_tokens,
        cachedInputTokens: u.cache_read_input_tokens,
      })
  } else {
    for (const row of rows) {
      if (row.type === 'error' || row.type === 'turn.failed') throw new Error('Codex CLI turn failed')
      if (row.type === 'thread.started') nativeId = row.thread_id
      if (row.type === 'item.completed' && row.item?.type === 'agent_message') output = row.item.text
      if (row.type === 'turn.completed') {
        completed = true
        const u = row.usage
        if (u)
          usage = modelUsage({
            inputTokens: u.input_tokens,
            outputTokens: u.output_tokens,
            cachedInputTokens: u.cached_input_tokens,
          })
      }
    }
  }
  if (!completed || !uuid.test(nativeId) || typeof output !== 'string' || !output.trim())
    throw new Error('Native CLI returned no confirmed answer or session')
  return { nativeId, output, ...(usage && { nativeUsage: usage }) }
}

function argumentsFor(options: NativeExecutorOptions, session: string | undefined) {
  if (options.kind === 'claude') {
    return [
      '--bare',
      '-p',
      '--output-format',
      'json',
      '--strict-mcp-config',
      '--mcp-config',
      '{"mcpServers":{}}',
      '--tools',
      '',
      '--disallowedTools',
      'mcp__*',
      '--permission-mode',
      'dontAsk',
      '--model',
      options.model,
      ...(session ? ['--resume', session] : []),
    ]
  }
  const args = [
    'exec',
    '--json',
    '--skip-git-repo-check',
    '--ignore-user-config',
    '--ignore-rules',
    '-s',
    'read-only',
    '-c',
    'approval_policy="never"',
    '-c',
    'agents.enabled=false',
    '-c',
    'web_search="disabled"',
    '--disable',
    'apps',
    '--disable',
    'plugins',
    '--disable',
    'hooks',
    '--disable',
    'multi_agent_v2',
    '-c',
    'mcp_servers={}',
    '-m',
    options.model,
  ]
  if (options.baseUrl) {
    args.push(
      '-c',
      'model_provider="harness_native"',
      '-c',
      'model_providers.harness_native.name="Harness Native"',
      '-c',
      'model_providers.harness_native.wire_api="responses"',
      '-c',
      'model_providers.harness_native.supports_websockets=false',
      '-c',
      'model_providers.harness_native.requires_openai_auth=false',
      '-c',
      'model_providers.harness_native.base_url=' + JSON.stringify(options.baseUrl),
    )
    if (options.env?.HARNESS_NATIVE_API_KEY)
      args.push('-c', 'model_providers.harness_native.env_key="HARNESS_NATIVE_API_KEY"')
  }
  args.push(...(session ? ['resume', session, '-'] : ['-']))
  return args
}

/** The external process owns its entire turn. Its local transcript, grants and budget are separate from a model step. */
export function createNativeExecutor(options: NativeExecutorOptions): ExternalExecutor {
  if (!['codex', 'claude'].includes(options.kind) || !options.model?.trim() || !isAbsolute(options.stateDir))
    throw new Error('Invalid native executor configuration')
  const timeout = options.timeoutMs ?? 180_000
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 3_600_000)
    throw new Error('Invalid native executor timeout')
  if (options.baseUrl) {
    const url = new URL(options.baseUrl)
    if (
      options.kind !== 'codex' ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !(
        url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
      )
    ) {
      throw new Error('Invalid native model endpoint')
    }
  }
  // Pin the host configuration before any run. Callers cannot mutate another task's endpoint or credentials.
  options = { ...options, env: { ...options.env } }
  const id =
    options.kind +
    ':' +
    digest(options.model, options.executable ?? options.kind, options.baseUrl ?? '', options.stateDir)
  const grant = options.kind === 'codex' ? 'codex-native-read-only' : 'prompt-only'
  return {
    id,
    capabilities: { grant, resume: true, perToolReceipts: false, hardInferenceBudget: false },
    async run(request) {
      const { context, scopeKey, prompt, session } = request
      if (request.grant !== grant)
        throw new ToolNotExecutedError('The native executor cannot enforce the requested grant')
      if (
        !scopeKey.trim() ||
        !context.principal ||
        !context.runId ||
        !context.taskId ||
        !context.operationId ||
        typeof prompt !== 'string' ||
        !prompt.trim() ||
        Buffer.byteLength(prompt) > 128 * 1024 ||
        (session !== undefined && !uuid.test(session))
      ) {
        throw new ToolNotExecutedError('Invalid native execution binding or prompt')
      }
      if (context.signal.aborted) throw new ToolNotExecutedError('Native executor cancelled before dispatch')
      const root = join(
        options.stateDir,
        digest(id, context.principal, scopeKey, context.runId, context.taskId),
      )
      await mkdir(root, { recursive: true, mode: 0o700 })
      const op = join(root, 'operation-' + digest(context.operationId))
      const fingerprint = digest(prompt, session ?? null, grant)
      const prior = await readRecord(op)
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          throw new ToolNotExecutedError('Native operation identity conflicts with prior input')
        if (prior.result) return prior.result as unknown as ExternalResult
        throw new Error('Native operation has no confirmed result; inspect its session before retrying')
      }
      const handle = session ?? randomUUID()
      const state = join(root, 'session-' + handle)
      const saved = session ? await readRecord(state) : undefined
      if (session && (!saved || typeof saved.nativeId !== 'string' || !uuid.test(saved.nativeId)))
        throw new ToolNotExecutedError('Native session outside the current grant')
      let lock
      try {
        lock = await open(state + '.lock', 'wx', 0o600)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST')
          throw new ToolNotExecutedError('Native session is already active or needs reconciliation')
        throw error
      }
      let dispatched = false
      let confirmed = false
      try {
        const directory = join(root, 'cwd')
        await mkdir(directory, { recursive: true, mode: 0o700 })
        const nativeState = join(root, 'native')
        await mkdir(nativeState, { recursive: true, mode: 0o700 })
        const env: NodeJS.ProcessEnv = {
          PATH: process.env.PATH,
          ...options.env,
          ...(options.kind === 'codex' ? { CODEX_HOME: nativeState } : { CLAUDE_CONFIG_DIR: nativeState }),
        }
        // Reserve before dispatch. A crash (even between native success and acknowledgement) leaves this operation held.
        await writeFile(op, JSON.stringify({ fingerprint, session: handle }), {
          flag: 'wx',
          mode: 0o600,
          flush: true,
        })
        dispatched = true
        const signal = AbortSignal.any([context.signal, AbortSignal.timeout(timeout)])
        const stdout = await runProcess(
          options.executable ?? options.kind,
          argumentsFor(options, saved?.nativeId as string | undefined),
          directory,
          env,
          prompt,
          signal,
        )
        const { nativeId, ...answer } = finalResult(options.kind, stdout)
        if (saved && nativeId !== saved.nativeId) throw new Error('Native CLI resumed a different session')
        await replaceRecord(state, { nativeId })
        const result = { session: handle, ...answer }
        await replaceRecord(op, { fingerprint, result })
        confirmed = true
        return result
      } catch (error) {
        if (dispatched && error instanceof ToolNotExecutedError) {
          await unlink(op)
          dispatched = false
        }
        throw error
      } finally {
        await lock.close()
        // After an ambiguous dispatch even a fresh operation must wait for reconciliation.
        // The native transcript may already contain a turn that this process did not acknowledge.
        if (!dispatched || confirmed) await unlink(state + '.lock')
      }
    },
  }
}
