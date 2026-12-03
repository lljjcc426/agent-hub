import {transforms, transformKind, type StepKind,type Transform} from './transforms.ts'
import {CanvasNote} from './CanvasNote.tsx'
import {TextField} from '../../ui/controls.tsx'
import {useCallback, useMemo, useState, type DragEvent} from 'react'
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
  getSmoothStepPath,
  useReactFlow,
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
  LayoutGrid,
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
import {canMoveStepInGraph, getHandleLabels} from './editor.ts'

export type Labels = (en: string, zh: string) => string

export const STEP_CATALOG: {
  group: 'action' | 'control'
  type: StepKind
  enTitle: string
  zhTitle: string
  enDesc: string
  zhDesc: string
}[] = [
  ...(Object.keys(transforms) as Transform[]).map(type=>({type,group:'action' as const,enTitle:transforms[type].en,zhTitle:transforms[type].zh,enDesc:'',zhDesc:''})),
  {
    group: 'action',
    type: 'llm',
    enTitle: 'AI Step',
    zhTitle: 'AI 推理',
    enDesc: 'Summarize, extract JSON, or classify using a model.',
    zhDesc: '调用大模型分析理解、提取结构或生成内容',
  },
  {
    group: 'action',
    type: 'code',
    enTitle: 'Script Compute',
    zhTitle: '脚本处理',
    enDesc: 'Run deterministic JS expressions to transform data.',
    zhDesc: '运行隔离 JS 脚本做精确计算、过滤或格式转换',
  },
  {
    group: 'action',
    type: 'tool',
    enTitle: 'Tool Call',
    zhTitle: '工具调用',
    enDesc: 'Invoke a workspace or connector tool cleanly.',
    zhDesc: '读取文件、查询状态或执行已连接的外部工具',
  },
  {
    group: 'action',
    type: 'approval',
    enTitle: 'Human Approval',
    zhTitle: '人工审批',
    enDesc: 'Pause and ask a person before sensitive actions.',
    zhDesc: '执行高风险写入前暂停，弹出审批卡片确认',
  },
  {
    group: 'control',
    type: 'branch',
    enTitle: 'Condition Branch',
    zhTitle: '条件分支',
    enDesc: 'Route execution down different paths by rule.',
    zhDesc: '根据上游字段值动态走不同处理路径',
  },
  {
    group: 'control',
    type: 'forEach',
    enTitle: 'Loop Each',
    zhTitle: '循环批处理',
    enDesc: 'Repeat a subflow over an upstream array.',
    zhDesc: '遍历上游数组，逐项批量执行同一子步骤',
  },
  {
    group: 'control',
    type: 'parallel',
    enTitle: 'Parallel Lanes',
    zhTitle: '并行分支',
    enDesc: 'Run independent paths concurrently and join.',
    zhDesc: '多条分支同时并发执行并汇总结果',
  },
  {
    group: 'control',
    type: 'tryCatch',
    enTitle: 'Error Fallback',
    zhTitle: '异常兜底',
    enDesc: 'Recover gracefully when a step fails.',
    zhDesc: '捕获执行异常并自动切换备用处理流程',
  },
]

export function friendlyKindName(type: StepKind, L: Labels): string {
  const item = STEP_CATALOG.find((x) => x.type === type)
  if (item) return L(item.enTitle, item.zhTitle)
  return type === 'sequence' ? L('Subflow', '顺序流程') : type
}

type StepNodeData = CanvasNode['data'] & {
  state?: string
  invalid: boolean
  diagnostic?: string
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
  onOpenAddPicker?: (anchor: {afterNodeId: string}) => void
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

function kindIcon(type?: StepKind) {
  switch (type) {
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

function summarizeBlockHuman(block: FlowBlock, L: Labels): string {
  switch (block.type) {
    case 'tool':
      return block.toolName ? `${L('Tool', '工具')}: ${block.toolName}` : L('Select a tool in config panel', '请在右侧配置调用工具')
    case 'llm': {
      const text = (block.promptTemplate || block.instructions || '').trim()
      return text.length > 56 ? `${text.slice(0, 56)}…` : text || L('Configured model step', '模型推理节点')
    }
    case 'code': {
      const preset=transformKind(block)
      if(preset) return String(block.inputBindings[transforms[preset].field] ?? '')
      const compact = block.source
        .split('\n')
        .map((s) => s.trim())
        .filter((s) => s && !s.startsWith('//'))
        .join(' ')
      if (!compact) return L('Empty script', '空脚本')
      return compact.length > 58 ? `${compact.slice(0, 58)}…` : compact
    }
    case 'approval':
      return block.summaryTemplate || (block.riskLevel === 'high' ? L('High-risk gate', '需高级别确认后继续') : L('Wait for user confirmation', '等待人工确认后继续'))
    case 'forEach':
      return `${L('Iterate', '遍历')} ${block.collectionRef.replace('$.', '')} (≤${block.maxIterations})`
    case 'branch':
      return `${block.cases.length} ${L('condition paths', '个判断条件')}${block.default ? L(' + fallback', ' + 默认兜底') : ''}`
    case 'parallel':
      return `${block.branches.length} ${L('concurrent branches', '条并行支路')}`
    case 'tryCatch':
      return block.finally ? L('Try / Catch / Finally', '正常尝试 · 异常兜底 · 收尾') : L('Try / Catch fallback', '正常执行 · 异常兜底')
    case 'sequence':
      return `${block.steps.length} ${L('steps', '个步骤')}`
  }
}

function formatInputChips(block: FlowBlock, L: Labels): string[] {
  if (!('inputBindings' in block) || !block.inputBindings || typeof block.inputBindings !== 'object') return []
  return Object.entries(block.inputBindings).slice(0, 2).map(([k, v]) => {
    const ref = v && typeof v === 'object' && '$ref' in v ? String((v as {$ref: string}).$ref) : undefined
    if (!ref) return `${k}`
    const shortRef = ref.replace(/^\$\.inputs\./, L('in.', '输入.')).replace(/^\$\.steps\./, '').replace(/\.output\.?/, '.')
    return `${k} ← ${shortRef}`
  })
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
  const keys = data.ioKeys ?? []
  return (
    <div
      className={`lg-glass wf-terminal-node wf-start-node ${data.selectedNode ? 'wf-node-selected' : ''}`}
      data-kind="start"
    >
      <div className="wf-terminal-icon">
        <Play size={13} />
      </div>
      <div className="wf-terminal-meta">
        <strong>{data.L('Start & Inputs', '开始 · 输入参数')}</strong>
        <span>
          {keys.length > 0 ? keys.slice(0, 3).join(', ') + (keys.length > 3 ? ` +${keys.length - 3}` : '') : data.L('No input params', '无入参要求 · 直接触发')}
        </span>
      </div>
      {data.ports.map((port, idx) => {
        const left = `${((idx + 1) / (data.ports.length + 1)) * 100}%`
        return (
          <Handle
            key={port.id}
            id={port.id}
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
  const keys = data.ioKeys ?? []
  return (
    <div className={`lg-glass wf-terminal-node wf-end-node ${data.selectedNode ? 'wf-node-selected' : ''}`} data-kind="end">
      <Handle className="wf-handle wf-handle-target" type="target" position={Position.Left} />
      <div className="wf-terminal-icon wf-terminal-icon-end">
        <Flag size={13} />
      </div>
      <div className="wf-terminal-meta">
        <strong>{data.L('End & Output', '结束 · 输出结果')}</strong>
        <span>{keys.length > 0 ? keys.slice(0, 3).join(', ') : data.L('Return final result', '输出执行结果')}</span>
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
  const Icon = kindIcon(block.type)
  const isRunning = data.state === 'running'
  const isPassed = data.state === 'passed'
  const isWaiting = data.state === 'waiting_approval' || data.state === 'paused'
  const isRegion = childLists(block).length > 0
  const stateLabel = stateBadgeText(data.state, data.L)
  const ports = data.ports.length ? data.ports : [{id: 'next', label: ''}]
  const ioChips = formatInputChips(block, data.L)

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
      data-kind={block.type}
      data-state={data.state ?? 'idle'}
      onPointerMove={spotlight.onPointerMove}
      onPointerLeave={spotlight.onPointerLeave}
    >
      {isRunning && <span className="km-sheen-beam" aria-hidden="true" />}
      <Handle className="wf-handle wf-handle-target" type="target" position={Position.Left} />

      <div className="wf-node-head">
        <span className="wf-node-icon" data-kind={block.type} aria-hidden="true">
          <Icon size={13} />
        </span>
        <span className="wf-node-kind">{friendlyKindName(transformKind(block) ?? block.type, data.L)}</span>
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
        ) : (
          <code className="wf-node-id-chip">{block.id}</code>
        )}
      </div>

      <div className="wf-node-summary">{data.description || summarizeBlockHuman(block, data.L)}</div>

      {ioChips.length > 0 && (
        <div className="wf-node-io-chips">
          {ioChips.map((chip) => (
            <span key={chip}>{chip}</span>
          ))}
        </div>
      )}

      {data.diagnostic && (
        <div className="wf-node-diag" title={data.diagnostic}>
          <ShieldAlert size={11} aria-hidden="true" />
          <span>{data.diagnostic}</span>
        </div>
      )}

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
  const [edgePath, labelX, labelY] = getSmoothStepPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition: sourcePosition ?? Position.Right,
    targetPosition: targetPosition ?? Position.Left,
    borderRadius: 14,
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
  onInsertStepType: (type: StepKind, options: {edgeId?: string; afterNodeId?: string; position?: {x: number; y: number}; tool?: CanvasTool}) => void
  onDeleteNode: (id: string) => void
  onMoveStep: (id: string, dir: 'up' | 'down') => void
  onNotesChange: (notes: NonNullable<NonNullable<FlowDocument['meta']>['notes']>) => void
  onAutoLayout: () => void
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
  onAutoLayout,
  L,
}: InnerCanvasProps) {
  const {screenToFlowPosition, fitView} = useReactFlow()
  const [measuredMap, setMeasuredMap] = useState<Record<string, {width?: number; height?: number}>>({})
  const [pickerTab,setPickerTab] = useState<'nodes'|'tools'>('nodes')
  const [tools,setTools] = useState<CanvasTool[]>([])
  const [catalogStatus,setCatalogStatus] = useState('')
  const [stepQuery, setStepQuery] = useState('')
  const [pickerTarget, setPickerTarget] = useState<{edgeId?: string; afterNodeId?: string} | null>(null)
  const [mode, setMode] = useState<'pointer'|'hand'>('pointer')
  const [issuesOpen, setIssuesOpen] = useState(false)
  const notes = document.meta?.notes ?? {}
  const [showMiniMap, setShowMiniMap] = useState(true)

  const matchingSteps = STEP_CATALOG.filter(item =>
    [item.type, item.enTitle, item.zhTitle].some(text => text.toLowerCase().includes(stepQuery.trim().toLowerCase()))
  )
  const targets = useMemo(() => new Set(edges.map((e) => e.target)), [edges])
  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes])
  const rootId = document.execution.root.id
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

  const openAddAfterNode = useCallback((anchor: {afterNodeId: string}) => {
    setStepQuery('')
    setPickerTarget({afterNodeId: anchor.afterNodeId})
  }, [])

  const visualNodes = useMemo<VisualNode[]>(
    () =>
      nodes.map((n) => {
        const block = n.data.block
        const diag = diagnostics.find((d) => d.nodeId === n.id)
        const labels = block ? getHandleLabels(block) : []
        const ports = labels.length
          ? block && childLists(block).length > 0
            ? labels.map((label, i) => ({id: String(i), label}))
            : [{id: 'next', label: labels[0] ?? 'next'}]
          : [{id: 'next', label: ''}]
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
            onOpenAddPicker: block && !isStartSequence ? openAddAfterNode : undefined,
            onMove: block && !isStartSequence ? onMoveStep : undefined,
            onDelete: block && !isStartSequence ? onDeleteNode : undefined,
            L,
          },
        }
      }),
    [document.meta?.nodeDescriptions, nodes, edges, diagnostics, states, selectedNodeId, measuredMap, targets, rootId, inputKeys, outputKeys, openAddAfterNode, onMoveStep, onDeleteNode, L],
  )

  const visualEdges = useMemo<VisualEdge[]>(
    () =>
      edges.map((e) => {
        const diag = diagnostics.find((d) => d.edgeId === e.id)
        const sourceNode = nodeMap.get(e.source)
        const block = sourceNode?.data.block
        let label: string | undefined
        if (block && childLists(block).length > 0 && e.sourceHandle !== undefined && e.sourceHandle !== 'next') {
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
            onAddOnEdge: openAddOnEdge,
            L,
          },
        }
      }),
    [edges, diagnostics, nodeMap, selectedEdgeId, openAddOnEdge, L],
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
    <div className="wf-canvas-shell" onDragOver={(e) => e.preventDefault()} onDrop={handleDrop}>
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
          <div className="lg-glass ah-glass-elevated wf-step-picker" role="dialog" aria-label={L('Choose step type', '添加流程步骤')} onClick={(e) => e.stopPropagation()}>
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
            {(['action', 'control'] as const).filter(group => matchingSteps.some(item => item.group === group)).map((groupKey) => (
              <div key={groupKey} className="wf-picker-group">
                <div className="wf-kicker">
                  {groupKey === 'action' ? L('Actions', '执行动作') : L('Flow Control', '流程控制')}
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
                          <span>{L(item.enDesc, item.zhDesc)}</span>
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
        fitViewOptions={{padding: 0.22}}
        panOnScroll={mode === 'pointer'}
        zoomOnScroll={mode === 'hand'}
        panOnDrag={mode === 'hand' ? true : [1,2]}
        selectionOnDrag={mode === 'pointer'}
        nodesDraggable={mode === 'pointer'}
        nodesConnectable={mode === 'pointer'}
        elementsSelectable={mode === 'pointer'}
        deleteKeyCode={mode === 'pointer' ? ['Backspace', 'Delete'] : null}
        onReconnect={(old, connection) => {
          const handle = connection.sourceHandle ?? 'next'
          const rest = edges.filter(e => e.id !== old.id && !(e.source === connection.source && (e.sourceHandle ?? 'next') === handle))
          onNodesEdgesChange(nodes,[...rest,{id:[connection.source,handle,connection.target].join(':'),source:connection.source,target:connection.target,sourceHandle:handle}])
        }}
        onPaneClick={() => {
          onSelectNode('')
          onSelectEdge('')
          setPickerTarget(null)
        }}
        onNodeClick={(_, n) => {
          onSelectEdge('')
          if (n.data.isEndTerminal || n.data.block) {
            onSelectNode(n.id)
          }
        }}
        onEdgeClick={(_, e) => {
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
        onConnect={(connection) => {
          const handle = connection.sourceHandle ?? 'next'
          const filtered = edges.filter((e) => !(e.source === connection.source && (e.sourceHandle ?? 'next') === handle))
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
          {Object.entries(notes).map(([id,note]) => <CanvasNote key={id} note={note} L={L} editing={mode === 'pointer'}
            patch={patch => onNotesChange({...notes,[id]:{...note,...patch}})}
            remove={() => {const remaining = {...notes}; delete remaining[id]; onNotesChange(remaining)}}
            duplicate={() => onNotesChange({...notes,['note_'+crypto.randomUUID()]:{...note,x:note.x+32,y:note.y+32}})} />)}
        </ViewportPortal>
        <Controls showInteractive={false} showFitView={false} />
        {showMiniMap && (
          <MiniMap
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

      <div className="wf-bottom-dock wf-tool-rail lg-glass">
        <GlassTooltip text={L('Pointer','指针模式')}><button className="lg-pill-btn" aria-label={L('Pointer','指针模式')} aria-pressed={mode === 'pointer'} onClick={() => setMode('pointer')}><MousePointer2 size={15}/></button></GlassTooltip>
        <GlassTooltip text={L('Pan','手形模式')}><button className="lg-pill-btn" aria-label={L('Pan','手形模式')} aria-pressed={mode === 'hand'} onClick={() => setMode('hand')}><Hand size={15}/></button></GlassTooltip>
        <GlassTooltip text={L('Add note','添加注释')}><button className="lg-pill-btn" aria-label={L('Add note','添加注释')} onClick={e => {
          const rect = e.currentTarget.closest('.wf-canvas-shell')!.getBoundingClientRect()
          const point = screenToFlowPosition({x:rect.left+rect.width/3,y:rect.top+rect.height/3})
          setMode('pointer')
          onNotesChange({...notes,['note_'+crypto.randomUUID()]:{...point,text:''}})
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
            onAutoLayout()
            requestAnimationFrame(() => void fitView({duration: 240, padding: 0.2}))
          }}
        >
          <LayoutGrid size={13} />
        </button></GlassTooltip>
        <GlassTooltip text={L('Fit', '适配')}><button aria-label={L('Fit', '适配')}
          type="button"
          className="lg-pill-btn"
          onClick={() => void fitView({duration: 240, padding: 0.2})}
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
  )
}

export function FlowCanvas(props: InnerCanvasProps) {
  return (
    <ReactFlowProvider>
      <FlowCanvasInner {...props} />
    </ReactFlowProvider>
  )
}
