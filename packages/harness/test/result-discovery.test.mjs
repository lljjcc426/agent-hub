import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import test from 'node:test'
import { ConnectorManager, runHarness, SqliteRunStore } from '../dist/index.js'

const tool = (name, execute) => ({
  name,
  execute,
  effect: 'read',
  description: name,
  inputSchema: { type: 'object' },
})
const call = (name, args, id = name) => ({ text: '', calls: [{ name, id, arguments: JSON.stringify(args) }] })
const done = (text) => ({ text, calls: [] })
function run(store, step, options = {}) {
  return runHarness({
    store,
    provider: { id: 'fixture', step },
    principal: 'p',
    requestId: 'r',
    prompt: 'go',
    scopeKey: 'scope',
    ...options,
  })
}
const data = { raw: '文😀'.repeat(6200) + '\u0000 end' }
const raw = JSON.stringify(data)

for (const mode of ['flat', 'connector', 'program', 'no journal']) {
  test(mode + ' returns a recoverable original via the public run loop', async (t) => {
    const db = new SqliteRunStore(':memory:')
    t.after(() => db.close())
    const testTool = tool('fetch', async () => data)
    const manager = new ConnectorManager()
    manager.register({ id: 'docs', principal: 'p', revision: '1', tools: [testTool] })
    const store =
      mode === 'no journal'
        ? Object.fromEntries(['claim', 'get', 'append', 'finish', 'events'].map((k) => [k, db[k].bind(db)]))
        : db
    let ref
    const pages = []
    const result = await run(
      store,
      ({ messages, tools }) => {
        const last = messages.at(-1)
        if (last.role === 'user') {
          assert.ok(!tools.some((t) => t.name === 'tool_result'))
          return mode === 'program'
            ? call('code_mode', { source: 'return await tools.fetch({}, {receipt:true})' })
            : call(mode === 'connector' ? 'docs__fetch' : 'fetch', {})
        }
        if (!ref) {
          const receipt = JSON.parse(last.content)
          assert.equal(receipt.retained, true)
          assert.equal(receipt.bytes, Buffer.byteLength(raw))
          assert.equal(receipt.sha256, createHash('sha256').update(raw).digest('hex'))
          assert.equal(receipt.durability, mode === 'no journal' ? 'invocation' : 'process')
          ref = receipt.ref
          assert.match(ref, /^[a-f0-9]{64}$/)
          assert.ok(tools.some((t) => t.name === 'tool_result'))
          return call('tool_result', { ref, limit: 2048 }, 'page-0')
        }
        const page = JSON.parse(last.content)
        pages.push(page.text)
        return page.nextOffset === null
          ? done('ok')
          : call('tool_result', { ref, offset: page.nextOffset, limit: 2048 }, 'page-' + page.nextOffset)
      },
      mode === 'connector'
        ? { connectors: manager.bind('p', [{ connection: 'docs', tool: 'fetch' }]) }
        : { tools: [testTool], codeMode: mode === 'program' },
    )
    assert.equal(result.output, 'ok')
    assert.equal(pages.join(''), raw)
  })
}

test('file SQLite original survives reopen, is scoped by principal and run, and has bounded Unicode pages', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'roppo-body-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'store.sqlite'),
    db = new SqliteRunStore(file)
  let receipt
  const record = await run(
    db,
    ({ messages }) => {
      if (messages.at(-1).role === 'user') return call('fetch', {})
      receipt = JSON.parse(messages.at(-1).content)
      return done('ok')
    },
    { tools: [tool('fetch', async () => data)] },
  )
  db.close()
  assert.equal(receipt.durability, 'durable')
  const reopened = new SqliteRunStore(file)
  t.after(() => reopened.close())
  assert.equal(reopened.journal('p', record.runId).read('original/' + receipt.ref).sha256, receipt.sha256)
  assert.equal(
    reopened.originalBodies.page('p', record.runId, receipt.ref, 4095, 10),
    [...raw].slice(4095, 4105).join(''),
  )
  assert.equal(reopened.originalBodies.page('other', record.runId, receipt.ref, 0, 10), undefined)
  assert.equal(reopened.originalBodies.page('p', 'other', receipt.ref, 0, 10), undefined)
})

test('host controls maximum size, location and expiry without replaying a completed write', async (t) => {
  const db = new SqliteRunStore(':memory:')
  t.after(() => db.close())
  let writes = 0,
    body,
    ref
  const storage = {
    id: 'bucket/rev1',
    durability: 'durable',
    put(principal, runId, id, text, expiresAt) {
      body = { principal, runId, id, text, expiresAt }
    },
    page() {
      assert.fail('expired record reached storage')
    },
  }
  const tools = [
    {
      ...tool('write', async () => {
        writes++
        return data
      }),
      effect: 'write',
    },
  ]
  const capped = await run(
    db,
    ({ messages }) => (messages.at(-1).role === 'user' ? call('write', {}) : done(messages.at(-1).content)),
    { tools, resultRetention: { maxBytes: 32000 } },
  )
  assert.equal(JSON.parse(capped.output).reason, 'original_size_limit')
  assert.equal(JSON.parse(capped.output).ref, undefined)
  const expires = await run(
    db,
    async ({ messages }) => {
      const last = messages.at(-1)
      if (last.role === 'user') return call('write', {})
      if (last.callId === 'write') {
        ref = JSON.parse(last.content).ref
        await wait(Math.max(0, body.expiresAt - Date.now()) + 5)
        return call('tool_result', { ref })
      }
      return done(last.content)
    },
    { tools, resultRetention: { store: storage, ttlMs: 50 }, requestId: 'expiring' },
  )
  assert.equal(body.text, raw)
  assert.equal(body.principal, 'p')
  assert.equal(body.id, ref)
  assert.match(expires.output, /Original unavailable/)
  assert.equal(writes, 2)
})

test('two searches keep independent callable tools, rotate schemas and deterministically evict the oldest', async (t) => {
  const db = new SqliteRunStore(':memory:')
  t.after(() => db.close())
  const names = ['alpha', 'beta', 'gamma', ...Array.from({ length: 8 }, (_, i) => 'other_' + i)]
  const hits = []
  const tools = names.map((name) =>
    tool(name, async () => {
      hits.push(name)
      return name
    }),
  )
  const record = await run(
    db,
    ({ messages, tools }) => {
      const last = messages.at(-1),
        offered = tools.map((t) => t.name)
      switch (last.callId) {
        case undefined:
          return call('tool_search', { query: 'alpha' }, 'a')
        case 'a':
          return call('tool_search', { query: 'beta' }, 'b')
        case 'b':
          assert.ok(!offered.includes('alpha') && offered.includes('beta'))
          return call('code_mode', { source: 'return [await tools.alpha({}), await tools.beta({})]' }, 'ab')
        case 'ab':
          assert.deepEqual(JSON.parse(last.content), ['alpha', 'beta'])
          return call('tool_search', { query: 'gamma' }, 'g')
        case 'g':
          return call('alpha', {}, 'expired')
        case 'expired':
          assert.equal(JSON.parse(last.content).executed, false)
          return call('beta', {}, 'hidden')
        case 'hidden':
          assert.equal(last.content, '"beta"')
          return call('code_mode', { source: 'return await tools.other_0({})' }, 'undiscovered')
        default:
          return done(last.content)
      }
    },
    { tools, codeMode: true, toolExposure: { maxActive: 2 } },
  )
  assert.match(record.output, /Tool program failed/i)
  assert.deepEqual(hits, ['alpha', 'beta', 'beta'])
})

for (const legacy of [false, true])
  test(
    (legacy ? 'v5' : 'v6') + ' takeover pages a confirmed write from the dead process without redispatch',
    async (t) => {
      const dir = await mkdtemp(join(tmpdir(), 'roppo-recover-original-'))
      t.after(() => rm(dir, { force: true, recursive: true }))
      const file = join(dir, 'journal.sqlite')
      const url = new URL('../dist/index.js', import.meta.url).href
      const script = `import {runHarness,SqliteRunStore} from ${JSON.stringify(url)};
    const run=${run.toString()}, tool=${tool.toString()}, call=${call.toString()};
    await run(new SqliteRunStore(process.argv[1]),({messages})=>{
      if(messages.at(-1).role==='tool') process.exit(73);
      return call('write',{});
    },{tools:[{...tool('write',async()=> '😀'.repeat(11000)),effect:'write'}]});`
      const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, file], {
        encoding: 'utf8',
      })
      assert.equal(child.status, 73, child.stderr)
      if (legacy) {
        const old = new DatabaseSync(file)
        const { run_id: id, raw: body } = old.prepare('SELECT run_id,raw FROM original_bodies').get()
        const checkpoint = old
          .prepare("SELECT key,value FROM checkpoints WHERE run_id=? AND key LIKE 'tool/%'")
          .get(id)
        const op = checkpoint.key.slice(5),
          row = JSON.parse(checkpoint.value),
          receipt = JSON.parse(row.content)
        const previous = JSON.parse(
          old
            .prepare('SELECT value FROM checkpoints WHERE run_id=? AND key=?')
            .get(id, 'original/' + receipt.ref).value,
        )
        const put = old.prepare('INSERT OR REPLACE INTO checkpoints(run_id,key,value) VALUES(?,?,?)')
        const parts = body.match(/[\s\S]{1,4096}/gu)
        parts.forEach((text, i) => put.run(id, 'original-part/' + op + '/' + i, JSON.stringify({ text })))
        put.run(
          id,
          'original/' + op,
          JSON.stringify({
            taskId: id,
            name: 'write',
            args: {},
            characters: previous.characters,
            bytes: previous.bytes,
            sha256: previous.sha256,
            parts: parts.length,
          }),
        )
        old.prepare('DELETE FROM checkpoints WHERE run_id=? AND key=?').run(id, 'original/' + receipt.ref)
        delete receipt.durability
        put.run(
          id,
          checkpoint.key,
          JSON.stringify({ ...row, content: JSON.stringify({ ...receipt, ref: op }) }),
        )
        old.exec('DROP TABLE original_bodies; PRAGMA user_version=5')
        old.close()
      }
      const db = new SqliteRunStore(file)
      t.after(() => db.close())
      const record = await run(
        db,
        ({ messages, tools }) => {
          const last = messages.at(-1)
          if (last.callId === 'write') {
            const receipt = JSON.parse(last.content)
            assert.equal(receipt.durability, legacy ? undefined : 'durable')
            assert.ok(tools.some((t) => t.name === 'tool_result'))
            return call('tool_result', { ref: receipt.ref, offset: 10999, limit: 8 })
          }
          return done(JSON.parse(last.content).text)
        },
        {
          resume: true,
          tools: [{ ...tool('write', async () => assert.fail('write was replayed')), effect: 'write' }],
        },
      )
      assert.equal(record.output, '😀😀"')
      const events = db.events('p', record.runId)
      assert.equal(events.filter((e) => e.type === 'tool.started' && e.data.name === 'write').length, 1)
      assert.equal(events.filter((e) => e.type === 'run.resumed').length, 1)
    },
  )

test('flat registration preserves a host tool named tool_result and advertises the selected reader', async (t) => {
  const db = new SqliteRunStore(':memory:')
  t.after(() => db.close())
  const record = await run(
    db,
    ({ messages }) => {
      const last = messages.at(-1)
      if (last.role === 'user') return call('tool_result', {})
      if (last.callId === 'tool_result') {
        const receipt = JSON.parse(last.content)
        assert.equal(receipt.reader, 'tool_result_2')
        return call(receipt.reader, { ref: receipt.ref, limit: 5 })
      }
      return done(JSON.parse(last.content).text)
    },
    { tools: [tool('tool_result', async () => data)] },
  )
  assert.equal(record.output, raw.slice(0, 5))
})
