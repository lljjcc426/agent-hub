import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Store } from '../src/store.ts'
import { canWriteChatTodo, chatTodoSummary, chatTodoTools, invokeChatTodo, readChatTodo } from '../src/chat-todo.ts'
import { publicPlanSchema } from '../src/chat-workflow.ts'

let dir: string, store: Store
const main = { id: 'main', canWrite: true }
const role = (id: string, maintainerKey = 'research/planner') => ({ id, maintainerKey, canWrite: true })
const update = (data: unknown, actor = main) => invokeChatTodo(store, 'conversation-a', actor, 'chat_plan_update', data)
const read = () => readChatTodo(store, 'conversation-a')

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'roppo-todo-'))
  store = new Store(join(dir, 'state.sqlite'))
})
afterEach(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })

it('persists one versioned plan per conversation, keeps the goal across inputs, and rejects a stale writer', () => {
  expect(read()).toEqual({ version: 0, title: '', steps: [] })
  const start = { expectedVersion: 0, title: 'Check results', upsert: [{ id: 'run', title: 'Run experiments', owner: 'experiment' }] }
  expect(update(start)).toEqual({ ok: true, version: 1 })
  store.close()
  store = new Store(join(dir, 'state.sqlite'))
  const current = read()
  expect(current.steps[0]).toMatchObject({ state: 'pending', owner: 'experiment', updatedBy: 'main' })
  expect(readChatTodo(store, 'other').version).toBe(0)
  expect(update({ expectedVersion: 0, remove: ['run'] })).toEqual({ ok: false, code: 'todo_conflict', current })
  expect(invokeChatTodo(store, 'conversation-a', { id: 'peer', canWrite: false }, 'chat_plan_read', {})).toEqual({ ok: true, current })
  expect(read()).toEqual(current)
  expect(update({ expectedVersion: 1, upsert: [{ id: 'run', note: 'User supplied dataset B' }] })).toEqual({ ok: true, version: 2 })
  expect(read()).toMatchObject({ title: start.title, steps: [{ title: 'Run experiments', owner: 'experiment', note: 'User supplied dataset B' }] })
})

it('edits, reorders, reopens and deletes items without changing work or auto-verifying results', () => {
  store.put('work', 'running-agent', { id: 'running-agent', state: 'running' })
  update({ expectedVersion: 0, upsert: [{ id: 'a', title: 'A', state: 'blocked' }, { id: 'b', title: 'B' }] })
  update({ expectedVersion: 1, upsert: [{ id: 'a', state: 'completed', refs: ['results.csv'] }, { id: 'b', state: 'completed' }], order: ['b', 'a'] })
  expect(read().steps.map(s => [s.id, s.state])).toEqual([['b', 'completed'], ['a', 'completed']])
  update({ expectedVersion: 2, remove: ['b'], upsert: [{ id: 'a', state: 'running', refs: null }] })
  expect(read().steps).toHaveLength(1)
  expect(read().steps[0]).toMatchObject({ id: 'a', state: 'running' })
  expect(read().steps[0]!.refs).toBeUndefined()
  expect(update({ expectedVersion: 3, remove: ['a'] })).toEqual({ ok: true, version: 4 })
  expect(read().steps).toEqual([])
  expect(store.get('work', 'running-agent')).toEqual({ id: 'running-agent', state: 'running' })
})

it('binds writes to one durable identity for a designated role; rejected writes cannot claim or change the board', () => {
  const first = role('agent-1'), other = role('agent-2')
  expect(update({ expectedVersion: 1, title: 'stale' }, other)).toMatchObject({ code: 'todo_conflict' })
  expect(update({ expectedVersion: 0, title: 'Experiment' }, first)).toMatchObject({ version: 1 })
  expect(canWriteChatTodo(store, 'conversation-a', other)).toBe(false)
  expect(update({ expectedVersion: 1, title: 'Second' }, other)).toMatchObject({ code: 'todo_maintainer_required', maintainer: first.id })
  expect(update({ expectedVersion: 1, title: 'Denied' }, { id: 'main', canWrite: false })).toMatchObject({ code: 'todo_maintainer_required' })
  expect(update({ expectedVersion: 1, title: 'Progress' }, first)).toMatchObject({ version: 2 })
  expect(update({ expectedVersion: 2, upsert: [{ id: 'run', title: 'Continue' }] }, role('reviewer', 'new/review'))).toMatchObject({ version: 3 })
  expect(read()).toMatchObject({ title: 'Progress', steps: [{ id: 'run', updatedBy: 'reviewer' }] })
})

it('rejects invalid order, unknown removes, duplicate edits and malformed writes atomically', () => {
  update({ expectedVersion: 0, upsert: [{ id: 'a', title: 'A' }] })
  const before = read()
  for (const args of [{ order: [] }, { order: ['a','a'] }, { remove: ['unknown'] }, { upsert: [{ id: 'a', note: 'X' }, { id: 'a' }] }, { upsert: [{ id: 'new' }] }]) {
    expect(() => update({ expectedVersion: 1, title: 'This must roll back', ...args })).toThrow()
    expect(read()).toEqual(before)
  }
  expect(update({ expectedVersion: 1, upsert: [{ id: 'a', title: 'A' }] })).toEqual({ ok: true, version: 1 })
  expect(chatTodoTools(false).map(t => t.name)).toEqual(['chat_plan_read'])
  expect(chatTodoTools(true)[1]!.inputSchema).toMatchObject({ required: ['expectedVersion'] })
  expect(chatTodoSummary(before)).toMatchObject({ version:1, completed:0, open:[{id:'a'}] })
  // Existing Router / Worker callers keep their old plan schema.
  expect(publicPlanSchema.safeParse({ title: 'Legacy', steps: [{ id: 'a', title: 'A', state: 'pending' }] }).success).toBe(true)
})
