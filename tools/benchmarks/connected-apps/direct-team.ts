/**
 * From the repository root: node --import tsx tools/benchmarks/connected-apps/direct-team.ts
 * --tokenizer http://127.0.0.1:19272 --output tools/benchmarks/connected-apps/direct-team.json
 * The benchmark only submits requests to the local template renderer and tokenizer.
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { ConnectorManager } from '#roppo-harness'
import { Runtime } from '../../../src/runtime.ts'
import { configSchema } from '../../../src/config.ts'
import { managedConnections, prepareManagedConfig } from '../../../src/managed-config.ts'
import { communicationAppKinds } from '../../../src/connected-apps/communications-auth.ts'
import type { ModelRequest } from '../../../src/model.ts'
import { digest, openTokenizer } from './measure.ts'

const options = parseArgs({
  options: { tokenizer: { type: 'string', default: 'http://127.0.0.1:19272' }, output: { type: 'string' } },
}).values
const { tokenizer } = await openTokenizer(options.tokenizer!)
const source = JSON.parse(readFileSync(new URL('./github-public-pr.json', import.meta.url), 'utf8'))
assert.equal(source.sameFacts, true)
const facts = source.results[1].facts
const repository = 'github/github-mcp-server',
  number = Number(facts.number)
const grant = { connection: 'app:github', tool: 'pull_get', arguments: { number } }
const fixture = { number, title: facts.title, base: { sha: facts.base }, head: { sha: facts.head } }
const task =
  'Read GitHub pull request #' +
  number +
  ' in ' +
  repository +
  ' and report its title, base SHA and head SHA.'
const teamTask = task + ' Have two assistants independently read and verify all three facts.'
const finalText = JSON.stringify(facts)
type Route = 'progressive' | 'adaptive' | 'search_schema'
type Mode = Route | 'eager_authorized' | 'eager_exact'
type Spec = NonNullable<ModelRequest['tools']>[number]
type Trace = {
  actor: string
  instructions: string
  input: string
  tools: Spec[]
  steps: { name: string; args: object; reply: string }[]
}
const connectorNames = new Set(['superagent_tools', 'superagent_tool', 'direct_connector_read'])
async function capture(team: boolean, multipleApps: boolean, route: Route) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'roppo-direct-token-'))),
    cwd = join(root, 'project')
  mkdirSync(cwd)
  let reads = 0
  const traces: Trace[] = []
  const ids = new Map<string, string>()
  const normalize = (text: string) =>
    text
      .replaceAll(root, '/bench')
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/gi, (value) => {
        if (!ids.has(value))
          ids.set(value, '00000000-0000-4000-8000-' + String(ids.size + 1).padStart(12, '0'))
        return ids.get(value)!
      })
  const run = async (r: ModelRequest) => {
    const actor = r.role === 'subagent' ? JSON.parse(r.input).task : 'primary'
    const trace: Trace = {
      actor,
      instructions: normalize(r.instructions),
      input: normalize(r.input),
      tools: r.tools ?? [],
      steps: [],
    }
    traces.push(trace)
    const use = async (name: string, args: object) => {
      assert(
        trace.tools.some((s) => s.name === name),
        'Model was not offered ' + name,
      )
      const result = await r.onTool!(name, args, randomUUID())
      const reply = result.contentItems.map((x) => x.text ?? '').join('\n')
      assert(result.success, name + ' failed: ' + reply)
      trace.steps.push({ name, args, reply: normalize(reply) })
      return JSON.parse(reply)
    }
    if (actor === 'primary') {
      let selected = grant
      if (route === 'adaptive') {
        selected = JSON.parse(r.input).suggestedRead
        assert.deepEqual(selected, grant, 'Host did not offer the exact task grant')
      } else if (route === 'search_schema') {
        const found = await use('superagent_tools', { query: 'pull_get', includeSchema: true })
        assert.equal(found[0].connection, grant.connection)
        assert.equal(found[0].tools[0].name, grant.tool)
        assert(found[0].tools[0].inputSchema.required.includes('number'))
      } else {
        const found = await use('superagent_tools', { query: 'pull_get' })
        assert(
          found.some(
            (c: { connection: string; tools: { name: string }[] }) =>
              c.connection === grant.connection && c.tools.some((t) => t.name === grant.tool),
          ),
        )
        const description = await use('superagent_tools', { connection: grant.connection, tool: grant.tool })
        assert(description[0].tools[0].inputSchema.required.includes('number'))
      }
      if (team) {
        const jobs = await use('direct_delegate', {
          tasks: ['Reviewer A', 'Reviewer B'].map((task) => ({
            task,
            files: [],
            connectorReads: [selected],
          })),
        })
        assert.equal(jobs.length, 2)
        for (const job of jobs) assert.equal(job.result.report, finalText)
      } else {
        const received = await use('superagent_tool', { ...selected, requestId: 'pull-4017' })
        assert.deepEqual(received, fixture)
      }
    } else {
      assert.deepEqual(JSON.parse(r.input).assignedReads, [grant])
      assert.deepEqual(await use('direct_connector_read', { index: 0 }), fixture)
    }
    const threadId = r.threadId ?? randomUUID()
    r.onThread?.(threadId)
    return { threadId, turnId: randomUUID(), text: finalText }
  }
  const oldFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    if (url.hostname === 'api.github.com') {
      assert.equal(url.href, 'https://api.github.com/repos/' + repository + '/pulls/' + number)
      assert.equal(init?.method ?? 'GET', 'GET')
      reads++
      await delay(40)
      return Response.json(fixture)
    }
    const token = { access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 3600 }
    if (url.href === 'https://slack.com/api/oauth.v2.access')
      return Response.json({ ok: true, authed_user: token })
    if (url.href === 'https://slack.com/api/auth.test')
      return Response.json({ ok: true, team_id: 'T1', user_id: 'U1' })
    if (
      url.href === 'https://oauth2.googleapis.com/token' ||
      url.href === 'https://login.microsoftonline.com/common/oauth2/v2.0/token'
    )
      return Response.json(token)
    if (url.href === 'https://gmail.googleapis.com/gmail/v1/users/me/profile')
      return Response.json({ emailAddress: 'fixture@example.com' })
    if (url.origin === 'https://graph.microsoft.com' && url.pathname === '/v1.0/me')
      return Response.json({ id: 'reader', mail: 'fixture@example.com' })
    throw Error('Unexpected fixture endpoint')
  }
  const h = new Runtime(
    configSchema.parse({
      stateDir: join(root, 'state'),
      port: 0,
      execution: { router: { mode: 'assessment' }, workers: [] },
      work: { sandboxDriver: 'disabled', network: true },
      sources: [
        {
          id: 'local',
          kind: 'local',
          cwd,
          allowedActors: ['operator'],
          sandbox: 'workspace-write',
          workspace: { mode: 'source' },
        },
      ],
    }),
    { model: { run } },
  )
  try {
    const rev = randomUUID(),
      key = 'AGENTHUB_SETUP_GITHUB_ACCESS_' + rev.replaceAll('-', '').toUpperCase()
    const saved = prepareManagedConfig(
      h.config.stateDir,
      rev,
      managedConnections(h.config.stateDir),
      { [key]: 'fixture-token' },
      true,
    )
    h.store.put('github-access', 'current', { id: rev, account: 'reader', tools: [], checkedAt: Date.now() })
    saved.finish()
    h.connectedApps.save('owner', 'github', repository, 0)
    if (multipleApps) {
      for (const kind of communicationAppKinds) {
        if (process.env['ROPPO_' + kind.toUpperCase() + '_CLIENT_ID'])
          throw Error('Unset deployment connector client IDs when running this local benchmark')
        h.communicationAccounts.configure(kind, 'fixture-app')
        const origin = 'https://fixture.example',
          started = h.communicationAccounts.start(kind, 'owner', origin),
          authorization = new URL(started.url)
        const cb = new URLSearchParams({ code: 'fixture', state: authorization.searchParams.get('state')! })
        assert(await h.communicationAccounts.callback(kind, origin, cb, started.browserNonce))
        h.connectedApps.save('owner', kind, '', h.connectedApps.settings('owner').version)
      }
    }
    const manager = new ConnectorManager(),
      grants = []
    for (const row of h.connectedApps.settings('owner').bindings) {
      const { provider } = h.connectedApps.open('owner', row)!
      manager.register(provider)
      grants.push(...provider.tools.map((tool) => ({ connection: provider.id, tool: tool.name })))
    }
    const specs = (grants: Parameters<typeof manager.bind>[1]) =>
      manager
        .bind('owner', grants)
        .tools.map((s) => ({
          type: 'function' as const,
          name: s.name,
          description: s.description,
          inputSchema: s.inputSchema,
        }))
    const selected = { connection: 'github', tool: 'pull_get' }
    const authorized = specs(grants),
      exact = specs([selected]),
      child = specs([{ ...selected, where: { number } }])
    const chat = h.chat.create('owner', undefined, 'direct')
    const { runId } = h.chat.send(chat.id, 'owner', {
      text: team ? teamTask : task,
      ...(team && { allowSubagents: true }),
      clientMessageId: randomUUID(),
    })
    let state
    for (let i = 0; i < 600; i++) {
      await h.tick()
      state = h.store.db.prepare('SELECT state,error FROM jobs WHERE id=?').get('direct:' + runId)
      if (!['pending', 'running'].includes(String(state?.state))) break
      await delay(10)
    }
    assert.equal(state?.state, 'done', String(state?.error ?? 'Turn did not finish'))
    assert.equal(h.chat.view(chat.id, 'owner').messages.at(-1)?.text, finalText)
    assert.equal(traces.length, team ? 3 : 1)
    return {
      traces: traces.sort((a, b) =>
        a.actor === 'primary' ? -1 : b.actor === 'primary' ? 1 : a.actor.localeCompare(b.actor),
      ),
      reads,
      authorized,
      exact,
      child,
    }
  } finally {
    globalThis.fetch = oldFetch
    await h.close()
    rmSync(root, { force: true, recursive: true })
  }
}
type Capture = Awaited<ReturnType<typeof capture>>
async function local<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(new URL(path, options.tokenizer), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  })
  if (!r.ok) throw Error('Local ' + path + ' failed (' + r.status + ')')
  return r.json() as Promise<T>
}
async function measure(capture: Capture, mode: Mode) {
  const actors = []
  for (const trace of capture.traces) {
    const root = trace.actor === 'primary'
    const eager = mode === 'eager_authorized' || mode === 'eager_exact'
    const tools = !eager
      ? trace.tools
      : [
          ...trace.tools.filter((t) => !connectorNames.has(t.name)),
          ...(root ? (mode === 'eager_exact' ? capture.exact : capture.authorized) : capture.child),
        ]
    const input = JSON.parse(trace.input)
    let instructions = trace.instructions
    if (mode !== 'adaptive' && root) {
      delete input.suggestedRead
      instructions = instructions
        .split('\n')
        .filter((line) => !line.includes('call superagent_tool with suggestedRead'))
        .join('\n')
    }
    if (eager)
      instructions = instructions.replace(
        'Use direct_connector_read with the zero-based index in assignedReads to read each fixed request.',
        'Use github__pull_get with the fixed request in assignedReads.',
      )
    const messages: object[] = [
      { role: 'system', content: instructions },
      { role: 'user', content: JSON.stringify(input) },
    ]
    const wire = tools.map((s) => ({
      type: 'function',
      function: { name: s.name, description: s.description, parameters: s.inputSchema, strict: false },
    }))
    const rounds: { next: string; promptTokens: number }[] = []
    async function record(next: string) {
      const { prompt } = await local<{ prompt: string }>('/apply-template', {
        messages,
        tools: wire,
        add_generation_prompt: true,
      })
      assert(
        prompt.includes('<tool_call>') && prompt.includes(wire[0]!.function.name),
        'Template did not serialize tools',
      )
      const { tokens } = await local<{ tokens: number[] }>('/tokenize', {
        content: prompt,
        add_special: false,
        parse_special: true,
      })
      assert(Array.isArray(tokens) && tokens.length)
      rounds.push({ next, promptTokens: tokens.length })
    }
    for (const step of trace.steps) {
      if (eager && step.name === 'superagent_tools') continue
      const direct = eager && ['superagent_tool', 'direct_connector_read'].includes(step.name)
      const name = direct ? 'github__pull_get' : step.name,
        args = direct ? grant.arguments : step.args
      await record(name)
      const id = 'call_' + rounds.length
      messages.push(
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
        },
        { role: 'tool', tool_call_id: id, content: step.reply },
      )
    }
    await record('final_answer')
    actors.push({
      actor: trace.actor,
      modelVisibleTools: tools.map((t) => t.name),
      rounds,
      promptTokens: rounds.reduce((n, r) => n + r.promptTokens, 0),
    })
  }
  return {
    mode,
    actors,
    promptTokens: actors.reduce((n, a) => n + a.promptTokens, 0),
    modelRounds: actors.reduce((n, a) => n + a.rounds.length, 0),
  }
}
const tasks = []
for (const multipleApps of [false, true])
  for (const team of [false, true]) {
    const run = await capture(team, multipleApps, 'progressive')
    const rows = await Promise.all(
      (['progressive', 'eager_authorized', 'eager_exact'] as const).map((mode) => measure(run, mode)),
    )
    for (const route of ['search_schema', 'adaptive'] as const) {
      const actual = await capture(team, multipleApps, route)
      assert.equal(actual.reads, run.reads)
      rows.push(await measure(actual, route))
    }
    tasks.push({
      apps: multipleApps ? ['github', ...communicationAppKinds] : ['github'],
      task: team ? 'two_independent_readers' : 'single_reader',
      query: team ? teamTask : task,
      verifiedFacts: facts,
      observedFixtureProviderReads: run.reads,
      relativeToEagerPercent: Object.fromEntries(
        rows
          .filter((r) => r.mode !== 'eager_exact' && r.mode !== 'eager_authorized')
          .map((route) => [
            route.mode,
            Object.fromEntries(
              rows
                .filter((r) => r.mode === 'eager_exact' || r.mode === 'eager_authorized')
                .map((eager) => [
                  eager.mode,
                  Number(((100 * (route.promptTokens - eager.promptTokens)) / eager.promptTokens).toFixed(2)),
                ]),
            ),
          ]),
      ),
      rows,
    })
  }
const report = {
  measuredAt: new Date().toISOString(),
  tokenizer: { ...tokenizer, parseSpecial: true },
  method:
    'Controlled tool-call replay. Real ordinary-mode host and Harness run the scripted catalog, combined-search and adaptive calls to completion on a fixed four-field projection of public PR 4017. Each alternative retains the same nonconnector tools, role instructions, task, evidence and reports. Eager rewrites only the connector call and removes both discovery turns. Eager authorized exposes all actions granted to the primary including all its granted writes; both eager children receive exactly their single fixed read. Eager exact gives the primary an oracle-selected pull_get schema. Host enforcement and write approvals are unchanged. Reports include every full prompt prior to a model step, including the final answer step, across every actor. No generation, cached-token discount, billing, latency or quality inference. Host temp paths and v4 UUIDs are normalized across all arms. Adaptive requires the real host to supply and validate suggestedRead. The other arms remove that per-task hint and its instruction before measuring the template. Combined search uses one actual query with includeSchema. The three host routes execute fixture reads; eager counts are counterfactual token measurements.',
  source: { publicRead: 'github-public-pr.json', fixtureSha256: digest(JSON.stringify(fixture)) },
  tasks,
}
const out = JSON.stringify(report, null, 2) + '\n'
if (options.output) writeFileSync(options.output, out)
else process.stdout.write(out)
