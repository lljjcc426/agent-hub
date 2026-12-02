import assert from 'node:assert/strict'
import test from 'node:test'
import { runHarness, SqliteRunStore } from '../dist/index.js'

const say = (text) => ({ text, calls: [] })
const ask = (name, args) => ({ text: '', calls: [{ id: name, name, arguments: JSON.stringify(args) }] })
const writer = (execute) => ({
  name: 'save',
  description: 'Write once',
  inputSchema: { type: 'object' },
  effect: 'write',
  execute,
})

function setup(t, step, extra = {}) {
  const store = new SqliteRunStore(':memory:')
  t.after(() => store.close())
  return {
    store,
    provider: { id: 'test-model', step },
    principal: 'p',
    requestId: 'r',
    scopeKey: 'scope',
    prompt: 'root',
    limits: { maxSteps: 40, maxToolCalls: 32 },
    ...extra,
  }
}

for (const asyncTeam of [false, true]) {
  test(
    (asyncTeam ? 'asynchronous wait' : 'synchronous delegation') +
      ' retries a failed branch and dependents, preserves sister and prior write',
    async (t) => {
      let fail = true,
        writes = 0,
        siblings = 0,
        attempts = 0,
        dependents = 0,
        summaries = 0
      const opts = setup(
        t,
        async ({ messages }) => {
          const prompt = messages.find((x) => x.role === 'user').content
          const last = messages.at(-1)
          if (prompt === 'stable') {
            siblings++
            return say('stable report')
          }
          if (prompt === 'transient') {
            attempts++
            if (fail) throw Error('offline')
            return say('recovered result')
          }
          if (prompt === 'dependent') {
            dependents++
            assert.match(messages[0].content, /recovered result/)
            return say('verified')
          }
          if (last.role === 'user') return ask('save', {})
          if (last.callId === 'save')
            return ask(asyncTeam ? 'spawn_tasks' : 'delegate', {
              tasks: [
                { prompt: 'stable', files: [] },
                { key: 'unstable', prompt: 'transient', files: [] },
                { prompt: 'dependent', after: ['unstable'], files: [] },
              ],
            })
          if (last.callId === 'spawn_tasks')
            return ask('wait_tasks', { mode: 'all', ids: JSON.parse(last.content).map((t) => t.taskId) })
          summaries++
          return say(JSON.parse(last.content).some((x) => x.status === 'failed') ? 'partial' : 'all complete')
        },
        { allowDelegation: true, asyncTeam, tools: [writer(async () => ++writes)] },
      )
      const first = await runHarness(opts)
      assert.equal(first.output, 'partial')
      const failed = opts.store
        .events('p', first.runId)
        .find((e) => e.type === 'task.failed' && e.data.error === 'offline').taskId
      const budget = () => opts.store.journal('p', first.runId).read('budget')
      const before = budget()
      assert.throws(() => opts.store.retryTask('other', first.runId, failed, 'retry'))
      assert.equal(opts.store.retryTask('p', first.runId, failed, 'retry').status, 'running')
      assert.equal(opts.store.retryTask('p', first.runId, failed, 'retry').status, 'running')
      assert.throws(() => opts.store.retryTask('p', first.runId, first.runId, 'retry'), /conflicts/)
      assert.deepEqual(budget(), before)
      const journal = opts.store.journal('p', first.runId)
      const stable = opts.store
        .events('p', first.runId)
        .find((e) => e.type === 'task.completed' && e.data.output === 'stable report').taskId
      assert.equal(journal.read('attempt/' + first.runId).number, 2)
      assert.equal(journal.read('attempt/' + failed).number, 2)
      assert.equal(journal.read('attempt/' + stable), undefined)
      fail = false
      const complete = await runHarness({ ...opts, resume: true })
      assert.equal(complete.output, 'all complete')
      assert.equal(journal.read('attempt/' + failed).number, 2)
      assert.deepEqual([siblings, attempts, dependents, summaries, writes], [1, 2, 1, 2, 1])
      assert.equal(budget().children, 3)
      assert.equal(budget().steps, before.steps + 3)
      assert.equal(opts.store.retryTask('p', first.runId, failed, 'retry').status, 'completed')
      assert.equal(
        opts.store.events('p', first.runId).filter((e) => e.type === 'run.retry_requested').length,
        1,
      )
    },
  )
}

test('retry a failed root keeps the confirmed write and spends the remaining original allowance', async (t) => {
  let fail = true,
    writes = 0
  const opts = setup(
    t,
    ({ messages }) => {
      if (messages.at(-1).role === 'user') return ask('save', {})
      if (fail) throw Error('model unavailable')
      return say('done')
    },
    { tools: [writer(async () => ++writes)], limits: { maxSteps: 3 } },
  )
  const first = await runHarness(opts)
  assert.equal(first.status, 'failed')
  opts.store.retryTask('p', first.runId, first.runId, 'once')
  fail = false
  assert.equal((await runHarness({ ...opts, resume: true })).output, 'done')
  assert.equal(writes, 1)
  assert.equal(opts.store.journal('p', first.runId).read('budget').steps, 3)
})

test('a failed root cannot reopen an unresolved write', async (t) => {
  const opts = setup(t, () => ask('save', {}), {
    tools: [
      writer(async () => {
        throw Error('uncertain')
      }),
    ],
  })
  const first = await runHarness(opts)
  assert.equal(first.status, 'failed')
  assert.throws(() => opts.store.retryTask('p', first.runId, first.runId, 'once'), /reconciled/)
  assert.equal(opts.store.get('p', first.runId).status, 'failed')
})

for (const session of [false, true]) {
  test(
    session
      ? 'committed session revision blocks branch rewind'
      : 'acknowledged downstream external write blocks branch rewind',
    async (t) => {
      let writes = 0
      const opts = setup(
        t,
        ({ messages }) => {
          const prompt = messages.find((x) => x.role === 'user').content
          if (prompt === 'child') throw Error('unavailable')
          const last = messages.at(-1)
          if (last.role === 'user') return ask('delegate', { tasks: [{ prompt: 'child', files: [] }] })
          if (last.callId === 'delegate' && !session) return ask('save', {})
          return say('partial')
        },
        {
          allowDelegation: true,
          tools: [writer(async () => ++writes)],
          ...(session && { sessionId: 'bound' }),
        },
      )
      const first = await runHarness(opts)
      const failed = opts.store.events('p', first.runId).find((e) => e.type === 'task.failed').taskId
      assert.throws(
        () => opts.store.retryTask('p', first.runId, failed, 'once'),
        session ? /Session already advanced/ : /Downstream external write/,
      )
      assert.equal(opts.store.get('p', first.runId).output, 'partial')
      assert.equal(writes, Number(!session))
    },
  )
}

test('a failed read is refreshed before retrying its dependent root acceptance', async (t) => {
  let ready = false,
    reads = 0
  const opts = setup(
    t,
    ({ messages }) => {
      const last = messages.at(-1)
      if (last.role === 'user') return ask('inspect', {})
      return say(JSON.parse(last.content) === true ? 'ready' : 'stale')
    },
    {
      tools: [
        {
          ...writer(async () => {
            reads++
            if (!ready) throw Error('temporarily offline')
            return true
          }),
          name: 'inspect',
          effect: 'read',
        },
      ],
      acceptOutput: async (text) =>
        text === 'ready' ? { accepted: true } : { accepted: false, feedback: 'Needs current input' },
      maxOutputRepairs: 0,
    },
  )
  const first = await runHarness(opts)
  assert.match(first.output, /acceptance failed/)
  ready = true
  opts.store.retryTask('p', first.runId, first.runId, 'retry')
  assert.equal((await runHarness({ ...opts, resume: true })).output, 'ready')
  assert.equal(reads, 2)
})

test('an irreversible write later in the same model tool batch blocks retry', async (t) => {
  const opts = setup(
    t,
    ({ messages }) => {
      const prompt = messages.find((x) => x.role === 'user').content
      if (prompt === 'child') throw Error('offline')
      if (messages.at(-1).role === 'user')
        return {
          text: '',
          calls: [
            ...ask('delegate', { tasks: [{ prompt: 'child', files: [] }] }).calls,
            ...ask('save', {}).calls,
          ],
        }
      return say('partial')
    },
    { allowDelegation: true, tools: [writer(async () => true)] },
  )
  const first = await runHarness(opts)
  const failed = opts.store.events('p', first.runId).find((e) => e.type === 'task.failed').taskId
  assert.throws(() => opts.store.retryTask('p', first.runId, failed, 'retry'), /Downstream external write/)
})
