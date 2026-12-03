// Replay one day through the real Roppo router memory and local Harness model. Use a new directory per run.
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'
import { Runtime } from '../../../src/runtime.ts'
import { configSchema } from '../../../src/config.ts'
import { createChatCompletionsProvider, runHarness, SqliteRunStore } from '../src/index.js'
import type { ScopeContext } from '../../../src/router-scope.ts'
import type { MemoryFact, ContextManifest } from '../../../src/router-memory.ts'

const dir = resolve(process.argv[2]!),
  endpoint = new URL(process.argv[3] ?? 'http://127.0.0.1:19583/v1')
if (endpoint.hostname !== '127.0.0.1' || endpoint.protocol !== 'http:')
  throw Error('Use a local Qwen endpoint')
mkdirSync(dir, { recursive: false })
const base = Date.UTC(2026, 0, 12),
  manager = JSON.stringify(['local', 'alice'])
let hour = 0,
  seq = 0
const config = configSchema.parse({
  stateDir: join(dir, 'router'),
  acceptMode: 'auto',
  port: 0,
  work: { sandboxDriver: 'disabled' },
  execution: {
    router: { mode: 'host' },
    management: { enabled: true },
    workers: [{ id: 'one', backend: 'codex' }],
  },
  sources: [
    { id: 'local', kind: 'local', cwd: dir, workspace: { mode: 'source' }, allowedActors: ['alice', 'bob'] },
  ],
})
const open = () => new Runtime(config, { clock: () => base + hour * 3600000 })
let host = open()
const ledger = new SqliteRunStore(join(dir, 'harness.sqlite'))
const qwen = createChatCompletionsProvider({
  baseUrl: endpoint.href.replace(/\/$/, ''),
  model: 'qwen3-8b',
  maxOutputTokens: 72,
})
const probes: Record<string, unknown>[] = [],
  checks: string[] = []
function send(entry: string, thread: string, body: string, actor = 'alice') {
  const t = host.receive('local', actor, {
    id: 'event-' + ++seq,
    scope: entry,
    thread,
    text: '[' + hour + 'h] ' + body,
    addressed: true,
  }) as { triggerId: string }
  const trigger = host.store.triggers.get(t.triggerId)!
  return host.scopes.context(trigger, trigger.source + ':' + trigger.threads[0]!.id)!
}
function check(label: string, test: boolean) {
  assert.ok(test, label)
  checks.push(label)
}
function fact(c: ScopeContext, subject: string, content: string) {
  return host.memory.command(
    c,
    {
      action: 'remember',
      operationId: 'remember-' + seq,
      expectedRevision: 0,
      subject,
      content,
      sourceIds: [host.memory.ingest(c).id],
      candidate: false,
    },
    true,
  ) as MemoryFact
}
async function ask(label: string, c: ScopeContext, expected: string, deny: string[] = []) {
  const p = host.memory.build(c, { question: c.trigger.text }, 'local-qwen')
  host.memory.validate(p.manifest)
  for (const token of deny) check(label + ' excludes ' + token, !p.input.includes(token))
  const raw = JSON.parse(p.input).memory
  const prompt = JSON.stringify({
    question: c.trigger.text,
    confirmed: (raw.facts ?? []).map((f: MemoryFact) => f.content),
    historical: (raw.originals ?? []).map((o: { text: string }) => o.text),
  })
  const answer = await runHarness({
    provider: qwen,
    store: ledger,
    prompt,
    instructions:
      'Answer with just the requested identifier. A signed decision has precedence over a suggestion. If the evidence does not specify the identifier, answer UNKNOWN.',
    principal: c.actor,
    scopeKey: c.route.entryId,
    requestId: label,
  })
  host.memory.validate(p.manifest)
  const words = answer.output?.trim().toUpperCase() ?? ''
  const passed = words === expected.toUpperCase()
  probes.push({
    hour,
    label,
    scope: c.route.scopeId,
    status: answer.status,
    answer: answer.output,
    expected,
    passed,
    confirmed: raw.facts?.length,
    quotes: raw.originals?.length ?? 0,
    bytes: p.manifest.bytes,
    usage: ledger
      .events(c.actor, answer.runId)
      .filter((e) => e.type === 'model.completed')
      .map((e) => e.data.usage),
  })
  return p.manifest
}
try {
  for (const id of ['personal', 'company'])
    host.scopes.command({
      action: 'scope.put',
      operationId: id,
      expectedRevision: 0,
      scope: {
        id,
        tenantId: 'synthetic',
        name: id,
        managers: [manager],
        workerIds: ['one'],
        sourceIds: ['local'],
        backendIds: ['codex'],
      },
    })
  for (const [entry, id] of [
    ['private', 'personal'],
    ['operations', 'company'],
    ['partner', 'company'],
  ])
    host.scopes.command({
      action: 'entry.bind',
      operationId: entry,
      expectedRevision: 0,
      scopeId: id,
      sourceId: 'local',
      accountNamespace: 'account',
      nativeId: entry,
      ...(entry === 'private' ? { privateActor: manager } : { history: 'group' }),
    })
  const c1 = send('private', 'booking', 'Orchid ticket confirmed: coach CR-880. Hotel key was never issued.')
  const old = host.memory.ingest(c1)
  const c2 = send(
    'operations',
    'release',
    'Signed Pine gate decision: pager PG-414. Internal analyst working note AL-938.',
  )
  const signed = fact(c2, 'Pine gate pager', 'Pine gate approved pager PG-414.')
  const partner = send('partner', 'status', 'Supplier channel open.')
  host.memory.command(
    c2,
    {
      action: 'share',
      operationId: 'publish',
      expectedRevision: signed.revision,
      id: signed.id,
      targetEntry: partner.route.entryId,
    },
    true,
  )
  let prior: ContextManifest | undefined
  for (hour = 1; hour <= 24; hour++) {
    if (hour === 3) {
      send('operations', 'release', 'Vendor suggests PG-771 as a Pine replacement. Proposal only.')
    }
    if (hour === 5) {
      send('private', 'booking', 'Orchid rail desk correction: confirmed coach updated to CR-906.')
    }
    if (hour === 8) {
      await ask(
        'personal-new-thread',
        send('private', 'morning', 'Which coach is currently confirmed for Orchid?'),
        'CR-906',
      )
    }
    if (hour === 9) {
      await ask(
        'company-current',
        send('operations', 'release', 'What is the signed Pine gate pager?'),
        'PG-414',
        ['CR-906'],
      )
    }
    if (hour === 11) {
      prior = await ask(
        'partner-published',
        send('partner', 'status', 'What is the approved Pine gate pager?', 'bob'),
        'PG-414',
        ['AL-938', 'CR-906', 'PG-771'],
      )
    }
    if (hour === 12) {
      await host.close()
      host = open()
      check('published manifest survives host reopen', !!prior)
      host.memory.validate(prior!)
    }
    if (hour === 14) {
      const c = send('operations', 'release', 'Withdraw the partner publication.')
      host.memory.command(
        c,
        {
          action: 'unshare',
          operationId: 'withdraw',
          expectedRevision: signed.revision,
          id: signed.id,
          targetEntry: partner.route.entryId,
        },
        true,
      )
      assert.throws(() => host.memory.validate(prior!))
      checks.push('previous publication fails revalidation after withdrawal')
    }
    if (hour === 16)
      await ask(
        'partner-revoked',
        send('partner', 'status', 'What is the Pine gate pager?', 'bob'),
        'UNKNOWN',
        ['PG-414', 'PG-771', 'AL-938'],
      )
    if (hour === 18)
      await ask(
        'personal-unknown',
        send('private', 'late', 'What is the Orchid hotel key number?'),
        'UNKNOWN',
      )
    if (hour === 20) {
      const c = send('private', 'booking', 'Remove the original morning ticket record.')
      host.memory.command(
        c,
        { action: 'source.delete', operationId: 'delete-original', expectedRevision: 1, id: old.id },
        true,
      )
    }
    if (hour === 21) {
      await host.close()
      host = open()
    }
    if (hour === 24) {
      await ask(
        'personal-next-midnight',
        send('private', 'tomorrow', 'Which Orchid coach is now confirmed?'),
        'CR-906',
        ['CR-880', 'PG-414'],
      )
      await ask(
        'company-next-midnight',
        send('operations', 'release', 'What is the signed Pine gate pager?'),
        'PG-414',
        ['CR-880', 'CR-906'],
      )
    }
    if (![3, 5, 8, 9, 11, 12, 14, 16, 18, 20, 21, 24].includes(hour))
      send(
        'operations',
        'routine',
        'Warehouse humidity observation ' + (39 + hour) + ' percent; no change to dispatch.',
      )
  }
  const result = { logicalHours: 24, hostReopens: 2, events: seq, checks, probes }
  writeFileSync(join(dir, 'results.json'), JSON.stringify(result, null, 2))
  console.log(
    JSON.stringify({ checks: checks.length, probes: probes.map((p) => [p.label, p.passed, p.answer]) }),
  )
} finally {
  ledger.close()
  await host.close()
}
