import type { ValidateFunction } from 'ajv'
import type { RunOptions, JsonObject } from '../contracts/index.js'
import { repositoryAcceptance } from './repository-repair.js'
import { stableId, type ExecutionLog } from './journal.js'

interface AcceptanceTask {
  id: string
  root: boolean
  validate?: ValidateFunction
  testFeedback?: string
  signal: AbortSignal
}

/** Host acceptance and file evidence share the run journal. Persist rejections so replay cannot
 * accept an earlier answer merely because a later turn has since corrected the project files. */
export function outputAcceptance(options: RunOptions, log: ExecutionLog, runId: string) {
  const principal = options.principal
  const repository = options.repositoryRepair && repositoryAcceptance(options.repositoryRepair, log, principal, runId)
  let initialRevisions: JsonObject = {}
  async function captureBaseline(rootSignal: AbortSignal) {
    await repository?.capture(rootSignal)
    const changedFiles = options.deliverables?.filter((item) => item.changed).map((item) => item.path)
    if (changedFiles?.length) {
      const previous = log.read('deliverable-baseline')
      if (previous) initialRevisions = previous.revisions as JsonObject
      else {
        const snapshot = await options.captureFiles!(changedFiles, {
          principal,
          runId,
          taskId: runId,
          operationId: stableId(runId, 'deliverable-baseline'),
          signal: rootSignal,
        })
        initialRevisions = Object.fromEntries(
          changedFiles.map((path) => {
            if (!Object.hasOwn(snapshot, path))
              throw new Error('Capture adapter omitted a required baseline: ' + path)
            return [path, snapshot[path]?.revision ?? null]
          }),
        )
        log.commit('deliverable-baseline', { revisions: initialRevisions })
      }
    }
  }
  async function check(task: AcceptanceTask, turn: number, text: string) {
    const verdictKey = 'accept/' + task.id + '/' + turn
    const prior = log.read(verdictKey)
    let feedback = prior?.feedback as string | undefined
    if (prior && !feedback && task.testFeedback && !log.read('model/' + task.id + '/' + (turn + 1)))
      feedback = task.testFeedback
    if (!prior) {
      if (task.validate) {
        try {
          if (!task.validate(JSON.parse(text)))
            feedback = 'Output does not match its JSON schema: ' + JSON.stringify(task.validate.errors)
        } catch {
          feedback = 'Return valid JSON matching the requested output schema.'
        }
      }
      feedback ??= task.testFeedback
      if (!feedback && task.root && options.acceptOutput) {
        const result = await options.acceptOutput(text, {
          principal,
          runId,
          taskId: task.id,
          operationId: stableId(runId, verdictKey),
          signal: task.signal,
        })
        if (!result.accepted)
          feedback = result.feedback?.trim() || 'Host rejected the output; correct the answer.'
      }
      log.commit(verdictKey, { feedback: feedback ?? null })
    }
    if (!feedback && task.root && options.deliverables?.length) {
      const expected = options.deliverables
      const files = await options.captureFiles!(
        expected.map((x) => x.path),
        {
          principal,
          runId,
          taskId: task.id,
          operationId: stableId(runId, 'deliverables', turn),
          signal: task.signal,
        },
      )
      for (const item of expected) {
        const file = files[item.path]
        if (file && item.changed && file.revision === initialRevisions[item.path]) {
          feedback = 'Required file has the same content as at admission: ' + item.path
          break
        }
        if (!file || (item.revision && item.revision !== file.revision)) {
          feedback = 'Required file missing or at an unexpected revision: ' + item.path
          break
        }
      }
      if (!feedback) {
        const manifest = expected.map(({ path }) => ({
          path,
          revision: files[path]!.revision,
          bytes: Buffer.byteLength(files[path]!.text),
        }))
        const delivered = log.read('deliveries/' + turn)
        if (!delivered || JSON.stringify(delivered.files) !== JSON.stringify(manifest))
          log.commit(
            'deliveries/' + turn,
            { files: manifest },
            { taskId: task.id, type: 'artifacts.accepted', data: { files: manifest } },
          )
      }
      if (feedback) log.commit(verdictKey, { feedback })
    }
    if (!feedback && task.root && repository) {
      feedback = await repository.check(turn, task.signal)
      if (feedback) log.commit(verdictKey, { feedback })
    }
    return feedback
  }
  return { captureBaseline, check }
}
