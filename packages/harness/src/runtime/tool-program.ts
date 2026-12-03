import type { RunOriginals } from './result-store.js'
import type { ConnectorScope } from '../connectors/manager.js'
import type { Json, JsonObject, ToolCall, ToolContext } from '../contracts/index.js'
import { runToolProgram } from '../tools/code-mode.js'
import { stableId, type ExecutionLog } from './journal.js'

interface ProgramHost {
  log: ExecutionLog
  originals: RunOriginals
  names: string[]
  isWrite(name: string): boolean
  connected(name: string): boolean
  charge(child: string): void
  call(call: ToolCall, child: string, signal: AbortSignal): Promise<{ content: string }>
  observe(name: string, content: string): void
}

/** A composed result can contain several connectors' data. Recheck every source before replay or paging. */
export async function checkProgramGrants(
  log: ExecutionLog,
  op: string,
  scope: ConnectorScope | undefined,
  ctx: ToolContext,
) {
  for (const entry of (log.read('program-grants/' + op)?.calls ?? []) as JsonObject[]) {
    if (!scope) throw new Error('Connector grant ended')
    await scope.check(String(entry.name), entry.args as JsonObject, ctx)
  }
}

export async function runJournaledProgram(
  source: string,
  ctx: ToolContext,
  host: ProgramHost,
): Promise<Json> {
  const { log } = host
  const writeKey = 'program-writes/' + ctx.operationId
  const submitted = (log.read(writeKey)?.calls ?? []) as JsonObject[]
  if (submitted.length) {
    // Resuming ephemeral JS could take a different branch. Recover each submitted write's authoritative receipt.
    const writes: JsonObject[] = []
    for (const entry of submitted) {
      const child = String(entry.child)
      if (!log.read('tool/' + child)) {
        writes.push({ name: entry.name!, executed: false })
        continue
      }
      const call = { id: String(entry.id), name: String(entry.name), arguments: String(entry.arguments) }
      const receipt = await host.call(call, child, ctx.signal)
      writes.push({ name: call.name, result: JSON.parse(receipt.content) })
    }
    return { interrupted: true, writes }
  }
  const grantKey = 'program-grants/' + ctx.operationId
  const sources = (log.read(grantKey)?.calls ?? []) as JsonObject[]
  let dispatchFailure: unknown
  try {
    return await runToolProgram(source, {
      names: host.names,
      signal: ctx.signal,
      outputBytes: 128 * 1024,
      receipts: true,
      invoke: async (name, args, index, signal, wantReceipt) => {
        const child = stableId('program', ctx.operationId, index)
        host.charge(child)
        const call = { id: ctx.callId + ':code:' + index, name, arguments: JSON.stringify(args) }
        if (host.isWrite(name)) {
          submitted.push({ child, ...call })
          log.commit(writeKey, { calls: submitted })
        }
        if (host.connected(name)) {
          sources.push({ name, args })
          log.commit(grantKey, { calls: sources })
        }
        const receipt = await host.call(call, child, signal).catch((error) => {
          dispatchFailure ??= error
          throw error
        })
        host.observe(name, receipt.content)
        return wantReceipt ? JSON.parse(receipt.content) : host.originals.programResult(child, receipt.content, 128 * 1024)
      },
    })
  } catch (error) {
    throw dispatchFailure ?? error
  }
}
