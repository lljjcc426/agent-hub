import {expect,it} from 'vitest'
import {draftWorkflowFromDescription} from '../src/flow-distiller.ts'
it('compiles a description-only draft without inventing trial evidence',async()=>{
  const model={run:async(request:ModelRequest)=>{
    expect(request).toMatchObject({backendId:'bound-provider',model:'bound-model',managed:true})
    return {threadId:'t',turnId:'r',text:JSON.stringify({name:'Double',nodeTitles:{double:'Double the number'},
    requirements:{modelSlots:{},connectorSlots:{},toolSlots:{}},inputs:{type:'object',properties:{n:{type:'number'}},required:['n']},outputs:{type:'number'},
    execution:{limits:{maxWallMs:1000,maxTotalIterations:1,maxToolCalls:0},root:{id:'double',type:'code',source:'return inputs.n*2',usesTools:[],inputBindings:{n:{$ref:'$.inputs.n'}},outputSchema:{type:'number'}}}})} }}
  const {draft}=await draftWorkflowFromDescription({runtime:{model},nlDescription:'Double the input number',backendId:'bound-provider',model:'bound-model',flowId:'assigned-id'})
  expect(draft.id).toBe('assigned-id')
  expect(draft.meta?.nodeTitles?.double).toBe('Double the number')
  expect(draft.status).toBe('draft')
  expect(draft.fixtures.samples).toEqual([])
  expect(draft.provenance?.distilledFrom).toBeUndefined()
})
import {distillWorkflowFromTrial,translateDataCommand} from '../src/flow-distiller.ts'
import {runFlowCodeNode} from '../src/code-mode.ts'
import {registerTraceProvider} from '../src/flow-trace-extractor.ts'
import type {ModelRequest} from '../src/model.ts'
it('translates a simple jq projection with no shell or model',async()=>{
  const source=translateDataCommand("jq '.items[].amount'")
  expect(source).toBeDefined()
  const run=await runFlowCodeNode({source:source!,inputs:{data:{items:[{amount:2},{amount:4}]}},tools:[],
    invoke:async()=>{throw Error('unexpected tool')},timeoutMs:1000,maxToolCalls:0,maxOutputBytes:1024})
  expect(run.output).toEqual([2,4])
})
it('repairs compiler diagnostics without giving the model tools',async()=>{
  const prompts:string[]=[]
  const model={async run(r:ModelRequest){
    prompts.push(r.input)
    const repaired=prompts.length>1
    const code={id:'count',type:'code',usesTools:[],inputBindings:{items:{$ref:repaired?'$.inputs.items':'$.inputs.absent'}},
      outputSchema:{type:'integer'},source:repaired?'return inputs.items.length':'return ('}
    const text=JSON.stringify({id:'count',version:'1.0.0',name:'Count',description:'Count incoming items',
      requirements:{modelSlots:{},toolSlots:{},connectorSlots:{}},inputs:{type:'object',required:['items'],properties:{items:{type:'array'}}},
      outputs:{type:'integer'},execution:{limits:{maxWallMs:500,maxTotalIterations:10,maxToolCalls:0},root:code}})
    expect(r.tools).toBeUndefined()
    return {threadId:'t',turnId:'r',text:'```json\n'+text+'\n```'}
  }}
  const runtime={model}
  const remove=registerTraceProvider(runtime,{canExtract:()=>true,extract:async()=>({accepted:true,inputs:{items:[1,2]},outputs:2,
    events:[{name:'count',args:{items:[1,2]},result:2,success:true,annotations:{readOnlyHint:true}}]})})
  try{
    const result=await distillWorkflowFromTrial({runtime,source:{kind:'session',id:'example'},nlDescription:'Count the items'})
    expect(result.draft.status).toBe('draft')
    expect(result.report.repairRounds).toBe(1)
    expect(prompts[1]).toContain('invalid_script')
    expect(prompts[1]).toContain('unassigned_reference')
  }finally{remove()}
})

import {proposeFlowNodeChange} from '../src/flow-node-revision.ts'
import {sealFlowDocument} from '../src/flow-contract.ts'
it('previews only the selected node and rejects proposed changes to its tool permissions',async()=>{
  const doc=sealFlowDocument({apiVersion:1,format:'roppo-workflow',id:'example',version:'1.0.0',name:'Example',description:'',
    requirements:{modelSlots:{},toolSlots:{},connectorSlots:{}},inputs:{type:'object'},outputs:{type:'number'},
    fixtures:{samples:[]},execution:{limits:{maxWallMs:1000,maxTotalIterations:1,maxToolCalls:0},
      root:{id:'start',type:'sequence',steps:[1,2].map(n=>({id:'step'+n,type:'code',source:'return '+n,usesTools:[],inputBindings:{},outputSchema:{type:'number'}}))}}},false)
  let settings:Record<string,unknown>={source:'return 3'}
  const model={async run(request:ModelRequest){
    expect(request.input).not.toContain('return 2')
    return {threadId:'t',turnId:'r',text:JSON.stringify({summary:'Return three',settings})}
  }}
  const change=await proposeFlowNodeChange({model},doc,'step1','Return three')
  expect(change.next).toMatchObject({id:'step1',source:'return 3'})
  expect(JSON.stringify(doc.execution)).toContain('return 1')
  settings={usesTools:['other']}
  await expect(proposeFlowNodeChange({model},doc,'step1','Add tool')).rejects.toThrow('建议包含所选节点之外的配置')
})

it('encodes readable file samples before checking the generated document',async()=>{
  const candidate={name:'Paper',inputs:{type:'object',properties:{paper:{type:'object',title:'File'}},required:['paper']},
    outputs:{type:'object'},sampleInputs:{paper:{name:'摘要.txt',data:'研究结果：用时减少五分钟。'}},
    execution:{root:{id:'read',type:'code',variant:'document',source:'return inputs',usesTools:[],
      inputBindings:{file:{$ref:'$.inputs.paper'}},outputSchema:{type:'object'}}}}
  const model={async run(){return {threadId:'t',turnId:'1',text:JSON.stringify(candidate)}}}
  const {draft}=await draftWorkflowFromDescription({runtime:{model},nlDescription:'读论文',validateBuild:async doc=>doc})
  const file=draft.fixtures.samples[0]!.inputs.paper as {data:string}
  expect(Buffer.from(file.data,'base64').toString('utf8')).toBe(candidate.sampleInputs.paper.data)
})
