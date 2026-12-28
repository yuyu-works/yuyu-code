import {
  sameRdNode, ViewerTrace, RemoteDesktopPrivacy, RemoteDesktopClipboardShare, DataLaneForbidden, LaneRequestError, REMOTE_DESKTOP_REPLACES,
  DATA_LANE_FEATURE, DataLaneFailure, RemoteDesktopClient, RemoteDesktopDisabled, RemoteDesktopKeyTracker,
  RemoteDesktopReceiveAckScheduler, REMOTE_DESKTOP_CLICKS_CAPABILITY, REMOTE_DESKTOP_MAX_VIDEO_PAYLOAD_BYTES,
  decodeBase64, pluginSupportsRemoteDesktopInputReleaseAll,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  ViewerNetwork, DataLaneRoute, RdNode, RdSwitch, DesktopEnd, DesktopConnection, DesktopEvent, RemoteDesktopBinarySession, RemoteDesktopInputEvent,
  RemoteDesktopMode, RemoteDesktopMouseButton, RemoteDesktopOpenParams, RemoteDesktopQuality, RemoteDesktopVideoPacket,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { RemoteDesktopPasteQueue } from './RemoteDesktopPasteQueue';
import { toolbarMacro, toolbarText } from './RemoteDesktopToolbarInput';

// All times come from the same monotonic clock, including replies to earlier heartbeats.
export class RemoteDesktopLatency {
  shownMs?: number;
  smoothedMs?: number;
  poor = false;
  private readonly pending = new Map<number, number>();
  private slow = 0;
  private calmSince?: number;

  sent(id: number, now: number): void {
    this.pending.set(id, now);
    this.look(now);
  }

  answered(id: number, now: number): void {
    const sent = this.pending.get(id);
    if (sent === undefined) return;
    this.pending.forEach((_, key) => { if (key <= id) this.pending.delete(key); });
    const delay = Math.max(0, now - sent);
    this.shownMs = delay;
    this.smoothedMs = this.smoothedMs === undefined ? delay : this.smoothedMs * 0.7 + delay * 0.3;
    this.slow = this.smoothedMs > 200 ? this.slow + 1 : 0;
    this.look(now);
  }

  look(now: number): void {
    // Some older computers never answer these pings.
    if (this.smoothedMs === undefined) return;
    let oldest = now;
    this.pending.forEach(sent => { oldest = Math.min(oldest, sent); });
    // Silence can trigger a warning, but only a reply measures a round trip.
    const waited = now - oldest;
    if (this.smoothedMs > 200 || waited > 200) {
      this.calmSince = undefined;
      if (this.slow >= 3 || waited >= 4000) this.poor = true;
    } else {
      if (this.calmSince === undefined) this.calmSince = now;
      if (now - this.calmSince >= 5000) this.poor = false;
    }
  }
}

export type DesktopIssue = 'offline' | 'unsupported' | 'install' | 'enable' | 'permission' | 'restricted' |
  'owner' | 'disconnected' | 'timeout' | 'resolution' | 'paused';
export type DesktopPhase = 'checking' | 'opening' | 'live' | 'stopped';

export class DesktopViewState {
  phase: DesktopPhase = 'checking';
  issue: DesktopIssue = 'offline';
  /** The connection failed, and neither side chose to end the desktop. */
  lost = false;
  cut = false;
  askingHost = false;
  stoppedPlugin = false;
  /** The computer has said whether it can share its desktop. */
  answered = false;
  route?: DataLaneRoute;
  failure?: DataLaneFailure;
  control = false;
  screenLocked = false;
  owner = '';
  nodeName = '';
  previousNode?: RdNode;
  approval = '';
  operator = false;
  screens: number[] = [];
  screen = 0;
  /** How wide that screen is in its own points, or 0 if the computer did not say. */
  screenWidth = 0;
  quality: RemoteDesktopQuality = 'auto';
  rtt = 0;
  poor = false;
  fps = 0;
  bitrate = 0;
  dropped = 0;
  codec = '';
  notice = '';
  privacy = new RemoteDesktopPrivacy();
  cursorIncluded = false;
  /** The computer takes which click in a row one is, so that none has to wait for the next. */
  countsClicks = false;
}

interface DesktopNodeChange {
  target: RdSwitch;
  previous: RdNode;
  save: () => void;
  sameSession: () => boolean;
}

/** What the user chose on a desktop, for the one that replaces it. */
export class DesktopChoices {
  privacy = new RemoteDesktopPrivacy();
  privacyHost = '';
  quality: RemoteDesktopQuality = 'auto';
  jpeg = false;
  viewOnly = false;
  screen?: number;
  /** The desktop that was in control when its connection failed. */
  lostId = '';
  replaces?: string;
  lastRoute?: DataLaneRoute;
  node?: RdNode;
  change?: DesktopNodeChange;
  declined = false;
  allowed?: () => boolean;
  reopen?: () => void;

  openedByUser(): void {
    this.privacy = this.privacy.end();
    this.privacyHost = '';
    this.lostId = '';
    this.replaces = undefined;
    this.lastRoute = undefined;
    this.node = undefined;
    this.change = undefined;
    this.declined = false;
    this.allowed = undefined;
  }
}

export interface DesktopPaste {
  text: string;
  shareable: boolean;
}

export type DesktopPasteReader = (active: () => boolean) => Promise<DesktopPaste | undefined>;
export type DesktopClipboardNotice = 'tooLong' | 'writeFailed' | 'readFailed';

export interface DesktopOutput {
  writeClipboard(text: string): Promise<void>;
  clipboardNotice(notice: DesktopClipboardNotice): void;
  network?: ViewerNetwork;
  log?: (line: string) => void;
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

// Computers give the width in pixels, of which a Mac can have two for each point. What no screen can be is unknown.
function pointsWide(row: DesktopEvent | undefined): number {
  const pixels = row?.width;
  const scale = row?.scaleFactor;
  if (typeof pixels !== 'number') return 0;
  const points = pixels / (typeof scale === 'number' && scale > 0 ? scale : 1);
  return points >= 100 && points <= 32768 ? points : 0;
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
  private readonly buttons = new Set<RemoteDesktopMouseButton>();
  private readonly acks = new RemoteDesktopReceiveAckScheduler();
  private readonly output: DesktopOutput;
  private readonly version?: string;
  private choices = new DesktopChoices();
  private change?: DesktopNodeChange;
  private binding?: DesktopConnection;
  private trace?: ViewerTrace;
  private client?: RemoteDesktopClient;
  private binary?: RemoteDesktopBinarySession;
  private readonly clipboard = new RemoteDesktopClipboardShare();
  private sharesClipboard = false;
  private clipboardRevision = 0;
  private waitingText?: string;
  private writing = false;
  private pasting?: RemoteDesktopPasteQueue;
  private legacy = false;
  private modern = false;
  private replacing = false;
  private reclaim = false;
  private id = '';
  private ready = false;
  private locked = false;
  private closed = false;
  private revision = 0;
  private displayRevision = 0;
  private startupRecoveryRevision = 0;
  private selecting?: number;
  private readonly widths = new Map<number, number>();
  private presentation?: () => void;
  private pictureQueued = false;
  private early: DesktopEvent[] = [];
  private earlyVideo: RemoteDesktopVideoPacket[] = [];
  private earlyBytes = 0;
  private awaiting?: (accepted: boolean) => void;
  private timeout?: ReturnType<typeof setTimeout>;
  private privacyTimer?: ReturnType<typeof setTimeout>;
  private startupRecovery?: ReturnType<typeof setTimeout>;
  private ping?: ReturnType<typeof setInterval>;
  private pingId = 0;
  private readonly latency = new RemoteDesktopLatency();
  private lastRecovery = -Infinity;
  private frames = 0;
  private measuredAt = 0;
  private localFps = 0;
  private hostFps = 0;
  private hostFpsUntil = 0;
  private fpsRefresh?: ReturnType<typeof setTimeout>;

  constructor(output: DesktopOutput, pluginVersion?: string) {
    this.output = output;
    this.version = pluginVersion;
  }

  private publish(): void {
    this.state.screenWidth = this.widths.get(this.state.screen) ?? 0;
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

  answer(accepted: boolean, withdrawn = false): void {
    const respond = this.awaiting;
    if (!respond) return;
    this.awaiting = undefined;
    if (!accepted && !withdrawn && !this.closed) this.choices.declined = true;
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

  async start(binding: DesktopConnection | undefined, choices: DesktopChoices, retry: boolean): Promise<void> {
    if (this.closed || this.binding) { binding?.dispose(); return; }
    if (this.output.log) {
      this.trace = new ViewerTrace(retry, this.output.network ?? 'unknown', this.output.nowMs, this.output.log);
    }
    this.choices = choices;
    if (retry && (!binding || binding.link.hostId === choices.privacyHost)) {
      this.state.privacy = choices.privacy;
    }
    if (binding) choices.privacyHost = binding.link.hostId;
    this.change = choices.change;
    choices.change = undefined;
    if (!binding) { this.close('offline'); return; }
    this.binding = binding;
    if (this.change && !this.change.sameSession()) { this.close('disconnected'); return; }
    const client = new RemoteDesktopClient(binding.link);
    this.client = client;
    this.modern = binding.link.features.includes(REMOTE_DESKTOP_REPLACES);
    this.replacing = this.modern && !!choices.replaces;
    this.state.screen = choices.screen ?? 0;
    this.state.quality = choices.quality;
    this.locked = choices.viewOnly;
    this.deadline(12000);
    try {
      const status = record(await client.status());
      if (this.closed) return;
      this.trace?.mark('status');
      this.state.answered = true;
      const issue = status ? desktopSetup(status) : 'unsupported';
      if (issue) { this.close(issue); return; }
      this.state.phase = 'opening';
      this.publish();
      // The phone shows the computer's own keys. A host that is not told otherwise swaps Ctrl and Command.
      const params: RemoteDesktopOpenParams = {
        mode: choices.viewOnly ? 'view' : 'control', quality: choices.quality, localCursor: true, mapPrimaryModifier: false,
      };
      if (this.replacing) params.replaces = choices.replaces;
      if (choices.jpeg) params.codec = 'jpeg';
      if (choices.screen !== undefined) params.displayIndex = choices.screen;
      const options = binding.options;
      options.bypassPeerBackoff = retry;
      options.now = () => this.output.nowMs();
      options.lastRoute = choices.lastRoute;
      options.trace = this.trace;
      if (choices.declined) options.rd = undefined;
      options.onStage = (route: DataLaneRoute, nodeName?: string): void => {
        if (this.closed) return;
        this.state.route = route;
        this.state.nodeName = nodeName ?? '';
        this.publish();
      };
      this.deadline(60000);
      if (!binding.link.features.includes(DATA_LANE_FEATURE)) {
        if (this.change) throw new DataLaneFailure(undefined, undefined, 'unsupported');
        if (binding.link.route !== 'direct' && binding.link.route !== 'ownRelay') {
          throw new DataLaneFailure('noAddresses', { kind: 'unsupported' }, options.rd ? 'unsupported' : 'unavailable');
        }
        this.trace?.mark('legacy');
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
        if (this.change && !this.change.sameSession()) { this.close('disconnected'); return; }
        const session = await client.open(options, params, {
          onControl: e => this.control(e), onVideo: packet => this.video(packet),
          language: this.output.language, trace: this.trace,
          consent: name => this.approve(name),
          withdraw: () => this.answer(false, true),
          preferred: choices.node, switchTo: this.change?.target,
          attaching: (id, replacing) => {
            if (this.closed) return;
            this.replacing = replacing;
            choices.replaces = choices.replaces ?? id;
          },
          canReclaim: ready => this.canReclaim(ready),
          keepViewOnly: () => {
            if (this.closed) return;
            this.locked = true;
            choices.viewOnly = true;
            choices.lostId = '';
          },
          onClose: (error, hasLine) => { void this.ended(error, hasLine, true); },
          decoderQueueDepth: () => this.output.depth(),
          nowUs: () => Math.floor(this.output.nowMs() * 1000), pluginVersion: this.version,
        });
        if (this.closed) { session.close(); return; }
        this.binary = session;
        this.id = session.viewerId;
        choices.replaces = this.id;
        if (this.ready && !this.presentation) {
          this.live();
          if (this.closed) return;
        }
        if (this.reclaim) this.setMode('control', true);
        // Older hosts can exhaust the encoder window before rd/video opens. Resume clears
        // stale in-flight frames and requests a new picture without extending the deadline.
        this.scheduleStartupRecovery();
        let sending = true;
        const heartbeat = (): void => {
          if (this.closed || session.closed) return;
          const now = this.output.nowMs();
          if (sending) {
            this.latency.sent(++this.pingId, now);
            this.send(session.ping(this.pingId));
          } else this.latency.look(now);
          sending = !sending;
          const fpsChanged = this.updateFps(now);
          if (this.updateLatency() || fpsChanged) this.publish();
        };
        heartbeat();
        this.ping = setInterval(heartbeat, 1000);
      }
      if (!this.closed && !this.streaming()) this.deadline(15000);
    } catch (error) {
      await this.ended(error instanceof Error ? error : undefined);
    }
  }

  private goodbye(reason: unknown): void {
    this.state.stoppedPlugin = reason === 'plugin_stopped';
    this.close(reason === 'host_disconnected' ? 'owner' : 'disconnected');
  }

  private async ended(error?: Error, hasLine = false, attached = false): Promise<void> {
    if (this.closed || this.state.askingHost) return;
    if (error instanceof RemoteDesktopDisabled) { this.close('enable'); return; }
    if (error instanceof DataLaneForbidden) {
      this.trace?.finish('forbidden', this.state.route);
      this.close('disconnected');
      return;
    }
    if (error instanceof LaneRequestError) {
      if (error.code === 'forbidden' && error.dataReason === 'rd_owner_disconnected') {
        this.close('owner');
        return;
      }
      if (/^Closed: \w+$/.test(error.message)) { this.goodbye(error.message.slice(8)); return; }
      if (error.code === 'forbidden' || (!this.ready && error.code !== 'timeout')) {
        this.trace?.finish(error.code, this.state.route);
        this.close('disconnected');
        return;
      }
    }
    let left = false;
    if (error instanceof DataLaneFailure) {
      left = error.nodeEnd === 'left';
      if (error.nodeEnd) hasLine = false;
      if (!attached || (!left && error.nodeEnd !== 'lost' && error.relay !== 'node-failed') ||
        error.nodeEnd === 'refused') {
        this.state.failure = this.choices.declined && (error.relay === 'unavailable' || error.relay === 'failed')
          ? new DataLaneFailure(error.direct, error.peer, 'declined') : error;
        this.close('restricted');
        return;
      }
    }
    const answers = this.binding?.link.hostAnswers;
    if (!this.modern && answers && (left || hasLine)) {
      if (this.state.control && !this.choices.viewOnly) this.choices.lostId = this.id;
      this.cancelPaste();
      this.resetClipboard();
      this.state.askingHost = true;
      clearTimeout(this.privacyTimer);
      this.state.privacy = this.state.privacy.reconnecting();
      this.state.control = false;
      clearInterval(this.ping);
      clearTimeout(this.timeout);
      this.clearStartupRecovery();
      this.publish();
      const alive = await answers().catch(() => false);
      this.state.askingHost = false;
      if (this.closed) return;
      if (alive) { this.close('disconnected'); return; }
    }
    this.lose();
  }

  disconnected(why: DesktopEnd): void {
    if (why === 'cut') {
      this.state.cut = true;
      this.lose();
    } else this.close(why === 'background' ? 'paused' : 'disconnected');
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
    else if (e.type === 'remoteDesktop.closed') this.goodbye(e.reason);
    else if (e.type === 'remoteDesktop.stats') this.control({ ...record(e.stats), type: 'session.stats' });
    else if (e.type === 'remoteDesktop.notice') this.control({ ...e, type: 'notice' });
  }

  // An old host can still see our lost viewer in control while its replacement opens.
  private canReclaim(e: DesktopEvent): boolean {
    return e.type === 'session.ready' && e.mode === 'view' && !this.locked && !this.replacing &&
      !!this.choices.lostId && record(e.activeController)?.viewerId === this.choices.lostId;
  }

  private mode(mode: RemoteDesktopMode, e: DesktopEvent): void {
    this.revision++;
    const owner = record(e.activeController);
    const operator = record(e.agentOperator);
    this.state.control = mode === 'control' && !this.locked && (!owner || owner.viewerId === this.id);
    this.state.operator = !!operator || owner?.callerKind === 'agent';
    this.state.owner = this.state.control ? '' :
      name(operator?.agentName) || name(owner?.agentName) || name(owner?.deviceName);
    if (!this.state.control) {
      this.keys.clear();
      this.buttons.clear();
      this.cancelPaste();
      this.resetClipboard();
    }
    const reclaim = this.canReclaim(e);
    this.choices.lostId = '';
    if (!reclaim) this.choices.viewOnly = !this.state.control;
    if (this.legacy) this.client?.legacyMode(this.id, this.state.control ? 'control' : 'view');
    this.publish();
    this.reclaim = reclaim && !this.legacy && !this.binary;
    if (reclaim && !this.reclaim) this.setMode('control', true);
  }

  private control(e: DesktopEvent): void {
    if (this.closed) return;
    const type = e.type;
    if (type === 'session.closed') { this.goodbye(e.reason); return; }
    if (type === 'session.ready' || type === 'displays.changed') {
      if (!display(e.activeDisplayIndex)) { this.close('disconnected'); return; }
      const screens: number[] = [];
      if (Array.isArray(e.displays)) {
        this.widths.clear();
        for (const item of e.displays) {
          const row = record(item);
          const index = row?.index;
          if (!display(index) || screens.includes(index)) continue;
          screens.push(index);
          this.widths.set(index, pointsWide(row));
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
        this.cancelPaste();
        this.resetClipboard();
        this.sharesClipboard = !this.legacy && e.clipboard === true;
        clearTimeout(this.privacyTimer);
        this.state.privacy = this.state.privacy.ready(!this.legacy && Array.isArray(e.capabilities) &&
          e.capabilities.includes('privacy.screen'));
        // Older computers leave the list out, and one whose plugin changed names what the new one takes.
        this.state.countsClicks = Array.isArray(e.capabilities) &&
          e.capabilities.includes(REMOTE_DESKTOP_CLICKS_CAPABILITY);
        // Packets that never render would leave a blank screen with no deadline.
        if (!this.ready) this.awaitPicture();
        if (!this.ready) this.trace?.mark('ready');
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
    if (type === 'clipboard' || type === 'clipboard.long') {
      if (!this.sharesClipboard || this.state.screenLocked || !this.state.control || this.locked ||
        (e.viewerId !== undefined && e.viewerId !== this.id)) return;
      if (type === 'clipboard.long') {
        this.resetClipboard();
        this.output.clipboardNotice('tooLong');
      } else {
        const text = this.clipboard.receive(e);
        if (e.part === 0) this.clipboardRevision++;
        if (text !== undefined) void this.writeClipboard(text);
      }
      return;
    }
    if (type === 'cursor.state') {
      if (typeof e.x === 'number' && typeof e.y === 'number' && e.x >= 0 && e.x <= 1 && e.y >= 0 && e.y <= 1) {
        this.output.cursor(e.x, e.y, e.visible !== false);
      }
      return;
    }
    if ((type === 'session.stats' || type === 'session.pong') &&
        e.viewerId !== undefined && e.viewerId !== this.id) return;
    if (type === 'session.stats') {
      const now = this.output.nowMs();
      this.hostFps = count(e.fps);
      // The host normally reports once a second. Allow one missed report.
      this.hostFpsUntil = now + 2000;
      this.updateFps(now);
      if (this.latency.shownMs === undefined) this.state.rtt = count(e.rttMs) || this.state.rtt;
      this.state.bitrate = count(e.bitrateBps);
      this.state.dropped = count(e.droppedFrames);
    } else if (type === 'session.pong' && typeof e.id === 'number') {
      this.latency.answered(e.id, this.output.nowMs());
      this.updateLatency();
    } else if (type === 'privacy.changed') {
      clearTimeout(this.privacyTimer);
      const state = e.state === 'on' || e.state === 'failed' ? e.state : 'off';
      this.state.privacy = this.state.privacy.changed(state, e.removable === true);
    } else if (type === 'notice') {
      if (e.code === 'privacy_covered' || e.code === 'privacy_uncovered') return;
      this.state.notice = name(e.code);
      if (e.code === 'screen_locked' && !this.state.screenLocked) {
        this.state.screenLocked = true;
        this.cancelPaste();
        this.resetClipboard();
      } else if (e.code === 'screen_unlocked') this.state.screenLocked = false;
      if (e.code === 'permission_lost') { this.close('permission'); return; }
    }
    this.publish();
  }

  private updateLatency(): boolean {
    const shown = this.latency.shownMs;
    if (shown === undefined) return false;
    const rtt = Math.max(1, Math.round(shown));
    if (this.state.rtt === rtt && this.state.poor === this.latency.poor) return false;
    this.state.rtt = rtt;
    this.state.poor = this.latency.poor;
    return true;
  }

  private updateFps(now: number): boolean {
    const elapsed = now - this.measuredAt;
    if (this.streaming() && elapsed >= 500) {
      this.localFps = Math.round(this.frames * 1000 / elapsed);
      this.frames = 0;
      this.measuredAt = now;
    }
    const hostCurrent = this.hostFps > 0 && now < this.hostFpsUntil;
    const fps = hostCurrent ? this.hostFps : this.localFps;
    // Legacy sessions have no binary heartbeat to sample idle video or expire a host report.
    if (this.legacy && this.fpsRefresh === undefined && (fps > 0 || this.frames > 0)) {
      const delay = hostCurrent ? Math.min(1000, this.hostFpsUntil - now) : 1000;
      this.fpsRefresh = setTimeout(() => {
        this.fpsRefresh = undefined;
        if (!this.closed && this.updateFps(this.output.nowMs())) this.publish();
      }, delay);
    }
    if (this.state.fps === fps) return false;
    this.state.fps = fps;
    return true;
  }

  private streaming(): boolean { return this.state.phase === 'live'; }

  allowsNodes(): boolean {
    const rd = this.binding?.options.rd;
    return !!rd && !rd.check() && !this.closed && !this.state.askingHost;
  }

  switchNode(target: RdSwitch, save: () => void, sameSession: () => boolean): boolean {
    const previous = this.state.previousNode ?? this.choices.node;
    if (!previous || this.change || this.choices.change) return false;
    if (this.closed) {
      if (!this.state.previousNode || !sameRdNode(previous, target.node)) return false;
    } else {
      if (!this.streaming() || this.state.route !== 'rdRelay') return false;
      this.choices.screen = this.state.screen;
      if (this.state.control) this.choices.lostId = this.id;
    }
    this.choices.change = { target, previous, save, sameSession };
    this.choices.declined = false;
    return true;
  }

  private live(): void {
    // Presentation may arrive while the binary session is still returning from open().
    if (!this.legacy && !this.binary) return;
    const node = this.binary?.node;
    if (this.change && (!node || !sameRdNode(this.change.target.node, node) || !this.binding?.allowed())) {
      this.close('disconnected');
      return;
    }
    clearTimeout(this.timeout);
    this.clearStartupRecovery();
    this.trace?.finish('picture', this.state.route);
    this.trace = undefined;
    this.state.phase = 'live';
    this.choices.lastRoute = this.state.route;
    this.choices.node = node;
    this.choices.allowed = this.binding?.allowed;
    const change = this.change;
    this.change = undefined;
    change?.save();
    const now = this.output.nowMs();
    if (this.frames === 0) this.measuredAt = now;
    this.updateFps(now);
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
      if (!this.pictureQueued) this.trace?.mark('frame');
      this.pictureQueued = true;
      this.clearStartupRecovery();
    }
    const codec = packet.kind === 'jpeg' ? 'JPEG' : 'H.264';
    const changed = this.state.codec !== codec || this.state.cursorIncluded !== packet.cursorIncluded;
    this.state.codec = codec;
    this.state.cursorIncluded = packet.cursorIncluded;
    const now = this.output.nowMs();
    if (!this.streaming() && this.frames === 0) this.measuredAt = now;
    this.frames++;
    if (this.presentation) return;
    if (this.state.phase !== 'live') {
      this.live();
      return;
    }
    if (this.updateFps(now) || changed) this.publish();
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
    void work.catch((): void => { if (!this.state.askingHost) this.lose(); });
  }

  private cancelPaste(): void {
    this.pasting?.clear();
    this.pasting = undefined;
  }

  private resetClipboard(): void {
    this.clipboard.reset();
    this.clipboardRevision++;
    this.waitingText = undefined;
  }

  // The system cannot cancel a write. Keep only the newest text waiting behind it.
  private async writeClipboard(text: string): Promise<void> {
    this.waitingText = text;
    if (this.writing) return;
    this.writing = true;
    while (this.waitingText) {
      const next: string = this.waitingText;
      this.waitingText = undefined;
      const revision = this.clipboardRevision;
      try {
        await this.output.writeClipboard(next);
        if (revision === this.clipboardRevision) this.clipboard.took(next);
      } catch {
        if (revision === this.clipboardRevision) this.output.clipboardNotice('writeFailed');
      }
    }
    this.writing = false;
  }

  private canInput(): boolean {
    return !this.closed && !this.locked && this.state.control && this.streaming();
  }

  // Start the read in the button tap, even if another paste still has parts to send.
  paste(platform: string, read: DesktopPasteReader): void {
    if (!this.canInput()) return;
    const queue = this.pasting ?? new RemoteDesktopPasteQueue();
    // An unlock during the system read must not put a login paste on the computer's clipboard.
    const share = this.sharesClipboard && !this.state.screenLocked;
    queue.paste(platform, share, read, () => this.output.clipboardNotice('readFailed'));
    if (this.pasting) return;
    this.pasting = queue;
    this.send(this.drainPaste(queue));
  }

  private async drainPaste(queue: RemoteDesktopPasteQueue): Promise<void> {
    const current = (): boolean => this.pasting === queue && this.canInput();
    try {
      while (current()) {
        const next = queue.next();
        if (!next) break;
        if (next.kind !== 'paste') {
          await this.writeInput(next);
          continue;
        }
        const data = await next.held;
        if (data && current()) await this.sendPaste(next.platform, data, current);
      }
    } finally {
      if (this.pasting === queue) this.cancelPaste();
    }
  }

  private async sendPaste(platform: string, data: DesktopPaste, current: () => boolean): Promise<void> {
    const session = this.binary;
    const paste = this.clipboard.paste(data.text, !!session && data.shareable);
    if (paste === 'long') {
      this.output.clipboardNotice('tooLong');
    } else if (paste === 'shortcut') {
      await this.writeInput(toolbarMacro(platform, 'KeyV'));
    } else if (paste === 'type') {
      for (const event of toolbarText(data.text)) {
        if (!current()) return;
        await this.writeInput(event);
      }
    } else if (session) {
      this.resetClipboard();
      const revision = this.clipboardRevision;
      for (const part of paste) {
        if (!current()) return;
        await session.clipboard(part);
      }
      if (current() && revision === this.clipboardRevision) this.clipboard.took(data.text);
    }
  }

  // Keep reviewed text out of the fire-and-forget queue. A busy paste or an
  // uncertain write must leave the decision to retry with the user.
  async sendLiteralText(text: string, current: () => boolean): Promise<boolean> {
    const events = toolbarText(text);
    const display = this.displayRevision;
    const mode = this.revision;
    const ready = (): boolean => this.canInput() && !this.pasting && !this.state.screenLocked &&
      display === this.displayRevision && mode === this.revision && !!this.binding?.allowed() && current();
    try {
      for (const event of events) {
        if (!ready() || !await this.writeInput(event)) return false;
      }
      return events.length > 0 && ready();
    } catch {
      return false;
    }
  }

  input(event: RemoteDesktopInputEvent): void {
    if (!this.canInput()) return;
    // Release a hold already sent even while the pasteboard is still being read.
    if ((event.kind === 'key' || event.kind === 'mouseButton') && event.action === 'up') {
      const held = event.kind === 'key' ? (this.binary?.keys ?? this.keys).has(event.code) : this.buttons.has(event.button);
      if (held) this.send(this.writeInput(event));
      // A key repeat can also have a down waiting behind the paste.
      this.pasting?.input(event);
    } else if (this.pasting) this.pasting.input(event);
    else this.send(this.writeInput(event));
  }

  private async writeInput(event: RemoteDesktopInputEvent): Promise<boolean> {
    if (event.kind === 'mouseButton') {
      if (event.action === 'down') this.buttons.add(event.button);
      if (event.action === 'up') this.buttons.delete(event.button);
    }
    if (this.binary) {
      await this.binary.input(event);
      return true;
    }
    if (this.legacy && this.id && this.client) {
      this.keys.recordEvent(event);
      return record(await this.client.input(this.id, event))?.ok === true;
    }
    return false;
  }

  // On older plugins the key tracker can only synthesize keyboard releases.
  private releaseButtons(): void {
    if (this.state.control && !pluginSupportsRemoteDesktopInputReleaseAll(this.version)) {
      for (const button of this.buttons) this.send(this.writeInput({ kind: 'mouseButton', button, action: 'up' }));
    }
    this.buttons.clear();
  }

  release(): void {
    this.pasting?.release();
    if (this.closed || !this.state.control) return;
    this.releaseButtons();
    if (this.binary) this.send(this.binary.releaseAll());
    else if (this.legacy && this.id) {
      const ups = this.keys.releaseAll();
      if (pluginSupportsRemoteDesktopInputReleaseAll(this.version)) this.send(this.client!.releaseAll(this.id));
      else for (const up of ups) this.send(this.client!.input(this.id, up));
    }
  }

  togglePrivacy(): void {
    if (this.closed || !this.binary) return;
    const next = this.state.privacy.press();
    if (!next) return;
    this.state.privacy = next;
    this.privacyTimer = setTimeout((): void => {
      if (this.closed || this.state.privacy !== next) return;
      this.state.privacy = next.timeout();
      this.publish();
    }, 5000);
    this.send(this.binary.setPrivacy(next.selected));
    this.publish();
  }

  setMode(mode: RemoteDesktopMode, takeOver = false): void {
    if (this.closed || !this.ready) return;
    if (mode === 'view') {
      if (this.legacy) this.release();
      else this.releaseButtons();
    }
    this.cancelPaste();
    this.resetClipboard();
    this.locked = mode === 'view';
    this.choices.viewOnly = this.locked;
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
    this.choices.quality = quality;
    this.state.quality = quality;
    this.publish();
    if (this.binary) this.send(this.binary.setQuality(quality));
    else if (this.legacy) this.send(this.client!.setQuality(this.id, quality));
  }

  // A packet is not proof of presentation. Only the new decoder or JPEG surface can resume input.
  private changeDisplay(index: number): void {
    this.cancelPaste();
    this.selecting = undefined;
    this.choices.screen = index;
    this.state.screen = index;
    this.frames = 0;
    this.localFps = 0;
    this.hostFps = 0;
    this.state.fps = 0;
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
    this.cancelPaste();
    if (this.binary) this.releaseButtons();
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

  /** The connection failed under the desktop. */
  lose(): void {
    if (this.closed) return;
    if (this.state.control && !this.choices.viewOnly) this.choices.lostId = this.id;
    this.state.lost = true;
    this.close('disconnected');
  }

  close(reason: DesktopIssue): void {
    if (this.closed) return;
    this.cancelPaste();
    this.release();
    this.closed = true;
    this.resetClipboard();
    this.sharesClipboard = false;
    this.state.askingHost = false;
    this.answer(false);
    clearTimeout(this.timeout);
    this.clearStartupRecovery();
    clearInterval(this.ping);
    clearTimeout(this.fpsRefresh);
    this.fpsRefresh = undefined;
    this.early = [];
    this.earlyVideo = [];
    this.acks.reset();
    this.state.phase = 'stopped';
    this.state.previousNode = this.change?.previous;
    this.change = undefined;
    this.state.control = false;
    this.trace?.finish(this.state.failure?.relay ?? reason, this.state.route);
    this.trace = undefined;
    this.state.issue = reason;
    clearTimeout(this.privacyTimer);
    this.state.privacy = reason === 'paused' || ending(this.state) !== 'over' ?
      this.state.privacy.reconnecting() : this.state.privacy.end();
    this.choices.privacy = this.state.privacy;
    this.binary?.close();
    if (this.id && this.legacy) void this.client?.close(this.id).catch(() => {});
    this.binding?.dispose();
    this.publish();
  }
}

const REOPEN_CHECK_MS = 1500;
const WAITS = [0, 1000, 2000, 4000, 8000, 10000];

type Ending = 'lost' | 'cut' | 'full' | 'missed' | 'stopped' | 'over';

function ending(state: DesktopViewState): Ending {
  if (state.previousNode) return 'over';
  if (state.stoppedPlugin) return 'stopped';
  if (state.cut || state.issue === 'offline') return 'cut';
  if (state.lost) return 'lost';
  if (state.issue === 'timeout') return 'missed';
  if (state.issue !== 'restricted') return 'over';
  if (state.failure?.nodeSkipped) return 'missed';
  if (state.failure?.nodeEnd === 'refused' && state.failure.relay !== 'account-limit') return 'over';
  switch (state.failure?.relay) {
    case 'account-limit': return 'full';
    case 'busy': case 'declined': case 'approval-timeout': case 'host-signed-out': case 'signed-out':
    case 'forbidden': case 'host-policy': case 'policy': case 'unsupported': return 'over';
    default: return 'missed';
  }
}

export class DesktopReconnect {
  private readonly reachable: () => boolean;
  private readonly reopen: () => void;
  private readonly changed: (active: boolean) => void;
  private readonly nowMs: () => number;
  private timer?: ReturnType<typeof setTimeout>;
  private shownAt?: number;
  private hadPicture = false;
  private tries = 0;
  private fullUntil = 0;
  private active = false;

  constructor(reachable: () => boolean, reopen: () => void, changed: (active: boolean) => void, nowMs: () => number) {
    this.reachable = reachable;
    this.reopen = reopen;
    this.changed = changed;
    this.nowMs = nowMs;
  }

  get isActive(): boolean { return this.active; }

  pictureCame(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.hadPicture = true;
    this.shownAt = this.nowMs();
    this.fullUntil = 0;
    this.active = false;
    this.changed(false);
  }

  stopped(state: DesktopViewState, streamed: boolean): boolean {
    const now = this.nowMs();
    if (this.shownAt !== undefined && now - this.shownAt >= 30000) this.tries = 0;
    this.shownAt = undefined;
    this.hadPicture = this.hadPicture || streamed;
    const why = ending(state);
    if (why === 'over' || (why === 'stopped' && !this.hadPicture) ||
      ((why === 'missed' || why === 'full') && (!this.hadPicture || streamed))) {
      this.stop();
      return false;
    }
    this.active = true;
    this.changed(true);
    if (why === 'full') {
      this.fullUntil = now + 5000;
      this.wait(5000);
    } else if (why === 'cut') this.wait(REOPEN_CHECK_MS);
    else this.tryAgain();
    return true;
  }

  sessionConnected(): void {
    if (this.timer !== undefined && this.nowMs() >= this.fullUntil) this.wait(0);
  }

  networkChanged(): void {
    if (!this.active) return;
    this.tries = 0;
    this.fullUntil = 0;
    this.tryAgain();
  }

  resume(): void {
    this.shownAt = undefined;
    this.hadPicture = true;
    this.active = true;
    this.changed(true);
    this.networkChanged();
  }

  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.active = false;
    this.shownAt = undefined;
    this.hadPicture = false;
    this.tries = 0;
    this.fullUntil = 0;
    this.changed(false);
  }

  private tryAgain(): void {
    this.wait(WAITS[Math.min(this.tries++, WAITS.length - 1)]);
  }

  private wait(ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout((): void => {
      this.timer = undefined;
      if (!this.active) return;
      if (this.reachable()) this.reopen();
      else if (this.active) this.wait(REOPEN_CHECK_MS);
    }, ms);
  }
}
