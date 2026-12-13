import { setTimeout as delay } from 'node:timers/promises'
import type { JsonObject, RunOptions } from '../contracts/index.js'
import { checkQuestionAnswer } from './form.js'
import type { UserQuestion } from './questions.js'
import { executionLog, stableId } from './journal.js'

/** Wait outside the tool admission queue. A restart reloads the original deadline and reviewed arguments. */
export async function awaitQuestion(
  log: ReturnType<typeof executionLog>,
  policy: NonNullable<RunOptions['questions']>,
  operation: {
    runId: string
    taskId: string
    operationId: string
    attemptId: string
    name: string
    grantDigest: string
    inputDigest: string
  },
  question: UserQuestion,
  signal: AbortSignal,
): Promise<{ answer: string | null; optionId: string | null; expiresAt: number }> {
  const id = stableId(
    operation.runId,
    operation.operationId,
    operation.attemptId,
    operation.name,
    operation.grantDigest,
    operation.inputDigest,
  )
  const key = 'question/' + id
  const prior = log.read(key)
  const expiresAt = prior ? Number(prior.expiresAt) : Date.now() + policy.timeoutMs
  if (!prior) {
    const details = { ...operation, id, createdAt: Date.now(), ...question, expiresAt }
    log.commit(
      key,
      { ...details },
      { taskId: operation.taskId, type: 'question.requested', data: details },
    )
  }
  while (Date.now() < expiresAt) {
    signal.throwIfAborted()
    const answer = log.read('answer/' + id) as JsonObject | undefined
    if (answer) {
      const text = String(answer.answer ?? '')
      if (question.form) {
        const values = checkQuestionAnswer(question, text)
        return { answer: JSON.stringify(values), optionId: null, expiresAt }
      }
      const option = question.options.find((o) => o.label === text)
      return { answer: text, optionId: option?.id ?? null, expiresAt }
    }
    await delay(Math.min(100, Math.max(1, expiresAt - Date.now())), undefined, { signal })
  }
  return { answer: null, optionId: null, expiresAt }
}
