import { afterEach, vi } from 'vitest'

// Keep the window's idle preloads at their usual pace, but cancel the next one before
// the window goes away. Only the preload chain should use this idle scheduler.
const preloads = new Set<number>()
function trackPreloads(load: () => void): void {
  const idle = Object.getOwnPropertyDescriptor(window, 'requestIdleCallback')
  window.requestIdleCallback = (next) => {
    const timer = window.setTimeout(() => {
      preloads.delete(timer)
      trackPreloads(() => next({ didTimeout: false, timeRemaining: () => 50 }))
    }, 50)
    preloads.add(timer)
    return timer
  }
  try {
    load()
  } finally {
    if (idle) Object.defineProperty(window, 'requestIdleCallback', idle)
    else Reflect.deleteProperty(window, 'requestIdleCallback')
  }
}
vi.mock(import('@renderer/components/lazy-part'), async (original) => {
  const parts = await original()
  return { ...parts, loadSoonParts: () => trackPreloads(parts.loadSoonParts) }
})
afterEach(() => {
  for (const timer of preloads) window.clearTimeout(timer)
  preloads.clear()
})
