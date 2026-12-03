import assert from 'node:assert/strict'
import test from 'node:test'
import { shareLocalSnapshots } from '../dist/environments/snapshot-capture.js'

const baseContext = {
  principal: 'user', runId: 'run', taskId: 'writer', grantDigest: 'grant', operationId: 'delegate',
  signal: new AbortController().signal,
}

function controlledCapture() {
  const calls = []
  const capture = shareLocalSnapshots((paths, signal) => {
    const { promise, resolve, reject } = Promise.withResolvers()
    calls.push({ paths, signal, resolve, reject })
    return promise
  })
  return { calls, capture }
}

test('siblings share in-flight content, retain private records and order, and later reread the filesystem', async () => {
  const { calls, capture } = controlledCapture()
  const writer = capture(['a', '__proto__'], baseContext)
  const reviewer = capture(['__proto__', 'a'], { ...baseContext, taskId: 'reviewer' })
  const separate = capture(['a'], { ...baseContext, taskId: 'narrow' })
  assert.deepEqual(calls.map(call => call.paths), [['a', '__proto__'], ['a']])
  const data = JSON.parse('{"a":{"text":"base","revision":"rev"},"__proto__":null}')
  calls[0].resolve(data)
  calls[1].resolve({ a: data.a })
  const [left, right, narrow] = await Promise.all([writer, reviewer, separate])
  assert.deepEqual(Object.keys(right), ['__proto__', 'a'])
  assert.equal(Object.getPrototypeOf(right), null)
  assert.equal(right.__proto__, null)
  assert.deepEqual(Object.keys(narrow), ['a'])
  left.a.text = 'private change'
  assert.equal(right.a.text, 'base')
  assert.equal(data.a.text, 'base')
  const next = capture(['a', '__proto__'], baseContext)
  assert.equal(calls.length, 3)
  calls[2].resolve({ ...data, a: { text: 'updated', revision: 'later' } })
  assert.equal((await next).a.text, 'updated')
})

test('the last cancelled child releases the capture, and a remaining child can finish alone', async () => {
  const { calls, capture } = controlledCapture()
  const stopA = new AbortController(), stopB = new AbortController()
  const a = capture(['a'], { ...baseContext, signal: stopA.signal })
  const b = capture(['a'], { ...baseContext, taskId: 'second', signal: stopB.signal })
  stopA.abort(new Error('stopped A'))
  await assert.rejects(a, /stopped A/)
  assert.equal(calls[0].signal.aborted, false)
  calls[0].resolve({ a: { text: 'read', revision: 'v' } })
  assert.equal((await b).a.text, 'read')

  const abandoned = capture(['a'], { ...baseContext, signal: stopB.signal })
  stopB.abort(new Error('stopped B'))
  await assert.rejects(abandoned, /stopped B/)
  assert.equal(calls[1].signal.aborted, true)
  const retry = capture(['a'], baseContext)
  calls[1].reject(new Error('late failure of old I/O'))
  const also = capture(['a'], { ...baseContext, taskId: 'another' })
  assert.equal(calls.length, 3)
  calls[2].resolve({ a: null })
  assert.equal((await retry).a, null)
  assert.equal((await also).a, null)
})

test('capture partitions by principal, run, grant revision and operation, with independent root reads', async () => {
  const { capture, calls } = controlledCapture()
  const contexts = [{}, { principal: 'other' }, { runId: 'other' }, { grantDigest: 'new-grant' },
    { operationId: 'later-delegation' }, { taskId: 'run' }, { taskId: 'run' }]
  const pending = contexts.map(change => capture(['a'], { ...baseContext, ...change }))
  assert.equal(calls.length, contexts.length)
  await assert.rejects(capture(Array(25).fill('a'), baseContext), /Too many files/)
  await assert.rejects(capture(['../a'], baseContext), /visible relative/)
  await assert.rejects(capture(['a'], { ...baseContext, signal: AbortSignal.abort() }))
  calls.forEach((io, i) => io.resolve({ a: { text: String(i), revision: 'v' } }))
  assert.deepEqual((await Promise.all(pending)).map(data => data.a.text), contexts.map((_, i) => String(i)))
})
