// Floating Liquid Glass bottom navigation dock + detached New Session circle for phones
//
// Root cause of harmonyos#121:
// 1) HdsTabs.barFloatingStyle internally offsets above TYPE_NAVIGATION_INDICATOR (~28 vp),
//    so passing `barBottomMargin: this.bottomInset + 12` double-applied bottomInset (~68 vp).
// 2) On edge-to-edge full-screen windows, TYPE_NAVIGATION_INDICATOR already includes ~12–14 vp
//    of visual breathing room above the 4–5 vp gesture pill. Placing a floating dock at
//    `bottomInset + 12` floats it 40+ vp off the bottom edge instead of the hi-fi 22–26 vp.
//
// This module exports BOTH:
// - Single-applied safe-area metric helpers (`computeDockBottomOffset`,
//   `computeHdsTabBarBottomMargin`, `computeRequestBarBottomOffset`, `computeDockContentClearance`)
// - Reusable Liquid Glass `BottomNavDock` ArkUI component (4-tab glass capsule + round compose CTA).

import {
  BOTTOM_INSET_KEY,
  NAV_INDICATOR_INSET_KEY,
  SYSTEM_BOTTOM_INSET_KEY,
} from '../entryability/EntryAbility';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';

export const BOTTOM_DOCK_HEIGHT: number = 56;
export const BOTTOM_DOCK_FAB_SIZE: number = 56;
export const BOTTOM_DOCK_HORIZONTAL_MARGIN: number = 16;

export interface BottomDockTabItem {
  index: number;
  icon: string;
  label: string;
}

/**
 * Single-applied bottom offset (vp from physical screen bottom) for a custom floating dock
 * mounted inside an edge-to-edge full-screen container (which does NOT apply bottomInset padding).
 * - Classic 3-button nav bar (`systemBottomInset > 0`): sits 10 vp above the nav bar buttons.
 * - Gesture indicator pill (`navIndicatorInset > 0`, ~28 vp on phones, ~20 vp on tablets):
 *   sits cleanly ~10 vp above the visual pill (`max(16, navIndicatorInset - 4)` -> 24 vp on phone,
 *   matching iOS 24 pt & Android 26 dp hi-fi specs).
 * - Desktop / 2-in-1 (`0` inset): sits 16 vp from the bottom edge.
 */
export function computeDockBottomOffset(
  bottomInset: number,
  systemBottomInset: number = 0,
  navIndicatorInset: number = 0,
): number {
  const safeSys = Number.isFinite(systemBottomInset) && systemBottomInset > 0 ? systemBottomInset : 0;
  const safeNav = Number.isFinite(navIndicatorInset) && navIndicatorInset > 0 ? navIndicatorInset : 0;
  const safeFallback = Number.isFinite(bottomInset) && bottomInset > 0 ? bottomInset : 0;

  if (safeSys > 0) {
    return Math.round(safeSys + 10);
  }
  if (safeNav > 0) {
    return Math.max(16, Math.round(safeNav - 4));
  }
  if (safeFallback >= 38) {
    // Heuristic for callers passing only legacy `BOTTOM_INSET_KEY`: >= 38 vp indicates 3-button bar.
    return Math.round(safeFallback + 8);
  }
  if (safeFallback > 0) {
    return Math.max(16, Math.round(safeFallback - 4));
  }
  return 16;
}

/**
 * Safe `barBottomMargin` for `HdsTabs.barFloatingStyle` in `Index.ets` (fixes harmonyos#121).
 * On edge-to-edge full-screen windows (`setWindowLayoutFullScreen(true)`), `HdsTabs` positions
 * the floating bar relative to the bottom of the `HdsTabs` viewport and requires a `vp` length.
 * Returning `computeDockBottomOffset(...) - 4` (clamped >= 16 vp on gesture phones -> ~20 vp,
 * or `systemBottomInset + 10` on 3-button nav) keeps the floating Liquid Glass dock cleanly
 * above the gesture indicator pill without floating too high or colliding with it.
 */
export function computeHdsTabBarBottomMargin(
  bottomInset: number,
  systemBottomInset: number = 0,
  navIndicatorInset: number = 0,
): number {
  const safeSys = Number.isFinite(systemBottomInset) && systemBottomInset > 0 ? systemBottomInset : 0;
  if (safeSys > 0) {
    return Math.round(safeSys + 10);
  }
  const offset = computeDockBottomOffset(bottomInset, systemBottomInset, navIndicatorInset);
  return Math.max(16, offset - 4);
}

/** Bottom margin for the floating `RequestBar` positioned directly above the bottom dock. */
export function computeRequestBarBottomOffset(
  bottomInset: number,
  systemBottomInset: number = 0,
  navIndicatorInset: number = 0,
): number {
  return BOTTOM_DOCK_HEIGHT + computeHdsTabBarBottomMargin(bottomInset, systemBottomInset, navIndicatorInset) + 10;
}

/** Scrollable content bottom clearance so list items never hide under the dock or RequestBar. */
export function computeDockContentClearance(
  bottomInset: number,
  requestBarHeight: number = 0,
  systemBottomInset: number = 0,
  navIndicatorInset: number = 0,
): number {
  const extraReq = Number.isFinite(requestBarHeight) && requestBarHeight > 0 ? requestBarHeight : 0;
  return BOTTOM_DOCK_HEIGHT + computeHdsTabBarBottomMargin(bottomInset, systemBottomInset, navIndicatorInset) + 20 + extraReq;
}

@Component
export struct BottomNavDock {
  @StorageProp(BOTTOM_INSET_KEY) storedBottomInset: number = 0;
  @StorageProp(NAV_INDICATOR_INSET_KEY) navIndicatorInset: number = 0;
  @StorageProp(SYSTEM_BOTTOM_INSET_KEY) systemBottomInset: number = 0;
  @Prop currentTab: number = 0;
  @Prop expanded: boolean = true;
  @Prop showLabels: boolean = false;
  @Prop bottomInset: number = -1;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  onSelectTab: (index: number) => void = () => {};
  onExpandRequest: () => void = () => {};
  onCompose: () => void = () => {};

  private resolvedBottomOffset(): number {
    if (this.bottomInset >= 0) {
      return computeDockBottomOffset(this.bottomInset, this.systemBottomInset, this.navIndicatorInset);
    }
    return computeDockBottomOffset(this.storedBottomInset, this.systemBottomInset, this.navIndicatorInset);
  }

  private tabs(): BottomDockTabItem[] {
    return [
      { index: 0, icon: 'sessions', label: this.strings.tabSessions },
      { index: 1, icon: 'artifacts', label: this.strings.tabArtifacts },
      { index: 2, icon: 'routines', label: this.strings.tabRoutines },
      { index: 3, icon: 'usage', label: this.strings.tabUsage },
    ];
  }

  private activeTabItem(): BottomDockTabItem {
    const list = this.tabs();
    const clamped = Math.max(0, Math.min(list.length - 1, this.currentTab));
    return list[clamped];
  }

  private glassBorder(): string {
    return this.isDark ? '#2EFFFFFF' : this.palette.line;
  }

  private glassShadow(): ShadowOptions {
    return {
      radius: 18,
      color: this.isDark ? '#54000000' : '#1F000000',
      offsetY: 6,
    };
  }

  @Builder
  private TabSegment(tab: BottomDockTabItem) {
    Column({ space: this.showLabels ? 2 : 0 }) {
      YuyuIcon({
        icon: tab.icon,
        iconSize: this.showLabels ? 21 : 23,
        tint: this.currentTab === tab.index ? this.palette.ink : this.palette.ink3,
      });
      if (this.showLabels) {
        Text(tab.label)
          .fontSize(scaledFont(10, this.textSizeIndex))
          .fontWeight(this.currentTab === tab.index ? FontWeight.Medium : FontWeight.Regular)
          .fontColor(this.currentTab === tab.index ? this.palette.ink : this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }
    }
    .layoutWeight(1)
    .height(BOTTOM_DOCK_HEIGHT - 8)
    .borderRadius((BOTTOM_DOCK_HEIGHT - 8) / 2)
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
    // Selected segment retains a solid palette.card pill per docs/architecture.md#liquid-glass-material.
    .backgroundColor(this.currentTab === tab.index ? this.palette.card : Color.Transparent)
    .shadow(this.currentTab === tab.index
      ? { radius: 6, color: this.isDark ? '#30000000' : '#12000000', offsetY: 1 }
      : { radius: 0, color: '#00000000', offsetY: 0 })
    .accessibilityText(tab.label)
    .onClick((): void => {
      this.onSelectTab(tab.index);
    });
  }

  @Builder
  private FullTabCapsule() {
    Row({ space: 2 }) {
      ForEach(this.tabs(), (tab: BottomDockTabItem) => {
        this.TabSegment(tab);
      }, (tab: BottomDockTabItem): string => `dock-tab-${tab.index}-${this.currentTab === tab.index ? '1' : '0'}`);
    }
    .layoutWeight(1)
    .height(BOTTOM_DOCK_HEIGHT)
    .padding(4)
    .borderRadius(BOTTOM_DOCK_HEIGHT / 2)
    .clip(true)
    .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
      policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
      colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
      inactiveColor: this.palette.card,
    })
    .border({ width: 0.5, color: this.glassBorder() })
    .shadow(this.glassShadow())
    .alignItems(VerticalAlign.Center);
  }

  @Builder
  private CollapsedTabCircle() {
    Stack({ alignContent: Alignment.Center }) {
      YuyuIcon({
        icon: this.activeTabItem().icon,
        iconSize: 23,
        tint: this.palette.ink,
      });
    }
    .width(BOTTOM_DOCK_HEIGHT)
    .height(BOTTOM_DOCK_HEIGHT)
    .borderRadius(BOTTOM_DOCK_HEIGHT / 2)
    .clip(true)
    .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
      policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
      colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
      inactiveColor: this.palette.card,
    })
    .border({ width: 0.5, color: this.glassBorder() })
    .shadow(this.glassShadow())
    .accessibilityText(this.activeTabItem().label)
    .onClick((): void => {
      this.onExpandRequest();
    });
  }

  @Builder
  private ComposeCircle() {
    Stack({ alignContent: Alignment.Center }) {
      YuyuIcon({
        icon: 'edit',
        iconSize: 23,
        tint: this.palette.ink,
      });
    }
    .width(BOTTOM_DOCK_FAB_SIZE)
    .height(BOTTOM_DOCK_FAB_SIZE)
    .borderRadius(BOTTOM_DOCK_FAB_SIZE / 2)
    .clip(true)
    .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
      policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
      colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
      inactiveColor: this.palette.card,
    })
    .border({ width: 0.5, color: this.glassBorder() })
    .shadow(this.glassShadow())
    .accessibilityText(this.strings.newSession)
    .onClick((): void => {
      this.onCompose();
    });
  }

  build() {
    Row({ space: 10 }) {
      if (this.expanded) {
        this.FullTabCapsule();
      } else {
        this.CollapsedTabCircle();
        Blank();
      }
      this.ComposeCircle();
    }
    .width('100%')
    .constraintSize({ maxWidth: 440 })
    .padding({
      left: BOTTOM_DOCK_HORIZONTAL_MARGIN,
      right: BOTTOM_DOCK_HORIZONTAL_MARGIN,
      bottom: this.resolvedBottomOffset(),
    })
    .alignItems(VerticalAlign.Center)
    .hitTestBehavior(HitTestMode.Transparent)
    .animation({ duration: this.reduceMotion ? 0 : 220, curve: Curve.EaseOut });
  }
}
