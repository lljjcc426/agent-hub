import type { JsonObject, RepositoryRepairPolicy, ToolContext } from '../contracts/index.js'
import type { ExecutionLog } from './journal.js'
import { stableId } from './journal.js'
import { excerpt, requiredText } from './registry.js'

/** Both observations belong to the exact working trees inspected by the host-owned issue check. */
export function repositoryAcceptance(policy: RepositoryRepairPolicy, log: ExecutionLog, principal: string, runId: string) {
  async function observe(key: string, signal: AbortSignal) {
    const context: ToolContext = { principal, runId, taskId: runId, operationId: stableId(runId, key), signal }
    signal.throwIfAborted()
    const snapshot = await policy.snapshot(context)
    requiredText('repository snapshot identity', snapshot, 1024)
    const result = await policy.verify(context)
    signal.throwIfAborted()
    if (!result || typeof result.passed !== 'boolean' || typeof result.output !== 'string')
      throw new Error('Invalid repository issue-check receipt')
    if (await policy.snapshot(context) !== snapshot)
      throw new Error('Repository changed during the issue check. Its result cannot certify this tree.')
    return { snapshot, passed: result.passed, output: excerpt(result.output, 2048) }
  }
  async function capture(signal: AbortSignal) {
    if (log.read('repository-baseline')) return
    const value = await observe('repository-baseline', signal)
    log.commit('repository-baseline', value, { taskId: runId, type: 'repository.baseline', data: value })
  }
  async function check(turn: number, signal: AbortSignal): Promise<string | undefined> {
    const key = 'repository-submit/' + turn
    const prior = log.read(key)
    if (prior && (prior.feedback || log.read('model/' + runId + '/' + (turn + 1))))
      return typeof prior.feedback === 'string' ? prior.feedback : undefined
    const baseline = log.read('repository-baseline')!
    const current = await observe(key, signal)
    const changed = baseline.snapshot !== current.snapshot
    let feedback: string | undefined, verdict: string
    if (!current.passed) {
      verdict = 'unresolved'
      feedback = (changed ? 'The submitted change still fails' : 'The working tree is unchanged and fails') +
        ' the issue-specific check. Continue the repair.\n' + current.output
    } else if (!baseline.passed && changed) {
      verdict = 'repaired'
    } else if (baseline.passed && !changed) {
      verdict = 'already-satisfied'
    } else {
      verdict = 'unresolved'
      feedback = baseline.passed
        ? 'The issue already passed at admission. Revert only changes made by this run to submit it as already satisfied. Report any concurrent changes.'
        : 'The issue now passes on the unchanged initial tree. The observations disagree; a repair has not been verified.'
    }
    const data: JsonObject = { ...current, changed, verdict, feedback: feedback ?? null, baseline: baseline.snapshot! }
    if (!prior || prior.snapshot !== current.snapshot || prior.verdict !== verdict || prior.feedback !== data.feedback)
      log.commit(key, data, { taskId: runId, type: 'repository.' + verdict, data })
    return feedback
  }
  return { capture, check }
}

