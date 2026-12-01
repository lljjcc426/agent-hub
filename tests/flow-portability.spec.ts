import {it,expect} from 'vitest'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Store} from '../src/store.ts'
import {FlowEngine} from '../src/flow-engine.ts'
import {FlowPortability} from '../src/flow-portability.ts'
import {sealFlowDocument} from '../src/flow-contract.ts'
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
