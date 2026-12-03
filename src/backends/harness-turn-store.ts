import { randomUUID } from 'node:crypto'
import type { EventInput, JsonObject, RunEvent, RunRecord, RunStatus, RunStore } from '#roppo-harness'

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

export interface HarnessTurnAudit {
  runId: string
  status: RunStatus
  events: (RunEvent & { observedAt: number })[]
  /** A host restart found an open turn before the core had recorded a terminal event. */
  interruptedAt?: number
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
  constructor(private readonly save: (audit: HarnessTurnAudit) => void) {}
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
    const runId = randomUUID()
    this.record = { runId, principal, requestId, status: 'running', output: null }
    this.fingerprint = fingerprint
    this.audit = { runId, status: 'running', events: [] }
    this.commit({ taskId: runId, type: 'run.started', data: {} })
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
    this.commit({ taskId: runId, type: 'run.' + status, data: {} })
    return { ...this.record }
  }
  events(principal: string, runId: string, after = 0, limit = 100) {
    if (!this.get(principal, runId)) throw Error('Harness turn is unavailable')
    return structuredClone(this.audit!.events.filter((event) => event.sequence > after).slice(0, limit))
  }
}
