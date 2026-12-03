import { structuredPatch } from 'diff'
import type { JsonObject, WorkspaceFile } from '../contracts/index.js'
import { maxResultBytes } from './registry.js'

export class ProposalOffsetError extends RangeError {
  constructor(readonly maxOffset: number) {
    super('invalid_offset: Use an offset from 0 to ' + maxOffset + ' for this file.')
  }
}

/** The full stored proposal remains the only value used for apply_artifact. */
export function reviewProposal(file: JsonObject, args: JsonObject, original: () => WorkspaceFile | null | undefined): JsonObject {
  const chars = Array.from(String(file.text))
  const identity = { id: file.id!, path: file.path!, baseRevision: file.baseRevision!, revision: file.revision! }
  if (args.view === 'hunks' || args.view === 'change' || (!args.view && args.offset === undefined && args.limit === undefined)) {
    const base = file.baseRevision === 'new' ? { text: '', revision: 'new' } : original()
    if (base && base.revision === file.baseRevision) {
      const patch = structuredPatch('', '', base.text, String(file.text), '', '', { context: 1, maxEditLength: 1024 })
      if (patch && (args.view === 'hunks' || patch.hunks.length > 1)) {
        const offset = Number(args.offset ?? 0), limit = Math.min(Number(args.limit ?? 4), 8)
        if (offset > patch.hunks.length) throw new ProposalOffsetError(patch.hunks.length)
        const hunks = patch.hunks.slice(offset, offset + limit).map(hunk => {
          const { oldStart, oldLines, newStart, newLines, lines } = hunk
          const head = lines.slice(0, 8)
          const preview = head.map(line => Array.from(line).slice(0, 150).join(''))
          return { oldStart, oldLines, newStart, newLines, lines: preview,
            ...(lines.length > head.length || preview.some((line, i) => line !== head[i]) ? { truncated: true } : {}) }
        })
        // Escape-heavy text can grow sixfold in JSON. Return fewer whole hunks before
        // the dispatcher would replace the page with a generic, unpageable preview.
        while (hunks.length > 1 && Buffer.byteLength(JSON.stringify({ ...identity, hunks, totalHunks: patch.hunks.length,
          nextOffset: patch.hunks.length })) > maxResultBytes) hunks.pop()
        return { ...identity, hunks, totalHunks: patch.hunks.length,
          nextOffset: offset + hunks.length < patch.hunks.length ? offset + hunks.length : null }
      }
    }
    if (args.view === 'hunks') return { ...identity, error: 'diff_unavailable', hint: 'Use view=file to page the proposed text.' }
  }
  if (!args.view && args.offset === undefined && args.limit === undefined
      && Buffer.byteLength(JSON.stringify(file)) <= maxResultBytes) return file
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
