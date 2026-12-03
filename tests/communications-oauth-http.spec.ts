import { it, expect, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Runtime } from '../src/runtime.ts'
import { configSchema } from '../src/config.ts'
import { serve } from '../src/server.ts'

it('requires the initiating browser cookie and relays a Slack localhost callback once without forwarding its code', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'roppo-oauth-http-')),
    nativeFetch = globalThis.fetch
  const h = new Runtime(
    configSchema.parse({
      stateDir: join(dir, 'state'),
      port: 0,
      work: { network: true },
      sources: [{ id: 'local', kind: 'local', cwd: dir, allowedActors: ['operator'] }],
    }),
  )
  const server = await serve(h),
    origin = new URL(server.url).origin
  let exchanges = 0
  try {
    vi.stubEnv('ROPPO_SLACK_CLIENT_ID', 'fixture-client')
    vi.stubEnv('ROPPO_SLACK_REDIRECT_URI', '')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url === 'https://slack.com/api/oauth.v2.access') {
          exchanges++
          return Response.json({ ok: true, authed_user: { access_token: 'fixture-access' } })
        }
        if (url === 'https://slack.com/api/auth.test')
          return Response.json({ ok: true, user_id: 'U1', team_id: 'T1' })
        throw Error('Unexpected provider call')
      }),
    )
    const authorization = 'Bearer ' + readFileSync(server.tokenPath, 'utf8').trim()
    const start = await nativeFetch(origin + '/api/connected-apps/slack/start', {
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json' },
      body: '{}',
    })
    expect(start.status).toBe(200)
    const cookie = start.headers.get('set-cookie')!
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('SameSite=Lax')
    const link = await start.json()
    expect(Object.keys(link)).toEqual(['url'])
    const provider = new URL(link.url),
      cb = new URL(provider.searchParams.get('redirect_uri')!)
    expect(cb.hostname).toBe('localhost')
    cb.search = new URLSearchParams({
      state: provider.searchParams.get('state')!,
      code: 'confidential-code',
    }).toString()
    const redirect = await nativeFetch(cb, { redirect: 'manual' })
    expect(redirect.status).toBe(303)
    const relay = new URL(redirect.headers.get('location')!)
    expect(relay.origin).toBe(origin)
    expect(relay.searchParams.get('ticket')).toBeTruthy()
    expect(relay.href).not.toContain('confidential-code')
    const again = await nativeFetch(cb, { redirect: 'manual' })
    expect(again.headers.get('location')).toContain('auth-error')
    expect((await nativeFetch(relay, { redirect: 'manual' })).headers.get('location')).toContain('auth-error')
    const forged = cookie.split(';')[0]!.replace(/=.*/, '=' + provider.searchParams.get('state'))
    expect(
      (await nativeFetch(relay, { headers: { cookie: forged }, redirect: 'manual' })).headers.get('location'),
    ).toContain('auth-error')
    expect(exchanges).toBe(0)
    const valid = await nativeFetch(relay, { headers: { cookie: cookie.split(';')[0]! }, redirect: 'manual' })
    expect(valid.headers.get('location')).toBe('/configure#connectors/apps')
    expect(valid.headers.get('set-cookie')).toContain('Max-Age=0')
    expect(exchanges).toBe(1)
    expect(h.communicationAccounts.status('slack', 'local-operator').status).toBe('connected')
    expect(h.connectedApps.settings('local-operator').bindings.map((b) => b.id)).toEqual(['app:slack'])
    expect(
      (
        await nativeFetch(relay, { headers: { cookie: cookie.split(';')[0]! }, redirect: 'manual' })
      ).headers.get('location'),
    ).toContain('auth-error')
    expect(exchanges).toBe(1)
  } finally {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await server.shutdown()
    rmSync(dir, { recursive: true, force: true })
  }
})
