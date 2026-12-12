import { afterEach, expect, it, vi } from 'vitest'
import { visibleEvents } from '../src/live/api.ts'

afterEach(() => vi.unstubAllGlobals())

it('releases background connections and resumes each subscription once on tab and history restores', () => {
  const page = Object.assign(new EventTarget(), { visibilityState: 'hidden' })
  const lifecycle = new EventTarget()
  vi.stubGlobal('document', page)
  vi.stubGlobal('window', lifecycle)
  vi.stubGlobal('EventSource', class extends EventTarget {
    close = vi.fn()
    constructor(readonly url: string) { super() }
  })

  const subscriptions: EventSource[] = []
  const refresh = vi.fn()
  const unsubscribe = visibleEvents('/events', stream => {
    subscriptions.push(stream)
    stream.addEventListener('open', refresh)
  })
  function visibility(state: string) {
    page.visibilityState = state
    page.dispatchEvent(new Event('visibilitychange'))
  }
  lifecycle.dispatchEvent(new Event('pageshow'))
  expect(subscriptions).toHaveLength(0)
  visibility('visible')
  lifecycle.dispatchEvent(new Event('pageshow'))
  expect(subscriptions).toHaveLength(1)
  subscriptions[0].dispatchEvent(new Event('open'))
  visibility('hidden')
  expect(subscriptions[0].close).toHaveBeenCalledOnce()
  visibility('visible')
  expect(subscriptions).toHaveLength(2)
  subscriptions[1].dispatchEvent(new Event('open'))
  expect(refresh).toHaveBeenCalledTimes(2)
  lifecycle.dispatchEvent(new Event('pagehide'))
  expect(subscriptions[1].close).toHaveBeenCalledOnce()
  lifecycle.dispatchEvent(new Event('pageshow'))
  expect(subscriptions).toHaveLength(3)
  unsubscribe()
  expect(subscriptions[2].close).toHaveBeenCalledOnce()
  visibility('hidden')
  visibility('visible')
  lifecycle.dispatchEvent(new Event('pageshow'))
  expect(subscriptions).toHaveLength(3)
})
