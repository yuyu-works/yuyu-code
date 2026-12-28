// Host Computer Use Read-Only State Page (1:1 port of ComputerUsePage.swift, iOS PR #89):
// - Read-only enabled / pause-on-use / stop-shortcut OS keycap chips
// - Platform status: macOS Accessibility & Screen Recording, Windows note, Linux X11/Wayland
// - Cua Driver missing warning card
// - Always-allowed apps list
// - Active session emergency controls (Hand back control / Stop Computer Use)
// - Graceful states for headless daemon hosts and older hosts without computer.status

import { systemDateTime } from '@kit.BasicServicesKit';
import { image } from '@kit.ImageKit';
import {
  COMPUTER_LIVE_MAX_TEXT_BYTES,
  computerUseShortcutKeys,
  defaultHostComputerUseSettings,
  detectComputerHostOS,
  mapWindowTapToNormalized,
  parseSessionComputerUseState,
  resolveComputerUsePlatformDisplay,
  resolveComputerUseSupport,
  utf8Encode,
} from '@yuyu/kit';
import type {
  ComputerHostOS,
  ComputerLiveConnection,
  ComputerLiveFrame,
  ComputerLiveStatus,
  ComputerPermission,
  ComputerUseAllowedApp,
  ComputerUsePlatformDisplay,
  ComputerUsePlatformDisplayLinux,
  ComputerUsePlatformDisplayMacOS,
  ComputerUseStatus,
  ComputerUseSupport,
  HostComputerUseSettings,
  SessionComputerUseState,
} from '@yuyu/kit';
import type { AppStore, HostEventUnsubscribe } from '../state/AppStore';
import { ComputerWindowState, ComputerWindowStream } from '../state/ComputerWindowStream';
import { HostCallError } from '../state/HostSessions';
import type { HostSessions } from '../state/HostSessions';
import type { HostWireEvent } from '../state/LiveSessions';
import { buildComputerUseTogglePatch } from '../state/MobileDeviceProtocol';
import { emptySecuritySnapshot, SECURITY_LOCK_STATE_KEY, SecurityLockSnapshot } from '../state/SecurityLockStore';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage, YuyuStrings } from '../theme/Strings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { terminalDevicesCopy } from '../theme/TerminalDevicesStrings';
import type { TerminalDevicesCopy } from '../theme/TerminalDevicesStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from '../components/YuyuIcon';
import {
  AgentPointerBadge,
  formatLiveCopy,
  LiveStatusPill,
  SurfaceDiagonalTray,
  SurfaceOperatorCard,
  SurfaceTapGuardBubble,
} from '../components/LiveSurfaceParts';
import { PageTitleBar } from '../components/PageTitleBar';
import { showAppToast } from '../components/ToastOverlay';
import { TurnDots } from '../components/TurnDots';
import { APP_INACTIVE_PRIVACY_KEY, BOTTOM_INSET_KEY, HOST_FOREGROUND_KEY } from '../entryability/EntryAbility';
import { BackArrow } from '../components/BackStep';
import {
  computerLiveDiagnosticsLines,
  computerLiveReasonText,
  computerLiveRouteLabel,
  computerLiveUiStrings,
} from '../yuyu/YuyuComputerLiveText';
import type { ComputerLiveUiStrings } from '../yuyu/YuyuComputerLiveText';
import { ComputerUseWatch, unreadComputerUse } from '../yuyu/YuyuComputerUse';
import type { ComputerUseReading } from '../yuyu/YuyuComputerUse';
import {
  computerHandBackDoneText,
  computerHandBackFailedText,
  computerStopDoneText,
  computerStopFailedText,
  computerUseLine,
} from '../yuyu/YuyuComputerUseText';

interface ComputerStateEvent {
  sessionId?: string;
  id?: string;
  computer?: Object | null;
}

function rawIdFromFullSession(fullSessionId: string): string {
  const idx = fullSessionId.indexOf('/');
  return idx >= 0 ? fullSessionId.slice(idx + 1) : fullSessionId;
}

const OFFICIAL_RELAY_BLOCKED_REASONS: ReadonlyArray<string> = [
  'policy',
  'no_rd_node',
  'signed-out',
  'account_mismatch',
  'busy',
  'account-limit',
];

async function decodeComputerLivePixelMap(frame: ComputerLiveFrame): Promise<image.PixelMap | null> {
  const bytes = frame.jpeg;
  let source: image.ImageSource | undefined = undefined;
  try {
    const data = bytes.byteOffset === 0 && bytes.length === bytes.buffer.byteLength
      ? bytes.buffer as ArrayBuffer
      : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    source = image.createImageSource(data);
    const info = await source.getImageInfo(0);
    if (info.mimeType !== 'image/jpeg' || info.size.width !== frame.width || info.size.height !== frame.height) {
      return null;
    }
    const pixels = await source.createPixelMap({ desiredDynamicRange: image.DecodingDynamicRange.SDR });
    const pixelInfo = await pixels.getImageInfo();
    if (pixelInfo.size.width !== frame.width || pixelInfo.size.height !== frame.height) {
      void pixels.release().catch((): void => {});
      return null;
    }
    return pixels;
  } catch {
    return null;
  } finally {
    if (source !== undefined) void source.release().catch((): void => {});
  }
}

function releasePixelMap(pixels: image.PixelMap, published: boolean): void {
  if (!published) {
    try { void pixels.release().catch((): void => {}); } catch { /* ignore already-disposed PixelMap */ }
    return;
  }
  // Defer release after ArkUI drops its reference on the next render pass (matching BotAvatarImageStore).
  setTimeout((): void => {
    try { void pixels.release().catch((): void => {}); } catch { /* ignore already-disposed PixelMap */ }
  }, 200);
}

// MARK: - Session Live Computer Surface (D4, aligned with #427 computer-live-v1 protocol)

@Component
export struct ComputerLiveView {
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('handleVisibilityChange') foreground: boolean = true;
  @StorageProp(APP_INACTIVE_PRIVACY_KEY) @Watch('handleVisibilityChange') inactive: boolean = false;
  @StorageProp(SECURITY_LOCK_STATE_KEY) @Watch('handleVisibilityChange') security: SecurityLockSnapshot = emptySecuritySnapshot();
  @ObjectLink store: AppStore;
  @Prop @Watch('handleSessionPropChange') hostId: string = '';
  @Prop @Watch('handleSessionPropChange') sessionId: string = '';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop embedded: boolean = false;
  onClose?: () => void;

  @State private loading: boolean = true;
  @State private computer: SessionComputerUseState | null = null;
  @State private lastApp: string = '';
  @State private windowState: ComputerWindowState<image.PixelMap> = new ComputerWindowState<image.PixelMap>();
  @State private framePixels: image.PixelMap | undefined = undefined;
  @State private showDiagnostics: boolean = false;
  @State private tapGuardOpen: boolean = false;
  @State private controlBusy: boolean = false;
  @State private toggleBusy: boolean = false;
  @State private typeDraft: string = '';
  private unsub: HostEventUnsubscribe | null = null;
  private unsubConn: (() => void) | null = null;
  private unsubComputer: (() => void) | null = null;
  private windowStream: ComputerWindowStream<image.PixelMap> | null = null;
  private visible: boolean = false;
  private frameWidthVp: number = 0;
  private frameHeightVp: number = 0;
  private lastEpoch: string = '';
  private lastAckedSeq: number = 0;
  private lastAckedReq: string = '';
  private ackTimer: number = -1;
  private sessionLoadSeq: number = 0;

  aboutToAppear(): void {
    this.visible = true;
    this.windowStream = new ComputerWindowStream<image.PixelMap>({
      host: {
        isOnline: (): boolean => this.store.hostOnline(this.hostId),
        isVisible: (): boolean => this.canWatchWindow(),
        welcomeFeatures: (): readonly string[] => this.store.hostWelcomeFeatures(this.hostId),
        connectionGeneration: (): number => this.store.hostConnectionGeneration(this.hostId),
        confirmShowing: (): Promise<boolean> => this.store.confirmShowingSession(this.hostId, this.rawSessionId()),
        connect: (
          requestId: string,
          onStatus: (status: ComputerLiveStatus) => void,
          onDisconnect: () => void,
        ): ComputerLiveConnection | undefined => this.store.computerLiveConnection(
          this.hostId,
          requestId,
          this.rawSessionId(),
          onStatus,
          onDisconnect,
        ),
      },
      language: (): string => this.language,
      decodeFrame: (frame: ComputerLiveFrame): Promise<image.PixelMap | null> => decodeComputerLivePixelMap(frame),
      releaseImage: (pixels: image.PixelMap, published: boolean): void => releasePixelMap(pixels, published),
      nowMs: (): number => systemDateTime.getUptime(systemDateTime.TimeType.STARTUP),
      onState: (next: ComputerWindowState<image.PixelMap>): void => {
        this.applyWindowState(next);
      },
    });
    this.unsub = this.store.onHostEvent((hId: string, ev: HostWireEvent): void => {
      if (hId !== this.hostId) return;
      this.handleHostEvent(ev);
    });
    this.unsubConn = this.store.onHostConnectionChange((changedHostId: string): void => {
      if (changedHostId.length === 0 || changedHostId === this.hostId) {
        this.syncWindowStream();
      }
    });
    this.unsubComputer = this.store.onSessionComputerChange((fullSessionId: string, state: SessionComputerUseState | null): void => {
      if (fullSessionId === this.sessionId) {
        this.applyComputerState(state);
      }
    });
    const cached = this.store.sessionComputerState(this.sessionId);
    if (cached !== null) {
      this.applyComputerState(cached);
      this.loading = false;
    }
    void this.loadState(cached === null);
  }

  aboutToDisappear(): void {
    this.visible = false;
    this.clearAckTimer();
    this.windowStream?.stop();
    this.windowStream = null;
    if (this.unsub !== null) {
      this.unsub();
      this.unsub = null;
    }
    if (this.unsubConn !== null) {
      this.unsubConn();
      this.unsubConn = null;
    }
    if (this.unsubComputer !== null) {
      this.unsubComputer();
      this.unsubComputer = null;
    }
  }

  private clearAckTimer(): void {
    if (this.ackTimer >= 0) {
      clearTimeout(this.ackTimer);
      this.ackTimer = -1;
    }
  }

  private handleSessionPropChange(): void {
    if (!this.visible) return;
    this.clearAckTimer();
    this.windowStream?.stop();
    this.computer = null;
    this.lastApp = '';
    this.typeDraft = '';
    this.tapGuardOpen = false;
    this.showDiagnostics = false;
    this.frameWidthVp = 0;
    this.frameHeightVp = 0;
    this.lastEpoch = '';
    this.lastAckedReq = '';
    this.lastAckedSeq = 0;
    const cached = this.store.sessionComputerState(this.sessionId);
    if (cached !== null) {
      this.applyComputerState(cached);
      this.loading = false;
    }
    void this.loadState(cached === null);
  }

  private copy(): TerminalDevicesCopy {
    return terminalDevicesCopy(this.language);
  }

  private ui(): ComputerLiveUiStrings {
    return computerLiveUiStrings(this.language);
  }

  private rawSessionId(): string {
    return rawIdFromFullSession(this.sessionId);
  }

  private hostName(): string {
    return this.store.hostById(this.hostId)?.name ?? (this.language === 'zh-CN' ? '电脑' : 'Host');
  }

  private agentName(): string {
    const summary = this.sessionId.length > 0 ? this.store.findSession(this.sessionId) : undefined;
    if (summary !== undefined && summary.agentName.length > 0) return summary.agentName;
    return this.language === 'zh-CN' ? '智能体' : 'Agent';
  }

  private computerEnabledOnHost(): boolean {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    return this.store.hostSettingsByHost[this.hostId]?.computerUse?.enabled ?? false;
  }

  /** A computer without a screen of its own has nothing to turn on. */
  private canUseComputer(): boolean {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    return this.store.hostDetailsByHost[this.hostId]?.computerUse === true;
  }

  private canWatchWindow(): boolean {
    return this.visible && this.foreground && !this.inactive && !this.security.locked;
  }

  private isLive(): boolean {
    return this.computer !== null;
  }

  private heldByYou(): boolean {
    return this.windowState.hasControl;
  }

  private paused(): boolean {
    return this.heldByYou() || (this.computer?.heldByYou === true);
  }

  private agentOperating(): boolean {
    return this.computer !== null && !this.paused();
  }

  private pausedWithoutControl(): boolean {
    return this.paused() && !this.heldByYou();
  }

  private activeAppName(): string {
    if (this.computer !== null && (this.computer.app ?? '').length > 0) return this.computer.app!;
    return this.hostName();
  }

  private draftBytes(): number {
    return this.typeDraft.length === 0 ? 0 : utf8Encode(this.typeDraft).length;
  }

  private isOfficialOnlyBlocked(): boolean {
    if (!this.windowState.isOfficialRelay || this.windowState.reason === undefined) return false;
    return OFFICIAL_RELAY_BLOCKED_REASONS.includes(this.windowState.reason);
  }

  private applyWindowState(next: ComputerWindowState<image.PixelMap>): void {
    const nextEpoch = next.frame?.epoch ?? '';
    if ((nextEpoch.length > 0 && this.lastEpoch.length > 0 && nextEpoch !== this.lastEpoch) || !next.hasControl) {
      this.typeDraft = '';
    }
    if (nextEpoch.length > 0) this.lastEpoch = nextEpoch;
    if (next.stale && !this.windowState.stale) {
      this.store.showToast(
        computerLiveReasonText('stale_frame', undefined, true, next.hasControl, this.language),
      );
    }
    if (next.failed || !next.canTakeOver) {
      this.tapGuardOpen = false;
    }
    if (!next.failed) {
      this.showDiagnostics = false;
    }
    this.windowState = next;
    this.framePixels = next.image;
    if (next.frame === undefined || next.image === undefined) {
      this.clearAckTimer();
      return;
    }
    const seq = next.frame.seq;
    const reqId = next.requestId;
    if (this.lastAckedReq === reqId && this.lastAckedSeq === seq) {
      this.clearAckTimer();
      return;
    }
    this.clearAckTimer();
    this.ackTimer = setTimeout((): void => {
      this.ackTimer = -1;
      this.notifyFrameDisplayed(seq, reqId);
    }, 16);
  }

  private notifyFrameDisplayed(seq: number, requestId: string): void {
    if (!this.visible || requestId.length === 0) return;
    if (this.lastAckedReq === requestId && this.lastAckedSeq === seq) return;
    this.lastAckedReq = requestId;
    this.lastAckedSeq = seq;
    this.windowStream?.displayed(seq, requestId);
  }

  private handleVisibilityChange(): void {
    this.syncWindowStream();
  }

  private syncWindowStream(): void {
    const stream = this.windowStream;
    if (stream === null) return;
    stream.sync(this.canWatchWindow() && this.isLive() && this.rawSessionId().length > 0);
  }

  private applyComputerState(next: SessionComputerUseState | null): void {
    const previous = this.computer;
    this.computer = next;
    if (next !== null && (next.app ?? '').length > 0) {
      this.lastApp = next.app!;
    }
    if (previous?.heldByYou === true && next?.heldByYou !== true) {
      if (this.windowState.hasControl) {
        this.windowStream?.beginRelease();
        this.windowStream?.refresh();
      } else if (!this.controlBusy && this.windowState.image === undefined) {
        this.windowStream?.refresh();
      }
    }
    if (!this.agentOperating()) {
      this.tapGuardOpen = false;
    }
    if (previous === null && next !== null) {
      this.syncWindowStream();
    } else if (previous !== null && next === null) {
      this.typeDraft = '';
      this.windowStream?.stop();
    }
  }

  private handleHostEvent(ev: HostWireEvent): void {
    // Session patches and snapshots go through onSessionComputerChange. Older hosts also
    // send a separate computer.state event. Never apply an unscoped event to the open session.
    if (ev.type !== 'computer.state' || !this.visible) return;
    const event = ev.raw as ComputerStateEvent;
    const id = event.sessionId ?? event.id ?? '';
    if (id.length === 0 || (id !== this.rawSessionId() && id !== this.sessionId)) return;
    this.applyComputerState(parseSessionComputerUseState(event.computer === undefined ? ev.raw : event.computer));
  }

  private async loadState(showSpinner: boolean): Promise<void> {
    const loadSeq = ++this.sessionLoadSeq;
    const targetHostId = this.hostId;
    const targetSessionId = this.sessionId;
    const targetRawId = this.rawSessionId();
    if (showSpinner) this.loading = true;
    try {
      void this.store.loadHostAdminCore(targetHostId).catch((): void => {});
      if (targetRawId.length > 0) {
        const nextState = await this.store.refreshSessionComputer(targetHostId, targetRawId);
        if (this.visible && loadSeq === this.sessionLoadSeq && this.hostId === targetHostId &&
          this.sessionId === targetSessionId) {
          this.applyComputerState(nextState);
        }
      }
    } catch {
      // Fall back gracefully to idle view.
    } finally {
      if (showSpinner && loadSeq === this.sessionLoadSeq) {
        this.loading = false;
      }
    }
  }

  private async refreshComputerState(): Promise<void> {
    const targetHostId = this.hostId;
    const targetSessionId = this.sessionId;
    const targetRawId = this.rawSessionId();
    if (targetRawId.length === 0) return;
    try {
      const nextState = await this.store.refreshSessionComputer(targetHostId, targetRawId);
      if (this.visible && this.sessionId === targetSessionId) {
        this.applyComputerState(nextState);
      }
    } catch {
      // Keep live stream running even if metadata snapshot fails.
    }
  }

  private handleTakeOver(): void {
    if (this.controlBusy) return;
    this.tapGuardOpen = false;
    this.windowStream?.takeOver();
  }

  private async handleHandBack(): Promise<void> {
    if (this.controlBusy) return;
    this.controlBusy = true;
    this.typeDraft = '';
    this.tapGuardOpen = false;
    const onFailed = this.windowStream?.beginRelease();
    try {
      await this.store.computerHandBack(this.hostId, this.rawSessionId());
      this.windowStream?.refresh();
      await this.refreshComputerState();
    } catch (err) {
      onFailed?.();
      this.store.showToast(err instanceof Error ? err.message : String(err));
    } finally {
      this.controlBusy = false;
    }
  }

  private async handleStopUsing(): Promise<void> {
    if (this.controlBusy) return;
    this.controlBusy = true;
    this.typeDraft = '';
    this.tapGuardOpen = false;
    const onFailed = this.windowStream?.beginRelease();
    try {
      await this.store.computerStop(this.hostId, this.rawSessionId());
      await this.refreshComputerState();
    } catch (err) {
      onFailed?.();
      this.store.showToast(err instanceof Error ? err.message : String(err));
    } finally {
      this.controlBusy = false;
    }
  }

  private handleSendType(): void {
    const text = this.typeDraft;
    if (text.length === 0 || this.controlBusy || !this.windowState.canType) return;
    if (utf8Encode(text).length > COMPUTER_LIVE_MAX_TEXT_BYTES) return;
    if (this.windowStream?.type(text) === true) {
      this.typeDraft = '';
    }
  }

  private handleRefresh(): void {
    if (this.windowState.failed) {
      this.windowStream?.start();
    } else {
      this.windowStream?.refresh();
    }
  }

  private handleFrameTap(x: number, y: number): void {
    const frame = this.windowState.frame;
    if (frame === undefined || this.windowState.image === undefined) return;
    if (this.heldByYou()) {
      if (this.controlBusy || !this.windowState.canClick) return;
      const pt = mapWindowTapToNormalized(x, y, this.frameWidthVp, this.frameHeightVp);
      if (pt !== null) {
        this.windowStream?.click(frame.seq, pt.u, pt.v);
      }
      return;
    }
    if (this.agentOperating() && this.windowState.canTakeOver) {
      this.tapGuardOpen = true;
    }
  }

  private operatorSubtitleText(): string {
    if (this.pausedWithoutControl()) {
      return formatLiveCopy(this.ui().pausedWaitingSubtitle, 'agent', this.agentName());
    }
    if (this.heldByYou()) return this.ui().tapHandBackWhenDone;
    if (this.windowState.pending) return this.ui().waitingForControl;
    if (this.windowState.image === undefined) return this.ui().takeoverRequiresImage;
    if (!this.windowState.canTakeOver && this.windowState.reason !== undefined) return this.ui().viewingOnly;
    return this.copy().tapToTakeOverComputerDetail;
  }

  private async toggleHostComputerUse(enabled: boolean): Promise<void> {
    if (this.toggleBusy || !this.canUseComputer() || !this.canWatchWindow()) return;
    this.toggleBusy = true;
    try {
      await this.store.requestHost(this.hostId, 'settings.update', buildComputerUseTogglePatch(enabled));
      await this.store.loadHostAdminCore(this.hostId);
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
    } finally {
      this.toggleBusy = false;
    }
  }

  @Builder
  private WindowNoticeCard() {
    Scroll() {
      Column({ space: 12 }) {
        if (this.windowState.pendingNodeName.length > 0) {
          YuyuIcon({ icon: 'relay', iconSize: 28, tint: this.palette.control });
          Text(formatLiveCopy(this.ui().approveNodeTitle, 'name', this.windowState.pendingNodeName))
            .fontSize(16).fontWeight(600).fontColor(this.palette.ink).textAlign(TextAlign.Center);
          Text(this.ui().approveNodePrivacy)
            .fontSize(13).lineHeight(19).fontColor(this.palette.ink2).textAlign(TextAlign.Center);
          Text(this.ui().approveNodeHint)
            .fontSize(12).lineHeight(17).fontColor(this.palette.ink3).textAlign(TextAlign.Center);
          Row({ space: 10 }) {
            Button(this.ui().cancel)
              .layoutWeight(1).height(38).fontSize(13.5).fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink).backgroundColor(this.palette.subtle).borderRadius(999)
              .onClick((): void => { this.windowStream?.resolveNode(false); });
            Button(this.ui().useNode)
              .layoutWeight(1).height(38).fontSize(13.5).fontWeight(600)
              .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(999)
              .onClick((): void => { this.windowStream?.resolveNode(true); });
          }.width('100%').padding({ top: 4 });
        } else if (this.windowState.olderHost) {
          // Older host fallback: preserve the classic status card without an endless spinner.
          YuyuIcon({ icon: 'computer', iconSize: 30, tint: this.agentOperating() ? this.palette.fox : this.palette.control });
          Text(formatLiveCopy(formatLiveCopy(this.copy().computerWorkingInApp, 'agent', this.agentName()), 'app', this.activeAppName()))
            .fontSize(15).fontWeight(600).fontColor(this.palette.ink).textAlign(TextAlign.Center);
          Text(formatLiveCopy(this.copy().computerWindowRunsLive, 'host', this.hostName()))
            .fontSize(12.5).fontColor(this.palette.ink3).textAlign(TextAlign.Center);
          Text(computerLiveReasonText('update_host', undefined, false, false, this.language))
            .fontSize(13).lineHeight(19).fontColor(this.palette.ink2).textAlign(TextAlign.Center);
          Text('update_host')
            .fontSize(11.5).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink3);
        } else if (this.windowState.failed) {
          YuyuIcon({ icon: 'computer', iconSize: 26, tint: this.palette.ink3 });
          Text(this.windowState.reason === 'host_offline'
            ? this.ui().disconnectedFromComputer
            : this.ui().windowUnavailable)
            .fontSize(16).fontWeight(600).fontColor(this.palette.ink).textAlign(TextAlign.Center);
          if (this.isOfficialOnlyBlocked()) {
            Text(this.ui().officialOnlyHint)
              .fontSize(13).lineHeight(19).fontColor(this.palette.ink2).textAlign(TextAlign.Center);
          }
          Text(computerLiveReasonText(
            this.windowState.reason,
            this.windowState.stage,
            this.windowState.connected,
            this.windowState.hasControl,
            this.language,
          ))
            .fontSize(13.5).lineHeight(20).fontColor(this.palette.ink2).textAlign(TextAlign.Center);
          if (this.windowState.reason !== undefined) {
            Text(this.isOfficialOnlyBlocked()
              ? `relay_restricted · ${this.windowState.reason}`
              : this.windowState.reason)
              .fontSize(11.5).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink3);
          }
          if (this.windowState.failure !== undefined) {
            Row({ space: 4 }) {
              Text(this.ui().streamDiagnostics)
                .fontSize(12.5).fontWeight(FontWeight.Medium).fontColor(this.palette.control);
              YuyuIcon({
                icon: this.showDiagnostics ? 'chevron-up' : 'chevron-down',
                iconSize: 13,
                tint: this.palette.control,
              });
            }
            .padding({ top: 4, bottom: 2 })
            .onClick((): void => { this.showDiagnostics = !this.showDiagnostics; });
            if (this.showDiagnostics) {
              Column({ space: 4 }) {
                ForEach(computerLiveDiagnosticsLines(this.windowState.failure!, this.language), (line: string) => {
                  Text(line).fontSize(12).lineHeight(17).fontColor(this.palette.ink3).width('100%');
                }, (line: string): string => line);
              }
              .width('100%').padding(10).borderRadius(10).backgroundColor(this.palette.subtle);
            }
          }
          if (this.windowState.retryable && !this.controlBusy && this.store.hostOnline(this.hostId)) {
            Button(this.ui().retry)
              .height(34).padding({ left: 18, right: 18 }).fontSize(13).fontWeight(600)
              .fontColor(this.palette.ink).backgroundColor(this.palette.subtle).borderRadius(999)
              .onClick((): void => { this.handleRefresh(); });
          }
        } else {
          if (this.windowState.reason === undefined) {
            TurnDots({ phase: 'chase', color: this.palette.fox, dotGridSize: 20 });
          } else {
            YuyuIcon({ icon: 'computer', iconSize: 26, tint: this.palette.ink3 });
          }
          Text(computerLiveReasonText(
            this.windowState.reason,
            this.windowState.stage,
            this.windowState.connected,
            this.windowState.hasControl,
            this.language,
          ))
            .fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.palette.ink).textAlign(TextAlign.Center);
        }
      }
      .width('100%')
      .padding(20)
      .alignItems(HorizontalAlign.Center);
    }
    .width('92%')
    .constraintSize({ minHeight: 168, maxHeight: 360 })
    .borderRadius(16)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line })
    .shadow({ radius: 10, color: '#14000000', offsetY: 3 });
  }

  build() {
    Column({ space: 0 }) {
      if (!this.embedded) {
        Row({ space: 10 }) {
          if (this.onClose !== undefined) {
            Row() { BackArrow({ iconSize: 17, tint: this.palette.ink, onBack: (): void => { this.onClose?.(); } }); }
              .width(34).height(34).borderRadius(17).backgroundColor(this.palette.subtle)
              .justifyContent(FlexAlign.Center)
              .onClick((): void => { this.onClose?.(); });
          }
          Column({ space: 1 }) {
            Text(this.isLive() ? this.activeAppName() : this.copy().computerTitle)
              .fontSize(16).fontWeight(600).fontColor(this.palette.ink)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
            if (this.isLive() && (this.computer?.windowTitle ?? '').length > 0) {
              Text(this.computer!.windowTitle!)
                .fontSize(11.5).fontColor(this.palette.ink3)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
            }
          }.alignItems(HorizontalAlign.Start).layoutWeight(1);

          if (this.isLive() && this.windowState.image !== undefined) {
            if (computerLiveRouteLabel(this.windowState.route, this.language).length > 0) {
              Text(computerLiveRouteLabel(this.windowState.route, this.language))
                .fontSize(11).fontColor(this.palette.ink3).maxLines(1);
            }
            LiveStatusPill({
              label: this.copy().livePill,
              agentActive: this.agentOperating(),
              palette: this.palette,
            });
            Row() { YuyuIcon({ icon: 'refresh', iconSize: 15, tint: this.palette.control }); }
              .width(30).height(30).borderRadius(15).backgroundColor(this.palette.subtle)
              .justifyContent(FlexAlign.Center)
              .enabled(!this.windowState.pending && !this.controlBusy)
              .onClick((): void => { this.handleRefresh(); });
          }
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 10, bottom: 10 })
        .backgroundColor(this.palette.app)
        .alignItems(VerticalAlign.Center);

        Divider().color(this.palette.lineSubtle);
      }

      if (this.loading) {
        Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 22 }); }
          .layoutWeight(1).width('100%').justifyContent(FlexAlign.Center);
      } else if (this.isLive()) {
        // Active live computer window stage
        Stack({ alignContent: Alignment.Bottom }) {
          SurfaceDiagonalTray({ palette: this.palette, isDark: this.isDark });

          Column({ space: 10 }) {
            if (this.framePixels !== undefined && this.windowState.frame !== undefined) {
              // Active status capsule (only shown with a live picture; never spins when unavailable)
              Row({ space: 8 }) {
                if (this.agentOperating()) {
                  TurnDots({ phase: 'chase', color: this.palette.fox, dotGridSize: 12 });
                } else {
                  YuyuIcon({ icon: 'hand', iconSize: 13, tint: this.palette.control });
                }
                Text(this.agentOperating()
                  ? (this.computer?.action === 'reading' || this.computer?.action === 'read'
                    ? this.copy().computerReadingWindow
                    : this.copy().computerUsingApp)
                  : (this.heldByYou()
                    ? formatLiveCopy(formatLiveCopy(this.copy().computerYouControl, 'app', this.activeAppName()), 'host', this.hostName())
                    : this.ui().pausedForYou))
                  .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.palette.ink)
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
              }
              .padding({ left: 12, right: 12, top: 6, bottom: 6 })
              .borderRadius(999)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.agentOperating() ? this.palette.attRing : this.palette.line });

              // Fitted window frame with exact aspect ratio so tap coordinates map 1:1 to [0, 1) x [0, 1).
              Stack({ alignContent: Alignment.TopEnd }) {
                Image(this.framePixels!)
                  .width('100%')
                  .height('100%')
                  .objectFit(ImageFit.Fill)
                  .onComplete((): void => {
                    if (this.windowState.frame !== undefined) {
                      this.notifyFrameDisplayed(this.windowState.frame.seq, this.windowState.requestId);
                    }
                  })
                  .onAreaChange((_old: Area, next: Area): void => {
                    const nw = Number(next.width);
                    const nh = Number(next.height);
                    if (nw > 0 && nh > 0) {
                      this.frameWidthVp = nw;
                      this.frameHeightVp = nh;
                    }
                  })
                  .onClick((event: ClickEvent): void => {
                    this.handleFrameTap(event.x, event.y);
                  });

                if (this.agentOperating()) {
                  Column() {
                    AgentPointerBadge({ agentName: this.agentName(), palette: this.palette });
                  }.margin({ top: 10, right: 10 }).hitTestBehavior(HitTestMode.None);
                }
              }
              .aspectRatio(this.windowState.frame!.width / Math.max(1, this.windowState.frame!.height))
              .constraintSize({ maxWidth: '94%', maxHeight: 360 })
              .borderRadius(this.heldByYou() ? 6 : 12)
              .clip(true)
              .backgroundColor(this.palette.card)
              .border({
                width: this.agentOperating() ? 2.5 : 1,
                color: this.agentOperating() ? this.palette.fox : this.palette.lineStrong,
              })
              .shadow(this.agentOperating()
                ? { radius: 22, color: '#59F2581B', offsetY: 0 }
                : { radius: 14, color: '#1F000000', offsetY: 4 });

              if (this.windowState.reason !== undefined) {
                Text(`${computerLiveReasonText(this.windowState.reason, undefined, true, this.windowState.hasControl, this.language)} (${this.windowState.reason})`)
                  .fontSize(12).fontColor(this.palette.ink2).textAlign(TextAlign.Center)
                  .padding({ left: 18, right: 18 });
              }
            } else {
              this.WindowNoticeCard();
            }

            Text(formatLiveCopy(this.language === 'zh-CN'
              ? '这里仅显示 {agent} 正在操作的窗口，你的其他窗口不会出现在画面中。'
              : 'Only the window {agent} uses shows here. Your other windows stay out of it.', 'agent', this.agentName()))
              .fontSize(11.5).fontColor(this.palette.ink3).textAlign(TextAlign.Center)
              .padding({ left: 20, right: 20 });
          }
          .width('100%')
          .height('100%')
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center)
          .padding({ bottom: this.heldByYou() ? 132 : 88 });

          // Tap-guard popover when touching live window while agent operates
          if (this.tapGuardOpen && this.agentOperating() && this.windowState.canTakeOver) {
            Column() {
              SurfaceTapGuardBubble({
                title: formatLiveCopy(
                  formatLiveCopy(this.copy().tapToTakeOverTitle, 'agent', this.agentName()),
                  'target',
                  this.activeAppName(),
                ),
                detail: this.copy().tapToTakeOverComputerDetail,
                takeOverLabel: this.copy().takeOver,
                busy: this.controlBusy || this.windowState.pending,
                palette: this.palette,
                isDark: this.isDark,
                onTakeOver: (): void => { this.handleTakeOver(); },
                onDismiss: (): void => { this.tapGuardOpen = false; },
              });
            }
            .width('100%').height('100%')
            .justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Center)
            .onClick((): void => { this.tapGuardOpen = false; });
          }

          // Bottom operator bar + remote typing input when user controls a live window frame
          Column({ space: 8 }) {
            if (this.heldByYou() && this.windowState.image !== undefined) {
              if (this.draftBytes() > COMPUTER_LIVE_MAX_TEXT_BYTES) {
                Text(this.ui().textLimitError)
                  .fontSize(12).fontColor(this.palette.dangerStrong)
                  .padding({ left: 16, right: 16 });
              }
              Row({ space: 8 }) {
                TextInput({
                  text: this.typeDraft,
                  placeholder: this.ui().typeInWindowPlaceholder,
                })
                  .placeholderColor(this.palette.faint)
                  .fontSize(13.5).fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
                  .borderRadius(12).padding({ left: 12, right: 12, top: 8, bottom: 8 }).layoutWeight(1)
                  .onChange((v: string): void => { this.typeDraft = v; })
                  .onSubmit((): void => { this.handleSendType(); });
                Button(this.ui().send)
                  .height(36).fontSize(13).fontWeight(600)
                  .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
                  .enabled(this.windowState.canType && !this.controlBusy &&
                    this.typeDraft.length > 0 && this.draftBytes() <= COMPUTER_LIVE_MAX_TEXT_BYTES)
                  .onClick((): void => { this.handleSendType(); });
              }
              .width('94%')
              .padding(8)
              .borderRadius(16)
              .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
                policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
                colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
                inactiveColor: this.palette.card,
              })
              .border({ width: 0.5, color: this.palette.line });
            }

            if (this.windowState.reason !== 'host_offline' || this.paused()) {
              SurfaceOperatorCard({
                mode: this.paused() ? 'you' : 'agent',
                title: this.heldByYou()
                  ? formatLiveCopy(formatLiveCopy(this.copy().computerYouControl, 'app', this.activeAppName()), 'host', this.hostName())
                  : (this.pausedWithoutControl()
                    ? this.ui().pausedForYou
                    : formatLiveCopy(formatLiveCopy(this.copy().computerWorkingInApp, 'agent', this.agentName()), 'app', this.activeAppName())),
                subtitle: this.operatorSubtitleText(),
                stopLabel: this.copy().stopUsing,
                takeOverLabel: this.copy().takeOver,
                handBackLabel: this.copy().handBack,
                showStop: !this.paused(),
                showTakeOver: !this.paused() && !this.windowState.olderHost,
                takeOverEnabled: this.windowState.canTakeOver && this.windowState.image !== undefined && !this.controlBusy,
                showTakeOverWhilePaused: this.pausedWithoutControl() && !this.windowState.olderHost,
                busy: this.controlBusy || this.windowState.pending,
                palette: this.palette,
                isDark: this.isDark,
                onStop: (): void => { void this.handleStopUsing(); },
                onTakeOver: (): void => { this.handleTakeOver(); },
                onHandBack: (): void => { void this.handleHandBack(); },
              });
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Center)
          .margin({ bottom: 14 });
        }
        .layoutWeight(1)
        .width('100%');
      } else {
        // Idle (`Not in use`) state + owner-editable Kettu-blue Toggle
        Scroll() {
          Column({ space: 16 }) {
            Column({ space: 10 }) {
              YuyuIcon({ icon: 'computer', iconSize: 34, tint: this.palette.faint });
              Text(formatLiveCopy(this.copy().computerNotInUseTitle, 'agent', this.agentName()))
                .fontSize(16).fontWeight(600).fontColor(this.palette.ink).textAlign(TextAlign.Center);
              Text(formatLiveCopy(this.copy().computerNotInUseBody, 'host', this.hostName()))
                .fontSize(13.5).lineHeight(20).fontColor(this.palette.ink2).textAlign(TextAlign.Center);
            }
            .width('100%')
            .padding({ top: 28, bottom: 12, left: 12, right: 12 })
            .alignItems(HorizontalAlign.Center);

            if (this.lastApp.length > 0) {
              Row({ space: 10 }) {
                YuyuIcon({ icon: 'apps', iconSize: 16, tint: this.palette.ink3 });
                Text(formatLiveCopy(this.copy().computerLastUsed, 'app', this.lastApp))
                  .fontSize(13.5).fontColor(this.palette.ink2).layoutWeight(1);
              }
              .width('100%')
              .padding(14)
              .borderRadius(14)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line });
            }

            if (this.canUseComputer()) {
              Column({ space: 8 }) {
                Row({ space: 12 }) {
                  Text(formatLiveCopy(this.copy().computerToggleOnHost, 'host', this.hostName()))
                    .fontSize(14.5).fontWeight(FontWeight.Medium).fontColor(this.palette.ink).layoutWeight(1);
                  Toggle({ type: ToggleType.Switch, isOn: this.computerEnabledOnHost() })
                    .selectedColor(this.palette.switchOn)
                    .enabled(!this.toggleBusy)
                    .onChange((isOn: boolean): void => {
                      if (isOn !== this.computerEnabledOnHost()) {
                        void this.toggleHostComputerUse(isOn);
                      }
                    });
                }
                .width('100%')
                .padding({ left: 14, right: 14, top: 10, bottom: 10 })
                .borderRadius(14)
                .backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line })
                .alignItems(VerticalAlign.Center);

                Text(this.copy().computerOwnerFootnote)
                  .fontSize(12).lineHeight(18).fontColor(this.palette.ink3).padding({ left: 4, right: 4 });
              }.width('100%');
            }
          }
          .width('100%')
          .padding(16);
        }
        .align(Alignment.Top)
        .layoutWeight(1)
        .width('100%')
        .backgroundColor(this.palette.desk);
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.app);
  }
}

@Component
export struct ComputerUsePage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('followUse') foreground: boolean = true;
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  @Prop sessionId: string = '';
  @Prop liveMode: boolean = false;
  @Prop embedded: boolean = false;
  onBack: () => void = () => {};

  @State loading: boolean = true;
  @State olderHost: boolean = false;
  @State busyControl: boolean = false;
  @State toggleBusy: boolean = false;
  @State use: ComputerUseReading = unreadComputerUse();
  private shown: boolean = false;
  private useWatch: ComputerUseWatch = new ComputerUseWatch(
    (): HostSessions => this.store.requireHostClient(this.hostId),
    (): boolean => !this.liveMode && this.support() === 'supported' && this.cuaSettings().enabled,
    (reading: ComputerUseReading): void => { this.use = reading; },
  );

  aboutToAppear(): void {
    this.shown = true;
    void this.load();
  }

  aboutToDisappear(): void {
    this.shown = false;
    this.followUse();
  }

  /** Keeps up with who uses the computer while the page is in front. */
  private followUse(): void {
    if (this.shown && this.foreground) this.useWatch.watch();
    else this.useWatch.unwatch();
  }

  private async load(): Promise<void> {
    this.loading = true;
    this.olderHost = false;
    try {
      await this.store.loadHostAdminCore(this.hostId);
      const sup = this.support();
      if (sup === 'supported') {
        await this.store.refreshHostComputerUse(this.hostId);
      }
    } catch (err) {
      if (err instanceof HostCallError && err.code === 'unknown_method') {
        this.olderHost = true;
      }
    } finally {
      this.loading = false;
      this.followUse();
    }
  }

  private hostOS(): ComputerHostOS | undefined {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    const details = this.store.hostDetailsByHost[this.hostId];
    const host = this.store.hostById(this.hostId);
    return detectComputerHostOS(details?.system ?? host?.platform ?? '');
  }

  private support(): ComputerUseSupport {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    if (this.olderHost) return 'older';
    const details = this.store.hostDetailsByHost[this.hostId];
    if (details === undefined) return 'loading';
    if (details.kind === 'daemon' && details.computerUse !== true) return 'unsupported';
    return resolveComputerUseSupport(true, details.computerUse);
  }

  private cuaSettings(): HostComputerUseSettings {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    return this.store.hostSettingsByHost[this.hostId]?.computerUse ?? defaultHostComputerUseSettings();
  }

  private cuaStatus(): ComputerUseStatus | undefined {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    return this.store.hostComputerUseByHost[this.hostId];
  }

  private platformDisplay(): ComputerUsePlatformDisplay {
    return resolveComputerUsePlatformDisplay(this.hostOS(), this.cuaStatus());
  }

  private permLabel(perm: ComputerPermission): string {
    const s = hostAdminStrings(this.strings.language);
    if (perm === 'granted') return s.computerUsePermGranted;
    if (perm === 'denied') return s.computerUsePermDenied;
    if (perm === 'not-determined') return s.computerUsePermPending;
    return s.computerUsePermUnknown;
  }

  private permColor(perm: ComputerPermission): string {
    if (perm === 'granted') return this.palette.success;
    if (perm === 'denied') return this.palette.dangerStrong;
    return this.palette.warning;
  }

  private linuxText(disp: ComputerUsePlatformDisplayLinux): string {
    const s = hostAdminStrings(this.strings.language);
    if (disp.linuxKind === 'x11') return s.computerUseLinuxX11;
    if (disp.linuxKind === 'waylandGNOME') return s.computerUseLinuxWaylandGnome;
    if (disp.linuxKind === 'waylandKDE') return s.computerUseLinuxWaylandKde;
    if (disp.linuxKind === 'waylandOther') return disp.desktop ? `${s.computerUseLinuxWaylandOther} (${disp.desktop})` : s.computerUseLinuxWaylandOther;
    return s.computerUseLinuxNoDisplay;
  }

  private async triggerHandBack(): Promise<void> {
    if (this.busyControl || !this.shown || !this.foreground || !this.use.canHandBack) return;
    this.busyControl = true;
    try {
      const handedBack = await this.useWatch.handBack();
      showAppToast(computerHandBackDoneText(handedBack, this.strings.language), '', undefined, 'check-circle');
    } catch (err) {
      showAppToast(computerHandBackFailedText(err, this.strings.language));
    } finally {
      this.busyControl = false;
    }
  }

  private async toggleEnabled(enabled: boolean): Promise<void> {
    if (this.toggleBusy || !this.shown || !this.foreground || this.support() !== 'supported') return;
    this.toggleBusy = true;
    try {
      await this.store.requestHost(this.hostId, 'settings.update', buildComputerUseTogglePatch(enabled));
      await this.store.loadHostAdminCore(this.hostId);
    } catch (err) {
      showAppToast(err instanceof Error ? err.message : String(err));
    } finally {
      this.toggleBusy = false;
      this.followUse();
    }
  }

  private async triggerStop(): Promise<void> {
    if (this.busyControl || !this.shown || !this.foreground || !this.use.canStop) return;
    this.busyControl = true;
    try {
      const stopped = await this.useWatch.stop();
      showAppToast(computerStopDoneText(stopped, this.strings.language), '', undefined, 'stop-circle');
    } catch (err) {
      showAppToast(computerStopFailedText(err, this.strings.language));
    } finally {
      this.busyControl = false;
    }
  }

  @Builder
  private KeycapRow(keys: string[]) {
    Row({ space: 4 }) {
      ForEach(keys, (k: string, idx: number) => {
        Text(k)
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontFamily(MONO_FONT_FAMILY)
          .fontWeight(600)
          .fontColor(this.palette.ink)
          .padding({ left: 7, right: 7, top: 3, bottom: 3 })
          .borderRadius(6)
          .backgroundColor(this.palette.subtle)
          .border({ width: 0.75, color: this.palette.lineStrong });
      }, (k: string, idx: number): string => `${idx}:${k}`);
    }
  }

  build() {
    if (this.liveMode) {
      ComputerLiveView({
        store: this.store,
        hostId: this.hostId,
        sessionId: this.sessionId,
        palette: this.palette,
        language: this.strings.language,
        isDark: this.isDark,
        embedded: this.embedded,
        onClose: (): void => this.onBack(),
      });
    } else {
      Column() {
      PageTitleBar({
        title: hostAdminStrings(this.strings.language).computerUseTitle,
        backLabel: hostAdminStrings(this.strings.language).back,
        palette: this.palette,
        isDark: this.isDark,
        textStep: this.store.textSizeIndex,
        onBack: (): void => this.onBack(),
      });

      Scroll() {
        Column({ space: 16 }) {
          if (this.loading) {
            Row() {
              TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20 });
            }
            .padding({ top: 40 })
            .justifyContent(FlexAlign.Center)
            .width('100%');
          } else if (this.support() === 'unsupported') {
            Row({ space: 10 }) {
              YuyuIcon({ icon: 'server', iconSize: 18, tint: this.palette.ink3 });
              Text(hostAdminStrings(this.strings.language).computerUseUnsupportedDaemon)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink2)
                .layoutWeight(1);
            }
            .padding(14)
            .borderRadius(14)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .width('100%');
          } else if (this.support() === 'older') {
            Row({ space: 10 }) {
              YuyuIcon({ icon: 'info', iconSize: 18, tint: this.palette.ink3 });
              Text(hostAdminStrings(this.strings.language).computerUseOlderHost)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink2)
                .layoutWeight(1);
            }
            .padding(14)
            .borderRadius(14)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .width('100%');
          } else {
            // Driver missing warning
            if (this.cuaStatus() !== undefined && !this.cuaStatus()!.driver) {
              Row({ space: 10 }) {
                YuyuIcon({ icon: 'alert', iconSize: 18, tint: this.palette.warning });
                Column({ space: 3 }) {
                  Text(hostAdminStrings(this.strings.language).computerUseDriverMissingTitle)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontWeight(600)
                    .fontColor(this.palette.ink);
                  Text(hostAdminStrings(this.strings.language).computerUseDriverMissingBody)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink2);
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);
              }
              .padding(14)
              .borderRadius(14)
              .backgroundColor(this.palette.warningTint)
              .border({ width: 0.5, color: this.palette.warning })
              .width('100%');
            }

            // Read-only settings summary card
            Column() {
              Row() {
                Text(hostAdminStrings(this.strings.language).computerUseEnabledRow)
                  .fontSize(scaledFont(15, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
                Toggle({ type: ToggleType.Switch, isOn: this.cuaSettings().enabled })
                  .selectedColor(this.palette.switchOn)
                  .enabled(!this.toggleBusy)
                  .onChange((isOn: boolean): void => {
                    if (isOn !== this.cuaSettings().enabled) {
                      void this.toggleEnabled(isOn);
                    }
                  });
              }
              .padding({ left: 14, right: 14, top: 12, bottom: 12 })
              .width('100%');

              Divider().color(this.palette.lineSubtle).margin({ left: 14 });

              Row() {
                Text(hostAdminStrings(this.strings.language).computerUsePauseOnUseRow)
                  .fontSize(scaledFont(15, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
                Text(this.cuaSettings().pauseOnUse
                  ? hostAdminStrings(this.strings.language).on
                  : hostAdminStrings(this.strings.language).off)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2);
              }
              .padding({ left: 14, right: 14, top: 12, bottom: 12 })
              .width('100%');

              Divider().color(this.palette.lineSubtle).margin({ left: 14 });

              Row({ space: 8 }) {
                Text(hostAdminStrings(this.strings.language).computerUseStopShortcutRow)
                  .fontSize(scaledFont(15, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
                this.KeycapRow(computerUseShortcutKeys(this.cuaSettings().stopShortcut, this.hostOS()));
              }
              .padding({ left: 14, right: 14, top: 10, bottom: 10 })
              .width('100%');
            }
            .borderRadius(14)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .width('100%');

            Text(hostAdminStrings(this.strings.language).computerUseReadOnlyFootnote)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .padding({ left: 4, right: 4 })
              .width('100%');

            // Platform permissions card
            if (this.platformDisplay().kind === 'macOS') {
              Column({ space: 8 }) {
                Text(hostAdminStrings(this.strings.language).computerUsePermissionsTitle)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(600)
                  .fontColor(this.palette.ink3)
                  .padding({ left: 4 });

                Column() {
                  Row() {
                    Text(hostAdminStrings(this.strings.language).computerUseAccessibility)
                      .fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontColor(this.palette.ink).layoutWeight(1);
                    Text(this.permLabel((this.platformDisplay() as ComputerUsePlatformDisplayMacOS).accessibility))
                      .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontWeight(600)
                      .fontColor(this.permColor((this.platformDisplay() as ComputerUsePlatformDisplayMacOS).accessibility));
                  }
                  .padding({ left: 14, right: 14, top: 12, bottom: 12 }).width('100%');

                  Divider().color(this.palette.lineSubtle).margin({ left: 14 });

                  Row() {
                    Text(hostAdminStrings(this.strings.language).computerUseScreenRecording)
                      .fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontColor(this.palette.ink).layoutWeight(1);
                    Text(this.permLabel((this.platformDisplay() as ComputerUsePlatformDisplayMacOS).screenRecording))
                      .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontWeight(600)
                      .fontColor(this.permColor((this.platformDisplay() as ComputerUsePlatformDisplayMacOS).screenRecording));
                  }
                  .padding({ left: 14, right: 14, top: 12, bottom: 12 }).width('100%');
                }
                .borderRadius(14).backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line }).width('100%');
              }
              .alignItems(HorizontalAlign.Start)
              .width('100%');
            } else if (this.platformDisplay().kind === 'windows') {
              Column({ space: 6 }) {
                Text(hostAdminStrings(this.strings.language).computerUseWindowsTitle)
                  .fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink);
                Text(hostAdminStrings(this.strings.language).computerUseWindowsNote)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontColor(this.palette.ink2);
              }
              .alignItems(HorizontalAlign.Start)
              .padding(14).borderRadius(14).backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line }).width('100%');
            } else if (this.platformDisplay().kind === 'linux') {
              Column({ space: 6 }) {
                Text(hostAdminStrings(this.strings.language).computerUseLinuxTitle)
                  .fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink);
                Text(this.linuxText(this.platformDisplay() as ComputerUsePlatformDisplayLinux))
                  .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2);
              }
              .alignItems(HorizontalAlign.Start)
              .padding(14).borderRadius(14).backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line }).width('100%');
            }

            // Always-allowed apps
            Column({ space: 8 }) {
              Text(hostAdminStrings(this.strings.language).computerUseAllowedAppsTitle)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(600)
                .fontColor(this.palette.ink3)
                .padding({ left: 4 });

              Column() {
                if (this.cuaSettings().allowedApps.length === 0) {
                  Text(hostAdminStrings(this.strings.language).computerUseNoAllowedApps)
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .padding(14);
                } else {
                  ForEach(this.cuaSettings().allowedApps, (app: ComputerUseAllowedApp, idx: number) => {
                    Column() {
                      if (idx > 0) Divider().color(this.palette.lineSubtle).margin({ left: 14 });
                      Row({ space: 10 }) {
                        YuyuIcon({ icon: 'apps', iconSize: 16, tint: this.palette.ink2 });
                        Text(app.name)
                          .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                          .fontColor(this.palette.ink)
                          .layoutWeight(1);
                      }
                      .padding({ left: 14, right: 14, top: 11, bottom: 11 })
                      .width('100%');
                    }
                  }, (app: ComputerUseAllowedApp): string => app.id);
                }
              }
              .borderRadius(14)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .width('100%');
            }
            .alignItems(HorizontalAlign.Start)
            .width('100%');

            // Active session emergency controls
            if (this.cuaSettings().enabled) {
              Column({ space: 8 }) {
                Text(hostAdminStrings(this.strings.language).computerUseControlsTitle)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(600)
                  .fontColor(this.palette.ink3)
                  .padding({ left: 4 });

                Row({ space: 10 }) {
                  Button(hostAdminStrings(this.strings.language).computerUseHandBack)
                    .height(42).layoutWeight(1)
                    .fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(FontWeight.Medium)
                    .fontColor(this.use.canHandBack ? this.palette.ink : this.palette.disabled)
                    .backgroundColor(this.palette.card)
                    .border({ width: 0.5, color: this.palette.line }).borderRadius(12)
                    .enabled(this.use.canHandBack && !this.busyControl)
                    .onClick((): void => { void this.triggerHandBack(); });

                  Button(hostAdminStrings(this.strings.language).computerUseEmergencyStop)
                    .height(42).borderRadius(12).layoutWeight(1)
                    .fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(600)
                    .fontColor('#FFFFFF')
                    .backgroundColor(this.use.canStop ? this.palette.dangerStrong : this.palette.disabled)
                    .enabled(this.use.canStop && !this.busyControl)
                    .onClick((): void => { void this.triggerStop(); });
                }
                .width('100%');

                Text(computerUseLine(this.use, this.strings.language))
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .padding({ left: 4, right: 4 })
                  .width('100%');
              }
              .alignItems(HorizontalAlign.Start)
              .width('100%');
            }
          }
        }
        .padding({ left: 16, right: 16, top: 12, bottom: 32 + this.bottomInset })
        .width('100%');
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .scrollBar(BarState.Off);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
    }
  }
}
