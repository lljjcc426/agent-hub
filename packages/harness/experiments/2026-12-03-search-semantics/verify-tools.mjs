import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const [base, repeat, evidence, realRoot, output] = process.argv.slice(2)
const builds = await Promise.all([base, repeat, evidence].map(dir => import(pathToFileURL(join(dir, 'dist/index.js')))))
const temporary = await mkdtemp(join(tmpdir(), 'search-semantic-control-'))
const ctx = { signal: new AbortController().signal, principal: 'control', taskId: 't', runId: 'r', grantDigest: 'g' }
const notes = []
const hash = data => createHash('sha256').update(data).digest('hex')
const scope = 'successfully read files in this search'
const fact = (count, paths = []) => ({ exactCount: count, paths, scope })
async function tools(root, snapshot) {
  const results = []
  for (const build of builds) {
    let available
    if (snapshot) {
      const inputs = Object.fromEntries(await Promise.all(snapshot.map(async name => {
        const text = await readFile(join(root, name), 'utf8')
        return [name, { text, revision: hash(text) }]
      })))
      available = build.createProposalWorkspace(inputs, [], { search: true, patch: false }).tools
    } else available = (await build.createWorkspace(root, { extendedTools: true })).tools
    results.push(available.find(x => x.name === 'file_search'))
  }
  return results
}
async function check(id, bindings, args, expectedEvidence, inspect) {
  const values = await Promise.all(bindings.map(async tool => {
    try { return { value: await tool.execute(args, ctx) } }
    catch (e) { return { error: String(e.message).replaceAll(temporary, '<fixture>') } }
  }))
  const [a, b, c] = values
  if (b.value) delete b.value.searchedRevision // an internal field removed before model delivery
  assert.deepEqual(b, a, id + ': repeat original result')
  assert.deepEqual(c.value?.filenameEvidence, expectedEvidence, id + ': evidence facts')
  if (c.value) delete c.value.filenameEvidence
  assert.deepEqual(c, a, id + ': original fields, snippets, revisions, cursor and errors')
  inspect(a)
  notes.push({ id, baselineReceiptSha256: hash(JSON.stringify(a)), evidence: expectedEvidence ?? null })
}
try {
  for (const dir of ['a', 'b', 'c', 'd']) {
    await mkdir(join(temporary, dir))
    await writeFile(join(temporary, dir, 'config.ini'), 'mode=prod\n')
  }
  await writeFile(join(temporary, 'a/ref.txt'), 'lookup only.log\nlookup only.log\nlookup config.ini\n')
  await writeFile(join(temporary, 'a/opaque.bin'), Buffer.from([0, 1, 255]))
  const t = await tools(temporary)
  const zero = x => { assert.deepEqual(x.value.matches, []); assert.equal(x.value.nextOffset, null) }
  const hits = n => x => assert.equal(x.value.matches.length, n)
  await check('positive-literal-even-with-same-name', t, { query: 'config.ini' }, undefined, hits(1))
  await check('positive-content-only', t, { query: 'only.log' }, undefined, hits(2))
  await check('path-only', t, { query: 'config.ini', directory: 'b' }, fact(1, ['b/config.ini']), zero)
  await check('literal-absent', t, { query: 'missing.cfg', directory: 'b' }, fact(0), zero)
  await check('case-sensitive', t, { query: 'CONFIG.ini', directory: 'c' }, fact(0), zero)
  await check('literal-without-suffix', t, { query: 'NoSuchSymbol', directory: 'b' }, undefined, zero)
  await check('regex', t, { query: 'config.ini', regex: true, directory: 'b' }, undefined, zero)
  await check('out-of-range-page', t, { query: 'only.log', offset: 5 }, undefined, zero)
  await check('positive-first-page', t, { query: 'only.log', limit: 1 }, undefined,
    x => { hits(1)(x); assert.equal(x.value.nextOffset, 1) })
  await check('disjoint-path-scope', t, { query: 'config.ini', directory: 'b', paths: ['c'] }, fact(0), zero)
  await check('skipped-binary', t, { query: 'absent.ini', directory: 'a' }, fact(0),
    x => { zero(x); assert.equal(x.value.unreadableFiles, 1); assert.deepEqual(x.value.unreadableExamples, ['a/opaque.bin']) })
  await check('explicit-unreadable', t, { query: 'opaque.bin', paths: ['a/opaque.bin'] }, undefined, x => assert.ok(x.error))
  await check('capped-paths', t, { query: 'config.ini', paths: ['a/config.ini', 'b', 'c', 'd'] },
    fact(4, ['a/config.ini', 'b/config.ini', 'c/config.ini']), zero)
  await check('snapshot-excludes-other-files', await tools(temporary, ['a/config.ini', 'd/config.ini']),
    { query: 'config.ini' }, fact(2, ['a/config.ini', 'd/config.ini']), zero)
  await check('snapshot-denies-outside-path', await tools(temporary, ['a/config.ini']),
    { query: 'config.ini', paths: ['b/config.ini'] }, undefined, x => assert.ok(x.error))
  const real = await tools(realRoot)
  await check('pytest-real-correct-file', real, { query: 'argparsing.py', directory: 'src/_pytest/config' },
    fact(1, ['src/_pytest/config/argparsing.py']), zero)
  await check('pytest-real-body-reference', real, { query: 'pytestdebug.log', paths: ['src/_pytest/helpconfig.py'] },
    undefined, x => assert.deepEqual(x.value.matches.map(h => h.line), [83, 88]))
  await writeFile(output, JSON.stringify(notes, null, 2) + '\n')
  console.log(notes.length + ' receipt controls passed')
} finally { await rm(temporary, { recursive: true, force: true }) }
