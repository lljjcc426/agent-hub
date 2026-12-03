import type { JsonObject, ToolCall } from '../contracts/index.js'
import { stableId } from './journal.js'
import { excerpt, parseArgs } from './registry.js'

export interface ToolReceipt { content: string; outcome?: string; checkFailure?: boolean }

interface Failure { count: number; name: string; path?: string }

/** One task's recent, repeatable failures. Rebuild in transcript order, including parallel reads. */
export class TaskProgress {
  private failures = new Map<string, Failure>()
  private searches = new Map<string, { revision: string; count: number }>()
  private previews = new Map<string, number>()
  private pending?: string

  observeReportPreviews(content: string) {
    const reports = JSON.parse(content)
    if (!Array.isArray(reports)) return
    for (const report of reports) {
      if (report?.status !== 'completed' || report.truncated !== true || typeof report.taskId !== 'string' ||
          !Number.isSafeInteger(report.nextOffset)) continue
      this.previews.set(report.taskId, report.nextOffset)
      if (this.previews.size > 32) this.previews.delete(this.previews.keys().next().value!)
    }
  }

  relatedReview(matches: (id: string) => boolean) {
    for (const [id, offset] of this.previews) if (matches(id)) return { id, offset }
  }

  observeSearch(call: ToolCall, page: JsonObject) {
    const args = parseArgs(call)
    if (Number(args.offset ?? 0) !== 0 || !Array.isArray(page.matches)) return
    const directory = args.directory === '.' || args.directory === './' ? '' : args.directory ?? ''
    const paths = Array.isArray(args.paths) ? [...new Set(args.paths)].sort() : []
    const key = stableId(call.name, JSON.stringify([args.query, args.regex === true, directory, paths]))
    const previous = this.searches.get(key)
    this.searches.delete(key)
    const revision = page.searchedRevision
    if (typeof revision !== 'string' || page.nextOffset !== null || page.matches.length) return
    const count = previous?.revision === revision ? previous.count + 1 : 1
    this.searches.set(key, { revision, count })
    if (this.searches.size > 32) this.searches.delete(this.searches.keys().next().value!)
    if (count % 2) return
    const scope = excerpt(JSON.stringify({ directory: directory || '.', ...(paths.length ? { paths } : {}) }), 200)
    return { count, reason: 'repeated-empty-search', message: 'This content search returned zero hits ' + count +
      ' times on the same readable file revisions in ' + scope + '. For a filename, list paths by name if available. ' +
      'For source text, try another symbol or read a relevant file.' }
  }

  takeAlternative() {
    const name = this.pending && this.failures.get(this.pending)?.name
    this.pending = undefined
    return name
  }

  observe(call: ToolCall, receipt: ToolReceipt, editsFiles: boolean) {
    if (receipt.outcome === 'tool.completed') {
      if (!this.failures.size) return
      const path = editsFiles ? parseArgs(call).path : undefined
      for (const [key, failure] of this.failures)
        if ((failure.path === undefined && failure.name === call.name) ||
            (typeof path === 'string' && failure.path === path)) this.failures.delete(key)
      return
    }
    if (!receipt.checkFailure) return
    const error = JSON.parse(receipt.content) as JsonObject
    if (typeof error.error !== 'string') return
    const diagnostic = error.diagnostic as JsonObject | undefined
    let path: string | undefined, key: string
    if (editsFiles && typeof diagnostic?.revision === 'string') {
      const args = parseArgs(call), edits = args.edits as JsonObject[] | undefined
      const edit = edits?.[Number(diagnostic.editIndex)]
      const anchor = edit?.oldText
      if (typeof args.path !== 'string' || typeof anchor !== 'string') return
      path = args.path
      key = stableId(call.name, path, diagnostic.revision, String(diagnostic.reason), anchor,
        JSON.stringify([edit?.startLine ?? null, edit?.endLine ?? null]))
    } else {
      key = stableId(call.name, error.error)
    }
    const failure = this.failures.get(key) ?? { count: 0, name: call.name, path }
    failure.count++
    this.failures.delete(key)
    this.failures.set(key, failure)
    if (this.failures.size > 32) this.failures.delete(this.failures.keys().next().value!)
    const hasRanges = Array.isArray(diagnostic?.candidateRanges) && diagnostic.candidateRanges.length > 0
    if (failure.count % 6 === 0 && !hasRanges) this.pending = key
    if (failure.count % 3) return
    const strategy = path === undefined
      ? 'Compare the arguments with the tool schema and the error. Change the conflicting fields or use a different granted tool.'
      : hasRanges ? 'On the same file revision, select the intended candidate range for the failed edit or expand its anchor. The batch is still unapplied.'
      : 'This anchor keeps failing on the same file revision. Read the surrounding lines and include a distinguishing line, or choose another granted edit method.'
    return { count: failure.count, reason: path === undefined ? 'repeated-tool-error' : 'repeated-edit',
      message: 'The same failure has occurred ' + failure.count + ' times. ' + strategy }
  }
}
