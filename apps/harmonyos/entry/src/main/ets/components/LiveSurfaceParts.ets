// Shared live-surface building blocks matching hi-fi `g6-live` & iOS PR #222 (`LiveSurfaceParts.swift` + `DeviceParts.swift`):
// - SurfaceDiagonalTray: subtle 45-degree diagonal hatch tray behind scaled Browser & Computer views.
// - SurfaceTabPill: unified tab pill across Terminals, Devices, and Browser using native 3x3 TurnDots for active agent/asks states.
// - SurfaceTapGuardBubble: Liquid Glass popover shown when tapping an agent-operated surface (never silently takes over).
// - SurfaceOperatorCard: unified Liquid Glass floating bar with separated Stop / Stop using + Take over / Hand back / Skip + Done.
// - LiveStatusPill & AgentPointerBadge: live badges and fox-orange pointer pill.
// - DeviceSetupChecklistView: 7-step iOS & 2-step Android physical device readiness checklist.
// - DeviceKeysSheetView: localized hardware keys pad.

import { LengthMetricsUnit } from '@kit.ArkUI';
import {
  buildDeviceSetupSteps,
  isDeviceHostReady,
  mobileDeviceButtonsFor,
} from '@yuyu/kit';
import type {
  DeviceSetupStep,
  MobileDeviceButtonKind,
  MobileDeviceEnvironment,
  MobileDeviceInfo,
  SurfaceTabState,
} from '@yuyu/kit';
import { closeTerminalHint } from '../yuyu/YuyuSessionText';
import { resolveProtectedPalette } from '../theme/Palette';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { terminalDevicesCopy } from '../theme/TerminalDevicesStrings';
import type { TerminalDevicesCopy } from '../theme/TerminalDevicesStrings';
import { MONO_FONT_FAMILY } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { askLinkConfirmation } from './LinkConfirmationSheet';
import { TurnDots } from './TurnDots';

const APPLE_DEVELOPER_MODE_URL: string =
  'https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device';

export function formatLiveCopy(template: string, key: string, value: string): string {
  return template.split(`{${key}}`).join(value);
}

export function deviceDisconnectLabel(device: MobileDeviceInfo, copy: TerminalDevicesCopy): string {
  if (device.state === 'shutdown' || device.state === 'unavailable') return copy.disconnect;
  const effect = device.kind === 'physical' ? copy.deviceStaysConnected :
    device.bootedByHost ? copy.kettuStartedShutsDown : copy.deviceStaysOn;
  return copy.disconnect + ' (' + effect + ')';
}

// MARK: - Shared Terminal Close Confirmation Sheet

@Component
export struct TerminalKillConfirmSheet {
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  onCancel: () => void = () => {};
  onConfirm: () => void = () => {};

  private copy(): TerminalDevicesCopy {
    return terminalDevicesCopy(this.language);
  }

  build() {
    Column({ space: 14 }) {
      Text(this.copy().killConfirmTitle)
        .fontSize(17)
        .fontWeight(600)
        .fontColor(resolveProtectedPalette(this.isDark).ink)
        .width('100%');
      Text(closeTerminalHint(this.language))
        .fontSize(13.5)
        .fontColor(resolveProtectedPalette(this.isDark).ink2)
        .width('100%');
      Row({ space: 10 }) {
        Button(this.copy().cancel)
          .constraintSize({ minHeight: 40 })
          .padding({ top: 8, bottom: 8, left: 12, right: 12 })
          .layoutWeight(1)
          .fontColor(resolveProtectedPalette(this.isDark).ink)
          .backgroundColor(resolveProtectedPalette(this.isDark).subtle)
          .borderRadius(12)
          .onClick((): void => this.onCancel());
        Button(this.copy().killTerminal)
          .constraintSize({ minHeight: 40 })
          .padding({ top: 8, bottom: 8, left: 12, right: 12 })
          .layoutWeight(1)
          .fontWeight(600)
          .fontColor('#FFFFFF')
          .backgroundColor(resolveProtectedPalette(this.isDark).dangerStrong)
          .borderRadius(12)
          .onClick((): void => this.onConfirm());
      }.width('100%');
    }
    .padding(20)
    .width('100%')
    .backgroundColor(resolveProtectedPalette(this.isDark).card);
  }
}

// MARK: - Diagonal Hatch Tray

@Component
export struct SurfaceDiagonalTray {
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  private settings: RenderingContextSettings = new RenderingContextSettings(true);
  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.settings, LengthMetricsUnit.PX);
  private wVp: number = 360;
  private hVp: number = 480;
  private ready: boolean = false;

  private paint(): void {
    if (!this.ready) return;
    const w = this.getUIContext().vp2px(this.wVp);
    const h = this.getUIContext().vp2px(this.hVp);
    const step = this.getUIContext().vp2px(12);
    const ctx = this.ctx;
    ctx.resetTransform();
    ctx.fillStyle = this.palette.desk;
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = this.isDark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.04)';
    ctx.lineWidth = Math.max(1, this.getUIContext().vp2px(0.8));
    ctx.beginPath();
    for (let x = -h; x < w + h; x += step) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x + h, h);
    }
    ctx.stroke();
  }

  build() {
    Canvas(this.ctx)
      .width('100%')
      .height('100%')
      .onReady((): void => {
        this.ready = true;
        this.paint();
      })
      .onAreaChange((_old: Area, next: Area): void => {
        const nw = Number(next.width);
        const nh = Number(next.height);
        if (nw > 4 && nh > 4) {
          this.wVp = nw;
          this.hVp = nh;
          this.paint();
        }
      });
  }
}

// MARK: - Unified Surface Tab Pill (3x3 TurnDots for active agent/asks — NEVER spinner or terminal icon)

@Component
export struct SurfaceTabPill {
  @Prop icon: string = 'terminal';
  @Prop title: string = '';
  @Prop subtitle: string = '';
  @Prop tabState: SurfaceTabState = 'plain';
  @Prop selected: boolean = false;
  @Prop busy: boolean = false;
  @Prop dimmed: boolean = false;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  onSelect: () => void = () => {};

  private pillBorderColor(): string {
    if (this.tabState === 'agent') return this.palette.fox;
    if (this.tabState === 'asks') return this.palette.violet;
    if (this.tabState === 'you') return this.palette.control;
    return this.selected || this.tabState === 'on' ? this.palette.lineStrong : this.palette.lineSubtle;
  }

  private pillBg(): string {
    if (this.tabState === 'agent') return this.selected ? this.palette.attTint : this.palette.subtle;
    if (this.tabState === 'asks') return this.selected ? this.palette.violetTint : this.palette.subtle;
    if (this.tabState === 'you') return this.selected ? this.palette.controlTint : this.palette.subtle;
    return this.selected || this.tabState === 'on' ? this.palette.card : this.palette.subtle;
  }

  build() {
    Row({ space: 6 }) {
      if (this.tabState === 'agent') {
        TurnDots({ phase: 'chase', color: this.palette.fox, dotGridSize: 12 });
      } else if (this.tabState === 'asks') {
        TurnDots({ phase: 'think', color: this.palette.violet, dotGridSize: 12 });
      } else if (this.busy) {
        TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 12 });
      } else {
        YuyuIcon({
          icon: this.icon,
          iconSize: 13,
          tint: this.tabState === 'you'
            ? this.palette.control
            : (this.selected ? this.palette.ink : this.palette.ink3),
        });
      }

      Text(this.title)
        .fontSize(12.5)
        .fontWeight(this.selected ? 600 : FontWeight.Medium)
        .fontColor(this.selected ? this.palette.ink : this.palette.ink2)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .constraintSize({ maxWidth: 144 });

      if (this.subtitle.length > 0) {
        Text(this.subtitle)
          .fontSize(10.5)
          .fontColor(this.palette.ink3)
          .maxLines(1);
      }
    }
    .height(34)
    .padding({ left: 10, right: 12 })
    .borderRadius(999)
    .backgroundColor(this.pillBg())
    .border({ width: this.selected || this.tabState === 'agent' || this.tabState === 'asks' || this.tabState === 'you' ? 1 : 0.5, color: this.pillBorderColor() })
    .opacity(this.dimmed ? 0.58 : 1)
    .alignItems(VerticalAlign.Center)
    .onClick((): void => this.onSelect());
  }
}

// MARK: - Live Status Pill

@Component
export struct LiveStatusPill {
  @Prop label: string = 'Live';
  @Prop agentActive: boolean = true;
  @Prop palette: ThemePalette;

  build() {
    Row({ space: 5 }) {
      if (this.agentActive) {
        TurnDots({ phase: 'chase', color: this.palette.fox, dotGridSize: 11 });
      }
      Text(this.label)
        .fontSize(11.5)
        .fontWeight(600)
        .fontColor(this.agentActive ? this.palette.att : this.palette.control);
    }
    .padding({ left: 8, right: 9, top: 4, bottom: 4 })
    .borderRadius(999)
    .backgroundColor(this.agentActive ? this.palette.attTint : this.palette.controlTint)
    .border({ width: 0.5, color: this.agentActive ? this.palette.attRing : this.palette.control })
    .alignItems(VerticalAlign.Center);
  }
}

// MARK: - Fox-Orange Agent Pointer Badge

@Component
export struct AgentPointerBadge {
  @Prop agentName: string = 'Agent';
  @Prop palette: ThemePalette;

  build() {
    Row({ space: 5 }) {
      TurnDots({ phase: 'chase', color: '#FFFFFF', dotGridSize: 10 });
      Text(this.agentName)
        .fontSize(11)
        .fontWeight(600)
        .fontColor('#FFFFFF')
        .maxLines(1);
    }
    .padding({ left: 8, right: 9, top: 4, bottom: 4 })
    .borderRadius(999)
    .backgroundColor(this.palette.fox)
    .shadow({ radius: 8, color: '#40F2581B', offsetY: 2 })
    .alignItems(VerticalAlign.Center);
  }
}

// MARK: - Tap-Guard Liquid Glass Bubble (Never silently takes over on first tap)

@Component
export struct SurfaceTapGuardBubble {
  @Prop title: string = '';
  @Prop detail: string = '';
  @Prop takeOverLabel: string = 'Take over';
  @Prop busy: boolean = false;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  onTakeOver: () => void = () => {};
  onDismiss: () => void = () => {};

  build() {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        TurnDots({ phase: 'chase', color: this.palette.fox, dotGridSize: 13 });
        Text(this.title)
          .fontSize(13.5)
          .fontWeight(600)
          .fontColor(this.palette.ink)
          .layoutWeight(1)
          .maxLines(2);
        Row() { YuyuIcon({ icon: 'close', iconSize: 13, tint: this.palette.ink3 }); }
          .width(24).height(24).borderRadius(12)
          .justifyContent(FlexAlign.Center)
          .onClick((): void => this.onDismiss());
      }.width('100%').alignItems(VerticalAlign.Center);

      if (this.detail.length > 0) {
        Text(this.detail)
          .fontSize(12.5)
          .fontColor(this.palette.ink2)
          .width('100%');
      }

      Row({ space: 8 }) {
        Button(this.takeOverLabel)
          .height(34)
          .layoutWeight(1)
          .fontSize(13)
          .fontWeight(600)
          .fontColor(this.palette.onFill)
          .backgroundColor(this.palette.control)
          .borderRadius(999)
          .enabled(!this.busy)
          .onClick((): void => this.onTakeOver());
      }.width('100%');
    }
    .width('86%')
    .constraintSize({ maxWidth: 320 })
    .padding(14)
    .borderRadius(18)
    .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
      policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
      colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
      inactiveColor: this.palette.card,
    })
    .border({ width: 0.75, color: this.palette.attRing })
    .shadow({ radius: 18, color: '#2B000000', offsetY: 6 });
  }
}

// MARK: - Unified Liquid Glass Operator Card

export type SurfaceOperatorMode = 'agent' | 'asks' | 'you';

@Component
export struct SurfaceOperatorCard {
  @Prop mode: SurfaceOperatorMode = 'agent';
  @Prop title: string = '';
  @Prop subtitle: string = '';
  @Prop stopLabel: string = 'Stop';
  @Prop takeOverLabel: string = 'Take over';
  @Prop handBackLabel: string = 'Hand back';
  @Prop skipLabel: string = 'Skip';
  @Prop doneLabel: string = 'Done';
  @Prop showStop: boolean = true;
  @Prop showTakeOver: boolean = true;
  @Prop takeOverEnabled: boolean = true;
  @Prop showTakeOverWhilePaused: boolean = false;
  @Prop busy: boolean = false;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  onStop?: () => void;
  onTakeOver?: () => void;
  onHandBack?: () => void;
  onSkip?: () => void;
  onDone?: () => void;

  private accentBorder(): string {
    if (this.mode === 'agent') return this.palette.attRing;
    if (this.mode === 'asks') return this.palette.violet;
    return this.palette.line;
  }

  build() {
    Row({ space: 10 }) {
      if (this.mode === 'agent') {
        TurnDots({ phase: 'chase', color: this.palette.fox, dotGridSize: 15 });
      } else if (this.mode === 'asks') {
        TurnDots({ phase: 'think', color: this.palette.violet, dotGridSize: 15 });
      } else {
        YuyuIcon({ icon: 'hand', iconSize: 16, tint: this.palette.control });
      }

      Column({ space: 2 }) {
        Text(this.title)
          .fontSize(13)
          .fontWeight(600)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        if (this.subtitle.length > 0) {
          Text(this.subtitle)
            .fontSize(11.5)
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);

      if (this.busy) {
        Row() { TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 16 }); }
          .padding({ left: 10, right: 10 });
      } else if (this.mode === 'agent') {
        Row({ space: 6 }) {
          if (this.showStop && this.onStop !== undefined) {
            Button(this.stopLabel)
              .height(34)
              .fontSize(12.5)
              .fontWeight(600)
              .fontColor(this.palette.dangerStrong)
              .backgroundColor(this.palette.dangerTint)
              .border({ width: 0.5, color: this.palette.dangerBorder })
              .borderRadius(999)
              .onClick((): void => { this.onStop?.(); });
          }
          if (this.showTakeOver && this.onTakeOver !== undefined) {
            Button(this.takeOverLabel)
              .height(34)
              .fontSize(12.5)
              .fontWeight(600)
              .fontColor(this.takeOverEnabled ? this.palette.onFill : this.palette.ink3)
              .backgroundColor(this.takeOverEnabled ? this.palette.control : this.palette.subtle)
              .borderRadius(999)
              .enabled(this.takeOverEnabled)
              .onClick((): void => { this.onTakeOver?.(); });
          }
        }
      } else if (this.mode === 'asks') {
        Row({ space: 6 }) {
          if (this.onSkip !== undefined) {
            Button(this.skipLabel)
              .height(34)
              .fontSize(12.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .backgroundColor(this.palette.subtle)
              .borderRadius(999)
              .onClick((): void => { this.onSkip?.(); });
          }
          if (this.onDone !== undefined) {
            Button(this.doneLabel)
              .height(34)
              .fontSize(12.5)
              .fontWeight(600)
              .fontColor(this.palette.onFill)
              .backgroundColor(this.palette.control)
              .borderRadius(999)
              .onClick((): void => { this.onDone?.(); });
          }
        }
      } else {
        Row({ space: 6 }) {
          if (this.showTakeOverWhilePaused && this.onTakeOver !== undefined) {
            Button(this.takeOverLabel)
              .height(34)
              .fontSize(12.5)
              .fontWeight(600)
              .fontColor(this.takeOverEnabled ? this.palette.ink : this.palette.ink3)
              .backgroundColor(this.palette.subtle)
              .borderRadius(999)
              .enabled(this.takeOverEnabled)
              .onClick((): void => { this.onTakeOver?.(); });
          }
          if (this.onHandBack !== undefined) {
            Button(this.handBackLabel)
              .height(34)
              .fontSize(12.5)
              .fontWeight(600)
              .fontColor(this.palette.onFill)
              .backgroundColor(this.palette.control)
              .borderRadius(999)
              .onClick((): void => { this.onHandBack?.(); });
          }
        }
      }
    }
    .width('94%')
    .padding({ left: 14, right: 10, top: 10, bottom: 10 })
    .borderRadius(20)
    .alignItems(VerticalAlign.Center)
    .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
      policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
      colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
      inactiveColor: this.palette.card,
    })
    .border({ width: 0.75, color: this.accentBorder() })
    .shadow({ radius: 16, color: '#24000000', offsetY: 5 });
  }
}

// MARK: - Physical Device Setup Checklist (7-step iOS & 2-step Android)

@Component
export struct DeviceSetupChecklistView {
  @Prop device: MobileDeviceInfo;
  @Prop environment: MobileDeviceEnvironment | null = null;
  @Prop hostName: string = 'Mac';
  @Prop agentName: string = 'Agent';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @State private hostCardExpanded: boolean = false;
  onRefresh?: () => void;

  private copy(): TerminalDevicesCopy {
    return terminalDevicesCopy(this.language);
  }

  private zh(): boolean {
    return this.language === 'zh-CN';
  }

  private steps(): DeviceSetupStep[] {
    return buildDeviceSetupSteps(this.device.platform, this.device.problems);
  }

  private hostReady(): boolean {
    return isDeviceHostReady(this.device.platform, this.environment, this.device.problems);
  }

  private firstPendingIndex(steps: DeviceSetupStep[]): number {
    for (let i = 0; i < steps.length; i++) {
      if (!steps[i].done) return i;
    }
    return -1;
  }

  private doneCount(steps: DeviceSetupStep[]): number {
    let n = 0;
    for (let i = 0; i < steps.length; i++) {
      if (steps[i].done) n++;
    }
    return n;
  }

  private stepTitle(id: string): string {
    if (this.zh()) {
      switch (id) {
        case 'cable': return '用数据线将设备连接到电脑';
        case 'trust-computer': return '在设备上点击“信任此电脑”';
        case 'developer-mode': return '打开“开发者模式”';
        case 'ddi': return '解锁设备以挂载开发者镜像';
        case 'sign-runner': return '在 Xcode 中为自动化组件签名';
        case 'trust-developer': return '在设备设置中信任开发者证书';
        case 'ui-automation': return '在开发者设置中启用 UI 自动化';
        case 'usb-debugging': return '在设备上允许 USB 调试';
        default: return id;
      }
    }
    switch (id) {
      case 'cable': return `Plug ${this.device.name} into ${this.hostName}`;
      case 'trust-computer': return `Trust ${this.hostName} on this device`;
      case 'developer-mode': return 'Turn on Developer Mode';
      case 'ddi': return 'Unlock device to mount Developer Disk Image';
      case 'sign-runner': return 'Sign the WebDriver runner in Xcode';
      case 'trust-developer': return 'Trust the developer app on this device';
      case 'ui-automation': return 'Enable UI Automation in Developer settings';
      case 'usb-debugging': return 'Allow USB debugging on this device';
      default: return id;
    }
  }

  private stepDetail(id: string): string {
    if (this.zh()) {
      switch (id) {
        case 'developer-mode': return '设置 → 隐私与安全性 → 开发者模式';
        case 'sign-runner': return '在电脑端的鱼鱼 Code 设备设置中选择你的 Apple 开发者团队。';
        case 'trust-developer': return '设置 → 通用 → VPN 与设备管理';
        case 'ui-automation': return '设置 → 开发者 → 启用 UI 自动化';
        case 'usb-debugging': return '在手机弹出的 RSA 密钥提示中勾选“一律允许”并确认。';
        default: return '';
      }
    }
    switch (id) {
      case 'developer-mode': return 'Settings → Privacy & Security → Developer Mode';
      case 'sign-runner': return `Pick your Apple development team in Yuyu Code on ${this.hostName}.`;
      case 'trust-developer': return 'Settings → General → VPN & Device Management';
      case 'ui-automation': return 'Settings → Developer → Enable UI Automation';
      case 'usb-debugging': return 'Tap Allow on the USB debugging prompt on the phone.';
      default: return '';
    }
  }

  build() {
    Scroll() {
      Column({ space: 14 }) {
        Row({ space: 8 }) {
          Column({ space: 2 }) {
            Text(formatLiveCopy(this.copy().getDeviceReady, 'name', this.device.name))
              .fontSize(17)
              .fontWeight(600)
              .fontColor(this.palette.ink);
            Text(`${this.doneCount(this.steps())} / ${this.steps().length}`)
              .fontSize(12)
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink3);
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);

          if (this.onRefresh !== undefined) {
            Row() { YuyuIcon({ icon: 'refresh', iconSize: 15, tint: this.palette.control }); }
              .width(34).height(34).borderRadius(17).backgroundColor(this.palette.controlTint)
              .justifyContent(FlexAlign.Center)
              .onClick((): void => { this.onRefresh?.(); });
          }
        }.width('100%').alignItems(VerticalAlign.Center);

        // Progress track
        Stack({ alignContent: Alignment.Start }) {
          Column().width('100%').height(5).borderRadius(2.5).backgroundColor(this.palette.track);
          Column()
            .width(`${Math.round((this.doneCount(this.steps()) / Math.max(1, this.steps().length)) * 100)}%`)
            .height(5)
            .borderRadius(2.5)
            .backgroundColor(this.palette.control);
        }.width('100%');

        // Collapsible host readiness card
        Column({ space: 8 }) {
          Row({ space: 8 }) {
            YuyuIcon({
              icon: this.hostReady() ? 'check-circle' : 'alert-circle',
              iconSize: 16,
              tint: this.hostReady() ? this.palette.ok : this.palette.warning,
            });
            Text(this.device.platform === 'ios' ? this.copy().thisMac : this.hostName)
              .fontSize(14)
              .fontWeight(600)
              .fontColor(this.palette.ink)
              .layoutWeight(1);
            YuyuIcon({
              icon: this.hostCardExpanded ? 'chevron-up' : 'chevron-down',
              iconSize: 14,
              tint: this.palette.ink3,
            });
          }
          .width('100%')
          .alignItems(VerticalAlign.Center)
          .onClick((): void => { this.hostCardExpanded = !this.hostCardExpanded; });

          if (this.hostCardExpanded || !this.hostReady()) {
            Text(this.device.platform === 'ios'
              ? (this.hostReady() ? this.copy().xcodeInstalled : this.copy().installXcode)
              : (this.hostReady()
                ? this.copy().androidSdkInstalled
                : formatLiveCopy(this.copy().installAndroidSdk, 'host', this.hostName)))
              .fontSize(12.5)
              .fontColor(this.palette.ink2)
              .width('100%');
          }
        }
        .width('100%')
        .padding(12)
        .borderRadius(14)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line });

        // Numbered checklist
        Column({ space: 0 }) {
          ForEach(this.steps(), (step: DeviceSetupStep, idx: number) => {
            Column({ space: 0 }) {
              if (idx > 0) Divider().color(this.palette.lineSubtle).margin({ left: 42 });
              Row({ space: 10 }) {
                if (step.done) {
                  Stack({ alignContent: Alignment.Center }) {
                    YuyuIcon({ icon: 'check', iconSize: 12, tint: '#FFFFFF' });
                  }
                  .width(22).height(22).borderRadius(11).backgroundColor(this.palette.ok);
                } else {
                  Stack({ alignContent: Alignment.Center }) {
                    Text(`${idx + 1}`)
                      .fontSize(11.5)
                      .fontWeight(600)
                      .fontColor(idx === this.firstPendingIndex(this.steps()) ? this.palette.control : this.palette.ink3);
                  }
                  .width(22).height(22).borderRadius(11)
                  .border({
                    width: 1.5,
                    color: idx === this.firstPendingIndex(this.steps()) ? this.palette.control : this.palette.lineStrong,
                  });
                }

                Column({ space: 3 }) {
                  Text(this.stepTitle(step.id))
                    .fontSize(13.5)
                    .fontWeight(idx === this.firstPendingIndex(this.steps()) ? 600 : FontWeight.Normal)
                    .fontColor(step.done ? this.palette.ink3 : this.palette.ink)
                    .width('100%');
                  if (this.stepDetail(step.id).length > 0 && !step.done) {
                    Text(this.stepDetail(step.id))
                      .fontSize(12)
                      .fontColor(this.palette.ink2)
                      .width('100%');
                  }
                  if (step.hasAppleStepsLink && !step.done) {
                    Row({ space: 4 }) {
                      Text(this.copy().applesSteps)
                        .fontSize(12.5)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.control);
                      YuyuIcon({ icon: 'external', iconSize: 12, tint: this.palette.control });
                    }
                    .padding({ top: 3 })
                    .onClick((): void => { askLinkConfirmation(APPLE_DEVELOPER_MODE_URL); });
                  }
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);
              }
              .width('100%')
              .padding({ left: 12, right: 12, top: 11, bottom: 11 })
              .alignItems(VerticalAlign.Top);
            }
          }, (step: DeviceSetupStep): string => `${step.id}:${step.done ? '1' : '0'}`);
        }
        .width('100%')
        .borderRadius(14)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line });

        Text(formatLiveCopy(this.copy().setupStepsHint, 'agent', this.agentName))
          .fontSize(12)
          .lineHeight(18)
          .fontColor(this.palette.ink3)
          .width('100%');
      }
      .width('100%')
      .padding(16);
    }
    .align(Alignment.Top)
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}

// MARK: - Localized Hardware Keys Pad

@Component
export struct DeviceKeysSheetView {
  @Prop platform: 'ios' | 'android' = 'ios';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  onPressKey: (btn: MobileDeviceButtonKind) => void = () => {};

  private copy(): TerminalDevicesCopy {
    return terminalDevicesCopy(this.language);
  }

  private keyLabel(btn: MobileDeviceButtonKind): string {
    const c = this.copy();
    switch (btn) {
      case 'back': return c.keyBack;
      case 'home': return c.keyHome;
      case 'recents': return c.keyRecents;
      case 'lock': return c.keyLock;
      case 'rotate': return c.keyRotate;
      case 'volumeDown': return c.keyVolumeDown;
      case 'volumeUp': return c.keyVolumeUp;
    }
  }

  private keyIcon(btn: MobileDeviceButtonKind): string {
    switch (btn) {
      case 'back': return 'back';
      case 'home': return 'apps';
      case 'recents': return 'layers';
      case 'lock': return 'lock';
      case 'rotate': return 'refresh';
      case 'volumeDown': return 'sliders';
      case 'volumeUp': return 'plus';
    }
  }

  build() {
    Column({ space: 14 }) {
      Text(this.copy().hardwareKeys)
        .fontSize(17)
        .fontWeight(600)
        .fontColor(this.palette.ink)
        .width('100%');

      Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.Start }) {
        ForEach(mobileDeviceButtonsFor(this.platform), (btn: MobileDeviceButtonKind) => {
          Row({ space: 8 }) {
            YuyuIcon({ icon: this.keyIcon(btn), iconSize: 15, tint: this.palette.ink });
            Text(this.keyLabel(btn))
              .fontSize(13.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
          }
          .height(42)
          .padding({ left: 14, right: 14 })
          .margin({ right: 8, bottom: 8 })
          .borderRadius(12)
          .backgroundColor(this.palette.subtle)
          .border({ width: 0.5, color: this.palette.line })
          .alignItems(VerticalAlign.Center)
          .onClick((): void => this.onPressKey(btn));
        }, (btn: MobileDeviceButtonKind): string => btn);
      }.width('100%');
    }
    .padding(20)
    .width('100%')
    .backgroundColor(this.palette.card);
  }
}
