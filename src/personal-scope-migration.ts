import {DatabaseSync} from 'node:sqlite'
import {join,resolve} from 'node:path'
import {configSchema,type Config} from './config.ts'
import {registeredPersonalOwner} from './personal-account.ts'
import {applyScopeMigration,previewScopeMigration,rollbackScopeMigration,scopeMigrationFingerprint} from './scope-migration.ts'
import {stableDigest} from './sources.ts'
import {configuredWorkerBackends} from './worker-catalog.ts'
import {workerProfiles} from './worker-pool.ts'

/** Accept only the private, one-actor local Chat layout. Other installations use explicit scope plans. */
function personalPlan(installed:Config){
 const db=new DatabaseSync(join(installed.stateDir,'state.sqlite'),{readOnly:true})
 try{
  db.exec('BEGIN')
  const records=(kind:string)=>new Map(db.prepare('SELECT id,body FROM records WHERE kind=? ORDER BY id').all(kind).map(r=>[String(r.id),JSON.parse(String(r.body))]))
  const settings=records('settings'),saved=settings.get('current')
  const config=saved?configSchema.parse(saved.config):installed
  if(resolve(installed.stateDir)!==resolve(config.stateDir))throw Error('Stored settings point to another state directory. Review the configuration before migrating.')
  const owner=registeredPersonalOwner(installed.stateDir),source=config.sources[0]
  if(config.sources.length!==1||!source||source.kind!=='local'||source.allowedActors.length!==1)
   throw Error('Personal migration requires one local source with one allowed actor. Use an explicit scope-migration plan for other sources.')
  const actor=source.allowedActors[0]!,scopeId='@chat:'+stableDigest(owner),scopeActor=JSON.stringify([source.id,actor])
  const conversations=records('chat-conversation'),runs=records('chat-run'),triggers=records('trigger')
  const tickets=records('ticket'),assignments=records('worker-assignment'),delegations=records('router-delegation'),commands=records('worker-command')
  const nativeIds=new Set<string>()
  function unverified(kind:string,id:string):never{
   throw Error('Cannot confirm registered Chat ownership for '+kind+' '+id+'. Review this record and use an explicit scope-migration plan.')
  }
  function validActor(a:any){return a?.source===source!.id&&a.id===actor}
  for(const [id,c] of conversations){
   const nativeId=c.nativeId??'chat:'+id
   if(id!==c.id||c.owner!==owner||c.sourceId!==source.id||c.actor!==actor||c.discussion!==source.id+':chat:'+id||
    typeof nativeId!=='string'||!nativeId.startsWith('chat:')||!conversations.has(nativeId.slice(5)))unverified('chat-conversation',id)
   nativeIds.add(nativeId)
  }
  const messages=records('chat-message'),planningRuns=new Set<string>()
  const proof=new Map<string,string>()
  for(const [id,run] of runs){
   const c=conversations.get(run.conversationId),t=triggers.get(id),thread='chat:'+run.conversationId
   // Tool-free planning turns have no admitted source trigger or authority for later work.
   if(run.planningId&&!t){
    const start=runs.get(run.planningId),message=messages.get('user:'+id)
    if(!c||run.id!==id||run.triggerId!==id||!start?.startPlan||start.id!==run.planningId||start.conversationId!==c.id||
     !message?.planningOnly||message.role!=='user'||message.runId!==id||message.conversationId!==c.id)unverified('chat-run',id)
    planningRuns.add(id)
    continue
   }
   if(!c||!t||run.id!==id||run.triggerId!==id||t.id!==id||!t.human||!validActor(t.actor)||t.meta?.delegatedBy||
    t.source!==source.id||t.meta?.scope!==(c.nativeId??thread)||(t.meta.chat!==undefined&&t.meta.chat!==t.meta.scope)||t.threads?.length!==1||t.threads[0].source!==source.id||
    t.threads[0].id!==thread||t.channel?.source!==source.id||t.channel.thread!==thread||t.channel.address?.thread!==thread)unverified('chat-run',id)
   proof.set(id,c.discussion)
  }
  for(const [id,plan] of records('chat-planning')){
   if(!conversations.has(id)||plan.conversationId!==id||!Array.isArray(plan.turns)||!plan.turns.length||
    plan.turns.some((turn:string)=>!planningRuns.has(turn)||runs.get(turn).conversationId!==id||runs.get(turn).planningId!==plan.id)||
    (plan.messageId&&messages.get(plan.messageId)?.conversationId!==id)||
    (plan.executionId&&runs.get(plan.executionId)?.conversationId!==id))unverified('chat-planning',id)
  }
  for(const [id,reactions] of records('chat-pending-reactions')){
   if(!conversations.has(id)||reactions.conversationId!==id||reactions.id!==id||
    !Array.isArray(reactions.changes)||reactions.changes.some((change:any)=>messages.get(change.messageId)?.conversationId!==id))unverified('chat-pending-reactions',id)
  }
  for(const [id,d] of delegations){
   const t=triggers.get(id),discussion=proof.get(d.parentTrigger),parent=triggers.get(d.parentTrigger)
   if(!discussion||d.discussion!==discussion||t?.id!==id||t.source!==source.id||!validActor(t.actor)||!t.human||
    t.meta?.delegatedBy!=='router'||t.meta.parentTrigger!==d.parentTrigger||t.meta.scope!==parent.meta.scope||
    t.channel?.source!==source.id||t.channel.thread!==id||t.channel.address?.routerInbox!==discussion)unverified('router-delegation',id)
   proof.set(id,discussion)
  }
  for(const [id,t] of triggers){
   if(proof.has(id))continue
   const parent=t.meta?.parentTrigger,discussion=proof.get(parent),receipt=id.startsWith('router-followup:')?commands.get(id.slice('router-followup:'.length)):undefined
   const ticket=tickets.get(receipt?.result?.ticketId),origin=ticket?.origin?.triggerId
   if(!discussion||receipt?.status!=='completed'||receipt.result.status!=='queued'||!ticket||!delegations.has(origin)||proof.get(origin)!==discussion||
    !ticket.inputs?.some((input:any)=>input.kind==='trigger'&&input.triggerId===id&&!input.context)||
    t.id!==id||t.source!==source.id||!validActor(t.actor)||!t.human||t.meta.delegatedBy!=='router'||t.meta.scope!==triggers.get(parent)?.meta.scope||
    t.channel?.source!==source.id||t.channel.thread!==origin||t.channel.address?.routerInbox!==discussion)unverified('trigger',id)
   proof.set(id,discussion)
  }
  for(const [id,ticket] of tickets){
   const a=assignments.get(id),origin=ticket.origin?.triggerId,discussion=proof.get(origin)
   if(!discussion||!delegations.has(origin)||ticket.id!==id||!validActor(ticket.mandate?.actor)||a?.ticketId!==id||
    a.discussion!==discussion||a.source!==source.id||a.actor!==actor||proof.get(a.parentTrigger)!==discussion||
    !Array.isArray(ticket.origin.triggerIds)||ticket.origin.triggerIds.some((tid:string)=>proof.get(tid)!==discussion)||
    !Array.isArray(ticket.channels)||ticket.channels.length!==1||ticket.channels[0].source!==source.id||
    ticket.channels[0].thread!==origin||ticket.channels[0].address?.routerInbox!==discussion)unverified('ticket',id)
  }
  for(const id of assignments.keys())if(!tickets.has(id))unverified('worker-assignment',id)
  const spec={operationId:'personal-chat-'+stableDigest(owner),commands:[
   {action:'scope.put',operationId:'chat-scope:'+stableDigest(owner),expectedRevision:0,
    scope:{id:scopeId,tenantId:scopeId,name:'Chat',managers:[scopeActor],sourceIds:[source.id],workerIds:workerProfiles(config).map(w=>w.id),backendIds:Object.keys(configuredWorkerBackends(config))}},
   ...[...nativeIds].sort().map(nativeId=>({action:'entry.bind',operationId:'chat-entry:'+stableDigest([owner,source.id,nativeId]),
    expectedRevision:0,scopeId,sourceId:source.id,accountNamespace:'local',nativeId,privateActor:scopeActor,history:'group'}))
  ]}
  // Old Worker receipts predate the private scope's ownership epoch. Preserve them as history.
  const read=records('router-read')
  const reviewsToRecheck=[...records('chat-result-review')].flatMap(([id,r])=>
   !r.decision&&!read.has(id)&&tickets.has(r.ticketId)&&!tickets.get(r.ticketId).ended?[{id,ticketId:r.ticketId}]:[])
  return {config,spec,fingerprint:scopeMigrationFingerprint(db,config),completed:records('scope-migration').get('current'),reviewsToRecheck}
 }finally{db.close()}
}

export function previewPersonalScopeMigration(installed:Config){
 const {config,spec,fingerprint,reviewsToRecheck}=personalPlan(installed),plan=previewScopeMigration(config,spec)
 if(plan.fingerprint!==fingerprint)throw Error('State changed during ownership verification. Stop the host and run personal-preview again.')
 const blockers=plan.items.filter(i=>i.status==='held'||i.status==='conflict').map(({kind,id,reason})=>({kind,id,reason}))
 return {operationId:spec.operationId,fingerprint:plan.fingerprint,counts:plan.counts,canApply:!blockers.length,blockers,reviewsToRecheck}
}

export async function applyPersonalScopeMigration(installed:Config,expected:string){
 const {config,spec,completed,fingerprint}=personalPlan(installed)
 if(completed){
  if(completed.operationId!==spec.operationId||completed.planFingerprint!==expected)throw Error('Existing migration does not match this reviewed preview')
 }else{
  const plan=previewScopeMigration(config,spec)
  if(fingerprint!==expected||plan.fingerprint!==expected)throw Error('Migration preview expired. Stop the host and run personal-preview again.')
  if(plan.items.some(i=>i.status==='held'||i.status==='conflict'))throw Error('Personal migration has unresolved records. Review personal-preview blockers before applying.')
 }
 return applyScopeMigration(config,spec,expected)
}

export async function rollbackPersonalScopeMigration(installed:Config,operationId:string){
 const {config,spec}=personalPlan(installed)
 if(spec.operationId!==operationId)throw Error('Migration operation does not match the registered account')
 return rollbackScopeMigration(config,operationId)
}
