import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, readlink, realpath } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, isAbsolute, join } from 'node:path'
import type { ToolContext } from '../contracts/index.js'
import { readLocalGit } from './git-files.js'

function stamp(info: BigIntStats) {
  return [info.dev, info.ino, info.size, info.mode, info.mtimeNs, info.ctimeNs].join('/')
}

/** Content, executable mode, filenames and link targets of tracked and nonignored working files.
 * Cached content hashes require the same inode, size, timestamps and mode. Never read link targets. */
export async function createWorkingTreeSnapshot(directory: string) {
  const root = await realpath(directory)
  const cache = new Map<string, { stamp: string; digest: string }>()
  async function file(path: string, signal: AbortSignal) {
    const absolute = join(root, path), parent = dirname(absolute)
    try {
      if (parent !== root && await realpath(parent) !== parent) return
      const stat = await lstat(absolute, { bigint: true }), version = stamp(stat)
      const cached = cache.get(path)
      if (cached?.stamp === version) return cached.digest
      const hash = createHash('sha256')
      if (stat.isSymbolicLink()) {
        hash.update('link\0').update(await readlink(absolute, { encoding: 'buffer' }))
      } else {
        if (!stat.isFile()) throw new Error('Repository snapshot requires regular files or links: ' + path)
        hash.update(stat.mode & 0o100n ? 'executable\0' : 'file\0')
        const handle = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        try {
          if (stamp(await handle.stat({ bigint: true })) !== version || await realpath(parent) !== parent)
            throw new Error('Working file changed during snapshot: ' + path)
          for await (const chunk of handle.createReadStream({ signal, autoClose: false })) hash.update(chunk)
        } finally { await handle.close() }
      }
      if (stamp(await lstat(absolute, { bigint: true })) !== version)
        throw new Error('Working file changed during snapshot: ' + path)
      const digest = hash.digest('hex')
      cache.set(path, { stamp: version, digest })
      return digest
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
    }
  }
  return async ({ signal }: ToolContext) => {
    const top = (await readLocalGit(root, ['rev-parse', '--show-toplevel'], signal)).toString().replace(/\n$/, '')
    if (top !== root) throw new Error('Repository repair requires the Git worktree root')
    const bytes = await readLocalGit(root, ['ls-files', '--cached', '--others', '--exclude-standard', '--deduplicate', '-z'], signal, 64 * 1024 * 1024)
    const names = new Set(new TextDecoder('utf-8', { fatal: true }).decode(bytes).split('\0').filter(Boolean))
    for (const path of cache.keys()) if (!names.has(path)) cache.delete(path)
    const tree = createHash('sha256')
    for (const path of Array.from(names).sort()) {
      signal.throwIfAborted()
      if (isAbsolute(path) || path.split('/').some(part => !part || part === '..' || part === '.' || part === '.git'))
        throw new Error('Unsupported Git working tree entry: ' + path)
      const digest = await file(path, signal)
      if (digest) tree.update(path).update('\0').update(digest).update('\0')
    }
    return tree.digest('hex')
  }
}

