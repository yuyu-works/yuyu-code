// Dedicated native ArkUI viewers for Document, Slides (8 layouts + pager + thumbnails + presenter notes),
// and Canvas (multi-sheet switcher + dot grid + pan/pinch camera + CanvasNotes overlay + Focus mode).

import { common } from '@kit.AbilityKit';
import { display, window } from '@kit.ArkUI';
import { webview } from '@kit.ArkWeb';
import { image } from '@kit.ImageKit';
import { util } from '@kit.ArkTS';
import {
  buildArtifactCsp,
  buildArtifactFrameUrl,
  buildCanvasContentSignature,
  canvasNoteColorHex,
  CANVAS_LOW_MEMORY_PAUSE_MS,
  CANVAS_STILL_RELEASE_DELAY_MS,
  clampAutoOpenCountForRetry,
  clampCanvasPageIndex,
  computeCanvasSnapshotRequestSize,
  computeCanvasStillSize,
  DEFAULT_SHEET_COL_WIDTH,
  DEFAULT_SHEET_ROW_HEIGHT,
  formatSheetCellValue,
  isCanvasGenerationCurrent,
  isCanvasStillUniformPixels,
  isHostOfflineErrorCode,
  isTextArtifactMime,
  normalizeArtifactMimeType,
  parseArtifactPlace,
  parseCanvasDocument,
  parseMarkdown,
  parseSlidesDeck,
  parseWorkbookDocument,
  planCanvasReconnectRetries,
  planCanvasStillTrim,
  prepareCanvasFrameHtml,
  resolveArtifactServedPath,
  resolveCanvasInitialTarget,
  resolveCanvasNoteEndpoints,
  resolveDocumentTargetBlockIndex,
  resolveInFlightCanvasCapture,
  resolveSheetInitialTarget,
  resolveSlideInitialIndex,
  selectLiveCanvasFrames,
  selectNextCanvasCapture,
  shouldRetryUniformCanvasStill,
  sheetColumnName,
  SLIDE_DARK_PALETTE,
  SLIDE_LIGHT_PALETTE,
  toExactArrayBuffer,
  utf8Decode,
} from '@yuyu/kit';
import type {
  ArtifactSummary,
  CanvasDocumentModel,
  CanvasFrameRect,
  CanvasNote,
  CanvasPageFrame,
  CanvasSheet,
  CanvasStillEntry,
  CanvasStillSize,
  CanvasViewport,
  MarkdownBlock,
  MarkdownSpan,
  SheetCellRange,
  SheetCellStyle,
  SheetModel,
  SheetResolvedCell,
  SlideBulletItem,
  SlideColumnItem,
  SlideElement,
  SlideItem,
  SlidePalette,
  SlidesDeck,
  SlideStatItem,
  WorkbookModel,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { HostCallError } from '../state/HostSessions';
import { CANVAS_MEMORY_TRIM_KEY, HOST_FOREGROUND_KEY, WINDOW_HEIGHT_KEY, WINDOW_WIDTH_KEY } from '../entryability/EntryAbility';
import { friendlyErrorWords } from '../state/ErrorWords';
import type { ArtifactContent, ArtifactFile } from '../state/LiveSessions';
import {
  fitSlideSize,
  SLIDE_TYPOGRAPHY,
  slideElementTextFontPx,
  slideFontVpStr,
  slideLineHeightVpStr,
  slideTableFontPx,
  slideVp,
} from '../state/SlideViewerLayout';
import type { SlideFittedSize } from '../state/SlideViewerLayout';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { artifactCopy } from '../theme/ArtifactStrings';
import { MONO_FONT_FAMILY, SERIF_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { artifactFrameLoadFailedText } from '../yuyu/YuyuArtifactLinkText';
import { YuyuIcon } from './YuyuIcon';
import { MarkdownText } from './MarkdownText';
import { TurnDots } from './TurnDots';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';

// MARK: - 1. Native Document Viewer (`DocumentViewer.swift`)

@Component
export struct ArtifactDocumentViewer {
  @ObjectLink store: AppStore;
  @Prop art: ArtifactSummary;
  @Prop @Watch('onVersionChanged') version: number = 1;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop showSource: boolean = false;
  @Prop initialPlace: string = '';
  @State private loading: boolean = true;
  @State private errorText: string = '';
  @State private rawSource: string = '';
  @State private titleHeading: string = '';
  @State private blocks: MarkdownBlock[] = [];
  @State private anchorBlockIndex: number = -1;
  private scroller: Scroller = new Scroller();
  private markdownOffsetY: number = 0;
  private pendingAnchorY: number = -1;
  private scrolledAnchorKey: string = '';
  onScrollDelta?: (delta: number) => void;
  onOpenArtifactLink?: (rawUrl: string) => void;
  onSourceOffline?: () => void;

  aboutToAppear(): void {
    void this.loadDoc();
  }

  onVersionChanged(): void {
    void this.loadDoc();
  }

  private applyAnchorScroll(): void {
    if (this.anchorBlockIndex < 0 || this.pendingAnchorY < 0 || this.initialPlace.length === 0) return;
    if (this.scrolledAnchorKey === this.initialPlace) return;
    this.scrolledAnchorKey = this.initialPlace;
    const targetY = Math.max(0, this.markdownOffsetY + this.pendingAnchorY);
    this.scroller.scrollTo({ xOffset: 0, yOffset: targetY });
  }

  private async loadDoc(): Promise<void> {
    this.loading = true;
    this.errorText = '';
    this.pendingAnchorY = -1;
    try {
      const targetArt: ArtifactSummary = {
        id: this.art.id,
        title: this.art.title,
        hostId: this.art.hostId,
        hostName: this.art.hostName,
        kind: this.art.kind,
        version: this.version,
        project: this.art.project,
        sessionId: this.art.sessionId,
        writing: this.art.writing,
        updatedAt: this.art.updatedAt,
        deliverableSourceHostId: this.art.deliverableSourceHostId,
        deliverableSessionId: this.art.deliverableSessionId,
      };
      const bytes = await this.store.readArtifactFile(targetArt, 'document.md');
      const source = utf8Decode(bytes);
      this.rawSource = source;
      const parsed = parseMarkdown(source, { allowReplyCards: false });
      const rawTarget = this.initialPlace.length > 0 && this.scrolledAnchorKey !== this.initialPlace
        ? resolveDocumentTargetBlockIndex(parsed, parseArtifactPlace(this.initialPlace))
        : null;
      if (parsed.length > 0 && parsed[0].kind === 'heading' && parsed[0].level === 1) {
        this.titleHeading = parsed[0].spans.map((s: MarkdownSpan): string => s.text).join('');
        this.blocks = parsed.slice(1);
        this.anchorBlockIndex = rawTarget !== null && rawTarget > 0 ? rawTarget - 1 : -1;
      } else {
        this.titleHeading = this.art.title;
        this.blocks = parsed;
        this.anchorBlockIndex = rawTarget !== null ? rawTarget : -1;
      }
    } catch (err) {
      if (err instanceof HostCallError && isHostOfflineErrorCode(err.code) && this.onSourceOffline !== undefined) {
        this.onSourceOffline();
        return;
      }
      this.errorText = friendlyErrorWords(err, this.language);
    } finally {
      this.loading = false;
    }
  }

  private byline(): string {
    const zh = this.language === 'zh-CN';
    return `${zh ? '文档' : 'Document'} · v${this.version}${this.art.hostName.length > 0 ? ' · ' + this.art.hostName : ''}`;
  }

  build() {
    if (this.loading) {
      Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 22 }); }
        .width('100%').height('100%').justifyContent(FlexAlign.Center).backgroundColor(this.palette.desk);
    } else if (this.errorText.length > 0) {
      Column({ space: 10 }) {
        Text(this.errorText).fontSize(14).fontColor(this.palette.danger);
        Button(this.language === 'zh-CN' ? '重试' : 'Retry').height(34).onClick((): void => { void this.loadDoc(); });
      }.width('100%').height('100%').justifyContent(FlexAlign.Center).backgroundColor(this.palette.desk);
    } else {
      Scroll(this.scroller) {
        Column() {
          Column({ space: 12 }) {
            if (this.showSource) {
              Text(this.rawSource)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink)
                .copyOption(CopyOptions.LocalDevice)
                .width('100%');
            } else {
              if (this.titleHeading.length > 0) {
                Text(this.titleHeading)
                  .fontSize(scaledFont(23, this.store.textSizeIndex))
                  .fontFamily(SERIF_FONT_FAMILY)
                  .fontWeight(600)
                  .fontColor(this.palette.ink)
                  .width('100%');
                Text(this.byline())
                  .fontSize(12)
                  .fontColor(this.palette.ink3)
                  .width('100%')
                  .margin({ bottom: 6 });
              }
              Column() {
                MarkdownText({
                  blocks: this.blocks,
                  palette: this.palette,
                  language: this.language,
                  textSizeIndex: this.store.textSizeIndex,
                  isDark: this.isDark,
                  scrollAnchorIndex: this.anchorBlockIndex,
                  onAnchorPosition: (yOffsetVp: number): void => {
                    this.pendingAnchorY = yOffsetVp;
                    this.applyAnchorScroll();
                  },
                  onOpenArtifactLink: this.onOpenArtifactLink,
                });
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start)
              .onAreaChange((_oldArea: Area, nextArea: Area): void => {
                const rawY = nextArea.position.y;
                const y = typeof rawY === 'number' ? rawY : (typeof rawY === 'string' ? Number(rawY) : NaN);
                if (Number.isFinite(y)) {
                  this.markdownOffsetY = y + 12;
                  this.applyAnchorScroll();
                }
              });
            }
          }
          .width('100%')
          .constraintSize({ maxWidth: 672 })
          .padding({ left: 22, right: 22, top: 26, bottom: 48 })
          .backgroundColor(this.isDark ? '#1D1E22' : '#FFFFFF')
          .borderRadius(8)
          .border({ width: 0.5, color: this.palette.line })
          .shadow({ radius: 10, color: '#1A000000', offsetX: 0, offsetY: 4 });
        }
        .width('100%')
        .alignItems(HorizontalAlign.Center)
        .padding({ left: 12, right: 12, top: 12, bottom: 90 });
      }
      .align(Alignment.Top)
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.desk)
      .onDidScroll((_x: number, y: number): void => {
        if (this.onScrollDelta !== undefined) this.onScrollDelta(y);
      });
    }
  }
}

// MARK: - 2. Native Slides Viewer (`SlidesViewer.swift` — 8 layouts + pager + thumbnails + presenter notes)

@Component
export struct ArtifactSlidesViewer {
  @ObjectLink store: AppStore;
  @Prop art: ArtifactSummary;
  @Prop @Watch('onVersionChanged') version: number = 1;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop initialPlace: string = '';
  @StorageProp(WINDOW_WIDTH_KEY) private windowWidth: number = 390;
  @StorageProp(WINDOW_HEIGHT_KEY) private windowHeight: number = 844;
  @State private loading: boolean = true;
  @State private errorText: string = '';
  @State private deck: SlidesDeck | null = null;
  @State private currentIndex: number = 0;
  @State private showNotes: boolean = false;
  @State private imageUrls: Record<string, string> = {};
  @State private imageRev: number = 0;
  @State private stageWidth: number = 0;
  @State private stageHeight: number = 0;
  private swiperController: SwiperController = new SwiperController();
  private thumbScroller: Scroller = new Scroller();
  private appliedInitialPlace: string = '';
  onSourceOffline?: () => void;

  aboutToAppear(): void {
    void this.applySlidesOrientation(true);
    void this.loadDeck();
  }

  aboutToDisappear(): void {
    void this.applySlidesOrientation(false);
  }

  onVersionChanged(): void {
    void this.loadDeck();
  }

  private async applySlidesOrientation(allowLandscape: boolean): Promise<void> {
    try {
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
      if (ctx === undefined) return;
      const win = await window.getLastWindow(ctx);
      await win.setPreferredOrientation(
        allowLandscape ? window.Orientation.AUTO_ROTATION_RESTRICTED : window.Orientation.UNSPECIFIED,
      );
    } catch {
      // Ignore orientation failures on devices that lock window orientation.
    }
  }

  private slideHeadingText(slide: SlideItem): string {
    return slide.heading ?? slide.title ?? '';
  }

  private copy() {
    return artifactCopy(this.language);
  }

  private isLandscape(): boolean {
    return this.windowWidth > this.windowHeight;
  }

  private async loadDeck(): Promise<void> {
    this.loading = true;
    this.errorText = '';
    this.imageUrls = {};
    try {
      const targetArt: ArtifactSummary = {
        id: this.art.id,
        title: this.art.title,
        hostId: this.art.hostId,
        hostName: this.art.hostName,
        kind: this.art.kind,
        version: this.version,
        project: this.art.project,
        sessionId: this.art.sessionId,
        writing: this.art.writing,
        updatedAt: this.art.updatedAt,
        deliverableSourceHostId: this.art.deliverableSourceHostId,
        deliverableSessionId: this.art.deliverableSessionId,
      };
      const bytes = await this.store.readArtifactFile(targetArt, 'slides.json');
      const parsed = parseSlidesDeck(utf8Decode(bytes));
      if (parsed === null || parsed.slides.length === 0) {
        this.errorText = this.language === 'zh-CN' ? '无法读取幻灯片内容' : 'Could not parse slides';
      } else {
        this.deck = parsed;
        if (this.initialPlace.length > 0 && this.appliedInitialPlace !== this.initialPlace) {
          this.appliedInitialPlace = this.initialPlace;
          this.currentIndex = resolveSlideInitialIndex(parsed, parseArtifactPlace(this.initialPlace));
        } else if (this.currentIndex >= parsed.slides.length) {
          this.currentIndex = 0;
        }
        void this.loadSlideImages(targetArt, parsed);
      }
    } catch (err) {
      if (err instanceof HostCallError && isHostOfflineErrorCode(err.code) && this.onSourceOffline !== undefined) {
        this.onSourceOffline();
        return;
      }
      this.errorText = friendlyErrorWords(err, this.language);
    } finally {
      this.loading = false;
    }
  }

  private async loadSlideImages(targetArt: ArtifactSummary, parsed: SlidesDeck): Promise<void> {
    const paths = new Set<string>();
    for (let i = 0; i < parsed.slides.length; i++) {
      const s = parsed.slides[i];
      if (s.image !== undefined && s.image.length > 0 && !s.image.startsWith('data:')) {
        paths.add(s.image);
      }
      const els = s.elements ?? [];
      for (let j = 0; j < els.length; j++) {
        const img = els[j].image;
        if (img !== undefined && img.length > 0 && !img.startsWith('data:')) {
          paths.add(img);
        }
      }
    }
    if (paths.size === 0) return;
    const base64 = new util.Base64Helper();
    const next: Record<string, string> = {};
    for (const rawPath of paths) {
      try {
        const bytes = await this.store.readArtifactFile(targetArt, rawPath);
        const mime = normalizeArtifactMimeType(undefined, rawPath);
        const encoded = base64.encodeToStringSync(bytes);
        next[rawPath] = `data:${mime};base64,${encoded}`;
      } catch {
        // Leave missing image path unresolved so alt fallback displays cleanly.
      }
    }
    this.imageUrls = next;
    this.imageRev++;
  }

  private resolveSlideImage(rawPath?: string): string {
    const _rev = this.imageRev;
    void _rev;
    if (rawPath === undefined || rawPath.length === 0) return '';
    if (rawPath.startsWith('data:')) return rawPath;
    return this.imageUrls[rawPath] ?? '';
  }

  private slideBaseWidth(): number {
    return this.deck?.aspect === '4:3' ? 960 : 1280;
  }

  private slideBaseHeight(): number {
    return 720;
  }

  private mainFitted(): SlideFittedSize {
    const landscape = this.isLandscape();
    const padX = landscape ? 12 : 14;
    const padY = landscape ? 6 : 10;
    const rawW = this.stageWidth > 0 ? this.stageWidth : this.windowWidth;
    const rawH = this.stageHeight > 0
      ? this.stageHeight
      : Math.max(160, this.windowHeight - (landscape ? 110 : 250));
    return fitSlideSize(
      Math.max(0, rawW - padX * 2),
      Math.max(0, rawH - padY * 2),
      this.slideBaseWidth(),
      this.slideBaseHeight(),
    );
  }

  private thumbFitted(): SlideFittedSize {
    const thumbW = this.isLandscape() ? 72 : 92;
    return fitSlideSize(thumbW, thumbW, this.slideBaseWidth(), this.slideBaseHeight());
  }

  private elementFontPx(el: SlideElement): number {
    return slideElementTextFontPx(el.size);
  }

  private elementTableFontPx(el: SlideElement): number {
    return slideTableFontPx(el.size, (el.rows ?? []).length, true);
  }

  private layoutTableFontPx(slide: SlideItem): number {
    return slideTableFontPx(undefined, slide.rows.length, false);
  }

  private elementDisplayText(el: SlideElement): string {
    const raw = el.text ?? '';
    if (el.bullets !== true) return raw;
    return raw
      .split('\n')
      .map((line: string): string => (line.trim().length > 0 ? `• ${line}` : line))
      .join('\n');
  }

  private elementTextAlign(
    align: 'left' | 'center' | 'right' | undefined,
    fallback: TextAlign = TextAlign.Start,
  ): TextAlign {
    if (align === 'center') return TextAlign.Center;
    if (align === 'right') return TextAlign.End;
    if (align === 'left') return TextAlign.Start;
    return fallback;
  }

  private elementHorizAlign(
    align: 'left' | 'center' | 'right' | undefined,
    fallback: HorizontalAlign = HorizontalAlign.Start,
  ): HorizontalAlign {
    if (align === 'center') return HorizontalAlign.Center;
    if (align === 'right') return HorizontalAlign.End;
    if (align === 'left') return HorizontalAlign.Start;
    return fallback;
  }

  private elementFlexAlign(
    valign: 'top' | 'middle' | 'bottom' | undefined,
    fallback: FlexAlign = FlexAlign.Start,
  ): FlexAlign {
    if (valign === 'middle') return FlexAlign.Center;
    if (valign === 'bottom') return FlexAlign.End;
    if (valign === 'top') return FlexAlign.Start;
    return fallback;
  }

  private shapeBorderRadius(shape: string | undefined, scale: number): number {
    if (shape === 'ellipse') return 9999;
    if (shape === 'rect') return 0;
    return slideVp(12, scale);
  }

  private tableCellPadding(fontPx: number, scale: number): Padding {
    const padV = slideVp(fontPx * 0.35, scale);
    const padH = slideVp(fontPx * 0.6, scale);
    return { top: padV, bottom: padV, left: padH, right: padH };
  }

  private shapeTextPadding(el: SlideElement, scale: number): Padding {
    const fontPx = this.elementFontPx(el);
    const padV = slideVp(fontPx * 0.2, scale);
    const padH = slideVp(fontPx * 0.4, scale);
    return { top: padV, bottom: padV, left: padH, right: padH };
  }

  private slideCardPadding(scale: number): Padding {
    return {
      top: slideVp(SLIDE_TYPOGRAPHY.SLIDE_PAD_TOP_PX, scale),
      bottom: slideVp(SLIDE_TYPOGRAPHY.SLIDE_PAD_BOTTOM_PX, scale),
      left: slideVp(SLIDE_TYPOGRAPHY.SLIDE_PAD_HORIZONTAL_PX, scale),
      right: slideVp(SLIDE_TYPOGRAPHY.SLIDE_PAD_HORIZONTAL_PX, scale),
    };
  }

  private slidePal(): SlidePalette {
    return this.deck?.theme === 'dark' ? SLIDE_DARK_PALETTE : SLIDE_LIGHT_PALETTE;
  }

  private currentSlide(): SlideItem | undefined {
    return this.deck?.slides[this.currentIndex];
  }

  @Builder
  private SlideElementView(el: SlideElement, elIndex: number, pal: SlidePalette, scale: number) {
    if (el.type === 'text') {
      Column() {
        Text(this.elementDisplayText(el))
          .fontSize(slideFontVpStr(this.elementFontPx(el), scale))
          .lineHeight(slideLineHeightVpStr(this.elementFontPx(el), scale, SLIDE_TYPOGRAPHY.ELEMENT_TEXT_LINE_HEIGHT))
          .minFontScale(1)
          .maxFontScale(1)
          .fontWeight(el.role === 'title' || el.bold === true ? FontWeight.Bold : FontWeight.Normal)
          .fontStyle(el.italic === true ? FontStyle.Italic : FontStyle.Normal)
          .fontColor(el.color ?? pal.text)
          .textAlign(this.elementTextAlign(el.align, TextAlign.Start))
          .width('100%');
      }
      .justifyContent(this.elementFlexAlign(el.valign, FlexAlign.Start))
      .alignItems(this.elementHorizAlign(el.align, HorizontalAlign.Start))
      .width(slideVp(el.w, scale))
      .height(slideVp(el.h, scale))
      .position({ x: slideVp(el.x, scale), y: slideVp(el.y, scale) });
    } else if (el.type === 'image') {
      if (this.resolveSlideImage(el.image).length > 0) {
        Image(this.resolveSlideImage(el.image))
          .objectFit(ImageFit.Contain)
          .borderRadius(slideVp(6, scale))
          .width(slideVp(el.w, scale))
          .height(slideVp(el.h, scale))
          .position({ x: slideVp(el.x, scale), y: slideVp(el.y, scale) });
      } else {
        Column() {
          YuyuIcon({ icon: 'artifacts', iconSize: Math.max(4, slideVp(32, scale)), tint: pal.muted });
        }
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
        .backgroundColor(pal.surface)
        .borderRadius(slideVp(6, scale))
        .width(slideVp(el.w, scale))
        .height(slideVp(el.h, scale))
        .position({ x: slideVp(el.x, scale), y: slideVp(el.y, scale) });
      }
    } else if (el.type === 'shape') {
      if (el.shape === 'line') {
        Column() {
          Row()
            .width('100%')
            .height(Math.max(0.5, slideVp(2, scale)))
            .backgroundColor(el.line ?? el.fill ?? pal.line);
        }
        .justifyContent(FlexAlign.Center)
        .width(slideVp(el.w, scale))
        .height(Math.max(1, slideVp(el.h, scale)))
        .position({ x: slideVp(el.x, scale), y: slideVp(el.y, scale) });
      } else {
        Column() {
          if (el.text !== undefined && el.text.length > 0) {
            Text(el.text)
              .fontSize(slideFontVpStr(this.elementFontPx(el), scale))
              .lineHeight(slideLineHeightVpStr(this.elementFontPx(el), scale, SLIDE_TYPOGRAPHY.ELEMENT_TEXT_LINE_HEIGHT))
              .minFontScale(1)
              .maxFontScale(1)
              .fontWeight(el.bold === true ? FontWeight.Bold : FontWeight.Normal)
              .fontStyle(el.italic === true ? FontStyle.Italic : FontStyle.Normal)
              .fontColor(el.color ?? pal.text)
              .textAlign(this.elementTextAlign(el.align, TextAlign.Center))
              .padding(this.shapeTextPadding(el, scale))
              .width('100%');
          }
        }
        .justifyContent(this.elementFlexAlign(el.valign, FlexAlign.Center))
        .alignItems(this.elementHorizAlign(el.align, HorizontalAlign.Center))
        .backgroundColor(el.fill ?? pal.surface)
        .border({ width: el.line !== undefined ? Math.max(0.5, slideVp(2, scale)) : 0, color: el.line ?? Color.Transparent })
        .borderRadius(this.shapeBorderRadius(el.shape, scale))
        .width(slideVp(el.w, scale))
        .height(slideVp(el.h, scale))
        .position({ x: slideVp(el.x, scale), y: slideVp(el.y, scale) });
      }
    } else if (el.type === 'table') {
      Column({ space: 0 }) {
        ForEach(el.rows ?? [], (r: string[], ri: number) => {
          Row() {
            ForEach(r, (cell: string, ci: number) => {
              Text(cell)
                .fontSize(slideFontVpStr(this.elementTableFontPx(el), scale))
                .lineHeight(slideLineHeightVpStr(this.elementTableFontPx(el), scale, SLIDE_TYPOGRAPHY.TABLE_LINE_HEIGHT))
                .minFontScale(1)
                .maxFontScale(1)
                .fontWeight(ri === 0 ? FontWeight.Medium : FontWeight.Normal)
                .fontColor(pal.text)
                .layoutWeight(1)
                .padding(this.tableCellPadding(this.elementTableFontPx(el), scale));
            }, (_c: string, ci: number): string => `el-${elIndex}-c-${ri}-${ci}`);
          }
          .width('100%')
          .alignItems(VerticalAlign.Top)
          .backgroundColor(ri === 0 ? pal.surface : Color.Transparent)
          .border({ width: { bottom: Math.max(0.5, slideVp(1, scale)) }, color: pal.line });
        }, (_r: string[], ri: number): string => `el-${elIndex}-r-${ri}`);
      }
      .clip(true)
      .border({ width: Math.max(0.5, slideVp(1, scale)), color: pal.line })
      .borderRadius(slideVp(6, scale))
      .width(slideVp(el.w, scale))
      .height(slideVp(el.h, scale))
      .position({ x: slideVp(el.x, scale), y: slideVp(el.y, scale) });
    }
  }

  @Builder
  private SlideCard(slide: SlideItem, pal: SlidePalette, fitted: SlideFittedSize, isThumb: boolean) {
    Stack({ alignContent: Alignment.TopStart }) {
      if (slide.layout !== 'blank') {
        Column({ space: 0 }) {
          if (slide.layout === 'title' || slide.layout === 'section') {
            Column({ space: slideVp(SLIDE_TYPOGRAPHY.COVER_GAP_PX, fitted.scale) }) {
              Row()
                .width(slideVp(SLIDE_TYPOGRAPHY.ACCENT_WIDTH_PX, fitted.scale))
                .height(Math.max(1, slideVp(SLIDE_TYPOGRAPHY.ACCENT_HEIGHT_PX, fitted.scale)))
                .borderRadius(slideVp(4, fitted.scale))
                .backgroundColor(pal.accent);
              Text(slide.title ?? slide.heading ?? '')
                .fontSize(slideFontVpStr(
                  slide.layout === 'title' ? SLIDE_TYPOGRAPHY.LAYOUT_COVER_TITLE_PX : SLIDE_TYPOGRAPHY.LAYOUT_SECTION_TITLE_PX,
                  fitted.scale,
                ))
                .lineHeight(slideLineHeightVpStr(
                  slide.layout === 'title' ? SLIDE_TYPOGRAPHY.LAYOUT_COVER_TITLE_PX : SLIDE_TYPOGRAPHY.LAYOUT_SECTION_TITLE_PX,
                  fitted.scale,
                  SLIDE_TYPOGRAPHY.DISPLAY_LINE_HEIGHT,
                ))
                .minFontScale(1)
                .maxFontScale(1)
                .fontWeight(FontWeight.Bold)
                .fontColor(pal.text)
                .width('100%');
              if (slide.subtitle !== undefined && slide.subtitle.length > 0) {
                Text(slide.subtitle)
                  .fontSize(slideFontVpStr(SLIDE_TYPOGRAPHY.LAYOUT_SUBTITLE_PX, fitted.scale))
                  .lineHeight(slideLineHeightVpStr(SLIDE_TYPOGRAPHY.LAYOUT_SUBTITLE_PX, fitted.scale, SLIDE_TYPOGRAPHY.BASE_LINE_HEIGHT))
                  .minFontScale(1)
                  .maxFontScale(1)
                  .fontColor(pal.muted)
                  .width('100%');
              }
            }
            .alignItems(HorizontalAlign.Start)
            .justifyContent(FlexAlign.Center)
            .layoutWeight(1)
            .width('100%');
          } else if (slide.layout === 'quote') {
            Column({ space: slideVp(SLIDE_TYPOGRAPHY.QUOTE_GAP_PX, fitted.scale) }) {
              Text(`“${slide.quote ?? ''}”`)
                .fontSize(slideFontVpStr(SLIDE_TYPOGRAPHY.LAYOUT_QUOTE_PX, fitted.scale))
                .lineHeight(slideLineHeightVpStr(SLIDE_TYPOGRAPHY.LAYOUT_QUOTE_PX, fitted.scale, SLIDE_TYPOGRAPHY.QUOTE_LINE_HEIGHT))
                .minFontScale(1)
                .maxFontScale(1)
                .fontStyle(FontStyle.Italic)
                .fontColor(pal.text)
                .textAlign(TextAlign.Center)
                .width('100%');
              if (slide.attribution !== undefined && slide.attribution.length > 0) {
                Text(`— ${slide.attribution}`)
                  .fontSize(slideFontVpStr(SLIDE_TYPOGRAPHY.LAYOUT_ATTRIBUTION_PX, fitted.scale))
                  .lineHeight(slideLineHeightVpStr(SLIDE_TYPOGRAPHY.LAYOUT_ATTRIBUTION_PX, fitted.scale, SLIDE_TYPOGRAPHY.BASE_LINE_HEIGHT))
                  .minFontScale(1)
                  .maxFontScale(1)
                  .fontColor(pal.muted)
                  .textAlign(TextAlign.Center)
                  .width('100%');
              }
            }
            .padding({
              left: slideVp(SLIDE_TYPOGRAPHY.QUOTE_MARGIN_X_PX, fitted.scale),
              right: slideVp(SLIDE_TYPOGRAPHY.QUOTE_MARGIN_X_PX, fitted.scale),
            })
            .justifyContent(FlexAlign.Center)
            .alignItems(HorizontalAlign.Center)
            .layoutWeight(1)
            .width('100%');
          } else if (slide.layout === 'stats') {
            Column({ space: 0 }) {
              if (this.slideHeadingText(slide).length > 0) {
                Text(this.slideHeadingText(slide))
                  .fontSize(slideFontVpStr(SLIDE_TYPOGRAPHY.LAYOUT_TITLE_PX, fitted.scale))
                  .lineHeight(slideLineHeightVpStr(SLIDE_TYPOGRAPHY.LAYOUT_TITLE_PX, fitted.scale, SLIDE_TYPOGRAPHY.TITLE_LINE_HEIGHT))
                  .minFontScale(1)
                  .maxFontScale(1)
                  .fontWeight(FontWeight.Bold)
                  .fontColor(pal.text)
                  .width('100%')
                  .margin({ bottom: slideVp(SLIDE_TYPOGRAPHY.TITLE_MARGIN_BOTTOM_PX, fitted.scale) });
              }
              Row({ space: slideVp(SLIDE_TYPOGRAPHY.BODY_GAP_PX, fitted.scale) }) {
                ForEach(slide.stats, (st: SlideStatItem, idx: number) => {
                  Column({ space: slideVp(SLIDE_TYPOGRAPHY.STAT_GAP_PX, fitted.scale) }) {
                    Text(st.value)
                      .fontSize(slideFontVpStr(SLIDE_TYPOGRAPHY.LAYOUT_STAT_VALUE_PX, fitted.scale))
                      .lineHeight(slideLineHeightVpStr(SLIDE_TYPOGRAPHY.LAYOUT_STAT_VALUE_PX, fitted.scale, SLIDE_TYPOGRAPHY.STAT_VALUE_LINE_HEIGHT))
                      .minFontScale(1)
                      .maxFontScale(1)
                      .fontWeight(FontWeight.Bold)
                      .fontColor(pal.accent)
                      .textAlign(TextAlign.Center);
                    if (st.label !== undefined) {
                      Text(st.label)
                        .fontSize(slideFontVpStr(SLIDE_TYPOGRAPHY.LAYOUT_STAT_LABEL_PX, fitted.scale))
                        .lineHeight(slideLineHeightVpStr(SLIDE_TYPOGRAPHY.LAYOUT_STAT_LABEL_PX, fitted.scale, SLIDE_TYPOGRAPHY.BASE_LINE_HEIGHT))
                        .minFontScale(1)
                        .maxFontScale(1)
                        .fontColor(pal.muted)
                        .textAlign(TextAlign.Center);
                    }
                  }.layoutWeight(1).alignItems(HorizontalAlign.Center);
                }, (_st: SlideStatItem, idx: number): string => `st-${idx}`);
              }.width('100%').layoutWeight(1).alignItems(VerticalAlign.Center);
            }.layoutWeight(1).width('100%');
          } else if (slide.layout === 'two-column') {
            Column({ space: 0 }) {
              if (this.slideHeadingText(slide).length > 0) {
                Text(this.slideHeadingText(slide))
                  .fontSize(slideFontVpStr(SLIDE_TYPOGRAPHY.LAYOUT_TITLE_PX, fitted.scale))
                  .lineHeight(slideLineHeightVpStr(SLIDE_TYPOGRAPHY.LAYOUT_TITLE_PX, fitted.scale, SLIDE_TYPOGRAPHY.TITLE_LINE_HEIGHT))
                  .minFontScale(1)
                  .maxFontScale(1)
                  .fontWeight(FontWeight.Bold)
                  .fontColor(pal.text)
                  .width('100%')
                  .margin({ bottom: slideVp(SLIDE_TYPOGRAPHY.TITLE_MARGIN_BOTTOM_PX, fitted.scale) });
              }
              Row({ space: slideVp(SLIDE_TYPOGRAPHY.BODY_GAP_PX, fitted.scale) }) {
                ForEach(slide.columns.slice(0, 2), (col: SlideColumnItem, ci: number) => {
                  Column({ space: slideVp(SLIDE_TYPOGRAPHY.COLUMN_GAP_PX, fitted.scale) }) {
                    if (col.heading !== undefined) {
                      Text(col.heading)
                        .fontSize(slideFontVpStr(SLIDE_TYPOGRAPHY.LAYOUT_COLUMN_HEADING_PX, fitted.scale))
                        .lineHeight(slideLineHeightVpStr(SLIDE_TYPOGRAPHY.LAYOUT_COLUMN_HEADING_PX, fitted.scale, SLIDE_TYPOGRAPHY.BASE_LINE_HEIGHT))
                        .minFontScale(1)
                        .maxFontScale(1)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(pal.text)
                        .width('100%');
                    }
                    if (col.text !== undefined) {
                      Text(col.text)
                        .fontSize(slideFontVpStr(SLIDE_TYPOGRAPHY.LAYOUT_COLUMN_TEXT_PX, fitted.scale))
                        .lineHeight(slideLineHeightVpStr(SLIDE_TYPOGRAPHY.LAYOUT_COLUMN_TEXT_PX, fitted.scale, SLIDE_TYPOGRAPHY.BASE_LINE_HEIGHT))
                        .minFontScale(1)
                        .maxFontScale(1)
                        .fontColor(pal.muted)
                        .width('100%');
                    }
                    ForEach(col.bullets, (b: SlideBulletItem, bi: number) => {
                      Column({ space: slideVp(SLIDE_TYPOGRAPHY.LAYOUT_SUB_BULLET_PX * 0.3, fitted.scale) }) {
                        Row({ space: slideVp(12, fitted.scale) }) {
                          Text('•')
                            .fontSize(slideFontVpStr(SLIDE_TYPOGRAPHY.LAYOUT_BULLET_PX, fitted.scale))
                            .lineHeight(slideLineHeightVpStr(SLIDE_TYPOGRAPHY.LAYOUT_BULLET_PX, fitted.scale, SLIDE_TYPOGRAPHY.BULLET_LINE_HEIGHT))
                            .minFontScale(1)
                            .maxFontScale(1)
                            .fontColor(pal.accent);
                          Text(b.text)
                            .fontSize(slideFontVpStr(SLIDE_TYPOGRAPHY.LAYOUT_BULLET_PX, fitted.scale))
                            .lineHeight(slideLineHeightVpStr(SLIDE_TYPOGRAPHY.LAYOUT_BULLET_PX, fitted.scale, SLIDE_TYPOGRAPHY.BULLET_LINE_HEIGHT))
                            .minFontScale(1)
                            .maxFontScale(1)
                            .fontColor(pal.text)
                            .layoutWeight(1);
                        }.width('100%').alignItems(VerticalAlign.Top);
                        ForEach(b.subBullets, (sb: string, sbi: number) => {
                          Row({ space: slideVp(10, fitted.scale) }) {
                            Text('◦')
                              .fontSize(slideFontVpStr(SLIDE_TYPOGRAPHY.LAYOUT_SUB_BULLET_PX, fitted.scale))
                              .lineHeight(slideLineHeightVpStr(SLIDE_TYPOGRAPHY.LAYOUT_SUB_BULLET_PX, fitted.scale, SLIDE_TYPOGRAPHY.BULLET_LINE_HEIGHT))
                              .minFontScale(1)
                              .maxFontScale(1)
                              .fontColor(pal.accent);
                            Text(sb)
                              .fontSize(slideFontVpStr(SLIDE_TYPOGRAPHY.LAYOUT_SUB_BULLET_PX, fitted.scale))
                              .lineHeight(slideLineHeightVpStr(SLIDE_TYPOGRAPHY.LAYOUT_SUB_BULLET_PX, fitted.scale, SLIDE_TYPOGRAPHY.BULLET_LINE_HEIGHT))
                              .minFontScale(1)
                              .maxFontScale(1)
                              .fontColor(pal.muted)
                              .layoutWeight(1);
                          }.width('100%').alignItems(VerticalAlign.Top).padding({ left: slideVp(SLIDE_TYPOGRAPHY.LAYOUT_BULLET_PX * 1.1, fitted.scale) });
                        }, (_sb: string, sbi: number): string => `csb-${ci}-${bi}-${sbi}`);
                      }.width('100%');
                    }, (_b: SlideBulletItem, bi: number): string => `cb-${ci}-${bi}`);
                  }.layoutWeight(1).alignItems(HorizontalAlign.Start);
                }, (_c: SlideColumnItem, ci: number): string => `col-${ci}`);
              }.width('100%').layoutWeight(1).alignItems(VerticalAlign.Top);
            }.layoutWeight(1).width('100%');
          } else if (slide.layout === 'table') {
            Column({ space: 0 }) {
              if (this.slideHeadingText(slide).length > 0) {
                Text(this.slideHeadingText(slide))
                  .fontSize(slideFontVpStr(SLIDE_TYPOGRAPHY.LAYOUT_TITLE_PX, fitted.scale))
                  .lineHeight(slideLineHeightVpStr(SLIDE_TYPOGRAPHY.LAYOUT_TITLE_PX, fitted.scale, SLIDE_TYPOGRAPHY.TITLE_LINE_HEIGHT))
                  .minFontScale(1)
                  .maxFontScale(1)
                  .fontWeight(FontWeight.Bold)
                  .fontColor(pal.text)
                  .width('100%')
                  .margin({ bottom: slideVp(SLIDE_TYPOGRAPHY.TITLE_MARGIN_BOTTOM_PX, fitted.scale) });
              }
              Column({ space: 0 }) {
                if (slide.headers.length > 0) {
                  Row() {
                    ForEach(slide.headers, (h: string, hi: number) => {
                      Text(h)
                        .fontSize(slideFontVpStr(this.layoutTableFontPx(slide), fitted.scale))
                        .lineHeight(slideLineHeightVpStr(this.layoutTableFontPx(slide), fitted.scale, SLIDE_TYPOGRAPHY.TABLE_LINE_HEIGHT))
                        .minFontScale(1)
                        .maxFontScale(1)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(pal.text)
                        .layoutWeight(1)
                        .padding(this.tableCellPadding(this.layoutTableFontPx(slide), fitted.scale));
                    }, (_h: string, hi: number): string => `th-${hi}`);
                  }
                  .width('100%')
                  .alignItems(VerticalAlign.Top)
                  .backgroundColor(pal.surface)
                  .border({ width: { bottom: Math.max(0.5, slideVp(1.5, fitted.scale)) }, color: pal.line });
                }
                ForEach(slide.rows, (r: string[], ri: number) => {
                  Row() {
                    ForEach(r, (cell: string, ci: number) => {
                      Text(cell)
                        .fontSize(slideFontVpStr(this.layoutTableFontPx(slide), fitted.scale))
                        .lineHeight(slideLineHeightVpStr(this.layoutTableFontPx(slide), fitted.scale, SLIDE_TYPOGRAPHY.TABLE_LINE_HEIGHT))
                        .minFontScale(1)
                        .maxFontScale(1)
                        .fontColor(pal.text)
                        .layoutWeight(1)
                        .padding(this.tableCellPadding(this.layoutTableFontPx(slide), fitted.scale));
                    }, (_c: string, ci: number): string => `td-${ri}-${ci}`);
                  }
                  .width('100%')
                  .alignItems(VerticalAlign.Top)
                  .border({ width: { bottom: Math.max(0.5, slideVp(1, fitted.scale)) }, color: pal.line });
                }, (_r: string[], ri: number): string => `tr-${ri}`);
              }
              .width('100%')
              .border({ width: Math.max(0.5, slideVp(1, fitted.scale)), color: pal.line })
              .borderRadius(slideVp(6, fitted.scale));
            }.layoutWeight(1).width('100%');
          } else if (slide.layout === 'image') {
            Column({ space: slideVp(SLIDE_TYPOGRAPHY.FIGURE_GAP_PX, fitted.scale) }) {
              if (this.slideHeadingText(slide).length > 0) {
                Text(this.slideHeadingText(slide))
                  .fontSize(slideFontVpStr(SLIDE_TYPOGRAPHY.LAYOUT_TITLE_PX, fitted.scale))
                  .lineHeight(slideLineHeightVpStr(SLIDE_TYPOGRAPHY.LAYOUT_TITLE_PX, fitted.scale, SLIDE_TYPOGRAPHY.TITLE_LINE_HEIGHT))
                  .minFontScale(1)
                  .maxFontScale(1)
                  .fontWeight(FontWeight.Bold)
                  .fontColor(pal.text)
                  .width('100%');
              }
              if (this.resolveSlideImage(slide.image).length > 0) {
                Image(this.resolveSlideImage(slide.image))
                  .width('100%')
                  .layoutWeight(1)
                  .objectFit(ImageFit.Contain)
                  .borderRadius(slideVp(8, fitted.scale));
              } else {
                Column({ space: slideVp(8, fitted.scale) }) {
                  YuyuIcon({ icon: 'artifacts', iconSize: Math.max(6, slideVp(44, fitted.scale)), tint: pal.muted });
                  Text(slide.alt ?? slide.image ?? yuyuUiCopy(this.language).imageFallback)
                    .fontSize(slideFontVpStr(SLIDE_TYPOGRAPHY.LAYOUT_CAPTION_PX, fitted.scale))
                    .lineHeight(slideLineHeightVpStr(SLIDE_TYPOGRAPHY.LAYOUT_CAPTION_PX, fitted.scale, SLIDE_TYPOGRAPHY.BASE_LINE_HEIGHT))
                    .minFontScale(1)
                    .maxFontScale(1)
                    .fontColor(pal.muted)
                    .textAlign(TextAlign.Center);
                }
                .width('100%')
                .layoutWeight(1)
                .justifyContent(FlexAlign.Center)
                .alignItems(HorizontalAlign.Center)
                .backgroundColor(pal.surface)
                .borderRadius(slideVp(8, fitted.scale));
              }
              if (slide.caption !== undefined && slide.caption.length > 0) {
                Text(slide.caption)
                  .fontSize(slideFontVpStr(SLIDE_TYPOGRAPHY.LAYOUT_CAPTION_PX, fitted.scale))
                  .lineHeight(slideLineHeightVpStr(SLIDE_TYPOGRAPHY.LAYOUT_CAPTION_PX, fitted.scale, SLIDE_TYPOGRAPHY.BASE_LINE_HEIGHT))
                  .minFontScale(1)
                  .maxFontScale(1)
                  .fontColor(pal.muted)
                  .width('100%')
                  .textAlign(TextAlign.Center);
              }
            }.layoutWeight(1).width('100%');
          } else {
            // Default: bullets layout
            Column({ space: 0 }) {
              if (slide.heading !== undefined || slide.title !== undefined) {
                Text(slide.heading ?? slide.title ?? '')
                  .fontSize(slideFontVpStr(SLIDE_TYPOGRAPHY.LAYOUT_TITLE_PX, fitted.scale))
                  .lineHeight(slideLineHeightVpStr(SLIDE_TYPOGRAPHY.LAYOUT_TITLE_PX, fitted.scale, SLIDE_TYPOGRAPHY.TITLE_LINE_HEIGHT))
                  .minFontScale(1)
                  .maxFontScale(1)
                  .fontWeight(FontWeight.Bold)
                  .fontColor(pal.text)
                  .width('100%')
                  .margin({ bottom: slideVp(SLIDE_TYPOGRAPHY.TITLE_MARGIN_BOTTOM_PX, fitted.scale) });
              }
              Column({ space: slideVp(SLIDE_TYPOGRAPHY.LAYOUT_BULLET_PX * 0.45, fitted.scale) }) {
                ForEach(slide.bullets, (b: SlideBulletItem, bi: number) => {
                  Column({ space: slideVp(SLIDE_TYPOGRAPHY.LAYOUT_SUB_BULLET_PX * 0.3, fitted.scale) }) {
                    Row({ space: slideVp(14, fitted.scale) }) {
                      Text('•')
                        .fontSize(slideFontVpStr(SLIDE_TYPOGRAPHY.LAYOUT_BULLET_PX, fitted.scale))
                        .lineHeight(slideLineHeightVpStr(SLIDE_TYPOGRAPHY.LAYOUT_BULLET_PX, fitted.scale, SLIDE_TYPOGRAPHY.BULLET_LINE_HEIGHT))
                        .minFontScale(1)
                        .maxFontScale(1)
                        .fontColor(pal.accent);
                      Text(b.text)
                        .fontSize(slideFontVpStr(SLIDE_TYPOGRAPHY.LAYOUT_BULLET_PX, fitted.scale))
                        .lineHeight(slideLineHeightVpStr(SLIDE_TYPOGRAPHY.LAYOUT_BULLET_PX, fitted.scale, SLIDE_TYPOGRAPHY.BULLET_LINE_HEIGHT))
                        .minFontScale(1)
                        .maxFontScale(1)
                        .fontColor(pal.text)
                        .layoutWeight(1);
                    }.width('100%').alignItems(VerticalAlign.Top);
                    ForEach(b.subBullets, (sb: string, sbi: number) => {
                      Row({ space: slideVp(12, fitted.scale) }) {
                        Text('◦')
                          .fontSize(slideFontVpStr(SLIDE_TYPOGRAPHY.LAYOUT_SUB_BULLET_PX, fitted.scale))
                          .lineHeight(slideLineHeightVpStr(SLIDE_TYPOGRAPHY.LAYOUT_SUB_BULLET_PX, fitted.scale, SLIDE_TYPOGRAPHY.BULLET_LINE_HEIGHT))
                          .minFontScale(1)
                          .maxFontScale(1)
                          .fontColor(pal.accent);
                        Text(sb)
                          .fontSize(slideFontVpStr(SLIDE_TYPOGRAPHY.LAYOUT_SUB_BULLET_PX, fitted.scale))
                          .lineHeight(slideLineHeightVpStr(SLIDE_TYPOGRAPHY.LAYOUT_SUB_BULLET_PX, fitted.scale, SLIDE_TYPOGRAPHY.BULLET_LINE_HEIGHT))
                          .minFontScale(1)
                          .maxFontScale(1)
                          .fontColor(pal.muted)
                          .layoutWeight(1);
                      }.width('100%').alignItems(VerticalAlign.Top).padding({ left: slideVp(SLIDE_TYPOGRAPHY.LAYOUT_BULLET_PX * 1.1, fitted.scale) });
                    }, (_sb: string, sbi: number): string => `sb-${bi}-${sbi}`);
                  }.width('100%');
                }, (_b: SlideBulletItem, bi: number): string => `b-${bi}`);
              }.width('100%').layoutWeight(1).alignItems(HorizontalAlign.Start);
            }.layoutWeight(1).width('100%');
          }
        }
        .width('100%')
        .height('100%')
        .padding(this.slideCardPadding(fitted.scale));
      }

      if (slide.elements !== undefined && slide.elements.length > 0) {
        ForEach(slide.elements, (el: SlideElement, ei: number) => {
          this.SlideElementView(el, ei, pal, fitted.scale);
        }, (_el: SlideElement, ei: number): string => `se-${ei}`);
      }
    }
    .width(fitted.width)
    .height(fitted.height)
    .backgroundColor(pal.bg)
    .borderRadius(isThumb ? 5 : 8)
    .clip(true)
    .border({ width: 0.6, color: pal.line })
    .shadow(isThumb ? { radius: 0, color: '#00000000' } : { radius: 12, color: '#1F000000', offsetX: 0, offsetY: 4 });
  }

  build() {
    if (this.loading) {
      Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 22 }); }
        .width('100%').height('100%').justifyContent(FlexAlign.Center).backgroundColor(this.palette.desk);
    } else if (this.errorText.length > 0 || this.deck === null) {
      Column({ space: 10 }) {
        Text(this.errorText || (this.language === 'zh-CN' ? '暂无幻灯片' : 'No slides'))
          .fontSize(14).fontColor(this.palette.ink3);
      }.width('100%').height('100%').justifyContent(FlexAlign.Center).backgroundColor(this.palette.desk);
    } else {
      Column({ space: this.isLandscape() ? 6 : 10 }) {
        Stack({ alignContent: Alignment.Center }) {
          Swiper(this.swiperController) {
            ForEach(this.deck.slides, (slide: SlideItem, idx: number) => {
              Column() {
                this.SlideCard(slide, this.slidePal(), this.mainFitted(), false);
              }
              .width('100%')
              .height('100%')
              .justifyContent(FlexAlign.Center)
              .alignItems(HorizontalAlign.Center);
            }, (_s: SlideItem, idx: number): string => `slide-${idx}`);
          }
          .index(this.currentIndex)
          .indicator(false)
          .loop(false)
          .width('100%')
          .height('100%')
          .onChange((idx: number): void => { this.currentIndex = idx; });
        }
        .layoutWeight(1)
        .width('100%')
        .onAreaChange((_oldArea: Area, newArea: Area): void => {
          const w = Number(newArea.width);
          const h = Number(newArea.height);
          if (Number.isFinite(w) && Number.isFinite(h) &&
            (Math.abs(w - this.stageWidth) > 0.5 || Math.abs(h - this.stageHeight) > 0.5)) {
            this.stageWidth = w;
            this.stageHeight = h;
          }
        });

        // Slide counter + Presenter notes toggle
        Row({ space: 10 }) {
          Text(`${this.currentIndex + 1} / ${this.deck.slides.length}`)
            .fontSize(12.5).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink2);
          if ((this.currentSlide()?.notes ?? '').length > 0) {
            Button(this.copy().presenterNotes)
              .height(this.isLandscape() ? 24 : 28)
              .fontSize(12)
              .fontColor(this.showNotes ? this.palette.onFill : this.palette.control)
              .backgroundColor(this.showNotes ? this.palette.control : this.palette.controlTint)
              .borderRadius(10)
              .onClick((): void => { this.showNotes = !this.showNotes; });
          }
        }.alignItems(VerticalAlign.Center);

        if (this.showNotes && (this.currentSlide()?.notes ?? '').length > 0) {
          Scroll() {
            Text(this.currentSlide()?.notes ?? '')
              .fontSize(13.5).fontColor(this.palette.ink2).width('100%').padding(12);
          }
          .constraintSize({ maxHeight: this.isLandscape() ? 72 : 110 })
          .width('100%')
          .margin({ left: 14, right: 14 })
          .backgroundColor(this.palette.card)
          .borderRadius(12)
          .border({ width: 0.5, color: this.palette.line });
        }

        // Horizontal thumbnail strip
        Scroll(this.thumbScroller) {
          Row({ space: 8 }) {
            ForEach(this.deck.slides, (slide: SlideItem, idx: number) => {
              Stack({ alignContent: Alignment.BottomStart }) {
                Column() {
                  this.SlideCard(slide, this.slidePal(), this.thumbFitted(), true);
                }
                .border({ width: idx === this.currentIndex ? 2 : 0.5, color: idx === this.currentIndex ? this.palette.ink : this.palette.line })
                .borderRadius(6);
                Text(`${idx + 1}`)
                  .fontSize(10).fontWeight(600).fontColor('#FFFFFF')
                  .padding({ left: 5, right: 5, top: 1, bottom: 1 })
                  .borderRadius(4).backgroundColor('#99000000').margin(4);
              }
              .onClick((): void => {
                this.currentIndex = idx;
                this.swiperController.changeIndex(idx, true);
              });
            }, (_s: SlideItem, idx: number): string => `thumb-${idx}`);
          }
          .padding({ left: 14, right: 14, bottom: this.isLandscape() ? 8 : 16 });
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .width('100%')
        .onAppear((): void => {
          if (this.currentIndex > 0) {
            this.thumbScroller.scrollTo({ xOffset: Math.max(0, (this.currentIndex - 1) * 100), yOffset: 0 });
          }
        });
      }
      .width('100%').height('100%').backgroundColor(this.palette.desk);
    }
  }
}

// MARK: - 3. Native Interactive Canvas Viewer (`CanvasView.swift` + `CanvasNotes.swift`)

const CANVAS_NO_PEERS_SCRIPT: string =
  "for(const k of ['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel','RTCIceCandidate'," +
  "'RTCSessionDescription','RTCRtpSender','RTCRtpReceiver','RTCRtpTransceiver'])" +
  "{Object.defineProperty(window,k,{value:undefined,writable:false,configurable:false});}";

interface CanvasStillRecord {
  pixelMap: image.PixelMap;
  widthPx: number;
  heightPx: number;
  bytes: number;
  shrunk: boolean;
  shrinking: boolean;
  pendingBytes?: number;
}

function releasePixelMapNow(pm: image.PixelMap | undefined): void {
  if (pm === undefined) return;
  try {
    void pm.release().catch((): void => {});
  } catch {
    /* ignore already-disposed PixelMap */
  }
}

function releasePixelMapDeferred(pm: image.PixelMap | undefined): void {
  if (pm === undefined) return;
  setTimeout((): void => releasePixelMapNow(pm), CANVAS_STILL_RELEASE_DELAY_MS);
}

async function scalePixelMapToCopy(
  source: image.PixelMap,
  targetW: number,
  targetH: number,
): Promise<image.PixelMap | undefined> {
  let copy: image.PixelMap | undefined = undefined;
  try {
    const info = await source.getImageInfo();
    const srcW = info.size.width;
    const srcH = info.size.height;
    const byteCount = source.getPixelBytesNumber();
    if (srcW <= 0 || srcH <= 0 || byteCount <= 0) return undefined;
    const buf = new ArrayBuffer(byteCount);
    await source.readPixelsToBuffer(buf);
    const opts: image.InitializationOptions = {
      editable: true,
      pixelFormat: info.pixelFormat,
      srcPixelFormat: info.pixelFormat,
      alphaType: info.alphaType,
      size: { width: srcW, height: srcH },
    };
    copy = await image.createPixelMap(buf, opts);
    await copy.scale(targetW / srcW, targetH / srcH);
    return copy;
  } catch {
    releasePixelMapNow(copy);
    return undefined;
  }
}

function readScreenDensity(): number {
  try {
    return Math.max(1, Math.min(4, display.getDefaultDisplaySync().densityPixels || 2));
  } catch {
    return 2;
  }
}

async function isPixelMapUniform(pm: image.PixelMap, width: number, height: number): Promise<boolean> {
  if (width <= 0 || height <= 0) return true;
  const rows = Math.min(8, height);
  const cols = Math.min(24, width);
  const sampled = new Uint8Array(rows * cols * 4);
  const rowBuf = new ArrayBuffer(width * 4);
  const rowBytes = new Uint8Array(rowBuf);
  let outOffset = 0;
  try {
    for (let r = 0; r < rows; r++) {
      const y = Math.min(height - 1, Math.floor(((r + 0.5) * height) / rows));
      const area: image.PositionArea = {
        pixels: rowBuf,
        offset: 0,
        stride: width * 4,
        region: { x: 0, y: y, size: { width: width, height: 1 } },
      };
      await pm.readPixels(area);
      for (let c = 0; c < cols; c++) {
        const x = Math.min(width - 1, Math.floor(((c + 0.5) * width) / cols));
        const src = x * 4;
        sampled[outOffset] = rowBytes[src];
        sampled[outOffset + 1] = rowBytes[src + 1];
        sampled[outOffset + 2] = rowBytes[src + 2];
        sampled[outOffset + 3] = rowBytes[src + 3];
        outOffset += 4;
      }
    }
    return isCanvasStillUniformPixels(sampled);
  } catch {
    return false;
  }
}

@Component
struct CanvasFrameWebView {
  @ObjectLink store: AppStore;
  @Prop art: ArtifactSummary;
  @Prop version: number = 1;
  @Prop files: ArtifactFile[] = [];
  @Prop fallbackIndexHtml: string = '';
  @Prop frame: CanvasPageFrame;
  @Prop zoomScale: number = 0.28;
  @Prop palette: ThemePalette;
  @Prop targetStillSize: CanvasStillSize = { widthPx: 480, heightPx: 300 };
  @Prop @Watch('onNeedsStillChanged') needsStill: boolean = true;
  @Prop captureOnly: boolean = false;
  onStillCaptured?: (pm: image.PixelMap, widthPx: number, heightPx: number, bytes: number) => void;
  onFetchFailed?: () => void;
  onProcessStopped?: () => void;
  enqueueSnapshot?: (task: () => Promise<void>) => void;
  @State private preparedHtml: string = '';
  @State private frameUrl: string = '';
  @State private painted: boolean = false;
  private controller: webview.WebviewController = new webview.WebviewController();
  private rootUrl: string = 'https://' + util.generateRandomUUID() + '.artifact.invalid/';
  private webId: string = 'yuyu_cv_' + util.generateRandomUUID();
  private readyKey: string = '__yuyu_r_' + util.generateRandomUUID().replace(/-/g, '');
  private loadGen: number = 0;
  private disposed: boolean = false;
  private capturedOnce: boolean = false;

  aboutToAppear(): void {
    void this.loadFrameHtml();
  }

  aboutToDisappear(): void {
    this.disposed = true;
    this.loadGen++;
  }

  private onNeedsStillChanged(): void {
    if (this.needsStill && this.painted && !this.disposed) {
      this.capturedOnce = false;
      this.queueSnapshotCapture(this.loadGen);
    }
  }

  private targetSummary(): ArtifactSummary {
    return {
      id: this.art.id,
      title: this.art.title,
      hostId: this.art.hostId,
      hostName: this.art.hostName,
      kind: this.art.kind,
      version: this.version,
      project: this.art.project,
      sessionId: this.art.sessionId,
      writing: this.art.writing,
      updatedAt: this.art.updatedAt,
      deliverableSourceHostId: this.art.deliverableSourceHostId,
      deliverableSessionId: this.art.deliverableSessionId,
    };
  }

  private async loadFrameHtml(): Promise<void> {
    const gen = ++this.loadGen;
    try {
      const rawHtml = (this.frame.file === 'index.html' && this.fallbackIndexHtml.length > 0)
        ? this.fallbackIndexHtml
        : utf8Decode(await this.store.readArtifactFile(this.targetSummary(), this.frame.file));
      if (gen !== this.loadGen || this.disposed) return;
      this.frameUrl = buildArtifactFrameUrl(this.rootUrl, this.version, this.frame.file);
      this.preparedHtml = prepareCanvasFrameHtml(rawHtml, this.frame.width, true, false);
    } catch {
      if (gen === this.loadGen && !this.disposed && this.onFetchFailed !== undefined) this.onFetchFailed();
    }
  }

  private delayMs(ms: number): Promise<void> {
    return new Promise<void>((resolve: () => void): void => {
      setTimeout(resolve, ms);
    });
  }

  private async waitForFontsAndFrames(gen: number): Promise<boolean> {
    const k = this.readyKey;
    const kick =
      `(function(){if(window.${k}===2)return;window.${k}=1;` +
      `var d=function(){requestAnimationFrame(function(){requestAnimationFrame(function(){window.${k}=2;});});};` +
      `if(document.fonts&&document.fonts.ready){Promise.race([document.fonts.ready,new Promise(function(r){setTimeout(r,1200);})]).then(d,d);}` +
      `else{d();}})();`;
    try {
      await this.controller.runJavaScript(kick);
    } catch {
      await this.delayMs(80);
      return !this.disposed && gen === this.loadGen;
    }
    for (let i = 0; i < 30; i++) {
      await this.delayMs(50);
      if (this.disposed || gen !== this.loadGen) return false;
      try {
        const ready = await this.controller.runJavaScript(`window.${k}===2`);
        if (ready === 'true') return true;
      } catch {
        return !this.disposed && gen === this.loadGen;
      }
    }
    return !this.disposed && gen === this.loadGen;
  }

  private async captureViaComponentSnapshot(reqSize: CanvasStillSize): Promise<image.PixelMap | undefined> {
    if (this.disposed) return undefined;
    try {
      const density = readScreenDensity();
      const natW = Math.max(1, this.frame.width * density);
      const natH = Math.max(1, this.frame.height * density);
      const snapScale = Math.max(0.15, Math.min(1, Math.min(reqSize.widthPx / natW, reqSize.heightPx / natH)));
      return await this.getUIContext().getComponentSnapshot().get(this.webId, {
        scale: snapScale,
        waitUntilRenderFinished: true,
      });
    } catch {
      return undefined;
    }
  }

  private async captureStill(acceptUniform: boolean): Promise<'captured' | 'uniform' | 'failed'> {
    if (this.disposed) return 'failed';
    const reqSize = computeCanvasSnapshotRequestSize(this.frame.width, this.frame.height, this.targetStillSize);
    let pm = await new Promise<image.PixelMap | undefined>((resolve: (v: image.PixelMap | undefined) => void): void => {
      let settled = false;
      const timer = setTimeout((): void => {
        if (settled) return;
        settled = true;
        resolve(undefined);
      }, 4000);
      try {
        this.controller.webPageSnapshot({
          id: this.webId,
          size: { width: `${reqSize.widthPx}px`, height: `${reqSize.heightPx}px` },
        }, (err, res) => {
          if (settled) {
            if (!err && res?.imagePixelMap) releasePixelMapNow(res.imagePixelMap);
            return;
          }
          settled = true;
          clearTimeout(timer);
          resolve(!err ? res?.imagePixelMap : undefined);
        });
      } catch {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(undefined);
        }
      }
    });
    if (pm === undefined && !this.disposed) {
      pm = await this.captureViaComponentSnapshot(reqSize);
    }
    if (pm === undefined) return 'failed';
    let outPm: image.PixelMap = pm;
    try {
      if (this.disposed || this.onStillCaptured === undefined) {
        releasePixelMapNow(outPm);
        return 'failed';
      }
      const imgSize = outPm.getImageInfoSync().size;
      if (imgSize.width <= 0 || imgSize.height <= 0) {
        releasePixelMapNow(outPm);
        return 'failed';
      }
      if (imgSize.width > reqSize.widthPx || imgSize.height > reqSize.heightPx) {
        const factor = Math.min(reqSize.widthPx / imgSize.width, reqSize.heightPx / imgSize.height);
        const scaledW = Math.max(1, Math.round(imgSize.width * factor));
        const scaledH = Math.max(1, Math.round(imgSize.height * factor));
        const copied = await scalePixelMapToCopy(outPm, scaledW, scaledH);
        if (copied !== undefined) {
          releasePixelMapNow(outPm);
          outPm = copied;
        }
      }
      if (this.disposed || this.onStillCaptured === undefined) {
        releasePixelMapNow(outPm);
        return 'failed';
      }
      const finalSize = outPm.getImageInfoSync().size;
      const bytes = outPm.getPixelBytesNumber();
      if (finalSize.width <= 0 || finalSize.height <= 0 || bytes <= 0) {
        releasePixelMapNow(outPm);
        return 'failed';
      }
      if (!acceptUniform && await isPixelMapUniform(outPm, finalSize.width, finalSize.height)) {
        releasePixelMapNow(outPm);
        return 'uniform';
      }
      if (this.disposed || this.onStillCaptured === undefined) {
        releasePixelMapNow(outPm);
        return 'failed';
      }
      this.onStillCaptured(outPm, finalSize.width, finalSize.height, bytes);
      return 'captured';
    } catch {
      releasePixelMapNow(outPm);
      return 'failed';
    }
  }

  private queueSnapshotCapture(gen: number): void {
    if (!this.needsStill || this.capturedOnce || this.disposed || gen !== this.loadGen) return;
    this.capturedOnce = true;
    const task = async (): Promise<void> => {
      await this.delayMs(140);
      for (let uniformAttempt = 0; ; uniformAttempt++) {
        if (this.disposed || gen !== this.loadGen) return;
        const acceptUniform = shouldRetryUniformCanvasStill(uniformAttempt, true) === null;
        let outcome = await this.captureStill(acceptUniform);
        if (outcome === 'failed' && !this.disposed && gen === this.loadGen) {
          await this.delayMs(160);
          if (this.disposed || gen !== this.loadGen) return;
          outcome = await this.captureStill(acceptUniform);
        }
        if (outcome === 'captured' || this.disposed || gen !== this.loadGen) return;
        if (outcome === 'uniform') {
          const retryDelay = shouldRetryUniformCanvasStill(uniformAttempt, true);
          if (retryDelay === null) return;
          await this.delayMs(retryDelay);
          continue;
        }
        this.capturedOnce = false;
        if (this.onFetchFailed !== undefined) this.onFetchFailed();
        return;
      }
    };
    if (this.enqueueSnapshot !== undefined) this.enqueueSnapshot(task);
    else void task();
  }

  private fileForUrl(url: string): ArtifactFile | undefined {
    const rel = resolveArtifactServedPath(url, this.rootUrl, this.version);
    if (rel === null) return undefined;
    return this.files.find((f: ArtifactFile): boolean => f.path === rel);
  }

  private interceptRequest(url: string): WebResourceResponse {
    const response = new WebResourceResponse();
    response.setResponseHeader([
      { headerKey: 'Content-Security-Policy', headerValue: buildArtifactCsp(true) },
      { headerKey: 'Referrer-Policy', headerValue: 'no-referrer' },
      { headerKey: 'Cache-Control', headerValue: 'no-store' },
      { headerKey: 'X-Content-Type-Options', headerValue: 'nosniff' },
    ]);
    if (!url.startsWith(this.rootUrl)) {
      response.setResponseCode(404);
      response.setReasonMessage('Not found');
      response.setResponseMimeType('text/plain');
      response.setResponseEncoding('utf-8');
      response.setResponseData('');
      return response;
    }
    if (url === `${this.rootUrl}favicon.ico`) {
      response.setResponseCode(204);
      response.setReasonMessage('No Content');
      response.setResponseMimeType('text/plain');
      response.setResponseEncoding('utf-8');
      response.setResponseData('');
      return response;
    }
    if (url === this.frameUrl) {
      response.setResponseCode(200);
      response.setReasonMessage('OK');
      response.setResponseMimeType('text/html');
      response.setResponseEncoding('utf-8');
      response.setResponseData(this.preparedHtml);
      return response;
    }
    const file = this.fileForUrl(url);
    if (file === undefined) {
      response.setResponseCode(404);
      response.setReasonMessage('Not found');
      response.setResponseMimeType('text/plain');
      response.setResponseEncoding('utf-8');
      response.setResponseData('');
      return response;
    }
    const mime = normalizeArtifactMimeType(file.type, file.path);
    response.setResponseCode(200);
    response.setReasonMessage('OK');
    response.setResponseMimeType(mime);
    if (isTextArtifactMime(mime)) {
      response.setResponseEncoding('utf-8');
    }
    response.setResponseIsReady(false);
    void this.store.readArtifactFile(this.targetSummary(), file.path).then((data: Uint8Array): void => {
      response.setResponseData(toExactArrayBuffer(data));
    }).catch((): void => {
      response.setResponseCode(404);
      response.setReasonMessage('Unavailable');
      response.setResponseMimeType('text/plain');
      response.setResponseEncoding('utf-8');
      response.setResponseData('');
    }).finally((): void => response.setResponseIsReady(true));
    return response;
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      if (this.preparedHtml.length > 0 && this.frameUrl.length > 0) {
        Stack({ alignContent: Alignment.TopStart }) {
          Web({ src: this.frameUrl, controller: this.controller, incognitoMode: true })
            .id(this.webId)
            .width(this.frame.width)
            .height(this.frame.height)
            .javaScriptAccess(true)
            .javaScriptOnDocumentStart([{ script: CANVAS_NO_PEERS_SCRIPT, scriptRules: ['*'] }])
            .domStorageAccess(true)
            .fileAccess(false)
            .geolocationAccess(false)
            .databaseAccess(false)
            .multiWindowAccess(false)
            .zoomAccess(false)
            .hitTestBehavior(HitTestMode.None)
            .backgroundColor(Color.Transparent)
            .onLoadIntercept((event: OnLoadInterceptEvent): boolean => {
              const reqUrl = event.data.getRequestUrl();
              if (reqUrl === this.frameUrl) return false;
              return event.data.isMainFrame();
            })
            .onInterceptRequest((event: OnInterceptRequestEvent): WebResourceResponse =>
              this.interceptRequest(event.request.getRequestUrl()),
            )
            .onPageEnd((event: OnPageEndEvent): void => {
              if (this.disposed || event.url.length === 0 || event.url === 'about:blank') return;
              const gen = this.loadGen;
              void this.waitForFontsAndFrames(gen).then((ready: boolean): void => {
                if (!ready || this.disposed || gen !== this.loadGen) return;
                this.painted = true;
                this.queueSnapshotCapture(gen);
              });
            })
            .onErrorReceive((ev: OnErrorReceiveEvent): void => {
              if (!this.disposed && !this.painted && ev.request.isMainFrame() && ev.error.getErrorCode() !== -3 &&
                this.onFetchFailed !== undefined) {
                this.onFetchFailed();
              }
            })
            .onRenderExited((): void => {
              if (!this.disposed && this.onProcessStopped !== undefined) this.onProcessStopped();
            });
        }
        .width(this.frame.width)
        .height(this.frame.height)
        .scale({ x: this.zoomScale, y: this.zoomScale, centerX: 0, centerY: 0 })
        .opacity(this.captureOnly || this.painted ? 1 : 0.004);
      }
    }
    .width('100%')
    .height('100%')
    .clip(true)
    .hitTestBehavior(HitTestMode.None);
  }
}

@Component
export struct ArtifactCanvasViewer {
  @ObjectLink @Watch('onStoreChanged') store: AppStore;
  @Prop @Watch('onContentChanged') art: ArtifactSummary;
  @Prop @Watch('onContentChanged') version: number = 1;
  @Prop @Watch('onContentChanged') content: ArtifactContent;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop initialPlace: string = '';
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('onRuntimeChanged') private hostForeground: boolean = true;
  @StorageProp(CANVAS_MEMORY_TRIM_KEY) @Watch('onMemoryTrimChanged') private memoryTrimTick: number = 0;
  @State private loading: boolean = true;
  @State private doc: CanvasDocumentModel | null = null;
  @State private activeSheetId: string = '';
  @State private selectedPageIndex: number = 0;
  @State private focusedMode: boolean = false;
  @State private focusFailed: boolean = false;
  @State private zoomScale: number = 0.28;
  @State private panX: number = 16;
  @State private panY: number = 24;
  @State private stageW: number = 360;
  @State private stageH: number = 640;
  @State private focusedHtml: string = '';
  @State private focusUrl: string = '';
  @State private stillRev: number = 0;
  @State private capturingIndex: number | null = null;
  @State private failedIndices: Set<number> = new Set();
  @State private stoppedIndices: Set<number> = new Set();
  @State private interacting: boolean = false;
  @State private liveFrames: Set<number> = new Set();
  private stills: Map<number, CanvasStillRecord> = new Map();
  private autoRetried: Set<number> = new Set();
  private autoOpenCounts: Map<number, number> = new Map();
  private retryNonces: Map<number, number> = new Map();
  private stableLiveSet: Set<number> = new Set();
  private snapshotChain: Promise<void> = Promise.resolve();
  private stillGen: number = 0;
  private canvasLoadGen: number = 0;
  private fitAllZoom: number = 0.28;
  private activeGestures: number = 0;
  private lowMemoryPaused: boolean = false;
  private lowMemoryTimer: number = -1;
  private wasHostOnline: boolean = true;
  private lastContentSig: string = '';
  private lastArtKey: string = '';
  private captureTimer: number = -1;
  private pinchStartZoom: number = 0.28;
  private panStartX: number = 0;
  onSourceOffline?: () => void;
  private panStartY: number = 0;
  private fittedSheetId: string = '';
  private appliedInitialPlace: string = '';
  private pendingFrameIndex: number = -1;
  private focusRootUrl: string = 'https://' + util.generateRandomUUID() + '.artifact.invalid/';
  private focusWebCtrl: webview.WebviewController = new webview.WebviewController();
  private focusWebAttached: boolean = false;
  private focusLoadGen: number = 0;

  private clearTimer(cap: boolean): void {
    const id = cap ? this.captureTimer : this.lowMemoryTimer;
    if (id >= 0) clearTimeout(id);
    if (cap) this.captureTimer = -1;
    else this.lowMemoryTimer = -1;
  }
  private resetGestures(): void {
    this.activeGestures = 0;
    this.interacting = false;
  }
  private resumeFromLowMemory(): void {
    this.lowMemoryPaused = false;
    this.clearTimer(false);
  }
  private shrunkSet(): Set<number> {
    const out = new Set<number>();
    this.stills.forEach((rec: CanvasStillRecord, i: number): void => {
      if (rec.shrunk && !rec.shrinking) out.add(i);
    });
    return out;
  }
  aboutToAppear(): void {
    this.wasHostOnline = this.store.hostOnline(this.art.hostId);
    this.onContentChanged();
  }
  onContentChanged(): void {
    const filesKey = this.content.files.map((f: ArtifactFile): string => `${f.path}:${f.size}`).join(',');
    const sig = buildCanvasContentSignature(
      this.art.hostId,
      this.art.id,
      this.art.deliverableSourceHostId ?? '',
      this.version,
      filesKey,
      this.content.html.length,
    );
    if (sig === this.lastContentSig) return;
    const initial = this.lastContentSig.length === 0;
    const artKey = `${this.art.hostId}|${this.art.id}|${this.art.deliverableSourceHostId ?? ''}`;
    const switchedArt = !initial && artKey !== this.lastArtKey;
    this.lastContentSig = sig;
    this.lastArtKey = artKey;
    if (switchedArt) {
      this.selectedPageIndex = 0;
      this.focusedMode = false;
      this.appliedInitialPlace = '';
      this.fittedSheetId = '';
    }
    if (!initial) this.clearStills();
    void this.loadCanvas();
  }
  aboutToDisappear(): void {
    this.canvasLoadGen++;
    this.focusLoadGen++;
    this.focusWebAttached = false;
    this.clearStills();
  }
  private clearStills(): void {
    this.stillGen++;
    this.clearTimer(true);
    this.resumeFromLowMemory();
    this.resetGestures();
    this.stills.forEach((rec: CanvasStillRecord): void => releasePixelMapDeferred(rec.pixelMap));
    this.stills.clear();
    this.capturingIndex = null;
    this.failedIndices = new Set();
    this.stoppedIndices = new Set();
    this.autoRetried.clear();
    this.autoOpenCounts.clear();
    this.retryNonces.clear();
    this.stableLiveSet = new Set();
    this.liveFrames = new Set();
    this.stillRev++;
  }
  private onStoreChanged(): void {
    const online = this.store.hostOnline(this.art.hostId);
    const toRetry = !this.wasHostOnline && online ? planCanvasReconnectRetries(this.failedIndices, this.autoRetried) : [];
    this.wasHostOnline = online;
    if (toRetry.length === 0) return;
    const nextFailed = new Set<number>(this.failedIndices);
    for (const idx of toRetry) {
      this.autoRetried.add(idx);
      nextFailed.delete(idx);
      this.autoOpenCounts.set(idx, clampAutoOpenCountForRetry(this.autoOpenCounts.get(idx) ?? 0));
      this.retryNonces.set(idx, (this.retryNonces.get(idx) ?? 0) + 1);
    }
    this.failedIndices = nextFailed;
    this.scheduleCapture();
  }
  private onMemoryTrimChanged(): void {
    if (this.memoryTrimTick === 0) return;
    this.lowMemoryPaused = true;
    this.capturingIndex = null;
    this.clearTimer(true);
    this.clearTimer(false);
    this.lowMemoryTimer = setTimeout((): void => {
      this.lowMemoryTimer = -1;
      this.lowMemoryPaused = false;
      this.scheduleCapture();
    }, CANVAS_LOW_MEMORY_PAUSE_MS);
    this.trimStills(true);
    this.syncLiveFrames();
  }
  private onRuntimeChanged(): void {
    if (!this.hostForeground) this.resetGestures();
    else this.resumeFromLowMemory();
    this.scheduleCapture();
  }
  private frameRects(): CanvasFrameRect[] {
    return this.sheetPages().map((p: CanvasPageFrame, i: number): CanvasFrameRect => ({
      index: i, x: p.x, y: p.y, width: p.width, height: p.height, eligible: !p.blank && p.file.length > 0,
    }));
  }
  private vp(): CanvasViewport {
    return { panX: this.panX, panY: this.panY, zoom: this.zoomScale, fitZoom: this.fitAllZoom, width: this.stageW, height: this.stageH };
  }
  private trimStills(lowMem: boolean): void {
    if (this.stills.size === 0) return;
    const entries: CanvasStillEntry[] = [];
    this.stills.forEach((r: CanvasStillRecord, i: number): void => {
      entries.push({
        index: i,
        widthPx: r.widthPx,
        heightPx: r.heightPx,
        bytes: r.pendingBytes ?? r.bytes,
        shrunk: r.shrunk,
        shrinking: r.shrinking,
      });
    });
    const plan = planCanvasStillTrim(this.frameRects(), this.vp(), entries, undefined, lowMem || this.lowMemoryPaused);
    for (const idx of plan.evict) {
      const rec = this.stills.get(idx);
      if (rec === undefined) continue;
      this.stills.delete(idx);
      releasePixelMapDeferred(rec.pixelMap);
      this.stillRev++;
    }
    const gen = this.stillGen;
    for (const item of plan.shrink) {
      const rec = this.stills.get(item.index);
      if (rec === undefined || rec.shrinking) continue;
      const curPixels = Math.max(1, rec.widthPx * rec.heightPx);
      const nextPixels = Math.max(1, item.widthPx * item.heightPx);
      rec.shrinking = true;
      rec.pendingBytes = Math.max(1, Math.min(rec.bytes, Math.round((rec.bytes * nextPixels) / curPixels)));
      const origPm = rec.pixelMap;
      const task = async (): Promise<void> => {
        if (!isCanvasGenerationCurrent(gen, this.stillGen) || this.stills.get(item.index)?.pixelMap !== origPm) return;
        const scaled = await scalePixelMapToCopy(origPm, item.widthPx, item.heightPx);
        if (!isCanvasGenerationCurrent(gen, this.stillGen) || this.stills.get(item.index)?.pixelMap !== origPm) {
          releasePixelMapNow(scaled);
          return;
        }
        if (scaled === undefined) {
          rec.shrinking = false;
          rec.pendingBytes = undefined;
          return;
        }
        try {
          const info = scaled.getImageInfoSync().size;
          const bytes = scaled.getPixelBytesNumber();
          if (info.width <= 0 || info.height <= 0 || bytes <= 0) {
            releasePixelMapNow(scaled);
            rec.shrinking = false;
            rec.pendingBytes = undefined;
            return;
          }
          this.stills.set(item.index, {
            pixelMap: scaled,
            widthPx: info.width,
            heightPx: info.height,
            bytes: bytes,
            shrunk: true,
            shrinking: false,
          });
          releasePixelMapDeferred(origPm);
          this.stillRev++;
          this.trimStills(false);
        } catch {
          releasePixelMapNow(scaled);
          rec.shrinking = false;
          rec.pendingBytes = undefined;
        }
      };
      this.snapshotChain = this.snapshotChain.then(task, task);
    }
  }
  private finishCapture(idx: number): void {
    if (this.capturingIndex !== idx) return;
    this.clearTimer(true);
    this.capturingIndex = null;
  }
  private withFlag(src: Set<number>, idx: number, add: boolean): Set<number> {
    const next = new Set<number>(src);
    if (add) next.add(idx);
    else next.delete(idx);
    return next;
  }
  private stepPage(delta: number): void {
    const next = this.selectedPageIndex + delta;
    if (next < 0 || next >= this.sheetPages().length) return;
    if (this.focusedMode) void this.openFocusedFrame(next);
    else {
      this.selectedPageIndex = next;
      this.scheduleCapture();
    }
  }
  private onClickFrame(idx: number, frame: CanvasPageFrame): void {
    this.resumeFromLowMemory();
    if (!frame.blank && frame.file.length > 0 && !this.stills.has(idx) && (this.failedIndices.has(idx) || this.stoppedIndices.has(idx))) {
      this.failedIndices = this.withFlag(this.failedIndices, idx, false);
      this.stoppedIndices = this.withFlag(this.stoppedIndices, idx, false);
      this.autoOpenCounts.delete(idx);
      this.retryNonces.set(idx, (this.retryNonces.get(idx) ?? 0) + 1);
    } else if (this.selectedPageIndex === idx && !frame.blank) {
      void this.openFocusedFrame(idx);
      return;
    }
    this.selectedPageIndex = idx;
    this.scheduleCapture();
  }
  private markFrameOutcome(idx: number, stopped: boolean): void {
    if (stopped) this.stoppedIndices = this.withFlag(this.stoppedIndices, idx, true);
    else this.failedIndices = this.withFlag(this.failedIndices, idx, true);
    this.finishCapture(idx);
    this.scheduleCapture();
  }
  private syncLiveFrames(): void {
    if (this.interacting && !this.focusedMode) {
      const kept = new Set<number>();
      this.stableLiveSet.forEach((i: number): void => {
        if (!this.failedIndices.has(i) && !this.stoppedIndices.has(i)) kept.add(i);
      });
      this.liveFrames = kept;
      return;
    }
    const next = new Set<number>(selectLiveCanvasFrames(
      this.frameRects(), this.vp(), this.selectedPageIndex, this.capturingIndex,
      this.failedIndices, this.stoppedIndices, this.focusedMode, !this.hostForeground, this.lowMemoryPaused,
    ));
    this.stableLiveSet = next;
    this.liveFrames = next;
  }
  private scheduleCapture(): void {
    const hardPaused = this.focusedMode || !this.hostForeground || this.lowMemoryPaused || this.loading || this.doc === null;
    const frames = this.frameRects();
    const vp = this.vp();
    const captured = new Set<number>(this.stills.keys());
    const shrunk = this.lowMemoryPaused ? new Set<number>() : this.shrunkSet();
    const kept = resolveInFlightCanvasCapture(
      frames, vp, this.selectedPageIndex, this.capturingIndex, captured, this.failedIndices, this.stoppedIndices, this.interacting, hardPaused, shrunk,
    );
    const target = kept !== null ? kept : (hardPaused || this.interacting ? null : selectNextCanvasCapture(
      frames, vp, this.selectedPageIndex, captured, this.failedIndices, this.stoppedIndices, false, this.autoOpenCounts, undefined, shrunk,
    ));
    if (target !== null && kept === null) this.autoOpenCounts.set(target, (this.autoOpenCounts.get(target) ?? 0) + 1);
    this.capturingIndex = target;
    this.syncLiveFrames();
    if (target === null || this.interacting) this.clearTimer(true);
    else if (kept === null || this.captureTimer < 0) {
      this.clearTimer(true);
      this.captureTimer = setTimeout((): void => {
        this.captureTimer = -1;
        const rec = this.stills.get(target);
        if (this.capturingIndex === target && (rec === undefined || rec.shrunk)) this.markFrameOutcome(target, false);
      }, 12000);
    }
  }
  private shiftGesture(delta: number): void {
    this.activeGestures = Math.max(0, this.activeGestures + delta);
    const active = this.activeGestures > 0;
    if (active === this.interacting) return;
    this.interacting = active;
    if (!active) {
      this.resumeFromLowMemory();
      this.trimStills(false);
    }
    this.scheduleCapture();
  }

  private copy() {
    return artifactCopy(this.language);
  }

  private targetSummary(): ArtifactSummary {
    return {
      id: this.art.id,
      title: this.art.title,
      hostId: this.art.hostId,
      hostName: this.art.hostName,
      kind: this.art.kind,
      version: this.version,
      project: this.art.project,
      sessionId: this.art.sessionId,
      writing: this.art.writing,
      updatedAt: this.art.updatedAt,
      deliverableSourceHostId: this.art.deliverableSourceHostId,
      deliverableSessionId: this.art.deliverableSessionId,
    };
  }

  private async loadCanvas(): Promise<void> {
    const gen = ++this.canvasLoadGen;
    this.loading = true;
    try {
      const targetArt = this.targetSummary();
      const filePaths = this.content.files.map((f: ArtifactFile): string => f.path);
      if (filePaths.includes('canvas.json')) {
        const bytes = await this.store.readArtifactFile(targetArt, 'canvas.json');
        if (!isCanvasGenerationCurrent(gen, this.canvasLoadGen)) return;
        this.doc = parseCanvasDocument(utf8Decode(bytes), filePaths);
      } else {
        // Legacy single-HTML multi-page fallback
        this.doc = {
          sheets: [{ id: 'canvas-1', name: 'Page 1' }],
          pages: [{
            id: 'page-1',
            canvasId: 'canvas-1',
            name: this.art.title,
            file: 'index.html',
            x: 0,
            y: 0,
            width: 1280,
            height: 800,
            blank: false,
          }],
          notes: [],
        };
      }
      const place = parseArtifactPlace(this.initialPlace);
      const target = this.initialPlace.length > 0 && this.appliedInitialPlace !== this.initialPlace
        ? resolveCanvasInitialTarget(this.doc, place)
        : null;
      if (target !== null) {
        this.appliedInitialPlace = this.initialPlace;
        this.activeSheetId = target.sheetId;
        this.selectedPageIndex = clampCanvasPageIndex(target.frameIndex, this.sheetPages().length);
        this.fittedSheetId = '';
        if (target.fitWholeSheet) {
          this.pendingFrameIndex = -1;
          this.fitAll();
        } else {
          this.pendingFrameIndex = this.selectedPageIndex;
          this.fitFrame(this.selectedPageIndex);
          if (target.focus) {
            void this.openFocusedFrame(this.selectedPageIndex);
          }
        }
      } else {
        this.pendingFrameIndex = -1;
        this.activeSheetId = this.doc?.sheets[0]?.id ?? 'canvas-1';
        this.selectedPageIndex = clampCanvasPageIndex(this.selectedPageIndex, this.sheetPages().length);
        if (this.focusedMode && this.sheetPages().length === 0) this.exitFocusedMode();
        this.fittedSheetId = '';
        this.fitAll();
      }
    } catch (err) {
      if (!isCanvasGenerationCurrent(gen, this.canvasLoadGen)) return;
      if (err instanceof HostCallError && isHostOfflineErrorCode(err.code) && this.onSourceOffline !== undefined) {
        this.onSourceOffline();
        return;
      }
      this.doc = null;
    } finally {
      if (isCanvasGenerationCurrent(gen, this.canvasLoadGen)) {
        this.loading = false;
        this.scheduleCapture();
      }
    }
  }

  private fitFrame(idx: number): void {
    const pages = this.sheetPages();
    if (idx < 0 || idx >= pages.length || this.stageW <= 0 || this.stageH <= 0) {
      this.fitAll();
      return;
    }
    this.fitAll();
    const p = pages[idx];
    const availW = Math.max(120, this.stageW - 48);
    const availH = Math.max(120, this.stageH - 192);
    const fitZ = Math.max(0.08, Math.min(1.5, Math.min(availW / Math.max(120, p.width), availH / Math.max(120, p.height))));
    this.zoomScale = fitZ;
    this.panX = (this.stageW - p.width * fitZ) / 2 - p.x * fitZ;
    this.panY = (this.stageH - p.height * fitZ) / 2 - p.y * fitZ;
    this.fittedSheetId = this.activeSheetId;
    this.scheduleCapture();
  }

  private sheetPages(): CanvasPageFrame[] {
    if (this.doc === null) return [];
    return this.doc.pages.filter((p: CanvasPageFrame): boolean => p.canvasId === this.activeSheetId);
  }

  private sheetNotes(): CanvasNote[] {
    if (this.doc === null) return [];
    return this.doc.notes.filter((n: CanvasNote): boolean => n.canvasId === this.activeSheetId);
  }

  private fitAll(): void {
    const pages = this.sheetPages();
    if (pages.length === 0 || this.stageW <= 0 || this.stageH <= 0) return;
    let left = pages[0].x;
    let top = pages[0].y;
    let right = pages[0].x + pages[0].width;
    let bottom = pages[0].y + pages[0].height;
    for (let i = 1; i < pages.length; i++) {
      const p = pages[i];
      if (p.x < left) left = p.x;
      if (p.y < top) top = p.y;
      if (p.x + p.width > right) right = p.x + p.width;
      if (p.y + p.height > bottom) bottom = p.y + p.height;
    }
    const contentW = Math.max(120, right - left);
    const contentH = Math.max(120, bottom - top);
    const padX = 24;
    const padY = 96;
    const availW = Math.max(120, this.stageW - padX * 2);
    const availH = Math.max(120, this.stageH - padY * 2);
    const fitZ = Math.max(0.08, Math.min(1.5, Math.min(availW / contentW, availH / contentH)));
    this.fitAllZoom = fitZ;
    this.zoomScale = fitZ;
    this.panX = (this.stageW - contentW * fitZ) / 2 - left * fitZ;
    this.panY = (this.stageH - contentH * fitZ) / 2 - top * fitZ;
    this.fittedSheetId = this.activeSheetId;
    this.resumeFromLowMemory();
    this.scheduleCapture();
  }

  @Builder
  private FrameWebSlot(frame: CanvasPageFrame, idx: number, zoom: number, captureOnly: boolean, slotGen: number) {
    CanvasFrameWebView({
      store: this.store, art: this.art, version: this.version, files: this.content.files,
      fallbackIndexHtml: this.content.html, frame: frame, zoomScale: zoom, palette: this.palette,
      targetStillSize: computeCanvasStillSize(frame.width, frame.height, frame.width * this.fitAllZoom, readScreenDensity()),
      needsStill: captureOnly || !this.stills.has(idx) ||
        (this.stills.get(idx)!.shrunk && !this.stills.get(idx)!.shrinking && !this.lowMemoryPaused),
      captureOnly: captureOnly,
      onStillCaptured: (pm: image.PixelMap, w: number, h: number, bytes: number): void => {
        if (!isCanvasGenerationCurrent(slotGen, this.stillGen)) {
          releasePixelMapNow(pm);
          return;
        }
        const prev = this.stills.get(idx);
        this.stills.set(idx, {
          pixelMap: pm,
          widthPx: Math.max(1, w),
          heightPx: Math.max(1, h),
          bytes: Math.max(1, bytes),
          shrunk: false,
          shrinking: false,
        });
        if (prev !== undefined && prev.pixelMap !== pm) releasePixelMapDeferred(prev.pixelMap);
        this.finishCapture(idx);
        this.stillRev++;
        this.trimStills(false);
        this.scheduleCapture();
      },
      onFetchFailed: (): void => {
        if (!isCanvasGenerationCurrent(slotGen, this.stillGen)) return;
        this.markFrameOutcome(idx, false);
      },
      onProcessStopped: (): void => {
        if (!isCanvasGenerationCurrent(slotGen, this.stillGen)) return;
        this.markFrameOutcome(idx, true);
      },
      enqueueSnapshot: (task: () => Promise<void>): void => { this.snapshotChain = this.snapshotChain.then(task, task); },
    });
  }

  private focusFileForUrl(url: string): ArtifactFile | undefined {
    const rel = resolveArtifactServedPath(url, this.focusRootUrl, this.version);
    if (rel === null) return undefined;
    return this.content.files.find((f: ArtifactFile): boolean => f.path === rel);
  }

  private interceptFocusRequest(url: string): WebResourceResponse {
    const response = new WebResourceResponse();
    response.setResponseHeader([
      { headerKey: 'Content-Security-Policy', headerValue: buildArtifactCsp(true) },
      { headerKey: 'Referrer-Policy', headerValue: 'no-referrer' },
      { headerKey: 'Cache-Control', headerValue: 'no-store' },
      { headerKey: 'X-Content-Type-Options', headerValue: 'nosniff' },
    ]);
    if (!url.startsWith(this.focusRootUrl)) {
      response.setResponseCode(404);
      response.setReasonMessage('Not found');
      response.setResponseMimeType('text/plain');
      response.setResponseEncoding('utf-8');
      response.setResponseData('');
      return response;
    }
    if (url === `${this.focusRootUrl}favicon.ico`) {
      response.setResponseCode(204);
      response.setReasonMessage('No Content');
      response.setResponseMimeType('text/plain');
      response.setResponseEncoding('utf-8');
      response.setResponseData('');
      return response;
    }
    if (url === this.focusUrl) {
      response.setResponseCode(200);
      response.setReasonMessage('OK');
      response.setResponseMimeType('text/html');
      response.setResponseEncoding('utf-8');
      response.setResponseData(this.focusedHtml);
      return response;
    }
    const file = this.focusFileForUrl(url);
    if (file === undefined) {
      response.setResponseCode(404);
      response.setReasonMessage('Not found');
      response.setResponseMimeType('text/plain');
      response.setResponseEncoding('utf-8');
      response.setResponseData('');
      return response;
    }
    const mime = normalizeArtifactMimeType(file.type, file.path);
    response.setResponseCode(200);
    response.setReasonMessage('OK');
    response.setResponseMimeType(mime);
    if (isTextArtifactMime(mime)) {
      response.setResponseEncoding('utf-8');
    }
    response.setResponseIsReady(false);
    void this.store.readArtifactFile(this.targetSummary(), file.path).then((data: Uint8Array): void => {
      response.setResponseData(toExactArrayBuffer(data));
    }).catch((): void => {
      response.setResponseCode(404);
      response.setReasonMessage('Unavailable');
      response.setResponseMimeType('text/plain');
      response.setResponseEncoding('utf-8');
      response.setResponseData('');
    }).finally((): void => response.setResponseIsReady(true));
    return response;
  }

  private exitFocusedMode(): void {
    this.focusLoadGen++;
    this.focusedMode = false;
    this.focusFailed = false;
    this.focusedHtml = '';
    this.focusUrl = '';
    this.focusWebAttached = false;
    this.focusWebCtrl = new webview.WebviewController();
    this.scheduleCapture();
  }

  private async openFocusedFrame(idx: number): Promise<void> {
    const pages = this.sheetPages();
    if (idx < 0 || idx >= pages.length) return;
    const gen = ++this.focusLoadGen;
    this.selectedPageIndex = idx;
    const frame = pages[idx];
    const wasFocused = this.focusedMode;
    this.focusedMode = true;
    this.resetGestures();
    this.clearTimer(true);
    this.capturingIndex = null;
    this.syncLiveFrames();
    this.focusFailed = false;
    this.focusedHtml = '';
    if (!wasFocused) {
      this.focusWebAttached = false;
      this.focusWebCtrl = new webview.WebviewController();
    }
    if (frame.blank) {
      this.focusUrl = '';
      return;
    }
    try {
      let rawHtml: string;
      if (frame.file === 'index.html' && this.content.html.length > 0) {
        rawHtml = this.content.html;
      } else {
        const bytes = await this.store.readArtifactFile(this.targetSummary(), frame.file);
        if (gen !== this.focusLoadGen) return;
        rawHtml = utf8Decode(bytes);
      }
      const nextUrl = buildArtifactFrameUrl(this.focusRootUrl, this.version, frame.file);
      this.focusedHtml = prepareCanvasFrameHtml(rawHtml, frame.width, true, true);
      this.focusUrl = nextUrl;
      if (this.focusWebAttached) {
        try { this.focusWebCtrl.loadUrl(nextUrl); } catch { /* ignore */ }
      }
    } catch {
      if (gen === this.focusLoadGen) {
        this.focusedHtml = '';
        this.focusUrl = '';
        this.focusFailed = true;
      }
    }
  }

  build() {
    if (this.loading) {
      Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 22 }); }
        .width('100%').height('100%').justifyContent(FlexAlign.Center).backgroundColor(this.palette.desk);
    } else if (this.doc === null || this.sheetPages().length === 0) {
      Column({ space: 8 }) {
        Text(this.copy().emptyCanvas).fontSize(15).fontWeight(600).fontColor(this.palette.ink);
        Text(this.copy().emptyCanvasHint).fontSize(13).fontColor(this.palette.ink3);
      }.width('100%').height('100%').justifyContent(FlexAlign.Center).backgroundColor(this.palette.desk);
    } else {
      Stack({ alignContent: Alignment.Bottom }) {
        if (this.focusedMode) {
          Column() {
            if (this.sheetPages()[this.selectedPageIndex]?.blank) {
              Column() {
                Text(this.copy().emptyCanvas).fontSize(14).fontColor(this.palette.ink3);
              }.width('100%').layoutWeight(1).justifyContent(FlexAlign.Center);
            } else if (this.focusedHtml.length > 0 && this.focusUrl.length > 0) {
              Web({ src: this.focusUrl, controller: this.focusWebCtrl, incognitoMode: true })
                .width('100%').layoutWeight(1)
                .javaScriptAccess(true)
                .javaScriptOnDocumentStart([{ script: CANVAS_NO_PEERS_SCRIPT, scriptRules: ['*'] }])
                .domStorageAccess(true)
                .fileAccess(false)
                .geolocationAccess(false)
                .databaseAccess(false)
                .multiWindowAccess(false)
                .zoomAccess(true)
                .onControllerAttached((): void => {
                  this.focusWebAttached = true;
                })
                .onDisAppear((): void => {
                  this.focusWebAttached = false;
                })
                .onLoadIntercept((event: OnLoadInterceptEvent): boolean => {
                  const reqUrl = event.data.getRequestUrl();
                  if (reqUrl === this.focusUrl || this.focusFileForUrl(reqUrl) !== undefined) return false;
                  return event.data.isMainFrame();
                })
                .onInterceptRequest((event: OnInterceptRequestEvent): WebResourceResponse =>
                  this.interceptFocusRequest(event.request.getRequestUrl()),
                );
            } else if (this.focusFailed) {
              Column() {
                Text(artifactFrameLoadFailedText(this.language)).fontSize(14).fontColor(this.palette.ink);
              }.width('100%').layoutWeight(1).justifyContent(FlexAlign.Center).padding(24);
            } else {
              Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 18 }); }
                .width('100%').layoutWeight(1).justifyContent(FlexAlign.Center);
            }
          }.width('100%').height('100%').backgroundColor(this.palette.app);
        } else {
          ForEach(
            this.capturingIndex !== null && this.capturingIndex !== this.selectedPageIndex &&
              this.capturingIndex < this.sheetPages().length && this.liveFrames.has(this.capturingIndex)
              ? [this.capturingIndex] : [],
            (capIdx: number) => {
              if (capIdx >= 0 && capIdx < this.sheetPages().length) {
                this.FrameWebSlot(
                  this.sheetPages()[capIdx], capIdx,
                  Math.min(1, this.stageW / Math.max(64, this.sheetPages()[capIdx].width), this.stageH / Math.max(64, this.sheetPages()[capIdx].height)),
                  true,
                  this.stillGen,
                );
              }
            },
            (capIdx: number): string => `cap:${this.stillGen}:${this.activeSheetId}:${this.version}:${capIdx}:${this.retryNonces.get(capIdx) ?? 0}`,
          );
          // Multi-frame interactive pan & pinch canvas stage
          Stack({ alignContent: Alignment.TopStart }) {
            ForEach(this.sheetPages(), (frame: CanvasPageFrame, idx: number) => {
              Column({ space: 3 }) {
                Text(`${idx + 1}  ${frame.name}`)
                  .fontSize(11).fontWeight(FontWeight.Medium)
                  .fontColor(idx === this.selectedPageIndex ? this.palette.control : this.palette.ink2)
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                  .width(Math.max(48, Math.round(frame.width * this.zoomScale)));
                Stack({ alignContent: Alignment.TopStart }) {
                  if (this.stillRev >= 0 && this.stills.has(idx)) {
                    Image(this.stills.get(idx)!.pixelMap).width('100%').height('100%').objectFit(ImageFit.Fill);
                  } else {
                    Column({ space: 4 }) {
                      Text(frame.name).fontSize(12).fontWeight(600).fontColor(this.palette.ink).maxLines(1);
                      Text(`${frame.width} × ${frame.height}`).fontSize(10).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink3);
                      if (frame.blank) {
                        Text(this.language === 'zh-CN' ? '待绘制' : 'Empty frame').fontSize(10).fontColor(this.palette.faint);
                      } else if (this.failedIndices.has(idx) || this.stoppedIndices.has(idx)) {
                        Text(yuyuUiCopy(this.language).canvasFrameRetry).fontSize(10).fontColor(this.palette.ink2).maxLines(2).textAlign(TextAlign.Center);
                      }
                    }
                    .width('100%').height('100%').justifyContent(FlexAlign.Center).padding(8);
                  }
                  if (!frame.blank && frame.file.length > 0 && this.liveFrames.has(idx) &&
                    (idx !== this.capturingIndex || idx === this.selectedPageIndex)) {
                    this.FrameWebSlot(frame, idx, this.zoomScale, false, this.stillGen);
                  }
                }
                .width(Math.max(1, Math.round(frame.width * this.zoomScale)))
                .height(Math.max(1, Math.round(frame.height * this.zoomScale)))
                .backgroundColor(frame.blank ? this.palette.subtle : '#FFFFFF')
                .borderRadius(8)
                .clip(true)
                .border({
                  width: idx === this.selectedPageIndex ? 2 : 0.8,
                  style: frame.blank ? BorderStyle.Dashed : BorderStyle.Solid,
                  color: idx === this.selectedPageIndex ? this.palette.control : this.palette.lineStrong,
                })
                .shadow({ radius: 6, color: '#18000000', offsetX: 0, offsetY: 2 });
              }
              .position({
                x: Math.round(this.panX + frame.x * this.zoomScale),
                y: Math.round(this.panY + frame.y * this.zoomScale),
              })
              .onClick((): void => this.onClickFrame(idx, frame));
            }, (f: CanvasPageFrame, idx: number): string => `${this.stillGen}:${this.activeSheetId}:${f.id}:${idx}`);

            // Render CanvasNotes (sticky & text notes over canvas)
            ForEach(this.sheetNotes(), (note: CanvasNote) => {
              if (note.kind === 'sticky') {
                Column({ space: 4 }) {
                  Text(note.text ?? '')
                    .fontSize(11)
                    .fontColor(this.isDark ? '#FDEEB5' : '#4D3B00')
                    .maxLines(5);
                  if (note.by !== undefined) {
                    Text(note.by).fontSize(9.5).fontColor(this.isDark ? '#D4B86A' : '#8A6B12');
                  }
                }
                .width(Math.max(88, Math.round((note.width ?? 220) * this.zoomScale)))
                .padding(8)
                .borderRadius(8)
                .backgroundColor(this.isDark ? '#5A4812' : '#FFF0B3')
                .opacity(note.done === true ? 0.55 : 1)
                .position({
                  x: Math.round(this.panX + note.x * this.zoomScale),
                  y: Math.round(this.panY + note.y * this.zoomScale),
                });
              } else if (note.kind === 'text' && (note.text ?? '').length > 0) {
                Text(note.text ?? '')
                  .fontSize(Math.max(10, Math.round((note.size ?? 20) * this.zoomScale)))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(canvasNoteColorHex(note.color, this.isDark))
                  .position({
                    x: Math.round(this.panX + note.x * this.zoomScale),
                    y: Math.round(this.panY + note.y * this.zoomScale),
                  });
              }
            }, (n: CanvasNote): string => `${this.activeSheetId}:${n.id}`);
          }
          .width('100%').height('100%').clip(true).backgroundColor(this.palette.desk)
          .onAreaChange((_oldArea: Area, newArea: Area): void => {
            const w = Number(newArea.width);
            const h = Number(newArea.height);
            if (w > 0 && h > 0) {
              this.stageW = w;
              this.stageH = h;
              if (this.fittedSheetId !== this.activeSheetId) {
                if (this.pendingFrameIndex >= 0) {
                  const targetIdx = this.pendingFrameIndex;
                  this.pendingFrameIndex = -1;
                  this.fitFrame(targetIdx);
                } else {
                  this.fitAll();
                }
              }
            }
          })
          .gesture(
            GestureGroup(
              GestureMode.Parallel,
              PanGesture({ fingers: 1 })
                .onActionStart((): void => {
                  this.panStartX = this.panX;
                  this.panStartY = this.panY;
                  this.shiftGesture(1);
                })
                .onActionUpdate((ev: GestureEvent): void => {
                  this.panX = this.panStartX + ev.offsetX;
                  this.panY = this.panStartY + ev.offsetY;
                })
                .onActionEnd((): void => this.shiftGesture(-1))
                .onActionCancel((): void => this.shiftGesture(-1)),
              PinchGesture({ fingers: 2 })
                .onActionStart((): void => {
                  this.pinchStartZoom = this.zoomScale;
                  this.shiftGesture(1);
                })
                .onActionUpdate((ev: GestureEvent): void => {
                  this.zoomScale = Math.max(0.08, Math.min(1.5, this.pinchStartZoom * ev.scale));
                })
                .onActionEnd((): void => this.shiftGesture(-1))
                .onActionCancel((): void => this.shiftGesture(-1)),
            ),
          );
        }

        // Top multi-sheet switcher (if >1 sheet)
        if ((this.doc.sheets.length) > 1) {
          Row({ space: 6 }) {
            ForEach(this.doc.sheets, (sh: CanvasSheet) => {
              Text(sh.name)
                .fontSize(12)
                .fontWeight(this.activeSheetId === sh.id ? 600 : FontWeight.Normal)
                .fontColor(this.activeSheetId === sh.id ? this.palette.onFill : this.palette.ink2)
                .padding({ left: 10, right: 10, top: 5, bottom: 5 })
                .borderRadius(999)
                .backgroundColor(this.activeSheetId === sh.id ? this.palette.inkFill : this.palette.card)
                .onClick((): void => {
                  if (this.activeSheetId !== sh.id) this.clearStills();
                  this.activeSheetId = sh.id;
                  this.selectedPageIndex = 0;
                  this.pendingFrameIndex = -1;
                  this.exitFocusedMode();
                  this.fittedSheetId = '';
                  this.fitAll();
                });
            }, (sh: CanvasSheet): string => sh.id);
          }
          .padding(6)
          .borderRadius(999)
          .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
            colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
            policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
            inactiveColor: this.palette.card,
          })
          .border({ width: 0.5, color: this.palette.line })
          .position({ x: 14, y: 12 });
        }

        // Bottom floating liquid-glass canvasBar
        Row({ space: 8 }) {
          Text(`${Math.round(this.zoomScale * 100)}%`)
            .fontSize(12).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink)
            .padding({ left: 8, right: 6 })
            .onClick((): void => {
              this.fitAll();
            });

          Text('‹').fontSize(16).fontColor(this.palette.ink).padding(6)
            .onClick((): void => this.stepPage(-1));
          Text(`${this.selectedPageIndex + 1} / ${this.sheetPages().length}`)
            .fontSize(12).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink2);
          Text('›').fontSize(16).fontColor(this.palette.ink).padding(6)
            .onClick((): void => this.stepPage(1));

          Text(this.focusedMode ? this.copy().canvasMode : this.copy().focusMode)
            .fontSize(12.5).fontWeight(600)
            .fontColor(this.focusedMode ? this.palette.onFill : this.palette.ink)
            .padding({ left: 10, right: 10, top: 6, bottom: 6 })
            .borderRadius(999)
            .backgroundColor(this.focusedMode ? this.palette.control : this.palette.card)
            .onClick((): void => {
              if (this.focusedMode) {
                this.exitFocusedMode();
              } else {
                void this.openFocusedFrame(this.selectedPageIndex);
              }
            });
        }
        .padding({ left: 6, right: 6, top: 4, bottom: 4 })
        .margin({ bottom: 20 })
        .borderRadius(999)
        .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
          colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
          policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
          inactiveColor: this.palette.card,
        })
        .border({ width: 0.5, color: this.palette.line })
        .shadow({ radius: 10, color: '#22000000', offsetX: 0, offsetY: 4 });
      }
      .width('100%').height('100%');
    }
  }
}

// MARK: - 4. Native Sheet (Workbook) Viewer (`workbook.json`)

interface SheetGridCellSlot {
  colIndex: number;
  cellKey: string;
  address: string;
  width: number;
  cell?: SheetResolvedCell;
  displayText: string;
  isNumeric: boolean;
}

@Component
export struct ArtifactSheetViewer {
  @ObjectLink store: AppStore;
  @Prop art: ArtifactSummary;
  @Prop @Watch('onVersionChanged') version: number = 1;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop initialPlace: string = '';
  @State private loading: boolean = true;
  @State private errorText: string = '';
  @State private workbook: WorkbookModel | null = null;
  @State private activeSheetIndex: number = 0;
  @State private selectedAddress: string = '';
  @State private selectedCellKey: string = '';
  private vScroller: Scroller = new Scroller();
  private hScroller: Scroller = new Scroller();
  private appliedInitialPlace: string = '';
  private pendingScrollX: number = -1;
  private pendingScrollY: number = -1;
  onSourceOffline?: () => void;

  aboutToAppear(): void {
    void this.loadWorkbook();
  }

  onVersionChanged(): void {
    void this.loadWorkbook();
  }

  private copy() {
    return artifactCopy(this.language);
  }

  private async loadWorkbook(): Promise<void> {
    this.loading = true;
    this.errorText = '';
    try {
      const targetArt: ArtifactSummary = {
        id: this.art.id,
        title: this.art.title,
        hostId: this.art.hostId,
        hostName: this.art.hostName,
        kind: this.art.kind,
        version: this.version,
        project: this.art.project,
        sessionId: this.art.sessionId,
        writing: this.art.writing,
        updatedAt: this.art.updatedAt,
        deliverableSourceHostId: this.art.deliverableSourceHostId,
        deliverableSessionId: this.art.deliverableSessionId,
      };
      const bytes = await this.store.readArtifactFile(targetArt, 'workbook.json');
      const parsed = parseWorkbookDocument(utf8Decode(bytes));
      if (parsed === null || parsed.sheets.length === 0) {
        this.errorText = this.copy().emptySheet;
      } else {
        this.workbook = parsed;
        const target = this.initialPlace.length > 0 && this.appliedInitialPlace !== this.initialPlace
          ? resolveSheetInitialTarget(parsed, parseArtifactPlace(this.initialPlace))
          : null;
        if (target !== null) {
          this.appliedInitialPlace = this.initialPlace;
          this.activeSheetIndex = target.sheetIndex;
          this.selectedAddress = target.address;
          this.selectedCellKey = target.cellKey;
          const sheet = parsed.sheets[target.sheetIndex];
          let xOffset = 0;
          for (let c = 0; c < target.col; c++) xOffset += this.colWidthPx(sheet, c);
          let yOffset = 0;
          for (let r = 0; r < target.row; r++) yOffset += this.rowHeightPx(sheet, r);
          this.pendingScrollX = xOffset;
          this.pendingScrollY = yOffset;
        } else {
          if (this.activeSheetIndex >= parsed.sheets.length) this.activeSheetIndex = 0;
          this.selectedAddress = '';
          this.selectedCellKey = '';
          this.pendingScrollX = -1;
          this.pendingScrollY = -1;
        }
      }
    } catch (err) {
      if (err instanceof HostCallError && isHostOfflineErrorCode(err.code) && this.onSourceOffline !== undefined) {
        this.onSourceOffline();
        return;
      }
      this.errorText = friendlyErrorWords(err, this.language);
    } finally {
      this.loading = false;
    }
  }

  private activeSheet(): SheetModel | undefined {
    if (this.workbook === null || this.workbook.sheets.length === 0) return undefined;
    const idx = Math.max(0, Math.min(this.activeSheetIndex, this.workbook.sheets.length - 1));
    return this.workbook.sheets[idx];
  }

  private colWidthPx(sheet: SheetModel, colIdx: number): number {
    const raw: number = sheet.columnWidths[colIdx] ?? DEFAULT_SHEET_COL_WIDTH;
    return Math.max(68, Math.min(240, raw));
  }

  private rowHeightPx(sheet: SheetModel, rowIdx: number): number {
    const raw: number = sheet.rowHeights[rowIdx] ?? DEFAULT_SHEET_ROW_HEIGHT;
    return Math.max(28, Math.min(120, raw));
  }

  private colIndices(sheet: SheetModel): number[] {
    const count = Math.min(40, Math.max(1, sheet.colCount));
    const out: number[] = [];
    for (let c = 0; c < count; c++) out.push(c);
    return out;
  }

  private rowIndices(sheet: SheetModel): number[] {
    const count = Math.min(200, Math.max(1, sheet.rowCount));
    const out: number[] = [];
    for (let r = 0; r < count; r++) out.push(r);
    return out;
  }

  private buildRowSlots(sheet: SheetModel, rowIdx: number): SheetGridCellSlot[] {
    const count = Math.min(40, Math.max(1, sheet.colCount));
    const merges: SheetCellRange[] = sheet.merges;
    const slots: SheetGridCellSlot[] = [];
    let c = 0;
    while (c < count) {
      let spanCols = 1;
      let coveredHoriz = false;
      for (let m = 0; m < merges.length; m++) {
        const mr = merges[m];
        if (rowIdx >= mr.r1 && rowIdx <= mr.r2 && c >= mr.c1 && c <= mr.c2) {
          if (c === mr.c1) {
            spanCols = Math.min(count - c, mr.c2 - mr.c1 + 1);
          } else {
            coveredHoriz = true;
          }
          break;
        }
      }
      if (coveredHoriz) {
        c++;
        continue;
      }
      let width = 0;
      for (let k = 0; k < spanCols; k++) {
        width += this.colWidthPx(sheet, c + k);
      }
      const address: string = `${sheetColumnName(c)}${rowIdx + 1}`;
      const cellKey: string = `${rowIdx},${c}`;
      const cell: SheetResolvedCell | undefined = sheet.cellMap[cellKey];
      const displayText: string = cell !== undefined
        ? (cell.formatted.length > 0 ? cell.formatted : (cell.formula ?? ''))
        : '';
      slots.push({
        colIndex: c,
        cellKey,
        address,
        width,
        cell,
        displayText,
        isNumeric: typeof cell?.value === 'number',
      });
      c += spanCols;
    }
    return slots;
  }

  private selectedCell(): SheetResolvedCell | undefined {
    const sheet = this.activeSheet();
    if (sheet === undefined || this.selectedCellKey.length === 0) return undefined;
    return sheet.cellMap[this.selectedCellKey];
  }

  private inspectorText(): string {
    const cell = this.selectedCell();
    if (cell === undefined) return '';
    const formatted: string = cell.formatted.length > 0
      ? cell.formatted
      : formatSheetCellValue(cell.value, cell.style.format);
    if (cell.formula !== undefined && cell.formula.length > 0) {
      return formatted.length > 0 && formatted !== cell.formula
        ? `${cell.formula}   →   ${formatted}`
        : cell.formula;
    }
    return formatted;
  }

  private cellAlign(style: SheetCellStyle | undefined, isNumeric: boolean): TextAlign {
    if (style?.align === 'center') return TextAlign.Center;
    if (style?.align === 'right') return TextAlign.End;
    if (style?.align === 'left') return TextAlign.Start;
    return isNumeric ? TextAlign.End : TextAlign.Start;
  }

  private cellBg(slot: SheetGridCellSlot, selected: boolean): string {
    if (selected) return this.palette.controlTint;
    const fill = slot.cell?.style?.fill;
    if (fill !== undefined && fill.length > 0) return fill;
    return this.isDark ? '#1B1C20' : '#FFFFFF';
  }

  private cellFg(slot: SheetGridCellSlot): string {
    const color = slot.cell?.style?.color;
    if (color !== undefined && color.length > 0) return color;
    return this.palette.ink;
  }

  private cellDecoration(style: SheetCellStyle | undefined): DecorationStyleInterface {
    if (style?.strike === true) {
      return { type: TextDecorationType.LineThrough };
    }
    if (style?.underline === true) {
      return { type: TextDecorationType.Underline };
    }
    return { type: TextDecorationType.None };
  }

  build() {
    if (this.loading) {
      Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 22 }); }
        .width('100%').height('100%').justifyContent(FlexAlign.Center).backgroundColor(this.palette.desk);
    } else if (this.errorText.length > 0 || this.activeSheet() === undefined) {
      Column({ space: 8 }) {
        Text(this.errorText || this.copy().emptySheet)
          .fontSize(15).fontWeight(600).fontColor(this.palette.ink);
        Text(this.copy().emptySheetHint)
          .fontSize(13).fontColor(this.palette.ink3).textAlign(TextAlign.Center);
      }
      .width('100%').height('100%').padding(24).justifyContent(FlexAlign.Center).backgroundColor(this.palette.desk);
    } else {
      Column({ space: 0 }) {
        // Formula / inspector bar
        Row({ space: 8 }) {
          if (this.selectedAddress.length > 0) {
            Text(this.selectedAddress)
              .fontSize(12)
              .fontFamily(MONO_FONT_FAMILY)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control)
              .padding({ left: 7, right: 7, top: 3, bottom: 3 })
              .borderRadius(6)
              .backgroundColor(this.palette.controlTint);
            Text(this.inspectorText().length > 0 ? this.inspectorText() : '—')
              .fontSize(12.5)
              .fontFamily(this.selectedCell()?.formula !== undefined ? MONO_FONT_FAMILY : '')
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .copyOption(CopyOptions.LocalDevice)
              .layoutWeight(1);
          } else {
            Text(this.copy().formulaBarEmpty)
              .fontSize(12)
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);
          }
        }
        .width('100%')
        .height(38)
        .padding({ left: 12, right: 12 })
        .backgroundColor(this.palette.card)
        .border({ width: { bottom: 0.5 }, color: this.palette.line })
        .alignItems(VerticalAlign.Center);

        // Scrollable 2D spreadsheet grid
        Scroll(this.vScroller) {
          Scroll(this.hScroller) {
            Column({ space: 0 }) {
              // Column header row (A, B, C...)
              Row({ space: 0 }) {
                Text('')
                  .width(42)
                  .height(28)
                  .backgroundColor(this.palette.subtle)
                  .border({ width: { right: 0.5, bottom: 0.5 }, color: this.palette.line });
                ForEach(this.colIndices(this.activeSheet()!), (c: number) => {
                  Text(sheetColumnName(c))
                    .width(this.colWidthPx(this.activeSheet()!, c))
                    .height(28)
                    .fontSize(11.5)
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3)
                    .textAlign(TextAlign.Center)
                    .backgroundColor(this.palette.subtle)
                    .border({ width: { right: 0.5, bottom: 0.5 }, color: this.palette.line });
                }, (c: number): string => `sh-ch-${this.activeSheetIndex}-${c}`);
              }

              // Data rows
              ForEach(this.rowIndices(this.activeSheet()!), (r: number) => {
                Row({ space: 0 }) {
                  Text(String(r + 1))
                    .width(42)
                    .height(this.rowHeightPx(this.activeSheet()!, r))
                    .fontSize(11.5)
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink3)
                    .textAlign(TextAlign.Center)
                    .backgroundColor(this.palette.subtle)
                    .border({ width: { right: 0.5, bottom: 0.5 }, color: this.palette.line });

                  ForEach(
                    this.buildRowSlots(this.activeSheet()!, r),
                    (slot: SheetGridCellSlot) => {
                      Text(slot.displayText)
                        .width(slot.width)
                        .height(this.rowHeightPx(this.activeSheet()!, r))
                        .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                        .fontWeight(slot.cell?.style?.bold === true ? FontWeight.Bold : FontWeight.Normal)
                        .fontStyle(slot.cell?.style?.italic === true ? FontStyle.Italic : FontStyle.Normal)
                        .decoration(this.cellDecoration(slot.cell?.style))
                        .fontFamily(slot.isNumeric ? MONO_FONT_FAMILY : '')
                        .fontColor(this.cellFg(slot))
                        .textAlign(this.cellAlign(slot.cell?.style, slot.isNumeric))
                        .maxLines(slot.cell?.style?.wrap === true ? 4 : 1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                        .backgroundColor(this.cellBg(slot, this.selectedAddress === slot.address))
                        .border({
                          width: this.selectedAddress === slot.address ? 1.5 : 0.5,
                          color: this.selectedAddress === slot.address ? this.palette.control : this.palette.lineSubtle,
                        })
                        .onClick((): void => {
                          this.selectedAddress = slot.address;
                          this.selectedCellKey = slot.cellKey;
                        });
                    },
                    (slot: SheetGridCellSlot): string => `sh-c-${this.activeSheetIndex}-${slot.address}`,
                  );
                }
              }, (r: number): string => `sh-r-${this.activeSheetIndex}-${r}`);
            }
            .alignItems(HorizontalAlign.Start);
          }
          .scrollable(ScrollDirection.Horizontal)
          .scrollBar(BarState.Auto)
          .onAppear((): void => {
            if (this.pendingScrollX > 0) {
              const x = this.pendingScrollX;
              this.pendingScrollX = -1;
              this.hScroller.scrollTo({ xOffset: x, yOffset: 0 });
            }
          });
        }
        .align(Alignment.Top)
        .scrollable(ScrollDirection.Vertical)
        .scrollBar(BarState.Auto)
        .layoutWeight(1)
        .width('100%')
        .backgroundColor(this.palette.desk)
        .onAppear((): void => {
          if (this.pendingScrollY > 0) {
            const y = this.pendingScrollY;
            this.pendingScrollY = -1;
            this.vScroller.scrollTo({ xOffset: 0, yOffset: y });
          }
        });

        // Bottom sheet tabs bar
        if ((this.workbook?.sheets.length ?? 0) > 1) {
          Scroll() {
            Row({ space: 6 }) {
              ForEach(this.workbook?.sheets ?? [], (sh: SheetModel, idx: number) => {
                Text(sh.name)
                  .fontSize(12.5)
                  .fontWeight(this.activeSheetIndex === idx ? FontWeight.Medium : FontWeight.Normal)
                  .fontColor(this.activeSheetIndex === idx ? this.palette.control : this.palette.ink2)
                  .padding({ left: 12, right: 12, top: 6, bottom: 6 })
                  .borderRadius(9)
                  .backgroundColor(this.activeSheetIndex === idx ? this.palette.controlTint : this.palette.subtle)
                  .onClick((): void => {
                    this.activeSheetIndex = idx;
                    this.selectedAddress = '';
                    this.selectedCellKey = '';
                  });
              }, (sh: SheetModel, idx: number): string => `shtab-${idx}-${sh.name}`);
            }
            .padding({ left: 12, right: 12, top: 8, bottom: 10 });
          }
          .scrollable(ScrollDirection.Horizontal)
          .scrollBar(BarState.Off)
          .width('100%')
          .backgroundColor(this.palette.card)
          .border({ width: { top: 0.5 }, color: this.palette.line });
        }
      }
      .width('100%')
      .height('100%');
    }
  }
}
