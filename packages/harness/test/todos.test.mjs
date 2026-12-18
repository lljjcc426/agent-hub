import assert from 'node:assert/strict'
import test from 'node:test'
import { replayTodos } from '../dist/runtime/todos.js'
import {
  readTodos, runHarness, SqliteRunStore, todoGuidance, todoReceipt, writeTodos,
} from '../dist/index.js'

const item = (id, after) => ({ id, title: 'Step ' + id, ...(after && { after }) })
const done = id => ({ id, status: 'completed' })
const plan = { items: [item('start'), item('a', ['start']), item('b', ['start']), item('join', ['a', 'b']), item('end', ['join'])] }

test('unrelated items can finish out of order, including after replaying an older serial board', () => {
  const input = { items: [item('launch'), item('coupon'), item('money'), item('summary', ['coupon','money'])] }
  const first = writeTodos(undefined, input)
  assert.deepEqual(replayTodos(undefined, input, {todoDependencies:'explicit'}), first)
  const result = writeTodos(first, {updates:[done('money')]})
  assert.deepEqual(todoReceipt(result, true).ready, ['launch','coupon'])
  assert.throws(() => writeTodos(result,{updates:[done('summary')]}),/Complete coupon/)
  const old = replayTodos(undefined, input, {})
  assert.deepEqual(old.items.map(i=>i.after), [[],['launch'],['coupon'],['coupon','money']])
  assert.deepEqual(writeTodos(old, {items:[item('new')]}).items.at(-1).after, [])
})

test('a serial checklist can fork and join, update in batches and expose only changes', () => {
  const first = writeTodos(undefined, plan)
  assert.deepEqual(todoReceipt(first, true), { revision: 1, ready: ['start'], parallel: false })
  assert.deepEqual(first.items.map(i => i.after), [[], ['start'], ['start'], ['a', 'b'], ['join']])
  const second = writeTodos(first, { revision: 1, updates: [done('start')] })
  assert.deepEqual(readTodos(second, { since: 1 }).items.map(i => i.id), ['start'])
  assert.deepEqual(readTodos(second, { since: 1, filter: 'ready' }).items.map(i => i.id), ['a', 'b'])
  assert.deepEqual(readTodos(second, { since: 2 }), { revision: 2, items: [] })
  assert.equal(first.items[0].status, 'pending')
  const third = writeTodos(second, { updates: [done('a'), { id: 'b', status: 'blocked' }] })
  assert.deepEqual(readTodos(third, { filter: 'blocked' }).items.map(i => i.id), ['b'])
  assert.deepEqual(todoReceipt(third, true).ready, [])
  assert.throws(() => writeTodos(third, { updates: [done('join')] }), /Complete b/)
  const fourth = writeTodos(third, { updates: [{ id: 'join', status: 'running' }, done('b')] })
  assert.equal(readTodos(fourth, { id: 'join' }).items[0].status, 'running')
  assert.throws(() => writeTodos(fourth, { updates: [{id:'a', status:'pending'}] }), /Complete a/)
  const last = writeTodos(fourth, { updates: [done('join'), done('end')] })
  assert.ok(last.items.every(i => i.status === 'completed'))
})

test('patches are atomic, reject dangling links and cycles and allow explicit rewiring on removal', () => {
  const first = writeTodos(undefined, plan)
  const copy = structuredClone(first)
  for (const args of [
    {}, { revision: 0, remove: ['end'] }, { items: [item('end')] }, { remove: ['missing'] },
    { items: [item('x'), item('x')] }, { updates: [{id:'a'}] }, { updates: [done('missing')] },
    { updates: [done('start'), done('start')] }, { updates: [{ id: 'start', after: ['end'] }] },
    { updates: [{ id:'a', after:['start','start'] }] }, { updates: [done('start')], remove:['a'] },
    { updates: [{id:'start', status:'running', assistantId:'forge'}] }, { items: [item('   ')] },
    { items: [item('w', ['w'])] }, { items:[item('y',['x'])] }, { remove:['a'], updates:[done('a')] },
  ]) assert.throws(() => writeTodos(first, args))
  assert.deepEqual(first, copy)
  const second = writeTodos(first, { remove: ['a'], updates: [{ id:'join', after:['b'] }], items:[item('extra')] })
  assert.deepEqual(readTodos(second, { since: 1 }).removed, ['a'])
  assert.deepEqual(readTodos(second, { id:'extra' }).items[0].after, [])
  const third = writeTodos(second, { items: [item('a', [])] })
  assert.equal(readTodos(third, { since: 1 }).removed, undefined)
  assert.equal(readTodos(third, { id: 'a' }).items.length, 1)
  assert.deepEqual(readTodos(undefined, {}), { revision: 0, items: [] })
})

test('deletion history is bounded and old cursors request a full refresh', () => {
  let board = writeTodos(undefined, { items: [item('keep')] })
  for (let i = 0; i < 65; i++) {
    const id = String(i)
    board = writeTodos(writeTodos(board, { items: [item(id)] }), { remove: [id] })
  }
  const stale = readTodos(board, { since: 1 })
  assert.equal(stale.reset, true)
  assert.deepEqual(stale.items.map(i => i.id), ['keep'])
  assert.deepEqual(readTodos(board, { since: board.revision-1 }).removed, ['64'])
})

const call = (name, args = {}, id = name) => ({ text: '', calls: [{ id, name, arguments: JSON.stringify(args) }] })
const finish = {text:'ok',calls:[]}
function options(t, step, extra={}) {
  const store = new SqliteRunStore(':memory:')
  t.after(() => store.close())
  return { principal:'me', requestId:'turn', scopeKey:'scope', prompt:'main', todos:true, store, provider:{id:'model', step}, ...extra }
}
const parallel = { items:[item('a'),item('b')] }

for (const allowDelegation of [false, true]) test('parallel work can finish entirely on the root, delegation=' + allowDelegation, async t => {
  const opts = options(t, async ({messages, tools}) => {
    const last = messages.at(-1)
    assert.equal(tools.some(tool => tool.name === 'delegate'), allowDelegation)
    assert.equal(messages[0].content, todoGuidance(allowDelegation))
    if (!allowDelegation) assert.doesNotMatch(messages[0].content, /delegat|assistant/i)
    if (last.role === 'user') return call('todo_write', parallel)
    const result = JSON.parse(last.content)
    if (last.callId === 'todo_write') {
      assert.deepEqual(result.ready, ['a','b'])
      assert.equal(result.parallel, true)
      assert.equal(!!result.hint, allowDelegation)
      return call('todo_write', {updates:[done('a'), done('b')]}, 'end')
    }
    if (last.callId === 'end') return call('todo_read')
    assert.deepEqual(result.items.map(i => i.status), ['completed','completed'])
    return finish
  }, {allowDelegation})
  const run = await runHarness(opts)
  assert.equal(run.status, 'completed', run.output)
  assert.equal(opts.store.events('me',run.runId).filter(e => e.type === 'task.started').length, 1)
})

test('each assistant gets a private checklist and cannot complete the root checklist by returning', async t => {
  const opts = options(t, async ({messages, tools}) => {
    const prompt = messages.find(m => m.role === 'user').content
    const last = messages.at(-1)
    if (prompt === 'limited') {
      assert.ok(tools.every(tool => !tool.name.startsWith('todo_')))
      return finish
    }
    if (prompt === 'child') {
      if (last.role === 'user') return call('todo_read')
      const result = JSON.parse(last.content)
      if (last.callId === 'todo_read') {
        assert.deepEqual(result.items, [])
        return call('todo_write', parallel)
      }
      assert.equal(result.hint, undefined)
      return finish
    }
    if (last.role === 'user') return call('todo_write', {items:[item('parent')]})
    if (last.callId === 'todo_write') return call('delegate', {tasks:[{prompt:'child', files:[]},{prompt:'limited',files:[],role:'reader'}]})
    if (last.callId === 'delegate') {
      assert.deepEqual(JSON.parse(last.content).map(r=>r.output), ['ok','ok'])
      return call('todo_read')
    }
    assert.deepEqual(JSON.parse(last.content).items, [{...item('parent',[]),status:'pending'}])
    return finish
  }, {allowDelegation:true, roles:{reader:{tools:[]}}, limits:{maxDepth:2}})
  const run = await runHarness(opts)
  assert.equal(run.status, 'completed', run.output)
})

test('recovery rebuilds only committed patches, without replaying model calls or refused changes', async t => {
  let crash = true
  const opts = options(t, async ({messages}) => {
    const last = messages.at(-1)
    if (last.role === 'user') return call('todo_write', {items:[...plan.items, item('independent')]})
    if (last.callId === 'todo_write') return call('todo_write', {updates:[done('start')]}, 'start')
    if (last.callId === 'start') return call('todo_write', {updates:[done('end')]}, 'invalid')
    if (last.callId === 'invalid') {
      assert.equal(JSON.parse(last.content).executed, false)
      if (crash) {crash=false;throw Error('lost connection')}
      return call('todo_read', {filter:'ready'})
    }
    assert.equal(JSON.parse(last.content).revision, 2)
    assert.deepEqual(JSON.parse(last.content).items.map(i => i.id), ['a','b','independent'])
    return finish
  })
  const first = await runHarness(opts)
  assert.equal(first.status, 'failed')
  assert.match(first.output, /lost connection/)
  opts.store.retryTask('me', first.runId, first.runId, 'resume')
  const run = await runHarness({...opts, resume:true})
  assert.equal(run.status, 'completed', run.output)
  const events = opts.store.events('me',run.runId)
  assert.equal(events.filter(e => e.type === 'tool.completed' && e.data.name === 'todo_write').length,2)
  await assert.rejects(runHarness({...opts, todos:false}), /different request/)
})

test('duplicate todos suggest a valid edit without mutating progress or exposing titles', () => {
  const id = 'read"item'
  const board = writeTodos(undefined, { items: [{ id, title: 'private note', status: 'running' }] })
  for (let i = 0; i < 2; i++) {
    assert.throws(() => writeTodos(board, { items: [{ id, title: 'again', status: 'completed' }] }), error => {
      assert.match(error.message, /Duplicate todo .*current status: running/)
      assert.doesNotMatch(error.message, /private note|again/)
      const input = JSON.parse(error.message.split('e.g. ')[1])
      assert.deepEqual(input, { revision: 1, updates: [{ id, status: 'completed' }] })
      assert.equal(writeTodos(board, input).items[0].status, 'completed')
      return true
    })
  }
  assert.equal(board.revision, 1)
  assert.equal(board.items[0].status, 'running')
  assert.throws(() => writeTodos(board, { revision: 0, items: [item(id)] }), /Stale/)
})
