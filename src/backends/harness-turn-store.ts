import { checkQuestionAnswer } from '#roppo-harness'
import { randomUUID } from 'node:crypto'
import type { ModelRequest, ToolContent } from '../model.ts'
import type { ToolDefinition, ApprovalDecision, EventInput, ExecutionJournal, HarnessTaskRef, JsonObject, RunEvent, RunRecord, RunStatus, RunStore, UserQuestionDecision } from '#roppo-harness'

/** The host and SDK have separate proposal stores. Only translate names inside the SDK. */
export function hostArtifactBindings(tools: readonly { name: string }[] = []) {
  const names = new Set(tools.map(tool => tool.name))
  const bindings = new Map<string, string>()
  for (const name of ['read_artifact', 'apply_artifact']) {
    if (!names.has(name)) continue
    let binding = 'direct_' + name, n = 0
    while (names.has(binding)) binding = 'direct_' + name + '_' + ++n
    bindings.set(name, binding)
  }
  return bindings
}

/** How long one harness user question waits for an answer before the model continues without it. */
export const harnessQuestionTimeoutMs = 300_000

export function questionPolicy(request: ModelRequest) {
  if (!request.harnessTask || request.harnessQuestions === false || request.reportOnly || request.suppliedText ||
      (request.options?.tools && !request.options.tools.includes('ask_user')) ||
      request.tools?.some(tool => tool.name === 'ask_user')) return
  return { timeoutMs: harnessQuestionTimeoutMs }
}

// Only publish the SDK question definition. Registering it as a host callback would
// bypass the SDK's validation, durable decision and timeout handling.
export function withQuestionTool(request: ModelRequest, offered: readonly ToolDefinition[]): ModelRequest {
  const question = offered.find(tool => tool.name === 'ask_user')
  if (!question || !questionPolicy(request)) return request
  return { ...request, tools: [...(request.tools ?? []), { type: 'function', ...question }] }
}

/** Live turn stores by harness run id, so the chat layer can surface pending cards and answers. */
const liveStores = new Map<string, Set<HarnessTurnStore>>()
export function liveHarnessTurnStores(runId: string): HarnessTurnStore[] {
  return [...(liveStores.get(runId) ?? [])]
}
export function liveHarnessTurnStore(runId: string): HarnessTurnStore | undefined {
  return liveStores.get(runId)?.values().next().value
}

export interface HarnessTurnAudit {
  /** For Direct, status and events describe this provider activation inside the named run. */
  scope?: 'model-turn'
  sessionId?: string
  taskId?: string
  parentTaskId?: string
  activationId?: string
  runId: string
  status: RunStatus
  events: (RunEvent & { observedAt: number })[]
  /** Durable journal checkpoints (approval/question requests and decisions) for this turn. */
  journal?: Record<string, JsonObject>
  /** A host restart found an open turn before the core had recorded a terminal event. */
  interruptedAt?: number
}

export interface HarnessActivation {
  id: string
  taskId: string
  parentTaskId?: string
  status: RunStatus | 'interrupted'
  mode: 'model-api' | 'native-codex'
}

const stringFields = ['operationId', 'callId', 'name', 'effect', 'inputDigest', 'scopeDigest', 'parentId']
const numericFields = ['step', 'round', 'index', 'calls', 'durationMs', 'bytes', 'inputBytes']

function metadata({ type, data }: EventInput): JsonObject {
  const projected: JsonObject = {}
  // The host adapter's acknowledgement contains no tool payload. Its success
  // flag distinguishes a completed callback from a host-declined operation.
  if (type === 'tool.completed' && typeof data.output === 'string' && data.output.length <= 1024) {
    try {
      const receipt = JSON.parse(data.output)
      if (typeof receipt?.success === 'boolean') projected.success = receipt.success
    } catch {}
  }
  for (const key of stringFields) if (typeof data[key] === 'string') projected[key] = data[key]
  for (const key of numericFields)
    if (typeof data[key] === 'number' && Number.isFinite(data[key])) projected[key] = data[key]
  const usage = data.usage
  if (usage && typeof usage === 'object' && !Array.isArray(usage)) {
    const totals: JsonObject = {}
    for (const [key, value] of Object.entries(usage))
      if (typeof value === 'number' && Number.isFinite(value)) totals[key] = value
    if (Object.keys(totals).length) projected.usage = totals
  }
  return projected
}

/** One host turn owns its audit, transcript and tool effects under the same history/deletion boundary. */
export class HarnessTurnStore implements RunStore {
  private record?: RunRecord
  private fingerprint?: string
  private audit?: HarnessTurnAudit
  /** Journal checkpoints for this turn. Restored from a previous audit when a turn resumes. */
  private readonly journalEntries = new Map<string, JsonObject>()
  constructor(private readonly save: (audit: HarnessTurnAudit) => void, private readonly task?: HarnessTaskRef,
    private readonly lifecycle?: {mode: HarnessActivation['mode']; save?: (activation:HarnessActivation)=>void; cardsChanged?: ()=>void},
    restoreJournal?: Record<string, JsonObject>) {
    if (restoreJournal) for (const [key, value] of Object.entries(restoreJournal)) this.journalEntries.set(key, value)
  }
  private snapshotJournal() {
    if (!this.audit) return
    this.audit.journal = Object.fromEntries(this.journalEntries)
  }
  journal(principal: string, runId: string): ExecutionJournal {
    if (!this.get(principal, runId)) throw Error('Harness turn is unavailable')
    return {
      read: (key) => this.journalEntries.get(key),
      put: (key, value, event) => {
        this.requireWriter(principal, runId)
        if (event?.type.startsWith('run.')) throw Error('Run lifecycle events belong to the host store')
        this.journalEntries.set(key, value)
        this.snapshotJournal()
        if (event) this.commit(event)
      },
      commands: () => [],
      sealTask: () => true,
    }
  }
  decideApproval(principal: string, runId: string, decision: ApprovalDecision): void {
    this.requireWriter(principal, runId)
    if (!/^[0-9a-f]{64}$/.test(decision.challenge) || !['allow', 'deny'].includes(decision.decision))
      throw Error('Invalid approval decision')
    const old = this.journalEntries.get('decision/' + decision.challenge)
    if (old) {
      if ((old as JsonObject).decision !== decision.decision) throw Error('Approval decision conflict')
      return
    }
    const request = this.journalEntries.get('approval/' + decision.challenge) as JsonObject | undefined
    if (!request) throw Error('No pending approval in this run')
    if (Date.now() >= Number(request.expiresAt) || this.journalEntries.has('tool/' + String(request.operationId)))
      throw Error('Approval is no longer pending')
    this.journalEntries.set('decision/' + decision.challenge, { ...decision })
    this.snapshotJournal()
    this.commit({ taskId: String(request.taskId), type: 'approval.decided',
      data: { ...decision, operationId: request.operationId ?? null, attemptId: request.attemptId ?? null } })
  }
  decideQuestion(principal: string, runId: string, decision: UserQuestionDecision): void {
    this.requireWriter(principal, runId)
    if (!/^[0-9a-f]{64}$/.test(decision.id) || typeof decision.answer !== 'string' || !decision.answer.trim() || decision.answer.length > 8000)
      throw Error('Invalid question answer')
    const old = this.journalEntries.get('answer/' + decision.id)
    if (old) {
      if ((old as JsonObject).answer !== decision.answer) throw Error('Question answer conflict')
      return
    }
    const request = this.journalEntries.get('question/' + decision.id) as JsonObject | undefined
    if (!request) throw Error('No pending question in this run')
    if (Date.now() >= Number(request.expiresAt)) throw Error('Question is no longer pending')
    checkQuestionAnswer(request, decision.answer)
    this.journalEntries.set('answer/' + decision.id, { ...decision })
    this.snapshotJournal()
    this.commit({ taskId: String(request.taskId), type: 'question.answered',
      data: { id: decision.id, answer: decision.answer, operationId: request.operationId ?? null, attemptId: request.attemptId ?? null } })
  }
  /** SDK-owned calls have no host result. Only a completed question is a successful SDK receipt. */
  sdkReceipt(call: { name: string; id: string }, text: string): { success: boolean; contentItems: ToolContent[] } {
    const success = call.name === 'ask_user' && this.audit?.events.findLast(event =>
      event.data.callId === call.id && event.data.name === call.name && event.type.startsWith('tool.'))?.type === 'tool.completed'
    return { success, contentItems: [{ type: 'inputText', text }] }
  }
  // Include answered and expired requests so a redelivery reaches the original decision checks.
  hasCard(kind: 'approval' | 'question', id: string): boolean {
    return this.journalEntries.has(kind + '/' + id)
  }
  /** Pending harness approval/question requests for this turn, newest first. */
  pendingCards(): { kind: 'approval' | 'question'; id: string; request: JsonObject; answered: boolean }[] {
    const cards: { kind: 'approval' | 'question'; id: string; request: JsonObject; answered: boolean }[] = []
    for (const [key, request] of this.journalEntries) {
      if (key.startsWith('approval/')) {
        const id = key.slice('approval/'.length)
        cards.push({ kind: 'approval', id, request, answered: this.journalEntries.has('decision/' + id) })
      } else if (key.startsWith('question/')) {
        const id = key.slice('question/'.length)
        cards.push({ kind: 'question', id, request, answered: this.journalEntries.has('answer/' + id) })
      }
    }
    return cards.filter((c) => !c.answered && Date.now() < Number(c.request.expiresAt))
  }
  /** The chat session this turn belongs to, when the turn is bound to a chat run. */
  get sessionId(): string | undefined {
    return this.task?.sessionId
  }
  get runId(): string | undefined {
    return this.record?.runId
  }
  get principal(): string | undefined {
    return this.record?.principal
  }
  private recordActivation(id: string, status: RunStatus) {
    if (this.task && this.lifecycle) this.lifecycle.save?.({id, status, mode: this.lifecycle.mode,
      taskId: this.task.taskId, ...(this.task.parentTaskId && {parentTaskId: this.task.parentTaskId})})
  }
  claim(principal: string, requestId: string, fingerprint: string) {
    if (this.record) {
      if (
        this.record.principal !== principal ||
        this.record.requestId !== requestId ||
        this.fingerprint !== fingerprint
      )
        throw Error('Harness turn identity changed')
      return { fresh: false, run: { ...this.record } }
    }
    const runId = this.task?.runId ?? randomUUID()
    this.record = { runId, principal, requestId, status: 'running', output: null,
      ...(this.task && {taskId: this.task.taskId, sessionId: this.task.sessionId}) }
    this.fingerprint = fingerprint
    this.audit = { runId, status: 'running', events: [],
      ...(this.task && {...this.task, scope: 'model-turn', activationId: requestId}) }
    if (this.journalEntries.size) this.snapshotJournal()
    this.commit({ taskId: this.task?.taskId ?? runId, type: this.task ? 'turn.started' : 'run.started',
      data: this.task?.parentTaskId ? {parentId: this.task.parentTaskId} : {} })
    this.recordActivation(requestId, 'running')
    const active = liveStores.get(runId) ?? new Set<HarnessTurnStore>()
    active.add(this)
    liveStores.set(runId, active)
    return { fresh: true, run: { ...this.record } }
  }
  get(principal: string, runId: string) {
    return this.record?.runId === runId && this.record.principal === principal
      ? { ...this.record }
      : undefined
  }
  private requireWriter(principal: string, runId: string) {
    if (this.get(principal, runId)?.status !== 'running') throw Error('Harness turn is unavailable')
  }
  private commit(event: EventInput) {
    const audit = this.audit!
    audit.events.push({
      sequence: audit.events.length + 1,
      taskId: event.taskId,
      type: event.type,
      observedAt: Date.now(),
      data: metadata(event),
    })
    this.save(audit)
    if (event.type.startsWith('question.') || event.type.startsWith('approval.')) this.lifecycle?.cardsChanged?.()
  }
  append(principal: string, runId: string, event: EventInput) {
    this.requireWriter(principal, runId)
    if (event.type.startsWith('run.')) throw Error('Run lifecycle events belong to the host store')
    this.commit(event)
  }
  finish(principal: string, runId: string, status: Exclude<RunStatus, 'running'>, output: string) {
    this.requireWriter(principal, runId)
    this.record = { ...this.record!, status, output }
    this.audit!.status = status
    const active = liveStores.get(runId)
    active?.delete(this)
    if (!active?.size) liveStores.delete(runId)
    this.commit({ taskId: this.task?.taskId ?? runId, type: (this.task ? 'turn.' : 'run.') + status, data: {} })
    this.recordActivation(this.record.requestId, status)
    return { ...this.record }
  }
  events(principal: string, runId: string, after = 0, limit = 100) {
    if (!this.get(principal, runId)) throw Error('Harness turn is unavailable')
    return structuredClone(this.audit!.events.filter((event) => event.sequence > after).slice(0, limit))
  }
}
