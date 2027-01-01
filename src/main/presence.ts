// Whether the user is at this computer: its screen unlocked and input within the last two
// minutes. While they are, the app's own notifications tell them, and devices that want to hear
// only while the user is away wait until they leave.

import { app, powerMonitor, type BrowserWindow } from 'electron'
import { sendEvent } from './events'
import { liveContents } from './live-contents'
import { isFrontWindow } from './window'

/** Input within this long counts as being at the computer. */
const IDLE_SECONDS = 120
/** How often the idle time is read; leaving is noticed at most this late. */
const POLL_MS = 15_000

/**
 * Whether the user is at this computer and `window` is the one they look at, for a question only
 * they can answer. Behind another app's window it also asks for their attention.
 */
export function userAtWindow(window: BrowserWindow): boolean {
  if (powerMonitor.getSystemIdleState(IDLE_SECONDS) !== 'active' || !isFrontWindow(window)) {
    return false
  }
  if (!window.isFocused()) {
    if (process.platform === 'darwin') app.dock?.bounce('informational')
    else window.flashFrame(true)
  }
  return true
}

let currentPresent = true
let activeCheck: (() => void) | null = null

/** Latest user presence reported by `watchPresence` (true before the watcher starts). */
export function isUserPresent(): boolean {
  return currentPresent
}

/** Re-reads OS idle state immediately so returning from idle does not wait for the next poll. */
export function recheckPresence(): void {
  activeCheck?.()
}

/** Syncs current presence when `window` loads and re-checks OS idle state on focus. */
export function attachWindowPresence(window: BrowserWindow): void {
  liveContents(window)?.on('did-finish-load', () =>
    sendEvent(liveContents(window), 'app:presence', isUserPresent()),
  )
  window.on('focus', () => recheckPresence())
}

/** Calls `changed` with the first reading and each change; the returned function stops it. */
export function watchPresence(changed: (present: boolean) => void): () => void {
  let last: boolean | null = null
  const report = (present: boolean): void => {
    currentPresent = present
    if (present === last) return
    last = present
    changed(present)
  }
  const read = (): void => report(powerMonitor.getSystemIdleState(IDLE_SECONDS) === 'active')
  const away = (): void => report(false)
  activeCheck = read
  const timer = setInterval(read, POLL_MS)
  powerMonitor.on('lock-screen', away)
  powerMonitor.on('suspend', away)
  powerMonitor.on('unlock-screen', read)
  powerMonitor.on('resume', read)
  read()
  return () => {
    if (activeCheck === read) activeCheck = null
    clearInterval(timer)
    powerMonitor.off('lock-screen', away)
    powerMonitor.off('suspend', away)
    powerMonitor.off('unlock-screen', read)
    powerMonitor.off('resume', read)
  }
}
