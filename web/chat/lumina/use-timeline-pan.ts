import { useEffect, useRef, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'

type Gesture = { id: number; x: number; y: number; active: boolean }

export function useTimelinePan(
  track: RefObject<HTMLDivElement | null>,
  panBy: (pixels: number) => boolean,
  dismiss: () => void,
  enabled: boolean,
) {
  const gesture = useRef<Gesture | null>(null)

  useEffect(() => {
    const element = track.current
    if (!element || !enabled) return
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) return
      const horizontal = event.shiftKey && !event.deltaX ? event.deltaY
        : Math.abs(event.deltaX) >= Math.abs(event.deltaY) ? event.deltaX : 0
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientWidth : 1
      if (horizontal && panBy(horizontal * unit)) {
        if (event.cancelable) event.preventDefault()
        dismiss()
      }
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  }, [track, panBy, dismiss, enabled])

  const end = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerId !== gesture.current?.id) return
    gesture.current = null
    delete event.currentTarget.dataset.dragging
  }

  return {
    onPointerDown(event: PointerEvent<HTMLDivElement>) {
      if (!enabled || !event.isPrimary || event.button !== 0) return
      if (event.target instanceof Element && event.target.closest('[role="tooltip"]')) return
      gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, active: false }
    },
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      const drag = gesture.current
      if (!drag || drag.id !== event.pointerId) return
      const dx = event.clientX - drag.x
      if (!drag.active) {
        if (Math.abs(dx) < 5 || Math.abs(dx) < Math.abs(event.clientY - drag.y)) return
        drag.active = true
        const element = event.currentTarget
        element.setPointerCapture(event.pointerId)
        element.dataset.dragging = ''
        dismiss()
      }
      drag.x = event.clientX
      panBy(-dx)
    },
    onPointerLeave(event: PointerEvent<HTMLDivElement>) {
      if (!gesture.current?.active) end(event)
    },
    onPointerUp: end,
    onPointerCancel: end,
    onLostPointerCapture(event: PointerEvent<HTMLDivElement>) {
      // A touch can transfer implicit capture from a task bar to the track.
      if (event.target === event.currentTarget) end(event)
    },
    onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
      const direction = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
      if (direction && enabled && panBy(direction * 48)) {
        event.preventDefault()
        dismiss()
      }
    },
  }
}
