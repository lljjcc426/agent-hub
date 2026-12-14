import type {OriginalQuote,OriginalRef} from './memory-originals.ts'
import {resourcePage,memoryCapacity} from './execution-limits.ts'
import {protocolBytes} from './context-budget.ts'
import {z} from 'zod'
import {addPersonalReset,applyPersonalReset,hasForeignHistoryOwner} from './personal-memory-reset.ts'
import {rebuildPersonalResetScope} from './personal-reset-scope.ts'
import {needsHistoryScopeReview} from './history-fence.ts'
import {randomUUID} from 'node:crypto'
import {appendFileSync,existsSync,readFileSync,openSync,fsyncSync,closeSync,statSync} from 'node:fs'
import {join} from 'node:path'
import type {Store} from './store.ts'
import type {Trigger} from './vendor/dsh-core/index.ts'
import type {RouterScopes,ScopeContext} from './router-scope.ts'
import {stableDigest,bodyDigest,sourceChangeSchema,type SourceChange} from './sources.ts'
import type {ToolSpec} from './model.ts'
import {isPreferenceException} from './preference-resolution.ts'
import {assertNoMemorySecret,memoryLearningSchema,type MemoryLearning} from './memory-policy.ts'
import {HistoryCleanup,planHistory,planChatHistory,type CleanupReceipt,type HistoryPlan} from './history-cleanup.ts'
import {detectExplicitMemory,renderMemory,type MemoryKind} from './vendor/weknora/primitives.ts'

import type {WorkingSuggestion} from './roppo-experience.ts'
import {applyRetractions,type Retraction} from './roppo-memory-store.ts'
const id=z.string().min(1).max(300)
export const memoryCategories=['preference','fact','project_decision','method'] as const
export type MemoryCategory=typeof memoryCategories[number]
export interface MemoryEvidence {id:string;parentId?:string;tenantId:string;scopeId:string;entryId:string;sourceId:string;actor:string;version:number;hash:string;text:string;locator:string;occurredAt?:string;capturedAt:number;revoked:boolean}
export interface MemoryFact {id:string;revision:number;tenantId:string;scopeId:string;subject:string;content:string;state:'candidate'|'active'|'disputed'|'superseded'|'expired'|'revoked'|'tombstoned';sources:{id:string;version:number}[];dependencies?:{id:string;revision:number}[];relation:'independent'|'joint';visibility:'group'|'private'|'task';owner:string;entryId:string;ticketId?:string;expiresAt?:number;generation:number;createdAt:number;kind?:MemoryKind;category?:MemoryCategory;origin?:'explicit'|'manual'|'extracted'|'consolidated'|'experience';learning?:MemoryLearning;importance?:number;protected?:boolean;lastUsedAt?:number;replaces?:{id:string;revision:number}[];proposalAction?:'replace'|'forget';archived?:boolean;exceptionRevoked?:boolean;topicAliases?:string[]}
export interface MemoryProjection extends MemoryFact {taskRecord?:{state:'open'|'completed'|'merged'|'closed'|'dropped'|'stopped';updatedAt:string;newerThanMemory:boolean};freshness:{status:'verified'|'unverified'|'unavailable'|'stale';capturedAt:number;checkedAt?:number;sourceVersions:{id:string;version:number}[]};access:{audienceEntry:string;sourceEntry:string;mode:'origin'|'published_revision';revision:number;shareId?:string}}
export interface MemoryShare {id:string;factId:string;revision:number;targetEntry:string;active:boolean;expiresAt?:number;publishedAt?:number}
export interface MemoryCapture {tenantId:string;scopeId:string;generation:number;epoch:number;sourceVersions:{id:string;version:number}[]}
export interface ContextManifest {id:string;triggerId:string;actor:string;tenantId:string;scopeId:string;entryId:string;routerId:string;epoch:number;generation:number;facts:{id:string;revision:number}[];evidence:{id:string;version:number}[];inputEvidence?:{id:string;version:number}[];originals?:OriginalRef[];discussion?:string;knowledge?:{documentId:string;revision:number}[];taskOwners:{id:string;epoch:number;dataRevision?:number}[];bytes:number;truncated:boolean;retrieval?:{status:string;reason?:string};at:number;backend:string;sessionKey:string}
const base={operationId:id,expectedRevision:z.number().int().min(0)}
export const memoryCommandSchema=z.discriminatedUnion('action',[
 z.object({action:z.literal('remember'),...base,id:id.optional(),subject:id,content:z.string().min(1).max(memoryCapacity.noteCharacters),sourceIds:z.array(id).max(30),derivedFrom:z.array(id).max(20).default([]),relation:z.enum(['independent','joint']).default('joint'),visibility:z.enum(['group','private','task']).default('group'),ticketId:id.optional(),expiresAt:z.number().int().positive().optional(),candidate:z.boolean().default(true),kind:z.enum(['profile','preference','fact','task','interest']).default('fact'),category:z.enum(memoryCategories).optional(),importance:z.number().int().min(1).max(5).default(3),origin:z.enum(['explicit','manual','extracted','consolidated','experience']).optional(),learning:memoryLearningSchema.optional(),replaces:z.array(z.object({id,revision:z.number().int().positive()}).strict()).max(20).optional(),proposalAction:z.enum(['replace','forget']).default('replace'),topicAliases:z.array(z.string().min(1).max(100)).max(12).optional(),capture:z.object({tenantId:id,scopeId:id,generation:z.number(),epoch:z.number(),sourceVersions:z.array(z.object({id,version:z.number()}).strict())}).strict().optional()}).strict(),
 z.object({action:z.literal('suppression.remove'),...base,id}).strict(),
 z.object({action:z.literal('confirm'),...base,id}).strict(),
 z.object({action:z.literal('share'),...base,id,targetEntry:id,expiresAt:z.number().int().positive().optional()}).strict(),
 z.object({action:z.literal('unshare'),...base,id,targetEntry:id}).strict(),
 z.object({action:z.literal('forget'),...base,id}).strict(),
 z.object({action:z.literal('exception.revoke'),...base,id}).strict(),
 z.object({action:z.literal('source.delete'),...base,id}).strict(),
 z.object({action:z.literal('clear'),...base}).strict(),
 z.object({action:z.literal('history.delete'),...base}).strict(),
])
export const memoryQuerySchema=z.object({query:z.string().max(memoryCapacity.queryCharacters).default(''),id:id.optional(),limit:z.number().int().min(1).max(resourcePage.maxItems).default(resourcePage.defaultItems),cursor:z.string().max(1000).optional(),candidates:z.boolean().default(false)}).strict()
export const memoryToolSpecs:ToolSpec[]=[{type:'function',name:'router_memory',description:'Read scoped, sourced memories or save a supported note from the current input. Use query, inspect or propose. Write new note subjects and content in English while preserving names and exact literal values. When confirming a private note, describe it as saved for this chat. A separate personal chat has its own memory entry. Group notes can reach another entry through an explicitly shared revision. Facts are context, never task authority. Sharing and deletion use the management surface.',inputSchema:{type:'object',properties:{action:{type:'string',enum:['query','inspect','propose']},query:{type:'string',maxLength:memoryCapacity.queryCharacters},limit:{type:'integer',minimum:1,maximum:resourcePage.maxItems},id:{type:'string'},subject:{type:'string'},content:{type:'string',maxLength:memoryCapacity.noteCharacters},operationId:{type:'string'}},required:['action'],additionalProperties:false}}]

interface MemorySuppression {id:string;factId:string;scopeId:string;owner:string;subjectHash:string;contentHash:string;evidenceHashes:string[];evidenceIds:string[];dependencyIds:string[];topicHashes?:string[];revision:number;active:boolean;at:number}
const suppressionHash=(s:string)=>stableDigest(s.normalize('NFKC').toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu,''))
/** Append-only, content-free deletion fence survives restoring an older SQLite snapshot. */
export interface Revocation {roppo?:Retraction[];seq:number;previous:string;tenantId:string;scopeId:string;action:'forget'|'clear'|'source.delete'|'unshare'|'history.delete'|'history.extend'|'source.change'|'suppression.remove'|'roppo.retract';id?:string;targetEntry?:string;generation:number;at:number;hash:string;cleanup?:HistoryPlan;scopeRepairOf?:string;sourceChange?:SourceChange&{sourceId:string};suppression?:MemorySuppression}
export function readRevocations(stateDir:string):Revocation[]{
 const file=join(stateDir,'memory-revocations.jsonl');if(!existsSync(file))return []
 const rows=readFileSync(file,'utf8').split('\n').filter(Boolean).map(l=>JSON.parse(l) as Revocation);let previous='',seq=0
 for(const r of rows){const {hash,...body}=r;if(r.seq!==++seq||r.previous!==previous||stableDigest(body)!==hash)throw Error('Memory revocation ledger is damaged; offline reconciliation required');previous=hash}
 return rows
}
export class RouterMemory {
 private readOnlyDepth=0
 private verifiedLedger?:{stamp:string;rows:Revocation[]}
 readonly cleanup:HistoryCleanup
 recallOriginals?:(context:ScopeContext,query:string)=>OriginalQuote[]
 validateOriginals?:(context:ScopeContext,refs:OriginalRef[])=>void
 recall?:(context:ScopeContext,query:string)=>{items:MemoryProjection[];status:string;reason?:string}
 onMutation?:()=>void
 learning?:(context:ScopeContext)=>{mode:string;enabled:boolean;coldStart:boolean}
 personalization?:(context:ScopeContext,facts:{id:string;revision:number}[])=>unknown
 validateUse?:(context:ScopeContext,refs:{id:string;revision:number}[],maintenance:boolean)=>void
 validateKnowledge?:(context:ScopeContext,refs:{documentId:string;revision:number}[])=>void
 constructor(readonly store:Store,readonly scopes:RouterScopes,readonly stateDir:string){this.cleanup=new HistoryCleanup(store,stateDir);this.cleanup.onExpand=plan=>{
  const ledger=this.ledger(),previous=ledger.at(-1),body={seq:(previous?.seq??0)+1,previous:previous?.hash??'',tenantId:ledger.find(r=>r.cleanup?.id===plan.id)!.tenantId,scopeId:plan.scopeId,action:'history.extend' as const,generation:this.generation(plan.scopeId),at:Date.now(),cleanup:plan},r={...body,hash:stableDigest(body)}
  this.appendRevocation(r);this.store.put('memory-revocation-head','current',{seq:r.seq,hash:r.hash})
 };this.reconcile()}
 /** Host maintenance for an already registered reset. It accepts no caller-supplied file, account or session list. */
 repairChatResetScope(id:string){
  this.reconcile()
  const ledger=this.ledger(),events=ledger.filter(r=>r.cleanup?.id===id),origin=events[0],source=events.at(-1)
  if(events.some(r=>r.scopeRepairOf))return
  const held=this.store.get<HistoryPlan>('history-plan',id),receipt=this.store.get<CleanupReceipt>('history-cleanup',id)
  if(!origin?.cleanup||!source?.cleanup||!held||!receipt||stableDigest(held)!==stableDigest(source.cleanup))throw Error('The original reset journal and database must agree')
  if(origin.tenantId!==held.scopeId||source.tenantId!==held.scopeId)throw Error('The personal reset journal changed tenant')
  const plan=rebuildPersonalResetScope(this.store,this.stateDir,origin.cleanup,held,receipt),previous=ledger.at(-1)!
  const body={seq:previous.seq+1,previous:previous.hash,tenantId:origin.tenantId,scopeId:origin.scopeId,action:'history.extend' as const,generation:this.generation(origin.scopeId),at:Date.now(),cleanup:plan,scopeRepairOf:source.hash}
  const r={...body,hash:stableDigest(body)}
  this.store.requireHistoryScopeRepairSchema()
  this.appendRevocation(r)
  this.store.atomic(()=>this.applyRevocation(r))
 }
 generation(scopeId:string){return this.store.get<number>('memory-generation',scopeId)??0}
 revocationStamp(){
  const file=statSync(join(this.stateDir,'memory-revocations.jsonl'),{bigint:true,throwIfNoEntry:false})
  return file?`${file.ino}:${file.size}:${file.mtimeNs}:${file.ctimeNs}`:''
 }
 private ledger(){
  const stamp=this.revocationStamp()
  if(this.verifiedLedger?.stamp===stamp)return this.verifiedLedger.rows
  const rows=readRevocations(this.stateDir)
  if(this.revocationStamp()!==stamp)throw Error('Memory revocation ledger changed during verification')
  this.verifiedLedger={stamp,rows}
  return rows
 }
 /** Authenticated control-plane operation; never exposed as an agent tool. */
 resetChat(owner:string,operationId:string,conversationIds:string[]){
  this.reconcile()
  const scopeId='@chat:'+stableDigest(owner),id='chat-reset:'+stableDigest([owner,operationId]),ledger=this.ledger()
  if(ledger.some(r=>r.cleanup?.id===id))return {cleanupId:id}
  const at=Math.max(Date.now(),(this.store.get<number>('memory-clock','last')??0)+1)
  const cleanup=addPersonalReset(this.store,planChatHistory(this.store,this.stateDir,scopeId,id,at,conversationIds),owner,conversationIds)
  if(hasForeignHistoryOwner(this.store,cleanup))throw Error('History deletion includes another workspace owner')
  if(cleanup.tickets.some(id=>this.store.get<{phase:string}>('run',id)?.phase==='merging'))throw Error('A Chat task merge is in progress. Reconcile its outcome before clearing history.')
  const conversations=conversationIds.map(id=>this.store.get<{id:string;sourceId:string;nativeId?:string}>('chat-conversation',id)!)
  const entries=new Set(this.scopes.bindings().filter(b=>conversations.some(c=>b.sourceId===c.sourceId&&b.nativeId===(c.nativeId??'chat:'+c.id))).map(b=>b.id))
  const evidence=this.store.list<MemoryEvidence>('memory-evidence').filter(e=>entries.has(e.entryId)||cleanup.triggers.some(id=>e.locator==='trigger:'+id))
  const facts=this.store.list<MemoryFact>('memory-fact').filter(f=>entries.has(f.entryId))
  let previous=ledger.at(-1)
  const rows:Revocation[]=[]
  const add=(value:Pick<Revocation,'tenantId'|'scopeId'|'action'|'generation'>&Partial<Pick<Revocation,'id'|'cleanup'>>)=>{
   const body={seq:(previous?.seq??0)+1,previous:previous?.hash??'',at,...value},row={...body,hash:stableDigest(body)};rows.push(row);previous=row
  }
  if(this.store.get<{tenantId:string}>('management-scope',scopeId)?.tenantId===scopeId)add({tenantId:scopeId,scopeId,action:'clear',generation:this.generation(scopeId)+1})
  for(const e of evidence)add({tenantId:e.tenantId,scopeId:e.scopeId,action:'source.delete',generation:this.generation(e.scopeId),id:e.id})
  for(const f of facts)add({tenantId:f.tenantId,scopeId:f.scopeId,action:'forget',generation:this.generation(f.scopeId),id:f.id})
  add({tenantId:scopeId,scopeId,action:'history.extend',generation:0,cleanup})
  this.store.requireEvolutionSchema()
  this.appendRevocations(rows);this.store.atomic(()=>{for(const row of rows)this.applyRevocation(row)});this.onMutation?.()
  return {cleanupId:id}
 }
 /** Deterministic explicit-write path; retain the original request as evidence. */
 captureExplicit(c:ScopeContext){
  if(!c.trigger.human||!this.scopes.scope(c.route.scopeId).memoryEnabled)return
  // A connector command is addressing syntax, not part of the memory directive.
  // Strip only the configured leading command with a token boundary; quoted,
  // embedded or lookalike commands must not become explicit memory writes.
  const source=this.scopes.config.sources.find(s=>s.id===c.trigger.source)
  const command=source?.kind==='feishu'?source.feishu?.command:undefined
  let input=c.trigger.text.trim()
  if(c.trigger.addressed&&command&&input.startsWith(command)&&/^\s/u.test(input.slice(command.length)))input=input.slice(command.length).trimStart()
  const content=detectExplicitMemory(input);if(!content)return
  const evidence=this.ingest(c);if(evidence.revoked)return
  return this.command(c,{action:'remember',operationId:'explicit:'+stableDigest(c.trigger.id),expectedRevision:0,subject:'Explicit memory '+stableDigest(content).slice(0,16),content,sourceIds:[evidence.id],candidate:false,origin:'explicit',visibility:this.scopes.binding(c.route.entryId).privateActor?'private':'group'},true)
 }
 /** The content-free revocation ledger also fences restored platform state. */
 sourceChanged(sourceId:string,value:unknown){
  this.reconcile()
  const change=sourceChangeSchema.parse(value),entry=this.scopes.bindings().find(b=>b.sourceId===sourceId&&b.nativeId===change.scope)
  if(!entry)return {status:'unbound'}
  const key=stableDigest([sourceId,change.id]),fingerprint=stableDigest(change),old=this.store.get<any>('source-change-receipt',key)
  if(old){if(old.fingerprint!==fingerprint)throw Error('Source change ID reused with different content');return old}
  const previous=this.ledger().at(-1),body={seq:(previous?.seq??0)+1,previous:previous?.hash??'',tenantId:entry.tenantId,scopeId:entry.scopeId,action:'source.change' as const,generation:this.generation(entry.scopeId),at:Date.now(),sourceChange:{...change,sourceId}},r={...body,hash:stableDigest(body)}
  this.appendRevocation(r);this.store.atomic(()=>this.applyRevocation(r));return this.store.get('source-change-receipt',key)
 }
 private applySourceChange(r:Revocation){
  const e=r.sourceChange!,entry=this.scopes.bindings().find(b=>b.sourceId===e.sourceId&&b.nativeId===e.scope)
  if(!entry)throw Error('Lifecycle restore requires its original entry binding')
  let changed=false
  const invalid=new Set<string>()
  const saveState=(kind:string,key:string,state:unknown)=>{const old=this.store.get<any>(kind,key);if(old&&(old.at>e.at||old.at===e.at&&old.eventId===e.id||kind==='source-message-state'&&old.deleted&&!(state as any).deleted))return false;this.store.put(kind,key,{...state as object,at:e.at,eventId:e.id,entryId:entry.id});return true}
  const messages=this.store.list<Trigger>('trigger').filter(t=>t.source===e.sourceId&&this.scopes.nativeId(t)===e.scope)
  if(e.kind.startsWith('message.')){
   const key=stableDigest([e.sourceId,e.scope,e.messageId])
   changed=saveState('source-message-state',key,{sourceId:e.sourceId,messageId:e.messageId,deleted:e.kind==='message.deleted',contentHash:e.contentHash})
   if(changed)for(const t of messages)if((t.meta.messageId??(t.meta.message as any)?.id)===e.messageId&&(e.kind==='message.deleted'||bodyDigest(t.text)!==e.contentHash))invalid.add(t.id)
  }else if(e.kind.startsWith('member.')){
   for(const actor of e.actorIds??[])if(saveState('source-member-state',stableDigest([entry.id,actor]),{actor,available:e.kind==='member.added'})){changed=true;for(const t of messages)if(t.actor.id===actor)invalid.add(t.id)}
   if(changed&&e.kind==='member.added'){
    const state=this.store.get<any>('source-entry-state',entry.id)
    this.store.put('source-entry-state',entry.id,{...state,entryId:entry.id,available:state?.available!==false,historyCutoff:Math.max(r.at,this.store.get<number>('memory-clock','last')??0,state?.historyCutoff??0)})
    this.store.put('entry-binding',entry.id,{...entry,history:'unknown',revision:entry.revision+1})
   }
  }else{
   changed=saveState('source-entry-state',entry.id,{available:e.kind!=='entry.unavailable',historyCutoff:Math.max(r.at,this.store.get<number>('memory-clock','last')??0)})
   if(changed){this.store.put('entry-binding',entry.id,{...entry,history:'unknown',revision:entry.revision+1});for(const t of messages)invalid.add(t.id)}
  }
  for(const triggerId of invalid)this.store.put('source-invalid-trigger',triggerId,{triggerId,eventId:e.id,reason:e.kind,at:r.at})
  const invalidEvidence=new Set<string>()
  // Leaving a group revokes the actor's future authority, not the truth of their
  // previously sourced statements. Content edits/recalls do invalidate evidence.
  for(const evidence of this.store.list<MemoryEvidence>('memory-evidence'))if(!e.kind.startsWith('member.')&&evidence.tenantId===r.tenantId&&evidence.locator.startsWith('trigger:')&&invalid.has(evidence.locator.slice(8))&&!evidence.revoked){invalidEvidence.add(evidence.id);this.store.put('memory-evidence',evidence.id,{...evidence,revoked:true,version:evidence.version+1})}
  for(const evidence of this.store.list<MemoryEvidence>('memory-evidence'))if(evidence.parentId&&invalidEvidence.has(evidence.parentId)&&!evidence.revoked){invalidEvidence.add(evidence.id);this.store.put('memory-evidence',evidence.id,{...evidence,revoked:true,version:evidence.version+1})}
  for(const fact of this.store.list<MemoryFact>('memory-fact'))if(fact.tenantId===r.tenantId&&fact.sources.some(s=>invalidEvidence.has(s.id))&&!this.supported(fact)&&['active','candidate','disputed'].includes(fact.state)){this.store.put('memory-version',fact.id+':'+fact.revision,fact);this.save({...fact,state:'revoked',revision:fact.revision+1})}
  this.invalidateDerived()
  if(changed){this.scopes.bump(entry.tenantId);this.queryChanged(entry.tenantId)}
  const {sourceId,...change}=e
  this.store.put('source-change-receipt',stableDigest([sourceId,e.id]),{fingerprint:stableDigest(change),status:changed?'applied':'stale',eventId:e.id,entryId:entry.id,invalidTriggerIds:[...invalid],at:r.at})
 }
 private suppressionRecords():MemorySuppression[]{
  return this.store.db.prepare("SELECT id,body FROM records WHERE kind='memory-suppression'").all().flatMap(row=>{const value=JSON.parse(String(row.body));if(value.scopeId)return [{...value,id:String(row.id)}];const fact=this.fact(value.id);if(!fact)return [];return [{id:String(row.id),factId:fact.id,scopeId:fact.scopeId,owner:fact.owner,subjectHash:'',contentHash:'',evidenceIds:fact.sources.map(s=>s.id),evidenceHashes:fact.sources.map(s=>suppressionHash(this.evidence(s.id)?.text??'')),dependencyIds:fact.dependencies?.map(d=>d.id)??[],revision:value.revision??1,active:value.active!==false,at:value.at}]})
 }
 suppressions(c:ScopeContext){this.scopes.assertCurrent(c);const manager=this.scopes.canManage(c);return this.suppressionRecords().filter(r=>r.active!==false&&r.scopeId===c.route.scopeId&&(manager||r.owner===c.actor)).map(r=>({id:r.id,revision:r.revision,at:r.at,factId:r.factId}))}
 topicSuppressed(scopeId:string,label:string){const hash=suppressionHash(label);return this.suppressionRecords().some(r=>r.active!==false&&r.scopeId===scopeId&&(r.contentHash===hash||r.subjectHash===suppressionHash('interest:'+label)||r.topicHashes?.includes(hash)))}
 evidence(id:string){return this.store.get<MemoryEvidence>('memory-evidence',id)}
 fact(id:string){return this.store.get<MemoryFact>('memory-fact',id)}
 private revision(actual:number,expected:number){if(actual!==expected)throw Error('Memory revision conflict')}
 capture(c:ScopeContext,ids:string[]):MemoryCapture{
  this.scopes.assertCurrent(c)
  return {tenantId:c.route.tenantId,scopeId:c.route.scopeId,generation:this.generation(c.route.scopeId),epoch:c.route.epoch,sourceVersions:ids.map(id=>{const e=this.evidence(id);if(!e||!this.canEvidence(e,c))throw Error('Evidence is outside current context');return {id,version:e.version}})}
 }
 private validCapture(c:ScopeContext,capture:MemoryCapture){
  this.scopes.assertCurrent(c)
  if(capture.tenantId!==c.route.tenantId||capture.scopeId!==c.route.scopeId||capture.epoch!==c.route.epoch||capture.generation!==this.generation(c.route.scopeId))throw Error('Extraction generation changed; discard stale output')
  for(const s of capture.sourceVersions){const e=this.evidence(s.id);if(!e||e.revoked||e.version!==s.version)throw Error('Extraction source changed')}
 }
 ingest(c:ScopeContext){
  this.scopes.assertCurrent(c)
  const key=stableDigest([c.route.tenantId,'trigger',c.trigger.id]),old=this.evidence(key)
  if(old)return old
  const cutoff=this.store.get<number>('memory-watermark',c.route.scopeId)??0
  const recordedAt=this.store.get<number>('memory-event-first-seen',c.trigger.id)??Math.max(Date.now(),(this.store.get<number>('memory-clock','last')??0)+1)
  this.store.put('memory-clock','last',recordedAt)
  this.store.put('memory-event-first-seen',c.trigger.id,recordedAt)
  const e:MemoryEvidence={id:key,tenantId:c.route.tenantId,scopeId:c.route.scopeId,entryId:c.route.entryId,sourceId:c.trigger.source,actor:c.actor,version:1,hash:stableDigest(c.trigger.text),text:recordedAt<=cutoff?'':c.trigger.text,locator:'trigger:'+c.trigger.id,occurredAt:c.trigger.at,capturedAt:recordedAt,revoked:recordedAt<=cutoff}
  this.store.put('memory-evidence',key,e);return e
 }
 private canEvidence(e:MemoryEvidence,c:ScopeContext){
  if(e.tenantId!==c.route.tenantId||e.revoked)return false
  const entry=this.scopes.binding(e.entryId)
  const cutoff=this.store.get<any>('source-entry-state',entry.id)?.historyCutoff??0
  return this.scopes.sourceActive(entry)&&e.entryId===c.route.entryId&&e.capturedAt>cutoff&&(!entry.privateActor||entry.privateActor===c.actor)
 }
 originalVisible(e:MemoryEvidence,c:ScopeContext){return this.canEvidence(e,c)}
 excludedOriginals(c:ScopeContext){
  const excluded=new Set<string>(), hashes=new Set<string>()
  const add=(id:string)=>{excluded.add(id);const parent=this.evidence(id)?.parentId;if(parent)excluded.add(parent)}
  // Confirmed facts and every revision, dispute or withdrawal stay on their governed projection path.
  const factSources=this.store.db.prepare(`SELECT DISTINCT json_extract(s.value,'$.id') AS id,json_extract(e.body,'$.parentId') AS parent
   FROM records f JOIN json_each(f.body,'$.sources') s LEFT JOIN records e ON e.kind='memory-evidence' AND e.id=json_extract(s.value,'$.id')
   WHERE f.kind IN ('memory-fact','memory-version') AND json_extract(f.body,'$.scopeId')=?`)
  for(const row of factSources.iterate(c.route.scopeId)){excluded.add(String(row.id));if(row.parent)excluded.add(String(row.parent))}
  for(const r of this.suppressionRecords())if(r.active!==false&&r.scopeId===c.route.scopeId){
   for(const id of r.evidenceIds??[])add(id)
   for(const hash of r.evidenceHashes??[])hashes.add(hash)
  }
  return (e:MemoryEvidence)=>excluded.has(e.id)||hashes.size>0&&hashes.has(suppressionHash(e.text))
 }
 private supported(f:MemoryFact,seen=new Set<string>()):boolean{
  if(seen.has(f.id))return false
  const next=new Set([...seen,f.id])
  if(f.dependencies?.some(d=>{const parent=this.fact(d.id);return !parent||parent.revision!==d.revision||parent.state!=='active'||parent.generation!==this.generation(parent.scopeId)||parent.expiresAt!==undefined&&parent.expiresAt<=Date.now()||!this.supported(parent,next)}))return false
  const sources=f.sources.map(s=>this.evidence(s.id)).filter((e):e is MemoryEvidence=>!!e&&!e.revoked&&f.sources.some(s=>s.id===e.id&&s.version===e.version))
  return f.relation==='joint'?sources.length===f.sources.length&&sources.length>0:sources.length>0
 }
 private visible(f:MemoryFact,c:ScopeContext,candidates=false,seen=new Set<string>()):boolean{
  if(seen.has(f.id))return false
  const next=new Set([...seen,f.id])
  if(f.dependencies?.some(d=>{const parent=this.fact(d.id);return !parent||parent.revision!==d.revision||!this.visible(parent,c,false,next)}))return false
  if(f.archived||f.tenantId!==c.route.tenantId||f.generation!==this.generation(f.scopeId)||f.expiresAt!==undefined&&f.expiresAt<=Date.now()||!['active',...(candidates?['candidate','disputed']:[])].includes(f.state)||!this.supported(f))return false
  if(f.visibility==='private'&&(f.owner!==c.actor||this.scopes.binding(c.route.entryId).privateActor!==c.actor))return false
  if(f.visibility==='task'){
   if(!f.ticketId)return false
   try{this.scopes.checkTask(f.ticketId,c);this.scopes.checkTaskEntry(this.scopes.ownership(f.ticketId)!,c.route.entryId,'result')}catch{return false}
  }
  if(f.entryId===c.route.entryId){
   const legal=f.sources.map(s=>this.evidence(s.id)!).filter(e=>e&&!e.revoked&&(this.canEvidence(e,c)||f.dependencies?.some(d=>this.fact(d.id)?.sources.some(s=>s.id===e.id&&s.version===e.version))))
   return f.relation==='joint'?legal.length===f.sources.length:legal.length>0
  }
  if(f.visibility==='private')return false
  const share=this.store.get<MemoryShare>('memory-share',stableDigest([f.id,c.route.entryId]))
  const audienceCutoff=this.store.get<any>('source-entry-state',c.route.entryId)?.historyCutoff??0
  return !!share?.active&&(share.publishedAt??1)>audienceCutoff&&share.revision===f.revision&&(share.expiresAt===undefined||share.expiresAt>Date.now())&&f.sources.every(s=>{const e=this.evidence(s.id);return e&&this.scopes.sourceActive(this.scopes.binding(e.entryId))})
 }
 query(c:ScopeContext,value:unknown):{items:MemoryProjection[];status:string;reason?:string;cursor?:string}{
  this.reconcile();this.scopes.assertCurrent(c);const x=memoryQuerySchema.parse(value)
  if(!this.scopes.scope(c.route.scopeId).memoryEnabled)return {items:[] as MemoryProjection[],status:'unavailable',reason:'Memory disabled',cursor:undefined as string|undefined}
  const signature=stableDigest([c.route.tenantId,c.route.entryId,c.actor,c.route.epoch,this.store.get<number>('memory-query-version',c.route.tenantId)??0,x.query,x.id,x.candidates]),offset=x.cursor?this.cursor(x.cursor,signature):0
  const allowed=this.store.list<MemoryFact>('memory-fact').filter(f=>(!x.id||f.id===x.id)&&this.visible(f,c,x.candidates))
  // Scope filtering precedes text retrieval. SQLite never returns inaccessible text or hit counts.
  let matched:MemoryFact[]=[],degraded=false
  const terms=x.query.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean)
  const visibleIds=new Set(allowed.map(f=>f.id))
  if(terms.length&&terms.every(t=>[...t].length>=3)){
   const ids=[...visibleIds]
   let hits:{id:unknown}[]=[]
   try{hits=ids.length?this.store.db.prepare('SELECT id FROM memory_search WHERE id IN ('+ids.map(()=>'?').join(',')+') AND memory_search MATCH ?').all(...ids,terms.map(t=>'"'+t.replaceAll('"','""')+'"').join(' AND ')) as {id:unknown}[]:[]}catch{degraded=true}
   const hitIds=new Set(hits.map(h=>String(h.id)).filter(id=>visibleIds.has(id)))
   matched=degraded?allowed.filter(f=>terms.every(t=>(f.subject+' '+f.content).toLocaleLowerCase().includes(t))):allowed.filter(f=>hitIds.has(f.id))
  }else matched=allowed.filter(f=>terms.every(t=>f.content.toLocaleLowerCase().includes(t)||f.subject.toLocaleLowerCase().includes(t)))
  matched.sort((a,b)=>b.createdAt-a.createdAt||a.id.localeCompare(b.id))
  const items=matched.slice(offset,offset+x.limit),more=offset+items.length<matched.length
  return {items:items.map(f=>({...f,freshness:this.freshness(f),access:{audienceEntry:c.route.entryId,sourceEntry:f.entryId,mode:f.entryId===c.route.entryId?'origin':'published_revision',revision:f.revision,...(f.entryId===c.route.entryId?{}:{shareId:stableDigest([f.id,c.route.entryId])})},sources:f.sources.map(s=>({id:s.id,version:s.version,locator:this.evidence(s.id)?.locator}))})),status:degraded?'partial':more?'truncated':'complete',...(degraded?{reason:'Search index unavailable; authorized local text fallback used'}:{}),...(more?{cursor:Buffer.from(JSON.stringify({signature,offset:offset+items.length})).toString('base64url')}:{})}
 }
 /** Management display only: never add live task data to model memory context. */
 taskRecord(f:MemoryFact,c:ScopeContext):MemoryProjection['taskRecord']{
  if(!f.ticketId)return
  try{
   if(!this.visible(f,c,true))return
   this.scopes.checkTask(f.ticketId,c)
   this.scopes.checkTaskEntry(this.scopes.ownership(f.ticketId)!,c.route.entryId,'result')
   const ticket=this.store.tickets.get(f.ticketId),updated=Date.parse(ticket?.updatedAt??'')
   if(!ticket||!Number.isFinite(updated))return
   const state=ticket.ended?.outcome??'open'
   if(!['open','completed','merged','closed','dropped','stopped'].includes(state))return
   return {state,updatedAt:ticket.updatedAt,newerThanMemory:updated>f.createdAt}
  }catch{return}
 }
 private freshness(f:MemoryFact):MemoryProjection['freshness']{
  const observations=f.sources.map(ref=>{const e=this.evidence(ref.id)!,source=this.scopes.config.sources.find(s=>s.id===e.sourceId),trigger=e.locator.startsWith('trigger:')?this.store.triggers.get(e.locator.slice(8)):undefined,key=e.sourceId+':'+trigger?.meta.messageId
   if(source?.kind==='local')return {status:'verified' as const,checkedAt:e.capturedAt,capturedAt:e.capturedAt}
   const check=this.store.get<any>('source-freshness',key),observed=this.store.get<any>('source-message-observation',key),checkedAt=check?.checkedAt??observed?.checkedAt
   return {status:check?.status==='unavailable'?'unavailable' as const:!checkedAt?'unverified' as const:Date.now()-checkedAt>(source?.feishu?.historyCheckSeconds??60)*2000?'stale' as const:'verified' as const,checkedAt,capturedAt:e.capturedAt}
  })
  const status=observations.some(s=>s.status==='unavailable')?'unavailable':observations.some(s=>s.status==='unverified')?'unverified':observations.some(s=>s.status==='stale')?'stale':'verified'
  return {status,capturedAt:Math.min(...observations.map(s=>s.capturedAt)),...(observations.every(s=>s.checkedAt!==undefined)?{checkedAt:Math.min(...observations.map(s=>s.checkedAt!))}:{}),sourceVersions:f.sources}
 }
 private cursor(value:string,signature:string){const c=JSON.parse(Buffer.from(value,'base64url').toString());if(c.signature!==signature||!Number.isSafeInteger(c.offset)||c.offset<0)throw Error('Query cursor expired or scope changed');return c.offset as number}
 command(c:ScopeContext,value:unknown,operator=false){
  const x=memoryCommandSchema.parse(value);this.reconcile();this.scopes.assertCurrent(c)
  if(!this.scopes.scope(c.route.scopeId).memoryEnabled&&!['clear','forget','unshare','source.delete','history.delete'].includes(x.action))throw Error('Memory disabled')
  const key=stableDigest([c.route.tenantId,c.actor,x.operationId]),fingerprint=stableDigest(x)
  return this.store.atomic(()=>{
   const old=this.store.get<{fingerprint:string;result:any;fact?:{id:string;revision:number}}>('memory-receipt',key)
   if(old){if(old.fingerprint!==fingerprint)throw Error('operationId reused with different content');if(old.fact){const f=this.fact(old.fact.id);return f&&f.revision===old.fact.revision&&this.visible(f,c,true)?f:{...old.fact,outcome:'completed',available:false}}return old.result}
   let result=this.apply(c,x,operator);this.invalidateDerived(['forget','clear','history.delete','source.delete'].includes(x.action));this.onMutation?.()
   if(result&&typeof result==='object'&&'content' in result&&'id' in result)result=this.fact(String(result.id))??result
   const fact=result&&typeof result==='object'&&'content' in result&&'id' in result&&'revision' in result?{id:result.id,revision:result.revision}:undefined
   this.store.put('memory-receipt',key,{fingerprint,...(fact?{fact}:{result})});return result
  })
 }
 private apply(c:ScopeContext,x:z.infer<typeof memoryCommandSchema>,operator:boolean):unknown{
  const manager=this.scopes.canManage(c)
  if(x.action==='suppression.remove'){
   const record=this.suppressionRecords().find(r=>r.id===x.id)
   if(!record||record.scopeId!==c.route.scopeId||record.owner!==c.actor&&!manager)throw Error('Suppression is outside authority')
   if(!operator&&!manager)throw Error('Explicit authorized suppression removal required')
   this.revision(record.revision,x.expectedRevision);this.revoke(c,{action:'suppression.remove',id:record.id,generation:this.generation(c.route.scopeId)});return {id:record.id,active:false}
  }
  if(x.action==='history.delete'){
   if(!manager)throw Error('History deletion requires a scope manager')
   this.revision(this.generation(c.route.scopeId),x.expectedRevision)
   const r=this.revoke(c,{action:'history.delete',generation:this.generation(c.route.scopeId)+1})
   return {status:'stopped_using',cleanupId:r.cleanup!.id,conversationHistory:'processing',external:'not_managed'}
  }
  if(x.action==='clear'){
   if(!manager)throw Error('Memory clear requires a scope manager')
   this.revision(this.generation(c.route.scopeId),x.expectedRevision)
   this.revoke(c,{action:'clear',generation:this.generation(c.route.scopeId)+1});return {status:'stopped_using',generation:this.generation(c.route.scopeId),localMemory:'verified',conversationHistory:'retained',external:'not_managed'}
  }
  if(x.action==='source.delete'){
   const e=this.evidence(x.id);if(!e||!this.canEvidence(e,c)||e.scopeId!==c.route.scopeId||(!manager&&e.actor!==c.actor))throw Error('Source deletion is outside authority')
   this.revision(e.version,x.expectedRevision);const r=this.revoke(c,{action:'source.delete',id:e.id,generation:this.generation(c.route.scopeId)});return {status:'stopped_using',localMemory:'verified',cleanupId:r.cleanup!.id,conversationHistory:'processing',external:'not_managed'}
  }
  if(x.action==='remember'){
   if(x.category&&!operator)throw Error('Memory classification requires an explicit operator')
   assertNoMemorySecret(x.content);assertNoMemorySecret(x.subject)
   if(x.learning){assertNoMemorySecret(x.learning.condition);if(x.learning.quote)assertNoMemorySecret(x.learning.quote)}
   const capture=x.capture??this.capture(c,x.sourceIds);this.validCapture(c,capture)
   if(x.sourceIds.some(id=>!capture.sourceVersions.some(s=>s.id===id)))throw Error('Uncaptured extraction input')
   const parents=x.derivedFrom.map(id=>{const p=this.fact(id);if(!p||!this.visible(p,c))throw Error('Derived memory dependency unavailable');return p})
   if(!x.sourceIds.length&&!parents.length)throw Error('Memory needs direct evidence or an explicit fact dependency')
   const old=x.id?this.fact(x.id):undefined
   const reaches=(id:string,seen=new Set<string>()):boolean=>{if(id===old?.id)return true;if(seen.has(id))return false;seen.add(id);return !!this.fact(id)?.dependencies?.some(d=>reaches(d.id,seen))}
   if(parents.some(p=>reaches(p.id)))throw Error('Memory dependency cycle')
   if(old&&!this.visible(old,c,true))throw Error('Fact unavailable')
   if(old&&(old.owner!==c.actor&&!manager||old.scopeId!==c.route.scopeId))throw Error('Fact update is outside authority')
   this.revision(old?.revision??0,x.expectedRevision)
   if(x.visibility==='private'&&this.scopes.binding(c.route.entryId).privateActor!==c.actor)throw Error('Private facts require a private entry')
   if(x.visibility==='task'){if(!x.ticketId)throw Error('Task required');this.scopes.checkTask(x.ticketId,c,true)}
   if(!x.candidate&&!operator)throw Error('Automatic extraction can only propose a candidate')
   const sources=[...new Map([...capture.sourceVersions.filter(s=>x.sourceIds.includes(s.id)),...parents.flatMap(p=>p.sources)].map(s=>[s.id,s])).values()]
   const blocked=this.suppressionRecords().find(r=>r.active!==false&&r.scopeId===c.route.scopeId&&(r.subjectHash===suppressionHash(x.subject)||r.contentHash===suppressionHash(x.content)||r.topicHashes?.includes(suppressionHash(x.content))||(!old||x.candidate)&&sources.some(s=>r.evidenceIds?.includes(s.id)||r.evidenceHashes?.includes(suppressionHash(this.evidence(s.id)?.text??'')))||parents.some(p=>r.factId===p.id||r.dependencyIds?.includes(p.id))))
   if(blocked||(this.store.get<any>('memory-suppression',stableDigest([c.route.scopeId,c.actor,x.subject]))?.active!==false&&this.store.get('memory-suppression',stableDigest([c.route.scopeId,c.actor,x.subject]))))throw Error('Fact was forgotten; explicit suppression removal is required')
   const replaces=x.replaces??(old&&x.candidate?[{id:old.id,revision:old.revision}]:undefined)
   if(replaces?.some(ref=>parents.some(p=>this.dependsOn(p,new Set([ref.id])))))throw Error('Replacement cannot depend on a target it supersedes')
   if(replaces?.length&&!x.candidate)throw Error('Replacement proposals require confirmation')
   for(const ref of replaces??[]){const target=this.fact(ref.id);if(!target||!this.visible(target,c)||target.scopeId!==c.route.scopeId||target.entryId!==c.route.entryId||target.owner!==c.actor&&!manager||target.revision!==ref.revision)throw Error('Replacement target changed or is outside authority')}
   if(!operator&&x.origin&&x.origin!=='extracted'&&x.origin!=='consolidated')throw Error('Automatic memory cannot claim human origin')
   const proposed=!!old&&x.candidate
   const fact:MemoryFact={id:proposed?'memory-'+randomUUID():old?.id??'memory-'+randomUUID(),revision:proposed?1:(old?.revision??0)+1,tenantId:c.route.tenantId,scopeId:c.route.scopeId,subject:x.subject,content:x.content,state:x.candidate?'candidate':'active',sources,dependencies:parents.map(p=>({id:p.id,revision:p.revision})),relation:x.relation,visibility:x.visibility,owner:old?.owner??c.actor,entryId:c.route.entryId,ticketId:x.ticketId,expiresAt:x.expiresAt,generation:capture.generation,createdAt:Date.now(),kind:x.kind,category:x.category??old?.category,importance:x.importance,origin:x.origin??(operator?'manual':'extracted'),protected:operator&&!x.candidate,replaces,proposalAction:x.proposalAction,topicAliases:x.topicAliases,learning:x.learning}
   if(old&&!proposed)this.store.put('memory-version',old.id+':'+old.revision,{...old,state:'superseded'})
   this.save(fact);return fact
  }
  const fact=this.fact(x.id)
  const forgettingOwned=!!fact&&x.action==='forget'&&fact.entryId===c.route.entryId&&fact.generation===this.generation(c.route.scopeId)
  if(!fact||(!this.visible(fact,c,true)&&!forgettingOwned)||fact.scopeId!==c.route.scopeId)throw Error('Fact unavailable')
  if(fact.visibility==='private'?fact.owner!==c.actor:!manager&&fact.owner!==c.actor)throw Error('Fact change is outside authority')
  this.revision(fact.revision,x.expectedRevision)
  if(x.action==='confirm'){
   if(!operator&&!manager)throw Error('Confirmation requires an explicit authorized action')
   if(!['candidate','disputed'].includes(fact.state))throw Error('Fact is not awaiting confirmation')
   for(const ref of fact.replaces??[]){const target=this.fact(ref.id);if(!target||!this.visible(target,c)||target.revision!==ref.revision||target.owner!==c.actor&&!manager)throw Error('Replacement target changed; review a fresh proposal')}
   if(this.dependsOn(fact,new Set((fact.replaces??[]).map(ref=>ref.id))))throw Error('Replacement cannot depend on a target it supersedes')
   if(fact.proposalAction==='forget'){
    if(fact.replaces?.length!==1)throw Error('Deletion proposal requires one target')
    this.revoke(c,{action:'forget',id:fact.replaces[0]!.id,generation:this.generation(fact.scopeId)})
    this.revoke(c,{action:'forget',id:fact.id,generation:this.generation(fact.scopeId)});return {id:fact.id,status:'stopped_using'}
   }
   for(const ref of fact.replaces??[]){const target=this.fact(ref.id)!;this.store.put('memory-version',target.id+':'+target.revision,target);this.save({...target,state:'superseded',revision:target.revision+1})}
   const next={...fact,state:'active' as const,protected:true,revision:fact.revision+1};this.store.put('memory-version',fact.id+':'+fact.revision,fact);this.save(next);return next
  }
  if(x.action==='exception.revoke'){
   if(!operator||fact.owner!==c.actor||fact.entryId!==c.route.entryId||fact.state!=='active'||!isPreferenceException(fact))throw Error('Preference exception unavailable')
   this.store.put('memory-version',fact.id+':'+fact.revision,fact)
   this.save({...fact,archived:true,exceptionRevoked:true,revision:fact.revision+1})
   return {id:fact.id,revision:fact.revision+1,revoked:true}
  }
  if(x.action==='forget'){this.revoke(c,{action:'forget',id:fact.id,generation:this.generation(fact.scopeId)});return {status:'stopped_using',localMemory:'verified',conversationHistory:'retained',external:'not_managed'}}
  if(!manager||fact.visibility==='private')throw Error('Publishing requires the group data manager; private memory is not group knowledge')
  const target=this.scopes.binding(x.targetEntry)
  if(target.tenantId!==fact.tenantId||!this.scopes.sourceActive(target))throw Error('Sharing target is outside tenant or unavailable')
  if(x.action==='unshare'){this.revoke(c,{action:'unshare',id:fact.id,targetEntry:target.id,generation:this.generation(fact.scopeId)});return {active:false}}
  if(fact.state!=='active')throw Error('Only confirmed facts may be published')
  const audience={...c,route:{...c.route,entryId:target.id}}
  if(fact.dependencies?.some(d=>{const parent=this.fact(d.id);return !parent||!this.visible(parent,audience)}))throw Error('Derived memory cannot publish beyond dependency permissions')
  const share:MemoryShare={id:stableDigest([fact.id,target.id]),factId:fact.id,revision:fact.revision,targetEntry:target.id,active:true,expiresAt:x.expiresAt,publishedAt:Date.now()}
  this.store.put('memory-share',share.id,share);this.queryChanged(fact.tenantId);return share
 }
 /** Host learning uses the same versioned replacement transaction as confirmation. */
 acceptLearning(c:ScopeContext,fact:MemoryFact){
  const accepted=this.command(c,{action:'confirm',operationId:'learn:'+fact.id,id:fact.id,expectedRevision:fact.revision},true) as MemoryFact|{id:string;status:string}
  if(!('revision' in accepted))return accepted
  const next={...accepted,protected:false};this.save(next);return next
 }
 private dependsOn(fact:MemoryFact,targets:Set<string>,seen=new Set<string>()):boolean{if(targets.has(fact.id))return true;if(seen.has(fact.id))return false;seen.add(fact.id);return !!fact.dependencies?.some(ref=>{const parent=this.fact(ref.id);return !!parent&&this.dependsOn(parent,targets,seen)})}
 private invalidateDerived(wipe=false){
  let changed=true
  while(changed){changed=false;for(const f of this.store.list<MemoryFact>('memory-fact'))if(f.dependencies?.length&&['active','candidate','disputed'].includes(f.state)&&!this.supported(f)){this.store.put('memory-version',f.id+':'+f.revision,wipe?{...f,subject:'',content:'',learning:undefined,state:'tombstoned'}:f);this.save({...f,...(wipe?{subject:'',content:'',learning:undefined}:{}),state:'revoked',revision:f.revision+1});changed=true}}
 }
 private queryChanged(tenantId:string){this.store.put('memory-query-version',tenantId,(this.store.get<number>('memory-query-version',tenantId)??0)+1)}
 private save(f:MemoryFact){this.queryChanged(f.tenantId);this.store.put('memory-fact',f.id,f);this.store.db.prepare('DELETE FROM memory_search WHERE id=?').run(f.id);if(f.state==='active'&&!f.archived)this.store.db.prepare('INSERT INTO memory_search(id,body) VALUES(?,?)').run(f.id,f.subject+' '+f.content)}
 private revoke(c:ScopeContext,input:Pick<Revocation,'action'|'generation'>&Partial<Pick<Revocation,'id'|'targetEntry'>>){
  const previous=this.ledger().at(-1)
  const at=Math.max(Date.now(),(this.store.get<number>('memory-clock','last')??0)+1)
  const cleanup=['history.delete','source.delete'].includes(input.action)?planHistory(this.store,this.stateDir,c.route.scopeId,'cleanup-'+randomUUID(),at,input.action==='source.delete'?input.id:undefined):undefined
  const forgotten=input.action==='forget'&&input.id?this.fact(input.id):undefined
  const suppression:MemorySuppression|undefined=forgotten?{id:stableDigest(['suppression',forgotten.id]),factId:forgotten.id,scopeId:forgotten.scopeId,owner:forgotten.owner,subjectHash:suppressionHash(forgotten.subject),contentHash:suppressionHash(forgotten.content),evidenceIds:forgotten.sources.map(s=>s.id),evidenceHashes:forgotten.sources.map(s=>suppressionHash(this.evidence(s.id)?.text??'')),dependencyIds:forgotten.dependencies?.map(d=>d.id)??[],...(forgotten.kind==='interest'?{topicHashes:[forgotten.content,...forgotten.topicAliases??[]].map(suppressionHash)}:{}),active:true,revision:1,at}:undefined
  const body={seq:(previous?.seq??0)+1,previous:previous?.hash??'',tenantId:c.route.tenantId,scopeId:c.route.scopeId,...input,at,...(suppression?{suppression}:{}),...(cleanup?{cleanup}:{})},r={...body,hash:stableDigest(body)}
  this.appendRevocation(r)
  this.applyRevocation(r)
  return r
 }
 private appendRevocation(r:Revocation){this.appendRevocations([r])}
 private appendRevocations(rows:Revocation[]){const path=join(this.stateDir,'memory-revocations.jsonl');appendFileSync(path,rows.map(r=>JSON.stringify(r)+'\n').join(''),{mode:0o600});const fd=openSync(path,'r');try{fsyncSync(fd)}finally{closeSync(fd)}}
 /** Observation cannot apply a revocation ledger that has not been reconciled. */
 assertReconciled(){
  const rows=this.ledger(),last=rows.at(-1),head=this.store.get<{seq:number;hash:string}>('memory-revocation-head','current')
  if((last?.seq??0)!==(head?.seq??0)||(last?.hash??'')!==(head?.hash??''))throw Error('Memory reconciliation is required')
 }
 readOnly<T>(read:()=>T):T {
  this.assertReconciled();this.readOnlyDepth++
  try{const value=read();this.assertReconciled();return value}finally{this.readOnlyDepth--}
 }
 reconcile(){
  if(this.readOnlyDepth){this.assertReconciled();return}
  const rows=this.ledger(),head=this.store.get<{seq:number;hash:string}>('memory-revocation-head','current')
  if(head&&!rows.some(r=>r.seq===head.seq&&r.hash===head.hash))throw Error('Latest memory revocation ledger is required before restoring service')
  const pending=rows.slice(head?.seq??0)
  if(!pending.length)return
  const repaired=new Map<string,number>()
  for(const r of pending)if(r.scopeRepairOf){
   const prior=rows.find(row=>row.hash===r.scopeRepairOf)
   if(!prior?.cleanup||!r.cleanup||prior.seq>=r.seq||prior.cleanup.id!==r.cleanup.id||prior.scopeId!==r.scopeId||prior.tenantId!==r.tenantId||
      !needsHistoryScopeReview(prior.cleanup)||needsHistoryScopeReview(r.cleanup))throw Error('Invalid history scope amendment')
   repaired.set(r.cleanup.id,prior.seq)
  }
  this.store.atomic(()=>{for(const r of pending){
   if(r.cleanup&&r.seq<=(repaired.get(r.cleanup.id)??0)&&needsHistoryScopeReview(r.cleanup))continue
   this.applyRevocation(r)
  }})
 }
 retractRoppo(owner:string,changes:Retraction[]){
  if(!changes.length)return
  this.reconcile()
  const previous=this.ledger().at(-1),scopeId='@chat:'+stableDigest(owner)
  const body={seq:(previous?.seq??0)+1,previous:previous?.hash??'',tenantId:scopeId,scopeId,
   at:Date.now(),generation:0,action:'roppo.retract' as const,roppo:changes}
  const event={...body,hash:stableDigest(body)}
  this.appendRevocation(event)
  this.applyRevocation(event)
 }
 private applyRevocation(r:Revocation){
  if(r.action==='roppo.retract'){
   if(!r.roppo?.length)throw Error('Missing Roppo revocation')
   applyRetractions(this.store,r.roppo,r.seq)
   this.store.put('memory-revocation-head','current',{seq:r.seq,hash:r.hash})
   return
  }
  if(r.suppression)this.store.put('memory-suppression',r.suppression.id,r.suppression)
  if(r.action==='suppression.remove'){const old=this.store.get<MemorySuppression>('memory-suppression',r.id!);if(old)this.store.put('memory-suppression',r.id!,{...old,active:false,revision:(old.revision??1)+1});this.store.put('memory-revocation-head','current',{seq:r.seq,hash:r.hash});return}
  if(r.action==='source.change'){this.applySourceChange(r);this.store.put('memory-revocation-head','current',{seq:r.seq,hash:r.hash});return}
  if(r.action==='history.extend'){if(r.cleanup){if(r.scopeRepairOf)this.store.requireHistoryScopeRepairSchema();applyPersonalReset(this.store,r.cleanup);this.cleanup.apply(r.cleanup,!!r.scopeRepairOf);}this.store.put('memory-revocation-head','current',{seq:r.seq,hash:r.hash});return}
  if(r.action==='clear'||r.action==='history.delete'){
   this.store.put('memory-clock','last',r.at)
   this.store.put('memory-generation',r.scopeId,Math.max(r.generation,this.generation(r.scopeId)));this.store.put('memory-watermark',r.scopeId,r.at)
  }
  if(r.action==='unshare'){
   const key=stableDigest([r.id,r.targetEntry]),share=this.store.get<MemoryShare>('memory-share',key)
   if(share)this.store.put('memory-share',key,{...share,active:false})
  }
  if(r.action==='source.delete'){
   for(const e of this.store.list<MemoryEvidence>('memory-evidence'))if(e.id===r.id||e.parentId===r.id)this.store.put('memory-evidence',e.id,{...e,revoked:true,text:'',version:e.version+1})
  }
  for(const fact of this.store.list<MemoryFact>('memory-fact')){
   if(fact.tenantId!==r.tenantId)continue
   const wipe=r.action==='forget'&&fact.id===r.id||['clear','history.delete'].includes(r.action)&&fact.scopeId===r.scopeId&&fact.generation<r.generation
   const lost=r.action==='source.delete'&&fact.sources.some(s=>s.id===r.id)&&!this.supported(fact)
   if(wipe||lost){
    this.save({...fact,subject:'',content:'',learning:undefined,topicAliases:[],state:wipe?'tombstoned':'revoked',revision:fact.revision+1})
    for(const v of this.store.list<MemoryFact>('memory-version'))if(v.id===fact.id)this.store.put('memory-version',v.id+':'+v.revision,{...v,subject:'',content:'',learning:undefined,topicAliases:[],state:'tombstoned'})
    if(r.action==='forget'&&!r.suppression)this.store.put('memory-suppression',stableDigest([fact.scopeId,fact.owner,fact.subject]),{id:fact.id,at:r.at})
   }
  }
  if(['clear','history.delete'].includes(r.action))for(const e of this.store.list<MemoryEvidence>('memory-evidence'))if(e.scopeId===r.scopeId&&e.capturedAt<=r.at)this.store.put('memory-evidence',e.id,{...e,text:'',revoked:true,version:e.version+1})
  this.invalidateDerived(['forget','clear','history.delete','source.delete'].includes(r.action))
  if(r.cleanup)this.cleanup.apply(r.cleanup)
  this.scopes.bump(r.tenantId);this.store.put('memory-revocation-head','current',{seq:r.seq,hash:r.hash})
 }
 build(c:ScopeContext,input:unknown,backend:string,inputBudget?:number,originalMode:'include'|'omit'='include'):{input:string;manifest:ContextManifest}{
  this.scopes.assertCurrent(c);const s=this.scopes.scope(c.route.scopeId),required=JSON.stringify(input)
  const max=Math.min(inputBudget??s.contextBytes,s.contextBytes)
  if(Buffer.byteLength(required)>max)throw Error('Current request exceeds context budget; shorten it before retrying')
  const retrieval=this.recall?.(c,c.trigger.text.slice(0,200))??this.query(c,{query:c.trigger.text.slice(0,200),limit:20}),items=retrieval.items
  // Explicitly referenced or recent facts remain discoverable when the whole request is not a useful search phrase.
  const candidates=this.recall?items:items.length?items:this.query(c,{limit:20}).items
  let learning=this.learning?.(c)
  if(inputBudget&&protocolBytes({...input as object,memory:{facts:[],learning,status:'partial'}})>max)learning=undefined
  const facts:typeof candidates=[];let rendered=JSON.stringify({...input as object,memory:{facts,learning,status:'complete'}}),truncated=false
  for(const fact of candidates){const next=JSON.stringify({...input as object,memory:{facts:[...facts,fact],learning,status:'complete'}});if(Buffer.byteLength(next)>max-1024){truncated=true;continue}facts.push(fact);rendered=next}
  const outline=renderMemory(facts.map(f=>({id:f.id,kind:f.kind??'fact',content:(f.learning?('['+(f.learning.inferred&&!f.protected?'Tentative; ':'')+(f.learning.discussion?'This discussion; ':'')+(f.learning.condition||'This entry')+'] '):'')+f.content})))
  rendered=JSON.stringify({...input as object,memory:{facts,learning,status:retrieval.status==='partial'?'partial':truncated?'truncated':'complete',...(retrieval.reason?{reason:retrieval.reason}:{})}})
  const withOutline=JSON.stringify({...JSON.parse(rendered),memory:{...JSON.parse(rendered).memory,outline}})
  if(Buffer.byteLength(withOutline)<=max)rendered=withOutline
  const personalization=this.personalization?.(c,facts)
  if(personalization){
   const enriched=JSON.stringify({...JSON.parse(rendered),memory:{...JSON.parse(rendered).memory,personalization}})
   if(Buffer.byteLength(enriched)<=max)rendered=enriched
  }
  const originals:OriginalRef[]=[]
  const quoted:OriginalQuote[]=[]
  for(const quote of originalMode==='include' ? this.recallOriginals?.(c,c.trigger.text.slice(0,512))??[] : []){
   const envelope=JSON.parse(rendered)
   envelope.memory.originals=[...quoted,quote]
   const next=JSON.stringify(envelope)
   if(Buffer.byteLength(next)>max){truncated=true;continue}
   rendered=next;quoted.push(quote)
   if(!originals.some(r=>r.id===quote.id))originals.push({id:quote.id,version:quote.version})
  }
  // Project only already budgeted facts. Keep the original retrieval order,
  // evidence versions and permission checks, even when the extra view won't fit.
  const suggestions:WorkingSuggestion[]=facts.filter(f=>f.origin==='experience'&&f.state==='active'&&f.entryId===c.route.entryId&&
    !!f.learning?.quote&&f.freshness.status!=='unavailable'&&f.freshness.status!=='stale').slice(0,3)
    .map(f=>({id:f.id,revision:f.revision,observedAt:new Date(f.createdAt).toISOString(),
      when:f.learning!.condition||'This entry',method:f.content,evidence:{from:'verification_record',excerpt:f.learning!.quote!}}))
  if(suggestions.length){
   const envelope=JSON.parse(rendered)
   envelope.memory.optionalExperience=suggestions
   const extended=JSON.stringify(envelope)
   if(Buffer.byteLength(extended)<=max)rendered=extended
  }
  if(Buffer.byteLength(rendered)>max)throw Error('Context budget is insufficient for the request envelope')
  const manifest:ContextManifest={id:'context-'+randomUUID(),triggerId:c.trigger.id,actor:c.actor,tenantId:c.route.tenantId,scopeId:s.id,entryId:c.route.entryId,routerId:s.routerId,epoch:c.route.epoch,generation:this.generation(s.id),facts:facts.map(f=>({id:f.id,revision:f.revision})),evidence:facts.flatMap(f=>f.sources.map(e=>({id:e.id,version:e.version}))),taskOwners:c.route.taskId?[{id:c.route.taskId,epoch:c.route.ownerEpoch!,dataRevision:this.scopes.ownership(c.route.taskId)?.dataRevision??1}]:[],bytes:Buffer.byteLength(rendered),truncated,retrieval:{status:retrieval.status,...(retrieval.reason?{reason:retrieval.reason}:{})},at:Date.now(),backend,sessionKey:stableDigest([s.routerId,c.route.entryId,c.route.discussion,c.route.epoch,backend])}
  if(originals.length){manifest.originals=originals;manifest.discussion=c.route.discussion}
  this.store.put('context-manifest',manifest.id,manifest);return {input:rendered,manifest}
 }
 bindInputs(c:ScopeContext,manifest:ContextManifest,ids:string[]){
  for(const id of new Set(ids)){
   const trigger=this.store.triggers.get(id)
   if(!trigger)throw Error('Context input unavailable')
   this.scopes.assertTrigger(trigger)
   const input=this.scopes.context(trigger,c.route.discussion)
   if(!input||input.route.entryId!==c.route.entryId||input.route.scopeId!==c.route.scopeId)throw Error('Context input is outside this entry')
   const e=this.ingest(input)
   if(!this.canEvidence(e,c))throw Error('Context input revoked')
   manifest.inputEvidence??=[]
   const previous=manifest.inputEvidence.find(ref=>ref.id===e.id)
   if(previous&&previous.version!==e.version)throw Error('Context input changed')
   if(!previous)manifest.inputEvidence.push({id:e.id,version:e.version})
  }
  this.store.put('context-manifest',manifest.id,manifest)
 }
 inherit(target:ContextManifest,source:ContextManifest){
  this.validate(source);this.validate(target)
  if(['tenantId','scopeId','entryId','routerId','epoch','generation'].some(k=>(target as any)[k]!==(source as any)[k]))throw Error('Context dependencies belong to another scope or entry')
  const merge=<T>(left:T[],right:T[],key:(x:T)=>string)=>{
   const result=[...left]
   for(const item of right){const old=result.find(x=>key(x)===key(item));if(old&&stableDigest(old)!==stableDigest(item))throw Error('Context dependency changed');if(!old)result.push(item)}
   return result
  }
  target.facts=merge(target.facts,source.facts,x=>x.id)
  target.evidence=merge(target.evidence,source.evidence,x=>x.id)
  target.inputEvidence=merge(target.inputEvidence??[],source.inputEvidence??[],x=>x.id)
  if(source.originals?.length){
   if(target.actor!==source.actor||(target.discussion??this.store.get<{discussion:string}>('router-route',target.triggerId)?.discussion)!==source.discussion)throw Error('Original memory audience changed')
   target.discussion=source.discussion
   target.originals=merge(target.originals??[],source.originals,x=>x.id)
  }
  target.knowledge=merge(target.knowledge??[],source.knowledge??[],x=>x.documentId)
  target.taskOwners=merge(target.taskOwners,source.taskOwners,x=>x.id)
  this.validate(target);this.store.put('context-manifest',target.id,target)
 }
 validate(manifest:ContextManifest,maintenance=false){
  this.reconcile()
  if(manifest.epoch!==this.scopes.epoch(manifest.tenantId)||manifest.generation!==this.generation(manifest.scopeId)||!this.scopes.sourceActive(this.scopes.binding(manifest.entryId)))throw Error('Context expired')
  const trigger=this.store.triggers.get(manifest.triggerId)
  if(!trigger)throw Error('Context source unavailable')
  this.scopes.assertTrigger(trigger)
  const context:ScopeContext={trigger,actor:manifest.actor,route:{triggerId:trigger.id,discussion:manifest.discussion??trigger.source+':'+trigger.threads[0]!.id,entryId:manifest.entryId,tenantId:manifest.tenantId,scopeId:manifest.scopeId,routerId:manifest.routerId,epoch:manifest.epoch,bindingRevision:this.scopes.binding(manifest.entryId).revision}}
  if(manifest.originals?.length){if(!this.validateOriginals)throw Error('Original memory validator unavailable');this.validateOriginals(context,manifest.originals)}
  this.validateUse?.(context,manifest.facts,maintenance)
  this.validateKnowledge?.(context,manifest.knowledge??[])
  for(const ref of manifest.inputEvidence??[]){
   const e=this.evidence(ref.id),entry=e&&this.scopes.binding(e.entryId)
   if(!e||e.revoked||e.version!==ref.version||e.tenantId!==manifest.tenantId||!entry||!this.scopes.sourceActive(entry)||e.capturedAt<=(this.store.get<any>('source-entry-state',entry.id)?.historyCutoff??0))throw Error('Context input expired')
   const input=e.locator.startsWith('trigger:')&&this.store.triggers.get(e.locator.slice(8))
   if(!input)throw Error('Context input unavailable')
   this.scopes.assertTrigger(input)
  }
  for(const ref of manifest.facts){const f=this.fact(ref.id);if(!f||!this.visible(f,context)||f.revision!==ref.revision||f.state!=='active'||f.expiresAt!==undefined&&f.expiresAt<=Date.now()||!this.supported(f))throw Error('Context fact expired')}
  for(const t of manifest.taskOwners){const owner=this.scopes.ownership(t.id);if(!owner||owner.ownerEpoch!==t.epoch||owner.routerId!==manifest.routerId)throw Error('Task owner changed');if((owner.dataRevision??1)!==(t.dataRevision??1))throw Error('Task input changed');this.scopes.checkTaskEntry(owner,manifest.entryId,'context');this.scopes.checkTaskEntry(owner,manifest.entryId,'result')}
 }
 /** A Worker can retain an earlier observation of a sibling in the same private Chat.
  * The observation never grants access to the sibling's new input or its effects.
  * Every original dependency (including ownership and result access) is still checked.
  */
 workerSnapshot(ticketId:string,manifest:ContextManifest):ContextManifest{
  try{this.validate(manifest);return manifest}catch(error){
   if(!(error instanceof Error)||error.message!=='Task input changed')throw error
  }
  const chat=this.store.get<{conversationId:string}>('chat-run',manifest.triggerId)
  const entry=this.scopes.binding(manifest.entryId),worker=this.scopes.ownership(ticketId)
  if(!chat||!worker||!entry.scopeId.startsWith('@chat:')||entry.privateActor!==manifest.actor||
   worker.originEntry!==entry.id||worker.scopeId!==manifest.scopeId||entry.scopeId!==manifest.scopeId)throw Error('Task input changed')
  const discussion=entry.sourceId+':chat:'+chat.conversationId
  if(worker.discussion!==discussion)throw Error('Task input changed')
  const taskOwners=manifest.taskOwners.map(ref=>{
   const owner=this.scopes.ownership(ref.id),revision=owner?.dataRevision??1
   if(ref.id===ticketId||revision<=(ref.dataRevision??1))return ref
   const route=this.store.get<{entryId:string;discussion:string;parentTrigger:string}>('task-routing',ref.id)
   if(!owner||owner.originEntry!==entry.id||owner.scopeId!==manifest.scopeId||owner.discussion!==discussion||
    route?.entryId!==entry.id||route.discussion!==discussion)return ref
   const followup=this.store.get<{conversationId:string;cancelled?:boolean;cancelRequested?:boolean}>('chat-run',route.parentTrigger)
   const trigger=this.store.triggers.get(route.parentTrigger)
   if(followup?.conversationId!==chat.conversationId||followup.cancelled||followup.cancelRequested||
    !trigger?.human||this.scopes.actor(trigger)!==manifest.actor)return ref
   this.scopes.assertTrigger(trigger)
   return {...ref,dataRevision:revision}
  })
  const current={...manifest,taskOwners}
  this.validate(current)
  return current
 }
 /** A same-entry follow-up advances this ticket's input revision while its Worker is running. */
 validateWorkerTurn(ticketId:string,started:ContextManifest){
  const saved=this.store.get<{manifest:ContextManifest}>('task-context',ticketId)?.manifest
  const original=started.taskOwners.find(t=>t.id===ticketId),current=saved?.taskOwners.find(t=>t.id===ticketId)
  if(!original||!current||original.dataRevision===current.dataRevision){this.workerSnapshot(ticketId,started);return false}
  if(!saved||saved.id!==started.id||saved.entryId!==started.entryId||saved.actor!==started.actor||current.epoch!==original.epoch)throw Error('Task context changed during execution')
  this.workerSnapshot(ticketId,saved)
  this.workerSnapshot(ticketId,{...started,taskOwners:started.taskOwners.map(t=>t.id===ticketId?{...t,dataRevision:current.dataRevision}:t)})
  return true
 }
 moveTaskContext(ticketId:string,c:ScopeContext){
  const previous=this.store.get<{manifest:ContextManifest}>('task-context',ticketId)
  if(!previous)return
  const owner=this.scopes.ownership(ticketId)!
  const manifest={...previous.manifest,taskOwners:[...previous.manifest.taskOwners.filter(t=>t.id!==ticketId),{id:ticketId,epoch:owner.ownerEpoch,dataRevision:owner.dataRevision??1}],triggerId:c.trigger.id,actor:c.actor,entryId:c.route.entryId,scopeId:c.route.scopeId,routerId:c.route.routerId,epoch:c.route.epoch,generation:this.generation(c.route.scopeId)}
  this.store.put('task-context',ticketId,{manifest:this.workerSnapshot(ticketId,manifest)})
  // Update stored Worker checkpoints within the same input transaction. Router turns
  // and delivery manifests keep their original revision fences.
  if(!c.trigger.human||!c.route.scopeId.startsWith('@chat:'))return
  const peers=this.store.db.prepare(`SELECT id,body FROM records WHERE kind='task-context' AND id!=?
   AND json_extract(body,'$.manifest.entryId')=? AND EXISTS
   (SELECT 1 FROM json_each(body,'$.manifest.taskOwners') WHERE json_extract(value,'$.id')=?)`).all(ticketId,c.route.entryId,ticketId)
  for(const row of peers){
   const id=String(row.id),saved=JSON.parse(String(row.body)) as {manifest:ContextManifest}
   try{
    const current=this.workerSnapshot(id,saved.manifest)
    if(current!==saved.manifest)this.store.put('task-context',id,{...saved,manifest:current})
   }catch{/* The execution fence will hold independently invalid Worker contexts. */}
  }
 }
 async tool(c:ScopeContext,args:unknown){
  const x=z.object({action:z.enum(['query','inspect','propose']),query:z.string().max(memoryCapacity.queryCharacters).optional(),limit:z.number().int().min(1).max(resourcePage.maxItems).optional(),id:id.optional(),subject:id.optional(),content:z.string().max(memoryCapacity.noteCharacters).optional(),operationId:id.optional()}).strict().parse(args)
  if(x.action!=='propose')return this.query(c,{query:x.query,id:x.id,limit:x.limit})
  const e=this.ingest(c)
  return this.command(c,{action:'remember',operationId:x.operationId,expectedRevision:0,subject:x.subject,content:x.content,sourceIds:[e.id],candidate:true})
 }
}
