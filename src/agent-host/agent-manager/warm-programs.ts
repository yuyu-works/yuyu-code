// Caps idle programs started without a user session (such as for plan-limit reads) while keeping
// the normal 5-minute idle timer for programs that have served a user session.

import type { AgentId } from '@shared/thread'
import type { Diagnostics } from '../diagnostics'
import type { AgentRuntime, AgentSessionHooks, AgentTimings } from './deps'
import { liveSessionCount } from './hidden-activity'
import type { Slot } from './slot'

/** Maximum idle programs kept warm when they have never served a user session. */
export const MAX_IDLE_WARM_PROGRAMS = 3

export interface WarmProgramsHost {
  readonly slots: ReadonlyMap<AgentId, Slot>
  readonly timings: Pick<AgentTimings, 'idleMs'>
  readonly diagnostics: Pick<Diagnostics, 'event'>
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
 * more than `maxWarm` programs that have never had a user session are sitting idle.
 */
export class WarmPrograms {
  private readonly usedBySession = new WeakSet<AgentRuntime>()
  private readonly watchedRuns = new WeakSet<Promise<unknown>>()
  private readonly idleWarm = new Map<AgentId, IdleWarmEntry>()
  private seq = 0

  constructor(
    private readonly host: WarmProgramsHost,
    private readonly maxWarm = MAX_IDLE_WARM_PROGRAMS,
  ) {}

  /** Records that `slot`'s current runtime has served at least one user session. */
  noteSession(slot: Slot): void {
    if (slot.runtime && this.host.hooks().liveSessions(slot.id) > 0) {
      this.usedBySession.add(slot.runtime)
      this.idleWarm.delete(slot.id)
    }
  }

  /** Arms or clears the idle timer for `slot` and trims excess quota-only warm programs. */
  sync(slot: Slot): void {
    const hooks = this.host.hooks()
    if (slot.runtime && hooks.liveSessions(slot.id) > 0) {
      this.usedBySession.add(slot.runtime)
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
    this.noteSession(slot)
    this.noteIfIdleWarm(slot, touch)
    this.trim()
  }

  /** Drops tracked entries on host shutdown. */
  clear(): void {
    this.idleWarm.clear()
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
    if (this.usedBySession.has(runtime)) {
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
      this.host.diagnostics.event(slot.id, 'idle stop')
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
        this.usedBySession.has(entry.runtime) ||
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
        this.idleWarm.delete(agentId)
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
