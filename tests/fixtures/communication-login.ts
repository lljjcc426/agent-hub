import { expect, vi, afterEach } from 'vitest'
import type { Runtime } from '../../src/runtime.ts'
import type { AccessOptions } from '../../src/connected-apps/communications-permissions.ts'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})
export async function bindCommunication(
  host: Runtime,
  owner: string,
  kind: 'slack' | 'outlook',
  options: AccessOptions,
  provider: typeof fetch,
) {
  const origin = 'https://example.test'
  vi.stubEnv('ROPPO_' + kind.toUpperCase() + '_CLIENT_ID', 'fixture')
  vi.stubEnv('ROPPO_' + kind.toUpperCase() + '_REDIRECT_URI', '')
  const attempt = host.communicationAccounts.start(kind, owner, origin, () => {}, false, undefined, options)
  const url = new URL(attempt.url),
    scope = url.searchParams.get(kind === 'slack' ? 'user_scope' : 'scope')!
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = String(input)
    if (u === 'https://slack.com/api/oauth.v2.access')
      return Response.json({ ok: true, authed_user: { access_token: 'fixture', scope } })
    if (u === 'https://slack.com/api/auth.test')
      return Response.json({ ok: true, team_id: 'T1', user_id: 'U1' })
    if (u === 'https://login.microsoftonline.com/common/oauth2/v2.0/token')
      return Response.json({ access_token: 'fixture', scope })
    if (u.startsWith('https://graph.microsoft.com/v1.0/me?$select='))
      return Response.json({ id: 'u1', mail: 'alice@example.test' })
    return provider(input, init)
  })
  expect(
    await host.communicationAccounts.callback(
      kind,
      origin,
      new URLSearchParams({ state: url.searchParams.get('state')!, code: 'fixture' }),
      attempt.browserNonce,
    ),
  ).toBe(true)
  host.connectedApps.save(owner, kind, '', host.connectedApps.settings(owner).version)
}
