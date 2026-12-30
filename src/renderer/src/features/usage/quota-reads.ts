// Pure prioritization, freshness filtering, per-host concurrency scheduling, and coalescing
// for plan-quota reads on the desktop Usage page.

import type { PlanLimit } from '@shared/agent-host'
import type { PlanLimitReadWay } from '@shared/plan-accounts'

/** Maximum concurrent plan-limit reads in flight per host from the desktop Usage page. */
export const QUOTA_MAX_IN_FLIGHT_PER_HOST = 8

/** Hidden cards read cleanly within this window are skipped unless Refresh All is triggered. */
export const QUOTA_HIDDEN_FRESH_MS = 5 * 60_000

/** Windows resetting within this horizon are read right after visible cards. */
export const QUOTA_RESET_SOON_MS = 15 * 60_000

/** Maximum cadence (ms) for committing incoming quota readings and agent status events. */
export const QUOTA_COMMIT_COALESCE_MS = 240

/** Account counts up to this threshold commit immediately, matching unbatched behavior. */
export const QUOTA_SMALL_ACCOUNT_COUNT = 3

/** One card considered for a plan-quota read pass. */
export interface QuotaReadCandidate {
  key: string
  ways: readonly PlanLimitReadWay[]
  /** Display index on the page (lower appears earlier). */
  order: number
  /** Whether the card is currently visible in the viewport or summary tile. */
  visible: boolean
  /** Latest reading timestamp (ms), or null if no reading exists yet. */
  readAt: number | null
  /** Whether the card currently shows a read error. */
  failed: boolean
  /** Known plan-limit windows for this card. */
  limits: readonly PlanLimit[]
}

/** Whether any window passed its reset timestamp after its last observation. */
export function hasExpiredQuotaWindow(limits: readonly PlanLimit[], now: number): boolean {
  return limits.some(
    (limit) =>
      limit.resetsAt !== null && limit.resetsAt <= now && limit.observedAt < limit.resetsAt,
  )
}

/** Earliest reset timestamp among windows that are expired or resetting soon; else null. */
export function urgentResetAt(
  limits: readonly PlanLimit[],
  now: number,
  soonMs = QUOTA_RESET_SOON_MS,
): number | null {
  let earliest: number | null = null
  for (const limit of limits) {
    if (limit.resetsAt === null) continue
    const expired = limit.resetsAt <= now && limit.observedAt < limit.resetsAt
    const soon = limit.resetsAt > now && limit.resetsAt <= now + soonMs
    if (!expired && !soon) continue
    if (earliest === null || limit.resetsAt < earliest) earliest = limit.resetsAt
  }
  return earliest
}

/**
 * Visible cards are always asked (host 60 s cooldown decides). Hidden cards read cleanly within
 * 5 minutes with no expired window are skipped unless `force` is true (Refresh All).
 */
export function shouldReadQuotaCard(
  candidate: Pick<QuotaReadCandidate, 'visible' | 'readAt' | 'failed' | 'limits'>,
  now: number,
  options?: { force?: boolean; freshMs?: number },
): boolean {
  if (options?.force) return true
  if (candidate.visible) return true
  if (candidate.failed) return true
  if (candidate.readAt === null) return true
  if (hasExpiredQuotaWindow(candidate.limits, now)) return true
  const freshMs = options?.freshMs ?? QUOTA_HIDDEN_FRESH_MS
  return now - candidate.readAt >= freshMs
}

export function quotaReadPriority(
  candidate: Pick<QuotaReadCandidate, 'visible' | 'readAt' | 'failed' | 'limits'>,
  now: number,
  soonMs = QUOTA_RESET_SOON_MS,
): { tier: 0 | 1 | 2 | 3; resetAt: number } {
  if (candidate.visible) return { tier: 0, resetAt: Number.POSITIVE_INFINITY }
  const urgent = urgentResetAt(candidate.limits, now, soonMs)
  if (urgent !== null) return { tier: 1, resetAt: urgent }
  if (candidate.readAt === null || candidate.failed) {
    return { tier: 2, resetAt: Number.POSITIVE_INFINITY }
  }
  return { tier: 3, resetAt: Number.POSITIVE_INFINITY }
}

/**
 * Orders quota read candidates by priority:
 * 0. visible cards (in page order)
 * 1. cards with an expired or soon-to-reset window (earliest reset first, then page order)
 * 2. unread or previously failed cards (in page order)
 * 3. remaining cards in page order
 */
export function orderQuotaReads<T extends QuotaReadCandidate>(
  candidates: readonly T[],
  now: number,
  options?: { soonMs?: number },
): T[] {
  const soonMs = options?.soonMs ?? QUOTA_RESET_SOON_MS
  return [...candidates].sort((a, b) => {
    const pa = quotaReadPriority(a, now, soonMs)
    const pb = quotaReadPriority(b, now, soonMs)
    if (pa.tier !== pb.tier) return pa.tier - pb.tier
    if (pa.tier === 1 && pa.resetAt !== pb.resetAt) return pa.resetAt - pb.resetAt
    return a.order - b.order
  })
}

export type QuotaReadOutcome =
  | { status: 'succeeded'; through: PlanLimitReadWay }
  | { status: 'failed'; error: unknown; through: PlanLimitReadWay | undefined }
  | { status: 'cancelled' }

export interface ScheduledQuotaRead {
  key: string
  ways: readonly PlanLimitReadWay[]
  force: boolean
  /** Priority tier (0 = urgent retry, 1 = visible, 2 = resetting soon/expired, 3 = unread/failed, 4 = rest). */
  priority: number
  resetAt: number
  order: number
  onAttempt?: (way: PlanLimitReadWay) => void
}

export interface QuotaReadSchedulerOptions {
  maxPerHost?: number
  readWay(way: PlanLimitReadWay, options: { force?: boolean }): Promise<void>
}

interface QueuedReadTask {
  key: string
  ways: readonly PlanLimitReadWay[]
  wayIndex: number
  force: boolean
  basePriority: number
  priority: number
  resetAt: number
  order: number
  seq: number
  onAttempt?: (way: PlanLimitReadWay) => void
  resolvers: Array<(outcome: QuotaReadOutcome) => void>
}

const hostSlotKey = (hostId: string | null): string => hostId ?? ''

/**
 * Schedules plan-quota reads with at most `maxPerHost` (default 8) in-flight requests per host,
 * trying each card's candidate computers in sequence until one succeeds. Stopping on page exit
 * cancels queued work cleanly while letting in-flight reads finish.
 */
export class QuotaReadScheduler {
  private readonly maxPerHost: number
  private readonly inFlightByHost = new Map<string, number>()
  private readonly inFlightByKey = new Map<string, Promise<QuotaReadOutcome>>()
  private readonly queued = new Map<string, QueuedReadTask>()
  private seq = 0
  private stopped = false
  private draining = false

  constructor(private readonly options: QuotaReadSchedulerOptions) {
    this.maxPerHost = options.maxPerHost ?? QUOTA_MAX_IN_FLIGHT_PER_HOST
  }

  enqueue(task: ScheduledQuotaRead): Promise<QuotaReadOutcome> {
    if (this.stopped) return Promise.resolve({ status: 'cancelled' })
    if (task.ways.length === 0) {
      return Promise.resolve({
        status: 'failed',
        error: new Error('No host to read the plan limits through'),
        through: undefined,
      })
    }
    if (!task.force) {
      const running = this.inFlightByKey.get(task.key)
      if (running) return running
    }
    const existing = this.queued.get(task.key)
    if (existing) {
      if (task.force) existing.force = true
      if (task.priority < existing.priority) existing.priority = task.priority
      if (task.priority < existing.basePriority) existing.basePriority = task.priority
      if (task.resetAt < existing.resetAt) existing.resetAt = task.resetAt
      existing.ways = task.ways
      existing.wayIndex = 0
      existing.order = task.order
      if (task.onAttempt) existing.onAttempt = task.onAttempt
      return new Promise<QuotaReadOutcome>((resolve) => {
        existing.resolvers.push(resolve)
        this.drain()
      })
    }
    return new Promise<QuotaReadOutcome>((resolve) => {
      this.queued.set(task.key, {
        key: task.key,
        ways: task.ways,
        wayIndex: 0,
        force: task.force,
        basePriority: task.priority,
        priority: task.priority,
        resetAt: task.resetAt,
        order: task.order,
        seq: ++this.seq,
        onAttempt: task.onAttempt,
        resolvers: [resolve],
      })
      this.drain()
    })
  }

  /** Re-prioritizes queued cards when viewport visibility changes while reading. */
  updateVisibility(visibleKeys: ReadonlySet<string>): void {
    if (this.stopped || this.queued.size === 0) return
    for (const task of this.queued.values()) {
      if (task.basePriority === 0) continue
      const visible =
        visibleKeys.has(task.key) ||
        [...visibleKeys].some((cardKey) => cardKey.startsWith(`${task.key}:`))
      task.priority = visible ? 1 : task.basePriority
    }
    this.drain()
  }

  /** Stops dispatching any further queued reads and resolves them as cancelled (never failed). */
  stop(): void {
    if (this.stopped) return
    this.stopped = true
    for (const task of this.queued.values()) {
      for (const resolve of task.resolvers) resolve({ status: 'cancelled' })
    }
    this.queued.clear()
  }

  private drain(): void {
    if (this.stopped || this.draining) return
    this.draining = true
    try {
      while (!this.stopped && this.queued.size > 0) {
        const next = this.pickNextRunnable()
        if (!next) return
        const way = next.ways[next.wayIndex]
        this.queued.delete(next.key)
        if (!way) {
          for (const resolve of next.resolvers) {
            resolve({
              status: 'failed',
              error: new Error('No host to read the plan limits through'),
              through: undefined,
            })
          }
          continue
        }
        this.startAttempt(next, way)
      }
    } finally {
      this.draining = false
    }
  }

  private pickNextRunnable(): QueuedReadTask | null {
    const ordered = [...this.queued.values()].sort(
      (a, b) =>
        a.priority - b.priority || a.resetAt - b.resetAt || a.order - b.order || a.seq - b.seq,
    )
    for (const task of ordered) {
      const way = task.ways[task.wayIndex]
      if (!way) return task
      const count = this.inFlightByHost.get(hostSlotKey(way.hostId)) ?? 0
      if (count < this.maxPerHost) return task
    }
    return null
  }

  private startAttempt(task: QueuedReadTask, way: PlanLimitReadWay): void {
    const hostKey = hostSlotKey(way.hostId)
    this.inFlightByHost.set(hostKey, (this.inFlightByHost.get(hostKey) ?? 0) + 1)
    task.onAttempt?.(way)

    let run: Promise<void>
    try {
      run = Promise.resolve(this.options.readWay(way, task.force ? { force: true } : {}))
    } catch (error) {
      run = Promise.reject(error)
    }

    const releaseHost = (): void => {
      const remaining = (this.inFlightByHost.get(hostKey) ?? 1) - 1
      if (remaining <= 0) this.inFlightByHost.delete(hostKey)
      else this.inFlightByHost.set(hostKey, remaining)
    }

    let settleTracked!: (outcome: QuotaReadOutcome) => void
    const tracked = new Promise<QuotaReadOutcome>((resolve) => (settleTracked = resolve))
    this.inFlightByKey.set(task.key, tracked)
    const finish = (outcome: QuotaReadOutcome): void => {
      if (this.inFlightByKey.get(task.key) === tracked) this.inFlightByKey.delete(task.key)
      settleTracked(outcome)
      for (const resolve of task.resolvers) resolve(outcome)
    }

    void run.then(
      () => {
        releaseHost()
        this.drain()
        finish({ status: 'succeeded', through: way })
      },
      (error: unknown) => {
        releaseHost()
        if (this.stopped) {
          finish({ status: 'cancelled' })
          return
        }
        task.wayIndex++
        if (task.wayIndex < task.ways.length) {
          if (this.inFlightByKey.get(task.key) === tracked) this.inFlightByKey.delete(task.key)
          this.queued.set(task.key, task)
          this.drain()
          return
        }
        this.drain()
        finish({ status: 'failed', error, through: way })
      },
    )
  }
}

export interface CoalescedBatcherOptions {
  /** Minimum ms between consecutive flushes; returning 0 flushes every push immediately. */
  intervalMs?: () => number
  /** Clock in ms; defaults to `Date.now`. */
  now?: () => number
}

/**
 * Leading-plus-trailing coalescer: the first reading flushes immediately, and bursts within
 * `intervalMs` (default 240 ms) accumulate into a single flush at the end of the window.
 */
export class CoalescedBatcher<T> {
  private readonly intervalMs: () => number
  private readonly now: () => number
  private pending: T[] = []
  private lastFlushAt: number | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private disposed = false

  constructor(
    private readonly onFlush: (items: T[]) => void,
    options: CoalescedBatcherOptions = {},
  ) {
    this.intervalMs = options.intervalMs ?? (() => QUOTA_COMMIT_COALESCE_MS)
    this.now = options.now ?? (() => Date.now())
  }

  push(item: T, options?: { immediate?: boolean }): void {
    if (this.disposed) return
    this.pending.push(item)
    const interval = this.intervalMs()
    const now = this.now()
    if (
      options?.immediate ||
      interval <= 0 ||
      this.lastFlushAt === null ||
      now - this.lastFlushAt >= interval
    ) {
      this.flushNow(now)
      return
    }
    if (this.timer === null) {
      const waitMs = Math.max(0, interval - (now - this.lastFlushAt))
      this.timer = setTimeout(() => {
        this.timer = null
        if (this.disposed || this.pending.length === 0) return
        this.flushNow(this.now())
      }, waitMs)
    }
  }

  reset(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.pending = []
    this.lastFlushAt = null
  }

  dispose(): void {
    this.disposed = true
    this.reset()
  }

  private flushNow(now: number): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    const items = this.pending
    this.pending = []
    this.lastFlushAt = now
    this.onFlush(items)
  }
}
