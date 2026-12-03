import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { roles } from '../wire.mjs'
import { reduceReports } from './receipts.mjs'

const [build, tree, out, arm] = process.argv.slice(2)
const { createWorkspace, runHarness, createChatCompletionsProvider, SqliteRunStore } =
  await import(pathToFileURL(join(build, 'dist/index.js')))
const paths = ['src/flask/signals.py', 'src/flask/logging.py', 'src/flask/cli.py', 'src/flask/__init__.py']
const assignments = { signals: ['signals.py', 'flask.log'], package: ['__init__.py', 'routes.py'] }
const all = Object.values(assignments).flat()
function request(queries) {
  return 'Audit the Flask source for these exact literals: ' + queries.join(', ') + '. The complete scope is exactly ' +
    paths.join(', ') + '. For every literal give all same-basename paths and all lines that contain the exact case-sensitive text. ' +
    'Verify using repository tools. Return only a JSON object keyed by literal. For each literal use "names" (relative paths) ' +
    'and "refs" (relative/path:line strings). Use empty arrays for absence. Do not append snippet text to line numbers.'
}
const model = createChatCompletionsProvider({ baseUrl: process.env.HARNESS_BASE_URL, model: 'qwen3-8b', maxOutputTokens: 512 })
const provider = role => ({ id: 'local-qwen/' + role, step: req => roles.run(role, () => model.step(req)) })
const store = new SqliteRunStore(join(out, 'run.sqlite')), workspace = await createWorkspace(tree, { extendedTools: true })
const decisions = []
let dispatched = false, runId
const parent = provider('parent'), principal = 'study'
try {
  const result = await runHarness({ ...workspace, store, principal, requestId: 'heldout',
    captureFiles(files, owner) { runId = owner.runId; return workspace.captureFiles(files, owner) },
    provider: { ...parent, async step(req) {
      if (!dispatched) {
        dispatched = true
        return { text: '', calls: [{ id: 'dispatch', name: 'delegate', arguments: JSON.stringify({ tasks:
          Object.entries(assignments).map(([role, queries]) => ({ role, files: paths, prompt: request(queries) })) }) }] }
      }
      if (arm !== 'model' && runId) {
        const msg = req.messages.find(m => m.role === 'tool' && m.callId === 'dispatch')
        const journal = store.journal(principal, runId)
        const answer = reduceReports({ reports: msg && JSON.parse(msg.content), read: key => journal.read(key),
          events: store.events(principal, runId, 0, 1000), runId, assignments, paths,
          withheld: arm === 'withhold' ? 'routes.py' : undefined })
        if (answer) {
          decisions.push('certified')
          return { text: JSON.stringify(answer), calls: [] }
        }
      }
      decisions.push(arm === 'model' ? 'model' : 'fallback')
      return parent.step(req)
    } },
    roles: Object.fromEntries(Object.keys(assignments).map(role => [role, { provider: provider(role), tools: ['file_search', 'file_read'] }])),
    allowDelegation: true, prompt: request(all) + ' Combine the two assistant reports.',
    limits: { maxDepth: 1, maxChildren: 2, concurrency: 2, maxSteps: 24, maxToolCalls: 36, maxWallMs: 300000 },
  })
  writeFileSync(join(out, 'answer.json'), JSON.stringify({ status: result.status, answer: result.output ?? null, decisions }) + '\n')
} finally { store.close() }
