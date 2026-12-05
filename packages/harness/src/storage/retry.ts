import type { JsonObject, ToolCall } from '../contracts/index.js'
import { stableId } from '../runtime/journal.js'

interface Fork {
  parentId: string
  operationId: string
  dependencies: string[]
}
interface Call {
  task: string
  turn: number
  op: string
  call: ToolCall
}
interface Cut {
  turn: number
  dropInputs: boolean
}
const record = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v)

export interface RetryPlan {
  remove: Set<string>
  tasks: string[]
}

/** Find the first model input changed by a failed task, retaining earlier decisions and their receipts. */
export function planRetry(
  runId: string,
  target: string,
  runStatus: string,
  records: Map<string, JsonObject>,
  lastToolOutcomes: Map<string, { type: string; executed?: boolean }>,
  stoppedTasks: Set<string>,
): RetryPlan {
  if (records.get('format')?.retryVersion !== 1) throw new Error('Run lacks selective retry metadata')
  if (
    target === runId
      ? runStatus !== 'failed'
      : (records.get('task/' + target)?.report as JsonObject)?.status !== 'failed'
  ) {
    throw new Error('Selective retry requires a failed task')
  }
  const forks = new Map<string, Fork>()
  const calls = new Map<string, Call>()
  const rounds = new Map<string, Map<number, ToolCall[]>>()
  for (const [key, value] of records) {
    if (key.startsWith('task/')) {
      const meta = value.plan
      if (
        !record(meta) ||
        typeof meta.parentId !== 'string' ||
        typeof meta.operationId !== 'string' ||
        !Array.isArray(meta.dependencies) ||
        meta.dependencies.some((x) => typeof x !== 'string')
      )
        throw new Error('Task has no recoverable dependency metadata')
      forks.set(key.slice(5), {
        parentId: meta.parentId,
        operationId: meta.operationId,
        dependencies: meta.dependencies as string[],
      })
    } else if (key.startsWith('model/')) {
      const [, task, round] = key.split('/')
      const turn = Number(round),
        reply = value.reply
      if (!task || !Number.isSafeInteger(turn) || !record(reply) || !Array.isArray(reply.calls))
        throw new Error('Invalid model retry checkpoint')
      const items = reply.calls as unknown as ToolCall[]
      if (!rounds.has(task)) rounds.set(task, new Map())
      rounds.get(task)!.set(turn, items)
      for (const call of items) {
        const op = stableId(runId, task, call.id)
        calls.set(op, { task, turn, op, call })
      }
    }
  }
  const cuts = new Map<string, Cut>()
  const revisit: string[] = []
  function cut(task: string, turn: number, dropInputs = false) {
    const prior = cuts.get(task)
    if (prior && prior.turn <= turn && (!dropInputs || prior.dropInputs)) return
    cuts.set(task, {
      turn: Math.min(prior?.turn ?? Infinity, turn),
      dropInputs: dropInputs || !!prior?.dropInputs,
    })
    revisit.push(task)
  }
  const remove = new Set<string>()
  // All calls in an assistant turn share one model receipt. Replaying an early read must still
  // account for already dispatched, later writes in the same sequential tool batch.
  const afterObservation = new Set<string>()
  function refreshCall(item: Call) {
    remove.add('tool/' + item.op)
    const peers = rounds.get(item.task)?.get(item.turn) ?? []
    const index = peers.findIndex((call) => call.id === item.call.id)
    for (const peer of peers.slice(index + 1)) afterObservation.add(stableId(runId, item.task, peer.id))
    cut(item.task, item.turn + 1)
  }
  // A failed inference has no completed checkpoint. Preserve the last tool round and any acknowledged write.
  const priorRounds = rounds.get(target) ?? new Map<number, ToolCall[]>()
  const last = Math.max(-1, ...priorRounds.keys())
  cut(target, last < 0 ? 0 : last + Number(!!priorRounds.get(last)?.length))

  for (const item of calls.values()) {
    if (
      item.task === target &&
      records.get('tool/' + item.op)?.effect === 'read' &&
      lastToolOutcomes.get(item.op)?.type === 'tool.failed'
    )
      refreshCall(item)
  }

  function observe(id: string, fork: Fork) {
    const owner = calls.get(fork.operationId)
    if (!owner || owner.task !== fork.parentId)
      throw new Error('Missing parent operation for selective retry')
    const parent = fork.parentId
    if (owner.call.name === 'delegate') {
      refreshCall(owner)
    } else if (owner.call.name === 'spawn_tasks') {
      cut(parent, Infinity)
      for (const item of calls.values()) {
        if (item.task !== parent || !['task_result', 'wait_tasks'].includes(item.call.name)) continue
        const args = JSON.parse(item.call.arguments) as JsonObject
        if (args.id === id || (Array.isArray(args.ids) && args.ids.includes(id))) {
          refreshCall(item)
        }
      }
      for (const [key, row] of records) {
        if (!key.startsWith('join/' + parent + '/') || !Array.isArray(row.reports)) continue
        if (row.reports.some((report) => record(report) && report.taskId === id)) {
          remove.add(key)
          cut(parent, Number(key.split('/')[2]) + 1)
        }
      }
      remove.add('observed/' + parent + '/' + id)
    } else throw new Error('Unrecognized parent operation for selective retry')
  }

  while (revisit.length) {
    const task = revisit.pop()!,
      current = cuts.get(task)!
    if (stoppedTasks.has(task)) throw new Error('A durable stop command prevents retry of this task')
    const fork = forks.get(task)
    if (fork) observe(task, fork)
    for (const [child, plan] of forks) {
      // The dependent snapshot may contain a candidate from the discarded attempt.
      if (plan.dependencies.includes(task)) cut(child, 0, true)
      if (plan.parentId === task) {
        const creation = calls.get(plan.operationId)
        if (!creation) throw new Error('Missing child creation checkpoint')
        if (creation.turn >= current.turn) cut(child, 0, true)
      }
    }
  }

  for (const [key, value] of records) {
    const [prefix, id, round] = key.split('/')
    if (prefix === 'tool') {
      const outcome = lastToolOutcomes.get(id!)
      const privateEdit =
        value.taskId !== runId && value.name === 'file_edit' && !!forks.has(String(value.taskId))
      if (value.effect === 'write' && value.phase !== 'done' && !privateEdit)
        throw new Error('Unresolved external effect must be reconciled first')
      const call = calls.get(id!)
      if (!call) throw new Error('Tool has no matching decision checkpoint')
      const boundary = cuts.get(call.task)
      const discarded = !!boundary && call.turn >= boundary.turn
      if (!discarded && !afterObservation.has(call.op)) continue
      const rejected =
        outcome?.type === 'tool.rejected' ||
        (outcome?.type === 'tool.reconciled' && outcome.executed === false)
      if (value.effect === 'write' && !privateEdit && !rejected)
        throw new Error('Downstream external write prevents selective retry')
      if (['message_task', 'message_peer', 'stop_task'].includes(call.call.name) && !rejected)
        throw new Error('Downstream task command prevents selective retry')
      if (discarded) remove.add(key)
    } else if (prefix === 'artifact') {
      if (cuts.has(String(value.taskId))) remove.add(key)
    } else if (prefix === 'observed') {
      if (cuts.get(id!)?.dropInputs || cuts.has(round!)) remove.add(key)
    } else if (id && cuts.has(id)) {
      const { turn, dropInputs } = cuts.get(id)!
      if (
        prefix === 'sealed' ||
        prefix === 'citations' ||
        prefix === 'task' ||
        (prefix === 'inputs' && dropInputs) ||
        (['model', 'model-attempt', 'context', 'accept', 'join'].includes(prefix!) && Number(round) >= turn)
      )
        remove.add(key)
    } else if (prefix === 'deliveries' && Number(id) >= cuts.get(runId)!.turn) remove.add(key)
  }
  if (!cuts.has(runId)) throw new Error('No route from target to root')
  // Observation flags summarize successful joins. An invalidated wait-any may now return
  // a different child. Let the parent join a former sibling if it no longer has a retained receipt.
  const lost = new Set<string>(),
    retained = new Set<string>()
  for (const [key, value] of records) {
    const [prefix, id] = key.split('/')
    const call = prefix === 'tool' ? calls.get(id!) : undefined
    if (prefix !== 'join' && call?.call.name !== 'wait_tasks' &&
        !(call?.call.name === 'task_result' && Array.isArray(value.observed))) continue
    const parent = call?.task ?? id!
    if (!cuts.has(parent)) continue
    const flags = remove.has(key) ? lost : retained
    let reports: unknown
    if (prefix === 'join') reports = value.reports
    else if (Array.isArray(value.observed)) reports = value.observed.map((taskId) => ({ taskId }))
    else if (typeof value.content === 'string') {
      try {
        reports = JSON.parse(value.content)
      } catch {
        continue
      }
    }
    if (Array.isArray(reports)) {
      for (const report of reports)
        if (record(report) && typeof report.taskId === 'string')
          flags.add('observed/' + parent + '/' + report.taskId)
    } else if (remove.has(key) && call) {
      const args = JSON.parse(call.call.arguments)
      if (Array.isArray(args.ids)) for (const child of args.ids) flags.add('observed/' + parent + '/' + child)
    }
  }
  for (const flag of lost) if (!retained.has(flag)) remove.add(flag)
  remove.add('transcript')
  // A refreshed parent must publish another task.started before accepting live commands.
  remove.add('root')
  return { remove, tasks: [...cuts.keys()] }
}
