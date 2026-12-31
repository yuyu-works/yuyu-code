import { REMOTE_DESKTOP_PICTURELESS_NOTICES } from '@shared/remote-desktop'
import type { ManagedSession } from './remote-desktop-session-model'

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

const FIRST_FRAME_TIMEOUT_MS = 15_000

export function watchFirstFrame(entry: ManagedSession, retry: () => void, fail: () => void): void {
  clearWatchdogs(entry)
  const epoch = entry.connectEpoch
  const trigger = () => {
    if (entry.connectEpoch === epoch && !entry.snapshot.hasFirstFrame) retry()
  }
  const timeout = (): void => {
    if (entry.connectEpoch !== epoch) return
    const { phase, hasFirstFrame, attached, notice, locked } = entry.snapshot
    if (phase !== 'live' || hasFirstFrame || !attached || entry.documentHidden || locked) return
    if (notice && REMOTE_DESKTOP_PICTURELESS_NOTICES.has(notice.code) && !entry.sleep.waking) {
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
