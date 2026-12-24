// Keeps what one connection sends through a relay from holding up everyone else on it. Before 0.2.8
// a relay hands on one message after another whoever sent it, so a tap waits behind a message of
// everybody who sends a file. A sender sees that queue in how long its pings' answers take. It
// begins in small pieces, about twice as many each round trip, until answers come late. From then on
// it has a pace, found by what arrives meanwhile: while answers come late it sends less, in smaller
// pieces, and while they come in time it goes back up. That asks nothing of the relay, and of the
// other side only that it answers pings. The next connection on the same way starts from what this
// one found out.

import os from 'node:os'
import { streamBytesWithin } from '@shared/remote/channel'
import type { LaneTarget } from '@shared/remote/data-lane'
import type { StreamRateLimiter } from '@shared/remote/stream-mux'
import {
  REMOTE_DESKTOP_CONTROL_CHANNEL,
  REMOTE_DESKTOP_VIDEO_CHANNEL,
} from '@shared/remote-desktop'

/** An answer is late when it takes this much longer than the quickest of the last MEMORY_MS. */
const LATE_MS = 120
/** What answers jump by on their own comes on top, up to this much: a queue grows bit by bit. */
const MAX_JUMP_MS = 250
/** The pace falls once answers have been late for this long, not for one that was. */
const LATE_FOR_MS = 300
/** Longer than any queue lasts, and short enough to get used to a route that became longer. */
const MEMORY_MS = 8_000

// Paces are in bytes a millisecond, which is kB/s.
/** Anything slower may only show how little there was to send. */
const TRICKLE = 128
/** What falls is not the pace itself but what got through, to this share of it. */
const FALL = 0.9
/** The pace grows by a share of itself a second, which doubles while answers come in time. */
const MIN_GROWTH = 0.05
const MAX_GROWTH = 10
const GROWTH_DOUBLES_MS = 500
const GROWTH_FALL = 64

/**
 * How long a piece takes at the pace, one with another. However many send, their pieces then queue
 * about this long at the relay, where whatever passes waits behind one of each.
 */
const PIECE_MS = 40
const MIN_PIECE = 2 * 1024
const MAX_PIECE = 64 * 1024
/** Without a pace it takes this long on the whole line: a dozen may begin at once. */
const FIRST_PIECE_MS = 7
/** Smaller ones would get far too little beside those of somebody who has sent for a while. */
const MIN_FIRST_PIECE = 4 * 1024
/** What goes at once at first, which even the smallest relays let through at once. */
const OPENING = 128 * 1024
/** Or this long's worth of the last connection's pace: what a relay lets a quiet one have at once. */
const OPENING_MS = 250
/** What a timer that fires late may catch up on. */
const CATCH_UP_MS = 30
/** The longest wait for what was sent before the pace fell, by the pace it got through at. */
const MAX_PAUSE_MS = 2_000

/** Every how many milliseconds and bytes a ping goes: closely when it matters, or else widely. */
const CLOSELY = { ms: 50, bytes: 8 * 1024 }
const WIDELY = { ms: 100, bytes: 16 * 1024 }
/** A ping also goes with the next piece after this long, however little was sent. */
const PING_MS = 1_000

/** What got through is measured over at least this long, up to an answer of the last while. */
const SPEED_MS = 500
const SPEED_MEMORY_MS = 1_500

/** What the last connection on a way found out. It stays in this process, and only for PAST_MS. */
interface Past {
  at: number
  pace: number
  most: number
}

const PAST_MS = 10 * 60_000
const pasts = new Map<string, Past>()

function pastOf(way: string): Past | undefined {
  for (const [other, { at }] of pasts) if (Date.now() - at > PAST_MS) pasts.delete(other)
  return pasts.get(way)
}

/** This computer's addresses, which change with the network it is on. Null if it cannot tell. */
function addresses(): string | null {
  try {
    return Object.values(os.networkInterfaces())
      .flatMap((some) => some ?? [])
      .filter(({ internal, scopeid }) => !internal && !scopeid)
      .map(({ address }) => address)
      .sort()
      .join(' ')
  } catch {
    return null
  }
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
  /** The relay and who is behind it, for the next connection there to start from this one. */
  way?: string | null
}

/** What someone watches or steers as it happens, which sets its own speed. */
function isLive(target: LaneTarget): boolean {
  return target.kind === 'core'
    ? target.service === 'computer-live'
    : target.channel === REMOTE_DESKTOP_CONTROL_CHANNEL ||
        target.channel === REMOTE_DESKTOP_VIDEO_CHANNEL
}

/** The pace of one connection through a relay, for everything on it but what is live. */
export class RelayPace implements StreamRateLimiter {
  private readonly way: string | null
  /** Infinite until `find` has found it. */
  private pace = Infinity
  private readonly opening: number
  /** What had been sent when it began to go without a pace. */
  private beganAt = 0
  /** How much of what went since arrived in time, or late but with nothing left on its way. */
  private arrived = 0
  /** The most that arrived in time within SPEED_MS. */
  private most = 0
  private growth = MAX_GROWTH
  private grewAt = 0
  /** Whether a piece waited since the pace last grew: if none did, more of it would do nothing. */
  private held = false
  private nextAt = -Infinity
  /** By how much of a frame the pieces so far were smaller than they should be on average. */
  private lacking = 0
  private sent = 0
  /** Since when each piece came before the pace let it go, so that nothing else held them up. */
  private busyFrom = -Infinity

  private readonly pings: Ping[] = []
  private pingedAt = -Infinity
  private pingedAfter = 0
  private answers: Answer[] = []
  /** The quickest answer of the last MEMORY_MS, and how much later one is late. */
  private usual = Infinity
  private slack = LATE_MS
  /** When the ping went that the late answers began with, or null while they come in time. */
  private lateFrom: number | null = null
  /** When the pace last fell. Answers to pings before that tell of the pace before. */
  private fellAt = -Infinity
  /** The first of the answers that are late now, while there is no pace. */
  private firstLate: { at: number; sent: number } | null = null

  private turns: Promise<unknown> = Promise.resolve()
  private wake: (() => void) | null = null
  private closed = false

  constructor(private readonly options: RelayPaceOptions) {
    const network = options.way ? addresses() : null
    this.way = network === null ? null : `${options.way} ${network}`
    const past = this.way === null ? undefined : pastOf(this.way)
    this.most = past?.most ?? 0
    // A pace may have grown past anything that went at it.
    this.opening = Math.max(OPENING, Math.min((past?.pace ?? 0) * OPENING_MS, this.most))
  }

  async acquire(bytes: number, signal?: AbortSignal, target?: LaneTarget): Promise<number> {
    const { limiter } = this.options
    if (target && isLive(target)) return (await limiter?.acquire(bytes, signal)) ?? bytes
    const go = async (): Promise<number> => {
      this.lookForBreak()
      await this.turn(signal)
      if (this.closed || signal?.aborted) return 0
      const piece = this.piece(bytes)
      await limiter?.acquire(piece, signal)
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
    this.closed = true
    if (this.way !== null && this.sent > 0) {
      pasts.set(this.way, { at: Date.now(), pace: this.pace, most: this.most })
    }
    this.wake?.()
    this.options.limiter?.close?.()
  }

  /** A ping goes now, after everything the pace let through. */
  pinged(): void {
    this.pingedAt = performance.now()
    this.pingedAfter = this.sent
    this.pings.push({ at: this.pingedAt, sent: this.sent, busyFrom: this.busyFrom })
  }

  /** The answer to the oldest ping came. */
  answered(): void {
    const ping = this.pings.shift()
    if (!ping) return
    this.learn(ping)
    // The piece that waits may go by now, or sooner than it was told.
    this.wake?.()
  }

  private learn(ping: Ping): void {
    const now = performance.now()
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
    this.slack = LATE_MS + Math.min(MAX_JUMP_MS, jump)

    const queued = took - this.usual
    if (queued > this.slack) return this.pace === Infinity ? this.find(ping, now) : this.late(ping)
    this.lateFrom = null
    const from = this.answers.findLast((answer) => now - answer.at >= SPEED_MS) ?? this.answers[0]!
    this.most = Math.max(this.most, ping.sent - from.sent)
    this.arrive(ping)
    if (queued > this.slack / 2) return
    if (this.held) this.grow(Math.min(1_000, now - this.grewAt))
    this.held = false
    this.grewAt = now
  }

  private arrive(ping: Ping): void {
    this.arrived = Math.max(0, ping.sent - this.beganAt)
    this.firstLate = null
  }

  /** Finds the pace once what was on its way when answers got late takes a while to arrive. */
  private find(ping: Ping, now: number): void {
    if (this.firstLate) {
      const ms = now - this.firstLate.at
      const bytes = ping.sent - this.firstLate.sent
      // What went since may be all there was to send, and a relay that stood still tells nothing.
      if (ping.at > this.firstLate.at || ms > SPEED_MEMORY_MS) this.firstLate = null
      else if (ms >= LATE_FOR_MS && bytes >= CLOSELY.bytes) return this.fall(bytes / ms, now)
    }
    // Less than that queues nowhere, so then others hold it up, or the way does.
    if (this.sent - ping.sent >= OPENING / 2) this.firstLate ??= { at: now, sent: ping.sent }
    if (this.pings.length === 0) this.arrive(ping)
  }

  /** Settles once the next piece may go, or need not any more. */
  private async turn(signal?: AbortSignal): Promise<void> {
    while (!this.closed && !signal?.aborted) {
      this.lookForLate()
      const waitMs = this.waitMs()
      if (waitMs <= 0) return
      this.held = true
      await this.sleep(waitMs, signal)
    }
  }

  /** In how long the next piece may go, or Infinity if an answer has to come first. */
  private waitMs(): number {
    const now = performance.now()
    const [oldest] = this.pings
    // While what went before the pace fell is late, more would only join that queue.
    if (oldest && oldest.at < this.fellAt && now - oldest.at > this.usual + this.slack) {
      return Infinity
    }
    if (this.pace < Infinity) return this.nextAt - now
    return this.sent - this.beganAt < this.opening + 2 * this.arrived ? 0 : Infinity
  }

  private sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const wake = (): void => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', wake)
        this.wake = null
        resolve()
      }
      const timer = ms < Infinity ? setTimeout(wake, Math.ceil(ms)) : undefined
      signal?.addEventListener('abort', wake, { once: true })
      this.wake = wake
    })
  }

  /** How much of `left` goes next: what fills a frame, since padding takes as long as data. */
  private piece(left: number): number {
    // A relay that was quiet let some of `most` through at once, on top of its speed.
    const wanted =
      this.pace === Infinity
        ? Math.max(MIN_FIRST_PIECE, (this.most / (SPEED_MS + OPENING_MS)) * FIRST_PIECE_MS)
        : Math.max(MIN_PIECE, this.pace * PIECE_MS)
    const mean = Math.min(MAX_PIECE, wanted)
    let size = 2 ** Math.floor(Math.log2(mean))
    // The next larger frame is twice as large. With the smaller ones alone, too little would get
    // through beside others to keep up the pace, which would then fall and stay low.
    this.lacking += mean / size - 1
    if (this.lacking >= 1) {
      this.lacking -= 1
      size *= 2
    }
    while (size > MIN_PIECE && left <= 0.75 * size) size /= 2
    return Math.min(left, streamBytesWithin(size))
  }

  private pingWhenDue(): void {
    const unasked = this.sent - this.pingedAfter
    const early = this.pace === Infinity
    // Enough of them that one that is alone hears back before it has to wait.
    if (early && unasked >= (this.opening + this.arrived) / 8) return this.options.ping()
    const every = early || this.lateFrom !== null ? CLOSELY : WIDELY
    const waited = performance.now() - this.pingedAt
    if (waited < every.ms) return
    if (unasked >= every.bytes || waited > PING_MS) this.options.ping()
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

  private grow(ms: number): void {
    this.pace *= 1 + (this.growth * ms) / 1_000
    this.growth = Math.min(MAX_GROWTH, this.growth * 2 ** (ms / GROWTH_DOUBLES_MS))
    // The piece that waits was told how long by the pace before, which may have been far slower.
    const most = Math.max(2 * PIECE_MS, MIN_PIECE / this.pace)
    this.nextAt = Math.min(this.nextAt, performance.now() + most)
  }

  private late(ping: Ping): void {
    if (this.pace === Infinity || ping.at < this.fellAt) return
    this.lateFrom ??= ping.at
    if (ping.at - this.lateFrom < LATE_FOR_MS) return
    const now = performance.now()
    const through = this.gotThrough(now)
    // Nothing tells how fast the line is, so that has to be found again.
    if (through !== null) return this.fall(through, now)
    this.pace = Infinity
    this.beganAt = this.sent
    this.arrived = 0
  }

  /** Goes on at a little less than what got `through`, after what is still on its way. */
  private fall(through: number, now: number): void {
    const last = this.answers.at(-1)!
    // How long what is on its way still takes, but for the way itself.
    const queued = (this.sent - last.sent) / through - (now - last.at) - this.usual
    this.nextAt = Math.max(this.nextAt, now + Math.min(MAX_PAUSE_MS, Math.max(0, queued)))
    this.pace = through * FALL
    this.growth = Math.max(MIN_GROWTH, this.growth / GROWTH_FALL)
    this.grewAt = now
    this.fellAt = now
    this.lateFrom = null
  }

  /**
   * The best pace lately at which what this side sent arrived. Around a break that only tells how
   * little there was to send, so a TRICKLE counts just within a time without any. Null if none
   * counts.
   */
  private gotThrough(now: number): number | null {
    let best = 0
    for (const { at, sent, busyFrom } of this.answers) {
      if (at < now - SPEED_MEMORY_MS) continue
      const from = this.answers.findLast((answer) => at - answer.at >= SPEED_MS)
      // Without an answer for that long, the relay stood still.
      if (!from || at - from.at > SPEED_MEMORY_MS) continue
      const speed = (sent - from.sent) / (at - from.at)
      if (speed > TRICKLE || from.pingedAt >= busyFrom) best = Math.max(best, speed)
    }
    return best || null
  }
}
