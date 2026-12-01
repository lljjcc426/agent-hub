import type {Store} from './store.ts'
import {stableDigest} from './sources.ts'
import {isReadOnlyOperation} from './tool-dispatch.ts'
import type {RouterGoal} from './router-goals.ts'
import type {WorkItem} from './work.ts'
import type {GoalDelivery} from './goal-verification.ts'

export type ExecutionTraceSource={kind:string;id:string}
export type TrialEvent={name:string;args:Record<string,unknown>;result:unknown;success:boolean;at?:number;
  annotations?:{readOnlyHint?:boolean;destructiveHint?:boolean}}
export interface TrialTrace {accepted:boolean;inputs:Record<string,unknown>;outputs:unknown;events:TrialEvent[]}
type TraceHost={store?:Store}
export interface TrialTraceProvider{
  canExtract(source:ExecutionTraceSource):boolean
  extract(host:TraceHost,source:ExecutionTraceSource):Promise<TrialTrace>
}
const providers=new WeakMap<TraceHost,Set<TrialTraceProvider>>()
export function registerTraceProvider(host:TraceHost,provider:TrialTraceProvider){
  const set=providers.get(host)??new Set()
  set.add(provider);providers.set(host,set)
  return ()=>set.delete(provider)
}
export function classifyShellCommand(command:string){
  // This classification only admits a translation candidate; the shell command
  // itself is never executed by the compiler or shadowed as a read.
  if(/[|&><\x60$\\\n]/.test(command))return 'external'
  if(/^(?:jq|sort|uniq)\s+[-\w .'"\[\]]+$/.test(command))return 'data'
  if(/^python3?\s+-c\s+(["'])import csv;\s*print\(sum\(int\(r\[0\]\) for r in csv\.reader\(data\)\)\)\1$/.test(command))return 'data'
  return 'external'
}
export function redactTrialValue<T>(value:T):T{
  return JSON.parse(JSON.stringify(value,(key,v)=>{
    if(/^(?:authorization|password|[a-z_]*token|api[_-]?key|client_secret)$/i.test(key))return '[redacted]'
    return typeof v==='string'?v.replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----|\b(?:sk-[\w-]{20,}|gh[pousr]_\w{20,}|xox[baprs]-[\w-]{15,}|AKIA[A-Z0-9]{16}|Bearer [\w.~+/-]{16,})\b/gi,'[redacted]'):v
  }))
}
export function normalizeTrialTrace(trial:TrialTrace){
  if(!trial.accepted)throw Error('Only accepted trials can be distilled')
  const seen=new Set<string>()
  const included:TrialEvent[]=[]
  for(const event of trial.events.toReversed()){
    if(['chat_opening','superagent_plan'].includes(event.name))continue
    const key=stableDigest([event.name,event.args])
    if(!event.success){
      if(!seen.has(key))throw Error('Unresolved trial event: '+event.name)
      continue
    }
    seen.add(key);included.push(event)
  }
  const steps=included.reverse().map(event=>{
    const {name,args,result,annotations}=redactTrialValue(event)
    const shell=name==='superagent_shell',browser=['superagent_browser','egoSpaceScript'].includes(name)
    const data=shell && classifyShellCommand(String(args.command))==='data'
    const read=data || annotations?.destructiveHint!==true && (annotations?.readOnlyHint===true||isReadOnlyOperation(name,args))
    return {name,args,result,mode:read?'read' as const:'write' as const,highRiskCandidate:browser||!read,
      transpilableToQuickJS:data,requestDigest:stableDigest([name,args])}
  })
  return {inputs:redactTrialValue(trial.inputs),outputs:redactTrialValue(trial.outputs),steps}
}
export type NormalizedTrialTrace=ReturnType<typeof normalizeTrialTrace>
export async function extractTrialTrace(host:TraceHost,source:ExecutionTraceSource):Promise<NormalizedTrialTrace>{
  for(const p of providers.get(host)??[])if(p.canExtract(source))return normalizeTrialTrace(await p.extract(host,source))
  const store=host.store
  if(source.kind!=='router-goal'||!store)throw Error('No trial trace provider for '+source.kind)
  const goal=store.get<RouterGoal>('router-goal',source.id)
  if(goal?.state!=='completed')throw Error('Expected an accepted router goal')
  const tickets=new Set(goal.taskIds),events:TrialEvent[]=[]
  for(const receipt of store.list<{ticketId:string;trialEvent?:TrialEvent}>('tool-receipt')){
    if(!tickets.has(receipt.ticketId))continue
    if(!receipt.trialEvent)throw Error('Historical receipt lacks replay arguments; capture a fresh trial')
    events.push(receipt.trialEvent)
  }
  for(const work of store.list<WorkItem>('work')){
    if(!tickets.has(work.ticketId)||work.kind!=='shell')continue
    events.push({name:'superagent_shell',args:{command:work.command},result:work.result??{exitCode:work.exitCode??null},at:work.createdAt,success:work.state==='completed'})
  }
  if(!events.length)throw Error('No replayable tool evidence for accepted goal')
  const inputs={objective:goal.objective}
  const outputs=store.list<GoalDelivery>('goal-delivery').filter(d=>d.goalId===goal.id).map(d=>d.reply??d.report.summary)
  if(!outputs.length)throw Error('Accepted goal has no retained delivery')
  return normalizeTrialTrace({accepted:true,inputs,outputs,events:events.sort((a,b)=>(a.at??0)-(b.at??0))})
}
