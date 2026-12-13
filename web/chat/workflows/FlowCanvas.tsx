import {catalog,nodeGroups} from './node-catalog.ts'
import {nodeKind} from './transforms.ts'
import {type StepKind} from './transforms.ts'
import {CanvasNote} from './CanvasNote.tsx'
import {CanvasAnnotations, type WorkflowAnnotation} from './CanvasAnnotations.tsx'
import {TextField} from '../../ui/controls.tsx'
import {useCallback, useEffect, useMemo, useRef, useState, type DragEvent} from 'react'
import {
  Background,
  BackgroundVariant,
  ViewportPortal,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  applyEdgeChanges,
  applyNodeChanges,
  getBezierPath,
  useReactFlow,
  useStore,
  useUpdateNodeInternals,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  Code2,
  Flag,
  GitBranch,
  Layers,
  LayoutGrid, Bot, BookOpen, FileText, Globe, Braces, Tags, ListFilter, Combine, Pencil, ScanText,
  MousePointer2, Hand, StickyNote,
  Map as MapIcon,
  Maximize2,
  Play,
  Plus,
  Repeat,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Split,
  Trash2,
  Wrench,
  X,
} from 'lucide-react'
import type {FlowBlock, FlowDocument} from '../../../src/flow-contract.ts'
import {
  childLists,
  type CanvasEdge,
  type CanvasNode,
  type FlowCompileDiagnostic,
} from '../../../src/flow-graph-shared.ts'
import {GlassTooltip} from '../lumina/LuminaPrimitives.tsx'
import {useSpotlight} from '../lumina/use-spotlight.ts'
import {canMoveStepInGraph, getHandleLabels, layoutGraphWithDagre, outputPorts} from './editor.ts'

export type Labels = (en: string, zh: string) => string

export const STEP_CATALOG = catalog

export function friendlyKindName(type: StepKind, L: Labels): string {
  const item = STEP_CATALOG.find((x) => x.type === type)
  if (item) return L(item.enTitle, item.zhTitle)
  const legacy = {text:'文本处理',extract:'字段提取',sequence:'顺序流程',tryCatch:'异常兜底',parallel:'并行分支',tool:'工具调用'}
  return L(type,legacy[type as keyof typeof legacy] ?? type)
}

type StepNodeData = CanvasNode['data'] & {
  state?: string
  invalid: boolean
  diagnostic?: string
  title?: string
  description?: string
  label: string
  selectedNode: boolean
  isRoot: boolean
  isStartSequence?: boolean
  isEndTerminal?: boolean
  ioKeys?: string[]
  canMoveUp?: boolean
  canMoveDown?: boolean
  ports: {id: string; label: string}[]
  onDelete?: (id: string) => void
  onMove?: (id: string, dir: 'up' | 'down') => void
  onOpenAddPicker?: (anchor: {afterNodeId: string;sourcePort?:string}) => void
  L: Labels
}

type VisualNode = Node<StepNodeData, 'step' | 'start' | 'end' | 'merge'>

type FlowEdgeData = {
  label?: string
  invalid?: boolean
  diagnostic?: string
  selectedEdge?: boolean
  onAddOnEdge?: (edgeId: string) => void
  L?: Labels
}
type VisualEdge = Edge<FlowEdgeData, 'flow'>
const canvasFit = {padding: 0.2, maxZoom: 1}

export function kindIcon(type?: StepKind) {
  switch (type) {
    case 'agent': return Bot
    case 'knowledge': case 'agentKnowledge': return BookOpen
    case 'http': return Globe
    case 'document': return FileText
    case 'template': return Braces
    case 'assign': return Pencil
    case 'aggregate': return Combine
    case 'parameters': return ScanText
    case 'list': return ListFilter
    case 'classifier': return Tags
    case 'output': return Flag
    case 'loop': return Repeat
    case 'code':
      return Code2
    case 'llm':
      return Sparkles
    case 'tool':
      return Wrench
    case 'approval':
      return ShieldCheck
    case 'branch':
      return GitBranch
    case 'forEach':
      return Repeat
    case 'parallel':
      return Split
    case 'tryCatch':
      return AlertTriangle
    default:
      return Layers
  }
}

function stateBadgeText(state: string | undefined, L: Labels): string | undefined {
  switch (state) {
    case 'passed':
      return L('Passed', '通过')
    case 'running':
      return L('Running', '运行中')
    case 'waiting_approval':
      return L('Approval', '待审批')
    case 'paused':
      return L('Paused', '已暂停')
    case 'failed':
      return L('Failed', '异常')
    case 'skipped':
      return L('Skipped', '跳过')
    default:
      return undefined
  }
}

export function friendlyEdgeLabel(rawLabel: string | undefined, L: Labels): string | undefined {
  if (!rawLabel) return undefined
  if (rawLabel === 'steps') return undefined
  if (rawLabel === 'Default') return L('Default', '默认路径')
  if (rawLabel === 'Body') return L('Loop body', '循环体')
  if (rawLabel === 'Try') return L('Try', '正常')
  if (rawLabel === 'Catch') return L('Catch', '异常兜底')
  if (rawLabel === 'Finally') return L('Finally', '收尾')
  if (rawLabel.startsWith('Case ')) return rawLabel.replace('Case ', L('Case ', '条件 '))
  if (rawLabel.startsWith('Branch ')) return rawLabel.replace('Branch ', L('Lane ', '并行 '))
  return rawLabel
}

function StartNodeCard({data}: NodeProps<VisualNode>) {
  return (
    <div
      className={`lg-glass wf-terminal-node wf-start-node ${data.selectedNode ? 'wf-node-selected' : ''}`}
      data-kind="start"
    >
      <div className="wf-terminal-icon">
        <Play size={13} />
      </div>
      <div className="wf-terminal-meta">
        <strong>{data.L('Workflow start', '工作流开始')}</strong>
      </div>
      {data.ports.map((port, idx) => {
        const left = `${((idx + 1) / (data.ports.length + 1)) * 100}%`
        return (
          <Handle
            key={port.id}
            id={port.id}
              onClick={e=>{e.stopPropagation();data.onOpenAddPicker?.({afterNodeId:data.block!.id,sourcePort:port.id})}}
            type="source"
            position={Position.Right}
            className="wf-handle wf-handle-source"
            style={{top:left}}
          />
        )
      })}
    </div>
  )
}

function EndNodeCard({data}: NodeProps<VisualNode>) {
  return (
    <div className={`lg-glass wf-terminal-node wf-end-node ${data.selectedNode ? 'wf-node-selected' : ''}`} data-kind="end">
      <Handle className="wf-handle wf-handle-target" type="target" position={Position.Left} />
      <div className="wf-terminal-icon wf-terminal-icon-end">
        <Flag size={13} />
      </div>
      <div className="wf-terminal-meta">
        <strong>{data.L('Output', '输出')}</strong>
      </div>
    </div>
  )
}

function MergeNodeCard({data}: NodeProps<VisualNode>) {
  return (
    <div className="wf-merge-pill" title={data.label}>
      <Handle className="wf-handle wf-handle-target" type="target" position={Position.Left} />
      <span>{data.L('Merge', '分支汇合')}</span>
      <Handle id="next" className="wf-handle wf-handle-source" type="source" position={Position.Right} />
    </div>
  )
}

function StepNodeCard({data}: NodeProps<VisualNode>) {
  const spotlight = useSpotlight()
  const block = data.block
  if (!block) return null
  const Icon = kindIcon(nodeKind(block))
  const isRunning = data.state === 'running'
  const isPassed = data.state === 'passed'
  const isWaiting = data.state === 'waiting_approval' || data.state === 'paused'
  const isRegion = childLists(block).length > 0
  const stateLabel = stateBadgeText(data.state, data.L)
  const ports = data.ports.length ? data.ports : [{id: 'next', label: ''}]

  return (
    <div
      className={[
        'lg-glass',
        'lg-spotlight',
        'wf-node',
        isRegion ? 'wf-node-region' : 'wf-node-leaf',
        isRunning ? 'km-sheen-host ah-glass-elevated' : '',
        isPassed ? 'wf-node-passed' : '',
        data.invalid ? 'wf-node-invalid' : '',
        data.selectedNode ? 'wf-node-selected' : '',
      ].filter(Boolean).join(' ')}
      data-kind={nodeKind(block)}
      style={ports.length>1?{minHeight:ports.length*32+24}:undefined}
      data-state={data.state ?? 'idle'}
      onPointerMove={spotlight.onPointerMove}
      onPointerLeave={spotlight.onPointerLeave}
    >
      {isRunning && <span className="km-sheen-beam" aria-hidden="true" />}
      <Handle className="wf-handle wf-handle-target" type="target" position={Position.Left} />

      <div className="wf-node-head">
        <span className="wf-node-icon" data-kind={nodeKind(block)} aria-hidden="true">
          <Icon size={13} />
        </span>
        <span className="wf-node-kind" title={data.description || friendlyKindName(nodeKind(block),data.L)}>{data.title || friendlyKindName(nodeKind(block), data.L)}</span>
        {data.invalid ? (
          <span className="gate-risk-badge is-denied" title={data.diagnostic}>
            <X size={11} aria-hidden="true" />
            <span>{data.L('Issue', '需修正')}</span>
          </span>
        ) : stateLabel ? (
          <span
            className={`gate-risk-badge ${
              isPassed ? 'is-approved' : data.state === 'failed' ? 'is-denied' : ''
            }`}
          >
            {isWaiting ? (
              <i className="ah-approval-beacon" aria-hidden="true" />
            ) : isPassed ? (
              <Check size={11} aria-hidden="true" />
            ) : null}
            <span>{stateLabel}</span>
          </span>
        ) : null}
      </div>

      {(data.onOpenAddPicker || data.canMoveUp || data.canMoveDown || (!data.isRoot && data.onDelete)) && (
        <div className="wf-node-actions nodrag nopan">
          {data.canMoveUp && data.onMove && (
            <GlassTooltip text={data.L('Move up', '上移')} pos="top">
              <button
                type="button"
                className="wf-node-mini-btn nodrag nopan"
                aria-label={data.L('Move up', '上移')}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation()
                  data.onMove!(block.id, 'up')
                }}
              >
                <ArrowUp size={11} />
              </button>
            </GlassTooltip>
          )}
          {data.canMoveDown && data.onMove && (
            <GlassTooltip text={data.L('Move down', '下移')} pos="top">
              <button
                type="button"
                className="wf-node-mini-btn nodrag nopan"
                aria-label={data.L('Move down', '下移')}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation()
                  data.onMove!(block.id, 'down')
                }}
              >
                <ArrowDown size={11} />
              </button>
            </GlassTooltip>
          )}
          {data.onOpenAddPicker && (
            <GlassTooltip text={data.L('Insert step below', '在下方插入步骤')} pos="top">
              <button
                type="button"
                className="wf-node-mini-btn nodrag nopan"
                aria-label={data.L('Insert step below', '在下方插入步骤')}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation()
                  data.onOpenAddPicker!({afterNodeId: block.id})
                }}
              >
                <Plus size={11} />
              </button>
            </GlassTooltip>
          )}
          {!data.isRoot && data.onDelete && (
            <GlassTooltip text={data.L('Remove step', '移除节点')} pos="top">
              <button
                type="button"
                className="wf-node-mini-btn wf-node-mini-danger nodrag nopan"
                aria-label={data.L('Remove step', '移除节点')}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation()
                  data.onDelete!(block.id)
                }}
              >
                <Trash2 size={11} />
              </button>
            </GlassTooltip>
          )}
        </div>
      )}

      {ports.map((port, idx) => {
        const left = `${((idx + 1) / (ports.length + 1)) * 100}%`
        return (
          <div key={port.id}>
            {ports.length > 1 && port.label && (
              <span className="wf-port-tag-tb" style={{top:left}}>
                {friendlyEdgeLabel(port.label, data.L) ?? port.label}
              </span>
            )}
            <Handle
              id={port.id}
              type="source"
              onClick={e=>{e.stopPropagation();data.onOpenAddPicker?.({afterNodeId:block.id,sourcePort:port.id})}}
              position={Position.Right}
              className="wf-handle wf-handle-source"
              style={{top:left}}
            />
          </div>
        )
      })}
    </div>
  )
}

function FlowEdgeLine({id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, selected}: EdgeProps<VisualEdge>) {
  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition: sourcePosition ?? Position.Right,
    targetPosition: targetPosition ?? Position.Left,

  })
  const invalid = !!data?.invalid
  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        className={[
          'wf-edge-path',
          invalid ? 'wf-edge-invalid' : '',
          selected ? 'wf-edge-selected' : '',
        ].filter(Boolean).join(' ')}
      />
      <EdgeLabelRenderer>
        <div
          className="wf-edge-overlay nodrag nopan"
          data-id={id}
          style={{
            transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
          }}
        >
          {(data?.label || invalid) && (
            <div
              className={`wf-edge-label ${invalid ? 'is-invalid' : ''} ${selected ? 'is-selected' : ''}`}
              title={data?.diagnostic}
            >
              {invalid ? (data?.diagnostic ?? data?.label ?? 'Invalid edge') : data?.label}
            </div>
          )}
          {data?.onAddOnEdge && (
            <GlassTooltip text={data.L ? data.L('Insert step here', '在此处插入步骤') : '+'} pos="top">
              <button
                type="button"
                className="wf-edge-add-btn nodrag nopan"
                aria-label={data.L ? data.L('Insert step here', '在此处插入步骤') : 'Insert step'}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation()
                  data.onAddOnEdge!(id)
                }}
              >
                <Plus size={12} />
              </button>
            </GlassTooltip>
          )}
        </div>
      </EdgeLabelRenderer>
    </>
  )
}

const nodeTypes = {
  step: StepNodeCard,
  start: StartNodeCard,
  end: EndNodeCard,
  merge: MergeNodeCard,
}
const edgeTypes = {flow: FlowEdgeLine}

export type CanvasTool = {kind:'skill'|'tool'|'mcp';name:string;id:string}
interface InnerCanvasProps {
  loadTools: () => Promise<CanvasTool[]>

  document: FlowDocument
  nodes: CanvasNode[]
  edges: CanvasEdge[]
  selectedNodeId: string
  selectedEdgeId: string
  diagnostics: FlowCompileDiagnostic[]
  states: Record<string, string>
  onNodesEdgesChange: (nodes: CanvasNode[], edges: CanvasEdge[]) => void
  onSelectNode: (id: string) => void
  onSelectEdge: (id: string) => void
  onInsertStepType: (type: StepKind, options: {sourcePort?:string; edgeId?: string; afterNodeId?: string; position?: {x: number; y: number}; tool?: CanvasTool}) => void
  onDeleteNode: (id: string) => void
  onMoveStep: (id: string, dir: 'up' | 'down') => void
  onNotesChange: (notes: NonNullable<NonNullable<FlowDocument['meta']>['notes']>) => void
  annotations?: {
    active: boolean
    close: () => void
    busy: boolean
    submit: (items: WorkflowAnnotation[]) => Promise<void>
  }
  L: Labels
}

function FlowCanvasInner({
  loadTools,
  document,
  nodes,
  edges,
  selectedNodeId,
  selectedEdgeId,
  diagnostics,
  states,
  onNodesEdgesChange,
  onSelectNode,
  onSelectEdge,
  onInsertStepType,
  onDeleteNode,
  onMoveStep,
  onNotesChange,
  annotations,
  L,
}: InnerCanvasProps) {
  const canvas = useRef<HTMLDivElement>(null)
  const {screenToFlowPosition, fitView} = useReactFlow()
  const updateNodeInternals = useUpdateNodeInternals()
  const viewportSize = useStore(s => s.width && s.height ? s.width+'x'+s.height : '')
  const priorSize = useRef('')
  const fitAfterLayout = useRef(false)
  useEffect(() => {
    if (!viewportSize) return
    if (fitAfterLayout.current || (priorSize.current && priorSize.current !== viewportSize)) {
      fitAfterLayout.current = false
      void fitView(canvasFit)
    }
    priorSize.current = viewportSize
  }, [viewportSize, nodes, fitView])
  const [measuredMap, setMeasuredMap] = useState<Record<string, {width?: number; height?: number}>>({})
  const [pickerTab,setPickerTab] = useState<'nodes'|'tools'>('nodes')
  const [tools,setTools] = useState<CanvasTool[]>([])
  const [catalogStatus,setCatalogStatus] = useState('')
  const [stepQuery, setStepQuery] = useState('')
  const [menuPoint,setMenuPoint]=useState({x:8,y:8})
  const locateMenu=(clientX:number,clientY:number,shell:Element)=>{
    const rect=shell.getBoundingClientRect()
    setMenuPoint({x:Math.max(6,Math.min(clientX-rect.left+8,rect.width-382)),y:Math.max(6,Math.min(clientY-rect.top-20,rect.height-Math.min(500,rect.height-16)-8))})
  }
  const [pickerTarget, setPickerTarget] = useState<{position?:{x:number;y:number};sourcePort?:string; edgeId?: string; afterNodeId?: string} | null>(null)
  const annotating = !!annotations?.active
  useEffect(() => { if (annotating) setPickerTarget(null) }, [annotating])
  const [mode, setMode] = useState<'pointer'|'hand'>('pointer')
  const [issuesOpen, setIssuesOpen] = useState(false)
  const notes = document.meta?.notes ?? {}
  const [focusedNote,setFocusedNote]=useState<string>()
  const [showMiniMap, setShowMiniMap] = useState(true)

  const matchingSteps = STEP_CATALOG.filter(item =>
    [item.type, item.enTitle, item.zhTitle].some(text => text.toLowerCase().includes(stepQuery.trim().toLowerCase()))
  )
  const targets = useMemo(() => new Set(edges.map((e) => e.target)), [edges])
  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes])
  const rootId = document.execution.root.id
  const nodeLabel = (id: string) => {
    if (id === rootId) return L('Workflow start','工作流开始')
    if (id === rootId + ':exit') return L('Output','输出')
    const block = nodeMap.get(id)?.data.block
    return document.meta?.nodeTitles?.[id] ?? (block ? friendlyKindName(nodeKind(block), L) : L('Merge','分支汇合'))
  }
  const inputKeys = useMemo(
    () => Object.keys((document.inputs.properties as Record<string, unknown> | undefined) ?? {}),
    [document.inputs],
  )
  const outputKeys = useMemo(
    () => Object.keys((document.outputs.properties as Record<string, unknown> | undefined) ?? {}),
    [document.outputs],
  )

  const openAddOnEdge = useCallback((edgeId: string) => {
    setStepQuery('')
    setPickerTarget({edgeId})
  }, [])

  const openAddAfterNode = useCallback((anchor: {afterNodeId: string;sourcePort?:string}) => {
    setStepQuery('')
    setPickerTarget({...anchor,sourcePort:anchor.sourcePort??"next"})
  }, [])

  const visualNodes = useMemo<VisualNode[]>(
    () =>
      nodes.map((n) => {
        const block = n.data.block
        const diag = diagnostics.find((d) => d.nodeId === n.id)
        const ports = block ? outputPorts(block) : [{id:'next',label:''}]
        const isStartSequence = block?.id === rootId && block.type === 'sequence'
        const isEndTerminal = !block && n.data.owner === rootId
        const type: VisualNode['type'] = isStartSequence
          ? 'start'
          : isEndTerminal
            ? 'end'
            : !block
              ? 'merge'
              : 'step'
        return {
          ...n,
          type,
          selected: n.id === selectedNodeId,
          ...(measuredMap[n.id] ? {measured: measuredMap[n.id]} : {}),
          data: {
            ...n.data,
            label: block?.id ?? `${n.data.owner}`,
            invalid: !!diag,
            diagnostic: diag?.message,
            title: document.meta?.nodeTitles?.[n.id],
            description: document.meta?.nodeDescriptions?.[n.id],
            state: states[n.id],
            selectedNode: n.id === selectedNodeId,
            isRoot: !!block && !targets.has(n.id),
            isStartSequence,
            isEndTerminal,
            ioKeys: isStartSequence ? inputKeys : isEndTerminal ? outputKeys : undefined,
            canMoveUp: block ? canMoveStepInGraph(nodes, edges, n.id, 'up') : false,
            canMoveDown: block ? canMoveStepInGraph(nodes, edges, n.id, 'down') : false,
            ports,
            onOpenAddPicker: block && !annotating ? openAddAfterNode : undefined,
            onMove: block && !isStartSequence && !annotating ? onMoveStep : undefined,
            onDelete: block && !isStartSequence && !annotating ? onDeleteNode : undefined,
            L,
          },
        }
      }),
    [document.meta?.nodeTitles, document.meta?.nodeDescriptions, nodes, edges, diagnostics, states, selectedNodeId, measuredMap, targets, rootId, inputKeys, outputKeys, openAddAfterNode, onMoveStep, onDeleteNode, annotating, L],
  )
  // React Flow measures node size automatically. Port changes can leave the size
  // untouched, so refresh the handles whenever the rendered port list changes.
  const portLayout = JSON.stringify(visualNodes.map(node => [node.id, node.type, node.data.ports.map(port => port.id)]))
  useEffect(() => {
    if (!viewportSize) return
    const ids = (JSON.parse(portLayout) as [string, string, string[]][]).map(([id]) => id)
    updateNodeInternals(ids)
  }, [portLayout, viewportSize, updateNodeInternals])

  const visualEdges = useMemo<VisualEdge[]>(
    () =>
      edges.map((e) => {
        const diag = diagnostics.find((d) => d.edgeId === e.id)
        const sourceNode = nodeMap.get(e.source)
        const block = sourceNode?.data.block
        let label: string | undefined
        if (block && (childLists(block).length > 0 || block.type==='branch' || block.type==='llm' && block.variant==='classifier') && e.sourceHandle !== undefined && e.sourceHandle !== 'next') {
          const labels = getHandleLabels(block)
          label = friendlyEdgeLabel(labels[Number(e.sourceHandle)], L)
        }
        return {
          ...e,
          type: 'flow',
          selected: e.id === selectedEdgeId,
          data: {
            label,
            invalid: !!diag,
            diagnostic: diag?.message,
            selectedEdge: e.id === selectedEdgeId,
            onAddOnEdge: annotating ? undefined : openAddOnEdge,
            L,
          },
        }
      }),
    [edges, diagnostics, nodeMap, selectedEdgeId, openAddOnEdge, annotating, L],
  )

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault()
      const type = event.dataTransfer.getData('application/x-roppo-node') as FlowBlock['type']
      if (!type) return
      const pos = screenToFlowPosition({x: event.clientX, y: event.clientY})
      onInsertStepType(type, selectedEdgeId ? {edgeId: selectedEdgeId} : {position: pos})
    },
    [screenToFlowPosition, onInsertStepType, selectedEdgeId],
  )

  const toCanvasNodes = (next: VisualNode[]): CanvasNode[] =>
    next.map(({id, position, data}) => ({
      id,
      position,
      data: data.block ? {block: data.block} : {owner: data.owner},
    }))

  return (
    <div className="wf-canvas-shell">
    <div ref={canvas} className="wf-canvas-viewport" onPointerDownCapture={e=>{if(!annotating&&!(e.target as Element).closest('.wf-step-picker'))locateMenu(e.clientX,e.clientY,e.currentTarget)}} onDragOver={(e) => e.preventDefault()} onDrop={annotating ? undefined : handleDrop}>
      {diagnostics.length > 0 && (
        <div className="wf-canvas-overlay-bar">
          <button
            type="button"
            className="lg-pill-btn wf-diag-pill"
            aria-expanded={issuesOpen}
            onClick={() => setIssuesOpen(!issuesOpen)}
          >
            <ShieldAlert size={13} />
            <span>
              {diagnostics.length} {L('flow issues need attention', '处步骤配置待完善')}
            </span>
          </button>
          {issuesOpen && <div className="wf-checklist">{diagnostics.map((issue,index) =>
            <button key={index} className="wf-diag-item" onClick={() => {
              if (issue.edgeId) onSelectEdge(issue.edgeId)
              else if (issue.nodeId) onSelectNode(issue.nodeId)
              const target = nodes.find(n => n.id === issue.nodeId)
              if (target) void fitView({nodes:[target], maxZoom:1, duration:180})
            }}>{issue.nodeId ?? issue.field} {issue.message}</button>
          )}</div>}
        </div>
      )}

      {pickerTarget && (
        <div className="wf-step-picker-backdrop" onClick={() => setPickerTarget(null)}>
          <div style={{left:menuPoint.x,top:menuPoint.y}} className="lg-glass ah-glass-elevated wf-step-picker" role="dialog" aria-label={L('Choose step type', '添加流程步骤')} onClick={(e) => e.stopPropagation()}>
            <div className="wf-card-row">
              <strong>{L('Add step to workflow', '选择要添加的步骤')}</strong>
              <button type="button" className="wf-node-mini-btn" aria-label={L('Close', '关闭')} onClick={() => setPickerTarget(null)}>
                <X size={13} />
              </button>
            </div>
            <nav className="wf-btn-row">
              <button className="lg-pill-btn" aria-pressed={pickerTab === 'nodes'} onClick={()=>setPickerTab('nodes')}>{L('Nodes','节点')}</button>
              <button className="lg-pill-btn" aria-pressed={pickerTab === 'tools'} onClick={async()=>{
                setPickerTab('tools')
                setCatalogStatus(L('Loading…','正在读取工具…'))
                try {setTools(await loadTools()); setCatalogStatus('')} catch (err) {setCatalogStatus(String(err))}
              }}>{L('Tools','工具')}</button>
            </nav>
            <TextField type="search" autoFocus label={L('Search steps', '搜索步骤')} placeholder={L('Search steps', '搜索步骤')} value={stepQuery} onChange={e => setStepQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') setPickerTarget(null) }} />
            {pickerTab === 'tools' && <>
              {catalogStatus && <p role="status">{catalogStatus}</p>}
              {(['skill','mcp','tool'] as const).map(kind => {
                const items=tools.filter(t=>t.kind===kind && (t.name+' '+t.id).toLowerCase().includes(stepQuery.toLowerCase()))
                return <section key={kind} className="wf-picker-group"><strong>{kind==='skill'?'Skills':kind==='mcp'?'MCP':L('Tools','工具')}</strong>
                  {items.map(t=><button className="wf-picker-item" key={t.id+':'+t.name} onClick={()=>{
                    onInsertStepType(t.kind==='skill'?'llm':'tool',{...pickerTarget,tool:t})
                    setPickerTarget(null)
                  }}>{t.name}</button>)}
                  {!items.length && !catalogStatus && <small>{L('No matching tools','没有匹配的可用工具')}</small>}
                </section>
              })}
            </>}
            {pickerTab === 'nodes' && <>
            {!matchingSteps.length && <span role="status">{L('No matching steps', '没有匹配的步骤')}</span>}
            {nodeGroups.filter(([group]) => matchingSteps.some(item => item.group === group)).map(([groupKey,groupTitle]) => (
              <div key={groupKey} className="wf-picker-group">
                <div className="wf-kicker">
                  {L(groupKey,groupTitle)}
                </div>
                <div className="wf-picker-grid">
                  {matchingSteps.filter((s) => s.group === groupKey).map((item) => {
                    const Icon = kindIcon(item.type)
                    return (
                      <button
                        key={item.type}
                        type="button"
                        className="wf-picker-item"
                        onClick={() => {
                          onInsertStepType(item.type, pickerTarget)
                          setPickerTarget(null)
                        }}
                      >
                        <span className="wf-node-icon" data-kind={item.type}>
                          <Icon size={14} />
                        </span>
                        <div>
                          <strong>{L(item.enTitle, item.zhTitle)}</strong>
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>
            ))}
            </>}
          </div>
        </div>
      )}

      <ReactFlow<VisualNode, VisualEdge>
        nodes={visualNodes}
        edges={visualEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView
        minZoom={0.01}
        fitViewOptions={canvasFit}
        panOnScroll={mode === 'pointer'}
        zoomOnScroll={mode === 'hand'}
        panOnDrag={annotations?.active || mode === 'hand' ? true : [1,2]}
        selectionOnDrag={!annotations?.active && mode === 'pointer'}
        nodesDraggable={!annotations?.active && mode === 'pointer'}
        nodesConnectable={!annotations?.active && mode === 'pointer'}
        elementsSelectable={!annotations?.active && mode === 'pointer'}
        edgesReconnectable={!annotations?.active}
        deleteKeyCode={!annotations?.active && mode === 'pointer' ? ['Backspace', 'Delete'] : null}
        onReconnect={(old, connection) => {
          const handle = connection.sourceHandle ?? 'next'
          const rest = edges.filter(e => e.id !== old.id)
          onNodesEdgesChange(nodes,[...rest,{id:[connection.source,handle,connection.target].join(':'),source:connection.source,target:connection.target,sourceHandle:handle}])
        }}
        onPaneClick={() => {
          if (annotations?.active) return
          onSelectNode('')
          onSelectEdge('')
          setPickerTarget(null)
        }}
        onNodeClick={(_, n) => {
          if (annotations?.active) return
          onSelectEdge('')
          if (n.data.isEndTerminal || n.data.block) {
            onSelectNode(n.id)
          }
        }}
        onEdgeClick={(_, e) => {
          if (annotations?.active) return
          onSelectNode('')
          onSelectEdge(e.id)
        }}
        onNodesChange={(changes) => {
          const dimChanges = changes.filter(
            (c): c is {type: 'dimensions'; id: string; dimensions?: {width: number; height: number}} =>
              c.type === 'dimensions' && !!c.dimensions,
          )
          if (dimChanges.length) {
            setMeasuredMap((prev) => {
              let changed = false
              const next = {...prev}
              for (const c of dimChanges) {
                if (
                  next[c.id]?.width !== c.dimensions?.width ||
                  next[c.id]?.height !== c.dimensions?.height
                ) {
                  next[c.id] = {width: c.dimensions!.width, height: c.dimensions!.height}
                  changed = true
                }
              }
              return changed ? next : prev
            })
          }
          const removedIds = changes
            .filter((c): c is {type: 'remove'; id: string} => c.type === 'remove')
            .map((c) => c.id)
          if (removedIds.length) {
            for (const id of removedIds) {
              if (!id.endsWith(':exit') && id !== rootId) onDeleteNode(id)
            }
          }
          const graphChanges = changes.filter(
            (c) => c.type !== 'remove' && c.type !== 'dimensions' && c.type !== 'select',
          )
          if (!graphChanges.length) return
          const next = applyNodeChanges(graphChanges, visualNodes)
          onNodesEdgesChange(toCanvasNodes(next), edges)
        }}
        onEdgesChange={(changes) => {
          const graphChanges = changes.filter((c) => c.type !== 'select')
          if (!graphChanges.length) return
          const next = applyEdgeChanges(graphChanges, visualEdges)
          onNodesEdgesChange(
            nodes,
            next.map((e) => ({
              id: e.id,
              source: e.source,
              target: e.target,
              sourceHandle: e.sourceHandle ?? undefined,
            })),
          )
        }}
        isValidConnection={connection=>{
          if(connection.source===connection.target || edges.some(edge=>edge.source===connection.source&&edge.target===connection.target&&edge.sourceHandle===connection.sourceHandle))return false
          const pending=[connection.target],seen=new Set<string>()
          while(pending.length){
            const id=pending.pop()!
            if(id===connection.source)return false
            if(seen.has(id))continue
            seen.add(id)
            pending.push(...edges.filter(edge=>edge.source===id).map(edge=>edge.target))
          }
          return true
        }}
        onPaneContextMenu={e=>{
          e.preventDefault()
          if (annotations?.active) return
          setStepQuery('')
          setPickerTarget({position:screenToFlowPosition({x:e.clientX,y:e.clientY})})
        }}
        onConnectEnd={(event,state)=>{
          if(state.toNode||state.fromHandle?.type!=='source'||!(event.target instanceof Element)||!event.target.closest('.react-flow__pane'))return
          const point='changedTouches' in event?event.changedTouches[0]!:event
          locateMenu(point.clientX,point.clientY,event.target.closest('.wf-canvas-shell')!)
          setStepQuery('')
          setPickerTarget({afterNodeId:state.fromHandle.nodeId,sourcePort:state.fromHandle.id??'next',position:screenToFlowPosition({x:point.clientX,y:point.clientY})})
        }}
        onConnect={(connection) => {
          const handle = connection.sourceHandle ?? 'next'
          const filtered = edges
          onNodesEdgesChange(nodes, [
            ...filtered,
            {
              id: `${connection.source}:${handle}:${connection.target}`,
              source: connection.source,
              target: connection.target,
              sourceHandle: handle,
            },
          ])
        }}
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="var(--lum-rim-strong)" />
        <ViewportPortal>
          {Object.entries(notes).map(([id,note]) => <CanvasNote key={id} focusOnMount={focusedNote===id} note={note} L={L} editing={!annotations?.active && mode === 'pointer'}
            patch={patch => onNotesChange({...notes,[id]:{...note,...patch}})}
            remove={() => {const remaining = {...notes}; delete remaining[id]; onNotesChange(remaining)}}
            duplicate={() => onNotesChange({...notes,['note_'+crypto.randomUUID()]:{...note,x:note.x+32,y:note.y+32}})} />)}
        </ViewportPortal>
        <Controls showInteractive={false} showFitView={false} />
        {showMiniMap && (
          <MiniMap
            ariaLabel={L('Workflow overview','工作流小地图')}
            nodeBorderRadius={4}
            nodeStrokeWidth={3}
            nodeStrokeColor={n=>n.id===selectedNodeId?'var(--lum-blue)':'transparent'}
            onNodeClick={(_,n)=>{onSelectNode(n.id);void fitView({nodes:[n],maxZoom:1,duration:180})}}
            pannable
            zoomable
            nodeColor={(n) => {
              const state = (n.data as StepNodeData | undefined)?.state
              if (state === 'passed') return 'var(--lum-emerald)'
              if (state === 'failed' || (n.data as StepNodeData | undefined)?.invalid) return 'var(--lum-rose)'
              if (state === 'waiting_approval') return 'var(--lum-amber)'
              return 'var(--lum-ink-tertiary)'
            }}
          />
        )}
      </ReactFlow>

      {annotations && <CanvasAnnotations key={document.id} canvas={canvas} {...annotations} L={L}
        label={target => {
          if (target.kind === 'node') return nodeLabel(target.id)
          const edge = edges.find(edge => edge.id === target.id)
          return edge ? nodeLabel(edge.source) + ' → ' + nodeLabel(edge.target) : L('Connection','连线')
        }} />}
      <div className="wf-bottom-dock wf-tool-rail lg-glass" hidden={annotations?.active}>
        <GlassTooltip text={L('Pointer','指针模式')}><button className="lg-pill-btn" aria-label={L('Pointer','指针模式')} aria-pressed={mode === 'pointer'} onClick={() => setMode('pointer')}><MousePointer2 size={15}/></button></GlassTooltip>
        <GlassTooltip text={L('Pan','手形模式')}><button className="lg-pill-btn" aria-label={L('Pan','手形模式')} aria-pressed={mode === 'hand'} onClick={() => setMode('hand')}><Hand size={15}/></button></GlassTooltip>
        <GlassTooltip text={L('Add note','添加注释')}><button className="lg-pill-btn" aria-label={L('Add note','添加注释')} onClick={e => {
          const rect = e.currentTarget.closest('.wf-canvas-shell')!.getBoundingClientRect()
          const point = screenToFlowPosition({x:rect.left+rect.width/3,y:rect.top+rect.height/3})
          setMode('pointer')
          const id='note_'+crypto.randomUUID()
          setFocusedNote(id)
          onNotesChange({...notes,[id]:{...point,text:''}})
        }}><StickyNote size={15}/></button></GlassTooltip>
        <GlassTooltip text={L('Add step', '添加步骤')}><button aria-label={L('Add step', '添加步骤')}
          type="button"
          className="lg-pill-btn"
          onClick={() => { setStepQuery(''); setPickerTarget(selectedNodeId ? {afterNodeId: selectedNodeId} : {}) }}
        >
          <Plus size={13} />
        </button></GlassTooltip>
        <GlassTooltip text={L('Tidy layout', '整理排版')}><button aria-label={L('Tidy layout', '整理排版')}
          type="button"
          className="lg-pill-btn"
          onClick={() => {
            if (!nodes.length) return
            const arranged = layoutGraphWithDagre(nodes, edges, undefined, true, rootId, measuredMap)
            fitAfterLayout.current = true
            onNodesEdgesChange(arranged, edges)
          }}
        >
          <LayoutGrid size={13} />
        </button></GlassTooltip>
        <GlassTooltip text={L('Fit', '适配')}><button aria-label={L('Fit', '适配')}
          type="button"
          className="lg-pill-btn"
          onClick={() => void fitView({...canvasFit, duration: 240})}
        >
          <Maximize2 size={13} />
        </button></GlassTooltip>
        <GlassTooltip text={L('Overview', '小地图')}><button aria-label={L('Overview', '小地图')}
          type="button"
          className={`lg-pill-btn ${showMiniMap ? 'is-active' : ''}`}
          aria-pressed={showMiniMap}
          onClick={() => setShowMiniMap((v) => !v)}
        >
          <MapIcon size={13} />
        </button></GlassTooltip>
      </div>
    </div>
    </div>
  )
}

export function FlowCanvas(props: InnerCanvasProps) {
  return (
    <ReactFlowProvider>
      <FlowCanvasInner {...props} />
    </ReactFlowProvider>
  )
}
