import {specializedBlock, type CatalogKind} from './node-catalog.ts'
import {isTransform, transforms, type StepKind} from './transforms.ts'
import dagre from '@dagrejs/dagre'
import type {FlowBlock, FlowDocument} from '../../../src/flow-contract.ts'
import {
  astToCanvasGraph,
  childLists,
  reduceCanvasGraphToAst,
  validateGraphSemantics,
  type CanvasEdge,
  type CanvasNode,
  type FlowCompileDiagnostic,
} from '../../../src/flow-graph-shared.ts'

export const FLOW_NODE_TYPES: readonly FlowBlock['type'][] = [
  'tool',
  'code',
  'llm',
  'approval',
  'branch',
  'forEach',
  'parallel',
  'tryCatch',
  'sequence',
]

export function safeJsonParse<T = unknown>(raw: string): {ok: true; value: T} | {ok: false; error: string} {
  try {
    return {ok: true, value: JSON.parse(raw) as T}
  } catch (error) {
    return {ok: false, error: error instanceof Error ? error.message : String(error)}
  }
}

function uniqueBlockId(base: string, taken: Set<string>): string {
  const clean = (base.toLowerCase().replace(/[^a-z0-9_-]/g, '_').replace(/^[^a-z]+/, '') || 'step').slice(0, 56)
  if (!taken.has(clean)) return clean
  for (let i = 2; i < 1000; i++) {
    const candidate = `${clean}_${i}`
    if (!taken.has(candidate)) return candidate
  }
  return `step_${Math.random().toString(36).slice(2, 10)}`
}

function collectBlockIds(root: FlowBlock | undefined, nodes: CanvasNode[]): Set<string> {
  const taken = new Set<string>()
  for (const node of nodes) taken.add(node.id.replace(/:exit$/, ''))
  const visit = (b?: FlowBlock) => {
    if (!b) return
    taken.add(b.id)
    for (const list of childLists(b)) for (const child of list) visit(child)
  }
  visit(root)
  return taken
}

export function newBlock(type: StepKind, doc: FlowDocument, nodes: CanvasNode[] = []): FlowBlock {
  const taken = collectBlockIds(doc.execution.root, nodes)
  const suffix = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().slice(0, 6)
    : Math.random().toString(36).slice(2, 8)
  const id = uniqueBlockId(`${type}_${suffix}`, taken)
  const empty = (tag: string): FlowBlock => ({
    id: uniqueBlockId(`${id}_${tag}`, taken),
    type: 'sequence',
    steps: [],
  })
  const leafBase = {id, inputBindings: {}, outputSchema: {type: 'object'}}
  if(type==='template')return {id,type:'code',variant:'template',usesTools:[],source:'{{ arg1 }}',inputBindings:{arg1:{$ref:'$.inputs'}},outputSchema:{type:'object',properties:{output:{type:'string'}},required:['output']}}
  if (isTransform(type)) {
    const preset = transforms[type]
    return {id,type:'code',source:preset.source,usesTools:[],outputSchema:type==='extract'?{}:{type:'string'},
      inputBindings:{value:{$ref:'$.inputs'},[preset.field]:preset.initial,...(type==='text'?{operation:'prefix'}:{})}}
  }
  const specialized = specializedBlock(type as CatalogKind, id, doc)
  if (specialized) return specialized
  switch (type) {
    case 'loop':
      return {id,type:'forEach',collectionRef:'$.inputs',variables:{},until:{op:'and',args:[]},maxIterations:Math.min(10,doc.execution.limits.maxTotalIterations),body:empty('body')}

    case 'code':
      return {...leafBase,type,language:'python3',usesTools:[],inputBindings:{arg1:'',arg2:''},
        source:'def main(arg1: str, arg2: str):\n    return {"result": arg1 + arg2}',
        outputSchema:{type:'object',properties:{result:{type:'string'}},required:['result']}}
    case 'llm':
      return {
        ...leafBase,
        type,
        modelSlot: Object.keys(doc.requirements.modelSlots)[0] ?? 'model',
        instructions: 'Return one JSON object matching the output schema.',
        messages:[{role:'system',content:''}],
        outputSchema:{type:'object',properties:{text:{type:'string'}},required:['text']},
        promptTemplate: 'Process the supplied input.',
        repair: {maxAttempts: 1},
      }
    case 'tool': {
      const slot = Object.keys(doc.requirements.toolSlots)[0] ?? 'tool'
      return {
        ...leafBase,
        type,
        toolSlot: slot,
        generatedOutput: 'value',
        toolName: doc.requirements.toolSlots[slot]?.tools[0] ?? 'tool',
      }
    }
    case 'branch':
      return {
        type,
        id,
        cases: [{when: {op: 'exists', args: [{$ref: '$.inputs'}]}, block: empty('case')}],
        default: empty('default'),
      }
    case 'forEach':
      return {
        type,
        id,
        collectionRef: '$.inputs.items',
        maxIterations: Math.min(20, doc.execution.limits.maxTotalIterations),
        body: empty('body'),
      }
    case 'tryCatch':
      return {type, id, try: empty('try'), catch: empty('catch')}
    case 'parallel':
      return {type, id, branches: [[], []], maxConcurrency: 2}
    case 'sequence':
      return {type, id, steps: []}
    case 'approval':
      return {type, id, riskLevel:'normal',summaryTemplate:'Human input',timeoutMs:3*86400000,form:{webapp:false,content:'',actions:[]}}
    default: throw Error('Unknown workflow node: '+type)
  }
}

export function createBlankWorkflow(id = 'custom-workflow', name = 'Custom workflow'): FlowDocument {
  return {
    apiVersion: 1,
    format: 'roppo-workflow',
    id,
    version: '1.0.0',
    name,
    description: '',
    status: 'draft',
    executionDigest: '0'.repeat(64),
    requirements: {modelSlots: {}, toolSlots: {}, connectorSlots: {}},
    inputs: {type:'object', properties:{}},
    outputs: {},
    execution: {
      limits: {maxWallMs:120_000, maxTotalIterations:50, maxToolCalls:20},
      root: {id:'main', type:'sequence', steps:[]},
    },
    fixtures: {samples:[]},
    provenance: {distilledFrom: 'manual'},
    meta: {},
  }
}

export function getHandleLabels(block: FlowBlock): string[] {
  if(block.type==='llm' && block.variant==='classifier'){
    const property=(block.outputSchema.properties as {class_name?:{enum?:string[]}}|undefined)?.class_name
    return property?.enum??[]
  }
  switch (block.type) {
    case 'sequence':
      return ['steps']
    case 'parallel':
      return block.branches.map((_, i) => `Branch ${i + 1}`)
    case 'branch':
      if(block.routed)return [...block.cases.map((_,i)=>i?'ELIF '+i:'IF'),'ELSE']
      return [
        ...block.cases.map((_, i) => `Case ${i + 1}`),
        ...(block.default ? ['Default'] : []),
      ]
    case 'forEach':
      return ['Body']
    case 'tryCatch':
      return ['Try', 'Catch', ...(block.finally ? ['Finally'] : [])]
    default:
      return ['next']
  }
}

export function outputPorts(block: FlowBlock) {
  const labels = getHandleLabels(block)
  const numbered = childLists(block).length > 0 || labels.length > 1 || block.type === 'llm' && block.variant === 'classifier'
  return labels.map((label,i) => ({id: numbered ? String(i) : 'next', label}))
}

function nodeBoxSize(node: CanvasNode, rootId?: string): {width: number; height: number} {
  if (!node.data.block) {
    return rootId && node.data.owner === rootId ? {width: 210, height: 50} : {width: 112, height: 36}
  }
  if (rootId && node.id === rootId && node.data.block.type === 'sequence') {
    return {width: 236, height: 58}
  }
  const isRegion = childLists(node.data.block).length > 0
  return isRegion ? {width: 280, height: 96} : {width: 296, height: 108}
}

export function layoutGraphWithDagre(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  savedLayout?: NonNullable<FlowDocument['meta']>['layout'],
  force = false,
  rootId?: string,
  measured: Record<string, {width?: number; height?: number}> = {},
): CanvasNode[] {
  const targets = new Set(edges.map((e) => e.target))
  const effectiveRootId = rootId ?? nodes.find((n) => n.data.block && !targets.has(n.id))?.id
  const g = new dagre.graphlib.Graph()
    .setGraph({rankdir: 'LR', nodesep: 56, ranksep: 52, marginx: 32, marginy: 28})
    .setDefaultEdgeLabel(() => ({}))

  for (const n of nodes) {
    const fallback = nodeBoxSize(n, effectiveRootId)
    const size = measured[n.id]
    g.setNode(n.id, {width: size?.width || fallback.width, height: size?.height || fallback.height})
  }
  const portTargets = new Map<string, CanvasEdge[]>()
  for (const e of edges) {
    if (g.hasNode(e.source) && g.hasNode(e.target)) {
      g.setEdge(e.source, e.target)
      if (e.sourceHandle && /^\d+$/.test(e.sourceHandle)) {
        const ports = portTargets.get(e.source) ?? []
        ports.push(e)
        portTargets.set(e.source, ports)
      }
    }
  }
  const constraints = [...portTargets.values()].flatMap(ports => {
    const ordered = [...new Set(ports.sort((a,b) => Number(a.sourceHandle)-Number(b.sourceHandle)).map(e => e.target))]
    return ordered.slice(1).map((right,i) => ({left: ordered[i]!, right}))
  })
  dagre.layout(g, {constraints})

  return nodes.map((n) => {
    const existing = savedLayout?.nodes?.[n.id]
    if (!force && existing) {
      return {...n, position: existing}
    }
    const pos = g.node(n.id)
    if (!pos) return n
    const {width: w, height: h} = pos
    return {...n, position: {x: Math.round(pos.x - w / 2), y: Math.round(pos.y - h / 2)}}
  })
}

export function initialGraph(doc: FlowDocument): {nodes: CanvasNode[]; edges: CanvasEdge[]} {
  const raw = astToCanvasGraph(doc.execution.root, doc.meta?.layout)
  const nodes = layoutGraphWithDagre(raw.nodes, raw.edges, doc.meta?.layout, false, doc.execution.root.id)
  return {nodes, edges: raw.edges}
}

function blockEntryExit(block: FlowBlock): {entry: string; exit: string} {
  return {
    entry: block.id,
    exit: childLists(block).length > 0 ? `${block.id}:exit` : block.id,
  }
}

/**
 * Inserts a new block cleanly by splicing into an existing edge, appending after a selected node,
 * or appending into the top-level sequence; falls back to an unlinked canvas drop at `position`.
 */
export function insertBlockIntoGraph(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  block: FlowBlock,
  options: {sourcePort?:string; edgeId?: string; afterNodeId?: string; position?: {x: number; y: number}} = {},
): {nodes: CanvasNode[]; edges: CanvasEdge[]; insertedId: string} {
  const sub = astToCanvasGraph(block)
  const offsetNodes = layoutGraphWithDagre(sub.nodes, sub.edges, undefined, true).map((n) =>
    options.position ? {...n, position: {x: n.position.x + options.position.x, y: n.position.y + options.position.y}} : n,
  )
  const {entry, exit} = blockEntryExit(block)

  if(options.afterNodeId && options.sourcePort){
    const source=options.afterNodeId,handle=options.sourcePort
    const linked=[...edges,...sub.edges,{id:[source,handle,entry].join(':'),source,sourceHandle:handle,target:entry}]
    const all=[...nodes,...offsetNodes]
    return {nodes:options.position?all:layoutGraphWithDagre(all,linked,undefined,true),edges:linked,insertedId:entry}
  }
  const targetEdge = options.edgeId
    ? edges.find((e) => e.id === options.edgeId)
    : options.afterNodeId
      ? (() => {
          const anchor = nodes.find((n) => n.id === options.afterNodeId)
          if (!anchor) return undefined
          const exitNodeId = anchor.data.block && childLists(anchor.data.block).length > 0
            ? `${anchor.id}:exit`
            : anchor.id
          return edges.find((e) => e.source === exitNodeId && (e.sourceHandle ?? 'next') === 'next')
            ?? (anchor.data.block && childLists(anchor.data.block).length > 0
              ? edges.find((e) => e.source === anchor.id && e.sourceHandle === '0')
              : undefined)
        })()
      : (() => {
          const targets = new Set(edges.map((e) => e.target))
          const root = nodes.find((n) => !targets.has(n.id) && n.data.block?.type === 'sequence')
          if (!root) return undefined
          return edges.find((e) => e.target === `${root.id}:exit`)
        })()

  if (!targetEdge && options.afterNodeId && !options.position) {
    const anchor = nodes.find(node => node.id === options.afterNodeId)
    if (anchor?.data.block) {
      const source = blockEntryExit(anchor.data.block).exit
      const nextEdges = [...edges, ...sub.edges, {id: source + ':next:' + entry, source, target: entry, sourceHandle: 'next'}]
      return {nodes: layoutGraphWithDagre([...nodes, ...offsetNodes], nextEdges, undefined, true), edges: nextEdges, insertedId: entry}
    }
  }
  if (!targetEdge || options.position) {
    return {
      nodes: [...nodes, ...offsetNodes],
      edges: [...edges, ...sub.edges],
      insertedId: block.id,
    }
  }

  const nextEdges = edges.filter((e) => e.id !== targetEdge.id)
  nextEdges.push(
    {
      id: `${targetEdge.source}:${targetEdge.sourceHandle ?? 'next'}:${entry}`,
      source: targetEdge.source,
      target: entry,
      sourceHandle: targetEdge.sourceHandle ?? 'next',
    },
    {
      id: `${exit}:next:${targetEdge.target}`,
      source: exit,
      target: targetEdge.target,
      sourceHandle: getHandleLabels(block).length>1 && exit===entry?'0':'next',
    },
  )
  const allNodes = [...nodes, ...offsetNodes]
  const allEdges = [...nextEdges, ...sub.edges]
  return {
    nodes: layoutGraphWithDagre(allNodes, allEdges, undefined, true),
    edges: allEdges,
    insertedId: block.id,
  }
}

/**
 * Removes a node (and its owned region exit + descendants if compound) and cleanly bridges
 * single-chain neighbors when removing an intermediate step. Never deletes the sole root entry node.
 */
export function removeNodeFromGraph(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  nodeId: string,
): {nodes: CanvasNode[]; edges: CanvasEdge[]; removed: boolean} {
  const target = nodes.find((n) => n.id === nodeId)
  if (!target || !target.data.block) return {nodes, edges, removed: false}
  const incomingAll = edges.filter((e) => e.target === nodeId)
  if (incomingAll.length === 0) return {nodes, edges, removed: false}

  const exitId = childLists(target.data.block).length > 0 ? `${nodeId}:exit` : nodeId
  const removeIds = new Set<string>([nodeId])
  if (exitId !== nodeId) {
    // Remove everything strictly bounded inside this region up to exitId.
    const queue: string[] = edges.filter((e) => e.source === nodeId).map((e) => e.target)
    while (queue.length) {
      const curr = queue.shift()!
      if (removeIds.has(curr)) continue
      removeIds.add(curr)
      if (curr === exitId) continue
      for (const e of edges) {
        if (e.source === curr) queue.push(e.target)
      }
    }
    removeIds.add(exitId)
  }

  const incoming = incomingAll[0]
  const outgoingNext = edges.find((e) => e.source === exitId && !removeIds.has(e.target))
  const remainingEdges = edges.filter((e) => !removeIds.has(e.source) && !removeIds.has(e.target))
  if (incomingAll.length === 1 && incoming && outgoingNext) {
    remainingEdges.push({
      id: `${incoming.source}:${incoming.sourceHandle ?? 'next'}:${outgoingNext.target}`,
      source: incoming.source,
      target: outgoingNext.target,
      sourceHandle: incoming.sourceHandle ?? 'next',
    })
  }
  return {
    nodes: nodes.filter((n) => !removeIds.has(n.id)),
    edges: remainingEdges,
    removed: true,
  }
}

export function replaceBlockInGraph(nodes: CanvasNode[], block: FlowBlock): CanvasNode[] {
  return nodes.map((n) => (n.id === block.id ? {...n, data: {...n.data, block}} : n))
}

function findMovableChainPair(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  nodeId: string,
  direction: 'up' | 'down',
): {firstEntry: string; firstExit: string; secondEntry: string; secondExit: string; beforeEdge: CanvasEdge; midEdge: CanvasEdge; afterEdge: CanvasEdge} | null {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]))
  const target = nodeMap.get(nodeId)
  if (!target?.data.block) return null
  const exitOf = (id: string) => {
    const n = nodeMap.get(id)
    return n?.data.block && childLists(n.data.block).length > 0 ? `${id}:exit` : id
  }
  const incomingAll = edges.filter((e) => e.target === nodeId)
  if (incomingAll.length !== 1) return null
  const targetExit = exitOf(nodeId)
  const outgoingAll = edges.filter((e) => e.source === targetExit && (e.sourceHandle ?? 'next') === 'next')
  if (outgoingAll.length !== 1) return null

  if (direction === 'down') {
    const midEdge = outgoingAll[0]!
    const nextNode = nodeMap.get(midEdge.target)
    if (!nextNode?.data.block) return null
    const nextIn = edges.filter((e) => e.target === nextNode.id)
    const nextExit = exitOf(nextNode.id)
    const nextOut = edges.filter((e) => e.source === nextExit && (e.sourceHandle ?? 'next') === 'next')
    if (nextIn.length !== 1 || nextOut.length !== 1) return null
    return {
      firstEntry: nodeId,
      firstExit: targetExit,
      secondEntry: nextNode.id,
      secondExit: nextExit,
      beforeEdge: incomingAll[0]!,
      midEdge,
      afterEdge: nextOut[0]!,
    }
  }
  const midEdge = incomingAll[0]!
  const prevExitId = midEdge.source
  const prevEntryId = prevExitId.endsWith(':exit') ? prevExitId.slice(0, -5) : prevExitId
  const prevNode = nodeMap.get(prevEntryId)
  // Must come from the previous sibling's exit (never from a parent container's entry handle into its child).
  if (!prevNode?.data.block || midEdge.source !== prevExitId || (midEdge.sourceHandle ?? 'next') !== 'next') return null
  const prevIn = edges.filter((e) => e.target === prevEntryId)
  if (prevIn.length !== 1) return null
  return {
    firstEntry: prevEntryId,
    firstExit: prevExitId,
    secondEntry: nodeId,
    secondExit: targetExit,
    beforeEdge: prevIn[0]!,
    midEdge,
    afterEdge: outgoingAll[0]!,
  }
}

export function canMoveStepInGraph(nodes: CanvasNode[], edges: CanvasEdge[], nodeId: string, direction: 'up' | 'down'): boolean {
  return !!findMovableChainPair(nodes, edges, nodeId, direction)
}

export function moveStepInGraph(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  nodeId: string,
  direction: 'up' | 'down',
): {nodes: CanvasNode[]; edges: CanvasEdge[]; moved: boolean} {
  const pair = findMovableChainPair(nodes, edges, nodeId, direction)
  if (!pair) return {nodes, edges, moved: false}
  const replaceIds = new Set([pair.beforeEdge.id, pair.midEdge.id, pair.afterEdge.id])
  const nextEdges = edges.filter((e) => !replaceIds.has(e.id))
  const beforeHandle = pair.beforeEdge.sourceHandle ?? 'next'
  nextEdges.push(
    {
      id: `${pair.beforeEdge.source}:${beforeHandle}:${pair.secondEntry}`,
      source: pair.beforeEdge.source,
      target: pair.secondEntry,
      sourceHandle: beforeHandle,
    },
    {
      id: `${pair.secondExit}:next:${pair.firstEntry}`,
      source: pair.secondExit,
      target: pair.firstEntry,
      sourceHandle: 'next',
    },
    {
      id: `${pair.firstExit}:next:${pair.afterEdge.target}`,
      source: pair.firstExit,
      target: pair.afterEdge.target,
      sourceHandle: 'next',
    },
  )
  return {
    nodes: layoutGraphWithDagre(nodes, nextEdges, undefined, true),
    edges: nextEdges,
    moved: true,
  }
}

export type SchemaFieldType = 'file' | 'files' | 'string' | 'number' | 'boolean' | 'array' | 'object'

export interface VisualSchemaField {
  name: string
  type: SchemaFieldType
  required: boolean
  description?: string
}

export function schemaToFields(schema: Record<string, unknown>): {fields: VisualSchemaField[]; simple: boolean} {
  const props = schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties)
    ? (schema.properties as Record<string, Record<string, unknown>>)
    : {}
  const requiredSet = new Set(Array.isArray(schema.required) ? schema.required.map(String) : [])
  const fields: VisualSchemaField[] = []
  let simple = schema.type === 'object' || schema.type === undefined
  for (const [name, def] of Object.entries(props)) {
    if(def?.title==='File' || def?.title==='Array[File]'){
      fields.push({name,type:def.title==='File'?'file':'files',required:requiredSet.has(name)})
      continue
    }
    const rawType = typeof def?.type === 'string' ? def.type : 'string'
    const normalized: SchemaFieldType =
      rawType === 'integer' || rawType === 'number'
        ? 'number'
        : rawType === 'boolean' || rawType === 'array' || rawType === 'object'
          ? rawType
          : 'string'
    if (rawType === 'integer' || (def && Object.keys(def).some((k) => !['type', 'description'].includes(k)))) {
      simple = false
    }
    fields.push({
      name,
      type: normalized,
      required: requiredSet.has(name),
      description: typeof def?.description === 'string' ? def.description : undefined,
    })
  }
  return {fields, simple}
}

export function fieldsToSchema(
  fields: VisualSchemaField[],
  baseSchema?: Record<string, unknown>,
): Record<string, unknown> {
  const prevProps = baseSchema?.properties && typeof baseSchema.properties === 'object'
    ? (baseSchema.properties as Record<string, Record<string, unknown>>)
    : {}
  const properties: Record<string, unknown> = {}
  const required: string[] = []
  for (const field of fields) {
    const cleanName = field.name.trim()
    if (!cleanName) continue
    const prevDef = prevProps[cleanName] ?? {}
    const fileSchema={type:'object',title:'File',properties:{name:{type:'string'},data:{type:'string',contentEncoding:'base64'}},required:['name','data']}
    properties[cleanName] = field.type==='file'?fileSchema:field.type==='files'?{type:'array',title:'Array[File]',items:fileSchema}:{

      ...(prevDef.title==='File'||prevDef.title==='Array[File]'?{}:prevDef),
      type: field.type,
      ...(field.description?.trim() ? {description: field.description.trim()} : {}),
    }
    if (field.required) required.push(cleanName)
  }
  return {
    type: 'object',
    properties,
    required,
    additionalProperties: false,
  }
}

export interface EditedFlowState {
  document?: FlowDocument
  draftDocument?: FlowDocument
  diagnostics: FlowCompileDiagnostic[]
  semanticChanged: boolean
  layoutChanged: boolean
}

export function canonicalSemantics(doc: FlowDocument) {
  return JSON.stringify({
    apiVersion: doc.apiVersion,
    format: doc.format,
    id: doc.id,
    version: doc.version,
    requirements: doc.requirements,
    inputs: doc.inputs,
    outputs: doc.outputs,
    execution: doc.execution,
  }, (_key, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
  })
}

export function editedFlow(
  original: FlowDocument,
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  baselineSemantics?: string,
): EditedFlowState {
  const graph = reduceCanvasGraphToAst(nodes, edges)
  if (!graph.root) {
    return {
      diagnostics: graph.diagnostics,
      semanticChanged: true,
      layoutChanged: false,
    }
  }
  const layoutNodes = Object.fromEntries(nodes.map((n) => [n.id, n.position]))
  const prevLayout = Object.fromEntries(Object.entries(original.meta?.layout?.nodes ?? {}))
  const layoutChanged = JSON.stringify(layoutNodes) !== JSON.stringify(prevLayout)
  const candidate: FlowDocument = {
    ...original,
    execution: {...original.execution, root: graph.root},
    meta: {...original.meta, layout: {...original.meta?.layout, nodes: layoutNodes}},
  }
  const semanticChanged = canonicalSemantics(candidate) !== (baselineSemantics ?? canonicalSemantics(original))
  const document: FlowDocument = {
    ...candidate,
    status: semanticChanged ? 'draft' : original.status,
  }
  const {diagnostics} = validateGraphSemantics(document)
  return {
    document: diagnostics.length ? undefined : document,
    draftDocument: document,
    diagnostics,
    semanticChanged,
    layoutChanged,
  }
}
