import { checkQuestionAnswer } from '../runtime/form.js'
import type { DatabaseSync } from 'node:sqlite'
import type { EventInput, UserQuestionDecision } from '../contracts/index.js'

/** Called inside a single immediate transaction; an answer can be redelivered but never changed. */
export function recordQuestionDecision(
  db: DatabaseSync,
  principal: string,
  runId: string,
  decision: UserQuestionDecision,
  append: (event: EventInput) => void,
) {
  if (!/^[0-9a-f]{64}$/.test(decision.id) || typeof decision.answer !== 'string' || !decision.answer.trim() || decision.answer.length > 8000)
    throw new Error('Invalid question answer')
  const run = db.prepare('SELECT status FROM runs WHERE id=? AND principal=?').get(runId, principal)
  if (!run) throw new Error('Run not found')
  const read = db.prepare('SELECT value FROM checkpoints WHERE run_id=? AND key=?')
  const old = read.get(runId, 'answer/' + decision.id)
  if (old) {
    if (JSON.parse(String(old.value)).answer !== decision.answer)
      throw new Error('Question answer conflict')
    return
  }
  const row = read.get(runId, 'question/' + decision.id)
  if (!row || run.status !== 'running') throw new Error('No pending question in this run')
  const request = JSON.parse(String(row.value))
  if (Date.now() >= request.expiresAt) throw new Error('Question is no longer pending')
  checkQuestionAnswer(request, decision.answer)
  db.prepare('INSERT INTO checkpoints(run_id,key,value) VALUES(?,?,?)').run(
    runId,
    'answer/' + decision.id,
    JSON.stringify(decision),
  )
  append({
    taskId: request.taskId,
    type: 'question.answered',
    data: { id: decision.id, answer: decision.answer, operationId: request.operationId, attemptId: request.attemptId },
  })
}
