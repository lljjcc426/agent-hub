import { describe, expect, it } from 'vitest'
import { operationResult, type ToolResult } from '../src/chat-permissions.ts'
import { contextProjection, recall } from '../src/backends/context.ts'
import { responsesInstructions } from '../src/backends/direct-instructions.ts'
import { directAssistantInstructions } from '../src/direct-instructions.ts'
import { withTeamPrompt, type TeamNode } from '../src/direct-team-template.ts'
import { withDirectToolSurface } from '../src/direct-tool-surface.ts'
import { observeDirectAccess } from '../src/direct-tool-results.ts'
import { webEvidenceKind, webIndex } from '../src/direct-web-results.ts'
import { messageInput } from '../src/direct-assistant-tools.ts'
import { recordWebActivity } from '../src/web-activity.ts'
import type { ModelRequest } from '../src/model.ts'

const base: ModelRequest = {
  cwd: '/',
  managed: true,
  directTurn: true,
  instructions: directAssistantInstructions + ' Current grants.',
  input: 'CURRENT_TASK',
  schema: {},
}
const wrap = (value: unknown): ToolResult => ({
  success: true,
  contentItems: [{ type: 'inputText', text: JSON.stringify(value) }],
})
const search = (n = 5000) => ({
  queries: [
    { query: 'primary record', status: 'ok' },
    { query: 'other', status: 'failed' },
  ],
  candidates: [
    {
      url: 'https://archive.example/item',
      title: '公报',
      snippet: 'a'.repeat(119) + '🌱' + 'b'.repeat(n),
      engines: ['a'],
      queries: [0],
    },
  ],
})
function fixture(
  raw: ToolResult,
  tool = 'web_search',
  connection = 'web-search',
  budget = 64 * 1024,
  name = 'direct_connector_read',
) {
  const saved: ToolResult[] = [],
    inputs: unknown[] = []
  const req = withDirectToolSurface({
    ...base,
    directCodeMode: true,
    isReadOnlyTool: name => name === 'connector_tool_call',
    contextBudget: { toolReserveBytes: budget, maxBytes: 200000, outputReserveBytes: 5000 },
    tools: [
      { type: 'function', name: 'resource_read', description: 'Read retained evidence', inputSchema: {type:'object'} },
      {
        type: 'function',
        name,
        description: 'Read',
        inputSchema: {
          type: 'object',
          properties: {
            queries: {}, urls: {}, index: {}, arguments: {}, connection: {}, tool: {},
            requestId: {}, start: {}, query: {}, limit: {},
          },
          additionalProperties: false,
        },
      },
    ],
    retainToolResult: (id, r) => {
      saved.push(r as ToolResult)
      return id
    },
    onTool: async (_, args) => {
      inputs.push(args)
      observeDirectAccess({ connection, tool, revision: 'fixture' })
      recordWebActivity(connection, tool, raw)
      return operationResult(raw)
    },
  })
  const call = async (args = {}, id = 'c1') => req.onTool!(name, args, id)
  return { req, call, inputs, saved }
}
const value = (r: ToolResult) => JSON.parse(r.contentItems[0]!.text!)

it('preserves Kaggle references for large search results without copying the full model card', async () => {
  const hit = { ref: 'tensorflow/bert', title: 'BERT', url: 'https://www.kaggle.com/models/tensorflow/bert' }
  const raw = wrap({ models: [{ ...hit, description: 'x'.repeat(8000) }] })
  const f = fixture(raw, 'list_models', '@kaggle', 65536, 'connector_tool_call')
  expect(value(await f.call())).toMatchObject({ resultSuccess: true, resource: 'model-tool-receipt/c1', preview: [hit] })
  expect(f.saved).toEqual([raw])
})

it.each([
  ['get_hackathon_write_up', { id: 13, write_up: { id: 29, content_state: 'DRAFT', message: 'x'.repeat(4000) } },
    { hackathonWriteUpId: 13, writeUpId: 29, state: 'DRAFT' }],
  ['search_competition_submissions', { submissions: [{ ref: 31, status: 'COMPLETE', total_bytes: '42', description: 'x'.repeat(4000) }] },
    { ref: 31, status: 'COMPLETE', bytes: '42' }],
  ['list_submission_episodes', { episodes: [{ id: 7, agents: [{ submission_id: 31, team_name: 'x'.repeat(4000) }, { submission_id: 37, index: 1 }] }] },
    { episodeId: 7, agents: [{ submissionId: 31, agentIndex: 0 }, { submissionId: 37, agentIndex: 1 }] }],
] as const)('keeps the next Kaggle IDs in the retained %s preview', async (tool, body, expected) => {
  const raw = wrap(body)
  const f = fixture(raw, tool, '@kaggle', 65536, 'connector_tool_call')
  expect(value(await f.call()).preview).toEqual([expected])
  expect(f.saved).toEqual([raw])
})

it('keeps the Kaggle search result link and version when the document body is retained', async () => {
  const raw = wrap({ documents: [{
    title: 'MATH-500', slug: 'math-500', document_type: 'BENCHMARK',
    enriched_info: { url: '/benchmarks/open-benchmarks/math-500' },
    benchmark_document: { current_published_version_number: 2, current_published_version_description: 'x'.repeat(8000) },
  }] })
  const f = fixture(raw, 'search_content', '@kaggle', 65536, 'connector_tool_call')
  expect(value(await f.call()).preview).toEqual([{
    title: 'MATH-500', slug: 'math-500', type: 'BENCHMARK',
    url: 'https://www.kaggle.com/benchmarks/open-benchmarks/math-500', versionNumber: 2,
  }])
})

describe('Direct web observations', () => {
  it.each(['direct_connector_read', 'connector_tool_call'])(
    'delivers exact authorized %s results and retains once',
    async (name) => {
      const raw = wrap(search())
      const f = fixture(raw, 'web_search', 'web-search', 65536, name)
      const r = await f.call()
      expect(r).toEqual(raw)
      expect(webEvidenceKind(r)).toBe('search')
      expect(f.saved).toEqual([raw])
      const pinned = await f.call({ webView: 'full' })
      expect(pinned).toEqual(raw)
      expect(webEvidenceKind(pinned)).toBeUndefined()
      expect(f.inputs).toEqual([{}, {}])
      expect((await f.call({ webView: 'bogus' })).success).toBe(false)
    },
  )
  const bigPages = () => ({
    pages: [{
      url: 'https://archive.example/east', source: 'https://archive.example/east',
      paragraphs: [
        { p: 1, cite: 'east#p1', text: '终审确认本馆借阅。'.repeat(160) },
        { p: 22, cite: 'east#p22', text: '东馆2025年度到馆人数终审为6732人，原初报6784人作废，终审均不含线上。' },
      ],
    }],
  })
  it('retains stale status and literal checks through compact and indexed projections', async () => {
    const check = { p: 1, method: 'literal_only', missing_numbers: ['123ms'] }
    const pages = bigPages().pages.map(page => ({ ...page, cache: 'stale', check, reader: 'x'.repeat(512) }))
    const f = fixture(wrap({ pages }), 'web_read', 'web-search', 65536, 'web_read')
    const r = await f.call({ webView: 'compact' })
    expect(value(r).pages[0]).toMatchObject({ cache: 'stale', check })
    expect(value(r).pages[0].reader).toBeUndefined()
    const index = JSON.parse(webIndex(r, 'read', 'c1')!)
    expect(index.entries[0]).toMatchObject({ cache: 'stale', check })
  })
  it('returns a pointer instead of refetching an identical web read in one activation', async () => {
    const f = fixture(wrap(bigPages()), 'web_read', 'web-search', 65536, 'web_read')
    const first = await f.call({ urls: ['https://archive.example/east'] }, 'c1')
    expect(first.success).toBe(true)
    expect(webEvidenceKind(first)).toBe('read')
    const again = await f.call({ urls: ['https://archive.example/east'] }, 'c2')
    expect(f.inputs).toEqual([{ urls: ['https://archive.example/east'] }])
    expect(value(again)).toMatchObject({
      status: 'duplicate_evidence', tool: 'web_read', duplicateOfCallId: 'c1',
    })
    expect(again.contentItems[0]!.text!.length).toBeLessThan(first.contentItems[0]!.text!.length)
    expect(webEvidenceKind(again)).toBeUndefined()
    expect(value(again).notice).toContain('resource_read with resource model-tool-receipt/c1')
    await f.call({ urls: ['https://archive.example/west'] }, 'c3')
    expect(f.inputs).toHaveLength(2)
    // An explicit full view remains the agent's fresh-fetch escape hatch.
    await f.call({ urls: ['https://archive.example/east'], webView: 'full' }, 'c4')
    expect(f.inputs).toHaveLength(3)
    expect(f.inputs[2]).toEqual({ urls: ['https://archive.example/east'] })
    // Every explicit full view is a fresh fetch, never a replay.
    await f.call({ urls: ['https://archive.example/east'], webView: 'full' }, 'c5')
    expect(f.inputs).toHaveLength(4)
  })
  it('reuses short evidence verbatim instead of replacing it with a pointer', async () => {
    const f = fixture(wrap({
      queries: [{ query: 'primary record', status: 'ok' }],
      candidates: [{ url: 'https://archive.example/item', title: '公报', snippet: '终审' }],
    }))
    const first = await f.call({ queries: ['primary record'] }, 'c1')
    expect(first.contentItems[0]!.text!.length).toBeLessThan(1024)
    const again = await f.call({ queries: ['primary record'] }, 'c2')
    expect(f.inputs).toHaveLength(1)
    expect(again).toEqual(first)
    expect(value(again).candidates[0].url).toBe('https://archive.example/item')
  })
  it('does not dedup a page failure, so the same read can recover afterwards', async () => {
    const raw = wrap({ pages: [{ url: 'https://archive.example/east', error: '403' }] })
    const f = fixture(raw, 'web_read')
    await f.call({ urls: ['https://archive.example/east'] }, 'c1')
    const retry = await f.call({ urls: ['https://archive.example/east'] }, 'c2')
    expect(f.inputs).toHaveLength(2)
    expect(value(retry).pages[0]).toMatchObject({ error: '403' })
    raw.contentItems = [{ type: 'inputText', text: JSON.stringify(bigPages()) }]
    const recovered = await f.call({ urls: ['https://archive.example/east'] }, 'c3')
    expect(f.inputs).toHaveLength(3)
    expect(value(recovered).pages[0].paragraphs[1]).toMatchObject({ cite: 'east#p22' })
    const again = await f.call({ urls: ['https://archive.example/east'] }, 'c4')
    expect(f.inputs).toHaveLength(3)
    expect(value(again)).toMatchObject({ status: 'duplicate_evidence', duplicateOfCallId: 'c3' })
  })
  const versionedPages = (figure: string) => ({
    pages: [{ url: 'https://archive.example/east', paragraphs: [
      { p: 22, cite: 'east#p22', text: '东馆终审为' + figure + '人。' }] }],
  })
  const versionedLarge = (figure: string) => ({
    pages: [{ url: 'https://archive.example/east', paragraphs: [
      { p: 1, cite: 'east#p1', text: '档案记录。'.repeat(200) },
      { p: 22, cite: 'east#p22', text: '东馆终审为' + figure + '人。' }] }],
  })
  it('fetches fresh data on every explicit full view (v1 then v2)', async () => {
    const raw = wrap(versionedPages('6732'))
    const f = fixture(raw, 'web_read', 'web-search', 65536, 'web_read')
    const args = { urls: ['https://archive.example/east'], webView: 'full' }
    const first = await f.call(args, 'c1')
    expect(value(first).pages[0].paragraphs[0].text).toContain('6732')
    raw.contentItems = [{ type: 'inputText', text: JSON.stringify(versionedPages('6800')) }]
    const second = await f.call(args, 'c2')
    expect(f.inputs).toHaveLength(2)
    expect(value(second).pages[0].paragraphs[0].text).toContain('6800')
  })
  it('reuses the latest full result for a later normal read (v1, v2, v2)', async () => {
    const versioned = (figure: string) => ({
      pages: [{ url: 'https://archive.example/east', paragraphs: [
        { p: 1, cite: 'east#p1', text: '档案记录。'.repeat(200) },
        { p: 22, cite: 'east#p22', text: '东馆终审为' + figure + '人。' }] }],
    })
    const raw = wrap(versioned('6732'))
    const f = fixture(raw, 'web_read', 'web-search', 65536, 'web_read')
    const url = 'https://archive.example/east'
    const first = await f.call({ urls: [url] }, 'c1')
    expect(value(first).pages[0].paragraphs[1].text).toContain('6732')
    raw.contentItems = [{ type: 'inputText', text: JSON.stringify(versioned('6800')) }]
    const full = await f.call({ urls: [url], webView: 'full' }, 'c2')
    expect(value(full).pages[0].paragraphs[1].text).toContain('6800')
    const again = await f.call({ urls: [url] }, 'c3')
    expect(f.inputs).toHaveLength(2)
    expect(value(again)).toMatchObject({ status: 'duplicate_evidence', duplicateOfCallId: 'c2' })
  })
  it('does not reuse failed searches, but reuses a genuine zero result', async () => {
    const ok = {
      queries: [{ query: 'primary record', status: 'ok' }],
      candidates: [{ url: 'https://archive.example/item', title: '公报', snippet: '终审' }],
    }
    const allFailed = wrap({ queries: [{ query: 'primary record', status: 'failed' }], candidates: [] })
    const f1 = fixture(allFailed, 'web_search')
    await f1.call({ queries: ['primary record'] }, 'c1')
    await f1.call({ queries: ['primary record'] }, 'c2')
    expect(f1.inputs).toHaveLength(2)
    allFailed.contentItems = [{ type: 'inputText', text: JSON.stringify(ok) }]
    expect(value(await f1.call({ queries: ['primary record'] }, 'c3')).candidates).toHaveLength(1)
    await f1.call({ queries: ['primary record'] }, 'c4')
    expect(f1.inputs).toHaveLength(3)

    const partial = wrap({
      queries: [{ query: 'primary record', status: 'ok' }, { query: 'other', status: 'failed' }],
      candidates: ok.candidates,
    })
    const f2 = fixture(partial, 'web_search')
    await f2.call({ queries: ['primary record', 'other'] }, 'c1')
    await f2.call({ queries: ['primary record', 'other'] }, 'c2')
    expect(f2.inputs).toHaveLength(2)

    const zero = wrap({ queries: [{ query: 'primary record', status: 'ok' }], candidates: [] })
    const f3 = fixture(zero, 'web_search')
    const firstZero = await f3.call({ queries: ['primary record'] }, 'c1')
    const againZero = await f3.call({ queries: ['primary record'] }, 'c2')
    expect(f3.inputs).toHaveLength(1)
    expect(againZero).toEqual(firstZero)
  })
  it('executes again in a fresh activation after a refresh (new surface)', async () => {
    const f1 = fixture(wrap(bigPages()), 'web_read')
    const first = await f1.call({ urls: ['https://archive.example/east'] }, 'c1')
    expect(value(first).status).toBeUndefined()
    const f2 = fixture(wrap(bigPages()), 'web_read')
    const afterRefresh = await f2.call({ urls: ['https://archive.example/east'] }, 'c9')
    expect(f2.inputs).toHaveLength(1)
    expect(value(afterRefresh)).toEqual(bigPages())
  })
  it('reuses the retained stub for restricted readers without refetching', async () => {
    const huge = { pages: [{ url: 'https://archive.example/east', paragraphs: [
      { p: 1, cite: 'east#p1', text: '录。'.repeat(4000) }] }] }
    const f = fixture(wrap(huge), 'web_read', 'web-search', 2048)
    const first = await f.call({ urls: ['https://archive.example/east'] }, 'c1')
    expect(value(first)).toMatchObject({ status: 'retained', resource: 'model-tool-receipt/c1' })
    expect(first.contentItems[0]!.text).toContain('resource_read using resource')
    const again = await f.call({ urls: ['https://archive.example/east'] }, 'c2')
    expect(f.inputs).toHaveLength(1)
    expect(again).toEqual(first)
  })
  it('shares one evidence version across views (compact, full, compact)', async () => {
    const raw = wrap(versionedLarge('6732'))
    const f = fixture(raw, 'web_read', 'web-search', 65536, 'web_read')
    const url = 'https://archive.example/east'
    const compact = await f.call({ urls: [url], webView: 'compact' }, 'c1')
    expect(value(compact).pages[0].paragraphs[1].text).toContain('6732')
    raw.contentItems = [{ type: 'inputText', text: JSON.stringify(versionedLarge('6800')) }]
    const full = await f.call({ urls: [url], webView: 'full' }, 'c2')
    expect(value(full).pages[0].paragraphs[1].text).toContain('6800')
    const again = await f.call({ urls: [url], webView: 'compact' }, 'c3')
    expect(value(again).pages[0].paragraphs[1].text).toContain('6800')
    expect(value(again).pages[0].paragraphs[1].text).not.toContain('6732')
  })
  it('shares one evidence version across views (normal, compact, normal)', async () => {
    const raw = wrap(versionedLarge('6732'))
    const f = fixture(raw, 'web_read', 'web-search', 65536, 'web_read')
    const url = 'https://archive.example/east'
    const first = await f.call({ urls: [url] }, 'c1')
    expect(value(first).pages[0].paragraphs[1].text).toContain('6732')
    raw.contentItems = [{ type: 'inputText', text: JSON.stringify(versionedLarge('6800')) }]
    const compact = await f.call({ urls: [url], webView: 'compact' }, 'c2')
    expect(value(compact).pages[0].paragraphs[1].text).toContain('6800')
    const again = await f.call({ urls: [url] }, 'c3')
    expect(value(again).pages[0].paragraphs[1].text).toContain('6800')
    expect(value(again).pages[0].paragraphs[1].text).not.toContain('6732')
  })
  it('reuses every view without refetching while the source is unchanged', async () => {
    const f = fixture(wrap(versionedPages('6732')), 'web_read', 'web-search', 65536, 'web_read')
    const url = 'https://archive.example/east'
    await f.call({ urls: [url] }, 'c1')
    await f.call({ urls: [url], webView: 'compact' }, 'c2')
    const again = await f.call({ urls: [url] }, 'c3')
    expect(f.inputs).toHaveLength(2)
    expect(value(again).pages[0].paragraphs[0].text).toContain('6732')
  })
  it('gives a scoped member a tool_result resource it can actually read back', async () => {
    const sized = (filler: string) => wrap({ pages: [{ url: 'https://archive.example/east', paragraphs: [
      { p: 1, cite: 'east#p1', text: filler },
      { p: 22, cite: 'east#p22', text: '东馆终审为6732人。' }] }] })
    for (const raw of [sized('档案。'.repeat(150)), sized('档案。'.repeat(600))]) {
      expect(Buffer.byteLength(raw.contentItems[0]!.text!)).toBeGreaterThan(1024)
      const saved = new Map<string, ToolResult>(), inputs: unknown[] = []
      const req = withDirectToolSurface({
        ...base,
        tools: [{
          type: 'function', name: 'web_read', description: 'Read',
          inputSchema: { type: 'object', properties: { urls: {} }, additionalProperties: false },
        }],
        retainToolResult: (id, r) => { saved.set('model-tool-receipt/' + id, r as ToolResult); return id },
        readDirectPage: async (args) => {
          const page = args as { resource: string; offset: number; limit: number }
          const retained = saved.get(page.resource)
          if (!retained) return { success: false, contentItems: [{ type: 'inputText' as const, text: 'unknown resource' }] }
          const text = retained.contentItems[0]!.text!
          return { success: true, contentItems: [{ type: 'inputText' as const, text: text.slice(page.offset, page.offset + page.limit) }] }
        },
        onTool: async (_name, args) => {
          inputs.push(args)
          recordWebActivity('web-search', 'web_read', raw)
          return operationResult(raw)
        },
      })
      const first = await req.onTool!('web_read', { urls: ['https://archive.example/east'] }, 'c1')
      expect(first.success).toBe(true)
      const again = await req.onTool!('web_read', { urls: ['https://archive.example/east'] }, 'c2')
      expect(inputs).toHaveLength(1)
      const shown = value(again)
      expect(shown).toMatchObject({ status: 'duplicate_evidence', duplicateOfCallId: 'c1', resource: 'model-tool-receipt/c1' })
      expect(shown.notice).toContain('tool_result with resource model-tool-receipt/c1')
      const readBack = await req.onTool!('tool_result', { resource: shown.resource, offset: 0, limit: 8000 }, 'c3')
      expect(readBack.success).toBe(true)
      expect(readBack.contentItems[0]!.text).toContain('6732')
      expect(readBack.contentItems[0]!.text).toContain('east#p22')
    }
  })
  it('ignores requestId when deduping connector web calls, but never dedups failures', async () => {
    const f = fixture(wrap(bigPages()), 'web_read', 'web-search', 65536, 'connector_tool_call')
    const args = (requestId: string) => ({
      connection: 'web-search', tool: 'web_read',
      arguments: { urls: ['https://archive.example/east'] }, requestId,
    })
    await f.call(args('r1'), 'c1')
    const again = await f.call(args('r2'), 'c2')
    expect(f.inputs).toHaveLength(1)
    expect(value(again)).toMatchObject({ status: 'duplicate_evidence', duplicateOfCallId: 'c1' })
    expect(value(again).notice).toContain('a new requestId')
    const failed = fixture({
      success: false,
      contentItems: [{ type: 'inputText', text: 'boom' }],
    } as ToolResult)
    await failed.call({ queries: ['primary record'] }, 'c1')
    await failed.call({ queries: ['primary record'] }, 'c2')
    expect(failed.inputs).toHaveLength(2)
  })
  it('normalizes object order but preserves array order and nested request IDs', async () => {
    const f = fixture(wrap(versionedPages('6732')), 'web_read', 'web-search', 65536, 'connector_tool_call')
    const base = {connection: 'web-search', tool: 'web_read'}
    await f.call({...base, requestId: 'a', arguments: {sources: ['a', 'b'], requestId:'original'}}, 'c1')
    await f.call({...base, requestId: 'b', arguments: {requestId:'original', sources: ['a', 'b']}}, 'c2')
    expect(f.inputs).toHaveLength(1)
    await f.call({...base, requestId: 'c', arguments: {sources: ['b', 'a'], requestId:'original'}}, 'c3')
    await f.call({...base, requestId: 'd', arguments: {sources: ['a', 'b'], requestId:'changed'}}, 'c4')
    expect(f.inputs).toHaveLength(3)
  })

  it('retries partial search results and excludes lookalike tools from reuse', async () => {
    const body = {queries: [{query:'q',status:'ok'}], candidates: []}
    for (const f of [
      fixture(wrap({ ...body, queries: [{query:'q',status:'partial'}] })),
      fixture(wrap(body), 'web_search', 'other'),
      fixture(wrap(body), 'other'),
    ]) {
      await f.call({index:0},'c1')
      await f.call({index:0},'c2')
      expect(f.inputs).toHaveLength(2)
    }
  })
  it('keeps query failures and links, marks omitted fields, and does not split Unicode or modify the original', async () => {
    const data = search(18000),
      f = fixture(wrap(data))
    const shown = value(await f.call())
    expect(shown.candidates[0]).toEqual({
      url: data.candidates[0]!.url,
      title: '公报',
      snippet: 'a'.repeat(119) + '…',
      queries: [0],
    })
    expect(shown.queries).toEqual(data.queries)
    expect(shown.roppoOriginal).toMatchObject({ resource: 'model-tool-receipt/c1', reader: 'resource_read' })
    expect(value(f.saved[0]!)).toEqual(data)
    expect(value(await f.call({ webView: 'full' }))).toMatchObject({ status: 'retained' })
    expect(value(await fixture(wrap(search())).call({ webView: 'compact' }))).toHaveProperty('roppoOriginal')
  })
  it('never truncates a page, a citation or a negative result for the first view', async () => {
    const pages = [
      {
        url: 'https://archive.example',
        title: '表',
        paragraphs: [{ p: 3, text: '不含在线。'.repeat(462), cite: 'abc#3' }],
      },
      { source: 'https://other.example', error: '403' },
    ]
    const data = { pages },
      r = await fixture(wrap(data), 'web_read').call()
    expect(value(r)).toEqual(data)
    expect(webEvidenceKind(r)).toBe('read')
    const big = { pages: [...pages, ...pages] }
    expect(value(await fixture(wrap(big), 'web_read').call()).status).toBe('retained')
    expect(value(await fixture(wrap(data), 'web_read', 'web-search', 4096).call()).status).toBe('retained')
  })
  it('does not widen other grants, malformed results, mixed content, errors or programs', async () => {
    const raw = wrap(search())
    for (const f of [
      fixture(raw, 'web_search', 'other'),
      fixture(raw, 'other'),
      fixture(wrap({ candidates: search().candidates })),
      fixture({ ...raw, success: false }),
      fixture({ ...raw, contentItems: [...raw.contentItems, ...raw.contentItems] }),
    ]) {
      expect(value(await f.call()).status).toBe('retained')
    }
    const f = fixture(wrap(search(16000)))
    const out = await f.req.onTool!(
      'code_mode',
      {
        source:
          'const r=await tools.direct_connector_read({});return JSON.parse(r.contentItems[0].text).candidates[0].snippet.length',
      },
      'program',
    )
    expect(out.success).toBe(true)
    expect(out.contentItems[0]?.text).toContain('16121')
    expect(f.saved).toEqual([])
  })
})

function history(count: number, parallel = false) {
  const effects: Record<string, { webEvidence?: 'search' | 'read'; result: ToolResult }> = {}
  const messages: any[] = []
  for (let n = 0; n < count; n++) {
    const id = 'c' + n,
      result = wrap(search(5000 + n))
    effects[id] = { webEvidence: 'search', result }
    if (!parallel || n === 0) messages.push({ type: 'function_call', call_id: id })
    messages.push({
      type: 'function_call_output',
      call_id: id,
      output: [{ type: 'input_text', text: result.contentItems[0]!.text }],
    })
  }
  return { effects, messages, turns: [{ id: 't', wireStart: 0 }] }
}
const indexes = (messages: any[]) =>
  messages.filter((m) => m.output?.[0].text.includes('evidence_index')).map((m) => m.call_id)
it('advances the wire index in stable groups, only after first exposure; full recall is exact', () => {
  for (const [count, expected] of [
    [5, 0],
    [6, 4],
    [7, 4],
    [9, 4],
    [10, 8],
  ] as const) {
    const h = history(count),
      original = JSON.stringify(h)
    const result = contextProjection(h, 1e6, '', 'auto')
    expect(indexes(result.messages)).toEqual(Array.from({ length: expected }, (_, i) => 'c' + i))
    expect(JSON.stringify(h)).toEqual(original)
    expect(indexes(contextProjection(h, 1e6).messages)).toEqual([])
    expect(indexes(contextProjection(h, 1e6, '', 'full').messages)).toEqual([])
    expect(JSON.parse(value(recall(h, { callId: 'c0', limit: 16000 })).text)).toEqual(h.effects.c0!.result)
  }
  expect(indexes(contextProjection(history(10, true), 1e6, '', 'auto').messages)).toEqual([])
})
it('coalesces warm prefix changes, honors memory pressure and never expands a committed group on a cache miss', () => {
  const warm = (count: number) => {
    const h = history(count)
    Object.assign(h.effects.c5!, {webPrefixCached: true})
    return h
  }
  expect(indexes(contextProjection(warm(6), 1e6, '', 'auto').messages)).toHaveLength(0)
  expect(indexes(contextProjection(warm(9), 1e6, '', 'auto').messages)).toHaveLength(0)
  expect(indexes(contextProjection(warm(10), 1e6, '', 'auto').messages)).toHaveLength(8)
  expect(indexes(contextProjection(warm(11), 1e6, '', 'auto').messages)).toHaveLength(8)
  expect(indexes(contextProjection(warm(6), 24000, '', 'auto').messages)).toHaveLength(4)
  expect(indexes(contextProjection(warm(6), 24000, '', 'full').messages)).toHaveLength(0)
  const aged = warm(6)
  const responseStarts: number[] = []
  Object.assign(aged.turns[0]!, { responseStarts })
  for (let i = 0; i < 4; i++) {
    responseStarts.push(aged.messages.length)
    aged.messages.push({ role: 'assistant', content: 'Checking other sources' })
  }
  expect(indexes(contextProjection(aged, 1e6, '', 'auto').messages)).toHaveLength(4)
  const resumed = warm(6)
  resumed.turns.push({id:'followup',wireStart:resumed.messages.length})
  resumed.messages.push({role:'user',content:'Review the findings'})
  expect(indexes(contextProjection(resumed, 1e6, '', 'auto').messages)).toHaveLength(4)
  const paired = warm(10)
  Object.assign(paired.effects.c9!, {webPrefixCached: true})
  Object.assign(paired.turns[0]!, {responseStarts:[12,14,16,18]})
  expect(indexes(contextProjection(paired, 1e6, '', 'auto').messages)).toHaveLength(8)
})
it('focuses prior observations only and retains pinned details, role messages, citations and error pages', () => {
  const h = history(3)
  h.effects.c0!.webEvidence = 'read'
  const data = {
    pages: [
      {
        title: '表',
        url: 'https://archive.example',
        paragraphs: [
          { cite: 'a#3', p: 3, text: 'body'.repeat(2000) },
          { cite: 'a#4', p: 4, text: '仅限到馆' },
        ],
      },
      { url: 'https://a.example', error: '404' },
    ],
  }
  h.effects.c0!.result = wrap(data)
  h.messages[1].output[0].text = JSON.stringify(data)
  delete h.effects.c1!.webEvidence
  h.turns.push({ id: 'next', wireStart: 4 })
  h.messages.push({ role: 'assistant', content: 'Known report.' })
  const wire = contextProjection(h, 1e6, '', 'focused').messages
  expect(indexes(wire)).toEqual(['c0'])
  const index = JSON.parse(wire[1].output[0].text)
  expect(index.entries[0].paragraphs).toEqual([
    { p: 3, cite: 'a#3', omitted: true },
    { p: 4, cite: 'a#4', text: '仅限到馆' },
  ])
  expect(index.entries[1].error).toBe('404')
  expect(wire.at(-1)).toEqual(h.messages.at(-1))
  expect(messageInput.parse({ id: 'researcher', message: 'continue', history: 'full' })).toMatchObject({
    history: 'full',
  })
  expect(messageInput.safeParse({ list: true, history: 'focused' }).success).toBe(false)
  expect(messageInput.safeParse({ scope: 'peer', id: 'abc', message: 'resume', history: 'full' }).success).toBe(
    false,
  )
})
it('only moves stable host text on the verified Responses path, never mutable Todo, grants or refreshes', () => {
  const node: TeamNode = {
    id: 'a',
    description: 'Reader',
    instructions: 'ROLE_BODY',
    todo: [{ id: 'a', title: 'INITIAL_TASK' }],
    children: [],
  }
  const endpoint = 'https://api.openai.com/v1',
    model = 'gpt-6.2-sol'
  const initial = withTeamPrompt(base, node, undefined, true),
    resume = withTeamPrompt(base, node, { revision: 2, items: [] }, true)
  const layout = responsesInstructions(initial, model, endpoint, initial.instructions)!
  const next = responsesInstructions(resume, model, endpoint, resume.instructions)!
  expect(layout.developer).toEqual(next.developer)
  expect(JSON.stringify(layout.developer)).toContain('ROLE_BODY')
  expect(JSON.stringify(layout.developer)).not.toMatch(/INITIAL_TASK|CURRENT_TASK|Current grants|completed\)/)
  expect(layout.instructions).toContain('INITIAL_TASK')
  expect(layout.instructions).not.toContain('ROLE_BODY')
  expect(next.instructions).toContain('0/0 completed')
  expect(next.instructions).toContain('Current grants')
  expect(responsesInstructions(initial, model, endpoint, 'changed')).toBeUndefined()
  expect(responsesInstructions(initial, 'other', endpoint, initial.instructions)).toBeUndefined()
  expect(responsesInstructions(initial, model, 'https://gateway.example', initial.instructions)).toBeUndefined()
  expect(
    responsesInstructions({ ...initial, directTurn: false }, model, endpoint, initial.instructions),
  ).toBeUndefined()
})
