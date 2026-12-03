interface Session {
  isCurrent(): boolean
  close(): Promise<void>
}
interface Entry<T extends Session> {
  revision: string
  stop: AbortController
  ready: Promise<T>
  session?: T
}

/** A host chooses the lifetime and credential partition. Concurrent callers share only initialization. */
export class McpSessionPool<T extends Session> {
  private readonly entries = new Map<string, Entry<T>>()
  private readonly retiring = new Set<Promise<void>>()
  private closed = false

  async get(
    id: string,
    revision: string,
    open: (lifetime: AbortSignal) => Promise<T>,
    signal: AbortSignal,
  ): Promise<T> {
    signal.throwIfAborted()
    if (this.closed) throw Error('MCP session pool closed')
    let entry = this.entries.get(id)
    if (!entry || entry.revision !== revision || (entry.session && !entry.session.isCurrent())) {
      if (entry) void this.remove(id)
      const stop = new AbortController()
      const ready = open(stop.signal)
      const created: Entry<T> = { revision, stop, ready }
      this.entries.set(id, created)
      ready.then(
        (session) => {
          created.session = session
        },
        () => {
          if (this.entries.get(id) === created) this.entries.delete(id)
        },
      )
      entry = created
    }
    const ready = entry.ready
    let abort!: () => void
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason)
    })
    signal.addEventListener('abort', abort, { once: true })
    try {
      signal.throwIfAborted()
      const session = await Promise.race([ready, cancelled])
      signal.throwIfAborted()
      if (this.entries.get(id) !== entry || !session.isCurrent())
        throw Error('MCP binding changed during discovery')
      return session
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }

  remove(id: string, expected?: T): Promise<void> {
    const entry = this.entries.get(id)
    if (!entry || (expected && expected !== entry.session)) return Promise.resolve()
    this.entries.delete(id)
    entry.stop.abort()
    const done = entry.ready.then((s) => s.close()).catch(() => {})
    this.retiring.add(done)
    void done.finally(() => this.retiring.delete(done))
    return done
  }

  async close() {
    this.closed = true
    for (const id of this.entries.keys()) void this.remove(id)
    await Promise.all([...this.retiring])
  }
}
