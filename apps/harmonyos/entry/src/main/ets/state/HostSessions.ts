import type { DiscoveryAnswerResult, DiscoveryRequestEvent } from '../../../../../yuyu_kit/src/main/ets/index';
import { LiveSessions } from './LiveSessions';
import type { LiveSessionRequest, LiveSessionUpdate } from './LiveSessions';
import { SlowLineMonitor, isSlowWatchedMethod } from '../yuyu/YuyuPendingActions';

interface PendingCall {
  method: string;
  resolve(update: LiveSessionUpdate): void;
  reject(error: Error): void;
  onSettled?: () => void;
}

export class HostCallError extends Error {
  readonly code: string;
  readonly reason: string | undefined;

  constructor(code: string, message: string, reason?: string) {
    super(reason ?? message);
    this.code = code;
    this.reason = reason;
  }
}

export class HostSessions {
  readonly wire: LiveSessions;
  private calls = new Map<number, PendingCall>();
  private frame: ReturnType<typeof setTimeout> | undefined;
  private updates = new Map<string, LiveSessionUpdate>();
  private readonly slowMonitor: SlowLineMonitor;

  private readonly send: (message: string, upload?: Uint8Array) => Promise<void>;
  private readonly publish: (update: LiveSessionUpdate) => void;

  constructor(hostId: string, hostName: string, send: (message: string, upload?: Uint8Array) => Promise<void>,
    publish: (update: LiveSessionUpdate) => void, onSlowChange?: (slow: boolean) => void) {
    this.send = send;
    this.publish = publish;
    this.wire = new LiveSessions(hostId, hostName);
    this.slowMonitor = new SlowLineMonitor(
      (): Promise<void> => this.rawCall(this.wire.noProject()).then((): void => {}, (): void => {}),
      (slow: boolean): void => {
        if (onSlowChange !== undefined) onSlowChange(slow);
      },
    );
  }

  get isSlow(): boolean {
    return this.slowMonitor.isSlow;
  }

  call(request: LiveSessionRequest, upload?: Uint8Array): Promise<LiveSessionUpdate> {
    if (!isSlowWatchedMethod(request.method)) {
      return this.rawCall(request, upload);
    }
    const finishSlow = this.slowMonitor.begin();
    return this.rawCall(request, upload, finishSlow);
  }

  private rawCall(
    request: LiveSessionRequest,
    upload?: Uint8Array,
    onSettled?: () => void,
  ): Promise<LiveSessionUpdate> {
    return new Promise((resolve, reject) => {
      this.calls.set(request.id, { method: request.method, resolve, reject, onSettled });
      void this.send(JSON.stringify(request), upload).catch((error: Error) => this.fail(request.id, error));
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

  receive(raw: unknown): void {
    const update = this.wire.receive(raw);
    if (update === null) return;
    const id = update.ack?.requestId ?? update.error?.requestId;
    if (id !== undefined) {
      const call = this.calls.get(id);
      if (!call) return;
      this.calls.delete(id);
      if (call.onSettled !== undefined) call.onSettled();
      if (update.error) call.reject(new HostCallError(update.error.code, update.error.message, update.error.reason));
      else call.resolve(update);
    }
    if (update.thread !== undefined && update.ack === undefined && update.error === undefined) {
      const id = update.thread.sessionId;
      this.updates.delete(id);
      this.updates.set(id, update);
      if (this.frame === undefined) this.frame = setTimeout((): void => this.flush(), 16);
    } else if (update.ack !== undefined || update.error !== undefined || update.sessions !== undefined ||
      update.subSessions !== undefined || update.botSessions !== undefined || update.artifactsChanged ||
      update.publishedMarks !== undefined || update.botChanged !== undefined || update.botRemovedId !== undefined ||
      update.botRequest !== undefined || update.botChannels !== undefined ||
      update.botMemoryProposals !== undefined || update.botTargetsChanged === true ||
      update.sshVaultSnapshot !== undefined || update.sshLeases !== undefined || update.viewers !== undefined ||
      update.gitStatus !== undefined || update.mutedSessions !== undefined || update.agents !== undefined ||
      update.workflowSuggestion !== undefined || update.discoveryEvent !== undefined ||
      update.remoteChanged !== undefined || update.settingsChanged !== undefined ||
      update.diagnosticsStatus !== undefined || update.updateStatus !== undefined ||
      update.hostLoad !== undefined || update.pluginsChanged === true ||
      update.installedPlugins !== undefined || update.richAgentChanged !== undefined ||
      update.hostEnvironment !== undefined || update.memoryChanged === true ||
      update.pairingEvent !== undefined || update.sharingStatus !== undefined ||
      update.agentInboxEvent !== undefined || update.hostEvent !== undefined) {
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
    this.wire.failRequest(id, error.message);
    this.calls.delete(id);
    if (call.onSettled !== undefined) call.onSettled();
    call.reject(error);
  }

  close(): void {
    clearTimeout(this.frame);
    this.frame = undefined;
    this.updates.clear();
    this.slowMonitor.reset();
    for (const id of this.calls.keys()) this.fail(id, new Error('offline'));
    this.wire.reset();
  }

  cancelCalls(prefix: string): void {
    for (const [id, call] of this.calls) {
      if (call.method.startsWith(prefix)) this.fail(id, new Error('offline'));
    }
  }
}
