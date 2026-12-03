import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { roles as activeRole } from './wire.mjs'

const [build, root, out, topology] = process.argv.slice(2)
const { createChatCompletionsProvider, createWorkspace, runHarness, SqliteRunStore } =
  await import(pathToFileURL(join(build, 'index.js')))
const files = ['src/_pytest/config/argparsing.py', 'src/_pytest/helpconfig.py',
  'src/_pytest/_io/terminalwriter.py', 'src/_pytest/_io/__init__.py']
const assignments = {
  config: ['argparsing.py', 'pytestdebug.log'],
  io: ['terminalwriter.py', 'test_repro_skip_class.py'],
}
const all = Object.values(assignments).flat()
const listings = files.join(', ')
function prompt(queries) {
  return 'Audit this pytest checkout for the following literal names: ' + queries.join(', ') +
    '. The complete scope is exactly these four files: ' + listings +
    '. For each literal, report separately every path whose basename exactly equals the literal, and every line whose contents contain the exact case-sensitive literal. ' +
    'Use repository tools to verify. Return one JSON object keyed by the literal. Each value must have "names" (relative paths) and "refs" (relative/path:line strings). Use empty arrays for absence. No other keys or prose.'
}
const llm = createChatCompletionsProvider({ baseUrl: process.env.HARNESS_BASE_URL,
  model: 'qwen3-8b', maxOutputTokens: 512 })
const provider = role => ({ id: 'local-qwen/' + role,
  step: req => activeRole.run(role, () => llm.step(req)) })
const workspace = await createWorkspace(root, { extendedTools: true })
const team = topology === 'team'
let dispatch = team
const parent = provider('parent')
const driver = { ...parent, async step(request) {
  if (!dispatch) return parent.step(request)
  dispatch = false
  return { text: '', calls: [{ id: 'dispatch', name: 'delegate', arguments: JSON.stringify({
    tasks: Object.entries(assignments).map(([role, queries]) => ({ role, files, prompt: prompt(queries) })),
  }) }] }
} }
const store = new SqliteRunStore(join(out, 'run.sqlite'))
try {
  const result = await runHarness({
    ...workspace, store, principal: 'study', requestId: 'audit', provider: driver, allowDelegation: team,
    ...(team && { roles: Object.fromEntries(Object.keys(assignments).map(role =>
      [role, { provider: provider(role), tools: ['file_search', 'file_read'] }])) }),
    prompt: prompt(all) + (team ? ' Two assistants verify disjoint literals. Combine their findings into the requested JSON.' : ''),
    limits: { maxDepth: 1, maxChildren: 2, concurrency: 2, maxSteps: 24, maxToolCalls: 36, maxWallMs: 300000 },
  })
  writeFileSync(join(out, 'answer.json'), JSON.stringify({ status: result.status, answer: result.output ?? null }) + '\n')
  console.log(JSON.stringify({ status: result.status }))
} finally { store.close() }
