import type { RunCommand } from '../contracts/index.js'

/** Only durable commands are polled. Stop propagates to a subtree, messages target one task. */
export class TaskControls {
  private active = new Map<string, AbortController>()
  private rows: RunCommand[] = []
  private timer?: ReturnType<typeof setInterval>
  constructor(
    private readonly fetch: () => RunCommand[],
    private readonly fault: (cause: unknown) => void,
  ) {}
  readonly refresh = () => {
    try {
      this.rows = this.fetch()
      for (const row of this.rows)
        if (row.action === 'stop') this.active.get(row.taskId)?.abort(new Error(row.text))
    } catch (error) {
      this.fault(error)
    }
  }
  attach(id: string, parent: AbortSignal) {
    const local = new AbortController()
    this.active.set(id, local)
    if (!this.timer) this.timer = setInterval(this.refresh, 150).unref()
    this.refresh()
    return AbortSignal.any([parent, local.signal])
  }
  messages(id: string, consumed: Set<string>) {
    this.refresh()
    return this.rows.filter((c) => c.taskId === id && c.action === 'message' && !consumed.has(c.id))
  }
  abort(id: string) {
    this.active.get(id)?.abort(new Error('Parent task closed'))
  }
  detach(id: string) {
    this.active.delete(id)
  }
  close() {
    clearInterval(this.timer)
    this.active.clear()
  }
}
