import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { SqliteRunStore } from '../dist/storage/sqlite.js'

function temporaryDatabase(t) {
  const directory = mkdtempSync(join(tmpdir(), 'harness-ledger-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return join(directory, 'state', 'ledger.db')
}

const receipt = { taskId: 'reviewer', type: 'tool.completed', data: { operationId: 'change-1', bytes: 14 } }

test('identity bindings are unambiguous and arbitrary JSON model text survives reopen', t => {
  const filename = temporaryDatabase(t)
  const store = new SqliteRunStore(filename)
  const principal = 'alice-🧪'
  const exact = 'head\0body\ud800tail'
  const { run } = store.claim(principal, 'request', 'scope')
  let finished
  try {
    for (const invalid of ['alice\0suffix', 'alice\ud800']) {
      assert.throws(() => store.claim(invalid, 'request', 'scope'), /valid Unicode/)
      assert.throws(() => store.get(invalid, run.runId), /valid Unicode/)
    }
    finished = store.finish(principal, run.runId, 'completed', exact)
    assert.equal(finished.output, exact)
  } finally {
    store.close()
  }
  const reader = new SqliteRunStore(filename)
  try {
    assert.deepEqual(reader.get(principal, run.runId), finished)
    assert.deepEqual(reader.claim(principal, 'request', 'scope').run, finished)
    assert.equal(reader.events(principal, run.runId).at(-1).data.output, exact)
  } finally {
    reader.close()
  }
})

test('binds idempotency keys to principal and input and replays only the original result', t => {
  const filename = temporaryDatabase(t)
  const store = new SqliteRunStore(filename)
  const owner = 'alice'
  const claimed = store.claim(owner, 'req-1', 'scope-and-input')
  const { runId } = claimed.run
  try {
    assert.equal(claimed.fresh, true)
    assert.deepEqual(store.claim(owner, 'req-1', 'scope-and-input'), { fresh: false, run: claimed.run })
    assert.throws(() => store.claim(owner, 'req-1', 'changed'), /different request/)
    assert.notEqual(store.claim('bob', 'req-1', 'scope-and-input').run.runId, runId)
    store.append(owner, runId, receipt)
    store.finish(owner, runId, 'completed', 'reviewed')
    assert.throws(() => store.append(owner, runId, receipt), /not writable/)
    assert.throws(() => store.finish(owner, runId, 'failed', 'retry'), /not writable/)
  } finally {
    store.close()
  }
  const reopened = new SqliteRunStore(filename)
  try {
    const original = reopened.claim(owner, 'req-1', 'scope-and-input')
    assert.equal(original.fresh, false)
    assert.equal(original.run.status, 'completed')
    assert.equal(original.run.output, 'reviewed')
    assert.deepEqual(reopened.events(owner, runId, 1, 1), [{ sequence: 2, ...receipt }])
    assert.deepEqual(reopened.events(owner, runId).map(e => [e.sequence, e.type]), [
      [1, 'run.started'], [2, 'tool.completed'], [3, 'run.completed'],
    ])
    assert.equal(reopened.get('bob', runId), undefined)
    assert.deepEqual(reopened.events('bob', runId), [])
  } finally {
    reopened.close()
  }
})

test('concurrent handles cannot seize, mark failed, or replay a claimed run', t => {
  const filename = temporaryDatabase(t)
  const first = new SqliteRunStore(filename)
  const { run } = first.claim('alice', 'original', 'fingerprint')
  const second = new SqliteRunStore(filename)
  try {
    assert.deepEqual(second.claim('alice', 'original', 'fingerprint'), { fresh: false, run })
    assert.throws(() => second.append('alice', run.runId, receipt), /not writable/)
    assert.throws(() => second.finish('alice', run.runId, 'cancelled', ''), /not writable/)
    assert.throws(() => first.append('bob', run.runId, receipt), /not writable/)
    first.append('alice', run.runId, receipt)
    assert.equal(second.events('alice', run.runId).at(-1).data.operationId, 'change-1')
  } finally {
    first.close()
    second.close()
  }
  const reader = new SqliteRunStore(filename)
  try {
    assert.deepEqual(reader.claim('alice', 'original', 'fingerprint'), { fresh: false, run })
    assert.throws(() => reader.finish('alice', run.runId, 'completed', 'unverified'), /not writable/)
  } finally {
    reader.close()
  }
})

test('terminal results commit with their matching terminal event', t => {
  const filename = temporaryDatabase(t)
  const store = new SqliteRunStore(filename)
  const injection = new DatabaseSync(filename)
  try {
    const { run: { runId } } = store.claim('alice', 'fault', 'case-a')
    injection.exec(`CREATE TRIGGER fail_event BEFORE INSERT ON events WHEN NEW.type = 'run.completed'
      BEGIN SELECT RAISE(ABORT, 'event storage failed'); END`)
    assert.throws(() => store.finish('alice', runId, 'completed', 'result'), /event storage failed/)
    assert.equal(store.get('alice', runId).status, 'running')
    assert.equal(store.events('alice', runId).length, 1)
    injection.exec('DROP TRIGGER fail_event')
    store.finish('alice', runId, 'completed', 'result')
    assert.equal(store.events('alice', runId).at(-1).sequence, 2)
  } finally {
    injection.close()
    store.close()
  }
})

test('invalid cursors, malformed receipts and forged terminal events cannot change recorded history', () => {
  const store = new SqliteRunStore(':memory:')
  try {
    const { run: { runId } } = store.claim('alice', 'limits', 'f')
    assert.throws(() => store.events('alice', runId, -1), /after/)
    assert.throws(() => store.events('alice', runId, 0, 1001), /limit/)
    assert.throws(() => store.append('alice', runId, { ...receipt, data: { invalid: NaN } }), /JSON/)
    assert.throws(() => store.append('alice', runId, { ...receipt, type: 'run.completed' }), /lifecycle/)
    assert.equal(store.events('alice', runId).length, 1)
  } finally {
    store.close()
  }
})
