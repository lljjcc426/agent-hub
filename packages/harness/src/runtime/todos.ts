import { z } from 'zod'
import { ToolArgumentError } from '../contracts/errors.js'
import { maxResultBytes, type JsonObject, type ToolDefinition } from '../contracts/index.js'

const limit = 64
const id = z.string().trim().min(1).max(64)
const title = z.string().trim().min(1).max(180)
const revision = z.number().int().nonnegative()
const status = z.enum(['pending', 'running', 'completed', 'blocked'])
const fields = z.strictObject({ id, title, status: status.optional(), after: z.array(id).max(limit).optional() })
const write = z.strictObject({
  revision: revision.optional(),
  items: z.array(fields).max(limit).optional(),
  updates: z.array(fields.partial({ title: true })).max(limit).optional(),
  remove: z.array(id).max(limit).optional(),
})
const read = z.strictObject({
  id: id.optional(),
  filter: z.enum(['all', 'ready', 'blocked']).optional(),
  since: revision.optional(),
})

export type TodoItem = {
  id: string
  title: string
  status: z.infer<typeof status>
  after: string[]
  revision?: number
}
export type TodoBoard = {
  revision: number
  items: TodoItem[]
  removed?: { id: string; revision: number }[]
  resetBefore?: number
}

function schema(input: z.ZodType): JsonObject {
  const { $schema, ...rest } = z.toJSONSchema(input, { target: 'draft-7', io: 'input' })
  return rest as JsonObject
}

export const todoTools: ToolDefinition[] = [
  {
    name: 'todo_write',
    description:
      'Track this task’s checklist. Add new IDs with items (id and title required, status defaults to pending). ' +
      'Edit existing IDs with updates (id plus changed title, status or after). ' +
      'Use pending before starting, running while working, completed after verification, or blocked when work cannot proceed. ' +
      'New items are independent by default. Set after to prerequisite IDs only when required. ' +
      'Use remove to delete by ID and revision to guard stale edits.',
    inputSchema: schema(write),
  },
  {
    name: 'todo_read',
    description: 'Read this task’s checklist, optionally by id, filter or changes since a revision. A reset replaces the prior view.',
    inputSchema: schema(read),
  },
]

export function todoGuidance(canDelegate: boolean) {
  return 'For substantial multi-step work, use todo_write with short titles in the user’s language. Update only changed items. Verify results before marking completed.' +
    (canDelegate ? ' When independent items are ready, consider delegating suitable work in one batch if that saves time or context. You can also do it yourself.' : '')
}

function parse<T>(schema: z.ZodType<T>, args: unknown) {
  const result = schema.safeParse(args)
  if (result.success) return result.data
  const issue = result.error.issues[0]!
  throw new ToolArgumentError('Invalid todo ' + (issue.path.join('.') || 'arguments') + ': ' + issue.message)
}

function validate(items: Map<string, TodoItem>) {
  if (items.size > limit) throw new ToolArgumentError('Keep at most ' + limit + ' todos.')
  const visiting = new Set<string>(), visited = new Set<string>()
  function visit(item: TodoItem) {
    if (visited.has(item.id)) return
    if (visiting.has(item.id)) throw new ToolArgumentError('Cyclic todo dependency at ' + item.id)
    visiting.add(item.id)
    if (item.after.length !== new Set(item.after).size)
      throw new ToolArgumentError('Duplicate dependency on ' + item.id)
    for (const key of item.after) {
      const dependency = items.get(key)
      if (!dependency) throw new ToolArgumentError('Unknown todo dependency ' + key + ' on ' + item.id)
      visit(dependency)
      if ((item.status === 'running' || item.status === 'completed') && dependency.status !== 'completed')
        throw new ToolArgumentError('Complete ' + key + ' before starting ' + item.id)
    }
    visiting.delete(item.id)
    visited.add(item.id)
  }
  for (const item of items.values()) visit(item)
}

/** Validate the final graph as one transaction, including edits to existing dependencies. */
export function writeTodos(previous: TodoBoard | undefined, args: unknown): TodoBoard {
  return applyTodos(previous, args, false)
}

// Old receipts persisted the input, not the resolved dependencies. Replay the
// original default only for these edits, never for new items on a restored board.
export function replayTodos(previous: TodoBoard | undefined, args: unknown, receipt: JsonObject): TodoBoard {
  return applyTodos(previous, args, receipt.todoDependencies !== 'explicit')
}

function applyTodos(previous: TodoBoard | undefined, args: unknown, legacy: boolean): TodoBoard {
  const input = parse(write, args)
  const { items = [], updates = [], remove = [] } = input
  const current = previous?.revision ?? 0
  if (input.revision !== undefined && input.revision !== current)
    throw new ToolArgumentError('Stale todo revision. Use todo_read to refresh.')
  const ids = [...items.map(i => i.id), ...updates.map(i => i.id), ...remove]
  if (!ids.length) throw new ToolArgumentError('Supply items, updates or remove.')
  if (new Set(ids).size !== ids.length) throw new ToolArgumentError('A todo ID may occur only once per write.')
  const revision = current + 1
  const byId = new Map(previous?.items.map(i => [i.id, i]))
  for (const key of remove) if (!byId.delete(key)) throw new ToolArgumentError('Unknown todo ' + key)
  for (const patch of updates) {
    const old = byId.get(patch.id)
    if (!old) throw new ToolArgumentError('Unknown todo ' + patch.id)
    if (!patch.title && !patch.status && !patch.after) throw new ToolArgumentError('Empty update for ' + patch.id)
    byId.set(patch.id, {
      ...old, title: patch.title ?? old.title, status: patch.status ?? old.status,
      after: patch.after ?? old.after, revision,
    })
  }
  let tail = [...byId.keys()].at(-1)
  for (const item of items) {
    const existing = byId.get(item.id)
    if (existing) {
      const example = { revision: current, updates: [{ id: item.id, status: item.status ?? existing.status }] }
      throw new ToolArgumentError('Duplicate todo ' + JSON.stringify(item.id) + ' (current status: ' + existing.status +
        '). Omit unchanged items. To edit this ID use updates, e.g. ' + JSON.stringify(example))
    }
    byId.set(item.id, {
      id: item.id, title: item.title, status: item.status ?? 'pending',
      after: item.after ?? (legacy && tail ? [tail] : []), revision,
    })
    tail = item.id
  }
  validate(byId)
  const board: TodoBoard = { revision, items: [...byId.values()] }
  // Bound tombstones independently of the number of edits. Older readers receive a full reset.
  const removed = (previous?.removed ?? []).filter(r => !byId.has(r.id))
  removed.push(...remove.map(id => ({ id, revision })))
  const resetBefore = removed.at(-limit - 1)?.revision ?? previous?.resetBefore
  if (resetBefore) board.resetBefore = resetBefore
  if (removed.length) board.removed = removed.slice(-limit)
  if (Buffer.byteLength(JSON.stringify(board)) > maxResultBytes - 256)
    throw new ToolArgumentError('Todo board is too large. Shorten titles or use fewer dependencies.')
  return board
}

function readyIds(items: TodoItem[]) {
  const done = new Set(items.filter(i => i.status === 'completed').map(i => i.id))
  return items.filter(i => i.status === 'pending' && i.after.every(key => done.has(key))).map(i => i.id)
}

export function readTodos(board: TodoBoard | undefined, args: unknown) {
  const { id, filter, since } = parse(read, args)
  const { items = [], revision = 0 } = board ?? {}
  const reset = since !== undefined && (since > revision || since < (board?.resetBefore ?? 0))
  const changes = reset ? undefined : since
  const ready = filter === 'ready' ? new Set(readyIds(items)) : undefined
  const changed = new Set(items.filter(i => changes === undefined || (i.revision ?? revision) > changes).map(i => i.id))
  const selected = items.filter(i => {
    if (id && i.id !== id) return false
    // A pending item may have just become ready without itself having been edited.
    if (ready) return ready.has(i.id) && (changed.has(i.id) || i.after.some(key => changed.has(key)))
    return changed.has(i.id) && (filter !== 'blocked' || i.status === 'blocked')
  })
  const removed = changes === undefined ? [] : board?.removed?.filter(r =>
    r.revision > changes && (!id || r.id === id)).map(r => r.id) ?? []
  return {
    revision,
    items: selected.map(({ id, title, status, after }) => ({ id, title, status, after })),
    ...(removed.length && { removed }),
    ...(reset && { reset: true }),
  }
}

export function todoReceipt(board: TodoBoard, canDelegate: boolean) {
  const ready = readyIds(board.items)
  const parallel = ready.length > 1
  return {
    revision: board.revision, ready, parallel,
    ...(canDelegate && parallel && { hint: 'Consider delegating independent items in one batch if useful. You can also do them yourself.' }),
  }
}
