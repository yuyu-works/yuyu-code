// An elapsed timer survives clock corrections, while wall time also counts a suspended machine.
export interface RelayDeadline {
  expiresAt: number
  monotonicUntil: number
}

export function relayDeadline(expiresAt: number, now = Date.now()): RelayDeadline {
  return { expiresAt, monotonicUntil: performance.now() + (expiresAt - now) }
}

export function relayRemaining(deadline: RelayDeadline, now = Date.now()): number {
  return Math.min(deadline.expiresAt - now, deadline.monotonicUntil - performance.now())
}
