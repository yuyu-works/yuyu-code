import type { ArchiveWriter, DiscoveryAnswerResult, DiscoveryRequestEvent, HostMessage, HostSendCheck, HostSendMode, SessionThread, UploadGate } from '../../../../../yuyu_kit/src/main/ets/index';
import { OwnAnswers, answerNameOf, hostMessage, HostResponseError, shownLanguage, wordedText } from '../../../../../yuyu_kit/src/main/ets/index';
import { grantsApproval, needsUnlockedApp } from './AppLockActions';
import { friendlyErrorWords } from './ErrorWords';
import { yuyuSecurityText } from '../yuyu/YuyuSecurityText';
import type { ReadAheadPayload } from './DeviceCache';
import { LiveSessions, ReportNotSubmittedError } from './LiveSessions';
import type { LiveSessionRequest, LiveSessionUpdate } from './LiveSessions';
import type { PictureCache } from './PictureCache';
import { SlowLineMonitor, isReadAheadYieldMethod, isSlowWatchedMethod } from '../yuyu/YuyuPendingActions';

type CallMode = 'noReplay' | 'resumeBotAnswer';

type SendRequest = (
  message: string,
  upload?: Uint8Array,
  onRawResponse?: (bytes: Uint8Array) => void,
  canSend?: HostSendCheck,
  mode?: HostSendMode,
  uploadGate?: UploadGate,
  writeArchive?: ArchiveWriter,
) => Promise<void>;

const REQUEST_TIMEOUT_MS: Map<string, number> = new Map<string, number>([
  ['settings.get', 60000], ['settings.update', 60000],
  ['notifications.get', 60000], ['notifications.set', 60000],
  ['memory.overview', 60000], ['memory.setEnabled', 60000], ['memory.setBotEnabled', 60000],
  ['agents.draftReport', 60000],
  ['sessions.open', 120000],
  ['sessions.importBatch', 120000],
  ['sessions.discoverImportable', 120000],
  ['storage.clean', 120000],
  ['storage.scan', 120000],
  ['plugins.refs', 30000],
  ['plugins.linkCard', 30000],
  ['market.undoExtensionChange', 120000],
  ['sessions.watch', 60000],
  ['sessions.snapshot', 60000],
  ['sessions.show', 60000],
  ['commands.list', 60000],
  ['attachments.read', 60000],
  ['sessions.refreshModels', 60000],
  ['worktrees.setupLog', 60000],
  ['worktrees.retrySetup', 60000],
  ['worktrees.skipSetup', 60000],
  ['roles.*', 60000],
  ['sshVault.discoverConfig', 60000],
  ['sshVault.get', 60000],
  ['sshVault.importServers', 60000],
]);

/** The answers given on this phone, on any page and to any computer. */
export const ownAnswers: OwnAnswers = new OwnAnswers();

interface PendingCall {
  method: string;
  timer?: ReturnType<typeof setTimeout>;
  readAhead?: boolean;
  shareDelivery?: boolean;
  started?: boolean;
  /** Told once, when the answer starts to arrive and before any event that follows it. */
  answering?: () => void;
  resolve(update: LiveSessionUpdate): void;
  reject(error: Error): void;
  onSettled?: () => void;
}

export interface ApprovalCheck {
  current: () => boolean;
  verify: () => Promise<boolean>;
}

export interface HostReadAheadHandle {
  readonly requestId: number;
  readonly promise: Promise<ReadAheadPayload>;
}

/** A refused request, in the app's language where this version knows its reason or the Marketplace's code. */
export class HostCallError extends Error {
  readonly code: string;
  readonly reason: string | undefined;
  /** What the host wrote, for code that looks for something in it. */
  readonly hostText: string;
  readonly sharingUnchanged?: boolean;
  /** The message its reason names, for an error that is kept and told later. */
  readonly words: HostMessage | undefined;

  constructor(code: string, message: string, reason?: string, params?: unknown, marketCode?: string, sharingUnchanged?: boolean) {
    const words = hostMessage(reason, params) ??
      (marketCode === undefined ? undefined : hostMessage(`market.code.${marketCode}`));
    const shown = shownLanguage();
    const resolved = wordedText(words, message, shown);
    super(resolved.trim().length > 0 ? resolved : friendlyErrorWords({ code, message: '' }, shown));
    this.code = code;
    this.reason = reason;
    this.hostText = message;
    this.sharingUnchanged = sharingUnchanged;
    this.words = words;
  }

  textIn(language: string): string {
    return wordedText(this.words, this.hostText, language);
  }
}

/** A local refusal before the first send. Keep the original message and offline retry policy. */
export class HostRequestNotStarted extends Error {}

/** The link reports a local offline rejection for a request it never sent. */
export function isUnsentHostRequest(error: Error): boolean {
  return !(error instanceof HostCallError) && error?.message === 'offline';
}

/** False for an event that was read but changes nothing, such as one whose content did not parse. */
function saysSomething(update: LiveSessionUpdate): boolean {
  return Object.values(update).some((value: unknown): boolean => value !== undefined);
}

/** Keeps pending list/summary fields when a later thread-only patch arrives in the same frame. */
function mergePendingThreadUpdate(previous: LiveSessionUpdate, next: LiveSessionUpdate): LiveSessionUpdate {
  const merged: LiveSessionUpdate = { ...previous };
  if (next.thread !== undefined) merged.thread = next.thread;
  if (next.summary !== undefined) merged.summary = next.summary;
  if (next.sessions !== undefined) merged.sessions = next.sessions;
  if (next.subSessions !== undefined) merged.subSessions = next.subSessions;
  if (next.archivedSessions !== undefined) merged.archivedSessions = next.archivedSessions;
  if (next.botSessions !== undefined) merged.botSessions = next.botSessions;
  if (next.taskSessions !== undefined) merged.taskSessions = next.taskSessions;
  if (next.routineSessions !== undefined) merged.routineSessions = next.routineSessions;
  if (next.hostNow !== undefined) merged.hostNow = next.hostNow;
  if (next.hydratedEntry !== undefined) merged.hydratedEntry = next.hydratedEntry;
  return merged;
}

/**
 * One computer's calls and events. Every update `LiveSessions` reads is published: there is no list
 * of the kinds to pass on here, so a new event cannot be read and then lost.
 */
export class HostSessions {
  isAppLocked: () => boolean = (): boolean => false;
  writeGuard?: () => () => boolean;
  approvalCheck?: (request: LiveSessionRequest) => ApprovalCheck | undefined;
  private disconnects: number = 0;
  readonly wire: LiveSessions;
  private calls = new Map<number, PendingCall>();
  private frame: ReturnType<typeof setTimeout> | undefined;
  private updates = new Map<string, LiveSessionUpdate>();
  private readonly slowMonitor: SlowLineMonitor;
  private readonly onWaitChange?: () => void;
  private readAheadWaits: number = 0;
  private probeId: number | undefined;

  private readonly send: SendRequest;
  private readonly publish: (update: LiveSessionUpdate) => void;
  private readonly cancel?: (id: number) => void;
  private readonly pictures?: PictureCache;

  constructor(
    hostId: string,
    hostName: string,
    send: SendRequest,
    publish: (update: LiveSessionUpdate) => void, cancel?: (id: number) => void,
    onSlowChange?: (slow: boolean) => void, pictures?: PictureCache,
    onWaitChange?: () => void) {
    this.send = send;
    this.publish = publish;
    this.cancel = cancel;
    this.pictures = pictures;
    this.onWaitChange = onWaitChange;
    this.wire = new LiveSessions(hostId, hostName);
    this.slowMonitor = new SlowLineMonitor(
      (): Promise<void> => {
        const request = this.wire.noProject();
        this.probeId = request.id;
        return this.rawCall(request).then((): void => {}, (): void => {});
      },
      (slow: boolean): void => {
        if (onSlowChange !== undefined) onSlowChange(slow);
      },
      undefined,
      undefined,
      onWaitChange,
    );
  }

  get isSlow(): boolean {
    return this.slowMonitor.isSlow;
  }

  get isAwaited(): boolean {
    return this.slowMonitor.waitingCount > 0 || this.readAheadWaits > 0;
  }

  setConnected(connected: boolean): void {
    this.slowMonitor.setConnected(connected);
    if (!connected) {
      this.disconnects++;
      this.cancelProbe();
    }
  }

  get disconnectCount(): number {
    return this.disconnects;
  }

  // A reply from a different device can arrive before the next UI frame.
  pendingThread(sessionId: string): SessionThread | undefined {
    return this.updates.get(sessionId)?.thread;
  }

  private cancelProbe(): void {
    if (this.probeId !== undefined) this.cancelRequest(this.probeId);
  }

  async call(request: LiveSessionRequest, upload?: Uint8Array, canSend?: HostSendCheck,
    mode?: CallMode, uploadGate?: UploadGate,
    verified?: 'bots.answerChange' | 'sessions.answerBotTargetAccess' | 'permissions.respond' |
      'plugins.install' | 'plugins.applyUpdate', answering?: () => void, timeoutMs?: number): Promise<LiveSessionUpdate> {
    // A recipient, Bot or plugin batch can require authentication before the first request.
    if (mode === 'resumeBotAnswer' && (verified !== 'permissions.respond' || verified !== request.method || !canSend)) {
      mode = 'noReplay';
    }
    const guarded = verified === request.method && canSend !== undefined && mode !== undefined;
    if (!guarded && this.approvalCheck && grantsApproval(request.method, request.params)) {
      try {
        const check = this.approvalCheck(request);
        if (check !== undefined) {
          const original = canSend;
          const before = JSON.stringify(request);
          const current = (resending?: boolean, writing?: boolean): boolean =>
            !resending && check.current() && JSON.stringify(request) === before &&
            (!original || original(false, writing));
          if (!current(false, false) || !await check.verify() || !current(false, false)) {
            throw new HostRequestNotStarted(yuyuSecurityText(shownLanguage()).verificationRequired);
          }
          canSend = current;
          mode = 'noReplay';
        }
      } catch (error) {
        const message = yuyuSecurityText(shownLanguage()).verificationRequired;
        this.wire.failRequest(request.id, message);
        throw new HostRequestNotStarted(message);
      }
    }
    if (this.pictures === undefined) return this.watchedCall(request, upload, canSend, mode, answering, uploadGate, timeoutMs);
    return this.pictures.following(request, upload,
      (): Promise<LiveSessionUpdate> => this.watchedCall(request, upload, canSend, mode, answering, uploadGate, timeoutMs));
  }

  /** Reads a session snapshot beside user-awaited requests: no slow-line wait, no 60s timer, no UI publish. */
  startReadAhead(sessionId: string): HostReadAheadHandle {
    const request = this.wire.readAheadSnapshot(sessionId);
    const promise = new Promise<ReadAheadPayload>((resolve, reject) => {
      const call: PendingCall = {
        method: request.method,
        readAhead: true,
        resolve: (update: LiveSessionUpdate): void => {
          if (update.readAheadThread !== undefined) resolve(update.readAheadThread);
          else reject(new HostCallError('not_found', 'Session snapshot unavailable'));
        },
        reject,
      };
      this.calls.set(request.id, call);
      void this.send(JSON.stringify(request), undefined, (bytes: Uint8Array): void => {
        const pending = this.calls.get(request.id);
        if (pending === undefined) return;
        clearTimeout(pending.timer);
        this.calls.delete(request.id);
        this.wire.dropReadAheadRequest(request.id);
        resolve({ rawBytes: bytes });
      }).catch((error: Error) => this.fail(request.id, error));
    });
    return { requestId: request.id, promise };
  }

  private beginReadAheadWait(): () => void {
    const wasAwaited = this.isAwaited;
    this.readAheadWaits += 1;
    if (!wasAwaited && this.onWaitChange !== undefined) {
      this.onWaitChange();
    }
    let ended = false;
    return (): void => {
      if (ended) return;
      ended = true;
      if (this.readAheadWaits > 0) {
        this.readAheadWaits -= 1;
      }
      if (!this.isAwaited && this.onWaitChange !== undefined) {
        this.onWaitChange();
      }
    };
  }

  private watchedCall(request: LiveSessionRequest, upload?: Uint8Array, canSend?: HostSendCheck,
    mode?: CallMode, answering?: () => void, uploadGate?: UploadGate, timeoutMs?: number): Promise<LiveSessionUpdate> {
    // A panel refresh after reconnect must not interrupt an in-flight read-ahead.
    if (this.wire.isPanelSnapshot(request.id)) return this.rawCall(request, upload, undefined, canSend, mode, answering, uploadGate, undefined, timeoutMs);
    if (isSlowWatchedMethod(request.method)) {
      const finishSlow = this.slowMonitor.begin();
      return this.rawCall(request, upload, (): void => {
        finishSlow();
        if (this.slowMonitor.waitingCount === 0) this.cancelProbe();
      }, canSend, mode, answering, uploadGate, undefined, timeoutMs);
    }
    if (isReadAheadYieldMethod(request.method)) {
      return this.rawCall(request, upload, this.beginReadAheadWait(), canSend, mode, answering, uploadGate, undefined, timeoutMs);
    }
    return this.rawCall(request, upload, undefined, canSend, mode, answering, uploadGate, undefined, timeoutMs);
  }

  archive(request: LiveSessionRequest, valid: HostSendCheck, write: ArchiveWriter): Promise<LiveSessionUpdate> {
    return this.rawCall(request, undefined, undefined, valid, 'noReplay', undefined, undefined, write);
  }

  private rawCall(
    request: LiveSessionRequest,
    upload?: Uint8Array,
    onSettled?: () => void,
    current?: HostSendCheck,
    mode?: CallMode,
    answering?: () => void,
    uploadGate?: UploadGate,
    writeArchive?: ArchiveWriter,
    timeoutMs?: number,
  ): Promise<LiveSessionUpdate> {
    return new Promise((resolve, reject) => {
      const answer = answerNameOf(request.method, request.params);
      ownAnswers.sending(answer);
      const call: PendingCall = {
        method: request.method, answering, onSettled,
        resolve: (update: LiveSessionUpdate): void => {
          ownAnswers.sent(answer);
          resolve(update);
        },
        reject: (error: Error): void => {
          ownAnswers.failed(answer);
          reject(error);
        },
      };
      // The share owner applies this receipt after checking access and the destination.
      if (uploadGate && (request.method === 'bots.sendMain' || request.method === 'bots.sendChat')) {
        call.shareDelivery = true;
      }
      const timeout = timeoutMs ?? REQUEST_TIMEOUT_MS.get(request.method.startsWith('roles.') ? 'roles.*' : request.method);
      if (timeout !== undefined) {
        call.timer = setTimeout((): void => this.cancelRequest(request.id, 'Request timed out'), timeout);
      }
      this.calls.set(request.id, call);
      const needsUnlock = needsUnlockedApp(request.method);
      const locked = (): boolean => {
        if (!needsUnlock || !this.isAppLocked()) return false;
        // Let the share remember a local pause without marking its message as dispatched.
        if (uploadGate) current?.(false, false);
        return true;
      };
      if (locked()) {
        this.fail(request.id, new HostRequestNotStarted(yuyuSecurityText(shownLanguage()).unlockFirst));
        return;
      }
      // Shared transfers have their own owner and pause gate. Other changes belong to
      // the foreground session and computer that accepted the tap.
      const allowed = needsUnlock && !uploadGate ? this.writeGuard?.() : undefined;
      if (allowed && !allowed()) {
        this.fail(request.id, new HostRequestNotStarted('offline'));
        return;
      }
      const canSend = (resending?: boolean, writing: boolean = true): boolean => {
        // The verified Bot route checks ownership, pairing and locks across a recipient reconnect.
        const recipientResume = resending && mode === 'resumeBotAnswer';
        if (locked() || (!recipientResume && allowed && !allowed())) return false;
        if (this.calls.get(request.id) !== call || (current && !current(resending, writing))) return false;
        // The link can drop and trigger prefix cancellation before its rejection reaches this call.
        if (writing) call.started = true;
        return true;
      };
      const sendMode: HostSendMode | undefined = mode === 'resumeBotAnswer' ? 'guarded' :
        mode ?? (needsUnlock ? 'guarded' : undefined);
      void this.send(JSON.stringify(request), upload, undefined, canSend, sendMode, uploadGate, writeArchive)
        .catch((error: Error) => this.fail(request.id, error));
    });
  }

  async pendingDiscovery(): Promise<DiscoveryRequestEvent | null> {
    const update = await this.call(this.wire.pendingDiscovery());
    return update.pendingDiscovery ?? null;
  }

  async answerDiscovery(requestId: number, add: boolean, name: string): Promise<DiscoveryAnswerResult> {
    const update = await this.call(this.wire.answerDiscovery(requestId, add, name));
    return update.answerDiscoveryResult ?? 'counted';
  }

  /** The answer to a request starts to arrive, in line with the events. */
  answering(requestId: number): void {
    const call = this.calls.get(requestId);
    const tell = call?.answering;
    if (call === undefined || tell === undefined) return;
    call.answering = undefined;
    tell();
  }

  receive(raw: unknown, forwardAgentStatus: boolean = false): void {
    const update = this.wire.receive(raw, forwardAgentStatus);
    if (update === null) return;
    if (update.removedSessionIds !== undefined) this.pictures?.forget(update.removedSessionIds);
    const id = update.ack?.requestId ?? update.error?.requestId;
    if (id !== undefined && update.error?.unreadable) {
      this.fail(id, new HostResponseError('invalid_message'));
      return;
    }
    if (id !== undefined) {
      const call = this.calls.get(id);
      if (!call) return;
      clearTimeout(call.timer);
      if (!update.error) this.answering(id);
      this.calls.delete(id);
      if (call.onSettled !== undefined) call.onSettled();
      if (update.error) {
        if (update.error.code === 'report_not_submitted') {
          call.reject(new ReportNotSubmittedError(
            update.error.reason ?? 'failed',
            update.error.serverMessage,
            update.error.message,
          ));
        } else {
          const error = update.error;
          call.reject(new HostCallError(error.code, error.message, error.reason, error.params, error.marketCode, error.sharingUnchanged));
        }
      } else call.resolve(update);
      if (id === this.probeId) {
        this.probeId = undefined;
        return;
      }
      if (call.readAhead === true || call.shareDelivery === true) {
        return;
      }
    }
    if (update.thread !== undefined && update.ack === undefined && update.error === undefined) {
      const id = update.thread.sessionId;
      const previous = this.updates.get(id);
      if (update.sessions !== undefined) this.updates.delete(id);
      this.updates.set(id, previous === undefined ? update : mergePendingThreadUpdate(previous, update));
      if (this.frame === undefined) this.frame = setTimeout((): void => this.flush(), 16);
    } else if (saysSomething(update)) {
      this.flush();
      this.publish(update);
    }
  }

  private flush(): void {
    clearTimeout(this.frame);
    this.frame = undefined;
    for (const [id, update] of this.updates) {
      const thread = this.wire.thread(id);
      if (thread !== undefined) this.publish({ ...update, thread });
    }
    this.updates.clear();
  }

  private fail(id: number, error: Error): void {
    const call = this.calls.get(id);
    if (!call) return;
    clearTimeout(call.timer);
    if (id === this.probeId) this.probeId = undefined;
    this.wire.failRequest(id, error.message);
    this.calls.delete(id);
    if (call.onSettled !== undefined) call.onSettled();
    call.reject(error);
  }

  cancelRequest(id: number, reason: string = 'Request cancelled'): void {
    const call = this.calls.get(id);
    if (!call) return;
    this.fail(id, call.started ? new Error(reason) : new HostRequestNotStarted(reason));
    this.cancel?.(id);
  }

  close(): void {
    this.disconnects++;
    clearTimeout(this.frame);
    this.frame = undefined;
    this.updates.clear();
    this.slowMonitor.reset();
    // The link says `offline` for a call it never sent; for the rest nobody knows.
    for (const id of this.calls.keys()) this.fail(id, new Error('host_restarted'));
    if (this.readAheadWaits > 0) {
      this.readAheadWaits = 0;
      if (!this.isAwaited && this.onWaitChange !== undefined) {
        this.onWaitChange();
      }
    }
    this.wire.reset();
  }

  cancelCalls(prefix: string): void {
    for (const [id, call] of this.calls) {
      if (call.method.startsWith(prefix)) this.cancelRequest(id, call.started ? 'Request cancelled' : 'offline');
    }
  }
}
