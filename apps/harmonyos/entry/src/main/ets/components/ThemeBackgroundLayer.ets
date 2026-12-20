// Renders a theme package's cached image background and color overlay for an applicable surface
// (`window`, `sidebar`, `thread`, or `composer`), respecting reduced transparency, reduced motion,
// and protected trust surfaces.

import type {
  ResolvedThemeBackground,
  ThemeBackgroundFit,
  ThemeBackgroundRegion,
} from '@yuyu/kit';
import {
  resolveThemeBackgroundAlignment,
  rgbaWithAlphaToArkHex,
} from '@yuyu/kit';
import {
  THEME_ASSETS_REVISION_KEY,
  THEME_REVISION_KEY,
  themeStore,
} from '../state/ThemeStore';

@Component
export struct ThemeBackgroundLayer {
  @StorageLink(THEME_REVISION_KEY) themeRev: number = 0;
  @StorageLink(THEME_ASSETS_REVISION_KEY) assetsRev: number = 0;
  @Prop region: ThemeBackgroundRegion = 'window';
  @Prop fallbackRegion: ThemeBackgroundRegion | '' = '';
  @Prop isDark: boolean = false;
  @Prop reduceMotion: boolean = false;
  @Prop reduceTransparency: boolean = false;
  @Prop protectedSurface: boolean = false;

  private activeBackground(): ResolvedThemeBackground | undefined {
    // Read revisions so theme/asset changes trigger redraw cleanly.
    if (this.themeRev < 0 || this.assetsRev < 0) return undefined;
    if (this.protectedSurface || this.reduceTransparency) return undefined;
    const direct = themeStore.resolvedBackground(
      this.region,
      this.isDark,
      this.reduceTransparency,
      this.reduceMotion,
    );
    if (direct !== undefined) return direct;
    if (this.fallbackRegion.length > 0) {
      return themeStore.resolvedBackground(
        this.fallbackRegion as ThemeBackgroundRegion,
        this.isDark,
        this.reduceTransparency,
        this.reduceMotion,
      );
    }
    return undefined;
  }

  private imageSrc(bg: ResolvedThemeBackground): string {
    const local = themeStore.cachedAssetLocalPath(bg.assetPath);
    if (local === null) return '';
    return local.startsWith('file://') ? local : `file://${local}`;
  }

  private backgroundSizeFor(fit: ThemeBackgroundFit): ImageSize | SizeOptions {
    if (fit === 'contain') return ImageSize.Contain;
    if (fit === 'fill') return { width: '100%', height: '100%' };
    if (fit === 'tile') return ImageSize.Auto;
    return ImageSize.Cover;
  }

  private alignmentFor(position: string): Alignment {
    const anchor = resolveThemeBackgroundAlignment(position);
    if (anchor === 'top-start') return Alignment.TopStart;
    if (anchor === 'top') return Alignment.Top;
    if (anchor === 'top-end') return Alignment.TopEnd;
    if (anchor === 'start') return Alignment.Start;
    if (anchor === 'end') return Alignment.End;
    if (anchor === 'bottom-start') return Alignment.BottomStart;
    if (anchor === 'bottom') return Alignment.Bottom;
    if (anchor === 'bottom-end') return Alignment.BottomEnd;
    return Alignment.Center;
  }

  private overlayHex(bg: ResolvedThemeBackground): string {
    if (bg.overlay === null) return '';
    return rgbaWithAlphaToArkHex(bg.overlay, bg.overlayOpacity);
  }

  build() {
    if (this.activeBackground() !== undefined && this.imageSrc(this.activeBackground()!).length > 0) {
      Stack() {
        Column()
          .width('100%')
          .height('100%')
          .backgroundImage(
            this.imageSrc(this.activeBackground()!),
            this.activeBackground()!.fit === 'tile' ? ImageRepeat.XY : ImageRepeat.NoRepeat,
          )
          .backgroundImageSize(this.backgroundSizeFor(this.activeBackground()!.fit))
          .backgroundImagePosition(this.alignmentFor(this.activeBackground()!.position))
          .opacity(this.activeBackground()!.opacity)
          .blur(this.activeBackground()!.blur);

        if (this.overlayHex(this.activeBackground()!).length > 0) {
          Column()
            .width('100%')
            .height('100%')
            .backgroundColor(this.overlayHex(this.activeBackground()!));
        }
      }
      .width('100%')
      .height('100%')
      .clip(true)
      .hitTestBehavior(HitTestMode.None);
    }
  }
}
