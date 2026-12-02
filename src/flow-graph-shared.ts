import type {FlowBlock, FlowDocument} from './flow-contract.ts'

export interface FlowCompileDiagnostic {code:string; message:string; nodeId?:string; edgeId?:string; field?:string; line?:number}
export interface CanvasNode {id:string; position:{x:number;y:number}; data:{block?:FlowBlock;owner?:string}}
export interface CanvasEdge {id:string;source:string;target:string;sourceHandle?:string}

// Each control region has one exit. Labeled edges start its child lists.
export function childLists(block:FlowBlock): FlowBlock[][] {
  switch(block.type) {
    case 'sequence': return [block.steps]
    case 'parallel': return block.branches
    case 'branch': return [...block.cases.map(c=>[c.block]),...(block.default?[[block.default]]:[])]
    case 'forEach': return [[block.body]]
    case 'tryCatch': return [[block.try],[block.catch],...(block.finally?[[block.finally]]:[])]
    default: return []
  }
}
export function astToCanvasGraph(root:FlowBlock, layout?:NonNullable<FlowDocument['meta']>['layout']) {
  const nodes:CanvasNode[]=[], edges:CanvasEdge[]=[]
  function edge(source:string,target:string,sourceHandle='next'){
    edges.push({id:[source,sourceHandle,target].join(':'),source,target,sourceHandle})
  }
  function visit(block:FlowBlock):string{
    nodes.push({id:block.id,position:layout?.nodes[block.id]??{x:0,y:0},data:{block}})
    const lists=childLists(block)
    if(!lists.length)return block.id
    const exit=block.id+':exit'
    nodes.push({id:exit,position:layout?.nodes[exit]??{x:0,y:0},data:{owner:block.id}})
    lists.forEach((list,i)=>{
      let source=block.id, handle=String(i)
      for(const child of list){
        edge(source,child.id,handle)
        source=visit(child)
        handle='next'
      }
      edge(source,exit,handle)
    })
    return exit
  }
  visit(root)
  return {nodes,edges}
}

export function reduceCanvasGraphToAst(nodes:CanvasNode[],edges:CanvasEdge[]):{root?:FlowBlock;diagnostics:FlowCompileDiagnostic[]} {
  const byId=new Map(nodes.map(n=>[n.id,n])), targets=new Set(edges.map(e=>e.target))
  const roots=nodes.filter(n=>!targets.has(n.id))
  const diagnostics:FlowCompileDiagnostic[]=[]
  if(roots.length!==1 || !roots[0]?.data.block) return {diagnostics:[{code:'invalid_entry',message:'Expected one entry node',edgeId:edges[0]?.id}]}
  const visited=new Set<string>()
  const outgoing=new Map<string,Map<string,CanvasEdge>>()
  for(const e of edges) {
    const ports=outgoing.get(e.source)??new Map<string,CanvasEdge>()
    const port=e.sourceHandle??'next'
    if(ports.has(port)||!byId.has(e.target)||!byId.has(e.source))diagnostics.push({code:'invalid_edge',edgeId:e.id,message:'Invalid connection at '+e.source})
    ports.set(port,e)
    outgoing.set(e.source,ports)
  }
  if(diagnostics.length)return {diagnostics}
  const used=new Set<CanvasEdge>()
  function next(source:string,port:string){
    const e=outgoing.get(source)?.get(port)
    if(e)used.add(e)
    return e
  }
  function read(id:string,via?:CanvasEdge):{block:FlowBlock;exit:string}{
    const block=byId.get(id)?.data.block
    if(!block || visited.has(id)){
      diagnostics.push({code:'cross_region',edgeId:via?.id,nodeId:id,message:'Cycle or cross-region edge'})
      throw Error('invalid region')
    }
    visited.add(id)
    const lists=childLists(block)
    if(!lists.length)return {block,exit:id}
    const exit=id+':exit'
    if(byId.get(exit)?.data.owner!==id)throw Error('Missing exit for '+id)
    visited.add(exit)
    const children=lists.map((_,i)=>{
      const result:FlowBlock[]=[]
      let e=next(id,String(i))
      while(e && e.target!==exit){
        const child=read(e.target,e)
        result.push(child.block)
        e=next(child.exit,'next')
      }
      if(!e)throw Error('Missing connection to '+exit)
      return result
    })
    if(block.type==='sequence')return {block:{...block,steps:children[0]!},exit}
    if(block.type==='parallel')return {block:{...block,branches:children},exit}
    const single=children.map(list=>{
      if(list.length!==1)throw Error('Use a sequence for multiple steps in '+id)
      return list[0]!
    })
    if(block.type==='branch')return {block:{...block,cases:block.cases.map((c,i)=>({...c,block:single[i]!})),...(block.default && {default:single.at(-1)!})},exit}
    if(block.type==='forEach')return {block:{...block,body:single[0]!},exit}
    if(block.type==='tryCatch')return {block:{...block,try:single[0]!,catch:single[1]!,...(block.finally && {finally:single[2]!})},exit}
    throw Error('Unsupported control region')
  }
  try{
    const root=read(roots[0].id).block
    for(const edge of edges)if(!used.has(edge))diagnostics.push({code:'invalid_edge',edgeId:edge.id,message:'Unexpected edge'})
    for(const n of nodes)if(!visited.has(n.id))diagnostics.push({code:'unreachable',nodeId:n.id,message:'Unreachable node'})
    return diagnostics.length?{diagnostics}:{root,diagnostics}
  }catch(error){
    if(!diagnostics.length)diagnostics.push({code:'invalid_region',message:String(error)})
    return {diagnostics}
  }
}

type Schema = FlowDocument['inputs']
function atPath(schema:Schema|undefined, path:string[], optional:boolean):Schema|undefined {
  for(const key of path) {
    if(!schema || !optional && (!Array.isArray(schema.required)||!schema.required.includes(key)))return
    const props=schema.properties
    if(!props || typeof props!=='object'||Array.isArray(props)||!Object.hasOwn(props,key))return
    const field=props[key]
    if(!field || typeof field!=='object'||Array.isArray(field))return
    schema=field
  }
  return schema
}
export function validateGraphSemantics(doc:FlowDocument,inspectNodeId?:string){
  const diagnostics:FlowCompileDiagnostic[]=[],nodeIds=new Set<string>()
  const availableRefs:string[]=[]
  type State=Map<string,Schema>
  function visit(b:FlowBlock,state:State,loop:boolean){
    if(b.id===inspectNodeId){
      const add=(prefix:string,schema:Schema)=>{
        availableRefs.push(prefix)
        for(const key of Array.isArray(schema.required)?schema.required:[]){
          if(typeof key!=='string')continue
          const child=atPath(schema,[key],false)
          if(child)add(prefix+'.'+key,child)
        }
      }
      add('$.inputs',doc.inputs)
      for(const [id,schema] of state)add('$.steps.'+id+'.outputs',schema)
      if(loop)availableRefs.push('$.loop.item','$.loop.index')
    }
    const error=(code:string,message:string,field?:string)=>diagnostics.push({nodeId:b.id,code,message,field})
    if(nodeIds.has(b.id))error('duplicate_id','Duplicate step identifier')
    nodeIds.add(b.id)
    function refs(value:unknown,field:string,expected?:Schema,optional=false){
      if(!value || typeof value!=='object')return
      if('$ref' in value && typeof value.$ref==='string'){
        const [root,scope,key,...path]=value.$ref.split('.')
        let found:Schema|undefined
        if(root==='$' && scope==='inputs')found=atPath(doc.inputs,key?[key,...path]:[],optional)
        else if(root==='$' && scope==='steps' && key && path.shift()==='outputs')found=atPath(state.get(key),path,optional)
        else if(root==='$' && scope==='loop' && loop && (key==='item'||key==='index'))found=key==='index'?{type:'integer'}:{}
        if(!found)error('unassigned_reference',value.$ref,field)
        else if(expected?.type && found.type){
          const allowed=[expected.type].flat(),actual=[found.type].flat()
          if(!actual.every(t=>allowed.includes(t)||t==='integer'&&allowed.includes('number')))error('incompatible_type',value.$ref,field)
        }
        return
      }
      for(const [k,v] of Object.entries(value))refs(v,field+'.'+k,expected && atPath(expected,[k],true),optional)
    }
    if('inputBindings' in b)refs(b.inputBindings,'inputBindings',b.type==='code'?b.inputSchema:undefined)
    if(b.type==='code')for(const slot of b.usesTools)if(!Object.hasOwn(doc.requirements.toolSlots,slot))error('unknown_tool_slot',slot,'usesTools')
    if(b.type==='tool' && !doc.requirements.toolSlots[b.toolSlot]?.tools.includes(b.toolName))error('unknown_tool_slot',b.toolName,'toolSlot')
    if(b.type==='llm' && !Object.hasOwn(doc.requirements.modelSlots,b.modelSlot))error('unknown_model_slot',b.modelSlot,'modelSlot')
    if('outputSchema' in b)state.set(b.id,b.outputSchema)
    if(b.type==='forEach'){
      refs({$ref:b.collectionRef},'collectionRef',{type:'array'})
      if(b.maxIterations>doc.execution.limits.maxTotalIterations)error('iteration_limit','Loop exceeds workflow limit')
      visit(b.body,new Map(state),true)
    }else if(b.type==='branch'){
      const conditions=new Set<string>()
      for(const [index,c] of b.cases.entries()){
        const condition=JSON.stringify(c.when)
        if(conditions.has(condition))error('unreachable','An earlier case matches the same condition','cases.'+index)
        conditions.add(condition)
        refs(c.when.args,'when',undefined,c.when.op==='exists')
        visit(c.block,new Map(state),loop)
      }
      if(b.default)visit(b.default,new Map(state),loop)
    }else if(b.type==='tryCatch'){
      visit(b.try,new Map(state),loop)
      visit(b.catch,new Map(state),loop)
      if(b.finally)visit(b.finally,state,loop)
    }else if(b.type==='parallel'){
      const branches=b.branches.map(list=>{
        const local=new Map(state)
        list.forEach(child=>visit(child,local,loop))
        return local
      })
      for(const local of branches)for(const [id,schema] of local)state.set(id,schema)
    }else if(b.type==='sequence')b.steps.forEach(child=>visit(child,state,loop))
  }
  visit(doc.execution.root,new Map(),false)
  return {diagnostics,nodeIds:[...nodeIds],availableRefs}
}
