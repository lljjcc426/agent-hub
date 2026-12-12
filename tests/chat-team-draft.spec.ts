import { expect, it, vi } from 'vitest'
import { readTeamFile, saveDraftTeam, savedDraftTeam, teamDraftError } from '../web/shared/team-template-draft.ts'

it('preserves team template source text and filename until the first chat message', async () => {
  const source='name: 研究团队\nroot:\n  instructions: |\n    逐条查证\n'
  const file=new File([source], 'research.yaml')
  expect(await readTeamFile(file)).toEqual({name:file.name,source})
})

it('checks the team import size in bytes and rejects empty drafts', async () => {
  const source='中'.repeat(42_666)+'ab'
  expect((await readTeamFile(new File([source], 'team.yml'))).source).toBe(source)
  await expect(readTeamFile(new File([source+'!'], 'team.yml'))).rejects.toThrow('team_template_too_large')
  await expect(readTeamFile(new File([' \n '], 'empty.json'))).rejects.toThrow('team_template_invalid')
  expect(teamDraftError('team_template_requires_new_chat',(_,zh)=>zh)).toContain('新会话')
  expect(teamDraftError('unrelated',(_,zh)=>zh)).toBeUndefined()
})

it('keeps templates scoped to the conversation in the existing draft storage', () => {
  const records = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => records.get(key),
    setItem: (key: string, value: string) => records.set(key,value),
  })
  try {
    const team = { name: 'team.yaml', source: 'name: Example' }
    saveDraftTeam('chat-1',team)
    expect(records.get('roppo.chat.draft.team.chat-1')).toBe(JSON.stringify(team))
    expect(savedDraftTeam('chat-1')).toEqual(team)
    expect(savedDraftTeam('chat-2')).toBeNull()
    saveDraftTeam('chat-1',null)
    expect(savedDraftTeam('chat-1')).toBeNull()
  } finally { vi.unstubAllGlobals() }
})
