import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { Runtime } from '../src/runtime.ts'
import { configSchema } from '../src/config.ts'
import { Store, TEAM_RECOVERY_DB_SCHEMA } from '../src/store.ts'
import { replyRequirements, replyMismatch, usableRevision } from '../src/direct-team-delivery.ts'
import { toolConnectionsSchema } from '../src/connector-config.ts'
import { ChatPermissions, operationResult } from '../src/chat-permissions.ts'
import { StageLedger } from '../src/direct-team-stages.ts'
import type { ChatRun } from '../src/chat.ts'
import type { WorkItem } from '../src/work.ts'
import type { ModelRequest } from '../src/model.ts'
import type { RecoveryMode } from '../src/direct-team-recovery.ts'

const cleanup:(()=>Promise<void>|void)[]=[]
afterEach(async()=>{
  vi.restoreAllMocks()
  for(const close of cleanup.splice(0).reverse())await close()
})
function directory(){
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'team-restart-')))
  cleanup.push(()=>rmSync(dir,{force:true,recursive:true}))
  return dir
}
const child={id:'writer',description:'Writer',instructions:'Write.',todo:[{id:'work',title:'Work'}]}
const template={id:'paper',name:'Paper',root:{
  id:'editor',description:'Editor',instructions:'Review.',
  children:[child],todo:[{id:'draft',title:'Draft'}],stages:[{role:'writer',todo:'draft',append:true}]
}}
type Handler=(r:ModelRequest)=>Promise<string>
function fixture(handler:Handler,mode:RecoveryMode|'off'='read-only',team:unknown=template,text='Prepare a report') {
  const dir=directory(),cwd=join(dir,'project')
  mkdirSync(cwd)
  const config=configSchema.parse({stateDir:join(dir,'state'),port:0,
    execution:{router:{mode:'assessment'},workers:[],direct:{teamRecovery:mode}},
    work:{sandboxDriver:'disabled',network:true},sources:[{id:'local',kind:'local',cwd,
      allowedActors:['operator'],sandbox:'workspace-write',workspace:{mode:'source'}}]})
  let running:Runtime|undefined
  const start=(handle:Handler)=>{
    running=new Runtime(config,{model:{async run(r){
      const threadId=r.threadId??randomUUID()
      r.onThread?.(threadId)
      return {threadId,turnId:randomUUID(),text:await handle(r)}
    }}})
    return running
  }
  const h=start(handler)
  const {id}=h.chat.create('owner',undefined,'direct')
  const runId=h.chat.send(id,'owner',{text,allowSubagents:true,clientMessageId:randomUUID(),teamTemplate:JSON.stringify(team)}).runId
  async function close(){
    const previous=running
    running=undefined
    await previous?.close()
  }
  cleanup.push(close)
  const run=()=>running!.store.get<ChatRun>('chat-run',runId)!
  const job=()=>running!.store.db.prepare('SELECT state,error FROM jobs WHERE id=?').get('direct:'+runId)!
  async function wait(until:()=>boolean){
    for(let i=0;i<300;i++){
      await running!.tick()
      if(until())return
      if(['failed','done','uncertain'].includes(String(job().state)))break
      await new Promise(r=>setTimeout(r,10))
    }
    throw Error('Unexpected job '+JSON.stringify(job())+' / '+JSON.stringify(run().recovery))
  }
  const replies=()=>running!.chat.view(id,'owner').messages.filter(m=>m.role==='assistant').map(m=>m.text)
  return {h,runId,id,run,job,replies,start,close,wait,done:()=>wait(()=>job().state==='done'),
    cards:()=>running!.chat.harnessCards(id,'owner')}
}
async function call(r:ModelRequest,tool:string,input:unknown){
  const response=await r.onTool!(tool,input,randomUUID())
  if(!response.success)throw Error(response.contentItems[0]?.text)
  return JSON.parse(response.contentItems[0]!.text!)
}
async function assign(r:ModelRequest,role='writer'){
  return (await call(r,'direct_delegate',{tasks:[{template:role,task:'Draft',files:[]}]}))[0].id as string
}
const read=(r:ModelRequest,id:string,offset=0)=>call(r,'resource_read',{resource:'job/'+id+'/report',offset})
const accept=(r:ModelRequest,id:string)=>call(r,'team_review',{id,decision:'accept',summary:'Checked'})
const idle=async(r:ModelRequest)=>{
  if(!r.signal!.aborted)await new Promise<void>(resolve=>r.signal!.addEventListener('abort',()=>resolve(),{once:true}))
  r.signal!.throwIfAborted()
  return ''
}
it.each(['partial','accepted','revision','revoked','changed','off'] as const)('rebuilds only a verified team after restart (%s)',async scenario=>{
  let ready=false,jobId='',children=0,models=0
  const report='📕'.repeat(2030)+' final'
  const f=fixture(async r=>{
    if(r.role==='subagent'){children++;return report}
    jobId=await assign(r)
    const page=await read(r,jobId)
    if(scenario!=='partial'){
      await read(r,jobId,page.nextOffset)
      await accept(r,jobId)
    }
    ready=true
    return idle(r)
  },scenario==='off'?'off':'read-only')
  await f.wait(()=>ready)
  if(scenario==='revoked')f.h.settings.save(f.h.settings.current().revision,{work:{...f.h.config.work,network:false}})
  if(scenario==='changed'){
    const item=f.h.store.get<WorkItem>('work',jobId)!
    f.h.store.put('work',jobId,{...item,result:{...item.result as object,report:'changed'}})
  }
  await f.close()
  const second=f.start(async r=>{
    if(r.role==='subagent'){children++;return 'Updated'}
    models++
    const {recovery}=JSON.parse(r.input)
    expect(recovery.jobs[0].id).toBe(jobId)
    if(scenario==='partial'){
      const offset=recovery.stages[0].offset
      expect(offset).toBeGreaterThan(0)
      expect(recovery.pages[0].text+(await read(r,jobId,offset)).text).toBe(report)
      await accept(r,jobId)
    }else {
      expect(recovery.stages[0].decision).toBe('accept')
      expect(recovery.accepted).toEqual([{id:jobId,text:report.slice(0,1536),remaining:report.length-1536}])
      expect(recovery.message).toContain('reviews are committed')
      expect(r.instructions).not.toContain('Run the preset roles for their assigned stages')
    }
    if(scenario==='revision'){
      const fresh=await assign(r)
      await read(r,fresh)
      await accept(r,fresh)
    }
    return 'Released'
  })
  if(['off','revoked','changed'].includes(scenario)){
    await f.wait(()=>f.job().state==='uncertain')
    expect(f.run().recovery?.state).toBe('held')
    expect(models).toBe(0)
    expect(f.replies()).toEqual([])
    return
  }
  await f.done()
  expect(models).toBe(1)
  expect(children).toBe(scenario==='revision'?2:1)
  expect(f.replies()).toEqual(['Released\n\n---\n\n'+(scenario==='revision'?'Updated':report)])
  expect(f.run().teamDelivery?.manifest).toMatch(/^[a-f0-9]{64}$/)
  expect(f.run().directCheckpoint).toBeUndefined()
  second.store.recoverJobs()
  second.direct.recover()
  expect(f.replies()).toHaveLength(1)
})
it('restores one unanswered question with a new response token and verifies the selected report',async()=>{
  const f=fixture(async r=>{
    if(r.role==='subagent')return 'Draft'
    const id=await assign(r)
    await read(r,id)
    await call(r,'team_review',{id,decision:'accept',summary:'Check',ask:{
      question:'Pick',fields:[{id:'format',type:'single',label:'Format',options:[
        {id:'a',label:'A',detail:'First'},{id:'b',label:'B',detail:'Second'}]}]}})
    return 'Not reached'
  },'review')
  await f.wait(()=>f.cards().length===1)
  const old=f.cards()[0]!
  await f.close()
  const h=f.start(async r=>{
    expect(JSON.parse(r.input).recovery.decisions[0].selection.answers.format).toBe('b')
    return 'Selected'
  })
  await f.wait(()=>f.cards().length===1)
  const fresh=f.cards()[0]!
  expect(fresh.id).not.toBe(old.id)
  const send=(id:string)=>h.chat.answerHarnessCard(f.id,'owner',{runId:f.runId,kind:'question',id,answer:JSON.stringify({action:'submit',values:{format:'b'}})})
  expect(()=>send(old.id)).toThrow()
  send(fresh.id)
  expect(()=>send(fresh.id)).toThrow()
  await f.done()
  expect(f.replies()).toEqual(['Selected\n\n---\n\nDraft'])
})
it('rolls reservation, stage changes and objective attachment back together',async()=>{
  const f=fixture(async r=>{
    if(r.role==='subagent')return 'Draft'
    const start=StageLedger.prototype.start
    vi.spyOn(StageLedger.prototype,'start').mockImplementationOnce(function(this:StageLedger,role,id){
      start.call(this,role,id)
      throw Error('simulated transaction failure')
    })
    await expect(assign(r)).rejects.toThrow('simulated transaction failure')
    expect(f.h.store.list('work')).toHaveLength(0)
    expect(f.run().directCheckpoint?.team?.jobs).toEqual([])
    expect((await call(r,'team_status',{})).stages[0].state).toBe('ready')
    const id=await assign(r)
    await read(r,id)
    await accept(r,id)
    return 'Ready'
  })
  await f.done()
  expect(f.replies()).toEqual(['Ready\n\n---\n\nDraft'])
})
it('holds a lost receipt across a change of executor and permits independent destinations',()=>{
  const db=new Store(join(directory(),'probe.db'))
  try{
    const claim=(permissions:ChatPermissions,agentId:string,connection='queue')=>permissions.action(
      ()=>({agentId,workerId:'w',conversationId:'c',runId:'r',triggerId:'r',mode:'full'}),
      'connector_tool_call',{connection,tool:'submit',requestId:randomUUID(),arguments:{name:'run'}},{},
      async()=>{throw Error('unreachable')},undefined,undefined,undefined,undefined,{scope:'s',previousEffects:new Set()}).claim()
    expect(claim(new ChatPermissions(db),'A').state).toBe('approved')
    const after=new ChatPermissions(db)
    for(const agent of ['A','B'])expect(claim(after,agent)).toMatchObject({state:'resolved',result:{permission:'uncertain'}})
    expect(claim(after,'B','independent').state).toBe('approved')
    expect(after.teamEffects('r')).toHaveLength(2)
  }finally{db.close()}
})
it('never lowers the database version when recording experience',()=>{
  const db=new Store(join(directory(),'probe.db'))
  try{
    db.requireTeamRecoverySchema()
    db.requireExperienceSchema()
    expect(db.db.prepare('PRAGMA user_version').get()?.user_version).toBe(TEAM_RECOVERY_DB_SCHEMA)
  }finally{db.close()}
})

it.each([false,true])('reuses a prepared publication only while nested evidence is current (changed=%s)',async changed=>{
  const team={...template,root:{...template.root,children:[{...child,children:[{...child,id:'source'}],
    stages:[{role:'source',todo:'work',append:true}]}]}}
  let nested='',waiting=false
  const f=fixture(async r=>{
    if(r.role==='subagent' && r.instructions.includes('Your role: source'))return 'original evidence'
    const id=await assign(r,r.role==='subagent'?'source':'writer')
    if(r.role==='subagent')nested=id
    await read(r,id)
    await accept(r,id)
    if(r.role==='subagent')return 'summary'
    vi.spyOn(f.h.chat.personalGoals,'confirmObservation').mockImplementationOnce(async()=>{
      waiting=true
      await idle(r)
      return true
    })
    return 'Conclusion'
  },'read-only',team)
  await f.wait(()=>waiting)
  const before=f.run().directCheckpoint?.team?.prepared
  expect(before?.body).toBe('Conclusion')
  if(changed){
    const job=f.h.store.get<WorkItem>('work',nested)!
    f.h.store.put('work',nested,{...job,result:{...job.result as object,report:'later evidence'}})
  }
  await f.close()
  let calls=0
  f.start(async()=>{calls++;throw Error('No inference expected')})
  if(changed){
    await f.wait(()=>f.job().state==='uncertain')
    expect(f.replies()).toEqual([])
    expect(f.run().teamDelivery).toBeUndefined()
  }else{
    await f.done()
    expect(f.replies()).toEqual(['Conclusion\n\n---\n\nsummary\n\n---\n\noriginal evidence'])
    expect(f.run().teamDelivery?.manifest).toBe(before?.manifest)
  }
  expect(calls).toBe(0)
})

it('does not re-ask a committed answer after shutdown before the waiting continuation ran',async()=>{
  const f=fixture(async r=>{
    if(r.role==='subagent')return 'Draft'
    const id=await assign(r)
    await read(r,id)
    await call(r,'team_review',{id,decision:'accept',summary:'Check',ask:{
      question:'Select',fields:[{id:'format',type:'single',label:'Format',options:[
        {id:'a',label:'A',detail:'First'},{id:'b',label:'B',detail:'Second'}]}]}})
    return 'Not reached'
  },'review')
  await f.wait(()=>f.cards().length===1)
  const {id}=f.cards()[0]!
  f.h.chat.answerHarnessCard(f.id,'owner',{runId:f.runId,kind:'question',id,answer:JSON.stringify({action:'submit',values:{format:'a'}})})
  expect(f.run().directCheckpoint?.team?.decision?.answer?.action).toBe('accept')
  await f.close()
  f.start(async r=>{
    expect(f.cards()).toEqual([])
    expect(JSON.parse(r.input).recovery.decisions[0].selection.answers.format).toBe('a')
    return 'Answer retained'
  })
  await f.done()
  expect(f.replies()).toEqual(['Answer retained\n\n---\n\nDraft'])
})

it.each(['solo','parallel','change','takeover'] as const)('does not prescribe a plan or require a checklist (%s)',async path=>{
  const team={...template,root:{...template.root,stages:undefined}}
  const f=fixture(async r=>{
    if(r.role==='subagent'){
      if(path==='takeover')throw Error('Helper unavailable')
      return 'candidate'
    }
    if(path!=='solo'){
      const tasks=[{task:'Check input',files:[]}]
      if(path==='parallel')tasks.push({task:'Independent comparison',files:[]})
      const results=await call(r,'direct_delegate',{tasks})
      if(path==='takeover')expect(results[0].state).toBe('failed')
      if(path==='change')await call(r,'direct_delegate',{tasks:[{task:'Try another method',files:[]}]})
    }
    return 'Result'
  },'read-only',team)
  await f.done()
  expect(f.replies()).toEqual(['Result'])
  expect(f.h.store.get('direct-todo',f.runId)).toBeUndefined()
})

it('charges interrupted model steps and tool requests against the existing activation',async()=>{
  let ready=false
  const f=fixture(async r=>{
    r.teamAdmission!(1,2,2,3)
    ready=true
    return idle(r)
  })
  await f.wait(()=>ready)
  await f.close()
  f.start(async r=>{
    r.teamAdmission!(1,1,5,10)
    expect(()=>r.teamAdmission!(1,0,5,10)).toThrow(/budget exhausted/)
    expect(()=>r.teamAdmission!(0,1,5,10)).toThrow(/budget exhausted/)
    return 'Budget preserved'
  })
  await f.done()
  expect(f.replies()).toEqual(['Budget preserved'])
})

it('accounts in UTF-16 for the exact report range shown through the code point reader',async()=>{
  const f=fixture(async r=>{
    if(r.role==='subagent')return '📕📙abc'
    const id=await assign(r)
    const first=await call(r,'job_control',{id,action:'report',offset:0,limit:2})
    expect(first.result.text).toBe('📕📙')
    await expect(accept(r,id)).rejects.toThrow(/offset 4/)
    await read(r,id,4)
    await accept(r,id)
    return 'Verified'
  })
  await f.done()
  expect(f.replies()).toEqual(['Verified\n\n---\n\n📕📙abc'])
})

it('holds a rollback from schema 30 to a backup without the new state',async()=>{
  const {backupState,restoreState}=await import('../src/backup.ts')
  const cwd=directory()
  const config=configSchema.parse({stateDir:join(cwd,'state'),sources:[{id:'local',kind:'local',allowedActors:['operator'],cwd}]})
  const file=join(config.stateDir,'state.sqlite')
  const old=new Store(file)
  old.requireExperienceSchema()
  old.close()
  await backupState(config,join(cwd,'v29'))
  const next=new Store(file)
  next.requireTeamRecoverySchema()
  next.close()
  await expect(restoreState(config,join(cwd,'v29'))).rejects.toThrow('Older backup cannot preserve team approvals')
  const reopened=new Store(file)
  try{expect(reopened.db.prepare('PRAGMA user_version').get()?.user_version).toBe(TEAM_RECOVERY_DB_SCHEMA)}
  finally{reopened.close()}
})

it.each(['complete','uncertain','wrong-version'] as const)('reconciles only a matching connector receipt without executing the tool (%s)',async scenario=>{
  const {reconcileTeamReceipts}=await import('../src/direct-team-receipts.ts')
  const {stableDigest}=await import('../src/sources.ts')
  const f=fixture(async()=> 'unused','reconcile')
  const actor={runId:f.runId,triggerId:f.runId,conversationId:f.id,workerId:'w',mode:'full' as const}
  const args={connection:'app:ssh:lab',tool:'ssh_exec',arguments:{command:'test fixture'}}
  const intent=f.h.permissions.action(()=>actor,'connector_tool_call',args,{version:'v1'},async()=>{throw Error('unreachable')},
    undefined,undefined,undefined,undefined,{scope:'s',previousEffects:new Set()})
  const claim=intent.claim()
  if(claim.state!=='approved')throw Error('test claim failed')
  f.h.permissions.bindConnectorReceipt(claim.id,'saved')
  intent.uncertain(claim.id)
  const ticketId='direct:'+f.runId
  f.h.store.put('tool-receipt','saved',{id:'saved',ticketId,tool:args.tool,connection:args.connection,
    state:scenario==='uncertain'?'uncertain':'complete',result:{value:{jobId:'test123'}},
    revision:scenario==='wrong-version'?'v2':'v1',fingerprint:stableDigest([args.connection,args.tool,'v1',args.arguments])})
  const check=vi.fn(async()=>{})
  const connectors={assertAccess:check} as unknown as Parameters<typeof reconcileTeamReceipts>[1]
  const verify=()=>reconcileTeamReceipts(f.h,connectors,{ticketId,assignmentId:f.runId,cwd:'unused',sandbox:'read-only',depth:0},new AbortController().signal)
  await verify()
  await verify()
  expect(f.h.permissions.get(claim.id)?.phase).toBe(scenario==='complete'?'complete':'uncertain')
  expect(check).toHaveBeenCalledTimes(scenario==='complete'?1:0)
})

it('keeps independent findings as progress when an external operation lost its receipt',async()=>{
  let ready=false
  const f=fixture(async r=>{
    const actor={runId:f.runId,triggerId:f.runId,conversationId:f.id,workerId:'w',mode:'full' as const}
    const scope=f.run().directCheckpoint!.team!.scope
    const intent=f.h.permissions.action(()=>actor,'connector_tool_call',{connection:'queue',tool:'submit',arguments:{}},{},
      async()=>{throw Error('never dispatch during recovery')},undefined,undefined,undefined,undefined,{scope,previousEffects:new Set()})
    expect(intent.claim().state).toBe('approved')
    ready=true
    return idle(r)
  },'reconcile')
  await f.wait(()=>ready)
  await f.close()
  f.start(async r=>{
    expect(JSON.parse(r.input).recovery.effects).toMatchObject([{phase:'uncertain'}])
    return 'Independent findings'
  })
  await f.wait(()=>f.job().state==='uncertain')
  expect(f.run().teamDelivery).toBeUndefined()
  expect(f.replies()).toHaveLength(1)
  expect(f.replies()[0]).toContain('Independent findings')
  expect(f.replies()[0]).toMatch(/Progress only|进度更新/)
})
it('does not refresh the activation after another crash without work progress',async()=>{
  let count=0
  const run=async(r:ModelRequest)=>{count++;return idle(r)}
  const f=fixture(run)
  await f.wait(()=>count===1)
  await f.close()
  f.start(run)
  await f.wait(()=>count===2)
  await f.close()
  f.start(run)
  await f.wait(()=>f.job().state==='uncertain')
  expect(count).toBe(2)
  expect(f.run().recovery?.state).toBe('held')
})
it('does not allow a new activation of the author to satisfy an explicit independent review',()=>{
  const jobs=new Map<string,WorkItem>()
  const ledger=new StageLedger([{role:'writer',todo:'draft'},{role:'reviewer',todo:'check',after:['writer'],independentReview:true}],id=>jobs.get(id))
  const check=(role:string,id:string,assistantId:string)=>{
    jobs.set(id,{id,assistantId,state:'completed',result:{report:'ok'}} as WorkItem)
    ledger.start(role,id)
    ledger.page(id,0,2)
    ledger.review({id,decision:'accept',summary:'checked'})
  }
  expect(ledger.pending()).toBe(true)
  check('writer','author','A')
  expect(()=>check('reviewer','another-job','A')).toThrow(/independent reviewer/)
  expect(ledger.pending()).toBe(true)
  check('reviewer','external','B')
  expect(ledger.pending()).toBe(false)
})

it('separates a new user request from a handoff after a completed write',()=>{
  const db=new Store(join(directory(),'effects.db'))
  try{
    const permissions=new ChatPermissions(db)
    const previousEffects=new Set<string>()
    const ask=(agentId:string|undefined,runId:string)=>permissions.action(
      ()=>({agentId,workerId:'w',conversationId:'c',runId,triggerId:runId,mode:'full'}),
      'connector_tool_call',{connection:'queue',tool:'submit',requestId:randomUUID(),arguments:{name:'run'}},{version:'v1'},
      async()=>{throw Error('unexpected call')},undefined,undefined,undefined,undefined,{scope:runId,previousEffects})
    const first=ask('A','request1')
    const claim=first.claim()
    if(claim.state!=='approved')throw Error('failed to create intent')
    first.complete(claim.id,{success:true,contentItems:[{type:'inputText',text:'private receipt'}]})
    previousEffects.add(claim.id)
    for(const actor of ['B',undefined]){
      const second=ask(actor,'request1').claim()
      expect(second).toMatchObject({state:'resolved',result:{success:false}})
      expect(JSON.stringify(second)).not.toContain('private receipt')
    }
    expect(ask('B','request2').claim().state).toBe('approved')
    expect(permissions.teamEffects('request1')).toHaveLength(1)
    expect(permissions.teamEffects('request1')[0]!.effectId).not.toBe(permissions.teamEffects('request2')[0]!.effectId)
  }finally{db.close()}
})

const writePartitions=[{tool:'submit',argument:'queue',values:['A','B']}]
it('only trusts distinct canonical targets on the same configured tool revision',async()=>{
  const db=new Store(join(directory(),'partitions.db'))
  try{
    const start=(permissions:ChatPermissions,agentId:string,queue:unknown,version='v1',tool='submit',enabled=true)=>
      permissions.action(()=>({agentId,workerId:'w',conversationId:'c',runId:'r',triggerId:'r',mode:'full'}),
        'connector_tool_call',{connection:'same',tool,arguments:{queue,payload:agentId}},{version},
        async()=>{throw Error('not called')},undefined,undefined,undefined,undefined,
        {scope:'s',previousEffects:new Set(),writePartitions:enabled?writePartitions:undefined}).claim()
    expect(start(new ChatPermissions(db),'sender','A').state).toBe('approved')
    const after=new ChatPermissions(db)
    const prior=after.teamEffects('r')[0]!
    for(const claim of [
      start(after,'owner','B','v2'), start(after,'owner','B','v1','another'),
      start(after,'owner','B','v1','submit',false),start(after,'owner','A'),
      ...[undefined,'B ','b','C',{name:'B'},['B']].map(value=>start(after,'owner',value)),
    ]){
      if(claim.state!=='resolved')throw Error('unverified disjointness')
      const outcome=operationResult(await claim.result)
      expect(outcome.success).toBe(false)
      expect(JSON.parse(outcome.contentItems[0]!.text!)).toMatchObject({
        status:'not_sent',executed:false,priorOperation:prior.effectId,priorState:'uncertain',sameOperation:false})
      expect(JSON.stringify(outcome)).not.toContain(prior.id)
    }
    expect(start(after,'sender','A')).toMatchObject({state:'resolved',result:{permission:'uncertain'}})
    expect(start(after,'owner','B').state).toBe('approved')
    expect(after.teamEffects('r')).toHaveLength(2)
    // A second unresolved target still blocks B regardless of lookup order.
    expect(start(new ChatPermissions(db),'successor','B').state).toBe('resolved')
  }finally{db.close()}
})

it('rejects ambiguous or ungranted write partitions and keeps old configurations unchanged',()=>{
  const config={transport:{kind:'stdio',command:'local'},allowedTools:['submit','read'],readOnlyTools:['read']}
  const parse=(rules:unknown)=>toolConnectionsSchema.safeParse({local:{...config,writePartitions:rules}}).success
  expect(toolConnectionsSchema.parse({local:config}).local).not.toHaveProperty('writePartitions')
  expect(parse(writePartitions)).toBe(true)
  const rule=writePartitions[0]!
  for(const invalid of [[rule,rule],[{...rule,tool:'read'}],[{...rule,tool:'unknown'}],
    [{...rule,values:['A',' B']}],[{...rule,values:['A','A']}],[{...rule,argument:'params.job'}]])expect(parse(invalid)).toBe(false)
})

it('limits formatting to an explicit main body constraint and preserves numeric facts',()=>{
  for(const text of ['附件控制在20字内。','例如“主回复控制在20字内”。','若需摘要，主回复控制在20字内。',
    '主回复控制在20字内。正文不超过80字。','回复控制在20字内。','Keep the report within 20 words.'])
    expect(replyRequirements(text).maxCharacters).toBeUndefined()
  expect(replyRequirements('Keep the main reply within 120 characters.').maxCharacters).toBe(120)
  const requirements=replyRequirements('请帮我核对。主回复控制在2字内。')
  expect(replyMismatch('📗书',requirements)).toBe(false)
  expect(replyMismatch('📗 书',requirements)).toBe(true)
  expect(usableRevision('The import is ./dist/sdk.js','The SDK works',{})).toBe(false)
  expect(usableRevision('Use tests/my.spec.ts here','Use my.spec.ts',{})).toBe(false)
  expect(usableRevision('Use tests/my.spec.ts here','tests/my.spec.ts',{})).toBe(true)
  expect(usableRevision('File ./sdk.js','File ./sdk.js.map',{})).toBe(false)
  expect(usableRevision('version 3.14','3.15',{})).toBe(false)
  expect(usableRevision('version 3.14','ok',{})).toBe(false)
  expect(usableRevision('version 3.14','3.14',{})).toBe(true)
  expect(replyMismatch('Verify `这里是一个引用的长文件名` now.',{language:'English'})).toBe(false)
})

it.each(['ok','over','stop','restart'] as const)('keeps a verified attachment and bounds draft repair (%s)',async scenario=>{
  let edits=0,children=0
  const f=fixture(async r=>{
    if(r.role==='subagent'){children++;return 'Evidence 29'}
    if(r.suppliedText){
      edits++
      expect(r.tools).toEqual([])
      expect(r.ephemeral).toBe(true)
      expect(r.allowNativeTools).toBe(false)
      expect(r.threadId).toBeUndefined()
      expect(r.input).toContain('29')
      if(scenario==='restart')return idle(r)
      if(scenario==='stop'){
        f.h.store.put('chat-run',f.runId,{...f.run(),cancelRequested:true})
      }
      return scenario==='over'?'Incorrect 30':'OK 29'
    }
    const id=await assign(r)
    await read(r,id)
    await accept(r,id)
    return 'The original long answer 29'
  },'review',template,'Report.\n主回复控制在10字内。')
  if(scenario==='stop'){
    await f.wait(()=>f.job().state==='cancelled')
    expect(f.replies()).toEqual([])
  }else{
    if(scenario==='restart'){
      await f.wait(()=>edits===1)
      expect(f.run().directCheckpoint?.team?.prepared?.revisionAttempted).toBe(true)
      await f.close()
      f.start(async()=>{edits++;throw Error('duplicate edit')})
    }
    await f.done()
    const answers=f.replies()
    expect(answers).toHaveLength(1)
    expect(answers[0]).toContain((scenario==='ok'?'OK 29':'The original long answer 29')+'\n\n---\n\nEvidence 29')
    expect(answers[0]).not.toContain('Incorrect 30')
  }
  expect(children).toBe(1)
  expect(edits).toBe(1)
})

it('uses a submitted reply language without reasking or changing the approved report',async()=>{
  let edits=0
  const f=fixture(async r=>{
    if(r.role==='subagent')return '附件原样保留'
    if(r.suppliedText){
      expect(r.input).toContain('English')
      edits++
      return 'The current SDK release remains at 0.2.0.'
    }
    const id=await assign(r)
    await read(r,id)
    await call(r,'team_review',{id,decision:'accept',summary:'Checked',ask:{question:'Pick a language',
      fields:[{id:'language',type:'single',label:'正文语言',options:[{id:'a',label:'中文'},{id:'b',label:'英文'}]}]}})
    return '英文版发布核对意见，当前版本号仍为 0.2.0。'
  },'review')
  await f.wait(()=>f.cards().length===1)
  f.h.chat.answerHarnessCard(f.id,'owner',{runId:f.runId,kind:'question',id:f.cards()[0]!.id,
    answer:JSON.stringify({action:'submit',values:{language:'b'}})})
  await f.done()
  expect(edits).toBe(1)
  expect(f.replies()).toEqual(['The current SDK release remains at 0.2.0.\n\n---\n\n附件原样保留'])
})
