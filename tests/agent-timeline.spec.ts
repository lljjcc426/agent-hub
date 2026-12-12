import { describe, expect, it } from 'vitest'
import { leadTimeline, type LeadCall } from '../web/shared/lumina/lead-timeline.ts'
import { assistantLanes, branchPoints, timelinePeerLinks } from '../web/shared/lumina/assistant-lanes.ts'
import type { DirectAssistant } from '../src/direct-harness.ts'
import { assistantLanes as workspaceLanes, timelinePeerLinks as workspacePeerLinks, visibleAssistantLanes } from '../web/workspace-ui/src/components/preserved/assistant-lanes.ts'
import type { TimelineAssistant } from '../web/workspace-ui/src/components/preserved/timeline-types.ts'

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
      call('todo_read', 1, 2),
      call('direct_read', 3, 4),
      call('todo_write', 4, 5),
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

  it('keeps nested forks and collections off the lead lane', () => {
    const rows = [
      {...assistant(2, 16), parentTaskId: 'run'},
      {...assistant(4, 6), parentTaskId: 'child'},
      {...assistant(7, 9), parentTaskId: 'run', parentAssistantId: 'previous-parent'},
    ]
    expect(intervals(leadTimeline(rows, [], 0, 20))).toEqual([['plan', 0, 2], ['summarize', 16, 20]])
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

const lane = (id: string, parentTaskId: string, extra: Partial<DirectAssistant> = {}): DirectAssistant => ({
  id, taskId: id, parentTaskId, runId: 'run', createdAt: 10, collectedAt: 30, state: 'completed', task: id, ...extra,
})

it('groups three delegation depths and same-millisecond forks and returns under each actual parent', () => {
  const rows = assistantLanes([lane('a','run'), lane('b','run'), lane('leaf','a1'), lane('a1','a'), lane('a2','a')])
  expect(rows.map(row => [row.id, row.depth, row.parentIndex])).toEqual([
    ['a',1,-1], ['a1',2,0], ['leaf',3,1], ['a2',2,0], ['b',1,-1],
  ])
  for (const field of ['createdAt','collectedAt'] as const)
    expect(branchPoints(rows,field).map(p => [p.parent,p.count])).toEqual([[-1,2],[0,2],[1,1]])
  const resumed = assistantLanes([lane('wake','run',{parentAssistantId:'earlier',delegationDepth:3})])
  expect(resumed[0]).toMatchObject({depth:3, parentIndex:undefined})
  expect(branchPoints(resumed,'createdAt')).toEqual([])
})

it('keeps separate peer activations, letter order and untimed historical contacts', () => {
  const old = lane('a','run',{peerEvents:[
    {id:'untimed',sequence:0,sourceActivation:'a',to:'b',kind:'question',state:'entered'},
  ]})
  const b = lane('b','run',{peerEvents:[
    {id:'answer',sequence:1,sourceActivation:'b',to:'a',targetActivation:'a',sentAt:20,kind:'reply',state:'entered'},
    {id:'external',sequence:3,sourceActivation:'b',to:'a',targetActivation:'elsewhere',sentAt:40,kind:'message',state:'queued'},
  ]})
  const wake = lane('new-a','run',{assistantId:'a',peerEvents:[
    {id:'last',sequence:2,sourceActivation:'new-a',to:'b',targetActivation:'b',sentAt:35,kind:'message',state:'held'},
    {id:'inbound',sequence:4,sourceActivation:'previous-run',to:'a',targetActivation:'new-a',sentAt:45,kind:'message',state:'entered'},
  ]})
  const links = timelinePeerLinks(assistantLanes([old,wake,b]))
  expect(links.map(l => [l.id,l.sourceIndex,l.targetIndex,l.sentAt])).toEqual([
    ['untimed',0,2,undefined],['answer',2,0,20],['last',1,2,35],['external',2,undefined,40],['inbound',undefined,1,45],
  ])
})

it('folds an individual branch and removes failed lanes after exit without hiding surviving descendants', () => {
  const member = (id: string, parent: string, state: TimelineAssistant['state'] = 'completed'): TimelineAssistant => ({
    id, parentTaskId: parent, runId: 'run', createdAt: 10, state, task: id, variant: 'alex',
  })
  const leaf = member('leaf', 'middle')
  const peer = member('peer','run')
  peer.peerEvents = [{ id:'letter', sequence:0, kind:'message', state:'entered',
    sourceActivation:'peer', targetActivation:'leaf', to:'leaf' }]
  const lanes = workspaceLanes([member('parent','run'), member('middle','parent','failed'), leaf, peer])
  const exiting = visibleAssistantLanes(lanes, new Set(), new Set(['middle']), true).rows
  expect(exiting.map(row=>[row.id,row.exiting])).toEqual([['parent',false],['middle',true],['leaf',false],['peer',false]])
  const compact = visibleAssistantLanes(lanes,new Set(),new Set(),true).rows
  expect(compact.map(row=>[row.id,row.parentIndex,row.groupParentIndex])).toEqual([['parent',-1,-1],['leaf',undefined,0],['peer',-1,-1]])
  const folded = visibleAssistantLanes(lanes,new Set(['parent']),new Set(),true).rows
  expect(folded.map(row=>[row.id,row.childCount])).toEqual([['parent',1],['peer',0]])
  expect(workspacePeerLinks(folded,lanes.filter(row=>!folded.some(visible=>visible.id===row.id)))).toEqual([])
})
