/** Run a real local model through ordinary chat with a fixed, read-only public PR fixture.
 * node --import tsx tools/benchmarks/connected-apps/model-smoke.ts [--url http://127.0.0.1:19272] [--output file.json]
 */
import { readFileSync, writeFileSync, mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { parseArgs } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { Runtime } from '../../../src/runtime.ts'
import { configSchema } from '../../../src/config.ts'
import { managedConnections, prepareManagedConfig } from '../../../src/managed-config.ts'

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://127.0.0.1:19272' },
    output: { type: 'string' },
    samples: { type: 'string', default: '1' },
  },
})
const api = new URL(values.url!)
if (!['127.0.0.1', 'localhost', '[::1]'].includes(api.hostname)) throw Error('Select a local model server')
const network = globalThis.fetch
const models = await (await network(api.origin + '/v1/models')).json()
const model = String(models.data[0].id)
const f = JSON.parse(readFileSync(new URL('./github-public-pr.json', import.meta.url), 'utf8')).results[1]
  .facts
const pr = { number: f.number, title: f.title, base: { sha: f.base }, head: { sha: f.head } }
const root = mkdtempSync(join(tmpdir(), 'roppo-local-app-')),
  cwd = join(root, 'repo')
mkdirSync(cwd)
let reads = 0,
  modelCalls = 0
const usage: { input: number; output: number }[] = []
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input.toString())
  if (
    url.href === 'https://api.github.com/repos/github/github-mcp-server/pulls/' + pr.number &&
    (!init?.method || init.method === 'GET')
  ) {
    reads++
    await delay(100)
    return Response.json(pr)
  }
  if (url.origin !== api.origin) throw Error('Outside the local benchmark')
  if (url.pathname.endsWith('/chat/completions')) modelCalls++
  const res = await network(input, init)
  if (
    url.pathname.endsWith('/chat/completions') &&
    res.headers.get('content-type')?.includes('application/json')
  ) {
    const body = await res.clone().json()
    if (body.usage) usage.push({ input: body.usage.prompt_tokens, output: body.usage.completion_tokens })
  }
  return res
}
const stateDir = join(root, 'state'),
  h = new Runtime(
    configSchema.parse({
      stateDir,
      port: 0,
      backends: { local: { kind: 'openai-chat', baseUrl: api.origin + '/v1', model } },
      execution: {
        backend: 'local',
        direct: {
          tools: ['superagent_tool', 'superagent_tools', 'direct_delegate', 'direct_connector_read'],
        },
        workers: [],
      },
      sources: [
        { id: 'local', kind: 'local', cwd, allowedActors: ['operator'], workspace: { mode: 'source' } },
      ],
      work: { network: true, sandboxDriver: 'disabled' },
    }),
  )
try {
  const revision = randomUUID(),
    account = 'fixture-reader'
  const key = 'AGENTHUB_SETUP_GITHUB_ACCESS_' + revision.replaceAll('-', '').toUpperCase()
  const prepared = prepareManagedConfig(
    stateDir,
    revision,
    managedConnections(stateDir),
    { [key]: 'fixture' },
    true,
  )
  h.store.put('github-access', 'current', { id: revision, account, tools: [], checkedAt: Date.now() })
  prepared.finish()
  h.connectedApps.save('owner', 'github', 'github/github-mcp-server', 0)
  const trials = []
  const samples = Number(values.samples)
  if (!Number.isInteger(samples) || samples < 1 || samples > 20) throw Error('Select 1–20 samples per task')
  for (let sample = 1; sample <= samples; sample++)
    for (const team of [false, true]) {
      const conversation = h.chat.create('owner', undefined, 'direct')
      const start = performance.now(),
        initialReads = reads,
        initialCalls = modelCalls,
        initialUsage = usage.length
      const url = 'https://github.com/github/github-mcp-server/pull/' + pr.number
      const task =
        (team
          ? 'Delegate two independent reads to two assistants in one direct_delegate call, assigning the fixed suggestedRead to each assistant (connectorReads). Each assistant must actually perform its own direct_connector_read. Report the agreed result. '
          : 'Use the connected app to read the PR. ') +
        'For ' +
        url +
        ' return the exact PR title and full 40-character head SHA.'
      const id = h.chat.send(conversation.id, 'owner', {
        text: task,
        allowSubagents: team ? true : undefined,
        clientMessageId: randomUUID(),
      }).runId
      let state
      while (performance.now() - start < 240000) {
        await h.tick()
        state = h.store.db.prepare('SELECT state,error FROM jobs WHERE id=?').get('direct:' + id)
        if (state && !['running', 'pending'].includes(String(state.state))) break
        await delay(100)
      }
      const jobs = h.work.list('direct:' + id)
      const receipts = h.store
        .list<{ ticketId: string; agentId?: string; state: string }>('tool-receipt')
        .filter((r) => r.ticketId === 'direct:' + id)
      const answer = h.chat.view(conversation.id, 'owner').messages.at(-1)?.text ?? ''
      const correct = answer.includes(f.title) && answer.includes(f.head)
      const readers = new Set(
        receipts.filter((r) => r.agentId && r.state === 'complete').map((r) => r.agentId),
      )
      trials.push({
        sample,
        mode: team ? 'two_assistants' : 'single',
        state: state?.state,
        error: state?.error ?? null,
        correct,
        actualAssistants: jobs.length,
        verifiedReaders: readers.size,
        passed: correct && state?.state === 'done' && (!team || readers.size === 2),
        providerRequests: reads - initialReads,
        modelRequests: modelCalls - initialCalls,
        elapsedMs: Math.round(performance.now() - start),
        ...(usage.length > initialUsage && { reportedNonStreamingUsage: usage.slice(initialUsage) }),
        answer,
      })
    }
  const data =
    JSON.stringify(
      {
        measuredAt: new Date().toISOString(),
        model,
        method:
          'Actual local model generations through Direct. Only non-streaming replies supply per-call usage in this recorder. GitHub transport returns the same public PR facts as github-public-pr.json. No service account, remote write, competitor inference or cached-token estimate.',
        trials,
      },
      null,
      2,
    ) + '\n'
  if (values.output) writeFileSync(values.output, data)
  else process.stdout.write(data)
  if (trials.some((t) => !t.passed)) process.exitCode = 1
} finally {
  await h.close()
  globalThis.fetch = network
  rmSync(root, { recursive: true, force: true })
}
