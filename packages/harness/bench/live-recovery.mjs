// Fault injection occurs between a confirmed filesystem effect and the next real model request.
import { fork } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createModelProvider, createWorkspace, SqliteRunStore, runHarness } from '../dist/index.js'
import assert from 'node:assert/strict'
const [mode, directory] = process.argv.slice(2)
const baseUrl = process.env.HARNESS_BASE_URL ?? 'http://127.0.0.1:19272/v1'
if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseUrl).hostname))
  throw Error('Expected local endpoint')
const model = process.env.HARNESS_MODEL ?? 'qwen3-8b'
async function attempt(dir, first) {
  const ws = await createWorkspace(join(dir, 'workspace'), { writable: true })
  const store = new SqliteRunStore(join(dir, 'runs.sqlite'))
  const real = createModelProvider({ baseUrl, model, maxOutputTokens: 1024 })
  const provider = {
    id: real.id,
    async step(request) {
      const assistant = request.messages.findLast((x) => x.role === 'assistant')
      if (
        first &&
        assistant?.calls.some((c) => c.name === 'file_edit') &&
        request.messages.at(-1)?.role === 'tool'
      ) {
        process.send({ type: 'checkpoint' })
        return await new Promise(() => {
          setInterval(() => {}, 1000)
        })
      }
      return real.step(request)
    },
  }
  try {
    const opts = {
      ...ws,
      store,
      principal: 'test',
      provider,
      requestId: 'fork',
      scopeKey: ws.scopeKey,
      prompt:
        'Read note.txt then use file_edit to append exactly the suffix -OK to its current contents. Do not add a newline. Edit once. Then return DONE.',
      resume: !first,
    }
    const run = await runHarness(opts)
    return { run, events: store.events('test', run.runId, 0, 1000) }
  } finally {
    store.close()
  }
}
if (mode === 'worker') {
  await attempt(directory, true)
} else {
  const root = resolve(mode)
  await mkdir(root, { recursive: true })
  const dir = await mkdtemp(join(root, 'recovery-'))
  await mkdir(join(dir, 'workspace'))
  const file = join(dir, 'workspace/note.txt'),
    nonce = randomBytes(8).toString('hex')
  await writeFile(file, nonce)
  const start = performance.now()
  const child = fork(fileURLToPath(import.meta.url), ['worker', dir], {
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  const timer = setTimeout(() => child.kill('SIGKILL'), 90000)
  try {
    const exited = once(child, 'exit')
    await Promise.race([
      once(child, 'message'),
      exited.then(() => {
        throw Error('Writer ended before fault injection')
      }),
    ])
    child.kill('SIGKILL')
    assert.equal((await exited)[1], 'SIGKILL')
    const before = await readFile(file, 'utf8')
    assert.equal(before, nonce + '-OK')
    const { run, events } = await attempt(dir, false)
    assert.equal(run.status, 'completed', run.output)
    assert.equal(await readFile(file, 'utf8'), before)
    assert.equal(events.filter((e) => e.type === 'tool.completed' && e.data.name === 'file_edit').length, 1)
    assert.equal(events.filter((e) => e.type === 'run.resumed').length, 1)
    const receipt = {
      model,
      runId: run.runId,
      passed: true,
      wallMs: Math.round(performance.now() - start),
      modelCalls: events.filter((e) => e.type === 'model.completed').length,
      confirmedWrites: 1,
      signal: 'SIGKILL',
      unchangedAfterResume: true,
    }
    await writeFile(join(dir, 'metrics.json'), JSON.stringify(receipt, null, 2) + '\n')
    console.log(JSON.stringify(receipt))
  } finally {
    clearTimeout(timer)
    child.kill()
  }
}
