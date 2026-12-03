/** Join already-running work. No batching delay, completed-result cache, or cross-owner singleton. */
export class InFlight<T> {
  private readonly pending = new Map<string, { controller: AbortController; result: Promise<T>; readers: number }>()

  async read(key: string, signal: AbortSignal, compute: (signal: AbortSignal) => Promise<T>): Promise<T> {
    signal.throwIfAborted()
    let work = this.pending.get(key)
    if (!work) {
      const controller = new AbortController()
      const created = { controller, readers: 0, result: compute(controller.signal) }
      this.pending.set(key, created)
      const discard = () => { if (this.pending.get(key) === created) this.pending.delete(key) }
      created.result.then(discard, discard)
      work = created
    }
    work.readers++
    let onAbort!: () => void
    try {
      const result = await new Promise<T>((resolve, reject) => {
        onAbort = () => reject(signal.reason)
        signal.addEventListener('abort', onAbort, { once: true })
        work.result.then(resolve, reject)
      })
      signal.throwIfAborted()
      return result
    } finally {
      signal.removeEventListener('abort', onAbort)
      if (--work.readers === 0 && this.pending.get(key) === work) {
        this.pending.delete(key)
        work.controller.abort()
      }
    }
  }
}
