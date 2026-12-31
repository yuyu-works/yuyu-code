// Keep the path costs and measurement windows in sync with shared/remote/paths.ts.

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
export const FAILURE_WINDOW_MS = 10 * 60_000;

/** Maximum failure escalation steps (1 -> 120, 2 -> 240, 3+ -> 480). */
export const MAX_FAILURE_DOUBLINGS = 3;

/** Base additive penalty in ms for the first recent failure. */
export const FAILURE_BASE_PENALTY_MS = 120;

/** Immediate cooldown after a single failure so reconnects avoid the path that just dropped. */
export const RECENT_DROP_COOLDOWN_MS = 90_000;

/** Extended cooldown after >= 2 failures within FAILURE_WINDOW_MS. */
export const REPEATED_FAILURE_COOLDOWN_MS = 15 * 60_000;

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

/**
 * So does a median over this many times what it was when the session settled on the path. No single
 * ping shows a path that slows bit by bit, or to less than twice as long.
 */
export const RISE_RATIO = 1.5;

/** How much more than it was that median has to be as well, or the jitter of a near path would do. */
export const RISE_MS = 40;

/**
 * The least time from one comparison that slow pings ask for to the next: about twelve idle pings,
 * so the next comparison goes by a median of fresh samples.
 */
export const SLOW_COMPARE_GAP_MS = 2 * 60_000;

/** The same for a path that got worse, or may have: soon known, that is no reason again. */
export const WORSE_COMPARE_GAP_MS = 30_000;

/**
 * How long after something long went over a path a ping may still wait behind more of it: longer
 * than a host that takes something long goes between the pings it sends meanwhile.
 */
export const HOLD_MS = 2_000;

/** How many small round trips a path's average is over, about ten minutes of pings. */
export const WAITS_KEPT = 60;

/** From how many on that average says something of the path. */
export const WAITS_LEAST = 20;

/** How many of them have to be held up for that to be a habit of the path, not chance. */
export const HELD_UP_LEAST = 3;

/** How long a path's round trips are remembered once the session left it. */
export const WAITS_MS = 60 * 60_000;

/** With fewer than so many of them held up, it takes twice as many to say how often that happens. */
export const HELD_UP_SURE = 5;

/** How much longer than usual a round trip takes when it was held up, and not only jittered. */
export const HELD_UP_MS = 100;

/**
 * How many times over what a small round trip is held up on average counts. What somebody asks for
 * comes in some ten packets, each of which may be lost, and waits for the last.
 */
export const WAIT_WEIGHT = 3;

/**
 * What has to come from the host while a ping is out, more than always comes in that time, for its
 * answer to have waited behind that.
 */
export const LOAD_BYTES = 4 * 1024;

/**
 * So much of what a session brings in at once may be all that a path holds up, for whatever else
 * goes over it as well. On another path it would do the same.
 */
export const BURST_BYTES = 64 * 1024;

/** For how long more has to wait at the host than gets through before that is a backlog. */
export const BACKLOG_MS = 20_000;

/** An older host does not say: there it has to do that pings wait this much longer behind what came. */
export const BEHIND_MS = 300;

/**
 * A path with a shorter round trip than this is little more than the two ends, which every other
 * path goes through as well. What holds it up counts once, one that was held up is no reason to ask
 * it, and no backlog one to leave it where it is a direct one.
 */
export const NEAR_MS = 30;

/** For how long more has to wait at the host for pings to wait behind that, and not by chance. */
export const LATE_MS = 3_000;

/** With a backlog, a device moves to a path that carries at least this many times as much. */
export const CARRY_RATIO = 1.5;

/** A path that carries this much a second gets through any backlog soon enough. */
export const CARRIES_ENOUGH = 512 * 1024;

/** How long what a path carried is remembered. */
export const CARRIED_MS = 60 * 60_000;

/** How long after a trial the path may be tried again: one so small may have gone badly by chance. */
export const TRY_AGAIN_MS = 10 * 60_000;

/** How long a backlog has to last before a device moves to a path nobody knows the pace of. */
export const UNTRIED_MS = 60_000;

/**
 * How long after a move the path it left has to be better by far to be moved back to, and how long
 * what came of late counts.
 */
export const RETURN_MS = 30 * 60_000;

/** How often a session off a path it left is compared again, to go back in time. */
export const AWAY_COMPARE_MS = 10 * 60_000;

/** The share of the current path's score that one has to have then, instead of MOVE_RATIO. */
export const RETURN_RATIO = 0.4;

/** How long what a path was asked to hold up counts. */
export const ASKED_MS = RETURN_MS;

/**
 * How long it does where one or two were held up for most of the time, and how long after it was
 * asked another is no reason to ask the path a session is on again.
 */
export const ASK_AGAIN_MS = 5 * 60_000;

/** Over how long at least what comes in is averaged: about from one idle ping to the next. */
const RATE_MS = 8_000;

/** How long after a comparison the paths it left in doubt are tried again. */
export const COMPARE_AGAIN_MS = 10_000;

/** How long a candidate path has to finish its handshake. */
export const PROBE_TIMEOUT_MS = 4_000;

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
  /** How much slower (ms) the path counts when paths are ranked, but not in whether to move. */
  handicapMs?: number;
}

/** The most of what was noted within the last `forMs`. */
interface Peak { value: number; at: number; }
interface Wait { ms: number; usual: number; at: number; }
interface Answer { extra: number; at: number; until: number; }
interface Pace { bytesPerSec: number; seen?: number; at: number; }
interface Level { usual: number; own: number; known: number; }
interface Reading { at: number; bytes: number; }

class RecentPeak {
  private kept: Peak[] = [];
  private readonly forMs: number;
  private readonly now: () => number;

  constructor(forMs: number, now: () => number) {
    this.forMs = forMs;
    this.now = now;
  }

  note(value: number): void {
    const now = this.now();
    this.kept = this.kept.filter((each) => each.value > value && now - each.at < this.forMs);
    this.kept.push({ value, at: now });
  }

  /** 0 without any. */
  get value(): number {
    const now = this.now();
    return this.kept.find((each: Peak) => now - each.at < this.forMs)?.value ?? 0;
  }

  clear(): void {
    this.kept = [];
  }
}

/** The round trips, pace and failures of each path, by key. */
export class PathTimes {
  private readonly samples = new Map<string, number[]>();
  /** What each path's last round trips took at first, and what was usual there then. */
  private readonly waits = new Map<string, Wait[]>();
  /** How much longer than usual one takes on average, as each path was last asked, and until when. */
  private readonly asked = new Map<string, Answer>();
  /** Those to be asked, as they may hold up more than is known. */
  private readonly questioned = new Set<string>();
  /** Bytes a second each path carries, as a backlog last showed, or a trial that saw as many. */
  private readonly carried = new Map<string, Pace>();
  /** Bytes a second that came from the host over whichever path had the session. */
  private readonly demand: RecentPeak;
  /** When a comparison moved the session off each path it has not been on since. */
  private readonly leftAt = new Map<string, number>();
  /** Samples set aside until the path's next one, as they may have been held up. */
  private readonly doubted = new Map<string, number>();
  /**
   * What a round trip took on each path when the session settled on it, from which it may rise: the
   * usual one, and on average by the session's own pings, and as far as is known.
   */
  private readonly levels = new Map<string, Level>();
  /** Those whose only sample is from the last network, a guess until they are timed on this one. */
  private readonly guessed = new Set<string>();
  private readonly failures = new Map<string, number[]>();
  private readonly repeatedCooldownUntil = new Map<string, number>();
  private readonly lastFailureSeq: Map<string, number> = new Map();
  private failureSequenceCounter: number = 0;
  private readonly now: () => number;

  constructor(now: () => number = (): number => Date.now()) {
    this.now = now;
    this.demand = new RecentPeak(RETURN_MS, now);
  }

  /**
   * A round trip measured on `key`; `first` is what it took before another one checked it. Whether
   * it was held up.
   */
  sample(key: string, ms: number, first: number = ms): boolean {
    if (!Number.isFinite(ms) || ms < 0) return false;
    const kept = (this.guessed.delete(key) ? undefined : this.samples.get(key)) ?? [];
    const usual = kept.length > 0 ? median(kept) : ms;
    // The faster counts of one set aside and the one after it.
    kept.push(Math.min(ms, this.doubted.get(key) ?? ms));
    this.doubted.delete(key);
    if (kept.length > PATH_SAMPLES) kept.shift();
    this.samples.set(key, kept);
    const waits = this.waits.get(key) ?? [];
    waits.push({ ms: first, usual, at: this.now() });
    if (waits.length > WAITS_KEPT) waits.shift();
    this.waits.set(key, waits);
    return first - usual > HELD_UP_MS;
  }

  /** Takes back the path's last sample, which is to be checked; undefined when it has none. */
  takeLast(key: string): number | undefined {
    this.waits.get(key)?.pop();
    return this.samples.get(key)?.pop();
  }

  /**
   * How much longer than usual a small round trip takes on average, as some are held up: as the
   * path was asked of late, or else by the pings on it; null while too few were timed to say.
   */
  extraWait(key: string): number | null {
    return this.answered(key) ?? this.ownWait(key);
  }

  private answered(key: string): number | null {
    const asked = this.asked.get(key);
    return asked && this.now() < asked.until ? asked.extra : null;
  }

  /** The same by the pings on the path, of which one that took what became usual was not held up. */
  private ownWait(key: string): number | null {
    const usual = this.rtt(key) ?? 0;
    const since = this.now() - WAITS_MS;
    const extras = (this.waits.get(key) ?? [])
      .filter((wait: Wait) => wait.at >= since)
      .map((wait) => wait.ms - Math.max(wait.usual, usual));
    const held = extras.filter((extra) => extra > HELD_UP_MS);
    if (held.length < HELD_UP_LEAST) return extras.length < WAITS_LEAST ? null : 0;
    return sum(held) / Math.max(extras.length, WAITS_LEAST);
  }

  /**
   * The path was asked for round trips over a connection that carries nothing else, which `took` so
   * long. What is usual of so many goes before what the last few pings took, and those from now on
   * tell whether it gets worse.
   */
  answers(key: string, took: ReadonlyArray<number>): void {
    const answer = roundTrips(took);
    const usual = answer.usual;
    this.samples.set(key, [usual, usual, usual]);
    this.waits.delete(key);
    this.guessed.delete(key);
    this.doubted.delete(key);
    this.questioned.delete(key);
    const now = this.now();
    this.asked.set(key, { extra: answer.extra, at: now, until: now + (answer.sure ? ASKED_MS : ASK_AGAIN_MS) });
  }

  /**
   * The path was asked while a burst came over it, which tells nothing, and it is not asked again
   * for a while. Unless an earlier answer counts, it is taken to hold nothing up meanwhile: by the
   * pings that waited behind the burst, any idle path would seem better.
   */
  disturbed(key: string): void {
    this.questioned.delete(key);
    const at = this.now();
    const prior = this.asked.get(key);
    if (prior !== undefined && at < prior.until) prior.at = at;
    else this.asked.set(key, { extra: 0, at, until: at + ASK_AGAIN_MS });
  }

  /** Whether the path has to be asked before a session moves there. */
  unsure(key: string): boolean {
    return this.answered(key) === null;
  }

  /**
   * A round trip on the path a session is on was held up, or waited behind what came meanwhile,
   * which nobody can tell apart: whether to ask the path now, as it is not known to do that.
   */
  question(key: string): boolean {
    const asked = this.asked.get(key);
    const lately = asked !== undefined && this.now() - asked.at < ASK_AGAIN_MS;
    const near = (this.rtt(key) ?? 0) < NEAR_MS;
    if (lately || near || (this.answered(key) ?? 0) > 0) return false;
    this.questioned.add(key);
    return true;
  }

  /**
   * Whether the path a session is on has to be asked for a comparison to be fair: by the pings on
   * it since, it may hold up more than is known.
   */
  inQuestion(key: string): boolean {
    if (this.questioned.has(key) || this.hasRisen(key)) return true;
    const own = this.ownWait(key) ?? 0;
    if (own === 0 || this.unsure(key)) return own > 0;
    const usual = this.rtt(key) ?? 0;
    const later = this.now() - (this.asked.get(key)?.at ?? 0) >= ASK_AGAIN_MS;
    return later && isRise(usual + this.waitCost(key), usual + this.waitCost(key, own));
  }

  /**
   * The path carries `bytesPerSec` at most, as a backlog showed; or likely as much, as a trial did,
   * which has `seen` so many.
   */
  carries(key: string, bytesPerSec: number, seen?: number): void {
    this.carried.set(key, { bytesPerSec, seen, at: this.now() });
  }

  /** Bytes a second the path carries, or null when nobody knows. */
  pace(key: string): number | null {
    const known = this.carried.get(key);
    return known && this.now() - known.at < CARRIED_MS ? known.bytesPerSec : null
  }

  /** Whether to try how much the path carries: nobody knows, or only by a trial a while ago. */
  mayTry(key: string): boolean {
    const known = this.carried.get(key);
    if (!known || this.pace(key) === null) return true;
    return known.seen !== undefined && this.now() - known.at >= TRY_AGAIN_MS
  }

  /** A path has to carry `bytesPerSec`, as much came from the host over whichever had the session. */
  needs(bytesPerSec: number): void {
    this.demand.note(bytesPerSec);
  }

  /**
   * Whether more would wait on the path than on `current`: it is known to carry less, and too
   * little for what came of late. What a trial has not seen it carry is no reason to go there.
   */
  private overrun(key: string, current: string): boolean {
    const pace = this.pace(key);
    if (pace === null) return false;
    const enough = Math.min(this.pace(current) ?? Infinity, CARRIES_ENOUGH);
    const sure = this.carried.get(key)?.seen ?? pace;
    return sure < Math.min(enough, this.demand.value * CARRY_RATIO);
  }

  /**
   * A comparison moves the session between two paths, the first of which has to be far better to be
   * taken again. With a `backlog` nobody knows how much is still to come, so none known to carry
   * less than the second will do.
   */
  moved(from: string, to: string, backlog: boolean): void {
    this.leftAt.set(from, this.now());
    this.leftAt.delete(to);
    if (backlog) this.needs((this.pace(to) ?? 0) / CARRY_RATIO);
  }

  /**
   * Whether a path the session left may be the better one again, now that it is on `current`: it
   * did so of late, or that path has answered sooner.
   */
  awayFrom(current: string): boolean {
    const rtt = this.rtt(current) ?? 0;
    for (const key of this.leftAt.keys()) {
      const at = this.leftAt.get(key) ?? -Infinity;
      if (this.now() - at < RETURN_MS + AWAY_COMPARE_MS || (this.least(key) ?? Infinity) < rtt) return true;
    }
    return false;
  }

  /**
   * The network changed. What was usual on the last one is a first guess at each path's round trip,
   * while what a path held up or carried there is no guide now.
   */
  networkChanged(): void {
    for (const key of this.samples.keys()) {
      const kept = this.samples.get(key) ?? [];
      if (kept.length === 0) continue;
      this.samples.set(key, [median(kept)]);
      this.guessed.add(key);
    }
    for (const key of this.leftAt.keys()) this.leftAt.set(key, -Infinity);
    this.doubted.clear();
    this.waits.clear();
    this.asked.clear();
    this.questioned.clear();
    this.carried.clear();
    this.demand.clear();
  }

  /**
   * Whether a session on `current`, which works, is better off on `path`, by their scores; or would
   * be if `steady`, one of the two, held no round trip up.
   */
  beats(path: PathRef, current: PathRef, steady?: PathRef): boolean {
    const score = (each: PathRef): number | null => {
      const ms = this.rtt(each.key);
      return ms === undefined ? null : this.scoreAt(each, ms, each === steady ? 0 : undefined);
    };
    const to = score(path);
    const from = score(current);
    if (to === null) return false;
    if (from === null) return true;
    if (this.overrun(path.key, current.key)) return false;
    const left = this.leftAt.get(path.key);
    const lately = left !== undefined && this.now() - left < RETURN_MS;
    // One that has got far slower since the session came to it was not what it seemed.
    const held = lately && !this.hasRisen(current.key, true);
    return clearlyBetter(to, from) && (!held || to <= from * RETURN_RATIO);
  }

  /** Whether a round trip of `ms` is far slower than the path has been. */
  isSlow(key: string, ms: number): boolean {
    const rtt = this.rtt(key);
    return rtt !== undefined && ms > rtt * SLOW_RATIO;
  }

  /** A session begins on the path, whose median may rise from what it is now. */
  began(key: string): void {
    this.leftAt.delete(key);
    this.levels.delete(key);
    this.settled(key);
  }

  /**
   * A comparison left the session on the path, whose median may rise from what it is now. A lower
   * one replaces what it could rise from only once every sample is far below that: where round trips
   * jitter, the median dips by chance now and then, and would soon seem to have risen again.
   */
  settled(key: string): void {
    const usual = this.rtt(key);
    if (usual === undefined) return;
    const most = Math.max(...(this.samples.get(key) ?? [usual]));
    const known = this.waitCost(key);
    const own = Math.max(known, this.waitCost(key, this.ownWait(key)));
    const was = this.levels.get(key);
    const level = (from: number | undefined, held: number): number =>
      from !== undefined && usual + held < from && !isRise(most + held, from) ? from : usual + held;
    this.levels.set(key, {
      usual: level(was?.usual, 0),
      own: level(was?.own, own),
      known: level(was?.known, known),
    });
  }

  /**
   * Whether the path has become far slower than when the session settled on it, by the session's
   * own pings, or as far as is `known`.
   */
  hasRisen(key: string, known: boolean = false): boolean {
    const usual = this.rtt(key);
    const level = this.levels.get(key);
    if (usual === undefined || !level) return false;
    if (isRise(level.usual, usual)) return true;
    return known
      ? isRise(level.known, usual + this.waitCost(key))
      : isRise(level.own, usual + this.waitCost(key, this.ownWait(key)));
  }

  /** The path failed or timed out. */
  failed(key: string): void {
    const now = this.now();
    const existingUntil = this.repeatedCooldownUntil.get(key);
    if (existingUntil !== undefined && now >= existingUntil) {
      this.repeatedCooldownUntil.delete(key);
    }
    const kept = this.retainedFailures(key, now);
    kept.push(now);
    this.failures.set(key, kept);
    this.failureSequenceCounter += 1;
    this.lastFailureSeq.set(key, this.failureSequenceCounter);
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
    this.lastFailureSeq.clear();
    this.failureSequenceCounter = 0;
    this.repeatedCooldownUntil.clear();
    return held;
  }

  /** The median of the path's recent RTT samples, or undefined before the first sample. */
  rtt(key: string): number | undefined {
    const kept = this.samples.get(key);
    if (kept === undefined || kept.length === 0) {
      return undefined;
    }
    return median(kept);
  }

  least(key: string): number | null {
    const kept = this.samples.get(key);
    return kept && kept.length > 0 ? Math.min(...kept) : null;
  }

  /** Jitter penalty derived from recent RTT samples on `key`. */
  jitterPenalty(key: string): number {
    const kept = this.samples.get(key);
    if (!kept || kept.length === 0) return 0;
    return jitterPenalty(kept);
  }

  /** Monotonic sequence of the latest failure on `key` (0 if never failed), for rotating cooling endpoints. */
  lastFailureSequence(key: string): number {
    return this.lastFailureSeq.get(key) ?? 0;
  }

  /**
   * What a path costs for the round trips it holds up, or for the jitter of the last few, as far as
   * that is more than the path always has. A relay on which too few were timed is taken to be as the
   * best of the paths that are known: what holds up those may be the network at either end, which a
   * relay's go through as well. A direct address gets the benefit of the doubt.
   */
  heldUp(path: PathRef): number {
    const key = path.key;
    const extra = this.extraWait(key);
    const jitter = this.jitterPenalty(key);
    if (extra !== null) return Math.max(this.waitCost(key), jitter - 2 * extra);
    return Math.max(path.relay ? this.leastWait() * WAIT_WEIGHT : 0, jitter);
  }

  /** What a path's `extraWait` counts, 0 while it is not known. */
  private waitCost(key: string, extra: number | null = this.extraWait(key)): number {
    const near = (this.rtt(key) ?? 0) < NEAR_MS;
    return (extra ?? 0) * (near ? 1 : WAIT_WEIGHT);
  }

  /** The least `extraWait` of any path, 0 while none is known. */
  private leastWait(): number {
    let least = Infinity;
    for (const key of this.samples.keys()) least = Math.min(least, this.extraWait(key) ?? Infinity);
    return least === Infinity ? 0 : least;
  }

  /** Number of failures on `key` within FAILURE_WINDOW_MS (10 min). */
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
    const kept = this.samples.get(path.key);
    const from = this.score(current);
    if (!kept || kept.length === 0 || from === null) return false;
    const hoped = this.scoreBefore(path) ?? this.scoreAt(path, 0);
    const score = this.score(path);
    if (score === null || clearlyBetter(score, from) || !clearlyBetter(hoped, from)) return false;
    const last = kept.pop();
    if (last === undefined) return false;
    this.doubted.set(path.key, last);
    return true;
  }

  /** Whether the path's last sample is set aside, so the next one settles how fast it is. */
  inDoubt(key: string): boolean {
    return this.doubted.has(key);
  }

  /**
   * Composite stability score of `path`, as if it were `handicapMs` slower, or null before its
   * first sample. Lower is better.
   */
  score(path: PathRef, handicapMs: number = 0): number | null {
    const rtt = this.rtt(path.key);
    return rtt === undefined ? null : this.scoreAt(path, rtt + handicapMs);
  }

  /** The score `path` had until its last sample, or null when that is its first. */
  private scoreBefore(path: PathRef): number | null {
    const kept = this.samples.get(path.key);
    const last = kept?.pop();
    if (!kept || last === undefined) return null;
    const score = this.score(path);
    kept.push(last);
    return score;
  }

  /** The score `path` has with a round trip of `rtt`, when `held` is what it costs beside that. */
  scoreAt(path: PathRef, rtt: number, held: number = this.heldUp(path)): number {
    const base = effectiveRtt(rtt) + held + failurePenalty(this.recentFailureCount(path.key));
    if (path.relay) {
      const loadPenalty =
        typeof path.penaltyMs === 'number' && Number.isFinite(path.penaltyMs) && path.penaltyMs > 0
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

  /** Whether the session would leave a path that scores `current` for `path`, if that took `rtt`. */
  isWorthMoving(path: PathRef, rtt: number, current: number): boolean {
    return clearlyBetter(this.scoreAt(path, rtt), current);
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
      this.lastFailureSeq.delete(key);
    } else if (kept.length !== existing.length) {
      this.failures.set(key, kept);
    }
    return kept;
  }
}

/** A slow ping, or the handshake a session begins with, which another ping checks. */
interface Doubtful {
  sentAt: number;
  ms: number;
  handshake?: boolean;
}

/** What a session's connection brings in, which its pings wait behind. */
export interface PathLoad {
  relay: boolean;
  /** Bytes the connection has brought in all. */
  received(): number;
  /** More has waited at the host than gets through for a while. */
  backlog(): void;
  /** A ping that went at `since` was held up, by the path or by what came meanwhile. */
  heldUp?(since: number): void;
}

/**
 * The pings that time the path a session is on. A slow one may only have been held up, so another
 * goes at once and the faster of the two counts, which is the first once the second has taken as
 * long. The handshake a session begins with is checked so as well, slow or not: of a new path there
 * is nothing else to go by.
 *
 * One that waits behind what the host sends times the queue, not the path, so it may only show the
 * path to be faster than known. Its answer tells whether more waits there than the path carries,
 * and what came meanwhile how much that is.
 */
export class PathPings {
  /** What the connection had brought when the ping awaited went, and how much more came since. */
  private from = 0;
  private more: () => number = (): number => 0;
  /** For how long more has waited at the host than gets through, by its last answer. */
  private behindMs = 0;
  /** By an older host: when the first ping went that waited behind what came, and if the last did. */
  private lateSince: number | null = null;
  private wasLate = false;
  /** What the connection had brought when what comes in was last looked at, and when that was. */
  private looked: Reading | null = null;
  /** Bytes a second that came in between the last looks. */
  private rates: number[] = [];
  /** When the ping went whose answer is awaited. */
  private sentAt: number | null = null;
  /** How many answers are to come, and how many of them before that one. */
  private unanswered = 0;
  private ahead = 0;
  /** Whether that answer may have waited behind something long, and until when others may. */
  private held = false;
  private heldUntil = 0;
  /** What that one checks. */
  private first: Doubtful | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Whoever waits for that check. */
  private readonly waiting: (() => void)[] = [];

  private readonly times: PathTimes;
  private readonly key: string;
  private readonly send: () => void;
  private readonly slow: (since: number, risen: boolean) => void;
  private readonly load?: PathLoad;

  constructor(times: PathTimes, key: string, send: () => void,
    slow: (since: number, risen: boolean) => void, load?: PathLoad) {
    this.times = times;
    this.key = key;
    this.send = send;
    this.slow = slow;
    this.load = load;
  }

  get backlogMs(): number {
    if (this.behindMs < BACKLOG_MS) return 0;
    if ((this.times.pace(this.key) ?? 0) >= CARRIES_ENOUGH) return 0;
    return this.load?.relay || (this.times.rtt(this.key) ?? 0) >= NEAR_MS ? this.behindMs : 0;
  }

  /** The session begins, its handshake being the path's last sample. */
  begin(): void {
    const ms = this.times.takeLast(this.key);
    if (ms !== undefined) this.check({ sentAt: Date.now(), ms, handshake: true });
  }

  /** Resolves once no check is under way, before which a comparison might go by a stall. */
  checked(): Promise<void> {
    return this.first ? new Promise<void>((resolve) => { this.waiting.push(resolve); }) : Promise.resolve();
  }

  /** Records a ping, whose answer comes after that to any still awaited. */
  sent(): void {
    if (this.sentAt === null) {
      this.sentAt = Date.now();
      this.ahead = this.unanswered;
      this.from = this.load?.received() ?? 0;
      this.more = this.countMore();
      this.held = this.sentAt < this.heldUntil;
      this.look(this.sentAt);
    }
    this.unanswered++;
  }

  /** Sends a ping to check a handshake or a slow sample. */
  private ping(): void {
    this.sent();
    this.send();
  }

  /** Counts the bytes beyond the recent steady rate. */
  countMore(): () => number {
    const at = Date.now();
    const from = this.load?.received() ?? 0;
    return () => {
      const always = this.rates.length < 2 ? 0 : Math.min(...this.rates);
      return (this.load?.received() ?? 0) - from - (always * (Date.now() - at)) / 1000;
    };
  }

  /** Notes how much came since the last look, once that is long enough ago for an average. */
  private look(now: number): void {
    if (!this.load) return;
    const bytes = this.load.received();
    const looked = this.looked;
    if (looked && now - looked.at < RATE_MS) return;
    if (looked) {
      const rate = ((bytes - looked.bytes) * 1000) / (now - looked.at);
      this.rates = this.rates.slice(-1);
      this.rates.push(rate);
      this.times.needs(rate);
    }
    this.looked = { at: now, bytes };
  }

  /**
   * Something long goes over the path, either way: a part of it came, or the host pinged, as it
   * does while it takes one. Pings and their answers wait behind it, so a slow one tells nothing.
   */
  hold(): void {
    this.held = true;
    this.heldUntil = Date.now() + HOLD_MS;
  }

  /**
   * An answer came, to the first ping still without one. `behind` is for how long more has waited
   * at the host than gets through, when it says.
   */
  pong(at: number, behind?: number): void {
    const sentAt = this.sentAt;
    const first = this.first;
    const held = this.held;
    this.unanswered = Math.max(0, this.unanswered - 1);
    if (sentAt === null || this.ahead-- > 0) return;
    const ms = at - sentAt;
    const usual = this.times.rtt(this.key);
    const came = (this.load?.received() ?? 0) - this.from;
    const late = came >= LOAD_BYTES && usual !== undefined && ms >= usual + BEHIND_MS;
    // With a backlog one ping may find the way free by chance, but hardly two in a row.
    if (late) this.lateSince ??= sentAt;
    else if (!this.wasLate) this.lateSince = null;
    this.wasLate = late;
    this.found(behind ?? (this.lateSince === null ? 0 : at - this.lateSince));
    const more = this.more();
    const loaded = this.behindMs >= LATE_MS || more >= LOAD_BYTES;
    if (first) {
      this.held ||= loaded;
      return this.settle(first, ms);
    }
    this.stop();
    if (held) return;
    if (loaded && usual !== undefined && ms > usual) {
      const byThat = this.behindMs >= LATE_MS || more >= BURST_BYTES;
      if (!byThat && ms - usual > HELD_UP_MS) this.load?.heldUp?.(sentAt);
      return;
    }
    if (this.times.isSlow(this.key, ms)) return this.check({ sentAt, ms });
    this.judge(sentAt, this.times.sample(this.key, ms));
  }

  /** For `behindMs` now, more has waited at the host than gets through. */
  private found(behindMs: number): void {
    this.behindMs = behindMs;
    if (behindMs < BACKLOG_MS) return;
    // The last look may have been just after the end of what waited.
    if (this.rates.length > 0) this.times.carries(this.key, Math.max(...this.rates));
    if (this.backlogMs > 0) this.load?.backlog();
  }

  networkChanged(): void {
    this.stop();
    this.looked = null;
    this.rates = [];
    this.behindMs = 0;
    this.lateSince = null;
    this.wasLate = false;
    this.heldUntil = 0;
  }

  /** Times nothing more until the next ping. */
  stop(): void {
    clearTimeout(this.timer);
    this.sentAt = null;
    this.first = null;
    for (const resolve of this.waiting.splice(0)) resolve();
  }

  /** Checks `first` by a ping that goes now and is waited for no longer than that took. */
  private check(first: Doubtful): void {
    this.first = first;
    this.timer = setTimeout(() => this.settle(first, first.ms), first.ms);
    this.ping();
  }

  /** The ping that checks `first` took `ms`, or has gone as long without an answer. */
  private settle(first: Doubtful, ms: number): void {
    const faster = Math.min(ms, first.ms);
    const slow = this.times.isSlow(this.key, faster);
    // Of two slow ones nothing is known when the second waited behind something long.
    const known = !slow || !this.held;
    const heldUp = known && this.times.sample(this.key, faster, first.ms);
    if (first.handshake) this.times.began(this.key);
    this.stop();
    // A comparison follows the handshake a session begins with anyway.
    if (known) this.judge(first.sentAt, heldUp && !first.handshake, slow);
  }

  /** Asks for a comparison when the last round trip, that of the ping sent at `since`, is reason to. */
  private judge(since: number, heldUp: boolean, slow: boolean = false): void {
    const risen = this.times.hasRisen(this.key);
    if (heldUp) this.load?.heldUp?.(since);
    if (slow || risen) this.slow(since, risen);
  }
}

/** What may ask for one comparison after another. */
type Asking = 'slow' | 'worse' | 'backlog';

/**
 * When a device compares its paths: once at the soonest time asked, however often it is asked
 * meanwhile. Each comparison opens a handshake on every other path, so where round trips jitter
 * slow pings wait until SLOW_COMPARE_GAP_MS after the last comparison they asked for, and so does a
 * path that gets worse, or a backlog that lasts, each after its own; nothing else is held back, nor
 * holds them back. `compare` gets true to try only the paths the last comparison left in doubt.
 */
export class CompareTimer {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private at = 0;
  /** When the last comparison began that each asked for, and which of them ask for one now. */
  private readonly last = new Map<Asking, number>();
  private readonly wanted = new Set<Asking>();
  private second: ReturnType<typeof setTimeout> | null = null;

  private readonly compare: (again: boolean) => void;

  constructor(compare: (again: boolean) => void) {
    this.compare = compare;
  }

  /** Compares after `delay` ms, or sooner when already asked to. */
  soon(delay: number): void {
    const at = Date.now() + delay;
    if (this.timer !== null && this.at <= at) return;
    if (this.timer !== null) clearTimeout(this.timer);
    this.at = at;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.compare(false);
    }, delay);
  }

  /** The comparison left a path in doubt: that one is tried again, unless another comes first. */
  again(delay: number = COMPARE_AGAIN_MS): void {
    this.second ??= setTimeout(() => {
      this.second = null;
      this.compare(true);
    }, delay);
  }

  /** Pings from `since` on were slow, which a comparison begun meanwhile may not have known. */
  slow(since: number): void {
    this.ask('slow', since);
  }

  /** The same for a path that has risen, or is in question. */
  worse(since: number): void {
    this.ask('worse', since);
  }

  /** More waits at the host than the path carries, which every comparison since then knew. */
  backlog(): void {
    this.ask('backlog', Infinity);
  }

  private ask(asking: Asking, since: number): void {
    const last = this.last.get(asking);
    const gapMs = asking === 'worse' ? WORSE_COMPARE_GAP_MS : SLOW_COMPARE_GAP_MS;
    const wait = last === undefined || last >= since ? 0 : last + gapMs - Date.now();
    this.wanted.add(asking);
    this.soon(Math.max(0, wait));
  }

  /** A comparison opens its handshakes now, whatever asked for it. */
  started(): void {
    for (const asking of this.wanted) this.last.set(asking, Date.now());
    this.wanted.clear();
    this.stopSecond();
  }

  stop(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.stopSecond();
  }

  private stopSecond(): void {
    if (this.second !== null) clearTimeout(this.second);
    this.second = null;
  }
}

/**
 * The paths best first, each with its handicap; those whose score is unknown last, in the order
 * given.
 */
interface RankedPathEntry<T extends PathRef> {
  path: T;
  order: number;
  score: number | null;
}

export function rankPaths<T extends PathRef>(paths: ReadonlyArray<T>, times: PathTimes): T[] {
  const entries: RankedPathEntry<T>[] = paths.map((path: T, order: number): RankedPathEntry<T> => ({
    path,
    order,
    score: times.score(path, path.handicapMs),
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
  return failing || times.beats(best, current);
}

/**
 * With a backlog on `current`, the path that gets through it soonest: the one that carries the
 * most, when that is clearly more; or, once the backlog has lasted for `lastedMs`, the best of
 * those nobody knows the pace of. Null to stay.
 */
export function shouldCarry<T extends PathRef>(
  current: PathRef,
  paths: ReadonlyArray<T>,
  times: PathTimes,
  lastedMs: number,
): T | null {
  const from = times.pace(current.key);
  if (from === null || from >= CARRIES_ENOUGH) return null;
  let best: T | null = null;
  let most = from * CARRY_RATIO;
  for (const path of paths) {
    const pace = times.pace(path.key);
    if (path.key === current.key || pace === null || pace < most) continue;
    best = path;
    most = pace;
  }
  if (best || lastedMs < UNTRIED_MS) return best;
  const untried = paths.filter(
    (path: T): boolean => path.key !== current.key && times.pace(path.key) === null && times.rtt(path.key) !== undefined,
  );
  return rankPaths(untried, times)[0] ?? null;
}

/**
 * What round trips one soon after the other say of a path, which `took` so long, one at least: what
 * is usual, and how much longer one takes on average. Of twenty, two may be held up by chance. Where
 * fewer came in the time there was, what held them up took the rest of it: `sure` is whether that
 * was more than one or two.
 */
export interface RoundTrips {
  usual: number;
  extra: number;
  sure: boolean;
}

export function roundTrips(took: ReadonlyArray<number>): RoundTrips {
  const sorted = took.slice().sort((a, b) => a - b);
  // Not the middle one, as more than half may have been held up.
  const usual = sorted[sorted.length >> 2];
  const held = sorted.map((ms) => ms - usual).filter((extra) => extra > HELD_UP_MS);
  const many = took.length >= WAITS_LEAST;
  const often = held.length >= HELD_UP_LEAST;
  return { usual, extra: many && !often ? 0 : sum(held) / took.length, sure: many || often };
}

/** The middle one of `values`, of which there is at least one. */
function median(values: ReadonlyArray<number>): number {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function sum(values: ReadonlyArray<number>): number {
  return values.reduce((total, value) => total + value, 0);
}

/** Whether a round trip that went from `from` to `to` got far slower. */
function isRise(from: number, to: number): boolean {
  return to > from * RISE_RATIO && to - from > RISE_MS;
}

/** Whether a path's score beats the current one's by enough to move there. */
export function clearlyBetter(score: number, current: number): boolean {
  return score <= current * MOVE_RATIO && current - score >= MIN_MOVE_GAIN;
}
