import { setTimeout as delay } from 'node:timers/promises'
import { randomBytes, randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { OAuthClientInformationSchema, OAuthTokensSchema, type OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { InvalidGrantError } from '@modelcontextprotocol/sdk/server/auth/errors.js'
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import { z } from 'zod'
import { atomicPrivateFile } from './managed-config.ts'
import { OnboardingError } from './onboarding.ts'
import type { Store } from './store.ts'
import type { ToolConnection } from './connector-config.ts'
import { kaggleBinding, kaggleCatalog, kaggleEndpoint, kagglePublicRead, kaggleRead, kaggleToken, kaggleTool, type KaggleBinding, type KaggleSetup } from './kaggle-mcp.ts'

export const officeAppKinds = ['linear', 'notion', 'kaggle'] as const
export type OfficeAppKind = typeof officeAppKinds[number]
const apps = {
  linear: { label: 'Linear', url: 'https://mcp.linear.app/mcp', scope: 'read write' },
  notion: { label: 'Notion', url: 'https://mcp.notion.com/mcp', scope: 'default' },
  kaggle: { label: 'Kaggle', url: kaggleEndpoint, scope: 'resources.admin:*' },
}
const application = (kind: OfficeAppKind) => ({ kind, label: apps[kind].label })
const metadata = (kind: OfficeAppKind, redirect: string) => ({
  // Kaggle derives the client ID from this name and rejects the five-character ID "roppo".
  client_name: kind === 'kaggle' ? 'Roppo Kaggle' : 'Roppo', redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'], token_endpoint_auth_method: 'none',
})

const catalogSchema = z.object({
  id: z.string().uuid(), checkedAt: z.number(),
  tools: z.array(z.string().min(1).max(200)).min(1).max(2000),
}).strict()
const oauthGrant = catalogSchema.extend({
  redirect: z.string().url(), client: OAuthClientInformationSchema, tokens: OAuthTokensSchema,
  expiresAt: z.number().optional(), kaggle: kaggleBinding.optional(),
})
const manualGrant = catalogSchema.extend({ kaggle: kaggleBinding, token: kaggleToken.optional() })
const grantSchema = z.union([oauthGrant, manualGrant])
type OAuthGrant = z.infer<typeof oauthGrant>
type Authorization = Omit<OAuthGrant, 'id'> | Omit<z.infer<typeof manualGrant>, 'id'>
type Grant = z.infer<typeof grantSchema>
const savedGrant = z.object({
  id: z.string().uuid(), toolCount: z.number().int().positive(), checkedAt: z.number(), authRequired: z.boolean().optional(),
})
type SavedGrant = z.infer<typeof savedGrant>
type Attempt = {
  state: string; redirect: string; deadline: number; controller: AbortController; authorize: () => void
  stage: 'preparing' | 'authorize' | 'checking' | 'failed'
  url?: string; code?: string; verifier?: string; client?: OAuthGrant['client']; tokens?: OAuthTokens; kaggle?: KaggleBinding
  discovery?: Awaited<ReturnType<NonNullable<OAuthClientProvider['discoveryState']>>>
}
export type OfficeAppView =
  | { status: 'disconnected' }
  | { status: 'preparing' | 'checking' }
  | { status: 'authorize'; url: string }
  | { status: 'failed'; code: string }
  | { status: 'connected' | 'auth_required'; toolCount: number; checkedAt: number
      kaggle?: { method: 'public' | 'oauth' | 'token'; tools: ReturnType<typeof kaggleTool>[] }
    }
export type AppToolGrant = { kind: OfficeAppKind; id: string; config: ToolConnection }

const unavailable = () => new OnboardingError('office_oauth_unavailable', 'office_oauth_unavailable', 409)
const reauthorize = () => new OnboardingError('office_oauth_required', 'office_oauth_required', 401)
const expiration = (tokens: OAuthTokens) => tokens.expires_in === undefined ? undefined : Date.now() + tokens.expires_in * 1000
function isCallback(kind: OfficeAppKind, redirect: string) {
  const u = new URL(redirect)
  return u.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(u.hostname) &&
    !u.search && !u.hash && !u.username && !u.password && u.pathname === '/api/connectors/' + kind + '/callback'
}
function providerUrl(kind: OfficeAppKind, input: string | URL) {
  const url = new URL(input)
  if (url.origin !== new URL(apps[kind].url).origin || url.username || url.password || url.hash) throw unavailable()
  return url
}
// MCP uses POST for reads and writes alike. Never replay an action or an OAuth exchange.
function canRetry(url: URL, init?: RequestInit) {
  if (url.pathname.startsWith('/.well-known/')) return (init?.method ?? 'GET') === 'GET'
  if (url.pathname !== '/mcp' || init?.method !== 'POST' || typeof init.body !== 'string') return false
  const { method, params } = JSON.parse(init.body)
  if (method !== 'tools/call') return method === 'initialize' || method === 'notifications/initialized' || method === 'tools/list'
  return kaggleRead(params.name)
}

async function fetchWithRetry(url: URL, init: RequestInit | undefined, signal: AbortSignal, send: (signal: AbortSignal) => Promise<Response>) {
  if (!canRetry(url, init)) return send(signal)
  for (const wait of [250, 750]) {
    // A stalled socket can use up the entire tool timeout. Limit only the wait for headers.
    const attempt = new AbortController()
    const timer = setTimeout(() => attempt.abort(), 8_000)
    let response: Response | undefined
    try {
      response = await send(AbortSignal.any([signal, attempt.signal]))
    } catch (error) {
      if (signal.aborted || !attempt.signal.aborted && !(error instanceof TypeError)) throw error
    } finally {
      clearTimeout(timer)
    }
    if (response && ![429, 502, 503, 504].includes(response.status)) return response
    const retryAfter = response?.headers.get('retry-after')
    const pause = retryAfter ? Number(retryAfter) * 1000 : response?.status === 429 ? wait * 4 : wait
    // Let the user know about longer limits instead of keeping the connection dialog waiting.
    if (response && (!Number.isFinite(pause) || pause > 3000)) return response
    await response?.body?.cancel()
    await delay(pause, undefined, { signal })
  }
  return send(signal)
}

function providerFetch(kind: OfficeAppKind, signal: AbortSignal, timeoutMs = 15_000, checkAccess?: () => void): FetchLike {
  return (input, init) => {
    const url = providerUrl(kind, input instanceof Request ? input.url : input)
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs), ...(init?.signal ? [init.signal] : [])])
    const send = (requestSignal: AbortSignal) => {
      checkAccess?.()
      return fetch(input, { ...init, redirect: 'error', signal: requestSignal })
    }
    return kind === 'kaggle' ? fetchWithRetry(url, init, deadline, send) : send(deadline)
  }
}
function oauthOptions(kind: OfficeAppKind, signal: AbortSignal) {
  return { serverUrl: apps[kind].url, scope: apps[kind].scope, fetchFn: providerFetch(kind, signal) }
}
function validateTokens(kind: OfficeAppKind, tokens: OAuthTokens) {
  if (tokens.issuer && providerUrl(kind, tokens.issuer).pathname !== '/' ||
    tokens.token_type.toLowerCase() !== 'bearer' || !/^[^\x00-\x20\x7f]{1,16000}$/.test(tokens.access_token)) throw unavailable()
  return tokens
}

async function inspectTools(transport: StreamableHTTPClientTransport, signal: AbortSignal, binding: { kaggle?: KaggleBinding }, authenticated: boolean) {
  const client = new Client({ name: 'Roppo', version: '1' })
  try {
    await client.connect(transport, { signal, timeout: 15_000 })
    const tools = new Set<string>(), cursors = new Set<string>()
    let cursor: string | undefined
    do {
      const page = await client.listTools(cursor ? { cursor } : {}, { signal, timeout: 15_000 })
      for (const tool of page.tools) if (tool.name.length && tool.name.length <= 200 && tool.execution?.taskSupport !== 'required') tools.add(tool.name)
      cursor = page.nextCursor
      if (tools.size > 2000 || cursor && (cursors.size >= 50 || cursors.has(cursor))) throw unavailable()
      if (cursor) cursors.add(cursor)
    } while (cursor)
    const catalog = binding.kaggle ? await kaggleCatalog(client, signal, [...tools], authenticated) : [...tools]
    if (!catalog.length) throw unavailable()
    return catalog
  } finally { await client.close().catch(() => {}) }
}

function kaggleError(error: unknown) {
  if (error instanceof OnboardingError && error.code.startsWith('kaggle_')) return error
  if (error instanceof StreamableHTTPError && error.code === 429)
    return new OnboardingError('kaggle_rate_limited', 'Kaggle 请求过于频繁，请稍后重试。', 429)
  if (error instanceof StreamableHTTPError && (error.code === 401 || error.code === 403) ||
    error instanceof OnboardingError && error.code === 'office_oauth_required')
    return new OnboardingError('kaggle_auth_required', 'Kaggle 拒绝访问，请检查令牌权限或重新授权。')
  return new OnboardingError('kaggle_mcp_unavailable', '无法读取 Kaggle 工具列表，请检查网络后重试。', 502)
}

/** Local grants for official hosted apps. Task tools use the same MCP
 * adapter and approval path as manually configured connections. */
export class OfficeMcp {
  private readonly grants = new Map<OfficeAppKind, Grant>()
  private readonly refreshing = new Map<OfficeAppKind, Promise<Grant>>()
  private readonly shutdown = new AbortController()
  constructor(private readonly stateDir: string, private readonly store: Store, private readonly dropConnection: (id: string) => void = () => {}) {
    for (const kind of officeAppKinds) {
      const saved = this.saved(kind)
      if (!saved) continue
      try {
        const path = this.file(kind, saved.id)
        if (!lstatSync(path).isFile()) continue
        const grant = grantSchema.parse(JSON.parse(readFileSync(path, 'utf8')))
        if (grant.id !== saved.id || (kind === 'kaggle') !== !!grant.kaggle) continue
        if ('tokens' in grant) {
          validateTokens(kind, grant.tokens)
          if (!isCallback(kind, grant.redirect)) continue
        } else if (grant.kaggle && !grant.token) {
          grant.tools = grant.tools.filter(kagglePublicRead)
        }
        this.grants.set(kind, grant)
      } catch { /* A fresh authorization repairs a missing or unreadable grant. */ }
    }
  }

  private saved(kind: OfficeAppKind) {
    return savedGrant.safeParse(this.store.get('office-app-connection', kind)).data
  }
  private requireAuthorization({ kind, id }: AppToolGrant) {
    const saved = this.saved(kind)
    // A late rejection must not invalidate a replacement connection.
    if (saved?.id === id && !saved.authRequired)
      this.store.put('office-app-connection', kind, { ...saved, authRequired: true })
  }
  private file(kind: OfficeAppKind, id: string) { return join(this.stateDir, 'setup', kind + '-oauth-' + id + '.json') }
  private remove(kind: OfficeAppKind, id: string) {
    try { unlinkSync(this.file(kind, id)) } catch { /* A missing authorization record keeps this file inactive. */ }
  }
  private write(kind: OfficeAppKind, input: Authorization & { id: string }) {
    const grant = grantSchema.parse(input)
    const previous = this.saved(kind)
    atomicPrivateFile(this.file(kind, grant.id), JSON.stringify(grant))
    if (previous?.id !== grant.id || previous.checkedAt !== grant.checkedAt) {
      try {
        this.store.put('office-app-connection', kind, { id: grant.id, toolCount: grant.tools.length, checkedAt: grant.checkedAt } satisfies SavedGrant)
      } catch (error) { if (previous?.id !== grant.id) this.remove(kind, grant.id); throw error }
      if (previous && previous.id !== grant.id) this.remove(kind, previous.id)
    }
    this.grants.set(kind, grant)
  }
  inventory() { return officeAppKinds.map(kind => ({ ...application(kind), ...this.status(kind) })) }
  private active(kind: OfficeAppKind, grant: Grant, saved = this.saved(kind)) {
    return saved?.id === grant.id && !saved.authRequired && !this.shutdown.signal.aborted &&
      (!('tokens' in grant) || grant.expiresAt === undefined || grant.expiresAt > Date.now() || !!grant.tokens.refresh_token)
  }
  status(kind: OfficeAppKind): OfficeAppView {
    const saved = this.saved(kind), grant = this.grants.get(kind)
    if (!saved) return { status: 'disconnected' }
    return { status: grant && this.active(kind, grant, saved) ? 'connected' : 'auth_required', toolCount: grant?.tools.length ?? saved.toolCount, checkedAt: saved.checkedAt,
      ...(grant?.kaggle && { kaggle: { method: 'tokens' in grant ? 'oauth' : grant.token ? 'token' : 'public', tools: grant.tools.map(kaggleTool) } }),
    }
  }
  clientRegistration(kind: OfficeAppKind, redirect: string) {
    const grant = this.grants.get(kind)
    return grant && 'client' in grant && grant.redirect === redirect ? grant.client : undefined
  }
  saveAuthorization(kind: OfficeAppKind, authorization: Authorization) {
    this.shutdown.signal.throwIfAborted()
    const previous = this.grants.get(kind)
    this.write(kind, { ...authorization, id: randomUUID() })
    if (previous) this.dropConnection(previous.id)
  }
  disconnect(kind: OfficeAppKind) {
    const previous = this.saved(kind)
    this.store.put('office-app-connection', kind, null)
    this.grants.delete(kind)
    if (previous) { this.remove(kind, previous.id); this.dropConnection(previous.id) }
    return this.status(kind)
  }

  access(kind: OfficeAppKind, owner?: string): AppToolGrant | undefined {
    const grant = this.grants.get(kind)
    const binding = grant?.kaggle
    if (!grant || binding && binding.owner !== owner || !this.active(kind, grant)) return
    const reads = binding && grant.tools.filter(kaggleRead)
    return { kind, id: grant.id, config: { enabled: true, label: apps[kind].label, allowedTools: grant.tools,
      timeoutMs: binding ? 120_000 : 30_000, ...(reads && { readOnlyTools: reads, assistantReadTools: reads }),
      transport: { kind: 'http', url: apps[kind].url, headerEnv: {} } } }
  }
  private current(access: AppToolGrant) {
    const grant = this.grants.get(access.kind)
    if (!grant || grant.id !== access.id || !this.active(access.kind, grant)) throw reauthorize()
    return grant
  }

  async verify(kind: 'kaggle', owner: string, authorize: () => void) {
    const access = this.access(kind, owner)
    if (!access) throw new OnboardingError('kaggle_auth_required', '请先连接 ' + apps[kind].label + '。')
    const previous = this.current(access)
    const tools = await inspectTools(this.transport(access), AbortSignal.timeout(30_000),
      previous, 'tokens' in previous || !!previous.token)
      .catch(error => {
        const failure = kaggleError(error)
        if (failure.code.endsWith('_auth_required')) this.requireAuthorization(access)
        throw failure
      })
    authorize()
    const grant = this.current(access)
    const updated = { ...grant, checkedAt: Date.now() }
    if (grant.tools.length === tools.length && tools.every(name => grant.tools.includes(name)))
      this.write(kind, updated)
    else this.saveAuthorization(kind, { ...updated, tools })
    return this.status(kind)
  }

  private refresh(access: AppToolGrant, previous: OAuthGrant) {
    const current = this.current(access)
    if (current !== previous) return Promise.resolve(current)
    const inflight = this.refreshing.get(access.kind)
    if (inflight) return inflight.then(() => this.current(access))
    const promise = this.exchange(access, previous).finally(() => this.refreshing.delete(access.kind))
    this.refreshing.set(access.kind, promise)
    return promise
  }

  private async exchange(access: AppToolGrant, previous: OAuthGrant) {
    const { kind } = access
    try {
      if (!previous.tokens.refresh_token) throw reauthorize()
      let next: OAuthTokens | undefined
      const provider: OAuthClientProvider = {
        redirectUrl: previous.redirect, clientMetadata: metadata(kind, previous.redirect), clientInformation: () => previous.client,
        tokens: () => previous.tokens, saveTokens: value => { next = validateTokens(kind, value) },
        redirectToAuthorization: () => { throw reauthorize() }, saveCodeVerifier() {}, codeVerifier: () => '',
      }
      const result = await auth(provider, oauthOptions(kind, this.shutdown.signal))
      this.current(access)
      if (result !== 'AUTHORIZED' || !next) throw reauthorize()
      const grant = { ...previous, tokens: { ...next, refresh_token: next.refresh_token ?? previous.tokens.refresh_token }, expiresAt: expiration(next) }
      this.write(kind, grant)
      return grant
    } catch (error) {
      if (error instanceof InvalidGrantError || error instanceof OnboardingError && error.code === 'office_oauth_required') {
        this.requireAuthorization(access)
        throw reauthorize()
      }
      throw unavailable()
    }
  }

  transport(access: AppToolGrant) {
    this.current(access)
    const { kind } = access, url = new URL(apps[kind].url)
    const fetchMcp = providerFetch(kind, this.shutdown.signal, kind === 'kaggle' ? access.config.timeoutMs : undefined,
      () => this.current(access))
    return new StreamableHTTPClientTransport(url, { fetch: async (input, init) => {
      if (providerUrl(kind, input instanceof Request ? input.url : input).href !== url.href) throw unavailable()
      const send = (value: Grant) => {
        const headers = new Headers(init?.headers)
        const token = 'tokens' in value ? value.tokens.access_token : value.token
        if (token) headers.set('authorization', 'Bearer ' + token)
        return fetchMcp(input, { ...init, headers })
      }
      let grant = this.current(access)
      if ('tokens' in grant && grant.expiresAt !== undefined && grant.expiresAt <= Date.now() + 15_000) grant = await this.refresh(access, grant)
      const response = await send(grant)
      if (response.status !== 401) return response
      if (!('tokens' in grant)) {
        if (grant.token) this.requireAuthorization(access)
        return response
      }
      await response.body?.cancel()
      return send(await this.refresh(access, grant))
    } })
  }

  close() {
    this.shutdown.abort()
  }
}

/** Authorization attempts belong to the HTTP server and survive a Runtime rebuild. */
export class OfficeAuthorization {
  private readonly attempts = new Map<OfficeAppKind, Attempt>()
  private readonly shutdown = new AbortController()
  constructor(private readonly host: () => OfficeMcp,
    private readonly commit: (signal: AbortSignal, save: (host: OfficeMcp) => void) => Promise<void>) {}

  status(kind: OfficeAppKind): OfficeAppView {
    const attempt = this.attempts.get(kind)
    if (!attempt) return this.host().status(kind)
    if (attempt.stage !== 'failed' && attempt.deadline <= Date.now()) {
      this.fail(kind, attempt, 'office_oauth_expired')
      return { status: 'failed', code: 'office_oauth_expired' }
    }
    if (attempt.stage === 'failed') return { status: 'failed', code: attempt.code! }
    if (attempt.stage === 'authorize') return { status: 'authorize', url: attempt.url! }
    return { status: attempt.stage }
  }

  start(kind: OfficeAppKind, origin: string, authorize: () => void, setup?: KaggleSetup) {
    authorize()
    this.shutdown.signal.throwIfAborted()
    const kaggle = setup ? { owner: setup.owner } : undefined
    const manual = setup && setup.method !== 'oauth'
    const redirect = origin + '/api/connectors/' + kind + '/callback'
    if (!manual && !isCallback(kind, redirect)) throw unavailable()
    this.attempts.get(kind)?.controller.abort()
    const attempt: Attempt = {
      state: randomBytes(32).toString('base64url'), redirect, authorize, stage: manual ? 'checking' : 'preparing', kaggle,
      deadline: Date.now() + 10 * 60_000, controller: new AbortController(), client: this.host().clientRegistration(kind, redirect),
    }
    this.attempts.set(kind, attempt)
    if (manual) void this.complete(kind, attempt, setup.method === 'token' ? { token: setup.token } : {})
    else void this.begin(kind, attempt)
    return this.status(kind)
  }

  private provider(kind: OfficeAppKind, attempt: Attempt): OAuthClientProvider {
    return {
      redirectUrl: attempt.redirect, clientMetadata: metadata(kind, attempt.redirect), state: () => attempt.state,
      clientInformation: () => attempt.client, saveClientInformation: value => { attempt.client = value },
      tokens: () => attempt.tokens, saveTokens: value => { attempt.tokens = validateTokens(kind, value) },
      saveDiscoveryState: value => { attempt.discovery = value }, discoveryState: () => attempt.discovery,
      saveCodeVerifier: value => { attempt.verifier = value }, codeVerifier: () => attempt.verifier!,
      redirectToAuthorization: url => { attempt.url = providerUrl(kind, url).href },
    }
  }
  private async begin(kind: OfficeAppKind, attempt: Attempt) {
    try {
      const result = await auth(this.provider(kind, attempt), oauthOptions(kind, attempt.controller.signal))
      attempt.controller.signal.throwIfAborted()
      if (result !== 'REDIRECT' || !attempt.url || !attempt.verifier || !attempt.client) throw unavailable()
      attempt.stage = 'authorize'
    } catch { this.fail(kind, attempt, 'office_oauth_unavailable') }
  }
  private fail(kind: OfficeAppKind, attempt: Attempt, code: string) {
    if (this.attempts.get(kind) !== attempt) return
    attempt.controller.abort()
    this.attempts.set(kind, { ...attempt, stage: 'failed', code, url: undefined, client: undefined, tokens: undefined, verifier: undefined, discovery: undefined })
  }

  callback(kind: OfficeAppKind, origin: string, params: URLSearchParams) {
    const attempt = this.attempts.get(kind)
    if (!attempt || attempt.stage !== 'authorize' || new URL(attempt.redirect).origin !== origin ||
      params.getAll('state').length !== 1 || params.get('state') !== attempt.state || attempt.deadline <= Date.now()) return false
    const code = params.get('code')
    if (params.has('error') || !code || code.length > 4000 || params.getAll('code').length !== 1) {
      this.fail(kind, attempt, params.has('error') ? 'office_oauth_denied' : 'office_oauth_unavailable')
      return false
    }
    const issuer = params.get('iss')
    if (issuer) {
      try {
        const expected = attempt.discovery?.authorizationServerMetadata?.issuer ?? attempt.discovery?.authorizationServerUrl
        if (!expected || providerUrl(kind, issuer).href !== providerUrl(kind, expected).href) return false
      } catch { return false }
    }
    attempt.stage = 'checking' // Consume the state before any token exchange.
    attempt.url = undefined
    void this.complete(kind, attempt, code)
    return true
  }

  private async complete(kind: OfficeAppKind, attempt: Attempt, input: string | { token?: string }) {
    const signal = AbortSignal.any([attempt.controller.signal, AbortSignal.timeout(Math.max(0, attempt.deadline - Date.now()))])
    try {
      attempt.authorize()
      const { kaggle } = attempt
      let credential: Omit<OAuthGrant, 'id' | 'checkedAt' | 'tools'> | Omit<z.infer<typeof manualGrant>, 'id' | 'checkedAt' | 'tools'>
      if (typeof input === 'string') {
        const result = await auth(this.provider(kind, attempt), { ...oauthOptions(kind, signal), authorizationCode: input })
        const registration = attempt.client, tokens = attempt.tokens
        if (result !== 'AUTHORIZED' || !registration || !tokens) throw unavailable()
        credential = { redirect: attempt.redirect, client: registration, tokens, expiresAt: expiration(tokens), kaggle }
      } else {
        if (!kaggle) throw unavailable()
        credential = { kaggle, token: input.token }
      }
      const token = 'tokens' in credential ? credential.tokens.access_token : credential.token
      const url = apps[kind].url
      const transport = new StreamableHTTPClientTransport(new URL(url), {
        fetch: providerFetch(kind, signal), requestInit: token ? { headers: { authorization: 'Bearer ' + token } } : undefined,
      })
      const tools = await inspectTools(transport, signal, attempt, !!token)
      await this.commit(signal, host => {
        signal.throwIfAborted()
        attempt.authorize()
        if (this.attempts.get(kind) !== attempt || attempt.deadline <= Date.now()) throw unavailable()
        host.saveAuthorization(kind, { ...credential, checkedAt: Date.now(), tools })
        this.attempts.delete(kind)
      })
    } catch (error) { this.fail(kind, attempt, kind === 'kaggle' ? kaggleError(error).code : 'office_oauth_unavailable') }
  }

  cancel(kind: OfficeAppKind) {
    this.attempts.get(kind)?.controller.abort()
    this.attempts.delete(kind)
    return this.host().status(kind)
  }
  disconnect(kind: OfficeAppKind) {
    this.cancel(kind)
    return this.host().disconnect(kind)
  }
  close() {
    this.shutdown.abort()
    for (const attempt of this.attempts.values()) attempt.controller.abort()
    this.attempts.clear()
  }
}
