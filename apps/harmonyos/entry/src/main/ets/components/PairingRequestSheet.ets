// Global modal approval sheet for incoming same-account discovery pairing requests.
// Unified with Kettu for iOS and Android, gated by HarmonyOS biometric/PIN authentication
// via SecurityLockStore (@kit.UserAuthenticationKit), using Kettu's native 3x3 TurnDots.

import {
  formatDiscoveryCode,
  MAX_DISCOVERY_DEVICE_NAME_LENGTH,
  PairingRequestTarget,
  PendingPairingCard,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { AuthAttemptOutcome } from '../state/SecurityLockModel';
import { securityLock } from '../state/SecurityLockStore';
import { securityOutcomeMessage } from '../pages/SecuritySettings';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { YuyuType, MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { HostIcon, HostMarkTile } from './HostIcon';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';

type SubmittingAction = 'none' | 'allow' | 'decline';

function friendlyDevicePlatform(kind: string, platform: string): string {
  const rawPlatform = platform.trim();
  if (rawPlatform.length > 0) {
    const lower = rawPlatform.toLowerCase();
    if (lower === 'darwin') return 'macOS';
    if (lower === 'win32') return 'Windows';
    if (lower === 'linux') return 'Linux';
    if (lower === 'ios') return 'iOS';
    if (lower === 'android') return 'Android';
    if (lower === 'harmonyos') return 'HarmonyOS';
    return rawPlatform;
  }
  const rawKind = kind.trim().toLowerCase();
  switch (rawKind) {
    case 'ios':
      return 'iOS';
    case 'android':
      return 'Android';
    case 'harmonyos':
      return 'HarmonyOS';
    case 'desktop':
      return 'Desktop';
    case 'web':
      return 'Web';
    default:
      return kind.trim();
  }
}

@Component
export struct PairingRequestSheet {
  @ObjectLink store: AppStore;
  @Prop @Watch('onRequestChanged') request: PendingPairingCard;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop bottomInset: number = 0;
  @Prop queueCount: number = 1;
  onDismiss: () => void = () => {};
  @State deviceName: string = '';
  @State now: number = Date.now();
  @State submittingAction: SubmittingAction = 'none';
  @State errorMessage: string = '';
  private lastCardKey: string = '';
  private clock: number = -1;

  aboutToAppear(): void {
    this.syncCardState(true);
    this.now = Date.now();
    this.clock = setInterval((): void => {
      this.now = Date.now();
      if (this.now >= this.request.expiresAt) {
        this.store.pruneExpiredPairingRequests();
      }
    }, 1000);
  }

  aboutToDisappear(): void {
    clearInterval(this.clock);
    this.clock = -1;
  }

  onRequestChanged(): void {
    this.syncCardState(false);
  }

  private syncCardState(force: boolean): void {
    if (force || this.request.key !== this.lastCardKey) {
      this.lastCardKey = this.request.key;
      this.deviceName = this.request.device.name.slice(0, MAX_DISCOVERY_DEVICE_NAME_LENGTH);
      this.errorMessage = '';
      this.submittingAction = 'none';
    }
  }

  private isMultiHost(): boolean {
    return this.request.expectedHosts.length > 1 || this.request.targets.length > 1;
  }

  private primaryHostName(): string {
    return this.request.targets.length > 0 ? this.request.targets[0].hostName : '';
  }

  private primaryHostPlatform(): string {
    return this.request.targets.length > 0 ? this.request.targets[0].platform : '';
  }

  private titleText(): string {
    if (this.isMultiHost()) {
      const count = Math.max(this.request.expectedHosts.length, this.request.targets.length);
      return this.strings.discTitleGroup
        .replace('{device}', this.request.device.name)
        .replace('{count}', String(count));
    }
    return this.strings.discTitleSingle
      .replace('{device}', this.request.device.name)
      .replace('{host}', this.primaryHostName());
  }

  private remainingSeconds(): number {
    return Math.max(0, Math.ceil((this.request.expiresAt - this.now) / 1000));
  }

  private countdownText(): string {
    const remaining = this.remainingSeconds();
    if (remaining <= 0) {
      return this.strings.discExpired;
    }
    if (remaining >= 60) {
      const min = Math.floor(remaining / 60);
      const sec = remaining % 60;
      return this.strings.discExpiresInMinSec
        .replace('{min}', String(min))
        .replace('{sec}', String(sec));
    }
    return this.strings.discExpiresInSec.replace('{sec}', String(remaining));
  }

  private subtitleText(): string {
    const parts: string[] = [];
    const model = this.request.device.model.trim();
    if (model.length > 0) {
      parts.push(model);
    }
    const platform = friendlyDevicePlatform(this.request.device.kind, this.request.device.platform);
    if (platform.length > 0) {
      parts.push(platform);
    }
    parts.push(this.countdownText());
    return parts.join(' · ');
  }

  private targetHostNames(): string {
    const sep = this.strings.language === 'zh-CN' ? '、' : ', ';
    const names = this.request.targets.map((t: PairingRequestTarget): string => t.hostName).join(sep);
    if (this.request.expectedHosts.length > this.request.targets.length) {
      return `${names} (${this.request.targets.length}/${this.request.expectedHosts.length})`;
    }
    return names;
  }

  private oneWayNoticeText(): string {
    const target = this.isMultiHost() ? this.targetHostNames() : this.primaryHostName();
    return this.strings.discOneWayNotice
      .replace(/\{device\}/g, this.request.device.name)
      .replace(/\{host\}/g, target);
  }

  private codeHintText(): string {
    if (!this.request.ready) {
      return this.strings.discCodeHintSyncing;
    }
    if (!this.request.deviceConfirmed) {
      return this.strings.discCodeHintWaiting;
    }
    return this.strings.discCodeHintReady;
  }

  private isBusy(): boolean {
    return this.submittingAction !== 'none';
  }

  private canAllow(): boolean {
    return !this.isBusy() && this.request.ready && this.request.deviceConfirmed && this.remainingSeconds() > 0;
  }

  private async handleAllow(): Promise<void> {
    if (!this.canAllow()) {
      return;
    }
    const cardKey = this.request.key;
    this.submittingAction = 'allow';
    this.errorMessage = '';

    let authOutcome: AuthAttemptOutcome = 'error';
    try {
      authOutcome = await securityLock.confirmIdentity(this.strings.discAuthPrompt);
    } catch {
      authOutcome = 'error';
    }

    if (this.lastCardKey !== cardKey) {
      return;
    }
    if (authOutcome === 'canceled') {
      this.submittingAction = 'none';
      return;
    }
    if (authOutcome !== 'success') {
      const msg = securityOutcomeMessage(authOutcome, this.strings);
      this.errorMessage = msg.length > 0 ? msg : this.strings.secErrGeneric;
      this.submittingAction = 'none';
      return;
    }

    const outcome = await this.store.answerPairingRequest(cardKey, true, this.deviceName);
    if (this.lastCardKey !== cardKey) {
      return;
    }
    if (!outcome.settled) {
      this.errorMessage = this.strings.discSendFailed;
      this.submittingAction = 'none';
    } else {
      this.submittingAction = 'none';
    }
  }

  private async handleDecline(): Promise<void> {
    if (this.isBusy()) {
      return;
    }
    const cardKey = this.request.key;
    this.submittingAction = 'decline';
    this.errorMessage = '';

    const outcome = await this.store.answerPairingRequest(cardKey, false, this.deviceName);
    if (this.lastCardKey !== cardKey) {
      return;
    }
    if (!outcome.settled) {
      this.errorMessage = this.strings.discSendFailed;
      this.submittingAction = 'none';
    } else {
      this.submittingAction = 'none';
    }
  }

  build() {
    Column({ space: 16 }) {
      // Top drag handle bar for visual alignment with Kettu modal sheets.
      Row() {
        Column()
          .width(36)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.palette.lineStrong);
      }
      .width('100%')
      .justifyContent(FlexAlign.Center);

      // Header: host icon tile + title + subtitle (model · platform · countdown)
      Row({ space: 12 }) {
        HostMarkTile({
          platform: this.primaryHostPlatform(),
          palette: this.palette,
          tileSize: 44,
          tileRadius: 12,
          iconSize: 22,
          raised: true,
        });

        Column({ space: 4 }) {
          Row({ space: 8 }) {
            Text(this.titleText())
              .fontSize(scaledFont(16.5, this.store.textSizeIndex))
              .lineHeight(scaledFont(22, this.store.textSizeIndex))
              .fontWeight(FontWeight.Bold)
              .fontColor(this.palette.ink)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);

            if (this.queueCount > 1) {
              Text(`1 / ${this.queueCount}`)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3)
                .padding({ left: 8, right: 8, top: 3, bottom: 3 })
                .backgroundColor(this.palette.subtle)
                .borderRadius(999);
            }
          }
          .width('100%')
          .alignItems(VerticalAlign.Top);

          Row({ space: 6 }) {
            Text(this.subtitleText())
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);

            if (this.request.device.known) {
              Text(this.strings.discKnownDevice)
                .fontSize(scaledFont(11, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.success)
                .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                .backgroundColor(this.palette.successTint)
                .borderRadius(999);
            }
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);
      }
      .width('100%')
      .alignItems(VerticalAlign.Top);

      // 6-digit verification code block (XXX XXX, dimmed while !deviceConfirmed)
      Column({ space: 8 }) {
        Stack({ alignContent: Alignment.Center }) {
          if (this.request.code !== null) {
            Text(formatDiscoveryCode(this.request.code))
              .fontSize(34)
              .fontWeight(FontWeight.Bold)
              .fontFamily(MONO_FONT_FAMILY)
              .letterSpacing(4)
              .fontColor(this.request.deviceConfirmed ? this.palette.control : this.palette.ink3)
              .maxLines(1);
          } else {
            TurnDots({
              color: this.palette.ink3,
              dotGridSize: 20,
              reduceMotion: this.store.reduceMotion,
            });
          }
        }
        .width('100%')
        .constraintSize({ minHeight: 74 })
        .padding({ left: 20, right: 20, top: 14, bottom: 14 })
        .backgroundColor(this.request.deviceConfirmed ? this.palette.controlTint : this.palette.subtle)
        .borderRadius(16)
        .border({
          width: 0.75,
          color: this.request.deviceConfirmed ? this.palette.control : this.palette.line,
        })
        .opacity(this.request.deviceConfirmed ? 1 : 0.45);

        Text(this.codeHintText())
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .lineHeight(scaledFont(18, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .textAlign(TextAlign.Center)
          .width('100%');
      }
      .width('100%')
      .alignItems(HorizontalAlign.Center);

      // Requesting device -> target computer detail card
      Column({ space: 0 }) {
        Row({ space: 10 }) {
          Text(this.strings.discRequestingDevice)
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3);

          Text(this.request.device.name)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
            .textAlign(TextAlign.End);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 11, bottom: 11 });

        Divider()
          .color(this.palette.lineSubtle)
          .strokeWidth(0.5)
          .margin({ left: 14 });

        Row({ space: 10 }) {
          Text(this.isMultiHost() ? this.strings.discTargetComputers : this.strings.discTargetComputer)
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3);

          Row({ space: 6 }) {
            HostIcon({
              platform: this.primaryHostPlatform(),
              iconSize: 15,
              tint: this.palette.ink2,
            });
            Text(this.targetHostNames())
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .flexShrink(1);
          }
          .layoutWeight(1)
          .justifyContent(FlexAlign.End)
          .alignItems(VerticalAlign.Center);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 11, bottom: 11 });
      }
      .width('100%')
      .backgroundColor(this.palette.subtle)
      .borderRadius(12)
      .border({ width: 0.5, color: this.palette.lineSubtle });

      // D4 one-way authorization notice
      Row({ space: 8 }) {
        YuyuIcon({ icon: 'info', iconSize: 15, tint: this.palette.control });
        Text(this.oneWayNoticeText())
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .lineHeight(scaledFont(17.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .layoutWeight(1);
      }
      .width('100%')
      .alignItems(VerticalAlign.Top)
      .padding({ left: 12, right: 12, top: 10, bottom: 10 })
      .backgroundColor(this.palette.controlTint)
      .borderRadius(12);

      // Editable device name input (pre-filled with device.name, max 64 chars)
      Column({ space: 6 }) {
        Text(this.strings.discDeviceNameLabel)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .width('100%')
          .padding({ left: 2 });

        TextInput({
          text: this.deviceName,
          placeholder: this.strings.discDeviceNamePlaceholder,
        })
          .height(44)
          .maxLength(MAX_DISCOVERY_DEVICE_NAME_LENGTH)
          .fontSize(scaledFont(14.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink)
          .placeholderColor(this.palette.faint)
          .backgroundColor(this.palette.subtle)
          .borderRadius(12)
          .border({ width: 0.5, color: this.palette.line })
          .padding({ left: 14, right: 14 })
          .enabled(!this.isBusy())
          .onChange((val: string): void => {
            this.deviceName = val.length > MAX_DISCOVERY_DEVICE_NAME_LENGTH
              ? val.slice(0, MAX_DISCOVERY_DEVICE_NAME_LENGTH)
              : val;
          });
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);

      // Error feedback banner (biometric failure, not enrolled, or network failure)
      if (this.errorMessage.length > 0) {
        Text(this.errorMessage)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .lineHeight(scaledFont(18, this.store.textSizeIndex))
          .fontColor(this.palette.danger)
          .width('100%')
          .padding({ left: 12, right: 12, top: 9, bottom: 9 })
          .backgroundColor(this.palette.dangerTint)
          .borderRadius(10)
          .border({ width: 0.5, color: this.palette.dangerBorder });
      }

      // Bottom action controls: Decline + Allow primary row, plus Later (dismiss/collapse to banner)
      Column({ space: 8 }) {
        Row({ space: 10 }) {
          Row({ space: 8 }) {
            if (this.submittingAction === 'decline') {
              TurnDots({
                color: this.palette.danger,
                dotGridSize: 14,
                reduceMotion: this.store.reduceMotion,
              });
            }
            Text(this.submittingAction === 'decline' ? this.strings.discDeclining : this.strings.discDontAdd)
              .fontSize(scaledFont(YuyuType.button.size, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.dangerStrong)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .layoutWeight(1)
          .height(46)
          .justifyContent(FlexAlign.Center)
          .alignItems(VerticalAlign.Center)
          .backgroundColor(this.palette.dangerTint)
          .borderRadius(12)
          .border({ width: 0.5, color: this.palette.dangerBorder })
          .opacity(this.isBusy() ? 0.55 : 1)
          .enabled(!this.isBusy())
          .onClick((): void => {
            void this.handleDecline();
          });

          Row({ space: 8 }) {
            if (this.submittingAction === 'allow') {
              TurnDots({
                color: this.palette.primaryInk,
                dotGridSize: 14,
                reduceMotion: this.store.reduceMotion,
              });
            }
            Text(this.submittingAction === 'allow' ? this.strings.discAllowing : this.strings.discAllow)
              .fontSize(scaledFont(YuyuType.button.size, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.primaryInk)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .layoutWeight(1)
          .height(46)
          .justifyContent(FlexAlign.Center)
          .alignItems(VerticalAlign.Center)
          .backgroundColor(this.palette.primaryBg)
          .borderRadius(12)
          .opacity(this.canAllow() || this.submittingAction === 'allow' ? 1 : 0.45)
          .enabled(this.canAllow())
          .onClick((): void => {
            void this.handleAllow();
          });
        }
        .width('100%');

        Row() {
          Text(this.strings.discLater)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink2);
        }
        .width('100%')
        .height(40)
        .justifyContent(FlexAlign.Center)
        .alignItems(VerticalAlign.Center)
        .borderRadius(10)
        .backgroundColor(this.palette.subtle)
        .opacity(this.isBusy() ? 0.45 : 1)
        .enabled(!this.isBusy())
        .onClick((): void => {
          this.onDismiss();
        });
      }
      .width('100%')
      .padding({ top: 2 });
    }
    .width('100%')
    .constraintSize({ maxWidth: 480 })
    .padding({ left: 20, right: 20, top: 12, bottom: 20 + this.bottomInset })
    .backgroundColor(this.palette.card)
    .borderRadius({ topLeft: 24, topRight: 24 })
    .border({ width: { top: 0.5 }, color: this.palette.line })
    .onClick((): void => {
      // Absorb taps inside the sheet so the backdrop never intercepts them.
    });
  }
}
