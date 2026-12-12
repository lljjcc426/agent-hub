import { expect, it } from 'vitest'
import { mergeTodoHistory, todoLevels, type TodoPlan } from '../web/shared/todo-model.ts'

const step = (id: string, ...after: string[]) => ({id, title: id, after, state: 'pending' as const})
const card = (runId: string, live = false): TodoPlan => ({
  id: 'todo:' + runId, runId, title: 'Todo', live, todo: true, steps: [step('one')],
})

it('groups a fork and a join by dependencies without guessing who is running', () => {
  const steps = [step('outline'),step('review','refs','figures'),step('refs','outline'),step('figures','outline')]
  const rows = todoLevels(steps)
  expect(rows.map(level => level.map(s => s.id))).toEqual([['outline'],['refs','figures'],['review']])
  expect(rows.flat().every(item => item.state === 'pending' && !item.assistantId)).toBe(true)
})

it('retains loaded history once, drops deleted boards and stops stale activity', () => {
  const old = [card('past', true),card('cleared'),card('overlap'),card('background', true)]
  const fresh = [card('overlap',true),card('background'),card('latest')]
  const result = mergeTodoHistory(old,fresh,new Set(old.map(plan => plan.runId)),new Set(['cleared','overlap','latest']))
  expect(result).toEqual([card('past'), ...fresh])
})
