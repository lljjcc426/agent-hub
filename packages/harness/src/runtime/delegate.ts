import type { JsonObject, WorkspaceFiles } from '../contracts/index.js'

const short = { type: 'string', minLength: 1, maxLength: 64 }
const paths = {
  type: 'array',
  maxItems: 32,
  uniqueItems: true,
  items: { type: 'string', minLength: 1, maxLength: 1024 },
}
export function delegationSchema(roles?: readonly string[], workspace:'files'|'none'|'empty-lists'='files'): JsonObject { return {
  type: 'object',
  additionalProperties: false,
  required: ['tasks'],
  properties: {
    tasks: {
      type: 'array',
      minItems: 1,
      maxItems: 16,
      items: {
        type: 'object',
        additionalProperties: false,
        required: workspace==='files'?['prompt','files']:['prompt'],
        properties: {
          prompt: { type: 'string', minLength: 1, maxLength: 8192 },
          ...(workspace==='files'?{files:paths,writeFiles:paths}:workspace==='empty-lists'?
            {files:{...paths,maxItems:0},writeFiles:{...paths,maxItems:0}}:{}),
          key: workspace==='files'?short:{...short,description:'Optional task key. Omit for independent tasks.'},
          ...(roles === undefined ? { role: short } : roles.length ? { role: { ...short, enum: [...roles], description: 'Optional. Omit for the default assistant.' } } : {}),
          after: { type: 'array', maxItems: 15, uniqueItems: true, items: short, ...(workspace!=='files'&&{description:'Omit or use [] for independent tasks. Dependencies are keys of other tasks only.'}) },
        },
      },
    },
  },
} }

export interface DelegatedTask {
  prompt: string
  files: string[]
  writeFiles: string[]
  key: string
  after: string[]
  role?: string
}

/** A dependency publishes candidate versions only for files already in the receiving task's grant. */
export function withDependencyProposals(
  captured: WorkspaceFiles,
  dependencies: JsonObject[],
  lookup: (id: string) => JsonObject | undefined,
): WorkspaceFiles {
  const versions = new Map<string, string>()
  const inputs = { ...captured }
  for (const dependency of dependencies) {
    for (const ref of (dependency.artifacts ?? []) as JsonObject[]) {
      const path = String(ref.path)
      if (!Object.hasOwn(captured, path)) continue
      const proposal = lookup(String(ref.id))
      if (!proposal || proposal.taskId !== dependency.taskId || proposal.path !== path ||
          proposal.revision !== ref.revision || typeof proposal.text !== 'string' || typeof proposal.revision !== 'string')
        throw new Error('Upstream proposal is unavailable for ' + path)
      if (versions.has(path) && versions.get(path) !== proposal.revision)
        throw new Error('Conflicting upstream proposals for ' + path)
      versions.set(path, proposal.revision)
      inputs[path] = { text: proposal.text, revision: proposal.revision }
    }
  }
  return inputs
}

export function parseDelegation(value: JsonObject, roles?: ReadonlyMap<string, unknown>): DelegatedTask[] {
  if (!Array.isArray(value.tasks)) throw new Error('Expected tasks')
  const plans = value.tasks.map((raw, i) => {
    const item = raw as JsonObject
    const plan: DelegatedTask = {
      prompt: item.prompt as string,
      files: (item.files ?? []) as string[],
      writeFiles: (item.writeFiles ?? []) as string[],
      key: (item.key ?? String(i + 1)) as string,
      after: (item.after ?? []) as string[],
      role: item.role as string | undefined,
    }
    if (plan.role && roles && !roles.has(plan.role)) {
      const registered = Array.from(roles.keys()).slice(0, 12).map(name => JSON.stringify(name))
      const choices = registered.length
        ? 'Registered roles include ' + registered.join(', ') + '.'
        : 'No named roles are registered.'
      throw new Error('Unknown role ' + JSON.stringify(plan.role) + ' in task ' + (i + 1) + '. ' + choices +
        ' Omit role to use the default assistant. Correct and resubmit the batch; no children were created.')
    }
    if (!plan.prompt.trim() || !plan.key.trim()) throw new Error('Each task requires a prompt and a key')
    if (plan.writeFiles.some((path) => !plan.files.includes(path)))
      throw new Error('Every proposed write must name a supplied file')
    return plan
  })
  const pending = new Set(plans.map((p) => p.key))
  if (pending.size !== plans.length) throw new Error('Duplicate delegation key')
  if (plans.some((p) => p.after.some((k) => !pending.has(k)))) throw new Error('Unknown task dependency')
  while (pending.size) {
    const ready = plans.filter((p) => pending.has(p.key) && p.after.every((k) => !pending.has(k)))
    if (!ready.length) throw new Error('Cyclic task dependencies')
    for (const p of ready) pending.delete(p.key)
  }
  return plans
}

/** A blocked dependency never occupies an executor slot. All started siblings settle before returning. */
export async function schedule(
  plans: DelegatedTask[],
  concurrency: number,
  signal: AbortSignal,
  execute: (plan: DelegatedTask, index: number, dependencies: JsonObject[]) => Promise<JsonObject>,
) {
  const reports: JsonObject[] = []
  const waiting = new Set(plans.map((_, i) => i))
  const finished = new Map<string, JsonObject>()
  const active = new Set<Promise<void>>()
  const failures: unknown[] = []
  while (waiting.size || active.size) {
    if (!signal.aborted && !failures.length) {
      for (const i of waiting) {
        if (active.size >= concurrency) break
        const plan = plans[i]!
        if (!plan.after.every((key) => finished.has(key))) continue
        waiting.delete(i)
        const job = execute(
          plan,
          i,
          plan.after.map((key) => finished.get(key)!),
        )
          .then((report) => {
            reports[i] = report
            finished.set(plan.key, report)
          })
          .catch((error) => {
            failures.push(error)
          })
          .finally(() => {
            active.delete(job)
          })
        active.add(job)
      }
    }
    if (!active.size) break
    await Promise.race(active)
  }
  if (failures.length) throw failures[0]
  signal.throwIfAborted()
  return reports
}
