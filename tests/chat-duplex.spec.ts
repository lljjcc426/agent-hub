import {afterEach,expect,it,vi} from 'vitest'
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {InvalidReplyError} from '../src/backends/plugin-contract.ts'
import {Runtime} from '../src/runtime.ts'
import {configSchema} from '../src/config.ts'
import type {ChatResultReview} from '../src/chat-result-review.ts'
import type {WorkerEventReceipt} from '../src/async-worker-inbox.ts'
import {serve} from '../src/server.ts'
import {RouterHandoff} from '../src/router-handoff.ts'
import type {ModelRequest} from '../src/model.ts'

const roots:string[]=[],hosts:Runtime[]=[]
afterEach(async()=>{for(const h of hosts.splice(0))await h.close();for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true})})
const gate=()=>{let release!:()=>void;const wait=new Promise<void>(r=>{release=r});return {wait,release}}
async function settle(h:Runtime,done:()=>boolean){for(let i=0;i<500;i++){await h.tick();await new Promise(r=>setTimeout(r,2));if(done())return}throw Error('Chat did not settle')}
function fixture(run:(r:ModelRequest)=>Promise<unknown>,scoped=false,shell=false,writable=false){
 const root=mkdtempSync(join(tmpdir(),'chat-duplex-'));roots.push(root)
 const config=configSchema.parse({stateDir:join(root,'state'),port:0,work:{sandboxDriver:shell?(process.platform==='darwin'?'seatbelt':'bubblewrap'):'disabled'},execution:{router:{mode:'host'},management:{enabled:true},workers:[{id:'research',backend:'codex'}]},sources:[{id:'local',kind:'local',cwd:root,allowedActors:['operator'],...(writable?{workspace:{mode:'source'},sandbox:'workspace-write'}:{})}]})
 const calls:ModelRequest[]=[],model={async run(r:ModelRequest){calls.push(r);const threadId=r.threadId??randomUUID(),turnId=randomUUID();r.onThread?.(threadId);r.onTurn?.(turnId);return {threadId,turnId,text:JSON.stringify(await run(r))}}}
 const h=new Runtime(config,{model});hosts.push(h)
 if(scoped)h.scopes.command({action:'scope.put',operationId:'external',expectedRevision:0,scope:{id:'external',tenantId:'external',name:'External',managers:[JSON.stringify(['local','operator'])],workerIds:['research'],backendIds:['codex'],sourceIds:['local']}})
 const c=h.chat.create('local-operator')
 const send=(text:string,clientMessageId=randomUUID())=>h.chat.send(c.id,'local-operator',{text,clientMessageId})
 const view=()=>h.chat.view(c.id,'local-operator')
 return {h,c,send,view,model,config,calls,root}
}

it.each(['pass','failed check','updated input','earlier attempt','legacy','lost log','restricted reader'] as const)(
 'binds a real shell receipt to the Chat review and reads only its tail (%s)',async scenario=>{
 const code=scenario==='failed check'?1:0,ending=code?'1 failed':'4 passed'
 const command="printf '%s\\n' '"+'x'.repeat(810)+"' '"+ending+"'; exit "+code
 let jobId='',called=false
 const f=fixture(async r=>{
  if(r.role==='worker'){
   const ticketId=r.activity!.ticketId!
   const result=await r.onTool!('superagent_shell',{command,requestId:'check',yieldMs:10000},'check')
   expect(result.success).toBe(code===0)
   const job=f.h.work.list(ticketId)[0]!
   jobId=job.id
   expect(job.reviewBasis?.attemptId).toBe(f.h.store.get<{attemptId:string}>('async-worker-current',ticketId)?.attemptId)
   expect(job.reviewBasis?.inputDigest).toBeTruthy()
   if(scenario==='updated input'){
    // Deliver an in-scope clarification after the check within this same activation.
    const input=f.h.engine.note(ticketId,'Also check the unknown room').inputs.at(-1)!
    f.h.engine.inputsDelivered(ticketId,job.assignmentId,[input.id])
    f.h.engine.inputsRead(ticketId,[input.id])
   }
   if(scenario==='earlier attempt')f.h.store.put('work',job.id,{...job,reviewBasis:{...job.reviewBasis!,attemptId:'earlier'}})
   if(scenario==='legacy')f.h.store.put('work',job.id,{...job,reviewBasis:undefined})
   if(scenario==='lost log')rmSync(join(f.h.work.directory,job.id+'.output'))
   return {state:'ready',summary:'Ran the checks',reply:'Reported checks',question:null,handbacks:[]}
  }
  if(JSON.parse(r.input).resultReview){called=true;return {decision:'answer',reply:'Checks reviewed.',nextStep:''}}
  await r.onTool!('worker_manage',{action:'assign',id:'research',revision:0,requestId:'inspect',text:'Run checks'},'assign')
  return {reply:'Checking.'}
 },true,true)
 if(scenario==='restricted reader')f.config.execution.router!.tools=['worker_manage']
 const fullRead=vi.spyOn(f.h.work,'view')
 const sent=f.send('Please verify the project checks')
 await vi.waitFor(async()=>{await f.h.tick();expect(called).toBe(true)},{timeout:15000,interval:10})
 const review=JSON.parse(f.calls.find(r=>JSON.parse(r.input).resultReview)!.input).resultReview
 // Ordinary shell execution reads the result once. The automatic review must
 // not scan the whole log again for its short preview.
 expect(fullRead.mock.calls.filter(([work])=>work.id===jobId)).toHaveLength(1)
 if(scenario==='pass'||scenario==='failed check'){
  expect(review.latestCommand).toMatchObject({resource:'chat-job/'+jobId,command:command.slice(0,240),commandTruncated:true,exitCode:code})
  expect(review.latestCommand.outputTail).toHaveLength(768)
  expect(review.latestCommand.outputTail.endsWith(ending+'\n')).toBe(true)
 }else expect(review).not.toHaveProperty('latestCommand')
 await settle(f.h,()=>!!f.h.store.get('router-read',f.h.store.list<ChatResultReview>('chat-result-review')[0]!.id))
 expect(f.view().messages.some(m=>m.runId===sent.runId&&m.text==='Checks reviewed.')).toBe(true)
})

it.each([false,true])('accepts continuous input and serializes the Router without leaking future queued instructions (scoped=%s)',async scoped=>{
 const first=gate();let active=0,maximum=0
 const f=fixture(async r=>{active++;maximum=Math.max(maximum,active);const text=JSON.parse(r.input).trigger.text;if(text==='First request')await first.wait;active--;return {reply:'Reply to '+text}},scoped)
 f.send('First request');f.send('Second request')
 try{
  await settle(f.h,()=>f.calls.length===1)
  expect(f.calls[0]!.input).not.toContain('Second request')
  const activeReply=f.view().reply!
  expect(activeReply.state).toBe('running')
  f.send('Third request')
  for(let i=0;i<5;i++)await f.h.tick()
  expect(f.calls).toHaveLength(1);expect(f.view().messages.filter(m=>m.role==='user')).toHaveLength(3)
  expect(f.view().reply?.id).toBe(activeReply.id)
 }finally{first.release()}
 await settle(f.h,()=>!f.view().reply)
 expect(maximum).toBe(1)
 expect(f.calls[1]!.input).not.toContain('Third request')
 expect(f.calls.slice(1).map(r=>r.threadId)).toEqual([f.calls[1]!.threadId,f.calls[1]!.threadId])
 expect(f.calls[1]!.threadId).toBeTruthy()
 expect(f.view().messages.filter(m=>m.role==='assistant').map(m=>m.text)).toEqual(['Reply to First request','Reply to Second request','Reply to Third request'])
})

it('keeps its Worker running during further conversation and reports completion without another user prompt',async()=>{
 const first=gate(),work=gate(),later=gate();let worker:ModelRequest|undefined,laterStarted=false,active=0,maximum=0
 const f=fixture(async r=>{
  if(r.role==='worker'){worker=r;await work.wait;return {state:'ready',summary:'Verified',reply:'Background result',question:null,askedBy:null,handbacks:[]}}
  active++;maximum=Math.max(maximum,active)
  try{
   const input=JSON.parse(r.input)
   if(input.kind==='worker_result')return {reply:'The background task is complete.'}
   if(input.trigger.text==='Keep talking'){laterStarted=true;await later.wait;return {reply:'We can keep talking.'}}
   const result=await r.onTool!('worker_manage',{action:'assign',revision:0,requestId:'background',id:'research',text:'Check the repository'},'assign')
   expect(result.success).toBe(true)
   r.onOutput?.({id:'answer',type:'delta',phase:'answer',text:'{"reply":"Started'});
   await first.wait
   return {reply:'Started the background task.'}
  }finally{active--}
 },true)
 f.h.chat.send(f.c.id,'local-operator',{text:'Please fix the bug',clientMessageId:randomUUID(),locale:'en-GB',timeZone:'Asia/Kathmandu'})
 try{
  await settle(f.h,()=>!!worker&&f.view().messages.some(m=>m.status==='streaming'))
  expect(JSON.parse(worker!.input).runtimeContext).toMatchObject({role:'worker',channel:'chat',timeZone:'Asia/Kathmandu',timeZoneSource:'browser',locale:'en-GB'})
  f.send('Keep talking')
  expect(worker!.signal!.aborted).toBe(false)
  expect(f.h.store.list('router-cancelled')).toEqual([])
  first.release()
  await settle(f.h,()=>laterStarted)
  expect(f.view().workers[0]!.tasks[0]!.state).toBe('running')
  work.release()
  await settle(f.h,()=>f.h.store.list('chat-result-review').length===1)
  expect(f.h.store.tickets.list()[0]!.ended).toBeUndefined()
  expect(f.view().workers[0]!.tasks[0]).toMatchObject({state:'running',reviewing:true})
  expect(f.view().messages.some(m=>m.text==='The background task is complete.')).toBe(false)
 }finally{first.release();work.release();later.release()}
 await settle(f.h,()=>f.view().messages.some(m=>m.text==='The background task is complete.'))
 expect(maximum).toBe(1)
 expect(f.calls.filter(r=>r.role==='worker')).toHaveLength(1)
 expect(f.view().workers[0]!.tasks[0]!.state).toBe('completed')
 expect(f.view().messages.filter(m=>m.role==='user')).toHaveLength(2)
 expect(f.h.store.db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE state='failed'").get()!.n).toBe(0)
})

it('continues a partial result in the same ticket once and closes only after answering the original request',async()=>{
 let workers=0,reviews=0
 const f=fixture(async r=>{
  const data=JSON.parse(r.input)
  if(r.role==='worker'){
   workers++
   if(workers===2)expect(JSON.stringify(data.inputs)).toContain('Compare the saved and loaded preferences')
   return {state:'ready',summary:workers===1?'Reproduced':'The previous preference file is loaded',
    reply:workers===1?'The setting still resets.':'The app loads the old preference file.',question:null,handbacks:[]}
  }
  if(data.resultReview){
   reviews++
   expect(data.resultReview.originalRequest).toBe('Find why my preference resets')
   expect(f.h.store.tickets.list()[0]?.ended).toBeUndefined()
   return reviews===1?{decision:'continue',nextStep:'Compare the saved and loaded preferences',reply:''}:
    {decision:'answer',nextStep:'',reply:'The app loads the old preference file.'}
  }
  await r.onTool!('worker_manage',{action:'assign',id:'research',revision:0,requestId:'prefs',text:'Investigate the reset'},'assign')
  return {reply:'Checking.'}
 },true)
 f.send('Find why my preference resets')
 await settle(f.h,()=>f.view().messages.some(m=>m.text==='The app loads the old preference file.'&&m.speaker?.kind==='router'))
 const [ticket]=f.h.store.tickets.list()
 expect(ticket!.ended?.outcome).toBe('completed')
 expect(f.h.store.tickets.list()).toHaveLength(1)
 expect(ticket!.inputs.filter(i=>i.kind==='note'&&i.text==='Compare the saved and loaded preferences')).toHaveLength(1)
 for(const r of f.h.store.list<{id:string}>('chat-result-review'))f.h.store.jobState('router:result:'+r.id,'pending')
 await f.h.tick()
 expect(workers).toBe(2);expect(reviews).toBe(2)
 expect(f.view().messages.filter(m=>m.role==='user')).toHaveLength(1)
})

it('retries an interrupted read-only review without repeating the Worker or its continuation',async()=>{
 let workers=0,reviews=0
 const f=fixture(async r=>{
  if(r.role==='worker')return {state:'ready',summary:++workers===1?'Observed':'Verified',reply:'Recorded observation',question:null,handbacks:[]}
  if(JSON.parse(r.input).resultReview){
   if(++reviews===1)throw Error('Transient connection loss')
   return reviews===2?{decision:'continue',nextStep:'Read the original log',reply:''}:
    {decision:'answer',nextStep:'',reply:'Original log verified.'}
  }
  await r.onTool!('worker_manage',{action:'assign',id:'research',revision:0,requestId:'log',text:'Investigate'},'assign')
  return {reply:'Checking.'}
 },true)
 f.send('Explain the unexpected result')
 await settle(f.h,()=>f.view().messages.some(m=>m.text==='Original log verified.'))
 const [ticket]=f.h.store.tickets.list()
 expect(ticket!.ended?.outcome).toBe('completed')
 expect(ticket!.inputs.filter(i=>i.kind==='note'&&i.text==='Read the original log')).toHaveLength(1)
 expect([workers,reviews]).toEqual([2,3])
})

it.each(['shutdown','legacy failure','legacy cancellation'])('recovers only the unfinished independent review after %s',async scenario=>{
 let workers=0,reviews=0
 const f=fixture(async r=>{
  if(r.role==='worker'){workers++;return {state:'ready',summary:'Read both sources',reply:'Two sources available',question:null,handbacks:[]}}
  if(JSON.parse(r.input).resultReview){
   reviews++
   if(reviews===1)throw Error('Transient connection loss')
   if(reviews===2)await new Promise<void>((_,reject)=>r.signal!.addEventListener('abort',()=>reject(Error('Codex turn interrupted: ')),{once:true}))
   return {decision:'answer',nextStep:'',reply:'Both sources independently checked.'}
  }
  await r.onTool!('worker_manage',{action:'assign',id:'research',revision:0,requestId:'docs',text:'Compare the two sources'},'assign')
  return {reply:'Checking.'}
 },true)
 f.send('Compare two sources')
 await settle(f.h,()=>reviews===2)
 const [review]=f.h.store.list<{id:string;ticketId:string;triggerId:string}>('chat-result-review')
 const job='router:review-retry:'+review!.id
 expect(f.view().tasks[0]).toMatchObject({state:'running',reviewing:true})
 hosts.splice(hosts.indexOf(f.h),1)
 await f.h.close()
 const db=new DatabaseSync(join(f.config.stateDir,'state.sqlite'))
 try{
  expect(db.prepare('SELECT state FROM jobs WHERE id=?').get(job)?.state).toBe('pending')
  if(scenario!=='shutdown')db.prepare("UPDATE jobs SET state='failed',error='Error: Codex turn interrupted: ' WHERE id=?").run(job)
  if(scenario==='legacy cancellation')db.prepare("UPDATE records SET body=json_set(body,'$.cancelRequested',1) WHERE kind='chat-run' AND id=?").run(review!.triggerId)
 }finally{db.close()}
 const next=new Runtime(f.config,{model:f.model});hosts.push(next)
 if(scenario==='legacy cancellation'){
  expect(next.store.db.prepare('SELECT state FROM jobs WHERE id=?').get(job)?.state).toBe('failed')
  expect(next.store.get('chat-result-review',review!.id)).not.toHaveProperty('decision')
  return
 }
 expect(next.store.jobs().some(j=>j.id===job)).toBe(true)
 await settle(next,()=>next.store.tickets.get(review!.ticketId)?.ended?.outcome==='completed')
 expect(next.store.get('chat-result-review',review!.id)).toMatchObject({decision:'answer'})
 expect(next.chat.view(f.c.id,'local-operator').messages.filter(m=>m.text==='Both sources independently checked.')).toHaveLength(1)
 expect([workers,reviews]).toEqual([1,3])
})

it.each([undefined,'比较 CSV 表头'])('keeps the detailed brief available and uses the original request or supplied title in task previews (%s)',async title=>{
 const work=gate(),request='帮我比较两份文档。',brief='User request: '+request+' Read the official documents in detail.'
 const f=fixture(async r=>{
  if(r.role==='worker'){await work.wait;return {state:'ready',summary:'Compared',reply:'Compared',question:null,handbacks:[]}}
  if(JSON.parse(r.input).resultReview)return {decision:'answer',reply:'已比较。',nextStep:''}
  const result=await r.onTool!('worker_manage',{action:'assign',id:'research',revision:0,requestId:'docs',text:brief,...(title?{title}:{})},'assign')
  expect(result.success).toBe(true)
  return {reply:'开始比较。'}
 },true)
 f.send(request)
 try{
  await settle(f.h,()=>!!f.view().tasks.length)
  const view=f.view()
  expect(view.tasks[0]?.title).toBe(title??request)
  expect(view.participants.find(p=>p.id==='research')?.latestMessage?.text).toBe(title??request)
  expect(view.messages.find(m=>m.handoff==='assignment')?.text).toBe(brief)
 }finally{work.release()}
 await settle(f.h,()=>f.view().tasks[0]?.state==='completed')
})

it('lets the originating Chat close only its expired pre-migration review without accepting or replaying it',async()=>{
 let workers=0
 const hold=gate(),f=fixture(async r=>{
  if(r.role==='worker'){workers++;return {state:'ready',summary:'Read documents',reply:'Stored observation',question:null,handbacks:[]}}
  if(JSON.parse(r.input).resultReview){await hold.wait;return {decision:'answer',nextStep:'',reply:'Reviewed.'}}
  await r.onTool!('worker_manage',{action:'assign',id:'research',revision:0,requestId:'old',text:'Read both documents'},'assign')
  return {reply:'Checking.'}
 },true)
 const sent=f.send('Read both documents')
 try{
  await settle(f.h,()=>f.h.store.jobs().some(j=>j.id.startsWith('router:result:chat-result-review:')))
  const [review]=f.h.store.list<ChatResultReview>('chat-result-review')
  const ticketId=review!.ticketId,reviewId=review!.id,eventId=reviewId.slice('chat-result-review:'.length)
  const event=f.h.store.get<WorkerEventReceipt>('async-worker-event',eventId)!
  const legacy={...event,basis:{...event.basis,ownerEpoch:null,dataRevision:null,bindingRevision:null}}
  f.h.store.put('async-worker-event',eventId,legacy)
  await settle(f.h,()=>!!f.h.store.get('router-read',reviewId))
  expect(f.h.store.get('router-read',reviewId)).toMatchObject({reason:'worker_result_superseded'})
  const trigger=f.h.store.triggers.get(sent.runId)!,discussion=f.h.store.get<{discussion:string}>('chat-conversation',f.c.id)!.discussion
  const sibling=await f.h.manager.call({action:'assign',id:'research',revision:0,requestId:'sibling',text:'Independent task'},
   {trigger,discussion,singleChatInput:true,scoped:f.h.scopes.context(trigger,discussion)})
  const before=f.h.store.tickets.get(sibling.ticketId)
  expect(before?.ended).toBeUndefined()
  expect(f.h.chat.taskDetail(f.c.id,'local-operator','ticket:'+ticketId).activity).toMatchObject({state:'review_expired'})
  await expect(f.h.chat.closeExpiredReview(f.c.id,'other-owner',ticketId,reviewId)).rejects.toThrow()
  const other=f.h.chat.create('local-operator')
  await expect(f.h.chat.closeExpiredReview(other.id,'local-operator',ticketId,reviewId)).rejects.toThrow()
  await expect(f.h.chat.closeExpiredReview(f.c.id,'local-operator',sibling.ticketId,reviewId)).rejects.toThrow()
  const server=await serve(f.h)
  try{
   const path=server.url+'/api/chat/conversations/'+f.c.id+'/close-expired-review'
   const headers={authorization:'Bearer '+readFileSync(join(f.root,'state/access-token'),'utf8').trim(),origin:server.url,'content-type':'application/json'}
   const body=JSON.stringify({ticketId,reviewId})
   expect((await fetch(path,{method:'POST',headers:{origin:server.url,'content-type':'application/json'},body})).status).toBe(401)
   const response=await fetch(path,{method:'POST',headers,body})
   expect(response.status).toBe(200)
   expect(await response.json()).toEqual({state:'cancelled'})
  }finally{
   server.server.closeAllConnections()
   await new Promise<void>(done=>server.server.close(()=>done()))
  }
  expect(f.view().tasks.find(t=>t.id===ticketId)).toMatchObject({state:'cancelled',reviewing:false})
  expect(f.h.store.tickets.get(sibling.ticketId)).toEqual(before)
  expect(f.h.store.get('async-worker-event',eventId)).toEqual(legacy)
  expect(f.h.store.get('chat-result-review',reviewId)).not.toHaveProperty('decision')
  expect(f.h.store.get('router-cancelled',sent.runId)).toBeUndefined()
  expect(workers).toBe(1)
 }finally{hold.release()}
})

it('respects a human stop while the Router is deciding whether to continue',async()=>{
 const pending=gate();let reviewing=false,workers=0
 const f=fixture(async r=>{
  if(r.role==='worker'){workers++;return {state:'ready',summary:'Observed',reply:'Partial result',question:null,handbacks:[]}}
  if(JSON.parse(r.input).resultReview){reviewing=true;await pending.wait;return {decision:'continue',nextStep:'Check another log',reply:''}}
  await r.onTool!('worker_manage',{action:'assign',id:'research',revision:0,requestId:'log',text:'Investigate'},'assign')
  return {reply:'Checking.'}
 },true)
 f.send('Check the log')
 try{
  await settle(f.h,()=>reviewing)
  f.h.engine.stopTicket(f.h.store.tickets.list()[0]!.id,'Human stop')
 }finally{pending.release()}
 const review=f.h.store.list<{id:string}>('chat-result-review')[0]!
 await settle(f.h,()=>['done','failed'].includes(String(f.h.store.db.prepare('SELECT state FROM jobs WHERE id=?').get('router:result:'+review.id)?.state)))
 expect(workers).toBe(1)
 const [ticket]=f.h.store.tickets.list()
 expect(ticket!.ended).toBeDefined()
 expect(ticket!.inputs.some(i=>i.kind==='note'&&i.text==='Check another log')).toBe(false)
})

it('lets the same Worker switch evidence when a proposed manual step has an authorized alternative',async()=>{
 let workers=0,reviews=0
 const f=fixture(async r=>{
  if(r.role==='worker'){
   workers++
   if(workers===2)return {state:'blocked',summary:'Panel unavailable',reply:'The panel did not open.',question:'Can you open the panel?',handbacks:[]}
   return {state:'ready',summary:workers===1?'Observed':'Verified the setting',reply:'Read the local setting.',question:null,handbacks:[]}
  }
  const input=JSON.parse(r.input)
  if(input.resultReview){
   reviews++
   if(reviews===1)return {decision:'continue',nextStep:'Inspect the panel.',reply:''}
   if(reviews===2){
    expect(input.resultReview).toMatchObject({previousChecks:['Inspect the panel.'],proposedQuestion:'Can you open the panel?'})
    expect(f.h.store.tickets.list()[0]!.attention).toBeUndefined()
    return {decision:'continue',nextStep:'Read the setting from its original file.',reply:''}
   }
   return {decision:'answer',nextStep:'',reply:'The verified setting explains it.'}
  }
  await r.onTool!('worker_manage',{action:'assign',id:'research',revision:0,requestId:'panel',text:'Investigate the setting'},'assign')
  return {reply:'Checking.'}
 },true)
 f.send('Explain the setting')
 await settle(f.h,()=>f.view().messages.some(m=>m.text==='The verified setting explains it.'))
 expect([workers,reviews]).toEqual([3,3])
 expect(f.view().messages.some(m=>m.text==='Can you open the panel?')).toBe(false)
 expect(f.h.store.tickets.list()).toHaveLength(1)
})

it('repairs a malformed Router review without re-running tools or the Worker',async()=>{
 const question='Which profile should be updated?'
 let workerCalls=0,reviewCalls=0,repairs=0
 const f=fixture(async r=>{
  if(r.role==='worker'){workerCalls++;return {state:'ready',summary:'Two profiles',reply:'Two profiles',question:null,handbacks:[]}}
  const input=JSON.parse(r.input)
  if(input.resultReview){reviewCalls++;throw new InvalidReplyError('codex',question)}
  if(input.draft){
   repairs++;expect(input.draft).toBe(question);expect(r.tools).toEqual([]);expect(r.onTool).toBeUndefined()
   return {reply:question,decision:'ask_user',nextStep:''}
  }
  await r.onTool!('worker_manage',{action:'assign',id:'research',revision:0,requestId:'profiles',text:'Inspect profiles'},'assign')
  return {reply:'Checking.'}
 },true)
 f.send('Update my profile')
 await settle(f.h,()=>f.h.store.tickets.list().some(t=>t.attention?.question===question))
 expect([workerCalls,reviewCalls,repairs]).toEqual([1,1,1])
})

it('records a genuine user decision on the same open ticket',async()=>{
 const question='Which of your two profiles should be updated?'
 const f=fixture(async r=>{
  if(r.role==='worker')return {state:'ready',summary:'Two profiles',reply:'Both profiles exist.',question:null,handbacks:[]}
  const input=JSON.parse(r.input)
  if(input.resultReview)return {decision:'ask_user',nextStep:'',reply:question}
  await r.onTool!('worker_manage',{action:'assign',id:'research',revision:0,requestId:'profiles',text:'Inspect the profiles'},'assign')
  return {reply:'Checking.'}
 },true)
 f.send('Update my profile')
 await settle(f.h,()=>f.h.store.tickets.list().some(t=>t.attention?.question===question))
 expect(f.h.store.tickets.list()[0]!.ended).toBeUndefined()
 expect(f.calls.filter(r=>r.role==='worker')).toHaveLength(1)
})

it('ends a stalled Router reply after a confirmed assignment and answers the next message while the Worker runs',async()=>{
 const work=gate(),router=gate()
 let assigned=false,worker:ModelRequest|undefined
 const f=fixture(async request=>{
  if(request.role==='worker'){
   worker=request
   await work.wait
   return {state:'ready',summary:'Verified',reply:'Investigation complete',question:null,askedBy:null,handbacks:[]}
  }
  const input=JSON.parse(request.input)
  if(input.kind==='worker_result')return {reply:'排查完成。'}
  const call=(name:string,args:unknown)=>request.onTool!(name,args,randomUUID())
  if(input.trigger.text==='你有在看吗'){
   const receipt=await call('worker_manage',{action:'list'})
   expect(JSON.parse(receipt.contentItems[0]!.text!).workers[0].status).toBe('running')
   return {reply:'在，Worker 正在查。'}
  }
  const receipt=await call('worker_manage',{action:'assign',revision:0,requestId:'long-research',id:'research',text:'Investigate the issue'})
  expect(JSON.parse(receipt.contentItems[0]!.text!)).toMatchObject({ticketId:expect.any(String),status:'queued'})
  assigned=true
  const signal=request.signal!
  const stopped=new Promise<void>(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true}))
  await Promise.race([stopped,router.wait])
  signal.throwIfAborted()
  return {reply:'Late reply'}
 },true)
 const first=f.send('查一下这个问题')
 try{
  await settle(f.h,()=>assigned&&!!worker)
  f.send('你有在看吗')
  await settle(f.h,()=>f.view().messages.some(message=>message.text==='在，Worker 正在查。'))
  expect(f.view().messages.filter(message=>!message.recipient).map(message=>message.text)).toEqual([
   '查一下这个问题','你有在看吗','已交给 research 处理。','在，Worker 正在查。',
  ])
  expect(f.h.store.get('router-result','router:'+first.runId)).toMatchObject({reply:'已交给 research 处理。'})
  expect(f.calls[0]!.signal!.aborted).toBe(true)
  const followup=f.calls.find(request=>request.role==='router'&&JSON.parse(request.input).trigger?.text==='你有在看吗')!
  expect(followup.threadId).toBeUndefined()
  expect(JSON.parse(followup.input).continuity.history.map((event:{text:string})=>event.text)).toContain('已交给 research 处理。')
  expect(worker!.signal!.aborted).toBe(false)
  expect(f.view().workers[0]!.tasks.map(task=>task.state)).toEqual(['running'])
 }finally{router.release();work.release()}
 await settle(f.h,()=>f.view().messages.some(message=>message.text==='排查完成。'))
 expect(f.calls.filter(request=>request.role==='worker')).toHaveLength(1)
})

it('delivers progress questions to the Router while a dispatched plan runs',async()=>{
 const work=gate(),stalled=gate()
 const requestText='Continuously investigate the build failure'
 let worker:ModelRequest|undefined
 const f=fixture(async r=>{
  if(r.role==='worker'){
   worker=r
   await work.wait
   return {state:'waiting',summary:'Build investigated',reply:'',question:null,askedBy:null,handbacks:[]}
  }
  const input=JSON.parse(r.input)
  if(input.trigger.text==='Any progress?'){
   expect(input.tasks).toEqual([expect.objectContaining({workerId:'research'})])
   return {reply:'The model checked the investigation.'}
  }
  if(input.trigger.text!==requestText)return {reply:'I can answer while the investigation runs.'}
  const result=await r.onTool!('router_goal',{action:'start',operationId:'build-plan',expectedRevision:0,
   title:'Build investigation',objective:'Find the cause of the build failure',authorizationQuote:requestText,
   criteria:[{id:'cause',description:'Explain the cause of the failure'}],
   nodes:[{id:'investigate',title:'Investigate',instruction:'Inspect the failed build',workerId:'research',criterionIds:['cause']}]},'plan')
  expect(JSON.parse(result.contentItems[0]!.text!)).toMatchObject({state:'active'})
  await Promise.race([stalled.wait,new Promise<void>(resolve=>r.signal!.addEventListener('abort',()=>resolve(),{once:true}))])
  r.signal!.throwIfAborted()
  return {reply:'A late reply'}
 },true)
 const first=f.send(requestText)
 try{
  await settle(f.h,()=>!!worker)
  const status=f.h.chat.send(f.c.id,'local-operator',{text:'Any progress?',clientMessageId:randomUUID(),locale:'zh-CN'})
  expect(f.h.store.get('router-dispatch','router:'+first.runId)).toMatchObject({items:[{kind:'plan',label:'Build investigation'}]})
  f.send('Are you still there?')
  await settle(f.h,()=>f.view().messages.some(m=>m.text==='I can answer while the investigation runs.'))
  expect(f.view().messages.find(m=>m.runId===status.runId&&m.role==='assistant')?.text).toBe('The model checked the investigation.')
  expect(f.view().messages.some(m=>m.text==='I queued “Build investigation” for execution.')).toBe(true)
  expect(worker!.signal!.aborted).toBe(false)
  expect(f.view().workers[0]!.tasks.map(t=>t.state)).toEqual(['running'])
 }finally{stalled.release();work.release()}
 expect(f.h.store.tickets.list()).toHaveLength(1)
 expect(f.calls.filter(r=>r.role==='worker')).toHaveLength(1)
})

it('rejects direct execution and confirms an accepted assignment after the Router provider fails',async()=>{
 let started=0
 const work=gate()
 const forbidden=['github_read','github_write','github_git','workspace_browser','chat_deliver_file','code_mode','superagent_shell']
 const f=fixture(async r=>{
  if(r.role==='worker'){
   started++
   await work.wait
   return {state:'ready',summary:'Verified',reply:'Done',question:null,askedBy:null,handbacks:[]}
  }
  if(JSON.parse(r.input).kind==='worker_result')return {reply:'Verified.'}
  expect(r.tools?.filter(t=>forbidden.includes(t.name))).toEqual([])
  expect(r.allowNativeTools).toBe(false)
  expect(r.options?.toolConnections).toEqual([])
  for(const name of forbidden){
   const denied=await r.onTool!(name,{},'direct-'+name)
   expect(denied.success).toBe(false)
   expect(JSON.parse(denied.contentItems[0]!.text!).code).toBe('worker_required')
  }
  const receipt=await r.onTool!('worker_manage',{action:'assign',id:'research',revision:0,requestId:'assignment',text:'Inspect the build log'},'assign')
  expect(receipt.success).toBe(true)
  throw Error('Provider closed after receiving the assignment')
 },true)
 const first=f.send('Inspect the build log')
 try{
  await settle(f.h,()=>started===1&&f.view().messages.some(m=>m.text==='I assigned this to research.'))
  expect(f.h.store.get('router-dispatch','router:'+first.runId)).toMatchObject({items:[{kind:'assign',label:'research'}]})
  expect(f.h.store.tickets.list()).toHaveLength(1)
 }finally{work.release()}
 await settle(f.h,()=>f.view().messages.some(m=>m.text==='Verified.'))
 expect(started).toBe(1)
})

it('finishes the active tool receipt before retiring the Router writer',async()=>{
 vi.useFakeTimers()
 const parent=new AbortController(),handoff=new RouterHandoff(parent.signal,false),effect=gate()
 const receipt={success:true,contentItems:[]}
 const admitted=handoff.tool(async()=>{await effect.wait;return receipt})
 handoff.record('Research',false)
 try{
  await vi.advanceTimersByTimeAsync(6000)
  expect(handoff.signal.aborted).toBe(false)
  const next=vi.fn(async()=>receipt)
  expect((await handoff.tool(next)).success).toBe(false)
  expect(next).not.toHaveBeenCalled()
  effect.release()
  expect(await admitted).toEqual(receipt)
  await vi.runAllTimersAsync()
  expect(handoff.yielded).toBe(true)
  expect(parent.signal.aborted).toBe(false)
  expect(handoff.reply()).toBe('Your follow-up was received.')
 }finally{effect.release();handoff.dispose();vi.useRealTimers()}
})

it('accepts consecutive HTTP messages while preserving authentication and conversation ownership',async()=>{
 const f=fixture(async r=>({reply:'Reply to '+JSON.parse(r.input).trigger.text})),server=await serve(f.h)
 try{
  const headers={authorization:'Bearer '+readFileSync(join(f.root,'state/access-token'),'utf8').trim(),'content-type':'application/json'}
  const path=server.url+'/api/chat/conversations/'+f.c.id+'/messages'
  const body=JSON.stringify({text:'First request',clientMessageId:randomUUID(),timeZone:'America/New_York'})
  expect((await fetch(path,{method:'POST',body})).status).toBe(401)
  expect((await fetch(path,{method:'POST',headers:{...headers,origin:'https://other.example'},body})).status).toBe(403)
  const other=f.h.chat.create('another-owner')
  expect((await fetch(server.url+'/api/chat/conversations/'+other.id+'/messages',{method:'POST',headers,body})).status).toBe(404)
  expect((await fetch(path,{method:'POST',headers,body})).status).toBe(202)
  const second=await fetch(path,{method:'POST',headers,body:JSON.stringify({text:'Second request',clientMessageId:randomUUID(),timeZone:'Mars/Olympus'})})
  expect(second.status).toBe(202)
  const {runId}=await second.json() as {runId:string}
  expect(f.h.chat.clientContext(runId)?.clientTimeZone).toBeUndefined()
  expect(f.view().messages.filter(m=>m.role==='user')).toHaveLength(2)
 }finally{await server.closeRuntime();hosts.splice(hosts.indexOf(f.h),1);server.server.closeAllConnections();await new Promise<void>(resolve=>server.server.close(()=>resolve()))}
})

it('recovers queued messages after restart without duplicate admission or overlapping Router turns',async()=>{
 const f=fixture(async r=>({reply:'Reply to '+JSON.parse(r.input).trigger.text})),messageId=randomUUID()
 const sent=f.h.chat.send(f.c.id,'local-operator',{text:'First request',clientMessageId:messageId,timeZone:'Pacific/Auckland',locale:'en-GB'});f.send('Second request')
 await f.h.close();hosts.splice(hosts.indexOf(f.h),1)
 let now=Date.parse('2026-01-01T10:59:59Z')
 const h=new Runtime(f.config,{model:f.model,clock:()=>{const at=now;now+=2000;return at}});hosts.push(h)
 expect(h.chat.send(f.c.id,'local-operator',{text:'First request',clientMessageId:messageId})).toEqual({runId:sent.runId,duplicate:true})
 await settle(h,()=>!h.chat.view(f.c.id,'local-operator').reply)
 expect(f.calls).toHaveLength(2)
 const first=JSON.parse(f.calls[0]!.input).runtimeContext,second=JSON.parse(f.calls[1]!.input).runtimeContext
 expect(first).toMatchObject({role:'router',localTime:expect.stringContaining('+13:00'),timeZone:'Pacific/Auckland',timeZoneSource:'browser',channel:'chat',locale:'en-GB',eventAt:h.store.triggers.get(sent.runId)!.at})
 expect(second).toMatchObject({timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone,timeZoneSource:'host'})
 expect(Date.parse(second.localTime)).toBeGreaterThan(Date.parse(first.localTime))
 expect(h.chat.view(f.c.id,'local-operator').messages.map(m=>m.text)).toEqual(['First request','Second request','Reply to First request','Reply to Second request'])
})

it('reads retained Router results within the same conversation, including a later turn, and rejects other readers',async()=>{
 let resource='',original=''
 const f=fixture(async r=>{
  if(!resource){
   const result=await r.onTool!('worker_manage',{action:'list'},'catalog')
   original=JSON.stringify(result);resource='model-tool-receipt/'+await r.retainToolResult!('catalog',result)
  }
  const page=await r.onTool!('router_read',{resource,limit:8000},'read')
  expect(page.success).toBe(true);expect(JSON.parse(page.contentItems[0]!.text!).text).toBe(original)
  return {reply:'Read the catalog'}
 },true)
 const first=f.send('List the team');await settle(f.h,()=>!f.view().reply)
 const second=f.send('Read the earlier result');await settle(f.h,()=>!f.view().reply)
 const other=f.h.chat.create('different-owner'),foreign=f.h.chat.send(other.id,'different-owner',{text:'Read something',clientMessageId:randomUUID()})
 await expect(f.h.resources.read({resource},{routerTriggerId:foreign.runId})).rejects.toThrow()
 await expect(f.h.resources.read({resource:'settings'},{routerTriggerId:second.runId})).rejects.toThrow('uploaded file')
 f.h.store.put('model-tool-receipt','worker-only',{triggerId:first.runId,ticketId:'task',result:{success:true,contentItems:[]}})
 await expect(f.h.resources.read({resource:'model-tool-receipt/worker-only'},{routerTriggerId:first.runId})).rejects.toThrow('outside')
 await f.h.chat.cancel(f.c.id,'local-operator',first.runId)
 await expect(f.h.resources.read({resource},{routerTriggerId:second.runId})).rejects.toThrow()
})

it('projects background tasks using their current discussion instead of their original assignment',async()=>{
 const f=fixture(async()=>({reply:'OK'})),initial=f.send('Start work'),trigger=f.h.store.triggers.get(initial.runId)!,discussion='local:chat:'+f.c.id
 const task=await f.h.manager.call({action:'assign',id:'research',revision:0,requestId:'move',text:'Move this task'}, {trigger,discussion})
 expect(f.view().workers[0]!.tasks).toHaveLength(1)
 const other=f.h.chat.create('other-owner'),next=f.h.chat.send(other.id,'other-owner',{clientMessageId:randomUUID(),text:'Continue work'})
 f.h.store.put('task-routing',task.ticketId,{discussion:'local:chat:'+other.id,parentTrigger:next.runId})
 expect(f.view().workers[0]!.tasks).toEqual([])
 expect(f.h.chat.view(other.id,'other-owner').workers[0]!.tasks).toMatchObject([{id:task.ticketId}])
})

it('uses the Chat zone for a new daily schedule and replays the same occurrence settings after edits',()=>{
 const f=fixture(async()=>({reply:''}),true)
 const sent=f.h.chat.send(f.c.id,'local-operator',{text:'Remind me every morning at nine.',clientMessageId:randomUUID(),locale:'en-GB',timeZone:'Pacific/Auckland'})
 const trigger=f.h.store.triggers.get(sent.runId)!,context=f.h.scopes.context(trigger,f.h.routerIngress.get(trigger.id)!.discussion)!
 const command={action:'schedule.put',operationId:'morning',expectedRevision:0,scopeId:context.route.scopeId,
   schedule:{id:'morning',name:'Daily reminder',triggerId:trigger.id,prompt:'Good morning',mode:'standalone',timing:{kind:'daily',time:'09:00',startAt:'2099-01-01T00:00:00Z'}}}
 const create=(input:unknown)=>f.h.proactive.command(input,context)
 const saved=create(command)
 expect(saved).toMatchObject({timing:{timezone:'Pacific/Auckland'}})
 const change={...command,schedule:{...command.schedule,timing:{...command.schedule.timing,timezone:'Asia/Shanghai'}}}
 expect(()=>create(change)).toThrow('operationId reused')
 expect(create({...change,operationId:'change-zone',expectedRevision:1})).toMatchObject({timing:{timezone:'Asia/Shanghai'}})
 expect(create(command)).toEqual(saved)
})
it.each([false,true])('answers a private follow-up while a Router tool is in flight and keeps the original stop target (scoped=%s)',async scoped=>{
 const started=gate(),release=gate()
 let originalReads=0
 const f=fixture(async r=>{
  const input=JSON.parse(r.input)
  if(input.kind==='chat_interjection'){
   expect(r.ephemeral).toBe(true);expect(r.threadId).toBeUndefined()
   expect(r.onTool).toBeUndefined();expect(r.tools).toEqual([]);expect(r.options?.toolConnections).toEqual([])
   expect(input.steps).toContainEqual(expect.objectContaining({actor:'router',state:'running'}))
   return {action:'answer',reply:'I am reading the current team status.'}
  }
  if(input.trigger?.text==='Repeat the status you gave me.'){
   expect(r.input).toContain('I am reading the current team status.')
   return {reply:'I said I was reading the team status.'}
  }
  expect((await r.onTool!('worker_manage',{action:'list'},'first')).success).toBe(true)
  expect((await r.onTool!('worker_manage',{action:'list'},'second')).success).toBe(true)
  return {reply:'Both checks complete.'}
 },scoped)
 const call=f.h.manager.call.bind(f.h.manager)
 vi.spyOn(f.h.manager,'call').mockImplementation(async(...args)=>{
  if(++originalReads===1){started.release();await release.wait}
  return call(...args)
 })
 const primary=f.send('Check team status twice.')
 await f.h.tick();await started.wait
 try{
  const a=f.send('Who is doing the current check?')
  const key=randomUUID(),b=f.send('What is happening now?',key)
  await settle(f.h,()=>f.view().messages.some(m=>m.runId===b.runId&&m.text==='I am reading the current team status.'))
  expect(f.h.store.get('chat-message','reply:router:'+a.runId)).toMatchObject({text:'I am doing this step myself.'})
  expect(f.send('What is happening now?',key)).toEqual({runId:b.runId,duplicate:true})
  expect(f.view().run).toMatchObject({id:primary.runId,state:'running'})
  expect(f.view().reply?.runId).toBe(primary.runId)
  expect(f.calls).toHaveLength(2);expect(originalReads).toBe(1)
  expect(f.h.store.list<any>('model-usage').find(row=>row.triggerId===b.runId)).toMatchObject({budgetTriggerId:primary.runId})
 }finally{release.release()}
 await settle(f.h,()=>!f.view().reply)
 expect(originalReads).toBe(2);expect(f.h.store.tickets.list()).toHaveLength(0)
 expect(f.view().messages.filter(m=>m.role==='assistant').map(m=>m.text)).toEqual([
  'I am doing this step myself.','I am reading the current team status.','Both checks complete.'])
 if(!scoped){
  f.send('Repeat the status you gave me.')
  await settle(f.h,()=>f.view().messages.some(m=>m.text==='I said I was reading the team status.'))
 }
})

it('carries only consumed human corrections into the newly created goal and its independent verification',async()=>{
 const original='Fix the bookclub sorting and verify it.'
 const correction='Deliver a room filter together with the sorting correction.'
 const status='Which stage is the work in?'
 const started=gate(),resume=gate()
 let contract:any,verifiedSource:string|undefined,toolError:string|undefined
 const f=fixture(async r=>{
  const data=JSON.parse(r.input)
  if(data.kind==='chat_interjection')return data.question===status?{action:'answer',reply:'I am inspecting the project.'}:{action:'update',reply:'I will include the room filter.'}
  if(data.kind==='chat_task_update'){
   expect(data.messages.map((m:any)=>m.text)).toEqual([correction])
   const receipt=await r.onTool!('router_goal',{action:'start',operationId:'combined-bookclub',expectedRevision:0,
    title:'Deliver the corrected agenda',objective:'Sort agenda rows and support room filtering',authorizationQuote:original,
    criteria:[{id:'sort',description:'Correct chronological order'},{id:'room',description:'Optional room filter'}],
    nodes:[{id:'coding',title:'Update the agenda',instruction:'Implement chronological ordering and a room filter',workerId:'research',criterionIds:['sort','room']}]},'combined-goal')
   if(!receipt.success)toolError=receipt.contentItems[0]?.text
   contract=f.h.store.list<any>('router-goal')[0]?.contract
   return {reply:'The combined work is underway.'}
  }
  if(data.kind==='goal_verification'){
   for(const source of data.evidence){
    const read=await r.onTool!('goal_evidence',{id:source.id},'inspect-'+source.id)
    if(data.stage.kind==='overall'&&source.key==='goal-authorizing-updates'){
     expect(read.success).toBe(true)
     expect(data.criteria.find((criterion:any)=>criterion.id==='__goal__').requiredEvidenceIds).toContain(source.id)
     verifiedSource=JSON.parse(read.contentItems[0]!.text!).content
    }
   }
   return {checks:data.criteria.map((c:any)=>({criterionId:c.id,verdict:'passed',explanation:'Fixture verifier opened permitted evidence.',evidenceIds:c.allowedEvidenceIds,repairCriterionIds:[]}))}
  }
  if(r.role==='worker')return {state:'ready',summary:'Implemented both agreed requirements',reply:'The work is ready.',question:null,handbacks:[],files:[]}
  if(data.trigger?.text===original){
   await r.onTool!('worker_manage',{action:'list'},'list')
   started.release();await resume.wait
  }
  return {reply:'Processing.'}
 },true)
 const primary=f.send(original)
 try{
  await f.h.tick();await started.wait
  const side=f.send(status)
  await settle(f.h,()=>f.h.store.get<any>('chat-run',side.runId)?.interjection?.state==='answered')
  const update=f.send(correction)
  await settle(f.h,()=>f.h.store.get<any>('chat-run',update.runId)?.interjection?.state==='update')
  resume.release()
  await settle(f.h,()=>!!contract||!!toolError)
  expect(toolError).toBeUndefined()
  expect(contract.triggerId).toBe(primary.runId)
  expect(contract.authorizingUpdates).toEqual([expect.objectContaining({triggerId:update.runId})])
  await settle(f.h,()=>!!verifiedSource)
  expect(verifiedSource).toContain(correction)
  expect(verifiedSource).not.toContain(status)
 }finally{resume.release()}
})

it('fences a proposed assignment until a mixed follow-up is read, then continues the same writer in order',async()=>{
 const firstRead=gate(),release=gate(),classifying=gate(),judge=gate()
 let denied=false,corrected=0
 const f=fixture(async r=>{
  const input=JSON.parse(r.input)
  if(input.kind==='chat_interjection'){
   classifying.release();await judge.wait
   return {action:'update',reply:'我在查，接下来只看 B。'}
  }
  if(input.kind==='chat_task_update'){
   corrected++;expect(input.messages.map((m:any)=>m.text)).toEqual(['谁在查？先别派工，只看 B。'])
   expect(r.threadId).toBe(firstThread)
   expect((await r.onTool!('worker_manage',{action:'list'},'check-b')).success).toBe(true)
   return {reply:'B 已核对。'}
  }
  if(r.role==='worker')throw Error('Obsolete assignment executed')
  await r.onTool!('worker_manage',{action:'list'},'check-a')
  const old=await r.onTool!('worker_manage',{action:'assign',id:'research',revision:0,requestId:'old',text:'Old action'},'old')
  denied=!old.success
  return {reply:'旧方案已派工。'}
 },true)
 let firstThread:string
 const impl=f.h.manager.call.bind(f.h.manager)
 const manager=vi.spyOn(f.h.manager,'call').mockImplementation(async(...args)=>{
  if(!firstThread){firstThread=f.h.store.list<any>('model-session').find(row=>!row.ephemeral)!.threadId;firstRead.release();await release.wait}
  return impl(...args)
 })
 const main=f.send('查 A 后安排检查。')
 await f.h.tick();await firstRead.wait
 const change=f.send('谁在查？先别派工，只看 B。')
 try{
  await classifying.wait;release.release()
  for(let i=0;i<4;i++)await f.h.tick()
  expect(manager).toHaveBeenCalledTimes(1)
  judge.release()
  await settle(f.h,()=>!f.view().reply)
 }finally{release.release();judge.release()}
 expect(denied).toBe(true);expect(corrected).toBe(1)
 expect(f.h.store.tickets.list()).toEqual([])
 expect(f.view().messages.filter(m=>m.role==='assistant').map(m=>[m.runId,m.text])).toEqual([[change.runId,'我在查，接下来只看 B。'],[main.runId,'B 已核对。']])
 expect(f.h.store.get('chat-run',change.runId)).toMatchObject({interjection:{parentId:main.runId,state:'applied'}})
 expect(manager).toHaveBeenCalledTimes(2)
})

it('parks the initial Router before delegation, survives restart and resumes the original request exactly once',async()=>{
 const started=gate(),release=gate();let resumed=false
 const f=fixture(async r=>{
   if(r.role==='worker')return {state:'ready',summary:'Completed',reply:'Verified',question:null,askedBy:null,handbacks:[]}
   if(JSON.parse(r.input).kind==='worker_result')return {reply:'Checked'}
   if(!resumed){started.release();await release.wait}
   else expect(JSON.parse(r.input)).toMatchObject({taskControl:{state:'resumed'}})
   const result=await r.onTool!('worker_manage',{action:'assign',id:'research',revision:0,requestId:'original-request',text:'Research the original subject'},'assign')
   expect(result.success).toBe(true)
   return {reply:'Delegated'}
 },true)
 const primary=f.send('帮我做一次小调研'),job='router:'+primary.runId
 await f.h.tick();await started.wait
 try{
   const key=randomUUID(),command=f.send('先暂停刚才的调研，等我说继续再做。',key)
   expect(f.send('先暂停刚才的调研，等我说继续再做。',key)).toEqual({...command,duplicate:true})
   expect(f.view().run).toMatchObject({id:primary.runId,state:'paused'})
   expect(f.h.store.db.prepare('SELECT state FROM jobs WHERE id=?').get(job)?.state).toBe('paused')
 }finally{release.release()}
 await f.h.close();hosts.splice(hosts.indexOf(f.h),1)
 const h=new Runtime(f.config,{model:f.model});hosts.push(h)
 for(let i=0;i<3;i++)await h.tick()
 expect(h.store.tickets.list()).toEqual([])
 expect(h.chat.view(f.c.id,'local-operator').run).toMatchObject({id:primary.runId,state:'paused'})
 resumed=true
 const key=randomUUID(),input={text:'继续刚才的调研',clientMessageId:key}
 h.chat.send(f.c.id,'local-operator',input)
 expect(h.chat.send(f.c.id,'local-operator',input).duplicate).toBe(true)
 await settle(h,()=>h.store.tickets.list().length>0)
 expect(h.store.list<{parentTrigger:string}>('worker-assignment').map(a=>a.parentTrigger)).toEqual([primary.runId])
})

it('handles pause and immediate resume while the old provider drains, without starting duplicate work',async()=>{
 const started=gate(),release=gate();let turns=0,completed=0
 const f=fixture(async r=>{
  if(++turns===1){started.release();await release.wait}
  r.signal!.throwIfAborted()
  completed++;return {reply:'Done'}
 })
 const first=f.send('Count the lines')
 await f.h.tick();await started.wait
 try{
   expect(f.h.chat.controlPendingWork(f.c.id,'local-operator',first.runId,'resume')).toEqual({state:'running'})
   f.h.chat.controlPendingWork(f.c.id,'local-operator',first.runId,'pause')
   expect(f.h.chat.controlPendingWork(f.c.id,'local-operator',first.runId,'resume')).toEqual({state:'queued'})
 }finally{release.release()}
 await settle(f.h,()=>!f.view().reply)
 expect(turns).toBe(2);expect(completed).toBe(1)
 expect(f.view().messages.filter(m=>m.role==='assistant').map(m=>m.text)).toEqual(['Done'])
})

it('keeps a parked task discoverable after other conversation and resumes it by its subject',async()=>{
 const f=fixture(async()=>({reply:'Done'}))
 const first=f.send('调研报表'),otherTitle='另一个问题'
 f.send('暂停一下')
 f.send(otherTitle)
 await settle(f.h,()=>!f.view().reply)
 expect(f.view().pausedTasks).toEqual([{id:first.runId,title:'调研报表'}])
 const command=f.send('继续之前暂停的报表')
 expect(f.h.store.get('chat-run',command.runId)).toMatchObject({interjection:{parentId:first.runId,state:'answered'}})
 expect(f.view().pausedTasks).toEqual([])
 await settle(f.h,()=>!f.view().reply)
 expect(f.calls.map(r=>JSON.parse(r.input).trigger.text)).toEqual([otherTitle,'调研报表'])
})

it('does not replay issued effects, resume a different account or consume qualified instructions as a control',async()=>{
 const f=fixture(async()=>({reply:'Done'}),true),first=f.send('调研天气')
 expect(()=>f.h.chat.controlPendingWork(f.c.id,'another-owner',first.runId,'pause')).toThrow()
 const qualified=f.send('如果下雨就暂停刚才的调研。')
 expect(f.h.store.get('chat-run',qualified.runId)).not.toHaveProperty('interjection')
 f.h.chat.controlPendingWork(f.c.id,'local-operator',first.runId,'pause')
 f.h.chat.setApprovalMode('local-operator','full')
 expect(()=>f.h.chat.controlPendingWork(f.c.id,'local-operator',first.runId,'resume')).toThrow(/permissions/)
 f.h.chat.beginRouterEffect(qualified.runId)
 expect(()=>f.h.chat.controlPendingWork(f.c.id,'local-operator',qualified.runId,'pause')).toThrow(/started/)
})

it('honors an explicit stop during a Router read without accepting its next action',async()=>{
 const firstRead=gate(),release=gate()
 const f=fixture(async r=>{
  await r.onTool!('worker_manage',{action:'list'},'check')
  await r.onTool!('worker_manage',{action:'assign',id:'research',revision:0,requestId:'old',text:'Old action'},'old')
  return {reply:'Obsolete completion'}
 },true)
 const impl=f.h.manager.call.bind(f.h.manager)
 const manager=vi.spyOn(f.h.manager,'call').mockImplementation(async(...args)=>{firstRead.release();await release.wait;return impl(...args)})
 const primary=f.send('Check status')
 await f.h.tick();await firstRead.wait
 let stop:{runId:string}
 try{
  stop=f.send('停止当前任务')
  await settle(f.h,()=>f.view().messages.some(m=>m.runId===stop!.runId&&m.role==='assistant'))
  expect(f.view().messages.some(m=>m.text==='Obsolete completion')).toBe(false)
 }finally{release.release()}
 await settle(f.h,()=>!f.view().reply)
 expect(manager).toHaveBeenCalledTimes(1)
 expect(f.h.store.get('chat-run',primary.runId)).toMatchObject({cancelRequested:true,cancelled:true})
 expect(f.view().run).toMatchObject({id:primary.runId,state:'cancelled'})
 expect(f.h.store.tickets.list()).toEqual([])
 expect(f.calls).toHaveLength(1)
})

it.each(['pending','update'])('recovers a correction after a crash at %s without dispatching the old action or sending a second acknowledgement',async phase=>{
 const reading=gate(),release=gate(),classifying=gate(),judge=gate()
 const revised='Skip the assignment and check B.'
 let restored=false,replayed=0
 const f=fixture(async r=>{
  const data=JSON.parse(r.input)
  if(data.kind==='chat_interjection'){
   classifying.release();await judge.wait
   return {action:'update',reply:'I will check B.'}
  }
  const revision=data.kind==='chat_task_update'?data:data.taskUpdate
  if(revision){
   expect(revision.messages.map((m:{text:string})=>m.text)).toEqual([revised])
   if(restored)replayed++
   return {reply:'Checked B.'}
  }
  if(restored)throw Error('The recovered writer overlooked the accepted input')
  await r.onTool!('worker_manage',{action:'list'},'first-read')
  await r.onTool!('worker_manage',{action:'assign',id:'research',revision:0,requestId:'obsolete',text:'Obsolete'},'obsolete')
  return {reply:'Obsolete'}
 },true)
 const impl=f.h.manager.call.bind(f.h.manager)
 vi.spyOn(f.h.manager,'call').mockImplementation(async(...args)=>{reading.release();await release.wait;return impl(...args)})
 const original=f.send('Read, then assign.'),clientId=randomUUID()
 await f.h.tick();await reading.wait
 const update=f.send(revised,clientId)
 const stateDir=mkdtempSync(join(f.root,'snapshot-'))
 try{
  await classifying.wait
  if(phase==='update'){judge.release();await settle(f.h,()=>!!f.h.store.get('chat-message','reply:interjection:'+update.runId))}
  expect(f.h.store.get('chat-run',update.runId)).toMatchObject({interjection:{state:phase}})
  f.h.store.db.prepare('VACUUM INTO ?').run(join(stateDir,'state.sqlite'))
 }finally{judge.release();release.release()}
 await settle(f.h,()=>!f.view().reply)
 await f.h.close();hosts.splice(hosts.indexOf(f.h),1);restored=true
 // Disabling the feature for new inputs must not orphan an already accepted message.
 const h=new Runtime({...f.config,stateDir,execution:{...f.config.execution,chatInterjections:false}},{model:f.model});hosts.push(h)
 expect(h.chat.send(f.c.id,'local-operator',{text:revised,clientMessageId:clientId})).toEqual({runId:update.runId,duplicate:true})
 await settle(h,()=>!h.chat.view(f.c.id,'local-operator').reply)
 const messages=h.chat.view(f.c.id,'local-operator').messages.filter(m=>m.role==='assistant')
 expect(messages.map(m=>[m.runId,m.text])).toEqual([[update.runId,'I will check B.'],[original.runId,'Checked B.']])
 expect(replayed).toBe(1);expect(h.store.tickets.list()).toEqual([])
 expect(h.store.get('chat-run',update.runId)).toMatchObject({interjection:{parentId:original.runId,state:'applied'}})
})

it('withdraws an in-flight short answer when its Chat permission changes',async()=>{
 const reading=gate(),release=gate(),classifying=gate(),judge=gate()
 const f=fixture(async r=>{
  const input=JSON.parse(r.input)
  if(input.kind==='chat_interjection'){
   classifying.release();await judge.wait;return {action:'answer',reply:'Stale observation'}
  }
  if(input.trigger?.text==='What can you see?')return {reply:'Answered under the current permission.'}
  await r.onTool!('worker_manage',{action:'list'},'read');return {reply:'Original complete.'}
 },true)
 const impl=f.h.manager.call.bind(f.h.manager)
 vi.spyOn(f.h.manager,'call').mockImplementation(async(...args)=>{reading.release();await release.wait;return impl(...args)})
 f.send('Inspect the team.');await f.h.tick();await reading.wait
 const input=f.send('What can you see?')
 try{await classifying.wait;f.h.chat.setApprovalMode('local-operator','full')}
 finally{judge.release();release.release()}
 await settle(f.h,()=>!f.view().reply)
 expect(f.view().messages.map(m=>m.text)).not.toContain('Stale observation')
 expect(f.h.store.get('chat-message','reply:router:'+input.runId)).toMatchObject({text:'Answered under the current permission.'})
})

it('finishes a natural-language stop even if its acknowledgement is cancelled, and drops earlier queued changes',async()=>{
 const reading=gate(),release=gate()
 const f=fixture(async r=>{
  const input=JSON.parse(r.input)
  if(input.kind==='chat_interjection')return input.question.includes('call off')?{action:'stop',reply:''}:{action:'update',reply:'I will check B.'}
  await r.onTool!('worker_manage',{action:'list'},'first')
  await r.onTool!('worker_manage',{action:'assign',id:'research',revision:0,requestId:'obsolete',text:'Obsolete'},'obsolete')
  return {reply:'Obsolete'}
 })
 const impl=f.h.manager.call.bind(f.h.manager)
 vi.spyOn(f.h.manager,'call').mockImplementation(async(...args)=>{reading.release();await release.wait;return impl(...args)})
 const main=f.send('Check the team.');await f.h.tick();await reading.wait
 const change=f.send('Only check B.')
 try{
  await settle(f.h,()=>!!f.h.store.get('chat-message','reply:interjection:'+change.runId))
  const stop=f.send('Please call off this entire task.')
  await settle(f.h,()=>!!f.h.store.get('chat-message','reply:router:'+stop.runId))
  const cancelling=f.h.chat.cancel(f.c.id,'local-operator',stop.runId)
  release.release();await cancelling
 }finally{release.release()}
 await settle(f.h,()=>!f.view().reply)
 expect(f.h.store.get('chat-run',main.runId)).toMatchObject({cancelled:true})
 expect(f.h.store.get('chat-run',change.runId)).toMatchObject({cancelled:true})
 expect(f.view().messages.some(m=>m.text==='Obsolete')).toBe(false);expect(f.h.store.tickets.list()).toEqual([])
})

it('queues an independent new job and respects the feature switch on the normal Chat entry point',async()=>{
 for(const enabled of [true,false]){
  const reading=gate(),release=gate()
  const f=fixture(async r=>{
   const input=JSON.parse(r.input)
   if(input.kind==='chat_interjection')return {action:'queue',reply:''}
   if(input.trigger.text==='Independent new job')return {reply:'New job complete'}
   await r.onTool!('worker_manage',{action:'list'},'held');return {reply:'Initial job complete'}
  })
  f.h.config.execution.chatInterjections=enabled
  const impl=f.h.manager.call.bind(f.h.manager)
  vi.spyOn(f.h.manager,'call').mockImplementation(async(...args)=>{reading.release();await release.wait;return impl(...args)})
  f.send('Check the team.');await f.h.tick();await reading.wait
  const next=f.send('Independent new job')
  try{
   if(enabled)await settle(f.h,()=>f.h.store.get<any>('chat-run',next.runId)?.interjection?.state==='queued')
   else expect(f.h.store.get<any>('chat-run',next.runId)?.interjection).toBeUndefined()
   expect(f.h.store.get('router-result','router:'+next.runId)).toBeUndefined()
  }finally{release.release()}
  await settle(f.h,()=>!f.view().reply)
  expect(f.view().messages.filter(m=>m.role==='assistant').map(m=>m.text)).toEqual(['Initial job complete','New job complete'])
  expect(f.calls.filter(r=>r.ephemeral)).toHaveLength(enabled?1:0)
 }
})

it('preserves an assignment already submitted when its receipt returns after a correction',async()=>{
 const submitted=gate(),receipt=gate(),worker=gate()
 const f=fixture(async r=>{
  const data=JSON.parse(r.input)
  if(r.role==='worker'){
   await worker.wait
   return {state:'ready',summary:'Original assignment complete',reply:'Original assignment complete',question:null,handbacks:[]}
  }
  if(data.resultReview)return {decision:'answer',nextStep:'',reply:'The existing Worker completed.'}
  if(data.kind==='chat_interjection')return {action:'update',reply:'I will check the original assignment.'}
  if(data.kind==='chat_task_update'||data.taskUpdate)return {reply:'One assignment was already submitted.'}
  const assign=(key:string)=>r.onTool!('worker_manage',{action:'assign',id:'research',revision:0,requestId:key,text:'Review A'},key)
  expect((await assign('sent-before-change')).success).toBe(true)
  expect((await assign('must-not-send')).success).toBe(false)
  return {reply:'Superseded'}
 },true)
 const impl=f.h.manager.call.bind(f.h.manager)
 vi.spyOn(f.h.manager,'call').mockImplementation(async(...args)=>{
  const result=await impl(...args)
  if((args[0] as any).requestId==='sent-before-change'){submitted.release();await receipt.wait}
  return result
 })
 const main=f.send('Assign the check.');await f.h.tick();await submitted.wait
 try{
  expect(f.h.store.tickets.list()).toHaveLength(1)
  const input=f.send('No more assignments. Check whether the first one went through.')
  await settle(f.h,()=>!!f.h.store.get('chat-message','reply:interjection:'+input.runId))
  receipt.release()
  await settle(f.h,()=>!!f.h.store.get('chat-message','reply:router:'+main.runId))
  expect(f.h.store.get('chat-message','reply:router:'+main.runId)).toMatchObject({text:'One assignment was already submitted.'})
  expect(f.h.store.get('chat-run',input.runId)).toMatchObject({interjection:{state:'applied'}})
  expect(f.h.store.tickets.list()).toHaveLength(1)
 }finally{receipt.release();worker.release()}
 await settle(f.h,()=>f.view().messages.some(m=>m.text==='The existing Worker completed.'))
})

it('keeps adjacent private chats separate and sends only confirmed evidence to a short reply',async()=>{
 const reading=gate(),release=gate()
 let reads=0
 const f=fixture(async r=>{
  const d=JSON.parse(r.input)
  if(d.kind==='chat_interjection'){
   expect(r.input).not.toContain('Foreign instruction')
   expect(d.readResults).toHaveLength(1)
   expect(d.readResults[0].tool).toBe('worker_manage')
   expect(d.readResults[0].text).toContain('research')
   expect(d.priorReplies).toEqual([{question:'Who did this step?',answer:'I am doing this step myself.'}])
   return {action:'answer',reply:'The first read found research.'}
  }
  if(d.trigger?.text==='Foreign instruction'){expect(r.input).not.toContain('Check twice');return {reply:'Other conversation only.'}}
  await r.onTool!('worker_manage',{action:'list'},'first')
  await r.onTool!('worker_manage',{action:'list'},'second')
  return {reply:'Finished the checks.'}
 },true)
 const impl=f.h.manager.call.bind(f.h.manager)
 vi.spyOn(f.h.manager,'call').mockImplementation(async(...args)=>{if(++reads===2){reading.release();await release.wait}return impl(...args)})
 f.send('Check twice');await f.h.tick();await reading.wait
 try{
  const other=f.h.chat.create('different-owner')
  const foreign=f.h.chat.send(other.id,'different-owner',{clientMessageId:randomUUID(),text:'Foreign instruction'})
  expect(f.h.store.get<any>('chat-run',foreign.runId)?.interjection).toBeUndefined()
  const actor=f.send('Who did this step?')
  await settle(f.h,()=>!!f.h.store.get('chat-message','reply:router:'+actor.runId))
  const follow=f.send('What had you found then?')
  await settle(f.h,()=>!!f.h.store.get('chat-message','reply:router:'+follow.runId))
  expect(f.h.store.get('chat-message','reply:router:'+follow.runId)).toMatchObject({text:'The first read found research.'})
 }finally{release.release()}
 await settle(f.h,()=>!f.view().reply)
})

it.each(['applied','read only','ended','reassigned','ends during delivery','ended before arrival','permission changed','claim expired','independent'] as const)(
 'routes private Chat input against the Worker turn present on arrival (%s)',async scenario=>{
  const worker=gate(),router=gate(),text='Use the existing UTF-8 fixture for that same test.'
  const offered:{resource:string}[]=[],receipts:string[]=[]
  let ticketId='',active=false,read:(()=>void)|undefined,claim:(()=>ReturnType<NonNullable<ModelRequest['onTool']>>)|undefined,followId='',routerRuns=0
  const f=fixture(async r=>{
    const d=JSON.parse(r.input)
    if(r.role==='worker'){
      r.onActive?.({interrupt:async()=>{},steer:async(value,ack)=>{
        const notice=JSON.parse(value)
        offered.push(notice);read=ack
        claim=()=>r.onTool!('superagent_read',{resource:notice.resource},'claim-'+randomUUID())
      }})
      active=true
      await worker.wait
      return {state:'ready',summary:'Original test complete',reply:'Completed the test.',question:null,handbacks:[],
        appliedChatInputs:scenario==='applied'?[followId,'forged-id']:[]}
    }
    if(d.resultReview)return {decision:'answer',nextStep:'',reply:'Verified.'}
    if(d.trigger?.text==='Fix the failing encoding test'){
      const result=await r.onTool!('worker_manage',{action:'assign',id:'research',text:'Fix the failing encoding test using existing fixtures',requestId:'encoding',revision:0},'assign')
      ticketId=JSON.parse(result.contentItems[0]!.text!).ticketId
      return {reply:'Started the test fix.'}
    }
    if(d.trigger?.text===text||d.trigger?.text==='What is the capital of Peru?'){
      routerRuns++
      if(scenario==='independent')return {reply:'Lima.'}
      await router.wait
      const send=(requestId:string)=>r.onTool!('worker_manage',{action:'send',requestId,revision:0,ticketId,text:'Router paraphrase which must not replace the original input'},requestId)
      const first=await send('clarification')
      receipts.push(JSON.parse(first.contentItems[0]!.text!).status)
      const second=await send('retry-with-another-id')
      receipts.push(JSON.parse(second.contentItems[0]!.text!).status)
      return {reply:first.success?'The Worker read the clarification.':'Handled by the Router after the turn changed.'}
    }
    return {reply:'Recorded.'}
  },true)
  if(scenario==='claim expired')f.h.config.turnTimeoutMs=1000
  const main=f.send('Fix the failing encoding test')
  try{
    await settle(f.h,()=>active&&!!f.h.store.get('router-result','router:'+main.runId))
    const before=f.h.store.tickets.get(ticketId)!,assignmentId=before.assignments.at(-1)!.id
    const message=scenario==='independent'?'What is the capital of Peru?':text,clientId=randomUUID()
    if(scenario==='ended before arrival')f.h.engine.stopTicket(ticketId)
    const foreign=f.h.chat.create('another-owner')
    const other=f.h.chat.send(foreign.id,'another-owner',{clientMessageId:randomUUID(),text:'Other Chat.'})
    expect(f.h.store.get('chat-run',other.runId)).not.toHaveProperty('workerTargets')
    followId=f.send(message,clientId).runId
    expect(f.send(message,clientId)).toMatchObject({runId:followId,duplicate:true})
    if(scenario==='ended before arrival')expect(f.h.store.get('chat-run',followId)).not.toHaveProperty('workerTargets')
    else expect(f.h.store.get('chat-run',followId)).toMatchObject({workerTargets:[{ticketId,assignmentId}]})
    await settle(f.h,()=>routerRuns===1)
    if(scenario==='ended')f.h.engine.stopTicket(ticketId)
    if(scenario==='reassigned')f.h.engine.assignmentInterrupted(ticketId,assignmentId)
    router.release()
    if(['applied','read only','ends during delivery','permission changed','claim expired'].includes(scenario)){
      await settle(f.h,()=>!!read)
      expect(offered).toHaveLength(1)
      expect(offered[0]!.resource).toMatch(/^chat-clarification\//)
      expect(JSON.stringify(offered)).not.toContain(text)
      expect(f.h.store.get('chat-run',followId)).toMatchObject({workerReceipt:{state:'offered'}})
      expect(f.h.store.tickets.get(ticketId)!.inputs).toHaveLength(before.inputs.length)
      read!();read!()
      expect(f.h.store.get('chat-run',followId)).toMatchObject({workerReceipt:{state:'offered',noticeReadAt:expect.any(Number)}})
      if(scenario==='ends during delivery')f.h.engine.stopTicket(ticketId)
      if(scenario==='permission changed')f.h.chat.setApprovalMode('local-operator','full')
      if(scenario==='claim expired')await settle(f.h,()=>f.h.store.get<any>('chat-run',followId)?.workerReceipt?.state==='missed')
      const result=await claim!().catch(()=>undefined)
      if(scenario==='applied'||scenario==='read only'){
        expect(result?.success).toBe(true)
        expect(JSON.parse(result!.contentItems[0]!.text!)).toMatchObject({text,inputId:followId})
        const trigger=f.h.store.triggers.get(followId)!,discussion=f.h.store.get<any>('chat-conversation',f.c.id).discussion
        await expect(f.h.manager.call({action:'send',ticketId:'different-ticket',text,requestId:'different-target',revision:0},
          {trigger,discussion,singleChatInput:true,scoped:f.h.scopes.context(trigger,discussion)})).rejects.toThrow('different ticket')
      }else expect(result?.contentItems[0]?.text??'').not.toContain(text)
      const duplicate=await claim!().catch(()=>undefined)
      expect(duplicate?.contentItems[0]?.text??'').not.toContain(text)
    }
    await settle(f.h,()=>!!f.h.store.get('router-result','router:'+followId))
    const applied=scenario==='applied'||scenario==='read only'
    expect(routerRuns).toBe(1)
    if(scenario!=='independent')expect(receipts).toEqual(Array(2).fill(applied?'worker_input_read':'worker_input_missed'))
    const attached=f.h.store.tickets.get(ticketId)!.inputs.filter(i=>i.kind==='trigger'&&f.h.store.triggers.get(i.triggerId)?.text===text)
    expect(attached).toHaveLength(applied?1:0)
    if(applied){
      expect(attached[0]).toMatchObject({deliveredTo:assignmentId,readAt:expect.any(String)})
      expect(f.h.store.get('chat-run',followId)).toMatchObject({workerReceipt:{state:'read'}})
      expect(f.h.store.get<any>('chat-run',followId).workerReceipt.appliedEventId).toBeUndefined()
    }
    f.h.manager.restoreSubscriptions()
    expect(f.h.store.threads.get('local:chat:'+f.c.id)?.subscriptions??[]).not.toContain(ticketId)
    expect(f.h.store.tickets.get(ticketId)?.follows).toEqual(before.follows)
    if(scenario==='ended'||scenario==='ends during delivery')expect(f.h.store.tickets.get(ticketId)!.ended).toBeDefined()
    if(scenario==='reassigned')expect(f.h.store.tickets.get(ticketId)!.assignments.at(-1)?.id).not.toBe(assignmentId)
    if(scenario==='independent')expect(offered).toHaveLength(0)
  }finally{router.release();worker.release()}
  if(scenario==='applied'||scenario==='read only'){
    await settle(f.h,()=>!!f.h.store.tickets.get(ticketId)?.ended)
    const receipt=f.h.store.get<any>('chat-run',followId).workerReceipt
    expect(f.h.store.get('async-worker-event',receipt.reportEventId)).toMatchObject({assignmentId:receipt.assignmentId,disposition:'applied'})
    if(scenario==='applied')expect(f.h.store.get('async-worker-event',receipt.appliedEventId)).toMatchObject({ticketId,assignmentId:receipt.assignmentId,kind:'result',disposition:'applied'})
    else expect(receipt.appliedEventId).toBeUndefined()
    expect(f.calls.filter(r=>r.role==='worker')).toHaveLength(1)
  }
})

it.each(['approved write','already applied','new thread','new backend','other Worker','revoked claim','permission changed','other conversation',
  'quarantined input','changed mandate','other assignment','missed claim','legacy receipt','unreported ID'] as const)(
 'reconciles a claimed clarification across Worker activations (%s)',async scenario=>{
  const resume=gate(),text='Use the exact wording from the second sample.'
  let ticketId='',inputId='',activations=0
  const f=fixture(async r=>{
    const data=JSON.parse(r.input)
    if(r.role==='worker'){
      ++activations
      r.onBackend?.(scenario==='new backend'&&activations===3?'replacement':'codex')
      if(activations===1){
        r.onActive?.({interrupt:async()=>{},steer:async(value,ack)=>{
          ack?.()
          const claimed=await r.onTool!('superagent_read',{resource:JSON.parse(value).resource},'claim')
          expect(claimed.success).toBe(true)
          inputId=JSON.parse(claimed.contentItems[0]!.text!).inputId
        }})
        await resume.wait
      }
      if(activations===2&&scenario==='approved write')await r.onTool!('superagent_shell',{
        command:'printf checked > checked.txt',access:'write',requestId:'checked',pendingNotice:'Approve writing checked.txt.'
      },'write')
      const ready=activations===3,reported=scenario==='already applied'?activations===1:ready
      return {state:ready?'ready':'waiting',summary:ready?'Finished':'Sampling',reply:ready?'Finished.':'',question:null,handbacks:[],
        appliedChatInputs:reported?[scenario==='unreported ID'?'another-input':inputId]:[]}
    }
    if(data.trigger?.text==='Sample twice'){
      const result=await r.onTool!('worker_manage',{action:'assign',id:'research',text:'Sample twice and document it',requestId:'sample',revision:0},'assign')
      ticketId=JSON.parse(result.contentItems[0]!.text!).ticketId
    }
    if(data.trigger?.text===text)await r.onTool!('worker_manage',{action:'send',ticketId,text,requestId:'send',revision:0},'send')
    return data.resultReview?{decision:'answer',nextStep:'',reply:'Reviewed.'}:{reply:'Recorded.'}
  },true,scenario==='approved write',scenario==='approved write')
  const {store}=f.h
  const events=()=>store.list<WorkerEventReceipt>('async-worker-event').filter(e=>e.kind==='result')
  const source=f.send('Sample twice')
  try{
    await settle(f.h,()=>activations===1&&!!store.get('router-result','router:'+source.runId))
    const sent=f.send(text)
    await settle(f.h,()=>inputId===sent.runId&&!!store.get('router-result','router:'+sent.runId))
  }finally{resume.release()}
  await settle(f.h,()=>events().length===1)
  const read=store.get<any>('chat-run',inputId),first=read.workerReceipt
  expect(first).toMatchObject({state:'read',claimContextDigest:expect.stringMatching(/^[a-f0-9]{64}$/),
    reportAttemptId:first.attemptId,reportEventId:events()[0]!.id})
  f.h.engine.note(ticketId,'The scheduled second sample is ready')
  await settle(f.h,()=>events().length===2)
  expect(store.get<any>('chat-run',inputId).workerReceipt).toEqual(first)
  if(scenario==='approved write'){
    const permission=f.h.permissions.forChat(f.c.id)[0]!
    f.h.chat.answerApproval(f.c.id,'local-operator',permission.id,'accept')
  }else{
    if(scenario==='new thread')store.put('run',ticketId,{...store.get<any>('run',ticketId),threadId:randomUUID()})
    if(scenario==='revoked claim')store.put('async-worker-revoked',first.attemptId,{reason:'revoked'})
    if(scenario==='missed claim')store.put('chat-run',inputId,{...read,workerReceipt:{...first,state:'missed'}})
    if(scenario==='legacy receipt')store.put('chat-run',inputId,{...read,workerReceipt:{...first,claimContextDigest:undefined}})
    if(scenario==='other Worker')store.put('chat-run',inputId,{...read,workerReceipt:{...first,workerId:'other'}})
    if(scenario==='other assignment')store.put('chat-run',inputId,{...read,workerReceipt:{...first,assignmentId:'other'}})
    if(scenario==='permission changed')store.put('chat-run',inputId,{...read,permissionEpoch:123})
    if(scenario==='other conversation')store.put('chat-run',inputId,{...read,conversationId:f.h.chat.create('local-operator').id})
    if(scenario==='changed mandate'){
      const task=store.tickets.get(ticketId)!
      store.tickets.save({...task,mandate:{...task.mandate,scope:'A new mandate'}})
    }
    f.h.engine.note(ticketId,'Document the final result')
    if(scenario==='quarantined input'){
      const task=store.tickets.get(ticketId)!
      store.put('task-continuation',ticketId,{ticketId,triggerId:source.runId,discussion:store.get<any>('chat-conversation',f.c.id).discussion,text:task.mandate.scope,
        inputIds:task.inputs.filter(i=>i.kind!=='trigger'||!i.triggerId.startsWith('chat-clarification:')).map(i=>i.id),
        priorAssignments:[],priorReports:[],priorJobs:[],priorMessages:[],priorToolCalls:[],workspaceReviewed:true,at:Date.now()})
    }
  }
  await settle(f.h,()=>events().length===3)
  const last=events().find(e=>e.attemptId===store.get<any>('async-worker-current',ticketId).attemptId)!
  expect(last).toMatchObject({ticketId,assignmentId:first.assignmentId,disposition:'applied'})
  expect(last.attemptId).not.toBe(first.attemptId)
  const final=store.get<any>('chat-run',inputId).workerReceipt
  if(scenario==='approved write'){
    expect(readFileSync(join(f.root,'checked.txt'),'utf8')).toBe('checked')
    expect(final).toMatchObject({attemptId:first.attemptId,readAt:first.readAt,reportAttemptId:last.attemptId,reportEventId:last.id,appliedEventId:last.id})
  }else if(scenario==='already applied'){
    expect(final).toEqual(first)
    expect(first.appliedEventId).toBe(first.reportEventId)
  }else{
    expect(final.appliedEventId).toBeUndefined()
    expect(final.reportEventId).toBe(first.reportEventId)
  }
})

it('binds a manual write approval to its actual shell job in independent goal evidence',async()=>{
 const request='Build and verify the approved file',command="printf '%s' tested > approved.txt"
 let ran=false,ledger:any
 const f=fixture(async r=>{
  const data=JSON.parse(r.input)
  if(r.role==='worker'){
   if(!ran){
    ran=true
    await r.onTool!('superagent_shell',{command,access:'write',requestId:'write-approved',pendingNotice:'Approve writing the test file.'},'write')
    return {state:'waiting',summary:'Waiting for the write decision',reply:'',question:null,handbacks:[]}
   }
   return {state:'ready',summary:'The approved write ran',reply:'Wrote approved.txt.',question:null,handbacks:[]}
  }
  if(data.kind==='goal_verification'){
   for(const evidence of data.evidence){
    const response=await r.onTool!('goal_evidence',{id:evidence.id},'inspect-'+evidence.id)
    if(evidence.key==='host-execution')ledger=JSON.parse(JSON.parse(response.contentItems[0]!.text!).content)
   }
   return {checks:data.criteria.map((criterion:any)=>({criterionId:criterion.id,verdict:'passed',explanation:'Read the execution ledger',evidenceIds:criterion.allowedEvidenceIds,repairCriterionIds:[]}))}
  }
  if(data.trigger?.text===request)await r.onTool!('router_goal',{action:'start',operationId:'approved-file',expectedRevision:0,title:request,
   objective:request,authorizationQuote:request,criteria:[{id:'write',description:'Verify the write and its approval',files:['approved.txt']}],
   nodes:[{id:'write',title:'Write test file',instruction:'Write and verify approved.txt',workerId:'research',criterionIds:['write']}]},'plan')
  return {reply:'Started.'}
 },true,true,true)
 f.send(request)
 await settle(f.h,()=>f.h.permissions.forChat(f.c.id).length===1)
 const permission=f.h.permissions.forChat(f.c.id)[0]!
 f.h.chat.answerApproval(f.c.id,'local-operator',permission.id,'accept')
 await settle(f.h,()=>f.h.store.list<any>('router-goal')[0]?.state==='completed')
 const action=f.h.permissions.get(permission.id)!,job=f.h.store.get<any>('work',action.jobId!)!
 expect(ledger.jobs.find((j:any)=>j.id===job.id)).toMatchObject({command,exitCode:0,userApproval:{receiptId:action.id,access:'write'}})
 expect(readFileSync(join(job.cwd,'approved.txt'),'utf8')).toBe('tested')
 const goal=f.h.store.list<any>('router-goal')[0],context=f.h.goals.context(goal)
 const evidence=(ctx=context)=>JSON.parse((f.h.verification as any).execution(job.ticketId,ctx)).jobs.find((j:any)=>j.id===job.id)?.userApproval
 expect(evidence()).toEqual({receiptId:action.id,access:'write'})
 for(const changes of [{approved:false},{automatic:true},{phase:'cancelled'},{phase:'uncertain'},{receipt:{success:false,contentItems:[]}},
    {jobId:'other-job'},{actor:{...action.actor,conversationId:'foreign'}},{actor:{...action.actor,ticketId:'foreign'}},
    {args:{...action.args,command:'different write'}},{actor:{...action.actor,agentId:'nested'}}]){
  f.h.store.put('chat-permission',action.id,{...action,...changes})
  expect(evidence()).toBeUndefined()
 }
 f.h.store.put('chat-permission',action.id,action)
 expect(evidence({...context,route:{...context.route,scopeId:'foreign'}})).toBeUndefined()
 const {stableDigest}=await import('../src/sources.ts')
 const channelId=stableDigest([job.ticketId,context.route.entryId]),channel=f.h.store.get<any>('task-channel',channelId)
 f.h.store.put('task-channel',channelId,{...channel,result:false})
 expect(evidence()).toBeUndefined()
 f.h.store.put('task-channel',channelId,channel)
 expect(evidence()).toEqual({receiptId:action.id,access:'write'})
 // The old snapshot format remains reproducible when an upgrade finds historical approvals.
 expect(JSON.parse((f.h.verification as any).execution(job.ticketId)).jobs.find((j:any)=>j.id===job.id)).not.toHaveProperty('userApproval')
 f.h.store.put('work',job.id,{...job,assignmentId:'superseded'})
 expect(evidence()).toBeUndefined()
 f.h.store.put('work',job.id,job)
 f.h.store.put('work-request',[job.ticketId,job.assignmentId,'root',action.id].join(':'),'different-job')
 expect(evidence()).toBeUndefined()
})

it.each([
 {name:'acknowledged notice while a 45-second job is running',ack:true,wait:45_000,received:true},
 {name:'transport success without a history acknowledgment',ack:false,wait:12_001,received:false},
 {name:'acknowledged notice after the maximum job wait',ack:true,wait:120_001,received:false},
 {name:'acknowledged notice near the original turn deadline',ack:true,wait:10_001,received:false,turnAge:20_000},
])('limits private clarification claims for $name',async({ack,wait,received,turnAge})=>{
 const work=gate()
 let worker:ModelRequest|undefined,resource='',acknowledge:(()=>void)|undefined,ticketId=''
 const f=fixture(async request=>{
  if(request.role==='worker'){
   request.onActive?.({interrupt:async()=>{},steer:async(value,onRead)=>{resource=JSON.parse(value).resource;acknowledge=onRead}})
   worker=request
   await work.wait
   return {state:'waiting',summary:'Checked',reply:'',question:null,handbacks:[]}
  }
  if(JSON.parse(request.input).trigger?.text==='Check the original file'){
   const result=await request.onTool!('worker_manage',{action:'assign',id:'research',text:'Check the original file',requestId:'write',revision:0},'assign')
   ticketId=JSON.parse(result.contentItems[0]!.text!).ticketId
  }
  return {reply:'Recorded.'}
 },true)
 if(turnAge)f.h.config.turnTimeoutMs=30_000
 const original=f.send('Check the original file')
 try{
  await settle(f.h,()=>!!worker&&!!f.h.store.get('router-result','router:'+original.runId))
  const input=f.send('Use the Friday wording in that file'),trigger=f.h.store.triggers.get(input.runId)!
  const discussion=f.h.store.get<any>('chat-conversation',f.c.id).discussion,attempt=f.h.store.list<any>('async-worker-attempt')[0]!
  vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']})
  if(turnAge)vi.setSystemTime(attempt.startedAt+turnAge)
  const result=f.h.manager.call({action:'send',ticketId,text:trigger.text,requestId:'clarify',revision:0},
   {trigger,discussion,singleChatInput:true,scoped:f.h.scopes.context(trigger,discussion)})
  await vi.advanceTimersByTimeAsync(0)
  expect(resource).toMatch(/^chat-clarification\//)
  expect(f.h.store.get<any>('chat-run',input.runId).workerReceipt.submittedAt).toBeDefined()
  if(ack)acknowledge!()
  await vi.advanceTimersByTimeAsync(Math.floor(wait/2))
  // Duplicate history receipts must not restart the acknowledged window.
  if(ack)acknowledge!()
  await vi.advanceTimersByTimeAsync(wait-Math.floor(wait/2))
  if(!received){
   expect(await result).toMatchObject({status:'worker_input_missed'})
   acknowledge!()
  }
  const read=await worker!.onTool!('superagent_read',{resource},'claim')
  expect(read.success).toBe(received)
  expect(read.contentItems[0]!.text!.includes(trigger.text)).toBe(received)
  expect((await result).status).toBe(received?'worker_input_read':'worker_input_missed')
 }finally{vi.useRealTimers();work.release()}
})

it.each(['before waiting','during background','two clarifications','after natural activation','revoked','different input','different thread','no steering on resume','no anchor','retry after resume','unanchored late send','approval wait','stopped','reassigned','permission changed','deadline','close'] as const)(
 'delivers a Chat clarification only on its own shell’s natural resume (%s)',async scenario=>{
  const finishFirst=gate(),sendNow=gate(),finishNext=gate()
  const main='Run the existing fixture',clarification='Use only its UTF-8 entries.'
  let activations=0,ticketId='',followId='',secondId='',resource='',nextRequest:ModelRequest|undefined
  const ambiguous=['no anchor','retry after resume','unanchored late send'].includes(scenario)
  const ineligible=ambiguous||scenario==='approval wait'
  const late=scenario==='after natural activation'||scenario==='unanchored late send'
  const rejected=['revoked','different input','different thread','no steering on resume','stopped','reassigned','permission changed','deadline'].includes(scenario)
  const retryNow=gate()
  const statuses:string[]=[],secondStatuses:string[]=[]
  const f=fixture(async r=>{
    const data=JSON.parse(r.input)
    if(r.role==='worker'){
      ++activations
      r.onBackend?.('codex')
      if(activations===2&&scenario==='different thread')r.onThread?.(randomUUID())
      r.onActive?.({supportsSteering:!(activations===2&&scenario==='no steering on resume'),interrupt:async()=>{},steer:async(value,ack)=>{
        resource=JSON.parse(value).resource
        ack?.()
      }})
      if(activations===1){
        await finishFirst.wait
        await r.onTool!('superagent_shell',{command:"while [ ! -f finish ]; do sleep 0.03; done",access:'workspace',requestId:'fixture',yieldMs:1},'fixture')
        if(ambiguous)await r.onTool!('superagent_shell',{command:"while [ ! -f finish ]; do sleep 0.04; done",access:'workspace',requestId:'second',yieldMs:1},'second')
        if(scenario==='approval wait')await r.onTool!('superagent_shell',{command:'touch approved',access:'write',requestId:'approval',pendingNotice:'Allow writing the fixture?'},'approval')
        return {state:'waiting',summary:'Waiting for the fixture',reply:'',question:null,handbacks:[],appliedChatInputs:[]}
      }
      nextRequest=r
      await finishNext.wait
      return {state:'ready',summary:'Checked fixture',reply:'Checked.',question:null,handbacks:[],appliedChatInputs:resource?[followId]:[]}
    }
    if(data.resultReview)return {decision:'answer',nextStep:'',reply:'Verified.'}
    if(data.trigger?.text===main){
      const result=await r.onTool!('worker_manage',{action:'assign',id:'research',text:main,requestId:'fixture',revision:0},'assign')
      ticketId=JSON.parse(result.contentItems[0]!.text!).ticketId
    }
    if(data.trigger?.text===clarification){
      await sendNow.wait
      for(const requestId of ['clarification','clarification-retry']){
        if(requestId==='clarification-retry'&&scenario==='retry after resume')await retryNow.wait
        const result=await r.onTool!('worker_manage',{action:'send',ticketId,text:clarification,requestId,revision:0},requestId)
        statuses.push(JSON.parse(result.contentItems[0]!.text!).status)
      }
    }
    if(data.trigger?.text==='Exclude blank entries too.'){
      const response=await r.onTool!('worker_manage',{action:'send',ticketId,text:data.trigger.text,requestId:'additional',revision:0},'additional')
      secondStatuses.push(JSON.parse(response.contentItems[0]!.text!).status)
    }
    return {reply:'Recorded.'}
  },true,true,true)
  const {h}=f,store=h.store
  const saved=()=>store.get<any>('chat-run',followId)
  if(scenario==='deadline')h.config.turnTimeoutMs=1000
  const original=f.send(main),finished=()=>writeFileSync(join(f.root,'finish'),'done')
  try{
    await settle(h,()=>activations===1&&!!store.get('router-result','router:'+original.runId))
    if(scenario==='before waiting')followId=f.send(clarification).runId
    finishFirst.release()
    await settle(h,()=>store.get<any>('run',ticketId)?.phase==='background')
    const shell=h.work.list(ticketId)[0]!
    expect(h.work.ownsRunningShell(shell)).toBe(true)
    const baseInputs=store.tickets.get(ticketId)!.inputs
    if(!followId)followId=f.send(clarification).runId
    if(scenario==='two clarifications'){
      secondId=f.send('Exclude blank entries too.').runId
      const second=store.get<any>('chat-run',secondId).workerTargets[0],first=saved().workerTargets[0]
      expect(second).toMatchObject({attemptId:first.attemptId,inputDigest:first.inputDigest})
      expect(second.captureDigest).toBeTruthy()
      expect(second.captureDigest).not.toBe(first.captureDigest)
    }
    if(ineligible)expect(saved().workerTargets[0].captureDigest).toBeUndefined()
    else expect(saved().workerTargets).toMatchObject([{attemptId:shell.reviewBasis!.attemptId,inputDigest:shell.reviewBasis!.inputDigest}])
    if(late){finished();await settle(h,()=>activations===2)}
    sendNow.release()
    if(ineligible){
      if(scenario==='retry after resume'){
        await settle(h,()=>statuses.length===1)
        finished()
        await settle(h,()=>activations===2)
        retryNow.release()
      }
      await settle(h,()=>statuses.length===2)
      expect(store.tickets.get(ticketId)!.inputs.filter(i=>i.kind==='trigger')).toEqual(baseInputs.filter(i=>i.kind==='trigger'))
    }else{
      await settle(h,()=>saved().workerReceipt?.state==='offered')
      expect(saved().workerReceipt).toMatchObject({backgroundJobId:shell.id})
      if(!late){
        expect(activations).toBe(1)
        expect(store.tickets.get(ticketId)!.inputs).toEqual(baseInputs)
        if(scenario==='revoked')store.put('async-worker-revoked',shell.reviewBasis!.attemptId,{reason:'revoked'})
        if(scenario==='different input')h.engine.note(ticketId,'Independently supplied new task input')
        if(scenario==='permission changed')store.put('chat-run',followId,{...saved(),permissionEpoch:123})
        if(scenario==='stopped')h.engine.stopTicket(ticketId)
        if(scenario==='reassigned')h.engine.assignmentInterrupted(ticketId,shell.assignmentId)
        if(scenario==='close'){
          hosts.splice(hosts.indexOf(h),1)
          await h.close()
          const db=new DatabaseSync(join(h.config.stateDir,'state.sqlite'),{readOnly:true})
          try{
            const row=db.prepare("SELECT body FROM records WHERE kind='chat-run' AND id=?").get(followId)!
            expect(JSON.parse(String(row.body)).workerReceipt.state).toBe('missed')
          }finally{db.close()}
          return
        }
        if(!rejected||scenario==='different thread'||scenario==='no steering on resume')finished()
      }
      if(rejected){
        await settle(h,()=>statuses.length===2)
        expect(saved().workerReceipt.state).toBe('missed')
        expect(resource).toBe('')
      }else{
        await settle(h,()=>!!nextRequest&&!!resource)
        const nextAttempt=store.get<any>('async-worker-current',ticketId).attemptId
        expect(nextAttempt).not.toBe(shell.reviewBasis!.attemptId)
        const before=store.tickets.get(ticketId)!.inputs
        expect(before.slice(baseInputs.length)).toMatchObject([{kind:'note',text:expect.stringContaining(shell.id)}])
        expect(saved().workerReceipt).toMatchObject({attemptId:nextAttempt,state:'offered',noticeReadAt:expect.any(Number)})
        const read=await nextRequest!.onTool!('superagent_read',{resource},'claim')
        expect(read.success).toBe(true)
        expect(read.contentItems[0]!.text).toContain(clarification)
        expect((await nextRequest!.onTool!('superagent_read',{resource},'again')).success).toBe(false)
        await settle(h,()=>statuses.length===2)
        expect(statuses).toEqual(['worker_input_read','worker_input_read'])
        if(scenario==='two clarifications'){
          await settle(h,()=>secondStatuses.length===1)
          expect(secondStatuses).toEqual(['worker_input_missed'])
          expect(store.get<any>('chat-run',secondId).workerReceipt.state).toBe('missed')
        }
        expect(store.tickets.get(ticketId)!.inputs).toHaveLength(before.length+1)
        finishNext.release()
        await settle(h,()=>!!saved().workerReceipt.appliedEventId)
        expect(activations).toBe(2)
        return
      }
    }
    expect(statuses).toEqual(['worker_input_missed','worker_input_missed'])
  }finally{
    finished();retryNow.release();finishFirst.release();finishNext.release();sendNow.release()
  }
})

it.each(['live','additional check','replacement twice','permission changed','history deleted','restart','cancelled on restart','ambiguous review','ambiguous Router call'] as const)(
 'rebuilds one scoped result review after a private memory replacement (%s)',async scenario=>{
  const workerGate=gate(),reviewGate=gate()
  const restart=['restart','cancelled on restart','ambiguous review','ambiguous Router call'].includes(scenario)
  let workers=0,reviews=0
  const f=fixture(async r=>{
    if(r.role==='worker'){
      workers++
      await workerGate.wait
      return {state:'ready',summary:'Checked local result',reply:'Checked.',question:null,handbacks:[]}
    }
    if(JSON.parse(r.input).resultReview){
      reviews++
      if(reviews===1){
        expect(r.input).toContain('Original review memory')
        await reviewGate.wait
        return {decision:'answer',nextStep:'',reply:'Stale review output'}
      }
      expect(r.threadId).toBeUndefined()
      expect(r.input).toContain('Updated review memory')
      expect(r.input).not.toContain('Stale review output')
      if(scenario==='additional check')return {decision:'continue',nextStep:'Compare the remaining source',reply:''}
      if(scenario==='replacement twice')replace('Newer review memory')
      return {decision:'answer',nextStep:'',reply:'Fresh review output'}
    }
    await r.onTool!('worker_manage',{action:'assign',id:'research',revision:0,requestId:'read',text:'Check the local result'},'assign')
    return {reply:'Checking.'}
  },true)
  let h=f.h
  const {runId}=f.send('Check the local result')
  const context=()=>h.scopes.context(h.store.triggers.get(runId)!,h.store.get<{discussion:string}>('chat-conversation',f.c.id)!.discussion)!
  let ref:{id:string;revision:number}
  function replace(content:string){
    const c=context()
    const candidate=h.memory.command(c,{action:'remember',operationId:'replace-'+content,expectedRevision:0,subject:'result',
      content,sourceIds:[h.memory.ingest(c).id],visibility:'private',replaces:[ref]}) as typeof ref
    h.memory.command(c,{action:'confirm',operationId:'confirm-'+content,expectedRevision:candidate.revision,id:candidate.id},true)
    const next=h.memory.fact(candidate.id)!
    ref={id:next.id,revision:next.revision}
  }
  let retryId='',id='',ticketId=''
  try{
    await settle(h,()=>workers===1)
    const c=context(),old=h.memory.command(c,{action:'remember',operationId:'original',expectedRevision:0,subject:'result',
      content:'Original review memory',sourceIds:[h.memory.ingest(c).id],visibility:'private',candidate:false},true) as typeof ref
    ref={id:old.id,revision:old.revision}
    workerGate.release()
    await settle(h,()=>reviews===1)
    const review=h.store.list<ChatResultReview>('chat-result-review')[0]!
    id=review.id;ticketId=review.ticketId;retryId='router:review-retry:'+id
    replace('Updated review memory')
    if(scenario==='permission changed'){
      const run=h.store.get<any>('chat-run',runId)
      h.store.put('chat-run',runId,{...run,permissionEpoch:100})
    }
    if(scenario==='history deleted'){
      const entry=h.memory.ingest(c)
      h.store.put('memory-evidence',entry.id,{...entry,revoked:true,version:entry.version+1})
    }
    if(restart){
      // Reproduce the previous release's job ledger. All other records come from the real Router/Worker path.
      const enqueue=h.store.enqueue.bind(h.store)
      vi.spyOn(h.store,'enqueue').mockImplementation((id,kind,payload)=>{if(id===retryId)throw Error('Memory audience changed');enqueue(id,kind,payload)})
    }
  }finally{workerGate.release();reviewGate.release()}
  const primary='router:result:'+id
  if(scenario==='permission changed'||scenario==='history deleted'||restart){
    await settle(h,()=>h.store.db.prepare('SELECT state FROM jobs WHERE id=?').get(primary)?.state==='failed'||
      !!h.store.get('router-read',id))
    expect(h.store.db.prepare('SELECT state FROM jobs WHERE id=?').get(retryId)).toBeUndefined()
    expect(h.store.get<ChatResultReview>('chat-result-review',id)?.decision).toBeUndefined()
    if(scenario==='permission changed'||scenario==='history deleted')return
    if(scenario==='cancelled on restart')h.store.put('chat-run',runId,{...h.store.get<any>('chat-run',runId),cancelRequested:true})
    if(scenario==='ambiguous review'){
      const sibling='chat-result-review:other-worker'
      h.store.put('chat-result-review',sibling,{...h.store.get<ChatResultReview>('chat-result-review',id),id:sibling,ticketId:'another-ticket'})
    }
    if(scenario==='ambiguous Router call'){
      const last=h.store.list<any>('chat-call').filter(c=>c.kind==='router'&&c.triggerId===runId).sort((a,b)=>b.startedAt-a.startedAt)[0]
      h.store.put('chat-call','other-model-activation',{...last,id:'other-model-activation'})
    }
    hosts.splice(hosts.indexOf(h),1)
    await h.close()
    h=new Runtime(f.config,{model:f.model});hosts.push(h)
    if(scenario!=='restart'){
      expect(h.store.db.prepare('SELECT state FROM jobs WHERE id=?').get(retryId)).toBeUndefined()
      return
    }
    expect(h.store.db.prepare('SELECT state FROM jobs WHERE id=?').get(primary)?.state).toBe('failed')
    expect(h.store.db.prepare('SELECT state FROM jobs WHERE id=?').get(retryId)?.state).toBe('pending')
  }
  await settle(h,()=>!!h.store.get('router-read',id))
  expect([workers,reviews]).toEqual([1,2])
  const messages=h.chat.view(f.c.id,'local-operator').messages
  expect(messages.some(m=>m.text==='Stale review output')).toBe(false)
  if(scenario==='additional check'){
    expect(h.store.get<ChatResultReview>('chat-result-review',id)?.decision).toBe('ask_user')
    expect(h.store.tickets.get(ticketId)?.attention?.question).toContain('Compare the remaining source')
    expect(messages.some(m=>m.text?.includes('Compare the remaining source'))).toBe(true)
    expect(h.store.db.prepare("SELECT count(*) AS n FROM jobs WHERE kind='execute' AND json_extract(payload,'$.ticketId')=?").get(ticketId)?.n).toBe(1)
  }else if(scenario==='replacement twice'){
    expect(h.store.get('router-read',id)).toMatchObject({reason:'review_unavailable'})
    expect(h.store.tickets.get(ticketId)?.assignments.at(-1)?.report?.state).toBe('blocked')
    expect(messages.some(m=>m.text?.includes('remains unconfirmed'))).toBe(true)
    expect(messages.some(m=>m.text==='Fresh review output')).toBe(false)
  }else{
    expect(h.store.get<ChatResultReview>('chat-result-review',id)?.decision).toBe('answer')
    expect(messages.filter(m=>m.text==='Fresh review output')).toHaveLength(1)
  }
})
