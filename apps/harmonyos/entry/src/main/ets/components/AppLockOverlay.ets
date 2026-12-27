// Full-screen biometric / passcode lock overlay & multitasking privacy blur veil,
// aligned 1:1 with g13-system/applock.html, g13-system/recents.html, and iOS Duo short-height
// adaptation (ca7c15f). Triggers @kit.UserAuthenticationKit once the launch splash clears or on tap,
// uses Liquid Glass circular unlock chrome + native 3x3 TurnDots while authenticating (never spinners).

import { COMPACT_HEIGHT_MAX_VP } from '@yuyu/kit';
import {
  APP_INACTIVE_PRIVACY_KEY,
  BOTTOM_INSET_KEY,
  TOP_INSET_KEY,
  WINDOW_HEIGHT_KEY,
} from '../entryability/EntryAbility';
import { AuthAttemptOutcome, primaryAuthKind, SecurityLockSnapshot } from '../state/SecurityLockModel';
import { emptySecuritySnapshot, SECURITY_LOCK_STATE_KEY, securityLock } from '../state/SecurityLockStore';
import { yuyuSecurityText } from '../yuyu/YuyuSecurityText';
import { securityOutcomeMessage } from '../pages/SecuritySettings';
import { resolveProtectedPalette, ThemePalette } from '../theme/Palette';
import { stringsFor } from '../theme/Strings';
import type { AppLanguage, YuyuStrings } from '../theme/Strings';
import { systemTabletStrings, SystemTabletStrings } from '../theme/SystemTabletStrings';
import { scaledFont } from '../theme/Typography';
import { FoxBadge } from './FoxMark';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';

export const LOCK_APPEARANCE_KEY: string = 'yuyu_lock_appearance';
export interface LockAppearance {
  dark: boolean;
  language: AppLanguage;
  textSizeIndex: number;
  reduceMotion: boolean;
}

// Both the modal and the main window cover offer manual verification. Only Index starts it automatically.
@Component
export struct AppLockPanel {
  @StorageProp(LOCK_APPEARANCE_KEY) appearance: LockAppearance = {
    dark: false, language: 'en', textSizeIndex: 2, reduceMotion: false,
  };
  @StorageProp(TOP_INSET_KEY) topInset: number = 0;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @StorageProp(SECURITY_LOCK_STATE_KEY) security: SecurityLockSnapshot = emptySecuritySnapshot();

  build() {
    Stack() {
      if (this.security.locked) {
        AppLockOverlay({
          palette: resolveProtectedPalette(this.appearance.dark),
          isDark: this.appearance.dark,
          strings: stringsFor(this.appearance.language),
          textSizeIndex: this.appearance.textSizeIndex,
          topInset: this.topInset,
          bottomInset: this.bottomInset,
          reduceMotion: this.appearance.reduceMotion,
        });
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(resolveProtectedPalette(this.appearance.dark).desk)
    .onClick((): void => {});
  }
}

@Component
export struct AppLockOverlay {
  @StorageLink(SECURITY_LOCK_STATE_KEY) security: SecurityLockSnapshot = emptySecuritySnapshot();
  @StorageProp(WINDOW_HEIGHT_KEY) windowHeightVp: number = 840;
  @Prop palette: ThemePalette;
  @Prop @Watch('syncAppearance') isDark: boolean = false;
  @Prop @Watch('syncAppearance') strings: YuyuStrings;
  @Prop @Watch('syncAppearance') textSizeIndex: number = 2;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop @Watch('onAutoPromptReady') canAutoPrompt: boolean = false;
  @Prop @Watch('syncAppearance') reduceMotion: boolean = false;
  @Prop primary: boolean = false;
  @StorageLink('yuyu_lock_note') statusNote: string = '';
  private autoPrompted: boolean = false;

  aboutToAppear(): void {
    if (this.primary) {
      this.statusNote = '';
      this.syncAppearance();
    }
    this.scheduleAutoPrompt();
  }

  syncAppearance(): void {
    if (!this.primary) return;
    AppStorage.setOrCreate<LockAppearance>(LOCK_APPEARANCE_KEY, {
      dark: this.isDark, language: this.strings.language,
      textSizeIndex: this.textSizeIndex, reduceMotion: this.reduceMotion,
    });
  }

  onAutoPromptReady(): void {
    if (!this.canAutoPrompt) {
      this.autoPrompted = false;
      return;
    }
    this.scheduleAutoPrompt();
  }

  private scheduleAutoPrompt(): void {
    if (!this.canAutoPrompt || this.autoPrompted || this.security.readFailed || !this.security.locked) {
      return;
    }
    this.autoPrompted = true;
    setTimeout((): void => {
      if (this.canAutoPrompt && this.security.locked && !this.security.readFailed && !this.security.authenticating) {
        this.requestUnlock();
      }
    }, 120);
  }

  private st(): SystemTabletStrings {
    return systemTabletStrings(this.strings.language);
  }

  private isCompactHeight(): boolean {
    return this.windowHeightVp > 0 && this.windowHeightVp < COMPACT_HEIGHT_MAX_VP;
  }

  private unlockHint(): string {
    if (this.security.authenticating) {
      return this.strings.secVerifying;
    }
    if (this.security.readFailed) return this.strings.retry;
    const kind = primaryAuthKind(this.security.capability, this.security.allowPinFallback);
    if (kind === 'none') return this.strings.retry;
    if (kind === 'face') {
      return this.st().lockTapFace;
    }
    if (kind === 'fingerprint') {
      return this.st().lockTapFingerprint;
    }
    if (kind === 'faceAndFingerprint') {
      return this.st().lockTapBiometric;
    }
    return this.st().lockTapPin;
  }

  private requestUnlock(): void {
    if (!this.security.locked || this.security.authenticating) {
      return;
    }
    this.statusNote = '';
    void securityLock.unlock(this.strings.secPromptUnlock).then((outcome: AuthAttemptOutcome): void => {
      if (outcome === 'success' || outcome === 'canceled') {
        this.statusNote = '';
        return;
      }
      this.statusNote = securityOutcomeMessage(outcome, this.strings);
    });
  }

  build() {
    Column() {
      Blank().constraintSize({ minHeight: this.isCompactHeight() ? 24 : 56 });

      // App icon with warm fox shadow + "Kettu is locked" title (g13-system/applock.html)
      Column({ space: 14 }) {
        Stack({ alignContent: Alignment.BottomEnd }) {
          FoxBadge({ badgeSize: this.isCompactHeight() ? 68 : 80, palette: this.palette });
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'lock', iconSize: 15, tint: this.palette.onFill });
          }
          .width(28)
          .height(28)
          .borderRadius(14)
          .backgroundColor(this.palette.inkFill)
          .border({ width: 2.5, color: this.palette.app })
          .translate({ x: 5, y: 5 });
        }
        .shadow({ radius: 22, color: '#45B43C0A', offsetY: 12 })
        .margin({ bottom: 6 });

        Text(this.strings.secLockedTitle)
          .fontSize(scaledFont(22, this.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .textAlign(TextAlign.Center);

        if (this.security.readFailed) {
          Text(yuyuSecurityText(this.strings.language).lockReadFailed)
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .textAlign(TextAlign.Center);
        }

        if (this.statusNote.length > 0) {
          Text(this.statusNote)
            .fontSize(scaledFont(13, this.textSizeIndex))
            .lineHeight(scaledFont(19, this.textSizeIndex))
            .fontColor(this.palette.dangerStrong)
            .textAlign(TextAlign.Center)
            .constraintSize({ maxWidth: 300 });
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Center)
      .padding({ left: 28, right: 28 });

      Blank().constraintSize({ minHeight: this.isCompactHeight() ? 24 : 48 });

      // Circular 72 vp Liquid Glass unlock button + hint label (matching g13-system/applock.html)
      Column({ space: 14 }) {
        Stack({ alignContent: Alignment.Center }) {
          Column()
            .width(72)
            .height(72)
            .borderRadius(36)
            .clip(true)
            .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
              policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
              colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
              inactiveColor: this.palette.card,
            });

          if (this.security.authenticating) {
            TurnDots({
              phase: 'chase',
              color: this.palette.control,
              dotGridSize: 22,
              reduceMotion: this.reduceMotion,
            });
          } else {
            YuyuIcon({ icon: 'lock', iconSize: 30, tint: this.palette.primaryInk });
          }
        }
        .width(72)
        .height(72)
        .borderRadius(36)
        .border({ width: 0.5, color: this.isDark ? '#30FFFFFF' : this.palette.line })
        .shadow({ radius: 16, color: this.isDark ? '#44000000' : '#1A000000', offsetY: 5 })
        .accessibilityText(this.unlockHint())
        .onClick((): void => {
          this.requestUnlock();
        });

        Text(this.unlockHint())
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .textAlign(TextAlign.Center)
          .constraintSize({ maxWidth: 280 });
      }
      .width('100%')
      .alignItems(HorizontalAlign.Center)
      .padding({
        left: 24,
        right: 24,
        bottom: this.bottomInset + (this.isCompactHeight() ? 28 : 56),
      });
    }
    .width('100%')
    .height('100%')
    .padding({ top: this.topInset })
    .backgroundColor(this.palette.desk)
    .alignItems(HorizontalAlign.Center)
    .onClick((): void => {
      // Absorb taps so underlying views never receive touches while locked.
    });
  }
}

/**
 * Multitasking privacy blur veil (g13-system/recents.html):
 * Covers app content with a frosted Liquid Glass blur and centered Fox emblem whenever the window
 * goes INACTIVE / HIDDEN and `security.hideInRecents` (or app lock) is active.
 */
@Component
export struct PrivacyBlurVeil {
  @StorageLink(SECURITY_LOCK_STATE_KEY) security: SecurityLockSnapshot = emptySecuritySnapshot();
  @StorageProp(APP_INACTIVE_PRIVACY_KEY) appInactive: boolean = false;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  private shouldCover(): boolean {
    return this.appInactive && !this.security.locked && (this.security.hideInRecents || this.security.enabled);
  }

  build() {
    if (this.shouldCover()) {
      Stack({ alignContent: Alignment.Center }) {
        Column()
          .width('100%')
          .height('100%')
          .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
            policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
            colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
            inactiveColor: this.palette.app,
          });

        Column({ space: 12 }) {
          FoxBadge({ badgeSize: 68, palette: this.palette })
            .shadow({ radius: 20, color: '#45B43C0A', offsetY: 10 });
          Text(systemTabletStrings(this.lang).lockPrivacyProtected)
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .textAlign(TextAlign.Center);
        }
        .alignItems(HorizontalAlign.Center)
        .padding(24);
      }
      .width('100%')
      .height('100%')
      .onClick((): void => {});
    }
  }
}
