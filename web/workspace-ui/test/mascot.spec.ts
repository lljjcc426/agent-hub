import { describe, expect, it } from 'vitest'
import { chatPersonalizationChange, defaultChatPreferences, roppoAppearances } from '../../../src/chat-personalization.ts'
import { roppoColors } from '../../../src/roppo-palette.ts'
import { gestures, gestureDuration, gesturePose } from '../src/components/roppo-gestures.ts'
import { activityPose, justCompleted } from '../src/live/mascot-state.ts'
import type { Call } from '../src/live/contracts.ts'

it('accepts the existing and new named colors in saved preferences', () => {
  const parse = (appearance: string) => chatPersonalizationChange.safeParse({
    action: 'save', revision: 0, preferences: { ...defaultChatPreferences, appearance },
  })
  expect(roppoAppearances.slice(0, 5)).toEqual(['classic', 'sage', 'blue', 'clay', 'stone'])
  expect(new Set(roppoAppearances).size).toBe(12)
  for (const color of roppoAppearances) {
    expect(roppoColors[color].every(Boolean)).toBe(true)
    expect(parse(color).success).toBe(true)
  }
  expect(parse('unknown').success).toBe(false)
})

describe('Roppo interactions', () => {
  it.each(gestures)('%s returns to rest with finite, bounded poses', gesture => {
    const duration = gestureDuration[gesture]
    const start = gesturePose(gesture, 0)
    const end = gesturePose(gesture, duration)
    for (const [key, value] of Object.entries(start)) {
      const final = end[key as keyof typeof end]
      if (typeof value === 'number' && typeof final === 'number') {
        expect(key === 'yaw' ? final % 360 : final).toBeCloseTo(value)
      } else expect(final).toBe(value)
    }
    for (let frame = 0; frame < 100; frame++) {
      const pose = gesturePose(gesture, duration * frame / 100)
      expect(Object.values(pose).every(v => typeof v === 'boolean' || Number.isFinite(v))).toBe(true)
      expect(Math.abs(pose.stretch)).toBeLessThan(0.2)
      expect(pose.y).toBeGreaterThanOrEqual(-14)
    }
  })

  it('preserves the first three interactions and coordinates the eyes, hands and accents', () => {
    expect(gestures.slice(0, 3)).toEqual(['wave', 'bounce', 'spin'])
    expect(gesturePose('wink', 0.41)).toMatchObject({ wink: 1, accent: 1, lid: 1 })
    expect(gesturePose('heart', 0.55)).toMatchObject({ arms: 1, accent: 1, happy: true })
    const peek = gesturePose('peek', 0.77)
    expect(peek.rightY).toBeGreaterThan(peek.leftY)
  })
})

describe('active assistant', () => {
  const run = { id: 'now', state: 'running', createdAt: 0 }
  const tool: Call = { runId: 'now', kind: 'tool', name: 'direct_read', state: 'running', startedAt: 2, id: 'read' }
  const view = { run, calls: [tool], approvals: [], harnessCards: [] }

  it('shows only the newest active foreground tool of this turn', () => {
    const next = { ...tool, name: 'direct_search', id: 'new', startedAt: 3 }
    const pose = (call: Call) => activityPose({ ...view, calls: [call, tool] }, true, false)
    expect(pose(next)).toBe('searching')
    expect(pose({ ...next, runId: 'other' })).toBe('reading')
    expect(pose({ ...next, foregroundEndedAt: 4 })).toBe('reading')
    expect(pose({ ...next, state: 'completed' })).toBe('reading')
    expect(pose({ ...next, name: 'workspace_shell' })).toBe('coding')
    expect(pose({ ...next, name: 'connector_tool_call', trace: { kind: 'website' } })).toBe('searching')
    expect(pose({ ...next, name: 'other' })).toBe('working')
    expect(activityPose({ ...view, calls: [] }, true, false)).toBe('thinking')
    expect(activityPose({ ...view, pendingCards: [{ kind: 'approval' }] }, true, false)).toBe('waiting')
    expect(activityPose(view, false, true)).toBe('listening')
    expect(activityPose(view, false, false)).toBe('idle')
  })

  it('celebrates only an observed successful transition in the same conversation and turn', () => {
    const live = { chat: 'here', id: 'now', state: 'running' }
    const done = { ...live, state: 'completed' }
    expect(justCompleted(live, done)).toBe(true)
    expect(justCompleted(undefined, done)).toBe(false)
    expect(justCompleted(done, done)).toBe(false)
    expect(justCompleted({ ...live, chat: 'other' }, done)).toBe(false)
    expect(justCompleted({ ...live, id: 'then' }, done)).toBe(false)
    expect(justCompleted({ ...live, state: 'cancel_requested' }, done)).toBe(false)
    for (const state of ['failed', 'cancelled', 'waiting', 'paused', 'blocked']) {
      expect(justCompleted(live, { ...done, state })).toBe(false)
    }
  })
})
