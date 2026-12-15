import { randomUUID } from 'node:crypto'
import { ToolNotExecutedError } from '#roppo-harness'

export type SystemPermission = 'accessibility' | 'screenRecording' | 'desktopDriver' |
  'documents' | 'downloads' | 'desktopFolder' | 'fullDisk'
export type PermissionContext = {
  conversationId: string
  runId: string
  agentId?: string
  signal: AbortSignal
  check: () => void
}
type Waiter = {
  agentId?: string
  probe: () => Promise<boolean>
  finish: (error?: unknown) => void
  check: () => void
}
type Request = {
  id: string
  conversationId: string
  runId: string
  kind: SystemPermission
  waiters: Set<Waiter>
  expiresAt: number
  opened: boolean
  opening?: Promise<void>
  timer?: NodeJS.Timeout
  polling?: Promise<void>
}

// The OS owns the grant. These in-memory requests coordinate live operations only.
// A stale card, restarted process or unrelated conversation cannot resume an operation.
export class SystemPermissionRequests {
  private readonly declined = new Map<string,Set<SystemPermission>>()
  private readonly requests = new Map<string, Request>()
  constructor(
    private readonly changed: (conversationId: string) => void,
    private readonly guide: (kind: SystemPermission, check: () => void) => Promise<void>,
    private readonly timeoutMs = 180_000,
    private readonly intervalMs = 1600,
  ) {}

  waiting(runId:string,agentId:string) {
    return [...this.requests.values()].some(r=>r.runId===runId && [...r.waiters].some(w=>w.agentId===agentId))
  }

  close(runId:string) {
    this.declined.delete(runId)
    for (const r of this.requests.values()) if (r.runId===runId)
      for (const waiter of r.waiters) waiter.finish(new ToolNotExecutedError('The requesting task has ended.'))
  }

  cards(conversationId: string) {
    return [...this.requests.values()].filter(r=>r.conversationId===conversationId).map(r=>({
      id:r.id, runId:r.runId, kind:r.kind, count:r.waiters.size, opened:r.opened, expiresAt:r.expiresAt,
    }))
  }

  private decline(request:Request, reason:string) {
    const denied = this.declined.get(request.runId) ?? new Set<SystemPermission>()
    this.declined.set(request.runId,denied.add(request.kind))
    for (const waiter of request.waiters) waiter.finish(new ToolNotExecutedError(reason))
  }

  async wait(ctx: PermissionContext, kind: SystemPermission, probe: Waiter['probe']) {
    ctx.signal.throwIfAborted()
    ctx.check()
    if (this.declined.get(ctx.runId)?.has(kind))
      throw new ToolNotExecutedError('System access was declined for this turn. Continue without this capability.')
    let entry = [...this.requests.values()].find(r=>r.runId===ctx.runId &&
      r.conversationId===ctx.conversationId && r.kind===kind)
    if (!entry) {
      entry = {id:randomUUID(),conversationId:ctx.conversationId,runId:ctx.runId,kind,
        expiresAt:Date.now()+this.timeoutMs,opened:false,waiters:new Set()}
      this.requests.set(entry.id,entry)
    }
    const request = entry
    await new Promise<void>((resolve,reject)=>{
      const abort = () => finish(ctx.signal.reason)
      const timer = setTimeout(()=>this.decline(request,
        'System permission timed out. Do not retry until access changes.'), Math.max(0,request.expiresAt-Date.now()))
      const finish = (error?: unknown) => {
        if (!request.waiters.delete(waiter)) return
        clearTimeout(timer)
        ctx.signal.removeEventListener('abort',abort)
        if (!request.waiters.size) {
          clearTimeout(request.timer)
          this.requests.delete(request.id)
        }
        this.changed(ctx.conversationId)
        if (error !== undefined) reject(error)
        else resolve()
      }
      const waiter: Waiter = {agentId:ctx.agentId,probe,finish,check:ctx.check}
      request.waiters.add(waiter)
      ctx.signal.addEventListener('abort',abort,{once:true})
      this.changed(ctx.conversationId)
    })
    ctx.signal.throwIfAborted()
    ctx.check()
  }

  private poll(request: Request) {
    if (request.polling) return request.polling
    clearTimeout(request.timer)
    request.polling = Promise.all([...request.waiters].map(async waiter=>{
      try {
        waiter.check()
        if (await waiter.probe() && request.waiters.has(waiter)) {
          if (Date.now()>=request.expiresAt) return this.decline(request,'System permission request expired.')
          waiter.check()
          waiter.finish()
        }
      } catch (error) { waiter.finish(error) }
    })).then(()=>{}).finally(()=>{
      request.polling = undefined
      if (request.opened && request.waiters.size)
        request.timer = setTimeout(()=>void this.poll(request), this.intervalMs)
    })
    return request.polling
  }

  async respond(conversationId:string, id:string, action:'open'|'check'|'deny', authorize:()=>void) {
    const request = this.requests.get(id)
    if (!request || request.conversationId!==conversationId) return {state:'expired'}
    authorize()
    if (Date.now()>=request.expiresAt) {
      this.decline(request,'System permission request expired.')
      return {state:'expired'}
    }
    if (action==='deny') {
      this.decline(request,'User declined system access. Do not request it again for this operation.')
      return {state:'declined'}
    }
    const check = () => {
      authorize()
      for (const waiter of request.waiters) {
        try { waiter.check() } catch (error) { waiter.finish(error) }
      }
      if (!request.waiters.size) throw new Error('System permission request expired')
    }
    if (action==='open') {
      check()
      request.opening ??= this.guide(request.kind, check).then(()=>{
        if (!request.waiters.size) return
        request.opened=true
        this.changed(conversationId)
      }).finally(()=>{request.opening=undefined})
      await request.opening
    }
    await this.poll(request)
    return {state:request.waiters.size ? 'waiting' : 'closed'}
  }
}
