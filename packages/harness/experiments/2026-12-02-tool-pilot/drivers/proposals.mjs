// Run with Node >=22.19: node proposals.mjs > proposal-results.json
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const manifest = JSON.parse(await readFile(new URL('../sources/build.json', import.meta.url), 'utf8'))
const dist = process.env.HARNESS_DIST
assert.ok(dist, 'Set HARNESS_DIST to the compiled harness dist directory')
const treeHash = createHash('sha256')
for (const entry of (await readdir(dist, { recursive: true })).sort()) {
  const path = join(dist, entry)
  if (!(await stat(path)).isFile()) continue
  treeHash.update(entry).update('\0').update(createHash('sha256').update(await readFile(path)).digest())
}
const distHash = treeHash.digest('hex')
assert.equal(distHash, manifest.dist)
const { runHarness, SqliteRunStore, createWorkspace } = await import(pathToFileURL(join(dist, 'index.js')))
const call = (name, args, id = name) => ({ text: '', calls: [{ name, id, arguments: JSON.stringify(args) }] })
const finish = text => ({ text, calls: [] })
const hash = text => createHash('sha256').update(text).digest('hex')

async function scenario(kind, paths) {
  const dir = await mkdtemp(join(tmpdir(), 'roppo-proposals-'))
  const store = new SqliteRunStore(':memory:')
  const names = [...new Set(paths)]
  const starting = Object.fromEntries(names.map(path => [path, 'base-' + path]))
  const disk = async () => Object.fromEntries(await Promise.all(names.map(async path => [path, await readFile(join(dir, path), 'utf8')])))
  const toolSets = {}
  const baseReads = {}
  const receipts = []
  const reviewer = kind === 'same-file'
  let reviewerRejection
  let artifacts
  let beforeApply
  const drafts = paths.map((path, index) => ({
    key: 'writer-' + index, role: 'writer', prompt: 'writer-' + index,
    files: [path], writeFiles: [path]
  }))
  if (reviewer) drafts.push({
    key: 'reviewer', role: 'reviewer', prompt: 'reviewer',
    files: [paths[0]], writeFiles: [paths[0]]
  })
  // Hold both writers' scripted providers after file_read, exercising simultaneous live tasks.
  const readersReady = Promise.withResolvers()
  async function step({ messages, tools, signal }) {
    const name = messages.find(m => m.role === 'user').content
    const last = messages.at(-1)
    toolSets[name] = tools.map(tool => tool.name).sort()
    if (name.startsWith('writer-')) {
      const path = paths[Number(name.slice(7))]
      if (last.role === 'user') return call('file_read', { path })
      if (last.callId === 'file_read') {
        const live = JSON.parse(last.content)
        assert.equal(live.revision, hash(starting[path]))
        baseReads[name] = live.revision
        if (Object.keys(baseReads).length === paths.length) readersReady.resolve()
        await readersReady.promise
        signal?.throwIfAborted()
        return call('file_edit', { path, revision: live.revision, text: name })
      }
      assert.equal(JSON.parse(last.content).revision, hash(name))
      return finish(name)
    }
    if (name === 'reviewer') {
      assert.deepEqual(toolSets[name], ['file_read'])
      if (last.role === 'user') return call('file_edit', { path: paths[0], revision: hash(starting[paths[0]]), text: 'forbidden' })
      reviewerRejection = JSON.parse(last.content)
      assert.equal(reviewerRejection.executed, false)
      assert.match(reviewerRejection.error, /not available/i)
      return finish(name)
    }
    if (last.role === 'user') return call('delegate', { tasks: drafts })
    if (last.callId === 'delegate') {
      const reports = JSON.parse(last.content)
      assert.equal(reports.length, drafts.length)
      assert.ok(reports.every(item => item.status === 'completed'))
      artifacts = reports.slice(0, paths.length).map((item, index) => {
        assert.equal(item.artifacts.length, 1)
        const artifact = item.artifacts[0]
        assert.equal(artifact.baseRevision, baseReads['writer-' + index])
        return artifact
      })
      assert.equal(new Set(artifacts.map(item => item.taskId)).size, paths.length)
      if (reviewer) assert.equal(reports.at(-1).artifacts, undefined)
      beforeApply = await disk()
      assert.deepEqual(beforeApply, starting)
      if (kind === 'external-update') await writeFile(join(dir, paths[0]), 'external')
      return call('apply_artifact', { id: artifacts[0].id }, 'apply-0')
    }
    const index = receipts.length
    assert.equal(last.callId, 'apply-' + index)
    const result = JSON.parse(last.content)
    const expectConflict = (kind === 'same-file' && index === 1) || kind === 'external-update'
    if (expectConflict) {
      assert.equal(result.executed, false)
      assert.match(result.error, /revision conflict/i)
    } else {
      assert.equal(result.path, paths[index])
      assert.equal(result.revision, hash('writer-' + index))
    }
    receipts.push({ result, disk: await disk() })
    if (index + 1 < paths.length) return call('apply_artifact', { id: artifacts[index + 1].id }, 'apply-' + (index + 1))
    return finish('verified')
  }
  try {
    await Promise.all(names.map(path => writeFile(join(dir, path), starting[path])))
    const workspace = await createWorkspace(dir, { writable: true })
    const run = await runHarness({
      ...workspace, store, provider: { id: 'script', step }, principal: 'pilot',
      scopeKey: 'isolated-fixture', requestId: kind, prompt: 'root', allowDelegation: true,
      limits: { concurrency: 4, maxWallMs: 10000 },
      roles: { writer: { tools: ['file_read', 'file_edit'] }, reviewer: { tools: ['file_read'] } }
    })
    assert.equal(run.output, 'verified')
    const events = store.events('pilot', run.runId)
    const applyEvents = events.filter(e => e.data.name === 'apply_artifact' && ['tool.completed', 'tool.rejected'].includes(e.type)).map(e => e.type)
    const expected = kind === 'same-file' ? ['tool.completed', 'tool.rejected']
      : kind === 'disjoint' ? ['tool.completed', 'tool.completed'] : ['tool.rejected']
    assert.deepEqual(applyEvents, expected)
    assert.equal(events.filter(e => e.type === 'artifact.proposed').length, paths.length)
    const final = await disk()
    if (kind === 'same-file') {
      assert.deepEqual(receipts[0].disk, { a: 'writer-0' })
      assert.deepEqual(final, receipts[0].disk)
    } else if (kind === 'disjoint') {
      assert.deepEqual(final, { a: 'writer-0', b: 'writer-1' })
    } else {
      assert.deepEqual(final, { a: 'external' })
    }
    return { kind, toolSets, baseReads, beforeApply, reviewerRejection, receipts, applyEvents, final }
  } finally {
    store.close()
    await rm(dir, { recursive: true, force: true })
  }
}
const scenarios = []
for (const [kind, paths] of [['same-file', ['a', 'a']], ['disjoint', ['a', 'b']], ['external-update', ['a']]]) {
  scenarios.push(await scenario(kind, paths))
}
console.log(JSON.stringify({
  node: process.version, distHash, provider: 'deterministic; zero model requests',
  scope: 'runHarness delegate -> child file_read/file_edit -> parent apply_artifact -> trusted local workspace; SQLite in memory. One process; parent applies sequentially. External update completes before apply.',
  scenarios
}, null, 2))
