import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EvidenceIndex, passages, runHarness, SqliteRunStore } from '../dist/index.js'
import { projectContext } from '../dist/context/projection.js'

test('Unicode passages reconstruct the original and rank specific English and Chinese evidence', () => {
  const raw = '舰船更正𐐀🙂\n\n' + '重复内容'.repeat(420)
  assert.equal(passages(raw).join(''), raw)
  const index = new EvidenceIndex([
    { id: 'a', origin: 'user', text: '舰船泊位更正为乙七' },
    { id: 'b', origin: 'user', text: '样本回收时间为下午三点' },
    { id: 'c', origin: 'user', text: 'Marsh station locker PL-428' },
  ])
  assert.equal(index.search('舰船泊位', 1)[0].id, 'a')
  assert.equal(index.search('locker at Marsh', 1)[0].id, 'c')
})

test('tool batch stays paired, raw evidence survives repeated reads and a correction stays pinned', () => {
  const messages = [
    { role: 'system', content: 'Never write' },
    { role: 'user', content: 'Find the signed threshold' },
    {
      role: 'assistant',
      content: '',
      calls: [
        { id: 'op1', name: 'audit', arguments: '{}' },
        { id: 'op2', name: 'audit', arguments: '{}' },
      ],
      providerState: { providerId: 'gemini', items: ['signed-native-state'] },
    },
    {
      role: 'tool',
      callId: 'op1',
      content: 'reports\n' + 'routine log\n'.repeat(420) + 'Signed threshold 12 percent; gate Z14.',
    },
    { role: 'tool', callId: 'op2', content: 'Cedar log' },
    { role: 'user', content: 'Current instruction: do not submit.' },
  ]
  const before = JSON.stringify(messages)
  const v = projectContext(messages, [], 1, new Set([5]), 1600)
  assert.ok(v.receipt.afterBytes <= 1600)
  assert.ok(v.messages.some((m) => m.content === messages[1].content))
  assert.ok(v.messages.some((m) => m.content === messages[5].content))
  const results = v.recall({ query: 'signed threshold gate' })
  assert.ok(results.passages.some((p) => p.text.includes('Z14')))
  const ref = results.passages.find((p) => p.text.includes('Z14')).id
  assert.equal(v.recall({ id: ref }).passages[0].text, 'Signed threshold 12 percent; gate Z14.')
  assert.equal(JSON.stringify(messages), before)
  const withBatch = projectContext(messages.slice(0, 5), [], 1, new Set(), 1500)
  const call = withBatch.messages.find((m) => m.role === 'assistant')
  assert.equal(call.providerState.items[0], 'signed-native-state')
  assert.deepEqual(
    withBatch.messages.filter((m) => m.role === 'tool').map((m) => m.callId),
    ['op1', 'op2'],
  )
  for (let i = 0; i < 2; i++) {
    messages.push({
      role: 'assistant',
      content: '',
      calls: [{ id: 'rec' + i, name: 'context_recall', arguments: '{}' }],
    })
    messages.push({ role: 'tool', callId: 'rec' + i, content: 'a prior search result' })
  }
  assert.ok(
    !projectContext(messages, [], 1, new Set([5]), 1800).tools.some((t) => t.name === 'context_recall'),
  )
  assert.throws(() => projectContext(messages, [], 1, new Set([5]), 30), /cannot fit/)
})

test('bound session archive is durable, principal-local, fenced after completion and available at normal run entry', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'roppo-session-'))
  const file = join(dir, 'runs.sqlite')
  let store = new SqliteRunStore(file),
    last
  const provider = {
    id: 'same-provider',
    async step(req) {
      last = req
      return { text: 'OK', calls: [] }
    },
  }
  const opts = {
    store,
    principal: 'alice',
    sessionId: 'day',
    provider,
    scopeKey: 'private',
    contextBytes: 3300,
  }
  try {
    for (let i = 0; i < 6; i++) {
      const result = await runHarness({
        ...opts,
        requestId: 'r' + i,
        prompt: i
          ? 'Routine flowers update ' + i + '\n' + 'unrelated delivery\n'.repeat(38)
          : 'The Alder private locker code is BK-714.',
      })
      assert.equal(result.status, 'completed')
    }
    store.close()
    store = new SqliteRunStore(file)
    const end = await runHarness({
      ...opts,
      store,
      requestId: 'end',
      prompt: 'What is the Alder locker code?',
    })
    assert.equal(end.status, 'completed')
    assert.ok(last.messages.some((m) => m.content.includes('BK-714')))
    assert.ok(
      store
        .events('alice', end.runId)
        .some((e) => e.type === 'context.compacted' && e.data.archivedThrough === 3),
    )
    let handle
    const inspect = {
      ...provider,
      async step() {
        handle = store.sessionEvidence('alice', active)
        return { text: 'OK', calls: [] }
      },
    }
    let active
    await runHarness({
      ...opts,
      store,
      requestId: 'inspect',
      provider: inspect,
      onClaimed: (r) => (active = r.runId),
      prompt: 'Alder',
    })
    assert.throws(() => handle.search('Alder', 2), /expired/)
    await runHarness({
      ...opts,
      store,
      principal: 'bob',
      requestId: 'bob',
      prompt: 'What is the Alder locker code?',
    })
    assert.ok(!last.messages.some((m) => m.content.includes('BK-714')))
    assert.equal(
      last.tools.some((t) => t.name === 'context_recall'),
      false,
    )
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

for (const refType of ['passage','receipt']) test('only the direct parent can resolve a '+refType+' citation to original evidence', async (t) => {
  const store = new SqliteRunStore(':memory:')
  t.after(() => store.close())
  const text = 'Signed Cedar threshold is 17 percent.\n' + 'routine log\n'.repeat(500)
  const tool = {
    name: 'inspect',
    effect: 'read',
    description: 'Read approved report',
    inputSchema: { type: 'object', properties: {} },
    execute: async () => text,
  }
  const call = (id, name, args) => ({ text: '', calls: [{ id, name, arguments: JSON.stringify(args) }] })
  let parentTurns = 0,
    childTurns = 0,
    unrelated,
    childId
  const provider = {
    id: 'parent',
    step: async ({ messages }) => {
      const last = messages.at(-1)
      if (parentTurns++ === 0)
        return call('dispatch', 'delegate', {
          tasks: [
            { key: 'audit', prompt: 'Find the signed Cedar threshold', files: [], role: 'auditor' },
            { prompt: 'Summarize the upstream report', after: ['audit'], files: [], role: 'observer' },
          ],
        })
      if (parentTurns === 2) {
        const reports = JSON.parse(last.content)
        childId = reports[0].taskId
        assert.ok(reports[0].evidence[0].text.includes('17 percent'))
        assert.ok(!reports[1].evidence)
        return call('review', 'task_result', { id: childId, section: 'evidence' })
      }
      assert.ok(JSON.parse(last.content).evidence[0].text.includes('17 percent'))
      return { text: 'verified', calls: [] }
    },
  }
  const auditor = {
    id: 'auditor',
    step: async ({ messages }) => {
      if (!childTurns++) return call('native-receipt-00001', 'inspect', {})
      const quote = messages.find((m) => m.content.startsWith('Quoted historical records'))
      const item = JSON.parse(quote.content.split('\n')[1])[0]
      return { text: 'Approved threshold. Source ' + (refType==='receipt' ? 'native-receipt-00001' : item.id), calls: [] }
    },
  }
  const observer = {
    id: 'observer',
    step: async ({ messages }) => {
      unrelated = JSON.stringify(messages)
      return { text: 'read report', calls: [] }
    },
  }
  const end = await runHarness({
    store,
    provider,
    principal: 'alice',
    requestId: 'team',
    scopeKey: 'one',
    prompt: 'Coordinate',
    roles: { auditor: { provider: auditor, contextBytes: 2100 }, observer: { provider: observer } },
    tools: [tool],
    childTools: async () => [tool],
    contextBytes: 6500,
    allowDelegation: true,
  })
  assert.equal(end.output, 'verified')
  assert.ok(!unrelated.includes('17 percent'))
})

test('the default window preserves large mandatory single-turn input and an explicit byte cap is hard', async t => {
  const store = new SqliteRunStore(':memory:')
  t.after(() => store.close())
  const prompt = 'A'.repeat(70000)
  const provider = {id:'large', async step({messages}) {
    assert.ok(messages.some(m => m.role === 'user' && m.content === prompt))
    return {text:'received',calls:[]}
  }}
  const opts = {store,principal:'p',scopeKey:'s',prompt,provider}
  assert.equal((await runHarness({...opts,requestId:'default'})).output,'received')
  assert.equal((await runHarness({...opts,requestId:'bound',contextBytes:64000})).status,'failed')
})
