import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createWorkingTreeSnapshot, runHarness, SqliteRunStore } from '../dist/index.js'

const exec = promisify(execFile)
const answer = { text: 'finished', calls: [] }
function fixture(t, policy, step, extra = {}) {
  const store = new SqliteRunStore(':memory:')
  t.after(() => store.close())
  return { principal:'host',requestId:'repo',scopeKey:'root',prompt:'fix',provider:{id:'model',step},
    store,repositoryRepair:{id:'issue/v1',...policy},...extra }
}

test('repository success requires a changed tree and a red to green issue check, even with passing public tests', async t => {
  let value = 'old', n = 0, rounds = 0
  const opts = fixture(t,{snapshot:async()=>value,verify:async()=>({passed:value==='fixed',output:value})},
    ({messages}) => {
      const last = messages.at(-1)
      if (rounds++ === 0) return { text:'',calls:[{id:'test',name:'run_public_tests',arguments:'{}'}] }
      if (n++ === 0) return answer
      if (n === 2) { assert.match(last.content,/unchanged and fails/); value='unrelated'; return answer }
      assert.match(last.content,/still fails/); value='fixed'; return answer
    },{publicTests:{id:'smoke',run:async()=>({passed:true,output:'green smoke'})}})
  const run = await runHarness(opts)
  assert.equal(run.status,'completed',run.output)
  const events = opts.store.events('host',run.runId).filter(e=>e.type.startsWith('repository.'))
  assert.deepEqual(events.map(e=>e.type), ['repository.baseline','repository.unresolved','repository.unresolved','repository.repaired'])
  assert.deepEqual(events.map(e=>e.data.changed), [undefined,false,true,true])
  await assert.rejects(runHarness({...opts,repositoryRepair:{...opts.repositoryRepair,id:'other'}}),/mismatch|different|bound/i)
})

test('unchanged passing behavior is certified from two stable checks, and a fluctuating issue cannot pass', async t => {
  let checks=0
  const opts=fixture(t,{snapshot:async()=>'tree',verify:async()=>({passed:++checks>0,output:'assertion'})},()=>answer)
  const run=await runHarness(opts)
  assert.equal(run.status,'completed')
  assert.equal(checks,2)
  assert.ok(opts.store.events('host',run.runId).some(e=>e.type==='repository.already-satisfied'))
  let attempt=0
  const flaky=fixture(t,{snapshot:async()=>'tree',verify:async()=>({passed:attempt++>0,output:'intermittent'})},()=>answer)
  const rejected=await runHarness(flaky)
  assert.equal(rejected.status,'failed')
  assert.match(rejected.output,/observations disagree/)
})

test('a changing working tree or unavailable issue checker cannot produce evidence', async t => {
  let tree='one', modelCalls=0
  for (const verify of [async()=>{tree='two';return {passed:true,output:''}},async()=>{throw Error('offline')}]) {
    const opts=fixture(t,{snapshot:async()=>tree,verify},()=>{modelCalls++;return answer})
    const run=await runHarness(opts)
    assert.equal(run.status,'failed')
    assert.match(run.output,/changed during|offline/)
    assert.equal(opts.store.events('host',run.runId).some(e=>e.type==='repository.baseline'),false)
  }
  assert.equal(modelCalls,0)
})

test('worktree identity includes unstaged changes, modes, deletions, new files and links while ignoring generated output', async t => {
  const dir=await mkdtemp(join(tmpdir(),'snapshot-git-'))
  t.after(()=>rm(dir,{force:true,recursive:true}))
  const repo=join(dir,'project')
  await mkdir(repo)
  await exec('git',['init','-q',repo])
  await writeFile(join(repo,'.gitignore'),'cache\n')
  await writeFile(join(repo,'tracked'),'original')
  await exec('git',['-C',repo,'add','.'])
  await writeFile(join(repo,'tracked'),'already dirty')
  const snapshot=await createWorkingTreeSnapshot(repo)
  const get=()=>snapshot({signal:new AbortController().signal})
  const first=await get()
  await writeFile(join(repo,'cache'),'ignored')
  await exec('git',['-C',repo,'add','tracked'])
  assert.equal(await get(),first)
  await chmod(join(repo,'tracked'),0o755); assert.notEqual(await get(),first)
  await chmod(join(repo,'tracked'),0o644); assert.equal(await get(),first)
  await writeFile(join(repo,'new'),'new'); assert.notEqual(await get(),first)
  await rm(join(repo,'new')); assert.equal(await get(),first)
  await symlink(join(dir,'outside'),join(repo,'link'))
  const linked=await get()
  await writeFile(join(dir,'outside'),'changed outside'); assert.equal(await get(),linked)
  await rm(join(repo,'link')); assert.equal(await get(),first)
  await rm(join(repo,'tracked')); assert.notEqual(await get(),first)
  await mkdir(join(repo,'sub'))
  const nested=await createWorkingTreeSnapshot(join(repo,'sub'))
  await assert.rejects(nested({signal:new AbortController().signal}),/worktree root/)
})


test('resuming preserves the original admission tree and historical issue rejection', async t => {
  let tree='before', interrupted=true, baselines=0
  const opts=fixture(t,{snapshot:async()=>tree,verify:async()=>{baselines++;return {passed:tree==='after',output:tree}}},
    ({messages})=>{
      if (messages.at(-1).content==='fix') return answer
      assert.match(messages.at(-1).content,/unchanged and fails/)
      if (interrupted) throw new Error('transport interrupted')
      return answer
    })
  const first=await runHarness(opts)
  assert.equal(first.status,'failed')
  tree='after'; interrupted=false
  opts.store.retryTask('host',first.runId,first.runId,'resume')
  const result=await runHarness({...opts,resume:true})
  assert.equal(result.status,'completed',result.output)
  const evidence=opts.store.events('host',result.runId).filter(e=>e.type.startsWith('repository.'))
  assert.deepEqual(evidence.map(e=>e.type),['repository.baseline','repository.unresolved','repository.repaired'])
  assert.equal(baselines,3)
})
