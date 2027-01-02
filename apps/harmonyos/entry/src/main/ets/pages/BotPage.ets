// Bots A·V Redesign Hub — 1:1 port of Kettu for iOS BotPage.swift (PR #222, D5):
// - Desktop-style BotAVProfileHeader (64vp avatar, Name @handle, live status line, ROLE.md sentence).
// - Offline & Paused banners (active-jobs note & turned-away calls).
// - Segmented Tasks | Memory | Files bar + inline BotAVSegmentPreview (top items + "All ›").
// - Conversations list (Chats N · One shared memory + New, Main chat, Your chats, Channels with
//   DM/Group & outside-group ceiling pill, Archived chats › opening BotArchivedChatsView).
// - Bottom Liquid Glass bar (New chat with <Bot> + model pill, or Paused/Offline state bar).

import { prioritizeBotChats } from '../state/BotHelpers';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { showAppAlert } from '../state/AppAlert';
import { accountSession } from '../state/AccountState';
import { securityLock } from '../state/SecurityLockStore';
import {
  allBotChats,
  archivedChatCount,
  botChannelTitle,
  botTotalChatCount,
  botChatCeiling,
  botMemoryScope,
  BotSpendPoller,
  buildPinMenuModel,
  defaultBotChat,
  emptyBotSpaceList,
  hostOffersBotSpend,
  isBotChatOutsideGroup,
  isBotDefaultChat,
  isMemoryLayerDegraded,
  isMemoryLayerExternal,
  modelNameOnly,
  openChatCount,
  resolveBotSpendHostName,
  resolveMemoryLayerStatus,
  subscribeBotSpendConnection,
  subscribeBotSpendForeground,
  waitingOnBackgroundText,
} from '@yuyu/kit';
import type {
  BotChannelView,
  BotChat,
  BotMemoryProposal,
  BotRequest,
  BotSpaceList,
  BotSpend,
  BotSpendDaySpan,
  BotSpendPollHost,
  BotView,
  MemoryEntry,
  MemoryOverview,
  ModelWords,
  PinMenuModel,
  SessionSummary,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { formatBotSpendLine, formatBotSpendMissingLine, todayBotSpendRange } from '../state/BotSpendFormat';
import { botPauseActionKey } from '../state/BotActionFeedback';
import { formatBotCount } from '../state/BotCountText';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage, YuyuStrings } from '../theme/Strings';
import { botStrings } from '../theme/BotStrings';
import {
  botChatDisplayTitle,
  botV2Strings,
  grantLevelShort,
  shortRowTimeText,
} from '../theme/BotV2Strings';
import type { BotPanelTab, BotSettingsTab } from '../theme/BotV2Strings';
import { scaledFont } from '../theme/Typography';
import {
  BotArchivedChatsView,
  BotAVProfileHeader,
  BotAVSegmentedBar,
  BotAVSegmentPreview,
} from '../components/BotAVComponents';
import { BotMiniTag, BotSourceBadge, botModelWords } from '../components/BotBadges';
import { BotQuickDispatchSheet } from '../components/BotQuickDispatchSheet';
import { BotTaskDetailSheet } from '../components/BotTasksView';
import { BotPausedCallsSheet } from '../components/BotV2Parts';
import { YuyuIcon } from '../components/YuyuIcon';
import { SlowConnectionBanner } from '../components/SlowConnectionBanner';
import { PinPlaceSheet, executePinChoice } from '../components/PinPlaceSheet';
import type { PinTarget } from '../components/PinPlaceSheet';
import { TurnDots } from '../components/TurnDots';
import { pinStrings } from '../theme/PinStrings';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { pendingErrorMessage } from '../yuyu/YuyuPendingText';
import { BackArrow } from '../components/BackStep';
import { Scrim } from '../components/Scrim';
import { ModelNameLine } from '../components/ComposerParts';

let botHubScreenSeq: number = 0;

@Component
export struct BotPage {
  private closed: boolean = false;
  @ObjectLink store: AppStore;
  @Prop @Watch('onHostChanged') hostId: string;
  @Prop @Watch('onInitialActionChanged') initialAction: '' | 'dispatch' | 'pausedCalls' | 'pause' | 'resume' = '';
  takeAction?: (hostId: string, botId: string, action: string) => boolean;
  private initialPanel: boolean = false;
  @Prop @Watch('onBotTargetChanged') botId: string;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop showBackButton: boolean = true;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;

  onBack: () => void = () => {};
  onOpenBot: (hostId: string, botId: string) => void = () => {};
  onOpenChat: (hostId: string, botId: string, chatId: string, draftQuote?: string) => void = () => {};
  onOpenPanel: (hostId: string, botId: string, tab: BotPanelTab) => void = () => {};
  onOpenSettings: (hostId: string, botId: string, tab: BotSettingsTab) => void = () => {};
  onOpenSession: (fullSessionId: string) => void = () => {};
  onOpenPlugin: (hostId: string, pluginId: string) => void = () => {};
  onBrowseMemoryPlugins: (hostId: string) => void = () => {};
  onOpenArtifactLink?: (rawUrl: string, hostId: string) => void;

  @State selectedSegment: BotPanelTab = 'tasks';
  @State searchQuery: string = '';
  @State memoryOverview: MemoryOverview | null = null;
  @State memoryEntries: MemoryEntry[] = [];
  @State space: BotSpaceList = emptyBotSpaceList('');
  @State spaceLoaded: boolean = false;
  @State private pendingTick: number = 0;
  @State pausedCallsOpen: boolean = false;
  @State quickDispatchOpen: boolean = false;
  @State archivedSheetOpen: boolean = false;
  @State inspectingRequest: BotRequest | null = null;
  @State renamingChat: BotChat | null = null;
  @State renameDraft: string = '';
  @State pinTarget: PinTarget | null = null;
  @State private botSpend: BotSpend | undefined = undefined;
  private screenId: string = '';
  private scroller: ListScroller = new ListScroller();
  private spendPoller: BotSpendPoller | undefined = undefined;
  private stopSpendConnection: () => void = (): void => {};
  private stopSpendForeground: () => void = (): void => {};
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });

  aboutToAppear(): void {
    botHubScreenSeq += 1;
    this.screenId = `bot-hub-${botHubScreenSeq}`;
    this.stopSpendConnection = subscribeBotSpendConnection(this.store, (id: string): void => {
      if (!this.closed && (id.length === 0 || id === this.hostId)) {
        this.spendPoller?.onConnectionChange();
      }
    });
    this.stopSpendForeground = subscribeBotSpendForeground(this.store, (foreground: boolean): void => {
      if (!this.closed) {
        this.spendPoller?.onForegroundChange(foreground);
      }
    });
    this.registerAndRefresh();
    this.openInitialAction();
  }

  onInitialActionChanged(): void {
    if (this.takeAction && this.initialAction) this.openInitialAction();
  }

  private openInitialAction(): void {
    const action = this.initialAction;
    this.initialAction = '';
    if (!action || this.closed || securityLock.snapshot().locked) return;
    if (this.takeAction && !this.takeAction(this.hostId, this.botId, action)) return;
    const bot = this.liveBot();
    const words = botStrings(this.lang());
    if (!bot || !this.hostOnline()) {
      this.store.showToast(words.botNotFoundBody);
      return;
    }
    if (action === 'dispatch') {
      if (bot.paused) this.store.showToast(words.botIsPaused);
      else {
        this.initialPanel = true;
        this.quickDispatchOpen = true;
      }
      return;
    }
    if (action === 'pausedCalls') {
      if (!bot.pausedCalls?.length) this.store.showToast(botV2Strings(this.lang()).noPausedCalls);
      else {
        this.initialPanel = true;
        this.pausedCallsOpen = true;
      }
      return;
    }
    const pause = action === 'pause';
    if (bot.paused === pause || this.isPauseBusy()) return;
    const host = this.hostId;
    const owner = this.store.workflowOwner();
    const account = accountSession.sessionGeneration;
    const generation = this.store.hostConnectionGeneration(host);
    const id = bot.id;
    const created = bot.createdAt;
    const current = (): boolean => !this.closed && this.hostId === host && this.botId === id &&
      owner === this.store.workflowOwner() && account === accountSession.sessionGeneration &&
      generation === this.store.hostConnectionGeneration(host) && this.hostOnline() &&
      this.liveBot()?.createdAt === created && this.liveBot()?.paused === !pause && !this.isPauseBusy();
    showAppAlert(this.getUIContext(), {
      title: pause ? words.pauseBot : words.resumeBot,
      message: bot.name,
      primaryButton: { value: words.cancel, action: (): void => {} },
      secondaryButton: {
        value: pause ? words.pause : words.resume,
        action: (): void => { void this.setPaused(pause, 'entry'); },
      },
    }, current, (): void => {});
  }

  private onHostChanged(): void {
    this.closeInitialPanel();
    this.syncSpendPolling();
  }

  closeInitialPanel(): void {
    if (!this.initialPanel) return;
    this.initialPanel = false;
    this.quickDispatchOpen = false;
    this.pausedCallsOpen = false;
  }

  aboutToDisappear(): void {
    this.closed = true;
    this.closeInitialPanel();
    this.stopSpendConnection();
    this.stopSpendConnection = (): void => {};
    this.stopSpendForeground();
    this.stopSpendForeground = (): void => {};
    this.spendPoller?.stop();
    this.spendPoller = undefined;
    this.pendingActions.dispose();
    if (this.screenId.length > 0) {
      this.store.botDisappear(this.hostId, this.screenId);
    }
  }

  private isCreatingChat(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('new_chat');
  }

  private isPauseBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('pause') ||
      this.store.isBotActionBusy(botPauseActionKey(this.hostId, this.botId));
  }

  private isActionBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('bot_chat_action');
  }

  private isSpinning(key: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(key);
  }

  private async setPaused(paused: boolean, source: string): Promise<void> {
    if (!this.hostOnline()) return;
    await this.pendingActions.run(
      `pause:${source}`,
      async (): Promise<void> => {
        await this.store.toggleBotPausedAction(this.hostId, this.botId, paused, this.lang());
      },
      {
        groupKey: 'pause',
        onError: (err: Error, timedOut: boolean): void => {
          this.store.showToast(pendingErrorMessage(err, timedOut, this.lang()), '', undefined, 'alert');
        },
      },
    );
  }

  onBotTargetChanged(): void {
    this.closeInitialPanel();
    this.searchQuery = '';
    this.archivedSheetOpen = false;
    this.inspectingRequest = null;
    this.renamingChat = null;
    this.registerAndRefresh();
  }

  private registerAndRefresh(): void {
    this.store.botAppear(this.hostId, this.screenId, this.botId);
    void this.store.refreshAgentOptions(this.hostId);
    void this.loadPreviewData();
    this.syncSpendPolling();
  }

  private syncSpendPolling(): void {
    if (this.closed) return;
    if (this.spendPoller === undefined) {
      const host: BotSpendPollHost = {
        isConnected: (id: string): boolean => this.store.isHostConnected(id),
        supportsSpend: (id: string): boolean => hostOffersBotSpend(this.store, id),
        inForeground: (): boolean => !this.closed && this.store.inForeground !== false,
        scopeKey: (_id: string): string => String(accountSession.sessionGeneration),
        daySpan: (nowMs: number): BotSpendDaySpan => todayBotSpendRange(nowMs),
        fetchSpend: (
          hostId: string,
          botId: string,
          from: number,
          to: number,
          onCancel: (cancel: () => void) => void,
          valid: () => boolean,
        ): Promise<BotSpend | undefined> =>
          this.store.fetchBotSpend(hostId, botId, from, to, onCancel, valid),
        onSpendChange: (spend: BotSpend | undefined): void => {
          if (!this.closed) this.botSpend = spend;
        },
      };
      this.spendPoller = new BotSpendPoller(host);
    }
    this.spendPoller.start(this.hostId, this.botId);
  }

  private spendLine(): string {
    return this.botSpend !== undefined ? formatBotSpendLine(this.botSpend, this.lang()) : '';
  }

  private spendMissingLine(): string {
    if (this.botSpend === undefined) return '';
    const targets = this.store.botTargetsByHost !== undefined ? this.store.botTargetsByHost[this.hostId] : undefined;
    const authorized = this.liveBot()?.authorizedHosts;
    return formatBotSpendMissingLine(this.botSpend, this.lang(), (raw: string): string | undefined =>
      resolveBotSpendHostName(raw, this.store.hosts, this.store.hostDetailsByHost, targets, authorized));
  }

  private async loadPreviewData(): Promise<void> {
    if (!this.hostOnline()) return;
    try {
      this.memoryOverview = await this.store.memoryOverview(this.hostId);
    } catch { /* ignore on older hosts */ }
    const botStatus = resolveMemoryLayerStatus(this.memoryOverview, 'bot');
    if (isMemoryLayerDegraded(botStatus)) {
      this.memoryEntries = [];
    } else if (isMemoryLayerExternal(botStatus)) {
      try {
        const page = await this.store.queryMemory(this.hostId, botMemoryScope(this.botId), undefined, 0, 5);
        this.memoryEntries = page.items;
      } catch { /* ignore */ }
    } else {
      try {
        const mem = await this.store.listMemory(this.hostId, botMemoryScope(this.botId));
        this.memoryEntries = mem.slice().sort((a: MemoryEntry, b: MemoryEntry): number => b.updatedAt - a.updatedAt);
      } catch { /* ignore */ }
    }
    try {
      await this.store.botMemoryProposals(this.hostId, this.botId);
    } catch { /* ignore */ }
    try {
      this.space = await this.store.botSpaceList(this.hostId, this.botId);
      this.spaceLoaded = true;
    } catch { /* ignore */ }
  }

  private lang(): AppLanguage {
    return this.strings.language;
  }

  private liveBot(): BotView | undefined {
    return this.store.botById(this.hostId, this.botId);
  }

  private hostName(): string {
    return this.store.hostById(this.hostId)?.name ?? this.hostId;
  }

  private hostOnline(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private glassBorder(): string {
    return this.isDark ? '#30FFFFFF' : this.palette.line;
  }

  private glassShadow(): ShadowOptions {
    return { radius: 8, color: this.isDark ? '#38000000' : '#14000000', offsetY: 2 };
  }

  private proposals(): BotMemoryProposal[] {
    return this.store.botMemoryProposalsFor(this.hostId, this.botId);
  }

  private waitingTaskCount(): number {
    const bot = this.liveBot();
    if (bot === undefined) return 0;
    return this.store.botPageWaitingCount(bot);
  }

  private hasSettingsAttention(): boolean {
    if (this.proposals().length > 0) return true;
    return (this.liveBot()?.grantAsks?.length ?? 0) > 0;
  }

  private sessionForChat(chat: BotChat): SessionSummary | undefined {
    if (chat.sessionId === undefined || chat.sessionId.length === 0) return undefined;
    return this.store.findSession(`${this.hostId}/${chat.sessionId}`);
  }

  private channelTitleFor(channelKey: string): string {
    const ch = this.store.botChannels.find((c: BotChannelView): boolean =>
      c.hostId === this.hostId && c.channelKey === channelKey);
    return ch !== undefined ? botChannelTitle(ch, this.lang()) : channelKey;
  }

  private chatMatchesQuery(bot: BotView, chat: BotChat): boolean {
    const q = this.searchQuery.trim().toLowerCase();
    if (q.length === 0) return true;
    const session = this.sessionForChat(chat);
    const title = botChatDisplayTitle(chat, session?.title, this.lang()).toLowerCase();
    if (title.includes(q)) return true;
    if (chat.channel !== undefined) {
      if (this.channelTitleFor(chat.channel.channelKey).toLowerCase().includes(q)) return true;
      if ((chat.channel.chatTitle ?? '').toLowerCase().includes(q)) return true;
    }
    if ((session?.description ?? '').toLowerCase().includes(q)) return true;
    return false;
  }

  private activeChats(bot: BotView | undefined): BotChat[] {
    if (!bot) return [];
    return allBotChats(bot).filter((c: BotChat): boolean => !c.archived);
  }

  private defaultChatItem(bot: BotView | undefined): BotChat | undefined {
    if (!bot) return undefined;
    const def = defaultBotChat(bot);
    if (def === undefined) return undefined;
    return this.chatMatchesQuery(bot, def) ? def : undefined;
  }

  private yourChats(bot: BotView | undefined): BotChat[] {
    if (!bot) return [];
    const defId = defaultBotChat(bot)?.id ?? '';
    const chats = this.activeChats(bot)
      .filter((c: BotChat): boolean => c.id !== defId && c.kind !== 'channel' && this.chatMatchesQuery(bot, c))
      .sort((a: BotChat, b: BotChat): number => this.chatTimestamp(b) - this.chatTimestamp(a));
    return prioritizeBotChats(chats, (chat: BotChat): SessionSummary | undefined => this.sessionForChat(chat));
  }

  private channelChats(bot: BotView | undefined): BotChat[] {
    if (!bot) return [];
    const chats = this.activeChats(bot)
      .filter((c: BotChat): boolean => c.kind === 'channel' && this.chatMatchesQuery(bot, c))
      .sort((a: BotChat, b: BotChat): number => this.chatTimestamp(b) - this.chatTimestamp(a));
    return prioritizeBotChats(chats, (chat: BotChat): SessionSummary | undefined => this.sessionForChat(chat));
  }

  private archivedChatsCount(bot: BotView | undefined): number {
    return bot ? archivedChatCount(bot) : 0;
  }

  private chatTimestamp(chat: BotChat): number {
    const sess = this.sessionForChat(chat);
    if (sess !== undefined && sess.updatedAt > 0) return sess.updatedAt;
    return chat.updatedAt > 0 ? chat.updatedAt : chat.createdAt;
  }

  private groupSyncFailed(): boolean {
    if (!this.hostOnline() || this.store.hasCurrentBotList(this.hostId)) return false;
    const status = this.store.homeListReads[this.hostId + '/bots'];
    return status === 'failed' || status === 'unsupported';
  }

  private groupPermissionLabel(chat: BotChat): string {
    if (this.hostOnline() && !this.store.hasCurrentBotList(this.hostId)) {
      return yuyuUiCopy(this.lang()).botPermissionSync;
    }
    const bot = this.liveBot();
    const current = bot?.chats?.find((item: BotChat): boolean => item.id === chat.id);
    if (!bot || !current || !isBotChatOutsideGroup(current)) return '';
    return grantLevelShort(botChatCeiling(bot, current), this.lang());
  }

  private chatSubtitle(bot: BotView, chat: BotChat): string {
    const s = botV2Strings(this.lang());
    const sess = this.sessionForChat(chat);
    if (sess !== undefined) {
      if (sess.phase === 'needs_you' || sess.pendingRequestCount > 0) {
        return s.waitingForYourApproval;
      }
      if (sess.phase === 'running') {
        return s.workingEllipsis;
      }
      if (sess.phase === 'background') {
        return waitingOnBackgroundText(this.lang());
      }
      const preview: string = (sess.description ?? '').trim();
      if (preview.length > 0) return preview;
    }
    if (isBotDefaultChat(bot, chat)) {
      return bot.handle.length > 0
        ? s.defaultChatHandleSubtitle.replace('{handle}', bot.handle)
        : s.defaultChatSubtitle;
    }
    if (chat.kind === 'channel' && chat.channel !== undefined) {
      const tag = chat.channel.direct === true ? 'DM' : (this.lang() === 'zh-CN' ? '群聊' : 'Group');
      return `${this.channelTitleFor(chat.channel.channelKey)} · ${tag}`;
    }
    if (chat.sessionId === undefined || chat.sessionId.length === 0) {
      return s.noMessagesYet;
    }
    return s.readyLabel;
  }

  private chatNeedsAttention(chat: BotChat): boolean {
    const sess = this.sessionForChat(chat);
    if (sess === undefined) return false;
    return sess.phase === 'needs_you' || sess.pendingRequestCount > 0;
  }

  private chatIsRunning(chat: BotChat): boolean {
    const sess = this.sessionForChat(chat);
    return sess !== undefined && sess.phase === 'running';
  }

  private chatIsUnread(chat: BotChat): boolean {
    const sess = this.sessionForChat(chat);
    return sess !== undefined && sess.unread;
  }

  private async startNewChat(source: string = 'bar'): Promise<void> {
    if (!this.hostOnline()) return;
    await this.pendingActions.run(
      `new_chat:${source}`,
      async (): Promise<void> => {
        const res = await this.store.newBotChat(this.hostId, this.botId);
        this.onOpenChat(this.hostId, this.botId, res.chatId);
      },
      {
        groupKey: 'new_chat',
        onError: (err: Error, timedOut: boolean): void => {
          this.store.showToast(pendingErrorMessage(err, timedOut, this.lang()), '', undefined, 'alert');
        },
      },
    );
  }

  private async archiveChat(bot: BotView, chat: BotChat): Promise<void> {
    if (!this.hostOnline()) return;
    const hostId = this.hostId;
    const wasDefault = isBotDefaultChat(bot, chat);
    const title = botChatDisplayTitle(chat, this.sessionForChat(chat)?.title, this.lang());
    await this.pendingActions.run(
      `archive:${chat.id}`,
      async (): Promise<void> => {
        const updated = await this.store.archiveBotChat(hostId, bot.id, chat.id);
        const s = botV2Strings(this.lang());
        const nextDefault = defaultBotChat(updated);
        const msg = (wasDefault && nextDefault !== undefined && nextDefault.id !== chat.id)
          ? s.archivedDefaultToast
              .replace('{title}', title)
              .replace('{next}', botChatDisplayTitle(nextDefault, this.sessionForChat(nextDefault)?.title, this.lang()))
          : s.archivedToast.replace('{title}', title);
        this.store.showToast(msg, s.undo, (): void => {
          void this.store.restoreBotChatAction(hostId, bot.id, chat.id, this.lang());
        }, 'archive');
      },
      {
        groupKey: 'bot_chat_action',
        onError: (err: Error, timedOut: boolean): void => {
          this.store.showToast(pendingErrorMessage(err, timedOut, this.lang()), '', undefined, 'alert');
        },
      },
    );
  }

  private async restoreChat(chat: BotChat): Promise<void> {
    if (!this.hostOnline()) return;
    await this.pendingActions.run(
      `restore:${chat.id}`,
      async (): Promise<void> => {
        await this.store.restoreBotChatAction(this.hostId, this.botId, chat.id, this.lang());
      },
      {
        groupKey: 'bot_chat_action',
        onError: (err: Error, timedOut: boolean): void => {
          this.store.showToast(pendingErrorMessage(err, timedOut, this.lang()), '', undefined, 'alert');
        },
      },
    );
  }

  private async setAsDefault(bot: BotView, chat: BotChat): Promise<void> {
    if (!this.hostOnline()) return;
    const title = botChatDisplayTitle(chat, this.sessionForChat(chat)?.title, this.lang());
    await this.pendingActions.run(
      `default:${chat.id}`,
      async (): Promise<void> => {
        await this.store.setBotDefaultChat(this.hostId, this.botId, chat.id);
        this.store.showToast(botV2Strings(this.lang()).nowDefaultChatToast.replace('{title}', title), '', undefined, 'star-filled');
      },
      {
        groupKey: 'bot_chat_action',
        onError: (err: Error, timedOut: boolean): void => {
          this.store.showToast(pendingErrorMessage(err, timedOut, this.lang()), '', undefined, 'alert');
        },
      },
    );
  }

  private confirmDeleteChat(bot: BotView, chat: BotChat): void {
    const s = botV2Strings(this.lang());
    const title = botChatDisplayTitle(chat, this.sessionForChat(chat)?.title, this.lang());
    const hostId = this.hostId;
    const botId = bot.id;
    const chatId = chat.id;
    const find = (current: BotView): BotChat | undefined => allBotChats(current).find((item: BotChat): boolean => item.id === chatId);
    showAppAlert(this.getUIContext(), {
      title: s.deleteChatTitle.replace('{title}', title),
      message: s.deleteChatBody.replace('{name}', bot.name),
      primaryButton: { value: s.cancel, action: (): void => {} },
      secondaryButton: {
        value: s.deletePermanently,
        fontColor: this.palette.dangerStrong,
        action: (): void => { void this.performDeleteChat(hostId, bot, chat); },
      },
    }, (): boolean => !this.closed && this.hostId === hostId && this.botId === botId &&
      this.liveBot() !== undefined && find(this.liveBot()!) !== undefined,
      (): void => {
        const current = this.liveBot();
        if (current === undefined) return;
        const next = find(current);
        if (next !== undefined) this.confirmDeleteChat(current, next);
      });
  }

  private async performDeleteChat(hostId: string, bot: BotView, chat: BotChat): Promise<void> {
    if (!this.hostOnline()) return;
    const wasDefault = isBotDefaultChat(bot, chat);
    const title = botChatDisplayTitle(chat, this.sessionForChat(chat)?.title, this.lang());
    await this.pendingActions.run(
      `delete:${chat.id}`,
      async (): Promise<void> => {
        const updated = await this.store.deleteBotChat(hostId, bot.id, chat.id);
        const s = botV2Strings(this.lang());
        const nextDefault = defaultBotChat(updated);
        const msg = (wasDefault && nextDefault !== undefined && nextDefault.id !== chat.id)
          ? s.deletedDefaultToast
              .replace('{title}', title)
              .replace('{next}', botChatDisplayTitle(nextDefault, this.sessionForChat(nextDefault)?.title, this.lang()))
          : s.deletedToast.replace('{title}', title);
        this.store.showToast(msg, '', undefined, 'trash');
      },
      {
        groupKey: 'bot_chat_action',
        onError: (err: Error, timedOut: boolean): void => {
          this.store.showToast(pendingErrorMessage(err, timedOut, this.lang()), '', undefined, 'alert');
        },
      },
    );
  }

  private async submitRename(): Promise<void> {
    const chat = this.renamingChat;
    const trimmed = this.renameDraft.trim();
    if (chat === null || trimmed.length === 0 || !this.hostOnline()) return;
    await this.pendingActions.run(
      'chat:rename',
      async (): Promise<void> => {
        await this.store.renameBotChat(this.hostId, this.botId, chat.id, trimmed);
        this.renamingChat = null;
      },
      {
        groupKey: 'bot_chat_action',
        onError: (err: Error, timedOut: boolean): void => {
          this.store.showToast(pendingErrorMessage(err, timedOut, this.lang()), '', undefined, 'alert');
        },
      },
    );
  }

  private botPinMenuModel(): PinMenuModel {
    return buildPinMenuModel({
      kind: 'bot',
      currentScope: this.store.effectiveBotPinScope(this.hostId, this.botId),
      showComputerPlace: this.store.showsComputerPinPlace(),
      supportsSidebarPins: this.store.hostSupportsSidebarPins(this.hostId),
      hostName: this.hostName(),
      pinnable: true,
    });
  }

  private botPinMenuOpensPlaces(): boolean {
    const m = this.botPinMenuModel();
    return !m.singlePlace || (!m.showUnpin && m.options.length === 1 && m.options[0].disabled);
  }

  private triggerBotPin(): void {
    const b = this.liveBot();
    if (b === undefined) return;
    const target: PinTarget = {
      kind: 'bot',
      hostId: this.hostId,
      hostName: this.hostName(),
      title: b.name,
      botId: b.id,
      currentScope: this.store.effectiveBotPinScope(this.hostId, b.id),
      outOfView: true,
    };
    const model = this.botPinMenuModel();
    if (model.singlePlace && (model.showUnpin || !model.options[0].disabled)) {
      void executePinChoice(
        this.store,
        target,
        model.showUnpin ? null : 'sidebar',
        this.lang(),
        this.getUIContext(),
      );
      return;
    }
    this.pinTarget = target;
  }

  @Builder
  private MoreMenu() {
    Menu() {
      MenuItem({ content: botV2Strings(this.lang()).newChat })
        .enabled(this.hostOnline() && this.liveBot()?.paused !== true)
        .onClick((): void => { void this.startNewChat(); });
      MenuItem({ content: `${botStrings(this.lang()).quickDispatch}…` })
        .enabled(this.hostOnline() && this.liveBot()?.paused !== true)
        .onClick((): void => { this.quickDispatchOpen = true; });
      if (this.liveBot() !== undefined) {
        if (this.botPinMenuOpensPlaces()) {
          MenuItem({ content: pinStrings(this.lang()).pinAction, labelInfo: '›' })
            .onClick((): void => this.triggerBotPin());
        } else {
          MenuItem({
            content: this.botPinMenuModel().showUnpin
              ? pinStrings(this.lang()).unpinAction
              : pinStrings(this.lang()).pinAction,
          })
            .onClick((): void => this.triggerBotPin());
        }
      }
      MenuItemGroup() {
        MenuItem({
          content: this.liveBot()?.paused === true
            ? botV2Strings(this.lang()).resumeNamedBot.replace('{name}', this.currentBotName())
            : botV2Strings(this.lang()).pauseNamedBot.replace('{name}', this.liveBot()?.name ?? ''),
        })
          .enabled(this.hostOnline() && !this.isPauseBusy())
          .onClick((): void => {
            const b = this.liveBot();
            if (b !== undefined) void this.setPaused(!b.paused, 'menu');
          });
      }
    }
  }

  @Builder
  private ChatContextMenu(bot: BotView, chat: BotChat) {
    Menu() {
      if (!chat.archived) {
        MenuItem({ content: botV2Strings(this.lang()).rename })
          .enabled(this.hostOnline())
          .onClick((): void => {
            this.renameDraft = botChatDisplayTitle(chat, this.sessionForChat(chat)?.title, this.lang());
            this.renamingChat = chat;
          });
        if (!isBotDefaultChat(bot, chat) && (chat.kind === 'user' || chat.kind === 'main')) {
          MenuItem({ content: botV2Strings(this.lang()).setAsDefaultChat })
            .enabled(this.hostOnline())
            .onClick((): void => { void this.setAsDefault(bot, chat); });
        }
        MenuItem({
          content: (chat.sessionId === undefined || chat.sessionId.length === 0)
            ? botV2Strings(this.lang()).closeEmptyChat
            : botV2Strings(this.lang()).archiveChat,
        })
          .enabled(this.hostOnline())
          .onClick((): void => { void this.archiveChat(bot, chat); });
      } else {
        MenuItem({ content: botV2Strings(this.lang()).restoreChat })
          .enabled(this.hostOnline())
          .onClick((): void => { void this.restoreChat(chat); });
      }
      MenuItem({ content: botV2Strings(this.lang()).deleteChatMenu })
        .enabled(this.hostOnline())
        .onClick((): void => this.confirmDeleteChat(bot, chat));
    }
  }

  @Builder
  private ChatSwipeActions(bot: BotView, chat: BotChat) {
    Row({ space: 6 }) {
      Button(
        (chat.sessionId === undefined || chat.sessionId.length === 0)
          ? botV2Strings(this.lang()).close
          : botV2Strings(this.lang()).archiveChat,
        { type: ButtonType.Normal },
      )
        .fontSize(scaledFont(13, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor('#FFFFFF')
        .backgroundColor(this.palette.ink3)
        .borderRadius(12)
        .height('100%')
        .padding({ left: 12, right: 12 })
        .enabled(this.hostOnline() && !this.isActionBusy())
        .onClick((): void => { void this.archiveChat(bot, chat); });
    }
    .padding({ left: 8 })
    .height('100%');
  }

  @Builder
  private SectionTitle(label: string) {
    Text(label)
      .fontSize(scaledFont(12, this.store.textSizeIndex))
      .fontWeight(FontWeight.Medium)
      .fontColor(this.palette.ink3)
      .padding({ left: 4, top: 8, bottom: 2 })
      .width('100%');
  }

  @Builder
  private ChatRow(bot: BotView, chat: BotChat) {
    Row({ space: 10 }) {
      Stack({ alignContent: Alignment.Center }) {
        if (this.chatIsRunning(chat)) {
          TurnDots({
            phase: 'chase',
            color: this.palette.fox,
            dotGridSize: 14,
            reduceMotion: this.store.reduceMotion,
          });
        } else if (this.chatNeedsAttention(chat)) {
          Column().width(9).height(9).borderRadius(4.5).backgroundColor(this.palette.attDot);
        } else if (chat.kind === 'channel') {
          YuyuIcon({
            icon: chat.channel?.direct === true ? 'user' : 'users',
            iconSize: 15,
            tint: this.palette.ink2,
          });
        } else if (isBotDefaultChat(bot, chat)) {
          YuyuIcon({ icon: 'star-filled', iconSize: 14, tint: this.palette.control });
        } else {
          YuyuIcon({ icon: 'chat', iconSize: 15, tint: this.palette.ink3 });
        }
      }
      .width(28)
      .height(28)
      .borderRadius(9)
      .backgroundColor(this.chatNeedsAttention(chat) ? this.palette.attTint : this.palette.subtle);

      Column({ space: 3 }) {
        Row({ space: 6 }) {
          if (chat.kind === 'channel' && chat.channel !== undefined) {
            BotSourceBadge({
              kind: 'channel',
              label: this.channelTitleFor(chat.channel.channelKey),
              compact: true,
              palette: this.palette,
              lang: this.lang(),
              isDark: this.isDark,
              textSizeIndex: this.store.textSizeIndex,
            });
          }
          Text(botChatDisplayTitle(chat, this.sessionForChat(chat)?.title, this.lang()))
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontWeight(this.chatIsUnread(chat) ? FontWeight.Bold : FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
          if (this.chatTimestamp(chat) > 0) {
            Text(shortRowTimeText(this.chatTimestamp(chat), this.lang()))
              .fontSize(scaledFont(11.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        Row({ space: 6 }) {
          if (chat.kind === 'channel' && chat.channel !== undefined) {
            BotMiniTag({
              text: chat.channel.direct === true ? 'DM' : (this.lang() === 'zh-CN' ? '群聊' : 'Group'),
              palette: this.palette,
              textSizeIndex: this.store.textSizeIndex,
            });
            if (isBotChatOutsideGroup(chat)) {
              BotMiniTag({
                text: this.groupPermissionLabel(chat),
                palette: this.palette,
                textSizeIndex: this.store.textSizeIndex,
              });
            }
          }
          Text(this.chatSubtitle(bot, chat))
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.chatNeedsAttention(chat) ? this.palette.att : this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
          if (this.chatIsUnread(chat)) {
            Column().width(7).height(7).borderRadius(3.5).backgroundColor(this.palette.control);
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);

      YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 11, bottom: 11 })
    .backgroundColor(this.palette.card)
    .borderRadius(14)
    .border({
      width: this.chatNeedsAttention(chat) ? 1 : 0.5,
      color: this.chatNeedsAttention(chat) ? this.palette.attRing : this.palette.line,
    })
    .alignItems(VerticalAlign.Center)
    .onClick((): void => this.onOpenChat(this.hostId, bot.id, chat.id))
    .bindContextMenu(this.ChatContextMenu(bot, chat), ResponseType.LongPress);
  }

  private currentActiveCount(): number {
    const bot = this.liveBot();
    return bot ? this.store.botPageActiveCount(bot) : 0;
  }

  private chatCount(): number {
    const bot = this.liveBot();
    return bot ? botTotalChatCount(bot) : 0;
  }

  @Builder
  private LiveChatRow(bot: BotView | undefined, chat: BotChat | undefined) {
    if (bot && chat) {
      this.ChatRow(bot, chat);
    }
  }

  @Builder
  private LiveChatActions(bot: BotView | undefined, chat: BotChat | undefined) {
    if (bot && chat) {
      this.ChatSwipeActions(bot, chat);
    }
  }

  private currentBotPaused(): boolean {
    return this.liveBot()?.paused === true;
  }

  private currentBotName(): string {
    return this.liveBot()?.name ?? '';
  }

  private currentBotModelWords(): ModelWords {
    const bot = this.liveBot();
    return bot !== undefined ? botModelWords(bot, this.store, this.hostId) : modelNameOnly('');
  }

  @Builder
  private BottomGlassBar() {
    Column() {
      if (!this.hostOnline()) {
        Row({ space: 9 }) {
          YuyuIcon({ icon: 'wifi-off', iconSize: 15, tint: this.palette.warning });
          Text(botV2Strings(this.lang()).offlineBottomBarText.replace('{host}', this.hostName()))
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .maxLines(2)
            .layoutWeight(1);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 11, bottom: 11 })
        .alignItems(VerticalAlign.Center)
        .borderRadius(22)
        .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
          policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
          colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
          inactiveColor: this.palette.tray,
        })
        .border({ width: 0.5, color: this.glassBorder() })
        .shadow({ radius: 16, color: this.isDark ? '#44000000' : '#1A000000', offsetY: 5 });
      } else if (this.currentBotPaused()) {
        Row({ space: 10 }) {
          YuyuIcon({ icon: 'pause', iconSize: 15, tint: this.palette.warning });
          Text(botV2Strings(this.lang()).pausedBottomBarText.replace('{name}', this.currentBotName()))
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .maxLines(2)
            .layoutWeight(1);
          Row({ space: 5 }) {
            if (this.isSpinning('pause:bar')) {
              TurnDots({
                phase: 'chase',
                color: this.palette.primaryInk,
                dotGridSize: 12,
                reduceMotion: this.store.reduceMotion,
              });
            }
            Text(botStrings(this.lang()).resume)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.primaryInk);
          }
          .padding({ left: 11, right: 11, top: 6, bottom: 6 })
          .backgroundColor(this.palette.primaryBg)
          .borderRadius(999)
          .opacity(!this.isPauseBusy() ? 1 : 0.6)
          .onClick((): void => {
            if (!this.isPauseBusy()) void this.setPaused(false, 'bar');
          });
        }
        .width('100%')
        .padding({ left: 14, right: 12, top: 10, bottom: 10 })
        .alignItems(VerticalAlign.Center)
        .borderRadius(22)
        .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
          policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
          colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
          inactiveColor: this.palette.tray,
        })
        .border({ width: 0.5, color: this.glassBorder() })
        .shadow({ radius: 16, color: this.isDark ? '#44000000' : '#1A000000', offsetY: 5 });
      } else {
        Row({ space: 10 }) {
          Stack({ alignContent: Alignment.Center }) {
            if (this.isSpinning('new_chat:bar')) {
              TurnDots({
                phase: 'chase',
                color: this.palette.primaryInk,
                dotGridSize: 13,
                reduceMotion: this.store.reduceMotion,
              });
            } else {
              YuyuIcon({ icon: 'plus', iconSize: 16, tint: this.palette.primaryInk });
            }
          }
          .width(30)
          .height(30)
          .borderRadius(15)
          .backgroundColor(this.palette.primaryBg);

          Text(botV2Strings(this.lang()).newChatWith.replace('{name}', this.currentBotName()))
            .fontSize(scaledFont(14.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);

          ModelNameLine({
            words: this.currentBotModelWords(),
            textSize: scaledFont(12, this.store.textSizeIndex),
            nameColor: this.palette.ink2,
            originColor: this.palette.ink3,
          })
            .constraintSize({ maxWidth: 112 })
            .padding({ left: 8, right: 8, top: 4, bottom: 4 })
            .borderRadius(999)
            .backgroundColor(this.palette.subtle);
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 10, bottom: 10 })
        .alignItems(VerticalAlign.Center)
        .borderRadius(22)
        .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
          policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
          colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
          inactiveColor: this.palette.tray,
        })
        .border({ width: 0.5, color: this.glassBorder() })
        .shadow({ radius: 16, color: this.isDark ? '#44000000' : '#1A000000', offsetY: 5 })
        .opacity(!this.isCreatingChat() ? 1 : 0.6)
        .onClick((): void => { void this.startNewChat('bar'); });
      }
    }
    .width('100%')
    .padding({ left: 14, right: 14, bottom: 16 + this.bottomInset });
  }

  @Builder
  private RenameModal() {
    if (this.renamingChat !== null) {
      Stack({ alignContent: Alignment.Center }) {
        Scrim({ tint: '#55000000', onBack: (): void => { this.renamingChat = null; } });

        Column({ space: 12 }) {
          Text(botV2Strings(this.lang()).renameChat)
            .fontSize(scaledFont(16.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .width('100%');

          TextInput({
            text: this.renameDraft,
            placeholder: botV2Strings(this.lang()).chatTitlePlaceholder,
          })
            .placeholderColor(this.palette.faint)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle)
            .borderRadius(12)
            .height(42)
            .width('100%')
            .onChange((val: string): void => { this.renameDraft = val; });

          Row({ space: 10 }) {
            Button(botV2Strings(this.lang()).cancel, { type: ButtonType.Normal })
              .layoutWeight(1)
              .height(40)
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .backgroundColor(this.palette.subtle)
              .borderRadius(12)
              .onClick((): void => { this.renamingChat = null; });

            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                if (this.isSpinning('chat:rename')) {
                  TurnDots({
                    phase: 'chase',
                    color: this.palette.primaryInk,
                    dotGridSize: 13,
                    reduceMotion: this.store.reduceMotion,
                  });
                }
                Text(botV2Strings(this.lang()).save)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk);
              }
            }
              .layoutWeight(1)
              .height(40)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(12)
              .enabled(this.renameDraft.trim().length > 0 && !this.isActionBusy())
              .onClick((): void => { void this.submitRename(); });
          }
          .width('100%');
        }
        .width('86%')
        .padding(18)
        .backgroundColor(this.palette.card)
        .borderRadius(20)
        .border({ width: 0.5, color: this.palette.line })
        .shadow({ radius: 24, color: '#44000000', offsetY: 6 });
      }
      .width('100%')
      .height('100%');
    }
  }

  @Builder
  private QuickDispatchSheetBuilder() {
    if (this.liveBot() !== undefined) {
      this.ShowBotQuickDispatchSheet(this.liveBot());
    }
  }

  // A required child prop can update before the enclosing branch unmounts.
  // Keep its initial value only for that teardown, never for actions.
  @Builder
  private ShowBotQuickDispatchSheet(initial: BotView | undefined) {
    if (initial !== undefined) {
      BotQuickDispatchSheet({
        store: this.store,
        hostId: this.hostId,
        bot: this.liveBot() ?? initial,
        palette: this.palette,
        lang: this.lang(),
        isDark: this.isDark,
        onClose: (): void => { this.quickDispatchOpen = false; },
        onManageAccess: (): void => {
          this.quickDispatchOpen = false;
          this.onOpenSettings(this.hostId, this.botId, 'access');
        },
        onDispatched: (req: BotRequest): void => {
          const place = req.projectName.length > 0 ? req.projectName : req.targetHostName;
          const msg = req.status === 'queued'
            ? (this.lang() === 'zh-CN' ? `已排队：${place}` : `Queued for ${place}`)
            : (this.lang() === 'zh-CN' ? `已派发到 ${place}` : `Dispatched to ${place}`);
          this.store.showToast(msg, '', undefined, 'bolt');
        },
      });
    }
  }

  @Builder
  private ShowBotAVProfileHeader(initial: BotView | undefined) {
    if (initial !== undefined) {
      BotAVProfileHeader({
        store: this.store,
        hostId: this.hostId,
        bot: this.liveBot() ?? initial,
        compact: false,
        palette: this.palette,
        lang: this.lang(),
        isDark: this.isDark,
        spendText: this.spendLine(),
        spendMissingText: this.spendMissingLine(),
      });
    }
  }

  @Builder
  private ShowBotAVSegmentPreview(initial: BotView | undefined) {
    if (initial !== undefined) {
      BotAVSegmentPreview({
        store: this.store,
        hostId: this.hostId,
        bot: this.liveBot() ?? initial,
        selected: this.selectedSegment,
        memoryOverview: this.memoryOverview,
        memoryEntries: this.memoryEntries,
        space: this.space,
        spaceLoaded: this.spaceLoaded,
        palette: this.palette,
        lang: this.lang(),
        isDark: this.isDark,
        onOpenAll: (tab: BotPanelTab): void => this.onOpenPanel(this.hostId, this.botId, tab),
        onOpenSession: (fid: string): void => this.onOpenSession(fid),
        onOpenBot: (hId: string, bId: string): void => this.onOpenBot(hId, bId),
        onOpenChat: (hId: string, bId: string, cId: string): void => this.onOpenChat(hId, bId, cId),
        onInspectRequest: (req: BotRequest): void => { this.inspectingRequest = req; },
        onOpenPausedCalls: (): void => { this.pausedCallsOpen = true; },
        onOpenMemoryEntry: (): void => this.onOpenPanel(this.hostId, this.botId, 'memory'),
        onAddMemory: (): void => this.onOpenPanel(this.hostId, this.botId, 'memory'),
        onOpenFile: (): void => this.onOpenPanel(this.hostId, this.botId, 'space'),
        onReloadMemory: (): void => { void this.loadPreviewData(); },
        onOpenPlugin: (hId: string, pId: string): void => this.onOpenPlugin(hId, pId),
        onBrowseMemoryPlugins: (hId: string): void => this.onBrowseMemoryPlugins(hId),
      });
    }
  }

  @Builder
  private ShowBotPausedCallsSheet(initial: BotView | undefined) {
    if (initial !== undefined) {
      BotPausedCallsSheet({
        bot: this.liveBot() ?? initial,
        palette: this.palette,
        lang: this.lang(),
        textSizeIndex: this.store.textSizeIndex,
        onDismiss: (): void => { this.pausedCallsOpen = false; },
      });
    }
  }

  @Builder
  private ShowBotArchivedChatsView(initial: BotView | undefined) {
    if (initial !== undefined) {
      BotArchivedChatsView({
        store: this.store,
        hostId: this.hostId,
        bot: this.liveBot() ?? initial,
        palette: this.palette,
        lang: this.lang(),
        isDark: this.isDark,
        onDismiss: (): void => { this.archivedSheetOpen = false; },
        onOpenChat: (chatId: string): void => this.onOpenChat(this.hostId, this.botId, chatId),
        onRestoreChat: (chat: BotChat): Promise<void> => this.restoreChat(chat),
        onDeleteChat: (chat: BotChat): void => {
          const current = this.liveBot();
          if (current) this.confirmDeleteChat(current, chat);
        },
      });
    }
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column({ space: 0 }) {
        // Top Bar
        Row({ space: 8 }) {
          if (this.showBackButton) {
            Stack({ alignContent: Alignment.Center }) {
              Column()
                .width(38)
                .height(38)
                .borderRadius(19)
                .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
                  policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
                  colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
                  inactiveColor: this.palette.card,
                });
              BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.onBack() });
            }
            .width(38)
            .height(38)
            .borderRadius(19)
            .border({ width: 0.5, color: this.glassBorder() })
            .shadow(this.glassShadow())
            .responseRegion({ x: -5, y: -5, width: 48, height: 48 })
            .accessibilityGroup(true)
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(this.strings.back)
            .onClick((): void => this.onBack());
          }

          Blank();

          if (this.liveBot() !== undefined) {
            // Trailing Settings gear + simplified ... menu
            Stack({ alignContent: Alignment.TopEnd }) {
              Stack({ alignContent: Alignment.Center }) {
                Column()
                  .width(36)
                  .height(36)
                  .borderRadius(18)
                  .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
                    policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
                    colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
                    inactiveColor: this.palette.card,
                  });
                YuyuIcon({ icon: 'settings', iconSize: 17, tint: this.palette.ink });
              }
              .width(36)
              .height(36)
              .borderRadius(18)
              .border({ width: 0.5, color: this.glassBorder() })
              .shadow(this.glassShadow());

              if (this.hasSettingsAttention()) {
                Column()
                  .width(8)
                  .height(8)
                  .borderRadius(4)
                  .backgroundColor(this.palette.attDot)
                  .border({ width: 1.5, color: this.palette.desk })
                  .margin({ top: 1, right: 1 });
              }
            }
            .width(36)
            .height(36)
            .onClick((): void => this.onOpenSettings(this.hostId, this.botId, 'brain'));

            Stack({ alignContent: Alignment.Center }) {
              Column()
                .width(36)
                .height(36)
                .borderRadius(18)
                .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
                  policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
                  colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
                  inactiveColor: this.palette.card,
                });
              YuyuIcon({ icon: 'more', iconSize: 17, tint: this.palette.ink })
                .accessibilityLevel('no-hide-descendants');
            }
            .width(36)
            .height(36)
            .borderRadius(18)
            .border({ width: 0.5, color: this.glassBorder() })
            .shadow(this.glassShadow())
            .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(this.strings.ovMore)
            .bindMenu(this.MoreMenu);
          }
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: Math.max(10, this.topInset + 6), bottom: 0 })
        .alignItems(VerticalAlign.Center);

        if (this.liveBot() === undefined) {
          Column({ space: 8 }) {
            YuyuIcon({ icon: 'bot', iconSize: 36, tint: this.palette.ink3 });
            Text(botStrings(this.lang()).botNotFound)
              .fontSize(scaledFont(17, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            Text(botStrings(this.lang()).botNotFoundBody)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .textAlign(TextAlign.Center);
          }
          .layoutWeight(1)
          .width('100%')
          .justifyContent(FlexAlign.Center)
          .padding(24);
        } else {
          List({ space: 10, scroller: this.scroller }) {
            // Desktop-style Bot Profile Header
            ListItem() {
              this.ShowBotAVProfileHeader(this.liveBot());
            }

            // Offline banner
            if (!this.hostOnline()) {
              ListItem() {
                Row({ space: 9 }) {
                  YuyuIcon({ icon: 'wifi-off', iconSize: 16, tint: this.palette.warning });
                  Column({ space: 2 }) {
                    Text(botV2Strings(this.lang()).hostOfflineTitle.replace('{host}', this.hostName()))
                      .fontSize(scaledFont(13, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.warning);
                    Text(botV2Strings(this.lang()).hostOfflineBody)
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(this.palette.ink2);
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start);
                }
                .width('100%')
                .padding(12)
                .backgroundColor(this.palette.warningTint)
                .borderRadius(14);
              }
            }

            // Paused banner (with active jobs note & turned away calls)
            if (this.liveBot()?.paused) {
              ListItem() {
                Row({ space: 9 }) {
                  YuyuIcon({ icon: 'pause', iconSize: 16, tint: this.palette.warning });
                  Column({ space: 3 }) {
                    Text(botV2Strings(this.lang()).pausedBannerDefault)
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink2);
                    if (this.currentActiveCount() > 0) {
                      Text(formatBotCount(
                        this.currentActiveCount(),
                        botV2Strings(this.lang()).pausedActiveJobNote,
                        botV2Strings(this.lang()).pausedActiveJobsNote,
                      ))
                        .fontSize(scaledFont(12, this.store.textSizeIndex))
                        .fontColor(this.palette.ink3);
                    }
                    if ((this.liveBot()?.pausedCalls ?? []).length > 0) {
                      Text(`${formatBotCount(
                        (this.liveBot()?.pausedCalls ?? []).length,
                        botV2Strings(this.lang()).pausedCallTurnedAway,
                        botV2Strings(this.lang()).pausedCallsTurnedAway,
                      )} ›`)
                        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.warning)
                        .onClick((): void => { this.pausedCallsOpen = true; });
                    }
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start);

                  Row({ space: 5 }) {
                    if (this.isSpinning('pause:banner')) {
                      TurnDots({
                        phase: 'chase',
                        color: this.palette.primaryInk,
                        dotGridSize: 12,
                        reduceMotion: this.store.reduceMotion,
                      });
                    }
                    Text(botStrings(this.lang()).resume)
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.primaryInk);
                  }
                  .padding({ left: 10, right: 10, top: 5, bottom: 5 })
                  .backgroundColor(this.palette.primaryBg)
                  .borderRadius(999)
                  .opacity(this.hostOnline() && !this.isPauseBusy() ? 1 : 0.45)
                  .onClick((): void => {
                    if (this.hostOnline() && !this.isPauseBusy()) void this.setPaused(false, 'banner');
                  });
                }
                .width('100%')
                .padding(12)
                .backgroundColor(this.palette.warningTint)
                .borderRadius(14)
                .alignItems(VerticalAlign.Center);
              }
            }

            if (this.hostOnline() && this.store.isHostSlow(this.hostId)) {
              ListItem() {
                SlowConnectionBanner({
                  notice: this.store.slowNoticeForHost(this.hostId, this.lang()),
                  palette: this.palette,
                  textSizeIndex: this.store.textSizeIndex,
                  reduceMotion: this.store.reduceMotion,
                });
              }
            }

            // Tasks | Memory | Files Segmented Bar + Inline Preview
            ListItem() {
              Column({ space: 8 }) {
                BotAVSegmentedBar({
                  selected: this.selectedSegment,
                  tasksWaitingCount: this.waitingTaskCount(),
                  memoryProposalCount: this.proposals().length,
                  palette: this.palette,
                  lang: this.lang(),
                  textSizeIndex: this.store.textSizeIndex,
                  onSelect: (tab: BotPanelTab): void => { this.selectedSegment = tab; },
                });

                this.ShowBotAVSegmentPreview(this.liveBot());
              }
              .width('100%');
            }

            // Chats Section Header: "Chats N · One shared memory" + "New"
            ListItem() {
              Row({ space: 8 }) {
                Text(`${botV2Strings(this.lang()).yourChatsSection} ${this.liveBot() ? openChatCount(this.liveBot()!) : 0} · ${botV2Strings(this.lang()).oneSharedMemory}`)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1);

                if (this.hostOnline() && !this.liveBot()?.paused) {
                  Row({ space: 3 }) {
                    if (this.isSpinning('new_chat:header')) {
                      TurnDots({
                        phase: 'chase',
                        color: this.palette.control,
                        dotGridSize: 11,
                        reduceMotion: this.store.reduceMotion,
                      });
                    } else {
                      YuyuIcon({ icon: 'plus', iconSize: 12, tint: this.palette.control });
                    }
                    Text(botV2Strings(this.lang()).newChat)
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.control);
                  }
                  .opacity(!this.isCreatingChat() ? 1 : 0.5)
                  .onClick((): void => { void this.startNewChat('header'); });
                }
              }
              .width('100%')
              .padding({ left: 4, right: 4, top: 6 });
            }

            // Search bar (when multiple chats or query active)
            if (this.chatCount() > 2 || this.searchQuery.length > 0) {
              ListItem() {
                Row({ space: 8 }) {
                  YuyuIcon({ icon: 'search', iconSize: 15, tint: this.palette.ink3 });
                  TextInput({
                    text: this.searchQuery,
                    placeholder: formatBotCount(
                      this.activeChats(this.liveBot()).length,
                      botV2Strings(this.lang()).searchChatPrompt,
                      botV2Strings(this.lang()).searchChatsPrompt,
                    ),
                  })
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .placeholderColor(this.palette.faint)
                    .backgroundColor(Color.Transparent)
                    .layoutWeight(1)
                    .constraintSize({ minHeight: 36 })
                    .padding(0)
                    .onChange((val: string): void => { this.searchQuery = val; });
                  if (this.searchQuery.length > 0) {
                    Stack({ alignContent: Alignment.Center }) {
                      YuyuIcon({ icon: 'close', iconSize: 13, tint: this.palette.ink3 })
                        .accessibilityLevel('no-hide-descendants');
                    }
                    .width(28)
                    .height(28)
                    .responseRegion({ x: -10, y: -10, width: 48, height: 48 })
                    .accessibilityRole(AccessibilityRoleType.BUTTON)
                    .accessibilityText(this.strings.nsClose)
                    .onClick((): void => { this.searchQuery = ''; });
                  }
                }
                .width('100%')
                .padding({ left: 12, right: 10, top: 4, bottom: 4 })
                .backgroundColor(this.palette.card)
                .borderRadius(12)
                .border({ width: 0.5, color: this.palette.line });
              }
            }

            // Default chat
            if (this.defaultChatItem(this.liveBot()) !== undefined) {
              ListItem() {
                this.LiveChatRow(this.liveBot(), this.defaultChatItem(this.liveBot()));
              }
              .swipeAction({
                end: this.hostOnline() ? {
                  builder: (): void => {
                    this.LiveChatActions(this.liveBot(), this.defaultChatItem(this.liveBot()));
                  },
                } : undefined,
              });
            }

            // Your parallel chats
            ForEach(this.yourChats(this.liveBot()), (chat: BotChat) => {
              ListItem() {
                this.LiveChatRow(this.liveBot(), chat);
              }
              .swipeAction({
                end: this.hostOnline() ? { builder: (): void => { this.LiveChatActions(this.liveBot(), chat); } } : undefined,
              });
            }, (chat: BotChat): string => `yc-${chat.id}-${chat.updatedAt}-${chat.title}`);

            // Channels section
            if (this.channelChats(this.liveBot()).length > 0) {
              ListItem() {
                this.SectionTitle(botV2Strings(this.lang()).channelsSection);
              }
              if (this.groupSyncFailed() && this.channelChats(this.liveBot()).some(isBotChatOutsideGroup)) {
                ListItem() {
                  Text(yuyuUiCopy(this.lang()).botPermissionRetry)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontColor(this.palette.warning)
                    .padding({ top: 7, bottom: 7 })
                    .accessibilityRole(AccessibilityRoleType.BUTTON)
                    .onClick((): void => { void this.store.refreshBots(this.hostId); });
                }
              }
              ForEach(this.channelChats(this.liveBot()), (chat: BotChat) => {
                ListItem() {
                  this.LiveChatRow(this.liveBot(), chat);
                }
                .swipeAction({
                  end: this.hostOnline() ? { builder: (): void => { this.LiveChatActions(this.liveBot(), chat); } } : undefined,
                });
              }, (chat: BotChat): string => `cc-${chat.id}-${chat.updatedAt}-${chat.title}`);
            }

            // Archived chats › opening BotArchivedChatsView
            if (this.archivedChatsCount(this.liveBot()) > 0) {
              ListItem() {
                Row({ space: 8 }) {
                  YuyuIcon({ icon: 'archive', iconSize: 14, tint: this.palette.ink3 });
                  Text(botV2Strings(this.lang()).archivedChats)
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink2)
                    .layoutWeight(1);
                  Text(String(this.archivedChatsCount(this.liveBot())))
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3);
                  YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
                }
                .width('100%')
                .padding({ left: 13, right: 13, top: 11, bottom: 11 })
                .margin({ top: 4 })
                .backgroundColor(this.palette.card)
                .borderRadius(14)
                .border({ width: 0.5, color: this.palette.line })
                .onClick((): void => { this.archivedSheetOpen = true; });
              }
            }

            // Bottom spacing for floating Liquid Glass bar
            ListItem() {
              Column().height(88 + this.bottomInset);
            }
          }
          .layoutWeight(1)
          .width('100%')
          .padding({ left: 14, right: 14 })
          .scrollBar(BarState.Off)
          .edgeEffect(EdgeEffect.Spring);
        }
      }
      .width('100%')
      .height('100%');

      if (this.liveBot() !== undefined) {
        this.BottomGlassBar();
      }

      if (this.pausedCallsOpen && this.liveBot() !== undefined) {
        this.ShowBotPausedCallsSheet(this.liveBot());
      }

      if (this.archivedSheetOpen && this.liveBot() !== undefined) {
        this.ShowBotArchivedChatsView(this.liveBot());
      }

      if (this.inspectingRequest !== null) {
        BotTaskDetailSheet({
          store: this.store,
          hostId: this.hostId,
          request: this.inspectingRequest,
          online: this.hostOnline(),
          palette: this.palette,
          lang: this.lang(),
          isDark: this.isDark,
          onDismiss: (): void => { this.inspectingRequest = null; },
          onOpenSession: (fid: string): void => this.onOpenSession(fid),
          onOpenArtifactLink: (rawUrl: string): void => {
            if (this.onOpenArtifactLink !== undefined) this.onOpenArtifactLink(rawUrl, this.hostId);
          },
        });
      }

      this.RenameModal();

      if (this.pinTarget !== null) {
        PinPlaceSheet({
          store: this.store,
          target: this.pinTarget,
          palette: this.palette,
          lang: this.lang(),
          isDark: this.isDark,
          onDismiss: (): void => { this.pinTarget = null; },
        });
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk)
    .bindSheet($$this.quickDispatchOpen, this.QuickDispatchSheetBuilder, {
      detents: [SheetSize.LARGE],
      dragBar: true,
      showClose: false,
      backgroundColor: this.palette.app,
    });
  }
}
