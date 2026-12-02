import { modelUsage } from '../contracts/usage.js'
import type {
  Json,
  JsonObject,
  Message,
  ModelProvider,
  ModelStepResult,
  ModelUsage,
  RunCommand,
  ToolDefinition,
} from '../contracts/index.js'
import { ToolDispatch } from '../tools/dispatch.js'
import { budget } from './budget.js'
import type { ExecutionLog } from './journal.js'
import { checkCalls, errorMessage } from './registry.js'

export interface InferenceContext {
  taskId: string
  turn: number
  provider: ModelProvider
  signal: AbortSignal
  reserveParent: boolean
  taskLimit?: number
  tools: ToolDefinition[]
  messages: Message[]
  notes: RunCommand[]
  seen: Set<string>
  key: string
  saved?: JsonObject
}
export function inferenceRunner(
  log: ExecutionLog,
  meter: ReturnType<typeof budget>,
  inferenceSlots: ToolDispatch,
  maxInput: number,
  emit: (id: string, type: string, data: JsonObject) => void,
  attemptId: (id: string) => string,
  onText?: (delta: string, id: string) => void,
) {
  return async ({
    taskId,
    turn,
    provider,
    signal,
    reserveParent,
    taskLimit,
    tools,
    messages,
    notes,
    seen,
    key,
    saved,
  }: InferenceContext) => {
    let reply: ModelStepResult
    if (saved?.reply) {
      reply = saved.reply as unknown as ModelStepResult
      checkCalls(reply.calls, seen, maxInput)
    } else {
      reply = await inferenceSlots.run(true, async () => {
        signal.throwIfAborted()
        const held = meter.admit(provider, messages, tools, reserveParent, taskId, taskLimit)
        const inference = {
          startedAtMs: Date.now(),
          attemptId: attemptId(taskId),
          step: held.step,
          round: turn,
          provider: provider.id,
        }
        emit(taskId, 'model.started', inference)
        const started = performance.now()
        let usage: ModelUsage | undefined
        try {
          const response = await provider.step({
            messages,
            tools,
            signal: signal,
            onText: onText && ((delta) => onText!(delta, taskId)),
          })
          usage = modelUsage(response.usage)
          signal.throwIfAborted()
          if (
            typeof response.text !== 'string' ||
            Buffer.byteLength(response.text) > maxInput ||
            !Array.isArray(response.calls)
          )
            throw new Error('Invalid model response')
          if (!response.calls.length && !response.text.trim())
            throw new Error('Model returned an empty final answer')
          checkCalls(response.calls, seen, maxInput)
          meter.settle(held, usage, response.calls.length)
          const clean = JSON.parse(JSON.stringify(response)) as JsonObject
          log.commit(
            key,
            { reply: clean, notes: notes as unknown as Json },
            {
              taskId: taskId,
              type: 'model.completed',
              data: {
                ...inference,
                calls: response.calls.length,
                ...(notes.length && { consumedCommands: notes.map((note) => note.id) }),
                durationMs: Math.round(performance.now() - started),
                ...(usage && { usage }),
              },
            },
          )
          return response
        } catch (error) {
          emit(taskId, signal.aborted ? 'model.cancelled' : 'model.failed', {
            ...inference,
            durationMs: Math.round(performance.now() - started),
            error: errorMessage(error),
            ...(usage && { usage }),
          })
          throw error
        }
      })
    }
    return reply
  }
}
