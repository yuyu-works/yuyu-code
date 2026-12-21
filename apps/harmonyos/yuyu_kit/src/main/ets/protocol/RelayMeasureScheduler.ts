// Bounded-concurrency relay latency measurement scheduler with token-guarded `finally` cleanup,
// per-probe timeout guards, and cancellation across backgrounding, page leave, and network changes.

import { CancelController } from '../transport/Transport';
import type { CancelSignal } from '../transport/Transport';
import { MEASURE_CONCURRENCY, measureRoundTrips, REGION_TIMING } from './RelayRegions';

/** Upper bound on one warm-up + timed ping probe before it is aborted as timed out. */
export const MEASURE_PROBE_TIMEOUT_MS: number = REGION_TIMING.pingTimeout * 3;

export interface RelayMeasureTarget {
  origin: string;
  pin: string | null;
  own: boolean;
}

export interface RelayMeasureRecord {
  rtt: number | null;
  at: number;
}

/** Cancels a scheduled probe timeout timer. */
export type RelayMeasureTimerCancel = () => void;

/** Schedules a one-shot timeout callback and returns a cancellation function. */
export type RelayMeasureScheduleTimer = (callback: () => void, delayMs: number) => RelayMeasureTimerCancel;

export interface RelayMeasureHooks {
  /** Monotonic timestamp in milliseconds. */
  now(): number;
  /** Whether the target is still eligible to be probed right now. */
  canMeasure(target: RelayMeasureTarget): boolean;
  /** Most recent recorded timing sample for this target, if any. */
  lastMeasured(target: RelayMeasureTarget): RelayMeasureRecord | undefined;
  /** Executes the underlying probe for one target, honoring cancellation via `signal`. */
  probe(target: RelayMeasureTarget, signal: CancelSignal): Promise<number | null>;
  /** Persists a completed probe measurement if the target is still valid. */
  record(target: RelayMeasureTarget, rtt: number | null, at: number): void;
  /** Notifies observers whenever active measuring state transitions. */
  onMeasuringChange(): void;
  /** Maximum concurrent probes; defaults to MEASURE_CONCURRENCY (4). */
  concurrency?: number;
  /** Retry gap after a failed measurement; defaults to REGION_TIMING.retryMeasure. */
  retryMeasureMs?: number;
  /** Re-measure interval after a successful measurement; defaults to REGION_TIMING.measureEvery. */
  measureEveryMs?: number;
  /** Hard per-probe timeout in milliseconds (<= 0 disables the guard); defaults to MEASURE_PROBE_TIMEOUT_MS. */
  probeTimeoutMs?: number;
  /** Optional timer scheduler override for deterministic unit tests. */
  scheduleTimer?: RelayMeasureScheduleTimer;
}

interface ActiveProbeEntry {
  token: number;
  target: RelayMeasureTarget;
  controller: CancelController;
}

interface ProbeOutcome {
  completed: boolean;
  rtt: number | null;
}

function defaultScheduleTimer(callback: () => void, delayMs: number): RelayMeasureTimerCancel {
  const handle = setTimeout(callback, delayMs);
  return (): void => {
    clearTimeout(handle);
  };
}

/** Canonical deduplication key separating own and official relays and certificate pin rotations. */
export function relayMeasureTargetKey(target: RelayMeasureTarget): string {
  return `${target.own ? 'own' : 'official'}:${target.origin}:${target.pin ?? ''}`;
}

/**
 * Coordinates relay round-trip probes without leaking in-flight keys when probes error, time out,
 * or are cancelled. Every scheduled target owns a monotonic token so late `finally` cleanup from
 * an interrupted round can never clear a newer round's state or overwrite fresher timings.
 */
export class RelayMeasureScheduler {
  private readonly hooks: RelayMeasureHooks;
  private readonly concurrency: number;
  private readonly retryMeasureMs: number;
  private readonly measureEveryMs: number;
  private readonly probeTimeoutMs: number;
  private readonly scheduleTimer: RelayMeasureScheduleTimer;
  private epoch: number = 0;
  private nextToken: number = 0;
  private activeRound: number = 0;
  private draining: Promise<void> | null = null;
  private controller: CancelController | null = null;
  private activeCancelResolve: (() => void) | null = null;
  private readonly pending: Map<string, RelayMeasureTarget> = new Map();
  private readonly pendingTokens: Map<string, number> = new Map();
  private readonly inFlight: Map<string, number> = new Map();
  private readonly activeProbes: Map<string, ActiveProbeEntry> = new Map();

  constructor(hooks: RelayMeasureHooks) {
    this.hooks = hooks;
    this.concurrency = hooks.concurrency !== undefined && hooks.concurrency > 0
      ? hooks.concurrency
      : MEASURE_CONCURRENCY;
    this.retryMeasureMs = hooks.retryMeasureMs !== undefined
      ? hooks.retryMeasureMs
      : REGION_TIMING.retryMeasure;
    this.measureEveryMs = hooks.measureEveryMs !== undefined
      ? hooks.measureEveryMs
      : REGION_TIMING.measureEvery;
    this.probeTimeoutMs = hooks.probeTimeoutMs !== undefined
      ? hooks.probeTimeoutMs
      : MEASURE_PROBE_TIMEOUT_MS;
    this.scheduleTimer = hooks.scheduleTimer !== undefined
      ? hooks.scheduleTimer
      : defaultScheduleTimer;
  }

  /** Whether a measurement drain round is currently active. */
  get isMeasuring(): boolean {
    return this.draining !== null;
  }

  /** Monotonic cancellation epoch incremented whenever all active measurements are cancelled. */
  get currentEpoch(): number {
    return this.epoch;
  }

  /** Whether a target key is currently marked as pending or actively probing. */
  isInFlight(key: string): boolean {
    return this.inFlight.has(key);
  }

  /** Snapshot of all target keys currently marked as in-flight. */
  inFlightKeys(): string[] {
    return Array.from(this.inFlight.keys());
  }

  /** Queues eligible targets and awaits the active measurement drain round. */
  async schedule(targets: RelayMeasureTarget[], all: boolean): Promise<void> {
    const now = this.hooks.now();
    const epoch = this.epoch;
    const queuedKeys: string[] = [];
    const queuedTokens: Map<string, number> = new Map();
    let run: Promise<void> | null = null;
    let startedDrain = false;
    let committed = false;

    try {
      for (let i = 0; i < targets.length; i++) {
        const target = targets[i];
        const key = relayMeasureTargetKey(target);
        const measured = this.hooks.lastMeasured(target);
        const gap = measured?.rtt === null ? this.retryMeasureMs : this.measureEveryMs;
        if (
          this.hooks.canMeasure(target) &&
          !this.inFlight.has(key) &&
          (all || measured === undefined || now - measured.at >= gap)
        ) {
          const token = ++this.nextToken;
          this.pending.set(key, target);
          this.pendingTokens.set(key, token);
          this.inFlight.set(key, token);
          queuedKeys.push(key);
          queuedTokens.set(key, token);
        }
      }

      run = this.draining;
      if (run === null && this.pending.size > 0) {
        const roundId = ++this.nextToken;
        const controller = new CancelController();
        this.activeRound = roundId;
        this.controller = controller;
        const cancelGate = new Promise<void>((resolve): void => {
          this.activeCancelResolve = resolve;
        });
        const drainRun = this.drain(roundId, epoch, controller);
        void drainRun.catch((): void => {});
        run = Promise.race([drainRun, cancelGate]);
        this.draining = run;
        startedDrain = true;
      }
      committed = true;
    } finally {
      if (!committed) {
        for (let i = 0; i < queuedKeys.length; i++) {
          const key = queuedKeys[i];
          const token = queuedTokens.get(key);
          if (token !== undefined) {
            this.releaseKey(key, token);
            if (this.pendingTokens.get(key) === token) {
              this.pending.delete(key);
              this.pendingTokens.delete(key);
            }
          }
        }
      }
    }

    if (startedDrain) {
      try {
        this.hooks.onMeasuringChange();
      } catch {
        // Keep the active drain tracked even if an observer callback throws.
      }
    }

    if (run !== null) {
      await run;
    }
  }

  /**
   * Cancels all pending and active probes immediately, releasing all in-flight state so subsequent
   * rounds can start right away without waiting for stalled sockets to unwind.
   */
  cancel(): boolean {
    this.epoch++;
    const hadActive = this.draining !== null || this.inFlight.size > 0 || this.pending.size > 0;
    const controller = this.controller;
    const resolveCancel = this.activeCancelResolve;
    const probes = Array.from(this.activeProbes.values());

    this.controller = null;
    this.activeCancelResolve = null;
    this.activeRound = 0;
    this.draining = null;
    this.pending.clear();
    this.pendingTokens.clear();
    this.inFlight.clear();
    this.activeProbes.clear();

    if (controller !== null) {
      controller.abort();
    }
    for (let i = 0; i < probes.length; i++) {
      probes[i].controller.abort();
    }
    if (resolveCancel !== null) {
      resolveCancel();
    }
    if (hadActive) {
      this.hooks.onMeasuringChange();
    }
    return hadActive;
  }

  /**
   * Cancels pending and active probes matching `predicate` without disrupting unrelated probes
   * (e.g. disabling official relays while self-hosted relay probes continue).
   */
  cancelWhere(predicate: (target: RelayMeasureTarget) => boolean): boolean {
    let cancelledAny = false;
    const pendingEntries = Array.from(this.pending.entries());
    for (let i = 0; i < pendingEntries.length; i++) {
      const key = pendingEntries[i][0];
      const target = pendingEntries[i][1];
      if (predicate(target)) {
        const token = this.pendingTokens.get(key);
        this.pending.delete(key);
        this.pendingTokens.delete(key);
        if (token !== undefined) {
          this.releaseKey(key, token);
        }
        cancelledAny = true;
      }
    }

    const toAbort: CancelController[] = [];
    const probeEntries = Array.from(this.activeProbes.entries());
    for (let i = 0; i < probeEntries.length; i++) {
      const key = probeEntries[i][0];
      const entry = probeEntries[i][1];
      if (predicate(entry.target)) {
        this.activeProbes.delete(key);
        this.releaseKey(key, entry.token);
        toAbort.push(entry.controller);
        cancelledAny = true;
      }
    }

    for (let i = 0; i < toAbort.length; i++) {
      toAbort[i].abort();
    }
    return cancelledAny;
  }

  private releaseKey(key: string, token: number): void {
    if (this.inFlight.get(key) === token) {
      this.inFlight.delete(key);
    }
  }

  private async drain(roundId: number, epoch: number, controller: CancelController): Promise<void> {
    const signal = controller.signal;
    const isCurrentRound = (): boolean =>
      this.activeRound === roundId && this.epoch === epoch && !signal.aborted;

    try {
      while (isCurrentRound() && this.pending.size > 0) {
        const batch = new Map<string, RelayMeasureTarget>(this.pending);
        const batchTokens = new Map<string, number>();
        for (const key of batch.keys()) {
          const token = this.pendingTokens.get(key) ?? this.inFlight.get(key);
          if (token !== undefined) {
            batchTokens.set(key, token);
          }
        }
        this.pending.clear();
        this.pendingTokens.clear();

        try {
          await this.runBatch(batch, batchTokens, roundId, epoch, signal);
        } finally {
          // Ensure every key taken into this batch releases its own token even if batch execution aborts.
          for (const entry of batchTokens.entries()) {
            this.releaseKey(entry[0], entry[1]);
          }
        }
      }
    } finally {
      if (this.activeRound === roundId) {
        const remainingKeys = Array.from(this.pending.keys());
        for (let i = 0; i < remainingKeys.length; i++) {
          const key = remainingKeys[i];
          const pendingToken = this.pendingTokens.get(key);
          this.pending.delete(key);
          this.pendingTokens.delete(key);
          if (pendingToken !== undefined) {
            this.releaseKey(key, pendingToken);
          }
        }
        if (this.controller === controller) {
          this.controller = null;
        }
        this.activeRound = 0;
        this.activeCancelResolve = null;
        this.draining = null;
        this.hooks.onMeasuringChange();
      }
    }
  }

  private async runBatch(
    batch: Map<string, RelayMeasureTarget>,
    batchTokens: Map<string, number>,
    roundId: number,
    epoch: number,
    roundSignal: CancelSignal,
  ): Promise<void> {
    const isCurrentRound = (): boolean =>
      this.activeRound === roundId && this.epoch === epoch && !roundSignal.aborted;
    await measureRoundTrips(
      Array.from(batch.keys()),
      async (key: string): Promise<number | null> => {
        const token = batchTokens.get(key);
        const target = batch.get(key);
        if (token === undefined || target === undefined) {
          return null;
        }
        try {
          if (!isCurrentRound() || this.inFlight.get(key) !== token || !this.hooks.canMeasure(target)) {
            return null;
          }
          const outcome = await this.probeWithGuards(key, token, target, roundSignal);
          if (!outcome.completed || !isCurrentRound() || this.inFlight.get(key) !== token) {
            return null;
          }
          this.hooks.record(target, outcome.rtt, this.hooks.now());
          return outcome.rtt;
        } finally {
          this.releaseKey(key, token);
        }
      },
      this.concurrency,
    );
  }

  private async probeWithGuards(
    key: string,
    token: number,
    target: RelayMeasureTarget,
    roundSignal: CancelSignal,
  ): Promise<ProbeOutcome> {
    if (roundSignal.aborted) {
      return { completed: false, rtt: null };
    }
    const probeController = new CancelController();
    this.activeProbes.set(key, { token, target, controller: probeController });
    const unsubRound = roundSignal.onCancel((): void => {
      probeController.abort();
    });
    let cancelTimer: RelayMeasureTimerCancel = (): void => {};
    let timedOut = false;

    try {
      if (this.probeTimeoutMs > 0) {
        cancelTimer = this.scheduleTimer((): void => {
          timedOut = true;
          probeController.abort();
        }, this.probeTimeoutMs);
      }

      const settled = new Promise<ProbeOutcome>((resolve): void => {
        let done = false;
        const finish = (outcome: ProbeOutcome): void => {
          if (done) {
            return;
          }
          done = true;
          resolve(outcome);
        };

        probeController.signal.onCancel((): void => {
          finish({ completed: false, rtt: null });
        });

        if (probeController.signal.aborted || roundSignal.aborted) {
          finish({ completed: false, rtt: null });
          return;
        }

        let probePromise: Promise<number | null>;
        try {
          probePromise = this.hooks.probe(target, probeController.signal);
        } catch {
          finish({ completed: false, rtt: null });
          return;
        }

        probePromise.then(
          (rtt: number | null): void => {
            if (probeController.signal.aborted || roundSignal.aborted || timedOut) {
              finish({ completed: false, rtt: null });
            } else {
              finish({ completed: true, rtt });
            }
          },
          (): void => {
            finish({ completed: false, rtt: null });
          },
        );
      });

      return await settled;
    } finally {
      cancelTimer();
      unsubRound();
      if (this.activeProbes.get(key)?.token === token) {
        this.activeProbes.delete(key);
      }
    }
  }
}
