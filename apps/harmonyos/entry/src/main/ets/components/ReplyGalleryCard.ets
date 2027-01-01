// Native HarmonyOS renderer for `ui gallery` reply cards.
// Loads local images through the host `media.read` pipeline without cropping (`ImageFit.Contain`),
// opens full-screen `MediaViewerSheet` on tap, routes external http(s) URLs through
// `askLinkConfirmation`, and falls back to a clean clickable list when no host loader is present.

import { hostOfUrl, mediaDisplayName } from '@yuyu/kit';
import type { ReplyGalleryItem } from '@yuyu/kit';
import { isGalleryExternalUrl } from '../state/ReplyGalleryCache';
import type {
  GalleryImageErrorReason,
  GalleryImageLoadResult,
  ReplyGalleryLoader,
} from '../state/ReplyGalleryCache';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont, themeProseFontFamily } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { askLinkConfirmation } from './LinkConfirmationSheet';
import { TurnDots } from './TurnDots';

const SINGLE_STAGE_HEIGHT_VP = 260;
const MULTI_TILE_WIDTH_VP = 232;
const MULTI_STAGE_HEIGHT_VP = 232;
const CAPTION_BOLD_LIMIT = 28;

@Component
struct ReplyGalleryTile {
  @Prop @Watch('onItemPathChanged') itemPath: string = '';
  @Prop caption: string = '';
  @Prop detail: string = '';
  @Prop single: boolean = false;
  @Prop stageHeightVp: number = MULTI_STAGE_HEIGHT_VP;
  @Prop tileWidthVp: number = MULTI_TILE_WIDTH_VP;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop @Watch('onGalleryOnlineChanged') galleryOnline: boolean = true;
  loader?: ReplyGalleryLoader;
  onOpenImage?: (path: string) => void;

  @State private loadStatus: 'loading' | 'ready' | 'error' | 'non_image' = 'loading';
  @State private dataUrl: string = '';
  @State private retryable: boolean = true;
  @State private errorReason: GalleryImageErrorReason | '' = '';
  private alive: boolean = false;
  private loadSeq: number = 0;
  private wasOnline: boolean = true;

  aboutToAppear(): void {
    this.alive = true;
    this.wasOnline = this.galleryOnline;
    this.startLoad(false);
  }

  aboutToDisappear(): void {
    this.alive = false;
  }

  private onItemPathChanged(): void {
    this.startLoad(false);
  }

  private onGalleryOnlineChanged(): void {
    const recovered = !this.wasOnline && this.galleryOnline;
    this.wasOnline = this.galleryOnline;
    if (recovered && this.loadStatus === 'error' && this.retryable && !isGalleryExternalUrl(this.itemPath)) {
      this.startLoad(true);
    }
  }

  private startLoad(force: boolean): void {
    const targetPath = this.itemPath;
    if (targetPath.length === 0 || isGalleryExternalUrl(targetPath)) {
      return;
    }
    const loader = this.loader;
    if (loader === undefined) {
      this.loadStatus = 'error';
      this.dataUrl = '';
      this.retryable = false;
      this.errorReason = 'failed';
      return;
    }
    if (!force) {
      const cached = loader.peek(targetPath);
      if (cached !== undefined && cached.dataUrl.length > 0) {
        this.dataUrl = cached.dataUrl;
        this.loadStatus = 'ready';
        this.errorReason = '';
        this.retryable = true;
        return;
      }
    } else {
      loader.invalidate(targetPath);
    }
    this.loadStatus = 'loading';
    this.dataUrl = '';
    this.errorReason = '';
    const seq = ++this.loadSeq;
    void loader.load(targetPath, force).then((res: GalleryImageLoadResult): void => {
      if (!this.alive || seq !== this.loadSeq || targetPath !== this.itemPath) return;
      if (res.status === 'ready' && res.image !== undefined && res.image.dataUrl.length > 0) {
        this.dataUrl = res.image.dataUrl;
        this.loadStatus = 'ready';
        this.errorReason = '';
        this.retryable = true;
      } else if (res.status === 'non_image') {
        this.dataUrl = '';
        this.loadStatus = 'non_image';
        this.errorReason = '';
        this.retryable = false;
      } else {
        this.dataUrl = '';
        this.loadStatus = 'error';
        this.retryable = res.retryable !== false;
        this.errorReason = res.reason ?? 'failed';
      }
    }).catch((): void => {
      if (!this.alive || seq !== this.loadSeq || targetPath !== this.itemPath) return;
      this.dataUrl = '';
      this.loadStatus = 'error';
      this.retryable = true;
      this.errorReason = 'failed';
    });
  }

  private markDecodeError(): void {
    if (!this.alive) return;
    this.loader?.invalidate(this.itemPath);
    this.dataUrl = '';
    this.loadStatus = 'error';
    this.retryable = true;
    this.errorReason = 'failed';
  }

  private handleOpen(): void {
    if (this.onOpenImage !== undefined) {
      this.onOpenImage(this.itemPath);
    }
  }

  private handleErrorTap(): void {
    if (this.errorReason === 'not_media') {
      this.handleOpen();
      return;
    }
    this.startLoad(true);
  }

  private captionWeight(): FontWeight {
    if (this.detail.length > 0) return FontWeight.Medium;
    return this.caption.length > CAPTION_BOLD_LIMIT ? FontWeight.Normal : FontWeight.Medium;
  }

  private errorHintText(): string {
    const zh = this.language === 'zh-CN';
    if (this.errorReason === 'forbidden') {
      return zh ? '项目外文件 · 点击重试' : 'Outside project · Tap to retry';
    }
    if (this.errorReason === 'not_found') {
      return zh ? '找不到图片 · 点击重试' : 'Image not found · Tap to retry';
    }
    if (this.errorReason === 'not_media') {
      return zh ? '无法直接预览 · 点击打开' : 'Cannot preview here · Tap to open';
    }
    return zh ? '加载失败 · 点击重试' : 'Failed to load · Tap to retry';
  }

  private openExternalText(): string {
    return this.language === 'zh-CN' ? '打开链接' : 'Open link';
  }

  private openMediaText(): string {
    return this.language === 'zh-CN' ? '点击打开' : 'Tap to open';
  }

  private imageAccessibilityLabel(): string {
    if (this.caption.length > 0) return this.caption;
    return mediaDisplayName(this.itemPath);
  }

  @Builder
  private Stage() {
    if (isGalleryExternalUrl(this.itemPath)) {
      Stack({ alignContent: Alignment.Center }) {
        Column({ space: 8 }) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'globe', iconSize: 18, tint: this.palette.ink2 });
          }
          .width(38)
          .height(38)
          .borderRadius(19)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line });

          Text(hostOfUrl(this.itemPath))
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .textAlign(TextAlign.Center);

          Row({ space: 4 }) {
            Text(this.openExternalText())
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.control);
            YuyuIcon({ icon: 'external', iconSize: 12, tint: this.palette.control });
          }
          .alignItems(VerticalAlign.Center);
        }
        .padding({ left: 16, right: 16, top: 12, bottom: 12 })
        .alignItems(HorizontalAlign.Center);
      }
      .width('100%')
      .height(this.stageHeightVp)
      .backgroundColor(this.palette.subtle)
      .border({ width: 0.5, color: this.palette.line })
      .borderRadius(10)
      .clip(true)
      .accessibilityText(`${hostOfUrl(this.itemPath)}, ${this.openExternalText()}`)
      .onClick((): void => {
        askLinkConfirmation(this.itemPath);
      });
    } else if (this.loadStatus === 'ready' && this.dataUrl.length > 0) {
      Stack({ alignContent: Alignment.Center }) {
        Image(this.dataUrl)
          .width('100%')
          .height('100%')
          .objectFit(ImageFit.Contain)
          .autoResize(true)
          .interpolation(ImageInterpolation.Medium)
          .onError((): void => {
            this.markDecodeError();
          });
      }
      .width('100%')
      .height(this.stageHeightVp)
      .backgroundColor(this.palette.subtle)
      .border({ width: 0.5, color: this.palette.line })
      .borderRadius(10)
      .clip(true)
      .accessibilityText(this.imageAccessibilityLabel())
      .onClick((): void => {
        this.handleOpen();
      });
    } else if (this.loadStatus === 'non_image') {
      Stack({ alignContent: Alignment.Center }) {
        Column({ space: 6 }) {
          YuyuIcon({ icon: 'artifacts', iconSize: 18, tint: this.palette.ink2 });
          Text(mediaDisplayName(this.itemPath))
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink2)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .textAlign(TextAlign.Center);
          Text(this.openMediaText())
            .fontSize(scaledFont(11.5, this.textSizeIndex))
            .fontColor(this.palette.control)
            .textAlign(TextAlign.Center);
        }
        .padding({ left: 14, right: 14, top: 12, bottom: 12 })
        .alignItems(HorizontalAlign.Center);
      }
      .width('100%')
      .height(this.stageHeightVp)
      .backgroundColor(this.palette.subtle)
      .border({ width: 0.5, color: this.palette.line })
      .borderRadius(10)
      .clip(true)
      .accessibilityText(`${mediaDisplayName(this.itemPath)}, ${this.openMediaText()}`)
      .onClick((): void => {
        this.handleOpen();
      });
    } else if (this.loadStatus === 'error') {
      Stack({ alignContent: Alignment.Center }) {
        Column({ space: 6 }) {
          YuyuIcon({ icon: 'alert-circle', iconSize: 18, tint: this.palette.ink3 });
          Text(mediaDisplayName(this.itemPath))
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink2)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .textAlign(TextAlign.Center);
          Text(this.errorHintText())
            .fontSize(scaledFont(11.5, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .textAlign(TextAlign.Center);
        }
        .padding({ left: 14, right: 14, top: 12, bottom: 12 })
        .alignItems(HorizontalAlign.Center);
      }
      .width('100%')
      .height(this.stageHeightVp)
      .backgroundColor(this.palette.subtle)
      .border({ width: 0.5, color: this.palette.line })
      .borderRadius(10)
      .clip(true)
      .accessibilityText(`${mediaDisplayName(this.itemPath)}, ${this.errorHintText()}`)
      .onClick((): void => {
        this.handleErrorTap();
      });
    } else {
      Stack({ alignContent: Alignment.Center }) {
        TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 16 });
      }
      .width('100%')
      .height(this.stageHeightVp)
      .backgroundColor(this.palette.subtle)
      .border({ width: 0.5, color: this.palette.line })
      .borderRadius(10)
      .clip(true);
    }
  }

  build() {
    Column({ space: 6 }) {
      this.Stage();
      if (this.caption.length > 0 || this.detail.length > 0) {
        Column({ space: 2 }) {
          if (this.caption.length > 0) {
            Text(this.caption)
              .fontSize(scaledFont(13, this.textSizeIndex))
              .lineHeight(scaledFont(18, this.textSizeIndex))
              .fontWeight(this.captionWeight())
              .fontColor(this.palette.ink)
              .maxLines(this.single ? 8 : 3)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .copyOption(CopyOptions.LocalDevice)
              .width('100%');
          }
          if (this.detail.length > 0) {
            Text(this.detail)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .lineHeight(scaledFont(16.5, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(this.single ? 4 : 2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .copyOption(CopyOptions.LocalDevice)
              .width('100%');
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }
    }
    .width(this.single ? '100%' : this.tileWidthVp)
    .alignItems(HorizontalAlign.Start);
  }
}

@Component
export struct ReplyGalleryCard {
  @Prop galleryTitle: string = '';
  @Prop galleryItems: ReplyGalleryItem[] = [];
  @Prop galleryNote: string = '';
  @Prop galleryDone: boolean = true;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop galleryOnline: boolean = true;
  loader?: ReplyGalleryLoader;
  onOpenImage?: (path: string) => void;

  private fallbackRowLabel(item: ReplyGalleryItem): string {
    if (isGalleryExternalUrl(item.path)) {
      return hostOfUrl(item.path);
    }
    return mediaDisplayName(item.path);
  }

  private fallbackCaptionWeight(item: ReplyGalleryItem): FontWeight {
    if (item.detail.length > 0) return FontWeight.Medium;
    return item.caption.length > CAPTION_BOLD_LIMIT ? FontWeight.Normal : FontWeight.Medium;
  }

  private openFallbackItem(item: ReplyGalleryItem): void {
    if (isGalleryExternalUrl(item.path)) {
      askLinkConfirmation(item.path);
      return;
    }
    if (this.onOpenImage !== undefined) {
      this.onOpenImage(item.path);
    }
  }

  private tileKey(item: ReplyGalleryItem, index: number): string {
    return `${index}:${item.path}:${item.caption}:${item.detail}`;
  }

  @Builder
  private FallbackRows() {
    Column({ space: 0 }) {
      ForEach(this.galleryItems, (item: ReplyGalleryItem, index: number) => {
        if (index > 0) {
          Divider().color(this.palette.lineSubtle).width('100%');
        }
        Row({ space: 10 }) {
          YuyuIcon({
            icon: isGalleryExternalUrl(item.path) ? 'globe' : 'artifacts',
            iconSize: 15,
            tint: this.palette.ink3,
          }).accessibilityLevel('no-hide-descendants');
          Column({ space: 2 }) {
            Text(this.fallbackRowLabel(item))
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .decoration({ type: TextDecorationType.Underline, color: this.palette.lineStrong })
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            if (item.caption.length > 0) {
              Text(item.caption)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontWeight(this.fallbackCaptionWeight(item))
                .fontColor(this.palette.ink2)
                .maxLines(2)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            if (item.detail.length > 0) {
              Text(item.detail)
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);
        }
        .width('100%')
        .constraintSize({ minHeight: 48 })
        .padding({ top: 8, bottom: 8 })
        .alignItems(VerticalAlign.Top)
        .accessibilityGroup(true)
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .onClick((): void => {
          this.openFallbackItem(item);
        });
      }, (item: ReplyGalleryItem, index: number): string => this.tileKey(item, index));
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  build() {
    Column({ space: 10 }) {
      if (this.galleryTitle.length > 0) {
        Row({ space: 8 }) {
          Text(this.galleryTitle)
            .fontFamily(themeProseFontFamily('system'))
            .fontSize(scaledFont(15, this.textSizeIndex))
            .lineHeight(scaledFont(21, this.textSizeIndex))
            .fontWeight(600)
            .fontColor(this.palette.ink)
            .copyOption(CopyOptions.LocalDevice)
            .layoutWeight(1);
          if (!this.galleryDone && this.galleryItems.length > 0) {
            TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 12 });
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);
      }

      if (this.galleryItems.length === 0) {
        Stack({ alignContent: Alignment.Center }) {
          TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 16 });
        }
        .width('100%')
        .height(120)
        .backgroundColor(this.palette.subtle)
        .border({ width: 0.5, color: this.palette.line })
        .borderRadius(10);
      } else if (this.loader === undefined) {
        this.FallbackRows();
      } else if (this.galleryItems.length === 1) {
        ReplyGalleryTile({
          itemPath: this.galleryItems[0].path,
          caption: this.galleryItems[0].caption,
          detail: this.galleryItems[0].detail,
          single: true,
          stageHeightVp: SINGLE_STAGE_HEIGHT_VP,
          tileWidthVp: MULTI_TILE_WIDTH_VP,
          palette: this.palette,
          language: this.language,
          textSizeIndex: this.textSizeIndex,
          galleryOnline: this.galleryOnline,
          loader: this.loader,
          onOpenImage: this.onOpenImage,
        });
      } else {
        Scroll() {
          Row({ space: 10 }) {
            ForEach(this.galleryItems, (item: ReplyGalleryItem) => {
              ReplyGalleryTile({
                itemPath: item.path,
                caption: item.caption,
                detail: item.detail,
                single: false,
                stageHeightVp: MULTI_STAGE_HEIGHT_VP,
                tileWidthVp: MULTI_TILE_WIDTH_VP,
                palette: this.palette,
                language: this.language,
                textSizeIndex: this.textSizeIndex,
                galleryOnline: this.galleryOnline,
                loader: this.loader,
                onOpenImage: this.onOpenImage,
              });
            }, (item: ReplyGalleryItem, index: number): string => this.tileKey(item, index));
          }
          .alignItems(VerticalAlign.Top);
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .align(Alignment.Start)
        .width('100%');
      }

      if (this.galleryNote.length > 0) {
        Text(this.galleryNote)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .lineHeight(scaledFont(18, this.textSizeIndex))
          .fontColor(this.palette.threadMuted)
          .copyOption(CopyOptions.LocalDevice)
          .width('100%');
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding(14)
    .borderRadius(14)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line });
  }
}
