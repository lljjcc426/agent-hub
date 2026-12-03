import assert from 'node:assert/strict'
import test from 'node:test'
import { runHarness, SqliteRunStore } from '../dist/index.js'
import { stableId } from '../dist/runtime/journal.js'
import { handoffs, reportPage } from '../dist/runtime/handoff.js'

const answer = text => ({ text, calls: [] })
const invoke = (id, name, args) => ({ text: '', calls: [{ id, name, arguments: JSON.stringify(args) }] })
function run(t, step, options = {}) {
  const store = new SqliteRunStore(':memory:')
  t.after(() => store.close())
  return runHarness({ store, principal: 'p', scopeKey: 'test', requestId: 'request', prompt: 'parent',
    allowDelegation: true, provider: { id: 'model', step }, ...options })
}
const long = 'Outcome ready. ' + '😀汉\n'.repeat(500) + 'final evidence'
const plan = prompt => ({ prompt, files: [] })
const userPrompt = messages => messages.find(m => m.role === 'user').content

test('long handoffs are lossless on demand for direct parents and explicit dependencies only', async t => {
  let authorized, unrelated, prefix
  const result = await run(t, ({ messages, tools }) => {
    const prompt = userPrompt(messages), last = messages.at(-1)
    const names = tools.map(tool => tool.name)
    if (prompt === 'source') return answer(long)
    if (prompt === 'bystander') return answer('unrelated')
    if (prompt === 'consumer') {
      assert.ok(names.includes('task_result'))
      if (last.role === 'user') {
        const deps = JSON.parse(messages[0].content.split('Upstream task reports: ')[1])
        assert.equal(deps.length, 1)
        const [source] = deps
        assert.equal(source.truncated, true)
        assert.ok(Array.from(source.preview).length === source.nextOffset)
        authorized = source.taskId
        prefix = source.preview
        return invoke('read', 'task_result', { id: authorized, offset: source.nextOffset })
      }
      if (last.callId === 'read') {
        const page = JSON.parse(last.content)
        assert.equal(prefix + page.output, long)
        assert.equal(page.nextOffset, null)
        // The other sibling really exists, but it was not assigned as a dependency.
        return invoke('deny', 'task_result', { id: unrelated, offset: 0 })
      }
      assert.equal(JSON.parse(last.content).output, undefined)
      assert.match(last.content, /not a direct child/)
      return answer('verified')
    }
    if (last.role === 'user') {
      assert.deepEqual(names, ['delegate'])
      return invoke('delegate', 'delegate', { tasks: [
        { ...plan('source'), key: 'source' }, plan('bystander'), { ...plan('consumer'), after: ['source'] },
      ] })
    }
    if (last.callId === 'delegate') {
      const reports = JSON.parse(last.content)
      assert.equal(unrelated, reports[1].taskId)
      assert.equal(reports[2].output, 'verified', JSON.stringify(reports))
      assert.ok(names.includes('task_result'))
      assert.equal(reports[0].characters, Array.from(long).length)
      return invoke('tail', 'task_result', { id: authorized, offset: reports[0].characters - 14 })
    }
    assert.notEqual(authorized, unrelated)
    assert.equal(JSON.parse(last.content).output, 'final evidence')
    return answer('passed')
  }, { onClaimed: ({ runId }) => {
    const batch = stableId(runId, runId, 'delegate')
    unrelated = stableId(runId, batch, 1)
  } })
  assert.equal(result.output, 'passed')
})

test('short reports keep existing payload and tool catalog; inline mode preserves the legacy large payload', async t => {
  for (const [text, reportDelivery] of [['short', 'compact'], ['x'.repeat(1200), 'compact'], [long, 'inline']]) {
    const result = await run(t, ({ messages, tools }) => {
      if (userPrompt(messages) !== 'parent') return answer(text)
      assert.deepEqual(tools.map(t => t.name), ['delegate'])
      if (messages.at(-1).role === 'user') return invoke('d', 'delegate', { tasks: [plan('child')] })
      const [report] = JSON.parse(messages.at(-1).content)
      assert.deepEqual(report, { taskId: report.taskId, status: 'completed', output: text })
      return answer('passed')
    }, { reportDelivery })
    assert.equal(result.output, 'passed')
  }
})

test('repeated async waits reference the observed long report and keep explicit page reads available', async t => {
  let id, offset
  const result = await run(t, ({ messages, tools }) => {
    if (userPrompt(messages) !== 'parent') return answer(long)
    const last = messages.at(-1)
    if (last.role === 'user') return invoke('spawn', 'spawn_tasks', { tasks: [plan('child')] })
    if (last.callId === 'spawn') {
      id = JSON.parse(last.content)[0].taskId
      return invoke('first', 'wait_tasks', { ids: [id], mode: 'all' })
    }
    if (last.callId === 'first') {
      offset = JSON.parse(last.content)[0].nextOffset
      assert.ok(tools.find(tool => tool.name === 'task_result').inputSchema.properties.offset)
      return invoke('repeat', 'wait_tasks', { ids: [id], mode: 'all' })
    }
    if (last.callId === 'repeat') {
      assert.deepEqual(JSON.parse(last.content), [{ taskId: id, status: 'completed', previouslyReturned: true }])
      return invoke('page', 'task_result', { id, offset, limit: 7 })
    }
    const response = JSON.parse(last.content)
    assert.equal(response.output, Array.from(long).slice(offset, offset + 7).join(''))
    return answer('passed')
  }, { asyncTeam: true })
  assert.equal(result.output, 'passed')
})

test('every report fits a maximal dependency batch and full artifact metadata remains paged', () => {
  const artifacts = Array.from({length: 32}, (_, i) => ({ id: ('a' + i).padEnd(64, '0'), path: '目录/'.repeat(200) + i }))
  const originals = Array.from({length:16}, (_, i) => ({ taskId: String(i).padEnd(64, '0'), status: 'completed',
    output: '\u0002😀\\\n'.repeat(500), artifacts }))
  const views = handoffs(originals, 8192)
  assert.ok(Buffer.byteLength(JSON.stringify(views)) <= 8192)
  for (const [i, view] of views.entries()) {
    assert.equal(view.artifactCount, artifacts.length)
    assert.equal(view.taskId, originals[i].taskId)
    assert.ok(view.nextOffset > 0)
    let offset = 0
    const rows = []
    while (offset !== null) {
      const page = reportPage(originals[i], { section: 'artifacts', offset })
      assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 32768)
      rows.push(...page.artifacts)
      offset = page.nextOffset
    }
    assert.deepEqual(rows, artifacts)
  }
})

test('a bound follow-up keeps the originally visible report without cross-run report access', async t => {
  const store = new SqliteRunStore(':memory:')
  t.after(() => store.close())
  let child
  const text = 'ready ' + 'x'.repeat(5000) + '/historical-tail'
  const provider = { id: 'conversation', step: ({ messages, tools }) => {
    const last = messages.at(-1)
    if (last.role === 'user') {
      if (last.content === 'direct child') return answer(text)
      if (last.content === 'start') return invoke('d', 'delegate', { tasks: [plan('direct child')] })
      if (last.content === 'follow-up') {
        assert.ok(messages.some(m => m.role === 'tool' && JSON.parse(m.content)[0].output === text))
        assert.ok(!tools.some(tool => tool.name === 'task_result'))
        return invoke('forged', 'task_result', { id: child, offset: 0 })
      }
      assert.equal(last.content, 'different session')
      assert.ok(!JSON.stringify(messages).includes('/historical-tail'))
      return invoke('forged', 'task_result', { id: child, offset: 0 })
    }
    if (last.callId === 'forged') {
      assert.equal(JSON.parse(last.content).executed, false)
      return answer('scoped')
    }
    const [receipt] = JSON.parse(last.content)
    assert.equal(receipt.truncated, true)
    assert.ok(!last.content.includes('/historical-tail'))
    child = receipt.taskId
    return answer('first turn')
  } }
  const opts = { store, principal: 'owner', scopeKey: 'acl-1', allowDelegation: true, sessionId: 's', provider }
  assert.equal((await runHarness({ ...opts, requestId: 'a', prompt: 'start' })).output, 'first turn')
  assert.equal((await runHarness({ ...opts, requestId: 'b', prompt: 'follow-up' })).output, 'scoped')
  assert.equal((await runHarness({ ...opts, sessionId: 'other', requestId: 'c', prompt: 'different session' })).output, 'scoped')
  assert.match((await runHarness({ ...opts, scopeKey: 'acl-2', requestId: 'd', prompt: 'follow-up' })).output, /another model or grant/)
})
