import type { ToolContext, WorkspaceFiles } from '../contracts/index.js'
import { InFlight } from './in-flight.js'
import { pathValue } from './file-tools.js'

type Capture = (paths: readonly string[], signal: AbortSignal) => Promise<WorkspaceFiles>

/** One instance per local workspace. Custom adapters can authorize reads per task. */
export function shareLocalSnapshots(capture: Capture) {
  const pending = new InFlight<WorkspaceFiles>()

  return async (files: readonly string[], context: ToolContext): Promise<WorkspaceFiles> => {
    const { principal, runId, taskId, operationId, grantDigest, signal } = context
    signal.throwIfAborted()
    if (files.length > 24) throw new Error('Too many files for one assistant snapshot')
    const paths = [...new Set(files.map(pathValue))]
    if (!paths.length || taskId === runId) return capture(paths, signal)

    // Sibling tasks from one delegation have the same operation ID. Never retain a
    // completed result: a later delegation or retry must see current filesystem data.
    const key = JSON.stringify([principal, runId, operationId, grantDigest, [...paths].sort()])
    const snapshot = await pending.read(key, signal, shared => capture(paths, shared))
    const copy: WorkspaceFiles = Object.create(null)
    for (const path of paths) {
      const file = snapshot[path]
      copy[path] = file ? { ...file } : null
    }
    return copy
  }
}
