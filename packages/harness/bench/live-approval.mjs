import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  createModelProvider,
  createWorkspace,
  runHarness,
  SqliteRunStore,
  subscribeRun,
} from '../dist/index.js'
const out = resolve(process.argv[2] ?? 'validation/approval')
await mkdir(out, { recursive: true })
const work = await mkdtemp(join(tmpdir(), 'qwen-approval-'))
const directory = join(work, 'work')
await mkdir(directory)
const path = join(directory, 'note.txt')
await writeFile(path, 'state=pending\n')
const writer = new SqliteRunStore(join(work, 'run.sqlite'))
const operator = new SqliteRunStore(join(work, 'run.sqlite'))
const baseUrl = process.env.HARNESS_BASE_URL ?? 'http://127.0.0.1:19272/v1',
  model = process.env.HARNESS_MODEL ?? 'qwen3-8b'
if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(baseUrl).hostname))
  throw Error('Use a loopback model')
const nonce = 'K' + randomUUID().replaceAll('-', '').slice(0, 10)
try {
  const ws = await createWorkspace(directory, { writable: true })
  const provider = createModelProvider({
    protocol: 'chat-completions',
    model,
    baseUrl,
    stream: true,
    maxOutputTokens: 512,
  })
  const claimed = Promise.withResolvers()
  const running = runHarness({
    ...ws,
    provider,
    principal: 'test',
    store: writer,
    requestId: 'approval',
    onClaimed: ({ runId }) => claimed.resolve(runId),
    approvals: { tools: ['file_edit'], timeoutMs: 10000 },
    prompt:
      'Read note.txt using file_read. Then use file_edit with the exact revision returned, replacing the entire contents with this exact single line (no newline): ' +
      nonce +
      '. After the edit, return only that code.',
    limits: { maxSteps: 6, maxToolCalls: 4, maxWallMs: 45000 },
  })
  const runId = await claimed.promise
  let cursor = 0,
    approved = false,
    beforeText,
    reviewedEdit
  for await (const event of subscribeRun(operator, 'test', runId, { pollMs: 10 })) {
    if (event.type !== 'approval.requested') continue
    cursor = event.sequence
    beforeText = await readFile(path, 'utf8')
    const approval = operator.journal('test', runId).read('approval/' + event.data.challenge)
    reviewedEdit = approval.args
    approved =
      beforeText === 'state=pending\n' &&
      reviewedEdit.path === 'note.txt' &&
      reviewedEdit.text === nonce &&
      typeof reviewedEdit.revision === 'string'
    operator.decideApproval('test', runId, {
      challenge: event.data.challenge,
      decision: approved ? 'allow' : 'deny',
    })
    break
  }
  const tail = []
  for await (const e of subscribeRun(operator, 'test', runId, { after: cursor, pollMs: 10 }))
    tail.push({ seq: e.sequence, type: e.type })
  const result = await running,
    afterText = await readFile(path, 'utf8')
  const passed =
    approved &&
    afterText === nonce &&
    result.status === 'completed' &&
    tail[0]?.seq === cursor + 1 &&
    tail.at(-1)?.type === 'run.completed' &&
    tail.filter((e) => e.type === 'tool.completed').length === 1
  const receipt = {
    at: new Date().toISOString(),
    runId,
    baseUrl,
    model,
    nonce,
    approved,
    beforeText,
    reviewedEdit,
    afterText,
    finalOutput: result.output,
    cursor,
    tail,
    passed,
  }
  await writeFile(join(out, 'live-approval-' + Date.now() + '.json'), JSON.stringify(receipt, null, 2) + '\n')
  console.log(JSON.stringify(receipt))
  if (!passed) process.exitCode = 1
} finally {
  operator.close()
  writer.close()
  await rm(work, { recursive: true, force: true })
}
