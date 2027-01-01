import { DisplaySleep } from '@renderer/features/remote-desktop/display-sleep'
import {
  awaitingUnlockPicture,
  closeDecoder,
  displayUnavailable,
  waitingForPicture,
  type ManagedSession,
} from './remote-desktop-session-model'

export function clearPing(entry: ManagedSession): void {
  if (entry.pingTimer !== null) clearInterval(entry.pingTimer)
  entry.pingTimer = null
}

const RTT_PING_INTERVAL_MS = 2_000

export function startPingLoop(entry: ManagedSession, now: () => number): void {
  clearPing(entry)
  if (!entry.binary) return
  const binary = entry.binary
  const sendPing = (): void => {
    binary.send({
      type: 'session.ping',
      id: entry.pingSeq++,
      sentAtMs: now(),
    })
  }
  sendPing()
  entry.pingTimer = setInterval(sendPing, RTT_PING_INTERVAL_MS)
}

export function clearConnectTimer(entry: ManagedSession): void {
  if (entry.connectTimer !== null) clearTimeout(entry.connectTimer)
  entry.connectTimer = null
}

export function clearPictureRetry(entry: ManagedSession): void {
  clearTimeout(entry.retryPicture)
  entry.retryPicture = undefined
}

export function clearWatchdogs(entry: ManagedSession): void {
  clearPictureRetry(entry)
  for (const timer of entry.watchdogTimers) clearTimeout(timer)
  entry.watchdogTimers = []
}

export function clearIdleTimer(entry: ManagedSession): void {
  if (entry.idleTimer !== null) {
    clearTimeout(entry.idleTimer)
    entry.idleTimer = null
  }
}

// A dial can show several viewers. Ready and its notices can precede the live phase.
export function trackPictureViewer(
  entry: ManagedSession,
  commit: (entry: ManagedSession, patch: Partial<ManagedSession['snapshot']>) => void,
): (id?: string) => void {
  let current: string | undefined
  const reset = () => {
    entry.sleep = new DisplaySleep()
    entry.afterSeq = entry.drawnSeq = undefined
  }
  reset()
  return (id) => {
    if (!id || id === current) return
    const previous = current
    current = id
    if (!previous) return

    reset()
    const { hasFirstFrame, locked, notice } = entry.snapshot
    // An old frame still decoding would take the only slot from the new line's first.
    entry.jpeg = null
    if (hasFirstFrame && !locked) return
    clearWatchdogs(entry)
    closeDecoder(entry)
    entry.lastKeyframeReqAt = -Infinity
    if (locked) entry.sink?.cover?.()
    commit(entry, {
      locked: null,
      hasFirstFrame: false,
      ...(notice?.code === 'display_asleep' ? { notice: null } : {}),
    })
  }
}

const FIRST_FRAME_TIMEOUT_MS = 15_000

export function watchFirstFrame(entry: ManagedSession, retry: () => void, fail: () => void): void {
  clearWatchdogs(entry)
  const epoch = entry.connectEpoch
  const trigger = () => {
    if (entry.connectEpoch === epoch && !entry.snapshot.hasFirstFrame) retry()
  }
  const timeout = (): void => {
    if (entry.connectEpoch !== epoch || !waitingForPicture(entry)) return
    // A new canvas or display can need another lock picture. Only unlock starts the deadline.
    if (entry.snapshot.locked && !awaitingUnlockPicture(entry)) return
    if (displayUnavailable(entry)) {
      entry.watchdogTimers = [setTimeout(timeout, FIRST_FRAME_TIMEOUT_MS)]
      return
    }
    fail()
  }
  entry.watchdogTimers = [
    setTimeout(trigger, 1_500),
    setTimeout(trigger, 4_000),
    setTimeout(timeout, FIRST_FRAME_TIMEOUT_MS),
  ]
}
