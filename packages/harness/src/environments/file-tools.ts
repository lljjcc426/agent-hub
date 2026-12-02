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
      'Read a UTF-8 file and its SHA-256 revision. Offset and limit count Unicode code points. Continue from nextOffset.',
    inputSchema: schema(
      { path: pathSchema, offset: integerSchema, limit: { type: 'integer', minimum: 1, maximum: 8000 } },
      ['path'],
    ),
    async execute(args, context) {
      const { signal } = context
      fields(args, ['path', 'offset', 'limit'])
      const path = pathValue(args.path)
      const offset = integer(args.offset, 0, 0, Number.MAX_SAFE_INTEGER)
      const limit = integer(args.limit, 4000, 1, 8000)
      signal.throwIfAborted()
      const file = await load(path, context)
      signal.throwIfAborted()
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
