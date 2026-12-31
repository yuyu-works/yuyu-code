// Pure-logic in-flight button action tracker and slow-connection monitor for HarmonyOS.
// Mirrors desktop asks.ts / slow-line.ts, iOS AskingButton.swift / AskingChannel.swift,
// and Android AskingPress.kt / AskingChannel.kt using strict ArkTS-compatible types.

/** Wait before showing a spinner so quick host replies do not flicker. */
export const PENDING_SPINNER_DELAY_MS: number = 300;

/** Bound on how long a button stays locked before restoring and surfacing a timeout error. */
export const PENDING_ACTION_TIMEOUT_MS: number = 30000;

/** Delay before probing the host line when a watched action has not answered yet. */
export const SLOW_LOOK_MS: number = 2500;

/** Deadline for the lightweight probe to answer before the line is flagged slow. */
export const SLOW_PING_MS: number = 1500;

/** Lightweight read-only RPC used to distinguish a slow connection from a busy computer. */
export const SLOW_PROBE_METHOD: string = 'projects.noProject';

const SLOW_WATCHED_METHODS: Set<string> = new Set<string>([
  // Core waits matching AskingChannel / slow-line across platforms
  'permissions.respond',
  'sessions.create',
  'sessions.open',
  'sessions.snapshot',
  'sessions.prompt',
  'sessions.queue',
  'sessions.steer',
  'sessions.switchAgent',
  'tasks.start',
  'bots.sendMain',
  'bots.sendChat',
  // Session stop, queue, retry, rewind/undo, side chat, and config/lifecycle actions
  'sessions.cancel',
  'sessions.resumeQueue',
  'sessions.retry',
  'sessions.sendNow',
  'sessions.unqueue',
  'sessions.rewind',
  'sessions.putBack',
  'sessions.sideAsk',
  'sessions.sideStop',
  'sessions.sideClear',
  'sessions.stopTask',
  'sessions.runCommand',
  'sessions.setConfigOption',
  'sessions.setProvider',
  'sessions.fork',
  'sessions.rename',
  'sessions.archive',
  'sessions.unarchive',
  'sessions.delete',
  // Interactive approval, request, decision, and undo RPCs
  'sessions.answerProjectMcp',
  'sessions.answerProjectHooks',
  'sessions.answerMemory',
  'sessions.undoMemory',
  'sessions.answerBotTargetAccess',
  'sessions.answerBotSshAccess',
  'sessions.answerSshAccess',
  'sessions.answerSshExec',
  'sessions.answerSshRollout',
  'sessions.answerReport',
  'host.report',
  'host.submitReport',
  'market.answerPublish',
  'genui.submit',
  'genui.dismiss',
  'genui.promote',
  'ssh.revokeLease',
  'memory.save',
  'memory.remove',
  'memory.moveToGlobal',
  'decisions.answer',
  'decisions.undo',
  'devices.answerAccess',
  'devices.revokeAccess',
  'market.answerMcpChange',
  'market.undoMcpChange',
  'control.answerAsk',
  'computer.answerApp',
  'computer.declineSetup',
  'fileAccess.decline',
  'fileAccess.dismissFallback',
  'browser.answerOrigin',
  'settings.answerChange',
  'settings.undoChange',
  'surfaces.answerAccess',
  'terminals.revokeAccess',
  'routines.answerChange',
  'routines.cancelRun',
  'workflows.answerSuggestion',
  // Bot and task user actions
  'bots.newChat',
  'bots.setPaused',
  'bots.retryPending',
  'bots.cancelRequest',
  'bots.moveToFront',
  'bots.moveRequest',
  'bots.deliveryAction',
  'bots.answerChange',
  'bots.channelReplyAnswer',
  'bots.answerMemoryProposal',
  'bots.archiveChat',
  'bots.restoreChat',
  'bots.deleteChat',
  'bots.renameChat',
  'bots.setDefaultChat',
  'bots.archiveRequests',
  'bots.unarchiveRequests',
  'bots.copyAsMySession',
  'bots.detachSession',
  'bots.dispatch',
  'tasks.answer',
  'tasks.extendCircuitBreaker',
  'tasks.retry',
  'tasks.cancel',
]);

/** Returns true when an RPC method represents a user-awaited action tracked for slow-line detection. */
export function isSlowWatchedMethod(method: string): boolean {
  if (method === SLOW_PROBE_METHOD) return false;
  return SLOW_WATCHED_METHODS.has(method);
}

/**
 * User-awaited reads and lightweight actions that make read-ahead yield without triggering
 * slow-line detection. Excludes background or event-driven RPCs (tasks.sessions, artifacts.list,
 * artifacts.comments, git.status, git.changes, sessions.list) so read-ahead is not starved.
 */
const READ_AHEAD_YIELD_METHODS: Set<string> = new Set<string>([
  // Load older history & expand digested tool entry
  'sessions.page',
  'sessions.entry',
  // View full-resolution image / media
  'sessions.blob',
  'media.read',
  // Open and export artifacts / deliverables
  'artifacts.read',
  'artifacts.file',
  'artifacts.versions',
  'artifacts.openFrame',
  'artifacts.export',
  'artifacts.printPdf',
  'file.read',
  // View project files and diffs
  'files.list',
  'files.read',
  'files.search',
  'git.fileDiff',
  'git.pullRequest',
  'git.currentPullRequest',
  // Prepare new session
  'sessions.prepare',
  // Retry empty reply
  'sessions.retryEmpty',
  // Search
  'sessions.search',
  'sessions.find',
  // Pin & mark unread
  'sessions.pin',
  'projects.pin',
  'tasks.pin',
  'workflows.pin',
  'sessions.markUnread',
  // Task detail
  'tasks.get',
  // Run routine now
  'routines.runNow',
]);

/** Returns true when an RPC method should make ThreadReadAhead yield without counting as slow-watched. */
export function isReadAheadYieldMethod(method: string): boolean {
  if (method === SLOW_PROBE_METHOD) return false;
  return READ_AHEAD_YIELD_METHODS.has(method);
}

/** Error raised when a tracked button action exceeds its wait deadline. */
export class PendingActionTimeoutError extends Error {
  readonly actionKey: string;
  readonly timeoutMs: number;

  constructor(actionKey: string, timeoutMs: number) {
    super(`Action timed out after ${timeoutMs}ms`);
    this.name = 'PendingActionTimeoutError';
    this.actionKey = actionKey;
    this.timeoutMs = timeoutMs;
  }
}

export type PendingRunStatus = 'completed' | 'deduped' | 'failed' | 'timeout' | 'disposed';

export interface PendingRunOptions {
  /** Mutual-exclusion group; while any key in this group is in flight, sibling keys are deduplicated. */
  groupKey?: string;
  /** Override timeout in milliseconds (defaults to tracker's defaultTimeoutMs; 0 disables timeout). */
  timeoutMs?: number;
  /** Invoked when the action rejects or times out after the button state has already been restored. */
  onError?: (error: Error, timedOut: boolean) => void;
}

export interface PendingRunResult {
  status: PendingRunStatus;
  error?: Error;
}

interface ActivePendingAction {
  key: string;
  groupKey: string;
  gen: number;
  showingSpinner: boolean;
  spinnerTimer: ReturnType<typeof setTimeout> | undefined;
  timeoutTimer: ReturnType<typeof setTimeout> | undefined;
}

/**
 * Tracks in-flight button presses with:
 * - Immediate anti-double-tap locking (per key and optional mutual-exclusion groupKey)
 * - Delayed spinner display (300 ms) so fast replies never flicker
 * - Timeout and error recovery restoring buttons and ignoring stale late settlements
 */
export class PendingActionTracker {
  private readonly activeByKey: Map<string, ActivePendingAction> = new Map<string, ActivePendingAction>();
  private readonly activeByGroup: Map<string, string> = new Map<string, string>();
  private nextGen: number = 1;
  private disposed: boolean = false;
  private readonly onChange: () => void;
  private readonly spinnerDelayMs: number;
  private readonly defaultTimeoutMs: number;

  constructor(
    onChange: () => void,
    spinnerDelayMs: number = PENDING_SPINNER_DELAY_MS,
    defaultTimeoutMs: number = PENDING_ACTION_TIMEOUT_MS,
  ) {
    this.onChange = onChange;
    this.spinnerDelayMs = spinnerDelayMs;
    this.defaultTimeoutMs = defaultTimeoutMs;
  }

  isPending(key: string): boolean {
    return this.activeByKey.has(key);
  }

  isShowingSpinner(key: string): boolean {
    const entry = this.activeByKey.get(key);
    return entry !== undefined && entry.showingSpinner;
  }

  isGroupPending(groupKey: string): boolean {
    return this.activeByGroup.has(groupKey);
  }

  pendingKeyForGroup(groupKey: string): string {
    return this.activeByGroup.get(groupKey) ?? '';
  }

  isAnyPending(): boolean {
    return this.activeByKey.size > 0;
  }

  isAnyShowingSpinner(): boolean {
    let showing = false;
    this.activeByKey.forEach((entry: ActivePendingAction): void => {
      if (entry.showingSpinner) showing = true;
    });
    return showing;
  }

  run(key: string, action: () => Promise<void>, options?: PendingRunOptions): Promise<PendingRunResult> {
    if (this.disposed) {
      return Promise.resolve({ status: 'disposed' });
    }
    const groupKey = options !== undefined && options.groupKey !== undefined ? options.groupKey : '';
    if (this.activeByKey.has(key)) {
      return Promise.resolve({ status: 'deduped' });
    }
    if (groupKey.length > 0 && this.activeByGroup.has(groupKey)) {
      return Promise.resolve({ status: 'deduped' });
    }

    const gen = this.nextGen++;
    const timeoutMs = options !== undefined && options.timeoutMs !== undefined
      ? options.timeoutMs
      : this.defaultTimeoutMs;
    const onError = options !== undefined ? options.onError : undefined;

    const entry: ActivePendingAction = {
      key,
      groupKey,
      gen,
      showingSpinner: this.spinnerDelayMs <= 0,
      spinnerTimer: undefined,
      timeoutTimer: undefined,
    };
    this.activeByKey.set(key, entry);
    if (groupKey.length > 0) {
      this.activeByGroup.set(groupKey, key);
    }
    this.notify();

    return new Promise<PendingRunResult>((resolve: (res: PendingRunResult) => void): void => {
      let settled = false;

      const finish = (status: PendingRunStatus, error?: Error): void => {
        if (settled) return;
        settled = true;
        const current = this.activeByKey.get(key);
        if (current !== undefined && current.gen === gen) {
          this.clearEntry(current);
          this.notify();
        }
        if (error !== undefined && onError !== undefined && status !== 'disposed') {
          onError(error, status === 'timeout');
        }
        resolve(error !== undefined ? { status, error } : { status });
      };

      if (this.spinnerDelayMs > 0) {
        entry.spinnerTimer = setTimeout((): void => {
          entry.spinnerTimer = undefined;
          const current = this.activeByKey.get(key);
          if (this.disposed || current === undefined || current.gen !== gen) return;
          current.showingSpinner = true;
          this.notify();
        }, this.spinnerDelayMs);
      }

      if (timeoutMs > 0) {
        entry.timeoutTimer = setTimeout((): void => {
          entry.timeoutTimer = undefined;
          const current = this.activeByKey.get(key);
          if (this.disposed || current === undefined || current.gen !== gen) return;
          finish('timeout', new PendingActionTimeoutError(key, timeoutMs));
        }, timeoutMs);
      }

      let task: Promise<void>;
      try {
        task = action();
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        finish('failed', error);
        return;
      }

      task.then(
        (): void => {
          if (this.disposed) {
            finish('disposed');
            return;
          }
          finish('completed');
        },
        (err: Object): void => {
          if (this.disposed) {
            finish('disposed');
            return;
          }
          const error = err instanceof Error ? err : new Error(String(err));
          finish('failed', error);
        },
      );
    });
  }

  /** Cancels all active timers and clears pending states (e.g. on session switch). */
  reset(): void {
    const hadAny = this.activeByKey.size > 0;
    this.activeByKey.forEach((entry: ActivePendingAction): void => {
      if (entry.spinnerTimer !== undefined) clearTimeout(entry.spinnerTimer);
      if (entry.timeoutTimer !== undefined) clearTimeout(entry.timeoutTimer);
    });
    this.activeByKey.clear();
    this.activeByGroup.clear();
    if (hadAny && !this.disposed) {
      this.notify();
    }
  }

  /** Disposes the tracker and clears all pending timers on component unmount. */
  dispose(): void {
    this.disposed = true;
    this.reset();
  }

  private clearEntry(entry: ActivePendingAction): void {
    if (entry.spinnerTimer !== undefined) {
      clearTimeout(entry.spinnerTimer);
      entry.spinnerTimer = undefined;
    }
    if (entry.timeoutTimer !== undefined) {
      clearTimeout(entry.timeoutTimer);
      entry.timeoutTimer = undefined;
    }
    this.activeByKey.delete(entry.key);
    if (entry.groupKey.length > 0 && this.activeByGroup.get(entry.groupKey) === entry.key) {
      this.activeByGroup.delete(entry.groupKey);
    }
  }

  private notify(): void {
    if (!this.disposed) {
      this.onChange();
    }
  }
}

/**
 * Monitors awaited host RPCs on a connection. While any watched request remains open past
 * lookMs (2500 ms), probes the host with a lightweight call; if the probe fails to answer
 * within pingMs (1500 ms), marks the line slow until a later probe answers promptly or all
 * watched requests complete / the host disconnects.
 */
export class SlowLineMonitor {
  private waiting: number = 0;
  private connected: boolean = true;
  private slow: boolean = false;
  private cycleGen: number = 0;
  private lookTimer: ReturnType<typeof setTimeout> | undefined = undefined;
  private pingTimer: ReturnType<typeof setTimeout> | undefined = undefined;
  private lateProbeGen: number = -1;
  private lateProbeWaiters: Array<() => void> = [];
  private disposed: boolean = false;
  private readonly probe: () => Promise<void>;
  private readonly onSlowChange: (slow: boolean) => void;
  private readonly onWaitChange: (() => void) | undefined;
  private readonly lookMs: number;
  private readonly pingMs: number;

  constructor(
    probe: () => Promise<void>,
    onSlowChange: (slow: boolean) => void,
    lookMs: number = SLOW_LOOK_MS,
    pingMs: number = SLOW_PING_MS,
    onWaitChange?: () => void,
  ) {
    this.probe = probe;
    this.onSlowChange = onSlowChange;
    this.onWaitChange = onWaitChange;
    this.lookMs = lookMs;
    this.pingMs = pingMs;
  }

  get isSlow(): boolean {
    return this.slow;
  }

  get waitingCount(): number {
    return this.waiting;
  }

  /** Marks one watched request as started; returns an idempotent completion callback. */
  begin(): () => void {
    if (this.disposed) {
      return (): void => {};
    }
    this.waiting += 1;
    if (this.waiting === 1) {
      if (this.connected) {
        this.scheduleLook(this.cycleGen);
      }
      if (!this.disposed && this.onWaitChange !== undefined) {
        this.onWaitChange();
      }
    }
    let ended = false;
    return (): void => {
      if (ended) return;
      ended = true;
      const had = this.waiting > 0;
      if (had) {
        this.waiting -= 1;
      }
      if (this.waiting === 0) {
        this.stopWatch();
        if (had && !this.disposed && this.onWaitChange !== undefined) {
          this.onWaitChange();
        }
      }
    };
  }

  // HostLink keeps sent actions alive across a transient disconnect.
  setConnected(connected: boolean): void {
    if (this.connected === connected || this.disposed) return;
    this.connected = connected;
    if (!connected) this.stopWatch();
    else if (this.waiting > 0) this.scheduleLook(this.cycleGen);
  }

  /** Resets all in-flight watches when the host client closes. */
  reset(): void {
    const had = this.waiting > 0;
    this.waiting = 0;
    this.stopWatch();
    if (had && !this.disposed && this.onWaitChange !== undefined) {
      this.onWaitChange();
    }
  }

  /** Disposes the monitor and clears all timers. */
  dispose(): void {
    this.disposed = true;
    this.reset();
  }

  private setSlow(next: boolean): void {
    if (this.slow === next) return;
    this.slow = next;
    if (!this.disposed) {
      this.onSlowChange(next);
    }
  }

  private stopWatch(): void {
    this.cycleGen += 1;
    if (this.lookTimer !== undefined) {
      clearTimeout(this.lookTimer);
      this.lookTimer = undefined;
    }
    if (this.pingTimer !== undefined) {
      clearTimeout(this.pingTimer);
      this.pingTimer = undefined;
    }
    this.lateProbeGen = -1;
    this.lateProbeWaiters = [];
    this.setSlow(false);
  }

  private scheduleLook(gen: number): void {
    if (this.lookTimer !== undefined) {
      clearTimeout(this.lookTimer);
    }
    this.lookTimer = setTimeout((): void => {
      this.lookTimer = undefined;
      this.onLook(gen);
    }, this.lookMs);
  }

  private onLook(gen: number): void {
    if (this.disposed || gen !== this.cycleGen || this.waiting <= 0) return;
    if (this.lateProbeGen === gen) {
      // A previous probe is still unanswered: wait up to pingMs for it rather than stacking probes.
      let finished = false;
      const waiter = (): void => {
        if (finished || this.disposed || gen !== this.cycleGen || this.waiting <= 0) return;
        finished = true;
        if (this.pingTimer !== undefined) {
          clearTimeout(this.pingTimer);
          this.pingTimer = undefined;
        }
        this.launchProbe(gen);
      };
      this.lateProbeWaiters.push(waiter);
      if (this.pingTimer !== undefined) {
        clearTimeout(this.pingTimer);
      }
      this.pingTimer = setTimeout((): void => {
        this.pingTimer = undefined;
        if (finished || this.disposed || gen !== this.cycleGen || this.waiting <= 0) return;
        finished = true;
        this.lateProbeWaiters = this.lateProbeWaiters.filter((fn: () => void): boolean => fn !== waiter);
        this.setSlow(true);
        this.scheduleLook(gen);
      }, this.pingMs);
      return;
    }
    this.launchProbe(gen);
  }

  private launchProbe(gen: number): void {
    if (this.disposed || gen !== this.cycleGen || this.waiting <= 0) return;
    let settled = false;
    this.lateProbeGen = gen;

    const onProbeSettled = (): void => {
      if (gen !== this.cycleGen) return;
      if (this.lateProbeGen === gen) {
        this.lateProbeGen = -1;
      }
      const waiters = this.lateProbeWaiters.slice();
      this.lateProbeWaiters = [];
      for (let i = 0; i < waiters.length; i++) {
        waiters[i]();
      }
      if (settled || this.disposed || gen !== this.cycleGen || this.waiting <= 0) return;
      settled = true;
      if (this.pingTimer !== undefined) {
        clearTimeout(this.pingTimer);
        this.pingTimer = undefined;
      }
      this.setSlow(false);
      this.scheduleLook(gen);
    };

    if (this.pingTimer !== undefined) {
      clearTimeout(this.pingTimer);
    }
    this.pingTimer = setTimeout((): void => {
      this.pingTimer = undefined;
      if (settled || this.disposed || gen !== this.cycleGen || this.waiting <= 0) return;
      settled = true;
      this.setSlow(true);
      this.scheduleLook(gen);
    }, this.pingMs);

    try {
      this.probe().then(onProbeSettled, onProbeSettled);
    } catch {
      onProbeSettled();
    }
  }
}
