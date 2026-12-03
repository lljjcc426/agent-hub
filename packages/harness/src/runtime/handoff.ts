import type { JsonObject, ToolDefinition } from '../contracts/index.js'
import { excerpt, maxResultBytes } from './registry.js'

const maxReportPageCharacters = 2048

export const reportReader: ToolDefinition = {
  name: 'task_result',
  description: 'Read a child or assigned upstream report. Direct parents can read cited originals with section=evidence. Text offsets count Unicode characters; use the reported length to seek, or nextOffset to continue.',
  inputSchema: {
    type: 'object', required: ['id'], additionalProperties: false,
    properties: {
      id: { type: 'string', pattern: '^[0-9a-f]{64}$' },
      offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      limit: { type: 'integer', minimum: 1, maximum: maxReportPageCharacters },
      section: { enum: ['text', 'artifacts', 'evidence'] },
    },
  },
}

const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))

/** Page original report text by Unicode code point. Negative offsets count back from its end. */
export function readReportText(text: string, from: number, limit: number) {
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(limit) || limit < 1)
    throw new Error('Expected an integer report offset and positive page limit')
  // Plain BMP text (including Chinese) can be sliced without copying the whole report into an array.
  const chars = /[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(text) ? Array.from(text) : text
  const characters = chars.length
  const offset = from < 0 ? Math.max(0, characters + from) : from
  if (offset > characters) throw new Error('Text offset beyond the end')
  const end = offset + Math.min(limit, maxReportPageCharacters, characters - offset)
  const page = chars.slice(offset, end)
  return { text: typeof page === 'string' ? page : page.join(''), characters, offset,
    nextOffset: end < characters ? end : null }
}

/** Present short reports unchanged; keep every large report addressable, even in a full batch. */
export function handoffs(reports: JsonObject[], batchBytes = maxResultBytes): JsonObject[] {
  // A small batch costs less than carrying another tool schema across the remaining model rounds.
  if (jsonBytes(reports) <= Math.min(batchBytes, 3072)) return reports
  const perReport = Math.min(768, Math.floor((batchBytes - 2) / Math.max(1, reports.length)) - 1)
  return reports.map(report => {
    if (jsonBytes(report) <= perReport) return report
    const page = readReportText(String(report.output ?? report.error ?? ''), 0, 320)
    const chars = Array.from(page.text)
    const receipt: JsonObject = { taskId: report.taskId!, status: report.status!, truncated: true,
      receipt: 'task.' + report.status, preview: '', characters: page.characters, nextOffset: 0 }
    if (Array.isArray(report.artifacts)) receipt.artifactCount = report.artifacts.length
    let lo = 0, hi = chars.length
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      if (jsonBytes({ ...receipt, preview: chars.slice(0, mid).join(''), nextOffset: mid }) <= perReport) lo = mid
      else hi = mid - 1
    }
    receipt.preview = chars.slice(0, lo).join('')
    receipt.nextOffset = lo === page.characters ? null : lo
    // Keep immediately usable proposal IDs when they fit. Detailed metadata stays in the journal.
    if (Array.isArray(report.artifacts)) {
      const refs = []
      for (const item of report.artifacts as JsonObject[]) {
        const ref = { id: item.id!, path: item.path! }
        if (jsonBytes({ ...receipt, artifacts: [...refs, ref] }) > perReport) break
        refs.push(ref)
      }
      if (refs.length) receipt.artifacts = refs
    }
    return receipt
  })
}

/** Original bounded synchronous delivery, also used for session-history compatibility. */
export function inlineDelegation(reports: JsonObject[]): JsonObject[] {
  const size = Math.floor((maxResultBytes - reports.length - 2) / reports.length)
  return reports.map(report => jsonBytes(report) <= size ? report : {
    taskId: report.taskId!, status: report.status!, truncated: true,
    preview: excerpt(String(report.output ?? report.error), Math.floor(size / 6) - 64),
    receipt: 'task.' + report.status,
  })
}

/** Pages come from the authoritative report, never from a truncated receipt. */
export function reportPage(report: JsonObject, args: JsonObject): JsonObject {
  const offset = Number(args.offset ?? 0), limit = Number(args.limit ?? maxReportPageCharacters)
  const header = { taskId: report.taskId!, status: report.status! }
  if (args.section === 'artifacts') {
    const all = (report.artifacts ?? []) as JsonObject[]
    if (offset > all.length) throw new Error('Artifact offset beyond the end')
    const artifacts: JsonObject[] = []
    for (const item of all.slice(offset, offset + limit)) {
      if (jsonBytes({ ...header, artifacts: [...artifacts, item], nextOffset: all.length }) > maxResultBytes) break
      artifacts.push(item)
    }
    const end = offset + artifacts.length
    if (end === offset && end < all.length) throw new Error('Artifact metadata exceeds the result size limit')
    return { ...header, artifacts, nextOffset: end < all.length ? end : null }
  }
  const field = report.status === 'completed' ? 'output' : 'error'
  const page = readReportText(String(report[field] ?? ''), offset, limit)
  return { ...header, [field]: page.text, nextOffset: page.nextOffset }
}
