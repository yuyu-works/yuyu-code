// Keep the trial sizes, timing and estimates in sync with shared/remote/trial.ts.
import { CancelController } from '../transport/Transport';
import type { CancelSignal } from '../transport/Transport';
import { BURST_BYTES, CARRY_RATIO, HELD_UP_MS, HELD_UP_SURE, PathTimes, rankPaths, roundTrips, WAITS_LEAST } from './PathTimes';
import type { PathRef } from './PathTimes';

export const PATH_TRIAL_FEATURE = 'path-trial';
const MAX_PAD = 16 * 1024;
const TRIAL_PADS = [1, MAX_PAD, MAX_PAD, MAX_PAD, MAX_PAD];
const TRIAL_TIMEOUT_MS = 5000;
const TRIAL_ROUND_TRIPS = 3;
const MAX_TRIALS = 2;
const TIMED_PINGS = 2 * WAITS_LEAST;
const TIMED_GAP_MS = 100;
const TIMED_MS = 6000;

interface PendingPing {
  answered?: () => void;
}

/** A connection keeps its reply order across trials, standby promotion and hello. */
export class PaddedPings {
  private readonly pending: PendingPing[] = [];
  private readonly send: (pad: number, cut: CancelSignal) => Promise<void>;
  private writing: Promise<void> = Promise.resolve();

  constructor(send: (pad: number, cut: CancelSignal) => Promise<void>) {
    this.send = send;
  }

  ask(pad: number, cut: CancelSignal, answered?: () => void): Promise<void> {
    // Do not queue a whole train in the encrypted channel. Once cut, no more may be written.
    const writing = this.writing.then(async (): Promise<void> => {
      if (cut.aborted) return;
      const ping: PendingPing = { answered };
      this.pending.push(ping);
      try {
        await this.send(pad, cut);
      } catch (error) {
        const index = this.pending.indexOf(ping);
        if (index >= 0) this.pending.splice(index, 1);
        throw error;
      }
    });
    this.writing = writing.catch((): void => {});
    return writing;
  }

  receive(pad: string | undefined): boolean {
    if (typeof pad !== 'string') return false;
    this.pending.shift()?.answered?.();
    return true;
  }
}

export interface TrialChannel {
  readonly receivedBytes: number;
  readonly roundTrip: number;
  readonly trialClosed: CancelSignal;
  readonly padded: PaddedPings;
}

export interface TimedPath extends PathRef {
  channel: TrialChannel;
  burst?: () => number;
}

interface Tried {
  seen: number;
  likely: number;
}

/** A timeout measures what got through. Losing the connection says nothing about its rate. */
export function tryPath(channel: TrialChannel, rttMs: number, cut: CancelSignal): Promise<Tried | null> {
  if (cut.aborted || channel.trialClosed.aborted) return Promise.resolve(null);
  const before = channel.receivedBytes;
  const startedAt = Date.now();
  let missing = TRIAL_PADS.length;
  let rtt = rttMs;
  const sending = new CancelController();
  return new Promise<Tried | null>((resolve): void => {
    const end = (tried: Tried | null): void => {
      if (sending.signal.aborted) return;
      sending.abort();
      clearTimeout(timer);
      offClose();
      offCut();
      resolve(tried);
    };
    const measure = (): void => {
      const came = (channel.receivedBytes - before) * 1000;
      const tookMs = Date.now() - startedAt;
      const likely = came / Math.max(1, rtt, tookMs - TRIAL_ROUND_TRIPS * rtt);
      end({ seen: Math.min(likely, came / Math.max(1, tookMs - rtt)), likely });
    };
    const timer = setTimeout(measure, TRIAL_TIMEOUT_MS);
    const offClose = channel.trialClosed.onCancel((): void => end(null));
    const offCut = cut.onCancel((): void => end(null));
    const answered = (): void => {
      if (sending.signal.aborted) return;
      if (missing === TRIAL_PADS.length) rtt = Math.min(rtt, Date.now() - startedAt);
      if (--missing === 0) measure();
    };
    for (const pad of TRIAL_PADS) {
      channel.padded.ask(pad, sending.signal, answered).catch((): void => end(null));
    }
  });
}

/** Already-open standby counts at trial time. Rank other relays by rate, preserving ties. */
export function carriers(times: PathTimes, origins: string[], current: string, standby?: string): string[] {
  const least = (times.pace(current) ?? 0) * CARRY_RATIO;
  const pace = (origin: string): number => times.pace(`relay ${origin}`) ?? 0;
  return Array.from(new Set<string>(origins)).filter((origin: string): boolean => {
    const key = `relay ${origin}`;
    return key !== current && key !== standby && (times.mayTry(key) || pace(origin) >= least);
  }).sort((a: string, b: string): number => pace(b) - pace(a)).slice(0, MAX_TRIALS);
}

export async function tryPaths(times: PathTimes, paths: TimedPath[], cut: CancelSignal): Promise<void> {
  const due = paths.filter((path: TimedPath): boolean => times.mayTry(path.key));
  const best = rankPaths(due, times).slice(0, MAX_TRIALS);
  await Promise.all(best.map(async (path: TimedPath): Promise<void> => {
    const result = await tryPath(path.channel, times.least(path.key) ?? path.channel.roundTrip, cut);
    if (result !== null && !cut.aborted && !path.channel.trialClosed.aborted) times.carries(path.key, result.likely, result.seen);
  }));
}

function timePath(path: TimedPath, times: PathTimes, cut: CancelSignal): Promise<void> {
  const channel = path.channel;
  if (cut.aborted || channel.trialClosed.aborted) return Promise.resolve();
  const sent: number[] = [];
  const took = [channel.roundTrip];
  let left = TIMED_PINGS;
  let behind = 0;
  const heldUp = (ms: number): boolean => ms > roundTrips(took).usual + HELD_UP_MS;
  const late = (): boolean => sent.length > 0 && heldUp(Date.now() - sent[0]);
  const sending = new CancelController();
  return new Promise<void>((resolve): void => {
    let asking: ReturnType<typeof setTimeout> | undefined;
    const end = (closed: boolean): void => {
      if (sending.signal.aborted) return;
      sending.abort();
      clearTimeout(asking);
      clearTimeout(timer);
      offClose();
      offCut();
      if (!cut.aborted && !closed) {
        if (behind === 0 && late()) took.push(Date.now() - sent[0]);
        if ((path.burst?.() ?? 0) >= BURST_BYTES) times.disturbed(path.key);
        else times.answers(path.key, took);
      }
      resolve();
    };
    const timer = setTimeout((): void => end(false), TIMED_MS);
    const offClose = channel.trialClosed.onCancel((): void => end(true));
    const offCut = cut.onCancel((): void => end(true));
    const answered = (): void => {
      if (sending.signal.aborted) return;
      const sentAt = sent.shift();
      if (sentAt === undefined) return;
      // All replies behind a stall waited for the same one.
      if (behind > 0) behind--;
      else {
        const ms = Date.now() - sentAt;
        if (heldUp(ms)) behind = sent.length;
        took.push(ms);
      }
      const held = took.filter(heldUp).length;
      const enough = took.length >= WAITS_LEAST && (held === 0 || held >= HELD_UP_SURE);
      if (enough || (left === 0 && sent.length === 0)) end(false);
    };
    const ask = (): void => {
      if (sending.signal.aborted) return;
      if (!late()) {
        left--;
        sent.push(Date.now());
        channel.padded.ask(1, sending.signal, answered).catch((): void => end(true));
      }
      if (left > 0) asking = setTimeout(ask, TIMED_GAP_MS);
    };
    ask();
  });
}

export async function timePaths(times: PathTimes, current: PathRef, paths: TimedPath[],
  beside: TimedPath | null, cut: CancelSignal): Promise<void> {
  const timed = paths.filter((path: TimedPath): boolean =>
    times.unsure(path.key) && (beside !== null || times.beats(path, current, path)));
  if (timed.length === 0 && beside === null) return;
  for (const path of paths) {
    if (!timed.includes(path)) path.channel.padded.ask(1, cut).catch((): void => {});
  }
  const own = beside !== null ? timePath(beside, times, cut) : null;
  await Promise.all(timed.map((path: TimedPath): Promise<void> => timePath(path, times, cut)));
  if (own !== null && !paths.some((path: TimedPath): boolean => times.beats(path, current, current))) await own;
}
