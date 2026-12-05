import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

export const timelineWindowMs = 24_000
const windowStart = (time: number) => Math.floor(time / timelineWindowMs) * timelineWindowMs

export function useTimelineViewport({ canFollow, overview, running, width, earliest, latest }: {
  canFollow: boolean
  overview: boolean
  running: boolean
  width: number
  earliest: number
  latest: number
}) {
  const ruler = useRef<HTMLDivElement>(null)
  const world = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const [epoch, setEpoch] = useState(() => windowStart(canFollow ? Date.now() : latest))
  const [paused, setPaused] = useState(false)
  const cursor = useRef<number | undefined>(undefined)
  const requestedEpoch = useRef(epoch)
  const frame = useRef(0)
  const bounds = useRef({ earliest, latest, running })
  bounds.current = { earliest, latest, running }
  const follow = canFollow && !paused && !overview

  const position = useCallback((time?: number) => {
    const offset = time === undefined ? undefined : (epoch - time) * width / timelineWindowMs - 7
    for (const element of [ruler.current, world.current]) {
      if (element) element.style.transform = offset === undefined ? '' : `translateX(${offset}px)`
    }
  }, [epoch, width])

  const move = useCallback((time: number) => {
    cursor.current = time
    position(time)
    const next = windowStart(time)
    if (next !== requestedEpoch.current) {
      requestedEpoch.current = next
      setEpoch(next)
    }
  }, [position])

  const pause = useCallback(() => {
    cancelAnimationFrame(frame.current)
    setPaused(true)
  }, [])

  const resume = useCallback(() => setPaused(false), [])

  const panBy = useCallback((pixels: number) => {
    if (overview || !width) return false
    const range = bounds.current
    const end = Math.max(range.latest, range.running ? Date.now() : 0)
    // Keep the first and last activity reachable, with some room around the edges.
    const min = Math.max(range.earliest, Math.min(end - timelineWindowMs * .18, range.earliest + timelineWindowMs * .75))
    const max = end + timelineWindowMs * .2
    const from = cursor.current ?? end
    const to = Math.max(min, Math.min(max, from + pixels * timelineWindowMs / width))
    if (to === from || (to - from) * pixels <= 0) return false
    if (!paused) pause()
    move(to)
    return true
  }, [overview, width, paused, pause, move])

  useLayoutEffect(() => {
    if (overview || !width) {
      position()
      return
    }
    if (!follow) {
      move(cursor.current ?? bounds.current.latest)
      return
    }
    const anchor = Date.now() - performance.now()
    const paint = (stamp: number) => {
      move(anchor + stamp)
      if (!document.hidden) frame.current = requestAnimationFrame(paint)
    }
    const visibility = () => {
      cancelAnimationFrame(frame.current)
      if (!document.hidden) paint(performance.now())
    }
    visibility()
    document.addEventListener('visibilitychange', visibility)
    return () => {
      cancelAnimationFrame(frame.current)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [follow, overview, width, position, move])

  // With reduced motion, advance only when fresh activity arrives.
  useLayoutEffect(() => {
    if (running && !canFollow && !paused && !overview && width && latest > (cursor.current ?? -Infinity)) {
      move(latest)
    }
  }, [running, canFollow, paused, overview, width, latest, move])

  return { ruler, world, track, epoch, follow, pause, resume, panBy }
}

export function useTimelineMotion() {
  const read = () => !matchMedia('(prefers-reduced-motion: reduce)').matches &&
    document.documentElement.dataset.appearanceMotion !== 'on'
  const [enabled, setEnabled] = useState(read)
  useEffect(() => {
    const query = matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => setEnabled(read())
    const observer = new MutationObserver(update)
    query.addEventListener('change', update)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-appearance-motion'] })
    return () => { query.removeEventListener('change', update); observer.disconnect() }
  }, [])
  return enabled
}
