import { AsyncLocalStorage } from 'node:async_hooks'
import type { ChildProcess } from 'node:child_process'
import { channel } from 'node:diagnostics_channel'
import { GithubReader } from '../../../src/github-read.ts'

type Entry = { phase: string; atMs: number; name?: string; code?: string; status?: number }
type Trace = { start: number; events: Entry[]; open: boolean }
const local = new AsyncLocalStorage<Trace>()
const names = new Set([
  'Error',
  'TypeError',
  'AbortError',
  'TimeoutError',
  'SocketError',
  'ConnectTimeoutError',
  'HeadersTimeoutError',
  'BodyTimeoutError',
  'AggregateError',
])
const codes =
  /^(?:UND_ERR_[A-Z_]{1,45}|E(?:CONNRESET|CONNREFUSED|HOSTUNREACH|PIPE|TIMEDOUT|NETUNREACH|NOTFOUND|AI_AGAIN)|ABORT_ERR|ERR_TLS_CERT_ALTNAME_INVALID|unavailable|auth_required|access_denied|rate_limited|not_found|cli_unavailable|conflict|invalid_request)$/
function errorClass(e: unknown) {
  if (!e || typeof e !== 'object') return {}
  const { name, code, httpStatus } = e as { name?: string; code?: string; httpStatus?: number }
  return {
    ...(name && names.has(name) && { name }),
    ...(typeof code === 'string' && codes.test(code) && { code }),
    ...(typeof httpStatus === 'number' && httpStatus >= 100 && httpStatus < 600 && { status: httpStatus }),
  }
}
function record(trace: Trace | undefined, phase: string, fields: Partial<Entry> = {}) {
  if (trace?.open && trace.events.length < 64)
    trace.events.push({ phase, atMs: Number((performance.now() - trace.start).toFixed(2)), ...fields })
}
/** Opt-in benchmark-only observer. Never copies request/response headers, bodies, arguments, error messages, URLs or token values. */
export function openReadProbe() {
  const nativeFetch = globalThis.fetch,
    cleanups: (() => void)[] = []
  const origins = new WeakMap<object, Trace>()
  const subscribe = (name: string, fn: (m: any) => void) => {
    const bus = channel(name)
    bus.subscribe(fn)
    cleanups.push(() => {
      bus.unsubscribe(fn)
    })
  }
  const nativeSchedule = GithubReader.prototype.schedule
  GithubReader.prototype.schedule = function<T>(token: string | undefined, signal: AbortSignal | undefined, work: () => Promise<T>) {
    const trace = local.getStore()
    record(trace, 'dispatch_queued')
    return nativeSchedule.call(this, token, signal, () => {
      record(trace, 'dispatch_started')
      return work()
    }) as Promise<T>
  }
  cleanups.push(() => { GithubReader.prototype.schedule = nativeSchedule })
  globalThis.fetch = async (...args) => {
    const trace = local.getStore()
    record(trace, 'fetch_begin')
    try {
      const result = await nativeFetch(...args)
      record(trace, 'fetch_headers', { status: result.status })
      return result
    } catch (error) {
      record(trace, 'fetch_error', errorClass(error))
      if (error instanceof Error && error.cause) record(trace, 'fetch_cause', errorClass(error.cause))
      throw error
    }
  }
  subscribe(
    'tracing:child_process.spawn:start',
    ({ process: proc, options }: { process: ChildProcess; options: { file?: string } }) => {
      const trace = local.getStore()
      if (!trace || options.file !== 'gh') return
      record(trace, 'credential_cli_begin')
      proc.once('close', (code) => record(trace, code === 0 ? 'credential_cli_ok' : 'credential_cli_failed'))
    },
  )
  subscribe('undici:request:create', ({ request }) => {
    const trace = local.getStore()
    if (trace) {
      origins.set(request, trace)
      record(trace, 'transport_request_created')
    }
  })
  subscribe('undici:request:headers', ({ request, response }) =>
    record(origins.get(request), 'transport_headers', { status: response.statusCode }),
  )
  subscribe('undici:request:trailers', ({ request }) =>
    record(origins.get(request), 'transport_body_complete'),
  )
  subscribe('undici:request:error', ({ request, error }) =>
    record(origins.get(request), 'transport_error', errorClass(error)),
  )
  subscribe('undici:client:connectError', ({ error }) =>
    record(local.getStore(), 'transport_connect_error', errorClass(error)),
  )
  return {
    async observe<T>(read: () => Promise<T>) {
      const trace: Trace = { start: performance.now(), events: [], open: true }
      const result = await local.run(trace, read)
      trace.open = false
      return { result, events: trace.events }
    },
    failure(error: unknown) {
      record(local.getStore(), 'adapter_error', errorClass(error))
    },
    close() {
      for (const clean of cleanups) clean()
      globalThis.fetch = nativeFetch
    },
  }
}
