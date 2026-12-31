// Shared top navigation bar across all 4 tab roots (Sessions, Artifacts, Routines, Usage),
// ported 1:1 from Kettu for iOS TabTopBar.swift: Account Avatar, ComputerScopeCapsule,
// tab-specific Liquid Glass round action buttons, and scroll-reactive blur transition.
// Also supports optional tablet/foldable sidebar toggle & inline New Session button for AdaptiveShellLayout.

import { resolveOverviewBadge } from '@yuyu/kit';
import type { OverviewBadgeState } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import { stringsFor } from '../theme/Strings';
import type { AppLanguage } from '../theme/Strings';
import { systemTabletStrings } from '../theme/SystemTabletStrings';
import { AccountAvatar } from './AccountParts';
import { ComputerScopeCapsule } from './ComputerPicker';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';

/** Canonical height of TabTopBar excluding any external top safe-area inset. */
export const TAB_TOP_BAR_HEIGHT_VP: number = 54;

@Component
export struct TabTopBar {
  @ObjectLink store: AppStore;
  @Prop currentTab: number = 0;
  @Prop scrolled: boolean = false;
  @Prop accountId: string = '';
  @Prop accountInitial: string = '';
  @Prop accountAvatarUrl: string = '';
  @Prop overviewCount: number = 0;
  @Prop overviewReadyCount: number = 0;
  @Prop usageBusy: boolean = false;
  /** Caller passes 0 when root container already pads status bar topInset (single-applied contract). */
  @Prop topInset: number = 0;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  /** Compact density for 320 vp tablet sidebar header (g14-tablet). */
  @Prop compact: boolean = false;
  @Prop showSidebarToggle: boolean = false;
  @Prop showNewSessionButton: boolean = false;
  /** Search is about computers, so a team has none. */
  @Prop isInTeam: boolean = false;
  onOpenSettings: () => void = () => {};
  onOpenComputerSheet: () => void = () => {};
  onPickHost: (hostId: string | null) => void = () => {};
  onAddComputer: () => void = () => {};
  onManageComputers: () => void = () => {};
  onOpenOverview: () => void = () => {};
  onOpenSearch: () => void = () => {};
  onNewBot: () => void = () => {};
  onNewRoutine: () => void = () => {};
  onRefreshUsage: () => void = () => {};
  onToggleSidebar: () => void = () => {};
  onNewSession: () => void = () => {};
  @State private barWidth: number = 0;

  private buttonSize(): number {
    return this.compact ? 32 : 36;
  }

  private sideSpace(): number {
    return this.compact ? 12 : 16;
  }

  private gap(): number {
    return this.compact ? 8 : 11;
  }

  /** What the face and the button leave for the name of a team. */
  private scopeRoom(): number {
    return Math.max(0, this.barWidth - 2 * (this.sideSpace() + this.buttonSize() + this.gap()));
  }

  private glassBorder(): string {
    return this.isDark ? '#30FFFFFF' : this.palette.line;
  }

  private glassShadow(): ShadowOptions {
    return { radius: 8, color: this.isDark ? '#38000000' : '#14000000', offsetY: 2 };
  }

  private overviewBadge(): OverviewBadgeState {
    // Orange Overview badge strictly reflects blocking waiting items only.
    return resolveOverviewBadge(this.overviewCount, 0);
  }

  @Builder
  private RoundGlassButton(
    icon: string,
    badgeLabel: string,
    badgeWaiting: boolean,
    onTap: () => void,
    busy: boolean = false,
    accessibilityLabel: string = '',
  ) {
    Stack({ alignContent: Alignment.Center }) {
      // Inner blurred circle uses clip(true) without backgroundColor per docs/architecture.md#liquid-glass-material.
      Column()
        .width(this.buttonSize())
        .height(this.buttonSize())
        .borderRadius(this.buttonSize() / 2)
        .clip(true)
        .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
          policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
          colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
          inactiveColor: this.palette.card,
        });

      if (busy) {
        TurnDots({
          phase: 'chase',
          color: this.palette.ink2,
          dotGridSize: 12,
          reduceMotion: this.store.reduceMotion,
        });
      } else {
        YuyuIcon({ icon, iconSize: this.compact ? 16 : 17, tint: this.palette.ink2 });
      }

      if (badgeLabel.length > 0 && badgeWaiting) {
        Text(badgeLabel)
          .fontSize(10)
          .maxFontScale(1)
          .fontWeight(FontWeight.Bold)
          .fontColor('#FFFFFF')
          .padding({ left: 4, right: 4 })
          .height(15)
          .constraintSize({ minWidth: 15 })
          .textAlign(TextAlign.Center)
          .borderRadius(999)
          .backgroundColor(this.palette.attDot)
          .position({ x: this.buttonSize() - 14, y: -2 });
      } else if (badgeLabel.length > 0) {
        Text(badgeLabel)
          .fontSize(10)
          .maxFontScale(1)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink2)
          .padding({ left: 4, right: 4 })
          .height(15)
          .constraintSize({ minWidth: 15 })
          .textAlign(TextAlign.Center)
          .borderRadius(999)
          .backgroundColor(this.isDark ? this.palette.raised : this.palette.subtle)
          .border({ width: 0.5, color: this.palette.lineStrong })
          .position({ x: this.buttonSize() - 14, y: -2 });
      }
    }
    .width(this.buttonSize())
    .height(this.buttonSize())
    .borderRadius(this.buttonSize() / 2)
    .clip(false)
    .border({ width: 0.5, color: this.glassBorder() })
    .shadow(this.glassShadow())
    .accessibilityText(accessibilityLabel)
    .onClick((): void => onTap());
  }

  @Builder
  private OverviewGlassButton() {
    // Reads overviewCount/overviewReadyCount directly inside the builder so ArkUI V1 tracks
    // dynamic badge updates cleanly (primitive @Builder parameters do not trigger re-renders).
    Stack({ alignContent: Alignment.TopEnd }) {
      Stack({ alignContent: Alignment.Center }) {
        Column()
          .width(this.buttonSize())
          .height(this.buttonSize())
          .borderRadius(this.buttonSize() / 2)
          .clip(true)
          .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
            policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
            colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
            inactiveColor: this.palette.card,
          });
        YuyuIcon({ icon: 'overview', iconSize: this.compact ? 16 : 17, tint: this.palette.ink2 });
      }
      .width(this.buttonSize())
      .height(this.buttonSize())
      .borderRadius(this.buttonSize() / 2)
      .border({ width: 0.5, color: this.glassBorder() })
      .shadow(this.glassShadow());

      if (this.overviewBadge().label.length > 0 && this.overviewBadge().kind === 'waiting') {
        Text(this.overviewBadge().label)
          .fontSize(10)
          .maxFontScale(1)
          .fontWeight(FontWeight.Bold)
          .fontColor('#FFFFFF')
          .padding({ left: 4.5, right: 4.5 })
          .height(16)
          .constraintSize({ minWidth: 16 })
          .textAlign(TextAlign.Center)
          .borderRadius(999)
          .backgroundColor(this.palette.attDot)
          .border({ width: 1.5, color: this.palette.app })
          .offset({ x: 4, y: -4 });
      } else if (this.overviewBadge().label.length > 0) {
        Text(this.overviewBadge().label)
          .fontSize(10)
          .maxFontScale(1)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink2)
          .padding({ left: 4.5, right: 4.5 })
          .height(16)
          .constraintSize({ minWidth: 16 })
          .textAlign(TextAlign.Center)
          .borderRadius(999)
          .backgroundColor(this.isDark ? this.palette.raised : this.palette.subtle)
          .border({ width: 0.5, color: this.palette.lineStrong })
          .offset({ x: 4, y: -4 });
      }
    }
    .width(this.buttonSize())
    .height(this.buttonSize())
    .clip(false)
    .accessibilityText(systemTabletStrings(this.lang).shellOverview)
    .onClick((): void => this.onOpenOverview());
  }

  @Builder
  private Scope() {
    ComputerScopeCapsule({
      store: this.store,
      palette: this.palette,
      lang: this.lang,
      textSizeIndex: this.textSizeIndex,
      isDark: this.isDark,
      room: this.scopeRoom(),
      onOpenSheet: (): void => this.onOpenComputerSheet(),
      onPickHost: (id: string | null): void => this.onPickHost(id),
      onAddComputer: (): void => this.onAddComputer(),
      onManageComputers: (): void => this.onManageComputers(),
    });
  }

  build() {
    Row({ space: this.gap() }) {
      if (this.showSidebarToggle) {
        this.RoundGlassButton(
          'sidebar',
          '',
          false,
          (): void => this.onToggleSidebar(),
          false,
          systemTabletStrings(this.lang).shellToggleSidebar,
        );
      }

      // Account Avatar circle
      Stack({ alignContent: Alignment.Center }) {
        if (this.accountInitial.length > 0 || this.accountAvatarUrl.length > 0) {
          AccountAvatar({
            accountId: this.accountId,
            name: this.accountInitial,
            url: this.accountAvatarUrl,
            avatarSize: this.buttonSize(),
          });
        } else {
          YuyuIcon({ icon: 'user', iconSize: this.compact ? 16 : 17, tint: this.palette.ink2 });
        }
      }
      .width(this.buttonSize())
      .height(this.buttonSize())
      .borderRadius(this.buttonSize() / 2)
      .clip(true)
      .backgroundColor(this.palette.subtle)
      .border({ width: 0.5, color: this.glassBorder() })
      .shadow(this.glassShadow())
      .accessibilityText(systemTabletStrings(this.lang).shellYou)
      .onClick((): void => this.onOpenSettings());

      // Computer Scope Capsule beside Account avatar
      this.Scope();

      Blank();

      // Tab-specific trailing glass action buttons (0: Sessions, 1: Artifacts, 2: Routines, 3: Usage)
      if (this.isInTeam) {
        this.OverviewGlassButton();
      } else if (this.currentTab === 0) {
        this.OverviewGlassButton();
        this.RoundGlassButton(
          'search',
          '',
          false,
          (): void => this.onOpenSearch(),
          false,
          systemTabletStrings(this.lang).shellSearch,
        );
      } else if (this.currentTab === 1) {
        this.RoundGlassButton(
          'search',
          '',
          false,
          (): void => this.onOpenSearch(),
          false,
          systemTabletStrings(this.lang).shellSearch,
        );
      } else if (this.currentTab === 2) {
        this.RoundGlassButton(
          'plus',
          '',
          false,
          (): void => this.onNewRoutine(),
          false,
          systemTabletStrings(this.lang).shellNewSession,
        );
        this.RoundGlassButton(
          'search',
          '',
          false,
          (): void => this.onOpenSearch(),
          false,
          systemTabletStrings(this.lang).shellSearch,
        );
      } else {
        this.RoundGlassButton('refresh', '', false, (): void => this.onRefreshUsage(), this.usageBusy, stringsFor(this.lang).acctRefresh);
        this.RoundGlassButton(
          'search',
          '',
          false,
          (): void => this.onOpenSearch(),
          false,
          systemTabletStrings(this.lang).shellSearch,
        );
      }

      if (this.showNewSessionButton) {
        this.RoundGlassButton(
          'plus',
          '',
          false,
          (): void => this.onNewSession(),
          false,
          systemTabletStrings(this.lang).shellNewSession,
        );
      }
    }
    .width('100%')
    .padding({
      left: this.sideSpace(),
      right: this.sideSpace(),
      top: Math.max(0, this.topInset) + (this.compact ? 6 : 8),
      bottom: this.compact ? 8 : 10,
    })
    .alignItems(VerticalAlign.Center)
    .onAreaChange((_old: Area, now: Area): void => {
      this.barWidth = typeof now.width === 'number' ? now.width : 0;
    })
    .backgroundBlurStyle(this.scrolled ? BlurStyle.COMPONENT_ULTRA_THICK : BlurStyle.NONE, {
      policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
      colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
      inactiveColor: this.palette.app,
    })
    .border({ width: { bottom: this.scrolled ? 0.5 : 0 }, color: this.palette.line })
    .animation({ duration: this.store.reduceMotion ? 0 : 180, curve: Curve.EaseOut });
  }
}
