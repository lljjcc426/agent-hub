import type {FlowBlock, FlowDocument} from './flow-contract.ts'

export interface FlowCompileDiagnostic {code:string; message:string; nodeId?:string; edgeId?:string; field?:string; line?:number}
export interface CanvasNode {id:string; position:{x:number;y:number}; data:{block?:FlowBlock;owner?:string}}
export interface CanvasEdge {id:string;source:string;target:string;sourceHandle?:string}

// Each control region has one exit. Labeled edges start its child lists.
export function childLists(block:FlowBlock): FlowBlock[][] {
  switch(block.type) {
    case 'sequence': return [block.steps]
    case 'parallel': return block.branches
    case 'branch': return block.routed ? [] : [...block.cases.map(c=>[c.block]),...(block.default?[[block.default]]:[])]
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
    if (block.type==='sequence' && block.links) {
      const exits=new Map(block.steps.map(child=>[child.id,visit(child)]))
      for(const link of block.links) edge(exits.get(link.source)??link.source,link.target,link.port??(link.source===block.id?'0':'next'))
      return exit
    }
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

type Sequence = Extract<FlowBlock,{type:'sequence'}>

// A sequence with explicit links preserves forks and joins. Structured control nodes
// keep their own bodies, which can be edited independently of outer connections.
export function flowLayers(block:Sequence):FlowBlock[][] {
  const links=block.links!
  const pending=new Map(block.steps.map(step=>[step.id,step]))
  const done=new Set([block.id])
  const exit=block.id+':exit'
  const parents=new Map<string,string[]>()
  for(const {source,target} of links){
    if((source!==block.id&&!pending.has(source))||(target!==exit&&!pending.has(target))) throw Error('Unknown connection endpoint')
    parents.set(target,[...(parents.get(target)??[]),source])
  }
  const layers:FlowBlock[][]=[]
  while(pending.size){
    const ready=[...pending.values()].filter(step=>(parents.get(step.id)??[]).every(id=>done.has(id)))
    if(!ready.length) throw Error('工作流中存在环路')
    layers.push(ready)
    for(const step of ready){done.add(step.id);pending.delete(step.id)}
  }
  return layers
}

export function reduceCanvasGraphToAst(nodes:CanvasNode[],edges:CanvasEdge[]):{root?:FlowBlock;diagnostics:FlowCompileDiagnostic[]} {
  const linear=reduceRegion(nodes,edges)
  if(linear.root) return linear
  const targets=new Set(edges.map(e=>e.target))
  const entry=nodes.find(n=>n.data.block?.type==='sequence'&&!targets.has(n.id))?.data.block
  if(entry?.type!=='sequence')return linear
  const groups=new Map<string,string>()
  const steps:FlowBlock[]=[]
  const exit=entry.id+':exit'
  const byId=new Map(nodes.map(n=>[n.id,n]))
  // Regions own everything between their entry and exit.
  function collect(id:string,stop:string,members:Set<string>){
    if(members.has(id))return
    members.add(id)
    if(id!==stop)for(const edge of edges)if(edge.source===id)collect(edge.target,stop,members)
  }
  const containers=nodes.filter(n=>n.id!==entry.id&&n.data.block&&childLists(n.data.block).length)
    .map(n=>{const members=new Set<string>();collect(n.id,n.id+':exit',members);return {id:n.id,members}})
    .sort((a,b)=>b.members.size-a.members.size)
  for(const {id,members} of containers){
    if(groups.has(id))continue
    if(members.has(exit)||members.has(entry.id))return linear
    const region=reduceRegion([...members].map(key=>byId.get(key)!).filter(Boolean),edges.filter(e=>members.has(e.source)&&members.has(e.target)))
    if(!region.root)return linear
    steps.push(region.root)
    for(const key of members)groups.set(key,id)
  }
  for(const node of nodes)if(node.data.block&&node.id!==entry.id&&!groups.has(node.id))steps.push(node.data.block)
  const links:NonNullable<Sequence['links']>=[]
  for(const edge of edges){
    const source=groups.get(edge.source)??edge.source,target=groups.get(edge.target)??edge.target
    if(source===target&&groups.has(edge.source)&&groups.has(edge.target))continue
    if(groups.has(edge.source)&&edge.source!==source+':exit'||groups.has(edge.target)&&edge.target!==target)return linear
    links.push({source,target,...(edge.sourceHandle?{port:edge.sourceHandle}:{})})
  }
  const root={...entry,steps,links}
  try{flowLayers(root);return {root,diagnostics:[]}}catch{return linear}
}

function reduceRegion(nodes:CanvasNode[],edges:CanvasEdge[]):{root?:FlowBlock;diagnostics:FlowCompileDiagnostic[]} {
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
    if(block.type==='sequence')return {block:{type:'sequence',id:block.id,steps:children[0]!},exit}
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
export const systemVariables = {
  user_id:'string', app_id:'string', workflow_id: 'string', workflow_run_id: 'string', timestamp: 'number',
} as const

export function validateGraphSemantics(doc:FlowDocument,inspectNodeId?:string){
  const diagnostics:FlowCompileDiagnostic[]=[],nodeIds=new Set<string>()
  const availableRefs:string[]=[]
  const refTypes:Record<string,string>={}
  const refSchemas:Record<string,Schema>={}
  const guardedInputs=new Set<string>()
  type State=Map<string,Schema>
  function add(prefix:string,schema:Schema){
    refSchemas[prefix]=schema
    refTypes[prefix]=String(schema.type??'any')
    availableRefs.push(prefix)
    for(const key of Object.keys(schema.properties??{})){
      const child=atPath(schema,[key],true)
      if(child)add(prefix+'.'+key,child)
    }
  }
  if(inspectNodeId)add('$.inputs',doc.inputs)
  function visit(b:FlowBlock,state:State,loop:Schema|undefined){
    if(b.id===inspectNodeId){
      for(const [id,schema] of state)add('$.steps.'+id+'.outputs',schema)
      if(loop){add('$.loop.index',{type:'integer'});add('$.loop.item',{});add('$.loop.variables',loop)}
    }
    const error=(code:string,message:string,field?:string)=>diagnostics.push({nodeId:b.id,code,message,field})
    if(nodeIds.has(b.id))error('duplicate_id','Duplicate step identifier')
    nodeIds.add(b.id)
    function refs(value:unknown,field:string,expected?:Schema,optional=false){
      if(!value || typeof value!=='object')return
      if('$ref' in value && typeof value.$ref==='string'){
        const [root,scope,key,...path]=value.$ref.split('.')
        let found:Schema|undefined
        if(root==='$' && scope==='inputs')found=atPath(doc.inputs,key?[key,...path]:[],optional||guardedInputs.has(value.$ref))
        else if(root==='$' && scope==='sys' && !path.length && key && Object.hasOwn(systemVariables,key))found={type:systemVariables[key as keyof typeof systemVariables]}
        else if(root==='$' && scope==='steps' && key && path.shift()==='outputs')found=atPath(state.get(key),path,optional)
        else if(root==='$' && scope==='loop' && loop){
          if(key==='variables')found=atPath(loop,path,optional)
          else if(key==='index'||key==='item')found=key==='index'?{type:'integer'}:{}
        }
        if(!found)error('unassigned_reference',value.$ref,field)
        else if(expected?.type && found.type){
          const allowed=[expected.type].flat(),actual=[found.type].flat()
          if(!actual.every(t=>allowed.includes(t)||t==='integer'&&allowed.includes('number')))error('incompatible_type',value.$ref,field)
        }
        return
      }
      for(const [k,v] of Object.entries(value))refs(v,field+'.'+k,expected && atPath(expected,[k],true),optional)
    }
    if('inputBindings' in b)refs(b.inputBindings,'inputBindings',b.type==='code'?b.inputSchema:undefined,b.type==='code'&&b.variant==='aggregate')
    if(b.type==='code'||b.type==='llm'&&b.variant==='agent')for(const slot of b.type==='code'?b.usesTools:b.agentTools??[])if(!Object.hasOwn(doc.requirements.toolSlots,slot))error('unknown_tool_slot',slot,'usesTools')
    if(b.type==='tool' && !doc.requirements.toolSlots[b.toolSlot]?.tools.includes(b.toolName))error('unknown_tool_slot',b.toolName,'toolSlot')
    if(b.type==='llm' && !Object.hasOwn(doc.requirements.modelSlots,b.modelSlot))error('unknown_model_slot',b.modelSlot,'modelSlot')
    if(b.type==='approval'&&b.form){
      const keys=['__action_id','__action_value','__rendered_content']
      state.set(b.id,{type:'object',properties:Object.fromEntries(keys.map(key=>[key,{type:'string'}])),required:keys})
      if(new Set(b.form.actions.map(action=>action.id)).size!==b.form.actions.length)error('duplicate_id','操作名称重复','form.actions')
    }
    if('outputSchema' in b && b.type!=='branch')state.set(b.id,b.outputSchema)
    if(b.type==='forEach'){
      if (!b.until) refs({$ref:b.collectionRef},'collectionRef',{type:'array'})
      if(b.maxIterations>doc.execution.limits.maxTotalIterations)error('iteration_limit','Loop exceeds workflow limit')
      const variables={type:'object',properties:Object.fromEntries(Object.entries(b.variables??{}).map(([name,spec])=>[name,{type:spec.type}])),required:Object.keys(b.variables??{})}
      for(const spec of Object.values(b.variables??{}))refs(spec.initial,'variables',{type:spec.type})
      visit(b.body,new Map(state),variables)
      state.set(b.id,b.variables?variables:b.until?{}:{type:'array'})
    }else if(b.type==='branch'){
      const conditions=new Set<string>()
      for(const [index,c] of b.cases.entries()){
        const condition=JSON.stringify(c.when)
        if(conditions.has(condition))error('unreachable','An earlier case matches the same condition','cases.'+index)
        conditions.add(condition)
        refs(c.when.args,'when',undefined,true)
        // A successful comparison requires every direct operand to be present.
        const guards:string[]=[]
        if(!['empty','not','or','and'].includes(c.when.op)){
          for(const arg of c.when.args){
            if(arg&&typeof arg==='object'&&'$ref' in arg&&typeof arg.$ref==='string'&&!guardedInputs.has(arg.$ref)){
              guards.push(arg.$ref)
              guardedInputs.add(arg.$ref)
            }
          }
        }
        visit(c.block,new Map(state),loop)
        for(const guard of guards)guardedInputs.delete(guard)
      }
      if(b.default)visit(b.default,new Map(state),loop)
      if(b.outputSchema)state.set(b.id,b.outputSchema)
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
    }else if(b.type==='sequence' && b.links){
      let layers:FlowBlock[][]
      try{layers=flowLayers(b)}catch(e){error('invalid_edge',String(e));return}
      const visible=new Map<string,State>([[b.id,new Map(state)]])
      for(const layer of layers)for(const child of layer){
        const local=new Map(state)
        for(const link of b.links.filter(link=>link.target===child.id))
          for(const [id,schema] of visible.get(link.source)??[])local.set(id,schema)
        visit(child,local,loop)
        visible.set(child.id,local)
      }
      for(const local of visible.values())for(const [id,schema] of local)state.set(id,schema)
    }else if(b.type==='sequence')b.steps.forEach(child=>visit(child,state,loop))
  }
  visit(doc.execution.root,new Map(),undefined)
  if(inspectNodeId){
    for(const [key,type] of Object.entries(systemVariables)){
      const ref='$.sys.'+key
      availableRefs.push(ref)
      refTypes[ref]=type
      refSchemas[ref]={type}
    }
  }
  return {diagnostics,nodeIds:[...nodeIds],availableRefs,refTypes,refSchemas}
}
