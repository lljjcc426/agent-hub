import { randomUUID } from 'node:crypto'
import type { WorkspaceFile, WorkspaceFiles } from '../contracts/index.js'
import { createFileSystemWorkspace, type FilePage } from './filesystem.js'
import { pathValue, textVersion } from './file-tools.js'
import { ToolNotExecutedError } from '../contracts/errors.js'

/** Ephemeral project files for SDK hosts and adapter tests. A new instance is an independent mount. */
export function createMemoryWorkspace(
  initialFiles: Readonly<Record<string, string>> = {},
  options: { writable?: boolean; extendedTools?: boolean } = {},
) {
  const files = new Map<string, WorkspaceFile>()
  const directories = new Set([''])
  for (const [name, text] of Object.entries(initialFiles)) {
    const path = pathValue(name)
    files.set(path, textVersion(text))
    const segments = path.split('/')
    for (let end = 1; end < segments.length; end++) directories.add(segments.slice(0, end).join('/'))
  }
  if ([...files.keys()].some((path) => directories.has(path)))
    throw new Error('A file cannot also be a directory')
  return createFileSystemWorkspace(
    {
      scopeKey: 'memory-files/' + randomUUID(),
      async snapshot(paths) {
        const captured: WorkspaceFiles = Object.create(null)
        for (const path of paths) {
          if (directories.has(path)) throw new Error('Requested file is a directory')
          const file = files.get(path)
          captured[path] = file ? { ...file } : null
        }
        return captured
      },
      async list(directory, offset, limit) {
        if (!directories.has(directory)) throw new Error('Directory not found')
        const prefix = directory ? directory + '/' : ''
        const entries: FilePage['entries'] = []
        for (const path of [...directories, ...files.keys()]) {
          if (!path || !path.startsWith(prefix)) continue
          const name = path.slice(prefix.length)
          if (!name || name.includes('/')) continue
          entries.push({ name, type: directories.has(path) ? 'directory' : 'file' })
        }
        entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
        const end = offset + limit
        return { entries: entries.slice(offset, end), nextOffset: end < entries.length ? end : null }
      },
      async changeFile({ path, revision, to }) {
        const file = files.get(path)
        if (!file || file.revision !== revision) return false
        if (to) {
          const parent = to.includes('/') ? to.slice(0, to.lastIndexOf('/')) : ''
          if (files.has(to) || directories.has(to)) throw new ToolNotExecutedError('destination_exists: Choose an unused path.')
          if (!directories.has(parent)) throw new ToolNotExecutedError('Choose an existing directory')
          files.set(to, file)
        }
        files.delete(path)
        return true
      },
      async compareAndSwap(path, revision, text) {
        const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
        if (directories.has(path) || !directories.has(parent))
          throw new ToolNotExecutedError('Choose a file inside an existing directory')
        if ((files.get(path)?.revision ?? 'new') !== revision) return false
        files.set(path, textVersion(text))
        return true
      },
    },
    options,
  )
}
