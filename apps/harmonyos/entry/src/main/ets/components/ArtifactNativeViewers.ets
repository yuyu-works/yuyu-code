// Dedicated native ArkUI viewers for Document, Slides (8 layouts + pager + thumbnails + presenter notes),
// and Canvas (multi-sheet switcher + dot grid + pan/pinch camera + CanvasNotes overlay + Focus mode).

import { webview } from '@kit.ArkWeb';
import { util } from '@kit.ArkTS';
import {
  buildArtifactCsp,
  buildArtifactFrameUrl,
  canvasNoteColorHex,
  DEFAULT_SHEET_COL_WIDTH,
  DEFAULT_SHEET_ROW_HEIGHT,
  formatSheetCellValue,
  isHostOfflineErrorCode,
  isTextArtifactMime,
  normalizeArtifactMimeType,
  parseArtifactPlace,
  parseCanvasDocument,
  parseMarkdown,
  parseSlidesDeck,
  parseWorkbookDocument,
  prepareCanvasFrameHtml,
  resolveArtifactServedPath,
  resolveCanvasInitialTarget,
  resolveCanvasNoteEndpoints,
  resolveDocumentTargetBlockIndex,
  resolveSheetInitialTarget,
  resolveSlideInitialIndex,
  selectLiveCanvasFrameIndices,
  sheetColumnName,
  SLIDE_DARK_PALETTE,
  SLIDE_LIGHT_PALETTE,
  toExactArrayBuffer,
  utf8Decode,
} from '@yuyu/kit';
import type {
  ArtifactSummary,
  CanvasDocumentModel,
  CanvasNote,
  CanvasPageFrame,
  CanvasSheet,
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
import type { ArtifactContent, ArtifactFile } from '../state/LiveSessions';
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
      const parsed = parseMarkdown(source);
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
      this.errorText = err instanceof Error ? err.message : String(err);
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
  @State private loading: boolean = true;
  @State private errorText: string = '';
  @State private deck: SlidesDeck | null = null;
  @State private currentIndex: number = 0;
  @State private showNotes: boolean = false;
  @State private imageUrls: Record<string, string> = {};
  @State private imageRev: number = 0;
  private swiperController: SwiperController = new SwiperController();
  private thumbScroller: Scroller = new Scroller();
  private appliedInitialPlace: string = '';
  onSourceOffline?: () => void;

  aboutToAppear(): void {
    void this.loadDeck();
  }

  onVersionChanged(): void {
    void this.loadDeck();
  }

  private copy() {
    return artifactCopy(this.language);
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
      this.errorText = err instanceof Error ? err.message : String(err);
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

  private pctX(px: number): string {
    return `${(px / this.slideBaseWidth()) * 100}%`;
  }

  private pctY(px: number): string {
    return `${(px / this.slideBaseHeight()) * 100}%`;
  }

  @Builder
  private SlideElementView(el: SlideElement, elIndex: number, pal: SlidePalette, compact: boolean) {
    if (el.type === 'text') {
      Text(el.text ?? '')
        .fontSize(compact ? 5.5 : (el.role === 'title' ? 18 : 13))
        .fontWeight(el.role === 'title' || el.bold === true ? FontWeight.Bold : FontWeight.Normal)
        .fontStyle(el.italic === true ? FontStyle.Italic : FontStyle.Normal)
        .fontColor(el.color ?? pal.text)
        .textAlign(el.align === 'center' ? TextAlign.Center : (el.align === 'right' ? TextAlign.End : TextAlign.Start))
        .maxLines(compact ? 3 : 20)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width(this.pctX(el.w))
        .height(this.pctY(el.h))
        .position({ x: this.pctX(el.x), y: this.pctY(el.y) });
    } else if (el.type === 'image') {
      if (this.resolveSlideImage(el.image).length > 0) {
        Image(this.resolveSlideImage(el.image))
          .objectFit(ImageFit.Contain)
          .borderRadius(compact ? 2 : 4)
          .width(this.pctX(el.w))
          .height(this.pctY(el.h))
          .position({ x: this.pctX(el.x), y: this.pctY(el.y) });
      } else {
        Column() {
          YuyuIcon({ icon: 'artifacts', iconSize: compact ? 8 : 18, tint: pal.muted });
        }
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
        .backgroundColor(pal.surface)
        .borderRadius(compact ? 2 : 4)
        .width(this.pctX(el.w))
        .height(this.pctY(el.h))
        .position({ x: this.pctX(el.x), y: this.pctY(el.y) });
      }
    } else if (el.type === 'shape') {
      Stack({ alignContent: Alignment.Center }) {
        if (el.text !== undefined && el.text.length > 0) {
          Text(el.text)
            .fontSize(compact ? 5 : 11.5)
            .fontColor(el.color ?? pal.text)
            .textAlign(TextAlign.Center)
            .maxLines(compact ? 2 : 6)
            .padding(compact ? 1 : 4);
        }
      }
      .backgroundColor(el.fill ?? pal.surface)
      .border({ width: el.line !== undefined ? 1 : 0, color: el.line ?? Color.Transparent })
      .borderRadius(el.shape === 'ellipse' ? 999 : (compact ? 2 : 6))
      .width(this.pctX(el.w))
      .height(this.pctY(el.h))
      .position({ x: this.pctX(el.x), y: this.pctY(el.y) });
    } else if (el.type === 'table') {
      Column({ space: 0 }) {
        ForEach((el.rows ?? []).slice(0, compact ? 4 : 9), (r: string[], ri: number) => {
          Row() {
            ForEach(r, (cell: string, ci: number) => {
              Text(cell)
                .fontSize(compact ? 4 : (ri === 0 ? 9.5 : 9))
                .fontWeight(ri === 0 ? FontWeight.Medium : FontWeight.Normal)
                .fontColor(pal.text)
                .layoutWeight(1)
                .padding(compact ? 1 : 3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }, (_c: string, ci: number): string => `el-${elIndex}-c-${ri}-${ci}`);
          }
          .width('100%')
          .backgroundColor(ri === 0 ? pal.surface : Color.Transparent)
          .border({ width: { bottom: 0.5 }, color: pal.line });
        }, (_r: string[], ri: number): string => `el-${elIndex}-r-${ri}`);
      }
      .clip(true)
      .border({ width: 0.5, color: pal.line })
      .borderRadius(compact ? 2 : 4)
      .width(this.pctX(el.w))
      .height(this.pctY(el.h))
      .position({ x: this.pctX(el.x), y: this.pctY(el.y) });
    }
  }

  private slidePal(): SlidePalette {
    return this.deck?.theme === 'dark' ? SLIDE_DARK_PALETTE : SLIDE_LIGHT_PALETTE;
  }

  private currentSlide(): SlideItem | undefined {
    return this.deck?.slides[this.currentIndex];
  }

  @Builder
  private SlideCard(slide: SlideItem, pal: SlidePalette, compact: boolean) {
    Stack({ alignContent: Alignment.TopStart }) {
      if (slide.layout !== 'blank') {
        Column({ space: compact ? 3 : 10 }) {
          if (slide.layout === 'title' || slide.layout === 'section') {
            Column({ space: compact ? 4 : 12 }) {
              Row().width(compact ? 18 : 42).height(compact ? 2 : 4).borderRadius(2).backgroundColor(pal.accent);
              Text(slide.title ?? slide.heading ?? '')
                .fontSize(compact ? 8 : (slide.layout === 'title' ? 24 : 20))
                .fontWeight(FontWeight.Bold)
                .fontColor(pal.text)
                .maxLines(compact ? 2 : 4);
              if (slide.subtitle !== undefined && slide.subtitle.length > 0) {
                Text(slide.subtitle)
                  .fontSize(compact ? 6 : 13.5)
                  .fontColor(pal.muted)
                  .maxLines(compact ? 2 : 4);
              }
            }
            .alignItems(HorizontalAlign.Start)
            .justifyContent(FlexAlign.Center)
            .layoutWeight(1)
            .width('100%');
          } else if (slide.layout === 'quote') {
            Column({ space: compact ? 3 : 10 }) {
              Text(`“${slide.quote ?? ''}”`)
                .fontSize(compact ? 7 : 18)
                .fontStyle(FontStyle.Italic)
                .fontColor(pal.text)
                .textAlign(TextAlign.Center)
                .maxLines(compact ? 3 : 6);
              if (slide.attribution !== undefined && slide.attribution.length > 0) {
                Text(`— ${slide.attribution}`)
                  .fontSize(compact ? 5.5 : 12)
                  .fontColor(pal.muted);
              }
            }
            .justifyContent(FlexAlign.Center)
            .alignItems(HorizontalAlign.Center)
            .layoutWeight(1)
            .width('100%');
          } else if (slide.layout === 'stats') {
            Column({ space: compact ? 4 : 14 }) {
              if (slide.heading !== undefined) {
                Text(slide.heading).fontSize(compact ? 7 : 17).fontWeight(FontWeight.Bold).fontColor(pal.text).width('100%');
              }
              Row({ space: compact ? 4 : 12 }) {
                ForEach(slide.stats, (st: SlideStatItem, idx: number) => {
                  Column({ space: compact ? 1 : 4 }) {
                    Text(st.value).fontSize(compact ? 9 : 26).fontWeight(FontWeight.Bold).fontColor(pal.accent);
                    if (st.label !== undefined) {
                      Text(st.label).fontSize(compact ? 5 : 11.5).fontColor(pal.muted).textAlign(TextAlign.Center);
                    }
                  }.layoutWeight(1).alignItems(HorizontalAlign.Center);
                }, (_st: SlideStatItem, idx: number): string => `st-${idx}`);
              }.width('100%').layoutWeight(1).alignItems(VerticalAlign.Center);
            }.layoutWeight(1).width('100%');
          } else if (slide.layout === 'two-column') {
            Column({ space: compact ? 3 : 10 }) {
              if (slide.heading !== undefined) {
                Text(slide.heading).fontSize(compact ? 7 : 17).fontWeight(FontWeight.Bold).fontColor(pal.text).width('100%');
              }
              Row({ space: compact ? 6 : 14 }) {
                ForEach(slide.columns.slice(0, 2), (col: SlideColumnItem, ci: number) => {
                  Column({ space: compact ? 2 : 5 }) {
                    if (col.heading !== undefined) {
                      Text(col.heading).fontSize(compact ? 6 : 13.5).fontWeight(600).fontColor(pal.text);
                    }
                    if (col.text !== undefined) {
                      Text(col.text).fontSize(compact ? 5.5 : 12).fontColor(pal.muted).maxLines(compact ? 3 : 8);
                    }
                    ForEach(col.bullets.slice(0, compact ? 3 : 8), (b: SlideBulletItem, bi: number) => {
                      Text(`• ${b.text}`).fontSize(compact ? 5 : 11.5).fontColor(pal.text).maxLines(compact ? 1 : 3);
                    }, (_b: SlideBulletItem, bi: number): string => `cb-${ci}-${bi}`);
                  }.layoutWeight(1).alignItems(HorizontalAlign.Start);
                }, (_c: SlideColumnItem, ci: number): string => `col-${ci}`);
              }.width('100%').layoutWeight(1).alignItems(VerticalAlign.Top);
            }.layoutWeight(1).width('100%');
          } else if (slide.layout === 'table') {
            Column({ space: compact ? 3 : 8 }) {
              if (slide.heading !== undefined) {
                Text(slide.heading).fontSize(compact ? 7 : 17).fontWeight(FontWeight.Bold).fontColor(pal.text).width('100%');
              }
              Column({ space: 0 }) {
                if (slide.headers.length > 0) {
                  Row() {
                    ForEach(slide.headers, (h: string, hi: number) => {
                      Text(h).fontSize(compact ? 5 : 11).fontWeight(600).fontColor(pal.text)
                        .layoutWeight(1).padding(compact ? 2 : 5).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                    }, (_h: string, hi: number): string => `th-${hi}`);
                  }.width('100%').backgroundColor(pal.surface).border({ width: { bottom: 0.6 }, color: pal.line });
                }
                ForEach(slide.rows.slice(0, compact ? 4 : 10), (r: string[], ri: number) => {
                  Row() {
                    ForEach(r, (cell: string, ci: number) => {
                      Text(cell).fontSize(compact ? 4.5 : 10.5).fontColor(pal.text)
                        .layoutWeight(1).padding(compact ? 2 : 5).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                    }, (_c: string, ci: number): string => `td-${ri}-${ci}`);
                  }.width('100%').border({ width: { bottom: 0.5 }, color: pal.line });
                }, (_r: string[], ri: number): string => `tr-${ri}`);
              }.width('100%').border({ width: 0.6, color: pal.line }).borderRadius(4);
            }.layoutWeight(1).width('100%');
          } else if (slide.layout === 'image') {
            Column({ space: compact ? 3 : 8 }) {
              if (slide.heading !== undefined) {
                Text(slide.heading).fontSize(compact ? 7 : 17).fontWeight(FontWeight.Bold).fontColor(pal.text).width('100%');
              }
              if (this.resolveSlideImage(slide.image).length > 0) {
                Image(this.resolveSlideImage(slide.image))
                  .width('100%')
                  .layoutWeight(1)
                  .objectFit(ImageFit.Contain)
                  .borderRadius(compact ? 3 : 6);
              } else {
                Column() {
                  YuyuIcon({ icon: 'artifacts', iconSize: compact ? 14 : 28, tint: pal.muted });
                  Text(slide.alt ?? slide.image ?? yuyuUiCopy(this.language).imageFallback)
                    .fontSize(compact ? 5 : 12)
                    .fontColor(pal.muted)
                    .margin({ top: 4 })
                    .maxLines(2)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                }.width('100%').layoutWeight(1).justifyContent(FlexAlign.Center).backgroundColor(pal.surface).borderRadius(6);
              }
              if (slide.caption !== undefined && !compact) {
                Text(slide.caption).fontSize(11).fontColor(pal.muted).width('100%').textAlign(TextAlign.Center);
              }
            }.layoutWeight(1).width('100%');
          } else {
            // Default: bullets layout
            Column({ space: compact ? 3 : 10 }) {
              if (slide.heading !== undefined || slide.title !== undefined) {
                Text(slide.heading ?? slide.title ?? '')
                  .fontSize(compact ? 7 : 18).fontWeight(FontWeight.Bold).fontColor(pal.text).width('100%')
                  .maxLines(compact ? 1 : 2);
              }
              Column({ space: compact ? 2 : 6 }) {
                ForEach(slide.bullets.slice(0, compact ? 4 : 10), (b: SlideBulletItem, bi: number) => {
                  Column({ space: 2 }) {
                    Row({ space: compact ? 3 : 6 }) {
                      Text('•').fontSize(compact ? 6 : 13).fontColor(pal.accent);
                      Text(b.text).fontSize(compact ? 5.5 : 13).fontColor(pal.text).layoutWeight(1).maxLines(compact ? 1 : 3);
                    }.width('100%').alignItems(VerticalAlign.Top);
                    if (!compact) {
                      ForEach(b.subBullets, (sb: string, sbi: number) => {
                        Row({ space: 6 }) {
                          Text('◦').fontSize(11.5).fontColor(pal.accent);
                          Text(sb).fontSize(11.5).fontColor(pal.muted).layoutWeight(1);
                        }.width('100%').padding({ left: 16 });
                      }, (_sb: string, sbi: number): string => `sb-${bi}-${sbi}`);
                    }
                  }.width('100%');
                }, (_b: SlideBulletItem, bi: number): string => `b-${bi}`);
              }.width('100%').layoutWeight(1).alignItems(HorizontalAlign.Start);
            }.layoutWeight(1).width('100%');
          }
        }
        .width('100%')
        .height('100%')
        .padding(compact ? 6 : 20);
      }

      if (slide.elements !== undefined && slide.elements.length > 0) {
        ForEach(slide.elements, (el: SlideElement, ei: number) => {
          this.SlideElementView(el, ei, pal, compact);
        }, (_el: SlideElement, ei: number): string => `se-${ei}`);
      }
    }
    .width('100%')
    .aspectRatio(this.deck?.aspect === '4:3' ? 4 / 3 : 16 / 9)
    .backgroundColor(pal.bg)
    .borderRadius(compact ? 6 : 10)
    .clip(true)
    .border({ width: 0.6, color: pal.line })
    .shadow(compact ? { radius: 0, color: '#00000000' } : { radius: 12, color: '#1F000000', offsetX: 0, offsetY: 4 });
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
      Column({ space: 12 }) {
        Swiper(this.swiperController) {
          ForEach(this.deck.slides, (slide: SlideItem, idx: number) => {
            Column() {
              this.SlideCard(slide, this.slidePal(), false);
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 14, bottom: 6 })
            .justifyContent(FlexAlign.Center);
          }, (_s: SlideItem, idx: number): string => `slide-${idx}`);
        }
        .index(this.currentIndex)
        .indicator(false)
        .loop(false)
        .layoutWeight(1)
        .width('100%')
        .onChange((idx: number): void => { this.currentIndex = idx; });

        // Slide counter + Presenter notes toggle
        Row({ space: 10 }) {
          Text(`${this.currentIndex + 1} / ${this.deck.slides.length}`)
            .fontSize(12.5).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink2);
          if ((this.currentSlide()?.notes ?? '').length > 0) {
            Button(this.copy().presenterNotes)
              .height(28).fontSize(12).fontColor(this.showNotes ? this.palette.onFill : this.palette.control)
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
          .constraintSize({ maxHeight: 110 })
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
                  this.SlideCard(slide, this.slidePal(), true);
                }
                .width(92)
                .border({ width: idx === this.currentIndex ? 2 : 0.5, color: idx === this.currentIndex ? this.palette.ink : this.palette.line })
                .borderRadius(7);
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
          .padding({ left: 14, right: 14, bottom: 16 });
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
  @State private preparedHtml: string = '';
  @State private frameUrl: string = '';
  @State private failed: boolean = false;
  private controller: webview.WebviewController = new webview.WebviewController();
  private rootUrl: string = 'https://' + util.generateRandomUUID() + '.artifact.invalid/';
  private loadGen: number = 0;

  aboutToAppear(): void {
    void this.loadFrameHtml();
  }

  aboutToDisappear(): void {
    this.loadGen++;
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
    this.failed = false;
    try {
      let rawHtml: string;
      if (this.frame.file === 'index.html' && this.fallbackIndexHtml.length > 0) {
        rawHtml = this.fallbackIndexHtml;
      } else {
        const bytes = await this.store.readArtifactFile(this.targetSummary(), this.frame.file);
        if (gen !== this.loadGen) return;
        rawHtml = utf8Decode(bytes);
      }
      this.frameUrl = buildArtifactFrameUrl(this.rootUrl, this.version, this.frame.file);
      this.preparedHtml = prepareCanvasFrameHtml(rawHtml, this.frame.width, true, false);
    } catch {
      if (gen === this.loadGen) {
        this.failed = true;
      }
    }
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
        Web({ src: this.frameUrl, controller: this.controller, incognitoMode: true })
          .width(this.frame.width)
          .height(this.frame.height)
          .scale({ x: this.zoomScale, y: this.zoomScale, centerX: 0, centerY: 0 })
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
          );
      } else if (this.failed) {
        Column({ space: 4 }) {
          Text(this.frame.name).fontSize(11).fontWeight(600).fontColor(this.palette.ink).maxLines(1);
          Text(`${this.frame.width} × ${this.frame.height}`)
            .fontSize(10).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink3);
        }
        .width('100%').height('100%').justifyContent(FlexAlign.Center).padding(8);
      } else {
        Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 14 }); }
          .width('100%').height('100%').justifyContent(FlexAlign.Center);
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
  @ObjectLink store: AppStore;
  @Prop art: ArtifactSummary;
  @Prop @Watch('onVersionChanged') version: number = 1;
  @Prop content: ArtifactContent;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop initialPlace: string = '';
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

  aboutToAppear(): void {
    void this.loadCanvas();
  }

  onVersionChanged(): void {
    void this.loadCanvas();
  }

  aboutToDisappear(): void {
    this.focusLoadGen++;
    this.focusWebAttached = false;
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
    this.loading = true;
    try {
      const targetArt = this.targetSummary();
      const filePaths = this.content.files.map((f: ArtifactFile): string => f.path);
      if (filePaths.includes('canvas.json')) {
        const bytes = await this.store.readArtifactFile(targetArt, 'canvas.json');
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
        this.selectedPageIndex = target.frameIndex;
        this.fittedSheetId = '';
        if (target.fitWholeSheet) {
          this.pendingFrameIndex = -1;
          this.fitAll();
        } else {
          this.pendingFrameIndex = target.frameIndex;
          this.fitFrame(target.frameIndex);
          if (target.focus) {
            void this.openFocusedFrame(target.frameIndex);
          }
        }
      } else {
        this.pendingFrameIndex = -1;
        this.activeSheetId = this.doc?.sheets[0]?.id ?? 'canvas-1';
        this.fittedSheetId = '';
        this.fitAll();
      }
    } catch (err) {
      if (err instanceof HostCallError && isHostOfflineErrorCode(err.code) && this.onSourceOffline !== undefined) {
        this.onSourceOffline();
        return;
      }
      this.doc = null;
    } finally {
      this.loading = false;
    }
  }

  private fitFrame(idx: number): void {
    const pages = this.sheetPages();
    if (idx < 0 || idx >= pages.length || this.stageW <= 0 || this.stageH <= 0) {
      this.fitAll();
      return;
    }
    const p = pages[idx];
    const padX = 24;
    const padY = 96;
    const availW = Math.max(120, this.stageW - padX * 2);
    const availH = Math.max(120, this.stageH - padY * 2);
    const fitZ = Math.max(0.08, Math.min(1.5, Math.min(availW / Math.max(120, p.width), availH / Math.max(120, p.height))));
    this.zoomScale = fitZ;
    this.panX = (this.stageW - p.width * fitZ) / 2 - p.x * fitZ;
    this.panY = (this.stageH - p.height * fitZ) / 2 - p.y * fitZ;
    this.fittedSheetId = this.activeSheetId;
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
    this.zoomScale = fitZ;
    this.panX = (this.stageW - contentW * fitZ) / 2 - left * fitZ;
    this.panY = (this.stageH - contentH * fitZ) / 2 - top * fitZ;
    this.fittedSheetId = this.activeSheetId;
  }

  private liveFrameSet(): Set<number> {
    const indices = selectLiveCanvasFrameIndices(
      this.sheetPages(),
      this.selectedPageIndex,
      this.panX,
      this.panY,
      this.zoomScale,
      this.stageW,
      this.stageH,
      6,
    );
    return new Set<number>(indices);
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
  }

  private async openFocusedFrame(idx: number): Promise<void> {
    const pages = this.sheetPages();
    if (idx < 0 || idx >= pages.length) return;
    const gen = ++this.focusLoadGen;
    this.selectedPageIndex = idx;
    const frame = pages[idx];
    const wasFocused = this.focusedMode;
    this.focusedMode = true;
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
                  if (!frame.blank && frame.file.length > 0 && this.liveFrameSet().has(idx)) {
                    CanvasFrameWebView({
                      store: this.store,
                      art: this.art,
                      version: this.version,
                      files: this.content.files,
                      fallbackIndexHtml: this.content.html,
                      frame: frame,
                      zoomScale: this.zoomScale,
                      palette: this.palette,
                    });
                  } else {
                    Column({ space: 4 }) {
                      Text(frame.name).fontSize(12).fontWeight(600).fontColor(this.palette.ink).maxLines(1);
                      Text(`${frame.width} × ${frame.height}`).fontSize(10).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink3);
                      if (frame.blank) {
                        Text(this.language === 'zh-CN' ? '待绘制' : 'Empty frame').fontSize(10).fontColor(this.palette.faint);
                      }
                    }
                    .width('100%').height('100%').justifyContent(FlexAlign.Center).padding(8);
                  }
                }
                .width(Math.max(48, Math.round(frame.width * this.zoomScale)))
                .height(Math.max(48, Math.round(frame.height * this.zoomScale)))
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
              .onClick((): void => {
                if (this.selectedPageIndex === idx && !frame.blank) {
                  void this.openFocusedFrame(idx);
                } else {
                  this.selectedPageIndex = idx;
                }
              });
            }, (f: CanvasPageFrame, idx: number): string => `${this.activeSheetId}:${f.id}:${idx}`);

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
                })
                .onActionUpdate((ev: GestureEvent): void => {
                  this.panX = this.panStartX + ev.offsetX;
                  this.panY = this.panStartY + ev.offsetY;
                }),
              PinchGesture({ fingers: 2 })
                .onActionStart((): void => { this.pinchStartZoom = this.zoomScale; })
                .onActionUpdate((ev: GestureEvent): void => {
                  this.zoomScale = Math.max(0.08, Math.min(1.5, this.pinchStartZoom * ev.scale));
                }),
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
            .onClick((): void => {
              if (this.selectedPageIndex > 0) {
                const next = this.selectedPageIndex - 1;
                if (this.focusedMode) void this.openFocusedFrame(next);
                else this.selectedPageIndex = next;
              }
            });
          Text(`${this.selectedPageIndex + 1} / ${this.sheetPages().length}`)
            .fontSize(12).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink2);
          Text('›').fontSize(16).fontColor(this.palette.ink).padding(6)
            .onClick((): void => {
              if (this.selectedPageIndex < this.sheetPages().length - 1) {
                const next = this.selectedPageIndex + 1;
                if (this.focusedMode) void this.openFocusedFrame(next);
                else this.selectedPageIndex = next;
              }
            });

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
      this.errorText = err instanceof Error ? err.message : String(err);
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
