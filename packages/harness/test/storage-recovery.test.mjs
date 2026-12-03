import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { SqliteRunStore } from '../dist/index.js'

const moduleUrl = new URL('../dist/storage/sqlite.js', import.meta.url).href
function database(t) {
  const dir = mkdtempSync(join(tmpdir(), 'harness-store-recovery-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'ledger.sqlite')
}
function makeCommand(id, text) {
  return { id, taskId: 'child', action: 'message', text }
}

test('control text including NUL and lone surrogates survives replay, with duplicate IDs still checked', (t) => {
  const filename = database(t)
  const owner = new SqliteRunStore(filename)
  const {
    run: { runId },
  } = owner.claim('p', 'req', 'cfg')
  owner.append('p', runId, { taskId: 'child', type: 'task.started', data: {} })
  const exact = 'head\0body\ud800tail'
  owner.command('p', runId, makeCommand('a', exact))
  owner.close()
  const reader = new SqliteRunStore(filename)
  t.after(() => reader.close())
  assert.deepEqual(reader.journal('p', runId).commands(), [makeCommand('a', exact)])
  reader.command('p', runId, makeCommand('a', exact))
  assert.throws(() => reader.command('p', runId, makeCommand('a', 'head')), /conflict/)
})

for (const version of [1, 2, 3, 4, 5]) {
  test('upgrades v' + version + ' atomically, preserving original persisted receipts and controls', (t) => {
    const filename = database(t)
    const old = new SqliteRunStore(filename)
    const terminal = old.claim('p', 'complete', 'cfg').run.runId
    old.finish('p', terminal, 'completed', 'exact\0answer\ud800')
    const active = old.claim('p', 'open', 'cfg').run.runId
    old.append('p', active, { taskId: 'child', type: 'task.started', data: {} })
    old.close()
    const raw = new DatabaseSync(filename)
    raw.exec('DROP TABLE original_bodies')
    if (version < 5) raw.exec('DROP TABLE session_terms; DROP TABLE session_index')
    if (version < 3) raw.exec('DROP TABLE session_turns; DROP TABLE sessions')
    if (version < 2) raw.exec('DROP TABLE commands; DROP TABLE checkpoints')
    else {
      raw
        .prepare('INSERT INTO commands(run_id,id,task_id,action,body) VALUES(?,?,?,?,?)')
        .run(active, 'legacy', 'child', 'message', version >= 4 ? JSON.stringify('old\0text "quoted"') : 'old\0text "quoted"')
      raw
        .prepare("INSERT INTO checkpoints(run_id,key,value) VALUES(?,'custom',?)")
        .run(active, '{"kept":true}')
    }
    raw.exec('PRAGMA user_version=' + version)
    raw.close()
    const migrated = new SqliteRunStore(filename)
    t.after(() => migrated.close())
    assert.equal(migrated.get('p', terminal).output, 'exact\0answer\ud800')
    assert.equal(migrated.events('p', terminal).length, 2)
    if (version === 1) assert.throws(() => migrated.takeOver('p', 'open', 'cfg'), /no recoverable checkpoint/)
    else {
      assert.deepEqual(migrated.journal('p', active).read('custom'), { kept: true })
      assert.deepEqual(migrated.journal('p', active).commands(), [
        makeCommand('legacy', 'old\0text "quoted"'),
      ])
      migrated.command('p', active, makeCommand('legacy', 'old\0text "quoted"'))
    }
    migrated.command('p', active, makeCommand('new', 'new\0text'))
    assert.deepEqual(migrated.journal('p', active).commands().at(-1), makeCommand('new', 'new\0text'))
    const probe = new DatabaseSync(filename)
    assert.equal(probe.prepare('PRAGMA user_version').get().user_version, 6)
    probe.close()
  })
}

test('failed migration rolls back the version and all partially-created tables', (t) => {
  const filename = database(t)
  const first = new SqliteRunStore(filename)
  first.close()
  const fixture = new DatabaseSync(filename)
  fixture.exec('DROP TABLE session_turns; DROP TABLE sessions; DROP TABLE checkpoints; PRAGMA user_version=1')
  fixture.close()
  assert.throws(() => new SqliteRunStore(filename), /commands already exists/)
  const probe = new DatabaseSync(filename)
  t.after(() => probe.close())
  assert.equal(probe.prepare('PRAGMA user_version').get().user_version, 1)
  assert.equal(probe.prepare("SELECT 1 FROM sqlite_schema WHERE name='checkpoints'").get(), undefined)
})

test('four independent SQLite writers racing to adopt a dead writer admit exactly one resume', async (t) => {
  const filename = database(t)
  const init = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      'import {SqliteRunStore} from ' +
        JSON.stringify(moduleUrl) +
        '; const s=new SqliteRunStore(process.argv[1]); console.log(s.claim("p","one","cfg").run.runId);',
      filename,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(init.status, 0, init.stderr)
  const id = init.stdout.trim()
  const script = `const {workerData,parentPort}=require('node:worker_threads');
    (async()=>{ const {SqliteRunStore}=await import(workerData.url); const s=new SqliteRunStore(workerData.file);
      parentPort.postMessage('ready'); parentPort.once('message',()=>{
        try {parentPort.postMessage({fresh:s.takeOver('p','one','cfg').fresh})}
        catch(e){parentPort.postMessage({error:e.message})} finally{s.close()}
      });
    })()`
  const workers = Array.from(
    { length: 4 },
    () => new Worker(script, { eval: true, workerData: { url: moduleUrl, file: filename } }),
  )
  t.after(async () => Promise.all(workers.map((w) => w.terminate())))
  await Promise.all(workers.map((w) => once(w, 'message')))
  const done = workers.map((w) => once(w, 'message').then(([msg]) => msg))
  for (const worker of workers) worker.postMessage('go')
  const replies = await Promise.all(done)
  assert.equal(replies.filter((r) => r.fresh).length, 1)
  assert.equal(replies.filter((r) => r.error?.includes('Prior writer is live')).length, 3)
  const observer = new SqliteRunStore(filename)
  t.after(() => observer.close())
  assert.equal(observer.events('p', id).filter((e) => e.type === 'run.resumed').length, 1)
  assert.equal(observer.journal('p', id).read('attempt/' + id), undefined)
  assert.throws(() => observer.takeOver('p', 'one', 'wrong'), /different request/)
  assert.throws(() => observer.takeOver('p', 'typo', 'cfg'), /No prior run/)
  assert.equal(observer.claim('p', 'typo', 'cfg').fresh, true)
})
