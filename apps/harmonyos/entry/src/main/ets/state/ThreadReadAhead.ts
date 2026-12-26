// Reads the sessions the user is likely to open next before they are opened, and saves each into
// DeviceCache so that a tap draws it at once instead of after a round trip. Ported from Kettu for
// iOS ThreadReadAhead.swift. Plain TypeScript with injected clock and reader for Node tests.

import type { SessionSummary } from '../../../../../yuyu_kit/src/main/ets/index';
import type { CachedThreadNote, DeviceCache, ReadAheadPayload } from './DeviceCache';
import { isNoteCurrent, sessionWaits } from './DeviceCache';
import { HostCallError } from './HostSessions';

export interface ThreadReadAheadLimits {
  /** How many sessions it keeps ready, the likeliest first. */
  sessions: number;
  /** As many on a metered or expensive network. */
  sessionsWhenExpensive: number;
  /** How long the user must have waited for nothing before it reads (ms). */
  idleMs: number;
  /** How long a single read may take before it is taken back (ms). */
  patienceMs: number;
  /** How long a slow line is left alone unless the network changes (ms). */
  restMs: number;
}

export const DEFAULT_READ_AHEAD_LIMITS: ThreadReadAheadLimits = {
  sessions: 30,
  sessionsWhenExpensive: 10,
  idleMs: 2000,
  patienceMs: 3000,
  restMs: 600000,
};

export interface ThreadReadAheadNetwork {
  /** Cellular, personal hotspot, or any other metered network. */
  isExpensive: boolean;
  /** Low Data Mode / constrained network where the platform reports one. */
  isConstrained: boolean;
}

export type HostNetworkCost = 'unknown' | 'free' | 'metered';

export interface ReadAheadAbortSignal {
  readonly aborted: boolean;
  onAbort(listener: () => void): () => void;
}

export interface ReadAheadClock {
  /** Resolves true when `ms` elapsed, false when aborted early. */
  sleep(ms: number, signal: ReadAheadAbortSignal): Promise<boolean>;
}

export interface ReadAheadRequestHandle {
  readonly promise: Promise<ReadAheadPayload>;
  cancel(): void;
}

export type ReadAheadReader = (sessionId: string) => ReadAheadRequestHandle;

export interface ThreadReadAheadSource {
  /** The host's sessions as it lists them, keyed by raw sessionId. */
  summaries(): Map<string, SessionSummary>;
  /** Whether the app is in front. */
  isInFront(): boolean;
  /** Whether the user waits for the answer to something they did on any computer. */
  isAwaited(): boolean;
  /** The network this device is on; undefined until known or when unknown. */
  network(): ThreadReadAheadNetwork | undefined;
  /** Whether the session's thread here follows the host, so it is current and saves itself. */
  follows(sessionId: string): boolean;
  /** The session's saved thread is now newer than one left in memory. */
  didReadAhead(sessionId: string): void;
}

interface ListedState {
  updatedAt: number;
  waits: boolean;
}

type ReadOutcome =
  | { kind: 'read'; payload: ReadAheadPayload }
  | { kind: 'late' }
  | { kind: 'failed'; error: unknown };

class AbortControllerLike {
  private isAborted: boolean = false;
  private listeners: Set<() => void> = new Set();

  readonly signal: ReadAheadAbortSignal;

  constructor() {
    const self = this;
    this.signal = {
      get aborted(): boolean {
        return self.isAborted;
      },
      onAbort(listener: () => void): () => void {
        if (self.isAborted) {
          listener();
          return (): void => {};
        }
        self.listeners.add(listener);
        return (): void => { self.listeners.delete(listener); };
      },
    };
  }

  abort(): void {
    if (this.isAborted) return;
    this.isAborted = true;
    const list = Array.from(this.listeners);
    this.listeners.clear();
    for (let i = 0; i < list.length; i++) {
      list[i]();
    }
  }
}

export function systemReadAheadClock(): ReadAheadClock {
  return {
    sleep(ms: number, signal: ReadAheadAbortSignal): Promise<boolean> {
      if (signal.aborted) return Promise.resolve(false);
      if (ms <= 0) return Promise.resolve(true);
      return new Promise<boolean>((resolve: (ok: boolean) => void): void => {
        let settled = false;
        const cleanup = signal.onAbort((): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(false);
        });
        const timer = setTimeout((): void => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(true);
        }, ms);
      });
    },
  };
}

/** Classifies HarmonyOS default network capabilities into free, metered, or unknown. */
export function classifyNetworkCost(
  hasDefaultNet: boolean,
  networkCaps: ReadonlyArray<number> | undefined,
  notMeteredCap: number,
): HostNetworkCost {
  if (!hasDefaultNet || networkCaps === undefined || networkCaps.length === 0) {
    return 'unknown';
  }
  for (let i = 0; i < networkCaps.length; i++) {
    if (networkCaps[i] === notMeteredCap) return 'free';
  }
  return 'metered';
}

export function parseNetworkCost(cost: string): ThreadReadAheadNetwork | undefined {
  if (cost === 'free') return { isExpensive: false, isConstrained: false };
  if (cost === 'metered') return { isExpensive: true, isConstrained: false };
  return undefined;
}

/** Archived itself or below an archived parent, matching host archival propagation. */
export function isSessionArchived(id: string, summaries: Map<string, SessionSummary>): boolean {
  const seen = new Set<string>();
  let current = summaries.get(id);
  while (current !== undefined && !seen.has(current.id)) {
    seen.add(current.id);
    if (current.archivedAt !== undefined) return true;
    const parentId = current.parentId;
    if (parentId === undefined || parentId.length === 0) break;
    current = summaries.get(parentId);
  }
  return false;
}

function isBotMain(summary: SessionSummary): boolean {
  return summary.origin === 'bot_main' || summary.bot?.role === 'main';
}

function isRunningStatus(summary: SessionSummary): boolean {
  return summary.status === 'running' || summary.status === 'awaiting_permission';
}

/**
 * The sessions worth having ready, the likeliest to be opened first: those that wait for the
 * user, those at work, those that ended and were not seen yet, each Bot's latest main chat,
 * and then the ones that changed last.
 */
export function likelySessions(summaries: Map<string, SessionSummary>, limit: number): SessionSummary[] {
  const latestOfBots = new Map<string, SessionSummary>();
  const candidates: SessionSummary[] = [];
  for (const summary of summaries.values()) {
    if (summary.prepared === true || summary.origin === 'subagent' || summary.origin === 'unknown' ||
        isSessionArchived(summary.id, summaries)) {
      continue;
    }
    if (isBotMain(summary)) {
      const botId = summary.bot?.botId;
      if (botId !== undefined && botId.length > 0) {
        const current = latestOfBots.get(botId);
        if (current === undefined || current.updatedAt < summary.updatedAt) {
          latestOfBots.set(botId, summary);
        }
      }
    }
    candidates.push(summary);
  }
  const rankOf = (summary: SessionSummary): number => {
    if (sessionWaits(summary)) return 0;
    if (isRunningStatus(summary)) return 1;
    if (summary.attention === 'unread' || summary.attention === 'error' ||
        (summary.attention === undefined && summary.unread)) {
      return 2;
    }
    if (isBotMain(summary)) {
      const botId = summary.bot?.botId ?? '';
      if (latestOfBots.get(botId)?.id === summary.id) return 3;
    }
    return 4;
  };
  const ranked = candidates.map((summary: SessionSummary) => ({
    summary,
    rank: rankOf(summary),
  }));
  ranked.sort((a, b): number => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (a.summary.updatedAt !== b.summary.updatedAt) return b.summary.updatedAt - a.summary.updatedAt;
    return a.summary.id < b.summary.id ? -1 : a.summary.id > b.summary.id ? 1 : 0;
  });
  const end = Math.min(limit, ranked.length);
  const out: SessionSummary[] = [];
  for (let i = 0; i < end; i++) {
    out.push(ranked[i].summary);
  }
  return out;
}

function isAwayError(error: unknown): boolean {
  if (error instanceof HostCallError) {
    return error.code === 'offline' || error.code === 'host_restarted';
  }
  if (error instanceof Error) {
    return error.message === 'offline' || error.message === 'host_restarted' || error.message === 'transport';
  }
  return false;
}

interface ReadingTask {
  cancel(): void;
  promise: Promise<void>;
}

export class ThreadReadAhead {
  private readonly hostId: string;
  private readonly cache: DeviceCache;
  private readonly source: ThreadReadAheadSource;
  private readonly read: ReadAheadReader;
  private readonly limits: ThreadReadAheadLimits;
  private readonly clock: ReadAheadClock;

  private isSynced: boolean = false;
  private clearings: number = 0;
  private allowed: number = 0;
  private reading: ReadingTask | null = null;
  private isDue: boolean = false;
  private resting: AbortControllerLike | null = null;
  private asked: Set<string> = new Set();
  private caughtUp: Set<string> = new Set();
  private refused: Map<string, ListedState> = new Map();
  private late: Set<string> = new Set();
  private stopped: boolean = false;

  constructor(
    hostId: string,
    cache: DeviceCache,
    source: ThreadReadAheadSource,
    read: ReadAheadReader,
    limits: ThreadReadAheadLimits = DEFAULT_READ_AHEAD_LIMITS,
    clock: ReadAheadClock = systemReadAheadClock(),
  ) {
    this.hostId = hostId;
    this.cache = cache;
    this.source = source;
    this.read = read;
    this.limits = limits;
    this.clock = clock;
    this.clearings = cache.clearings;
  }

  // MARK: What happens to the host

  /** The host is on a new connection, whose lists are still to come. */
  connected(): void {
    this.isSynced = false;
    this.clearings = this.cache.clearings;
    this.caughtUp.clear();
    this.refused.clear();
    this.update();
  }

  /** The lists are the host's own, on a new connection or the same as before. */
  synced(): void {
    this.isSynced = true;
    this.tidy();
    this.update();
  }

  disconnected(): void {
    this.isSynced = false;
    this.update();
  }

  /** The network changed, so nothing says any more that the line is slow. */
  networkChanged(): void {
    if (this.resting !== null) {
      this.resting.abort();
      this.resting = null;
    }
    this.late.clear();
    this.update();
  }

  /** A listed session changed. `update()` still has to be called once all changes are noted. */
  changed(oldSummary: SessionSummary, newSummary: SessionSummary): void {
    if (this.stopped) return;
    if (sessionWaits(newSummary) && !sessionWaits(oldSummary) && !this.source.follows(newSummary.id)) {
      this.asked.add(newSummary.id);
    }
  }

  /** Ends read-ahead permanently, as when the host is removed or the server instance switches. */
  stop(): void {
    this.stopped = true;
    if (this.resting !== null) {
      this.resting.abort();
      this.resting = null;
    }
    this.update();
  }

  /** Deletes the saved threads of sessions that are archived. */
  tidy(): void {
    void this.tidyAsync().catch((): void => {});
  }

  private async tidyAsync(): Promise<void> {
    if (this.stopped) return;
    const notes = await this.cache.notes(this.hostId);
    if (this.stopped || notes === undefined) return;
    const summaries = this.source.summaries();
    const archived: string[] = [];
    for (const id of notes.keys()) {
      if (isSessionArchived(id, summaries)) archived.push(id);
    }
    if (archived.length > 0) this.cache.removeSessions(this.hostId, archived);
  }

  // MARK: Reading

  /** Re-evaluates whether reading may run, keep going, or must stop and cancel in-flight work. */
  update(): void {
    const nextAllowed = this.allowance();
    if (nextAllowed !== this.allowed) {
      this.allowed = nextAllowed;
      if (this.reading !== null) {
        this.reading.cancel();
        this.reading = null;
      }
    }
    if (nextAllowed <= 0) return;
    this.isDue = true;
    if (this.reading !== null) return;
    const ctrl = new AbortControllerLike();
    const task: ReadingTask = {
      cancel: (): void => ctrl.abort(),
      promise: Promise.resolve(),
    };
    this.reading = task;
    task.promise = Promise.resolve()
      .then((): Promise<void> => (ctrl.signal.aborted ? Promise.resolve() : this.readDue(ctrl.signal)))
      .catch((): void => {})
      .finally((): void => {
        if (!ctrl.signal.aborted && this.reading === task) {
          this.reading = null;
        }
      });
  }

  get isReading(): boolean {
    return this.reading !== null;
  }

  async finishReading(): Promise<void> {
    if (this.reading !== null) {
      await this.reading.promise;
    }
  }

  private allowance(): number {
    if (this.stopped || !this.isSynced || this.resting !== null || this.cache.clearings !== this.clearings) {
      return 0;
    }
    if (!this.source.isInFront() || this.source.isAwaited()) return 0;
    const net = this.source.network();
    if (net === undefined || net.isConstrained) return 0;
    return net.isExpensive ? this.limits.sessionsWhenExpensive : this.limits.sessions;
  }

  private async readDue(signal: ReadAheadAbortSignal): Promise<void> {
    while (this.isDue) {
      this.isDue = false;
      const slept = await this.clock.sleep(this.limits.idleMs, signal);
      if (!slept || signal.aborted) return;
      while (true) {
        const item = await this.next(signal);
        if (item === undefined || signal.aborted) break;
        const goOn = await this.readAhead(item, signal);
        if (!goOn || signal.aborted) return;
      }
      if (signal.aborted) return;
    }
  }

  private async next(signal: ReadAheadAbortSignal): Promise<SessionSummary | undefined> {
    if (this.stopped || signal.aborted) return undefined;
    const summaries = this.source.summaries();
    const likely = likelySessions(summaries, this.limits.sessions);
    const notes = await this.cache.notes(this.hostId);
    if (signal.aborted || this.stopped || this.allowance() !== this.allowed || notes === undefined) {
      return undefined;
    }
    this.cache.expect(this.hostId, likely.map((s: SessionSummary): string => s.id));
    const cap = Math.min(this.allowed, likely.length);
    let fallbackLate: SessionSummary | undefined = undefined;
    for (let i = 0; i < cap; i++) {
      const s = likely[i];
      if (this.source.follows(s.id)) continue;
      if (!this.isBehind(s, notes.get(s.id))) continue;
      if (!this.late.has(s.id)) return s;
      if (fallbackLate === undefined) fallbackLate = s;
    }
    return fallbackLate;
  }

  private isBehind(summary: SessionSummary, note: CachedThreadNote | undefined): boolean {
    const waits = sessionWaits(summary);
    const ref = this.refused.get(summary.id);
    if (ref !== undefined && ref.updatedAt === summary.updatedAt && ref.waits === waits) {
      return false;
    }
    if (note === undefined) return true;
    if (isNoteCurrent(note, summary) && !this.asked.has(summary.id)) {
      this.caughtUp.add(summary.id);
      return false;
    }
    // One at work changes all the time.
    return waits || !isRunningStatus(summary) || !this.caughtUp.has(summary.id);
  }

  private async readAhead(summary: SessionSummary, signal: ReadAheadAbortSignal): Promise<boolean> {
    const id = summary.id;
    const place = this.cache.reading(this.hostId, id);
    const hadAsked = this.asked.delete(id);
    const outcome = await this.readWithPatience(id, signal);
    if (outcome.kind === 'read') {
      if (this.stopped) return false;
      const beforeSave = this.source.summaries();
      if (!beforeSave.has(id) || isSessionArchived(id, beforeSave)) {
        // Removed or archived while the snapshot was in flight; skip writing to disk.
        this.cache.removeSessions(this.hostId, [id]);
        return !signal.aborted;
      }
      const isKept = await this.cache.saveReadAhead(this.hostId, id, outcome.payload, place, summary);
      if (this.stopped) return false;
      const afterSave = this.source.summaries();
      if (!afterSave.has(id) || isSessionArchived(id, afterSave)) {
        // Removed or archived meanwhile, maybe only as it was being written. Not refused so restore reads again.
        this.cache.removeSessions(this.hostId, [id]);
      } else if (isKept) {
        this.caughtUp.add(id);
        this.source.didReadAhead(id);
      } else {
        this.refused.set(id, { updatedAt: summary.updatedAt, waits: sessionWaits(summary) });
      }
      return !signal.aborted;
    }
    if (outcome.kind === 'late') {
      if (hadAsked) this.asked.add(id);
      if (!signal.aborted) {
        this.late.add(id);
        this.rest();
      }
      return false;
    }
    if (hadAsked) this.asked.add(id);
    if (signal.aborted || isAwayError(outcome.error)) return false;
    this.refused.set(id, { updatedAt: summary.updatedAt, waits: sessionWaits(summary) });
    return true;
  }

  private readWithPatience(id: string, outerSignal: ReadAheadAbortSignal): Promise<ReadOutcome> {
    if (outerSignal.aborted) {
      return Promise.resolve({ kind: 'failed', error: new Error('Request cancelled') });
    }
    const timerCtrl = new AbortControllerLike();
    let handle: ReadAheadRequestHandle;
    try {
      handle = this.read(id);
    } catch (error) {
      return Promise.resolve({ kind: 'failed', error });
    }
    return new Promise<ReadOutcome>((resolve: (outcome: ReadOutcome) => void): void => {
      let settled = false;
      let offOuter: () => void = (): void => {};
      const finish = (outcome: ReadOutcome): void => {
        if (settled) return;
        settled = true;
        offOuter();
        timerCtrl.abort();
        resolve(outcome);
      };
      offOuter = outerSignal.onAbort((): void => {
        handle.cancel();
        finish({ kind: 'failed', error: new Error('Request cancelled') });
      });
      if (settled) return;
      handle.promise.then(
        (payload: ReadAheadPayload): void => finish({ kind: 'read', payload }),
        (error: unknown): void => finish({ kind: 'failed', error }),
      );
      void this.clock.sleep(this.limits.patienceMs, timerCtrl.signal).then((elapsed: boolean): void => {
        if (!elapsed || settled) return;
        handle.cancel();
        finish({ kind: 'late' });
      });
    });
  }

  private rest(): void {
    if (this.resting !== null) {
      this.resting.abort();
    }
    const ctrl = new AbortControllerLike();
    this.resting = ctrl;
    this.update();
    void this.clock.sleep(this.limits.restMs, ctrl.signal).then((elapsed: boolean): void => {
      if (!elapsed || ctrl.signal.aborted || this.resting !== ctrl) return;
      this.resting = null;
      this.update();
    });
  }
}
