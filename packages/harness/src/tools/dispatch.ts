import { AsyncLocalStorage } from 'node:async_hooks'

interface WaitingCall {
  shared: boolean
  start(): void
  reject(reason: unknown): void
}

/** FIFO admission. Consecutive shared calls may overlap, and an exclusive call runs alone. */
export class ToolDispatch {
  private active = 0
  private exclusive = false
  private readonly waiting: WaitingCall[] = []

  private readonly abortQueued = () => {
    for (const entry of this.waiting.splice(0)) entry.reject(this.signal?.reason)
  }

  constructor(private readonly signal?: AbortSignal, private readonly concurrency = 32) {
    if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new RangeError('Invalid tool concurrency')
  }

  run<T>(shared: boolean, work: () => T | Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.signal?.throwIfAborted()
      const start = async () => {
        // Defer actual work so synchronous callers can abort before dispatch.
        await Promise.resolve()
        try {
          this.signal?.throwIfAborted()
          resolve(await work())
        } catch (error) {
          reject(error)
        } finally {
          this.active--
          this.exclusive = false
          this.admit()
        }
      }
      // Queued work must keep the submitting task's signal and resource provenance when another task releases it.
      this.waiting.push({ shared, start: AsyncLocalStorage.bind(start), reject })
      this.signal?.addEventListener('abort', this.abortQueued, { once: true })
      this.admit()
    })
  }

  private admit() {
    while (!this.exclusive && this.active < this.concurrency) {
      const next = this.waiting[0]
      if (!next || (!next.shared && this.active > 0)) break
      this.waiting.shift()
      this.active++
      this.exclusive = !next.shared
      next.start()
    }
    if (!this.waiting.length) this.signal?.removeEventListener('abort', this.abortQueued)
  }
}
