import {it,expect} from 'vitest'
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {Runtime} from '../src/runtime.ts'
import {configSchema} from '../src/config.ts'
import {runtimeFlowPortability} from '../src/flow-portability.ts'
import {proposeStructureEdit} from '../src/flow-structure-edit.ts'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Store} from '../src/store.ts'
import {FlowEngine} from '../src/flow-engine.ts'
import {FlowPortability} from '../src/flow-portability.ts'
import {sealFlowDocument} from '../src/flow-contract.ts'
it('preserves downstream references on the supplied-input and default paths of a chat edit',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'flow-override-'))
  const store=new Store(join(dir,'state.sqlite'))
  try{
    const engine=new FlowEngine({store})
    const number={type:'number'}
    const doc=sealFlowDocument({apiVersion:1,format:'roppo-workflow',id:'amounts',version:'1.0.0',name:'Amounts',description:'',
      inputs:{type:'object',properties:{}},outputs:number,requirements:{modelSlots:{},toolSlots:{},connectorSlots:{}},
      execution:{limits:{maxWallMs:5000,maxTotalIterations:1,maxToolCalls:0},root:{type:'sequence',id:'main',steps:[
        {type:'code',id:'amount',inputBindings:{},source:'return 10',usesTools:[],outputSchema:number},
        {type:'code',id:'total',inputBindings:{value:{$ref:'$.steps.amount.outputs'}},source:'return inputs.value * 2',usesTools:[],outputSchema:number}]}},
      fixtures:{samples:[]}},false)
    const ref={$ref:'$.inputs.custom'}
    const edited=await proposeStructureEdit(doc,{flowId:doc.id,nodeId:'amount',action:'add_condition',
      optionalInputs:{custom:number},when:{op:'exists',args:[ref]},override:{inputBindings:{value:ref},source:'return inputs.value'}},'Allow a custom amount')
    await engine.saveFlow(edited,{state:'active',digest:edited.executionDigest,modelBindings:{},toolBindings:{}})
    expect((await engine.startRun(edited.id,{})).output).toBe(20)
    expect((await engine.startRun(edited.id,{custom:0})).output).toBe(0)
    const revised=await proposeStructureEdit(edited,{flowId:edited.id,nodeId:'amount',action:'update_condition',
      when:{op:'gt',args:[ref,0]}},'Only use positive custom amounts')
    await engine.saveFlow(revised,{state:'active',digest:revised.executionDigest,modelBindings:{},toolBindings:{}})
    expect((await engine.startRun(revised.id,{custom:0})).output).toBe(20)
    expect((await engine.startRun(revised.id,{custom:3})).output).toBe(6)
  }finally{store.close();rmSync(dir,{recursive:true,force:true})}
})
it('does not expose interactive native search to workflow subagents on either backend',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'flow-model-scope-'))
  const host=new Runtime(configSchema.parse({stateDir:dir,sources:[{id:'local',kind:'local',cwd:dir,allowedActors:['owner']}],
    backends:{native:{kind:'codex'},subscription:{kind:'openai-responses',baseUrl:'https://api.openai.com/v1',model:'test',
      subscription:{provider:'chatgpt',account:'test',owner:{source:'local',actor:'owner'},backgroundAuthorized:false}}}}))
  try{
    const native=await runtimeFlowPortability(host,{backendId:'native'}).catalog()
    expect(native.models.map(m=>m.id)).toEqual(['native'])
    expect(native.models[0]?.capabilities).not.toContain('cached-web-search')
    const subscription=await runtimeFlowPortability(host,{backendId:'subscription'}).catalog()
    expect(subscription.models.flatMap(m=>m.capabilities)).not.toContain('cached-web-search')
    expect(subscription.tools).toEqual([])
  }finally{await host.close();rmSync(dir,{recursive:true,force:true})}
})
it('rebinds a simulated write to the receiving workspace and rejects a configured but unadvertised tool',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'flow-sharing-'))
  const hosts=['sender','receiver'].map(connection=>new Runtime(configSchema.parse({
    stateDir:join(dir,connection),sources:[{id:'local',kind:'local',cwd:dir,allowedActors:['owner']}],
    toolConnections:{[connection]:{transport:{kind:'stdio',command:process.execPath,args:[
      fileURLToPath(new URL('./fixtures/mcp-tool-server.mjs',import.meta.url)),join(dir,connection+'.log')]},allowedTools:['write','imaginary_tool']}},
  })))
  try{
    const [a,b]=hosts as [Runtime,Runtime]
    const first=runtimeFlowPortability(a),second=runtimeFlowPortability(b)
    const doc=sealFlowDocument({apiVersion:1,format:'roppo-workflow',id:'notify',name:'Notify',description:'',version:'1.0.0',
      inputs:{type:'object',properties:{recipient:{type:'string'}},required:['recipient']},outputs:{type:'null'},
      execution:{root:{type:'sequence',id:'main',steps:[{type:'tool',id:'send',toolSlot:'outbox',toolName:'write',
        inputBindings:{text:{$ref:'$.inputs.recipient'}},outputSchema:{type:'object'}}]},limits:{maxWallMs:5000,maxToolCalls:1,maxTotalIterations:1}},
      requirements:{modelSlots:{},connectorSlots:{},toolSlots:{outbox:{kind:'mcp',tools:['write'],mode:'write'}}},
      fixtures:{samples:[{id:'one',name:'Test',inputs:{recipient:'test'},expectedOutputs:null,expectedAssertionsPass:true,mockWriteReceipts:{}}]},
    },false)
    const ghost=structuredClone(doc)
    ghost.requirements.toolSlots.outbox!.tools=['imaginary_tool']
    expect((await second.previewImport(JSON.stringify(sealFlowDocument(ghost,false)))).suggestions.tools.outbox).toEqual([])
    const build=await a.flows.testBuild(doc,{recipient:'test'},{state:'active',digest:doc.executionDigest,modelBindings:{},toolBindings:{outbox:{connection:'sender'}}},{write:{accepted:true}})
    expect(build.state).toBe('passed')
    await a.flows.saveFlow(build.doc)
    await second.importFlow(first.exportFlow(doc.id),'import')
    expect((await second.dryRunWithFixtures(doc.id)).state).toBe('passed')
    expect(existsSync(join(dir,'sender.log'))||existsSync(join(dir,'receiver.log'))).toBe(false)
    await second.bindFlow(doc.id,{modelBindings:{},connectorBindings:{},toolBindings:{outbox:{connection:'receiver'}}},'bind')
    const run=await b.flows.startRun(doc.id,{recipient:'chosen'})
    expect(run.state).toBe('waiting_approval')
    expect((await b.flows.approveStep(run.approvalId!,true)).state).toBe('passed')
    expect(JSON.parse(readFileSync(join(dir,'receiver.log'),'utf8')).arguments).toEqual({text:'chosen'})
    expect(existsSync(join(dir,'sender.log'))).toBe(false)
    for(const action of ['insert_approval','add_condition'] as const){
      const edited=await proposeStructureEdit(doc,{action,flowId:doc.id,nodeId:'send',when:{op:'eq',args:[{$ref:'$.inputs.recipient'},'chosen']}},'Review recipient')
      expect(edited.id).not.toBe(doc.id)
      expect(JSON.stringify(edited.execution.root)).toContain(JSON.stringify((doc.execution.root as Extract<typeof doc.execution.root,{type:'sequence'}>).steps[0]))
      await b.flows.saveFlow(edited)
      await second.bindFlow(edited.id,{modelBindings:{},connectorBindings:{},toolBindings:{outbox:{connection:'receiver'}}},action)
      const calls=()=>readFileSync(join(dir,'receiver.log'),'utf8').trim().split('\n')
      const before=calls().length
      if(action==='add_condition'){
        expect((await b.flows.startRun(edited.id,{recipient:'other'})).state).toBe('passed')
        expect(calls()).toHaveLength(before)
      }
      let next=await b.flows.startRun(edited.id,{recipient:'chosen'})
      if(action==='insert_approval'){
        expect(next.state).toBe('waiting_approval')
        next=await b.flows.approveStep(next.approvalId!,true)
      }
      expect(next.state).toBe('waiting_approval')
      expect((await b.flows.approveStep(next.approvalId!,true)).state).toBe('passed')
      expect(calls()).toHaveLength(before+1)
      expect(JSON.parse(calls().at(-1)!).arguments).toEqual({text:'chosen'})
    }
  }finally{await Promise.all(hosts.map(h=>h.close()));rmSync(dir,{recursive:true,force:true})}
})
it('imports into a separate workspace unbound, runs fixtures and binds explicitly',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'flow-portable-'))
  const stores=['a','b'].map(n=>new Store(join(dir,n,'state.sqlite')))
  try{
    const [a,b]=stores.map(store=>new FlowPortability({store,flows:new FlowEngine({store})},async()=>({models:[],tools:[],connectors:[]})))
    const doc=sealFlowDocument({apiVersion:1,format:'roppo-workflow',id:'count',version:'1.0.0',name:'Count',description:'',
      inputs:{type:'object',required:['n'],properties:{n:{type:'number'}}},outputs:{type:'number'},requirements:{modelSlots:{},toolSlots:{},connectorSlots:{}},
      execution:{limits:{maxWallMs:1000,maxTotalIterations:1,maxToolCalls:0},root:{type:'code',id:'x',inputBindings:{n:{$ref:'$.inputs.n'}},
        source:'return inputs.n + 1',usesTools:[],outputSchema:{type:'number'}}},fixtures:{samples:[
        {id:'one',name:'One',inputs:{n:1},expectedOutputs:2,expectedAssertionsPass:true,mockWriteReceipts:{}}]}},true)
    await a!.importFlow(JSON.stringify(doc),'source')
    expect((await b!.importFlow(a!.exportFlow(doc.id),'import')).bindingState).toBe('unbound')
    await expect(b!.host.flows.startRun(doc.id,{n:10})).rejects.toThrow(/binding_required/)
    expect((await b!.dryRunWithFixtures(doc.id)).output).toBe(2)
    await b!.bindFlow(doc.id,{modelBindings:{},toolBindings:{},connectorBindings:{}},'bind')
    expect((await b!.host.flows.startRun(doc.id,{n:10})).output).toBe(11)
    expect(JSON.parse(b!.exportFlow(doc.id))).toEqual(doc)
  }finally{stores.forEach(s=>s.close());rmSync(dir,{recursive:true,force:true})}
})
