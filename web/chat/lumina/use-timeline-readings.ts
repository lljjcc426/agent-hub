import { useEffect, useRef, useState } from 'react'
import type { ChatSessions } from '../../../src/chat.ts'

type Team = ReturnType<ChatSessions['teamContext']>

/** Coalesce usage revisions while the panel is visible. The conversation stream supplies the revisions. */
export function useTimelineReadings(load: ((signal: AbortSignal) => Promise<Team>) | undefined, revision?: string) {
  const [team, setTeam] = useState<Team>([])
  const refresh = useRef<() => void>(undefined)
  useEffect(() => {
    if (!load) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let loading = false
    let dirty = false
    const schedule = () => {
      if (!dirty || timer || loading || document.hidden || controller.signal.aborted) return
      timer = setTimeout(() => {
        timer = undefined
        if (document.hidden || controller.signal.aborted) return
        dirty = false
        loading = true
        void load(controller.signal).then(rows => {
          if (!controller.signal.aborted) setTeam(rows)
        }, () => {}).finally(() => {
          loading = false
          schedule()
        })
      }, 140)
    }
    refresh.current = () => { dirty = true; schedule() }
    document.addEventListener('visibilitychange', schedule)
    return () => {
      controller.abort()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', schedule)
      refresh.current = undefined
    }
  }, [load])
  useEffect(() => { refresh.current?.() }, [load, revision])
  return team
}
