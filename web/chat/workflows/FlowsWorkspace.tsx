import {NodeRevision,type NodeProposal} from './NodeRevision.tsx'
import {NodeTrial} from './NodeTrial.tsx'
import {createPortal} from 'react-dom'
import {BranchSettings} from './BranchSettings.tsx'
import {canonicalSemantics, getHandleLabels, outputPorts} from './editor.ts'
import {nodeKind, type StepKind} from './transforms.ts'
import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  GitFork,
  Check,
  ChevronRight,
  Download,
  FileJson,
  X,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react'
import type {FlowBlock, FlowDocument} from '../../../src/flow-contract.ts'
import type {CanvasEdge, CanvasNode} from '../../../src/flow-graph-shared.ts'
import {SelectField, TextField, TextAreaField} from '../../ui/controls.tsx'
import {
  GlassButton,
  GlassIconButton,
  GlassModal,
  JsonTreeInspector,
  GlassTooltip,

} from '../lumina/LuminaPrimitives.tsx'
import {useSpotlight} from '../lumina/use-spotlight.ts'
import * as api from '../../workspace-ui/src/live/api'
import '../lumina/lumina-kit.css'
import {FlowCanvas, kindIcon, STEP_CATALOG, type CanvasTool, friendlyEdgeLabel, friendlyKindName, type Labels} from './FlowCanvas.tsx'
import {CanvasAnnotationIcon, type WorkflowAnnotation} from './CanvasAnnotations.tsx'
import {FlowImportDialog, type BindingChoices, type ImportPreviewPayload} from './FlowImportWizard.tsx'
import {FlowInspector, WorkflowVerifyPanel, type FlowRunDetail} from './FlowInspector.tsx'
import {
  createBlankWorkflow,
  editedFlow,
  initialGraph,
  insertBlockIntoGraph,
  moveStepInGraph,
  newBlock,
  removeNodeFromGraph,
  replaceBlockInGraph,
  safeJsonParse,
} from './editor.ts'
import './workflows.css'

interface FlowSummary {
  description?: string
  id: string
  name: string
  version: string
  status: 'draft' | 'verified'
  bindingState: 'active' | 'unbound'
}

const emptyBindings: BindingChoices = {modelBindings: {}, toolBindings: {}, connectorBindings: {}}

function prefillBindings(preview: ImportPreviewPayload): BindingChoices {
  return {
    modelBindings: Object.fromEntries(
      Object.entries(preview.suggestions.models).flatMap(([slot, list]) => (list[0] ? [[slot, {backendId: list[0]}]] : [])),
    ),
    toolBindings: Object.fromEntries(
      Object.entries(preview.suggestions.tools).flatMap(([slot, list]) => (list[0] ? [[slot, {connection: list[0]}]] : [])),
    ),
    connectorBindings: Object.fromEntries(
      Object.entries(preview.suggestions.connectors).flatMap(([slot, list]) => (list[0] ? [[slot, list[0]]] : [])),
    ),
  }
}

function hasAllDefaultMatches(preview: ImportPreviewPayload): boolean {
  return (
    Object.values(preview.suggestions.models).every((list) => list.length > 0) &&
    Object.values(preview.suggestions.tools).every((list) => list.length > 0) &&
    Object.values(preview.suggestions.connectors).every((list) => list.length > 0)
  )
}

function formatFlowError(cause: unknown, L: Labels): string {
  const obj = cause as {payload?: {code?: unknown;error?:string; diagnostics?: unknown}; message?: string} | null
  const code = typeof obj?.payload?.code === 'string' ? obj.payload.code : obj?.message ?? String(cause)
  const messages: Record<string, [string, string]> = {
    validation_error: ['Check the workflow settings and input values, then try again.', '请检查工作流配置和输入内容后重试。'],
    flow_size_exceeded: ['Workflow file exceeds the 512 KB limit.', '工作流文件超过 512 KB 上限。'],
    flow_depth_exceeded: ['Workflow JSON nesting exceeds depth limit (24).', '工作流 JSON 嵌套深度超过上限 (24)。'],
    flow_invalid_json: ['Valid JSON without comments or trailing commas is required.', '仅支持标准 JSON 格式。'],
    flow_duplicate_key: ['Duplicate keys detected in JSON.', '工作流 JSON 中包含重复键。'],
    flow_digest_mismatch: ['Verification digest does not match this workflow body.', '工作流内容校验摘要不匹配。'],
    flow_compile_failed: ['Workflow graph has configuration errors.', '流程图存在待修正的节点或连线问题。'],
    binding_required: ['Workflow needs capability configuration before running.', '当前工作流引用的模型或工具未完成配置。'],
  }
  const base = messages[code] ? L(...messages[code]) : (obj?.payload?.error??obj?.message??code).replace(/^Error: /,'')
  if (Array.isArray(obj?.payload?.diagnostics) && obj.payload.diagnostics.length) {
    return `${base} — ${obj.payload.diagnostics.map((d: any) => d.message ?? JSON.stringify(d)).join('; ')}`
  }
  return base
}

export default function FlowsWorkspace({
  L,
  selected,
  onBuild,
  embedded = false,
  fresh = false,
  onSaved,
}: {
  L: Labels
  selected?: string
  embedded?: boolean
  fresh?: boolean
  onSaved?: (id: string) => void
  onBuild: (description: string, contextFile?: File) => Promise<void>
}) {
  const spotlight = useSpotlight()

  const [list, setList] = useState<FlowSummary[]>([])
  const [listLoaded, setListLoaded] = useState(false)
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'verified' | 'draft'>('all')

  const [doc, setDoc] = useState<FlowDocument>()
  const [savedEditor, setSavedEditor] = useState('')
  const [confirmExit, setConfirmExit] = useState(false)
  const [baselineSemantics, setBaselineSemantics] = useState<string>('')
  const [graph, setGraph] = useState<{nodes: CanvasNode[]; edges: CanvasEdge[]}>({nodes: [], edges: []})
  const {nodes, edges} = graph
  const [trialNode,setTrialNode]=useState('')
  const [nodeHistory,setNodeHistory]=useState<string|null>(null)
  const [pickedNode, setPickedNode] = useState('')
  const [pickedEdge, setPickedEdge] = useState('')
  const [reportOpen, setReportOpen] = useState(false)

  const [busy, setBusy] = useState(false)
  const [runningVerify, setRunningVerify] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (!error && !notice) return
    const timer = window.setTimeout(() => { setError(''); setNotice('') }, error ? 4500 : 1500)
    return () => window.clearTimeout(timer)
  }, [error, notice])

  const [input, setInput] = useState('{}')
  const [run, setRun] = useState<FlowRunDetail>()
  const [verifyPendingApprovalRunId, setVerifyPendingApprovalRunId] = useState<string | null>(null)

  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const renameCommitLockRef = useRef(false)

  const [deleteTarget, setDeleteTarget] = useState<{id: string; name: string} | null>(null)

  const [importDialogOpen, setImportDialogOpen] = useState(false)
  const [pendingImportId, setPendingImportId] = useState('')
  const [preview, setPreview] = useState<ImportPreviewPayload>()
  const [bindings, setBindings] = useState<BindingChoices>(emptyBindings)

  const [descriptionDraft, setDescriptionDraft] = useState('')
  const [inlineId, setInlineId] = useState<string | null>(null)
  const openCreate = () => {
    setError('')
    setBlankName('')
    setDescriptionDraft('')
  }
  const [blankName, setBlankName] = useState<string | null>(null)
  const [revisionTarget,setRevisionTarget]=useState('')
  const [annotating, setAnnotating] = useState(false)
  const closeAnnotations = useCallback(() => setAnnotating(false), [])
  const [revisionNumber,setRevisionNumber]=useState(0)
  const [buildOpen, setBuildOpen] = useState(false)
  const [nlDescription, setNlDescription] = useState('')
  const [copiedRaw, setCopiedRaw] = useState(false)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const request = useCallback(
    <T,>(path: string, body?: unknown) =>
      body === undefined ? api.request<T>('/api/flows' + path) : api.command<T>('/api/flows' + path, body),
    [],
  )

  const loadTools=useCallback(()=>request<CanvasTool[]>('/catalog/tools'),[request])
  const refreshList = useCallback(async () => {
    const items = await request<FlowSummary[]>('')
    setList(items)
    setListLoaded(true)
    return items
  }, [request])

  const loadDocumentIntoEditor = useCallback((nextDoc: FlowDocument) => {
    const g = initialGraph(nextDoc)
    const positions = Object.fromEntries(g.nodes.map(node => [node.id, node.position]))
    const normalized = {...nextDoc, meta: {...nextDoc.meta, layout: {...nextDoc.meta?.layout, nodes: positions}}}
    setSavedEditor(JSON.stringify({doc:normalized,graph:g}))
    setDoc(normalized)
    setGraph(g)
    setBaselineSemantics(canonicalSemantics(nextDoc))
    setPickedNode('')
    setPickedEdge('')
    setReportOpen(false)
    setRun(undefined)
    setVerifyPendingApprovalRunId(null)
    setRenamingId(null)
    setInlineId(null)
    setError('')
    const defaults=Object.fromEntries(Object.entries(nextDoc.inputs.properties??{}).flatMap(([key,field])=>
      field&&typeof field==='object'&&!Array.isArray(field)&&field.default!==undefined?[[key,field.default]]:[]))
    setInput(JSON.stringify({...defaults,...nextDoc.fixtures.samples[0]?.inputs},null,2))
  }, [])

  const tryAutoActivate = useCallback(
    async (flowDoc: FlowDocument): Promise<{activated: boolean; preview?: ImportPreviewPayload}> => {
      const rawJson = JSON.stringify(flowDoc)
      const p = await request<ImportPreviewPayload>('/import/preview', {raw: rawJson})
      if (!hasAllDefaultMatches(p)) {
        return {activated: false, preview: p}
      }
      await request('/' + encodeURIComponent(flowDoc.id) + '/bind', {
        requestId: crypto.randomUUID(),
        bindings: prefillBindings(p),
      })
      return {activated: true, preview: p}
    },
    [request],
  )

  useEffect(() => {
    let alive = true
    setError('')
    setNotice('')
    void (async () => {
      try {
        if (embedded && fresh && selected) {
          loadDocumentIntoEditor(createBlankWorkflow(selected,L('Untitled workflow','未命名工作流')))
          return
        }
        const items = embedded ? [] : await refreshList()
        if (!alive) return
        if (selected) {
          const loaded = await request<FlowDocument>('/' + encodeURIComponent(selected))
          if (alive) loadDocumentIntoEditor(loaded)
        } else {
          setDoc(undefined)
          if (items.length === 0) setListLoaded(true)
        }
      } catch (e) {
        if (alive) setError(formatFlowError(e, L))
      }
    })()
    return () => {
      alive = false
    }
  }, [selected, refreshList, request, loadDocumentIntoEditor, embedded, fresh])

  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await fn()
    } catch (e) {
      setError(formatFlowError(e, L))
    } finally {
      setBusy(false)
    }
  }

  const validateSource = useCallback(
    (source: string) => api.command<{error?: {message: string; line: number}}>('/api/flows/validate/source', {source}),
    [api],
  )

  const graphState = useMemo(
    () => (doc ? editedFlow(doc, nodes, edges, baselineSemantics) : undefined),
    [doc, nodes, edges, baselineSemantics],
  )

  const currentDoc = graphState?.draftDocument ?? doc
  const submitAnnotations = async (items: WorkflowAnnotation[]) => {
    if (!currentDoc) return
    const context = {
      format: 'roppo-workflow-annotations',
      workflowId: currentDoc.id,
      name: currentDoc.name,
      executionDigest: currentDoc.executionDigest,
      ...((fresh || hasUnsavedChanges) && {canvas: graphState?.document, fresh}),
      annotations: items.map(({number, title, instruction, targets, point, region}) => ({
        number, title, instruction: instruction.trim(), point, region,
        targets,
      })),
    }
    const text = items.filter(item => item.instruction.trim()).map(item => {
      const instruction = item.instruction.trim()
      const label = L(`Location ${item.number}`, `${item.number}号位置`)
      return instruction.startsWith(label) ? instruction : label + L(': ', '，') + instruction
    }).join('\n\n')
    setBusy(true)
    setError('')
    try {
      if (!graphState?.document) throw Error(graphState?.diagnostics[0]?.message ?? L('Invalid canvas', '画布结构有误'))
      const basename = Array.from(currentDoc.name.replace(/[\x00-\x1f\x7f/\\]/g, '-')).slice(0, 110).join('')
      await onBuild(text, new File([JSON.stringify(context)], basename + L('-annotations.json','-修改标注.json'), {type:'application/json'}))
      closeAnnotations()
    } catch (e) {
      setError(formatFlowError(e, L))
      throw e
    } finally {
      setBusy(false)
    }
  }
  const [environmentTools,setEnvironmentTools]=useState<CanvasTool[]>()
  const toolSlots = currentDoc?.requirements.toolSlots
  const checkToolsFor = toolSlots && Object.keys(toolSlots).length ? currentDoc?.id : undefined
  useEffect(()=>{
    setEnvironmentTools(undefined)
    if(!checkToolsFor)return
    let active=true
    loadTools().then(items=>{if(active)setEnvironmentTools(items)},()=>{})
    return ()=>{active=false}
  },[checkToolsFor,loadTools])
  const unavailable = useMemo(()=>{
    if (!environmentTools || !toolSlots) return []
    const byConnection = new Map<string,Set<string>>()
    for (const tool of environmentTools) {
      if (tool.kind==='skill') continue
      const names = byConnection.get(tool.id) ?? new Set<string>()
      names.add(tool.name)
      byConnection.set(tool.id,names)
    }
    const connections = [...byConnection.values()]
    return [...new Set(Object.values(toolSlots)
      .filter(slot=>slot.tools.length && !connections.some(names=>slot.tools.every(name=>names.has(name))))
      .flatMap(slot=>slot.tools))]
  },[environmentTools,toolSlots])
  const selectedBlock = nodes.find((n) => n.id === pickedNode)?.data.block
  useEffect(()=>setTrialNode(''),[pickedNode])
  const pickedStart=pickedNode===currentDoc?.execution.root.id
  const pickedKind=selectedBlock?nodeKind(selectedBlock):'output'
  const PickedIcon=pickedStart?Play:kindIcon(pickedKind)
  const editorSnapshot = useMemo(() => JSON.stringify({doc,graph}), [doc,graph])
  const latestSnapshot = useRef(editorSnapshot)
  const savedSnapshot = useRef(savedEditor)
  useLayoutEffect(() => {
    latestSnapshot.current = editorSnapshot
    savedSnapshot.current = savedEditor
  }, [editorSnapshot, savedEditor])
  const hasUnsavedChanges = !!doc && editorSnapshot !== savedEditor
  const [externalChange, setExternalChange] = useState<'revision' | 'deleted'>()
  useEffect(() => {
    setExternalChange(undefined)
    if (fresh) return
    const controller = new AbortController()
    const signal = controller.signal
    const read = <T,>(path: string) => api.request<T>('/api/flows' + path, {signal})
    let revision: number | undefined
    let retry: number
    async function sync() {
      try {
        const version = await read<{revision: number}>('/revision')
        if (version.revision !== revision) {
          const items = await read<FlowSummary[]>('')
          if (signal.aborted) return
          setList(items)
          setListLoaded(true)
          if (selected) {
            const summary = items.find(item => item.id === selected)
            const base = savedSnapshot.current
            const snapshot = base ? JSON.parse(base) as {doc: FlowDocument; graph: typeof graph} : undefined
            const previous = snapshot?.doc
            if (!summary) {
              setExternalChange('deleted')
              if (latestSnapshot.current === base) {
                setDoc(undefined)
                setSavedEditor('')
              }
            } else {
              const saved = await read<FlowDocument>('/' + encodeURIComponent(selected))
              if (signal.aborted) return
              if (!previous || previous.id !== saved.id || previous.executionDigest !== saved.executionDigest) {
                if (!previous || latestSnapshot.current === savedSnapshot.current) {
                  setExternalChange(undefined)
                  loadDocumentIntoEditor(saved)
                } else {
                  setExternalChange('revision')
                }
              } else {
                setExternalChange(undefined)
                const status = {status: saved.status, name: saved.name, description: saved.description}
                setDoc(current => current?.id === saved.id && current.executionDigest === saved.executionDigest ? {
                  ...current,
                  status: saved.status,
                  name: current.name === previous.name ? saved.name : current.name,
                  description: current.description === previous.description ? saved.description : current.description,
                } : current)
                setSavedEditor(current => {
                  if (!current) return current
                  const prior = JSON.parse(current) as {doc: FlowDocument; graph: typeof graph}
                  return prior.doc.id === saved.id && prior.doc.executionDigest === saved.executionDigest
                    ? JSON.stringify({...prior, doc: {...prior.doc, ...status}}) : current
                })
              }
            }
          }
          revision = version.revision
        }
      } catch {
        // Retry transient reads while this workspace remains open.
      } finally {
        if (!signal.aborted) retry = window.setTimeout(sync, 750)
      }
    }
    void sync()
    return () => { controller.abort(); window.clearTimeout(retry) }
  }, [selected, fresh, loadDocumentIntoEditor])

  function returnToList() {
    setConfirmExit(false)
    setDoc(undefined)
    location.hash = 'workflows'
  }

  const runStates = useMemo(
    () => Object.fromEntries((run?.steps ?? []).map((s) => [s.nodeId, s.state])),
    [run],
  )

  const filteredList = useMemo(
    () =>
      list.filter(
        (item) =>
          (statusFilter === 'all' || item.status === statusFilter) &&
          (item.name.toLowerCase().includes(search.toLowerCase()) ||
            item.id.toLowerCase().includes(search.toLowerCase())),
      ),
    [list, search, statusFilter],
  )

  const startRename = (item: {id:string;name:string}) => {
    renameCommitLockRef.current = false
    setRenamingId(item.id)
    setRenameDraft(item.name)
  }

  const saveMetadata = (id:string, patch:{name?:string;description?:string}) => runAction(async () => {
    if (id !== doc?.id) {
      await request('/' + encodeURIComponent(id) + '/rename', patch)
      setList(items => items.map(item => item.id === id ? {...item,...patch} : item))
    }
    setDoc(current => current?.id === id ? {...current,...patch} : current)
  })

  const commitRename = (item:{id:string;name:string}) => {
    if (renameCommitLockRef.current) return
    renameCommitLockRef.current = true
    setRenamingId(null)
    const name = renameDraft.trim()
    if (name && name !== item.name) void saveMetadata(item.id,{name})
  }

  const nameEditor = (item:{id:string;name:string}) => (
    <form className="wf-inline-rename-form" onSubmit={event=>{event.preventDefault();commitRename(item)}}>
      <input autoFocus aria-label={L('Workflow name','工作流名称')} className="wf-inline-rename-input"
        value={renameDraft} onFocus={event=>event.currentTarget.select()} onChange={event=>setRenameDraft(event.target.value)}
        onBlur={()=>commitRename(item)} onKeyDown={event=>{
          if(event.key==='Escape' && !event.nativeEvent.isComposing){
            renameCommitLockRef.current=true
            setRenamingId(null)
          }
        }} />
    </form>
  )

  const confirmDelete = async () => {
    if (!deleteTarget) return
    const target = deleteTarget
    setDeleteTarget(null)
    await runAction(async () => {
      await request('/' + encodeURIComponent(target.id) + '/delete', {})
      await refreshList()
      if (selected === target.id || doc?.id === target.id) {
        setDoc(undefined)
        location.hash = 'workflows'
      }
    })
  }

  const handleSave = async (): Promise<FlowDocument | undefined> => {
    if (!graphState?.document || externalChange) return undefined
    const saved = await request<FlowDocument>('/save', {raw: JSON.stringify(graphState.document), revision: !fresh})
    if (latestSnapshot.current === editorSnapshot) loadDocumentIntoEditor(saved)
    else setSavedEditor(editorSnapshot)
    const act = await tryAutoActivate(saved)
    await refreshList()
    if (!act.activated && act.preview) {
      setPendingImportId(saved.id)
      setPreview(act.preview)
      setBindings(prefillBindings(act.preview))
      setImportDialogOpen(true)
    } else {
      setNotice(L('Saved', '已保存'))
    }
    if (embedded) onSaved?.(saved.id)
    else if (saved.id !== selected) location.hash = 'workflows/' + saved.id
    return saved
  }

  const handleVerifyRun = async () => {
    if (!currentDoc) return
    const parsed = safeJsonParse(input)
    if (!parsed.ok) {
      setError(parsed.error)
      return
    }
    setReportOpen(true)
    setRunningVerify(true)
    setError('')
    setNotice('')
    try {
      const draft = hasUnsavedChanges ? JSON.stringify(graphState?.document) : undefined
      const res = await request<{verified: boolean; document: FlowDocument; run: FlowRunDetail}>(
        '/' + encodeURIComponent(currentDoc.id) + '/verify',
        {inputs: parsed.value, draft},
      )
      setRun(res.run)
      if (!draft && res.run.state === 'waiting_approval') {
        setVerifyPendingApprovalRunId(res.run.runId)
      } else {
        setVerifyPendingApprovalRunId(null)
      }
      await refreshList()
      if (res.verified) {
        if (!draft) {
          setDoc(curr=>curr && ({...curr,status:res.document.status,executionDigest:res.document.executionDigest}))
          setSavedEditor(JSON.stringify({doc:{...doc,status:res.document.status,executionDigest:res.document.executionDigest},graph}))
        }
        setNotice(L('Workflow verification passed.', '效果验证通过，流程可正常跑通。'))
      }
    } catch (e) {
      setError(formatFlowError(e, L))
    } finally {
      setRunningVerify(false)
    }
  }

  const handleDirectFileImport = async (file: File) => {
    const raw = await file.text()
    const p = await request<ImportPreviewPayload>('/import/preview', {raw})
    if (list.some((item) => item.id === p.document.id)) {
      throw Error(L(`Workflow "${p.document.name}" (${p.document.id}) already exists.`, `工作流「${p.document.name}」已存在。`))
    }
    await request('/import', {raw, requestId: crypto.randomUUID()})
    if (hasAllDefaultMatches(p)) {
      await request('/' + encodeURIComponent(p.document.id) + '/bind', {
        requestId: crypto.randomUUID(),
        bindings: prefillBindings(p),
      })
      await refreshList()
    } else {
      await refreshList()
      setPendingImportId(p.document.id)
      setPreview(p)
      setBindings(prefillBindings(p))
      setImportDialogOpen(true)
    }
  }

  const triggerImportPicker = () => {
    fileInputRef.current?.click()
  }

  const handleExport = async (targetId?: string) => {
    const id = targetId ?? currentDoc?.id
    if (!id) return
    const raw = await request<string>('/' + encodeURIComponent(id) + '/export')
    const url = URL.createObjectURL(new Blob([raw], {type: 'application/json'}))
    const a = document.createElement('a')
    a.href = url
    a.download = `${id}.roppo-workflow.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const handleInsertStep = async (
    type: StepKind,
    options: {sourcePort?:string; edgeId?: string; afterNodeId?: string; position?: {x: number; y: number}; tool?:CanvasTool},
  ) => {
    if (!currentDoc) return
    const block = newBlock(type, currentDoc, nodes)
    if(block.type==='branch'){block.routed=true;block.cases[0]!.when={op:'and',args:[]}}
    if (options.tool) {
      const tool=options.tool
      if (block.type === 'llm') {
        try {
          const skill = await request<{instructions:string}>('/catalog/skill?id='+encodeURIComponent(tool.id))
          block.instructions=skill.instructions
          block.promptTemplate=tool.name
        } catch(err) {setError(formatFlowError(err,L)); return}
      } else if (block.type === 'tool') {
        block.toolName=tool.name
        block.toolSlot=block.id
        setDoc(curr=>curr && ({...curr,requirements:{...curr.requirements,toolSlots:{...curr.requirements.toolSlots,
          [block.id]:{kind:tool.kind==='mcp'?'mcp':'host_tool',tools:[tool.name],mode:'write',description:tool.id}}}}))
      }
      setDoc(curr=>curr && ({...curr,meta:{...curr.meta,nodeDescriptions:{...curr.meta?.nodeDescriptions,[block.id]:tool.name}}}))
    }
    if (block.type === 'llm' && !currentDoc.requirements.modelSlots[block.modelSlot]) {
      setDoc(prev=>prev && ({...prev,requirements:{...prev.requirements,modelSlots:{...prev.requirements.modelSlots,[block.modelSlot]:{tier:'general',capabilities:[]}}}}))
    }
    const inserted = insertBlockIntoGraph(nodes, edges, block, {
      edgeId: options.edgeId,
      sourcePort:options.sourcePort,
      afterNodeId: options.afterNodeId,
      position: options.position,
    })
    setGraph({nodes: inserted.nodes, edges: inserted.edges})
    setPickedNode(inserted.insertedId)
    setPickedEdge('')

  }

  const handleDeleteNode = useCallback((nodeId: string) => {
    setGraph((prev) => {
      const res = removeNodeFromGraph(prev.nodes, prev.edges, nodeId)
      return res.removed ? {nodes: res.nodes, edges: res.edges} : prev
    })
    setPickedNode((curr) => (curr === nodeId ? '' : curr))
  }, [])

  const handleMoveStep = useCallback((nodeId: string, dir: 'up' | 'down') => {
    setGraph((prev) => {
      const res = moveStepInGraph(prev.nodes, prev.edges, nodeId, dir)
      return res.moved ? {nodes: res.nodes, edges: res.edges} : prev
    })
  }, [])

  const showRun = async (r: FlowRunDetail) => {
    const detail = await request<FlowRunDetail>('/runs/' + encodeURIComponent(r.runId))
    setRun(detail)
    setReportOpen(true)
  }

  const handleBuildSubmit = async () => {
    const prompt = nlDescription.trim()
    if (!prompt) return
    await onBuild(prompt)
    setBuildOpen(false)
  }

  const hiddenImportInput = (
    <input
      ref={fileInputRef}
      type="file"
      accept=".json,application/json"
      hidden
      aria-hidden="true"
      tabIndex={-1}
      onChange={(e) => {
        const file = e.currentTarget.files?.[0]
        e.currentTarget.value = ''
        if (file) void runAction(() => handleDirectFileImport(file))
      }}
    />
  )

  const feedback = (error || notice) && createPortal(
    <div className="wf-feedback lg-glass" data-error={!!error}>
      {error ? <ShieldAlert size={15}/> : <Check size={15}/>}
      <span role={error ? 'alert' : 'status'}>{error || notice}</span>
      <button type="button" aria-label={L('Dismiss notification','关闭提示')} onClick={() => { setError(''); setNotice('') }}>
        <X size={14}/>
      </button>
    </div>, document.body)


  // ==================== DIRECTORY VIEW ====================
  const descriptionControl = (item: {id:string; description?:string}) => inlineId === item.id ? (
    <TextField label={L('Description', '描述')} autoFocus defaultValue={item.description ?? ''}
      onBlur={event => {
        const description = event.currentTarget.value.trim()
        setInlineId(null)
        if (description === (item.description ?? '')) return
        void saveMetadata(item.id,{description})
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Enter') event.currentTarget.blur()
        if (event.key === 'Escape') {
          event.currentTarget.value = item.description ?? ''
          event.currentTarget.blur()
        }
      }} />
  ) : <button type="button" className="wf-description" onClick={() => setInlineId(item.id)}>
    {item.description || L('Add description', '添加描述')}
  </button>
  const metadataModal = (<GlassModal open={blankName !== null} title={L('Create blank workflow', '空白创建')} closeLabel={L('Close', '关闭')} width="md" onClose={() => { if (!busy) setBlankName(null) }}>
          <form className="wf-dialog-stack" onSubmit={event => {
            event.preventDefault()
            const name = blankName?.trim()
            if (!name || busy) return
            void runAction(async () => {
              const blank = createBlankWorkflow('workflow-' + crypto.randomUUID(), name)
              const saved = await request<FlowDocument>('/save', {raw: JSON.stringify({...blank, description: descriptionDraft})})
              setBlankName(null)
              location.hash = 'workflows/' + saved.id
            })
          }}>
            <div className="wf-field">
              <label htmlFor="blank-workflow-name">{L('Workflow name', '工作流名称')}</label>
              <TextField id="blank-workflow-name" label={L('Workflow name', '工作流名称')} autoFocus required value={blankName ?? ''} onChange={event => setBlankName(event.target.value)} />
            </div>
            <label className="wf-field">
              {L('Description (optional)', '描述（可选）')}
              <TextAreaField rows={3} value={descriptionDraft} onChange={e => setDescriptionDraft(e.target.value)} />
            </label>
            <div className="wf-btn-row wf-btn-row-end">
              <GlassButton disabled={busy} onClick={() => setBlankName(null)}>{L('Cancel', '取消')}</GlassButton>
              <GlassButton type="submit" tone="primary" busy={busy} disabled={!blankName?.trim()}>{L('Create', '创建')}</GlassButton>
            </div>
          </form>
        </GlassModal>)
  if (!selected && !doc) {
    return (
      <section className="wf-page roppo-ui" aria-label={L('Workflows', '工作流')}>
        {hiddenImportInput}
        <div className="wf-shell-narrow">
          <header className="wf-hero">
            <div>
              <h1>{L('Workflows', '工作流')}</h1>
              <p>
                {L(
                  'Turn repeatable tasks and conversation patterns into reliable, shareable flows.',
                  '用自然语言或过往工作模式构建可复用、可分享、可一键验证效果的自动化流程。',
                )}
              </p>
            </div>
            <div className="wf-btn-row">
              <GlassTooltip text={L('Refresh', '刷新')} pos="bottom">
                <GlassIconButton
                  label={L('Refresh', '刷新')}
                  busy={busy}
                  onClick={() => void runAction(async () => { await refreshList() })}
                >
                  <RefreshCw size={15} />
                </GlassIconButton>
              </GlassTooltip>
              <GlassButton icon={<Upload size={15} />} onClick={triggerImportPicker}>
                <span>{L('Import', '导入')}</span>
              </GlassButton>
              <GlassButton
                icon={<Plus size={15} />}
                onClick={openCreate}
              >
                <span>{L('Blank flow', '空白创建')}</span>
              </GlassButton>
              <GlassButton tone="primary" onClick={() => setBuildOpen(true)}>
                <span>{L('Build from requirements', '需求构建')}</span>
              </GlassButton>
            </div>
          </header>

          {feedback}
          <div className="wf-filter-bar">
            <label className="rp-input wf-search-box">
              <span aria-hidden="true">
                <Search size={16} />
              </span>
              <input
                type="search"
                aria-label={L('Search workflows', '搜索工作流')}
                placeholder={L('Search workflows by name or ID…', '按名称或 ID 搜索工作流…')}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
            <SelectField
              aria-label={L('Status filter', '状态筛选')}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | 'verified' | 'draft')}
            >
              <option value="all">{L('All workflows', '全部状态')}</option>
              <option value="verified">{L('Verified only', '已验证通过')}</option>
              <option value="draft">{L('Unverified', '待验证')}</option>
            </SelectField>
          </div>

          {!listLoaded ? (
            <div className="wf-empty-card" role="status">
              {L('Loading workflows…', '正在加载工作流…')}
            </div>
          ) : list.length === 0 ? (
            <div className="wf-directory-empty" role="status">
              <GitFork size={30} aria-hidden="true" />
              <span>{L('No workflows yet', '还没有工作流')}</span>
            </div>
          ) : (
            <div className="wf-grid">
              {filteredList.map((item) => {
                const isEditingName = renamingId === item.id
                return (
                  <article
                    key={item.id}
                    className="lg-glass lg-spotlight wf-card"
                    onPointerMove={spotlight.onPointerMove}
                    onPointerLeave={spotlight.onPointerLeave}
                  >
                    <div className="wf-card-row">
                      <FileJson size={18} />
                      <span className={`gate-risk-badge ${item.status === 'verified' ? 'is-approved' : ''}`}>
                        {item.status === 'verified' ? <ShieldCheck size={11} /> : null}
                        <span>{item.status === 'verified' ? L('Verified', '已验证') : L('Unverified', '待验证')}</span>
                      </span>
                    </div>

                    {isEditingName ? nameEditor(item) : (
                      <h3
                        className="wf-card-title"
                        onDoubleClick={() => startRename(item)}
                        title={L('Double-click to rename', '双击即可原地重命名')}
                      >
                        {item.name}
                      </h3>
                    )}

                    {descriptionControl(item)}

                    <div className="wf-card-foot">
                      <GlassButton
                        tone="primary"
                        size="sm"
                        onClick={() => {
                          location.hash = 'workflows/' + encodeURIComponent(item.id)
                        }}
                      >
                        <span>{L('Open flow', '打开画布')}</span>
                        <ChevronRight size={14} />
                      </GlassButton>

                      <div className="wf-btn-row">
                        <GlassTooltip text={L('Edit', '修改')} pos="bottom">
                          <GlassIconButton
                            size="sm"
                            label={L('Edit', '修改')}
                            onClick={() => startRename(item)}
                          >
                            <Pencil size={13} />
                          </GlassIconButton>
                        </GlassTooltip>
                        <GlassTooltip text={L('Export', '导出')} pos="bottom">
                          <GlassIconButton
                            size="sm"
                            label={L('Export', '导出')}
                            onClick={() => void runAction(() => handleExport(item.id))}
                          >
                            <Download size={13} />
                          </GlassIconButton>
                        </GlassTooltip>
                        <GlassTooltip text={L('Delete', '删除')} pos="bottom">
                          <GlassIconButton
                            size="sm"
                            tone="danger"
                            label={L('Delete', '删除')}
                            onClick={() => setDeleteTarget({id: item.id, name: item.name})}
                          >
                            <Trash2 size={13} />
                          </GlassIconButton>
                        </GlassTooltip>
                      </div>
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </div>

        {metadataModal}
        <FlowImportDialog
          open={importDialogOpen}
          onClose={() => setImportDialogOpen(false)}
          preview={preview}
          bindings={bindings}
          onBindingsChange={setBindings}
          busy={busy}
          onConfirm={() =>
            void runAction(async () => {
              if (!pendingImportId) return
              await request('/' + encodeURIComponent(pendingImportId) + '/bind', {
                requestId: crypto.randomUUID(),
                bindings,
              })
              await refreshList()
              setImportDialogOpen(false)
              setNotice(L('Workflow capabilities configured.', '已完成本地能力配置并启用工作流。'))
            })
          }
          L={L}
        />

        <NLBuildDialog
          open={buildOpen}
          onClose={() => setBuildOpen(false)}
          nlDescription={nlDescription}
          onNlChange={setNlDescription}
          busy={busy}
          onSubmit={() => void runAction(handleBuildSubmit)}
          L={L}
        />

        <DeleteConfirmDialog
          target={deleteTarget}
          busy={busy}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => void confirmDelete()}
          L={L}
        />
      </section>
    )
  }

  // ==================== VISUAL CANVAS STUDIO VIEW ====================
  return (
    <section className="wf-studio roppo-ui" aria-label={L('Workflow studio', '工作流画布')}>
      {hiddenImportInput}
      {metadataModal}
      <GlassModal open={confirmExit} role="alertdialog" width="sm" onClose={()=>setConfirmExit(false)}
        closeLabel={L('Cancel','取消')} title={L('Unsaved changes. Confirm exit?', '当前方案未保存，是否确认退出？')}>
        <div className="wf-btn-row wf-btn-row-end">
          <GlassButton tone="secondary" onClick={()=>setConfirmExit(false)}>{L('Cancel','取消')}</GlassButton>
          <GlassButton tone="primary" onClick={returnToList}>{L('Confirm','确认')}</GlassButton>
        </div>
      </GlassModal>
      <header className="wf-studio-bar">
        <div className="wf-bar-left">
          {!embedded && <GlassButton
            tone="quiet"
            size="sm"
            icon={<ArrowLeft size={15} />}
            disabled={busy || runningVerify}
            onClick={() => hasUnsavedChanges ? setConfirmExit(true) : returnToList()}
          >
            <span>{L('All workflows', '返回列表')}</span>
          </GlassButton>}

          <div className="wf-title-block">
            {currentDoc && renamingId === currentDoc.id ? nameEditor(currentDoc) : (
              <div className="wf-studio-title-row">
                <strong
                  onDoubleClick={() => currentDoc && startRename(currentDoc)}
                >
                  {currentDoc?.name ?? selected ?? 'Workflow'}
                </strong>
                {currentDoc && (
                  <GlassTooltip text={L('Edit', '修改')} pos="bottom">
                    <GlassIconButton
                      size="sm"
                      tone="quiet"
                      label={L('Edit', '修改')}
                      onClick={() => startRename(currentDoc)}
                    >
                      <Pencil size={12} />
                    </GlassIconButton>
                  </GlassTooltip>
                )}
              </div>
            )}

            {currentDoc && descriptionControl(currentDoc)}
          </div>
        </div>

        <div className="wf-bar-actions">
          {currentDoc && (
            <span
              className={`gate-risk-badge ${
                graphState?.diagnostics.length
                  ? 'is-denied'
                  : graphState?.document?.status === 'verified'
                    ? 'is-approved'
                    : ''
              }`}
            >
              {graphState?.diagnostics.length ? (
                <>
                  <ShieldAlert size={11} />
                  <span>{L('Needs fix', '待完善')}</span>
                </>
              ) : graphState?.document?.status === 'verified' ? (
                <>
                  <ShieldCheck size={11} />
                  <span>{L('Verified', '已验证')}</span>
                </>
              ) : (
                <span>{L('Unverified', '待验证')}</span>
              )}
            </span>
          )}
          {currentDoc && (
            <>
              {embedded && <GlassButton size="sm" className="wf-bar-command" title={L('Suggest change','提出修改')}
                aria-label={L('Suggest change','提出修改')} icon={<CanvasAnnotationIcon />} aria-pressed={annotating} disabled={busy} onClick={()=>{
                if (annotating) {
                  closeAnnotations()
                } else {
                  setPickedNode('')
                  setPickedEdge('')
                  setReportOpen(false)
                  setAnnotating(true)
                }
              }}><span className="wf-bar-command-label">{L('Suggest change','提出修改')}</span></GlassButton>}
              <GlassButton
                size="sm"
                className="wf-bar-command"
                title={L('Save', '保存')}
                aria-label={hasUnsavedChanges ? L('Save unsaved changes', '保存未保存的修改') : L('Save', '保存')}
                data-unsaved={hasUnsavedChanges || undefined}
                disabled={!graphState?.document || !!externalChange || (!fresh && !hasUnsavedChanges)}
                busy={busy}
                icon={<Save size={14} />}
                onClick={() => void runAction(async () => { await handleSave() })}
              >
                <span className="wf-bar-command-label">{hasUnsavedChanges ? L('Save *', '保存 *') : L('Save', '保存')}</span>
              </GlassButton>
              <GlassButton
                size="sm"
                tone="primary"
                className="wf-bar-command"
                title={L('Test run', '测试运行')}
                aria-label={L('Test run', '测试运行')}
                busy={runningVerify}
                disabled={fresh || !!externalChange || !!graphState?.diagnostics.length}
                icon={<Play size={14} />}
                onClick={() => setReportOpen(true)}
              >
                <span className="wf-bar-command-label">{L('Test run', '测试运行')}</span>
              </GlassButton>
              <GlassTooltip text={L('Export', '导出')} pos="bottom">
                <GlassIconButton
                  size="sm"
                  label={L('Export', '导出')}
                  disabled={fresh}
                  busy={busy}
                  onClick={() => void runAction(() => handleExport())}
                >
                  <Download size={14} />
                </GlassIconButton>
              </GlassTooltip>
              {!embedded && <GlassTooltip text={L('Delete', '删除')} pos="bottom">
                <GlassIconButton
                  size="sm"
                  tone="danger"
                  label={L('Delete', '删除')}
                  onClick={() => setDeleteTarget({id: currentDoc.id, name: currentDoc.name})}
                >
                  <Trash2 size={14} />
                </GlassIconButton>
              </GlassTooltip>}
            </>
          )}
        </div>
      </header>

      {feedback}

      {externalChange && <div className="wf-draft-banner" role="status">
        {externalChange === 'deleted'
          ? L('This workflow was deleted.', '这个工作流已删除。')
          : L('A newer workflow version is available. Your unsaved changes are still on the canvas.', '工作流已有新版，未保存的修改仍保留在画布。')}
        {externalChange === 'revision' && selected && <button type="button" onClick={() => void runAction(async () => {
          const latest = await request<FlowDocument>('/' + encodeURIComponent(selected))
          loadDocumentIntoEditor(latest)
          setExternalChange(undefined)
        })}>{L('Discard draft and load latest version', '放弃草稿并载入新版')}</button>}
      </div>}
      {unavailable.length>0 && <div className="wf-draft-banner" role="status"><AlertTriangle size={14}/>
        {L('Required tool connection unavailable','当前缺少可用的工具连接')} · {unavailable.join(', ')}
      </div>}
      {currentDoc && (
        <div className="wf-studio-split">
          <div className="wf-canvas-pane">
            <FlowCanvas
              loadTools={loadTools}
              document={currentDoc}
              nodes={nodes}
              edges={edges}
              selectedNodeId={pickedNode}
              selectedEdgeId={pickedEdge}
              diagnostics={graphState?.diagnostics ?? []}
              states={runStates}
              onNodesEdgesChange={(n, e) => setGraph({nodes: n, edges: e})}
              onNotesChange={notes => setDoc(prev => prev && ({...prev, meta:{...prev.meta,notes}}))}
              onSelectNode={setPickedNode}
              onSelectEdge={setPickedEdge}
              onInsertStepType={handleInsertStep}
              onDeleteNode={handleDeleteNode}
              onMoveStep={handleMoveStep}
              annotations={embedded ? {active: annotating, close: closeAnnotations, busy, submit: submitAnnotations} : undefined}
              L={L}
            />
          </div>

          {selectedBlock&&revisionTarget===pickedNode&&<NodeRevision key={pickedNode} flow={currentDoc} node={selectedBlock} L={L} close={()=>setRevisionTarget('')}
            toChat={embedded?instruction=>void runAction(async()=>{
              await onBuild(instruction,new File([JSON.stringify({
                workflowId:currentDoc.id,name:currentDoc.name,node:selectedBlock,
                edges:edges.filter(edge=>edge.source===pickedNode||edge.target===pickedNode),
              })],currentDoc.name+'-'+pickedNode+'.json',{type:'application/json'}))
              setRevisionTarget('')
            }):undefined}
            request={instruction=>request<NodeProposal>('/'+encodeURIComponent(currentDoc.id)+'/propose-edit',{draft:JSON.stringify({...currentDoc,status:'draft'}),nodeId:pickedNode,instruction})}
            apply={({next,nodeDescription,workflowDescription})=>{
              if(nodeDescription!==undefined||workflowDescription!==undefined)setDoc(doc=>doc&&({...doc,description:workflowDescription??doc.description,
                meta:nodeDescription===undefined?doc.meta:{...doc.meta,nodeDescriptions:{...doc.meta?.nodeDescriptions,[next.id]:nodeDescription}}}))
              setGraph(prev=>({...prev,nodes:replaceBlockInGraph(prev.nodes,next)}))
              setRevisionNumber(n=>n+1)
              setRevisionTarget('')
              setNotice(L('Changes applied to draft','已应用到当前草稿'))
            }}/>}
          <div className="wf-card-layer">
            {pickedNode && <section className="wf-floating-card" aria-label={L('Node settings','节点设置')}>
              <header><div className="wf-detail-name"><span className="wf-node-icon" data-kind={pickedStart?'start':pickedKind}><PickedIcon size={15}/></span><strong>{selectedBlock && !pickedStart && currentDoc.meta?.nodeTitles?.[pickedNode] || (selectedBlock && selectedBlock.id !== currentDoc.execution.root.id ? friendlyKindName(nodeKind(selectedBlock),L) : pickedNode.endsWith(':exit') ? L('Output','输出') : L('Workflow start','工作流开始'))}</strong></div>
                <span className="wf-node-actions">
                {selectedBlock&&!['sequence','tryCatch'].includes(selectedBlock.type)&&<GlassTooltip text={L('Edit with Agent','让 Agent 修改节点')}><GlassIconButton label={L('Edit with Agent','让 Agent 修改节点')} onClick={()=>setRevisionTarget(pickedNode)}><Sparkles size={14}/></GlassIconButton></GlassTooltip>}
                {selectedBlock&&!pickedStart&&<GlassIconButton label={L('Run this step','运行此步骤')} onClick={()=>{setTrialNode(trialNode===pickedNode?'':pickedNode);setNodeHistory(null)}}><Play size={14}/></GlassIconButton>}
                <GlassIconButton label={L('Close settings','关闭节点设置')} onClick={()=>setPickedNode('')}><X size={15}/></GlassIconButton></span>
              </header>
              <div className="wf-card-content">
                {trialNode===pickedNode&&selectedBlock?<NodeTrial key={pickedNode} document={currentDoc} block={selectedBlock} L={L} toChat={embedded?onBuild:undefined} decide={async (id,actionId)=>{
                  const result=await request<FlowRunDetail>('/approvals/'+encodeURIComponent(id)+'/decide',{approve:true,actionId})
                  const detail=await request<FlowRunDetail>('/runs/'+encodeURIComponent(result.runId))
                  setRun(detail)
                  return detail
                }} run={async (document,inputs)=>{
                  const result=await request<FlowRunDetail>('/'+encodeURIComponent(currentDoc.id)+'/run',{draft:JSON.stringify(document),inputs})
                  const detail=await request<FlowRunDetail>('/runs/'+encodeURIComponent(result.runId))
                  setRun(detail)
                  return detail
                }}/> : <>
                  <label className="wf-field">{L('Description', '描述')}
                    <TextAreaField rows={2} placeholder={L('Add description…', '添加描述…')}
                      value={currentDoc.meta?.nodeDescriptions?.[pickedNode.replace(/:exit$/,'_exit')] ?? ''}
                      onChange={e => {
                        const value = e.target.value
                        setDoc(curr => curr && ({...curr, meta: {...curr.meta, nodeDescriptions: {...curr.meta?.nodeDescriptions, [pickedNode.replace(/:exit$/,'_exit')]: value}}}))
                      }} />
                  </label>
                <nav className="wf-detail-tabs">
                  <button aria-pressed={nodeHistory!==pickedNode} onClick={()=>setNodeHistory(null)}>{L('Settings','设置')}</button>
                  <button aria-pressed={nodeHistory===pickedNode} onClick={()=>setNodeHistory(pickedNode)}>{L('Last run','上次运行')}</button>
                </nav>
                <div hidden={nodeHistory===pickedNode}>
                {selectedBlock?.type==='branch' ? <BranchSettings key={pickedNode} block={selectedBlock} flow={currentDoc} L={L} change={next=>{
                  setGraph(prev=>{
                    const remapped=prev.edges.flatMap(edge=>{
                      if(!next.routed||edge.source!==next.id||!/^\d+$/.test(edge.sourceHandle??''))return [edge]
                      const oldPort=Number(edge.sourceHandle)
                      const port=oldPort===selectedBlock.cases.length?next.cases.length:next.cases.findIndex(c=>c.block.id===selectedBlock.cases[oldPort]?.block.id)
                      return port<0?[]:[{...edge,id:[edge.source,port,edge.target].join(':'),sourceHandle:String(port)}]
                    })
                    return {nodes:replaceBlockInGraph(prev.nodes,next),edges:remapped}
                  })
                }}/> : <FlowInspector
                  key={pickedNode+revisionNumber}
                  outputOnly={pickedNode === currentDoc.execution.root.id + ':exit'}
                  block={selectedBlock?.id === currentDoc.execution.root.id ? undefined : selectedBlock}
                  document={currentDoc}
                  loadTools={loadTools}
                  validateSource={validateSource}
                  apply={(validated, toolRequirement) => {
                    if (validated.type === 'tool' && toolRequirement) {
                      setDoc(curr => {
                        if (!curr) return curr
                        const toolSlots = {...curr.requirements.toolSlots, [validated.toolSlot]: toolRequirement}
                        return {...curr, requirements: {...curr.requirements, toolSlots}, status: 'draft'}
                      })
                    }
                    setGraph(prev=>{
                      const nodes=replaceBlockInGraph(prev.nodes,validated)
                      if(validated.type!=='llm'||validated.variant!=='classifier'||!selectedBlock)return {...prev,nodes}
                      const before=getHandleLabels(selectedBlock),after=getHandleLabels(validated)
                      if(after.length>=before.length)return {...prev,nodes}
                      const edges=prev.edges.flatMap(edge=>{
                        if(edge.source!==validated.id)return [edge]
                        const index=after.indexOf(before[Number(edge.sourceHandle)]!)
                        return index<0?[]:[{...edge,sourceHandle:String(index),id:[edge.source,index,edge.target].join(':')}]
                      })
                      return {nodes,edges}
                    })
                  }}
                  updateDocMeta={(patch) => {
                    setDoc((curr) => (curr ? {...curr, ...patch, status: 'draft'} : curr))
                  }}
                  L={L}
                />}
                {selectedBlock && <section className="wf-successors">
                  <strong>{L('Next step','下一步')}</strong>
                  {[...outputPorts(selectedBlock).map(p=>({source:selectedBlock.id,sourcePort:p.id,label:friendlyEdgeLabel(p.label,L)??p.label})),
                    ...(!pickedStart && nodes.some(n=>n.data.owner===selectedBlock.id)
                      ? [{source:selectedBlock.id+':exit',sourcePort:'next',label:L('After merge','汇合后下一步')}] : [])].map(({source,sourcePort,label},_i,ports)=>{
                    const outgoing=edges.filter(e=>e.source===source&&(e.sourceHandle??'next')===sourcePort)
                    return <div className="wf-successor-group" key={source+':'+sourcePort}>
                      {ports.length>1&&<b>{label}</b>}
                      {outgoing.map(edge=>{
                        const target=nodes.find(n=>n.id===edge.target)?.data.block
                        const nextName=currentDoc.meta?.nodeTitles?.[edge.target] ?? (target?friendlyKindName(nodeKind(target),L):edge.target===currentDoc.execution.root.id+':exit'?L('Output','输出'):L('Merge','分支汇合'))
                        return <div className="wf-successor" key={edge.id}>
                          <button onClick={()=>setPickedNode(edge.target)}>{nextName}<ChevronRight size={14}/></button>
                          <button title={L('Disconnect','断开连接')} aria-label={L('Disconnect','断开连接')} onClick={()=>setGraph(prev=>({...prev,edges:prev.edges.filter(e=>e.id!==edge.id)}))}><X size={13}/></button>
                        </div>
                      })}
                      <label className="wf-next-picker"><Plus size={14}/><SelectField aria-label={L('Select next node','选择下一个节点')} value="" onChange={e=>handleInsertStep(e.target.value as StepKind,{afterNodeId:source,sourcePort})}>
                        <option disabled value="">{outgoing.length?L('Add parallel node','添加并行节点'):L('Select next node','选择下一个节点')}</option>
                        {STEP_CATALOG.map(item=><option key={item.type} value={item.type}>{L(item.enTitle,item.zhTitle)}</option>)}
                      </SelectField></label>
                    </div>
                  })}
                </section>}
                </div>
                {nodeHistory===pickedNode && <div className="wf-inspector-stack">
                  {(run?.steps??[]).filter(step=>step.nodeId===pickedNode).map((step,i)=><div key={i}>
                    <strong>{step.state}</strong>
                    <JsonTreeInspector title={L('Input','输入')} value={step.inputs}/>
                    <JsonTreeInspector title={L('Output','输出')} value={step.output}/>
                    {step.error && <p role="alert">{step.error}</p>}
                  </div>)}
                  {!run?.steps?.some(step=>step.nodeId===pickedNode) && <p>{L('No execution recorded for this node.','此节点暂无运行记录。')}</p>}
                </div>}
                </>}
              </div>
            </section>}
            {reportOpen && <section className="wf-floating-card" aria-label={L('Test run','测试运行')}>
              <header><strong>{L('Test run','测试运行')}</strong><GlassIconButton label={L('Close report','关闭测试报告')} onClick={()=>setReportOpen(false)}><X size={15}/></GlassIconButton></header>
              <div className="wf-card-content">
                <WorkflowVerifyPanel
                  document={currentDoc}
                  input={input}
                  onInputChange={setInput}
                  run={run}
                  runningVerify={runningVerify}
                  selectedNodeId={pickedNode}
                  onSelectNode={setPickedNode}
                  diagnostics={graphState?.diagnostics ?? []}
                  onVerifyRun={() => void handleVerifyRun()}
                  onRunStep={() =>
                    void runAction(async () => {
                      const parsed = safeJsonParse(input)
                      if (!parsed.ok) throw Error(parsed.error)

                      await showRun(
                        await request<FlowRunDetail>('/' + encodeURIComponent(currentDoc.id) + '/run', {
                          inputs: parsed.value,
                          debug: true,
                          draft: hasUnsavedChanges ? JSON.stringify(graphState?.document) : undefined,
                        }),
                      )
                    })
                  }
                  onResumeStep={() =>
                    void runAction(async () => {
                      if (!run) return
                      const detail = await request<FlowRunDetail>('/runs/' + encodeURIComponent(run.runId) + '/resume', {})
                      await showRun(detail)
                    })
                  }
                  onDecideApproval={(approvalId, approve,actionId) =>
                    void runAction(async () => {
                      const next = await request<FlowRunDetail>('/approvals/' + encodeURIComponent(approvalId) + '/decide', {approve,actionId})
                      const detail = await request<FlowRunDetail>('/runs/' + encodeURIComponent(next.runId))
                      setRun(detail)
                      if (verifyPendingApprovalRunId === detail.runId && detail.state === 'passed') {
                        const sealedRes = await request<{verified: boolean; document: FlowDocument}>(
                          '/' + encodeURIComponent(currentDoc.id) + '/verify',
                          {runId: detail.runId},
                        )
                        if (sealedRes.verified) {
                          setDoc(curr=>curr && ({...curr,status:sealedRes.document.status,executionDigest:sealedRes.document.executionDigest}))
                          setSavedEditor(previous => {
                            const saved=JSON.parse(previous)
                            return JSON.stringify({...saved,doc:{...saved.doc,status:sealedRes.document.status,executionDigest:sealedRes.document.executionDigest}})
                          })
                          await refreshList()
                          setNotice(L('Workflow verification passed.', '审批通过且流程跑通，状态已更新为「已验证」。'))
                        }
                        setVerifyPendingApprovalRunId(null)
                      }
                    })
                  }
                  L={L}
                />
              </div>
            </section>}
          </div>


        </div>
      )}

      <FlowImportDialog
        open={importDialogOpen}
        onClose={() => setImportDialogOpen(false)}
        preview={preview}
        bindings={bindings}
        onBindingsChange={setBindings}
        busy={busy}
        onConfirm={() =>
          void runAction(async () => {
            if (!pendingImportId) return
            await request('/' + encodeURIComponent(pendingImportId) + '/bind', {
              requestId: crypto.randomUUID(),
              bindings,
            })
            await refreshList()
            setImportDialogOpen(false)
            setNotice(L('Workflow capabilities configured.', '已完成本机配置，可以验证或运行工作流。'))
          })
        }
        L={L}
      />

      <NLBuildDialog
        open={buildOpen}
        onClose={() => setBuildOpen(false)}
        nlDescription={nlDescription}
        onNlChange={setNlDescription}
        busy={busy}
        onSubmit={() => void runAction(handleBuildSubmit)}
        L={L}
      />

      <DeleteConfirmDialog
        target={deleteTarget}
        busy={busy}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void confirmDelete()}
        L={L}
      />
    </section>
  )
}

function DeleteConfirmDialog({
  target,
  busy,
  onCancel,
  onConfirm,
  L,
}: {
  target: {id: string; name: string} | null
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
  L: Labels
}) {
  return (
    <GlassModal
      open={!!target}
      role="alertdialog"
      width="sm"
      onClose={onCancel}
      closeLabel={L('Cancel delete', '取消删除')}
      title={L('Delete workflow', '确认删除工作流')}
    >
      <div className="wf-dialog-stack">
        <div className="wf-confirm-hero">
          <span className="wf-confirm-icon">
            <AlertTriangle size={20} />
          </span>
          <div>
            <strong>{target?.name}</strong>
            <p className="wf-muted-text">
              {L(
                'This permanently deletes the workflow definition and cannot be undone.',
                '删除后该工作流定义将从当前工作区永久移除，此操作无法撤销。',
              )}
            </p>
          </div>
        </div>
        <div className="wf-btn-row wf-btn-row-end">
          <GlassButton tone="secondary" onClick={onCancel} disabled={busy}>
            {L('Cancel', '取消')}
          </GlassButton>
          <GlassButton tone="danger" busy={busy} icon={<Trash2 size={14} />} onClick={onConfirm}>
            <span>{L('Delete workflow', '确认删除')}</span>
          </GlassButton>
        </div>
      </div>
    </GlassModal>
  )
}

function NLBuildDialog({
  open,
  onClose,
  nlDescription,
  onNlChange,
  busy,
  onSubmit,
  L,
}: {
  open: boolean
  onClose: () => void
  nlDescription: string
  onNlChange: (v: string) => void
  busy: boolean
  onSubmit: () => void
  L: Labels
}) {
  return (
    <GlassModal
      open={open}
      onClose={onClose}
      closeLabel={L('Close builder', '关闭构建窗')}
      title={L('Build workflow with AI', '自然语言构建工作流')}
      width="md"
    >
      <div className="wf-dialog-stack">
        <label className="wf-field">
          <span>{L('Requirements', '需求描述')}</span>
          <TextAreaField
            className="wf-build-requirement"
            rows={4}
            placeholder={L(
              'e.g., Refer to our previous release checklist pattern and build a structured validation workflow…',
              '例如：参考我之前处理发布检查的工作模式构建工作流，输入版本号后先运行校验再等待确认…',
            )}
            value={nlDescription}
            onChange={(e) => onNlChange(e.target.value)}
          />
        </label>


        <div className="wf-btn-row wf-btn-row-end">
          <GlassButton tone="secondary" onClick={onClose} disabled={busy}>
            {L('Cancel', '取消')}
          </GlassButton>
          <GlassButton tone="primary" disabled={!nlDescription.trim()} busy={busy} onClick={onSubmit}>
            <span>{L('Generate workflow', '生成工作流')}</span>
          </GlassButton>
        </div>
      </div>
    </GlassModal>
  )
}
