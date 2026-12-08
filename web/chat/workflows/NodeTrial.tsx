import {useState} from 'react'
import {childLists,validateGraphSemantics} from '../../../src/flow-graph-shared.ts'
import type {FlowBlock,FlowDocument} from '../../../src/flow-contract.ts'
import {GlassButton,JsonTreeInspector} from '../lumina/LuminaPrimitives.tsx'
import {FlowInputs,type FlowRunDetail} from './FlowInspector.tsx'
import {friendlyKindName,type Labels} from './FlowCanvas.tsx'
import {nodeKind} from './transforms.ts'

function prepareTrial(doc:FlowDocument,block:FlowBlock){
  const ids=new Set<string>(),models=new Set<string>(),tools=new Set<string>()
  function scan(b:FlowBlock){
    ids.add(b.id)
    if(b.type==='llm'){models.add(b.modelSlot);b.agentTools?.forEach(slot=>tools.add(slot))}
    if(b.type==='tool')tools.add(b.toolSlot)
    if(b.type==='code')b.usesTools.forEach(slot=>tools.add(slot))
    for(const group of childLists(b))group.forEach(scan)
  }
  scan(block)
  const fields=new Map<string,string>(),schemas=validateGraphSemantics(doc,block.id).refSchemas
  const properties:Record<string,FlowDocument['inputs']>={}
  function mapRef(path:string){
    if(path.startsWith('$.steps.')&&ids.has(path.split('.')[2]!))return path
    if(path.startsWith('$.loop.')&&block.type==='forEach')return path
    let name=fields.get(path)
    if(!name){
      const part=path.split('.').at(-1)??'value'
      name=part
      let suffix=2
      while(Object.hasOwn(properties,name))name=part+'_'+suffix++
      fields.set(path,name)
      properties[name]={...schemas[path],description:path.replace(/^\$\./,'')}
    }
    return '$.inputs.'+name
  }
  const root=structuredClone(block)
  function rewrite(value:unknown){
    if(!value || typeof value!=='object')return
    if('$ref' in value && typeof value.$ref==='string' && value.$ref.startsWith('$.')){
      value.$ref=mapRef(value.$ref)
      return
    }
    Object.values(value).forEach(rewrite)
  }
  function prepare(node:FlowBlock){
    if('inputBindings' in node){
      // Code tests accept the function's named arguments, including unbound inputs.
      if(node===root && node.type==='code' && !node.variant){
        for(const [name,value] of Object.entries(node.inputBindings)){
          const path=value && typeof value==='object' && '$ref' in value ? String(value.$ref) : ''
          const type=Array.isArray(value)?'array':typeof value
          properties[name]=path?{...schemas[path],description:path}:{type:value===null?'null':type,default:value}
          node.inputBindings[name]={$ref:'$.inputs.'+name}
        }
      }else if(node===root && node.type==='code' && node.variant==='document' && node.inputBindings.file && typeof node.inputBindings.file==='object' && '$ref' in node.inputBindings.file && node.inputBindings.file.$ref==='$.inputs'){
        properties.files={type:'array',title:'Array[File]',items:{type:'object'},minItems:1}
        node.inputBindings.file={$ref:'$.inputs.files'}
      }else rewrite(node.inputBindings)
    }
    if('assertions' in node)rewrite(node.assertions)
    if(node.type==='branch')node.cases.forEach(c=>rewrite(c.when))
    if(node.type==='forEach'){
      if(!node.until)node.collectionRef=mapRef(node.collectionRef)
      if(node.resultRef)node.resultRef=mapRef(node.resultRef)
      if(node.variables) for(const spec of Object.values(node.variables))rewrite(spec.initial)
      rewrite(node.until)
    }
    childLists(node).forEach(group=>group.forEach(prepare))
  }
  prepare(root)
  const inputs={type:'object',properties,required:Object.keys(properties)}
  const document:FlowDocument={...doc,status:'draft',inputs,outputs:{},execution:{limits:doc.execution.limits,root},fixtures:{samples:[]},
    requirements:{modelSlots:Object.fromEntries(Object.entries(doc.requirements.modelSlots).filter(([slot])=>models.has(slot))),
      toolSlots:Object.fromEntries(Object.entries(doc.requirements.toolSlots).filter(([slot])=>tools.has(slot))),connectorSlots:{}}}
  return document
}
export function NodeTrial({document,block,L,run,decide,toChat}:{document:FlowDocument;block:FlowBlock;L:Labels;run:(doc:FlowDocument,inputs:unknown)=>Promise<FlowRunDetail>;decide:(id:string,actionId:string)=>Promise<FlowRunDetail>;toChat?:(message:string)=>void}){
  const trial=prepareTrial(document,block)
  const [input,setInput]=useState('{}'),[busy,setBusy]=useState(false),[error,setError]=useState('')
  const [result,setResult]=useState<FlowRunDetail>()
  async function submit(){
    setBusy(true);setError('');setResult(undefined)
    try{setResult(await run(trial,JSON.parse(input)))}catch(e){setError(e instanceof Error?e.message:String(e))}finally{setBusy(false)}
  }
  return <div className="wf-inspector-stack">
    <strong>{L('Test run','测试运行')} {friendlyKindName(nodeKind(block),L)}</strong>
    <FlowInputs schema={trial.inputs} value={input} change={setInput} L={L}/>
    <GlassButton busy={busy} onClick={()=>void submit()}>{L('Start run','开始运行')}</GlassButton>
    {result?.state==='waiting_approval'&&result.pendingForm&&<section className="wf-field"><p>{result.pendingForm.content}</p>
      {result.pendingForm.actions.map(action=><GlassButton key={action.id} disabled={busy} onClick={async()=>{
        setBusy(true);setError('')
        try{setResult(await decide(result.approvalId!,action.id))}catch(e){setError(e instanceof Error?e.message:String(e))}finally{setBusy(false)}
      }}>{action.label}</GlassButton>)}</section>}
    {error&&<p role="alert">{error}</p>}
    {result&&<><strong>{result.state==='passed'?L('Success','成功'):result.state}</strong>{result.error&&<p role="alert">{result.error}</p>}
      <JsonTreeInspector title={L('Output','输出')} value={result.output}/>
      {toChat&&<GlassButton onClick={()=>{
        const excerpt=(value:unknown)=>JSON.stringify(value,(_key,v)=>v&&typeof v==='object'&&typeof v.name==='string'&&typeof v.data==='string'?{name:v.name}:v)?.slice(0,2000)
        toChat(L('Review this node test','分析这次节点试跑')+'\n'+JSON.stringify({workflowId:document.id,nodeId:block.id,runId:result.runId,state:result.state,error:result.error,input:excerpt(result.inputs),output:excerpt(result.output)}))
      }}>{L('Add test to chat','将试跑结果带入对话')}</GlassButton>}</>}
  </div>
}
