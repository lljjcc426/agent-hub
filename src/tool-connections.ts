import {configuredConnections,connectorReceiptViews} from './connector-records.ts'
import {generatedConnection,generatedTools,loadGeneratedTool,runGeneratedTool} from './generated-tools.ts'
import {createToolSchemaCompiler,findTools,toolSummary,type JsonObject} from '#roppo-harness'
import {maxMcpResultBytes} from './execution-limits.ts'
import {verifyCliMcpGrant} from './cli-mcp-profile.ts'
import {ProcessSource} from './plugin-process.ts'
import {HostMcpSessions} from './host-mcp-sessions.ts'
import {environmentRevision} from './connector-transport.ts'
import type {TaskContinuation} from './task-context.ts'
import type {Tool} from '@modelcontextprotocol/sdk/types.js'
import {bodyDigest,stableDigest} from './sources.ts'
import type {Runtime} from './runtime.ts'
import type {AssignedRead,PinnedRead} from './connector-read-grants.ts'
import {isDirectWork,type WorkItem,type WorkOwner} from './work.ts'
import type {ToolContent} from './model.ts'
import type {ToolConnection} from './connector-config.ts'
import {officeAppKinds,type AppToolGrant,type OfficeMcp} from './office-mcp.ts'
import {abortable} from './abortable.ts'

import {redactTrialValue,type TrialEvent} from './flow-trace-extractor.ts'
interface Receipt {id:string;ticketId:string;agentId?:string;connection:string;tool:string;fingerprint:string;state:'running'|'complete'|'uncertain';result?:any;reason?:string;trialEvent?:TrialEvent}
type ToolResult={success:boolean;contentItems:ToolContent[]}
type AuthorizedConnection = { config: ToolConnection; app?: AppToolGrant; environment?:string }
/** Outbound MCP is independent of conversation sources and model backends. */
export class ToolConnections {
  private readonly validatePlugin = createToolSchemaCompiler()
  private readonly calls=new Map<string,{fingerprint:string;promise:Promise<ToolResult>;controller:AbortController;owner:WorkOwner}>()
  private closing=false
  private readonly shutdown=new AbortController()
  constructor(private readonly host:Runtime,private readonly officeMcp?:OfficeMcp,private readonly sessions=new HostMcpSessions(officeMcp)) {}
  configured(){return configuredConnections(this.host.config.toolConnections)}
  async workflowCatalog(){
    // Canvas runs call flowTool without a Worker, so only direct MCP transports apply.
    const connections=this.configured().filter(c=>c.enabled&&(c.transport==='stdio'||c.transport==='http'))
    const readActions=new Map<string,Set<string>>()
    const catalogs=await Promise.allSettled(connections.map(async c=>{
      const advertised=await this.inspect(c.id)
      readActions.set(c.id,new Set(advertised.filter(tool=>c.allowedTools.includes(tool.name)&&
        tool.annotations?.destructiveHint!==true&&this.host.config.toolConnections[c.id]?.readOnlyTools?.includes(tool.name)).map(tool=>tool.name)))
      return {id:c.id,enabled:true,tools:advertised.map(tool=>tool.name).filter(name=>c.allowedTools.includes(name))}
    }))
    const entries=catalogs.flatMap(result=>result.status==='fulfilled'?[result.value]:[])
    const custom=generatedTools(this.host.store).filter(tool=>!tool.readFrom||readActions.get(tool.readFrom.connection)?.has(tool.readFrom.tool))
    if(custom.length)entries.push({id:generatedConnection,enabled:true,tools:custom.map(tool=>tool.name)})
    return entries
  }
  receipts(ticketId?:string){return connectorReceiptViews(this.host.store,ticketId)}
  private personalOfficeTools(owner:WorkOwner){
    if(owner.agentId||!this.host.config.work.network||owner.network===false||this.host.delegation.forTicket(owner.ticketId))return false
    const trigger=this.host.taskAuthority(owner.ticketId)?.parentTrigger??this.host.store.tickets.get(owner.ticketId)?.origin.triggerId
    return !!trigger&&!!this.host.chat.permissionActor(trigger,owner.ticketId)
  }
  private grants(owner:WorkOwner):string[]{
    if(isDirectWork(owner.ticketId))return []
    const grants:string[]=this.host.store.get<any>('run',owner.ticketId)?.agentOptions?.toolConnections??[]
    if(!owner.agentId)return grants
    const assigned=this.assignedReads(owner)
    return grants.filter(id=>assigned.some(read=>read.connection===id))
  }
  private assignedReads(owner:WorkOwner) {
    const work=owner.agentId&&this.host.store.get<WorkItem>('work',owner.agentId)
    if(!work||work.ticketId!==owner.ticketId||work.assignmentId!==owner.assignmentId||work.state!=='running')return []
    return (work.connectorReads??[]).filter((read):read is AssignedRead & {revision:string}=>read.arguments!=='assistant')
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
  private async tools(owner:WorkOwner,id:string,connection:AuthorizedConnection,signal?:AbortSignal):Promise<Tool[]>{
    return this.sessions.listDeclared(this.host,this.key(id,connection),connection.config,()=>this.allowed(owner,id,connection),signal,connection.app)
  }
  private key(id:string,connection:AuthorizedConnection){return connection.app?'@office:'+connection.app.id:id}
  inspect(id:string,refresh=false){return this.sessions.inspectConfigured(this.host,id,refresh)}
  async permission(owner:WorkOwner,id:string,name:string){
    const connection=this.allowed(owner,id),{config,app}=connection
    const tool=(await this.tools(owner,id,connection,AbortSignal.any([this.shutdown.signal,AbortSignal.timeout(config.timeoutMs)]))).find(t=>t.name===name)
    if(!tool)throw Error('Tool is not advertised by the configured connection')
    return {readOnly:config.transport.kind==='plugin'||config.readOnlyTools?.includes(name)===true,
      version:stableDigest([config,tool.inputSchema,...(app?[app.id]:[]),...(connection.environment?[connection.environment]:[])])}
  }
  async flowTool(id:string,name:string,assertBinding:()=>void,signal:AbortSignal,grantRead?:(connection:string,tool:string)=>Promise<void>,owner?:WorkOwner):Promise<{inputSchema:Tool['inputSchema'];readOnly:boolean;call:(args:Record<string,unknown>,requestId:string,runId:string)=>Promise<ToolResult>}>{
    if(id===generatedConnection){
      assertBinding()
      const tool=loadGeneratedTool(this.host.store,name)
      let reader
      if(tool.readFrom){
        const {connection,tool:name}=tool.readFrom
        if(!this.host.config.toolConnections[connection]?.readOnlyTools?.includes(name))throw Error('Required read action unavailable: '+name)
        await grantRead?.(connection,name)
        reader=await this.flowTool(connection,name,assertBinding,signal)
        if(!reader.readOnly)throw Error('Dependency requires write access')
        if(owner)reader.call=(args,requestId)=>this.call(owner,{connection,tool:name,arguments:args,requestId},signal)
      }
      const action=reader
      return {inputSchema:tool.inputSchema,readOnly:true,call:async(args:Record<string,unknown>,requestId,runId):Promise<ToolResult>=>{
        assertBinding()
        if(tool.readFrom)await grantRead?.(tool.readFrom.connection,tool.readFrom.tool)
        const output=await runGeneratedTool(tool,args,signal,action?{action,requestId:requestId+':read',runId}:undefined)
        return {success:true,contentItems:[{type:'inputText',text:JSON.stringify(output)}]}
      }}
    }
    const config=this.host.config.toolConnections[id]
    if(!config||config.transport.kind!=='stdio'&&config.transport.kind!=='http')throw Error('Tool transport requires an assigned Worker')
    const current=()=>{
      assertBinding()
      if(this.closing||!config.enabled||this.host.config.toolConnections[id]!==config||!config.allowedTools.includes(name))throw Error('Flow connection unavailable')
    }
    current()
    const timeout=AbortSignal.any([signal,this.shutdown.signal,AbortSignal.timeout(config.timeoutMs)])
    const session=await this.sessions.open(id,config,timeout)
    const action=session.actions.get(name)
    if(!action)throw Error('Bound tool unavailable')
    const tool=action.definition
    return {inputSchema:tool.inputSchema,readOnly:(config.readOnlyTools?.includes(name)===true||tool.annotations?.readOnlyHint===true)&&tool.annotations?.destructiveHint!==true,
      call:async(args:Record<string,unknown>,requestId:string,runId:string)=>{
        if(!action.accepts(args as JsonObject))throw Error('Invalid flow tool arguments')
        current();timeout.throwIfAborted()
        const fingerprint=stableDigest([id,config,name,args]),key=stableDigest(['flow',runId,requestId])
        const old=this.host.store.get<Receipt>('tool-receipt',key)
        if(old){if(old.fingerprint!==fingerprint)throw Error('Tool request conflict');return this.result(old)}
        const receipt:Receipt={id:key,ticketId:runId,connection:id,tool:name,fingerprint,state:'running'}
        this.host.store.put('tool-receipt',key,receipt)
        try{
          const result=await action.invoke(args as JsonObject,timeout,config.timeoutMs)
          if(Buffer.byteLength(JSON.stringify(result))>maxMcpResultBytes)throw Error('Tool result exceeds receipt limit')
          receipt.result=result;receipt.state='complete'
        }catch{receipt.state='uncertain'}
        this.host.store.put('tool-receipt',key,receipt)
        current()
        return this.result(receipt)
      }}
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
    const session=config.transport.kind==='plugin'?undefined:await this.sessions.open(key,config,signal,app)
    const action=session?.actions.get(input.tool)
    const tool=session?action?.definition:(await this.tools(owner,input.connection,connection,signal)).find(t=>t.name===input.tool)
    if(!tool)throw Error('Tool is not advertised by the configured MCP server')
    const valid=action?action.accepts(input.arguments as JsonObject):this.validatePlugin(tool.inputSchema as JsonObject)(input.arguments)
    if(!valid)return {success:false,contentItems:[{type:'inputText',text:'Invalid tool arguments: check the advertised schema'}]}
    signal.throwIfAborted();this.allowed(owner,input.connection,connection)
    const receipt:Receipt={id,ticketId:owner.ticketId,agentId:owner.agentId,connection:input.connection,tool:input.tool,fingerprint,state:'running'}
    this.host.store.put('tool-receipt',id,receipt)
    try{
      const result=action?await action.invoke(input.arguments as JsonObject,signal,config.timeoutMs):await abortable(this.pluginRead(owner,input),signal)
      if(Buffer.byteLength(JSON.stringify(result))>maxMcpResultBytes)throw Error('Tool result exceeds the durable receipt limit')
      receipt.state='complete';receipt.result=result
      if(Buffer.byteLength(JSON.stringify([input.arguments,result]))<=64_000){
        receipt.trialEvent=redactTrialValue({name:input.tool,args:input.arguments,result,success:!('isError' in result && result.isError),at:Date.now(),
          annotations:{readOnlyHint:config.transport.kind==='plugin'||tool.annotations?.readOnlyHint===true,destructiveHint:tool.annotations?.destructiveHint===true}})
      }
    }catch{
      if(config.transport.kind==='plugin'){receipt.state='complete';receipt.result={isError:true,content:[{type:'text',text:'Plugin resource read failed; this requestId retains the failure.'}]}}
      else {receipt.state='uncertain';receipt.reason='No confirmed tool result. Inspect the destination; this requestId will not execute again.'}
      if(session)await this.sessions.remove(key,session)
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
    await this.sessions.close()
    await Promise.allSettled([...this.calls.values()].map(c=>c.promise))
  }
}
