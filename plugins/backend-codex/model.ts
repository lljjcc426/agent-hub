import {managedBase,managedDirectBase} from '../../src/managed-instructions.ts'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import {createHash} from 'node:crypto'
import {normalizeUsage,usageFields} from '../../src/model-usage.ts'
import {existsSync} from 'node:fs'
import {checkBudget,protocolBytes,receiptReference,ContextBudgetExceeded} from '../../src/context-budget.ts'
import type { Config } from '../../src/config.ts'
import {hostPrivateFiles} from '../../src/private-files.ts'
import {codexToolBridge} from '../../src/codex-tools.ts'
import {isParallelRead,toolDescriptionName} from '../../src/tool-dispatch.ts'
import {BackendAdapterError} from '../backend-sdk.ts'
import type {BackendIssue} from '../../src/backends/plugin-contract.ts'
import {NativeContext} from './context.ts'
import {workerInputTransport} from './worker-input.ts'
import {codexParameterNames} from './options.ts'

function codexIssue(error:any,willRetry:boolean):BackendIssue|undefined {
 const info=error?.codexErrorInfo
 const kind=typeof info==='string'?info:info&&typeof info==='object'?Object.keys(info)[0]:undefined
 if(!kind)return
 const status=info?.[kind]?.httpStatusCode
 const httpStatus=Number.isInteger(status)&&status>=400&&status<=599?Number(status):undefined
 let code:BackendIssue['code']|undefined
 if(httpStatus===401||kind==='unauthorized')code='auth_required'
 else if(httpStatus===402||['usageLimitExceeded','apiKeySpendLimitExceeded','projectSpendLimitExceeded','organizationSpendLimitExceeded'].includes(kind))code='quota_exhausted'
 else if(httpStatus===429||kind==='rateLimitExceeded')code='rate_limited'
 else if(httpStatus===403)code='provider_rejected'
 else if(kind==='modelNotFound')code='configuration_invalid'
 else if(kind==='contextWindowExceeded')code='context_budget_exceeded'
 else if((httpStatus??0)>=500||['serverOverloaded','httpConnectionFailed','responseStreamConnectionFailed','responseStreamDisconnected','internalServerError','responseTooManyFailedAttempts'].includes(kind))code='transient'
 if(code)return {code,willRetry,httpStatus}
}
export {nativeProtocolHistory} from './context.ts'

import type {Model,ModelRequest,ModelResult,ToolContent} from '../../src/model.ts'
export type {Model,ModelRequest,ModelResult,NativeControl,NativeRequest,ToolSpec,ToolContent} from '../../src/model.ts'
interface RpcMessage { id?: number | string; method?: string; params?: any; result?: any; error?: { code: number; message: string } }

// A managed activation has its own host tools and instructions. Configure the
// app-server at startup as well as the thread: the code-mode tool host is built
// before thread/start and otherwise advertises unrelated native capabilities.
const managedFeatures={apps:false,plugins:false,memories:false,shell_tool:false,unified_exec:false,multi_agent:false,browser_use:false,computer_use:false,image_generation:false,goals:false,sleep_tool:false}
const managedContext={skills:{include_instructions:false},memories:{use_memories:false,generate_memories:false},web_search:'disabled'}
const managedStartup=Object.keys(managedFeatures).flatMap(name=>['--disable',name]).concat(['-c','skills.include_instructions=false','-c','memories.use_memories=false','-c','memories.generate_memories=false'])
export const nativeContextProfile=1

/** Account identity is rechecked before each plugin activation; no credential leaves this process. */
export async function probeCodexAccount(binary:string,args:string[]=[]){
 const client=new AppServer(binary,args,process.cwd())
 const timer=setTimeout(()=>client.fail(new BackendAdapterError('transient',{operation:'probe',reason:'timeout'})),60000)
 try{await client.call('initialize',{clientInfo:{name:'roppo',version:'0.10.0'}});client.notify('initialized');return await client.call('account/read',{refreshToken:false})}
 finally{clearTimeout(timer);await client.close()}
}

export function cliEnvironment(environment?:Record<string,string>){
  const env={...process.env}
  for(const [key,reference] of Object.entries(environment??{})){
    if(process.env[reference]===undefined)throw Error('Missing CLI environment variable '+reference)
    env[key]=process.env[reference]
  }
  return env
}
/** One owned stdio process per activation. Persistent threads survive activations. */
export class CodexModel implements Model {
  constructor(private readonly config: Pick<Config, 'codex' | 'model' | 'effort' | 'turnTimeoutMs'>, private readonly extraArgs: string[] = [],private readonly environment?:Record<string,string>) {}
  describe(){return {id:'codex',kind:'codex',nativeTakeover:true,images:true,resume:true,tools:true,steering:true,promptRefresh:true,model:this.config.model}}
  async expose(threadId:string,cwd:string):Promise<void>{
    const client=new AppServer(this.config.codex,this.extraArgs,cwd,undefined,undefined,undefined,this.environment)
    const timer=setTimeout(()=>client.fail(Error('Expose deadline exceeded')),20000)
    try{
      await client.call('initialize',{clientInfo:{name:'roppo',version:'0.10.0'}})
      client.notify('initialized')
      await client.call('thread/unarchive',{threadId})
    }finally{clearTimeout(timer);await client.close()}
  }
  async history(threadId:string,cwd:string):Promise<any>{
    const client=new AppServer(this.config.codex,this.extraArgs,cwd,undefined,undefined,undefined,this.environment)
    const timer=setTimeout(()=>client.fail(Error('History deadline exceeded')),20000)
    try{await client.call('initialize',{clientInfo:{name:'roppo',version:'0.10.0'}});client.notify('initialized');return (await client.call('thread/read',{threadId,includeTurns:true})).thread}
    finally{clearTimeout(timer);await client.close()}
  }
  async purge(threadId:string,cwd:string){
    const client=new AppServer(this.config.codex,this.extraArgs,cwd,undefined,undefined,undefined,this.environment)
    const timer=setTimeout(()=>client.fail(Error('History deletion deadline exceeded')),20000)
    try{
      await client.call('initialize',{clientInfo:{name:'roppo',version:'0.10.0'},capabilities:{experimentalApi:true}});client.notify('initialized')
      let path:string|undefined
      try{path=(await client.call('thread/read',{threadId,includeTurns:false})).thread.path}catch(error){if(!/not found|no rollout|does not exist|thread not loaded/i.test(String(error)))throw error}
      try{await client.call('thread/delete',{threadId})}catch(error){if(path||!/no rollout found for thread id|thread not found/i.test(String(error)))throw error}
      if(path&&existsSync(path))throw Error('Native rollout remains after deletion')
      let readable=false
      try{await client.call('thread/read',{threadId,includeTurns:true});readable=true}catch(error){if(!/not found|no rollout|does not exist|thread not loaded/i.test(String(error)))throw error}
      if(readable)throw Error('Native history remains readable after deletion')
      return {local:'verified' as const,provider:'not_managed' as const}
    }finally{clearTimeout(timer);await client.close()}
  }
  async catalog(provider?:string):Promise<any>{
    const client=new AppServer(this.config.codex,this.extraArgs,process.cwd(),undefined,undefined,undefined,this.environment)
    const timer=setTimeout(()=>client.fail(Error('Model catalog deadline exceeded')),20000)
    try{
      await client.call('initialize',{clientInfo:{name:'roppo',version:'0.10.0'}});client.notify('initialized')
      const current=(await client.call('config/read',{includeLayers:false})).config.model_provider??'openai'
      if(provider&&!['codex',current].includes(provider))throw Error('Only the configured Codex provider catalog is available: '+current)
      return {...await client.call('model/list',{}),provider:current}
    }
    finally{clearTimeout(timer);await client.close()}
  }
  async run(request: ModelRequest): Promise<ModelResult> {
    const transport=workerInputTransport(request)
    if(transport.encoding)request={...request,input:transport.input,instructions:transport.instructions}
    let bridge:Awaited<ReturnType<typeof codexToolBridge>>|undefined
    let inferenceStarted=false
    const invoke=request.onTool?((name:string,args:unknown,id:string)=>{
      if(request.managed&&!inferenceStarted)return Promise.resolve({success:false,contentItems:[{type:'inputText' as const,text:'Host tools are unavailable before the task turn'}]})
      return request.onTool!(name,args,id)
    }):undefined
    // Disable configured servers in the per-thread managed config below. A
    // startup override for a missing server creates an invalid partial entry.
    let protocolPath:string|undefined,budgetError:ContextBudgetExceeded|undefined
    const context=new NativeContext({instructions:request.instructions,input:request.input,schema:request.schema,tools:request.tools,parameters:request.options?.parameters,...(request.managed?{baseInstructions:request.directTurn?managedDirectBase:managedBase}:{})})
    const check=(phase:string,reserve=false)=>{if(request.contextBudget)checkBudget(context.envelope(),request.contextBudget,'native-protocol',phase,request.onBudget,reserve)}
    const exceeded=(error:unknown)=>{if(!(error instanceof ContextBudgetExceeded))throw error;budgetError??=error;setTimeout(()=>{void client.interrupt()},0)}
    const guardedTool:ModelRequest['onTool']=request.onTool?async(name,args,callId)=>{
      if(budgetError)return {success:false,contentItems:[{type:'inputText',text:'Context budget exceeded; tool was not executed'}]}
      const pending=request.contextBudget?context.tool(callId,name,args):undefined
      try{
        try{check('before_tool',true)}catch(error){exceeded(error);return {success:false,contentItems:[{type:'inputText',text:'Context budget exceeded; tool was not executed'}]}}
        let result:Awaited<ReturnType<NonNullable<ModelRequest['onTool']>>>
        try{result=await invoke!(name,args,callId)}catch(error){result={success:false,contentItems:[{type:'inputText',text:String(error).slice(0,1000)}]}}
        if(request.contextBudget&&protocolBytes(result)>request.contextBudget.toolReserveBytes){
          if(!request.retainToolResult)throw Error('A durable receipt store is required for an oversized native tool result')
          result=receiptReference(result,await request.retainToolResult(callId,result),request.tools?.some(t=>t.name==='router_read')?'router_read':'resource_read')
        }
        if(pending)context.toolResult(pending,result)
        try{check('tool_receipt')}catch(error){exceeded(error)}
        return result
      }finally{if(pending)context.toolReturned(pending)}
    }:undefined
    const search=request.nativeTool==='cached-web-search'?'cached':'disabled'
    let searched=false
    let workerPatch:string|undefined
    let possibleNativeEffect=false
    const client = new AppServer(this.config.codex, [...this.extraArgs,...(request.managed?[...managedStartup,'-c','web_search='+JSON.stringify(search)]:[])], request.cwd,request.onHumanRequest,request.onProgress,guardedTool,this.environment,event=>{if(event.type!=='commit'||request.directTurn)request.onOutput?.(event)},(method,params)=>{
      if(method==='item/completed'&&params?.threadId===client.threadId&&params?.item?.type==='webSearch')searched=true
      if(params?.threadId===client.threadId&&params?.turnId===client.turnId){
        if(method==='turn/diff/updated'&&request.onWorkerPatch&&typeof params.diff==='string')workerPatch=params.diff
        if(method==='item/started'&&!['userMessage','agentMessage','reasoning','plan'].includes(params.item?.type))possibleNativeEffect=true
        if(method==='error'&&typeof params.willRetry==='boolean'){
          const issue=codexIssue(params.error,params.willRetry)
          if(issue)request.onBackendIssue?.(issue)
        }
      }
      if(request.contextBudget&&method==='rawResponseItem/completed'&&params?.threadId===client.threadId&&params?.turnId===client.turnId){
        context.observe(params.item)
        if(!budgetError)try{check('native_item')}catch(error){exceeded(error)}
      }
      if(method==='thread/tokenUsage/updated'&&params?.threadId===client.threadId&&params?.turnId===client.turnId&&params.tokenUsage?.total){
        // Native total is thread-cumulative; last describes this provider step.
        const id='native:'+params.turnId+':'+createHash('sha256').update(JSON.stringify(usageFields.map(key=>params.tokenUsage.total[key]??null))).digest('hex').slice(0,24)
        const window=params.tokenUsage.modelContextWindow
        const usage=normalizeUsage({id,...params.tokenUsage.last,...(Number.isSafeInteger(window)&&window>0?{contextWindowTokens:window}:{})});if(usage)request.onUsage?.(usage)
      }
    })
    const abort = () => client.interrupt()
    request.signal?.addEventListener('abort', abort, { once: true })
    const timeoutMs = this.config.turnTimeoutMs
    const timer = timeoutMs ? setTimeout(() => client.fail(new Error('Turn deadline exceeded; inspect workspace before retrying')), timeoutMs) : undefined
    try {
      if (request.signal?.aborted) throw new Error('Cancelled')
      if(request.contextBudget&&request.workerMcp)throw Error('Legacy MCP history cannot enforce the complete context budget; explicitly rebuild the Worker with host tools')
      check('initial')
      await client.call('initialize', { clientInfo: { name: 'roppo', version: '0.10.0' },capabilities:{experimentalApi:true} })
      client.notify('initialized')
      const options=request.options??{},custom=options.parameters??{}
      for(const key of Object.keys(custom))if(!['thread','turn','config'].includes(key))throw Error('Codex parameters require thread, turn or config namespaces: '+key)
      for(const key of ['maxOutputTokens','maxSteps','maxToolCalls'] as const)if(options[key]!==undefined)throw Error('Codex does not expose the host API limit '+key)
      for(const part of ['thread','turn','config'])if(custom[part]!==undefined&&(!custom[part]||typeof custom[part]!=='object'||Array.isArray(custom[part])))throw Error('Codex '+part+' parameters must be an object')
      const threadOptions=(custom.thread??{}) as Record<string,unknown>,turnOptions=(custom.turn??{}) as Record<string,unknown>,configOptions=(custom.config??{}) as Record<string,unknown>
      const allowedThread=codexParameterNames.thread,allowedTurn=codexParameterNames.turn
      for(const key of Object.keys(threadOptions))if(!allowedThread.includes(key))throw Error('Unsupported or host-owned Codex thread parameter: '+key)
      for(const key of Object.keys(turnOptions))if(!allowedTurn.includes(key))throw Error('Unsupported or host-owned Codex turn parameter: '+key)
      const owned=['threadId','input','outputSchema','developerInstructions','baseInstructions','dynamicTools','cwd','approvalPolicy','permissions','sandbox','config','model','ephemeral','excludeTurns','disabledPluginIds','effort']
      for(const key of [...Object.keys(threadOptions),...Object.keys(turnOptions)])if(owned.includes(key))throw Error('Codex parameter is managed by the host: '+key)
      for(const key of Object.keys(configOptions))if(!codexParameterNames.config.includes(key))throw Error('Unsupported or host-owned Codex config parameter: '+key)
      for(const key of Object.keys(configOptions))if(/^(mcp_servers|plugins|features|permissions|approval_policy|sandbox|model|developer_instructions|base_instructions)(\.|$)/.test(key))throw Error('Codex configuration is managed by the host: '+key)
      const effort=options.effort===null?undefined:options.effort??this.config.effort
      if(options.effort==='none'||options.effort==='minimal'){
        const catalog=await client.call('model/list',{}),model=catalog.data?.find((m:any)=>m.model===(request.model??this.config.model)||m.id===(request.model??this.config.model))
        if(!model?.supportedReasoningEfforts?.some((e:any)=>e.reasoningEffort===effort))throw Error('Codex model has not confirmed support for reasoning effort '+effort)
      }
      let isolated:Record<string,unknown>|undefined
      if(request.managed){
        const effective=(await client.call('config/read',{includeLayers:false,cwd:request.cwd})).config
        const mcp=Object.fromEntries(Object.keys(effective.mcp_servers??{}).map(name=>[name,{enabled:false}]))
        if(request.workerMcp)mcp['workspace-worker']={...request.workerMcp,enabled:true,default_tools_approval_mode:'approve'} as any
        if((request.forkFromThreadId || request.threadId && !request.reuseDynamicTools) && request.tools?.length && guardedTool){
          bridge=await codexToolBridge(request.tools,guardedTool,request.signal,request.role==='router'?'roppo-router':'roppo-worker')
          mcp[bridge.name]={...bridge.config,
            // Keep the local MCP connection open for the host's authorized Direct turn.
            ...(request.directTurn && timeoutMs>300000 ? {tool_timeout_sec:Math.ceil(timeoutMs/1000)} : {}),
          } as any
        }
        const filesystem:Record<string,string>={':root':'deny',':minimal':'read','/opt/homebrew':'read',':tmpdir':'write',':slash_tmp':'write',[request.cwd]:request.sandbox==='workspace-write'?'write':'read'}
        if(request.privateState)filesystem[request.privateState]='deny'
        for(const path of request.attachments??[])filesystem[path]='read'
        for(const path of hostPrivateFiles())filesystem[path]='deny'
        isolated={...managedContext,...(request.directTurn&&request.role==='subagent'?{project_doc_max_bytes:0}:{}),web_search:search,mcp_servers:mcp,plugins:Object.fromEntries(Object.keys(effective.plugins??{}).map(name=>[name,{enabled:false}])),features:managedFeatures,default_permissions:'roppo-managed',permissions:{'roppo-managed':{extends:request.sandbox==='workspace-write'?':workspace':':read-only',filesystem,network:{enabled:false}}}}
      }
      // Codex can expose either an orchestration cell or flat tools for the same CLI.
      // Keep the choice conditional on the surface the model actually received.
      const batchReads=request.managed&&!request.ephemeral&&request.role==='worker'&&guardedTool&&
        request.tools?.some(tool=>tool.name!==toolDescriptionName&&isParallelRead(tool.name))
      const readGuidance=batchReads?'\nWhen several authorized, independent reads have known arguments (for example source and test files), request them together in one model step. If Codex exposes functions.exec, call the current Roppo readers directly in one native cell with Promise.allSettled and inspect each result. With flat tools, use parallel tool calls or code_mode({source}) if offered. Sequence dependent reads, writes and approvals.':''
      const toolGuidance=readGuidance+(bridge?'\nFor this activation use the '+bridge.name+' MCP tools: they expose the current tools and schemas. Older native dynamic tools may remain in history; do not substitute those for this activation’s MCP tools.':'')
      const developerInstructions=request.instructions+toolGuidance
      context.setInstructions(developerInstructions)
      const params = {
        ...threadOptions,
        ...(request.contextBudget&&!request.threadId?{experimentalRawEvents:true,historyMode:'legacy'}:{}),
        ...(request.managed?{baseInstructions:request.directTurn?managedDirectBase:managedBase}:{}),
        cwd: request.cwd, approvalPolicy: request.onHumanRequest||request.operator?'on-request':'never', ...(request.managed?{permissions:'roppo-managed'}:{sandbox:request.sandbox??'read-only'}),
        ...((request.model||(!request.threadId?this.config.model:undefined))?{model:request.model||this.config.model}:{}),
        developerInstructions,
        ...((isolated||Object.keys(configOptions).length)?{config:{...configOptions,...isolated}}:{}),
      }
      const result = request.threadId
        ? await resumeThread(client,{ ...params, threadId: request.threadId, excludeTurns: true },request)
        : request.forkFromThreadId ? await client.call('thread/fork', { ...params, threadId:request.forkFromThreadId, excludeTurns:true, ephemeral:false })
        : await client.call('thread/start', { ...params, ephemeral: request.ephemeral ?? false,...(request.tools?{dynamicTools:request.tools}:{}) })
      const threadId = result.thread.id as string
      protocolPath=result.thread.path
      if(request.contextBudget&&request.threadId&&(!protocolPath||!existsSync(protocolPath)))throw Error('Native history is unavailable for complete budget accounting; explicit context rebuild required')
      context.setPath(protocolPath)
      client.threadId = threadId
      request.onThread?.(threadId)
      if(result.model)request.onModel?.(result.model)
      if(request.managed){
        const status=await client.call('mcpServerStatus/list',{threadId,limit:100})
        const active=(status.data??[]).filter((server:any)=>Object.keys(server.tools??{}).length).map((s:any)=>s.name)
        if(active.some((name:string)=>name!=='workspace-worker'&&name!==bridge?.name))throw Error('Unexpected MCP capability in managed worker: '+active.join(', '))
        if(bridge&&!active.includes(bridge.name))throw Error('Current Agent tools are unavailable in the resumed Codex thread')
        request.onCapabilities?.({mcpServers:active,disabledPlugins:Object.keys((isolated as any).plugins??{}),managed:true})
      }
      if (request.title) await client.call('thread/name/set', { threadId, name: request.title })
      if(request.managed&&request.threadId&&request.compactBeforeTurn)await client.compact(request.signal)
      request.signal?.throwIfAborted()
      if(request.managed&&request.directTurn&&request.threadId){
        const names=request.tools?.map(tool=>tool.name)??[]
        const currentPolicy=request.refreshDirectInstructions?'Current workspace assistant instructions for this and subsequent turns supersede earlier host role and status guidance.\n'+developerInstructions+'\n':''
        const text=request.reuseDynamicTools ? 'Continue your own conversation with the original Roppo tools.' : currentPolicy+'Current direct turn tools: '+names.join(', ')+'. '+(names.includes('direct_delegate')?'Use the current MCP bridge for explicitly requested delegation.':'Complete this turn without temporary assistants.')
        if(request.contextBudget)context.message('developer',text)
        check('refresh')
        await client.call('thread/inject_items',{threadId,items:[{type:'message',role:'developer',content:[{type:'input_text',text}]}]})
      }
      if(request.managed)request.onContextReady?.()
      // Arm completion before starting: notifications may arrive before the RPC reply.
      const completed = client.completion()
      if(request.contextBudget)context.begin()
      check('before_turn',true)
      request.onConfiguration?.({requested:options,sent:{model:result.model??request.model??this.config.model,effort,parameters:custom},confirmed:result.model?{model:result.model}:undefined})
      inferenceStarted=true
      const started = await client.call('turn/start', {
        ...turnOptions,threadId, input: [{ type: 'text', text: request.input },...(request.inputImageUrls??[]).map(url=>({type:'image',url}))],
        ...(!request.operator?{disabledPluginIds:['roppo@roppo-local','agent-hub@agent-hub-local','codex-superagent@codex-superagent-local']}:{}),
        effort,...(Object.keys(request.schema).length?{outputSchema:request.schema}:{}),
      })
      client.turnId = started.turn.id
      request.onTurn?.(client.turnId!)
      request.onActive?.({interrupt:()=>client.interrupt(),refresh:async(instructions:string)=>{const text=instructions+toolGuidance;const p=request.contextBudget?context.message('developer',text):undefined;try{check('refresh');await client.call('thread/inject_items',{threadId,items:[{type:'message',role:'developer',content:[{type:'input_text',text}]}]})}catch(error){if(p)context.discard(p);throw error}},steer:async(text:string,onRead?:()=>void)=>{
        const p=request.contextBudget?context.message('user',text):undefined
        try{check('steer')}catch(error){if(p)context.discard(p);throw error}
        if(onRead)client.inputReceipts.set(text,onRead)
        try{await client.call('turn/steer',{threadId,expectedTurnId:client.turnId,input:[{type:'text',text}]})}
        catch(error){client.inputReceipts.delete(text);if(p)context.discard(p);throw error}
      }})
      if (request.signal?.aborted) await client.interrupt()
      const terminal = await completed
      if(workerPatch)request.onWorkerPatch?.(threadId+':'+client.turnId,workerPatch)
      if(budgetError)throw budgetError
      check('complete')
      if (client.humanRequest) throw new Error('Human input required: ' + client.humanRequest)
      if(terminal.status==='failed'){
        const issue=codexIssue(terminal.error,false)
        if(issue)throw new BackendAdapterError(issue.code,{operation:'run',reason:'provider_status',httpStatus:issue.httpStatus,...(request.managed&&!possibleNativeEffect?{effectFree:true as const}:{})})
      }
      if (terminal.status !== 'completed') throw new Error('Codex turn ' + terminal.status + ': ' + (terminal.error?.message ?? ''))
      const text = client.answer
      if(request.workflowCachedSearch&&!searched)throw Error('未收到缓存网页搜索的执行回执')
      if (!text.trim()) throw new Error('Codex completed without a final answer')
      return { threadId, turnId: client.turnId!, text }
    } finally {
      inferenceStarted=false
      clearTimeout(timer)
      request.signal?.removeEventListener('abort', abort)
      if(request.archiveOnComplete&&client.threadId){
        // Background workers are archived between activations so the desktop
        // does not keep an idle writer lease. Human takeover explicitly exposes them.
        try{await Promise.race([client.call('thread/archive',{threadId:client.threadId}),new Promise((_,reject)=>setTimeout(()=>reject(Error('Archive deadline')),2000))])}catch{}
      }
      try{await client.close()}finally{await bridge?.close()}
    }
  }
}

async function resumeThread(client:AppServer,params:unknown,request:ModelRequest):Promise<any>{
  const until=Date.now()+120000
  for(;;){
    if(request.signal?.aborted)throw Error('Cancelled while waiting for native writer')
    try{return await client.call('thread/resume',params)}
    catch(error){
      if((request.archiveOnComplete||request.resumeArchived)&&String(error).includes('is archived')){await client.call('thread/unarchive',{threadId:request.threadId});continue}
      if(!String(error).includes('active writer')||Date.now()>=until)throw error
      request.onProgress?.('thread/waitingForWriter')
      await new Promise<void>(resolve=>setTimeout(resolve,500))
    }
  }
}

export class AppServer {
  readonly process: ChildProcessWithoutNullStreams
  threadId?: string
  turnId?: string
  answer = ''
  humanRequest?: string
  readonly inputReceipts=new Map<string,()=>void>()
  private id = 0
  private pending = new Map<number, { method:string; resolve: (value: any) => void; reject: (error: Error) => void }>()
  private earlyOutput:RpcMessage[]=[]
  private complete?: (turn: any) => void
  private rejectCompletion?: (error: Error) => void
  private failure?: Error
  private terminal?: any
  private compaction?:{resolve:()=>void;reject:(error:Error)=>void;itemCompleted:boolean;signal?:AbortSignal}
  private outputPhases=new Map<string,'answer'|'commentary'|'final_answer'>()
  private previousFinal?:{id:string;text:string}
  private retainPriorFinal(nextId:string){
    if(this.previousFinal && this.previousFinal.id!==nextId){
      this.onOutput?.({...this.previousFinal,type:'commit',phase:'answer'})
      this.previousFinal=undefined
    }
  }
  constructor(binary: string, args: string[], cwd: string,private readonly onRequest?:ModelRequest['onHumanRequest'],private readonly onProgress?:ModelRequest['onProgress'],private readonly onTool?:ModelRequest['onTool'],environment?:Record<string,string>,private readonly onOutput?:ModelRequest['onOutput'],private readonly onNotification?:(method:string,params:any)=>void) {
    const env=cliEnvironment(environment)
    this.process = spawn(binary, [...args, 'app-server', '--stdio'], { cwd, stdio: 'pipe', shell: false,env })
    // stderr may contain credentials or tool content; diagnostics use protocol errors.
    this.process.stderr.resume()
    createInterface({ input: this.process.stdout }).on('line', line => {
      try { this.receive(JSON.parse(line)) } catch (error) { this.fail(error instanceof Error ? error : new Error('Invalid protocol message')) }
    })
    this.process.on('error', error => this.fail(Object.assign(error,{diagnostic:{reason:'spawn_error'}})))
    this.process.on('exit', (code, signal) => this.fail(Object.assign(new Error('App Server exited: ' + (code ?? signal)),{diagnostic:{reason:'process_exit',exitCode:code}})))
    this.process.stdin.on('error', error => this.fail(error))
  }
  private write(message: RpcMessage): void {
    if (this.failure) throw this.failure
    this.process.stdin.write(JSON.stringify(message) + '\n')
  }
  notify(method: string): void { this.write({ method }) }
  async compact(signal?:AbortSignal){
    const done=new Promise<void>((resolve,reject)=>{this.compaction={resolve,reject,itemCompleted:false,signal}})
    void done.catch(()=>{})
    try{
      await this.call('thread/compact/start',{threadId:this.threadId})
      if(signal?.aborted)await this.interrupt()
      await done
    }finally{this.compaction=undefined;this.turnId=undefined}
  }
  call(method: string, params: unknown): Promise<any> {
    if (this.failure) return Promise.reject(this.failure)
    const id = ++this.id
    return new Promise((resolve, reject) => {
      this.pending.set(id, { method, resolve, reject })
      try { this.write({ id, method, params }) } catch (error) { this.pending.delete(id); reject(error) }
    })
  }
  completion(): Promise<any> {
    const result = new Promise((resolve, reject) => {
      if (this.failure) reject(this.failure)
      else if (this.terminal) resolve(this.terminal)
      else { this.complete = resolve; this.rejectCompletion = reject }
    })
    // The terminal may reject while turn/start is still awaiting its reply.
    void result.catch(() => {})
    return result
  }
  private receive(message: RpcMessage): void {
    if (!message.method) {
      const pending = this.pending.get(Number(message.id))
      if (!pending) return
      this.pending.delete(Number(message.id))
      if (message.error) pending.reject(Object.assign(new Error('RPC ' + message.error.code + ': ' + message.error.message),{diagnostic:{reason:'rpc_rejected',nativeMethod:pending.method,rpcCode:message.error.code}}))
      else {
        // Bind synchronously: readline can deliver more notifications from the same
        // stdout chunk before the awaiting turn/start continuation gets to run.
        if(pending.method==='turn/start')this.turnId=message.result?.turn?.id
        pending.resolve(message.result)
        if(pending.method==='turn/start'&&this.turnId){const buffered=this.earlyOutput.splice(0);for(const event of buffered)this.receive(event)}
      }
      return
    }
    if(message.id!==undefined&&message.method==='item/tool/call'&&this.onTool){
      const p=message.params
      if(this.compaction){this.write({id:message.id,result:{success:false,contentItems:[{type:'inputText',text:'Host tools are unavailable during context compaction'}]}});return}
      void this.onTool(p.tool,p.arguments,p.callId).then(result=>{if(!this.failure)this.write({id:message.id,result})})
        .catch(error=>{if(!this.failure)this.write({id:message.id,result:{contentItems:[{type:'inputText',text:String(error).slice(0,1000)}],success:false}})})
      return
    }
    if (message.id !== undefined && this.onRequest && !this.compaction) {
      const supported=['item/commandExecution/requestApproval','item/fileChange/requestApproval','item/permissions/requestApproval','item/tool/requestUserInput']
      if(supported.includes(message.method)){
        void this.onRequest({id:String(message.id),method:message.method,params:message.params})
          .then(result=>{if(!this.failure)this.write({id:message.id,result})})
          .catch(()=>{void this.interrupt()})
        return
      }
    }
    if (message.id !== undefined) {
      this.humanRequest = message.method
      let result: unknown
      if (message.method === 'item/commandExecution/requestApproval' || message.method === 'item/fileChange/requestApproval') result = { decision: 'decline' }
      else if (message.method === 'item/permissions/requestApproval') result = { permissions: {} }
      else if (message.method === 'item/tool/requestUserInput') result = { answers: {} }
      else {
        this.write({ id: message.id, error: { code: -32601, message: 'Unsupported unattended request' } })
        void this.interrupt()
        return
      }
      this.write({ id: message.id, result })
      void this.interrupt()
      return
    }
    const params = message.params
    if(this.compaction){
      if(params?.threadId!==this.threadId)return
      if(message.method==='turn/started'){
        this.turnId=params.turn?.id
        if(this.compaction.signal?.aborted)void this.interrupt()
      }
      if(this.turnId&&params?.turnId&&params.turnId!==this.turnId)return
      if(message.method==='thread/tokenUsage/updated')this.onNotification?.(message.method,params)
      if(message.method==='item/completed'&&params?.item?.type==='contextCompaction')this.compaction.itemCompleted=true
      if(message.method==='turn/completed'&&params.turn?.id===this.turnId){
        if(params.turn.status==='completed'&&this.compaction.itemCompleted)this.compaction.resolve()
        else this.compaction.reject(Error('Native context compaction did not complete: '+params.turn.status))
      }
      return
    }
    if(!this.turnId&&/^(?:error|item\/(?:started|completed|agentMessage\/delta)|turn\/(?:started|completed|diff\/updated)|thread\/tokenUsage\/updated|rawResponseItem\/completed)$/.test(message.method)){
      if(this.earlyOutput.length>=1000)throw Error('Native output arrived without a confirmed turn')
      this.earlyOutput.push(message);return
    }
    this.onNotification?.(message.method,params)
    if(message.method)this.onProgress?.(message.method)
    if (this.threadId && params?.threadId && params.threadId !== this.threadId) return
    if (message.method === 'turn/started' && params.turn?.id !== this.turnId) return
    if (this.turnId && params?.turnId && params.turnId !== this.turnId) return
    if(message.method==='item/started'&&params?.item?.type==='agentMessage'){
      const {id,phase}=params.item
      if(typeof id==='string'){
        if(phase!=='commentary')this.retainPriorFinal(id)
        this.outputPhases.set(id,phase==='commentary'||phase==='final_answer'?phase:'answer')
        this.onOutput?.({id,type:'start',phase:phase==='commentary'?'commentary':'answer'})
      }
    }
    if(message.method==='item/agentMessage/delta'&&typeof params?.delta==='string'&&typeof params.itemId==='string'){
      const phase=this.outputPhases.get(params.itemId)
      // An item start establishes its phase; unknown or reasoning items are never guessed to be answers.
      if(phase)this.onOutput?.({id:params.itemId,type:'delta',phase:phase==='final_answer'?'answer':phase,text:params.delta})
    }
    if ((message.method === 'item/started' || message.method === 'item/completed') && params?.item?.type === 'userMessage') {
      for(const part of params.item.content??[]){
        const receipt=this.inputReceipts.get(part.text)
        if(receipt){this.inputReceipts.delete(part.text);receipt()}
      }
    }
    if (message.method === 'item/completed' && params?.item?.type === 'agentMessage') {
      const item = params.item
      const phase=item.phase??this.outputPhases.get(item.id)
      if(phase!=='commentary'){
        if(typeof item.id==='string')this.retainPriorFinal(item.id)
        this.answer=item.text??''
        if(phase==='final_answer' && typeof item.id==='string' && this.answer.trim())
          this.previousFinal={id:item.id,text:this.answer}
      }
      if(typeof item.id==='string')this.onOutput?.({id:item.id,type:'end',phase:phase==='commentary'?'commentary':'answer',text:item.text??''})
    }
    if (message.method === 'turn/completed') {
      if (this.turnId && params.turn.id !== this.turnId) return
      this.terminal = params.turn
      this.complete?.(params.turn)
    }
  }
  async interrupt(): Promise<void> {
    if (!this.threadId || !this.turnId || this.failure || this.terminal) return
    try { await this.call('turn/interrupt', { threadId: this.threadId, turnId: this.turnId }) } catch {}
  }
  fail(error: Error): void {
    this.failure ??= error
    for (const pending of this.pending.values()) pending.reject(this.failure)
    this.pending.clear()
    this.rejectCompletion?.(this.failure)
    this.compaction?.reject(this.failure)
  }
  async close(): Promise<void> {
    if (this.process.exitCode !== null || this.process.signalCode !== null || !this.process.pid) return
    const exited = new Promise<void>(resolve => this.process.once('close', () => resolve()))
    this.process.kill('SIGTERM')
    const kill = setTimeout(() => this.process.kill('SIGKILL'), 2000)
    await exited
    clearTimeout(kill)
  }
}
