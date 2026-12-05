import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SqliteRunStore, createWorkspace, runHarness } from '../dist/index.js'
const response = (text) => ({ text, calls: [] })
const call = (name, args, id = name) => ({ text: '', calls: [{ id, name, arguments: JSON.stringify(args) }] })
function options(t, step, extra = {}) {
  const store = new SqliteRunStore(':memory:')
  t.after(() => store.close())
  return {
    store,
    provider: { id: 'model', step },
    scopeKey: 'grant/v1',
    principal: 'test',
    requestId: 'request',
    prompt: 'root',
    ...extra,
  }
}

test('private edits flow through dependency reports and an explicit parent CAS before delivery', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'harness-proposal-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'note'), 'first')
  const ws = await createWorkspace(dir, { writable: true })
  let old, published
  const opts = options(
    t,
    async ({ messages, tools }) => {
      const prompt = messages.find((m) => m.role === 'user').content,
        last = messages.at(-1)
      if (prompt === 'edit') {
        if (last.role === 'user') return call('file_read', { path: 'note' })
        if (last.callId === 'file_read') {
          old = JSON.parse(last.content).revision
          return call('file_edit', { path: 'note', revision: old, text: 'second' })
        }
        return response('proposal ready')
      }
      if (prompt === 'review') {
        assert.match(messages[0].content, /proposal ready/)
        assert.equal(await readFile(join(dir, 'note'), 'utf8'), 'first')
        assert.ok(!tools.some(tool => tool.name === 'file_edit' || tool.name === 'apply_artifact'))
        if (last.role === 'user') return call('file_read', { path: 'note' })
        const candidate = JSON.parse(last.content)
        assert.equal(candidate.text, 'second')
        assert.notEqual(candidate.revision, old)
        return response('reviewed')
      }
      if (last.role === 'user')
        return call('delegate', {
          tasks: [
            { key: 'review', prompt: 'review', files: ['note'], after: ['write'] },
            { key: 'write', role: 'editor', prompt: 'edit', files: ['note'], writeFiles: ['note'] },
          ],
        })
      if (last.callId === 'delegate') {
        const [review, edit] = JSON.parse(last.content)
        assert.equal(review.output, 'reviewed')
        assert.equal(edit.status, 'completed')
        assert.ok(tools.some((t) => t.name === 'apply_artifact'))
        published = edit.artifacts[0]
        return call('read_artifact', { id: published.id }, 'single-small')
      }
      if (last.callId === 'single-small') {
        assert.deepEqual(JSON.parse(last.content), { ...published, text:'second' })
        return call('apply_artifact', { id: published.id })
      }
      return response('accepted')
    },
    {
      allowDelegation: true,
      roles: { editor: { instructions: 'Propose the edit', tools: ['file_read', 'file_edit'] } },
      ...ws,
    },
  )
  const run = await runHarness(opts)
  assert.equal(run.output, 'accepted', run.output)
  assert.equal(await readFile(join(dir, 'note'), 'utf8'), 'second')
  const events = opts.store.events('test', run.runId)
  assert.equal(events.filter((e) => e.type === 'artifact.proposed').length, 1)
  assert.equal(
    events.filter((e) => e.type === 'tool.completed' && e.data.name === 'apply_artifact').length,
    1,
  )
})

test('dependency snapshots require a file grant and reject competing candidate versions', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'harness-dependency-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'note'), 'original')
  const workspace = await createWorkspace(dir, { writable: true })
  const seen = []
  const run = await runHarness(options(t, async ({messages}) => {
    const prompt = messages.find(m => m.role === 'user').content, last = messages.at(-1)
    if (prompt === 'root') {
      if (last.role === 'user') return call('delegate', { tasks: [
        ...['one', 'two'].map(key => ({key, prompt: key, files: ['note'], writeFiles: ['note']})),
        {prompt: 'no grant', files: [], after: ['one']},
        {prompt: 'conflict', files: ['note'], after: ['one', 'two']},
      ] })
      const reports = JSON.parse(last.content)
      assert.equal(reports[2].output, 'denied')
      assert.match(reports[3].error, /Conflicting upstream proposals for note/)
      return response('checked')
    }
    seen.push(prompt)
    if (last.role === 'user') return call('file_read', {path:'note'})
    if (prompt === 'no grant') {
      assert.match(JSON.parse(last.content).error, /outside|snapshot/i)
      return response('denied')
    }
    if (last.callId === 'file_read') return call('file_edit', {
      path: 'note', revision: JSON.parse(last.content).revision, text: prompt,
    })
    return response('proposed')
  }, { ...workspace, allowDelegation: true }))
  assert.equal(run.output, 'checked')
  assert.ok(!seen.includes('conflict'))
  assert.equal(await readFile(join(dir, 'note'), 'utf8'), 'original')
})

test('a scoped assistant finds a line and patches it without exchanging the full file', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'harness-patch-handoff-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const original = 'large fixture, omitted from handoff\n'.repeat(1500) + 'timeout = 30\n'
  await writeFile(join(dir, 'config'), original)
  await writeFile(join(dir, 'notes'), 'review only')
  const workspace = await createWorkspace(dir, { writable: true, extendedTools: true })
  let checked = false, proposal
  const opts = options(t, async ({ messages, tools }) => {
    const prompt = messages.find(m => m.role === 'user').content, last = messages.at(-1)
    if (prompt === 'edit timeout') {
      if (last.role === 'user') return call('file_search', { query: 'timeout =' })
      if (last.callId === 'file_search') {
        const { matches } = JSON.parse(last.content)
        assert.equal(matches.length, 1)
        assert.deepEqual(matches[0].hits, [{ line: 1501, snippet: 'timeout = 30' }])
        assert.ok(!last.content.includes('large fixture'))
        return call('file_patch', {
          path: matches[0].path, revision: matches[0].revision,
          edits: [{ oldText: matches[0].hits[0].snippet, newText: 'timeout = 60' }],
        })
      }
      assert.equal(JSON.parse(last.content).path, 'config')
      assert.equal(JSON.parse(last.content).proposal, 'staged')
      return response('Updated timeout to 60')
    }
    if (prompt === 'review') {
      assert.ok(!tools.some(t => t.name === 'file_patch' || t.name === 'file_edit'))
      if (last.role === 'user') return call('file_search', { paths: ['config'], query: 'timeout' })
      assert.match(JSON.parse(last.content).error, /outside/)
      checked = true
      return response('Ready')
    }
    if (last.role === 'user') {
      assert.ok(!tools.some(t => t.name === 'read_artifact'))
      return call('delegate', { tasks: [
        { prompt: 'edit timeout', files: ['config'], writeFiles: ['config'] },
        { prompt: 'review', files: ['notes'] },
      ] })
    }
    if (last.callId === 'delegate') {
      assert.equal(await readFile(join(dir, 'config'), 'utf8'), original)
      const [author] = JSON.parse(last.content)
      proposal = author.artifacts[0].id
      assert.ok(tools.some(t => t.name === 'read_artifact'))
      return call('read_artifact', { id: proposal })
    }
    if (last.callId === 'read_artifact') {
      const review = JSON.parse(last.content)
      const offset = original.lastIndexOf('30')
      assert.deepEqual(review.change, { start: offset, oldLength: 1, newLength: 1, before: '3', after: '6',
        leadingContext: original.slice(offset - 60, offset), trailingContext: '0\n' })
      assert.equal(review.previewTruncated, false)
      return call('read_artifact', { id: proposal, view: 'file', offset: original.lastIndexOf('timeout') }, 'read-tail')
    }
    if (last.callId === 'read-tail') {
      assert.equal(JSON.parse(last.content).text, 'timeout = 60\n')
      return call('read_artifact', { ids: ['short', proposal, '0'.repeat(64), proposal] }, 'batch-review')
    }
    if (last.callId === 'batch-review') {
      const batch = JSON.parse(last.content)
      assert.equal(batch.items.length, 3)
      assert.deepEqual(batch.items[0], {index:0,error:'invalid_id'})
      assert.equal(batch.items[1].id, proposal)
      assert.equal(batch.items[1].path, 'config')
      assert.equal(batch.items[1].change.after, '6')
      assert.equal(batch.items[1].baseRevision, undefined)
      assert.deepEqual(batch.items[2], {id:'0'.repeat(64),error:'unavailable'})
      assert.ok(batch.hints.invalid_id && batch.hints.unavailable)
      assert.equal(await readFile(join(dir,'config'),'utf8'), original)
      return call('apply_artifact', { id: proposal })
    }
    return response('accepted')
  }, { ...workspace, allowDelegation: true })
  const result = await runHarness(opts)
  assert.equal(result.output, 'accepted', result.output)
  assert.equal(checked, true)
  assert.equal(await readFile(join(dir, 'config'), 'utf8'), original.replace('timeout = 30', 'timeout = 60'))
})

test('terminal output contracts allow bounded corrections without repeating a write', async (t) => {
  let wrote = 0,
    seen = 0
  const opts = options(
    t,
    () => {
      seen++
      return seen === 1 ? call('save', {}) : response(seen === 2 ? 'wrong' : '{"done":true}')
    },
    {
      tools: [
        {
          name: 'save',
          effect: 'write',
          description: 'record',
          inputSchema: { type: 'object' },
          execute: async () => {
            wrote++
            return true
          },
        },
      ],
      outputSchema: { type: 'object', required: ['done'], properties: { done: { const: true } } },
    },
  )
  assert.equal((await runHarness(opts)).output, '{"done":true}')
  assert.equal(wrote, 1)
  assert.equal(seen, 3)
})

test('commands target a live task and are idempotent; an in-flight final response cannot erase steering', async (t) => {
  const started = Promise.withResolvers(),
    release = Promise.withResolvers()
  let id = ''
  const opts = options(
    t,
    async ({ messages }) => {
      if (messages.at(-1).content === 'updated') return response('used update')
      started.resolve()
      await release.promise
      return response('stale')
    },
    {
      onClaimed: (run) => {
        id = run.runId
      },
    },
  )
  const running = runHarness(opts)
  await started.promise
  const cmd = { taskId: id, id: 'once', action: 'message', text: 'updated' }
  opts.store.command('test', id, cmd)
  opts.store.command('test', id, cmd)
  assert.throws(() => opts.store.command('other', id, cmd))
  release.resolve()
  assert.equal((await running).output, 'used update')
  assert.equal(opts.store.events('test', id).filter((e) => e.type === 'command.queued').length, 1)
})

test('uncertain write can be reconciled and resumed without dispatching it again', async (t) => {
  let count = 0
  const opts = options(
    t,
    ({ messages }) => (messages.at(-1).role === 'tool' ? response('confirmed') : call('send', {})),
    {
      tools: [
        {
          name: 'send',
          description: 'save data',
          effect: 'write',
          inputSchema: { type: 'object' },
          execute: async () => {
            count++
            throw Error('lost receipt')
          },
        },
      ],
    },
  )
  const failed = await runHarness(opts)
  const op = opts.store.events('test', failed.runId).find((e) => e.type === 'tool.unknown').data.operationId
  assert.equal(failed.status, 'failed')
  opts.store.reconcile('test', failed.runId, op, { executed: true, result: 'delivered' })
  const resumed = await runHarness({ ...opts, resume: true })
  assert.equal(resumed.output, 'confirmed')
  assert.equal(count, 1)
  assert.equal(opts.store.events('test', failed.runId).filter((e) => e.type === 'run.resumed').length, 1)
})

test('budget reservations cap use across siblings and charge unreported usage conservatively', async (t) => {
  let calls = 0
  const opts = options(t, null, {
    limits: { maxTokens: 10, maxCostMicros: 5 },
    allowDelegation: true,
    provider: {
      id: 'meter',
      quote: () => ({ tokens: 7, costMicros: 4 }),
      step: async () => {
        calls++
        return call('delegate', { tasks: [{ prompt: 'check', files: [] }] })
      },
    },
  })
  const run = await runHarness(opts)
  assert.equal(run.status, 'failed')
  assert.match(run.output, /budget exhausted/)
  assert.equal(calls, 1)
})

test('nested delegation works with one active model slot; cycles fail before allocating children', async (t) => {
  const opts = options(
    t,
    ({ messages }) => {
      const input = messages.find((m) => m.role === 'user').content
      if (messages.at(-1).role === 'tool') return response(JSON.parse(messages.at(-1).content)[0].output)
      if (input === 'leaf') return response('leaf done')
      return call('delegate', { tasks: [{ prompt: input === 'root' ? 'middle' : 'leaf', files: [] }] })
    },
    { allowDelegation: true, limits: { maxDepth: 2, concurrency: 1 } },
  )
  const run = await runHarness(opts)
  assert.equal(run.output, 'leaf done')
  const cycle = await runHarness({
    ...opts,
    requestId: 'cycle',
    provider: {
      id: 'cycles',
      step: async ({ messages }) =>
        messages.at(-1).role === 'tool'
          ? response(JSON.parse(messages.at(-1).content).error)
          : call('delegate', { tasks: [{ prompt: 'no', files: [], key: 'A', after: ['A'] }] }),
    },
  })
  assert.match(cycle.output, /Cyclic/)
  assert.equal(opts.store.events('test', cycle.runId).filter((e) => e.type === 'task.started').length, 1)
})

test('a child cannot re-grant a readable but unwritable file to a grandchild', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'parent-grant-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await Promise.all(['a', 'b'].map((path) => writeFile(join(dir, path), path)))
  const opts = options(
    t,
    ({ messages }) => {
      const who = messages.find((m) => m.role === 'user').content
      if (messages.at(-1).role === 'tool') return response('result ' + messages.at(-1).content)
      const task =
        who === 'root'
          ? { prompt: 'middle', files: ['a', 'b'], writeFiles: ['a'] }
          : { prompt: 'leaf', files: ['b'], writeFiles: ['b'] }
      assert.notEqual(who, 'leaf')
      return call('delegate', { tasks: [task] })
    },
    { ...(await createWorkspace(dir, { writable: true })), allowDelegation: true, limits: { maxDepth: 2 } },
  )
  const run = await runHarness(opts)
  assert.match(run.output, /outside the parent proposal grant/)
  assert.equal(await readFile(join(dir, 'b'), 'utf8'), 'b')
})

test('async parent can wait for any child then join the rest even at one model slot', async (t) => {
  const outputs = []
  const opts = options(
    t,
    ({ messages }) => {
      const last = messages.at(-1),
        prompt = messages.find((m) => m.role === 'user').content
      if (prompt !== 'root') return response(prompt + ' result')
      if (last.role === 'user' && /remaining children/.test(last.content)) return response('joined')
      if (last.role === 'user')
        return call('spawn_tasks', {
          tasks: [
            { prompt: 'a', files: [] },
            { prompt: 'b', files: [] },
          ],
        })
      if (last.callId === 'spawn_tasks') {
        const ids = JSON.parse(last.content).map((r) => r.taskId)
        return call('wait_tasks', { ids, mode: 'any' })
      }
      outputs.push(...JSON.parse(last.content))
      return response('joined')
    },
    { asyncTeam: true, allowDelegation: true, limits: { concurrency: 1 } },
  )
  const run = await runHarness(opts)
  assert.equal(run.output, 'joined')
  assert.ok(outputs.length >= 1)
  assert.equal(opts.store.events('test', run.runId).filter((e) => e.type === 'task.completed').length, 3)
})

test('serial session turns retain earlier messages only inside the original authority', async (t) => {
  const opts = options(
    t,
    ({ messages }) =>
      response(
        messages
          .filter((m) => m.role === 'user')
          .map((m) => m.content)
          .join('|'),
      ),
    { sessionId: 'session' },
  )
  assert.equal((await runHarness(opts)).output, 'root')
  assert.equal((await runHarness({ ...opts, prompt: 'next', requestId: 'second' })).output, 'root|next')
  assert.match(
    (await runHarness({ ...opts, scopeKey: 'other', requestId: 'forbidden' })).output,
    /another model or grant/,
  )
  assert.equal((await runHarness({ ...opts, principal: 'other', prompt: 'private' })).output, 'private')
})

test('an empty host rejection still fails and missing deliverables cannot conclude successfully', async (t) => {
  const opts = options(t, () => response('finished'), {
    maxOutputRepairs: 0,
    acceptOutput: async () => ({ accepted: false, feedback: '' }),
  })
  assert.equal((await runHarness(opts)).status, 'failed')
  const run = await runHarness({
    ...opts,
    requestId: 'deliver',
    acceptOutput: undefined,
    deliverables: [{ path: 'output' }],
    captureFiles: async () => ({ output: null }),
  })
  assert.equal(run.status, 'failed')
  assert.match(run.output, /Required file missing/)
})

test('a role cannot bypass a hard allowance by invoking an unmetered executor', async (t) => {
  const opts = options(t, () => response('done'), {
    limits: { maxTokens: 100 },
    tools: [
      {
        name: 'external',
        effect: 'write',
        unmeteredInference: true,
        description: 'start',
        inputSchema: { type: 'object' },
        execute: async () => null,
      },
    ],
  })
  await assert.rejects(runHarness(opts), /external executor cannot guarantee/)
})

test('approval is bound to reviewed args, principal and one attempt, with replayable decisions and cursors', async (t) => {
  const { subscribeRun } = await import('../dist/index.js')
  let wrote = 0,
    runId
  const opts = options(
    t,
    ({ messages }) =>
      messages.at(-1).role === 'tool' ? response(messages.at(-1).content) : call('save', { value: 'item' }),
    {
      approvals: { tools: ['save'], timeoutMs: 5000 },
      onClaimed: (r) => {
        runId = r.runId
      },
      tools: [
        {
          name: 'save',
          description: 'save',
          inputSchema: { type: 'object' },
          effect: 'write',
          execute: async (args, ctx) => {
            assert.equal(ctx.attemptId, runId + '/1')
            assert.equal(ctx.grantDigest.length, 64)
            return ++wrote
          },
        },
      ],
    },
  )
  const running = runHarness(opts)
  let cursor
  for await (const event of subscribeRun(opts.store, 'test', runId, { pollMs: 1 })) {
    if (event.type !== 'approval.requested') continue
    cursor = event.sequence
    const challenge = event.data.challenge
    assert.equal(wrote, 0)
    assert.equal(opts.store.journal('test', runId).read('approval/' + challenge).args.value, 'item')
    assert.throws(
      () => opts.store.decideApproval('other', runId, { challenge, decision: 'allow' }),
      /not found/,
    )
    const decision = { challenge, decision: 'allow' }
    opts.store.decideApproval('test', runId, decision)
    opts.store.decideApproval('test', runId, decision)
    assert.throws(() => opts.store.decideApproval('test', runId, { challenge, decision: 'deny' }), /conflict/)
    break
  }
  assert.equal((await running).output, '1')
  const tail = []
  for await (const event of subscribeRun(opts.store, 'test', runId, { after: cursor })) tail.push(event)
  assert.equal(tail[0].sequence, cursor + 1)
  assert.equal(tail.at(-1).type, 'run.completed')
  assert.equal(tail.filter((e) => e.type === 'approval.decided').length, 1)
  assert.equal(wrote, 1)
})

test('timed-out approval records a rejection without creating a write intent', async (t) => {
  let writes = 0
  const opts = options(
    t,
    ({ messages }) =>
      messages.at(-1).role === 'tool' ? response(messages.at(-1).content) : call('save', {}),
    {
      approvals: { tools: ['save'], timeoutMs: 5 },
      tools: [
        {
          name: 'save',
          description: 'save',
          inputSchema: { type: 'object' },
          effect: 'write',
          execute: async () => ++writes,
        },
      ],
    },
  )
  const run = await runHarness(opts)
  assert.deepEqual(JSON.parse(run.output), { error: 'Approval denied or expired', executed: false })
  assert.equal(writes, 0)
  const events = opts.store.events('test', run.runId)
  assert.ok(events.find((e) => e.type === 'tool.rejected'))
  assert.ok(!events.find((e) => e.type === 'tool.started'))
  assert.throws(() =>
    opts.store.decideApproval('test', run.runId, {
      challenge: events.find((e) => e.type === 'approval.requested').data.challenge,
      decision: 'allow',
    }),
  )
})

test('child output schema must pass before sibling consumes its result', async (t) => {
  const opts = options(
    t,
    ({ messages }) => {
      const prompt = messages.find((m) => m.role === 'user').content,
        last = messages.at(-1)
      if (prompt === 'writer') return response(messages.length === 2 ? 'bad' : '{"n":7}')
      if (prompt === 'review') {
        assert.match(messages[0].content, /\\"n\\":7/)
        return response('approved')
      }
      if (last.role === 'tool') return response(JSON.parse(last.content)[1].output)
      return call('delegate', {
        tasks: [
          { key: 'w', role: 'writer', prompt: 'writer', files: [] },
          { after: ['w'], prompt: 'review', files: [] },
        ],
      })
    },
    {
      allowDelegation: true,
      roles: {
        writer: {
          maxSteps: 2,
          outputSchema: { type: 'object', required: ['n'], properties: { n: { const: 7 } } },
        },
      },
    },
  )
  assert.equal((await runHarness(opts)).output, 'approved')
})

test('a non-serializable write result leaves one durable uncertain operation', async (t) => {
  let writes = 0
  const opts = options(t, () => call('save', {}), {
    tools: [
      {
        name: 'save',
        description: 'save',
        effect: 'write',
        inputSchema: { type: 'object' },
        execute: async () => {
          writes++
          const cycle = {}
          cycle.self = cycle
          return cycle
        },
      },
    ],
  })
  const run = await runHarness(opts)
  assert.match(run.output, /Outcome unknown/)
  const events = opts.store.events('test', run.runId)
  assert.equal(events.filter((e) => e.type === 'tool.unknown').length, 1)
  assert.equal(writes, 1)
  const op = events.find((e) => e.type === 'tool.unknown').data.operationId
  assert.equal(opts.store.journal('test', run.runId).read('tool/' + op).unknown, true)
})

test('an unchanged pre-existing file cannot satisfy a host-required edit', async (t) => {
  const { createMemoryWorkspace } = await import('../dist/index.js')
  const ws = createMemoryWorkspace({ deliverable: 'old' }, { writable: true })
  let feedbackSeen = false
  const opts = options(
    t,
    ({ messages }) => {
      const last = messages.at(-1)
      if (last.role === 'user') {
        if (last.content === 'root') return response('saved')
        assert.match(last.content, /same content as at admission/)
        feedbackSeen = true
        return call('file_read', { path: 'deliverable' })
      }
      if (last.callId === 'file_read')
        return call('file_edit', {
          path: 'deliverable',
          revision: JSON.parse(last.content).revision,
          text: 'new',
        })
      return response('saved and confirmed')
    },
    { ...ws, deliverables: [{ path: 'deliverable', changed: true }] },
  )
  const run = await runHarness(opts)
  assert.equal(run.output, 'saved and confirmed')
  assert.ok(feedbackSeen)
  assert.ok(opts.store.journal('test', run.runId).read('deliverable-baseline').revisions.deliverable)
})

test('host edits to an admitted role cannot expand a child grant or remove an output requirement', async (t) => {
  const { createMemoryWorkspace } = await import('../dist/index.js')
  const project = createMemoryWorkspace({ note: 'initial' }, { writable: true })
  const reviewer = { tools: ['file_read'] }
  const deliverables = [{ path: 'absent' }]
  const opts = options(
    t,
    ({ messages, tools }) => {
      const prompt = messages.find((m) => m.role === 'user').content
      if (prompt === 'child') {
        assert.deepEqual(
          tools.map((t) => t.name),
          ['file_read'],
        )
        return response('inspected')
      }
      if (messages.at(-1).role === 'tool') return response('finished')
      return call('delegate', {
        tasks: [{ role: 'reviewer', prompt: 'child', files: ['note'], writeFiles: ['note'] }],
      })
    },
    {
      ...project,
      allowDelegation: true,
      roles: { reviewer },
      deliverables,
      maxOutputRepairs: 0,
      onClaimed: () => {
        reviewer.tools.push('file_edit')
        deliverables.length = 0
      },
    },
  )
  const run = await runHarness(opts)
  assert.equal(run.status, 'failed')
  assert.match(run.output, /Required file missing/)
  assert.equal(opts.store.events('test', run.runId).filter((e) => e.type === 'task.completed').length, 1)
})

test('run metrics retain unreported usage coverage across parent and child', async (t) => {
  const { runMetrics } = await import('../dist/index.js')
  const opts = options(
    t,
    ({ messages }) => {
      if (messages[0]?.content?.includes('assigned task')) return response('done')
      if (messages.at(-1).role === 'tool')
        return { ...response('reviewed'), usage: { inputTokens: 3, outputTokens: 2, costMicros: 4 } }
      return {
        ...call('delegate', { tasks: [{ prompt: 'check', files: [] }] }),
        usage: { inputTokens: 10, outputTokens: 7, cachedInputTokens: 4 },
      }
    },
    { allowDelegation: true },
  )
  const run = await runHarness(opts)
  const stats = runMetrics(opts.store, 'test', run.runId)
  assert.equal(stats.tasks, 2)
  assert.equal(stats.observedAttempts, 2)
  assert.equal(stats.inference.started, 3)
  assert.equal(stats.inference.metered, 2)
  assert.equal(stats.inference.inputTokens, 13)
  assert.equal(stats.inference.outputTokens, 9)
  assert.equal(stats.inference.cacheReported, 1)
  assert.equal(stats.inference.costReported, 1)
  assert.equal(stats.tools.completed, 1)
})

test('resume replays an earlier failed delivery check after a later turn created the file', async (t) => {
  const { createMemoryWorkspace } = await import('../dist/index.js')
  let offline = true
  const ws = createMemoryWorkspace({}, { writable: true })
  const opts = options(
    t,
    ({ messages }) => {
      const last = messages.at(-1)
      if (last.role === 'tool') {
        if (offline) throw new Error('transient after write')
        return response('confirmed after creating the file')
      }
      if (last.content === 'root') return response('premature answer')
      assert.match(last.content, /Required file missing/)
      return call('file_edit', { path: 'delivery', revision: 'new', text: 'ready' })
    },
    { ...ws, deliverables: [{ path: 'delivery' }] },
  )
  const first = await runHarness(opts)
  assert.equal(first.status, 'failed')
  assert.equal(
    opts.store.journal('test', first.runId).read('accept/' + first.runId + '/0').feedback,
    'Required file missing or at an unexpected revision: delivery',
  )
  opts.store.retryTask('test', first.runId, first.runId, 'online')
  offline = false
  const resumed = await runHarness({ ...opts, resume: true })
  assert.equal(resumed.output, 'confirmed after creating the file')
  assert.equal(
    opts.store
      .events('test', first.runId)
      .filter((e) => e.type === 'tool.completed' && e.data.name === 'file_edit').length,
    1,
  )
})

for (const name of ['delegate', 'spawn_tasks']) {
  test(name + ' rejects the entire unknown-role batch before budgets, including on recovery', async t => {
    let interrupt = true
    const plans = [{ prompt: 'a', files: [], role: 'reader' }, { prompt: 'b', files: [] }]
    const opts = options(t, ({ messages }) => {
      const last = messages.at(-1)
      if (messages.find(m => m.role === 'user').content !== 'root') return response('read')
      if (last.content === 'root')
        return call(name, { tasks: [plans[0], { ...plans[1], role: 'assistant' }] }, 'invalid')
      if (last.callId === 'invalid') {
        const receipt = JSON.parse(last.content)
        assert.equal(receipt.executed, false)
        assert.match(receipt.error, /assistant.*task 2.*reader.*Omit role/)
        if (interrupt) throw new Error('interrupt after rejection')
        return call(name, { tasks: plans }, 'corrected')
      }
      if (last.callId === 'corrected' && name === 'spawn_tasks')
        return call('wait_tasks', { ids: JSON.parse(last.content).map(report => report.taskId), mode: 'all' })
      assert.deepEqual(JSON.parse(last.content).map(report => report.status), ['completed', 'completed'])
      return response('both finished')
    }, { allowDelegation: true, asyncTeam: name === 'spawn_tasks', roles: { reader: {} }, limits: { maxChildren: 2 } })
    const { runMetrics } = await import('../dist/index.js')
    const initial = await runHarness(opts)
    assert.equal(initial.status, 'failed')
    assert.deepEqual(runMetrics(opts.store, 'test', initial.runId).children, { created: 0, withInference: 0, completed: 0 })
    opts.store.retryTask('test', initial.runId, initial.runId, 'recover')
    interrupt = false
    const resumed = await runHarness({ ...opts, resume: true })
    assert.equal(resumed.output, 'both finished')
    assert.deepEqual(runMetrics(opts.store, 'test', resumed.runId).children, { created: 2, withInference: 2, completed: 2 })
  })
}

test('loads a collaboration template into the existing SDK loop, resolving Skills only for the selected role', async t => {
  const template = {
    id:'research', version:'1.0.0', name:'Lab', description:'Research roles', sharedInstructions:'Shared research agreement',
    mainInstructions:'Organize the evidence', todoMaintainer:'main', roles:[
      {id:'reviewer', name:'Reviewer', description:'Check results', instructions:'Reviewer private instructions', model:'review-model', skills:['statistics','offline']},
      {id:'writer', name:'Writer', description:'Write up results', instructions:'Writer private instructions', skills:['writing']},
    ],
  }
  const lookedUp = []
  const reviewer = {id:'authorized-review-model', step({messages}) {
    assert.match(messages[0].content,/Reviewer private instructions/)
    assert.match(messages[0].content,/statistics reference text/)
    assert.match(messages[0].content,/Unavailable Skills: offline/)
    return response('verified')
  }}
  const opts = options(t, ({messages,tools}) => {
    assert.match(messages[0].content,/reviewer: Reviewer/)
    assert.doesNotMatch(messages[0].content,/private instructions|statistics reference text/)
    assert.ok(tools.some(tool=>tool.name==='delegate'))
    if (messages.at(-1).role==='user') return call('delegate',{tasks:[{prompt:'check',files:[],role:'reviewer'}]})
    assert.match(messages.at(-1).content,/verified/)
    return response('delivered')
  }, {allowDelegation:true,collaboration:{template,resolveProvider:role=>role.model==='review-model'?reviewer:undefined,
    resolveSkill(ref){lookedUp.push(ref);return ref==='statistics'?'statistics reference text':undefined}}})
  const record = await runHarness(opts)
  assert.equal(record.output,'delivered')
  assert.deepEqual(lookedUp,['statistics','offline'])
  assert.deepEqual(await runHarness(opts),record)
  assert.deepEqual(lookedUp,['statistics','offline'])
})
