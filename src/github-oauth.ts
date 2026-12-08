import { createHash, randomBytes } from 'node:crypto'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { GithubError } from './github-errors.ts'
import { atomicPrivateFile } from './managed-config.ts'

export const githubCallback = '/api/connected-apps/github/callback'
// Independent account scopes in GitHub's OAuth scope catalog. GitHub normalizes
// implied scopes and may return a smaller grant after the user consents.
export const githubScopes = [
  'repo', 'workflow', 'admin:org', 'admin:public_key', 'admin:org_hook', 'gist',
  'notifications', 'user', 'project', 'delete_repo', 'write:packages', 'read:packages',
  'delete:packages', 'admin:gpg_key', 'codespace', 'read:audit_log',
]
const clientSchema = z.object({
  clientId: z.string().trim().regex(/^[A-Za-z0-9_.-]{4,150}$/),
  clientSecret: z.string().trim().regex(/^[A-Za-z0-9_-]{12,512}$/),
}).strict()
type Client = z.output<typeof clientSchema>
const token = z.string().regex(/^[A-Za-z0-9_.-]{1,1024}$/)
const seconds = z.number().int().positive().max(10 * 365 * 86400)
const reply = z.object({
  token_type: z.string().toLowerCase().pipe(z.literal('bearer')), access_token: token,
  scope: z.string().max(2048), expires_in: seconds.optional(),
  refresh_token: token.optional(), refresh_token_expires_in: seconds.optional(),
})
export interface GithubTokens {
  accessToken: string
  scopes: string[]
  expiresAt?: number
  refreshToken?: string
  refreshExpiresAt?: number
}
type Commit = (principal: string, clientId: string, tokens: GithubTokens, check: () => void) => Promise<unknown>
const random = () => randomBytes(32).toString('base64url')
const hash = (value: string) => createHash('sha256').update(value).digest('base64url')

interface Attempt {
  state: string
  verifier: string
  nonceHash: string
  principal: string
  origin: string
  client: Client
  expires: number
  authorize: () => void
  consumed: boolean
}

/** One active browser authorization for this single-owner host. A restart or
 * replacement invalidates it. The strict session cookie stays on the host. */
export class GithubOAuth {
  private attempt?: Attempt
  constructor(private readonly stateDir: string) {}
  private get file() { return join(this.stateDir, 'setup', 'github-oauth-client.json') }
  get environmentManaged() { return !!(process.env.ROPPO_GITHUB_CLIENT_ID || process.env.ROPPO_GITHUB_CLIENT_SECRET) }
  private client(): Client | undefined {
    const env = {clientId: process.env.ROPPO_GITHUB_CLIENT_ID, clientSecret: process.env.ROPPO_GITHUB_CLIENT_SECRET}
    if (env.clientId || env.clientSecret) return clientSchema.safeParse(env).data
    if (!existsSync(this.file)) return
    if (!lstatSync(this.file).isFile()) throw new GithubError('invalid_request')
    return clientSchema.parse(JSON.parse(readFileSync(this.file, 'utf8')))
  }
  clientId() { return this.client()?.clientId }
  configure(input: unknown) {
    const parsed = clientSchema.safeParse(input)
    if (!parsed.success) throw new GithubError('invalid_request')
    if (this.environmentManaged) throw new GithubError('conflict')
    atomicPrivateFile(this.file, JSON.stringify(parsed.data))
    this.cancel()
  }
  cancel() { this.attempt = undefined }
  start(principal: string, origin: string, authorize: () => void) {
    authorize()
    const client = this.client()
    if (!client) throw new GithubError('oauth_client_required')
    const browserNonce = random(), state = random(), verifier = random()
    this.attempt = {state, verifier, nonceHash:hash(browserNonce), principal, origin, client,
      authorize, expires:Date.now()+600_000, consumed:false}
    const url = new URL('https://github.com/login/oauth/authorize')
    url.search = new URLSearchParams({
      client_id:client.clientId, redirect_uri: origin + githubCallback, state,
      scope:githubScopes.join(' '), code_challenge:hash(verifier), code_challenge_method:'S256',
      prompt:'select_account',
    }).toString()
    return {url:url.href, browserNonce}
  }
  async callback(origin: string, params: URLSearchParams, browserNonce: string | undefined, commit: Commit) {
    const a = this.attempt
    if (!a || a.consumed || a.origin !== origin || params.getAll('state').length !== 1 ||
      params.get('state') !== a.state || !browserNonce || hash(browserNonce) !== a.nonceHash) return false
    a.consumed = true
    const check = () => {
      a.authorize()
      if (this.attempt !== a || Date.now() >= a.expires || this.clientId() !== a.client.clientId)
        throw new GithubError('auth_required')
    }
    try {
      check()
      const code = params.get('code')
      if (params.has('error') || params.getAll('code').length !== 1 || !code || !/^[a-zA-Z0-9_.-]{1,512}$/.test(code)) return false
      const tokens = await this.exchange(a.client, {code, redirect_uri:origin + githubCallback, code_verifier:a.verifier})
      check()
      await commit(a.principal, a.client.clientId, tokens, check)
      return true
    } catch { return false }
    finally { if (this.attempt === a) this.cancel() }
  }
  async refresh(clientId: string, previous: GithubTokens) {
    const client = this.client()
    if (!client || client.clientId !== clientId || !previous.refreshToken || (previous.refreshExpiresAt ?? Infinity) <= Date.now())
      throw new GithubError('auth_required')
    return this.exchange(client, {grant_type:'refresh_token', refresh_token:previous.refreshToken})
  }
  private async exchange(client: Client, fields: Record<string, string>): Promise<GithubTokens> {
    const response = await fetch('https://github.com/login/oauth/access_token', {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(15_000),
      headers:{Accept:'application/json'}, body:new URLSearchParams({client_id:client.clientId, client_secret:client.clientSecret, ...fields}),
    }).catch(() => { throw new GithubError('unavailable') })
    if (!response.ok) {
      await response.body?.cancel()
      throw new GithubError(response.status >= 500 || response.status === 429 ? 'unavailable' : 'auth_required')
    }
    const parsed = reply.safeParse(await response.json().catch(() => { throw new GithubError('unavailable') }))
    if (!parsed.success) throw new GithubError('auth_required')
    const t = parsed.data, now = Date.now()
    return {
      accessToken:t.access_token, scopes:[...new Set(t.scope.split(/[,\s]+/).filter(Boolean))].sort(),
      ...(t.expires_in && {expiresAt:now + 1000*t.expires_in}),
      ...(t.refresh_token && {refreshToken:t.refresh_token}),
      ...(t.refresh_token_expires_in && {refreshExpiresAt:now + 1000*t.refresh_token_expires_in}),
    }
  }
}
