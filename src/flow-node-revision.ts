import {randomUUID} from 'node:crypto'
import {z} from 'zod'
import type {Runtime} from './runtime.ts'
import {childLists,validateGraphSemantics} from './flow-graph-shared.ts'
import {parseNodeEdit,type FlowBlock,type FlowDocument} from './flow-contract.ts'
import {compileFlowDocument} from './flow-compiler.ts'
import {executeFlowLlmNode} from './flow-llm-adapter.ts'

// Scope the proposal to editable settings. Ports, children, and capability grants belong to the canvas.
const fields:Record<FlowBlock['type'],string[]>={
  code:['inputBindings','outputSchema','source','timeoutMs'],llm:['inputBindings','instructions','promptTemplate','messages','repair','maxRounds'],
  tool:['inputBindings','retry','onError'],approval:['summaryTemplate','timeoutMs','form'],forEach:['collectionRef','parallelism','maxIterations','iterationError','flatten','resultRef','variables','until'],
  parallel:['maxConcurrency'],branch:['conditions'],sequence:[],tryCatch:[],
}

function editableFields(node:FlowBlock) {
  return fields[node.type].filter(field=>field!=='source'||node.type!=='code'||!node.variant||node.variant==='template')
}

export function applyFlowNodeSettings(node:FlowBlock,patch:Record<string,unknown>):FlowBlock {
  const allowed=editableFields(node)
  if(Object.keys(patch).some(key=>!allowed.includes(key)))throw Error('建议包含所选节点之外的配置')
  const {conditions,...changes}=patch
  let value={...node,...changes}
  if(conditions!==undefined&&node.type==='branch'){
    const list=z.array(z.unknown()).length(node.cases.length).parse(conditions)
    value={...node,cases:node.cases.map((c,i)=>({...c,when:list[i] as typeof c.when}))}
  }
  return parseNodeEdit(node.id,node.type,value)
}

export async function proposeFlowNodeChange(runtime:Pick<Runtime,'model'>&Partial<Pick<Runtime,'usage'>>,doc:FlowDocument,nodeId:string,request:string,principal?:import('./model.ts').ModelRequest['principal']){
  function find(block:FlowBlock):FlowBlock|undefined{
    if(block.id===nodeId)return block
    for(const list of childLists(block))for(const child of list){
      const found=find(child)
      if(found)return found
    }
  }
  const node=find(doc.execution.root)
  if(!node)throw Error('找不到标记的节点')
  const allowed=editableFields(node)
  if(!allowed.length)throw Error('该节点的结构可通过画布连线修改')
  const settings=Object.fromEntries(allowed.map(key=>[key,key==='conditions'&&node.type==='branch'?node.cases.map(c=>c.when):Reflect.get(node,key)]))
  const {refTypes}=validateGraphSemantics(doc,nodeId)
  const callId=randomUUID()
  runtime.usage?.begin(callId,'subagent',{agentId:'flow-edit'},'workflow_distill')
  try{
    const result=await executeFlowLlmNode({model:runtime.model,principal,
      instructions:'Edit only the marked workflow node according to the user request. Return summary in their language and settings containing only changed fields, each with its complete value. For conditions preserve the order and number of cases. A data reference is {"$ref":"$.path"}. For LLMs with messages, edit messages. If the requested edit requires different nodes or permissions, return empty settings and explain in summary. If existing node or workflow descriptions state a rule changed by the patch, include a corrected nodeDescription or workflowDescription in the same language. Preserve their other details.',
      prompt:JSON.stringify({request,workflow:doc.name,workflowDescription:doc.description,node:{id:nodeId,type:node.type,variant:'variant' in node?node.variant:undefined,title:doc.meta?.nodeTitles?.[nodeId],description:doc.meta?.nodeDescriptions?.[nodeId]},settings,availableVariables:refTypes,editableFields:allowed}),
      outputSchema:{type:'object',properties:{summary:{type:'string'},settings:{type:'object'},nodeDescription:{type:'string'},workflowDescription:{type:'string'}},required:['summary','settings']},
      managed:true,promptOnlySchema:true,repairMaxAttempts:1,runContext:{cwd:process.cwd()},onUsage:u=>runtime.usage?.record(callId,0,u)})
    const {summary,settings:patch,nodeDescription,workflowDescription}=result.output as {summary:string;settings:Record<string,unknown>;nodeDescription?:string;workflowDescription?:string}
    const next=applyFlowNodeSettings(node,patch)
    const candidate=structuredClone(doc)
    Object.assign(find(candidate.execution.root)!,next)
    const compiled=await compileFlowDocument(candidate)
    const baseline=compiled.ok?[]:(await compileFlowDocument(doc)).diagnostics.map(d=>JSON.stringify(d))
    const errors=compiled.diagnostics.filter(d=>d.nodeId===nodeId||!baseline.includes(JSON.stringify(d)))
    if(errors.length)throw Error(errors.map(d=>d.message).join('\n'))
    runtime.usage?.finish(callId,'completed')
    return {summary,next,nodeDescription,workflowDescription,fields:Object.keys(patch).filter(key=>JSON.stringify(settings[key])!==JSON.stringify(patch[key]))}
  }catch(error){runtime.usage?.finish(callId,'failed');throw error}
}
