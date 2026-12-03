import { setTimeout as wait } from 'node:timers/promises'
import type {
  Json,
  JsonObject,
  ModelProvider,
  ModelStepResult,
  ModelUsage,
  RunCommand,
  RunOptions,
} from '../contracts/index.js'
import { modelUsage } from '../contracts/usage.js'
import { ModelProviderError } from '../providers/errors.js'
import type { ToolDispatch } from '../tools/dispatch.js'
import { ModelBudgetError, type budget } from './budget.js'
import type { ExecutionLog } from './journal.js'
import { fitModelContext, type ContextView, type Project } from './model-context.js'
import { checkCalls, errorMessage, taskErrorMessage } from './registry.js'

interface InferenceContext {
  taskId: string
  turn: number
  provider: ModelProvider
  signal: AbortSignal
  reserveParent: boolean
  taskLimit?: number
  project: Project
  authorize(): Promise<void>
  expose(view: ContextView): void
  notes: RunCommand[]
  seen: Set<string>
  key: string
  saved?: JsonObject
}

type RetryPolicy = Required<NonNullable<RunOptions['modelRetry']>>

function retryDelay(error: ModelProviderError, attempt: number, retry: RetryPolicy) {
  const backoff = Math.min(retry.maxDelayMs, retry.baseDelayMs * 2 ** (attempt - 1))
  return Math.max(
    error.details.retryAfterMs ?? 0,
    error.category === 'context_length' ? 0 : Math.floor(backoff * (0.5 + Math.random() * 0.5)),
  )
}

export function inferenceRunner(
  log: ExecutionLog,
  meter: ReturnType<typeof budget>,
  slots: ToolDispatch,
  maxInput: number,
  emit: (id: string, type: string, data: JsonObject) => void,
  attemptId: (id: string) => string,
  retry: RetryPolicy,
  options: Pick<RunOptions, 'onText' | 'onTextReset'>,
) {
  return async (ctx: InferenceContext): Promise<ModelStepResult> => {
    const { taskId, turn, provider, signal, key, saved } = ctx
    if (saved?.reply) {
      await ctx.authorize()
      ctx.expose(ctx.project(saved.targetBytes as number | undefined))
      const reply = saved.reply as unknown as ModelStepResult
      checkCalls(reply.calls, ctx.seen, maxInput)
      return reply
    }
    const epoch = attemptId(taskId),
      retryKey = 'model-attempt/' + taskId + '/' + turn
    const history = log.read(retryKey)
    const prior = history?.epoch === epoch ? history : undefined
    let target = prior?.targetBytes as number | undefined
    let rejectedInput = prior?.rejectedInput as number | undefined
    let nextAt = Number(prior?.nextAt ?? 0)
    let prepared: Awaited<ReturnType<typeof fitModelContext>> | undefined
    if (prior?.terminal) throw new Error(String(prior.terminal))
    if (
      typeof prior?.step === 'number' &&
      prior.nextAt === undefined &&
      Number(prior.attempt) < retry.maxAttempts
    ) {
      emit(taskId, 'model.output_discarded', { round: turn, step: prior.step, reason: 'interrupted_attempt' })
      options.onTextReset?.(taskId, prior.step)
      if (options.onText && !options.onTextReset)
        throw new Error('Interrupted model stream requires an output reset before recovery')
    }
    for (let attempt = Number(prior?.attempt ?? 0) + 1; attempt <= retry.maxAttempts; attempt++) {
      signal.throwIfAborted()
      if (nextAt > Date.now()) await wait(nextAt - Date.now(), undefined, { signal })
      if (!prepared) {
        // A host counter can transmit the candidate. Cached retry measurements need only the dispatch check.
        if (provider.measure) await ctx.authorize()
        try {
          prepared = await fitModelContext(provider, ctx.project, signal, target, rejectedInput)
        } catch (error) {
          emit(taskId, 'model.admission_rejected', {
            round: turn,
            provider: provider.id,
            error: errorMessage(error),
            ...(error instanceof ModelProviderError && error.diagnostic()),
          })
          if (!(error instanceof ModelProviderError) || !error.retryable || attempt === retry.maxAttempts)
            throw error
          const delay = retryDelay(error, attempt, retry)
          if (delay > retry.maxDelayMs) throw error
          nextAt = Date.now() + delay
          log.commit(
            retryKey,
            {
              epoch,
              attempt,
              nextAt,
              ...(target !== undefined && { targetBytes: target }),
              ...(rejectedInput !== undefined && { rejectedInput }),
            },
            {
              taskId,
              type: 'model.retry_scheduled',
              data: {
                attemptId: epoch,
                round: turn,
                attempt,
                phase: 'measurement',
                reason: error.category,
                nextAt,
                delayMs: delay,
              },
            },
          )
          continue
        }
      }
      const { view, measurement, targetBytes, bytes } = prepared
      const plan: JsonObject = { epoch, attempt, ...(targetBytes !== undefined && { targetBytes }) }
      let emitted = false
      let step = 0
      try {
        const response = await slots.run(true, async () => {
          await ctx.authorize()
          signal.throwIfAborted()
          const held = meter.admit(
            provider,
            view.messages,
            view.tools,
            ctx.reserveParent,
            taskId,
            ctx.taskLimit,
            measurement,
          )
          step = held.step
          const inference = {
            startedAtMs: Date.now(),
            attemptId: epoch,
            step,
            round: turn,
            provider: provider.id,
            attempt,
            ...(measurement?.input && {
              inputTokens: measurement.input.tokens,
              inputCountKind: measurement.input.kind,
            }),
            ...(measurement?.wireBytes !== undefined && { wireBytes: measurement.wireBytes }),
          }
          log.commit(retryKey, { ...plan, step }, { taskId, type: 'model.started', data: inference })
          const started = performance.now()
          let usage: ModelUsage | undefined
          try {
            const reply = await provider.step({
              messages: view.messages,
              tools: view.tools,
              signal,
              onText:
                options.onText &&
                ((delta) => {
                  if (delta) emitted = true
                  options.onText!(delta, taskId, step)
                }),
            })
            usage = modelUsage(reply.usage)
            signal.throwIfAborted()
            if (
              typeof reply.text !== 'string' ||
              Buffer.byteLength(reply.text) > maxInput ||
              !Array.isArray(reply.calls)
            )
              throw new Error('Invalid model response')
            if (!reply.calls.length && !reply.text.trim())
              throw new Error('Model returned an empty final answer')
            checkCalls(reply.calls, ctx.seen, maxInput)
            meter.settle(held, usage, reply.calls.length)
            log.commit(
              key,
              {
                reply: JSON.parse(JSON.stringify(reply)),
                notes: ctx.notes as unknown as Json,
                ...(targetBytes !== undefined && { targetBytes }),
              },
              {
                taskId,
                type: 'model.completed',
                data: {
                  ...inference,
                  calls: reply.calls.length,
                  durationMs: Math.round(performance.now() - started),
                  ...(ctx.notes.length && { consumedCommands: ctx.notes.map((note) => note.id) }),
                  ...(usage && { usage }),
                },
              },
            )
            return reply
          } catch (error) {
            if (error instanceof ModelProviderError && error.details.usage) {
              usage = modelUsage(error.details.usage)
              meter.settle(held, usage, 0)
            }
            emit(taskId, signal.aborted ? 'model.cancelled' : 'model.failed', {
              ...inference,
              durationMs: Math.round(performance.now() - started),
              error: errorMessage(error),
              ...(error instanceof ModelProviderError && {
                ...error.diagnostic(),
                partialOutput: emitted || !!error.details.partialOutput,
              }),
              ...(usage && { usage }),
            })
            throw error
          }
        })
        ctx.expose(view)
        return response
      } catch (error) {
        signal.throwIfAborted()
        if (!step && error instanceof ModelBudgetError)
          emit(taskId, 'model.admission_rejected', {
            round: turn,
            provider: provider.id,
            category: 'budget',
            reason: error.reason,
            error: error.message,
          })
        if (!step || !(error instanceof ModelProviderError)) throw error
        if (emitted) {
          emit(taskId, 'model.output_discarded', { step, round: turn, attempt })
          options.onTextReset?.(taskId, step)
        }
        const compact = error.category === 'context_length'
        const delay = retryDelay(error, attempt, retry)
        if (
          attempt === retry.maxAttempts ||
          (!compact && !error.retryable) ||
          delay > retry.maxDelayMs ||
          (emitted && !options.onTextReset)
        ) {
          log.commit(retryKey, { ...plan, terminal: taskErrorMessage(error) })
          throw error
        }
        nextAt = Date.now() + delay
        target = compact ? Math.max(1, Math.floor(bytes / 2)) : targetBytes
        rejectedInput = compact ? prepared.inputSize : undefined
        if (compact) prepared = undefined
        log.commit(
          retryKey,
          {
            ...plan,
            nextAt,
            ...(target !== undefined && { targetBytes: target }),
            ...(rejectedInput !== undefined && { rejectedInput }),
          },
          {
            taskId,
            type: 'model.retry_scheduled',
            data: {
              attemptId: epoch,
              round: turn,
              step,
              attempt,
              nextAt,
              delayMs: delay,
              reason: error.category,
            },
          },
        )
      }
    }
    throw new Error('Model retry attempt budget exhausted for this turn')
  }
}
