import type { QuestionForm } from '#roppo-harness'
import { expect, it, onTestFinished } from 'vitest'
import {
  HarnessTurnStore,
  liveHarnessTurnStore,
  type HarnessTurnAudit,
} from '../src/backends/harness-turn-store.ts'

function makeStore() {
  const audits: HarnessTurnAudit[] = []
  const store = new HarnessTurnStore(
    (audit) => audits.push(audit),
    { sessionId: 'chat-1', runId: 'run-1', taskId: 'task-1' },
  )
  onTestFinished(() => {
    if (store.get('me', 'run-1')?.status === 'running') store.finish('me', 'run-1', 'completed', '')
  })
  return { store, audits }
}

it('journals a question, lists it as a pending card, and records the answer', () => {
  const { store, audits } = makeStore()
  const { run } = store.claim('me', 'req-1', 'fp-1')
  const id = 'a'.repeat(64)
  store.journal('me', run.runId).put('question/' + id, {
    runId: run.runId,
    taskId: 'task-1',
    operationId: 'op-1',
    attemptId: 'att-1',
    name: 'ask_user',
    grantDigest: 'g',
    inputDigest: 'i',
    id,
    question: 'Pick one',
    options: [{ id: 'a', label: 'A' }],
    allowCustom: false,
    expiresAt: Date.now() + 60_000,
  })
  const cards = store.pendingCards()
  expect(cards).toHaveLength(1)
  expect(cards[0]!.kind).toBe('question')
  expect(cards[0]!.request.question).toBe('Pick one')
  expect(() => store.decideQuestion('me', run.runId, { id, answer: 'Other' })).toThrow(
    'not one of the offered options',
  )
  store.decideQuestion('me', run.runId, { id, answer: 'A' })
  expect(store.pendingCards()).toHaveLength(0)
  // Same answer redelivered is idempotent; a different answer conflicts.
  store.decideQuestion('me', run.runId, { id, answer: 'A' })
  expect(() => store.decideQuestion('me', run.runId, { id, answer: 'B' })).toThrow('conflict')
  expect(audits.at(-1)!.journal?.['answer/' + id]).toMatchObject({ answer: 'A' })
})

it('retains a pending form after invalid input and records only valid typed answers', () => {
  const { store, audits } = makeStore()
  const { run } = store.claim('me', 'req-form', 'fp-form')
  const id = 'e'.repeat(64)
  const form: QuestionForm = {
    fields: [
      { id: 'files', type: 'multi', label: 'Files', options: [{ id: 'pdf', label: 'PDF' }] },
      { id: 'copies', type: 'number', label: 'Copies' },
    ],
  }
  store.journal('me', run.runId).put('question/' + id, {
    id, runId: run.runId, taskId: 'task-1', name: 'ask_user', question: 'Delivery?', form,
    allowCustom: false, expiresAt: Date.now() + 60_000,
  })
  const submit = (files: string[], copies: unknown) => JSON.stringify({ action: 'submit', values: { files, copies } })
  for (const answer of [submit(['web'], 2), submit(['pdf', 'pdf'], 0), submit(['pdf'], '0')])
    expect(() => store.decideQuestion('me', run.runId, { id, answer })).toThrow()
  expect(store.pendingCards()[0]?.request.form).toEqual(form)
  const answer = submit(['pdf'], 0)
  store.decideQuestion('me', run.runId, { id, answer })
  expect(store.pendingCards()).toHaveLength(0)
  expect(audits.at(-1)!.journal?.['answer/' + id]).toMatchObject({ answer })
})

it('journals an approval, decides it once, and rejects a conflicting decision', () => {
  const { store } = makeStore()
  const { run } = store.claim('me', 'req-1', 'fp-1')
  const challenge = 'b'.repeat(64)
  store.journal('me', run.runId).put('approval/' + challenge, {
    runId: run.runId,
    taskId: 'task-1',
    operationId: 'op-2',
    attemptId: 'att-2',
    name: 'append_line',
    grantDigest: 'g',
    inputDigest: 'i',
    challenge,
    expiresAt: Date.now() + 60_000,
  })
  expect(store.pendingCards()).toHaveLength(1)
  expect(store.pendingCards()[0]!.kind).toBe('approval')
  store.decideApproval('me', run.runId, { challenge, decision: 'allow' })
  expect(store.pendingCards()).toHaveLength(0)
  store.decideApproval('me', run.runId, { challenge, decision: 'allow' })
  expect(() => store.decideApproval('me', run.runId, { challenge, decision: 'deny' })).toThrow(
    'conflict',
  )
})

it('hides expired cards and unregisters the live store when the turn finishes', () => {
  const { store } = makeStore()
  const { run } = store.claim('me', 'req-1', 'fp-1')
  expect(liveHarnessTurnStore(run.runId)).toBe(store)
  const id = 'c'.repeat(64)
  store.journal('me', run.runId).put('question/' + id, {
    runId: run.runId,
    taskId: 'task-1',
    operationId: 'op-3',
    attemptId: 'att-3',
    name: 'ask_user',
    grantDigest: 'g',
    inputDigest: 'i',
    id,
    question: 'Too late',
    options: [],
    allowCustom: true,
    expiresAt: Date.now() - 1,
  })
  expect(store.pendingCards()).toHaveLength(0)
  expect(() => store.decideQuestion('me', run.runId, { id, answer: 'x' })).toThrow(
    'no longer pending',
  )
  store.finish('me', run.runId, 'completed', 'done')
  expect(liveHarnessTurnStore(run.runId)).toBeUndefined()
})
