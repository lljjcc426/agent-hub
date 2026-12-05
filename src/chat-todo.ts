import { emptyTodo, todoUpdateInput, updateSharedTodo, type SharedTodo } from '#roppo-harness'
import { z } from 'zod'
import { spec } from './direct-assistant-tools.ts'
import type { Store } from './store.ts'
import { currentTodoAssignment, todoAssignmentKey } from './chat-collaboration.ts'

export type { SharedTodo }
interface TodoActor { id: string; canWrite: boolean; maintainerKey?: string }
interface SavedTodo extends SharedTodo {
  shared: true
  id: string
  conversationId: string
  writer?: { key: string; id: string }
}

const readInput = z.object({}).strict()
const readTool = spec('chat_plan_read', 'Read the current shared Todo, including its version, step IDs, notes and references.', readInput)
const updateTool = spec('chat_plan_update', 'Update the shared Todo at a meaningful change. Send changed fields only. If the version conflicts, reconcile with the returned current list. A Todo records progress; it does not schedule work or verify results.', todoUpdateInput)
export function chatTodoTools(canWrite: boolean) { return canWrite ? [readTool, updateTool] : [readTool] }

function load(store: Store, conversationId: string) {
  return store.get<SavedTodo>('chat-plan', 'shared:' + conversationId)
}
function publicTodo(row?: SavedTodo): SharedTodo {
  return row ? { title: row.title, version: row.version, steps: row.steps } : emptyTodo()
}
type ChatTodo = SharedTodo & { maintainerId?: string }
export function readChatTodo(store: Store, conversationId: string): ChatTodo {
  const row = load(store, conversationId)
  const todo = publicTodo(row)
  if (row?.writer) {
    const current = currentTodoAssignment(store, conversationId)
    if (current && row.writer.key === todoAssignmentKey(current, current.epoch ?? undefined)) {
      return { ...todo, maintainerId: row.writer.id }
    }
  }
  return todo
}
export function chatTodoSummary(todo: ChatTodo) {
  const active = todo.steps.filter(s => s.state !== 'completed')
  const recent = active.slice(0, 6)
  return {
    version: todo.version, goal: todo.title, total: todo.steps.length, completed: todo.steps.length - active.length,
    ...(todo.maintainerId && { maintainerId: todo.maintainerId }),
    open: recent.map(s => ({ id: s.id, title: s.title.slice(0, 100), state: s.state, ...(s.owner && { owner: s.owner }) })),
    ...(active.length > recent.length && { moreOpen: active.length - recent.length }),
  }
}

function canWrite(row: SavedTodo | undefined, actor: TodoActor) {
  return actor.canWrite && (actor.id === 'main' || (!!actor.maintainerKey &&
    (row?.writer?.key !== actor.maintainerKey || row.writer.id === actor.id)))
}
export function canWriteChatTodo(store: Store, conversationId: string, actor: TodoActor) {
  return canWrite(load(store, conversationId), actor)
}

export function invokeChatTodo(store: Store, conversationId: string, authority: TodoActor | (() => TodoActor), name: string, args: unknown) {
  if (name === readTool.name) {
    readInput.parse(args)
    return { ok: true, current: readChatTodo(store, conversationId) }
  }
  if (name !== updateTool.name) throw Error('Unknown Todo tool')
  return store.atomic(() => {
    const actor = typeof authority === 'function' ? authority() : authority
    const row = load(store, conversationId)
    if (!canWrite(row, actor)) return { ok: false, code: 'todo_maintainer_required', ...(actor.maintainerKey && row?.writer?.key === actor.maintainerKey && { maintainer: row.writer.id }) }
    const before = publicTodo(row)
    const result = updateSharedTodo(before, args, actor.id, Date.now())
    if (!result.ok) return result
    if (result.current !== before) {
      const id = 'shared:' + conversationId
      const record: SavedTodo = { ...result.current, id, shared: true, conversationId,
        ...(actor.maintainerKey && { writer: { key: actor.maintainerKey, id: actor.id } }) }
      store.put('chat-plan', id, record)
    }
    return { ok: true, version: result.current.version }
  })
}
