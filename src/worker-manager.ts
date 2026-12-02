import {missedChatWorkerInput} from './chat-worker-steering.ts'
import {askAtCheckpoint,authorizedQuestion,recordInquiry} from './worker-inquiry.ts'
import {workerPoolDefault,messageCharacters} from './execution-limits.ts'
import {connectorResourceAccess} from './connector-resource-access.ts'
import {assignmentSpecSchema,previewTaskAssignment} from './task-assignment-contract.ts'
import {checkWorkerAdmission} from './backend-admission.ts'
import {businessDecision,answerBusinessDecision} from './business-decisions.ts'
import {handedOffFiles} from './chat-file-handoff.ts'
import {chatWorkerInputsSchema,type ChatWorkerInput} from './chat-retained-artifacts.ts'
import {z} from 'zod'
import {taskView,allowNewTaskInputs,type TaskContinuation} from './task-context.ts'
import type {ScopeContext} from './router-scope.ts'
import type {ContextManifest} from './router-memory.ts'
import type {Runtime} from './runtime.ts'
import {canContinueRepositoryTask} from './repository-source.ts'
import {workerProfiles} from './worker-pool.ts'
import {workerProfileSchema} from './backend-config.ts'
import {configuredWorkerBackends,workerConnectionCatalog} from './worker-catalog.ts'
import type {Run} from './store.ts'
import type {Trigger} from './vendor/dsh-core/index.ts'
import {bodyDigest} from './sources.ts'
import type {ToolSpec} from './model.ts'
const actions=['list','inspect','create','clone','configure','set_prompt','preview_assign','assign','send','pause','resume','cancel','retire','destroy','result','migrate','rebuild'] as const
const ordinaryWorkerCommand=z.object({
 title:z.string().trim().min(1).max(100).optional().describe('On assign, a short task title in the user’s language for the task list. Put detailed Worker instructions in text.'),
 action:z.enum(actions),assignment:assignmentSpecSchema.optional(),requestId:z.string().min(1).max(200).optional(),revision:z.number().int().min(0).optional(),id:z.string().optional(),from:z.string().optional(),profile:workerProfileSchema.optional().describe('Full Worker profile for create; backend is a connection ID returned by list.'),patch:workerProfileSchema.partial().optional().describe('Fields to change for configure, or overrides for clone. Omitted fields are retained.'),unset:z.array(z.string()).optional().describe('Optional profile fields to remove so connection defaults apply. Cannot remove id or backend.'),prompt:z.string().max(messageCharacters).optional(),text:z.string().min(1).max(messageCharacters).optional(),discussion:z.string().min(1).max(300).optional(),ticketId:z.string().optional(),additionalTo:z.string().min(1).optional().describe('On assign, identifies the earlier private Chat ticket when a fresh human message requests an additional deliverable outside its mandate. Use the same Worker and include the project location and new acceptance criteria in text.'),expectReply:z.boolean().optional().describe('On send, ask this Worker to answer the current Chat message.'),questionId:z.string().min(1).max(1000).optional(),decisionVersion:z.string().regex(/^[a-f0-9]{64}$/).optional(),acceptance:z.string().max(64_000).optional(),inputFiles:chatWorkerInputsSchema.optional(),cancelRunning:z.boolean().optional(),workspaceReviewed:z.boolean().optional(),waitMs:z.number().int().min(0).max(30_000).optional()}).strict()
export const workerCommandSchema=ordinaryWorkerCommand.extend({includeSuppliedSource:z.literal(true).optional()})
export const managementSpecs:ToolSpec[]=[{type:'function',name:'worker_manage',description:'Assign with action, id, text, revision and requestId, inspect a task by ticketId or a Worker by id, and list if IDs or revision are missing. Use the Worker management revision supplied in the current task index, or read list for the current revision, allowed connections, options, tools and per-Worker permissions. Create or configure Workers directly within this task and its policy. Prefer one Worker owning the task end to end. Mutations require the latest revision and a stable requestId. create uses profile. clone uses from, a new id and optional patch; Personal Chat owners may manage shared Workers; external scope managers must clone shared Workers before changing them. Deleting a Worker removes its current contact, while retaining historical messages. configure uses id and patch. When the user asks you to contact an existing Worker and bring back its answer, use send with expectReply=true. For a one-way clarification within the existing mandate omit expectReply. A send never expands the mandate. Use assign with additionalTo and the owning Worker for a separate additional deliverable. If the user explicitly revises an active goal for one combined delivery, use router_goal start with supersedes and all required criteria. A shared project keeps its existing files. Do not ask the human to repeat the request. When send answers a pending business question, pass its current attention.id as questionId. Include the decisionVersion returned by inspect for a versioned question. This binds the human follow-up once to that question, not an execution permission. Use assign to delegate work. In private Chat, pass inputFiles with the known file IDs or exact declared retained workspace paths from the original task. The Worker receives read-only copies. Supply these with the assignment instead of delegating a retrieval task. In private Chat, you and successor Workers can read chat-operations/<ticket-id> directly for actual tool results, even if the task report failed. Inspect/result return actual state and workspaceInputs for declared files in the original task, including drafts awaiting review. Pass those references unchanged to assign when the user asks to work from the retained workspace. A blocked send cannot resume its goal. Use router_goal resume for one requested goal or resume_many for several. pause stops future scheduling; retire drains existing work; destroy requires cancelRunning for active tasks. Backend/model changes apply to new tasks; migrate hands an idle task to the new backend. rebuild prepares a budget or permission-held task. Permission rebuild requires a scope manager, fresh text and workspaceReviewed=true after reviewing retained artifacts. It quarantines old text and starts a new session on the same task/backend/workspace; it runs only after a new authorized follow-up.',inputSchema:z.toJSONSchema(ordinaryWorkerCommand,{target:'draft-7',io:'input'})}]

export interface RouterContext {discussion:string;singleChatInput?:boolean;trigger?:Trigger;scoped?:ScopeContext;manifest?:ContextManifest;
 suppliedSource?:(workerId:string)=>string|undefined; scopedBrief?:boolean
 onDispatch?:(kind:'assign'|'send'|'running',ticketId:string)=>void}
export interface Delegation {ticketId:string;workerId:string;discussion:string;source:string;actor:string;parentTrigger?:string;mode:'client'|'host';reviewResult?:true;sourceFromChat?:true;scopedBrief?:true;additionalTo?:string;inputFiles?:ChatWorkerInput[]}
export class WorkerManager {
 private inFlight=new Set<string>()
 constructor(private host:Runtime){}
 /** Observe the original native thread without granting the Worker a public
  * reply channel or making task completion depend on an Issue being closed. */
 restoreSubscriptions(){
  for(const original of this.host.store.list<Delegation>('worker-assignment')){
   const owner=this.host.taskAuthority(original.ticketId),ticket=this.host.store.tickets.get(original.ticketId)
   if(original.sourceFromChat||original.scopedBrief||owner?.mode!=='host'||!owner.parentTrigger||!ticket||ticket.ended||
      this.host.store.get('chat-run',owner.parentTrigger))continue
   try{
    this.host.routerIngress.authority(owner.parentTrigger,owner.discussion)
    const trigger=this.host.store.triggers.get(owner.parentTrigger)!,source=this.host.sources.get(owner.source)
    for(const ref of trigger.threads)if(ref.source===owner.source&&(!source?.validThread||source.validThread(ref.id)))this.host.engine.followForContext(ticket.id,ref)
   }catch{/* Revoked or held tasks must not acquire subscriptions during recovery. */}
  }
 }
 private runs(id:string){return this.host.store.list<Run>('run').filter(r=>r.workerId===id)}
 private continuationBlock(ticketId:string,context?:RouterContext){
  const goal=this.host.goals.continuationHold(ticketId,context?.scoped)
  if(!goal)return
  const availableInputs='id' in goal?handedOffFiles(this.host,ticketId).map(({relativePath,bytes,sha256})=>({relativePath,bytes,sha256})):[]
  return {status:'goal_blocked' as const,ticketId,goal,availableInputs,
   nextAction:'Use router_goal resume with the current goal revision when authorized. For several goals use resume_many. The follow-up is not queued.'}
 }
 private tasks(id:string){return this.host.store.list<Delegation>('worker-assignment').filter(a=>a.workerId===id&& !this.host.store.tickets.get(a.ticketId)?.ended)}
 private active(id:string){return this.runs(id).filter(r=>['starting','running','background','human','delivering','merging'].includes(r.phase))}
 private policy(context?:RouterContext){
  const declared=this.host.config.execution.management,personal=this.host.chat.personalManagement(context),scope=context?.scoped&&this.host.scopes.scope(context.scoped.route.scopeId)
  const backends=Object.keys(configuredWorkerBackends(this.host.config)).filter(id=>(personal||!declared?.backends||declared.backends.includes(id))&&(!scope||scope.backendIds.includes(id)))
  return {enabled:declared?.enabled??false,maxWorkers:declared?.maxWorkers??workerPoolDefault,backends,connectionScope:personal?'personal_chat':'configured_policy'}
 }
 private shared(id:string,context?:RouterContext){return !!context?.scoped&&this.host.store.list<any>('management-scope').some(s=>s.id!==context.scoped!.route.scopeId&&s.workerIds.includes(id))}
 list(context?:RouterContext){
  const c=context?.scoped,policy=this.policy(context),personal=this.host.chat.personalManagement(context),canManage=policy.enabled&&(!c||this.host.scopes.canManage(c))
  const allowed=(ticketId:string)=>{try{if(c)this.host.scopes.checkTask(ticketId,c);else if(context)this.checkContext(this.host.store.get<Delegation>('worker-assignment',ticketId),context);return true}catch{return false}}
  const github=personal?this.host.github.taskConnection():undefined
  const workers=workerProfiles(this.host.config).filter(w=>!c||this.host.scopes.scope(c.route.scopeId).workerIds.includes(w.id)).map(w=>{
   const shared=this.shared(w.id,context),connectionAllowed=policy.backends.includes(w.backend)
   return {...w,status:this.active(w.id).some(r=>allowed(r.ticketId))?'running':w.state??'idle',active:this.active(w.id).filter(r=>allowed(r.ticketId)).map(r=>r.ticketId),tasks:this.tasks(w.id).filter(t=>allowed(t.ticketId)).map(t=>t.ticketId),
    canConfigure:canManage&&(!shared||personal),canDestroy:canManage&&(!shared||personal),canAssign:policy.enabled&&connectionAllowed&&(!w.state||w.state==='enabled'),shared,
    ...(shared?{configurationNote:personal?'Profile changes apply to every scope sharing this Worker. Existing task sessions are retained.':'Clone this Worker with a new id before configuring it; other scopes share the original.'}:{}),
    ...(!connectionAllowed?{assignmentBlocker:'connection_not_allowed'}:{})}
  })
  return {revision:this.host.settings.current().revision,policy,workers,canCreate:canManage&&workerProfiles(this.host.config).length<policy.maxWorkers,
   connections:workerConnectionCatalog(this.host.config,policy.backends),
   tools:this.host.availableWorkerSpecs({
    githubConnector:github?.state==='ready',
    workspaceFiles:!!context?.trigger&&this.host.chat.hasContext({triggerId:context.trigger.id}),
    workspaceWrite:!!context?.trigger&&this.host.sources.get(context.trigger.source)?.config.sandbox==='workspace-write'
   }).filter(t=>t.name!=='superagent_artifact').map(t=>t.name),
   toolConnections:this.host.toolConnections.configured().filter(t=>t.enabled&&(!c||this.host.chat.personalManagement(context)||workers.some(w=>(w.toolConnections??this.host.config.backends[w.backend]?.defaults?.toolConnections)?.includes(t.id)))),
   environment:{...(github?{github}:{}),sandboxDriver:this.host.config.work.sandboxDriver,network:this.host.config.work.network,browserEnabled:this.host.config.browser.enabled}}
 }

 validateSettings(patch:unknown){
  const next=(patch as any)?.execution?.workers
  if(Array.isArray(next))for(const w of next)if(w&&this.host.store.get('retired-worker',w.id)&&!workerProfiles(this.host.config).some(current=>current.id===w.id))throw Error('Retired Worker identity cannot be reused')
  if(next&&next.length>workerProfiles(this.host.config).length&&next.length>((patch as any).execution.management?.maxWorkers??this.host.config.execution.management?.maxWorkers??workerPoolDefault))throw Error('Worker limit reached; increase execution.management.maxWorkers before adding Workers')
  if(next)for(const w of workerProfiles(this.host.config))if(!next.some((n:any)=>n.id===w.id)&&this.tasks(w.id).length)throw Error('Worker '+w.id+' still owns tasks; retire or cancel before removing it')
 }
 private checkContext(a:Delegation|undefined,c?:RouterContext,mutate=false,allowHeld=false){
  if(c?.scoped){if(!a)throw Error('Task unavailable');this.host.scopes.checkTask(a.ticketId,c.scoped,mutate,allowHeld);if(!mutate)this.host.scopes.checkTaskEntry(this.host.scopes.ownership(a.ticketId)!,c.scoped.route.entryId,'result',allowHeld);if(!allowHeld){const anchor=this.host.store.get<TaskContinuation>('task-continuation',a.ticketId);if(anchor)this.host.routerIngress.authority(anchor.triggerId,anchor.discussion);else if(a.parentTrigger)this.host.routerIngress.authority(a.parentTrigger,a.discussion);const saved=this.host.store.get<{manifest:ContextManifest}>('task-context',a.ticketId);if(saved)this.host.memory.validate(saved.manifest)}return}
  if(c&&(!a||a.discussion!==c.discussion||c.trigger&&(a.source!==c.trigger.source||a.actor!==c.trigger.actor.id)))throw Error('Task is outside this Router discussion')
  if(c&&a?.mode==='host'&&a.parentTrigger)this.host.routerIngress.authority(a.parentTrigger,a.discussion)
 }
 async call(value:unknown,context?:RouterContext):Promise<any>{return this.callNow(value,context)}
 sendImmediate(value:unknown,context:RouterContext):any {
  if(workerCommandSchema.parse(value).action!=='send')throw Error('Only synchronous follow-ups are allowed')
  return this.callNow(value,context)
 }
 private callNow(value:unknown,context?:RouterContext):any{
  const input=workerCommandSchema.parse(value),host=this.host
  if(input.includeSuppliedSource&&(input.action!=='assign'||!context?.singleChatInput||!context.suppliedSource||!host.chat.personalManagement(context)))throw Error('Source transfer requires a current authorized private Chat assignment')
  if(input.inputFiles&&(input.action!=='assign'||!context?.trigger?.human||!host.chat.personalManagement(context)))
   throw Error('File inputs require an authorized assignment from the current private Chat')
  if(input.expectReply&&(input.action!=='send'||input.questionId||!context?.trigger?.human||!host.chat.personalManagement(context)||!host.store.get('chat-run',context.trigger.id)))
   throw Error('An inquiry needs a human Chat follow-up to an existing task')
  if(input.decisionVersion&&!input.questionId)throw Error('decisionVersion requires questionId')
  if(input.questionId!==undefined){
   if(input.action!=='send')throw Error('questionId is only valid for send')
   if(!context?.trigger?.human||context.trigger.meta.delegatedBy)throw Error('Question answer requires a human follow-up')
   const stored=host.store.triggers.get(context.trigger.id)
   if(!stored||bodyDigest(stored)!==bodyDigest(context.trigger))throw Error('Question answer requires a recorded human follow-up')
   const answered=host.store.get<any>('question-answer',bodyDigest([input.ticketId,input.questionId]))
   if(answered&&answered.triggerId!==context.trigger.id)throw Error('Question is no longer pending')
  }
  const mandate=context?.trigger?host.routerIngress.authority(context.trigger.id,context.discussion):undefined
  const continuation=context?.trigger&&host.routerIngress.get(context.trigger.id)?.assessment
  if(continuation?.action==='attach'&&(input.action==='assign'||input.action==='send'&&input.ticketId!==continuation.targetTicketId))throw Error('The admitted continuation must use its existing target task')
  if(mandate?.strength==='inferred'&&!['list','inspect','result','assign','send'].includes(input.action))throw Error('Inferred work cannot change Worker configuration or stop tasks')
  if(input.assignment && input.action!=='preview_assign')throw Error('Assignment preview fields require preview_assign')
  if(input.action==='list')return this.list(context)
  if(input.action==='preview_assign'){
   if(!input.id)throw Error('Select a Worker')
   const preview=previewTaskAssignment(host,input.id,context??{discussion:input.discussion??'operator'},input.assignment)
   const source=host.sources.get(preview.authority.source)?.config
   return {...preview,platformCapabilities:source?{sourceId:source.id,revision:host.settings.current().revision,
    local:{events:source.enabled&&source.capabilities.events,replies:source.enabled&&source.capabilities.replies,history:connectorResourceAccess(source,'history'),files:connectorResourceAccess(source,'files')},
    mcp:{selectedConnections:preview.effective.connections,requiresSeparateToolAuthorization:true as const},providerVerified:false as const}:null}
  }
  if(input.action==='inspect'||input.action==='result')return (async()=>{
   if(input.ticketId){
    const id=input.ticketId,assignment=host.store.get<Delegation>('worker-assignment',id)
    this.checkContext(assignment,context)
    const until=Date.now()+(input.waitMs??0)
    while(Date.now()<until){
     const task=host.store.tickets.get(id)
     if(!task||task.ended||['blocked','failed'].includes(task.assignments.at(-1)?.report?.state??''))break
     await new Promise(resolve=>setTimeout(resolve,Math.min(100,until-Date.now())))
    }
    this.checkContext(assignment,context)
    const raw=host.store.tickets.get(id)
    if(!raw)throw Error('Unknown task')
    const ticket=taskView(host.store,raw),continuation=this.continuationBlock(id,context)
    const workspaceInputs=context?.trigger?.human&&host.chat.personalManagement(context)?host.chat.retained.workspaceInputs(context.trigger.id,id):[]
    return {assignment,...(context?.trigger&&assignment?.discussion===context.discussion&&host.chat.personalManagement(context)?{operations:'chat-operations/'+id}:{}),...(continuation?{continuation}:{}),...(workspaceInputs.length?{workspaceInputs}:{}),run:host.store.get('run',id),report:ticket.assignments.at(-1)?.report,
     attention:ticket.attention,businessDecision:ticket.attention?businessDecision(host,ticket.attention.id):undefined,ended:ticket.ended}
   }
   const w=this.list(context).workers.find(w=>w.id===input.id);if(!w)throw Error('Unknown Worker');return w
  })()
  if(context?.scoped&&!['assign','send'].includes(input.action)&&!host.scopes.canManage(context.scoped))throw Error('Worker configuration requires a scope manager')
  if(input.additionalTo){
   if(input.action!=='assign'||!context?.singleChatInput||!context.trigger?.human||
      context.trigger.meta.delegatedBy||!host.chat.personalManagement(context)||mandate?.strength!=='explicit')
    throw Error('Additional work requires a fresh explicit private Chat request')
   const previous=host.store.get<Delegation>('worker-assignment',input.additionalTo)
   if(!previous||previous.mode!=='host'||previous.discussion!==context.discussion||previous.workerId!==input.id||
      previous.actor!==context.trigger.actor.id||previous.source!==context.trigger.source)
    throw Error('Choose the owning Worker and a task from this Chat')
   const current=host.store.triggers.get(context.trigger.id)
   const original=host.store.tickets.get(input.additionalTo)
   const parent=original&&host.store.triggers.get(original.origin.triggerId)?.meta.parentTrigger
   type MessageOrder={role:string;conversationId:string;runId:string;sequence:number}
   const earlier=typeof parent==='string'&&host.store.get<MessageOrder>('chat-message','user:'+parent)
   const later=current&&host.store.get<MessageOrder>('chat-message','user:'+current.id)
   if(!current||bodyDigest(current)!==bodyDigest(context.trigger)||!earlier||!later||earlier.role!=='user'||later.role!=='user'||
      earlier.runId!==parent||later.runId!==current.id||earlier.conversationId!==later.conversationId||!(later.sequence>earlier.sequence))
    throw Error('Additional work must come from a subsequent recorded human message')
   this.checkContext(previous,context,true)
  }
  const policy=this.policy(context)
  if(!policy.enabled)throw Error('Router Worker management is disabled in execution.management')
  if(input.revision===undefined||!input.requestId)throw Error('Mutation requires revision and requestId')
  const key=bodyDigest([context?.discussion??'operator',input.requestId]),fingerprint=bodyDigest(input),receipt=host.store.get<any>('worker-command',key)
  if(receipt){
   if(receipt.fingerprint!==fingerprint)throw Error('requestId reused with different content')
   if(receipt.status==='completed'){
    const result=receipt.result
    if(['worker_input_read','worker_input_missed'].includes(result.status)&&result.triggerId!==context?.trigger?.id)
     throw Error('This clarification receipt belongs to a different Chat message')
    if(input.additionalTo&&result.parentTrigger!==context?.trigger?.id)throw Error('This additional task belongs to a different Chat message')
    if(input.expectReply&&(result.status==='recorded_status'?result.triggerId:host.store.get<{triggerId:string}>('worker-inquiry','router-followup:'+key)?.triggerId)!==context?.trigger?.id)
     throw Error('This inquiry belongs to a different Chat message')
    if(context?.scoped){
     if(result?.ticketId){
      const held=input.action==='rebuild'&&host.scopes.ownership(result.ticketId)?.state==='held'
      this.checkContext(host.store.get<Delegation>('worker-assignment',result.ticketId),context,false,held)
     }
     if(input.id&&!host.scopes.scope(context.scoped.route.scopeId).workerIds.includes(input.id)&&
      !(input.action==='destroy'&&host.store.get('retired-worker',input.id)&&
       (host.chat.personalManagement(context)||receipt.scopeId===context.scoped.route.scopeId)))throw Error('Worker receipt is outside this scope')
    }
    if(input.action==='send'&&!input.questionId&&result?.status==='queued'){
     const blocked=this.continuationBlock(result.ticketId,context)
     if(blocked)return {...blocked,nextAction:'This input is already recorded. Resume the existing goal to consume it once.'}
    }
    return result
   }
   if(this.inFlight.has(key))throw Error('Operation is still running')
   if(!['cancel','destroy'].includes(input.action))throw Error('Previous operation outcome requires reconciliation')
  }
  if(!receipt&&input.revision!==host.settings.current().revision)throw Error('Settings conflict; read current revision')
  let profiles=workerProfiles(host.config).map(w=>structuredClone(w))
  const worker=profiles.find(w=>w.id===input.id)
  if(context?.scoped&&!['create','clone'].includes(input.action)){const scope=host.scopes.scope(context.scoped.route.scopeId);if(input.id&&!scope.workerIds.includes(input.id))throw Error('Worker is outside this scope');if(input.id&&!['assign','send','cancel','migrate'].includes(input.action)&&this.shared(input.id,context)&&!host.chat.personalManagement(context))throw Error('Shared Worker configuration requires the platform operator; clone it before configuring a private Worker')}
  if(receipt?.expected&&JSON.stringify(worker)!==JSON.stringify(receipt.expected))throw Error('Worker changed after this operation began; inspect it and use a new request')
  const save=()=>host.updateSettings(host.settings.current().revision,{execution:{...host.config.execution,workers:profiles}})
  const verifyBackend=(backend:string)=>{if(!policy.backends.includes(backend))throw Error('Backend is outside Router management policy')}
  const complete=(result:any)=>{
   host.store.put('worker-command',key,{fingerprint,status:'completed',scopeId:context?.scoped?.route.scopeId,result})
   if((input.action==='assign'||input.action==='send')&&result.status==='queued'&&result.ticketId)
    context?.onDispatch?.(input.action,result.ticketId)
   if(input.action==='send'&&result.status==='worker_input_read')context?.onDispatch?.('send',result.ticketId)
   if(input.action==='send'&&result.status==='already_running')context?.onDispatch?.('running',result.ticketId)
   return result
  }
  if(['create','clone','configure','set_prompt','pause','resume','retire'].includes(input.action))return host.store.atomic(()=>{
   if(input.action==='create'||input.action==='clone'){
    const base=input.action==='clone'?profiles.find(w=>w.id===input.from):undefined
    if(input.action==='clone'&&(!base||context?.scoped&&!host.scopes.scope(context.scoped.route.scopeId).workerIds.includes(base.id)))throw Error('Unknown Worker template')
    const candidate=workerProfileSchema.parse(input.profile??{...base,...(base?{state:'enabled'}:{}),...input.patch,id:input.id})
    if(profiles.some(w=>w.id===candidate.id))throw Error('Duplicate Worker id')
    if(profiles.length>=policy.maxWorkers)throw Error('Worker limit reached')
    if(host.store.get('retired-worker',candidate.id))throw Error('Retired Worker identity cannot be reused')
    if(candidate.nativeTool)throw Error('Grant native CLI tools to the new Worker in Agent team settings')
    verifyBackend(candidate.backend);profiles.push(candidate);if(context?.scoped)host.scopes.addWorker(context.scoped.route.scopeId,candidate.id)
   }else{
    if(!worker)throw Error('Unknown Worker')
    let candidate:any={...worker,...(input.action==='configure'?input.patch:{})}
    if(input.action==='configure')for(const k of input.unset??[]){if(['id','backend'].includes(k))throw Error('Cannot unset Worker identity');delete candidate[k]}
    if(candidate.id!==worker.id)throw Error('Cannot rename Worker identity')
    if(input.action==='set_prompt'){if(input.prompt===undefined)throw Error('prompt required');candidate.prompt=input.prompt}
    if(['pause','resume','retire'].includes(input.action))candidate.state=input.action==='pause'?'paused':input.action==='retire'?'retiring':'enabled'
    candidate=workerProfileSchema.parse(candidate);verifyBackend(candidate.backend)
    if(candidate.nativeTool&&(candidate.nativeTool!==worker.nativeTool||candidate.backend!==worker.backend))throw Error('Change native CLI grants in Agent team settings')
    profiles=profiles.map(w=>w.id===worker.id?candidate:w)
   }
   const saved=save();return complete({revision:saved.revision,applied:true,effective:'next activation; backend/model changes require migration for existing tasks',worker:profiles.find(w=>w.id===(input.profile?.id??input.id))})
  })
  if(input.action==='assign')return host.store.atomic(()=>{
   if(!worker||worker.state&&worker.state!=='enabled')throw Error('Select an enabled Worker')
   verifyBackend(worker.backend)
   checkWorkerAdmission(host.config,worker.backend,worker)
   const supplied=input.includeSuppliedSource?context!.suppliedSource!(worker.id):undefined
   if(input.includeSuppliedSource&&!supplied)throw Error('This Worker has no current source grant')
   const text=[input.text,supplied].filter(Boolean).join('\n\n')
   if(!text||text.length>messageCharacters)throw Error('Task text is missing or too long')
   const discussion=context?.discussion??input.discussion;if(!discussion)throw Error('Router discussion required')
   const source=context?.trigger?host.sources.get(context.trigger.source)?.config:host.config.sources.find(s=>s.kind==='local'&&s.enabled)
   if(!source)throw Error('Local operator source required')
   const actor=context?.trigger?.actor.id??source.allowedActors[0]!
   if(input.inputFiles)host.chat.retained.validateWorkerInputs(context!.trigger!.id,input.inputFiles)
   const id='delegation:'+key,thread='delegation:'+key
   const origin=context?.trigger??host.sources.get(source.id)!.trigger({id,thread,text,addressed:true},actor)
   const trigger:Trigger={...origin,id,threads:[{source:source.id,id:thread}],at:new Date().toISOString(),text:(supplied||context?.scopedBrief)?text:origin.text,meta:{...origin.meta,delegatedBy:'router',parentTrigger:context?.trigger?.id??null},channel:{source:source.id,thread,address:{routerInbox:discussion}}}
   if(context?.trigger)host.store.put('router-delegation',id,{parentTrigger:context.trigger.id,discussion})
   host.engine.receive(trigger)
   const decision=host.engine.decide(id,{kind:'accept',title:input.title??text.slice(0,100),scope:text+(input.acceptance?'\nAcceptance: '+input.acceptance:''),reason:'Router delegation within admitted scope',rules:mandate?.basis.rules??[]})
   if(!decision.ticketId)throw Error('Delegation was not accepted')
   const assignment:Delegation={ticketId:decision.ticketId,workerId:worker.id,discussion,source:source.id,actor,...(supplied?{sourceFromChat:true as const}:{}),...(context?.scopedBrief?{scopedBrief:true as const}:{}),parentTrigger:context?.trigger?.id,mode:context?.trigger?'host':'client',...(input.additionalTo?{additionalTo:input.additionalTo}:{}),...(context?.singleChatInput?{reviewResult:true}:{})}
   if(input.inputFiles)assignment.inputFiles=input.inputFiles
   if(assignment.reviewResult)host.store.requireChatResultReviewSchema()
   host.store.put('worker-assignment',decision.ticketId,assignment)
   if(context?.trigger&&!host.store.get('chat-run',context.trigger.id)&&!assignment.sourceFromChat&&!assignment.scopedBrief)for(const ref of origin.threads)if(ref.source===source.id)host.engine.followForContext(decision.ticketId,ref)
   if(context?.scoped){const owner=host.scopes.own(decision.ticketId,context.scoped,worker.backend);if(context.manifest)host.store.put('task-context',decision.ticketId,{manifest:{...context.manifest,taskOwners:[...context.manifest.taskOwners,{id:decision.ticketId,epoch:owner.ownerEpoch,dataRevision:owner.dataRevision??1}]}})}
   if(context?.trigger)host.chat.delegated(key,context.trigger.id,decision.ticketId,worker.id,(input.text??text)+(input.acceptance?'\n'+input.acceptance:''),true)
   return complete({...assignment,status:'queued',revision:host.settings.current().revision})
  })
  if(input.action==='send'&&!input.questionId&&!input.expectReply&&context?.singleChatInput&&context.trigger?.human&&input.ticketId){
   const run=host.store.get<import('./chat.ts').ChatRun>('chat-run',context.trigger.id)
   if(run?.workerReceipt&&run.workerReceipt.ticketId!==input.ticketId)
    throw Error('This Chat clarification already selected a different ticket. Inspect its receipt before any further dispatch.')
   const target=run?.workerReceipt??run?.workerTargets?.find(t=>t.ticketId===input.ticketId)??(run&&host.chatSteering.parkedTarget(run,input.ticketId))
   if(!target&&host.chat.personalManagement(context)){
    const assignment=host.store.get<Delegation>('worker-assignment',input.ticketId)
    this.checkContext(assignment,context,true)
    const authority=host.taskAuthority(input.ticketId)
    if(!run||authority?.mode!=='host'||authority.discussion!==context.discussion||authority.actor!==context.trigger.actor.id||
      authority.source!==context.trigger.source||!authority.parentTrigger||host.store.get<import('./chat.ts').ChatRun>('chat-run',authority.parentTrigger)?.conversationId!==run.conversationId)
     throw Error('Choose an authorized task from this Chat')
    if(host.store.tickets.get(input.ticketId)?.ended)return complete({...missedChatWorkerInput,triggerId:run.id,revision:host.settings.current().revision})
   }
   if(run&&target&&(run.workerReceipt||host.chat.runningNudge(context)?.id!==target.ticketId)){
    return Promise.resolve(host.chatSteering.send(run,target)).then(result=>{
     return host.store.atomic(()=>complete({...result,triggerId:run.id,revision:host.settings.current().revision}))
    })
   }
  }
  if(input.action==='send')return host.store.atomic(()=>{
   if(!input.ticketId||!input.text)throw Error('Task and text required')
   const a=host.store.get<Delegation>('worker-assignment',input.ticketId);if(!a)throw Error('Unknown delegated task')
   const repositoryEvent=!!context?.scoped&&!!context.trigger&&!context.trigger.human&&continuation?.action==='attach'&&continuation.targetTicketId===input.ticketId&&canContinueRepositoryTask(host,context.trigger,input.ticketId)
   this.checkContext(a,context,!repositoryEvent)
   if(host.goals.taskCancelled(input.ticketId))throw Error('This task belongs to a cancelled goal. Start a new goal for new work.')
   const blocked=this.continuationBlock(input.ticketId,context)
   if(blocked&&!input.questionId)return blocked
   if(!input.expectReply&&!input.questionId&&context?.singleChatInput&&host.chat.runningNudge(context)?.id===input.ticketId)return complete({status:'already_running',ticketId:input.ticketId,workerId:a.workerId})
   if(repositoryEvent)host.scopes.checkTaskEntry(host.scopes.ownership(input.ticketId)!,context!.scoped!.route.entryId,'request')
   const ticket=host.store.tickets.get(input.ticketId)!,origin=host.store.triggers.get(ticket.origin.triggerId)!,previousInputs=ticket.inputs.map(i=>i.id)
   if(input.expectReply&&context?.trigger){
    const assigned=profiles.find(p=>p.id===a.workerId)
    const inquiry={id:'router-followup:'+key,ticketId:ticket.id,triggerId:context.trigger.id,discussion:context.discussion}
    if(!authorizedQuestion(host,inquiry))throw Error('The original Chat cannot receive a reply from this task')
    const result=askAtCheckpoint(host,inquiry,context.trigger,ticket,assigned??{id:a.workerId})
    if(result){
     if(result.status==='queued')host.chat.delegated(key,context.trigger.id,ticket.id,a.workerId,context.trigger.text)
     return complete({...result,revision:host.settings.current().revision})
    }
   }
   if(input.questionId!==undefined){
    const answerKey=bodyDigest([ticket.id,input.questionId])
    if(ticket.ended||ticket.attention?.id!==input.questionId||host.store.get('question-answer',answerKey))throw Error('Question is no longer pending')
    if(context!.trigger!.id===ticket.attention.triggerId||context!.trigger!.id===origin.id)throw Error('Question answer requires a human follow-up')
    const boundary=host.store.get<any>('question-answer-boundary',answerKey)
    const firstAdmission=host.store.db.prepare("SELECT MIN(seq) AS seq FROM audit WHERE json_extract(body,'$.type')='router.admission' AND json_extract(body,'$.triggerId')=?").get(context!.trigger!.id)?.seq
    const sourceTime=Date.parse(context!.trigger!.at)
    // The first admission, not a later re-admission, proves receipt order. Source
    // time also excludes delayed old messages. Equal timestamps fail closed.
    if(!boundary||boundary.ticketId!==ticket.id||boundary.questionId!==input.questionId||boundary.questionDigest!==bodyDigest(ticket.attention.question)||!Number.isSafeInteger(boundary.admissionSeq)||!Number.isSafeInteger(boundary.createdAt)||firstAdmission==null||Number(firstAdmission)<=boundary.admissionSeq||!Number.isFinite(sourceTime)||sourceTime<=boundary.createdAt)throw Error('Question answer must follow question creation; send a new reply')
    // Persist in the same transaction as attach and the command receipt. This records
    // a business reply only; native approvals and execution authority are unchanged.
    answerBusinessDecision(host,input.questionId,input.decisionVersion,context!.trigger!,input.text)
    host.store.put('question-answer',answerKey,{ticketId:ticket.id,questionId:input.questionId,assignmentId:ticket.assignments.at(-1)?.id,triggerId:context!.trigger!.id,actor:context!.trigger!.actor,requestId:input.requestId,answerDigest:bodyDigest(input.text),at:Date.now()})
   }
   if(context?.scoped){
    if(host.store.deliveries().some(d=>d.ticketId===input.ticketId&&!['sent','dropped'].includes(d.status)))throw Error('Reconcile pending task deliveries before changing the reply entry')
    // CI is evidence for the original task, not a new author or reply owner.
    if(!repositoryEvent){host.scopes.noteInput(input.ticketId,context.scoped,{preserveReplyRoute:input.expectReply});host.memory.moveTaskContext(input.ticketId,context.scoped)}
    if(context.manifest){
     const owner=host.scopes.ownership(input.ticketId)!;context.manifest.taskOwners=[...context.manifest.taskOwners.filter(t=>t.id!==input.ticketId),{id:input.ticketId,epoch:owner.ownerEpoch,dataRevision:owner.dataRevision??1}]
     const saved=host.store.get<{manifest:ContextManifest}>('task-context',input.ticketId)
     if(saved){host.memory.inherit(saved.manifest,context.manifest);host.store.put('task-context',input.ticketId,saved)}
     host.store.put('context-manifest',context.manifest.id,context.manifest)
    }
   }
   if(context?.trigger){
    if(context.trigger.human){
     if(context.trigger.id===origin.id||context.trigger.meta.delegatedBy)throw Error('A new user follow-up is required to resume completed work')
     // Preserve the user's original event, but attach an internal Router instruction to the Worker.
     // Attaching the external event directly would add its user-facing reply channel to the task.
     const followup:Trigger={...context.trigger,id:'router-followup:'+key,threads:origin.threads,channel:origin.channel,text:input.text,meta:{...context.trigger.meta,delegatedBy:'router',parentTrigger:context.trigger.id}}
     if(input.expectReply)recordInquiry(host,{id:followup.id,ticketId:input.ticketId,triggerId:context.trigger.id,discussion:context.discussion})
     host.store.triggers.save(followup)
     host.engine.attach(input.ticketId,followup.id,input.text)
    }
    else {if(ticket.ended)throw Error('A bot event cannot resume completed work');host.engine.note(input.ticketId,input.text)}
   }else{
    const followup=host.sources.get(a.source)!.trigger({id:'router-followup-'+key,thread:origin.threads[0]!.id,text:input.text,addressed:true},a.actor)
    followup.channel=origin.channel
    host.engine.receive(followup)
   }
   if(context?.trigger&&!context.scoped&&!input.expectReply)host.store.put('worker-assignment',input.ticketId,{...a,parentTrigger:context.trigger.id})
   allowNewTaskInputs(host.store,input.ticketId,previousInputs)
   if(context?.trigger)host.chat.delegated(key,context.trigger.id,input.ticketId,a.workerId,input.text)
   if(context?.scoped&&!repositoryEvent&&host.goals.forTask(input.ticketId))host.store.db.prepare("DELETE FROM records WHERE kind='goal-delivery' AND id=?").run(input.ticketId)
   return complete({ticketId:input.ticketId,...(input.expectReply?{inquiryId:'router-followup:'+key}:{}),...(context?.singleChatInput&&!input.expectReply&&!input.questionId?{mandateChanged:false,next:'Additional deliverables require assign with additionalTo under the current human request.'}:{}),status:blocked?'answer_recorded':'queued',revision:host.settings.current().revision})
  })
  if(input.action==='rebuild')return host.store.atomic(()=>{
   if(!input.ticketId)throw Error('Task required')
   const a=host.store.get<Delegation>('worker-assignment',input.ticketId),run=host.store.get<Run>('run',input.ticketId),held=host.store.get<any>('context-rebuild',input.ticketId),saved=host.store.get<{manifest:ContextManifest}>('task-context',input.ticketId)
   const narrowed=held?.reason==='context_permissions_changed'
   this.checkContext(a,context,true,narrowed)
   if(!run||!held||!['context_budget_exceeded','context_permissions_changed'].includes(held.reason)||!['idle','uncertain','interrupted'].includes(run.phase))throw Error('Rebuild requires a stopped task held by context validation')
   if(narrowed&&(!context?.scoped||!host.scopes.canManage(context.scoped)||!input.text||!input.workspaceReviewed))throw Error('Permission rebuild requires a current manager, fresh task text and reviewed workspace artifacts')
   if(!narrowed&&saved)host.memory.validate(saved.manifest)
   if(run.threadId)host.model.describe?.(run.threadId)
   if(host.memory.cleanup.blocked('run',input.ticketId,run))throw Error('Deleted task history cannot be rebuilt')
   if(host.activity.list().some(c=>c.ticketId===input.ticketId&&c.state==='running')||host.work.list(input.ticketId).some(w=>['starting','running'].includes(w.state))||host.toolConnections.receipts(input.ticketId).some(r=>r.state!=='complete')||host.store.deliveries().some(d=>d.ticketId===input.ticketId&&['sending','uncertain'].includes(d.status)))throw Error('Reconcile running or uncertain effects before rebuilding')
   const handoff={ticketId:input.ticketId,previousThread:run.threadId,backendId:run.backendId,model:run.model,reason:held.reason,effects:host.work.list(input.ticketId).map(w=>({id:w.id,kind:w.kind,state:w.state,exitCode:w.exitCode})),toolReceipts:host.toolConnections.receipts(input.ticketId),at:Date.now()}
   host.store.put('context-handoff',key,handoff)
   if(narrowed){
    const c=context!.scoped!,owner=host.scopes.ownership(input.ticketId)!,ticket=host.store.tickets.get(input.ticketId)!
    host.store.put('task-ownership',input.ticketId,{...owner,state:'active',reason:undefined})
    const fresh=host.memory.build(c,{task:input.ticketId,request:input.text},run.backendId??owner.backendId).manifest
    fresh.taskOwners=[...fresh.taskOwners.filter(t=>t.id!==ticket.id),{id:ticket.id,epoch:owner.ownerEpoch,dataRevision:owner.dataRevision??1}]
    host.memory.validate(fresh);host.store.put('task-context',ticket.id,{manifest:fresh});host.store.put('context-manifest',fresh.id,fresh)
    host.store.put('task-continuation',ticket.id,{ticketId:ticket.id,triggerId:c.trigger.id,discussion:c.route.discussion,text:input.text!,at:Date.now(),inputIds:[],priorAssignments:ticket.assignments.map(a=>a.id),priorReports:ticket.assignments.map(a=>({id:a.id,at:a.report?.at})),priorJobs:host.work.list(ticket.id).map(w=>w.id),priorMessages:host.store.list<any>('router-inbox').filter(m=>m.ticketId===ticket.id).map(m=>m.id),priorToolCalls:host.toolConnections.receipts(ticket.id).map(r=>r.id),previousThread:run.threadId,workspaceReviewed:true} satisfies TaskContinuation)
    for(const d of host.store.deliveries())if(d.ticketId===ticket.id&&['pending','held'].includes(d.status))host.store.db.prepare("UPDATE outbox SET status='dropped' WHERE id=?").run(d.id)
    if(run.threadId)host.store.put('context-session-fence',run.threadId,{threadId:run.threadId,ticketId:ticket.id,reason:held.reason,at:Date.now()})
   }
   const {threadId,turnId,result,error,toolsDigest,toolsVersion,...remaining}=run
   host.store.put('run',input.ticketId,{...remaining,phase:'idle',rebuild:key})
   host.store.put('context-rebuild',input.ticketId,{...held,state:'awaiting_followup',handoff:key})
   return complete({ticketId:input.ticketId,status:'awaiting_followup',previousThread:threadId,handoff:key})
  })
  if(input.action==='migrate')return host.store.atomic(()=>{
   if(!input.ticketId)throw Error('Task required')
   const a=host.store.get<Delegation>('worker-assignment',input.ticketId);if(!a)throw Error('Unknown delegated task');this.checkContext(a,context)
   const run=host.store.get<Run>('run',input.ticketId),target=profiles.find(w=>w.id===a.workerId)
   if(!run||run.phase!=='idle'||!target)throw Error('Migration requires an idle task and its configured Worker')
   verifyBackend(target.backend)
   host.store.put('worker-migration',key,{...a,from:run,to:target,at:Date.now()})
   const {threadId,turnId,model,backendId,backendKind,toolsDigest,toolsVersion,...remaining}=run
   host.store.put('run',input.ticketId,{...remaining,migration:key})
   // The next explicit follow-up reopens the existing logical task. Never silently rerun it.
   return complete({ticketId:input.ticketId,migration:key,status:'awaiting_followup',previousThread:threadId})
  })
  if(input.action==='cancel'||input.action==='destroy')return (async()=>{
   const ids=input.action==='cancel'?(input.ticketId?[input.ticketId]:[]):[...new Set([...this.tasks(input.id??'').map(t=>t.ticketId),...this.active(input.id??'').map(r=>r.ticketId)])]
   if(input.action==='destroy'){if(!worker){if(receipt&&host.store.get('retired-worker',input.id!))return complete({status:'destroyed',revision:host.settings.current().revision,tasks:[]});throw Error('Unknown Worker')};if(ids.length&&!input.cancelRunning)throw Error('Worker still owns tasks; cancelRunning required')}
   if(!ids.length&&input.action==='cancel')throw Error('Task required')
   for(const id of ids)this.checkContext(host.store.get<Delegation>('worker-assignment',id),input.action==='destroy'&&host.chat.personalManagement(context)?undefined:context,true)
   this.inFlight.add(key)
   try{
    host.store.atomic(()=>{
     // Block new dispatch before awaiting cancellation. A crash retains this draining state.
     if(input.action==='destroy'){profiles=profiles.map(w=>w.id===worker!.id?{...w,state:'paused'}:w);save()}
     host.store.put('worker-command',key,{fingerprint,status:'started',expected:input.action==='destroy'?profiles.find(w=>w.id===input.id):undefined})
    })
    const expected=profiles.find(w=>w.id===input.id)
    for(const id of ids)await host.stop(id)
    return host.store.atomic(()=>{
     if(input.action==='destroy'){
      const current=workerProfiles(host.config).find(w=>w.id===input.id)
      if(JSON.stringify(current)!==JSON.stringify(expected))throw Error('Worker changed during cancellation; inspect it before a new destroy request')
      profiles=workerProfiles(host.config).filter(w=>w.id!==input.id);save();host.store.put('retired-worker',input.id!,{profile:worker,at:Date.now()})
     }
     return complete({status:input.action==='destroy'?'destroyed':'cancelled',revision:host.settings.current().revision,tasks:ids})
    })
   }finally{this.inFlight.delete(key)}
  })()
  throw Error('Unsupported Worker action')
 }
}
