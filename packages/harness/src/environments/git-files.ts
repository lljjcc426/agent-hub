import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { realpath } from 'node:fs/promises'
import { devNull } from 'node:os'
import { promisify } from 'node:util'
import type { WorkspaceFiles } from '../contracts/index.js'
import { digest, maxFileBytes, maxSnapshotBytes, pathValue, validSegment } from './file-tools.js'
import { createFileSystemWorkspace, type FilePage } from './filesystem.js'

const exec = promisify(execFile)
const options = [
  '--literal-pathspecs',
  '--no-replace-objects',
  '-c',
  'protocol.allow=never',
  '-c',
  'core.fsmonitor=false',
]
const environment = {
  PATH: process.env.PATH,
  SystemRoot: process.env.SystemRoot,
  LANG: 'C',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: devNull,
  GIT_TERMINAL_PROMPT: '0',
  GIT_NO_LAZY_FETCH: '1',
  GIT_ALLOW_PROTOCOL: '',
  GIT_OPTIONAL_LOCKS: '0',
}
const objectId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u

export async function readLocalGit(cwd: string, args: string[], signal?: AbortSignal, maxBuffer = 16384): Promise<Buffer> {
  signal?.throwIfAborted()
  try {
    const { stdout } = await exec('git', [...options, ...args], {
      cwd,
      env: environment,
      encoding: 'buffer',
      signal,
      timeout: 15000,
      maxBuffer,
    })
    return stdout
  } catch {
    signal?.throwIfAborted()
    throw new Error('Cannot read the requested local Git object or repository')
  }
}

function entry(record: Buffer) {
  const tab = record.indexOf(9)
  if (tab < 0) throw new Error('Invalid Git tree record')
  const [mode, type, oid] = record.subarray(0, tab).toString('ascii').split(' ')
  if (!oid || !objectId.test(oid)) throw new Error('Invalid Git tree object ID')
  const bytes = record.subarray(tab + 1),
    name = bytes.toString('utf8')
  const kind =
    mode === '040000' && type === 'tree'
      ? 'directory'
      : ['100644', '100755'].includes(mode!) && type === 'blob'
        ? 'file'
        : undefined
  return { name, oid, kind, visible: Buffer.from(name).equals(bytes) && validSegment(name) } as const
}

/** Stream the directory in Git's stable byte order. A small page never buffers a huge tree. */
async function listTree(
  cwd: string,
  gitDir: string,
  tree: string,
  offset: number,
  limit: number,
  signal: AbortSignal,
): Promise<FilePage> {
  const active = AbortSignal.any([signal, AbortSignal.timeout(15000)])
  const child = spawn('git', [...options, '--git-dir', gitDir, 'ls-tree', '-z', tree], {
    cwd,
    env: environment,
    signal: active,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const closed = once(child, 'close')
  void closed.catch(() => {})
  child.stderr.resume()
  const entries: FilePage['entries'] = []
  let seen = 0,
    tail: Buffer = Buffer.alloc(0)
  try {
    for await (const chunk of child.stdout) {
      const bytes = tail.length ? Buffer.concat([tail, chunk]) : (chunk as Buffer)
      let start = 0,
        end: number
      while ((end = bytes.indexOf(0, start)) >= 0) {
        const item = entry(bytes.subarray(start, end))
        start = end + 1
        if (!item.visible || !item.kind || seen++ < offset) continue
        if (entries.length === limit) return { entries, nextOffset: offset + entries.length }
        entries.push({ name: item.name, type: item.kind })
      }
      tail = bytes.subarray(start)
      if (tail.length > 16384) throw new Error('Invalid Git tree entry size')
    }
    const [code] = await closed
    if (code !== 0 || tail.length) throw new Error('Cannot read the requested local Git tree')
    return { entries, nextOffset: null }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await closed.catch(() => {})
  }
}

/** Read immutable, local commit or tree contents. A branch name is resolved exactly once. */
export async function createGitWorkspace(repository: string, ref = 'HEAD') {
  if (!ref || ref.length > 1024 || ref.startsWith('-') || /[\x00-\x20:\\]/u.test(ref))
    throw new Error('Choose a local Git commit, tree or ref')
  const root = await realpath(repository)
  const rev = async (...args: string[]) =>
    (await readLocalGit(root, ['rev-parse', ...args])).toString('utf8').replace(/\n$/u, '')
  const gitDir = await realpath(await rev('--absolute-git-dir'))
  const bare = await rev('--is-bare-repository')
  if ((bare === 'true' ? gitDir : await realpath(await rev('--show-toplevel'))) !== root)
    throw new Error('Choose the repository root or a bare repository')
  const tree = (
    await readLocalGit(root, ['--git-dir', gitDir, 'rev-parse', '--verify', '--end-of-options', ref + '^{tree}'])
  )
    .toString('ascii')
    .trim()
  if (!objectId.test(tree)) throw new Error('Git ref did not resolve to a local tree')

  async function lookup(path: string, signal: AbortSignal) {
    let oid = tree
    const segments = pathValue(path).split('/')
    for (const [index, name] of segments.entries()) {
      const raw = await readLocalGit(root, ['--git-dir', gitDir, 'ls-tree', '-z', oid, '--', name], signal)
      if (!raw.length) return null
      if (raw.indexOf(0) !== raw.length - 1) throw new Error('Unexpected Git path match')
      const item = entry(raw.subarray(0, -1))
      if (item.name !== name || !item.visible || !item.kind)
        throw new Error('Unsupported Git path or file mode')
      if (index === segments.length - 1) return item
      if (item.kind !== 'directory') throw new Error('Git path crosses a non-directory entry')
      oid = item.oid
    }
    throw new Error('Empty Git path')
  }

  return createFileSystemWorkspace(
    {
      scopeKey: 'git-tree:' + digest(JSON.stringify([gitDir, tree])),
      async list(directory, offset, limit, { signal }) {
        if (!directory) return listTree(root, gitDir, tree, offset, limit, signal)
        const item = await lookup(directory, signal)
        if (item?.kind !== 'directory') throw new Error('Git directory unavailable')
        return listTree(root, gitDir, item.oid, offset, limit, signal)
      },
      async snapshot(paths, { signal }) {
        const files: WorkspaceFiles = Object.create(null)
        let bytes = 0
        for (const path of paths) {
          const item = await lookup(path, signal)
          if (!item) {
            files[path] = null
            continue
          }
          if (item.kind !== 'file') throw new Error('Choose a regular Git blob')
          const size = Number(
            (await readLocalGit(root, ['--git-dir', gitDir, 'cat-file', '-s', item.oid], signal)).toString('ascii'),
          )
          if (
            !Number.isSafeInteger(size) ||
            size < 0 ||
            size > maxFileBytes ||
            (bytes += size) > maxSnapshotBytes
          )
            throw new Error('Git snapshot exceeds its file or byte limit')
          const body = await readLocalGit(
            root,
            ['--git-dir', gitDir, 'cat-file', 'blob', item.oid],
            signal,
            maxFileBytes + 1,
          )
          const text = body.toString('utf8')
          if (body.length !== size || text.includes('\0') || !Buffer.from(text).equals(body))
            throw new Error('Expected a bounded UTF-8 Git blob')
          files[path] = { text, revision: digest(body) }
        }
        return files
      },
    },
    { extendedTools: true },
  )
}
