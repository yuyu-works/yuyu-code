// Pure TypeScript / ArkTS-strict controller for HarmonyOS Computer Live window streaming (#427).
// Mirrors iOS `ComputerWindowStream.swift` & Android `ComputerWindowStream.kt` with bounded
// single-worker frame decoding, ack-after-display backpressure, 10s stale guard, and older-host fallback.

import {
  ClientDataLane,
  COMPUTER_LIVE_CLOSE_GRACE_MS,
  COMPUTER_LIVE_DEADLINE_MS,
  COMPUTER_LIVE_FEATURE,
  COMPUTER_LIVE_RENEW_MS,
  COMPUTER_LIVE_STALE_MS,
  COMPUTER_LIVE_STATUS_TIMEOUT_MS,
  ComputerLiveDecoder,
  ComputerLiveViewer,
  DATA_LANE_FEATURE,
  DataLaneFailure,
  dataLaneFailureToComputerLiveReason,
  generateComputerLiveUuid,
  isComputerLiveTerminal,
  sameComputerLiveStatus,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  ComputerLiveConnection,
  ComputerLiveFrame,
  ComputerLiveStatus,
  DataLaneRoute,
  MuxStream,
} from '../../../../../yuyu_kit/src/main/ets/index';

export class ComputerWindowState<TImage> {
  requestId: string = '';
  frame?: ComputerLiveFrame;
  image?: TImage;
  stage?: DataLaneRoute;
  route?: DataLaneRoute;
  nodeName: string = '';
  pendingNodeName: string = '';
  reason?: string;
  failure?: DataLaneFailure;
  isOfficialRelay: boolean = false;
  olderHost: boolean = false;
  connected: boolean = false;
  hasControl: boolean = false;
  canTakeOver: boolean = false;
  canClick: boolean = false;
  canType: boolean = false;
  pending: boolean = false;
  stale: boolean = false;
  failed: boolean = false;
  retryable: boolean = true;
}

export interface ComputerWindowHostAdapter {
  isOnline(): boolean;
  isVisible(): boolean;
  welcomeFeatures(): readonly string[];
  connectionGeneration(): number;
  confirmShowing(): Promise<boolean>;
  connect(
    requestId: string,
    onStatus: (status: ComputerLiveStatus) => void,
    onDisconnect: () => void,
  ): ComputerLiveConnection | undefined;
}

export interface ComputerWindowStreamDeps<TImage> {
  host: ComputerWindowHostAdapter;
  language: () => string;
  decodeFrame: (frame: ComputerLiveFrame) => Promise<TImage | null>;
  releaseImage?: (image: TImage, published: boolean) => void;
  onState: (state: ComputerWindowState<TImage>) => void;
  nowMs?: () => number;
  openLane?: typeof ClientDataLane.openComputerLive;
  renewMs?: number;
  statusTimeoutMs?: number;
  deadlineMs?: number;
  staleMs?: number;
  closeGraceMs?: number;
}

interface ActiveSubscription<TImage> {
  readonly requestId: string;
  readonly generation: number;
  readonly viewer: ComputerLiveViewer;
  readonly binding: ComputerLiveConnection;
  lane?: ClientDataLane;
  stream?: MuxStream;
  unsubData?: () => void;
  unsubEnd?: () => void;
  unsubClose?: () => void;
  dialing: boolean;
  connected: boolean;
  closing: boolean;
  stage?: DataLaneRoute;
  route?: DataLaneRoute;
  nodeName: string;
  pendingNodeName: string;
  approval?: (accepted: boolean) => void;
  imageFrame?: ComputerLiveFrame;
  image?: TImage;
  deadline?: ReturnType<typeof setTimeout>;
  renewTimer?: ReturnType<typeof setInterval>;
  closeTimer?: ReturnType<typeof setTimeout>;
  lastStatusMs: number;
  receivedAtMs: number;
  stale: boolean;
  writeChain: Promise<void>;
}

/**
 * Page-scoped Computer Live stream controller.
 * Keeps at most one subscription, one in-flight frame decode worker across resubscriptions,
 * serialized stream writes (so input never overtakes ack), and explicit older-host fallback.
 */
export class ComputerWindowStream<TImage> {
  private readonly deps: ComputerWindowStreamDeps<TImage>;
  private readonly nowMs: () => number;
  private readonly openLane: typeof ClientDataLane.openComputerLive;
  private readonly renewMs: number;
  private readonly statusTimeoutMs: number;
  private readonly deadlineMs: number;
  private readonly staleMs: number;
  private readonly closeGraceMs: number;

  private current: ActiveSubscription<TImage> | null = null;
  private decoding: boolean = false;
  private lastGeneration: number = -1;
  private retiredImages: TImage[] = [];
  private state: ComputerWindowState<TImage> = new ComputerWindowState<TImage>();

  constructor(deps: ComputerWindowStreamDeps<TImage>) {
    this.deps = deps;
    this.nowMs = deps.nowMs ?? ((): number => Date.now());
    this.openLane = deps.openLane ?? ClientDataLane.openComputerLive;
    this.renewMs = deps.renewMs ?? COMPUTER_LIVE_RENEW_MS;
    this.statusTimeoutMs = deps.statusTimeoutMs ?? COMPUTER_LIVE_STATUS_TIMEOUT_MS;
    this.deadlineMs = deps.deadlineMs ?? COMPUTER_LIVE_DEADLINE_MS;
    this.staleMs = deps.staleMs ?? COMPUTER_LIVE_STALE_MS;
    this.closeGraceMs = deps.closeGraceMs ?? COMPUTER_LIVE_CLOSE_GRACE_MS;
  }

  get currentState(): ComputerWindowState<TImage> {
    return this.state;
  }

  /**
   * Reconciles stream lifecycle with visibility, host online state, and control-connection generation:
   * - Keeps an already-running subscription alive on the same generation (ignoring metadata updates).
   * - Restarts when idle, failed with `host_offline` (foreground/unlock/network recovery), or generation advanced.
   * - Preserves terminal non-`host_offline` errors on the same generation until manual Retry (`start()`).
   */
  sync(shouldWatch: boolean): void {
    if (!shouldWatch) {
      this.stop();
      return;
    }
    if (!this.deps.host.isOnline()) {
      if (this.current !== null || !this.state.failed || this.state.reason !== 'host_offline') {
        this.stop('host_offline', true);
      }
      return;
    }
    const generation = this.deps.host.connectionGeneration();
    if (this.current !== null && !this.current.closing && this.current.generation === generation) {
      return;
    }
    if (this.current === null && this.state.failed && this.state.reason !== 'host_offline' &&
      generation === this.lastGeneration) {
      return;
    }
    this.start();
  }

  start(): void {
    this.stop();
    const generation = this.deps.host.connectionGeneration();
    this.lastGeneration = generation;
    if (!this.deps.host.isOnline()) {
      this.stop('host_offline', true);
      return;
    }
    const features = this.deps.host.welcomeFeatures();
    if (!features.includes(COMPUTER_LIVE_FEATURE) || !features.includes(DATA_LANE_FEATURE)) {
      this.stop('update_host', false, undefined, false, true);
      return;
    }
    const requestId = generateComputerLiveUuid();
    let subRef: ActiveSubscription<TImage> | null = null;
    const binding = this.deps.host.connect(
      requestId,
      (status: ComputerLiveStatus): void => {
        if (subRef !== null) this.handleStatus(subRef, status);
      },
      (): void => {
        if (subRef !== null && this.current === subRef) this.stop('host_offline', true);
      },
    );
    if (binding === undefined) {
      this.stop('host_offline', true);
      return;
    }
    if (!binding.features.includes(COMPUTER_LIVE_FEATURE) || !binding.features.includes(DATA_LANE_FEATURE)) {
      binding.dispose();
      this.stop('update_host', false, undefined, false, true);
      return;
    }
    const sub: ActiveSubscription<TImage> = {
      requestId,
      generation,
      viewer: new ComputerLiveViewer(requestId),
      binding,
      dialing: false,
      connected: false,
      closing: false,
      nodeName: '',
      pendingNodeName: '',
      lastStatusMs: this.nowMs(),
      receivedAtMs: 0,
      stale: false,
      writeChain: Promise.resolve(),
    };
    subRef = sub;
    this.current = sub;
    this.armDeadline(sub, 'host_timeout');
    this.publish(sub);
    void this.beginSubscribe(sub);
  }

  stop(
    reason?: string,
    retryable?: boolean,
    failure?: DataLaneFailure,
    isOfficialRelay: boolean = false,
    olderHost: boolean = false,
  ): void {
    const old = this.current;
    this.current = null;
    if (old !== null) this.teardown(old);
    const next = new ComputerWindowState<TImage>();
    next.reason = reason;
    next.failure = failure;
    next.isOfficialRelay = isOfficialRelay;
    next.olderHost = olderHost;
    next.failed = reason !== undefined;
    next.retryable = retryable ?? (reason !== 'forbidden' && reason !== 'idle' && reason !== 'update_host');
    this.state = next;
    this.deps.onState(next);
    this.flushRetiredImages();
  }

  resolveNode(accepted: boolean): void {
    const sub = this.current;
    if (sub === null || sub.approval === undefined) return;
    const respond = sub.approval;
    sub.approval = undefined;
    sub.pendingNodeName = '';
    this.publish(sub);
    respond(accepted && this.isActiveSub(sub));
  }

  displayed(seq: number, requestId: string): void {
    const sub = this.current;
    if (sub === null || !this.isActiveSub(sub) || sub.requestId !== requestId) return;
    const frame = sub.viewer.frame;
    if (frame === undefined || sub.imageFrame?.seq !== seq || frame.seq !== seq) return;
    const ack = sub.viewer.ack(frame);
    if (ack === null) return;
    if (!sub.viewer.pending) this.clearDeadline(sub);
    this.sendBytes(sub, ack);
    this.publish(sub);
  }

  refresh(): void {
    const sub = this.current;
    if (sub === null || sub.closing) return;
    const bytes = sub.viewer.refresh();
    if (bytes === null) return;
    this.armDeadline(sub, 'frame_timeout');
    this.sendBytes(sub, bytes);
    this.publish(sub);
  }

  /** Revokes local control before `computer.handBack`/`computer.stop` RPC; returns rollback callback on RPC error. */
  beginRelease(): () => void {
    const owner = this.current;
    if (owner !== null) {
      if (owner.viewer.pending) this.clearDeadline(owner);
      owner.viewer.revoke();
      this.detachImage(owner);
      this.publish(owner);
    }
    return (): void => {
      if (owner !== null && this.current === owner) this.stop('not_controller', true);
    };
  }

  takeOver(): boolean {
    const sub = this.current;
    if (sub === null || !this.ensureFreshForInput(sub)) return false;
    const bytes = sub.viewer.takeOver();
    if (bytes === null) return false;
    this.armDeadline(sub, 'host_timeout');
    this.sendBytes(sub, bytes, sub.viewer.pendingId);
    this.publish(sub);
    return true;
  }

  click(seq: number, u: number, v: number): boolean {
    const sub = this.current;
    if (sub === null || sub.imageFrame?.seq !== seq || !this.ensureFreshForInput(sub)) return false;
    const bytes = sub.viewer.click(u, v);
    if (bytes === null) return false;
    this.armDeadline(sub, 'host_timeout');
    this.sendBytes(sub, bytes, sub.viewer.pendingId);
    this.publish(sub);
    return true;
  }

  type(text: string): boolean {
    const sub = this.current;
    if (sub === null || !this.ensureFreshForInput(sub)) return false;
    const bytes = sub.viewer.type(text);
    if (bytes === null) return false;
    this.armDeadline(sub, 'host_timeout');
    this.sendBytes(sub, bytes, sub.viewer.pendingId);
    this.publish(sub);
    return true;
  }

  private isActiveSub(sub: ActiveSubscription<TImage>): boolean {
    return this.current === sub && !sub.closing && this.deps.host.isOnline() && this.deps.host.isVisible();
  }

  private ensureFreshForInput(sub: ActiveSubscription<TImage>): boolean {
    if (!this.isActiveSub(sub) || sub.image === undefined || sub.imageFrame !== sub.viewer.frame) return false;
    if (this.nowMs() - sub.receivedAtMs >= this.staleMs) {
      sub.stale = true;
      this.refresh();
      return false;
    }
    return true;
  }

  private async beginSubscribe(sub: ActiveSubscription<TImage>): Promise<void> {
    try {
      const confirmed = await this.deps.host.confirmShowing();
      if (this.current !== sub || sub.closing) return;
      if (!confirmed) {
        this.stop('host_offline', true);
        return;
      }
      await sub.binding.subscribe();
    } catch (error) {
      if (this.current === sub && !sub.closing) this.handleError(sub, error);
    }
  }

  private handleStatus(sub: ActiveSubscription<TImage>, status: ComputerLiveStatus): void {
    if (this.current !== sub) return;
    if (sub.closing && !isComputerLiveTerminal(status)) return;
    const previous = sub.viewer.status;
    if (!sub.viewer.receiveStatus(status)) return;
    sub.lastStatusMs = this.nowMs();
    if (sameComputerLiveStatus(status, previous)) return;
    if (previous === undefined) {
      this.clearDeadline(sub);
      this.startRenew(sub);
    }
    if (sub.viewer.frame === undefined || sub.viewer.frame !== sub.imageFrame) {
      this.detachImage(sub);
    }
    sub.stale = false;
    if (status.state === 'unavailable' || status.state === 'ended') {
      this.stop(status.reason ?? 'unknown', status.retryable);
      return;
    }
    if (status.state === 'waiting') {
      this.clearDeadline(sub);
    } else if (status.state === 'ready') {
      if (!sub.dialing) {
        if (status.viewerId === undefined) {
          this.stop('forbidden', false);
          return;
        }
        void this.openDataLane(sub, status.viewerId);
      } else if (sub.connected) {
        this.armDeadline(sub, 'frame_timeout');
      }
    } else if (status.state === 'streaming') {
      // Never acknowledge an outstanding frame from a previous permission set.
      if (previous?.state === 'streaming' && !sameActions(previous.actions, status.actions)) {
        this.start();
        return;
      }
      this.present(sub);
    }
    this.publish(sub);
  }

  private startRenew(sub: ActiveSubscription<TImage>): void {
    if (sub.renewTimer !== undefined) clearInterval(sub.renewTimer);
    sub.renewTimer = setInterval((): void => {
      if (this.current !== sub || sub.closing) return;
      if (this.nowMs() - sub.lastStatusMs >= this.statusTimeoutMs) {
        this.stop('host_timeout', true);
        return;
      }
      const viewerId = sub.viewer.status?.viewerId;
      if (viewerId === undefined) return;
      void sub.binding.renew(viewerId).catch((): void => {
        if (this.current === sub && !sub.closing) this.stop('host_offline', true);
      });
    }, this.renewMs);
  }

  private async openDataLane(sub: ActiveSubscription<TImage>, viewerId: string): Promise<void> {
    sub.dialing = true;
    sub.stage = 'direct';
    this.publish(sub);
    const options = sub.binding.options;
    options.onStage = (route: DataLaneRoute, name?: string): void => {
      if (this.current !== sub || sub.closing || sub.connected) return;
      sub.stage = route;
      if (name !== undefined && name.length > 0) sub.nodeName = name;
      this.publish(sub);
    };
    options.onEnded = (error: Error): void => {
      this.handleStreamClosed(sub, error);
    };
    try {
      const opened = await this.openLane(options, viewerId, {
        language: this.deps.language(),
        consent: (nodeName: string): Promise<boolean> => this.requestNodeApproval(sub, nodeName),
      });
      if (this.current !== sub || sub.closing) {
        void opened.stream.cancel().catch((): void => {});
        opened.lane.close();
        return;
      }
      sub.lane = opened.lane;
      sub.stream = opened.stream;
      sub.route = opened.lane.route;
      if (opened.lane.nodeName.length > 0) sub.nodeName = opened.lane.nodeName;
      sub.connected = true;
      sub.stage = undefined;
      this.publish(sub);
      if (sub.viewer.status?.state !== 'waiting') {
        this.armDeadline(sub, 'frame_timeout');
      }
      const decoder = new ComputerLiveDecoder();
      sub.unsubData = opened.stream.onData((chunk: Uint8Array): void => {
        if (this.current !== sub || sub.closing) return;
        try {
          const packets = decoder.push(chunk);
          opened.stream.consume(chunk.length);
          for (let i = 0; i < packets.length; i++) {
            if (this.current !== sub || sub.closing) return;
            const packet = packets[i];
            if (!sub.viewer.receivePacket(packet)) continue;
            if (packet.kind === 'frame') {
              this.present(sub);
            } else {
              this.clearDeadline(sub);
              if (sub.viewer.frame === undefined) this.detachImage(sub);
              if (packet.ok && !(sub.viewer.canClick || sub.viewer.canType)) {
                this.armDeadline(sub, 'frame_timeout');
              }
              if (sub.viewer.reason === 'stale_frame') this.refresh();
            }
            this.publish(sub);
          }
        } catch (error) {
          this.handleError(sub, error);
        }
      });
      sub.unsubEnd = opened.stream.onEnd((): void => {
        this.handleStreamClosed(sub);
      });
      sub.unsubClose = opened.stream.onClose((error?: Error): void => {
        this.handleStreamClosed(sub, error);
      });
    } catch (error) {
      if (this.current === sub && !sub.closing) this.handleError(sub, error);
    }
  }

  private requestNodeApproval(sub: ActiveSubscription<TImage>, nodeName: string): Promise<boolean> {
    if (!this.isActiveSub(sub) || sub.approval !== undefined || nodeName.length === 0) {
      return Promise.resolve(false);
    }
    this.clearDeadline(sub);
    return new Promise<boolean>((resolve): void => {
      sub.approval = resolve;
      sub.pendingNodeName = nodeName;
      this.publish(sub);
    });
  }

  private present(sub: ActiveSubscription<TImage>): void {
    const frame = sub.viewer.frame;
    if (frame === undefined) {
      this.detachImage(sub);
      this.armDeadline(sub, 'frame_timeout');
      return;
    }
    if (sub.imageFrame !== undefined && (frame.epoch !== sub.imageFrame.epoch || frame.rev !== sub.imageFrame.rev)) {
      this.detachImage(sub);
    }
    sub.receivedAtMs = this.nowMs();
    if (this.decoding) return;
    this.decoding = true;
    void this.runDecodeWorker();
  }

  /** Single-worker decode loop bounded to 1 active decode across resubscriptions; late results are dropped & released. */
  private async runDecodeWorker(): Promise<void> {
    try {
      while (true) {
        const active = this.current;
        if (active === null || !this.isActiveSub(active)) return;
        const targetFrame = active.viewer.frame;
        if (targetFrame === undefined) return;
        if (active.imageFrame === targetFrame && active.image !== undefined) return;
        let decoded: TImage | null = null;
        try {
          decoded = await this.deps.decodeFrame(targetFrame);
        } catch {
          decoded = null;
        }
        if (!this.isActiveSub(active) || active.viewer.frame !== targetFrame) {
          if (decoded !== null) this.deps.releaseImage?.(decoded, false);
          continue;
        }
        if (decoded === null) {
          this.stop('capture_failed', true);
          return;
        }
        if (active.image !== undefined && active.image !== decoded) {
          this.retiredImages.push(active.image);
        }
        active.imageFrame = targetFrame;
        active.image = decoded;
        active.stale = false;
        this.publish(active);
      }
    } finally {
      this.decoding = false;
    }
  }

  private handleError(sub: ActiveSubscription<TImage>, error: unknown): void {
    if (this.current !== sub || sub.closing) return;
    const reason = dataLaneFailureToComputerLiveReason(error, sub.binding.isOfficialRelay);
    const failure = error instanceof DataLaneFailure ? error : undefined;
    this.stop(reason, reason !== 'forbidden' && reason !== 'update_host', failure, sub.binding.isOfficialRelay);
  }

  private handleStreamClosed(sub: ActiveSubscription<TImage>, error?: Error): void {
    if (this.current !== sub || sub.closing) return;
    sub.closing = true;
    sub.viewer.revoke();
    this.detachImage(sub);
    this.clearDeadline(sub);
    const reason = error !== undefined
      ? dataLaneFailureToComputerLiveReason(error, sub.binding.isOfficialRelay)
      : 'host_offline';
    const failure = error instanceof DataLaneFailure ? error : undefined;
    const interim = new ComputerWindowState<TImage>();
    interim.requestId = sub.requestId;
    interim.reason = reason;
    interim.failure = failure;
    interim.isOfficialRelay = sub.binding.isOfficialRelay;
    interim.failed = true;
    interim.retryable = reason !== 'forbidden' && reason !== 'update_host';
    this.state = interim;
    this.deps.onState(interim);
    this.flushRetiredImages();
    // The control lane may carry a more precise terminal computer.live.status shortly after stream close.
    sub.closeTimer = setTimeout((): void => {
      if (this.current === sub) {
        this.stop(reason, interim.retryable, failure, sub.binding.isOfficialRelay);
      }
    }, this.closeGraceMs);
  }

  private sendBytes(sub: ActiveSubscription<TImage>, bytes: Uint8Array, intentId?: number): void {
    const stream = sub.stream;
    if (stream === undefined) return;
    sub.writeChain = sub.writeChain.then(async (): Promise<void> => {
      if (!this.isActiveSub(sub) || sub.stream !== stream) return;
      if (intentId !== undefined && sub.viewer.pendingId !== intentId) return;
      try {
        await stream.write(bytes);
      } catch (error) {
        if (this.current === sub && !sub.closing) this.handleError(sub, error);
      }
    });
  }

  private armDeadline(sub: ActiveSubscription<TImage>, reason: string): void {
    this.clearDeadline(sub);
    sub.deadline = setTimeout((): void => {
      if (this.current === sub && !sub.closing) this.stop(reason, true);
    }, this.deadlineMs);
  }

  private clearDeadline(sub: ActiveSubscription<TImage>): void {
    if (sub.deadline !== undefined) {
      clearTimeout(sub.deadline);
      sub.deadline = undefined;
    }
  }

  private detachImage(sub: ActiveSubscription<TImage>): void {
    const prev = sub.image;
    sub.image = undefined;
    sub.imageFrame = undefined;
    if (prev !== undefined) this.retiredImages.push(prev);
  }

  private flushRetiredImages(): void {
    if (this.retiredImages.length === 0) return;
    const pending = this.retiredImages;
    this.retiredImages = [];
    for (let i = 0; i < pending.length; i++) {
      this.deps.releaseImage?.(pending[i], true);
    }
  }

  private teardown(sub: ActiveSubscription<TImage>): void {
    sub.closing = true;
    this.clearDeadline(sub);
    if (sub.renewTimer !== undefined) {
      clearInterval(sub.renewTimer);
      sub.renewTimer = undefined;
    }
    if (sub.closeTimer !== undefined) {
      clearTimeout(sub.closeTimer);
      sub.closeTimer = undefined;
    }
    if (sub.approval !== undefined) {
      const respond = sub.approval;
      sub.approval = undefined;
      sub.pendingNodeName = '';
      respond(false);
    }
    sub.unsubData?.();
    sub.unsubEnd?.();
    sub.unsubClose?.();
    sub.unsubData = undefined;
    sub.unsubEnd = undefined;
    sub.unsubClose = undefined;
    const viewerId = sub.viewer.status?.viewerId;
    sub.viewer.revoke();
    this.detachImage(sub);
    if (viewerId !== undefined) sub.binding.unsubscribe(viewerId);
    sub.binding.dispose();
    if (sub.stream !== undefined) {
      void sub.stream.cancel().catch((): void => {});
      sub.stream = undefined;
    }
    if (sub.lane !== undefined) {
      sub.lane.close();
      sub.lane = undefined;
    }
  }

  private publish(sub: ActiveSubscription<TImage>): void {
    if (this.current !== sub || sub.closing) return;
    if (sub.viewer.frame === undefined && sub.image !== undefined) this.detachImage(sub);
    const next = new ComputerWindowState<TImage>();
    next.requestId = sub.requestId;
    next.frame = sub.imageFrame;
    next.image = sub.image;
    next.stage = sub.stage;
    next.route = sub.route;
    next.nodeName = sub.nodeName;
    next.pendingNodeName = sub.pendingNodeName;
    next.reason = sub.stale ? 'stale_frame' : sub.viewer.reason;
    next.isOfficialRelay = sub.binding.isOfficialRelay;
    next.connected = sub.connected;
    next.hasControl = sub.viewer.hasControl;
    next.canTakeOver = sub.viewer.canTakeOver;
    next.canClick = sub.viewer.canClick;
    next.canType = sub.viewer.canType;
    next.pending = sub.viewer.pending;
    next.stale = sub.stale;
    next.failed = false;
    next.retryable = next.reason !== 'forbidden';
    this.state = next;
    this.deps.onState(next);
    this.flushRetiredImages();
  }
}

function sameActions(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}
