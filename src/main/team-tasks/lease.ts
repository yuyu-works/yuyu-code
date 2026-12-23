// The lease of a run: the server's word that nobody else works on the task meanwhile. It is asked
// for again and again, and from the first time that no answer comes the run has to wait. The run
// ends here before the server may give the task away, by this computer's own clocks and counted
// from when the last answered request was sent.

import type { TeamRunHold } from '@shared/team-isolation'
import type { TeamTaskLease, TeamTaskStopReason } from '@shared/teams'

/** What the server grants each time, unless the member has to sign in again before that. */
export const LEASE_MS = 90_000
/** How long before the lease the run ends. */
const MARGIN_MS = 10_000
const BEAT_MS = 20_000
const JITTER_MS = 2_000
/** The server takes twelve requests a minute. */
const RETRY_MS = 6_000
const TICK_MS = 1_000
/** Ticks this far apart mean that the computer slept, or that its clock was set. */
const GAP_MS = 5_000

/** A moment on two clocks. One can be set; the other may stand still while the computer sleeps. */
export interface Moment {
  wall: number
  steady: number
}

export interface LeaseClock {
  now(): Moment
  /** Runs something again and again until the function it returns is called. */
  every(ms: number, run: () => void): () => void
}

export const systemClock: LeaseClock = {
  now: () => ({ wall: Date.now(), steady: performance.now() }),
  every: (ms, run) => {
    const timer = setInterval(run, ms)
    return () => clearInterval(timer)
  },
}

/** A lease as the server gave it, in the server's own time. */
export interface GrantedLease {
  expiresAt: number | null
  /** The member has to sign in again by then, and nothing new may be allowed until they have. */
  graceEndsAt: number | null
  reauthRequired: boolean
}

export type LeaseAnswer =
  | ({ kind: 'renewed' } & GrantedLease)
  /** Nobody knows. */
  | { kind: 'unanswered' }
  /** The server says that the run may not go on. */
  | { kind: 'over'; reason: TeamTaskStopReason | null }

export interface LeaseKeeperOptions {
  clock: LeaseClock
  /** When the request that got the lease was first sent, and what came of it. */
  sent: Moment
  lease: GrantedLease
  renew(): Promise<LeaseAnswer>
  /** Makes the run wait, or lets it go on. */
  hold(hold: TeamRunHold): void
  /** Ends the run. `expired`: this computer does it on its own, before the lease runs out. */
  end(cause: 'refused' | 'expired', reason: TeamTaskStopReason | null): void
  changed(): void
}

export class LeaseKeeper {
  private since: Moment
  /** How long after `since` the run ends. */
  private length = 0
  /** How far the server's clock is ahead of either of ours, from the last lease of full length. */
  private ahead: Moment | null = null
  private grace: number | null = null
  private wrappingUp = false
  private waiting = false
  private held: TeamRunHold = 'none'

  private asks = 0
  private asking = false
  private askedAt: Moment
  private pause: number
  private lastTick: Moment
  private readonly stopTicking: () => void
  private over = false

  constructor(private readonly options: LeaseKeeperOptions) {
    const { clock, sent } = options
    this.since = this.askedAt = sent
    this.pause = this.beat()
    this.lastTick = clock.now()
    this.take(sent, options.lease)
    this.stopTicking = clock.every(TICK_MS, () => this.tick())
  }

  get view(): TeamTaskLease {
    const { over, waiting, wrappingUp } = this
    return {
      state: over ? 'ended' : waiting ? 'retrying' : wrappingUp ? 'wrapping_up' : 'active',
      stopsAt: over ? null : this.since.wall + this.length,
      graceEndsAt: over ? null : this.grace,
    }
  }
  get hold(): TeamRunHold {
    return this.held
  }
  /** How long ago the lease in force was asked for. */
  get age(): number {
    return this.elapsed(this.since)
  }

  /** Something about the task has changed, so the server is asked without waiting for the beat. */
  soon(): void {
    this.pause = Math.min(this.pause, RETRY_MS)
  }

  /** The computer woke up. What the server says comes before anything else the run does. */
  resumed(): void {
    if (this.over) return
    // An answer to what was asked before the sleep says nothing about now.
    this.asks++
    this.asking = false
    this.pause = 0
    this.wait()
  }

  /** The run is over, so there is nothing left to keep. */
  close(): void {
    if (this.over) return
    this.over = true
    this.stopTicking()
  }

  private beat(): number {
    return BEAT_MS + (Math.random() * 2 - 1) * JITTER_MS
  }
  private elapsed(since: Moment): number {
    const { wall, steady } = this.options.clock.now()
    return Math.max(wall - since.wall, steady - since.steady)
  }

  private tick(): void {
    if (this.over) return
    const slept = this.elapsed(this.lastTick) > GAP_MS
    this.lastTick = this.options.clock.now()
    if (this.elapsed(this.since) >= this.length) return this.finish('expired', null)
    if (slept) this.resumed()
    if (!this.asking && this.elapsed(this.askedAt) >= this.pause) void this.ask()
  }

  private async ask(): Promise<void> {
    const ask = ++this.asks
    this.asking = true
    const sent = (this.askedAt = this.options.clock.now())
    const answer = await this.options.renew().catch((): LeaseAnswer => ({ kind: 'unanswered' }))
    if (this.over || ask !== this.asks) return
    this.asking = false
    if (answer.kind === 'over') return this.finish('refused', answer.reason)
    if (answer.kind === 'unanswered') {
      this.pause = RETRY_MS
      return this.wait()
    }
    this.pause = this.beat()
    this.take(sent, answer)
    // Asked for in time and answered too late, as by a computer that slept in between.
    if (this.elapsed(this.since) >= this.length) return this.finish('expired', null)
    this.waiting = false
    this.apply()
  }

  private take(sent: Moment, { expiresAt, graceEndsAt, reauthRequired }: GrantedLease): void {
    this.since = sent
    this.wrappingUp = reauthRequired || graceEndsAt !== null
    let length = LEASE_MS
    if (expiresAt !== null) {
      if (!this.wrappingUp) {
        const from = expiresAt - LEASE_MS
        this.ahead = { wall: from - sent.wall, steady: from - sent.steady }
      } else if (this.ahead) {
        // It ends with the time left to sign in, which may be less than a whole lease.
        const left = [
          expiresAt - this.ahead.wall - sent.wall,
          expiresAt - this.ahead.steady - sent.steady,
        ]
        length = Math.min(length, ...left)
      }
    }
    this.length = length - MARGIN_MS
    this.grace = graceEndsAt !== null && this.ahead ? graceEndsAt - this.ahead.wall : null
  }

  private wait(): void {
    this.waiting = true
    this.apply()
  }
  private apply(): void {
    const hold = this.waiting ? 'all' : this.wrappingUp ? 'confirmations' : 'none'
    if (hold !== this.held) {
      this.held = hold
      this.options.hold(hold)
    }
    this.options.changed()
  }

  private finish(cause: 'refused' | 'expired', reason: TeamTaskStopReason | null): void {
    this.close()
    this.options.end(cause, reason)
  }
}
