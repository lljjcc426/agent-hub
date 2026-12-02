import type { JsonObject, WorkspaceFile } from '../contracts/index.js'
import { maxResultBytes } from './registry.js'

export class ProposalOffsetError extends RangeError {
  constructor(readonly maxOffset: number) {
    super('invalid_offset: Use an offset from 0 to ' + maxOffset + ' for this file.')
  }
}

/** The full stored proposal remains the only value used for apply_artifact. */
export function reviewProposal(file: JsonObject, args: JsonObject, original: () => WorkspaceFile | null | undefined): JsonObject {
  if (!args.view && args.offset === undefined && args.limit === undefined
      && Buffer.byteLength(JSON.stringify(file)) <= maxResultBytes) return file
  const chars = Array.from(String(file.text))
  const identity = { id: file.id!, path: file.path!, baseRevision: file.baseRevision!, revision: file.revision! }
  if (args.view !== 'file' && args.offset === undefined && args.limit === undefined) {
    const base = file.baseRevision === 'new' ? null : original()
    if (file.baseRevision === 'new' || (base && base.revision === file.baseRevision)) {
      const old = Array.from(base?.text ?? '')
      let start = 0, end = chars.length, beforeEnd = old.length
      while (start < end && start < beforeEnd && chars[start] === old[start]) start++
      while (end > start && beforeEnd > start && chars[end - 1] === old[beforeEnd - 1]) {
        end--
        beforeEnd--
      }
      const before = old.slice(start, Math.min(beforeEnd, start + 240)).join('')
      const after = chars.slice(start, Math.min(end, start + 240)).join('')
      const leadingContext = chars.slice(Math.max(0, start - 60), start).join('')
      const trailingContext = chars.slice(end, end + 60).join('')
      return { ...identity, change: { start, oldLength: beforeEnd - start, newLength: end - start, before, after,
        leadingContext, trailingContext },
        previewTruncated: beforeEnd - start > 240 || end - start > 240 }
    }
  }
  const offset = Number(args.offset ?? 0), limit = Number(args.limit ?? 1600)
  if (offset > chars.length) throw new ProposalOffsetError(chars.length)
  const end = Math.min(chars.length, offset + limit)
  return { ...identity, text: chars.slice(offset, end).join(''), offset, nextOffset: end < chars.length ? end : null }
}
