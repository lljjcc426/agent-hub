import type { InFlight } from './in-flight.js'
import { builtinFileTool } from '../contracts/file-operation.js'
import type { HarnessTool, Json, JsonObject, WorkspaceFiles, WorkspaceFile } from '../contracts/index.js'
import { ToolNotExecutedError } from '../contracts/errors.js'
import { patchTool, searchTool } from './text-operations.js'
import {
  textVersion,
  fields,
  maxSnapshotBytes,
  pathSchema,
  pathValue,
  readTool,
  schema,
} from './file-tools.js'

/** An assistant may edit its private copy of the named inputs, never the parent workspace. */
export function createProposalWorkspace(
  base: WorkspaceFiles,
  writable: readonly string[],
  extensions: { search: boolean; patch: boolean; searches?: InFlight<Json> } = { search: false, patch: false },
) {
  const origin = new Map<string, WorkspaceFile | null>()
  let originalBytes = 0
  for (const [name, file] of Object.entries(base)) {
    const path = pathValue(name)
    const initial = file === null ? null : textVersion(file.text)
    if (file && initial?.revision !== file.revision) throw new Error('Invalid snapshot revision')
    originalBytes += Buffer.byteLength(initial?.text ?? '')
    if (origin.size >= 24 || originalBytes > maxSnapshotBytes)
      throw new Error('Snapshot exceeds file or byte limit')
    origin.set(path, initial)
  }
  const grants = new Set(writable.map(pathValue))
  for (const path of grants) if (!origin.has(path)) throw new Error('Write grant is outside the snapshot')
  let current = new Map(origin)

  function readFiles(paths: readonly string[]): WorkspaceFiles {
    const files: WorkspaceFiles = Object.create(null)
    for (const name of paths) {
      const path = pathValue(name)
      if (!current.has(path)) throw new Error('File outside the assistant snapshot')
      const file = current.get(path)
      files[path] = file ? { ...file } : null
    }
    return files
  }

  function checkSize(files: Map<string, WorkspaceFile | null>) {
    let total = 0
    for (const file of files.values()) total += Buffer.byteLength(file?.text ?? '')
    if (total > maxSnapshotBytes) throw new Error('Assistant workspace exceeds 1 MiB')
  }

  async function load(path: string) {
    if (!current.has(path)) throw new Error('File outside the assistant snapshot')
    const file = current.get(path)
    if (!file) throw new Error('File does not exist in the snapshot')
    return file
  }
  const read = readTool(load)
  const edit: HarnessTool = {
    name: 'file_edit',
    effect: 'write',
    description:
      'Edit this task’s private proposal at the exact revision, or "new" to create a granted file. The parent reviews and applies proposals.',
    inputSchema: schema({ path: pathSchema, revision: { type: 'string' }, text: { type: 'string' } }, [
      'path',
      'revision',
      'text',
    ]),
    async execute(args, context) {
      context.signal.throwIfAborted()
      try {
        fields(args, ['path', 'revision', 'text'])
        const path = pathValue(args.path)
        if (!grants.has(path)) throw new Error('File outside the proposal write grant')
        if ((current.get(path)?.revision ?? 'new') !== args.revision)
          throw new Error('Revision conflict. Read the current proposal.')
        const next = textVersion(args.text)
        const draft = new Map(current).set(path, next)
        checkSize(draft)
        current = draft
        return { path, revision: next.revision, proposal: next.revision === origin.get(path)?.revision ? 'unchanged' : 'staged' }
      } catch (error) {
        throw new ToolNotExecutedError(error instanceof Error ? error.message : 'Proposal edit rejected')
      }
    },
  }

  function changes(): JsonObject[] {
    const deltas: JsonObject[] = []
    for (const [path, before] of origin) {
      const after = current.get(path)
      if (after && after.revision !== before?.revision) {
        deltas.push({
          path,
          baseRevision: before?.revision ?? 'new',
          revision: after.revision,
          text: after.text,
        })
      }
    }
    return deltas
  }

  function restore(changes: readonly JsonObject[]) {
    const draft = new Map(origin)
    const seen = new Set<string>()
    for (const item of changes) {
      const path = pathValue(item.path)
      if (
        !grants.has(path) ||
        seen.has(path) ||
        item.baseRevision !== (origin.get(path)?.revision ?? 'new')
      ) {
        throw new Error('Proposal receipt does not match the original grant or revision')
      }
      const after = textVersion(item.text)
      if (after.revision !== item.revision) throw new Error('Proposal content does not match its receipt')
      seen.add(path)
      draft.set(path, after)
    }
    checkSize(draft)
    current = draft
  }
  const tools = [read]
  if (extensions.search && origin.size) {
    const search = (view: typeof current) => searchTool(async path => {
      const file = view.get(path)
      if (!file) throw Error('File outside the assistant snapshot')
      return file
    }, { snapshotPaths: () => [...view].filter(([, file]) => file !== null).map(([path]) => path) })
    const definition = search(current)
    tools.push(builtinFileTool('content-search', { ...definition, async execute(args, ctx) {
      const view = current // Edits replace the map. A running search stays pinned to this view.
      const execute = (signal: AbortSignal) => search(view).execute(args, { ...ctx, signal })
      if (!extensions.searches) return execute(ctx.signal)
      const key = JSON.stringify([ctx.principal, ctx.runId, ctx.grantDigest, [...grants],
        [...view].map(([path, file]) => [path, file?.revision]), args])
      return structuredClone(await extensions.searches.read(key, ctx.signal, execute))
    } }))
  }
  if (grants.size) {
    tools.push(builtinFileTool('whole-file-edit', edit))
    if (extensions.patch) tools.push(patchTool(load, edit))
  }
  return {
    tools,
    readFiles,
    changes,
    restore,
    canWrite: (path: string) => grants.has(pathValue(path)),
  }
}
