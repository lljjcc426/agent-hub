import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createWorkspace, runHarness, SqliteRunStore, subscribeRun } from '../dist/index.js'

const ask = (name, args) => ({ text: '', calls: [{ id: name, name, arguments: JSON.stringify(args) }] })
const say = (text) => ({ text, calls: [] })
const save = (execute) => ({
  name: 'save',
  description: 'record',
  inputSchema: { type: 'object' },
  effect: 'write',
  execute,
})
async function setup(t, step, extra = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'approval-recovery-'))
  const store = new SqliteRunStore(join(dir, 'state.sqlite'))
  t.after(async () => {
    store.close()
    await rm(dir, { recursive: true, force: true })
  })
  const opts = {
    provider: { id: 'fixture', step },
    store,
    principal: 'p',
    scopeKey: 'scope',
    requestId: 'original',
    prompt: 'root',
    ...extra,
  }
  return { store, dir, opts }
}
async function approve(store, runId, inspect) {
  for await (const e of subscribeRun(store, 'p', runId, { pollMs: 1 })) {
    if (e.type !== 'approval.requested') continue
    const req = store.journal('p', runId).read('approval/' + e.data.challenge)
    const decision = await inspect(req)
    if (decision) store.decideApproval('p', runId, { challenge: e.data.challenge, decision })
  }
}

for (const kind of ['stop', 'expiry']) {
  test('approved write observes ' + kind + ' during intent persistence before actual dispatch', async (t) => {
    let calls = 0,
      runId
    const { store, opts } = await setup(
      t,
      ({ messages }) => (messages.at(-1).role === 'tool' ? say(messages.at(-1).content) : ask('save', {})),
      {
        approvals: { tools: ['save'], timeoutMs: 4000 },
        tools: [save(async () => ++calls)],
        onClaimed: (r) => {
          runId = r.runId
        },
      },
    )
    const clock = Date.now.bind(Date)
    let offset = 0
    t.mock.method(Date, 'now', () => clock() + offset)
    const open = store.journal.bind(store)
    store.journal = (...args) => {
      const journal = open(...args)
      return {
        ...journal,
        put: (key, value, event) => {
          journal.put(key, value, event)
          if (event?.type === 'tool.started') {
            if (kind === 'stop')
              store.command('p', runId, {
                id: 'operator-stop',
                taskId: runId,
                action: 'stop',
                text: 'stopped',
              })
            else offset = 5000
          }
        },
      }
    }
    const running = runHarness(opts)
    await approve(store, runId, () => 'allow')
    const result = await running
    assert.equal(calls, 0)
    assert.equal(result.status, kind === 'stop' ? 'cancelled' : 'completed')
    assert.equal(store.events('p', runId).filter((e) => e.type === 'tool.rejected').length, 1)
    assert.equal(store.events('p', runId).filter((e) => e.type === 'tool.unknown').length, 0)
  })
}

test('pinning file_edit approval covers file_patch even if the caller mutates the policy array', async (t) => {
  const policy = { tools: ['file_edit'], timeoutMs: 4000 }
  let runId
  const { store, dir, opts } = await setup(t, ({ messages }) => {
    const last = messages.at(-1)
    if (last.role === 'user') return ask('file_read', { path: 'note' })
    if (last.callId === 'file_read')
      return ask('file_patch', {
        path: 'note',
        revision: JSON.parse(last.content).revision,
        edits: [{ oldText: 'old', newText: 'new' }],
      })
    return say(last.content)
  })
  await writeFile(join(dir, 'note'), 'old')
  const workspace = await createWorkspace(dir, { writable: true, extendedTools: true })
  const running = runHarness({
    ...opts,
    ...workspace,
    approvals: policy,
    onClaimed: (r) => {
      runId = r.runId
      policy.tools.length = 0
    },
  })
  let challenges = 0
  await approve(store, runId, (request) => {
    challenges++
    assert.equal(request.name, 'file_patch')
    assert.equal(request.args.edits[0].newText, 'new')
    return 'deny'
  })
  await running
  assert.equal(challenges, 1)
  assert.equal(await readFile(join(dir, 'note'), 'utf8'), 'old')
})

test('an aliased whole-file policy covers an aliased root patch, private child patch and parent apply', async t => {
  const patch = revision => ({ path: 'note', revision, edits: [{ oldText: 'old', newText: 'new' }] })
  let runId, revision
  const { store, dir, opts } = await setup(t, ({ messages }) => {
    const prompt = messages.find(m => m.role === 'user').content, last = messages.at(-1)
    if (prompt === 'child') {
      if (last.role === 'user') return ask('file_read', { path: 'note' })
      if (last.callId === 'file_read') {
        revision = JSON.parse(last.content).revision
        return ask('file_patch', patch(revision))
      }
      assert.equal(JSON.parse(last.content).path, 'note')
      return say('staged')
    }
    if (last.role === 'user') return ask('delegate', { tasks: [{ prompt: 'child', files: ['note'], writeFiles: ['note'] }] })
    if (last.callId === 'delegate') return ask('apply_artifact', { id: JSON.parse(last.content)[0].artifacts[0].id })
    assert.equal(JSON.parse(last.content).executed, false)
    return last.callId === 'apply_artifact' ? ask('patch_text', patch(revision)) : say('done')
  })
  await writeFile(join(dir, 'note'), 'old')
  const ws = await createWorkspace(dir, { writable: true, extendedTools: true })
  const alias = (original, name) => ({ ...ws.tools.find(tool => tool.name === original), name })
  const running = runHarness({ ...opts, ...ws, allowDelegation: true,
    tools: [...ws.tools, alias('file_edit', 'replace_text'), alias('file_patch', 'patch_text')],
    approvals: { tools: ['replace_text'], timeoutMs: 4000 }, onClaimed: run => { runId = run.runId } })
  const requests = []
  await approve(store, runId, async req => {
    requests.push(req.name)
    assert.equal(await readFile(join(dir, 'note'), 'utf8'), 'old')
    return req.name === 'file_patch' ? 'allow' : 'deny'
  })
  assert.equal((await running).output, 'done')
  assert.deepEqual(requests, ['file_patch', 'apply_artifact', 'patch_text'])
  assert.equal(await readFile(join(dir, 'note'), 'utf8'), 'old')
})

for (const restricted of [false, true]) {
  test(
    restricted
      ? 'root schema limits the underlying artifact mutation'
      : 'artifact approval carries the exact underlying file edit',
    async (t) => {
      let runId
      const { store, dir, opts } = await setup(t, ({ messages }) => {
        const prompt = messages.find((m) => m.role === 'user').content,
          last = messages.at(-1)
        if (prompt === 'child')
          return last.role === 'tool'
            ? say('prepared')
            : ask('file_edit', { path: 'note', revision: 'new', text: 'private' })
        if (last.role === 'user')
          return ask('delegate', { tasks: [{ prompt: 'child', files: ['note'], writeFiles: ['note'] }] })
        if (last.callId === 'delegate')
          return ask('apply_artifact', { id: JSON.parse(last.content)[0].artifacts[0].id })
        return say(last.content)
      })
      const ws = await createWorkspace(dir, { writable: true })
      const tools = ws.tools.map((tool) =>
        tool.name === 'file_edit' && restricted
          ? {
              ...tool,
              inputSchema: {
                allOf: [tool.inputSchema, { type: 'object', properties: { text: { const: 'allowed' } } }],
              },
            }
          : tool,
      )
      const running = runHarness({
        ...opts,
        ...ws,
        tools,
        allowDelegation: true,
        approvals: { tools: ['file_edit'], timeoutMs: 4000 },
        onClaimed: (r) => {
          runId = r.runId
        },
      })
      const names = []
      await approve(store, runId, async (req) => {
        names.push(req.name)
        if (req.name === 'apply_artifact') {
          assert.deepEqual(req.args.fileEdit, { path: 'note', text: 'private', revision: 'new' })
          await assert.rejects(stat(join(dir, 'note')), { code: 'ENOENT' })
        }
        return 'allow'
      })
      const result = await running
      assert.equal(result.status, 'completed', result.output)
      if (restricted) {
        assert.deepEqual(names, ['file_edit'])
        assert.match(result.output, /root tool schema/)
        await assert.rejects(stat(join(dir, 'note')), { code: 'ENOENT' })
      } else {
        assert.deepEqual(names, ['file_edit', 'apply_artifact'])
        assert.equal(await readFile(join(dir, 'note'), 'utf8'), 'private')
      }
    },
  )
}

test('a pending challenge from an unsuccessful attempt cannot authorize a retried call with identical arguments', async (t) => {
  let runId,
    fail = true,
    wrote = 0
  const { store, opts } = await setup(
    t,
    ({ messages }) => (messages.at(-1).role === 'user' ? ask('save', { x: 1 }) : say('done')),
    {
      approvals: { tools: ['save'], timeoutMs: 6000 },
      tools: [save(async () => ++wrote)],
      onClaimed: (r) => {
        runId = r.runId
      },
    },
  )
  const open = store.journal.bind(store)
  store.journal = (...args) => {
    const log = open(...args)
    return {
      ...log,
      read: (key) => {
        if (fail && key.startsWith('decision/')) throw Error('temporarily unavailable')
        return log.read(key)
      },
    }
  }
  const first = await runHarness(opts)
  assert.equal(first.status, 'failed')
  const prior = store.events('p', runId).find((e) => e.type === 'approval.requested').data.challenge
  fail = false
  store.retryTask('p', runId, runId, 'retry')
  const running = runHarness({ ...opts, resume: true })
  let replacement
  await approve(store, runId, (req) => {
    if (req.challenge === prior) return undefined
    replacement = req.challenge
    assert.equal(req.attemptId, runId + '/2')
    assert.throws(
      () => store.decideApproval('p', runId, { challenge: prior, decision: 'allow' }),
      /earlier attempt/,
    )
    return 'allow'
  })
  assert.equal((await running).output, 'done')
  assert.ok(replacement && replacement !== prior)
  assert.equal(wrote, 1)
})

test('active event subscription continues from an old terminal page when consumer requests a retry', async (t) => {
  let offline = true
  const { store, opts } = await setup(t, () => {
    if (offline) throw Error('offline')
    return say('restored')
  })
  const first = await runHarness(opts)
  const stream = subscribeRun(store, 'p', first.runId, { pollMs: 1 })
  const head = await stream.next()
  assert.equal(head.value.type, 'run.started')
  store.retryTask('p', first.runId, first.runId, 'retry')
  offline = false
  await runHarness({ ...opts, resume: true })
  const events = [head.value]
  for await (const e of stream) events.push(e)
  assert.equal(events.at(-1).type, 'run.completed')
  assert.ok(events.some((e) => e.type === 'run.retry_requested'))
  assert.deepEqual(
    events.map((e) => e.sequence),
    events.map((_, i) => i + 1),
  )
})

function checkpointModel({ messages }, kind) {
  function say(text) {
    return { text, calls: [] }
  }
  function ask(name, args) {
    return { text: '', calls: [{ id: name, name, arguments: JSON.stringify(args) }] }
  }
  const first = messages.find((m) => m.role === 'user'),
    last = messages.at(-1)
  if (first.content === 'child') return say('confirmed-child')
  if (messages.length === 1) return ask('spawn_tasks', { tasks: [{ prompt: 'child', files: [] }] })
  if (last.callId === 'spawn_tasks') {
    return kind === 'implicit'
      ? say('unjoined')
      : ask('wait_tasks', { ids: JSON.parse(last.content).map((t) => t.taskId), mode: 'all' })
  }
  return say(last.content.includes('confirmed-child') ? 'joined' : 'missing report')
}
for (const kind of ['implicit', 'explicit']) {
  test(
    kind + ' join replays a parent receipt after process death before the observed flags are written',
    async (t) => {
      const { dir, store, opts } = await setup(t, (request) => checkpointModel(request, kind), {
        asyncTeam: true,
        allowDelegation: true,
      })
      const url = new URL('../dist/index.js', import.meta.url).href
      const script = `import {SqliteRunStore,runHarness} from ${JSON.stringify(url)};
    const model=${checkpointModel.toString()}; const kind=process.argv[2];
    const store=new SqliteRunStore(process.argv[1]); const original=store.journal.bind(store);
    store.journal=(...args)=>{const j=original(...args);return {...j,put:(key,value,event)=>{
      j.put(key,value,event);
      if(kind==='implicit'?key.startsWith('join/'):event?.type==='tool.completed'&&event.data.name==='wait_tasks') process.exit(73);
    }}};
    await runHarness({provider:{id:'fixture',step:r=>model(r,kind)},store,principal:'p',scopeKey:'scope',requestId:'original',prompt:'root',asyncTeam:true,allowDelegation:true});`
      const crash = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', script, join(dir, 'state.sqlite'), kind],
        { encoding: 'utf8' },
      )
      assert.equal(crash.status, 73, crash.stderr)
      const run = await runHarness({ ...opts, resume: true })
      assert.equal(run.output, 'joined')
      const events = store.events('p', run.runId)
      assert.equal(events.filter((e) => e.taskId !== run.runId && e.type === 'model.completed').length, 1)
      assert.equal(events.filter((e) => e.type === 'run.resumed').length, 1)
    },
  )
}

test('a resumed synchronous delegate can read a full page after its compact receipt was committed', async t => {
  const { dir, store, opts } = await setup(t, ({ messages, tools }) => {
    const last = messages.at(-1)
    if (last.callId === 'delegate') {
      assert.ok(tools.some(tool => tool.name === 'task_result'))
      const [report] = JSON.parse(last.content)
      return ask('task_result', { id: report.taskId, offset: report.nextOffset })
    }
    assert.equal(last.callId, 'task_result')
    return say(JSON.parse(last.content).output.endsWith('exact tail') ? 'recovered' : 'bad page')
  }, { allowDelegation: true })
  const url = new URL('../dist/index.js', import.meta.url).href
  const script = `import {SqliteRunStore,runHarness} from ${JSON.stringify(url)};
    const store=new SqliteRunStore(process.argv[1]), journal=store.journal.bind(store);
    store.journal=(...args)=>{const j=journal(...args);return {...j,put:(k,v,e)=>{
      j.put(k,v,e); if(e?.type==='tool.completed' && e.data.name==='delegate') process.exit(73)
    }}};
    const step=({messages})=>messages[0].role==='system'?{text:'汉'.repeat(1200)+'exact tail',calls:[]}:
      {text:'',calls:[{id:'delegate',name:'delegate',arguments:JSON.stringify({tasks:[{prompt:'child',files:[]}]})}]};
    await runHarness({provider:{id:'fixture',step},store,principal:'p',scopeKey:'scope',requestId:'original',
      prompt:'root',allowDelegation:true});`
  const crash = spawnSync(process.execPath, ['--input-type=module', '-e', script, join(dir, 'state.sqlite')], { encoding: 'utf8' })
  assert.equal(crash.status, 73, crash.stderr)
  const run = await runHarness({ ...opts, resume: true })
  assert.equal(run.output, 'recovered')
  assert.equal(store.events('p', run.runId).filter(e => e.taskId !== run.runId && e.type === 'model.completed').length, 1)
})
