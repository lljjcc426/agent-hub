import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import { runHarness } from '../dist/runtime/run.js'
import { SqliteRunStore } from '../dist/storage/sqlite.js'

function options(t, step, extra = {}) {
  const store = new SqliteRunStore(':memory:')
  t.after(() => store.close())
  return { provider: { id: 'fixture', step }, store, scopeKey: 'workspace@v1', principal: 'alice',
    requestId: 'req-1', prompt: 'root-private-prompt', ...extra }
}

function result(text) {
  return { text, calls: [] }
}

function call(id, name, args) {
  return { id, name, arguments: JSON.stringify(args) }
}

function tool(name, effect, execute) {
  return { name, effect, description: name, execute,
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, additionalProperties: false } }
}

test('one model runs a single task with no implicit router, records actual receipts and deduplicates a request', async (t) => {
  let calls = 0, writes = 0
  const opts = options(t, ({ messages, tools }) => {
    calls++
    assert.deepEqual(tools.map(t => t.name), ['save'])
    if (messages.at(-1).role === 'user') return { text: '', calls: [call('1', 'save', {text: 'answer'})] }
    assert.equal(JSON.parse(messages.at(-1).content).saved, 'answer')
    return result('saved')
  }, { tools: [tool('save', 'write', async ({text}, context) => {
    assert.equal(context.runId, context.taskId)
    assert.equal(context.principal, 'alice')
    writes++
    return { saved: text }
  })] })
  const run = await runHarness(opts)
  assert.equal(run.status, 'completed')
  assert.equal(run.output, 'saved')
  assert.deepEqual(await runHarness(opts), run)
  const unused = { id: 'other-model', step: async () => assert.fail('delegation is disabled') }
  assert.deepEqual(await runHarness({ ...opts, childProvider: unused }), run)
  const events = opts.store.events('alice', run.runId)
  assert.equal(events.find(e => e.type === 'tool.completed').data.operationId,
    events.find(e => e.type === 'tool.started').data.operationId)
  assert.equal(writes, 1)
  assert.equal(calls, 2)
  assert.equal(events.filter(e => e.type === 'task.started').length, 1)
  await assert.rejects(runHarness({ ...opts, scopeKey: 'different-grant' }), /different request/)
})

test('an in-flight duplicate returns the same running record without starting another attempt', async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  let count = 0
  const opts = options(t, async () => { count++; entered.resolve(); await release.promise; return result('done') })
  const running = runHarness(opts)
  await entered.promise
  const other = await runHarness(opts)
  assert.equal(other.status, 'running')
  assert.equal(count, 1)
  release.resolve()
  assert.equal((await running).runId, other.runId)
})

test('the host observes each claim before inference and a failing observer cannot alter its outcome', async t => {
  const activity = []
  const opts = options(t, () => {
    activity.push('model')
    return result('done')
  }, { onClaimed(run) {
    activity.push(run.status)
    run.runId = 'observer copy'
    throw new Error('unavailable output stream')
  } })
  const first = await runHarness(opts)
  const duplicate = await runHarness({ ...opts, onClaimed: async run => {
    activity.push(run.status)
    throw new Error('observer failed asynchronously')
  } })
  assert.deepEqual(duplicate, first)
  assert.deepEqual(activity, ['running', 'model', 'completed'])
  assert.notEqual(first.runId, 'observer copy')
})

test('each started inference has a measured terminal receipt with only reported, validated usage', async t => {
  const usage = { inputTokens: 10, outputTokens: 0, cachedInputTokens: 7 }
  const controller = new AbortController()
  const failure = () => { throw Error('model unavailable') }
  const cancel = () => { controller.abort(); return result('late completion') }
  const cases = [
    [() => ({ ...result('ok'), usage }), 'model.completed', usage],
    [() => result('ok'), 'model.completed', undefined],
    [failure, 'model.failed', undefined],
    [() => ({ ...result('bad counter'), usage: { ...usage, inputTokens: -1 } }), 'model.failed', undefined],
    [() => ({ ...result('bad counter'), usage: { ...usage, totalTokens: 0.5 } }), 'model.failed', undefined],
    [() => ({ ...result('bad counter'), usage: { ...usage, cachedInputTokens: 2 ** 53 } }), 'model.failed', undefined],
    [cancel, 'model.cancelled', undefined],
  ]
  for (const [step, terminal, expectedUsage] of cases) {
    const opts = options(t, step, { signal: controller.signal })
    const run = await runHarness(opts)
    const events = opts.store.events('alice', run.runId).filter(e => e.type.startsWith('model.'))
    assert.deepEqual(events.map(e => e.type), ['model.started', terminal])
    assert.equal(events[0].data.step, events[1].data.step)
    assert.ok(events.every(e => e.data.provider === opts.provider.id))
    assert.ok(Number.isSafeInteger(events[1].data.durationMs) && events[1].data.durationMs >= 0)
    assert.deepEqual(events[1].data.usage, expectedUsage)
    if (terminal !== 'model.completed') assert.ok(events[1].data.error)
  }
})

test('sibling tasks share one model, have separate histories and read grants, and respect the concurrency bound', async t => {
  let active = 0, peak = 0
  const names = ['one', 'two', 'three']
  const rootReader = tool('read', 'read', async () => { throw Error('should use child snapshot') })
  const writer = tool('write', 'write', async () => assert.fail('a child cannot write'))
  const opts = options(t, async ({ messages, tools }) => {
    const user = messages.find(m => m.role === 'user').content
    if (user === 'root-private-prompt') {
      if (messages.at(-1).role === 'user') return { text: '', calls: [call('dispatch', 'delegate', {
        tasks: names.map(name => ({ prompt: name, files: [name + '.txt'] })),
      })] }
      const reports = JSON.parse(messages.at(-1).content)
      assert.deepEqual(reports.map(r => r.output), names.map(n => n + ' reviewed'))
      return result('complete')
    }
    assert.deepEqual(tools.map(t => t.name), ['read'])
    assert.ok(!JSON.stringify(messages).includes('root-private-prompt'))
    if (messages.at(-1).role === 'tool') {
      assert.equal(JSON.parse(messages.at(-1).content), user + '.txt')
      return result(user + ' reviewed')
    }
    active++; peak = Math.max(peak, active)
    await yieldTurn()
    active--
    return { text: '', calls: [call('same-id-on-different-tasks', 'read', {})] }
  }, {
    tools: [rootReader, writer], allowDelegation: true, limits: { concurrency: 2 },
    childTools: async files => [tool('read', 'read', async () => files[0]), writer, tool('out_of_scope', 'read', async () => assert.fail())],
  })
  const run = await runHarness(opts)
  assert.equal(run.status, 'completed', run.output)
  assert.equal(peak, 2)
  const events = opts.store.events('alice', run.runId)
  const tasks = events.filter(e => e.type === 'task.started' && e.data.parentId)
  assert.equal(tasks.length, 3)
  const op = events.find(e => e.type === 'tool.started' && e.data.name === 'delegate')
  assert.ok(tasks.every(e => e.data.parentId === run.runId && e.data.operationId === op.data.operationId))
})

test('the host can bind a different provider for all assistants and attribute each inference to it', async t => {
  const names = ['review docs', 'review tests']
  let childCalls = 0
  const childProvider = { id: 'reviewer', async step({ messages, tools }) {
    childCalls++
    assert.deepEqual(tools, [])
    const prompt = messages.find(message => message.role === 'user').content
    assert.ok(names.includes(prompt))
    return { ...result(prompt + ' done'), usage: { inputTokens: 9, outputTokens: 2 } }
  } }
  const opts = options(t, ({ messages, tools }) => {
    assert.ok(tools.some(tool => tool.name === 'delegate'))
    if (messages.at(-1).role === 'user') {
      return { text: '', calls: [call('d', 'delegate', { tasks: names.map(prompt => ({ prompt, files: [] })) })] }
    }
    const reports = JSON.parse(messages.at(-1).content)
    return result(reports.map(r => r.output).join(', '))
  }, { allowDelegation: true, childProvider, limits: { maxSteps: 4 } })
  const run = await runHarness(opts)
  assert.equal(run.output, 'review docs done, review tests done')
  const events = opts.store.events('alice', run.runId)
  const receipts = events.filter(e => e.type === 'task.started' || e.type.startsWith('model.'))
  for (const event of receipts) {
    const child = event.taskId !== run.runId
    assert.equal(event.data.provider, child ? 'reviewer' : opts.provider.id)
    if (child && event.type === 'model.completed') assert.equal(event.data.usage.inputTokens, 9)
  }
  assert.equal(events.filter(e => e.type === 'model.completed').length, 4)
  assert.deepEqual(await runHarness(opts), run)
  await assert.rejects(runHarness({ ...opts, childProvider: { ...childProvider, id: 'different' } }), /different request/)
  await assert.rejects(runHarness({ ...opts, childProvider: { ...childProvider, id: ' ' } }), /child provider ID/)
  assert.equal(childCalls, 2)
})

test('a child failure is reported independently and one model step remains available to the parent', async t => {
  const opts = options(t, ({ messages }) => {
    const prompt = messages.find(m => m.role === 'user').content
    if (prompt === 'test-child') return { text: '', calls: [call('1', 'forbidden', {})] }
    if (messages.at(-1).role === 'tool') {
      const [child] = JSON.parse(messages.at(-1).content)
      assert.equal(child.status, 'failed')
      assert.match(child.error, /step budget/)
      return result('review unavailable')
    }
    return { text: '', calls: [call('1', 'delegate', { tasks: [{ prompt: 'test-child', files: [] }] })] }
  }, { allowDelegation: true, limits: { maxSteps: 3, concurrency: 1 } })
  const run = await runHarness(opts)
  assert.equal(run.output, 'review unavailable')
  assert.equal(opts.store.events('alice', run.runId).filter(e => e.type === 'model.started').length, 3)
})

test('invalid schema arguments have no effect; duplicate tool ids in a model batch are rejected before dispatch', async t => {
  let writes = 0
  const writer = tool('write', 'write', async () => { writes++; return null })
  const opts = options(t, ({ messages }) => {
    if (messages.at(-1).role === 'tool') return result(JSON.parse(messages.at(-1).content).executed ? 'bad' : 'rejected')
    return { text: '', calls: [call('1', 'write', { text: 17 })] }
  }, { tools: [writer] })
  const run = await runHarness(opts)
  assert.equal(run.output, 'rejected')
  assert.equal(opts.store.events('alice', run.runId).some(e => e.type === 'tool.started'), false)
  const duplicate = await runHarness({ ...opts, requestId: 'dup', provider: { id: 'fixture', step: async () =>
    ({ text: '', calls: [call('same', 'write', {}), call('same', 'write', {})] }) } })
  assert.equal(duplicate.status, 'failed')
  assert.equal(writes, 0)
})

test('an uncertain write stops the run before another side effect; duplicates do not rerun the operation', async t => {
  let count = 0
  const opts = options(t, () => ({ text: '', calls: [call('1', 'post', {}), call('2', 'post', {})] }), {
    tools: [tool('post', 'write', async () => { count++; throw Error('ack dropped') })],
  })
  const run = await runHarness(opts)
  assert.equal(run.status, 'failed')
  assert.match(run.output, /Outcome unknown/)
  assert.deepEqual(await runHarness(opts), run)
  assert.equal(count, 1)
  assert.ok(opts.store.events('alice', run.runId).some(e => e.type === 'tool.unknown'))
})

test('cancelling a delegated batch settles started children before closing the run', async t => {
  const controller = new AbortController()
  const opts = options(t, async ({ messages, signal }) => {
    if (messages[0].role === 'user') return { text: '', calls: [call('1', 'delegate', { tasks: [
      { prompt: 'one', files: [] }, { prompt: 'two', files: [] }, { prompt: 'queued', files: [] },
    ] })] }
    await yieldTurn()
    controller.abort(new Error('stop'))
    signal.throwIfAborted()
  }, { signal: controller.signal, allowDelegation: true, limits: { concurrency: 2 } })
  const run = await runHarness(opts)
  assert.equal(run.status, 'cancelled')
  const events = opts.store.events('alice', run.runId)
  const children = events.filter(e => e.type === 'task.started' && e.taskId !== run.runId)
  assert.equal(children.length, 2)
  assert.ok(children.every(child => events.some(e => e.taskId === child.taskId && e.type === 'task.cancelled')))
  assert.equal(events.at(-1).type, 'run.cancelled')
})

test('adapters may report a proven non-execution and a provider can correct its input', async t => {
  const { ToolNotExecutedError } = await import('../dist/contracts/errors.js')
  const opts = options(t, ({ messages }) => {
    if (messages.at(-1).role !== 'tool') return { text: '', calls: [call('bad', 'save', {})] }
    const feedback = JSON.parse(messages.at(-1).content)
    if (feedback.executed === false) return { text: '', calls: [call('retry', 'save', {text:'ready'})] }
    return result('updated')
  }, { tools: [tool('save', 'write', async args => {
    if (!args.text) throw new ToolNotExecutedError('Revision mismatch')
    return 'saved'
  })] })
  const run = await runHarness(opts)
  assert.equal(run.output, 'updated')
  const events = opts.store.events('alice', run.runId)
  assert.equal(events.filter(e => e.type === 'tool.unknown').length, 0)
  assert.equal(events.filter(e => e.type === 'tool.rejected').length, 1)
})

test('large results expose a parseable bounded preview and every delegated report remains identifiable', async t => {
  let preview
  const opts = options(t, ({ messages }) => {
    const last = messages.at(-1)
    if (messages[0].role === 'system') {
      if (last.role === 'tool') { preview = JSON.parse(last.content); return result('文'.repeat(38000)) }
      return { text: '', calls: [call('read', 'read', {})] }
    }
    if (last.role === 'tool') {
      assert.ok(Buffer.byteLength(last.content) <= 32768)
      const reports = JSON.parse(last.content)
      assert.equal(reports.length, 3)
      assert.ok(reports.every(report => report.truncated && report.status === 'completed' && report.receipt === 'task.completed'))
      return result('received three reports')
    }
    return { text: '', calls: [call('d', 'delegate', {tasks: ['1','2','3'].map(prompt => ({ prompt, files: ['f'] }))})] }
  }, { tools: [tool('read', 'read', async () => '')], allowDelegation: true,
    childTools: async () => [tool('read', 'read', async () => '文'.repeat(38000))] })
  const run = await runHarness(opts)
  assert.equal(run.output, 'received three reports')
  assert.equal(preview.retained, true)
  assert.match(preview.ref, /^[a-f0-9]{64}$/)
  assert.ok(preview.bytes > Buffer.byteLength(preview.preview))
  assert.ok(!preview.preview.includes('�'))
})

test('draft 2020-12 schemas gate the real tool execute path', async t => {
  let invoked = false
  const action = {
    ...tool('modern', 'write', async () => { invoked = true; return true }),
    inputSchema: { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object',
      properties: { agreed: { const: true } }, required: ['agreed'], unevaluatedProperties: false },
  }
  const opts = options(t, ({ messages }) => messages.at(-1).role === 'tool' ? result('checked')
    : { text: '', calls: [call('1', 'modern', { agreed: true, extra: 1 })] }, { tools: [action] })
  assert.equal((await runHarness(opts)).output, 'checked')
  assert.equal(invoked, false)
})

test('a missing durable admission receipt prevents executing a write', async t => {
  let writes = 0
  const opts = options(t, () => ({ text: '', calls: [call('1', 'save', {})] }), {
    tools: [tool('save','write', async () => { writes++; return true })],
  })
  const open = opts.store.journal.bind(opts.store)
  opts.store.journal = (...args) => {
    const ledger = open(...args)
    return { ...ledger, put(key, value, event) {
      if (event?.type === 'tool.started') throw new Error('transaction rolled back')
      ledger.put(key, value, event)
    } }
  }
  const run = await runHarness(opts)
  assert.equal(run.status, 'failed')
  assert.equal(writes, 0)
  assert.match(run.output, /persist run checkpoint/)
})

test('concurrent assistants cannot collectively exceed the whole-run tool-call budget', async t => {
  let reads = 0
  const opts = options(t, async ({ messages }) => {
    const last = messages.at(-1)
    if (messages[0].role === 'user') {
      if (last.role === 'tool') {
        const reports = JSON.parse(last.content)
        assert.deepEqual(reports.map(r => r.status).sort(), ['completed', 'failed'])
        return result('budget respected')
      }
      return { text: '', calls: [call('d', 'delegate', { tasks: ['one', 'two'].map(prompt => ({ prompt, files: ['x'] })) })] }
    }
    if (last.role === 'tool') return result('checked')
    await yieldTurn()
    return { text: '', calls: [call('reader', 'read', {})] }
  }, { allowDelegation: true, limits: { maxToolCalls: 2, concurrency: 2 },
    tools: [tool('read', 'read', async () => '')],
    childTools: async () => [tool('read', 'read', async () => { reads++; return 'x' })] })
  const run = await runHarness(opts)
  assert.equal(run.output, 'budget respected')
  assert.equal(reads, 1)
})

test('consecutive reads overlap, preserve model result order and complete before an exclusive write', async t => {
  const order = []
  const releaseSlowRead = Promise.withResolvers()
  const opts = options(t, async ({ messages }) => {
    if (messages.at(-1).role === 'user') return { text: '', calls: [
      call('slow', 'read', {text:'slow'}), call('fast', 'read', {text:'fast'}),
      call('exclusive', 'edit', {}), call('last', 'read', {text:'last'}),
    ] }
    assert.deepEqual(messages.filter(m => m.role === 'tool').map(m => [m.callId, JSON.parse(m.content)]), [
      ['slow','slow'],['fast','fast'],['exclusive','saved'],['last','last'],
    ])
    return result('done')
  }, { limits: { concurrency: 2 }, tools: [
    tool('read', 'read', async ({ text }) => {
      order.push(text + '-start')
      if (text === 'slow') await releaseSlowRead.promise
      else if (text === 'fast') releaseSlowRead.resolve()
      order.push(text + '-end')
      return text
    }),
    tool('edit', 'write', async () => { order.push('write'); return 'saved' }),
  ] })
  const run = await runHarness(opts)
  assert.equal(run.status, 'completed', run.output)
  assert.deepEqual(order, ['slow-start', 'fast-start', 'fast-end', 'slow-end', 'write', 'last-start', 'last-end'])
})

test('a waiting parent releases its tool slot at concurrency one; later mutations observe the child result', async t => {
  const order = []
  const reader = tool('read', 'read', async () => { order.push('child-read'); return 'revision' })
  const opts = options(t, ({ messages }) => {
    const input = messages.find(m => m.role === 'user').content
    if (messages.at(-1).role === 'tool') return result(input === 'assistant' ? 'reviewed' : 'complete')
    return input === 'assistant' ? {text: '', calls:[call('read', 'read', {})]} : {text: '', calls:[
      call('1','delegate',{ tasks:[{prompt:'assistant', files:['source']}] }), call('2','edit',{}),
    ]}
  }, { allowDelegation: true, limits: {concurrency: 1}, childTools: async () => [reader], tools: [
    reader, tool('edit','write', async () => { order.push('root-write'); return 'saved' }),
  ] })
  const run = await runHarness(opts)
  assert.equal(run.output, 'complete')
  assert.deepEqual(order, ['child-read', 'root-write'])
})
test('async siblings exchange a question at the depth limit with no parent relay',async t=>{
  const asked=Promise.withResolvers()
  const opts=options(t,async ({messages,tools})=>{
    const task=messages.find(m=>m.role==='user').content,last=messages.at(-1)
    const invoke=(id,name,args)=>({text:'',calls:[call(id,name,args)]})
    if(task==='root-private-prompt'){
      if(last.role==='user')return invoke('launch','delegate',{tasks:['client','api'].map(key=>({key,prompt:key,files:[]}))})
      assert(JSON.parse(last.content).some(r=>r.output==='verified 42'))
      return result('done')
    }
    assert(tools.some(t=>t.name==='message_peer'));assert(!tools.some(t=>t.name==='delegate'))
    const peer=last.role==='user' && last.content.startsWith('{"source":"peer_agent"') && JSON.parse(last.content).messages[0]
    const sibling=JSON.parse(messages[0].content.split('Teammates: ')[1])[0].id
    if(task==='client'){
      if(peer)return result('verified '+peer.text)
      if(last.role==='tool'){asked.resolve();return result('waiting')}
      return invoke('ask','message_peer',{id:sibling,text:'value?',question:true})
    }
    if(peer)return invoke('answer','message_peer',{id:peer.from,text:'42',replyTo:peer.id})
    await asked.promise
    return result('ready')
  },{asyncTeam:true,allowDelegation:true,limits:{maxDepth:1,maxSteps:24,concurrency:2}})
  const run=await runHarness(opts)
  assert.equal(run.output,'done')
})
