// Bot Files view (A·V Redesign) — 1:1 port of Kettu for iOS BotSpaceView (PR #222):
// - Search bar ("Search <Bot>'s files") + All / Notes / From you / Temp filter pills.
// - Section headers with subtitles ("<Bot> wrote these", "chats and channels", "cleared after 7 days"),
//   NEW badge on files modified today, Clean temp files action, and bottom summary footer.
// - Full-page file reader with Markdown rendering + Preview/Source toggle + bottom Liquid Glass Copy bar.

import { common } from '@kit.AbilityKit';
import { fileIo } from '@kit.CoreFileKit';
import { botSpaceTotalFileCount, emptyBotSpaceList, MAX_UPLOAD_BYTES, parseMarkdown } from '@yuyu/kit';
import type {
  BotSpaceList,
  BotView,
  BotWorkspaceEntry,
  BotWorkspaceFileContent,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { friendlyErrorWords } from '../state/ErrorWords';
import { attachmentName, pickAttachments, readBytes } from '../state/AttachmentPicker';
import { hostFilesCopy } from '../yuyu/YuyuHostFilesText';
import { formatBotCount } from '../state/BotCountText';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { botV2Strings, byteSizeText, relativeTimeText } from '../theme/BotV2Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { isBotFileNewToday } from './BotAVComponents';
import { BotDetailEmptyStage, copyPlainText } from './BotV2Parts';
import { YuyuIcon } from './YuyuIcon';
import { MarkdownText } from './MarkdownText';
import { TurnDots } from './TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { BackStep } from './BackStep';

type SpaceFilterKind = 'all' | 'notes' | 'inbox' | 'temp';

@Component
export struct BotSpaceView {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop @Watch('onTargetChanged') hostId: string;
  @Prop @Watch('onTargetChanged') bot: BotView;
  @Prop @Watch('onExternalUploadTrigger') uploadTrigger: number = 0;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  onOpenArtifactLink?: (rawUrl: string) => void;

  @State space: BotSpaceList = emptyBotSpaceList('');
  @State loading: boolean = false;
  @State loadError: string = '';
  @State uploading: boolean = false;
  @State cleaning: boolean = false;
  @State searchQuery: string = '';
  @State activeFilter: SpaceFilterKind = 'all';

  // Full-page preview state
  @State previewEntry: BotWorkspaceEntry | null = null;
  @State previewContent: BotWorkspaceFileContent | null = null;
  @State previewLoading: boolean = false;
  @State previewError: string = '';
  @State previewSourceMode: boolean = false;

  private closed: boolean = false;
  private activeTargetKey: string = '';
  private reloadGen: number = 0;
  private previewGen: number = 0;
  private uploadGen: number = 0;
  private cleanGen: number = 0;

  private targetKey(): string {
    return `${this.hostId}\u0000${this.bot.hostId}\u0000${this.bot.id}`;
  }

  private isSameTarget(hostId: string, botId: string): boolean {
    return !this.closed && this.hostId === hostId && this.bot.id === botId;
  }

  private closePreview(): void {
    this.previewGen++;
    this.previewEntry = null;
    this.previewContent = null;
    this.previewLoading = false;
    this.previewError = '';
    this.previewSourceMode = false;
  }

  aboutToAppear(): void {
    this.closed = false;
    this.activeTargetKey = this.targetKey();
    void this.reloadSpace();
  }

  aboutToDisappear(): void {
    this.closed = true;
    this.reloadGen++;
    this.previewGen++;
    this.uploadGen++;
    this.cleanGen++;
  }

  onTargetChanged(): void {
    const nextKey = this.targetKey();
    if (nextKey === this.activeTargetKey) return;
    this.activeTargetKey = nextKey;
    this.reloadGen++;
    this.previewGen++;
    this.uploadGen++;
    this.cleanGen++;
    this.space = emptyBotSpaceList('');
    this.loading = false;
    this.loadError = '';
    this.uploading = false;
    this.cleaning = false;
    this.searchQuery = '';
    this.activeFilter = 'all';
    this.closePreview();
    if (!this.closed && (this.bot.hostId.length === 0 || this.bot.hostId === this.hostId)) {
      void this.reloadSpace();
    }
  }

  onExternalUploadTrigger(): void {
    if (this.uploadTrigger > 0) {
      void this.uploadFile();
    }
  }

  private hostOnline(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private hostName(): string {
    return this.store.hostById(this.hostId)?.name ?? this.hostId;
  }

  private async reloadSpace(): Promise<void> {
    if (this.closed || !this.hostOnline()) return;
    const targetHostId = this.hostId;
    const targetBotId = this.bot.id;
    const runGen = ++this.reloadGen;
    this.loading = true;
    this.loadError = '';
    try {
      const next = await this.store.botSpaceList(targetHostId, targetBotId);
      if (!this.isSameTarget(targetHostId, targetBotId) || this.reloadGen !== runGen) return;
      this.space = next;
    } catch (error) {
      if (!this.isSameTarget(targetHostId, targetBotId) || this.reloadGen !== runGen) return;
      this.loadError = friendlyErrorWords(error, this.lang);
    } finally {
      if (this.reloadGen === runGen && !this.closed) {
        this.loading = false;
      }
    }
  }

  private isMarkdownFile(name: string): boolean {
    const lower = name.toLowerCase();
    return lower.endsWith('.md') || lower.endsWith('.markdown') || lower.endsWith('.mdx');
  }

  private async openPreview(entry: BotWorkspaceEntry): Promise<void> {
    if (this.closed || entry.kind === 'folder' || !this.hostOnline()) return;
    const targetHostId = this.hostId;
    const targetBotId = this.bot.id;
    const runGen = ++this.previewGen;
    this.previewEntry = entry;
    this.previewContent = null;
    this.previewError = '';
    this.previewLoading = true;
    this.previewSourceMode = !this.isMarkdownFile(entry.name);
    try {
      const content = await this.store.botWorkspaceRead(targetHostId, targetBotId, entry.path);
      if (!this.isSameTarget(targetHostId, targetBotId) || this.previewGen !== runGen) return;
      this.previewContent = content;
    } catch (error) {
      if (!this.isSameTarget(targetHostId, targetBotId) || this.previewGen !== runGen) return;
      this.previewError = friendlyErrorWords(error, this.lang);
    } finally {
      if (this.previewGen === runGen && !this.closed) {
        this.previewLoading = false;
      }
    }
  }

  private async uploadFile(): Promise<void> {
    if (this.closed || !this.hostOnline() || this.uploading) return;
    const targetHostId = this.hostId;
    const targetBotId = this.bot.id;
    const runGen = ++this.uploadGen;
    this.uploading = true;
    let sent = false;
    try {
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const uris = await pickAttachments('files', 1, ctx);
      if (uris.length === 0 || !this.isSameTarget(targetHostId, targetBotId) || this.uploadGen !== runGen) {
        return;
      }
      const uri = uris[0];
      const name = attachmentName(uri);
      const file = await fileIo.open(uri, fileIo.OpenMode.READ_ONLY);
      let bytes = new Uint8Array(0);
      try {
        const size = (await fileIo.stat(file.fd)).size;
        if (!this.isSameTarget(targetHostId, targetBotId) || this.uploadGen !== runGen) {
          return;
        }
        if (size === 0) {
          this.store.showToast(hostFilesCopy(this.lang).hostUploadEmpty, '', undefined, 'alert');
          return;
        }
        if (size > MAX_UPLOAD_BYTES) {
          this.store.showToast(hostFilesCopy(this.lang).hostUploadLimit, '', undefined, 'alert');
          return;
        }
        bytes = await readBytes(file.fd, size, MAX_UPLOAD_BYTES);
      } finally {
        await fileIo.close(file);
      }
      if (!this.isSameTarget(targetHostId, targetBotId) || this.uploadGen !== runGen) {
        return;
      }
      sent = true;
      await this.store.botSpaceAdd(targetHostId, targetBotId, name, bytes);
      if (!this.closed) {
        this.store.showToast(botV2Strings(this.lang).uploadedFileToast.replace('{name}', name), '', undefined, 'upload');
      }
      if (this.isSameTarget(targetHostId, targetBotId) && this.uploadGen === runGen) {
        await this.reloadSpace();
      }
    } catch (error) {
      if (!this.closed && (sent || this.uploadGen === runGen)) {
        this.store.showToast(friendlyErrorWords(error, this.lang), '', undefined, 'alert');
      }
    } finally {
      if (this.uploadGen === runGen && !this.closed) {
        this.uploading = false;
      }
    }
  }

  private async cleanTemp(): Promise<void> {
    if (this.closed || !this.hostOnline() || this.cleaning) return;
    const targetHostId = this.hostId;
    const targetBotId = this.bot.id;
    const runGen = ++this.cleanGen;
    this.cleaning = true;
    try {
      const removed = await this.store.botWorkspaceClean(targetHostId, targetBotId, 'tmp');
      if (!this.closed) {
        this.store.showToast(
          formatBotCount(
            removed,
            botV2Strings(this.lang).cleanedTempOneToast,
            botV2Strings(this.lang).cleanedTempToast,
          ),
          '',
          undefined,
          'trash',
        );
      }
      if (this.isSameTarget(targetHostId, targetBotId) && this.cleanGen === runGen) {
        await this.reloadSpace();
      }
    } catch (error) {
      if (!this.closed) {
        this.store.showToast(friendlyErrorWords(error, this.lang), '', undefined, 'alert');
      }
    } finally {
      if (this.cleanGen === runGen && !this.closed) {
        this.cleaning = false;
      }
    }
  }

  private filterEntries(list: BotWorkspaceEntry[]): BotWorkspaceEntry[] {
    const q = this.searchQuery.trim().toLowerCase();
    if (q.length === 0) return list;
    return list.filter((e: BotWorkspaceEntry): boolean =>
      e.name.toLowerCase().includes(q) || e.path.toLowerCase().includes(q));
  }

  private visibleNotes(): BotWorkspaceEntry[] {
    return (this.activeFilter === 'all' || this.activeFilter === 'notes')
      ? this.filterEntries(this.space.notes)
      : [];
  }

  private visibleInbox(): BotWorkspaceEntry[] {
    return (this.activeFilter === 'all' || this.activeFilter === 'inbox')
      ? this.filterEntries(this.space.inbox)
      : [];
  }

  private visibleTemp(): BotWorkspaceEntry[] {
    return (this.activeFilter === 'all' || this.activeFilter === 'temp')
      ? this.filterEntries(this.space.temp)
      : [];
  }

  @Builder
  private FilterPill(val: SpaceFilterKind, label: string) {
    Text(label)
      .fontSize(scaledFont(12, this.store.textSizeIndex))
      .fontWeight(this.activeFilter === val ? FontWeight.Medium : FontWeight.Normal)
      .fontColor(this.activeFilter === val ? this.palette.primaryInk : this.palette.ink2)
      .padding({ left: 11, right: 11, top: 5.5, bottom: 5.5 })
      .backgroundColor(this.activeFilter === val ? this.palette.primaryBg : this.palette.card)
      .borderRadius(999)
      .border({ width: 0.5, color: this.activeFilter === val ? this.palette.primaryBg : this.palette.line })
      .onClick((): void => { this.activeFilter = val; });
  }

  @Builder
  private FileRow(entry: BotWorkspaceEntry) {
    Row({ space: 10 }) {
      YuyuIcon({
        icon: entry.kind === 'folder' ? 'folder' : 'file',
        iconSize: 16,
        tint: entry.kind === 'folder' ? this.palette.folder : this.palette.ink2,
      });
      Column({ space: 2 }) {
        Row({ space: 6 }) {
          Text(entry.name)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .flexShrink(1);
          if (isBotFileNewToday(entry.updatedAt)) {
            Text(botV2Strings(this.lang).newBadge)
              .fontSize(scaledFont(9.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Bold)
              .fontColor(this.palette.primaryInk)
              .padding({ left: 5, right: 5, top: 1.5, bottom: 1.5 })
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(999);
          }
        }
        .alignItems(VerticalAlign.Center);

        Text(`${byteSizeText(entry.size)} · ${relativeTimeText(entry.updatedAt, this.lang)}`)
          .fontSize(scaledFont(11.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3);
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);

      if (entry.kind === 'file') {
        YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
      }
    }
    .width('100%')
    .padding({ left: 13, right: 13, top: 10, bottom: 10 })
    .alignItems(VerticalAlign.Center)
    .onClick((): void => { void this.openPreview(entry); });
  }

  @Builder
  private SectionGroup(
    title: string,
    subtitle: string,
    entries: BotWorkspaceEntry[],
    actionLabel: string,
    onAction: () => void,
  ) {
    Column({ space: 4 }) {
      Row({ space: 6 }) {
        Text(`${title} · ${subtitle}`)
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);
        if (actionLabel.length > 0 && this.hostOnline()) {
          Text(actionLabel)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .onClick((): void => onAction());
        }
      }
      .width('100%')
      .padding({ left: 4, right: 4, top: 6, bottom: 2 });

      if (entries.length > 0) {
        Column({ space: 0 }) {
          ForEach(entries, (entry: BotWorkspaceEntry, idx: number) => {
            if (idx > 0) {
              Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 39 });
            }
            this.FileRow(entry);
          }, (entry: BotWorkspaceEntry): string => `sf-${entry.path}-${entry.updatedAt}`);
        }
        .width('100%')
        .backgroundColor(this.palette.card)
        .borderRadius(14)
        .border({ width: 0.5, color: this.palette.line });
      }
    }
    .width('100%');
  }

  @Builder
  private PreviewOverlay() {
    if (this.previewEntry !== null) {
      Column({ space: 0 }) {
        // Header: Close + filename + Preview/Source toggle
        Row({ space: 8 }) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'close', iconSize: 15, tint: this.palette.ink });
            BackStep({ over: false, covers: false, onBack: (): void => { this.closePreview(); } });
          }
          .width(34)
          .height(34)
          .borderRadius(17)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .responseRegion({ x: -7, y: -7, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(botV2Strings(this.lang).close)
          .onClick((): void => { this.closePreview(); });

          Column({ space: 1 }) {
            Text(this.previewEntry.name)
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            Text(`${byteSizeText(this.previewEntry.size)} · ${relativeTimeText(this.previewEntry.updatedAt, this.lang)}`)
              .fontSize(scaledFont(11.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(1);
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);

          if (this.previewContent !== null && !this.previewContent.binary) {
            Row({ space: 2 }) {
              Text(botV2Strings(this.lang).previewMode)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontWeight(!this.previewSourceMode ? FontWeight.Medium : FontWeight.Normal)
                .fontColor(!this.previewSourceMode ? this.palette.ink : this.palette.ink3)
                .padding({ left: 8, right: 8, top: 4, bottom: 4 })
                .backgroundColor(!this.previewSourceMode ? this.palette.card : Color.Transparent)
                .borderRadius(7)
                .onClick((): void => { this.previewSourceMode = false; });
              Text(this.lang === 'zh-CN' ? '源码' : 'Source')
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontWeight(this.previewSourceMode ? FontWeight.Medium : FontWeight.Normal)
                .fontColor(this.previewSourceMode ? this.palette.ink : this.palette.ink3)
                .padding({ left: 8, right: 8, top: 4, bottom: 4 })
                .backgroundColor(this.previewSourceMode ? this.palette.card : Color.Transparent)
                .borderRadius(7)
                .onClick((): void => { this.previewSourceMode = true; });
            }
            .padding(2)
            .backgroundColor(this.palette.subtle)
            .borderRadius(9);
          }
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 12, bottom: 10 })
        .alignItems(VerticalAlign.Center);

        Scroll() {
          Column({ space: 10 }) {
            if (this.previewLoading) {
              Row() {
                TurnDots({
                  phase: 'chase',
                  color: this.palette.ink3,
                  dotGridSize: 16,
                  reduceMotion: this.store.reduceMotion,
                });
              }
              .width('100%')
              .justifyContent(FlexAlign.Center)
              .padding({ top: 44, bottom: 44 });
            } else if (this.previewError.length > 0) {
              Text(this.previewError)
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontColor(this.palette.danger)
                .width('100%');
            } else if (this.previewContent !== null) {
              if (this.previewContent.binary) {
                Text(botV2Strings(this.lang).binaryFileNote)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .width('100%')
                  .padding({ top: 24, bottom: 24 })
                  .textAlign(TextAlign.Center);
              } else if (!this.previewSourceMode) {
                MarkdownText({
                  blocks: parseMarkdown(this.previewContent.content, { allowReplyCards: false }),
                  palette: this.palette,
                  language: this.lang,
                  textSizeIndex: this.store.textSizeIndex,
                  isDark: this.isDark,
                  onOpenArtifactLink: this.onOpenArtifactLink,
                });
              } else {
                Text(this.previewContent.content)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.palette.ink)
                  .copyOption(CopyOptions.LocalDevice)
                  .width('100%');
              }

              if (this.previewContent.truncated) {
                Text(botV2Strings(this.lang).fileTruncatedNote)
                  .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .width('100%');
              }
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding(16)
          .backgroundColor(this.palette.card)
          .borderRadius(16)
          .border({ width: 0.5, color: this.palette.line });
        }
        .align(Alignment.Top)
        .layoutWeight(1)
        .width('100%')
        .padding({ left: 14, right: 14 })
        .scrollBar(BarState.Off);

        // Bottom Liquid Glass bar: Copy
        if (this.previewContent !== null && !this.previewContent.binary) {
          Row({ space: 10 }) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                YuyuIcon({ icon: 'copy', iconSize: 14, tint: this.palette.primaryInk });
                Text(botV2Strings(this.lang).copyAction)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk);
              }
            }
            .layoutWeight(1)
            .height(42)
            .backgroundColor(this.palette.primaryBg)
            .borderRadius(13)
            .onClick((): void => {
              copyPlainText(this.previewContent!.content);
              this.store.showToast(botV2Strings(this.lang).copiedFileContent, '', undefined, 'copy');
            });
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 10, bottom: 18 + this.bottomInset })
          .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
            policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
            colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
            inactiveColor: this.palette.tray,
          })
          .border({ width: { top: 0.5 }, color: this.palette.line });
        }
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.desk);
    }
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      List({ space: 10 }) {
        // Search bar + All / Notes / From you / Temp filter pills
        ListItem() {
          Column({ space: 8 }) {
            Row({ space: 8 }) {
              YuyuIcon({ icon: 'search', iconSize: 15, tint: this.palette.ink3 });
              TextInput({
                text: this.searchQuery,
                placeholder: botV2Strings(this.lang).searchBotFiles.replace('{name}', this.bot.name),
              })
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .placeholderColor(this.palette.faint)
                .backgroundColor(Color.Transparent)
                .layoutWeight(1)
                .constraintSize({ minHeight: 38 })
                .padding({ top: 6, bottom: 6 })
                .onChange((val: string): void => { this.searchQuery = val; });
              if (this.searchQuery.length > 0) {
                Stack({ alignContent: Alignment.Center }) {
                  YuyuIcon({ icon: 'close', iconSize: 13, tint: this.palette.ink3 });
                }
                .width(24)
                .height(24)
                .responseRegion({ x: -12, y: -12, width: 48, height: 48 })
                .accessibilityRole(AccessibilityRoleType.BUTTON)
                .accessibilityText(botV2Strings(this.lang).close)
                .onClick((): void => { this.searchQuery = ''; });
              }
            }
            .width('100%')
            .padding({ left: 12, right: 10, top: 4, bottom: 4 })
            .backgroundColor(this.palette.card)
            .borderRadius(12)
            .border({ width: 0.5, color: this.palette.line });

            Scroll() {
              Row({ space: 6 }) {
                this.FilterPill('all', botV2Strings(this.lang).allFilter);
                this.FilterPill('notes', botV2Strings(this.lang).spaceNotes);
                this.FilterPill('inbox', botV2Strings(this.lang).spaceFromYou);
                this.FilterPill('temp', botV2Strings(this.lang).spaceTemp);
              }
            }
            .scrollable(ScrollDirection.Horizontal)
            .scrollBar(BarState.Off)
            .width('100%');
          }
          .width('100%');
        }

        if (this.loading && botSpaceTotalFileCount(this.space) === 0) {
          ListItem() {
            Row() {
              TurnDots({
                phase: 'chase',
                color: this.palette.ink3,
                dotGridSize: 16,
                reduceMotion: this.store.reduceMotion,
              });
            }
            .width('100%')
            .justifyContent(FlexAlign.Center)
            .padding({ top: 44, bottom: 44 });
          }
        } else if (this.loadError.length > 0) {
          ListItem() {
            Text(this.loadError)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.danger)
              .padding(12)
              .width('100%')
              .backgroundColor(this.palette.dangerTint)
              .borderRadius(12);
          }
        } else if (botSpaceTotalFileCount(this.space) === 0) {
          ListItem() {
            BotDetailEmptyStage({
              icon: 'folder',
              title: botV2Strings(this.lang).botSpaceEmpty,
              description: botV2Strings(this.lang).botSpaceEmptyBody.replace('{name}', this.bot.name),
              actionLabel: this.hostOnline() ? botV2Strings(this.lang).addFile : '',
              onAction: (): void => { void this.uploadFile(); },
              palette: this.palette,
              textSizeIndex: this.store.textSizeIndex,
            });
          }
        } else {
          if (this.visibleNotes().length > 0) {
            ListItem() {
              this.SectionGroup(
                botV2Strings(this.lang).spaceNotes,
                botV2Strings(this.lang).botWroteThese.replace('{name}', this.bot.name),
                this.visibleNotes(),
                '',
                (): void => {},
              );
            }
          }

          if (this.visibleInbox().length > 0 || (this.activeFilter === 'inbox' && this.hostOnline())) {
            ListItem() {
              this.SectionGroup(
                botV2Strings(this.lang).spaceFromYou,
                botV2Strings(this.lang).chatsAndChannelsHint,
                this.visibleInbox(),
                this.uploading ? botV2Strings(this.lang).uploading : botV2Strings(this.lang).addFile,
                (): void => { void this.uploadFile(); },
              );
            }
          }

          if (this.visibleTemp().length > 0) {
            ListItem() {
              this.SectionGroup(
                botV2Strings(this.lang).spaceTemp,
                botV2Strings(this.lang).clearedAfter7Days,
                this.visibleTemp(),
                this.cleaning ? botV2Strings(this.lang).cleaning : botV2Strings(this.lang).cleanTempFiles,
                (): void => { void this.cleanTemp(); },
              );
            }
          }

          // Bottom summary footer
          ListItem() {
            Text(formatBotCount(
              botSpaceTotalFileCount(this.space),
              botV2Strings(this.lang).fileSummaryFooter,
              botV2Strings(this.lang).filesSummaryFooter,
            )
              .replace('{size}', byteSizeText(this.space.totalBytes))
              .replace('{host}', this.hostName()))
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .padding({ left: 4, top: 4 })
              .width('100%');
          }
        }

        ListItem() {
          Column().height(28 + this.bottomInset);
        }
      }
      .width('100%')
      .height('100%')
      .padding({ left: 14, right: 14, top: 8 })
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring);

      this.PreviewOverlay();
    }
    .width('100%')
    .height('100%');
  }
}
