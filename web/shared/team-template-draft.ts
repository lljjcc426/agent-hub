export type TeamDraft = { name: string; source: string }

export const teamDraftKey = (id: string | null) => 'roppo.chat.draft.team.' + (id ?? 'new')

export function savedDraftTeam(id: string | null): TeamDraft | null {
  try {
    const value = JSON.parse(localStorage.getItem(teamDraftKey(id)) ?? 'null')
    return typeof value?.source === 'string' && typeof value.name === 'string' ? value : null
  } catch { return null }
}

export function saveDraftTeam(id: string | null, team: TeamDraft | null) {
  try { localStorage.setItem(teamDraftKey(id), JSON.stringify(team)) }
  catch { /* The active workspace can hold the draft in memory. */ }
}

// Keep validation of the recursive definition in the host. No YAML parser is
// needed in the Chat bundle and no template is uploaded until the user sends.
export async function readTeamFile(file: File): Promise<TeamDraft> {
  if (file.size > 128_000) throw Error('team_template_too_large')
  const source = await file.text()
  if (!source.trim()) throw Error('team_template_invalid')
  return { name: file.name, source }
}

export function teamDraftError(code: string | undefined, L: (en:string, zh:string) => string) {
  switch (code) {
    case 'team_template_too_large': return L('Choose a team template up to 128 KB.', '请选择不超过 128 KB 的团队模板。')
    case 'team_template_invalid': return L('Check the team definition and its initial task lists, then choose the YAML or JSON file again.', '请检查团队配置和初始任务清单，重新选择 YAML 或 JSON 文件。')
    case 'team_template_requires_new_chat': return L('Load a team template in a new chat, before the first message.', '请在新会话的第一条消息中加载团队模板。')
    case 'team_template_requires_direct': return L('Load a team template in a normal chat outside plan mode.', '请在普通会话中关闭「先规划」，再加载团队模板。')
    case 'team_template_unreadable': return L('Could not read the team template. Choose the file again.', '无法读取团队模板，请重新选择文件。')
  }
}
