import type { RemoteDesktopClipboardPart } from './RemoteDesktopClipboard';
import type { ViewerTrace } from './ViewerTrace';
import type { RdNode, RdSwitch } from '../protocol/RdCatalog';
import { encodeHex } from '../crypto/BaseEncoding';
import { currentCryptoPrimitives } from '../crypto/Primitives';
import { ClientDataLane, DataLaneCancelled, DataLaneFailure, DataLaneForbidden, DataLaneUnsupported } from './ClientDataLane';
import type { DataLaneOptions } from './ClientDataLane';
import { DATA_LANE_FEATURE, LaneRequestError } from './DataLane';
import { ViewerPathLost } from './ViewerDial';
import type { MuxStream } from './StreamMux';
import { RemoteDesktopMedia } from './RemoteDesktopMedia';
import type { DesktopMediaOptions } from './DesktopMediaLine';
import { RemoteDesktopAudioLane } from './RemoteDesktopAudioLane';
import type { DesktopAudioSink } from './RemoteDesktopAudioLane';
import { RemoteDesktopClipLane } from './RemoteDesktopClipLane';
import type { DesktopClipSink } from './RemoteDesktopClipLane';
import { IMAGE_CAPABILITY } from './RemoteDesktopClip';
import { REMOTE_DESKTOP_CURSOR_IMAGE_CAPABILITY, parseRemoteDesktopCursorImage } from './RemoteDesktopCursorImage';
import {
  REMOTE_DESKTOP_AUDIO_MUTE_CAPABILITY, hasRemoteDesktopMuteCapability, parseRemoteDesktopMuteStatus,
} from './RemoteDesktopMute';
import {
  encodeRemoteDesktopControlMessage, parseAvcConfiguration, REMOTE_DESKTOP_VIDEO_HEADER_BYTES,
  RemoteDesktopControlDecoder, RemoteDesktopFrameGate, RemoteDesktopReceiveAckScheduler,
  RemoteDesktopVideoStreamDecoder,
} from './RemoteDesktopBinary';
import type { RemoteDesktopReceiveAck, RemoteDesktopVideoPacket } from './RemoteDesktopBinary';
import {
  pluginSupportsRemoteDesktopInputReleaseAll, RemoteDesktopKeyTracker, sanitizeRemoteDesktopInputEvent,
} from './RemoteDesktopInput';
import type { RemoteDesktopInputEvent, RemoteDesktopMode, RemoteDesktopMouseButton } from './RemoteDesktopInput';

import { RD_PLUGIN_ID } from './RdRelay';

export const REMOTE_DESKTOP_PLUGIN_ID = RD_PLUGIN_ID;

function newViewerId(): string {
  return 'rd_' + encodeHex(currentCryptoPrimitives().randomBytes(8));
}
export type RemoteDesktopQuality = 'auto' | 'smooth' | 'crisp' | 'native';

export const REMOTE_DESKTOP_REPLACES = 'remote-desktop-replaces';

export interface RemoteDesktopOpenParams {
  replaces?: string;
  mode: RemoteDesktopMode;
  takeOver?: boolean;
  quality?: RemoteDesktopQuality;
  codec?: 'h264' | 'jpeg';
  displayIndex?: number;
  mapPrimaryModifier?: boolean;
  localCursor?: boolean;
}

function openParams(params: RemoteDesktopOpenParams, readsReplaces = false): Record<string, unknown> {
  if ((params.mode !== 'control' && params.mode !== 'view') ||
    (params.quality !== undefined && !['auto', 'smooth', 'crisp', 'native'].includes(params.quality)) ||
    (params.codec !== undefined && params.codec !== 'h264' && params.codec !== 'jpeg') ||
    (params.displayIndex !== undefined && !displayIndex(params.displayIndex))) {
    throw new RangeError('Invalid desktop parameters');
  }
  const meta: DesktopEvent = {
    mode: params.mode,
    codec: params.codec, displayIndex: params.displayIndex, mapPrimaryModifier: params.mapPrimaryModifier,
    localCursor: params.localCursor ?? true,
  };
  if (params.quality !== undefined) meta.quality = params.quality;
  if (readsReplaces && params.replaces && /^rd_[0-9a-f]{16}$/.test(params.replaces)) meta.replaces = params.replaces;
  else if (params.takeOver) meta.takeOver = true;
  return meta;
}

function displayIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 15;
}

export type DesktopEvent = Record<string, unknown>;

/** Video only carries the index. A new ID at the same index invalidates the old decoder too. */
export class RemoteDesktopDisplayTarget {
  private index?: number;
  private id?: number;
  private numbered = false;

  report(index: number, displays: unknown): boolean {
    const switched = this.index !== index;
    if (this.index !== undefined && switched) this.numbered = true;
    if (switched) this.id = undefined;
    this.index = index;
    if (Array.isArray(displays) && displays.length) this.numbered = true;
    const replaced = this.replaced(displays);
    return switched || replaced;
  }

  // A status update can replace a monitor, but cannot confirm a selection.
  replaced(displays: unknown): boolean {
    if (this.index === undefined || !Array.isArray(displays)) return false;
    for (const item of displays) {
      if (!item || typeof item !== 'object') continue;
      const row = item as DesktopEvent;
      const id = row.id;
      if (row.index !== this.index || typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0) continue;
      const replaced = this.id !== undefined && this.id !== id;
      this.id = id;
      return replaced;
    }
    return false;
  }

  accepts(index: number): boolean {
    // Older hosts may advertise a nonzero index but send the only stream on zero.
    return this.index === undefined || this.index === index || (!this.numbered && index === 0);
  }
}

export interface RemoteDesktopSink {
  media?: DesktopMediaOptions;
  quality?: () => RemoteDesktopQuality | undefined;
  onMedia?: (active: boolean) => void;
  discardPictures?: () => void;
  images?: DesktopClipSink;
  trace?: ViewerTrace;
  language?: string;
  consent?: (node: string) => Promise<boolean>;
  withdraw?: () => void;
  onPaired?: (session: RemoteDesktopBinarySession) => void;
  waitingForDisplay?: () => boolean;
  waitingForDraw?: () => boolean;
  onControl: (message: DesktopEvent) => void;
  onVideo: (packet: RemoteDesktopVideoPacket) => void;
  afterSeq?: () => number;
  onRecoveryDelay?: (ms: number) => void;
  onClose: (error?: Error, hasLine?: boolean) => void;
  attaching?: (id: string, replacing: boolean) => void;
  canReclaim?: (ready: DesktopEvent) => boolean;
  keepViewOnly?: () => void;
  preferred?: RdNode;
  switchTo?: RdSwitch;
  decoderQueueDepth: () => number;
  nowUs: () => number;
  pluginVersion?: string;
}

// This adapter must stay bound to one authenticated connection and never retry RPCs on a new route.
export interface DesktopControlLink {
  readonly hostId: string;
  hostAnswers?: () => Promise<boolean>;
  readonly features: readonly string[];
  readonly route: 'direct' | 'ownRelay' | 'p2p' | 'cloud' | 'offline';
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
}

export class RemoteDesktopDisabled extends Error {}

// Only status is safe on a restricted control link. A failed binary dial never enables legacy RPCs.
export class RemoteDesktopClient {
  private readonly link: DesktopControlLink;
  private viewer = '';
  private controls = false;
  private modeRevision = 0;

  constructor(link: DesktopControlLink) {
    this.link = link;
  }

  status(): Promise<unknown> {
    return this.link.request('remoteDesktop.status', {});
  }

  async confirmsDisabled(): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const status = await Promise.race([this.status(), new Promise<null>(resolve => {
        timer = setTimeout((): void => resolve(null), 2000);
      })]);
      return (status as Record<string, unknown> | null)?.enabled === false;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async open(options: DataLaneOptions, params: RemoteDesktopOpenParams,
    sink: RemoteDesktopSink): Promise<RemoteDesktopBinarySession> {
    try {
      return await RemoteDesktopBinarySession.dial(this.link, options, params, sink);
    } catch (error) {
      if (error instanceof DataLaneFailure && await this.confirmsDisabled()) {
        throw new RemoteDesktopDisabled('Desktop sharing is disabled on this host');
      }
      throw error;
    }
  }

  private legacy(method: string, params: Record<string, unknown>): Promise<unknown> {
    if ((this.link.route !== 'direct' && this.link.route !== 'ownRelay') ||
      this.link.features.includes(DATA_LANE_FEATURE)) {
      return Promise.reject(new Error('Legacy desktop transport is not available'));
    }
    return this.link.request('remoteDesktop.' + method, params);
  }

  async openLegacy(params: RemoteDesktopOpenParams): Promise<unknown> {
    const result = await this.legacy('open', openParams(params)) as DesktopEvent;
    this.viewer = typeof result?.viewerId === 'string' ? result.viewerId : '';
    this.legacyMode(this.viewer, params.mode === 'control' && result?.mode === 'control' ? 'control' : 'view');
    return result;
  }

  legacyMode(viewerId: string, mode: RemoteDesktopMode): void {
    if (viewerId !== this.viewer) return;
    this.modeRevision++;
    this.controls = mode === 'control' && viewerId.length > 0;
  }

  close(viewerId: string): Promise<unknown> {
    if (viewerId === this.viewer) {
      this.legacyMode(viewerId, 'view');
      this.viewer = '';
    }
    return this.legacy('close', { viewerId });
  }

  private async changeMode(viewerId: string, mode: RemoteDesktopMode, takeOver: boolean): Promise<unknown> {
    if (!viewerId || viewerId !== this.viewer) throw new Error('Unknown desktop viewer');
    this.legacyMode(viewerId, 'view');
    const revision = this.modeRevision;
    const reply = await (takeOver ? this.legacy('takeOver', { viewerId }) :
      this.legacy('setMode', { viewerId, mode })) as DesktopEvent;
    if (revision === this.modeRevision && mode === 'control' && reply?.mode === 'control') {
      this.legacyMode(viewerId, 'control');
    }
    return reply;
  }

  takeOver(viewerId: string): Promise<unknown> { return this.changeMode(viewerId, 'control', true); }
  setMode(viewerId: string, mode: RemoteDesktopMode): Promise<unknown> {
    return this.changeMode(viewerId, mode, false);
  }
  selectDisplay(viewerId: string, index: number): Promise<unknown> {
    if (!displayIndex(index)) return Promise.reject(new RangeError('Invalid display'));
    return this.legacy('selectDisplay', { viewerId, displayIndex: index });
  }
  setQuality(viewerId: string, quality: RemoteDesktopQuality): Promise<unknown> {
    return this.legacy('setQuality', { viewerId, quality });
  }
  pause(viewerId: string, paused: boolean): Promise<unknown> { return this.legacy('pause', { viewerId, paused }); }
  requestKeyframe(viewerId: string): Promise<unknown> { return this.legacy('requestKeyframe', { viewerId }); }
  ack(viewerId: string, seq: number, recvAtUs?: number, bytes?: number, decodeMs?: number): Promise<unknown> {
    return this.legacy('ack', { viewerId, seq, recvAtUs, bytes, decodeMs });
  }
  input(viewerId: string, input: RemoteDesktopInputEvent): Promise<unknown> {
    if (!this.controls || viewerId !== this.viewer) return Promise.reject(new Error('Desktop is view-only'));
    const event = sanitizeRemoteDesktopInputEvent(input);
    if (!event) return Promise.reject(new RangeError('Invalid desktop input'));
    return this.legacy('input', { viewerId, event });
  }
  releaseAll(viewerId: string): Promise<unknown> { return this.legacy('releaseAll', { viewerId }); }
}

// Only the selected pair of streams may publish to the page. Keep control messages local
// while opening video, but act on a refusal immediately and carry read-only across paths.
class PendingViewer {
  controls: DesktopEvent[] = [];
  video?: MuxStream;
  error?: Error;
  hasLine = false;
  demoted = false;
}

export class RemoteDesktopBinarySession {
  readonly viewerId: string;
  readonly keys = new RemoteDesktopKeyTracker();
  private readonly sink: RemoteDesktopSink;
  private readonly lane: ClientDataLane;
  private readonly controlDecoder = new RemoteDesktopControlDecoder();
  private videoDecoder = new RemoteDesktopVideoStreamDecoder();
  private readonly audio: RemoteDesktopAudioLane;
  private readonly media?: RemoteDesktopMedia;
  private capped = false;
  private quality?: RemoteDesktopQuality;
  private controlQuality?: RemoteDesktopQuality;
  private video?: MuxStream;
  private videoRevision = 0;
  private acceptedRevision = 0;
  private activated = false;
  private videoSuspended = false;
  private replacing = false;
  private retryVideo?: ReturnType<typeof setTimeout>;
  private offersAudio = false;
  private offersMute = false;
  private paired = false;
  private offersImages = false;
  private offersCursorImages = false;
  private imageId = -1;
  private images?: RemoteDesktopClipLane;
  private gate = new RemoteDesktopFrameGate();
  private readonly acks = new RemoteDesktopReceiveAckScheduler();
  private control?: MuxStream;
  private pending?: PendingViewer;
  private ended = false;
  private mode: RemoteDesktopMode = 'view';
  private readonly display = new RemoteDesktopDisplayTarget();
  private previousUs = 0;
  private unsubscribe?: () => void;

  private constructor(lane: ClientDataLane, sink: RemoteDesktopSink, viewerId: string) {
    this.viewerId = viewerId;
    this.lane = lane;
    this.sink = sink;
    this.audio = new RemoteDesktopAudioLane(lane, viewerId);
    if (sink.media && lane.supportsMedia && (lane.route === 'direct' || lane.route === 'p2p')) {
      this.media = new RemoteDesktopMedia(lane, viewerId, sink.media, {
        now: () => sink.nowUs() / 1000,
        ping: id => this.enqueue({ type: 'session.ping', id, sentAtMs: 0 }),
        cursor: message => sink.onControl(message),
        show: packet => this.present(packet),
        overflow: () => {
          this.gate.lost(false);
          this.sink.discardPictures?.();
          this.requestRecovery();
        },
        changed: active => {
          this.acks.reset();
          if (!this.ended) sink.onMedia?.(active);
        },
      });
    }
  }

  get closed(): boolean { return this.ended; }
  get node(): RdNode | undefined { return this.lane.node; }
  get separateVideo(): boolean { return this.media !== undefined; }
  get canListen(): boolean { return this.offersAudio && !this.ended && !this.pending; }
  get canMuteThere(): boolean { return this.offersMute && !this.ended && !this.pending; }

  listen(sink?: DesktopAudioSink): void {
    this.audio.listen(this.canListen ? sink : undefined);
  }

  muteThere(on: boolean): Promise<void> {
    if (typeof on !== 'boolean') return Promise.reject(new RangeError('Invalid mute request'));
    if (!this.canMuteThere) return Promise.reject(new Error('Remote mute is not supported'));
    if (this.mode !== 'control') return Promise.reject(new Error('Desktop is view-only'));
    return this.send({ type: REMOTE_DESKTOP_AUDIO_MUTE_CAPABILITY, on });
  }

  private syncImages(): void {
    if (!this.offersImages) {
      this.images?.close();
      this.images = undefined;
    } else if (this.paired && !this.ended && !this.images && this.sink.images) {
      this.images = new RemoteDesktopClipLane(this.lane, this.viewerId, this.sink.images,
        () => this.sink.nowUs() / 1000, id => this.send({ type: 'clipboard.target', id }),
        () => { this.imageId = (this.imageId + 2) >>> 0; return this.imageId; });
      void this.images.connect();
    }
  }

  static async dial(link: DesktopControlLink, options: DataLaneOptions, params: RemoteDesktopOpenParams,
    sink: RemoteDesktopSink): Promise<RemoteDesktopBinarySession> {
    if (link.hostId !== options.host.id) throw new Error('Different desktop host');
    const modern = link.features.includes(REMOTE_DESKTOP_REPLACES);
    const hostAnswers = modern ? undefined : link.hostAnswers;
    const meta = openParams(params, modern);
    let session: RemoteDesktopBinarySession | undefined;
    const attach = async (lane: ClientDataLane): Promise<void> => {
      const id = lane.nodeViewerId ?? newViewerId();
      const candidate = new RemoteDesktopBinarySession(lane, sink, id);
      const pending = new PendingViewer();
      candidate.pending = pending;
      sink.attaching?.(id, !!meta.replaces);
      try {
        pending.video = await candidate.openStreams(meta, options.signal);
        session = candidate;
      } catch (cause) {
        // Retiring the node can close control before the video rejection reaches this catch.
        if (cause instanceof LaneRequestError && cause.code !== 'timeout') throw cause;
        const error = pending.error ?? (cause instanceof Error ? cause : new Error('Desktop setup failed'));
        if (options.signal?.aborted || error instanceof DataLaneCancelled || error instanceof DataLaneForbidden ||
          error instanceof DataLaneUnsupported || (error instanceof LaneRequestError && error.code !== 'timeout')) throw error;
        const problem = error instanceof DataLaneFailure ? error : undefined;
        const refused = problem !== undefined && (problem.nodeEnd === 'refused' || problem.relay !== 'node-failed');
        if (!refused && hostAnswers && (problem?.nodeEnd === 'left' || pending.hasLine) &&
          await hostAnswers().catch(() => false)) throw new DataLaneForbidden();
        // The host may never have seen this candidate. Keep naming the same viewer until both streams open.
        meta.takeOver = undefined;
        if (modern && meta.replaces === undefined) meta.replaces = id;
        if (pending.demoted || pending.controls.some(e =>
          e.type === 'session.ready' && e.mode !== 'control' && !sink.canReclaim?.(e))) {
          meta.mode = 'view';
          if (!pending.demoted) sink.keepViewOnly?.();
        }
        if (refused) throw error;
        throw new ViewerPathLost(error);
      }
    };
    await ClientDataLane.dial(options, {
      viewerId: newViewerId(), freshId: newViewerId, consent: sink.consent, withdraw: sink.withdraw,
      language: sink.language, preferred: sink.preferred, switchTo: sink.switchTo, hostAnswers, attach,
    });
    if (!session) throw new DataLaneCancelled();
    session.activate();
    return session;
  }

  private activate(): void {
    const pending = this.pending;
    if (!pending?.video || this.ended) throw pending?.error ?? new DataLaneCancelled();
    this.pending = undefined;
    this.sink.onPaired?.(this);
    for (const message of pending.controls) {
      if (this.ended) return;
      this.sink.onControl(message);
    }
    this.attachVideo(pending.video);
    this.paired = true;
    this.syncImages();
  }

  static async attach(lane: ClientDataLane, params: Record<string, unknown>, sink: RemoteDesktopSink,
    signal?: DataLaneOptions['signal'], viewerId: string = newViewerId()): Promise<RemoteDesktopBinarySession> {
    const session = new RemoteDesktopBinarySession(lane, sink, viewerId);
    const video = await session.openStreams(params, signal);
    session.attachVideo(video);
    session.paired = true;
    session.syncImages();
    return session;
  }

  private async openStreams(params: Record<string, unknown>, signal?: DataLaneOptions['signal']): Promise<MuxStream> {
    this.unsubscribe = signal?.onCancel((): void => this.close(new DataLaneCancelled()));
    try {
      if (signal?.aborted) throw new DataLaneCancelled();
      const viewerId = this.viewerId;
      const pluginId = REMOTE_DESKTOP_PLUGIN_ID;
      const controlMeta: DesktopEvent = { ...params, viewerId, clipboard: true, cursorImages: true };
      this.quality = params.quality as RemoteDesktopQuality | undefined;
      this.controlQuality = this.currentQuality();
      if (this.controlQuality !== undefined) controlMeta.quality = this.controlQuality;
      else delete controlMeta.quality;
      if (this.media) controlMeta.media = true;
      const control = await this.lane.openStream({ kind: 'plugin', pluginId, channel: 'rd/control' },
        { initWindow: 256 * 1024, meta: controlMeta });
      this.sink.trace?.mark('control');
      this.control = control;
      this.watch(control, bytes => this.receiveControl(bytes));
      const video = await this.openVideo();
      this.sink.trace?.mark('video');
      if (this.closed) throw new Error('Desktop closed during setup');
      return video;
    } catch (error) {
      this.close(error instanceof Error ? error : new Error('Failed to open desktop'));
      if (signal?.aborted) throw new DataLaneCancelled();
      throw error;
    }
  }

  private currentQuality(): RemoteDesktopQuality | undefined {
    return this.sink.quality ? this.sink.quality() : this.quality;
  }

  private syncQuality(): void {
    const quality = this.currentQuality();
    if (quality === undefined || this.controlQuality === quality) return;
    this.controlQuality = quality;
    this.enqueue({ type: 'session.setQuality', quality });
  }

  private needsCap(): boolean {
    return !!this.media && (this.currentQuality() ?? 'auto') === 'auto' && this.sink.media?.metered?.() === true;
  }

  private async openVideo(): Promise<MuxStream> {
    // Both the route race and the host ACK can span a network or quality change.
    while (!this.ended) {
      this.syncQuality();
      const revision = this.videoRevision;
      const capped = this.needsCap();
      const meta: DesktopEvent = { viewerId: this.viewerId };
      if (this.media) meta.media = true;
      if (capped) meta.maxBitrateBps = 4000000;
      const stream = await this.lane.openStream(
        { kind: 'plugin', pluginId: REMOTE_DESKTOP_PLUGIN_ID, channel: 'rd/video' },
        { initWindow: 1024 * 1024, meta });
      if (!this.ended) this.syncQuality();
      if (this.videoSuspended) return stream;
      if (!this.ended && revision === this.videoRevision && capped === this.needsCap()) {
        this.capped = capped;
        this.acceptedRevision = revision;
        return stream;
      }
      if (!stream.closed) void stream.cancel().catch(() => {});
    }
    throw new DataLaneCancelled();
  }

  private attachVideo(stream: MuxStream): void {
    this.activated = true;
    if (!this.ended) this.syncQuality();
    if (this.ended || this.videoSuspended || this.acceptedRevision !== this.videoRevision || this.capped !== this.needsCap()) {
      if (!stream.closed) void stream.cancel().catch(() => {});
      if (!this.ended) this.refreshVideo();
      return;
    }
    this.video = stream;
    this.watch(stream, bytes => this.receiveVideo(bytes), true);
  }

  private replaceVideo(): void {
    if (!this.media || this.ended) return;
    // The host may retire the old port before acknowledging the replacement.
    // Invalidate both the reader and its close listener before doing any I/O.
    const old = this.video;
    this.video = undefined;
    this.videoRevision++;
    this.media.replaceVideo();
    this.acks.reset();
    this.gate.lost(false);
    this.videoDecoder = new RemoteDesktopVideoStreamDecoder();
    if (old && !old.closed) void old.cancel().catch(() => {});
    this.refreshVideo();
  }

  private refreshVideo(): void {
    if (!this.activated || this.ended || this.replacing || this.videoSuspended) return;
    clearTimeout(this.retryVideo);
    this.replacing = true;
    void this.openVideo().then(stream => {
      this.replacing = false;
      this.attachVideo(stream);
    }, () => {
      this.replacing = false;
      // Failure to replace video must never tear down the viewer's control stream.
      if (!this.ended && !this.lane.closed) this.retryVideo = setTimeout(() => this.refreshVideo(), 3000);
    });
  }

  private watch(stream: MuxStream, read: (bytes: Uint8Array) => void, video = false): void {
    const current = (): boolean => !this.ended && (!video || this.video === stream);
    stream.onData(bytes => {
      if (!current()) return;
      try {
        read(bytes);
        stream.consume(bytes.length);
      } catch (error) {
        this.close(error instanceof Error ? error : new Error('Invalid desktop data'));
      }
    });
    stream.onEnd(() => { if (current()) this.close(undefined, !this.lane.closed); });
    stream.onClose(error => { if (current()) this.close(error, !this.lane.closed); });
  }

  private receiveControl(bytes: Uint8Array): void {
    const result = this.controlDecoder.push(bytes);
    if (result.ok === false) throw new Error(result.message);
    for (const raw of result.messages) {
      if (this.ended) break;
      const message = raw as Record<string, unknown>;
      const type = message.type;
      if (type === 'session.ready' || type === 'mode.changed' || type === 'session.closed') {
        if (message.viewerId !== this.viewerId) throw new Error('Unexpected desktop viewer');
      }
      if (type === 'session.ready' || type === 'displays.changed') {
        const index = message.activeDisplayIndex;
        if (!displayIndex(index)) throw new Error('Invalid desktop display');
        if (this.display.report(index, message.displays)) this.gate.lost(false);
      }
      if (type === 'cursor.image') {
        if (!this.offersCursorImages || !parseRemoteDesktopCursorImage(message)) continue;
      }
      if (type === 'cursor.state' && !this.offersCursorImages && message.image !== undefined) {
        delete message.image;
      }
      if (type === 'audio.mute.state') {
        if (!this.offersMute || !parseRemoteDesktopMuteStatus(message)) continue;
      }
      if (this.media && !this.media.control(message)) continue;
      if (type === 'session.ready' || type === 'mode.changed') {
        if (type === 'session.ready') {
          this.offersAudio = Array.isArray(message.capabilities) && message.capabilities.includes('audio.listen');
          this.offersMute = hasRemoteDesktopMuteCapability(message.capabilities);
          this.offersImages = message.clipboard === true && Array.isArray(message.capabilities) &&
            message.capabilities.includes(IMAGE_CAPABILITY);
          this.offersCursorImages = Array.isArray(message.capabilities) &&
            message.capabilities.includes(REMOTE_DESKTOP_CURSOR_IMAGE_CAPABILITY);
          this.syncImages();
          if (!this.offersAudio) this.audio.listen();
        }
        this.mode = message.mode === 'control' ? 'control' : 'view';
        if (this.mode === 'view') this.keys.clear();
        // A cut or background pause closes the page before the pending video open rejects.
        // A ready message alone may still name our previous viewer as the controller.
        if (type === 'mode.changed' && this.mode === 'view') {
          if (this.pending) this.pending.demoted = true;
          this.sink.keepViewOnly?.();
        }
      }
      if (this.pending) {
        if (type === 'session.closed' || (type === 'notice' && message.code === 'permission_lost')) {
          this.sink.onControl(message);
          this.close(new DataLaneForbidden());
          return;
        }
        // Transient cursor and statistics updates can arrive at frame rate before video is ready.
        if (type === 'cursor.state' || type === 'session.stats') {
          const prior = this.pending.controls.findIndex(event => event.type === type);
          if (prior >= 0) this.pending.controls.splice(prior, 1);
        }
        if (this.pending.controls.length >= 32) throw new Error('Too many early desktop messages');
        this.pending.controls.push(message);
      } else {
        this.sink.onControl(message);
        if (type === 'session.closed') this.close();
      }
    }
  }

  private send(message: Record<string, unknown>): Promise<void> {
    if (!this.control || this.ended) return Promise.reject(new Error('Desktop session closed'));
    return this.control.write(encodeRemoteDesktopControlMessage(this.media?.take(message) ?? message));
  }

  private sendBatch(messages: Record<string, unknown>[]): Promise<void> {
    if (!messages.length) return Promise.resolve();
    if (messages.length === 1) return this.send(messages[0]);
    if (!this.control || this.ended) return Promise.reject(new Error('Desktop session closed'));
    const encoded: Uint8Array[] = [];
    let total = 0;
    for (const message of messages) {
      const chunk = encodeRemoteDesktopControlMessage(this.media?.take(message) ?? message);
      encoded.push(chunk);
      total += chunk.length;
    }
    const combined = new Uint8Array(total);
    let offset = 0;
    for (const chunk of encoded) {
      combined.set(chunk, offset);
      offset += chunk.length;
    }
    return this.control.write(combined);
  }

  private enqueue(message: Record<string, unknown>): void {
    void this.send(message).catch((error: Error): void => this.close(error));
  }

  private sendAcks(acks: RemoteDesktopReceiveAck[]): void {
    for (const ack of acks) this.enqueue({ type: 'video.ack', ...ack });
  }

  private receiveVideo(bytes: Uint8Array): void {
    const revision = this.videoRevision;
    this.images?.pace.picture(bytes.byteLength);
    const result = this.videoDecoder.push(bytes);
    if (result.ok === false) throw new Error(result.message);
    for (const packet of result.packets) {
      if (this.ended || revision !== this.videoRevision) break;
      const now = this.sink.nowUs();
      if (!Number.isSafeInteger(now) || now < 0) throw new Error('Invalid receiver clock');
      this.previousUs = Math.max(now, this.previousUs);
      // Only rd/video passes here. A blocked frame cannot drain the decoder to
      // return credit, even when a media picture has already overtaken it.
      const target = this.display.accepts(packet.displayIndex);
      const immediate = !target || this.sink.waitingForDisplay?.() || this.gate.waitingForKey || this.media?.active;
      this.sendAcks(this.acks.onPacketReceived(packet.seq, this.previousUs,
        REMOTE_DESKTOP_VIDEO_HEADER_BYTES + packet.payload.length, immediate ? 0 : this.sink.decoderQueueDepth()));
      if (!target) continue;
      if (this.media) this.media.video(packet);
      else this.present(packet);
    }
  }

  private present(packet: RemoteDesktopVideoPacket): void {
    if (this.ended || !this.display.accepts(packet.displayIndex)) return;
    // An in-flight keyframe must not satisfy a pending request for a new decoder start.
    if (packet.seq <= (this.sink.afterSeq?.() ?? -1)) return;
    if (packet.kind === 'config' && !parseAvcConfiguration(packet.payload)) {
      this.gate.lost(false);
      this.requestRecovery();
    } else if (this.gate.admit(packet.kind) === 'skip') {
      this.requestRecovery();
    } else {
      this.sink.onVideo(packet);
      if (packet.kind === 'key' || packet.kind === 'delta') this.pictureAccepted();
    }
  }

  // Wait for the confirmed screen's first draw without delaying video credit.
  pictureAccepted(): void {
    if (!this.sink.waitingForDisplay?.() && !this.sink.waitingForDraw?.()) this.media?.presented();
  }

  requestRecovery(): void {
    if (!this.gate.waitingForKey) return;
    const delay = this.requestPicture();
    if (delay > 0) this.sink.onRecoveryDelay?.(delay);
  }

  // A fresh picture can be needed even with valid H.264 references.
  requestPicture(): number {
    const now = this.sink.nowUs() / 1000;
    if (!this.gate.shouldRequestKeyframe(now, true)) return this.gate.requestDelayMs(now);
    this.enqueue({ type: 'video.requestKeyframe' });
    return 0;
  }

  decoderDrained(): void {
    this.sendAcks(this.acks.onDecoderQueueDrained(this.sink.decoderQueueDepth()));
  }

  // A request made before confirmation could only recover the previous decoder.
  requestDisplayPicture(): void {
    this.gate = new RemoteDesktopFrameGate();
    this.requestRecovery();
  }

  // The viewer resolves display identity and temporary loss, including notices
  // delivered before the first video stream can be attached.
  changeDisplay(available: boolean): void {
    if (!this.media || (!available && this.videoSuspended)) return;
    this.videoSuspended = !available;
    this.replaceVideo();
  }

  displayStatus(displays: unknown): void {
    if (this.display.replaced(displays)) this.gate.lost(false);
  }

  mediaOverflow(): void {
    this.media?.overflow();
  }

  decoded(seq: number, decodeMs: number): void {
    this.decoderDrained();
    if (!this.acks.deferredCount && Number.isFinite(decodeMs) && decodeMs >= 0 &&
      (!this.media || this.media.reportDecode())) {
      this.enqueue({ type: 'video.ack', seq, decodeMs });
    }
  }

  decodeFailed(): void {
    this.gate.lost();
    this.decoderDrained();
    this.requestRecovery();
  }

  clipboard(part: RemoteDesktopClipboardPart): Promise<void> {
    if (this.mode !== 'control') return Promise.reject(new Error('Desktop is view-only'));
    return this.send(part);
  }

  input(value: RemoteDesktopInputEvent): Promise<void> {
    if (this.mode !== 'control') return Promise.reject(new Error('Desktop is view-only'));
    const event = sanitizeRemoteDesktopInputEvent(value);
    if (!event) return Promise.reject(new RangeError('Invalid desktop input'));
    this.keys.recordEvent(event);
    const sent = this.send({ type: 'input', event });
    if (event.kind === 'text' ||
      ((event.kind === 'key' || event.kind === 'mouseButton') && event.action !== 'up')) this.images?.input(sent);
    return sent;
  }

  async releaseAll(buttons: readonly RemoteDesktopMouseButton[] = []): Promise<void> {
    const events = this.keys.releaseAll();
    if (this.mode !== 'control') return;
    if (pluginSupportsRemoteDesktopInputReleaseAll(this.sink.pluginVersion)) {
      await this.send({ type: 'input.releaseAll' });
    } else {
      const messages: Record<string, unknown>[] = [];
      for (const button of buttons) {
        const up = sanitizeRemoteDesktopInputEvent({ kind: 'mouseButton', button, action: 'up' });
        if (up) messages.push({ type: 'input', event: up });
      }
      for (const event of events) {
        const clean = sanitizeRemoteDesktopInputEvent(event);
        if (clean) messages.push({ type: 'input', event: clean });
      }
      await this.sendBatch(messages);
    }
  }

  selectDisplay(index: number): Promise<void> {
    if (!displayIndex(index)) return Promise.reject(new RangeError('Invalid display'));
    const sent = this.releaseAll().then(() => {
      this.media?.reset();
      this.gate.lost(false);
      return this.send({ type: 'session.selectDisplay', displayIndex: index });
    });
    // The host retires older offers on selection, including store-only ones.
    this.images?.input(sent);
    return sent;
  }

  async setMode(mode: RemoteDesktopMode): Promise<void> {
    if (mode === 'view') {
      await this.releaseAll();
      this.mode = 'view';
    }
    this.media?.reset();
    await this.send({ type: 'session.setMode', mode });
  }

  setPrivacy(on: boolean): Promise<void> { return this.send({ type: 'session.setPrivacy', on }); }
  takeOver(): Promise<void> {
    this.media?.reset();
    return this.send({ type: 'session.takeOver' });
  }
  setQuality(quality: RemoteDesktopQuality): Promise<void> {
    this.quality = quality;
    this.controlQuality = quality;
    this.media?.reset();
    const sent = this.send({ type: 'session.setQuality', quality });
    if (this.video && this.capped !== this.needsCap()) this.replaceVideo();
    return sent;
  }
  setLocalCursor(localCursor: boolean): Promise<void> { return this.send({ type: 'session.setLocalCursor', localCursor }); }
  ping(id: number): Promise<void> { return this.send({ type: 'session.ping', id, sentAtMs: this.sink.nowUs() / 1000 }); }
  pause(paused: boolean): Promise<void> {
    this.media?.pause(paused);
    return this.send({ type: 'video.pause', paused });
  }

  close(error?: Error, hasLine = false): void {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.retryVideo);
    this.media?.close();
    this.audio.listen();
    this.images?.close();
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.keys.clear();
    this.acks.reset();
    this.lane.close(error);
    if (this.pending) {
      this.pending.error = error;
      this.pending.hasLine = hasLine;
    } else this.sink.onClose(error, hasLine);
  }
}
