import { utf8TokenUpperBound } from '../providers/capacity.js'
import { loadConnectorProfile } from './connector-profile.js'
import { randomUUID } from 'node:crypto'
import { lstat, realpath, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { localCommands } from '../executors/local-commands.js'
import { createPublicTestCommand } from '../executors/public-test-command.js'
import { createWorkingTreeSnapshot } from '../environments/working-tree.js'
import type { RepositoryRepairPolicy } from '../contracts/index.js'
import { createWorkspace } from '../environments/workspace.js'
import { createModelProvider, defaultModelBaseUrl, parseModelProtocol } from '../providers/model-provider.js'
import { capabilities, wireEvent } from '../contracts/protocol.js'
import { meteredProvider } from '../providers/metered.js'
import { runMetrics } from '../runtime/metrics.js'
import { subscribeRun } from '../runtime/subscribe.js'
import { runHarness } from '../runtime/run.js'
import { SqliteRunStore } from '../storage/sqlite.js'
import { remoteWorkspaceProtocol } from '../remote/workspace-profile.js'

const help = `Usage:
  roppo-harness capabilities
  roppo-harness install-ssh --host ALIAS --archive FILE [--ssh-config FILE] [--install-root DIR]
  roppo-harness serve-workspace --workspace DIR [--write] [--shell]
  roppo-harness run [--workspace DIR] [--write] [--delegate] [--request-id ID] "prompt"
  roppo-harness run --resume --request-id ID [original options] "original prompt"
  roppo-harness message RUN_ID [--task TASK_ID] "additional instruction"
  roppo-harness stop RUN_ID [--task TASK_ID]
  roppo-harness approval RUN_ID --id CHALLENGE [--decision allow|deny]
  roppo-harness reconcile RUN_ID --operation OP_ID --outcome '{"executed":false}'
  roppo-harness retry RUN_ID --task TASK_ID --id IDEMPOTENCY_KEY
  roppo-harness artifact RUN_ID --id ARTIFACT_ID
  roppo-harness metrics RUN_ID
  roppo-harness status RUN_ID
  roppo-harness events RUN_ID [--after SEQUENCE] [--limit COUNT | --follow]

The run command prints its run ID on stderr as soon as it is admitted.
Use --db PATH to select the SQLite ledger. Keep it outside the model's workspace.
Runs use HARNESS_MODEL and optional HARNESS_BASE_URL. HARNESS_PROTOCOL accepts
chat-completions, responses, anthropic or gemini. HARNESS_STREAM=1 enables streaming.
--output-schema FILE validates JSON, --depth N limits delegation depth and --extended-files adds search and patch.
HARNESS_API_KEY is optional. HARNESS_CHILD_MODEL can select another model on that endpoint for delegates.
Results and events are JSON. Ctrl-C cancels the run.
Files are exposed only with --workspace. --write enables version-checked edits.
--shell with --workspace and --write enables host commands for trusted projects, with optional interactive stdin/PTY.
--public-test-command JSON configures a fixed argv to run public tests in a trusted workspace; --public-test-timeout-ms defaults to 60000.
--repair-check-command JSON enables repository acceptance in a trusted Git root. The host issue probe must be read-only: exit 0 for satisfied, 1 for reproduced, and 2+ for an unavailable check.
--connector-profile FILE loads host-owned MCP bindings and role grants. --code-mode enables bounded JavaScript tool batches.
--delegate enables assistants on selected snapshots. With --write they can propose file changes.`

// An embedded host supplies its own instructions. The interactive and batch CLI share this workspace contract.
const workspaceInstructions = [
  'Work on the user’s task in the mounted project. Use the provided tools to perform the work during this run.',
  'Paths are relative to the project root. If a location is unknown or a path fails, call file_list with {} and inspect the actual entries.',
  'For an editing task, read the relevant source and available tests, make the requested edit at the returned revision, and verify what was saved.',
  'Use your final response for the observed result and any remaining limitations. If your next step uses a tool, call it now.',
].join(' ')

const principal = 'local-cli'

// Resolve existing ancestors before creating anything. A dangling link could point back
// into the exposed workspace even if its own directory is outside it.
async function destination(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const entry = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
  if (entry?.isSymbolicLink()) throw new Error('Database path contains a dangling link')
  const ancestor = dirname(path)
  if (ancestor === path) throw new Error('Database path has no accessible parent')
  return join(await destination(ancestor), basename(path))
}

async function databasePath(input: string | undefined, workspace: string | undefined) {
  const file = resolve(
    input ??
      join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'roppo-harness', 'runs.sqlite'),
  )
  const canonical = await destination(file)
  if (workspace) {
    const path = relative(await realpath(workspace), canonical)
    if (path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path)) {
      throw new Error('Choose a database outside the workspace')
    }
  }
  return canonical
}

export async function main(args: string[]): Promise<number> {
  const [command, ...rest] = args
  if (!command || ['--help', '-h', 'help'].includes(command) || rest.includes('--help')) {
    console.log(help)
    return 0
  }
  if (command === 'capabilities' && !rest.length) {
    console.log(JSON.stringify(capabilities()))
    return 0
  }
  let store: SqliteRunStore | undefined
  try {
    if (command === 'install-ssh') {
      const { installRemoteHarness } = await import('../remote/install.js')
      console.log(JSON.stringify(await installRemoteHarness(rest)))
      return 0
    }
    if (command === 'serve-workspace') {
      if (rest.length === 1 && rest[0] === '--protocol') console.log(remoteWorkspaceProtocol)
      else {
        const { serveRemoteWorkspace } = await import('../remote/workspace-server.js')
        await serveRemoteWorkspace(rest)
      }
      return 0
    }
    if (
      ![
        'run',
        'status',
        'metrics',
        'events',
        'message',
        'stop',
        'reconcile',
        'artifact',
        'retry',
        'approval',
      ].includes(command)
    )
      throw new Error('Unknown harness command')
    const { values, positionals } = parseArgs({
      args: rest,
      allowPositionals: true,
      strict: true,
      options: {
        db: { type: 'string' },
        workspace: { type: 'string' },
        'connector-profile': { type: 'string' },
        'code-mode': { type: 'boolean' },
        shell: { type: 'boolean' },
        write: { type: 'boolean' },
        delegate: { type: 'boolean' },
        'request-id': { type: 'string' },
        wire: { type: 'boolean' },
        follow: { type: 'boolean' },
        after: { type: 'string' },
        limit: { type: 'string' },
        resume: { type: 'boolean' },
        'output-schema': { type: 'string' },
        'extended-files': { type: 'boolean' },
        'repair-check-command': { type: 'string' },
        'public-test-command': { type: 'string' },
        'public-test-timeout-ms': { type: 'string' },
        session: { type: 'string' },
        'context-bytes': { type: 'string' },
        'async-team': { type: 'boolean' },
        'require-file': { type: 'string', multiple: true },
        'require-change': { type: 'string', multiple: true },
        'max-tokens': { type: 'string' },
        'max-cost-micros': { type: 'string' },
        'timeout-ms': { type: 'string' },
        depth: { type: 'string' },
        steps: { type: 'string' },
        concurrency: { type: 'string' },
        'max-children': { type: 'string' },
        'approve-tool': { type: 'string', multiple: true },
        'approval-timeout-ms': { type: 'string' },
        decision: { type: 'string' },
        task: { type: 'string' },
        operation: { type: 'string' },
        outcome: { type: 'string' },
        id: { type: 'string' },
        stream: { type: 'boolean' },
      },
    })
    const allowed =
      command === 'run'
        ? [
            'db',
            'workspace',
            'write',
            'shell',
            'connector-profile',
            'code-mode',
            'delegate',
            'request-id',
            'resume',
            'output-schema',
            'extended-files',
            'repair-check-command',
            'public-test-command',
            'public-test-timeout-ms',
            'depth',
            'steps',
            'concurrency',
            'max-children',
            'stream',
            'session',
            'context-bytes',
            'async-team',
            'require-file',
            'require-change',
            'approve-tool',
            'approval-timeout-ms',
            'max-tokens',
            'max-cost-micros',
            'timeout-ms',
          ]
        : command === 'events'
          ? ['db', 'after', 'limit', 'wire', 'follow']
          : ['message', 'stop', 'retry'].includes(command)
            ? ['db', 'task', 'id']
            : command === 'reconcile'
              ? ['db', 'operation', 'outcome']
              : command === 'approval'
                ? ['db', 'id', 'decision']
                : command === 'artifact'
                  ? ['db', 'id']
                  : ['db']
    if (Object.keys(values).some((name) => !allowed.includes(name)))
      throw new Error('Option unavailable for this command')
    if (values.shell && (!values.workspace || !values.write)) throw new Error('--shell requires --workspace and --write for trusted local commands')
    if (values.write && !values.workspace) throw new Error('--write requires --workspace')
    if (values.resume && !values['request-id']) throw new Error('--resume requires the original --request-id')
    if (positionals.length !== (command === 'message' ? 2 : 1) || !positionals[0]?.trim()) {
      throw new Error(command === 'run' ? 'Provide one quoted prompt' : 'Provide one run ID')
    }
    const argument = positionals[0]
    const file = await databasePath(values.db, values.workspace)
    if (command !== 'run') await lstat(file)
    store = new SqliteRunStore(file)
    if (command !== 'run') {
      const run = store.get(principal, argument)
      if (!run) throw new Error('Run not found')
      if (command === 'message' || command === 'stop') {
        const id = values.id ?? randomUUID()
        store.command(principal, argument, {
          id,
          taskId: values.task ?? argument,
          action: command,
          text: positionals[1] ?? 'Stopped by operator',
        })
        console.log(JSON.stringify({ runId: argument, commandId: id }))
        return 0
      }
      if (command === 'metrics') {
        console.log(JSON.stringify(runMetrics(store, principal, argument)))
        return 0
      }
      if (command === 'approval') {
        if (!values.id || !/^[a-f0-9]{64}$/.test(values.id))
          throw new Error('Provide the approval challenge ID')
        if (values.decision !== undefined) {
          if (values.decision !== 'allow' && values.decision !== 'deny')
            throw new Error('Provide --decision allow or deny')
          store.decideApproval(principal, argument, { challenge: values.id, decision: values.decision })
        }
        const journal = store.journal(principal, argument)
        const request = journal.read('approval/' + values.id)
        if (!request) throw new Error('Approval not found')
        console.log(
          JSON.stringify({ request, decision: journal.read('decision/' + values.id)?.decision ?? null }),
        )
        return 0
      }
      if (command === 'retry') {
        if (!values.task || !values.id)
          throw new Error('Provide the failed --task ID and a stable --id for this retry')
        console.log(JSON.stringify(store.retryTask(principal, argument, values.task, values.id)))
        return 0
      }
      if (command === 'reconcile') {
        if (!values.operation || !values.outcome) throw new Error('Provide --operation and --outcome')
        console.log(
          JSON.stringify(store.reconcile(principal, argument, values.operation, JSON.parse(values.outcome))),
        )
        return 0
      }
      if (command === 'artifact') {
        if (!values.id || !/^[a-f0-9]{64}$/.test(values.id)) throw new Error('Provide the artifact ID')
        const artifact = store.journal(principal, argument).read('artifact/' + values.id)
        if (!artifact) throw new Error('No matching artifact')
        console.log(JSON.stringify(artifact))
        return 0
      }
      if (command === 'events' && values.follow) {
        if (values.limit) throw new Error('--follow and --limit are mutually exclusive')
        for await (const event of subscribeRun(store, principal, argument, {
          after: Number(values.after ?? 0),
        }))
          console.log(JSON.stringify(event))
        return 0
      }
      const result =
        command === 'events'
          ? store.events(principal, argument, Number(values.after ?? 0), Number(values.limit ?? 100))
          : run
      console.log(
        JSON.stringify(
          values.wire && Array.isArray(result) ? result.map((e) => wireEvent(run.runId, e)) : result,
        ),
      )
      return 0
    }
    const model = process.env.HARNESS_MODEL
    if (!model) throw new Error('Set HARNESS_MODEL')
    const protocol = parseModelProtocol(process.env.HARNESS_PROTOCOL)
    const baseUrl = process.env.HARNESS_BASE_URL ?? defaultModelBaseUrl(protocol)
    const stream = values.stream || process.env.HARNESS_STREAM === '1'
    const connection = { protocol, baseUrl, stream, apiKey: process.env.HARNESS_API_KEY }
    const maxOutputTokens = Number(process.env.HARNESS_MAX_OUTPUT_TOKENS ?? 4096)
    const modelFor = (name: string) => {
      const cap = process.env.HARNESS_CONTEXT_TOKENS
      const window = process.env.HARNESS_CONTEXT_WINDOW_TOKENS
      const overhead = process.env.HARNESS_TEMPLATE_OVERHEAD_TOKENS
      const bound = createModelProvider({ ...connection, model: name, maxOutputTokens,
        ...(window && { contextWindowTokens: Number(window) }),
        ...(overhead !== undefined && { tokenCounter: utf8TokenUpperBound(Number(overhead)) }),
      })
      if (!cap && !window) return bound
      const rate = (key: string) => (process.env[key] === undefined ? undefined : Number(process.env[key]))
      return meteredProvider(bound, {
        contextTokens: Number(cap ?? window),
        maxOutputTokens,
        inputMicrosPerMillion: rate('HARNESS_INPUT_MICROS_PER_MILLION'),
        outputMicrosPerMillion: rate('HARNESS_OUTPUT_MICROS_PER_MILLION'),
      })
    }
    const provider = modelFor(model)
    const delegate = values.delegate || values['async-team']
    const childModel = delegate && process.env.HARNESS_CHILD_MODEL
    const childProvider = childModel ? modelFor(childModel) : undefined
    const workspace = values.workspace
      ? await createWorkspace(values.workspace, {
          writable: values.write,
          extendedTools: values['extended-files'],
        })
      : undefined
    if (values['public-test-timeout-ms'] !== undefined && !values['public-test-command'])
      throw new Error('Public test timeout requires a public test command')
    if (values['public-test-command'] !== undefined && !values.workspace) throw new Error('Public tests require a workspace')
    const publicTests = values['public-test-command'] === undefined ? undefined : await createPublicTestCommand(
      values.workspace!, JSON.parse(values['public-test-command']), Number(values['public-test-timeout-ms'] ?? 60_000),
    )
    let repositoryRepair: RepositoryRepairPolicy | undefined
    if (values['repair-check-command'] !== undefined) {
      if (!values.workspace) throw new Error('Repository repair requires a workspace')
      const check = await createPublicTestCommand(values.workspace, JSON.parse(values['repair-check-command']))
      repositoryRepair = {
        id: 'git-working-tree/v1/' + check.id,
        snapshot: await createWorkingTreeSnapshot(values.workspace),
        async verify(context) {
          const result = await check.run(context)
          if (result.exitCode !== 0 && result.exitCode !== 1)
            throw new Error('Repository issue check unavailable: ' + result.output)
          return result
        },
      }
    }
    const outputSchema = values['output-schema']
      ? JSON.parse(await readFile(values['output-schema'], 'utf8'))
      : undefined
    const commands = values.shell ? await localCommands(values.workspace!, file + '.jobs') : undefined
    const controller = new AbortController()
    const interrupt = () => controller.abort(new Error('Run interrupted'))
    process.once('SIGINT', interrupt)
    process.once('SIGTERM', interrupt)
    let profile: Awaited<ReturnType<typeof loadConnectorProfile>> | undefined
    try {
      const path = values['connector-profile']
      if (path) {
        if (values.write && values.workspace) {
          const rel = relative(await realpath(values.workspace), await realpath(path))
          if (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))
            throw new Error('Keep the trusted connector profile outside a writable model workspace')
        }
        profile = await loadConnectorProfile(path, principal, controller.signal)
      }
      const run = await runHarness({
        connectors:profile?.connectors, roles:profile?.roles, toolExposure:profile?.toolExposure, codeMode:values['code-mode'],
        provider,
        childProvider,
        publicTests,
        repositoryRepair,
        store,
        principal,
        outputSchema,
        approvals: values['approve-tool']
          ? { tools: values['approve-tool'], timeoutMs: Number(values['approval-timeout-ms'] ?? 300_000) }
          : undefined,
        resume: values.resume,
        sessionId: values.session,
        contextBytes: values['context-bytes'] === undefined ? undefined : Number(values['context-bytes']),
        asyncTeam: values['async-team'],
        deliverables: [
          ...(values['require-file'] ?? []).map((path) => ({ path })),
          ...(values['require-change'] ?? []).map((path) => ({ path, changed: true })),
        ],
        limits: {
          maxTokens: values['max-tokens'] ? Number(values['max-tokens']) : undefined,
          maxCostMicros: values['max-cost-micros'] ? Number(values['max-cost-micros']) : undefined,
          maxWallMs: values['timeout-ms'] ? Number(values['timeout-ms']) : undefined,
          maxDepth: values.depth ? Number(values.depth) : undefined,
          maxSteps: values.steps ? Number(values.steps) : undefined,
          concurrency: values.concurrency ? Number(values.concurrency) : undefined,
          maxChildren: values['max-children'] ? Number(values['max-children']) : undefined,
        },
        captureFiles:
          delegate || values['require-file'] || values['require-change']
            ? workspace?.captureFiles
            : undefined,
        onTextReset: values.stream ? (taskId, step) => console.error(JSON.stringify({ taskId, step, reset: true })) : undefined,
        onText: values.stream
          ? (text, taskId, step) => console.error(JSON.stringify({ taskId, step, delta: text }))
          : undefined,
        requestId: values['request-id'] ?? randomUUID(),
        prompt: argument,
        instructions: workspace ? [
          workspaceInstructions,
          values['extended-files'] && 'Find a line with file_search, then file_read at startLine for the original source. Use file_patch at the returned revision. For repeated oldText, set startLine and endLine on the edit.',
          publicTests && 'After editing, call run_public_tests. Use its failing assertions to correct the implementation and retest before submitting.',
        ].filter(Boolean).join(' ') : undefined,
        scopeKey: (workspace?.scopeKey ?? 'no-environment') + (commands ? '/trusted-shell-v1' : ''),
        tools: commands ? [...workspace!.tools, ...commands.tools] : workspace?.tools,
        childTools: workspace?.childTools,
        signal: controller.signal,
        allowDelegation: delegate === true,
        onClaimed: (run) => console.error(JSON.stringify({ runId: run.runId, requestId: run.requestId })),
      })
      console.log(JSON.stringify(run))
      return run.status === 'completed' || run.status === 'running' ? 0 : run.status === 'cancelled' ? 130 : 1
    } finally {
      await profile?.close()
      await commands?.close()
      process.off('SIGINT', interrupt)
      process.off('SIGTERM', interrupt)
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Harness command failed')
    return 1
  } finally {
    store?.close()
  }
}
