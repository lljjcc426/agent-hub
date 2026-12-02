import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile, chmod, stat, symlink, link, mkdir, readFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createChatCompletionsProvider, createWorkspace, runHarness, SqliteRunStore } from '../dist/index.js'

function context() {
  return { principal: 'local', runId: 'r1', taskId: 't1', operationId: 'op1', signal: new AbortController().signal }
}

function tool(tools, name) {
  const result = tools.find(tool => tool.name === name)
  assert.ok(result, name)
  return args => result.execute(args, context())
}

async function workspace(t) {
  const parent = await mkdtemp(join(tmpdir(), 'roppo-workspace-test-'))
  t.after(() => rm(parent, { force: true, recursive: true }))
  const root = join(parent, 'project')
  await mkdir(root)
  return { root, parent, workspace: await createWorkspace(root, { writable: true }) }
}

test('local edits require revisions and preserve permissions; assistants read the captured version', async t => {
  const { root, workspace: ws } = await workspace(t)
  await writeFile(join(root, 'a.txt'), '😀你好\n')
  await chmod(join(root, 'a.txt'), 0o750)
  await writeFile(join(root, 'other.txt'), 'unrelated')
  const read = tool(ws.tools, 'file_read')
  const edit = tool(ws.tools, 'file_edit')
  const first = await read({ path: 'a.txt', offset: 1, limit: 1 })
  assert.equal(first.text, '你')
  assert.equal(first.nextOffset, 2)
  const snapshot = await ws.childTools(['a.txt'], context())
  await edit({ path: 'a.txt', revision: first.revision, text: 'updated' })
  assert.equal((await read({ path: 'a.txt' })).text, 'updated')
  assert.equal((await stat(join(root, 'a.txt'))).mode & 0o777, 0o750)
  assert.deepEqual(snapshot.map(t => t.name), ['file_read'])
  assert.equal((await tool(snapshot, 'file_read')({ path: 'a.txt' })).text, '😀你好\n')
  await assert.rejects(tool(snapshot, 'file_read')({ path: 'other.txt' }), /snapshot/)
  await assert.rejects(edit({ path: 'a.txt', revision: first.revision, text: 'stale' }), /conflict/i)
  await assert.rejects(edit({ path: 'a.txt', revision: 'new', text: 'stale' }))
  await edit({ path: 'new.txt', revision: 'new', text: 'created' })
  assert.equal(await readFile(join(root, 'new.txt'), 'utf8'), 'created')
  assert.deepEqual((await createWorkspace(root)).tools.map(t => t.name).sort(), ['file_list', 'file_read'])
})

test('a real edit conflict returns to the model, which reads the new revision and commits once', async t => {
  const { root, workspace: ws } = await workspace(t)
  const target = join(root, 'shared.txt')
  await writeFile(target, 'initial')
  const store = new SqliteRunStore(':memory:')
  t.after(() => store.close())
  let step = 0
  function invoke(name, args) {
    return { text: '', calls: [{ id: 'c' + step, name, arguments: JSON.stringify(args) }] }
  }
  const provider = { id: 'fixture', async step({ messages }) {
    step++
    if (step === 1) return invoke('file_read', { path: 'shared.txt' })
    const result = JSON.parse(messages.at(-1).content)
    if (step === 2) {
      await writeFile(target, 'concurrent update')
      return invoke('file_edit', { path: 'shared.txt', revision: result.revision, text: 'superseded' })
    }
    if (step === 3) {
      assert.equal(result.executed, false)
      assert.match(result.error, /revision conflict/i)
      return invoke('file_read', { path: 'shared.txt' })
    }
    if (step === 4) {
      assert.equal(result.text, 'concurrent update')
      return invoke('file_edit', { path: 'shared.txt', revision: result.revision, text: result.text + ' merged' })
    }
    assert.equal(step, 5)
    assert.match(result.revision, /^[a-f0-9]{64}$/)
    return { text: 'merged', calls: [] }
  } }
  const run = await runHarness({ provider, store, tools: ws.tools, scopeKey: ws.scopeKey,
    principal: 'local', requestId: 'edit-race', prompt: 'Edit the shared file' })
  assert.equal(run.status, 'completed', run.output)
  assert.equal(await readFile(target, 'utf8'), 'concurrent update merged')
  const events = store.events('local', run.runId).filter(event => event.data.name === 'file_edit')
  assert.equal(events.filter(e => e.type === 'tool.rejected').length, 1)
  assert.equal(events.filter(e => e.type === 'tool.completed').length, 1)
  assert.equal(events.some(e => e.type === 'tool.unknown'), false)
})

test('workspace rejects hidden, hard-linked and escaping paths', async t => {
  const { parent, root, workspace: ws } = await workspace(t)
  const sibling = join(parent, 'outside')
  await mkdir(sibling)
  await writeFile(join(sibling, 'secret'), 'secret')
  await symlink(sibling, join(root, 'alias'))
  await symlink(join(sibling, 'secret'), join(root, 'ref'))
  await link(join(sibling, 'secret'), join(root, 'hardlink'))
  await writeFile(join(root, '.env'), 'private')
  const read = tool(ws.tools, 'file_read')
  const edit = tool(ws.tools, 'file_edit')
  for (const path of ['../outside/secret', '/etc/passwd', 'alias/secret', 'ref', '.env', 'hardlink', 'C:\\outside']) {
    await assert.rejects(read({ path }))
    await assert.rejects(ws.childTools([path], context()))
  }
  await assert.rejects(edit({ path: 'alias/new.txt', revision: 'new', text: 'outside' }))
  assert.deepEqual(await readdir(sibling), ['secret'])
  const listed = await tool(ws.tools, 'file_list')({})
  assert.equal(listed.entries.some(e => ['.env', 'alias', 'ref'].includes(e.name)), false)
})

test('two writers using the same revision cannot both commit', async t => {
  const { root, workspace: first } = await workspace(t)
  await writeFile(join(root, 'target'), 'base')
  const second = await createWorkspace(root, { writable: true })
  const { revision } = await tool(first.tools, 'file_read')({ path: 'target' })
  const attempts = await Promise.allSettled([first, second].map((ws, n) => (
    tool(ws.tools, 'file_edit')({ path: 'target', revision, text: 'writer-' + n })
  )))
  assert.equal(attempts.filter(a => a.status === 'fulfilled').length, 1)
  assert.deepEqual(await readdir(root), ['target'])
})

async function httpFixture(t, handler) {
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  })
  return 'http://127.0.0.1:' + server.address().port + '/v1/'
}

test('Chat Completions maps tool declarations, assistant calls and paired results on the wire', async t => {
  const sent = []
  const baseUrl = await httpFixture(t, async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    sent.push({ path: req.url, authorization: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks)) })
    const choice = sent.length === 1
      ? { finish_reason: 'tool_calls', message: { role: 'assistant', content: null,
        tool_calls: [{ id: 'call1', type: 'function', function: { name: 'file_read', arguments: '{"path":"readme"}' } }] } }
      : { finish_reason: 'stop', message: { role: 'assistant', content: 'Done' } }
    const usage = sent.length === 1 ? { prompt_tokens: 11, completion_tokens: 4,
      prompt_tokens_details: { cached_tokens: 0 }, total_tokens: 15 } : undefined
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [choice], usage }))
  })
  const provider = createChatCompletionsProvider({ baseUrl, model: 'test', apiKey: 'local-test-token' })
  const signal = context().signal
  const messages = [{ role: 'user', content: 'read it' }]
  const tools = [{ name: 'file_read', description: 'read', inputSchema: { type: 'object' } }]
  const first = await provider.step({ messages, tools, signal })
  assert.deepEqual(first.calls, [{ id: 'call1', name: 'file_read', arguments: '{"path":"readme"}' }])
  assert.deepEqual(first.usage, { inputTokens: 11, outputTokens: 4, cachedInputTokens: 0, totalTokens: 15 })
  const second = await provider.step({ messages: [...messages, { role: 'assistant', content: '', calls: first.calls },
    { role: 'tool', callId: 'call1', content: 'actual file' }], tools: [], signal })
  assert.equal(second.usage, undefined)
  assert.equal(sent[0].path, '/v1/chat/completions')
  assert.equal(sent[0].authorization, 'Bearer local-test-token')
  assert.deepEqual(sent[0].body.tools[0].function.parameters, { type: 'object' })
  assert.equal(sent[1].body.messages[1].tool_calls[0].id, 'call1')
  assert.deepEqual(sent[1].body.messages[2], { role: 'tool', tool_call_id: 'call1', content: 'actual file' })
  assert.equal('tools' in sent[1].body, false)
  assert.equal(provider.id.includes('local-test-token'), false)
})

test('Chat Completions does not treat a truncated answer as complete or disclose provider error bodies', async t => {
  let count = 0
  const baseUrl = await httpFixture(t, (_req, res) => {
    if (++count === 1) {
      res.end(JSON.stringify({ choices: [{ finish_reason: 'length', message: { role: 'assistant', content: 'partial' } }] }))
    } else if (count === 2) {
      res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: null,
        tool_calls: [{ id: 'c', type: 'function', function: { name: 'file_edit', arguments: '{}' } }] } }] }))
    } else {
      res.writeHead(401).end('upstream-sensitive-error')
    }
  })
  const provider = createChatCompletionsProvider({ baseUrl, model: 'test' })
  const request = { messages: [], tools: [], signal: context().signal }
  await assert.rejects(provider.step(request), /incomplete/)
  await assert.rejects(provider.step(request), /finish reason/)
  await assert.rejects(provider.step(request), error => error.message === 'Model provider returned HTTP 401')
  await assert.rejects(provider.step({ ...request, signal: AbortSignal.abort() }), { name: 'AbortError' })
  assert.equal(count, 3)
  assert.throws(() => createChatCompletionsProvider({ baseUrl: 'http://example.org', model: 'test' }))
})

test('streamed HTTP bodies are bounded even without Content-Length', async t => {
  const baseUrl = await httpFixture(t, (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.write(Buffer.alloc(4 * 1024 * 1024, 32))
    res.end('{}')
  })
  const provider = createChatCompletionsProvider({ baseUrl, model: 'test' })
  await assert.rejects(provider.step({ messages: [], tools: [], signal: context().signal }), /size limit/)
})

test('cancellation reaches an in-flight model request', async t => {
  const controller = new AbortController()
  const baseUrl = await httpFixture(t, (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.write('{')
    controller.abort()
  })
  const provider = createChatCompletionsProvider({ baseUrl, model: 'test' })
  await assert.rejects(provider.step({ messages: [], tools: [], signal: controller.signal }), { name: 'AbortError' })
})
