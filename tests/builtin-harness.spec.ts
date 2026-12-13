import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { Runtime } from '../src/runtime.ts'
import { it, expect, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { workerProfileSchema } from '../src/backend-config.ts'
import { configSchema } from '../src/config.ts'
import { toolBridge } from '../plugins/cli-shared/mcp.ts'
import { BackendRegistry } from '../src/backends/registry.ts'
import { Settings } from '../src/settings.ts'
import { Store } from '../src/store.ts'
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yR5cAAAAASUVORK5CYII='

it('transports mixed MCP images and gives malformed images a non-fatal tool result', async () => {
  const fatal = vi.fn(),
    invoke = vi.fn(async (name: string) => {
      if (name === 'read')
        return {
          success: true,
          contentItems: [
            { type: 'inputImage' as const, imageUrl: 'data:image/png;base64,' + png },
            { type: 'inputText' as const, text: 'fixture' },
          ],
        }
      if (name === 'invalid')
        return {
          success: true,
          contentItems: [
            { type: 'inputImage' as const, imageUrl: 'data:image/png;base64,_' },
            { type: 'inputText' as const, text: 'independent evidence' },
          ],
        }
      return { success: true, contentItems: [{ type: 'inputText' as const, text: 'still available' }] }
    })
  const bridge = await toolBridge(
    ['read', 'invalid', 'text'].map((name) => ({
      type: 'function',
      name,
      description: name,
      inputSchema: {},
    })),
    invoke,
    fatal,
    true,
  )
  const call = async (name: string, id: number) => {
    const res = await fetch(bridge.url, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + bridge.token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name } }),
    })
    return ((await res.json()) as any).result
  }
  try {
    const image = {
      content: [
        { type: 'image', mimeType: 'image/png', data: png },
        { type: 'text', text: 'fixture' },
      ],
      isError: false,
    }
    expect(await call('read', 1)).toEqual(image)
    expect(await call('read', 1)).toEqual(image)
    expect(await call('invalid', 2)).toMatchObject({
      isError: true,
      content: [
        { type: 'text', text: expect.stringContaining('tool_image_invalid') },
        { type: 'text', text: 'independent evidence' },
      ],
    })
    expect(await call('text', 3)).toEqual({
      content: [{ type: 'text', text: 'still available' }],
      isError: false,
    })
    expect(invoke).toHaveBeenCalledTimes(3)
    expect(fatal).not.toHaveBeenCalled()
  } finally {
    await bridge.close()
  }
})

it('migrates saved role preferences and excludes engine selection from new managed Worker profiles', () => {
  const root = mkdtempSync(join(tmpdir(), 'roppo-preset-upgrade-'))
  const store = new Store(join(root, 'state.sqlite'))
  try {
    const config = configSchema.parse({
      stateDir: root,
      execution: { backend: 'api' },
      backends: { api: { kind: 'openai-chat', model: 'demo', baseUrl: 'http://localhost:2080' } },
      sources: [{ id: 'local', kind: 'local', cwd: root, allowedActors: ['alice'] }],
    })
    const initial = new Settings(store, config).current()
    const legacy = {
      ...config.execution,
      router: { backend: 'api', label: 'Coord', mode: 'host', harness: 'old-engine' },
      workers: [
        { id: 'one', backend: 'api', prompt: 'Keep the original instruction.', harness: 'old-engine' },
      ],
    }
    store.put('settings', 'current', { ...initial, revision: 7, config: { ...config, execution: legacy } })
    const settings = new Settings(store, config)
    expect(settings.current().revision).toBe(7)
    expect(config.execution.router).toEqual({ backend: 'api', label: 'Coord', mode: 'host' })
    expect(config.execution.workers).toEqual([
      { id: 'one', backend: 'api', prompt: 'Keep the original instruction.' },
    ])
    expect(workerProfileSchema.safeParse(legacy.workers[0]).success).toBe(false)
    expect(new BackendRegistry(config, store).configured().map((b) => b.id)).toEqual(['api'])
  } finally {
    store.close()
    rmSync(root, { recursive: true, force: true })
  }
})
it('delivers a successful plain-text Harness reply to Chat without another model call', async () => {
  const root = mkdtempSync(join(tmpdir(), 'harness-chat-reply-'))
  const reply = '在。\n\n- **任务**还在原来的位置。'
  let replyText = reply,
    requests = 0
  const upstream = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'sample', limit: { context: 65536, output: 4096 } }] }))
      return
    }
    for await (const _chunk of req) {
    }
    requests++
    const item = {
      type: 'message',
      id: 'msg_' + requests,
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: replyText, annotations: [] }],
    }
    const response = {
      id: 'resp_' + requests,
      object: 'response',
      model: 'sample',
      created_at: 1,
      status: 'completed',
      output: [item],
      usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (type: string, data: object) =>
      res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n')
    send('response.created', { response: { ...response, status: 'in_progress', output: [] } })
    send('response.output_item.added', {
      output_index: 0,
      item: { ...item, status: 'in_progress', content: [] },
    })
    send('response.output_text.delta', {
      item_id: item.id,
      output_index: 0,
      content_index: 0,
      delta: replyText,
    })
    send('response.output_item.done', { output_index: 0, item })
    send('response.completed', { response })
    res.end()
  })
  await new Promise<void>((ok) => upstream.listen(0, '127.0.0.1', ok))
  const baseUrl = 'http://127.0.0.1:' + (upstream.address() as { port: number }).port + '/v1'
  let host: Runtime | undefined
  try {
    host = await Runtime.create(
      configSchema.parse({
        stateDir: join(root, 'state'),
        work: { sandboxDriver: process.platform === 'darwin' ? 'seatbelt' : 'bubblewrap' },
        backends: {
          api: {
            kind: 'openai-responses',
            model: 'sample',
            baseUrl,
            outputFormat: 'prompt',
            compaction: { discover: true },
          },
        },
        execution: {
          backend: 'api',
          router: { mode: 'host', backend: 'api', model: 'sample' },
          management: { enabled: true },
        },
        sources: [{ id: 'local', kind: 'local', cwd: root, allowedActors: ['owner'] }],
      }),
    )
    const runtime = host,
      conversation = runtime.chat.create('owner')
    const view = () => runtime.chat.view(conversation.id, 'owner')
    const send = async (text: string) => {
      const { runId } = runtime.chat.send(conversation.id, 'owner', {
        text,
        clientMessageId: randomUUID(),
        locale: 'zh-CN',
      })
      const jobId = 'router:' + runId
      await vi.waitFor(
        async () => {
          await runtime.tick()
          const job = runtime.store.db.prepare('select state from jobs where id=?').get(jobId)
          expect(['done', 'failed']).toContain(job?.state)
        },
        { timeout: 14000, interval: 50 },
      )
      return { jobId, runId }
    }
    const first = await send('说话呢')
    expect(view().messages.filter((m) => m.runId === first.runId && m.role === 'assistant')).toMatchObject([
      { text: reply, status: 'complete' },
    ])
    expect(runtime.store.get('router-error', first.jobId)).toBeUndefined()
    expect(runtime.chat.contextUsage(conversation.id, 'owner')).toMatchObject({
      inputTokens: 10,
      capacity: 65536,
    })
    expect(requests).toBe(1)
    replyText = JSON.stringify({ reply: '收到。' })
    const second = await send('再确认一下')
    expect(view().messages.filter((m) => m.runId === second.runId && m.role === 'assistant')).toMatchObject([
      { text: '收到。', status: 'complete' },
    ])
    replyText = '{"reply":"不完整'
    const malformed = await send('继续')
    expect(
      view().messages.filter(
        (m) => m.runId === malformed.runId && m.role === 'assistant' && m.status === 'complete',
      ),
    ).toEqual([])
    expect(runtime.store.get('router-error', malformed.jobId)).toMatchObject({
      error: expect.stringContaining('JSON schema'),
    })
    expect(requests).toBe(5)
  } finally {
    await host?.close()
    upstream.closeAllConnections()
    await new Promise<void>((ok) => upstream.close(() => ok()))
    rmSync(root, { recursive: true, force: true })
  }
}, 45000)

it('reads a Router tool definition through the built-in Harness and executes it by its original name', async () => {
  const root = mkdtempSync(join(tmpdir(), 'harness-progressive-tools-'))
  let steps = 0,
    total = 0,
    fixtureError: unknown
  const upstream = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ data: [{ id: 'sample', limit: { context: 65536, output: 4096 } }] }))
      return
    }
    try {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks).toString()),
        id = ++total
      const tool = body.tools?.find((item: any) => item.name === 'worker_manage')
      const call = (name: string, args: object) => ({
        type: 'function_call',
        id: 'fc_' + name,
        call_id: 'call_' + name,
        name,
        arguments: JSON.stringify(args),
        status: 'completed',
      })
      const reply = '{"reply":"The Worker list was read."}'
      let output: any[] = [
        {
          type: 'message',
          id: 'msg_' + id,
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: reply, annotations: [] }],
        },
      ]
      if (tool) {
        expect(tool.parameters?.properties).not.toHaveProperty('action')
        expect(tool.strict).toBe(false)
        expect(body.tools.some((item: any) => item.name === 'tool_describe')).toBe(true)
        if (++steps === 1) {
          expect(body.tools.some((item: any) => item.name === 'chat_opening')).toBe(true)
          output = [
            call('chat_opening', { text: 'I will read the Worker list.' }),
            call('tool_describe', { name: 'worker_manage' }),
          ]
        } else if (steps === 2) {
          const description = JSON.stringify(body.input)
          expect(description).toContain('Mutations require the latest revision and a stable requestId')
          expect(description).toContain('workspaceReviewed')
          output = [call('worker_manage', { action: 'list' })]
        }
      }
      const response = {
        id: 'resp_' + id,
        object: 'response',
        model: 'sample',
        created_at: 1,
        status: 'completed',
        output,
        usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (type: string, data: object) =>
        res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n')
      send('response.created', { response: { ...response, status: 'in_progress', output: [] } })
      for (const [output_index, item] of output.entries()) {
        if (item.type === 'function_call') {
          send('response.output_item.added', {
            output_index,
            item: { ...item, arguments: '', status: 'in_progress' },
          })
          send('response.function_call_arguments.delta', {
            output_index,
            item_id: item.id,
            delta: item.arguments,
          })
          send('response.function_call_arguments.done', {
            output_index,
            item_id: item.id,
            arguments: item.arguments,
          })
        } else {
          send('response.output_item.added', {
            output_index,
            item: { ...item, status: 'in_progress', content: [] },
          })
          send('response.output_text.delta', {
            output_index,
            item_id: item.id,
            content_index: 0,
            delta: reply,
          })
        }
        send('response.output_item.done', { output_index, item })
      }
      send('response.completed', { response })
      res.end()
    } catch (error) {
      fixtureError = error
      res.writeHead(400).end()
    }
  })
  await new Promise<void>((ok) => upstream.listen(0, '127.0.0.1', ok))
  const baseUrl = 'http://127.0.0.1:' + (upstream.address() as { port: number }).port + '/v1'
  let host: Runtime | undefined
  try {
    const runtime = (host = await Runtime.create(
      configSchema.parse({
        stateDir: join(root, 'state'),
        work: { sandboxDriver: process.platform === 'darwin' ? 'seatbelt' : 'bubblewrap' },
        backends: {
          api: {
            kind: 'openai-responses',
            model: 'sample',
            baseUrl,
            outputFormat: 'prompt',
            compaction: { discover: true },
          },
        },
        execution: {
          backend: 'api',
          router: { mode: 'host', backend: 'api' },
          management: { enabled: true },
        },
        sources: [{ id: 'local', kind: 'local', cwd: root, allowedActors: ['owner'] }],
      }),
    ))
    const chat = runtime.chat.create('owner'),
      { runId } = runtime.chat.send(chat.id, 'owner', {
        text: 'List the available Workers.',
        clientMessageId: randomUUID(),
        openingLocale: 'en',
      })
    await vi.waitFor(
      async () => {
        await runtime.tick()
        const job = runtime.store.db.prepare('select state from jobs where id=?').get('router:' + runId)
        expect(['done', 'failed']).toContain(job?.state)
      },
      { timeout: 14000, interval: 50 },
    )
    expect(fixtureError).toBeUndefined()
    expect(runtime.store.get('router-error', 'router:' + runId)).toBeUndefined()
    expect(steps).toBe(3)
    expect(
      runtime.activity.list().filter((call) => call.name === 'worker_manage' && call.state === 'completed'),
    ).toHaveLength(1)
    expect(
      runtime.chat
        .view(chat.id, 'owner')
        .messages.some(
          (message) => message.status === 'complete' && message.text === 'The Worker list was read.',
        ),
    ).toBe(true)
  } finally {
    await host?.close()
    upstream.closeAllConnections()
    await new Promise<void>((ok) => upstream.close(() => ok()))
    rmSync(root, { recursive: true, force: true })
  }
}, 25000)

it('refuses retired OpenCode executor settings before a process can be launched', () => {
  expect(
    () =>
      new BackendRegistry(
        configSchema.parse({
          sources: [{ id: 'local', kind: 'local', cwd: tmpdir(), allowedActors: ['owner'] }],
          backends: { old: { kind: 'plugin', plugin: 'opencode-cli' } },
        }),
        { get: () => undefined, put: () => {} },
      ),
  ).toThrow(/OpenCode execution backend was retired/)
})

it('uses native Gemini tool calls, resumes retained history and emits a scoped Harness binding', async () => {
  let step = 0,
    effects = 0
  const imageParts: unknown[] = []
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url?.startsWith('/v1beta/models?')) {
      res.writeHead(200, {'content-type':'application/json'}).end(JSON.stringify({models:[{name:'models/gemini-test'}]}))
      return
    }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const wire = JSON.parse(Buffer.concat(chunks).toString())
    const turns = JSON.stringify(wire.contents)
    for (const turn of wire.contents) for (const part of turn.parts)
      if (part.functionResponse) imageParts.push(part.functionResponse.parts)
    const valid =
      [
        '/v1beta/models/gemini-test:generateContent',
        '/v1beta/models/gemini-test:streamGenerateContent?alt=sse',
      ].includes(req.url!) &&
      req.headers['x-goog-api-key'] === 'fixture' &&
      (step === 0 || (turns.includes('thoughtSignature') && turns.includes('granted-value')))
    if (!valid) {
      res.writeHead(400).end('{}')
      return
    }
    const parts =
      step++ === 0
        ? [{ thoughtSignature: 'fixture-signature', functionCall: { name: 'check', args: {} } }]
        : [{ text: wire.generationConfig.responseJsonSchema ? '{"value":"granted-value"}' : 'granted-value' }]
    const data = JSON.stringify({ candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }] })
    const streaming = req.url?.includes('streamGenerateContent')
    res
      .writeHead(200, { 'content-type': streaming ? 'text/event-stream' : 'application/json' })
      .end(streaming ? 'data: ' + data + '\n\n' : data)
  })
  const root = mkdtempSync(join(tmpdir(), 'roppo-gemini-host-')),
    store = new Store(join(root, 'state.sqlite'))
  const saved = process.env.ROPPO_GEMINI_TEST_KEY
  process.env.ROPPO_GEMINI_TEST_KEY = 'fixture'
  try {
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
    const port = (server.address() as { port: number }).port
    const config = configSchema.parse({
      sources: [{ id: 'local', kind: 'local', cwd: root, allowedActors: ['alice'] }],
      execution: { backend: 'g' },
      backends: {
        g: {
          kind: 'gemini',
          model: 'gemini-test',
          baseUrl: 'http://127.0.0.1:' + port + '/v1beta',
          apiKeyEnv: 'ROPPO_GEMINI_TEST_KEY',
          outputFormat: 'json-schema',
        },
      },
    })
    const host = new BackendRegistry(config, store),
      request = {
        cwd: root,
        instructions: 'Use check.',
        input: 'Read the value',
        directTurn: true,
        schema: { type: 'string' },
        tools: [
          {
            type: 'function' as const,
            name: 'check',
            description: 'Read the value',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
        onTool: async () => {
          effects++
          return { success: true, contentItems: [
            { type: 'inputText' as const, text: 'granted-value' },
            { type: 'inputImage' as const, imageUrl: 'data:image/png;base64,dGVzdA==' },
          ] }
        },
      }
    const first = await host.run(request)
    expect(first.text).toBe('granted-value')
    expect(store.get('backend-binding', first.threadId)).toMatchObject({
      kind: 'gemini',
      harness: 'builtin:roppo',
    })
    expect((await host.run({ ...request, threadId: first.threadId, input: 'Repeat' })).text).toBe(first.text)
    const structured = await host.run({
      ...request,
      threadId: first.threadId,
      input: 'Return the value in JSON',
      schema: { type: 'object', properties: { value: { type: 'string' } } },
      options: { maxOutputTokens: 512 },
      onOutput: () => {},
    })
    expect(JSON.parse(structured.text)).toEqual({ value: 'granted-value' })
    process.env.ROPPO_GEMINI_TEST_KEY = 'different-credential'
    await expect(host.run({ ...request, threadId: first.threadId, input: 'Again' })).rejects.toThrow(
      /binding|credential|account/i,
    )
    expect(effects).toBe(1)
    expect(step).toBe(4)
    expect(imageParts).toEqual(Array(3).fill([{inlineData:{mimeType:'image/png',data:'dGVzdA=='}}]))
  } finally {
    if (saved === undefined) delete process.env.ROPPO_GEMINI_TEST_KEY
    else process.env.ROPPO_GEMINI_TEST_KEY = saved
    server.closeAllConnections()
    await new Promise<void>((ok) => server.close(() => ok()))
    store.close()
    rmSync(root, { recursive: true, force: true })
  }
})
