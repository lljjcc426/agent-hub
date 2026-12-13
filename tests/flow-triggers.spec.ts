import {bindWorkflowTools} from '#roppo-harness'
import {it,expect,vi} from 'vitest'
import {BackendRegistry} from '../src/backends/registry.ts'
import {configSchema} from '../src/config.ts'
import {executeFlowTool,flowSpecs} from '../src/flow-tools.ts'
import {buildScopedFlow,executeChatWorkflow,flowHttp} from '../src/flow-triggers.ts'
import type {Runtime} from '../src/runtime.ts'
import {FlowEngine} from '../src/flow-engine.ts'
import {proposeStructureEdit} from '../src/flow-structure-edit.ts'
import {latestWorkflowPreviews,workflowOutput,workflowResult} from '../src/chat-workflow-results.ts'
import {sealFlowDocument,type FlowBlock} from '../src/flow-contract.ts'
import {Store} from '../src/store.ts'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
it('scopes discovery and execution using caller identity supplied by the host',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'flow-tools-')),store=new Store(join(dir,'db'))
  try{
    const flows=new FlowEngine({store})
    const doc=sealFlowDocument({apiVersion:1,format:'roppo-workflow',id:'calc',version:'1.0.0',name:'Calculate',description:'',
      inputs:{type:'object',required:['n'],properties:{n:{type:'integer'}}},outputs:{type:'integer'},
      requirements:{modelSlots:{},toolSlots:{},connectorSlots:{}},fixtures:{samples:[]},execution:{
        limits:{maxWallMs:1000,maxToolCalls:0,maxTotalIterations:1},root:{type:'code',id:'sum',source:'return inputs.n+1',
          inputBindings:{n:{$ref:'$.inputs.n'}},usesTools:[],outputSchema:{type:'integer'}}}},true)
    await flows.saveFlow(doc)
    store.put('flow-binding',doc.id,{scopeId:'team-a',digest:doc.executionDigest,state:'active',toolBindings:{},modelBindings:{}})
    expect(flowSpecs.map(s=>s.name)).toEqual(['flow_list','flow_build','flow_run','flow_inspect'])
    expect(await executeFlowTool(flows,{scopeId:'team-b'},'flow_list',{})).toEqual([])
    await expect(executeFlowTool(flows,{scopeId:'team-b'},'flow_run',{flowId:doc.id,inputs:{n:4}})).rejects.toThrow(/available/i)
    expect(await executeFlowTool(flows,{scopeId:'team-a'},'flow_run',{flowId:doc.id,inputs:{n:4}})).toMatchObject({state:'passed',output:5})
    const [runTool] = bindWorkflowTools(flows, context => ({scopeId:context.principal}), ['flow_run'])
    const ctx = {principal:'team-a',runId:'r',taskId:'t',operationId:'op',signal:new AbortController().signal}
    expect(await runTool!.execute({flowId:doc.id, inputs:{n:5}},ctx)).toMatchObject({state:'passed',output:6})
    await expect(runTool!.execute({flowId:doc.id, inputs:{n:5}},{...ctx,principal:'team-b'})).rejects.toThrow('Workflow unavailable')
    const occurrence=await flows.startTriggered('team-a','clock:1',doc.id,{n:8})
    const replay=await flows.startTriggered('team-a','clock:1',doc.id,{n:8})
    expect(replay.runId).toBe(occurrence.runId)
    expect(replay.output).toBe(9)
    const runtime={store,flows} as Runtime
    const draft=sealFlowDocument({...doc,id:'revised'},false)
    await flows.saveFlow(draft,{state:'active',digest:draft.executionDigest,toolBindings:{},modelBindings:{}})
    store.put('chat-run','old',{conversationId:'A',createdAt:1,workflowPreviews:[{id:doc.id}]})
    store.put('chat-run','new',{conversationId:'A',createdAt:2,workflowPreviews:[{id:draft.id}]})
    store.put('chat-run','other',{conversationId:'B'})
    const result=await executeChatWorkflow(runtime,'','new',{},'flow_run',{flowId:'@latest',inputs:{n:7}})
    expect(result).toMatchObject({flowId:draft.id,state:'passed',output:8})
    expect(flows.getFlow(draft.id).status).toBe('verified')
    expect((await flows.saveFlow({...draft,name:'Renamed revision'})).status).toBe('verified')
    const runId=(result as {runId:string}).runId
    expect(await executeChatWorkflow(runtime,'','new',{},'flow_inspect',{flowId:draft.id,runId})).toMatchObject({state:'passed',output:8})
    await expect(executeChatWorkflow(runtime,'','other',{},'flow_run',{flowId:draft.id,inputs:{n:7}})).resolves.toMatchObject({state:'passed',output:8})
    await expect(executeChatWorkflow(runtime,'','other',{},'flow_inspect',{flowId:draft.id,runId})).rejects.toThrow(/conversation/i)
    const before=flows.runsFor(draft.id).length
    await expect(executeChatWorkflow(runtime,'','new',{},'flow_run',{flowId:draft.id,inputs:{数量:7}}))
      .rejects.toMatchObject({name:'ToolNotExecutedError',message:expect.stringContaining("required property 'n'")})
    expect(flows.runsFor(draft.id)).toHaveLength(before)
    store.put('flow-definition',draft.id,draft)
    new FlowEngine({store})
    expect(flows.getFlow(draft.id).status).toBe('verified')
    const revision=sealFlowDocument({...draft,execution:{...draft.execution,limits:{...draft.execution.limits,maxTotalIterations:2}}},false)
    await flows.saveFlow(revision)
    new FlowEngine({store})
    expect(flows.getFlow(draft.id).status).toBe('draft')
    expect(flows.verifySuccessfulRun(flows.getRun(runId))).toBeUndefined()
    await expect(flows.startTriggered('team-a','clock:1',doc.id,{n:9})).rejects.toThrow(/conflict/i)
  }finally{store.close();rmSync(dir,{recursive:true,force:true})}
})

it('passes the local model principal separately from the web account on canvas runs and verification',async()=>{
  const cwd=mkdtempSync(join(tmpdir(),'flow-canvas-')),store=new Store(join(cwd,'db'))
  try{
    const config=configSchema.parse({stateDir:cwd,sources:[{id:'desktop',kind:'local',cwd,allowedActors:['owner']}]})
    const model=new BackendRegistry(config,store)
    const calls=vi.spyOn(model,'run').mockResolvedValue({threadId:'test',turnId:'test',text:'"done"'})
    const flows=new FlowEngine({store,model})
    const runtime={store,config,model,flows,settings:{current:()=>({revision:0})},sourceRegistry:{connectionDefinitions:()=>[]},
      toolConnections:{workflowCatalog:async()=>[]}} as unknown as Runtime
    const doc=sealFlowDocument({apiVersion:1,format:'roppo-workflow',id:'report',version:'1.0.0',name:'Report',description:'',
      inputs:{type:'object'},outputs:{type:'string'},fixtures:{samples:[]},
      requirements:{modelSlots:{model:{tier:'general',capabilities:[]}},toolSlots:{},connectorSlots:{}},
      execution:{limits:{maxWallMs:10000,maxToolCalls:0,maxTotalIterations:1},root:{
        id:'write',type:'llm',inputBindings:{},modelSlot:'model',instructions:'Write',promptTemplate:'Generate a report',
        repair:{maxAttempts:0},outputSchema:{type:'string'}}}},true)
    await flows.saveFlow(doc,{digest:doc.executionDigest,state:'active',modelBindings:{model:{backendId:'codex'}},toolBindings:{}})
    const options={userId:'web-account',principal:{source:'desktop',actor:'owner'}}
    for(const body of [{inputs:{},draft:JSON.stringify(doc)},{inputs:{}}]){
      await expect(flowHttp(runtime,'POST','/api/flows/report/run',body,'web-account')).resolves.toMatchObject({state:'passed',options})
      await expect(flowHttp(runtime,'POST','/api/flows/report/verify',body,'web-account')).resolves.toMatchObject({verified:true,run:{options}})
    }
    expect(calls.mock.calls.map(([request])=>request.principal)).toEqual(Array(4).fill(options.principal))
  }finally{store.close();rmSync(cwd,{recursive:true,force:true})}
})

it('verifies the new workflow and tests the changed path before saving a revision',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'flow-verification-')),store=new Store(join(dir,'db'))
  try{
    const flows=new FlowEngine({store})
    const candidate={name:'Calculate',inputs:{type:'object',required:['n'],properties:{n:{type:'integer'}}},
      outputs:{type:'integer'},sampleInputs:{n:2},expectedOutput:3,execution:{root:{type:'code',id:'sum',source:'return inputs.n+1',
        inputBindings:{n:{$ref:'$.inputs.n'}},outputSchema:{type:'integer'}}}}
    const runtime={
      store,flows,model:{run:async()=>({threadId:'model-test',turnId:'build-test',text:JSON.stringify(candidate)})},
      settings:{current:()=>({revision:0})},sourceRegistry:{connectionDefinitions:()=>[]},
      config:{sources:[],toolConnections:{},backends:{}},toolConnections:{workflowCatalog:async()=>[]},
      chat:{recordWorkflowPreview:()=>{}},
    } as unknown as Runtime
    const built=await buildScopedFlow(runtime,'',{nlDescription:'Add one'})
    if(!('draft' in built))throw Error('Expected a description-based build')
    const original=built.draft
    expect(original.status).toBe('verified')
    store.put('chat-run','edit',{conversationId:'A',createdAt:1,workflowPreviews:[{id:original.id}]})
    const edit={flowId:original.id,nodeId:'sum',action:'add_condition',when:{op:'eq',args:[{$ref:'$.inputs.n'},4]},
      override:{source:'return 8',inputBindings:{}},sampleInputs:{n:4},expectedOutput:8}
    const updated=await executeChatWorkflow(runtime,'','edit',{},'flow_build',{nlDescription:'Return 8 for four',edit}) as {id:string;status:string}
    expect(updated.status).toBe('verified')
    expect(updated).toMatchObject({inputs:original.inputs})
    expect(flows.getFlow(updated.id).fixtures.samples[0]).toMatchObject({inputs:{n:4},expectedOutputs:8})
    const failed=await executeChatWorkflow(runtime,'','edit',{},'flow_build',{nlDescription:'Return 9 for four',edit:{...edit,expectedOutput:9}}) as {status:string;verification:string}
    expect(failed.status).toBe('draft')
    expect(failed.verification).toContain('样例输出与预期不一致')
  }finally{store.close();rmSync(dir,{recursive:true,force:true})}
})

it('uses the marked number to restrict a chat edit to its selected node',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'flow-annotation-')),store=new Store(join(dir,'db'))
  try{
    const flows=new FlowEngine({store})
    const code=(id:string,source:string)=>({type:'code' as const,id,source,inputBindings:{},usesTools:[],outputSchema:{type:'integer'}})
    const first=code('first','return 12')
    const second=code('second','return 34')
    const original=sealFlowDocument({apiVersion:1,format:'roppo-workflow',id:'marked-workflow',version:'1.0.0',name:'Marked workflow',description:'',
      inputs:{type:'object'},outputs:{type:'integer'},requirements:{modelSlots:{},toolSlots:{},connectorSlots:{}},fixtures:{samples:[]},
      execution:{limits:{maxWallMs:1000,maxToolCalls:0,maxTotalIterations:1},root:{type:'sequence',id:'main',steps:[first,second]}}},false)
    await flows.saveFlow(original)
    store.put('chat-run','edit',{conversationId:'A',createdAt:1})
    store.put('chat-run','build',{conversationId:'A',createdAt:0,workflowPreviews:[{id:original.id}]})
    const runtime={store,flows,model:{},settings:{current:()=>({revision:0})},sourceRegistry:{connectionDefinitions:()=>[]},
      config:{sources:[],toolConnections:{},backends:{}},toolConnections:{workflowCatalog:async()=>[]},
      chat:{recordWorkflowPreview:()=>{}},
    } as unknown as Runtime
    const annotations={workflowId:original.id,name:original.name,executionDigest:original.executionDigest,annotations:[
      {number:1,title:'Code',targets:[{kind:'node' as const,id:first.id}]},
      {number:2,title:'Code',targets:[{kind:'node' as const,id:second.id}]},
    ]}
    const edit={flowId:original.id,nodeId:first.id,annotationNumber:1,action:'update_node',settings:{source:'return 99'}}
    const update=(change:typeof edit)=>executeChatWorkflow(runtime,'','edit',{},'flow_build',
      {nlDescription:'1号位置返回 99',edit:change},undefined,annotations)
    await expect(update({...edit,nodeId:second.id})).rejects.toThrow('修改目标与标注不符')
    const saved=await update(edit) as {id:string}
    expect(flows.getFlow(saved.id).execution.root).toEqual({...original.execution.root,steps:[{...first,source:'return 99'},second]})
    expect(flows.getFlow(original.id).execution).toEqual(original.execution)
  }finally{store.close();rmSync(dir,{recursive:true,force:true})}
})

it('patches multiple saved nodes without calling the builder and still supports references across chats',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'flow-patch-')),store=new Store(join(dir,'db'))
  try{
    const flows=new FlowEngine({store})
    const add:FlowBlock={type:'code',id:'sum',source:'return inputs.n+1',inputBindings:{n:{$ref:'$.inputs.n'}},
      usesTools:[],outputSchema:{type:'integer'}}
    const finish:FlowBlock={...add,id:'finish',source:'return inputs.n',inputBindings:{n:{$ref:'$.steps.sum.outputs'}}}
    const audit:FlowBlock={...add,id:'audit',source:'return inputs.n',inputBindings:{n:{$ref:'$.steps.finish.outputs'}}}
    const original=sealFlowDocument({apiVersion:1,format:'roppo-workflow',id:'original',version:'1.0.0',name:'Calculate',description:'',
      inputs:{type:'object',required:['n'],properties:{n:{type:'integer'}}},outputs:{type:'integer'},
      requirements:{modelSlots:{},toolSlots:{},connectorSlots:{}},
      fixtures:{samples:[{id:'example',name:'Example',inputs:{n:2},expectedOutputs:3,expectedAssertionsPass:true,mockWriteReceipts:{}}]},
      execution:{limits:{maxWallMs:1000,maxToolCalls:0,maxTotalIterations:1},
        root:{type:'sequence',id:'main',steps:[add,finish,audit]}}},false)
    await flows.saveFlow(original,{state:'active',digest:original.executionDigest,scopeId:'workspace',toolBindings:{},modelBindings:{}})
    store.put('chat-run','original',{conversationId:'A',createdAt:1,workflowPreviews:[{id:original.id}]})
    store.db.prepare("DELETE FROM records WHERE kind='chat-run' AND id=?").run('original')
    store.put('chat-run','continue',{conversationId:'B',createdAt:2})
    store.put('chat-run','unrelated',{conversationId:'C',createdAt:2})
    const previews: unknown[]=[]
    let buildCalls=0
    const runtime={
      store,flows,model:{run:async({input}:{input:string})=>{
        buildCalls++
        const {referenceWorkflow:source}=JSON.parse(input)
        expect(source).toMatchObject({id:original.id,inputs:original.inputs,outputs:original.outputs,execution:original.execution})
        expect(source.sampleInputs).toBeUndefined()
        return {threadId:'model-test',turnId:'rebuild-test',text:JSON.stringify({
          name:'Independent calculator',inputs:source.inputs,outputs:source.outputs,
          sampleInputs:{n:2},expectedOutput:4,
          steps:[{...add,source:'return inputs.n+2'}],
        })}
      }},
      settings:{current:()=>({revision:0})},sourceRegistry:{connectionDefinitions:()=>[]},
      config:{sources:[],toolConnections:{},backends:{}},toolConnections:{workflowCatalog:async()=>[]},
      chat:{recordWorkflowPreview:(_runId:string,preview:unknown)=>previews.push(preview)},
    } as unknown as Runtime
    const split={type:'sequence',id:'sum',steps:[{...add,id:'increment'},{...add,id:'repeat',
      inputBindings:{n:{$ref:'$.steps.increment.outputs'}}}]}
    const revisedFinish={...finish,source:'return inputs.n*2',inputBindings:{n:{$ref:'$.steps.repeat.outputs'}}}
    const request={nlDescription:'Split the increment into two stages and double the result',edit:{
      flowId:original.id,action:'patch',changes:[
        {action:'replace_node',nodeId:'sum',block:split},
        {action:'update_node',nodeId:'finish',settings:{source:revisedFinish.source,inputBindings:revisedFinish.inputBindings}},
      ],sampleInputs:{n:2},expectedOutput:8,
    }}
    await expect(executeChatWorkflow(runtime,'other','unrelated',{},'flow_build',request)).rejects.toThrow(/workspace/i)
    await expect(executeChatWorkflow(runtime,'workspace','continue',{},'flow_build',{
      nlDescription:'Edit the saved workflow',replacesFlowId:original.id,
    })).rejects.toThrow('Use edit')
    expect(await executeChatWorkflow(runtime,'workspace','continue',{},'flow_list',{})).toEqual([expect.objectContaining({id:original.id,name:original.name,savedInThisChat:false})])
    const saved=await executeChatWorkflow(runtime,'workspace','continue',{},'flow_build',request) as {id:string;status:string}
    expect(saved.status).toBe('verified')
    expect(buildCalls).toBe(0)
    expect(previews).toEqual([{id:saved.id,name:original.name,replacesFlowId:original.id}])
    const revised=flows.getFlow(saved.id)
    expect(revised.fixtures.samples[0]?.expectedOutputs).toBe(8)
    expect(revised.execution.root).toEqual({...original.execution.root,steps:[split,revisedFinish,audit]})
    const copy=await executeChatWorkflow(runtime,'workspace','continue',{},'flow_build',{
      nlDescription:'Use this as a reference for an independent calculator',referenceFlowId:original.id,
    }) as {id:string;status:string}
    expect(copy).toMatchObject({status:'verified'})
    expect(buildCalls).toBe(1)
    expect(flows.getFlow(copy.id)).toMatchObject({name:'Independent calculator'})
    expect(flows.getFlow(copy.id).provenance?.replacesFlowId).toBeUndefined()
    expect(flows.getFlow(saved.id).provenance?.replacesFlowId).toBe(original.id)
    expect(flows.getFlow(original.id)).toEqual(original)
  }finally{store.close();rmSync(dir,{recursive:true,force:true})}
})

it('reviews a generated result, forwards the accepted revision and stops on a second rejection',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'flow-review-')),store=new Store(join(dir,'db'))
  try{
    const model={run:async({input}:{input:string})=>({text:JSON.stringify(input.includes('previousDraft')?'revised':'initial')})}
    const flows=new FlowEngine({store,model} as unknown as Runtime)
    const original=sealFlowDocument({apiVersion:1,format:'roppo-workflow',id:'proposal',version:'1.0.0',name:'Proposal',description:'',
      inputs:{type:'object'},outputs:{type:'string'},fixtures:{samples:[]},
      requirements:{modelSlots:{model:{tier:'general',capabilities:[]}},toolSlots:{},connectorSlots:{}},
      execution:{limits:{maxWallMs:120000,maxToolCalls:0,maxTotalIterations:1},root:{id:'main',type:'sequence',steps:[
        {id:'idea',type:'llm',inputBindings:{},modelSlot:'model',instructions:'Draft',promptTemplate:'Generate an idea',
          repair:{maxAttempts:1},outputSchema:{type:'string'}},
        {id:'publish',type:'code',inputBindings:{text:{$ref:'$.steps.idea.outputs'}},source:'return inputs.text',usesTools:[],outputSchema:{type:'string'}},
      ]}}},true)
    const draft=await proposeStructureEdit(original,{flowId:original.id,nodeId:'idea',action:'insert_approval',position:'after',reworkOnce:true},'Review')
    await flows.saveFlow(draft,{digest:draft.executionDigest,state:'active',modelBindings:{model:{backendId:'test'}},toolBindings:{}})
    for(const decision of ['accept','stop']){
      const first=await flows.startRun(draft.id,{})
      expect(first.pendingForm?.content).toContain('initial')
      const second=await flows.approveStep(first.approvalId!,true,'revise')
      expect(second.pendingForm?.content).toContain('revised')
      const result=await flows.approveStep(second.approvalId!,true,decision)
      if(decision==='accept')expect(result).toMatchObject({state:'passed',output:'revised'})
      else{
        expect(result).toMatchObject({state:'cancelled',output:{status:'已停止'}})
        expect(flows.stepDebug(result.runId).some(step=>step.nodeId==='publish')).toBe(false)
      }
    }
  }finally{store.close();rmSync(dir,{recursive:true,force:true})}
})

it('presents workflow documents and downloads returned file bytes without including them in the result fields',()=>{
  const run={
    runId:'run-1',state:'passed' as const,started:1,ended:8,
    doc:{name:'Release notes',outputs:{type:'object'}},
    output:{version:'v1',technicalChangelog:'# Changes',userReleaseNotes:['New export'],
      files:[{name:'sample.bin',data:'AAECAw=='}],
      release:{filename:'release-v1.md',mimeType:'text/markdown',content:'# Release'}},
  }
  const result=workflowResult(run,'conversation-1')
  expect(result.documents).toEqual(['# Changes','- New export'])
  expect(result).not.toHaveProperty('fields')
  expect(result.files.map(f=>f.name)).toEqual(['sample.bin','release-v1.md','technicalChangelog.md','userReleaseNotes.md'])
  expect(result.files[0]).toMatchObject({size:4,url:'/api/chat/conversations/conversation-1/workflow-runs/run-1/files/0'})
  const file=workflowOutput(run).files[0]!
  expect([...Buffer.from(file.data,file.encoding)]).toEqual([0,1,2,3])
  expect(workflowOutput(run).files[1]).toMatchObject({name:'release-v1.md',data:'# Release',encoding:'utf8'})
  expect(workflowResult({...run,state:'failed'},'conversation-1').files).toEqual([])
})

it('shows the final revision per workflow in a reply, including older rebuild records',()=>{
  const draft={id:'workflow-e4ffd917-d45b-459e-8c2a-abab97ec8f5c',name:'购物计算器'}
  const rebuilt={id:'rebuilt',name:draft.name}
  const withApproval={id:'approved',name:draft.name,replacesFlowId:rebuilt.id}
  const independent={id:'independent',name:draft.name}
  const description=(id:string)=>id===rebuilt.id?'沿用 '+draft.id+' 的算价步骤，改成先算价再审核。':undefined
  expect(latestWorkflowPreviews([draft,rebuilt],description)).toEqual([rebuilt])
  expect(latestWorkflowPreviews([draft,rebuilt,withApproval,independent],description)).toEqual([withApproval,independent])
})
