import {proposeFlowNodeChange} from './flow-node-revision.ts'
import {compactWorkflowGuide} from './flow-authoring.ts'
import {workflowOutput} from './chat-workflow-results.ts'
import {proposeStructureEdit,workflowStepIndex} from './flow-structure-edit.ts'
import {invokeWorkflowTool,ToolNotExecutedError,type Json,type WorkflowName} from '#roppo-harness'
import {z} from 'zod'
import {isDeepStrictEqual} from 'node:util'
import {randomUUID} from 'node:crypto'
import {stableDigest} from './sources.ts'
import type {Runtime} from './runtime.ts'
import {type FlowDocument,readFlowDocument,sealFlowDocument,computeFlowExecutionDigest,parseNodeEdit} from './flow-contract.ts'
import {compileFlowDocument,checkFlowSource} from './flow-compiler.ts'
import {runtimeFlowPortability} from './flow-portability.ts'
import {buildAndReplayWorkflow,distillWorkflowFromTrial,draftWorkflowFromDescription,MissingWorkflowCapability} from './flow-distiller.ts'
import {runShadowReplay} from './flow-replay.ts'
import type {FlowBuildRequest} from './flow-tools.ts'
import type {FlowBindings} from './flow-engine.ts'
import {extractTrialTrace} from './flow-trace-extractor.ts'
import {checkAnnotatedEdit,type WorkflowAnnotations} from './workflow-annotations.ts'
const id=z.string().min(1)
const inputs=z.record(z.string(),z.json())
const bindings=z.strictObject({modelBindings:z.record(id,z.strictObject({backendId:id,model:id.optional()})),
  toolBindings:z.record(id,z.strictObject({connection:id})),connectorBindings:z.record(id,id)})
function unavailableSlots(doc:FlowDocument,suggestions:{models:Record<string,string[]>;tools:Record<string,string[]>;connectors:Record<string,string[]>}){
  return [...Object.entries(suggestions.tools).filter(([,ids])=>!ids.length).map(([k])=>doc.requirements.toolSlots[k]!.tools.join(' / ')),
    ...Object.entries(suggestions.models).filter(([,ids])=>!ids.length).map(([k])=>'模型 '+k),
    ...Object.entries(suggestions.connectors).filter(([,ids])=>!ids.length).map(([k])=>'连接器 '+k)]
}
async function matchingBindings(portable:ReturnType<typeof runtimeFlowPortability>,doc:FlowDocument){
  const {suggestions,risks}=await portable.previewImport(JSON.stringify(doc))
  const missing=unavailableSlots(doc,suggestions)
  if(missing.length)throw new ToolNotExecutedError('当前工作区缺少匹配的能力或参数：'+[...missing,...risks].join('、'))
  return suggestions
}
type WorkflowAuthor={principal?:import('./model.ts').ModelRequest['principal'];backendId?:string;model?:string;triggerId?:string;useConnectionDefault?:boolean;signal?:AbortSignal}
function defaultBindings(doc:FlowDocument,scopeId:string,suggestions:Awaited<ReturnType<typeof matchingBindings>>,author:WorkflowAuthor):FlowBindings{
  return {state:'active',digest:doc.executionDigest,scopeId:scopeId||undefined,
    modelBindings:Object.fromEntries(Object.entries(suggestions.models).map(([slot,ids])=>[slot,
      author.backendId&&ids.includes(author.backendId)?{backendId:author.backendId,model:author.model}:{backendId:ids[0]!}])),
    toolBindings:Object.fromEntries(Object.entries(suggestions.tools).map(([slot,ids])=>[slot,{connection:ids[0]!}]))}
}
async function verifyBuildSample(runtime:Runtime,doc:FlowDocument,binding:FlowBindings,author:WorkflowAuthor,examples:Record<string,unknown>){
  const sample=doc.fixtures.samples[0]!
  let run=await runtime.flows.testBuild(doc,sample.inputs,binding,examples,author.principal,author.triggerId)
  let simulated=Object.values(doc.requirements.toolSlots).some(slot=>slot.mode==='write'||slot.highRisk)
  while(run.state==='waiting_approval'){
    simulated=true
    run=await runtime.flows.approveStep(run.approvalId!,true,run.pendingForm?.actions[0]?.id)
  }
  author.signal?.throwIfAborted()
  if(run.state!=='passed'){
    const failed=runtime.flows.stepDebug(run.runId).find(s=>s.state==='failed')
    throw Error([failed?.nodeId,run.error??run.state].filter(Boolean).join(' · '))
  }
  if(sample.expectedOutputs!==undefined&&!isDeepStrictEqual(run.output,sample.expectedOutputs)){
    throw Error('样例输出与预期不一致：'+JSON.stringify({expected:sample.expectedOutputs,actual:run.output}).slice(0,1200))
  }
  const recordedSteps=runtime.flows.stepDebug(run.runId).filter(s=>s.state==='passed'&&s.inputs!==undefined&&s.output!==undefined)
    .map(s=>({nodeId:s.nodeId,inputDigest:stableDigest(s.inputs),output:z.json().parse(s.output)}))
  const verifiedSample={...run.doc.fixtures.samples[0]!,recordedSteps,
    name:simulated?'构建验证样例（模拟审批或外部写入）':sample.name}
  return sealFlowDocument({...doc,fixtures:{samples:[verifiedSample,...doc.fixtures.samples.slice(1)]}},!simulated)
}
export async function buildScopedFlow(runtime:Runtime,scopeId:string,request:FlowBuildRequest,author:WorkflowAuthor={},referenceWorkflow?:FlowDocument){
  const buildOptions={runtime,nlDescription:request.nlDescription,flowId:'workflow-'+crypto.randomUUID(),...author}
  const portable=runtimeFlowPortability(runtime,author)
  const resolveBindings=async(doc:FlowDocument)=>defaultBindings(doc,scopeId,await matchingBindings(portable,doc),author)
  let testedBindings:FlowBindings|undefined
  const source=request.traceSource??(request.goalId?{kind:'router-goal',id:request.goalId}:request.conversationId?{kind:'session',id:request.conversationId}:undefined)
  if(!source){
    const catalog=await portable.catalog()
    const availableTools=catalog.tools.filter(t=>t.enabled).flatMap(t=>t.tools)
    const validateBuild=async(doc:FlowDocument,examples:Record<string,unknown>)=>{
      const bindings=await resolveBindings(doc)
      const validated=await verifyBuildSample(runtime,doc,bindings,author,examples)
      testedBindings=bindings
      return validated
    }
    const specs=new Map<string,{readOnly:boolean;inputSchema:Record<string,unknown>}>()
    const describeTool=async(name:string)=>{
      const cached=specs.get(name)
      if(cached)return cached
      for(const connection of catalog.tools.filter(t=>t.enabled&&t.tools.includes(name))){
        try{
          const tool=await runtime.toolConnections.flowTool(connection.id,name,()=>{},author.signal??new AbortController().signal)
          const spec={readOnly:tool.readOnly,inputSchema:tool.inputSchema}
          specs.set(name,spec)
          return spec
        }catch{author.signal?.throwIfAborted()}
      }
      throw Error('工具服务未提供 '+name)
    }
    const modelCapabilities=[...new Set(catalog.models.flatMap(model=>model.capabilities))]
    const toolMode=async(name:string):Promise<'read'|'write'>=>(await describeTool(name)).readOnly?'read':'write'
    const built=await draftWorkflowFromDescription({...buildOptions,referenceWorkflow,validateBuild,availableTools,describeTool,toolMode,modelCapabilities}).catch(error=>{
      // This phase may test reads, but cannot commit the requested workflow.
      author.signal?.throwIfAborted()
      if(error instanceof MissingWorkflowCapability)throw error
      throw new ToolNotExecutedError('工作流未保存。'+(error instanceof Error?error.message:String(error)))
    })
    const draft=await runtime.flows.saveFlow(built.draft,testedBindings)
    return {...built,draft}
  }
  if(!scopeId||source.kind!=='router-goal'||runtime.goals.get(source.id)?.scopeId!==scopeId)throw Error('Trial unavailable for this scope')
  const options={...buildOptions,source}
  if(request.runReplay===false){
    const built=await distillWorkflowFromTrial(options)
    return {draft:await runtime.flows.saveFlow(built.draft,await resolveBindings(built.draft)),report:built.report}
  }
  const built=await buildAndReplayWorkflow({...options,bindings:async doc=>testedBindings=await resolveBindings(doc)})
  if(!built.replay.sealedDocument)throw Error('工作流回放验证失败：'+built.replay.diffs.map(d=>d.message).join('、'))
  return {document:await runtime.flows.saveFlow(built.replay.sealedDocument,testedBindings),report:{...built.report,replayRepairs:built.replayRepairs},diffs:built.replay.diffs}
}
// Chat only needs the saved workflow receipt. The canvas retrieves the full graph by id.
function conversationFlows(runtime:Runtime,chatRunId:string|undefined){
  const chat=chatRunId&&runtime.store.get<{conversationId:string}>('chat-run',chatRunId)
  return chat?runtime.store.db.prepare(`SELECT json_extract(p.value,'$.id') AS id FROM records r,json_each(r.body,'$.workflowPreviews') p
    WHERE r.kind='chat-run' AND json_extract(r.body,'$.conversationId')=?
    ORDER BY json_extract(r.body,'$.createdAt') DESC,r.rowid DESC,p.key DESC`).all(chat.conversationId).map(row=>String(row.id)):[]
}
function inWorkflowLibrary(runtime:Runtime,scopeId:string,flowId:string){
  const scope=runtime.store.get<FlowBindings>('flow-binding',flowId)?.scopeId
  return !scope||scope===scopeId
}
function inspectChatFlow(runtime:Runtime,scopeId:string,flowId:string,fromChat=true){
  const document=runtime.store.get<FlowDocument>('flow-definition',flowId)
  const available=fromChat?inWorkflowLibrary(runtime,scopeId,flowId):
    runtime.flows.activeFlows(scopeId).some(flow=>flow.id===flowId)
  if(!document||!available)throw new ToolNotExecutedError('Workflow unavailable in this workspace')
  return document
}
export const chatFlowRunGuidance='When asked to run "this workflow", use flow_run with flowId="@latest" for the last saved revision in this conversation, including drafts. For a named version use its ID from flow_list. Supply the requested inputs or {} for defaults. Summarize the meaningful result in plain language without echoing the input parameters, internal field names or run IDs. Use a compact table when the user asks for row-level results. Chat displays downloadable files from the workflow receipt, so do not publish another copy. When building or editing, summarize the saved workflow and sample status instead of printing sample data.'
export async function executeChatWorkflow(runtime:Runtime,scopeId:string,chatRunId:string,author:NonNullable<Parameters<typeof buildScopedFlow>[3]>,name:WorkflowName,args:unknown,checkTools?:(bindings:FlowBindings,doc:FlowDocument)=>void,annotations?:WorkflowAnnotations){
  const conversation=runtime.store.get<{conversationId:string;workflowPreviews?:{id:string}[]}>('chat-run',chatRunId)
  if(!conversation)throw new ToolNotExecutedError('Unknown conversation run')
  const canvas=annotations&&!('error' in annotations)?annotations.canvas:undefined
  const freshCanvas=canvas&&annotations&&!('error' in annotations)&&annotations.fresh
  function inspect(id:string){
    if(canvas?.id!==id)return inspectChatFlow(runtime,scopeId,id)
    if(!freshCanvas)inspectChatFlow(runtime,scopeId,id)
    return canvas
  }
  return invokeWorkflowTool({
    flow_build:async request=>{
      if(annotations){
        try{
          const revision=conversation.workflowPreviews?.at(-1)?.id
          if('error' in annotations)throw Error(annotations.error)
          const original=inspect(annotations.workflowId)
          if(!canvas&&original.executionDigest!==annotations.executionDigest)throw Error('标注对应的版本已变更，请重新框选。')
          checkAnnotatedEdit(annotations,request,revision,original)
        }catch(error){
          throw new ToolNotExecutedError(error instanceof Error?error.message:String(error))
        }
      }
      const source=canvas&&request.edit?.flowId===canvas.id?{document:canvas,fresh:!!freshCanvas}:undefined
      return await buildFlowForChat(runtime,scopeId,request,author,chatRunId,source) as unknown as Json
    },
    flow_list:async()=>{
      const recent=new Set(conversationFlows(runtime,chatRunId))
      const library=runtime.flows.listFlows().reverse().filter(doc=>inWorkflowLibrary(runtime,scopeId,doc.id))
      return library.map(doc=>({id:doc.id,name:doc.name,description:doc.description,status:doc.status,inputs:doc.inputs,
        replacesFlowId:doc.provenance?.replacesFlowId,savedInThisChat:recent.has(doc.id)})) as Json
    },
    flow_inspect:async({flowId,runId})=>{
      const document=inspect(flowId)
      if(!runId)return {document,conversationWorkflowIds:conversationFlows(runtime,chatRunId),
        editGuide:'Use flow_build with edit.action=patch. A replace_node block keeps the selected ID. For a marked edge use its source node (after) or target node (before). For an empty sequence, replace_node on the root sequence with the new steps, preserving its id. Include annotationNumber on the change. For new children use these block shapes. '+compactWorkflowGuide} as Json
      const run=runtime.flows.getRun(runId)
      if(run.flowId!==flowId||run.options.conversationId!==conversation.conversationId)throw new ToolNotExecutedError('Run unavailable in this conversation')
      return {runId,state:run.state,output:run.output,approvalId:run.approvalId,error:run.error} as Json
    },
    flow_run:async({flowId:requestedId,inputs})=>{
      const flowId=requestedId==='@latest'?conversationFlows(runtime,chatRunId)[0]:requestedId
      if(!flowId)throw new ToolNotExecutedError('No saved workflow in this conversation. Use flow_list to select one.')
      const document=inspectChatFlow(runtime,scopeId,flowId)
      const binding=runtime.store.get<FlowBindings>('flow-binding',flowId)
      if(binding)checkTools?.(binding,document)
      const run=await runtime.flows.startRun(flowId,inputs,{mode:'live',principal:author.principal,conversationId:conversation.conversationId,triggerId:chatRunId,userId:author.principal?.actor})
      const result=workflowOutput(run)
      const hasFileBytes=result.files.some(file=>file.encoding==='base64')
      return {flowId,runId:run.runId,state:run.state,output:hasFileBytes?result.clean:run.output,
        ...(result.files.length?{files:result.files.map(({name,size})=>({name,size}))}:{}),approvalId:run.approvalId,error:run.error} as Json
    },
  },name,args,undefined)
}
export async function buildFlowForChat(runtime:Runtime,scopeId:string,request:FlowBuildRequest,author:Parameters<typeof buildScopedFlow>[3],chatRunId?:string,canvas?:{document:FlowDocument;fresh:boolean}){
  if(request.replacesFlowId&&!request.edit)throw new ToolNotExecutedError(
    'Use edit with the saved flowId and node changes. For structural changes, submit edit.action="patch" with the affected changes in one call.')
  const replacesFlowId=canvas?.fresh?undefined:request.edit?.flowId
  let doc:FlowDocument
  let verificationNote:string|undefined
  if(request.edit){
    const {flowId}=request.edit
    let draft:FlowDocument
    let binding:FlowBindings
    let reuseVerification=false
    const currentAuthor={...author,triggerId:chatRunId??author?.triggerId}
    try{
      const original=canvas?.document??inspectChatFlow(runtime,scopeId,flowId,!!chatRunId)
      draft=await proposeStructureEdit(original,request.edit,request.nlDescription)
      reuseVerification=isDeepStrictEqual(draft.execution,original.execution)
        &&isDeepStrictEqual(draft.inputs,original.inputs)&&isDeepStrictEqual(draft.outputs,original.outputs)
        &&isDeepStrictEqual(draft.requirements,original.requirements)&&isDeepStrictEqual(draft.fixtures,original.fixtures)
      draft={...draft,provenance:{...draft.provenance,replacesFlowId,compiledAt:new Date().toISOString()}}
      const suggestions=await matchingBindings(runtimeFlowPortability(runtime,currentAuthor),draft)
      binding=defaultBindings(draft,scopeId,suggestions,currentAuthor)
      const prior=runtime.store.get<FlowBindings>('flow-binding',flowId)
      if(prior?.state==='active' && prior.digest===original.executionDigest && prior.scopeId===(scopeId||undefined)){
        const compatible=Object.entries(prior.modelBindings).every(([k,v])=>suggestions.models[k]?.includes(v.backendId))
          && Object.entries(prior.toolBindings).every(([k,v])=>suggestions.tools[k]?.includes(v.connection))
        if(compatible)binding={...binding,modelBindings:{...binding.modelBindings,...prior.modelBindings},
          toolBindings:{...binding.toolBindings,...prior.toolBindings}}
      }
    }catch(error){
      throw new ToolNotExecutedError('工作流修改未保存。'+(error instanceof Error?error.message:String(error)))
    }
    if(reuseVerification)verificationNote='执行逻辑未变，沿用原版本的验证状态。'
    else if(draft.fixtures.samples.length && !Object.values(draft.requirements.toolSlots).some(slot=>slot.mode==='write'||slot.highRisk)){
      try{
        draft=await verifyBuildSample(runtime,draft,binding,currentAuthor,{})
      }catch(error){
        currentAuthor.signal?.throwIfAborted()
        verificationNote='已保存草稿，样例试跑未通过：'+(error instanceof Error?error.message:String(error))
      }
    }
    currentAuthor.signal?.throwIfAborted()
    doc=await runtime.flows.saveFlow(draft,binding)
  }else{
    const referenceWorkflow=request.referenceFlowId?inspectChatFlow(runtime,scopeId,request.referenceFlowId,!!chatRunId):undefined
    const result=await buildScopedFlow(runtime,scopeId,request,{...author,triggerId:chatRunId??author?.triggerId},referenceWorkflow).catch(error=>{
      if(error instanceof MissingWorkflowCapability && chatRunId)return {missingCapability:error.capability}
      throw error
    })
    if('missingCapability' in result)return {status:'missing_capability',missingCapability:result.missingCapability,
      next:'Use an available tool or build and test the missing tool with tool_build when feasible, then retry flow_build. If a user decision, external data source or access is required, present chat_request_decision without a default. State the blocked step and offer concrete ways to proceed. A reply alone does not grant access.'}
    doc='document' in result && result.document ? result.document : result.draft!
  }
  if(chatRunId)runtime.chat.recordWorkflowPreview(chatRunId,{id:doc.id,name:doc.name,replacesFlowId})
  const simulated=doc.fixtures.samples[0]?.name==='构建验证样例（模拟审批或外部写入）'
  return {id:doc.id,name:doc.name,status:doc.status,inputs:doc.inputs,steps:workflowStepIndex(doc),
    verificationSample:doc.status==='verified'?doc.fixtures.samples[0]?.name:undefined,
    verification:verificationNote??(doc.status==='verified'?'样例试跑通过':simulated
      ?'样例已模拟审批或外部写入并通过。已保存草稿，真实执行需等待用户操作。':'已保存草稿，可在画布测试运行')}
}
export async function flowHttp(runtime:Runtime,method:string,path:string,body:unknown,userId?:string){
  const portable=runtimeFlowPortability(runtime),flows=runtime.flows
  const parts=path.split('/').filter(Boolean).slice(2)
  if(method==='GET'){
    if(!parts.length)return flows.listFlows().map(doc=>{
      const binding=runtime.store.get<FlowBindings>('flow-binding',doc.id)
      return {id:doc.id,name:doc.name,description:doc.description,version:doc.version,status:doc.status,replacesFlowId:doc.provenance?.replacesFlowId,
        bindingState:binding?.digest===computeFlowExecutionDigest(doc)?binding.state:'unbound'}
    })
    if(parts[0]==='runs'&&parts.length===2){const run=flows.getRun(parts[1]!);return {...run,steps:flows.stepDebug(run.runId)}}
    if(parts.length===1)return flows.getFlow(parts[0]!)
    if(parts.length===2&&parts[1]==='export')return portable.exportFlow(parts[0]!)
  }
  if(method!=='POST')throw Error('Unknown flow route')
  // The web account owns uploads. Model requests use the local operator identity.
  const source=runtime.config.sources.find(s=>s.kind==='local'&&s.enabled&&s.allowedActors.length)
  const principal=source?{source:source.id,actor:source.allowedActors[0]!}:undefined
  if(parts.join('/')==='validate/source')return {error:await checkFlowSource(z.strictObject({source:z.string().max(32768)}).parse(body).source)}
  if(parts.join('/')==='validate/node'){
    const edit=z.strictObject({nodeId:id,nodeType:id,value:z.unknown()}).parse(body)
    return parseNodeEdit(edit.nodeId,edit.nodeType,edit.value)
  }
  if(parts.join('/')==='import/preview')return portable.previewImport(z.strictObject({raw:id}).parse(body).raw)
  if(parts.join('/')==='import'){const p=z.strictObject({raw:id,requestId:id}).parse(body);return portable.importFlow(p.raw,p.requestId)}
  if(parts.join('/')==='save'){
    const {raw,revision}=z.strictObject({raw:id,revision:z.boolean().optional()}).parse(body)
    const doc=readFlowDocument(raw)
    if(revision){
      const source=flows.getFlow(doc.id)
      const verified=source.status==='verified'&&computeFlowExecutionDigest(doc)===source.executionDigest
      const next=sealFlowDocument({...doc,id:'workflow-'+randomUUID(),
        provenance:{distilledFrom:'manual',replacesFlowId:source.id,compiledAt:new Date().toISOString()}},verified)
      return flows.saveFlow(next)
    }
    const result=await compileFlowDocument(doc)
    if(!result.ok)throw new FlowCompileError(result.diagnostics)
    return flows.saveFlow(sealFlowDocument(doc,false))
  }
  if(parts.join('/')==='build'){
    const p=z.strictObject({nlDescription:z.string().trim().min(1)}).parse(body)
    return buildScopedFlow(runtime,'',p,{principal})
  }
  if(parts.join('/')==='distill'){
    const p=z.strictObject({nlDescription:id,source:z.strictObject({id,kind:id}).optional(),backendId:id.optional(),model:id.optional()}).parse(body)
    const scoped=runtimeFlowPortability(runtime,p)
    const catalog=await scoped.catalog()
    const {draft,report}=p.source?await distillWorkflowFromTrial({...p,source:p.source,runtime,principal}):await draftWorkflowFromDescription({
      ...p,runtime,principal,availableTools:catalog.tools.flatMap(connection=>connection.tools),modelCapabilities:catalog.models.flatMap(model=>model.capabilities)})
    await matchingBindings(scoped,draft)
    return {draft,report}
  }
  if(parts[0]==='runs'&&parts[2]==='resume')return flows.resumeRun(parts[1]!)
  if(parts[0]==='approvals'&&parts[2]==='decide'){
    const decision=z.strictObject({approve:z.boolean(),actionId:id.optional()}).parse(body)
    return flows.approveStep(parts[1]!,decision.approve,decision.actionId)
  }
  const [flowId,action]=parts
  if(!flowId||parts.length!==2)throw Error('Unknown flow route')
  if(action==='propose-edit'){
    const p=z.strictObject({draft:id,nodeId:id,instruction:z.string().trim().min(1)}).parse(body)
    const document=readFlowDocument(p.draft)
    if(document.id!==flowId)throw Error('Workflow ID mismatch')
    return proposeFlowNodeChange(runtime,document,p.nodeId,p.instruction,principal)
  }
  if ((action==='run'||action==='verify') && body && typeof body==='object' && 'draft' in body) {
    const p=z.strictObject({draft:id,inputs,debug:z.boolean().optional()}).parse(body)
    flows.getFlow(flowId)
    const {document,suggestions}=await portable.previewImport(p.draft)
    if(document.id!==flowId)throw Error('Workflow ID mismatch')
    const compiled=await compileFlowDocument(document)
    if(!compiled.ok)throw new FlowCompileError(compiled.diagnostics)
    const digest=computeFlowExecutionDigest(document)
    const stored=runtime.store.get<FlowBindings>('flow-binding',flowId)
    const missing=unavailableSlots(document,suggestions)
    if(missing.length)throw Error('当前工作区缺少可用的工具或模型：'+missing.join('、'))
    const previewBindings:FlowBindings=stored?.state==='active'&&stored.digest===digest?stored:{
      state:'active',digest,
      modelBindings:Object.fromEntries(Object.entries(suggestions.models).map(([slot,v])=>[slot,{backendId:v[0]!}])),
      toolBindings:Object.fromEntries(Object.entries(suggestions.tools).map(([slot,v])=>[slot,{connection:v[0]!}])),
    }
    const run=await flows.startPreview(document,p.inputs,previewBindings,action==='run'&&!!p.debug,userId,principal)
    return action==='run'?run:{verified:run.state==='passed',document,run:{...run,steps:flows.stepDebug(run.runId)}}
  }
  switch(action){
    case 'rename': {
      const metadata=z.strictObject({name:z.string().trim().min(1).optional(),description:z.string().optional()}).parse(body)
      const doc=flows.getFlow(flowId)
      const renamed=sealFlowDocument({...doc,...metadata},doc.status==='verified')
      runtime.store.put('flow-definition',flowId,renamed)
      return renamed
    }
    case 'delete': {
      flows.getFlow(flowId)
      runtime.store.db.prepare("DELETE FROM records WHERE kind IN ('flow-definition','flow-binding') AND id=?").run(flowId)
      return {flowId}
    }
    case 'bind':{
      const p=z.strictObject({bindings,requestId:id,scopeId:id.optional()}).parse(body)
      if(p.scopeId)runtime.scopes.scope(p.scopeId)
      return portable.bindFlow(flowId,p.bindings,p.requestId,p.scopeId)
    }
    case 'dry-run':return portable.dryRunWithFixtures(flowId,z.strictObject({sampleId:id.optional()}).parse(body).sampleId)
    case 'run':{
      const p=z.strictObject({inputs,debug:z.boolean().optional(),stopAfterNodeId:id.optional()}).parse(body)
      return flows.startRun(flowId,p.inputs,{mode:p.debug?'debug_step':'live',stopAfterNodeId:p.stopAfterNodeId,userId,principal})
    }
    case 'verify':{
      const p=z.strictObject({inputs:inputs.optional(),sampleId:id.optional(),runId:id.optional()}).parse(body??{})
      const doc=flows.getFlow(flowId),currentDigest=computeFlowExecutionDigest(doc)
      if(p.runId){
        const run=flows.getRun(p.runId)
        if(run.flowId!==flowId)throw Error('Unknown flow run')
        const steps=flows.stepDebug(run.runId)
        const sealed=flows.verifySuccessfulRun(run)
        return {verified:!!sealed,document:sealed??doc,run:{...run,steps}}
      }
      const existingBinding=runtime.store.get<FlowBindings>('flow-binding',flowId)
      if(!existingBinding||existingBinding.state!=='active'||existingBinding.digest!==currentDigest){
        const preview=await portable.previewImport(JSON.stringify(doc))
        const missing=unavailableSlots(doc,preview.suggestions)
        if(missing.length)throw Error('当前工作区缺少可用的工具或模型：'+missing.join('、'))
        await portable.bindFlow(flowId,{
          modelBindings:Object.fromEntries(Object.entries(preview.suggestions.models).map(([k,v])=>[k,{backendId:v[0]!}])),
          toolBindings:Object.fromEntries(Object.entries(preview.suggestions.tools).map(([k,v])=>[k,{connection:v[0]!}])),
          connectorBindings:Object.fromEntries(Object.entries(preview.suggestions.connectors).map(([k,v])=>[k,v[0]!])),
        },'auto-verify:'+flowId+':'+currentDigest+':'+Date.now())
      }
      const sample=p.sampleId?doc.fixtures.samples.find(s=>s.id===p.sampleId):doc.fixtures.samples[0]
      const runInputs=p.inputs??sample?.inputs??{}
      const run=await flows.startRun(flowId,runInputs,{mode:'live',userId,principal})
      const steps=flows.stepDebug(run.runId)
      const saved=flows.getFlow(flowId)
      return {verified:run.state==='passed'&&saved.status==='verified'&&saved.executionDigest===currentDigest,document:saved,run:{...run,steps}}
    }
    case 'replay':{
      const p=z.strictObject({source:z.strictObject({kind:id,id})}).parse(body)
      const doc=flows.getFlow(flowId),binding=runtime.store.get<FlowBindings>('flow-binding',flowId)
      if(binding?.state!=='active'||binding.digest!==computeFlowExecutionDigest(doc))throw Error('binding_required')
      const trace=await extractTrialTrace(runtime,p.source)
      const result=await runShadowReplay({runtime,document:doc,trace,bindings:binding,originalInputs:trace.inputs,principal})
      if(result.sealedDocument)await flows.saveFlow(result.sealedDocument)
      return result
    }
    default:throw Error('Unknown flow route')
  }
}
export class FlowCompileError extends Error {
  constructor(readonly diagnostics:Awaited<ReturnType<typeof compileFlowDocument>>['diagnostics']){super('flow_compile_failed')}
}
