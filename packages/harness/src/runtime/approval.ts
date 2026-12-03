import { setTimeout as delay } from 'node:timers/promises'
import type { JsonObject, RunOptions } from '../contracts/index.js'
import { executionLog, stableId } from './journal.js'

/** Wait outside the tool admission queue. A restart reloads the original deadline and reviewed arguments. */
export async function awaitApproval(
  log: ReturnType<typeof executionLog>,
  policy: NonNullable<RunOptions['approvals']>,
  operation: {
    runId: string
    taskId: string
    operationId: string
    attemptId: string
    name: string
    grantDigest: string
    inputDigest: string
  },
  args: JsonObject,
  signal: AbortSignal,
): Promise<{ allowed: boolean; expiresAt: number }> {
  const challenge = stableId(
    operation.runId,
    operation.operationId,
    operation.attemptId,
    operation.name,
    operation.grantDigest,
    operation.inputDigest,
  )
  const key = 'approval/' + challenge
  const prior = log.read(key)
  const expiresAt = prior ? Number(prior.expiresAt) : Date.now() + policy.timeoutMs
  if (!prior) {
    const details = { ...operation, challenge, expiresAt }
    log.commit(
      key,
      { ...details, args },
      { taskId: operation.taskId, type: 'approval.requested', data: details },
    )
  }
  while (Date.now() < expiresAt) {
    signal.throwIfAborted()
    const decision = log.read('decision/' + challenge)
    if (decision) return { allowed: decision.decision === 'allow', expiresAt }
    await delay(Math.min(100, Math.max(1, expiresAt - Date.now())), undefined, { signal })
  }
  return { allowed: false, expiresAt }
}
