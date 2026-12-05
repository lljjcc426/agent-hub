import { currentToolName } from './tool-names.ts'
import {resultSites} from './tool-sites.ts'
import {toolReceipt, type ToolReceipt, type ToolTrace} from './tool-trace.ts'
import {randomUUID} from 'node:crypto'
import type {Store} from './store.ts'
import {chatStatusSchema,type ChatStatus} from './chat-status.ts'
import type {BackendIssue} from './backends/plugin-contract.ts'
import type {NativeToolBatch} from './backends/native-tool-batch.ts'
import {resultWebActivity} from './web-activity.ts'

export interface ExecutionContext {ticketId?:string;workerId?:string;agentId?:string;sourceId?:string;triggerId?:string}
export interface ExecutionCall extends ExecutionContext {
 id:string;kind:'router'|'worker'|'direct'|'subagent'|'tool';name:string;parentId?:string
 backend?:string;model?:string;startedAt:number;endedAt?:number
 state:'running'|'completed'|'failed'|'interrupted'
 action?:string;target?:string;trace?:ToolTrace;receipt?:ToolReceipt;permission?:'pending'|'denied'|'uncertain'|'cancelled';status?:ChatStatus
 backendIssue?:BackendIssue
 webBatch?:NativeToolBatch
}
/** Execution metadata and explicit public status only; never copy prompts, arbitrary arguments, output or provider errors. */
export class ExecutionActivity {
 private listeners=new Set<(call:ExecutionCall)=>void>()
 subscribe(listener:(call:ExecutionCall)=>void){this.listeners.add(listener);return()=>{this.listeners.delete(listener)}}
 private changed(call:ExecutionCall){for(const listener of this.listeners)listener(call)}
 constructor(private store:Store){
  for(const call of this.list())if(call.state==='running')this.finish(call.id,'interrupted')
 }
 list(){return this.store.list<ExecutionCall>('execution-call').map(call=>call.kind==='tool' && call.name.startsWith('superagent_')
   ? {...call,name:currentToolName(call.name),...(call.action && {action:currentToolName(call.action)})} : call)}
 begin(kind:ExecutionCall['kind'],name:string,context:ExecutionContext={},parentId?:string,details:Pick<ExecutionCall,'action'|'target'|'trace'>={}){
  const call:ExecutionCall={...context,...details,id:randomUUID(),kind,name:name.slice(0,100),parentId,startedAt:Date.now(),state:'running'}
  this.store.put('execution-call',call.id,call)
  this.changed(call)
  this.prune()
  return call.id
 }
 private prune(){
  // Open-task calls are acceptance evidence, not disposable display history.
  // Unrelated Router/verifier activity must not change a retained failure snapshot.
  const open=new Set(this.store.tickets.open().map(t=>t.id))
  const old=this.list().filter(c=>c.state!=='running'&&(!c.ticketId||!open.has(c.ticketId))).reverse().sort((a,b)=>(b.endedAt??b.startedAt)-(a.endedAt??a.startedAt)).slice(200)
  for(const item of old)this.store.db.prepare("DELETE FROM records WHERE kind='execution-call' AND id=?").run(item.id)
 }
 update(id:string,values:Pick<ExecutionCall,'backend'|'model'>){
  const call=this.store.get<ExecutionCall>('execution-call',id);if(!call)return
  const next={...call,...(values.backend?{backend:values.backend.slice(0,200)}:{}),...(values.model?{model:values.model.slice(0,200)}:{})}
  this.store.put('execution-call',id,next);this.changed(next)
 }
 status(id:string,value:unknown){
  const parsed=chatStatusSchema.parse(value),call=this.store.get<ExecutionCall>('execution-call',id)
  if(!call||call.state!=='running')return false
  if(call.status?.phase===parsed.phase&&call.status.label===parsed.label)return true
  const next={...call,status:{...parsed,updatedAt:Date.now()}}
  this.store.put('execution-call',id,next);this.changed(next);return true
 }
 issue(id:string,issue:BackendIssue){
  const call=this.store.get<ExecutionCall>('execution-call',id)
  if(!call||call.state!=='running')return
  const next={...call,backendIssue:issue}
  this.store.put('execution-call',id,next);this.changed(next)
 }
 webBatch(context:ExecutionContext,parentId:string,batch:NativeToolBatch){
  const call:ExecutionCall={...context,id:randomUUID(),kind:'tool',name:'opencode/webfetch_batch',parentId,
   startedAt:Math.min(...batch.items.map(item=>item.queuedAt)),endedAt:Math.max(...batch.items.map(item=>item.endedAt)),
   state:batch.items.some(item=>item.status==='completed')?'completed':'failed',webBatch:batch}
  this.store.put('execution-call',call.id,call);this.changed(call);this.prune()
 }
 finish(id:string,state:Exclude<ExecutionCall['state'],'running'>,permission?:ExecutionCall['permission'],receipt?:ToolReceipt,trace?:ToolTrace){
  const call=this.store.get<ExecutionCall>('execution-call',id);if(!call||call.state!=='running')return
  const next={...call,state,endedAt:Date.now(),...(permission?{permission}:{}),...(receipt?{receipt}:{}),...(trace?{trace}:{})}
  this.store.put('execution-call',id,next);this.changed(next)
  this.prune()
 }
 parent(context:ExecutionContext){return this.list().findLast(c=>c.kind!=='tool'&&c.state==='running'&&c.ticketId===context.ticketId&&c.agentId===context.agentId)?.id}
 async tool<T extends {success:boolean;permission?:ExecutionCall['permission'];contentItems?:readonly {type:string;text?:string}[]}>(name:string,context:ExecutionContext,run:()=>Promise<T>,parentId=this.parent(context),details:Pick<ExecutionCall,'action'|'target'|'trace'>={}){
  const id=this.begin('tool',name,context,parentId,details)
  try{
   const result=await run()
   const webActivity=resultWebActivity(result)
   const sites=!webActivity && result.success && !result.permission && details.trace?.kind==='website' && !details.trace.sites?.length
     ? resultSites(result.contentItems) : undefined
   const trace=webActivity ? {...details.trace,kind:'website' as const,webActivity}
     : sites?.length && details.trace ? {...details.trace,sites} : undefined
   this.finish(id,result.success?'completed':'failed',result.permission,toolReceipt(name,result.contentItems,result.success),trace)
   return result
  }
  catch(error){this.finish(id,'failed');throw error}
 }
}
