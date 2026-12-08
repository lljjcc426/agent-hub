import {proposeFlowNodeChange} from './flow-node-revision.ts'
import {proposeStructureEdit,workflowStepIndex} from './flow-structure-edit.ts'
import {ToolNotExecutedError} from '#roppo-harness'
import {z} from 'zod'
import {isDeepStrictEqual} from 'node:util'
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
export async function buildScopedFlow(runtime:Runtime,scopeId:string,request:FlowBuildRequest,
  author:{principal?:import('./model.ts').ModelRequest['principal'];backendId?:string;model?:string;useConnectionDefault?:boolean;signal?:AbortSignal}={}){
  const buildOptions={runtime,nlDescription:request.nlDescription,flowId:'workflow-'+crypto.randomUUID(),...author}
  const portable=runtimeFlowPortability(runtime,author)
  const source=request.traceSource??(request.goalId?{kind:'router-goal',id:request.goalId}:request.conversationId?{kind:'session',id:request.conversationId}:undefined)
  if(!source){
    const catalog=await portable.catalog()
    const availableTools=catalog.tools.filter(t=>t.enabled).flatMap(t=>t.tools)
    let testedBindings:FlowBindings|undefined
    const validateBuild=async(doc:FlowDocument,examples:Record<string,unknown>)=>{
      const suggestions=await matchingBindings(portable,doc)
      const bindings:FlowBindings={state:'active',digest:doc.executionDigest,scopeId:scopeId||undefined,
        modelBindings:Object.fromEntries(Object.entries(suggestions.models).map(([slot,ids])=>[slot,
          author.backendId&&ids.includes(author.backendId)?{backendId:author.backendId,model:author.model}:{backendId:ids[0]!}])),
        toolBindings:Object.fromEntries(Object.entries(suggestions.tools).map(([slot,ids])=>[slot,{connection:ids[0]!}]))}
      let run=await runtime.flows.testBuild(doc,doc.fixtures.samples[0]!.inputs,bindings,examples,author.principal)
      while(run.state==='waiting_approval')run=await runtime.flows.approveStep(run.approvalId!,true,run.pendingForm?.actions[0]?.id)
      if(run.state!=='passed'){
        const failed=runtime.flows.stepDebug(run.runId).find(s=>s.state==='failed')
        throw Error([failed?.nodeId,run.error??run.state].filter(Boolean).join(' · '))
      }
      const expected=doc.fixtures.samples[0]!.expectedOutputs
      if(expected!==undefined&&!isDeepStrictEqual(run.output,expected))throw Error('样例输出与预期不一致：'+JSON.stringify({expected,actual:run.output}).slice(0,1200))
      testedBindings=bindings
      const simulated=Object.values(doc.requirements.toolSlots).some(s=>s.mode==='write'||s.highRisk)
      const recordedSteps=runtime.flows.stepDebug(run.runId).filter(s=>s.state==='passed'&&s.inputs!==undefined&&s.output!==undefined)
        .map(s=>({nodeId:s.nodeId,inputDigest:stableDigest(s.inputs),output:z.json().parse(s.output)}))
      return sealFlowDocument({...doc,fixtures:{samples:run.doc.fixtures.samples.map(s=>({...s,recordedSteps,name:simulated?'构建验证样例（模拟外部写入）':s.name}))}},true)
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
    const built=await draftWorkflowFromDescription({...buildOptions,validateBuild,availableTools,describeTool,toolMode,modelCapabilities}).catch(error=>{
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
    await matchingBindings(portable,built.draft)
    return {draft:await runtime.flows.saveFlow(built.draft),report:built.report}
  }
  const built=await buildAndReplayWorkflow({...options,bindings:()=>({modelBindings:{},toolBindings:{}})})
  if(!built.replay.sealedDocument)throw Error('工作流回放验证失败：'+built.replay.diffs.map(d=>d.message).join('、'))
  await matchingBindings(portable,built.replay.sealedDocument)
  return {document:await runtime.flows.saveFlow(built.replay.sealedDocument),report:{...built.report,replayRepairs:built.replayRepairs},diffs:built.replay.diffs}
}
// Chat only needs the saved workflow receipt. The canvas retrieves the full graph by id.
export function inspectChatFlow(runtime:Runtime,scopeId:string,chatRunId:string|undefined,flowId:string){
  const chat=chatRunId&&runtime.store.get<{conversationId:string}>('chat-run',chatRunId)
  const previews=chat?runtime.store.db.prepare("SELECT DISTINCT json_extract(p.value,'$.id') AS id FROM records r,json_each(r.body,'$.workflowPreviews') p WHERE r.kind='chat-run' AND json_extract(r.body,'$.conversationId')=?").all(chat.conversationId):[]
  if(!previews.some(p=>p.id===flowId)&&!(scopeId&&runtime.flows.activeFlows(scopeId).some(f=>f.id===flowId)))throw new ToolNotExecutedError('Workflow not available in this conversation')
  return {document:runtime.flows.getFlow(flowId),conversationWorkflowIds:previews.map(p=>p.id)}
}
export async function buildFlowForChat(runtime:Runtime,scopeId:string,request:FlowBuildRequest,author:Parameters<typeof buildScopedFlow>[3],chatRunId?:string){
  let doc:FlowDocument
  if(request.edit){
    const {flowId}=request.edit
    let draft:FlowDocument
    let inherited:FlowBindings|undefined
    try{
      const original=inspectChatFlow(runtime,scopeId,chatRunId,flowId).document
      draft=await proposeStructureEdit(original,request.edit,request.nlDescription)
      const suggestions=await matchingBindings(runtimeFlowPortability(runtime,author??{}),draft)
      const prior=runtime.store.get<FlowBindings>('flow-binding',flowId)
      if(prior?.state==='active' && prior.digest===original.executionDigest && prior.scopeId===(scopeId||undefined)){
        const compatible=Object.entries(prior.modelBindings).every(([k,v])=>suggestions.models[k]?.includes(v.backendId))
          && Object.entries(prior.toolBindings).every(([k,v])=>suggestions.tools[k]?.includes(v.connection))
        if(compatible)inherited={...prior,digest:draft.executionDigest}
      }
    }catch(error){
      throw new ToolNotExecutedError('工作流修改未保存。'+(error instanceof Error?error.message:String(error)))
    }
    doc=await runtime.flows.saveFlow(draft,inherited)
  }else{
    const result=await buildScopedFlow(runtime,scopeId,request,author).catch(error=>{
      if(error instanceof MissingWorkflowCapability && chatRunId)return {missingCapability:error.capability}
      throw error
    })
    if('missingCapability' in result)return {status:'missing_capability',missingCapability:result.missingCapability,
      next:'Use an available tool or build and test the missing tool with tool_build when feasible, then retry flow_build. If a user decision, external data source or access is required, present chat_request_decision without a default. State the blocked step and offer concrete ways to proceed. A reply alone does not grant access.'}
    doc='document' in result && result.document ? result.document : result.draft!
  }
  if(chatRunId)runtime.chat.recordWorkflowPreview(chatRunId,{id:doc.id,name:doc.name})
  return {id:doc.id,name:doc.name,status:doc.status,steps:workflowStepIndex(doc),
    verificationSample:doc.status==='verified'?doc.fixtures.samples[0]?.name:undefined,
    verification:doc.status==='verified'?'样例试跑通过':'已保存草稿，可在画布测试运行'}
}
export async function flowHttp(runtime:Runtime,method:string,path:string,body:unknown,userId?:string){
  const portable=runtimeFlowPortability(runtime),flows=runtime.flows
  const parts=path.split('/').filter(Boolean).slice(2)
  if(method==='GET'){
    if(!parts.length)return flows.listFlows().map(doc=>{
      const binding=runtime.store.get<FlowBindings>('flow-binding',doc.id)
      return {id:doc.id,name:doc.name,description:doc.description,version:doc.version,status:doc.status,
        bindingState:binding?.digest===computeFlowExecutionDigest(doc)?binding.state:'unbound'}
    })
    if(parts[0]==='runs'&&parts.length===2){const run=flows.getRun(parts[1]!);return {...run,steps:flows.stepDebug(run.runId)}}
    if(parts.length===1)return flows.getFlow(parts[0]!)
    if(parts.length===2&&parts[1]==='export')return portable.exportFlow(parts[0]!)
  }
  if(method!=='POST')throw Error('Unknown flow route')
  if(parts.join('/')==='validate/source')return {error:await checkFlowSource(z.strictObject({source:z.string().max(32768)}).parse(body).source)}
  if(parts.join('/')==='validate/node'){
    const edit=z.strictObject({nodeId:id,nodeType:id,value:z.unknown()}).parse(body)
    return parseNodeEdit(edit.nodeId,edit.nodeType,edit.value)
  }
  if(parts.join('/')==='import/preview')return portable.previewImport(z.strictObject({raw:id}).parse(body).raw)
  if(parts.join('/')==='import'){const p=z.strictObject({raw:id,requestId:id}).parse(body);return portable.importFlow(p.raw,p.requestId)}
  if(parts.join('/')==='save'){
    const {raw}=z.strictObject({raw:id}).parse(body)
    const doc=readFlowDocument(raw),prior=flows.listFlows().find(p=>p.id===doc.id)
    const result=await compileFlowDocument(doc)
    if(!result.ok)throw new FlowCompileError(result.diagnostics)
    return flows.saveFlow(sealFlowDocument(doc,prior?.status==='verified'&&prior.executionDigest===computeFlowExecutionDigest(doc)))
  }
  if(parts.join('/')==='build'){
    const p=z.strictObject({nlDescription:z.string().trim().min(1)}).parse(body)
    return buildScopedFlow(runtime,'',p)
  }
  if(parts.join('/')==='distill'){
    const p=z.strictObject({nlDescription:id,source:z.strictObject({id,kind:id}).optional(),backendId:id.optional(),model:id.optional()}).parse(body)
    const scoped=runtimeFlowPortability(runtime,p)
    const catalog=await scoped.catalog()
    const {draft,report}=p.source?await distillWorkflowFromTrial({...p,source:p.source,runtime}):await draftWorkflowFromDescription({
      ...p,runtime,availableTools:catalog.tools.flatMap(connection=>connection.tools),modelCapabilities:catalog.models.flatMap(model=>model.capabilities)})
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
    return proposeFlowNodeChange(runtime,document,p.nodeId,p.instruction)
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
    const run=await flows.startPreview(document,p.inputs,previewBindings,action==='run'&&!!p.debug,userId)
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
      return flows.startRun(flowId,p.inputs,{mode:p.debug?'debug_step':'live',stopAfterNodeId:p.stopAfterNodeId,userId})
    }
    case 'verify':{
      const p=z.strictObject({inputs:inputs.optional(),sampleId:id.optional(),runId:id.optional()}).parse(body??{})
      const doc=flows.getFlow(flowId),currentDigest=computeFlowExecutionDigest(doc)
      if(p.runId){
        const run=flows.getRun(p.runId)
        if(run.flowId!==flowId)throw Error('Unknown flow run')
        const steps=flows.stepDebug(run.runId)
        const sealed=run.state==='passed'&&computeFlowExecutionDigest(run.doc)===currentDigest
          ? await flows.saveFlow(sealFlowDocument(doc,true))
          : doc
        return {verified:sealed.status==='verified',document:sealed,run:{...run,steps}}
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
      const run=await flows.startRun(flowId,runInputs,{mode:'live',userId})
      const steps=flows.stepDebug(run.runId)
      const sealed=run.state==='passed'?await flows.saveFlow(sealFlowDocument(doc,true)):doc
      return {verified:run.state==='passed',document:sealed,run:{...run,steps}}
    }
    case 'replay':{
      const p=z.strictObject({source:z.strictObject({kind:id,id})}).parse(body)
      const doc=flows.getFlow(flowId),binding=runtime.store.get<FlowBindings>('flow-binding',flowId)
      if(binding?.state!=='active'||binding.digest!==computeFlowExecutionDigest(doc))throw Error('binding_required')
      const trace=await extractTrialTrace(runtime,p.source)
      const result=await runShadowReplay({runtime,document:doc,trace,bindings:binding,originalInputs:trace.inputs})
      if(result.sealedDocument)await flows.saveFlow(result.sealedDocument)
      return result
    }
    default:throw Error('Unknown flow route')
  }
}
export class FlowCompileError extends Error {
  constructor(readonly diagnostics:Awaited<ReturnType<typeof compileFlowDocument>>['diagnostics']){super('flow_compile_failed')}
}
