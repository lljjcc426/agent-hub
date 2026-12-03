import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { applyTextReplacements, planTextReplacements, createWorkspace, createPublicTestCommand, runHarness, SqliteRunStore } from '../dist/index.js'

const call = (id, name, args = {}) => ({ text: '', calls: [{ id, name, arguments: JSON.stringify(args) }] })
const finish = { text: 'ready', calls: [] }

test('suggested patch selectors identify one actual occurrence on the same revision', () => {
  const check = (source, oldText, expected) => {
    const edit = {oldText, newText:'fixed'}
    let details
    assert.throws(() => planTextReplacements(source,[edit],'pinned'), e => { details = e.details; return true })
    assert.deepEqual(details.candidateRanges ?? [],expected)
    for (const range of expected) {
      const ranges = planTextReplacements(source,[{...edit,...range}],'pinned')
      assert.equal(ranges.length,1)
      assert.equal(source.slice(ranges[0].at,ranges[0].end),oldText)
    }
  }
  check('🍊 x\r\ny\r\n🍊 x\r\ny\r\n','x\r\ny\r\n', [{startLine:1,endLine:2},{startLine:3,endLine:4}])
  check('target target\nother','target',[])
  check('aaa\n','aa',[])
})

test('an ambiguous retry leaves the scoped correction available even after six rejected batches', async () => {
  const { TaskProgress } = await import('../dist/runtime/progress.js')
  const progress = new TaskProgress()
  const content = JSON.stringify({error:'Ambiguous', diagnostic:{reason:'match-count', revision:'pinned', editIndex:0,
    candidateRanges:[{startLine:1,endLine:1},{startLine:3,endLine:3}]}})
  const observe = range => progress.observe(call('p','file_patch',{path:'file',edits:[{oldText:'v',newText:'w',...range}]}).calls[0],
    {outcome:'tool.rejected',checkFailure:true,content},true)
  for (let repeat=0;repeat<6;repeat++) observe({})
  assert.equal(progress.takeAlternative(),undefined)
  assert.equal(observe({startLine:1,endLine:1}),undefined)
})

for (const changed of [false,true]) test('parent can resolve an ambiguous edit with a child review only for its file revision; changed='+changed, async t => {
  const { dir, store, workspace } = await setup(t)
  await writeFile(join(dir,'settings'),'[archive]\nlimit=8\n[active]\nlimit=8\n')
  const events = []
  let version, reportId
  const provider = {id:'team-delivery',async step({messages}) {
    const prompt = messages.find(m=>m.role==='user').content
    const last = messages.at(-1)
    if (prompt==='inspect') {
      if (last.role==='user') return call('cr','file_read',{path:'settings'})
      return {text:'Existing settings. '.repeat(35)+'Choose the active section.'+' Review notes.'.repeat(215),calls:[]}
    }
    if (last.role==='user') return call('d','delegate',{tasks:[{prompt:'inspect',files:['settings']}]})
    const value=JSON.parse(last.content)
    if (last.callId==='d') {
      reportId=value[0].taskId
      assert.equal(value[0].truncated,true)
      if (changed) await writeFile(join(dir,'settings'),'[stored]\nlimit=8\n[active]\nlimit=8\n')
      return {text:'',calls:[{id:'malformed',name:'file_patch',arguments:'{'}]}
    }
    if (last.callId==='malformed') {
      assert.ok(value.error)
      return call('rr','file_read',{path:'settings'})
    }
    const edit={oldText:'limit=8',newText:'limit=12'}
    if (last.callId==='rr') {
      version=value.revision
      return call('bad','file_patch',{path:'settings',revision:version,edits:[edit]})
    }
    if (last.callId==='bad') {
      assert.equal(value.executed,false)
      assert.deepEqual(value.diagnostic.candidateRanges,[{startLine:2,endLine:2},{startLine:4,endLine:4}])
      events.push(...value.diagnostic.candidateRanges)
      if (changed) {
        assert.equal(value.relatedReview,undefined)
        return call('choose','file_patch',{path:'settings',revision:version,edits:[{...edit,...events[1]}]})
      }
      assert.equal(value.relatedReview.arguments.id,reportId)
      return call('review','task_result',value.relatedReview.arguments)
    }
    if (last.callId==='review') {
      assert.match(value.output,/Choose the active section/)
      return call('choose','file_patch',{path:'settings',revision:version,edits:[{...edit,...events[1]}]})
    }
    return finish
  }}
  const result=await runHarness({...workspace,store,provider,principal:'p',requestId:'team-edit',prompt:'update',allowDelegation:true})
  assert.equal(result.status,'completed',result.output)
  assert.equal(await readFile(join(dir,'settings'),'utf8'),(changed?'[stored]':'[archive]')+'\nlimit=8\n[active]\nlimit=12\n')
})
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'public-check-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new SqliteRunStore(':memory:')
  t.after(() => store.close())
  const workspace = await createWorkspace(dir, { writable: true, extendedTools: true })
  return { dir, store, workspace }
}

test('Direct can replay saved ranges while diagnostic callers can identify the failed edit in its original order', () => {
  const source = 'alpha beta'
  const edits = [{ oldText: 'alpha', newText: 'a' }, { oldText: 'beta', newText: 'bb' }]
  const ranges = planTextReplacements(source, edits)
  assert.deepEqual(ranges, [{ at: 6, end: 10, text: 'bb' }, { at: 0, end: 5, text: 'a' }])
  assert.equal(applyTextReplacements(source, JSON.parse(JSON.stringify(ranges))), 'a bb')

  const overlap = [{ oldText: 'ha b', newText: '1' }, { oldText: 'alpha', newText: '2' }]
  assert.throws(() => planTextReplacements(source, overlap), /Replacements overlap/)
  assert.throws(() => planTextReplacements(source, overlap, 'revision'), error => {
    assert.equal(error.details.reason, 'overlap')
    assert.equal(error.details.editIndex, 0)
    assert.equal(error.details.matchCount, 1)
    return true
  })
})

test('a failed batch returns overlapping match counts and revision-local Unicode excerpts, without applying earlier edits', async t => {
  const { dir, store, workspace } = await setup(t)
  const source = '🍵\nfirst\nxxx\nfunction keep() {\n  return 10\n}\n'
  await writeFile(join(dir, 'notes'), source)
  let revision, round = 0
  const provider = { id: 'edit', async step({ messages }) {
    const last = messages.at(-1)
    if (round++ === 0) return call('read', 'file_read', { path: 'notes' })
    if (last.callId === 'read') revision = JSON.parse(last.content).revision
    else {
      const { executed, diagnostic } = JSON.parse(last.content)
      assert.equal(executed, false)
      assert.equal(diagnostic.editIndex, 1)
      assert.equal(diagnostic.revision, revision)
      const chars = [...source]
      for (const excerpt of diagnostic.excerpts)
        assert.equal(chars.slice(excerpt.offset, excerpt.offset + [...excerpt.text].length).join(''), excerpt.text)
      if (last.callId === 'duplicate') {
        assert.equal(diagnostic.matchCount, 2)
        assert.deepEqual(diagnostic.excerpts.map(x => chars.slice(x.focusOffset, x.focusOffset + 2).join('')), ['xx', 'xx'])
      } else {
        assert.equal(diagnostic.matchCount, 0)
        assert.match(diagnostic.excerpts[0].text, /return 10/)
        assert.ok(!diagnostic.excerpts[0].text.includes('made up'))
        return finish
      }
    }
    const duplicate = last.callId === 'read'
    return call(duplicate ? 'duplicate' : 'missing', 'file_patch', { path: 'notes', revision, edits: [
      { oldText: 'first', newText: 'changed' },
      { oldText: duplicate ? 'xx' : 'function keep() {\n  made up', newText: 'x' },
    ] })
  } }
  const run = await runHarness({ ...workspace, provider, store, principal: 'p', requestId: 'id', prompt: 'edit' })
  assert.equal(run.status, 'completed', run.output)
  assert.equal(await readFile(join(dir, 'notes'), 'utf8'), source)
})

test('a final answer cannot skip public tests; failures return to the model and later writes invalidate the success', async t => {
  const { dir, store, workspace } = await setup(t)
  const publicTests = await createPublicTestCommand(dir, [process.execPath, '-e',
    "try { if (require('fs').readFileSync('answer','utf8')==='green') process.exit(0) } catch {} console.error('expected green'); process.exit(1)"])
  let n = 0
  const provider = { id: 'repair', async step({ messages, tools }) {
    assert.ok(tools.some(x => x.name === 'run_public_tests'))
    const last = messages.at(-1)
    switch (n++) {
      case 0: return finish
      case 1: assert.match(last.content, /run_public_tests/); return call('red', 'run_public_tests')
      case 2:
        assert.match(JSON.parse(last.content).output, /expected green/)
        return call('fix', 'file_edit', { path: 'answer', revision: 'new', text: 'green' })
      case 3: return call('green', 'run_public_tests')
      case 4: assert.ok(JSON.parse(last.content).passed); return call('more', 'file_edit', { path: 'extra', revision: 'new', text: 'later' })
      case 5: return finish
      case 6: assert.match(last.content, /run_public_tests/); return call('again', 'run_public_tests')
      default: return finish
    }
  } }
  const opts = { ...workspace, publicTests, store, provider, principal: 'p', requestId: 'id', prompt: 'fix' }
  const run = await runHarness(opts)
  assert.equal(run.status, 'completed', run.output)
  const tests = store.events('p', run.runId).filter(e => e.type === 'tool.completed' && e.data.name === 'run_public_tests')
  assert.deepEqual(tests.map(e => JSON.parse(e.data.output).passed), [false, true, true])
  await assert.rejects(runHarness({ ...opts, publicTests: { ...publicTests, id: 'other' } }), /different|mismatch|bound/i)
})

test('public test commands report timeouts, bounded failure output, and distinguish failure to launch', async t => {
  const { dir } = await setup(t)
  const ctx = { signal: new AbortController().signal }
  const check = async (script, timeout) => (await createPublicTestCommand(dir, [process.execPath, '-e', script], timeout)).run(ctx)
  const timeout = await check('setInterval(()=>{}, 1000)', 50)
  assert.equal(timeout.passed, false)
  assert.match(timeout.output, /Timed out/)
  const noisy = await check("console.error('x'.repeat(10000) + 'last failure'); process.exitCode=2")
  assert.ok(noisy.output.length < 5000)
  assert.match(noisy.output, /last failure/)
  await assert.rejects((await createPublicTestCommand(dir, ['/no-such-test-program'])).run(ctx), /Could not start/)
})

test('conflicts and overlapping batches describe the untouched current revision', async t => {
  const { dir, workspace } = await setup(t)
  const original = 'abc def\n'
  await writeFile(join(dir, 'source'), original)
  const context = { signal: new AbortController().signal }
  const read = workspace.tools.find(tool => tool.name === 'file_read')
  const patch = workspace.tools.find(tool => tool.name === 'file_patch')
  const { revision } = await read.execute({ path: 'source' }, context)
  for (const [base, edits, reason] of [
    ['0'.repeat(64), [{ oldText: 'abc', newText: 'ok' }], 'revision-conflict'],
    [revision, [{ oldText: 'abc d', newText: 'one' }, { oldText: 'def', newText: 'two' }], 'overlap'],
  ]) {
    await assert.rejects(patch.execute({ path: 'source', revision: base, edits }, context), err => {
      assert.equal(err.details.reason, reason)
      assert.equal(err.details.revision, revision)
      assert.equal(err.details.matchCount, 1)
      assert.equal(err.details.excerpts[0].text, original)
      return true
    })
  }
  assert.equal(await readFile(join(dir, 'source'), 'utf8'), original)
})

test('a renewed writer obtains a fresh public test receipt instead of accepting a replayed pass', async t => {
  const { workspace, store } = await setup(t)
  let times = 0, crash = true
  const suite = { id: 'suite-v1', async run() { times++; return { passed: true, output: 'ok' } } }
  const provider = { id: 'model', async step({ messages }) {
    const last = messages.at(-1)
    if (messages.length === 1 || last.content === 'fix') return call('initial', 'run_public_tests')
    if (last.role === 'user') return call('renewed', 'run_public_tests')
    if (crash) { crash = false; throw new Error('interrupted transport') }
    return finish
  } }
  // Simulate an interrupted local writer before its second inference can be confirmed.
  const opts = { ...workspace, publicTests: suite, store, provider, principal: 'p', requestId: 'crash', prompt: 'fix' }
  const first = await runHarness(opts)
  assert.equal(first.status, 'failed')
  assert.equal(times, 1)
  store.retryTask('p', first.runId, first.runId, 'retry')
  const resumed = await runHarness({ ...opts, resume: true })
  assert.equal(resumed.status, 'completed', resumed.output)
  assert.equal(times, 2)
})

test('a finished POSIX test launcher reclaims children still holding output pipes', { skip: process.platform === 'win32' }, async t => {
  const { dir } = await setup(t)
  const script = "require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'inherit'}).unref()"
  const runner = await createPublicTestCommand(dir, [process.execPath, '-e', script], 2000)
  const result = await runner.run({ signal: new AbortController().signal })
  assert.equal(result.passed, true, result.output)
})

test('a denied public test does not execute or issue a passing receipt', async t => {
  const { workspace, store } = await setup(t)
  let started = 0
  const provider = { id: 'test', async step({ messages }) {
    return messages.length === 1 ? call('check', 'run_public_tests') : finish
  } }
  const suite = { id: 'denied', async run() { started++; return { passed: true, output: '' } } }
  const run = await runHarness({ ...workspace, provider, publicTests: suite, store, principal: 'p', requestId: 'deny',
    approvals: { tools: ['run_public_tests'], timeoutMs: 100 }, maxOutputRepairs: 0, prompt: 'test' })
  assert.equal(run.status, 'failed')
  assert.match(run.output, /run_public_tests/)
  assert.equal(started, 0)
})

test('repeat feedback follows failed call order and is replayed once across recovery', async t => {
  const { dir, store, workspace } = await setup(t)
  await writeFile(join(dir, 'notes'), 'first\nsecond\nthird\n')
  let interrupt = true
  const provider = { id: 'recover', step({ messages }) {
    const last = messages.at(-1)
    const search = i => call('s' + i, 'file_search', { query: String(i) + '\n', directory: '', paths: ['notes'] }).calls[0]
    if (last.role === 'user') return { text: '', calls: [search(1), search(2), search(3)] }
    if (last.callId === 's3') {
      const receipts = messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content))
      assert.deepEqual(receipts.map(r => !!r.runtimeHint), [false, false, true])
      assert.match(receipts[2].runtimeHint, /3 times/)
      if (interrupt) throw new Error('offline')
      return call('correct', 'file_search', { paths:['notes'], query:'second' })
    }
    if (last.callId === 'correct') return { text: '', calls: [search(4), search(5)] }
    assert.ok(!JSON.parse(last.content).runtimeHint)
    return finish
  } }
  const opts = { ...workspace, store, provider, principal: 'p', requestId: 'id', prompt: 'read' }
  const run = await runHarness(opts)
  assert.equal(run.status, 'failed')
  interrupt = false
  store.retryTask('p', run.runId, run.runId, 'online')
  assert.equal((await runHarness({ ...opts, resume: true })).status, 'completed')
  assert.equal(store.events('p',run.runId).filter(e => e.type === 'task.progress_hint').length, 1)
})

test('exhausted content searches warn on a repeated scope and revision, including across resume', async t => {
  const { dir, store, workspace } = await setup(t)
  await writeFile(join(dir, 'notes'), 'hello')
  const args = [
    { query: 'absent' }, { query: 'absent', paths: ['notes'] },
    { query: 'absent', offset: 2 }, { query: 'absent', regex: true },
    { query: 'absent', directory: '.', limit: 1 }, { query: 'absent' },
    { query: 'new content' }, { query: 'absent' },
  ]
  let offline = true
  const provider = { id: 'content-search', async step({ messages }) {
    const last = messages.at(-1)
    const index = last.role === 'user' ? -1 : Number(last.callId)
    if (index >= 0) {
      const page = JSON.parse(last.content)
      assert.equal(page.searchedRevision, undefined)
      if (index === 4 || index === 7) assert.match(page.runtimeHint, /zero hits 2 times.*filename/)
      else assert.equal(page.runtimeHint, undefined)
      if (index === 4) {
        if (offline) throw new Error('offline')
        await writeFile(join(dir, 'notes'), 'new content')
      }
      if (index === 6) assert.equal(page.matches.length, 1)
    }
    return index + 1 === args.length ? finish : call(String(index + 1), 'file_search', args[index + 1])
  } }
  const opts = { ...workspace, store, provider, principal: 'p', requestId: 'same', prompt: 'locate' }
  const interrupted = await runHarness(opts)
  assert.equal(interrupted.status, 'failed')
  offline = false
  store.retryTask('p', interrupted.runId, interrupted.runId, 'online')
  const result = await runHarness({ ...opts, resume: true })
  assert.equal(result.status, 'completed', result.output)
  const hints = store.events('p',result.runId).filter(e => e.type === 'task.progress_hint')
  assert.deepEqual(hints.map(e => e.data.reason), ['repeated-empty-search', 'repeated-empty-search'])
})

test('edit feedback distinguishes file revisions and anchors, preserves reads and admits the corrected edit', async t => {
  const { dir, store, workspace } = await setup(t)
  await writeFile(join(dir, 'notes'), 'archive X\nactive X\n')
  let revision, count = 0
  const provider = { id: 'edit', step({ messages }) {
    const last = messages.at(-1)
    if (last.role === 'user') return call('r0','file_read',{path:'notes'})
    const value = JSON.parse(last.content)
    if (last.callId.startsWith('r')) revision = value.revision
    if (last.callId === 'bad3') {
      assert.match(value.runtimeHint, /same file revision/)
      return call('ok','file_patch',{path:'notes',revision,edits:[{oldText:'active X',newText:'active Y'}]})
    }
    assert.equal(value.runtimeHint, undefined)
    if (last.callId === 'ok') return call('r4','file_read',{path:'notes'})
    if (last.callId === 'r4') return finish
    if (last.callId === 'bad1') return call('other','file_patch',{path:'notes',revision,edits:[{oldText:'Z',newText:'Y'}]})
    if (last.callId === 'bad2') return call('r2','file_read',{path:'notes',offset:2,limit:5})
    return call('bad' + ++count,'file_patch',{path:'notes',revision,edits:[{oldText:'X',newText:'Y'}]})
  } }
  const run = await runHarness({ ...workspace,store,provider,principal:'p',requestId:'id',prompt:'edit' })
  assert.equal(run.status, 'completed', run.output)
  assert.equal(await readFile(join(dir,'notes'),'utf8'), 'archive X\nactive Y\n')
  assert.equal(store.events('p',run.runId).filter(e => e.type === 'task.progress_hint').length, 1)
})

test('a changed revision, a distinct path, and successful forward reads do not inherit an edit warning', async () => {
  const { TaskProgress } = await import('../dist/runtime/progress.js')
  const monitor = new TaskProgress()
  const fail = (path, revision) => monitor.observe(
    call('trial','file_patch',{path,revision,edits:[{oldText:'X',newText:'Y'}]}).calls[0],
    { outcome:'tool.rejected',checkFailure:true,content:JSON.stringify({error:'ambiguous',
      diagnostic:{revision,reason:'match-count',editIndex:0}}) },true)
  assert.equal(fail('a','old'), undefined)
  assert.equal(fail('a','old'), undefined)
  assert.equal(fail('a','new'), undefined)
  assert.equal(fail('b','old'), undefined)
  for (let i=0;i<5;i++)
    assert.equal(monitor.observe(call('page'+i,'file_read',{path:'a',offset:i*64}).calls[0],
      {outcome:'tool.completed',content:'{}'},false), undefined)
  assert.equal(fail('a','old').count, 3)
})

for (const { action, compact } of [
  { action: 'plan' }, { action: 'hidden-call' }, { action: 'hidden-call', compact: true },
]) {
  test('repeated input failures switch tools for one turn and restore the grant after '+action+
       (compact ? ' under context pressure' : ''), async t => {
    const {store,workspace} = await setup(t)
    let attempts=0, interrupted=true
    const provider={id:'alternate',step({messages,tools}) {
      const last=messages.at(-1)
      if (last.content.includes('paused for this turn after repeated failures') && last.role==='user') {
        assert.ok(!tools.some(tool=>tool.name==='file_search'))
        if (compact) assert.ok(tools.some(tool => tool.name === 'context_recall'))
        if (interrupted) throw new Error('connection lost')
        return action==='plan' ? {text:'I will read the directory',calls:[]}
          : call('unoffered','file_search',{paths:['file'],query:'x'})
      }
      assert.ok(tools.some(tool=>tool.name==='file_search'))
      if (last.callId==='unoffered') {
        assert.equal(JSON.parse(last.content).executed,false)
        return finish
      }
      if (last.content.includes('original tools are available')) return finish
      attempts++
      const invalidQuery = compact ? 'needle'.repeat(80) + '\nx' : 'x\nx'
      return call('bad'+attempts,'file_search',{paths:['file'],query:invalidQuery,directory:''})
    }}
    const opts={...workspace,provider,store,principal:'p',requestId:'id',prompt:'fix',
      ...(compact && { contextBytes: 3200, tools: workspace.tools.filter(t => ['file_search','file_list'].includes(t.name)) })}
    const first=await runHarness(opts)
    assert.equal(first.status,'failed')
    assert.equal(attempts,6)
    interrupted=false
    store.retryTask('p',first.runId,first.runId,'resume')
    const result=await runHarness({...opts,resume:true})
    assert.equal(result.output,'ready')
    const events=store.events('p',result.runId)
    assert.equal(events.filter(e=>e.type==='task.strategy_changed').length,1)
    assert.equal(events.filter(e=>e.type==='tool.started' && e.data.callId==='unoffered').length,0)
  })
}

test('the only granted action remains available after six repeatable errors', async t => {
  const {dir,store,workspace}=await setup(t)
  await writeFile(join(dir,'file'),'x')
  let n=0
  const provider={id:'only',step({messages,tools}) {
    assert.deepEqual(tools.map(t=>t.name),['file_search'])
    if (n++ < 6) return call('bad'+n,'file_search',{paths:['file'],query:'x\nx',directory:''})
    if (n===7) return call('corrected','file_search',{paths:['file'],query:'x'})
    assert.equal(JSON.parse(messages.at(-1).content).matches[0].path,'file')
    return finish
  }}
  const result=await runHarness({scopeKey:workspace.scopeKey,tools:workspace.tools.filter(t=>t.name==='file_search'),
    store,principal:'p',requestId:'id',provider,prompt:'find'})
  assert.equal(result.output,'ready')
  assert.equal(store.events('p',result.runId).some(e=>e.type==='task.strategy_changed'),false)
})
