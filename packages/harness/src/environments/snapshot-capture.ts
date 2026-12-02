import type { ToolContext, WorkspaceFiles } from '../contracts/index.js'
import { pathValue } from './file-tools.js'

type Capture = (paths: readonly string[], signal: AbortSignal) => Promise<WorkspaceFiles>

/** One instance per local workspace. Custom adapters can authorize reads per task. */
export function shareLocalSnapshots(capture: Capture) {
  interface Pending {
    controller: AbortController
    result: Promise<WorkspaceFiles>
    waiters: number
  }
  const pending = new Map<string, Pending>()

  return async (files: readonly string[], context: ToolContext): Promise<WorkspaceFiles> => {
    const { principal, runId, taskId, operationId, grantDigest, signal } = context
    signal.throwIfAborted()
    if (files.length > 24) throw new Error('Too many files for one assistant snapshot')
    const paths = [...new Set(files.map(pathValue))]
    if (!paths.length || taskId === runId) return capture(paths, signal)

    // Sibling tasks from one delegation have the same operation ID. Never retain a
    // completed result: a later delegation or retry must see current filesystem data.
    const key = JSON.stringify([principal, runId, operationId, grantDigest, [...paths].sort()])
    let group = pending.get(key)
    if (!group) {
      const controller = new AbortController()
      const result = capture(paths, controller.signal)
      const created = { controller, result, waiters: 0 }
      group = created
      pending.set(key, created)
      const discard = () => {
        if (pending.get(key) === created) pending.delete(key)
      }
      result.then(discard, discard)
    }

    const reading = group
    reading.waiters++
    let onAbort: () => void
    try {
      const snapshot = await new Promise<WorkspaceFiles>((resolve, reject) => {
        onAbort = () => reject(signal.reason)
        signal.addEventListener('abort', onAbort, { once: true })
        reading.result.then(resolve, reject)
      })
      signal.throwIfAborted()
      // File text and revisions are immutable strings. Preserve the caller's order
      // and give every caller its own mutable record, as required by WorkspaceFiles.
      const copy: WorkspaceFiles = Object.create(null)
      for (const path of paths) {
        const file = snapshot[path]
        copy[path] = file ? { ...file } : null
      }
      return copy
    } finally {
      signal.removeEventListener('abort', onAbort!)
      if (--reading.waiters === 0 && pending.get(key) === reading) {
        pending.delete(key)
        reading.controller.abort()
      }
    }
  }
}
