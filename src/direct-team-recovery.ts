import type { ChatRun } from './chat.ts'
import type { StageLedger, StageReview, StageSnapshot } from './direct-team-stages.ts'
import type { TeamTemplate } from './direct-team-template.ts'
import type { ReportBinding } from './team-checks.ts'
import type { Outcome } from './team-confirmation.ts'
import type { LogAttempt } from './direct-logged-command.ts'
import type { Store } from './store.ts'
import type { WorkItem } from './work.ts'
import { stableDigest } from './sources.ts'
import { assistantIdentity, teamNode } from './direct-assistant-sessions.ts'

export type RecoveryMode='read-only'|'review'|'reconcile'
type Experiment={planId:string; smokeJobs:Map<string,string>; jobs:Set<string>; budgetMs?:number; launching:boolean}
type LogInfo={taskId?:string;logPath?:string}
export interface TeamRuntime {
  ledgers:Map<string,StageLedger>
  reportBindings:Map<string,ReportBinding>
  commandLogs?:Map<string,LogInfo>
  logAttempts?:Map<string,LogAttempt>
  localExperiment?:Experiment
}
type SavedLedger={parents:string[]; identity:string; generation:string; snapshot:StageSnapshot}
type Decision={id:string;input:StageReview;promptDigest:string;answer?:Outcome}
export type PreparedReply={id:string;body:string;manifest:string;index:number;revisionAttempted?:true}
export type TeamCheckpoint={
  format:1; scope:string; revision:number; mode:RecoveryMode
  ledgers:SavedLedger[]; jobs:string[]; bindings:[string,ReportBinding][]
  attempts?:[string,LogAttempt][]; logs?:[string,LogInfo][]
  experiment?:{planId:string; budgetMs?:number; smokeJobs:[string,string][]; jobs:string[]}
  decision?:Decision; prepared?:PreparedReply
  admission?:{steps:number;calls:number;maxSteps:number;maxToolCalls:number}
  lastResume?:string
}

export function teamScope(owner:string,run:ChatRun,template:TeamTemplate) {
  return stableDigest([owner,run.conversationId,run.id,run.triggerId,run.permissionEpoch,run.router,run.delegationGrant,template])
}
// Progress excludes model retries and read bookkeeping. A restart loop without
// new work cannot keep buying fresh inference budgets.
export function progressDigest(data:TeamCheckpoint){
  return stableDigest([data.jobs,data.ledgers.map(l=>l.snapshot.state.entries.map(([,e])=>[e.id,e.review,e.selection])),
    data.decision?.answer,data.prepared?.manifest,data.attempts])
}
export function initialTeam(scope:string,mode:RecoveryMode):TeamCheckpoint {
  return {format:1,scope,revision:0,mode,ledgers:[],jobs:[],bindings:[]}
}
function snapshot(runtime:TeamRuntime,store:Store,runId:string){
  const groups=new Map<StageLedger,string[]>()
  for(const [id,ledger] of runtime.ledgers){
    const parents=groups.get(ledger)??[]
    parents.push(id)
    groups.set(ledger,parents)
  }
  const ledgers=[...groups].map(([ledger,parents])=>{
    const generation=parents[0]!
    const identity=generation===runId?runId:assistantIdentity(loadWork(store,runId,generation))
    return {parents,identity,generation,snapshot:ledger.snapshot()}
  })
  const experiment=runtime.localExperiment
  return {ledgers,bindings:[...runtime.reportBindings],
    attempts:runtime.logAttempts && [...runtime.logAttempts],logs:runtime.commandLogs && [...runtime.commandLogs],
    experiment:experiment && {planId:experiment.planId,budgetMs:experiment.budgetMs,
      smokeJobs:[...experiment.smokeJobs],jobs:[...experiment.jobs]}}
}
export function loadWork(store:Store,runId:string,id:string){
  const job=store.get<WorkItem>('work',id)
  if(!job || job.id!==id || job.ticketId!=='direct:'+runId || job.assignmentId!==runId || job.kind!=='agent')
    throw Error('Team work does not belong to this request')
  return job
}
function install(runtime:TeamRuntime,data:TeamCheckpoint){
  runtime.reportBindings.clear()
  for(const [id,binding] of data.bindings)runtime.reportBindings.set(id,binding)
  runtime.commandLogs=data.logs && new Map(data.logs)
  runtime.logAttempts=data.attempts && new Map(data.attempts)
  const exp=data.experiment
  runtime.localExperiment=exp && {...exp,smokeJobs:new Map(exp.smokeJobs),jobs:new Set(exp.jobs),launching:false}
}

// The checkpoint belongs to the Chat run: its transaction, backup and deletion boundary
// are exactly those of the original request. Work items remain the only report store.
export class TeamSession {
  readonly previousEffects=new Set<string>()
  constructor(private store:Store,readonly runId:string,private runtime:TeamRuntime,
    public data:TeamCheckpoint,private changed:()=>void){}
  private current(){
    const run=this.store.get<ChatRun>('chat-run',this.runId)
    const saved=run?.directCheckpoint?.team
    if(!run || run.cancelRequested || run.cancelled || !run.directCheckpoint ||
        !saved || saved.format!==1 || saved.scope!==this.data.scope || saved.revision!==this.data.revision)
      throw Error('Stale or cancelled team checkpoint')
    return {run,checkpoint:run.directCheckpoint}
  }
  // All mutations are synchronous. Reverse the in-memory edits if a nested reservation,
  // version check or outer COMMIT fails. Publish the timeline only after COMMIT.
  change<T>(work:(next:TeamCheckpoint)=>T):T {
    const old=new Map(this.runtime.ledgers)
    const before=new Map([...new Set(old.values())].map(l=>[l,l.snapshot()]))
    const next={...this.data,jobs:[...this.data.jobs]}
    let value:T
    try{
      value=this.store.atomic(()=>{
        this.current()
        const result=work(next)
        const {run,checkpoint}=this.current()
        Object.assign(next,snapshot(this.runtime,this.store,this.runId))
        next.revision++
        this.store.put('chat-run',this.runId,{...run,directCheckpoint:{...checkpoint,team:next}})
        return result
      })
    }catch(error){
      this.runtime.ledgers.clear()
      for(const [id,ledger] of old)this.runtime.ledgers.set(id,ledger)
      for(const [ledger,state] of before)ledger.restore(state)
      install(this.runtime,this.data)
      throw error
    }
    this.data=next
    if([...before].some(([ledger,state])=>ledger.marksChanged(state)))this.changed()
    return value
  }
  admission(resuming:boolean) {
    let first=true
    return (steps:number,calls:number,maxSteps:number,maxToolCalls:number)=>{
      this.change(next=>{
        const used=first && !resuming ? undefined : next.admission
        const charged={steps:(used?.steps??0)+steps,calls:(used?.calls??0)+calls,
          maxSteps:Math.min(maxSteps,used?.maxSteps??maxSteps),
          maxToolCalls:Math.min(maxToolCalls,used?.maxToolCalls??maxToolCalls)}
        if(charged.steps>charged.maxSteps || charged.calls>charged.maxToolCalls)
          throw Error('Interrupted team activation budget exhausted')
        next.admission=charged
      })
      first=false
    }
  }
  restore(template:TeamTemplate,create:(stages:StageLedger['stages'])=>StageLedger) {
    this.current()
    const unique=new Set(this.data.jobs)
    const actual=this.store.db.prepare("SELECT id FROM records WHERE kind='work' AND body->>'$.kind'='agent' AND body->>'$.assignmentId'=?").all(this.runId)
    if(actual.some(row=>!unique.has(String(row.id))))throw Error('Untracked team work')
    if(unique.size!==this.data.jobs.length)throw Error('Duplicate team job')
    const work=(id:string)=>{
      if(!unique.has(id))throw Error('Unregistered team job')
      return loadWork(this.store,this.runId,id)
    }
    const ledgers=new Map<string,StageLedger>()
    for(const {parents,identity,generation,snapshot} of this.data.ledgers){
      if(!generation || generation!==parents[0])throw Error('Team generation changed')
      let ledger:StageLedger|undefined
      for(const [index,id] of parents.entries()){
        const parent=id===this.runId?undefined:work(id)
        const input=parent && JSON.parse(parent.prompt!)
        if(index && input?.resumeOf!==parents[index-1])throw Error('Unverified team continuation')
        const stages=parent?teamNode(template,input.teamPath)?.stages:template.root.stages
        if(!stages || ledgers.has(id) || (parent?assistantIdentity(parent):id)!==identity ||
            ledger && stableDigest(ledger.stages)!==stableDigest(stages))throw Error('Team parent changed')
        ledger??=create(stages)
        ledgers.set(id,ledger)
      }
      if(!ledger)throw Error('Missing team parent')
      ledger.restore(snapshot)
      for(const [role,entry] of snapshot.state.entries){
        const item=work(entry.id)
        if(entry.actor!==assistantIdentity(item) || !parents.includes(item.agentId??this.runId) || JSON.parse(item.prompt!).teamPath?.at(-1)!==role ||
            item.stageReview!==(entry.review?.decision??'pending'))throw Error('Stage ownership or review changed')
        if(entry.version)assertReport(item,entry.version.digest)
      }
    }
    if(template.root.stages && !ledgers.has(this.runId))throw Error('Missing root team')
    this.runtime.ledgers=ledgers
    install(this.runtime,this.data)
    return this.data.jobs.map(work)
  }
  // Only accepted dependencies are publication requirements. An unrelated helper
  // starting a new investigation must not revoke a completed review.
  evidence(parent=this.runId) {
    const used=new Map<string,WorkItem>()
    const visit=(id:string)=>{
      const ledger=this.runtime.ledgers.get(id)
      if(!ledger)return
      if(ledger.stopped)throw Error('Team assignment stopped')
      if(id!==this.runId && ledger.pending())throw Error('Nested team approval incomplete')
      for(const [,entry] of ledger.snapshot().state.entries){
        if(entry.review?.decision!=='accept')continue
        const item=loadWork(this.store,this.runId,entry.id)
        if(used.has(item.id))throw Error('Ambiguous stage ownership')
        if(item.stageReview!=='accept' || entry.actor!==assistantIdentity(item) || !entry.version || this.runtime.ledgers.get(item.agentId??this.runId)!==ledger)
          throw Error('Approval no longer applies')
        assertReport(item,entry.version.digest)
        used.set(item.id,item)
        visit(item.id)
      }
    }
    visit(parent)
    return [...used.values()]
  }
  manifest(body:string,index:number){
    this.current()
    const evidence=this.evidence().map(job=>{
      const entry=this.runtime.ledgers.get(job.agentId??this.runId)?.snapshot().state.entries.find(([,e])=>e.id===job.id)?.[1]
      return [job.id,job.agentId,job.assistantId,job.prompt,job.executionPrompt,job.result,job.reportCheckpoints,
        job.fileProposals,job.dependencies,job.connectorReads,job.appEvidence,entry?.review,entry?.selection]
    })
    return stableDigest([this.data.scope,index,body,evidence])
  }
  prepare(body:string,index:number,revisionAttempted?:true) {
    const manifest=this.manifest(body,index)
    const reply={id:stableDigest([this.runId,index]),body,manifest,index,...(revisionAttempted && {revisionAttempted})}
    this.change(next=>{next.prepared=reply})
    return reply
  }
  verify(reply:PreparedReply,index:number){
    const stored=this.current().checkpoint.team?.prepared
    if(!stored || stored.id!==stableDigest([this.runId,index]) || stored.id!==reply.id || stored.body!==reply.body ||
        stored.manifest!==reply.manifest || index!==reply.index ||
        this.manifest(reply.body,index)!==reply.manifest)throw Error('Team publication changed before delivery')
  }
}
function assertReport(job:WorkItem,digest:string){
  const text=(job.result as {report?:string}|undefined)?.report
  if(job.state!=='completed' || job.userStopped || typeof text!=='string' || stableDigest(text)!==digest)
    throw Error('Team report version is no longer available')
}
