import {applyStepDefaults,compactWorkflowGuide,modelStepBudgetMs,workflowAuthoringGuide} from './flow-authoring.ts'
import {childLists,validateGraphSemantics} from './flow-graph-shared.ts'
import {randomUUID} from 'node:crypto'
import {sealFlowDocument,FlowDocumentSchema,type FlowDocument,type FlowBlock} from './flow-contract.ts'
import {compileFlowDocument} from './flow-compiler.ts'
import {executeFlowLlmNode} from './flow-llm-adapter.ts'
import {extractTrialTrace,redactTrialValue,type ExecutionTraceSource,type NormalizedTrialTrace} from './flow-trace-extractor.ts'
import type {Runtime} from './runtime.ts'
import {z} from 'zod'
import {runShadowReplay} from './flow-replay.ts'
import {findGeneratedTool} from './generated-tools.ts'
import type {FlowBindings} from './flow-engine.ts'

type Host=Pick<Runtime,'model'>&Partial<Pick<Runtime,'store'|'usage'>>
export class MissingWorkflowCapability extends Error {
  constructor(readonly capability:string){super('当前工作区缺少：'+capability)}
}
interface DistillOptions {principal?:import('./model.ts').ModelRequest['principal'];runtime:Host;source:ExecutionTraceSource;nlDescription:string;backendId?:string;model?:string;flowId?:string;triggerId?:string;useConnectionDefault?:boolean;availableTools?:string[];describeTool?:(name:string)=>Promise<{readOnly:boolean;inputSchema:Record<string,unknown>}>;validateBuild?:(doc:FlowDocument,toolExamples:Record<string,unknown>)=>Promise<FlowDocument>;maxCompileRepairs?:number;signal?:AbortSignal}
const candidateSchema=FlowDocumentSchema.pick({id:true,version:true,name:true,description:true,requirements:true,inputs:true,outputs:true,execution:true})
type Candidate=z.infer<typeof candidateSchema>
// Share the verified result structure without sending example contents to the model.
function resultShape(value:unknown):unknown{
  if(Array.isArray(value))return value.length?[resultShape(value[0])]:[]
  if(value===null)return 'null'
  if(typeof value!=='object')return typeof value
  return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,resultShape(item)]))
}
// Ask for readable text in generated file examples; the host owns wire encoding.
function exampleFile(value:unknown){
  if(typeof value==='string' && value.trim())return {name:'sample.txt',data:Buffer.from(value).toString('base64')}
  const file=z.object({name:z.string().min(1),data:z.string().min(1)}).parse(value)
  if(Buffer.from(file.data,'base64').toString('base64')===file.data)return file
  if(!/\.(txt|md|markdown)$/i.test(file.name))throw Error('Supply a plain text excerpt for the sample file')
  return {...file,data:Buffer.from(file.data).toString('base64')}
}
export function normalizeFileSamples(doc: Pick<FlowDocument,'execution'|'inputs'>, sample: FlowDocument['fixtures']['samples'][number]['inputs']) {
  const fields=doc.inputs.properties
  if(!fields||typeof fields!=='object'||Array.isArray(fields))return
  const properties=fields
  function visit(block:FlowBlock){
    if(block.type==='code'&&block.variant==='document'){
      const file=block.inputBindings?.file
      const ref=file&&typeof file==='object'&&!Array.isArray(file)?file.$ref:undefined
      const key=typeof ref==='string' && /^\$\.inputs\.(\w+)$/.exec(ref)?.[1]
      const spec=key && properties[key]
      if(spec&&typeof spec==='object'&&!Array.isArray(spec)){
        spec.title=spec.type==='array'?'Array[File]':'File'
      }
    }
    childLists(block).flat().forEach(visit)
  }
  visit(doc.execution.root)
  for(const [key,spec] of Object.entries(properties)){
    if(!spec||typeof spec!=='object'||Array.isArray(spec)||!(key in sample))continue
    if(spec.title==='File')sample[key]=exampleFile(sample[key])
    if(spec.title==='Array[File]')sample[key]=z.array(z.unknown()).parse(sample[key]).map(exampleFile)
  }
}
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
type DescriptionOptions=Omit<DistillOptions,'source'>&{
  toolMode?:(name:string)=>Promise<'read'|'write'>
  modelCapabilities?:string[]
  referenceWorkflow?:FlowDocument
}
export function draftWorkflowFromDescription(options:DescriptionOptions){
  return compileDraft(options)
}
export async function buildAndReplayWorkflow(options:DistillOptions & {
  runtime:Host & Partial<Pick<Runtime,'toolConnections'>>;
  bindings:(doc:FlowDocument)=>Pick<FlowBindings,'modelBindings'|'toolBindings'>|Promise<Pick<FlowBindings,'modelBindings'|'toolBindings'>>
}){
  const trace=await extractTrialTrace(options.runtime,options.source)
  let feedback:unknown,compileRepairs=0
  for(let attempt=0;;attempt++){
    const built=await compileDraft(options,trace,feedback)
    compileRepairs+=built.report.repairRounds
    const replay=await runShadowReplay({runtime:options.runtime,document:built.draft,trace,originalInputs:trace.inputs,bindings:await options.bindings(built.draft),principal:options.principal})
    if(replay.verified||attempt===2)return {...built,trace,replay,compileRepairs,replayRepairs:attempt}
    feedback=redactTrialValue({candidate:built.draft.execution,diagnostics:replay.diffs,observedSteps:replay.nodeReports})
  }
}
async function compileDraft(options:DescriptionOptions&{source?:ExecutionTraceSource},trace?:NormalizedTrialTrace,initialFeedback?:unknown){
  const {runtime,source,signal,referenceWorkflow:reference}=options
  const referenceWorkflow=reference && {
    id:reference.id,name:reference.name,description:reference.description,
    inputs:reference.inputs,outputs:reference.outputs,requirements:reference.requirements,
    execution:reference.execution,nodeTitles:reference.meta?.nodeTitles,nodeDescriptions:reference.meta?.nodeDescriptions,
  }
  const translated=trace?.steps.flatMap((step,index)=>{
    const source=step.transpilableToQuickJS?translateDataCommand(String(step.args.command)):undefined
    return source?[{index,source,inputKey:'data'}]:[]
  })
  const canInspect=!!options.describeTool && !!options.availableTools?.length
  const pageSize=24
  const catalog=Array.from(new Set(options.availableTools)).sort()
  const largeCatalog=canInspect && catalog.length>pageSize
  const generatedShapes=new Map<string,unknown>()
  if(runtime.store&&!trace){
    for(const name of catalog){
      if(!name.startsWith('custom_'))continue
      const tool=findGeneratedTool(runtime.store,name)
      if(tool)generatedShapes.set(name,tool.examples.map(example=>resultShape(example.expected)))
    }
  }
  const specRequest=[...(canInspect?['requestToolSpecs']:[]),...(largeCatalog?['searchTools']:[])]
  const responseSchema={type:'object',anyOf:[{required:['name','steps']},{required:['name','execution']},...specRequest.map(key=>({required:[key]}))],
    properties:Object.fromEntries([...Object.keys(candidateSchema.shape),'steps','nodeTitles','nodeDescriptions','sampleInputs','expectedOutput','toolExamples',...specRequest].map(k=>[k,{}])),additionalProperties:false}
  const start=Date.now(),maxRepairs=Math.min(3,Math.max(0,options.maxCompileRepairs??3))
  const reports:unknown[]=[]
  let feedback:unknown=initialFeedback??null
  let toolSpecs:Record<string,unknown>|undefined
  let matches:string[]|undefined
  let searches=0
  let repair: {candidate:unknown;nodes:Map<string,FlowBlock>}|undefined
  for(let round=0;round<=maxRepairs;round++){
    const callId=randomUUID()
    runtime.usage?.begin(callId,'subagent',{agentId:'flow-distill',triggerId:options.triggerId},'workflow_distill')
    let candidate:unknown
    try{
      const guide=trace||/文件|论文|文档|附件|file|document|分类器|classifier|并行|parallel|tryCatch|异常/i.test(options.nlDescription)?workflowAuthoringGuide:compactWorkflowGuide
      const visibleShapes=Array.from(generatedShapes).filter(([name])=>
        !largeCatalog||matches?.includes(name)||toolSpecs?.[name]||options.nlDescription.includes(name))
      const result=await executeFlowLlmNode({model:runtime.model,principal:options.principal,backendId:options.backendId,modelName:options.model,useConnectionDefault:options.useConnectionDefault,instructions:guide+
        (visibleShapes.length?'\nverifiedResultShapes lists observed output shapes per custom tool. Use their exact fields and types for the tool node and downstream references. Transform or rename in a later step only.':'')+
        '\nJS runs in QuickJS without Node or browser globals. For URLs use parseUrl(raw): null or {href,protocol,hostname,pathname,hash,entries}. entries is an ordered array of [key,value] pairs. parseUrl(raw, filteredEntries).href rebuilds the URL. Use code variant document with inputBindings.file to extract uploaded text and read its text output. Use a forEach block for a requested iteration over entries. Preserve explicitly requested graph nodes.'+
        '\nYou are the graph author inside the build tool. Return the complete graph and sample. The host will use your returned graph to create, connect, validate and save the workflow. availableTools lists external operations inside that graph only. For recurring work build the per-run steps; the host manages triggers separately.'+
        (referenceWorkflow?'\nUse referenceWorkflow for structure where helpful. Design an independent workflow with its own name, inputs, outputs and sample for the new request.':''),
        prompt:JSON.stringify({requirement:options.nlDescription,referenceWorkflow,availableTools:largeCatalog?matches:options.availableTools,toolSpecs,
          verifiedResultShapes:visibleShapes.length?Object.fromEntries(visibleShapes):undefined,
          catalogSearch:largeCatalog?{total:catalog.length,pageSize,instruction:'Use {searchTools:{query:"English action or service keywords",page:0}} to search granted tool names. Empty query pages through the catalog.'}:undefined,
          discovery:canInspect&&!toolSpecs?'If an external action is needed and its parameters are unknown, first return {requestToolSpecs:[names]} for all relevant listed names in one batch.':undefined,modelCapabilities:options.modelCapabilities,trace,translated,feedback,
          guidance:'Bind an LLM modelSlot with capabilities:["vision"] for uploaded photos, scans or handwritten work when listed. Declare File or Array[File] input schemas ({name:string,data:string}); bind those files directly to the LLM. Use plain text sample files for a small test. For current information use a granted retrieval action. Required external capabilities belong in the graph; the host checks whether their bindings exist. Return reports as workflow output. Only add delivery or a schedule if requested.'}),
        managed:true,promptOnlySchema:true,outputSchema:repair?{type:'object',required:['patches'],properties:{patches:{type:'array',minItems:1,items:{type:'object',required:['nodeId','fields'],properties:{nodeId:{enum:[...repair.nodes.keys()]},fields:{type:'object',minProperties:1}},additionalProperties:false}}},additionalProperties:false}:responseSchema,repairMaxAttempts:1,runContext:{cwd:process.cwd()},signal,onUsage:u=>runtime.usage?.record(callId,0,u)})
      runtime.usage?.finish(callId,'completed')
      candidate=result.output
      if(repair){
        for(const patch of (result.output as {patches:{nodeId:string;fields:Record<string,unknown>}[]}).patches){
          const node=repair.nodes.get(patch.nodeId)!
          for(const [field,value] of Object.entries(patch.fields)){
            if(['id','type','steps','branches','cases','body','__proto__','constructor','prototype'].includes(field))throw Error('Invalid local repair field '+field)
            Object.assign(node,{[field]:value})
          }
        }
        candidate=repair.candidate
        repair=undefined
      }
    }catch(e){runtime.usage?.finish(callId,'failed');throw e}
    if(largeCatalog && candidate && typeof candidate==='object' && 'searchTools' in candidate){
      if(++searches>4)throw Error('Tool catalog search limit reached')
      const {query,page}=z.object({query:z.string(),page:z.number().int().nonnegative().default(0)}).parse(candidate.searchTools)
      const keywords=query.toLowerCase().split(/[\s_-]+/).filter(Boolean)
      matches=catalog.map(name=>({name,score:keywords.filter(k=>name.toLowerCase().includes(k)).length}))
        .filter(hit=>!keywords.length||hit.score>0).sort((a,b)=>b.score-a.score)
        .slice(page*pageSize,(page+1)*pageSize).map(hit=>hit.name)
      round--
      continue
    }
    if(canInspect && candidate && typeof candidate==='object' && 'requestToolSpecs' in candidate){
      if(toolSpecs)throw Error('Tool specifications already supplied; expected a workflow')
      const names=z.array(z.string()).min(1).parse(candidate.requestToolSpecs)
      toolSpecs=Object.fromEntries(await Promise.all([...new Set(names)].map(async name=>[
        name,options.availableTools!.includes(name)?await options.describeTool!(name):{unavailable:true}
      ])))
      round-- // Discovery has its own single turn and does not spend a compile repair.
      continue
    }
    try{
      const {nodeTitles,nodeDescriptions,sampleInputs,expectedOutput,toolExamples,steps,...plan}=candidate as Record<string,unknown>
      const execution=(steps?{root:{id:'main',type:'sequence',steps}}:plan.execution) as {root:FlowBlock}
      const requirements={modelSlots:{},toolSlots:{},connectorSlots:{},...plan.requirements as object} as Candidate['requirements']
      let modelSteps=0
      async function expand(block:FlowBlock){
        if(block.type==='tool' && !trace)block.generatedOutput??='value'
        applyStepDefaults(block,requirements)
        if(block.type==='llm')modelSteps++
        if(block.type==='tool'&&!block.toolSlot){
          block.toolSlot=block.id
          requirements.toolSlots[block.id]??={kind:'mcp',tools:[block.toolName],mode:options.toolMode?await options.toolMode(block.toolName):'write'}
        }
        for(const child of childLists(block).flat())await expand(child)
      }
      await expand(execution.root)
      const usesCachedSearch=Object.values(requirements.modelSlots).some((slot:any)=>slot.capabilities?.includes('cached-web-search'))
      const maxWallMs=Math.max(usesCachedSearch?300000:120000,modelSteps*modelStepBudgetMs)
      const body=candidateSchema.parse({id:'workflow-'+callId,version:'1.0.0',description:'',inputs:{type:'object',properties:{}},outputs:{type:'null'},...plan,...(options.flowId?{id:options.flowId}:{}),
        requirements,
        execution:{limits:{maxWallMs,maxTotalIterations:100,maxToolCalls:20},...execution}})

      if(options.availableTools){
        const missing=Object.values(body.requirements.toolSlots).flatMap(slot=>slot.tools).filter(name=>!options.availableTools!.includes(name))
        if(missing.length)throw new MissingWorkflowCapability([...new Set(missing)].join('、'))
      }
      const receipts:FlowDocument['fixtures']['samples'][number]['mockWriteReceipts']={}
      if(trace){
        const remaining=new Set(trace.steps.map((_,i)=>i))
        body.execution.root=addGates(body.execution.root,body,trace,receipts,remaining)
        if([...remaining].some(i=>trace.steps[i]!.mode==='write'))throw Error('A trial write is missing from the candidate')
      }
      const sample=z.record(z.string(),z.json()).parse(sampleInputs??{})
      normalizeFileSamples(body,sample)
      const draft=sealFlowDocument({...body,format:'roppo-workflow',apiVersion:1,
        meta:{nodeTitles,nodeDescriptions},
        fixtures:{samples:trace?[{id:'trial',name:'Accepted trial',inputs:trace.inputs,mockWriteReceipts:receipts,expectedOutputs:trace.outputs,expectedAssertionsPass:true}]:options.validateBuild?[{id:'example',name:'构建验证样例',inputs:sample,expectedOutputs:expectedOutput,mockWriteReceipts:{},expectedAssertionsPass:true}]:[]},
        provenance:{distilledFrom:source?(source.kind==='router-goal'?'router-goal':'direct-harness'):undefined,compiledAt:new Date().toISOString()}},false)
      const compiled=await compileFlowDocument(draft)
      if(compiled.ok)return {draft:options.validateBuild?await options.validateBuild(draft,z.record(z.string(),z.json()).parse(toolExamples??{})):draft,report:{repairRounds:round,diagnostics:reports,durationMs:Date.now()-start}}
      feedback={candidate,diagnostics:compiled.diagnostics}
      // Missing upstream outputs can require moving a producer or changing its schema.
      if(!trace && compiled.diagnostics.every(d=>d.nodeId&&d.code!=='duplicate_id'&&d.code!=='unassigned_reference')){
        const ids=new Set(compiled.diagnostics.map(d=>d.nodeId))
        const nodes=new Map<string,FlowBlock>()
        function visit(node:FlowBlock){
          const children=childLists(node).flat()
          if(ids.has(node.id)&&!children.length)nodes.set(node.id,node)
          children.forEach(visit)
        }
        visit(execution.root)
        if(nodes.size===ids.size){
          repair={candidate,nodes}
          feedback={instruction:'Return patches containing only the changed node fields. Other nodes are retained by the host.',nodes:[...nodes.values()],upstream:Object.fromEntries([...nodes.keys()].map(id=>[id,validateGraphSemantics(draft,id).availableRefs])),diagnostics:compiled.diagnostics}
        }
      }
    }catch(e){
      if(round===maxRepairs&&e instanceof MissingWorkflowCapability)throw e
      feedback={candidate,diagnostics:[{message:String(e)}]}
    }
    reports.push((feedback as {diagnostics:unknown}).diagnostics)
  }
  throw Error('Distillation repair limit reached: '+JSON.stringify(reports.at(-1)))
}
