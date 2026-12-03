import { afterEach, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CommunicationAccounts,
  communicationAppKinds,
  type CommunicationApp,
} from '../src/connected-apps/communications-auth.ts'
import { communicationConnection } from '../src/connected-apps/communications.ts'
import { ConnectorManager, type JsonObject } from '#roppo-harness'
import { Store } from '../src/store.ts'

const cleanup: Array<() => void> = []
afterEach(() => {
  for (const f of cleanup.splice(0).reverse()) f()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})
const origin = 'https://roppo.example'
const ctx = {
  principal: 'alice',
  runId: 'r',
  taskId: 'a',
  operationId: 'op',
  signal: new AbortController().signal,
}
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
function fixture(kind: CommunicationApp) {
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
  let authUrl: URL, browserNonce: string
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
          scope: authUrl.searchParams.get(kind === 'slack' ? 'user_scope' : 'scope') ?? '',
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
  const start = (write = false) => {
    const started = accounts.start(kind, 'alice', origin, () => {}, write)
    browserNonce = started.browserNonce
    authUrl = new URL(started.url)
    return new URLSearchParams({ state: authUrl.searchParams.get('state')!, code: 'code' })
  }
  const login = async (write = false) => {
    expect(await accounts.callback(kind, origin, start(write), browserNonce)).toBe(true)
    return communicationConnection(accounts, kind, 'alice')!
  }
  return {
    dir,
    store,
    accounts,
    calls,
    start,
    login,
    nonce: () => browserNonce,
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
for (const kind of communicationAppKinds) {
  it(
    kind + ' isolates OAuth by principal, rejects state replay and revokes old account handles',
    async () => {
      const f = fixture(kind)
      const params = f.start()
      expect(await f.accounts.callback(kind, origin, params)).toBe(false)
      expect(await f.accounts.callback(kind, origin, params, params.get('state')!)).toBe(false)
      expect(await f.accounts.callback(kind, 'https://other.example', params, f.nonce())).toBe(false)
      expect(await f.accounts.callback(kind, origin, params, f.nonce())).toBe(true)
      expect(await f.accounts.callback(kind, origin, params, f.nonce())).toBe(false)
      expect(f.accounts.status(kind, 'alice')).toMatchObject({ status: 'connected', writeAccess: false })
      expect(f.accounts.status(kind, 'bob').status).toBe('disconnected')
      const app = communicationConnection(f.accounts, kind, 'alice')!
      expect(app.tools.every((t) => t.effect === 'read')).toBe(true)
      const persisted = JSON.stringify(
        f.store.db.prepare("select body from records where kind='communication-account'").all(),
      )
      expect(persisted).not.toContain('ACCESS')
      expect(persisted).not.toContain('ROTATING')
      for (const name of readdirSync(join(f.dir, 'setup'))) {
        expect(statSync(join(f.dir, 'setup', name)).mode & 0o077).toBe(0)
        expect(readFileSync(join(f.dir, 'setup', name), 'utf8')).not.toContain('code_verifier')
      }
      const pending = f.start(true)
      f.accounts.disconnect(kind, 'alice')
      expect(await f.accounts.callback(kind, origin, pending, f.nonce())).toBe(false)
      expect(app.isCurrent?.()).toBe(false)
      expect(communicationConnection(f.accounts, kind, 'alice')).toBeUndefined()
    },
  )
  it(kind + ' coalesces equal agent reads, and verifies the retained source again', async () => {
    const f = fixture(kind),
      app = await f.login(),
      manager = new ConnectorManager()
    manager.register(app)
    const name = 'message_get',
      args: JsonObject = kind === 'slack' ? { channel: 'C001', ts: '1.0' } : { id: 'M1' }
    const scope = manager.bind('alice', [{ connection: app.id, tool: name, where: args }]),
      tool = scope.tools[0]!
    const before = f.calls.length
    const [first, second] = await Promise.all([
      tool.execute(args, ctx),
      tool.execute(args, { ...ctx, taskId: 'b', operationId: 'b' }),
    ])
    expect(f.calls.length - before).toBe(1)
    expect(first).toEqual(second)
    expect(first).toMatchObject({ text: 'v1' })
    const proof = app.accessResource!(name, args, first)!
    await app.verifyResource!(name, proof, ctx.signal)
    f.setSubject('updated')
    await expect(app.verifyResource!(name, proof, ctx.signal)).rejects.toThrow('changed')
  })
  it(
    kind + ' exposes message writes only after explicit consent and preserves accepted or uncertain outcomes',
    async () => {
      const f = fixture(kind),
        app = await f.login(true)
      const write = app.tools.find((t) => t.name === (kind === 'slack' ? 'message_post' : 'message_send'))!
      expect(write.effect).toBe('write')
      const args: JsonObject =
        kind === 'slack'
          ? { channel: 'C001', text: 'Hi', threadTs: '1.0' }
          : { to: ['person@example.com'], subject: '标题', text: 'exact body' }
      const result = await write.execute(args, ctx)
      expect(result).toMatchObject(
        kind === 'slack'
          ? { channel: 'C001', ts: '1.0' }
          : kind === 'gmail'
            ? { messageId: 'sent' }
            : { status: 'accepted_for_delivery' },
      )
      expect(f.writes()).toBe(1)
      expect(f.calls.at(-1)?.init.method).toBe('POST')
      f.inject(() => new Response(null, { status: 503 }))
      await expect(write.execute(args, ctx)).rejects.toThrow('unknown')
      f.accounts.disconnect(kind, 'alice')
      await expect(write.execute(args, ctx)).rejects.toThrow('ended')
    },
  )
}
it('refreshes a Gmail grant once across simultaneous reads and keeps its revision stable', async () => {
  const f = fixture('gmail')
  f.setExpiry(1)
  const app = await f.login(true)
  f.setExpiry(3600)
  const tool = app.tools.find((t) => t.name === 'message_get')!
  await Promise.all([tool.execute({ id: 'M1' }, ctx), tool.execute({ id: 'M1' }, ctx)])
  expect(f.refreshes()).toBe(1)
  expect(communicationConnection(f.accounts, 'gmail', 'alice')?.revision).toBe(app.revision)
})
it('does not follow a Microsoft Graph pagination link to another mailbox', async () => {
  const f = fixture('outlook'),
    app = await f.login()
  f.inject(() =>
    response({ value: [], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/users/bob/messages?$skip=5' }),
  )
  await expect(app.tools.find((t) => t.name === 'search')!.execute({}, ctx)).rejects.toThrow('continuation')
  expect(f.calls.some((c) => c.url.pathname.includes('/users/bob'))).toBe(false)
})

it('projects Gmail previews from one correlated metadata batch and supports a one-request ID-only page', async () => {
  const f = fixture('gmail'),
    app = await f.login(),
    search = app.tools.find((t) => t.name === 'search')!
  let mismatch = false
  f.inject((url, init) => {
    if (url.pathname.endsWith('/messages'))
      return response({
        messages: [
          { id: 'M1', threadId: 'T1' },
          { id: 'M2', threadId: 'T2' },
        ],
      })
    if (url.pathname === '/batch/gmail/v1') {
      expect(url.origin).toBe('https://gmail.googleapis.com')
      expect(init.method).toBe('POST')
      expect(init.body).toContain('GET /gmail/v1/users/me/messages/M1?format=metadata')
      expect(init.body).toContain('Content-ID: <item-1>')
      const parts = [1, 0].map((i) =>
        [
          '--reply',
          'Content-Type: application/http',
          'Content-ID: <response-item-' + i + '>',
          '',
          'HTTP/1.1 200 OK',
          'Content-Type: application/json',
          '',
          JSON.stringify({
            id: mismatch ? 'M3' : 'M' + (i + 1),
            payload: { headers: [{ name: 'Subject', value: 'subject ' + i }] },
          }),
        ].join('\r\n'),
      )
      return new Response([...parts, '--reply--'].join('\r\n'), {
        headers: { 'Content-Type': 'multipart/mixed; boundary="reply"' },
      })
    }
  })
  const before = f.calls.length
  expect(await search.execute({ query: 'invoice' }, ctx)).toMatchObject({
    items: [
      { id: 'M1', subject: 'subject 0' },
      { id: 'M2', subject: 'subject 1' },
    ],
  })
  expect(f.calls.length - before).toBe(2)
  expect(await search.execute({ previews: false }, ctx)).toMatchObject({
    items: [
      { id: 'M1', threadId: 'T1' },
      { id: 'M2', threadId: 'T2' },
    ],
  })
  expect(f.calls.length - before).toBe(3)
  mismatch = true
  await expect(search.execute({}, ctx)).rejects.toThrow('another resource')
})
it('invalidates the old grant when the administrator replaces an app registration', async () => {
  const f = fixture('gmail'),
    old = await f.login()
  f.accounts.configure('gmail', 'replacement', 'different-secret')
  expect(f.accounts.status('gmail', 'alice').status).toBe('disconnected')
  expect(old.isCurrent?.()).toBe(false)
})
it('uses the Slack PKCE localhost callback for an IP-based loopback deployment', () => {
  const f = fixture('slack')
  const authorization = new URL(f.accounts.start('slack', 'alice', 'http://127.0.0.1:4600').url)
  expect(authorization.searchParams.get('redirect_uri')).toBe(
    'http://localhost:4600/api/connected-apps/slack/callback',
  )
  expect(authorization.searchParams.has('scope')).toBe(false)
  expect(authorization.searchParams.has('user_scope')).toBe(true)
})

it('loads nested Gmail attachment references and pages inline or external UTF-8 only on request', async () => {
  const f = fixture('gmail'),
    app = await f.login()
  const args = { messageId: 'M1' },
    body = Buffer.from('Schedule for May').toString('base64url')
  f.inject((url) => {
    if (url.pathname.endsWith('/attachments/A1')) return response({ data: body, size: 16 })
    if (url.pathname.endsWith('/messages/M1'))
      return response({
        id: 'M1',
        payload: {
          parts: [
            {
              parts: [
                {
                  partId: '0.1',
                  filename: 'inline.txt',
                  mimeType: 'text/plain',
                  body: { size: 16, data: body },
                },
                {
                  partId: '0.2',
                  filename: 'extern.txt',
                  mimeType: 'text/plain',
                  body: { size: 16, attachmentId: 'A1' },
                },
                {
                  partId: '0.3',
                  filename: 'raw',
                  mimeType: 'application/octet-stream',
                  body: { data: '_w' },
                },
              ],
            },
          ],
        },
      })
  })
  const list = await app.tools.find((t) => t.name === 'attachments_list')!.execute(args, ctx)
  expect(list).toMatchObject({ items: [{ partId: '0.1' }, { partId: '0.2' }, { partId: '0.3' }] })
  expect(JSON.stringify(list)).not.toContain(body)
  const read = app.tools.find((t) => t.name === 'attachment_text')!
  for (const partId of ['0.1', '0.2'])
    expect(await read.execute({ ...args, partId, offset: 9, length: 3 }, ctx)).toMatchObject({
      text: 'for',
      nextOffset: 12,
    })
  await expect(read.execute({ ...args, partId: '0.3' }, ctx)).rejects.toThrow('UTF-8')
})
it('limits Graph threads and attachment references to the selected mailbox resource', async () => {
  const f = fixture('outlook'),
    app = await f.login()
  let wrong = false
  f.inject((url) => {
    if (url.pathname.endsWith('/messages/M1/attachments/A1'))
      return response({
        id: 'A1',
        '@odata.type': '#microsoft.graph.fileAttachment',
        name: 'a.txt',
        contentBytes: Buffer.from('HELLO').toString('base64'),
      })
    if (url.pathname.endsWith('/messages/M1/attachments'))
      return response({ value: [{ id: 'A1', name: 'a.txt', size: 5 }] })
    if (url.pathname.endsWith('/messages')) {
      expect(url.searchParams.get('$filter')).toBe("conversationId eq 'C1'")
      return response({ value: [{ conversationId: wrong ? 'C2' : 'C1', id: 'M1', subject: 'hi' }] })
    }
  })
  const thread = app.tools.find((t) => t.name === 'thread_get')!
  expect(await thread.execute({ conversationId: 'C1' }, ctx)).toMatchObject({ items: [{ id: 'M1' }] })
  wrong = true
  await expect(thread.execute({ conversationId: 'C1' }, ctx)).rejects.toThrow('another conversation')
  expect(
    await app.tools.find((t) => t.name === 'attachments_list')!.execute({ messageId: 'M1' }, ctx),
  ).toMatchObject({ items: [{ id: 'A1', size: 5 }] })
  expect(
    await app.tools
      .find((t) => t.name === 'attachment_text')!
      .execute({ messageId: 'M1', attachmentId: 'A1', offset: 2 }, ctx),
  ).toMatchObject({ text: 'LLO' })
})
