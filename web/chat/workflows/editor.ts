import type {FlowDocument,FlowBlock} from '../../../src/flow-contract.ts'
import {reduceCanvasGraphToAst,validateGraphSemantics,type CanvasNode,type CanvasEdge} from '../../../src/flow-graph-shared.ts'
export function newBlock(type:FlowBlock['type'],doc:FlowDocument):FlowBlock{
  const id='step_'+crypto.randomUUID().slice(0,8),leaf={id,inputBindings:{},outputSchema:{}}
  const empty=(suffix:string):FlowBlock=>({id:id+'_'+suffix,type:'sequence',steps:[]})
  switch(type){
    case 'code':return {...leaf,type,source:'return inputs',usesTools:[]}
    case 'llm':return {...leaf,type,modelSlot:Object.keys(doc.requirements.modelSlots)[0]??'model',instructions:'Return the requested JSON.',promptTemplate:'Use the supplied input.',repair:{maxAttempts:1}}
    case 'tool':{const slot=Object.keys(doc.requirements.toolSlots)[0]??'tool';return {...leaf,type,toolSlot:slot,toolName:doc.requirements.toolSlots[slot]?.tools[0]??'tool'}}
    case 'branch':return {type,id,cases:[{when:{op:'exists',args:[{$ref:'$.inputs'}]},block:empty('case')}],default:empty('default')}
    case 'forEach':return {type,id,collectionRef:'$.inputs.items',maxIterations:1,body:empty('body')}
    case 'tryCatch':return {type,id,try:empty('try'),catch:empty('catch')}
    case 'parallel':return {type,id,branches:[[],[]],maxConcurrency:2}
    case 'sequence':return {type,id,steps:[]}
    case 'approval':return {type,id,riskLevel:'normal',summaryTemplate:'Approve this step?'}
  }
}

export function editedFlow(original:FlowDocument,nodes:CanvasNode[],edges:CanvasEdge[]){
  const graph=reduceCanvasGraphToAst(nodes,edges)
  if(!graph.root)return {diagnostics:graph.diagnostics}
  const changed=JSON.stringify(graph.root)!==JSON.stringify(original.execution.root)
  const document:FlowDocument={...original,status:changed?'draft':original.status,execution:{...original.execution,root:graph.root},
    meta:{...original.meta,layout:{...original.meta?.layout,nodes:Object.fromEntries(nodes.filter(n=>n.data.block).map(n=>[n.id,n.position]))}}}
  const {diagnostics}=validateGraphSemantics(document)
  return {document:diagnostics.length?undefined:document,diagnostics}
}
