import { maxResultBytes, type HarnessTool, type JsonObject, type ToolContext } from '../contracts/index.js'
import { patchMismatch } from './patch-diagnostic.js'
import { builtinFileTool } from '../contracts/file-operation.js'
import { ToolNotExecutedError, ToolArgumentError } from '../contracts/errors.js'
import {
  directoryValue,
  fields,
  integer,
  maxSnapshotBytes,
  pathSchema,
  pathValue,
  schema,
  type FileVersion,
} from './file-tools.js'

type Load = (path: string, context: ToolContext) => Promise<FileVersion>

type SearchScope =
  | { list?: HarnessTool; snapshotPaths?: never }
  | { snapshotPaths: () => readonly string[]; list?: never }

/** Traverse through the mounted list capability so each page retains its caller's authority. */
async function* directoryFiles(list: HarnessTool, root: string, context: ToolContext) {
  const queue = [root]
  let visited = 0
  for (const directory of queue) {
    let offset: number | null = 0
    do {
      context.signal.throwIfAborted()
      const page = await list.execute({ directory, offset, limit: 100 }, context) as {
        entries: { name: string; kind: string }[]; nextOffset: number | null
      }
      if (!page.entries.length && page.nextOffset !== null) throw new Error('Empty non-final directory page')
      for (const entry of page.entries) {
        if (++visited > 10_000) throw new Error('Search exceeds 10,000 entries. Choose a narrower directory.')
        const path = pathValue(directory ? directory + '/' + entry.name : entry.name)
        if (entry.kind === 'directory') queue.push(path)
        else yield path
      }
      offset = page.nextOffset
    } while (offset !== null)
  }
}

export function searchTool(load: Load, { list, snapshotPaths }: SearchScope = {}): HarnessTool {
  const properties: JsonObject = {
    paths: { type: 'array', items: pathSchema, minItems: 1, maxItems: 24 },
    query: { type: 'string', minLength: 1, maxLength: 1024 },
    offset: { type: 'integer', minimum: 0 },
    limit: { type: 'integer', minimum: 1, maximum: 100 },
  }
  if (list) properties.directory = { type: 'string', maxLength: 4096 }
  const scopeHint = snapshotPaths
    ? 'Omit paths to search all assigned files. Hits are grouped by file.'
    : list
      ? 'Set directory to search its visible tree, or paths for specific files. Defaults to the project root.'
      : 'Set paths to the files to search.'
  return {
    name: 'file_search',
    effect: 'read',
    description: 'Find literal text. Returns matching lines with file revision, snippet and nextOffset. ' + scopeHint,
    inputSchema: schema(properties, list || snapshotPaths ? ['query'] : ['paths', 'query']),
    async execute(args, context) {
      const { signal } = context
      fields(args, Object.keys(properties))
      const { paths, query } = args
      if (typeof query !== 'string' || !query.length || query.length > 1024 || /[\r\n]/u.test(query))
        throw new ToolArgumentError('Choose a non-empty single-line query')
      if (paths !== undefined && (!Array.isArray(paths) || !paths.length || paths.length > 24))
        throw new ToolArgumentError('Choose a non-empty single-line query and 1–24 files')
      if (args.directory !== undefined && paths !== undefined) throw new ToolArgumentError('Choose either paths or directory')
      const allowed = snapshotPaths && new Set(snapshotPaths())
      const selected = Array.isArray(paths) ? [...new Set(paths.map(pathValue))] : allowed && [...allowed]
      if (allowed && selected?.some(path => !allowed.has(path))) throw new Error('File outside the assistant snapshot')
      if (!selected && !list) throw new ToolArgumentError('Choose the files to search')
      const candidates = selected ?? directoryFiles(list!, directoryValue(args.directory), context)
      const offset = integer(args.offset, 0, 0, Number.MAX_SAFE_INTEGER),
        limit = integer(args.limit, 25, 1, 100)
      const matches: JsonObject[] = []
      let found = 0, emitted = 0, bytes = 0, skipped = 0
      const skippedPaths: string[] = []
      // Reserve even a maximal cursor and skipped count so diagnostics discovered late
      // can never cause the dispatcher to replace a valid page with a generic preview.
      let pageBytes = Buffer.byteLength(JSON.stringify({
        matches: [], nextOffset: Number.MAX_SAFE_INTEGER, unreadableFiles: 10_000,
      }))
      const response = (nextOffset: number | null): JsonObject => {
        const page: JsonObject = { matches, nextOffset }
        if (skipped) {
          page.unreadableFiles = skipped
          page.unreadableExamples = skippedPaths
          while (skippedPaths.length && Buffer.byteLength(JSON.stringify(page)) > maxResultBytes) skippedPaths.pop()
          if (!skippedPaths.length) delete page.unreadableExamples
        }
        return page
      }
      for await (const path of candidates) {
        signal.throwIfAborted()
        let file: FileVersion
        try {
          file = await load(path, context)
        } catch (error) {
          signal.throwIfAborted()
          if (selected) throw error
          // Directory listings can include binary, oversized, or concurrently removed files.
          skipped++
          if (skippedPaths.length < 3) skippedPaths.push(path)
          continue
        }
        signal.throwIfAborted()
        bytes += Buffer.byteLength(file.text)
        if (bytes > (selected ? maxSnapshotBytes : 32 * maxSnapshotBytes))
          throw new Error(selected ? 'Select at most 1 MiB of files per search' : 'Search exceeds 32 MiB. Choose a narrower directory.')
        let line = 0
        const hits: JsonObject[] = []
        for (const raw of file.text.split('\n')) {
          line++
          const index = raw.indexOf(query)
          if (index < 0 || found++ < offset) continue
          if (emitted === limit) return response(offset + emitted)
          // Bound returned snippets even when the file is a single long line.
          const snippet = Array.from(raw.slice(index, index + 400)).slice(0, 200).join('')
          const hit = { line, snippet }
          const group = { path, revision: file.revision, hits }
          const added = snapshotPaths
            ? hits.length ? hit : { ...group, hits: [hit] }
            : { path, revision: file.revision, ...hit }
          // Beyond the first hit, both a new file/row and an in-group hit add one comma.
          const cost = Buffer.byteLength(JSON.stringify(added)) + (emitted ? 1 : 0)
          if (pageBytes + cost > maxResultBytes) {
            if (!emitted) throw new Error('A single search match exceeds the tool result limit')
            return response(offset + emitted)
          }
          pageBytes += cost
          emitted++
          if (snapshotPaths) {
            if (!hits.length) matches.push(group)
            hits.push(hit)
          } else matches.push(added)
        }
      }
      signal.throwIfAborted()
      return response(null)
    },
  }
}

export function planTextReplacements(
  text: string,
  edits: readonly { oldText: string; newText: string }[],
  revision?: string,
) {
  const ranges = edits.map(({ oldText, newText }, index) => {
    const at = text.indexOf(oldText)
    if (!oldText || at < 0 || text.indexOf(oldText, at + 1) >= 0) {
      if (oldText && revision !== undefined) throw patchMismatch(text, oldText, index, revision)
      throw new Error('Each oldText must match exactly once')
    }
    return { at, end: at + oldText.length, text: newText, index }
  }).sort((left, right) => left.at - right.at)

  for (let i = 1; i < ranges.length; i++) {
    const range = ranges[i]!
    if (range.at >= ranges[i - 1]!.end) continue
    if (revision !== undefined)
      throw patchMismatch(text, edits[range.index]!.oldText, range.index, revision, 'overlap')
    throw new Error('Replacements overlap in the original file')
  }
  // Direct persists these three fields in descending order and replays them across turns.
  return ranges.reverse().map(({ at, end, text }) => ({ at, end, text }))
}

export function applyTextReplacements(text: string, ranges: ReturnType<typeof planTextReplacements>) {
  let cursor = 0
  const parts: string[] = []
  for (let i = ranges.length - 1; i >= 0; i--) {
    const range = ranges[i]!
    parts.push(text.slice(cursor, range.at), range.text)
    cursor = range.end
  }
  parts.push(text.slice(cursor))
  return parts.join('')
}

export function patchTool(load: Load, edit: HarnessTool): HarnessTool {
  const editSchema = schema(
    {
      oldText: { type: 'string', minLength: 1 },
      newText: { type: 'string' },
    },
    ['oldText', 'newText'],
  )
  return builtinFileTool('file-patch', {
    name: 'file_patch',
    effect: 'write',
    description:
      'Apply a batch of unique, non-overlapping literal replacements against the original file_read revision. All edits commit in one version-checked write.',
    inputSchema: schema(
      {
        path: pathSchema,
        revision: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        edits: { type: 'array', minItems: 1, maxItems: 32, items: editSchema },
      },
      ['path', 'revision', 'edits'],
    ),
    async execute(args, context) {
      let replacement: JsonObject
      try {
        fields(args, ['path', 'revision', 'edits'])
        const path = pathValue(args.path)
        if (!Array.isArray(args.edits) || !args.edits.length || args.edits.length > 32)
          throw new ToolArgumentError('Choose between 1 and 32 edits')
        context.signal.throwIfAborted()
        const source = await load(path, context)
        const edits = args.edits.map((item) => {
          if (!item || Array.isArray(item) || typeof item !== 'object') throw new Error('Invalid replacement')
          fields(item, ['oldText', 'newText'])
          if (typeof item.oldText !== 'string' || !item.oldText.length || typeof item.newText !== 'string')
            throw new Error('Invalid replacement text')
          return { oldText: item.oldText, newText: item.newText }
        })
        if (args.revision !== source.revision)
          throw patchMismatch(source.text, edits[0]!.oldText, 0, source.revision, 'revision-conflict')
        const ranges = planTextReplacements(source.text, edits, source.revision)
        replacement = { path, revision: source.revision, text: applyTextReplacements(source.text, ranges) }
      } catch (error) {
        if (error instanceof ToolNotExecutedError) throw error
        throw new ToolNotExecutedError(error instanceof Error ? error.message : 'Cannot apply patch')
      }
      // The authoritative writer rechecks the version and preserves uncertain-effect semantics.
      return edit.execute(replacement, context)
    },
  })
}
