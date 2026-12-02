import { setTimeout as delay } from 'node:timers/promises'
import type { JsonObject, ToolDefinition } from '../contracts/index.js'
import type { ExecutionLog } from './journal.js'
import { delegateSchema } from './delegate.js'

const id = { type: 'string', pattern: '^[0-9a-f]{64}$' }
const inputs = (properties: JsonObject, required: string[]): JsonObject => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})
export const teamTools: ToolDefinition[] = [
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
]

/** Each parent can subscribe only to its own children. A batch's rejection is always joined. */
export class Team {
  private readonly groups = new Map<string, { owner: string; work: Promise<void>; error?: Error }>()
  private readonly owners = new Map<string, string>()
  constructor(private readonly log: ExecutionLog) {}
  start(key: string, owner: string, ids: string[], launch: () => Promise<unknown>) {
    if (!this.groups.has(key)) {
      for (const id of ids) this.owners.set(id, owner)
      const group: { owner: string; work: Promise<void>; error?: Error } = { owner, work: Promise.resolve() }
      this.groups.set(key, group)
      group.work = launch()
        .then(() => {})
        .catch((error) => {
          group.error = error instanceof Error ? error : new Error(String(error))
        })
    }
    return ids.map((id) => ({ taskId: id }))
  }
  result(owner: string, id: string) {
    if (this.owners.get(id) !== owner) throw new Error('Task is not a direct child of this parent')
    const task = this.log.read('task/' + id)
    return task?.phase === 'done'
      ? (task.report as JsonObject)
      : { taskId: id, status: task ? 'running' : 'queued' }
  }
  private done(report: JsonObject) {
    return ['completed', 'cancelled', 'failed'].includes(String(report.status))
  }
  wasObserved(owner: string, id: string) {
    return !!this.log.read('observed/' + owner + '/' + id)
  }
  observed(owner: string, reports: readonly JsonObject[]) {
    for (const report of reports) {
      const key = 'observed/' + owner + '/' + report.taskId
      if (!this.log.read(key)) this.log.commit(key, { done: true })
    }
  }
  async wait(owner: string, ids: string[], any: boolean, signal: AbortSignal) {
    if (!ids.length) return []
    for (;;) {
      signal.throwIfAborted()
      for (const group of this.groups.values()) if (group.owner === owner && group.error) throw group.error
      const complete = ids.map((id) => this.result(owner, id)).filter((report) => this.done(report))
      if (any ? complete.length > 0 : complete.length === ids.length) return complete
      await delay(25, undefined, { signal })
    }
  }
  pending(owner: string) {
    return [...this.owners]
      .filter(([id, parent]) => parent === owner && !this.log.read('observed/' + owner + '/' + id))
      .map(([id]) => id)
  }
  async settle(owner?: string) {
    while (true) {
      const groups = [...this.groups.values()].filter((g) => !owner || g.owner === owner)
      await Promise.all(groups.map((g) => g.work))
      if (groups.length === [...this.groups.values()].filter((g) => !owner || g.owner === owner).length)
        return
    }
  }
}
