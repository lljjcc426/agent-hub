import type { JsonObject } from '../contracts/index.js'

interface Coverage {
  ranges: [number, number][]
  end?: number
}

/** Evidence from pages actually delivered to one task, partitioned by path and exact content hash. */
export class FileReadCoverage {
  private readonly files = new Map<string, Coverage>()

  observe(argumentsJson: string, content: string) {
    const page = JSON.parse(content)
    // A truncated result or a tool error grants no coverage. Only the serialized,
    // model-visible result is counted, including when it is replayed from SQLite.
    if (
      !page ||
      typeof page !== 'object' ||
      typeof page.path !== 'string' ||
      typeof page.revision !== 'string' ||
      typeof page.text !== 'string'
    )
      return
    const args = JSON.parse(argumentsJson) as JsonObject
    if (page.path !== args.path) return
    const start = args.startLine !== undefined || args.lineCount !== undefined ? page.offset : args.offset ?? 0
    if (typeof start !== 'number' || !Number.isSafeInteger(start) || start < 0) return
    const end = start + Array.from(page.text).length
    if (!Number.isSafeInteger(end) || (page.nextOffset !== null && page.nextOffset !== end)) return
    if (end === start && start !== 0) return // Empty page requested past EOF cannot locate the true EOF.
    const key = JSON.stringify([page.path, page.revision])
    const entry = this.files.get(key) ?? { ranges: [] }
    const ranges: [number, number][] = []
    for (const range of [...entry.ranges, [start, end] as [number, number]].sort((a, b) => a[0] - b[0])) {
      const previous = ranges.at(-1)
      if (previous && previous[1] >= range[0]) previous[1] = Math.max(previous[1], range[1])
      else ranges.push(range)
    }
    entry.ranges = ranges
    if (page.nextOffset === null) entry.end = end
    this.files.set(key, entry)
  }

  requireWholeFile(args: JsonObject) {
    if (args.revision === 'new') return
    const entry = this.files.get(JSON.stringify([args.path, args.revision]))
    const first = entry?.ranges[0]
    if (first && first[0] === 0 && entry?.end === first[1]) return
    const offset = first?.[0] === 0 ? first[1] : 0
    throw new Error(
      'Whole-file replacement requires reading this entire revision. Continue file_read at offset ' +
        offset +
        ', or use file_patch for a local change if available.',
    )
  }
}
