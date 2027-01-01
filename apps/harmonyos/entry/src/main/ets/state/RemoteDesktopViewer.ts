import {
  sameRdNode, ViewerTrace, RemoteDesktopPrivacy, RemoteDesktopClipboardShare, DataLaneForbidden, LaneRequestError, REMOTE_DESKTOP_REPLACES,
  DATA_LANE_FEATURE, DataLaneFailure, RemoteDesktopClient, RemoteDesktopDisabled, RemoteDesktopKeyTracker,
  RemoteDesktopReceiveAckScheduler, REMOTE_DESKTOP_CLICKS_CAPABILITY, REMOTE_DESKTOP_MAX_VIDEO_PAYLOAD_BYTES,
  decodeBase64, pluginSupportsRemoteDesktopInputReleaseAll, RemoteDesktopDisplayTarget,
  REMOTE_DESKTOP_CURSOR_IMAGE_CAPABILITY, parseRemoteDesktopCursorImage, parseRemoteDesktopCursorState, parseRemoteDesktopMuteStatus,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  DesktopMediaOptions, ViewerNetwork, DataLaneRoute, RdNode, RdSwitch, DesktopEnd, DesktopConnection, DesktopEvent, RemoteDesktopBinarySession, RemoteDesktopInputEvent,
  RemoteDesktopMode, RemoteDesktopMouseButton, RemoteDesktopOpenParams, RemoteDesktopQuality, RemoteDesktopVideoPacket,
  RemoteDesktopCursorImage,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { RemoteDesktopPasteQueue } from './RemoteDesktopPasteQueue';
import { DesktopClipboardImage } from './DesktopClipboardImage';
import type { DesktopImageRead } from './DesktopClipboardImage';
import { DesktopListening } from './DesktopListening';
import { DesktopMuteThere } from './DesktopMuteThere';
import type { DesktopMuteNotice, DesktopMuteStep } from './DesktopMuteThere';
export type { DesktopMuteNotice };
import { DesktopCaptureClock, DisplayInterruption } from './DesktopCaptureClock';
import { sharedClipboardQueue } from './DesktopClipboardQueue';
import type { ClipboardWriteJob } from './DesktopClipboardQueue';
import { desktopNoticeAfter, desktopSetup, desktopWakePress, DesktopPictureDeadline } from './RemoteDesktopNoPicture';
import type { DesktopAudioOutput } from './DesktopListening';
import { DesktopChoices } from './DesktopChoices';
import type { DesktopNodeChange } from './DesktopChoices';
export { DesktopChoices };
import type { DesktopCursorShape } from './RemoteDesktopPointer';
import { toolbarMacro, toolbarText } from './RemoteDesktopToolbarInput';

import { RemoteDesktopLatency } from './RemoteDesktopLatency';
export { RemoteDesktopLatency };

export type DesktopIssue = 'offline' | 'unsupported' | 'install' | 'enable' | 'permission' | 'restricted' |
  'owner' | 'disconnected' | 'timeout' | 'resolution' | 'paused';
export { desktopSetup };
export type DesktopPhase = 'checking' | 'opening' | 'live' | 'stopped';

export class DesktopViewState {
  sessionReady = false;
  checkingPermission = false;
  hasPicture = false;
  awaitingWake = false;
  /** Displays are listed again after a loss, but the computer has not said which one it shares. */
  confirmingDisplay = false;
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
  media = false;
  failure?: DataLaneFailure;
  control = false;
  screenLocked = false;
  numberedLock = false;
  lockCover = false;
  owner = '';
  nodeName = '';
  previousNode?: RdNode;
  approval = '';
  operator = false;
  screens: number[] = [];
  canSwitchDisplay = false;
  screen = 0;
  /** How wide that screen is in its own points, or 0 if the computer did not say. */
  screenWidth = 0;
  quality?: RemoteDesktopQuality;
  rtt = 0;
  poor = false;
  fps = 0;
  bitrate = 0;
  dropped = 0;
  codec = '';
  notice = '';
  privacy = new RemoteDesktopPrivacy();
  canListen = false;
  listening = false;
  canMuteThere = false;
  mutedThere = false;
  canPasteImage = false;
  imageWritable = false;
  imagePercent?: number;
  imageRevision?: number;
  cursorIncluded = false;
  /** The computer takes which click in a row one is, so that none has to wait for the next. */
  countsClicks = false;
}

export interface DesktopPaste {
  text: string;
  shareable: boolean;
  change?: number;
  image?: DesktopImageRead;
  keyboardDenied?: boolean;
}

export type DesktopPasteReader = (active: () => boolean) => Promise<DesktopPaste | undefined>;
export type DesktopClipboardNotice = 'tooLong' | 'writeFailed' | 'readFailed' | 'pasteButton' | 'large' | 'stored' | 'imageFailed';

export interface DesktopOutput {
  watching?(): boolean;
  media?: DesktopMediaOptions;
  discardPictures?: () => void;
  audio?: DesktopAudioOutput;
  writeClipboard(text: string): Promise<void>;
  clipboardChange?(): number | undefined;
  watchClipboard?(changed: () => void): () => void;
  writeImage?(bytes: Uint8Array, current: () => boolean, written: (change: number) => void): Promise<number | undefined>;
  clipboardNotice(notice: DesktopClipboardNotice): void;
  muteNotice?(notice: DesktopMuteNotice): void;
  network?: ViewerNetwork;
  log?: (line: string) => void;
  language?: string;
  update(state: DesktopViewState): void;
  cursor(x: number, y: number, visible: boolean, shape: DesktopCursorShape, image?: string): void;
  cursorImage?(image: RemoteDesktopCursorImage): void;
  cursorImagesReady?(viewerId: string, supported: boolean): void;
  cursorImagesReset?(): void;
  video(packet: RemoteDesktopVideoPacket): void;
  resetDisplay(presented: () => void, waking?: boolean): void;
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

function displayId(row?: DesktopEvent): number | undefined {
  const id = row?.id;
  return typeof id === 'number' && Number.isSafeInteger(id) && id >= 0 ? id : undefined;
}

// Computers give the width in pixels, of which a Mac can have two for each point. What no screen can be is unknown.
function pointsWide(row: DesktopEvent | undefined): number {
  const pixels = row?.width;
  const scale = row?.scaleFactor;
  if (typeof pixels !== 'number') return 0;
  const points = pixels / (typeof scale === 'number' && scale > 0 ? scale : 1);
  return points >= 100 && points <= 32768 ? points : 0;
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

type PictureRecovery = 'startup' | 'display' | 'decode' | 'retry' | 'capture' | 'refresh';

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
  private audio?: DesktopListening;
  private readonly mute = new DesktopMuteThere();
  private muteSendId = 0;
  private speaking = false;
  private readonly clipboard = new RemoteDesktopClipboardShare();
  private supportsImages = false;
  private supportsCursorImages = false;
  private remoteCopy?: number;
  private readonly images: DesktopClipboardImage;
  private sharesClipboard = false;
  private clipboardRevision = 0;
  private pendingClipboard?: ClipboardWriteJob;
  private pasting?: RemoteDesktopPasteQueue;
  private previousDisplayRead?: RemoteDesktopPasteQueue;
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
  private readonly display = new RemoteDesktopDisplayTarget();
  private selecting?: number;
  private selectedId?: number;
  private needsDisplayReport = false;
  private reportsDisplays = false;
  private writingDisplay = false;
  private reportedScreen = 0;
  private reportedId?: number;
  private rollingBack = false;
  private readonly displays = new Map<number, DesktopEvent>();
  private presentation?: () => void;
  private initialPicture = true;
  private returning = false;
  private missingDisplay = false;
  private interruption?: DisplayInterruption;
  private permissionCheck?: DisplayInterruption;
  private readonly capture = new DesktopCaptureClock();
  private pictureQueued = false;
  private afterSeq = -1;
  private early: DesktopEvent[] = [];
  private earlyVideo: RemoteDesktopVideoPacket[] = [];
  private earlyBytes = 0;
  private awaiting?: (accepted: boolean) => void;
  private readonly timeout = new DesktopPictureDeadline();
  private privacyTimer?: ReturnType<typeof setTimeout>;
  private decodeRetry?: ReturnType<typeof setTimeout>;
  private pendingRecovery?: PictureRecovery;
  private screenSaver = false;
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
    this.remoteCopy = output.clipboardChange?.();
    this.images = new DesktopClipboardImage({
      active: () => this.canShareClipboard(),
      invalidateText: () => this.resetText(),
      change: output.clipboardChange,
      watch: output.watchClipboard,
      write: (bytes, current, written) => this.writeImage(bytes, current, written),
      notice: kind => this.output.clipboardNotice(kind),
      publish: () => { if (!this.closed) this.publish(); },
    });
  }

  private publish(): void {
    this.state.sessionReady = this.ready && !this.closed;
    this.state.checkingPermission = this.permissionCheck !== undefined;
    this.state.hasPicture = this.streaming() && !this.initialPicture && !this.presentation && !this.interruption &&
      !this.missingDisplay;
    this.state.canSwitchDisplay = this.streaming() ? this.state.screens.length > 1 :
      this.ready && !this.closed && this.missingDisplay && this.binary?.separateVideo === true &&
      this.selecting === undefined && this.state.screens.length > 0;
    this.state.awaitingWake = this.state.control && this.waitingForWake();
    this.state.confirmingDisplay = this.missingDisplay && this.state.screens.length > 0;
    this.state.canListen = this.audio !== undefined;
    this.state.listening = this.audio?.listening ?? false;
    const canMute = !this.closed && this.binary?.canMuteThere === true;
    this.muteStep(this.mute.sync({ listening: canMute && this.streaming() && this.audio?.live === true, control: this.state.control, capable: canMute }));
    this.state.canMuteThere = this.mute.visible;
    this.state.mutedThere = this.mute.active;
    this.state.canPasteImage = this.supportsImages && this.canShareClipboard();
    this.state.imageWritable = this.images.enabled;
    this.state.imagePercent = this.images.percent;
    this.state.imageRevision = this.images.percent === undefined ? undefined : this.images.revision;
    this.state.screenWidth = pointsWide(this.displays.get(this.state.screen));
    this.output.update({ ...this.state });
  }

  private approve(name: string): Promise<boolean> {
    if (this.closed || this.awaiting || !name) return Promise.resolve(false);
    this.timeout.stop();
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

  private deadline(ms: number, retry?: () => void): void {
    this.timeout.stop();
    if (ms === 15000 && (this.state.notice === 'capture_failed' || this.state.numberedLock)) return;
    this.timeout.start(ms, (): void => this.close('timeout'), retry);
  }

  private scheduleStartupRecovery(): void {
    const waiting = this.binary !== undefined && !this.closed && !this.streaming() &&
      this.selecting === undefined && !this.pictureQueued;
    this.timeout.scheduleStartup(waiting ? () => this.recoverPicture('startup') : undefined);
  }

  async start(binding: DesktopConnection | undefined, choices: DesktopChoices, retry: boolean): Promise<void> {
    if (this.closed || this.binding) { binding?.dispose(); return; }
    if (this.output.log) {
      this.trace = new ViewerTrace(retry, this.output.network ?? 'unknown', this.output.nowMs, this.output.log);
    }
    this.choices = choices;
    const smooth = choices.smoothOnce;
    choices.smoothOnce = false;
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
    this.returning = choices.screen !== undefined;
    const hostId = binding.link.hostId;
    const current = (): boolean => choices.qualityCurrent?.(hostId) !== false;
    if (!smooth && current()) this.state.quality = choices.quality;
    const quality = (): RemoteDesktopQuality | undefined =>
      current() ? this.state.quality ?? (smooth ? 'smooth' : undefined) : undefined;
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
        mode: choices.viewOnly ? 'view' : 'control', localCursor: true, mapPrimaryModifier: false,
      };
      const selected = quality();
      if (selected !== undefined) params.quality = selected;
      if (this.replacing) params.replaces = choices.replaces;
      if (choices.jpeg) params.codec = 'jpeg';
      if (this.returning && status !== undefined && Array.isArray(status.displays)) {
        params.displayIndex = this.returnScreen(this.listDisplays(status.displays));
      }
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
          images: this.output.writeImage ? this.images : undefined,
          onPaired: session => {
            this.binary = session;
            if (this.missingDisplay) session.changeDisplay(false);
          },
          onControl: e => this.control(e), onVideo: packet => this.video(packet),
          afterSeq: () => this.afterSeq,
          waitingForDisplay: () => !this.ready || this.missingDisplay || this.selecting !== undefined ||
            (this.interruption !== undefined && !this.interruption.awaitingDraw),
          waitingForDraw: () => this.presentation !== undefined,
          media: this.output.media,
          discardPictures: () => this.output.discardPictures?.(),
          quality,
          onMedia: active => {
            if (this.closed || this.state.media === active) return;
            this.state.media = active;
            this.publish();
          },
          onRecoveryDelay: ms => this.retryPicture(ms),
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
        this.id = session.viewerId;
        choices.replaces = this.id;
        if (this.ready && !this.presentation && !this.streaming() && !this.missingDisplay) {
          this.live();
          if (this.closed) return;
        } else if (this.interruption?.asleep && this.streaming()) {
          // Ready and the sleep notice may both precede the return from open().
          this.syncAudio();
          this.publish();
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
      if (!this.closed && !this.streaming() && !this.timeout.requestAfterUnlock) {
        if (!this.missingDisplay && !this.waitingForWake()) this.deadline(15000);
        else if (!this.state.screens.length) this.timeout.stop();
      }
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
    this.stopAudio();
    if (error instanceof RemoteDesktopDisabled) { this.close('enable'); return; }
    if ((error instanceof LaneRequestError ? error.dataReason : record(error)?.reason) === 'rd_permissions_missing') {
      this.close('permission'); return;
    }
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
      this.timeout.stop();
      this.timeout.clearStartup();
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
        const recordingDenied = record(status.permissions)?.screenRecording === false;
        if (issue && (issue !== 'permission' || recordingDenied)) { this.close(issue); return; }
        if (this.ready && Array.isArray(status.displays)) this.displayStatus(status.displays);
        // Without a controller, the owner shown here has left.
        if (this.ready && (controller ? controller.viewerId !== this.id : this.state.owner)) {
          this.mode('view', status);
        }
        // The same status can retire the last usable picture before the permission notice arrives.
        if (issue === 'permission') this.control({ type: 'notice', code: 'permission_lost' });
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
      this.video(frame);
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
      if (type === 'displays.changed') this.reportsDisplays = true;
      const screens = Array.isArray(e.displays) ? this.listDisplays(e.displays, e.activeDisplayIndex) : [];
      const restored = this.restoreMissingDisplay(e.activeDisplayIndex);
      this.reportedScreen = e.activeDisplayIndex;
      this.reportedId = displayId(this.displays.get(this.reportedScreen));
      const requested = this.rollingBack ? undefined : this.locateDisplay(screens, this.selecting, this.selectedId);
      this.rollingBack = false;
      const pending = requested !== undefined && requested !== e.activeDisplayIndex &&
        (!screens.length || screens.includes(requested));
      this.state.screens = screens.length ? screens : Array.from(this.displays.keys());
      if (!this.missingDisplay && !this.state.screens.includes(e.activeDisplayIndex)) {
        this.state.screens.push(e.activeDisplayIndex);
      }
      // A placeholder index during loss cannot confirm a selection.
      if (!this.missingDisplay && pending) {
        this.waitForReport(requested);
      } else if (!this.missingDisplay) {
        // An index-only confirmation still refers to the last known monitor at that index.
        const changed = this.display.report(e.activeDisplayIndex, Array.from(this.displays.values()));
        const reset = this.ready && (this.selecting !== undefined || changed || restored);
        if (type === 'displays.changed' || reset) this.displayRevision++;
        if (!this.ready) {
          this.state.screen = e.activeDisplayIndex;
          if (restored) this.binary?.changeDisplay(true);
        } else if (reset) {
          if (this.selecting === undefined) this.release();
          this.changeDisplay(e.activeDisplayIndex, restored);
        }
      }
      if (type === 'session.ready') {
        this.id = String(e.viewerId);
        this.cancelPaste();
        this.resetClipboard();
        this.sharesClipboard = !this.legacy && e.clipboard === true;
        this.supportsImages = this.sharesClipboard && !!this.output.writeImage &&
          Array.isArray(e.capabilities) && e.capabilities.includes('clipboard.image');
        clearTimeout(this.privacyTimer);
        this.state.privacy = this.state.privacy.ready(!this.legacy && Array.isArray(e.capabilities) &&
          e.capabilities.includes('privacy.screen'));
        // Older computers leave the list out, and one whose plugin changed names what the new one takes.
        this.state.countsClicks = Array.isArray(e.capabilities) &&
          e.capabilities.includes(REMOTE_DESKTOP_CLICKS_CAPABILITY);
        this.supportsCursorImages = !this.legacy && Array.isArray(e.capabilities) &&
          e.capabilities.includes(REMOTE_DESKTOP_CURSOR_IMAGE_CAPABILITY);
        this.output.cursorImagesReady?.(this.id, this.supportsCursorImages);
        this.syncAudio();
        // Packets that never render would leave a blank screen with no deadline.
        if (!this.ready) this.awaitPicture();
        if (!this.ready) this.trace?.mark('ready');
        this.ready = true;
        this.correctScreen(Array.from(this.displays.keys()));
        const pending = this.earlyVideo;
        this.earlyVideo = [];
        const before = this.interruption?.queuedBefore ?? 0;
        pending.forEach((packet, index) => this.video(packet, index >= before));
        if (this.closed) return;
        this.allowWake();
      } else this.correctScreen(screens);
    }
    if (type === 'session.ready' || type === 'mode.changed') {
      this.mode(e.mode === 'control' ? 'control' : 'view', e);
      return;
    }
    if (type === 'clipboard' || type === 'clipboard.long' || type === 'clipboard.image') {
      if (!this.canShareClipboard() || (e.viewerId !== undefined && e.viewerId !== this.id)) return;
      if (type === 'clipboard.image') { this.images.status(e); return; }
      if (type === 'clipboard.long') {
        this.resetClipboard();
        this.output.clipboardNotice('tooLong');
      } else {
        const text = this.clipboard.receive(e);
        if (e.part === 0) {
          this.images.reset();
          this.clipboardRevision++;
          this.cancelPendingClipboard();
        }
        if (text !== undefined) void this.writeClipboard(text);
      }
      return;
    }
    if (type === 'cursor.image') {
      if (this.supportsCursorImages) {
        const picture = parseRemoteDesktopCursorImage(e);
        if (picture !== null) this.output.cursorImage?.(picture);
      }
      return;
    }
    if (type === 'cursor.state') {
      const state = parseRemoteDesktopCursorState(e, this.supportsCursorImages);
      if (state !== null) {
        if (state.image !== undefined) this.output.cursor(state.x, state.y, state.visible, state.shape, state.image);
        else this.output.cursor(state.x, state.y, state.visible, state.shape);
      }
      return;
    }
    if (type === 'audio.mute.state') {
      const status = this.binary?.canMuteThere ? parseRemoteDesktopMuteStatus(e) : null;
      if (status !== null) { this.muteStep(this.mute.receive(status)); this.publish(); }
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
      if (e.code === 'screen_locked') this.coverDisplay(e.afterSeq);
      else if (e.code === 'screen_unlocked') this.unlockDisplay();
      else this.updateNotice(e.code);
      if ((e.code === 'screen_unlocked' || e.code === 'screen_saver_cleared') && this.pendingRecovery) {
        this.recoverPicture(this.pendingRecovery);
      }
      if (e.code === 'no_active_display') this.loseDisplay();
      if (e.code === 'permission_lost') {
        if (!this.state.hasPicture) { this.close('permission'); return; }
        this.checkPermissionPicture();
      }
    }
    this.publish();
  }

  private coverDisplay(afterSeq: unknown): void {
    if (this.permissionCheck || (this.state.lockCover && !this.state.screenLocked)) this.timeout.stop();
    this.state.screenLocked = true;
    this.state.lockCover = true;
    this.state.numberedLock = false;
    if (typeof afterSeq === 'number' && Number.isInteger(afterSeq) && afterSeq >= 0 && afterSeq <= 0xffffffff) {
      this.state.numberedLock = true;
      this.afterSeq = Math.max(this.afterSeq, afterSeq);
      this.timeout.stop();
      this.timeout.clearStartup();
      if (this.interruption?.asleep) {
        this.interruption.cancelRetry();
        this.interruption = undefined;
      }
    }
    // An older host cannot tell us whether the lock screen is awake.
    if (this.state.numberedLock || this.state.notice !== 'display_asleep') this.updateNotice('screen_locked');
    if (!this.ready) {
      const gap = this.interruption;
      const keep = (packet: RemoteDesktopVideoPacket): boolean =>
        packet.seq > this.afterSeq && (packet.kind === 'config' || this.afterSeq >= 0);
      if (gap) gap.queuedBefore = this.earlyVideo.slice(0, gap.queuedBefore).filter(keep).length;
      this.earlyVideo = this.earlyVideo.filter(keep);
      this.earlyBytes = this.earlyVideo.reduce((bytes, packet) => bytes + packet.payload.length, 0);
    }
    this.pictureQueued = false;
    if (this.state.hasPicture || this.state.awaitingWake) this.release();
    this.awaitPicture(undefined, true);
    this.cancelPaste();
    this.resetClipboard();
    this.recoverPicture(this.state.numberedLock ? 'refresh' : 'decode');
  }

  private unlockDisplay(): void {
    const waiting = this.state.screenLocked || this.state.notice === 'display_asleep';
    this.state.screenLocked = false;
    this.state.numberedLock = false;
    this.updateNotice('screen_unlocked');
    if (waiting && this.permissionCheck && this.state.hasPicture) this.waitForPermissionPicture();
    if (!waiting || this.state.hasPicture || (this.missingDisplay && !this.state.screens.length)) return;
    this.timeout.clearStartup();
    this.clearDecodeRetry();
    if (!this.state.lockCover) {
      this.state.lockCover = true;
      this.pictureQueued = false;
      this.awaitPicture(undefined, true);
    }
    this.deadline(15000, () => {
      if (!this.state.screenLocked && this.binding?.allowed() && this.output.watching?.() !== false) this.recoverPicture('refresh');
    });
  }

  // rd/control carries the same notice for both permissions. Status pushes only reach legacy viewers.
  private checkPermissionPicture(): void {
    if (this.permissionCheck) return;
    const check = this.capture.interrupt(false, this.output.nowMs(), 0);
    this.permissionCheck = check;
    this.displayRevision++;
    this.cancelPaste();
    this.release();
    this.resetClipboard();
    this.waitForPermissionPicture();
    // Display changes cancel requests, but only a new draw or closing this viewer retires the check.
    void this.client?.status().then(status => {
      const denied = record(record(status)?.permissions)?.screenRecording === false;
      if (denied && this.permissionCheck === check) this.close('permission');
    }).catch(() => {});
  }

  private waitForPermissionPicture(): void {
    this.timeout.waitForPermissionPicture(this.state.screenLocked, () => {
      if (!this.binding?.allowed() || this.output.watching?.() === false) return;
      if (this.binary) this.binary.requestPicture();
      else this.recoverPicture('refresh');
    }, () => this.close('permission'));
  }

  dismissPermission(): void {
    if (this.closed || this.state.notice !== 'permission_lost') return;
    this.state.notice = '';
    this.publish();
  }

  private updateNotice(code: unknown): void {
    if (typeof code !== 'string') return;
    const shown = this.state.notice;
    if (code === 'capture_failed' && (this.state.screenLocked || shown === 'display_asleep' || shown === code)) return;
    if ((code === 'display_asleep' || code === 'capture_failed') && this.missingDisplay && this.state.screens.length) return;
    const next = desktopNoticeAfter(shown, code, !this.state.screenLocked && this.state.phase === 'opening' &&
      (!this.ready || !!this.presentation || this.selecting !== undefined));
    if (code === 'screen_saver_cleared') this.screenSaver = false;
    else if (next.startsWith('screen_saver_')) this.screenSaver = true;
    if (shown !== 'no_active_display') this.state.notice = next;
    // A zero-screen report already froze input and marked the capture cutoff. Keep that boundary.
    if (!this.missingDisplay && (code === 'display_asleep' || code === 'capture_failed')) {
      this.clearDecodeRetry();
      this.leaveDisplay();
      if (this.streaming()) {
        this.displayRevision++;
        this.release();
      }
      this.interruptDisplay(code === 'display_asleep');
      if (code === 'display_asleep') this.allowWake();
      else this.timeout.stop();
    } else if (code === 'display_ready' && shown === 'capture_failed' && !this.closed && !this.missingDisplay) {
      if (!this.state.lockCover && !this.interruption?.awaitingDraw) this.interruption = undefined;
      if (!this.streaming() || this.presentation) this.deadline(15000);
      else if (this.permissionCheck) {
        // The draw this check waited for may have come during the failure.
        this.permissionCheck.awaitingDraw = false;
        this.waitForPermissionPicture();
      }
    }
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
    // Accept fresh reports, but do not infer idle video while waiting for the new display.
    if (!hostCurrent && !this.streaming() && !this.initialPicture) return false;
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
    this.timeout.stop();
    this.timeout.clearStartup();
    this.trace?.finish('picture', this.state.route);
    this.trace = undefined;
    this.state.phase = 'live';
    this.choices.lastRoute = this.state.route;
    this.choices.node = node;
    this.choices.allowed = this.binding?.allowed;
    const change = this.change;
    this.change = undefined;
    change?.save();
    this.syncAudio();
    const now = this.output.nowMs();
    if (this.frames === 0) this.measuredAt = now;
    this.updateFps(now);
    this.publish();
  }

  private interruptDisplay(asleep: boolean): void {
    this.interruption?.cancelRetry();
    this.interruption = this.capture.interrupt(asleep, this.output.nowMs(), this.earlyVideo.length);
  }

  private waitingForWake(): boolean {
    return this.ready && this.selecting === undefined && this.state.notice === 'display_asleep' &&
      this.interruption !== undefined && !this.interruption.awaitingDraw;
  }

  // A confirmed switch can wait for Wake, but only a real draw commits the route.
  private allowWake(): void {
    if (!this.waitingForWake()) return;
    this.timeout.stop();
    this.timeout.clearStartup();
    if (this.initialPicture) this.state.phase = 'live';
    if (this.streaming()) this.syncAudio();
  }

  private watchCapture(captureUs: number): void {
    const now = this.output.nowMs();
    const gap = this.interruption;
    const check = this.permissionCheck;
    const fresh = this.capture.watch(captureUs, now, gap ?? check);
    if (check && fresh && !check.awaitingDraw) {
      check.awaitingDraw = true;
      // Keep the live surface and H.264 references, but exclude output queued before this packet.
      if (!gap && !this.presentation) this.output.resetDisplay(() => {
        if (this.permissionCheck !== check || !this.state.hasPicture) return;
        this.permissionCheck = undefined;
        this.timeout.stop();
        this.publish();
      }, true);
    }
    if (!gap || gap.awaitingDraw) return;
    if (!fresh) {
      gap.blocked(now, captureUs === 0, this.legacy ? 1000 : 300, () => this.recoverPicture('capture'));
      return;
    }
    if (this.waitingForWake() || (this.streaming() && (!this.state.lockCover || this.state.screenLocked))) this.deadline(15000);
    this.awaitPicture(gap);
    this.publish();
  }

  private video(packet: RemoteDesktopVideoPacket, canWake: boolean = true): void {
    // The reliable, media and RPC paths all carry the original capture sequence.
    if (this.closed || this.missingDisplay || packet.seq <= this.afterSeq) return;
    // Control and video travel on independent streams. Wait for the selected display.
    if (!this.ready) {
      this.earlyBytes += packet.payload.length;
      if (this.earlyVideo.length >= 16 || this.earlyBytes > 8 * 1024 * 1024) this.close('disconnected');
      else this.earlyVideo.push(packet);
      return;
    }
    if (this.selecting !== undefined || !this.display.accepts(packet.displayIndex)) return;
    if (this.state.lockCover && !this.pictureQueued && packet.kind === 'delta') return;
    if (canWake && packet.kind !== 'config') this.watchCapture(packet.timestampUs);
    if (this.interruption && !this.interruption.awaitingDraw) {
      // Preserve H.264 references for a later delta. Old pictures cannot cancel recovery.
      if (packet.kind === 'config' || (!this.state.lockCover && packet.kind !== 'jpeg')) this.output.video(packet);
      return;
    }
    const picture = packet.kind === 'key' || packet.kind === 'jpeg';
    if (picture) {
      this.clearDecodeRetry();
      // A decodable picture for the selected display is in the decoder even before presentation.
      if (!this.pictureQueued) this.trace?.mark('frame');
      this.pictureQueued = true;
      this.timeout.clearStartup();
    }
    this.output.video(packet);
    if (this.closed || packet.kind === 'config') return;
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

  mediaOverflow(): void {
    if (this.state.media && !this.closed) this.binary?.mediaOverflow();
  }

  decoded(seq: number, decodeMs: number): void {
    if (this.state.media && !this.closed) this.binary?.decoded(seq, decodeMs);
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

  private canRecover(): boolean {
    return !this.closed && this.selecting === undefined &&
      (this.state.lockCover || !this.interruption?.asleep || this.interruption.awaitingDraw) && !this.missingDisplay;
  }

  private clearDecodeRetry(): void {
    this.interruption?.cancelRetry();
    this.pendingRecovery = undefined;
    clearTimeout(this.decodeRetry);
    this.decodeRetry = undefined;
  }

  // Receiving the requested keyframe cancels startup recovery, but decoding it can still fail.
  private retryPicture(ms: number): void {
    if (!this.presentation || !this.canRecover() || this.decodeRetry !== undefined || !(ms > 0)) return;
    this.decodeRetry = setTimeout(() => {
      this.decodeRetry = undefined;
      if (this.presentation) this.recoverPicture('retry');
    }, Math.ceil(ms));
  }

  decodeFailed(): void {
    this.recoverPicture('decode');
  }

  // A lock and a screen saver can overlap. Keep only the outstanding request
  // for this display, without restarting its first-picture deadline.
  private recoverPicture(reason: PictureRecovery): void {
    if (reason === 'capture') {
      if (this.closed || !this.ready || this.missingDisplay || this.selecting !== undefined ||
        !this.interruption || this.interruption.awaitingDraw || !this.binding?.allowed() ||
        this.output.watching?.() === false) return;
    } else if (!this.canRecover()) return;
    if (reason === 'startup' && (this.streaming() || this.pictureQueued)) return;
    if ((this.state.screenLocked && this.afterSeq < 0 && (!this.state.lockCover || reason === 'startup')) || this.screenSaver) {
      this.pendingRecovery = reason;
      return;
    }
    this.pendingRecovery = undefined;
    if (reason === 'startup') {
      if (this.binary) this.send(this.binary.pause(false));
      return;
    }
    if (reason === 'display' || reason === 'refresh') {
      if (this.binary) this.binary.requestDisplayPicture();
      else if (this.legacy) {
        this.lastRecovery = this.output.nowMs();
        void this.client!.requestKeyframe(this.id).catch(() => {});
      }
      if (reason === 'display') this.scheduleStartupRecovery();
      return;
    }
    if (reason === 'capture' && this.binary) {
      const wait = this.binary.requestPicture();
      if (wait > 0) this.interruption?.retry(wait, () => this.recoverPicture('capture'));
      return;
    }
    if (reason === 'retry') this.binary?.requestRecovery();
    else this.binary?.decodeFailed();
    if (this.legacy && this.id) {
      const now = this.output.nowMs();
      const wait = this.lastRecovery + 1000 - now;
      if (wait > 0) {
        if (reason === 'capture') this.interruption?.retry(wait, () => this.recoverPicture('capture'));
        else this.retryPicture(wait);
        return;
      }
      this.lastRecovery = now;
      this.send(this.client!.requestKeyframe(this.id));
    }
  }

  private send(work: Promise<unknown>): void {
    void work.catch((): void => { if (!this.state.askingHost) this.lose(); });
  }

  private leaveDisplay(): void {
    this.images.blur();
    // Detach the in-flight read from input. Only a shareable image from it
    // can survive the switch, and the earlier focus is already invalid.
    if (this.pasting && this.images.enabled) {
      this.previousDisplayRead?.clear();
      this.previousDisplayRead = this.pasting;
    } else this.pasting?.clear();
    this.pasting = undefined;
  }

  private cancelPaste(): void {
    this.previousDisplayRead?.clear();
    this.previousDisplayRead = undefined;
    this.pasting?.clear();
    this.pasting = undefined;
  }

  private cancelPendingClipboard(): void {
    if (this.pendingClipboard !== undefined) {
      sharedClipboardQueue.cancel(this.pendingClipboard);
      this.pendingClipboard = undefined;
    }
  }

  private canShareClipboard(): boolean {
    return !this.closed && !this.permissionCheck && this.sharesClipboard && !this.state.screenLocked &&
      !this.state.lockCover && this.state.control && !this.locked;
  }

  cancelImage(revision?: number): void {
    if (revision === undefined || this.images.revision === revision) this.images.cancel();
  }

  private resetClipboard(scope: 'current' | 'all' = 'all'): void {
    this.images.reset(scope);
    this.resetText();
  }

  private resetText(): void {
    this.clipboard.reset();
    this.clipboardRevision++;
    this.cancelPendingClipboard();
  }

  // Images use the same serialized system pasteboard as text, including across viewers.
  private writeImage(bytes: Uint8Array, current: () => boolean, written: (change: number) => void): Promise<number | undefined> {
    return new Promise((resolve, reject) => {
      const revision = this.clipboardRevision;
      let change: number | undefined;
      let done = false;
      const active = (): boolean => !done && current() && revision === this.clipboardRevision;
      const job: ClipboardWriteJob = {
        isActive: active,
        write: async () => {
          await this.images.process(async (): Promise<void> => {
            if (!active()) return;
            change = await this.output.writeImage?.(bytes, active, value => {
              if (!done && revision === this.clipboardRevision) written(value);
            });
          });
        },
        onStart: () => { if (this.pendingClipboard === job) this.pendingClipboard = undefined; },
        skipped: () => resolve(undefined),
        onSuccess: () => { done = true; resolve(change); },
        onFailure: () => { done = true; reject(new Error('Clipboard unavailable')); },
      };
      this.pendingClipboard = job;
      sharedClipboardQueue.enqueue(job);
    });
  }

  // The system cannot cancel a write. Keep only the newest waiting item.
  private writeClipboard(text: string): void {
    const revision = this.clipboardRevision;
    let before: number | undefined;
    const isActive = (): boolean => !this.closed && revision === this.clipboardRevision;
    const job: ClipboardWriteJob = {
      isActive,
      write: (): Promise<void> => {
        before = this.output.clipboardChange?.();
        return this.output.writeClipboard(text);
      },
      onStart: (): void => {
        if (this.pendingClipboard === job) this.pendingClipboard = undefined;
      },
      onSuccess: (): void => {
        if (!isActive()) return;
        this.clipboard.took(text);
        // Our own write also advances the system counter. Do not attribute
        // a second, concurrent change to the remote computer.
        const after = this.output.clipboardChange?.();
        if (before !== undefined && after === before + 1) this.remoteCopy = after;
      },
      onFailure: (): void => {
        if (isActive()) this.output.clipboardNotice('writeFailed');
      },
    };
    this.pendingClipboard = job;
    sharedClipboardQueue.enqueue(job);
  }

  private canInput(event?: RemoteDesktopInputEvent): boolean {
    if (this.closed || this.locked || this.permissionCheck || !this.state.control) return false;
    const waking = this.waitingForWake();
    if (waking && desktopWakePress(event)) return true;
    if (this.missingDisplay) return false;
    if (waking && event?.kind === 'mouseMove') return true;
    if (!this.streaming()) return false;
    if (this.state.lockCover) return waking && event?.kind === 'mouseMoveRel';
    if (!this.interruption) return !this.presentation;
    if ((event?.kind === 'key' || event?.kind === 'mouseButton') && event.action === 'up') return true;
    if (!waking) return false;
    return event?.kind === 'mouseMoveRel' ||
      (event?.kind === 'key' && !event.modifiers?.length);
  }

  // Start the read in the button tap, even if another paste still has parts to send.
  paste(platform: string, read: DesktopPasteReader): void {
    if (!this.canInput()) return;
    this.previousDisplayRead?.clear();
    this.previousDisplayRead = undefined;
    const queue = this.pasting ?? new RemoteDesktopPasteQueue();
    const share = this.canShareClipboard();
    queue.paste(platform, share, read, () => this.output.clipboardNotice('readFailed'),
      this.images.nextOrder(), this.images.target, this.state.imageWritable ? this.images.revision : -1);
    if (this.pasting) return;
    this.pasting = queue;
    this.send(this.drainPaste(queue));
  }

  private async drainPaste(queue: RemoteDesktopPasteQueue): Promise<void> {
    const current = (): boolean => this.pasting === queue && this.canInput();
    const live = (): boolean => current() || this.previousDisplayRead === queue;
    try {
      while (live()) {
        const next = queue.next();
        if (!next) break;
        if (next.kind !== 'paste') {
          if (current()) await this.writeInput(next);
          continue;
        }
        const data = next.held instanceof Promise ? await next.held : next.held;
        if (!data || !live()) continue;
        const image = !data.text && data.shareable ? data.image : undefined;
        if (image && this.supportsImages && (next.revision < 0 || !this.images.enabled)) {
          this.output.clipboardNotice('imageFailed');
        } else if (image || data.keyboardDenied) {
          const change = image ? data.change : this.output.clipboardChange?.();
          const action = this.images.pasteAction(change, next.order);
          if (action === 'merge') continue;
          if (action === 'new' && image) this.images.paste(change, image, next.target, next.revision, next.order);
          else if (current() && this.images.targeted(next.target, next.order)) {
            if (action === 'shortcut' || (change !== undefined && change === this.remoteCopy)) {
              await this.writeInput(toolbarMacro(next.platform, 'KeyV'));
            } else this.output.clipboardNotice('pasteButton');
          }
        } else if (current() && (!this.supportsImages || this.images.focused(next.target))) {
          await this.sendPaste(next.platform, data, current);
        }
      }
    } finally {
      if (this.pasting === queue) this.cancelPaste();
      if (this.previousDisplayRead === queue) {
        queue.clear();
        this.previousDisplayRead = undefined;
      }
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
      this.resetClipboard('current');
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
    if (text) this.images.note({ kind: 'text', text });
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

  input(event: RemoteDesktopInputEvent, releaseOnly = false): void {
    if (!this.canInput(event)) return;
    this.images.note(event, !!this.pasting);
    // Release a hold already sent even while the pasteboard is still being read.
    if ((event.kind === 'key' || event.kind === 'mouseButton') && event.action === 'up') {
      const held = event.kind === 'key' ? (this.binary?.keys ?? this.keys).has(event.code) : this.buttons.has(event.button);
      if (held) this.send(this.writeInput(event));
      // A key repeat can also have a down waiting behind the paste.
      if (releaseOnly) this.pasting?.release(event);
      else this.pasting?.input(event);
      return;
    }
    if (this.pasting) this.pasting.input(event);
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

  pendingTap(): void {
    if (this.canInput()) this.images.pendingTap();
  }

  blurClipboard(): void {
    this.images.blur();
  }

  release(lostFocus = false): void {
    // Releasing held keys alone keeps the paste destination.
    if (lostFocus) this.blurClipboard();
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

  private syncAudio(): void {
    const session = this.binary;
    const output = this.output.audio;
    const host = this.binding?.link.hostId;
    if (!session?.canListen || !host || !output || !this.binding?.allowed()) { this.stopAudio(); return; }
    if (this.change && (!session.node || !sameRdNode(this.change.target.node, session.node))) return;
    if (!this.streaming() || this.closed) return;
    if (this.audio) {
      this.audio.suspend(this.speaking);
      return;
    }
    try {
      if (!output.supported()) return;
      this.audio = new DesktopListening(session, output, host, () => this.output.nowMs(), () => this.publish());
      try { this.mute.load(output.loadMute?.(host) ?? false); } catch { /* Optional storage. */ }
      this.audio.suspend(this.speaking);
      this.audio.restore();
    } catch {
      // A missing codec service cannot prevent presenting the desktop.
      this.stopAudio();
    }
  }

  private stopAudio(): void {
    this.audio?.close();
    this.audio = undefined;
  }

  toggleAudio(): void {
    if (!this.closed && this.streaming()) this.audio?.toggle();
  }

  private muteStep(step: DesktopMuteStep): void {
    const host = this.binding?.link.hostId;
    if (step.save !== undefined && host) this.output.audio?.saveMute?.(host, step.save);
    if (step.send !== undefined && this.binary?.canMuteThere && this.state.control) {
      const sendId = ++this.muteSendId;
      void this.binary.muteThere(step.send).catch((): void => {
        if (this.muteSendId === sendId) this.mute.clearPending();
      });
    }
    if (step.notice !== undefined && !this.closed) this.output.muteNotice?.(step.notice);
  }

  toggleMuteThere(): void {
    if (!this.closed && this.streaming()) { this.muteStep(this.mute.toggle()); this.publish(); }
  }

  voiceActive(active: boolean): Promise<void> | undefined {
    this.speaking = active;
    return this.audio?.suspend(active || !this.streaming());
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
    if (this.closed || !this.ready || this.state.quality === quality || !this.binding?.allowed() ||
      this.output.watching?.() === false || this.choices.qualityCurrent?.(this.binding.link.hostId) === false) return;
    this.choices.quality = quality;
    this.choices.saveQuality?.(quality);
    this.state.quality = quality;
    this.publish();
    if (this.binary) this.send(this.binary.setQuality(quality));
    else if (this.legacy) this.send(this.client!.setQuality(this.id, quality));
  }

  // The host may delay the notice across a short unplug. Stop input at the
  // first signal and keep that capture cutoff when the notice follows.
  private loseDisplay(screens: number[] = []): void {
    // Only a true loss of all screens suspends the deadline. Repeated lists cannot renew it.
    if (!screens.length) {
      this.timeout.stop();
      this.displays.clear();
    } else if (!this.missingDisplay || !this.state.screens.length) this.deadline(15000);
    this.state.screens = screens;
    if (this.missingDisplay) return;
    this.missingDisplay = true;
    this.timeout.clearStartup();
    // Queued packets belong to the removed display, even if the host reuses its index.
    this.earlyVideo = [];
    this.earlyBytes = 0;
    this.interruptDisplay(false);
    this.clearDecodeRetry();
    this.leaveDisplay();
    this.release();
    if (this.binary?.separateVideo) {
      this.beginDisplaySwitch();
      this.binary.changeDisplay(false);
    }
  }

  private listDisplays(rows: DesktopEvent[], active?: number): number[] {
    // Some hosts never list screens, or acknowledge a switch by index alone.
    if (!rows.length && (this.displays.size || this.choices.listed) && (active === undefined || active !== this.selecting)) {
      this.loseDisplay();
    }
    const screens: number[] = [];
    for (const item of rows) {
      const row = record(item);
      if (!row || !display(row.index) || screens.includes(row.index)) continue;
      if (!screens.length) this.displays.clear();
      screens.push(row.index);
      this.displays.set(row.index, row);
      this.choices.listed = true;
    }
    if (this.binary?.separateVideo && active !== undefined && screens.length && !screens.includes(active)) {
      this.loseDisplay(screens);
    }
    return screens;
  }

  private returnScreen(screens: number[]): number | undefined {
    const id = this.choices.displayId;
    const matches = screens.filter(i => id !== undefined && displayId(this.displays.get(i)) === id);
    return matches.length === 1 ? matches[0] : screens.find(i => this.displays.get(i)?.primary === true) ?? screens[0];
  }

  private correctScreen(screens: number[]): boolean {
    if (!this.returning || this.selecting !== undefined || !screens.length ||
      (this.missingDisplay && this.binary?.separateVideo)) return false;
    const index = this.returnScreen(screens);
    if (index === undefined || index === this.state.screen) return false;
    this.state.screens = screens;
    this.requestDisplay(index);
    return true;
  }

  private locateDisplay(screens: number[], index?: number, id?: number): number | undefined {
    if (id !== undefined && screens.some(screen => displayId(this.displays.get(screen)) !== undefined)) {
      const matches = screens.filter(screen => displayId(this.displays.get(screen)) === id);
      return matches.length > 1 ? index : matches[0];
    }
    return index;
  }

  // Only a fresh list containing the active screen ends a confirmed display loss.
  private restoreMissingDisplay(index: number): boolean {
    if (!this.missingDisplay || !this.displays.has(index)) return false;
    this.missingDisplay = false;
    this.deadline(15000);
    this.state.screens = Array.from(this.displays.keys());
    if (this.state.notice === 'no_active_display') this.state.notice = this.state.screenLocked ? 'screen_locked' : '';
    return true;
  }

  private displayStatus(rows: DesktopEvent[]): void {
    const screens = this.listDisplays(rows);
    if (this.correctScreen(screens)) return;
    if (!screens.length) {
      if (this.missingDisplay) this.publish();
      return;
    }
    // A status list alone cannot identify the active screen for a new video port.
    if (this.binary?.separateVideo && (this.missingDisplay ||
      (this.selecting === undefined && !screens.includes(this.state.screen)))) {
      this.loseDisplay(screens);
      this.publish();
      return;
    }
    if (this.rollingBack) {
      this.restoreDisplay();
      this.publish();
      return;
    }
    const target = this.selecting ?? this.state.screen;
    const moved = this.locateDisplay(screens, target, this.selectedId);
    if (!screens.includes(target) || (this.selectedId !== undefined && moved !== target)) {
      this.waitForReport(moved ?? target);
      // A list cannot confirm a switch. Receipt-only hosts need a new write at the
      // monitor's current index, still under the original first-picture deadline.
      if (this.legacy && !this.reportsDisplays && moved !== undefined && moved !== target) {
        this.state.screens = screens;
        this.needsDisplayReport = false;
        void this.writeLegacyDisplay();
      }
      this.publish();
      return;
    }
    if (this.selecting !== undefined) return;
    this.binary?.displayStatus(rows);
    const restored = this.restoreMissingDisplay(this.state.screen);
    if (this.display.replaced(rows) || restored) {
      this.displayRevision++;
      this.release();
      this.changeDisplay(this.state.screen, restored);
      this.publish();
    }
  }

  // A failed legacy write can race a list update in either order. Restore the
  // reported monitor by ID, or the only remaining screen if it was unplugged.
  private restoreDisplay(): void {
    const screens = Array.from(this.displays.keys());
    const previous = this.locateDisplay(screens, this.reportedScreen, this.reportedId);
    const index = previous !== undefined && (!screens.length || screens.includes(previous)) ?
      previous : screens.length === 1 ? screens[0] : undefined;
    if (screens.length) this.state.screens = screens;
    if (index === undefined) {
      this.waitForReport(this.reportedScreen);
      return;
    }
    const restored = this.restoreMissingDisplay(index);
    const changed = this.display.report(index, Array.from(this.displays.values()));
    if (this.selecting === undefined && !changed && !restored) return;
    if (this.streaming()) {
      this.displayRevision++;
      this.release();
    }
    this.changeDisplay(index, restored);
    this.updateNotice('display_ready');
  }

  // Keep the selection and retry budget, but retire the old audio stream until the new display is live.
  private beginDisplaySwitch(): void {
    this.state.phase = 'opening';
    this.audio?.suspend(true);
  }

  // A receipt is provisional. A reordered list can retire its decoder before the first draw.
  private waitForReport(index: number): void {
    const live = this.streaming();
    if (live) {
      this.displayRevision++;
      this.release();
      this.leaveDisplay();
      this.beginDisplaySwitch();
      this.deadline(15000);
    }
    this.needsDisplayReport = true;
    this.selecting = index;
    if (live || this.presentation) {
      this.timeout.clearStartup();
      this.awaitPicture();
    }
  }

  // A packet is not proof of presentation. Only the new decoder or JPEG surface can resume input.
  private changeDisplay(index: number, restored: boolean, receiptId?: number): void {
    // A replacement can reuse the stream index while packets from the previous monitor are in flight.
    if (index === this.state.screen && !this.interruption && this.selecting === undefined) this.interruptDisplay(false);
    this.leaveDisplay();
    this.initialPicture = false;
    // A pending selection already started its deadline, even if the confirmation arrived late.
    if (this.streaming()) this.deadline(15000);
    this.selecting = undefined;
    this.selectedId = receiptId;
    this.state.screen = index;
    this.frames = 0;
    this.localFps = 0;
    this.hostFps = 0;
    this.state.fps = 0;
    this.beginDisplaySwitch();
    this.pictureQueued = false;
    this.timeout.clearStartup();
    this.binary?.changeDisplay(true);
    this.awaitPicture();
    if (this.waitingForWake()) {
      this.allowWake();
      // A static desktop may have sent its only picture before the display list caught up.
      if (restored && !this.binary?.separateVideo && !this.state.numberedLock) this.recoverPicture('refresh');
    } else if (this.timeout.requestAfterUnlock) this.timeout.requestAfterUnlock();
    else this.recoverPicture('display');
  }

  private awaitPicture(resuming?: DisplayInterruption, covering = false): void {
    this.clearDecodeRetry();
    if (this.interruption) this.interruption.awaitingDraw = resuming !== undefined;
    const presented = (): void => {
      if (this.closed || this.missingDisplay || this.selecting !== undefined || this.presentation !== presented) return;
      if (this.interruption !== resuming || (this.state.lockCover && !this.pictureQueued)) return;
      // An older host's lock lets a picture from before the check through. It proves nothing.
      if (this.permissionCheck?.awaitingDraw) this.permissionCheck = undefined;
      this.state.lockCover = false;
      if (this.state.notice === 'screen_locked') this.state.notice = '';
      if (resuming) {
        this.interruption = undefined;
        if (this.state.notice === 'display_asleep' || this.state.notice === 'capture_failed') this.state.notice = '';
      }
      this.clearDecodeRetry();
      this.presentation = undefined;
      if (this.pictureQueued) this.binary?.pictureAccepted();
      const id = this.selectedId ?? displayId(this.displays.get(this.state.screen));
      const unique = Array.from(this.displays.values()).filter(row => displayId(row) === id).length > 1 ?
        undefined : id;
      if (unique !== this.choices.displayId || (this.returning ? unique === undefined :
        this.state.screen !== this.choices.screen)) this.choices.view = undefined;
      this.returning = false;
      this.choices.screen = this.state.screen;
      this.choices.listed = this.displays.size > 0;
      this.choices.displayId = unique;
      if (this.streaming() && !this.initialPicture) {
        this.timeout.stop();
        if (this.permissionCheck) this.waitForPermissionPicture();
        this.publish();
        return;
      }
      this.initialPicture = false;
      this.reportedId = this.selectedId ?? displayId(this.displays.get(this.state.screen));
      this.selectedId = undefined;
      this.reportedScreen = this.state.screen;
      this.updateNotice('display_ready');
      this.live();
      if (this.permissionCheck) this.waitForPermissionPicture();
    };
    this.presentation = presented;
    this.output.resetDisplay(presented, covering || resuming !== undefined);
  }

  selectDisplay(index: number): void {
    if (this.closed || !this.ready || !this.state.screens.includes(index)) return;
    if (this.missingDisplay && this.binary?.separateVideo) {
      if (!this.state.canSwitchDisplay) return;
    } else if ((!this.streaming() && !this.returning) || (index === this.state.screen && this.selecting === undefined)) return;
    this.returning = false;
    this.requestDisplay(index);
  }

  private requestDisplay(index: number): void {
    this.leaveDisplay();
    if (this.binary) this.releaseButtons();
    this.selecting = index;
    this.rollingBack = false;
    this.selectedId = displayId(this.displays.get(index));
    this.needsDisplayReport = false;
    this.beginDisplaySwitch();
    this.timeout.clearStartup();
    if (!this.missingDisplay || !this.binary?.separateVideo) this.deadline(15000);
    this.publish();
    if (this.binary) this.send(this.binary.selectDisplay(index));
    else if (this.legacy) {
      this.release();
      void this.writeLegacyDisplay();
    }
  }

  // Serialize writes so an older selection cannot land after the corrected one.
  private async writeLegacyDisplay(): Promise<void> {
    this.displayRevision++;
    if (this.writingDisplay) return;
    while (this.selecting !== undefined && !this.needsDisplayReport) {
      const index = this.selecting;
      const revision = this.displayRevision;
      this.writingDisplay = true;
      const reply = record(await this.client!.selectDisplay(this.id, index).catch(() => undefined));
      this.writingDisplay = false;
      if (this.closed) return;
      if (revision !== this.displayRevision) continue;
      if (reply && display(reply.activeDisplayIndex)) {
        const id = displayId(record(reply.display));
        if (reply.activeDisplayIndex !== index || this.needsDisplayReport || this.selecting !== index ||
            (this.selectedId !== undefined && id !== undefined && id !== this.selectedId)) return;
        const receiptId = this.selectedId ?? id;
        const target: DesktopEvent = { index, id: receiptId };
        this.display.report(index, [target]);
        const restored = this.restoreMissingDisplay(index);
        this.changeDisplay(index, restored, receiptId);
      } else {
        this.rollingBack = true;
        this.selectedId = undefined;
        this.restoreDisplay();
      }
      this.publish();
      return;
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
    this.permissionCheck = undefined;
    this.stopAudio();
    this.resetClipboard();
    this.sharesClipboard = false;
    this.supportsCursorImages = false;
    this.output.cursorImagesReset?.();
    this.state.askingHost = false;
    this.answer(false);
    this.timeout.stop();
    this.timeout.clearStartup();
    this.clearDecodeRetry();
    clearInterval(this.ping);
    clearTimeout(this.fpsRefresh);
    this.fpsRefresh = undefined;
    this.early = [];
    this.earlyVideo = [];
    this.acks.reset();
    this.state.phase = 'stopped';
    this.state.media = false;
    this.updateNotice('display_ready');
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
    if (this.timer !== undefined && this.nowMs() >= this.fullUntil && this.reachable()) this.wait(0);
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
