import { ALREADY_ANSWERED } from './agent-host'
import { portErrorCode } from './port-rpc'

export const OVERVIEW_ACTION_WINDOW_MS = 8_000

export type OverviewAnswerHint = 'allowed' | 'denied'

export type OverviewSettledKind = 'allowed' | 'denied' | 'answered'

/**
 * Outcome of our own answer attempt for an Overview blocking item:
 * - `pending`: RPC sent from this window, awaiting its reply.
 * - `succeeded`: RPC succeeded, so this window owns the answer even when the settled record names a device.
 * - `answered_elsewhere`: RPC failed with `ALREADY_ANSWERED` (`answeredBy(error) !== undefined`).
 * - `failed`: RPC failed for another reason (network, conflict, validation, etc.).
 */
export type OverviewAnswerResolution = 'pending' | 'succeeded' | 'answered_elsewhere' | 'failed'

export interface OverviewPendingAnswer<T = unknown> {
  readonly key: string
  readonly attemptId: number
  readonly item: T
  /** Timestamp when the answer attempt started (bounds waiting for a missing RPC reply). */
  readonly startedAt: number
  /** Timestamp when our RPC succeeded while the item was still listed (bounds waiting for list removal). */
  readonly resolvedAt: number | null
  readonly resolution: OverviewAnswerResolution
  readonly leftList: boolean
}

export type OverviewAnswerStep<T = unknown> =
  | { readonly action: 'none'; readonly next: null }
  | {
      readonly action: 'wait'
      readonly next: OverviewPendingAnswer<T>
      /** Milliseconds until `ACTION_WINDOW_MS` expires when waiting after the item left the list. */
      readonly timeoutMs: number | null
    }
  | {
      readonly action: 'settle'
      readonly item: T
      readonly reason: 'succeeded' | 'timeout'
      readonly next: null
    }
  | {
      readonly action: 'discard'
      readonly reason: 'answered_elsewhere' | 'failed' | 'expired'
      readonly next: null
    }

/**
 * Classifies a failed answer RPC error: `ALREADY_ANSWERED` (`not_found` + `data.reason`) means
 * another window or device answered first; every other failure leaves the request unhandled here.
 */
export function classifyOverviewAnswerError(error: unknown): 'answered_elsewhere' | 'failed' {
  if (portErrorCode(error) !== 'not_found') return 'failed'
  const data = (error as { data?: { reason?: unknown } } | null | undefined)?.data
  return data?.reason === ALREADY_ANSWERED ? 'answered_elsewhere' : 'failed'
}

/** Starts tracking an answer request initiated from Overview for one blocking item. */
export function startOverviewAnswer<T>(params: {
  key: string
  attemptId: number
  item: T
  now: number
}): OverviewPendingAnswer<T> {
  return {
    key: params.key,
    attemptId: params.attemptId,
    item: params.item,
    startedAt: params.now,
    resolvedAt: null,
    resolution: 'pending',
    leftList: false,
  }
}

/**
 * Advances a tracked Overview answer when the live blocking list changes or a wait timer fires.
 *
 * - Own success + left list -> `settle` (show undo hold and record done), regardless of `deviceName`.
 * - Answered elsewhere or failed -> `discard` (quiet, no undo hold or done record).
 * - Still pending + left list -> `wait` up to `windowMs`, then `settle` on timeout.
 * - Still in list -> `wait` until `windowMs` elapses, then `discard` as expired.
 */
export function reconcileOverviewAnswer<T>(
  pending: OverviewPendingAnswer<T> | null,
  params: { inList: boolean; now: number; windowMs?: number },
): OverviewAnswerStep<T> {
  if (!pending) return { action: 'none', next: null }
  const windowMs = params.windowMs ?? OVERVIEW_ACTION_WINDOW_MS

  if (pending.resolution === 'answered_elsewhere') {
    return { action: 'discard', reason: 'answered_elsewhere', next: null }
  }
  if (pending.resolution === 'failed') {
    return { action: 'discard', reason: 'failed', next: null }
  }

  if (!params.inList) {
    if (pending.resolution === 'succeeded') {
      return { action: 'settle', item: pending.item, reason: 'succeeded', next: null }
    }
    const elapsed = params.now - pending.startedAt
    if (elapsed >= windowMs) {
      return { action: 'settle', item: pending.item, reason: 'timeout', next: null }
    }
    const next: OverviewPendingAnswer<T> = pending.leftList
      ? pending
      : { ...pending, leftList: true }
    return { action: 'wait', next, timeoutMs: windowMs - elapsed }
  }

  const anchor =
    pending.resolution === 'succeeded'
      ? (pending.resolvedAt ?? pending.startedAt)
      : pending.startedAt
  if (params.now - anchor >= windowMs) {
    return { action: 'discard', reason: 'expired', next: null }
  }
  const next: OverviewPendingAnswer<T> = pending.leftList
    ? { ...pending, leftList: false }
    : pending
  return { action: 'wait', next, timeoutMs: null }
}

/**
 * Records the RPC outcome for a tracked Overview answer and immediately resolves it if the item
 * has already disappeared from the live blocking list. Late replies for older attempts are ignored.
 */
export function resolveOverviewAnswer<T>(
  pending: OverviewPendingAnswer<T> | null,
  params: {
    attemptId: number
    resolution: Exclude<OverviewAnswerResolution, 'pending'>
    now: number
    windowMs?: number
  },
): OverviewAnswerStep<T> {
  if (!pending) return { action: 'none', next: null }
  const windowMs = params.windowMs ?? OVERVIEW_ACTION_WINDOW_MS
  if (pending.attemptId !== params.attemptId) {
    const remaining = pending.leftList
      ? Math.max(0, windowMs - (params.now - pending.startedAt))
      : null
    return { action: 'wait', next: pending, timeoutMs: remaining }
  }
  const updated: OverviewPendingAnswer<T> = {
    ...pending,
    resolution: params.resolution,
    resolvedAt: params.resolution === 'succeeded' ? params.now : pending.resolvedAt,
  }
  return reconcileOverviewAnswer(updated, {
    inList: !pending.leftList,
    now: params.now,
    windowMs,
  })
}

/**
 * Computes the settled outcome for an own Overview answer without filtering by `deviceName`,
 * since web clients and remote-host views legitimately carry their own device name on host records.
 */
export function resolveOverviewSettledOutcome(
  outcome: { kind: OverviewSettledKind; deviceName?: string | null } | null,
  hint?: OverviewAnswerHint,
): { kind: OverviewSettledKind; deviceName: null } {
  return {
    kind: outcome?.kind ?? hint ?? 'answered',
    deviceName: null,
  }
}
