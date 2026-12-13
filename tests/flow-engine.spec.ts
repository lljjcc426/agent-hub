import {it,expect,afterEach} from 'vitest'
import {assignmentSource} from '../web/chat/workflows/list-operation.ts'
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

it('round-trips a fork and join and runs each shared successor once',async()=>{
  const {astToCanvasGraph,reduceCanvasGraphToAst}=await import('../src/flow-graph-shared.ts')
  const joinStep={...code('sum','return inputs.a+inputs.b'),inputBindings:{a:{$ref:'$.steps.a.outputs'},b:{$ref:'$.steps.b.outputs'}}}
  const {engine,document}=setup([code('a','return 2'),code('b','return 3'),joinStep])
  if(document.execution.root.type!=='sequence')throw Error('Expected sequence')
  document.execution.root.links=[{source:'root',target:'a'},{source:'root',target:'b'},{source:'a',target:'sum'},{source:'b',target:'sum'},{source:'sum',target:'root:exit'}]
  const graph=astToCanvasGraph(document.execution.root)
  document.execution.root=reduceCanvasGraphToAst(graph.nodes,graph.edges).root!
  await engine.saveFlow(document)
  const run=await engine.startRun(document.id,{items:[]},{mode:'fixture'})
  expect(run).toMatchObject({state:'passed',output:5})
  expect(engine.stepDebug(run.runId).map(step=>step.nodeId).sort()).toEqual(['a','b','sum'])
})

it('only executes the matched outlet of a routed condition',async()=>{
  const {engine,document}=setup([{id:'route',type:'branch',routed:true,cases:[{when:{op:'exists',args:[{$ref:'$.inputs.items'}]},block:{id:'empty',type:'sequence',steps:[]}}]},code('yes','return 7'),code('no','throw Error("unexpected branch")')])
  if(document.execution.root.type!=='sequence')throw Error('Expected sequence')
  document.execution.root.links=[{source:'root',target:'route'},{source:'route',port:'0',target:'yes'},{source:'route',port:'1',target:'no'},{source:'yes',target:'root:exit'},{source:'no',target:'root:exit'}]
  await engine.saveFlow(document)
  expect(await engine.startRun(document.id,{items:[]},{mode:'fixture'})).toMatchObject({state:'passed',output:7})
})

it('renders named template inputs with filters and control flow',async()=>{
  const {newBlock,createBlankWorkflow}=await import('../web/chat/workflows/editor.ts')
  const template=newBlock('template',createBlankWorkflow())
  if(template.type!=='code')throw Error('Missing template')
  template.source='{% for word in words %}{{ word | upper }}{% endfor %}'
  template.inputBindings={words:{$ref:'$.inputs.items'}}
  const {engine,document}=setup([template])
  document.outputs=template.outputSchema
  await engine.saveFlow(document)
  expect(await engine.startRun(document.id,{items:['a','b']},{mode:'fixture'})).toMatchObject({state:'passed',output:{output:'AB'}})
})

it('preserves iteration order, isolates per-item references and removes failed items',async()=>{
  const {engine,document}=setup([{id:'each',type:'forEach',collectionRef:'$.inputs.items',parallelism:2,
    iterationError:'remove',flatten:true,maxIterations:3,resultRef:'$.steps.double.outputs',body:{
      ...code('double','if(inputs.value<0)throw Error("negative");return [inputs.value*2]'),
      inputBindings:{value:{$ref:'$.loop.item'}},outputSchema:{type:'array'},
    } as FlowBlock}])
  document.outputs={type:'array'}
  document.execution.limits.maxTotalIterations=3
  await engine.saveFlow(document)
  expect(await engine.startRun(document.id,{items:[5,-1,3]},{mode:'fixture'})).toMatchObject({state:'passed',output:[10,6]})
})

it('runs a Python main function with named workflow inputs',async()=>{
  const {engine,document}=setup([])
  const python:FlowBlock={id:'concat',type:'code',language:'python3',usesTools:[],source:'def main(arg1, arg2):\n    return {"result": arg1 + arg2}',inputBindings:{arg1:'Roppo',arg2:'Dify'},outputSchema:{type:'object'}}
  await engine.saveFlow(sealFlowDocument({...document,outputs:{},execution:{...document.execution,root:python}},false))
  expect(await engine.startRun(document.id,{items:[]},{mode:'fixture'})).toMatchObject({state:'passed',output:{result:'RoppoDify'}})
})
it('retains disconnected canvas nodes and only executes successors of start',async()=>{
  const {engine,document}=setup([])
  const root:FlowBlock={type:'sequence',id:'root',steps:[code('live','return 3'),code('unlinked','throw Error("unreachable")')],
    links:[{source:'root',target:'live'},{source:'live',target:'root:exit'}]}
  await engine.saveFlow(sealFlowDocument({...document,execution:{...document.execution,root}},false))
  const run=await engine.startRun(document.id,{items:[]},{mode:'fixture'})
  expect(run).toMatchObject({state:'passed',output:3})
  expect(engine.stepDebug(run.runId).some(step=>step.nodeId==='unlinked')).toBe(false)
})
it('writes loop variables before evaluating the stop condition',async()=>{
  const {engine,document}=setup([])
  const loop:FlowBlock={type:'forEach',id:'repeat',collectionRef:'$.inputs',variables:{count:{type:'number',initial:0},log:{type:'array',initial:[]}},
    until:{op:'gte',args:[{$ref:'$.loop.variables.count'},2]},maxIterations:4,body:{type:'code',variant:'assign',id:'increment',
      source:assignmentSource,usesTools:[],inputBindings:{assignments:[{target:'count',previous:{$ref:'$.loop.variables.count'},operation:'add',value:1},{target:'log',previous:{$ref:'$.loop.variables.log'},operation:'append',value:'tick'}]},outputSchema:{type:'object'}}}
  await engine.saveFlow(sealFlowDocument({...document,outputs:{},execution:{limits:{...document.execution.limits,maxTotalIterations:4},root:loop}},false))
  const run=await engine.startRun(document.id,{items:[]},{mode:'fixture'})
  expect(run).toMatchObject({state:'passed',output:{count:2,log:['tick','tick']}})
  expect(engine.stepDebug(run.runId).filter(row=>row.nodeId==='increment')).toHaveLength(2)
})
it('resumes a human form with the selected action and rendered content',async()=>{
  const {engine,document}=setup([])
  const form:FlowBlock={id:'review',type:'approval',summaryTemplate:'Review',riskLevel:'normal',form:{content:'Review {{$.inputs.items}}',webapp:true,actions:[{id:'accept',label:'接受'},{id:'revise',label:'修改'}]}}
  await engine.saveFlow(sealFlowDocument({...document,outputs:{},execution:{...document.execution,root:form}},false))
  const pending=await engine.startRun(document.id,{items:[1]},{mode:'fixture'})
  expect(pending).toMatchObject({state:'waiting_approval',pendingForm:{content:'Review [1]'}})
  const result=await engine.approveStep(pending.approvalId!,true,'revise')
  expect(result).toMatchObject({state:'passed',output:{__action_id:'revise',__action_value:'修改',__rendered_content:'Review [1]'}})
})

it('runs one rework and a second real review before allowing downstream work',async()=>{
  const {engine,document}=setup([])
  const review=(id:string):FlowBlock=>({id,type:'approval',summaryTemplate:'Review',riskLevel:'normal',
    form:{content:'Review the proposal',webapp:true,actions:[{id:'accept',label:'通过'},{id:'revise',label:'驳回'}]}})
  const chose=(id:string,action:string)=>({op:'eq' as const,args:[{$ref:'$.steps.'+id+'.outputs.__action_id'},action]})
  const root:FlowBlock={type:'sequence',id:'root',steps:[review('first_review'),{
    id:'review_route',type:'branch',cases:[{when:chose('first_review','revise'),block:{
      type:'sequence',id:'one_rework',steps:[code('rewrite','return 1'),review('second_review'),{
        id:'second_review_route',type:'branch',
        cases:[{when:chose('second_review','accept'),block:code('after_rework','return 2')}],
        default:code('manual_followup','return 0'),
      }],
    }}],default:code('first_pass','return 2'),
  }]}
  await engine.saveFlow(sealFlowDocument({...document,execution:{...document.execution,root}},false))
  for(const [actions,output] of [
    [['accept'],2],[['revise','accept'],2],[['revise','revise'],0],
  ] as const){
    let run=await engine.startRun(document.id,{items:[]},{mode:'fixture'})
    for(const action of actions){
      expect(run.state).toBe('waiting_approval')
      run=await engine.approveStep(run.approvalId!,true,action)
    }
    expect(run).toMatchObject({state:'passed',output})
    const steps=engine.stepDebug(run.runId)
    expect(steps.filter(step=>step.nodeId==='rewrite')).toHaveLength(actions.length-1)
    expect(steps.some(step=>['after_rework','first_pass'].includes(step.nodeId))).toBe(output===2)
  }
})

it('checks fixed-message arguments during a build test without sending the message or requiring user input',async()=>{
  const node:FlowBlock={id:'notify',type:'tool',toolSlot:'messages',toolName:'send',inputBindings:{text:'Ready'},outputSchema:{type:'object'}}
  const {document,store}=setup([node])
  const doc=sealFlowDocument({...document,inputs:{type:'object',properties:{}},outputs:{type:'null'},
    execution:{...document.execution,limits:{...document.execution.limits,maxToolCalls:1}},
    requirements:{...document.requirements,toolSlots:{messages:{kind:'mcp',tools:['send'],mode:'write'}}}},false)
  let sent=0
  const tools={flowTool:async()=>({readOnly:false,inputSchema:{type:'object',required:['text'],properties:{text:{type:'string'}}},
    call:async()=>{sent++;return {}}})}
  const engine=new FlowEngine({store,toolConnections:tools as any})
  const result=await engine.testBuild(doc,{},{state:'active',digest:doc.executionDigest,modelBindings:{},toolBindings:{messages:{connection:'messages'}}},{send:{accepted:true}})
  expect(result).toMatchObject({state:'passed',output:null,toolCalls:1})
  expect(sent).toBe(0)
})
