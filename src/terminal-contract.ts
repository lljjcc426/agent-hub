import { z } from 'zod'
export { terminalInput, terminalRead, terminalFacts, workspaceTerminalTool } from '#roppo-harness'

const id = z.string().uuid()
export const openTerminal = z.object({ requestId: id, ifEmpty: z.boolean().optional() }).strict()
export const terminalChange = z.discriminatedUnion('action', [
  z.object({ action: z.literal('input'), data: z.string().min(1).max(32768), requestId: id }).strict(),
  z.object({ action: z.literal('resize'), cols: z.number().int().min(2).max(500), rows: z.number().int().min(1).max(200) }).strict(),
  z.object({ action: z.literal('select') }).strict(),
  z.object({ action: z.literal('interrupt') }).strict(),
  z.object({ action: z.literal('close') }).strict(),
])
