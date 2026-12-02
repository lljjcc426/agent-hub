// Run from the tested checkout with Node 24 and tsx. All calls come from the real API backend.
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Runtime } from '../../../../src/runtime.ts'
import { configSchema } from '../../../../src/config.ts'
import { grade, summarize } from './score.mjs'

const [endpoint, output] = process.argv.slice(2)
if (!endpoint || !output) throw Error('Usage: run.mjs QWEN_ROOT_URL NEW_OUTPUT_JSON')
const fixtures = [
  { path: 'alpha.conf', before: 'workers=2\n', after: 'workers=3\n' },
  { path: 'beta.conf', before: 'retries=4\n', after: 'retries=5\n' },
]
const question = 'Use two assistants, one per file. In alpha.conf change workers=2 to workers=3. In beta.conf change retries=4 to retries=5. Delegate both with permission to propose edits using file_patch. When they finish, review each proposal by ID with read_artifact. If its change matches the request, apply it with apply_artifact using that ID. Report the outcome for both files.'
const scratch = await realpath(await mkdtemp(join(tmpdir(), 'direct-proposals-')))
const project = join(scratch, 'project')
await mkdir(project)
for (const f of fixtures) await writeFile(join(project, f.path), f.before)
const model = 'qwen3-8b'
const driver = process.platform === 'darwin' ? 'seatbelt' : 'bubblewrap'
const requestTimeoutMs = Number(process.env.QWEN_REQUEST_TIMEOUT_MS ?? 180_000)
const turnTimeoutMs = Number(process.env.DIRECT_TURN_TIMEOUT_MS ?? 600_000)
const settings = { kind: 'openai-chat', model, maxSteps: 10, maxToolCalls: 20, maxOutputTokens: 512,
  chatTokenField: 'max_tokens', parameters: { temperature: 0, seed: 42 }, requestTimeoutMs }
const config = configSchema.parse({
  stateDir: join(scratch, 'state'), port: 0, turnTimeoutMs,
  work: { sandboxDriver: driver, network: false },
  backends: { localqwen: { ...settings, baseUrl: new URL('/v1', endpoint).href } },
  execution: { backend: 'localqwen', router: { mode: 'client' }, workers: [] },
  sources: [{ id: 'local', kind: 'local', cwd: project, allowedActors: ['operator'],
    sandbox: 'workspace-write', workspace: { mode: 'source' } }],
})
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const runtime = new Runtime(config)
const chat = runtime.chat.create('owner', undefined, 'direct')
const readTargets = async () => Object.fromEntries(await Promise.all(fixtures.map(async f =>
  [f.path, await readFile(join(project, f.path), 'utf8').catch(() => null)])))
const approvals = []
let error, jobState
let runId
const start = Date.now()
function maybeJson(s) { try { return JSON.parse(s) } catch { return s } }

function messagesFor(id) {
  if (!id) return []
  const thread = runtime.store.get('backend-thread', id)
  let step = 0
  return (thread?.messages ?? []).filter(m => m.role === 'assistant').map(m => ({
    step: ++step, text: m.content, calls: (m.tool_calls ?? []).map(c => {
      const result = thread.effects[c.id]?.result
      return { name: c.function.name, args: maybeJson(c.function.arguments), success: result?.success ?? null,
        receipt: maybeJson(result?.contentItems[0]?.text ?? null) }
    })
  }))
}
let record
try {
  const sent = runtime.chat.send(chat.id, 'owner', {text: question, allowSubagents: true, clientMessageId: randomUUID()})
  runId = sent.runId
  for (;;) {
    await runtime.tick()
    for (const action of runtime.permissions.forChat(chat.id).filter(a => a.phase === 'pending')) {
      // Stand in for the user's two allowed writes. Never call a model tool from the fixture.
      const allow = action.tool === 'apply_artifact' && fixtures.some(f => f.path === action.facts.path)
      approvals.push({ tool: action.tool, path: action.facts.path, accepted: allow, beforeDecision: await readTargets() })
      runtime.chat.answerApproval(chat.id, 'owner', action.id, allow ? 'accept' : 'decline')
    }
    const job = runtime.store.db.prepare('SELECT state,error FROM jobs WHERE id=?').get('direct:' + runId)
    if (job && !['running','pending'].includes(job.state)) {
      jobState = job.state
      if (job.error) error = job.error
      break
    }
    if (Date.now() - start > turnTimeoutMs + 10_000) throw Error('Direct turn timed out')
    await new Promise(resolve => setTimeout(resolve, 100))
  }
} catch (cause) { error = String(cause.message ?? cause) }
finally {
  try {
    const jobs = runtime.work.list('direct:' + runId)
    const assistants = jobs.filter(j => j.kind === 'agent').map(j => ({
      id: j.id, state: j.state, files: JSON.parse(j.prompt).materials.map(f => f.path),
      published: j.result ?? null, steps: messagesFor(j.threadId),
    }))
    const root = runtime.store.get('chat-conversation',chat.id)
    const usage = runtime.store.list('model-usage').map(r => ({
      role: r.role, assistantId: r.agentId ?? null, state: r.state, attempts: r.attempts,
      steps: Object.values(r.steps),
    }))
    record = { revision, model, settings, turnTimeoutMs, driver, node:process.version, question, fixtures, jobState, error,
      elapsedMs: Date.now() - start, assistants, coordinator: messagesFor(root?.directSession?.threadId),
      approvals, finalFiles: await readTargets(), answer: runtime.chat.view(chat.id,'owner').messages.at(-1)?.text,
      usage, totals:summarize(usage) }
    record.grade = grade(record)
    await writeFile(output, JSON.stringify(record,null,2).replaceAll(scratch,'<fixture>')+'\n', {flag:'wx'})
  } finally { await runtime.close(); await rm(scratch,{recursive:true,force:true}) }
}
console.log(JSON.stringify({jobState,error,grade:record.grade,totals:record.totals,elapsedMs:record.elapsedMs}))
if (!record.grade.passed) process.exitCode=1
