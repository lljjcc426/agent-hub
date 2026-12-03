import type { Json } from '../contracts/index.js'
import { ToolNotExecutedError } from '../contracts/errors.js'

export interface ConnectorReceipt {
  id: string
  fingerprint: string
  state: 'running' | 'complete' | 'uncertain'
  result?: Json
  reason?: string
}

export interface ConnectorReceiptStore<R extends ConnectorReceipt> {
  /** Atomically insert the running row or return the record another caller already claimed. */
  claim(row: R): R | undefined
  put(row: R): void
}

/** The host owns storage and visibility. An operation ID can be submitted at most once. */
export class ConnectorReceipts<R extends ConnectorReceipt> {
  private readonly pending = new Map<string, { fingerprint: string; promise: Promise<R> }>()

  constructor(private readonly store: ConnectorReceiptStore<R>) {}

  /** The host invokes recovery once it has ownership of the departed execution process. */
  recover(rows: Iterable<R>) {
    for (const row of rows)
      if (row.state === 'running') {
        this.store.put({
          ...row,
          state: 'uncertain',
          reason: 'The process stopped before a result was confirmed.',
        })
      }
  }

  run(row: R, execute: () => Promise<Json>): Promise<R> {
    const active = this.pending.get(row.id)
    const saved = active ? undefined : this.store.claim(row)
    const fingerprint = active?.fingerprint ?? saved?.fingerprint
    if (fingerprint !== undefined && fingerprint !== row.fingerprint)
      throw new ToolNotExecutedError(
        'Tool requestId was reused with different content or connection configuration',
      )
    if (active) return active.promise
    if (saved) return Promise.resolve(saved)

    // Publish the in-flight entry before invoking any adapter, including synchronous failures.
    const promise = Promise.resolve()
      .then(execute)
      .then(
        (result): R => ({ ...row, state: 'complete', result }),
        (error): R =>
          error instanceof ToolNotExecutedError
            ? { ...row, state: 'complete', reason: 'The operation was not dispatched.' }
            : {
                ...row,
                state: 'uncertain',
                reason: 'No confirmed tool result. Inspect the destination before issuing another request.',
              },
      )
      .then((completed) => {
        this.store.put(completed)
        return completed
      })
      .finally(() => this.pending.delete(row.id))
    this.pending.set(row.id, { fingerprint: row.fingerprint, promise })
    return promise
  }
}
