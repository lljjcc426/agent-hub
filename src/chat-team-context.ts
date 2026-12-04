import { configuredContextWindow } from './backend-config.ts'
import type { SettingsVersion } from './settings.ts'
import type { ChatInputSize } from './chat-input.ts'
import type { Store } from './store.ts'
import type { UsageRecord } from './usage-ledger.ts'

interface ConfigurationReceipt {
  sent?: Record<string,unknown>
  revision?: number
  contextWindows?: Record<number,number|null>
}

function sessionCapacity(store: Store, usage: UsageRecord, attempt: number, backendId?: string) {
  const receipt = store.get<ConfigurationReceipt>('agent-configuration', usage.id)
  if (receipt?.contextWindows) return receipt.contextWindows[attempt] ?? null
  if (!receipt?.sent || receipt.revision == null || !backendId) return null
  // Older calls stored the sent model and settings revision, before limits were saved per attempt.
  if (Object.keys(usage.attempts ?? {}).some(key => Number(key) > attempt)) return null
  const settings = store.get<SettingsVersion>('settings-history', String(receipt.revision)) ?? store.get<SettingsVersion>('settings','current')
  if (settings?.revision !== receipt.revision) return null
  const backend = settings.config.backends?.[backendId] ?? (backendId === 'codex' ? {kind:'codex' as const} : undefined)
  return configuredContextWindow(receipt.sent, backend)
}

export function contextReading(store: Store, usage: UsageRecord | undefined, callBackend?: string, attempt?: number) {
  const attempts = Object.keys(usage?.attempts ?? {}).map(Number)
  const selected = attempt ?? (attempts.length ? Math.max(...attempts) : undefined)
  const steps = Object.entries(usage?.steps ?? {})
  const inAttempt = (key: string) => selected === undefined || key.startsWith(selected + ':')
  const last = steps.findLast(([key, step]) => inAttempt(key) && (step.inputTokens !== undefined || step.requestInputTokens !== undefined))
    ?? steps.findLast(([key]) => inAttempt(key))
  const readingAttempt = selected ?? (last ? parseInt(last[0],10) : undefined)
  return {
    inputTokens: last?.[1].inputTokens ?? last?.[1].requestInputTokens ?? null,
    cachedInputTokens: last?.[1].cachedInputTokens ?? null,
    capacity: last?.[1].contextWindowTokens ?? (usage && readingAttempt !== undefined
      ? sessionCapacity(store, usage, readingAttempt, usage.backend ?? callBackend) : null),
    reportedAt: last && usage?.latestReading?.key === last[0] ? usage.latestReading.at : null,
  }
}

/** Chat-call lineage is immutable. A later task reassignment must never move old readings across conversations. */
export function teamContext(store: Store, conversationId: string) {
  // Restrict by conversation first, then read only the newest call in each model session of each task.
  const rows = store.db.prepare(`WITH ranked AS (
    SELECT c.id, json_extract(c.body,'$.workerId') AS workerId, json_extract(c.body,'$.agentId') AS agentId, json_extract(c.body,'$.ticketId') AS ticketId,
      json_extract(c.body,'$.kind') AS role, json_extract(c.body,'$.model') AS model,
      json_extract(c.body,'$.backend') AS backend, json_extract(c.body,'$.startedAt') AS startedAt,
      json_extract(c.body,'$.state') AS state, json_extract(u.body,'$.sessionKey') AS sessionKey,
      row_number() OVER (PARTITION BY json_extract(c.body,'$.kind'),json_extract(c.body,'$.workerId'),
        json_extract(c.body,'$.ticketId'),json_extract(c.body,'$.agentId'),coalesce(json_extract(u.body,'$.sessionKey'),c.id)
        ORDER BY json_extract(c.body,'$.startedAt') DESC,c.rowid DESC) AS rank
    FROM records c LEFT JOIN records u ON u.kind='model-usage' AND u.id=c.id
    WHERE c.kind='chat-call' AND json_extract(c.body,'$.conversationId')=?
      AND json_extract(c.body,'$.kind') IN ('router','worker','subagent')
  ) SELECT r.*,u.body AS usage FROM ranked r LEFT JOIN records u ON u.kind='model-usage' AND u.id=r.id
    WHERE r.rank=1 ORDER BY r.startedAt DESC,r.id DESC`).all(conversationId)
  return rows.map(row => {
    const usage: UsageRecord | undefined = row.usage ? JSON.parse(String(row.usage)) : undefined
    const attempt = Object.keys(usage?.attempts ?? {}).map(Number).at(-1)
    const input = row.role === 'subagent' ? store.get<{ attempt: number; size: ChatInputSize }>('chat-context-input', String(row.id)) : undefined
    return {
      agentId: row.agentId ? String(row.agentId) : null,
      composition: input && input.attempt === attempt ? input.size : null,
      activity: String(row.id), workerId: row.role === 'worker' && row.workerId ? String(row.workerId) : null,
      role: String(row.role), ticketId: row.ticketId ? String(row.ticketId) : null,
      session: row.sessionKey ? String(row.sessionKey) : null,
      model: usage?.model ?? (row.model ? String(row.model) : null),
      backend: usage?.backend ?? (row.backend ? String(row.backend) : null),
      startedAt: Number(row.startedAt), state: String(row.state), ...contextReading(store, usage, row.backend ? String(row.backend) : undefined),
    }
  })
}
