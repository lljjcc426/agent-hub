// The host fixes the task graph. Every child and the final synthesis call the local model.
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import {
  createChatCompletionsProvider,
  createMemoryWorkspace,
  runHarness,
  SqliteRunStore,
} from '../dist/index.js'
const out = resolve(process.argv[2]),
  endpoint = new URL(process.argv[3] ?? 'http://127.0.0.1:19583/v1')
if (endpoint.hostname !== '127.0.0.1' || endpoint.protocol !== 'http:') throw Error('Local model required')
mkdirSync(out, { recursive: false })
const filler = Array.from(
  { length: 110 },
  (_, i) => 'Routine shipping check ' + i + ' cleared. General receipt FN-' + (1000 + i) + '.',
).join('\n')
const budget = Number(process.argv[4] ?? 3000)
const files = {
  'approved.txt': 'Signed Orange release pager is BY-619. Pilot release has no waiver.\n' + filler,
  'draft.txt':
    'Orange vendor suggestions: alternate pager is SX-721. No approval has been issued.\n' + filler,
}
const model = createChatCompletionsProvider({
  baseUrl: endpoint.href.replace(/\/$/, ''),
  model: 'qwen3-8b',
  maxOutputTokens: 128,
})
const store = new SqliteRunStore(join(out, 'ledger.sqlite')),
  requests = []
const evidence = { approved: 'BY-619', draft: 'SX-721' }
function child(role) {
  return {
    id: 'qwen-local/' + role,
    async step(req) {
      const view = JSON.stringify(req.messages)
      requests.push({
        role,
        bytes: Buffer.byteLength(view),
        seesOwn: view.includes(evidence[role]),
        seesPeer: view.includes(evidence[role === 'draft' ? 'approved' : 'draft']),
      })
      return model.step(req)
    },
  }
}
let planned = false
const parent = {
  id: 'qwen-local/coordinator',
  async step(req) {
    if (!planned) {
      planned = true
      return {
        text: '',
        calls: [
          {
            id: 'dispatch',
            name: 'delegate',
            arguments: JSON.stringify({
              tasks: ['approved', 'draft'].map((role) => ({
                prompt:
                  'Read ' +
                  role +
                  '.txt and report the Orange pager and whether it is signed or proposed. Cite the identifier. Keep the report to one short sentence.',
                files: [role + '.txt'],
                role,
              })),
            }),
          },
        ],
      }
    }
    requests.push({ role: 'parent', bytes: Buffer.byteLength(JSON.stringify(req.messages)) })
    return model.step(req)
  },
}
const workspace = createMemoryWorkspace(files)
try {
  const result = await runHarness({
    ...workspace,
    provider: parent,
    store,
    principal: 'board',
    requestId: 'day',
    contextBytes: budget ? 6500 : 0,
    prompt:
      'Coordinate the two independent reports. Return the signed Orange pager and the proposed pager in that order. Use only the reports.',
    allowDelegation: true,
    roles: {
      approved: {
        provider: child('approved'),
        ...(budget && { contextBytes: budget }),
        tools: ['file_read'],
      },
      draft: { provider: child('draft'), ...(budget && { contextBytes: budget }), tools: ['file_read'] },
    },
    limits: { maxSteps: 20, maxToolCalls: 16, maxChildren: 2, concurrency: 2 },
  })
  const events = store.events('board', result.runId, 0, 1000)
  const usage = events
    .filter((e) => e.type === 'model.completed')
    .map((e) => e.data.usage)
    .filter(Boolean)
  const summary = {
    result,
    requests,
    budget,
    inputTokens: usage.reduce((n, u) => n + (u.inputTokens ?? 0), 0),
    outputTokens: usage.reduce((n, u) => n + (u.outputTokens ?? 0), 0),
    compactions: events
      .filter((e) => e.type === 'context.compacted')
      .map((e) => ({ task: e.taskId, ...e.data })),
    tasks: events
      .filter((e) => e.type === 'task.completed')
      .map((e) => ({ task: e.taskId, output: e.data.output })),
    modelCalls: requests.length,
    observedPeerInChild: requests.some((r) => r.seesPeer),
    correct: /BY-619[\s\S]*SX-721/i.test(result.output ?? ''),
  }
  writeFileSync(join(out, 'result.json'), JSON.stringify(summary, null, 2))
  console.log(
    JSON.stringify({
      status: result.status,
      answer: result.output,
      correct: summary.correct,
      modelCalls: summary.modelCalls,
      compactions: summary.compactions.length,
      observedPeerInChild: summary.observedPeerInChild,
    }),
  )
} finally {
  store.close()
}
