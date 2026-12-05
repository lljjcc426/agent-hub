import { useEffect, useLayoutEffect, useRef, useState } from 'react'

export const timelineWindowMs = 24_000
const windowStart = (time: number) => Math.floor(time / timelineWindowMs) * timelineWindowMs

export function useTimelineViewport(follow: boolean, width: number, keepPosition: boolean) {
  const ruler = useRef<HTMLDivElement>(null)
  const world = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const [epoch, setEpoch] = useState(() => windowStart(Date.now()))
  const lastPaint = useRef<number | undefined>(undefined)
  const windowed = follow || (keepPosition && lastPaint.current !== undefined)

  useLayoutEffect(() => {
    const elements = [ruler.current, world.current]
    const position = (time?: number) => {
      const offset = time === undefined ? undefined : width - 7 - (time - epoch + timelineWindowMs) * width / timelineWindowMs
      for (const element of elements) if (element) element.style.transform = offset === undefined ? '' : `translateX(${offset}px)`
    }
    if (!windowed || !width) {
      position()
      return
    }
    if (!follow) {
      position(lastPaint.current)
      return
    }
    let frame = 0
    let requested = epoch
    const anchor = Date.now() - performance.now()
    const paint = (stamp: number) => {
      const now = anchor + stamp
      const next = windowStart(now)
      if (next !== requested) { requested = next; setEpoch(next) }
      position(now)
      lastPaint.current = now
      if (!document.hidden) frame = requestAnimationFrame(paint)
    }
    const visibility = () => {
      cancelAnimationFrame(frame)
      if (!document.hidden) paint(performance.now())
    }
    visibility()
    document.addEventListener('visibilitychange', visibility)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [follow, windowed, width, epoch])
  return { ruler, world, track, epoch, windowed }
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
