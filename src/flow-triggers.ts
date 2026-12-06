import {proposeFlowNodeChange} from './flow-node-revision.ts'
import {z} from 'zod'
import {isDeepStrictEqual} from 'node:util'
import type {Runtime} from './runtime.ts'
import {type FlowDocument,readFlowDocument,sealFlowDocument,computeFlowExecutionDigest,parseNodeEdit} from './flow-contract.ts'
import {compileFlowDocument,checkFlowSource} from './flow-compiler.ts'
import {runtimeFlowPortability} from './flow-portability.ts'
import {buildAndReplayWorkflow,distillWorkflowFromTrial,draftWorkflowFromDescription} from './flow-distiller.ts'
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
export async function buildScopedFlow(runtime:Runtime,scopeId:string,request:FlowBuildRequest,
  author:{backendId?:string;model?:string;useConnectionDefault?:boolean;signal?:AbortSignal}={}){
  const buildOptions={runtime,nlDescription:request.nlDescription,flowId:'workflow-'+crypto.randomUUID(),...author}
  const source=request.traceSource??(request.goalId?{kind:'router-goal',id:request.goalId}:request.conversationId?{kind:'session',id:request.conversationId}:undefined)
  if(!source){
    const portable=runtimeFlowPortability(runtime)
    const catalog=await portable.catalog()
    const availableTools=catalog.tools.filter(t=>t.enabled).flatMap(t=>t.tools)
    let testedBindings:FlowBindings|undefined
    const validateBuild=async(doc:FlowDocument,examples:Record<string,unknown>)=>{
      const {suggestions}=await portable.previewImport(JSON.stringify(doc))
      const missing=unavailableSlots(doc,suggestions)
      if(missing.length)throw Error('当前工作区缺少：'+missing.join('、'))
      const bindings:FlowBindings={state:'active',digest:doc.executionDigest,scopeId:scopeId||undefined,
        modelBindings:Object.fromEntries(Object.entries(suggestions.models).map(([slot,ids])=>[slot,
          author.backendId&&ids.includes(author.backendId)?{backendId:author.backendId,model:author.model}:{backendId:ids[0]!}])),
        toolBindings:Object.fromEntries(Object.entries(suggestions.tools).map(([slot,ids])=>[slot,{connection:ids[0]!}]))}
      let run=await runtime.flows.testBuild(doc,doc.fixtures.samples[0]!.inputs,bindings,examples)
      while(run.state==='waiting_approval')run=await runtime.flows.approveStep(run.approvalId!,true,run.pendingForm?.actions[0]?.id)
      if(run.state!=='passed'){
        const failed=runtime.flows.stepDebug(run.runId).find(s=>s.state==='failed')
        throw Error([failed?.nodeId,run.error??run.state].filter(Boolean).join(' · '))
      }
      const expected=doc.fixtures.samples[0]!.expectedOutputs
      if(expected!==undefined&&!isDeepStrictEqual(run.output,expected))throw Error('样例输出与预期不一致：'+JSON.stringify({expected,actual:run.output}).slice(0,1200))
      testedBindings=bindings
      const simulated=Object.values(doc.requirements.toolSlots).some(s=>s.mode==='write'||s.highRisk)
      return sealFlowDocument({...doc,fixtures:{samples:doc.fixtures.samples.map(s=>({...s,name:simulated?'构建验证样例（模拟外部写入）':s.name}))}},true)
    }
    const built=await draftWorkflowFromDescription({...buildOptions,validateBuild,availableTools})
    const draft=await runtime.flows.saveFlow(built.draft,testedBindings)
    return {...built,draft}
  }
  if(!scopeId||source.kind!=='router-goal'||runtime.goals.get(source.id)?.scopeId!==scopeId)throw Error('Trial unavailable for this scope')
  const options={...buildOptions,source}
  if(request.runReplay===false){
    const built=await distillWorkflowFromTrial(options)
    return {draft:await runtime.flows.saveFlow(built.draft),report:built.report}
  }
  const built=await buildAndReplayWorkflow({...options,bindings:()=>({modelBindings:{},toolBindings:{}})})
  if(!built.replay.sealedDocument)throw Error('工作流回放验证失败：'+built.replay.diffs.map(d=>d.message).join('、'))
  return {document:await runtime.flows.saveFlow(built.replay.sealedDocument),report:{...built.report,replayRepairs:built.replayRepairs},diffs:built.replay.diffs}
}
// Chat only needs the saved workflow receipt. The canvas retrieves the full graph by id.
export async function buildFlowForChat(...args:Parameters<typeof buildScopedFlow>){
  const result=await buildScopedFlow(...args)
  const doc='document' in result && result.document ? result.document : result.draft!
  return {id:doc.id,name:doc.name,status:doc.status,verificationSample:doc.fixtures.samples[0]?.name}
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
    const {draft,report}=p.source?await distillWorkflowFromTrial({...p,source:p.source,runtime}):await draftWorkflowFromDescription({...p,runtime})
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
    flows.getFlow(flowId)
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
