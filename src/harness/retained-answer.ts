import { z } from 'zod'

export interface TurnRef { threadId: string; turnId: string }
export type RetainedAnswer = { state: 'unknown' | 'retry' } | { state: 'complete'; text: string }

const threadHistory = z.object({ id: z.string(), turns: z.array(z.unknown()) })
const turnHistory = z.object({
  status: z.string().optional(),
  state: z.string().optional(),
  error: z.unknown().optional(),
  items: z.array(z.object({ type: z.string(), phase: z.string().nullish(), text: z.unknown().optional() }))
})

/** Resolve a persisted protocol or Codex response without advancing the model session. */
export function retainedTurnAnswer(history: unknown, ref: TurnRef): RetainedAnswer {
  const thread = threadHistory.safeParse(history)
  if (!thread.success || thread.data.id !== ref.threadId) return { state: 'unknown' }

  const turns = thread.data.turns.filter(turn =>
    turn && typeof turn === 'object' && 'id' in turn && turn.id === ref.turnId)
  if (turns.length !== 1) return { state: 'unknown' }
  const result = turnHistory.safeParse(turns[0])
  if (!result.success) return { state: 'unknown' }

  const turn = result.data
  const state = turn.status ?? turn.state
  if (state !== 'completed') {
    const latest = thread.data.turns.at(-1) === turns[0]
    return { state: latest && ['interrupted', 'inProgress', 'running'].includes(state ?? '') ? 'retry' : 'unknown' }
  }
  if (turn.error != null) return { state: 'unknown' }
  // Codex can append commentary after the final answer. A tool-call preamble isn't a final answer.
  const last = turn.items.findLast(item => item.type !== 'agentMessage' || item.phase !== 'commentary')
  if (last?.type !== 'agentMessage' || (last.phase != null && last.phase !== 'final_answer' && last.phase !== 'answer') ||
      typeof last.text !== 'string' || !last.text.trim()) return { state: 'unknown' }
  return { state: 'complete', text: last.text }
}
