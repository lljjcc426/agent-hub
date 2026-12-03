import { useEffect, useMemo, useState } from 'react'
import type { ChatSessions } from '../../src/chat.ts'
import { lastRead, rememberRead } from './last-read.ts'

type Usage = ReturnType<ChatSessions['contextUsage']>
type LoadUsage = (id: string, signal: AbortSignal) => Promise<Usage>
const readings = 'roppo.chat.context-usage'

function measured(data?: Usage): data is Usage {
  return !!data && (data.inputTokens != null || data.capacity != null || !!data.composition || !!data.budget)
}

function previous(data?: Usage): Usage | undefined {
  return measured(data) ? {...data, previous: true} : undefined
}

export function useCurrentContext(conversationId: string | null, turnId: string | undefined,
  model: string | undefined, backend: string | undefined, callId: string | undefined,
  usageRevision: number | undefined, watch: boolean, load: LoadUsage, refresh = 0): CurrentContext {
  const revision = JSON.stringify([turnId, backend, model, callId, usageRevision])
  const saved = useMemo(() => conversationId ? lastRead<Usage>(readings, conversationId) : undefined, [conversationId])
  const [snapshot, setSnapshot] = useState<{ id: string; revision: string; data?: Usage; failed?: boolean }>()
  useEffect(() => {
    if (!conversationId) return
    const id = conversationId
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function read() {
      let refreshIn = watch ? 4000 : 0
      try {
        const data = await load(id, controller.signal)
        if (controller.signal.aborted) return
        if (measured(data)) {
          // Preserve aggregate counts across reloads. File names come from the live detail response.
          rememberRead(readings, id, {...data, composition: data.composition ? {...data.composition, files: []} : null})
          setSnapshot({ id, revision, data })
        } else {
          setSnapshot(last => ({ id, revision, data: previous(last?.id === id ? last.data : undefined) ?? previous(saved) ?? data }))
        }
      } catch {
        if (controller.signal.aborted) return
        setSnapshot(last => ({id, revision, failed: true,
          data: previous(last?.id === id ? last.data : undefined) ?? previous(saved)}))
        refreshIn = 8000
      }
      if (refreshIn && !controller.signal.aborted) timer = setTimeout(read, refreshIn)
    }
    void read()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [revision, conversationId, watch, load, refresh, saved])
  if (!conversationId) return { empty: true }
  if (snapshot?.id !== conversationId) return {data: previous(saved)}
  return snapshot.revision !== revision && measured(snapshot.data)
    ? { ...snapshot, data: previous(snapshot.data) } : snapshot
}

export type CurrentContext = { data?: Usage; failed?: boolean; empty?: boolean }
