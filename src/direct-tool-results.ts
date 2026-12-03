import { ToolOutcomeUnknownError } from '#roppo-harness'
import type { ToolResult } from './chat-permissions.ts'
import { z } from 'zod'
import { AsyncLocalStorage } from 'node:async_hooks'
import type { ConnectorAccess } from './direct-mcp.ts'

const access = new AsyncLocalStorage<Map<string, ConnectorAccess>>()
export const directAccess = () => [...(access.getStore()?.values() ?? [])]
export function observeDirectAccess({ connection, tool, revision, resource }: ConnectorAccess) {
  access.getStore()?.set(JSON.stringify([connection, tool, revision, resource]), { connection, tool, revision, ...(resource!==undefined && {resource}) })
}

/** A retained program depends on every nested source; siblings keep their individual grants. */
export async function collectDirectAccess<T>(run: () => Promise<T>): Promise<T> {
  const parent = access.getStore()
  const current = new Map<string, ConnectorAccess>()
  try {
    return await access.run(current, run)
  } finally {
    if (parent) for (const [key, proof] of current) parent.set(key, proof)
  }
}

const invocation = new AsyncLocalStorage<{ signal?: AbortSignal; mcpRead?: true }>()
export const withDirectSignal = <T>(signal: AbortSignal | undefined, call: () => Promise<T>) =>
  signal ? invocation.run({ ...invocation.getStore(), signal }, call) : call()
export const withDirectMcpRead = <T>(call: () => T) =>
  invocation.run({ ...invocation.getStore(), mcpRead: true }, call)
export const requiresDirectMcpRead = () => invocation.getStore()?.mcpRead === true
const interruptedPrograms = new WeakSet<AbortSignal>()
export function checkDirectProgram(receipt?: ToolResult) {
  const signal = invocation.getStore()?.signal
  if (!signal) return
  signal.throwIfAborted()
  if (receipt?.permission === 'uncertain') interruptedPrograms.add(signal)
  if (interruptedPrograms.has(signal)) throw new ToolOutcomeUnknownError()
}

export function directCallSignal(turn: AbortSignal) {
  const nested = invocation.getStore()?.signal
  return nested ? AbortSignal.any([turn, nested]) : turn
}

export const receiptInput = z
  .object({
    resource: z.string().startsWith('model-tool-receipt/').max(1000),
    offset: z.number().int().nonnegative().default(0),
    limit: z.number().int().min(1).max(16000).default(4000),
  })
  .strict()
