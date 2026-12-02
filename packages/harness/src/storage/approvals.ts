import type { DatabaseSync } from 'node:sqlite'
import type { ApprovalDecision, EventInput } from '../contracts/index.js'

/** Called inside a single immediate transaction; a decision can be redelivered but never changed. */
export function recordDecision(
  db: DatabaseSync,
  principal: string,
  runId: string,
  decision: ApprovalDecision,
  append: (event: EventInput) => void,
) {
  if (!/^[0-9a-f]{64}$/.test(decision.challenge) || !['allow', 'deny'].includes(decision.decision))
    throw new Error('Invalid approval decision')
  const run = db.prepare('SELECT status FROM runs WHERE id=? AND principal=?').get(runId, principal)
  if (!run) throw new Error('Run not found')
  const read = db.prepare('SELECT value FROM checkpoints WHERE run_id=? AND key=?')
  const old = read.get(runId, 'decision/' + decision.challenge)
  if (old) {
    if (JSON.parse(String(old.value)).decision !== decision.decision)
      throw new Error('Approval decision conflict')
    return
  }
  const row = read.get(runId, 'approval/' + decision.challenge)
  if (!row || run.status !== 'running') throw new Error('No pending approval in this run')
  const request = JSON.parse(String(row.value))
  if (
    Date.now() >= request.expiresAt ||
    read.get(runId, 'tool/' + request.operationId) ||
    read.get(runId, 'sealed/' + request.taskId)
  )
    throw new Error('Approval is no longer pending')
  const currentAttempt = read.get(runId, 'attempt/' + request.taskId)
  const attemptId =
    request.taskId + '/' + (currentAttempt ? JSON.parse(String(currentAttempt.value)).number : 1)
  if (attemptId !== request.attemptId) throw new Error('Approval belongs to an earlier attempt')
  db.prepare('INSERT INTO checkpoints(run_id,key,value) VALUES(?,?,?)').run(
    runId,
    'decision/' + decision.challenge,
    JSON.stringify(decision),
  )
  append({
    taskId: request.taskId,
    type: 'approval.decided',
    data: { ...decision, operationId: request.operationId, attemptId },
  })
}
