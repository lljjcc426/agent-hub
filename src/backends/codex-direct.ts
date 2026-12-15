import { delegationReceipt } from '../delegation-arguments.ts'
import { randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { runHarness, type HarnessTool, type JsonObject, type ModelProvider } from '#roppo-harness'
import { maxWireBytes, modelSteps, modelToolCalls, toolParallelism } from '../execution-limits.ts'
import type { Model, ModelRequest, ModelResult } from '../model.ts'
import { isParallelRead } from '../tool-dispatch.ts'
import { HarnessTurnStore, questionPolicy, withQuestionTool, hostArtifactBindings, type HarnessTurnAudit } from './harness-turn-store.ts'

type ToolResult = Awaited<ReturnType<NonNullable<ModelRequest['onTool']>>>
type Configuration = Parameters<NonNullable<ModelRequest['onConfiguration']>>[0]
type PendingCall = {
  id: string
  name: string
  arguments: string
  reply: (result: ToolResult) => void
  result?: ToolResult
}
const failed = (text: string): ToolResult => ({ success: false, contentItems: [{ type: 'inputText', text }] })

/** Codex owns login, its model stream and its transcript. Its pending host calls
 * are model proposals: only the SDK dispatches them and acknowledges their receipts. */
export async function runCodexDirect(model: Model, request: ModelRequest, backendId: string): Promise<ModelResult> {
  const stop = new AbortController()
  const signal = request.signal ? AbortSignal.any([request.signal, stop.signal]) : stop.signal
  const wake = new EventEmitter()
  const pending = new Map<string, PendingCall>()
  const queued: PendingCall[] = []
  let delivered: PendingCall[] = []
  let transport: Promise<void> | undefined
  let outcome: { result: ModelResult } | { error: unknown } | undefined
  let configuration: Configuration | undefined, audit: HarnessTurnAudit | undefined
  const report = () => {
    if (configuration && audit) request.onConfiguration?.({
      ...configuration, sent: { ...configuration.sent, harness: 'roppo', harnessMode: 'native-codex', harnessRunId: audit.runId }, harnessAudit: audit,
    })
  }
  const store = new HarnessTurnStore(value => {
    audit = value
    if (value.status !== 'running' || value.events.at(-1)?.type.startsWith('tool.')) report()
  }, request.harnessTask, {mode:'native-codex', save:request.onHarnessActivation, cardsChanged:request.onHarnessCardsChanged})
  const aliases = hostArtifactBindings(request.tools)
  const tools: HarnessTool[] = (request.tools ?? []).map(spec => ({
    name: aliases.get(spec.name) ?? spec.name, description: spec.description, inputSchema: spec.inputSchema as JsonObject,
    effect: isParallelRead(spec.name) ? 'read' : 'write',
    async execute(args, context) {
      context.signal.throwIfAborted()
      const call = pending.get(context.callId!)
      if (!call || call.name !== spec.name || !request.onTool) return { success: false }
      call.result = await request.onTool(spec.name, args, call.id)
      // Native history retains the full multimodal result. The core records only the acknowledgement.
      return { success: call.result.success }
    },
  }))
  const provider: ModelProvider = {
    id: backendId,
    async step({ messages, tools: offered, signal: stepSignal }) {
      for (const call of delivered) {
        const receipt = messages.findLast(item => item.role === 'tool' && item.callId === call.id)
        if (!receipt) throw Error('Missing harness tool receipt for ' + call.id)
        call.reply(call.result ?? store.sdkReceipt(call, delegationReceipt(call,receipt.content,request.tools?.find(t=>t.name===call.name)?.inputSchema)))
        pending.delete(call.id)
      }
      delivered = []
      transport ??= model.run({
        ...withQuestionTool(request, offered), signal,
        onConfiguration(value) { configuration = value; report() },
        async onTool(name, args, id) {
          signal.throwIfAborted()
          if (pending.has(id)) return failed('Duplicate in-flight tool call')
          return new Promise<ToolResult>(reply => {
            const call: PendingCall = { id, name, arguments: JSON.stringify(args), reply }
            pending.set(id, call)
            queued.push(call)
            wake.emit('ready')
          })
        },
      }).then(result => { outcome = { result } }, error => { outcome = { error } }).finally(() => wake.emit('ready'))
      while (!outcome && !queued.length) await once(wake, 'ready', { signal: stepSignal })
      stepSignal.throwIfAborted()
      if (outcome) {
        if ('error' in outcome) throw outcome.error
        if (queued.length) throw Error('Codex ended with unacknowledged host calls')
        return { text: outcome.result.text, calls: [] }
      }
      delivered = queued.splice(0)
      return { text: '', calls: delivered.map(call => ({
        id: call.id, name: aliases.get(call.name) ?? call.name, arguments: call.arguments,
      })) }
    },
  }
  try {
    const run = await runHarness({
      store, provider, tools, signal, requestId: randomUUID(), scopeKey: request.threadId ?? request.cwd,
      principal: JSON.stringify(request.principal ?? { role: request.role ?? 'worker' }),
      prompt: request.input, contextBytes: 0,
      // User questions surface as cards in the chat; only turns bound to a chat run can show them.
      // Tool approvals stay with the host permission system, which already gates write tools.
      questions: questionPolicy(request),
      limits: { maxSteps: modelSteps.default, maxToolCalls: modelToolCalls.default, concurrency: toolParallelism, maxInputBytes: maxWireBytes },
    })
    if (outcome && 'error' in outcome) throw outcome.error
    if (run.status !== 'completed' || !outcome) throw Error(run.output ?? 'Direct harness did not complete')
    return outcome.result
  } finally {
    stop.abort()
    for (const call of pending.values()) call.reply(failed('Direct harness stopped before acknowledging the call'))
    await transport
  }
}
