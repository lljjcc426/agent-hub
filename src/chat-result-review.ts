import type {ChatRun,ChatConversation,ChatMessage} from './chat.ts'
import type {ExecutionCall} from './execution-activity.ts'
import type {Runtime} from './runtime.ts'
import type {WorkerEventReceipt} from './async-worker-inbox.ts'
import type {Ticket,WorkerReport} from './vendor/dsh-core/index.ts'
import {stableDigest} from './sources.ts'
import {allowNewTaskInputs} from './task-context.ts'
import type {ContextManifest} from './router-memory.ts'

export interface ChatResultReview {
 id:string;ticketId:string;assignmentId:string;attemptId?:string;triggerId:string;inputDigest:string;summary:string;reportedState:WorkerReport['state'];question?:string;askedBy?:string;decision?:Decision;nextStep?:string;reviewedAnswer?:string;
}
type Decision='answer'|'continue'|'ask_user'|'retain_blocked'
function alreadyRequested(host:Runtime,r:ChatResultReview,nextStep:string){
 return host.store.db.prepare(`SELECT 1 FROM records WHERE kind='chat-result-review'
  AND json_extract(body,'$.ticketId')=? AND json_extract(body,'$.assignmentId')=?
  AND json_extract(body,'$.triggerId')=? AND json_extract(body,'$.decision')='continue'
  AND json_extract(body,'$.summary')=? AND json_extract(body,'$.nextStep')=? LIMIT 1`).get(r.ticketId,r.assignmentId,r.triggerId,r.summary,nextStep)
}

export function priorWorkerChecks(host:Runtime,ticketId:string,assignmentId:string,triggerId:string){
 const rows=host.store.db.prepare(`SELECT body FROM records WHERE kind='chat-result-review'
  AND json_extract(body,'$.ticketId')=? AND json_extract(body,'$.assignmentId')=? AND json_extract(body,'$.triggerId')=?
  AND json_extract(body,'$.decision')='continue' ORDER BY rowid DESC LIMIT 3`).all(ticketId,assignmentId,triggerId)
 return rows.flatMap(row=>{
  const r=JSON.parse(String(row.body)) as ChatResultReview
  return r.nextStep&&!host.memory.cleanup.blocked('chat-result-review',r.id,r)?[r.nextStep]:[]
 })
}

export const reviewSchema={type:'object',properties:{
 reply:{type:'string'},decision:{type:'string',enum:['answer','continue','ask_user']},
 nextStep:{type:'string',description:'For continue, the specific in-scope next check for the same Worker. Otherwise empty.'},
},required:['reply','decision','nextStep'],additionalProperties:false}

function canReview(host:Runtime,ticketId:string,assignmentId:string){
 return !host.goals.forTask(ticketId)&&!host.permissions.hasUnconfirmedEffect(ticketId)&&
  !host.permissions.forWorker(ticketId).length&&!host.approvals.waiting(ticketId)&&!host.workflows.unsettled(ticketId)&&
  !host.browser.waiting(ticketId,assignmentId)&&!host.webhooks.continuations.pending(ticketId,assignmentId)&&
  host.webhooks.continuations.readyAllowed(ticketId)&&!host.work.active(ticketId,assignmentId).length
}

export function proposeChatResult(host:Runtime,event:WorkerEventReceipt,report:WorkerReport,text:string){
 const id='chat-result-review:'+event.id,ticket=host.store.tickets.get(event.ticketId)!
 const assignment=host.store.get<{reviewResult?:true;parentTrigger?:string;discussion:string}>('worker-assignment',ticket.id)
 const channel=host.store.triggers.get(ticket.origin.triggerId)?.channel
 if(ticket.ended||ticket.attention||!assignment?.reviewResult||!assignment.parentTrigger||!channel||channel.address.routerInbox!==assignment.discussion||
    !host.chat.binding(assignment.parentTrigger)||!canReview(host,ticket.id,event.assignmentId))return
 // A Worker may propose a human step after a Router-requested check. Review alternate evidence first.
 // Original human decisions and explicitly versioned approvals keep their own delivery and answer contract.
 if(report.question&&!priorWorkerChecks(host,ticket.id,event.assignmentId,assignment.parentTrigger).length)return
 const review:ChatResultReview={id,ticketId:ticket.id,assignmentId:event.assignmentId,attemptId:event.attemptId,triggerId:assignment.parentTrigger,
  inputDigest:stableDigest(ticket.inputs.map(i=>i.id)),summary:report.summary,reportedState:report.state,...(report.question?{question:report.question,askedBy:report.askedBy}:{})}
 host.store.requireChatResultReviewSchema()
 host.engine.report(ticket.id,{state:'waiting',summary:report.summary,question:null})
 host.store.put('chat-result-review',id,review)
 host.store.outbox.send({id,channel,ticketId:ticket.id,kind:'reply',text})
 return id
}

export function chatReviewStatus(host:Runtime,ticket:Ticket){
 const current=host.store.get<{assignmentId:string;attemptId:string}>('async-worker-current',ticket.id)
 if(!current||current.assignmentId!==ticket.assignments.at(-1)?.id)return
 const terminal=host.store.get<{eventId:string}>('async-worker-terminal',current.attemptId)
 if(!terminal)return
 const id='chat-result-review:'+terminal.eventId,review=host.store.get<ChatResultReview>('chat-result-review',id)
 if(!review||review.ticketId!==ticket.id||review.assignmentId!==current.assignmentId)return
 const read=host.store.get<{reason?:string}>('router-read',id)
 if(review.decision==='continue'?ticket.undelivered.length>0:!review.decision&&!read)return {reviewing:true}
 if(review.decision||read?.reason!=='worker_result_superseded'||ticket.ended||ticket.attention||
    ticket.undelivered.length||ticket.assignments.at(-1)?.report?.state!=='waiting'||
    review.attemptId!==current.attemptId||review.inputDigest!==stableDigest(ticket.inputs.map(i=>i.id)))return
 const event=host.store.get<WorkerEventReceipt>('async-worker-event',terminal.eventId)
 // A previously unscoped receipt cannot authorize an answer in the new scope.
 if(event?.basis.ownerEpoch===null&&event.disposition==='applied'&&event.attemptId===current.attemptId&&
    host.scopes.ownership(ticket.id)&&host.store.get<{phase:string}>('run',ticket.id)?.phase==='idle'&&
    !host.memory.cleanup.blocked('chat-result-review',id,review)&&canReview(host,ticket.id,review.assignmentId))
  return {reviewing:false,expiredReview:id}
}

export function currentReview(host:Runtime,r:ChatResultReview){
 const t=host.store.tickets.get(r.ticketId),assignment=t?.assignments.at(-1)
 const stored=host.store.get<ChatResultReview>('chat-result-review',r.id)
 return !!stored&&!stored.decision&&!host.store.get('router-read',r.id)&&!!t&&!t.ended&&!t.attention&&!t.undelivered.length&&assignment?.id===r.assignmentId&&assignment.report?.state==='waiting'&&
  stableDigest(t.inputs.map(i=>i.id))===r.inputDigest&&canReview(host,t.id,r.assignmentId)&&!host.memory.cleanup.blocked('chat-result-review',r.id,r)
}

/** Only attach commands submitted by this report's activation under the same inputs. */
export function latestReviewCommand(host:Runtime,review:ChatResultReview,manifest?:ContextManifest){
 if(!review.attemptId||!currentReview(host,review))return
 const row=host.store.db.prepare(`SELECT id FROM records WHERE kind='work' AND json_extract(body,'$.ticketId')=?
   AND json_extract(body,'$.assignmentId')=? AND json_extract(body,'$.kind')='shell' AND json_extract(body,'$.agentId') IS NULL
   AND json_extract(body,'$.reviewBasis.attemptId')=? AND json_extract(body,'$.reviewBasis.inputDigest')=?
   AND json_type(body,'$.exitCode')='integer' ORDER BY json_extract(body,'$.endedAt') DESC,rowid DESC LIMIT 1`)
  .get(review.ticketId,review.assignmentId,review.attemptId,review.inputDigest)
 if(!row)return
 // An optional preview cannot prevent review of the Worker report. Roll back any
 // partially imported receipt dependencies if its authority or output is unavailable.
 const bound=manifest&&structuredClone(manifest)
 try{
  const preview=host.store.atomic(()=>host.resources.reviewCommand(review.triggerId,String(row.id),bound))
  if(preview&&manifest&&bound)Object.assign(manifest,bound)
  return preview
 }catch{return}
}

/** A fresh read needs its own current grant. Never carry forward a reply from an expired context. */
export function freshReviewScope(host:Runtime,r:ChatResultReview,discussion:string){
 try{
  const {store}=host,run=store.get<ChatRun>('chat-run',r.triggerId)
  const chat=run&&store.get<ChatConversation>('chat-conversation',run.conversationId)
  const trigger=store.triggers.get(r.triggerId),message=store.get<ChatMessage>('chat-message','user:'+r.triggerId)
  const owner=host.taskAuthority(r.ticketId),proof=host.workerMessageEvent(r.id,r.ticketId)
  if(!run||run.cancelRequested||run.cancelled||store.get('router-cancelled',r.triggerId)||!chat||chat.archived||
    !host.chat.currentPermissionEpoch(chat.owner,run.permissionEpoch)||!trigger?.human||!trigger.addressed||
    !message||message.role!=='user'||message.conversationId!==chat.id||message.runId!==run.id||trigger.text!==message.text||
    host.memory.cleanup.blocked('chat-message',message.id,message)||owner?.mode!=='host'||!owner.reviewResult||
    owner.parentTrigger!==r.triggerId||owner.discussion!==discussion||owner.actor!==trigger.actor.id||owner.source!==trigger.source||chat.discussion!==discussion||
    !proof||proof.attemptId!==r.attemptId||!currentReview(host,r)||host.routerIngress.authority(r.triggerId,discussion).strength!=='explicit')return
  const scoped=host.scopes.contextForTask(trigger,discussion,r.ticketId)
  if(scoped&&host.chat.personalManagement({discussion,trigger,scoped})){
   host.scopes.checkTask(r.ticketId,scoped)
   host.scopes.checkTaskEntry(host.scopes.ownership(r.ticketId)!,scoped.route.entryId,'result')
   return scoped
  }
 }catch{return}
}

/** Qualifies a new review only. This adjusted dependency list is never saved or used to publish old output. */
export function reviewFactsReplaced(host:Runtime,r:ChatResultReview,discussion:string,manifest:ContextManifest){
 const c=freshReviewScope(host,r,discussion)
 if(!c||manifest.triggerId!==r.triggerId||manifest.scopeId!==c.route.scopeId||manifest.entryId!==c.route.entryId||
   manifest.actor!==c.actor||manifest.tenantId!==c.route.tenantId||manifest.routerId!==c.route.routerId||
   !manifest.taskOwners.some(ref=>ref.id===r.ticketId)||!manifest.facts.length)return false
 try{
  const selected=host.agentMemory.selectedPreferences(c).items
  let changed=false
  const facts=manifest.facts.map(ref=>{
   if(selected.some(f=>f.id===ref.id&&f.revision===ref.revision))return ref
   const old=host.memory.fact(ref.id)
   if(!old||old.state!=='superseded'||old.revision!==ref.revision+1||old.owner!==c.actor||old.entryId!==manifest.entryId||
     old.scopeId!==manifest.scopeId||old.generation!==manifest.generation||old.visibility!=='private'||old.dependencies?.length)return ref
   const replacements=selected.filter(f=>f.proposalAction==='replace'&&f.owner===old.owner&&f.entryId===old.entryId&&
     f.scopeId===old.scopeId&&f.visibility===old.visibility&&f.generation===old.generation&&f.replaces?.some(x=>x.id===ref.id&&x.revision===ref.revision))
   if(replacements.length!==1)return ref
   const source=host.memory.capture(c,old.sources.map(s=>s.id))
   if(!old.sources.length||stableDigest(source.sourceVersions)!==stableDigest(old.sources))return ref
   changed=true
   return {id:replacements[0]!.id,revision:replacements[0]!.revision}
  })
  if(!changed)return false
  host.memory.validate({...manifest,facts})
  return true
 }catch{return false}
}

function recoverReplacedReview(host:Runtime,review:ChatResultReview,discussion:string,errorAt:number){
 const {store}=host,retryId='router:review-retry:'+review.id
 if(store.db.prepare('SELECT 1 FROM jobs WHERE id=?').get(retryId))return
 const c=freshReviewScope(host,review,discussion)
 if(!c)return
 const session=store.get<{threadId?:string;contextId:string;triggerId:string;discussion:string;at:number}>('router-session',host.continuity.key(c))
 const proof=host.workerMessageEvent(review.id,review.ticketId)
 const event=proof&&store.get<WorkerEventReceipt>('async-worker-event',proof.eventId)
 const manifest=session&&store.get<ContextManifest>('context-manifest',session.contextId)
 if(session?.triggerId!==review.triggerId||session.discussion!==discussion||!session.threadId||!event||!manifest||
   !(manifest.at>=event.observedAt&&manifest.at<=session.at&&session.at<=errorAt))return
 // Older jobs did not bind their context ID. Multiple reports for one human turn or multiple
 // Router calls in this window make the retained native session ambiguous.
 const sibling=store.db.prepare(`SELECT 1 FROM records WHERE kind='chat-result-review' AND id<>?
   AND json_extract(body,'$.triggerId')=? LIMIT 1`).get(review.id,review.triggerId)
 if(sibling)return
 const calls=store.db.prepare(`SELECT id FROM records WHERE kind='chat-call' AND json_extract(body,'$.kind')='router'
   AND json_extract(body,'$.triggerId')=? AND json_extract(body,'$.startedAt') BETWEEN ? AND ? LIMIT 2`).all(review.triggerId,event.observedAt,errorAt)
 const native=store.get<{contextId?:string;triggerId?:string;activity?:string}>('model-session',session.threadId)
 if(calls.length!==1||!native?.activity||native.activity!==calls[0]!.id||native.contextId!==manifest.id||native.triggerId!==review.triggerId)return
 const call=store.get<ExecutionCall>('chat-call',native.activity)
 if(call?.state!=='completed'||!call.endedAt||call.endedAt>errorAt||call.startedAt<manifest.at||
   host.memory.cleanup.blocked('chat-call',call.id,call)||!reviewFactsReplaced(host,review,discussion,manifest))return
 store.enqueue(retryId,'router',{discussion,triggerId:review.triggerId,messageId:review.id,freshReview:true})
}

/** Recover only the two known failed read-only jobs from earlier releases. */
export function recoverInterruptedChatReviews(host:Runtime){
 const rows=host.store.db.prepare(`SELECT j.id,j.error,j.payload,r.body FROM jobs j JOIN records r
  ON r.kind='chat-result-review' AND r.id=json_extract(j.payload,'$.messageId')
  WHERE j.kind='router' AND j.state='failed' AND (j.error LIKE 'Error: Codex turn interrupted:%' OR j.error='Error: Memory audience changed' AND j.id='router:result:' || r.id)
  AND j.id IN ('router:result:' || r.id,'router:review-retry:' || r.id)
  AND json_extract(j.payload,'$.triggerId')=json_extract(r.body,'$.triggerId')`).all()
 for(const row of rows){
  const review=JSON.parse(String(row.body)) as ChatResultReview
  const run=host.store.get<{cancelled?:boolean;cancelRequested?:boolean}>('chat-run',review.triggerId)
  if(!run||run.cancelled||run.cancelRequested||host.store.get('router-cancelled',review.triggerId)||
    host.store.get('router-result',String(row.id))||!currentReview(host,review))continue
  if(row.error==='Error: Memory audience changed'){
   const error=host.store.get<{at:number;triggerId:string;discussion:string;error:string}>('router-error',String(row.id))
   const {discussion}=JSON.parse(String(row.payload))
   if(error?.triggerId===review.triggerId&&error.discussion===discussion&&error.error===row.error)
    recoverReplacedReview(host,review,discussion,error.at)
  }else host.store.jobState(String(row.id),'pending')
 }
}

/** The Router decision and its one effect commit with the inbox acknowledgement. */
export function decideChatResult(host:Runtime,r:ChatResultReview,decision:Decision,nextStep:string,reply:string,reviewedAnswer?:string){
 if(!currentReview(host,r))throw Error('Worker result was superseded')
 if(reviewedAnswer!==undefined&&(decision!=='answer'||reviewedAnswer!==reply||!reply.trim()))throw Error('Invalid independently reviewed answer')
 if(decision==='continue'){
  if(!nextStep.trim()||alreadyRequested(host,r,nextStep.trim()))
   throw Error('Choose a new check grounded in this report or answer from the available evidence')
  const t=host.store.tickets.get(r.ticketId)!,prior=t.inputs.map(i=>i.id)
  host.engine.note(t.id,nextStep.trim())
  allowNewTaskInputs(host.store,t.id,prior)
 }else{
  if(!reply.trim())throw Error('Reviewed Chat result requires a visible answer')
  if(decision==='answer')host.commitChatReview(r.ticketId,{state:'ready',summary:reply,question:null})
  else if(decision==='ask_user')host.commitChatReview(r.ticketId,{state:'blocked',summary:r.summary,question:reply,askedBy:r.askedBy})
  else if(decision==='retain_blocked'&&r.reportedState==='blocked')host.commitChatReview(r.ticketId,{state:'blocked',summary:r.summary,question:null})
  else throw Error('Invalid Chat result decision')
 }
 host.store.put('chat-result-review',r.id,{...r,decision,...(reviewedAnswer!==undefined?{reviewedAnswer}:{}),...(decision==='continue'?{nextStep:nextStep.trim()}:{})})
}
