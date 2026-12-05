import assert from 'node:assert/strict'
import test from 'node:test'
import { PeerInbox, PeerTeam } from '../dist/index.js'

function team() {
  let stored
  const room = new PeerTeam({read: () => structuredClone(stored), write: value => {stored = value}, atomic: fn => fn()})
  for (const [id, parent] of [['a', 'lead'], ['b', 'lead'], ['c', 'other']]) {
    room.record({id, parent, activation: id + '0', state: 'running'})
  }
  return room
}

test('retains one open question, accepts a causal reply during recovery, and fences stopped participants', () => {
  const room = team()
  const q = {id: 'question', from: 'a', to: 'b', text: 'What changed?', question: true}
  assert.throws(() => room.send({...q, to: 'c'}))
  assert.throws(() => room.send({...q, to: '__proto__'}))
  assert.throws(() => room.send({...q, replyTo: 'x'}))
  const first = room.send(q)
  assert.equal(room.send({...q, id: 'again'}).id, first.id)
  assert.equal(room.pending('b')[0].sourceActivation, 'a0')
  room.transition([q.id], 'queued', 'entered')
  room.record({id: 'a', parent: 'lead', activation: 'a0', state: 'interrupted'})
  assert.throws(() => room.send({id:'unsolicited', from:'b', to:'a', text:'wake up'}))
  room.send({id:'answer', from:'b', to:'a', text:'version 2', replyTo:q.id})
  assert.deepEqual(room.waiting('a'), [])
  assert.equal(room.pending('a').length, 1)
  room.record({id:'a', parent:'lead', activation:'a0', state:'stopped'})
  room.cancel('a')
  assert.deepEqual(room.pending('a'), [])
  assert.throws(() => room.send({...q, id:'after-stop'}))
})

test('uncertain native admission stays held; an explicit closed turn falls back to next input', async () => {
  const room = team()
  const inbox = new PeerInbox(room, 'b', async () => {})
  room.send({id:'held', from:'a', to:'b', text:'not for the board', question:true})
  const attempt = Promise.withResolvers()
  inbox.live({async steer(){attempt.resolve(); throw Error('lost acknowledgement')}})
  await attempt.promise
  await inbox.finish()
  assert.equal(room.needsAttention('a'), true)
  assert.equal(room.pending('b').length, 0)
  assert.equal(room.board().members.find(m=>m.id==='a').blocked, true)
  assert.ok(!JSON.stringify(room.board()).includes('not for the board'))
  const previous = room.revision
  room.send({id:'fallback', from:'a', to:'b', text:'next step'})
  const closed = Promise.withResolvers()
  inbox.live({async steer(){closed.resolve();throw Error('This API turn no longer accepts input')}})
  await closed.promise
  await inbox.finish()
  assert.deepEqual((await inbox.prepare()).map(l=>l.id), ['fallback'])
  assert.deepEqual(room.board(previous).members.map(m=>m.id).sort(), ['a','b'])
})

test('pins a queued letter to the activation that actually admits it, including after a wake', () => {
  const room = team()
  room.send({id:'q',from:'a',to:'b',text:'question',question:true})
  const queued = room.pending('b')[0]
  assert.equal(queued.targetActivation,'b0')
  assert.equal(typeof queued.sentAt,'number')
  room.record({id:'b',parent:'lead',activation:'b1',state:'running'})
  room.transition(['q'],'queued','entering')
  room.transition(['q'],'entering','entered')
  const admitted = room.due('b')[0]
  assert.equal(admitted.targetActivation,'b1')
  assert.equal(admitted.sourceActivation,'a0')
  assert.equal(admitted.sentAt,queued.sentAt)
  assert.equal(typeof admitted.deliveredAt,'number')
})

test('rechecks permission at consumption and refuses a saturated mailbox', async () => {
  const room = team()
  for(let i=0;i<8;i++)room.send({id:String(i),from:'a',to:'b',text:'restricted'})
  assert.throws(()=>room.send({id:'extra',from:'a',to:'b',text:'ninth'}), /budget/)
  const inbox = new PeerInbox(room,'b',async()=>{throw Error('connector revoked')})
  assert.deepEqual(await inbox.prepare(),[])
  assert.equal(room.pending('b').length,0)
  assert.equal(room.needsAttention('b'),true)
})
