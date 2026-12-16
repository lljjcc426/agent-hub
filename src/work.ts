import { checkCommand, type Restriction } from './direct-execution-policy.ts'
import type { LatexJob } from './latex-command.ts'
import type { GitIdentitySource } from './git-identity.ts'
import { currentToolName } from './tool-names.ts'
import { stableDigest } from './sources.ts'
import type {ConnectorAccess} from './direct-mcp.ts'
import type {PinnedRead} from './connector-read-grants.ts'
import {hasSystemTerminal,type InputMode} from '#roppo-harness/terminal'
import type { DirectFileProposal } from './direct-proposals.ts'
import {StringDecoder} from 'node:string_decoder'
import {EventEmitter,once} from 'node:events'
import {z} from 'zod'
import {textPage} from './context-budget.ts'
import {resourcePage,maxJobWaitMs} from './execution-limits.ts'
import {execFileSync, type ChildProcess} from 'node:child_process'
import {randomUUID,createHash} from 'node:crypto'
import {openSync,readSync,closeSync,fstatSync,mkdirSync,readFileSync,writeFileSync,existsSync,lstatSync,realpathSync,rmSync} from 'node:fs'
import {dirname,join,resolve,sep} from 'node:path'
import {startSandboxRunner,stopWindowsProcessTree} from './sandbox.ts'
import type {AssistantStage} from './assistant-timeline.ts'
import type {Store} from './store.ts'
import type {Config} from './config.ts'
import {projectWorkspace} from './project-code.ts'
import {hostPrivateFiles} from './private-files.ts'

export const jobInput=z.object({
 id:z.string(),action:z.enum(['read','wait','stop']),yieldMs:z.number().int().min(0).max(maxJobWaitMs).default(5000),
 offset:z.number().int().min(0).default(0),limit:z.number().int().min(1).max(resourcePage.maxCharacters).default(resourcePage.defaultCharacters),
}).strict()
export class WorkItemUnavailable extends Error {constructor(){super('Work item is outside this worker')}}
export class AssistantPartialFailure extends Error {
 constructor(cause:Error,readonly result:unknown){super(cause.message,{cause});this.name=cause.name}
}

export const isDirectWork=(ticketId:string)=>ticketId.startsWith('direct:')
export interface WorkOwner {ticketId:string;assignmentId:string;cwd:string;sandbox:'read-only'|'workspace-write';agentId?:string;depth:number;network?:boolean;reviewBasis?:{attemptId:string;inputDigest:string}}
export const directHostCommandsAllowed=(work:Config['work'], sandbox:WorkOwner['sandbox'])=>
 sandbox==='workspace-write' && work.network
type ShellTool = 'workspace_shell' | 'direct_edit'
export interface WorkItem extends WorkOwner {
  stageReview?: 'pending' | 'accept' | 'revise' | 'superseded' | 'stopped'
  objectiveId?: string
  objectiveScope?: string
  objectiveTodoScope?: string
  reserveForHandoff?: number
  handoffSources?: string[]
  objectiveBudget?: import('#roppo-harness').ObjectiveBudget
  reportCheckpoints?: readonly import('#roppo-harness').ReportCheckpoint[]
  id: string
  kind: 'shell' | 'agent'
  state: 'starting' | 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted'
  connectorReads?: PinnedRead[]
  appEvidence?: ConnectorAccess[]
  fileProposals?: DirectFileProposal[]
  shellTool?: ShellTool
  commandSandbox?:true
  /** Explicitly started for this Direct conversation, within its original workspace grant. */
  backgroundSession?: string
  inputMode?: InputMode
  assistantId?: string
  assistantParentId?: string
  userStopped?: boolean
  messageReceipts?: Record<string,{fingerprint:string;state:'sending'|'sent'}>
  toolDigest?: string
  modelCwd?: string
  patchRoots?: string[]
  contendedRoots?: string[]
  createdAt: number
  startedAt?: number
  endedAt?: number
  collectedAt?: number
  dependencies?: string[]
  timelineTitle?: string
  assistantName?: string
  creationGroup?: string
  timelineStages?: AssistantStage[]
  pid?: number
  command?: string
  prompt?: string
  /** Effective input of a dependent assistant, with its upstream candidate snapshots. */
  executionPrompt?: string
  threadId?: string
  notify: 'auto' | 'held' | 'sent' | 'collected' | 'dropped'
  deadline?: number
  result?: unknown
  exitCode?: number | null
  error?: string
}
export interface WorkHooks {
 agentChanged?(item:WorkItem):void
 directGitSource?(owner:WorkOwner):GitIdentitySource|undefined
 directApprovalMode?(owner:WorkOwner):import('./chat-permissions.ts').ApprovalMode|undefined
 directCommandAccess?(owner:WorkOwner):{sandbox:boolean;localFileAccess:boolean;restrictions?:Restriction[]}
 validChildCommandMount?(owner:WorkOwner,tool:ShellTool):boolean
 valid(owner:WorkOwner):boolean
 directReadPaths?(owner:WorkOwner):string[]
 canReadInput?(input:import('./chat-retained-artifacts.ts').OpenedChatArtifact,owner:WorkOwner):boolean
 capturePatches?(owner:WorkOwner):boolean
 recordPatch?(item:WorkItem,root:string,raw:string):void
 wake(item:WorkItem):void
 expired?(owner:WorkOwner,killed:string[],remaining:string[]):void
 agent(item:WorkItem,signal:AbortSignal):Promise<{threadId:string;result:unknown;fileProposals?:DirectFileProposal[]}>
}
/** A linked checkout is registered by both the worktree and the common repo. A gitfile alone grants nothing. */
export function linkedGitDirectory(cwd:string){
 try{
  if(lstatSync(cwd).isSymbolicLink()||!lstatSync(join(cwd,'.git')).isFile())return
  const options={cwd,encoding:'utf8' as const,timeout:2000,stdio:['ignore','pipe','ignore'] as ['ignore','pipe','ignore']}
  const locations=execFileSync('git',['rev-parse','--path-format=absolute','--git-dir','--git-common-dir'],options).trimEnd().split('\n')
  if(locations.length!==2)return
  const [worktree,common]=locations.map(location=>realpathSync(location))
  if(dirname(worktree!)!==join(common!,'worktrees'))return
  const registered=execFileSync('git',['--git-dir='+common,'worktree','list','--porcelain','-z'],options).split('\0')
  if(registered.includes('worktree '+realpathSync(cwd)))return common
 }catch{return undefined}
}
const terminal=(item:WorkItem)=>!['starting','running'].includes(item.state)
const liveWork="json_extract(body,'$.state') IN ('starting','running')"
const autoWork="json_extract(body,'$.notify')='auto'"
const workTicket="json_extract(body,'$.ticketId')"
const workAssignment="json_extract(body,'$.assignmentId')"
/** Work survives a model turn. A process restart interrupts work rather than silently replaying it. */
export class WorkManager {
 private agents=new Map<string,{controller:AbortController;promise:Promise<void>}>()
 private readonly completions = new EventEmitter()
 private waits=new Map<string,number>()
 private runners=new Map<string,ChildProcess>()
 private stopping=false
  readonly recovered:Promise<void>
 private readonly pollItems
 private readonly liveItems
 private readonly byTicket
 private readonly countTicketAgents
 private readonly byAssignment
 private readonly autoByAssignment
 readonly directory:string
 constructor(readonly store:Store,readonly config:Config,private hooks:WorkHooks){
  const db=store.db
  db.exec(`
   CREATE INDEX IF NOT EXISTS work_ticket ON records(${workTicket}) WHERE kind='work';
   CREATE INDEX IF NOT EXISTS work_live_assignment ON records(${workTicket},${workAssignment})
     WHERE kind='work' AND ${liveWork};
   CREATE INDEX IF NOT EXISTS work_needs_poll ON records(json_extract(body,'$.state'))
     WHERE kind='work' AND (${liveWork} OR ${autoWork});
  `)
  // ORDER BY rowid otherwise encourages SQLite to walk every completed job on every tick.
  this.pollItems=db.prepare(`SELECT id FROM records INDEXED BY work_needs_poll WHERE kind='work' AND (${liveWork} OR ${autoWork}) ORDER BY rowid`)
  this.liveItems=db.prepare(`SELECT body FROM records INDEXED BY work_live_assignment WHERE kind='work' AND ${liveWork} ORDER BY rowid`)
  this.countTicketAgents=db.prepare(`SELECT COUNT(*) AS count FROM records WHERE kind='work' AND ${workTicket}=? AND json_extract(body,'$.kind')='agent'`)
  this.byTicket=db.prepare(`SELECT body FROM records WHERE kind='work' AND ${workTicket}=? ORDER BY rowid`)
  this.byAssignment=db.prepare(`SELECT body FROM records WHERE kind='work' AND ${liveWork} AND ${workTicket}=? AND ${workAssignment}=? ORDER BY rowid`)
  this.autoByAssignment=db.prepare(`SELECT body FROM records WHERE kind='work' AND ${liveWork} AND ${autoWork} AND ${workTicket}=? AND ${workAssignment}=? ORDER BY rowid`)
  this.directory=join(config.stateDir,'jobs');mkdirSync(this.directory,{recursive:true,mode:0o700})
  const interrupted=this.live()
  for(const item of interrupted){
   // The runner's parent/lock monitor kills its own process group. Never signal a stale PID here.
   this.put({...item,state:'interrupted',endedAt:Date.now(),error:'Host restarted; inspect the retained output before repeating work'})
  }
  this.recovered=(async()=>{
   const shells=interrupted.filter(w=>w.kind==='shell');if(!shells.length)return
   for(let n=0;n<35;n++){
    const waiting=shells.filter(w=>this.previousRunnerMayBeAlive(w))
    if(!waiting.length)return
    await new Promise(r=>setTimeout(r,100))
   }
   throw Error('Previous managed command shutdown is not confirmed; inspect retained jobs before resuming')
  })()
  void this.recovered.catch(()=>{})
 }
 private decode(rows:Record<string,unknown>[]){return rows.map(row=>JSON.parse(String(row.body)) as WorkItem)}
 private live(){return this.decode(this.liveItems.all())}
 private assigned(ticketId:string,assignmentId:string){return this.decode(this.byAssignment.all(ticketId,assignmentId))}
 countAgents(ticketId:string) {return Number(this.countTicketAgents.get(ticketId)!.count)}
 list(ticketId?:string){return ticketId?this.decode(this.byTicket.all(ticketId)):this.store.list<WorkItem>('work')}
 private previousRunnerMayBeAlive(item:WorkItem){
  if(existsSync(join(this.directory,item.id+'.result.json')))return false
  if(!item.pid)return true
  try{process.kill(item.pid,0)}catch(error){return (error as NodeJS.ErrnoException).code!=='ESRCH'}
  // A reboot or PID reuse can put an unrelated process under a historical PID.
  // The managed wrapper receives the unique job specification as its final argument.
  const spec=join(this.directory,item.id+'.spec.json')
  try{
   if(process.platform==='linux'){
    const args=readFileSync('/proc/'+item.pid+'/cmdline','utf8').split('\0').filter(Boolean)
    return args.at(-1)===spec&&args.at(-2)?.endsWith('/work-runner.ts')===true
   }
   if(process.platform==='darwin'){
    const command=execFileSync('/bin/ps',['-ww','-p',String(item.pid),'-o','command='],{encoding:'utf8',timeout:1000,stdio:['ignore','pipe','ignore']}).trimEnd()
    return !command||command.endsWith('/work-runner.ts '+spec)
   }
  }catch{/* Without a reliable identity or exit receipt, keep waiting. */}
  return true
 }
 workspaceBusy(cwd:string){
  return this.store.db.prepare("SELECT body FROM records WHERE kind='work' AND json_extract(body,'$.kind')='shell' AND json_extract(body,'$.cwd')=? AND json_extract(body,'$.state') IN ('starting','running','interrupted','cancelled')").all(cwd)
    .some(row=>this.mayStillWriteHistory(JSON.parse(String(row.body))))
 }
 mayStillWriteHistory(item:WorkItem){
  if(!terminal(item)||this.agents.has(item.id))return true
  if(item.kind!=='shell')return false
  const runner=this.runners.get(item.id)
  if(runner?.pid&&runner.exitCode===null&&runner.signalCode===null)return true
  if(item.state==='completed'||item.state==='failed'||!item.pid)return false
  return this.previousRunnerMayBeAlive(item)
 }
 private put(item:WorkItem){
  this.store.put('work',item.id,item)
  if(item.kind==='agent' && isDirectWork(item.ticketId))this.hooks.agentChanged?.(item)
  if(terminal(item))this.completions.emit(item.id)
  return item
 }
 private assert(owner:WorkOwner){if(this.stopping||!this.hooks.valid(owner))throw Error('This assignment no longer owns work tools')}
 private matching(owner:WorkOwner,item:WorkItem){return item.ticketId===owner.ticketId&&item.assignmentId===owner.assignmentId&&item.agentId===owner.agentId}
 private own(owner:WorkOwner,id:string){this.assert(owner);const item=this.store.get<WorkItem>('work',id);if(!item||!this.matching(owner,item))throw new WorkItemUnavailable();return item}
 private key(owner:WorkOwner,requestId:string){return owner.ticketId+':'+owner.assignmentId+':'+(owner.agentId??'root')+':'+requestId}
 /** Approved shell work uses the host permission receipt ID as its execution request key. */
 rememberAgentMessage(owner:WorkOwner,requestId:string,id:string,fingerprint:string,state:'sending'|'sent'){
  return this.store.atomic(()=>{
   const item=this.agentItem(owner,id),key=this.key(owner,requestId)
   const previous=this.store.get<string>('work-request',key)
   if(previous && previous!==id)throw Error('Assistant message key was reused')
   this.store.put('work-request',key,id)
   this.put({...item,messageReceipts:{...item.messageReceipts,[requestId]:{fingerprint,state}}})
  })
 }
 findRequest(owner:WorkOwner,requestId:string){
  const id=this.store.get<string>('work-request',this.key(owner,requestId))
  return id ? this.own(owner,id) : undefined
 }
 matchesRequest(item:WorkItem,requestId:string){return this.store.get<string>('work-request',this.key(item,requestId))===item.id}
 /** User-facing shell history. Old jobs lack shellTool, but their exact owner/request link was
  * committed with the job. Permission-backed edits and commands can share the same shell process type. */
 shellCommands(ticketId:string){
  const jobs=this.list(ticketId).filter(job=>job.kind==='shell')
  const legacy=new Map(jobs.filter(job=>!job.shellTool).map(job=>[job.id,job]))
  if(!legacy.size)return jobs.filter(job=>currentToolName(job.shellTool ?? '')==='workspace_shell')
  const commands=new Set<string>()
  const requests=this.store.db.prepare("SELECT id,body FROM records WHERE kind='work-request' AND id>=? AND id<?")
  const action=this.store.db.prepare("SELECT json_extract(body,'$.tool') AS tool FROM records WHERE kind='chat-permission' AND id=?")
  for(const row of requests.iterate(ticketId+':',ticketId+';')){
   const job=legacy.get(JSON.parse(String(row.body)))
   if(!job)continue
   const key=String(row.id),prefix=this.key(job,'')
   if(!key.startsWith(prefix))continue
   const requestId=key.slice(prefix.length),permission=action.get(requestId)
   // A missing host receipt cannot establish a user command. Raw tool request IDs
   // predate approval-backed shell jobs and remain valid for ordinary commands.
   const isCommand=permission ? currentToolName(String(permission.tool))==='workspace_shell' : !/^permission:[a-f0-9]{64}$/.test(requestId)
   if(isCommand)commands.add(job.id)
  }
  return jobs.filter(job=>currentToolName(job.shellTool ?? '')==='workspace_shell'||commands.has(job.id))
 }
 private create(owner:WorkOwner,kind:WorkItem['kind'],requestId:string,body:{command?:string;prompt?:string;connectorReads?:PinnedRead[];shellTool?:ShellTool;inputMode?:InputMode;backgroundSession?:string;commandSandbox?:true;timelineTitle?:string;assistantName?:string;creationGroup?:string;assistantId?:string;assistantParentId?:string}){
  this.assert(owner)
  const key=this.key(owner,requestId),previous=this.store.get<string>('work-request',key)
  if(previous){
   const item=this.own(owner,previous)
   const changedReads =
     (item.connectorReads || body.connectorReads) &&
     stableDigest(item.connectorReads ?? []) !== stableDigest(body.connectorReads ?? [])
   if (
     item.kind !== kind ||
     item.inputMode !== body.inputMode ||
     item.commandSandbox !== body.commandSandbox ||
     item.backgroundSession !== body.backgroundSession ||
     item.command !== body.command ||
     item.prompt !== body.prompt ||
     changedReads ||
     (item.shellTool && currentToolName(item.shellTool) !== body.shellTool)
   )
     throw Error('Work request id reused with different content')
   return {item,fresh:false}
  }
  return this.store.atomic(()=>{
   const item:WorkItem={...owner,...body,id:randomUUID(),kind,state:'starting',createdAt:Date.now(),notify:'auto'}
   this.put(item);this.store.put('work-request',key,item.id);return {item,fresh:true}
  })
 }
 async shell(owner:WorkOwner,command:string,requestId:string,yieldMs=5000,writablePaths?:string[],shellTool:ShellTool='workspace_shell',inputMode?:InputMode,backgroundSession?:string,localFileAccess=false,latex?:LatexJob,commandTimeoutMs?:number){
  const hostExecution=isDirectWork(owner.ticketId)
  const scopedChild=!!owner.agentId && hostExecution
  const access=hostExecution ? this.hooks.directCommandAccess?.(owner) : undefined
  if(access && shellTool==='workspace_shell')checkCommand(command,access.restrictions)
  const commandSandbox=hostExecution && shellTool==='workspace_shell' &&
    ((access?.sandbox ?? scopedChild) || this.hooks.directApprovalMode?.(owner)!=='full')
  if(latex && (!hostExecution || scopedChild || shellTool!=='workspace_shell'))throw Error('LaTeX builds require the primary workspace')
  if(scopedChild && (!this.hooks.validChildCommandMount?.(owner,shellTool) || writablePaths?.length || backgroundSession))
    throw Error('Command is outside the assigned workspace')
  if(inputMode==='terminal'&&!hasSystemTerminal())throw Error('terminal_unavailable: Use inputMode=pipe on this host.')
  if(hostExecution){
   if(owner.sandbox!=='workspace-write')throw Error('Host commands require a writable workspace')
   if(!latex && shellTool==='workspace_shell' && (!directHostCommandsAllowed(this.config.work,owner.sandbox) || owner.network!==true))
    throw Error('Host commands require a network-enabled workspace')
  }else{
   const driver=this.config.work.sandboxDriver
   if(driver==='disabled')throw Error('Managed shell is disabled; configure a sandbox driver before requesting commands')
   if(driver==='seatbelt'&&process.platform!=='darwin')throw Error('Seatbelt sandbox requires macOS')
   if(driver==='bubblewrap'&&process.platform!=='linux')throw Error('Bubblewrap sandbox requires Linux')
  }
  // Authorize transient read grants before reserving a job that would need a runner.
  const directReadPaths=commandSandbox ? this.hooks.directReadPaths?.(owner)??[] : []
  const {item,fresh}=this.create(owner,'shell',requestId,{command,shellTool,inputMode,...(backgroundSession && {backgroundSession}),...(commandSandbox && {commandSandbox:true})})
  if(fresh){
   const allRoots=[...new Set([...(owner.sandbox==='workspace-write'?[owner.cwd]:[]),...(writablePaths??[])].map(p=>resolve(p)))]
   const roots=allRoots.filter(p=>!allRoots.some(parent=>parent!==p&&p.startsWith(parent+sep)))
   item.patchRoots=roots
   // Concurrent host jobs may share a goal workspace. Never assign a shared snapshot to either writer.
   const canonical=(path:string)=>{try{return realpathSync(path)}catch{return resolve(path)}}
   const overlaps=(left:string,right:string)=>{
    const a=canonical(left),b=canonical(right)
    return a===b||a.startsWith(b+sep)||b.startsWith(a+sep)
   }
   for(const other of this.live().filter(job=>job.kind==='shell'&&job.id!==item.id)){
    if(existsSync(join(this.directory,other.id+'.result.json')))continue
    const theirs=other.patchRoots??(other.sandbox==='workspace-write'?[other.cwd]:[])
    const conflict=roots.filter(root=>theirs.some(path=>overlaps(root,path)))
    if(!conflict.length)continue
    item.contendedRoots=[...new Set([...(item.contendedRoots??[]),...conflict])]
    this.put({...other,contendedRoots:[...new Set([...(other.contendedRoots??[]),...theirs.filter(path=>conflict.some(root=>overlaps(root,path)))])]})
   }
   this.put(item)
   const patchRoots=!scopedChild && this.hooks.capturePatches?.(owner)?roots.filter(root=>!item.contendedRoots?.includes(root)):[]
   const spec=join(this.directory,item.id+'.spec.json')
   const gitDirectory=owner.cwd===projectWorkspace(this.config.stateDir,owner.ticketId)?undefined:linkedGitDirectory(owner.cwd)
   const attachments=scopedChild ? [] : this.store.list<any>('asset').filter(a=>a.ticketId===owner.ticketId&&(a.kind!=='chat-artifact-input'||this.hooks.canReadInput?.(a,owner))).map(a=>a.path)
   attachments.push(...directReadPaths)
   const {commitName,commitEmail}=this.config.delivery
   const gitProfile=hostExecution && shellTool==='workspace_shell' && !latex
    ? {...this.hooks.directGitSource?.(owner),commitName,commitEmail} : undefined
   const commandDeadline=commandTimeoutMs===undefined?undefined:item.createdAt+commandTimeoutMs
   writeFileSync(spec,JSON.stringify({id:item.id,commandDeadline,latex,inputMode,gitProfile,patchRoots:patchRoots.map(root=>({root,index:roots.indexOf(root)})),command,cwd:owner.cwd,sandbox:owner.sandbox,codex:this.config.codex,hostExecution,commandSandbox,localFileAccess:hostExecution && (access?.localFileAccess ?? (!scopedChild || localFileAccess)),sandboxDriver:this.config.work.sandboxDriver,network:this.config.work.network&&(owner.network??true),privateState:this.config.stateDir,privatePaths:hostPrivateFiles(),gitDirectory,attachments,writablePaths,hostPid:process.pid,hostLock:join(this.config.stateDir,'host.lock'),directory:this.directory,maxOutputBytes:this.config.work.maxOutputBytes}),{mode:0o600,flag:'wx'})
   try{
    const child=startSandboxRunner(spec,!!inputMode)
    this.runners.set(item.id,child)
    child.once('error',()=>{this.put({...this.store.get<WorkItem>('work',item.id)!,state:'failed',endedAt:Date.now(),error:'Unable to start managed command'})})
    child.once('exit',()=>{this.runners.delete(item.id);const current=this.store.get<WorkItem>('work',item.id);if(current&&['starting','running'].includes(current.state)&&!existsSync(join(this.directory,item.id+'.result.json')))this.put({...current,state:'interrupted',endedAt:Date.now(),error:'Managed runner exited without a durable receipt; inspect retained output before retrying'})})
    await new Promise<void>((resolve,reject)=>{child.once('spawn',()=>resolve());child.once('error',reject)})
    this.put({...this.store.get<WorkItem>('work',item.id)!,state:'running',pid:child.pid})
   }catch(error){this.put({...item,state:'failed',endedAt:Date.now(),error:String(error)})}
  }
  return this.wait(owner,item.id,yieldMs)
 }
 async agent(owner:WorkOwner,prompt:string,requestId:string,connectorReads?:PinnedRead[]){
  return this.agentBatch(owner,[{prompt,requestId,connectorReads}])[0]!
 }
 agentBatch(owner:WorkOwner,requests:readonly {prompt:string;requestId:string;connectorReads?:PinnedRead[]}[]){
  const entries=this.reserveAgents(owner, requests)
  for (const {item,fresh} of entries) if (fresh) void this.runReservedAgent(item)
  return entries.map(({item})=>this.view(this.store.get<WorkItem>('work',item.id)!))
 }
 /** No model or tool can run until every reservation in this batch has committed. */
 reserveAgents(owner: WorkOwner, requests: readonly {prompt:string;requestId:string;connectorReads?:PinnedRead[];timelineTitle?:string;assistantName?:string;creationGroup?:string;assistantId?:string;assistantParentId?:string}[]) {
  return this.store.atomic(()=>{
   const entries = requests.map(({ requestId, ...body }) => this.create(owner, 'agent', requestId, body),
   )
   if(entries.some(entry=>entry.fresh)){
    if(owner.depth>=this.config.work.maxDepth)throw Error('Subagent depth limit reached')
    if(this.list(owner.ticketId).filter(w=>w.kind==='agent'&&!terminal(w)).length>this.config.work.maxAgents)
     throw Error('Subagent concurrency limit reached')
   }
   return entries
  })
 }
 agentItem(owner:WorkOwner,id:string) {
  const item=this.own(owner,id)
  if(item.kind!=='agent')throw new WorkItemUnavailable()
  return item
 }
 recordAgentDependencies(item:WorkItem,dependencies:string[]) {
  this.put({...item,dependencies})
 }
 recordAssistantStage(owner:WorkOwner,stage:AssistantStage) {
  const item=owner.agentId && this.store.get<WorkItem>('work',owner.agentId)
  if(!item||item.kind!=='agent'||item.assignmentId!==owner.assignmentId||item.ticketId!==owner.ticketId||item.state!=='running')return
  const stages=item.timelineStages??[], last=stages.at(-1)
  if(stages.length>=16||stages.some(previous=>previous.id===stage.id))return
  if('title' in stage ? last && 'title' in last && last.title===stage.title && !!last.blocked===!!stage.blocked
    : stages.some(previous=>'title' in previous) || last && 'activity' in last && last.activity===stage.activity)return
  this.put({...item,timelineStages:[...stages,stage]})
 }
 observeAgent(owner:WorkOwner,id:string) {
  const item=this.agentItem(owner,id)
  if(terminal(item)&&(item.notify!=='collected'||item.collectedAt===undefined))
   this.put({...item,notify:'collected',collectedAt:item.collectedAt??Date.now()})
 }
 failReservedAgent(item:WorkItem,error:unknown) {
  const current=this.store.get<WorkItem>('work',item.id)
  if(current?.state==='starting')this.put({...current,state:'failed',endedAt:Date.now(),error:String(error).slice(0,1000)})
 }
 async runReservedAgent(item:WorkItem,executionPrompt?:string) {
   const currentItem=this.store.get<WorkItem>('work',item.id)
   if (currentItem?.state!=='starting') return this.agents.get(item.id)?.promise
   const controller=new AbortController()
   const current=this.put({...currentItem,state:'running',startedAt:Date.now(),...(executionPrompt && {executionPrompt})})
   const promise=Promise.resolve().then(()=>{
    controller.signal.throwIfAborted()
    return this.hooks.agent(current,controller.signal)
   }).then(result=>{
    const latest=this.store.get<WorkItem>('work',item.id)!
    if(terminal(latest)||this.stopping)return
    this.put({...latest,state:'completed',endedAt:Date.now(),threadId:result.threadId,result:result.result,...(result.fileProposals?.length?{fileProposals:result.fileProposals}:{})})
   }).catch(error=>{
    const latest=this.store.get<WorkItem>('work',item.id)!
    if(!terminal(latest))this.put({...latest,state:controller.signal.aborted?'cancelled':'failed',endedAt:Date.now(),error:String(error).slice(0,1000),
      ...(!controller.signal.aborted && error instanceof AssistantPartialFailure && {result:error.result})})
   }).finally(async()=>{
    await this.cancelOwned(item.ticketId,item.assignmentId,item.id,'Subagent ended')
    this.agents.delete(item.id)
   })
   this.agents.set(item.id,{controller,promise})
   return promise
 }
 /** Wait on actual agent transitions. Ordinary successes are delivered together. */
 async waitAgents(owner: WorkOwner, groups: readonly (readonly string[])[], signal: AbortSignal, urgent: (item: WorkItem) => boolean, watchUrgent: Iterable<string> = []) {
  const keys = [...new Set([...groups.flat(), ...watchUrgent])]
  if (!keys.length) return []
  let changed: (() => void) | undefined
  const notify = () => changed?.()
  for (const id of keys) {
   this.waits.set(id, (this.waits.get(id) ?? 0) + 1)
   this.completions.on(id, notify)
  }
  signal.addEventListener('abort', notify, { once: true })
  try {
   for (;;) {
    signal.throwIfAborted()
    const current = keys.map(id => this.own(owner, id))
    if (current.some(item => item.kind !== 'agent')) throw new WorkItemUnavailable()
    const done = current.filter(terminal)
    const finished = new Set(done.map(item => item.id))
    const ready = new Set(groups.filter(group => group.length && group.every(id => finished.has(id))).flat())
    const deliver = done.some(urgent) ? done : done.filter(item => ready.has(item.id))
    if (deliver.length) {
     return deliver.map(item => this.view(item.notify === 'auto' ? this.put({...item, notify:'collected'}) : item))
    }
    // The snapshot and registration of this resolver complete in one JS turn.
    await new Promise<void>(resolve => { changed = resolve })
   }
  } finally {
   signal.removeEventListener('abort', notify)
   for (const id of keys) {
    this.completions.off(id, notify)
    const count = this.waits.get(id)! - 1
    if (count) this.waits.set(id,count)
    else this.waits.delete(id)
   }
  }
 }
 async waitForCompletion(owner:WorkOwner,id:string,signal:AbortSignal){
  // Register before yielding. The host tick and subprocess exit handlers publish terminal states.
  let item=this.own(owner,id)
  while(!terminal(item)){
   await once(this.completions,id,{signal})
   item=this.own(owner,id)
  }
  signal.throwIfAborted()
  return this.view(item.notify==='auto'?this.put({...item,notify:'collected'}):item)
 }
 async wait(owner:WorkOwner,id:string,yieldMs=0){
  this.own(owner,id)
  const until=Date.now()+Math.min(maxJobWaitMs,Math.max(0,yieldMs))
  this.waits.set(id,(this.waits.get(id)??0)+1)
  try{do{
   await this.tick()
   let item=this.own(owner,id)
   if(terminal(item)||Date.now()>=until){
    if(terminal(item)&&item.notify==='auto')item=this.put({...item,notify:'collected'})
    return this.view(item)
   }
   await new Promise(resolve=>setTimeout(resolve,30))
  }while(true)}finally{const n=(this.waits.get(id)??1)-1;if(n)this.waits.set(id,n);else this.waits.delete(id)}
 }
 view(item:WorkItem,offset=0,limit=resourcePage.defaultCharacters){
  const path=join(this.directory,item.id+'.output')
  let characters=0,window=''
  if(existsSync(path)){
   const fd=openSync(path,'r'),decoder=new StringDecoder('utf8'),buffer=Buffer.allocUnsafe(64*1024)
   const collect=(chunk:string)=>{
    const start=Math.max(0,offset-characters),end=Math.min(chunk.length,offset+limit+1-characters)
    if(start<end)window+=chunk.slice(start,end)
    characters+=chunk.length
   }
   try{
    let length
    while((length=readSync(fd,buffer,0,buffer.length,null))>0)collect(decoder.write(buffer.subarray(0,length)))
    collect(decoder.end())
   }finally{closeSync(fd)}
  }
  const output=textPage(window,0,limit).text,next=offset+output.length
  const {objectiveId,objectiveScope,objectiveTodoScope,reserveForHandoff,objectiveBudget,handoffSources,reportCheckpoints,patchRoots,contendedRoots,reviewBasis,shellTool,fileProposals,executionPrompt,appEvidence,messageReceipts,toolDigest,assistantParentId,assistantName,userStopped,startedAt,collectedAt,dependencies,timelineTitle,timelineStages,creationGroup,...publicItem}=item
  return {...publicItem,output,outputOffset:offset,nextOffset:next<characters?next:null,outputCharacters:characters,resource:'job/'+item.id}
 }
 read(owner:WorkOwner,id:string,offset=0,limit=resourcePage.defaultCharacters){return this.view(this.own(owner,id),offset,limit)}
 directProposalJob(owner:WorkOwner,id:string){
  try {
   const job=this.own(owner,id)
   if(job.kind==='agent'&&job.state==='completed'&&job.fileProposals?.length)
    return {prompt:job.executionPrompt ?? job.prompt!,proposals:job.fileProposals,connectorReads:job.connectorReads}
  } catch(error) { if(!(error instanceof WorkItemUnavailable))throw error }
  return undefined
 }
 async sendInput(owner:WorkOwner,id:string,text:string,eof:boolean,request:string,expectedSandbox?:boolean){
  this.assert(owner)
  const item=this.own(owner,id)
  if(expectedSandbox!==undefined && (item.commandSandbox===true)!==expectedSandbox)
   throw Error('This command belongs to a request with a different execution mode')
  if(item.kind!=='shell'||!item.inputMode)throw Error('stdin_closed: Start an interactive command first.')
  if(typeof text!=='string'||text.length>8192||(!text&&!eof))throw Error('Supply text or eof=true.')
  const key=JSON.stringify([id,request]),digest=createHash('sha256').update(JSON.stringify([text,eof])).digest('hex')
  const saved=this.store.get<{digest:string;accepted:boolean}>('work-input',key)
  if(saved){
   if(saved.digest===digest&&saved.accepted)return {id,accepted:true}
   throw Error('Input outcome unknown or ID reused. Inspect the job before sending more.')
  }
  const runner=this.runners.get(id)
  if(terminal(item)||!runner?.connected)throw Error('stdin_closed: The command has ended.')
  this.store.put('work-input',key,{digest,accepted:false})
  await new Promise<void>((resolve,reject)=>{
   const finish=(error?:Error)=>{
    clearTimeout(timer);runner.off('message',reply);runner.off('exit',lost)
    if(error)reject(error);else resolve()
   }
   const lost=()=>finish(Error('Input acknowledgment lost. Inspect the job before sending more.'))
   const reply=(raw:unknown)=>{
    const message=raw as {request?:string;accepted?:boolean;error?:string}
    if(message?.request===request)finish(message.accepted?undefined:Error(message.error??'Input was rejected'))
   }
   const timer=setTimeout(lost,5000)
   runner.on('message',reply);runner.once('exit',lost)
   runner.send({request,text,eof},error=>{if(error)finish(error)})
  })
  this.store.put('work-input',key,{digest,accepted:true})
  return {id,accepted:true}
 }
 async inspectJob(owner:WorkOwner,input:z.infer<typeof jobInput>){
  if(input.action==='read')return this.read(owner,input.id,input.offset,input.limit)
  const view=input.action==='wait'?await this.wait(owner,input.id,input.yieldMs):await this.stop(owner,input.id)
  return input.offset===0&&input.limit===resourcePage.defaultCharacters?view:this.read(owner,input.id,input.offset,input.limit)
 }
 // Terminal shell receipts already know their character length. Read a bounded UTF-8 suffix
 // instead of scanning a large completed log from the start a second time.
 outputTail(owner:WorkOwner,id:string,characters:number){
  return this.savedOutputTail(this.own(owner,id),characters)
 }
 savedOutputTail(item:WorkItem,characters:number){
  const fd=openSync(join(this.directory,item.id+'.output'),'r')
  try{
   const size=fstatSync(fd).size,buffer=Buffer.alloc(Math.min(size,characters*4+4)),start=size-buffer.length
   let read=0
   while(read<buffer.length){
    const count=readSync(fd,buffer,read,buffer.length-read,start+read)
    if(!count)break
    read+=count
   }
   return buffer.toString('utf8',0,read).slice(-characters)
  }finally{closeSync(fd)}
 }
 active(ticketId:string,assignmentId:string){return this.decode(this.autoByAssignment.all(ticketId,assignmentId))}
 ownsRunningShell(item:WorkItem){
  const child=this.runners.get(item.id)
  return item.kind==='shell'&&item.state==='running'&&this.store.get<WorkItem>('work',item.id)?.state==='running'&&!!child?.pid&&child.pid===item.pid&&
   child.exitCode===null&&child.signalCode===null&&!child.killed
 }
 private collectPatches(item:WorkItem){
  for(const [index,root] of (item.patchRoots??[]).entries()){
   const path=join(this.directory,item.id+'.'+index+'.patch')
   if(!existsSync(path))continue
   try{
    if(!item.contendedRoots?.includes(root)&&this.hooks.valid(item))this.hooks.recordPatch?.(item,root,readFileSync(path,'utf8'))
   }catch{
    this.store.audit({type:'worker_diff_unavailable',ticketId:item.ticketId,jobId:item.id})
   }finally{rmSync(path,{force:true})}
  }
 }
 async tick(){
  if(this.hooks.expired){
   const due=this.live().filter(w=>w.deadline&&Date.now()>=w.deadline&&!w.agentId)
   for(const expired of new Map(due.map(w=>[w.ticketId+':'+w.assignmentId,w])).values()){
    const owned=this.active(expired.ticketId,expired.assignmentId).filter(w=>!w.agentId),killed:string[]=[]
    for(const w of owned){
     this.put({...w,deadline:undefined,notify:w.kind==='shell'?'held':w.notify})
     if(w.kind==='shell'){await this.cancel(this.store.get<WorkItem>('work',w.id)!,'Background turn deadline reached',false);killed.push(w.id)}
    }
    this.hooks.expired(expired,killed,owned.filter(w=>w.kind==='agent').map(w=>w.id))
   }
  }
  for(const row of this.pollItems.all()){
   let item=this.store.get<WorkItem>('work',String(row.id))
   if(!item)continue
   if(item.kind==='shell'&&!terminal(item)){
    const path=join(this.directory,item.id+'.result.json')
    if(existsSync(path)){
     try{const result=JSON.parse(readFileSync(path,'utf8'));if(result.id!==item.id)throw Error('Runner identity mismatch');this.collectPatches(item);item=this.put({...item,state:result.error?'failed':result.exitCode===0?'completed':'failed',endedAt:result.endedAt,exitCode:result.exitCode,result,error:result.error})}
     catch{item=this.put({...item,state:'failed',endedAt:Date.now(),error:'Invalid managed-command result'})}
    }
   }
   if(!terminal(item)&&!this.hooks.valid(item)){await this.cancel(item,'Assignment ended',true);continue}
   if(!terminal(item)&&item.deadline&&Date.now()>=item.deadline&&item.kind==='shell'){
    await this.cancel(item,'Background turn deadline reached',false)
    item=this.store.get<WorkItem>('work',item.id)
    if(!item)continue
   }
   if(terminal(item)&&item.notify==='auto'&&!this.waits.has(item.id)&&!this.stopping&&this.hooks.valid(item)){
    // Queue the wake and record notification in the same transaction.
    this.store.atomic(()=>{const current=this.store.get<WorkItem>('work',item.id)!;if(current.notify==='auto'){this.hooks.wake(current);this.put({...current,notify:'sent'})}})
   }
  }
 }
 turnStarted(ticketId:string,assignmentId:string){for(const w of this.active(ticketId,assignmentId).filter(w=>!w.agentId))this.put({...w,deadline:undefined})}
 turnEnded(ticketId:string,assignmentId:string){
  const deadline=Date.now()+this.config.work.backgroundTimeoutMs
  for(const item of this.active(ticketId,assignmentId).filter(w=>!w.agentId))this.put({...item,deadline})
 }
 async handoff(ticketId:string,assignmentId:string){
  for(const item of this.assigned(ticketId,assignmentId)){
   if(item.kind==='agent')await this.cancel(item,'Human handoff',true)
   else if(!item.agentId){const current=this.store.get<WorkItem>('work',item.id)!;if(!terminal(current))this.put({...current,notify:'held',deadline:undefined})}
  }
 }
 private async cancel(item:WorkItem,reason:string,drop:boolean){
  if(terminal(this.store.get<WorkItem>('work',item.id)!))return
  this.put({...item,state:'cancelled',endedAt:Date.now(),error:reason,notify:drop?'dropped':item.notify})
  if(item.kind==='agent'){
   const active=this.agents.get(item.id);active?.controller.abort();await active?.promise
  }else{
   const child=this.runners.get(item.id)
   if(child?.pid){
    try{process.platform==='win32'?stopWindowsProcessTree(child.pid):process.kill(-child.pid,'SIGTERM')}catch{}
    await new Promise<void>(resolve=>{
     if(child.exitCode!==null||child.signalCode!==null)return resolve()
     const timer=setTimeout(()=>{try{if(child.pid)process.platform==='win32'?stopWindowsProcessTree(child.pid):process.kill(-child.pid,'SIGKILL')}catch{}resolve()},2500)
     child.once('close',()=>{clearTimeout(timer);resolve()})
    })
   }
  }
 }
 async stop(owner:WorkOwner,id:string){await this.cancel(this.own(owner,id),'Cancelled by worker',false);return this.view(this.store.get<WorkItem>('work',id)!)}
 async cancelOwned(ticketId:string,assignmentId:string,agentId:string|undefined,reason:string,cwd?:string){
  for(const item of this.assigned(ticketId,assignmentId).filter(w=>w.agentId===agentId && (!cwd || w.cwd===cwd)))await this.cancel(item,reason,true)
 }
 async endAssignment(ticketId:string,assignmentId:string,completedSession?:string) {
  for (const item of this.assigned(ticketId,assignmentId).filter(w=>!w.agentId)) {
   if (completedSession && item.kind==='shell' && item.backgroundSession===completedSession) {
    // Cancelling an earlier entry may have yielded while this command was exiting.
    const current = this.store.get<WorkItem>('work', item.id)!
    if (!terminal(current)) this.put({...current, notify:'held', deadline:Date.now()+this.config.work.backgroundTimeoutMs})
   } else await this.cancel(item,'Assignment ended',true)
  }
 }
 async close(){
  this.stopping=true
  for(const item of this.live())await this.cancel(item,'Host stopped',true)
  await Promise.allSettled([...this.agents.values()].map(a=>a.promise))
  await Promise.allSettled([...this.runners.values()].map(child=>new Promise<void>(resolve=>{
   if(child.exitCode!==null)return resolve();const timer=setTimeout(()=>{try{if(child.pid)process.kill(-child.pid,'SIGKILL')}catch{}resolve()},3000)
   child.once('close',()=>{clearTimeout(timer);resolve()})
  })))
 }
}
