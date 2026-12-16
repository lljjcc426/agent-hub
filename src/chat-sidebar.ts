import { inheritedCheckpointPreview, transcriptText } from './chat-checkpoints.ts'
import type { ChatConversation, ChatMessage } from './chat.ts'
import type { Runtime } from './runtime.ts'
import { isRuntimeRecoveryQuestion } from './business-decisions.ts'

export function sidebarPreviewText(text: string) {
  const chars = Array.from(text.replace(/\s+/gu, ' ').trim().slice(0, 360))
  return chars.length > 180 ? chars.slice(0, 179).join('') + '…' : chars.join('')
}

// Cache only projected, bounded text. Each caller still supplies the currently visible
// conversations. Never publish a value observed inside a transaction that may roll back.
const caches = new WeakMap<Runtime, Map<string, { stamp: string; preview: string }>>()

export function clearSidebarPreviews(host: Runtime, id?: string) {
  if (id) caches.get(host)?.delete(id)
  else caches.delete(host)
}

export function workspaceSidebarPreviews(host: Runtime, conversations: readonly ChatConversation[]) {
  // The transcript index gives direct access to the most recent entries of each
  // visible conversation, without loading its messages or calling the model.
  const latest = host.store.db.prepare(`SELECT id,body FROM records
    WHERE kind='chat-message' AND json_extract(body,'$.conversationId')=?
      AND id NOT GLOB 'card-preview:*' AND id NOT GLOB 'worker:failure:*'
      AND json_extract(body,'$.opening') IS NULL AND json_extract(body,'$.commentary') IS NULL
      AND json_extract(body,'$.workerPatchReceipt') IS NULL
      AND (length(trim(json_extract(body,'$.text')))>0 OR
        json_array_length(body,'$.attachments')>0 OR json_array_length(body,'$.deliveries')>0)
    ORDER BY json_extract(body,'$.sequence') DESC`)
  let cache = caches.get(host)
  if (!cache) caches.set(host, cache = new Map())
  const { store } = host
  const fence = store.historyFence.current().version
  return conversations.map(conversation => {
    const stamp = store.db.isTransaction ? undefined : conversation.owner + ':' + store.revisions.chat(conversation.id) + ':' + fence
    const saved = cache.get(conversation.id)
    const summary = { id: conversation.id, sequence: conversation.sequence, updatedAt: conversation.updatedAt }
    if (stamp && saved?.stamp === stamp) return { ...summary, preview: saved.preview }
    let preview = ''
    for (const row of latest.iterate(conversation.id)) {
      const id = String(row.id)
      const message: ChatMessage = JSON.parse(String(row.body))
      if (host.memory.cleanup.blocked('chat-message', id, message) ||
          (id.startsWith('worker:') && isRuntimeRecoveryQuestion(message.text))) continue
      preview = sidebarPreviewText(transcriptText(id,message.text)) ||
        sidebarPreviewText([...new Set([...(message.attachments ?? []), ...(message.deliveries ?? [])].map(file => file.name))].join(', '))
      if (preview) break
    }
    // Inherited previews may change when a different conversation is edited.
    if (!preview && conversation.fork) return { ...summary, preview: sidebarPreviewText(inheritedCheckpointPreview(host, conversation)) }
    if (stamp) {
      if (!saved && cache.size >= 512) cache.delete(cache.keys().next().value!)
      cache.set(conversation.id, { stamp, preview })
    }
    return { ...summary, preview }
  })
}
