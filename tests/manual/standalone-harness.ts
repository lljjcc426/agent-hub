/** Run against an existing loopback model using the same executor and grants as Direct/Team. */
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { configSchema } from '../../src/config.ts'
import { Runtime } from '../../src/runtime.ts'
import { BackendRegistry } from '../../src/backends/registry.ts'
import type { HarnessTurnAudit } from '../../src/backends/harness-turn-store.ts'
import type { ThreadStore } from '../../src/backends/api.ts'

const baseUrl = process.env.HARNESS_BASE_URL ?? 'http://127.0.0.1:19272/v1'
if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseUrl).hostname))
  throw Error('This smoke test requires a loopback model')
const root = mkdtempSync(join(tmpdir(), 'roppo-host-harness-'))
const values = new Map<string, unknown>()
const store: ThreadStore = {
  get: <T>(kind: string, id: string) => values.get(kind + '/' + id) as T | undefined,
  put: (kind, id, value) => {
    values.set(kind + '/' + id, structuredClone(value))
  },
}
const config = configSchema.parse({
  stateDir: join(root, 'state'),
  backends: {
    local: {
      kind: 'openai-chat',
      baseUrl,
      model: process.env.HARNESS_MODEL ?? 'qwen3-8b',
      maxSteps: 6,
      maxOutputTokens: 4096,
    },
  },
  execution: { backend: 'local' },
  sources: [{ id: 'local', kind: 'local', cwd: root, allowedActors: ['test'] }],
})
const registry = new BackendRegistry(config, store)
try {
  if (!process.argv.includes('--product-only'))
    for (const directTurn of [true, false]) {
      const marker = randomBytes(12).toString('hex')
      writeFileSync(join(root, 'marker.txt'), marker)
      let reads = 0,
        steps = 0
      const start = performance.now()
      const result = await registry.run({
        cwd: root,
        managed: true,
        directTurn,
        role: directTurn ? 'router' : 'worker',
        principal: { source: 'local', actor: 'test' },
        instructions: 'Use read_marker to read marker.txt, then return the exact marker. /no_think',
        input: 'Read marker.txt now. You must call read_marker for evidence.',
        schema: directTurn
          ? { type: 'string' }
          : {
              type: 'object',
              properties: { marker: { type: 'string' } },
              required: ['marker'],
              additionalProperties: false,
            },
        tools: [
          {
            type: 'function',
            name: 'read_marker',
            description: 'Read the random marker from marker.txt. Takes no arguments.',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
          },
        ],
        onConfiguration: ({ sent }) => {
          assert.equal(sent.harness, 'roppo')
          steps++
        },
        onTool: async (name) => {
          assert.equal(name, 'read_marker')
          reads++
          return {
            success: true,
            contentItems: [{ type: 'inputText', text: readFileSync(join(root, 'marker.txt'), 'utf8') }],
          }
        },
      })
      assert.ok(reads > 0)
      if (directTurn) assert.ok(result.text.includes(marker))
      else assert.deepEqual(JSON.parse(result.text), { marker })
      const binding = store.get<{ harness: string }>('backend-binding', result.threadId)
      assert.equal(binding?.harness, 'builtin:roppo')
      console.log(
        JSON.stringify({
          mode: directTurn ? 'direct' : 'worker',
          steps,
          reads,
          verified: true,
          wallMs: Math.round(performance.now() - start),
        }),
      )
    }
  if (!process.argv.includes('--executor-only')) {
    const project = realpathSync(root) + '/project'
    mkdirSync(project)
    const host = new Runtime(
      configSchema.parse({
        stateDir: join(root, 'product-state'),
        work: { sandboxDriver: 'disabled' },
        watchdog: { enabled: false },
        backends: {
          local: {
            kind: 'openai-chat',
            baseUrl,
            model: process.env.HARNESS_MODEL ?? 'qwen3-8b',
            maxSteps: 8,
            maxOutputTokens: 2048,
            chatTokenField: 'max_tokens',
          },
        },
        execution: {
          backend: 'local',
          direct: { tools: ['direct_read'] },
          workers: [{ id: 'reader', backend: 'local', tools: ['superagent_read'] }],
        },
        sources: [
          {
            id: 'local',
            kind: 'local',
            cwd: project,
            allowedActors: ['owner'],
            workspace: { mode: 'source' },
          },
        ],
      }),
    )
    function auditForRead(name: string) {
      const turns = host.store
        .list<{ turns: { harnessAudit?: HarnessTurnAudit }[] }>('backend-thread')
        .flatMap((thread) => thread.turns)
      const audit = turns
        .map((turn) => turn.harnessAudit)
        .find((a) => a?.events.some((e) => e.type === 'tool.completed' && e.data.name === name))
      assert.ok(audit)
      assert.equal(audit.status, 'completed')
      assert.equal(audit.events.at(-1)?.type, 'run.completed')
      assert.deepEqual(
        audit.events.map((e) => e.sequence),
        audit.events.map((_, i) => i + 1),
      )
      return { runId: audit.runId, events: audit.events.length }
    }
    async function settle(check: () => boolean) {
      const until = Date.now() + 90000
      while (Date.now() < until) {
        await host.tick()
        await host.flush()
        if (check()) return
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      throw Error(
        'Product turn timed out. Jobs ' +
          JSON.stringify(host.store.db.prepare('SELECT kind,state,error FROM jobs').all()),
      )
    }
    try {
      const marker = randomBytes(12).toString('hex')
      writeFileSync(join(project, 'marker.txt'), marker)
      const chat = host.chat.create('owner', undefined, 'direct'),
        start = performance.now()
      const direct = host.chat.send(chat.id, 'owner', {
        clientMessageId: 'direct-smoke',
        text: 'Call direct_read with exactly the JSON arguments {"path":"marker.txt"}. It is relative to the current workspace. After a successful read, answer with the returned file text. Use the tool even if you think you know the answer. /no_think',
      })
      await settle(
        () =>
          host.store.db.prepare('SELECT state FROM jobs WHERE id=?').get('direct:' + direct.runId)?.state ===
          'done',
      )
      const final = host.chat.view(chat.id, 'owner').messages.at(-1)
      assert.equal(final?.role, 'assistant')
      assert.ok(
        final.text.includes(marker),
        JSON.stringify({
          reply: final.text,
          toolEvents: host.store
            .list<{ turns: { items: unknown[] }[] }>('backend-thread')
            .flatMap((t) => t.turns.flatMap((turn) => turn.items)),
        }).slice(-3500),
      )
      const reads = host.activity
        .list()
        .filter((call) => call.name === 'direct_read' && call.state === 'completed').length
      assert.ok(reads)
      console.log(
        JSON.stringify({
          mode: 'runtime-chat-direct',
          ...auditForRead('direct_read'),
          reads,
          verified: true,
          wallMs: Math.round(performance.now() - start),
        }),
      )
      const workerMarker = randomBytes(12).toString('hex')
      writeFileSync(join(project, 'worker.txt'), workerMarker)
      const workStart = performance.now()
      host.receive('local', 'owner', {
        id: 'worker-smoke',
        thread: 'worker-smoke',
        addressed: true,
        text: 'Read worker.txt with superagent_read using resource files/worker.txt. Return the exact file text as the reply in your Worker report. /no_think',
      })
      await settle(() => host.store.deliveries().some((d) => d.kind === 'reply' && d.status === 'sent'))
      const reply = host.store.deliveries().find((d) => d.kind === 'reply' && d.status === 'sent')
      assert.ok(reply?.text.includes(workerMarker), reply?.text ?? 'No Worker reply')
      const workerReads = host.activity
        .list()
        .filter((call) => call.name === 'superagent_read' && call.state === 'completed').length
      assert.ok(workerReads)
      console.log(
        JSON.stringify({
          mode: 'runtime-source-router-worker',
          ...auditForRead('superagent_read'),
          reads: workerReads,
          verified: true,
          wallMs: Math.round(performance.now() - workStart),
        }),
      )
    } finally {
      await host.close()
    }
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}
