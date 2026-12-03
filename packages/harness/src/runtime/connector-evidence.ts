import type { ConnectorScope } from '../connectors/manager.js'
import type { ExecutionJournal, JsonObject, ToolContext } from '../contracts/index.js'
import { canonical } from './registry.js'
import type { ExecutionLog } from './journal.js'

type Evidence = {
  name: string
  args: JsonObject
  taskId: string
  operationId: string
  attemptId: string
  grantDigest: string
  callId: string
}
const items = (log: Pick<ExecutionLog, 'read'>) => (log.read('connector-evidence')?.items ?? []) as Evidence[]
const key = (item: Evidence) => canonical([item.taskId, item.name, item.args])

export function publishedConnectorEvidence(log: ExecutionLog) {
  const records = new Map(items(log).map((item) => [key(item), item]))
  return (name: string, args: JsonObject, ctx: ToolContext) => {
    const item = {
      name,
      args,
      taskId: ctx.taskId,
      operationId: ctx.operationId,
      attemptId: ctx.attemptId!,
      grantDigest: ctx.grantDigest!,
      callId: ctx.callId!,
    }
    const id = key(item)
    if (records.has(id)) return
    records.set(id, item)
    log.commit('connector-evidence', { items: [...records.values()] })
  }
}
export async function recheckCachedOutput(
  scope: ConnectorScope,
  journal: ExecutionJournal | undefined,
  runId: string,
  signal: AbortSignal,
) {
  if (!journal) {
    if (scope.tools.some((tool) => scope.hasPolicy(tool.name)))
      throw new Error('Cannot verify cached connector output without its execution journal')
    return
  }
  for (const { name, args, ...context } of items(journal))
    await scope.check(name, args, { ...context, principal: scope.principal, runId, signal })
}
