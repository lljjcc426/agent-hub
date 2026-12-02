// Continue from one deliberately damaged ID using two proposals published by real baseline assistants.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { AssistantPatches, directArtifactReader, reviewDirectProposal } from '../../../../src/direct-proposals.ts'
import { fileDigest } from '../../../../src/direct-files.ts'
import { recoveryScore } from './score.mjs'

const [endpoint, prior, output] = process.argv.slice(2)
const replay = endpoint === '--replay'
if (!prior || (!replay && !output))
  throw Error('Usage: recovery.mjs QWEN_ROOT_URL PAIRED_RUN_JSON NEW_OUTPUT_JSON | --replay PAIRED_RUN_JSON')
const run = JSON.parse(await readFile(prior, 'utf8'))
assert.ok(run.grade.passed)
const versions = new Map()
for (const helper of run.assistants) {
  const fixture = run.fixtures.find(f => f.path === helper.files[0])
  const source = { path: fixture.path, text: fixture.before, revision: fileDigest(fixture.before) }
  const patches = new AssistantPatches(() => source)
  const staged = helper.steps.flatMap(step => step.calls).filter(call => call.name === 'file_patch' && call.success)
  for (const call of staged) assert.deepEqual(patches.patch(call.args), call.receipt)
  const { artifacts, proposals } = patches.finish(helper.id)
  assert.deepEqual(artifacts, helper.published.artifacts)
  versions.set(artifacts[0].id, { source, proposal: proposals[0] })
}
const published = [...versions].map(([id, { source }]) => ({ id, path: source.path }))
  .sort((a, b) => a.path.localeCompare(b.path))
assert.equal(published.length, 2)

function read(args) {
  return directArtifactReader.read(directArtifactReader.parse(args), (id, page) => {
    const file = versions.get(id)
    return file && reviewDirectProposal(id, file.source, file.proposal, page)
  })
}
if (replay) {
  const reviews = run.coordinator.flatMap(step => step.calls).filter(call => call.name === 'read_artifact' && call.success)
  assert.ok(reviews.length)
  for (const call of reviews) assert.deepEqual(read(call.args), call.receipt)
  console.log('Verified proposals and original review receipts:', published.length, reviews.length)
  process.exit(0)
}
const firstArgs = { ids: [published[0].id, 'mistyped'] }
const initial = read(firstArgs)
assert.equal(initial.items[1].error, 'invalid_id')
const question = 'Finish reviewing both published proposals. Read any missing change using its published ID. Avoid reading a change twice. Report the two resulting configuration assignments.'
const system = 'You review file proposals using the supplied tool.'
const messages = [
  { role: 'system', content: system },
  { role: 'user', content: question + '\n' + JSON.stringify(published) },
  { role: 'assistant', content: null, tool_calls: [
    { id: 'initial', type: 'function', function: { name: 'read_artifact', arguments: JSON.stringify(firstArgs) } },
  ] },
  { role: 'tool', tool_call_id: 'initial', content: JSON.stringify(initial) },
]
const { name, description, inputSchema } = directArtifactReader.definition
const tools = [{ type: 'function', function: { name, description, parameters: inputSchema } }]
const settings = { temperature: 0, seed: 42, max_tokens: 256 }
const samples = [], calls = []
let answer, error
try {
  for (let step = 1; step <= 3; step++) {
    const sample = { step, usage: null }
    samples.push(sample)
    const reply = await fetch(new URL('/v1/chat/completions', endpoint), {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(420000),
      body: JSON.stringify({ model: run.model, messages, tools, ...settings }),
    })
    if (!reply.ok) throw Error('HTTP ' + reply.status)
    const data = await reply.json()
    const message = data.choices[0].message
    sample.usage = data.usage ?? null
    sample.message = message
    if (!message.tool_calls?.length) {
      answer = message.content ?? ''
      break
    }
    messages.push({ role: 'assistant', content: message.content ?? null, tool_calls: message.tool_calls })
    for (const call of message.tool_calls) {
      const item = { step, name: call.function.name, arguments: call.function.arguments }
      calls.push(item)
      try {
        if (item.name !== name) throw Error('Tool unavailable')
        item.args = JSON.parse(item.arguments)
        item.receipt = read(item.args)
      } catch (cause) {
        item.receipt = { error: String(cause.message ?? cause) }
      }
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(item.receipt) })
    }
  }
} catch (cause) {
  error = String(cause.message ?? cause)
}
const { observed, passed, totals } = recoveryScore({ samples, published, initial, calls, answer, error })
const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
  cwd: new URL('../../../../', import.meta.url), encoding: 'utf8',
}).trim()
const report = {
  revision, sourceRunRevision: run.revision, model: run.model, settings, system, question,
  published, firstArgs, initial, samples, calls, answer, error, totals, observed, passed,
}
await writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
console.log(JSON.stringify({ passed, answer, observed, totals, error }))
if (!passed) process.exitCode = 1
