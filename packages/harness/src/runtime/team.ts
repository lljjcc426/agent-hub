import { EventEmitter, once } from 'node:events'
import type { JsonObject, ToolDefinition } from '../contracts/index.js'

const id = { type: 'string', pattern: '^[0-9a-f]{64}$' }
const inputs = (properties: JsonObject, required: string[]): JsonObject => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})
export function teamDefinitions(delegateSchema: JsonObject): ToolDefinition[] { return [
  {
    name: 'spawn_tasks',
    description:
      'Start a batch of independent or dependent assistants and return their task IDs immediately.',
    inputSchema: delegateSchema,
  },
  {
    name: 'wait_tasks',
    description: 'Wait for any or all named direct children. Returns their reports, including failures.',
    inputSchema: inputs(
      { ids: { type: 'array', minItems: 1, maxItems: 16, items: id }, mode: { enum: ['any', 'all'] } },
      ['ids', 'mode'],
    ),
  },
  {
    name: 'task_result',
    description: 'Read a direct child status or its completed report.',
    inputSchema: inputs({ id }, ['id']),
  },
  {
    name: 'message_task',
    description: 'Send a new instruction to a running direct child.',
    inputSchema: inputs({ id, text: { type: 'string', minLength: 1, maxLength: 8192 } }, ['id', 'text']),
  },
  {
    name: 'stop_task',
    description: 'Cancel a running direct child and its descendants.',
    inputSchema: inputs({ id, reason: { type: 'string', minLength: 1, maxLength: 2048 } }, ['id', 'reason']),
  },
] }

export interface TeamStore {
  /** Return a compact, current report. An admitted child may still be queued. */
  report(id: string): JsonObject
  wasObserved(owner: string, id: string): boolean
  observe(owner: string, id: string): void
}

/** Shared by the SDK loop and hosts retaining their own job records and model sessions. */
export class TaskTeam {
  private readonly groups = new Map<string, { owner: string; ids: readonly string[]; work: Promise<void>; error?: Error }>()
  private readonly owners = new Map<string, string>()
  private readonly updates = new EventEmitter().setMaxListeners(0)
  constructor(private readonly store: TeamStore) {}
  /** Call after committing a child transition. Subscription and inspection run on the same event loop. */
  changed() { this.updates.emit('change') }

  start(key: string, owner: string, ids: string[], launch: () => Promise<unknown>) {
    const groupKey = JSON.stringify([owner, key])
    const previous = this.groups.get(groupKey)
    if (previous && JSON.stringify(previous.ids) !== JSON.stringify(ids)) throw new Error('Batch task IDs changed')
    if (!previous) {
      if (ids.some(id => this.owners.has(id) && this.owners.get(id) !== owner))
        throw new Error('Task is already bound to another parent')
      for (const id of ids) this.owners.set(id, owner)
      const group: { owner: string; ids: string[]; work: Promise<void>; error?: Error } =
        { owner, ids: [...ids], work: Promise.resolve() }
      this.groups.set(groupKey, group)
      group.work = (async () => {
        try { await launch() }
        catch (error) { group.error = error instanceof Error ? error : new Error(String(error)) }
        finally { this.changed() }
      })()
    }
    return ids.map(taskId => ({ taskId }))
  }
  /** Rebind a verified terminal receipt after restart, without replaying its executor. */
  restore(owner:string,id:string) {
    if(this.owners.has(id) && !this.owns(owner,id))throw Error('Task is already bound to another parent')
    if(!['completed','failed','cancelled','interrupted'].includes(String(this.store.report(id).status)))
      throw Error('Cannot restore a live task as a completed receipt')
    this.owners.set(id,owner)
    this.groups.set(JSON.stringify([owner,'recovered',id]),{owner,ids:[id],work:Promise.resolve()})
  }
  owns(owner: string, id: string) { return this.owners.get(id) === owner }
  result(owner: string, id: string): JsonObject {
    if (!this.owns(owner, id)) throw new Error('Task is not a direct child of this parent')
    return this.store.report(id)
  }
  wasObserved(owner: string, id: string) { return this.store.wasObserved(owner, id) }
  observed(owner: string, reports: readonly JsonObject[]) {
    for (const report of reports) {
      const id = String(report.taskId)
      if (!this.owns(owner, id)) throw new Error('Task is not a direct child of this parent')
      if (!this.wasObserved(owner, id)) this.store.observe(owner, id)
    }
  }
  wait(owner: string, ids: string[], any: boolean, signal: AbortSignal) {
    return this.waitGroups(owner, any ? ids.map(id => [id]) : [ids], signal)
  }
  async waitGroups(owner: string, groups: readonly (readonly string[])[], signal: AbortSignal,
    urgent?: (report: JsonObject) => boolean) {
    const requested = groups.flat()
    if (!requested.length) return []
    const ids = [...new Set(urgent ? [...requested, ...this.pending(owner)] : requested)]
    for (;;) {
      signal.throwIfAborted()
      for (const group of this.groups.values()) if (group.owner === owner && group.error) throw group.error
      const done = ids.map(id => this.result(owner, id)).filter(report =>
        ['completed', 'cancelled', 'failed', 'interrupted'].includes(String(report.status)))
      if (urgent && done.some(urgent)) return done
      const finished = new Set(done.map(report => String(report.taskId)))
      const ready = new Set(groups.filter(group => group.every(id => finished.has(id))).flat())
      if (ready.size) return done.filter(report => ready.has(String(report.taskId)))
      await once(this.updates, 'change', { signal })
    }
  }
  pending(owner: string) {
    return [...this.owners].filter(([id, parent]) => parent === owner && !this.wasObserved(owner, id)).map(([id]) => id)
  }
  pendingGroups(owner: string) {
    const pending = new Set(this.pending(owner))
    return [...this.groups.values()].filter(g => g.owner === owner)
      .map(group => group.ids.filter(id => pending.has(id))).filter(ids => ids.length)
  }
  async settle(owner?: string) {
    for (;;) {
      const groups = [...this.groups.values()].filter(g => !owner || g.owner === owner)
      await Promise.all(groups.map(g => g.work))
      if (groups.length === [...this.groups.values()].filter(g => !owner || g.owner === owner).length) return
    }
  }
}
