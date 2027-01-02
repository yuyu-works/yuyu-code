import type { TranscriptHit } from './TranscriptSearch';
import { common } from '@kit.AbilityKit';
import { openGuardedExternalLink } from '../state/ExternalLinkGuard';
import { pasteboard } from '@kit.BasicServicesKit';
import { image } from '@kit.ImageKit';
import {
  basenameOfPath,
  hasUnnamedArtifact,
  gitHubReferencesIn,
  linkGitHubMentions,
  parseGitHubReference,
  placeThreadRefs,
  splitFileLineSuffix,
  splitMathErrorSource,
  threadRefRanges,
  threadRefTargetOf,
  tokenizeCodeLine,
  unnamedArtifactId,
} from '@yuyu/kit';
import type {
  GitHubReference,
  InlineMathForm,
  MarkdownAlertKind,
  MarkdownBlock,
  MarkdownSpan,
  SyntaxToken,
  TableAlign,
  ThreadRefPart,
  ThreadRefRange,
} from '@yuyu/kit';
import { ARTIFACT_TITLES_REVISION_KEY, artifactTitles } from '../state/ArtifactTitles';
import { SYSTEM_FONT_SCALE_KEY } from '../entryability/EntryAbility';
import {
  appendInlineMathWidthBucket,
  argbHexToCssColor,
  buildInlineMathKey,
  computeEffectiveFontVp,
  fitInlineMathSize,
  INLINE_MATH_REVISION_KEY,
  inlineMathStore,
  mathWidthBucket,
  maxInlineMathWidthVp,
  resolveMathContainerWidthVp,
} from '../state/InlineMathStore';
import type { InlineMathCacheEntry } from '../state/InlineMathStore';
import type { ReplyGalleryLoader } from '../state/ReplyGalleryCache';
import type { ThreadRefDirectory } from '../state/ThreadRefDirectory';
import type { ThemePalette } from '../theme/Palette';
import type { ThreadPaletteBox } from './ThreadRowBoxes';
import {
  YUYU_READING_FONT_KEY,
  ReadingFontChoice,
  SERIF_FONT_FAMILY,
  scaledFont,
  themeCodeFontFamily,
  themeProseFontFamily,
  themeUiFontFamily,
} from '../theme/Typography';
import type { AppLanguage } from '../theme/Strings';
import { sessionStrings } from '../theme/SessionStrings';
import { GitHubReferenceChip } from './GitHubReferenceChip';
import { YuyuIcon } from './YuyuIcon';
import { askLinkConfirmation } from './LinkConfirmationSheet';
import { ReplyGalleryCard } from './ReplyGalleryCard';
import { RichBlockWebView } from './RichBlockWebView';
import { RunningThreadRefs, runningMarkPlaceholder } from './RunningThreadRefs';
import { NO_THREAD_REF_PRESS, ThreadRefPress, threadRefMarkImage } from './ThreadRefViews';

const CODE_COLLAPSE_THRESHOLD = 20;
const CODE_PREVIEW_LINES = 7;

@Component
struct MarkdownCode {
  @Prop code: string = '';
  @Prop @Watch('revealLine') searchLine: number = -1;
  @Prop searchAnchor: string = '';

  aboutToAppear(): void {
    this.revealLine();
  }

  revealLine(): void {
    if (this.searchLine >= CODE_PREVIEW_LINES) this.expanded = true;
  }
  @Prop codeLanguage: string = '';
  @Prop title: string = '';
  paletteBox?: ThreadPaletteBox = undefined;
  @Prop paletteVersion: number = 0;
  @Prop palette?: ThemePalette = undefined;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onSelectLine?: (words: string) => void;
  @State expanded: boolean = false;
  @State copied: boolean = false;
  private copyTimer: number = -1;

  private activePalette(): ThemePalette {
    const _v = this.paletteVersion;
    void _v;
    return this.paletteBox !== undefined ? this.paletteBox.current : this.palette!;
  }

  aboutToDisappear(): void {
    clearTimeout(this.copyTimer);
  }

  private tokenColor(kind: string): string {
    const p = this.activePalette();
    switch (kind) {
      case 'keyword': return p.syntaxKeyword;
      case 'string': return p.syntaxString;
      case 'number': return p.syntaxNumber;
      case 'function': return p.syntaxFunction;
      case 'type': return p.syntaxType;
      case 'comment': return p.syntaxComment;
      default: return p.ink;
    }
  }

  private allLines(): string[] {
    const trimmed = this.code.endsWith('\n') ? this.code.slice(0, this.code.length - 1) : this.code;
    return trimmed.length === 0 ? [''] : trimmed.split('\n');
  }

  private visibleLines(): string[] {
    const lines = this.allLines();
    return this.expanded || lines.length <= CODE_COLLAPSE_THRESHOLD ? lines : lines.slice(0, CODE_PREVIEW_LINES);
  }

  private headerLabel(): string {
    return this.title.length > 0 ? this.title : this.codeLanguage;
  }

  private isCompact(): boolean {
    return this.headerLabel().length === 0 && this.allLines().length <= 3;
  }

  private copyCode(): void {
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, this.code);
      void pasteboard.getSystemPasteboard().setData(data);
      this.copied = true;
      clearTimeout(this.copyTimer);
      this.copyTimer = setTimeout((): void => {
        this.copied = false;
      }, 1800);
    } catch {
      // Ignore pasteboard unavailability in preview/test environments.
    }
  }

  @Builder
  private CopyButton() {
    Button() {
      YuyuIcon({
        icon: this.copied ? 'check' : 'copy',
        iconSize: 13,
        tint: this.copied ? this.activePalette().ok : this.activePalette().threadMuted,
      });
    }
    .width(30)
    .height(28)
    .backgroundColor(Color.Transparent)
    .accessibilityText(this.copied
      ? (this.language === 'zh-CN' ? '已复制' : 'Copied')
      : (this.language === 'zh-CN' ? '复制代码' : 'Copy code'))
    .onClick((): void => this.copyCode());
  }

  build() {
    Column({ space: 0 }) {
      if (!this.isCompact()) {
        Row({ space: 8 }) {
          Text(this.headerLabel())
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.activePalette().codeBlockHeaderFg)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
          this.CopyButton();
        }
        .width('100%')
        .padding({ left: 12, right: 4, top: 2 })
        .alignItems(VerticalAlign.Center);
      }

      Stack({ alignContent: Alignment.TopEnd }) {
        Scroll() {
          Column({ space: 3 }) {
            ForEach(this.visibleLines(), (line: string, index: number) => {
              Text() {
                ForEach(tokenizeCodeLine(line.length > 0 ? line : ' '), (token: SyntaxToken) => {
                  Span(token.text).fontColor(this.tokenColor(token.kind));
                }, (token: SyntaxToken, tokenIndex: number): string => `${tokenIndex}:${token.kind}:${token.text}`);
              }
              .id(this.searchLine === index ? this.searchAnchor : '')
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontFamily(themeCodeFontFamily())
              .copyOption(this.onSelectLine ? CopyOptions.LocalDevice : CopyOptions.None)
              .onTextSelectionChange((start: number, end: number): void => {
                if (end > start && start >= 0) this.onSelectLine?.(line.slice(start, end));
              })
              .maxLines(1);
            }, (line: string, index: number): string => `${index}:${line}`);
          }
          .alignItems(HorizontalAlign.Start)
          .padding({
            left: 12,
            right: this.isCompact() ? 38 : 12,
            top: this.isCompact() ? 10 : 4,
            bottom: 10,
          });
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .align(Alignment.Start)
        .width('100%');

        if (this.isCompact()) {
          Column() {
            this.CopyButton();
          }
          .padding({ top: 4, right: 4 });
        }
      }
      .width('100%');

      if (this.allLines().length > CODE_COLLAPSE_THRESHOLD) {
        Row() {
          Button() {
            Row({ space: 4 }) {
              Text(this.expanded
                ? sessionStrings(this.language).showLess
                : (this.language === 'zh-CN'
                  ? `显示其余 ${this.allLines().length - CODE_PREVIEW_LINES} 行`
                  : `Show ${this.allLines().length - CODE_PREVIEW_LINES} more lines`))
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.activePalette().ink2);
              YuyuIcon({
                icon: this.expanded ? 'chevron-up' : 'chevron-down',
                iconSize: 11,
                tint: this.activePalette().ink2,
              });
            }
            .padding({ left: 10, right: 10, top: 5, bottom: 5 });
          }
          .backgroundColor(this.activePalette().card)
          .border({ width: 0.5, color: this.activePalette().lineSubtle })
          .borderRadius(999)
          .onClick((): void => { this.expanded = !this.expanded; });
        }
        .width('100%')
        .justifyContent(FlexAlign.Center)
        .padding({ top: 2, bottom: 8 });
      }
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .borderRadius(this.activePalette().radii.codeBlock)
    .clip(true)
    .backgroundColor(this.activePalette().codeBlock)
    .border({ width: 0.5, color: this.activePalette().codeBlockBorder });
  }
}

@Component
export struct MarkdownText {
  @Prop @Watch('onBlocks') blocks?: MarkdownBlock[] = undefined;
  /** Immutable blocks passed by reference when the row key already recreates the component on content changes. */
  staticBlocks?: MarkdownBlock[] = undefined;
  paletteBox?: ThreadPaletteBox = undefined;
  @Prop @Watch('syncInlineMath') paletteVersion: number = 0;
  @Prop @Watch('syncInlineMath') palette?: ThemePalette = undefined;
  @Prop language: AppLanguage = 'en';
  @Prop @Watch('syncInlineMath') textSizeIndex: number = 2;
  @Prop user: boolean = false;
  @Prop availableWidthVp: number = 0;
  @Prop @Watch('syncInlineMath') isDark: boolean = false;
  @Prop streaming: boolean = false;
  @Prop scrollAnchorIndex: number = -1;
  @Prop searchHit: TranscriptHit | null = null;
  onSearchText?: (controller: TextController) => void;
  @Prop galleryOnline: boolean = true;
  @StorageProp(INLINE_MATH_REVISION_KEY) @Watch('onInlineMathRevision') private inlineMathRev: number = 0;
  @StorageProp(SYSTEM_FONT_SCALE_KEY) @Watch('syncInlineMath') private systemFontScale: number = 1;
  @StorageProp(YUYU_READING_FONT_KEY) private readingFont: ReadingFontChoice = 'system';
  @StorageProp(ARTIFACT_TITLES_REVISION_KEY) private artifactTitlesRev: number = 0;
  @State private mathRenderTick: number = 0;
  @State private containerWidthVp: number = 320;
  @State private copiedDisplayMathKey: string = '';
  private copiedDisplayMathTimer: number = -1;
  private retainedMathKeys: string[] = [];
  private needsArtifactTitles: boolean = false;
  onOpenLocalLink?: (rawTarget: string) => void;
  onOpenArtifactLink?: (rawUrl: string) => void;
  onAnchorPosition?: (yOffsetVp: number) => void;
  onSelectWords?: (block: MarkdownBlock, words: string) => void;
  onOpenGalleryImage?: (path: string) => void;
  galleryLoader?: ReplyGalleryLoader;
  /** Finds the sessions and Bot requests a reply names; absent where the text is in no thread. */
  threadRefs?: ThreadRefDirectory;
  @State private threadRefTick: number = 0;
  @State private githubRefs: GitHubReference[] = [];
  @State private githubVisible: boolean = false;
  private stopRepository?: () => void;
  private linkedSpans = new WeakMap<MarkdownSpan[], MarkdownSpan[]>();
  private namesThreadRefs: boolean = false;
  private threadRefToken: string = '';
  private threadRefPresses: Map<string, ThreadRefPress> = new Map();
  private onThreadRefsChanged: () => void = (): void => {
    const next = this.blocksRefToken();
    if (next === this.threadRefToken) return;
    this.threadRefToken = next;
    this.threadRefTick++;
  };

  private resolvedBlocks(): MarkdownBlock[] {
    return this.staticBlocks ?? this.blocks ?? [];
  }

  private activePalette(): ThemePalette {
    const _v = this.paletteVersion;
    void _v;
    return this.paletteBox !== undefined ? this.paletteBox.current : this.palette!;
  }

  /** Follows the records the text names, and nothing when it names none. */
  private syncThreadRefs(): void {
    const refs = this.threadRefs;
    if (refs === undefined) return;
    const names = this.resolvedBlocks().some((block: MarkdownBlock): boolean => this.blockNamesRef(block));
    if (names && !this.namesThreadRefs) refs.subscribe(this.onThreadRefsChanged);
    if (!names && this.namesThreadRefs) refs.unsubscribe(this.onThreadRefsChanged);
    this.namesThreadRefs = names;
    this.threadRefToken = names ? this.blocksRefToken() : '';
  }

  private blockNamesRef(block: MarkdownBlock): boolean {
    const names = (span: MarkdownSpan): boolean => threadRefTargetOf(span) !== null;
    return block.spans.some(names) ||
      (block.rows ?? []).some((row: MarkdownSpan[][]): boolean =>
        row.some((cell: MarkdownSpan[]): boolean => cell.some(names)));
  }

  private blocksRefToken(): string {
    return this.resolvedBlocks().map((block: MarkdownBlock): string => this.blockRefToken(block)).join('\n');
  }

  /** What the references of a block show now; a change of it makes that block again. */
  private blockRefToken(block: MarkdownBlock): string {
    if (this.threadRefs === undefined) return '';
    let token = this.spansRefToken(block.spans);
    for (const row of block.rows ?? []) {
      for (const cell of row) token += this.spansRefToken(cell);
    }
    return token;
  }

  private spansRefToken(spans: MarkdownSpan[]): string {
    let token = '';
    for (const span of this.placed(spans)) {
      if (span.threadRef !== undefined) token += this.refPartKey(span.threadRef, span.text);
    }
    return token;
  }

  private refPartKey(part: ThreadRefPart, text: string): string {
    const view = part.view;
    const layout = part.role === 'mark' && view?.mark === 'running'
      ? `|${this.textSizeIndex}:${this.artifactTitlesRev}:${this.threadRefs?.reduceMotion}` : '';
    return `${layout}|${part.role}:${part.target.id}:${view?.mark ?? ''}:${view?.spoken ?? ''}:${view?.dim === true ? 'd' : ''}:${view?.title ?? ''}:${text}`;
  }

  private placed(spans: MarkdownSpan[]): MarkdownSpan[] {
    const github = this.threadRefs?.github;
    if (!github) return placeThreadRefs(spans, this.threadRefs);
    let linked = this.linkedSpans.get(spans);
    if (linked === undefined) {
      linked = linkGitHubMentions(spans, github.repository);
      this.linkedSpans.set(spans, linked);
    }
    return placeThreadRefs(linked, this.threadRefs);
  }

  private namesListedRef(spans: MarkdownSpan[], runningOnly: boolean = false): boolean {
    return this.threadRefs !== undefined &&
      this.placed(spans).some((span: MarkdownSpan): boolean => runningOnly
        ? span.threadRef?.role === 'mark' && span.threadRef.view?.mark === 'running'
        : span.threadRef?.view !== undefined);
  }

  /** A paragraph's words with each reference's status before its title, in reading order. */
  private spokenText(spans: MarkdownSpan[]): string {
    if (!this.namesListedRef(spans)) return '';
    return this.placed(spans).map((span: MarkdownSpan): string =>
      span.threadRef?.role === 'mark' ? `${span.threadRef.view?.spoken ?? ''}, ` : span.text).join('');
  }

  private matchesSearch(key: string): boolean {
    const hit = this.searchHit;
    const list = this.resolvedBlocks();
    if (!hit || hit.line >= 0 || !list[hit.block]) return false;
    return this.blockRenderKey(list[hit.block], hit.block) + hit.cell === key;
  }

  private inlineController(key: string, spans: MarkdownSpan[], font: number, bold: boolean, muted: boolean): TextController {
    const controller = this.refPress(key, spans, font, bold, muted).controller;
    if (this.matchesSearch(key)) this.onSearchText?.(controller);
    return controller;
  }

  private refPress(key: string, spans: MarkdownSpan[], font: number, bold: boolean, muted: boolean): ThreadRefPress {
    let press = this.threadRefPresses.get(key);
    if (press === undefined) {
      press = new ThreadRefPress();
      this.threadRefPresses.set(key, press);
    }
    press.toPx = (vp: number): number => this.getUIContext().vp2px(vp);
    press.onDetails = (target): void => this.threadRefs?.onDetails(target);
    press.ranges = (): ThreadRefRange[] => this.refRanges(spans, font, bold, muted);
    return press;
  }

  /** Where the references are in the text `Inline` draws, counted as it draws each span. */
  private refRanges(spans: MarkdownSpan[], font: number, bold: boolean, muted: boolean): ThreadRefRange[] {
    return threadRefRanges(this.placed(spans), (span: MarkdownSpan): string => this.linkText(span),
      (span: MarkdownSpan): InlineMathForm => {
        if (this.inlineMathPixelMap(span, font, bold, muted) !== undefined) return 'image';
        return this.inlineMathIsParseError(span, font, bold, muted) ? 'error' : 'padded';
      });
  }

  private refMarkSize(font: number): number {
    return Math.round(scaledFont(font, this.textSizeIndex) * 0.92);
  }

  private refInk(part: ThreadRefPart): string {
    const p = this.activePalette();
    if (part.role !== 'title') return p.ink3;
    return part.view?.dim === true ? p.ink2 : p.ink;
  }


  private onInlineMathRevision(): void {
    this.mathRenderTick = this.inlineMathRev;
  }

  private proseFontFamily(): string {
    if (this.user) return themeUiFontFamily();
    return themeProseFontFamily(this.readingFont);
  }

  aboutToAppear(): void {
    inlineMathStore.ensureStorageInitialized();
    this.mathRenderTick = this.inlineMathRev;
    this.onBlocks();
  }

  aboutToDisappear(): void {
    this.stopRepository?.();
    this.setNeedsArtifactTitles(false);
    clearTimeout(this.copiedDisplayMathTimer);
    if (this.namesThreadRefs) this.threadRefs?.unsubscribe(this.onThreadRefsChanged);
    if (this.retainedMathKeys.length > 0) {
      inlineMathStore.release(this.retainedMathKeys);
      this.retainedMathKeys = [];
    }
  }

  private onBlocks(): void {
    const list = this.resolvedBlocks();
    this.syncInlineMath();
    this.setNeedsArtifactTitles(hasUnnamedArtifact(list));
    this.stopRepository?.();
    const github = this.threadRefs?.github;
    if (!github) {
      this.syncThreadRefs();
      return;
    }
    const refresh = (): void => {
      this.linkedSpans = new WeakMap<MarkdownSpan[], MarkdownSpan[]>();
      this.githubRefs = gitHubReferencesIn(this.resolvedBlocks(), github.repository);
      this.threadRefTick++;
    };
    refresh();
    this.syncThreadRefs();
    this.stopRepository = github.onRepository(refresh);
  }

  private setNeedsArtifactTitles(needed: boolean): void {
    if (needed === this.needsArtifactTitles) return;
    this.needsArtifactTitles = needed;
    if (needed) artifactTitles.show();
    else artifactTitles.hide();
  }

  /** The words of a link, which for one that is only an artifact's address are its title. */
  private linkText(span: MarkdownSpan): string {
    const artifactId = unnamedArtifactId(span);
    // Read the revision so ArkUI V1 draws the text again when the titles change.
    if (artifactId.length === 0 || this.artifactTitlesRev < 0) return span.text;
    return artifactTitles.name(artifactId, this.language);
  }

  private effectiveFontVp(baseFp: number): number {
    return computeEffectiveFontVp(scaledFont(baseFp, this.textSizeIndex), this.systemFontScale);
  }

  private displayMathFontVp(): number {
    return Math.max(10, Math.round(this.effectiveFontVp(15) * 1.1 * 10) / 10);
  }

  private effectiveContainerWidthVp(): number {
    return resolveMathContainerWidthVp(this.user, this.containerWidthVp, this.availableWidthVp);
  }

  private maxInlineMathWidth(indentVp: number): number {
    return maxInlineMathWidthVp(this.effectiveContainerWidthVp(), indentVp);
  }

  private isDisplayMathBlock(block: MarkdownBlock): boolean {
    return block.kind === 'code' &&
      (block.language ?? '').toLowerCase() === 'math' &&
      (block.code ?? '').trim().length > 0;
  }

  private inlineMathCssColor(span: MarkdownSpan, bold: boolean, muted: boolean): string {
    const p = this.activePalette();
    const raw = muted
      ? p.ink3
      : (this.user ? p.messageUserFg : (bold || span.bold === true ? p.ink : p.prose));
    return argbHexToCssColor(raw);
  }

  private displayMathInkColor(): string {
    const p = this.activePalette();
    return this.user ? p.messageUserFg : p.ink;
  }

  private displayMathCssColor(): string {
    return argbHexToCssColor(this.displayMathInkColor());
  }

  private displayMathKey(block: MarkdownBlock): string {
    return buildInlineMathKey(
      (block.code ?? '').trim(),
      this.displayMathCssColor(),
      this.displayMathFontVp(),
      this.isDark,
      true,
    );
  }

  private collectInlineMathFromSpans(
    spans: MarkdownSpan[],
    font: number,
    bold: boolean,
    muted: boolean,
    seen: Set<string>,
    outKeys: string[],
  ): void {
    const fontSizeVp = this.effectiveFontVp(font);
    for (let i = 0; i < spans.length; i++) {
      const span = spans[i];
      if (span.style !== 'code' || span.inlineMath !== true) continue;
      const colorCss = this.inlineMathCssColor(span, bold, muted);
      const key = inlineMathStore.request(span.text, colorCss, fontSizeVp, this.isDark, false);
      if (!seen.has(key)) {
        seen.add(key);
        outKeys.push(key);
      }
    }
  }

  /** Scans all inline and display math formulas in the current blocks and retains their off-screen cache entries. */
  private syncInlineMath(): void {
    const seen = new Set<string>();
    const nextKeys: string[] = [];
    const list = this.resolvedBlocks();
    for (let i = 0; i < list.length; i++) {
      const block = list[i];
      if (this.isDisplayMathBlock(block)) {
        if (!(this.streaming && block.unclosed === true)) {
          const key = inlineMathStore.request(
            (block.code ?? '').trim(),
            this.displayMathCssColor(),
            this.displayMathFontVp(),
            this.isDark,
            true,
          );
          if (!seen.has(key)) {
            seen.add(key);
            nextKeys.push(key);
          }
        }
      } else if (block.kind === 'table' && block.rows !== undefined) {
        for (let r = 0; r < block.rows.length; r++) {
          const row = block.rows[r];
          for (let c = 0; c < row.length; c++) {
            this.collectInlineMathFromSpans(row[c], 13.5, r === 0, r === 0, seen, nextKeys);
          }
        }
      } else if (block.kind === 'list') {
        this.collectInlineMathFromSpans(block.spans, 16, false, block.task === true, seen, nextKeys);
      } else if (block.kind === 'quote') {
        this.collectInlineMathFromSpans(block.spans, 16, false, block.alertKind === undefined, seen, nextKeys);
      } else if (block.kind !== 'code' && block.kind !== 'rule' && block.kind !== 'card_gallery') {
        const font = block.kind === 'heading' && (block.level ?? 0) <= 2 ? 17 : 16;
        this.collectInlineMathFromSpans(block.spans, font, block.kind === 'heading', false, seen, nextKeys);
      }
    }
    if (nextKeys.length > 0) {
      inlineMathStore.retain(nextKeys);
    }
    if (this.retainedMathKeys.length > 0) {
      inlineMathStore.release(this.retainedMathKeys);
    }
    this.retainedMathKeys = nextKeys;
  }

  private lookupInlineMath(
    span: MarkdownSpan,
    font: number,
    bold: boolean,
    muted: boolean,
  ): InlineMathCacheEntry<image.PixelMap> | undefined {
    // Read both inlineMathRev and mathRenderTick so ArkUI V1 tracks inline math completions across blocks and tables.
    if (this.inlineMathRev < 0 || this.mathRenderTick < 0) return undefined;
    const key = buildInlineMathKey(
      span.text.trim(),
      this.inlineMathCssColor(span, bold, muted),
      this.effectiveFontVp(font),
      this.isDark,
      false,
    );
    return inlineMathStore.peek(key);
  }

  private lookupDisplayMath(block: MarkdownBlock): InlineMathCacheEntry<image.PixelMap> | undefined {
    if (this.inlineMathRev < 0 || this.mathRenderTick < 0) return undefined;
    if (!this.isDisplayMathBlock(block)) return undefined;
    return inlineMathStore.peek(this.displayMathKey(block));
  }

  private displayMathPixelMap(block: MarkdownBlock): image.PixelMap | undefined {
    const entry = this.lookupDisplayMath(block);
    return entry !== undefined && entry.status === 'ready' ? entry.image : undefined;
  }

  private displayMathWidth(block: MarkdownBlock): number {
    const entry = this.lookupDisplayMath(block);
    return entry !== undefined && entry.status === 'ready' ? entry.widthVp : 24;
  }

  private displayMathHeight(block: MarkdownBlock): number {
    const entry = this.lookupDisplayMath(block);
    return entry !== undefined && entry.status === 'ready' ? entry.heightVp : 24;
  }

  private displayMathIsWide(block: MarkdownBlock): boolean {
    const eqReserve = (block.equationNumber ?? 0) > 0 ? 44 : 16;
    const available = Math.max(120, this.effectiveContainerWidthVp() - this.listBlockIndent(block) - eqReserve);
    return this.displayMathWidth(block) > available;
  }

  private displayMathIsParseError(block: MarkdownBlock): boolean {
    const entry = this.lookupDisplayMath(block);
    return entry !== undefined && entry.status === 'failed' && entry.isParseError;
  }

  private displayMathErrorMessage(block: MarkdownBlock): string {
    const entry = this.lookupDisplayMath(block);
    const msg = entry?.errorMessage ?? '';
    return msg.length > 0 ? msg : (this.language === 'zh-CN' ? '渲染失败' : 'Could not render');
  }

  private displayMathErrorFine(block: MarkdownBlock): string {
    const entry = this.lookupDisplayMath(block);
    if (entry === undefined) return '';
    return splitMathErrorSource((block.code ?? '').trim(), entry.errorStart).fine;
  }

  private displayMathErrorWrong(block: MarkdownBlock): string {
    const entry = this.lookupDisplayMath(block);
    const source = (block.code ?? '').trim();
    if (entry === undefined) return source;
    return splitMathErrorSource(source, entry.errorStart).wrong;
  }

  private copyDisplayMath(block: MarkdownBlock): void {
    const source = block.code ?? '';
    const key = this.displayMathKey(block);
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, source);
      void pasteboard.getSystemPasteboard().setData(data);
      this.copiedDisplayMathKey = key;
      clearTimeout(this.copiedDisplayMathTimer);
      this.copiedDisplayMathTimer = setTimeout((): void => {
        if (this.copiedDisplayMathKey === key) {
          this.copiedDisplayMathKey = '';
        }
      }, 1500);
    } catch {
      // Ignore pasteboard unavailability in preview/test environments.
    }
  }

  private inlineMathPixelMap(
    span: MarkdownSpan,
    font: number,
    bold: boolean,
    muted: boolean,
  ): image.PixelMap | undefined {
    const entry = this.lookupInlineMath(span, font, bold, muted);
    return entry !== undefined && entry.status === 'ready' ? entry.image : undefined;
  }

  private inlineMathDisplayWidth(
    span: MarkdownSpan,
    font: number,
    bold: boolean,
    muted: boolean,
    maxWidthVp: number,
  ): number {
    const entry = this.lookupInlineMath(span, font, bold, muted);
    if (entry === undefined || entry.status !== 'ready') return 16;
    return fitInlineMathSize(entry.widthVp, entry.heightVp, maxWidthVp).width;
  }

  private inlineMathDisplayHeight(
    span: MarkdownSpan,
    font: number,
    bold: boolean,
    muted: boolean,
    maxWidthVp: number,
  ): number {
    const entry = this.lookupInlineMath(span, font, bold, muted);
    if (entry === undefined || entry.status !== 'ready') return 16;
    return fitInlineMathSize(entry.widthVp, entry.heightVp, maxWidthVp).height;
  }

  private inlineMathIsParseError(span: MarkdownSpan, font: number, bold: boolean, muted: boolean): boolean {
    const entry = this.lookupInlineMath(span, font, bold, muted);
    return entry !== undefined && entry.status === 'failed' && entry.isParseError;
  }

  private inlineMathErrorFine(span: MarkdownSpan, font: number, bold: boolean, muted: boolean): string {
    const entry = this.lookupInlineMath(span, font, bold, muted);
    if (entry === undefined) return '';
    return splitMathErrorSource(span.text, entry.errorStart).fine;
  }

  private inlineMathErrorWrong(span: MarkdownSpan, font: number, bold: boolean, muted: boolean): string {
    const entry = this.lookupInlineMath(span, font, bold, muted);
    if (entry === undefined) return span.text;
    return splitMathErrorSource(span.text, entry.errorStart).wrong;
  }

  private openExternalUrl(url: string): void {
    if (/^https?:\/\//i.test(url)) {
      askLinkConfirmation(url);
      return;
    }
    if (!/^mailto:/i.test(url)) return;
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
    openGuardedExternalLink(context, url, this.language);
  }

  private handleLinkTap(span: MarkdownSpan): void {
    if (span.linkKind === 'artifact') {
      const target = span.url ?? '';
      if (target.length > 0 && this.onOpenArtifactLink !== undefined) {
        this.onOpenArtifactLink(target);
      }
      return;
    }
    if (span.linkKind === 'file' || span.linkKind === 'image') {
      const target = span.displayPath ?? span.url ?? span.text;
      if (target.length === 0) return;
      if (this.onOpenLocalLink !== undefined) {
        this.onOpenLocalLink(target);
        return;
      }
      try {
        const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, target);
        void pasteboard.getSystemPasteboard().setData(data);
        const name = basenameOfPath(target);
        this.getUIContext().getPromptAction().showToast({
          message: this.language === 'zh-CN' ? `已复制路径：${name}` : `Copied path: ${name}`,
        });
      } catch {
        // Ignore clipboard errors in non-interactive hosts.
      }
      return;
    }
    const github = this.threadRefs?.github;
    const ref = parseGitHubReference(span.url ?? '');
    if (github && ref && github.lookup(ref)) {
      github.onOpen(ref.href);
      return;
    }
    if (!ref && this.threadRefs?.onPluginLink?.(span.url ?? '')) return;
    this.openExternalUrl(span.url ?? '');
  }

  private handleGalleryImageTap(path: string): void {
    if (path.length === 0) return;
    if (this.onOpenGalleryImage !== undefined) {
      this.onOpenGalleryImage(path);
      return;
    }
    if (this.onOpenLocalLink !== undefined) {
      this.onOpenLocalLink(path);
      return;
    }
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, path);
      void pasteboard.getSystemPasteboard().setData(data);
      const name = basenameOfPath(path);
      this.getUIContext().getPromptAction().showToast({
        message: this.language === 'zh-CN' ? `已复制路径：${name}` : `Copied path: ${name}`,
      });
    } catch {
      // Ignore clipboard errors in non-interactive hosts.
    }
  }

  private copyTable(rows: MarkdownSpan[][][]): void {
    if (rows.length === 0) return;
    const formatCell = (cell: MarkdownSpan[]): string =>
      cell.map((span: MarkdownSpan): string => span.inlineMath === true ? `$${span.text}$` : this.linkText(span))
        .join('').replace(/\|/g, '\\|').replace(/\n/g, ' ');
    const lines: string[] = [];
    const header = rows[0];
    lines.push('| ' + header.map(formatCell).join(' | ') + ' |');
    lines.push('| ' + header.map((): string => '---').join(' | ') + ' |');
    for (let r = 1; r < rows.length; r++) {
      lines.push('| ' + rows[r].map(formatCell).join(' | ') + ' |');
    }
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, lines.join('\n'));
      void pasteboard.getSystemPasteboard().setData(data);
      this.getUIContext().getPromptAction().showToast({
        message: this.language === 'zh-CN' ? '已复制表格' : 'Table copied',
      });
    } catch {
      // Ignore clipboard errors in non-interactive hosts.
    }
  }

  // Matches iOS MarkdownText.gap(_:after:em:leading:) vertical rhythm.
  private blockGap(index: number): number {
    if (index <= 0) return 0;
    const list = this.resolvedBlocks();
    const block = list[index];
    const prev = list[index - 1];
    if (this.user) {
      return block.kind === 'heading' ? 10 : 6;
    }
    if (block.kind === 'card_on_computer' || block.kind === 'card_note') return 8;
    const em = scaledFont(16, this.textSizeIndex);
    if (block.kind === 'heading') return Math.round(em * 1.1);
    if (prev.kind === 'heading') return Math.round(em * 0.4);
    if (prev.kind === 'list') return Math.round(block.kind === 'list' ? em * 0.4 : em * 1.0);
    if (prev.kind === 'paragraph' && block.kind === 'list') return Math.round(em * 0.4);
    return Math.round(em * 0.75);
  }

  private spansMathStatusToken(spans: MarkdownSpan[], font: number, bold: boolean, muted: boolean): string {
    let token = '';
    const fontSizeVp = this.effectiveFontVp(font);
    for (let i = 0; i < spans.length; i++) {
      const span = spans[i];
      if (span.style !== 'code' || span.inlineMath !== true) continue;
      const key = buildInlineMathKey(span.text.trim(), this.inlineMathCssColor(span, bold, muted), fontSizeVp, this.isDark, false);
      const entry = this.lookupInlineMath(span, font, bold, muted);
      const part = entry !== undefined
        ? `${key}:${entry.status}:${entry.widthVp}x${entry.heightVp}:${entry.isParseError ? 'e' : 'n'}`
        : `${key}:none`;
      token += `|${i}:${part}`;
    }
    return token;
  }

  private blockMathStatusToken(block: MarkdownBlock): string {
    const containerW = this.effectiveContainerWidthVp();
    if (this.isDisplayMathBlock(block)) {
      const key = this.displayMathKey(block);
      const streamTag = this.streaming && block.unclosed === true ? 's1' : 's0';
      const entry = this.lookupDisplayMath(block);
      const part = entry !== undefined
        ? `${entry.status}:${entry.widthVp}x${entry.heightVp}:${entry.isParseError ? 'e' : 'n'}`
        : 'none';
      const copiedTag = this.copiedDisplayMathKey === key ? 'c1' : 'c0';
      const widthBucket = mathWidthBucket(containerW);
      return `|D:${streamTag}:${copiedTag}:${widthBucket}:${key}:${part}`;
    }
    if (block.kind === 'code' || block.kind === 'rule' || block.kind === 'card_note' || block.kind === 'card_on_computer' || block.kind === 'card_gallery') return '';
    if (block.kind === 'table' && block.rows !== undefined) {
      let token = '';
      for (let r = 0; r < block.rows.length; r++) {
        const row = block.rows[r];
        for (let c = 0; c < row.length; c++) {
          const cellTok = this.spansMathStatusToken(row[c], 13.5, r === 0, r === 0);
          if (cellTok.length > 0) {
            token += `;${r},${c}${cellTok}`;
          }
        }
      }
      return token;
    }
    if (block.kind === 'list') {
      return appendInlineMathWidthBucket(
        this.spansMathStatusToken(block.spans, 16, false, block.task === true),
        containerW,
      );
    }
    if (block.kind === 'quote') {
      return appendInlineMathWidthBucket(
        this.spansMathStatusToken(block.spans, 16, false, block.alertKind === undefined),
        containerW,
      );
    }
    const font = block.kind === 'heading' && (block.level ?? 0) <= 2 ? 17 : 16;
    return appendInlineMathWidthBucket(
      this.spansMathStatusToken(block.spans, font, block.kind === 'heading', false),
      containerW,
    );
  }

  private blocksForRender(): MarkdownBlock[] {
    const list = this.resolvedBlocks();
    // Touch reactive layout width, math revision, copy state, online state, palette version, and thread-ref ticks
    // so ArkUI V1 re-evaluates ForEach keys when width buckets, connection status, theme, or formula states change.
    if (
      this.mathRenderTick < 0 ||
      this.threadRefTick < 0 ||
      this.paletteVersion < 0 ||
      this.effectiveContainerWidthVp() < 0 ||
      this.copiedDisplayMathKey.length < 0 ||
      (this.galleryOnline ? 1 : 0) < 0
    ) {
      return list;
    }
    return list;
  }

  private blockRenderKey(block: MarkdownBlock, index: number): string {
    const list = this.resolvedBlocks();
    const prevKind = index > 0 ? list[index - 1].kind : 'none';
    const base = block.renderKey ?? `${index}:${block.kind}`;
    const repo = this.threadRefs?.github?.repository;
    const mathTok = this.blockMathStatusToken(block) + this.blockRefToken(block) +
      (repo ? '|' + repo.owner + '/' + repo.repo : '');
    const langTag = block.kind === 'card_on_computer'
      ? `|${this.language}`
      : (block.kind === 'card_gallery'
        ? `|${this.language}|${this.galleryOnline ? '1' : '0'}|${this.galleryLoader !== undefined ? 'L1' : 'L0'}`
        : '');
    return `${prevKind}|${this.user ? 'u' : this.readingFont}|${base}${mathTok}${langTag}`;
  }

  private spanRenderKey(
    span: MarkdownSpan,
    index: number,
    font: number,
    bold: boolean,
    muted: boolean,
    maxMathWidthVp: number,
  ): string {
    const flags = `${span.bold ? 'b' : ''}${span.italic ? 'i' : ''}${span.strike ? 's' : ''}${span.code ? 'c' : ''}${span.inlineMath ? 'm' : ''}`;
    if (span.threadRef !== undefined) return `${index}:${flags}${this.refPartKey(span.threadRef, span.text)}`;
    if (span.style === 'code' && span.inlineMath === true) {
      const key = buildInlineMathKey(span.text.trim(), this.inlineMathCssColor(span, bold, muted), this.effectiveFontVp(font), this.isDark, false);
      const entry = this.lookupInlineMath(span, font, bold, muted);
      const status = entry !== undefined ? `${entry.status}:${entry.widthVp}x${entry.heightVp}:${entry.isParseError ? 'e' : 'n'}` : 'none';
      return `${index}:math:${key}:${status}:${font}:${bold ? '1' : '0'}:${muted ? '1' : '0'}:w${mathWidthBucket(maxMathWidthVp)}`;
    }
    return `${index}:${span.style}:${span.linkKind ?? ''}:${flags}:${span.url ?? ''}:${span.text}`;
  }

  private cellAlign(alignments: TableAlign[] | undefined, colIndex: number): HorizontalAlign {
    const align = alignments !== undefined && colIndex < alignments.length ? alignments[colIndex] : 'left';
    if (align === 'right') return HorizontalAlign.End;
    if (align === 'center') return HorizontalAlign.Center;
    return HorizontalAlign.Start;
  }

  private estimateCellWidth(cell: MarkdownSpan[], colIndex: number, isHeader: boolean): number {
    const charPx = scaledFont(7.6, this.textSizeIndex);
    let units = 0;
    const placed = this.placed(cell);
    for (let i = 0; i < placed.length; i++) {
      const span = placed[i];
      if (span.threadRef?.role === 'mark') {
        units += 2.2;
        continue;
      }
      if (span.style === 'code' && span.inlineMath === true) {
        const entry = this.lookupInlineMath(span, 13.5, isHeader, isHeader);
        if (entry !== undefined && entry.status === 'ready') {
          units += fitInlineMathSize(entry.widthVp, entry.heightVp, 216).width / Math.max(1, charPx);
          continue;
        }
      }
      const text = this.linkText(span);
      if (span.style === 'link') units += 2.2;
      for (let j = 0; j < text.length; j++) {
        units += text.charCodeAt(j) > 0x2E7F ? 1.85 : 1.0;
      }
    }
    const pad = (colIndex === 0 ? 0 : 14) + 12;
    return Math.max(76, Math.min(240, Math.ceil(units * charPx) + pad));
  }

  private tableColumnWidth(rows: MarkdownSpan[][][], colIndex: number): number {
    let width = 76;
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      if (colIndex < row.length) {
        const w = this.estimateCellWidth(row[colIndex], colIndex, r === 0);
        if (w > width) width = w;
      }
    }
    return width;
  }

  private listBlockIndent(block: MarkdownBlock): number {
    if (block.kind === 'list' || block.listDepth === undefined || block.listDepth <= 0) return 0;
    return (block.listDepth - 1) * 18 + 18;
  }

  private selectWords(blockIndex: number, spans: MarkdownSpan[], start: number, end: number): void {
    const list = this.resolvedBlocks();
    if (!this.onSelectWords || start < 0 || end <= start || !list[blockIndex]) return;
    let line = '';
    for (const span of this.placed(spans)) {
      // Inline images have no stable text offsets. Do not guess the range that follows one.
      if (span.inlineMath || span.threadRef) {
        if (end > line.length) this.onSelectWords(list[blockIndex], '');
        else this.onSelectWords(list[blockIndex], line.slice(start, end));
        return;
      }
      if (span.style === 'code') line += `\u202F${span.text}\u202F`;
      else if (span.style === 'link') line += this.linkText(span);
      else line += span.text;
    }
    this.onSelectWords(list[blockIndex], end <= line.length ? line.slice(start, end) : '');
  }

  @Builder
  private Inline(
    spans: MarkdownSpan[],
    font: number,
    bold: boolean,
    muted: boolean = false,
    struck: boolean = false,
    maxMathWidthVp: number = 300,
    textKey: string = '',
    blockIndex: number = -1,
  ) {
    if (this.namesThreadRefs && this.namesListedRef(spans, true)) {
      RunningThreadRefs({
        press: this.refPress(textKey, spans, font, bold, muted),
        color: this.activePalette().fox,
        sizeFp: this.refMarkSize(font),
        reduceMotion: this.threadRefs?.reduceMotion ?? false,
      }) {
        this.InlineText(spans, font, bold, muted, struck, maxMathWidthVp, textKey, blockIndex);
      }
    } else {
      this.InlineText(spans, font, bold, muted, struck, maxMathWidthVp, textKey, blockIndex);
    }
  }

  @Builder
  private InlineText(spans: MarkdownSpan[], font: number, bold: boolean, muted: boolean,
    struck: boolean, maxMathWidthVp: number, textKey: string, blockIndex: number) {
    Text(undefined, this.namesListedRef(spans) || this.matchesSearch(textKey)
      ? { controller: this.inlineController(textKey, spans, font, bold, muted) } : undefined) {
      ForEach(this.placed(spans), (span: MarkdownSpan) => {
        if (span.threadRef?.role === 'mark') {
          ImageSpan(span.threadRef.view?.mark === 'running' ? runningMarkPlaceholder() :
            threadRefMarkImage(span.threadRef.view?.mark ?? 'idle', this.getUIContext().fp2px(this.refMarkSize(font)), this.activePalette()))
            .width(`${this.refMarkSize(font)}fp`)
            .height(`${this.refMarkSize(font)}fp`)
            .objectFit(ImageFit.Contain)
            .verticalAlign(ImageSpanAlignment.CENTER)
            // The middle of a line is above the middle of its letters.
            .margin({ top: `${this.refMarkSize(font) * 0.2}fp`, right: `${this.refMarkSize(font) * 0.26}fp` })
            .onClick((): void => this.threadRefs?.onOpen(span.threadRef!.target));
        } else if (span.threadRef?.role === 'unlisted') {
          Span(span.text).fontColor(this.activePalette().ink3);
        } else if (span.threadRef !== undefined) {
          Span(span.text)
            .fontWeight(bold || span.bold === true ? 600 : FontWeight.Normal)
            .fontStyle(span.italic === true ? FontStyle.Italic : FontStyle.Normal)
            .decoration({ type: TextDecorationType.Underline, color: this.activePalette().lineStrong })
            .fontColor(this.refInk(span.threadRef))
            .accessibilityText(`${span.threadRef.view?.spoken ?? ''}, ${span.text}`)
            .onClick((): void => this.threadRefs?.onOpen(span.threadRef!.target));
        } else if (span.style === 'code' && span.inlineMath === true) {
          if (this.inlineMathPixelMap(span, font, bold, muted) !== undefined) {
            ImageSpan(this.inlineMathPixelMap(span, font, bold, muted)!)
              .width(this.inlineMathDisplayWidth(span, font, bold, muted, maxMathWidthVp))
              .height(this.inlineMathDisplayHeight(span, font, bold, muted, maxMathWidthVp))
              .objectFit(ImageFit.Contain)
              .verticalAlign(ImageSpanAlignment.CENTER)
              .margin({ left: 1, right: 1 });
          } else if (this.inlineMathIsParseError(span, font, bold, muted)) {
            if (this.inlineMathErrorFine(span, font, bold, muted).length > 0) {
              Span(this.inlineMathErrorFine(span, font, bold, muted))
                .fontFamily(themeCodeFontFamily())
                .fontSize(scaledFont(Math.max(12, font - 1.5), this.textSizeIndex))
                .fontColor(this.activePalette().ink);
            }
            if (this.inlineMathErrorWrong(span, font, bold, muted).length > 0) {
              Span(this.inlineMathErrorWrong(span, font, bold, muted))
                .fontFamily(themeCodeFontFamily())
                .fontSize(scaledFont(Math.max(12, font - 1.5), this.textSizeIndex))
                .fontColor(this.activePalette().dangerStrong);
            }
          } else {
            Span(`\u202F${span.text}\u202F`)
              .fontFamily(SERIF_FONT_FAMILY)
              .fontStyle(FontStyle.Italic)
              .fontSize(scaledFont(font, this.textSizeIndex))
              .textBackgroundStyle({ color: this.activePalette().subtle, radius: 4 })
              .fontColor(this.activePalette().ink);
          }
        } else if (span.style === 'code') {
          Span(`\u202F${span.text}\u202F`)
            .fontFamily(themeCodeFontFamily())
            .fontSize(scaledFont(this.user ? 13.5 : Math.round(font * 0.9 * 2) / 2, this.textSizeIndex))
            .fontWeight(bold || span.bold === true ? 600 : FontWeight.Normal)
            .textBackgroundStyle({ color: this.activePalette().codeInlineBg, radius: 4 })
            .fontColor(this.activePalette().codeInline);
        } else if (span.style === 'link' && span.linkKind === 'artifact' && this.onOpenArtifactLink === undefined) {
          Span(this.linkText(span))
            .fontFamily(span.code === true ? themeCodeFontFamily() : this.proseFontFamily())
            .fontWeight(bold || span.bold === true ? 600 : FontWeight.Normal)
            .fontStyle(span.italic === true ? FontStyle.Italic : FontStyle.Normal)
            .fontColor(muted ? this.activePalette().ink3 : (this.user ? this.activePalette().messageUserFg : this.activePalette().prose));
        } else if (span.style === 'link' && this.onSelectWords !== undefined) {
          // Symbols occupy extra selection positions. Keep the document link's text selectable as drawn.
          Span(this.linkText(span))
            .decoration({ type: TextDecorationType.Underline, color: this.activePalette().lineStrong })
            .fontColor(muted ? this.activePalette().ink3 : this.activePalette().ink)
            .onClick((): void => this.handleLinkTap(span));
        } else if (span.style === 'link') {
          if (span.linkKind === 'image') {
            SymbolSpan($r('sys.symbol.picture'))
              .fontSize(scaledFont(Math.max(12, font - 1), this.textSizeIndex))
              .fontColor([this.activePalette().threadInk]);
          } else if (span.linkKind === 'file' || span.linkKind === 'artifact') {
            SymbolSpan($r('sys.symbol.doc_text'))
              .fontSize(scaledFont(Math.max(12, font - 1), this.textSizeIndex))
              .fontColor([this.activePalette().threadInk]);
          } else if (span.linkKind === 'mailto') {
            SymbolSpan($r('sys.symbol.envelope'))
              .fontSize(scaledFont(Math.max(12, font - 1), this.textSizeIndex))
              .fontColor([this.activePalette().ink3]);
          } else {
            SymbolSpan($r('sys.symbol.worldclock'))
              .fontSize(scaledFont(Math.max(12, font - 1), this.textSizeIndex))
              .fontColor([this.activePalette().ink3]);
          }
          Span('\u202F');
          if (span.linkKind === 'file' || span.linkKind === 'image') {
            Span(splitFileLineSuffix(span.text).name)
              .fontFamily(span.code === true ? themeCodeFontFamily() : this.proseFontFamily())
              .fontWeight(bold || span.bold === true ? 600 : FontWeight.Normal)
              .fontStyle(span.italic === true ? FontStyle.Italic : FontStyle.Normal)
              .decoration({ type: TextDecorationType.Underline, color: this.activePalette().lineStrong })
              .fontColor(muted ? this.activePalette().ink3 : this.activePalette().ink)
              .onClick((): void => this.handleLinkTap(span));
            if (splitFileLineSuffix(span.text).line.length > 0) {
              Span(splitFileLineSuffix(span.text).line)
                .decoration({ type: TextDecorationType.Underline, color: this.activePalette().lineStrong })
                .fontColor(this.activePalette().ink3)
                .onClick((): void => this.handleLinkTap(span));
            }
          } else {
            Span(this.linkText(span))
              .fontFamily(span.code === true ? themeCodeFontFamily() : this.proseFontFamily())
              .fontWeight(bold || span.bold === true ? 600 : FontWeight.Normal)
              .fontStyle(span.italic === true ? FontStyle.Italic : FontStyle.Normal)
              .decoration({ type: TextDecorationType.Underline, color: this.activePalette().lineStrong })
              .fontColor(muted ? this.activePalette().ink3 : this.activePalette().ink)
              .onClick((): void => this.handleLinkTap(span));
          }
        } else {
          Span(span.text)
            .fontWeight(bold || span.style === 'strong' || span.bold === true ? 600 : FontWeight.Normal)
            .fontStyle(span.style === 'emphasis' || span.italic === true ? FontStyle.Italic : FontStyle.Normal)
            .decoration({
              type: struck || span.style === 'strike' || span.strike === true
                ? TextDecorationType.LineThrough : TextDecorationType.None,
            })
            .fontColor(muted ? this.activePalette().ink3 :
              (this.user ? this.activePalette().messageUserFg :
                (bold || span.style === 'strong' || span.bold === true ? this.activePalette().ink : this.activePalette().prose)));
        }
      }, (span: MarkdownSpan, spanIndex: number): string => this.spanRenderKey(span, spanIndex, font, bold, muted, maxMathWidthVp));
    }
    .fontFamily(this.proseFontFamily())
    .fontSize(scaledFont(font, this.textSizeIndex))
    .lineHeight(scaledFont(this.user ? 21 : Math.round(font * 1.65), this.textSizeIndex))
    .copyOption(CopyOptions.LocalDevice)
    .id(this.matchesSearch(textKey) ? this.searchHit!.anchor : '')
    .onTextSelectionChange((start: number, end: number): void => this.selectWords(blockIndex, spans, start, end))
    .accessibilityText(this.spokenText(spans))
    .gestureModifier(this.namesListedRef(spans)
      ? this.refPress(textKey, spans, font, bold, muted) : NO_THREAD_REF_PRESS)
    .onGestureJudgeBegin((info: GestureInfo, event: BaseGestureEvent): GestureJudgeResult =>
      this.namesListedRef(spans)
        ? this.refPress(textKey, spans, font, bold, muted).judge(info, event) : GestureJudgeResult.CONTINUE);
  }

  private alertAccentColor(kind: MarkdownAlertKind | undefined): string {
    const p = this.activePalette();
    switch (kind) {
      case 'note': return p.primaryInk;
      case 'tip': return p.success;
      case 'important': return p.violet;
      case 'warning': return p.warning;
      case 'caution': return p.danger;
      default: return p.lineStrong;
    }
  }

  private alertIconName(kind: MarkdownAlertKind | undefined): string {
    switch (kind) {
      case 'note': return 'info';
      case 'tip': return 'bulb';
      case 'important': return 'alert-circle';
      case 'warning': return 'alert';
      case 'caution': return 'stop-circle';
      default: return 'info';
    }
  }

  private alertTitleText(kind: MarkdownAlertKind | undefined): string {
    const zh = this.language === 'zh-CN';
    switch (kind) {
      case 'note': return zh ? '说明' : 'Note';
      case 'tip': return zh ? '提示' : 'Tip';
      case 'important': return zh ? '重要' : 'Important';
      case 'warning': return zh ? '警告' : 'Warning';
      case 'caution': return zh ? '注意' : 'Caution';
      default: return '';
    }
  }

  @Builder
  private TaskCheckbox(done: boolean, continued: boolean) {
    Stack({ alignContent: Alignment.Center }) {
      if (done) {
        YuyuIcon({ icon: 'check', iconSize: 11, tint: this.activePalette().onFill });
      }
    }
    .width(16)
    .height(16)
    .margin({ top: 5 })
    .borderRadius(4.5)
    .backgroundColor(done ? this.activePalette().control : this.activePalette().card)
    .border(done ? { width: 0 } : { width: 1.5, color: this.activePalette().ink3 })
    .opacity(continued ? 0 : 1);
  }

  @Builder
  private DisplayMathBlock(block: MarkdownBlock) {
    if (this.streaming && block.unclosed === true) {
      Text(block.code ?? '')
        .fontSize(scaledFont(13.5, this.textSizeIndex))
        .fontFamily(themeCodeFontFamily())
        .fontColor(this.displayMathInkColor())
        .copyOption(CopyOptions.LocalDevice)
        .width('100%')
        .padding({ left: 12, right: 12, top: 8, bottom: 8 })
        .backgroundColor(this.activePalette().codeBlock)
        .borderRadius(10)
        .border({ width: 0.5, color: this.activePalette().line });
    } else if (this.displayMathPixelMap(block) !== undefined) {
      Row({ space: 8 }) {
        Scroll() {
          Image(this.displayMathPixelMap(block)!)
            .width(this.displayMathWidth(block))
            .height(this.displayMathHeight(block))
            .objectFit(ImageFit.Contain)
            .accessibilityText((block.code ?? '').trim());
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .align(this.displayMathIsWide(block) ? Alignment.Start : Alignment.Center)
        .layoutWeight(1);

        if ((block.equationNumber ?? 0) > 0) {
          Text(`(${block.equationNumber})`)
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontFamily(SERIF_FONT_FAMILY)
            .fontColor(this.activePalette().ink3)
            .padding({ right: 4 })
            .flexShrink(0);
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      .padding({ left: 4, right: 4, top: 4, bottom: 4 });
    } else if (this.displayMathIsParseError(block)) {
      Column({ space: 6 }) {
        Row({ space: 8 }) {
          Text('LaTeX')
            .fontSize(11)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.activePalette().ink3)
            .maxLines(1)
            .flexShrink(0);
          Text(this.displayMathErrorMessage(block))
            .fontSize(11)
            .fontColor(this.activePalette().danger)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
          Text(this.copiedDisplayMathKey === this.displayMathKey(block)
            ? (this.language === 'zh-CN' ? '已复制' : 'Copied')
            : (this.language === 'zh-CN' ? '复制' : 'Copy'))
            .fontSize(11.5)
            .fontColor(this.activePalette().ink3)
            .maxLines(1)
            .flexShrink(0)
            .accessibilityText(this.copiedDisplayMathKey === this.displayMathKey(block)
              ? (this.language === 'zh-CN' ? '已复制' : 'Copied')
              : (this.language === 'zh-CN' ? '复制公式' : 'Copy formula'))
            .onClick((): void => this.copyDisplayMath(block));
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        Text() {
          if (this.displayMathErrorFine(block).length > 0) {
            Span(this.displayMathErrorFine(block)).fontColor(this.activePalette().ink);
          }
          if (this.displayMathErrorWrong(block).length > 0) {
            Span(this.displayMathErrorWrong(block)).fontColor(this.activePalette().dangerStrong);
          }
        }
        .fontSize(scaledFont(12.5, this.textSizeIndex))
        .fontFamily(themeCodeFontFamily())
        .copyOption(CopyOptions.LocalDevice)
        .width('100%');
      }
      .width('100%')
      .padding(12)
      .backgroundColor(this.activePalette().codeBlock)
      .borderRadius(12)
      .border({ width: 0.5, color: this.activePalette().dangerBorder });
    } else {
      Row({ space: 8 }) {
        Scroll() {
          Text((block.code ?? '').trim())
            .fontSize(scaledFont(14.5, this.textSizeIndex))
            .fontFamily(SERIF_FONT_FAMILY)
            .fontStyle(FontStyle.Italic)
            .fontColor(this.displayMathInkColor())
            .copyOption(CopyOptions.LocalDevice)
            .padding({ left: 8, right: 8, top: 6, bottom: 6 });
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .align(Alignment.Center)
        .layoutWeight(1);

        if ((block.equationNumber ?? 0) > 0) {
          Text(`(${block.equationNumber})`)
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontFamily(SERIF_FONT_FAMILY)
            .fontColor(this.activePalette().ink3)
            .padding({ right: 4 })
            .flexShrink(0);
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      .padding({ left: 4, right: 4, top: 4, bottom: 4 });
    }
  }

  @Builder
  private Block(block: MarkdownBlock, blockIndex: number) {
    if (this.isDisplayMathBlock(block)) {
      Column() {
        this.DisplayMathBlock(block);
      }
      .width('100%')
      .padding({ left: this.listBlockIndent(block) });
    } else if (block.kind === 'code' &&
      ((block.language ?? '').toLowerCase() === 'mermaid' ||
        (block.language ?? '').toLowerCase() === 'svg')) {
      Column() {
        RichBlockWebView({
          kind: (block.language ?? '').toLowerCase() === 'mermaid' ? 'mermaid' : 'svg',
          source: block.code ?? '',
          isDark: this.isDark,
          fontSize: this.effectiveFontVp(15),
          equationNumber: block.equationNumber ?? 0,
          streaming: this.streaming && block.unclosed === true,
          zh: this.language === 'zh-CN',
          palette: this.activePalette(),
        });
      }
      .width('100%')
      .padding({ left: this.listBlockIndent(block) });
    } else if (block.kind === 'code') {
      Column() {
        MarkdownCode({
          code: block.code ?? '',
          searchLine: this.searchHit?.block === blockIndex ? this.searchHit!.line : -1,
          searchAnchor: this.searchHit?.anchor ?? '',
          codeLanguage: block.language ?? '',
          onSelectLine: this.onSelectWords ? (words: string): void => this.onSelectWords?.(block, words) : undefined,
          title: block.title ?? '',
          paletteBox: this.paletteBox,
          paletteVersion: this.paletteVersion,
          palette: this.paletteBox === undefined ? this.palette : undefined,
          language: this.language,
          textSizeIndex: this.textSizeIndex,
        });
      }
      .width('100%')
      .padding({ left: this.listBlockIndent(block) });
    } else if (block.kind === 'table' && block.rows !== undefined) {
      Column({ space: 2 }) {
        Scroll() {
          Column() {
            ForEach(this.mathRenderTick >= 0 ? block.rows : block.rows, (row: MarkdownSpan[][], rowIndex: number) => {
              Row() {
                ForEach(this.mathRenderTick >= 0 ? row : row, (cell: MarkdownSpan[], colIndex: number) => {
                  Column() {
                    this.Inline(cell, 13.5, rowIndex === 0, rowIndex === 0, false, 216,
                      `${this.blockRenderKey(block, blockIndex)}/${rowIndex}/${colIndex}`, blockIndex);
                  }
                  .width(this.tableColumnWidth(block.rows ?? [], colIndex))
                  .alignItems(this.cellAlign(block.alignments, colIndex))
                  .padding({
                    left: colIndex === 0 ? 0 : 14,
                    right: 10,
                    top: 7,
                    bottom: 7,
                  });
                }, (cell: MarkdownSpan[], colIndex: number): string =>
                  `${colIndex}:${cell.map((s: MarkdownSpan): string => s.text).join('')}${this.spansMathStatusToken(cell, 13.5, rowIndex === 0, rowIndex === 0)}`);
              }
              .border({
                width: { bottom: rowIndex === 0 ? 1 : (rowIndex < (block.rows?.length ?? 0) - 1 ? 0.5 : 0) },
                color: rowIndex === 0 ? this.activePalette().line : this.activePalette().lineSubtle,
              });
            }, (row: MarkdownSpan[][], rowIndex: number): string =>
              `${rowIndex}:${row.map((c: MarkdownSpan[]): string => c.map((s: MarkdownSpan): string => s.text).join('') + this.spansMathStatusToken(c, 13.5, rowIndex === 0, rowIndex === 0)).join('|')}`);
          }
          .alignItems(HorizontalAlign.Start);
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .align(Alignment.Start)
        .width('100%');

        Row() {
          Blank();
          Button() {
            YuyuIcon({ icon: 'copy', iconSize: 12, tint: this.activePalette().threadFaint });
          }
          .width(28)
          .height(24)
          .backgroundColor(Color.Transparent)
          .accessibilityText(this.language === 'zh-CN' ? '复制表格' : 'Copy table')
          .onClick((): void => this.copyTable(block.rows ?? []));
        }
        .width('100%');
      }
      .width('100%')
      .alignItems(HorizontalAlign.End);
    } else if (block.kind === 'list') {
      Row({ space: 8 }) {
        if (block.task !== undefined) {
          this.TaskCheckbox(block.task, block.continued === true);
        } else {
          Text(block.marker ?? '•')
            .fontColor(this.activePalette().ink3)
            .fontSize(scaledFont(16, this.textSizeIndex))
            .lineHeight(scaledFont(this.user ? 21 : Math.round(16 * 1.65), this.textSizeIndex))
            .opacity(block.continued === true ? 0 : 1);
        }
        Column() {
          this.Inline(block.spans, 16, false, block.task === true, block.task === true,
            this.maxInlineMathWidth((block.level ?? 0) * 18 + 28),
            this.blockRenderKey(block, blockIndex), blockIndex);
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);
      }
      .alignItems(VerticalAlign.Top)
      .width('100%')
      .padding({ left: (block.level ?? 0) * 18 });
    } else if (block.kind === 'quote' && block.alertKind !== undefined) {
      Column({ space: 5 }) {
        Row({ space: 6 }) {
          YuyuIcon({
            icon: this.alertIconName(block.alertKind),
            iconSize: 15,
            tint: this.alertAccentColor(block.alertKind),
          });
          Text(this.alertTitleText(block.alertKind))
            .fontSize(scaledFont(14, this.textSizeIndex))
            .lineHeight(scaledFont(20, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.alertAccentColor(block.alertKind));
        }
        .alignItems(VerticalAlign.Center);

        if (block.spans.length > 0) {
          this.Inline(block.spans, 16, false, false, false, this.maxInlineMathWidth(18), this.blockRenderKey(block, blockIndex), blockIndex);
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding({ left: 14 })
      .border({ width: { left: 2 }, color: this.alertAccentColor(block.alertKind) });
    } else if (block.kind === 'quote') {
      Column() {
        this.Inline(block.spans, 16, false, true, false, this.maxInlineMathWidth(18), this.blockRenderKey(block, blockIndex), blockIndex);
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding({ left: 12 })
      .border({ width: { left: 2 }, color: this.activePalette().lineStrong });
    } else if (block.kind === 'card_gallery') {
      Column() {
        ReplyGalleryCard({
          galleryTitle: block.galleryTitle ?? '',
          galleryItems: block.galleryItems ?? [],
          galleryNote: block.galleryNote ?? '',
          galleryDone: block.galleryDone !== false,
          palette: this.activePalette(),
          language: this.language,
          textSizeIndex: this.textSizeIndex,
          galleryOnline: this.galleryOnline,
          loader: this.galleryLoader,
          onOpenImage: (path: string): void => this.handleGalleryImageTap(path),
        });
      }
      .width('100%')
      .padding({ left: this.listBlockIndent(block) });
    } else if (block.kind === 'card_on_computer') {
      Text(sessionStrings(this.language).cardOpenOnComputer)
        .fontFamily(this.proseFontFamily())
        .fontSize(scaledFont(13, this.textSizeIndex))
        .lineHeight(scaledFont(18, this.textSizeIndex))
        .fontColor(this.activePalette().threadMuted)
        .copyOption(CopyOptions.LocalDevice)
        .width('100%')
        .padding({ left: this.listBlockIndent(block) });
    } else if (block.kind === 'card_note') {
      Text(block.spans.length > 0 ? block.spans[0].text : '')
        .fontFamily(this.proseFontFamily())
        .fontSize(scaledFont(13, this.textSizeIndex))
        .lineHeight(scaledFont(18, this.textSizeIndex))
        .fontColor(this.activePalette().threadMuted)
        .copyOption(CopyOptions.LocalDevice)
        .width('100%')
        .padding({ left: this.listBlockIndent(block) });
    } else if (block.kind === 'rule') {
      Divider().color(this.activePalette().line).width('100%');
    } else {
      this.Inline(
        block.spans,
        block.kind === 'heading' && (block.level ?? 0) <= 2 ? 17 : 16,
        block.kind === 'heading',
        false,
        false,
        this.maxInlineMathWidth(4),
        this.blockRenderKey(block, blockIndex),
        blockIndex,
      );
    }
  }

  build() {
    Column({ space: 0 }) {
      ForEach(this.blocksForRender(), (block: MarkdownBlock, index: number) => {
        Column() {
          this.Block(block, index);
        }
        .width(this.user ? 'auto' : '100%')
        .alignItems(HorizontalAlign.Start)
        .margin({ top: this.blockGap(index) })
        .onAreaChange((_oldArea: Area, nextArea: Area): void => {
          if (this.scrollAnchorIndex >= 0 && index === this.scrollAnchorIndex && this.onAnchorPosition !== undefined) {
            const rawY = nextArea.position.y;
            const y = typeof rawY === 'number' ? rawY : (typeof rawY === 'string' ? Number(rawY) : NaN);
            if (Number.isFinite(y)) {
              this.onAnchorPosition(y);
            }
          }
        });
      }, (block: MarkdownBlock, index: number): string => this.blockRenderKey(block, index) +
        (this.searchHit?.block === index && this.searchHit!.line < 0 ? ':hit' + this.searchHit!.cell : ''));
      ForEach(this.githubRefs, (ref: GitHubReference) => {
        GitHubReferenceChip({
          reference: ref, references: this.threadRefs?.github, visible: this.githubVisible,
          language: this.language, palette: this.activePalette(), textSizeIndex: this.textSizeIndex,
        });
      }, (ref: GitHubReference): string => ref.href);
    }
    .alignItems(HorizontalAlign.Start)
    .width(this.user ? 'auto' : '100%')
    .onVisibleAreaChange([0], (visible: boolean): void => { this.githubVisible = visible; })
    .onAreaChange((_oldValue: Area, newValue: Area): void => {
      // User bubbles size to `auto`, so measuring them reflects content width rather than available space.
      if (this.user || this.availableWidthVp >= 120) return;
      const w = Number(newValue.width);
      if (Number.isFinite(w) && w >= 120 && Math.abs(w - this.containerWidthVp) >= 2) {
        this.containerWidthVp = w;
      }
    });
  }
}
