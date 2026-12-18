import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { symlinkSync, readlinkSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, chmodSync, rmSync, unlinkSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { WorkspaceManager } from '../dist/index.js'

// Exercise the same capture program as the OS sandbox with a disposable, trusted repository.
const capture=readFileSync(new URL('../dist/environments/copy-working-tree.cjs',import.meta.url),'utf8')
const signal=new AbortController().signal
const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8'}).trimEnd()
const put=(cwd,file,text)=>writeFileSync(join(cwd,file),text)
const get=(cwd,file)=>readFileSync(join(cwd,file),'utf8')
function fixture(t,repository=true){
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'harness-workspaces-')))
  t.after(()=>rmSync(dir,{force:true,recursive:true}))
  const src=join(dir,'source'),state=join(dir,'state')
  mkdirSync(src)
  put(src,'shared','line 1\nline 2\nline 3\n')
  put(src,'gone','original')
  if(repository){
    git(src,'init','-q');git(src,'add','.')
    git(src,'-c','user.name=Test','-c','user.email=test@localhost','commit','-qm','initial')
    put(src,'shared','staged\n');git(src,'add','shared')
    put(src,'shared','working\n');unlinkSync(join(src,'gone'))
    put(src,'.gitignore','secret.env\n');put(src,'secret.env','private')
  }
  put(src,'untracked','new\n')
  const copy=async(cwd,target)=>{
    const scratch=mkdtempSync(join(dir,'scratch-'))
    try{execFileSync(process.execPath,['-e',capture,'--',target],{cwd,env:{...process.env,TMPDIR:scratch},stdio:'pipe'})}
    finally{rmSync(scratch,{recursive:true,force:true})}
  }
  const open=()=>new WorkspaceManager(state,copy)
  return {src,state,open,m:open()}
}
test('preserves Git link bytes, missing targets, and staged versus working links through a fork',async t=>{
  const {src,m}=fixture(t)
  mkdirSync(join(src,'nested'))
  symlinkSync('./shared',join(src,'ok'))
  symlinkSync('../generated/output',join(src,'nested','pending'))
  git(src,'add','-A')
  git(src,'-c','user.name=Test','-c','user.email=test@localhost','commit','-qm','links')
  const root=await m.allocate('A',src,src,signal)
  assert.equal(git(root.cwd,'status','--porcelain'),'')
  git(root.cwd,'add','-A')
  assert.equal(git(root.cwd,'diff','--cached','--name-status'),'')
  const link=join(root.cwd,'ok')
  unlinkSync(link); symlinkSync('./untracked',link); git(root.cwd,'add','ok')
  unlinkSync(link); symlinkSync('./nested/pending',link)
  const version=await m.checkpoint(root.id,signal)
  const child=await m.fork('A',randomUUID(),version.id,signal)
  assert.equal(readlinkSync(join(child.cwd,'nested','pending')),'../generated/output')
  assert.equal(readlinkSync(join(child.cwd,'ok')),'./nested/pending')
  assert.equal(git(child.cwd,'show',':ok'),'./untracked')
  assert.equal(git(child.cwd,'status','--porcelain'),'MM ok')
  assert.equal(git(src,'status','--porcelain'),'')
})
test('rejects a tracked dangling link through an escaping alias instead of recording a deletion',async t=>{
  const {src,m}=fixture(t)
  symlinkSync('../outside',join(src,'escape'))
  symlinkSync('escape/missing',join(src,'tracked'))
  git(src,'add','tracked')
  await assert.rejects(m.allocate('A',src,src,signal),/Cannot safely preserve tracked symbolic link/)
})

test('resumes a retained nested workspace and publishes all unpublished edits after reopening',async t=>{
  const {src,m,open}=fixture(t)
  const root=await m.allocate('A',src,src,signal)
  const parent=await m.fork('A',randomUUID(),root.checkpoint,signal)
  put(parent.cwd,'parent-output','by parent')
  const checkpoint=await m.checkpoint(parent.id,signal)
  const leaf=await m.fork('A',randomUUID(),checkpoint.id,signal,undefined,undefined,parent.id)
  put(leaf.cwd,'child-output','by child')
  const retained=await m.retain('A',leaf.id,signal)
  const recovered=open()
  const resumed=await recovered.fork('A',randomUUID(),retained.checkpoint,signal,undefined,undefined,'A',root.checkpoint)
  assert.equal(get(resumed.cwd,'child-output'),'by child')
  put(resumed.cwd,'follow-up','continued')
  await recovered.submit('A',resumed.id,signal)
  const result=await recovered.integrate('A',resumed.id,async cwd=>
    ['parent-output','child-output','follow-up'].every(file=>existsSync(join(cwd,file))),()=>{},signal)
  assert.equal(result.status,'integrated')
  assert.equal(get(root.cwd,'follow-up'),'continued')
  assert.equal(get(root.cwd,'child-output'),'by child')
  assert.equal(get(root.cwd,'parent-output'),'by parent')
  assert.equal(existsSync(join(src,'follow-up')),false)
})

test('sessions and parallel children retain independent HEAD, index and worktree state',async t=>{
  const {src,m}=fixture(t)
  const original=readFileSync(join(src,'.git','index'))
  const [a,b]=await Promise.all(['A','B'].map(id=>m.allocate(id,src,src,signal)))
  assert.notEqual(a.cwd,b.cwd)
  assert.equal(git(a.cwd,'rev-parse','HEAD'),git(src,'rev-parse','HEAD'))
  assert.notEqual(git(a.cwd,'rev-parse','--git-common-dir'),git(a.cwd,'rev-parse','--git-dir'))
  put(a.cwd,'added','parent staged');git(a.cwd,'add','added');put(a.cwd,'added','parent working')
  const checkpoint=await m.checkpoint('A',signal)
  const [one,two]=await Promise.all([randomUUID(),randomUUID()].map(id=>m.fork('A',id,checkpoint.id,signal)))
  for(const w of [one,two]){
    assert.equal(git(w.cwd,'show',':added'),'parent staged')
    assert.equal(get(w.cwd,'added'),'parent working')
    assert.equal(git(w.cwd,'show',':shared'),'staged')
    assert.equal(get(w.cwd,'shared'),'working\n')
    assert.equal(get(w.cwd,'untracked'),'new\n')
    assert.equal(existsSync(join(w.cwd,'gone')),false);assert.equal(existsSync(join(w.cwd,'secret.env')),false)
  }
  put(one.cwd,'added','only worker');put(b.cwd,'shared','only B')
  assert.equal(get(two.cwd,'added'),'parent working');assert.equal(get(a.cwd,'added'),'parent working')
  assert.equal(get(src,'shared'),'working\n');assert.deepEqual(readFileSync(join(src,'.git','index')),original)
})
for(const repository of [true,false])test('integrates pinned results, checks stale state and preserves conflicts ('+(repository?'git':'directory')+')',async t=>{
  const {src,m,open}=fixture(t,repository)
  const parent=await m.allocate('chat',src,src,signal)
  const base=await m.checkpoint('chat',signal)
  const one=await m.fork('chat',randomUUID(),base.id,signal)
  const two=await m.fork('chat',randomUUID(),base.id,signal)
  put(one.cwd,'shared','worker one\n');put(two.cwd,'shared','worker two\n')
  put(one.cwd,'binary',Buffer.from([0,255,17,232]))
  const change=await m.submit('chat',one.id,signal);await m.submit('chat',two.id,signal)
  assert.deepEqual(change.changes,{count:2,files:[{path:'binary',status:'A'},{path:'shared',status:'M'}]})
  const ok=()=>Promise.resolve(true),guard=()=>{}
  put(parent.cwd,'parent-only','still here')
  assert.equal((await m.integrate('chat',one.id,async cwd=>{
    assert.equal(get(cwd,'shared'),'worker one\n');assert.equal(get(cwd,'parent-only'),'still here')
    return false
  },guard,signal)).status,'verification_failed')
  assert.notEqual(get(parent.cwd,'shared'),'worker one\n')
  assert.equal((await m.integrate('chat',one.id,async()=>{
    put(parent.cwd,'newer','late edit');return true
  },guard,signal)).status,'stale')
  assert.equal((await open().integrate('chat',one.id,ok,guard,signal)).status,'integrated')
  assert.deepEqual(readFileSync(join(parent.cwd,'binary')),Buffer.from([0,255,17,232]))
  if(repository)assert.equal(git(parent.cwd,'show',':shared'),'staged')
  put(parent.cwd,'keep','after integration')
  assert.equal((await open().integrate('chat',one.id,()=>assert.fail('duplicate verification'),guard,signal)).status,'integrated')
  assert.deepEqual(await m.integrate('chat',two.id,ok,guard,signal),{status:'conflict',files:['shared']})
  assert.equal(get(parent.cwd,'shared'),'worker one\n')
  assert.equal(get(two.cwd,'shared'),'worker two\n')
  assert.equal(get(parent.cwd,'newer'),'late edit')
  assert.throws(()=>m.child('another chat',one.id))
  renameSync(one.cwd,one.cwd+'-unavailable')
  assert.equal((await open().recover('chat',one.id,signal)).checkpoint,change.checkpoint)
  assert.equal(get(one.cwd,'shared'),'worker one\n')
})
test('keeps interrupted dirty work, reopens after host replacement, and fences unexpected publication state',async t=>{
  const {src,m,open}=fixture(t,false)
  const root=await m.allocate('chat',src,src,signal)
  const w=await m.fork('chat',randomUUID(),root.base,signal)
  put(w.cwd,'pending','unsaved')
  await m.retain('chat',w.id,signal)
  renameSync(w.cwd,w.cwd+'-lost')
  assert.equal((await open().recover('chat',w.id,signal)).status,'retained')
  assert.equal(get(w.cwd,'pending'),'unsaved')
  await m.submit('chat',w.id,signal)
  const gitDriver=m.gitFor('chat'),publish=gitDriver.publish.bind(gitDriver)
  m.gitFor=()=>gitDriver
  gitDriver.publish=async(...args)=>{
    if(args[1]===root.cwd){put(root.cwd,'unrelated','external writer');throw Error('simulated host exit')}
    return publish(...args)
  }
  await assert.rejects(m.integrate('chat',w.id,async()=>true,()=>{},signal),/simulated host exit/)
  assert.equal((await open().recover('chat',w.id,signal)).status,'recovery_required')
  assert.equal(get(root.cwd,'unrelated'),'external writer')
  assert.equal(existsSync(join(root.cwd,'pending')),false)
  unlinkSync(join(root.cwd,'unrelated'))
  assert.equal((await open().recover('chat',w.id,signal)).status,'stale')
  assert.equal((await open().integrate('chat',w.id,async()=>true,()=>{},signal)).status,'integrated')
})

test('applies only the downstream delta and requires upstream integration first',async t=>{
  const {src,m}=fixture(t,false),p=await m.allocate('A',src,src,signal)
  const x=await m.fork('A',randomUUID(),p.base,signal)
  put(x.cwd,'api','version 2')
  await m.submit('A',x.id,signal)
  const next=await m.dependencyBase('A',p.base,[x.id],signal)
  const y=await m.fork('A',randomUUID(),next,signal,[x.id])
  assert.equal(get(y.cwd,'api'),'version 2')
  put(y.cwd,'ui','uses version 2');await m.submit('A',y.id,signal)
  const downstream=await m.dependencyBase('A',p.base,[y.id],signal)
  const reader=await m.readSnapshot('A',downstream,signal)
  assert.equal(get(reader,'api'),'version 2');assert.equal(get(reader,'ui'),'uses version 2')
  const integrate=(id)=>m.integrate('A',id,async()=>true,()=>{},signal)
  await assert.rejects(integrate(y.id),/upstream/)
  assert.equal(existsSync(join(p.cwd,'api')),false)
  assert.equal((await integrate(x.id)).status,'integrated')
  await m.release('A',x.id,signal);await m.release('A',x.id,signal)
  assert.equal((await integrate(y.id)).status,'integrated')
  assert.equal(get(p.cwd,'ui'),'uses version 2')
  assert.equal(existsSync(x.cwd),false)
})
test('shares one fixed read snapshot and preserves raw CRLF, executable modes and the Git index across a dispatch replay',async t=>{
  const {src,m}=fixture(t)
  put(src,'.gitattributes','*.txt text eol=lf\n')
  put(src,'raw.txt',Buffer.from('one\r\ntwo\r\n'));git(src,'add','raw.txt','.gitattributes')
  put(src,'planned','intent');git(src,'add','-N','planned')
  put(src,'run.sh','#!/bin/sh\n');chmodSync(join(src,'run.sh'),0o755)
  const p=await m.allocate('A',src,src,signal)
  const base=await m.checkpoint('A',signal,'dispatch')
  put(p.cwd,'late','new after reservation')
  const replay=await m.checkpoint('A',signal,'dispatch')
  assert.equal(replay.id,base.id)
  const roots=await Promise.all([1,2,3,4].map(()=>m.readSnapshot('A',base.id,signal)))
  assert.equal(new Set(roots).size,1)
  assert.equal(existsSync(join(roots[0],'late')),false)
  assert.equal(get(roots[0],'raw.txt'),'one\r\ntwo\r\n')
  assert.equal(statSync(join(roots[0],'run.sh')).mode&0o111,0o111)
  assert.equal(git(roots[0],'show',':raw.txt'),'one\ntwo')
  assert.match(git(roots[0],'status','--porcelain'),/ A planned/)
})
test('detects staged-only races and a test modifying candidate inputs before publication',async t=>{
  const {src,m}=fixture(t)
  const p=await m.allocate('A',src,src,signal),w=await m.fork('A',randomUUID(),p.base,signal)
  put(w.cwd,'integrated','code');await m.submit('A',w.id,signal)
  const verify=check=>m.integrate('A',w.id,check,()=>{},signal)
  assert.deepEqual(await verify(async cwd=>{put(cwd,'integrated','modified by test');return true}),{status:'verification_failed',verificationFailure:'candidate_changed'})
  assert.equal((await verify(async()=>{git(p.cwd,'add','shared');return true})).status,'stale')
  assert.equal(existsSync(join(p.cwd,'integrated')),false)
  assert.equal(git(p.cwd,'show',':shared'),'working')
})

test('restart recognizes completed filesystem publication without testing or applying it twice',async t=>{
  const {src,m,open}=fixture(t,false)
  const root=await m.allocate('A',src,src,signal),child=await m.fork('A',randomUUID(),root.base,signal)
  put(child.cwd,'result','published');await m.submit('A',child.id,signal)
  const driver=m.gitFor('A'),publish=driver.publish.bind(driver)
  m.gitFor=()=>driver
  driver.publish=async(...args)=>{
    await publish(...args)
    if(args[1]===root.cwd)throw Error('exit before recording success')
  }
  await assert.rejects(m.integrate('A',child.id,async()=>true,()=>{},signal),/exit before recording/)
  assert.equal(get(root.cwd,'result'),'published')
  assert.equal((await open().recover('A',child.id,signal)).status,'integrated')
  assert.equal((await open().integrate('A',child.id,()=>assert.fail('verification replayed'),()=>{},signal)).status,'integrated')
})
