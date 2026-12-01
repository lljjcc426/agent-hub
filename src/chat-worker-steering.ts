import {randomUUID} from 'node:crypto'
import {maxJobWaitMs} from './execution-limits.ts'
import {previewText} from './working-context.ts'
import {isCurrent,type WorkerAttempt,type WorkerEventReceipt} from './async-worker-inbox.ts'
import type {ChatConversation,ChatMessage,ChatRun} from './chat.ts'
import type {NativeControl} from './model.ts'
import type {Runtime} from './runtime.ts'
import {allowNewTaskInputs,taskView} from './task-context.ts'
import type {ContextManifest} from './router-memory.ts'
import type {Run} from './store.ts'
import {runningAssignment,type Trigger} from './vendor/dsh-core/index.ts'
import {stableDigest} from './sources.ts'

export interface ChatWorkerTarget {ticketId:string;assignmentId:string;attemptId:string;workerId:string}
export interface ChatWorkerReceipt extends ChatWorkerTarget {
  state:'offered'|'read'|'missed'
  offeredAt?:number
  submittedAt?:number
  noticeReadAt?:number
  readAt?:number
  claimContextDigest?:string
  reportAttemptId?:string
  reportEventId?:string
  appliedEventId?:string
}
interface Turn {attempt:WorkerAttempt;control:NativeControl;workerId:string;closed:AbortSignal;threadId?:string}
export const missedChatWorkerInput={status:'worker_input_missed',next:'The selected turn never claimed the clarification. Handle the current user message here. For a new deliverable assign under the current authority. Do not resend to or reopen the old task.'} as const
const received=(ticketId:string)=>({status:'worker_input_read',ticketId,next:'The active Worker retrieved the clarification. Actual use is reported separately in its result.'} as const)

export class ChatWorkerSteering {
  private claims=new Map<string,{attemptId:string;ticketId:string;revalidate:()=>void;read:()=>{inputId:string;text:string}|undefined}>()
  private turns=new Map<string,Turn>()
  private pending=new Map<string,Promise<typeof missedChatWorkerInput|ReturnType<typeof received>>>()
  constructor(private host:Runtime){}

  activate(attempt:WorkerAttempt,control:NativeControl,workerId:string,closed:AbortSignal,threadId:string|undefined){
    if(closed.aborted)return
    const turn={attempt,control,workerId,closed,threadId}
    this.turns.set(attempt.ticketId,turn)
    closed.addEventListener('abort',()=>{
      if(this.turns.get(attempt.ticketId)===turn)this.turns.delete(attempt.ticketId)
    },{once:true})
  }

  claim(resource:string,attempt:WorkerAttempt|undefined){
    const claim=this.claims.get(resource)
    if(!claim||!attempt||claim.attemptId!==attempt.id||claim.ticketId!==attempt.ticketId)return
    return claim.read()
  }

  revalidatePending(){
    for(const claim of this.claims.values())claim.revalidate()
  }

  private authorized(run:ChatRun,turn:Pick<Turn,'attempt'|'workerId'>&{closed?:AbortSignal}){
    const {host}=this,{store}=host,{attempt}=turn
    const trigger=store.triggers.get(run.id),message=store.get<ChatMessage>('chat-message','user:'+run.id)
    const c=store.get<ChatConversation>('chat-conversation',run.conversationId)
    const a=host.taskAuthority(attempt.ticketId),parent=a?.parentTrigger&&store.get<ChatRun>('chat-run',a.parentTrigger)
    const ticket=store.tickets.get(attempt.ticketId),worker=store.get<Run>('run',attempt.ticketId)
    if(!trigger?.human||!trigger.addressed||!c||c.archived||!message||message.role!=='user'||message.conversationId!==c.id||
      message.runId!==run.id||message.text!==trigger.text||message.attachments?.length||message.skill||run.feedback||run.cancelRequested||run.cancelled||
      !a||a.workerId!==turn.workerId||a.mode!=='host'||a.source!==trigger.source||a.actor!==trigger.actor.id||a.discussion!==c.discussion||
      !parent||parent.conversationId!==c.id||parent.id===run.id||parent.cancelRequested||parent.cancelled||
      !host.chat.currentPermissionEpoch(c.owner,parent.permissionEpoch)||!host.chat.currentPermissionEpoch(c.owner,run.permissionEpoch)||
      !ticket||ticket.ended||ticket.attention||runningAssignment(ticket)?.id!==attempt.assignmentId||
      worker?.phase!=='running'||worker.assignmentId!==attempt.assignmentId||worker.workerId!==turn.workerId||
      turn.closed?.aborted||!isCurrent(host,attempt)||store.get('router-cancelled',run.id)||
      host.memory.cleanup.blocked('chat-message',message.id,message)||host.memory.cleanup.blocked('chat-run',run.id,run))return
    const origin=store.triggers.get(ticket.origin.triggerId)
    if(origin?.meta.delegatedBy!=='router'||origin.channel?.address.routerInbox!==c.discussion||
      !origin.threads.every(ref=>ref.source===origin.source&&ref.id===origin.channel!.thread))return
    if(message.quote){
      const quoted=store.get<ChatMessage>('chat-message',message.quote.messageId)
      if(!quoted||quoted.conversationId!==c.id||quoted.decision||quoted.fileReview||
        host.memory.cleanup.blocked('chat-message',quoted.id,quoted)||
        (quoted.ticketId?quoted.ticketId!==ticket.id:quoted.runId!==parent.id))return
    }
    try{
      const scoped=host.scopes.context(trigger,c.discussion)
      if(!host.chat.personalManagement({trigger,discussion:c.discussion,scoped})||
        host.routerIngress.authority(trigger.id,c.discussion).strength!=='explicit')return
      host.routerIngress.authority(parent.id,c.discussion)
      if(scoped){host.scopes.checkTask(ticket.id,scoped,true);host.scopes.checkTaskEntry(host.scopes.ownership(ticket.id)!,scoped.route.entryId,'request')}
      return {trigger,scoped,ticket,origin,worker,chat:c,parentId:parent.id,permissionEpoch:run.permissionEpoch??0}
    }catch{return}
  }
  // A native session can continue across host activations, including after a shell approval.
  // Goal progress alone may advance while the authorization basis stays the same.
  private claimContext(auth:NonNullable<ReturnType<ChatWorkerSteering['authorized']>>,attempt:WorkerAttempt,threadId:string|undefined){
    const {worker,chat,scoped,trigger}=auth
    if(!threadId||threadId!==worker.threadId||!worker.backendId)return
    const {goalRevision:_,...basis}=attempt.basis
    return stableDigest({basis,backend:worker.backendId,threadId,workerId:worker.workerId,chat:chat.id,owner:chat.owner,
      parent:auth.parentId,permissionEpoch:auth.permissionEpoch,input:trigger.id,actor:trigger.actor,source:trigger.source,
      text:trigger.text,scope:scoped?.route.scopeId,entry:scoped?.route.entryId})
  }
  // Capture the eligible assignment identities when the message arrives, before its Router job runs.
  capture(run:ChatRun){
    const targets:ChatWorkerTarget[]=[]
    for(const turn of this.turns.values())if(this.authorized(run,turn)){
      const {ticketId,assignmentId,id:attemptId}=turn.attempt
      targets.push({ticketId,assignmentId,attemptId,workerId:turn.workerId})
    }
    if(targets.length)this.host.store.put('chat-run',run.id,{...run,workerTargets:targets})
    return targets.length>0
  }
  context(run:ChatRun|undefined){
    if(!run?.workerTargets?.length)return
    const instruction='Send a clarification only to its verified current mandate. For an independent additional deliverable use additionalTo. To revise an active goal for a single combined delivery, start its replacement with supersedes.'
    // For a crowded Chat the ordinary task index already provides discovery.
    if(run.workerTargets.length>4)return {instruction}
    const targets=run.workerTargets.flatMap(target=>{
      const turn=this.turns.get(target.ticketId)
      const auth=turn?.attempt.id===target.attemptId&&this.authorized(run,turn)
      if(!auth)return []
      const task=taskView(this.host.store,auth.ticket),scope=task.mandate.scope
      return [{ticketId:target.ticketId,workerId:target.workerId,title:previewText(task.title,80),mandate:previewText(scope,240),
        ...(scope.length>240?{fullMandate:'ticket/'+task.id}:{})}]
    })
    if(targets.length)return {targets,instruction}
  }
  private finishDelivery(runId:string,turn:Turn,read:boolean){
    const {host}=this,{store}=host
    return store.atomic(()=>{
      const latest=store.get<ChatRun>('chat-run',runId),receipt=latest?.workerReceipt
      if(!latest||receipt?.state!=='offered'||receipt.attemptId!==turn.attempt.id)return
      const current=read&&this.turns.get(turn.attempt.ticketId)===turn&&this.authorized(latest,turn)
      if(current){
        const {trigger,scoped,ticket,origin}=current
        const internal:Trigger={...trigger,id:'chat-clarification:'+stableDigest([runId,turn.attempt.id]),threads:origin.threads,channel:origin.channel,
          meta:{...trigger.meta,delegatedBy:'router',parentTrigger:trigger.id}}
        const saved=store.get<{manifest:ContextManifest}>('task-context',ticket.id)
        if(scoped&&saved){host.memory.bindInputs(scoped,saved.manifest,[trigger.id]);store.put('task-context',ticket.id,saved)}
        store.triggers.save(internal)
        const input=host.engine.attach(ticket.id,internal.id).inputs.find(i=>i.kind==='trigger'&&i.triggerId===internal.id)!
        allowNewTaskInputs(store,ticket.id,ticket.inputs.map(i=>i.id))
        host.engine.inputsDelivered(ticket.id,turn.attempt.assignmentId,[input.id])
        host.engine.inputsRead(ticket.id,[input.id])
        store.put('chat-run',runId,{...latest,workerReceipt:{...receipt,state:'read',readAt:Date.now(),
          claimContextDigest:this.claimContext(current,turn.attempt,turn.threadId)}})
        return {inputId:runId,text:trigger.text}
      }
      store.put('chat-run',runId,{...latest,workerReceipt:{...receipt,state:'missed'}})
      return undefined
    })
  }
  send(run:ChatRun,target:ChatWorkerTarget){
    const {host}=this,{store}=host,prior=run.workerReceipt
    if(prior){
      if(prior.state==='read')return received(prior.ticketId)
      const pending=this.pending.get(run.id)
      if(pending)return pending
      if(prior.state==='offered'){
        // A restarted host cannot reuse the old native control or infer it read the input.
        store.put('chat-run',run.id,{...run,workerReceipt:{...prior,state:'missed'}})
      }
      return missedChatWorkerInput
    }
    const turn=this.turns.get(target.ticketId)
    if(!turn||turn.attempt.id!==target.attemptId||!this.authorized(run,turn)){
      store.put('chat-run',run.id,{...run,workerReceipt:{...target,state:'missed'} satisfies ChatWorkerReceipt})
      return missedChatWorkerInput
    }
    const offeredAt=Date.now(),turnEndsAt=turn.attempt.startedAt+host.config.turnTimeoutMs
    store.put('chat-run',run.id,{...run,workerReceipt:{...target,state:'offered',offeredAt} satisfies ChatWorkerReceipt})
    const resource='chat-clarification/'+randomUUID()
    // Submission does not prove the notice reached the Worker. A confirmed notice can wait
    // for a running job to return control to the model, within the original turn budget.
    let deadlineAt=Math.min(offeredAt+12_000,turnEndsAt)
    const result=new Promise<typeof missedChatWorkerInput|ReturnType<typeof received>>(resolve=>{
      const expired=()=>turn.closed.aborted||Date.now()>=deadlineAt
      const finish=(read:boolean)=>{
        if(!this.claims.delete(resource))return
        clearTimeout(timer)
        turn.closed.removeEventListener('abort',miss)
        this.pending.delete(run.id)
        try{
          const input=this.finishDelivery(run.id,turn,read&&!expired())
          resolve(input?received(target.ticketId):missedChatWorkerInput)
          return input
        }catch{
          resolve(missedChatWorkerInput)
          store.audit({type:'chat.worker_input_receipt_failed',triggerId:run.id,ticketId:target.ticketId})
        }
      }
      const miss=()=>{finish(false)}
      const arm=()=>setTimeout(miss,Math.max(0,deadlineAt-Date.now())).unref()
      let timer=arm()
      const revalidate=()=>{
        const latest=store.get<ChatRun>('chat-run',run.id)
        if(expired()||!latest||this.turns.get(target.ticketId)!==turn||!this.authorized(latest,turn))miss()
      }
      this.claims.set(resource,{attemptId:target.attemptId,ticketId:target.ticketId,revalidate,read:()=>finish(true)})
      turn.closed.addEventListener('abort',miss,{once:true})
      const markNotice=(key:'submittedAt'|'noticeReadAt')=>{
        const latest=store.get<ChatRun>('chat-run',run.id),receipt=latest?.workerReceipt
        if(receipt?.attemptId!==target.attemptId||receipt.state==='missed'||receipt[key]!==undefined)return
        const now=Date.now()
        if(receipt.state==='offered'){
          revalidate()
          if(!this.claims.has(resource))return
          if(key==='noticeReadAt'){
            clearTimeout(timer)
            deadlineAt=Math.min(now+maxJobWaitMs,turnEndsAt)
            timer=arm()
          }
        }
        store.put('chat-run',run.id,{...latest,workerReceipt:{...receipt,[key]:now}})
      }
      void Promise.resolve().then(()=>{
        revalidate()
        if(!this.claims.has(resource))return
        return turn.control.steer(JSON.stringify({kind:'chat_task_clarification',resource,
          instruction:'Call superagent_read with this resource now to claim the current user clarification. Apply it only within your mandate. List its returned inputId in appliedChatInputs only if your work actually used it.'}),()=>markNotice('noticeReadAt'))
          .then(()=>markNotice('submittedAt'))
      }).catch(miss)
    })
    this.pending.set(run.id,result)
    return result
  }

  recordReport(appliedIds:readonly string[],event:WorkerEventReceipt,threadId:string){
    const store=this.host.store,ticket=store.tickets.get(event.ticketId)
    if(!ticket||event.source!=='host_worker_report'||event.disposition!=='applied')return
    const applied=new Set(appliedIds)
    for(const input of taskView(store,ticket).inputs){
      if(input.kind!=='trigger'||input.deliveredTo!==event.assignmentId||!input.readAt||!input.triggerId.startsWith('chat-clarification:'))continue
      const internal=store.triggers.get(input.triggerId),id=internal?.meta.parentTrigger
      const run=typeof id==='string'?store.get<ChatRun>('chat-run',id):undefined,receipt=run?.workerReceipt
      if(!run||!internal||receipt?.state!=='read'||receipt.appliedEventId||receipt.ticketId!==event.ticketId||
        receipt.assignmentId!==event.assignmentId||input.triggerId!=='chat-clarification:'+stableDigest([run.id,receipt.attemptId])||
        store.historyFence.current().triggers.has(internal.id)||this.host.memory.cleanup.blocked('trigger',internal.id,internal))continue
      const reported=applied.has(run.id)
      if(receipt.attemptId!==event.attemptId){
        if(!reported||!receipt.claimContextDigest||!event.nativeTurnDigest)continue
        const claimed=store.get<WorkerAttempt>('async-worker-attempt',receipt.attemptId)
        if(!claimed||this.host.memory.cleanup.blocked('async-worker-attempt',claimed.id,claimed)||
          store.get('async-worker-revoked',claimed.id)||store.get('async-worker-paused',claimed.id))continue
      }
      if(reported&&receipt.claimContextDigest){
        const attempt=store.get<WorkerAttempt>('async-worker-attempt',event.attemptId)
        const auth=attempt&&this.authorized(run,{attempt,workerId:receipt.workerId})
        if(!auth||internal.text!==auth.trigger.text||this.claimContext(auth,attempt,threadId)!==receipt.claimContextDigest)continue
      }
      store.put('chat-run',run.id,{...run,workerReceipt:{...receipt,reportAttemptId:event.attemptId,reportEventId:event.id,
        ...(reported?{appliedEventId:event.id}:{})}})
    }
  }
}
