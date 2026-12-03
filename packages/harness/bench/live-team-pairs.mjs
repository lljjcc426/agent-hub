// Run three matched, disk-graded single-agent / two-assistant trials on one exclusive local llama.cpp endpoint.
import { createHash, randomBytes, randomInt } from 'node:crypto'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { arch, cpus, platform, release } from 'node:os'
import { join, resolve } from 'node:path'
import { createModelProvider, createWorkspace, runHarness, SqliteRunStore } from '../dist/index.js'

const endpoint = new URL(process.env.HARNESS_BASE_URL ?? 'http://127.0.0.1:19272/v1')
if (endpoint.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname))
  throw Error('A loopback model is required')
const model = process.env.HARNESS_MODEL ?? 'qwen3-8b'
const provider = createModelProvider({
  protocol: 'chat-completions',
  baseUrl: endpoint.href,
  model,
  maxOutputTokens: 1024,
  timeoutMs: 90000,
})
const output = resolve(process.argv[2] ?? 'validation/live-team')
await mkdir(output, { recursive: true })
const trial = await mkdtemp(join(output, 'paired-'))
const keys = ['left', 'right']
const tasks = keys.map((key) => key + '.txt')
const inputRequest =
  'Each input file contains three log entries. Find the code on its only line labelled REJECT. Return exactly a JSON object with string properties left and right, copied from left.txt and right.txt respectively. These codes are case-sensitive.'
const instructions = {
  single: 'Read both files using file_read yourself and finish the task.',
  team: 'First call delegate ONCE with two independent tasks in the SAME batch. For each file, set files to the one-element list containing its name. Ask that assistant to call file_read on its assigned file and return only the REJECT code. Combine the two reports into the final JSON. The coordinator must not read the files itself.',
}
const outputSchema = {
  type: 'object',
  required: keys,
  additionalProperties: false,
  properties: { left: { type: 'string' }, right: { type: 'string' } },
}
const rows = []

async function clearCaches() {
  const response = await fetch(new URL('/slots', endpoint))
  if (!response.ok) throw Error('Cannot inspect model slots')
  const slots = await response.json()
  if (
    !Array.isArray(slots) ||
    slots.length !== 2 ||
    slots.some((slot) => slot.is_processing !== false || !Number.isInteger(slot.id))
  )
    throw Error('Two idle llama.cpp slots are required')
  for (const slot of slots) {
    const cleared = await fetch(new URL('/slots/' + slot.id + '?action=erase', endpoint), { method: 'POST' })
    if (!cleared.ok) throw Error('Failed to clear inference slot')
    await cleared.arrayBuffer()
  }
}

class TimedStore extends SqliteRunStore {
  // Observe successful writes to the normal ledger. Keep the extra monotonic timing samples local to this driver.
  samples = []
  note(event) {
    if (
      event &&
      ['model.started', 'model.completed', 'model.failed', 'model.cancelled'].includes(event.type)
    ) {
      this.samples.push({
        taskId: event.taskId,
        step: event.data.step,
        type: event.type,
        at: performance.now(),
      })
    }
  }
  append(principal, runId, event) {
    super.append(principal, runId, event)
    this.note(event)
  }
  journal(principal, runId) {
    const journal = super.journal(principal, runId)
    return {
      ...journal,
      put: (key, value, event) => {
        journal.put(key, value, event)
        this.note(event)
      },
    }
  }
}
function modelIntervals(samples, origin) {
  const starts = new Map(),
    intervals = []
  for (const sample of samples) {
    if (sample.type === 'model.started') {
      starts.set(sample.step, sample)
      continue
    }
    const start = starts.get(sample.step)
    if (!start || start.taskId !== sample.taskId) throw Error('Invalid model interval receipts')
    intervals.push({
      taskId: sample.taskId,
      step: sample.step,
      startMs: Math.round(start.at - origin),
      endMs: Math.round(sample.at - origin),
    })
    starts.delete(sample.step)
  }
  if (starts.size) throw Error('Missing terminal model receipt')
  return intervals
}
function overlap(intervals, children) {
  const windows = children.map((id) => intervals.filter((step) => step.taskId === id))
  if (windows.length !== 2) return 0
  let ms = 0
  for (const a of windows[0])
    for (const b of windows[1]) {
      ms += Math.max(0, Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs))
    }
  return ms
}
async function save() {
  await writeFile(
    join(trial, 'metrics.json'),
    JSON.stringify(
      {
        experiment: 'paired-two-file-rejection-codes',
        model,
        protocol: 'chat-completions',
        endpoint: endpoint.href,
        hardware: {
          platform: platform(),
          release: release(),
          arch: arch(),
          cpu: cpus()[0]?.model,
          node: process.version,
        },
        repeats: 3,
        modeOrder: 'single-team, team-single, single-team',
        inputRequest,
        instructions,
        coldSlotsPerRun: 2,
        timing:
          'Wall clock covers runHarness; child overlap is concurrent in-flight model request time observed at ledger boundaries. Actual GPU parallelism is unmeasured.',
        rows,
      },
      null,
      2,
    ) + '\n',
  )
}
for (let pair = 1; pair <= 3; pair++) {
  const dir = join(trial, 'input-' + pair)
  await mkdir(dir)
  const answer = {}
  for (const key of keys) {
    const rejected = randomInt(3)
    const lines = Array.from({ length: 3 }, (_, i) => {
      const code = 'K' + randomBytes(5).toString('hex')
      return (i === rejected ? 'REJECT' : 'ACCEPT') + ' code=' + code
    })
    const path = join(dir, key + '.txt')
    await writeFile(path, lines.join('\n') + '\n')
    answer[key] = (await readFile(path, 'utf8')).match(/^REJECT code=(\S+)$/m)[1]
  }
  const workspace = await createWorkspace(dir)
  const order = pair === 2 ? ['team', 'single'] : ['single', 'team']
  for (const mode of order) {
    await clearCaches()
    const store = new TimedStore(join(trial, 'pair-' + pair + '-' + mode + '.sqlite'))
    try {
      const origin = performance.now()
      const run = await runHarness({
        ...workspace,
        provider,
        store,
        principal: 'paired-bench',
        requestId: 'pair-' + pair + '-' + mode,
        prompt: inputRequest + ' ' + instructions[mode],
        allowDelegation: mode === 'team',
        outputSchema,
        limits: {
          maxSteps: 16,
          maxToolCalls: 24,
          maxDepth: 1,
          maxChildren: 2,
          concurrency: 2,
          maxWallMs: 120000,
        },
      })
      const wallMs = Math.round(performance.now() - origin)
      const events = store.events('paired-bench', run.runId, 0, 1000)
      const children = events
        .filter((e) => e.type === 'task.started' && e.taskId !== run.runId)
        .map((e) => e.taskId)
      const reads = events
        .filter((e) => e.type === 'tool.completed' && e.data.name === 'file_read')
        .map((event) => {
          const { path, revision, text } = JSON.parse(event.data.output)
          const key = keys.find((key) => key + '.txt' === path)
          return {
            taskId: event.taskId,
            path,
            revision,
            containsExpectedLine: !!key && text.split('\n').includes('REJECT code=' + answer[key]),
          }
        })
      const submitted = (() => {
        try {
          return JSON.parse(run.output)
        } catch {
          return null
        }
      })()
      const answered = run.status === 'completed' && keys.every((key) => submitted?.[key] === answer[key])
      const matching = tasks.map((path) =>
        reads.filter((row) => row.path === path && row.containsExpectedLine),
      )
      const ownReads =
        children.length === 0 && matching.every((group) => group.some((read) => read.taskId === run.runId))
      const delegateBatches = events.filter(
        (e) => e.taskId === run.runId && e.type === 'tool.completed' && e.data.name === 'delegate',
      ).length
      const delegated =
        children.length === 2 &&
        delegateBatches === 1 &&
        reads.every((read) => children.includes(read.taskId)) &&
        matching.every((group) => group.length > 0) &&
        children.every((id) => {
          const owned = reads.filter((row) => row.taskId === id)
          if (!owned.length || new Set(owned.map((row) => row.path)).size !== 1) return false
          const key = keys.find((key) => key + '.txt' === owned[0].path)
          return (
            key &&
            events.some(
              (event) =>
                event.taskId === id &&
                event.type === 'task.completed' &&
                event.data.output.includes(answer[key]),
            )
          )
        })
      const intervals = modelIntervals(store.samples, origin)
      const completions = events.filter((e) => e.type === 'model.completed')
      const usage = completions.filter((e) => e.data.usage)
      const row = {
        pair,
        mode,
        runId: run.runId,
        status: run.status,
        output: run.output,
        answer,
        passed: answered && (mode === 'team' ? delegated : ownReads),
        wallMs,
        childOverlapMs: overlap(intervals, children),
        children,
        reads,
        modelCalls: intervals.length,
        toolCalls: events.filter((e) => e.type === 'tool.started').length,
        delegateBatches,
        meteredCalls: usage.length,
        inputTokens: usage.reduce((n, e) => n + e.data.usage.inputTokens, 0),
        outputTokens: usage.reduce((n, e) => n + e.data.usage.outputTokens, 0),
        intervals,
      }
      for (const read of reads) {
        if (
          !tasks.includes(read.path) ||
          read.revision !==
            createHash('sha256')
              .update(await readFile(join(dir, read.path)))
              .digest('hex')
        )
          row.passed = false
      }
      rows.push(row)
      await save()
      console.log(
        JSON.stringify({
          pair,
          mode,
          passed: row.passed,
          wallMs,
          childOverlapMs: row.childOverlapMs,
          output: row.output,
        }),
      )
    } finally {
      store.close()
    }
  }
}
console.log(join(trial, 'metrics.json'))
if (rows.some((r) => !r.passed)) process.exitCode = 1
