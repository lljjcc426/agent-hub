import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { performance } from 'node:perf_hooks'
import { paths, assignments } from './case.mjs'

const [build, root, output] = process.argv.slice(2)
const { createWorkspace } = await import(pathToFileURL(join(build, 'dist/index.js')))
const workspace = await createWorkspace(root, { extendedTools: true })
const context = { principal:'study', runId:'direct', taskId:'direct', attemptId:'one', signal:new AbortController().signal }
const before = performance.now(), answer = {}
const snapshot = await workspace.captureFiles(paths, context)
const tool = workspace.tools.find(t => t.name === 'file_search')
const present = paths.filter(p => snapshot[p])
for (const query of Object.values(assignments).flat()) {
  const page = await tool.execute({ paths, query }, context)
  if (page.nextOffset !== null || page.unreadableFiles || page.matches.some(h => h.revision !== snapshot[h.path].revision))
    throw Error('Incomplete inventory')
  answer[query] = { names: present.filter(p => p.split('/').at(-1) === query).sort(),
    refs: page.matches.map(h => h.path + ':' + h.line).sort() }
}
writeFileSync(output, JSON.stringify({ answer, snapshotReads:1, nativeSearches:4, modelRequests:0,
  totalModelTokens:0, elapsedMs: Math.round((performance.now()-before)*100)/100 }, null, 2)+'\n')
