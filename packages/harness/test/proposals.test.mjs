import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createProposalWorkspace } from '../dist/environments/proposals.js'
import { createWorkspace } from '../dist/environments/workspace.js'
import { ToolNotExecutedError } from '../dist/contracts/errors.js'

const owner = {
  principal: 'principal',
  runId: 'run',
  taskId: 'child',
  operationId: 'op',
  signal: new AbortController().signal,
}
const file = (text) => ({ text, revision: createHash('sha256').update(text).digest('hex') })
const invoke = (workspace, name, args) =>
  workspace.tools.find((tool) => tool.name === name).execute(args, owner)
async function local(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'roppo-harness-fs-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return { dir, ws: await createWorkspace(dir, options) }
}

test('captures named files and absent targets, isolates parallel proposals and validates receipts on restore', async (t) => {
  const { dir, ws } = await local(t, { writable: true })
  await writeFile(join(dir, 'a.txt'), 'base')
  const base = await ws.captureFiles(['a.txt', 'new.txt', '__proto__'], owner)
  assert.deepEqual(base['a.txt'], file('base'))
  assert.equal(base['new.txt'], null)
  assert.equal(base['__proto__'], null)
  const left = createProposalWorkspace(base, ['a.txt', 'new.txt']),
    right = createProposalWorkspace(base, ['a.txt'])
  assert.equal(left.canWrite('a.txt'), true)
  assert.equal(left.canWrite('__proto__'), false)
  assert.equal(right.canWrite('new.txt'), false)
  const a = file('base')
  const edit = (side, path, revision, text) => invoke(side, 'file_edit', { path, revision, text })
  base['a.txt'].text = 'do not retain a mutable input alias'
  await Promise.all([edit(left, 'a.txt', a.revision, 'left'), edit(right, 'a.txt', a.revision, 'right')])
  await edit(left, 'new.txt', 'new', 'created')
  await assert.rejects(edit(left, '__proto__', 'new', 'forbidden'), ToolNotExecutedError)
  await assert.rejects(edit(left, 'a.txt', a.revision, 'stale'), ToolNotExecutedError)
  const changes = left.changes()
  assert.deepEqual(changes, [
    { path: 'a.txt', baseRevision: a.revision, ...file('left') },
    { path: 'new.txt', baseRevision: 'new', ...file('created') },
  ])
  assert.equal(right.readFiles(['a.txt'])['a.txt'].text, 'right')
  assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'base')
  const restored = createProposalWorkspace(await ws.captureFiles(['a.txt', 'new.txt'], owner), [
    'a.txt',
    'new.txt',
  ])
  restored.restore(changes)
  assert.deepEqual(restored.changes(), changes)
  for (const invalid of [
    [changes[0], { ...changes[1], path: 'outside.txt' }],
    [changes[0], { ...changes[1], text: 'different content' }],
    [changes[0], changes[0]],
    [{ ...changes[0], baseRevision: 'wrong' }],
  ]) {
    assert.throws(() => restored.restore(invalid))
    assert.deepEqual(restored.changes(), changes)
  }
  const lookup = restored.readFiles(['a.txt'])
  lookup['a.txt'].text = 'changed alias'
  assert.deepEqual(restored.changes(), changes)
  assert.throws(() => restored.readFiles(['ungranted']))
  assert.throws(() => createProposalWorkspace({}, ['outside']))
  assert.throws(() => createProposalWorkspace({ file: { revision: 'bogus', text: 'x' } }, []))
})

test('proposal writes enforce CAS under concurrency, validate text and discard a branch reverted to base', async () => {
  const p = createProposalWorkspace({ 'a.txt': file('first') }, ['a.txt'])
  const put = (revision, text) => invoke(p, 'file_edit', { path: 'a.txt', revision, text })
  const results = await Promise.allSettled([
    put(file('first').revision, 'second'),
    put(file('first').revision, 'alternative'),
  ])
  assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected'])
  const version = p.readFiles(['a.txt'])['a.txt'].revision
  await assert.rejects(put(version, '\uD800'), ToolNotExecutedError)
  assert.equal((await put(version, 'first')).proposal, 'unchanged')
  assert.deepEqual(p.changes(), [])
  assert.deepEqual(
    createProposalWorkspace({}, []).tools.map((t) => t.name),
    ['file_read'],
  )
})

test('capturing missing files refuses escaping paths, missing parents and symbolic links', async (t) => {
  const { dir, ws } = await local(t)
  await mkdir(join(dir, 'nested'))
  await symlink('nested/missing', join(dir, 'dangling'))
  for (const path of ['../outside', 'missing-parent/a', '.secret', 'dangling'])
    await assert.rejects(ws.captureFiles([path], owner))
  const fresh = await ws.captureFiles(['nested/new'], owner)
  assert.equal(fresh['nested/new'], null)
  await assert.rejects(ws.childTools(['nested/new'], owner), /missing/)
})

test('search and atomic versioned batch patch are explicit and honor the original revision and scope', async (t) => {
  const { dir, ws } = await local(t, { writable: true, extendedTools: true })
  const plain = await createWorkspace(dir, { writable: true })
  const readonly = await createWorkspace(dir, { extendedTools: true })
  assert.deepEqual(
    plain.tools.map((t) => t.name),
    ['file_list', 'file_read', 'file_edit'],
  )
  assert.ok(!readonly.tools.some((t) => t.name === 'file_patch'))
  assert.notEqual(ws.scopeKey, plain.scopeKey)
  const original = 'first 🍊 orange\nsecond orange\nlast'
  await writeFile(join(dir, 'a.txt'), original)
  await writeFile(join(dir, 'b.txt'), 'another orange')
  const first = await invoke(ws, 'file_search', { paths: ['a.txt', 'b.txt'], query: 'orange', limit: 2 })
  assert.deepEqual(
    first.matches.map((m) => [m.path, m.line]),
    [
      ['a.txt', 1],
      ['a.txt', 2],
    ],
  )
  assert.equal(first.nextOffset, 2)
  const next = await invoke(ws, 'file_search', { paths: ['a.txt', 'b.txt'], query: 'orange', offset: 2 })
  assert.deepEqual(
    next.matches.map((m) => [m.path, m.line]),
    [['b.txt', 1]],
  )
  assert.equal(next.nextOffset, null)
  const revision = first.matches[0].revision
  const patch = (edits) => invoke(ws, 'file_patch', { path: 'a.txt', revision, edits })
  await assert.rejects(patch([{ oldText: 'orange', newText: '' }]), ToolNotExecutedError)
  await assert.rejects(
    patch([
      { oldText: 'first', newText: 'z' },
      { oldText: 'first 🍊', newText: 'x' },
    ]),
    ToolNotExecutedError,
  )
  assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), original)
  const changed = await patch([
    { oldText: 'last', newText: 'first' },
    { oldText: 'first 🍊', newText: 'new' },
  ])
  assert.equal(changed.revision, file('new orange\nsecond orange\nfirst').revision)
  await assert.rejects(patch([{ oldText: 'first', newText: 'stale' }]), ToolNotExecutedError)
  await assert.rejects(invoke(ws, 'file_search', { paths: ['../outside'], query: 'orange' }))
})

test('oversized batches retain ordered IDs, complete previews and short recovery hints', async () => {
  const { createArtifactReader } = await import('../dist/index.js')
  const reader = createArtifactReader(/^[a-f0-9]{64}$/, '')
  const ids = Array.from({length:8}, (_, i) => String(i).repeat(64))
  const inspect = id => ({id, path:id === ids.at(-1) ? 'short' : '長'.repeat(3500), change:{before:'a',after:'b'}})
  const batch = reader.read(reader.parse({ids}), inspect)
  assert.deepEqual(batch.items.map(item => item.id), ids)
  assert.ok(Buffer.byteLength(JSON.stringify(batch)) <= 32 * 1024)
  assert.deepEqual(batch.items[0], inspect(ids[0]))
  assert.deepEqual(batch.items.at(-1), inspect(ids.at(-1)))
  assert.equal(Object.keys(batch.hints).length, 1)
  const deferred = batch.items.find(item => item.error === 'read_separately')
  assert.ok(deferred)
  assert.deepEqual(reader.read(reader.parse({id:deferred.id,view:'change'}), inspect), inspect(deferred.id))
  assert.throws(() => reader.read(reader.parse({ids}), () => { throw Error('storage failure') }), /storage failure/)
})

test('batch file pages keep complete Unicode text within the byte budget', async () => {
  const { createArtifactReader } = await import('../dist/index.js')
  const reader = createArtifactReader(/^[a-f0-9]{64}$/, '')
  const ids = Array.from({ length: 8 }, (_, i) => String(i).repeat(64))
  const text = '🌱'.repeat(2048)
  const read = id => ({ id, path: id[0] + '.txt', text, offset: 0, nextOffset: 2048 })
  const page = { view: 'file', limit: 2048 }
  const result = reader.read(reader.parse({ ids, ...page }), read)
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 32 * 1024)
  assert.deepEqual(result.items.map(row => row.id), ids)
  assert.ok(result.items.some(row => row.error) && result.items.some(row => !row.error))
  for (const row of result.items) {
    if (row.error) {
      assert.equal(row.error, 'read_separately')
      assert.deepEqual(reader.read(reader.parse({ id: row.id, ...page }), read), read(row.id))
    } else assert.deepEqual(row, read(row.id))
  }
})
