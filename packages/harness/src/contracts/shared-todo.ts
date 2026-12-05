import { z } from 'zod'

const title = z.string().trim().min(1).max(240)
const stepId = z.string().min(1).max(80)
const state = z.enum(['pending', 'running', 'completed', 'blocked'])
export const publicPlanStep = z.object({ id: stepId, title, state }).strict()
const fields = publicPlanStep.extend({
  owner: z.string().trim().min(1).max(160).optional(),
  note: z.string().trim().min(1).max(1000).optional(),
  refs: z.array(z.string().trim().min(1).max(400)).max(8).optional(),
})
export type TodoStep = z.infer<typeof fields> & { updatedAt: number; updatedBy: string }
export interface SharedTodo { version: number; title: string; steps: TodoStep[] }

const maxSteps = 30
const edit = fields.partial().required({ id: true }).extend({
  owner: fields.shape.owner.nullable(),
  note: fields.shape.note.nullable(),
  refs: fields.shape.refs.nullable(),
}).strict()

export const todoUpdateInput = z.object({
  expectedVersion: z.number().int().nonnegative().describe('Version from chat_plan_read or the latest Todo summary.'),
  title: title.optional().describe('Current goal. Omit to keep it.'),
  upsert: z.array(edit).max(maxSteps).optional().describe('Only changed items or fields. New items need a title; state defaults to pending. Null clears optional fields.'),
  remove: z.array(stepId).max(maxSteps).optional().describe('IDs to remove.'),
  order: z.array(stepId).max(maxSteps).optional().describe('Optional final ordering, listing every surviving ID exactly once.'),
}).strict()

export function emptyTodo(): SharedTodo { return { version: 0, title: '', steps: [] } }

type UpdateResult =
  | { ok: true; current: SharedTodo }
  | { ok: false; code: 'todo_conflict'; current: SharedTodo }

/** Pure compare-and-update; the host serializes it with persistence and actor authorization. */
export function updateSharedTodo(current: SharedTodo, input: unknown, actor: string, at: number): UpdateResult {
  const update = todoUpdateInput.parse(input)
  if (current.version !== update.expectedVersion) return { ok: false, code: 'todo_conflict', current }
  const steps = new Map(current.steps.map(step => [step.id, step]))
  const changed = new Set<string>()
  for (const id of update.remove ?? []) {
    if (!steps.delete(id)) throw Error('Unknown or duplicate removed Todo item: ' + id)
    changed.add(id)
  }
  for (const change of update.upsert ?? []) {
    if (changed.has(change.id)) throw Error('Edit each Todo item at most once per update: ' + change.id)
    changed.add(change.id)
    const previous = steps.get(change.id)
    const merged = { ...previous, ...change, state: change.state ?? previous?.state ?? 'pending' }
    const entry = fields.parse({
      id: merged.id, title: merged.title, state: merged.state,
      ...(merged.owner && { owner: merged.owner }), ...(merged.note && { note: merged.note }),
      ...(merged.refs?.length && { refs: merged.refs }),
    })
    if (previous && previous.title === entry.title && previous.state === entry.state &&
        previous.owner === entry.owner && previous.note === entry.note &&
        JSON.stringify(previous.refs) === JSON.stringify(entry.refs)) continue
    steps.set(entry.id, { ...entry, updatedAt: at, updatedBy: actor })
  }
  if (steps.size > maxSteps) throw Error('Too many Todo items (maximum 30)')
  const order = update.order ?? [...steps.keys()]
  if (order.length !== steps.size || new Set(order).size !== steps.size || order.some(id => !steps.has(id))) {
    throw Error('Todo order must contain every surviving item ID exactly once.')
  }
  const nextSteps = order.map(id => steps.get(id)!)
  const nextTitle = update.title ?? current.title
  if (nextTitle === current.title && nextSteps.length === current.steps.length && nextSteps.every((step, i) => step === current.steps[i])) {
    return { ok: true, current }
  }
  return { ok: true, current: { title: nextTitle, steps: nextSteps, version: current.version + 1 } }
}
