import type { ManagedSession } from './remote-desktop-session-model'

export function clearPing(entry: ManagedSession): void {
  if (entry.pingTimer !== null) clearInterval(entry.pingTimer)
  entry.pingTimer = null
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
