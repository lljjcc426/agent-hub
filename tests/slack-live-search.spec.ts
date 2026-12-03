import { it, expect, vi } from 'vitest'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Runtime } from '../src/runtime.ts'
import { serve } from '../src/server.ts'
import { configSchema } from '../src/config.ts'
import { SlackLiveSearch } from '../src/connected-apps/slack-live-search.ts'
import { fixture, ctx, origin, response } from './fixtures/communication-apps.ts'
import { bindCommunication } from './fixtures/communication-login.ts'

it('adds workspace search only to confirmed grants; scope and content type validation precede Slack access', async () => {
  const f = fixture('slack'),
    initial = await f.login()
  expect(initial.tools.map((t) => t.name)).not.toContain('workspace_search')
  f.returnedScopes('channels:history groups:history channels:read groups:read')
  expect(
    await f.accounts.callback('slack', origin, f.start(false, { searchAccess: 'public' }), f.nonce()),
  ).toBe(false)
  expect(initial.isCurrent?.()).toBe(true)
  f.returnedScopes(undefined)
  const app = await f.login(false, { searchAccess: 'public' })
  const search = app.tools.find((t) => t.name === 'workspace_search')!
  const count = f.calls.length
  await expect(search.execute({ query: 'q', types: ['files'] }, ctx)).rejects.toThrow(/arguments|permissions/)
  await expect(search.execute({ query: 'q', conversations: ['private_channel'] }, ctx)).rejects.toThrow(
    /arguments|permissions/,
  )
  expect(f.calls).toHaveLength(count)
  f.inject((u, init) => {
    expect(u.href).toBe('https://slack.com/api/assistant.search.context')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toMatchObject({
      query: 'q',
      channel_types: ['public_channel'],
      content_types: ['messages'],
      limit: 8,
      include_context_messages: false,
    })
    return response({
      ok: true,
      results: {
        messages: [
          {
            channel_name: 'Announcements',
            content: 'visible',
            permalink: 'https://example.slack.com/archives/C123/p123',
            context_messages: { before: ['excluded'] },
          },
        ],
      },
      response_metadata: { next_cursor: 'next' },
    })
  })
  const result = await search.execute({ query: 'q' }, ctx)
  expect(result).toMatchObject({
    items: [{ kind: 'messages', label: 'Announcements', text: 'visible' }],
    cursor: 'next',
  })
  expect(JSON.stringify(result)).not.toContain('excluded')
  expect(app.accessResource?.('workspace_search', { query: 'q' }, result)).toBeUndefined()
})
it('discovers people only with the user search scope and returns compact profile fields', async () => {
  const f = fixture('slack')
  const regular = await f.login(false, { searchAccess: 'public' })
  const regularTool = regular.tools.find((t) => t.name === 'workspace_search')!
  expect(JSON.stringify(regularTool.inputSchema)).not.toContain('"users"')
  await expect(regularTool.execute({ query: 'Mira', types: ['users'] }, ctx)).rejects.toThrow(
    'Invalid arguments',
  )
  const enabled = await f.login(false, { searchAccess: 'public', searchPeople: true })
  expect(f.auth().searchParams.get('user_scope')!.split(',')).toContain('search:read.users')
  const search = enabled.tools.find((t) => t.name === 'workspace_search')!
  expect(JSON.stringify(search.inputSchema)).toContain('"users"')
  f.inject((_url, init) => {
    expect(JSON.parse(String(init.body)).content_types).toEqual(['users'])
    return response({
      ok: true,
      results: {
        users: [
          {
            full_name: 'Mira',
            title: 'Coordinator',
            email: 'discard@example.test',
            permalink: 'https://example.slack.com/team/U1',
          },
        ],
      },
    })
  })
  const page = await search.execute({ query: 'Mira', types: ['users'] }, ctx)
  expect(page).toMatchObject({
    items: [
      { kind: 'users', label: 'Mira', text: 'Coordinator', permalink: 'https://example.slack.com/team/U1' },
    ],
  })
  expect(JSON.stringify(page)).not.toContain('discard@example.test')
  f.inject(() =>
    response({ ok: true, results: { channels: [{ name: 'Mira team' }], users: [{ full_name: 'Mira' }] } }),
  )
  const limited = await search.execute({ query: 'Mira', types: ['channels', 'users'], limit: 1 }, ctx)
  expect(limited).toMatchObject({ items: [{ kind: 'channels', label: 'Mira team' }] })
})

it('keeps live hits out of storage, shares concurrent searches, rechecks revocation, and performs optional tool-free inference only at the configured local reader', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'roppo-live-slack-'))
  const host = new Runtime(
    configSchema.parse({
      stateDir: join(dir, 'state'),
      port: 0,
      backends: {
        local: { kind: 'openai-chat', baseUrl: 'http://127.0.0.1:19100/v1', model: 'fixture-model' },
      },
      work: { network: true, sandboxDriver: 'disabled' },
      sources: [{ id: 'local', kind: 'local', cwd: dir, allowedActors: ['operator'] }],
    }),
  )
  let reads = 0,
    modelCalls = 0,
    wait = false
  let resume = () => {},
    started = () => {}
  const begin = new Promise<void>((resolve) => {
    started = resolve
  })
  const waitForRead = new Promise<void>((resolve) => {
    resume = resolve
  })
  try {
    vi.stubEnv('ROPPO_SLACK_LIVE_MODEL_BACKEND', 'local')
    await bindCommunication(
      host,
      'alice',
      'slack',
      { searchAccess: 'private', searchFiles: true },
      async (url, init) => {
        const body = JSON.parse(String(init?.body))
        if (String(url).startsWith('http://127.0.0.1:19100/')) {
          modelCalls++
          expect(body.tools).toBeUndefined()
          expect(body.store).toBe(false)
          await new Promise((resolve) => setTimeout(resolve, 15))
          expect(body.messages).toHaveLength(2)
          expect(body.messages[1].content).toContain('OnlyLiveSnippet')
          return response({
            choices: [
              { finish_reason: 'stop', message: { role: 'assistant', content: 'Live-only answer [1]' } },
            ],
          })
        }
        expect(String(url)).toBe('https://slack.com/api/assistant.search.context')
        expect(body.channel_types).toEqual(['public_channel', 'private_channel', 'im', 'mpim'])
        reads++
        if (wait) {
          started()
          await waitForRead
        } else await new Promise((resolve) => setTimeout(resolve, 15))
        return response({
          ok: true,
          results: {
            messages: [
              {
                channel_name: 'OnlyLiveChannel',
                content: 'OnlyLiveSnippet',
                permalink: 'https://invalid.example/external',
              },
            ],
            files: [
              {
                title: 'OnlyLiveFile',
                content: 'File snippet',
                permalink: 'https://example.slack.com/files/F1',
              },
            ],
          },
          response_metadata: {
            next_cursor: body.cursor ? '' : 'OnlyLiveNext',
            warnings: ['search_page_limit_reached'],
          },
        })
      },
    )
    const s = new SlackLiveSearch(() => host),
      args = { query: 'planning', types: ['messages', 'files'] as ('files' | 'messages')[] }
    const go = (o = 'alice', summarize = false) => s.page(o, { args, summarize }, () => {}, ctx.signal)
    const [a, b] = await Promise.all([go(), go()])
    expect(reads).toBe(1)
    expect(a).toEqual(b)
    expect(a.items[0]).not.toHaveProperty('permalink')
    expect(a.items[1]?.permalink).toContain('slack.com')
    expect(a.pageLimitReached).toBe(true)
    await expect(go('another')).rejects.toThrow('unavailable')
    const summarize = () =>
      s.page('alice', { args, cursor: a.cursor!, summarize: true }, () => {}, ctx.signal)
    const [one, two] = await Promise.all([summarize(), summarize()])
    expect(one.answer).toContain('Live-only answer')
    expect(two.answer).toBe(one.answer)
    expect(reads).toBe(2)
    expect(modelCalls).toBe(1)
    vi.stubEnv('ROPPO_SLACK_LIVE_MODEL_BACKEND', 'missing')
    await expect(go('alice', true)).rejects.toThrow('local search reader')
    expect(reads).toBe(2)
    wait = true
    const pending = go()
    await begin
    host.connectedApps.remove('alice', 'app:slack', 1)
    resume()
    await expect(pending).rejects.toThrow()
    const stored = JSON.stringify(host.store.db.prepare('SELECT body FROM records').all())
    for (const value of [
      'OnlyLiveSnippet',
      'OnlyLiveChannel',
      'OnlyLiveFile',
      'OnlyLiveNext',
      'Live-only answer',
      'invalid.example',
    ])
      expect(stored).not.toContain(value)
  } finally {
    resume()
    await host.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
it('serves Slack hits only to a same-origin signed-in browser, returns no-store, and propagates provider rate limits without a retry', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'roppo-live-http-')),
    net = globalThis.fetch
  const h = new Runtime(
    configSchema.parse({
      stateDir: join(dir, 'state'),
      port: 0,
      work: { network: true, sandboxDriver: 'disabled' },
      sources: [{ id: 'local', kind: 'local', cwd: dir, allowedActors: ['operator'] }],
    }),
  )
  const server = await serve(h),
    base = new URL(server.url).origin
  const post = (path: string, body: unknown, headers: Record<string, string>) =>
    net(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
  let reads = 0
  try {
    const pair = await post('/pair', { code: new URL(server.operatorUrl).hash.slice(6) }, { origin: base })
    const cookie = pair.headers.get('set-cookie')!.split(';')[0]!
    await bindCommunication(h, 'local-operator', 'slack', { searchAccess: 'public' }, async () => {
      reads++
      return reads === 1
        ? Response.json({ ok: true, results: { messages: [{ content: 'OnlyBrowser' }] } })
        : new Response(null, { status: 429, headers: { 'retry-after': '12' } })
    })
    const path = '/api/connected-apps/slack/search',
      args = { args: { query: 'launch' } }
    expect(
      (
        await post(path, args, {
          origin: base,
          authorization: 'Bearer ' + readFileSync(server.tokenPath, 'utf8').trim(),
        })
      ).status,
    ).toBe(403)
    expect((await post(path, args, { origin: 'https://unrelated.example', cookie })).status).toBe(403)
    expect((await post(path, args, { cookie })).status).toBe(403)
    expect(reads).toBe(0)
    const ok = await post(path, args, { origin: base, cookie })
    expect(ok.status).toBe(200)
    expect(ok.headers.get('cache-control')).toContain('no-store')
    expect(await ok.json()).toMatchObject({ items: [{ text: 'OnlyBrowser' }] })
    const limited = await post(path, args, { origin: base, cookie })
    expect(limited.status).toBe(429)
    expect((await limited.json()).error).toContain('12')
    expect(reads).toBe(2)
  } finally {
    await server.shutdown()
    rmSync(dir, { recursive: true, force: true })
  }
})
