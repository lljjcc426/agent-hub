import { lineSpan } from './text-location.js'
import { createHash } from 'node:crypto'
import { builtinFileTool } from '../contracts/file-operation.js'
import type { HarnessTool, JsonObject, ToolContext } from '../contracts/index.js'

export const maxFileBytes = 256 * 1024
export const maxSnapshotBytes = 1024 * 1024
const projectDotfiles = new Set(['.github', '.gitignore', '.gitattributes', '.editorconfig', '.dockerignore'])
export const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
export const integerSchema = { type: 'integer', minimum: 0 }
export const pathSchema = { type: 'string', minLength: 1, maxLength: 4096 }

export function validSegment(value: string): boolean {
  return (
    value.length > 0 &&
    (!value.startsWith('.') || projectDotfiles.has(value)) &&
    value.toLowerCase() !== 'node_modules' &&
    !/[\\:\x00-\x1f]/u.test(value)
  )
}

export function pathValue(value: unknown): string {
  if (typeof value !== 'string' || value.length > 4096 || !value.split('/').every(validSegment)) {
    throw new Error('Choose a visible relative workspace path')
  }
  return value
}

export function directoryValue(value: unknown): string {
  return value === undefined || value === '' || value === '.' || value === './' ? '' : pathValue(value)
}

export function integer(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error('Invalid page bounds')
  }
  return value
}

export function fields(args: JsonObject, names: string[]) {
  if (Object.keys(args).some((name) => !names.includes(name))) throw new Error('Unknown tool argument')
}

export function schema(properties: JsonObject, required: string[]): JsonObject {
  return { type: 'object', properties, required, additionalProperties: false }
}

export interface FileVersion {
  text: string
  revision: string
}
export function readTool(load: (path: string, context: ToolContext) => Promise<FileVersion>): HarnessTool {
  return builtinFileTool('page-read', {
    name: 'file_read',
    effect: 'read',
    description:
      'Read a UTF-8 file and its SHA-256 revision. Use startLine (1-based) and lineCount after a search, or offset and limit in Unicode characters. Optional revision pins either read.',
    inputSchema: schema(
      { path: pathSchema, offset: integerSchema, startLine: { type: 'integer', minimum: 1 }, lineCount: { type: 'integer', minimum: 1, maximum: 1000 }, revision: { type: 'string', pattern: '^[a-f0-9]{64}$' }, limit: { type: 'integer', minimum: 1, maximum: 8000 } },
      ['path'],
    ),
    async execute(args, context): Promise<JsonObject> {
      const { signal } = context
      fields(args, ['path', 'offset', 'limit', 'startLine', 'lineCount', 'revision'])
      const path = pathValue(args.path)
      const offset = integer(args.offset, 0, 0, Number.MAX_SAFE_INTEGER)
      const limit = integer(args.limit, 4000, 1, 8000)
      signal.throwIfAborted()
      const file = await load(path, context)
      signal.throwIfAborted()
      if (args.revision !== undefined && args.revision !== file.revision)
        throw new Error('revision_conflict: Repeat the search or read the current revision.')
      if (args.startLine !== undefined || args.lineCount !== undefined) {
        if (args.offset !== undefined) throw new Error('Use startLine or offset, not both.')
        const startLine = integer(args.startLine, 1, 1, Number.MAX_SAFE_INTEGER)
        const count = integer(args.lineCount, 40, 1, 1000)
        const { start, end } = lineSpan(file.text, startLine, count)
        const startOffset = Array.from(file.text.slice(0, start)).length
        const text = Array.from(file.text.slice(start, end)).slice(0, limit).join('')
        const last = start + text.length
        return { path, revision: file.revision, text, startLine, offset: startOffset,
          nextLine: last === end && last < file.text.length ? startLine + count : null,
          nextOffset: last < file.text.length ? startOffset + Array.from(text).length : null }
      }
      const chars = Array.from(file.text)
      const end = Math.min(chars.length, offset + limit)
      return {
        path,
        revision: file.revision,
        text: chars.slice(offset, end).join(''),
        nextOffset: end < chars.length ? end : null,
      }
    },
  })
}

export function textVersion(text: unknown): FileVersion {
  if (
    typeof text !== 'string' ||
    text.includes('\0') ||
    /[\uD800-\uDFFF]/u.test(text) ||
    Buffer.byteLength(text) > maxFileBytes
  )
    throw new Error('Expected a UTF-8 text file of at most 256 KiB')
  return { revision: digest(text), text }
}
