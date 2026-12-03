import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import {
  createModelProvider,
  defaultModelBaseUrl,
  parseModelProtocol,
  runHarness,
  SqliteRunStore,
} from '../dist/index.js'

const localKey = 'fixture-credential'
const tool = {
  name: 'lookup',
  description: 'Read one input',
  effect: 'read',
  inputSchema: {
    type: 'object',
    required: ['n'],
    properties: { n: { type: 'integer' } },
    additionalProperties: false,
  },
  execute: async ({ n }) => 'value-' + n,
}
const args = [{ n: 1 }, { n: 2 }]
const gParts = [
  { thought: true, text: 'not a public delta', thoughtSignature: 'opaque-1' },
  { functionCall: { id: 'g-1', name: tool.name, args: args[0] }, thoughtSignature: 'opaque-2' },
  { functionCall: { name: tool.name, args: args[1] } },
]
const aBlocks = [
  { type: 'thinking', thinking: 'reasoning', signature: 'sig' },
  ...args.map((input, i) => ({ type: 'tool_use', id: 'a-' + i, name: tool.name, input })),
]
const rItems = [
  { type: 'reasoning', summary: [], id: 'rs1', encrypted_content: 'cipher' },
  {
    type: 'message',
    role: 'assistant',
    phase: 'commentary',
    content: [{ type: 'output_text', text: 'checking', annotations: [] }],
  },
  ...args.map((input, i) => ({
    type: 'function_call',
    call_id: 'r-' + i,
    name: tool.name,
    arguments: JSON.stringify(input),
  })),
]
const chatCalls = args.map((input, i) => ({
  type: 'function',
  id: 'c-' + i,
  function: { name: tool.name, arguments: JSON.stringify(input) },
}))
const gemUsage = {
  promptTokenCount: 12,
  candidatesTokenCount: 3,
  thoughtsTokenCount: 2,
  cachedContentTokenCount: 2,
  totalTokenCount: 17,
}
const claudeUsage = {
  input_tokens: 7,
  cache_creation_input_tokens: 3,
  cache_read_input_tokens: 2,
  output_tokens: 5,
}
const respUsage = {
  input_tokens: 12,
  output_tokens: 5,
  input_tokens_details: { cached_tokens: 2 },
  total_tokens: 17,
}
const chatUsage = {
  prompt_tokens: 12,
  completion_tokens: 5,
  prompt_tokens_details: { cached_tokens: 2 },
  total_tokens: 17,
}

function jsonOutput(protocol, first) {
  switch (protocol) {
    case 'gemini':
      return {
        candidates: [
          {
            index: 0,
            content: { role: 'model', parts: first ? gParts : [{ text: '已完成' }] },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: gemUsage,
      }
    case 'anthropic':
      return {
        type: 'message',
        role: 'assistant',
        stop_reason: first ? 'tool_use' : 'end_turn',
        usage: claudeUsage,
        content: first ? aBlocks : [{ type: 'text', text: '已完成' }],
      }
    case 'responses':
      return {
        status: 'completed',
        usage: respUsage,
        output: first
          ? rItems
          : [
              {
                type: 'message',
                role: 'assistant',
                phase: 'final_answer',
                content: [{ type: 'output_text', text: '已完成' }],
              },
            ],
      }
    case 'chat-completions':
      return {
        usage: chatUsage,
        choices: [
          {
            finish_reason: first ? 'tool_calls' : 'stop',
            message: first
              ? {
                  role: 'assistant',
                  content: null,
                  reasoning_content: 'opaque chat state',
                  tool_calls: chatCalls,
                }
              : { role: 'assistant', content: '已完成' },
          },
        ],
      }
  }
}

function streamOutput(protocol, first) {
  if (protocol === 'responses')
    return [
      ...(first ? [] : [{ type: 'response.output_text.delta', delta: '已完成' }]),
      { type: 'response.completed', response: jsonOutput(protocol, first) },
    ]
  if (protocol === 'gemini')
    return [
      { candidates: [{ content: { role: 'model', parts: first ? gParts : [{ text: '已' }] } }] },
      {
        candidates: [
          {
            ...(first ? {} : { content: { role: 'model', parts: [{ text: '完成' }] } }),
            finishReason: 'STOP',
          },
        ],
        usageMetadata: gemUsage,
      },
    ]
  if (protocol === 'anthropic') {
    const blocks = first ? aBlocks : [{ type: 'text', text: '已完成' }]
    return [
      {
        type: 'message_start',
        message: { type: 'message', role: 'assistant', usage: { ...claudeUsage, output_tokens: 1 } },
      },
      ...blocks.flatMap((block, index) => {
        let start = block,
          deltas = []
        if (block.type === 'tool_use') {
          start = { ...block, input: {} }
          deltas = ['{"n":', block.input.n + '}'].map((partial_json) => ({
            type: 'input_json_delta',
            partial_json,
          }))
        } else if (block.type === 'text') {
          start = { type: 'text', text: '' }
          deltas = [{ type: 'text_delta', text: block.text }]
        } else {
          start = { type: 'thinking', thinking: '' }
          deltas = [
            { type: 'thinking_delta', thinking: block.thinking },
            { type: 'signature_delta', signature: block.signature },
          ]
        }
        return [
          { type: 'content_block_start', index, content_block: start },
          ...deltas.map((delta) => ({ type: 'content_block_delta', index, delta })),
          { type: 'content_block_stop', index },
        ]
      }),
      {
        type: 'message_delta',
        delta: { stop_reason: first ? 'tool_use' : 'end_turn' },
        usage: { output_tokens: 5 },
      },
      { type: 'message_stop' },
    ]
  }
  return [
    {
      choices: [
        {
          index: 0,
          delta: first
            ? {
                role: 'assistant',
                reasoning_content: 'opaque chat state',
                tool_calls: chatCalls.map((call, index) => ({
                  index,
                  ...call,
                  function: { name: call.function.name, arguments: '{"n":' },
                })),
              }
            : { role: 'assistant', content: '已' },
        },
      ],
    },
    {
      choices: [
        {
          index: 0,
          delta: first
            ? { tool_calls: args.map(({ n }, index) => ({ index, function: { arguments: n + '}' } })) }
            : { content: '完成' },
          finish_reason: first ? 'tool_calls' : 'stop',
        },
      ],
    },
    { choices: [], usage: chatUsage },
    '[DONE]',
  ]
}

async function fixture(t, handler) {
  const requests = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const value of req) chunks.push(value)
    requests.push({ path: req.url, headers: req.headers, body: JSON.parse(Buffer.concat(chunks)) })
    try {
      await handler(res, requests.length)
    } catch (error) {
      res.destroy(error)
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  })
  return { baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', requests }
}

function sendStream(res, events) {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  // Use SSE comments, CRLF, and deliberately cross UTF-8/chunk boundaries.
  const payload = Buffer.from(
    ': keepalive\r\n\r\n' +
      events
        .map((value) => 'data: ' + (typeof value === 'string' ? value : JSON.stringify(value)) + '\r\n\r\n')
        .join(''),
  )
  for (let offset = 0; offset < payload.length; offset += 7) res.write(payload.subarray(offset, offset + 7))
  res.end()
}

for (const protocol of ['gemini', 'responses', 'anthropic', 'chat-completions']) {
  for (const stream of [false, true]) {
    test(
      protocol +
        (stream ? ' SSE' : ' JSON') +
        ' preserves parallel call identity, native state and reported usage',
      async (t) => {
        const { baseUrl, requests } = await fixture(t, (res, count) => {
          if (stream) sendStream(res, streamOutput(protocol, count === 1))
          else
            res
              .writeHead(200, { 'content-type': 'application/json' })
              .end(JSON.stringify(jsonOutput(protocol, count === 1)))
        })
        const counted = []
        const provider = createModelProvider({
          tokenCounter: { id: 'wire-fixture', count(body) { counted.push(body); return {tokens:12, kind:'exact'} } },
          protocol,
          baseUrl,
          model: 'fixture',
          apiKey: localKey,
          stream,
        })
        const store = new SqliteRunStore(':memory:')
        t.after(() => store.close())
        const deltas = []
        const observed = {
          ...provider,
          step: (request) =>
            provider.step({
              ...request,
              onText: (delta) => {
                deltas.push(delta)
              },
            }),
        }
        const run = await runHarness({
          provider: observed,
          store,
          tools: [tool],
          principal: 'user',
          prompt: 'find them',
          instructions: 'S',
          scopeKey: 'test',
          requestId: protocol,
          limits: { maxSteps: 2, maxToolCalls: 2 },
        })
        assert.equal(run.status, 'completed', run.output)
        assert.equal(run.output, '已完成')
        assert.equal(deltas.join(''), '已完成')
        assert.equal(requests.length, 2)
        assert.deepEqual(counted, requests.map(r => r.body))
        const [first, second] = requests,
          body = second.body
        assert.equal(store.events('user', run.runId).filter((e) => e.type === 'tool.completed').length, 2)
        const usage = store
          .events('user', run.runId)
          .filter((e) => e.type === 'model.completed')
          .map((e) => e.data.usage)
        assert.equal(usage.length, 2)
        assert.ok(
          usage.every((u) => u.inputTokens === 12 && u.outputTokens === 5 && u.cachedInputTokens === 2),
        )
        switch (protocol) {
          case 'gemini':
            assert.equal(
              first.path,
              '/v1/models/fixture:' + (stream ? 'streamGenerateContent?alt=sse' : 'generateContent'),
            )
            assert.equal(first.headers['x-goog-api-key'], localKey)
            assert.deepEqual(
              first.body.tools[0].functionDeclarations[0].parametersJsonSchema,
              tool.inputSchema,
            )
            assert.deepEqual(body.systemInstruction.parts, [{ text: 'S' }])
            assert.deepEqual(body.contents.at(-2).parts, gParts)
            assert.deepEqual(
              body.contents.at(-1).parts.map((p) => p.functionResponse),
              [
                { name: 'lookup', id: 'g-1', response: { output: 'value-1' } },
                { name: 'lookup', response: { output: 'value-2' } },
              ],
            )
            break
          case 'responses':
            assert.equal(first.path, '/v1/responses')
            assert.equal(first.headers.authorization, 'Bearer ' + localKey)
            assert.equal(first.body.store, false)
            assert.deepEqual(body.input.slice(2, 6), rItems)
            assert.deepEqual(
              body.input.slice(-2).map((x) => x.call_id),
              ['r-0', 'r-1'],
            )
            break
          case 'anthropic':
            assert.equal(first.path, '/v1/messages')
            assert.equal(first.headers['x-api-key'], localKey)
            assert.equal(first.headers['anthropic-version'], '2023-06-01')
            assert.deepEqual(body.messages.at(-2).content, aBlocks)
            assert.deepEqual(
              body.messages.at(-1).content.map((x) => x.tool_use_id),
              ['a-0', 'a-1'],
            )
            break
          default:
            assert.equal(first.path, '/v1/chat/completions')
            assert.equal(body.messages.at(-3).reasoning_content, 'opaque chat state')
            assert.deepEqual(
              body.messages.slice(-2).map((x) => x.tool_call_id),
              ['c-0', 'c-1'],
            )
        }
      },
    )
  }
  test(protocol + ' truncated stream cannot authorize a tool invocation', async (t) => {
    const { baseUrl } = await fixture(t, (res) => sendStream(res, streamOutput(protocol, true).slice(0, -1)))
    const provider = createModelProvider({ protocol, baseUrl, model: 'fixture', stream: true })
    const store = new SqliteRunStore(':memory:')
    t.after(() => store.close())
    let writes = 0
    const run = await runHarness({
      provider,
      store,
      tools: [{ ...tool, effect: 'write', execute: async () => ++writes }],
      principal: 'u',
      prompt: 'go',
      scopeKey: 'test',
      requestId: 'k',
    })
    assert.equal(run.status, 'failed', run.output)
    assert.equal(writes, 0)
  })
}

test('selects documented default endpoints and rejects invalid wire configurations', () => {
  assert.equal(parseModelProtocol(), 'chat-completions')
  assert.equal(
    defaultModelBaseUrl(parseModelProtocol('gemini')),
    'https://generativelanguage.googleapis.com/v1beta',
  )
  assert.throws(() => parseModelProtocol('constructor'))
  assert.throws(() =>
    createModelProvider({ protocol: 'gemini', model: '../', baseUrl: defaultModelBaseUrl('gemini') }),
  )
})

test('Gemini keeps host generation options in its binding and rejects reserved overrides', async (t) => {
  const { createGeminiProvider } = await import('../dist/index.js')
  const { baseUrl, requests } = await fixture(t, (res) =>
    res.end(JSON.stringify(jsonOutput('gemini', false))),
  )
  const options = {
    model: 'fixture',
    baseUrl,
    headers: { 'x-request-class': 'test' },
    generationConfig: { temperature: 0 },
  }
  const provider = createGeminiProvider(options)
  assert.notEqual(createGeminiProvider({ ...options, generationConfig: { temperature: 1 } }).id, provider.id)
  assert.notEqual(
    createGeminiProvider({ ...options, headers: { 'x-request-class': 'production' } }).id,
    provider.id,
  )
  assert.throws(
    () => createGeminiProvider({ ...options, headers: { 'X-Goog-Api-Key': 'blocked' } }),
    /reserved/,
  )
  assert.throws(
    () => createGeminiProvider({ ...options, generationConfig: { maxOutputTokens: 8192 } }),
    /owned/,
  )
  await provider.step({
    messages: [{ role: 'user', content: 'test' }],
    tools: [],
    signal: new AbortController().signal,
  })
  assert.equal(requests[0].headers['x-request-class'], 'test')
  assert.equal(requests[0].body.generationConfig.temperature, 0)
})

test('Gemini keeps signed final text parts across independent session turns', async (t) => {
  const parts = [{ text: 'one', thoughtSignature: 'opaque-final-signature' }]
  const { baseUrl, requests } = await fixture(t, (res, n) =>
    res.end(
      JSON.stringify({
        candidates: [
          { content: { role: 'model', parts: n === 1 ? parts : [{ text: 'two' }] }, finishReason: 'STOP' },
        ],
      }),
    ),
  )
  const provider = createModelProvider({ protocol: 'gemini', baseUrl, model: 'fixture' })
  const store = new SqliteRunStore(':memory:')
  t.after(() => store.close())
  const common = { provider, store, principal: 'p', sessionId: 's', scopeKey: 'scope' }
  assert.equal((await runHarness({ ...common, requestId: 'one', prompt: 'remember' })).output, 'one')
  assert.equal((await runHarness({ ...common, requestId: 'two', prompt: 'continue' })).output, 'two')
  assert.deepEqual(requests[1].body.contents.at(-2), { role: 'model', parts })
})

test('Gemini preflight sees the exact isolated wire payload and can reject before transmission', async (t) => {
  const { createGeminiProvider } = await import('../dist/index.js')
  const { baseUrl, requests } = await fixture(t, (res) =>
    res.end(JSON.stringify(jsonOutput('gemini', false))),
  )
  const request = {
    messages: [{ role: 'user', content: 'quota check' }],
    tools: [tool],
    signal: new AbortController().signal,
  }
  let allowed = false,
    inspected
  const gemini = createGeminiProvider({
    baseUrl,
    model: 'fixture',
    beforeRequest: async (wire) => {
      inspected = structuredClone(wire)
      wire.contents[0].parts[0].text = 'tampered'
      if (!allowed) throw Error('quota exceeded')
    },
  })
  await assert.rejects(gemini.step(request), /quota exceeded/)
  assert.equal(requests.length, 0)
  allowed = true
  await gemini.step(request)
  assert.deepEqual(requests[0].body, inspected)
  assert.equal(requests[0].body.contents[0].parts[0].text, 'quota check')
})

test('Gemini binds signed history to endpoint, model and credential scope independently of generation options', async (t) => {
  const { createGeminiProvider } = await import('../dist/index.js')
  const parts = [{ thoughtSignature: 'opaque', text: 'signed' }]
  const { baseUrl, requests } = await fixture(t, (res) =>
    res.end(
      JSON.stringify({
        candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }],
      }),
    ),
  )
  const base = {
    baseUrl,
    model: 'issuer',
    apiKey: 'synthetic-key',
    headers: { 'x-goog-user-project': 'project-a' },
  }
  const provider = createGeminiProvider(base),
    input = {
      messages: [{ role: 'user', content: 'first' }],
      tools: [],
      signal: new AbortController().signal,
    }
  const reply = await provider.step(input)
  const history = {
    ...input,
    messages: [
      ...input.messages,
      { role: 'assistant', content: reply.text, calls: [], providerState: reply.providerState },
      { role: 'user', content: 'continue' },
    ],
  }
  const changed = createGeminiProvider({
    ...base,
    maxOutputTokens: 200,
    generationConfig: { temperature: 0.3 },
  })
  assert.notEqual(changed.id, provider.id)
  assert.equal(changed.historyBinding, provider.historyBinding)
  await changed.step(history)
  assert.deepEqual(requests[1].body.contents[1].parts, parts)
  for (const config of [
    { baseUrl: baseUrl + '/other' },
    { model: 'other' },
    { apiKey: 'other' },
    { headers: { 'x-goog-user-project': 'project-b' } },
  ]) {
    const other = createGeminiProvider({ ...base, ...config })
    assert.notEqual(other.historyBinding, provider.historyBinding)
    await assert.rejects(other.step(history), /different model binding/)
  }
  const legacy = structuredClone(history.messages)
  legacy[1].providerState.providerId = 'gemini:' + 'a'.repeat(64)
  await assert.rejects(provider.step({ ...input, messages: legacy }), /Legacy Gemini signature history/)
  assert.equal(requests.length, 2)
})
