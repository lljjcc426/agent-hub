import { randomUUID } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { open, opendir, lstat, realpath, link, rename, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { builtinFileTool } from '../contracts/file-operation.js'
import type { HarnessTool, WorkspaceBinding, WorkspaceFiles } from '../contracts/index.js'
import { patchTool, searchTool, withFileGlob } from './text-operations.js'
import { fileChangeTool, localChangeDriver } from './file-change.js'
import { shareLocalSnapshots } from './snapshot-capture.js'
import { ToolNotExecutedError } from '../contracts/errors.js'
import { directoryValue, digest, fields, integer, integerSchema, maxFileBytes, maxSnapshotBytes, pathSchema, pathValue, readTool, schema, validSegment } from './file-tools.js'

function sameVersion(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.ctimeNs === b.ctimeNs && b.isFile() && b.nlink === 1n
}

/**
 * File tools for a trusted local project, not OS process isolation. Participating
 * writers serialize per file. Uncooperative external writers need an isolated checkout.
 */
export async function createWorkspace(directory: string, options: { writable?: boolean; extendedTools?: boolean } = {}): Promise<WorkspaceBinding & Required<Pick<WorkspaceBinding, 'captureFiles'>>> {
  const root = await realpath(directory)
  const identity = await lstat(root, { bigint: true })
  if (!identity.isDirectory()) throw new Error('Workspace must be a directory')

  async function checkDirectory(absolute: string) {
    const current = await lstat(root, { bigint: true })
    if (current.dev !== identity.dev || current.ino !== identity.ino
      || await realpath(absolute) !== absolute) throw new Error('Workspace directory changed')
  }

  async function currentFile(path: string) {
    const absolute = join(root, path)
    const parent = dirname(absolute)
    await checkDirectory(parent)
    const handle = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const before = await handle.stat({ bigint: true })
      if (!before.isFile() || before.nlink !== 1n || before.size > BigInt(maxFileBytes)) {
        throw new Error('Choose a regular workspace file of at most 256 KiB')
      }
      const data = Buffer.alloc(Number(before.size))
      let offset = 0
      while (offset < data.length) {
        const { bytesRead } = await handle.read(data, offset, data.length - offset, offset)
        if (!bytesRead) throw new Error('Workspace file changed during read')
        offset += bytesRead
      }
      await checkDirectory(parent)
      if (!sameVersion(before, await lstat(absolute, { bigint: true }))) {
        throw new Error('Workspace file changed during read')
      }
      if (data.includes(0)) throw new Error('Choose a UTF-8 text file')
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data)
      return { text, revision: digest(data), bytes: data.byteLength, stat: before }
    } finally {
      await handle.close()
    }
  }

  const list: HarnessTool = {
    name: 'file_list', effect: 'read',
    description: 'List visible regular files and subdirectories in one project directory. Omit directory for the root.',
    inputSchema: schema({
      directory: { type: 'string' }, offset: integerSchema, limit: { type: 'integer', minimum: 1, maximum: 100 }
    }, []),
    async execute(args, { signal }) {
      fields(args, ['directory', 'offset', 'limit'])
      const directory = directoryValue(args.directory)
      const offset = integer(args.offset, 0, 0, Number.MAX_SAFE_INTEGER)
      const limit = integer(args.limit, 50, 1, 100)
      const absolute = join(root, directory)
      signal.throwIfAborted()
      await checkDirectory(absolute).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new Error('Directory does not exist. Call file_list with {} to see the project root.')
        throw error
      })
      const entries = []
      const contents = await opendir(absolute).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new Error('Directory does not exist. Call file_list with {} to see the project root.')
        throw error
      })
      for await (const entry of contents) {
        signal.throwIfAborted()
        if (!validSegment(entry.name) || (!entry.isFile() && !entry.isDirectory())) continue
        entries.push({ name: entry.name, kind: entry.isDirectory() ? 'directory' : 'file' })
        if (entries.length > 10_000) throw new Error('Too many entries. Choose a smaller directory.')
      }
      await checkDirectory(absolute)
      entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
      const end = offset + limit
      return { entries: entries.slice(offset, end), nextOffset: end < entries.length ? end : null }
    }
  }

  const edit: HarnessTool = {
    name: 'file_edit', effect: 'write',
    description: 'Replace one UTF-8 file with text at its exact file_read revision, or create it with revision "new". Parent directory must exist.',
    inputSchema: schema({
      path: pathSchema, revision: { type: 'string', pattern: '^(new|[a-f0-9]{64})$' }, text: { type: 'string' }
    }, ['path', 'revision', 'text']),
    async execute(args, { signal }) {
      // Only an attempted rename/link can change the requested file. Failures in
      // cleanup after that point are conservatively treated as an uncertain write.
      let commitAttempted = false
      try {
        fields(args, ['path', 'revision', 'text'])
        const path = pathValue(args.path)
        const { revision, text } = args
        if (typeof revision !== 'string' || !/^(new|[a-f0-9]{64})$/u.test(revision)
          || typeof text !== 'string' || text.includes('\0') || Buffer.byteLength(text) > maxFileBytes) {
          throw new Error('Invalid edit content or revision')
        }
        const bytes = Buffer.from(text)
        if (bytes.toString('utf8') !== text) throw new Error('Choose valid Unicode text')
        const absolute = join(root, path)
        const parent = dirname(absolute)
        const tempPath = join(parent, '.roppo-edit-' + randomUUID())
        // Exclusive lock coordinates CLI instances as well as tasks in this process.
        // A lock left by an interrupted writer needs operator reconciliation.
        const lockPath = join(parent, '.roppo-lock-' + digest(basename(path).normalize('NFC').toLowerCase()))
        signal.throwIfAborted()
        await checkDirectory(parent)
        const lock = await open(lockPath, 'wx', 0o600)
        try {
          const previous = revision === 'new' ? undefined : await currentFile(path)
          if (previous && revision !== previous.revision) throw new Error('Revision conflict. Read the current version.')
          const temp = await open(tempPath, 'wx', 0o600)
          try {
            await temp.writeFile(bytes)
            if (previous) await temp.chmod(Number(previous.stat.mode & 0o777n))
            await temp.sync()
            await checkDirectory(parent)
            if (previous) {
              const live = await lstat(absolute, { bigint: true })
              if (!sameVersion(previous.stat, live)) throw new Error('Revision conflict. Read the current version.')
            }
            signal.throwIfAborted()
            commitAttempted = true
            if (previous) {
              await rename(tempPath, absolute)
            } else {
              await link(tempPath, absolute).catch(error => {
                if (error.code === 'EEXIST') {
                  commitAttempted = false
                  throw new Error('Revision conflict. File already exists. Read the current version.')
                }
                throw error
              })
            }
          } finally {
            await temp.close()
            await unlink(tempPath).catch(error => { if (error.code !== 'ENOENT') throw error })
          }
          return { path, revision: digest(bytes) }
        } finally {
          await lock.close()
          await unlink(lockPath)
          if (commitAttempted && process.platform !== 'win32') {
            const directory = await open(parent, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
            try {
              await directory.sync()
            } finally {
              await directory.close()
            }
          }
        }
      } catch (error) {
        if (commitAttempted) throw error
        let reason = error instanceof Error ? error.message : 'File edit was not applied'
        if (error instanceof Error && 'code' in error) {
          reason = error.code === 'EEXIST' ? 'File is locked by another writer' : 'File edit precondition failed (' + error.code + ')'
        }
        throw new ToolNotExecutedError(reason)
      }
    }
  }

  const captureFiles = shareLocalSnapshots(async (paths, signal) => {
    const snapshot: WorkspaceFiles = Object.create(null)
    const versions = new Map<string, BigIntStats | null>()
    let bytes = 0
    for (const path of paths) {
      signal.throwIfAborted()
      try {
        const captured = await currentFile(path)
        if ((bytes += captured.bytes) > maxSnapshotBytes) throw new Error('Assistant snapshot exceeds 1 MiB')
        snapshot[path] = { text: captured.text, revision: captured.revision }
        versions.set(path, captured.stat)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        await checkDirectory(dirname(join(root, path)))
        snapshot[path] = null
        versions.set(path, null)
      }
    }
    // Reject mixed snapshots, including files created between the two passes.
    for (const [path, before] of versions) {
      const absolute = join(root, path)
      await checkDirectory(dirname(absolute))
      const after = await lstat(absolute, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      if (before ? !after || !sameVersion(before, after) : after !== null) {
        throw new Error('Workspace changed while capturing assistant inputs')
      }
    }
    signal.throwIfAborted()
    return snapshot
  })
  const childTools: WorkspaceBinding['childTools'] = async (files, owner) => {
    const snapshot = await captureFiles(files, owner)
    if (Object.values(snapshot).some(value => value === null)) throw new Error('Assistant input file is missing')
    return files.length ? [readTool(async path => {
      const file = snapshot[path]
      if (!file) throw new Error('File outside the assistant snapshot')
      return file
    })] : []
  }

  const tools = [withFileGlob(list), readTool(currentFile)]
  if (options.writable) tools.push(builtinFileTool('whole-file-edit', edit))
  if (options.extendedTools) {
    tools.push(searchTool(currentFile, { list }))
    if (options.writable) tools.push(patchTool(currentFile, edit), fileChangeTool(localChangeDriver(root, maxFileBytes)))
  }
  return {
    tools,
    childTools, captureFiles,
    scopeKey: digest(JSON.stringify(['local-workspace/v1', root, String(identity.dev), String(identity.ino), options.writable === true, ...(options.extendedTools ? ['extended-tools'] : [])]))
  }
}
