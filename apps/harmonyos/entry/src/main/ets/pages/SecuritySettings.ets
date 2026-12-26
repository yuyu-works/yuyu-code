// Security & Biometric Lock settings subpage backed by HarmonyOS @kit.UserAuthenticationKit
// and Window privacy mode.

import { emptyNotificationSnapshot, NOTIFICATION_STATE_KEY, notificationController, NotificationSnapshot } from '../state/NotificationController';
import type { AppStore } from '../state/AppStore';
import {
  AuthAttemptOutcome,
  BiometricStatus,
  hasAnyEnrolledAuth,
  hasNoDeviceAuth,
  hasBiometricAvailable,
  LOCK_TIMEOUT_15_MIN,
  LOCK_TIMEOUT_1_MIN,
  LOCK_TIMEOUT_5_MIN,
  LOCK_TIMEOUT_IMMEDIATE,
  primaryAuthKind,
  SecurityLockSnapshot,
} from '../state/SecurityLockModel';
import {
  emptySecuritySnapshot,
  SECURITY_LOCK_STATE_KEY,
  securityLock,
} from '../state/SecurityLockStore';
import type { ThemePalette } from '../theme/Palette';
import { providersThemesStrings } from '../theme/ProvidersThemesStrings';
import type { YuyuStrings } from '../theme/Strings';
import { YuyuType, scaledFont } from '../theme/Typography';
import { YuyuIcon } from '../components/YuyuIcon';
import { yuyuSecurityText } from '../yuyu/YuyuSecurityText';

export function securityOutcomeMessage(outcome: AuthAttemptOutcome, strings: YuyuStrings): string {
  switch (outcome) {
    case 'failed':
      return strings.secErrFailed;
    case 'timeout':
      return strings.secErrTimeout;
    case 'lockedOut':
      return strings.secErrLockedOut;
    case 'notEnrolled':
      return strings.secErrNotEnrolled;
    case 'unsupported':
      return strings.secErrUnsupported;
    case 'busy':
      return strings.secErrBusy;
    case 'pinExpired':
      return strings.secErrPinExpired;
    case 'privacyFailed':
      return yuyuSecurityText(strings.language).privacyFailed;
    case 'saveFailed':
      return yuyuSecurityText(strings.language).saveFailed;
    case 'error':
      return strings.secErrGeneric;
    default:
      return '';
  }
}

@Component
export struct SecuritySettings {
  @StorageLink(SECURITY_LOCK_STATE_KEY) security: SecurityLockSnapshot = emptySecuritySnapshot();
  @StorageLink(NOTIFICATION_STATE_KEY) notifState: NotificationSnapshot = emptyNotificationSnapshot();
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @State busy: boolean = false;

  aboutToAppear(): void {
    securityLock.refreshCapability();
  }

  private toast(message: string): void {
    if (message.length === 0) {
      return;
    }
    try {
      this.getUIContext().getPromptAction().showToast({ message: message });
    } catch {
      // Ignore toast display failures.
    }
  }

  private lockSubtitle(): string {
    const kind = primaryAuthKind(this.security.capability, this.security.allowPinFallback);
    if (kind === 'face') {
      return this.strings.secAppLockSubFace;
    }
    if (kind === 'fingerprint') {
      return this.strings.secAppLockSubFingerprint;
    }
    if (kind === 'faceAndFingerprint') {
      return this.strings.secAppLockSubBiometric;
    }
    if (kind === 'pin') {
      return this.strings.secAppLockSubPin;
    }
    if (!hasNoDeviceAuth(this.security.capability)) return yuyuSecurityText(this.strings.language).statusUnknown;
    return this.strings.secAppLockSubUnavailable;
  }

  private statusLabel(status: BiometricStatus): string {
    if (status === 'unknown') return yuyuSecurityText(this.strings.language).statusUnknown;
    if (status === 'available') {
      return this.strings.secStatusAvailable;
    }
    if (status === 'notEnrolled') {
      return this.strings.secStatusNotEnrolled;
    }
    return this.strings.secStatusUnsupported;
  }

  private statusColor(status: BiometricStatus): string {
    if (status === 'available') {
      return this.palette.success;
    }
    if (status === 'notEnrolled') {
      return this.palette.warning;
    }
    return this.palette.faint;
  }

  private handleLockToggle(next: boolean): void {
    if (this.busy || next === this.security.enabled) {
      return;
    }
    if (next && !hasAnyEnrolledAuth(this.security.capability)) {
      this.toast(this.strings.secErrNotEnrolled);
      securityLock.refreshCapability();
      return;
    }
    this.busy = true;
    const promptTitle = next ? this.strings.secPromptEnable : this.strings.secPromptDisable;
    void securityLock.setEnabled(next, promptTitle).then((outcome: AuthAttemptOutcome): void => {
      this.busy = false;
      const msg = securityOutcomeMessage(outcome, this.strings);
      if (msg.length > 0) {
        this.toast(msg);
      }
    });
  }

  private handleTimeoutChange(ms: number): void {
    if (this.busy || ms === this.security.timeoutMs) {
      return;
    }
    this.busy = true;
    const promptTitle = yuyuSecurityText(this.strings.language).promptChangeAutoLock;
    void securityLock.setTimeoutMs(ms, promptTitle).then((outcome: AuthAttemptOutcome): void => {
      this.busy = false;
      const msg = securityOutcomeMessage(outcome, this.strings);
      if (msg.length > 0) {
        this.toast(msg);
      }
    });
  }

  private handlePinFallbackToggle(next: boolean): void {
    if (this.busy || next === this.security.allowPinFallback) {
      return;
    }
    this.busy = true;
    const promptTitle = yuyuSecurityText(this.strings.language).promptChangePinFallback;
    void securityLock.setAllowPinFallback(next, promptTitle).then((outcome: AuthAttemptOutcome): void => {
      this.busy = false;
      const msg = securityOutcomeMessage(outcome, this.strings);
      if (msg.length > 0) {
        this.toast(msg);
      }
    });
  }

  private async changeWindowPrivacy(on: boolean): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const outcome = await securityLock.setHideInRecents(on);
      this.toast(securityOutcomeMessage(outcome, this.strings));
    } finally {
      this.busy = false;
    }
  }

  private async changeVerification(full: boolean, next: boolean): Promise<void> {
    if (this.busy || (!full && this.notifState.approvalReadFailed)) return;
    this.busy = true;
    try {
      const title = yuyuSecurityText(this.strings.language).promptChangeSecurity;
      const outcome = full ? await securityLock.setConfirmFullAccess(next, title)
        : await securityLock.verifySensitiveAction(title);
      if (!full && outcome === 'success' && !await notificationController.setRequireAuthBeforeAllow(next)) {
        this.toast(yuyuSecurityText(this.strings.language).saveFailed);
        return;
      }
      this.toast(securityOutcomeMessage(outcome, this.strings));
    } finally {
      this.busy = false;
      securityLock.refreshCapability();
    }
  }

  @Builder
  private VerificationRow(full: boolean) {
    Row({ space: 12 }) {
      Stack() {
        YuyuIcon({ icon: full ? 'shield' : 'shield-check', iconSize: 20, tint: this.palette.iconInk });
      }
      .width(24);
      Text(full ? yuyuSecurityText(this.strings.language).confirmFullAccess
        : yuyuSecurityText(this.strings.language).confirmApprovals)
        .fontSize(scaledFont(16, this.store.textSizeIndex))
        .fontColor(this.palette.ink)
        .layoutWeight(1);
      ForEach([this.security.rev], (_rev: number) => {
        Toggle({ type: ToggleType.Switch,
          isOn: full ? this.security.confirmFullAccess : this.notifState.prefs.requireAuthBeforeAllow })
          .selectedColor(this.palette.switchOn)
          .enabled(!this.busy && (full || !this.notifState.approvalReadFailed) && hasAnyEnrolledAuth(this.security.capability))
          .onChange((on: boolean): void => { void this.changeVerification(full, on); });
      }, (rev: number): string => `verify:${full}:${rev}:${full ? 0 : this.notifState.rev}`);
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 13, bottom: 13 });
  }

  build() {
    if (this.security.readFailed) {
      Column({ space: 12 }) {
        Text(yuyuSecurityText(this.strings.language).lockReadFailed)
          .fontSize(scaledFont(15, this.store.textSizeIndex))
          .fontColor(this.palette.ink);
        Button(this.strings.retry)
          .onClick((): void => { securityLock.retrySettings(); });
      }
      .width('100%');
    } else {
      this.Settings();
    }
  }

  @Builder
  private Settings() {
    Column({ space: 20 }) {
      // Primary App Lock toggle card.
      Column() {
        Column() {
          Row({ space: 12 }) {
            Stack() {
              YuyuIcon({ icon: 'lock', iconSize: 20, tint: this.palette.iconInk });
            }
            .width(24);
            Column({ space: 2 }) {
              Text(this.strings.secAppLockTitle)
                .fontSize(scaledFont(16, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .maxLines(1);
              Text(this.lockSubtitle())
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .lineHeight(scaledFont(17, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(2);
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);

            // Keyed by rev so a cancelled biometric verification snaps the Toggle back to ground truth.
            ForEach([this.security.rev], (_rev: number) => {
              Toggle({ type: ToggleType.Switch, isOn: this.security.enabled })
                .selectedColor(this.palette.switchOn)
                .enabled(!this.busy && (this.security.enabled || hasAnyEnrolledAuth(this.security.capability)))
                .onChange((on: boolean) => {
                  this.handleLockToggle(on);
                });
            }, (rev: number) => `lock:${rev}:${this.security.enabled}`);
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 13, bottom: 13 });
        }
        .groupCard();

        if (hasNoDeviceAuth(this.security.capability)) {
          Text(this.strings.secNoAuthBanner)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .lineHeight(scaledFont(17, this.store.textSizeIndex))
            .fontColor(this.palette.warning)
            .padding({ left: 12, right: 12, top: 8 })
            .width('100%');
        }
      }
      .width('100%');

      // Auto-lock delay choices when App Lock is enabled.
      if (this.security.enabled) {
        Column() {
          this.SectionHeader(this.strings.secAutoLockHeader);
          Column() {
            this.TimeoutRow(LOCK_TIMEOUT_IMMEDIATE, this.strings.secAutoLockImmediate);
            this.RowDivider(14);
            this.TimeoutRow(LOCK_TIMEOUT_1_MIN, this.strings.secAutoLock1Min);
            this.RowDivider(14);
            this.TimeoutRow(LOCK_TIMEOUT_5_MIN, this.strings.secAutoLock5Min);
            this.RowDivider(14);
            this.TimeoutRow(LOCK_TIMEOUT_15_MIN, this.strings.secAutoLock15Min);
          }
          .groupCard();
          this.SectionFooter(this.strings.secAutoLockFooter);
        }
        .width('100%');
      }

      // Detected HarmonyOS system authentication capabilities & options.
      Column() {
        this.SectionHeader(this.strings.secMethodsHeader);
        Column() {
          if (this.security.capability.face !== 'unsupported') {
            this.CapabilityRow(this.strings.secMethodFace, this.security.capability.face);
            this.RowDivider(14);
          }
          if (this.security.capability.fingerprint !== 'unsupported') {
            this.CapabilityRow(this.strings.secMethodFingerprint, this.security.capability.fingerprint);
            this.RowDivider(14);
          }
          if (this.security.capability.face === 'unsupported' &&
            this.security.capability.fingerprint === 'unsupported') {
            this.CapabilityRow(this.strings.secMethodBiometric, 'unsupported');
            this.RowDivider(14);
          }
          this.CapabilityRow(this.strings.secMethodPin, this.security.capability.pin);

          if (this.security.enabled && hasBiometricAvailable(this.security.capability) &&
            this.security.capability.pin === 'available') {
            this.RowDivider(14);
            Row({ space: 12 }) {
              Column({ space: 2 }) {
                Text(this.strings.secAllowPinTitle)
                  .fontSize(scaledFont(16, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .maxLines(1);
                Text(this.strings.secAllowPinSub)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .lineHeight(scaledFont(17, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .maxLines(2);
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1);
              // Keyed by rev so a cancelled verification snaps the Toggle back to ground truth.
              ForEach([this.security.rev], (_rev: number) => {
                Toggle({ type: ToggleType.Switch, isOn: this.security.allowPinFallback })
                  .selectedColor(this.palette.switchOn)
                  .enabled(!this.busy)
                  .onChange((on: boolean) => {
                    this.handlePinFallbackToggle(on);
                  });
              }, (rev: number) => `pin:${rev}:${this.security.allowPinFallback}`);
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 13, bottom: 13 });
          }

          if (this.security.enabled && hasAnyEnrolledAuth(this.security.capability)) {
            this.RowDivider(14);
            Row({ space: 10 }) {
              YuyuIcon({ icon: 'lock', iconSize: 18, tint: this.palette.control });
              Text(this.strings.secLockNow)
                .fontSize(scaledFont(15.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control)
                .layoutWeight(1);
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 14, bottom: 14 })
            .stateStyles({
              pressed: {
                .backgroundColor(this.palette.hover)
              },
              normal: {
                .backgroundColor(Color.Transparent)
              },
            })
            .onClick(() => {
              securityLock.lockNow();
            });
          }
        }
        .groupCard();
      }
      .width('100%');

      Column() {
        this.SectionHeader(yuyuSecurityText(this.strings.language).sensitiveActions);
        Column() {
          this.VerificationRow(false);
          if (this.notifState.approvalReadFailed) {
            Row({ space: 12 }) {
              Text(yuyuSecurityText(this.strings.language).approvalReadFailed)
                .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2).layoutWeight(1);
              Button(this.strings.retry).enabled(!this.busy)
                .onClick((): void => notificationController.retryApprovalPreference());
            }.width('100%').padding({ left: 14, right: 14, bottom: 12 });
          }
          this.RowDivider(14);
          this.VerificationRow(true);
        }
        .groupCard();
        this.SectionFooter(yuyuSecurityText(this.strings.language).sensitiveFooter);
      }
      .width('100%');

      // Native HarmonyOS window privacy mode (hides multitasking preview & blocks screenshots).
      Column() {
        this.SectionHeader(this.strings.secPrivacyHeader);
        Column() {
          Row({ space: 12 }) {
            Stack() {
              YuyuIcon({ icon: 'shield-check', iconSize: 20, tint: this.palette.iconInk });
            }
            .width(24);
            Column({ space: 2 }) {
              Text(this.strings.secHideRecentsTitle)
                .fontSize(scaledFont(16, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .maxLines(1);
              Text(this.security.hideInRecents && !this.security.windowPrivacyApplied && !this.security.windowPrivacyFailed
                ? yuyuSecurityText(this.strings.language).privacyPending : this.strings.secHideRecentsSub)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .lineHeight(scaledFont(17, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(3);
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);
            ForEach([this.security.rev], (_rev: number) => {
              Toggle({ type: ToggleType.Switch, isOn: this.security.hideInRecents })
                .selectedColor(this.palette.switchOn)
                .enabled(!this.busy)
                .onChange((on: boolean): void => { void this.changeWindowPrivacy(on); });
            }, (rev: number): string => `recents:${rev}`);
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 13, bottom: 13 });
          if (this.security.windowPrivacyFailed) {
            Row({ space: 12 }) {
              Text(yuyuSecurityText(this.strings.language).privacyFailed)
                .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2).layoutWeight(1);
              Button(this.strings.retry).enabled(!this.busy)
                .onClick((): void => { void this.changeWindowPrivacy(this.security.hideInRecents); });
            }.width('100%').padding({ left: 14, right: 14, bottom: 12 });
          }
        }
        .groupCard();
        this.SectionFooter(this.strings.secLocalOnlyFooter);
      }
      .width('100%');

      // Terminal lock (read-only: always on, 5-minute background lock)
      Column() {
        this.SectionHeader(providersThemesStrings(this.strings.language).terminalLockSection);
        Column() {
          Row({ space: 12 }) {
            Stack() {
              YuyuIcon({ icon: 'terminal', iconSize: 20, tint: this.palette.iconInk });
            }
            .width(24);
            Text(providersThemesStrings(this.strings.language).terminalLockSection)
              .fontSize(scaledFont(16, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .layoutWeight(1);
            Text(providersThemesStrings(this.strings.language).terminalLockAlwaysOn)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.success)
              .padding({ left: 9, right: 9, top: 4, bottom: 4 })
              .borderRadius(999)
              .backgroundColor(this.palette.successTint);
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 13, bottom: 13 });
        }
        .groupCard();
        this.SectionFooter(providersThemesStrings(this.strings.language).terminalLockFooter);
      }
      .width('100%');
    }
    .width('100%');
  }

  @Builder
  private TimeoutRow(ms: number, label: string) {
    Row() {
      Text(label)
        .fontSize(scaledFont(16, this.store.textSizeIndex))
        .fontColor(this.palette.ink)
        .layoutWeight(1);
      if (this.security.timeoutMs === ms) {
        YuyuIcon({ icon: 'check', iconSize: 18, tint: this.palette.control });
      }
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 14, bottom: 14 })
    .stateStyles({
      pressed: {
        .backgroundColor(this.palette.hover)
      },
      normal: {
        .backgroundColor(Color.Transparent)
      },
    })
    .enabled(!this.busy)
    .onClick(() => {
      this.handleTimeoutChange(ms);
    });
  }

  @Builder
  private CapabilityRow(title: string, status: BiometricStatus) {
    Row({ space: 12 }) {
      Text(title)
        .fontSize(scaledFont(15.5, this.store.textSizeIndex))
        .fontColor(this.palette.ink)
        .layoutWeight(1);
      Text(this.statusLabel(status))
        .fontSize(scaledFont(14, this.store.textSizeIndex))
        .fontColor(this.statusColor(status));
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 13, bottom: 13 });
  }

  @Builder
  private SectionHeader(header: string) {
    Text(header)
      .fontSize(scaledFont(YuyuType.section.size + 0.5, this.store.textSizeIndex))
      .fontColor(this.palette.ink3)
      .padding({ left: 6, right: 6, bottom: 7 })
      .width('100%');
  }

  @Builder
  private SectionFooter(footer: string) {
    Text(footer)
      .fontSize(scaledFont(12, this.store.textSizeIndex))
      .lineHeight(scaledFont(17, this.store.textSizeIndex))
      .fontColor(this.palette.faint)
      .textAlign(TextAlign.Center)
      .padding({ left: 12, right: 12, top: 8 })
      .width('100%');
  }

  @Builder
  private RowDivider(indent: number = 14) {
    Divider()
      .color(this.palette.lineSubtle)
      .strokeWidth(0.5)
      .margin({ left: indent });
  }

  @Styles
  groupCard() {
    .width('100%')
    .borderRadius(15)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line })
    .clip(true)
  }
}
