// What a path is like, found out before a session moves there: the device asks the host on a
// connection that has not said hello. For how much the path carries, it asks for a few long answers
// at once, on its standby too, and sees how fast they come. For how many small round trips the path
// holds up, it asks for short ones in quick succession. Seldom, and little each time, since some
// relays are lent by others.

import type { DeviceChannel } from './device-channel'
import type { Ping } from './keepalive'
import {
  BURST_BYTES,
  HELD_UP_MS,
  HELD_UP_SURE,
  roundTrips,
  WAITS_LEAST,
  type PathRef,
  type PathTimes,
} from './paths'

/**
 * The welcome's feature of a host that pads its answer to a ping as the ping asks, for a device it
 * knows also before the hello.
 */
export const PATH_TRIAL_FEATURE = 'path-trial'

/** The most characters a host pads an answer with. */
export const MAX_PAD = 16 * 1024

/** What a trial has its answers padded with: a short one times the way, then come about 64 KB. */
export const TRIAL_PADS = [1, MAX_PAD, MAX_PAD, MAX_PAD, MAX_PAD]

/** How long a trial waits for them: what came by then says enough of a path that slow. */
export const TRIAL_TIMEOUT_MS = 5_000

/**
 * How many round trips that much takes at least on a connection that just began, however much the
 * path carries: TCP has about 15 KB on its way at first, then twice as much each time.
 */
const TRIAL_ROUND_TRIPS = 3

/** The most short answers a path is asked for at once, for where only a few are held up. */
export const TIMED_PINGS = 2 * WAITS_LEAST

/** How long after one the next goes, for each to be held up by itself and not with the last. */
export const TIMED_GAP_MS = 100

/** How long that may take, less than a host waits for what a connection says next. */
export const TIMED_MS = 6_000

/** How many characters a ping asks its answer to be padded with; 0 when it asks for none. */
export function padAsked(value: unknown): number {
  const pad = (value as { pad?: unknown } | null)?.pad
  return typeof pad === 'number' && Number.isInteger(pad) && pad > 0 && pad <= MAX_PAD ? pad : 0
}

/** Whether an answer to a ping is a padded one, which only a trial asks for. */
export function isPadded(value: unknown): boolean {
  return typeof (value as { pad?: unknown } | null)?.pad === 'string'
}

/**
 * The pings for padded answers on a connection. Each answer is for the oldest that has none yet, so
 * one that comes after its trial was given up is not taken for the next trial's.
 */
export class PaddedPings {
  private readonly asked: (() => void)[] = []

  constructor(private readonly channel: Pick<DeviceChannel, 'send'>) {}

  /** Those on a connection past its handshake that nothing else goes over yet. */
  static on(channel: DeviceChannel): PaddedPings {
    const pings = new PaddedPings(channel)
    channel.onMessage((value) => pings.receive(value))
    return pings
  }

  /** Asks for an answer `pad` characters long, which `answered` hears of. */
  ask(pad: number, answered: () => void = () => {}): Promise<void> {
    this.asked.push(answered)
    return this.channel.send({ type: 'ping', pad } satisfies Ping)
  }

  /** Whether `value` is one of the answers. */
  receive(value: unknown): boolean {
    if (!isPadded(value)) return false
    this.asked.shift()?.()
    return true
  }
}

/** Bytes a second: how fast the answers came, and how much a path as fast as that may carry. */
export interface Tried {
  seen: number
  likely: number
}

/**
 * How much the path of `channel` carries, on which a small round trip has taken `rttMs`; null when
 * the connection ends first, or the trial does with `cut`.
 */
export function tryPath(
  channel: DeviceChannel,
  rttMs: number,
  pings = PaddedPings.on(channel),
  cut?: AbortSignal,
): Promise<Tried | null> {
  const before = channel.received
  const startedAt = Date.now()
  let missing = TRIAL_PADS.length
  let rtt = rttMs
  return new Promise((resolve) => {
    const end = (tried: Tried | null): void => {
      clearTimeout(timer)
      resolve(tried)
    }
    const measure = (): void => {
      const came = (channel.received - before) * 1000
      const tookMs = Date.now() - startedAt
      // The first round trips go by how far the path is, not by how much it carries. Of one far
      // away that loses nothing, so little shows no more than that it is as much each round trip.
      const likely = came / Math.max(1, rtt, tookMs - TRIAL_ROUND_TRIPS * rtt)
      end({ seen: Math.min(likely, came / Math.max(1, tookMs - rtt)), likely })
    }
    const timer = setTimeout(measure, TRIAL_TIMEOUT_MS)
    const answered = (): void => {
      // The one known so far may have been held up by a packet that was lost.
      if (missing === TRIAL_PADS.length) rtt = Math.min(rtt, Date.now() - startedAt)
      if (--missing === 0) measure()
    }
    void channel.closed.then(() => end(null))
    cut?.addEventListener('abort', () => end(null), { once: true })
    for (const pad of TRIAL_PADS) pings.ask(pad, answered).catch(() => end(null))
  })
}

/** A path to try, over a connection that nothing else goes over yet unless its `pings` are given. */
export interface TriedPath extends PathRef {
  channel: DeviceChannel
  pings?: PaddedPings
}

/** Tries those of the paths that may be tried now, all at once, and learns nothing once `cut`. */
export async function tryPaths(
  times: PathTimes,
  paths: readonly TriedPath[],
  cut?: AbortSignal,
): Promise<void> {
  await Promise.all(
    paths
      .filter(({ key }) => times.mayTry(key))
      .map(async ({ key, channel, pings }) => {
        const tried = await tryPath(channel, times.least(key) ?? channel.handshakeMs, pings, cut)
        if (tried) times.carries(key, tried.likely, tried.seen)
      }),
  )
}

/** A path to time. */
export interface TimedPath extends TriedPath {
  /** What the session on the path, if one is, brings in meanwhile beyond what always comes. */
  burst?: () => number
}

/**
 * Times round trips over the path's connection until they tell what it holds up, the time is up or
 * the connection ends. Once `cut` it asks for no more and learns nothing.
 */
function timePath(path: TimedPath, times: PathTimes, cut?: AbortSignal): Promise<void> {
  const { key, channel, pings = PaddedPings.on(channel), burst = () => 0 } = path
  /** When each went whose answer is still to come. */
  const sent: number[] = []
  let left = TIMED_PINGS
  /** What those took that waited for none before them, the first being the handshake. */
  const took = [channel.handshakeMs]
  /** How many of the answers to come had to wait for the one before them. */
  let behind = 0
  const heldUp = (ms: number): boolean => ms > roundTrips(took).usual + HELD_UP_MS
  /** Whether the next answer is held up already. */
  const late = (): boolean => sent.length > 0 && heldUp(Date.now() - sent[0]!)
  return new Promise((resolve) => {
    let done = false
    const stop = (): void => {
      done = true
      clearInterval(asking)
      clearTimeout(timer)
      resolve()
    }
    const end = (closed = false): void => {
      if (done) return
      stop()
      if (behind === 0 && late()) took.push(Date.now() - sent[0]!)
      if (burst() >= BURST_BYTES) times.disturbed(key)
      else if (!closed) times.answers(key, took)
    }
    const ask = (): void => {
      // While one is held up, all that go wait for it.
      if (left === 0 || late()) return
      left--
      sent.push(Date.now())
      pings.ask(1, answered).catch(() => end(true))
    }
    const asking = setInterval(ask, TIMED_GAP_MS)
    const timer = setTimeout(end, TIMED_MS)
    const answered = (): void => {
      if (done) return
      const sentAt = sent.shift()!
      if (behind > 0) behind--
      else {
        const ms = Date.now() - sentAt
        if (heldUp(ms)) behind = sent.length
        took.push(ms)
      }
      const held = took.filter(heldUp).length
      const enough = took.length >= WAITS_LEAST && (held === 0 || held >= HELD_UP_SURE)
      if (enough || (left === 0 && sent.length === 0)) end()
    }
    void channel.closed.then(() => end(true))
    cut?.addEventListener('abort', stop, { once: true })
    ask()
  })
}

/**
 * Times the paths not asked of late, all at once: a handshake is but one round trip. Those a
 * session on `current` would move to if they held nothing up; or all of them, with `current` itself
 * `beside` the session when that is in question. Its answer is not waited for where another path is
 * better even if it holds nothing up. The connections of the others stay open meanwhile, as each
 * says something too.
 */
export async function timePaths(
  times: PathTimes,
  current: PathRef,
  paths: readonly TimedPath[],
  beside: Pick<TimedPath, 'channel' | 'burst'> | null = null,
  cut?: AbortSignal,
): Promise<void> {
  const timed = paths.filter(
    (path) => times.unsure(path.key) && (beside || times.beats(path, current, path)),
  )
  if (timed.length === 0 && !beside) return
  for (const path of paths) {
    const { channel, pings = new PaddedPings(channel) } = path
    if (!timed.includes(path)) pings.ask(1).catch(() => {})
  }
  const own = beside && timePath({ ...current, ...beside }, times, cut)
  await Promise.all(timed.map((path) => timePath(path, times, cut)))
  if (!paths.some((path) => times.beats(path, current, current))) await own
}

/**
 * What a comparison waits for, first the other paths' handshakes and then a trial of those, unless
 * something comes up that cannot wait as long.
 */
export class PathTrial {
  /** Ends what the comparison under way waits for, from its handshakes on. */
  private cut = new AbortController()
  private running = false
  private urgent = false

  /** A comparison begins. An `urgent` one, which leaves a failing path, goes by the handshakes. */
  begin(urgent: boolean): void {
    this.urgent = urgent
  }

  /** Whether the comparison under way goes without a trial. */
  get skipped(): boolean {
    return this.urgent
  }

  /** What `opening` comes to, or null once given up: what still opens is then for `close`. */
  async handshakes<T>(opening: Promise<T>, close: (late: T) => void): Promise<T | null> {
    const { signal } = (this.cut = new AbortController())
    const over = new Promise<null>((resolve) =>
      signal.addEventListener('abort', () => resolve(null), { once: true }),
    )
    const opened = await Promise.race([opening, over])
    if (opened !== null && !signal.aborted) return opened
    void opening.then(close)
    return null
  }

  /** Whether `trial`, which ends with its signal, was left to finish. */
  async run(trial: (cut: AbortSignal) => Promise<void>): Promise<boolean> {
    const { signal } = this.cut
    if (signal.aborted) return false
    this.running = true
    try {
      await trial(signal)
    } finally {
      this.running = false
    }
    return !signal.aborted
  }

  /** Ends the trial under way, if there is one. */
  end(): void {
    if (this.running) this.cut.abort()
  }

  /**
   * The session has to leave its path: the comparison under way ends its trial, or goes on without
   * one. False when it does so anyway.
   */
  skip(): boolean {
    if (this.urgent) return false
    this.urgent = true
    this.end()
    return true
  }

  /** What was asked so far counts no longer: ends the comparison, unless it leaves a failing path. */
  giveUp(): void {
    if (!this.urgent) this.cut.abort()
  }

  /** The session is gone, and with it whatever is compared for it. */
  over(): void {
    this.cut.abort()
  }
}
