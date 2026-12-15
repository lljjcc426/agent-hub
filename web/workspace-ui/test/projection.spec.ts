import { expect, it } from 'vitest'
import { bot, contextUsage, timelineAssistants, transcript } from '../src/live/projection.ts'
import { roppoAppearanceForId, roppoAppearances } from '../../../src/roppo-palette.ts'
import { roppoSkinFor, roppoVariantFor } from '../src/data/mascot-variant.ts'
import { groupProcessEntries } from '../src/components/preserved/process-groups.ts'
import type { Call, Message, Snapshot } from '../src/live/contracts.ts'

it('shows context capacity before sending and only displays live compaction for the active turn', () => {
  expect(contextUsage(undefined, undefined, undefined, 96000).capacity).toBe(96000)
  expect(contextUsage({ model: 'active', inputTokens: 12, cachedInputTokens: null, capacity: null }, undefined, undefined, 96000))
    .toMatchObject({ inputTokens: 12, capacity: 0 })
  const snapshot = {
    run: { id: 'now', state: 'running', createdAt: 1 },
    contextActivity: { id: 'call', runId: 'before', compaction: 'running' },
  } as Snapshot
  const read = () => contextUsage(undefined, undefined, snapshot).compaction
  expect(read()).toBeUndefined()
  snapshot.contextActivity!.runId = 'now'
  expect(read()).toBe('running')
  snapshot.run!.state = 'completed'
  expect(read()).toBeUndefined()
  snapshot.contextActivity!.compaction = 'completed'
  expect(read()).toBe('completed')
})

it('groups tool calls at the start of each streamed commentary using the recorded event order', () => {
  const runId = 'turn'
  const commentary = (id: string, sequence: number, timelineAt: number): Message => ({
    id, runId, sequence, timelineAt, createdAt: 150, role: 'assistant',
    text: id, status: 'streaming', commentary: true,
  })
  const tool = (id: string, timelineAt: number): Call => ({
    id, runId, timelineAt, startedAt: 150, kind: 'tool', name: 'direct_read', state: 'running',
  })
  const state: Snapshot = {
    conversation: { id: 'chat', title: 'Tools', executionMode: 'direct', sequence: 4, createdAt: 100, updatedAt: 150 },
    messages: [commentary('first commentary', 1, 110)],
    calls: [tool('read', 120), tool('search', 130)],
    run: { id: runId, state: 'running', createdAt: 100 },
    hasMore: false, assistants: [], harnessCards: [], approvals: [], schedules: [], deliveries: [],
  }
  const groups = () => groupProcessEntries(transcript(state).at(-1)!.processActivity!.entries)
    .filter(item => item.kind === 'tools')
  expect(groups()).toMatchObject([{ key: 'read', secondary: [{ key: 'search' }] }])
  expect(groups()[0]?.closedBy).toBeUndefined()

  state.messages.push(commentary('next commentary', 2, 140))
  state.calls.push(tool('edit', 145), tool('verify', 146))
  expect(groups()).toMatchObject([
    { key: 'read', closedBy: 'next commentary', secondary: [{ key: 'search' }] },
    { key: 'edit', secondary: [{ key: 'verify' }] },
  ])
  expect(groups()[1]?.closedBy).toBeUndefined()

  state.messages[1] = { ...state.messages[1]!, text: 'The same commentary after another delta' }
  expect(groups()[0]?.closedBy).toBe('next commentary')
})

it('supplies a presentation avatar for assistant records returned by Harness', () => {
  const records = [
    { id: 'child-1', runId: 'root', task: 'Verify the result', name: 'Reviewer', title: 'Verify marker', state: 'completed' as const,
      createdAt: 100, startedAt: 120, endedAt: 330, collectedAt: 350 },
    { id: 'child-2', runId: 'root', task: 'Check the evidence', title: 'Evidence check', state: 'running' as const,
      createdAt: 110, startedAt: 130 },
  ]
  const [first, second] = timelineAssistants(records)
  expect(first).toMatchObject({ ...records[0], variant: roppoVariantFor(roppoAppearanceForId('child-1')), name: 'Reviewer' })
  expect(second).toMatchObject({ ...records[1], variant: roppoVariantFor(roppoAppearanceForId('child-2')), name: 'Evidence check' })
  expect(timelineAssistants(records.slice().reverse())).toEqual([second, first])
})

it('uses all saved appearances, preserves manual choices and keeps legacy assistants stable', () => {
  const row = {id:'named', agentName:'Nova', title:'', executionMode:'direct' as const, sequence:0, createdAt:1, updatedAt:1}
  for (const agentAppearance of roppoAppearances) {
    const profile = {...row, agentAppearance}
    expect(roppoSkinFor(bot(profile, undefined, undefined, row.id).variant)).toBe(agentAppearance)
    expect(bot(profile, undefined, 'blush').variant).toBe('blush')
    expect(roppoSkinFor(bot({...profile,agentAppearanceSynced:true}, undefined, 'blush').variant)).toBe(agentAppearance)
  }
  expect(bot(row, undefined, undefined).variant).toBe(bot(row, undefined, undefined, row.id).variant)
  expect(bot({...row, agentName:undefined}, undefined, undefined, row.id, 'iris').variant).toBe('iris')
})

it('shows the agent name separately from a checkpoint conversation title', () => {
  const row = {
    id: 'branch', title: 'Checkpoint branch', executionMode: 'direct' as const,
    sequence: 0, createdAt: 1, updatedAt: 1, preview: 'The last checkpoint reply',
    forkedFrom: { conversation: 'parent', point: 'checkpoint' },
  }
  expect(bot(row, undefined, undefined)).toMatchObject({
    name: 'roppo', conversationTitle: row.title, displayTitle: row.title, preview: row.preview, forkedFrom: row.forkedFrom,
  })
})

it('uses the named agent as the default label and displays an explicitly edited conversation title', () => {
  const row = {
    id: 'named', title: '请更新进度 · Slack 经理', agentName: 'Slack 经理',
    executionMode: 'direct' as const, sequence: 2, createdAt: 1, updatedAt: 2,
  }
  expect(bot(row, undefined, undefined)).toMatchObject({ name: 'Slack 经理', displayTitle: 'Slack 经理' })
  expect(bot({ ...row, title: '发布协作', titleEdited: true }, undefined, undefined))
    .toMatchObject({ name: 'Slack 经理', displayTitle: '发布协作' })
})

it('keeps the shared system access card transient and separate from model messages', () => {
  const card = { id: 'request', kind: 'documents' as const, runId: 'turn', count: 2, opened: false, expiresAt: 2000 }
  const snapshot = { conversation: { id: 'chat' }, messages: [], systemPermissions: [card] } as unknown as Snapshot
  expect(transcript(snapshot)).toEqual([{ id: 'system-permission:request', role: 'bot',
    systemPermission: { ...card, conversationId: 'chat' } }])
  delete snapshot.systemPermissions
  expect(transcript(snapshot)).toEqual([])
})
