import assert from 'node:assert/strict'
import test from 'node:test'
import { createHostedToolSurface, McpSessionPool } from '../dist/index.js'

test('fixed provider catalogs discover allowed actions and page exact Unicode schemas within the wire budget', async () => {
  const tools = Array.from({ length: 40 }, (_, i) => ({
    name: 'service_' + i,
    description: 'Action for record ' + i,
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'integer' } },
      additionalProperties: false,
    },
  }))
  tools[37].inputSchema.properties.id.description = '定位🚉'.repeat(650)
  const invoked = []
  const surface = createHostedToolSurface({
    tools,
    inline: ['service_0'],
    threshold: 20,
    maxCalls: 100,
    pageBytes: 640,
    codeMode: true,
    read: (name) => name !== 'service_38',
    invoke: async (name, args, id) => {
      invoked.push({ name, args, id })
      return { ok: true, value: args.id }
    },
    text: (value, ok) => ({ ok, value }),
    programInput: (result) => result,
  })
  const names = surface.tools.map((t) => t.name)
  assert.deepEqual(names, [
    'service_0',
    'tool_search',
    'tool_read',
    'tool_write',
    'tool_describe',
    'code_mode',
  ])
  const matches = JSON.parse((await surface.call('tool_search', { query: 'service_37' }, 'search')).value)
  assert.equal(matches[0].name, 'service_37')
  assert.ok(matches.length <= 3)
  assert.ok(matches.every((m) => !('inputSchema' in m)))
  let definition = '',
    offset = 0
  do {
    const result = await surface.call('tool_describe', { name: 'service_37', offset }, 'page-' + offset)
    assert.ok(result.ok)
    assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 640)
    const page = JSON.parse(result.value)
    assert.equal(page.offset, offset)
    definition += page.text
    offset = page.nextOffset
  } while (offset !== null)
  assert.deepEqual(JSON.parse(definition), tools[37])
  assert.equal((await surface.call('service_37', { id: 1 }, 'unoffered')).ok, false)
  assert.equal((await surface.call('tool_read', { name: 'service_38', args: { id: 1 } }, 'wrong')).ok, false)
  assert.equal(
    (await surface.call('tool_write', { name: 'service_38', args: { id: 'bad' } }, 'schema')).ok,
    false,
  )
  await surface.call('tool_write', { name: 'service_38', args: { id: 42 } }, 'valid')
  assert.deepEqual(invoked, [{ name: 'service_38', args: { id: 42 }, id: 'valid' }])
})

test('a program and each nested business call consume the same activation budget', async () => {
  const names = []
  const surface = createHostedToolSurface({
    tools: [{ name: 'fetch_item', description: 'Fetch', inputSchema: { type: 'object' } }],
    inline: [],
    threshold: 20,
    maxCalls: 2,
    pageBytes: 1024,
    codeMode: true,
    read: () => true,
    text: (value, ok) => ({ ok, value }),
    programInput: (result) => result,
    invoke: async (name, _args, id) => {
      names.push(id)
      return { ok: true, value: name }
    },
  })
  const result = await surface.call(
    'code_mode',
    { source: 'await tools.fetch_item({}); return await tools.fetch_item({});' },
    'batch',
  )
  assert.equal(result.ok, false)
  assert.deepEqual(names, ['batch:code:1'])
  assert.equal((await surface.call('fetch_item', {}, 'extra')).ok, false)
})

test('a cancelled waiter cannot close a shared MCP handshake and a replaced generation cannot escape', async () => {
  const pool = new McpSessionPool()
  const requests = []
  const open = (signal) => new Promise((resolve) => requests.push({ signal, resolve }))
  const a = new AbortController(),
    b = new AbortController()
  const first = pool.get('docs', 'one', open, a.signal)
  const second = pool.get('docs', 'one', open, b.signal)
  a.abort()
  await assert.rejects(first)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].signal.aborted, false)
  const updated = pool.get('docs', 'two', open, b.signal)
  assert.equal(requests[0].signal.aborted, true)
  let closed = 0
  const old = {
    isCurrent: () => true,
    close: async () => {
      closed++
    },
  }
  const current = { ...old }
  requests[0].resolve(old)
  requests[1].resolve(current)
  await assert.rejects(second)
  assert.equal(await updated, current)
  await pool.close()
  assert.equal(closed, 2)
})

test('queued tool calls run under the submitting task context', async () => {
  const { AsyncLocalStorage } = await import('node:async_hooks')
  const { ToolDispatch } = await import('../dist/tools/dispatch.js')
  const context = new AsyncLocalStorage(),
    dispatch = new ToolDispatch()
  let release
  const barrier = new Promise((resolve) => {
    release = resolve
  })
  const one = context.run('first', () =>
    dispatch.run(false, async () => {
      await barrier
      return context.getStore()
    }),
  )
  const two = context.run('second', () => dispatch.run(false, () => context.getStore()))
  release()
  assert.deepEqual(await Promise.all([one, two]), ['first', 'second'])
})
