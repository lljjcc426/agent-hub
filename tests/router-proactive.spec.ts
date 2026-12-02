import {it,expect,afterEach,vi} from 'vitest'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {configSchema} from '../src/config.ts'
import {Runtime} from '../src/runtime.ts'
import type {Model,ModelRequest} from '../src/model.ts'
import type {MessageBatch,ScheduledRun} from '../src/router-proactive.ts'
import {stableDigest} from '../src/sources.ts'
import {readFileSync} from 'node:fs'
import {serve} from '../src/server.ts'
import {request as httpRequest} from 'node:http'
const roots:string[]=[],hosts:Runtime[]=[]
afterEach(async()=>{for(const h of hosts.splice(0))await h.close();for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true})})
async function until(h:Runtime,p:()=>boolean){for(let n=0;n<400;n++){await h.tick();await new Promise(r=>setTimeout(r,2));if(p())return}throw Error('Did not settle: '+JSON.stringify({b:h.store.list('router-batch'),runs:h.store.list('router-schedule-run'),jobs:h.store.db.prepare('SELECT id,state,error FROM jobs').all()}))}
function fixture(custom?:(r:ModelRequest,input:any)=>Promise<any>){
 const root=mkdtempSync(join(tmpdir(),'router-proactive-'));roots.push(root)
 let now=Date.parse('2026-11-07T00:00:00Z'),seq=0
 const calls:ModelRequest[]=[]
 const config=configSchema.parse({stateDir:join(root,'state'),acceptMode:'auto',rules:[],work:{sandboxDriver:'disabled'},execution:{router:{mode:'host',model:'terra',effort:'medium'},management:{enabled:true},workers:[{id:'one',backend:'codex',model:'sol',effort:'high'}]},sources:[{id:'local',kind:'local',cwd:root,workspace:{mode:'source'},allowedActors:['alice','bob'],allowedBots:['build-bot'],observed:true}]})
 const model:Model={async run(r){
  calls.push(r);let input=JSON.parse(r.input);const threadId=r.threadId??'native-'+calls.length,turnId='turn-'+calls.length;r.onThread?.(threadId);r.onTurn?.(turnId)
  const override=await custom?.(r,input);if(override!==undefined)return {threadId,turnId,text:JSON.stringify(override)}
  if(r.ephemeral){const text=input.triggers.map((t:any)=>t.text).join('\n'),action=text.includes('ambiguous')?'clarify':text.includes('continue')?'attach':text.includes('ignore')?'ignore':'accept';return {threadId,turnId,text:JSON.stringify({action,title:'Work',scope:text,reason:'Matched explicit input or written duty',question:'请选择要继续的任务。',rules:input.rules.map((r:any)=>r.id),ruleAssessments:input.rules.map((r:any)=>({id:r.id,matched:true,reason:'matched'})),targetTicketId:action==='attach'?input.existing[0]?.id??null:null})}}
  if(input.kind==='proactive_candidates'){
   const read=await r.onTool!('orchestrator_eval',{},'eval')
   if(!read.success)throw Error(JSON.stringify(read))
   const context=JSON.parse((read.contentItems[0] as any).text),text=context.triggers.map((t:any)=>t.text).join('\n')
   const target=text.includes('continue')?input.related.find((t:any)=>t.canAttach&&!t.ended):undefined
   const result=await r.onTool!('orchestrator_eval_decide',{action:target?'attach':text.includes('ignore')?'ignore':'accept',title:'Work',scope:text,reason:'Written duty with a settled request',rules:context.rules.map((r:any)=>r.id),ruleAssessments:context.rules.map((r:any)=>({id:r.id,matched:true,reason:'Build failure'})),targetTicketId:target?.id??null,direction:{implementation_requested:true,target_basis:'existing-standard',requires_design_decision:false,evidence:text},intent_evidence:text},'decide')
   if(!result.success)throw Error(JSON.stringify(result))
   const decision=JSON.parse((result.contentItems[0] as any).text)
   if(decision.state!=='accepted')return {threadId,turnId,text:JSON.stringify({reply:''})}
   if(target){const sent=await r.onTool!('worker_manage',{action:'send',ticketId:target.id,revision:0,requestId:'continue-'+input.primary,text},'send');if(!sent.success)throw Error(JSON.stringify(sent));return {threadId,turnId,text:JSON.stringify({reply:''})}}
   input={kind:'event',trigger:{id:input.primary},mandate:decision.mandate}
  }
  if(r.role==='router'){
   if(!['worker_result','task_followups'].includes(input.kind)&&(input.mandate.scope.includes('start')||input.schedule)){
    const result=await r.onTool!('worker_manage',{action:'assign',id:'one',text:input.mandate.scope,requestId:'assign-'+input.trigger.id,revision:0},'assign')
    if(!result.success)throw Error(JSON.stringify(result))
   }
   return {threadId,turnId,text:JSON.stringify({reply:input.kind==='worker_result'?'Router verified result':''})}
  }
  return {threadId,turnId,text:JSON.stringify({state:'ready',summary:'Verified 2',reply:'Worker-only result',question:null,askedBy:null,handbacks:[]})}
 }}
 const h=new Runtime(config,{model,clock:()=>now});hosts.push(h)
 h.scopes.command({action:'scope.put',operationId:'scope',expectedRevision:0,scope:{id:'team',tenantId:'org',name:'Team',managers:[JSON.stringify(['local','alice'])],workerIds:['one'],sourceIds:['local'],backendIds:['codex']}})
 for(const nativeId of ['g1','g2'])h.scopes.command({action:'entry.bind',operationId:nativeId,expectedRevision:0,scopeId:'team',sourceId:'local',accountNamespace:'account',nativeId,history:'group'})
 const command=(action:string,body:any={},expectedRevision=0)=>h.proactive.command({action,scopeId:'team',operationId:'op-'+(++seq),expectedRevision,...body}) as any
 const receive=(text:string,{group='g1',actor='alice',human=true,event='event-'+(++seq),thread=group+'-topic',addressed=true}:{group?:string;actor?:string;human?:boolean;event?:string;thread?:string;addressed?:boolean}={})=>h.receive('local',actor,{id:event,thread,scope:group,text,addressed},human) as any
 const context=(result:any)=>{const t=h.store.triggers.get(result.triggerId)!;return h.scopes.context(t,'local:'+t.threads[0]!.id)!}
 const enable=(extra={})=>command('settings.put',{settings:{enabled:true,debounceMs:100,maxWaitMs:500,cooldownMs:0,...extra}},h.proactive.controls('team').revision)
 const duty=(mode='auto',group='g1',revision=0)=>command('duty.put',{duty:{id:'build',name:'Build',entryIds:[h.scopes.bindings().find(e=>e.nativeId===group)!.id],instruction:'Investigate build failures',mode}},revision)
 const plan=(triggerId:string,extra:any={})=>command('schedule.put',{schedule:{id:'daily',name:'Daily check',triggerId,prompt:'start inspect scheduled work',mode:'standalone',notification:'always',timing:{kind:'once',startAt:new Date(now+1000).toISOString(),timezone:'Asia/Shanghai'},...extra}})
 return {h,config,model,calls,command,receive,context,enable,duty,plan,advance:(ms:number)=>{now+=ms},now:()=>now}
}
const batches=(h:Runtime)=>h.store.list<MessageBatch>('router-batch')
const runs=(h:Runtime)=>h.store.list<ScheduledRun>('router-schedule-run')

it.each(['once','daily'] as const)('delivers a due %s notice into the originating Chat and its schedule card once',async kind=>{
 const f=fixture(),chat=f.h.chat.create('owner'),other=f.h.chat.create('other')
 const name='Stand up',startAt=new Date(f.now()+60000).toISOString(),timezone='UTC',time='00:01'
 const text=kind==='once'?`/remind ${startAt} ${timezone} ${name}`:`/commit-daily ${startAt} ${timezone} ${time} ${name}`
 const input=f.h.chat.send(chat.id,'owner',{clientMessageId:'00000000-0000-4000-8000-000000000001',text})
 const c=f.context({triggerId:input.runId}),spec={id:'notice',triggerId:input.runId,name,timezone,startAt}
 f.h.proactive.command({scopeId:c.route.scopeId,operationId:'create',expectedRevision:0,...(kind==='once'?{action:'reminder.put',reminder:spec}:{action:'commitment.put',commitment:{...spec,time}})},c)
 f.advance(60000);f.h.proactive.tick();await f.h.flush()
 const run=runs(f.h)[0]!,deliveryId='schedule-reminder:'+run.id
 expect(f.h.store.outbox.status(deliveryId)).toBe('sent')
 await f.h.flush()
 const view=f.h.chat.view(chat.id,'owner')
 expect(view.messages.filter(m=>m.text===name)).toHaveLength(1)
 expect(view.schedules[0]?.lastResult).toMatchObject({text:name,messageId:'reply:'+deliveryId})
 expect(f.h.chat.view(other.id,'other').messages).toEqual([])
 expect(f.calls).toHaveLength(0)
})

it('withdraws pending notices when a reminder is moved or paused and uses only the new cadence',()=>{
 const f=fixture(),id='notice',zone='UTC',startAt=new Date(f.now()+60000).toISOString()
 const anchor=f.receive('/remind '+startAt+' '+zone+' Stand up')
 f.command('reminder.put',{reminder:{id,name:'Stand up',triggerId:anchor.triggerId,timezone:zone,startAt}})
 f.advance(60000);f.h.proactive.tick()
 const original=runs(f.h)[0]!,message=(r:ScheduledRun)=>'schedule-reminder:'+r.id
 expect(f.h.store.outbox.status(message(original))).toBe('pending')
 expect(()=>f.command('schedule.resume',{id},1)).toThrow('already run')

 const interval={kind:'interval',timezone:zone,startAt:new Date(f.now()+60000).toISOString(),intervalSeconds:60}
 f.command('schedule.retime',{id,timing:interval},1)
 expect(f.h.store.outbox.status(message(original))).toBe('dropped')
 expect(runs(f.h)[0]!.state).toBe('cancelled')
 f.advance(60000);f.h.proactive.tick()
 const next=runs(f.h).find(r=>r.id!==original.id)!
 expect(f.h.store.outbox.status(message(next))).toBe('pending')
 f.advance(60000);f.h.proactive.tick()
 expect(runs(f.h).filter(r=>r.state==='skipped')).toHaveLength(1)
 f.command('schedule.pause',{id},2)
 expect(f.h.store.outbox.status(message(next))).toBe('dropped')
 f.advance(3600000);f.h.proactive.tick()
 expect(runs(f.h)).toHaveLength(3)
 f.command('schedule.resume',{id},3)
 f.advance(60000);f.h.proactive.tick()
 const pending=f.h.store.deliveries().filter(d=>d.id.startsWith('schedule-reminder:')&&d.status==='pending')
 expect(pending.map(d=>d.text)).toEqual(['Stand up'])
 expect(f.calls).toHaveLength(0)
})

it('persists the next valid weekly occurrence and repairs legacy DST gaps without replay or resuming paused plans',async()=>{
 const f=fixture();f.advance(Date.parse('2026-03-01T07:30:00Z')-f.now())
 const anchor=f.receive('Authorize weekly check');await until(f.h,()=>f.calls.length===1)
 const plan=f.plan(anchor.triggerId,{timing:{kind:'weekly',startAt:new Date(f.now()).toISOString(),timezone:'America/New_York',time:'02:30',weekdays:[0]}})
 f.h.proactive.tick()
 const key=stableDigest(['team','daily']),next=f.h.store.get<any>('router-schedule',key)
 expect(new Date(next.nextAt).toISOString()).toBe('2026-03-15T06:30:00.000Z')
 expect(runs(f.h)).toHaveLength(1)
 // Reproduce the stored output of the old scheduler at the gap.
 f.h.store.put('router-schedule',key,{...next,nextAt:undefined})
 const paused={...plan,id:'paused',active:false,nextAt:undefined},expired={...plan,id:'expired',nextAt:undefined,timing:{...plan.timing,endAt:'2026-03-02T00:00:00Z'}}
 f.h.store.put('router-schedule',stableDigest(['team','paused']),paused)
 f.h.store.put('router-schedule',stableDigest(['team','expired']),expired)
 f.advance(9*86400000)
 hosts.splice(hosts.indexOf(f.h),1);await f.h.close()
 const h=new Runtime(f.config,{model:f.model,clock:f.now});hosts.push(h)
 expect(h.store.get<any>('router-schedule',key)).toMatchObject({...next,nextAt:Date.parse('2026-03-15T06:30:00Z')})
 expect(h.store.get('router-schedule',stableDigest(['team','paused']))).toEqual(paused)
 expect(h.store.get('router-schedule',stableDigest(['team','expired']))).toEqual(expired)
 expect(runs(h)).toHaveLength(1);expect(f.calls).toHaveLength(1)
})

it('batches rapid messages once and only Router delivers Worker results',async()=>{
 const f=fixture();f.enable();f.receive('start calculate 1+1',{event:'one'});f.advance(50);f.receive('Also verify the arithmetic',{event:'two'});expect(batches(f.h)).toHaveLength(1)
 await f.h.tick();expect(f.calls).toHaveLength(0);f.advance(101)
 await until(f.h,()=>f.h.store.deliveries().some(d=>d.text==='Router verified result'&&d.status==='sent'))
 expect(f.calls.filter(r=>r.ephemeral)).toHaveLength(1);expect(f.h.store.tickets.list()).toHaveLength(1)
 const router=f.calls.find(r=>r.role==='router'&&!r.ephemeral)!;expect(JSON.parse(router.input).messages.map((t:any)=>t.text)).toEqual(['start calculate 1+1','Also verify the arithmetic'])
 expect(f.calls.filter(r=>r.role==='router').every(r=>r.options?.effort==='medium')).toBe(true);expect(f.calls.find(r=>r.role==='worker')?.options?.effort).toBe('high')
 expect(f.h.store.deliveries().filter(d=>!d.channel.address.routerInbox).map(d=>d.text)).toEqual(['Router verified result'])
 expect(f.receive('start calculate 1+1',{event:'one'}).disposition).toBe('duplicate');expect(batches(f.h)).toHaveLength(1)
})
it('partitions members, groups, topics and policy versions, bounding continuous input wait',()=>{
 const f=fixture();f.enable();f.receive('ignore');f.receive('ignore',{actor:'bob'});f.receive('ignore',{group:'g2'});f.receive('ignore',{thread:'other'});expect(batches(f.h)).toHaveLength(4)
 for(let i=0;i<5;i++){f.advance(90);f.receive('ignore')}
 expect(batches(f.h)[0]!.dueAt).toBe(batches(f.h)[0]!.firstAt+500)
 f.advance(60);f.receive('ignore');expect(batches(f.h)).toHaveLength(5)
 f.duty();f.receive('ignore');expect(batches(f.h)).toHaveLength(6)
})
it.each(['observe','auto'] as const)('honors scoped duty %s without promoting subscriptions into authority',async mode=>{
 const f=fixture();f.enable();f.duty(mode)
 f.receive('start build investigation',{actor:'build-bot',human:false});f.receive('start build investigation',{group:'g2',actor:'build-bot',human:false})
 f.advance(101);await until(f.h,()=>batches(f.h)[0]?.state==='decided')
 if(mode==='auto')await until(f.h,()=>f.h.store.tickets.list().some(t=>t.ended))
 expect(f.h.store.tickets.list()).toHaveLength(mode==='auto'?1:0);expect(batches(f.h)).toHaveLength(1)
 expect(f.h.store.list<any>('router-admission').find(a=>a.discussion==='local:g2-topic').state).toBe('ignored')
})
it('rejects duty/schedule management by ordinary members and inferred inputs',()=>{
 const f=fixture(),human=f.receive('request',{actor:'bob'})
 expect(()=>f.h.proactive.command({action:'settings.put',scopeId:'team',operationId:'bad',expectedRevision:0,settings:{enabled:true}},f.context(human))).toThrow('scope manager')
 expect(()=>f.plan(human.triggerId)).toThrow('scope manager')
 f.duty();const bot=f.receive('build failure',{actor:'build-bot',human:false})
 expect(()=>f.plan(bot.triggerId)).toThrow('human authorization')
})
it('invalidates an in-flight decision after rule changes and freezes inputs during evaluation',async()=>{
 let release!:()=>void;const f=fixture(async r=>{if(JSON.parse(r.input).kind==='proactive_candidates')await new Promise<void>(r=>release=r)})
 f.enable();f.duty();f.receive('start build',{actor:'build-bot',human:false});f.advance(101)
 await until(f.h,()=>!!release);f.receive('start another build',{actor:'build-bot',human:false});expect(batches(f.h)).toHaveLength(2)
 f.duty('observe','g1',1);release();await until(f.h,()=>batches(f.h)[0]!.state==='failed');expect(f.h.store.tickets.list()).toHaveLength(0)
})
it('continues the same task and native thread, asks for ambiguity and never resumes human-stopped work',async()=>{
 let hold=false;const f=fixture(async r=>{if(r.role==='worker'&&hold)return {state:'waiting',summary:'Waiting',reply:'Waiting for clarification',question:null,askedBy:null,handbacks:[]}});f.enable();f.receive('start work');f.advance(101)
 await until(f.h,()=>f.h.store.deliveries().some(d=>d.text==='Router verified result'&&d.status==='sent'))
 const ticket=f.h.store.tickets.list()[0]!,thread=f.h.store.get<any>('run',ticket.id).threadId
 hold=true;f.receive('continue '+ticket.id);f.advance(101)
 await until(f.h,()=>f.calls.filter(r=>r.role==='worker').length===2&&f.h.store.tickets.get(ticket.id)?.assignments.at(-1)?.report?.state==='waiting')
 expect(f.h.store.tickets.list()).toHaveLength(1);expect(f.h.store.get<any>('run',ticket.id).threadId).toBe(thread)
 await until(f.h,()=>f.h.store.deliveries().filter(d=>!d.channel.address.routerInbox).every(d=>d.status==='sent'))
 f.receive('ambiguous continuation');f.advance(101);await until(f.h,()=>batches(f.h).at(-1)?.state==='decided')
 expect(f.h.store.deliveries().some(d=>d.text==='请选择要继续的任务。')).toBe(true);expect(f.h.store.tickets.list()).toHaveLength(1)
 f.h.engine.stopTicket(ticket.id,'Human stop');f.receive('continue '+ticket.id);f.advance(101);await until(f.h,()=>batches(f.h).at(-1)?.state==='failed')
 expect(f.calls.filter(r=>r.role==='worker')).toHaveLength(2)
})
it('schedules a real durable source event without impersonating a human and distinguishes delivery',async()=>{
 const f=fixture(),anchor=f.receive('Authorize daily check');await until(f.h,()=>f.calls.length===1)
 f.plan(anchor.triggerId,{timing:{kind:'once',startAt:new Date(f.now()+1000).toISOString(),timezone:'America/St_Johns'}});f.advance(65000)
 await until(f.h,()=>runs(f.h)[0]?.state==='completed'&&runs(f.h)[0]?.delivery==='sent')
 const run=runs(f.h)[0]!,trigger=f.h.store.triggers.get(run.triggerId!)!
 const turns=f.calls.map(r=>JSON.parse(r.input).runtimeContext).filter(t=>t.scheduledFor)
 expect(turns.map(t=>t.role)).toEqual(expect.arrayContaining(['router','worker']))
 for(const turn of turns){expect(turn).toMatchObject({timeZone:'America/St_Johns',timeZoneSource:'schedule',scheduledFor:new Date(run.scheduledAt).toISOString(),eventAt:trigger.at});expect(Date.parse(turn.localTime)-run.scheduledAt).toBe(64000)}
 expect(trigger.human).toBe(false);expect(trigger.meta.origin).toBe('scheduler');expect(f.h.store.list<any>('source-native-proof').some(p=>p.triggerId===trigger.id)).toBe(false)
 expect(run.taskIds).toHaveLength(1);expect(f.h.store.tickets.list()).toHaveLength(1)
 for(let i=0;i<4;i++)await f.h.tick();expect(runs(f.h)).toHaveLength(1)
 expect(f.h.store.deliveries().filter(d=>!d.channel.address.routerInbox).every(d=>d.text==='Router verified result')).toBe(true)
})
it('coalesces downtime, skips overlaps, pauses future runs separately and fences queued dispatch',async()=>{
 let release!:()=>void;const f=fixture(async(r,input)=>{if(input.schedule)await new Promise<void>(r=>release=r)})
 const anchor=f.receive('Authorize checks');await until(f.h,()=>f.calls.length===1)
 const p=f.plan(anchor.triggerId,{timing:{kind:'interval',startAt:new Date(f.now()+1000).toISOString(),intervalSeconds:60}})
 f.advance(181001);await until(f.h,()=>!!release);expect(runs(f.h)).toHaveLength(1);expect(runs(f.h)[0]!.scheduledAt).toBe(Date.parse(p.timing.startAt)+180000)
 f.advance(60000);await f.h.tick();expect(runs(f.h)[1]?.reason).toBe('Previous run is still active')
 f.command('schedule.pause',{id:p.id},p.revision);release()
 await until(f.h,()=>runs(f.h)[0]?.state==='completed');expect(runs(f.h)[0]?.state).toBe('completed')
 f.advance(120000);await f.h.tick();expect(runs(f.h)).toHaveLength(2)
 const paused=f.h.proactive.snapshot('team').schedules[0]!;f.command('schedule.resume',{id:p.id},paused.revision);f.advance(60000);f.h.proactive.tick()
 const current=f.h.proactive.snapshot('team').schedules[0]!;f.command('schedule.pause',{id:p.id},current.revision)
 await until(f.h,()=>runs(f.h).at(-1)?.state==='failed');expect(f.calls.filter(r=>JSON.parse(r.input).schedule)).toHaveLength(1)
})
it('does not let a forged scheduled marker bypass bot policy',()=>{
 const f=fixture(),t=f.h.sources.get('local')!.trigger({id:'fake',scope:'g1',thread:'g1-topic',text:'start work',addressed:true},'build-bot',false)
 t.meta.scheduledRun='forged';f.h.ingest(t);expect(f.h.routerIngress.get(t.id)?.state).toBe('ignored');expect(()=>f.h.routerIngress.authority(t.id)).toThrow()
})
it('revokes a queued schedule when its source authority or entry ownership is removed',async()=>{
 const f=fixture(),anchor=f.receive('Authorize check');await until(f.h,()=>f.calls.length===1);f.plan(anchor.triggerId)
 f.h.config.sources[0]!.allowedActors=['bob'];f.advance(1001);await f.h.tick()
 expect(runs(f.h)[0]?.state).toBe('skipped');expect(f.h.store.tickets.list()).toHaveLength(0)
})
it('recovers a queued occurrence once after restart, retains its identity and suppresses silent delivery',async()=>{
 const f=fixture(),anchor=f.receive('Authorize silent check');await until(f.h,()=>f.calls.length===1);f.plan(anchor.triggerId,{notification:'silent'});f.advance(1001);f.h.proactive.tick();const id=runs(f.h)[0]!.id
 await f.h.close();hosts.splice(hosts.indexOf(f.h),1)
 const h=new Runtime(configSchema.parse(f.config),{model:f.model,clock:f.now});hosts.push(h)
 await until(h,()=>runs(h)[0]?.state==='completed');expect(runs(h)).toHaveLength(1);expect(runs(h)[0]!.id).toBe(id);expect(runs(h)[0]!.delivery).toBe('none');expect(h.store.deliveries().filter(d=>!d.channel.address.routerInbox)).toHaveLength(0)
})
it('skips scheduled follow-up of completed work and keeps history deletion from reviving schedules',async()=>{
 const f=fixture(),anchor=f.receive('start work');await until(f.h,()=>f.h.store.deliveries().some(d=>d.text==='Router verified result'&&d.status==='sent'))
 const ticket=f.h.store.tickets.list()[0]!
 f.plan(anchor.triggerId,{mode:'continue',ticketId:ticket.id});f.advance(1001);await f.h.tick();expect(runs(f.h)[0]?.state).toBe('skipped');expect(f.h.store.tickets.list()).toHaveLength(1)
 f.duty();const c=f.context(anchor);f.h.memory.ingest(c);f.h.memory.command(c,{action:'history.delete',operationId:'delete-proactive',expectedRevision:0})
 expect(f.h.store.get<any>('router-schedule',stableDigest(['team','daily'])).prompt).toBe('');expect(f.h.store.list<any>('router-duty')[0].instruction).toBe('Investigate build failures')
 f.advance(600000);await f.h.tick();expect(f.h.store.tickets.list()).toHaveLength(1)
})

it.each(['off','observe'] as const)('retains the global %s ceiling over an auto duty',async mode=>{
 const f=fixture();f.enable();f.duty();f.h.config.acceptMode=mode
 f.receive('start build',{actor:'build-bot',human:false});f.advance(101)
 if(mode==='observe')await until(f.h,()=>batches(f.h)[0]?.state==='decided');else await f.h.tick()
 expect(f.h.store.tickets.list()).toHaveLength(0);expect(f.calls.filter(r=>r.role==='worker')).toHaveLength(0);expect(f.calls.filter(r=>JSON.parse(r.input).kind==='proactive_candidates')).toHaveLength(mode==='observe'?1:0)
})
it('enforces inferred cooldown on queued batches without delaying explicit requests',async()=>{
 const f=fixture();f.enable({cooldownMs:1000});f.duty();f.receive('build failed',{actor:'build-bot',human:false});f.advance(101)
 await until(f.h,()=>batches(f.h)[0]?.state==='decided')
 f.receive('build failed again',{actor:'build-bot',human:false});f.receive('ignore human request');f.advance(101)
 await until(f.h,()=>batches(f.h).find(b=>b.strength==='explicit')?.state==='decided')
 expect(batches(f.h).filter(b=>b.state==='pending')).toHaveLength(1);expect(f.calls.filter(r=>r.ephemeral||JSON.parse(r.input).kind==='proactive_candidates')).toHaveLength(2)
 f.advance(1000);await until(f.h,()=>batches(f.h).every(b=>b.state==='decided'));expect(f.calls.filter(r=>r.ephemeral||JSON.parse(r.input).kind==='proactive_candidates')).toHaveLength(3)
})
it('cancels a running occurrence, fences late output and preserves the recurring schedule',async()=>{
 let release!:()=>void;const f=fixture(async(r,input)=>{if(input.schedule){await new Promise<void>(r=>release=r);return {reply:'Do not publish cancelled output'}}})
 const anchor=f.receive('Authorize periodic check');await until(f.h,()=>f.calls.length===1)
 const p=f.plan(anchor.triggerId,{timing:{kind:'interval',intervalSeconds:60,startAt:new Date(f.now()+1000).toISOString()}})
 f.advance(1001);await until(f.h,()=>!!release)
 const r=runs(f.h)[0]!;f.command('run.cancel',{id:r.id},r.revision);release()
 await until(f.h,()=>f.h.store.list('router-error').length>0)
 expect(runs(f.h)[0]?.state).toBe('cancelled');expect(f.h.proactive.snapshot('team').schedules[0]?.active).toBe(true)
 expect(f.h.store.deliveries().some(d=>d.text.includes('cancelled output'))).toBe(false);expect(f.h.proactive.snapshot('team').schedules[0]?.id).toBe(p.id)
})
it('follows an open task through the scheduler without changing its ID, backend or native thread',async()=>{
 let workerCalls=0;const f=fixture(async r=>{if(r.role==='worker'&&++workerCalls===1)return {state:'waiting',summary:'Awaiting follow-up',reply:'Need follow-up',question:null,askedBy:null,handbacks:[]}})
 const anchor=f.receive('start original work');await until(f.h,()=>f.h.store.tickets.list()[0]?.assignments.at(-1)?.report?.state==='waiting')
 const ticket=f.h.store.tickets.list()[0]!,before=f.h.store.get<any>('run',ticket.id)
 f.plan(anchor.triggerId,{mode:'continue',ticketId:ticket.id,prompt:'Continue the original investigation with current evidence'});f.advance(1001)
 await until(f.h,()=>runs(f.h)[0]?.state==='completed'&&runs(f.h)[0]?.delivery==='sent')
 expect(f.h.store.tickets.list()).toHaveLength(1);expect(runs(f.h)[0]?.taskIds).toEqual([ticket.id]);expect(f.h.store.get<any>('run',ticket.id).threadId).toBe(before.threadId);expect(f.h.store.get<any>('run',ticket.id).backendId??'codex').toBe(before.backendId??'codex');expect(workerCalls).toBe(2)
})
it('binds persistent Router candidate attachment to the original task',async()=>{
 let calls=0;const f=fixture(async(r,input)=>{
  if(r.role==='worker'&&++calls===1)return {state:'waiting',summary:'Waiting',reply:'Waiting',question:null,askedBy:null,handbacks:[]}
 })
 f.duty();f.receive('start build',{actor:'build-bot',human:false});await until(f.h,()=>f.h.store.tickets.list()[0]?.assignments.at(-1)?.report?.state==='waiting')
 const original=f.h.store.tickets.list()[0]!,routers=f.calls.filter(r=>r.role==='router'&&!r.ephemeral).length
 f.receive('continue build',{actor:'build-bot',human:false});await until(f.h,()=>calls===2&&!!f.h.store.tickets.get(original.id)?.ended)
 expect(f.h.store.tickets.list()).toHaveLength(1);expect(f.calls.filter(r=>r.role==='router'&&!r.ephemeral).length).toBeLessThanOrEqual(routers+2)
})
it('keeps all batch inputs authoritative after delegation, including a later withdrawal of the first message',async()=>{
 const f=fixture();f.enable();const first=f.receive('start calculation');f.receive('verify it');f.advance(101)
 await until(f.h,()=>f.h.store.tickets.list().length===1)
 f.h.store.put('source-invalid-trigger',first.triggerId,{reason:'recalled'})
 await until(f.h,()=>f.h.store.tickets.list()[0]?.assignments.at(-1)?.report?.state==='blocked')
 expect(f.calls.filter(r=>r.role==='worker')).toHaveLength(0);expect(f.h.store.deliveries().filter(d=>!d.channel.address.routerInbox)).toHaveLength(0)
})
it('keeps an accepted schedule running after a failed Router reply without starting overlapping work',async()=>{
 const f=fixture(async(r,input)=>{
  if(input.schedule){const result=await r.onTool!('worker_manage',{action:'assign',id:'one',revision:0,requestId:'partial-schedule',text:'start waiting task'},'assign');expect(result.success).toBe(true);throw Error('Router failed after delegation')}
  if(r.role==='worker')return {state:'waiting',summary:'Waiting',reply:'',question:null,askedBy:null,handbacks:[]}
 })
 const anchor=f.receive('Authorize check');await until(f.h,()=>f.calls.length===1)
 f.plan(anchor.triggerId,{timing:{kind:'interval',intervalSeconds:60,startAt:new Date(f.now()+1000).toISOString()}});f.advance(1001)
 await until(f.h,()=>f.h.store.deliveries().some(d=>d.text==='I assigned this to one.'&&d.status==='sent'))
 expect(runs(f.h)[0]?.state).toBe('running')
 expect(f.h.store.tickets.list()).toHaveLength(1)
 f.advance(60000);await f.h.tick();expect(runs(f.h)[1]?.state).toBe('skipped');expect(f.h.store.tickets.list()).toHaveLength(1)
 const r=runs(f.h)[0]!;f.h.store.put('router-schedule-run',r.id,{...r,taskIds:[]}) // Simulate crash between task commit and secondary tracking.
 f.command('run.cancel',{id:r.id},r.revision)
 expect(runs(f.h)[0]?.taskIds).toHaveLength(1);expect(f.h.store.tickets.list()[0]?.ended?.by).toBe('human')
})
it('does not let scheduled inference manufacture more schedules or reconfigure Workers',async()=>{
 const denied:boolean[]=[];const f=fixture(async(r,input)=>{if(input.schedule){for(const [name,args] of [['router_manage',{action:'list',scopeId:'team'}],['worker_manage',{action:'configure',id:'one',revision:0,requestId:'forbidden',patch:{model:'other'}}]] as const){const response=await r.onTool!(name,args,'denied');denied.push(!response.success)}return {reply:'Scheduled read-only result'}}})
 const anchor=f.receive('Authorize check');await until(f.h,()=>f.calls.length===1);f.plan(anchor.triggerId);f.advance(1001)
 await until(f.h,()=>runs(f.h)[0]?.state==='completed');expect(denied).toEqual([true,true]);expect(f.h.settings.current().revision).toBe(0);expect(f.h.store.list('router-schedule')).toHaveLength(1)
})
it('exposes operator APIs with authentication and keeps model views within the current entry',async()=>{
 const f=fixture(),one=f.receive('request'),two=f.receive('request',{group:'g2'});f.duty('observe','g1');f.plan(one.triggerId)
 expect((f.h.proactive.command({action:'list',scopeId:'team'},f.context(two)) as any).schedules).toHaveLength(0)
 f.h.config.port=0;const server=await serve(f.h),headers={authorization:'Bearer '+readFileSync(server.tokenPath,'utf8').trim(),'content-type':'application/json'}
 try{
  expect((await fetch(server.url+'/router-proactive/state?scopeId=team')).status).toBe(401)
  expect((await fetch(server.url+'/router-proactive',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'list',scopeId:'team'})})).status).toBe(401)
  const response=await fetch(server.url+'/router-proactive',{method:'POST',headers,body:JSON.stringify({action:'list',scopeId:'team'})})
  expect(response.ok).toBe(true);expect((await response.json() as any).schedules).toHaveLength(1)
  const locked=await (await fetch(server.url+'/router-proactive')).text();expect(locked).not.toContain('职责与定时任务');expect(locked).not.toContain(one.triggerId)
  const setup=await fetch(server.url+'/account/setup',{method:'POST',headers,body:JSON.stringify({username:'test.owner',displayName:'Owner',password:'local test passphrase',remember:true})})
  expect(setup.status).toBe(201)
  const cookie=setup.headers.get('set-cookie')!.split(';')[0]!
  const html=await (await fetch(server.url+'/router-proactive',{headers:{cookie}})).text();expect(html).toContain('职责与定时任务');expect(html).not.toContain(one.triggerId)
 }finally{await new Promise<void>(resolve=>server.server.close(()=>resolve()))}
})
it('rejects an oversized batch within the full scoped context budget before inference or delegation',async()=>{
 const f=fixture(),scope=f.h.scopes.scope('team'),{routerId,revision,epoch,...input}=scope
 f.h.scopes.command({action:'scope.put',operationId:'small-budget',expectedRevision:revision,scope:{...input,contextBytes:4096}})
 f.enable();f.receive('start '+('x'.repeat(12000)));f.advance(101)
 await until(f.h,()=>batches(f.h)[0]?.state==='failed')
 expect(f.calls).toHaveLength(0);expect(f.h.store.tickets.list()).toHaveLength(0);expect(batches(f.h)[0]?.reason).toMatch(/budget|context/i)
})
it('does not carry the former Router duties across a task ownership transfer',async()=>{
 const f=fixture(),entry=f.h.scopes.bindings().find(e=>e.nativeId==='g1')!
 f.h.scopes.command({action:'scope.put',operationId:'other-owner',expectedRevision:0,scope:{id:'other',tenantId:'org',name:'Other',managers:[JSON.stringify(['local','alice'])],workerIds:['one'],sourceIds:['local'],backendIds:['codex'],dataEntryIds:[entry.id]}})
 f.duty();f.receive('start original work');await until(f.h,()=>f.h.store.deliveries().some(d=>d.text==='Router verified result'&&d.status==='sent'))
 const ticket=f.h.store.tickets.list()[0]!
 f.h.scopes.command({action:'task.transfer',operationId:'move',expectedRevision:1,ticketId:ticket.id,scopeId:'other'})
 const next=f.receive('continue build',{actor:'build-bot',human:false})
 expect(f.h.proactive.rules(f.h.store.triggers.get(next.triggerId))).toEqual([]);expect(f.h.routerIngress.get(next.triggerId)?.state).toBe('ignored')
})
it('invalidates a decision when any task read during evaluation changes, including multi-task discussions',async()=>{
 let release:undefined|(()=>void),hold=false
 const f=fixture(async r=>{if(r.ephemeral&&hold)await new Promise<void>(resolve=>release=resolve)})
 f.receive('start first');await until(f.h,()=>f.h.store.tickets.list().length===1&&!!f.h.store.tickets.list()[0]?.ended)
 await until(f.h,()=>f.h.store.deliveries().filter(d=>!d.channel.address.routerInbox).some(d=>d.status==='sent'))
 f.receive('start second');await until(f.h,()=>f.h.store.tickets.list().length===2&&f.h.store.tickets.list().every(t=>t.ended))
 f.enable();hold=true;const request=f.receive('ambiguous task followup');f.advance(101);await until(f.h,()=>!!release)
 const c=f.context(request);expect(c.route.taskId).toBeUndefined()
 f.h.scopes.noteInput(f.h.store.tickets.list()[1]!.id,c);release!()
 await until(f.h,()=>batches(f.h)[0]?.state==='failed');expect(batches(f.h)[0]?.reason).toMatch(/input changed/i)
 expect(f.h.store.deliveries().some(d=>d.text==='请选择要继续的任务。')).toBe(false)
})
it('preserves arbitrary existing global rule IDs instead of reserving a new prefix',async()=>{
 const f=fixture();f.h.config.rules=[{id:'duty:legacy',instruction:'Investigate build failures'}];f.enable()
 f.receive('start build check',{actor:'build-bot',human:false});f.advance(101)
 await until(f.h,()=>f.h.store.tickets.list().some(t=>t.ended));expect(f.h.store.tickets.list()).toHaveLength(1)
})

it('splits more than twenty inferred inputs without losing candidates or starting assessor threads',async()=>{
 const f=fixture();f.enable();f.duty()
 for(let i=0;i<23;i++)f.receive('build failure '+i,{actor:'build-bot',human:false})
 expect(batches(f.h).map(b=>b.triggerIds.length)).toEqual([20,3])
 f.advance(101);await until(f.h,()=>batches(f.h).every(b=>b.state==='decided'))
 expect(f.h.store.list<any>('router-admission').filter(a=>a.state==='accepted')).toHaveLength(23)
 const turns=f.calls.filter(r=>JSON.parse(r.input).kind==='proactive_candidates')
 expect(turns).toHaveLength(2);expect(f.calls.some(r=>r.ephemeral)).toBe(false)
 expect(turns[1]?.threadId).toBe('native-1')
 expect(f.h.store.list<any>('router-candidate').every(b=>b.phase==='complete')).toBe(true)
})

it('withdraws a batched inferred task if an earlier admitted message is revoked',async()=>{
 const f=fixture();f.enable();f.duty()
 const first=f.receive('start build',{actor:'build-bot',human:false});f.receive('also verify build',{actor:'build-bot',human:false})
 f.advance(101);await until(f.h,()=>f.h.store.tickets.list().length===1)
 f.h.store.put('source-invalid-trigger',first.triggerId,{reason:'recalled'})
 await until(f.h,()=>f.h.store.db.prepare("SELECT id FROM jobs WHERE kind='start' AND state='blocked'").all().length===1)
 expect(f.calls.some(r=>r.role==='worker')).toBe(false)
 expect(f.h.store.deliveries().some(d=>d.status==='sent'&&!d.channel.address.routerInbox)).toBe(false)
})

it('invalidates candidate context after a historical evidence source is deleted',async()=>{
 const f=fixture();f.duty()
 const earlier=f.receive('ignore this old build note',{actor:'build-bot',human:false})
 await until(f.h,()=>f.h.routerIngress.get(earlier.triggerId)?.state==='ignored')
 f.receive('start current build',{actor:'build-bot',human:false})
 await until(f.h,()=>f.h.store.tickets.list().length===1)
 const task=f.h.store.tickets.list()[0]!,manifest=f.h.store.get<any>('task-context',task.id).manifest
 const e=f.h.memory.ingest(f.context(earlier))
 expect(manifest.inputEvidence).toContainEqual({id:e.id,version:e.version})
 const manager=f.receive('delete the old evidence')
 f.h.memory.command(f.context(manager),{action:'source.delete',id:e.id,operationId:'delete-old-context',expectedRevision:e.version})
 expect(()=>f.h.memory.validate(manifest)).toThrow()
 await until(f.h,()=>f.h.store.db.prepare("SELECT id FROM jobs WHERE kind='start' AND state='blocked'").all().length===1)
 expect(f.calls.some(r=>r.role==='worker')).toBe(false)
})

it('does not relay withdrawn scoped follow-ups or expose them to a Router',async()=>{
 const f=fixture();f.receive('start existing work')
 await until(f.h,()=>f.h.store.deliveries().some(d=>d.status==='sent'&&!d.channel.address.routerInbox))
 const before=f.calls.length,task=f.h.store.tickets.list()[0]!
 const t=f.h.sources.get('local')!.trigger({id:'recalled-followup',thread:'g1-topic',scope:'g1',text:'secret recalled text',addressed:false},'alice',true)
 f.h.store.put('source-invalid-trigger',t.id,{reason:'recalled'})
 f.h.ingest(t);for(let n=0;n<4;n++)await f.h.tick()
 expect(f.calls).toHaveLength(before)
 expect(f.h.store.list('router-followup')).toHaveLength(0)
 expect(f.h.store.tickets.get(task.id)?.ended).toBeTruthy()
})

it('withdraws a pending clarification when its source memory changes',async()=>{
 const f=fixture(),seed=f.receive('Record the budget'),c=f.context(seed),e=f.h.memory.ingest(c)
 f.h.store.jobState('router:'+seed.triggerId,'done')
 const fact=f.h.memory.command(c,{action:'remember',operationId:'clarify-fact',expectedRevision:0,subject:'budget',content:'Budget 73',sourceIds:[e.id],candidate:false},true) as any
 f.h.config.sources[0]!.capabilities.replies=false;f.enable();f.receive('ambiguous budget');f.advance(101)
 await until(f.h,()=>batches(f.h).some(b=>b.decision?.action==='clarify'))
 const message=f.h.store.deliveries().find(d=>d.id.startsWith('router-clarify:'))!
 expect(message.status).toBe('pending')
 f.h.memory.command(c,{action:'forget',operationId:'forget-clarify-fact',expectedRevision:fact.revision,id:fact.id},true)
 f.h.config.sources[0]!.capabilities.replies=true;await f.h.flush()
 expect(f.h.store.deliveries().find(d=>d.id===message.id)?.status).toBe('dropped')
})

it('does not send a restored clarification without its decision context',async()=>{
 const f=fixture(),event=f.receive('Request clarification'),trigger=f.h.store.triggers.get(event.triggerId)!
 f.h.store.outbox.send({id:'router-clarify:legacy',kind:'reply',text:'Which task?',channel:trigger.channel!})
 f.h.store.put('router-reply-owner','router-clarify:legacy',{discussion:'local:g1-topic',triggerId:trigger.id,inputs:[trigger.id]})
 await f.h.flush()
 expect(f.h.store.deliveries().find(d=>d.id==='router-clarify:legacy')?.status).toBe('dropped')
})

const quiet={timezone:'UTC',start:'23:00',end:'01:00'}
async function quietRun(){
 const f=fixture(),anchor=f.receive('Authorize the scheduled inspection');await until(f.h,()=>f.calls.length===1)
 f.enable({quietHours:quiet});f.plan(anchor.triggerId);f.advance(1001)
 await until(f.h,()=>f.h.store.deliveries().some(d=>d.text==='Router verified result'&&d.status==='pending'))
 await f.h.flush()
 const message=f.h.store.deliveries().find(d=>d.text==='Router verified result')!,run=runs(f.h)[0]!
 return {f,anchor,message,run}
}
it('runs scheduled work normally but durably defers its notification across restart without replacing the outbox identity',async()=>{
 const {f,message}=await quietRun()
 expect(f.calls.some(r=>r.role==='worker')).toBe(true)
 expect(f.h.store.deliveries().filter(d=>d.channel.address.routerInbox).every(d=>d.status==='sent')).toBe(true)
 expect(f.h.store.deliveries().find(d=>d.id===message.id)).toMatchObject({status:'pending',attempts:0,nextAt:Date.parse('2026-11-07T01:00:00Z')})
 await f.h.close();hosts.splice(hosts.indexOf(f.h),1)
 const h=new Runtime(f.config,{model:f.model,clock:f.now});hosts.push(h)
 await h.flush();expect(h.store.outbox.status(message.id)).toBe('pending')
 f.advance(3600000);await h.flush();expect(h.store.outbox.status(message.id)).toBe('sent')
 await h.flush();expect(h.store.deliveries().filter(d=>d.id===message.id)).toHaveLength(1)
})
it('reevaluates changed windows immediately, preserving failed-delivery backoff and old clients settings',async()=>{
 const {f,message}=await quietRun()
 f.enable();expect(f.h.proactive.controls('team').quietHours).toEqual(quiet)
 f.enable({quietHours:{timezone:'UTC',start:'02:00',end:'03:00'}});await f.h.flush();expect(f.h.store.outbox.status(message.id)).toBe('sent')
 const {f:g,message:second}=await quietRun()
 g.h.store.deliveryFailed(second.id,2,'fixture transient')
 const retry=g.h.store.deliveries().find(d=>d.id===second.id)!.nextAt
 await g.h.flush();g.enable({quietHours:null});await g.h.flush()
 expect(g.h.store.deliveries().find(d=>d.id===second.id)).toMatchObject({status:'pending',attempts:2,nextAt:retry})
})
it.each(['cancel','revoke'])('withdraws deferred output on %s even while its nextAt remains in the future',async action=>{
 const {f,message,run,anchor}=await quietRun()
 // Completed work still has a separately cancellable notification.
 f.h.store.put('router-schedule-run',run.id,{...f.h.store.get<ScheduledRun>('router-schedule-run',run.id)!,state:'completed'})
 expect(f.h.proactive.snapshot('team').runs[0]!.pendingNotifications).toBe(true)
 if(action==='cancel')f.command('run.cancel',{id:run.id},run.revision)
 else {const b=f.h.scopes.binding(run.spec.entryId);f.h.store.put('entry-binding',b.id,{...b,revision:b.revision+1})}
 await f.h.flush();expect(f.h.store.outbox.status(message.id)).toBe('dropped')
 f.enable({quietHours:null});await f.h.flush();expect(f.h.store.outbox.status(message.id)).toBe('dropped')
})
it('does not change pause semantics or replay uncertain external deliveries',async()=>{
 const {f,message}=await quietRun(),plan=f.h.proactive.snapshot('team').schedules[0]!
 f.command('schedule.pause',{id:plan.id},plan.revision);f.enable({quietHours:null});await f.h.flush();expect(f.h.store.outbox.status(message.id)).toBe('sent')
 const {f:g,message:second}=await quietRun();g.h.store.deliveryFailed(second.id,1,'ambiguous',true);g.enable({quietHours:null});await g.h.flush()
 expect(g.h.store.deliveries().find(d=>d.id===second.id)?.status).toBe('uncertain')
})
it('never delays direct human or mixed-input replies, and malformed retained policy is conservatively deferred',async()=>{
 const {f,message,anchor}=await quietRun(),scheduledOwner=f.h.store.get<any>('router-reply-owner',message.id)
 const human=f.h.store.triggers.get(anchor.triggerId)!
 for(const [id,inputs] of [['human-only',[human.id]],['mixed',[...scheduledOwner.inputs,human.id]]] as const){
  f.h.store.outbox.send({id,kind:'reply',text:'Direct answer',channel:human.channel!})
  f.h.store.put('router-reply-owner',id,{...scheduledOwner,discussion:'local:g1-topic',triggerId:human.id,inputs:[...inputs]})
 }
 await f.h.flush();expect(f.h.store.outbox.status('human-only')).toBe('sent');expect(f.h.store.outbox.status('mixed')).toBe('sent')
 f.h.store.put('router-proactive-settings','team',{...f.h.proactive.controls('team'),quietHours:{timezone:'invalid',start:'no',end:'no'}})
 await f.h.flush();expect(f.h.store.outbox.status(message.id)).toBe('pending')
})
it('does not deliver a deferred notification after its retained owner is removed',async()=>{
 const {f,message}=await quietRun();f.h.store.db.prepare("DELETE FROM records WHERE kind='router-reply-owner' AND id=?").run(message.id)
 f.enable({quietHours:null});await f.h.flush();expect(f.h.store.outbox.status(message.id)).toBe('dropped')
})
it('rejects a quiet-hours update if the operator logs out while the body is streaming',async()=>{
 const f=fixture();f.config.port=0;const api=await serve(f.h)
 try{
  clearInterval((f.h as unknown as {timer:ReturnType<typeof setInterval>}).timer)
  const post=(path:string,body:unknown,cookie?:string)=>new Promise<{status:number;cookie?:string}>((resolve,reject)=>{
   const req=httpRequest(api.url+path,{method:'POST',agent:false,headers:{origin:api.url,'content-type':'application/json',...(cookie?{cookie}:{})}},res=>{res.resume();res.on('end',()=>resolve({status:res.statusCode!,cookie:res.headers['set-cookie']?.[0]?.split(';')[0]}))});req.on('error',reject);req.end(JSON.stringify(body))
  })
  const paired=await post('/pair',{code:new URL(api.operatorUrl).hash.slice('#pair='.length)});expect(paired.status).toBe(200)
  const cookie=paired.cookie!,text=JSON.stringify({action:'settings.put',scopeId:'team',operationId:'slow-quiet',expectedRevision:0,settings:{enabled:false,quietHours:quiet}})
  let arrived!:()=>void;const started=new Promise<void>(r=>{arrived=r});api.server.on('request',req=>{if(req.url==='/router-proactive')req.once('data',arrived)})
  let req!:ReturnType<typeof httpRequest>;const response=new Promise<number>((resolve,reject)=>{req=httpRequest(api.url+'/router-proactive',{method:'POST',agent:false,headers:{cookie,origin:api.url,'content-type':'application/json','content-length':Buffer.byteLength(text)}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode!))});req.on('error',reject)})
  req.write(text.slice(0,1));await started;expect((await post('/logout',{},cookie)).status).toBe(200);req.end(text.slice(1));expect(await response).toBe(401)
  expect(f.h.proactive.controls('team')).toMatchObject({revision:0});expect(f.h.proactive.controls('team').quietHours).toBeUndefined()
 }finally{api.server.closeAllConnections();await new Promise<void>(r=>api.server.close(()=>r()))}
})
it('avoids empty write transactions for unchanged quiet delay and ordinary retry backoff',async()=>{
 const {f,message}=await quietRun(),owner=f.h.store.get<any>('router-reply-owner',message.id)
 const atomic=vi.spyOn(f.h.store,'atomic')
 try{
  f.h.proactive.notificationDelay(f.h.store.deliveries().find(d=>d.id===message.id)!,owner)
  expect(atomic).not.toHaveBeenCalled()
  f.enable({quietHours:null});await f.h.flush()
  const pending={...message,id:'future-retry',status:'pending',nextAt:Date.now()+60000}
  f.h.store.outbox.send(pending);f.h.store.db.prepare('UPDATE outbox SET next_at=? WHERE id=?').run(pending.nextAt,pending.id)
  atomic.mockClear();expect(f.h.proactive.notificationDelay(pending,owner)).toEqual({nextAt:pending.nextAt,quiet:false})
  expect(atomic).not.toHaveBeenCalled()
 }finally{atomic.mockRestore()}
})
it('cancelling a scheduled dependency withdraws a mixed pending reply but not an independent human reply',async()=>{
 const {f,message,anchor,run}=await quietRun(),owner=f.h.store.get<any>('router-reply-owner',message.id),human=f.h.store.triggers.get(anchor.triggerId)!
 for(const [id,inputs] of [['cancel-mixed',[...owner.inputs,human.id]],['independent-human',[human.id]]] as const){
  f.h.store.outbox.send({id,kind:'reply',text:'Reply',channel:human.channel!})
  f.h.store.put('router-reply-owner',id,{...owner,triggerId:human.id,inputs:[...inputs],...(id==='independent-human'?{workerEvents:[]}: {})})
 }
 f.command('run.cancel',{id:run.id},run.revision);await f.h.flush()
 expect(f.h.store.outbox.status('cancel-mixed')).toBe('dropped');expect(f.h.store.outbox.status('independent-human')).toBe('sent')
})

it('records one coalesced occurrence for ten due times and preserves queue/start clocks across restart',async()=>{
 const f=fixture(),anchor=f.receive('Authorize a ten-period recovery');await until(f.h,()=>f.calls.length===1)
 const p=f.plan(anchor.triggerId,{timing:{kind:'interval',intervalSeconds:60,startAt:new Date(f.now()+1000).toISOString()}}),first=Date.parse(p.timing.startAt)
 f.advance(541001)
 expect(f.h.proactive.snapshot('team').schedules[0]!.lifecycle.state).toBe('due')
 f.h.proactive.tick();const recorded=runs(f.h)[0]!
 expect(recorded).toMatchObject({firstDueAt:first,scheduledAt:first+540000,queuedAt:f.now(),triggerKind:'scheduled',state:'queued'})
 expect(recorded.startedAt).toBeUndefined()
 for(let n=0;n<5;n++)f.h.proactive.tick()
 expect(runs(f.h)).toHaveLength(1);expect(runs(f.h)[0]).toEqual(recorded)
 const queued=f.h.proactive.snapshot('team').runs[0]!.lifecycle
 expect(queued.trigger).toMatchObject({backlog:'coalesced',firstDueAt:first,dueAt:first+540000})
 expect(queued.execution).toMatchObject({queuedAt:f.now(),startedAt:null})
 await f.h.close();hosts.splice(hosts.indexOf(f.h),1);f.advance(500)
 const h=new Runtime(f.config,{model:f.model,clock:f.now});hosts.push(h)
 await until(h,()=>runs(h)[0]?.state==='completed')
 expect(runs(h)).toHaveLength(1);expect(runs(h)[0]).toMatchObject({id:recorded.id,queuedAt:recorded.queuedAt,startedAt:f.now(),firstDueAt:first})
 const start=runs(h)[0]!.startedAt;f.advance(50);h.proactive.beforeTurn(recorded.triggerId!);expect(runs(h)[0]!.startedAt).toBe(start)
 expect(f.calls.filter(r=>JSON.parse(r.input).schedule)).toHaveLength(1)
})
it('does not record a start when a queued plan revision is paused before dispatch',async()=>{
 const f=fixture(),anchor=f.receive('Authorize queued work');await until(f.h,()=>f.calls.length===1)
 const plan=f.plan(anchor.triggerId);f.advance(1001);f.h.proactive.tick()
 const run=runs(f.h)[0]!;expect(run.queuedAt).toBe(f.now())
 f.command('schedule.pause',{id:plan.id},plan.revision)
 await until(f.h,()=>runs(f.h)[0]?.state==='failed')
 expect(runs(f.h)[0]!.startedAt).toBeUndefined()
 expect(f.h.proactive.snapshot('team').schedules[0]!.lifecycle).toMatchObject({state:'paused',nextDueAt:null})
 expect(f.h.proactive.snapshot('team').runs[0]!.lifecycle.execution.startedAt).toBeNull()
})
it('marks explicit manual runs without consuming the future occurrence and skips overlap without fake queue timestamps',async()=>{
 const f=fixture(),anchor=f.receive('Authorize manual checks');await until(f.h,()=>f.calls.length===1)
 const plan=f.plan(anchor.triggerId),future=plan.nextAt
 f.command('schedule.run',{id:plan.id},plan.revision)
 expect(runs(f.h)[0]).toMatchObject({triggerKind:'manual',firstDueAt:f.now(),scheduledAt:f.now(),queuedAt:f.now()})
 expect(f.h.proactive.snapshot('team').schedules[0]!.nextAt).toBe(future)
 f.command('schedule.run',{id:plan.id},plan.revision)
 const skipped=runs(f.h).find(r=>r.state==='skipped')!
 expect(skipped).toBeDefined();expect(skipped.queuedAt).toBeUndefined();expect(skipped.startedAt).toBeUndefined()
})
it('reads external delivery uncertainty independently without mutating runs, queues or audit',async()=>{
 const {f,message,run}=await quietRun()
 f.h.store.db.prepare('UPDATE outbox SET status=? WHERE id=?').run('uncertain',message.id)
 const capture=()=>JSON.stringify({records:f.h.store.db.prepare('SELECT * FROM records ORDER BY kind,id').all(),jobs:f.h.store.db.prepare('SELECT * FROM jobs ORDER BY id').all(),outbox:f.h.store.db.prepare('SELECT * FROM outbox ORDER BY id').all(),audit:f.h.store.db.prepare('SELECT * FROM audit').all()})
 const before=capture(),view=f.h.proactive.snapshot('team').runs.find(r=>r.id===run.id)!
 expect(view.lifecycle.delivery).toEqual({state:'unknown',messages:1,recipientReadback:'not_observed'})
 expect(view.lifecycle.execution.state).not.toBe('failed');expect(capture()).toBe(before)
 // An internal Router report is not a recipient-facing confirmation.
 f.h.store.put('router-reply-owner', 'internal-only',{inputs:[run.triggerId]})
 f.h.store.outbox.send({id:'internal-only',kind:'reply',text:'private report',channel:{...message.channel,address:{...message.channel.address,routerInbox:'true'}}})
 expect(f.h.proactive.snapshot('team').runs.find(r=>r.id===run.id)!.lifecycle.delivery.messages).toBe(1)
})
import {sealFlowDocument} from '../src/flow-contract.ts'
it('dispatches a scheduled flow without a planning turn',async()=>{
 const f=fixture(),anchor=f.receive('Authorize scheduled calculation');await until(f.h,()=>f.calls.length===1)
 const doc=sealFlowDocument({format:'roppo-workflow',apiVersion:1,id:'clock',version:'1.0.0',name:'Clock',description:'',
  requirements:{modelSlots:{},toolSlots:{},connectorSlots:{}},inputs:{type:'object'},outputs:{type:'integer'},
  execution:{limits:{maxWallMs:1000,maxTotalIterations:1,maxToolCalls:0},root:{type:'code',id:'calc',usesTools:[],inputBindings:{},source:'return 42',outputSchema:{type:'integer'}}},
  fixtures:{samples:[]}},true)
 await f.h.flows.saveFlow(doc)
 f.h.store.put('flow-binding',doc.id,{scopeId:'team',state:'active',digest:doc.executionDigest,toolBindings:{},modelBindings:{}})
 f.plan(anchor.triggerId,{target:{kind:'flow',flowId:doc.id,inputBindings:{}}})
 f.advance(1001)
 await until(f.h,()=>f.h.flows.runsFor(doc.id).some(r=>r.state==='passed'))
 expect(f.h.flows.runsFor(doc.id).map(r=>r.output)).toEqual([42])
 expect(f.calls).toHaveLength(1)
})
