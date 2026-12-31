import { deviceMovieIO } from '../yuyu/DeviceMovie';
import { devicePreviewText } from '../yuyu/YuyuDeviceText';
import { systemDateTime } from '@kit.BasicServicesKit';
import { util } from '@kit.ArkTS';
import { createDeviceDecoder, VideoDecoder } from 'libyuyu_rd_native.so';
import { DeviceVideoController } from '../components/DeviceVideoController';
import { HostCallError, HostRequestNotStarted, isUnsentHostRequest } from '../state/HostSessions';
import { APP_INACTIVE_PRIVACY_KEY, HOST_FOREGROUND_KEY } from '../entryability/EntryAbility';
import { emptySecuritySnapshot, SECURITY_LOCK_STATE_KEY, SecurityLockSnapshot } from '../state/SecurityLockStore';
import {
  clampNormalizedCoord,
  deviceVideoRotation,
  DeviceRecording,
  MobileDeviceAckCoalescer,
  MobileDevicePreview,
  MobileDeviceInputQueue,
  prepareMobileDeviceTextChunks,
} from '@yuyu/kit';
import type {
  DevicePicture,
  MovieResult,
  MobileDeviceAppearance,
  MobileDeviceButtonKind,
  MobileDeviceEnvironment,
  MobileDeviceInfo,
  MobileDeviceInput,
  MobileDeviceScreen,
} from '@yuyu/kit';
import { common } from '@kit.AbilityKit';
import { saveDeviceScreenshot, screenshotIO } from '../yuyu/DeviceScreenshot';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import type { AppStore, HostEventUnsubscribe } from '../state/AppStore';
import { mediaBytesToDataUrl } from '../state/MediaProtocol';
import { parseMobileDeviceWireEvent } from '../state/MobileDeviceProtocol';
import type { HostWireEvent } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { sessionStrings } from '../theme/SessionStrings';
import { terminalDevicesCopy } from '../theme/TerminalDevicesStrings';
import { ChoiceMenu } from '../components/ChoiceMenu';
import type { ChoiceMenuItem } from '../components/ChoiceMenu';
import { YuyuIcon } from '../components/YuyuIcon';
import {
  DeviceKeysSheetView,
  DeviceSetupChecklistView,
  deviceDisconnectLabel,
  formatLiveCopy,
  SurfaceOperatorCard,
  SurfaceTapGuardBubble,
} from '../components/LiveSurfaceParts';
import { TurnDots } from '../components/TurnDots';
import { backSteps } from '../state/BackSteps';
import { BackArrow } from '../components/BackStep';

let deviceViewerWatchSeq: number = 0;

@Component
export struct DeviceViewerPage {
  @ObjectLink @Watch('syncVisibility') store: AppStore;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('syncVisibility') foreground: boolean = true;
  @StorageProp(APP_INACTIVE_PRIVACY_KEY) @Watch('syncVisibility') inactive: boolean = false;
  @StorageProp(SECURITY_LOCK_STATE_KEY) @Watch('syncVisibility') security: SecurityLockSnapshot = emptySecuritySnapshot();
  @Prop @Watch('onHostChanged') hostId: string = '';
  @Prop @Watch('onHostChanged') sessionId: string = '';
  @Prop @Watch('onDevicePropChanged') initialDevice: MobileDeviceInfo;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop embedded: boolean = false;
  @Prop hostName: string = '';
  @Prop agentName: string = '';
  @Prop fullSessionId: string = '';
  @Prop environment: MobileDeviceEnvironment | null = null;
  @State private device: MobileDeviceInfo = {
    id: '',
    platform: 'ios',
    kind: 'simulator',
    name: '',
    state: 'booted',
    problems: [],
    input: true,
    bootedByHost: false,
  };
  @State private screen: MobileDeviceScreen | null = null;
  @State private liveVideo: boolean = false;
  @State private fallbackReason: string = '';
  @State private streamState: 'starting' | 'live' | 'stopped' | 'error' = 'starting';
  @State private streamError: string = '';
  @State private frameDataUrl: string = '';
  @State private appearance: MobileDeviceAppearance | null = null;
  @State private keyboardOpen: boolean = false;
  @State private textDraft: string = '';
  @State private keysSheetOpen: boolean = false;
  @State private busy: boolean = false;
  @State private controlBusy: boolean = false;
  private controlGeneration: number = 0;
  private controlGuard?: () => boolean;
  @State private tapGuardOpen: boolean = false;
  private savingScreenshot: boolean = false;
  @State private recording: boolean = false;
  @State private savingMovie: boolean = false;
  @State private elapsed: number = 0;
  private movie?: DeviceRecording;
  private elapsedTimer: number = -1;

  @State private showSetupChecklist: boolean = false;
  @State private stageWidth: number = 280;
  @State private stageHeight: number = 580;
  @State private availableWidth: number = 320;
  @State private availableHeight: number = 620;
  private controller: DeviceVideoController = new DeviceVideoController();
  private decoder?: VideoDecoder;
  private preview: MobileDevicePreview | null = null;
  private unwatch?: () => void;
  private generation: number = 0;
  private route: string = '';
  private blocked: boolean = false;
  // Only chunks still in the local queue can be reclaimed when the preview pauses.
  private pendingText: string = '';
  private sendingText: MobileDeviceInput | null = null;
  private textNotice: '' | 'unsent' | 'unconfirmed' = '';
  @State private watching: boolean = false;
  private pendingSeed: string = '';
  private pendingAck: number = 0;
  private decoding: number = 0;
  private lastWatch: number = -1000;
  private keyTimer: number = -1;
  private decodeTimer: number = -1;
  private retryTimer: number = -1;
  private snapshotPending: boolean = false;
  private ackCoalescer: MobileDeviceAckCoalescer = new MobileDeviceAckCoalescer();
  private ackTimer: number = -1;
  private pollTimer: number = -1;
  private inputQueue: MobileDeviceInputQueue | null = null;
  private deviceListWatchToken: string = '';
  private watchedHostId: string = '';
  private isOnScreen: boolean = false;
  private unsub: HostEventUnsubscribe | null = null;
  onClose: () => void = () => {};
  onStart?: (device: MobileDeviceInfo) => void;
  onDeviceChange?: (next: MobileDeviceInfo) => void;

  private openedScope?: string;

  private sameServer(): boolean {
    return this.openedScope === this.store.hostViewScope;
  }

  aboutToAppear(): void {
    this.openedScope = this.store.hostViewScope;
    deviceViewerWatchSeq += 1;
    this.deviceListWatchToken = `device-viewer-${deviceViewerWatchSeq}`;
    this.isOnScreen = true;
    this.syncDeviceListWatch();
    this.device = this.initialDevice;
    this.showSetupChecklist = this.device.kind === 'physical' && this.device.problems.length > 0;
    this.controller.changed = (): void => this.syncVisibility();
    this.unsub = this.store.onHostEvent((hId: string, ev: HostWireEvent): void => {
      if (hId === this.hostId) this.handleHostEvent(ev);
    });
    this.syncVisibility();
  }

  onHostChanged(): void {
    if (!this.isOnScreen) return;
    this.syncDeviceListWatch();
    this.stopStream();
    this.sendingText = null;
    this.textNotice = '';
    this.textDraft = '';
    this.route = '';
    this.blocked = false;
    this.device = this.initialDevice;
    this.showSetupChecklist = this.device.kind === 'physical' && this.device.problems.length > 0;
    this.syncVisibility();
  }

  private releaseDeviceListWatch(): void {
    if (this.watchedHostId.length > 0 && this.deviceListWatchToken.length > 0) {
      this.store.releaseDeviceListWatch(this.watchedHostId, this.deviceListWatchToken);
      this.watchedHostId = '';
    }
  }

  private syncDeviceListWatch(): void {
    if (!this.isOnScreen || this.hostId.length === 0) {
      this.releaseDeviceListWatch();
      return;
    }
    if (this.watchedHostId.length > 0 && this.watchedHostId !== this.hostId) {
      this.releaseDeviceListWatch();
    }
    if (this.watchedHostId !== this.hostId) {
      this.watchedHostId = this.hostId;
      this.store.retainDeviceListWatch(this.hostId, this.deviceListWatchToken);
    }
  }

  onDevicePropChanged(): void {
    if (this.initialDevice.id !== this.device.id) {
      this.onHostChanged();
      return;
    }
    this.device = this.initialDevice;
    if (this.device.sessionId !== this.sessionId) this.fail(devicePreviewText(this.language).previewReleased);
    else this.syncVisibility();
  }

  aboutToDisappear(): void {
    this.isOnScreen = false;
    this.sendingText = null;
    this.textNotice = '';
    this.controller.changed = undefined;
    this.route = '';
    this.stopStream();
    this.releaseDeviceListWatch();
    this.unsub?.();
    this.unsub = null;
  }

  private resolvedAgentName(): string {
    if (this.agentName.length > 0) return this.agentName;
    if ((this.device.operator?.agentName ?? '').length > 0) return this.device.operator!.agentName!;
    return this.language === 'zh-CN' ? '智能体' : 'Agent';
  }

  private resolvedHostName(): string {
    if (this.hostName.length > 0) return this.hostName;
    return this.store.hostById(this.hostId)?.name ?? this.copy().computerTitle;
  }

  private previewReady(): boolean {
    return this.sameServer() && (this.watching || this.fallbackReason.length > 0);
  }

  private handleStopTurn(): Promise<void> {
    return this.controlDevice('stop');
  }

  private handleTakeOver(): Promise<void> {
    return this.controlDevice('takeOver');
  }

  private handleHandBack(): Promise<void> {
    return this.controlDevice('handBack');
  }

  private retireControl(): void {
    this.controlGeneration++;
    this.controlGuard = undefined;
    this.controlBusy = false;
  }

  private async controlDevice(action: 'stop' | 'takeOver' | 'handBack'): Promise<void> {
    if (this.controlBusy || !this.hostId || !this.sessionId || !this.device.id) return;
    const token = this.controlGeneration;
    const host = this.hostId;
    const session = this.sessionId;
    const fullId = host + '/' + session;
    const startedAt = this.store.findSession(fullId)?.startedAt;
    const operatorSession = this.device.operator?.sessionId;
    const id = this.device.id;
    const allowed = this.store.deviceActionGuard(host);
    const current = (): boolean => {
      if (token !== this.controlGeneration || !this.isOnScreen || !this.foreground || this.inactive ||
        this.security.locked || this.blocked || !this.previewReady() || !allowed() || this.hostId !== host ||
        this.sessionId !== session || (this.fullSessionId && this.fullSessionId !== fullId) ||
        this.device.id !== id || this.initialDevice.id !== id || this.device.sessionId !== session ||
        this.device.state === 'unavailable' || this.device.state === 'shutdown') return false;
      const operator = this.device.operator;
      const owner = this.store.findSession(fullId);
      return owner !== undefined && owner.hostId === host && !owner.archivedAt && owner.startedAt === startedAt &&
        operator !== undefined && operator.sessionId === operatorSession &&
        (!operatorSession || operatorSession === session) && operator.user === (action === 'handBack');
    };
    if (!current()) return;
    this.controlGuard = current;
    this.controlBusy = true;
    try {
      if (action === 'stop') {
        const result = await this.store.sessionActionResult(fullId, 'cancel', current);
        if (!result.ok && current()) this.store.showToast(sessionStrings(this.language).actionFailed);
      } else if (action === 'takeOver') {
        this.tapGuardOpen = false;
        await this.store.deviceStopAgent(host, id, session, current);
      } else {
        await this.store.deviceHandBack(host, id, session, current);
      }
    } catch (err) {
      if (current()) this.store.showToast(err instanceof Error ? err.message : String(err));
    } finally {
      if (token === this.controlGeneration) this.retireControl();
    }
  }

  private copy() {
    return terminalDevicesCopy(this.language);
  }

  private agentOperating(): boolean {
    return this.device.operator !== undefined && !this.device.operator.user;
  }

  private userTookOver(): boolean {
    return this.device.operator !== undefined && this.device.operator.user;
  }

  private pictureRotation(): number {
    return this.screen ? deviceVideoRotation(this.screen) : 0;
  }

  private sideways(): boolean {
    return Math.abs(this.pictureRotation()) === 90;
  }

  private deviceAspectRatio(): number {
    if (this.screen !== null && this.screen.height > 0) {
      return this.sideways() ? this.screen.height / this.screen.width : this.screen.width / this.screen.height;
    }
    return this.device.platform === 'android' ? 1080 / 2400 : 1179 / 2556;
  }

  private active(): boolean {
    return this.isOnScreen && this.sameServer() && this.foreground && !this.inactive && !this.security.locked &&
      this.store.desktopReachable(this.hostId) && !this.showSetupChecklist &&
      this.device.state !== 'shutdown' && this.device.state !== 'unavailable' && !!this.controller.surfaceId;
  }

  private showTextNotice(): void {
    if (!this.textNotice || !this.foreground || this.inactive || this.security.locked) return;
    const copy = devicePreviewText(this.language);
    const notice = this.textNotice === 'unsent' ? copy.textNotSent : copy.textUnconfirmed;
    this.textNotice = '';
    this.store.showToast(notice);
  }

  syncVisibility(): void {
    if (!this.isOnScreen) return;
    // The same operator can return for a new turn without restarting the stream.
    if (this.controlGuard && !this.controlGuard()) this.retireControl();
    this.showTextNotice();
    const host = this.store.hostById(this.hostId);
    const route = this.active()
      ? `${this.hostId}|${host?.connection}|${host?.relayOrigin}|${host?.restoredAt}|${this.controller.surfaceId}` : '';
    if (route === this.route) return;
    this.route = route;
    this.stopStream();
    if (route && !this.blocked) void this.startStream();
  }

  private stopStream(): void {
    this.generation++;
    this.retireControl();
    this.watching = false;
    this.pendingSeed = '';
    this.pendingAck = 0;
    clearTimeout(this.retryTimer);
    clearTimeout(this.ackTimer);
    clearTimeout(this.pollTimer);
    clearTimeout(this.keyTimer);
    this.keyTimer = -1;
    this.ackCoalescer.reset();
    this.inputQueue?.clear();
    this.inputQueue = null;
    this.preview = null;
    this.releaseDecoder();
    this.unwatch?.();
    this.unwatch = undefined;
    this.frameDataUrl = '';
    this.fallbackReason = '';
    this.liveVideo = false;
    this.screen = null;
    this.appearance = null;
    this.keyboardOpen = false;
    this.keysSheetOpen = false;
    this.restorePendingText();
    this.tapGuardOpen = false;
    this.streamState = this.blocked ? 'error' : 'stopped';
  }

  private releaseDecoder(): void {
    this.stopRecording();
    this.decoding = 0;
    clearInterval(this.decodeTimer);
    this.decoder?.close();
    this.decoder = undefined;
    this.liveVideo = false;
  }

  private fail(message: string): void {
    this.blocked = true;
    this.stopStream();
    this.streamState = 'error';
    this.streamError = message;
  }

  private recover(): void {
    if (this.blocked || !this.active()) return;
    this.stopStream();
    const token = this.generation;
    this.retryTimer = setTimeout((): void => {
      if (token === this.generation && this.active()) void this.startStream();
    }, Math.max(0, 1000 - (this.now() - this.lastWatch)));
  }

  private now(): number {
    return systemDateTime.getUptime(systemDateTime.TimeType.STARTUP);
  }

  private handleHostEvent(ev: HostWireEvent): void {
    if (!this.isOnScreen || this.blocked) return;
    const parsed = parseMobileDeviceWireEvent(ev.type, ev.raw);
    if (parsed === null) return;
    if (parsed.kind === 'devices.changed' && parsed.devices !== undefined) {
      const updated = parsed.devices.find((d: MobileDeviceInfo): boolean => d.id === this.device.id);
      if (!updated || updated.sessionId !== this.sessionId || updated.state === 'unavailable') {
        this.fail(devicePreviewText(this.language).previewReleased);
        return;
      }
      this.device = updated;
      if (!this.agentOperating()) this.tapGuardOpen = false;
      if (updated.problems.length === 0) this.showSetupChecklist = false;
      this.syncVisibility();
      this.onDeviceChange?.(updated);
      return;
    }
    if (parsed.kind === 'devices.restarted') {
      this.recover();
      return;
    }
    if (parsed.deviceId !== this.device.id) return;
    if (parsed.kind === 'device.opened' && parsed.sessionId !== this.sessionId) {
      this.fail(devicePreviewText(this.language).previewReleased);
      return;
    }
    const preview = this.preview;
    if (!preview || !this.active()) return;
    if (parsed.kind === 'device.screen' && parsed.screen) {
      this.screen = parsed.screen;
      if (this.watching) {
        preview.screen(parsed.screen);
        if (!this.liveVideo && this.preview) this.waitForKey();
      }
    } else if (parsed.kind === 'device.stream') {
      if (parsed.streamState === 'error' || parsed.streamState === 'stopped') {
        this.fail(parsed.streamError || this.copy().streamStopped);
      }
    } else if (parsed.kind === 'device.frame' && parsed.frameKind && parsed.seq !== undefined) {
      const encoded = parsed.frameData ?? '';
      let data = new Uint8Array(0);
      if (encoded.length <= 5592408) {
        try { data = new util.Base64Helper().decodeSync(encoded); } catch { /* invalid packet */ }
      }
      if (preview.frame(parsed.seq, parsed.frameKind, data)) {
        if (this.watching) this.frameDataUrl = mediaBytesToDataUrl(encoded, 'image/jpeg');
        else this.pendingSeed = encoded;
      }
      if (parsed.frameKind === 'description' && this.watching && this.preview) this.waitForKey();
    }
  }

  private scheduleAck(seq: number): void {
    if (!this.watching) {
      this.pendingAck = seq;
      return;
    }
    if (!this.ackCoalescer.done(seq)) return;
    const token = this.generation;
    this.ackTimer = setTimeout((): void => {
      if (token !== this.generation || !this.active() || !this.preview) return;
      const next = this.ackCoalescer.take();
      if (next === null) return;
      this.store.deviceAck(this.hostId, this.device.id, this.sessionId, next).catch((error: Error): void => {
        if (token === this.generation) this.requestFailed(error);
      });
    }, 4);
  }

  private requestFailed(error: Error): void {
    if (error instanceof HostCallError && error.code === 'unavailable') this.recover();
    else if (error instanceof HostCallError && error.code === 'restricted') this.fail(devicePreviewText(this.language).previewRestricted);
    else this.fail(error.message || this.copy().streamStopped);
  }

  private unsupported(error: Error): boolean {
    return error instanceof HostCallError && (error.code === 'unknown_method' || error.code === 'method_not_found');
  }

  private async startStream(): Promise<void> {
    if (!this.active()) return;
    this.stopStream();
    this.blocked = false;
    this.streamState = 'starting';
    this.streamError = '';
    const token = this.generation;
    const host = this.hostId;
    const id = this.device.id;
    const session = this.sessionId;
    this.lastWatch = this.now();
    try {
      const devices = await this.store.listMobileDevicesFull(host);
      if (token !== this.generation || !this.active()) return;
      const current = devices.find((d: MobileDeviceInfo): boolean => d.id === id);
      if (!session || !current || current.sessionId !== session || current.state === 'unavailable' ||
        current.state === 'shutdown') {
        this.fail(devicePreviewText(this.language).previewReleased);
        return;
      }
      this.device = current;
      this.inputQueue = new MobileDeviceInputQueue(async (input: MobileDeviceInput): Promise<void> => {
        if (token !== this.generation) return;
        if (input.type === 'text') {
          if (!this.canType() || id !== this.device.id || session !== this.sessionId || host !== this.hostId) {
            this.restorePendingText();
            this.store.showToast(devicePreviewText(this.language).textNotSent);
            return;
          }
          this.pendingText = this.pendingText.slice(input.text.length);
          this.sendingText = input;
        } else if (!this.active() || (!this.watching && !this.fallbackReason)) return;
        try {
          await this.store.deviceSendInput(host, id, session, input);
        } catch (error) {
          if (input.type === 'text') {
            // A new stream can still belong to this input. A new destination cannot.
            if (this.sendingText !== input || host !== this.hostId || id !== this.device.id ||
              session !== this.sessionId || session !== this.device.sessionId) return;
            this.restorePendingText();
            if (error instanceof HostRequestNotStarted) {
              this.textDraft = input.text + this.textDraft;
              this.textNotice = 'unsent';
              this.showTextNotice();
              return;
            }
            if (!(error instanceof HostCallError) && !isUnsentHostRequest(error as Error)) {
              this.textNotice = 'unconfirmed';
              this.showTextNotice();
              return;
            }
            this.textDraft = input.text + this.textDraft;
          }
          if (token === this.generation) this.requestFailed(error as Error);
        } finally {
          if (this.sendingText === input) this.sendingText = null;
        }
      });
      this.preview = new MobileDevicePreview({
        configure: (screen: MobileDeviceScreen, codec: 'avc' | 'hevc', sets: Uint8Array): boolean =>
          this.configureDecoder(screen, codec, sets),
        submit: (key: boolean, data: Uint8Array): boolean => {
          if (!this.decoder?.submit(key ? 2 : 3, 0, 0, this.now() * 1000, data)) return false;
          this.decoding++;
          return true;
        },
        reset: (): void => this.releaseDecoder(),
        done: (seq: number): void => this.scheduleAck(seq),
        shown: (picture: DevicePicture, screen: MobileDeviceScreen, description: Uint8Array): void => {
          clearTimeout(this.keyTimer);
          this.keyTimer = -1;
          this.liveVideo = true;
          this.frameDataUrl = '';
          this.streamState = 'live';
          if (this.movie && !this.movie.append(screen, description, picture)) this.stopRecording();
        },
        lost: (reason: 'lost' | 'unsupported'): void => {
          if (reason === 'unsupported') this.fallback(devicePreviewText(this.language).previewCodec);
          else if (this.watching) this.waitForKey();
        },
      });

      this.unwatch = (): void => {
        this.store.deviceUnwatch(host, id, session).catch((): void => {});
      };
      const screen = await this.store.deviceWatch(host, id, session);
      if (token !== this.generation || !this.active()) return;
      // Replay may arrive during watch. Do not show, acknowledge or fall back until it succeeds.
      this.watching = true;
      if (this.pendingSeed) this.frameDataUrl = mediaBytesToDataUrl(this.pendingSeed, 'image/jpeg');
      this.pendingSeed = '';
      if (this.pendingAck) this.scheduleAck(this.pendingAck);
      this.screen = this.screen ?? screen;
      if (this.screen) this.preview?.screen(this.screen);
      if (!this.liveVideo && this.preview) this.waitForKey();
      const appearance = await this.store.deviceAppearance(host, id, session).catch((): null => null);
      if (token === this.generation) this.appearance = appearance;
    } catch (error) {
      if (token !== this.generation) return;
      if (this.unwatch && this.unsupported(error as Error)) this.fallback(devicePreviewText(this.language).previewLegacy);
      else this.requestFailed(error as Error);
    }
  }

  private waitForKey(): void {
    if (this.keyTimer !== -1) return;
    this.keyTimer = setTimeout((): void => this.recover(), 2500);
  }

  private configureDecoder(screen: MobileDeviceScreen, codec: 'avc' | 'hevc', sets: Uint8Array): boolean {
    try {
      const decoder = createDeviceDecoder(this.controller.surfaceId, codec === 'hevc');
      this.decoder = decoder;
      if (!decoder.submit(1, screen.width, screen.height, 0, sets)) return false;
      let completed = 0;
      this.decodeTimer = setInterval((): void => {
        if (this.decoding === 0 || this.decoder !== decoder || !this.active()) return;
        const status = decoder.poll();
        if (status.unavailable) this.fallback(devicePreviewText(this.language).previewCodec);
        else if (status.needsKeyframe) this.preview?.fail();
        else if (status.completed > completed) {
          this.decoding -= status.completed - completed;
          this.preview?.completed(status.completed - completed);
          completed = status.completed;
        }
      }, 8);
      return true;
    } catch {
      return false;
    }
  }

  private fallback(reason: string): void {
    clearTimeout(this.keyTimer);
    this.keyTimer = -1;
    clearTimeout(this.ackTimer);
    this.preview = null;
    this.releaseDecoder();
    this.unwatch?.();
    this.unwatch = undefined;
    this.fallbackReason = reason;
    void this.refreshSnapshotFrame();
  }

  private async refreshSnapshotFrame(): Promise<void> {
    if (!this.fallbackReason || !this.active()) return;
    const token = this.generation;
    try {
      if (this.savingScreenshot || this.snapshotPending) return;
      this.snapshotPending = true;
      let b64: string | null = null;
      try {
        b64 = await this.store.deviceScreenshot(this.hostId, this.device.id, this.sessionId);
      } finally {
        this.snapshotPending = false;
      }
      if (token !== this.generation || !this.active()) return;
      if (!b64) this.fail(devicePreviewText(this.language).previewUnavailable);
      else {
        this.frameDataUrl = mediaBytesToDataUrl(b64, 'image/png');
        this.streamState = 'live';
      }
    } catch (error) {
      if (token === this.generation) {
        if (this.unsupported(error as Error)) this.fail(devicePreviewText(this.language).previewUnavailable);
        else this.requestFailed(error as Error);
      }
    } finally {
      if (token === this.generation && this.fallbackReason) {
        this.pollTimer = setTimeout((): void => { void this.refreshSnapshotFrame(); }, 1500);
      }
    }
  }

  private handleTouchEvent(event: TouchEvent): void {
    if (this.agentOperating()) {
      if (event.type === TouchType.Down) {
        this.tapGuardOpen = true;
      }
      return;
    }
    if (!this.device.input || this.stageWidth <= 0 || this.stageHeight <= 0) return;
    if (event.touches.length === 0) return;
    const t = event.touches[0];
    const x = clampNormalizedCoord(t.x / this.stageWidth);
    const y = clampNormalizedCoord(t.y / this.stageHeight);
    let phase: 'begin' | 'move' | 'end' = 'move';
    if (event.type === TouchType.Down) phase = 'begin';
    else if (event.type === TouchType.Up || event.type === TouchType.Cancel) phase = 'end';
    this.inputQueue?.enqueue({ type: 'touch', phase, x, y, finger: 0 });
  }

  private canType(): boolean {
    return this.device.input && this.device.id === this.initialDevice.id &&
      this.device.sessionId === this.sessionId && this.sessionId.length > 0 &&
      (this.watching || this.fallbackReason.length > 0) && this.inputQueue !== null && this.active();
  }

  private restorePendingText(): void {
    if (!this.pendingText) return;
    this.inputQueue?.discardText();
    this.textDraft = this.pendingText + this.textDraft;
    this.pendingText = '';
  }

  private sendText(): void {
    if (this.sendingText !== null || this.pendingText.length > 0 || !this.textDraft) return;
    const queue = this.inputQueue;
    const chunks = prepareMobileDeviceTextChunks(this.textDraft);
    if (!queue || !this.canType() || chunks.length === 0) {
      this.store.showToast(devicePreviewText(this.language).textNotSent);
      return;
    }
    this.pendingText = chunks.join('');
    this.textDraft = '';
    for (let i = 0; i < chunks.length; i++) {
      queue.enqueue({ type: 'text', text: chunks[i] });
    }
  }

  private sendHardwareButton(btn: MobileDeviceButtonKind): void {
    this.inputQueue?.enqueue({ type: 'button', button: btn });
  }

  private async toggleAppearance(next: MobileDeviceAppearance): Promise<void> {
    if (!this.sameServer()) return;
    try {
      await this.store.deviceSetAppearance(this.hostId, this.device.id, this.sessionId, next);
      this.appearance = next;
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
    }
  }

  private async captureScreenshot(): Promise<void> {
    if (this.savingScreenshot || this.snapshotPending || this.blocked ||
      (this.isOnScreen && (!this.active() || (!this.watching && !this.fallbackReason)))) return;
    const token = this.generation;
    this.savingScreenshot = true;
    const deviceName = this.device.name;
    try {
      const png = await this.store.deviceScreenshot(this.hostId, this.device.id, this.sessionId)
        .catch((): null => null);
      if (token !== this.generation) return;
      if (!png) {
        this.store.showToast(yuyuUiCopy(this.language).screenshotUnavailable);
        return;
      }
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const result = await saveDeviceScreenshot(png, deviceName, screenshotIO(context));
      const copy = yuyuUiCopy(this.language);
      this.store.showToast(result === 'saved' ? copy.screenshotSaved :
        result === 'declined' ? copy.screenshotDeclined : copy.screenshotFailed);
    } catch {
      this.store.showToast(yuyuUiCopy(this.language).screenshotFailed);
    } finally {
      this.savingScreenshot = false;
    }
  }

  private startRecording(): void {
    if (!this.liveVideo || this.movie || this.savingMovie || !this.active() || !this.watching) return;
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const movie = new DeviceRecording(deviceMovieIO(context));
      this.movie = movie;
      this.recording = true;
      this.elapsed = 0;
      this.elapsedTimer = setInterval((): void => {
        if (movie.failed()) this.stopRecording();
        else this.elapsed = Math.floor(movie.elapsed() / 1000);
      }, 500);
    } catch {
      this.store.showToast(devicePreviewText(this.language).movieFailed);
    }
  }

  private stopRecording(): void {
    const movie = this.movie;
    if (!movie) return;
    this.movie = undefined;
    clearInterval(this.elapsedTimer);
    this.recording = false;
    this.savingMovie = true;
    void movie.save().then((result: MovieResult): void => {
      const text = devicePreviewText(this.language);
      this.store.showToast(result === 'saved' ? this.copy().recordingSaved :
        result === 'empty' ? text.movieEmpty : result === 'disk' ? text.movieDisk :
        result === 'short' ? text.movieShort : result === 'denied' ? text.movieDenied :
        result === 'cancel' ? text.movieCancelled : text.movieFailed);
    }).finally((): void => { this.savingMovie = false; });
  }

  private elapsedLabel(): string {
    const minutes = Math.floor(this.elapsed / 60).toString().padStart(2, '0');
    return minutes + ':' + (this.elapsed % 60).toString().padStart(2, '0');
  }

  private async closeDevice(shutdown: boolean): Promise<void> {
    if (!this.sameServer() || this.busy) return;
    this.busy = true;
    try {
      await this.store.deviceClose(this.hostId, this.device.id, this.sessionId, shutdown);
      this.onClose();
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
    } finally {
      this.busy = false;
    }
  }

  private moreMenuItems(): ChoiceMenuItem[] {
    if (!this.sameServer()) return [];
    const items: ChoiceMenuItem[] = [
      { key: 'screenshot', label: this.copy().screenshot, action: (): void => { void this.captureScreenshot(); } },
      { key: 'keys', label: this.copy().hardwareKeys, action: (): void => { this.keysSheetOpen = true; } },
    ];
    if (this.recording) {
      items.push({ key: 'stop-record', label: this.copy().stopRecording, action: (): void => this.stopRecording() });
    } else if (this.liveVideo && !this.savingMovie) {
      items.push({ key: 'record', label: this.copy().record, action: (): void => this.startRecording() });
    }
    if (this.canType()) {
      items.push({
        key: 'keyboard',
        label: this.keyboardOpen ? this.copy().hideKeyboard : this.copy().typeOnDevice,
        action: (): void => { if (this.canType()) this.keyboardOpen = !this.keyboardOpen; },
      });
    }
    if (this.appearance !== null) {
      items.push({
        key: 'appearance-light',
        label: this.copy().appearanceLight,
        selected: this.appearance === 'light',
        action: (): void => { void this.toggleAppearance('light'); },
      });
      items.push({
        key: 'appearance-dark',
        label: this.copy().appearanceDark,
        selected: this.appearance === 'dark',
        action: (): void => { void this.toggleAppearance('dark'); },
      });
    }
    if (this.device.kind === 'physical' && this.device.problems.length > 0) {
      items.push({
        key: 'setup',
        label: this.showSetupChecklist ? this.copy().waitingForScreen : this.copy().beforeUsingDevice,
        action: (): void => {
          this.showSetupChecklist = !this.showSetupChecklist;
          this.syncVisibility();
        },
      });
    }
    const disconnectLabel = deviceDisconnectLabel(this.device, this.copy());
    items.push({ key: 'disconnect', label: disconnectLabel, action: (): void => { void this.closeDevice(false); } });
    if (this.device.kind !== 'physical' && this.device.state !== 'shutdown') {
      items.push({ key: 'shutdown', label: this.copy().shutDown, action: (): void => { void this.closeDevice(true); } });
    }
    return items;
  }

  @Builder
  private MoreMenu() {
    ChoiceMenu({ items: this.moreMenuItems(), lang: this.language });
  }

  @Builder
  private HardwareKeysSheet() {
    DeviceKeysSheetView({
      platform: this.device.platform,
      palette: this.palette,
      language: this.language,
      onPressKey: (btn: MobileDeviceButtonKind): void => this.sendHardwareButton(btn),
    });
  }

  build() {
    Column({ space: 0 }) {
      // Top navigation bar (compact action strip when embedded inside SurfacesPage)
      if (!this.embedded) {
        Row({ space: 10 }) {
          Row() { BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.onClose() }); }
            .width(36).height(36).borderRadius(18).backgroundColor(this.palette.subtle)
            .justifyContent(FlexAlign.Center)
            .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
            .accessibilityGroup(true)
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(this.language === 'zh-CN' ? '返回' : 'Back')
            .onClick((): void => this.onClose());
          Column({ space: 1 }) {
            Text(this.device.name).fontSize(15.5).fontWeight(600).fontColor(this.palette.ink)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
            Text(`${this.device.platform.toUpperCase()} · ${this.device.kind}${this.device.osVersion ? ' · ' + this.device.osVersion : ''}`)
              .fontSize(11.5).fontColor(this.palette.ink3);
          }.alignItems(HorizontalAlign.Start).layoutWeight(1);
          Row() { Text('•••').fontSize(14).fontWeight(600).fontColor(this.palette.ink).accessibilityLevel('no'); }
            .width(36).height(36).borderRadius(18).backgroundColor(this.palette.subtle)
            .justifyContent(FlexAlign.Center)
            .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(this.language === 'zh-CN' ? '更多' : 'More')
            .enabled(this.sameServer()).bindMenu(this.MoreMenu);
        }.width('100%').padding({ left: 14, right: 14, top: 12, bottom: 10 }).backgroundColor(this.palette.app);
      } else {
        Row({ space: 8 }) {
          Text(`${this.device.platform.toUpperCase()} · ${this.device.kind}${this.device.osVersion ? ' · ' + this.device.osVersion : ''}`)
            .fontSize(11.5).fontColor(this.palette.ink3).layoutWeight(1)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
          Row() { YuyuIcon({ icon: 'camera', iconSize: 14, tint: this.palette.ink2 }); }
            .width(28).height(28).borderRadius(14).backgroundColor(this.palette.subtle)
            .justifyContent(FlexAlign.Center)
            .onClick((): void => { void this.captureScreenshot(); });
          Row() { YuyuIcon({ icon: 'sliders', iconSize: 14, tint: this.palette.ink2 }); }
            .width(28).height(28).borderRadius(14).backgroundColor(this.palette.subtle)
            .justifyContent(FlexAlign.Center)
            .onClick((): void => { this.keysSheetOpen = true; });
          Row() { Text('•••').fontSize(13).fontWeight(600).fontColor(this.palette.ink); }
            .width(28).height(28).borderRadius(14).backgroundColor(this.palette.subtle)
            .justifyContent(FlexAlign.Center)
            .enabled(this.sameServer()).bindMenu(this.MoreMenu);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 6, bottom: 6 })
        .backgroundColor(this.palette.app)
        .alignItems(VerticalAlign.Center);
      }

      if (this.recording) {
        Row({ space: 8 }) {
          Text(this.copy().recording + ' ' + this.elapsedLabel())
            .fontSize(14).fontColor(this.palette.ink).layoutWeight(1);
          Button(this.copy().stopRecording).height(36).fontSize(13).fontColor(this.palette.onFill)
            .backgroundColor(this.palette.control).onClick((): void => this.stopRecording());
        }.width('100%').padding({ left: 14, right: 14, top: 6, bottom: 6 }).backgroundColor(this.palette.subtle);
      }

      if (this.showSetupChecklist && this.device.kind === 'physical' && this.device.problems.length > 0) {
        Column() {
          DeviceSetupChecklistView({
            device: this.device,
            environment: this.environment,
            hostName: this.resolvedHostName(),
            agentName: this.resolvedAgentName(),
            palette: this.palette,
            language: this.language,
            onRefresh: (): void => {
              const token = this.generation;
              void this.store.listMobileDevicesFull(this.hostId).then((list: MobileDeviceInfo[]): void => {
                if (token !== this.generation) return;
                const hit = list.find((d: MobileDeviceInfo): boolean => d.id === this.device.id);
                if (hit !== undefined) {
                  this.device = hit;
                  if (hit.problems.length === 0) {
                    this.showSetupChecklist = false;
                    this.syncVisibility();
                  }
                }
              }).catch((): void => {});
            },
          });
        }.layoutWeight(1).width('100%');
      } else {
        // Live screen stage
        Stack({ alignContent: Alignment.Bottom }) {
          Column() {
            if (this.device.state === 'shutdown') {
              Column({ space: 10 }) {
                Text(this.copy().deviceShutdown).fontSize(15).fontColor(this.palette.ink2);
                Text(this.copy().deviceBootingHint).fontSize(12.5).fontColor(this.palette.ink3).textAlign(TextAlign.Center);
                Button(this.copy().startDevice)
                  .height(38).fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
                  .onClick((): void => this.onStart?.(this.device));
              }.justifyContent(FlexAlign.Center).layoutWeight(1).padding(24);
            } else if (this.device.state === 'unavailable') {
              Text(this.copy().deviceUnavailable).fontSize(15).fontColor(this.palette.ink3);
            } else {
              Stack({ alignContent: Alignment.Center }) {
                XComponent({ type: XComponentType.TEXTURE, controller: this.controller })
                  .width(this.sideways() ? this.stageHeight : '100%')
                  .height(this.sideways() ? this.stageWidth : '100%')
                  .rotate({ angle: this.pictureRotation() }).backgroundColor(Color.Black)
                  .opacity(this.liveVideo ? 1 : 0).hitTestBehavior(HitTestMode.None);
                if (this.frameDataUrl.length > 0) {
                  Image(this.frameDataUrl)
                    .width(this.sideways() && !this.fallbackReason ? this.stageHeight : '100%')
                    .height(this.sideways() && !this.fallbackReason ? this.stageWidth : '100%')
                    .rotate({ angle: this.fallbackReason ? 0 : this.pictureRotation() })
                    .objectFit(ImageFit.Contain).hitTestBehavior(HitTestMode.None);
                } else if (!this.liveVideo) {
                  Column({ space: 8 }) {
                    TurnDots({ phase: 'read', color: '#ABABAD', dotGridSize: 22 });
                    Text(this.streamState === 'error' ? (this.streamError || this.copy().streamStopped) : this.copy().waitingForScreen)
                      .fontSize(13).fontColor('#ABABAD');
                    if (this.streamState === 'error' || this.streamState === 'stopped') {
                      Button(this.copy().tryAgain).height(32).fontSize(12.5).onClick((): void => { void this.startStream(); });
                    }
                  }
                }
              }
              .width(Math.max(1, Math.min(this.availableWidth - 32, (this.availableHeight - 32) * this.deviceAspectRatio())))
              .aspectRatio(this.deviceAspectRatio())
              .borderRadius(26)
              .clip(true)
              .backgroundColor('#000000')
              .border({ width: this.agentOperating() ? 3 : 2, color: this.agentOperating() ? this.palette.fox : '#2EFFFFFF' })
              .shadow(this.agentOperating()
                ? { radius: 22, color: '#66F2581B', offsetY: 0 }
                : { radius: 12, color: '#24000000', offsetY: 4 })
              .onAreaChange((_old: Area, next: Area): void => {
                this.stageWidth = Math.max(1, Number(next.width));
                this.stageHeight = Math.max(1, Number(next.height));
              })
              .onTouch((ev: TouchEvent): void => this.handleTouchEvent(ev));
            }
          }
          .width('100%').height('100%').justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Center)
          .padding(12).backgroundColor(this.palette.desk)
          .onAreaChange((_old: Area, next: Area): void => {
            this.availableWidth = Number(next.width);
            this.availableHeight = Number(next.height);
          });

          // Tap-guard popover when touching live phone while agent operates
          if (this.previewReady() && this.tapGuardOpen && this.agentOperating()) {
            Column() {
              SurfaceTapGuardBubble({
                title: formatLiveCopy(
                  formatLiveCopy(this.copy().tapToTakeOverTitle, 'agent', this.resolvedAgentName()),
                  'target',
                  this.device.name,
                ),
                detail: this.copy().tapToTakeOverDeviceDetail,
                takeOverLabel: this.copy().takeOver,
                busy: this.controlBusy,
                palette: this.palette,
                isDark: this.isDark,
                onTakeOver: (): void => { void this.handleTakeOver(); },
                onDismiss: (): void => { this.tapGuardOpen = false; },
              });
            }
            .width('100%')
            .height('100%')
            .justifyContent(FlexAlign.Center)
            .alignItems(HorizontalAlign.Center)
            .onClick((): void => { this.tapGuardOpen = false; });
          }

          Column({ space: 8 }) {
            if (this.previewReady() && (this.agentOperating() || this.userTookOver())) {
              SurfaceOperatorCard({
                mode: this.agentOperating() ? 'agent' : 'you',
                title: this.agentOperating() ? this.copy().agentUsingDevice : this.copy().youTookOverDevice,
                subtitle: this.agentOperating() ? this.copy().tapToTakeOverDeviceDetail : this.copy().agentWaiting,
                stopLabel: this.copy().stopTurn,
                takeOverLabel: this.copy().takeOver,
                handBackLabel: this.copy().handBack,
                showStop: this.agentOperating(),
                showTakeOver: this.agentOperating(),
                busy: this.controlBusy,
                palette: this.palette,
                isDark: this.isDark,
                onStop: (): void => { void this.handleStopTurn(); },
                onTakeOver: (): void => { void this.handleTakeOver(); },
                onHandBack: (): void => { void this.handleHandBack(); },
              });
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Center)
          .margin({ bottom: 14 });
        }
        .layoutWeight(1).width('100%');
      }

      if (this.fallbackReason.length > 0) {
        Text(this.fallbackReason).fontSize(12).fontColor(this.palette.ink2)
          .width('100%').padding(10).backgroundColor(this.palette.subtle);
      }

      // Soft keyboard text bar
      if (this.keyboardOpen && this.canType()) {
        Row({ space: 8 }) {
          TextInput({ text: this.textDraft, placeholder: this.copy().sendTextPlaceholder })
            .placeholderColor(this.palette.faint)
            .fontSize(14).fontColor(this.palette.ink).backgroundColor(this.palette.card)
            .borderRadius(10).padding(8).layoutWeight(1)
            .onChange((v: string): void => { this.textDraft = v; })
            .onSubmit((): void => this.sendText());
          Button('↵').height(34).fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(10)
            .onClick((): void => {
              if (this.sendingText !== null || this.pendingText.length > 0) return;
              if (this.textDraft.length > 0) this.sendText();
              else {
                this.inputQueue?.enqueue({ type: 'key', phase: 'down', code: 'Enter' });
                this.inputQueue?.enqueue({ type: 'key', phase: 'up', code: 'Enter' });
              }
            });
          Button('⌫').height(34).fontColor(this.palette.ink).backgroundColor(this.palette.card).borderRadius(10)
            .onClick((): void => {
              this.inputQueue?.enqueue({ type: 'key', phase: 'down', code: 'Backspace' });
              this.inputQueue?.enqueue({ type: 'key', phase: 'up', code: 'Backspace' });
            });
        }.width('100%').padding(8).backgroundColor(this.palette.subtle);
      }
    }
    .width('100%').height('100%').backgroundColor(this.palette.app)
    .bindSheet($$this.keysSheetOpen, this.HardwareKeysSheet, {
      onWillAppear: (): void => backSteps.notifyCover(),
      height: SheetSize.MEDIUM, showClose: false,
    });
  }
}
