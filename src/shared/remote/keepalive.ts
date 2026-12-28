// Keeping a connection's channel alive, from protocol version 3: a side that has heard nothing for
// a while asks with `ping`, the other answers `pong`, and silence after a ping ends the connection,
// which then drops as any other does. Both belong to the connection, not to the device session, so
// neither is counted, kept for resuming or acknowledged.

/** The first version whose sides answer `ping` with `pong`. */
export const KEEPALIVE_VERSION = 3

/** Asks the other side to answer, after a quiet spell. */
export interface Ping {
  type: 'ping'
  /** A device that tries how much a path carries asks for a longer answer, by as many characters. */
  pad?: number
}

/** The answer to a ping. */
export interface Pong {
  type: 'pong'
  pad?: string
  /**
   * For how long, in ms, more has waited at the host for its turn than gets through to the device,
   * 0 while it does not. An older host does not say.
   */
  behind?: number
}

/** What a host's answer to a ping says of `behind`. */
export function behindOf(pong: unknown): number | undefined {
  const behind = (pong as { behind?: unknown } | null)?.behind
  return typeof behind === 'number' && behind >= 0 ? behind : undefined
}

export interface KeepaliveTimings {
  /** How long a side hears nothing before it pings while idle. */
  quietMs: number
  /** How long it then waits for anything before it gives the connection up while idle. */
  answerMs: number
  /** How long a side waiting on a request answer hears nothing before it pings. */
  waitingQuietMs?: number
  /** How long it then waits after that ping before giving the connection up. */
  waitingAnswerMs?: number
  /**
   * Optional delay after a waiting-request ping before triggering an early non-destructive path
   * comparison so a healthy standby or alternate relay can take over seamlessly.
   */
  waitingEarlyCompareMs?: number
  /** How often a side pings while something long comes in, BEAT_MS unless a test shortens it. */
  beatMs?: number
  /**
   * Whether the side pings every `quietMs` whatever it hears, as a device does whose pings time the
   * path: a host that keeps sending would otherwise hide that the path got slow.
   */
  steady?: boolean
}

/** Direct / SSH waiting-for-request-answer keepalive: 2s quiet -> ping -> 3s answer (5s drop). */
export const DIRECT_WAITING_QUIET_MS = 2_000
export const DIRECT_WAITING_ANSWER_MS = 3_000

/** Relay waiting-for-request-answer keepalive: 3s quiet -> ping -> +2s compare (5s) -> 12s answer (15s drop). */
export const RELAY_WAITING_QUIET_MS = 3_000
export const RELAY_WAITING_EARLY_COMPARE_MS = 2_000
export const RELAY_WAITING_ANSWER_MS = 12_000

/**
 * A device pings first, so on an idle connection one ping about every 10 s, and its answer, are all
 * that moves; the host pings only when its device has gone quiet longer.
 */
export const DEVICE_KEEPALIVE: KeepaliveTimings = {
  quietMs: 10_000,
  answerMs: 5_000,
  waitingQuietMs: DIRECT_WAITING_QUIET_MS,
  waitingAnswerMs: DIRECT_WAITING_ANSWER_MS,
  steady: true,
}

export const DEVICE_RELAY_KEEPALIVE: KeepaliveTimings = {
  quietMs: 10_000,
  answerMs: 5_000,
  waitingQuietMs: RELAY_WAITING_QUIET_MS,
  waitingAnswerMs: RELAY_WAITING_ANSWER_MS,
  waitingEarlyCompareMs: RELAY_WAITING_EARLY_COMPARE_MS,
  steady: true,
}

export const HOST_KEEPALIVE: KeepaliveTimings = { quietMs: 15_000, answerMs: 5_000 }

/**
 * How much longer a connection that carries only file transfers waits for an answer. On a slow
 * link the answer queues behind up to a window of file data, and nobody watches it as they do a
 * session, whose own connection keeps the short wait.
 */
export const TRANSFER_PATIENCE_MS = 15_000

/**
 * How often a connection that carries only file transfers pings whatever it hears: the side that
 * mostly sends hears little on a slow link, and up to 0.2.0 it gives up after a short silence.
 */
export const TRANSFER_BEAT_MS = 5_000

/**
 * How often a side pings while something long comes in: sooner than a device that waits for an
 * answer does once it hears nothing.
 */
export const BEAT_MS = 1_500

/**
 * How long a side goes on pinging after the last part of something long: with nothing more for
 * this long, the other side sends no longer, or cannot.
 */
export const COMING_MS = 10_000

/** Whether `value` is a ping or a pong, which only the connection reads. */
export function keepaliveMessage(value: unknown): 'ping' | 'pong' | null {
  const type = (value as { type?: unknown } | null)?.type
  return type === 'ping' || type === 'pong' ? type : null
}

export interface KeepaliveOptions extends KeepaliveTimings {
  ping(): void
  /**
   * Pings only to be heard while something long comes in. Its answer waits behind that, so it
   * tells nothing of the route; `ping` when not given.
   */
  beat?(): void
  /** Nothing came within `answerMs` of a ping: the connection is to be ended. */
  silent(): void
  /**
   * Called once per waiting-request ping if nothing arrived within `waitingEarlyCompareMs` of the
   * ping, allowing a non-destructive background path compare before `waitingAnswerMs` expires.
   */
  earlyCompare?(): void
  /** How much longer than `answerMs` to wait, read each time that wait is over. */
  patienceMs?(): number
  now?: () => number
}

/**
 * Watches one connection. Hearing something only notes the time, so a busy connection costs no
 * timer; the one timer checks what was heard since the ping, so a timer that fires late, as in a
 * background tab, can only notice a silence later, never end a connection that answered.
 */
export class Keepalive {
  private heardAt: number
  /** When something first came after the last ping, as its answer does, or null until then. */
  private answeredAt: number | null
  private pingedAt: number | null = null
  private pingAnswerMs = 0
  private pingEarlyCompareMs: number | null = null
  private earlyCompared = false
  private waiting = false
  private waitingSince: number | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private beat: ReturnType<typeof setInterval> | null = null
  private comingUntil = 0
  private stopped = false

  constructor(private readonly options: KeepaliveOptions) {
    this.heardAt = this.now()
    this.answeredAt = this.heardAt
    this.schedule(options.quietMs)
  }

  /** True while a ping is outstanding and nothing has been heard since it was sent. */
  get pingPending(): boolean {
    return this.pingedAt !== null
  }

  /** Something came from the other side. */
  heard(): void {
    this.heardAt = this.now()
    this.answeredAt ??= this.heardAt
    if (this.pingedAt !== null) {
      this.pingedAt = null
      this.pingEarlyCompareMs = null
      this.earlyCompared = false
    }
  }

  /**
   * A part of something long came, such as a picture or a big answer. The side that sends it hears
   * nothing meanwhile, as its own ping waits behind it, and on a slow link would give this side up
   * and start over. So this side pings at once and then every beat, until COMING_MS after the last
   * part: what follows, such as the request an upload is for, takes as long to show its first part.
   */
  coming(): void {
    this.heard()
    this.comingUntil = this.heardAt + COMING_MS
    if (this.stopped || this.beat) return
    const beat = (): void => (this.options.beat ? this.options.beat() : this.options.ping())
    beat()
    this.beat = setInterval(() => {
      if (this.now() < this.comingUntil) return beat()
      this.stopBeat()
    }, this.options.beatMs ?? BEAT_MS)
  }

  /** Switches between idle keepalive and shorter waiting-for-request-answer keepalive timings. */
  setWaiting(waiting: boolean): void {
    if (this.waiting === waiting) return
    this.waiting = waiting
    if (!waiting) {
      this.waitingSince = null
      return
    }
    const now = this.now()
    this.waitingSince = now
    if (this.stopped || this.pingPending) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.schedule(Math.min(this.nextPingAt(), this.nextSteadyAt()) - now)
  }

  /**
   * Pings now unless a ping is unanswered, as after the network changed under the connection; silence
   * then ends it as after any ping.
   */
  pingNow(): void {
    if (this.stopped || this.pingPending) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.sendPing(this.now())
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.stopBeat()
  }

  private stopBeat(): void {
    if (this.beat) clearInterval(this.beat)
    this.beat = null
  }

  private now(): number {
    return (this.options.now ?? Date.now)()
  }

  private nextPingAt(): number {
    const idleAt = this.heardAt + this.options.quietMs
    if (!this.waiting || this.options.waitingQuietMs === undefined) return idleAt
    const base = Math.max(this.heardAt, this.waitingSince ?? this.heardAt)
    return Math.min(idleAt, base + this.options.waitingQuietMs)
  }

  /** When a ping goes whatever was heard; never while something long comes in, which beats. */
  private nextSteadyAt(): number {
    if (!this.options.steady || this.beat || this.answeredAt === null) return Infinity
    return this.answeredAt + this.options.quietMs
  }

  private sendPing(now: number, reuseUnanswered = false): void {
    const answerMs =
      this.waiting && this.options.waitingAnswerMs !== undefined
        ? this.options.waitingAnswerMs
        : this.options.answerMs
    const earlyMs =
      this.waiting &&
      this.options.earlyCompare !== undefined &&
      this.options.waitingEarlyCompareMs !== undefined &&
      this.options.waitingEarlyCompareMs > 0 &&
      this.options.waitingEarlyCompareMs < answerMs
        ? this.options.waitingEarlyCompareMs
        : null
    // The last steady ping does for this one too while it waits for its answer.
    const isAsked = reuseUnanswered && this.answeredAt === null
    this.pingedAt = now
    this.answeredAt = null
    this.pingAnswerMs = answerMs
    this.pingEarlyCompareMs = earlyMs
    this.earlyCompared = false
    if (!isAsked) this.options.ping()
    if (this.stopped) return
    const next = Math.min(this.nextPingAt(), this.nextSteadyAt())
    this.schedule(this.pingedAt === null ? next - this.now() : (earlyMs ?? answerMs))
  }

  private schedule(ms: number): void {
    if (this.stopped) return
    this.timer = setTimeout(() => this.check(), Math.max(0, ms))
  }

  private check(): void {
    this.timer = null
    if (this.stopped) return
    const now = this.now()
    if (this.pingedAt !== null) {
      const elapsed = now - this.pingedAt
      const patienceMs = elapsed >= this.pingAnswerMs ? (this.options.patienceMs?.() ?? 0) : 0
      if (elapsed >= this.pingAnswerMs + patienceMs) return this.options.silent()
      if (
        this.pingEarlyCompareMs !== null &&
        !this.earlyCompared &&
        elapsed >= this.pingEarlyCompareMs
      ) {
        this.earlyCompared = true
        this.options.earlyCompare?.()
        if (this.stopped) return
      }
      if (this.pingedAt !== null) {
        const nextDue =
          this.pingEarlyCompareMs !== null && !this.earlyCompared
            ? this.pingedAt + this.pingEarlyCompareMs
            : this.pingedAt + this.pingAnswerMs + patienceMs
        return this.schedule(nextDue - now)
      }
    }
    if (now >= this.nextPingAt()) return this.sendPing(now, true)
    if (now >= this.nextSteadyAt()) {
      // Nothing is due by it: the connection is given up only for a ping after a quiet spell.
      this.answeredAt = null
      this.options.ping()
    }
    this.schedule(Math.min(this.nextPingAt(), this.nextSteadyAt()) - now)
  }
}
