import { createHash } from 'node:crypto'
import type { Json, JsonObject, ToolDefinition } from '../contracts/index.js'

export const readToolResult: ToolDefinition = {
  name: 'tool_result',
  description: 'Read original JSON from a retained tool result. Offsets count Unicode characters.',
  inputSchema: {
    type: 'object',
    required: ['ref'],
    additionalProperties: false,
    properties: {
      ref: { type: 'string', pattern: '^[a-f0-9]{64}$' },
      offset: { type: 'integer', minimum: 0 },
      limit: { type: 'integer', minimum: 1, maximum: 2048 },
    },
  },
}
export function serializeResult(value: Json): string {
  const raw = JSON.stringify(value, (_key, item: unknown) => {
    if (
      item === undefined ||
      ['function', 'symbol', 'bigint'].includes(typeof item) ||
      (typeof item === 'number' && !Number.isFinite(item))
    )
      throw new Error('Tool returned a non-JSON value')
    return item
  })
  if (typeof raw !== 'string') throw new Error('Tool returned a non-JSON value')
  return raw
}
export function resultMetadata(raw: string) {
  return { bytes: Buffer.byteLength(raw), sha256: createHash('sha256').update(raw).digest('hex') }
}
export function originalPage(raw: string, args: JsonObject) {
  const chars = Array.from(raw),
    offset = Number(args.offset ?? 0)
  if (offset > chars.length) throw new Error('Offset exceeds original length ' + chars.length)
  const end = Math.min(chars.length, offset + Number(args.limit ?? 1024))
  return { text: chars.slice(offset, end).join(''), offset, nextOffset: end < chars.length ? end : null }
}
