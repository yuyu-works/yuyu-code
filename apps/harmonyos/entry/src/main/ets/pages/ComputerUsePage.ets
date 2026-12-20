// Host Computer Use Read-Only State Page (1:1 port of ComputerUsePage.swift, iOS PR #89):
// - Read-only enabled / pause-on-use / stop-shortcut OS keycap chips
// - Platform status: macOS Accessibility & Screen Recording, Windows note, Linux X11/Wayland
// - Cua Driver missing warning card
// - Always-allowed apps list
// - Active session emergency controls (Hand back control / Stop Computer Use)
// - Graceful states for headless daemon hosts and older hosts without computer.status

import {
  computerUseShortcutKeys,
  defaultHostComputerUseSettings,
  detectComputerHostOS,
  resolveComputerUsePlatformDisplay,
  resolveComputerUseSupport,
} from '@yuyu/kit';
import type {
  ComputerHostOS,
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
import { HostCallError } from '../state/HostSessions';
import type { HostWireEvent } from '../state/LiveSessions';
import { mediaBytesToDataUrl } from '../state/MediaProtocol';
import {
  buildComputerSessionParams,
  buildComputerTypeParams,
  buildComputerUseTogglePatch,
  extractComputerFromHostEvent,
  parseComputerFromSessionSnapshot,
  parseLiveScreenshotFrame,
} from '../state/MobileDeviceProtocol';
import { buildSessionsSnapshotParams } from '../state/SwarmProtocol';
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
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';

function rawIdFromFullSession(fullSessionId: string): string {
  const idx = fullSessionId.indexOf('/');
  return idx >= 0 ? fullSessionId.slice(idx + 1) : fullSessionId;
}

// MARK: - Session Live Computer Surface (D4, 1:1 parity with iOS `ComputerLiveView.swift`)

@Component
export struct ComputerLiveView {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop sessionId: string = '';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop embedded: boolean = false;
  onClose?: () => void;

  @State private loading: boolean = true;
  @State private computer: SessionComputerUseState | null = null;
  @State private lastApp: string = '';
  @State private frameDataUrl: string = '';
  @State private tapGuardOpen: boolean = false;
  @State private controlBusy: boolean = false;
  @State private toggleBusy: boolean = false;
  @State private typeDraft: string = '';
  private unsub: HostEventUnsubscribe | null = null;
  private pollTimer: number = -1;
  private screenshotUnsupported: boolean = false;

  aboutToAppear(): void {
    this.unsub = this.store.onHostEvent((hId: string, ev: HostWireEvent): void => {
      if (hId !== this.hostId) return;
      this.handleHostEvent(ev);
    });
    void this.loadState();
    this.pollTimer = setInterval((): void => {
      void this.refreshLiveFrame();
    }, 2000);
  }

  aboutToDisappear(): void {
    clearInterval(this.pollTimer);
    if (this.unsub !== null) {
      this.unsub();
      this.unsub = null;
    }
  }

  private copy(): TerminalDevicesCopy {
    return terminalDevicesCopy(this.language);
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

  private isLive(): boolean {
    return this.computer !== null;
  }

  private agentOperating(): boolean {
    return this.computer !== null && !this.computer.heldByYou;
  }

  private userControls(): boolean {
    return this.computer !== null && this.computer.heldByYou;
  }

  private activeAppName(): string {
    if (this.computer !== null && (this.computer.app ?? '').length > 0) return this.computer.app!;
    return this.hostName();
  }

  private applyComputerState(next: SessionComputerUseState | null): void {
    this.computer = next;
    if (next !== null && (next.app ?? '').length > 0) {
      this.lastApp = next.app!;
    }
    if (!this.agentOperating()) {
      this.tapGuardOpen = false;
    }
    if (this.isLive()) {
      void this.refreshLiveFrame();
    }
  }

  private handleHostEvent(ev: HostWireEvent): void {
    const update = extractComputerFromHostEvent(ev.type, ev.raw, this.rawSessionId(), this.sessionId);
    if (update !== null) {
      this.applyComputerState(update.state);
    }
  }

  private async loadState(): Promise<void> {
    this.loading = true;
    try {
      void this.store.loadHostAdminCore(this.hostId).catch((): void => {});
      if (this.rawSessionId().length > 0) {
        const snap = await this.store.requestHost(
          this.hostId,
          'sessions.snapshot',
          buildSessionsSnapshotParams(this.rawSessionId()),
        );
        this.applyComputerState(parseComputerFromSessionSnapshot(snap));
      }
    } catch {
      // Fall back gracefully to idle view.
    } finally {
      this.loading = false;
    }
  }

  private async refreshLiveFrame(): Promise<void> {
    if (this.screenshotUnsupported || !this.isLive() || this.rawSessionId().length === 0) return;
    try {
      const raw = await this.store.requestHost(
        this.hostId,
        'computer.screenshot',
        buildComputerSessionParams(this.rawSessionId()),
      );
      const frame = parseLiveScreenshotFrame(raw);
      if (frame !== null) {
        this.frameDataUrl = mediaBytesToDataUrl(frame.data, frame.mime);
      }
    } catch (err) {
      if (err instanceof HostCallError && err.code === 'unknown_method') {
        this.screenshotUnsupported = true;
      }
    }
  }

  private async handleTakeOver(): Promise<void> {
    if (this.controlBusy) return;
    this.controlBusy = true;
    this.tapGuardOpen = false;
    try {
      await this.store.requestHost(this.hostId, 'computer.takeOver', buildComputerSessionParams(this.rawSessionId()));
      await this.loadState();
    } catch (err) {
      if (err instanceof HostCallError && err.code === 'unknown_method') {
        this.store.showToast(formatLiveCopy(this.copy().liveControlNeedsNewer, 'host', this.hostName()));
      } else {
        this.store.showToast(err instanceof Error ? err.message : String(err));
      }
    } finally {
      this.controlBusy = false;
    }
  }

  private async handleHandBack(): Promise<void> {
    if (this.controlBusy) return;
    this.controlBusy = true;
    try {
      await this.store.computerHandBack(this.hostId, this.rawSessionId());
      await this.loadState();
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
    } finally {
      this.controlBusy = false;
    }
  }

  private async handleStopUsing(): Promise<void> {
    if (this.controlBusy) return;
    this.controlBusy = true;
    try {
      await this.store.computerStop(this.hostId, this.rawSessionId());
      await this.loadState();
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
    } finally {
      this.controlBusy = false;
    }
  }

  private async handleSendType(): Promise<void> {
    const text = this.typeDraft;
    if (text.length === 0 || this.controlBusy) return;
    this.typeDraft = '';
    try {
      await this.store.requestHost(this.hostId, 'computer.type', buildComputerTypeParams(this.rawSessionId(), text));
      setTimeout((): void => { void this.refreshLiveFrame(); }, 250);
    } catch (err) {
      if (err instanceof HostCallError && err.code === 'unknown_method') {
        this.store.showToast(formatLiveCopy(this.copy().liveControlNeedsNewer, 'host', this.hostName()));
      } else {
        this.store.showToast(err instanceof Error ? err.message : String(err));
      }
    }
  }

  private async toggleHostComputerUse(enabled: boolean): Promise<void> {
    if (this.toggleBusy) return;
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

  build() {
    Column({ space: 0 }) {
      if (!this.embedded) {
        Row({ space: 10 }) {
          if (this.onClose !== undefined) {
            Row() { YuyuIcon({ icon: 'back', iconSize: 17, tint: this.palette.ink }); }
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

          if (this.isLive()) {
            LiveStatusPill({
              label: this.copy().livePill,
              agentActive: this.agentOperating(),
              palette: this.palette,
            });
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
            // Active status capsule
            Row({ space: 8 }) {
              if (this.agentOperating()) {
                TurnDots({ phase: 'chase', color: this.palette.fox, dotGridSize: 12 });
              } else {
                YuyuIcon({ icon: 'hand', iconSize: 13, tint: this.palette.control });
              }
              Text(this.agentOperating()
                ? (this.computer?.action === 'reading' ? this.copy().computerReadingWindow : this.copy().computerUsingApp)
                : formatLiveCopy(formatLiveCopy(this.copy().computerYouControl, 'app', this.activeAppName()), 'host', this.hostName()))
                .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.palette.ink)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            .padding({ left: 12, right: 12, top: 6, bottom: 6 })
            .borderRadius(999)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.agentOperating() ? this.palette.attRing : this.palette.line });

            // Window preview frame with outer fox-orange halo
            Stack({ alignContent: Alignment.TopEnd }) {
              if (this.frameDataUrl.length > 0) {
                Image(this.frameDataUrl)
                  .width('100%').height('100%').objectFit(ImageFit.Contain);
              } else {
                Column({ space: 10 }) {
                  YuyuIcon({ icon: 'computer', iconSize: 32, tint: this.agentOperating() ? this.palette.fox : this.palette.control });
                  Text(formatLiveCopy(formatLiveCopy(this.copy().computerWorkingInApp, 'agent', this.agentName()), 'app', this.activeAppName()))
                    .fontSize(15).fontWeight(600).fontColor(this.palette.ink).textAlign(TextAlign.Center);
                  Text(formatLiveCopy(this.copy().computerWindowRunsLive, 'host', this.hostName()))
                    .fontSize(12.5).fontColor(this.palette.ink3).textAlign(TextAlign.Center);
                }
                .width('100%').height('100%').padding(24).justifyContent(FlexAlign.Center);
              }

              if (this.agentOperating()) {
                Column() {
                  AgentPointerBadge({ agentName: this.agentName(), palette: this.palette });
                }.margin({ top: 10, right: 10 });
              }
            }
            .width('92%')
            .aspectRatio(16 / 10)
            .constraintSize({ maxHeight: 360 })
            .borderRadius(16)
            .clip(true)
            .backgroundColor(this.palette.card)
            .border({
              width: this.agentOperating() ? 2.5 : 1,
              color: this.agentOperating() ? this.palette.fox : this.palette.lineStrong,
            })
            .shadow(this.agentOperating()
              ? { radius: 22, color: '#59F2581B', offsetY: 0 }
              : { radius: 14, color: '#1F000000', offsetY: 4 })
            .onClick((): void => {
              if (this.agentOperating()) this.tapGuardOpen = true;
            });

            Text(formatLiveCopy(this.copy().computerPrivacyNote, 'agent', this.agentName()))
              .fontSize(11.5).fontColor(this.palette.ink3).textAlign(TextAlign.Center)
              .padding({ left: 20, right: 20 });
          }
          .width('100%')
          .height('100%')
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center)
          .padding({ bottom: 88 });

          // Tap-guard popover when touching live window while agent operates
          if (this.tapGuardOpen && this.agentOperating()) {
            Column() {
              SurfaceTapGuardBubble({
                title: formatLiveCopy(
                  formatLiveCopy(this.copy().tapToTakeOverTitle, 'agent', this.agentName()),
                  'target',
                  this.activeAppName(),
                ),
                detail: this.copy().tapToTakeOverComputerDetail,
                takeOverLabel: this.copy().takeOver,
                busy: this.controlBusy,
                palette: this.palette,
                isDark: this.isDark,
                onTakeOver: (): void => { void this.handleTakeOver(); },
                onDismiss: (): void => { this.tapGuardOpen = false; },
              });
            }
            .width('100%').height('100%')
            .justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Center)
            .onClick((): void => { this.tapGuardOpen = false; });
          }

          // Bottom operator bar + remote typing input when user controls
          Column({ space: 8 }) {
            if (this.userControls()) {
              Row({ space: 8 }) {
                TextInput({
                  text: this.typeDraft,
                  placeholder: formatLiveCopy(this.copy().typeIntoWindow, 'app', this.activeAppName()),
                })
                  .fontSize(13.5).fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
                  .borderRadius(12).padding({ left: 12, right: 12, top: 8, bottom: 8 }).layoutWeight(1)
                  .onChange((v: string): void => { this.typeDraft = v; })
                  .onSubmit((): void => { void this.handleSendType(); });
                Button('↵')
                  .height(36).fontSize(15).fontWeight(600)
                  .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
                  .onClick((): void => { void this.handleSendType(); });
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

            SurfaceOperatorCard({
              mode: this.agentOperating() ? 'agent' : 'you',
              title: this.agentOperating()
                ? formatLiveCopy(formatLiveCopy(this.copy().computerWorkingInApp, 'agent', this.agentName()), 'app', this.activeAppName())
                : formatLiveCopy(formatLiveCopy(this.copy().computerYouControl, 'app', this.activeAppName()), 'host', this.hostName()),
              subtitle: this.agentOperating()
                ? this.copy().tapToTakeOverComputerDetail
                : formatLiveCopy(this.copy().computerActionsPaused, 'agent', this.agentName()),
              stopLabel: this.copy().stopUsing,
              takeOverLabel: this.copy().takeOver,
              handBackLabel: this.copy().handBack,
              showStop: this.agentOperating(),
              showTakeOver: this.agentOperating(),
              busy: this.controlBusy,
              palette: this.palette,
              isDark: this.isDark,
              onStop: (): void => { void this.handleStopUsing(); },
              onTakeOver: (): void => { void this.handleTakeOver(); },
              onHandBack: (): void => { void this.handleHandBack(); },
            });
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
          .width('100%')
          .padding(16);
        }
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

  aboutToAppear(): void {
    void this.load();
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
    if (this.busyControl) return;
    this.busyControl = true;
    try {
      await this.store.computerHandBack(this.hostId);
      showAppToast(hostAdminStrings(this.strings.language).computerUseHandBack, '', undefined, 'check-circle');
    } catch {
      // Ignore if no active session.
    } finally {
      this.busyControl = false;
    }
  }

  private async toggleEnabled(enabled: boolean): Promise<void> {
    if (this.toggleBusy) return;
    this.toggleBusy = true;
    try {
      await this.store.requestHost(this.hostId, 'settings.update', buildComputerUseTogglePatch(enabled));
      await this.store.loadHostAdminCore(this.hostId);
    } catch (err) {
      showAppToast(err instanceof Error ? err.message : String(err));
    } finally {
      this.toggleBusy = false;
    }
  }

  private async triggerStop(): Promise<void> {
    if (this.busyControl) return;
    this.busyControl = true;
    try {
      await this.store.computerStop(this.hostId);
      showAppToast(hostAdminStrings(this.strings.language).computerUseEmergencyStop, '', undefined, 'stop-circle');
    } catch {
      // Ignore if no active session.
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
                    .height(42).borderRadius(12).layoutWeight(1)
                    .fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink).backgroundColor(this.palette.card)
                    .border({ width: 0.5, color: this.palette.line })
                    .enabled(!this.busyControl)
                    .onClick((): void => { void this.triggerHandBack(); });

                  Button(hostAdminStrings(this.strings.language).computerUseEmergencyStop)
                    .height(42).borderRadius(12).layoutWeight(1)
                    .fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(600)
                    .fontColor('#FFFFFF').backgroundColor(this.palette.dangerStrong)
                    .enabled(!this.busyControl)
                    .onClick((): void => { void this.triggerStop(); });
                }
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
      .layoutWeight(1)
      .scrollBar(BarState.Off);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
    }
  }
}
