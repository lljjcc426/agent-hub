import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  createFileSystemWorkspace,
  createWorkspace,
  createMemoryWorkspace,
  ToolNotExecutedError,
} from '../dist/index.js'

const context = {
  principal: 'sample',
  runId: 'r',
  taskId: 't',
  operationId: 'op',
  signal: AbortSignal.timeout(10000),
}
for (const kind of ['local', 'memory']) {
  test(kind + ' mount exposes stable directory pages, private snapshots and optimistic writes', async (t) => {
    const options = { writable: true, extendedTools: true }
    const dir = await mkdtemp(join(tmpdir(), 'harness-fs-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    await mkdir(join(dir, 'docs'))
    await writeFile(join(dir, 'docs', 'a'), 'before')
    const workspace =
      kind === 'local'
        ? await createWorkspace(dir, options)
        : createMemoryWorkspace({ 'docs/a': 'before' }, options)
    const tools = Object.fromEntries(workspace.tools.map((t) => [t.name, t]))
    for (const directory of ['.', './', '']) {
      assert.deepEqual((await tools.file_list.execute({ directory }, context)).entries, [
        { name: 'docs', kind: 'directory' },
      ])
    }
    await assert.rejects(tools.file_list.execute({ directory: '..' }, context))
    const old = await workspace.captureFiles(['docs/a', 'docs/new'], context)
    assert.equal(old['docs/new'], null)
    const [reader] = await workspace.childTools(['docs/a'], context)
    await tools.file_patch.execute(
      { path: 'docs/a', revision: old['docs/a'].revision, edits: [{ oldText: 'before', newText: 'after' }] },
      context,
    )
    assert.equal((await reader.execute({ path: 'docs/a' }, context)).text, 'before')
    assert.equal((await tools.file_read.execute({ path: 'docs/a' }, context)).text, 'after')
    await assert.rejects(
      tools.file_edit.execute({ path: 'docs/a', revision: old['docs/a'].revision, text: 'lost' }, context),
      ToolNotExecutedError,
    )
  })
}
test('custom mount rejects overbroad and invalid snapshots before exposing them', async () => {
  assert.throws(
    () => createFileSystemWorkspace({ scopeKey: 'remote', snapshot: async () => ({}) }, { writable: true }),
    /conditional writes/,
  )
  for (const snapshot of [
    async () => ({}),
    async () => ({ a: null, b: null }),
    async () => ({ a: { text: 'tampered', revision: 'wrong' } }),
  ]) {
    const mount = createFileSystemWorkspace({ scopeKey: 'remote', snapshot })
    await assert.rejects(mount.captureFiles(['a'], context))
  }
})
