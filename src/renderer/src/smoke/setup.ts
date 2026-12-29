// The render smoke tests' page: a `window.kettu` whose requests never answer, so every view
// mounts with what the stores hold and shows its loading state for anything it asks main or a
// host for. These tests prove that each view mounts, not what it shows, and no made-up answer can
// leak into a view's state and fail it in a way a real answer never would.

import { configure } from '@testing-library/react'
import { afterEach, vi } from 'vitest'

type Namespace = ((...args: unknown[]) => unknown) & Record<PropertyKey, unknown>

const pending = new Promise<never>(() => {})

/** What a call returns: a request that stays pending, and an unsubscribe for a listener. */
function answer(): unknown {
  return Object.assign((): void => {}, {
    then: pending.then.bind(pending),
    catch: pending.catch.bind(pending),
    finally: pending.finally.bind(pending),
  })
}

/** A namespace of the API: every member is another one, and calling one makes a request. */
function namespace(): Namespace {
  const members = new Map<PropertyKey, Namespace>()
  return new Proxy((() => answer()) as Namespace, {
    get(_target, key) {
      // Not a promise itself, or awaiting the namespace would call `then`.
      if (key === 'then' || typeof key === 'symbol') return undefined
      let member = members.get(key)
      if (!member) members.set(key, (member = namespace()))
      return member
    },
  })
}

// Optional flags of the API mark the web clients; left undefined, the page is the desktop app's.
const kettu = new Proxy(
  {
    platform: 'darwin',
    client: 'desktop',
    systemLocale: 'en',
    hostPlatform: () => 'darwin',
    hosted: undefined,
    relayPage: undefined,
    clientVersion: undefined,
    webLock: undefined,
    // yuyu: read before any view mounts, to name this Mac's own permissions.
    macVersion: undefined,
  } as Record<PropertyKey, unknown>,
  {
    get(known, key) {
      if (key in known) return known[key]
      if (key === 'then' || typeof key === 'symbol') return undefined
      return namespace()
    },
  },
)

Object.defineProperty(window, 'kettu', { value: kettu, configurable: true })

// What happy-dom leaves out and the views call while mounting.
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {}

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

// `waitFor` and the `findBy` queries wait as long as the other tests' waits do.
configure({ asyncUtilTimeout: 10_000 })
