import type { NodeToken, NodeTokens } from './relay'

/** An independent set of ordinary grants. Remote Desktop never uses these. */
export interface RelayGrant {
  token: string | null
  nodeTokens?: NodeTokens
  deadline: RelayDeadline
}

// An elapsed timer survives clock corrections, while wall time also counts a suspended machine.
export interface RelayDeadline {
  expiresAt: number
  validUntil?: number
  localExpiresAt?: number
  monotonicUntil: number
}

/** Validate in the clock of the response, before translating to local time. */
export function relayValidity(value: unknown, expiresAt: number, now: number): number | undefined {
  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= expiresAt &&
    value <= now + 86_400_000
    ? value
    : undefined
}

export function relayDeadline(
  expiresAt: number,
  now = Date.now(),
  validUntil?: number,
  tick = performance.now(),
): RelayDeadline {
  const until = relayValidity(validUntil, expiresAt, now)
  return {
    expiresAt,
    monotonicUntil: tick + (expiresAt - now),
    ...(until !== undefined ? { validUntil: until } : {}),
  }
}

/** Anchor each node to the same tick as the main token without changing its signed timestamps. */
export function timedNodeTokens(nodes: NodeTokens, now: number, tick: number): NodeTokens {
  return Object.fromEntries(
    Object.entries(nodes).map(([id, node]) => {
      const remaining = (node.localExpiresAt ?? node.expiresAt) - now
      return [id, { ...node, monotonicUntil: tick + remaining }]
    }),
  )
}

/** Remember both a rollback and elapsed sleep, even when the other clock later falls behind. */
export function relayRemaining(
  deadline: RelayDeadline | NodeToken,
  now = Date.now(),
  tick = performance.now(),
): number {
  const until = deadline.localExpiresAt ?? deadline.expiresAt
  if (deadline.monotonicUntil === undefined) return until - now
  const left = deadline.monotonicUntil - tick
  deadline.localExpiresAt = Math.min(until, now + Math.ceil(left))
  deadline.monotonicUntil = Math.min(deadline.monotonicUntil, tick + (until - now))
  return Math.min(deadline.localExpiresAt - now, left)
}

/** The hard cutoff follows the same clock corrections as the renewal time. */
export function relayValidRemaining(
  deadline: RelayDeadline | NodeToken,
  now = Date.now(),
  tick = performance.now(),
): number {
  const left = relayRemaining(deadline, now, tick)
  const { expiresAt, validUntil } = deadline
  const until = relayValidity(
    validUntil,
    expiresAt,
    now + expiresAt - (deadline.localExpiresAt ?? expiresAt),
  )
  return left + ((until ?? expiresAt) - expiresAt)
}
