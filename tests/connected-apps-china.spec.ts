import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { ConnectorManager, ToolOutcomeUnknownError, type JsonObject, type ToolContext } from '#roppo-harness'
import { Runtime } from '../src/runtime.ts'
import { configSchema } from '../src/config.ts'
import { FeishuSource, type FeishuRequest } from '../plugins/feishu/feishu.ts'
import { DingtalkSource } from '../src/connectors/dingtalk.ts'
import { WecomSource } from '../src/connectors/wecom.ts'
import {
  chinaBindingId,
  chinaConnection,
  chinaResources,
  chinaSources,
  chinaResourceKey,
} from '../src/connected-apps/china.ts'
import { stableDigest } from '../src/sources.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})
const ctx: ToolContext = {
  principal: 'owner',
  runId: 'run',
  taskId: 'task',
  operationId: 'op',
  signal: new AbortController().signal,
}
const groups = ['oc_primary', 'oc_second']
const idEnv = 'ROPPO_CHINA_TEST_ID',
  secretEnv = 'ROPPO_CHINA_TEST_SECRET'
function fixture(kind: 'feishu' | 'dingtalk' | 'wecom', resource = 'office/oc_primary', api?: FeishuRequest) {
  vi.stubEnv(idEnv, 'fixture-id')
  vi.stubEnv(secretEnv, 'fixture-secret')
  const cwd = mkdtempSync(join(tmpdir(), 'roppo-china-'))
  const config = configSchema.parse({
    stateDir: join(cwd, 'state'),
    sources: [
      {
        id: 'office',
        kind,
        cwd,
        allowedActors: ['alice'],
        listenScopes: groups,
        ...(kind === 'feishu'
          ? { feishu: { appIdEnv: idEnv, appSecretEnv: secretEnv, chats: groups } }
          : kind === 'dingtalk'
            ? { options: { dingtalk: { appIdEnv: idEnv, appSecretEnv: secretEnv } } }
            : { wecom: { botIdEnv: idEnv, secretEnv: secretEnv, chats: groups } }),
      },
    ],
  })
  const entry = config.sources[0]!
  const source =
    kind === 'feishu'
      ? new FeishuSource(entry, api)
      : kind === 'wecom'
        ? new WecomSource(entry)
        : new DingtalkSource(entry)
  const host = new Runtime(config, {
    sources: [source],
    model: {
      async run() {
        throw Error('Unexpected model invocation')
      },
    },
  })
  cleanups.push(async () => {
    await host.close()
    rmSync(cwd, { recursive: true, force: true })
  })
  const app = chinaConnection(host, kind, ctx.principal, resource)!
  const run = (name: string, args: JsonObject = {}, signal = ctx.signal) =>
    app.tools.find((tool) => tool.name === name)!.execute(args, { ...ctx, signal })
  function record(id: string, group = groups[0]!, actor = 'alice', proved = true, text = 'meeting ' + id) {
    const thread = kind === 'feishu' ? group + ':om_' + id : 'group:' + encodeURIComponent(group)
    const trigger = source.trigger({ id, thread, text, scope: group, addressed: false }, actor)
    trigger.meta = { chat: group, chatType: 'group', messageId: 'om_' + id }
    trigger.channel!.address = { chat: group, messageId: 'om_' + id }
    host.store.triggers.save(trigger)
    if (proved)
      host.store.put('source-native-proof', trigger.id, { hash: stableDigest(trigger), at: Date.now() })
    return trigger
  }
  return { source, host, app, run, record }
}

it.each(['feishu', 'dingtalk', 'wecom'] as const)(
  '%s limits message search, reads and writes to the selected group and current members',
  async (kind) => {
    const { host, app, run, record, source } = fixture(kind)
    expect(chinaResources(host, kind).map((group) => group.value)).toEqual(groups.map((id) => 'office/' + id))
    const admitted = record('one')
    const outside = record('outside', groups[1])
    record('other', groups[0], 'intruder')
    record('unverified', groups[0], 'alice', false)
    const result = await run('messages_search', { query: 'meet', limit: 2 })
    expect(result).toMatchObject({ items: [{ id: admitted.id, excerpt: 'meeting one' }] })
    const saved = app.accessResource!('messages_search', {}, result)!
    const read = vi.spyOn(source, 'read').mockResolvedValue({ text: 'longer message' })
    expect(await run('message_read', { id: admitted.id, offset: 1, limit: 4 })).toMatchObject({
      text: 'onge',
    })
    await expect(run('message_read', { id: outside.id })).rejects.toThrow()
    expect(read).toHaveBeenCalledTimes(1)
    const deliver = vi.spyOn(source, 'deliver').mockImplementation(async (message, binding) => {
      expect(message.channel).toEqual(admitted.channel)
      binding?.authorize()
      return {
        providerAccepted: true,
        messageId: message.id,
        thread: message.channel.thread,
        remoteMessageId: 'ack',
        contentDigest: stableDigest(message.text),
      }
    })
    expect(await run('reply', { id: admitted.id, text: 'ok' })).toEqual({
      status: 'accepted',
      messageId: 'ack',
    })
    await expect(run('reply', { id: outside.id, text: 'outside' })).rejects.toThrow()
    expect(deliver).toHaveBeenCalledTimes(1)
    await app.verifyResource!('messages_search', saved, ctx.signal)
    host.store.put('source-invalid-trigger', admitted.id, { reason: 'deleted' })
    await expect(app.verifyResource!('messages_search', saved, ctx.signal)).rejects.toThrow()
    vi.stubEnv(secretEnv, 'changed')
    expect(app.isCurrent!()).toBe(false)
    expect(chinaBindingId(host, kind, 'office/oc_primary')).not.toBe(app.revision)
  },
)

it('shares a Feishu page between child agents and propagates permission revocation through the source transport', async () => {
  let finish!: () => void, started!: () => void
  const awaiting = new Promise<void>((resolve) => {
    started = resolve
  })
  const api: FeishuRequest = vi.fn(async (_method, path, _body, signal) => {
    if (!path.includes('/blocks?')) throw Error('Unexpected API')
    started()
    await new Promise<void>((resolve) => {
      finish = resolve
    })
    signal?.throwIfAborted()
    return {
      items: [
        {
          block_id: 'block',
          block_type: 2,
          text: { elements: [{ text_run: { content: 'owned document' } }] },
        },
      ],
      has_more: false,
    }
  })
  const { app } = fixture('feishu', 'office/https://tenant.feishu.cn/docx/OnlyThis', api)
  const manager = new ConnectorManager()
  manager.register(app)
  const scope = manager.bind(ctx.principal, [{ connection: app.id, tool: 'document_read' }])
  const one = scope.narrow([{ connection: app.id, tool: 'document_read', where: { limit: 2 } }])
  const two = scope.narrow([{ connection: app.id, tool: 'document_read', where: { limit: 2 } }])
  const read = one.tools[0]!.execute({ limit: 2 }, { ...ctx, taskId: 'child-1' })
  await awaiting
  const concurrent = two.tools[0]!.execute({ limit: 2 }, { ...ctx, taskId: 'child-2' })
  finish()
  const [a, b] = await Promise.all([read, concurrent])
  expect(a).toEqual(b)
  expect(a).toMatchObject({ items: [{ text: 'owned document' }] })
  expect(api).toHaveBeenCalledTimes(1)
  const key = app.accessResource!('document_read', { limit: 2 }, a)!
  const abort = new AbortController()
  const verify = app.verifyResource!('document_read', key, abort.signal)
  await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(2))
  abort.abort()
  finish()
  await expect(verify).rejects.toThrow()
})

it('resolves a selected Wiki document, validates the provider response on replay, and preserves uncertain replies', async () => {
  let title = 'Visible'
  const api: FeishuRequest = vi.fn(async (method, path) => {
    if (path === 'wiki/v2/spaces/get_node?token=WikiPage')
      return { node: { obj_type: 'docx', obj_token: 'ReadThisDoc' } }
    if (path === 'docx/v1/documents/ReadThisDoc')
      return { document: { document_id: 'ReadThisDoc', revision_id: 5, title } }
    if (method === 'GET' && path === 'im/v1/messages/om_one')
      return {
        items: [{ message_id: 'om_one', chat_id: 'oc_primary', body: { content: '{"text":"meeting one"}' } }],
      }
    throw Error('Provider connection lost')
  })
  const { app, source, host, run, record } = fixture(
    'feishu',
    'office/https://team.feishu.cn/wiki/WikiPage',
    api,
  )
  const data = await run('document_info')
  expect(data).toEqual({ id: 'ReadThisDoc', revision: 5, title: 'Visible' })
  const key = app.accessResource!('document_info', {}, data)!
  await app.verifyResource!('document_info', key, ctx.signal)
  title = 'Changed'
  await expect(app.verifyResource!('document_info', key, ctx.signal)).rejects.toThrow()
  expect(
    chinaConnection(host, 'feishu', ctx.principal, 'office/https://example.com/docx/test'),
  ).toBeUndefined()
  const chat = chinaConnection(host, 'feishu', ctx.principal, 'office/oc_primary')!,
    t = record('one')
  const reply = chat.tools.find((t) => t.name === 'reply')!
  await expect(reply.execute({ id: t.id, text: 'ok' }, ctx)).rejects.toBeInstanceOf(ToolOutcomeUnknownError)
  expect(source).toBeInstanceOf(FeishuSource)
})

it('queries only the selected Feishu base table and columns with provider-side filtering and paging', async () => {
  const api: FeishuRequest = vi.fn(async (method, path, body) => {
    if (method === 'GET' && path.startsWith('bitable/v1/apps/OneBase/tables/tblOne/fields?'))
      return {
        items: [
          { field_name: 'Title', type: 1 },
          { field_name: 'Status', type: 3 },
        ],
      }
    expect(method).toBe('POST')
    expect(path).toBe('bitable/v1/apps/OneBase/tables/tblOne/records/search?page_size=3&page_token=second')
    expect(body).toEqual({
      field_names: ['Title'],
      filter: { conjunction: 'and', conditions: [{ field_name: 'Status', operator: 'is', value: ['Open'] }] },
    })
    return {
      items: [{ record_id: 'record', fields: { Title: 'Work', Hidden: 'private' } }],
      has_more: true,
      page_token: 'third',
    }
  })
  const canonical = 'office/https://team.feishu.cn/base/OneBase?table=tblOne'
  expect(
    chinaResourceKey('feishu', 'office/https://team.feishu.cn/base/OneBase/?t=share&table=tblOne#x'),
  ).toBe(canonical)
  expect(chinaResourceKey('feishu', 'office/oc_primary')).toBe('office/oc_primary')
  const { run, app } = fixture('feishu', canonical, api)
  expect(app.tools.map((t) => t.name)).toEqual(['table_fields', 'table_records'])
  expect(await run('table_fields')).toMatchObject({ items: [{ name: 'Title' }, { name: 'Status' }] })
  expect(
    await run('table_records', {
      fields: ['Title'],
      equals: { field: 'Status', value: 'Open' },
      cursor: 'second',
      limit: 3,
    }),
  ).toEqual({ items: [{ id: 'record', fields: { Title: 'Work' } }], next: 'third' })
  await expect(run('table_records', { table: 'other', fields: ['Title'] })).rejects.toThrow()
  expect(api).toHaveBeenCalledTimes(2)
})

it('offers document permissions at QR registration and uses the group index after opening an existing database', async () => {
  const { feishuRegistrationOptions } = await import('../src/feishu-pairing.ts')
  const options = feishuRegistrationOptions(ctx.signal, () => {})
  expect(options.addons?.scopes?.tenant).toEqual(
    expect.arrayContaining(['docx:document:readonly', 'wiki:wiki:readonly', 'bitable:app:readonly']),
  )
  const { host, run, record } = fixture('dingtalk')
  host.store.put('entry-label', 'office', { scopes: [{ id: groups[0], label: 'Engineering' }] })
  expect(chinaResources(host, 'dingtalk')[0]!.label).toContain('Engineering')
  // A sparse query advances across a bounded window even when the first page has no matches.
  record('older', groups[0], 'alice', true, 'only matching phrase')
  for (let n = 0; n < 101; n++) record('unrelated' + n)
  const plan = host.store.db
    .prepare(
      "EXPLAIN QUERY PLAN SELECT rowid,id FROM records WHERE kind='trigger' AND json_extract(body,'$.source')=? AND json_extract(body,'$.meta.chat')=? AND rowid<? ORDER BY rowid DESC LIMIT 100",
    )
    .all('office', groups[0]!, Number.MAX_SAFE_INTEGER)
  expect(JSON.stringify(plan)).toContain('office_chat_messages')
  const first = (await run('messages_search', { query: 'matching' })) as JsonObject
  expect(first.items).toEqual([])
  expect(typeof first.next).toBe('number')
  expect(await run('messages_search', { query: 'matching', before: first.next! })).toMatchObject({
    items: [{ id: 'office:older' }],
  })
})

it('exposes only app receipt and delegated work status on generic resources, including previously cached pages', async () => {
  const { host } = fixture('feishu')
  const secret = 'private connected app result'
  host.store.put('tool-receipt', 'private-call', {
    id: 'private-call',
    connection: 'app:gmail',
    tool: 'message_get',
    state: 'complete',
    result: { value: secret },
  })
  host.store.put('model-tool-receipt', 'private-projection', {
    id: 'private-projection',
    connectorAccess: [{ connection: 'app:gmail' }],
    result: { text: secret },
  })
  host.store.put('work', 'private-job', {
    id: 'private-job',
    kind: 'agent',
    state: 'completed',
    createdAt: 1,
    result: secret,
    appEvidence: [{ connection: 'app:gmail' }],
  })
  for (const resource of ['tool-call/private-call', 'job/private-job']) {
    const cursor = 'old-' + resource
    host.store.put('resource-page', cursor, {
      resource,
      principal: '{}',
      text: secret,
      expires: Date.now() + 60000,
    })
    const visible = await host.resources.read({ resource })
    expect(JSON.stringify(visible)).not.toContain(secret)
    expect(JSON.stringify(visible)).toContain('complete')
    await expect(host.resources.read({ resource, cursor })).rejects.toThrow()
  }
  expect(JSON.stringify(await host.resources.read({ resource: 'jobs' }))).not.toContain(secret)
  expect(JSON.stringify(host.status().work)).not.toContain(secret)
  await expect(host.resources.read({ resource: 'model-tool-receipt/private-projection' })).rejects.toThrow(
    'Direct',
  )
})

it('advertises only authenticated-capable bot sources and permits a Feishu document binding without any IM groups', async () => {
  const { host, source } = fixture('feishu')
  const base = source.config,
    resource = 'documents/https://team.feishu.cn/docx/Shared'
  const add = (id: string, options: Record<string, unknown>) => {
    const config = configSchema.shape.sources.element.parse({ ...base, id, ...options })
    host.sourceRegistry.validate(config)
    host.config.sources.push(config)
    host.sources.set(
      id,
      new FeishuSource(config, async (_method, path) => {
        expect(path).toBe('docx/v1/documents/Shared')
        return { document: { document_id: 'Shared', title: 'Shared document' } }
      }),
    )
  }
  add('old-cli', { feishu: { ...base.feishu, cli: 'lark-cli' } })
  add('missing-secret', { feishu: { ...base.feishu, appSecretEnv: 'ROPPO_CHINA_TEST_MISSING_SECRET' } })
  add('disabled', { enabled: false })
  add('im-only', { resourceAccess: { files: false } })
  add('documents', {
    capabilities: { events: false, replies: false, resources: true },
    feishu: { ...base.feishu, chats: [] },
  })
  expect(chinaSources(host, 'feishu').map((s) => s.id)).toEqual(['office', 'im-only', 'documents'])
  const inventory = () => host.connectedApps.inventory(ctx.principal).apps.find((a) => a.kind === 'feishu')!
  const current = inventory()
  expect(current.connection.status).toBe('connected')
  expect(current.sources.map((s) => s.id)).toEqual(['office', 'documents'])
  expect(current.resources.map((s) => s.value)).toEqual([
    'office/oc_primary',
    'office/oc_second',
    'im-only/oc_primary',
    'im-only/oc_second',
  ])
  host.connectedApps.save(ctx.principal, 'feishu', resource, 0)
  const app = host.connectedApps.open(
    ctx.principal,
    host.connectedApps.settings(ctx.principal).bindings[0]!,
  )!.provider
  expect(await app.tools.find((t) => t.name === 'document_info')!.execute({}, ctx)).toMatchObject({
    title: 'Shared document',
  })
  vi.stubEnv(secretEnv, '')
  expect(inventory()).toMatchObject({
    connection: { status: 'disconnected' },
    resources: [],
    sources: [],
    bindings: [{ current: false }],
  })
})

it('requires an explicit document-only choice when a Feishu QR connection selects no groups', async () => {
  const { feishuGroupSelection } = await import('../src/feishu-pairing.ts')
  const id = '9bb81f66-59e7-4c54-9d17-899c4e583d79'
  expect(feishuGroupSelection.safeParse({ id, groups: [] }).success).toBe(false)
  expect(feishuGroupSelection.safeParse({ id, groups: [], documentsOnly: true }).success).toBe(true)
  expect(feishuGroupSelection.safeParse({ id, groups: ['oc_group'], documentsOnly: true }).success).toBe(
    false,
  )
})

it('applies a scanned Feishu bot without any groups, persists document-only permissions, and lists the resulting source', async () => {
  const { FeishuPairing } = await import('../src/feishu-pairing.ts')
  const { Onboarding } = await import('../src/onboarding.ts')
  const { loadManagedConfig } = await import('../src/managed-config.ts')
  const { host } = fixture('feishu')
  const id = '2e2dbb32-2a00-44ee-a325-b5ef4943bd90'
  const file = join(host.config.stateDir, 'paired.json'),
    env = 'AGENTHUB_SETUP_' + id.replaceAll('-', '').toUpperCase()
  vi.stubEnv(env + '_APP', undefined)
  vi.stubEnv(env + '_SECRET', undefined)
  writeFileSync(
    file,
    JSON.stringify({ id, appId: 'cli_scanned', secret: 'test-scanned-secret', brand: 'feishu' }),
    { mode: 0o600 },
  )
  const paths: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = new URL(url).pathname
      paths.push(path)
      if (path.endsWith('/auth/v3/tenant_access_token/internal'))
        return Response.json({ code: 0, tenant_access_token: 'shortlived' })
      if (path.endsWith('/bot/v3/info'))
        return Response.json({ code: 0, bot: { open_id: 'ou_scanned', app_name: 'Docs' } })
      if (path.endsWith('/im/v1/chats'))
        return Response.json({ code: 0, data: { items: [], has_more: false } })
      throw Error('Unexpected Feishu API ' + path)
    }),
  )
  const pair = new FeishuPairing(() => host, new Onboarding(() => host), file)
  const prepared = await pair.prepare({ id, groups: [], documentsOnly: true })
  const connected = await pair.apply(
    prepared,
    async (config) => {
      loadManagedConfig(config)
      const next = config.sources.find((s) => s.id === 'feishu-qr-' + id)!
      host.sourceRegistry.validate(next)
      host.config.sources.push(next)
      host.sources.set(next.id, new FeishuSource(next))
    },
    () => {},
  )
  expect(connected).toMatchObject({ stage: 'connected', groupCount: 0, memberRequired: false })
  const source = host.config.sources.find((s) => s.id === connected.sourceId)!
  expect(source).toMatchObject({
    capabilities: { resources: true, events: false, replies: false },
    feishu: { chats: [], liveEvents: false, directMessages: false },
  })
  expect(chinaSources(host, 'feishu')).toContainEqual({ id: source.id, label: 'Docs', documents: true })
  expect(paths.some((path) => path.includes('/im/v1/messages'))).toBe(false)
})
