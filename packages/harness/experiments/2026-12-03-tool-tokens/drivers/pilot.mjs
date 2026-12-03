// Run one arm at a time against the experiment's dedicated local inference service.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const [arm, ...cases] = process.argv.slice(2)
assert.ok(['baseline','candidate','inline'].includes(arm))
const out = new URL('./', import.meta.url)
const buildArm = arm === 'inline' ? 'candidate' : arm
const build = JSON.parse(await readFile(new URL('build-' + buildArm + '.json', out)))
const { runHarness, createWorkspace, SqliteRunStore, createModelProvider } = await import(pathToFileURL(join(build.frozen, 'dist/index.js')))
const base = process.env.ROPPO_TOKEN_URL || 'http://127.0.0.1:19391'
const root = await mkdtemp(join(tmpdir(), 'roppo-tool-handoff-case-'))
const provider = createModelProvider({protocol:'chat-completions', model:'qwen3-8b', baseUrl:base + '/v1', maxOutputTokens:950, timeoutMs:240000})
const tag = ['KOZA48','VENA73','MAGI29']
const hash = value => createHash('sha256').update(value).digest('hex')
try {
  for (const key of cases) {
    const match = /^(direct|short|head|tail)-(\d+)$/.exec(key)
    assert.ok(match, 'Unknown case: ' + key)
    const mode = match[1], round = Number(match[2])
    const expected = mode === 'tail' ? tag[(round + 1) % tag.length] : tag[round % tag.length]
    const head = 'RELEASE_CODE ' + tag[round % tag.length]
    const tail = 'INTEGRITY_CODE ' + tag[(round + 1) % tag.length]
    const records = Array.from({length: 17}, (_, i) => 'Component ' + String.fromCharCode(65 + i) + ' passed validation on both platforms without retries.')
    const evidence = [head, ...(mode === 'short' || mode === 'direct' ? [] : records), tail].join('\n')
    await writeFile(join(root, 'receipt.txt'), evidence, 'utf8')
    const workspace = await createWorkspace(root)
    const store = new SqliteRunStore(':memory:')
    const target = mode === 'tail' ? 'INTEGRITY_CODE' : 'RELEASE_CODE'
    const prompt = mode === 'direct'
      ? 'Read receipt.txt yourself. Output only the value after the label ' + target + '.'
      : 'First use delegate to ask exactly one auditor with read access to receipt.txt to call file_read and then return the complete audit receipt verbatim, including every record line and both codes, for the audit record. You are the coordinator. After the audit, return only the single value after the label ' + target + '. Use the available child-report retrieval tool if the requested line is not in the delivered excerpt. The coordinator may not read receipt.txt itself.'
    const file = new URL(arm + '-' + key + '.json', out)
    const samples = []
    const timed = {id:provider.id, async step(request) {
      const begin = performance.now()
      const result = await provider.step(request)
      samples.push({
        role: request.messages[0]?.role === 'system' && request.messages[0].content.includes('assigned task') ? 'child' : 'parent',
        tools: request.tools.map(t => t.name), messages: request.messages, reply: {text:result.text,calls:result.calls},
        usage: result.usage, ms: Math.round(performance.now() - begin)
      })
      return result
    }}
    try {
      const start = performance.now()
      const run = await runHarness({
        ...workspace, store, provider:timed, principal:'token-eval', requestId:key,
        allowDelegation:mode !== 'direct', ...(arm === 'baseline' ? {} : {reportDelivery:arm === 'inline' ? 'inline' : 'compact'}),
        limits:{maxSteps:10, maxChildren:1, maxDepth:1, maxToolCalls:8, maxWallMs:360000}, prompt
      })
      const events = store.events('token-eval', run.runId, 0, 1000)
      const real = events.filter(e => e.type === 'model.completed')
      const calls = events.filter(e => e.type === 'tool.completed')
      const childFinal = events.filter(e => e.type === 'task.completed' && e.taskId !== run.runId)
      const readAt = calls.filter(e => e.data.name === 'file_read').map(e => e.taskId === run.runId ? 'parent' : 'child')
      const passed = run.status === 'completed' && run.output?.trim() === expected &&
        (mode === 'direct' ? childFinal.length === 0 && readAt.includes('parent') :
          childFinal.length === 1 && readAt.includes('child') && !readAt.includes('parent') &&
          childFinal[0].data.output.trim() === evidence)
      const metrics = rows => {
        const sum = field => rows.every(s => Number.isInteger(s.usage?.[field])) ? rows.reduce((n,s) => n + s.usage[field], 0) : null
        const input = sum('inputTokens'), output = sum('outputTokens')
        return {calls:rows.length,input,output,cached:sum('cachedInputTokens'),total:input == null || output == null ? null : input + output}
      }
      const result = {
        key, arm, build:build.distDigest, model:'Qwen3-8B-Q4_K_M', evidence, prompt, expected, status:run.status, output:run.output,
        passed, parentAnswerCorrect: run.output?.trim() === expected, childReportExact: childFinal[0]?.data.output.trim() === evidence,
        wallMs:Math.round(performance.now() - start), totals:metrics(samples),
        byRole: Object.fromEntries(['parent','child'].map(role => [role,metrics(samples.filter(s => s.role === role))])),
        completeMetering: real.length === samples.length && samples.every(s => s.usage != null),
        operations: calls.map(e => ({name:e.data.name, owner:e.taskId === run.runId ? 'parent' : 'child', content:e.data.output})),
        evidenceSha256:hash(evidence), samples
      }
      await writeFile(file, JSON.stringify(result,null,2) + '\n', { flag:'wx' })
      console.log(JSON.stringify({key, arm, passed, metrics:result.totals, wallMs:result.wallMs, output:run.output?.slice(0,100)}))
    } finally { store.close() }
  }
} finally { await rm(root,{recursive:true,force:true}) }
