// Bot Shared Memory & External Memory Proposals view:
// - Waiting for you: pending external BotMemoryProposal approval cards (Remember / Skip).
// - Lightweight clickable external provider source pill when Bot layer routes to a plugin
//   (no duplicate provider selector inside the Bot tab).
// - Debounced `memory.query` search (with semantic search indicator) & `Load more` pagination.
// - Capability & `readOnly` pruning across Add, Swipe Edit/Delete, Context Menu, Reader Edit/Delete/Move.
// - `memory.get` hydration + `Open externally` for validated `https://` `externalUrl`.
// - Non-silent degraded guide card (needs_setup / disabled / error / missing) with recovery actions.
// - Precedence footer ("Priority: Project › <Bot> › Global") + link to HostMemoryPage.

import { showAppAlert } from '../state/AppAlert';
import {
  botMemoryScope,
  buildResetMemoryLayerToBuiltinUpdate,
  canDeleteMemoryEntry,
  canMoveMemoryEntryToGlobal,
  canUpdateMemoryEntry,
  canWriteMemoryLayer,
  globalMemoryScope,
  hasAnySemanticSearchLayer,
  isMemoryLayerDegraded,
  isMemoryLayerExternal,
  isValidExternalMemoryUrl,
  MEMORY_DRAFT_BODY_CHARS,
  MEMORY_DRAFT_DESCRIPTION_CHARS,
  MEMORY_DRAFT_TITLE_CHARS,
  MEMORY_QUERY_DEFAULT_LIMIT,
  memoryBackendDisplayName,
  memoryBackendPluginId,
  parseMarkdown,
  resolveMemoryLayerStatus,
  resolveMemoryProvidersConfig,
  SecondTap,
  textShownWhole,
  visibleText,
} from '@yuyu/kit';
import type {
  BotMemoryProposal,
  BotView,
  MemoryDraft,
  MemoryEntry,
  MemoryLayerBackendStatus,
  MemoryOverview,
  MemoryQueryMode,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { formatBotActionFailure } from '../state/BotActionFeedback';
import { friendlyErrorWords } from '../state/ErrorWords';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { botV2Strings, relativeTimeText } from '../theme/BotV2Strings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { scaledFont } from '../theme/Typography';
import { botStrings } from '../theme/BotStrings';
import { botMemoryStrings } from '../yuyu/YuyuBotMemoryStrings';
import { ExpandableCode } from './PermissionTargetBox';
import { BotDetailEmptyStage, copyPlainText } from './BotV2Parts';
import { YuyuIcon } from './YuyuIcon';
import { askLinkConfirmation } from './LinkConfirmationSheet';
import { MarkdownText } from './MarkdownText';
import {
  MemoryDegradedGuideCard,
  memoryLayerFullLabel,
  MemoryReadOnlyPill,
  MemorySemanticBadge,
  MemorySourcePill,
} from './MemoryProviderParts';
import { TurnDots } from './TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { BackStep } from './BackStep';
import { Scrim } from './Scrim';

const BOT_SEARCH_DEBOUNCE_MS: number = 250;

@Component
export struct BotMemoryView {
  private closed: boolean = false;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop bot: BotView;
  @Prop @Watch('onExternalAddTrigger') addTrigger: number = 0;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  onOpenHostMemory: (hostId: string) => void = () => {};
  onOpenPlugin: (hostId: string, pluginId: string) => void = () => {};
  onBrowseMemoryPlugins: (hostId: string) => void = () => {};
  onOpenSession: (fullSessionId: string, entryId: string) => void = () => {};
  onWriteCapabilityChanged: (canWrite: boolean) => void = () => {};
  onOpenArtifactLink?: (rawUrl: string) => void;

  @State overview: MemoryOverview | null = null;
  @State entries: MemoryEntry[] = [];
  @State hasMoreEntries: boolean = false;
  @State queryMode: MemoryQueryMode | undefined = undefined;
  @State loading: boolean = false;
  @State loadingMore: boolean = false;
  @State resettingProvider: boolean = false;
  @State loadError: string = '';
  @State searchQuery: string = '';
  @State private pendingTick: number = 0;
  @State private openedProposal: string = '';
  private proposalTap: SecondTap = new SecondTap();

  // Reader & Add / Edit modal state
  @State readingEntry: MemoryEntry | null = null;
  @State loadingReader: boolean = false;
  @State movingEntry: boolean = false;
  @State editorOpen: boolean = false;
  @State editorPreview: boolean = false;
  @State editingEntry: MemoryEntry | null = null;
  @State draftTitle: string = '';
  @State draftDescription: string = '';
  @State draftBody: string = '';
  @State saving: boolean = false;
  @State saveError: string = '';

  private searchTimerId: number = -1;
  private entriesLoadGen: number = 0;
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });

  aboutToAppear(): void {
    void this.reloadAll();
  }

  aboutToDisappear(): void {
    this.closed = true;
    this.clearSearchTimer();
    this.entriesLoadGen++;
    this.pendingActions.dispose();
  }

  private isProposalBusy(propId: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending(`prop:${propId}`);
  }

  private isProposalSpinning(propId: string, action: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`prop:${propId}:${action}`);
  }

  private clearSearchTimer(): void {
    if (this.searchTimerId >= 0) {
      clearTimeout(this.searchTimerId);
      this.searchTimerId = -1;
    }
  }

  onExternalAddTrigger(): void {
    if (this.addTrigger > 0 && this.canWriteBotMemory()) {
      this.openAddEditor();
    }
  }

  private hostOnline(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private botLayerStatus(): MemoryLayerBackendStatus {
    return resolveMemoryLayerStatus(this.overview, 'bot');
  }

  private globalLayerStatus(): MemoryLayerBackendStatus {
    return resolveMemoryLayerStatus(this.overview, 'global');
  }

  private botProviderName(): string {
    const s = hostAdminStrings(this.lang);
    return memoryBackendDisplayName(
      this.botLayerStatus().backendId,
      this.overview?.availableBackends,
      s.memoryProviderBuiltinOption,
    );
  }

  private canWriteBotMemory(): boolean {
    return this.hostOnline() && canWriteMemoryLayer(this.botLayerStatus());
  }

  private canEditEntry(entry: MemoryEntry): boolean {
    return this.hostOnline() && canUpdateMemoryEntry(this.botLayerStatus(), entry);
  }

  private canDeleteEntry(entry: MemoryEntry): boolean {
    return this.hostOnline() && canDeleteMemoryEntry(this.botLayerStatus(), entry);
  }

  private canMoveEntryToGlobal(entry: MemoryEntry): boolean {
    return this.hostOnline() &&
      canMoveMemoryEntryToGlobal(this.botLayerStatus(), this.globalLayerStatus(), entry);
  }

  private showsSemanticSearch(): boolean {
    if (this.queryMode === 'semantic') return true;
    return hasAnySemanticSearchLayer(this.overview, 'bot');
  }

  private validReadingExternalUrl(): string {
    const url = this.readingEntry?.externalUrl;
    if (url !== undefined && isValidExternalMemoryUrl(url)) {
      return url;
    }
    return '';
  }

  private openBotBackendPlugin(): void {
    const pluginId = memoryBackendPluginId(
      this.botLayerStatus().backendId,
      this.overview?.availableBackends,
    );
    if (pluginId !== null && pluginId.length > 0) {
      this.onOpenPlugin(this.hostId, pluginId);
    } else {
      this.onBrowseMemoryPlugins(this.hostId);
    }
  }

  private proposals(): BotMemoryProposal[] {
    return this.store.botMemoryProposalsFor(this.hostId, this.bot.id);
  }

  private async reloadAll(): Promise<void> {
    if (!this.hostOnline()) return;
    this.loading = true;
    this.loadError = '';
    try {
      try {
        this.overview = await this.store.memoryOverview(this.hostId);
      } catch {
        // Older hosts or transient overview error keep built-in default status.
      }
      this.onWriteCapabilityChanged(canWriteMemoryLayer(this.botLayerStatus()));
      await this.loadBotEntries(false);
    } catch (error) {
      this.loadError = friendlyErrorWords(error, this.lang);
    } finally {
      this.loading = false;
    }
    try {
      await this.store.botMemoryProposals(this.hostId, this.bot.id);
    } catch { /* ignore */ }
  }

  private async loadBotEntries(append: boolean): Promise<void> {
    const status = this.botLayerStatus();
    if (isMemoryLayerDegraded(status)) {
      this.entries = [];
      this.hasMoreEntries = false;
      this.queryMode = undefined;
      return;
    }
    const gen = ++this.entriesLoadGen;
    const scope = botMemoryScope(this.bot.id);
    if (append) {
      this.loadingMore = true;
    }
    try {
      if (isMemoryLayerExternal(status)) {
        const offset = append ? this.entries.length : 0;
        const q = this.searchQuery.trim();
        const page = await this.store.queryMemory(
          this.hostId,
          scope,
          q.length > 0 ? q : undefined,
          offset,
          MEMORY_QUERY_DEFAULT_LIMIT,
        );
        if (gen !== this.entriesLoadGen) return;
        if (append) {
          const merged = this.entries.slice();
          for (let i = 0; i < page.items.length; i++) {
            const candidate = page.items[i];
            let exists = false;
            for (let j = 0; j < merged.length; j++) {
              if (merged[j].id === candidate.id) {
                exists = true;
                break;
              }
            }
            if (!exists) merged.push(candidate);
          }
          this.entries = merged;
        } else {
          this.entries = page.items;
        }
        this.hasMoreEntries = page.hasMore;
        this.queryMode = page.mode;
      } else {
        const list = await this.store.listMemory(this.hostId, scope);
        if (gen !== this.entriesLoadGen) return;
        this.entries = list.slice().sort((a: MemoryEntry, b: MemoryEntry): number => b.updatedAt - a.updatedAt);
        this.hasMoreEntries = false;
        this.queryMode = 'keyword';
      }
    } finally {
      if (gen === this.entriesLoadGen) {
        this.loadingMore = false;
      }
    }
  }

  private handleSearchInput(val: string): void {
    this.searchQuery = val;
    if (!isMemoryLayerExternal(this.botLayerStatus())) return;
    this.clearSearchTimer();
    this.searchTimerId = setTimeout((): void => {
      this.searchTimerId = -1;
      void this.loadBotEntries(false).catch((error: Error): void => {
        this.loadError = friendlyErrorWords(error, this.lang);
      });
    }, BOT_SEARCH_DEBOUNCE_MS);
  }

  private async switchBotLayerToBuiltin(): Promise<void> {
    if (!this.hostOnline() || this.resettingProvider) return;
    this.resettingProvider = true;
    try {
      const next = buildResetMemoryLayerToBuiltinUpdate(
        resolveMemoryProvidersConfig(this.overview),
        'bot',
        this.overview?.availableBackends,
      );
      await this.store.setMemoryProviders(this.hostId, next);
      const s = hostAdminStrings(this.lang);
      this.store.showToast(
        s.memoryDegradedSwitchedBuiltinToast.replace('{layer}', memoryLayerFullLabel('bot', s)),
        '',
        undefined,
        'check-circle',
      );
      await this.reloadAll();
    } catch (error) {
      this.store.showToast(friendlyErrorWords(error, this.lang), '', undefined, 'alert');
    } finally {
      this.resettingProvider = false;
    }
  }

  private filteredEntries(): MemoryEntry[] {
    if (isMemoryLayerExternal(this.botLayerStatus())) {
      return this.entries;
    }
    const q = this.searchQuery.trim().toLowerCase();
    if (q.length === 0) return this.entries;
    return this.entries.filter((e: MemoryEntry): boolean =>
      e.title.toLowerCase().includes(q) ||
      e.description.toLowerCase().includes(q) ||
      e.body.toLowerCase().includes(q));
  }

  private openEntryReader(entry: MemoryEntry): void {
    this.readingEntry = entry;
    if (isMemoryLayerExternal(this.botLayerStatus()) || entry.body.length === 0) {
      this.loadingReader = true;
      const targetId = entry.id;
      void this.store.getMemory(this.hostId, botMemoryScope(this.bot.id), targetId)
        .then((full: MemoryEntry | null): void => {
          if (full !== null && this.readingEntry?.id === targetId) {
            this.readingEntry = full;
          }
        })
        .catch((): void => {
          // Keep preview entry if hydration fails.
        })
        .finally((): void => {
          this.loadingReader = false;
        });
    }
  }

  private openAddEditor(): void {
    if (!this.canWriteBotMemory()) return;
    this.editingEntry = null;
    this.draftTitle = '';
    this.draftDescription = '';
    this.draftBody = '';
    this.saveError = '';
    this.editorPreview = false;
    this.editorOpen = true;
  }

  private openEditEditor(entry: MemoryEntry): void {
    if (!this.canEditEntry(entry)) return;
    this.readingEntry = null;
    this.editingEntry = entry;
    this.draftTitle = entry.title;
    this.draftDescription = entry.description;
    this.draftBody = entry.body;
    this.saveError = '';
    this.editorPreview = false;
    this.editorOpen = true;
  }

  private async moveEntryToGlobal(entry: MemoryEntry): Promise<void> {
    if (!this.canMoveEntryToGlobal(entry) || this.movingEntry) return;
    this.movingEntry = true;
    try {
      const draft: MemoryDraft = {
        title: entry.title,
        description: entry.description,
        body: entry.body,
      };
      await this.store.saveMemory(this.hostId, globalMemoryScope(), null, draft);
      await this.store.removeMemory(this.hostId, botMemoryScope(this.bot.id), entry.id);
      this.entries = this.entries.filter((e: MemoryEntry): boolean => e.id !== entry.id);
      this.readingEntry = null;
      this.store.showToast(botV2Strings(this.lang).movedToGlobalToast, '', undefined, 'check-circle');
    } catch (error) {
      this.store.showToast(friendlyErrorWords(error, this.lang), '', undefined, 'alert');
    } finally {
      this.movingEntry = false;
    }
  }

  private async saveEditor(): Promise<void> {
    const title = this.draftTitle.trim();
    if (title.length === 0 || !this.hostOnline() || this.saving) return;
    if (this.editingEntry === null && !this.canWriteBotMemory()) return;
    if (this.editingEntry !== null && !this.canEditEntry(this.editingEntry)) return;
    this.saving = true;
    this.saveError = '';
    try {
      const draft: MemoryDraft = {
        title: title.slice(0, MEMORY_DRAFT_TITLE_CHARS),
        description: this.draftDescription.trim().slice(0, MEMORY_DRAFT_DESCRIPTION_CHARS),
        body: this.draftBody.trim().slice(0, MEMORY_DRAFT_BODY_CHARS),
      };
      const saved = await this.store.saveMemory(
        this.hostId,
        botMemoryScope(this.bot.id),
        this.editingEntry !== null ? this.editingEntry.id : null,
        draft,
      );
      const next = this.entries.filter((e: MemoryEntry): boolean => e.id !== saved.id);
      next.unshift(saved);
      this.entries = next;
      this.editorOpen = false;
    } catch (error) {
      this.saveError = friendlyErrorWords(error, this.lang);
    } finally {
      this.saving = false;
    }
  }

  private confirmDelete(entry: MemoryEntry): void {
    if (!this.canDeleteEntry(entry)) return;
    const s = botV2Strings(this.lang);
    const hostId = this.hostId;
    const botId = this.bot.id;
    const id = entry.id;
    const current = (): MemoryEntry | undefined => this.entries.find((item: MemoryEntry): boolean => item.id === id);
    showAppAlert(this.getUIContext(), {
      title: s.deleteMemoryTitle.replace('{title}', entry.title),
      message: s.deleteMemoryBody.replace('{name}', this.bot.name),
      primaryButton: { value: s.cancel, action: (): void => {} },
      secondaryButton: {
        value: s.deletePermanently,
        fontColor: this.palette.dangerStrong,
        action: (): void => { void this.performDelete(hostId, botId, entry); },
      },
    }, (): boolean => !this.closed && this.hostId === hostId && this.bot.id === botId && current() !== undefined,
      (): void => {
        const next = current();
        if (next !== undefined) this.confirmDelete(next);
      });
  }

  private async performDelete(hostId: string, botId: string, entry: MemoryEntry): Promise<void> {
    if (!this.canDeleteEntry(entry)) return;
    try {
      await this.store.removeMemory(hostId, botMemoryScope(botId), entry.id);
      if (this.closed || this.hostId !== hostId || this.bot.id !== botId) return;
      this.entries = this.entries.filter((e: MemoryEntry): boolean => e.id !== entry.id);
      if (this.readingEntry?.id === entry.id) {
        this.readingEntry = null;
      }
    } catch (error) {
      this.store.showToast(friendlyErrorWords(error, this.lang), '', undefined, 'alert');
    }
  }

  private copyEntryMarkdown(entry: MemoryEntry): void {
    const parts: string[] = [`# ${entry.title}`];
    if (entry.description.length > 0) parts.push(entry.description);
    if (entry.body.length > 0) parts.push('', entry.body);
    copyPlainText(parts.join('\n'));
    this.store.showToast(botV2Strings(this.lang).copiedMemory, '', undefined, 'copy');
  }

  private proposalKey(prop: BotMemoryProposal): string {
    return JSON.stringify([this.hostId, this.bot.id, prop.sessionId, prop.entryId, prop.title,
      prop.action ?? '', prop.targetTitle ?? '', prop.digest ?? '', prop.description, prop.body ?? '', String(prop.bodyIncomplete), String(prop.createdAt)]);
  }

  private hasBody(prop: BotMemoryProposal): boolean {
    const known = prop.action === 'remember' || (prop.action === 'update' && (prop.targetTitle ?? '').trim().length > 0);
    return known && (prop.digest ?? '').trim().length > 0 && !prop.bodyIncomplete && (prop.body ?? '').trim().length > 0;
  }

  private openBody(prop: BotMemoryProposal, open: boolean): void {
    this.openedProposal = open ? this.proposalKey(prop) : '';
    if (open) this.proposalTap.appear(this.openedProposal, Date.now());
  }

  private async answerProposal(prop: BotMemoryProposal, remember: boolean): Promise<void> {
    if (!this.hostOnline() || this.isProposalBusy(prop.id)) return;
    if (remember) {
      if (!this.hasBody(prop) || !this.canWriteBotMemory()) return;
      const key = this.proposalKey(prop);
      if (!textShownWhole(prop.body ?? '', this.openedProposal === key)) {
        this.openBody(prop, true);
        return;
      }
      if (this.proposalTap.isCooling(key, Date.now())) return;
    }
    await this.pendingActions.run(
      `prop:${prop.id}:${remember ? 'allow' : 'deny'}`,
      async (): Promise<void> => {
        await this.store.answerBotMemoryProposal(this.hostId, this.bot.id, prop.sessionId, prop.entryId, remember, prop.digest);
        if (remember) {
          await this.reloadAll();
        }
      },
      {
        groupKey: `prop:${prop.id}`,
        onError: (err: Error, timedOut: boolean): void => {
          const msg = formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang);
          this.store.showToast(msg, '', undefined, 'alert');
        },
      },
    );
  }

  @Builder
  private EntryContextMenu(entry: MemoryEntry) {
    Menu() {
      if (this.canEditEntry(entry)) {
        MenuItem({ content: botV2Strings(this.lang).editMemory })
          .onClick((): void => this.openEditEditor(entry));
      }
      MenuItem({ content: botV2Strings(this.lang).copyMarkdown })
        .onClick((): void => this.copyEntryMarkdown(entry));
      if (entry.externalUrl !== undefined && isValidExternalMemoryUrl(entry.externalUrl)) {
        MenuItem({ content: hostAdminStrings(this.lang).memoryEntryOpenExternally })
          .onClick((): void => {
            if (entry.externalUrl !== undefined) askLinkConfirmation(entry.externalUrl);
          });
      }
      if (this.canDeleteEntry(entry)) {
        MenuItem({ content: botV2Strings(this.lang).deleteAction })
          .onClick((): void => this.confirmDelete(entry));
      }
    }
  }

  @Builder
  private EntrySwipeActions(entry: MemoryEntry) {
    if (this.canEditEntry(entry) || this.canDeleteEntry(entry)) {
      Row({ space: 6 }) {
        if (this.canEditEntry(entry)) {
          Button(botV2Strings(this.lang).editAction, { type: ButtonType.Normal })
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.onFill)
            .backgroundColor(this.palette.control)
            .borderRadius(12)
            .height('100%')
            .padding({ left: 12, right: 12 })
            .onClick((): void => this.openEditEditor(entry));
        }
        if (this.canDeleteEntry(entry)) {
          Button(botV2Strings(this.lang).deleteAction, { type: ButtonType.Normal })
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor('#FFFFFF')
            .backgroundColor(this.palette.dangerStrong)
            .borderRadius(12)
            .height('100%')
            .padding({ left: 12, right: 12 })
            .onClick((): void => this.confirmDelete(entry));
        }
      }
      .padding({ left: 8 })
      .height('100%');
    }
  }

  @Builder
  private MemoryReaderOverlay() {
    if (this.readingEntry !== null) {
      Column({ space: 0 }) {
        // Header: Close + Bot tag + optional Read-only pill + Edit button (if allowed)
        Row({ space: 8 }) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'close', iconSize: 15, tint: this.palette.ink });
            BackStep({ over: false, covers: false, onBack: (): void => { this.readingEntry = null; } });
          }
          .width(34)
          .height(34)
          .borderRadius(17)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .responseRegion({ x: -7, y: -7, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(botV2Strings(this.lang).close)
          .onClick((): void => { this.readingEntry = null; });

          Row({ space: 5 }) {
            YuyuIcon({ icon: 'bot', iconSize: 12, tint: this.palette.ink2 });
            Text(this.bot.name)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink2)
              .maxLines(1);
          }
          .padding({ left: 9, right: 9, top: 4, bottom: 4 })
          .backgroundColor(this.palette.subtle)
          .borderRadius(999);

          if (!this.canEditEntry(this.readingEntry)) {
            MemoryReadOnlyPill({
              palette: this.palette,
              language: this.lang,
              textSizeIndex: this.store.textSizeIndex,
            });
          }

          Blank();

          if (this.canEditEntry(this.readingEntry)) {
            Button(botV2Strings(this.lang).editMode, { type: ButtonType.Normal })
              .height(32)
              .padding({ left: 12, right: 12 })
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.primaryInk)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(999)
              .onClick((): void => {
                if (this.readingEntry !== null) this.openEditEditor(this.readingEntry);
              });
          }
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 12, bottom: 10 })
        .alignItems(VerticalAlign.Center);

        Scroll() {
          Column({ space: 10 }) {
            if (isMemoryLayerExternal(this.botLayerStatus())) {
              MemorySourcePill({
                providerName: this.botProviderName(),
                state: this.botLayerStatus().state,
                statusText: this.botLayerStatus().statusText ?? '',
                palette: this.palette,
                language: this.lang,
                textSizeIndex: this.store.textSizeIndex,
                onTap: (): void => this.openBotBackendPlugin(),
              });
            }

            Text(this.readingEntry.title)
              .fontSize(scaledFont(19, this.store.textSizeIndex))
              .fontWeight(FontWeight.Bold)
              .fontColor(this.palette.ink)
              .width('100%');

            if (this.readingEntry.description.length > 0) {
              Text(this.readingEntry.description)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink2)
                .width('100%');
            }

            Text(relativeTimeText(this.readingEntry.updatedAt, this.lang))
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%');

            Divider().color(this.palette.lineSubtle).strokeWidth(0.5);

            if (this.loadingReader && this.readingEntry.body.trim().length === 0) {
              Row() {
                TurnDots({
                  phase: 'read',
                  color: this.palette.ink3,
                  dotGridSize: 16,
                  reduceMotion: this.store.reduceMotion,
                });
              }
              .width('100%')
              .justifyContent(FlexAlign.Center)
              .padding({ top: 16, bottom: 16 });
            } else if (this.readingEntry.body.trim().length > 0) {
              MarkdownText({
                blocks: parseMarkdown(this.readingEntry.body, { allowReplyCards: false }),
                palette: this.palette,
                language: this.lang,
                textSizeIndex: this.store.textSizeIndex,
                isDark: this.isDark,
                onOpenArtifactLink: this.onOpenArtifactLink,
              });
            }

            if (this.validReadingExternalUrl().length > 0) {
              Row({ space: 6 }) {
                YuyuIcon({ icon: 'external', iconSize: 14, tint: this.palette.control });
                Text(hostAdminStrings(this.lang).memoryEntryOpenExternally)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control);
              }
              .width('100%')
              .height(38)
              .justifyContent(FlexAlign.Center)
              .alignItems(VerticalAlign.Center)
              .borderRadius(10)
              .backgroundColor(this.palette.subtle)
              .border({ width: 0.5, color: this.palette.line })
              .margin({ top: 6 })
              .onClick((): void => {
                const target = this.validReadingExternalUrl();
                if (target.length > 0) askLinkConfirmation(target);
              });
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding({ left: 16, right: 16, top: 14, bottom: 24 })
          .backgroundColor(this.palette.card)
          .borderRadius(16)
          .border({ width: 0.5, color: this.palette.line });
        }
        .align(Alignment.Top)
        .layoutWeight(1)
        .width('100%')
        .padding({ left: 14, right: 14 })
        .scrollBar(BarState.Off);

        // Bottom Liquid Glass action bar: Copy Markdown / optional Move to global / optional Delete
        Row({ space: 8 }) {
          Button(botV2Strings(this.lang).copyMarkdown, { type: ButtonType.Normal })
            .layoutWeight(1)
            .height(40)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle)
            .borderRadius(12)
            .onClick((): void => {
              if (this.readingEntry !== null) this.copyEntryMarkdown(this.readingEntry);
            });

          if (this.canMoveEntryToGlobal(this.readingEntry)) {
            Button(botV2Strings(this.lang).moveToGlobal, { type: ButtonType.Normal })
              .layoutWeight(1)
              .height(40)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control)
              .backgroundColor(this.palette.controlTint)
              .borderRadius(12)
              .enabled(!this.movingEntry)
              .onClick((): void => {
                if (this.readingEntry !== null) void this.moveEntryToGlobal(this.readingEntry);
              });
          }

          if (this.canDeleteEntry(this.readingEntry)) {
            Button(botV2Strings(this.lang).deleteAction, { type: ButtonType.Normal })
              .height(40)
              .padding({ left: 12, right: 12 })
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.dangerStrong)
              .backgroundColor(this.palette.dangerTint)
              .borderRadius(12)
              .onClick((): void => {
                if (this.readingEntry !== null) this.confirmDelete(this.readingEntry);
              });
          }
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
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.desk);
    }
  }

  @Builder
  private MemoryEditorModal() {
    if (this.editorOpen) {
      Stack({ alignContent: Alignment.Bottom }) {
        Scrim({ tint: '#55000000', onBack: (): void => { if (!this.saving) this.editorOpen = false; } });

        Column({ space: 12 }) {
          Column()
            .width(36)
            .height(4)
            .borderRadius(2)
            .backgroundColor(this.palette.faint)
            .margin({ top: 10 });

          Row({ space: 8 }) {
            Text(this.editingEntry !== null
              ? botV2Strings(this.lang).editMemory
              : botV2Strings(this.lang).addMemory)
              .fontSize(scaledFont(16.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .layoutWeight(1);

            Row({ space: 2 }) {
              Text(botV2Strings(this.lang).editMode)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontWeight(!this.editorPreview ? FontWeight.Medium : FontWeight.Normal)
                .fontColor(!this.editorPreview ? this.palette.ink : this.palette.ink3)
                .padding({ left: 8, right: 8, top: 4, bottom: 4 })
                .backgroundColor(!this.editorPreview ? this.palette.card : Color.Transparent)
                .borderRadius(7)
                .onClick((): void => { this.editorPreview = false; });
              Text(botV2Strings(this.lang).previewMode)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontWeight(this.editorPreview ? FontWeight.Medium : FontWeight.Normal)
                .fontColor(this.editorPreview ? this.palette.ink : this.palette.ink3)
                .padding({ left: 8, right: 8, top: 4, bottom: 4 })
                .backgroundColor(this.editorPreview ? this.palette.card : Color.Transparent)
                .borderRadius(7)
                .onClick((): void => { this.editorPreview = true; });
            }
            .padding(2)
            .backgroundColor(this.palette.subtle)
            .borderRadius(9);

            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'close', iconSize: 14, tint: this.palette.ink2 });
            }
            .width(30)
            .height(30)
            .borderRadius(15)
            .backgroundColor(this.palette.subtle)
            .responseRegion({ x: -9, y: -9, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(botV2Strings(this.lang).close)
            .onClick((): void => { if (!this.saving) this.editorOpen = false; });
          }
          .width('100%')
          .padding({ left: 18, right: 16 });

          Scroll() {
            Column({ space: 10 }) {
              if (this.editorPreview) {
                Column({ space: 8 }) {
                  if (this.draftTitle.trim().length > 0) {
                    Text(this.draftTitle.trim())
                      .fontSize(scaledFont(17, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Bold)
                      .fontColor(this.palette.ink)
                      .width('100%');
                  }
                  if (this.draftDescription.trim().length > 0) {
                    Text(this.draftDescription.trim())
                      .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink2)
                      .width('100%');
                  }
                  MarkdownText({
                    blocks: parseMarkdown(this.draftBody, { allowReplyCards: false }),
                    palette: this.palette,
                    language: this.lang,
                    textSizeIndex: this.store.textSizeIndex,
                    isDark: this.isDark,
                    onOpenArtifactLink: this.onOpenArtifactLink,
                  });
                }
                .width('100%')
                .alignItems(HorizontalAlign.Start)
                .padding(12)
                .backgroundColor(this.palette.subtle)
                .borderRadius(12)
                .constraintSize({ minHeight: 180 });
              } else {
                TextInput({
                  text: this.draftTitle,
                  placeholder: botV2Strings(this.lang).memoryTitlePlaceholder,
                })
                  .placeholderColor(this.palette.faint)
                  .fontSize(scaledFont(15, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .backgroundColor(this.palette.subtle)
                  .borderRadius(12)
                  .height(42)
                  .maxLength(MEMORY_DRAFT_TITLE_CHARS)
                  .onChange((v: string): void => { this.draftTitle = v; });

                TextInput({
                  text: this.draftDescription,
                  placeholder: botV2Strings(this.lang).memoryDescPlaceholder,
                })
                  .placeholderColor(this.palette.faint)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .backgroundColor(this.palette.subtle)
                  .borderRadius(12)
                  .height(40)
                  .maxLength(MEMORY_DRAFT_DESCRIPTION_CHARS)
                  .onChange((v: string): void => { this.draftDescription = v; });

                TextArea({
                  text: this.draftBody,
                  placeholder: botV2Strings(this.lang).memoryBodyPlaceholder,
                })
                  .placeholderColor(this.palette.faint)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .backgroundColor(this.palette.subtle)
                  .borderRadius(12)
                  .constraintSize({ minHeight: 130, maxHeight: 240 })
                  .maxLength(MEMORY_DRAFT_BODY_CHARS)
                  .onChange((v: string): void => { this.draftBody = v; });
              }

              if (this.saveError.length > 0) {
                Text(this.saveError)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.danger)
                  .width('100%');
              }

              Row({ space: 10 }) {
                Button(botV2Strings(this.lang).cancel, { type: ButtonType.Normal })
                  .layoutWeight(1)
                  .height(42)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .backgroundColor(this.palette.subtle)
                  .borderRadius(12)
                  .enabled(!this.saving)
                  .onClick((): void => { this.editorOpen = false; });

                Button(botV2Strings(this.lang).save, { type: ButtonType.Normal })
                  .layoutWeight(1)
                  .height(42)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk)
                  .backgroundColor(this.palette.primaryBg)
                  .borderRadius(12)
                  .enabled(this.draftTitle.trim().length > 0 && !this.saving && this.hostOnline())
                  .onClick((): void => { void this.saveEditor(); });
              }
              .width('100%')
              .padding({ top: 4 });
            }
            .width('100%')
            .padding({ left: 18, right: 18, bottom: 26 + this.bottomInset });
          }
          .scrollBar(BarState.Off)
          .constraintSize({ maxHeight: 480 });
        }
        .width('100%')
        .backgroundColor(this.palette.card)
        .borderRadius({ topLeft: 24, topRight: 24 })
        .border({ width: { top: 0.5 }, color: this.palette.line });
      }
      .width('100%')
      .height('100%');
    }
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      List({ space: 8 }) {
        // Lightweight external provider source pill (no duplicate provider selector here)
        if (isMemoryLayerExternal(this.botLayerStatus())) {
          ListItem() {
            Row({ space: 8 }) {
              MemorySourcePill({
                providerName: this.botProviderName(),
                state: this.botLayerStatus().state,
                statusText: this.botLayerStatus().statusText ?? '',
                palette: this.palette,
                language: this.lang,
                textSizeIndex: this.store.textSizeIndex,
                onTap: (): void => this.openBotBackendPlugin(),
              });
              Blank();
            }
            .width('100%')
            .padding({ top: 2, bottom: 2 });
          }
        }

        // Pending external BotMemoryProposals ("Waiting for your OK")
        if (this.proposals().length > 0) {
          ListItem() {
            Text(`${botV2Strings(this.lang).waitingForYourOk} (${this.proposals().length})`)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.att)
              .padding({ left: 4, top: 6, bottom: 2 });
          }

          ForEach(this.proposals(), (prop: BotMemoryProposal) => {
            ListItem() {
              Column({ space: 8 }) {
                Row({ space: 7 }) {
                  YuyuIcon({ icon: 'brain', iconSize: 15, tint: this.palette.att });
                  Text(visibleText(prop.title))
                    .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .layoutWeight(1);
                  Text(relativeTimeText(prop.createdAt, this.lang))
                    .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
                .width('100%');

                if ((prop.action === 'update' || prop.action === 'forget') && (prop.targetTitle ?? '').trim().length > 0) {
                  Text((prop.action === 'update' ? botMemoryStrings(this.lang).updateTarget : botMemoryStrings(this.lang).forgetTarget)
                    .split('{title}').join(visibleText(prop.targetTitle ?? '')))
                    .fontSize(scaledFont(13, this.store.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .width('100%');
                }

                if (prop.description.length > 0) {
                  Text(visibleText(prop.description))
                    .fontSize(scaledFont(13, this.store.textSizeIndex))
                    .fontColor(this.palette.ink2)
                    .width('100%');
                }

                if (this.hasBody(prop)) {
                  ExpandableCode({
                    content: prop.body ?? '',
                    open: this.openedProposal === this.proposalKey(prop),
                    palette: this.palette,
                    lang: this.lang,
                    textSizeIndex: this.store.textSizeIndex,
                    onOpenChange: (open: boolean): void => this.openBody(prop, open),
                  });
                }
                Row({ space: 8 }) {
                  Button({ type: ButtonType.Normal }) {
                    Row({ space: 5 }) {
                      if (this.isProposalSpinning(prop.id, 'deny')) {
                        TurnDots({ phase: 'chase', color: this.palette.ink2, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                      }
                      Text(botV2Strings(this.lang).dontAction)
                        .fontSize(scaledFont(13, this.store.textSizeIndex))
                        .fontColor(this.palette.ink2);
                    }
                  }
                    .layoutWeight(1)
                    .height(36)
                    .backgroundColor(this.palette.subtle)
                    .borderRadius(10)
                    .enabled(this.hostOnline() && !this.isProposalBusy(prop.id))
                    .onClick((): void => { void this.answerProposal(prop, false); });

                  if (this.hasBody(prop) && this.canWriteBotMemory()) {
                    Button(botV2Strings(this.lang).rememberAction, { type: ButtonType.Normal })
                      .layoutWeight(1)
                      .height(36)
                      .fontSize(scaledFont(13, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.primaryInk)
                      .backgroundColor(this.palette.primaryBg)
                      .borderRadius(10)
                      .enabled(!this.isProposalBusy(prop.id))
                      .onClick((): void => { void this.answerProposal(prop, true); });
                  } else {
                    Button(botStrings(this.lang).openSession, { type: ButtonType.Normal })
                      .layoutWeight(1)
                      .height(36)
                      .fontSize(scaledFont(13, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.primaryInk)
                      .backgroundColor(this.palette.primaryBg)
                      .borderRadius(10)
                      .enabled(prop.sessionId.length > 0)
                      .onClick((): void => { this.onOpenSession(`${this.hostId}/${prop.sessionId}`, prop.entryId); });
                  }
                }
                .width('100%');
              }
              .width('100%')
              .padding(12)
              .backgroundColor(this.palette.card)
              .borderRadius(14)
              .border({ width: 1, color: this.palette.attRing });
            }
          }, (prop: BotMemoryProposal): string => this.proposalKey(prop));

          ListItem() {
            Text(botV2Strings(this.lang).externalProposalFooter.replace('{name}', this.bot.name))
              .fontSize(scaledFont(11.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .padding({ left: 4, right: 4, bottom: 6 });
          }
        }

        // Degraded Bot layer: render centered guide card instead of silently falling back
        if (!this.loading && isMemoryLayerDegraded(this.botLayerStatus())) {
          ListItem() {
            MemoryDegradedGuideCard({
              providerName: this.botProviderName(),
              status: this.botLayerStatus(),
              busy: this.resettingProvider,
              palette: this.palette,
              language: this.lang,
              textSizeIndex: this.store.textSizeIndex,
              onOpenPluginSettings: (): void => this.openBotBackendPlugin(),
              onSwitchToBuiltin: (): void => { void this.switchBotLayerToBuiltin(); },
            });
          }
        } else {
          // Raised search bar (with semantic search indicator when supported)
          if (this.entries.length > 0 || this.searchQuery.length > 0 || isMemoryLayerExternal(this.botLayerStatus())) {
            ListItem() {
              Row({ space: 8 }) {
                YuyuIcon({ icon: 'search', iconSize: 15, tint: this.palette.ink3 });
                TextInput({
                  text: this.searchQuery,
                  placeholder: (this.showsSemanticSearch()
                    ? botV2Strings(this.lang).semanticSearchBotMemory
                    : botV2Strings(this.lang).searchBotMemory).replace('{name}', this.bot.name),
                })
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .placeholderColor(this.palette.faint)
                  .backgroundColor(Color.Transparent)
                  .layoutWeight(1)
                  .constraintSize({ minHeight: 38 })
                  .padding({ top: 6, bottom: 6 })
                  .onChange((val: string): void => this.handleSearchInput(val));
                if (this.showsSemanticSearch()) {
                  MemorySemanticBadge({
                    palette: this.palette,
                    language: this.lang,
                    textSizeIndex: this.store.textSizeIndex,
                  });
                }
                if (this.searchQuery.length > 0) {
                  Stack({ alignContent: Alignment.Center }) {
                    YuyuIcon({ icon: 'close', iconSize: 13, tint: this.palette.ink3 });
                  }
                  .width(24)
                  .height(24)
                  .responseRegion({ x: -12, y: -12, width: 48, height: 48 })
                  .accessibilityRole(AccessibilityRoleType.BUTTON)
                  .accessibilityText(botV2Strings(this.lang).close)
                  .onClick((): void => this.handleSearchInput(''));
                }
              }
              .width('100%')
              .padding({ left: 12, right: 10, top: 4, bottom: 4 })
              .backgroundColor(this.palette.card)
              .borderRadius(12)
              .border({ width: 0.5, color: this.palette.line });
            }
          }

          if (this.loading && this.entries.length === 0) {
            ListItem() {
              Row({ space: 8 }) {
                TurnDots({
                  phase: 'chase',
                  color: this.palette.ink3,
                  dotGridSize: 16,
                  reduceMotion: this.store.reduceMotion,
                });
              }
              .width('100%')
              .justifyContent(FlexAlign.Center)
              .padding({ top: 48, bottom: 48 });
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
          } else if (this.filteredEntries().length === 0 && this.proposals().length === 0) {
            ListItem() {
              BotDetailEmptyStage({
                icon: 'brain',
                title: botV2Strings(this.lang).noMemoryYet,
                description: botV2Strings(this.lang).noMemoryYetBody.replace('{name}', this.bot.name),
                actionLabel: this.canWriteBotMemory() ? botV2Strings(this.lang).addMemory : '',
                onAction: (): void => this.openAddEditor(),
                palette: this.palette,
                textSizeIndex: this.store.textSizeIndex,
              });
            }
          } else {
            if (this.filteredEntries().length > 0) {
              ListItem() {
                Text(`${botV2Strings(this.lang).rememberedHeader} (${this.filteredEntries().length})`)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3)
                  .padding({ left: 4, top: 6, bottom: 2 });
              }

              ForEach(this.filteredEntries(), (entry: MemoryEntry) => {
                ListItem() {
                  Column({ space: 4 }) {
                    Row({ space: 8 }) {
                      Text(entry.title)
                        .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                        .layoutWeight(1);
                      if (entry.readOnly === true || !canUpdateMemoryEntry(this.botLayerStatus(), entry)) {
                        MemoryReadOnlyPill({
                          palette: this.palette,
                          language: this.lang,
                          textSizeIndex: this.store.textSizeIndex,
                        });
                      }
                      Text(relativeTimeText(entry.updatedAt, this.lang))
                        .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                        .fontColor(this.palette.ink3);
                    }
                    .width('100%')
                    .alignItems(VerticalAlign.Center);

                    if (entry.description.length > 0) {
                      Text(entry.description)
                        .fontSize(scaledFont(13, this.store.textSizeIndex))
                        .fontColor(this.palette.ink2)
                        .maxLines(2)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                        .width('100%');
                    } else if (entry.body.length > 0) {
                      Text(entry.body)
                        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                        .fontColor(this.palette.ink3)
                        .maxLines(2)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                        .width('100%');
                    }
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start)
                  .padding({ left: 13, right: 13, top: 11, bottom: 11 })
                  .backgroundColor(this.palette.card)
                  .borderRadius(14)
                  .border({ width: 0.5, color: this.palette.line })
                  .onClick((): void => this.openEntryReader(entry))
                  .bindContextMenu(this.EntryContextMenu(entry), ResponseType.LongPress);
                }
                .swipeAction({
                  end: { builder: (): void => { this.EntrySwipeActions(entry); } },
                });
              }, (entry: MemoryEntry): string => `me-${entry.id}-${entry.updatedAt}-${entry.readOnly === true}`);

              if (this.hasMoreEntries) {
                ListItem() {
                  Row() {
                    if (this.loadingMore) {
                      TurnDots({
                        phase: 'read',
                        color: this.palette.ink3,
                        dotGridSize: 16,
                        reduceMotion: this.store.reduceMotion,
                      });
                    } else {
                      Text(hostAdminStrings(this.lang).memoryLoadMore)
                        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.control);
                    }
                  }
                  .width('100%')
                  .justifyContent(FlexAlign.Center)
                  .padding({ top: 12, bottom: 12 })
                  .borderRadius(12)
                  .backgroundColor(this.palette.card)
                  .border({ width: 0.5, color: this.palette.line })
                  .onClick((): void => {
                    if (!this.loadingMore) {
                      void this.loadBotEntries(true).catch((error: Error): void => {
                        this.loadError = friendlyErrorWords(error, this.lang);
                      });
                    }
                  });
                }
              }
            }
          }
        }

        // Precedence footer + optional E2EE boundary note + direct link to HostMemoryPage
        ListItem() {
          Column({ space: 8 }) {
            if (isMemoryLayerExternal(this.botLayerStatus())) {
              Text(hostAdminStrings(this.lang).memoryProviderSyncBoundaryShort
                .replace('{provider}', this.botProviderName()))
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width('100%');
            }
            Text(botV2Strings(this.lang).sharedMemoryPrecedence.replace('{name}', this.bot.name))
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%');
            Row({ space: 6 }) {
              YuyuIcon({ icon: 'brain', iconSize: 15, tint: this.palette.control });
              Text(hostAdminStrings(this.lang).memoryViewAllOnHost)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control);
              YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.control });
            }
            .padding({ top: 4, bottom: 4 })
            .onClick((): void => this.onOpenHostMemory(this.hostId));
          }
          .alignItems(HorizontalAlign.Start)
          .padding({ left: 6, right: 6, top: 10, bottom: 28 + this.bottomInset })
          .width('100%');
        }
      }
      .width('100%')
      .height('100%')
      .padding({ left: 14, right: 14, top: 8 })
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring);

      this.MemoryReaderOverlay();
      this.MemoryEditorModal();
    }
    .width('100%')
    .height('100%');
  }
}
