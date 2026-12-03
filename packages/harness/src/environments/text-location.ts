import type { JsonObject } from '../contracts/index.js'
import { RE2JS } from 're2js'

/** UTF-16 boundaries for exact slicing. Only model-facing offsets count code points. */
export function lineSpan(text: string, first: number, count: number) {
  let start = 0
  for (let line = 1; line < first && start < text.length; line++) {
    const newline = text.indexOf('\n', start)
    start = newline === -1 ? text.length : newline + 1
  }
  let end = start
  for (let line = 0; line < count && end < text.length; line++) {
    const newline = text.indexOf('\n', end)
    end = newline === -1 ? text.length : newline + 1
  }
  return { start, end }
}

export function searchMatcher(query: string, regex = false): (line: string) => number {
  if (!query || query.length > 1024 || /[\r\n]/u.test(query)) throw new Error('Use a single-line query of 1–1024 characters')
  if (!regex) return line => line.indexOf(query)
  try {
    const compiled = RE2JS.compile(query)
    return line => {
      const match = compiled.matcher(line)
      return match.find() ? match.start() : -1
    }
  } catch (error) {
    throw new Error('invalid_regex: ' + String(error instanceof Error ? error.message : error).slice(0, 160))
  }
}

export function hitContext(lines: string[], index: number, radius: number): JsonObject {
  if (!radius) return {}
  const clipped = (line: string) => Array.from(line.slice(0, 320)).slice(0, 160).join('')
  return {
    before: lines.slice(Math.max(0, index - radius), index).map(clipped),
    after: lines.slice(index + 1, index + 1 + radius).map(clipped),
  }
}
