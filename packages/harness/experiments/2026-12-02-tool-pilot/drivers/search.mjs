// PI_PACKAGE may point to another installation of @earendil-works/pi-coding-agent.
// Run with Node 24: node search.mjs > search-results.json
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { arch, cpus, homedir, platform, tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'

process.env.PI_OFFLINE = '1'
const pkg = process.env.PI_PACKAGE || join(homedir(), '.pi/agent/install/releases/1.7.0/node_modules/@earendil-works/pi-coding-agent')
const grepPath = join(pkg, 'dist/core/tools/grep.js')
const managerPath = join(pkg, 'dist/utils/tools-manager.js')
const { createGrepToolDefinition } = await import(pathToFileURL(grepPath))
const { getToolPath } = await import(pathToFileURL(managerPath))
const rg = getToolPath('rg')
assert.ok(rg, 'Install rg before running the offline benchmark')
const packageVersion = JSON.parse(await readFile(join(pkg, 'package.json'), 'utf8')).version
const hash = data => createHash('sha256').update(data).digest('hex')
const pairCount = 32, seed = 1251793, fileCount = 96, linesPerFile = 128
const tokens = ['cfg.key', '[batch]', 'ok+yes', 'env|mode', 'space here', '(child)', '路径*', 'empty?needle']
const scopes = [1, 4, 8]
const root = await mkdtemp(join(tmpdir(), 'pi-search-pilot-'))
const expected = tokens.map(() => [])
const signal = new AbortController().signal
let fixtureBytes = 0
let state = seed
function random() {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0
  return state / 2 ** 32
}
function shuffle(array) {
  const a = array.slice()
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}
function quantile(values, q) {
  const a = values.slice().sort((v, w) => v - w)
  const index = (a.length - 1) * q, lo = Math.floor(index)
  return a[lo] + (a[Math.ceil(index)] - a[lo]) * (index - lo)
}
function bootstrapMedian(ratios) {
  const medians = Array.from({ length: 4000 }, () => quantile(ratios.map(() => ratios[Math.floor(random() * ratios.length)]), .5))
  return [.025, .975].map(q => quantile(medians, q))
}
function decode(result) {
  assert.equal(result.details, undefined, 'Pi grep reported truncated or limited output')
  const [block] = result.content
  assert.equal(block.type, 'text')
  if (block.text === 'No matches found') return []
  return block.text.split('\n').map(row => {
    const m = /^(.+?):(\d+): (.*)$/.exec(row)
    assert.ok(m, 'Invalid fixture result line')
    return { row, text: m[3] }
  })
}
const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
async function trial(tool, n, mode) {
  const start = performance.now()
  const terms = tokens.slice(0, n)
  let calls = 0
  function search(pattern, literal) {
    calls++
    return tool.execute('search-' + calls, { path: '.', pattern, limit: 100, literal }, signal).then(decode)
  }
  let byChild
  if (mode === 'parallel' || n === 1) {
    byChild = await Promise.all(terms.map(async term => (await search(term, true)).map(hit => hit.row)))
  } else {
    const combined = await search(terms.map(escapeRegex).join('|'), false)
    byChild = terms.map(term => combined.filter(hit => hit.text.includes(term)).map(hit => hit.row))
  }
  const wallMs = performance.now() - start
  for (let i = 0; i < n; i++) assert.deepEqual(byChild[i].sort(), expected[i])
  return { wallMs, calls }
}
try {
  const markers = new Map()
  for (let t = 0; t < 7; t++) {
    for (let rep = 0; rep < 4; rep++) markers.set([t * 7 + rep, 20 + rep].join('/'), [t])
  }
  markers.set('72/14', [0, 1, 3, 6])
  markers.set('90/26', [2, 3, 4, 5, 6])
  for (let group = 0; group < 8; group++) await mkdir(join(root, 'pkg-' + group))
  for (let f = 0; f < fileCount; f++) {
    // One filename includes a query to catch accidental routing on path instead of content.
    const file = 'pkg-' + f % 8 + '/' + (f === 90 ? 'cfg.key-' : '') + 'module-' + f + '.txt'
    const lines = []
    for (let l = 1; l <= linesPerFile; l++) {
      const ids = markers.get([f, l].join('/')) || []
      const text = 'row ' + f + '/' + l + ' ' + 'routine neutral source text '.repeat(3) + ids.map(i => tokens[i]).join(' :: ')
      lines.push(text)
      for (const id of ids) expected[id].push(file + ':' + l + ': ' + text)
    }
    const contents = lines.join('\n') + '\n'
    fixtureBytes += Buffer.byteLength(contents)
    await writeFile(join(root, file), contents)
  }
  expected.forEach(set => set.sort())
  const tool = createGrepToolDefinition(root)
  const trials = scopes.map(n => ({ n, samples: [], order: shuffle(Array.from({ length: pairCount }, (_, i) => i % 2 === 0)) }))
  for (const t of trials) for (const mode of ['parallel', 'batch']) await trial(tool, t.n, mode)
  for (let i = 0; i < pairCount; i++) {
    for (const t of shuffle(trials)) {
      const order = t.order[i] ? ['parallel', 'batch'] : ['batch', 'parallel']
      const pair = { order }
      for (const mode of order) pair[mode] = await trial(tool, t.n, mode)
      t.samples.push(pair)
    }
  }
  const results = trials.map(({ n, samples }) => {
    const ratios = samples.map(p => p.parallel.wallMs / p.batch.wallMs)
    const route = mode => {
      const times = samples.map(p => p[mode].wallMs)
      return { callsEach: samples[0][mode].calls, medianMs: quantile(times, .5), p95Ms: quantile(times, .95) }
    }
    return { n, parallel: route('parallel'), batch: route('batch'), medianPairedSpeedup: quantile(ratios, .5),
      bootstrap95: bootstrapMedian(ratios), uniqueMatchRows: new Set(expected.slice(0, n).flat()).size,
      matchingRowsPerChild: expected.slice(0, n).map(set => set.length), samples }
  })
  const out = { dateUTC: new Date().toISOString(), cpu: cpus()[0].model, platform: platform() + '-' + arch(), node: process.version,
    pkg: '@earendil-works/pi-coding-agent', version: packageVersion, grepSha256: hash(await readFile(grepPath)),
    managerSha256: hash(await readFile(managerPath)), rgResolvesFrom: rg === 'rg' ? 'PATH' : 'Pi bin dir',
    rgVersion: execFileSync(rg, ['--version'], { encoding: 'utf8' }).split('\n')[0],
    method: 'Warm local page cache. Waves of already available, authorized, case-sensitive literal queries against a fixed fixture. Includes Pi invocation, result parsing and routing. Single agent passes through. Timings exclude verification. No model or scheduler. Both arms use official Pi grep. Paired balanced AB/BA within each size, sample order shuffled across sizes.',
    seed, pairCount, fixtureBytes, fileCount, linesPerFile, terms: tokens,
    oracle: 'Exact sorted filename, line and text per child from fixture annotations. Includes multiple terms on one line, filename-only false positive, Unicode, regex special chars and one no-match query. All official output limits checked.',
    results }
  console.log(JSON.stringify(out, null, 2))
} finally {
  await rm(root, { recursive: true, force: true })
}
