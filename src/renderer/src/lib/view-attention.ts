// Shared view attention state: whether someone is actively looking at this page.
// Desktop combines page visibility, main-process user presence, and window focus;
// web has no main process and relies on page visibility and window focus alone.

import {
  isPageHidden,
  isWindowUnfocused,
  subscribePageVisibility,
  subscribeWindowBlurred,
} from './page-visibility'

export type ViewAttention = 'active' | 'unfocused' | 'away' | 'hidden'

type Listener = (state: ViewAttention, previous: ViewAttention) => void

const WAKE_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const
const WAKE_CHECK_COOLDOWN_MS = 500

const listeners = new Set<Listener>()
let userPresent = true
let lastState: ViewAttention | null = null
let unsubVisibility: (() => void) | null = null
let unsubFocus: (() => void) | null = null

export function isUserPresent(): boolean {
  return userPresent
}

export function getViewAttention(): ViewAttention {
  if (isPageHidden()) return 'hidden'
  if (!userPresent) return 'away'
  if (isWindowUnfocused()) return 'unfocused'
  return 'active'
}

function notify(): void {
  const next = getViewAttention()
  const previous = lastState ?? next
  if (lastState === next) return
  lastState = next
  for (const listener of [...listeners]) {
    if (listeners.has(listener)) listener(next, previous)
  }
}

export function setUserPresent(present: boolean): void {
  if (userPresent === present) return
  userPresent = present
  notify()
}

function attach(): void {
  if (unsubVisibility !== null) return
  lastState = getViewAttention()
  unsubVisibility = subscribePageVisibility(notify)
  unsubFocus = subscribeWindowBlurred(notify)
}

function detachIfUnused(): void {
  if (listeners.size > 0) return
  unsubVisibility?.()
  unsubVisibility = null
  unsubFocus?.()
  unsubFocus = null
  lastState = null
}

/** Subscribes to transitions between active, unfocused, away, and hidden states. */
export function subscribeViewAttention(listener: Listener): () => void {
  listeners.add(listener)
  attach()
  return () => {
    listeners.delete(listener)
    detachIfUnused()
  }
}

/**
 * Mirrors main-process user presence into view attention. While marked away, passive input
 * listeners poke main to re-check OS idle state immediately instead of waiting for the next poll.
 */
export function followUserPresence(
  subscribe?: (listener: (present: boolean) => void) => () => void,
  check?: () => void,
): () => void {
  if (typeof subscribe !== 'function') {
    setUserPresent(true)
    return () => {}
  }
  let listeningInput = false
  let lastCheck = 0
  const onInput = (event: Event): void => {
    if (event.isTrusted === false || userPresent) return
    const now = Date.now()
    if (now - lastCheck < WAKE_CHECK_COOLDOWN_MS) return
    lastCheck = now
    check?.()
  }
  const syncInput = (present: boolean): void => {
    if (typeof window === 'undefined' || !check) return
    const want = !present
    if (want === listeningInput) return
    listeningInput = want
    for (const name of WAKE_EVENTS) {
      if (want) window.addEventListener(name, onInput, { passive: true, capture: true })
      else window.removeEventListener(name, onInput, { capture: true })
    }
  }
  const unsub = subscribe((present) => {
    setUserPresent(present)
    syncInput(present)
  })
  syncInput(userPresent)
  return () => {
    unsub()
    syncInput(true)
    setUserPresent(true)
  }
}
