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
      readonly reason: 'succeeded'
      readonly next: null
    }
  | {
      readonly action: 'discard'
      readonly reason: 'answered_elsewhere' | 'failed' | 'expired'
      readonly next: null
    }

/** Multi-item tracker keyed by blocking request key so concurrent answers settle independently. */
export interface OverviewAnswerTracker<T = unknown> {
  readonly latestAttemptId: number
  readonly pendingByKey: Readonly<Record<string, OverviewPendingAnswer<T>>>
}

export interface OverviewSettledAnswer<T = unknown> {
  readonly key: string
  readonly attemptId: number
  readonly item: T
  /** True only for the latest initiated attempt so late older settlements never steal the undo hold. */
  readonly showUndo: boolean
}

export interface OverviewDiscardedAnswer<T = unknown> {
  readonly key: string
  readonly attemptId: number
  readonly item: T
  readonly reason: 'answered_elsewhere' | 'failed' | 'expired'
}

export interface OverviewWaitTimer {
  readonly key: string
  readonly attemptId: number
  readonly timeoutMs: number
}

export interface OverviewAnswerTrackerUpdate<T = unknown> {
  readonly state: OverviewAnswerTracker<T>
  readonly settled: readonly OverviewSettledAnswer<T>[]
  readonly discarded: readonly OverviewDiscardedAnswer<T>[]
  readonly clearedKeys: readonly string[]
  readonly timers: readonly OverviewWaitTimer[]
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
 * - Own success + left list -> `settle` (record done, plus undo hold when latest), regardless of `deviceName`.
 * - Answered elsewhere or failed -> `discard` (quiet, no undo hold or done record).
 * - Still pending + left list -> `wait` up to `windowMs`, then `discard` as expired.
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
      return { action: 'discard', reason: 'expired', next: null }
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

/** Creates an empty multi-key Overview answer tracker. */
export function createOverviewAnswerTracker<T = unknown>(): OverviewAnswerTracker<T> {
  return { latestAttemptId: 0, pendingByKey: {} }
}

function emptyTrackerUpdate<T>(state: OverviewAnswerTracker<T>): OverviewAnswerTrackerUpdate<T> {
  return {
    state,
    settled: [],
    discarded: [],
    clearedKeys: [],
    timers: [],
  }
}

function applySingleTrackedStep<T>(
  tracker: OverviewAnswerTracker<T>,
  current: OverviewPendingAnswer<T>,
  step: OverviewAnswerStep<T>,
): OverviewAnswerTrackerUpdate<T> {
  if (step.action === 'none') return emptyTrackerUpdate(tracker)
  if (step.action === 'settle') {
    const nextPending = { ...tracker.pendingByKey }
    delete nextPending[current.key]
    return {
      state: { latestAttemptId: tracker.latestAttemptId, pendingByKey: nextPending },
      settled: [
        {
          key: current.key,
          attemptId: current.attemptId,
          item: step.item,
          showUndo: current.attemptId === tracker.latestAttemptId,
        },
      ],
      discarded: [],
      clearedKeys: [current.key],
      timers: [],
    }
  }
  if (step.action === 'discard') {
    const nextPending = { ...tracker.pendingByKey }
    delete nextPending[current.key]
    return {
      state: { latestAttemptId: tracker.latestAttemptId, pendingByKey: nextPending },
      settled: [],
      discarded: [
        {
          key: current.key,
          attemptId: current.attemptId,
          item: current.item,
          reason: step.reason,
        },
      ],
      clearedKeys: [current.key],
      timers: [],
    }
  }
  const nextPending =
    step.next === current
      ? tracker.pendingByKey
      : { ...tracker.pendingByKey, [current.key]: step.next }
  const state =
    nextPending === tracker.pendingByKey
      ? tracker
      : { latestAttemptId: tracker.latestAttemptId, pendingByKey: nextPending }
  return {
    state,
    settled: [],
    discarded: [],
    clearedKeys: step.timeoutMs === null && current.leftList ? [current.key] : [],
    timers:
      step.timeoutMs !== null
        ? [{ key: current.key, attemptId: step.next.attemptId, timeoutMs: step.timeoutMs }]
        : [],
  }
}

/**
 * Records a new answer attempt under `key`, replacing any earlier attempt for that same key while
 * leaving concurrent attempts for other keys intact.
 */
export function beginTrackedOverviewAnswer<T>(
  tracker: OverviewAnswerTracker<T>,
  params: { key: string; item: T; now: number },
): {
  readonly state: OverviewAnswerTracker<T>
  readonly attemptId: number
  readonly clearedKeys: readonly string[]
} {
  const attemptId = tracker.latestAttemptId + 1
  const hadKey = Object.hasOwn(tracker.pendingByKey, params.key)
  const entry = startOverviewAnswer({
    key: params.key,
    attemptId,
    item: params.item,
    now: params.now,
  })
  return {
    state: {
      latestAttemptId: attemptId,
      pendingByKey: { ...tracker.pendingByKey, [params.key]: entry },
    },
    attemptId,
    clearedKeys: hadKey ? [params.key] : [],
  }
}

/** Records the RPC outcome for one tracked key; late replies for replaced attempts are ignored. */
export function resolveTrackedOverviewAnswer<T>(
  tracker: OverviewAnswerTracker<T>,
  params: {
    key: string
    attemptId: number
    resolution: Exclude<OverviewAnswerResolution, 'pending'>
    now: number
    windowMs?: number
  },
): OverviewAnswerTrackerUpdate<T> {
  const current = tracker.pendingByKey[params.key]
  if (!current || current.attemptId !== params.attemptId) {
    return emptyTrackerUpdate(tracker)
  }
  const step = resolveOverviewAnswer(current, {
    attemptId: params.attemptId,
    resolution: params.resolution,
    now: params.now,
    windowMs: params.windowMs,
  })
  return applySingleTrackedStep(tracker, current, step)
}

/** Advances every tracked Overview answer against the current set of live blocking keys. */
export function reconcileTrackedOverviewAnswers<T>(
  tracker: OverviewAnswerTracker<T>,
  params: { liveKeys: ReadonlySet<string>; now: number; windowMs?: number },
): OverviewAnswerTrackerUpdate<T> {
  const entries = Object.values(tracker.pendingByKey)
  if (entries.length === 0) return emptyTrackerUpdate(tracker)
  entries.sort((a, b) => a.attemptId - b.attemptId)

  const nextPending: Record<string, OverviewPendingAnswer<T>> = {}
  const settled: OverviewSettledAnswer<T>[] = []
  const discarded: OverviewDiscardedAnswer<T>[] = []
  const clearedKeys: string[] = []
  const timers: OverviewWaitTimer[] = []
  let changed = false

  for (const current of entries) {
    const step = reconcileOverviewAnswer(current, {
      inList: params.liveKeys.has(current.key),
      now: params.now,
      windowMs: params.windowMs,
    })
    if (step.action === 'settle') {
      changed = true
      settled.push({
        key: current.key,
        attemptId: current.attemptId,
        item: step.item,
        showUndo: current.attemptId === tracker.latestAttemptId,
      })
      clearedKeys.push(current.key)
      continue
    }
    if (step.action === 'discard') {
      changed = true
      discarded.push({
        key: current.key,
        attemptId: current.attemptId,
        item: current.item,
        reason: step.reason,
      })
      clearedKeys.push(current.key)
      continue
    }
    if (step.action === 'wait') {
      nextPending[current.key] = step.next
      if (step.next !== current) changed = true
      if (step.timeoutMs !== null) {
        timers.push({
          key: current.key,
          attemptId: step.next.attemptId,
          timeoutMs: step.timeoutMs,
        })
      } else if (current.leftList) {
        clearedKeys.push(current.key)
      }
    }
  }

  return {
    state: changed
      ? { latestAttemptId: tracker.latestAttemptId, pendingByKey: nextPending }
      : tracker,
    settled,
    discarded,
    clearedKeys,
    timers,
  }
}

/** Handles one per-key wait timer expiring; stale timers for replaced attempts are ignored. */
export function reconcileTrackedOverviewAnswerTimeout<T>(
  tracker: OverviewAnswerTracker<T>,
  params: {
    key: string
    attemptId: number
    inList: boolean
    now: number
    windowMs?: number
  },
): OverviewAnswerTrackerUpdate<T> {
  const current = tracker.pendingByKey[params.key]
  if (!current || current.attemptId !== params.attemptId) {
    return emptyTrackerUpdate(tracker)
  }
  const step = reconcileOverviewAnswer(current, {
    inList: params.inList,
    now: params.now,
    windowMs: params.windowMs,
  })
  return applySingleTrackedStep(tracker, current, step)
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
