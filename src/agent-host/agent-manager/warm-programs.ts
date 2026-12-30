// Caps idle programs started solely for plan-limit reads while keeping the normal 5-minute idle
// timer for any program that has ever been requested or used outside plan-limit reads.

import type { AgentId } from '@shared/thread'
import type { Diagnostics } from '../diagnostics'
import type { AgentRuntime, AgentSessionHooks, AgentTimings } from './deps'
import { liveSessionCount } from './hidden-activity'
import type { Slot } from './slot'

/** Maximum idle programs kept warm when every `ensureReady` since start was for plan-limit reads. */
export const MAX_IDLE_WARM_PROGRAMS = 8

export interface WarmProgramsHost {
  readonly slots: ReadonlyMap<AgentId, Slot>
  readonly timings: Pick<AgentTimings, 'idleMs'>
  readonly deps: { readonly diagnostics: Pick<Diagnostics, 'event'> }
  hooks(): AgentSessionHooks
  stopped(): boolean
  isSigningIn?(slot: Slot): boolean
  stop(agentId: AgentId): Promise<void>
}

interface IdleWarmEntry {
  runtime: AgentRuntime
  idleSeq: number
}

/**
 * Manages the idle stop timer on agent slots and immediately stops the oldest idle program once
 * more than `maxWarm` quota-only programs are sitting idle. A program counts as quota-only only
 * when every `ensureReady` since it started came from plan-limit reads and no other caller has
 * marked its runtime as used.
 */
export class WarmPrograms {
  private readonly limitsRuntimes = new WeakSet<AgentRuntime>()
  private readonly otherUseRuntimes = new WeakSet<AgentRuntime>()
  private readonly watchedStarts = new WeakSet<Promise<AgentRuntime>>()
  private readonly watchedRuns = new WeakSet<Promise<unknown>>()
  private readonly idleWarm = new Map<AgentId, IdleWarmEntry>()
  private seq = 0

  constructor(
    private readonly host: WarmProgramsHost,
    private readonly maxWarm = MAX_IDLE_WARM_PROGRAMS,
  ) {}

  /** Wraps an `ensureReady` call made by plan-limit reads so the runtime may join the warm cap. */
  async ensureForLimits(
    agentId: AgentId,
    open: () => Promise<AgentRuntime>,
  ): Promise<AgentRuntime> {
    const runtime = await open()
    this.limitsRuntimes.add(runtime)
    void agentId
    return runtime
  }

  /**
   * Wraps any non-limits `ensureReady` call, marking the existing, starting, and returned runtime
   * as used outside plan-limit reads so it keeps the full 5-minute idle timer.
   */
  async ensureForOther(agentId: AgentId, open: () => Promise<AgentRuntime>): Promise<AgentRuntime> {
    this.noteOtherUse(agentId)
    const runtime = await open()
    this.noteOtherUse(agentId, runtime)
    return runtime
  }

  /** Marks `agentId`'s current or starting runtime as used outside plan-limit reads. */
  noteOtherUse(agentId: AgentId, runtime?: AgentRuntime): void {
    const slot = this.host.slots.get(agentId)
    const active = runtime ?? slot?.runtime
    if (active) this.otherUseRuntimes.add(active)
    const starting = slot?.starting
    if (starting && !this.watchedStarts.has(starting)) {
      this.watchedStarts.add(starting)
      void starting.then(
        (resolved) => {
          this.otherUseRuntimes.add(resolved)
          if (this.idleWarm.get(agentId)?.runtime === resolved) this.idleWarm.delete(agentId)
        },
        () => {},
      )
    }
    this.idleWarm.delete(agentId)
  }

  /** Arms or clears the idle timer for `slot` and trims excess quota-only warm programs. */
  sync(slot: Slot): void {
    const hooks = this.host.hooks()
    if (slot.runtime && hooks.liveSessions(slot.id) > 0) {
      this.otherUseRuntimes.add(slot.runtime)
    }
    const live = liveSessionCount(slot, hooks)
    if (live > 0 || !slot.runtime || slot.def.external?.keepRunning()) {
      if (slot.idleTimer) {
        clearTimeout(slot.idleTimer)
        slot.idleTimer = null
      }
      this.idleWarm.delete(slot.id)
      return
    }
    slot.idleTimer ??= setTimeout(() => {
      slot.idleTimer = null
      this.idleWarm.delete(slot.id)
      this.idleStopIfIdle(slot)
    }, this.host.timings.idleMs)
    this.noteIfIdleWarm(slot, false)
    this.trim()
  }

  /** Called once a plan-limits or background read on `agentId` finishes. */
  onReadFinished(agentId: AgentId, touch = true): void {
    if (this.host.stopped()) return
    const slot = this.host.slots.get(agentId)
    if (!slot) {
      this.idleWarm.delete(agentId)
      return
    }
    if (slot.runtime && this.host.hooks().liveSessions(slot.id) > 0) {
      this.otherUseRuntimes.add(slot.runtime)
      this.idleWarm.delete(slot.id)
    }
    this.noteIfIdleWarm(slot, touch)
    this.trim()
  }

  /** Drops tracked entries on host shutdown. */
  clear(): void {
    this.idleWarm.clear()
  }

  private isQuotaOnly(runtime: AgentRuntime): boolean {
    return this.limitsRuntimes.has(runtime) && !this.otherUseRuntimes.has(runtime)
  }

  private activeRunOf(slot: Slot): Promise<unknown> | null {
    return (
      slot.limitsRun ??
      slot.providersRun ??
      slot.balanceRun ??
      slot.resetsRun ??
      slot.optionsRun ??
      slot.firstOptionsRun ??
      slot.signInCheck
    )
  }

  private isSigningIn(slot: Slot): boolean {
    return Boolean(slot.signInAbort || slot.signInCheck || this.host.isSigningIn?.(slot))
  }

  private watchRun(slot: Slot, run: Promise<unknown>): void {
    if (this.watchedRuns.has(run)) return
    this.watchedRuns.add(run)
    void run
      .then(
        () => {},
        () => {},
      )
      .finally(() => {
        queueMicrotask(() => this.onReadFinished(slot.id, false))
      })
  }

  private noteIfIdleWarm(slot: Slot, touch: boolean): void {
    const runtime = slot.runtime
    if (!runtime || !slot.idleTimer || slot.def.external?.keepRunning()) {
      this.idleWarm.delete(slot.id)
      return
    }
    if (!this.isQuotaOnly(runtime)) {
      this.idleWarm.delete(slot.id)
      return
    }
    if (liveSessionCount(slot, this.host.hooks()) > 0 || slot.starting || slot.stopping) {
      this.idleWarm.delete(slot.id)
      return
    }
    if (this.isSigningIn(slot)) {
      this.idleWarm.delete(slot.id)
      if (slot.signInCheck) this.watchRun(slot, slot.signInCheck)
      return
    }
    const activeRun = this.activeRunOf(slot)
    if (activeRun) {
      this.idleWarm.delete(slot.id)
      this.watchRun(slot, activeRun)
      return
    }
    const existing = this.idleWarm.get(slot.id)
    if (!existing || existing.runtime !== runtime || touch) {
      this.idleWarm.set(slot.id, { runtime, idleSeq: ++this.seq })
    }
  }

  private idleStopIfIdle(slot: Slot): void {
    if (this.host.stopped()) return
    const hooks = this.host.hooks()
    if (liveSessionCount(slot, hooks) === 0 && !slot.signInAbort) {
      this.host.deps.diagnostics.event(slot.id, 'idle stop')
      void this.host.stop(slot.id).catch(() => {})
    }
  }

  private trim(): void {
    if (this.host.stopped() || this.idleWarm.size <= this.maxWarm) return
    const hooks = this.host.hooks()
    const eligible: Array<{ slot: Slot; idleSeq: number }> = []
    for (const [agentId, entry] of [...this.idleWarm]) {
      const slot = this.host.slots.get(agentId)
      if (
        !slot ||
        slot.runtime !== entry.runtime ||
        !slot.idleTimer ||
        slot.def.external?.keepRunning() ||
        !this.isQuotaOnly(entry.runtime) ||
        liveSessionCount(slot, hooks) > 0 ||
        slot.starting ||
        slot.stopping ||
        this.isSigningIn(slot)
      ) {
        this.idleWarm.delete(agentId)
        if (slot?.signInCheck) this.watchRun(slot, slot.signInCheck)
        continue
      }
      const activeRun = this.activeRunOf(slot)
      if (activeRun) {
        this.idleWarm.delete(slot.id)
        this.watchRun(slot, activeRun)
        continue
      }
      eligible.push({ slot, idleSeq: entry.idleSeq })
    }
    if (eligible.length <= this.maxWarm) return
    eligible.sort((a, b) => a.idleSeq - b.idleSeq)
    const excess = eligible.length - this.maxWarm
    for (let i = 0; i < excess; i++) {
      const victim = eligible[i]!.slot
      this.idleWarm.delete(victim.id)
      if (victim.idleTimer) {
        clearTimeout(victim.idleTimer)
        victim.idleTimer = null
      }
      this.idleStopIfIdle(victim)
    }
  }
}
