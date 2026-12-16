import {workspaceHistoryPaths} from '#roppo-harness'
import {existsSync,lstatSync,rmSync} from 'node:fs'
import {join,resolve,relative,sep,dirname} from 'node:path'
import {
 creatingSharedWord,isSharedWordDirectory,removeSharedWordDirectory,sharedWordBusy,
 sharedWordDirectory,sharedWordDirectoryAbsent,sharedWordRecord,type SharedWord,
} from './connected-apps/shared-word.ts'
import {setImmediate as yieldToIO} from 'node:timers/promises'
import {hasForeignHistoryOwner,type PersonalReset} from './personal-memory-reset.ts'
import type {Store} from './store.ts'
import {isHistoryId,needsHistoryScopeReview} from './history-fence.ts'
import {stableDigest} from './sources.ts'
import type {Model} from './model.ts'
import {externalCandidateKind} from './external-memory-candidates.ts'

export interface HistoryPlan {
 personalReset?:PersonalReset
 id:string;scopeId:string;at:number;roots:string[];records:[string,string][];
 tickets:string[];triggers:string[];sessions:{threadId:string;cwd:string}[];files:string[];unresolvedSessions?:string[]
}
export interface CleanupReceipt {sharedWordRecheck?:boolean;id:string;scopeId:string;status:'processing'|'completed';phase:'quiescing'|'native_history'|'files'|'database'|'verified'|'scope_review';attempts:number;nativeDone:string[];local?:'verified';external:'not_managed';backups:'restore_fenced';error?:string;nextAt?:number;at:number}
export function protocolTombstone(id:string,value:any){return {id,deleted:true,effectReceipts:value?.effectReceipts??Object.entries(value?.effects??{}).map(([callId,e]:[string,any])=>({callId,digest:e.digest,state:e.state}))}}
// Configuration, authority identities and memory projections have their own revision
// semantics. They must never be swept through a free-text or shared-scope join.
const excluded=/^(?:router-duty$|router-proactive-settings$|memory-|history-|settings|scope-|management-scope$|entry-|source-(?:cursor|health|live|observed|event-key|change-receipt|invalid-trigger|entry-state|member-state|message-state|message-observation|freshness|identity|identity-mismatch)$|context-session-fence$|identity-link$|backend-(?:binding|deleted)$|task-(?:ownership|channel)$|worker-(?:pool|grant)$|retired-worker$|clock$|health$|tenant-epoch$|router-route$|context-manifest$)/
const metadata=new Set(('id key type kind state status phase code role name source sourceId actor actorId tenantId scopeId entryId routerId ticketId assignmentId triggerId triggerIds parentTrigger threadId turnId discussion channel address channels origin follows threads inputs undelivered assignments mandate basis policyVersion rules authority human addressed at createdAt startedAt endedAt capturedAt occurredAt updatedAt revision version epoch generation ownerEpoch dataRevision workerId agentId backendId backendKind model cwd path requestId callId operationId fingerprint digest hash sha256 expires expiresAt nextAt attempts pid exitCode notify prepared toolsVersion toolsDigest format ephemeral reason depth sandbox parentId activity contextId external local bytes success deleted').split(' '))
for(const key of ['messageId','chat','root','parent','userId','conversationId','strength','via','cell','row','connection','tool','report','ended','meta','owner','responseTo','ref','subscriptions','correlated','pending','context','evalId','decisionId','fanout','acked','handbacks','inputIds','lastAt','by','outcome','answers','attention','readAt','deliveredAt'])metadata.add(key)
const payloads=new Set('text title summary reply scope content prompt instructions result error description question command arguments output data payload body message details input parameters sent requested confirmed assessment acceptance ruleAssessments messages turns effects name reason'.split(' '))
/** Keep the envelope and effect identity; remove arbitrary payload keys as well as text. */
export function redactBody(value:any,key=''):any {
 if(key==='meta'&&value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([k,v])=>['scope','chat','root','messageId','parent'].includes(k)&&typeof v==='string'))
 if(payloads.has(key))return Array.isArray(value)?[]:value&&typeof value==='object'?{deleted:true}:typeof value==='string'?'':null
 if(value===null)return value
 if(typeof value==='boolean'||typeof value==='number')return metadata.has(key)?value:null
 if(typeof value==='string')return metadata.has(key)&&!['reason','name'].includes(key)?value:''
 if(Array.isArray(value))return value.map(v=>redactBody(v,key))
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([k])=>metadata.has(k)||payloads.has(k)).map(([k,v])=>[k,redactBody(v,k)]))
 return null
}
function references(value:any,ids:ReadonlySet<string>):boolean {
 if(typeof value==='string'){
  if(!value)return false
  if(ids.has(value))return true
  // Resource names and encoded principals are references, not substring keywords.
  if(value.startsWith('{')||value.startsWith('[')){try{return references(JSON.parse(value),ids)}catch{}}
  // Cached resource pages can refer to a source only through their resource URI.
  // Match the documented grammar and an ID boundary, never arbitrary substrings.
  const resource=/^(?:trigger|ticket|transcript|native|feishu|wecom|trigger-source|thread|decision|asset|tool-call|model-tool-receipt|agent-configuration|job)\/(.+)$/.exec(value)
  if(!resource)return false
  const ref=resource[1]!
  if(ids.has(ref))return true
  for(let end=ref.indexOf('/');end>=0;end=ref.indexOf('/',end+1))if(ids.has(ref.slice(0,end)))return true
  return false
 }
 return value&&typeof value==='object'?Object.values(value).some(v=>references(v,ids)):false
}
function* historyRows(s:Store){
 for(const r of s.db.prepare('SELECT kind,id,body FROM records').iterate())
  yield {kind:String(r.kind),id:String(r.id),body:JSON.parse(String(r.body))}
}
const rows=(s:Store)=>Array.from(historyRows(s))
function planMatcher(plan:HistoryPlan){
 const exact=new Map<string,Set<string>>(),roots=new Set(plan.roots)
 for(const [kind,id] of plan.records??[]){
  const group=exact.get(kind)
  if(group)group.add(id);else exact.set(kind,new Set([id]))
 }
 return (kind:string,id:string,body:unknown)=>exact.get(kind)?.has(id)===true||(kind!==externalCandidateKind&&!excluded.test(kind)&&roots.size>0&&references(body,roots))
}

/** Content-free dependency snapshot is written to the revocation ledger before wiping. */
export function planHistory(store:Store,stateDir:string,scopeId:string,id:string,at:number,sourceEvidence?:string):HistoryPlan {
 const all=rows(store),roots=new Set<string>(),triggers=new Set<string>(),tickets=new Set<string>()
 for(const r of all)if(r.kind==='memory-evidence'&&(sourceEvidence?r.id===sourceEvidence:r.body.scopeId===scopeId)){
  roots.add(r.id);if(r.body.locator?.startsWith('trigger:'))triggers.add(r.body.locator.slice(8))
 }
 if(!sourceEvidence){
  for(const r of all)if(r.kind==='router-route'&&r.body.scopeId===scopeId)triggers.add(r.body.triggerId)
  for(const r of all)if(r.kind==='task-ownership'&&r.body.scopeId===scopeId)tickets.add(r.body.ticketId)
 }
 for(const r of all)if(r.kind==='memory-fact'&&r.body.sources?.some((s:any)=>roots.has(s.id))&&(r.body.relation==='joint'||r.body.sources.every((s:any)=>roots.has(s.id))))roots.add(r.id)
 for(const v of [...triggers,...tickets])roots.add(v)
 for(const r of all)if(r.kind==='context-manifest'&&references(r.body,roots))roots.add(r.id)
 const records:[string,string][]=sourceEvidence?[]:all.filter(r=>r.kind===externalCandidateKind&&r.body.scopeId===scopeId).map(r=>[r.kind,r.id])
 const plan:HistoryPlan={id,scopeId,at,roots:[...roots],records,tickets:[...tickets],triggers:[...triggers],sessions:[],files:[]}
 return expandPlan(store,stateDir,plan)
}
/** A Chat reset starts only from this account's native conversations. */
export function planChatHistory(store:Store,stateDir:string,scopeId:string,id:string,at:number,conversationIds:string[]):HistoryPlan {
 const conversations=new Set(conversationIds),all=rows(store)
 const triggers=all.filter(r=>r.kind==='chat-run'&&conversations.has(r.body.conversationId)).map(r=>r.body.triggerId).filter(isHistoryId)
 const records:[string,string][]=all.filter(r=>r.kind===externalCandidateKind&&conversations.has(r.body.conversationId)).map(r=>[r.kind,r.id])
 return expandPlan(store,stateDir,{id,scopeId,at,roots:[...conversationIds,...triggers],tickets:[],triggers,records,sessions:[],files:[]})
}
function expandPlan(store:Store,stateDir:string,plan:HistoryPlan):HistoryPlan {
 const all=rows(store),ids=new Set(plan.roots.filter(isHistoryId)),selected=new Map(plan.records.map(([k,id])=>[k+'\0'+id,[k,id] as [string,string]]))
 const nonDocumentIds=new Set(all.filter(r=>r.kind!=='knowledge-document'&&r.kind!==externalCandidateKind).map(r=>r.id))
 for(const [kind,id] of selected.values())if(kind!==externalCandidateKind)ids.add(id)
 let changed=true
 while(changed){
  // A legacy knowledge ID may be equal to an unrelated task or other record.
  // Refuse ambiguous deletion before writing the revocation ledger or clearing data.
  for(const d of all)if(d.kind==='knowledge-document'&&nonDocumentIds.has(d.id)&&(ids.has(d.id)||references(d.body,ids)))throw Error('History cleanup has an ambiguous document ID; reconcile the conflicting records before deleting')
  changed=false;for(const r of all){
  if(!isHistoryId(r.id)||r.kind===externalCandidateKind||excluded.test(r.kind)||selected.has(r.kind+'\0'+r.id))continue
  if(ids.has(r.id)||references(r.body,ids)){
   selected.set(r.kind+'\0'+r.id,[r.kind,r.id]);ids.add(r.id);changed=true
   if(r.kind==='chat-conversation')for(const session of [r.body.directSession,...(r.body.previousDirectSessions??[])])
    if(isHistoryId(session?.threadId))ids.add(session.threadId)
   if(r.kind==='ticket'){for(const a of r.body.assignments??[])if(isHistoryId(a.id))ids.add(a.id)}
   if(['run','work','model-session','router-session','router-result','worker-migration','router-migration','context-handoff'].includes(r.kind))for(const threadId of [r.body.threadId,r.body.from?.threadId,r.body.previousThread])if(isHistoryId(threadId))ids.add(threadId)
  }
 }
 for(const j of store.db.prepare('SELECT id,payload FROM jobs').all())if(!ids.has(String(j.id))&&references(JSON.parse(String(j.payload)),ids)){ids.add(String(j.id));changed=true}
 }
 const triggerIds=new Set(plan.triggers),byDiscussion=new Map<string,string>(),byTicket=new Map<string,string>()
 const sources=all.find(r=>r.kind==='settings'&&r.id==='current')?.body.config?.sources
 for(const r of all){
  if(r.kind==='run')byTicket.set(r.id,r.body.cwd)
  if(r.kind==='trigger'&&triggerIds.has(r.id)){
   const discussion=r.body.source+':'+r.body.threads?.[0]?.id
   if(!byDiscussion.has(discussion))byDiscussion.set(discussion,r.body.source)
  }
 }
 const sessions=new Map(plan.sessions.map(s=>[s.threadId,s])),unresolved=new Set(plan.unresolvedSessions??[]),files=new Set(plan.files),tickets=new Set(plan.tickets),triggers=new Set(plan.triggers)
 for(const r of all)if(selected.has(r.kind+'\0'+r.id)){
  if(r.kind===sharedWordRecord){
   const directory=sharedWordDirectory(stateDir,r.id,r.body)
   if(directory && selected.has('chat-conversation\0'+r.body.conversationId))files.add(directory)
  }
  if(r.kind==='chat-conversation' && r.body.executionMode==='direct')for(const path of workspaceHistoryPaths(stateDir,r.id,false))files.add(path)
  if(r.kind==='chat-conversation')for(const session of [r.body.directSession,...(r.body.previousDirectSessions??[])]){
    if(!isHistoryId(session?.threadId))continue
    const {threadId}=session
    const cwd=session.modelCwd??session.cwd
    if(cwd)sessions.set(threadId,{threadId,cwd});else unresolved.add(threadId)
  }
  if(r.kind==='ticket')tickets.add(r.id)
  if(r.kind==='trigger')triggers.add(r.id)
  if(['run','work','model-session','router-session','router-result','worker-migration','router-migration','context-handoff','backend-thread','backend-plugin-thread'].includes(r.kind)&&!r.body.ephemeral){
   const sourceId=r.body.source??byDiscussion.get(r.body.discussion)
   const cwd=r.body.modelCwd??r.body.cwd??r.body.from?.cwd??byTicket.get(r.body.ticketId)??sources?.find((s:any)=>s.id===sourceId)?.cwd
   for(const threadId of [r.body.threadId,r.body.from?.threadId,r.body.previousThread,...(['backend-thread','backend-plugin-thread'].includes(r.kind)?[r.id]:[])])if(isHistoryId(threadId)){if(cwd)sessions.set(threadId,{threadId,cwd});else unresolved.add(threadId)}
  }
  if(r.kind==='router-goal'&&r.body.project?.base){
   files.add(join(stateDir,'code-projects',stableDigest(r.id)))
   for(const ticket of r.body.taskIds)files.add(join(stateDir,'work',stableDigest(['code-project',ticket])))
  }
  if(r.kind==='asset'&&r.body.path)files.add(dirname(r.body.path))
  if(r.kind==='work'){
   if(r.body.kind==='agent' && /^[a-f0-9-]{36}$/.test(r.id)){
    files.add(join(stateDir,'assistant-workspaces',r.id))
    for(const path of workspaceHistoryPaths(stateDir,r.id,true))files.add(path)
   }
   for(const suffix of ['.spec.json','.output','.result.json'])files.add(join(stateDir,'jobs',r.id+suffix))
   if(Array.isArray(r.body.patchRoots))for(const index of r.body.patchRoots.keys())files.add(join(stateDir,'jobs',r.id+'.'+index+'.patch'))
  }
 }
 return {...plan,records:[...selected.values()],roots:[...ids],sessions:[...sessions.values()],unresolvedSessions:[...unresolved].filter(id=>!sessions.has(id)),files:[...files],tickets:[...tickets],triggers:[...triggers]}
}

// Paths in a historical plan do not establish ownership by themselves.
function sharedCopyOwner(store:Store,plan:HistoryPlan,chats:ReadonlySet<string>,row:SharedWord){
 const chat=store.get<{id:string;owner:string}>('chat-conversation',row.conversationId)
 if(!chat||chat.id!==row.conversationId||!isHistoryId(chat.owner)||!chats.has(row.conversationId)||
     (plan.scopeId.startsWith('@chat:') && '@chat:'+stableDigest(chat.owner)!==plan.scopeId)||
     (plan.personalReset && 'chat-space:'+chat.owner!==plan.personalReset.settingsKey))
  throw Error('Cannot verify ownership of a shared Word copy')
 return chat.owner
}
function sharedCopies(store:Store,stateDir:string,plan:HistoryPlan){
 const chats=new Set(plan.records.filter(([kind])=>kind==='chat-conversation').map(([,id])=>id))
 const copies=new Map<string,{path:string;remove:()=>void}>()
 let missing=0
 for(const [kind,id] of plan.records){
  if(kind!==sharedWordRecord)continue
  const row=store.get<SharedWord>(kind,id)
  if(!row){missing++;continue}
  const directory=sharedWordDirectory(stateDir,id,row)
  if(!directory||copies.has(directory))throw Error('Cannot verify a shared Word directory')
  const owner=sharedCopyOwner(store,plan,chats,row)
  copies.set(directory,{path:row.path,remove:()=>store.atomic(()=>{
   const current=store.get<SharedWord>(kind,id)
   if(!current||current.path!==row.path||current.conversationId!==row.conversationId||sharedCopyOwner(store,plan,chats,current)!==owner)
    throw Error('Shared Word ownership changed during cleanup')
   removeSharedWordDirectory(stateDir,directory,current.path)
  })})
 }
 // A replayed revocation can be newer than the restored database. Without a
 // matching row the only permitted action is verifying absence, never removal.
 const absent=new Set<string>()
 if(missing){
  for(const path of plan.files)if(isSharedWordDirectory(stateDir,path)&&!copies.has(path))absent.add(path)
  if(absent.size!==missing||[...absent].some(path=>!sharedWordDirectoryAbsent(stateDir,path)))
   throw Error('Cannot verify a missing shared Word record against storage')
 }
 return {chats,copies,absent}
}

export class HistoryCleanup {
 private busy=false
 private readonly blockedDirectories=new Map<string,{at:number;retryAt:number;version:string;cwd:string;threadId:string}>()
 // A failed spawn can mean that the original working directory disappeared.
 // Keep the fence and receipt intact. Never substitute an unrelated cwd for a purge.
 private awaitingDirectory(receipt:CleanupReceipt){
  if(receipt.phase!=='native_history'||!receipt.error?.includes('ENOENT'))return false
  const pending=this.blockedDirectories.get(receipt.id)
  const version=this.store.historyFence.current().version
  let session:HistoryPlan['sessions'][number]|undefined
  if(pending?.at===receipt.at&&pending.version===version){
   if(Date.now()<pending.retryAt)return true
   session=pending
  }else{
   const plan=this.store.get<HistoryPlan>('history-plan',receipt.id)!
   const done=new Set(receipt.nativeDone)
   session=plan.sessions.find(s=>!done.has(s.threadId))
  }
  this.blockedDirectories.delete(receipt.id)
  if(!session||this.store.get<{kind:string}>('backend-binding',session.threadId)?.kind!=='codex'||existsSync(session.cwd))return false
  this.blockedDirectories.set(receipt.id,{cwd:session.cwd,threadId:session.threadId,version,at:receipt.at,retryAt:Date.now()+60000})
  return true
 }
 onExpand?:(plan:HistoryPlan)=>void
 constructor(readonly store:Store,readonly stateDir:string){
  store.bodyFilter=(kind,id,value)=>this.filter(kind,id,value)
  const plans=this.plans().filter(plan=>{
   if(!needsHistoryScopeReview(plan))return true
   this.holdScope(plan)
   return false
  })
  // Verify all deletion fences in one streaming pass. Close the cursor before writes.
  const checks=new Map(plans.map(plan=>[plan,planMatcher(plan)]))
  if(checks.size)for(const r of historyRows(store)){
   for(const [plan,matches] of checks)if(matches(r.kind,r.id,r.body)&&JSON.stringify(r.body)!==JSON.stringify(this.filter(r.kind,r.id,r.body)))checks.delete(plan)
   if(!checks.size)break
  }
  for(const plan of plans){
   if(!checks.has(plan))this.apply(plan)
   else if(plan.records.some(([kind])=>kind===sharedWordRecord)){
    // Older releases verified the database only. Recheck the managed copies
    // without repeating a previously confirmed native history purge.
    const receipt=store.get<CleanupReceipt>('history-cleanup',plan.id)
    if(receipt?.status==='completed'){
     let recheck=true
     try{
      const {copies}=sharedCopies(store,stateDir,plan)
      recheck=[...copies.keys()].some(path=>!sharedWordDirectoryAbsent(stateDir,path))
     }catch{ /* The cleanup pass reports unverifiable paths without removing them. */ }
     if(recheck)store.put('history-cleanup',plan.id,{...receipt,sharedWordRecheck:true,status:'processing',phase:'quiescing',local:undefined,nextAt:undefined})
    }
   }
  }
 }
 private holdScope(plan:HistoryPlan,reason='Deletion scope contains an empty identity; reconcile ownership before physical cleanup'){
  const r=this.store.get<CleanupReceipt>('history-cleanup',plan.id)
  if(!r)throw Error('History deletion has no receipt; offline scope reconciliation required')
  if(r.status!=='completed'&&r.phase!=='scope_review')this.store.put('history-cleanup',plan.id,{...r,phase:'scope_review',error:reason,nextAt:undefined,at:Date.now()})
 }
 plans(){return this.store.list<HistoryPlan>('history-plan')}
 receipts(){return this.store.list<CleanupReceipt>('history-cleanup')}
 blocked(kind:string,id:string,value?:unknown){
  const fence=this.store.historyFence.current()
  return fence.records.get(kind)?.has(id)===true||kind!==externalCandidateKind&&fence.roots.size>0&&!excluded.test(kind)&&!!references(value,fence.roots)
 }
 private filter(kind:string,id:string,value:unknown){
  if(!this.blocked(kind,id,value))return value
  if(kind===externalCandidateKind||kind.startsWith('memory-'))return {deleted:true}
  if(kind==='thread'){
   const v=value as any,ref=v.ref??this.store.triggers.get(id)?.threads[0]??this.store.list<any>('trigger').flatMap(t=>t.threads??[]).find(r=>r.source+':'+r.id===id)
   if(!ref)throw Error('Deleted thread requires its original source identity for reconciliation')
   return {...redactBody(v),ref,subscriptions:[],correlated:[],pending:[],context:[]}
  }
  if(kind==='backend-plugin-thread'){
   // The deletion fence blocks normal reads/resume immediately. Keep only the
   // private native mapping needed to retry purge until its verified receipt.
   const body=redactBody(value)
   if(this.store.get('backend-deleted',id))return {...body,deleted:true}
   const v=value as Record<string,unknown>
   return {...body,...Object.fromEntries(['pluginId','stateVersion','identity','nativeId','accountIdentity'].filter(k=>v[k]!==undefined).map(k=>[k,v[k]]))}
  }
  return kind==='backend-thread'?protocolTombstone(id,value):redactBody(value)
 }
 apply(plan:HistoryPlan,resumeVerified=false){
  if(needsHistoryScopeReview(plan))throw Error('History deletion has an invalid identity; offline scope reconciliation required')
  if(hasForeignHistoryOwner(this.store,plan))throw Error('History deletion includes another workspace owner')
  // Replayed after restore even if the old snapshot claimed cleanup was complete.
  this.store.put('history-plan',plan.id,plan)
  for(const session of plan.sessions)this.store.put('backend-delete-pending',session.threadId,{threadId:session.threadId,cleanupId:plan.id})
  const previous=this.store.get<CleanupReceipt>('history-cleanup',plan.id)
  const completed=new Set(resumeVerified&&previous?.phase==='scope_review'?previous.nativeDone:[])
  const nativeDone=plan.sessions.map(s=>s.threadId).filter(id=>completed.has(id)&&this.store.get('backend-deleted',id))
  this.store.put('history-cleanup',plan.id,{id:plan.id,scopeId:plan.scopeId,status:'processing',phase:'quiescing',attempts:previous?.attempts??0,nativeDone,external:'not_managed',backups:'restore_fenced',at:Date.now()} satisfies CleanupReceipt)
  this.sweep(plan,resumeVerified)
 }
 private sweep(plan:HistoryPlan,onlyChanged=false){
  const ids=new Set(plan.roots),matches=planMatcher(plan)
  this.store.atomic(()=>{
   for(const r of rows(this.store))if(matches(r.kind,r.id,r.body)){
    if(r.kind==='knowledge-chunk')this.store.db.prepare('DELETE FROM memory_search WHERE id=?').run(r.id)
    if(onlyChanged&&JSON.stringify(r.body)===JSON.stringify(this.filter(r.kind,r.id,r.body)))continue
    this.store.put(r.kind,r.id,r.body)
   }
   for(const id of plan.tickets){const o=this.store.get<any>('task-ownership',id);if(o)this.store.put('task-ownership',id,{...o,state:'held',reason:'History body deleted; explicit current authorization required'})}
   for(const row of this.store.db.prepare('SELECT * FROM jobs').all())if(references(JSON.parse(String(row.payload)),ids))this.store.db.prepare("UPDATE jobs SET payload=?,state=CASE WHEN state='done' THEN state ELSE 'blocked' END,error=NULL WHERE id=?").run(JSON.stringify(redactBody(JSON.parse(String(row.payload)))),String(row.id))
   for(const row of this.store.db.prepare('SELECT * FROM outbox').all())if(ids.has(String(row.id))||references(JSON.parse(String(row.body)),ids))this.store.db.prepare("UPDATE outbox SET body=?,status=CASE WHEN status IN ('sent','uncertain','sending') THEN status ELSE 'dropped' END,error=NULL WHERE id=?").run(JSON.stringify(redactBody(JSON.parse(String(row.body)))),String(row.id))
   for(const row of this.store.db.prepare('SELECT seq,body FROM audit').all())if(references(JSON.parse(String(row.body)),ids))this.store.db.prepare('UPDATE audit SET body=? WHERE seq=?').run(JSON.stringify(redactBody(JSON.parse(String(row.body)))),row.seq!)
  })
 }
 async process(model:Model,quiesce:(plan:HistoryPlan)=>Promise<boolean>,quiesceRetryMs=0){
  if(this.busy)return;this.busy=true
  try{for(const id of this.store.historyFence.current().planIds){
   let receipt=this.store.get<CleanupReceipt>('history-cleanup',id)!
   if(receipt.status==='completed'||receipt.phase==='scope_review'||(receipt.nextAt??0)>Date.now()||this.awaitingDirectory(receipt))continue
   const old=this.store.get<HistoryPlan>('history-plan',id)!
   if(needsHistoryScopeReview(old)){this.holdScope(old);continue}
   const plan=expandPlan(this.store,this.stateDir,old)
   if(hasForeignHistoryOwner(this.store,plan)){this.holdScope(old,'Another workspace owns a task or route in the expanded deletion scope');continue}
   this.store.atomic(()=>{
    if(JSON.stringify(plan)!==JSON.stringify(old)){
     this.onExpand?.(plan)
     this.store.put('history-plan',plan.id,plan)
    }
    const done=new Set(receipt.nativeDone)
    for(const {threadId} of plan.sessions)if(!done.has(threadId)&&this.store.get<{cleanupId:string}>('backend-delete-pending',threadId)?.cleanupId!==plan.id)
     this.store.put('backend-delete-pending',threadId,{threadId,cleanupId:plan.id})
   })
   const save=(patch:Partial<CleanupReceipt>)=>{receipt={...receipt,...patch,at:Date.now()};this.store.put('history-cleanup',plan.id,receipt)}
   let sliceStart=performance.now()
   const serveRequests=async()=>{
    if(performance.now()-sliceStart<25)return
    await yieldToIO()
    sliceStart=performance.now()
   }
   try{
    save({attempts:receipt.attempts+1,error:undefined,nextAt:undefined,phase:'quiescing'})
    const {chats,copies,absent}=sharedCopies(this.store,this.stateDir,plan)
    if(!await quiesce(plan)||creatingSharedWord(this.store,chats)||[...copies.values()].some(copy=>sharedWordBusy(copy.path))){
     if(quiesceRetryMs>0)save({nextAt:Date.now()+quiesceRetryMs})
     continue
    }
    save({phase:'native_history'})
    if(plan.unresolvedSessions?.length)throw Error('Owned history has no verified execution directory; reconcile its session metadata before cleanup can complete')
    for(const session of plan.sessions)if(!receipt.nativeDone.includes(session.threadId)){
     if(!model.purge)throw Error('Backend has no verifiable history deletion capability')
     await model.purge(session.threadId,session.cwd);save({nativeDone:[...receipt.nativeDone,session.threadId]})
     await serveRequests()
    }
    save({phase:'files'})
    for(const path of receipt.sharedWordRecheck?copies.keys():plan.files){
     if(absent.has(path))continue
     const copy=copies.get(path)
     if(copy){
      copy.remove()
      await serveRequests()
      continue
     }
     const rel=relative(resolve(this.stateDir),resolve(path))
     if(rel.startsWith('..'+sep)||!['assets','jobs'].includes(rel.split(sep)[0]!)&&!/^assistant-workspaces[\\/][a-f0-9-]{36}$/.test(rel)&&!/^workspace-records[\\/][a-f0-9]{64}\.json$/.test(rel)&&!/^(code-projects|work|session-workspaces|workspace-git|workspace-versions|workspace-integrations|workspace-views|workspace-retained)[\\/]([a-f0-9]{64})$/.test(rel))throw Error('Deletion file is outside managed history storage')
     // Reject symlink ancestors; never traverse into a user workspace.
     const parts=rel.split(sep);for(let n=1;n<parts.length;n++){const parent=join(this.stateDir,...parts.slice(0,n));if(existsSync(parent)&&lstatSync(parent).isSymbolicLink())throw Error('Managed history path contains a symlink')}
     rmSync(path,{force:true,recursive:true});if(existsSync(path))throw Error('Managed file deletion readback failed')
     await serveRequests()
    }
    save({phase:'database'})
    await yieldToIO()
    this.sweep(plan,true)
    for(const directory of [...copies.keys(),...absent])if(!sharedWordDirectoryAbsent(this.stateDir,directory))throw Error('Shared Word copy deletion readback failed')
    const matches=planMatcher(plan)
    for(const r of historyRows(this.store))if(matches(r.kind,r.id,r.body)&&JSON.stringify(r.body)!==JSON.stringify(this.filter(r.kind,r.id,r.body)))throw Error('Body deletion readback failed')
    this.store.db.exec("INSERT INTO memory_search(memory_search) VALUES('rebuild')")
    if(Number(this.store.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()?.busy)!==0)throw Error('Database readers must release before physical cleanup')
    this.store.db.exec('VACUUM')
    if(Number(this.store.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()?.busy)!==0)throw Error('Database cleanup checkpoint is pending')
    save({status:'completed',phase:'verified',local:'verified',sharedWordRecheck:undefined})
   }catch(error){save({status:'processing',error:String(error).slice(0,300),nextAt:Date.now()+Math.min(900000,1000*2**Math.min(receipt.attempts-1,10))})}
  }}finally{this.busy=false}
 }
}
