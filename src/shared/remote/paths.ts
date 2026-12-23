// Ranking the paths a device has to a host: its direct addresses and the relay.
// Each path's round trip is the median of its last few samples, pings on open connections and
// handshakes on candidates; composite scoring compresses latency inside a sweet spot, adds jitter,
// server load penalty, and fixed-step failure penalties, prefers direct paths when close, and moves
// only to a clearly better path or off a failing one.

/** Samples a path's round trip is the median of. */
export const PATH_SAMPLES = 5

/** Latency threshold (ms) below which raw RTT differences are compressed by SWEET_SPOT_SLOPE. */
export const SWEET_SPOT_RTT_MS = 150

/** Slope applied to RTT values within SWEET_SPOT_RTT_MS. */
export const SWEET_SPOT_SLOPE = 0.35

/** Jitter (maxSample - median) threshold in ms above which jitter penalty starts. */
export const JITTER_THRESHOLD_MS = 80

/** Multiplier applied to jitter above JITTER_THRESHOLD_MS. */
export const JITTER_WEIGHT = 0.5

/** Maximum jitter penalty in ms added to a path's score. */
export const MAX_JITTER_PENALTY_MS = 300

/** How long a failure counts toward recent failure penalty and repeated-failure detection. */
export const FAILURE_WINDOW_MS = 10 * 60_000

/** Maximum failure escalation steps (1 -> 120, 2 -> 240, 3+ -> 480). */
export const MAX_FAILURE_DOUBLINGS = 3

/** Base additive penalty in ms for the first recent failure. */
export const FAILURE_BASE_PENALTY_MS = 120

/** Immediate cooldown after a single failure so reconnects avoid the path that just dropped. */
export const RECENT_DROP_COOLDOWN_MS = 90_000

/** Extended cooldown after >= 2 failures within FAILURE_WINDOW_MS. */
export const REPEATED_FAILURE_COOLDOWN_MS = 15 * 60_000

/** A path without a relay ranks first while its score is within this factor of a relay's. */
export const NO_RELAY_MARGIN = 1.2

/** A device moves when the best path's score is at most this share of the current one's. */
export const MOVE_RATIO = 0.7

/** Minimum composite score improvement required before moving between healthy paths. */
export const MIN_MOVE_GAIN = 25

/**
 * Two pings in a row on the current path over this many times its median make the device compare
 * again.
 */
export const SLOW_RATIO = 2

/**
 * So does a median over this many times what it was when the session settled on the path. No single
 * ping shows a path that slows bit by bit, or to less than twice as long.
 */
export const RISE_RATIO = 1.5

/** How much more than it was that median has to be as well, or the jitter of a near path would do. */
export const RISE_MS = 40

/**
 * The least time from one comparison that slow pings ask for to the next: about twelve idle pings,
 * so the next comparison goes by a median of fresh samples.
 */
export const SLOW_COMPARE_GAP_MS = 2 * 60_000

/**
 * How long after something long went over a path a ping may still wait behind more of it: longer
 * than a host that takes something long goes between the pings it sends meanwhile.
 */
export const HOLD_MS = 2_000

/** How long after a comparison the paths it left in doubt are tried again. */
export const COMPARE_AGAIN_MS = 10_000

/** How long a candidate path has to finish its handshake. */
export const PROBE_TIMEOUT_MS = 4_000

/** Compresses latency differences inside the 150 ms sweet spot, leaving higher RTT linear. */
export function effectiveRtt(ms: number): number {
  const clamped = Math.max(0, ms)
  if (clamped <= SWEET_SPOT_RTT_MS) return clamped * SWEET_SPOT_SLOPE
  return SWEET_SPOT_RTT_MS * SWEET_SPOT_SLOPE + (clamped - SWEET_SPOT_RTT_MS)
}

/** Fixed-step failure penalty: 0 -> 0, 1 -> 120, 2 -> 240, 3+ -> 480. */
export function failurePenalty(failures: number): number {
  if (failures <= 0) return 0
  return FAILURE_BASE_PENALTY_MS * 2 ** (Math.min(MAX_FAILURE_DOUBLINGS, failures) - 1)
}

/** Jitter penalty from a path's recent RTT samples: half of (max - median - 80), capped at 300. */
export function jitterPenalty(samples: readonly number[]): number {
  if (samples.length === 0) return 0
  const sorted = [...samples].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  const median = sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
  const maxSample = sorted[sorted.length - 1]!
  const jitter = Math.max(0, maxSample - median)
  return jitter > JITTER_THRESHOLD_MS
    ? Math.min(MAX_JITTER_PENALTY_MS, (jitter - JITTER_THRESHOLD_MS) * JITTER_WEIGHT)
    : 0
}

/** A path as ranking knows it: its key, whether it goes through a relay, and optional load penalty. */
export interface PathRef {
  key: string
  relay: boolean
  /** Optional server-reported load penalty in ms for relay paths (default 0). */
  penaltyMs?: number
  /** How much slower (ms) the path counts when paths are ranked, but not in whether to move. */
  handicapMs?: number
}

/** The round trips and failures of each path, by key. */
export class PathTimes {
  private readonly samples = new Map<string, number[]>()
  /** Samples set aside until the path's next one, as they may have been held up. */
  private readonly doubted = new Map<string, number>()
  /** What each path's median was when the session settled on it, from which it may rise. */
  private readonly levels = new Map<string, number>()
  private readonly failures = new Map<string, number[]>()
  private readonly repeatedCooldownUntil = new Map<string, number>()

  constructor(private readonly now: () => number = Date.now) {}

  /** A round trip measured on `key`. */
  sample(key: string, ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return
    const kept = this.samples.get(key) ?? []
    // The faster counts of one set aside and the one after it.
    kept.push(Math.min(ms, this.doubted.get(key) ?? ms))
    this.doubted.delete(key)
    if (kept.length > PATH_SAMPLES) kept.shift()
    this.samples.set(key, kept)
  }

  /** Takes back the path's last sample, which is to be checked; null when it has none. */
  takeLast(key: string): number | null {
    return this.samples.get(key)?.pop() ?? null
  }

  /** Whether a round trip of `ms` is far slower than the path has been. */
  isSlow(key: string, ms: number): boolean {
    const rtt = this.rtt(key)
    return rtt !== null && ms > rtt * SLOW_RATIO
  }

  /** A session begins on the path, whose median may rise from what it is now. */
  began(key: string): void {
    this.levels.delete(key)
    this.settled(key)
  }

  /**
   * A comparison left the session on the path, whose median may rise from what it is now. A lower
   * one replaces what it could rise from only once every sample is far below that: where round trips
   * jitter, the median dips by chance now and then, and would soon seem to have risen again.
   */
  settled(key: string): void {
    const rtt = this.rtt(key)
    if (rtt === null) return
    const level = this.levels.get(key) ?? rtt
    if (rtt < level && !isRise(Math.max(...this.samples.get(key)!), level)) return
    this.levels.set(key, rtt)
  }

  /** Whether the path has become far slower than when the session settled on it. */
  hasRisen(key: string): boolean {
    const rtt = this.rtt(key)
    const level = this.levels.get(key)
    return rtt !== null && level !== undefined && isRise(level, rtt)
  }

  /** The path failed or timed out. */
  failed(key: string): void {
    const now = this.now()
    const kept = this.retainedFailures(key, now)
    kept.push(now)
    this.failures.set(key, kept)
    const windowStart = now - FAILURE_WINDOW_MS
    let inWindow = 0
    for (const at of kept) {
      if (at >= windowStart) inWindow++
    }
    if (inWindow >= 2) {
      this.repeatedCooldownUntil.set(key, now + REPEATED_FAILURE_COOLDOWN_MS)
    }
  }

  /** The median of the path's samples, or null before the first. */
  rtt(key: string): number | null {
    const kept = this.samples.get(key)
    if (!kept || kept.length === 0) return null
    const sorted = [...kept].sort((a, b) => a - b)
    const mid = sorted.length >> 1
    return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
  }

  /** Jitter penalty derived from recent RTT samples on `key`. */
  jitterPenalty(key: string): number {
    const kept = this.samples.get(key)
    if (!kept || kept.length === 0) return 0
    return jitterPenalty(kept)
  }

  /** Number of failures on `key` within FAILURE_WINDOW_MS (10 min). */
  recentFailureCount(key: string): number {
    const now = this.now()
    const kept = this.retainedFailures(key, now)
    const since = now - FAILURE_WINDOW_MS
    let count = 0
    for (const at of kept) {
      if (at >= since) count++
    }
    return count
  }

  /** True when >= 2 failures within FAILURE_WINDOW_MS triggered an active 15-minute cooldown. */
  isRepeatedFailureCoolingDown(key: string): boolean {
    const now = this.now()
    const until = this.repeatedCooldownUntil.get(key)
    if (until === undefined) return false
    if (now < until) return true
    this.repeatedCooldownUntil.delete(key)
    return false
  }

  /**
   * True when `key` should be deprioritized on reconnect: within 90s of its last failure, or
   * within 15m of a repeated failure (>= 2 failures within 10m).
   */
  isCoolingDown(key: string): boolean {
    const now = this.now()
    if (this.isRepeatedFailureCoolingDown(key)) return true
    const kept = this.retainedFailures(key, now)
    if (kept.length === 0) return false
    const last = kept[kept.length - 1]!
    return now - last < RECENT_DROP_COOLDOWN_MS
  }

  /**
   * After a comparison that did not move to `path`: true, setting its last sample aside, when that
   * alone kept the session from moving there from `current`. The path did well enough before it, or
   * was never timed and may yet, so the handshake may only have been held up.
   */
  doubt(path: PathRef, current: PathRef): boolean {
    const kept = this.samples.get(path.key)
    const from = this.score(current)
    if (!kept || kept.length === 0 || from === null) return false
    const hoped = this.scoreBefore(path) ?? this.scoreAt(path, 0)
    if (!clearlyBetter(hoped, from)) return false
    this.doubted.set(path.key, kept.pop()!)
    return true
  }

  /** Whether the path's last sample is set aside, so the next one settles how fast it is. */
  inDoubt(key: string): boolean {
    return this.doubted.has(key)
  }

  /**
   * Composite stability score of `path`, as if it were `handicapMs` slower, or null before its
   * first sample. Lower is better.
   */
  score(path: PathRef, handicapMs = 0): number | null {
    const rtt = this.rtt(path.key)
    return rtt === null ? null : this.scoreAt(path, rtt + handicapMs)
  }

  /** The score `path` had until its last sample, or null when that is its first. */
  private scoreBefore(path: PathRef): number | null {
    const kept = this.samples.get(path.key)
    const last = kept?.pop()
    if (!kept || last === undefined) return null
    const score = this.score(path)
    kept.push(last)
    return score
  }

  private scoreAt(path: PathRef, rtt: number): number {
    const base =
      effectiveRtt(rtt) +
      this.jitterPenalty(path.key) +
      failurePenalty(this.recentFailureCount(path.key))
    if (path.relay) {
      const loadPenalty =
        typeof path.penaltyMs === 'number' && Number.isFinite(path.penaltyMs) && path.penaltyMs > 0
          ? path.penaltyMs
          : 0
      return base + loadPenalty
    }
    return base / NO_RELAY_MARGIN
  }

  private retainedFailures(key: string, now: number): number[] {
    const since = now - REPEATED_FAILURE_COOLDOWN_MS
    const existing = this.failures.get(key)
    if (!existing || existing.length === 0) return []
    const kept = existing.filter((at) => at >= since)
    if (kept.length === 0) this.failures.delete(key)
    else if (kept.length !== existing.length) this.failures.set(key, kept)
    return kept
  }
}

/** A slow ping, or the handshake a session begins with, which another ping checks. */
interface Doubtful {
  sentAt: number
  ms: number
  handshake?: boolean
}

/**
 * The pings that time the path a session is on. A slow one may only have been held up, so another
 * goes at once and the faster of the two counts, which is the first once the second has taken as
 * long. The handshake a session begins with is checked so as well, slow or not: of a new path there
 * is nothing else to go by.
 */
export class PathPings {
  /** When the ping went whose answer is awaited. */
  private sentAt: number | null = null
  /** Whether that answer may have waited behind something long, and until when others may. */
  private held = false
  private heldUntil = 0
  /** What that one checks. */
  private first: Doubtful | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  /** Whoever waits for that check. */
  private readonly waiting: (() => void)[] = []

  constructor(
    private readonly times: PathTimes,
    private readonly key: string,
    private readonly send: () => void,
    /** Two in a row were slow, or the path has risen: the ping that showed it went at `since`. */
    private readonly slow: (since: number) => void,
  ) {}

  /** The session begins, its handshake being the path's last sample. */
  begin(): void {
    const ms = this.times.takeLast(this.key)
    if (ms !== null) this.check({ sentAt: Date.now(), ms, handshake: true })
  }

  /** Resolves once no check is under way, before which a comparison might go by a stall. */
  checked(): Promise<void> {
    return this.first ? new Promise((resolve) => this.waiting.push(resolve)) : Promise.resolve()
  }

  /** Sends a ping, whose answer comes after that to any still awaited. */
  ping(): void {
    if (this.sentAt === null) {
      this.sentAt = Date.now()
      this.held = this.sentAt < this.heldUntil
    }
    this.send()
  }

  /**
   * Something long goes over the path, either way: a part of it came, or the host pinged, as it
   * does while it takes one. Pings and their answers wait behind it, so a slow one tells nothing.
   */
  hold(): void {
    this.held = true
    this.heldUntil = Date.now() + HOLD_MS
  }

  /** An answer came. */
  pong(): void {
    const { sentAt, first, held } = this
    if (sentAt === null) return
    const ms = Date.now() - sentAt
    if (first) return this.settle(first, ms)
    this.stop()
    if (held) return
    if (this.times.isSlow(this.key, ms)) return this.check({ sentAt, ms })
    this.times.sample(this.key, ms)
    if (this.times.hasRisen(this.key)) this.slow(sentAt)
  }

  /** Times nothing more until the next ping. */
  stop(): void {
    clearTimeout(this.timer)
    this.sentAt = null
    this.first = null
    for (const resolve of this.waiting.splice(0)) resolve()
  }

  /** Checks `first` by a ping that goes now and is waited for no longer than that took. */
  private check(first: Doubtful): void {
    this.first = first
    this.timer = setTimeout(() => this.settle(first, first.ms), first.ms)
    this.ping()
  }

  /** The ping that checks `first` took `ms`, or has gone as long without an answer. */
  private settle(first: Doubtful, ms: number): void {
    const faster = Math.min(ms, first.ms)
    const slow = this.times.isSlow(this.key, faster)
    // Of two slow ones nothing is known when the second waited behind something long.
    const known = !slow || !this.held
    if (known) this.times.sample(this.key, faster)
    if (first.handshake) this.times.began(this.key)
    this.stop()
    if (known && (slow || this.times.hasRisen(this.key))) this.slow(first.sentAt)
  }
}

/**
 * When a device compares its paths: once at the soonest time asked, however often it is asked
 * meanwhile. Each comparison opens a handshake on every other path, so where round trips jitter
 * slow pings wait until SLOW_COMPARE_GAP_MS after the last comparison they asked for; nothing else
 * is held back, nor holds them back. `compare` gets true to try only the paths the last comparison
 * left in doubt.
 */
export class CompareTimer {
  private timer: ReturnType<typeof setTimeout> | null = null
  private at = 0
  /** When the last comparison began that slow pings asked for, and whether they ask for one now. */
  private last: number | null = null
  private wanted = false
  private second: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly compare: (again: boolean) => void) {}

  /** Compares after `delay` ms, or sooner when already asked to. */
  soon(delay: number): void {
    const at = Date.now() + delay
    if (this.timer && this.at <= at) return
    if (this.timer) clearTimeout(this.timer)
    this.at = at
    this.timer = setTimeout(() => {
      this.timer = null
      this.compare(false)
    }, delay)
  }

  /** The comparison left a path in doubt: that one is tried again, unless another comes first. */
  again(delay = COMPARE_AGAIN_MS): void {
    this.second ??= setTimeout(() => {
      this.second = null
      this.compare(true)
    }, delay)
  }

  /** Pings from `since` on were slow, which a comparison begun meanwhile may not have known. */
  slow(since: number): void {
    const { last } = this
    const wait = last === null || last >= since ? 0 : last + SLOW_COMPARE_GAP_MS - Date.now()
    this.wanted = true
    this.soon(Math.max(0, wait))
  }

  /** A comparison opens its handshakes now, whatever asked for it. */
  started(): void {
    if (this.wanted) this.last = Date.now()
    this.wanted = false
    this.stopSecond()
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.stopSecond()
  }

  private stopSecond(): void {
    if (this.second) clearTimeout(this.second)
    this.second = null
  }
}

/**
 * The paths best first, each with its handicap; those whose score is unknown last, in the order
 * given.
 */
export function rankPaths<T extends PathRef>(paths: readonly T[], times: PathTimes): T[] {
  return paths
    .map((path, order) => ({ path, order, score: times.score(path, path.handicapMs) }))
    .sort((a, b) => {
      if (a.score !== null && b.score !== null && a.score !== b.score) return a.score - b.score
      if (a.score === null && b.score !== null) return 1
      if (a.score !== null && b.score === null) return -1
      return a.order - b.order
    })
    .map(({ path }) => path)
}

/** Whether to move from `current` to `best`: off a failing path, or to one clearly better by score. */
export function shouldMove(
  current: PathRef,
  best: PathRef,
  times: PathTimes,
  failing: boolean,
): boolean {
  if (best.key === current.key) return false
  if (failing) return true
  const fromScore = times.score(current)
  const toScore = times.score(best)
  if (toScore === null) return false
  if (fromScore === null) return true
  return clearlyBetter(toScore, fromScore)
}

/** Whether a round trip that went from `from` to `to` got far slower. */
function isRise(from: number, to: number): boolean {
  return to > from * RISE_RATIO && to - from > RISE_MS
}

/** Whether a path's score beats the current one's by enough to move there. */
export function clearlyBetter(score: number, current: number): boolean {
  return score <= current * MOVE_RATIO && current - score >= MIN_MOVE_GAIN
}
