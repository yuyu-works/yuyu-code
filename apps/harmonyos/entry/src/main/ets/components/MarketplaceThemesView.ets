// Marketplace Themes UI building blocks for HarmonyOS NEXT:
// - ThemeSwatchPreview: verified preview image, single-mode swatch, or Light/Dark split swatch
// - ThemeBrokenRecoveryBanner: protected built-in palette recovery banner when a theme fails
// - ThemeDiscoverCard: Discover > Themes row rendered purely from MarketThemeSummary
// - ThemeListingDetailSection: Listing detail Light/Dark preview, parts, amber contrast warning
// - InstalledThemesSection: Installed > Themes management (built-in Kettu, Marketplace updates,
//   plugin-provided themes with plugin link, .json/.zip import, conflict replace, offline cache).

import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { fileIo } from '@kit.CoreFileKit';
import {
  encodeBase64,
  formatCompactInstalls,
  formatDiscoverPublisherName,
  formatThemeLoadFailure,
  ignoredDesktopPartsOfTheme,
  isVerifiedDiscoverItem,
  KETTU_THEME_BUILTIN_ID,
  KETTU_THEME_MAX_BYTES,
  manifestOfInstalledTheme,
  marketThemePinnedMode,
  marketThemeTotalContrastIssues,
  resolveDiscoverTrustSignal,
  resolveMarketplaceLocalizedText,
  resolveThemeLocalizedText,
  resolveThemeOptionSwatch,
  THEME_PACKAGE_MAX_BYTES,
  themeOptionIsDesktopOnly,
  themePinnedMode,
  visibleMobileThemeOptions,
} from '@yuyu/kit';
import type {
  FailedPluginTheme,
  FailedThemeEntry,
  InstalledTheme,
  MarketplaceDiscoverItem,
  MarketThemePart,
  MarketThemeSummary,
  ThemeChoiceOption,
  ThemeMode,
  ThemeOption,
  ThemeOptionChoice,
  ThemeOptionValues,
  ThemeRangeOption,
  ThemeToggleOption,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { attachmentName, pickAttachments } from '../state/AttachmentPicker';
import { formatBytes } from '../state/DeviceCache';
import {
  BrokenThemeNotice,
  THEME_BROKEN_NAME_KEY,
  THEME_PINNED_MODE_KEY,
  THEME_REVISION_KEY,
  THEME_SELECTED_ID_KEY,
  themeStore,
} from '../state/ThemeStore';
import {
  DARK_PALETTE,
  kettuThemePreview,
  resolveInstalledThemePreview,
  resolveMarketThemePreview,
  resolveProtectedPalette,
  ThemePalette,
  ThemePreviewColors,
} from '../theme/Palette';
import { formatThemeInstallError } from '../state/ThemesProtocol';
import {
  MarketplaceStrings,
  marketplaceStrings,
  marketThemePartLabel,
} from '../theme/MarketplaceStrings';
import { providersThemesStrings } from '../theme/ProvidersThemesStrings';
import { rpcFailureWords } from '../yuyu/YuyuServerCopy';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { VerifiedBadge } from './MarketplaceTiles';
import { TurnDots } from './TurnDots';

/** Compact preview swatch: verified listing image, single-mode card, or Light/Dark split card. */
@Component
export struct ThemeSwatchPreview {
  @Prop light: ThemePreviewColors = kettuThemePreview(false);
  @Prop dark: ThemePreviewColors = kettuThemePreview(true);
  @Prop pinnedMode: string = '';
  @Prop imageDataUrl: string = '';
  @Prop swatchWidth: number = 56;
  @Prop swatchHeight: number = 42;
  @Prop cornerRadius: number = 11;
  @Prop frameColor: string = '#2E3138';
  @Prop active: boolean = false;
  @Prop activeColor: string = '#2A78D6';

  @Builder
  private HalfSwatch(colors: ThemePreviewColors, fullWidth: boolean) {
    Column({ space: 3 }) {
      Row({ space: 3 }) {
        Column()
          .width(fullWidth ? 16 : 9)
          .height(3.5)
          .borderRadius(2)
          .backgroundColor(colors.ink);
        Column()
          .width(5)
          .height(5)
          .borderRadius(2.5)
          .backgroundColor(colors.accent);
      }
      .width('100%')
      .justifyContent(FlexAlign.SpaceBetween)
      .alignItems(VerticalAlign.Center);

      Column({ space: 2.5 }) {
        Column()
          .width('82%')
          .height(3)
          .borderRadius(1.5)
          .backgroundColor(colors.ink)
          .opacity(0.65);
        Column()
          .width('56%')
          .height(3)
          .borderRadius(1.5)
          .backgroundColor(colors.fox);
      }
      .width('100%')
      .padding(3.5)
      .borderRadius(4)
      .backgroundColor(colors.card)
      .border({ width: 0.5, color: colors.line })
      .alignItems(HorizontalAlign.Start);
    }
    .width(fullWidth ? '100%' : '50%')
    .height('100%')
    .padding(4)
    .justifyContent(FlexAlign.SpaceBetween)
    .backgroundColor(colors.app);
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (this.imageDataUrl.startsWith('data:image/')) {
        Image(this.imageDataUrl)
          .width(this.swatchWidth)
          .height(this.swatchHeight)
          .objectFit(ImageFit.Cover)
          .autoResize(true)
          .interpolation(ImageInterpolation.Medium);
      } else if (this.pinnedMode === 'light') {
        this.HalfSwatch(this.light, true);
      } else if (this.pinnedMode === 'dark') {
        this.HalfSwatch(this.dark, true);
      } else {
        Row({ space: 0 }) {
          this.HalfSwatch(this.light, false);
          this.HalfSwatch(this.dark, false);
        }
        .width('100%')
        .height('100%');
      }
    }
    .width(this.swatchWidth)
    .height(this.swatchHeight)
    .borderRadius(this.cornerRadius)
    .clip(true)
    .border({
      width: this.active ? 2 : 0.5,
      color: this.active ? this.activeColor : this.frameColor,
    });
  }
}

/** Protected recovery banner shown whenever the selected custom theme failed to load. */
@Component
export struct ThemeBrokenRecoveryBanner {
  @Prop notice: BrokenThemeNotice;
  @Prop isDark: boolean = false;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop reinstalling: boolean = false;
  onUseKettu: () => void = () => {};
  onReinstall?: () => void;

  private ms(): MarketplaceStrings {
    return marketplaceStrings(this.lang);
  }

  private safePalette(): ThemePalette {
    // Always render recovery controls with the built-in Kettu palette.
    return resolveProtectedPalette(this.isDark);
  }

  build() {
    Column({ space: 10 }) {
      Row({ space: 10 }) {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'alert', iconSize: 16, tint: this.safePalette().warning });
        }
        .width(30)
        .height(30)
        .borderRadius(15)
        .backgroundColor(this.safePalette().warningTint);

        Column({ space: 3 }) {
          Text(this.ms().themeBrokenBannerTitle.replace('{name}', this.notice.name))
            .fontSize(scaledFont(14.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.safePalette().ink);
          Text(this.notice.reason.length > 0 ? this.notice.reason : this.ms().themeBrokenBannerBody)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.safePalette().ink2)
            .lineHeight(18);
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);
      }
      .width('100%')
      .alignItems(VerticalAlign.Top);

      Row({ space: 8 }) {
        Button(this.ms().themeActionUseKettu)
          .type(ButtonType.Capsule)
          .height(32)
          .padding({ left: 14, right: 14 })
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.safePalette().onFill)
          .backgroundColor(this.safePalette().control)
          .onClick((): void => this.onUseKettu());

        if (this.notice.marketplace !== undefined && this.onReinstall !== undefined) {
          Button(this.reinstalling ? this.ms().actionInstalling : this.ms().themeActionReinstall)
            .type(ButtonType.Capsule)
            .height(32)
            .padding({ left: 14, right: 14 })
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.safePalette().ink)
            .backgroundColor(this.safePalette().subtle)
            .enabled(!this.reinstalling)
            .onClick((): void => {
              if (this.onReinstall !== undefined) this.onReinstall();
            });
        }
      }
      .width('100%');
    }
    .width('100%')
    .padding(14)
    .borderRadius(18)
    .backgroundColor(this.safePalette().card)
    .border({ width: 1, color: this.safePalette().warning });
  }
}

/** Discover > Themes row rendered purely from MarketThemeSummary (no package download). */
@Component
export struct ThemeDiscoverCard {
  @Prop item: MarketplaceDiscoverItem;
  @Prop installedThemeId: string = '';
  @Prop activeThemeId: string = KETTU_THEME_BUILTIN_ID;
  @Prop updateAvailable: boolean = false;
  @Prop busy: boolean = false;
  @Prop palette: ThemePalette = DARK_PALETTE;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onTap: () => void = () => {};
  onAction: () => void = () => {};

  private ms(): MarketplaceStrings {
    return marketplaceStrings(this.lang);
  }

  private summary(): MarketThemeSummary | null {
    return this.item.themeSummary ?? null;
  }

  private pinnedMode(): ThemeMode | null {
    return marketThemePinnedMode(this.summary());
  }

  private contrastIssues(): number {
    return marketThemeTotalContrastIssues(this.summary());
  }

  private visibleParts(): MarketThemePart[] {
    const parts = this.summary()?.parts ?? [];
    return parts.slice(0, 4);
  }

  private isInstalled(): boolean {
    return this.installedThemeId.length > 0 || this.item.installed;
  }

  private isActive(): boolean {
    return this.installedThemeId.length > 0 && this.installedThemeId === this.activeThemeId;
  }

  private actionLabel(): string {
    const ms = this.ms();
    if (this.busy) return ms.actionInstalling;
    if (this.updateAvailable) return ms.themeActionUpdate;
    if (this.isActive()) return ms.themeActionActive;
    if (this.isInstalled()) return ms.themeActionUse;
    return ms.actionInstall;
  }

  build() {
    Row({ space: 12 }) {
      ThemeSwatchPreview({
        light: resolveMarketThemePreview(this.summary(), false),
        dark: resolveMarketThemePreview(this.summary(), true),
        pinnedMode: this.pinnedMode() ?? '',
        imageDataUrl: this.item.themeImageDataUrl ?? '',
        swatchWidth: 60,
        swatchHeight: 46,
        cornerRadius: 12,
        frameColor: this.palette.line,
        active: this.isActive(),
        activeColor: this.palette.control,
      });

      Column({ space: 4 }) {
        Row({ space: 6 }) {
          Text(resolveMarketplaceLocalizedText(this.item.name, this.item.description, this.item.locales, this.lang).title)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);

          if (this.pinnedMode() !== null) {
            Text(this.pinnedMode() === 'light' ? this.ms().themeLightOnly : this.ms().themeDarkOnly)
              .fontSize(scaledFont(10.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink2)
              .padding({ left: 6, right: 6, top: 2, bottom: 2 })
              .borderRadius(8)
              .backgroundColor(this.palette.subtle);
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        if (resolveMarketplaceLocalizedText(this.item.name, this.item.description, this.item.locales, this.lang).description.length > 0) {
          Text(resolveMarketplaceLocalizedText(this.item.name, this.item.description, this.item.locales, this.lang).description)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.palette.ink2)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }

        // Publisher + verified + installs
        Row({ space: 4 }) {
          if (formatDiscoverPublisherName(this.item).length > 0) {
            Text(formatDiscoverPublisherName(this.item))
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .constraintSize({ maxWidth: '52%' })
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          if (isVerifiedDiscoverItem(this.item)) {
            VerifiedBadge({ badgeSize: 12, palette: this.palette });
          }
          if (resolveDiscoverTrustSignal(this.item).kind === 'installs' && this.item.installs !== null) {
            Text(`\u00B7 ${formatCompactInstalls(this.item.installs, this.lang)}`)
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(1);
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        // Included parts pills + custom CSS / amber contrast warning
        if (this.visibleParts().length > 0 || this.contrastIssues() > 0 || this.summary()?.css === true) {
          Flex({ wrap: FlexWrap.Wrap }) {
            ForEach(this.visibleParts(), (part: MarketThemePart) => {
              Text(marketThemePartLabel(part, this.ms()))
                .fontSize(scaledFont(10.5, this.textSizeIndex))
                .fontColor(this.palette.ink2)
                .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                .borderRadius(7)
                .backgroundColor(this.palette.subtle)
                .margin({ right: 4, top: 2 });
            }, (part: MarketThemePart): string => `part-${this.item.id}-${part}`);

            if (this.contrastIssues() > 0) {
              // Amber contrast warning only (never red).
              Row({ space: 3 }) {
                YuyuIcon({ icon: 'alert', iconSize: 10, tint: this.palette.warning });
                Text(this.contrastIssues() === 1
                  ? this.ms().themeContrastWarningOne
                  : this.ms().themeContrastWarningMany.replace('{n}', String(this.contrastIssues())))
                  .fontSize(scaledFont(10.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.warning);
              }
              .padding({ left: 6, right: 6, top: 2, bottom: 2 })
              .borderRadius(7)
              .backgroundColor(this.palette.warningTint)
              .margin({ right: 4, top: 2 })
              .alignItems(VerticalAlign.Center);
            }
          }
          .width('100%');
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);

      Button(this.actionLabel())
        .type(ButtonType.Capsule)
        .height(30)
        .padding({ left: 12, right: 12 })
        .fontSize(scaledFont(12.5, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.isActive()
          ? this.palette.ink2
          : (this.updateAvailable || !this.isInstalled() ? this.palette.control : this.palette.onFill))
        .backgroundColor(this.isActive()
          ? this.palette.subtle
          : (this.updateAvailable || !this.isInstalled() ? this.palette.controlTint : this.palette.control))
        .enabled(!this.busy && !this.isActive())
        .onClick((): void => this.onAction());
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 12, bottom: 12 })
    .alignItems(VerticalAlign.Center)
    .onClick((): void => this.onTap());
  }
}

/** Rich theme preview & metadata section embedded on MarketplaceItemPage when kind === 'theme'. */
@Component
export struct ThemeListingDetailSection {
  @Prop summary: MarketThemeSummary;
  @Prop themeImageDataUrl: string = '';
  @Prop palette: ThemePalette = DARK_PALETTE;
  @Prop isDark: boolean = false;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @State private previewDark: boolean = false;

  aboutToAppear(): void {
    const pinned = marketThemePinnedMode(this.summary);
    if (pinned === 'light') this.previewDark = false;
    else if (pinned === 'dark') this.previewDark = true;
    else this.previewDark = this.isDark;
  }

  private ms(): MarketplaceStrings {
    return marketplaceStrings(this.lang);
  }

  private pinnedMode(): ThemeMode | null {
    return marketThemePinnedMode(this.summary);
  }

  private activePreviewColors(): ThemePreviewColors {
    return resolveMarketThemePreview(this.summary, this.previewDark);
  }

  private contrastIssues(): number {
    return marketThemeTotalContrastIssues(this.summary);
  }

  build() {
    Column({ space: 14 }) {
      // 1. Preview header + Light/Dark toggle or single-mode badge
      Column({ space: 8 }) {
        Row() {
          Text(this.ms().themePreviewSection)
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3)
            .layoutWeight(1);

          if (this.pinnedMode() !== null) {
            Text(this.pinnedMode() === 'light' ? this.ms().themeLightOnly : this.ms().themeDarkOnly)
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink2)
              .padding({ left: 9, right: 9, top: 3, bottom: 3 })
              .borderRadius(10)
              .backgroundColor(this.palette.subtle);
          } else {
            Row({ space: 4 }) {
              Button(this.ms().themeLightPreview)
                .type(ButtonType.Capsule)
                .height(26)
                .padding({ left: 10, right: 10 })
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(!this.previewDark ? this.palette.onFill : this.palette.ink2)
                .backgroundColor(!this.previewDark ? this.palette.control : this.palette.subtle)
                .onClick((): void => { this.previewDark = false; });

              Button(this.ms().themeDarkPreview)
                .type(ButtonType.Capsule)
                .height(26)
                .padding({ left: 10, right: 10 })
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.previewDark ? this.palette.onFill : this.palette.ink2)
                .backgroundColor(this.previewDark ? this.palette.control : this.palette.subtle)
                .onClick((): void => { this.previewDark = true; });
            }
          }
        }
        .width('100%')
        .padding({ left: 4, right: 2 })
        .alignItems(VerticalAlign.Center);

        Column({ space: 12 }) {
          if (this.themeImageDataUrl.startsWith('data:image/')) {
            Image(this.themeImageDataUrl)
              .width('100%')
              .height(170)
              .borderRadius(14)
              .objectFit(ImageFit.Cover)
              .autoResize(true)
              .interpolation(ImageInterpolation.Medium);
          }

          // Interactive live token preview surface
          Column({ space: 10 }) {
            Row({ space: 8 }) {
              Column()
                .width(10)
                .height(10)
                .borderRadius(5)
                .backgroundColor(this.activePreviewColors().fox);
              Column()
                .width(96)
                .height(8)
                .borderRadius(4)
                .backgroundColor(this.activePreviewColors().ink);
              Blank();
              Column()
                .width(42)
                .height(18)
                .borderRadius(9)
                .backgroundColor(this.activePreviewColors().accent);
            }
            .width('100%')
            .alignItems(VerticalAlign.Center);

            // Simulated user bubble + assistant card
            Row() {
              Blank();
              Column({ space: 4 }) {
                Column()
                  .width(120)
                  .height(6)
                  .borderRadius(3)
                  .backgroundColor(this.activePreviewColors().ink)
                  .opacity(0.8);
              }
              .padding({ left: 10, right: 10, top: 8, bottom: 8 })
              .borderRadius(14)
              .backgroundColor(this.activePreviewColors().subtle);
            }
            .width('100%');

            Column({ space: 6 }) {
              Column()
                .width('86%')
                .height(6)
                .borderRadius(3)
                .backgroundColor(this.activePreviewColors().ink)
                .opacity(0.75);
              Column()
                .width('64%')
                .height(6)
                .borderRadius(3)
                .backgroundColor(this.activePreviewColors().ink2);
            }
            .width('100%')
            .padding(12)
            .borderRadius(12)
            .backgroundColor(this.activePreviewColors().card)
            .border({ width: 0.75, color: this.activePreviewColors().line })
            .alignItems(HorizontalAlign.Start);

            // Swatch strip of the key preview colors
            Row({ space: 8 }) {
              ForEach([
                this.activePreviewColors().app,
                this.activePreviewColors().subtle,
                this.activePreviewColors().card,
                this.activePreviewColors().ink,
                this.activePreviewColors().accent,
                this.activePreviewColors().fox,
              ], (hex: string, idx: number) => {
                Column()
                  .width(20)
                  .height(20)
                  .borderRadius(10)
                  .backgroundColor(hex)
                  .border({ width: 0.75, color: this.activePreviewColors().line });
              }, (hex: string, idx: number): string => `swatch-${idx}-${hex}`);
            }
            .width('100%');
          }
          .width('100%')
          .padding(14)
          .borderRadius(14)
          .backgroundColor(this.activePreviewColors().app)
          .border({ width: 0.75, color: this.activePreviewColors().line });
        }
        .width('100%')
        .padding(12)
        .borderRadius(20)
        .backgroundColor(this.palette.card);
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);

      // 2. Included parts + desktop-only custom CSS note
      if (this.summary.parts.length > 0 || this.summary.css) {
        Column({ space: 6 }) {
          Text(this.ms().themeIncludesSection)
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3)
            .padding({ left: 4 });

          Column({ space: 10 }) {
            if (this.summary.parts.length > 0) {
              Flex({ wrap: FlexWrap.Wrap }) {
                ForEach(this.summary.parts, (part: MarketThemePart) => {
                  Text(marketThemePartLabel(part, this.ms()))
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .padding({ left: 10, right: 10, top: 5, bottom: 5 })
                    .borderRadius(10)
                    .backgroundColor(this.palette.subtle)
                    .margin({ right: 6, bottom: 6 });
                }, (part: MarketThemePart): string => `detail-part-${part}`);
              }
              .width('100%');
            }

            if (this.summary.css) {
              Row({ space: 8 }) {
                YuyuIcon({ icon: 'info', iconSize: 14, tint: this.palette.ink3 });
                Text(this.ms().themeCustomCssNote)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .layoutWeight(1);
              }
              .width('100%')
              .alignItems(VerticalAlign.Center);
            }
          }
          .width('100%')
          .padding(14)
          .borderRadius(20)
          .backgroundColor(this.palette.card)
          .alignItems(HorizontalAlign.Start);
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }

      // 3. Amber contrast warning (never red, never blocks install)
      if (this.contrastIssues() > 0) {
        Row({ space: 10 }) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'alert', iconSize: 16, tint: this.palette.warning });
          }
          .width(30)
          .height(30)
          .borderRadius(15)
          .backgroundColor(this.palette.warningTint);

          Column({ space: 3 }) {
            Text(this.contrastIssues() === 1
              ? this.ms().themeContrastWarningOne
              : this.ms().themeContrastWarningMany.replace('{n}', String(this.contrastIssues())))
              .fontSize(scaledFont(14, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.warning);
            Text(this.ms().themeContrastDetailNote)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.ink2)
              .lineHeight(18);
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);
        }
        .width('100%')
        .padding(14)
        .borderRadius(18)
        .backgroundColor(this.palette.card)
        .border({ width: 0.75, color: this.palette.warning })
        .alignItems(VerticalAlign.Top);
      }
    }
    .width('100%');
  }
}

function formatRangeOptionValue(opt: ThemeRangeOption, value: number): string {
  const unit = opt.unit ?? '';
  let displayNum = value;
  if (unit === '%' && opt.max <= 1 && opt.min >= 0) {
    displayNum = Math.round(value * 100);
  }
  const rounded = Math.abs(displayNum - Math.round(displayNum)) < 0.001
    ? String(Math.round(displayNum))
    : displayNum.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  return unit.length > 0 ? `${rounded}${unit}` : rounded;
}

function sliderStepForRange(opt: ThemeRangeOption): number {
  if (opt.step !== undefined && opt.step > 0) return opt.step;
  const span = opt.max - opt.min;
  if (span <= 2) return 0.05;
  if (span <= 10) return 0.5;
  return 1;
}

/**
 * Renders declarative Format 2 theme options (`choice`, `toggle`, `range`) for an installed theme.
 * Desktop-only options are filtered out automatically, and the entire section stays hidden when
 * no mobile-visible options are declared.
 */
@Component
export struct ThemeOptionsCard {
  @StorageLink(THEME_REVISION_KEY) themeRev: number = 0;

  @Prop theme: InstalledTheme;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onChanged?: () => void;
  canEdit?: () => boolean;

  private ms(): MarketplaceStrings {
    return marketplaceStrings(this.lang);
  }

  private visibleOptions(): ThemeOption[] {
    const _rev = this.themeRev;
    void _rev;
    const manifest = manifestOfInstalledTheme(this.theme);
    return visibleMobileThemeOptions(manifest?.options);
  }

  private hasHiddenDesktopOptions(): boolean {
    const manifest = manifestOfInstalledTheme(this.theme);
    const all = manifest?.options;
    if (all === undefined || all.length === 0) return false;
    for (let i = 0; i < all.length; i++) {
      if (themeOptionIsDesktopOnly(all[i])) return true;
    }
    return false;
  }

  private resolvedValues(): ThemeOptionValues {
    const _rev = this.themeRev;
    void _rev;
    return themeStore.resolvedOptionValuesFor(this.theme);
  }

  private hasCustomOverrides(): boolean {
    const _rev = this.themeRev;
    void _rev;
    const stored = themeStore.optionValuesFor(this.theme.id);
    const manifest = manifestOfInstalledTheme(this.theme);
    const opts = manifest?.options;
    if (opts === undefined) return false;
    for (let i = 0; i < opts.length; i++) {
      const opt = opts[i];
      if (themeOptionIsDesktopOnly(opt)) continue;
      const val = stored[opt.id];
      if (val !== undefined && val !== opt.default) return true;
    }
    return false;
  }

  private boolValueOf(opt: ThemeToggleOption): boolean {
    const val = this.resolvedValues()[opt.id];
    return typeof val === 'boolean' ? val : opt.default;
  }

  private choiceValueOf(opt: ThemeChoiceOption): string {
    const val = this.resolvedValues()[opt.id];
    return typeof val === 'string' ? val : opt.default;
  }

  private numberValueOf(opt: ThemeRangeOption): number {
    const val = this.resolvedValues()[opt.id];
    return typeof val === 'number' && Number.isFinite(val) ? val : opt.default;
  }

  private updateOption(optionId: string, value: string | boolean | number): void {
    if (this.canEdit && !this.canEdit()) return;
    themeStore.setThemeOption(this.theme.id, optionId, value);
    if (this.onChanged !== undefined) this.onChanged();
  }

  @Builder
  private ChoiceOptionRow(opt: ThemeChoiceOption) {
    Column({ space: 8 }) {
      Column({ space: 2 }) {
        Text(resolveThemeLocalizedText(opt.label, this.lang))
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink);
        if (opt.description !== undefined && resolveThemeLocalizedText(opt.description, this.lang).length > 0) {
          Text(resolveThemeLocalizedText(opt.description, this.lang))
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .lineHeight(17);
        }
      }
      .alignItems(HorizontalAlign.Start)
      .width('100%');

      Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center }) {
        ForEach(opt.choices, (choice: ThemeOptionChoice) => {
          Row({ space: 6 }) {
            if (resolveThemeOptionSwatch(choice.swatch, this.isDark) !== null) {
              Column()
                .width(12)
                .height(12)
                .borderRadius(6)
                .backgroundColor(resolveThemeOptionSwatch(choice.swatch, this.isDark)!)
                .border({ width: 0.5, color: this.palette.line });
            }
            Text(resolveThemeLocalizedText(choice.label, this.lang))
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontWeight(this.choiceValueOf(opt) === choice.value ? FontWeight.Medium : FontWeight.Regular)
              .fontColor(this.choiceValueOf(opt) === choice.value ? this.palette.control : this.palette.ink);
          }
          .padding({ left: 10, right: 11, top: 6, bottom: 6 })
          .margin({ right: 8, bottom: 8 })
          .borderRadius(999)
          .backgroundColor(this.choiceValueOf(opt) === choice.value ? this.palette.controlTint : this.palette.subtle)
          .border({
            width: this.choiceValueOf(opt) === choice.value ? 1.5 : 0.5,
            color: this.choiceValueOf(opt) === choice.value ? this.palette.control : this.palette.line,
          })
          .alignItems(VerticalAlign.Center)
          .onClick((): void => this.updateOption(opt.id, choice.value));
        }, (choice: ThemeOptionChoice): string => `opt-${opt.id}-${choice.value}-${this.choiceValueOf(opt) === choice.value ? '1' : '0'}-${this.isDark ? 'd' : 'l'}`);
      }
      .width('100%');
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private ToggleOptionRow(opt: ThemeToggleOption) {
    Row({ space: 12 }) {
      Column({ space: 2 }) {
        Text(resolveThemeLocalizedText(opt.label, this.lang))
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink);
        if (opt.description !== undefined && resolveThemeLocalizedText(opt.description, this.lang).length > 0) {
          Text(resolveThemeLocalizedText(opt.description, this.lang))
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .lineHeight(17);
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);

      Toggle({
        type: ToggleType.Switch,
        isOn: this.boolValueOf(opt),
      })
        .selectedColor(this.palette.switchOn)
        .onChange((isOn: boolean): void => this.updateOption(opt.id, isOn));
    }
    .width('100%')
    .alignItems(VerticalAlign.Center);
  }

  @Builder
  private RangeOptionRow(opt: ThemeRangeOption) {
    Column({ space: 4 }) {
      Row({ space: 8 }) {
        Text(resolveThemeLocalizedText(opt.label, this.lang))
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
        Text(formatRangeOptionValue(opt, this.numberValueOf(opt)))
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.ink2);
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      if (opt.description !== undefined && resolveThemeLocalizedText(opt.description, this.lang).length > 0) {
        Text(resolveThemeLocalizedText(opt.description, this.lang))
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .lineHeight(17)
          .width('100%');
      }

      Slider({
        value: this.numberValueOf(opt),
        min: opt.min,
        max: opt.max,
        step: sliderStepForRange(opt),
        style: SliderStyle.OutSet,
      })
        .width('100%')
        .selectedColor(this.palette.switchOn)
        .trackColor(this.palette.line)
        .blockColor('#FFFFFF')
        .onChange((val: number, mode: SliderChangeMode): void => {
          if (mode === SliderChangeMode.Moving || mode === SliderChangeMode.End || mode === SliderChangeMode.Click) {
            this.updateOption(opt.id, val);
          }
        });
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  build() {
    if (this.visibleOptions().length > 0) {
      Column({ space: 8 }) {
        Row({ space: 8 }) {
          Text(this.ms().themeOptionsSection)
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3)
            .layoutWeight(1);
          if (this.hasCustomOverrides()) {
            Text(this.ms().themeOptionsReset)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control)
              .onClick((): void => {
                if (this.canEdit && !this.canEdit()) return;
                themeStore.resetThemeOptions(this.theme.id);
                if (this.onChanged !== undefined) this.onChanged();
              });
          }
        }
        .width('100%')
        .padding({ left: 4, right: 4 })
        .alignItems(VerticalAlign.Center);

        Column({ space: 0 }) {
          ForEach(this.visibleOptions(), (opt: ThemeOption, idx: number) => {
            if (idx > 0) {
              Column()
                .width('100%')
                .height(0.5)
                .backgroundColor(this.palette.lineSubtle);
            }
            Column() {
              if (opt.type === 'choice') {
                this.ChoiceOptionRow(opt as ThemeChoiceOption);
              } else if (opt.type === 'toggle') {
                this.ToggleOptionRow(opt as ThemeToggleOption);
              } else {
                this.RangeOptionRow(opt as ThemeRangeOption);
              }
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 12, bottom: 12 });
          }, (opt: ThemeOption): string => `theme-opt-${this.theme.id}-${opt.id}-${this.themeRev}`);
        }
        .width('100%')
        .borderRadius(18)
        .backgroundColor(this.palette.card)
        .clip(true);

        if (this.hasHiddenDesktopOptions()) {
          Text(this.ms().themeOptionsDesktopHiddenNote)
            .fontSize(scaledFont(11.5, this.textSizeIndex))
            .fontColor(this.palette.faint)
            .lineHeight(16)
            .padding({ left: 4, right: 4 })
            .width('100%');
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    }
  }
}

/** Full Installed > Themes management body used in Marketplace and offline Settings fallback. */
@Component
export struct InstalledThemesSection {
  @StorageLink(THEME_REVISION_KEY) @Watch('syncMirror') themeRev: number = 0;
  @StorageLink(THEME_SELECTED_ID_KEY) selectedThemeId: string = KETTU_THEME_BUILTIN_ID;
  @StorageLink(THEME_PINNED_MODE_KEY) pinnedModeStr: string = '';
  @StorageLink(THEME_BROKEN_NAME_KEY) @Watch('syncMirror') brokenName: string = '';

  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop hostName: string = '';
  @Prop online: boolean = false;
  @Prop query: string = '';
  @Prop palette: ThemePalette = DARK_PALETTE;
  @Prop isDark: boolean = false;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  /** Optional map of marketplace listingId -> latest available version string for Update buttons. */
  @Prop discoverVersions: Record<string, string> = {};
  onOpenPlugin?: (pluginId: string) => void;
  onOpenListing?: (listingId: string) => void;
  onOpenDiscoverThemes?: () => void;
  onThemesChanged?: () => void;

  @State private installedList: InstalledTheme[] = [];
  @State private failedList: FailedThemeEntry[] = [];
  @State private failedPluginsList: FailedPluginTheme[] = [];
  @State private brokenNotice: BrokenThemeNotice | null = null;
  @State private busyId: string = '';
  @State private reinstallingBroken: boolean = false;
  @State private checkingUpdatesId: string = '';
  @State private checkedLatestVersions: Record<string, string> = {};

  // Installed theme detail / Theme Home sheet
  @State private detailThemeId: string = '';
  @State private detailSheetOpen: boolean = false;

  // Import sheet state (.json text or .zip base64)
  @State private importSheetOpen: boolean = false;
  @State private importFileName: string = 'custom-theme.json';
  @State private importJsonText: string = '';
  @State private importZipBase64: string = '';
  @State private importZipBytes: number = 0;
  @State private importBusy: boolean = false;
  @State private importError: string = '';

  // Conflict replace sheet
  @State private conflictSheetOpen: boolean = false;
  @State private conflictToken: string = '';
  @State private conflictName: string = '';
  @State private conflictBusy: boolean = false;

  // Remove confirmation sheet (protected surface)
  @State private removeTarget: InstalledTheme | null = null;
  @State private removeSheetOpen: boolean = false;

  aboutToAppear(): void {
    themeStore.initialize();
    this.syncMirror();
  }

  private syncMirror(): void {
    this.installedList = themeStore.installed.slice();
    this.failedList = themeStore.failed.slice();
    this.failedPluginsList = themeStore.failedPlugins.slice();
    this.brokenNotice = themeStore.brokenActiveTheme;
  }

  private ms(): MarketplaceStrings {
    return marketplaceStrings(this.lang);
  }

  private effectiveHostName(): string {
    if (this.hostName.length > 0) return this.hostName;
    return themeStore.sourceHostName.length > 0
      ? themeStore.sourceHostName
      : this.ms().themeFallbackComputer;
  }

  private filteredInstalled(): InstalledTheme[] {
    const q = this.query.trim().toLowerCase();
    if (q.length === 0) return this.installedList;
    return this.installedList.filter((it: InstalledTheme): boolean => {
      const m = manifestOfInstalledTheme(it);
      const author = m !== null ? (m.author ?? '') : (it.author ?? '');
      const desc = m !== null ? (m.description ?? '') : (it.description ?? '');
      const pluginTitle = it.plugin !== undefined ? it.plugin.title : '';
      const hay = `${it.id} ${it.name} ${author} ${desc} ${pluginTitle}`.toLowerCase();
      return hay.includes(q);
    });
  }

  private builtinMatchesQuery(): boolean {
    const q = this.query.trim().toLowerCase();
    const builtInTag = this.ms().installedBuiltInBadge.toLowerCase();
    return q.length === 0 || 'yuyu code'.includes(q) || '鱼鱼 code'.includes(q) || 'default'.includes(q) || builtInTag.includes(q);
  }

  private hasMarketplaceUpdate(theme: InstalledTheme): boolean {
    if (theme.source !== 'marketplace' || theme.marketplace === undefined) return false;
    const lid = theme.marketplace.listingId;
    const latest = this.checkedLatestVersions[lid] ?? this.discoverVersions[lid];
    if (latest === undefined || latest.length === 0) return false;
    return latest !== theme.marketplace.version;
  }

  private activeInstalledWithOptions(): InstalledTheme | null {
    const _rev = this.themeRev;
    void _rev;
    if (this.selectedThemeId === KETTU_THEME_BUILTIN_ID) return null;
    for (let i = 0; i < this.installedList.length; i++) {
      if (this.installedList[i].id === this.selectedThemeId) {
        const m = manifestOfInstalledTheme(this.installedList[i]);
        return visibleMobileThemeOptions(m?.options).length > 0 ? this.installedList[i] : null;
      }
    }
    return null;
  }

  private currentDetailTheme(): InstalledTheme | null {
    if (this.detailThemeId.length === 0) return null;
    for (let i = 0; i < this.installedList.length; i++) {
      if (this.installedList[i].id === this.detailThemeId) return this.installedList[i];
    }
    return null;
  }

  private openThemeDetail(theme: InstalledTheme): void {
    this.detailThemeId = theme.id;
    this.detailSheetOpen = true;
  }

  private async checkThemeForUpdates(theme: InstalledTheme): Promise<void> {
    if (this.checkingUpdatesId.length > 0) return;
    if (!this.online || this.hostId.length === 0) {
      this.store.showToast(this.ms().themeOfflineBanner, '', undefined, 'info');
      return;
    }
    this.checkingUpdatesId = theme.id;
    try {
      if (theme.marketplace !== undefined) {
        const lid = theme.marketplace.listingId;
        const detail = await this.store.fetchCommunityListing(this.hostId, lid);
        const latestVer = detail?.version ?? (detail !== null && detail.versions.length > 0 ? detail.versions[0] : '');
        if (latestVer.length > 0) {
          const nextMap: Record<string, string> = {};
          const keys = Object.keys(this.checkedLatestVersions);
          for (let i = 0; i < keys.length; i++) nextMap[keys[i]] = this.checkedLatestVersions[keys[i]];
          nextMap[lid] = latestVer;
          this.checkedLatestVersions = nextMap;
        }
        await themeStore.refresh(this.store, this.hostId);
        this.syncMirror();
        if (latestVer.length > 0 && latestVer !== theme.marketplace.version) {
          this.store.showToast(
            this.ms().installedUpdateFoundToast.replace('{version}', latestVer),
            '',
            undefined,
            'sparkles',
          );
        } else {
          this.store.showToast(this.ms().installedUpToDateToast, '', undefined, 'check');
        }
      } else {
        await themeStore.refresh(this.store, this.hostId);
        this.syncMirror();
        this.store.showToast(this.ms().installedUpToDateToast, '', undefined, 'check');
      }
    } catch {
      this.store.showToast(this.ms().installedUpdateCheckFailedToast, '', undefined, 'alert');
    } finally {
      this.checkingUpdatesId = '';
    }
  }

  private sourceSubtitle(theme: InstalledTheme): string {
    const ms = this.ms();
    const m = manifestOfInstalledTheme(theme);
    const author = m !== null ? (m.author ?? '') : (theme.author ?? '');
    const ver = theme.version !== undefined && theme.version.length > 0 ? ` \u00B7 v${theme.version}` : '';
    if (theme.source === 'plugin' || theme.plugin !== undefined) {
      return ms.themeSourcePlugin.replace('{name}', theme.plugin?.title ?? theme.plugin?.id ?? yuyuUiCopy(this.lang).themePluginFallback);
    }
    if (theme.source === 'marketplace') {
      const pub: string = theme.marketplace?.handle ?? author;
      return pub.length > 0 ? `${pub}${ver}` : `${ms.themeSourceMarketplace}${ver}`;
    }
    return author.length > 0 ? `${author}${ver}` : `${ms.themeSourceCustom}${ver}`;
  }

  private pinnedModeForInstalled(theme: InstalledTheme): string {
    const m = manifestOfInstalledTheme(theme);
    return m !== null ? (themePinnedMode(m) ?? '') : '';
  }

  private applyBuiltin(): void {
    themeStore.resetToDefault();
    this.syncMirror();
    if (this.onThemesChanged !== undefined) this.onThemesChanged();
  }

  private applyInstalled(theme: InstalledTheme): void {
    themeStore.selectTheme(theme.id, this.store, this.hostId.length > 0 ? this.hostId : undefined);
    this.syncMirror();
    if (this.onThemesChanged !== undefined) this.onThemesChanged();
  }

  private async reinstallBrokenTheme(): Promise<void> {
    const notice = this.brokenNotice;
    if (notice === null || notice.marketplace === undefined || this.reinstallingBroken) return;
    this.reinstallingBroken = true;
    try {
      const res = await themeStore.installFromMarketplace(
        this.store,
        this.hostId,
        notice.marketplace.listingId,
        true,
        true,
      );
      if (res.status === 'conflict' && res.conflictToken !== undefined) {
        this.conflictToken = res.conflictToken;
        this.conflictName = res.existingName ?? notice.name;
        this.conflictSheetOpen = true;
      } else if (res.status === 'installed') {
        this.store.showToast(this.ms().themeInstalledToast.replace('{name}', notice.name), '', undefined, 'check');
      } else if (res.error !== undefined) {
        this.store.showToast(formatThemeInstallError(res, this.lang), '', undefined, 'alert');
      }
    } finally {
      this.reinstallingBroken = false;
      this.syncMirror();
      if (this.onThemesChanged !== undefined) this.onThemesChanged();
    }
  }

  private async updateMarketplaceTheme(theme: InstalledTheme): Promise<void> {
    if (theme.marketplace === undefined || this.busyId.length > 0) return;
    this.busyId = theme.id;
    try {
      const res = await themeStore.installFromMarketplace(
        this.store,
        this.hostId,
        theme.marketplace.listingId,
        true,
        this.selectedThemeId === theme.id,
      );
      if (res.status === 'conflict' && res.conflictToken !== undefined) {
        this.conflictToken = res.conflictToken;
        this.conflictName = res.existingName ?? theme.name;
        this.conflictSheetOpen = true;
      } else if (res.status === 'installed') {
        this.store.showToast(this.ms().themeUpdatedToast.replace('{name}', theme.name), '', undefined, 'check');
      } else if (res.error !== undefined) {
        this.store.showToast(formatThemeInstallError(res, this.lang), '', undefined, 'alert');
      }
    } finally {
      this.busyId = '';
      this.syncMirror();
      if (this.onThemesChanged !== undefined) this.onThemesChanged();
    }
  }

  private async confirmRemoveTheme(theme: InstalledTheme): Promise<void> {
    this.removeSheetOpen = false;
    this.removeTarget = null;
    if (this.busyId.length > 0) return;
    this.busyId = theme.id;
    try {
      const ok = await themeStore.removeTheme(this.store, theme.id, this.hostId.length > 0 ? this.hostId : undefined);
      if (ok) {
        this.store.showToast(this.ms().themeRemovedToast.replace('{name}', theme.name), '', undefined, 'check');
      }
    } catch (err) {
      this.store.showToast(rpcFailureWords(err, this.lang), '', undefined, 'alert');
    } finally {
      this.busyId = '';
      this.syncMirror();
      if (this.onThemesChanged !== undefined) this.onThemesChanged();
    }
  }

  private async removeFailedTheme(entry: FailedThemeEntry): Promise<void> {
    if (this.busyId.length > 0) return;
    this.busyId = entry.id;
    try {
      await themeStore.removeTheme(this.store, entry.id, this.hostId.length > 0 ? this.hostId : undefined);
    } catch (err) {
      this.store.showToast(rpcFailureWords(err, this.lang), '', undefined, 'alert');
    } finally {
      this.busyId = '';
      this.syncMirror();
      if (this.onThemesChanged !== undefined) this.onThemesChanged();
    }
  }

  private async pickThemeFile(): Promise<void> {
    this.importError = '';
    try {
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const uris = await pickAttachments('files', 1, ctx);
      if (uris.length === 0) return;
      const uri = uris[0];
      const name = attachmentName(uri);
      const lower = name.toLowerCase();
      const file = fileIo.openSync(uri, fileIo.OpenMode.READ_ONLY);
      try {
        const stat = fileIo.statSync(file.fd);
        if (lower.endsWith('.zip')) {
          if (stat.size > THEME_PACKAGE_MAX_BYTES) {
            this.importError = yuyuUiCopy(this.lang).themeImportZipTooLarge;
            return;
          }
          const buf = new ArrayBuffer(stat.size);
          const len = fileIo.readSync(file.fd, buf);
          const bytes = new Uint8Array(buf, 0, len);
          this.importFileName = name;
          this.importZipBase64 = encodeBase64(bytes);
          this.importZipBytes = len;
          this.importJsonText = '';
        } else {
          if (stat.size > KETTU_THEME_MAX_BYTES) {
            this.importError = yuyuUiCopy(this.lang).themeImportJsonTooLarge;
            return;
          }
          const buf = new ArrayBuffer(stat.size);
          const len = fileIo.readSync(file.fd, buf);
          const decoder = util.TextDecoder.create('utf-8');
          const text = decoder.decodeToString(new Uint8Array(buf, 0, len));
          this.importFileName = name.length > 0 ? name : 'custom-theme.json';
          this.importJsonText = text;
          this.importZipBase64 = '';
          this.importZipBytes = 0;
        }
      } finally {
        fileIo.closeSync(file);
      }
    } catch (err) {
      this.importError = rpcFailureWords(err, this.lang, yuyuUiCopy(this.lang).themeImportFailed);
    }
  }

  private async submitImport(): Promise<void> {
    if (this.importBusy) return;
    this.importError = '';
    this.importBusy = true;
    try {
      const hostArg = this.hostId.length > 0 ? this.hostId : undefined;
      const res = this.importZipBase64.length > 0
        ? await themeStore.importCustomZip(this.store, this.importFileName, this.importZipBase64, true, hostArg)
        : await themeStore.importCustomJson(this.store, this.importFileName, this.importJsonText, true, hostArg);
      if (res.status === 'conflict' && res.conflictToken !== undefined) {
        this.importSheetOpen = false;
        this.conflictToken = res.conflictToken;
        this.conflictName = res.existingName ?? this.importFileName;
        this.conflictSheetOpen = true;
      } else if (res.status === 'installed') {
        this.importSheetOpen = false;
        this.importJsonText = '';
        this.importZipBase64 = '';
        this.importZipBytes = 0;
        this.store.showToast(
          this.ms().themeInstalledToast.replace('{name}', res.id ?? this.importFileName),
          '',
          undefined,
          'check',
        );
      } else {
        this.importError = formatThemeInstallError(res, this.lang, yuyuUiCopy(this.lang).themeImportFailed);
      }
    } catch (err) {
      this.importError = rpcFailureWords(err, this.lang, yuyuUiCopy(this.lang).themeImportFailed);
    } finally {
      this.importBusy = false;
      this.syncMirror();
      if (this.onThemesChanged !== undefined) this.onThemesChanged();
    }
  }

  private async confirmConflictReplace(): Promise<void> {
    if (this.conflictBusy || this.conflictToken.length === 0) return;
    this.conflictBusy = true;
    try {
      const res = await themeStore.confirmReplaceConflict(
        this.store,
        this.conflictToken,
        true,
        this.hostId.length > 0 ? this.hostId : undefined,
      );
      this.conflictSheetOpen = false;
      this.conflictToken = '';
      if (res.status === 'installed') {
        this.store.showToast(
          this.ms().themeInstalledToast.replace('{name}', this.conflictName),
          '',
          undefined,
          'check',
        );
      } else if (res.error !== undefined) {
        this.store.showToast(formatThemeInstallError(res, this.lang), '', undefined, 'alert');
      }
    } finally {
      this.conflictBusy = false;
      this.syncMirror();
      if (this.onThemesChanged !== undefined) this.onThemesChanged();
    }
  }

  @Builder
  private DetailOverflowMenu(theme: InstalledTheme) {
    Menu() {
      MenuItem({ content: this.checkingUpdatesId === theme.id ? this.ms().installedCheckingUpdates : this.ms().installedCheckUpdates })
        .onClick((): void => {
          void this.checkThemeForUpdates(theme);
        });
      if (theme.marketplace !== undefined && this.onOpenListing !== undefined) {
        MenuItem({ content: this.ms().installedViewInDiscover })
          .onClick((): void => {
            const lid = theme.marketplace?.listingId;
            this.detailSheetOpen = false;
            if (lid !== undefined && this.onOpenListing !== undefined) {
              this.onOpenListing(lid);
            }
          });
      }
      if (visibleMobileThemeOptions(manifestOfInstalledTheme(theme)?.options).length > 0) {
        MenuItem({ content: this.ms().themeOptionsReset })
          .onClick((): void => {
            themeStore.resetThemeOptions(theme.id);
            this.store.showToast(this.ms().themeOptionsResetToast, '', undefined, 'check');
            if (this.onThemesChanged !== undefined) this.onThemesChanged();
          });
      }
      if (this.online && !theme.builtin && theme.source !== 'plugin') {
        MenuItem({ content: this.ms().themeActionRemove })
          .onClick((): void => {
            this.detailSheetOpen = false;
            this.removeTarget = theme;
            this.removeSheetOpen = true;
          });
      }
    }
  }

  @Builder
  private ThemeDetailSheetBuilder() {
    if (this.currentDetailTheme() !== null) {
      Column({ space: 0 }) {
        // Header with title, overflow menu (`…` with Check for updates), and close button
        Row({ space: 8 }) {
          Column({ space: 2 }) {
            Text(this.currentDetailTheme()!.name)
              .fontSize(scaledFont(18, this.textSizeIndex))
              .fontWeight(FontWeight.Bold)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            Text(this.sourceSubtitle(this.currentDetailTheme()!))
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);

          Button({ type: ButtonType.Circle }) {
            if (this.checkingUpdatesId === this.currentDetailTheme()!.id) {
              TurnDots({ color: this.palette.ink2, dotGridSize: 12 });
            } else {
              YuyuIcon({ icon: 'more', iconSize: 16, tint: this.palette.ink2 });
            }
          }
          .width(34)
          .height(34)
          .backgroundColor(this.palette.subtle)
          .bindMenu(this.DetailOverflowMenu(this.currentDetailTheme()!));

          Button({ type: ButtonType.Circle }) {
            YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 });
          }
          .width(34)
          .height(34)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => { this.detailSheetOpen = false; });
        }
        .width('100%')
        .padding({ left: 18, right: 18, top: 18, bottom: 12 })
        .alignItems(VerticalAlign.Center);

        Scroll() {
          Column({ space: 14 }) {
            // Live Light / Dark preview reflecting current option values
            Row({ space: 10 }) {
              if (this.pinnedModeForInstalled(this.currentDetailTheme()!) !== 'dark') {
                Column({ space: 5 }) {
                  ThemeSwatchPreview({
                    light: resolveInstalledThemePreview(
                      this.currentDetailTheme()!,
                      false,
                      themeStore.optionValuesFor(this.currentDetailTheme()!.id),
                    ),
                    dark: resolveInstalledThemePreview(
                      this.currentDetailTheme()!,
                      false,
                      themeStore.optionValuesFor(this.currentDetailTheme()!.id),
                    ),
                    pinnedMode: 'light',
                    swatchWidth: 148,
                    swatchHeight: 82,
                    cornerRadius: 14,
                    frameColor: this.palette.line,
                    active: !this.isDark && this.selectedThemeId === this.currentDetailTheme()!.id,
                    activeColor: this.palette.control,
                  });
                  Text(this.ms().themeLightPreview)
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Center);
              }
              if (this.pinnedModeForInstalled(this.currentDetailTheme()!) !== 'light') {
                Column({ space: 5 }) {
                  ThemeSwatchPreview({
                    light: resolveInstalledThemePreview(
                      this.currentDetailTheme()!,
                      true,
                      themeStore.optionValuesFor(this.currentDetailTheme()!.id),
                    ),
                    dark: resolveInstalledThemePreview(
                      this.currentDetailTheme()!,
                      true,
                      themeStore.optionValuesFor(this.currentDetailTheme()!.id),
                    ),
                    pinnedMode: 'dark',
                    swatchWidth: 148,
                    swatchHeight: 82,
                    cornerRadius: 14,
                    frameColor: this.palette.line,
                    active: this.isDark && this.selectedThemeId === this.currentDetailTheme()!.id,
                    activeColor: this.palette.control,
                  });
                  Text(this.ms().themeDarkPreview)
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Center);
              }
            }
            .width('100%')
            .padding(14)
            .borderRadius(18)
            .backgroundColor(this.palette.card);

            // Primary action buttons (Update if available + Use / Active)
            Row({ space: 10 }) {
              if (this.online && this.hasMarketplaceUpdate(this.currentDetailTheme()!)) {
                Button(this.busyId === this.currentDetailTheme()!.id
                  ? this.ms().actionInstalling
                  : this.ms().themeActionUpdate)
                  .type(ButtonType.Capsule)
                  .layoutWeight(1)
                  .height(40)
                  .fontSize(scaledFont(14, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control)
                  .backgroundColor(this.palette.controlTint)
                  .enabled(this.busyId.length === 0)
                  .onClick((): void => {
                    const target = this.currentDetailTheme();
                    if (target !== null) void this.updateMarketplaceTheme(target);
                  });
              }

              Button(this.selectedThemeId === this.currentDetailTheme()!.id
                ? this.ms().themeActionActive
                : this.ms().themeActionUse)
                .type(ButtonType.Capsule)
                .layoutWeight(1)
                .height(40)
                .fontSize(scaledFont(14, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.selectedThemeId === this.currentDetailTheme()!.id
                  ? this.palette.ink2 : this.palette.onFill)
                .backgroundColor(this.selectedThemeId === this.currentDetailTheme()!.id
                  ? this.palette.subtle : this.palette.control)
                .enabled(this.selectedThemeId !== this.currentDetailTheme()!.id)
                .onClick((): void => {
                  const target = this.currentDetailTheme();
                  if (target !== null) this.applyInstalled(target);
                });
            }
            .width('100%');

            // Format 2 declarative theme options (hidden automatically when none exist)
            ThemeOptionsCard({
              theme: this.currentDetailTheme()!,
              palette: this.palette,
              isDark: this.isDark,
              lang: this.lang,
              textSizeIndex: this.textSizeIndex,
              onChanged: (): void => {
                if (this.onThemesChanged !== undefined) this.onThemesChanged();
              },
            });

            if (ignoredDesktopPartsOfTheme(this.currentDetailTheme()!).length > 0) {
              Text(this.ms().themeIgnoredNotice.replace(
                '{parts}',
                ignoredDesktopPartsOfTheme(this.currentDetailTheme()!).join(', '),
              ))
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.palette.faint)
                .lineHeight(17)
                .padding({ left: 4, right: 4 })
                .width('100%');
            }
          }
          .width('100%')
          .padding({ left: 18, right: 18, top: 4, bottom: 28 });
        }
        .align(Alignment.Top)
        .layoutWeight(1)
        .width('100%')
        .scrollBar(BarState.Off);
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.app);
    }
  }

  @Builder
  private ImportSheetBuilder() {
    Column({ space: 14 }) {
      Row() {
        Text(this.ms().themeImportSheetTitle)
          .fontSize(scaledFont(18, this.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
        Button({ type: ButtonType.Circle }) {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 });
        }
        .width(34)
        .height(34)
        .backgroundColor(this.palette.subtle)
        .onClick((): void => { this.importSheetOpen = false; });
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      Button() {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'upload', iconSize: 16, tint: this.palette.control });
          Text(this.ms().themeImportPickFile)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control);
        }
        .justifyContent(FlexAlign.Center);
      }
      .width('100%')
      .height(42)
      .borderRadius(12)
      .backgroundColor(this.palette.controlTint)
      .onClick((): void => { void this.pickThemeFile(); });

      if (this.importZipBase64.length > 0) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'check-circle', iconSize: 16, tint: this.palette.success });
          Text(this.ms().themeImportZipReady
            .replace('{file}', this.importFileName)
            .replace('{size}', formatBytes(this.importZipBytes)))
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(this.palette.ink)
            .layoutWeight(1);
        }
        .width('100%')
        .padding(12)
        .borderRadius(12)
        .backgroundColor(this.palette.subtle);
      } else {
        TextArea({
          text: this.importJsonText,
          placeholder: this.ms().themeImportPastePlaceholder,
        })
          .width('100%')
          .height(150)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.ink)
          .placeholderColor(this.palette.faint)
          .backgroundColor(this.palette.subtle)
          .borderRadius(12)
          .padding(10)
          .onChange((val: string): void => {
            this.importJsonText = val;
            this.importError = '';
          });
      }

      if (this.importError.length > 0) {
        Text(this.importError)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.danger)
          .width('100%');
      }

      Row({ space: 10 }) {
        Button(this.ms().actionCancel)
          .layoutWeight(1)
          .height(42)
          .borderRadius(12)
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => { this.importSheetOpen = false; });

        Button(this.importBusy ? this.ms().actionInstalling : this.ms().themeImportSubmit)
          .layoutWeight(1)
          .height(42)
          .borderRadius(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.onFill)
          .backgroundColor(this.palette.control)
          .enabled(!this.importBusy && (this.importZipBase64.length > 0 || this.importJsonText.trim().length > 0))
          .onClick((): void => { void this.submitImport(); });
      }
      .width('100%');
    }
    .width('100%')
    .padding({ left: 18, right: 18, top: 18, bottom: 28 })
    .backgroundColor(this.palette.card);
  }

  @Builder
  private ConflictSheetBuilder() {
    Column({ space: 14 }) {
      Text(this.ms().themeConflictTitle)
        .fontSize(scaledFont(17, this.textSizeIndex))
        .fontWeight(FontWeight.Bold)
        .fontColor(resolveProtectedPalette(this.isDark).ink)
        .width('100%');
      Text(this.ms().themeConflictBody
        .replace('{name}', this.conflictName)
        .replace('{host}', this.effectiveHostName()))
        .fontSize(scaledFont(13.5, this.textSizeIndex))
        .fontColor(resolveProtectedPalette(this.isDark).ink2)
        .width('100%');
      Row({ space: 10 }) {
        Button(this.ms().actionCancel)
          .layoutWeight(1)
          .height(40)
          .borderRadius(12)
          .fontColor(resolveProtectedPalette(this.isDark).ink)
          .backgroundColor(resolveProtectedPalette(this.isDark).subtle)
          .onClick((): void => { this.conflictSheetOpen = false; });
        Button(this.conflictBusy ? this.ms().actionInstalling : this.ms().themeConflictReplace)
          .layoutWeight(1)
          .height(40)
          .borderRadius(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(resolveProtectedPalette(this.isDark).onFill)
          .backgroundColor(resolveProtectedPalette(this.isDark).control)
          .enabled(!this.conflictBusy)
          .onClick((): void => { void this.confirmConflictReplace(); });
      }
      .width('100%');
    }
    .width('100%')
    .padding({ left: 18, right: 18, top: 18, bottom: 28 })
    .backgroundColor(resolveProtectedPalette(this.isDark).card);
  }

  @Builder
  private RemoveConfirmSheetBuilder() {
    Column({ space: 14 }) {
      Text(this.ms().themeRemoveConfirmTitle.replace('{name}', this.removeTarget?.name ?? ''))
        .fontSize(scaledFont(17, this.textSizeIndex))
        .fontWeight(FontWeight.Bold)
        .fontColor(resolveProtectedPalette(this.isDark).ink)
        .width('100%');
      Text(this.ms().themeRemoveConfirmBody.replace('{host}', this.effectiveHostName()))
        .fontSize(scaledFont(13.5, this.textSizeIndex))
        .fontColor(resolveProtectedPalette(this.isDark).ink2)
        .width('100%');
      Row({ space: 10 }) {
        Button(this.ms().actionCancel)
          .layoutWeight(1)
          .height(40)
          .borderRadius(12)
          .fontColor(resolveProtectedPalette(this.isDark).ink)
          .backgroundColor(resolveProtectedPalette(this.isDark).subtle)
          .onClick((): void => {
            this.removeSheetOpen = false;
            this.removeTarget = null;
          });
        Button(this.ms().themeActionRemove)
          .layoutWeight(1)
          .height(40)
          .borderRadius(12)
          .fontWeight(FontWeight.Medium)
          .fontColor('#FFFFFF')
          .backgroundColor(resolveProtectedPalette(this.isDark).dangerStrong)
          .onClick((): void => {
            if (this.removeTarget !== null) {
              void this.confirmRemoveTheme(this.removeTarget);
            }
          });
      }
      .width('100%');
    }
    .width('100%')
    .padding({ left: 18, right: 18, top: 18, bottom: 28 })
    .backgroundColor(resolveProtectedPalette(this.isDark).card);
  }

  build() {
    Column({ space: 14 }) {
      // 1. Broken active theme recovery banner (protected surface)
      if (this.brokenNotice !== null) {
        ThemeBrokenRecoveryBanner({
          notice: this.brokenNotice,
          isDark: this.isDark,
          lang: this.lang,
          textSizeIndex: this.textSizeIndex,
          reinstalling: this.reinstallingBroken,
          onUseKettu: (): void => this.applyBuiltin(),
          onReinstall: this.online && this.brokenNotice.marketplace !== undefined
            ? (): void => { void this.reinstallBrokenTheme(); }
            : undefined,
        });
      }

      // 2. Offline cached-themes note
      if (!this.online) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'info', iconSize: 15, tint: this.palette.ink3 });
          Text(this.ms().themeOfflineBanner)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.palette.ink2)
            .lineHeight(18)
            .layoutWeight(1);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 11, bottom: 11 })
        .borderRadius(16)
        .backgroundColor(this.palette.card)
        .alignItems(VerticalAlign.Center);
      }

      // 3. Built-in Kettu + Installed Themes list card
      Column({ space: 0 }) {
        if (this.builtinMatchesQuery()) {
          Row({ space: 12 }) {
            ThemeSwatchPreview({
              light: kettuThemePreview(false),
              dark: kettuThemePreview(true),
              pinnedMode: '',
              swatchWidth: 56,
              swatchHeight: 42,
              cornerRadius: 11,
              frameColor: this.palette.line,
              active: this.selectedThemeId === KETTU_THEME_BUILTIN_ID,
              activeColor: this.palette.control,
            });

            Column({ space: 2 }) {
              Row({ space: 6 }) {
                Text(providersThemesStrings(this.lang).themeBuiltinName)
                  .fontSize(scaledFont(15, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                Text(this.ms().installedBuiltInBadge)
                  .fontSize(scaledFont(10.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink2)
                  .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                  .borderRadius(7)
                  .backgroundColor(this.palette.subtle);
              }
              Text(this.ms().themeBuiltinSubtitle)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);

            Button(this.selectedThemeId === KETTU_THEME_BUILTIN_ID
              ? this.ms().themeActionActive
              : this.ms().themeActionUse)
              .type(ButtonType.Capsule)
              .height(30)
              .padding({ left: 13, right: 13 })
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.selectedThemeId === KETTU_THEME_BUILTIN_ID ? this.palette.ink2 : this.palette.onFill)
              .backgroundColor(this.selectedThemeId === KETTU_THEME_BUILTIN_ID ? this.palette.subtle : this.palette.control)
              .enabled(this.selectedThemeId !== KETTU_THEME_BUILTIN_ID)
              .onClick((): void => this.applyBuiltin());
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 12, bottom: 12 })
          .alignItems(VerticalAlign.Center);
        }

        ForEach(this.filteredInstalled(), (theme: InstalledTheme, idx: number) => {
          if (this.builtinMatchesQuery() || idx > 0) {
            Column()
              .width('100%')
              .height(0.5)
              .backgroundColor(this.palette.lineSubtle)
              .margin({ left: 82 });
          }

          Row({ space: 12 }) {
            ThemeSwatchPreview({
              light: resolveInstalledThemePreview(theme, false, themeStore.optionValuesFor(theme.id)),
              dark: resolveInstalledThemePreview(theme, true, themeStore.optionValuesFor(theme.id)),
              pinnedMode: this.pinnedModeForInstalled(theme),
              swatchWidth: 56,
              swatchHeight: 42,
              cornerRadius: 11,
              frameColor: this.palette.line,
              active: this.selectedThemeId === theme.id,
              activeColor: this.palette.control,
            });

            Column({ space: 3 }) {
              Row({ space: 6 }) {
                Text(theme.name)
                  .fontSize(scaledFont(15, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1);

                if (this.pinnedModeForInstalled(theme).length > 0) {
                  Text(this.pinnedModeForInstalled(theme) === 'light'
                    ? this.ms().themeLightOnly
                    : this.ms().themeDarkOnly)
                    .fontSize(scaledFont(10.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink2)
                    .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                    .borderRadius(7)
                    .backgroundColor(this.palette.subtle);
                }
              }
              .width('100%')
              .alignItems(VerticalAlign.Center);

              if (theme.plugin !== undefined && this.onOpenPlugin !== undefined) {
                Row({ space: 4 }) {
                  YuyuIcon({ icon: 'apps', iconSize: 12, tint: this.palette.control });
                  Text(this.sourceSubtitle(theme))
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.control)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                  YuyuIcon({ icon: 'chevron-right', iconSize: 11, tint: this.palette.control });
                }
                .onClick((): void => {
                  if (this.onOpenPlugin !== undefined && theme.plugin !== undefined) {
                    this.onOpenPlugin(theme.plugin.id);
                  }
                });
              } else {
                Text(this.sourceSubtitle(theme))
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
              }

              if (ignoredDesktopPartsOfTheme(theme).length > 0) {
                Text(this.ms().themeIgnoredNotice.replace(
                  '{parts}',
                  ignoredDesktopPartsOfTheme(theme).join(', '),
                ))
                  .fontSize(scaledFont(11, this.textSizeIndex))
                  .fontColor(this.palette.faint)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
              }
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);

            Row({ space: 6 }) {
              if (this.online && this.hasMarketplaceUpdate(theme)) {
                Button(this.busyId === theme.id ? this.ms().actionInstalling : this.ms().themeActionUpdate)
                  .type(ButtonType.Capsule)
                  .height(30)
                  .padding({ left: 10, right: 10 })
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control)
                  .backgroundColor(this.palette.controlTint)
                  .enabled(this.busyId.length === 0)
                  .onClick((): void => { void this.updateMarketplaceTheme(theme); });
              }

              Button(this.selectedThemeId === theme.id ? this.ms().themeActionActive : this.ms().themeActionUse)
                .type(ButtonType.Capsule)
                .height(30)
                .padding({ left: 12, right: 12 })
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.selectedThemeId === theme.id ? this.palette.ink2 : this.palette.onFill)
                .backgroundColor(this.selectedThemeId === theme.id ? this.palette.subtle : this.palette.control)
                .enabled(this.selectedThemeId !== theme.id)
                .onClick((): void => this.applyInstalled(theme));

              if (this.online && !theme.builtin && theme.source !== 'plugin') {
                Button({ type: ButtonType.Circle }) {
                  if (this.busyId === theme.id) {
                    TurnDots({ color: this.palette.ink3, dotGridSize: 12 });
                  } else {
                    YuyuIcon({ icon: 'trash', iconSize: 15, tint: this.palette.ink3 });
                  }
                }
                .width(30)
                .height(30)
                .backgroundColor(this.palette.subtle)
                .enabled(this.busyId.length === 0)
                .onClick((): void => {
                  this.removeTarget = theme;
                  this.removeSheetOpen = true;
                });
              }
            }
            .alignItems(VerticalAlign.Center);
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 12, bottom: 12 })
          .alignItems(VerticalAlign.Center)
          .onClick((): void => this.openThemeDetail(theme));
        }, (theme: InstalledTheme): string => `inst-theme-${theme.id}-${this.themeRev}`);
      }
      .width('100%')
      .borderRadius(20)
      .backgroundColor(this.palette.card)
      .clip(true);

      // 3b. Active theme declarative options (hidden when active theme has no mobile-visible options)
      if (this.activeInstalledWithOptions() !== null) {
        ThemeOptionsCard({
          theme: this.activeInstalledWithOptions()!,
          palette: this.palette,
          isDark: this.isDark,
          lang: this.lang,
          textSizeIndex: this.textSizeIndex,
          onChanged: (): void => {
            if (this.onThemesChanged !== undefined) this.onThemesChanged();
          },
        });
      }

      // 4. Failed themes & failed plugin themes (amber warnings, never red)
      if (this.failedList.length > 0 || this.failedPluginsList.length > 0) {
        Column({ space: 6 }) {
          Row({ space: 6 }) {
            YuyuIcon({ icon: 'alert', iconSize: 13, tint: this.palette.warning });
            Text(this.ms().themeFailedSection)
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.warning);
          }
          .padding({ left: 4 });

          Column({ space: 0 }) {
            ForEach(this.failedList, (entry: FailedThemeEntry, idx: number) => {
              if (idx > 0) {
                Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle);
              }
              Row({ space: 10 }) {
                Column({ space: 2 }) {
                  Text(entry.id)
                    .fontSize(scaledFont(14.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                  Text(formatThemeLoadFailure(entry.failure, this.lang))
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.palette.warning);
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);

                if (this.online) {
                  Button(this.ms().themeActionRemove)
                    .type(ButtonType.Capsule)
                    .height(28)
                    .padding({ left: 11, right: 11 })
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.palette.ink2)
                    .backgroundColor(this.palette.subtle)
                    .enabled(this.busyId.length === 0)
                    .onClick((): void => { void this.removeFailedTheme(entry); });
                }
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 12, bottom: 12 })
              .alignItems(VerticalAlign.Center);
            }, (entry: FailedThemeEntry): string => `failed-theme-${entry.id}`);

            ForEach(this.failedPluginsList, (entry: FailedPluginTheme, idx: number) => {
              if (this.failedList.length > 0 || idx > 0) {
                Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle);
              }
              Row({ space: 10 }) {
                Column({ space: 2 }) {
                  Text(`${entry.plugin.title} \u00B7 ${entry.id}`)
                    .fontSize(scaledFont(14, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                  Text(formatThemeLoadFailure(entry.failure, this.lang))
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.palette.warning);
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);

                if (this.onOpenPlugin !== undefined) {
                  Button(this.ms().themePluginLinkHint)
                    .type(ButtonType.Capsule)
                    .height(28)
                    .padding({ left: 11, right: 11 })
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.palette.control)
                    .backgroundColor(this.palette.controlTint)
                    .onClick((): void => {
                      if (this.onOpenPlugin !== undefined) this.onOpenPlugin(entry.plugin.id);
                    });
                }
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 12, bottom: 12 })
              .alignItems(VerticalAlign.Center);
            }, (entry: FailedPluginTheme): string => `failed-plugin-theme-${entry.plugin.id}-${entry.id}`);
          }
          .width('100%')
          .borderRadius(18)
          .backgroundColor(this.palette.card)
          .clip(true);
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }

      // 5. Actions: Import (.json / .zip) + Browse Discover > Themes
      Column({ space: 8 }) {
        if (this.online) {
          Button() {
            Row({ space: 8 }) {
              YuyuIcon({ icon: 'upload', iconSize: 15, tint: this.palette.ink });
              Text(this.ms().themeImportAction)
                .fontSize(scaledFont(14, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
            }
            .justifyContent(FlexAlign.Center);
          }
          .width('100%')
          .height(42)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .borderRadius(14)
          .onClick((): void => {
            this.importError = '';
            this.importZipBase64 = '';
            this.importZipBytes = 0;
            this.importSheetOpen = true;
          });
        }

        if (this.onOpenDiscoverThemes !== undefined) {
          Button(this.ms().themeBrowseDiscoverCta)
            .type(ButtonType.Capsule)
            .width('100%')
            .height(40)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .backgroundColor(this.palette.controlTint)
            .onClick((): void => {
              if (this.onOpenDiscoverThemes !== undefined) this.onOpenDiscoverThemes();
            });
        }
      }
      .width('100%');

      // Zero-size sheet anchors
      Column()
        .width(0)
        .height(0)
        .bindSheet($$this.detailSheetOpen, this.ThemeDetailSheetBuilder(), {
          height: SheetSize.LARGE,
          showClose: false,
          backgroundColor: this.palette.app,
          onDisappear: (): void => { this.detailSheetOpen = false; },
        });

      Column()
        .width(0)
        .height(0)
        .bindSheet($$this.importSheetOpen, this.ImportSheetBuilder(), {
          height: SheetSize.MEDIUM,
          showClose: false,
          backgroundColor: this.palette.card,
          onDisappear: (): void => { this.importSheetOpen = false; },
        });

      Column()
        .width(0)
        .height(0)
        .bindSheet($$this.conflictSheetOpen, this.ConflictSheetBuilder(), {
          height: SheetSize.FIT_CONTENT,
          showClose: false,
          backgroundColor: resolveProtectedPalette(this.isDark).card,
          onDisappear: (): void => { this.conflictSheetOpen = false; },
        });

      Column()
        .width(0)
        .height(0)
        .bindSheet($$this.removeSheetOpen, this.RemoveConfirmSheetBuilder(), {
          height: SheetSize.FIT_CONTENT,
          showClose: false,
          backgroundColor: resolveProtectedPalette(this.isDark).card,
          onDisappear: (): void => {
            this.removeSheetOpen = false;
            this.removeTarget = null;
          },
        });
    }
    .width('100%');
  }
}
