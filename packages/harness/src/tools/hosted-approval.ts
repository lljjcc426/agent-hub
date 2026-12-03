import { ToolNotExecutedError } from '../contracts/errors.js'

export type ApprovalClaim<R> =
  | { state: 'resolved'; result: R | Promise<R> }
  | { state: 'pending'; id: string; result: R }
  | { state: 'approved'; id: string }

/** The host atomically claims its durable decision, resolves the current actor, and stores the outcome. */
export interface HostedApproval<R> {
  claim(): ApprovalClaim<R>
  pending(id: string): boolean
  execute(id: string): Promise<R>
  complete(id: string, result: R): void
  notExecuted(id: string): void
  uncertain(id: string): void
}

export class HostedApprovalGate {
  private readonly waiters = new Map<string, Set<() => void>>()

  decide(id: string) {
    for (const wake of this.waiters.get(id) ?? []) wake()
  }

  private async wait(id: string, pending: () => boolean, signal: AbortSignal) {
    signal.throwIfAborted()
    const waiters = this.waiters.get(id) ?? new Set()
    let wake!: () => void
    const event = new Promise<void>((resolve) => {
      wake = resolve
    })
    waiters.add(wake)
    this.waiters.set(id, waiters)
    signal.addEventListener('abort', wake, { once: true })
    try {
      // A decision may have committed between claim and listener registration.
      if (pending()) await event
      signal.throwIfAborted()
    } finally {
      signal.removeEventListener('abort', wake)
      waiters.delete(wake)
      if (!waiters.size) this.waiters.delete(id)
    }
  }

  async run<R>(host: HostedApproval<R>, signal?: AbortSignal): Promise<R> {
    while (true) {
      signal?.throwIfAborted()
      const decision = host.claim()
      if (decision.state === 'resolved') return decision.result
      if (decision.state === 'pending') {
        if (!signal) return decision.result
        await this.wait(decision.id, () => host.pending(decision.id), signal)
        continue
      }
      if (signal?.aborted) {
        host.notExecuted(decision.id)
        signal.throwIfAborted()
      }
      try {
        const value = await host.execute(decision.id)
        host.complete(decision.id, value)
        return value
      } catch (error) {
        if (error instanceof ToolNotExecutedError) host.notExecuted(decision.id)
        else host.uncertain(decision.id)
        throw error
      }
    }
  }
}
