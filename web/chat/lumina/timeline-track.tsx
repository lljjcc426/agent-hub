import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'

function overviewTrigger(target: EventTarget | null) {
  return target instanceof Element ? target.closest<HTMLElement>('[data-overview-title]') : null
}

export function TimelineTrack({ track, height, following, children }: {
  track: RefObject<HTMLDivElement | null>
  height: number
  following: boolean
  children: ReactNode
}) {
  const id = useId()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const card = useRef<HTMLDivElement>(null)
  const dismissTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const cancelDismiss = () => clearTimeout(dismissTimer.current)
  const dismissSoon = () => {
    cancelDismiss()
    dismissTimer.current = setTimeout(() => setAnchor(null), 160)
  }
  const open = (trigger: HTMLElement | null) => {
    if (!trigger) return
    cancelDismiss()
    setAnchor(trigger)
  }

  useEffect(() => () => clearTimeout(dismissTimer.current), [])
  useLayoutEffect(() => {
    if (anchor && !anchor.isConnected) setAnchor(null)
  }, [anchor, children])

  useLayoutEffect(() => {
    const layer = card.current
    const trackBounds = track.current?.getBoundingClientRect()
    if (!anchor || !layer || !trackBounds) return
    const bounds = anchor.getBoundingClientRect()
    const left = Math.max(bounds.left, trackBounds.left, 0)
    const right = Math.min(bounds.right, trackBounds.right, document.documentElement.clientWidth)
    if (!anchor.isConnected || right <= left) return

    layer.showPopover()
    const margin = 8
    const gap = 5
    const { offsetWidth, offsetHeight } = layer
    const viewportWidth = document.documentElement.clientWidth
    const viewportHeight = document.documentElement.clientHeight
    const below = bounds.bottom + gap
    const top = below + offsetHeight <= viewportHeight - margin ? below : bounds.top - gap - offsetHeight
    layer.style.left = Math.max(margin, Math.min(left, viewportWidth - offsetWidth - margin)) + 'px'
    layer.style.top = Math.max(margin, top) + 'px'
    anchor.setAttribute('aria-describedby', id)

    const dismiss = () => {
      clearTimeout(dismissTimer.current)
      setAnchor(null)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      dismiss()
    }
    window.addEventListener('keydown', escape, true)
    window.addEventListener('resize', dismiss)
    document.addEventListener('scroll', dismiss, true)
    return () => {
      anchor.removeAttribute('aria-describedby')
      layer.hidePopover()
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('resize', dismiss)
      document.removeEventListener('scroll', dismiss, true)
    }
  }, [anchor, id, track])

  return <div className="rp-branch__track" ref={track} style={{ height }} data-following={following || undefined}
    onMouseOver={event => {
      const trigger = overviewTrigger(event.target)
      if (trigger !== overviewTrigger(event.relatedTarget)) open(trigger)
    }}
    onMouseOut={event => {
      const trigger = overviewTrigger(event.target)
      if (trigger && trigger !== overviewTrigger(event.relatedTarget) && !trigger.matches(':focus-visible')) dismissSoon()
    }}
    onFocus={event => open(overviewTrigger(event.target))}
    onBlur={event => {
      if (overviewTrigger(event.target)) dismissSoon()
    }}>
    {children}
    <div className="rp-branch__overview" ref={card} id={id} popover="manual" role="tooltip"
      onMouseEnter={cancelDismiss} onMouseLeave={dismissSoon}>
      <strong>{anchor?.dataset.overviewTitle}</strong>
      {anchor?.dataset.overviewDetail && <p>{anchor.dataset.overviewDetail}</p>}
      <small>{anchor?.dataset.overviewMeta}</small>
    </div>
  </div>
}
