import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createWorkspace, createModelProvider, runHarness, SqliteRunStore } from '../dist/index.js'
const out = resolve(process.argv[2] ?? 'validation/selective-retry')
await mkdir(out, { recursive: true })
const baseUrl = process.env.HARNESS_BASE_URL ?? 'http://127.0.0.1:19272/v1'
if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseUrl).hostname))
  throw Error('A local model endpoint is required')
const model = process.env.HARNESS_MODEL ?? 'qwen3-8b'
const state = await mkdtemp(join(tmpdir(), 'rh-qwen-retry-'))
const store = new SqliteRunStore(':memory:')
try {
  const nonce = 'Z' + randomUUID().replaceAll('-', '').slice(0, 10)
  await writeFile(join(state, 'code.txt'), nonce)
  const ws = await createWorkspace(state, { writable: false })
  const wire = createModelProvider({
    protocol: 'chat-completions',
    baseUrl,
    model,
    stream: true,
    maxOutputTokens: 512,
    timeoutMs: 30000,
  })
  let fail = true,
    nativeSteps = 0
  const provider = {
    id: wire.id,
    step(request) {
      const isChild = request.messages.some((m) => m.role === 'system' && m.content.includes('assigned task'))
      if (isChild && fail) {
        fail = false
        throw Error('Injected first-child transport failure')
      }
      nativeSteps++
      return wire.step(request)
    },
  }
  const opts = {
    ...ws,
    store,
    provider,
    requestId: 'qwen-retry',
    principal: 'test',
    allowDelegation: true,
    prompt:
      'You are the supervisor. You must call delegate exactly once, with a single child task whose prompt is "Read code.txt using file_read and return only its exact contents." and whose files list contains "code.txt". Do not call file_read yourself. If the child fails, say PARTIAL and end immediately. If the child succeeds, return only the exact code it reported.',
    limits: { maxSteps: 12, maxChildren: 1, concurrency: 1, maxToolCalls: 5 },
  }
  const first = await runHarness(opts)
  const failed = store
    .events('test', first.runId)
    .find((e) => e.type === 'task.failed' && e.data.error === 'Injected first-child transport failure')
  if (!failed) throw Error('Qwen did not delegate in the first run: ' + first.output)
  const before = store.journal('test', first.runId).read('budget')
  store.retryTask('test', first.runId, failed.taskId, 'one')
  const second = await runHarness({ ...opts, resume: true })
  const events = store.events('test', first.runId)
  const after = store.journal('test', first.runId).read('budget')
  const measurement = {
    firstStatus: first.status,
    firstOutput: first.output,
    secondStatus: second.status,
    secondOutput: second.output,
    nonce,
    matched: second.output === nonce,
    nativeSteps,
    firstBudgetSteps: before.steps,
    finalBudgetSteps: after.steps,
    children: after.children,
    reads: events.filter((e) => e.type === 'tool.completed' && e.data.name === 'file_read').length,
  }
  const sessionNonce = 'K' + randomUUID().replaceAll('-', '').slice(0, 12)
  const session = {
    store,
    provider: wire,
    sessionId: 'continuity',
    scopeKey: 'session-scope',
    principal: 'test',
    limits: { maxSteps: 2 },
  }
  const firstTurn = await runHarness({
    ...session,
    requestId: 'session-one',
    prompt: 'Reply with exactly this code: ' + sessionNonce,
  })
  const nextTurn = await runHarness({
    ...session,
    requestId: 'session-two',
    prompt: 'What was the code in my previous message? Reply with that exact code only.',
  })
  const sessionReceipt = {
    firstRun: firstTurn.runId,
    secondRun: nextTurn.runId,
    nonce: sessionNonce,
    firstOutput: firstTurn.output,
    secondOutput: nextTurn.output,
    matched: firstTurn.output === sessionNonce && nextTurn.output === sessionNonce,
  }
  const receipt = {
    at: new Date().toISOString(),
    model,
    baseUrl,
    injectedFailure: 'deterministic first child call before model dispatch',
    retry: measurement,
    session: sessionReceipt,
  }
  await writeFile(
    join(out, 'live-retry-session-' + Date.now() + '.json'),
    JSON.stringify(receipt, null, 2) + '\n',
  )
  console.log(JSON.stringify(receipt))
  if (
    !measurement.matched ||
    measurement.children !== 1 ||
    measurement.reads !== 1 ||
    !sessionReceipt.matched
  )
    process.exitCode = 1
} finally {
  store.close()
  await rm(state, { recursive: true, force: true })
}
