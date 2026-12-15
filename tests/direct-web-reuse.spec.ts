import { expect, it } from 'vitest'
import { operationResult, type ToolResult } from '../src/chat-permissions.ts'
import { withDirectToolSurface } from '../src/direct-tool-surface.ts'
import { recordWebActivity } from '../src/web-activity.ts'
import type { ModelRequest } from '../src/model.ts'

const url = 'https://archive.example/east'
const page = (text: string) => ({ url, paragraphs: [{ p: 1, cite: 'east#p1', text }] })
const web = (body: unknown, check?: () => Promise<void>): ToolResult => {
  const raw: ToolResult = { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(body) }] }
  recordWebActivity('web-search', 'web_read', raw, check)
  return operationResult(raw)
}
const content = (r: ToolResult) => JSON.parse(r.contentItems[0]!.text!)
const text = (r: ToolResult) => content(r).pages[0].paragraphs[0].text

function pendingRead() {
  let resolve!: (result: ToolResult) => void
  const promise = new Promise<ToolResult>(done => {
    resolve = done
  })
  return { promise, resolve }
}

function client(
  next: (call: number) => ToolResult | Promise<ToolResult>,
  extra: Partial<ModelRequest> = {},
  limit = 100,
) {
  let calls = 0,
    serial = 0
  const req = withDirectToolSurface(
    {
      cwd: '/',
      managed: true,
      directTurn: true,
      instructions: 'Read',
      input: '',
      schema: {},
      tools: [
        {
          type: 'function',
          name: 'web_read',
          description: 'Read',
          inputSchema: {
            type: 'object',
            properties: { sources: { type: 'array', items: { type: 'string' } }, start: { type: 'integer' } },
            required: ['sources'],
            additionalProperties: false,
          },
        },
      ],
      retainToolResult: id => id,
      onTool: async () => next(++calls),
      ...extra,
    },
    limit,
  )
  const read = (view?: 'compact' | 'full', start?: number) =>
    req.onTool!(
      'web_read',
      { sources: [url], ...(view && { webView: view }), ...(start !== undefined && { start }) },
      'call-' + ++serial,
    )
  return { read, calls: () => calls, invoke: req.onTool! }
}

it.each([undefined, 'compact', 'full'] as const)(
  'retries after failed full refresh in view %s',
  async view => {
    const responses = [page('v1'), { url, error: 'temporarily unavailable' }, page('v2')]
    const c = client(i => web({ pages: [responses[i - 1]] }))
    expect(text(await c.read(view))).toBe('v1')
    expect(content(await c.read('full')).pages[0].error).toBe('temporarily unavailable')
    expect(text(await c.read(view))).toBe('v2')
    expect(c.calls()).toBe(3)
  },
)

it('also invalidates a previous hit when the refresh throws or fails before projection', async () => {
  const c = client(i => {
    if (i === 2) throw Error('connection lost')
    if (i === 4) return { success: false, contentItems: [{ type: 'inputText', text: 'offline' }] }
    return web({ pages: [page('v' + i)] })
  })
  await c.read()
  await expect(c.read('full')).rejects.toThrow('connection lost')
  expect(text(await c.read())).toBe('v3')
  expect((await c.read('full')).success).toBe(false)
  expect(text(await c.read())).toBe('v5')
})

it.each([true, false])(
  'an earlier slow read cannot repopulate after a newer refresh (success=%s)',
  async ok => {
    const slow = pendingRead()
    const c = client(i =>
      i === 1 ? slow.promise : web({ pages: [i === 2 && !ok ? { url, error: 'offline' } : page('v' + i)] }),
    )
    const first = c.read()
    await c.read('full')
    slow.resolve(web({ pages: [page('v1')] }))
    expect(text(await first)).toBe('v1')
    expect(text(await c.read())).toBe(ok ? 'v2' : 'v3')
    expect(c.calls()).toBe(ok ? 2 : 3)
  },
)

it('does not serve stale content during a refresh, even if requests finish out of order', async () => {
  const slow = pendingRead()
  const c = client(i => (i === 2 ? slow.promise : web({ pages: [page('v' + i)] })))
  await c.read()
  const refresh = c.read('full')
  expect(text(await c.read())).toBe('v3')
  slow.resolve(web({ pages: [page('v2')] }))
  expect(text(await refresh)).toBe('v2')
  expect(text(await c.read())).toBe('v3')
})

it('checks tool budgets and validates arguments even when a result was reused', async () => {
  const c = client(i => web({ pages: [page('v' + i)] }), {}, 3)
  await c.read()
  expect(text(await c.read())).toBe('v1')
  const invalid = await c.invoke('web_read', { sources: [url], requestId: 'unsupported' }, 'bad')
  expect(invalid.success).toBe(false)
  expect((await c.read()).contentItems[0]!.text).toContain('budget exhausted')
  expect(c.calls()).toBe(1)
})

it('programs get full results and replace earlier observations of the same direct request', async () => {
  const c = client(i => web({ pages: [page('v' + i)] }), { directCodeMode: true })
  expect(text(await c.read())).toBe('v1')
  const out = await c.invoke(
    'code_mode',
    {
      source:
        'return (await tools.web_read({sources:["https://archive.example/east"]})).contentItems[0].text',
    },
    'p',
  )
  expect(out.contentItems[0]!.text).toContain('v2')
  expect(text(await c.read())).toBe('v3')
})

it('retains a long result once and never interprets a quoted resource as the issued receipt', async () => {
  const quote = 'Example model-tool-receipt/not-a-receipt ' + 'E'.repeat(4350)
  let writes = 0
  const c = client(() => web({ pages: [page(quote)] }), {
    readDirectPage: async () => web({ pages: [] }),
    retainToolResult: id => {
      writes++
      return id
    },
  })
  expect(text(await c.read())).toBe(quote)
  expect(content(await c.read())).toMatchObject({
    resource: 'model-tool-receipt/call-1',
    status: 'duplicate_evidence',
  })
  expect(writes).toBe(1)
})

it('falls back to fetching the actual result if a reader or durable receipt is unavailable', async () => {
  for (const opts of [
    {},
    {
      readDirectPage: async () => web({ pages: [] }),
      retainToolResult: () => {
        throw Error('not saved')
      },
    },
  ]) {
    const c = client(i => web({ pages: [page('v' + i + 'x'.repeat(1600))] }), opts)
    await c.read()
    expect(text(await c.read())).toContain('v2')
    expect(c.calls()).toBe(2)
  }
})

it('keeps unrelated pagination keys apart when rechecking access or refreshing', async () => {
  let granted = true
  const c = client(i =>
    web({ pages: [page('v' + i)] }, async () => {
      if (!granted) throw Error('changed')
    }),
  )
  await c.read()
  await c.read(undefined, 10)
  granted = false
  expect(text(await c.read())).toBe('v3')
  granted = true
  expect(text(await c.read(undefined, 10))).toBe('v2')
})

it('does not keep malformed, partial, or empty page envelopes', async () => {
  for (const body of [
    { pages: [] },
    { pages: [{}] },
    { pages: [null] },
    { pages: [[]] },
    { pages: [{ ...page('old'), cache: 'stale' }] },
    { pages: [page('partial'), { url, error: 'busy' }] },
    { status: 'failed', pages: [page('failed')] },
  ]) {
    const c = client(i => web(i === 1 ? body : { pages: [page('recovered')] }))
    await c.read()
    expect(text(await c.read())).toBe('recovered')
  }
})

it('honors cancellation during the live access check', async () => {
  const controller = new AbortController()
  const c = client(() => web({ pages: [page('v1')] }, async () => controller.abort()), {
    signal: controller.signal,
  })
  await c.read()
  await expect(c.read()).rejects.toMatchObject({ name: 'AbortError' })
  expect(c.calls()).toBe(1)
})

it('bounds per-activation storage, even for many distinct reads', async () => {
  const c = client(i => web({ pages: [page('v' + i)] }), {}, 140)
  for (let i = 0; i < 129; i++) await c.read(undefined, i)
  expect(text(await c.read(undefined, 128))).toBe('v129')
  expect(text(await c.read(undefined, 0))).toBe('v130')
})

it('identifies inline pagination without changing the source, first view or full refresh', async () => {
  const body = { pages: [{ ...page('original'), snapshot: 's123', next_start: 2 }] }
  const raw = web(body)
  const c = client(() => raw)
  expect(content(await c.read())).toEqual(body)
  const again = content(await c.read())
  expect(again.pages).toEqual(body.pages)
  expect(again.roppoReuse).toContain('sources=[snapshot]')
  expect(again.roppoReuse).toContain('start=next_start')
  expect(again.resource).toBeUndefined()
  expect(content(raw)).toEqual(body)
  expect(content(await c.read('full'))).toEqual(body)
  expect(c.calls()).toBe(2)
})
