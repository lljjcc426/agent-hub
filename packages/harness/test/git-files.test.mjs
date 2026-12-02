import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, rm, symlink, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createGitWorkspace } from '../dist/environments/git-files.js'

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'harness-git-view-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const repo = join(base, 'repo')
  await mkdir(repo)
  const git = (...args) =>
    execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  git('init', '-b', 'main')
  await mkdir(join(repo, 'nested'))
  await writeFile(join(repo, 'nested', 'note.txt'), 'committed note')
  await writeFile(join(repo, 'a.txt'), 'first')
  await writeFile(join(repo, 'weird[1].txt'), 'literal')
  git('add', '.')
  git('commit', '-m', 'first')
  return { base, repo, git }
}

const ctx = () => ({
  runId: 'run',
  taskId: 'root',
  operationId: 'op',
  principal: 'test',
  signal: new AbortController().signal,
})
const invoke = (tools, name, args, context = ctx()) =>
  tools.find((t) => t.name === name).execute(args, context)

test('pins a ref to its object tree, pages directories and binds named child files even after checkout advances', async (t) => {
  const { repo, git } = await fixture(t)
  const ws = await createGitWorkspace(repo)
  assert.deepEqual(
    ws.tools.map((t) => t.name),
    ['file_list', 'file_read', 'file_search'],
  )
  assert.deepEqual(await invoke(ws.tools, 'file_list', { limit: 2 }), {
    entries: [
      { name: 'a.txt', kind: 'file' },
      { name: 'nested', kind: 'directory' },
    ],
    nextOffset: 2,
  })
  assert.deepEqual(await invoke(ws.tools, 'file_list', { offset: 2, limit: 2 }), {
    entries: [{ name: 'weird[1].txt', kind: 'file' }],
    nextOffset: null,
  })
  assert.deepEqual((await invoke(ws.tools, 'file_list', { directory: 'nested' })).entries, [
    { name: 'note.txt', kind: 'file' },
  ])
  const child = await ws.childTools(['nested/note.txt'], ctx())
  await writeFile(join(repo, 'nested', 'note.txt'), 'different')
  git('add', '.')
  git('commit', '-m', 'second')
  assert.equal((await invoke(ws.tools, 'file_read', { path: 'nested/note.txt' })).text, 'committed note')
  assert.equal((await invoke(child, 'file_read', { path: 'nested/note.txt' })).text, 'committed note')
  await assert.rejects(invoke(child, 'file_read', { path: 'a.txt' }))
  assert.equal((await invoke(ws.tools, 'file_read', { path: 'weird[1].txt' })).text, 'literal')
  assert.equal((await ws.captureFiles(['absent'], ctx())).absent, null)
  assert.notEqual((await createGitWorkspace(repo)).scopeKey, ws.scopeKey)
  assert.equal((await createGitWorkspace(repo, git('rev-parse', 'HEAD~1^{tree}'))).scopeKey, ws.scopeKey)
  await assert.rejects(createGitWorkspace(join(repo, 'nested')), /repository root/)
})

test('omits symlinks/gitlinks, refuses indirect access and bounds UTF-8 snapshots', async (t) => {
  const { repo, git } = await fixture(t)
  await symlink('nested', join(repo, 'alias'))
  await writeFile(join(repo, 'bad.txt'), Buffer.from([0xff]))
  await writeFile(join(repo, 'nul.txt'), Buffer.from([0]))
  await writeFile(join(repo, 'large.txt'), Buffer.alloc(256 * 1024 + 1, 65))
  for (let i = 0; i < 5; i++) await writeFile(join(repo, 'part' + i), Buffer.alloc(256 * 1024, 66))
  git('add', '.')
  git('update-index', '--add', '--cacheinfo', '160000,' + git('rev-parse', 'HEAD') + ',module')
  git('commit', '-m', 'modes')
  const ws = await createGitWorkspace(repo)
  const page = await invoke(ws.tools, 'file_list', {})
  assert.ok(!page.entries.some((e) => ['alias', 'module'].includes(e.name)))
  for (const name of [
    'alias',
    'alias/note.txt',
    'module',
    'module/file',
    'bad.txt',
    'nul.txt',
    'large.txt',
    'nested',
    '../a.txt',
    '.git/config',
  ])
    await assert.rejects(ws.captureFiles([name], ctx()))
  await assert.rejects(
    ws.captureFiles(
      Array.from({ length: 5 }, (_, i) => 'part' + i),
      ctx(),
    ),
    /limit/,
  )
  await assert.rejects(invoke(ws.tools, 'file_list', { directory: 'module' }))
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    invoke(ws.tools, 'file_read', { path: 'a.txt' }, { ...ctx(), signal: controller.signal }),
  )
})

test('never fetches a missing promisor blob and supports a bare committed tree', async (t) => {
  const { base, repo, git } = await fixture(t)
  const bare = join(base, 'mirror.git')
  git('clone', '--bare', '--no-local', repo, bare)
  assert.equal(
    (await invoke((await createGitWorkspace(bare)).tools, 'file_read', { path: 'a.txt' })).text,
    'first',
  )
  const oid = git('rev-parse', 'HEAD:a.txt'),
    loose = join(repo, '.git', 'objects', oid.slice(0, 2), oid.slice(2))
  git('remote', 'add', 'origin', bare)
  git('config', 'remote.origin.promisor', 'true')
  git('config', 'remote.origin.partialclonefilter', 'blob:none')
  await rm(loose)
  const ws = await createGitWorkspace(repo)
  await assert.rejects(invoke(ws.tools, 'file_read', { path: 'a.txt' }), /local Git object/)
  await assert.rejects(readFile(loose), { code: 'ENOENT' })
})
