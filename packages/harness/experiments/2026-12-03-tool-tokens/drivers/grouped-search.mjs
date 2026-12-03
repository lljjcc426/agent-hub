// Node >=22.19, after building packages/harness. Run against a Qwen llama.cpp tokenizer.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const arm = process.argv[2] || 'latest'
const manifest = JSON.parse(await readFile(new URL('build-' + arm + '.json', import.meta.url)))
const moduleUrl = pathToFileURL(join(manifest.frozen, 'dist', 'environments/text-operations.js'))
const { searchTool } = await import(moduleUrl)

const base = process.env.ROPPO_TOKEN_URL || 'http://127.0.0.1:19391'
const digest = value => createHash('sha256').update(value).digest('hex')
async function tokens(text) {
  const response = await fetch(new URL('/tokenize', base), { method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: text, add_special: false }),
  })
  assert.ok(response.ok, 'Tokenizer failed: ' + response.status)
  const { tokens } = await response.json()
  assert.ok(Array.isArray(tokens))
  return tokens.length
}

const pathNames = ['src/routes/enroll.ts', 'src/runtime/checks.ts', 'tests/enrollment.test.ts', 'src/index.ts']
const agents = ['route', 'validate', 'test', 'entry']
const scenarios = []
for (const [fileCount, hits] of [[1, 1], [4, 1], [4, 8]]) {
  const paths = pathNames.slice(0, fileCount)
  const table = new Map(paths.map(path => {
    const text = Array.from({ length: hits }, (_, i) => agents.map(term => 'export const ' + term + i + ' = ' + i).join('\n')).join('\n')
    return [path, { text, revision: digest(text) }]
  }))
  const load = async path => table.get(path)
  const flatTool = searchTool(load)
  const groupedTool = searchTool(load, { snapshotPaths: () => paths })
  const usage = await Promise.all(agents.map(async taskId => {
    const context = { principal: 'coordinator', runId: 'bench', taskId, operationId: 'search', signal: new AbortController().signal }
    const flat = await flatTool.execute({ paths, query: taskId, limit: 100 }, context)
    const group = await groupedTool.execute({ query: taskId, limit: 100 }, context)
    const expanded = group.matches.flatMap(({ path, revision, hits }) => hits.map(hit => ({ path, revision, ...hit })))
    assert.deepEqual(flat.matches, expanded)
    assert.equal(flat.matches.length, fileCount * hits)
    assert.equal(flat.nextOffset, group.nextOffset)
    const flatJSON = JSON.stringify(flat), groupJSON = JSON.stringify(group)
    return { taskId, matches: expanded.length, flatBytes: Buffer.byteLength(flatJSON), groupedBytes: Buffer.byteLength(groupJSON),
      flatTokens: await tokens(flatJSON), groupedTokens: await tokens(groupJSON) }
  }))
  const totals = Object.fromEntries(['flatBytes', 'groupedBytes', 'flatTokens', 'groupedTokens'].map(key =>
    [key, usage.reduce((sum, row) => sum + row[key], 0)]))
  scenarios.push({ agents: agents.length, fileCount, hitsPerFilePerChild: hits, usage, totals })
}
const modulePath = moduleUrl
const model = await (await fetch(new URL('/v1/models', base))).json()
console.log(JSON.stringify({ moduleSha256: digest(await readFile(modulePath)), model: model.data?.[0]?.id,
  measure: 'Tool response payloads under Qwen tokenizer, no model inference; identical expanded matches and cursors; excludes assistant request arguments and all other messages.',
  scenarios }, null, 2))
