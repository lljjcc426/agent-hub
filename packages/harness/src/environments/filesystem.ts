import { builtinFileTool } from '../contracts/file-operation.js'
import type { HarnessTool, ToolContext, WorkspaceBinding, WorkspaceFiles } from '../contracts/index.js'
import { ToolNotExecutedError } from '../contracts/errors.js'
import {
  directoryValue,
  fields,
  integer,
  integerSchema,
  maxSnapshotBytes,
  pathSchema,
  pathValue,
  readTool,
  schema,
  textVersion,
  validSegment,
} from './file-tools.js'
import { fileChangeTool, type ChangeDriver } from './file-change.js'
import { patchTool, searchTool, withFileGlob } from './text-operations.js'

export interface FilePage {
  entries: { name: string; type: 'file' | 'directory' }[]
  nextOffset: number | null
}

/** One host-authenticated mount. Snapshot must return all requested paths from the same view.
 * compareAndSwap is an atomic operation on the selected file, including create-if-absent with "new".
 * A false receipt guarantees no write. An exception may represent an uncertain write. */
export interface FileSystemDriver {
  readonly scopeKey: string
  snapshot(paths: readonly string[], context: ToolContext): Promise<WorkspaceFiles>
  list?(directory: string, offset: number, limit: number, context: ToolContext): Promise<FilePage>
  changeFile?: ChangeDriver
  compareAndSwap?(
    path: string,
    expectedRevision: string,
    text: string,
    context: ToolContext,
  ): Promise<boolean>
}

export function createFileSystemWorkspace(
  driver: FileSystemDriver,
  options: { writable?: boolean; extendedTools?: boolean } = {},
): WorkspaceBinding & Required<Pick<WorkspaceBinding, 'captureFiles'>> {
  if (!driver.scopeKey?.trim() || !driver.snapshot)
    throw new Error('A filesystem driver requires a stable mount identity and snapshot support')
  if (options.writable && !driver.compareAndSwap)
    throw new Error('Write access requires conditional writes on this mount')
  const captureFiles: NonNullable<WorkspaceBinding['captureFiles']> = async (paths, context) => {
    if (paths.length > 24) throw new Error('Too many snapshot files')
    const wanted = new Set(paths.map(pathValue))
    context.signal.throwIfAborted()
    if (!wanted.size) return Object.create(null) as WorkspaceFiles
    const files = await driver.snapshot([...wanted], context)
    context.signal.throwIfAborted()
    if (!files || Object.keys(files).length !== wanted.size)
      throw new Error('Filesystem returned an incomplete or overbroad snapshot')
    let total = 0
    const snapshot: WorkspaceFiles = Object.create(null)
    for (const name of wanted) {
      if (!Object.hasOwn(files, name)) throw new Error('Filesystem omitted a requested path')
      const file = files[name]
      if (file === null) {
        snapshot[name] = null
        continue
      }
      const ver = textVersion(file?.text)
      if (ver.revision !== file?.revision) throw new Error('Filesystem returned an invalid content revision')
      total += Buffer.byteLength(ver.text)
      if (total > maxSnapshotBytes) throw new Error('Snapshot exceeds 1 MiB')
      snapshot[name] = ver
    }
    return snapshot
  }
  const load = async (path: string, context: ToolContext) => {
    const file = (await captureFiles([path], context))[path]
    if (!file) throw new Error('File does not exist')
    return file
  }
  const tools: HarnessTool[] = []
  if (driver.list)
    tools.push({
      name: 'file_list',
      effect: 'read',
      description:
        'List visible regular files and directories on the mounted filesystem, starting at the root.',
      inputSchema: schema(
        {
          directory: { type: 'string' },
          offset: integerSchema,
          limit: { type: 'integer', minimum: 1, maximum: 100 },
        },
        [],
      ),
      async execute(args, context) {
        fields(args, ['directory', 'limit', 'offset'])
        const directory = directoryValue(args.directory)
        const offset = integer(args.offset, 0, 0, Number.MAX_SAFE_INTEGER),
          limit = integer(args.limit, 50, 1, 100)
        context.signal.throwIfAborted()
        const { entries, nextOffset } = await driver.list!(directory, offset, limit, context)
        context.signal.throwIfAborted()
        if (
          !Array.isArray(entries) ||
          entries.length > limit ||
          entries.some(
            (entry) =>
              typeof entry?.name !== 'string' ||
              entry.name.includes('/') ||
              !validSegment(entry.name) ||
              !['file', 'directory'].includes(entry.type),
          ) ||
          (nextOffset !== null && (!Number.isSafeInteger(nextOffset) || nextOffset <= offset))
        )
          throw new Error('Invalid filesystem directory page')
        return { entries: entries.map(({ name, type }) => ({ name, kind: type })), nextOffset }
      },
    })
  if (driver.list) tools[0] = withFileGlob(tools[0]!)
  tools.push(readTool(load))
  if (options.extendedTools) tools.push(searchTool(load, { list: tools.find((tool) => tool.name === 'file_list') }))
  if (options.writable) {
    const write: HarnessTool = {
      name: 'file_edit',
      effect: 'write',
      description: 'Replace a UTF-8 file at its exact content revision, or use "new" to create it.',
      inputSchema: schema(
        {
          path: pathSchema,
          revision: { type: 'string', pattern: '^(new|[a-f0-9]{64})$' },
          text: { type: 'string' },
        },
        ['path', 'revision', 'text'],
      ),
      async execute(args, context) {
        let path: string, revision: string, next: ReturnType<typeof textVersion>
        try {
          fields(args, ['path', 'revision', 'text'])
          path = pathValue(args.path)
          if (typeof args.revision !== 'string' || !/^(new|[a-f0-9]{64})$/.test(args.revision))
            throw new Error('Invalid expected revision')
          revision = args.revision
          next = textVersion(args.text)
          context.signal.throwIfAborted()
        } catch (error) {
          throw new ToolNotExecutedError(error instanceof Error ? error.message : 'Invalid conditional write')
        }
        const written = await driver.compareAndSwap!(path, revision, next.text, context)
        if (written === false) throw new ToolNotExecutedError('Revision conflict. Read the current file.')
        if (written !== true) throw new Error('Filesystem returned no write receipt')
        return { path, revision: next.revision }
      },
    }
    tools.push(builtinFileTool('whole-file-edit', write))
    if (options.extendedTools) {
      tools.push(patchTool(load, write))
      if (driver.changeFile) tools.push(fileChangeTool((change, context) => driver.changeFile!(change, context)))
    }
  }
  return {
    scopeKey: JSON.stringify(['mounted-fs/v1', driver.scopeKey, !!options.writable, !!options.extendedTools]),
    tools,
    captureFiles,
    async childTools(files, context) {
      const snapshot = await captureFiles(files, context)
      if (Object.values(snapshot).some((file) => file === null))
        throw new Error('A requested assistant input is missing')
      return files.length
        ? [
            readTool(async (path) => {
              const file = snapshot[path]
              if (!file) throw new Error('File outside the assistant snapshot')
              return file
            }),
          ]
        : []
    },
  }
}
