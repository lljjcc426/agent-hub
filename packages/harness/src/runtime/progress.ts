import type { JsonObject, ToolCall } from '../contracts/index.js'
import { stableId } from './journal.js'
import { parseArgs } from './registry.js'

export interface ToolReceipt { content: string; outcome?: string; checkFailure?: boolean }

interface Failure { count: number; name: string; path?: string }

/** One task's recent, repeatable failures. Rebuild in transcript order, including parallel reads. */
export class TaskProgress {
  private failures = new Map<string, Failure>()
  private pending?: string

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
      const anchor = edits?.[Number(diagnostic.editIndex)]?.oldText
      if (typeof args.path !== 'string' || typeof anchor !== 'string') return
      path = args.path
      key = stableId(call.name, path, diagnostic.revision, String(diagnostic.reason), anchor)
    } else {
      key = stableId(call.name, error.error)
    }
    const failure = this.failures.get(key) ?? { count: 0, name: call.name, path }
    failure.count++
    this.failures.delete(key)
    this.failures.set(key, failure)
    if (this.failures.size > 32) this.failures.delete(this.failures.keys().next().value!)
    if (failure.count % 6 === 0) this.pending = key
    if (failure.count % 3) return
    const strategy = path === undefined
      ? 'Compare the arguments with the tool schema and the error. Change the conflicting fields or use a different granted tool.'
      : 'This anchor keeps failing on the same file revision. Read the surrounding lines and include a distinguishing line, or choose another granted edit method.'
    return { count: failure.count, reason: path === undefined ? 'repeated-tool-error' : 'repeated-edit',
      message: 'The same failure has occurred ' + failure.count + ' times. ' + strategy }
  }
}

