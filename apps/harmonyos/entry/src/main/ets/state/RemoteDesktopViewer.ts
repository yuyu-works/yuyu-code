import {
  DATA_LANE_FEATURE, DataLaneFailure, RemoteDesktopClient, RemoteDesktopDisabled, RemoteDesktopKeyTracker,
  RemoteDesktopReceiveAckScheduler, REMOTE_DESKTOP_MAX_VIDEO_PAYLOAD_BYTES, decodeBase64,
  pluginSupportsRemoteDesktopInputReleaseAll,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  DataLaneRoute, DesktopConnection, DesktopEvent, RemoteDesktopBinarySession, RemoteDesktopInputEvent,
  RemoteDesktopMode, RemoteDesktopOpenParams, RemoteDesktopQuality, RemoteDesktopVideoPacket,
} from '../../../../../yuyu_kit/src/main/ets/index';

export type DesktopIssue = 'offline' | 'unsupported' | 'install' | 'enable' | 'permission' | 'restricted' |
  'disconnected' | 'timeout' | 'resolution' | 'paused';
export type DesktopPhase = 'checking' | 'opening' | 'live' | 'stopped';

export class DesktopViewState {
  phase: DesktopPhase = 'checking';
  issue: DesktopIssue = 'offline';
  route?: DataLaneRoute;
  failure?: DataLaneFailure;
  control = false;
  owner = '';
  nodeName = '';
  approval = '';
  operator = false;
  screens: number[] = [];
  screen = 0;
  quality: RemoteDesktopQuality = 'auto';
  rtt = 0;
  fps = 0;
  bitrate = 0;
  dropped = 0;
  codec = '';
  notice = '';
  cursorIncluded = false;
}

export interface DesktopOutput {
  language?: string;
  update(state: DesktopViewState): void;
  cursor(x: number, y: number, visible: boolean): void;
  video(packet: RemoteDesktopVideoPacket): void;
  resetDisplay(presented: () => void): void;
  depth(): number;
  nowMs(): number;
}

function record(value: unknown): DesktopEvent | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as DesktopEvent : undefined;
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

function name(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, 60) : '';
}

function display(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 15;
}

export function desktopSetup(status: DesktopEvent): DesktopIssue | undefined {
  if (status.supported !== true) return 'unsupported';
  if (status.installed !== true) return 'install';
  if (status.enabled !== true) return 'enable';
  if (status.permissionsReady !== true) return 'permission';
  return undefined;
}

function legacyFrame(e: DesktopEvent): RemoteDesktopVideoPacket | undefined {
  const kind = e.kind;
  if (kind !== 'config' && kind !== 'key' && kind !== 'delta' && kind !== 'jpeg') return undefined;
  if (!display(e.displayIndex) || typeof e.seq !== 'number' || !Number.isSafeInteger(e.seq) || e.seq < 0 ||
      typeof e.timestampUs !== 'number' || !Number.isSafeInteger(e.timestampUs) || e.timestampUs < 0) return undefined;
  const raw = e.data;
  const payload = raw instanceof Uint8Array ? raw :
    typeof raw === 'string' && raw.length <= 4 * Math.ceil(REMOTE_DESKTOP_MAX_VIDEO_PAYLOAD_BYTES / 3) ?
      decodeBase64(raw) : undefined;
  if (!payload || !payload.length || payload.length > REMOTE_DESKTOP_MAX_VIDEO_PAYLOAD_BYTES) return undefined;
  return {
    kind, displayIndex: e.displayIndex, seq: e.seq, timestampUs: e.timestampUs,
    width: count(e.width), height: count(e.height), payload,
    cursorIncluded: e.cursorIncluded === true, hardwareEncoded: e.hardwareEncoded === true,
  };
}

// A viewer belongs to one authenticated connection. Reopening always creates a new instance.
export class RemoteDesktopViewer {
  private readonly state = new DesktopViewState();
  private readonly keys = new RemoteDesktopKeyTracker();
  private readonly acks = new RemoteDesktopReceiveAckScheduler();
  private readonly output: DesktopOutput;
  private readonly version?: string;
  private binding?: DesktopConnection;
  private client?: RemoteDesktopClient;
  private binary?: RemoteDesktopBinarySession;
  private legacy = false;
  private id = '';
  private ready = false;
  private locked = false;
  private closed = false;
  private revision = 0;
  private displayRevision = 0;
  private startupRecoveryRevision = 0;
  private selecting?: number;
  private presentation?: () => void;
  private pictureQueued = false;
  private early: DesktopEvent[] = [];
  private earlyVideo: RemoteDesktopVideoPacket[] = [];
  private earlyBytes = 0;
  private awaiting?: (accepted: boolean) => void;
  private timeout?: ReturnType<typeof setTimeout>;
  private startupRecovery?: ReturnType<typeof setTimeout>;
  private ping?: ReturnType<typeof setInterval>;
  private pingId = 0;
  private lastRecovery = -Infinity;
  private frames = 0;
  private measuredAt = 0;

  constructor(output: DesktopOutput, pluginVersion?: string) {
    this.output = output;
    this.version = pluginVersion;
  }

  private publish(): void {
    this.output.update({ ...this.state });
  }

  private approve(name: string): Promise<boolean> {
    if (this.closed || this.awaiting || !name) return Promise.resolve(false);
    clearTimeout(this.timeout);
    return new Promise(resolve => {
      this.awaiting = resolve;
      this.state.approval = name;
      this.publish();
    });
  }

  answer(accepted: boolean): void {
    const respond = this.awaiting;
    if (!respond) return;
    this.awaiting = undefined;
    this.state.approval = '';
    if (!this.closed) {
      this.deadline(90000);
      this.publish();
    }
    respond(accepted && !this.closed);
  }

  private deadline(ms: number): void {
    clearTimeout(this.timeout);
    this.timeout = setTimeout((): void => this.close('timeout'), ms);
  }

  private clearStartupRecovery(): void {
    this.startupRecoveryRevision++;
    if (this.startupRecovery !== undefined) {
      clearTimeout(this.startupRecovery);
      this.startupRecovery = undefined;
    }
  }

  private scheduleStartupRecovery(): void {
    this.clearStartupRecovery();
    const session = this.binary;
    if (!session || this.closed || this.streaming() || this.selecting !== undefined || this.pictureQueued) return;
    const revision = this.startupRecoveryRevision;
    this.startupRecovery = setTimeout(() => {
      if (this.startupRecoveryRevision !== revision) return;
      this.startupRecovery = undefined;
      if (this.closed || this.streaming() || this.selecting !== undefined || this.pictureQueued) return;
      this.send(session.pause(false));
    }, 2000);
  }

  async start(binding: DesktopConnection | undefined, quality: RemoteDesktopQuality,
    jpeg: boolean, retry: boolean): Promise<void> {
    if (this.closed || this.binding) { binding?.dispose(); return; }
    if (!binding) { this.close('offline'); return; }
    this.binding = binding;
    const client = new RemoteDesktopClient(binding.link);
    this.client = client;
    this.state.quality = quality;
    this.deadline(12000);
    try {
      const status = record(await client.status());
      if (this.closed) return;
      const issue = status ? desktopSetup(status) : 'unsupported';
      if (issue) { this.close(issue); return; }
      this.state.phase = 'opening';
      this.publish();
      // The phone shows the computer's own keys. A host that is not told otherwise swaps Ctrl and Command.
      const params: RemoteDesktopOpenParams = { mode: 'control', quality, localCursor: true, mapPrimaryModifier: false };
      if (jpeg) params.codec = 'jpeg';
      const options = binding.options;
      options.bypassPeerBackoff = retry;
      options.onStage = (route: DataLaneRoute, nodeName?: string): void => {
        if (this.closed) return;
        this.state.route = route;
        this.state.nodeName = nodeName ?? '';
        this.publish();
      };
      this.deadline(60000);
      if (!binding.link.features.includes(DATA_LANE_FEATURE)) {
        if (binding.link.route !== 'direct' && binding.link.route !== 'ownRelay') {
          throw new DataLaneFailure('noAddresses', { kind: 'unsupported' }, options.rd ? 'unsupported' : 'unavailable');
        }
        this.legacy = true;
        this.state.route = binding.link.route;
        const opened = record(await client.openLegacy(params));
        if (!opened || typeof opened.viewerId !== 'string' || !opened.viewerId) throw new Error('No viewer');
        if (this.closed) { void client.close(opened.viewerId).catch(() => {}); return; }
        this.id = opened.viewerId;
        this.control({ ...opened, type: 'session.ready' });
        const queued = this.early;
        this.early = [];
        for (const event of queued) this.event(event);
      } else {
        const session = await client.open(options, params, {
          onControl: e => this.control(e), onVideo: packet => this.video(packet),
          language: this.output.language,
          consent: name => this.approve(name),
          onClose: error => {
            if (this.closed) return;
            if (error instanceof DataLaneFailure) this.state.failure = error;
            this.close(this.state.failure ? 'restricted' : 'disconnected');
          },
          decoderQueueDepth: () => this.output.depth(),
          nowUs: () => Math.floor(this.output.nowMs() * 1000), pluginVersion: this.version,
        });
        if (this.closed) { session.close(); return; }
        this.binary = session;
        this.id = session.viewerId;
        // Older hosts can exhaust the encoder window before rd/video opens. Resume clears
        // stale in-flight frames and requests a new picture without extending the deadline.
        this.scheduleStartupRecovery();
        this.ping = setInterval(() => this.send(session.ping(++this.pingId)), 2000);
      }
      if (!this.closed && !this.streaming()) this.deadline(15000);
    } catch (error) {
      if (this.closed) return;
      if (error instanceof DataLaneFailure) {
        this.state.failure = error;
        this.close('restricted');
      } else this.close(error instanceof RemoteDesktopDisabled ? 'enable' : 'disconnected');
    }
  }

  event(e: DesktopEvent): void {
    if (this.closed) return;
    if (e.type === 'remoteDesktop.status') {
      const status = record(e.status);
      if (status) {
        const issue = desktopSetup(status);
        const controller = record(status.activeController);
        if (issue) this.close(issue);
        // Without a controller, the owner shown here has left.
        else if (this.ready && (controller ? controller.viewerId !== this.id : this.state.owner)) {
          this.mode('view', status);
        }
      }
      return;
    }
    if (!this.legacy) return;
    if (!this.id) {
      if (typeof e.data === 'string') this.earlyBytes += e.data.length;
      if (e.data instanceof Uint8Array) this.earlyBytes += e.data.length;
      if (this.early.length >= 32 || this.earlyBytes > 8 * 1024 * 1024) this.close('disconnected');
      else this.early.push(e);
      return;
    }
    if (e.viewerId !== this.id) return;
    if (e.type === 'remoteDesktop.frame') {
      const frame = legacyFrame(e);
      if (!frame) { this.decodeFailed(); return; }
      for (const ack of this.acks.onPacketReceived(frame.seq, Math.floor(this.output.nowMs() * 1000),
        frame.payload.length, this.output.depth())) this.send(this.client!.ack(this.id, ack.seq, ack.recvAtUs, ack.bytes));
      if (frame.displayIndex === this.state.screen) this.video(frame);
    } else if (e.type === 'remoteDesktop.modeChanged') this.control({ ...e, type: 'mode.changed' });
    else if (e.type === 'remoteDesktop.displays') this.control({ ...e, type: 'displays.changed' });
    else if (e.type === 'remoteDesktop.cursor') this.control({ ...e, type: 'cursor.state' });
    else if (e.type === 'remoteDesktop.closed') this.close('disconnected');
    else if (e.type === 'remoteDesktop.stats') this.control({ ...record(e.stats), type: 'session.stats' });
    else if (e.type === 'remoteDesktop.notice') this.control({ ...e, type: 'notice' });
  }

  private mode(mode: RemoteDesktopMode, e: DesktopEvent): void {
    this.revision++;
    const owner = record(e.activeController);
    const operator = record(e.agentOperator);
    this.state.control = mode === 'control' && !this.locked && (!owner || owner.viewerId === this.id);
    this.state.operator = !!operator || owner?.callerKind === 'agent';
    this.state.owner = this.state.control ? '' :
      name(operator?.agentName) || name(owner?.agentName) || name(owner?.deviceName);
    if (!this.state.control) this.keys.clear();
    if (this.legacy) this.client?.legacyMode(this.id, this.state.control ? 'control' : 'view');
    this.publish();
  }

  private control(e: DesktopEvent): void {
    if (this.closed) return;
    const type = e.type;
    if (type === 'session.closed') { this.close('disconnected'); return; }
    if (type === 'session.ready' || type === 'displays.changed') {
      if (!display(e.activeDisplayIndex)) { this.close('disconnected'); return; }
      const screens: number[] = [];
      if (Array.isArray(e.displays)) {
        for (const row of e.displays) {
          const index = record(row)?.index;
          if (display(index) && !screens.includes(index)) screens.push(index);
        }
      }
      if (!screens.includes(e.activeDisplayIndex)) screens.push(e.activeDisplayIndex);
      this.state.screens = screens;
      if (type === 'displays.changed') {
        if (this.selecting !== undefined && e.activeDisplayIndex !== this.selecting && screens.includes(this.selecting)) {
          this.publish();
          return;
        }
        this.displayRevision++;
        if (this.selecting !== undefined || this.state.screen !== e.activeDisplayIndex) {
          if (this.selecting === undefined) this.release();
          this.changeDisplay(e.activeDisplayIndex);
        }
      } else {
        this.state.screen = e.activeDisplayIndex;
        this.id = String(e.viewerId);
        // Packets that never render would leave a blank screen with no deadline.
        if (!this.ready) this.awaitPicture();
        this.ready = true;
        const pending = this.earlyVideo;
        this.earlyVideo = [];
        for (const packet of pending) this.video(packet);
        if (this.closed) return;
      }
    }
    if (type === 'session.ready' || type === 'mode.changed') {
      this.mode(e.mode === 'control' ? 'control' : 'view', e);
      return;
    }
    if (type === 'cursor.state') {
      if (typeof e.x === 'number' && typeof e.y === 'number' && e.x >= 0 && e.x <= 1 && e.y >= 0 && e.y <= 1) {
        this.output.cursor(e.x, e.y, e.visible !== false);
      }
      return;
    }
    if (type === 'session.stats') {
      this.state.fps = count(e.fps);
      this.state.rtt = count(e.rttMs) || this.state.rtt;
      this.state.bitrate = count(e.bitrateBps);
      this.state.dropped = count(e.droppedFrames);
    } else if (type === 'session.pong' && e.id === this.pingId && typeof e.sentAtMs === 'number') {
      this.state.rtt = count(this.output.nowMs() - e.sentAtMs);
    } else if (type === 'notice') {
      this.state.notice = name(e.code);
      if (e.code === 'permission_lost') { this.close('permission'); return; }
    }
    this.publish();
  }

  private streaming(): boolean { return this.state.phase === 'live'; }

  private live(): void {
    clearTimeout(this.timeout);
    this.clearStartupRecovery();
    this.state.phase = 'live';
    this.measuredAt = this.output.nowMs();
    this.publish();
  }

  private video(packet: RemoteDesktopVideoPacket): void {
    if (this.closed) return;
    // Control and video travel on independent streams. Wait for the selected display.
    if (!this.ready) {
      this.earlyBytes += packet.payload.length;
      if (this.earlyVideo.length >= 16 || this.earlyBytes > 8 * 1024 * 1024) this.close('disconnected');
      else this.earlyVideo.push(packet);
      return;
    }
    if (this.selecting !== undefined || packet.displayIndex !== this.state.screen) return;
    this.output.video(packet);
    if (this.closed || packet.kind === 'config') return;
    if (packet.kind === 'key' || packet.kind === 'jpeg') {
      // A decodable picture for the selected display is in the decoder even before presentation.
      this.pictureQueued = true;
      this.clearStartupRecovery();
    }
    const codec = packet.kind === 'jpeg' ? 'JPEG' : 'H.264';
    const changed = this.state.codec !== codec || this.state.cursorIncluded !== packet.cursorIncluded;
    this.state.codec = codec;
    this.state.cursorIncluded = packet.cursorIncluded;
    this.frames++;
    if (this.presentation) return;
    if (this.state.phase !== 'live') {
      this.live();
      return;
    }
    const now = this.output.nowMs();
    if (now - this.measuredAt >= 1000) {
      this.state.fps = Math.round(this.frames * 1000 / (now - this.measuredAt));
      this.frames = 0;
      this.measuredAt = now;
      this.publish();
    } else if (changed) this.publish();
  }

  drained(): void {
    if (this.closed) return;
    this.binary?.decoderDrained();
    if (this.legacy && this.id) {
      for (const ack of this.acks.onDecoderQueueDrained(this.output.depth())) {
        this.send(this.client!.ack(this.id, ack.seq, ack.recvAtUs, ack.bytes));
      }
    }
  }

  decodeFailed(): void {
    if (this.closed) return;
    this.binary?.decodeFailed();
    if (this.legacy && this.id && this.output.nowMs() - this.lastRecovery >= 1000) {
      this.lastRecovery = this.output.nowMs();
      this.send(this.client!.requestKeyframe(this.id));
    }
  }

  private send(work: Promise<unknown>): void {
    void work.catch((): void => { if (!this.closed) this.close('disconnected'); });
  }

  input(event: RemoteDesktopInputEvent): void {
    if (this.closed || this.locked || !this.state.control || this.state.phase !== 'live') return;
    if (this.binary) this.send(this.binary.input(event));
    else if (this.legacy && this.id) {
      this.keys.recordEvent(event);
      this.send(this.client!.input(this.id, event));
    }
  }

  release(): void {
    if (this.closed || !this.state.control) return;
    if (this.binary) this.send(this.binary.releaseAll());
    else if (this.legacy && this.id) {
      const ups = this.keys.releaseAll();
      if (pluginSupportsRemoteDesktopInputReleaseAll(this.version)) this.send(this.client!.releaseAll(this.id));
      else for (const up of ups) this.send(this.client!.input(this.id, up));
    }
  }

  setMode(mode: RemoteDesktopMode, takeOver = false): void {
    if (this.closed || !this.ready) return;
    if (mode === 'view' && this.legacy) this.release();
    this.locked = mode === 'view';
    this.state.control = false;
    this.publish();
    const revision = ++this.revision;
    if (this.binary) this.send(takeOver ? this.binary.takeOver() : this.binary.setMode(mode));
    else if (this.legacy) {
      const result = takeOver ? this.client!.takeOver(this.id) : this.client!.setMode(this.id, mode);
      this.send(result.then(value => {
        if (this.closed || revision !== this.revision) return;
        const reply = record(value);
        this.mode(reply?.mode === 'control' ? 'control' : 'view', reply ?? {});
      }));
    }
  }

  setQuality(quality: RemoteDesktopQuality): void {
    if (this.closed || !this.ready) return;
    this.state.quality = quality;
    this.publish();
    if (this.binary) this.send(this.binary.setQuality(quality));
    else if (this.legacy) this.send(this.client!.setQuality(this.id, quality));
  }

  // A packet is not proof of presentation. Only the new decoder or JPEG surface can resume input.
  private changeDisplay(index: number): void {
    this.selecting = undefined;
    this.state.screen = index;
    this.state.phase = 'opening';
    this.pictureQueued = false;
    this.deadline(15000);
    this.awaitPicture();
    this.scheduleStartupRecovery();
  }

  private awaitPicture(): void {
    const presented = (): void => {
      if (this.closed || this.presentation !== presented) return;
      this.presentation = undefined;
      this.live();
    };
    this.presentation = presented;
    this.output.resetDisplay(presented);
  }

  selectDisplay(index: number): void {
    if (this.closed || !this.ready || !this.streaming() || index === this.state.screen ||
        !this.state.screens.includes(index)) return;
    this.selecting = index;
    this.state.phase = 'opening';
    this.clearStartupRecovery();
    this.deadline(15000);
    this.publish();
    if (this.binary) this.send(this.binary.selectDisplay(index));
    else if (this.legacy) {
      this.release();
      const revision = ++this.displayRevision;
      this.send(this.client!.selectDisplay(this.id, index).then(value => {
        if (this.closed || revision !== this.displayRevision || record(value)?.activeDisplayIndex !== index) return;
        this.changeDisplay(index);
        this.publish();
      }));
    }
  }

  close(reason: DesktopIssue): void {
    if (this.closed) return;
    this.release();
    this.closed = true;
    this.answer(false);
    clearTimeout(this.timeout);
    this.clearStartupRecovery();
    clearInterval(this.ping);
    this.early = [];
    this.earlyVideo = [];
    this.acks.reset();
    this.state.phase = 'stopped';
    this.state.control = false;
    this.state.issue = reason;
    this.binary?.close();
    if (this.id && this.legacy) void this.client?.close(this.id).catch(() => {});
    this.binding?.dispose();
    this.publish();
  }
}
