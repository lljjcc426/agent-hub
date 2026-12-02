import {z} from 'zod'
import type {Runtime} from './runtime.ts'
import {readFlowDocument,sealFlowDocument,computeFlowExecutionDigest,parseNodeEdit} from './flow-contract.ts'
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
export async function buildScopedFlow(runtime:Runtime,scopeId:string,request:FlowBuildRequest){
  const source=request.traceSource??(request.goalId?{kind:'router-goal',id:request.goalId}:request.conversationId?{kind:'session',id:request.conversationId}:undefined)
  if(!source)return draftWorkflowFromDescription({runtime,nlDescription:request.nlDescription})
  if(source.kind!=='router-goal'||runtime.goals.get(source.id)?.scopeId!==scopeId)throw Error('Trial unavailable for this scope')
  const options={runtime,source,nlDescription:request.nlDescription}
  if(request.runReplay===false){
    const built=await distillWorkflowFromTrial(options)
    return {draft:built.draft,report:built.report}
  }
  const built=await buildAndReplayWorkflow({...options,bindings:()=>({modelBindings:{},toolBindings:{}})})
  return {document:built.replay.sealedDocument??built.draft,report:{...built.report,replayRepairs:built.replayRepairs},diffs:built.replay.diffs}
}
export async function flowHttp(runtime:Runtime,method:string,path:string,body:unknown){
  const portable=runtimeFlowPortability(runtime),flows=runtime.flows
  const parts=path.split('/').filter(Boolean).slice(2)
  if(method==='GET'){
    if(!parts.length)return flows.listFlows().map(doc=>({id:doc.id,name:doc.name,version:doc.version,status:doc.status,
      bindingState:runtime.store.get<FlowBindings>('flow-binding',doc.id)?.state??'unbound'}))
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
  if(parts.join('/')==='distill'){
    const p=z.strictObject({nlDescription:id,source:z.strictObject({id,kind:id}).optional(),backendId:id.optional(),model:id.optional()}).parse(body)
    const {draft,report}=p.source?await distillWorkflowFromTrial({...p,source:p.source,runtime}):await draftWorkflowFromDescription({...p,runtime})
    return {draft,report}
  }
  if(parts[0]==='runs'&&parts[2]==='resume')return flows.resumeRun(parts[1]!)
  if(parts[0]==='approvals'&&parts[2]==='decide')return flows.approveStep(parts[1]!,z.strictObject({approve:z.boolean()}).parse(body).approve)
  const [flowId,action]=parts
  if(!flowId||parts.length!==2)throw Error('Unknown flow route')
  switch(action){
    case 'bind':{
      const p=z.strictObject({bindings,requestId:id,scopeId:id.optional()}).parse(body)
      if(p.scopeId)runtime.scopes.scope(p.scopeId)
      return portable.bindFlow(flowId,p.bindings,p.requestId,p.scopeId)
    }
    case 'dry-run':return portable.dryRunWithFixtures(flowId,z.strictObject({sampleId:id.optional()}).parse(body).sampleId)
    case 'run':{
      const p=z.strictObject({inputs,debug:z.boolean().optional(),stopAfterNodeId:id.optional()}).parse(body)
      return flows.startRun(flowId,p.inputs,{mode:p.debug?'debug_step':'live',stopAfterNodeId:p.stopAfterNodeId})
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
