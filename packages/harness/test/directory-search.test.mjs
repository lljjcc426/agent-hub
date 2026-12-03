import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createFileSystemWorkspace, createMemoryWorkspace, createWorkspace, runHarness, SqliteRunStore } from '../dist/index.js'
import { searchTool } from '../dist/environments/text-operations.js'

const ctx = { principal: 'p', runId: 'r', taskId: 'r', operationId: 'op', signal: new AbortController().signal }
const search = (ws, args) => ws.tools.find(tool => tool.name === 'file_search').execute(args, ctx)
const extended = { extendedTools: true }

test('recursive search through mounted directory pages preserves line pagination and file revisions', async () => {
  const files = Object.fromEntries(Array.from({ length: 110 }, (_, i) => ['src/a' + i, 'other']))
  files['src/nested/file'] = 'needle one\nneedle two'
  files['src/z'] = 'needle first'
  files.other = 'needle excluded'
  const ws = createMemoryWorkspace(files, extended)
  const first = await search(ws, { directory: 'src', query: 'needle', limit: 2 })
  const second = await search(ws, { directory: 'src', query: 'needle', offset: first.nextOffset, limit: 2 })
  assert.deepEqual([...first.matches, ...second.matches].map(hit => [hit.path, hit.line]), [
    ['src/z', 1], ['src/nested/file', 1], ['src/nested/file', 2],
  ])
  assert.equal(first.nextOffset, 2)
  assert.equal(second.nextOffset, null)
  assert.equal(first.matches[1].revision, second.matches[0].revision)
  const subset = await search(ws, { paths: ['src/z', 'other'], directory: 'src', query: 'needle' })
  assert.deepEqual(subset.matches.map(hit => hit.path), ['src/z'])
  // Exact shape returned in the pytest #10081 model trace.
  assert.equal((await search(ws, {paths:['src'],directory:'',query:'needle'})).matches.length,3)
  assert.deepEqual((await search(ws, {paths:['src','src/nested'],directory:'src/nested',query:'needle'})).matches.map(hit=>hit.path),
    ['src/nested/file','src/nested/file'])
  assert.deepEqual((await search(ws, { paths: ['other'], directory: 'src', query: 'needle' })).matches, [])
  assert.deepEqual((await search(ws, { paths: [], directory: 'src', query: 'needle' })).matches.length, 3)
  assert.ok((await search(ws, { query: 'needle' })).matches.some(hit => hit.path === 'other'))
})

test('local directory search skips inaccessible file types, hidden paths and symlink traversal', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'roppo-dir-search-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'grant'))
  await mkdir(join(dir, 'separate'))
  await writeFile(join(dir, 'separate', 'outside'), 'target external')
  await symlink('../separate', join(dir, 'grant', 'linked-dir'))
  await symlink('../separate/outside', join(dir, 'grant', 'linked-file'))
  await writeFile(join(dir, 'grant', '.private'), 'target private')
  await writeFile(join(dir, 'grant', 'binary'), Buffer.from([0, 1]))
  await writeFile(join(dir, 'grant', 'real'), 'target regular')
  const ws = await createWorkspace(join(dir, 'grant'), extended)
  const result = await search(ws, { query: 'target' })
  assert.deepEqual(result.matches.map(row => row.snippet), ['target regular'])
  assert.equal(result.unreadableFiles, 1)
  await assert.rejects(search(ws, { directory: 'linked-dir', query: 'target' }))
  await assert.rejects(search(ws, { directory: '../separate', query: 'target' }))
  await assert.rejects(search(ws, { paths: ['binary'], query: 'target' }))
})

test('snapshot search groups hits per file, preserves line offsets and refuses a broader scope', async () => {
  const visits = []
  const data = { a: { text: 'x1\nx2\ny\nx3', revision: 'revA' }, b: { text: 'x4', revision: 'revB' } }
  const tool = searchTool(async path => { visits.push(path); return data[path] }, { snapshotPaths: () => ['a', 'b'] })
  const page = args => tool.execute({ query: 'x', ...args }, ctx)
  const first = await page({ limit: 2 }), tail = await page({ offset: first.nextOffset })
  assert.deepEqual(first, { matches: [{ path: 'a', revision: 'revA', hits: [{ line: 1, snippet: 'x1' }, { line: 2, snippet: 'x2' }] }], nextOffset: 2 })
  assert.deepEqual(tail.matches, [
    { path: 'a', revision: 'revA', hits: [{ line: 4, snippet: 'x3' }] },
    { path: 'b', revision: 'revB', hits: [{ line: 1, snippet: 'x4' }] },
  ])
  const count = visits.length
  await assert.rejects(page({ paths: ['a', 'ungranted'] }), /outside/)
  assert.deepEqual((await page({ directory: 'ungranted' })).matches, [])
  assert.equal(visits.length, count)
  assert.deepEqual((await page({ directory: '.' })).matches.map(file => file.path), ['a', 'b'])
  const empty = await searchTool(async () => assert.fail(), { snapshotPaths: () => [] }).execute({ query: 'x' }, ctx)
  assert.deepEqual(empty.matches, [])
  assert.equal(empty.nextOffset, null)
  assert.match(empty.searchedRevision, /^[a-f0-9]{64}$/)
})

test('a host without listing exposes only explicit-path search', async () => {
  const ws = createFileSystemWorkspace({ scopeKey: 'mount', snapshot: async () => ({}) }, extended)
  await assert.rejects(search(ws, { query: 'x' }), /Choose the files/)
  await assert.rejects(search(ws, { directory: '.', query: 'x' }), /Unknown tool argument/)
})

test('root and assistant count empty content searches separately on identical inputs', async t => {
  const ws = createMemoryWorkspace({a:'ordinary text'}, extended)
  const store = new SqliteRunStore(':memory:')
  t.after(() => store.close())
  const call = (id, name, args) => ({text:'',calls:[{id,name,arguments:JSON.stringify(args)}]})
  const step = ({messages}) => {
    const last = messages.at(-1)
    if (last.role === 'user') return call('first','file_search',{query:'absent',paths:['a']})
    if (last.callId === 'first') {
      assert.equal(JSON.parse(last.content).runtimeHint, undefined)
      if (messages.find(m => m.role === 'user').content === 'root')
        return call('delegate','delegate',{tasks:[{prompt:'child',files:['a']}]})
    }
    if (last.callId === 'second') {
      assert.match(JSON.parse(last.content).runtimeHint, /zero hits 2 times/)
      return {text:'done',calls:[]}
    }
    return call('second','file_search',{query:'absent',paths:['a']})
  }
  const result = await runHarness({...ws,store,provider:{id:'empty-team',step},allowDelegation:true,
    principal:'test',requestId:'empty-team',prompt:'root'})
  assert.equal(result.output,'done')
  const hints = store.events('test',result.runId).filter(e => e.type === 'task.progress_hint')
  assert.equal(new Set(hints.map(e => e.taskId)).size,2)
})

test('root and child receive every hit through the model boundary despite escaped snippets and long diagnostics', async t => {
  const lines = Array.from({ length: 100 }, (_, i) => 'match' + i + ' 🍊"\u0003'.repeat(65))
  const text = lines.join('\n')
  const file = { text, revision: createHash('sha256').update(text).digest('hex') }
  const unreadable = [1, 2, 3].map(i => '界'.repeat(4050) + i)
  const ws = createFileSystemWorkspace({
    scopeKey: 'large-page',
    async list() {
      return { entries: [...unreadable, 'a'].map(name => ({ name, type: 'file' })), nextOffset: null }
    },
    async snapshot(paths) {
      if (paths.some(path => path !== 'a')) throw new Error('Unavailable')
      return { a: file }
    },
  }, extended)
  const store = new SqliteRunStore(':memory:')
  t.after(() => store.close())
  const pages = { root: [], child: [] }
  const call = (id, name, args) => ({ text: '', calls: [{ id, name, arguments: JSON.stringify(args) }] })
  const step = async ({ messages }) => {
    const role = messages.find(item => item.role === 'user').content
    const last = messages.at(-1)
    const searchAt = offset => call('search-' + offset, 'file_search', { query: 'match', limit: 100, offset })
    if (last.role === 'user') return searchAt(0)
    if (last.callId === 'delegate') {
      assert.equal(JSON.parse(last.content)[0].output, 'complete')
      return { text: 'complete', calls: [] }
    }
    assert.ok(Buffer.byteLength(last.content) <= 32 * 1024)
    const page = JSON.parse(last.content)
    assert.ok(Array.isArray(page.matches), 'dispatcher returned a preview instead of the actual page')
    if (role === 'root') {
      assert.equal(page.unreadableFiles, 3)
      assert.ok((page.unreadableExamples?.length ?? 0) < 3)
    }
    const rows = role === 'root' ? page.matches : page.matches.flatMap(group => group.hits)
    assert.ok(rows.length)
    pages[role].push(rows)
    const seen = pages[role].flat()
    if (page.nextOffset !== null) {
      assert.equal(page.nextOffset, seen.length)
      return searchAt(page.nextOffset)
    }
    assert.deepEqual(seen.map(row => row.line), lines.map((_, i) => i + 1))
    assert.deepEqual(seen.map(row => row.snippet), lines.map(line => Array.from(line).slice(0, 200).join('')))
    if (role === 'root') return call('delegate', 'delegate', { tasks: [{ prompt: 'child', files: ['a'] }] })
    return { text: 'complete', calls: [] }
  }
  const result = await runHarness({ ...ws, store, provider: { id: 'script', step }, allowDelegation: true,
    principal: 'test', requestId: 'pages', prompt: 'root', limits: { maxSteps: 25, maxInputBytes: 1_000_000 } })
  assert.equal(result.output, 'complete')
  assert.ok(pages.root.length > 1 && pages.child.length > 1)
})
