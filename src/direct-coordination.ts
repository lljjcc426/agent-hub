import { z } from 'zod'
import type { WorkItem } from './work.ts'

export const dispatchGuidance =
  'Answer with the evidence you have, or read a single source yourself. Use assistants for independently verifiable parts or when the user requests them. Dispatch independent work in one batch with concrete outcomes and a workspace scope suited to each task. The host returns the batch together or wakes you early for a blocker, conflict or changed dependency. Use background only when you have other independent work.'

export const reportGuidance =
  'For a key fact, return JSON {"report":"brief answer","evidence":[{"path":"assigned file","quote":"exact short passage"}]}. If the parent needs to act before siblings finish, add "attention":"blocked", "conflict", or "dependency". Otherwise omit attention. Plain text is also accepted.'

const envelope = z.object({
  report: z.string().trim().min(1),
  attention: z.enum(['blocked', 'conflict', 'dependency']).optional(),
  evidence: z.array(z.object({ path: z.string(), quote: z.string().min(1).max(240) }).strict()).max(4).optional(),
}).strict()

export interface AssistantEvidence { path: string; revision: string; quote: string }
export interface AssistantReport {
  report: string
  attention?: 'blocked' | 'conflict' | 'dependency'
  evidence?: AssistantEvidence[]
}

/** Only the host supplies revisions. A quoted passage must occur in the assigned snapshot. */
export function assistantReport(text: string, files: readonly { path: string; revision: string; text: string }[]): AssistantReport {
  const raw = text.trim().replace(/^`{3}(?:json)?\s*([\s\S]*?)\s*`{3}$/iu, '$1')
  if (!raw.startsWith('{')) return { report: text }
  let value: unknown
  try { value = JSON.parse(raw) } catch { return { report: text } }
  const parsed = envelope.safeParse(value)
  if (!parsed.success || (!parsed.data.attention && !parsed.data.evidence)) return { report: text }
  const { report, attention } = parsed.data
  const evidence: AssistantEvidence[] = []
  for (const { path, quote } of parsed.data.evidence ?? []) {
    const file = files.find(f => f.path === path)
    if (file && file.revision !== 'new' && quote.trim() && file.text.includes(quote))
      evidence.push({ path, revision: file.revision, quote })
  }
  return { report, ...(attention && { attention }), ...(evidence.length && { evidence }) }
}

/** Called for terminal jobs only. Exceptions change when the parent wakes, never its grants. */
export function needsParent(item: Pick<WorkItem, 'state' | 'result'>) {
  if (item.state !== 'completed') return true
  const result = item.result
  return !!result && typeof result === 'object' && 'attention' in result &&
    (result.attention === 'blocked' || result.attention === 'conflict' || result.attention === 'dependency')
}
