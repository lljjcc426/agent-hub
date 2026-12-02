import { createHash, randomUUID } from 'node:crypto'
import { Ajv, type ValidateFunction } from 'ajv'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { ToolNotExecutedError } from '../contracts/errors.js'
import { modelUsage } from '../contracts/usage.js'
import type {
  HarnessTool, Json, JsonObject, Message, ModelProvider, ModelStepResult, ModelUsage, RunOptions, RunRecord, ToolCall, ToolContext, ToolDefinition,
} from '../contracts/index.js'
import { delegateSchema, parseDelegation } from './delegate.js'
import { ToolDispatch } from '../tools/dispatch.js'

const maxInputBytes = 128 * 1024
const maxResultBytes = 32 * 1024
const delegate: ToolDefinition = {
  name: 'delegate',
  description: 'Assign independent tasks to temporary read-only assistants. Each receives only its prompt and named file snapshots. Returns all reports.',
  inputSchema: delegateSchema,
}

function boundedInteger(name: string, value: number, min: number, max: number): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`)
  }
  return value
}

function requiredText(name: string, value: string, limit: number): void {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value) > limit) {
    throw new Error(`Invalid ${name}`)
  }
}

// Preserve the byte limit and keep the cut on a complete Unicode code point.
function excerpt(text: string, limit = maxResultBytes): string {
  const bytes = Buffer.from(text)
  if (bytes.length <= limit) return text
  const suffix = `\n[truncated: ${bytes.length} bytes total]`
  let end = limit - Buffer.byteLength(suffix)
  while ((bytes[end]! & 0xc0) === 0x80) end--
  return bytes.toString('utf8', 0, end) + suffix
}

function errorMessage(error: unknown): string {
  return excerpt(error instanceof Error ? error.message : String(error), 2048)
}

function canonical(value: Json): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + canonical(value[key]!)).join(',') + '}'
}

interface Registered {
  spec: ToolDefinition
  effect: HarnessTool['effect']
  execute: HarnessTool['execute']
  validate: ValidateFunction
}

// Schema formats are annotations. A tool enforces domain-specific constraints at use time.
function schemaCompiler() {
  const config = { ownProperties: true, addUsedSchema: false, strictTypes: false, validateFormats: false }
  const draft7 = new Ajv(config)
  let modern: Ajv2020 | undefined
  const compiled = new Map<string, ValidateFunction>()
  return (schema: JsonObject) => {
    const key = canonical(schema)
    let validate = compiled.get(key)
    if (!validate) {
      const compiler = schema.$schema === 'https://json-schema.org/draft/2020-12/schema'
        ? modern ??= new Ajv2020(config)
        : draft7
      validate = compiler.compile(schema)
      if ('$async' in validate && validate.$async) throw new Error('Async tool schemas are unsupported')
      compiled.set(key, validate)
    }
    return validate
  }
}

function register(tools: readonly HarnessTool[], compile: ReturnType<typeof schemaCompiler>): Map<string, Registered> {
  const result = new Map<string, Registered>()
  for (const tool of tools) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(tool.name) || tool.name === delegate.name || result.has(tool.name)) {
      throw new Error(`Invalid or duplicated tool name: ${tool.name}`)
    }
    if (tool.effect !== 'read' && tool.effect !== 'write') throw new Error(`Invalid effect: ${tool.name}`)
    const spec = { name: tool.name, description: tool.description, inputSchema: structuredClone(tool.inputSchema) }
    result.set(tool.name, { spec, effect: tool.effect, execute: tool.execute.bind(tool), validate: compile(spec.inputSchema) })
  }
  return result
}

function checkCalls(calls: ToolCall[], seen: Set<string>) {
  for (const call of calls) {
    requiredText('tool call ID', call?.id, 256)
    requiredText('tool name', call.name, 256)
    requiredText('tool arguments', call.arguments, maxInputBytes)
    if (seen.has(call.id)) throw new Error('Repeated tool call ID in this task')
    seen.add(call.id)
  }
}

function parseArgs(call: ToolCall): JsonObject {
  const args: Json = JSON.parse(call.arguments)
  if (args === null || Array.isArray(args) || typeof args !== 'object') throw new Error('Expected an object')
  return args
}

interface Task {
  id: string
  provider: ModelProvider
  parentId?: string
  prompt: string
  tools: Map<string, Registered>
  instructions: string
}

export async function runHarness(options: RunOptions): Promise<RunRecord> {
  const { store, principal, requestId, provider, scopeKey, prompt } = options
  requiredText('principal', principal, 1024)
  requiredText('requestId', requestId, 1024)
  requiredText('scopeKey', scopeKey, 8192)
  requiredText('provider ID', provider.id, 8192)
  requiredText('prompt', prompt, maxInputBytes)
  const instructions = options.instructions ?? ''
  if (Buffer.byteLength(instructions) > maxInputBytes) throw new Error('Instructions exceed size limit')
  const maxSteps = boundedInteger('maxSteps', options.limits?.maxSteps ?? 32, 1, 1024)
  const maxToolCalls = boundedInteger('maxToolCalls', options.limits?.maxToolCalls ?? 128, 0, 4096)
  const maxChildren = boundedInteger('maxChildren', options.limits?.maxChildren ?? 4, 0, 64)
  const concurrency = boundedInteger('concurrency', options.limits?.concurrency ?? 4, 1, 32)
  const compile = schemaCompiler()
  const rootTools = register(options.tools ?? [], compile)
  const allowDelegation = options.allowDelegation === true && maxChildren > 0
  const childProvider = allowDelegation ? options.childProvider ?? provider : provider
  if (allowDelegation) {
    requiredText('child provider ID', childProvider.id, 8192)
    if (typeof childProvider.step !== 'function') throw new Error('Invalid child provider step')
  }
  const grants = [...rootTools.values()].map(({ spec, effect }) => ({ ...spec, effect }))
  const fingerprint = createHash('sha256').update(canonical({
    provider: provider.id, scopeKey, prompt, instructions, grants, allowDelegation, maxSteps, maxToolCalls,
    maxChildren, concurrency, hasChildTools: !!options.childTools,
    // The default child binding is already captured by provider, including in existing journals.
    ...(childProvider.id !== provider.id && { childProvider: childProvider.id }),
  })).digest('hex')
  const claim = store.claim(principal, requestId, fingerprint)
  if (options.onClaimed) {
    // Observability is advisory. The host receives a copy and cannot interfere with admission.
    try { void Promise.resolve(options.onClaimed({ ...claim.run })).catch(() => {}) } catch {}
  }
  if (!claim.fresh) return claim.run
  const runId = claim.run.runId
  const ledgerFailure = new AbortController()
  const signal = options.signal ? AbortSignal.any([options.signal, ledgerFailure.signal]) : ledgerFailure.signal
  const dispatch = new ToolDispatch(signal, concurrency)
  let steps = 0
  let toolCalls = 0
  let children = 0

  function emit(taskId: string, type: string, data: JsonObject) {
    try {
      store.append(principal, runId, { taskId, type, data })
    } catch (cause) {
      const error = new Error('Could not persist run event: ' + type, { cause })
      ledgerFailure.abort(error)
      throw error
    }
  }

  async function dispatchChildren(raw: JsonObject, owner: ToolContext): Promise<Json> {
    const plans = parseDelegation(raw)
    if (children + plans.length > maxChildren) throw new Error('Run child task budget exceeded')
    // Reserve all child slots before starting any child; root takes no worker slot while waiting.
    children += plans.length
    const reports: JsonObject[] = []
    let next = 0
    async function worker(): Promise<void> {
      while (next < plans.length) {
        signal.throwIfAborted()
        const index = next++
        const plan = plans[index]!
        const id = randomUUID()
        emit(id, 'task.started', { parentId: owner.taskId, operationId: owner.operationId, index, provider: childProvider.id })
        try {
          if (plan.files.length && !options.childTools) throw new Error('This host cannot supply file snapshots')
          const offered = await options.childTools?.(plan.files, { ...owner, taskId: id }) ?? []
          const scoped = offered.filter(tool => tool.effect === 'read' && rootTools.get(tool.name)?.effect === 'read')
          const output = await loop({
            id, provider: childProvider, parentId: owner.taskId, prompt: plan.prompt, tools: register(scoped, compile),
            instructions: 'You are a read-only assistant. Work on your assigned task using only the supplied materials. Return findings to your parent. Available files: ' + JSON.stringify(plan.files),
          })
          reports[index] = { taskId: id, status: 'completed', output }
          emit(id, 'task.completed', { output })
        } catch (error) {
          const status = signal.aborted ? 'cancelled' : 'failed'
          const message = errorMessage(error)
          reports[index] = { taskId: id, status, error: message }
          emit(id, 'task.' + status, { error: message })
        }
      }
    }
    // A failed waiter must not finish a run while another assistant can still produce events.
    const settled = await Promise.allSettled(Array.from({ length: Math.min(concurrency, plans.length) }, worker))
    for (const entry of settled) if (entry.status === 'rejected') throw entry.reason
    signal.throwIfAborted()
    // Keep every sibling's status and ID even if their combined text is too large for a tool result.
    const perReport = Math.floor((maxResultBytes - reports.length - 2) / reports.length)
    return reports.map(report => Buffer.byteLength(JSON.stringify(report)) <= perReport ? report : {
      taskId: report.taskId!, status: report.status!, truncated: true,
      preview: excerpt(String(report.output ?? report.error), Math.floor(perReport / 6) - 64),
      receipt: report.status === 'completed' ? 'task.completed' : 'task.' + report.status,
    })
  }

  async function callTool(task: Task, call: ToolCall): Promise<string> {
    const tool = task.tools.get(call.name)
    const delegating = !task.parentId && allowDelegation && call.name === delegate.name
    const operationId = randomUUID()
    const details = { operationId, callId: call.id, name: call.name }
    let args: JsonObject
    try {
      if (!tool && !delegating) throw new Error('Tool is not available to this task')
      args = parseArgs(call)
      if (tool && !tool.validate(args)) throw new Error('Arguments do not match the tool schema')
      if (delegating) parseDelegation(args)
    } catch (error) {
      const message = errorMessage(error)
      emit(task.id, 'tool.rejected', { ...details, error: message })
      return JSON.stringify({ error: message, executed: false })
    }

    signal.throwIfAborted()
    const effect = tool?.effect ?? 'read'
    const inputDigest = createHash('sha256').update(call.arguments).digest('hex')
    emit(task.id, 'tool.started', { ...details, effect, inputDigest })
    const context = { principal, runId, taskId: task.id, operationId, signal }
    let content: string
    try {
      const value = tool ? await tool.execute(args, context) : await dispatchChildren(args, context)
      content = JSON.stringify(value)
      if (typeof content !== 'string') throw new Error('Tool returned a non-JSON value')
    } catch (error) {
      const message = errorMessage(error)
      if (error instanceof ToolNotExecutedError) {
        emit(task.id, 'tool.rejected', { ...details, error: message })
        return JSON.stringify({ error: message, executed: false })
      }
      emit(task.id, effect === 'write' ? 'tool.unknown' : 'tool.failed', { ...details, error: message })
      if (effect === 'write') throw new Error(`Outcome unknown for write operation ${operationId}; inspect before retrying`)
      signal.throwIfAborted()
      return JSON.stringify({ error: message })
    }
    const bytes = Buffer.byteLength(content)
    const output = bytes <= maxResultBytes ? content : JSON.stringify({
      truncated: true, bytes, preview: excerpt(content, Math.floor(maxResultBytes / 6) - 64),
    })
    emit(task.id, 'tool.completed', { ...details, output, bytes })
    return output
  }

  async function appendToolResults(task: Task, calls: readonly ToolCall[], messages: Message[]) {
    let index = 0
    while (index < calls.length) {
      signal.throwIfAborted()
      const first = index
      while (index < calls.length && task.tools.get(calls[index]!.name)?.effect === 'read') index++
      if (index > first) {
        const reads = calls.slice(first, index)
        const results = await Promise.allSettled(reads.map(call =>
          dispatch.run(true, () => callTool(task, call)),
        ))
        for (const [position, result] of results.entries()) {
          if (result.status === 'rejected') throw result.reason
          messages.push({ role: 'tool', callId: reads[position]!.id, content: result.value })
        }
        continue
      }

      const call = calls[index++]!
      // The parent holds no I/O slot while waiting for its assistants. Mutations are admitted
      // individually, so an unknown effect prevents the next mutation from even entering the queue.
      const content = call.name === delegate.name
        ? await callTool(task, call)
        : await dispatch.run(false, () => callTool(task, call))
      messages.push({ role: 'tool', callId: call.id, content })
    }
  }

  async function loop(task: Task): Promise<string> {
    const messages: Message[] = []
    if (task.instructions) messages.push({ role: 'system', content: task.instructions })
    messages.push({ role: 'user', content: task.prompt })
    const specs = [...task.tools.values()].map(tool => tool.spec)
    if (!task.parentId && allowDelegation) specs.push(delegate)
    const seen = new Set<string>()
    while (true) {
      signal.throwIfAborted()
      // Keep one final synthesis step for the parent even if multiple assistants exhaust their allocation.
      const reserved = task.parentId ? 1 : 0
      if (steps >= maxSteps - reserved) throw new Error('Run model step budget exhausted')
      const step = ++steps
      const inference = { step, provider: task.provider.id }
      emit(task.id, 'model.started', inference)
      const started = performance.now()
      let usage: ModelUsage | undefined
      let reply: ModelStepResult
      try {
        reply = await task.provider.step({ messages, tools: specs, signal })
        usage = modelUsage(reply.usage)
        signal.throwIfAborted()
        if (typeof reply.text !== 'string' || Buffer.byteLength(reply.text) > maxInputBytes) throw new Error('Invalid model text or response too large')
        // This guard also bounds validation of malformed adapter responses.
        if (!Array.isArray(reply.calls) || reply.calls.length > maxToolCalls - toolCalls) throw new Error('Tool call budget exceeded or invalid model response')
        checkCalls(reply.calls, seen)
        if (!reply.calls.length && !reply.text.trim()) throw new Error('Model returned an empty final answer')
      } catch (error) {
        emit(task.id, signal.aborted ? 'model.cancelled' : 'model.failed', {
          ...inference, durationMs: Math.round(performance.now() - started), error: errorMessage(error), ...(usage && { usage }),
        })
        throw error
      }
      toolCalls += reply.calls.length
      emit(task.id, 'model.completed', {
        ...inference, calls: reply.calls.length, durationMs: Math.round(performance.now() - started), ...(usage && { usage }),
      })
      if (!reply.calls.length) return reply.text
      messages.push({ role: 'assistant', content: reply.text, calls: reply.calls })
      await appendToolResults(task, reply.calls, messages)
    }
  }

  let status: Exclude<RunRecord['status'], 'running'>
  let output: string
  try {
    emit(runId, 'task.started', { provider: provider.id, scopeDigest: createHash('sha256').update(scopeKey).digest('hex') })
    output = await loop({ id: runId, provider, prompt, instructions, tools: rootTools })
    signal.throwIfAborted()
    status = 'completed'
  } catch (error) {
    status = options.signal?.aborted ? 'cancelled' : 'failed'
    output = errorMessage(error)
  }
  emit(runId, 'task.' + status, { output })
  return store.finish(principal, runId, status, output)
}
