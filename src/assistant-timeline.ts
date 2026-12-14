import type { PeerLetter } from '#roppo-harness'

export interface AssistantPeerEvent {
  id: string
  sequence: number
  sourceActivation: string
  senderName?: string
  to: string
  targetActivation?: string
  recipientName?: string
  sentAt?: number
  deliveredAt?: number
  kind: 'question' | 'reply' | 'message'
  state: PeerLetter['state']
}

export type AssistantStage = { id: string; at: number } & ({ title: string; blocked?: true } | { activity: AssistantActivity })

const activities = {
  direct_list: 'list', direct_search: 'search', direct_read: 'read', view_image: 'read',
  file_patch: 'edit', direct_propose: 'edit', workspace_shell: 'command',
  direct_connector_read: 'connector', connector_tool_call: 'connector', web_search: 'search', web_read: 'read',
} as const
export type AssistantActivity = typeof activities[keyof typeof activities]

export function assistantActivity(tool: string): AssistantActivity | undefined {
  return Object.hasOwn(activities, tool) ? activities[tool as keyof typeof activities] : undefined
}

export function shortAssistantTitle(text: string, limit = 36) {
  const line = text.replace(/\s+/gu, ' ').trim().split(/[。！？!?；;\n]/u, 1)[0] ?? ''
  const chars = [...line]
  if (chars.length <= limit) return line
  const prefix = chars.slice(0, limit - 1).join('')
  const word = prefix.lastIndexOf(' ')
  return (word >= limit / 2 ? prefix.slice(0, word) : prefix) + '…'
}
