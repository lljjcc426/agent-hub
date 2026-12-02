import type { HarnessTool, JsonObject, ToolContext } from '../contracts/index.js'
import { ToolNotExecutedError } from '../contracts/errors.js'
import {
  fields,
  integer,
  maxSnapshotBytes,
  pathSchema,
  pathValue,
  schema,
  type FileVersion,
} from './file-tools.js'

type Load = (path: string, context: ToolContext) => Promise<FileVersion>

/** Search the exact UTF-8 files selected by the caller, without traversing unrelated directories. */
export function searchTool(load: Load): HarnessTool {
  return {
    name: 'file_search',
    effect: 'read',
    description:
      'Search for a literal string on individual lines of the listed files. Returns one match per line, with file revision and one-based line number.',
    inputSchema: schema(
      {
        paths: { type: 'array', items: pathSchema, minItems: 1, maxItems: 24 },
        query: { type: 'string', minLength: 1, maxLength: 1024 },
        offset: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      ['paths', 'query'],
    ),
    async execute(args, context) {
      const { signal } = context
      fields(args, ['paths', 'query', 'offset', 'limit'])
      const { paths, query } = args
      if (
        !Array.isArray(paths) ||
        !paths.length ||
        paths.length > 24 ||
        typeof query !== 'string' ||
        !query.length ||
        query.length > 1024 ||
        /[\r\n]/u.test(query)
      )
        throw new Error('Choose a non-empty single-line query and 1–24 files')
      const offset = integer(args.offset, 0, 0, Number.MAX_SAFE_INTEGER),
        limit = integer(args.limit, 25, 1, 100)
      const matches: JsonObject[] = []
      let found = 0,
        bytes = 0
      for (const path of new Set(paths.map(pathValue))) {
        signal.throwIfAborted()
        const file = await load(path, context)
        bytes += Buffer.byteLength(file.text)
        if (bytes > maxSnapshotBytes) throw new Error('Select at most 1 MiB of files per search')
        let line = 0
        for (const raw of file.text.split('\n')) {
          line++
          const index = raw.indexOf(query)
          if (index < 0 || found++ < offset) continue
          if (matches.length === limit) return { matches, nextOffset: offset + limit }
          // Bound returned snippets even when the file is a single long line.
          matches.push({
            path,
            revision: file.revision,
            line,
            snippet: Array.from(raw.slice(index)).slice(0, 200).join(''),
          })
        }
      }
      signal.throwIfAborted()
      return { matches, nextOffset: null }
    },
  }
}

export function patchTool(load: Load, edit: HarnessTool): HarnessTool {
  const editSchema = schema(
    {
      oldText: { type: 'string', minLength: 1 },
      newText: { type: 'string' },
    },
    ['oldText', 'newText'],
  )
  return {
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
          throw new Error('Choose between 1 and 32 edits')
        context.signal.throwIfAborted()
        const source = await load(path, context)
        if (args.revision !== source.revision) throw new Error('Revision conflict. Read the current version.')
        const ranges = args.edits
          .map((item) => {
            if (!item || Array.isArray(item) || typeof item !== 'object')
              throw new Error('Invalid replacement')
            fields(item, ['oldText', 'newText'])
            if (typeof item.oldText !== 'string' || !item.oldText.length || typeof item.newText !== 'string')
              throw new Error('Invalid replacement text')
            const start = source.text.indexOf(item.oldText)
            if (start < 0 || source.text.indexOf(item.oldText, start + 1) >= 0)
              throw new Error('Each oldText must match exactly once')
            return { start, end: start + item.oldText.length, text: item.newText }
          })
          .sort((a, b) => a.start - b.start)
        let cursor = 0
        const parts: string[] = []
        for (const range of ranges) {
          if (range.start < cursor) throw new Error('Replacements overlap')
          parts.push(source.text.slice(cursor, range.start), range.text)
          cursor = range.end
        }
        parts.push(source.text.slice(cursor))
        replacement = { path, revision: source.revision, text: parts.join('') }
      } catch (error) {
        throw new ToolNotExecutedError(error instanceof Error ? error.message : 'Cannot apply patch')
      }
      // The authoritative writer rechecks the version and preserves uncertain-effect semantics.
      return edit.execute(replacement, context)
    },
  }
}
