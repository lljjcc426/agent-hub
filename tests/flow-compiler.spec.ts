import {expect,it} from 'vitest'
import {astToCanvasGraph, reduceCanvasGraphToAst} from '../src/flow-graph-shared.ts'
import {compileFlowDocument} from '../src/flow-compiler.ts'
import {sealFlowDocument, type FlowBlock} from '../src/flow-contract.ts'

function node(id: string, source = 'return inputs') {
  return {type:'code' as const,id,source,inputBindings:{},outputSchema:{type:'string'},usesTools:[]}
}
const branch: FlowBlock = {type:'branch',id:'choose',cases:[
  {when:{op:'exists',args:[{$ref:'$.inputs.flag'}]},block:node('left')},
],default:node('right')}
function doc(steps: FlowBlock[]) {
  return sealFlowDocument({apiVersion:1,format:'roppo-workflow',id:'example',version:'1.0.0',name:'Example',description:'',
    inputs:{type:'object',properties:{flag:{type:'boolean'}}},outputs:{type:'object'},
    requirements:{modelSlots:{},toolSlots:{},connectorSlots:{}},fixtures:{samples:[]},
    execution:{limits:{maxWallMs:1000,maxTotalIterations:5,maxToolCalls:0},root:{type:'sequence',id:'root',steps}}},false)
}
it('round trips a branch and points at the offending cross-branch edge',()=>{
  const root = doc([branch,node('end')]).execution.root
  const {nodes,edges} = astToCanvasGraph(root)
  expect(reduceCanvasGraphToAst(nodes,edges).root).toEqual(root)
  const invalid = reduceCanvasGraphToAst(nodes,[...edges,{id:'bad',source:'left',target:'right'}])
  expect(invalid.diagnostics).toContainEqual(expect.objectContaining({edgeId:'bad'}))
})
it('rejects reading a conditional output after the join',async()=>{
  const result = await compileFlowDocument(doc([branch,{...node('end'),inputBindings:{x:{$ref:'$.steps.left.outputs'}}}]))
  expect(result.diagnostics).toContainEqual(expect.objectContaining({nodeId:'end',code:'unassigned_reference'}))
})
it('checks the type at both ends of a binding',async()=>{
  const result = await compileFlowDocument(doc([node('first'),{...node('end'),
    inputBindings:{x:{$ref:'$.steps.first.outputs'}},inputSchema:{type:'object',properties:{x:{type:'integer'}}}}]))
  expect(result.diagnostics).toContainEqual(expect.objectContaining({code:'incompatible_type'}))
})
it('locates a branch shadowed by an earlier identical predicate',async()=>{
  if(branch.type!=='branch')throw Error('fixture')
  const result=await compileFlowDocument(doc([{...branch,cases:[...branch.cases,{...branch.cases[0]!,block:node('duplicate')}]}]))
  expect(result.diagnostics).toContainEqual(expect.objectContaining({code:'unreachable',field:'cases.1'}))
})
it('rejects undeclared capabilities and locates script syntax errors',async()=>{
  const result = await compileFlowDocument(doc([{...node('bad','return ('),usesTools:['undeclared']}]))
  expect(result.diagnostics).toContainEqual(expect.objectContaining({code:'unknown_tool_slot'}))
  expect(result.diagnostics).toContainEqual(expect.objectContaining({code:'invalid_script',line:expect.any(Number)}))
})
