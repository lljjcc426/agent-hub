import type { DirectAssistant } from '../../../src/direct-harness.ts'
import type { AssistantPeerEvent } from '../../../src/assistant-timeline.ts'

type Parent = Pick<DirectAssistant, 'runId' | 'parentAssistantId' | 'delegationDepth'> & {parentTaskId?: string}
export function delegatedByLead(row: Parent) {
  return (!row.parentTaskId || row.parentTaskId === row.runId) && !row.parentAssistantId && (row.delegationDepth ?? 1) === 1
}

export interface AssistantLane extends DirectAssistant {
  index: number
  ordinal: number
  depth: number
  // The lead has index -1. An absent parent belongs outside this timeline.
  parentIndex?: number
}

export function assistantLanes(assistants: readonly DirectAssistant[]): AssistantLane[] {
  const items = assistants.map((assistant, ordinal) => ({assistant, ordinal}))
  const byId = new Map(items.map(item => [item.assistant.id, item]))
  const children = new Map<string, typeof items>()
  const roots: typeof items = []
  for (const item of items) {
    const parent = byId.get(item.assistant.parentTaskId)
    if (!parent || parent === item) { roots.push(item); continue }
    const siblings = children.get(parent.assistant.id) ?? []
    siblings.push(item)
    children.set(parent.assistant.id, siblings)
  }
  const rows: AssistantLane[] = [], seen = new Set<string>()
  function visit(item: typeof items[number], parent?: AssistantLane) {
    const {assistant, ordinal} = item
    if (seen.has(assistant.id)) return
    seen.add(assistant.id)
    const fromLead = delegatedByLead(assistant)
    const row: AssistantLane = {...assistant, ordinal, index: rows.length,
      parentIndex: parent?.index ?? (fromLead ? -1 : undefined),
      depth: parent ? parent.depth + 1 : assistant.delegationDepth ?? (fromLead ? 1 : 2)}
    rows.push(row)
    for (const child of children.get(assistant.id) ?? []) visit(child, row)
  }
  for (const root of roots) visit(root)
  for (const item of items) if (!seen.has(item.assistant.id)) visit(item)
  return rows
}

export interface PeerLink extends AssistantPeerEvent { sourceIndex?: number; targetIndex?: number }

export function branchPoints(rows: readonly AssistantLane[], field: 'createdAt' | 'collectedAt') {
  const points = new Map<string, {parent: number; at: number; count: number}>()
  for (const row of rows) {
    const at = row[field], parent = row.parentIndex
    if (parent === undefined || at === undefined) continue
    const key = parent + ':' + at, previous = points.get(key)
    if (previous) previous.count++
    else points.set(key, {parent, at, count: 1})
  }
  return [...points.values()]
}

export function timelinePeerLinks(rows: readonly AssistantLane[]): PeerLink[] {
  const byId = new Map(rows.map(row => [row.id, row.index]))
  const byIdentity = new Map<string, number | undefined>()
  for (const row of rows) {
    const id = row.assistantId ?? row.id
    byIdentity.set(id, byIdentity.has(id) ? undefined : row.index)
  }
  return rows.flatMap(row => (row.peerEvents ?? []).map(event => ({
    ...event, sourceIndex: byId.get(event.sourceActivation),
    targetIndex: event.targetActivation ? byId.get(event.targetActivation) : byIdentity.get(event.to),
  }))).sort((a, b) => a.sequence - b.sequence)
}
