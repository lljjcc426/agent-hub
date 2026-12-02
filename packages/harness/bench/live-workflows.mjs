// Exercise the built package and check disk contents and ledger receipts independently of the model's final prose.
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { SqliteRunStore, createModelProvider, createWorkspace, runHarness } from '../dist/index.js'

const out = resolve(process.argv[2] ?? 'validation/live-workflows')
await mkdir(out, { recursive: true })
const trial = await mkdtemp(join(out, 'trial-'))
const baseUrl = process.env.HARNESS_BASE_URL ?? 'http://127.0.0.1:19272/v1'
if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseUrl).hostname))
  throw Error('This experiment uses a loopback model')
const model = process.env.HARNESS_MODEL ?? 'qwen3-8b'
const provider = createModelProvider({
  protocol: 'chat-completions',
  baseUrl,
  model,
  maxOutputTokens: 1024,
  timeoutMs: 90000,
})
const store = new SqliteRunStore(join(trial, 'runs.sqlite'))
const rows = []
async function run(name, prompt, extra, grade) {
  const target = join(trial, name)
  await mkdir(target)
  const nonce = randomBytes(7).toString('hex')
  await writeFile(join(target, 'note.txt'), 'LABEL=' + nonce + '\nSTATE=draft\n')
  const ws = await createWorkspace(target, { writable: true, extendedTools: true })
  const start = performance.now()
  const result = await runHarness({
    principal: 'live',
    provider,
    requestId: name,
    prompt,
    store,
    ...ws,
    limits: { maxSteps: 15, maxChildren: 2, concurrency: 2 },
    ...extra,
  })
  const events = store.events('live', result.runId, 0, 1000)
  const text = await readFile(join(target, 'note.txt'), 'utf8')
  const steps = events.filter((e) => e.type === 'model.completed')
  const tools = events
    .filter((e) => e.type === 'tool.completed')
    .map((e) => ({ name: e.data.name, task: e.taskId === result.runId ? 'root' : 'child' }))
  const passed = result.status === 'completed' && grade({ text, nonce, result, tools, events })
  const row = {
    name,
    runId: result.runId,
    passed,
    status: result.status,
    output: result.output,
    wallMs: Math.round(performance.now() - start),
    tools,
    modelSteps: steps.length,
    inputTokens: steps.reduce((n, e) => n + (e.data.usage?.inputTokens ?? 0), 0),
    outputTokens: steps.reduce((n, e) => n + (e.data.usage?.outputTokens ?? 0), 0),
  }
  rows.push(row)
  console.log(JSON.stringify(row))
}
try {
  await run(
    'json',
    'Read note.txt using file_read. Return exactly one JSON object with its LABEL value as string property label. Do not include markdown.',
    {
      outputSchema: {
        type: 'object',
        required: ['label'],
        properties: { label: { type: 'string' } },
        additionalProperties: false,
      },
    },
    ({ nonce, result, tools }) =>
      JSON.parse(result.output).label === nonce && tools.some((t) => t.name === 'file_read'),
  )
  await run(
    'proposal',
    'You are the coordinator. First use delegate with ONE task, files ["note.txt"] and writeFiles ["note.txt"]. Tell it to read note.txt and use file_edit to change STATE=draft to STATE=ready while preserving LABEL and both newlines. Then YOU must call apply_artifact with its returned artifact id. Never edit directly. Summarize after applying.',
    {
      allowDelegation: true,
    },
    ({ text, nonce, tools }) =>
      text === 'LABEL=' + nonce + '\nSTATE=ready\n' &&
      tools.some((t) => t.name === 'file_edit' && t.task === 'child') &&
      tools.some((t) => t.name === 'apply_artifact'),
  )
  await run(
    'patch',
    'Find the STATE=draft line in note.txt with file_search. Use file_patch to replace only STATE=draft with STATE=checked, preserving all other bytes. Return the resulting state.',
    {},
    ({ text, nonce, tools }) =>
      text === 'LABEL=' + nonce + '\nSTATE=checked\n' &&
      ['file_search', 'file_patch'].every((n) => tools.some((t) => t.name === n)),
  )
} finally {
  store.close()
  await writeFile(join(trial, 'metrics.json'), JSON.stringify({ model, baseUrl, rows }, null, 2) + '\n')
}
if (rows.some((row) => !row.passed)) process.exitCode = 1
