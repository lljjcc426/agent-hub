import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { openMcpCatalog, remoteWorkspaceTools } from '../dist/index.js'

const cli = fileURLToPath(new URL('../dist/cli/bin.js', import.meta.url))

test('serves one remote workspace via stdio with opt-in writes and commands', { skip: process.platform === 'win32' }, async t => {
  const fixture = await mkdtemp(join(tmpdir(), 'roppo-remote-workspace-'))
  const workspace = join(fixture, 'project')
  await mkdir(workspace)
  await writeFile(join(fixture, 'outside.txt'), 'outside')
  await writeFile(join(workspace, 'code.txt'), 'hello workspace\n')
  t.after(() => rm(fixture, { recursive: true, force: true }))

  const open = (...flags) => openMcpCatalog({
    transport: { kind: 'stdio', command: process.execPath, args: [cli, 'serve-workspace', '--workspace', workspace, ...flags] },
    allowTools: remoteWorkspaceTools(true, true).allowed,
  })
  const readOnly = await open()
  try {
    assert.deepEqual([...readOnly.actions.keys()].sort(), remoteWorkspaceTools().allowed.sort())
    const extra = await readOnly.actions.get('file_read').invoke({ path: '../outside.txt' }, new AbortController().signal)
    assert.equal(extra.isError, true)
  } finally {
    await readOnly.close()
  }

  const writable = await open('--write', '--shell')
  const invoke = (name, args) => writable.actions.get(name).invoke(args, new AbortController().signal)
  try {
    const info = (await invoke('workspace_info', {})).structuredContent
    assert.equal(info.protocol, 'roppo-workspace-v1')
    assert.equal(info.shell, true)
    const file = (await invoke('file_read', { path: 'code.txt' })).structuredContent
    assert.equal(file.text, 'hello workspace\n')
    const patch = { path: 'code.txt', revision: file.revision, edits: [{ oldText: 'hello', newText: 'updated' }] }
    const applied = await invoke('file_patch', patch)
    assert.equal(applied.isError, undefined)
    assert.equal(await readFile(join(workspace, 'code.txt'), 'utf8'), 'updated workspace\n')
    assert.equal((await invoke('file_patch', patch)).isError, true)
    const result = (await invoke('workspace_run', { command: 'cat code.txt; exit 7' })).structuredContent
    assert.equal(result.exitCode, 7)
    assert.match(result.output, /updated workspace/)

    const stop = new AbortController()
    const running = writable.actions.get('workspace_run').invoke({
      command: "printf '%s' $$ > active.pid; while [ ! -f released ]; do sleep .05; done; echo continued > forbidden.txt",
    }, stop.signal)
    const stopped = assert.rejects(running, /MCP call ended without a confirmed tool result/)
    let pid
    try {
      for (let attempt = 0; attempt < 100 && !pid; attempt++) {
        pid = Number(await readFile(join(workspace, 'active.pid'), 'utf8').catch(() => ''))
        if (!pid) await delay(25)
      }
      assert.ok(pid > 0, 'The remote command must start before cancellation')
    } finally {
      stop.abort()
    }
    await stopped
    let exited = false
    for (let attempt = 0; attempt < 100 && !exited; attempt++) {
      try { process.kill(pid, 0) } catch (error) {
        if (error.code !== 'ESRCH') throw error
        exited = true
      }
      if (!exited) await delay(25)
    }
    assert.ok(exited, 'Cancellation must terminate the remote process')
    await assert.rejects(readFile(join(workspace, 'forbidden.txt')), { code: 'ENOENT' })
  } finally {
    await writable.close()
  }
})
