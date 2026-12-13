import {expect,it} from 'vitest'
import {draftWorkflowFromDescription} from '../src/flow-distiller.ts'
import {ToolConnections} from '../src/tool-connections.ts'
import {vi} from 'vitest'

it('repairs a model response that reports a host-operation blocker instead of a graph',async()=>{
  const candidate={name:'Number',steps:[{id:'value',type:'code',source:'return 2',outputSchema:{type:'integer'}}]}
  const run=vi.fn()
    .mockResolvedValueOnce({text:JSON.stringify({missingCapability:'Cannot save or validate workflows'})})
    .mockResolvedValueOnce({text:JSON.stringify(candidate)})
  const {draft}=await draftWorkflowFromDescription({
    runtime:{model:{run}},nlDescription:'Build, validate and save a workflow that returns 2',
  })
  expect(draft.name).toBe(candidate.name)
  expect(run.mock.calls[1]?.[0].input).toContain('validationError')

})

it('allocates more time to a generated workflow with several model steps',async()=>{
  const steps=['outline','draft','review'].map(id=>({
    id,type:'llm',instructions:'Write one line',promptTemplate:'A test topic',outputSchema:{type:'string'},
  }))
  const model={run:async()=>({threadId:'t',turnId:'r',text:JSON.stringify({name:'Writing',steps})})}
  const {draft}=await draftWorkflowFromDescription({runtime:{model},nlDescription:'Outline, draft, and review a note'})
  expect(draft.execution.limits.maxWallMs).toBe(270000)
})

it('repairs a single code node while preserving an unrelated step',async()=>{
  const keep={id:'keep',type:'code',source:'return "keep this exact text"',inputBindings:{},outputSchema:{}}
  const prompts:string[]=[]
  const model={async run(request:ModelRequest){
    prompts.push(request.input)
    const output=prompts.length===1?{name:'Repair',steps:[keep,{...keep,id:'broken',source:'return ('}]}:
      {patches:[{nodeId:'broken',fields:{source:'return 2'}}]}
    return {threadId:'t',turnId:'r',text:JSON.stringify(output)}
  }}
  const {draft,report}=await draftWorkflowFromDescription({runtime:{model},nlDescription:'repair the calculation'})
  expect(prompts[1]).not.toContain(keep.source)
  expect(report.repairRounds).toBe(1)
  expect(draft.execution.root).toMatchObject({steps:[keep,{id:'broken',source:'return 2'}]})
})

it('discovers an action in a large catalog without sending unrelated names',async()=>{
  const prompts:string[]=[]
  const model={async run(request:ModelRequest){
    prompts.push(request.input)
    const response=[{searchTools:{query:'news'}},{requestToolSpecs:['lookup_news']},
      {name:'Lookup',steps:[{type:'tool',id:'lookup',toolName:'lookup_news',inputBindings:{},outputSchema:{}}]}][prompts.length-1]
    return {threadId:'t',turnId:'r',text:JSON.stringify(response)}
  }}
  const result=await draftWorkflowFromDescription({runtime:{model},nlDescription:'News',
    availableTools:[...Array.from({length:30},(_,i)=>'unrelated_'+i),'lookup_news'],
    describeTool:async()=>({readOnly:true,inputSchema:{type:'object'}}),maxCompileRepairs:0})
  expect(prompts.join('')).not.toContain('unrelated_')
  expect(JSON.parse(prompts[1]!).availableTools).toEqual(['lookup_news'])
  expect(result.report.repairRounds).toBe(0)
})

it('supplies verified custom tool output fields before the first draft without copying sample values',async()=>{
  const store={get:()=>({examples:[{expected:{feeYuan:3.5,items:[{label:'private example'}]}}]})} as unknown as import('../src/store.ts').Store
  const run=vi.fn().mockResolvedValue({text:JSON.stringify({name:'Fee',steps:[
    {id:'fee',type:'tool',toolName:'custom_fee',inputBindings:{},outputSchema:{type:'object'}}
  ]})})
  await draftWorkflowFromDescription({runtime:{store,model:{run}},nlDescription:'Calculate fee',
    availableTools:['custom_fee'],toolMode:async()=>'read',maxCompileRepairs:0})
  const prompt=JSON.parse(run.mock.calls[0]![0].input)
  expect(prompt.verifiedResultShapes).toEqual({custom_fee:[{feeYuan:'number',items:[{label:'string'}]}]})
})

it('resolves listed specifications in a single discovery turn without spending a repair',async()=>{
  const describeTool=vi.fn(async()=>({readOnly:true,inputSchema:{type:'object',required:['query']}}))
  const prompts:string[]=[]
  const model={async run(request:ModelRequest){
    prompts.push(request.input)
    const output=prompts.length===1?{requestToolSpecs:['search','missing','search']}:
      {name:'Lookup',steps:[{type:'tool',id:'lookup',toolName:'search',inputBindings:{query:'books'},outputSchema:{}}]}
    return {threadId:'t',turnId:'r',text:JSON.stringify(output)}
  }}
  const {report}=await draftWorkflowFromDescription({runtime:{model},nlDescription:'Look up books',
    availableTools:['search'],describeTool,maxCompileRepairs:0,toolMode:async()=>'read'})
  expect(describeTool.mock.calls).toEqual([['search']])
  expect(JSON.parse(prompts[1]!).toolSpecs).toEqual({search:{readOnly:true,inputSchema:{type:'object',required:['query']}},missing:{unavailable:true}})
  expect(report.repairRounds).toBe(0)
})

it('offers only live, granted workflow actions and rejects a stale action in a model draft',async()=>{
  const connections=new ToolConnections({store:{list:()=>[]},config:{toolConnections:{feed:{readOnlyTools:['read_feed']}}}} as never)
  vi.spyOn(connections,'configured').mockReturnValue([
    {id:'feed',label:'Feed',transport:'stdio',enabled:true,allowedTools:['read_feed','stale_action']},
    {id:'offline',label:'Offline',transport:'http',enabled:true,allowedTools:['offline_action']},
    {id:'disabled',label:'Disabled',transport:'stdio',enabled:false,allowedTools:['disabled_action']},
  ])
  const inspect=vi.spyOn(connections,'inspect').mockImplementation(async id=>{
    if(id==='offline')throw Error('offline')
    return ['read_feed','ungranted'].map(name=>({name,inputSchema:{type:'object' as const}}))
  })
  const catalog=await connections.workflowCatalog()
  expect(catalog).toEqual([{id:'feed',enabled:true,tools:['read_feed']}])
  expect(inspect).not.toHaveBeenCalledWith('disabled')
  const candidate={name:'News',requirements:{toolSlots:{news:{kind:'mcp',mode:'read',tools:['stale_action']}}},
    execution:{root:{type:'tool',id:'read',toolSlot:'news',toolName:'stale_action',inputBindings:{},outputSchema:{}}}}
  const model={async run(){return {threadId:'t',turnId:'r',text:JSON.stringify(candidate)}}}
  await expect(draftWorkflowFromDescription({runtime:{model},nlDescription:'News',availableTools:catalog[0]!.tools,
    maxCompileRepairs:0})).rejects.toThrow('当前工作区缺少：stale_action')
})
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
