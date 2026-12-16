import { maxResultBytes, type HarnessTool, type JsonObject, type ToolContext } from '../contracts/index.js'
import { matchesGlob } from 'node:path'
import { createHash } from 'node:crypto'
import { hitContext, lineSpan, searchMatcher } from './text-location.js'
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

export function withFileGlob(list: HarnessTool): HarnessTool {
  return {
    ...list, description: list.description + ' Set glob for recursive file paths relative to directory.',
    inputSchema: { ...list.inputSchema, properties: { ...(list.inputSchema.properties as JsonObject),
      glob: { type: 'string', minLength: 1, maxLength: 200 } } },
    async execute(args, context) {
      if (args.glob === undefined) return list.execute(args, context)
      fields(args, ['directory', 'glob', 'offset', 'limit'])
      const root = directoryValue(args.directory)
      const offset = integer(args.offset, 0, 0, Number.MAX_SAFE_INTEGER), limit = integer(args.limit, 50, 1, 100)
      const glob = args.glob
      if (typeof glob !== 'string' || !glob || glob.length > 200) throw new Error('Choose a filename glob of 1–200 characters')
      let found = 0
      const files: string[] = []
      for await (const path of directoryFiles(list, root, context)) {
        if (!matchesGlob(root ? path.slice(root.length + 1) : path, glob) || found++ < offset) continue
        if (files.length === limit) return { files, nextOffset: offset + files.length }
        files.push(path)
      }
      return { files, nextOffset: null }
    },
  }
}

const within = (path: string, directory: string) => !directory || path === directory || path.startsWith(directory + '/')

interface Candidate { path: string; exact: boolean; file?: FileVersion }
async function* scopedFiles(load: Load, list: HarnessTool | undefined, snapshot: readonly string[] | undefined,
  selected: string[], directory: string, context: ToolContext): AsyncGenerator<Candidate> {
  if (snapshot) {
    for (const scope of selected) if (!snapshot.some(path => within(path, scope)))
      throw new Error('File outside the assistant snapshot')
    const ordered = selected.length ? new Set(selected.flatMap(scope => snapshot.filter(path => within(path, scope)))) : snapshot
    for (const path of ordered) if (within(path, directory)) yield { path, exact: true }
    return
  }
  if (!list && !selected.length) throw new ToolArgumentError('Choose the files to search')
  const seen = new Set<string>(), traversed: string[] = []
  for (const scope of selected.length ? selected : [directory]) {
    // Intersect two subtrees before accessing either one. Disjoint inputs produce an empty page.
    const path = within(scope, directory) ? scope : within(directory, scope) ? directory : undefined
    if (path === undefined || seen.has(path) || traversed.some(parent => within(path, parent))) continue
    if (selected.length && path) {
      let file: FileVersion | undefined
      try { file = await load(path, context) }
      catch (error) {
        context.signal.throwIfAborted()
        if (!list) throw error
        try { await list.execute({ directory: path, limit: 1 }, context) }
        catch { context.signal.throwIfAborted(); throw error } // Explicit unreadable or missing file.
      }
      if (file) { seen.add(path); yield { path, exact: true, file }; continue }
    }
    if (!list) throw new Error('This mount requires explicit file paths')
    traversed.push(path)
    for await (const child of directoryFiles(list, path, context)) {
      if (seen.has(child)) continue
      seen.add(child)
      if (seen.size > 10_000) throw new Error('Search exceeds 10,000 files. Choose a narrower directory.')
      yield { path: child, exact: false }
    }
  }
}

export function searchTool(load: Load, { list, snapshotPaths }: SearchScope = {}): HarnessTool {
  const properties: JsonObject = {
    paths: { type: 'array', items: pathSchema, maxItems: 24 },
    regex: { type: 'boolean' }, contextLines: { type: 'integer', minimum: 0, maximum: 3 },
    query: { type: 'string', minLength: 1, maxLength: 1024 },
    offset: { type: 'integer', minimum: 0 },
    limit: { type: 'integer', minimum: 1, maximum: 100 },
  }
  if (list || snapshotPaths) properties.directory = { type: 'string', maxLength: 4096 }
  const scopeHint = snapshotPaths
    ? 'Omit paths to search all assigned files. Hits are grouped by file.'
    : list
      ? 'Paths may be files or subdirectories. Directory narrows that selection. Defaults to the project root.'
      : 'Set paths to the files to search.'
  return builtinFileTool('content-search', {
    name: 'file_search',
    effect: 'read',
    description: 'Find text (regex=true for RE2, contextLines=0–3). Returns matching lines with file revision, snippet and nextOffset. ' + scopeHint,
    inputSchema: schema(properties, list || snapshotPaths ? ['query'] : ['paths', 'query']),
    async execute(args, context) {
      const { signal } = context
      fields(args, Object.keys(properties))
      const { paths, query } = args
      if (typeof query !== 'string' || !query.length || query.length > 1024 || /[\r\n]/u.test(query))
        throw new ToolArgumentError('Choose a non-empty single-line query')
      if (paths !== undefined && (!Array.isArray(paths) || paths.length > 24))
        throw new ToolArgumentError('Choose a non-empty single-line query and 1–24 files')
      const root = directoryValue(args.directory)
      const match = searchMatcher(query, args.regex === true)
      const radius = integer(args.contextLines, 0, 0, 3)
      const selected = Array.isArray(paths) ? [...new Set(paths.map(path => directoryValue(path)))] : []
      const candidates = scopedFiles(load, list, snapshotPaths?.(), selected, root, context)
      const offset = integer(args.offset, 0, 0, Number.MAX_SAFE_INTEGER),
        limit = integer(args.limit, 25, 1, 100)
      const matches: JsonObject[] = []
      // The runtime compares empty first pages. Reuse revisions already read by this scan.
      const fingerprint = offset === 0 ? createHash('sha256') : undefined
      let found = 0, emitted = 0, bytes = 0, exactBytes = 0, skipped = 0
      const skippedPaths: string[] = []
      // Reserve even a maximal cursor and skipped count so diagnostics discovered late
      // can never cause the dispatcher to replace a valid page with a generic preview.
      let pageBytes = Buffer.byteLength(JSON.stringify({
        matches: [], nextOffset: Number.MAX_SAFE_INTEGER, unreadableFiles: 10_000,
      }))
      const response = (nextOffset: number | null): JsonObject => {
        const page: JsonObject = { matches, nextOffset }
        if (fingerprint && !found && nextOffset === null)
          page.searchedRevision = fingerprint.digest('hex')
        if (skipped) {
          page.unreadableFiles = skipped
          page.unreadableExamples = skippedPaths
          while (skippedPaths.length && Buffer.byteLength(JSON.stringify(page)) > maxResultBytes) skippedPaths.pop()
          if (!skippedPaths.length) delete page.unreadableExamples
        }
        return page
      }
      for await (const candidate of candidates) {
        signal.throwIfAborted()
        const { path, exact } = candidate
        let file: FileVersion
        try {
          file = candidate.file ?? await load(path, context)
        } catch (error) {
          signal.throwIfAborted()
          if (exact) throw error
          // Directory listings can include binary, oversized, or concurrently removed files.
          skipped++
          if (!found) fingerprint?.update(JSON.stringify([path, null]))
          if (skippedPaths.length < 3) skippedPaths.push(path)
          continue
        }
        signal.throwIfAborted()
        if (!found) fingerprint?.update(JSON.stringify([path, file.revision]))
        const size = Buffer.byteLength(file.text)
        bytes += size
        if (exact && (exactBytes += size) > maxSnapshotBytes) throw new Error('Select at most 1 MiB of files per search')
        if (bytes > 32 * maxSnapshotBytes) throw new Error('Search exceeds 32 MiB. Choose a narrower directory.')
        let line = 0
        const hits: JsonObject[] = []
        const lines = file.text.split('\n')
        for (const raw of lines) {
          line++
          const index = match(raw)
          if (index < 0 || found++ < offset) continue
          if (emitted === limit) return response(offset + emitted)
          // Bound returned snippets even when the file is a single long line.
          const snippet = Array.from(raw.slice(index, index + 400)).slice(0, 200).join('')
          const hit = { line, snippet, ...hitContext(lines, line - 1, radius) }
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
  })
}

export function planTextReplacements(
  text: string,
  edits: readonly { oldText: string; newText: string; startLine?: number; endLine?: number }[],
  revision?: string,
) {
  // Diagnose the complete batch against the same source before any mutation.
  const issues: ToolNotExecutedError[] = []
  const ranges = edits.flatMap(({ oldText, newText, startLine, endLine }, index) => {
    let left = 0, right = text.length
    if (startLine !== undefined || endLine !== undefined) {
      if (!revision || !Number.isSafeInteger(startLine) || startLine! < 1 ||
          !Number.isSafeInteger(endLine ?? startLine) || (endLine ?? startLine)! < startLine!)
        throw new Error('invalid_range: Set startLine and optional inclusive endLine on a pinned revision.')
      const span = lineSpan(text, startLine!, (endLine ?? startLine)! - startLine! + 1)
      left = span.start
      right = span.end
    }
    const at = text.indexOf(oldText, left), again = at < 0 ? -1 : text.indexOf(oldText, at + 1)
    if (!oldText || at < 0 || at + oldText.length > right || (again >= 0 && again + oldText.length <= right)) {
      if (oldText && revision !== undefined) {
        issues.push(patchMismatch(text, oldText, index, revision, 'match-count', left, right))
        return []
      }
      throw new Error('Each oldText must match exactly once')
    }
    return [{ at, end: at + oldText.length, text: newText, index }]
  }).sort((left, right) => left.at - right.at)

  let rightmost = ranges[0]
  for (const range of ranges.slice(1)) {
    if (range.at < rightmost!.end) {
      if (revision === undefined) throw new Error('Replacements overlap in the original file')
      issues.push(patchMismatch(text, edits[range.index]!.oldText, range.index, revision, 'overlap'))
    }
    if (range.end > rightmost!.end) rightmost = range
  }
  const first=issues[0]
  if (first) {
    if (issues.length===1) throw first
    const conflicts=issues.map(({details})=>({
      editIndex:details!.editIndex!,reason:details!.reason!,matchCount:details!.matchCount!,
      ...(details!.candidateRanges ? {candidateRanges:details!.candidateRanges}:{}),
    }))
    throw new ToolNotExecutedError(first.message+' No changes applied. Check all conflicts.', {...first.details,conflicts})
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
      startLine: { type: 'integer', minimum: 1 }, endLine: { type: 'integer', minimum: 1 },
      oldText: { type: 'string', minLength: 1 },
      newText: { type: 'string' },
    },
    ['oldText', 'newText'],
  )
  return builtinFileTool('file-patch', {
    name: 'file_patch',
    effect: 'write',
    description:
      'Apply a batch of unique, non-overlapping literal replacements against the original file_read revision. Use startLine/endLine (inclusive) to select one occurrence.',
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
          fields(item, ['oldText', 'newText', 'startLine', 'endLine'])
          if (typeof item.oldText !== 'string' || !item.oldText.length || typeof item.newText !== 'string')
            throw new Error('Invalid replacement text')
          return { oldText: item.oldText, newText: item.newText, startLine: item.startLine as number | undefined, endLine: item.endLine as number | undefined }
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
