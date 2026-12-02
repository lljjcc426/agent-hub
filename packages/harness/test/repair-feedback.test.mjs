import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { applyTextReplacements, planTextReplacements, createWorkspace, createPublicTestCommand, runHarness, SqliteRunStore } from '../dist/index.js'

const call = (id, name, args = {}) => ({ text: '', calls: [{ id, name, arguments: JSON.stringify(args) }] })
const finish = { text: 'ready', calls: [] }
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'public-check-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new SqliteRunStore(':memory:')
  t.after(() => store.close())
  const workspace = await createWorkspace(dir, { writable: true, extendedTools: true })
  return { dir, store, workspace }
}

test('Direct can replay saved ranges while diagnostic callers can identify the failed edit in its original order', () => {
  const source = 'alpha beta'
  const edits = [{ oldText: 'alpha', newText: 'a' }, { oldText: 'beta', newText: 'bb' }]
  const ranges = planTextReplacements(source, edits)
  assert.deepEqual(ranges, [{ at: 6, end: 10, text: 'bb' }, { at: 0, end: 5, text: 'a' }])
  assert.equal(applyTextReplacements(source, JSON.parse(JSON.stringify(ranges))), 'a bb')

  const overlap = [{ oldText: 'ha b', newText: '1' }, { oldText: 'alpha', newText: '2' }]
  assert.throws(() => planTextReplacements(source, overlap), /Replacements overlap/)
  assert.throws(() => planTextReplacements(source, overlap, 'revision'), error => {
    assert.equal(error.details.reason, 'overlap')
    assert.equal(error.details.editIndex, 0)
    assert.equal(error.details.matchCount, 1)
    return true
  })
})

test('a failed batch returns overlapping match counts and revision-local Unicode excerpts, without applying earlier edits', async t => {
  const { dir, store, workspace } = await setup(t)
  const source = '🍵\nfirst\nxxx\nfunction keep() {\n  return 10\n}\n'
  await writeFile(join(dir, 'notes'), source)
  let revision, round = 0
  const provider = { id: 'edit', async step({ messages }) {
    const last = messages.at(-1)
    if (round++ === 0) return call('read', 'file_read', { path: 'notes' })
    if (last.callId === 'read') revision = JSON.parse(last.content).revision
    else {
      const { executed, diagnostic } = JSON.parse(last.content)
      assert.equal(executed, false)
      assert.equal(diagnostic.editIndex, 1)
      assert.equal(diagnostic.revision, revision)
      const chars = [...source]
      for (const excerpt of diagnostic.excerpts)
        assert.equal(chars.slice(excerpt.offset, excerpt.offset + [...excerpt.text].length).join(''), excerpt.text)
      if (last.callId === 'duplicate') {
        assert.equal(diagnostic.matchCount, 2)
        assert.deepEqual(diagnostic.excerpts.map(x => chars.slice(x.focusOffset, x.focusOffset + 2).join('')), ['xx', 'xx'])
      } else {
        assert.equal(diagnostic.matchCount, 0)
        assert.match(diagnostic.excerpts[0].text, /return 10/)
        assert.ok(!diagnostic.excerpts[0].text.includes('made up'))
        return finish
      }
    }
    const duplicate = last.callId === 'read'
    return call(duplicate ? 'duplicate' : 'missing', 'file_patch', { path: 'notes', revision, edits: [
      { oldText: 'first', newText: 'changed' },
      { oldText: duplicate ? 'xx' : 'function keep() {\n  made up', newText: 'x' },
    ] })
  } }
  const run = await runHarness({ ...workspace, provider, store, principal: 'p', requestId: 'id', prompt: 'edit' })
  assert.equal(run.status, 'completed', run.output)
  assert.equal(await readFile(join(dir, 'notes'), 'utf8'), source)
})

test('a final answer cannot skip public tests; failures return to the model and later writes invalidate the success', async t => {
  const { dir, store, workspace } = await setup(t)
  const publicTests = await createPublicTestCommand(dir, [process.execPath, '-e',
    "try { if (require('fs').readFileSync('answer','utf8')==='green') process.exit(0) } catch {} console.error('expected green'); process.exit(1)"])
  let n = 0
  const provider = { id: 'repair', async step({ messages, tools }) {
    assert.ok(tools.some(x => x.name === 'run_public_tests'))
    const last = messages.at(-1)
    switch (n++) {
      case 0: return finish
      case 1: assert.match(last.content, /run_public_tests/); return call('red', 'run_public_tests')
      case 2:
        assert.match(JSON.parse(last.content).output, /expected green/)
        return call('fix', 'file_edit', { path: 'answer', revision: 'new', text: 'green' })
      case 3: return call('green', 'run_public_tests')
      case 4: assert.ok(JSON.parse(last.content).passed); return call('more', 'file_edit', { path: 'extra', revision: 'new', text: 'later' })
      case 5: return finish
      case 6: assert.match(last.content, /run_public_tests/); return call('again', 'run_public_tests')
      default: return finish
    }
  } }
  const opts = { ...workspace, publicTests, store, provider, principal: 'p', requestId: 'id', prompt: 'fix' }
  const run = await runHarness(opts)
  assert.equal(run.status, 'completed', run.output)
  const tests = store.events('p', run.runId).filter(e => e.type === 'tool.completed' && e.data.name === 'run_public_tests')
  assert.deepEqual(tests.map(e => JSON.parse(e.data.output).passed), [false, true, true])
  await assert.rejects(runHarness({ ...opts, publicTests: { ...publicTests, id: 'other' } }), /different|mismatch|bound/i)
})

test('public test commands report timeouts, bounded failure output, and distinguish failure to launch', async t => {
  const { dir } = await setup(t)
  const ctx = { signal: new AbortController().signal }
  const check = async (script, timeout) => (await createPublicTestCommand(dir, [process.execPath, '-e', script], timeout)).run(ctx)
  const timeout = await check('setInterval(()=>{}, 1000)', 50)
  assert.equal(timeout.passed, false)
  assert.match(timeout.output, /Timed out/)
  const noisy = await check("console.error('x'.repeat(10000) + 'last failure'); process.exitCode=2")
  assert.ok(noisy.output.length < 5000)
  assert.match(noisy.output, /last failure/)
  await assert.rejects((await createPublicTestCommand(dir, ['/no-such-test-program'])).run(ctx), /Could not start/)
})

test('conflicts and overlapping batches describe the untouched current revision', async t => {
  const { dir, workspace } = await setup(t)
  const original = 'abc def\n'
  await writeFile(join(dir, 'source'), original)
  const context = { signal: new AbortController().signal }
  const read = workspace.tools.find(tool => tool.name === 'file_read')
  const patch = workspace.tools.find(tool => tool.name === 'file_patch')
  const { revision } = await read.execute({ path: 'source' }, context)
  for (const [base, edits, reason] of [
    ['0'.repeat(64), [{ oldText: 'abc', newText: 'ok' }], 'revision-conflict'],
    [revision, [{ oldText: 'abc d', newText: 'one' }, { oldText: 'def', newText: 'two' }], 'overlap'],
  ]) {
    await assert.rejects(patch.execute({ path: 'source', revision: base, edits }, context), err => {
      assert.equal(err.details.reason, reason)
      assert.equal(err.details.revision, revision)
      assert.equal(err.details.matchCount, 1)
      assert.equal(err.details.excerpts[0].text, original)
      return true
    })
  }
  assert.equal(await readFile(join(dir, 'source'), 'utf8'), original)
})

test('a renewed writer obtains a fresh public test receipt instead of accepting a replayed pass', async t => {
  const { workspace, store } = await setup(t)
  let times = 0, crash = true
  const suite = { id: 'suite-v1', async run() { times++; return { passed: true, output: 'ok' } } }
  const provider = { id: 'model', async step({ messages }) {
    const last = messages.at(-1)
    if (messages.length === 1 || last.content === 'fix') return call('initial', 'run_public_tests')
    if (last.role === 'user') return call('renewed', 'run_public_tests')
    if (crash) { crash = false; throw new Error('interrupted transport') }
    return finish
  } }
  // Simulate an interrupted local writer before its second inference can be confirmed.
  const opts = { ...workspace, publicTests: suite, store, provider, principal: 'p', requestId: 'crash', prompt: 'fix' }
  const first = await runHarness(opts)
  assert.equal(first.status, 'failed')
  assert.equal(times, 1)
  store.retryTask('p', first.runId, first.runId, 'retry')
  const resumed = await runHarness({ ...opts, resume: true })
  assert.equal(resumed.status, 'completed', resumed.output)
  assert.equal(times, 2)
})

test('a finished POSIX test launcher reclaims children still holding output pipes', { skip: process.platform === 'win32' }, async t => {
  const { dir } = await setup(t)
  const script = "require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'inherit'}).unref()"
  const runner = await createPublicTestCommand(dir, [process.execPath, '-e', script], 2000)
  const result = await runner.run({ signal: new AbortController().signal })
  assert.equal(result.passed, true, result.output)
})

test('a denied public test does not execute or issue a passing receipt', async t => {
  const { workspace, store } = await setup(t)
  let started = 0
  const provider = { id: 'test', async step({ messages }) {
    return messages.length === 1 ? call('check', 'run_public_tests') : finish
  } }
  const suite = { id: 'denied', async run() { started++; return { passed: true, output: '' } } }
  const run = await runHarness({ ...workspace, provider, publicTests: suite, store, principal: 'p', requestId: 'deny',
    approvals: { tools: ['run_public_tests'], timeoutMs: 100 }, maxOutputRepairs: 0, prompt: 'test' })
  assert.equal(run.status, 'failed')
  assert.match(run.output, /run_public_tests/)
  assert.equal(started, 0)
})
