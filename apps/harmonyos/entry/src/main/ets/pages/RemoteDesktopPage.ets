import { display, window } from '@kit.ArkUI';
import { systemDateTime } from '@kit.BasicServicesKit';
import { REMOTE_DESKTOP_PLUGIN_ID, RemoteDesktopStickyModifiers, yuyuShownName } from '@yuyu/kit';
import type {
  DesktopEvent, InstalledYuyuPlugin, RemoteDesktopInputEvent, RemoteDesktopQuality, RemoteDesktopVideoPacket,
} from '@yuyu/kit';
import { RemoteDesktopCanvas } from '../components/RemoteDesktopCanvas';
import { RemoteDesktopToolbar } from '../components/RemoteDesktopToolbar';
import { RemoteDesktopVideoController } from '../components/RemoteDesktopVideoSurface';
import { YuyuIcon } from '../components/YuyuIcon';
import {
  APP_INACTIVE_PRIVACY_KEY, BOTTOM_INSET_KEY, HOST_FOREGROUND_KEY, MAIN_WINDOW_KEY, SIDE_INSET_KEY,
  WINDOW_HEIGHT_KEY, WINDOW_WIDTH_KEY,
} from '../entryability/EntryAbility';
import type { AppStore } from '../state/AppStore';
import { RemoteDesktopOrientation } from '../state/RemoteDesktopOrientation';
import {
  DesktopChoices, DesktopOutput, DesktopReconnect, DesktopViewState, RemoteDesktopViewer,
} from '../state/RemoteDesktopViewer';
import { emptySecuritySnapshot, SECURITY_LOCK_STATE_KEY, SecurityLockSnapshot } from '../state/SecurityLockStore';
import type { ThemePalette } from '../theme/Palette';
import { desktopStrings, DesktopStrings } from '../yuyu/RemoteDesktopStrings';
import {
  p2pAcrossNetworksText,
  rdApprovalRetryText,
  rdApprovalTimeoutText,
} from '../yuyu/YuyuDesktopText';

// Measures the screen, because a tablet's split window can be as small as a phone.
function hasPhoneScreen(): boolean {
  try {
    const screen = display.getDefaultDisplaySync();
    return Math.min(screen.width, screen.height) / screen.densityPixels < 600;
  } catch {
    return false;
  }
}

function readOrientation(): window.Orientation | undefined {
  try {
    return AppStorage.get<window.Window>(MAIN_WINDOW_KEY)?.getPreferredOrientation();
  } catch {
    return undefined;
  }
}

function writeOrientation(orientation: window.Orientation): void {
  const win = AppStorage.get<window.Window>(MAIN_WINDOW_KEY);
  if (win === undefined) return;
  try {
    void win.setPreferredOrientation(orientation).catch((): void => {});
  } catch {
    // The window is already gone.
  }
}

@Component
export struct RemoteDesktopPage {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop language: string;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean;
  onBack: () => void = () => {};
  @StorageProp(WINDOW_WIDTH_KEY) @Watch('syncOrientation') windowWidth: number = 390;
  @StorageProp(WINDOW_HEIGHT_KEY) @Watch('syncOrientation') windowHeight: number = 840;
  @StorageProp(SECURITY_LOCK_STATE_KEY) @Watch('syncOrientation') security: SecurityLockSnapshot = emptySecuritySnapshot();
  @StorageProp(APP_INACTIVE_PRIVACY_KEY) inactive: boolean = false;
  @State private attempt: number = 0;
  @State private phone: boolean = false;
  @State private reconnecting: boolean = false;
  // These outlive the stage, which every retry replaces.
  private choices: DesktopChoices = new DesktopChoices();
  private reconnect: DesktopReconnect = new DesktopReconnect(
    (): boolean => !this.inactive && this.store.desktopReachable(this.hostId),
    (): void => { this.attempt++; },
    (active: boolean): void => { this.reconnecting = active; },
    (): number => systemDateTime.getUptime(systemDateTime.TimeType.STARTUP));
  private orientation: RemoteDesktopOrientation<window.Orientation> = new RemoteDesktopOrientation<window.Orientation>({
    follow: window.Orientation.AUTO_ROTATION_UNSPECIFIED,
    portrait: window.Orientation.USER_ROTATION_PORTRAIT,
    landscape: window.Orientation.USER_ROTATION_LANDSCAPE,
    read: readOrientation,
    write: writeOrientation,
  });

  aboutToAppear(): void {
    this.syncOrientation();
  }

  aboutToDisappear(): void {
    this.reconnect.stop();
    this.orientation.leave();
  }

  // Tablets and unfolded screens already turn on their own.
  private syncOrientation(): void {
    this.phone = hasPhoneScreen();
    if (this.phone && !this.security.locked) this.orientation.enter();
    else this.orientation.leave();
  }

  build() {
    Stack() {
      ForEach([this.attempt], (attempt: number) => {
        DesktopStage({
          store: this.store, hostId: this.hostId, language: this.language, palette: this.palette, isDark: this.isDark,
          reconnecting: this.reconnecting, reconnect: this.reconnect, choices: this.choices,
          phone: this.phone, retry: attempt > 0, onBack: this.onBack,
          onRotate: (): void => this.orientation.turn(this.windowWidth < this.windowHeight),
          onRetry: (): void => {
            this.reconnect.stop();
            this.attempt++;
          },
        });
      }, (attempt: number): string => attempt.toString());
    }.width('100%').height('100%');
  }
}

@Component
struct DesktopMetric {
  @Prop label: string;
  @Prop value: string;

  build() {
    Row() {
      Text(this.label).fontSize(13).fontColor('#C7CBD2');
      Blank();
      Text(this.value).fontSize(13).fontColor('#FFFFFF').fontWeight(FontWeight.Medium);
    }.width('100%');
  }
}

@Component
struct DesktopStage {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop @Watch('onLanguageChanged') language: string;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean;
  @Prop phone: boolean;
  @Prop reconnecting: boolean;
  reconnect?: DesktopReconnect;
  choices: DesktopChoices = new DesktopChoices();
  retry: boolean = false;
  onBack: () => void = () => {};
  onRotate: () => void = () => {};
  onRetry: () => void = () => {};
  @StorageProp(BOTTOM_INSET_KEY) bottom: number = 0;
  @StorageProp(SIDE_INSET_KEY) side: number = 0;
  @StorageProp(WINDOW_WIDTH_KEY) windowWidth: number = 390;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('checkVisibility') foreground: boolean = true;
  @StorageProp(APP_INACTIVE_PRIVACY_KEY) @Watch('checkVisibility') inactive: boolean = false;
  @StorageProp(SECURITY_LOCK_STATE_KEY) @Watch('checkVisibility') security: SecurityLockSnapshot = emptySecuritySnapshot();
  @State private info: DesktopViewState = new DesktopViewState();
  @State private trackpad: boolean = true;
  @State private chrome: boolean = true;
  @State private ime: boolean = false;
  @State private details: boolean = false;
  @State private stickyRevision: number = 0;
  @State private resetId: number = 0;
  @State private zoom: number = 1;
  @State private videoWidth: number = 0;
  @State private videoHeight: number = 0;
  @State private cursorX: number = -1;
  @State private cursorY: number = -1;
  @State private cursorVisible: boolean = true;
  private sticky: RemoteDesktopStickyModifiers = new RemoteDesktopStickyModifiers();
  private video: RemoteDesktopVideoController = new RemoteDesktopVideoController();
  private desktopOutput?: DesktopOutput;
  private viewer?: RemoteDesktopViewer;
  private visible: boolean = false;
  private streamed: boolean = false;

  private copy(): DesktopStrings { return desktopStrings(this.language); }

  private onLanguageChanged(): void {
    if (this.desktopOutput !== undefined) {
      this.desktopOutput.language = this.language;
    }
  }

  aboutToAppear(): void {
    this.visible = true;
    this.trackpad = this.choices.trackpad ?? (this.phone || this.windowWidth < 600);
    const output: DesktopOutput = {
      language: this.language,
      update: (state: DesktopViewState): void => {
        if (!this.visible) return;
        if (this.info.screen !== state.screen || (this.info.control && !state.control) ||
          (this.info.phase === 'live' && state.phase === 'opening')) {
          this.ime = false;
          this.clearModifiers();
          this.resetId++;
          this.cursorX = -1;
          this.cursorY = -1;
        }
        this.info = state;
        if (state.phase === 'live' && !this.streamed) {
          this.streamed = true;
          this.reconnect?.stop();
        }
        if (state.phase === 'stopped') {
          this.video.close();
          this.reconnect?.stopped(state, this.streamed);
        }
      },
      cursor: (x: number, y: number, visible: boolean): void => {
        this.cursorX = x;
        this.cursorY = y;
        this.cursorVisible = visible;
      },
      video: (packet: RemoteDesktopVideoPacket): void => this.video.submit(packet),
      resetDisplay: (presented: () => void): void => this.video.resetDisplay(presented),
      depth: (): number => this.video.decoderQueueDepth(),
      nowMs: (): number => systemDateTime.getUptime(systemDateTime.TimeType.STARTUP),
    };
    this.desktopOutput = output;
    const plugin = this.store.hostPlugins(this.hostId).find((p: InstalledYuyuPlugin): boolean =>
      p.id === REMOTE_DESKTOP_PLUGIN_ID);
    const viewer = new RemoteDesktopViewer(output, plugin?.contents.version);
    this.viewer = viewer;
    if (!this.foreground || this.inactive || this.security.locked) {
      viewer.close('paused');
      return;
    }
    this.video.onResolutionLimit = (): void => viewer.close('resolution');
    this.video.onDecodeFailed = (): void => viewer.decodeFailed();
    this.video.onDecoderDrained = (): void => viewer.drained();
    this.video.onVideoSizeChanged = (width: number, height: number): void => {
      this.videoWidth = width;
      this.videoHeight = height;
    };
    this.video.onHardwareDecoderUnavailable = (): void => {
      viewer.close('disconnected');
      if (this.visible && !this.choices.jpeg && this.foreground && !this.security.locked && !this.inactive) {
        this.choices.jpeg = true;
        this.onRetry();
      }
    };
    const binding = this.store.desktopConnection(this.hostId,
      (event: DesktopEvent): void => viewer.event(event), (): void => viewer.lose());
    void viewer.start(binding, this.choices, this.retry);
  }

  aboutToDisappear(): void {
    this.visible = false;
    this.viewer?.close('paused');
    this.video.close();
  }

  private checkVisibility(): void {
    if (this.security.locked || !this.foreground) {
      this.reconnect?.stop();
      this.viewer?.close('paused');
      this.video.close();
    } else if (this.inactive) this.release();
  }

  private leave(): void {
    this.viewer?.close('paused');
    this.onBack();
  }

  private clearModifiers(): void {
    this.sticky.clearAll();
    this.stickyRevision++;
  }

  private release(): void {
    this.clearModifiers();
    this.viewer?.release();
  }

  private canSendInput(): boolean {
    return this.visible && this.foreground && !this.inactive && !this.security.locked &&
      this.info.phase === 'live' && this.info.control;
  }

  private input(event: RemoteDesktopInputEvent, canvas: boolean): void {
    if (!this.canSendInput()) return;
    if (canvas && (event.kind === 'key' || event.kind === 'mouseButton') && event.action !== 'up') {
      const modifiers = this.sticky.activeModifiers();
      if (modifiers.length > 0) {
        for (const key of event.modifiers ?? []) {
          if (!modifiers.includes(key)) modifiers.push(key);
        }
        event.modifiers = modifiers;
        if (event.kind !== 'key' || !/^(Shift|Meta|Control|Alt)(Left|Right)$/.test(event.code)) {
          this.sticky.consumeOneShot();
          this.stickyRevision++;
        }
      }
    }
    this.viewer?.input(event);
  }

  private route(): string {
    if (this.info.route === 'p2p') return 'P2P';
    if (this.info.route === 'direct') return this.copy().direct;
    if (this.info.route === 'rdRelay') return this.copy().rdVia.replace('%s', () => this.info.nodeName);
    if (this.info.route === 'ownRelay') return this.copy().own;
    return '';
  }

  private statusText(): string {
    const copy = this.copy();
    const issue = this.info.issue;
    const brand = yuyuShownName(this.language.toLowerCase().startsWith('zh'));
    if (issue === 'offline') return copy.offline;
    if (issue === 'install') return copy.install;
    if (issue === 'enable') return copy.enable;
    if (issue === 'unsupported') return copy.unsupported.replace('%s', brand);
    if (issue === 'permission') return copy.permission.replace('%s', brand);
    if (issue === 'timeout') return copy.timeout;
    if (issue === 'resolution') return copy.resolution;
    if (issue === 'paused') return copy.paused;
    if (issue === 'restricted') {
      return this.info.failure?.relay === 'approval-timeout'
        ? rdApprovalRetryText(this.language)
        : copy.help;
    }
    return copy.disconnected;
  }

  private statusTitle(): string {
    const issue = this.info.issue;
    if (issue === 'resolution') return this.copy().sizeTitle;
    if (issue === 'restricted') return this.copy().restricted;
    if (issue === 'install' || issue === 'enable' || issue === 'unsupported' || issue === 'permission') {
      return this.copy().setup;
    }
    return this.copy().ended;
  }

  private directReason(): string {
    const direct = this.info.failure?.direct;
    const copy = this.copy();
    if (direct === 'noAddresses') return copy.none;
    if (direct === 'cellular') return copy.cellular;
    if (direct === 'localNetworkDenied') return copy.localDenied;
    if (direct === 'timedOut') return copy.timedOut;
    if (direct === 'handshake') return copy.handshake;
    return copy.unreachable;
  }

  private peerReason(): string {
    const peer = this.info.failure?.peer;
    const copy = this.copy();
    if (peer?.kind === 'offline') return copy.peerOffline;
    if (peer?.kind === 'unsupported') return copy.peerUnsupported;
    if (peer?.kind === 'handshake') return copy.handshake;
    if (peer?.kind === 'negotiation') {
      const reason = peer.localDiagnosis ?? peer.reason;
      if (reason === 'symmetric_nat') return copy.nat;
      if (reason === 'udp_blocked') return copy.blocked;
      if (reason === 'no_stun') return p2pAcrossNetworksText(this.language);
      if (reason === 'rate_limited') return copy.retryLater;
      if (reason === 'timeout') return copy.timedOut;
      if (reason === 'unsupported') return copy.peerUnsupported;
    }
    return copy.ice;
  }

  private relayReason(): string {
    const copy = this.copy();
    const failure = this.info.failure;
    if (!failure) return copy.noRelay;
    const node = failure.nodeName || copy.rdNode;
    switch (failure.relay) {
      case 'busy': return copy.rdBusy.replace('%s', () => node);
      case 'account-limit': return copy.rdLimit.replace('%s', failure.maxStreams.toString());
      case 'signed-out': return copy.rdSignIn;
      case 'host-signed-out': return copy.rdHostSignIn;
      case 'forbidden': return copy.rdMismatch;
      case 'policy': return copy.rdPolicy;
      case 'host-policy': return copy.rdHostPolicy;
      case 'unsupported': return copy.rdUpdate;
      case 'declined': return copy.rdDeclined;
      case 'approval-timeout': return rdApprovalTimeoutText(this.language);
      case 'no-node': return copy.rdUnavailable;
      case 'node-failed': return copy.rdFailed.replace('%s', () => node);
      case 'failed': return copy.relayFailed;
      default: return copy.noRelay;
    }
  }

  private notice(): string {
    if (this.info.notice === 'encoder_fallback') return this.copy().compatibility;
    if (this.info.notice === 'uipi_blocked') return this.copy().limited;
    if (this.info.notice === 'display_asleep' || this.info.notice === 'no_active_display') return this.copy().asleep;
    return '';
  }

  @Builder
  private StageReason(title: string, reason: string) {
    Row({ space: 12 }) {
      YuyuIcon({ icon: 'alert', iconSize: 17, tint: this.palette.warning });
      Column({ space: 4 }) {
        Text(title).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
        Text(reason).fontSize(14).fontColor(this.palette.ink2).lineHeight(21);
      }.alignItems(HorizontalAlign.Start).layoutWeight(1);
    }.alignItems(VerticalAlign.Top).padding(15).width('100%');
  }

  @Builder
  private RelayNotice() {
    Scroll() {
      Column({ space: 18 }) {
        YuyuIcon({ icon: 'relay', iconSize: 32, tint: this.palette.control });
        Text(this.copy().rdAsk.replace('%s', () => this.info.approval))
          .fontSize(21).fontWeight(FontWeight.Bold).textAlign(TextAlign.Center).fontColor(this.palette.ink);
        Text(this.copy().rdPrivacy).fontSize(15).fontColor(this.palette.ink2).lineHeight(23);
        Button(this.copy().rdAllow).height(46).width('100%')
          .backgroundColor(this.palette.primaryBg).fontColor(this.palette.primaryInk)
          .onClick((): void => {
            if (this.visible && this.foreground && !this.security.locked && !this.inactive) this.viewer?.answer(true);
          });
        Button(this.copy().rdDecline).height(46).width('100%')
          .backgroundColor(this.palette.card).fontColor(this.palette.ink).onClick((): void => this.viewer?.answer(false));
      }.width('100%').constraintSize({ maxWidth: 460 }).padding(26);
    }.width('100%').height('100%').backgroundColor(this.palette.app);
  }

  @Builder
  private StatusPanel() {
    Scroll() {
      Column({ space: 18 }) {
        Column({ space: 10 }) {
          Row() {
            YuyuIcon({ icon: 'computer', iconSize: 29, tint: this.palette.control });
          }.width(58).height(58).justifyContent(FlexAlign.Center).borderRadius(17).backgroundColor(this.palette.controlTint);
          Text(this.store.hostById(this.hostId)?.name ?? this.copy().title)
            .fontSize(14).fontColor(this.palette.ink2).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
          Text(this.statusTitle()).fontSize(23).fontWeight(FontWeight.Bold).fontColor(this.palette.ink)
            .textAlign(TextAlign.Center);
        }.width('100%');
        if (this.info.issue === 'restricted') {
          Column() {
            this.StageReason(this.copy().direct, this.directReason());
            Divider().color(this.palette.line);
            this.StageReason(this.copy().peer, this.peerReason());
            Divider().color(this.palette.line);
            this.StageReason(this.copy().relay, this.relayReason());
          }.backgroundColor(this.palette.card).borderRadius(18).border({ width: 0.5, color: this.palette.line });
        }
        Text(this.statusText()).fontSize(15).fontColor(this.palette.ink2).lineHeight(23).textAlign(TextAlign.Center);
        Row({ space: 12 }) {
          Button(this.copy().leave).backgroundColor(this.palette.card).fontColor(this.palette.ink)
            .height(46).layoutWeight(1).onClick((): void => this.leave());
          Button(this.info.issue === 'resolution' ? this.copy().smooth : this.copy().retry)
            .backgroundColor(this.palette.primaryBg).fontColor(this.palette.primaryInk).height(46).layoutWeight(1)
            .onClick((): void => {
              if (this.info.issue === 'resolution') this.choices.quality = 'smooth';
              this.onRetry();
            });
        }.width('100%');
      }.width('100%').constraintSize({ maxWidth: 490 }).padding({ left: 22, right: 22, top: 30, bottom: this.bottom + 30 });
    }.width('100%').height('100%').backgroundColor(this.palette.app).scrollBar(BarState.Auto);
  }

  @Builder
  private Metrics() {
    Scroll() {
      Column({ space: 9 }) {
        DesktopMetric({
          label: this.copy().codec, value: this.info.codec + '   ' + this.videoWidth + ' × ' + this.videoHeight,
        });
        DesktopMetric({ label: this.copy().latency, value: this.info.rtt + ' ms' });
        DesktopMetric({ label: this.copy().frames, value: this.info.fps + ' FPS' });
        DesktopMetric({ label: this.copy().speed, value: (this.info.bitrate / 1000000).toFixed(1) + ' Mbps' });
        DesktopMetric({ label: this.copy().dropped, value: this.info.dropped.toString() });
        DesktopMetric({ label: this.copy().zoom, value: this.zoom.toFixed(1) + '×' });
        if (this.zoom > 1) {
          Button(this.copy().reset).fontSize(13).backgroundColor('#35FFFFFF').fontColor(Color.White)
            .onClick((): void => { this.resetId++; });
        }
      }.width('100%').padding(16);
    }.width('85%').constraintSize({ maxWidth: 320, maxHeight: '46%' }).borderRadius(18).backgroundColor('#ED202228');
  }

  @Builder
  private Header() {
    Column({ space: 9 }) {
      Row({ space: 8 }) {
        Row() {
          YuyuIcon({ icon: 'close', iconSize: 19, tint: '#FFFFFF' });
        }.width(40).height(40).justifyContent(FlexAlign.Center).backgroundColor('#CE25272D').borderRadius(20)
          .accessibilityText(this.copy().leave).onClick((): void => this.leave());
        Row({ space: 7 }) {
          Column().width(7).height(7).borderRadius(4).backgroundColor(this.info.phase === 'live' ? '#67DBA1' : '#F9BA64');
          Text(this.store.hostById(this.hostId)?.name ?? this.copy().title)
            .fontSize(14).fontWeight(FontWeight.Medium).fontColor(Color.White).maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
          if (this.route()) {
            Text(this.route()).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
              .constraintSize({ maxWidth: '45%' }).fontSize(11).fontColor('#BBE5D5').padding({ left: 7, right: 7, top: 3, bottom: 3 })
              .backgroundColor('#2445CFA6').borderRadius(8);
          }
          if (this.info.phase === 'live') {
            Text((this.info.rtt ? this.info.rtt + ' ms  ·  ' : '') + this.info.fps + ' FPS')
              .fontSize(12).fontColor('#E4E6E9');
            YuyuIcon({ icon: 'activity', iconSize: 15, tint: '#E4E6E9' });
          }
        }.layoutWeight(1).height(40).padding({ left: 14, right: 14 })
          .backgroundColor('#CE25272D').borderRadius(20).accessibilityDescription(this.copy().stats)
          .onClick((): void => { this.details = !this.details; });
      }.width('100%').constraintSize({ maxWidth: 600 });
      if (this.info.phase === 'live' && !this.info.control) {
        Row({ space: 10 }) {
          Text(this.info.owner ? this.copy().inUse.replace('%s', this.info.owner) :
            this.info.operator ? this.copy().operator : this.copy().view)
            .fontColor(Color.White).fontSize(13).layoutWeight(1).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
          Button(this.info.owner || this.info.operator ? this.copy().takeOver : this.copy().request)
            .fontSize(13).height(32).fontColor(Color.White).backgroundColor('#3DFFFFFF')
            .onClick((): void => this.viewer?.setMode('control', !!this.info.owner || this.info.operator));
        }.padding({ left: 14, right: 6, top: 5, bottom: 5 }).borderRadius(20).backgroundColor('#DA27282D')
          .width('100%').constraintSize({ maxWidth: 440 });
      }
      if (this.notice()) {
        Text(this.notice()).fontColor(Color.White).fontSize(13).backgroundColor('#D0393B40').padding(11).borderRadius(15);
      }
      if (this.details && this.info.phase === 'live') {
        this.Metrics();
      }
    }.width('100%').padding({ left: this.side + 12, right: this.side + 12, top: 10 });
  }

  @Builder
  private Controls() {
    Column() {
      RemoteDesktopToolbar({
        palette: this.palette, isDark: this.isDark, language: this.language,
        platform: this.store.hostById(this.hostId)?.platform ?? '',
        canControl: this.canSendInput(), trackpad: this.trackpad, canRotate: this.phone, quality: this.info.quality,
        displayIndex: this.info.screens.indexOf(this.info.screen), displayCount: this.info.screens.length,
        imeOpen: this.ime, sticky: this.sticky, stickyRevision: $stickyRevision,
        onInput: (event: RemoteDesktopInputEvent): void => this.input(event, false),
        onIme: (open: boolean): void => { this.ime = open; },
        onTrackpad: (trackpad: boolean): void => {
          this.trackpad = trackpad;
          this.choices.trackpad = trackpad;
        },
        onQuality: (quality: RemoteDesktopQuality): void => this.viewer?.setQuality(quality),
        onDisplay: (index: number): void => {
          this.clearModifiers();
          this.viewer?.selectDisplay(this.info.screens[index]);
        },
        onMode: (): void => this.viewer?.setMode(this.info.control ? 'view' : 'control'),
        onRotate: (): void => this.onRotate(),
        onRelease: (): void => this.release(),
      });
    }.width('100%').padding({ left: this.side, right: this.side, bottom: this.bottom + 10 });
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (this.info.approval) {
        this.RelayNotice();
      } else if (this.info.phase === 'stopped' && !this.reconnecting) {
        this.StatusPanel();
      } else {
        RemoteDesktopCanvas({
          controller: this.video, videoWidth: this.videoWidth, videoHeight: this.videoHeight, trackpad: this.trackpad,
          canControl: this.canSendInput(), imeOpen: this.ime, cursorX: this.cursorX, cursorY: this.cursorY,
          controlling: this.info.control, cursorIncluded: this.info.cursorIncluded, cursorVisible: this.cursorVisible,
          resetId: this.resetId,
          onInput: (event: RemoteDesktopInputEvent): void => this.input(event, true),
          onRelease: (): void => this.release(),
          onToggleChrome: (): void => { this.chrome = !this.chrome; this.ime = false; this.details = false; },
          onZoom: (value: number): void => { this.zoom = value; },
        });
        if (this.info.phase !== 'live') {
          // The last picture can still be behind this notice.
          Column({ space: 14 }) {
            LoadingProgress().width(28).height(28).color('#FFFFFF');
            Text(this.reconnecting ? this.copy().reconnecting :
              this.info.phase === 'checking' ? this.copy().checking : this.copy().opening)
              .fontColor('#F0FFFFFF').fontSize(15);
          }.padding(18).borderRadius(18).backgroundColor('#B3000000');
        }
        if (this.chrome || this.info.phase !== 'live') {
          Column() {
            this.Header();
          }.position({ x: 0, y: 0 }).width('100%');
          if (this.info.phase === 'live') {
            Column() {
              this.Controls();
            }.position({ x: 0, y: '100%' }).markAnchor({ y: '100%' }).width('100%');
          }
        }
      }
    }.width('100%').height('100%').backgroundColor(Color.Black);
  }
}
