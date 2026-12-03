import {getHandleLabels} from './editor.ts'
import {transformKind, type StepKind} from './transforms.ts'
import {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  GitFork,
  Check,
  ChevronRight,
  Download,
  FileJson,
  FlaskConical,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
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
  GlassTooltip,
  JsonTreeInspector,
} from '../lumina/LuminaPrimitives.tsx'
import {useSpotlight} from '../lumina/use-spotlight.ts'
import {useWorkspaceTransport} from '../workspace-context.tsx'
import {FlowCanvas, STEP_CATALOG, friendlyEdgeLabel, friendlyKindName, type Labels} from './FlowCanvas.tsx'
import {FlowImportDialog, type BindingChoices, type ImportPreviewPayload} from './FlowImportWizard.tsx'
import {FlowInspector, WorkflowVerifyPanel, type FlowRunDetail} from './FlowInspector.tsx'
import {
  createBlankWorkflow,
  editedFlow,
  initialGraph,
  insertBlockIntoGraph,
  layoutGraphWithDagre,
  moveStepInGraph,
  newBlock,
  removeNodeFromGraph,
  replaceBlockInGraph,
  safeJsonParse,
} from './editor.ts'
import './workflows.css'

interface FlowSummary {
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
  const obj = cause as {payload?: {code?: unknown; diagnostics?: unknown}; message?: string} | null
  const code = typeof obj?.payload?.code === 'string' ? obj.payload.code : obj?.message ?? String(cause)
  const messages: Record<string, [string, string]> = {
    flow_size_exceeded: ['Workflow file exceeds the 512 KB limit.', '工作流文件超过 512 KB 上限。'],
    flow_depth_exceeded: ['Workflow JSON nesting exceeds depth limit (24).', '工作流 JSON 嵌套深度超过上限 (24)。'],
    flow_invalid_json: ['Valid JSON without comments or trailing commas is required.', '仅支持标准 JSON 格式。'],
    flow_duplicate_key: ['Duplicate keys detected in JSON.', '工作流 JSON 中包含重复键。'],
    flow_digest_mismatch: ['Verification digest does not match this workflow body.', '工作流内容校验摘要不匹配。'],
    flow_compile_failed: ['Workflow graph has configuration errors.', '流程图存在待修正的节点或连线问题。'],
    binding_required: ['Workflow needs capability configuration before running.', '当前工作流引用的模型或工具未完成配置。'],
  }
  const base = messages[code] ? L(...messages[code]) : code
  if (Array.isArray(obj?.payload?.diagnostics) && obj.payload.diagnostics.length) {
    return `${base} — ${obj.payload.diagnostics.map((d: any) => d.message ?? JSON.stringify(d)).join('; ')}`
  }
  return base
}

export default function FlowsWorkspace({
  L,
  selected,
  onBuild,
}: {
  L: Labels
  selected?: string
  onBuild?: (description: string) => Promise<void>
}) {
  const workspace = useWorkspaceTransport()
  const api = workspace.binding
  const spotlight = useSpotlight()

  const [list, setList] = useState<FlowSummary[]>([])
  const [listLoaded, setListLoaded] = useState(false)
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'verified' | 'draft'>('all')

  const [doc, setDoc] = useState<FlowDocument>()
  const [savedNotes, setSavedNotes] = useState('{}')
  const [baselineSemantics, setBaselineSemantics] = useState<string>('')
  const [graph, setGraph] = useState<{nodes: CanvasNode[]; edges: CanvasEdge[]}>({nodes: [], edges: []})
  const {nodes, edges} = graph
  const [pickedNode, setPickedNode] = useState('')
  const [pickedEdge, setPickedEdge] = useState('')
  const [rightTab, setRightTab] = useState<'inspect' | 'verify' | 'fixtures'>('inspect')

  const [busy, setBusy] = useState(false)
  const [runningVerify, setRunningVerify] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 1500)
    return () => window.clearTimeout(timer)
  }, [notice])

  const [input, setInput] = useState('{}')
  const [run, setRun] = useState<FlowRunDetail>()
  const [verifyPendingApprovalRunId, setVerifyPendingApprovalRunId] = useState<string | null>(null)

  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const renameCommitLockRef = useRef(false)
  const [studioRenaming, setStudioRenaming] = useState(false)
  const [studioRenameDraft, setStudioRenameDraft] = useState('')

  const [deleteTarget, setDeleteTarget] = useState<{id: string; name: string} | null>(null)

  const [importDialogOpen, setImportDialogOpen] = useState(false)
  const [pendingImportId, setPendingImportId] = useState('')
  const [preview, setPreview] = useState<ImportPreviewPayload>()
  const [bindings, setBindings] = useState<BindingChoices>(emptyBindings)

  const [blankName, setBlankName] = useState<string | null>(null)
  const [buildOpen, setBuildOpen] = useState(false)
  const [nlDescription, setNlDescription] = useState('')
  const [copiedRaw, setCopiedRaw] = useState(false)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const readSignalRef = useRef(workspace.readSignal)
  readSignalRef.current = workspace.readSignal

  const request = useCallback(
    <T,>(path: string, body?: unknown) =>
      api.request<T>('/api/flows' + path, body, false, undefined, body === undefined ? readSignalRef.current : undefined),
    [api],
  )

  const refreshList = useCallback(async () => {
    const items = await request<FlowSummary[]>('')
    setList(items)
    setListLoaded(true)
    return items
  }, [request])

  const loadDocumentIntoEditor = useCallback((nextDoc: FlowDocument) => {
    setSavedNotes(JSON.stringify([nextDoc.meta?.notes, nextDoc.meta?.nodeDescriptions]))
    const g = initialGraph(nextDoc)
    const positions = Object.fromEntries(g.nodes.filter(node => node.data.block).map(node => [node.id, node.position]))
    setDoc({...nextDoc, meta: {...nextDoc.meta, layout: {...nextDoc.meta?.layout, nodes: positions}}})
    setBaselineSemantics(
      JSON.stringify({
        apiVersion: nextDoc.apiVersion,
        format: nextDoc.format,
        id: nextDoc.id,
        version: nextDoc.version,
        requirements: nextDoc.requirements,
        inputs: nextDoc.inputs,
        outputs: nextDoc.outputs,
        execution: nextDoc.execution,
      }),
    )
    setGraph({nodes: g.nodes, edges: g.edges})
    setPickedNode('')
    setPickedEdge('')
    setRun(undefined)
    setVerifyPendingApprovalRunId(null)
    setStudioRenaming(false)
    setError('')
    setInput(JSON.stringify(nextDoc.fixtures.samples[0]?.inputs ?? {}, null, 2))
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
        const items = await refreshList()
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
  }, [selected, workspace.contextKey, refreshList, request, loadDocumentIntoEditor])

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
    (source: string) => api.request<{error?: {message: string; line: number}}>('/api/flows/validate/source', {source}),
    [api],
  )

  const graphState = useMemo(
    () => (doc ? editedFlow(doc, nodes, edges, baselineSemantics) : undefined),
    [doc, nodes, edges, baselineSemantics],
  )

  const currentDoc = graphState?.draftDocument ?? doc
  const selectedBlock = nodes.find((n) => n.id === pickedNode)?.data.block
  const hasUnsavedChanges = !!(graphState?.semanticChanged || graphState?.layoutChanged || savedNotes !== JSON.stringify([doc?.meta?.notes, doc?.meta?.nodeDescriptions]))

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

  const startCardRename = (item: FlowSummary) => {
    renameCommitLockRef.current = false
    setRenamingId(item.id)
    setRenameDraft(item.name)
  }

  const commitCardRename = async (item: FlowSummary) => {
    if (renameCommitLockRef.current) return
    renameCommitLockRef.current = true
    const nextName = renameDraft.trim()
    setRenamingId(null)
    if (!nextName || nextName === item.name) return
    await runAction(async () => {
      await request('/' + encodeURIComponent(item.id) + '/rename', {name: nextName})
      await refreshList()
    })
  }

  const commitStudioRename = async () => {
    if (!currentDoc || renameCommitLockRef.current) return
    renameCommitLockRef.current = true
    const nextName = studioRenameDraft.trim()
    setStudioRenaming(false)
    if (!nextName || nextName === currentDoc.name) return
    setDoc((curr) => (curr ? {...curr, name: nextName} : curr))
    if (list.some((item) => item.id === currentDoc.id)) {
      await runAction(async () => {
        const renamed = await request<FlowDocument>('/' + encodeURIComponent(currentDoc.id) + '/rename', {name: nextName})
        await refreshList()
        setDoc((curr) => (curr ? {...curr, name: renamed.name, version: renamed.version} : renamed))
      })
    }
  }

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
    if (!graphState?.document) return undefined
    const saved = await request<FlowDocument>('/save', {raw: JSON.stringify(graphState.document)})
    const act = await tryAutoActivate(saved)
    await refreshList()
    loadDocumentIntoEditor(saved)
    if (!act.activated && act.preview) {
      setPendingImportId(saved.id)
      setPreview(act.preview)
      setBindings(prefillBindings(act.preview))
      setImportDialogOpen(true)
    } else {
      setNotice(L('Saved', '已保存'))
    }
    return saved
  }

  const handleVerifyRun = async () => {
    if (!currentDoc) return
    const parsed = safeJsonParse(input)
    if (!parsed.ok) {
      setError(parsed.error)
      return
    }
    setRightTab('verify')
    setRunningVerify(true)
    setError('')
    setNotice('')
    try {
      let targetDoc = currentDoc
      if (hasUnsavedChanges || !list.some((i) => i.id === currentDoc.id)) {
        const saved = await request<FlowDocument>('/save', {raw: JSON.stringify(graphState?.document ?? currentDoc)})
        const act = await tryAutoActivate(saved)
        if (!act.activated && act.preview) {
          setPendingImportId(saved.id)
          setPreview(act.preview)
          setBindings(prefillBindings(act.preview))
          setImportDialogOpen(true)
          return
        }
        targetDoc = saved
      }
      const res = await request<{verified: boolean; document: FlowDocument; run: FlowRunDetail}>(
        '/' + encodeURIComponent(targetDoc.id) + '/verify',
        {inputs: parsed.value},
      )
      setRun(res.run)
      if (res.run.state === 'waiting_approval') {
        setVerifyPendingApprovalRunId(res.run.runId)
      } else {
        setVerifyPendingApprovalRunId(null)
      }
      await refreshList()
      if (res.verified) {
        setSavedNotes(JSON.stringify([res.document.meta?.notes, res.document.meta?.nodeDescriptions]))
        setDoc(res.document)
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

  const handleInsertStep = (
    type: StepKind,
    options: {edgeId?: string; afterNodeId?: string; position?: {x: number; y: number}},
  ) => {
    if (!currentDoc) return
    const block = newBlock(type, currentDoc, nodes)
    if (block.type === 'llm' && !currentDoc.requirements.modelSlots[block.modelSlot]) {
      setDoc(prev=>prev && ({...prev,requirements:{...prev.requirements,modelSlots:{...prev.requirements.modelSlots,[block.modelSlot]:{tier:'general',capabilities:[]}}}}))
    }
    const inserted = insertBlockIntoGraph(nodes, edges, block, {
      edgeId: options.edgeId,
      afterNodeId: options.afterNodeId,
      position: options.position,
    })
    setGraph({nodes: inserted.nodes, edges: inserted.edges})
    setPickedNode(inserted.insertedId)
    setPickedEdge('')
    setRightTab('inspect')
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
    setRightTab('verify')
  }

  const handleBuildSubmit = async () => {
    const prompt = nlDescription.trim()
    if (!prompt) return
    if (onBuild) {
      setBuildOpen(false)
      await onBuild(prompt)
      return
    }
    const res = await request<{draft: FlowDocument}>('/distill', {nlDescription: prompt})
    const saved = await request<FlowDocument>('/save', {raw: JSON.stringify(res.draft)})
    await tryAutoActivate(saved)
    await refreshList()
    setBuildOpen(false)
    location.hash = 'workflows/' + encodeURIComponent(saved.id)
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

  const modalOpen = blankName !== null || importDialogOpen || buildOpen || !!deleteTarget

  // ==================== DIRECTORY VIEW ====================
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
                onClick={() => { setError(''); setBlankName('') }}
              >
                <span>{L('Blank flow', '空白创建')}</span>
              </GlassButton>
              <GlassButton tone="primary" onClick={() => setBuildOpen(true)}>
                <span>{L('Build from requirements', '需求构建')}</span>
              </GlassButton>
            </div>
          </header>

          {error && !modalOpen && (
            <div className="wf-alert-banner" role="alert">
              <ShieldAlert size={15} />
              <span>{error}</span>
            </div>
          )}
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

                    {isEditingName ? (
                      <form
                        className="wf-inline-rename-form"
                        onSubmit={(e) => {
                          e.preventDefault()
                          void commitCardRename(item)
                        }}
                      >
                        <input
                          autoFocus
                          aria-label={L('Workflow name', '工作流名称')}
                          className="wf-inline-rename-input"
                          value={renameDraft}
                          onFocus={(e) => e.currentTarget.select()}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          onBlur={() => void commitCardRename(item)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              e.preventDefault()
                              renameCommitLockRef.current = true
                              setRenamingId(null)
                            }
                          }}
                        />
                      </form>
                    ) : (
                      <h3
                        className="wf-card-title"
                        onDoubleClick={() => startCardRename(item)}
                        title={L('Double-click to rename', '双击即可原地重命名')}
                      >
                        {item.name}
                      </h3>
                    )}

                    <p className="wf-muted-text">
                      {item.id} · v{item.version}
                    </p>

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
                        <GlassTooltip text={L('Rename', '重命名')} pos="bottom">
                          <GlassIconButton
                            size="sm"
                            label={L('Rename', '重命名')}
                            onClick={() => startCardRename(item)}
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

        <GlassModal open={blankName !== null} title={L('Create blank workflow', '空白创建')} closeLabel={L('Close', '关闭')} width="md" onClose={() => { if (!busy) setBlankName(null) }}>
          <form className="wf-dialog-stack" onSubmit={event => {
            event.preventDefault()
            const name = blankName?.trim()
            if (!name || busy) return
            void runAction(async () => {
              const blank = createBlankWorkflow('workflow-' + crypto.randomUUID(), name)
              const saved = await request<FlowDocument>('/save', {raw: JSON.stringify(blank)})
              setBlankName(null)
              location.hash = 'workflows/' + saved.id
            })
          }}>
            <div className="wf-field">
              <label htmlFor="blank-workflow-name">{L('Workflow name', '工作流名称')}</label>
              <TextField id="blank-workflow-name" label={L('Workflow name', '工作流名称')} autoFocus required value={blankName ?? ''} onChange={event => setBlankName(event.target.value)} />
            </div>
            {error && <div className="wf-alert-banner" role="alert">{error}</div>}
            <div className="wf-btn-row wf-btn-row-end">
              <GlassButton disabled={busy} onClick={() => setBlankName(null)}>{L('Cancel', '取消')}</GlassButton>
              <GlassButton type="submit" tone="primary" busy={busy} disabled={!blankName?.trim()}>{L('Create', '创建')}</GlassButton>
            </div>
          </form>
        </GlassModal>
        <FlowImportDialog
          open={importDialogOpen}
          onClose={() => setImportDialogOpen(false)}
          preview={preview}
          bindings={bindings}
          onBindingsChange={setBindings}
          busy={busy}
          error={importDialogOpen ? error : ''}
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
          error={buildOpen ? error : ''}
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
      <header className="wf-studio-bar">
        <div className="wf-bar-left">
          <GlassButton
            tone="quiet"
            size="sm"
            icon={<ArrowLeft size={15} />}
            onClick={() => {
              setDoc(undefined)
              location.hash = 'workflows'
            }}
          >
            <span>{L('All workflows', '返回列表')}</span>
          </GlassButton>

          <div className="wf-title-block">
            {studioRenaming ? (
              <form
                className="wf-inline-rename-form"
                onSubmit={(e) => {
                  e.preventDefault()
                  void commitStudioRename()
                }}
              >
                <input
                  autoFocus
                  aria-label={L('Workflow name', '工作流名称')}
                  className="wf-inline-rename-input wf-inline-rename-studio"
                  value={studioRenameDraft}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => setStudioRenameDraft(e.target.value)}
                  onBlur={() => void commitStudioRename()}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault()
                      renameCommitLockRef.current = true
                      setStudioRenaming(false)
                    }
                  }}
                />
              </form>
            ) : (
              <div className="wf-studio-title-row">
                <strong
                  onDoubleClick={() => {
                    if (!currentDoc) return
                    renameCommitLockRef.current = false
                    setStudioRenameDraft(currentDoc.name)
                    setStudioRenaming(true)
                  }}
                >
                  {currentDoc?.name ?? selected ?? 'Workflow'}
                </strong>
                {currentDoc && (
                  <GlassTooltip text={L('Rename', '重命名')} pos="bottom">
                    <GlassIconButton
                      size="sm"
                      tone="quiet"
                      label={L('Rename', '重命名')}
                      onClick={() => {
                        renameCommitLockRef.current = false
                        setStudioRenameDraft(currentDoc.name)
                        setStudioRenaming(true)
                      }}
                    >
                      <Pencil size={12} />
                    </GlassIconButton>
                  </GlassTooltip>
                )}
              </div>
            )}

          </div>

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
        </div>

        <div className="wf-bar-actions">
          {currentDoc && (
            <>
              <GlassButton
                size="sm"
                disabled={!graphState?.document}
                busy={busy}
                icon={<Save size={14} />}
                onClick={() => void runAction(async () => { await handleSave() })}
              >
                <span>{hasUnsavedChanges ? L('Save *', '保存 *') : L('Save', '保存')}</span>
              </GlassButton>
              <GlassButton
                size="sm"
                tone="primary"
                busy={runningVerify}
                disabled={!!graphState?.diagnostics.length}
                icon={<Play size={14} />}
                onClick={() => void handleVerifyRun()}
              >
                <span>{L('Test run', '测试运行')}</span>
              </GlassButton>
              <GlassTooltip text={L('Export', '导出')} pos="bottom">
                <GlassIconButton
                  size="sm"
                  label={L('Export', '导出')}
                  busy={busy}
                  onClick={() => void runAction(() => handleExport())}
                >
                  <Download size={14} />
                </GlassIconButton>
              </GlassTooltip>
              <GlassTooltip text={L('Delete', '删除')} pos="bottom">
                <GlassIconButton
                  size="sm"
                  tone="danger"
                  label={L('Delete', '删除')}
                  onClick={() => setDeleteTarget({id: currentDoc.id, name: currentDoc.name})}
                >
                  <Trash2 size={14} />
                </GlassIconButton>
              </GlassTooltip>
            </>
          )}
        </div>
      </header>

      {(error && !modalOpen) && (
        <div className="wf-banners">
          {error && !modalOpen && (
            <div className="wf-alert-banner" role="alert">
              <ShieldAlert size={14} />
              <span>{error}</span>
            </div>
          )}
        </div>
      )}
      {notice && (
            <div className="wf-save-toast lg-glass" role="status">
              <Check size={14} />
              <span>{notice}</span>
            </div>
      )}

      {currentDoc && (
        <div className="wf-studio-split">
          <div className="wf-canvas-pane">
            <FlowCanvas
              document={currentDoc}
              nodes={nodes}
              edges={edges}
              selectedNodeId={pickedNode}
              selectedEdgeId={pickedEdge}
              diagnostics={graphState?.diagnostics ?? []}
              states={runStates}
              onNodesEdgesChange={(n, e) => setGraph({nodes: n, edges: e})}
              onNotesChange={notes => setDoc(prev => prev && ({...prev, meta:{...prev.meta,notes}}))}
              onSelectNode={id => { setPickedNode(id); if (id) setRightTab('inspect') }}
              onSelectEdge={setPickedEdge}
              onInsertStepType={handleInsertStep}
              onDeleteNode={handleDeleteNode}
              onMoveStep={handleMoveStep}
              onAutoLayout={() =>
                setGraph((prev) => ({
                  ...prev,
                  nodes: layoutGraphWithDagre(prev.nodes, prev.edges, undefined, true, currentDoc.execution.root.id),
                }))
              }
              L={L}
            />
          </div>

          <aside className="wf-side-rail">
            <nav className="wf-side-tabs" aria-label={L('Studio panels', '工作台面板')}>
              {(
                [
                  ['inspect', L('Steps & Config', '步骤配置')],
                  ['verify', L('Test run', '测试运行')],
                  ['fixtures', L('Source JSON', '源文件')],
                ] as const
              ).map(([tabId, label]) => (
                <button
                  key={tabId}
                  type="button"
                  aria-current={rightTab === tabId ? 'page' : undefined}
                  onClick={() => setRightTab(tabId)}
                >
                  {label}
                </button>
              ))}
            </nav>

            <div className="wf-side-scroll">
              {(graphState?.diagnostics.length ?? 0) > 0 && (
                <div className="wf-diag-list">
                  {graphState!.diagnostics.map((d, idx) => (
                    <button
                      type="button"
                      key={idx}
                      className="wf-diag-item"
                      onClick={() => {
                        if (d.nodeId) setPickedNode(d.nodeId)
                        else if (d.edgeId) setPickedEdge(d.edgeId)
                      }}
                    >
                      <ShieldAlert size={13} />
                      <div>
                        <strong>{d.nodeId ?? d.edgeId ?? d.code}</strong>
                        <span>
                          {d.field ? `${d.field}: ` : ''}
                          {d.message}
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              )}

              {rightTab === 'inspect' && (<>
                <FlowInspector
                  block={selectedBlock}
                  document={currentDoc}
                  validateSource={validateSource}
                  apply={async (value, toolRequirement) => {
                    if (!selectedBlock) return
                    const validated = await request<FlowBlock>('/validate/node', {
                      nodeId: selectedBlock.id,
                      nodeType: selectedBlock.type,
                      value,
                    })
                    if (validated.type === 'tool' && toolRequirement) {
                      setDoc(curr => {
                        if (!curr || curr.requirements.toolSlots[validated.toolSlot]) return curr
                        const toolSlots = {...curr.requirements.toolSlots, [validated.toolSlot]: toolRequirement}
                        return {...curr, requirements: {...curr.requirements, toolSlots}, status: 'draft'}
                      })
                    }
                    setGraph((prev) => ({...prev, nodes: replaceBlockInGraph(prev.nodes, validated)}))
                    setNotice(L('Step updated. Click Save to persist.', '步骤已更新，记得点击保存使其生效。'))
                  }}
                  updateDocMeta={(patch) => {
                    setDoc((curr) => (curr ? {...curr, ...patch, status: 'draft'} : curr))
                    setNotice(L('Settings updated. Click Save to persist.', '工作流配置已更新，点击保存即可生效。'))
                  }}
                  L={L}
                />
                {selectedBlock && <div className="lg-glass wf-info-card">
                  <label className="wf-field">{L('Description', '节点描述')}
                    <TextAreaField rows={2} placeholder={L('What is this step for?', '这一步用来做什么？')}
                      value={currentDoc.meta?.nodeDescriptions?.[selectedBlock.id] ?? ''}
                      onChange={e => {
                        const value = e.target.value
                        setDoc(curr => curr && ({...curr, meta: {...curr.meta, nodeDescriptions: {...curr.meta?.nodeDescriptions, [selectedBlock.id]: value}}}))
                      }} />
                  </label>
                  {!edges.some(edge => edge.source === selectedBlock.id || edge.source === selectedBlock.id + ':exit') &&
                    <label className="wf-field">{L('Next step','下一步')}
                      <SelectField value="" onChange={e => handleInsertStep(e.target.value as StepKind, {afterNodeId:selectedBlock.id})}>
                        <option disabled value="">{L('Choose a step','选择下一个步骤')}</option>
                        {STEP_CATALOG.map(item => <option key={item.type} value={item.type}>{L(item.enTitle,item.zhTitle)}</option>)}
                      </SelectField>
                    </label>}
                  {edges.filter(edge => edge.source === selectedBlock.id || edge.source === selectedBlock.id + ':exit').map(edge => {
                    const target = nodes.find(node => node.id === edge.target)?.data.block
                    const nextName = target ? friendlyKindName(transformKind(target) ?? target.type, L) : L('Finish', '结束')
                    return <label key={edge.id} className="wf-field">
                      {L('Next step', '下一步')} · {edge.sourceHandle && edge.sourceHandle !== 'next' ? (friendlyEdgeLabel(getHandleLabels(selectedBlock)[Number(edge.sourceHandle)], L) ?? '') + ' → ' : ''}{nextName}
                      <SelectField value="" onChange={e => handleInsertStep(e.target.value as StepKind, {edgeId:edge.id})}>
                        <option value="" disabled>{L('Insert a step here', '在此连线上插入步骤')}</option>
                        {STEP_CATALOG.map(item => <option key={item.type} value={item.type}>{L(item.enTitle,item.zhTitle)}</option>)}
                      </SelectField>
                    </label>
                  })}
                </div>}
                </>
              )}

              {rightTab === 'verify' && (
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
                      if (hasUnsavedChanges) await handleSave()
                      await showRun(
                        await request<FlowRunDetail>('/' + encodeURIComponent(currentDoc.id) + '/run', {
                          inputs: parsed.value,
                          debug: true,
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
                  onDecideApproval={(approvalId, approve) =>
                    void runAction(async () => {
                      const next = await request<FlowRunDetail>('/approvals/' + encodeURIComponent(approvalId) + '/decide', {approve})
                      const detail = await request<FlowRunDetail>('/runs/' + encodeURIComponent(next.runId))
                      setRun(detail)
                      if (verifyPendingApprovalRunId === detail.runId && detail.state === 'passed') {
                        const sealedRes = await request<{verified: boolean; document: FlowDocument}>(
                          '/' + encodeURIComponent(currentDoc.id) + '/verify',
                          {runId: detail.runId},
                        )
                        if (sealedRes.verified) {
                          setDoc(sealedRes.document)
                          await refreshList()
                          setNotice(L('Workflow verification passed.', '审批通过且流程跑通，状态已更新为「已验证」。'))
                        }
                        setVerifyPendingApprovalRunId(null)
                      }
                    })
                  }
                  L={L}
                />
              )}

              {rightTab === 'fixtures' && (
                <div className="wf-inspector-stack">
                  <div className="lg-glass wf-info-card">
                    <h3>{L('Sample fixtures', '测试样例列表')}</h3>
                    {!currentDoc.fixtures.samples.length ? (
                      <p className="wf-muted-text">
                        {L('No preset samples recorded.', '暂无预设测试样例。')}
                      </p>
                    ) : (
                      <div className="wf-fixture-list">
                        {currentDoc.fixtures.samples.map((sample) => (
                          <div key={sample.id} className="wf-fixture-item">
                            <div className="wf-card-row">
                              <strong>{sample.name}</strong>
                              <span className={`gate-risk-badge ${sample.expectedAssertionsPass ? 'is-approved' : 'is-denied'}`}>
                                {sample.expectedAssertionsPass ? L('Expect pass', '预期通过') : L('Expect fail', '预期拦截')}
                              </span>
                            </div>
                            <pre className="trace-code-block">{JSON.stringify(sample.inputs, null, 2)}</pre>
                            <div className="wf-btn-row">
                              <GlassButton
                                size="sm"
                                onClick={() => {
                                  setInput(JSON.stringify(sample.inputs, null, 2))
                                  setRightTab('verify')
                                }}
                              >
                                {L('Fill into verify form', '填入测试表单')}
                              </GlassButton>
                              <GlassButton
                                size="sm"
                                tone="primary"
                                icon={<FlaskConical size={13} />}
                                onClick={() =>
                                  void runAction(async () => {
                                    await showRun(
                                      await request<FlowRunDetail>('/' + encodeURIComponent(currentDoc.id) + '/dry-run', {
                                        sampleId: sample.id,
                                      }),
                                    )
                                  })
                                }
                              >
                                <span>{L('Dry-run', '快速试跑')}</span>
                              </GlassButton>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <JsonTreeInspector
                    value={currentDoc}
                    title=".roppo-workflow.json"
                    searchable
                    defaultExpandDepth={2}
                  />
                </div>
              )}
            </div>
          </aside>
        </div>
      )}

      <FlowImportDialog
        open={importDialogOpen}
        onClose={() => setImportDialogOpen(false)}
        preview={preview}
        bindings={bindings}
        onBindingsChange={setBindings}
        busy={busy}
        error={importDialogOpen ? error : ''}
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
        error={buildOpen ? error : ''}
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
  error,
  onSubmit,
  L,
}: {
  open: boolean
  onClose: () => void
  nlDescription: string
  onNlChange: (v: string) => void
  busy: boolean
  error: string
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
            rows={4}
            placeholder={L(
              'e.g., Refer to our previous release checklist pattern and build a structured validation workflow…',
              '例如：参考我之前处理发布检查的工作模式构建工作流，输入版本号后先运行校验再等待确认…',
            )}
            value={nlDescription}
            onChange={(e) => onNlChange(e.target.value)}
          />
        </label>

        {error && (
          <div className="wf-alert-banner" role="alert">
            <ShieldAlert size={14} />
            <span>{error}</span>
          </div>
        )}

        <div className="wf-btn-row wf-btn-row-end">
          <GlassButton tone="secondary" onClick={onClose} disabled={busy}>
            {L('Cancel', '取消')}
          </GlassButton>
          <GlassButton tone="primary" disabled={!nlDescription.trim()} busy={busy} onClick={onSubmit}>
            <span>{L('Build in conversation', '在对话中构建')}</span>
          </GlassButton>
        </div>
      </div>
    </GlassModal>
  )
}
