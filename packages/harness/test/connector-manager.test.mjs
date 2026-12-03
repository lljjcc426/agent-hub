import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as tick } from 'node:timers/promises'
import { ConnectorManager, createWorkspace, SqliteRunStore, runHarness, subscribeRun } from '../dist/index.js'

const say = (text) => ({ text, calls: [] })
const ask = (name, args = {}, id = name) => ({
  text: '',
  calls: [{ id, name, arguments: JSON.stringify(args) }],
})
const ctx = {
  principal: 'alice',
  runId: 'run',
  taskId: 'root',
  operationId: 'id',
  signal: AbortSignal.timeout(5000),
}
const action = (name, execute, effect = 'read') => ({
  name,
  effect,
  description: name + ' information',
  inputSchema: { type: 'object', additionalProperties: false, properties: { number: { type: 'integer' } } },
  execute,
})
const grant = (tool, where) => ({ connection: 'docs', tool, ...(where && { where }) })
function setup(t, tools, options = {}) {
  const manager = new ConnectorManager()
  manager.register({ id: 'docs', principal: 'alice', revision: 'rev1', tools, ...options })
  const store = new SqliteRunStore(':memory:')
  t.after(() => store.close())
  const connectors = manager.bind(
    'alice',
    tools.map((t) => grant(t.name)),
  )
  const run = (step, extra = {}) =>
    runHarness({
      principal: 'alice',
      scopeKey: 'host/v1',
      requestId: 'req',
      prompt: 'root',
      provider: { id: 'test', step },
      store,
      connectors,
      ...extra,
    })
  return { manager, connectors, store, run }
}

test('principals, narrowing, schema checks, and independent cancellation of a shared live read', async (t) => {
  let reads = 0,
    writes = 0
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers()
  const { manager, connectors } = setup(
    t,
    [
      action('get', async (_, ctx) => {
        reads++
        entered.resolve()
        await release.promise
        ctx.signal.throwIfAborted()
        return { n: 3 }
      }),
      action('post', async () => ++writes, 'write'),
    ],
    { shareReads: true },
  )
  assert.throws(() => manager.bind('bob', [grant('get')]))
  assert.throws(() => connectors.narrow([grant('post')]))
  const child = connectors.narrow([grant('get', { number: 3 })])
  assert.throws(() => child.narrow([grant('get', { number: 4 })]))
  const tool = child.tools[0]
  await assert.rejects(tool.execute({ number: 4 }, ctx))
  await assert.rejects(connectors.tools[1].execute({ number: '4' }, ctx))
  const controller = new AbortController()
  const cancelled = tool.execute({ number: 3 }, { ...ctx, signal: controller.signal })
  await entered.promise
  const second = child.narrow([grant('get')]).tools[0].execute({ number: 3 }, { ...ctx, taskId: 'two' })
  await tick()
  controller.abort()
  await assert.rejects(cancelled)
  release.resolve()
  assert.deepEqual(await second, { n: 3 })
  assert.equal(reads, 1)
  assert.equal(writes, 0)
  await manager.disconnect('docs')
  assert.throws(() => child.assertCurrent())
  await assert.rejects(tool.execute({ number: 3 }, ctx))
})

test('asynchronous host ACL revocation withholds read results and prevents later dispatch', async (t) => {
  let allowed = true,
    calls = 0
  const { connectors } = setup(
    t,
    [
      action('get', async () => {
        calls++
        allowed = false
        return 'secret'
      }),
    ],
    {
      authorize: async () => {
        await tick()
        if (!allowed) throw Error('private host reason')
      },
      shareReads: true,
    },
  )
  const invoke = () => connectors.tools[0].execute({}, ctx)
  await assert.rejects(invoke(), /outside the current task grant/)
  await assert.rejects(invoke(), /outside the current task grant/)
  assert.equal(calls, 1)
})

test('task discovery offers only matches, defers large schemas and retains exact Unicode originals', async (t) => {
  const raw = '中文😀'.repeat(6500),
    tools = Array.from({ length: 14 }, (_, i) => action('entry_' + i, async () => i))
  const lookup = action('invoice', async () => ({ raw }))
  lookup.inputSchema.properties.number.description = 'explanation '.repeat(320)
  const { run } = setup(t, [...tools, lookup])
  let ref
  const result = await run(async ({ messages, tools }) => {
    const names = tools.map((t) => t.name),
      last = messages.at(-1)
    if (last.role === 'user') {
      assert.deepEqual(names, ['tool_search', 'tool_describe'])
      return ask('docs__invoice')
    }
    if (last.callId === 'docs__invoice') {
      assert.equal(JSON.parse(last.content).executed, false)
      return ask('tool_search', { query: 'invoice' })
    }
    if (last.callId === 'tool_search') {
      assert.ok(names.includes('docs__invoice'))
      assert.ok(!names.includes('docs__entry_0'))
      assert.ok(JSON.stringify(tools).length < 2600)
      return ask('tool_describe', { name: 'docs__invoice' })
    }
    if (last.callId === 'tool_describe') {
      assert.ok(JSON.parse(last.content).nextOffset)
      return ask('docs__invoice', {}, 'fetch')
    }
    if (last.callId === 'fetch') {
      const receipt = JSON.parse(last.content)
      assert.equal(receipt.retained, true)
      assert.ok(receipt.bytes > 3072)
      ref = receipt.ref
      assert.ok(names.includes('tool_result'))
      return ask('tool_result', { ref, offset: 4092, limit: 8 })
    }
    assert.equal(JSON.parse(last.content).text, [...JSON.stringify({ raw })].slice(4092, 4100).join(''))
    return say('ok')
  })
  assert.equal(result.output, 'ok')
})

test('file snapshot, narrow role, explicit child evidence handoff, and an ungranted sibling', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'roppo-granted-read-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'f'), 'x')
  const ws = await createWorkspace(dir)
  const { run } = setup(t, [action('get', async () => ({ raw: 'evidence'.repeat(1000) }))])
  const result = await run(
    ({ messages, tools }) => {
      const prompt = messages.find((m) => m.role === 'user').content,
        last = messages.at(-1),
        names = tools.map((t) => t.name)
      if (prompt === 'reader') {
        assert.ok(names.includes('file_read') && names.includes('docs__get'))
        if (last.role === 'user') return ask('docs__get', { number: 6 }, 'outside')
        if (last.callId === 'outside') {
          assert.equal(JSON.parse(last.content).executed, false)
          return ask('docs__get', { number: 5 }, 'inside')
        }
        return say(JSON.parse(last.content).ref)
      }
      if (prompt === 'other') {
        assert.ok(!names.includes('docs__get'))
        return say('private')
      }
      if (last.role === 'user')
        return ask('delegate', {
          tasks: [
            { prompt: 'reader', files: ['f'], role: 'reader' },
            { prompt: 'other', files: [] },
          ],
        })
      if (last.callId === 'delegate') {
        const [reader, other] = JSON.parse(last.content)
        assert.equal(other.output, 'private', JSON.stringify([reader, other]))
        assert.ok(names.includes('tool_result'))
        return ask('tool_result', { ref: reader.output, limit: 20 })
      }
      assert.match(JSON.parse(last.content).text, /evidence/)
      return say('joined')
    },
    { allowDelegation: true, ...ws, roles: { reader: { connectorGrants: [grant('get', { number: 5 })] } } },
  )
  assert.equal(result.output, 'joined')
})

test('Code Mode uses durable child approvals and counts every operation against the run budget', async (t) => {
  let posts = 0
  const { run, store } = setup(t, [action('post', async () => ++posts, 'write')])
  const runId = Promise.withResolvers()
  const step = ({ messages }) =>
    messages.at(-1).role === 'user'
      ? ask('code_mode', { source: 'return await tools.docs__post({number:1})' })
      : say(messages.at(-1).content)
  const work = run(step, {
    codeMode: true,
    approvals: { tools: ['docs__post'], timeoutMs: 3000 },
    onClaimed: (r) => runId.resolve(r.runId),
  })
  const id = await runId.promise
  for await (const event of subscribeRun(store, 'alice', id)) {
    if (event.type !== 'approval.requested') continue
    assert.equal(event.data.name, 'docs__post')
    assert.equal(posts, 0)
    store.decideApproval('alice', id, { challenge: event.data.challenge, decision: 'allow' })
    break
  }
  assert.equal((await work).output, '1')
  const blocked = await run(step, { requestId: 'tight', codeMode: true, limits: { maxToolCalls: 1 } })
  assert.match(blocked.output, /budget/i)
  assert.equal(posts, 1)
})

test('ambiguous program write persists the child operation, halts inference and resumes after reconciliation without a second write', async (t) => {
  let writes = 0,
    steps = 0
  const { run, store } = setup(t, [
    action(
      'send',
      async () => {
        writes++
        throw Error('reply lost')
      },
      'write',
    ),
  ])
  const step = ({ messages }) => {
    steps++
    return messages.at(-1).role === 'user'
      ? ask('code_mode', { source: 'return await tools.docs__send({})' })
      : say(messages.at(-1).content)
  }
  const first = await run(step, { codeMode: true })
  assert.equal(first.status, 'failed')
  assert.equal(steps, 1)
  const event = store.events('alice', first.runId).find((e) => e.type === 'tool.unknown')
  assert.equal(event.data.name, 'docs__send')
  store.reconcile('alice', first.runId, event.data.operationId, {
    executed: true,
    result: { messageId: 'f1' },
  })
  const final = await run(step, { codeMode: true, resume: true })
  assert.equal(final.status, 'completed')
  assert.match(final.output, /f1/)
  assert.equal(writes, 1)
})

test('revoked evidence prevents the next model request, including after a large result was retained', async (t) => {
  let allowed = true,
    wire = 0
  const { run, store } = setup(t, [action('get', async () => ({ private: 'secret'.repeat(1500) }))], {
    authorize: () => {
      if (!allowed) throw Error('expired')
    },
  })
  const record = store.journal.bind(store)
  store.journal = (...args) => {
    const journal = record(...args)
    const put = journal.put.bind(journal)
    journal.put = (key, value, event) => {
      put(key, value, event)
      if (event?.type === 'tool.completed') allowed = false
    }
    return journal
  }
  const result = await run(() => {
    wire++
    return ask('docs__get')
  })
  assert.equal(result.status, 'failed')
  assert.equal(wire, 1)
})

test('connector-only coordinators expose role and prompt, and accept old empty file lists', async (t) => {
  const { run } = setup(t, [action('get', async () => 1)])
  const result = await run(
    ({ messages, tools }) => {
      if (messages.find((m) => m.role === 'user').content === 'assistant') {
        assert.deepEqual(
          tools.map((t) => t.name),
          ['docs__get'],
        )
        return say('ok')
      }
      if (messages.at(-1).role === 'user') {
        assert.deepEqual(
          tools.map((t) => t.name),
          ['delegate'],
        )
        assert.equal(tools[0].inputSchema.properties.tasks.items.properties.files, undefined)
        return ask('delegate', {
          tasks: [
            { prompt: 'assistant', role: 'reader' },
            { prompt: 'assistant', role: 'reader', files: [] },
          ],
        })
      }
      assert.deepEqual(
        JSON.parse(messages.at(-1).content).map((r) => r.output),
        ['ok', 'ok'],
      )
      return say('done')
    },
    {
      allowDelegation: true,
      toolExposure: { rootActions: [] },
      roles: { reader: { connectorGrants: [grant('get')] } },
    },
  )
  assert.equal(result.output, 'done')
})

test('a deduplicated completed answer rechecks its recorded grants before exposing the answer to the host callback', async (t) => {
  let allowed = true,
    returned = false
  const { run } = setup(t, [action('get', async () => 'private')], {
    authorize: () => {
      if (!allowed) throw Error('denied')
    },
  })
  const step = ({ messages }) => (messages.at(-1).role === 'user' ? ask('docs__get') : say('private'))
  assert.equal((await run(step)).output, 'private')
  allowed = false
  await assert.rejects(
    run(step, {
      onClaimed: () => {
        returned = true
      },
    }),
    /outside the current task grant/,
  )
  assert.equal(returned, false)
})
