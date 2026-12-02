import { mkdirSync, realpathSync } from 'node:fs'
import { directInstructions, directAssistantInstructions } from './direct-instructions.ts'
import { stableDigest } from './sources.ts'
import { basename, join } from 'node:path'
import { z } from 'zod'
import type { Runtime } from './runtime.ts'
import type { ChatConversation, ChatMessage, ChatRun } from './chat.ts'
import type { ModelRequest, ModelResult, ToolSpec } from './model.ts'
import type { SourceConfig } from './config.ts'
import { jobInput, type WorkItem, type WorkOwner } from './work.ts'
import type { TemplateEntry } from './worker-templates.ts'
import type { ToolResult } from './chat-permissions.ts'
import { terminalFacts, terminalInput, terminalRead, workspaceTerminalTool } from './terminal-contract.ts'
import { abortable } from './abortable.ts'
import { textPage } from './context-budget.ts'
import { prepareWorkspace, retainedWorkspace } from './workspace.ts'
import type { ContextManifest } from './router-memory.ts'
import { memoryToolSpecs } from './router-memory.ts'
import { browserToolSchema, browserToolDefinition } from './browser-contract.ts'
import { actionFacts, workerRisk } from './chat-permissions.ts'
import { workerDefinitions, connectionCatalogInput, connectionCallInput } from './worker-tools.ts'
import { setupWorkspace } from './onboarding.ts'
import { validRetainedPath } from './chat-file-handoff.ts'
import { chatDownloadMaxBytes } from './execution-limits.ts'
import { workbenchDirectory } from './chat-workbench-files.ts'
import {
  editCommand,
  editInput,
  fileBytes,
  filesIn,
  listInput,
  readInput,
  readPage,
  searchFiles,
  searchInput,
  sourceText,
  validateEdit,
  type EditInput
} from './direct-files.ts'

const pathInput = z.string().refine(validRetainedPath)
const shellInput = z
  .object({ command: z.string().trim().min(1).max(24000), network: z.boolean().default(false) })
  .strict()
const oneFile = z.object({ path: pathInput }).strict()
const attachmentInput = z
  .object({
    id: z.string().regex(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i),
    offset: z.number().int().nonnegative().default(0)
  })
  .strict()
const delegateInput = z
  .object({
    tasks: z
      .array(
        z
          .object({
            task: z.string().trim().min(1).max(8000),
            template: z.string().max(130).optional(),
            files: z.array(pathInput).max(24),
            proposeEdits: z.boolean().default(false)
          })
          .strict()
      )
      .min(1)
      .max(4),
    background: z.boolean().default(false)
  })
  .strict()
const mcpCatalog = workerDefinitions.find((d) => d.name === 'superagent_tools')!
const mcpCall = workerDefinitions.find((d) => d.name === 'superagent_tool')!
const mcpSpecs = [mcpCatalog, mcpCall].map((d) => ({
  type: 'function' as const,
  name: d.name,
  description: d.description,
  inputSchema: d.schema
}))
const browsing = [
  'open',
  'tabs',
  'snapshot',
  'navigate',
  'click',
  'fill',
  'press',
  'scroll',
  'back',
  'forward',
  'reload',
  'new_tab',
  'close_tab',
  'select_tab',
  'close'
]
const browserTool: ToolSpec = {
  type: 'function',
  name: 'superagent_browser',
  description:
    'Use a browser tab for this conversation. Read a snapshot for element refs and revision before interacting.',
  inputSchema: {
    ...browserToolDefinition.schema,
    properties: { ...browserToolDefinition.schema.properties, action: { type: 'string', enum: browsing } }
  }
}
const response = (value: unknown, success = true): ToolResult => ({
  success,
  contentItems: [{ type: 'inputText', text: typeof value === 'string' ? value : JSON.stringify(value) }]
})
function spec(name: string, description: string, schema: z.ZodType): ToolSpec {
  const { $schema, ...inputSchema } = z.toJSONSchema(schema, { target: 'draft-7', io: 'input' })
  return { type: 'function', name, description, inputSchema }
}
const listTool = spec(
  'direct_list',
  'List workspace file paths. Optional directory, literal path substring and pagination.',
  listInput
)
const readTool = spec(
  'direct_read',
  'Read UTF-8 text by byte offset. Use the returned revision for an edit and nextOffset for the next page.',
  readInput
)
const searchTool = spec(
  'direct_search',
  'Find literal text and line numbers in workspace files. Continue with nextOffset and nextLineOffset, or narrow directory and filename.',
  searchInput
)
const editTool = spec(
  'direct_edit',
  'Apply one exact text replacement to the revision returned by direct_read. For a new file in an existing directory set revision to new and oldText to an empty string.',
  editInput
)
const proposeTool = spec(
  'direct_propose',
  'Stage a suggested edit to a supplied snapshot. The main agent reviews the proposal.',
  editInput
)
const shellTool = spec(
  'superagent_shell',
  'Run a command in the configured workspace sandbox and collect its exit code and output.',
  shellInput
)
const receiptInput = z
  .object({
    resource: z.string().startsWith('model-tool-receipt/').max(1000),
    offset: z.number().int().nonnegative().default(0),
    limit: z.number().int().min(1).max(16000).default(4000)
  })
  .strict()
const receiptTool = spec(
  'superagent_read',
  'Page through the exact model-tool-receipt resource returned for a large result. Continue from nextOffset.',
  receiptInput
)
const jobTool = spec(
  'superagent_job',
  'Read, wait for or stop a job started in this turn. Use offset and limit to page through command output.',
  jobInput
)
const deliverTool = spec(
  'direct_deliver',
  'Publish this workspace file as a downloadable version in this conversation.',
  oneFile
)
const attachmentTool = spec(
  'direct_attachment',
  'Read a file attached to this conversation. Text results can be paged.',
  attachmentInput
)
const delegateTool = spec(
  'direct_delegate',
  'Run up to four independent temporary assistants in parallel on named workspace file snapshots. Choose an installed role template if requested. Set background to work independently and collect each job with superagent_job. Each receives only its task and selected files.',
  delegateInput
)
const report = (error: unknown) => (error instanceof Error ? error.message : String(error))
type Materials = Awaited<ReturnType<typeof sourceText>>[]
type ChildInput = {
  task: string
  materials: Materials
  proposeEdits: boolean
  template?: { id: string; digest: string; instructions: string }
}
type Active = {
  conversationId: string
  controller: AbortController
  owner?: WorkOwner
  outstanding: Set<string>
  attachments: Set<string>
  joining: boolean
  finished: Promise<void>
}
type OwnerKey = Pick<WorkOwner, 'ticketId' | 'assignmentId' | 'agentId'>
export interface DirectAssistant {
  id: string
  state: string
  createdAt: number
  task: string
  template?: string
  report?: string
  error?: string
}

const ticket = (id: string) => 'direct:' + id

export class DirectHarness {
  private active = new Map<string, Active>()
  private decisions = new Map<string, () => void>()
  private preparing = new Map<string, { task: Promise<string>; controller: AbortController; users: number }>()
  constructor(
    private host: Runtime,
    private infer: (request: ModelRequest) => Promise<ModelResult>
  ) {}
  canStart(conversationId: string) {
    return (
      this.active.size < 4 && ![...this.active.values()].some((run) => run.conversationId === conversationId)
    )
  }
  private context(id: string) {
    const run = this.host.store.get<ChatRun>('chat-run', id)
    const conversation = run && this.host.store.get<ChatConversation>('chat-conversation', run.conversationId)
    const source = conversation && this.host.sources.get(conversation.sourceId)?.config
    if (
      !run ||
      run.executionMode !== 'direct' ||
      !conversation ||
      conversation.executionMode !== 'direct' ||
      conversation.archived ||
      run.cancelRequested ||
      run.cancelled ||
      this.host.memory.cleanup.blocked('chat-conversation', conversation.id, conversation) ||
      !source?.enabled ||
      !source.capabilities.events ||
      source.kind !== 'local' ||
      !source.allowedActors.includes(conversation.actor)
    )
      throw Error('This direct conversation no longer owns this turn')
    const mandate = this.host.routerIngress.directAuthority(id, conversation.discussion)
    if (mandate.actor.source !== source.id || mandate.actor.id !== conversation.actor)
      throw Error('Direct Chat principal changed')
    if (!this.host.chat.acceptsProjectSource(source.id, 'direct', run.router?.backendId, conversation.actor))
      throw Error('Direct model no longer has access to the source')
    if (conversation.directSession?.contextId) {
      const manifest = this.host.store.get<ContextManifest>(
        'context-manifest',
        conversation.directSession.contextId
      )
      if (!manifest) throw Error('Previous session context is unavailable')
      this.host.memory.validate(manifest)
    }
    if (conversation.project && realpathSync(source.cwd) !== conversation.project)
      throw Error('Project source changed')
    return { run, conversation, source }
  }
  workspace(conversation: ChatConversation, source: SourceConfig) {
    const binding = conversation.directSession ?? conversation.directPrepared
    const root = setupWorkspace(this.host.config, source.cwd)
    if (!binding || root !== binding.sourceRoot) throw Error('Direct workspace source changed')
    const expected =
      source.sandbox === 'read-only' || source.workspace?.mode === 'source'
        ? root
        : retainedWorkspace(this.host.config.stateDir, conversation.directWorkspaceId ?? conversation.id)
    if (expected !== binding.cwd) throw Error('Direct workspace binding changed')
    return expected
  }
  async prepare(conversation: ChatConversation, source: SourceConfig, ticketId: string, signal?: AbortSignal) {
    signal?.throwIfAborted()
    if (conversation.directSession || conversation.directPrepared) return this.workspace(conversation, source)
    const key = conversation.directWorkspaceId ?? conversation.id
    const sourceRoot = setupWorkspace(this.host.config, source.cwd)
    let pending = this.preparing.get(key)
    if (!pending) {
      const controller = new AbortController()
      const task = prepareWorkspace(this.host.config, source, ticketId, controller.signal, key)
        .finally(() => this.preparing.delete(key))
      pending = { task, controller, users: 0 }
      this.preparing.set(key, pending)
    }
    pending.users++
    let cwd: string
    try { cwd = await abortable(pending.task, signal) }
    finally { if (--pending.users === 0 && signal?.aborted) pending.controller.abort(signal.reason) }
    const current = this.host.store.get<ChatConversation>('chat-conversation', conversation.id)
    if (!current || current.archived || current.sourceId !== source.id ||
        this.host.memory.cleanup.blocked('chat-conversation', current.id, current)) throw Error('Conversation is unavailable')
    if (!current.directSession && !current.directPrepared)
      this.host.store.put('chat-conversation', current.id, { ...current, directPrepared: { cwd, sourceRoot } })
    return this.workspace({ ...current, directPrepared: { cwd, sourceRoot } }, source)
  }
  valid(owner: OwnerKey | WorkOwner) {
    const id = owner.assignmentId,
      active = this.active.get(id)
    if (!active?.owner || active.controller.signal.aborted || owner.ticketId !== ticket(id)) return false
    try {
      const { conversation, source } = this.context(id),
        root = this.workspace(conversation, source)
      if (
        'cwd' in owner &&
        (root !== owner.cwd || (owner.sandbox === 'workspace-write' && source.sandbox !== 'workspace-write'))
      )
        return false
      if (owner.agentId) {
        const child = this.host.store.get<WorkItem>('work', owner.agentId)
        return (
          !!child &&
          child.kind === 'agent' &&
          child.state === 'running' &&
          !child.agentId &&
          child.ticketId === owner.ticketId &&
          child.assignmentId === id
        )
      }
      return true
    } catch {
      return false
    }
  }
  private assert(owner: WorkOwner, signal: AbortSignal) {
    signal.throwIfAborted()
    if (!this.valid(owner)) throw Error('Direct task authorization ended')
  }
  connections(owner: WorkOwner) {
    if (owner.agentId || !this.valid(owner)) return []
    const configured = this.host.config.execution.direct?.toolConnections ?? []
    const granted = this.context(owner.assignmentId).run.router?.options?.toolConnections ?? []
    return granted.filter(
      (id) =>
        configured.includes(id) &&
        ['stdio', 'http'].includes(this.host.config.toolConnections[id]?.transport.kind ?? '')
    )
  }
  attachmentPaths(owner: WorkOwner) {
    if (owner.agentId || !this.valid(owner)) return []
    return [...this.active.get(owner.assignmentId)!.attachments].map(
      (id) => this.host.chat.uploads.authorize(id, { chatTriggerId: owner.assignmentId }).path
    )
  }
  browserPrincipal(owner: WorkOwner) {
    const ctx = this.context(owner.assignmentId)
    if (
      owner.agentId ||
      !this.valid(owner) ||
      !this.host.config.work.network ||
      !this.host.config.browser.enabled ||
      ctx.run.router?.options?.browser?.enabled === false ||
      this.host.config.execution.direct?.browser?.enabled === false
    )
      throw Error('Browser unavailable for this turn')
    return ctx
  }
  reconcile() {
    for (const [id, active] of this.active) {
      try {
        this.context(id)
      } catch {
        active.controller.abort(Error('Conversation authorization changed'))
      }
    }
  }
  recover() {
    for (const row of this.host.store.db
      .prepare(
        "SELECT json_extract(payload,'$.triggerId') AS id,json_extract(payload,'$.conversationId') AS conversation FROM jobs WHERE kind='direct' AND state='uncertain'"
      )
      .all()) {
      const run = this.host.store.get<ChatRun>('chat-run', String(row.id))
      if (run && run.recovery?.state !== 'held') this.host.chat.recovery(run.id, { state: 'held' })
      for (const action of this.host.permissions.forChat(String(row.conversation)))
        if (action.actor.runId === row.id) this.host.permissions.cancel(action.id)
    }
  }
  assistantsByRun(runIds: ReadonlySet<string>) {
    const groups = new Map<string, DirectAssistant[]>()
    if (!runIds.size) return groups
    const rows = this.host.store.db.prepare(`
      SELECT id, json_extract(body,'$.ticketId') AS ticketId, json_extract(body,'$.state') AS state,
        json_extract(body,'$.createdAt') AS createdAt,
        json_extract(body,'$.prompt') ->> '$.task' AS task, json_extract(body,'$.prompt') ->> '$.template.id' AS template,
        json_extract(body,'$.result.report') AS report, json_extract(body,'$.error') AS error
      FROM records WHERE kind='work' AND json_extract(body,'$.ticketId') IN (SELECT value FROM json_each(?))
        AND json_extract(body,'$.kind')='agent' AND json_valid(json_extract(body,'$.prompt')) ORDER BY rowid
    `).all(JSON.stringify([...runIds].map(ticket)))
    for (const row of rows) {
      const runId = String(row.ticketId).slice('direct:'.length)
      const group = groups.get(runId) ?? []
      group.push({
        id: String(row.id), state: String(row.state), createdAt: Number(row.createdAt),
        task: String(row.task ?? ''), template: row.template ? String(row.template) : undefined,
        report: row.report ? String(row.report) : undefined, error: row.error ? String(row.error) : undefined
      })
      groups.set(runId, group)
    }
    return groups
  }
  async stopAssistant(runId: string, jobId: string) {
    const owner = this.active.get(runId)?.owner,
      item = this.host.store.get<WorkItem>('work', jobId)
    if (!owner || item?.kind !== 'agent' || item.assignmentId !== runId || !this.valid(owner))
      throw Error('This assistant is no longer running')
    await this.host.work.stop(owner, jobId)
  }
  decision(id: string) {
    this.decisions.get(id)?.()
  }
  close() {
    for (const preparation of this.preparing.values()) preparation.controller.abort(Error('Host stopped during workspace setup'))
    for (const active of this.active.values()) active.controller.abort(Error('Host stopped during this turn'))
  }
  async cancel(id: string) {
    const active = this.active.get(id)
    active?.controller.abort(Error('Stopped by user'))
    if (active) await active.finished
    this.host.store.jobState(ticket(id), 'cancelled')
  }
  private async effect(
    owner: WorkOwner,
    name: string,
    args: Record<string, unknown>,
    facts: Record<string, string>,
    signal: AbortSignal,
    perform: (id: string) => Promise<ToolResult>
  ) {
    const actor = () => {
      this.assert(owner, signal)
      const actor = this.host.chat.permissionActor(owner.assignmentId)
      if (!actor) throw Error('Chat permission expired')
      return actor
    }
    const invoke = () =>
      this.host.permissions.run(actor(), name, args, facts, async (id) => {
        actor()
        return perform(id)
      })
    const result = await invoke()
    if (result.permission !== 'pending') return result
    const { id } = JSON.parse(result.contentItems[0]!.text!)
    const wait = new Promise<void>((resolve) => this.decisions.set(id, resolve))
    try {
      if (this.host.permissions.get(id)?.phase === 'pending') await abortable(wait, signal)
      return await invoke()
    } finally {
      this.decisions.delete(id)
    }
  }
  private readReceipt(owner: WorkOwner, args: unknown) {
    const { resource, offset, limit } = receiptInput.parse(args),
      id = resource.slice('model-tool-receipt/'.length)
    const row = this.host.store.get<{
      triggerId: string
      agentId?: string
      contextId?: string
      result: unknown
    }>('model-tool-receipt', id)
    if (
      !row ||
      row.agentId !== owner.agentId ||
      this.host.memory.cleanup.blocked('model-tool-receipt', id, row)
    )
      throw Error('Tool receipt unavailable')
    if (this.context(row.triggerId).conversation.id !== this.context(owner.assignmentId).conversation.id)
      throw Error('Tool receipt belongs to another conversation')
    if (row.contextId) {
      const manifest = this.host.store.get<ContextManifest>('context-manifest', row.contextId)
      if (!manifest) throw Error('Tool receipt context expired')
      this.host.memory.validate(manifest)
    }
    return response({ ...textPage(JSON.stringify(row.result), offset, limit), resource })
  }
  private receipt(view: ReturnType<Runtime['work']['read']>) {
    return {
      id: view.id,
      state: view.state,
      exitCode: view.exitCode,
      output: view.output,
      nextOffset: view.nextOffset,
      result: view.result,
      error: view.error
    }
  }
  private async collect(owner: WorkOwner, job: { id: string }, signal: AbortSignal) {
    for (;;) {
      this.assert(owner, signal)
      const view = await this.host.work.wait(owner, job.id, 5000)
      if (view.state !== 'starting' && view.state !== 'running') return this.receipt(view)
    }
  }
  private async delegate(owner: WorkOwner, args: unknown, signal: AbortSignal) {
    const { run } = this.context(owner.assignmentId)
    if (!run.allowSubagents || owner.agentId)
      throw Error('The user has not enabled temporary assistants for this turn')
    const { tasks, background } = delegateInput.parse(args),
      active = this.active.get(owner.assignmentId)!
    if (tasks.length > this.host.config.work.maxAgents)
      throw Error('Too many concurrent assistants for this host')
    // Capture all material before starting any child, including uncommitted workspace edits.
    const captured: ChildInput[] = []
    for (const task of tasks) {
      const materials: Materials = []
      let bytes = 0
      for (const path of new Set(task.files)) {
        this.assert(owner, signal)
        const file = await sourceText(owner.cwd, path)
        bytes += Buffer.byteLength(file.text)
        if (bytes > 512 * 1024)
          throw Error('Selected material exceeds 512 KiB; narrow the files for this assistant')
        materials.push(file)
      }
      const entry = task.template
        ? this.host.store.get<TemplateEntry>('worker-template', task.template)
        : undefined
      if (task.template && (!entry || entry.removedAt))
        throw Error('The selected assistant template is unavailable')
      const template = entry
        ? { id: task.template!, digest: entry.manifest.digest, instructions: entry.manifest.instructions }
        : undefined
      captured.push({ task: task.task, materials, proposeEdits: task.proposeEdits, template })
    }
    const jobs = await Promise.all(
      captured.map(async (child, index) => {
        this.assert(owner, signal)
        const key = JSON.stringify([
          index,
          child.task,
          child.proposeEdits,
          child.template?.digest,
          child.materials.map((f) => [f.path, f.revision])
        ])
        const item = await this.host.work.agent(owner, JSON.stringify(child), stableDigest(key))
        if (background && !active.joining) {
          active.outstanding.add(item.id)
          return { id: item.id, state: item.state }
        }
        const receipt = await this.collect(owner, item, signal)
        active.outstanding.delete(item.id)
        return receipt
      })
    )
    return response(jobs)
  }
  async child(item: WorkItem, signal: AbortSignal) {
    const owner: WorkOwner = {
      ticketId: item.ticketId,
      assignmentId: item.assignmentId,
      cwd: item.cwd,
      sandbox: 'read-only',
      depth: 1,
      agentId: item.id,
      network: false
    }
    this.assert(owner, signal)
    const { run, conversation } = this.context(item.assignmentId)
    if (!run.allowSubagents) throw Error('Temporary assistants are disabled on this turn')
    const input = JSON.parse(item.prompt!) as ChildInput,
      edits: EditInput[] = []
    const get = (path: string) => {
      const material = input.materials.find((f) => f.path === path)
      if (!material) throw Error('File is outside this assistant snapshot')
      return material
    }
    const modelCwd = join(this.host.config.stateDir, 'direct-assistants')
    mkdirSync(modelCwd, { recursive: true, mode: 0o700 })
    const result = await this.infer({
      directTurn: true,
      role: 'subagent',
      managed: true,
      sandbox: 'read-only',
      privateState: this.host.config.stateDir,
      backendId: conversation.directSession?.backendId,
      model: conversation.directSession?.model,
      options: {},
      schema: {},
      cwd: modelCwd,
      signal,
      activity: { triggerId: run.id, sourceId: conversation.sourceId, agentId: item.id },
      archiveOnComplete: true,
      instructions: directAssistantInstructions,
      input: JSON.stringify({
        task: input.task,
        roleGuidance: input.template?.instructions,
        files: input.materials.map(({ path, revision }) => ({ path, revision }))
      }),
      tools: [readTool, receiptTool, ...(input.proposeEdits ? [proposeTool] : [])],
      onTool: async (name, args) => {
        this.assert(owner, signal)
        try {
          if (name === receiptTool.name) return this.readReceipt(owner, args)
          if (name === 'direct_read') {
            const page = readInput.parse(args),
              file = get(page.path),
              bytes = Buffer.from(file.text)
            const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
              bytes.subarray(page.offset, page.offset + page.limit),
              { stream: page.offset + page.limit < bytes.length }
            )
            const end = page.offset + Buffer.byteLength(text)
            return response({
              path: file.path,
              revision: file.revision,
              text,
              nextOffset: end < bytes.length ? end : null
            })
          }
          if (name === 'direct_propose' && input.proposeEdits) {
            const edit = editInput.parse(args)
            validateEdit(edit, get(edit.path))
            if (edits.length >= 12) throw Error('Proposal limit reached')
            edits.push(edit)
            return response({ staged: true, path: edit.path })
          }
          throw Error('Tool is outside this assistant snapshot')
        } catch (error) {
          return response(report(error), false)
        }
      },
      onThread: (threadId) => {
        this.assert(owner, signal)
        this.host.store.put('work', item.id, {
          ...this.host.store.get<WorkItem>('work', item.id)!,
          threadId,
          modelCwd
        })
      }
    })
    this.assert(owner, signal)
    return { threadId: result.threadId, result: { report: result.text, proposedEdits: edits } }
  }
  private async call(owner: WorkOwner, name: string, args: unknown, signal: AbortSignal) {
    this.assert(owner, signal)
    try {
      switch (name) {
        case 'direct_list': {
          const { directory, pattern, limit, offset } = listInput.parse(args)
          const { files, truncated } = await filesIn(owner.cwd, directory, pattern)
          return response({
            files: files.slice(offset, offset + limit),
            truncated,
            nextOffset: files.length > offset + limit ? offset + limit : null
          })
        }
        case 'direct_read':
          return response(await readPage(owner.cwd, readInput.parse(args)))
        case 'direct_search':
          return response(await searchFiles(owner.cwd, searchInput.parse(args), signal))
        case 'direct_attachment': {
          const { id, offset } = attachmentInput.parse(args)
          const value = this.host.chat.uploads.directRead(id, owner.assignmentId, offset)
          this.active.get(owner.assignmentId)!.attachments.add(id)
          if (value.kind === 'image')
            return {
              success: true,
              contentItems: [
                { type: 'inputImage' as const, imageUrl: 'data:' + value.mimeType + ';base64,' + value.data }
              ]
            }
          return response(value)
        }
        case 'router_memory': {
          const { conversation } = this.context(owner.assignmentId),
            trigger = this.host.store.triggers.get(owner.assignmentId)!
          const scoped = this.host.scopes.context(trigger, conversation.discussion)
          if (!scoped || !this.host.agentMemory.enabled(scoped))
            throw Error('Memory is unavailable for this entry')
          const result = await this.host.agentMemory.tool(scoped, args)
          if (
            result &&
            typeof result === 'object' &&
            'items' in result &&
            Array.isArray(result.items) &&
            conversation.directSession?.contextId
          ) {
            const manifest = this.host.store.get<ContextManifest>(
              'context-manifest',
              conversation.directSession.contextId
            )!
            for (const fact of result.items)
              if (!manifest.facts.some((f) => f.id === fact.id))
                manifest.facts.push({ id: fact.id, revision: fact.revision })
            this.host.store.put('context-manifest', manifest.id, manifest)
          }
          this.assert(owner, signal)
          return response(result)
        }
        case 'superagent_tools': {
          const { connection, tool } = connectionCatalogInput.parse(args)
          if (!this.connections(owner).length) throw Error('No MCP connections were granted')
          return response(await this.host.toolConnections.catalog(owner, { connection, tool }))
        }
        case 'superagent_tool': {
          const input = connectionCallInput.parse(args)
          if (!this.connections(owner).includes(input.connection))
            throw Error('MCP connection was not granted')
          const info = await this.host.toolConnections.permission(owner, input.connection, input.tool)
          const perform = async (id: string) => {
            this.assert(owner, signal)
            const current = await this.host.toolConnections.permission(owner, input.connection, input.tool)
            if (current.version !== info.version) throw Error('The MCP tool changed during approval')
            return this.host.toolConnections.call(owner, { ...input, requestId: id })
          }
          return info.readOnly
            ? await perform(input.requestId)
            : await this.effect(
                owner,
                name,
                input,
                {
                  ...actionFacts(name, input),
                  connection: input.connection,
                  tool: input.tool,
                  version: info.version
                },
                signal,
                perform
              )
        }
        case 'superagent_browser': {
          this.browserPrincipal(owner)
          const input = browserToolSchema.parse(args)
          if (!browsing.includes(input.action) || input.profileId || input.credentialId || input.download)
            throw Error('Use a task-owned browser tab for this action')
          const perform = async (id: string) => {
            this.assert(owner, signal)
            return response(await this.host.browser.tool(owner, { ...input, requestId: id }))
          }
          const risk = workerRisk(name, input)
          return risk
            ? await this.effect(owner, name, input, risk, signal, perform)
            : await perform(input.requestId)
        }
        case 'superagent_read':
          return this.readReceipt(owner, args)
        case 'superagent_job': {
          const input = jobInput.parse(args)
          if (input.action === 'stop') await this.host.work.stop(owner, input.id)
          if (input.action === 'wait') await this.host.work.wait(owner, input.id, input.yieldMs)
          const view = this.host.work.read(owner, input.id, input.offset, input.limit)
          if (view.state !== 'starting' && view.state !== 'running')
            this.active.get(owner.assignmentId)?.outstanding.delete(input.id)
          return response(this.receipt(view))
        }
        case 'direct_delegate':
          return await this.delegate(owner, args, signal)
        case 'direct_deliver': {
          const { path } = oneFile.parse(args),
            bytes = await fileBytes(owner.cwd, path, chatDownloadMaxBytes)
          this.assert(owner, signal)
          return response(this.host.chat.deliverDirect(owner.assignmentId, basename(path), bytes))
        }
        case 'workspace_terminal': {
          const input = terminalInput.parse(args)
          const { conversation } = this.context(owner.assignmentId)
          const invoke = async (operation?: string) => {
            this.assert(owner, signal)
            const scope = this.host.chat.terminalScope(conversation.id, conversation.owner)
            if (scope.cwd !== owner.cwd) throw Error('Terminal workspace changed')
            return response(await this.host.terminals.agent(scope, input, operation, 'primary', signal))
          }
          return terminalRead(input.action) ? await invoke()
            : await this.effect(owner, name, input, { ...terminalFacts(input), cwd: owner.cwd }, signal, invoke)
        }
        case 'superagent_shell':
        case 'direct_edit': {
          if (this.host.config.work.sandboxDriver === 'disabled')
            throw Error('Managed commands are disabled on this host')
          const input = name === 'direct_edit' ? editInput.parse(args) : shellInput.parse(args)
          if ('path' in input) {
            if (owner.sandbox !== 'workspace-write') throw Error('This workspace is read-only')
            if (input.revision === 'new')
              await workbenchDirectory(owner.cwd, input.path.split('/').slice(0, -1).join('/'))
            else validateEdit(input, await sourceText(owner.cwd, input.path))
          }
          const network = 'network' in input && input.network
          if (network && !this.host.config.work.network)
            throw Error('Network access is disabled on this host')
          const shellOwner = { ...owner, network }
          const command = 'command' in input ? input.command : editCommand(owner.cwd, input)
          const facts: Record<string, string> =
            'command' in input
              ? { command: input.command, cwd: owner.cwd, ...(network ? { access: 'network' } : {}) }
              : { path: input.path, revision: input.revision, change: input.newText.slice(0, 1000) }
          return await this.effect(owner, name, input, facts, signal, async (id) => {
            const item = await this.host.work.shell(shellOwner, command, id, 0)
            const receipt = await this.collect(owner, item, signal)
            return response(receipt, receipt.state === 'completed' && receipt.exitCode === 0)
          })
        }
        default:
          throw Error('Tool is unavailable for this direct turn')
      }
    } catch (error) {
      signal.throwIfAborted()
      return response(report(error), false)
    }
  }
  async execute(id: string, conversationId: string) {
    const controller = new AbortController()
    let finish!: () => void
    const finished = new Promise<void>((resolve) => {
      finish = resolve
    })
    const active: Active = {
      conversationId,
      controller,
      finished,
      outstanding: new Set(),
      attachments: new Set(),
      joining: false
    }
    this.active.set(id, active)
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(this.host.config.turnTimeoutMs)])
    const store = this.host.store,
      job = ticket(id)
    try {
      const { run, conversation, source } = this.context(id)
      if (conversation.id !== conversationId) throw Error('Conversation binding changed')
      const sourceRoot = setupWorkspace(this.host.config, source.cwd)
      const cwd = await this.prepare(conversation, source, id, signal)
      signal.throwIfAborted()
      const current = this.context(id).conversation
      const binding = current.directSession ?? {
        cwd,
        sourceRoot,
        backendId: run.router?.backendId,
        model: run.router?.model
      }
      if (binding.backendId !== run.router?.backendId || binding.model !== run.router?.model)
        throw Error('The model binding changed. Start a new direct conversation for the new model.')
      store.put('chat-conversation', current.id, { ...current, directSession: binding })
      const owner: WorkOwner = {
        ticketId: job,
        assignmentId: id,
        cwd,
        sandbox: source.sandbox,
        depth: 0,
        network: this.host.config.work.network
      }
      active.owner = owner
      const message = store.get<ChatMessage>('chat-message', 'user:' + id)!
      for (const file of message.attachments ?? []) active.attachments.add(file.id)
      const trigger = store.triggers.get(id)!,
        scoped = this.host.scopes.context(trigger, conversation.discussion)
      let tools = [listTool, searchTool, readTool, deliverTool, attachmentTool, receiptTool, jobTool]
      if (scoped && this.host.agentMemory.enabled(scoped)) tools.push(...memoryToolSpecs)
      if (this.connections(owner).length) tools.push(...mcpSpecs)
      if (
        this.host.config.browser.enabled &&
        this.host.config.work.network &&
        run.router?.options?.browser?.enabled !== false
      )
        tools.push(browserTool)
      if (this.host.config.work.sandboxDriver !== 'disabled') {
        tools.push(shellTool)
        if (this.host.terminals.enabled) tools.push(workspaceTerminalTool)
        if (source.sandbox === 'workspace-write') tools.push(editTool)
      }
      if (run.allowSubagents) tools.push(delegateTool)
      if (run.startPlan)
        tools = tools.filter((tool) =>
          [listTool, readTool, searchTool, attachmentTool, receiptTool].includes(tool)
        )
      const grant = () => this.assert(owner, signal)
      const quote = message.quote ? this.host.chat.directQuote(conversation, message.quote) : undefined
      const templates = run.allowSubagents
        ? store
            .list<TemplateEntry>('worker-template')
            .filter((entry) => !entry.removedAt)
            .map(({ manifest }) => ({ id: manifest.id + '@' + manifest.version, label: manifest.label }))
        : undefined
      const payload = {
        message: message.text,
        checkpointContext: binding.threadId ? undefined : this.host.chat.forkContext(conversation),
        assistantTemplates: templates?.length ? templates : undefined,
        allowSubagents: run.allowSubagents === true,
        planOnly: run.startPlan === true,
        quote,
        attachments: message.attachments?.map(({ id, name }) => ({ id, name })),
        workspace: cwd
      }
      let input = JSON.stringify(payload)
      if (scoped) {
        this.host.memory.ingest(scoped)
        if (this.host.agentMemory.enabled(scoped)) {
          this.host.memory.captureExplicit(scoped)
          this.host.agentMemory.observe(scoped)
          await this.host.agentMemory.prepare(scoped, trigger.text)
        }
        grant()
        const packet = this.host.memory.build(scoped, payload, binding.backendId ?? 'direct')
        this.host.memory.bindInputs(scoped, packet.manifest, [id])
        if (binding.contextId)
          this.host.memory.inherit(
            packet.manifest,
            store.get<ContextManifest>('context-manifest', binding.contextId)!
          )
        binding.contextId = packet.manifest.id
        store.put('chat-conversation', conversation.id, {
          ...this.context(id).conversation,
          directSession: binding
        })
        this.host.agentMemory.recordManifest(scoped, packet.manifest)
        input = packet.input
      } else if (binding.contextId) throw Error('The previous scope is unavailable')
      const request: ModelRequest = {
        directTurn: true,
        role: 'worker',
        schema: {},
        managed: true,
        allowNativeTools: false,
        options: run.router?.options ?? {},
        contextId: binding.contextId,
        cwd,
        backendId: binding.backendId,
        model: binding.model,
        threadId: binding.threadId,
        sandbox: 'read-only',
        privateState: this.host.config.stateDir,
        instructions: directInstructions(tools, run.startPlan === true, run.skill?.instructions),
        input,
        signal,
        activity: { triggerId: id, sourceId: source.id },
        tools,
        onTool: async (name, args) => {
          grant()
          if (!tools.some((tool) => tool.name === name))
            return response('Tool is unavailable for this turn', false)
          const result = await this.call(owner, name, args, signal)
          grant()
          return result
        },
        onOutput: (event) => this.host.chat.output(job, id, event, grant),
        onThread: (threadId) => {
          grant()
          const c = this.context(id).conversation
          store.put('chat-conversation', c.id, { ...c, directSession: { ...binding, threadId } })
        }
      }
      let result = await this.infer(request)
      if (active.outstanding.size) {
        active.joining = true
        const completed = await Promise.all(
          [...active.outstanding].map((id) => this.collect(owner, { id }, signal))
        )
        grant()
        active.outstanding.clear()
        const update = {
          message:
            'The background assistants finished. Review their reports, verify any changes and complete the original request.',
          allowSubagents: run.allowSubagents === true,
          completed
        }
        result = await this.infer({ ...request, threadId: result.threadId, input: JSON.stringify(update) })
      }
      grant()
      store.atomic(() => {
        this.host.chat.reply(job, id, result.text)
        store.jobState(job, 'done')
      })
    } catch (error) {
      const run = store.get<ChatRun>('chat-run', id)
      store.jobState(
        job,
        run?.cancelRequested ? 'cancelled' : controller.signal.aborted ? 'uncertain' : 'failed',
        report(error).slice(0, 500)
      )
      if (!run?.cancelRequested && !controller.signal.aborted) {
        try {
          this.context(id)
          this.host.chat.reply(job, id, report(error).slice(0, 500))
        } catch {
          /* The revoked Chat can no longer receive output. */
        }
      }
    } finally {
      this.host.chat.endOutput(job)
      this.host.toolConnections.cancel(job)
      this.host.browser.endAssignment(job, id)
      for (const action of this.host.permissions.forChat(conversationId))
        if (action.actor.runId === id) this.host.permissions.cancel(action.id)
      try {
        await this.host.work.endAssignment(job, id)
      } finally {
        this.active.delete(id)
        finish()
      }
    }
  }
}
