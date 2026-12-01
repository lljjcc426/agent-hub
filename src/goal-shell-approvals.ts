import type {ChatConversation,ChatRun} from './chat.ts'
import type {PermissionAction} from './chat-permissions.ts'
import {humanRun} from './goal-handoff-evidence.ts'
import type {ScopeContext} from './router-scope.ts'
import type {Runtime} from './runtime.ts'
import type {WorkItem} from './work.ts'

/** Historical human decisions for the specific completed commands in a private Chat acceptance ledger. */
export function goalShellApprovals(h:Runtime,ticketId:string,context:ScopeContext|undefined,jobs:readonly WorkItem[]){
 const approvals=new Map<string,{receiptId:string;access:'write'}>()
 if(!context||!jobs.some(j=>j.kind==='shell'))return approvals
 const {store}=h,owner=h.scopes.ownership(ticketId),authority=h.taskAuthority(ticketId)
 const run=store.get<ChatRun>('chat-run',context.trigger.id),chat=run&&store.get<ChatConversation>('chat-conversation',run.conversationId)
 const assignmentId=store.tickets.get(ticketId)?.assignments.at(-1)?.id
 if(!chat||!assignmentId||!owner||owner.scopeId!==context.route.scopeId||owner.originEntry!==context.route.entryId||
    !authority||authority.mode!=='host'||authority.discussion!==chat.discussion||authority.source!==chat.sourceId||authority.actor!==chat.actor||
    context.actor!==JSON.stringify([chat.sourceId,chat.actor])||store.get('task-continuation',ticketId)||
    h.memory.cleanup.blocked('chat-conversation',chat.id,chat)||!h.chat.personalManagement({discussion:chat.discussion,trigger:context.trigger,scoped:context}))return approvals
 try{h.scopes.checkTask(ticketId,context);h.scopes.checkTaskEntry(owner,context.route.entryId,'result')}catch{return approvals}

 const reached=new Map(jobs.filter(j=>j.ticketId===ticketId&&j.assignmentId===assignmentId&&!j.agentId&&j.kind==='shell'&&
   (j.state==='completed'||j.state==='failed')&&Number.isInteger(j.exitCode)).map(j=>[j.id,j]))
 if(!reached.size)return approvals
 const rows=store.db.prepare(`SELECT id,body FROM records WHERE kind='chat-permission'
   AND json_extract(body,'$.actor.conversationId')=? AND json_extract(body,'$.actor.ticketId')=?
   AND json_extract(body,'$.tool')='superagent_shell' AND json_extract(body,'$.phase')='complete' AND json_extract(body,'$.automatic')=0`).all(chat.id,ticketId)
 for(const row of rows){
  const id=String(row.id),action=JSON.parse(String(row.body)) as PermissionAction
  const job=action.jobId&&reached.get(action.jobId)
  if(!job||action.id!==id||action.automatic!==false||action.approved!==true||action.actor.mode!=='ask'||
     action.actor.workerId!==authority.workerId||action.actor.agentId||action.actor.triggerId!==action.actor.runId||
     action.args.access!=='write'||action.args.command!==job.command||action.facts.cwd!==job.cwd||
     !action.receipt?.success||action.receipt.permission||h.memory.cleanup.blocked('chat-permission',id,action)||
     !h.work.matchesRequest(job,id)||!humanRun(h,action.actor.runId,chat))continue
  approvals.set(job.id,{receiptId:id,access:'write'})
 }
 return approvals
}
