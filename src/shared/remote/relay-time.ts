import type { NodeToken } from './relay'

// An elapsed timer survives clock corrections, while wall time also counts a suspended machine.
export interface RelayDeadline {
  expiresAt: number
  localExpiresAt?: number
  monotonicUntil: number
}

export function relayDeadline(expiresAt: number, now = Date.now()): RelayDeadline {
  return { expiresAt, monotonicUntil: performance.now() + (expiresAt - now) }
}

/** Remember a rollback so any subsequent sleep counts from the corrected wall clock. */
export function relayRemaining(
  deadline: RelayDeadline | NodeToken,
  now = Date.now(),
  tick = performance.now(),
): number {
  const until = deadline.localExpiresAt ?? deadline.expiresAt
  if (deadline.monotonicUntil === undefined) return until - now
  const left = deadline.monotonicUntil - tick
  deadline.localExpiresAt = Math.min(until, now + Math.ceil(left))
  return Math.min(deadline.localExpiresAt - now, left)
}
