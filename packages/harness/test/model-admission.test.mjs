import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import {
  createModelProvider,
  meteredProvider,
  ModelProviderError,
  runHarness,
  SqliteRunStore,
  utf8TokenUpperBound,
} from '../dist/index.js'

const done = (text, usage) => ({ text, calls: [], usage })
const tool = {
  name: 'lookup',
  description: 'Read the log',
  effect: 'read',
  inputSchema: { type: 'object' },
  execute: async () => 'LOG '.repeat(4000),
}
const call = (name, args, id) => ({ text: '', calls: [{ name, arguments: JSON.stringify(args), id }] })
const reply = (text) => ({
  choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: text } }],
})
const send = (res, status, body, headers = {}) =>
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(body))

async function fixture(t, respond) {
  const requests = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const bytes of req) chunks.push(bytes)
    requests.push(JSON.parse(Buffer.concat(chunks)))
    respond(res, requests.length, requests.at(-1), req.url)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    return new Promise((resolve) => server.close(resolve))
  })
  return { baseUrl: 'http://127.0.0.1:' + server.address().port, requests }
}

function setup(t) {
  const store = new SqliteRunStore(':memory:')
  t.after(() => store.close())
  return {
    store,
    run: (provider, extra = {}) =>
      runHarness({
        store,
        principal: 'p',
        scopeKey: 's',
        prompt: 'go',
        requestId: 'r',
        provider,
        modelRetry: { baseDelayMs: 0 },
        ...extra,
      }),
    events: (r) => store.events('p', r.runId),
  }
}

test('503 then success records two admissions and a redacted diagnostic, 401 and invalid input stop once', async (t) => {
  for (const [status, kind] of [
    [503, 'transient'],
    [429, 'rate_limit'],
    [401, 'authentication'],
    [422, 'invalid_request'],
  ]) {
    const { baseUrl, requests } = await fixture(t, (res, n) =>
      n === 1
        ? send(
            res,
            status,
            { error: { message: 'private prompt text' } },
            { 'retry-after': '0', 'x-request-id': 'r123' },
          )
        : send(res, 200, reply('complete')),
    )
    const { run, events } = setup(t)
    const result = await run(createModelProvider({ baseUrl, model: 'fixture' }))
    assert.equal(requests.length, status === 503 || status === 429 ? 2 : 1)
    assert.equal(result.status, requests.length === 2 ? 'completed' : 'failed')
    const errors = events(result).filter((e) => e.type === 'model.failed')
    assert.equal(errors.length, 1)
    assert.deepEqual(
      [
        errors[0].data.category,
        errors[0].data.status,
        errors[0].data.retryAfterMs,
        errors[0].data.requestId,
        errors[0].data.partialOutput,
        errors[0].data.usageKnown,
      ],
      [kind, status, 0, 'r123', false, false],
    )
    assert.ok(!JSON.stringify(events(result)).includes('private prompt text'))
  }
})

test('Retry-After date exceeding the retry limit terminates; cancellation during backoff never resends', async (t) => {
  const { baseUrl, requests } = await fixture(t, (res) =>
    send(res, 503, {}, { 'retry-after': new Date(Date.now() + 60000).toUTCString() }),
  )
  const { run, events } = setup(t)
  const provider = createModelProvider({ baseUrl, model: 'fixture' })
  const stopped = await run(provider, { modelRetry: { baseDelayMs: 0, maxDelayMs: 1000 } })
  assert.equal(requests.length, 1)
  assert.ok(events(stopped).find((e) => e.type === 'model.failed').data.retryAfterMs > 1000)
  const deadline = await run(provider, {
    requestId: 'deadline',
    modelRetry: { maxDelayMs: 90000 },
    limits: { maxWallMs: 400 },
  })
  assert.equal(deadline.status, 'failed')
  assert.equal(requests.length, 2)
  assert.ok(events(deadline).some((e) => e.type === 'model.retry_scheduled'))
})

function stream(res, complete) {
  const item = complete ? 'replacement' : 'discard me'
  res.writeHead(200, { 'content-type': 'text/event-stream', 'request-id': 'stream-id' })
  res.write(
    'data: ' +
      JSON.stringify({ choices: [{ index: 0, delta: { content: item }, finish_reason: null }] }) +
      '\n\n',
  )
  if (complete) {
    res.write(
      'data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n',
    )
    res.write('data: [DONE]\n\n')
  }
  res.end()
}

test('interrupted SSE resets published text before replacement and protects legacy append-only subscribers', async (t) => {
  for (const reset of [true, false]) {
    const { baseUrl, requests } = await fixture(t, (res, n) => stream(res, n > 1))
    const { run, events } = setup(t)
    let ui = ''
    const published = []
    const result = await run(createModelProvider({ baseUrl, model: 'fixture', stream: true }), {
      onText(delta) {
        ui += delta
        published.push(delta)
      },
      ...(reset && {
        onTextReset(_taskId, step) {
          assert.equal(step, 1)
          ui = ''
          published.push('RESET')
        },
      }),
    })
    assert.equal(requests.length, reset ? 2 : 1)
    assert.equal(ui, reset ? 'replacement' : 'discard me')
    assert.equal(result.status, reset ? 'completed' : 'failed')
    if (reset) assert.deepEqual(published, ['discard me', 'RESET', 'replacement'])
    const error = events(result).find((e) => e.type === 'model.failed').data
    assert.deepEqual(
      [error.category, error.requestId, error.partialOutput],
      ['stream_interrupted', 'stream-id', true],
    )
    assert.ok(events(result).some((e) => e.type === 'model.output_discarded'))
  }
})

test('remaining steps, tokens and money constrain every retry, including unknown usage', async (t) => {
  for (const limits of [{ maxSteps: 1 }, { maxTokens: 10 }, { maxCostMicros: 10 }]) {
    const { run, events } = setup(t)
    let n = 0
    const provider = {
      id: 'meter',
      quote: () => ({ tokens: 8, costMicros: 8 }),
      step: async () => {
        n++
        throw new ModelProviderError('transient', 'service failed')
      },
    }
    const r = await run(provider, { limits })
    assert.match(r.output, /budget exhausted/)
    assert.equal(n, 1)
    assert.equal(events(r).filter((e) => e.type === 'model.started').length, 1)
  }
  const { run, store } = setup(t)
  let n = 0
  const provider = {
    id: 'meter',
    quote: () => ({ tokens: 8, costMicros: 8 }),
    step: async () => {
      if (n++ === 0)
        throw new ModelProviderError('transient', 'service failed', {
          usage: { inputTokens: 1, outputTokens: 0, costMicros: 1 },
        })
      return done('done', { inputTokens: 2, outputTokens: 1, costMicros: 2 })
    },
  }
  const r = await run(provider, { limits: { maxTokens: 10, maxCostMicros: 10 } })
  assert.equal(r.output, 'done')
  const budget = store.journal('p', r.runId).read('budget')
  assert.deepEqual([budget.steps, budget.tokens, budget.cost], [2, 4, 3])
})

test('each model admits its own projected input and rejects required schemas before the first HTTP request', async (t) => {
  const count = utf8TokenUpperBound(16)
  const { baseUrl, requests } = await fixture(t, (res, n) =>
    send(
      res,
      200,
      n === 1 || n === 3
        ? {
            choices: [
              {
                finish_reason: 'tool_calls',
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [{ type: 'function', id: 'a', function: { name: 'lookup', arguments: '{}' } }],
                },
              },
            ],
          }
        : reply('done'),
    ),
  )
  const { run, events } = setup(t)
  const make = (window) =>
    createModelProvider({
      baseUrl,
      model: 'fixture',
      tokenCounter: count,
      contextWindowTokens: window,
      maxOutputTokens: 40,
    })
  for (const window of [2400, 30000]) {
    const result = await run(make(window), { tools: [tool], contextBytes: 0, requestId: String(window) })
    assert.equal(result.output, 'done')
    const last = requests.at(-1)
    assert.ok(count.count(last).tokens + 40 <= window)
    assert.equal(JSON.stringify(last).includes('LOG '.repeat(2000)), window === 30000)
    assert.equal(
      events(result)
        .filter((e) => e.type === 'model.started')
        .at(-1).data.inputTokens,
      count.count(last).tokens,
    )
  }
  const impossible = await run(make(640), {
    tools: [{ ...tool, description: 'required schema '.repeat(600) }],
    requestId: 'huge-schema',
  })
  assert.equal(requests.length, 4)
  assert.equal(impossible.status, 'failed')
  assert.match(impossible.output, /required instructions.*tool schemas/)
  assert.equal(
    events(impossible).find((e) => e.type === 'model.admission_rejected').data.category,
    'context_length',
  )
})

test('server context overflow reprojects even without a declared window and never repeats the completed tool', async (t) => {
  let effects = 0
  const { baseUrl, requests } = await fixture(t, (res, n) => {
    if (n === 1)
      return send(res, 200, {
        choices: [
          {
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [{ id: 'w', type: 'function', function: { name: 'lookup', arguments: '{}' } }],
            },
          },
        ],
      })
    if (n === 2) return send(res, 400, { error: { code: 'context_length_exceeded' } })
    send(res, 200, reply('done'))
  })
  const { run } = setup(t)
  const result = await run(createModelProvider({ baseUrl, model: 'f' }), {
    contextBytes: 0,
    tools: [
      {
        ...tool,
        effect: 'write',
        execute: async () => {
          effects++
          return 'LOG '.repeat(4000)
        },
      },
    ],
  })
  assert.equal(result.output, 'done')
  assert.equal(effects, 1)
  assert.equal(requests.length, 3)
  assert.ok(JSON.stringify(requests[2]).length < JSON.stringify(requests[1]).length / 2)
  assert.ok(requests[2].messages.some((m) => m.tool_call_id === 'w'))
})

test('small metered requests use a measured quote, with independent parent synthesis allowance', async (t) => {
  const { baseUrl, requests } = await fixture(t, (res) => send(res, 200, reply('done')))
  const counter = { id: 'test-tokenizer', count: () => ({ kind: 'exact', tokens: 12 }) }
  const { run, store } = setup(t)
  const p = createModelProvider({
    baseUrl,
    model: 'f',
    maxOutputTokens: 8,
    tokenCounter: counter,
    contextWindowTokens: 8192,
  })
  const metered = meteredProvider(p, {
    contextTokens: 8192,
    maxOutputTokens: 8,
    inputMicrosPerMillion: 1000000,
    outputMicrosPerMillion: 2000000,
  })
  const result = await run(metered, { limits: { maxTokens: 20, maxCostMicros: 28 } })
  assert.equal(result.output, 'done')
  assert.equal(requests.length, 1)
  assert.equal(store.journal('p', result.runId).read('budget').tokens, 20)
  const insufficient = await run(metered, { requestId: 'expensive', limits: { maxTokens: 19 } })
  assert.match(insufficient.output, /token budget/)
  assert.equal(requests.length, 1)

  let children = 0
  const provider = {
    id: 'root',
    quote: () => ({ tokens: 10, costMicros: 10 }),
    step: async ({ messages }) => {
      if (messages.at(-1).role === 'tool')
        return done('synthesized', { inputTokens: 5, outputTokens: 2, costMicros: 4 })
      return call('delegate', { tasks: [{ prompt: 'child', files: [] }] }, 'd')
    },
  }
  const childProvider = {
    id: 'child',
    quote: () => ({ tokens: 5, costMicros: 5 }),
    step: async () => {
      children++
      return done('ok')
    },
  }
  const team = await run(provider, {
    requestId: 'team',
    childProvider,
    allowDelegation: true,
    limits: { maxTokens: 22, maxCostMicros: 22, concurrency: 1 },
  })
  assert.equal(team.output, 'synthesized')
  assert.equal(children, 0)
})

test('Responses can measure a hard window through its native counter, retry measurement and reuse it on inference retry', async (t) => {
  const paths = []
  const { baseUrl, requests } = await fixture(t, (res, n, body, path) => {
    paths.push(path)
    if (n === 1 || n === 3) return send(res, 503, {})
    if (path.endsWith('/input_tokens'))
      return send(res, 200, { object: 'response.input_tokens', input_tokens: 52 })
    send(res, 200, {
      status: 'completed',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] }],
    })
  })
  const { run, events } = setup(t)
  const provider = createModelProvider({
    baseUrl,
    protocol: 'responses',
    model: 'f',
    maxOutputTokens: 16,
    contextWindowTokens: 256,
  })
  const result = await run(provider, { tools: [tool], limits: { maxTokens: 140 } })
  assert.equal(result.output, 'ok')
  assert.deepEqual(paths, ['/responses/input_tokens', '/responses/input_tokens', '/responses', '/responses'])
  const { model, input, tools } = requests[2]
  assert.deepEqual(requests[0], { model, input, tools })
  const started = events(result).filter((e) => e.type === 'model.started')
  assert.deepEqual(
    started.map((e) => e.data.inputTokens),
    [52, 52],
  )
})

test('SSE usage received before a lost terminal frame is charged as known for the failed attempt', async (t) => {
  const { baseUrl } = await fixture(t, (res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(
      'data: ' +
        JSON.stringify({ choices: [{ index: 0, delta: { content: 'partial' }, finish_reason: 'stop' }] }) +
        '\n\n',
    )
    res.end(
      'data: ' +
        JSON.stringify({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 } }) +
        '\n\n',
    )
  })
  const { run, events, store } = setup(t)
  const provider = meteredProvider(
    createModelProvider({ baseUrl, model: 'f', stream: true, maxOutputTokens: 12 }),
    {
      contextTokens: 30,
      maxOutputTokens: 12,
      inputMicrosPerMillion: 1000000,
      outputMicrosPerMillion: 1000000,
    },
  )
  const r = await run(provider, {
    modelRetry: { maxAttempts: 1 },
    limits: { maxTokens: 42, maxCostMicros: 42 },
  })
  const failure = events(r).find((e) => e.type === 'model.failed')
  assert.equal(failure.data.usageKnown, true)
  assert.deepEqual(failure.data.usage, { inputTokens: 7, outputTokens: 3, totalTokens: 10, costMicros: 10 })
  assert.equal(store.journal('p', r.runId).read('budget').cost, 10)
})
