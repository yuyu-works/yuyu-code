// Serializes and bounds external `agents.refreshLimits` RPC requests at the host boundary.

import os from 'node:os'
import type { AgentId } from '@shared/thread'

/** Arrivals within this gap of the previous request belong to the same batch. */
export const LIMITS_REQUEST_BATCH_MS = 100

/** How long a running read holds a concurrency slot before yielding it to the next queued agent. */
export const LIMITS_SLOT_HOLD_MS = 30_000

/** How long a queued request waits before replying cleanly while the agent stays queued. */
export const LIMITS_QUEUE_WAIT_MS = 60_000

/** How many plan-limit reads may hold concurrency slots at once for the current CPU count and load. */
export function limitsReadConcurrency(cpus: number, load1m: number): number {
  const cores = Number.isFinite(cpus) && cpus > 0 ? Math.floor(cpus) : 1
  const base = Math.max(2, Math.min(8, Math.floor(cores / 2)))
  const load = Number.isFinite(load1m) && load1m > 0 ? load1m : 0
  return load > cores ? Math.min(base, 3) : base
}

export interface LimitsRequestQueueOptions {
  /** Returns logical CPU count; defaults to `os.cpus().length || 1`. */
  cpuCount?: () => number
  /** Returns 1-minute load average; defaults to `os.loadavg()[0]`. */
  load1m?: () => number
  /** Clock in ms; defaults to `Date.now`. */
  now?: () => number
  /** Consecutive arrival gap (ms) kept in the same batch; defaults to 100 ms. */
  batchMs?: number
  /** Maximum time (ms) a running read holds a slot; defaults to 30 s. */
  slotHoldMs?: number
  /** Maximum time (ms) a queued caller waits before receiving an empty reply; defaults to 60 s. */
  queueWaitMs?: number
}

export interface LimitsRequestQueueDeps extends LimitsRequestQueueOptions {
  /** Runs the underlying refresh once it is the agent's turn (or immediately when already reading). */
  run(agentId: AgentId, options: { force?: boolean }): Promise<void>
  /** Whether the agent already has a plan-limits read in flight (including host-internal calls). */
  isReading?(agentId: AgentId): boolean
  /** Whether the agent is still registered and enabled; ineligible agents are skipped quietly. */
  isEligible?(agentId: AgentId): boolean
  /** Whether the host is shutting down. */
  isStopped?(): boolean
}

interface Waiter {
  resolve: () => void
  reject: (error: unknown) => void
  timer: ReturnType<typeof setTimeout> | null
}

interface QueuedEntry {
  agentId: AgentId
  force: boolean
  batch: number
  seq: number
  waiters: Set<Waiter>
}

/**
 * Queues incoming `agents.refreshLimits` RPC calls so a flood of cards does not spawn every
 * agent program at once. Host-internal callers bypass this queue and call `AgentManager` directly.
 */
export class LimitsRequestQueue {
  private readonly cpuCount: () => number
  private readonly load1m: () => number
  private readonly now: () => number
  private readonly batchMs: number
  private readonly slotHoldMs: number
  private readonly queueWaitMs: number
  private readonly queue = new Map<AgentId, QueuedEntry>()
  private readonly inFlight = new Map<AgentId, Set<symbol>>()
  private readonly activeLeaseTimers = new Set<ReturnType<typeof setTimeout>>()
  private activeSlots = 0
  private currentBatch = 0
  private lastRequestAt: number | null = null
  private nextSeq = 0
  private disposed = false
  private draining = false

  constructor(private readonly deps: LimitsRequestQueueDeps) {
    this.cpuCount = deps.cpuCount ?? (() => os.cpus().length || 1)
    this.load1m = deps.load1m ?? (() => os.loadavg()[0] ?? 0)
    this.now = deps.now ?? (() => Date.now())
    this.batchMs = deps.batchMs ?? LIMITS_REQUEST_BATCH_MS
    this.slotHoldMs = deps.slotHoldMs ?? LIMITS_SLOT_HOLD_MS
    this.queueWaitMs = deps.queueWaitMs ?? LIMITS_QUEUE_WAIT_MS
  }

  request(agentId: AgentId, options?: { force?: boolean }): Promise<void> {
    const force = options?.force === true
    if (this.disposed || this.isStopped() || !this.isEligible(agentId)) {
      return Promise.resolve()
    }
    this.advanceBatch()
    if (this.inFlight.has(agentId) || this.isReading(agentId)) {
      return this.runDirect(agentId, force)
    }
    const existing = this.queue.get(agentId)
    if (existing) {
      if (force) existing.force = true
      if (existing.batch !== this.currentBatch) {
        existing.batch = this.currentBatch
        existing.seq = ++this.nextSeq
      }
      const promise = this.attachWaiter(existing)
      this.drain()
      return promise
    }
    const entry: QueuedEntry = {
      agentId,
      force,
      batch: this.currentBatch,
      seq: ++this.nextSeq,
      waiters: new Set(),
    }
    this.queue.set(agentId, entry)
    const promise = this.attachWaiter(entry)
    this.drain()
    return promise
  }

  /** Resolves all queued callers quietly and clears timers on host shutdown. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.clearQueued()
    for (const timer of this.activeLeaseTimers) clearTimeout(timer)
    this.activeLeaseTimers.clear()
  }

  private isReading(agentId: AgentId): boolean {
    return this.deps.isReading?.(agentId) === true
  }

  private isEligible(agentId: AgentId): boolean {
    return this.deps.isEligible ? this.deps.isEligible(agentId) : true
  }

  private isStopped(): boolean {
    return this.deps.isStopped?.() === true
  }

  private advanceBatch(): void {
    const now = this.now()
    if (this.lastRequestAt === null || now - this.lastRequestAt > this.batchMs) {
      this.currentBatch++
    }
    this.lastRequestAt = now
  }

  private runDirect(agentId: AgentId, force: boolean): Promise<void> {
    let runPromise: Promise<void>
    try {
      runPromise = Promise.resolve(this.deps.run(agentId, { force }))
    } catch (error) {
      runPromise = Promise.reject(error)
    }
    return runPromise.catch((error: unknown) => {
      if (this.disposed || this.isStopped()) return
      throw error
    })
  }

  private attachWaiter(entry: QueuedEntry): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = { resolve, reject, timer: null }
      waiter.timer = setTimeout(() => {
        waiter.timer = null
        if (!entry.waiters.delete(waiter)) return
        resolve()
      }, this.queueWaitMs)
      waiter.timer.unref?.()
      entry.waiters.add(waiter)
    })
  }

  private clearWaiterTimers(entry: QueuedEntry): void {
    for (const waiter of entry.waiters) {
      if (waiter.timer !== null) {
        clearTimeout(waiter.timer)
        waiter.timer = null
      }
    }
  }

  private resolveWaiters(entry: QueuedEntry): void {
    this.clearWaiterTimers(entry)
    for (const waiter of entry.waiters) waiter.resolve()
    entry.waiters.clear()
  }

  private clearQueued(): void {
    for (const entry of this.queue.values()) this.resolveWaiters(entry)
    this.queue.clear()
  }

  private pickNext(): QueuedEntry | null {
    let best: QueuedEntry | null = null
    for (const entry of this.queue.values()) {
      if (
        best === null ||
        entry.batch > best.batch ||
        (entry.batch === best.batch && entry.seq < best.seq)
      ) {
        best = entry
      }
    }
    return best
  }

  private drain(): void {
    if (this.draining) return
    this.draining = true
    try {
      while (this.queue.size > 0) {
        if (this.disposed || this.isStopped()) {
          this.clearQueued()
          return
        }
        const limit = limitsReadConcurrency(this.cpuCount(), this.load1m())
        if (this.activeSlots >= limit) return
        const next = this.pickNext()
        if (!next) return
        this.queue.delete(next.agentId)
        if (!this.isEligible(next.agentId)) {
          this.resolveWaiters(next)
          continue
        }
        this.clearWaiterTimers(next)
        if (this.inFlight.has(next.agentId) || this.isReading(next.agentId)) {
          this.forwardToExistingRead(next)
          continue
        }
        this.startEntry(next)
      }
    } finally {
      this.draining = false
    }
  }

  private forwardToExistingRead(entry: QueuedEntry): void {
    void this.runDirect(entry.agentId, entry.force).then(
      () => {
        for (const waiter of entry.waiters) waiter.resolve()
        entry.waiters.clear()
      },
      (error: unknown) => {
        if (entry.waiters.size === 0 || this.disposed || this.isStopped()) {
          for (const waiter of entry.waiters) waiter.resolve()
          entry.waiters.clear()
          return
        }
        for (const waiter of entry.waiters) waiter.reject(error)
        entry.waiters.clear()
      },
    )
  }

  private startEntry(entry: QueuedEntry): void {
    this.activeSlots++
    const token = Symbol(entry.agentId)
    let tokens = this.inFlight.get(entry.agentId)
    if (!tokens) {
      tokens = new Set()
      this.inFlight.set(entry.agentId, tokens)
    }
    tokens.add(token)

    let slotReleased = false
    let leaseTimer: ReturnType<typeof setTimeout> | null = null
    const releaseSlot = (): void => {
      if (slotReleased) return
      slotReleased = true
      if (leaseTimer !== null) {
        clearTimeout(leaseTimer)
        this.activeLeaseTimers.delete(leaseTimer)
        leaseTimer = null
      }
      this.activeSlots = Math.max(0, this.activeSlots - 1)
      this.drain()
    }

    leaseTimer = setTimeout(releaseSlot, this.slotHoldMs)
    leaseTimer.unref?.()
    this.activeLeaseTimers.add(leaseTimer)

    let runPromise: Promise<void>
    try {
      runPromise = Promise.resolve(this.deps.run(entry.agentId, { force: entry.force }))
    } catch (error) {
      runPromise = Promise.reject(error)
    }

    const settleRun = (): void => {
      const active = this.inFlight.get(entry.agentId)
      if (active) {
        active.delete(token)
        if (active.size === 0) this.inFlight.delete(entry.agentId)
      }
      releaseSlot()
    }

    void runPromise.then(
      () => {
        settleRun()
        for (const waiter of entry.waiters) waiter.resolve()
        entry.waiters.clear()
      },
      (error: unknown) => {
        settleRun()
        // Every caller already got the 60 s queue-wait reply, or the host is stopping.
        if (entry.waiters.size === 0 || this.disposed || this.isStopped()) {
          for (const waiter of entry.waiters) waiter.resolve()
          entry.waiters.clear()
          return
        }
        for (const waiter of entry.waiters) waiter.reject(error)
        entry.waiters.clear()
      },
    )
  }
}
