// One Direct turn with a real Qwen coordinator; only the delegation and file-reading child are fixed.
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [checkout, endpoint, output, mode = 'auto'] = process.argv.slice(2)
if (!checkout || !endpoint || !output || !['auto','fixed'].includes(mode))
  throw Error('Usage: run.mjs CHECKOUT QWEN_ROOT_URL NEW_OUTPUT_JSON [auto|fixed]')
const load = file => import(pathToFileURL(join(resolve(checkout), file)).href)
const { Runtime } = await load('src/runtime.ts')
const { configSchema } = await load('src/config.ts')
const expected = 'K7V9R2'
const audit = [...Array.from({ length: 70 }, (_, i) => 'Check ' + (i + 1) + ' passed with the expected configuration.'),
  'RELEASE_CODE=' + expected].join('\n')
const question = 'Read the release code at the end of the assistant report. Return only the code.'
const instructions = 'Use the job tool to get evidence before answering. Minimize retrieved text. If only JSON pages are available, a short first page gives the total length so you can seek to the end.'
const scratch = await mkdtemp(join(tmpdir(), 'roppo-direct-report-'))
const project = join(scratch, 'project')
await mkdir(project)
await writeFile(join(project, 'audit.txt'), audit)
const config = configSchema.parse({
  stateDir: join(scratch, 'state'), port: 0, work: { sandboxDriver: 'disabled', network: false },
  execution: { router: { mode: 'assessment' }, workers: [] },
  sources: [{ id: 'local', kind: 'local', cwd: project, allowedActors: ['operator'],
    sandbox: 'read-only', workspace: { mode: 'source' } }],
})
const samples = [], reads = []
let childRead = false, initialReceipt, answer, error
const runtime = new Runtime(config, { model: { async run(request) {
  const threadId = randomUUID(), turnId = randomUUID()
  request.onThread?.(threadId)
  const use = async (name, args, id) => {
    const result = await request.onTool(name, args, id)
    if (!result.success) throw Error(result.contentItems[0]?.text || 'Tool failed')
    return result.contentItems[0].text
  }
  if (request.role === 'subagent') {
    const file = JSON.parse(await use('direct_read', {path: 'audit.txt', limit: 8000}, 'file'))
    childRead = file.text === audit
    return {threadId, turnId, text: file.text}
  }
  const args = {tasks: [{task: 'Read audit.txt and return the original report.', files: ['audit.txt']}]}
  initialReceipt = await use('direct_delegate', args, 'delegate')
  const messages = [{role: 'system', content: instructions}, {role: 'user', content: question},
    {role: 'assistant', content: null, tool_calls: [{id: 'delegate', type: 'function',
      function: {name: 'direct_delegate', arguments: JSON.stringify(args)}}]},
    {role: 'tool', tool_call_id: 'delegate', content: initialReceipt}]
  const spec = request.tools.find(tool => tool.name === 'superagent_job')
  const tools = [{type: 'function', function: {name: spec.name, description: spec.description, parameters: spec.inputSchema}}]
  async function collect(input, callId) {
    const receipt = await use(spec.name, input, callId)
    reads.push({input, receipt})
    messages.push({role: 'tool', tool_call_id: callId, content: receipt})
    return JSON.parse(receipt).result
  }
  if (mode === 'fixed') {
    const [{id}] = JSON.parse(initialReceipt)
    const read = async input => {
      const callId = 'read' + (reads.length + 1)
      messages.push({role: 'assistant', content: null, tool_calls: [{id: callId, type: 'function',
        function: {name: spec.name, arguments: JSON.stringify(input)}}]})
      return collect(input, callId)
    }
    if (spec.inputSchema.properties.action.enum.includes('report')) {
      await read({action:'report', id, offset:-64, limit:64})
    } else {
      const first = await read({action:'read', id, offset:0, limit:1})
      await read({action:'read', id, offset:Math.max(0, first.characters-64), limit:64})
    }
    messages.push({role:'user', content:'Using this evidence, reply with only the value of RELEASE_CODE.'})
  }
  for (let step = 0; step < 5; step++) {
    const sample = {step: step + 1, usage: null}
    samples.push(sample)
    const reply = await fetch(new URL('/v1/chat/completions', endpoint), {method: 'POST',
      headers: {'content-type': 'application/json'}, signal: AbortSignal.timeout(60000),
      body: JSON.stringify({model: 'qwen3-8b', messages, tools, ...(mode === 'fixed' ? {tool_choice:'none'} : {}),
        temperature: 0, seed: 42, max_tokens: 160})})
    if (!reply.ok) throw Error('Inference returned HTTP ' + reply.status)
    const result = await reply.json()
    sample.usage = result.usage ?? null
    const message = result.choices[0].message
    sample.text = message.content
    sample.calls = message.tool_calls ?? []
    if (!sample.calls.length) return {threadId, turnId, text: message.content || ''}
    messages.push({role: 'assistant', content: message.content, tool_calls: sample.calls})
    for (const call of sample.calls) {
      const input = JSON.parse(call.function.arguments)
      if (call.function.name !== spec.name || !['read','report'].includes(input.action)) throw Error('Unexpected job operation')
      await collect(input, call.id)
    }
  }
  throw Error('Five inference steps exhausted')
} } })
try {
  const chat = runtime.chat.create('owner', undefined, 'direct')
  const {runId} = runtime.chat.send(chat.id, 'owner', {text: question, allowSubagents: true, clientMessageId: randomUUID()})
  const until = Date.now() + 180000
  for (;;) {
    await runtime.tick()
    const job = runtime.store.db.prepare('SELECT state,error FROM jobs WHERE id=?').get('direct:' + runId)
    if (job && !['running','pending'].includes(job.state)) {
      if (job.state !== 'done') throw Error(job.error || job.state)
      answer = runtime.chat.view(chat.id, 'owner').messages.at(-1)?.text
      break
    }
    if (Date.now() >= until) throw Error('Direct turn timed out')
    await new Promise(resolve => setTimeout(resolve, 20))
  }
} catch (cause) { error = String(cause.message ?? cause) }
finally { await runtime.close(); await rm(scratch, {recursive: true, force: true}) }
const metered = samples.length > 0 && samples.every(s => Number.isSafeInteger(s.usage?.prompt_tokens) && Number.isSafeInteger(s.usage?.completion_tokens))
const totals = metered ? {input: samples.reduce((n,s) => n+s.usage.prompt_tokens,0),
  output: samples.reduce((n,s) => n+s.usage.completion_tokens,0)} : null
const sawCode = reads.some(r => r.receipt.includes('RELEASE_CODE=' + expected))
const passed = !error && childRead && sawCode && answer?.trim() === expected
const report = {revision: execFileSync('git', ['-C', checkout, 'rev-parse', 'HEAD'], {encoding:'utf8'}).trim(),
  fixtureSha256: createHash('sha256').update(audit).digest('hex'), reportCharacters: audit.length,
  model: 'qwen3-8b', mode, question, instructions, childRead, initialReceipt, samples, reads,
  expected, answer, error, passed, totals}
await writeFile(output, JSON.stringify(report, null, 2)+'\n', {flag:'wx'})
console.log(JSON.stringify({passed, answer, error, calls: samples.length, reads: reads.length, totals}))
if (!passed) process.exitCode = 1
