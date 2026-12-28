import { manifestOfInstalledTheme, resolveThemeLocalizedText, visibleMobileThemeOptions } from '@yuyu/kit';
import type { InstalledTheme } from '@yuyu/kit';
import { ThemeOptionsCard } from '../../components/MarketplaceThemesView';
import { YuyuIcon } from '../../components/YuyuIcon';
import { backSteps } from '../../state/BackSteps';
import { THEME_REVISION_KEY, themeStore } from '../../state/ThemeStore';
import type { ThemePalette } from '../../theme/Palette';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';

@Component
export struct YuyuThemeAdjustment {
  @Prop language: AppLanguage = 'en';
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @StorageProp(THEME_REVISION_KEY) @Watch('themeChanged') revision: number = 0;
  guard: () => () => boolean = () => (): boolean => false;
  @State private adjusting: boolean = false;
  @State private expired: boolean = false;
  @State private theme: InstalledTheme | null = null;
  private valid: () => boolean = (): boolean => false;

  private labels(): string {
    if (this.revision < 0) return '';
    const manifest = manifestOfInstalledTheme(themeStore.activeTheme());
    return visibleMobileThemeOptions(manifest?.options).map(option =>
      resolveThemeLocalizedText(option.label, this.language)).join(this.language === 'zh-CN' ? '、' : ', ');
  }

  private adjust(): void {
    const theme = themeStore.activeTheme();
    const current = this.guard();
    if (!theme || !current() || !this.labels()) return;
    const valid = (): boolean => {
      if (!this.adjusting || this.valid !== valid) return false;
      if (!current() || themeStore.activeTheme() !== theme) this.expired = true;
      return !this.expired;
    };
    this.valid = valid;
    this.expired = false;
    this.theme = theme;
    this.adjusting = true;
  }

  private themeChanged(): void {
    if (this.adjusting && !this.valid()) this.close();
  }

  private close(): void {
    this.adjusting = false;
    this.theme = null;
    this.valid = (): boolean => false;
  }

  aboutToDisappear(): void {
    this.close();
  }

  @Builder
  private Options() {
    if (this.theme !== null) {
      Scroll() {
        Column({ space: 16 }) {
          Text((this.language === 'zh-CN' ? '调整' : 'Adjust ') + (this.theme?.name ?? ''))
            .fontSize(scaledFont(18, this.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink)
            .width('100%').padding({ right: 40 })
          if (this.expired) {
            Text(this.language === 'zh-CN' ? '本次调整已失效，请关闭后重新打开。' :
              'This edit expired. Close and reopen the theme settings.')
              .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.dangerStrong)
          } else {
            ThemeOptionsCard({
              theme: this.theme, palette: this.palette, isDark: this.isDark, lang: this.language,
              textSizeIndex: this.textSizeIndex, canEdit: this.valid,
            })
          }
        }.width('100%').padding({ left: 16, right: 16, top: 18, bottom: 36 })
      }.align(Alignment.Top).width('100%')
    }
  }

  build() {
    if (this.labels().length > 0) {
      Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 46 })
      Row({ space: 12 }) {
        YuyuIcon({ icon: 'sliders', iconSize: 20, tint: this.palette.iconInk })
        Column({ space: 4 }) {
          Text(this.language === 'zh-CN' ? '调整当前主题' : 'Adjust this theme')
            .fontSize(scaledFont(16, this.textSizeIndex)).fontColor(this.palette.ink)
          Text(this.labels()).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink2)
        }.alignItems(HorizontalAlign.Start).layoutWeight(1)
        YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.faint })
      }
      .width('100%').padding(14)
      .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
      .onClick((): void => this.adjust())
      .bindSheet($$this.adjusting, this.Options, {
        detents: [SheetSize.MEDIUM, SheetSize.LARGE], showClose: true, backgroundColor: this.palette.desk,
        onWillAppear: (): void => backSteps.notifyCover(), onDisappear: (): void => this.close(),
      })
    }
  }
}
