import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMemoryWorkspace, createWorkspace, reviewProposal, hasSystemTerminal } from '../dist/index.js'
import { FileReadCoverage } from '../dist/runtime/file-read-coverage.js'
import { localCommands } from '../dist/executors/local-commands.js'

const ctx = { principal: 'p', runId: 'r', taskId: 'r', operationId: 'op', signal: new AbortController().signal }
const hash = text => createHash('sha256').update(text).digest('hex')
function tools(binding) {
  return Object.fromEntries(binding.tools.map(tool => [tool.name, (args, context = ctx) => tool.execute(args, context)]))
}

test('glob, RE2, bounded context and version-pinned line reads lead directly to an exact ranged patch', async () => {
  const source = '😀\r\nrepeat\nunique\nrepeat\nend'
  const api = tools(createMemoryWorkspace({ 'src/a.txt': source, 'src/deep/b.txt': 'b', 'src/c.js': 'c', other: source },
    { writable: true, extendedTools: true }))
  const first = await api.file_list({ directory: 'src', glob: '**/*.txt', limit: 1 })
  assert.deepEqual(first.files, ['src/a.txt'])
  assert.deepEqual((await api.file_list({ directory: 'src', glob: '**/*.txt', offset: first.nextOffset })).files, ['src/deep/b.txt'])
  const page = await api.file_search({ query: '^rep(ea)+t$', regex: true, paths: ['other','src/a.txt'], directory: 'src', contextLines: 1 })
  assert.deepEqual(page.matches.map(h => [h.line, h.before, h.after]), [[2,['😀\r'],['unique']],[4,['unique'],['end']]])
  await assert.rejects(api.file_search({ query:'(', regex:true }), /invalid_regex/)
  const { path, revision, line } = page.matches[1]
  const args = { path, revision, startLine: line, lineCount: 1 }
  const read = await api.file_read(args)
  assert.equal(read.text, 'repeat\n')
  const coverage = new FileReadCoverage()
  coverage.observe(JSON.stringify(args), JSON.stringify(read))
  assert.throws(() => coverage.requireWholeFile({ path, revision }), /entire revision/)
  const head = await api.file_read({ path, startLine: 1, lineCount: 3 })
  coverage.observe(JSON.stringify({ path, startLine: 1 }), JSON.stringify(head))
  const tail = await api.file_read({ path, startLine: 5 })
  coverage.observe(JSON.stringify({ path, startLine: 5 }), JSON.stringify(tail))
  coverage.requireWholeFile({ path, revision })
  await assert.rejects(api.file_patch({ path,revision,edits:[{ oldText:'repeat',newText:'updated' }] }),
    e => e.details.matchCount === 2 && e.details.excerpts[1].focusLine === 4)
  await assert.rejects(api.file_patch({ path,revision,edits:[{ oldText:'repeat',newText:'updated',startLine:3 }] }),
    e => e.details.matchCount === 0)
  await api.file_patch({path,revision,edits:[{oldText:'repeat',newText:'updated',startLine:4}]})
  assert.equal((await api.file_read({path})).text, source.replace('unique\nrepeat','unique\nupdated'))
  await assert.rejects(api.file_read(args), /revision_conflict/)
})

test('hunk reviews page independent changes without sending the intervening file', () => {
  const middle = Array.from({length:100}, (_,i) => 'intervening text ' + i).join('\n')
  const source = 'old one\n' + middle + '\nold two\n', text = source.replaceAll('old', 'new')
  const file = {id:'p',path:'f',revision:hash(text),baseRevision:hash(source),text}
  const base = () => ({text:source,revision:hash(source)})
  assert.equal(reviewProposal(file, {}, base).totalHunks, 2)
  for (let offset = 0; offset < 2; offset++) {
    const page = reviewProposal(file, { view:'hunks', offset, limit:1 }, base)
    assert.equal(page.hunks.length,1)
    assert.equal(page.nextOffset,offset === 0 ? 1 : null)
    assert.match(page.hunks[0].lines.join('\n'), offset ? /\+new two/ : /\+new one/)
    assert.doesNotMatch(JSON.stringify(page), /intervening text 50/)
  }
  assert.equal(reviewProposal(file,{view:'file',offset:0,limit:3},base).text,'new')
})

for (const local of [false, true]) test('versioned move/delete refuses conflicts on ' + (local ? 'disk' : 'memory'), async t => {
  const dir = await mkdtemp(join(tmpdir(), 'versioned-move-'))
  t.after(() => rm(dir,{recursive:true,force:true}))
  const files = {src:'value',taken:'untouched'}
  for (const [name,text] of Object.entries(files)) await writeFile(join(dir,name),text)
  const options = { writable:true,extendedTools:true }
  const api = tools(local ? await createWorkspace(dir,options) : createMemoryWorkspace(files,options))
  const source = {path:'src',revision:hash('value')}
  await assert.rejects(api.file_change({...source,action:'move',to:'taken'}), /destination_exists/)
  await assert.rejects(api.file_change({...source,revision:hash('other'),action:'delete'}), /revision_conflict/)
  assert.equal((await api.file_read({path:'taken'})).text,'untouched')
  const changes = await Promise.allSettled(['a','b'].map(to => api.file_change({...source,action:'move',to})))
  const winners = changes.filter(r => r.status === 'fulfilled')
  assert.equal(winners.length,1)
  const path = winners[0].value.path
  assert.equal((await api.file_read({path})).revision,source.revision)
  assert.deepEqual(await api.file_change({path,revision:source.revision,action:'delete'}),{deleted:path})
  await assert.rejects(api.file_read({path}))
})

for (const mode of ['pipe', ...(hasSystemTerminal() ? ['terminal'] : [])]) {
  test('local interactive ' + mode + ' accepts input once and returns the actual exit code', async t => {
    const root = await mkdtemp(join(tmpdir(),'local-commands-'))
    t.after(() => rm(root,{recursive:true,force:true}))
    const host = await localCommands(root,join(root,'ledger'))
    t.after(()=>host.close())
    const api=tools(host)
    const start = await api.job_start({command:(mode==='terminal' ? 'test -t 0 || exit 9; ' : '') +
      'read one; read two; printf "values=%s/%s" "$one" "$two"; exit 7',inputMode:mode})
    const input = {jobId:start.jobId,text:'first\n'}
    await assert.rejects(api.job_input(input,{...ctx,taskId:'sibling'}),/outside/)
    await api.job_input(input,{...ctx,operationId:'first'})
    await api.job_input(input,{...ctx,operationId:'first'})
    await api.job_input({jobId:start.jobId,text:'last\n',eof:mode==='pipe'},{...ctx,operationId:'last'})
    let result
    for(let i=0;i<100;i++){
      result=await api.job_status({jobId:start.jobId})
      if(result.exitCode!==null)break
      await new Promise(r=>setTimeout(r,20))
    }
    assert.equal(result.exitCode,7)
    assert.match(result.output,/values=first\/last/)
  })
}

test('identical simultaneous assistant searches share one scan; scope changes and later requests do independent work', async () => {
  const { InFlight } = await import('../dist/index.js')
  const { createProposalWorkspace } = await import('../dist/environments/proposals.js')
  const gate = Promise.withResolvers(), real = new InFlight()
  let scans = 0
  const searches = { read: (key,signal,compute) => real.read(key, signal, async shared => { scans++; await gate.promise; return compute(shared) }) }
  const source = {file:{text:'hit',revision:hash('hit')}}
  const workspace = files => tools(createProposalWorkspace(files,[],{search:true,patch:false,searches}))
  const a = workspace(source), b = workspace(source), broader = workspace({...source,other:source.file})
  const cancel = new AbortController()
  const one = a.file_search({query:'hit'},{...ctx,taskId:'a',signal:cancel.signal})
  const two = b.file_search({query:'hit'},{...ctx,taskId:'b'})
  const three = broader.file_search({query:'hit'},{...ctx,taskId:'c'})
  assert.equal(scans,2)
  cancel.abort(); gate.resolve()
  await assert.rejects(one)
  assert.equal((await two).matches.length,1)
  assert.equal((await three).matches.length,2)
  await b.file_search({query:'hit'})
  assert.equal(scans,3)
})

test('killing the trusted CLI host stops the owned process before it can write again', { skip: process.platform === 'win32' }, async t => {
  const { spawn } = await import('node:child_process')
  const { once } = await import('node:events')
  const { mkdir, access } = await import('node:fs/promises')
  const root = await mkdtemp(join(tmpdir(),'command-parent-')), project = join(root,'project')
  await mkdir(project)
  t.after(()=>rm(root,{recursive:true,force:true}))
  const module = new URL('../dist/executors/local-commands.js',import.meta.url).href
  const program = `import {localCommands} from ${JSON.stringify(module)};
    const host=await localCommands(process.argv[1],process.argv[2]);
    await host.tools[0].execute({command:"printf yes > ready; while [ ! -e release ]; do sleep .03; done; printf bad > leaked"},
      {principal:'p',runId:'r',taskId:'r',operationId:'op',signal:new AbortController().signal});
    setInterval(()=>{},1000)`
  const parent=spawn(process.execPath,['--input-type=module','-e',program,project,join(root,'journal')],{stdio:'ignore'})
  const exited=once(parent,'exit')
  t.after(()=>parent.kill('SIGKILL'))
  let ready=false
  for(let i=0;i<100;i++){try{await access(join(project,'ready'));ready=true;break}catch{} await new Promise(r=>setTimeout(r,20))}
  assert.equal(ready,true)
  parent.kill('SIGKILL');await exited
  await new Promise(r=>setTimeout(r,650))
  await writeFile(join(project,'release'),'ok')
  await new Promise(r=>setTimeout(r,120))
  await assert.rejects(access(join(project,'leaked')))
})
