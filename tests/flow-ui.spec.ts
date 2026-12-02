import {expect,it} from 'vitest'
import {editedFlow} from '../web/chat/workflows/editor.ts'
import {parseNodeEdit} from '../src/flow-contract.ts'
import {astToCanvasGraph} from '../src/flow-graph-shared.ts'
import {sealFlowDocument} from '../src/flow-contract.ts'
it('keeps layout changes verified, downgrades source edits and locates invalid edges',()=>{
  const doc=sealFlowDocument({format:'roppo-workflow',apiVersion:1,id:'example',version:'1.0.0',name:'Example',description:'',
    inputs:{type:'object'},outputs:{type:'integer'},requirements:{modelSlots:{},toolSlots:{},connectorSlots:{}},fixtures:{samples:[]},
    execution:{limits:{maxWallMs:1000,maxTotalIterations:1,maxToolCalls:0},root:{type:'code',id:'leaf',source:'return 1',outputSchema:{type:'integer'},usesTools:[],inputBindings:{}}}},true)
  const {nodes,edges}=astToCanvasGraph(doc.execution.root)
  nodes[0]!.position={x:40,y:10}
  expect(editedFlow(doc,nodes,edges).document?.status).toBe('verified')
  const block=nodes[0]!.data.block!
  if(block.type!=='code')throw Error('fixture')
  nodes[0]!.data.block={...block,source:'return 2'}
  expect(editedFlow(doc,nodes,edges).document?.status).toBe('draft')
  expect(editedFlow(doc,nodes,[{id:'cycle',source:'leaf',target:'leaf'}]).diagnostics[0]?.edgeId).toBe('cycle')
})
it('rejects malformed editor changes before replacing a canvas node',()=>{
  const block={id:'calc',type:'code',source:'return 1',usesTools:[],inputBindings:{},outputSchema:{}} as const
  expect(()=>parseNodeEdit('calc','code',{...block,usesTools:null})).toThrow()
  expect(()=>parseNodeEdit('calc','code',{...block,id:'other'})).toThrow()
  expect(parseNodeEdit('calc','code',block)).toEqual(block)
})
