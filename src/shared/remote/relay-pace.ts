// Keeps what one connection sends through a relay from holding up everyone else on it. Before 0.2.8
// a relay hands on one message after another whoever sent it, so a tap waits behind a message of
// everybody who sends a file. A sender sees that queue in how long its pings' answers take: once
// they come late it sends less, in smaller pieces, and while they come in time it goes back up.
// That asks nothing of the relay, and of the other side only that it answers pings.

import { streamBytesWithin } from '@shared/remote/channel'
import type { LaneTarget } from '@shared/remote/data-lane'
import type { StreamRateLimiter } from '@shared/remote/stream-mux'
import {
  REMOTE_DESKTOP_CONTROL_CHANNEL,
  REMOTE_DESKTOP_VIDEO_CHANNEL,
} from '@shared/remote-desktop'
import type { SessionVia } from './sessions'

export type DataLaneRouteKind = SessionVia | 'rd-relay'

/**
 * Whether what goes this way gives way to others. The main relay has no queue to keep short, and an
 * `official-relay` lets those who send take turns. The official nodes of the community group are
 * `community-relay` like any other there, and give way as well.
 */
export function givesWay(route: DataLaneRouteKind): boolean {
  return route === 'community-relay' || route === 'own-relay'
}

/** An answer is late when it takes this much longer than the quickest of the last MEMORY_MS. */
const LATE_MS = 120
/** What answers jump by on their own comes on top, up to this much: a queue grows bit by bit. */
const MAX_JUMP_MS = 250
// A main connection tap joins its own outgoing queue as well as the relay queue. Reserve
// half the delay budget for each, including the allowance for jitter.
const UPLOAD_LATE_MS = LATE_MS / 2
/** The pace falls once answers have been late for this long, not for one that was. */
const LATE_FOR_MS = 300
/** Longer than any queue lasts, and short enough to get used to a route that became longer. */
const MEMORY_MS = 8_000

// Paces are in bytes a millisecond, which is kB/s.
const START_PACE = 128
/** What falls is not the pace itself but what got through, to this share of it. */
const FALL = 0.9
/** The pace grows by a share of itself a second, which doubles while answers come in time. */
const MIN_GROWTH = 0.05
const MAX_GROWTH = 10
const GROWTH_DOUBLES_MS = 500
const GROWTH_FALL = 64
/** And by this much a second, so that a slow one catches up with the others. */
const STEADY_GROWTH = 4

/**
 * The most a piece takes at the pace. However many send, their pieces then queue about this long
 * at the relay, where whatever passes waits behind one of each.
 */
const PIECE_MS = 70
const MIN_PIECE = 2 * 1024
const MAX_PIECE = 64 * 1024
/** What a timer that fires late may catch up on. */
const CATCH_UP_MS = 30
/** The longest wait for what was sent before the pace fell, by the pace it got through at. */
const MAX_PAUSE_MS = 2_000
/** How often a piece that waits looks again whether an answer is late, and whether one came. */
const LOOK_MS = 100
const LOOK_AGAIN_MS = 20

/** Every how many milliseconds and bytes a ping goes: closely when it matters, or else widely. */
const CLOSELY = { ms: 50, bytes: 8 * 1024 }
const WIDELY = { ms: 100, bytes: 16 * 1024 }
/** A ping also goes with the next piece after this long, however little was sent. */
const PING_MS = 1_000

/** What got through is measured over at least this long, up to an answer of the last while. */
const SPEED_MS = 500
const SPEED_MEMORY_MS = 1_500

export interface PaceMemory {
  initial?: number
  sample(now: number): void
  save(pace: number, falling: boolean): void
}

interface Ping {
  at: number
  /** The bytes that went before it, all of which have arrived once it is answered. */
  sent: number
  /** Since when they had gone without a break. */
  busyFrom: number
}

interface Answer {
  /** When its ping went, after how many bytes, and since when those had gone without a break. */
  pingedAt: number
  sent: number
  busyFrom: number
  at: number
  took: number
  /** How much longer it took than the one before, beyond what a queue grows by meanwhile. */
  jump: number
}

export interface RelayPaceOptions {
  /** Pings the other side; whoever pings on this connection tells `pinged`. */
  ping(): void
  /** Another limit, which what the pace lets through then waits for. */
  limiter?: StreamRateLimiter | null
  memory?: PaceMemory
  /** Taps on the same socket also wait behind its own outgoing bytes. */
  interactive?: boolean
}

/** What someone watches or steers as it happens, which sets its own speed. */
function isLive(target: LaneTarget): boolean {
  return target.kind === 'core'
    ? target.service === 'computer-live'
    : target.channel === REMOTE_DESKTOP_CONTROL_CHANNEL ||
        target.channel === REMOTE_DESKTOP_VIDEO_CHANNEL ||
        target.channel === 'rd/audio'
}

/** The pace of one connection through a relay, for everything on it but what is live. */
export class RelayPace implements StreamRateLimiter {
  private pace = START_PACE
  private growth = MAX_GROWTH
  private grewAt = 0
  /** Whether a piece waited since the pace last grew: if none did, more of it would do nothing. */
  private held = false
  private nextAt = -Infinity
  private sent = 0
  /** Since when each piece came before the pace let it go, so that nothing else held them up. */
  private busyFrom = -Infinity

  private readonly pings: Ping[] = []
  private pingedAt = -Infinity
  private pingedAfter = 0
  private answers: Answer[] = []
  /** The quickest answer of the last MEMORY_MS, how much later one is late, and the quickest yet. */
  private usual = Infinity
  private slack = LATE_MS
  private quickest = Infinity
  /** When the ping went that the late answers began with, or null while they come in time. */
  private lateFrom: number | null = null
  /** Answers to pings before this tell of the pace before it. */
  private changedAt = -Infinity
  private everFell = false
  /** The pace fell, and no answer since has come in time. */
  private falling = false

  private turns: Promise<unknown> = Promise.resolve()
  private wake: (() => void) | null = null
  private closed = false

  constructor(private readonly options: RelayPaceOptions) {
    this.pace = Math.max(START_PACE, options.memory?.initial ?? START_PACE)
  }

  async acquire(bytes: number, signal?: AbortSignal, target?: LaneTarget): Promise<number> {
    const { limiter } = this.options
    if (target && isLive(target)) return (await limiter?.acquire(bytes, signal)) ?? bytes
    const go = async (): Promise<number> => {
      this.lookForBreak()
      await this.turn(signal)
      if (this.closed || signal?.aborted) return 0
      // Until the first answer, a dozen returning senders may all share the same queue.
      const piece = this.piece(bytes, this.quickest === Infinity ? START_PACE : this.pace)
      await limiter?.acquire(piece, signal)
      if (this.closed || signal?.aborted) return 0
      this.nextAt = Math.max(this.nextAt, performance.now() - CATCH_UP_MS) + piece / this.pace
      // After that, or it would take a turn that came late for a break.
      this.pingWhenDue()
      this.sent += piece
      return piece
    }
    const turn = this.turns.then(go, go)
    this.turns = turn.catch(() => {})
    return turn
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    if (this.sent) this.options.memory?.save(this.pace, this.falling)
    this.wake?.()
    this.options.limiter?.close?.()
  }

  /** A ping goes now, after everything the pace let through. */
  pinged(): void {
    this.lookForBreak()
    this.pingedAt = performance.now()
    this.pingedAfter = this.sent
    this.pings.push({ at: this.pingedAt, sent: this.sent, busyFrom: this.busyFrom })
  }

  /** The answer to the oldest ping came. */
  answered(): void {
    if (this.closed) return
    const ping = this.pings.shift()
    if (!ping) return
    const now = performance.now()
    this.options.memory?.sample(now)
    const took = now - ping.at
    const last = this.answers.at(-1)
    this.answers = this.answers.filter((answer) => answer.at >= now - MEMORY_MS)
    this.answers.push({
      pingedAt: ping.at,
      sent: ping.sent,
      busyFrom: ping.busyFrom,
      at: now,
      took,
      jump: last ? took - last.took - (ping.at - last.pingedAt) / 2 : 0,
    })
    this.usual = Math.min(...this.answers.map((answer) => answer.took))
    const jump = Math.max(0, ...this.answers.map((answer) => answer.jump))
    this.slack = this.options.interactive
      ? UPLOAD_LATE_MS + Math.min(UPLOAD_LATE_MS, jump)
      : LATE_MS + Math.min(MAX_JUMP_MS, jump)
    this.quickest = Math.min(this.quickest, took)

    if (took > this.usual + this.slack) return this.late(ping)
    this.lateFrom = null
    if (ping.at < this.changedAt) return
    this.falling = false
    if (took > this.usual + this.slack / 2) return
    if (this.held) this.grow(Math.min(1_000, now - this.grewAt))
    this.held = false
    this.grewAt = now
    if (!this.everFell) this.changedAt = now
  }

  /** Settles once the next piece may go, or need not any more. */
  private async turn(signal?: AbortSignal): Promise<void> {
    let busy = false
    while (!this.closed && !signal?.aborted) {
      // A timer that fired late kept answers waiting as well, so pings may only seem unanswered.
      if (!busy) this.lookForLate()
      const now = performance.now()
      const waitMs = this.stillOnItsWay(now) ? LOOK_AGAIN_MS : this.nextAt - now
      if (waitMs <= 0) return
      this.held = true
      const ms = Math.ceil(Math.min(waitMs, LOOK_MS))
      await this.sleep(ms, signal)
      busy = performance.now() - now - ms > CATCH_UP_MS
    }
  }

  private sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const wake = (): void => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', wake)
        this.wake = null
        resolve()
      }
      const timer = setTimeout(wake, ms)
      signal?.addEventListener('abort', wake, { once: true })
      this.wake = wake
    })
  }

  /** How much of `left` goes next: what fills a frame, since padding takes as long as data. */
  private piece(left: number, pace: number): number {
    const most = Math.min(MAX_PIECE, Math.max(MIN_PIECE, pace * PIECE_MS))
    let size = 2 ** Math.floor(Math.log2(most))
    while (size > MIN_PIECE && left <= 0.75 * size) size /= 2
    return Math.min(left, streamBytesWithin(size))
  }

  private pingWhenDue(): void {
    const every = !this.everFell || this.falling || this.lateFrom !== null ? CLOSELY : WIDELY
    const waited = performance.now() - this.pingedAt
    if (waited < every.ms) return
    if (this.sent - this.pingedAfter >= every.bytes || waited > PING_MS) this.options.ping()
  }

  /** Notices that a piece could have gone a while ago, but none came. */
  private lookForBreak(): void {
    const now = performance.now()
    if (now - this.nextAt > CATCH_UP_MS) this.busyFrom = now
  }

  /** Counts the pings that are late already, though their answers may take much longer. */
  private lookForLate(): void {
    const now = performance.now()
    for (const ping of this.pings) {
      if (now - ping.at <= this.usual + this.slack) return
      this.late(ping)
    }
  }

  /** Whether what went before the pace fell has not arrived; more would only join that queue. */
  private stillOnItsWay(now: number): boolean {
    const oldest = this.pings[0]
    return (
      this.falling &&
      oldest !== undefined &&
      oldest.at < this.changedAt &&
      now - oldest.at > this.usual + this.slack
    )
  }

  private grow(ms: number): void {
    const seconds = ms / 1_000
    this.pace += Math.min(this.pace, (STEADY_GROWTH + this.pace * this.growth) * seconds)
    this.growth = Math.min(MAX_GROWTH, this.growth * 2 ** (ms / GROWTH_DOUBLES_MS))
    // The piece that waits was told how long by the pace before, which may have been far slower.
    const most = Math.max(PIECE_MS, MIN_PIECE / this.pace)
    this.nextAt = Math.min(this.nextAt, performance.now() + most)
  }

  private late(ping: Ping): void {
    if (ping.at < this.changedAt) return
    this.lateFrom ??= ping.at
    if (ping.at - this.lateFrom < LATE_FOR_MS) return
    const now = performance.now()
    const through = this.gotThrough(now)
    if (through === null) {
      // Nothing tells how fast the line is, so a pace above the first one starts over.
      if (this.pace <= START_PACE) return
      this.pace = START_PACE
      this.changedAt = now
      this.lateFrom = null
      return
    }
    const last = this.answers.at(-1)!
    // How long what is on its way still takes, but for the way itself.
    const queued = (this.sent - last.sent) / through - (now - last.at) - this.quickest
    this.nextAt = Math.max(this.nextAt, now + Math.min(MAX_PAUSE_MS, Math.max(0, queued)))
    this.fall(through, now)
  }

  /** No probes go while the writer waits for a full buffer to empty. A long drain gives
   * the same evidence as a run of late replies, even if the very next ping is quick. */
  drained(bytes: number, since: number): void {
    const now = performance.now()
    if (this.closed || since < this.changedAt || now - since < LATE_FOR_MS) return
    const through = bytes / (now - since)
    if (through >= this.pace) return
    this.nextAt = now
    this.fall(through, now)
  }

  private fall(through: number, now: number): void {
    this.pace = through * FALL
    this.growth = Math.max(MIN_GROWTH, this.growth / GROWTH_FALL)
    this.grewAt = now
    this.changedAt = this.nextAt
    this.busyFrom = this.nextAt
    this.lateFrom = null
    this.everFell = true
    this.falling = true
  }

  /**
   * The best pace lately at which what this side sent arrived, never above its own. Around a break
   * that only tells how little there was to send, so one below START_PACE counts just within a time
   * without any. Null if none counts.
   */
  private gotThrough(now: number): number | null {
    let best = 0
    for (const { at, sent, busyFrom } of this.answers) {
      if (at < now - SPEED_MEMORY_MS) continue
      const from = this.answers.findLast((answer) => at - answer.at >= SPEED_MS)
      if (!from) continue
      const speed = (sent - from.sent) / (at - from.at)
      if (speed > START_PACE || from.pingedAt >= busyFrom) best = Math.max(best, speed)
    }
    return best ? Math.min(this.pace, best) : null
  }
}
