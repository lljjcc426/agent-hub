import {randomUUID} from 'node:crypto'
import {sealFlowDocument,FlowDocumentSchema,type FlowDocument,type FlowBlock} from './flow-contract.ts'
import {compileFlowDocument} from './flow-compiler.ts'
import {executeFlowLlmNode} from './flow-llm-adapter.ts'
import {extractTrialTrace,redactTrialValue,type ExecutionTraceSource,type NormalizedTrialTrace} from './flow-trace-extractor.ts'
import type {Runtime} from './runtime.ts'
import {z} from 'zod'
import {runShadowReplay} from './flow-replay.ts'
import type {FlowBindings} from './flow-engine.ts'

type Host=Pick<Runtime,'model'>&Partial<Pick<Runtime,'store'|'usage'>>
interface DistillOptions {runtime:Host;source:ExecutionTraceSource;nlDescription:string;backendId?:string;model?:string;maxCompileRepairs?:number;signal?:AbortSignal}
const candidateSchema=FlowDocumentSchema.pick({id:true,version:true,name:true,description:true,requirements:true,inputs:true,outputs:true,execution:true})
type Candidate=z.infer<typeof candidateSchema>
export function translateDataCommand(command:string):string|undefined{
  const projection=/^jq\s+'\.([A-Za-z_]\w*)\[\]\.([A-Za-z_]\w*)'$/.exec(command.trim())
  if(projection)return 'return inputs.data['+JSON.stringify(projection[1])+'].map(row => row['+JSON.stringify(projection[2])+'])'
  const field=/^jq\s+'\.([A-Za-z_]\w*)'$/.exec(command.trim())
  if(field)return 'return inputs.data['+JSON.stringify(field[1])+']'
}
function addGates(block:FlowBlock,doc:Candidate,trace:NormalizedTrialTrace,receipts:FlowDocument['fixtures']['samples'][number]['mockWriteReceipts'],remaining:Set<number>):FlowBlock{
  if(block.type==='tool'){
    const match=trace.steps.findIndex((s,i)=>remaining.has(i)&&s.name===block.toolName)
    const event=trace.steps[match]
    if(!event)throw Error('Tool has no trial evidence: '+block.toolName)
    remaining.delete(match)
    const slot=doc.requirements.toolSlots[block.toolSlot]
    if(!slot)throw Error('Unknown tool slot: '+block.toolSlot)
    if(event.mode==='write')slot.mode='write'
    if(event.highRiskCandidate)slot.highRisk=true
    if(slot.mode==='write'||slot.highRisk){
      receipts[block.id]={toolName:event.name,args:z.record(z.string(),z.json()).parse(event.args),
        requestDigest:event.requestDigest,mockResult:z.json().parse(event.result)}
      return {type:'sequence',id:'guard_'+block.id,steps:[
        {type:'approval',id:'approve_'+block.id,summaryTemplate:'Approve '+block.toolName,riskLevel:'high'},block,
      ]}
    }
  }
  const map=(child:FlowBlock)=>addGates(child,doc,trace,receipts,remaining)
  switch(block.type){
    case 'sequence':return {...block,steps:block.steps.map(map)}
    case 'parallel':return {...block,branches:block.branches.map(list=>list.map(map))}
    case 'branch':return {...block,cases:block.cases.map(c=>({...c,block:map(c.block)})),...(block.default&&{default:map(block.default)})}
    case 'forEach':return {...block,body:map(block.body)}
    case 'tryCatch':return {...block,try:map(block.try),catch:map(block.catch),...(block.finally&&{finally:map(block.finally)})}
    default:return block
  }
}
export async function distillWorkflowFromTrial(options:DistillOptions){
  const {runtime,source,signal}=options
  const trace=await extractTrialTrace(runtime,source)
  return {...await compileDraft(options,trace),trace}
}
export function draftWorkflowFromDescription(options:Omit<DistillOptions,'source'>){
  return compileDraft(options)
}
export async function buildAndReplayWorkflow(options:DistillOptions & {
  runtime:Host & Partial<Pick<Runtime,'toolConnections'>>;
  bindings:(doc:FlowDocument)=>Pick<FlowBindings,'modelBindings'|'toolBindings'>
}){
  const trace=await extractTrialTrace(options.runtime,options.source)
  let feedback:unknown,compileRepairs=0
  for(let attempt=0;;attempt++){
    const built=await compileDraft(options,trace,feedback)
    compileRepairs+=built.report.repairRounds
    const replay=await runShadowReplay({runtime:options.runtime,document:built.draft,trace,originalInputs:trace.inputs,bindings:options.bindings(built.draft)})
    if(replay.verified||attempt===2)return {...built,trace,replay,compileRepairs,replayRepairs:attempt}
    feedback=redactTrialValue({candidate:built.draft.execution,diagnostics:replay.diffs,observedSteps:replay.nodeReports})
  }
}
async function compileDraft(options:Omit<DistillOptions,'source'>&{source?:ExecutionTraceSource},trace?:NormalizedTrialTrace,initialFeedback?:unknown){
  const {runtime,source,signal}=options
  const translated=trace?.steps.flatMap((step,index)=>{
    const source=step.transpilableToQuickJS?translateDataCommand(String(step.args.command)):undefined
    return source?[{index,source,inputKey:'data'}]:[]
  })
  const schema=z.toJSONSchema(candidateSchema,{target:'draft-7',io:'input'})
  // Keep the provider response contract compact; the recursive grammar and
  // full local parser are independent of a provider's schema dialect limits.
  const responseSchema={type:'object',required:Object.keys(candidateSchema.shape),
    properties:Object.fromEntries(Object.keys(candidateSchema.shape).map(k=>[k,{}])),additionalProperties:false}
  const instructions='Produce a portable structured workflow. Bind a runtime input with an object, for example inputBindings: {"rows":{"$ref":"$.inputs.rows"}}. A string such as "$.inputs.rows" is literal text. Code source is the body of an async function: access the bound value as inputs.rows and return a JSON value. Only inputBindings keys are available on inputs. Bind a prior result with {"$ref":"$.steps.step_id.outputs"}. Tool inputBindings resolve to the arguments object passed directly to the tool. Preserve the tool argument names and result envelope seen in the trace. Translate pure data processing into bounded QuickJS code. Use parallel branches only for independent reads and bounded forEach for repeated items. Return the candidate JSON described by the grammar.'
  const start=Date.now(),maxRepairs=Math.min(3,Math.max(0,options.maxCompileRepairs??3))
  const reports:unknown[]=[]
  let feedback:unknown=initialFeedback??null
  for(let round=0;round<=maxRepairs;round++){
    const callId=randomUUID()
    runtime.usage?.begin(callId,'subagent',{agentId:'flow-distill'},'workflow_distill')
    let candidate:unknown
    try{
      const result=await executeFlowLlmNode({model:runtime.model,backendId:options.backendId,modelName:options.model,instructions,
        prompt:JSON.stringify({requirement:options.nlDescription,trace,translated,grammar:schema,feedback}),
        promptOnlySchema:true,outputSchema:responseSchema,repairMaxAttempts:1,runContext:{cwd:process.cwd()},signal,onUsage:u=>runtime.usage?.record(callId,0,u)})
      runtime.usage?.finish(callId,'completed')
      candidate=result.output
    }catch(e){runtime.usage?.finish(callId,'failed');throw e}
    try{
      const body=candidateSchema.parse(candidate)
      const receipts:FlowDocument['fixtures']['samples'][number]['mockWriteReceipts']={}
      if(trace){
        const remaining=new Set(trace.steps.map((_,i)=>i))
        body.execution.root=addGates(body.execution.root,body,trace,receipts,remaining)
        if([...remaining].some(i=>trace.steps[i]!.mode==='write'))throw Error('A trial write is missing from the candidate')
      }
      const draft=sealFlowDocument({...body,format:'roppo-workflow',apiVersion:1,
        fixtures:{samples:trace?[{id:'trial',name:'Accepted trial',inputs:trace.inputs,mockWriteReceipts:receipts,expectedOutputs:trace.outputs,expectedAssertionsPass:true}]:[]},
        provenance:{distilledFrom:source?(source.kind==='router-goal'?'router-goal':'direct-harness'):undefined,compiledAt:new Date().toISOString()}},false)
      const compiled=await compileFlowDocument(draft)
      if(compiled.ok)return {draft,report:{repairRounds:round,diagnostics:reports,durationMs:Date.now()-start}}
      feedback={candidate,diagnostics:compiled.diagnostics}
    }catch(e){feedback={candidate,diagnostics:[{message:String(e)}]}}
    reports.push(feedback)
  }
  throw Error('Distillation repair limit reached: '+JSON.stringify(feedback))
}
