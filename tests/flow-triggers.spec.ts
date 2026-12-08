import {bindWorkflowTools} from '#roppo-harness'
import {it,expect} from 'vitest'
import {executeFlowTool,flowSpecs} from '../src/flow-tools.ts'
import {FlowEngine} from '../src/flow-engine.ts'
import {sealFlowDocument} from '../src/flow-contract.ts'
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
    await expect(flows.startTriggered('team-a','clock:1',doc.id,{n:9})).rejects.toThrow(/conflict/i)
  }finally{store.close();rmSync(dir,{recursive:true,force:true})}
})
