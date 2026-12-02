// Reuse the earlier independent file/approval/usage gates. Associate each batch row with the ID the model requested.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { grade as gradeSingle, summarize } from '../2026-12-03-direct-file-proposals/score.mjs'
export { summarize }

function individualReads(call) {
  if (call.name !== 'read_artifact' || !call.success || !Array.isArray(call.args?.ids)) return [call]
  const ids = [...new Set(call.args.ids)]
  if (!Array.isArray(call.receipt?.items) || call.receipt.items.length !== ids.length) return []
  return call.receipt.items.flatMap((row, index) => row.id === ids[index] && (row.change || typeof row.text === 'string') && !row.error
    ? [{ ...call, args:{id:row.id}, receipt:row }] : [])
}

export function grade(run) {
  const coordinator = run.coordinator.map(step => ({ ...step, calls:step.calls.flatMap(individualReads) }))
  return gradeSingle({ ...run, coordinator })
}

export function metrics(run) {
  const reviewSteps = run.coordinator.map(s => s.calls.filter(c => c.name === 'read_artifact'))
    .filter(calls => calls.length)
  const reads = reviewSteps.flat()
  const applications = run.coordinator.map(s => s.calls.filter(c => c.name === 'apply_artifact')).filter(calls => calls.length)
  const expected = run.assistants.flatMap(a => a.published?.artifacts ?? [])
  const jointlyReviewed = expected.length === 2 && reads.some(c => Array.isArray(c.args?.ids) &&
    expected.every(ref => {
      const fixture = run.fixtures.find(f => f.path === ref.path)
      const receipt = individualReads(c).find(r => r.success && r.receipt?.id === ref.id)?.receipt
      if (!fixture || receipt?.path !== ref.path) return false
      if (receipt.text === fixture.after) return true
      const d = receipt.change
      return !!d && d.leadingContext + d.before + d.trailingContext === fixture.before &&
        d.leadingContext + d.after + d.trailingContext === fixture.after
    }))
  const roles = run.usage.map(u => ({role:run.assistants.find(a => a.id === u.assistantId)?.files.join(',') ?? u.role,
    ...summarize([u])}))
  return { quality:grade(run).passed, jointlyReviewed, reviewSteps:reviewSteps.length, reviewCalls:reads.length,
    applySteps:applications.length, applyCalls:applications.flat().length, roles, totals:run.totals }
}

export function recoveryScore({samples,published,initial,calls,answer,error}) {
  const totals = summarize([{steps:samples.map(({usage}) => ({
    inputTokens:usage?.prompt_tokens, cachedInputTokens:usage?.prompt_tokens_details?.cached_tokens, outputTokens:usage?.completion_tokens,
  }))}])
  const [first, missing] = published
  const requested = calls.flatMap(c => c.args?.ids ?? [c.args?.id])
  const observed = calls.some(c => (c.receipt?.items ?? [c.receipt]).some(r =>
    r?.id === missing.id && r.path === missing.path && (r.change?.after === '5' || r.text === 'retries=5\n')))
  const initialEvidence = initial.items[0]?.id === first.id && initial.items[0]?.change?.after === '3' &&
    initial.items[1]?.error === 'invalid_id' && initial.items[1].index === 1
  const passed = !error && totals.total !== null && initialEvidence && requested.length === 1 && requested[0] === missing.id &&
    observed && /workers\s*=\s*3/i.test(answer ?? '') && /retries\s*=\s*5/i.test(answer ?? '')
  return {observed,passed,totals}
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  for (const path of process.argv.slice(2)) {
    const run = JSON.parse(readFileSync(path,'utf8'))
    if (run.initial) {
      const score = recoveryScore(run)
      assert.deepEqual(score,{observed:run.observed,passed:run.passed,totals:run.totals})
      console.log(path, JSON.stringify(score))
      continue
    }
    assert.deepEqual(summarize(run.usage),run.totals)
    assert.deepEqual(grade(run),run.grade)
    console.log(path, JSON.stringify(metrics(run)))
  }
}
