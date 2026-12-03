import {findTools,toolSummary} from '#roppo-harness'
import {maxWireBytes,maxMcpResultBytes} from './execution-limits.ts'
import {cliMcpTransport,verifyCliMcpGrant} from './cli-mcp-profile.ts'
import {ProcessSource} from './plugin-process.ts'
import {OperationError,type Operation} from './operation-errors.ts'
import type {TaskContinuation} from './task-context.ts'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport,getDefaultEnvironment} from '@modelcontextprotocol/sdk/client/stdio.js'
import {StreamableHTTPClientTransport,StreamableHTTPError} from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import {Ajv} from 'ajv'
import {Ajv2020} from 'ajv/dist/2020.js'
import type {jsonSchemaValidator,JsonSchemaType} from '@modelcontextprotocol/sdk/validation/types.js'
import type {Tool} from '@modelcontextprotocol/sdk/types.js'
import {bodyDigest,stableDigest} from './sources.ts'
import type {Runtime} from './runtime.ts'
import type {AssignedRead,PinnedRead} from './connector-read-grants.ts'
import {isDirectWork,type WorkItem,type WorkOwner} from './work.ts'
import type {ToolContent} from './model.ts'
import type {ToolConnection} from './connector-config.ts'
import {officeAppKinds,type AppToolGrant,type OfficeMcp} from './office-mcp.ts'
import {abortable} from './abortable.ts'

interface Receipt {id:string;ticketId:string;agentId?:string;connection:string;tool:string;fingerprint:string;state:'running'|'complete'|'uncertain';result?:any;reason?:string}
type ToolResult={success:boolean;contentItems:ToolContent[]}
const schemas:jsonSchemaValidator={getValidator<T>(schema:JsonSchemaType){
  const dialect=schema.$schema
  if(dialect&&!['http://json-schema.org/draft-07/schema#','https://json-schema.org/draft/2020-12/schema'].includes(dialect))throw Error('Unsupported tool schema dialect: '+dialect)
  const validator=dialect==='http://json-schema.org/draft-07/schema#'?new Ajv({strict:false,validateFormats:false}):new Ajv2020({strict:false,validateFormats:false})
  const validate=validator.compile(schema)
  return (input:unknown)=>validate(input)?{valid:true as const,data:input as T,errorMessage:undefined}:{valid:false as const,data:undefined,errorMessage:validator.errorsText(validate.errors)}
}}
// Only host-owned types/status metadata are inspected. SDK messages may include
// provider response bodies; never carry them (including as Error.cause) outward.
function toolFailure(operation:Operation,error:unknown,signal?:AbortSignal){
  if(signal?.aborted)return new OperationError(operation,'cancelled')
  if(error instanceof OperationError)return new OperationError(operation,error.code)
  if(error instanceof StreamableHTTPError){
    const code=Object.getOwnPropertyDescriptor(error,'code')?.value
    if(code===401)return new OperationError(operation,'auth_required')
    if(code===403)return new OperationError(operation,'provider_rejected')
    if(code===429)return new OperationError(operation,'rate_limited')
    if(code===408||Number.isInteger(code)&&code>=500&&code<=599)return new OperationError(operation,'transient')
  }
  return new OperationError(operation,'operation_failed')
}
// A changed environment reference is a new credential binding, even when the settings object is reused.
function environmentRevision(config:ToolConnection) {
  const transport=config.transport
  const refs=transport.kind==='stdio'?transport.env:transport.kind==='http'?transport.headerEnv:undefined
  const names=[...new Set(Object.values(refs??{}))].sort()
  return names.length?stableDigest(names.map(name=>[name,process.env[name]??null])):undefined
}
type AuthorizedConnection = { config: ToolConnection; app?: AppToolGrant; environment?:string }
interface Connection {revision:string;client:Client;ready:Promise<Client>;controller:AbortController}
/** Outbound MCP is independent of conversation sources and model backends. */
export class ToolConnections {
  private readonly clients=new Map<string,Connection>()
  private readonly calls=new Map<string,{fingerprint:string;promise:Promise<ToolResult>;controller:AbortController;owner:WorkOwner}>()
  private closing=false
  private readonly shutdown=new AbortController()
  constructor(private readonly host:Runtime,private readonly officeMcp?:OfficeMcp){
    for(const receipt of host.store.list<Receipt>('tool-receipt'))if(receipt.state==='running')host.store.put('tool-receipt',receipt.id,{...receipt,state:'uncertain',reason:'Host stopped during the call; inspect the destination before issuing a new request'})
  }
  configured(){return Object.entries(this.host.config.toolConnections).map(([id,c])=>({id,label:c.label??id,enabled:c.enabled,transport:c.transport.kind,...(c.transport.kind==='cli-mcp'?{workers:c.transport.workers}:{}),allowedTools:c.allowedTools}))}
  receipts(ticketId?:string){return this.host.store.list<Receipt>('tool-receipt').filter(r=>!ticketId||r.ticketId===ticketId).map(({result,fingerprint,...r})=>({...r,resource:'tool-call/'+r.id}))}
  private personalOfficeTools(owner:WorkOwner){
    if(owner.agentId||!this.host.config.work.network||owner.network===false||this.host.delegation.forTicket(owner.ticketId))return false
    const trigger=this.host.taskAuthority(owner.ticketId)?.parentTrigger??this.host.store.tickets.get(owner.ticketId)?.origin.triggerId
    return !!trigger&&!!this.host.chat.permissionActor(trigger,owner.ticketId)
  }
  private grants(owner:WorkOwner):string[]{
    if(isDirectWork(owner.ticketId))return this.host.direct.connections(owner)
    const grants:string[]=this.host.store.get<any>('run',owner.ticketId)?.agentOptions?.toolConnections??[]
    if(!owner.agentId)return grants
    const assigned=this.assignedReads(owner)
    return grants.filter(id=>assigned.some(read=>read.connection===id))
  }
  private assignedReads(owner:WorkOwner):PinnedRead[] {
    const work=owner.agentId&&this.host.store.get<WorkItem>('work',owner.agentId)
    return work&&work.ticketId===owner.ticketId&&work.assignmentId===owner.assignmentId&&work.state==='running'?work.connectorReads??[]:[]
  }
  async pinRead(owner:WorkOwner,read:AssignedRead):Promise<PinnedRead> {
    const match=owner.agentId?this.assignedReads(owner).find(item=>item.tool===read.tool&&item.connection===read.connection&&stableDigest(item.arguments)===stableDigest(read.arguments)):undefined
    if(owner.agentId&&!match)throw Error('Read outside assistant grant')
    const info=await this.permission(owner,read.connection,read.tool)
    if(!info.readOnly || match&&match.revision!==info.version)throw Error('Only current host-declared reads may be delegated')
    return {...read,revision:info.version}
  }
  private allowed(owner:WorkOwner,id:string,expected?:AuthorizedConnection):AuthorizedConnection{
    if(this.closing||!this.host.validWork(owner))throw Error('Assignment capability has ended')
    const kind=officeAppKinds.find(kind=>'@'+kind===id)
    if(kind){
      const app=this.officeMcp&&this.personalOfficeTools(owner)?this.officeMcp.access(kind):undefined
      if(!app||expected&&expected.app?.id!==app.id)throw Error('App connection is unavailable for this Chat task')
      return {config:app.config,app}
    }
    const grant=this.grants(owner)
    const connection=this.host.config.toolConnections[id]
    const environment=connection&&environmentRevision(connection)
    if(expected&&(expected.config!==connection||expected.environment!==environment))throw Error('Tool connection changed during the request')
    if(!grant.includes(id)||!connection?.enabled)throw Error('Tool connection is not enabled for this Worker')
    if(connection.transport.kind==='cli-mcp'){
      const worker=this.host.store.get<{workerId?:string}>('run',owner.ticketId)?.workerId
      if(!worker||!connection.transport.workers.includes(worker))throw Error('CLI profile is not granted to this Worker')
      verifyCliMcpGrant(connection.transport,connection.allowedTools)
    }
    return {config:connection,environment}
  }
  private connect(id:string,c:ToolConnection=this.host.config.toolConnections[id]!,headers?:Record<string,string>,app?:AppToolGrant):Promise<Client>{
    // Deadlines and labels do not change an established transport. Apply the new deadline to the next request.
    const revision=stableDigest([c.transport,c.transport.kind==='cli-mcp'?c.allowedTools:null,environmentRevision(c),app?.id,headers])
    const existing=this.clients.get(id)
    if(existing?.revision===revision)return existing.ready
    if(existing) {existing.controller.abort();void existing.client.close().catch(()=>{})}
    const client=new Client({name:'agenthub-tools',version:'1.0.0'},{capabilities:{},jsonSchemaValidator:schemas})
    const entry:Connection={revision,client,ready:Promise.resolve(client),controller:new AbortController()}
    entry.ready=(async()=>{
      try{
        const resolveEnv=(refs:Record<string,string>)=>Object.fromEntries(Object.entries(refs).map(([key,env])=>{const value=process.env[env];if(!value)throw new OperationError('tool_initialize','configuration_invalid');return [key,value]}))
        const t=c.transport
        if(t.kind==='plugin')throw Error('Native plugin tools do not use an MCP transport')
        const transport=app?this.officeMcp!.transport(app):t.kind==='cli-mcp'?cliMcpTransport(t,c.allowedTools):t.kind==='stdio'?new StdioClientTransport({command:t.command,args:t.args,cwd:t.cwd,env:{...getDefaultEnvironment(),...resolveEnv(t.env)},stderr:'ignore',maxBufferSize:maxWireBytes}):new StreamableHTTPClientTransport(new URL(t.url),{requestInit:{headers:headers??resolveEnv(t.headerEnv),redirect:'error'}})
        client.onclose=()=>{if(this.clients.get(id)===entry)this.clients.delete(id)}
        await client.connect(transport,{timeout:c.timeoutMs,signal:entry.controller.signal});if(this.closing)throw Error('Host is stopping');return client
      }catch(error){await client.close().catch(()=>{});throw toolFailure('tool_initialize',error,entry.controller.signal)}
    })()
    this.clients.set(id,entry)
    void entry.ready.catch(()=>{if(this.clients.get(id)===entry)this.clients.delete(id)})
    return entry.ready
  }
  private async tools(owner:WorkOwner,id:string,connection:AuthorizedConnection,signal?:AbortSignal):Promise<Tool[]>{
    return this.listDeclared(this.key(id,connection),connection.config,()=>this.allowed(owner,id,connection),signal,undefined,connection.app)
  }
  private key(id:string,connection:AuthorizedConnection){return connection.app?'@office:'+connection.app.id:id}
  closeOffice(id:string){void this.closeClient('@office:'+id)}
  async inspect(id:string){
    const config=this.host.config.toolConnections[id]
    const check=()=>{
      if(this.closing||!config?.enabled||config!==this.host.config.toolConnections[id])throw Error('Connection unavailable')
      if(config.transport.kind==='cli-mcp')verifyCliMcpGrant(config.transport,config.allowedTools)
    }
    check()
    return this.listDeclared(id,config!,check,AbortSignal.any([this.shutdown.signal,AbortSignal.timeout(config!.timeoutMs)]))
  }
  private async listDeclared(id:string,config:ToolConnection,check:()=>void,signal?:AbortSignal,headers?:Record<string,string>,app?:AppToolGrant):Promise<Tool[]>{
    if(config.transport.kind==='plugin'){
      const source=this.host.sources.get(config.transport.sourceId)
      if(!(source instanceof ProcessSource)||!this.host.config.sources.find(s=>s.id===source.config.id)?.enabled)throw Error('Plugin connection is unavailable')
      return source.pkg.manifest.tools.filter(t=>config.allowedTools.includes(t.name)).map(t=>({name:t.name,description:t.description,inputSchema:t.inputSchema as Tool['inputSchema']}))
    }
    let client:Client
    try{client=await abortable(this.connect(id,config,headers,app),signal)}catch(error){throw toolFailure('tool_initialize',error,signal)}
    const result:Tool[]=[],seen=new Set<string>();let cursor:string|undefined
    do{
      signal?.throwIfAborted();check()
      const page=await client.listTools(cursor?{cursor}:{},{timeout:config.timeoutMs,signal}).catch(error=>{throw toolFailure('tool_catalog',error,signal)})
      result.push(...page.tools);cursor=page.nextCursor
      if(result.length>20_000||seen.size>=1_000||cursor&&seen.has(cursor))throw Error('Tool catalog pagination did not finish')
      if(cursor)seen.add(cursor)
    }while(cursor)
    check()
    return result.filter(t=>config.allowedTools.includes(t.name))
  }
  // These sessions belong to a host connector and never appear in a Worker's
  // raw MCP catalogue. The caller applies repository and operation grants.
  inspectManaged(id:string,config:ToolConnection,headers:Record<string,string>,signal?:AbortSignal){
    return this.listDeclared('@managed:'+id,config,()=>this.shutdown.signal.throwIfAborted(),
      AbortSignal.any([this.shutdown.signal,AbortSignal.timeout(config.timeoutMs),...(signal?[signal]:[])]),headers)
  }
  async invokeManaged(id:string,config:ToolConnection,headers:Record<string,string>,tool:Tool,input:Record<string,unknown>,beforeSend:()=>void,signal?:AbortSignal){
    if(!config.allowedTools.includes(tool.name)||tool.execution?.taskSupport==='required')throw new OperationError('tool_initialize','unsupported')
    const valid=schemas.getValidator(tool.inputSchema)(input)
    if(!valid.valid)return {invalid:true} as const
    const key='@managed:'+id
    const bound=AbortSignal.any([this.shutdown.signal,AbortSignal.timeout(config.timeoutMs),...(signal?[signal]:[])])
    const client=await abortable(this.connect(key,config,headers),bound)
    bound.throwIfAborted()
    beforeSend()
    try{return {result:await client.callTool({name:tool.name,arguments:input},undefined,{signal:bound,timeout:config.timeoutMs})} as const}
    catch(error){
      if(!signal?.aborted)void this.closeManaged(id)
      throw toolFailure('tool_initialize',error,bound)
    }
  }
  async closeManaged(id:string){await this.closeClient('@managed:'+id)}
  private async closeClient(key:string){
    const entry=this.clients.get(key)
    if(!entry)return
    this.clients.delete(key)
    entry.controller.abort()
    await entry.client.close().catch(()=>{})
  }
  async permission(owner:WorkOwner,id:string,name:string){
    const connection=this.allowed(owner,id),{config,app}=connection
    const tool=(await this.tools(owner,id,connection,AbortSignal.any([this.shutdown.signal,AbortSignal.timeout(config.timeoutMs)]))).find(t=>t.name===name)
    if(!tool)throw Error('Tool is not advertised by the configured connection')
    return {readOnly:config.transport.kind==='plugin'||config.readOnlyTools?.includes(name)===true,
      version:stableDigest([config,tool.inputSchema,...(app?[app.id]:[]),...(connection.environment?[connection.environment]:[])])}
  }
  async catalog(owner:WorkOwner,selection:{connection?:string;tool?:string;query?:string;offset?:number}={}){
    const ids=this.grants(owner)
    if(owner.agentId) {
      const assigned=this.assignedReads(owner).filter(r=>ids.includes(r.connection)&&(!selection.connection||r.connection===selection.connection)&&(!selection.tool||r.tool===selection.tool))
      const candidates=selection.query?findTools(assigned.map(r=>({...r,name:r.tool})),selection.query,5):assigned
      const result=[]
      for(const read of candidates) {
        await this.pinRead(owner,read)
        result.push({connection:read.connection,tools:[{name:read.tool,arguments:read.arguments}]})
      }
      return result
    }
    const result=[]
    // Broad searches rank the host's granted names before opening any remote catalog.
    if(selection.query&&!selection.connection){
      const allowed=[...ids]
      if(this.officeMcp&&this.personalOfficeTools(owner)) for(const kind of officeAppKinds)
        if(this.officeMcp.access(kind))allowed.push('@'+kind)
      const candidates=allowed.flatMap(id=>this.allowed(owner,id).config.allowedTools.map(name=>({name,connection:id,description:id})))
      return findTools(candidates,selection.query,5).map(({name,connection})=>({connection,tools:[{name}]}))
    }
    if(!selection.connection&&this.officeMcp&&this.personalOfficeTools(owner)){
      for(const kind of officeAppKinds){
        const app=this.officeMcp.access(kind)
        if(app)result.push({connection:'@'+kind,tools:app.config.allowedTools.slice(0,12).map(name=>({name})),...(app.config.allowedTools.length>12&&{nextOffset:12,total:app.config.allowedTools.length})})
      }
    }
    if(!selection.connection && ids.length>8) {
      return [...result,...ids.map(id=>({connection:id,tools:[],count:this.allowed(owner,id).config.allowedTools.length}))]
    }
    for(const id of selection.connection?[selection.connection]:ids){
      const connection=this.allowed(owner,id)
      const signal=AbortSignal.any([this.shutdown.signal,AbortSignal.timeout(connection.config.timeoutMs)])
      const tools=await this.tools(owner,id,connection,signal)
      if(selection.tool&&!tools.some(t=>t.name===selection.tool))throw Error('Tool is not advertised by the configured MCP server')
      if(selection.tool) result.push({connection:id,tools:tools.filter(t=>t.name===selection.tool).map(({name,description,inputSchema,annotations})=>({name,description,inputSchema,annotations}))})
      else if(selection.query) result.push({connection:id,tools:findTools(tools,selection.query,5).map(t=>({name:t.name,description:toolSummary(t.description??'')}))})
      else {
        const offset=selection.offset??0,page=tools.slice(offset,offset+12)
        result.push({connection:id,tools:page.map(({name})=>({name})),...(offset+page.length<tools.length&&{nextOffset:offset+page.length,total:tools.length})})
      }
    }
    return result
  }
  call(owner:WorkOwner,input:{connection:string;tool:string;arguments:Record<string,unknown>;requestId:string},externalSignal?:AbortSignal):Promise<ToolResult>{
    if(owner.agentId)return this.callAssigned(owner,input,externalSignal)
    return this.callGranted(owner,input,externalSignal)
  }
  private async callAssigned(owner:WorkOwner,input:{connection:string;tool:string;arguments:Record<string,unknown>;requestId:string},signal?:AbortSignal){
    const exact={connection:input.connection,tool:input.tool,arguments:input.arguments} as AssignedRead
    await this.pinRead(owner,exact)
    const result=await this.callGranted(owner,input,signal)
    await this.pinRead(owner,exact)
    return result
  }
  private callGranted(owner:WorkOwner,input:{connection:string;tool:string;arguments:Record<string,unknown>;requestId:string},externalSignal?:AbortSignal):Promise<ToolResult>{
    externalSignal?.throwIfAborted()
    const connection=this.allowed(owner,input.connection),{config,app}=connection
    if(!config.allowedTools.includes(input.tool))throw Error('Tool is not allowed on this connection')
    if(config.transport.kind==='plugin')this.pluginAuthorization(owner,input)
    if(JSON.stringify(input.arguments).length>100000)throw Error('Tool arguments exceed 100 KB')
    const id=bodyDigest([owner.ticketId,owner.agentId??'',input.requestId]),fingerprint=stableDigest([input.connection,config,input.tool,input.arguments,...(app?[app.id]:[]),...(connection.environment?[connection.environment]:[])])
    const inflight=this.calls.get(id)
    if(inflight){if(inflight.fingerprint!==fingerprint)throw Error('Tool requestId was reused with different content');return inflight.promise}
    const receipt=this.host.store.get<Receipt>('tool-receipt',id)
    if(receipt){
      if(receipt.fingerprint!==fingerprint)throw Error('Tool requestId was reused with different content or connection configuration')
      if(this.host.store.get<TaskContinuation>('task-continuation',owner.ticketId)?.priorToolCalls.includes(id))return Promise.resolve({success:false,contentItems:[{type:'inputText',text:JSON.stringify({id:receipt.id,state:receipt.state,body:'quarantined',replayed:false})}]})
      return Promise.resolve(this.result(receipt))
    }
    const controller=new AbortController(),signal=AbortSignal.any([controller.signal,AbortSignal.timeout(config.timeoutMs),...(externalSignal?[externalSignal]:[])]),promise=this.execute(owner,input,id,fingerprint,connection,signal).finally(()=>this.calls.delete(id))
    this.calls.set(id,{fingerprint,promise,controller,owner})
    return promise
  }
  private async execute(owner:WorkOwner,input:{connection:string;tool:string;arguments:Record<string,unknown>;requestId:string},id:string,fingerprint:string,connection:AuthorizedConnection,signal:AbortSignal):Promise<ToolResult>{
    const {config,app}=connection,key=this.key(input.connection,connection)
    const tools=await this.tools(owner,input.connection,connection,signal),tool=tools.find(t=>t.name===input.tool)
    if(!tool)throw Error('Tool is not advertised by the configured MCP server')
    if(tool.execution?.taskSupport==='required')throw Error('This tool requires MCP task execution, which is not supported by this adapter')
    const validation=schemas.getValidator(tool.inputSchema)(input.arguments)
    if(!validation.valid)return {success:false,contentItems:[{type:'inputText',text:'Invalid tool arguments: '+validation.errorMessage}]}
    const client=config.transport.kind==='plugin'?undefined:await this.connect(key,config,undefined,app)
    signal.throwIfAborted();this.allowed(owner,input.connection,connection)
    const receipt:Receipt={id,ticketId:owner.ticketId,agentId:owner.agentId,connection:input.connection,tool:input.tool,fingerprint,state:'running'}
    this.host.store.put('tool-receipt',id,receipt)
    try{
      const result=client?await client.callTool({name:input.tool,arguments:input.arguments},undefined,{signal,timeout:config.timeoutMs}):await abortable(this.pluginRead(owner,input),signal)
      if(Buffer.byteLength(JSON.stringify(result))>maxMcpResultBytes)throw Error('Tool result exceeds the durable receipt limit')
      receipt.state='complete';receipt.result=result
    }catch{
      if(config.transport.kind==='plugin'){receipt.state='complete';receipt.result={isError:true,content:[{type:'text',text:'Plugin resource read failed; this requestId retains the failure.'}]}}
      else {receipt.state='uncertain';receipt.reason='No confirmed tool result. Inspect the destination; this requestId will not execute again.'}
      if(this.clients.get(key)?.client===client)this.clients.delete(key)
      await client?.close().catch(()=>{})
    }
    this.host.store.put('tool-receipt',id,receipt)
    try{this.allowed(owner,input.connection,connection);if(config.transport.kind==='plugin')this.pluginAuthorization(owner,input)}catch{return {success:false,contentItems:[{type:'inputText',text:JSON.stringify({id:receipt.id,state:receipt.state,body:'withheld',reason:'Assignment capability ended'})}]}}
    return this.result(receipt)
  }
  private pluginAuthorization(owner:WorkOwner,input:{connection:string;tool:string;arguments:Record<string,unknown>}){
    const {config}=this.allowed(owner,input.connection)
    if(config.transport.kind!=='plugin')throw Error('Not a plugin connection')
    const source=this.host.sources.get(config.transport.sourceId)
    if(!(source instanceof ProcessSource))throw Error('Plugin is unavailable')
    const tool=source.pkg.manifest.tools.find(t=>t.name===input.tool),triggerId=input.arguments.triggerId
    if(!tool||typeof triggerId!=='string'||this.host.store.triggers.get(triggerId)?.source!==source.config.id)throw Error('A trigger from this plugin connection is required')
    const cursor=input.arguments.cursor
    if(cursor!==undefined&&typeof cursor!=='string')throw Error('Invalid cursor')
    // Use the same reached-trigger, source, task context and history checks as resource_read.
    const resource=tool.resource+(cursor?'/'+encodeURIComponent(cursor):'')
    this.host.resources.authorizeSourceRead({ticketId:owner.ticketId,agentId:owner.agentId},triggerId,resource)
    return 'trigger-source/'+triggerId+'/'+resource
  }
  private async pluginRead(owner:WorkOwner,input:{connection:string;tool:string;arguments:Record<string,unknown>}){
    const resource=this.pluginAuthorization(owner,input)
    const result=await this.host.resources.read({resource},{ticketId:owner.ticketId,agentId:owner.agentId})
    return {content:[{type:'text',text:JSON.stringify(result)}]}
  }
  private result(receipt:Receipt):ToolResult{
    if(receipt.state!=='complete')return {success:false,contentItems:[{type:'inputText',text:JSON.stringify({status:'uncertain',receipt:receipt.id,reason:receipt.reason})}]}
    const result=receipt.result,items:ToolContent[]=[]
    for(const block of result.content??[]){
      if(block.type==='text')items.push({type:'inputText',text:block.text})
      else if(block.type==='image')items.push({type:'inputImage',imageUrl:'data:'+block.mimeType+';base64,'+block.data})
      else items.push({type:'inputText',text:JSON.stringify(block)})
    }
    if(result.structuredContent)items.push({type:'inputText',text:JSON.stringify({structuredContent:result.structuredContent})})
    if(!items.length)items.push({type:'inputText',text:JSON.stringify(result)})
    return {success:!result.isError,contentItems:items}
  }
  cancel(ticketId:string){for(const call of this.calls.values())if(call.owner.ticketId===ticketId)call.controller.abort()}
  async close(){
    this.closing=true
    this.shutdown.abort()
    for(const call of this.calls.values())call.controller.abort()
    await Promise.allSettled([...this.clients.values()].map(async c=>{c.controller.abort();await c.client.close();await c.ready.catch(()=>{})}))
    await Promise.allSettled([...this.calls.values()].map(c=>c.promise))
    this.clients.clear()
  }
}
