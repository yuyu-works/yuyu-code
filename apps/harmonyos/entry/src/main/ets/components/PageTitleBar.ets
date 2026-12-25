// Shared pushed-page title bar using HDS adaptive Liquid Glass chrome on API 23+,
// with single-applied safe-area discipline (avoidLayoutSafeArea: false, enableComponentSafeArea: false)
// so status/navigation insets are never double-counted across phones, foldables, and tablets.

import {
  DividerShowType, HdsNavigation, HdsNavigationMenuContentOptions, HdsNavigationTitleMode,
  SystemMaterialParams, hdsMaterial,
} from '@kit.UIDesignKit';
import { backSteps } from '../state/BackSteps';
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
  @Prop title: string;
  @Prop subtitle: string = '';
  @Prop backLabel: string;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean;
  @Prop textStep: number;
  @Prop menu: HdsNavigationMenuContentOptions | undefined = undefined;
  @Prop @Watch('followArrow') showBackButton: boolean = true;
  @Prop leadingIcon: PageTitleLeadingKind = 'back';
  @Prop showDivider: boolean = false;
  /** Optional top safe-area inset when mounted outside an already top-padded root container. */
  @Prop topInset: number = 0;
  /** What is behind it, or '' for the ground of the app. */
  @Prop ground: string = '';
  onBack: () => void = () => {};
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
    this.step = this.showBackButton ? backSteps.open((): void => this.onBack()) : 0;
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

  private titleLeftMargin(): number {
    return this.showBackButton ? 60 : 16;
  }

  private titleRightMargin(): number {
    const count = this.trailingActionCount();
    if (count >= 3) return 156;
    if (count === 2) return 112;
    if (count === 1) return 64;
    return this.showBackButton ? 60 : 16;
  }

  build() {
    WithTheme({ colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT }) {
      Column() {
        Stack() {
          HdsNavigation() {}
            .width('100%')
            .height(PAGE_TITLE_BAR_HEIGHT)
            .mode(NavigationMode.Stack)
            .titleMode(HdsNavigationTitleMode.MINI)
            .hideBackButton(!this.showBackButton)
            .withTheme({ enableThemeColorMode: true })
            .titleBar({
              avoidLayoutSafeArea: false,
              enableComponentSafeArea: false,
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
                .fontSize(scaledFont(17, this.textStep))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .textAlign(this.trailingActionCount() >= 2 ? TextAlign.Start : TextAlign.Center)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
              if (this.subtitle.length > 0) {
                Text(this.subtitle)
                  .fontSize(scaledFont(12, this.textStep))
                  .fontColor(this.palette.ink3)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
              }
            }
            .width('100%')
            .alignItems(this.trailingActionCount() >= 2 ? HorizontalAlign.Start : HorizontalAlign.Center);
          }
          .width('100%')
          .padding({ left: this.titleLeftMargin(), right: this.titleRightMargin() })
          .hitTestBehavior(HitTestMode.None);
        }
        .width('100%');
      }
      .width('100%')
      .padding({ top: Math.max(0, this.topInset) })
      .backgroundColor(this.ground.length > 0 ? this.ground : this.palette.app)
      .border({ width: { bottom: this.showDivider ? 0.5 : 0 }, color: this.palette.line });
    }
  }
}
