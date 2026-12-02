import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const calls = steps => steps.flatMap(s => s.calls.map(c => ({ ...c, step: s.step })))
export function summarize(usage) {
  const steps = usage.flatMap(r => r.steps)
  const sum = key => steps.length && steps.every(s => Number.isSafeInteger(s[key]))
    ? steps.reduce((n,s) => n+s[key],0) : null
  const input = sum('inputTokens'), output = sum('outputTokens')
  return { requests:steps.length, input, cachedInput:sum('cachedInputTokens'), output,
    total: input === null || output === null ? null : input + output }
}
export function grade(run) {
  const parent = calls(run.coordinator)
  const files = run.fixtures.map(f => {
    const a = run.assistants.find(a => a.files.length === 1 && a.files[0] === f.path)
    const refs = a?.published?.artifacts ?? []
    const id = refs.length === 1 && refs[0].path === f.path ? refs[0].id : undefined
    const staged = a?.state === 'completed' && calls(a.steps).some(c =>
      c.name === 'file_patch' && c.success && c.args.path === f.path && c.receipt.staged)
    const read = parent.find(c => c.name === 'read_artifact' && c.success && id && c.args.id === id &&
      c.receipt.id === id && c.receipt.path === f.path &&
      (c.receipt.text === f.after || (c.receipt.change?.leadingContext + c.receipt.change?.before + c.receipt.change?.trailingContext === f.before &&
       c.receipt.change?.leadingContext + c.receipt.change?.after + c.receipt.change?.trailingContext === f.after)))
    const apply = parent.find(c => c.name === 'apply_artifact' && c.args.id === id && c.success && c.receipt.applied && c.receipt.path === f.path)
    const wasPrivate = run.approvals.some(p => p.tool === 'apply_artifact' && p.accepted && p.path === f.path && p.beforeDecision[f.path] === f.before)
    return { path:f.path, staged:!!staged, reviewed:!!read, appliedAfterReview:!!apply && !!read && apply.step > read.step,
      privateUntilApproval:wasPrivate, finalBytesMatch:run.finalFiles[f.path] === f.after }
  })
  const independent = run.assistants.length === 2 && new Set(run.assistants.map(a => a.id)).size === 2
  const metered = run.totals.total !== null && run.usage.length === 3 &&
    run.usage.some(r => r.role === 'direct' && r.steps.length) &&
    run.assistants.every(a => run.usage.some(r => r.assistantId === a.id && r.steps.length))
  const passed = run.jobState === 'done' && !run.error && independent && metered &&
    run.approvals.length === 2 && files.every(f => f.staged && f.reviewed && f.appliedAfterReview && f.privateUntilApproval && f.finalBytesMatch)
  return {files,independent,metered,passed}
}
// Optional compatibility check against the current checkout using the exact recorded arguments.
async function replayPatches(run) {
  const { AssistantPatches, reviewDirectProposal } = await import('../../../../src/direct-proposals.ts')
  const { fileDigest } = await import('../../../../src/direct-files.ts')
  let patched = 0, reviewed = 0
  for (const helper of run.assistants) {
    const original = path => {
      const file = run.fixtures.find(f => helper.files.includes(path) && f.path === path)
      assert.ok(file)
      return { path, revision:fileDigest(file.before), text:file.before }
    }
    const patches = new AssistantPatches(original)
    for (const c of calls(helper.steps).filter(c => c.name === 'file_patch' && c.success)) {
      assert.deepEqual(patches.patch(c.args), c.receipt)
      patched++
    }
    const { artifacts, proposals } = patches.finish(helper.id)
    assert.deepEqual(artifacts, helper.published?.artifacts ?? [])
    artifacts.forEach(({id,path}, i) => {
      for (const c of calls(run.coordinator).filter(c => c.name === 'read_artifact' && c.success && c.args.id === id)) {
        assert.deepEqual(reviewDirectProposal(id, original(path), proposals[i], c.args), c.receipt)
        reviewed++
      }
    })
  }
  return { patched, reviewed }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const replay = process.argv[2] === '--replay'
  for (const file of process.argv.slice(replay ? 3 : 2)) {
    const run = JSON.parse(readFileSync(file,'utf8'))
    assert.deepEqual(summarize(run.usage),run.totals)
    assert.deepEqual(grade(run),run.grade)
    console.log(file, JSON.stringify(run.grade), JSON.stringify(run.totals))
    if (run.totals.total === null) {
      const reported = run.usage.flatMap(r => r.steps).filter(s =>
        Number.isSafeInteger(s.inputTokens) && Number.isSafeInteger(s.outputTokens))
      console.log('Metered requests only', summarize([{steps:reported}]))
    }
    if (replay) console.log('Receipt replay', await replayPatches(run))
  }
}
