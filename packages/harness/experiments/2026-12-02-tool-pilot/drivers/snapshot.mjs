// Run with Node >=22.19: node snapshot.mjs > snapshot-pinned-results.json
// The target is a child snapshot/tool batch, excluding provider, model and storage.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { arch, cpus, platform, tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'

const adapterPath = 'environments/workspace.js'
assert.ok(process.env.HARNESS_DIST, 'Set HARNESS_DIST to the compiled harness dist directory')
const adapter = pathToFileURL(join(process.env.HARNESS_DIST, adapterPath))
const { createWorkspace } = await import(adapter.href)
const hash = value => createHash('sha256').update(value).digest('hex')
const moduleHashes = {}
for (const file of ['workspace.js', 'file-tools.js', 'text-operations.js', '../contracts/errors.js']) {
  moduleHashes[file] = hash(await readFile(new URL(file, adapter)))
}
const pairCount = 40
const fileBytes = 24576
const filesPerAgent = 4
const readLimit = 192
const root = await mkdtemp(join(tmpdir(), 'roppo-snapshot-pilot-'))
const signal = new AbortController().signal
const context = index => ({ principal: 'local-test', runId: 'pilot', taskId: 'child-' + index, operationId: 'read-' + index, signal })
let state = 3419271
function random() { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 2 ** 32 }
function shuffle(values) {
  const result = [...values]
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[result[i], result[j]] = [result[j], result[i]]
  }
  return result
}
function quantile(values, q) {
  const a = [...values].sort((v, w) => v - w)
  const index = (a.length - 1) * q, lo = Math.floor(index), hi = Math.ceil(index)
  return a[lo] + (a[hi] - a[lo]) * (index - lo)
}
function manifestsFor(count, pattern) {
  return Array.from({ length: count }, (_, child) => Array.from({ length: filesPerAgent }, (_, file) => {
    let group = child
    if (pattern === 'identical') group = 0
    if (pattern === 'pairs') group = Math.floor(child / 2)
    if (pattern === 'half-files-shared' && file < 2) group = 0
    return 'f-' + group + '-' + file + '.txt'
  }))
}
const fixtures = new Map()
for (const files of manifestsFor(8, 'disjoint')) {
  for (const path of files) {
    const data = (path + '\n').repeat(fileBytes).slice(0, fileBytes)
    fixtures.set(path, { data, revision: hash(data) })
  }
}

// Only for one simultaneously admitted read-only cohort on an immutable launch epoch.
// No reuse across batches, grant sets, workspaces, principals, or subsequent runs.
// All callers share the batch signal for capture; use independent signals at tool execution.
async function capture(workspace, manifests, mode) {
  const pending = new Map()
  let calls = 0
  const bindings = await Promise.all(manifests.map((files, i) => {
    if (mode === 'independent') {
      calls++
      return workspace.childTools(files, context(i))
    }
    const key = JSON.stringify([workspace.scopeKey, context(i).principal, [...files].sort()])
    if (!pending.has(key)) {
      calls++
      pending.set(key, workspace.childTools(files, context(i)))
    }
    return pending.get(key)
  }))
  return { bindings, calls }
}

async function measure(workspace, manifests, mode) {
  const begin = performance.now()
  const { bindings, calls } = await capture(workspace, manifests, mode)
  const first = performance.now()
  const pages = await Promise.all(bindings.map((tools, i) => Promise.all(manifests[i].map(path =>
    tools[0].execute({ path, limit: readLimit }, context(i))
  ))))
  const end = performance.now()
  for (const [i, files] of manifests.entries()) for (const [j, path] of files.entries()) {
    assert.equal(pages[i][j].path, path)
    assert.equal(pages[i][j].text, fixtures.get(path).data.slice(0, readLimit))
    assert.equal(pages[i][j].revision, fixtures.get(path).revision)
    assert.equal(pages[i][j].nextOffset, readLimit)
  }
  return { captureMs: first - begin, batchMs: end - begin, calls,
    logicalFileBytesCaptured: calls * filesPerAgent * fileBytes,
    returnedPagePayloadBytes: pages.flat().reduce((sum, page) => sum + Buffer.byteLength(JSON.stringify(page)), 0) }
}

try {
  await Promise.all([...fixtures].map(([path, f]) => writeFile(join(root, path), f.data)))
  const workspace = await createWorkspace(root)
  const two = manifestsFor(2, 'disjoint')
  const path = two[0][0], granted = two[0], other = two[1][0]
  for (const mode of ['independent', 'exact-manifest']) {
    const { bindings } = await capture(workspace, [granted, [...granted].reverse(), two[1]], mode)
    assert.deepEqual(bindings[0].map(tool => tool.name), ['file_read'])
    await assert.rejects(bindings[0][0].execute({ path: other }, context(0)))
    await assert.rejects(bindings[2][0].execute({ path }, context(2)))
    await assert.rejects(bindings[1][0].execute({ path }, { ...context(1), signal: AbortSignal.abort() }))
    await writeFile(join(root, path), 'changed epoch')
    const retained = await bindings[0][0].execute({ path, limit: readLimit }, context(0))
    assert.equal(retained.revision, fixtures.get(path).revision)
    const fresh = await capture(workspace, [granted], mode)
    assert.equal((await fresh.bindings[0][0].execute({ path }, context(0))).text, 'changed epoch')
    await writeFile(join(root, path), fixtures.get(path).data)
  }
  const scenarios = []
  for (const n of [1, 4, 8]) for (const pattern of n === 1 ? ['identical'] : ['identical', 'pairs', 'half-files-shared', 'disjoint']) {
    scenarios.push({ n, pattern, files: manifestsFor(n, pattern), samples: [],
      order: shuffle(Array.from({ length: pairCount }, (_, i) => i % 2 === 0)) })
  }
  for (const s of scenarios) for (const mode of ['independent', 'exact-manifest']) await measure(workspace, s.files, mode)
  for (let i = 0; i < pairCount; i++) {
    for (const scenario of shuffle(scenarios)) {
      const order = scenario.order[i] ? ['independent', 'exact-manifest'] : ['exact-manifest', 'independent']
      const sample = { order }
      for (const mode of order) sample[mode] = await measure(workspace, scenario.files, mode)
      assert.equal(sample['exact-manifest'].returnedPagePayloadBytes, sample.independent.returnedPagePayloadBytes)
      scenario.samples.push(sample)
    }
  }
  const results = scenarios.map(({ n, pattern, samples }) => {
    const stat = (mode, key, q) => quantile(samples.map(s => s[mode][key]), q)
    const summaries = {}
    for (const mode of ['independent', 'exact-manifest']) {
      summaries[mode] = { calls: samples[0][mode].calls, logicalFileBytesCaptured: samples[0][mode].logicalFileBytesCaptured,
        returnedPagePayloadBytes: samples[0][mode].returnedPagePayloadBytes,
        medianCaptureMs: stat(mode, 'captureMs', 0.5), medianBatchMs: stat(mode, 'batchMs', 0.5), p95BatchMs: stat(mode, 'batchMs', 0.95) }
    }
    const ratios = samples.map(s => s.independent.batchMs / s['exact-manifest'].batchMs)
    const bootstrap = Array.from({ length: 2500 }, () => quantile(ratios.map(() => ratios[Math.floor(random() * ratios.length)]), 0.5))
    return { n, pattern, summaries, pairedMedianSpeedup: quantile(ratios, 0.5),
      bootstrapPairedMedianSpeedup95: [quantile(bootstrap, 0.025), quantile(bootstrap, 0.975)], samples }
  })
  console.log(JSON.stringify({ node: process.version, platform: platform(), arch: arch(), cpu: cpus()[0].model,
    startedFor: '2026-12-02', adapterPath, moduleHashes, seed: 3419271, pairCount, fileBytes, filesPerAgent, readLimit,
    pageCache: 'warm, unfenced machine; parallel Promise.all snapshots and reads; AB/BA balanced shuffled pairs; no model',
    assertions: ['all page contents and full-file revisions equal', 'identical returned JSON payload sizes',
      'cross-grant read denied', 'read-only tool set', 'cancelled caller refused', 'in-flight snapshot stable and next batch sees replacement'],
    results }, null, 2))
} finally {
  await rm(root, { recursive: true, force: true })
}
