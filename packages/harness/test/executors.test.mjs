import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { createExternalExecutorTool, createNativeExecutor, ToolNotExecutedError } from '../dist/index.js'

const fixtureProgram = String.raw`
const { appendFileSync } = require('node:fs')
const args = process.argv.slice(2)
let data = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => { data += chunk })
process.stdin.on('end', () => {
  appendFileSync(process.env.HARNESS_NATIVE_TEST_RECEIPTS, JSON.stringify({ args, prompt:data, cwd:process.cwd(),
    nativeState: process.env.CODEX_HOME || process.env.CLAUDE_CONFIG_DIR, ambientKey:!!process.env.HARNESS_NATIVE_TEST_SECRET })+'\n')
  if (data === 'hang') { setInterval(() => {}, 15000); return }
  if (data === 'broken') { process.stdout.write('{"type":"error"}\n'); return }
  const id = 'd70f2292-793b-4619-9be2-8408e9302a79'
  if (args[0] === 'exec') {
    for (const event of [
      { type:'thread.started',thread_id:id }, { type:'turn.started' },
      { type:'item.completed',item:{type:'agent_message',text:data} },
      { type:'turn.completed',usage:{input_tokens:12,output_tokens:4,cached_input_tokens:2} }
    ]) console.log(JSON.stringify(event))
  } else {
    console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,result:data,session_id:id,
      usage:{input_tokens:9,cache_creation_input_tokens:1,cache_read_input_tokens:2,output_tokens:4}}))
  }
})
`

async function fixture(t, kind) {
  const dir = await mkdtemp(join(tmpdir(), 'external-cli-fixture-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const stateDir = join(dir, 'state')
  const executable = join(dir, 'cli.cjs')
  await mkdir(stateDir)
  await writeFile(executable, '#!' + process.execPath + '\n' + fixtureProgram, { mode: 0o700 })
  const log = join(dir, 'receipts')
  await writeFile(log, '')
  const executor = createNativeExecutor({
    kind,
    model: 'fixture',
    stateDir,
    executable,
    env: { HARNESS_NATIVE_TEST_RECEIPTS: log },
  })
  const ctx = {
    principal: 'u',
    taskId: 't',
    runId: 't',
    operationId: 'op1',
    signal: new AbortController().signal,
  }
  const request = (prompt, operationId, extra) => ({
    grant: executor.capabilities.grant,
    scopeKey: 'scope',
    prompt,
    context: { ...ctx, operationId },
    ...extra,
  })
  const receipts = async () =>
    (await readFile(log, 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((row) => JSON.parse(row))
  return { executor, request, receipts, ctx }
}

for (const kind of ['codex', 'claude']) {
  test(kind + ' CLI argv, prompt transfer, session ownership and operation replay', async (t) => {
    const { executor, request, receipts, ctx } = await fixture(t, kind)
    const prompt = 'literal ; $PWD\nand --flag'
    const previous = process.env.HARNESS_NATIVE_TEST_SECRET
    process.env.HARNESS_NATIVE_TEST_SECRET = 'fixture-ambient'
    t.after(() => {
      if (previous === undefined) delete process.env.HARNESS_NATIVE_TEST_SECRET
      else process.env.HARNESS_NATIVE_TEST_SECRET = previous
    })
    const result = await executor.run(request(prompt, 'one'))
    assert.deepEqual(result.nativeUsage, { inputTokens: 12, outputTokens: 4, cachedInputTokens: 2 })
    assert.equal(result.output, prompt)
    assert.deepEqual(await executor.run(request(prompt, 'one')), result)
    const next = await executor.run(request('next', 'two', { session: result.session }))
    assert.equal(next.session, result.session)
    assert.equal(next.output, 'next')
    await assert.rejects(executor.run(request('changed', 'one')), ToolNotExecutedError)
    await assert.rejects(
      executor.run(request('try', 'three', { scopeKey: 'other', session: result.session })),
      ToolNotExecutedError,
    )
    await assert.rejects(
      executor.run(
        request('try', 'three', { context: { ...ctx, principal: 'other' }, session: result.session }),
      ),
      ToolNotExecutedError,
    )
    await assert.rejects(
      executor.run(request('try', 'three', { grant: 'file-allowlist' })),
      ToolNotExecutedError,
    )
    const [first, second, ...duplicates] = await receipts()
    assert.deepEqual(duplicates, [])
    assert.equal(first.prompt, prompt)
    assert.equal(first.ambientKey, false)
    assert.equal(first.args.includes(prompt), false)
    assert.equal(first.nativeState, second.nativeState)
    assert.ok(first.cwd.endsWith('/cwd'))
    const resumeFlag = kind === 'codex' ? 'resume' : '--resume'
    assert.equal(second.args[second.args.indexOf(resumeFlag) + 1], 'd70f2292-793b-4619-9be2-8408e9302a79')
    if (kind === 'codex') {
      assert.deepEqual(first.args.slice(first.args.indexOf('-s'), first.args.indexOf('-s') + 2), [
        '-s',
        'read-only',
      ])
      assert.ok(first.args.includes('--ignore-user-config'))
      assert.ok(first.args.includes('mcp_servers={}'))
    } else {
      assert.equal(first.args[first.args.indexOf('--tools') + 1], '')
      assert.ok(first.args.includes('--strict-mcp-config'))
      assert.ok(first.args.includes('--bare'))
    }
    const tool = createExternalExecutorTool(executor, {
      principal: ctx.principal,
      scopeKey: 'scope',
      grant: executor.capabilities.grant,
    })
    assert.equal(tool.unmeteredInference, true)
    assert.throws(() =>
      createExternalExecutorTool(executor, { principal: 'u', scopeKey: 'scope', grant: 'invalid' }),
    )
    await assert.rejects(tool.execute({ prompt: 'try' }, { ...ctx, taskId: 'child' }), ToolNotExecutedError)
  })
}

test('unconfirmed native result holds both operation and saved session across new operation IDs', async (t) => {
  const { executor, request, receipts } = await fixture(t, 'codex')
  const { session } = await executor.run(request('start', 'one'))
  await assert.rejects(executor.run(request('broken', 'two', { session })), /failed/)
  await assert.rejects(executor.run(request('broken', 'two', { session })), /no confirmed result/)
  await assert.rejects(executor.run(request('third', 'three', { session })), /reconciliation/)
  assert.equal((await receipts()).length, 2)
})

test('native cancellation kills the process and concurrent resumes cannot race', async (t) => {
  const { executor, request, receipts, ctx } = await fixture(t, 'claude')
  const { session } = await executor.run(request('start', 'one'))
  const stop = new AbortController()
  const hanging = executor.run(
    request('hang', 'two', { session, context: { ...ctx, operationId: 'two', signal: stop.signal } }),
  )
  const aborted = assert.rejects(hanging, /interrupted/)
  try {
    for (let retry = 0; (await receipts()).length < 2 && retry < 200; retry++) await delay(10)
    assert.equal((await receipts()).length, 2)
    await assert.rejects(executor.run(request('overlap', 'three', { session })), /already active/)
  } finally {
    stop.abort()
  }
  await aborted
  await assert.rejects(executor.run(request('resume', 'four', { session })), /reconciliation/)
})
