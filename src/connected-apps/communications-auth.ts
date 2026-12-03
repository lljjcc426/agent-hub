import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { ToolNotExecutedError } from '#roppo-harness'
import { atomicPrivateFile } from '../managed-config.ts'
import { gmailHeaderBatch, parseGmailHeaderBatch } from './communications-gmail-batch.ts'
import type { Store } from '../store.ts'
import { calendarPage, forgetCalendarPages } from './outlook-calendar-pages.ts'
import { extraScopes, validateAccess, type AccessOptions } from './communications-permissions.ts'

export const communicationAppKinds = ['slack', 'gmail', 'outlook'] as const
export type CommunicationApp = (typeof communicationAppKinds)[number]
const apps = {
  slack: {
    authorize: 'https://slack.com/oauth/v2/authorize',
    token: 'https://slack.com/api/oauth.v2.access',
    api: 'https://slack.com/api/',
    scopes: ['channels:history', 'groups:history', 'channels:read', 'groups:read'],
  },
  gmail: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    api: 'https://gmail.googleapis.com/gmail/v1/users/me/',
    scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
  },
  outlook: {
    authorize: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    api: 'https://graph.microsoft.com/v1.0/me',
    scopes: ['offline_access', 'User.Read', 'Mail.Read'],
  },
} as const

const writeScopes = {
  slack: ['chat:write'],
  gmail: ['https://www.googleapis.com/auth/gmail.compose'],
  outlook: ['Mail.ReadWrite', 'Mail.Send'],
}
function scopes(kind: CommunicationApp, write: boolean, options: AccessOptions) {
  // Mail.ReadWrite already includes Mail.Read.
  return [
    ...apps[kind].scopes.filter(
      (s) => !(kind === 'outlook' && (write || options.outlookMail === false) && s === 'Mail.Read'),
    ),
    ...(write ? writeScopes[kind] : []),
    ...extraScopes(kind, options),
  ]
}
const token = z
  .string()
  .min(1)
  .max(32000)
  .regex(/^[!-~]+$/)
const tokens = z.object({
  access_token: token,
  refresh_token: token.optional(),
  expires_in: z.number().int().positive().optional(),
})
type Tokens = z.infer<typeof tokens>
const secret = z.object({
  accessToken: token,
  refreshToken: token.optional(),
  expiresAt: z.number().optional(),
})
type Secret = z.infer<typeof secret>
type Saved = {
  id: string
  account: string
  graphUserId?: string
  client: string
  write?: boolean
  blocked?: boolean
  options?: AccessOptions
}
type Attempt = {
  principal: string
  kind: CommunicationApp
  origin: string
  redirect: string
  verifier: string
  state: string
  expires: number
  client: string
  authorize: () => void
  consumed: boolean
  write: boolean
  options: AccessOptions
  onConnected?: () => void
  browserHash: string
  relay?: { ticket: string; params: URLSearchParams }
}
export type CommunicationStatus = {
  status: 'unconfigured' | 'disconnected' | 'auth_required' | 'connected'
  account?: string
  requiredEnv?: string[]
  options?: AccessOptions
  writeAccess?: boolean
}
const namespace = 'communication-account'
const accountKey = (kind: CommunicationApp, principal: string) => JSON.stringify([kind, principal])
const hash = (value: string) => createHash('sha256').update(value).digest('base64url')
// Older hosts understand only mail/history grants. Fail closed on downgrade after an optional grant.
function clientBinding(kind: CommunicationApp, client: string, options: AccessOptions = {}) {
  return extraScopes(kind, options).length
    ? hash(
        JSON.stringify(['comm-v2', kind, client, options.outlookMail !== false, extraScopes(kind, options)]),
      )
    : hash(client)
}
const required = (kind: CommunicationApp) => 'ROPPO_' + kind.toUpperCase() + '_CLIENT_ID'
const unauthorized = () =>
  new ToolNotExecutedError('Connector authorization has ended. Reconnect the account.')
const timeoutSignal = (signal: AbortSignal) => AbortSignal.any([signal, AbortSignal.timeout(20_000)])
const object = (x: unknown): Record<string, unknown> =>
  typeof x === 'object' && x && !Array.isArray(x) ? (x as Record<string, unknown>) : {}

async function boundedText(response: Response) {
  const cap = 8 * 1024 * 1024
  if (Number(response.headers.get('content-length')) > cap) {
    await response.body?.cancel()
    throw Error('Provider response too large')
  }
  const reader = response.body?.getReader()
  if (!reader) throw Error('Provider returned no data')
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.length
      if (bytes > cap) {
        await reader.cancel()
        throw Error('Provider response too large')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks).toString('utf8')
}
async function readObject(response: Response): Promise<Record<string, unknown>> {
  const text = await boundedText(response)
  try {
    return z.record(z.string(), z.unknown()).parse(JSON.parse(text))
  } catch {
    throw Error('Invalid provider response')
  }
}

function callbackAddress(kind: CommunicationApp, origin: string, override?: string) {
  const path = '/api/connected-apps/' + kind + '/callback'
  const url = new URL(override || path, origin)
  if (
    kind === 'slack' &&
    !override &&
    url.protocol === 'http:' &&
    ['127.0.0.1', '[::1]'].includes(url.hostname)
  )
    url.hostname = 'localhost'
  const loopback =
    kind === 'slack'
      ? url.hostname === 'localhost'
      : ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
  if (
    url.pathname !== path ||
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))
  )
    throw Error('Register a localhost or HTTPS callback for ' + kind + ' at ' + path)
  return url.href
}
function verifyScopes(
  kind: CommunicationApp,
  value: unknown,
  write: boolean,
  options: AccessOptions,
  refreshing: boolean,
) {
  // Slack & Google return the grants on exchange. Graph can return short names or full resource URIs.
  if (typeof value !== 'string') {
    if (!refreshing && extraScopes(kind, options).length)
      throw new ToolNotExecutedError('Provider did not confirm the requested permissions')
    return
  }
  const granted = value
    .toLowerCase()
    .split(/[ ,]+/)
    .map((s) => s.replace('https://graph.microsoft.com/', ''))
  if (kind === 'outlook') {
    if (granted.includes('mail.readwrite')) granted.push('mail.read')
    if (granted.includes('calendars.readwrite')) granted.push('calendars.read')
  }
  if (scopes(kind, write, options).some((s) => s !== 'offline_access' && !granted.includes(s.toLowerCase())))
    throw new ToolNotExecutedError('Provider did not grant the requested permissions')
}
function newSecret(value: Tokens, previous?: Secret): Secret {
  return {
    accessToken: value.access_token,
    refreshToken: value.refresh_token ?? previous?.refreshToken,
    expiresAt: value.expires_in === undefined ? undefined : Date.now() + value.expires_in * 1000,
  }
}
export interface CommunicationBinding {
  revision: string
  writeAccess: boolean
  options: Readonly<AccessOptions>
  searchSlack(body: Record<string, unknown>, signal: AbortSignal): Promise<Record<string, unknown>>
  calendarPage(
    path: string,
    query: Record<string, string>,
    cursor: string | undefined,
    signal: AbortSignal,
    headers: Record<string, string>,
  ): Promise<{ value: unknown; cursor: string | null }>
  schedule(body: Record<string, unknown>, signal: AbortSignal): Promise<Record<string, unknown>>
  changeEvent(
    method: 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body: Record<string, unknown> | undefined,
    signal: AbortSignal,
    headers: Record<string, string>,
  ): Promise<Record<string, unknown>>
  gmailHeaders(ids: string[], signal: AbortSignal): Promise<Record<string, unknown>[]>
  post(
    path: string,
    body: Record<string, unknown> | undefined,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>>
  isCurrent(): boolean
  get(
    path: string,
    query: URLSearchParams,
    signal: AbortSignal,
    headers?: Record<string, string>,
  ): Promise<Record<string, unknown>>
}

/** OAuth grants belong to a single ordinary chat principal. SQLite contains only the identity and handle. */
export class CommunicationAccounts {
  private attempts = new Map<string, Attempt>()
  private inflight = new Map<string, Promise<Secret>>()
  private stop = new AbortController()
  constructor(
    private readonly stateDir: string,
    private readonly store: Store,
  ) {}
  private registration(kind: CommunicationApp) {
    const path = join(this.stateDir, 'setup', 'comm-client-' + kind + '.json')
    let local: { clientId?: string; clientSecret?: string; redirectUri?: string } = {}
    if (existsSync(path)) {
      if (!lstatSync(path).isFile()) throw Error('Invalid app registration')
      local = JSON.parse(readFileSync(path, 'utf8'))
    }
    const prefix = 'ROPPO_' + kind.toUpperCase()
    // An environment-configured client has its own secret and callback.
    return process.env[prefix + '_CLIENT_ID']
      ? {
          clientId: process.env[prefix + '_CLIENT_ID'],
          clientSecret: process.env[prefix + '_CLIENT_SECRET'],
          redirectUri: process.env[prefix + '_REDIRECT_URI'],
        }
      : local
  }
  configure(kind: CommunicationApp, clientId: string, clientSecret?: string, redirectUri?: string) {
    if (process.env[required(kind)])
      throw Error('The deployment environment manages this client registration')
    const registration = z
      .object({
        clientId: z
          .string()
          .trim()
          .min(1)
          .max(512)
          .regex(/^[!-~]+$/),
        clientSecret: token.optional(),
        redirectUri: z.url().max(1000).optional(),
      })
      .parse({ clientId, clientSecret, redirectUri })
    if (redirectUri) callbackAddress(kind, new URL(redirectUri).origin, redirectUri)
    const previous = this.registration(kind).clientId
    atomicPrivateFile(
      join(this.stateDir, 'setup', 'comm-client-' + kind + '.json'),
      JSON.stringify(registration),
    )
    if (previous && previous !== registration.clientId) {
      const rows = this.store.db
        .prepare("SELECT id FROM records WHERE kind=? AND json_extract(id,'$[0]')=? AND body!='null'")
        .all(namespace, kind)
      for (const row of rows) {
        const [, principal] = JSON.parse(String(row.id))
        this.disconnect(kind, principal)
      }
    }
    for (const [state, a] of this.attempts) if (a.kind === kind) this.attempts.delete(state)
  }
  private saved(kind: CommunicationApp, principal: string) {
    return this.store.get<Saved>(namespace, accountKey(kind, principal))
  }
  private file(id: string) {
    return join(this.stateDir, 'setup', 'comm-' + z.uuid().parse(id) + '.json')
  }
  private credentials(id: string) {
    try {
      const file = this.file(id)
      if (!lstatSync(file).isFile()) return
      return secret.parse(JSON.parse(readFileSync(file, 'utf8')))
    } catch {
      return undefined
    }
  }
  status(kind: CommunicationApp, principal: string): CommunicationStatus {
    const client = this.registration(kind).clientId
    if (!client) return { status: 'unconfigured', requiredEnv: [required(kind)] }
    const saved = this.saved(kind, principal)
    if (!saved) return { status: 'disconnected' }
    const data = this.credentials(saved.id)
    const ready =
      saved.client === clientBinding(kind, client, saved.options) &&
      !saved.blocked &&
      data &&
      (!data.expiresAt || data.expiresAt > Date.now() || !!data.refreshToken)
    return {
      status: ready ? 'connected' : 'auth_required',
      account: saved.account,
      writeAccess: !!saved.write,
      ...(saved.options && { options: saved.options }),
    }
  }
  start(
    kind: CommunicationApp,
    principal: string,
    origin: string,
    authorize: () => void = () => {},
    allowWrite = false,
    onConnected?: () => void,
    options: AccessOptions = {},
  ) {
    validateAccess(kind, options, allowWrite)
    authorize()
    this.stop.signal.throwIfAborted()
    const client = this.registration(kind).clientId
    if (!client || !principal) throw Error('Configure ' + required(kind) + ' to connect')
    const redirect = callbackAddress(kind, origin, this.registration(kind).redirectUri)
    const verifier = randomBytes(48).toString('base64url'),
      state = randomBytes(32).toString('base64url')
    for (const [key, attempt] of this.attempts)
      if (attempt.expires <= Date.now() || (attempt.kind === kind && attempt.principal === principal))
        this.attempts.delete(key)
    const url = new URL(apps[kind].authorize)
    url.search = new URLSearchParams({
      client_id: client,
      redirect_uri: redirect,
      response_type: 'code',
      state,
      code_challenge: hash(verifier),
      code_challenge_method: 'S256',
    }).toString()
    url.searchParams.set(
      kind === 'slack' ? 'user_scope' : 'scope',
      scopes(kind, allowWrite, options).join(kind === 'slack' ? ',' : ' '),
    )
    if (kind === 'gmail') {
      url.searchParams.set('access_type', 'offline')
      url.searchParams.set('prompt', 'consent')
    }
    const browserNonce = randomBytes(32).toString('base64url')
    this.attempts.set(state, {
      browserHash: hash(browserNonce),
      kind,
      principal,
      origin,
      redirect,
      verifier,
      state,
      client,
      authorize,
      expires: Date.now() + 600000,
      consumed: false,
      write: allowWrite,
      options: { ...options },
      onConnected,
    })
    return { url: url.href, browserNonce }
  }
  private async exchange(
    kind: CommunicationApp,
    client: string,
    params: URLSearchParams,
    write: boolean,
    options: AccessOptions,
  ) {
    params.set('client_id', client)
    const clientSecret = this.registration(kind).clientSecret
    if (clientSecret && kind !== 'slack') params.set('client_secret', clientSecret)
    const res = await fetch(apps[kind].token, {
      method: 'POST',
      body: params,
      redirect: 'error',
      signal: timeoutSignal(this.stop.signal),
    })
    const body = await readObject(res)
    if (
      body.error === 'invalid_grant' ||
      body.error === 'invalid_refresh_token' ||
      body.error === 'token_revoked'
    )
      throw unauthorized()
    if (!res.ok || body.error || body.ok === false) throw Error('Provider token exchange failed')
    const record =
      kind === 'slack' && params.get('grant_type') !== 'refresh_token' ? object(body.authed_user) : body
    verifyScopes(kind, record.scope, write, options, params.get('grant_type') === 'refresh_token')
    return tokens.parse(record)
  }
  private async identify(kind: CommunicationApp, accessToken: string) {
    const url =
      kind === 'slack'
        ? apps.slack.api + 'auth.test'
        : kind === 'gmail'
          ? apps.gmail.api + 'profile'
          : apps.outlook.api + '?$select=id,mail,userPrincipalName'
    const res = await fetch(url, {
      method: kind === 'slack' ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + accessToken },
      redirect: 'error',
      signal: timeoutSignal(this.stop.signal),
    })
    if (!res.ok) throw unauthorized()
    const user = await readObject(res)
    const identity =
      kind === 'slack'
        ? user.ok === true && typeof user.team_id === 'string' && typeof user.user_id === 'string'
          ? user.team_id + '/' + user.user_id
          : undefined
        : kind === 'gmail'
          ? user.emailAddress
          : (user.mail ?? user.userPrincipalName)
    if (typeof identity !== 'string' || !identity || identity.length > 400) throw unauthorized()
    return {
      account: identity,
      ...(kind === 'outlook' && typeof user.id === 'string' && { graphUserId: user.id }),
    }
  }
  private pending(kind: CommunicationApp, params: URLSearchParams) {
    const state = params.get('state') ?? '',
      a = this.attempts.get(state)
    if (a?.kind === kind && !a.consumed && a.expires > Date.now() && params.getAll('state').length === 1)
      return a
  }
  /** A provider can require localhost even when the operator opened the app at 127.0.0.1.
   * Only the registered callback may initiate a relay to the exact recorded starting origin.
   * The authorization code stays in memory; the relay ticket alone cannot authorize a grant.
   */
  browserRelay(kind: CommunicationApp, origin: string, params: URLSearchParams) {
    const a = this.pending(kind, params)
    if (!a || a.origin === origin || new URL(a.redirect).origin !== origin || a.relay || params.has('ticket'))
      return
    const code = params.get('code'),
      error = params.get('error')
    if (
      (!code && !error) ||
      (code && error) ||
      params.getAll('code').length > 1 ||
      params.getAll('error').length > 1 ||
      (code?.length ?? 0) > 4096 ||
      (error?.length ?? 0) > 256
    )
      return
    const ticket = randomBytes(32).toString('base64url')
    a.relay = {
      ticket,
      params: new URLSearchParams(code ? { state: a.state, code } : { state: a.state, error: error! }),
    }
    const url = new URL('/api/connected-apps/' + kind + '/callback', a.origin)
    url.search = new URLSearchParams({ state: a.state, ticket }).toString()
    return url.href
  }
  async callback(kind: CommunicationApp, origin: string, params: URLSearchParams, browserNonce?: string) {
    const a = this.pending(kind, params)
    if (
      !a ||
      origin !== a.origin ||
      !browserNonce ||
      !/^[A-Za-z0-9_-]{43}$/.test(browserNonce) ||
      hash(browserNonce) !== a.browserHash
    )
      return false
    if (new URL(a.redirect).origin !== origin) {
      if (
        !a.relay ||
        params.getAll('ticket').length !== 1 ||
        params.get('ticket') !== a.relay.ticket ||
        params.has('code') ||
        params.has('error')
      )
        return false
      params = a.relay.params
    } else if (params.has('ticket')) return false
    const state = a.state
    a.consumed = true
    const current = () => {
      this.stop.signal.throwIfAborted()
      if (
        this.attempts.get(state) !== a ||
        Date.now() >= a.expires ||
        this.registration(kind).clientId !== a.client
      )
        throw unauthorized()
      a.authorize()
    }
    try {
      const code = params.get('code')
      if (!code || code.length > 4096 || params.getAll('code').length !== 1 || params.has('error'))
        return false
      current()
      const value = await this.exchange(
        kind,
        a.client,
        new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          code_verifier: a.verifier,
          redirect_uri: a.redirect,
        }),
        a.write,
        a.options,
      )
      current()
      const identity = await this.identify(kind, value.access_token)
      current()
      const previous = this.saved(kind, a.principal),
        id = randomUUID()
      atomicPrivateFile(this.file(id), JSON.stringify(newSecret(value)))
      try {
        this.store.put(namespace, accountKey(kind, a.principal), {
          id,
          ...identity,
          client: clientBinding(kind, a.client, a.options),
          write: a.write,
          ...(Object.keys(a.options).length && { options: a.options }),
        } satisfies Saved)
      } catch (e) {
        rmSync(this.file(id), { force: true })
        throw e
      }
      if (previous) this.removeCredential(kind, previous.id)
      a.onConnected?.()
      return true
    } catch {
      return false
    } finally {
      this.attempts.delete(state)
    }
  }
  private removeCredential(kind: CommunicationApp, id: string) {
    rmSync(this.file(id), { force: true })
    if (kind === 'outlook') forgetCalendarPages(this.store, id)
  }
  disconnect(kind: CommunicationApp, principal: string) {
    for (const [key, a] of this.attempts)
      if (a.kind === kind && a.principal === principal) this.attempts.delete(key)
    const previous = this.saved(kind, principal)
    this.store.put(namespace, accountKey(kind, principal), null)
    if (previous) this.removeCredential(kind, previous.id)
    return this.status(kind, principal)
  }
  bind(kind: CommunicationApp, principal: string): CommunicationBinding | undefined {
    const saved = this.saved(kind, principal)
    if (!saved || this.status(kind, principal).status !== 'connected') return
    const current = () => {
      const row = this.saved(kind, principal),
        client = this.registration(kind).clientId
      return (
        !this.stop.signal.aborted &&
        row?.id === saved.id &&
        !row.blocked &&
        !!client &&
        row.client === clientBinding(kind, client, row.options)
      )
    }
    const check = () => {
      if (!current()) throw unauthorized()
    }
    const refresh = async (old: Secret) => {
      check()
      const latest = this.credentials(saved.id)
      if (!latest) throw unauthorized()
      if (latest.accessToken !== old.accessToken) return latest
      const pending = this.inflight.get(saved.id)
      if (pending) return pending
      const operation = (async () => {
        try {
          if (!old.refreshToken) throw unauthorized()
          const next = newSecret(
            await this.exchange(
              kind,
              this.registration(kind).clientId!,
              new URLSearchParams({ grant_type: 'refresh_token', refresh_token: old.refreshToken }),
              !!saved.write,
              saved.options ?? {},
            ),
            old,
          )
          check()
          atomicPrivateFile(this.file(saved.id), JSON.stringify(next))
          return next
        } catch (e) {
          if (e instanceof ToolNotExecutedError && current())
            this.store.put(namespace, accountKey(kind, principal), { ...saved, blocked: true })
          throw e
        }
      })()
      this.inflight.set(saved.id, operation)
      try {
        return await operation
      } finally {
        this.inflight.delete(saved.id)
      }
    }
    const request = async (
      path: string,
      signal: AbortSignal,
      options: {
        query?: URLSearchParams
        headers?: Record<string, string>
        effect?: 'write' | 'calendar-write'
        method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'
        body?: Record<string, unknown>
        batchIds?: string[]
        next?: URL
      } = {},
    ): Promise<Record<string, unknown>> => {
      const { headers, body, batchIds, method = 'GET', effect = 'read' } = options
      const write = effect !== 'read'
      if (
        (effect === 'write' && !saved.write) ||
        (effect === 'calendar-write' && (kind !== 'outlook' || saved.options?.calendarAccess !== 'write'))
      )
        throw new ToolNotExecutedError('Reconnect with the required write access before this action')
      const base = new URL(apps[kind].api)
      let url = new URL(apps[kind].api + path)
      if (
        url.origin !== base.origin ||
        !(
          url.pathname === base.pathname || url.pathname.startsWith(base.pathname.replace(/\/$/, '') + '/')
        ) ||
        url.search ||
        url.hash
      )
        throw Error('Invalid provider endpoint')
      let batch: ReturnType<typeof gmailHeaderBatch> | undefined
      if (batchIds) {
        if (kind !== 'gmail' || write) throw new ToolNotExecutedError('Not a Gmail metadata request')
        batch = gmailHeaderBatch(batchIds)
        url.pathname = '/batch/gmail/v1'
      }
      if (options.next)
        url = options.next // Validated by calendarPage against the authenticated user and collection.
      else if (options.query) url.search = options.query.toString()
      const bounded = timeoutSignal(AbortSignal.any([signal, this.stop.signal]))
      let data = this.credentials(saved.id)
      if (!data) throw unauthorized()
      if (data.expiresAt && data.expiresAt <= Date.now() + 15_000) data = await refresh(data)
      for (let attempt = 0; attempt < 2; attempt++) {
        check()
        bounded.throwIfAborted()
        const response = await fetch(url, {
          method,
          body: batch?.body ?? (body ? JSON.stringify(body) : undefined),
          headers: {
            ...headers,
            ...(body && { 'content-type': 'application/json' }),
            ...(batch && { 'content-type': batch.type }),
            authorization: 'Bearer ' + data.accessToken,
          },
          redirect: 'error',
          signal: bounded,
        })
        if (response.status === 429) {
          await response.body?.cancel()
          throw new ToolNotExecutedError('Provider rate limited the request', {
            retryAfterSeconds: Number(response.headers.get('retry-after')) || 60,
          })
        }
        if (!response.ok && response.status !== 401) {
          await response.body?.cancel()
          if (response.status === 412 && effect === 'calendar-write')
            throw new ToolNotExecutedError('Event changed. Read the event and review the change again.')
          if (write && (response.status >= 500 || response.status === 408))
            throw Error('Provider write outcome is unknown')
          throw new ToolNotExecutedError('Provider refused the request (HTTP ' + response.status + ')')
        }
        if (write && (response.status === 202 || response.status === 204)) {
          await response.body?.cancel()
          return { accepted: true }
        }
        if (batch && batchIds && response.ok) {
          const values = parseGmailHeaderBatch(
            response.headers.get('content-type') ?? '',
            await boundedText(response),
            batchIds,
          )
          check()
          bounded.throwIfAborted()
          return { values }
        }
        const value =
          response.status === 401 ? (await response.body?.cancel(), {}) : await readObject(response)
        if (
          response.status === 401 ||
          (kind === 'slack' &&
            ['token_expired', 'token_revoked', 'invalid_auth'].includes(String(value.error)))
        ) {
          if (attempt === 0) {
            data = await refresh(data)
            if (write)
              throw new ToolNotExecutedError(
                'Provider rejected the expired token. Access refreshed; review and retry the write.',
              )
            continue
          }
          if (current()) this.store.put(namespace, accountKey(kind, principal), { ...saved, blocked: true })
          throw unauthorized()
        }
        if (kind === 'slack' && value.ok !== true) {
          if (
            write &&
            ![
              'channel_not_found',
              'not_in_channel',
              'missing_scope',
              'no_permission',
              'is_archived',
              'invalid_arguments',
              'msg_too_long',
            ].includes(String(value.error))
          )
            throw Error('Slack write outcome is unknown')
          if (
            path === 'assistant.search.context' &&
            [
              'missing_scope',
              'no_permission',
              'access_denied',
              'not_allowed_token_type',
              'restricted_action',
              'team_access_not_granted',
            ].includes(String(value.error))
          )
            throw new ToolNotExecutedError(
              'Slack search is unavailable for this app, token or selected workspace scope. Check installation and Slack consent.',
            )
          throw new ToolNotExecutedError('Slack refused the request')
        }
        if (kind === 'outlook' && !value['@odata.etag'] && response.headers.has('etag'))
          value['@odata.etag'] = response.headers.get('etag')
        if (!write) {
          check()
          bounded.throwIfAborted()
        }
        return value
      }
      throw unauthorized()
    }
    return {
      revision: saved.id,
      isCurrent: current,
      writeAccess: !!saved.write,
      options: saved.options ?? {},
      get: (path, query, signal, headers = {}) => request(path, signal, { query, headers }),
      searchSlack: (body, signal) => {
        if (kind !== 'slack' || !saved.options?.searchAccess || saved.options.searchAccess === 'none')
          throw unauthorized()
        return request('assistant.search.context', signal, { method: 'POST', body })
      },
      calendarPage: (path, query, cursor, signal, headers) => {
        if (kind !== 'outlook' || !saved.options?.calendarAccess || saved.options.calendarAccess === 'none')
          throw unauthorized()
        return calendarPage(this.store, saved, path, query, cursor, (next) =>
          request(path, signal, { query: new URLSearchParams(query), headers, next }),
        )
      },
      schedule: (body, signal) => {
        if (kind !== 'outlook' || !saved.options?.calendarAccess || saved.options.calendarAccess === 'none')
          throw unauthorized()
        return request('/calendar/getSchedule', signal, { method: 'POST', body })
      },
      changeEvent: (method, path, body, signal, headers) =>
        request(path, signal, { headers, effect: 'calendar-write', method, body }),
      gmailHeaders: async (ids, signal) =>
        (await request('', signal, { method: 'POST', batchIds: ids })).values as Record<string, unknown>[],
      post: (path, body, signal) => request(path, signal, { effect: 'write', method: 'POST', body }),
    }
  }
  close() {
    this.stop.abort()
    this.attempts.clear()
  }
}
