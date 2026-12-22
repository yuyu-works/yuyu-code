// Host path ranking: composite stability scoring with 150 ms latency sweet-spot compression,
// jitter penalty, server load penalty, fixed-step failure penalties, drop/repeated-failure
// cooldowns, direct-path margin, and hysteresis on path switches.

/** Samples a path's round trip is the median of. */
export const PATH_SAMPLES = 5;

/** Latency threshold (ms) below which raw RTT differences are compressed by SWEET_SPOT_SLOPE. */
export const SWEET_SPOT_RTT_MS = 150;

/** Slope applied to RTT values within SWEET_SPOT_RTT_MS. */
export const SWEET_SPOT_SLOPE = 0.35;

/** Jitter (maxSample - median) threshold in ms above which jitter penalty starts. */
export const JITTER_THRESHOLD_MS = 80;

/** Multiplier applied to jitter above JITTER_THRESHOLD_MS. */
export const JITTER_WEIGHT = 0.5;

/** Maximum jitter penalty in ms added to a path's score. */
export const MAX_JITTER_PENALTY_MS = 300;

/** How long a failure counts toward recent failure penalty and repeated-failure detection. */
export const FAILURE_WINDOW_MS = 10 * 60000;

/** Maximum failure escalation steps (1 -> 120, 2 -> 240, 3+ -> 480). */
export const MAX_FAILURE_DOUBLINGS = 3;

/** Base additive penalty in ms for the first recent failure. */
export const FAILURE_BASE_PENALTY_MS = 120;

/** Immediate cooldown after a single failure so reconnects avoid the path that just dropped. */
export const RECENT_DROP_COOLDOWN_MS = 90000;

/** Extended cooldown after >= 2 failures within FAILURE_WINDOW_MS. */
export const REPEATED_FAILURE_COOLDOWN_MS = 15 * 60000;

/** A path without a relay ranks first while its score is within this factor of a relay's. */
export const NO_RELAY_MARGIN = 1.2;

/** A device moves when the best path's score is at most this share of the current one's. */
export const MOVE_RATIO = 0.7;

/** Minimum composite score improvement required before moving between healthy paths. */
export const MIN_MOVE_GAIN = 25;

/**
 * Two pings in a row on the current path over this many times its median make the device compare
 * again.
 */
export const SLOW_RATIO = 2;

/** Minimum gap between slow-ping path comparisons (2 minutes). */
export const SLOW_COMPARE_GAP_MS = 2 * 60000;

/** How long after a comparison the paths it left in doubt are tried again. */
export const COMPARE_AGAIN_MS = 10000;

/** Compresses latency differences inside the 150 ms sweet spot, leaving higher RTT linear. */
export function effectiveRtt(ms: number): number {
  const clamped = Math.max(0, ms);
  if (clamped <= SWEET_SPOT_RTT_MS) {
    return clamped * SWEET_SPOT_SLOPE;
  }
  return SWEET_SPOT_RTT_MS * SWEET_SPOT_SLOPE + (clamped - SWEET_SPOT_RTT_MS);
}

/** Fixed-step failure penalty: 0 -> 0, 1 -> 120, 2 -> 240, 3+ -> 480. */
export function failurePenalty(count: number): number {
  if (count <= 0) {
    return 0;
  }
  return FAILURE_BASE_PENALTY_MS * (2 ** (Math.min(MAX_FAILURE_DOUBLINGS, count) - 1));
}

/** Jitter penalty from recent RTT samples: half of (max - median - 80), capped at 300. */
export function jitterPenalty(samples: ReadonlyArray<number>): number {
  if (samples.length === 0) {
    return 0;
  }
  const sorted = samples.slice().sort((a: number, b: number): number => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const maxSample = sorted[sorted.length - 1];
  const jitter = Math.max(0, maxSample - median);
  return jitter > JITTER_THRESHOLD_MS
    ? Math.min(MAX_JITTER_PENALTY_MS, (jitter - JITTER_THRESHOLD_MS) * JITTER_WEIGHT)
    : 0;
}

/** A path as ranking knows it: its key, whether it goes through a relay, and optional load penalty. */
export interface PathRef {
  key: string;
  relay: boolean;
  /** Optional server-reported load penalty in ms for relay paths (default 0). */
  penaltyMs?: number;
}

interface RankedPathEntry<T extends PathRef> {
  path: T;
  order: number;
  score: number | null;
}

/** The round trips and failures of each path to a host, by key. */
export class PathTimes {
  private readonly samples: Map<string, number[]> = new Map();
  /** Samples set aside until the path's next one, as they may have been held up. */
  private readonly doubted: Map<string, number> = new Map();
  private readonly failures: Map<string, number[]> = new Map();
  private readonly repeatedCooldownUntil: Map<string, number> = new Map();
  private readonly now: () => number;

  constructor(now: () => number = (): number => Date.now()) {
    this.now = now;
  }

  /** Records an RTT sample (ms) for `key`. */
  sample(key: string, ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) {
      return;
    }
    const kept = this.samples.get(key) ?? [];
    // The faster counts of one set aside and the one after it.
    kept.push(Math.min(ms, this.doubted.get(key) ?? ms));
    this.doubted.delete(key);
    this.samples.set(key, kept.slice(-PATH_SAMPLES));
  }

  /** Takes back the path's last sample, which is to be checked; undefined when it has none. */
  takeLast(key: string): number | undefined {
    return this.samples.get(key)?.pop();
  }

  /** Whether a round trip of `ms` is far slower than the path has been. */
  isSlow(key: string, ms: number): boolean {
    const rtt = this.rtt(key);
    return rtt !== undefined && ms > rtt * SLOW_RATIO;
  }

  /** Records a path drop, failure, or timeout, updating single-drop and repeated-failure cooldowns. */
  failed(key: string): void {
    const now = this.now();
    const existingUntil = this.repeatedCooldownUntil.get(key);
    if (existingUntil !== undefined && now >= existingUntil) {
      this.repeatedCooldownUntil.delete(key);
    }
    const kept = this.retainedFailures(key, now);
    kept.push(now);
    this.failures.set(key, kept);
    let inWindow = 0;
    for (let i = 0; i < kept.length; i++) {
      const age = now - kept[i];
      if (age >= 0 && age <= FAILURE_WINDOW_MS) {
        inWindow++;
      }
    }
    if (inWindow >= 2) {
      const until = now + REPEATED_FAILURE_COOLDOWN_MS;
      const prev = this.repeatedCooldownUntil.get(key);
      this.repeatedCooldownUntil.set(key, prev !== undefined ? Math.max(prev, until) : until);
    }
  }

  /** Forgets every failure, as once this device is on another network. Returns whether there were any. */
  clearFailures(): boolean {
    const held = this.failures.size > 0 || this.repeatedCooldownUntil.size > 0;
    this.failures.clear();
    this.repeatedCooldownUntil.clear();
    return held;
  }

  /** The median of the path's recent RTT samples, or undefined before the first sample. */
  rtt(key: string): number | undefined {
    const kept = this.samples.get(key);
    if (kept === undefined || kept.length === 0) {
      return undefined;
    }
    const values = kept.slice().sort((a: number, b: number): number => a - b);
    const mid = Math.floor(values.length / 2);
    return values.length % 2 === 1 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
  }

  /** Jitter penalty derived from recent RTT samples on `key`. */
  jitterPenalty(key: string): number {
    const kept = this.samples.get(key);
    if (kept === undefined || kept.length === 0) {
      return 0;
    }
    return jitterPenalty(kept);
  }

  /** Number of failures recorded on `key` within FAILURE_WINDOW_MS (10 min). */
  recentFailureCount(key: string): number {
    const now = this.now();
    const kept = this.retainedFailures(key, now);
    let count = 0;
    for (let i = 0; i < kept.length; i++) {
      const age = now - kept[i];
      if (age >= 0 && age <= FAILURE_WINDOW_MS) {
        count++;
      }
    }
    return count;
  }

  /** True when >= 2 failures within FAILURE_WINDOW_MS keep a 15-minute cooldown active. */
  isRepeatedFailureCoolingDown(key: string): boolean {
    const now = this.now();
    const until = this.repeatedCooldownUntil.get(key);
    if (until === undefined) {
      return false;
    }
    if (now < until) {
      return true;
    }
    this.repeatedCooldownUntil.delete(key);
    return false;
  }

  /**
   * True when `key` should be deprioritized on reconnect: within 90s of its last failure, or
   * within 15m of a repeated failure (>= 2 failures within 10m).
   */
  isCoolingDown(key: string): boolean {
    const now = this.now();
    if (this.isRepeatedFailureCoolingDown(key)) {
      return true;
    }
    const kept = this.retainedFailures(key, now);
    if (kept.length === 0) {
      return false;
    }
    const age = now - kept[kept.length - 1];
    return age >= 0 && age < RECENT_DROP_COOLDOWN_MS;
  }

  /**
   * After a comparison that did not move to `path`: true, setting its last sample aside, when that
   * alone kept the session from moving there from `current`. The path did well enough before it, or
   * was never timed and may yet, so the handshake may only have been held up.
   */
  doubt(path: PathRef, current: PathRef): boolean {
    const from = this.score(current);
    const kept = this.samples.get(path.key);
    const last = kept?.pop();
    if (kept === undefined || last === undefined) {
      return false;
    }
    if (from !== null && clearlyBetter(this.score(path) ?? this.scoreAt(path, 0), from)) {
      this.doubted.set(path.key, last);
      return true;
    }
    kept.push(last);
    return false;
  }

  /** Whether the path's last sample is set aside, so the next one settles how fast it is. */
  inDoubt(key: string): boolean {
    return this.doubted.has(key);
  }

  /** Composite stability score of `path`, or null before its first sample. Lower is better. */
  score(path: PathRef): number | null {
    const rtt = this.rtt(path.key);
    return rtt === undefined ? null : this.scoreAt(path, rtt);
  }

  private scoreAt(path: PathRef, rtt: number): number {
    const base =
      effectiveRtt(rtt) +
      this.jitterPenalty(path.key) +
      failurePenalty(this.recentFailureCount(path.key));
    if (path.relay) {
      const loadPenalty =
        path.penaltyMs !== undefined && Number.isFinite(path.penaltyMs) && path.penaltyMs > 0
          ? path.penaltyMs
          : 0;
      return base + loadPenalty;
    }
    return base / NO_RELAY_MARGIN;
  }

  /** Orders `paths` best score first; paths with unknown score come last in input order. */
  rank<T extends PathRef>(paths: ReadonlyArray<T>): T[] {
    return rankPaths(paths, this);
  }

  /** Whether to move from `current` to `best`: off a failing path, or to one clearly better by score. */
  shouldMove(current: PathRef, best: PathRef, failing: boolean): boolean {
    return shouldMove(current, best, this, failing);
  }

  private retainedFailures(key: string, now: number): number[] {
    const existing = this.failures.get(key);
    if (existing === undefined || existing.length === 0) {
      return [];
    }
    const kept: number[] = [];
    for (let i = 0; i < existing.length; i++) {
      const age = now - existing[i];
      if (age >= 0 && age <= REPEATED_FAILURE_COOLDOWN_MS) {
        kept.push(existing[i]);
      }
    }
    if (kept.length === 0) {
      this.failures.delete(key);
    } else if (kept.length !== existing.length) {
      this.failures.set(key, kept);
    }
    return kept;
  }
}

/** A slow ping, or the handshake a session begins with, which another ping checks. */
interface CheckedTrip {
  sentAt: number;
  ms: number;
}

/**
 * The pings that time the path a session is on. A slow one may only have been held up, so another
 * goes at once and the faster of the two counts, which is the first once the second has taken as
 * long. The handshake a session begins with is checked so as well, slow or not: of a new path there
 * is nothing else to go by.
 */
export class PathPings {
  private readonly times: PathTimes;
  private readonly key: string;
  private readonly send: () => void;
  private readonly slow: (since: number) => void;
  private first: CheckedTrip | undefined;
  /** When the ping went that checks `first`. */
  private sentAt: number = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Whoever waits for that check. */
  private waiting: (() => void)[] = [];

  /** `send` sends a ping; `slow` hears that two in a row were slow, the first of which went at `since`. */
  constructor(times: PathTimes, key: string, send: () => void, slow: (since: number) => void) {
    this.times = times;
    this.key = key;
    this.send = send;
    this.slow = slow;
  }

  /** The session begins, its handshake being the path's last sample. */
  begin(): void {
    const ms = this.times.takeLast(this.key);
    if (ms !== undefined) {
      this.check({ sentAt: Date.now(), ms });
    }
  }

  /** Resolves once no check is under way, before which a comparison might go by a stall. */
  checked(): Promise<void> {
    if (this.first === undefined) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve): void => {
      this.waiting.push(resolve);
    });
  }

  /**
   * An answer came at `at`: to the ping that checks another when there is one, else to one that went
   * at `sentAt`, which is 0 when it waited behind something else and so tells nothing of the path.
   */
  pong(at: number, sentAt: number): void {
    if (this.first !== undefined) {
      this.settle(this.first, at - this.sentAt);
    } else if (sentAt !== 0) {
      const ms = at - sentAt;
      if (this.times.isSlow(this.key, ms)) {
        this.check({ sentAt, ms });
      } else {
        this.times.sample(this.key, ms);
      }
    }
  }

  /** Ends a check under way, which finds nothing. */
  stop(): void {
    clearTimeout(this.timer);
    this.first = undefined;
    const waiting = this.waiting;
    this.waiting = [];
    for (const resolve of waiting) {
      resolve();
    }
  }

  /** Checks `first` by a ping that goes now and is waited for no longer than that took. */
  private check(first: CheckedTrip): void {
    this.first = first;
    this.sentAt = Date.now();
    this.timer = setTimeout((): void => this.settle(first, first.ms), first.ms);
    this.send();
  }

  /** The ping that checks `first` took `ms`, or has gone as long without an answer. */
  private settle(first: CheckedTrip, ms: number): void {
    const slow = this.times.isSlow(this.key, ms);
    this.times.sample(this.key, Math.min(ms, first.ms));
    this.stop();
    if (slow) {
      this.slow(first.sentAt);
    }
  }
}

/**
 * When a device compares its paths: once at the soonest time asked, however often it is asked
 * meanwhile. Each comparison opens a handshake on every other path, so where round trips jitter
 * slow pings wait until SLOW_COMPARE_GAP_MS after the last comparison; nothing else is held back.
 * `compare` gets true to try only the paths the last comparison left in doubt.
 */
export class CompareTimer {
  private readonly compare: (again: boolean) => void;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private at: number = 0;
  private last: number | undefined;
  private second: ReturnType<typeof setTimeout> | undefined;

  constructor(compare: (again: boolean) => void) {
    this.compare = compare;
  }

  /** Compares after `delay` ms, or sooner when already asked to. */
  soon(delay: number): void {
    const at = Date.now() + delay;
    if (this.timer !== undefined && this.at <= at) {
      return;
    }
    clearTimeout(this.timer);
    this.at = at;
    this.timer = setTimeout((): void => {
      this.timer = undefined;
      this.compare(false);
    }, delay);
  }

  /** The comparison left a path in doubt: that one is tried again, unless another comes first. */
  again(): void {
    if (this.second !== undefined) {
      return;
    }
    this.second = setTimeout((): void => {
      this.second = undefined;
      this.compare(true);
    }, COMPARE_AGAIN_MS);
  }

  /** Pings from `since` on were slow, which a comparison begun meanwhile may not have known. */
  slow(since: number): void {
    const last = this.last;
    const wait = last === undefined || last >= since ? 0 : last + SLOW_COMPARE_GAP_MS - Date.now();
    this.soon(Math.max(0, wait));
  }

  /** A comparison opens its handshakes now, whatever asked for it. */
  started(): void {
    this.last = Date.now();
    this.stopSecond();
  }

  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.stopSecond();
  }

  private stopSecond(): void {
    clearTimeout(this.second);
    this.second = undefined;
  }
}

/** The paths best first; those whose score is unknown last, in the order given. */
export function rankPaths<T extends PathRef>(paths: ReadonlyArray<T>, times: PathTimes): T[] {
  const entries: RankedPathEntry<T>[] = paths.map((path: T, order: number): RankedPathEntry<T> => ({
    path,
    order,
    score: times.score(path),
  }));
  entries.sort((a: RankedPathEntry<T>, b: RankedPathEntry<T>): number => {
    if (a.score !== null && b.score !== null && a.score !== b.score) {
      return a.score - b.score;
    }
    if (a.score === null && b.score !== null) {
      return 1;
    }
    if (a.score !== null && b.score === null) {
      return -1;
    }
    return a.order - b.order;
  });
  return entries.map((entry: RankedPathEntry<T>): T => entry.path);
}

/** Whether to move from `current` to `best`: off a failing path, or to one clearly better by score. */
export function shouldMove(current: PathRef, best: PathRef, times: PathTimes, failing: boolean): boolean {
  if (best.key === current.key) {
    return false;
  }
  if (failing) {
    return true;
  }
  const toScore = times.score(best);
  if (toScore === null) {
    return false;
  }
  const fromScore = times.score(current);
  if (fromScore === null) {
    return true;
  }
  return clearlyBetter(toScore, fromScore);
}

/** Whether a path's score beats the current one's by enough to move there. */
function clearlyBetter(score: number, current: number): boolean {
  return score <= current * MOVE_RATIO && current - score >= MIN_MOVE_GAIN;
}
