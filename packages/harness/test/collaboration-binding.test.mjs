import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SqliteRunStore, runHarness } from '../dist/index.js'

const template = {
  id:'research',version:'1.0.0',name:'Research',description:'Review research',mainInstructions:'Select useful roles',
  sharedInstructions:'Record evidence',todoMaintainer:'main',
  roles:[{id:'reviewer',name:'Reviewer',description:'Review evidence',instructions:'Check results',model:'review',skills:['methods']}],
}
const say = text => ({text,calls:[]})
const opts = (store, provider) => ({store,provider,allowDelegation:true,scopeKey:'grant',principal:'operator',requestId:'first',prompt:'hello'})

test('SDK ordinary sessions retain host policy and history while collaboration is loaded, switched and unloaded', async t=>{
  const store=new SqliteRunStore(':memory:')
  t.after(()=>store.close())
  const sent=[]
  const host={...opts(store,{id:'main',step({messages}){sent.push(messages);return say('recorded')}}),
    sessionId:'ordinary',instructions:'Host policy',roles:{reviewer:{instructions:'Host reviewer',tools:['file_read']}}}
  let resolved=0
  const binding={template,resolveProvider(){resolved++;throw Error('offline')}}
  assert.equal((await runHarness(host)).status,'completed')
  const next={...host,requestId:'second',prompt:'second input',collaboration:binding}
  const saved=await runHarness(next)
  assert.equal(saved.status,'completed',saved.output)
  assert.match(sent[1][0].content,/Host policy[\s\S]*Select useful roles/)
  assert.ok(sent[1].some(m=>m.content==='hello'))
  assert.deepEqual(await runHarness(next),saved)
  await assert.rejects(runHarness({...next,collaboration:{template:{...template,version:'2.0.0'}}}),/different request/)
  assert.equal(resolved,0)
  const switched=await runHarness({...host,requestId:'third',collaboration:{template:{...template,mainInstructions:'New guidance'}}})
  assert.equal(switched.status,'completed',switched.output)
  assert.match(sent[2][0].content,/New guidance/)
  assert.equal((await runHarness({...host,requestId:'fourth'})).status,'completed')
  assert.equal(sent[3][0].content,'Host policy')
  assert.ok(sent[3].some(m=>m.content==='second input'))
  assert.match((await runHarness({...host,roles:{},requestId:'changed-host-grant'})).output,/Session is bound/)
})

function delegate({messages}){
  if(messages.at(-1).role==='user')return {text:'',calls:[{id:'job',name:'delegate',arguments:JSON.stringify({tasks:[{role:'reviewer',prompt:'review',files:[]}]})}]}
  return {text:messages.at(-1).content,calls:[]}
}

test('a missing optional model fails just its selected task, leaving the ordinary assistant available', async t=>{
  const store=new SqliteRunStore(':memory:')
  t.after(()=>store.close())
  const run=await runHarness({...opts(store,{id:'main',step:delegate}),collaboration:{template,resolveProvider(){throw Error('temporarily unavailable')}}})
  assert.equal(run.status,'completed',run.output)
  const [report]=JSON.parse(run.output)
  assert.equal(report.status,'failed')
  assert.match(report.error,/Model settings unavailable for role reviewer/)
})

function readFixture() {
  const tool={name:'read_hint',description:'Read the current hint',effect:'read',
    inputSchema:{type:'object',properties:{},additionalProperties:false},execute:async()=>'hint'}
  return {tools:[tool],childTools:()=>[tool]}
}

for(const mode of ['revoked-skill','changed-provider']){
  test('SDK task recovery checks current access after '+mode, async t=>{
    const dir=await mkdtemp(join(tmpdir(),'roppo-role-'))
    t.after(()=>rm(dir,{recursive:true,force:true}))
    const path=join(dir,'state.sqlite')
    const script=`import {SqliteRunStore,runHarness} from ${JSON.stringify(new URL('../dist/index.js',import.meta.url).href)};
      const store=new SqliteRunStore(process.argv[1]), original=store.journal.bind(store);
      store.journal=(...args)=>{const j=original(...args);return {...j,put(key,value,event){
        j.put(key,value,event);if(event?.type==='model.completed' && event.data.provider==='review-A')process.exit(73)
      }}};
      const opts=${opts.toString()},readFixture=${readFixture.toString()};
      await runHarness({...opts(store,{id:'main',step:${delegate.toString()}}),...readFixture(),collaboration:{template:${JSON.stringify(template)},
        resolveProvider:()=>({id:'review-A',step({messages}){
          if(!messages[0].content.includes('private skill instructions'))throw Error('Initial permission was not applied');
          return {text:'',calls:[{id:'hint',name:'read_hint',arguments:'{}'}]};
        }}),resolveSkill:()=>'private skill instructions'}});
    `
    const stopped=spawnSync(process.execPath,['--input-type=module','-e',script,path],{encoding:'utf8'})
    assert.equal(stopped.status,73,stopped.stderr)
    const store=new SqliteRunStore(path)
    t.after(()=>store.close())
    let modelCalled=false
    const result=await runHarness({...opts(store,{id:'main',step:delegate}),...readFixture(),resume:true,collaboration:{template,
      resolveSkill:()=>undefined,resolveProvider:()=>({id:mode==='changed-provider'?'review-B':'review-A',
        step({messages}){modelCalled=true;assert.doesNotMatch(messages[0].content,/private skill instructions/)
          assert.match(messages[0].content,/Unavailable Skills: methods/);return say('resumed')}})}})
    assert.equal(result.status,'completed',result.output)
    const [report]=JSON.parse(result.output)
    if(mode==='revoked-skill'){assert.ok(modelCalled);assert.equal(report.output,'resumed')}
    else {assert.equal(modelCalled,false);assert.match(report.error,/previously bound/)}
  })
}

test('host roles outside the template receive the shared agreement and their own instructions', async t=>{
  const store=new SqliteRunStore(':memory:')
  t.after(()=>store.close())
  const provider={id:'main',step({messages}){
    if(messages.find(message=>message.role==='user').content==='check'){
      assert.match(messages[0].content,/Record evidence/)
      assert.match(messages[0].content,/Host checker/)
      assert.doesNotMatch(messages[0].content,/Check results/)
      return say('checked')
    }
    if(messages.at(-1).role==='user')return {text:'',calls:[{id:'job',name:'delegate',
      arguments:JSON.stringify({tasks:[{role:'checker',prompt:'check',files:[]}]})}]}
    return say(messages.at(-1).content)
  }}
  const run=await runHarness({...opts(store,provider),roles:{checker:{instructions:'Host checker'}},collaboration:{template}})
  assert.equal(JSON.parse(run.output)[0].output,'checked')
})

test('SDK single-agent requests do not advertise unavailable delegation arguments', async t=>{
  const store=new SqliteRunStore(':memory:');t.after(()=>store.close())
  const provider={id:'main',step({messages,tools}){
    assert.ok(!tools.some(tool=>tool.name==='delegate'))
    assert.doesNotMatch(messages[0].content,/tasks\[\]\.role|reviewer: Reviewer/)
    assert.match(messages[0].content,/Record evidence/)
    return say('solo')
  }}
  assert.equal((await runHarness({...opts(store,provider),allowDelegation:false,collaboration:{template}})).output,'solo')
})
