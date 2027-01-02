import {
  canonicalMediaFileKey,
  displayYuyuToolMediaName,
  formatToolShortName,
  mediaCarriedSourceKey,
  parseMarkdown,
  parseSshBuiltInTool,
  sanitizeSessionMarkdown,
  sshBuiltInToolTitle,
  stepTime,
  ToolTimes,
  workKind,
  workParts,
} from '@yuyu/kit';
import type {
  CarriedContentRef,
  DiffFile,
  ImageBlobRef,
  MarkdownBlock,
  MediaItem,
  ThreadEntry,
  ToolShortDisplay,
  WorkPart,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { ThreadPaletteBox } from './ThreadRowBoxes';
import type { AppLanguage } from '../theme/Strings';
import { sessionStrings, workCount, workVerb } from '../theme/SessionStrings';
import { requestStrings } from '../theme/RequestStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { DiffBlock } from './DiffBlock';
import { YuyuIcon } from './YuyuIcon';
import { MarkdownText } from './MarkdownText';
import { ThreadCarriedRefsView } from './ThreadRichCards';
import { TurnDots } from './TurnDots';
import { showAppToast } from './ToastOverlay';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { pendingErrorMessage } from '../yuyu/YuyuPendingText';

interface TruncatedToolOutput {
  text: string;
  hiddenLines: number;
}

function iconFor(entry: ThreadEntry): string {
  if (entry.tool !== undefined) {
    const sshTool = parseSshBuiltInTool(entry.tool.name, entry.tool.rawInput);
    if (sshTool !== null) {
      if (sshTool.tool === 'ssh_exec') return 'terminal';
      if (sshTool.tool === 'ssh_read_file') return 'file';
      return 'server';
    }
  }
  const name = entry.tool?.name.toLowerCase() ?? '';
  if (name.includes('screenshot') || name.includes('snapshot_display')) return 'camera';
  if (name.includes('browser_')) return 'globe';
  if (name.includes('device_')) return 'phone';
  if (name.includes('terminal_')) return 'terminal';
  switch (workKind(entry)) {
    case 'execute': return 'terminal';
    case 'read': return 'doc';
    case 'edit':
    case 'move': return 'edit';
    case 'delete': return 'trash';
    case 'search': return 'search';
    case 'fetch': return 'globe';
    case 'think': return 'brain';
    default: return name.includes('mcp') ? 'plug' : 'sparkles';
  }
}

@Component
export struct WorkLine {
  @ObjectLink store: AppStore;
  keyId: string = '';
  anchorId: string = '';
  entries: ThreadEntry[] = [];
  paletteBox?: ThreadPaletteBox = undefined;
  @Prop paletteVersion: number = 0;
  @Prop palette?: ThemePalette = undefined;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop expandedKeys: string[] = [];
  @Prop online: boolean = true;
  hostId: string = '';
  @Prop folder: string = '';
  sessionId: string = '';
  blobUrls?: Record<string, string> = undefined;
  @Prop blobsRevision: number = 0;
  times: ToolTimes = new ToolTimes();

  private activePalette(): ThemePalette {
    const _v = this.paletteVersion;
    void _v;
    return this.paletteBox !== undefined ? this.paletteBox.current : this.palette!;
  }

  private blobUrlFor(hash: string): string | undefined {
    const _rev = this.blobsRevision;
    void _rev;
    const key = `${this.sessionId}:${hash}`;
    const fromStore = this.store?.sessionBlobsByKey !== undefined ? this.store.sessionBlobsByKey[key] : undefined;
    if (fromStore !== undefined) return fromStore;
    return this.blobUrls !== undefined ? this.blobUrls[key] : undefined;
  }
  onToggle: (id: string) => void = () => {};
  onUndoMemory: (entryId: string) => Promise<void> = async () => {};
  onOpenBotMemory: () => void = () => {};
  onEnsureBlob: (hash: string) => void = () => {};
  onHydrateEntry: (entryId: string) => void = () => {};
  onOpenMedia?: (item: MediaItem) => void;
  onOpenArtifactLink?: (rawUrl: string) => void;
  @State private pendingRev: number = 0;
  private pending: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingRev++;
  });

  private isUndoPending(entryId: string): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.pending.isPending(`undo:${entryId}`);
  }

  private isUndoSpinning(entryId: string): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.pending.isShowingSpinner(`undo:${entryId}`);
  }

  private handleUndoMemory(entryId: string): void {
    if (!this.online || this.isUndoPending(entryId)) return;
    void this.pending.run(
      `undo:${entryId}`,
      async (): Promise<void> => {
        await this.onUndoMemory(entryId);
      },
      {
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.language), '', undefined, 'alert', 3.0);
        },
      },
    );
  }
  @State now: number = 0;
  @State private expandedOutputIds: string[] = [];
  private clock: number = -1;
  private parsedCache: Map<string, MarkdownBlock[]> = new Map<string, MarkdownBlock[]>();

  private isOutputFull(key: string): boolean {
    return this.expandedOutputIds.includes(key);
  }

  private toggleOutputFull(key: string): void {
    if (this.expandedOutputIds.includes(key)) {
      this.expandedOutputIds = this.expandedOutputIds.filter((k: string): boolean => k !== key);
    } else {
      this.expandedOutputIds = this.expandedOutputIds.concat([key]);
    }
  }

  private shortDisplay(entry: ThreadEntry): ToolShortDisplay | null {
    if (entry.tool === undefined || entry.tool.name.length === 0) return null;
    const formatted = formatToolShortName(entry.tool.name, this.language, entry.tool.category, entry.tool.rawInput);
    if (formatted.keepName || formatted.name !== entry.tool.name || formatted.server !== undefined) {
      return formatted;
    }
    return null;
  }

  private truncatedOutputText(raw: string, maxLines: number): TruncatedToolOutput {
    const lines = raw.split('\n');
    if (lines.length <= maxLines) return { text: raw, hiddenLines: 0 };
    return {
      text: lines.slice(lines.length - maxLines).join('\n'),
      hiddenLines: lines.length - maxLines,
    };
  }

  @Builder
  private ToolOutputBlock(entryId: string, rawText: string) {
    Column({ space: 5 }) {
      if (!this.isOutputFull(entryId) && this.truncatedOutputText(rawText, 14).hiddenLines > 0) {
        Row({ space: 6 }) {
          Text(sessionStrings(this.language).earlierLines.replace(
            '{count}',
            String(this.truncatedOutputText(rawText, 14).hiddenLines),
          ))
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.activePalette().threadMuted);
          Text(sessionStrings(this.language).showAllOutput)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.activePalette().control)
            .onClick((): void => this.toggleOutputFull(entryId));
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        MarkdownText({
          staticBlocks: this.cachedBlocks(
            `out-short:${entryId}:${rawText.length}`,
            this.truncatedOutputText(rawText, 14).text,
          ),
          paletteBox: this.paletteBox,
          paletteVersion: this.paletteVersion,
          palette: this.paletteBox === undefined ? this.palette : undefined,
          textSizeIndex: this.textSizeIndex,
          language: this.language,
          onOpenArtifactLink: this.onOpenArtifactLink,
        });
      } else {
        MarkdownText({
          staticBlocks: this.cachedBlocks(`out:${entryId}:${rawText.length}`, rawText),
          paletteBox: this.paletteBox,
          paletteVersion: this.paletteVersion,
          palette: this.paletteBox === undefined ? this.palette : undefined,
          textSizeIndex: this.textSizeIndex,
          language: this.language,
          onOpenArtifactLink: this.onOpenArtifactLink,
        });
        if (this.isOutputFull(entryId) && this.truncatedOutputText(rawText, 14).hiddenLines > 0) {
          Text(sessionStrings(this.language).showLess)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.activePalette().control)
            .onClick((): void => this.toggleOutputFull(entryId));
        }
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  private cachedBlocks(cacheKey: string, source: string): MarkdownBlock[] {
    const existing = this.parsedCache.get(cacheKey);
    if (existing !== undefined) return existing;
    const blocks = parseMarkdown(source);
    if (this.parsedCache.size > 48) this.parsedCache.clear();
    this.parsedCache.set(cacheKey, blocks);
    return blocks;
  }

  aboutToAppear(): void { this.trackActivity(); }
  aboutToDisappear(): void {
    clearInterval(this.clock);
    this.pending.dispose();
  }

  trackActivity(): void {
    clearInterval(this.clock);
    this.now = Date.now();
    if (this.active() !== undefined) this.clock = setInterval((): void => { this.now = Date.now(); }, 1000);
  }

  private active(): ThreadEntry | undefined {
    for (let index = this.entries.length - 1; index >= 0; index--) {
      const entry = this.entries[index];
      if (entry.tool?.status === 'running' || (entry.kind === 'thought' && entry.streaming === true)) return entry;
    }
    return undefined;
  }

  private icons(): string[] {
    return Array.from(new Set(this.entries.map(iconFor))).slice(0, 3);
  }

  private images(): string[] {
    const images: string[] = [];
    for (const entry of this.entries) {
      images.push(...(entry.tool?.images ?? []));
      const blobs = entry.tool?.imageBlobs ?? [];
      for (let i = 0; i < blobs.length; i++) {
        const url = this.blobUrlFor(blobs[i].hash);
        if (url !== undefined && url.length > 0) images.push(url);
      }
    }
    return images;
  }

  private resolvedToolImages(entry: ThreadEntry): string[] {
    const out: string[] = (entry.tool?.images ?? []).slice();
    const blobs = entry.tool?.imageBlobs ?? [];
    for (let i = 0; i < blobs.length; i++) {
      const url = this.blobUrlFor(blobs[i].hash);
      if (url !== undefined && url.length > 0) out.push(url);
    }
    return out;
  }

  private pendingToolBlobs(entry: ThreadEntry): ImageBlobRef[] {
    const blobs = entry.tool?.imageBlobs ?? [];
    const out: ImageBlobRef[] = [];
    for (let i = 0; i < blobs.length; i++) {
      if (this.blobUrlFor(blobs[i].hash) === undefined) {
        out.push(blobs[i]);
      }
    }
    return out;
  }

  private nonDuplicateToolRefs(entry: ThreadEntry): CarriedContentRef[] {
    const raw = (entry.tool?.carriedRefs ?? []).concat(entry.carriedRefs ?? []);
    if (raw.length === 0) return [];
    const hasImages = (entry.tool?.images?.length ?? 0) > 0 || (entry.tool?.imageBlobs?.length ?? 0) > 0;
    const seen = new Set<string>();
    const out: CarriedContentRef[] = [];
    for (let i = 0; i < raw.length; i++) {
      const ref = raw[i];
      if (seen.has(ref.key)) continue;
      seen.add(ref.key);
      if (ref.kind === 'image' && hasImages) continue;
      out.push(ref);
    }
    return out;
  }

  private requestEntryAssets(entry: ThreadEntry): void {
    if (this.online && entry.tool?.digested === true) {
      this.onHydrateEntry(entry.id);
    }
    const blobs = entry.tool?.imageBlobs ?? [];
    for (let i = 0; i < blobs.length; i++) {
      if (this.blobUrlFor(blobs[i].hash) === undefined) {
        this.onEnsureBlob(blobs[i].hash);
      }
    }
  }

  private title(entry: ThreadEntry): string {
    if (entry.kind === 'thought' || entry.kind === 'memory') {
      const first = sanitizeSessionMarkdown(entry.text ?? '').split('\n')
        .find((line: string): boolean => line.trim().length > 0) ?? '';
      return first.trim().replace(/^#+\s*/, '');
    }
    if (entry.tool !== undefined) {
      const sshTool = parseSshBuiltInTool(entry.tool.name, entry.tool.rawInput);
      if (sshTool !== null) return sshTool.summary;
      const short = this.shortDisplay(entry);
      if (short !== null) {
        const prefix = short.server !== undefined ? `${short.server}: ` : '';
        const target = entry.tool.target ?? '';
        if (target.length > 0 && target !== entry.tool.name) {
          return `${prefix}${target}`;
        }
        return short.server !== undefined ? `${short.server}: ${short.name}` : (entry.tool.summary || '');
      }
    }
    return entry.tool?.target || entry.tool?.summary || entry.tool?.name || '';
  }

  private stepVerb(entry: ThreadEntry): string {
    if (entry.tool !== undefined) {
      const sshTool = parseSshBuiltInTool(entry.tool.name, entry.tool.rawInput);
      if (sshTool !== null) {
        return sshBuiltInToolTitle(sshTool.tool, this.language === 'zh-CN');
      }
      const short = this.shortDisplay(entry);
      if (short !== null && short.server === undefined) {
        return short.name;
      }
    }
    return workVerb(workKind(entry), entry.tool?.status === 'running' || entry.streaming === true, this.language);
  }

  private entryTime(entry: ThreadEntry): number | undefined {
    const started = this.times.start(entry.id);
    return started !== undefined ? Math.max(0, this.now - started)
      : entry.durationMs ?? entry.tool?.durationMs ?? this.times.duration(entry.id);
  }

  private duration(): string {
    const active = this.active();
    if (active !== undefined) {
      const ms = this.entryTime(active);
      return ms === undefined ? '' : stepTime(ms, this.language === 'zh-CN');
    }
    const timed = this.entries.filter((entry: ThreadEntry): boolean => entry.tool !== undefined);
    const durations = (timed.length > 0 ? timed : this.entries).map((entry: ThreadEntry): number | undefined => this.entryTime(entry));
    if (durations.length === 0 || durations.some((ms: number | undefined): boolean => ms === undefined)) return '';
    let total = 0;
    for (const ms of durations) total += ms ?? 0;
    return stepTime(total, this.language === 'zh-CN');
  }

  private summary(): string {
    const active = this.active();
    if (active !== undefined) {
      const target = this.title(active);
      const verb = this.stepVerb(active);
      return target.length > 0 ? `${verb} ${target}…` : `${verb}…`;
    }
    const parts = workParts(this.entries);
    if (parts.length > 0) {
      return parts.map((part: WorkPart): string => workCount(part.kind, part.count, this.language))
        .join(this.language === 'zh-CN' ? '，' : ', ');
    }
    if (this.entries.every((entry: ThreadEntry): boolean => workKind(entry) === 'think')) {
      const time = this.duration();
      return this.language === 'zh-CN' ? (time.length > 0 ? `思考了 ${time}` : '思考') :
        (time.length > 0 ? `Thought for ${time}` : 'Thought');
    }
    return this.language === 'zh-CN' ? `运行了 ${this.entries.length} 个步骤` : `Ran ${this.entries.length} steps`;
  }

  private lastOutput(): string {
    const output = this.active()?.tool?.output ?? '';
    return output.split('\n').filter((line: string): boolean => line.length > 0 && !/^`{3,}$/.test(line))
      .slice(-2).join('\n').slice(-140);
  }

  @Builder
  private Tiles() {
    Row({ space: -6 }) {
      ForEach(this.icons(), (icon: string) => {
        Stack() {
          YuyuIcon({ icon, iconSize: 13, tint: this.activePalette().threadText });
        }.width(22).height(22).borderRadius(7).backgroundColor(this.activePalette().subtle)
          .border({ width: 0.75, color: this.activePalette().app });
      }, (icon: string): string => icon);
    }
  }

  @Builder
  private StepLabel(entry: ThreadEntry, compact: boolean) {
    Row({ space: 5 }) {
      Text(this.stepVerb(entry))
        .fontSize(scaledFont(14.5, this.textSizeIndex)).fontWeight(FontWeight.Medium).fontColor(this.activePalette().threadInk)
        .maxLines(1);
      if (this.title(entry).length > 0) {
        Text(this.title(entry)).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.activePalette().threadText)
          .fontFamily(entry.tool !== undefined ? MONO_FONT_FAMILY : '')
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
      } else {
        Blank();
      }
      if (entry.tool?.status === 'error' || entry.tool?.status === 'cancelled') {
        Text(entry.tool?.status === 'error' ? sessionStrings(this.language).failed : sessionStrings(this.language).stopped)
          .fontSize(scaledFont(11, this.textSizeIndex)).fontColor(this.activePalette().dangerStrong)
          .padding({ left: 4, right: 4 }).height(18).borderRadius(5).backgroundColor(this.activePalette().dangerTint);
      }
      if (entry.tool?.diffs !== undefined && entry.tool.diffs.length > 0) {
        Text(`+${entry.tool.diffs.reduce((sum: number, diff: DiffFile): number => sum + diff.added, 0)}`)
          .fontSize(11).fontColor(this.activePalette().added);
        Text(`−${entry.tool.diffs.reduce((sum: number, diff: DiffFile): number => sum + diff.removed, 0)}`)
          .fontSize(11).fontColor(this.activePalette().removed);
      }
      if (entry.kind === 'memory' && entry.memoryWrite !== undefined &&
        (entry.memoryWrite.layer === 'project' || entry.memoryWrite.layer === 'bot') &&
        entry.memoryWrite.status === 'written' &&
        entry.memoryWrite.undo !== undefined && this.online) {
        Row({ space: 4 }) {
          if (this.isUndoSpinning(entry.id)) {
            TurnDots({ phase: 'chase', color: this.activePalette().control, dotGridSize: 11, reduceMotion: this.store.reduceMotion });
          }
          Text(requestStrings(this.language).undo)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.activePalette().control);
        }
        .alignItems(VerticalAlign.Center)
        .opacity(this.isUndoPending(entry.id) && !this.isUndoSpinning(entry.id) ? 0.5 : 1)
        .padding({ left: 6, right: 2, top: 2, bottom: 2 })
        .onClick((): void => this.handleUndoMemory(entry.id));
      }
      if (this.entryTime(entry) !== undefined) {
        Text(`${compact ? '· ' : ''}${stepTime(this.entryTime(entry) ?? 0, this.language === 'zh-CN')}`)
          .fontSize(scaledFont(12.5, this.textSizeIndex)).fontColor(entry.tool?.status === 'running' ?
            this.activePalette().att : this.activePalette().threadFaint).maxLines(1);
      }
    }.width('100%').constraintSize({ minHeight: 28 });
  }

  @Builder
  private Detail(entry: ThreadEntry) {
    Column({ space: 8 }) {
      if (entry.tool?.rawInput && entry.tool.rawInput !== entry.tool.target) {
        MarkdownText({
          staticBlocks: this.cachedBlocks(`in:${entry.id}:${entry.tool.rawInput.length}`, `\`\`\`\n${entry.tool.rawInput}\n\`\`\``),
          paletteBox: this.paletteBox,
          paletteVersion: this.paletteVersion,
          palette: this.paletteBox === undefined ? this.palette : undefined,
          textSizeIndex: this.textSizeIndex,
          language: this.language,
        });
      } else if (entry.tool?.target && workKind(entry) === 'execute') {
        MarkdownText({
          staticBlocks: this.cachedBlocks(`cmd:${entry.id}:${entry.tool.target.length}`, `\`\`\`\n${entry.tool.target}\n\`\`\``),
          paletteBox: this.paletteBox,
          paletteVersion: this.paletteVersion,
          palette: this.paletteBox === undefined ? this.palette : undefined,
          textSizeIndex: this.textSizeIndex,
          language: this.language,
        });
      }
      if (entry.tool?.output || entry.text) {
        this.ToolOutputBlock(entry.id, entry.tool?.output || entry.text || '');
      }
      ForEach(entry.tool?.diffs ?? (entry.tool?.diff !== undefined ? [entry.tool.diff] : []),
        (diff: DiffFile) => {
          DiffBlock({ diff, palette: this.activePalette(), textSizeIndex: this.textSizeIndex, language: this.language });
        }, (diff: DiffFile, idx: number): string => `${idx}:${diff.path}:${diff.added}:${diff.removed}`);
      if (entry.tool?.digested === true) {
        Row({ space: 8 }) {
          if (this.online) {
            TurnDots({ phase: 'read', color: this.activePalette().ink3, dotGridSize: 16 });
            Text(this.language === 'zh-CN' ? '正在加载完整内容…' : 'Loading full output…')
              .fontSize(scaledFont(12.5, this.textSizeIndex)).fontColor(this.activePalette().threadMuted)
              .layoutWeight(1);
            Text(this.language === 'zh-CN' ? '重试' : 'Retry')
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.activePalette().control)
              .onClick((): void => { this.onHydrateEntry(entry.id); });
          } else {
            Text(this.language === 'zh-CN' ? '联网后可查看完整内容' : 'Connect to load full output')
              .fontSize(scaledFont(12.5, this.textSizeIndex)).fontColor(this.activePalette().threadMuted);
          }
        }.width('100%').padding({ top: 4, bottom: 4 });
      }
      ForEach(this.resolvedToolImages(entry), (source: string, index: number) => {
        Image(source).width('100%').constraintSize({ maxHeight: 260 }).objectFit(ImageFit.Contain).borderRadius(8)
          .alt('').accessibilityText(this.language === 'zh-CN' ? '工具输出图片' : 'Tool output image')
          .onClick((): void => {
            if (this.onOpenMedia !== undefined) {
              const key = `${this.sessionId}/${entry.id}#tool-${index}`;
              this.onOpenMedia({
                sourceKey: mediaCarriedSourceKey(key),
                canonicalKey: canonicalMediaFileKey(key),
                sourceKind: 'carried',
                mediaKind: 'image',
                name: `${displayYuyuToolMediaName(entry.tool?.name ?? 'tool', this.language === 'zh-CN', entry.tool?.category, entry.tool?.rawInput)}-${index + 1}.png`,
                sessionId: this.sessionId,
                dataUrl: source,
                carriedKey: key,
              });
            }
          });
      }, (_source: string, index: number): string => `${this.blobsRevision}:${index}`);
      ForEach(this.pendingToolBlobs(entry), (ref: ImageBlobRef) => {
        Row({ space: 8 }) {
          TurnDots({ phase: 'read', color: this.activePalette().ink3, dotGridSize: 14 });
          Text(this.language === 'zh-CN' ? '正在加载图片…' : 'Loading image…')
            .fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.activePalette().threadMuted);
        }.padding(8).borderRadius(8).backgroundColor(this.activePalette().card)
          .onAppear((): void => this.onEnsureBlob(ref.hash));
      }, (ref: ImageBlobRef): string => ref.hash);
      if (this.nonDuplicateToolRefs(entry).length > 0) {
        ThreadCarriedRefsView({
          store: this.store,
          hostId: this.hostId,
          sessionId: this.sessionId,
          projectPath: this.folder,
          refs: this.nonDuplicateToolRefs(entry),
          palette: this.activePalette(),
          language: this.language,
          textSizeIndex: this.textSizeIndex,
          onOpenMedia: (item: MediaItem): void => {
            if (this.onOpenMedia !== undefined) this.onOpenMedia(item);
          },
        });
      }
    }.alignItems(HorizontalAlign.Start).width('100%').padding(9).backgroundColor(this.activePalette().subtle).borderRadius(12);
  }

  build() {
    Column({ space: 3 }) {
      Row({ space: 8 }) {
        YuyuIcon({ icon: this.expandedKeys.includes(this.keyId) ? 'chevron-down' : 'chevron-right',
          iconSize: 12, tint: this.activePalette().threadMuted });
        this.Tiles();
        if (this.entries.length === 1) {
          Column() { this.StepLabel(this.entries[0], true); }.layoutWeight(1);
        } else {
          Text(this.summary()).fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.activePalette().threadInk)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
          if (this.entries.some((entry: ThreadEntry): boolean => entry.tool?.status === 'error')) {
            Text(`${this.entries.filter((entry: ThreadEntry): boolean => entry.tool?.status === 'error').length} ${sessionStrings(this.language).failed}`)
              .fontColor(this.activePalette().dangerStrong).fontSize(11).maxLines(1);
          }
          if (this.duration().length > 0) {
            Text(this.duration()).fontSize(scaledFont(12.5, this.textSizeIndex)).fontColor(this.active() ?
              this.activePalette().control : this.activePalette().threadFaint).maxLines(1);
          }
        }
        if (!this.expandedKeys.includes(this.keyId)) {
          ForEach(this.images().slice(0, 3), (source: string) => {
            Image(source).width(38).height(26).objectFit(ImageFit.Cover).borderRadius(5);
          }, (_source: string, index: number): string => String(index));
          if (this.images().length > 3) Text(`+${this.images().length - 3}`).fontSize(11).fontColor(this.activePalette().threadFaint);
        }
      }.width('100%').constraintSize({ minHeight: 34 }).onClick((): void => {
        if (this.entries.length === 1 && this.entries[0].kind === 'memory' &&
          this.entries[0].memoryWrite?.layer === 'bot') {
          this.onOpenBotMemory();
        } else {
          const opening = !this.expandedKeys.includes(this.keyId);
          this.onToggle(this.keyId);
          if (opening && this.entries.length === 1) {
            this.requestEntryAssets(this.entries[0]);
          }
        }
      });

      if (this.expandedKeys.includes(this.keyId)) {
        if (this.entries.length === 1) {
          this.Detail(this.entries[0]);
        } else {
          Column({ space: 4 }) {
            Repeat<ThreadEntry>(this.entries).each((item: RepeatItem<ThreadEntry>) => {
              Column({ space: 4 }) {
                Row({ space: 8 }) {
                  Column().width(8.5).height(8.5).borderRadius(5)
                    .backgroundColor(item.item.tool?.status === 'running' ? this.activePalette().fox : this.activePalette().threadRail);
                  Column() { this.StepLabel(item.item, false); }.layoutWeight(1);
                }.width('100%').onClick((): void => {
                  if (item.item.kind === 'memory' && item.item.memoryWrite?.layer === 'bot') {
                    this.onOpenBotMemory();
                  } else {
                    const opening = !this.expandedKeys.includes(item.item.id);
                    this.onToggle(item.item.id);
                    if (opening) {
                      this.requestEntryAssets(item.item);
                    }
                  }
                });
                if (this.expandedKeys.includes(item.item.id)) this.Detail(item.item);
              }.id(`${this.anchorId}:${encodeURIComponent(item.item.id)}`).width('100%');
            }).key((entry: ThreadEntry): string => entry.id);
          }.border({ width: { left: 1.5 }, color: this.activePalette().threadRail }).padding({ left: 10 }).margin({ left: 20 });
        }
      } else if (this.lastOutput().length > 0) {
        Text(this.lastOutput()).fontSize(scaledFont(12, this.textSizeIndex)).fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.activePalette().threadMuted).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%').padding({ left: 20 });
      }
    }.id(this.anchorId).alignItems(HorizontalAlign.Start).width('100%');
  }
}
