import { describe, expect, it } from 'vitest'
import { leadTimeline, type LeadCall } from '../web/chat/lumina/lead-timeline.ts'

const call = (name: string, startedAt: number, endedAt?: number, scope?: Partial<LeadCall>): LeadCall => ({
  id: name + ':' + startedAt, kind: 'tool', name, runId: 'run', startedAt, endedAt,
  state: endedAt === undefined ? 'running' : 'completed', ...scope,
})
const assistant = (createdAt: number, collectedAt?: number) => ({ runId: 'run', createdAt, collectedAt })
const intervals = (periods: ReturnType<typeof leadTimeline>) =>
  periods.map(({ kind, start, end }) => [kind, start, end])

describe('lead agent timeline', () => {
  it('shows planning, real lead actions, and post-collection work across delegation rounds', () => {
    expect(intervals(leadTimeline([assistant(7, 18), assistant(8, 18), assistant(41, 59)], [
      call('direct_read', 3, 4),
      call('direct_delegate', 6, 20),
      call('direct_read', 10, 15, { agentId: 'child' }),
      call('job_control', 30, 35, { action: 'integrate' }),
      call('direct_delegate', 39, 61),
      call('direct_read', 62, 68, { runId: 'other' }),
    ], 0, 70))).toEqual([
      ['plan', 0, 3], ['tool', 3, 4], ['plan', 4, 6],
      ['summarize', 20, 30], ['tool', 30, 35], ['summarize', 35, 39],
      ['summarize', 61, 70],
    ])
  })

  it('waits for the dispatch receipt before showing the lead working on collected results', () => {
    expect(intervals(leadTimeline([assistant(7, 18)], [call('direct_delegate', 6)], 0)))
      .toEqual([['plan', 0, 6]])
    expect(intervals(leadTimeline([assistant(7, 18)], [call('direct_delegate', 6, 20)], 0)))
      .toEqual([['plan', 0, 6], ['summarize', 20, undefined]])
  })

  it('projects older records with a known collection point and no recorded lead calls', () => {
    expect(intervals(leadTimeline([assistant(7, 18), assistant(9)], [], undefined, 21)))
      .toEqual([['summarize', 18, 21]])
  })

  it('combines overlapping lead tool calls and preserves their end times', () => {
    const calls = [call('direct_list', 21, 24), call('direct_read', 21, 26)]
    const periods = leadTimeline([assistant(7, 20)], calls, 0, 28)
    expect(intervals(periods)).toEqual([
      ['plan', 0, 7], ['summarize', 20, 21], ['tool', 21, 26], ['summarize', 26, 28],
    ])
    expect(periods[2]).toMatchObject({ calls })
  })
})
