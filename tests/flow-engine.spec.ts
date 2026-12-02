import {it,expect,afterEach} from 'vitest'
import {FlowEngine} from '../src/flow-engine.ts'
import {Store} from '../src/store.ts'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import type {ToolConnections} from '../src/tool-connections.ts'
import {sealFlowDocument,type FlowBlock} from '../src/flow-contract.ts'
const stores:Store[]=[]
const dirs:string[]=[]
afterEach(()=>{stores.splice(0).forEach(s=>s.close());dirs.splice(0).forEach(p=>rmSync(p,{recursive:true,force:true}))})
function setup(steps:FlowBlock[]){
  const dir=mkdtempSync(join(tmpdir(),'flow-run-'));dirs.push(dir)
  const file=join(dir,'state.sqlite'),store=new Store(file);stores.push(store)
  const engine=new FlowEngine({store})
  const document=sealFlowDocument({format:'roppo-workflow',apiVersion:1,id:'example',version:'1.0.0',name:'Example',description:'',
    inputs:{type:'object',properties:{items:{type:'array'}},required:['items']},outputs:{type:'number'},
    requirements:{modelSlots:{},toolSlots:{},connectorSlots:{}},fixtures:{samples:[]},
    execution:{root:{type:'sequence',id:'root',steps},limits:{maxWallMs:5000,maxToolCalls:0,maxTotalIterations:2}}},false)
  return {store,engine,document,file}
}
const code=(id:string,source:string):FlowBlock=>({id,type:'code',source,inputBindings:{},usesTools:[],outputSchema:{type:'number'}})
it('preserves the Direct Chat database version when saving a flow',async()=>{
  const {store,engine,document}=setup([code('total','return 3')])
  store.requireDirectChatSchema()
  await engine.saveFlow(document)
  expect(store.db.prepare('pragma user_version').get()?.user_version).toBe(26)
})
it('persists approval and resumes an immutable run once',async()=>{
  const {engine,file,document}=setup([{type:'approval',id:'consent',summaryTemplate:'Proceed?',riskLevel:'normal'},code('total','return 3')])
  await engine.saveFlow(document)
  const waiting=await engine.startRun(document.id,{items:[]},{mode:'fixture'})
  expect(waiting.state).toBe('waiting_approval')
  stores.pop()!.close()
  const store=new Store(file);stores.push(store)
  const restarted=new FlowEngine({store})
  const done=await restarted.approveStep(waiting.approvalId!,true)
  expect(done).toMatchObject({state:'passed',output:3})
  expect(await restarted.approveStep(waiting.approvalId!,true)).toEqual(done)
  expect(store.db.prepare('pragma user_version').get()?.user_version).toBe(25)
})
it('fails closed on iteration overflow and on invalid outputs',async()=>{
  const {engine,document}=setup([{type:'forEach',id:'loop',maxIterations:1,collectionRef:'$.inputs.items',body:code('each','return 1')}])
  await engine.saveFlow(document)
  expect(await engine.startRun(document.id,{items:[1,2]},{mode:'fixture'})).toMatchObject({state:'failed'})
  const changed=sealFlowDocument({...document,execution:{...document.execution,root:code('bad','return "x"')}},false)
  await engine.saveFlow(changed)
  expect(await engine.startRun(document.id,{items:[]},{mode:'fixture'})).toMatchObject({state:'failed'})
})
it('holds a write with a lost response across reopening the database',async()=>{
  const {store,document,file}=setup([])
  const doc=sealFlowDocument({...document,outputs:{},requirements:{...document.requirements,
    toolSlots:{notify:{kind:'connector',mode:'write',tools:['send'],highRisk:true}}},
    execution:{limits:{...document.execution.limits,maxToolCalls:1},root:{type:'tool',id:'send',toolSlot:'notify',
      toolName:'send',inputBindings:{},outputSchema:{}}}},false)
  let writes=0
  const tools={permission:async()=>({readOnly:false}),call:async()=>{writes++;throw Error('Connection lost')}}
  const engine=new FlowEngine({store,toolConnections:tools as unknown as ToolConnections})
  await engine.saveFlow(doc)
  store.put('flow-binding',doc.id,{state:'active',digest:doc.executionDigest,toolBindings:{notify:{connection:'test'}},modelBindings:{}})
  const run=await engine.startRun(doc.id,{items:[]},{owner:{ticketId:'t',assignmentId:'a',cwd:process.cwd(),sandbox:'read-only',depth:0}})
  expect(writes).toBe(0)
  expect((await engine.approveStep(run.approvalId!,true)).state).toBe('uncertain')
  stores.pop()!.close()
  const next=new Store(file);stores.push(next)
  expect((await new FlowEngine({store:next}).resumeRun(run.runId)).state).toBe('uncertain')
  expect(writes).toBe(1)
})
