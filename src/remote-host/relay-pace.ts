// Keeps what one connection sends through a relay from holding up everyone else on it. Before 0.2.8
// a relay hands on one message after another whoever sent it, so a tap waits behind a message of
// everybody who sends a file. A sender sees that queue in how long its pings' answers take: once
// they come late it sends less, in smaller pieces, and while they come in time it goes back up.
// That asks nothing of the relay, and of the other side only that it answers pings. The next
// connection on the same way starts from what this one found out.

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
/** Where a pace starts on a way that no connection took lately. */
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
/**
 * A connection on a way that another one took lately opens with this long's worth of that one's
 * pace, as much as a relay lets a quiet one have at once. The rest waits for the answer to it.
 */
const OPENING_MS = 250
/** What even the smallest relays let through at once, so it takes no proof. */
const SURE_OPENING = 128 * 1024
/** So many may open at once, each as if it were alone: their pieces take PIECE_MS together. */
const STARTERS = 12
/** Smaller ones would get far too little beside those of somebody who has sent for a while. */
const MIN_FIRST_PIECE = 4 * 1024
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
  private pace = START_PACE
  /** How much goes at once at a pace from before, until an answer tells whether that still holds. */
  private opening = 0
  /** The most that arrived in time within SPEED_MS, and while opening all that did. */
  private most = 0
  private arrived = 0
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
    const network = options.way ? addresses() : null
    this.way = network === null ? null : `${options.way} ${network}`
    const past = this.way === null ? undefined : pastOf(this.way)
    if (!past || past.pace <= START_PACE) return
    this.most = past.most
    // A pace may have grown past anything that went at it.
    this.pace = Math.min(past.pace, Math.max(SURE_OPENING, past.most) / OPENING_MS)
    this.opening = this.pace * OPENING_MS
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
    this.lookForBreak()
    this.pingedAt = performance.now()
    this.pingedAfter = this.sent
    this.pings.push({ at: this.pingedAt, sent: this.sent, busyFrom: this.busyFrom })
  }

  /** The answer to the oldest ping came. */
  answered(): void {
    const ping = this.pings.shift()
    if (!ping) return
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
      // What an opening sends at once queues as well, which is no jump of the way.
      jump: last && !this.opening ? took - last.took - (ping.at - last.pingedAt) / 2 : 0,
    })
    this.usual = Math.min(...this.answers.map((answer) => answer.took))
    const jump = Math.max(0, ...this.answers.map((answer) => answer.jump))
    this.slack = LATE_MS + Math.min(MAX_JUMP_MS, jump)
    this.quickest = Math.min(this.quickest, took)

    const queued = took - this.usual
    const opened = this.opening > 0 && ping.sent >= this.opening
    if (queued > this.slack) {
      return opened ? this.fall(this.opening / queued, now) : this.late(ping)
    }
    this.lateFrom = null
    const from = this.answers.findLast((answer) => now - answer.at >= SPEED_MS) ?? this.answers[0]!
    this.most = Math.max(this.most, ping.sent - from.sent)
    if (this.opening) {
      this.arrived = ping.sent
      if (opened) this.opening = 0
      this.wake?.()
    }
    if (ping.at < this.changedAt) return
    this.falling = false
    if (queued > this.slack / 2) return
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
      const waitMs = this.waitMs(now)
      if (waitMs <= 0) return
      this.held = true
      const ms = Math.ceil(Math.min(waitMs, LOOK_MS))
      await this.sleep(ms, signal)
      busy = performance.now() - now - ms > CATCH_UP_MS
    }
  }

  /** How long the next piece waits before it looks again. It goes once that is 0 or less. */
  private waitMs(now: number): number {
    if (this.stillOnItsWay(now)) return LOOK_AGAIN_MS
    if (!this.opening) return this.nextAt - now
    // What arrived in time shows that as much again may go.
    if (this.sent < this.opening + 2 * this.arrived) return 0
    if (this.pingedAfter < this.sent) this.options.ping()
    return LOOK_AGAIN_MS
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
  private piece(left: number): number {
    // A relay that was quiet let some of `most` through at once, on top of its speed.
    const most = this.opening
      ? Math.max(MIN_FIRST_PIECE, ((this.most / (SPEED_MS + OPENING_MS)) * PIECE_MS) / STARTERS)
      : Math.max(MIN_PIECE, this.pace * PIECE_MS)
    let size = 2 ** Math.floor(Math.log2(Math.min(MAX_PIECE, most)))
    while (size > MIN_PIECE && left <= 0.75 * size) size /= 2
    return Math.min(left, streamBytesWithin(size))
  }

  private pingWhenDue(): void {
    const unasked = this.sent - this.pingedAfter
    // Halfway, so that one that is alone hears back before it has to wait.
    if (this.opening && unasked >= this.opening / 2) return this.options.ping()
    const every = !this.everFell || this.falling || this.lateFrom !== null ? CLOSELY : WIDELY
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
      // Nothing tells how fast the line is, so a pace above the first one starts over. An opening
      // waits for its answer instead: of many at once, all would start over and find no queue.
      if (this.opening || this.pace <= START_PACE) return
      this.pace = START_PACE
      this.changedAt = now
      this.lateFrom = null
      return
    }
    this.fall(through, now)
  }

  /** Goes on at a little less than what got `through`, after what is still on its way. */
  private fall(through: number, now: number): void {
    const last = this.answers.at(-1)!
    // How long what is on its way still takes, but for the way itself.
    const queued = (this.sent - last.sent) / through - (now - last.at) - this.quickest
    this.nextAt = Math.max(this.nextAt, now + Math.min(MAX_PAUSE_MS, Math.max(0, queued)))
    this.pace = through * FALL
    // An opening goes in small pieces, so beside larger ones it got less than its share.
    if (!this.opening) this.growth = Math.max(MIN_GROWTH, this.growth / GROWTH_FALL)
    this.opening = 0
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
