import { afterEach, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CommunicationAccounts, type CommunicationApp } from '../../src/connected-apps/communications-auth.ts'
import { communicationConnection } from '../../src/connected-apps/communications.ts'
import type { AccessOptions } from '../../src/connected-apps/communications-permissions.ts'
import { Store } from '../../src/store.ts'

const cleanup: Array<() => void> = []
afterEach(() => {
  for (const f of cleanup.splice(0).reverse()) f()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})
export const origin = 'https://roppo.example'
export const ctx = {
  principal: 'alice',
  runId: 'r',
  taskId: 'a',
  operationId: 'op',
  signal: new AbortController().signal,
}
export const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
export function fixture(kind: CommunicationApp) {
  const dir = mkdtempSync(join(tmpdir(), 'roppo-mail-'))
  const store = new Store(join(dir, 'state.sqlite')),
    accounts = new CommunicationAccounts(dir, store)
  cleanup.push(() => {
    accounts.close()
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const prefix = 'ROPPO_' + kind.toUpperCase()
  vi.stubEnv(prefix + '_CLIENT_ID', '')
  vi.stubEnv(prefix + '_CLIENT_SECRET', '')
  accounts.configure(kind, 'fixture-client', kind === 'slack' ? undefined : 'fixture-secret')
  let subject = 'v1',
    refreshes = 0,
    writes = 0,
    expires = 3600
  const calls: { url: URL; init: RequestInit }[] = []
  let authUrl: URL, browserNonce: string, returnedScopes: string | undefined
  let custom: ((url: URL, init: RequestInit) => Response | undefined) | undefined
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: URL | string, init: RequestInit = {}) => {
      const url = new URL(input),
        path = url.pathname
      calls.push({ url, init })
      if (path.endsWith('/token') || path.endsWith('/oauth.v2.access')) {
        const body = init.body as URLSearchParams
        if (body.get('grant_type') === 'refresh_token') refreshes++
        else {
          expect(body.get('redirect_uri')).toBe(origin + '/api/connected-apps/' + kind + '/callback')
          expect(createHash('sha256').update(body.get('code_verifier')!).digest('base64url')).toBe(
            authUrl.searchParams.get('code_challenge'),
          )
          expect(body.get('client_secret')).toBe(kind === 'slack' ? null : 'fixture-secret')
        }
        const tokens = {
          access_token: 'ACCESS' + refreshes,
          refresh_token: 'ROTATING' + refreshes,
          expires_in: expires,
          scope: returnedScopes ?? authUrl.searchParams.get(kind === 'slack' ? 'user_scope' : 'scope') ?? '',
        }
        return response(
          kind === 'slack' && body.get('grant_type') === 'authorization_code'
            ? { ok: true, authed_user: tokens }
            : tokens,
        )
      }
      const injected = custom?.(url, init)
      if (injected) return injected
      expect(new Headers(init.headers).get('authorization')).toBe('Bearer ACCESS' + refreshes)
      if (path.endsWith('auth.test')) return response({ ok: true, team_id: 'T1', user_id: 'U1' })
      if (path.endsWith('/profile')) return response({ emailAddress: 'alice@example.com' })
      if (path === '/v1.0/me') return response({ id: 'u', mail: 'alice@example.com' })
      if (path.endsWith('chat.postMessage')) {
        writes++
        return response({ ok: true, channel: 'C001', ts: '1.0' })
      }
      if (path.endsWith('conversations.history'))
        return response({
          ok: true,
          messages: [{ ts: '1.0', text: subject }],
          response_metadata: { next_cursor: '' },
        })
      if (path.endsWith('users.conversations'))
        return response({ ok: true, channels: [{ id: 'C001', name: 'channel' }] })
      if (path.endsWith('/sendMail')) {
        writes++
        return new Response(null, { status: 202 })
      }
      if (path.endsWith('/messages/send')) {
        writes++
        return response({ id: 'sent' })
      }
      if (path.endsWith('/messages') && init.method === 'POST') {
        writes++
        return response({ id: 'draft', changeKey: 'k1' })
      }
      if (path.endsWith('/drafts') && init.method === 'POST') {
        writes++
        return response({ id: 'draft', message: { id: 'm' } })
      }
      if (path.endsWith('/messages'))
        return response(
          kind === 'gmail'
            ? { messages: [{ id: 'M1', threadId: 'T1' }] }
            : { value: [{ id: 'M1', subject }] },
        )
      if (path.endsWith('/messages/M1'))
        return response(
          kind === 'gmail'
            ? {
                id: 'M1',
                threadId: 'T1',
                payload: {
                  mimeType: 'text/plain',
                  body: { data: Buffer.from(subject).toString('base64url') },
                },
              }
            : { id: 'M1', subject, body: { content: subject } },
        )
      throw Error('Unexpected endpoint ' + url)
    }),
  )
  const start = (write = false, options: AccessOptions = {}, principal = 'alice') => {
    const started = accounts.start(kind, principal, origin, () => {}, write, undefined, options)
    browserNonce = started.browserNonce
    authUrl = new URL(started.url)
    return new URLSearchParams({ state: authUrl.searchParams.get('state')!, code: 'code' })
  }
  const login = async (write = false, options: AccessOptions = {}, principal = 'alice') => {
    expect(await accounts.callback(kind, origin, start(write, options, principal), browserNonce)).toBe(true)
    return communicationConnection(accounts, kind, principal)!
  }
  return {
    dir,
    store,
    accounts,
    calls,
    start,
    login,
    nonce: () => browserNonce,
    auth: () => authUrl,
    returnedScopes: (value: string | undefined) => {
      returnedScopes = value
    },
    setSubject: (v: string) => {
      subject = v
    },
    setExpiry: (e: number) => {
      expires = e
    },
    inject: (fn: typeof custom) => {
      custom = fn
    },
    refreshes: () => refreshes,
    writes: () => writes,
  }
}
