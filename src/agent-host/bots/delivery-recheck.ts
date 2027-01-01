// Schedules automatic delivery rechecks with per-outcome backoff, project coalescing, and restart
// staggering without changing any keep-or-delete decision.

import type { BotRequest } from '@shared/bots'
import type { Platform } from '@shared/platform'
import { pathKey } from '../paths'
import {
  DELIVERY_CLEANUP_MAX_BACKOFF_MS,
  DELIVERY_CLEANUP_MAX_RETRIES,
  isPermanentDeliveryCleanupError,
} from './delivery-cleanup'
import {
  DELIVERY_KEPT_BACKOFF_MS,
  DELIVERY_NOT_FOUND_BACKOFF_MS,
  DELIVERY_OFFLINE_BACKOFF_MS,
  DELIVERY_PROJECT_RECHECK_COOLDOWN_MS,
  DELIVERY_RESTART_STAGGER_BATCH,
  DELIVERY_RESTART_STAGGER_MAX_MS,
  DELIVERY_SWEEP_EVERY_MS,
} from './manager-timings'

export type DeliveryCleanupFailureState = {
  failures: number
  nextRetryAt: number
  stopped: boolean
}

export interface DeliveryBackoffTrack {
  count: number
  nextAt: number
}

export interface StoredDeliveryRecheckEntry {
  fingerprint?: string
  wasHeld?: true
  kept?: DeliveryBackoffTrack
  offline?: DeliveryBackoffTrack
  notFound?: DeliveryBackoffTrack
  error?: DeliveryCleanupFailureState
}

interface DeliveryRecheckState {
  fingerprint?: string
  wasHeld?: boolean
  kept?: DeliveryBackoffTrack
  offline?: DeliveryBackoffTrack
  notFound?: DeliveryBackoffTrack
  staggerUntil?: number
}

export interface DeliveryFingerprintContext {
  lastTurnEndedAt?: number | null
  localWorktreeState?: string | null
  localSessionMark?: string | null
  held?: boolean
}

function stepDelay(steps: readonly number[], count: number): number {
  return steps[Math.min(Math.max(count, 1) - 1, steps.length - 1)]!
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function parseTrack(raw: unknown): DeliveryBackoffTrack | undefined {
  if (!isRecord(raw)) return undefined
  const count = finiteNumber(raw.count)
  const nextAt = finiteNumber(raw.nextAt)
  if (count === null || !Number.isInteger(count) || count < 1 || nextAt === null || nextAt < 0) {
    return undefined
  }
  return { count, nextAt }
}

function parseErrorState(raw: unknown): DeliveryCleanupFailureState | undefined {
  if (!isRecord(raw)) return undefined
  const failures = finiteNumber(raw.failures)
  if (failures === null || !Number.isInteger(failures) || failures < 1) return undefined
  const stopped = raw.stopped === true
  if (stopped) {
    return { failures, nextRetryAt: Number.POSITIVE_INFINITY, stopped: true }
  }
  const nextRetryAt = finiteNumber(raw.nextRetryAt)
  if (nextRetryAt === null || nextRetryAt < 0) return undefined
  return { failures, nextRetryAt, stopped: false }
}

/** Parses persisted delivery recheck backoff state from `runtime.json`. */
export function parseDeliveryRechecks(
  raw: unknown,
): Record<string, StoredDeliveryRecheckEntry> | undefined {
  if (!isRecord(raw)) return undefined
  const out: Record<string, StoredDeliveryRecheckEntry> = {}
  let count = 0
  for (const [id, item] of Object.entries(raw)) {
    if (!id || !isRecord(item)) continue
    const kept = parseTrack(item.kept)
    const offline = parseTrack(item.offline)
    const notFound = parseTrack(item.notFound)
    const error = parseErrorState(item.error)
    if (!kept && !offline && !notFound && !error) continue
    out[id] = {
      ...(typeof item.fingerprint === 'string' ? { fingerprint: item.fingerprint } : {}),
      ...(item.wasHeld === true ? { wasHeld: true as const } : {}),
      ...(kept ? { kept } : {}),
      ...(offline ? { offline } : {}),
      ...(notFound ? { notFound } : {}),
      ...(error ? { error } : {}),
    }
    count += 1
  }
  return count > 0 ? out : undefined
}

/** Builds a stable fingerprint of what this host knows about a request's delivery state. */
export function deliveryRecheckFingerprint(
  request: BotRequest,
  context: DeliveryFingerprintContext = {},
): string {
  const d = request.delivery
  const steps = d
    ? d.steps
        .map((step) => `${step.kind}:${step.state}:${step.pr ?? ''}:${step.into ?? ''}`)
        .join(',')
    : ''
  return JSON.stringify([
    request.status,
    request.branch ?? '',
    request.endedAt ?? null,
    request.archivedAt ?? null,
    request.restoredAt ?? null,
    context.lastTurnEndedAt ?? null,
    context.localWorktreeState ?? null,
    context.localSessionMark ?? null,
    context.held === true ? 1 : 0,
    d
      ? [
          d.reportedAt,
          d.base ?? '',
          d.choice ?? '',
          d.held ? 1 : 0,
          d.stoppedAt ?? null,
          d.passedAt ?? null,
          d.passedInChat ? 1 : 0,
          d.empty ? 1 : 0,
          d.cleanedAt ?? null,
          d.files ?? null,
          d.added ?? null,
          d.removed ?? null,
          steps,
        ]
      : null,
  ])
}

export function deliveryProjectKey(
  projectPath: string,
  targetHostId: string | null,
  platform: Platform,
): string {
  return `${targetHostId ?? ''}\0${pathKey(projectPath, platform)}`
}

export interface DeliveryRecheckSchedulerDeps {
  readonly failures: Map<string, DeliveryCleanupFailureState>
  now(): number
  changed(): void
}

/**
 * Tracks independent backoff schedules for settled (`kept`), failed (`error`), unreachable
 * (`offline`), and missing-session (`not_found`) delivery checks, plus per-(host, project)
 * sibling-recheck cooldowns and startup staggering.
 */
export class DeliveryRecheckScheduler {
  private readonly entries = new Map<string, DeliveryRecheckState>()
  private readonly generations = new Map<string, number>()
  private readonly projectCooldownUntil = new Map<string, number>()

  constructor(private readonly deps: DeliveryRecheckSchedulerDeps) {}

  generation(requestId: string): number {
    return this.generations.get(requestId) ?? 0
  }

  private bumpGeneration(requestId: string): void {
    this.generations.set(requestId, (this.generations.get(requestId) ?? 0) + 1)
  }

  wasHeld(requestId: string): boolean {
    return this.entries.get(requestId)?.wasHeld === true
  }

  private ensureEntry(requestId: string): DeliveryRecheckState {
    let entry = this.entries.get(requestId)
    if (!entry) {
      entry = {}
      this.entries.set(requestId, entry)
    }
    return entry
  }

  private pruneIfEmpty(requestId: string): void {
    const entry = this.entries.get(requestId)
    if (!entry) return
    if (
      !entry.kept &&
      !entry.offline &&
      !entry.notFound &&
      entry.staggerUntil === undefined &&
      !this.deps.failures.has(requestId)
    ) {
      this.entries.delete(requestId)
    }
  }

  /** Whether an automatic check for `requestId` is due at `now` under all four tracks. */
  canAttempt(requestId: string, fingerprint: string, now = this.deps.now()): boolean {
    const failure = this.deps.failures.get(requestId)
    if (failure?.stopped) return false
    const entry = this.entries.get(requestId)
    if (entry?.fingerprint !== undefined && entry.fingerprint !== fingerprint) {
      let mutated = false
      if (entry.kept || entry.offline || entry.notFound || entry.wasHeld) {
        delete entry.kept
        delete entry.offline
        delete entry.notFound
        delete entry.wasHeld
        mutated = true
      }
      delete entry.staggerUntil
      entry.fingerprint = fingerprint
      if (failure && !failure.stopped) {
        this.deps.failures.delete(requestId)
        mutated = true
      }
      this.pruneIfEmpty(requestId)
      if (mutated) this.deps.changed()
      return true
    }
    if (failure && now < failure.nextRetryAt) return false
    if (!entry) return true
    const nextAt = Math.max(
      entry.kept?.nextAt ?? 0,
      entry.offline?.nextAt ?? 0,
      entry.notFound?.nextAt ?? 0,
      entry.staggerUntil ?? 0,
    )
    return now >= nextAt
  }

  /** Records a healthy check that kept the worktree; advances 15m -> 1h -> 4h -> 24h while unchanged. */
  recordKept(
    requestId: string,
    fingerprint: string,
    startGen: number,
    options: { held?: boolean; now?: number } = {},
  ): void {
    if (this.generation(requestId) !== startGen) return
    const now = options.now ?? this.deps.now()
    const entry = this.ensureEntry(requestId)
    const unchanged = entry.fingerprint === fingerprint
    const count = unchanged ? (entry.kept?.count ?? 0) + 1 : 1
    const delayMs = stepDelay(DELIVERY_KEPT_BACKOFF_MS, count)
    entry.fingerprint = fingerprint
    entry.wasHeld = options.held === true
    entry.kept = { count, nextAt: now + delayMs }
    // Peer answered cleanly, so transient error/offline/not-found tracks are resolved.
    delete entry.offline
    delete entry.notFound
    delete entry.staggerUntil
    this.deps.failures.delete(requestId)
    this.deps.changed()
  }

  /**
   * Records a local throw or remote non-offline/non-not_found failure on its own error track
   * without touching `kept`, `offline`, or `notFound` counters.
   */
  recordError(
    requestId: string,
    error: unknown,
    startGen: number,
    now = this.deps.now(),
  ): { permanent: boolean; stopped: boolean; failures: number; delayMs: number } {
    const prev = this.deps.failures.get(requestId)
    if (this.generation(requestId) !== startGen) {
      return {
        permanent: false,
        stopped: prev?.stopped ?? false,
        failures: prev?.failures ?? 0,
        delayMs: 0,
      }
    }
    const entry = this.entries.get(requestId)
    if (entry) {
      delete entry.offline
      delete entry.staggerUntil
      this.pruneIfEmpty(requestId)
    }
    if (isPermanentDeliveryCleanupError(error)) {
      this.deps.failures.set(requestId, {
        failures: DELIVERY_CLEANUP_MAX_RETRIES,
        nextRetryAt: Number.POSITIVE_INFINITY,
        stopped: true,
      })
      this.deps.changed()
      return {
        permanent: true,
        stopped: true,
        failures: DELIVERY_CLEANUP_MAX_RETRIES,
        delayMs: Number.POSITIVE_INFINITY,
      }
    }
    const failures = (prev?.failures ?? 0) + 1
    if (failures >= DELIVERY_CLEANUP_MAX_RETRIES) {
      this.deps.failures.set(requestId, {
        failures,
        nextRetryAt: Number.POSITIVE_INFINITY,
        stopped: true,
      })
      this.deps.changed()
      return { permanent: false, stopped: true, failures, delayMs: Number.POSITIVE_INFINITY }
    }
    const delayMs = Math.min(
      DELIVERY_CLEANUP_MAX_BACKOFF_MS,
      DELIVERY_SWEEP_EVERY_MS * 2 ** failures,
    )
    this.deps.failures.set(requestId, {
      failures,
      nextRetryAt: now + delayMs,
      stopped: false,
    })
    this.deps.changed()
    return { permanent: false, stopped: false, failures, delayMs }
  }

  /** Records a peer-offline response on its own track; never counts toward max error retries. */
  recordOffline(requestId: string, startGen: number, now = this.deps.now()): number {
    if (this.generation(requestId) !== startGen) return 0
    const entry = this.ensureEntry(requestId)
    const count = (entry.offline?.count ?? 0) + 1
    const delayMs = stepDelay(DELIVERY_OFFLINE_BACKOFF_MS, count)
    entry.offline = { count, nextAt: now + delayMs }
    delete entry.staggerUntil
    this.deps.changed()
    return delayMs
  }

  /** Records a peer missing-session response on its own track without affecting other tracks. */
  recordNotFound(requestId: string, startGen: number, now = this.deps.now()): number {
    if (this.generation(requestId) !== startGen) return 0
    const entry = this.ensureEntry(requestId)
    const count = (entry.notFound?.count ?? 0) + 1
    const delayMs = stepDelay(DELIVERY_NOT_FOUND_BACKOFF_MS, count)
    entry.notFound = { count, nextAt: now + delayMs }
    delete entry.offline
    delete entry.staggerUntil
    this.deps.changed()
    return delayMs
  }

  /** Clears backoff for a request so the next check runs immediately, invalidating in-flight checks. */
  reset(requestId: string): void {
    this.bumpGeneration(requestId)
    const hadEntry = this.entries.delete(requestId)
    const hadFailure = this.deps.failures.delete(requestId)
    if (hadEntry || hadFailure) this.deps.changed()
  }

  /** Permanently forgets tracking state for a cleaned, deleted, or removed-Bot request. */
  forget(requestId: string): void {
    this.bumpGeneration(requestId)
    const hadEntry = this.entries.delete(requestId)
    const hadFailure = this.deps.failures.delete(requestId)
    this.generations.delete(requestId)
    if (hadEntry || hadFailure) this.deps.changed()
  }

  /** Prunes entries whose requests no longer qualify for automatic delivery rechecks. */
  prune(keep: (requestId: string) => boolean): void {
    let changed = false
    for (const id of [...this.entries.keys()]) {
      if (!keep(id)) {
        this.entries.delete(id)
        this.generations.delete(id)
        changed = true
      }
    }
    for (const id of [...this.deps.failures.keys()]) {
      if (!keep(id)) {
        this.deps.failures.delete(id)
        changed = true
      }
    }
    if (changed) this.deps.changed()
  }

  canRecheckProject(key: string, now = this.deps.now()): boolean {
    return now >= (this.projectCooldownUntil.get(key) ?? 0)
  }

  markProjectRechecked(key: string, now = this.deps.now()): void {
    this.projectCooldownUntil.set(key, now + DELIVERY_PROJECT_RECHECK_COOLDOWN_MS)
  }

  clearTransient(): void {
    this.entries.clear()
    this.generations.clear()
    this.projectCooldownUntil.clear()
  }

  /** Exports durable backoff state for `runtime.json`. */
  snapshot(): Record<string, StoredDeliveryRecheckEntry> {
    const out: Record<string, StoredDeliveryRecheckEntry> = {}
    const ids = new Set<string>([...this.entries.keys(), ...this.deps.failures.keys()])
    for (const id of ids) {
      const entry = this.entries.get(id)
      const failure = this.deps.failures.get(id)
      if (!entry?.kept && !entry?.offline && !entry?.notFound && !failure) continue
      out[id] = {
        ...(entry?.fingerprint !== undefined ? { fingerprint: entry.fingerprint } : {}),
        ...(entry?.wasHeld ? { wasHeld: true as const } : {}),
        ...(entry?.kept ? { kept: { ...entry.kept } } : {}),
        ...(entry?.offline ? { offline: { ...entry.offline } } : {}),
        ...(entry?.notFound ? { notFound: { ...entry.notFound } } : {}),
        ...(failure
          ? {
              error: {
                failures: failure.failures,
                nextRetryAt: failure.stopped ? 0 : failure.nextRetryAt,
                stopped: failure.stopped,
              },
            }
          : {}),
      }
    }
    return out
  }

  /**
   * Restores persisted schedules and staggers any already-due/untracked items so a restart or
   * upgrade never fires a full burst across every uncleaned delivery at once.
   */
  restore(
    saved: Readonly<Record<string, StoredDeliveryRecheckEntry>>,
    candidates: readonly { request: BotRequest; fingerprint: string }[],
    now = this.deps.now(),
  ): void {
    this.entries.clear()
    this.generations.clear()
    this.projectCooldownUntil.clear()
    const eligible = new Map(candidates.map((item) => [item.request.id, item]))
    for (const [id, item] of Object.entries(saved)) {
      if (!eligible.has(id)) continue
      if (item.error) {
        this.deps.failures.set(id, {
          failures: item.error.failures,
          nextRetryAt: item.error.stopped ? Number.POSITIVE_INFINITY : item.error.nextRetryAt,
          stopped: item.error.stopped,
        })
      }
      if (item.kept || item.offline || item.notFound || item.fingerprint !== undefined) {
        this.entries.set(id, {
          ...(item.fingerprint !== undefined ? { fingerprint: item.fingerprint } : {}),
          ...(item.wasHeld ? { wasHeld: true } : {}),
          ...(item.kept ? { kept: { ...item.kept } } : {}),
          ...(item.offline ? { offline: { ...item.offline } } : {}),
          ...(item.notFound ? { notFound: { ...item.notFound } } : {}),
        })
      }
    }
    // Stagger items that are already due at startup (upgrade without runtime state, or expired
    // while offline), newest first so recently finished work is still checked first.
    const dueNow = candidates
      .filter(({ request, fingerprint }) => this.isDueWithoutMutating(request.id, fingerprint, now))
      .sort(
        (a, b) =>
          (b.request.endedAt ?? b.request.updatedAt) - (a.request.endedAt ?? a.request.updatedAt),
      )
    for (let i = DELIVERY_RESTART_STAGGER_BATCH; i < dueNow.length; i++) {
      const slot = Math.floor(i / DELIVERY_RESTART_STAGGER_BATCH)
      const delayMs = Math.min(slot * DELIVERY_SWEEP_EVERY_MS, DELIVERY_RESTART_STAGGER_MAX_MS)
      const { request } = dueNow[i]!
      const entry = this.ensureEntry(request.id)
      entry.staggerUntil = now + delayMs
    }
  }

  private isDueWithoutMutating(requestId: string, fingerprint: string, now: number): boolean {
    const failure = this.deps.failures.get(requestId)
    if (failure?.stopped) return false
    const entry = this.entries.get(requestId)
    if (entry?.fingerprint !== undefined && entry.fingerprint !== fingerprint) return true
    if (failure && now < failure.nextRetryAt) return false
    if (!entry) return true
    const nextAt = Math.max(
      entry.kept?.nextAt ?? 0,
      entry.offline?.nextAt ?? 0,
      entry.notFound?.nextAt ?? 0,
      entry.staggerUntil ?? 0,
    )
    return now >= nextAt
  }
}
