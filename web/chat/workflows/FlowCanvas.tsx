import {useMemo} from 'react'
import {ReactFlow,Background,Controls,Handle,Position,applyNodeChanges,applyEdgeChanges,type Node,type Edge,type NodeProps} from '@xyflow/react'
import dagre from '@dagrejs/dagre'
import '@xyflow/react/dist/style.css'
import type {FlowDocument} from '../../../src/flow-contract.ts'
import {astToCanvasGraph,childLists,type CanvasNode,type CanvasEdge,type FlowCompileDiagnostic} from '../../../src/flow-graph-shared.ts'
type VisualNode=Node<CanvasNode['data'] & {state?:string;invalid:boolean;label:string},'step'>
function Step({data}:NodeProps<VisualNode>){
  const n=data.block,ports=n?childLists(n).map((_,i)=>String(i)):[]
  if(!ports.length)ports.push('next')
  return <div className={'flow-step'+(data.invalid?' invalid':'')} data-state={data.state}>
    <Handle type="target" position={Position.Left}/><strong>{data.label}</strong><small>{n?.type??'↳'} {data.state}</small>
    {ports.map((port,i)=><Handle key={port} id={port} type="source" position={Position.Right} style={{top:((i+1)/(ports.length+1)*100)+'%'}}/>)}
  </div>
}
const nodeTypes={step:Step}
export function initialGraph(doc:FlowDocument){
  const graph=astToCanvasGraph(doc.execution.root,doc.meta?.layout)
  const g=new dagre.graphlib.Graph().setGraph({rankdir:'LR'}).setDefaultEdgeLabel(()=>({}))
  graph.nodes.forEach(n=>g.setNode(n.id,{width:150,height:58}))
  graph.edges.forEach(e=>g.setEdge(e.source,e.target));dagre.layout(g)
  for(const n of graph.nodes)if(!doc.meta?.layout?.nodes[n.id]){const p=g.node(n.id);n.position={x:p.x-75,y:p.y-29}}
  return graph
}
export function FlowCanvas({nodes,edges,change,select,diagnostics,states}:{nodes:CanvasNode[];edges:CanvasEdge[];
  change:(nodes:CanvasNode[],edges:CanvasEdge[])=>void;select:(id:string)=>void;diagnostics:FlowCompileDiagnostic[];states:Record<string,string>}){
  const visual=useMemo(()=>nodes.map(n=>({...n,type:'step' as const,data:{...n.data,label:n.data.block?.id??'↳ '+n.data.owner,
    invalid:diagnostics.some(d=>d.nodeId===n.id),state:states[n.id]}})),[nodes,diagnostics,states])
  const links:Edge[]=edges.map(e=>({...e,style:diagnostics.some(d=>d.edgeId===e.id)?{stroke:'#af2222',strokeDasharray:'5 3'}:undefined}))
  return <ReactFlow<VisualNode,Edge> nodes={visual} edges={links} nodeTypes={nodeTypes} fitView onNodeClick={(_,n)=>select(n.id)}
    onNodesChange={c=>change(applyNodeChanges(c,visual),edges)}
    onEdgesChange={c=>change(nodes,applyEdgeChanges(c,links).map(e=>({id:e.id,source:e.source,target:e.target,sourceHandle:e.sourceHandle??undefined})))}
    onConnect={c=>change(nodes,[...edges,{id:crypto.randomUUID(),source:c.source,target:c.target,sourceHandle:c.sourceHandle??undefined}])}>
    <Background/><Controls/></ReactFlow>
}
