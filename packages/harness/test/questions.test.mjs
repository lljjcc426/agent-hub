import assert from 'node:assert/strict'
import test from 'node:test'
import {
  parseAskUser, questionGuidance, questionTools, runHarness, SqliteRunStore,
} from '../dist/index.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const call = (name, args = {}, id = name) => ({ text: '', calls: [{ id, name, arguments: JSON.stringify(args) }] })
const finish = { text: 'ok', calls: [] }
const options2 = [
  { id: 'a', label: 'A 方案', detail: '快' },
  { id: 'b', label: 'B 方案', detail: '稳' },
]

test('ask_user arguments are validated', () => {
  assert.deepEqual(parseAskUser({ question: '选哪个？', options: options2 }), {
    question: '选哪个？', options: options2, allowCustom: true,
  })
  assert.deepEqual(parseAskUser({ question: '说说原因' }), { question: '说说原因', options: [], allowCustom: true })
  for (const args of [
    {},
    { question: '   ' },
    { question: 'x', options: [] , allowCustom: false },
    { question: 'x', options: [{ id: 'a' }] },
    { question: 'x', options: Array.from({ length: 11 }, (_, i) => ({ id: String(i), label: 'L' + i })) },
    { question: 'x', extra: 1 },
  ]) assert.throws(() => parseAskUser(args))
  assert.equal(questionTools[0].name, 'ask_user')
})

function harness(t, step, extra = {}) {
  const store = new SqliteRunStore(':memory:')
  t.after(() => store.close())
  let runId
  const claim = store.claim.bind(store)
  store.claim = (...args) => {
    const result = claim(...args)
    runId = result.run.runId
    return result
  }
  const opts = {
    principal: 'me', requestId: 'turn', scopeKey: 'scope', prompt: 'main',
    questions: { timeoutMs: 5000 }, store,
    provider: { id: 'model', step }, ...extra,
  }
  return { store, opts, runId: () => runId }
}

async function waitQuestion(store, runId) {
  for (let i = 0; i < 100; i++) {
    const event = store.events('me', runId).find((e) => e.type === 'question.requested')
    if (event) return event.data.id
    await sleep(20)
  }
  throw new Error('question was not requested')
}

test('ask_user blocks for the user answer and returns the chosen option', async (t) => {
  const seen = []
  const { store, opts, runId: getRunId } = harness(t, async ({ messages, tools }) => {
    assert.ok(tools.some((tool) => tool.name === 'ask_user'))
    assert.equal(messages[0].content, questionGuidance())
    const last = messages.at(-1)
    if (last.role === 'user') return call('ask_user', { question: '选哪个？', options: options2, allowCustom: false })
    const result = JSON.parse(last.content)
    seen.push(result)
    assert.deepEqual(result, { answered: true, answer: 'B 方案', optionId: 'b' })
    return finish
  })
  const run = runHarness(opts)
  const id = await waitQuestion(store, getRunId())
  assert.match(id, /^[0-9a-f]{64}$/)
  store.decideQuestion('me', getRunId(), { id, answer: 'B 方案' })
  const record = await run
  assert.equal(record.status, 'completed')
  assert.equal(seen.length, 1)
})

test('ask_user returns unanswered after the deadline', async (t) => {
  const { opts } = harness(t, async ({ messages }) => {
    const last = messages.at(-1)
    if (last.role === 'user') return call('ask_user', { question: '选哪个？', options: options2 })
    assert.deepEqual(JSON.parse(last.content), {
      answered: false, error: 'No answer before the deadline. Continue without it or ask again later.',
    })
    return finish
  }, { questions: { timeoutMs: 200 } })
  const record = await runHarness(opts)
  assert.equal(record.status, 'completed')
})

test('decideQuestion rejects unknown, off-option, conflicting and expired answers', async (t) => {
  const { store, opts, runId: getRunId } = harness(t, async ({ messages }) => {
    const last = messages.at(-1)
    if (last.role === 'user') return call('ask_user', { question: '选哪个？', options: options2, allowCustom: false })
    return finish
  }, { questions: { timeoutMs: 400 } })
  const run = runHarness(opts)
  const id = await waitQuestion(store, getRunId())
  const runId = getRunId()
  assert.throws(() => store.decideQuestion('me', runId, { id: '0'.repeat(64), answer: 'A 方案' }), /No pending question/)
  assert.throws(() => store.decideQuestion('me', runId, { id, answer: '随便写' }), /not one of the offered options/)
  store.decideQuestion('me', runId, { id, answer: 'A 方案' })
  assert.throws(() => store.decideQuestion('me', runId, { id, answer: 'B 方案' }), /conflict/)
  store.decideQuestion('me', runId, { id, answer: 'A 方案' })
  const record = await run
  assert.equal(record.status, 'completed')
})

test('a generic form accepts only offered values and returns typed answers to the asking agent', async (t) => {
  const form = {
    fields: [
      {id:'format', label:'Files', type:'multi', options:options2},
      {id:'copies', label:'Copies', type:'number'},
      {id:'note', label:'Comment', type:'text', optional:true},
    ],
    details:{title:'Read brief',text:'Use published copy.'}, submitLabel:'Choose files',
  }
  for (const invalid of [
    {form,allowCustom:true}, {form,options:options2}, {form:{fields:[]}},
    {form:{fields:[form.fields[0],form.fields[0]]}},
    {form:{fields:[{id:'a',type:'single',label:'Empty'}]}},
    {form:{fields:[{id:'a',type:'text',label:'Text',options:options2}]}},
  ]) assert.throws(()=>parseAskUser({question:'Files?',...invalid}))

  const answers = []
  const {store,opts,runId} = harness(t, async ({messages})=>{
    const last = messages.at(-1)
    if (last.role === 'user') return call('ask_user',{question:'What should we deliver?',form})
    answers.push(JSON.parse(last.content))
    return finish
  })
  const run = runHarness(opts)
  const id = await waitQuestion(store,runId())
  const send = values=>store.decideQuestion('me',runId(),{id,answer:JSON.stringify({action:'submit',values})})
  for (const bad of [
    {format:['a']}, {format:['a','a'],copies:0}, {format:['unknown'],copies:1},
    {format:['b'],copies:'2'}, {format:['b'],copies:1,extra:true},
  ]) assert.throws(()=>send(bad))
  send({format:['a','b'],copies:0,note:'  hello  '})
  assert.equal((await run).status,'completed')
  assert.equal(answers.length,1)
  assert.deepEqual(JSON.parse(answers[0].answer),{format:['a','b'],copies:0,note:'hello'})
})
