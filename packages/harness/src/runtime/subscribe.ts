import { setTimeout as delay } from 'node:timers/promises'
import { wireEvent, type EventEnvelope } from '../contracts/protocol.js'
import type { RunStore } from '../contracts/index.js'

/** Resume with the sequence of the last processed event. Terminal events are committed with final state. */
export async function* subscribeRun(
  store: RunStore,
  principal: string,
  runId: string,
  options: { after?: number; signal?: AbortSignal; pollMs?: number } = {},
): AsyncGenerator<EventEnvelope> {
  let after = options.after ?? 0
  const pollMs = options.pollMs ?? 100
  if (
    !Number.isSafeInteger(after) ||
    after < 0 ||
    !Number.isSafeInteger(pollMs) ||
    pollMs < 1 ||
    pollMs > 60_000
  )
    throw new Error('Invalid event cursor or polling interval')
  for (;;) {
    options.signal?.throwIfAborted()
    const page = store.events(principal, runId, after, 100)
    if (page.length) {
      for (const event of page) {
        options.signal?.throwIfAborted()
        if (event.sequence <= after) throw new Error('Event cursor did not advance')
        after = event.sequence
        yield wireEvent(runId, event)
      }
      continue
    }
    // Re-read status after yielding the page: a slow consumer may have requested a retry.
    const run = store.get(principal, runId)
    if (!run) throw new Error('Run not found')
    if (run.status !== 'running') {
      if (!store.events(principal, runId, after, 1).length) return
      continue
    }
    await delay(pollMs, undefined, { signal: options.signal })
  }
}
