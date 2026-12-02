import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { createMemoryWorkspace, runHarness, SqliteRunStore } from '../dist/index.js'

const hash = (value) => createHash('sha256').update(value).digest('hex')
const call = (id, name, args) => ({ id, name, arguments: JSON.stringify(args) })
const batch = (...calls) => ({ calls, text: '' })
const final = (text) => ({ calls: [], text })
const page = (id, offset, limit) => call(id, 'file_read', { path: 'note', offset, limit })
const edit = (id, revision, text) => call(id, 'file_edit', { path: 'note', revision, text })
const context = { signal: new AbortController().signal }
async function run(t, workspace, step, extra = {}) {
  const store = new SqliteRunStore(':memory:')
  t.after(() => store.close())
  const run = await runHarness({
    ...workspace,
    store,
    principal: 'p',
    scopeKey: workspace.scopeKey,
    requestId: 'r',
    prompt: 'root',
    provider: { id: 'fixture', step },
    ...extra,
  })
  assert.equal(run.status, 'completed', run.output)
  return { run, events: store.events('p', run.runId, 0, 1000) }
}

test('overlapping and disjoint out-of-order Unicode pages join without authorizing gaps', async (t) => {
  const text = 'A🐈BC🧪D',
    rev = hash(text)
  const ws = createMemoryWorkspace({ note: text }, { writable: true })
  let turn = 0
  const { events } = await run(t, ws, ({ messages }) => {
    switch (turn++) {
      case 0:
        return batch(page('tail', 4, 2), page('head', 0, 2), page('overlap', 1, 1), page('beyond', 80, 2))
      case 1:
        return batch(edit('gap', rev, 'truncated'))
      case 2:
        assert.match(messages.at(-1).content, /offset 2/)
        return batch(page('middle', 2, 2))
      case 3:
        return batch(edit('complete', rev, 'verified'))
      default:
        return final('done')
    }
  })
  assert.deepEqual(
    events.filter((e) => e.data.name === 'file_edit').map((e) => e.type),
    ['tool.rejected', 'tool.started', 'tool.completed'],
  )
  assert.equal((await ws.captureFiles(['note'], context)).note.text, 'verified')
})

test('search revisions allow an exact CAS patch while empty files and new paths have explicit write semantics', async (t) => {
  const text = 'old line\nleave this line\n',
    ws = createMemoryWorkspace({ note: text, empty: '' }, { writable: true, extendedTools: true })
  let turn = 0
  await run(t, ws, ({ messages }) => {
    const last = messages.at(-1)
    switch (turn++) {
      case 0:
        return batch(call('s', 'file_search', { paths: ['note'], query: 'old' }))
      case 1:
        return batch(edit('digest-only', JSON.parse(last.content).matches[0].revision, 'short'))
      case 2:
        assert.match(last.content, /offset 0/)
        return batch(
          call('patch', 'file_patch', {
            path: 'note',
            revision: hash(text),
            edits: [{ oldText: 'old', newText: 'new' }],
          }),
        )
      case 3:
        return batch(call('past-empty', 'file_read', { path: 'empty', offset: 9 }))
      case 4:
        return batch(call('empty-gap', 'file_edit', { path: 'empty', revision: hash(''), text: 'bad' }))
      case 5:
        assert.match(last.content, /offset 0/)
        return batch(call('empty-read', 'file_read', { path: 'empty' }))
      case 6:
        return batch(
          call('empty-write', 'file_edit', { path: 'empty', revision: hash(''), text: 'checked' }),
          call('new-write', 'file_edit', { path: 'created', revision: 'new', text: 'new file' }),
        )
      default:
        return final('done')
    }
  })
  const files = await ws.captureFiles(['note', 'empty', 'created'], context)
  assert.deepEqual(
    Object.values(files).map((f) => f.text),
    ['new line\nleave this line\n', 'checked', 'new file'],
  )
})

test('oversize page previews and a read of an identical sibling path do not grant replacement', async (t) => {
  // Escaped control characters exceed the durable model-visible result bound even when a full logical page was read.
  const text = '\x01'.repeat(7000),
    rev = hash(text)
  const ws = createMemoryWorkspace({ note: text, twin: text }, { writable: true })
  let turn = 0
  await run(t, ws, ({ messages }) => {
    const last = messages.at(-1)
    switch (turn++) {
      case 0:
        return batch(page('oversize', 0, 8000))
      case 1:
        assert.equal(JSON.parse(last.content).truncated, true)
        return batch(edit('invisible', rev, 'bad'))
      case 2:
        assert.match(last.content, /offset 0/)
        return batch(
          call('twin1', 'file_read', { path: 'twin', offset: 0, limit: 3500 }),
          call('twin2', 'file_read', { path: 'twin', offset: 3500, limit: 3500 }),
        )
      case 3:
        return batch(edit('wrong-path', rev, 'bad'))
      case 4:
        assert.match(last.content, /offset 0/)
        return final('safe')
    }
  })
  assert.equal((await ws.captureFiles(['note'], context)).note.revision, rev)
})

test('child and parent keep separate evidence; a complete child proposal can be applied with root CAS', async (t) => {
  const text = 'all source',
    rev = hash(text),
    ws = createMemoryWorkspace({ note: text }, { writable: true })
  let root = 0,
    child = 0,
    proposal
  const { events } = await run(
    t,
    ws,
    ({ messages }) => {
      const first = messages.find((m) => m.role === 'user').content,
        last = messages.at(-1)
      if (first === 'worker') {
        switch (child++) {
          case 0:
            return batch(edit('blind', rev, 'partial'))
          case 1:
            assert.match(last.content, /offset 0/)
            return batch(page('all', 0, 20))
          case 2:
            return batch(edit('propose', rev, 'authorized'))
          default:
            return final('proposal ready')
        }
      }
      switch (root++) {
        case 0:
          return batch(page('prefix', 0, 1))
        case 1:
          return batch(
            call('d', 'delegate', { tasks: [{ prompt: 'worker', files: ['note'], writeFiles: ['note'] }] }),
          )
        case 2:
          proposal = JSON.parse(last.content)[0].artifacts[0].id
          return batch(edit('borrow', rev, 'invalid'))
        case 3:
          assert.match(last.content, /offset 1/)
          return batch(call('apply', 'apply_artifact', { id: proposal }))
        default:
          return final('done')
      }
    },
    { allowDelegation: true },
  )
  assert.equal((await ws.captureFiles(['note'], context)).note.text, 'authorized')
  assert.equal(events.filter((e) => e.type === 'tool.rejected' && e.data.name === 'file_edit').length, 2)
  assert.equal(
    events.filter((e) => e.type === 'tool.completed' && e.data.name === 'apply_artifact').length,
    1,
  )
})

test('a custom host tool with the same file_edit name retains its own contract', async (t) => {
  const ws = createMemoryWorkspace({ note: 'content' })
  let writes = 0
  const tools = [
    {
      name: 'file_edit',
      description: 'Host-defined recording tool',
      effect: 'write',
      inputSchema: { type: 'object' },
      execute: async () => ++writes,
    },
  ]
  await run(
    t,
    ws,
    ({ messages }) =>
      messages.at(-1).role === 'user' ? batch(edit('host', 'host-revision', 'host payload')) : final('ok'),
    { tools },
  )
  assert.equal(writes, 1)
})

test('a dead process leaves only the actually delivered page coverage for replay', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'harness-page-recovery-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const note = join(dir, 'note'),
    db = join(dir, 'ledger.sqlite')
  await writeFile(note, 'A🐈BC')
  const module = new URL('../dist/index.js', import.meta.url).href
  const script = `
    import {createWorkspace,runHarness,SqliteRunStore} from ${JSON.stringify(module)}
    const [dir,db,mode]=process.argv.slice(1),store=new SqliteRunStore(db)
    const ws=await createWorkspace(dir,{writable:true})
    const act=(id,name,args)=>({text:'',calls:[{id,name,arguments:JSON.stringify(args)}]})
    const result=await runHarness({...ws,store,principal:'p',requestId:'r',prompt:'read file',resume:mode==='resume',provider:{
      id:'crash-test',step:async({messages})=>{
        const last=messages.at(-1)
        if(last.role==='user')return act('first','file_read',{path:'note',offset:0,limit:2})
        if(last.callId==='first'&&mode==='exit')process.exit(23)
        const first=JSON.parse(messages.find(m=>m.role==='tool').content)
        if(last.callId==='first')return act('premature','file_edit',{path:'note',revision:first.revision,text:'bad'})
        if(last.callId==='premature'){
          if(!JSON.parse(last.content).error.includes('offset 2'))throw Error('wrong replayed coverage')
          return act('tail','file_read',{path:'note',offset:2})
        }
        if(last.callId==='tail')return act('whole','file_edit',{path:'note',revision:first.revision,text:'safe'})
        return {text:'ok',calls:[]}
      }
    }})
    console.log(JSON.stringify(result))
    store.close()
  `
  const invoke = (mode) =>
    spawnSync(process.execPath, ['--input-type=module', '-e', script, dir, db, mode], {
      encoding: 'utf8',
      timeout: 20000,
    })
  assert.equal(invoke('exit').status, 23)
  const resumed = invoke('resume')
  assert.equal(resumed.status, 0, resumed.stderr)
  const result = JSON.parse(resumed.stdout)
  assert.equal(result.output, 'ok')
  assert.equal(await readFile(note, 'utf8'), 'safe')
  const store = new SqliteRunStore(db)
  t.after(() => store.close())
  const events = store.events('p', result.runId)
  assert.equal(events.filter((e) => e.type === 'tool.completed' && e.data.callId === 'first').length, 1)
  assert.equal(events.filter((e) => e.type === 'tool.started' && e.data.name === 'file_edit').length, 1)
})
