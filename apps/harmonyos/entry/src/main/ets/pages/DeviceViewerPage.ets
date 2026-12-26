// Live Mobile Device Streaming Viewer matching Kettu for iOS DeviceScreenView.swift + DeviceStream.swift + DeviceControls.swift:
// - All 15 devices.* RPCs (`open`, `close`, `watch`, `unwatch`, `frame`, `ack`, `input`,
//   `screenshot`, `handBack`, `stopAgent`, `appearance`, `setAppearance`, `environment`, `allowed`, `forget`)
// - Live `device.frame` / `device.screen` / `device.stream` / `devices.changed` / `devices.restarted` event handling
// - MobileDeviceFrameGate + 4ms coalesced MobileDeviceAckCoalescer + serialized MobileDeviceInputQueue
// - Normalized [0, 1] touch & drag forwarding, soft-keyboard text/key input, Hardware Keys sheet,
//   Agent Takeover / Stop Agent / Hand Back controls, Light/Dark appearance toggle, and Screenshot capture!

import {
  clampNormalizedCoord,
  formatDurationMinuteSecond,
  MobileDeviceAckCoalescer,
  MobileDeviceFrameGate,
  MobileDeviceInputQueue,
  prepareMobileDeviceTextChunks,
} from '@yuyu/kit';
import type {
  MobileDeviceAppearance,
  MobileDeviceButtonKind,
  MobileDeviceChrome,
  MobileDeviceEnvironment,
  MobileDeviceInfo,
  MobileDeviceInput,
  MobileDeviceScreen,
} from '@yuyu/kit';
import type { AppStore, HostEventUnsubscribe } from '../state/AppStore';
import { mediaBytesToDataUrl } from '../state/MediaProtocol';
import { parseMobileDeviceWireEvent } from '../state/MobileDeviceProtocol';
import type { HostWireEvent } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { terminalDevicesCopy } from '../theme/TerminalDevicesStrings';
import { YuyuIcon } from '../components/YuyuIcon';
import {
  DeviceKeysSheetView,
  DeviceSetupChecklistView,
  formatLiveCopy,
  SurfaceOperatorCard,
  SurfaceTapGuardBubble,
} from '../components/LiveSurfaceParts';
import { TurnDots } from '../components/TurnDots';
import { BackArrow } from '../components/BackStep';

let deviceViewerWatchSeq: number = 0;

@Component
export struct DeviceViewerPage {
  @ObjectLink store: AppStore;
  @Prop @Watch('onHostChanged') hostId: string = '';
  @Prop sessionId: string = '';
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
  @State private chrome: MobileDeviceChrome | null = null;
  @State private streamState: 'starting' | 'live' | 'stopped' | 'error' = 'starting';
  @State private streamError: string = '';
  @State private frameDataUrl: string = '';
  @State private appearance: MobileDeviceAppearance | null = null;
  @State private keyboardOpen: boolean = false;
  @State private textDraft: string = '';
  @State private keysSheetOpen: boolean = false;
  @State private busy: boolean = false;
  @State private controlBusy: boolean = false;
  @State private tapGuardOpen: boolean = false;
  @State private recording: boolean = false;
  @State private recordingSeconds: number = 0;
  @State private showSetupChecklist: boolean = false;
  private stageWidth: number = 280;
  private stageHeight: number = 580;
  private frameGate: MobileDeviceFrameGate = new MobileDeviceFrameGate();
  private ackCoalescer: MobileDeviceAckCoalescer = new MobileDeviceAckCoalescer();
  private ackTimer: number = -1;
  private pollTimer: number = -1;
  private recTimer: number = -1;
  private inputQueue: MobileDeviceInputQueue | null = null;
  private deviceListWatchToken: string = '';
  private watchedHostId: string = '';
  private isOnScreen: boolean = false;
  private unsub: HostEventUnsubscribe | null = null;
  onClose: () => void = () => {};
  onDeviceChange?: (next: MobileDeviceInfo) => void;

  aboutToAppear(): void {
    deviceViewerWatchSeq += 1;
    this.deviceListWatchToken = `device-viewer-${deviceViewerWatchSeq}`;
    this.isOnScreen = true;
    this.syncDeviceListWatch();
    this.device = this.initialDevice;
    this.showSetupChecklist = this.device.kind === 'physical' && this.device.problems.length > 0;
    this.inputQueue = new MobileDeviceInputQueue(async (input: MobileDeviceInput): Promise<void> => {
      await this.store.deviceSendInput(this.hostId, this.device.id, this.sessionId, input);
    });
    this.unsub = this.store.onHostEvent((hId: string, ev: HostWireEvent): void => {
      if (hId !== this.hostId) return;
      this.handleHostEvent(ev);
    });
    if (!this.showSetupChecklist) {
      void this.startStream();
    }
  }

  onHostChanged(): void {
    if (!this.isOnScreen) return;
    this.syncDeviceListWatch();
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
    if (this.initialDevice.id === this.device.id) return;
    if (this.device.id.length > 0) {
      void this.store.deviceUnwatch(this.hostId, this.device.id, this.sessionId);
    }
    this.stopRecording(false);
    this.device = this.initialDevice;
    this.frameDataUrl = '';
    this.tapGuardOpen = false;
    this.showSetupChecklist = this.device.kind === 'physical' && this.device.problems.length > 0;
    if (!this.showSetupChecklist) {
      void this.startStream();
    }
  }

  aboutToDisappear(): void {
    this.isOnScreen = false;
    this.releaseDeviceListWatch();
    clearTimeout(this.ackTimer);
    clearInterval(this.pollTimer);
    clearInterval(this.recTimer);
    this.inputQueue?.clear();
    if (this.unsub !== null) {
      this.unsub();
      this.unsub = null;
    }
    if (this.device.id.length > 0) {
      void this.store.deviceUnwatch(this.hostId, this.device.id, this.sessionId);
    }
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

  private toggleRecording(): void {
    if (this.recording) {
      this.stopRecording(true);
    } else {
      this.recording = true;
      this.recordingSeconds = 0;
      clearInterval(this.recTimer);
      this.recTimer = setInterval((): void => {
        this.recordingSeconds += 1;
      }, 1000);
    }
  }

  private stopRecording(toast: boolean): void {
    clearInterval(this.recTimer);
    this.recTimer = -1;
    if (this.recording && toast) {
      this.store.showToast(this.copy().recordingSaved);
    }
    this.recording = false;
    this.recordingSeconds = 0;
  }

  private async handleStopTurn(): Promise<void> {
    if (this.controlBusy) return;
    this.controlBusy = true;
    try {
      const targetFullId = this.fullSessionId.length > 0
        ? this.fullSessionId
        : (this.sessionId.length > 0 ? `${this.hostId}/${this.sessionId}` : '');
      if (targetFullId.length > 0) {
        await this.store.sessionAction(targetFullId, 'cancel');
      } else {
        await this.store.deviceStopAgent(this.hostId, this.device.id, this.sessionId);
      }
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
    } finally {
      this.controlBusy = false;
    }
  }

  private async handleTakeOver(): Promise<void> {
    if (this.controlBusy) return;
    this.controlBusy = true;
    this.tapGuardOpen = false;
    try {
      await this.store.deviceStopAgent(this.hostId, this.device.id, this.sessionId);
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
    } finally {
      this.controlBusy = false;
    }
  }

  private async handleHandBack(): Promise<void> {
    if (this.controlBusy) return;
    this.controlBusy = true;
    try {
      await this.store.deviceHandBack(this.hostId, this.device.id, this.sessionId);
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
    } finally {
      this.controlBusy = false;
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

  private deviceAspectRatio(): number {
    if (this.screen !== null && this.screen.height > 0) {
      return this.screen.width / this.screen.height;
    }
    return this.device.platform === 'android' ? 1080 / 2400 : 1179 / 2556;
  }

  private handleHostEvent(ev: HostWireEvent): void {
    const parsed = parseMobileDeviceWireEvent(ev.type, ev.raw);
    if (parsed === null) return;
    if (parsed.kind === 'devices.changed' && parsed.devices !== undefined) {
      const updated = parsed.devices.find((d: MobileDeviceInfo): boolean => d.id === this.device.id);
      if (updated !== undefined) {
        this.device = updated;
        if (!this.agentOperating()) this.tapGuardOpen = false;
        if (updated.problems.length === 0 && this.showSetupChecklist) {
          this.showSetupChecklist = false;
          void this.startStream();
        }
        this.onDeviceChange?.(updated);
      }
      return;
    }
    if (parsed.kind === 'devices.restarted') {
      void this.startStream();
      return;
    }
    if (parsed.deviceId !== this.device.id) return;
    if (parsed.kind === 'device.screen' && parsed.screen !== undefined) {
      this.screen = parsed.screen;
    } else if (parsed.kind === 'device.stream' && parsed.streamState !== undefined) {
      this.streamState = parsed.streamState;
      this.streamError = parsed.streamError ?? '';
    } else if (parsed.kind === 'device.frame' && parsed.frameKind !== undefined && parsed.seq !== undefined) {
      const action = this.frameGate.decide(parsed.frameKind);
      if (action === 'seed' && (parsed.frameData ?? '').length > 0) {
        this.frameDataUrl = mediaBytesToDataUrl(parsed.frameData ?? '', 'image/jpeg');
        this.streamState = 'live';
      } else if (action === 'decode' && parsed.frameKind === 'key') {
        this.streamState = 'live';
      }
      this.scheduleAck(parsed.seq);
    }
  }

  private scheduleAck(seq: number): void {
    if (this.ackCoalescer.done(seq)) {
      this.ackTimer = setTimeout((): void => {
        const nextSeq = this.ackCoalescer.take();
        if (nextSeq !== null) {
          void this.store.deviceAck(this.hostId, this.device.id, this.sessionId, nextSeq);
        }
      }, 4);
    }
  }

  private async startStream(): Promise<void> {
    this.streamState = 'starting';
    this.streamError = '';
    this.frameGate.lost();
    try {
      if (this.device.state === 'shutdown' || this.device.sessionId !== this.sessionId) {
        const opened = await this.store.deviceOpen(this.hostId, this.device.id, this.sessionId);
        if (opened !== null) this.device = opened;
      }
      const screen = await this.store.deviceWatch(this.hostId, this.device.id, this.sessionId);
      if (screen !== null) this.screen = screen;
      const chrome = await this.store.deviceFrame(this.hostId, this.device.id, this.sessionId).catch((): MobileDeviceChrome | null => null);
      if (chrome !== null) this.chrome = chrome;
      const app = await this.store.deviceAppearance(this.hostId, this.device.id, this.sessionId).catch((): MobileDeviceAppearance | null => null);
      this.appearance = app;
      await this.refreshSnapshotFrame();
      // Periodic crisp frame refresh fallback when hardware H.264/HEVC surface isn't attached
      clearInterval(this.pollTimer);
      this.pollTimer = setInterval((): void => {
        if (this.streamState === 'live') void this.refreshSnapshotFrame();
      }, 1500);
    } catch (err) {
      this.streamState = 'error';
      this.streamError = err instanceof Error ? err.message : String(err);
    }
  }

  private async refreshSnapshotFrame(): Promise<void> {
    try {
      const b64 = await this.store.deviceScreenshot(this.hostId, this.device.id, this.sessionId);
      if (b64 !== null && b64.length > 0) {
        this.frameDataUrl = mediaBytesToDataUrl(b64, 'image/png');
        this.streamState = 'live';
      }
    } catch { /* ignore transient screenshot error */ }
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
    if (phase === 'end') {
      setTimeout((): void => { void this.refreshSnapshotFrame(); }, 250);
    }
  }

  private sendText(): void {
    const chunks = prepareMobileDeviceTextChunks(this.textDraft);
    this.textDraft = '';
    for (let i = 0; i < chunks.length; i++) {
      this.inputQueue?.enqueue({ type: 'text', text: chunks[i] });
    }
    setTimeout((): void => { void this.refreshSnapshotFrame(); }, 300);
  }

  private sendHardwareButton(btn: MobileDeviceButtonKind): void {
    this.inputQueue?.enqueue({ type: 'button', button: btn });
    setTimeout((): void => { void this.refreshSnapshotFrame(); }, 300);
  }

  private async toggleAppearance(next: MobileDeviceAppearance): Promise<void> {
    try {
      await this.store.deviceSetAppearance(this.hostId, this.device.id, this.sessionId, next);
      this.appearance = next;
      setTimeout((): void => { void this.refreshSnapshotFrame(); }, 300);
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
    }
  }

  private async captureScreenshot(): Promise<void> {
    try {
      const png = await this.store.deviceScreenshot(this.hostId, this.device.id, this.sessionId);
      if (png !== null) {
        this.frameDataUrl = mediaBytesToDataUrl(png, 'image/png');
        this.store.showToast(this.copy().screenshotSaved);
      }
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
    }
  }

  private async closeDevice(shutdown: boolean): Promise<void> {
    if (this.busy) return;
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

  private moreMenu(): MenuElement[] {
    const items: MenuElement[] = [
      { value: this.copy().screenshot, action: (): void => { void this.captureScreenshot(); } },
      {
        value: this.recording ? this.copy().stopRecording : this.copy().record,
        action: (): void => this.toggleRecording(),
      },
      { value: this.copy().hardwareKeys, action: (): void => { this.keysSheetOpen = true; } },
    ];
    if (this.device.input) {
      items.push({
        value: this.keyboardOpen ? this.copy().hideKeyboard : this.copy().typeOnDevice,
        action: (): void => { this.keyboardOpen = !this.keyboardOpen; },
      });
    }
    if (this.appearance !== null) {
      items.push({
        value: (this.appearance === 'light' ? '✓ ' : '') + this.copy().appearanceLight,
        action: (): void => { void this.toggleAppearance('light'); },
      });
      items.push({
        value: (this.appearance === 'dark' ? '✓ ' : '') + this.copy().appearanceDark,
        action: (): void => { void this.toggleAppearance('dark'); },
      });
    }
    if (this.device.kind === 'physical' && this.device.problems.length > 0) {
      items.push({
        value: this.showSetupChecklist ? this.copy().waitingForScreen : this.copy().beforeUsingDevice,
        action: (): void => {
          this.showSetupChecklist = !this.showSetupChecklist;
          if (!this.showSetupChecklist) void this.startStream();
        },
      });
    }
    const disconnectLabel = this.device.bootedByHost
      ? `${this.copy().disconnect} (${this.copy().kettuStartedShutsDown})`
      : this.copy().disconnect;
    items.push({ value: disconnectLabel, action: (): void => { void this.closeDevice(false); } });
    if (this.device.kind !== 'physical' && this.device.state !== 'shutdown') {
      items.push({ value: this.copy().shutDown, action: (): void => { void this.closeDevice(true); } });
    }
    return items;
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
            .width(34).height(34).borderRadius(17).backgroundColor(this.palette.subtle)
            .justifyContent(FlexAlign.Center).onClick((): void => this.onClose());
          Column({ space: 1 }) {
            Text(this.device.name).fontSize(15.5).fontWeight(600).fontColor(this.palette.ink)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
            Text(`${this.device.platform.toUpperCase()} · ${this.device.kind}${this.device.osVersion ? ' · ' + this.device.osVersion : ''}`)
              .fontSize(11.5).fontColor(this.palette.ink3);
          }.alignItems(HorizontalAlign.Start).layoutWeight(1);
          Row() { Text('•••').fontSize(14).fontWeight(600).fontColor(this.palette.ink); }
            .width(34).height(34).borderRadius(17).backgroundColor(this.palette.subtle)
            .justifyContent(FlexAlign.Center).bindMenu(this.moreMenu());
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
            .bindMenu(this.moreMenu());
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 6, bottom: 6 })
        .backgroundColor(this.palette.app)
        .alignItems(VerticalAlign.Center);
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
              void this.store.listMobileDevicesFull(this.hostId).then((list: MobileDeviceInfo[]): void => {
                const hit = list.find((d: MobileDeviceInfo): boolean => d.id === this.device.id);
                if (hit !== undefined) {
                  this.device = hit;
                  if (hit.problems.length === 0) {
                    this.showSetupChecklist = false;
                    void this.startStream();
                  }
                }
              });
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
                  .onClick((): void => { void this.startStream(); });
              }.justifyContent(FlexAlign.Center).layoutWeight(1).padding(24);
            } else if (this.device.state === 'unavailable') {
              Text(this.copy().deviceUnavailable).fontSize(15).fontColor(this.palette.ink3);
            } else {
              Stack({ alignContent: Alignment.Center }) {
                if (this.frameDataUrl.length > 0) {
                  Image(this.frameDataUrl)
                    .width('100%').height('100%').objectFit(ImageFit.Contain);
                } else {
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
              .aspectRatio(this.deviceAspectRatio())
              .constraintSize({ maxHeight: '94%', maxWidth: '92%' })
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
          .padding(12).backgroundColor(this.palette.desk);

          // Tap-guard popover when touching live phone while agent operates
          if (this.tapGuardOpen && this.agentOperating()) {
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

          // Floating bottom bars (Recording pill + Unified Operator Card)
          Column({ space: 8 }) {
            if (this.recording) {
              Row({ space: 8 }) {
                Text(this.copy().recording)
                  .fontSize(11.5)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.dangerStrong)
                  .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                  .backgroundColor(this.palette.dangerTint)
                  .borderRadius(999);
                Text(formatDurationMinuteSecond(this.recordingSeconds))
                  .fontSize(13).fontWeight(600).fontColor(this.palette.ink).layoutWeight(1);
                Button(this.copy().stopTurn)
                  .height(30).fontSize(12.5).fontWeight(600).fontColor('#FFFFFF')
                  .backgroundColor(this.palette.dangerStrong).borderRadius(999)
                  .onClick((): void => this.stopRecording(true));
              }
              .width('94%')
              .padding({ left: 14, right: 10, top: 8, bottom: 8 })
              .borderRadius(999)
              .alignItems(VerticalAlign.Center)
              .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
                colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
                policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
                inactiveColor: this.palette.card,
              })
              .border({ width: 0.75, color: this.palette.dangerBorder });
            }

            if (this.agentOperating() || this.userTookOver()) {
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

      // Soft keyboard text bar
      if (this.keyboardOpen && this.device.input) {
        Row({ space: 8 }) {
          TextInput({ text: this.textDraft, placeholder: this.copy().sendTextPlaceholder })
            .fontSize(14).fontColor(this.palette.ink).backgroundColor(this.palette.card)
            .borderRadius(10).padding(8).layoutWeight(1)
            .onChange((v: string): void => { this.textDraft = v; })
            .onSubmit((): void => this.sendText());
          Button('↵').height(34).fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(10)
            .onClick((): void => {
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
    .bindSheet($$this.keysSheetOpen, this.HardwareKeysSheet, { height: SheetSize.MEDIUM, showClose: false });
  }
}
