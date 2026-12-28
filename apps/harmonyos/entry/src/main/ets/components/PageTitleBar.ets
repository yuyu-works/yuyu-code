// Shared pushed-page title bar using HDS adaptive Liquid Glass chrome on API 23+,
// with single-applied safe-area discipline (avoidLayoutSafeArea: false, enableComponentSafeArea: false)
// so status/navigation insets are never double-counted across phones, foldables, and tablets.

import { LengthMetrics } from '@kit.ArkUI';
import {
  DividerShowType, HdsNavigation, HdsNavigationMenuContentOptions, HdsNavigationTitleMode,
  SystemMaterialParams, hdsMaterial,
} from '@kit.UIDesignKit';
import { WINDOW_WIDTH_KEY } from '../entryability/EntryAbility';
import { backSteps } from '../state/BackSteps';
import { computePageTitleBarInsets, PageTitleBarInsets } from '../state/PageTitleBarLayout';
import type { ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';

export const GLASS_MATERIAL: SystemMaterialParams = {
  materialType: hdsMaterial.MaterialType.ADAPTIVE,
  materialLevel: hdsMaterial.MaterialLevel.ADAPTIVE,
};

/** The height of a page's title bar, so columns beside it can line their headers up with it. */
export const PAGE_TITLE_BAR_HEIGHT: number = 54;

export type PageTitleLeadingKind = 'back' | 'close' | 'sidebar';

@Component
export struct PageTitleBar {
  @StorageProp(WINDOW_WIDTH_KEY) windowWidthVp: number = 390;
  @Prop title: string;
  @Prop subtitle: string = '';
  @Prop backLabel: string;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean;
  @Prop textStep: number;
  @Prop menu: HdsNavigationMenuContentOptions | undefined = undefined;
  @Prop @Watch('followArrow') showBackButton: boolean = true;
  /** Disable when a docked sidebar mounts beside pushed detail routes so it never steals system Back. */
  @Prop @Watch('followArrow') registerSystemBack: boolean = true;
  @Prop leadingIcon: PageTitleLeadingKind = 'back';
  @Prop showDivider: boolean = false;
  /** Optional top safe-area inset when mounted outside an already top-padded root container. */
  @Prop topInset: number = 0;
  /** What is behind it, or '' for the ground of the app. */
  @Prop ground: string = '';
  onBack: () => void = () => {};
  @State private barWidth: number = 0;
  private step: number = 0;

  aboutToAppear(): void {
    this.followArrow();
  }

  aboutToDisappear(): void {
    backSteps.close(this.step);
  }

  /** While there is an arrow, the system's back does what a tap on it does. */
  followArrow(): void {
    backSteps.close(this.step);
    this.step = (this.showBackButton && this.registerSystemBack)
      ? backSteps.open((): void => this.onBack())
      : 0;
  }

  private resolvedBackSymbol(): Resource {
    if (this.leadingIcon === 'close') {
      return $r('sys.symbol.xmark');
    }
    if (this.leadingIcon === 'sidebar') {
      return $r('sys.symbol.rectangle_split_2x1');
    }
    return $r('sys.symbol.chevron_backward');
  }

  private trailingActionCount(): number {
    const items = this.menu?.value;
    return Array.isArray(items) ? items.length : 0;
  }

  private titleInsets(): PageTitleBarInsets {
    const width = this.barWidth > 0 ? this.barWidth : this.windowWidthVp;
    return computePageTitleBarInsets(width, this.showBackButton, this.trailingActionCount());
  }

  build() {
    WithTheme({ colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT }) {
      Column() {
        Stack() {
          HdsNavigation()
            .width('100%')
            .height(PAGE_TITLE_BAR_HEIGHT)
            .mode(NavigationMode.Stack)
            .titleMode(HdsNavigationTitleMode.MINI)
            .hideBackButton(!this.showBackButton)
            .withTheme({ enableThemeColorMode: true })
            .titleBar({
              avoidLayoutSafeArea: false,
              enableComponentSafeArea: false,
              padding: {
                start: LengthMetrics.vp(this.titleInsets().edge),
                end: LengthMetrics.vp(this.titleInsets().edge),
              },
              content: {
                backIcon: this.showBackButton
                  ? { icon: this.resolvedBackSymbol(), label: this.backLabel, action: () => this.onBack() }
                  : undefined,
                menu: this.menu,
                divider: { showType: this.showDivider ? DividerShowType.ON : DividerShowType.OFF },
              },
              style: { systemMaterialEffect: GLASS_MATERIAL },
            });
          // Keep the app's text-size preference and leave both native glass buttons reachable.
          Row() {
            Column() {
              Text(this.title)
                .width('100%')
                .fontSize(scaledFont(17, this.textStep))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .textAlign(this.titleInsets().leftAligned ? TextAlign.Start : TextAlign.Center)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
              if (this.subtitle.length > 0) {
                Text(this.subtitle)
                  .width('100%')
                  .fontSize(scaledFont(12, this.textStep))
                  .fontColor(this.palette.ink3)
                  .textAlign(this.titleInsets().leftAligned ? TextAlign.Start : TextAlign.Center)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
              }
            }
            .width('100%')
            .alignItems(this.titleInsets().leftAligned ? HorizontalAlign.Start : HorizontalAlign.Center);
          }
          .width('100%')
          .padding({ left: this.titleInsets().left, right: this.titleInsets().right })
          .hitTestBehavior(HitTestMode.None);
        }
        .width('100%');
      }
      .width('100%')
      .padding({ top: Math.max(0, this.topInset) })
      .backgroundColor(this.ground.length > 0 ? this.ground : this.palette.app)
      .border({ width: { bottom: this.showDivider ? 0.5 : 0 }, color: this.palette.line })
      .onAreaChange((_oldArea: Area, newArea: Area): void => {
        if (typeof newArea.width === 'number' && newArea.width > 0) {
          this.barWidth = newArea.width;
        }
      });
    }
  }
}
