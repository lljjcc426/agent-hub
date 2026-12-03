import type { JsonObject } from '../contracts/index.js'
import { ToolNotExecutedError } from '../contracts/errors.js'

// KMP counts overlapping occurrences in linear time even in highly repetitive files.
// The longest observed prefix also locates the divergence when the full anchor is absent.
function locate(source: string, anchor: string) {
  if (!anchor) return { count: 0, first: [], longest: 0, start: 0 }
  const prefix = new Uint32Array(anchor.length)
  for (let i = 1, j = 0; i < anchor.length; i++) {
    while (j && anchor[i] !== anchor[j]) j = prefix[j - 1]!
    if (anchor[i] === anchor[j]) j++
    prefix[i] = j
  }
  const first: number[] = []
  let count = 0, longest = 0, start = 0
  for (let i = 0, j = 0; i < source.length; i++) {
    while (j && source[i] !== anchor[j]) j = prefix[j - 1]!
    if (source[i] === anchor[j]) j++
    if (j > longest) { longest = j; start = i + 1 - j }
    if (j === anchor.length) {
      if (first.length < 2) first.push(i + 1 - j)
      count++
      j = prefix[j - 1]!
    }
  }
  return { count, first, longest, start }
}

function excerptAt(source: string, at: number): JsonObject {
  let start = Math.max(0, at - 180), end = Math.min(source.length, at + 240)
  // Prefer whole lines, while retaining a bounded window inside unusually long lines.
  const lineStart = source.indexOf('\n', start), lineEnd = source.lastIndexOf('\n', end - 1)
  if (start && lineStart >= start && lineStart < at) start = lineStart + 1
  if (end < source.length && lineEnd >= at) end = lineEnd + 1
  if (start && /[\uDC00-\uDFFF]/u.test(source[start]!)) start--
  if (end < source.length && /[\uDC00-\uDFFF]/u.test(source[end]!)) end++
  const before = source.slice(0, start)
  return { line: before.split('\n').length, focusLine: source.slice(0, at).split('\n').length, offset: Array.from(before).length, focusOffset: Array.from(source.slice(0, at)).length, text: source.slice(start, end) }
}

export function patchMismatch(source: string, oldText: string, index: number, revision: string, reason: 'match-count' | 'overlap' | 'revision-conflict' = 'match-count', left = 0, right = source.length) {
  const selected = source.slice(left, right)
  const match = locate(selected, oldText)
  let locations = match.first
  let basis = 'exact matches'
  if (!match.count) {
    const observed = oldText.slice(0, match.longest)
    if (observed.trim().length >= 4) {
      basis = 'end of the longest matching prefix'
      locations = [match.start + match.longest]
    } else {
      const lines = [...new Set(oldText.split('\n').map(line => line.trim()).filter(Boolean))]
      const candidate = lines.sort((a, b) => b.length - a.length).slice(0, 16)
        .map(line => selected.indexOf(line)).find(position => position >= 0)
      basis = candidate === undefined ? 'file start; no anchor located' : 'matching source line'
      locations = [candidate ?? 0]
    }
  }
  const hint = reason === 'overlap' ? 'Replacements overlap. Combine them into one edit.'
    : reason === 'revision-conflict' ? 'Revision conflict. Read the current version before retrying.'
    : 'Exactly one match is required; set startLine/endLine to select an occurrence.'
  return new ToolNotExecutedError(
    hint + ' Edit ' + (index + 1) + ': oldText matched ' + match.count + ' times. ' +
    'Copy a short unique span from the current source into oldText and build newText from that span.',
    { reason, editIndex: index, matchCount: match.count, revision, basis, excerpts: locations.map(at => excerptAt(source, left + at)) },
  )
}
