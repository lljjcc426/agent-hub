import { createHash } from 'node:crypto'
import type { EventInput, ExecutionJournal, JsonObject, ResultDurability, RunStore } from '../contracts/index.js'

export function stableId(...parts: (string | number)[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

/** Persist the result and its public receipt together. In-memory fallback is scoped to one invocation. */
export function executionLog(
  store: RunStore,
  principal: string,
  runId: string,
  onFailure: (error: Error) => void,
) {
  const journal: ExecutionJournal | undefined = store.journal?.(principal, runId)
  const durability: ResultDurability = journal ? journal.durability ?? 'unspecified' : 'invocation'
  const records = new Map<string, JsonObject>()
  function commit(key: string, value: JsonObject, event?: EventInput) {
    try {
      if (journal) journal.put(key, value, event)
      else {
        if (event) store.append(principal, runId, event)
        records.set(key, value)
      }
    } catch (cause) {
      const error = new Error('Could not persist run checkpoint: ' + (event?.type ?? key), { cause })
      onFailure(error)
      throw error
    }
  }
  return {
    durability,
    read: (key: string) => (journal ? journal.read(key) : records.get(key)),
    sealTask: (id: string, seen: ReadonlySet<string>) => journal?.sealTask(id, seen) ?? true,
    commands: () => journal?.commands() ?? [],
    commit,
  }
}

export type ExecutionLog = ReturnType<typeof executionLog>
