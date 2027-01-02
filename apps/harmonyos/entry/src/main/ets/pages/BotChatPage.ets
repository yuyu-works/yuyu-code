// Bots A·V Chat screen — 1:1 port of Kettu for iOS BotChatView.swift (PRs #214, #222):
// - Liquid Glass NavBar with tappable chat title switcher (BotChatSwitcherSheet) and top-right
//   BotStatusCapsuleButton opening BotColumnSheet.
// - Blank chat: clean-context header, starter suggestions, initial-chat AttachmentDraft + AttachmentTray
//   (Photo library / Take photo / Choose files / long-paste >10k chars + Quick dispatch…), native Permission Mode
//   and Agent/Model/Effort pickers, and paused/offline read-only bottom bar.
// - Active chat: embeds SessionDetailPage with BotLiveWorkStrip and BotWorkApprovalDock.
// - Visibility & unread sync via store.botAppear / store.botDisappear.

import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { showAppAlert } from '../state/AppAlert';
import { securityLock } from '../state/SecurityLockStore';
import { fullAccessVerifyPrompt } from '../yuyu/YuyuNewBotText';
import { LengthMetrics } from '@kit.ArkUI';
import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import {
  IOS_PARITY_UI,
  botActiveChannels,
  botChatById,
  botChatCeiling,
  botOutsideUncappedModeFooter,
  defaultBotAvatar,
  defaultBotChat,
  DockPlace,
  isBotChatOutsideGroup,
  isBotDefaultChat,
  isBotPermissionModeAllowed,
  isKimiAuto,
  picksFullAccess,
  resolveBotEmptyPermissionMode,
  routableBots,
  modelNameOnly,
  sessionFolderOf,
  utf8Encode,
  wordedText,
} from '@yuyu/kit';
import type {
  BotAvatar,
  BotChat,
  BotChatStart,
  BotGrantLevel,
  BotPausedCall,
  BotRequest,
  BotStatus,
  BotView,
  ConfigChoice,
  QueuedBotShare,
  ModelWords,
  NamedModelChoice,
  SessionConfig,
  SessionSummary,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { botPauseActionKey } from '../state/BotActionFeedback';
import { formatBotCount } from '../state/BotCountText';
import { friendlyErrorWords } from '../state/ErrorWords';
import { headerButtonIconOnly, TITLE_CHARS } from '../state/BotHeaderFit';
import { firstMessageDraftId } from '../state/ComposerDrafts';
import type { DraftOptions } from '../state/ComposerDrafts';
import type { KeepVoice, VoiceDraft, VoiceIssue } from '../state/VoiceInputController';
import type { AttachmentDraft, DraftTile, UploadData } from '../state/AttachmentDraft';
import type { AttachmentSource } from '../state/AttachmentPicker';
import type { WaitingBotWorkItem } from '../state/BotHelpers';
import { joinDraftText } from '../state/DraftTypes';
import type { AgentStartOptions, AttachmentRecord, LiveAgent } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage, YuyuStrings } from '../theme/Strings';
import { botStrings } from '../theme/BotStrings';
import {
  botChatDisplayTitle,
  botV2Strings,
  grantLevelTitle,
} from '../theme/BotV2Strings';
import type { BotPanelTab, BotSettingsTab, NewBotPrefill } from '../theme/BotV2Strings';
import { sessionStrings } from '../theme/SessionStrings';
import { scaledFont } from '../theme/Typography';
import { ChoiceMenuRows } from '../components/ChoiceMenu';
import type { ChoiceMenuItem } from '../components/ChoiceMenu';
import { AttachmentTray } from '../components/AttachmentTray';
import { VoiceButton, VoiceErrorBanner, VoiceRecordingBar } from '../components/VoiceRecordingBar';
import { BotAvatarView } from '../components/BotAvatarView';
import {
  BotArchivedChatsView,
  BotChatSwitcherSheet,
  BotColumnSheet,
  BotStatusCapsuleButton,
} from '../components/BotAVComponents';
import { botStarterSuggestions } from '../components/BotBadges';
import type { BotStarterSuggestion } from '../components/BotBadges';
import { BotLiveWorkStrip, BotWorkApprovalDock } from '../components/BotApprovalViews';
import { BotQuickDispatchSheet } from '../components/BotQuickDispatchSheet';
import { BotShareQueueCard } from '../components/BotShareQueueCard';
import { BotPausedCallsSheet } from '../components/BotV2Parts';
import { YuyuIcon } from '../components/YuyuIcon';
import { isFullAccessMode, modeIconOf } from '../components/ModeMenuCard';
import { SlowConnectionBanner } from '../components/SlowConnectionBanner';
import { TurnDots } from '../components/TurnDots';
import { personalAgentCopy, YuyuPersonalAgentCopy } from '../yuyu/YuyuPersonalAgentText';
import { YuyuBotChatHeader } from '../yuyu/parity/YuyuBotChatHeader';
import { SessionDetailPage, ThreadVisit } from './SessionDetailPage';
import { BOTTOM_INSET_KEY, SYSTEM_FONT_SCALE_KEY } from '../entryability/EntryAbility';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { pendingErrorMessage } from '../yuyu/YuyuPendingText';
import { BackArrow, PanelCover } from '../components/BackStep';
import { SurfacesPage } from './SurfacesPage';
import { Scrim } from '../components/Scrim';
import { ModelMenuItem, ModelNameLine } from '../components/ComposerParts';

let botChatScreenSeq: number = 0;
const LONG_PASTE_THRESHOLD: number = 10000;

function hasDraftOptions(options?: DraftOptions): boolean {
  if (options === undefined) return false;
  return (options.agentId ?? '').length > 0 || (options.model ?? '').length > 0 ||
    (options.effort ?? '').length > 0 || (options.mode ?? '').length > 0;
}

@Component
export struct BotChatPage {
  private closed: boolean = false;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink @Watch('onStoreChanged') store: AppStore;
  @Prop @Watch('onTargetChanged') hostId: string;
  @Prop @Watch('onTargetChanged') botId: string;
  @Prop @Watch('onTargetChanged') chatId: string = 'main';
  @Prop @Watch('onDraftQuoteChanged') draftQuote: string = '';
  @Prop @Watch('bindSearch') searchEntryId: string = '';
  @Prop @Watch('bindSearch') searchPos: number = -1;
  @Prop fromParitySearch: boolean = false;
  @State private searchOwner: string = '';
  /** The finished request whose result the chat was opened for. */
  @Prop revealRequestId: string = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop showBackButton: boolean = true;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;

  @State currentChatId: string = 'main';
  @State firstDraft: string = '';
  @State private voice: VoiceDraft | null = null;
  @State private voiceIssue: VoiceIssue | null = null;
  onOpenVoiceSettings?: () => void;
  private firstEditor: TextAreaController = new TextAreaController();
  private firstCaret: number = -1;
  @State firstTiles: DraftTile[] = [];
  @State private pendingTick: number = 0;
  @State sendError: string = '';
  /** The first message went out and no answer came: it may have arrived. */
  @State firstUnsure: boolean = false;
  @State activeSessionId: string = '';
  @State messageInstead: boolean = false;
  /** Tells an approval that came up by itself while the composer stood there from one the user opened. */
  private dockPlace: DockPlace = new DockPlace();
  private writing: boolean = false;
  @State quickDispatchOpen: boolean = false;
  private dispatchBot?: BotView;
  private dispatchOwner: string = '';
  private dispatchConnection: number = 0;
  @State pausedCallsOpen: boolean = false;
  @State switcherOpen: boolean = false;
  @State archivedOpen: boolean = false;
  @State columnOpen: boolean = false;
  /** How wide the header is, 0 until it was laid out. */
  @State headerWidth: number = 0;
  /** Read when measuring, so a new system text size fits the header again. */
  @StorageProp(SYSTEM_FONT_SCALE_KEY) systemFontScale: number = 1;
  /** The session whose terminals are shown over the chat; empty for none. */
  @State terminalOf: string = '';
  @State renameOpen: boolean = false;
  @State renameDraft: string = '';
  @State sessionActionSignal: string = '';

  // Blank-chat native start overrides (passed as BotChatStart on first message)
  @State pickedAgentId: string = '';
  @State pickedModel: string = '';
  @State pickedEffort: string = '';
  @State pickedMode: string = '';

  private screenId: string = '';
  /** The chat the page is on, as `chatInView` gives it; empty once the page is gone. */
  private shownChat: string = '';
  private lastTrackedSessionId: string = '';
  private appliedDraftQuote: string = '';
  private sessionActionSeq: number = 0;
  private keepFirstVoice?: KeepVoice;
  private leaveVoice?: () => void;
  private firstBox: AttachmentDraft | null = null;
  private firstFilesChecked: boolean = false;
  private waitingForFirstUpload: boolean = false;
  private firstConnected: boolean = false;
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  // Where an empty chat's draft is saved until its first message goes.
  private firstDraftId: string = '';
  private firstDraftCurrent: () => boolean = (): boolean => false;
  private readonly firstTilesChanged: (recoveredText?: string) => void = (recoveredText?: string): void => {
    if (this.firstBox === null || !this.firstDraftCurrent()) return;
    if (recoveredText !== undefined) this.firstDraft = recoveredText;
    this.firstTiles = this.firstBox.items.slice();
    this.syncFirstSend();
    if (recoveredText !== undefined && this.firstUnsure && this.hostConnected()) {
      this.store.checkPendingSend(this.firstDraftId);
    }
    if (this.waitingForFirstUpload || recoveredText !== undefined) this.onChatShown();
  };

  onWaiting: () => void = () => {};
  onBack: () => void = () => {};
  onOpenSession: (fullSessionId: string) => void = () => {};
  onOpenMcpServer?: (hostId: string, serverId: string) => void;
  onOpenRoutine?: (hostId: string, routineId: string) => void;
  onOpenTask?: (hostId: string, taskId: string) => void;
  onOpenTaskDocument?: (hostId: string, artifactId: string, version: number, title: string) => void;
  onAbout?: (hostId: string, botId: string) => void;
  onArchivedChats?: (hostId: string, botId: string) => void;
  onChatChanged?: (hostId: string, botId: string, chatId: string) => void;
  onQuoteApplied?: (chatId: string, quote: string) => void;
  threadVisit?: ThreadVisit;
  onOpenBot: (hostId: string, botId: string) => void = () => {};
  onOpenBotChat: (hostId: string, botId: string, chatId: string, draftQuote?: string) => void = () => {};
  onOpenPanel: (hostId: string, botId: string, tab: BotPanelTab, requestId?: string) => void = () => {};
  onOpenSettings: (hostId: string, botId: string, tab: BotSettingsTab) => void = () => {};
  onOpenNewBot: (hostId: string, prefill: NewBotPrefill) => void = () => {};
  onOpenUsage: (hostId: string) => void = () => {};

  private voiceDraft(systemOnce: boolean = false): VoiceDraft {
    return { id: this.firstDraftId, target: this.chatInView(), text: this.firstDraft, caret: this.firstCaret, systemOnce };
  }

  aboutToAppear(): void {
    botChatScreenSeq += 1;
    this.screenId = `bot-chat-${botChatScreenSeq}`;
    this.bindSearch();
    this.currentChatId = this.chatId.length > 0 ? this.chatId : 'main';
    this.shownChat = this.chatInView();
    this.syncRouteChat();
    this.clearPickedOptions();
    this.restoreFirstDraft();
    this.syncSessionAndVisibility();
    this.openDockPlace();
    void this.store.refreshAgentOptions(this.hostId);
    const items = this.waitingWorkItems();
    if (items.length > 0) this.store.refreshPendingBotAsks(items);
  }

  aboutToDisappear(): void {
    this.closed = true;
    this.shownChat = '';
    this.pendingActions.dispose();
    if (this.screenId.length > 0) {
      this.store.botDisappear(this.hostId, this.screenId);
    }
    this.closeFirstDraft();
  }

  private isSendingFirst(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('send_first');
  }

  private isActionBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('chat_action');
  }

  private isResuming(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('resume') ||
      this.store.isBotActionBusy(botPauseActionKey(this.hostId, this.botId));
  }

  private isSpinning(key: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(key);
  }

  private async resumeBot(botId: string, source: string): Promise<void> {
    if (!this.hostConnected()) return;
    await this.pendingActions.run(
      `resume:${source}`,
      async (): Promise<void> => {
        await this.store.toggleBotPausedAction(this.hostId, botId, false, this.lang());
      },
      {
        groupKey: 'resume',
        onError: (err: Error, timedOut: boolean): void => {
          this.store.showToast(pendingErrorMessage(err, timedOut, this.lang()), '', undefined, 'alert');
        },
      },
    );
  }

  private searchKey(): string {
    return JSON.stringify([this.hostId, this.botId, this.chatId || 'main']);
  }

  bindSearch(): void {
    this.searchOwner = this.searchEntryId ? this.searchKey() : '';
  }

  private hasSearch(): boolean {
    return this.searchOwner.length > 0 && this.searchOwner === this.searchKey() &&
      this.currentChatId === (this.chatId || 'main');
  }

  onTargetChanged(): void {
    if (this.onChatChanged && this.currentChatId === this.chatId && this.shownChat === this.chatInView()) return;
    this.currentChatId = this.chatId.length > 0 ? this.chatId : 'main';
    this.resetForChatSwitch();
  }

  private syncRouteChat(): void {
    if (!this.onChatChanged || this.closed) return;
    const chat = this.effectiveChatId();
    if (chat === this.chatId) return;
    this.currentChatId = chat;
    this.searchOwner = '';
    this.revealRequestId = '';
    this.draftQuote = '';
    // A second selection can arrive before the parent echoes the first one.
    this.chatId = chat;
    this.onChatChanged(this.hostId, this.botId, chat);
  }

  private resetForChatSwitch(): void {
    this.voiceIssue = null;
    this.shownChat = this.chatInView();
    this.syncRouteChat();
    this.closeFirstDraft();
    this.terminalOf = '';
    this.sendError = '';
    this.messageInstead = false;
    this.activeSessionId = '';
    this.appliedDraftQuote = '';
    this.sessionActionSignal = '';
    this.clearPickedOptions();
    this.restoreFirstDraft();
    this.syncSessionAndVisibility();
    this.openDockPlace();
  }

  private openDockPlace(): void {
    this.dockPlace.open();
    this.syncDockPlace();
  }

  /** Before the change is drawn, so that the dock learns how it came up. */
  syncDockPlace(): void {
    this.dockPlace.update(this.shouldShowApprovalDock(), this.hostConnected(), this.writing);
  }

  private messageBotInstead(): void {
    this.messageInstead = true;
    this.syncDockPlace();
  }

  private restoreFirstDraft(): void {
    this.firstDraftCurrent = this.store.firstSendGuard(this.hostId);
    const id = this.store.firstDraftKey(firstMessageDraftId(this.hostId, this.botId, this.effectiveChatId()));
    this.firstDraftId = id;
    this.firstCaret = -1;
    const options = this.store.draftOptions(id);
    this.firstDraft = this.store.draftText(id);
    if (options !== undefined && hasDraftOptions(options)) {
      const agentId = options.agentId ?? '';
      this.pickedAgentId = agentId;
      this.pickedModel = options.model ?? '';
      this.pickedEffort = agentId.length > 0 ? (options.effort ?? '') : '';
      this.pickedMode = agentId.length > 0 ? (options.mode ?? '') : '';
    }
    const box = this.store.openDraftBox(id, this.hostId, this.firstTilesChanged, (): void => this.leaveVoice?.());
    this.firstBox = box;
    // The ID can be reused after removal. A late callback belongs to this editor only.
    this.keepFirstVoice = (original: VoiceDraft, text: string): void => {
      if (this.firstBox === box && this.firstDraftCurrent()) this.store.keepVoice(original, text);
    };
    this.firstTiles = box.items.slice();
    this.firstUnsure = this.store.draftIsUnsure(id);
    this.firstConnected = this.hostConnected();
    if (this.firstConnected) this.store.checkPendingSend(id);
  }

  /** The store empties the draft once the computer says its message had arrived. */
  private syncFirstSend(): void {
    if (this.firstDraftId.length === 0) return;
    const unsure = this.store.draftIsUnsure(this.firstDraftId);
    const settled = this.firstUnsure && !unsure;
    this.firstUnsure = unsure;
    if (settled) {
      this.firstDraft = this.store.draftText(this.firstDraftId);
      if (this.rawSessionId().length > 0) this.onChatShown();
    }
  }

  private closeFirstDraft(): void {
    this.leaveVoice?.();
    this.waitingForFirstUpload = false;
    if (this.firstDraftId.length > 0) this.store.closeDraftBox(this.firstDraftId, this.firstTilesChanged);
    this.firstDraftId = '';
    this.firstBox = null;
    this.firstTiles = [];
  }

  private setFirstDraft(text: string): void {
    if (!this.firstDraftCurrent()) return;
    this.firstDraft = text;
    if (this.firstDraftId.length === 0) return;
    this.store.setDraft(this.firstDraftId, text);
    this.keepFirstOptions();
    this.syncFirstSend();
  }

  private firstOptions(): DraftOptions {
    const hasAgent = this.pickedAgentId.length > 0;
    return {
      agentId: this.pickedAgentId,
      model: this.pickedModel,
      effort: hasAgent ? this.pickedEffort : '',
      mode: hasAgent ? this.pickedMode : '',
    };
  }

  private keepFirstOptions(): void {
    if (this.firstDraftId.length > 0 && this.firstDraftCurrent()) {
      this.store.setDraftOptions(
        this.firstDraftId,
        this.hasPickedOptions() ? this.firstOptions() : undefined,
      );
    }
  }

  private switchToChat(nextChatId: string): void {
    if (nextChatId === this.currentChatId) return;
    this.searchOwner = '';
    this.currentChatId = nextChatId;
    this.resetForChatSwitch();
  }

  private canOpenSideChat(): boolean {
    const kind = this.liveChat()?.kind;
    if (kind !== 'main' && kind !== 'user') return false;
    const id = this.resolvedFullSessionId();
    const thread = this.store.activeThread;
    return id.length > 0 && this.store.activeSessionId === id && thread.sessionId === id &&
      thread.origin !== 'bot_work' && this.store.activeSummary?.origin !== 'bot_work' && thread.sideChat !== undefined;
  }

  private openChatAction(action: 'findInSession' | 'sideChat'): void {
    if (this.resolvedFullSessionId().length === 0 || (action === 'sideChat' && !this.canOpenSideChat())) return;
    this.sessionActionSeq += 1;
    this.sessionActionSignal = `${this.sessionActionSeq}:${action}`;
  }

  private async startAndSwitchNewChat(): Promise<void> {
    if (!this.hostConnected()) return;
    await this.pendingActions.run(
      'chat:new',
      async (): Promise<void> => {
        const res = await this.store.newBotChat(this.hostId, this.botId);
        this.switchToChat(res.chatId);
      },
      {
        groupKey: 'chat_action',
        onError: (err: Error, timedOut: boolean): void => {
          this.store.showToast(pendingErrorMessage(err, timedOut, this.lang()), '', undefined, 'alert');
        },
      },
    );
  }

  private lang(): AppLanguage {
    return this.strings.language;
  }

  private liveBot(): BotView | undefined {
    return this.store.botById(this.hostId, this.botId);
  }

  private liveChat(): BotChat | undefined {
    const bot = this.liveBot();
    if (bot === undefined) return undefined;
    if (this.currentChatId.length > 0) {
      // A partial list can omit the default. Do not fill another chat from its mainSessionId.
      const found = bot.defaultChatId && bot.defaultChatId !== this.currentChatId
        ? bot.chats?.find((chat: BotChat): boolean => chat.id === this.currentChatId)
        : botChatById(bot, this.currentChatId);
      if (found !== undefined) return found;
    }
    if (this.onChatChanged && this.revealRequestId && this.currentChatId === this.chatId) return undefined;
    return this.hasSearch() ? undefined : defaultBotChat(bot);
  }

  private effectiveChatId(): string {
    return this.liveChat()?.id ?? (this.currentChatId.length > 0 ? this.currentChatId : 'main');
  }

  /** Tells the chat in view from those of every other Bot. */
  private chatInView(): string {
    return `${this.hostId}/${this.botId}/${this.effectiveChatId()}`;
  }

  private hostName(): string {
    return this.store.hostById(this.hostId)?.name ?? this.hostId;
  }

  private hostConnected(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private glassBorder(): string {
    return this.isDark ? '#30FFFFFF' : this.palette.line;
  }

  private glassShadow(): ShadowOptions {
    return { radius: 8, color: this.isDark ? '#38000000' : '#14000000', offsetY: 2 };
  }

  private rawSessionId(): string {
    // botChatById already covers legacy hosts. mainSessionId follows the current default chat.
    return this.liveChat()?.sessionId || (this.hasSearch() ? '' : this.activeSessionId);
  }

  private resolvedFullSessionId(): string {
    const raw = this.rawSessionId();
    return raw.length > 0 ? `${this.hostId}/${raw}` : '';
  }

  private liveSessionSummary(): SessionSummary | undefined {
    const full = this.resolvedFullSessionId();
    return full.length > 0 ? this.store.findSession(full) : undefined;
  }

  /**
   * Whether the overview offers the terminals of this chat. A chat that has not started has none,
   * and a computer that keeps them from this phone, or is too old to say, does not allow them.
   */
  private canOpenTerminal(): boolean {
    return this.rawSessionId().length > 0 && this.store.hostById(this.hostId)?.terminalAllowed === true;
  }

  /** The folder a new terminal of the chat opens in. */
  private terminalFolder(): string {
    return this.store.activeSessionId === this.terminalOf
      ? sessionFolderOf(this.store.activeSummary, this.store.activeThread)
      : sessionFolderOf(this.store.findSession(this.terminalOf));
  }

  /** Adds what the terminals page refers to to the message being written, and goes back to it. */
  private referInMessage(snippet: string): void {
    const full = this.terminalOf;
    this.terminalOf = '';
    if (full.length === 0 || full !== this.resolvedFullSessionId()) return;
    const current = this.store.draftText(full);
    this.store.setDraft(full, current.length > 0 ? `${current}\n${snippet}` : snippet);
  }

  private clearPickedOptions(): void {
    this.pickedAgentId = '';
    this.pickedModel = '';
    this.pickedEffort = '';
    this.pickedMode = '';
  }

  private hasPickedOptions(): boolean {
    return hasDraftOptions(this.firstOptions());
  }

  onDraftQuoteChanged(): void {
    if (!this.onQuoteApplied || !this.draftQuote || this.closed || this.chatId !== this.effectiveChatId()) return;
    this.appliedDraftQuote = '';
    this.syncSessionAndVisibility();
  }

  private syncSessionAndVisibility(): void {
    const raw = this.rawSessionId();
    const fullId = this.resolvedFullSessionId();
    if (this.screenId.length > 0) {
      const tracked = raw.length > 0 ? raw : undefined;
      this.store.botAppear(this.hostId, this.screenId, this.botId, tracked);
      this.lastTrackedSessionId = raw;
    }
    if (this.hasSearch() && !fullId) return;
    if (fullId.length > 0) {
      if (this.store.activeSessionId !== fullId) {
        void this.store.openSession(fullId);
      }
      if (this.draftQuote.length > 0 && this.appliedDraftQuote !== this.draftQuote) {
        this.appliedDraftQuote = this.draftQuote;
        const current: string = this.store.activeSessionId === fullId ? this.store.activeDraft.text : '';
        if (!current.includes(this.draftQuote)) {
          this.store.setDraft(fullId, current.length > 0 ? `${current}\n${this.draftQuote}` : this.draftQuote);
        }
      }
      this.onChatShown();
    } else {
      this.showStoredFirstDraft();
      if (this.draftQuote.length > 0 && this.appliedDraftQuote !== this.draftQuote) {
        this.appliedDraftQuote = this.draftQuote;
        if (!this.firstDraft.includes(this.draftQuote)) {
          this.setFirstDraft(this.firstDraft.length > 0 ? `${this.firstDraft}\n${this.draftQuote}` : this.draftQuote);
        }
      }
    }
    if (this.onQuoteApplied && this.draftQuote && this.appliedDraftQuote === this.draftQuote) {
      this.onQuoteApplied(this.effectiveChatId(), this.draftQuote);
      this.draftQuote = '';
    }
  }

  private showsDefaultChat(): boolean {
    const bot = this.liveBot();
    const chat = this.liveChat();
    if (bot?.defaultChatId) return chat?.id === bot.defaultChatId;
    return bot !== undefined && (chat === undefined || isBotDefaultChat(bot, chat));
  }

  /** Only look for later shares after the owning chat has saved the one it displayed. */
  private waitForBotShare(owner?: string): boolean {
    const saving = this.store.pendingBotShareSave(this.hostId, this.botId, owner);
    if (!saving) return false;
    const chat = this.shownChat;
    void saving.then((saved: boolean): void => {
      if (!saved || this.closed || this.shownChat !== chat || this.chatInView() !== chat || this.isSendingFirst()) return;
      if (this.resolvedFullSessionId()) this.onChatShown();
      else this.showStoredFirstDraft();
    });
    return true;
  }

  /** Shows what was put into this Bot's draft from elsewhere while its default chat is blank. */
  private showStoredFirstDraft(): void {
    const id = this.firstDraftId;
    if (this.firstUnsure || !id || !this.firstBox || !this.showsDefaultChat() || this.waitForBotShare()) return;
    const stored = this.store.botFirstDraft(this.hostId, this.botId);
    if (!stored) return;
    const existing = new Set<string>(this.firstBox.records().map((r: AttachmentRecord): string => r.id));
    const missing = stored.attachments.filter((r: AttachmentRecord): boolean => !existing.has(r.id));
    if (missing.length > this.firstBox.room) return;
    if (stored.text.length > 0 && !this.firstDraft.includes(stored.text)) {
      this.setFirstDraft(this.firstDraft.length > 0 ? `${this.firstDraft}\n${stored.text}` : stored.text);
    }
    this.store.claimBotShare(this.hostId, this.botId, id, stored, missing);
    this.firstFilesChecked = false;
    this.onStoreChanged();
  }

  private openQuickDispatch(): void {
    const bot = this.liveBot();
    if (!bot) return;
    this.dispatchBot = bot;
    this.dispatchOwner = this.store.overviewResolutionScope(this.hostId);
    this.dispatchConnection = this.store.hostConnectionGeneration(this.hostId);
    this.quickDispatchOpen = true;
  }

  onStoreChanged(): void {
    if (this.quickDispatchOpen) {
      const sameOwner = this.dispatchOwner === this.store.overviewResolutionScope(this.hostId);
      const bot = this.liveBot();
      // A reconnect can be online before its first Bot list arrives.
      if (!sameOwner || (bot && bot.createdAt !== this.dispatchBot?.createdAt) ||
        (!bot && this.hostConnected() && (this.dispatchConnection === this.store.hostConnectionGeneration(this.hostId) ||
          this.store.hasCurrentBotList(this.hostId)))) {
        this.quickDispatchOpen = false;
        this.dispatchBot = undefined;
      }
    }
    // The same chat ID can refer to a different account after sign-in.
    if (this.shownChat.length > 0 && (!this.firstDraftCurrent() ||
      (this.liveBot() !== undefined && this.chatInView() !== this.shownChat))) {
      this.resetForChatSwitch();
    }
    this.syncDockPlace();
    if (this.terminalOf.length > 0 && (!this.hostConnected() || !this.canOpenTerminal() || this.terminalOf !== this.resolvedFullSessionId())) {
      this.terminalOf = '';
    }
    this.syncFirstSend();
    const connected = this.hostConnected();
    if (connected && !this.firstConnected && this.firstUnsure) this.store.checkPendingSend(this.firstDraftId);
    this.firstConnected = connected;
    // The computer may have let go of files that waited long; asks it each time it is back.
    if (!this.firstBox) return;
    const online = this.store.canUpload(this.hostId);
    if (online && !this.firstFilesChecked) void this.firstBox?.confirm().catch((): void => {});
    this.firstFilesChecked = online;
  }

  /** A chat owns its first draft. Only the default chat also owns the Bot's incoming shares. */
  private onChatShown(): void {
    if (!this.firstDraftCurrent() || this.isSendingFirst() || this.firstUnsure || this.shownChat !== this.chatInView()) return;
    const session = this.resolvedFullSessionId();
    if (!session) return;
    // Retry an unread draft while its watcher can still pick up an unanswered first send.
    if (this.firstDraftId && !this.store.prepareDraftSend(this.firstDraftId)) return;
    // Taking a tile before its upload completes would discard the arriving file.
    this.waitingForFirstUpload = this.firstTiles.some((tile: DraftTile): boolean =>
      tile.record === undefined && tile.error === undefined);
    if (this.waitingForFirstUpload) return;
    if (!this.showsDefaultChat()) {
      const id = this.firstDraftId;
      if (!id || this.waitForBotShare(id)) return;
      this.closeFirstDraft();
      this.firstDraft = '';
      void this.store.moveFirstDraft(id, session);
      return;
    }
    if (this.waitForBotShare()) return;
    // An edit after dispatch belongs in the new session alongside any later incoming share.
    const files = this.firstBox?.records() ?? [];
    if (this.firstDraft.length > 0 || files.length > 0) {
      const later = this.store.botFirstDraft(this.hostId, this.botId);
      this.store.setBotFirstDraft(this.hostId, this.botId, joinDraftText(this.firstDraft, later?.text ?? ''),
        files.concat(later?.attachments ?? []));
      this.setFirstDraft('');
      this.firstBox?.take();
      this.closeFirstDraft();
    }
    void this.store.moveBotFirstDraft(this.hostId, this.botId, session);
  }

  private isPersonalAssistant(): boolean {
    const bot = this.liveBot();
    return bot !== undefined && this.store.isPersonalBot(bot);
  }

  private queuedShares(): QueuedBotShare[] {
    return this.store.offlineBotShares.filter((share: QueuedBotShare): boolean =>
      share.hostId === this.hostId && share.botId === this.botId);
  }

  private personalCopy(): YuyuPersonalAgentCopy {
    return personalAgentCopy(this.lang());
  }

  private specialistPeers(): BotView[] {
    return routableBots(this.store.botsInHomeOrder(), this.hostId, this.botId);
  }

  private hasOtherBots(): boolean {
    return this.store.bots.some((other: BotView): boolean => other.hostId === this.hostId && other.id !== this.botId);
  }

  private personalStarters(): BotStarterSuggestion[] {
    const c = this.personalCopy();
    return [
      { icon: 'chat', text: c.personalStarterPasteChat },
      { icon: 'file', text: c.personalStarterSendFile },
      { icon: 'clock', text: c.personalStarterCheckProgress },
    ];
  }

  private effectiveAgentId(): string {
    if (this.pickedAgentId.length > 0) return this.pickedAgentId;
    return this.liveBot()?.agentId ?? '';
  }

  private effectiveModel(): string {
    if (this.pickedModel.length > 0) return this.pickedModel;
    const bot = this.liveBot();
    if (bot !== undefined && this.effectiveAgentId() === bot.agentId) {
      return bot.model ?? '';
    }
    return '';
  }

  private effectiveEffort(): string {
    if (this.pickedAgentId.length > 0 && this.pickedEffort.length > 0) return this.pickedEffort;
    const bot = this.liveBot();
    if (bot !== undefined && this.effectiveAgentId() === bot.agentId) {
      return bot.effort ?? '';
    }
    return '';
  }

  private currentAgentOptions(): AgentStartOptions | undefined {
    const aid = this.effectiveAgentId();
    return (this.store.agentOptionsByHost[this.hostId] ?? [])
      .find((o: AgentStartOptions): boolean => o.agentId === aid);
  }

  private modeConfig(): SessionConfig | undefined {
    return this.currentAgentOptions()?.config.find((c: SessionConfig): boolean => c.category === 'mode');
  }

  private modelConfig(): SessionConfig | undefined {
    return this.currentAgentOptions()?.config.find((c: SessionConfig): boolean => c.category === 'model');
  }

  private effortConfig(): SessionConfig | undefined {
    const opt = this.currentAgentOptions();
    if (opt === undefined) return undefined;
    const effective = this.effectiveModel();
    const activeModel = effective.length > 0 ? effective : String(this.modelConfig()?.value ?? '');
    if (activeModel.length > 0 && opt.noLevels !== undefined && opt.noLevels.includes(activeModel)) {
      return undefined;
    }
    return opt.config.find((c: SessionConfig): boolean => c.category === 'thought_level');
  }

  private isOutsideGroup(): boolean {
    const chat = this.liveChat();
    return chat !== undefined && isBotChatOutsideGroup(chat);
  }

  private syncingGroupPermissions(): boolean {
    return this.isOutsideGroup() && this.hostConnected() && !this.store.hasCurrentBotList(this.hostId);
  }

  private groupSyncFailed(): boolean {
    const status = this.store.homeListReads[this.hostId + '/bots'];
    return status === 'failed' || status === 'unsupported';
  }

  private chatCeiling(): BotGrantLevel | '' {
    const bot = this.liveBot();
    const chat = this.liveChat();
    if (bot === undefined || chat === undefined) return '';
    if (!isBotChatOutsideGroup(chat) || this.syncingGroupPermissions()) return '';
    return botChatCeiling(bot, chat);
  }

  private hostVersion(): string | undefined {
    const summaryVersion = (this.store.hostById?.(this.hostId)?.version ?? '').trim();
    if (summaryVersion.length > 0) return summaryVersion;
    const _rev = this.store.hostAdminRevision;
    void _rev;
    const detailsVersion = (this.store.hostDetailsByHost?.[this.hostId]?.version ?? '').trim();
    return detailsVersion.length > 0 ? detailsVersion : undefined;
  }

  /** Display-only permission mode aligned with what the computer will actually start in. */
  private effectiveModeValue(): string {
    if (this.syncingGroupPermissions()) return '';
    const cfg = this.modeConfig();
    if (cfg === undefined || cfg.choices.length === 0) return '';
    const fallback = typeof cfg.value === 'string' ? cfg.value : '';
    const bot = this.liveBot();
    return resolveBotEmptyPermissionMode(
      this.effectiveAgentId(),
      bot,
      this.liveChat(),
      cfg.choices,
      this.pickedAgentId.length > 0 && this.pickedMode.length > 0 ? this.pickedMode : undefined,
      this.currentAgentOptions()?.startMode,
      fallback,
      this.hostVersion(),
    );
  }

  private effectiveModeName(): string {
    const cfg = this.modeConfig();
    const val = this.effectiveModeValue();
    if (cfg !== undefined && val.length > 0) {
      const hit = cfg.choices.find((c: ConfigChoice): boolean => c.value === val);
      if (hit !== undefined) return hit.name;
    }
    return '';
  }

  /** The name as shown; the icon and full access go by the computer's own. */
  private effectiveModeLabel(): string {
    if (this.syncingGroupPermissions()) return yuyuUiCopy(this.lang()).botPermissionSync;
    const val = this.effectiveModeValue();
    const hit = val.length > 0
      ? this.modeConfig()?.choices.find((c: ConfigChoice): boolean => c.value === val)
      : undefined;
    if (hit !== undefined) {
      return wordedText(hit.nameMessage, hit.name, this.lang());
    }
    return val.length > 0 ? val : botV2Strings(this.lang()).permissionMode;
  }

  private isModeChoiceLocked(choice: ConfigChoice): boolean {
    if (this.syncingGroupPermissions()) return true;
    const ceiling = this.chatCeiling();
    if (ceiling === '' || ceiling === 'full') return false;
    return !isBotPermissionModeAllowed(this.effectiveAgentId(), choice.value, ceiling, this.hostVersion());
  }

  private firstModelWords(): ModelWords {
    const activeModel = this.effectiveModel();
    if (activeModel.length > 0 && this.modelConfig() !== undefined) {
      return this.store.modelWordsFor(this.hostId, this.effectiveAgentId(), activeModel);
    }
    return modelNameOnly(this.store.agentNameForHost(this.hostId, this.effectiveAgentId()));
  }

  private chatDisplayTitle(bot: BotView): string {
    const chat = this.liveChat();
    if (chat !== undefined) {
      return botChatDisplayTitle(chat, this.liveSessionSummary()?.title, this.lang());
    }
    return bot.name;
  }

  private activeWorkRequests(): BotRequest[] {
    const bot = this.liveBot();
    if (bot === undefined) return [];
    return this.store.requestsForBot(this.hostId, bot.id)
      .filter((r: BotRequest): boolean =>
        r.archivedAt === undefined && (r.status === 'running' || r.status === 'queued' || r.status === 'received'))
      .sort((a: BotRequest, b: BotRequest): number => b.updatedAt - a.updatedAt);
  }

  private activeWorkRequest(): BotRequest | undefined {
    return this.activeWorkRequests()[0];
  }

  private waitingWorkItems(): WaitingBotWorkItem[] {
    const bot = this.liveBot();
    if (bot === undefined) return [];
    return this.store.waitingBotWorkItems([bot]);
  }

  private totalWaitingCount(bot: BotView): number {
    return this.store.botPageWaitingCount(bot);
  }

  private shouldShowApprovalDock(): boolean {
    if (this.resolvedFullSessionId() === this.store.activeSessionId &&
      (this.store.activeThread.status === 'auth_required' || this.store.activeThread.heldOutside ||
        this.store.activeHost?.signal === 'offline')) return false;
    return this.waitingWorkItems().length > 0 && !this.messageInstead;
  }

  private openActiveWork(): void {
    const req = this.activeWorkRequest();
    if (req !== undefined && req.sessionId !== undefined && req.sessionId.length > 0) {
      const targetHostId = req.targetHostId !== null && req.targetHostId !== undefined && req.targetHostId.length > 0
        ? req.targetHostId : this.hostId;
      this.onOpenSession(`${targetHostId}/${req.sessionId}`);
      return;
    }
    this.onOpenPanel(this.hostId, this.botId, 'tasks');
  }

  private canSendFirst(hasText: boolean = this.firstDraft.trim().length > 0): boolean {
    if (this.isSendingFirst() || !this.hostConnected() || this.syncingGroupPermissions() || this.liveBot()?.paused === true) return false;
    if (this.firstBox !== null && !this.firstBox.ready) return false;
    return hasText || this.firstTiles.length > 0;
  }

  private async pickInitialAttachment(source: AttachmentSource): Promise<void> {
    if (!this.store.canUpload(this.hostId) || this.firstBox === null) return;
    const box = this.firstBox;
    try {
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
      await this.store.pickDraftFiles(box, source, ctx, this.lang(), (): boolean => this.firstBox === box);
    } catch (error) {
      this.store.showToast(friendlyErrorWords(error, this.lang()), '', undefined, 'alert');
    }
  }

  private handleFirstDraftChange(next: string): void {
    const delta = next.length - this.firstDraft.length;
    if (delta >= LONG_PASTE_THRESHOLD && this.store.canUpload(this.hostId) && this.firstBox !== null && this.firstBox.room > 0) {
      const pasted = next;
      const box = this.firstBox;
      const name = box.nextName(this.lang() === 'zh-CN' ? '粘贴的文本' : 'Pasted text');
      void box.add({ key: util.generateRandomUUID(), name, pasted }, async (): Promise<UploadData> => {
        return { bytes: utf8Encode(pasted), mimeType: 'text/plain', thumb: null };
      });
      return;
    }
    this.setFirstDraft(next);
  }

  private handlePasteAsText(key: string): void {
    if (this.firstBox === null) return;
    const tile = this.firstBox.items.find((t: DraftTile): boolean => t.key === key);
    if (tile === undefined || tile.pasted === undefined) return;
    const text = tile.pasted;
    this.firstBox.remove(key);
    this.setFirstDraft(this.firstDraft.length > 0 ? `${this.firstDraft}\n${text}` : text);
  }

  private async sendFirstMessage(text: string, sourceKey: string = 'send_first', reviewed: boolean = false): Promise<void> {
    const draftId = this.firstDraftId;
    const current = this.firstDraftCurrent;
    if (!draftId || !current() || !this.store.prepareDraftSend(draftId) ||
      this.shownChat !== this.chatInView() || this.rawSessionId().length > 0) return;
    const bot = this.liveBot();
    const trimmed = text.trim();
    if (bot === undefined || !this.canSendFirst(trimmed.length > 0)) return;

    // Even a recent receipt can be evicted. Only a separate, explicit choice may replay this draft.
    const options = this.firstOptions();
    const sentFrom = this.shownChat;
    if (!reviewed && this.store.draftIsUnsure(draftId)) {
      this.store.checkPendingSend(draftId);
      if (text !== this.firstDraft) return;
      const allowed = this.store.hostWriteGuard(this.hostId);
      const tiles = this.firstTiles;
      const copy = this.personalCopy();
      showAppAlert(this.getUIContext(), {
        title: copy.shareQueueUncertain.replace('{name}', bot.name),
        message: copy.shareQueueUncertainHint,
        primaryButton: { value: botV2Strings(this.lang()).cancel, action: (): void => {} },
        secondaryButton: { value: copy.shareQueueRetry, action: (): void => { void this.sendFirstMessage(text, sourceKey, true); } },
      }, (): boolean => allowed() && this.shownChat === sentFrom && this.firstDraftId === draftId &&
        this.store.draftIsUnsure(draftId) && this.firstDraft === text && this.store.draftText(draftId) === text &&
        this.firstTiles === tiles && JSON.stringify(this.firstOptions()) === JSON.stringify(options),
        (): void => { void this.sendFirstMessage(text, sourceKey); });
      return;
    }

    // Settled at the tap: the page may be on another chat once the message leaves or its answer comes.
    const hostId = this.hostId;
    const chatId = this.effectiveChatId();
    const ceiling = this.chatCeiling();
    if (this.pickedMode.length > 0 && ceiling !== '' && ceiling !== 'full' &&
      !isBotPermissionModeAllowed(this.effectiveAgentId(), this.pickedMode, ceiling, this.hostVersion())) {
      // A draft saved when Kimi auto was misclassified must not silently fall back on retry.
      if (!isKimiAuto(this.effectiveAgentId(), this.pickedMode)) {
        this.pickedMode = '';
        this.keepFirstOptions();
      }
      this.sendError = this.modeFooterNote();
      return;
    }
    const hasPickedAgent = this.pickedAgentId.length > 0;
    const start: BotChatStart = {
      agentId: hasPickedAgent ? this.pickedAgentId : undefined,
      model: this.pickedModel.length > 0 ? this.pickedModel : undefined,
      effort: hasPickedAgent && this.pickedEffort.length > 0 && this.effortConfig() !== undefined ? this.pickedEffort : undefined,
      mode: hasPickedAgent && this.pickedMode.length > 0 ? this.pickedMode : undefined,
    };
    const useMainRpc = (bot.chats === undefined || bot.chats.length === 0) && chatId === 'main';

    this.sendError = '';
    const prevDraft = this.firstDraft;
    const box = this.firstBox;
    const records = box?.records() ?? [];
    const item = this.store.startSend(draftId, bot.id, trimmed, records, [], JSON.stringify(options));
    // The saved outgoing message now owns the share. Leaving it in the Bot-wide inbox
    // would offer it again in another default chat before the receipt comes back.
    this.store.consumeBotShare(hostId, bot.id, draftId);
    this.setFirstDraft('');
    const taken: DraftTile[] = box !== null ? box.take() : [];

    const res = await this.pendingActions.run(
      sourceKey,
      async (): Promise<void> => {
        if (!current()) return;
        const reply = useMainRpc
          ? await this.store.sendBotMain(hostId, bot.id, trimmed, records, start)
          : await this.store.sendBotChat(hostId, bot.id, chatId, trimmed, records, start, [], item.send?.requestId);
        if (!current()) return;
        this.store.firstSendAnswered(draftId, item);
        if (this.shownChat !== sentFrom) return;
        this.activeSessionId = reply.sessionId;
        if (this.screenId.length > 0 && reply.sessionId !== this.lastTrackedSessionId) {
          this.store.botAppear(hostId, this.screenId, bot.id, reply.sessionId);
          this.lastTrackedSessionId = reply.sessionId;
        }
        void this.store.openSession(`${hostId}/${reply.sessionId}`);
        if (!this.isSendingFirst()) this.onChatShown();
      },
      {
        groupKey: 'send_first',
      },
    );
    if (!current()) return;
    if (res.status === 'completed') {
      box?.releaseTiles(taken);
      if (this.shownChat === sentFrom) this.onChatShown();
    } else if (res.status === 'failed' || res.status === 'timeout') {
      // Saved under its own chat first: this one may have been left while the message was on its way.
      const error: Error = res.status === 'timeout' ? new Error('timeout') : res.error ?? new Error('action_failed');
      const kept = prevDraft.length > 0 ? prevDraft : text;
      const unsure = this.store.keepUnanswered(draftId, item, error as Error, kept, box, taken);
      if (!unsure) {
        const written = this.store.draftText(draftId);
        this.store.setDraft(draftId, written.length > 0 && kept.length > 0 ? `${kept}\n\n${written}` : kept || written);
        if (box !== null) box.putBack(taken);
      }
      this.store.setDraftOptions(draftId, hasDraftOptions(options) ? options : undefined);
      this.store.flushDraft(draftId);
      const failure = unsure ? '' : this.store.sendFailureWords(hostId, error, this.lang());
      if (this.firstDraftId === draftId) {
        this.firstDraft = this.store.draftText(draftId);
        this.firstUnsure = this.store.draftIsUnsure(draftId);
        this.sendError = failure;
      }
      if (!unsure) this.store.showToast(failure, '', undefined, 'alert');
    }
  }

  private async archiveCurrentChat(discard: boolean = false): Promise<void> {
    const bot = this.liveBot();
    const chat = this.liveChat();
    if (bot === undefined || chat === undefined || !this.hostConnected()) return;
    this.leaveVoice?.();
    const hostId = this.hostId;
    const owner = this.store.hostWriteGuard(hostId);
    const box = chat.sessionId ? null : this.firstBox;
    const id = this.firstDraftId;
    if (!chat.sessionId && (!box || !id || this.isSendingFirst() || !this.firstDraftCurrent() ||
      !this.store.prepareDraftSend(id))) return;
    const unchanged = box ? this.store.draftGuard(id) : (): boolean => true;
    const current = (): boolean => {
      const live = this.liveChat();
      return owner() && !this.closed && this.hostId === hostId && this.botId === bot.id &&
        this.liveBot()?.createdAt === bot.createdAt && live?.id === chat.id && live.createdAt === chat.createdAt &&
        !live.archived && live.sessionId === chat.sessionId && (!box || (this.firstBox === box &&
          this.firstDraftId === id && !this.isSendingFirst() && this.voice === null && unchanged()));
    };
    if (box && !discard && (this.firstDraft.length > 0 || box.items.length > 0 || this.firstUnsure)) {
      const copy = this.personalCopy();
      showAppAlert(this.getUIContext(), {
        title: botV2Strings(this.lang()).closeEmptyChat,
        message: copy.closeDraftBody,
        primaryButton: { value: copy.keepDraft, action: (): void => {} },
        secondaryButton: { value: botV2Strings(this.lang()).discard, fontColor: this.palette.dangerStrong,
          action: (): void => { void this.archiveCurrentChat(true); } },
      }, current, (): void => { void this.archiveCurrentChat(); });
      return;
    }
    const wasDefault = isBotDefaultChat(bot, chat);
    const title = this.chatDisplayTitle(bot);
    await this.pendingActions.run(
      'chat:archive',
      async (): Promise<void> => {
        if (!current()) return;
        const updated = await this.store.archiveBotChat(hostId, bot.id, chat.id);
        if (!owner() || updated.hostId !== hostId || updated.id !== bot.id || updated.createdAt !== bot.createdAt ||
          !updated.chats) return;
        const s = botV2Strings(this.lang());
        const receipt = updated.chats.find((item: BotChat): boolean => item.id === chat.id);
        if (!receipt) {
          // A blank chat is removed outright. The last blank slot can instead come back unchanged.
          if (!bot.chats?.some((item: BotChat): boolean => item.id === chat.id)) return;
          if (box && unchanged()) {
            if (this.firstBox === box) {
              this.closeFirstDraft();
              this.firstDraft = '';
            }
            this.store.discardClosedBotDraft(id, box);
          }
          this.store.showToast(this.personalCopy().closedChatToast.replace('{title}', title), '', undefined, 'archive');
          if (!this.closed && this.hostId === hostId && this.botId === bot.id && this.currentChatId === chat.id) this.onBack();
          return;
        }
        if (!receipt.archived || receipt.createdAt !== chat.createdAt || receipt.sessionId !== chat.sessionId) return;
        const nextDefault = defaultBotChat(updated);
        const msg = (wasDefault && nextDefault !== undefined && nextDefault.id !== chat.id)
          ? s.archivedDefaultToast
              .replace('{title}', title)
              .replace('{next}', botChatDisplayTitle(nextDefault, undefined, this.lang()))
          : s.archivedToast.replace('{title}', title);
        this.store.showToast(msg, s.undo, (): void => {
          void this.store.restoreBotChatAction(hostId, bot.id, chat.id, this.lang());
        }, 'archive');
        if (!this.closed && hostId === this.hostId && bot.id === this.botId && this.liveChat()?.id === chat.id) this.onBack();
      },
      {
        groupKey: 'chat_action',
        onError: (err: Error, timedOut: boolean): void => {
          this.store.showToast(pendingErrorMessage(err, timedOut, this.lang()), '', undefined, 'alert');
        },
      },
    );
  }

  private async restoreChat(chat: BotChat): Promise<void> {
    if (!this.hostConnected()) return;
    await this.pendingActions.run(
      'chat:restore',
      async (): Promise<void> => {
        await this.store.restoreBotChatAction(this.hostId, this.botId, chat.id, this.lang());
      },
      {
        groupKey: 'chat_action',
        onError: (err: Error, timedOut: boolean): void => {
          this.store.showToast(pendingErrorMessage(err, timedOut, this.lang()), '', undefined, 'alert');
        },
      },
    );
  }

  private async setCurrentAsDefault(): Promise<void> {
    const bot = this.liveBot();
    const chat = this.liveChat();
    if (bot === undefined || chat === undefined || !this.hostConnected()) return;
    await this.pendingActions.run(
      'chat:default',
      async (): Promise<void> => {
        await this.store.setBotDefaultChat(this.hostId, bot.id, chat.id);
        this.store.showToast(
          botV2Strings(this.lang()).nowDefaultChatToast.replace('{title}', this.chatDisplayTitle(bot)),
          '',
          undefined,
          'star-filled',
        );
      },
      {
        groupKey: 'chat_action',
        onError: (err: Error, timedOut: boolean): void => {
          this.store.showToast(pendingErrorMessage(err, timedOut, this.lang()), '', undefined, 'alert');
        },
      },
    );
  }

  private confirmDeleteChat(bot: BotView, chat: BotChat, goBackAfter: boolean): void {
    const s = botV2Strings(this.lang());
    const sessTitle = chat.sessionId !== undefined
      ? this.store.findSession(`${this.hostId}/${chat.sessionId}`)?.title
      : undefined;
    const title = botChatDisplayTitle(chat, sessTitle, this.lang());
    const hostId = this.hostId;
    const botId = bot.id;
    const chatId = chat.id;
    const find = (current: BotView): BotChat | undefined => botChatById(current, chatId);
    showAppAlert(this.getUIContext(), {
      title: s.deleteChatTitle.replace('{title}', title),
      message: s.deleteChatBody.replace('{name}', bot.name),
      primaryButton: { value: s.cancel, action: (): void => {} },
      secondaryButton: {
        value: s.deletePermanently,
        fontColor: this.palette.dangerStrong,
        action: (): void => { void this.performDeleteChat(hostId, bot, chat, goBackAfter); },
      },
    }, (): boolean => !this.closed && this.hostId === hostId && this.botId === botId &&
      this.liveBot() !== undefined && find(this.liveBot()!) !== undefined &&
      (!goBackAfter || this.liveChat()?.id === chatId),
      (): void => {
        const current = this.liveBot();
        if (current === undefined) return;
        const next = find(current);
        if (next !== undefined) this.confirmDeleteChat(current, next, goBackAfter);
      });
  }

  private async performDeleteChat(hostId: string, bot: BotView, chat: BotChat, goBackAfter: boolean): Promise<void> {
    if (!this.hostConnected()) return;
    const wasDefault = isBotDefaultChat(bot, chat);
    const title = botChatDisplayTitle(chat, undefined, this.lang());
    await this.pendingActions.run(
      'chat:delete',
      async (): Promise<void> => {
        const updated = await this.store.deleteBotChat(hostId, bot.id, chat.id);
        const s = botV2Strings(this.lang());
        const nextDefault = defaultBotChat(updated);
        const msg = (wasDefault && nextDefault !== undefined && nextDefault.id !== chat.id)
          ? s.deletedDefaultToast
              .replace('{title}', title)
              .replace('{next}', botChatDisplayTitle(nextDefault, undefined, this.lang()))
          : s.deletedToast.replace('{title}', title);
        this.store.showToast(msg, '', undefined, 'trash');
        if (goBackAfter && !this.closed && this.hostId === hostId && this.botId === bot.id) this.onBack();
      },
      {
        groupKey: 'chat_action',
        onError: (err: Error, timedOut: boolean): void => {
          this.store.showToast(pendingErrorMessage(err, timedOut, this.lang()), '', undefined, 'alert');
        },
      },
    );
  }

  private async submitRename(): Promise<void> {
    const chat = this.liveChat();
    const trimmed = this.renameDraft.trim();
    if (chat === null || chat === undefined || trimmed.length === 0 || !this.hostConnected()) return;
    await this.pendingActions.run(
      'chat:rename',
      async (): Promise<void> => {
        await this.store.renameBotChat(this.hostId, this.botId, chat.id, trimmed);
        this.renameOpen = false;
      },
      {
        groupKey: 'chat_action',
        onError: (err: Error, timedOut: boolean): void => {
          this.store.showToast(pendingErrorMessage(err, timedOut, this.lang()), '', undefined, 'alert');
        },
      },
    );
  }

  @Builder
  private FirstPlusMenu() {
    Menu() {
      if (this.store.canUpload(this.hostId)) {
        MenuItem({ content: botV2Strings(this.lang()).photoLibraryAction })
          .enabled(this.hostConnected() && (this.firstBox?.room ?? 0) > 0)
          .onClick((): void => { void this.pickInitialAttachment('photos'); });
        MenuItem({ content: botV2Strings(this.lang()).takePhotoAction })
          .enabled(this.hostConnected() && (this.firstBox?.room ?? 0) > 0)
          .onClick((): void => { void this.pickInitialAttachment('camera'); });
        MenuItem({ content: botV2Strings(this.lang()).chooseFilesAction })
          .enabled(this.hostConnected() && (this.firstBox?.room ?? 0) > 0)
          .onClick((): void => { void this.pickInitialAttachment('files'); });
      }
      MenuItemGroup() {
        MenuItem({ content: `${botStrings(this.lang()).quickDispatch}…` })
          .enabled(this.hostConnected() && this.liveBot()?.paused !== true)
          .onClick((): void => { this.openQuickDispatch(); });
      }
    }
  }

  private async pickFirstMode(choice: ConfigChoice): Promise<void> {
    if (this.isModeChoiceLocked(choice)) return;
    const current = this.effectiveModeValue();
    if (choice.value === current) return;
    const agent = this.effectiveAgentId();
    if (picksFullAccess(this.modeConfig(), choice.value, current, agent)) {
      const draft = this.firstDraftId;
      if (!await securityLock.mayChooseFullAccess(fullAccessVerifyPrompt(this.lang())) ||
        this.closed || this.firstDraftId !== draft || this.effectiveAgentId() !== agent ||
        this.effectiveModeValue() !== current || this.isModeChoiceLocked(choice)) return;
    }
    this.pickedAgentId = agent;
    this.pickedMode = choice.value;
    this.keepFirstOptions();
  }

  private firstModeMenuItems(): ChoiceMenuItem[] {
    if (this.syncingGroupPermissions()) return [];
    const cfg = this.modeConfig();
    if (cfg === undefined) return [];
    const active = this.effectiveModeValue();
    return cfg.choices.map((choice: ConfigChoice): ChoiceMenuItem => {
      const locked = this.isModeChoiceLocked(choice);
      return {
        key: `mode-${choice.value}`,
        label: wordedText(choice.nameMessage, choice.name, this.lang()) + (locked ? ' 🔒' : ''),
        selected: active === choice.value,
        enabled: !locked,
        action: (): void => {
          if (!locked) {
            void this.pickFirstMode(choice);
          }
        },
      };
    });
  }

  private firstEffortMenuItems(): ChoiceMenuItem[] {
    const cfg = this.effortConfig();
    if (cfg === undefined) return [];
    const activeEffort = this.effectiveEffort();
    return cfg.choices.map((choice: ConfigChoice): ChoiceMenuItem => ({
      key: `eff-${choice.value}`,
      label: wordedText(choice.nameMessage, choice.name, this.lang()),
      selected: activeEffort === choice.value || (activeEffort.length === 0 && cfg.value === choice.value),
      action: (): void => {
        const current = this.effectiveEffort();
        const cfgValue = this.effortConfig()?.value;
        const displayed = current.length > 0 ? current : (typeof cfgValue === 'string' ? cfgValue : '');
        if (choice.value === displayed) return;
        this.pickedAgentId = this.effectiveAgentId();
        this.pickedEffort = choice.value;
        this.keepFirstOptions();
      },
    }));
  }

  @Builder
  private FirstModeMenu() {
    Menu() {
      if (this.modeConfig() !== undefined) {
        ChoiceMenuRows({ items: this.firstModeMenuItems(), lang: this.lang() });
      }
      MenuItemGroup() {
        MenuItem({
          content: this.isOutsideGroupCapped()
            ? botV2Strings(this.lang()).settingsEntriesLink
            : botV2Strings(this.lang()).settingsResourcesLink,
        })
          .onClick((): void => this.onOpenSettings(
            this.hostId,
            this.botId,
            this.isOutsideGroupCapped() ? 'triggers' : 'access',
          ));
      }
    }
  }

  @Builder
  private FirstModelMenu() {
    Menu() {
      ForEach(this.store.hostAgentsByHost[this.hostId] ?? [], (agent: LiveAgent) => {
        MenuItem(ModelMenuItem('', modelNameOnly(agent.name),
          this.effectiveAgentId() === agent.id && this.effectiveModel().length === 0, this.palette))
          .onClick((): void => {
            this.pickedAgentId = agent.id;
            this.pickedModel = '';
            this.pickedEffort = '';
            this.pickedMode = '';
            this.keepFirstOptions();
          });

        ForEach(
          this.store.startModelWords(this.hostId, agent.id),
          (choice: NamedModelChoice) => {
            MenuItem(ModelMenuItem(agent.name, choice.words, this.effectiveAgentId() === agent.id && this.effectiveModel() === choice.value, this.palette))
              .onClick((): void => {
                if (agent.id !== this.effectiveAgentId()) {
                  this.pickedMode = '';
                  this.pickedEffort = '';
                }
                this.pickedAgentId = agent.id;
                this.pickedModel = choice.value;
                const agentOpt = (this.store.agentOptionsByHost[this.hostId] ?? [])
                  .find((o: AgentStartOptions): boolean => o.agentId === agent.id);
                if (agentOpt?.noLevels?.includes(choice.value) === true) {
                  this.pickedEffort = '';
                }
                this.keepFirstOptions();
              });
          },
          (c: NamedModelChoice): string => `${agent.id}::${c.value}`,
        );
      }, (a: LiveAgent): string => a.id);

      if (this.effortConfig() !== undefined && this.effortConfig()!.choices.length > 0) {
        MenuItemGroup({ header: botV2Strings(this.lang()).effortLabel }) {
          ChoiceMenuRows({ items: this.firstEffortMenuItems(), lang: this.lang() });
        }
      }
    }
  }

  private textWidth(text: string, size: number, weight: FontWeight): number {
    const ui = this.getUIContext();
    const measured = ui.getMeasureUtils().measureTextSize({
      textContent: text,
      fontSize: scaledFont(size, this.store.textSizeIndex),
      fontWeight: weight,
      maxLines: 1,
    });
    return Math.ceil(ui.px2vp(Number(measured.width)));
  }

  /** The words or the count on the button for the Bot's tasks, and the width of the marks beside them. */
  private headerButtonWidth(bot: BotView): number {
    const s = botV2Strings(this.lang());
    const waiting = this.totalWaitingCount(bot);
    // Insets of 11 and 10, gaps of 5, and one for the border.
    if (!this.hostConnected()) return 22 + 13 + 5 + this.textWidth(s.statusOffline, 12, FontWeight.Medium);
    if (bot.paused) return 22 + 12 + 5 + this.textWidth(s.statusPaused, 12, FontWeight.Medium);
    if (waiting > 0) return 22 + 7 + 5 + this.textWidth(String(waiting), 12.5, FontWeight.Bold) + 5 + 15;
    const activeCount = this.store.botPageActiveCount(bot);
    if (activeCount > 0) {
      return 22 + 11 + 5 + this.textWidth(String(activeCount), 12.5, FontWeight.Medium) + 5 + 15;
    }
    return 36;
  }

  private headerButtonIconOnly(bot: BotView): boolean {
    if (this.headerWidth <= 0 || this.systemFontScale <= 0) return false;
    return headerButtonIconOnly({
      header: this.headerWidth,
      // Insets, the back arrow with its gap, the picture with its gap, the chevron with its, and the gap before the button.
      taken: 24 + (this.showBackButton ? 46 : 0) + 39 + 15 + 8,
      title: this.textWidth(this.chatDisplayTitle(bot), 15, FontWeight.Medium),
      titleRoom: this.textWidth('一'.repeat(TITLE_CHARS), 15, FontWeight.Medium),
      button: this.headerButtonWidth(bot),
    });
  }

  private currentBotName(): string {
    return this.liveBot()?.name ?? '';
  }

  private currentBotAvatar(): BotAvatar {
    return this.liveBot()?.avatar ?? defaultBotAvatar();
  }

  private currentBotPaused(): boolean {
    return this.liveBot()?.paused === true;
  }

  private currentBotPausedCalls(): BotPausedCall[] {
    return this.liveBot()?.pausedCalls ?? [];
  }

  private currentBotActiveCount(): number {
    const bot = this.liveBot();
    return bot !== undefined ? this.store.botPageActiveCount(bot) : 0;
  }

  private currentBotStatus(): BotStatus {
    const bot = this.liveBot();
    if (bot === undefined) return 'idle';
    return this.totalWaitingCount(bot) > 0 ? 'needs_you' : bot.status;
  }

  private currentTotalWaitingCount(): number {
    const bot = this.liveBot();
    return bot !== undefined ? this.totalWaitingCount(bot) : 0;
  }

  private currentChatDisplayTitle(): string {
    const bot = this.liveBot();
    return bot !== undefined ? this.chatDisplayTitle(bot) : '';
  }

  private currentHeaderButtonIconOnly(): boolean {
    const bot = this.liveBot();
    return bot !== undefined ? this.headerButtonIconOnly(bot) : false;
  }

  private currentFirstModelWords(): ModelWords {
    const bot = this.liveBot();
    return bot !== undefined ? this.firstModelWords() : modelNameOnly('');
  }

  private currentStarterSuggestions(): BotStarterSuggestion[] {
    const bot = this.liveBot();
    if (bot === undefined) return [];
    return botStarterSuggestions(bot, this.hostName(), botActiveChannels(bot, this.store.botChannels), this.lang());
  }

  private starterAppends(idx: number): boolean {
    return idx < 2 && this.isPersonalAssistant();
  }

  private canTapStarter(idx: number): boolean {
    if (this.isSendingFirst() || !this.hostConnected() || this.currentBotPaused()) return false;
    return this.starterAppends(idx) || (this.firstDraft.trim().length === 0 && this.firstTiles.length === 0);
  }

  private tapStarter(item: BotStarterSuggestion, idx: number): void {
    if (!this.canTapStarter(idx)) return;
    if (this.starterAppends(idx)) {
      if (!this.firstDraft.includes(item.text)) {
        this.handleFirstDraftChange(joinDraftText(this.firstDraft, `${item.text}\n`));
      }
    } else {
      void this.sendFirstMessage(item.text, `starter:${item.text}`);
    }
  }

  @Builder
  private NavBar() {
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

      // Tappable Chat Title Switcher
      Row({ space: 9 }) {
        Column() {
          BotAvatarView({
            avatar: this.currentBotAvatar(),
            avatarSize: 30,
            status: this.currentBotStatus(),
            fallbackName: this.currentBotName(),
            ground: this.palette.app,
            botHostId: this.hostId,
            botId: this.botId,
            botUpdatedAt: this.liveBot()?.updatedAt ?? 0,
            customImageUrl: this.store.botAvatarUrl(this.hostId, this.botId),
            palette: this.palette,
            isDark: this.isDark,
            listItem: true,
            reduceMotion: this.store.reduceMotion,
          });
        }
        .grayscale(this.currentBotPaused() ? 0.85 : 0);

        Column({ space: 1 }) {
          Row({ space: 4 }) {
            Text(this.currentChatDisplayTitle())
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .flexShrink(1);
            if (this.isPersonalAssistant()) {
              Text(this.personalCopy().assistantBadge)
                .fontSize(scaledFont(10.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink2)
                .padding({ left: 6, right: 6, top: 1.5, bottom: 1.5 })
                .backgroundColor(this.palette.subtle)
                .borderRadius(999);
            }
            if (this.onAbout) {
              Button() {
                YuyuIcon({ icon: 'chevron-down', iconSize: 11, tint: this.palette.ink3 })
                  .accessibilityLevel('no-hide-descendants');
              }
              .width(32).height(24).padding(0).backgroundColor(Color.Transparent)
              .responseRegion({ x: -8, y: -12, width: 48, height: 48 })
              .accessibilityGroup(true)
              .accessibilityText(botV2Strings(this.lang()).allChats)
              .onClick((): void => { this.switcherOpen = true; });
            } else {
              YuyuIcon({ icon: 'chevron-down', iconSize: 11, tint: this.palette.ink3 }).flexShrink(0);
            }
          }
          // With a width of its own the row shortens a long title; without, the arrow ends up under the button.
          .width('100%')
          .alignItems(VerticalAlign.Center);

          Text(`${this.currentBotName()} · ${this.hostName()}`)
            .fontSize(scaledFont(11.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);
      }
      .layoutWeight(1)
      .alignItems(VerticalAlign.Center)
      .onClick((): void => {
        if (!this.onAbout) this.switcherOpen = true;
        else if (!this.closed && !securityLock.snapshot().locked && this.liveBot()) this.onAbout(this.hostId, this.botId);
      });

      // Top-right Liquid Glass Status Capsule -> BotColumnSheet
      BotStatusCapsuleButton({
        online: this.hostConnected(),
        paused: this.currentBotPaused(),
        waitingCount: this.currentTotalWaitingCount(),
        activeCount: this.currentBotActiveCount(),
        palette: this.palette,
        lang: this.lang(),
        isDark: this.isDark,
        textSizeIndex: this.store.textSizeIndex,
        reduceMotion: this.store.reduceMotion,
        iconOnly: this.currentHeaderButtonIconOnly(),
        onTap: (): void => { this.columnOpen = true; },
      });
    }
    .width('100%')
    .onAreaChange((_old: Area, next: Area): void => { this.headerWidth = Number(next.width); })
    .padding({ left: 12, right: 12, top: Math.max(8, this.topInset + 4), bottom: 8 })
    .backgroundColor(this.palette.app)
    .border({ width: { bottom: 0.5 }, color: this.palette.lineSubtle })
    .alignItems(VerticalAlign.Center);
  }

  @Builder
  private StatusBanners() {
    Column({ space: 0 }) {
      if (this.syncingGroupPermissions() && this.groupSyncFailed()) {
        Text(yuyuUiCopy(this.lang()).botPermissionRetry)
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontColor(this.palette.warning)
          .padding({ left: 14, right: 14, top: 7, bottom: 7 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick((): void => { void this.store.refreshBots(this.hostId); });
      }
      if (this.firstUnsure && this.rawSessionId().length > 0) {
        Text(this.personalCopy().shareSendUnconfirmed).fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontColor(this.palette.warning)
          .padding({ left: 14, right: 14, top: 7, bottom: 7 });
      }
      if (!this.hostConnected()) {
        Row({ space: 7 }) {
          YuyuIcon({ icon: 'wifi-off', iconSize: 14, tint: this.palette.warning });
          Text(botV2Strings(this.lang()).hostOfflineReadOnly.replace('{host}', this.hostName()))
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.warning)
            .layoutWeight(1);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 7, bottom: 7 })
        .backgroundColor(this.palette.warningTint);
      } else if (this.currentBotPaused()) {
        Row({ space: 7 }) {
          YuyuIcon({ icon: 'pause', iconSize: 14, tint: this.palette.warning });
          Text(this.currentBotPausedCalls().length > 0
            ? formatBotCount(
                this.currentBotPausedCalls().length,
                botV2Strings(this.lang()).pausedChatBannerCall,
                botV2Strings(this.lang()).pausedChatBannerCalls,
              )
            : botV2Strings(this.lang()).pausedChatBannerDefault)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.warning)
            .layoutWeight(1)
            .onClick((): void => {
              if (this.currentBotPausedCalls().length > 0) this.pausedCallsOpen = true;
            });
          Row({ space: 4 }) {
            if (this.isSpinning('resume:banner')) {
              TurnDots({
                phase: 'chase',
                color: this.palette.primaryInk,
                dotGridSize: 11,
                reduceMotion: this.store.reduceMotion,
              });
            }
            Text(botStrings(this.lang()).resume)
              .fontSize(scaledFont(11.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.primaryInk);
          }
          .padding({ left: 8, right: 8, top: 3, bottom: 3 })
          .backgroundColor(this.palette.primaryBg)
          .borderRadius(999)
          .opacity(!this.isResuming() ? 1 : 0.6)
          .onClick((): void => {
            if (!this.isResuming()) void this.resumeBot(this.botId, 'banner');
          });
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 7, bottom: 7 })
        .backgroundColor(this.palette.warningTint)
        .alignItems(VerticalAlign.Center);
      }

      if (this.hostConnected() && this.store.isHostSlow(this.hostId)) {
        SlowConnectionBanner({
          notice: this.store.slowNoticeForHost(this.hostId, this.lang()),
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          reduceMotion: this.store.reduceMotion,
        });
      }

      if (this.queuedShares().length > 0) {
        Scroll() {
          Column() {
            BotShareQueueCard({
              store: this.store,
              shares: this.queuedShares(),
              palette: this.palette,
              lang: this.lang(),
            });
          }
          .width('100%')
          .padding({ left: 12, right: 12, top: 8, bottom: 8 });
        }
        .width('100%')
        .constraintSize({ maxHeight: 260 })
        .scrollBar(BarState.Auto);
      }
    }
    .width('100%');
  }

  @Builder
  private BlankChatView() {
    Column({ space: 0 }) {
      Scroll() {
        Column({ space: 0 }) {
          Blank().height(32);
          Column() {
            BotAvatarView({
              avatar: this.currentBotAvatar(),
              avatarSize: 60,
              status: this.currentBotStatus(),
              fallbackName: this.currentBotName(),
              ground: this.palette.app,
              botHostId: this.hostId,
              botId: this.botId,
              botUpdatedAt: this.liveBot()?.updatedAt ?? 0,
              customImageUrl: this.store.botAvatarUrl(this.hostId, this.botId),
              palette: this.palette,
              isDark: this.isDark,
              interactive: true,
              reduceMotion: this.store.reduceMotion,
            });
          }
          .grayscale(this.currentBotPaused() ? 0.85 : 0);

          Row({ space: 6 }) {
            Text(this.currentBotName())
              .fontSize(scaledFont(20, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .flexShrink(1);
            if (this.isPersonalAssistant()) {
              Text(this.personalCopy().assistantBadge)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink2)
                .padding({ left: 8, right: 8, top: 2.5, bottom: 2.5 })
                .backgroundColor(this.palette.subtle)
                .borderRadius(999);
            }
          }
          .alignItems(VerticalAlign.Center)
          .margin({ top: 12 });

          Text(this.isPersonalAssistant()
            ? this.personalCopy().personalEmptyHeadline
            : botV2Strings(this.lang()).blankChatCleanContext.replace('{name}', this.currentBotName()))
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .textAlign(TextAlign.Center)
            .constraintSize({ maxWidth: 300 })
            .margin({ top: 6 });

          if (this.isPersonalAssistant()) {
            if (this.specialistPeers().length > 0) {
              Column({ space: 8 }) {
                Text(this.personalCopy().personalEmptyDelegates)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
                Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.Center }) {
                  ForEach(this.specialistPeers().slice(0, 6), (peer: BotView) => {
                    Row({ space: 5 }) {
                      BotAvatarView({
                        avatar: peer.avatar,
                        avatarSize: 16,
                        fallbackName: peer.name,
                        botHostId: peer.hostId,
                        botId: peer.id,
                        botUpdatedAt: peer.updatedAt,
                        customImageUrl: this.store.botAvatarUrl(peer.hostId, peer.id),
                        palette: this.palette,
                        isDark: this.isDark,
                        quiet: true,
                        reduceMotion: this.store.reduceMotion,
                      });
                      Text(peer.name)
                        .fontSize(scaledFont(12, this.store.textSizeIndex))
                        .fontColor(this.palette.ink2)
                        .maxLines(1);
                    }
                    .padding({ left: 7, right: 9, top: 4, bottom: 4 })
                    .margin({ right: 6, bottom: 6 })
                    .borderRadius(999)
                    .backgroundColor(this.palette.subtle)
                    .border({ width: 0.5, color: this.palette.line });
                  }, (p: BotView): string => p.id);
                }
                .width('100%');
              }
              .width('100%')
              .padding({ left: 22, right: 22, top: 12 });
            } else if (!this.hasOtherBots()) {
              Text(this.personalCopy().personalEmptyNoOtherBots)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .textAlign(TextAlign.Center)
                .constraintSize({ maxWidth: 300 })
                .margin({ top: 8 });
            }
          }

          Column({ space: 7 }) {
            ForEach(
              this.isPersonalAssistant()
                ? this.personalStarters()
                : this.currentStarterSuggestions(),
              (item: BotStarterSuggestion, idx: number) => {
                Row({ space: 9 }) {
                  if (this.isSpinning(`starter:${item.text}`)) {
                    TurnDots({
                      phase: 'chase',
                      color: this.palette.ink2,
                      dotGridSize: 13,
                      reduceMotion: this.store.reduceMotion,
                    });
                  } else {
                    YuyuIcon({ icon: item.icon, iconSize: 15, tint: this.palette.ink3 });
                  }
                  Text(item.text)
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .maxLines(2)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);
                }
                .width('100%')
                .padding({ left: 13, right: 13, top: 11, bottom: 11 })
                .backgroundColor(this.palette.subtle)
                .borderRadius(14)
                .opacity(this.canTapStarter(idx) ? 1 : 0.45)
                .onClick((): void => this.tapStarter(item, idx));
              },
              (item: BotStarterSuggestion): string => item.text,
            );
          }
          .width('100%')
          .padding({ left: 22, right: 22, top: 20, bottom: 20 });
        }
        .width('100%')
        .constraintSize({ maxWidth: 680 })
        .alignItems(HorizontalAlign.Center);
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .scrollBar(BarState.Off);

      if (this.shouldShowApprovalDock()) {
        Column() {
          BotWorkApprovalDock({
            store: this.store,
            items: this.waitingWorkItems(),
            palette: this.palette,
            lang: this.lang(),
            isDark: this.isDark,
            arrival: this.dockPlace.entry,
            onOpenSession: (fid: string): void => this.onOpenSession(fid),
            onReplyInstead: (): void => this.messageBotInstead(),
          });
        }
        .width('100%').constraintSize({ maxWidth: 680 }).padding({ left: 8, right: 8, bottom: 8 + this.bottomInset });
      } else {
        this.FirstComposer();
      }
    }
    .layoutWeight(1)
    .width('100%');
  }

  @Builder
  private FirstComposer() {
    Column({ space: 6 }) {
      if (this.sendError.length > 0 || this.firstUnsure) {
        Text(this.sendError.length > 0 ? this.sendError : sessionStrings(this.lang()).deliveryUnknown)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.sendError.length > 0 ? this.palette.danger : this.palette.warning)
          .padding({ left: 16, right: 16 })
          .width('100%');
      }

      if (this.activeWorkRequest() !== undefined) {
        Column() {
          BotLiveWorkStrip({
            request: this.activeWorkRequest()!,
            palette: this.palette,
            lang: this.lang(),
            textSizeIndex: this.store.textSizeIndex,
            reduceMotion: this.store.reduceMotion,
            activeCount: this.activeWorkRequests().length,
            onTap: (): void => this.openActiveWork(),
          });
        }
        .padding({ left: 12, right: 12 });
      }

      if (!this.hostConnected()) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'wifi-off', iconSize: 15, tint: this.palette.warning });
          Text(botV2Strings(this.lang()).offlineBottomBarText.replace('{host}', this.hostName()))
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .layoutWeight(1);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 12, bottom: 12 })
        .margin({ left: 10, right: 10, bottom: 10 + this.bottomInset })
        .backgroundColor(this.palette.composerCard)
        .borderRadius(20)
        .border({ width: 0.5, color: this.palette.line });
      } else if (this.currentBotPaused()) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'pause', iconSize: 15, tint: this.palette.warning });
          Text(botV2Strings(this.lang()).pausedBottomBarText.replace('{name}', this.currentBotName()))
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .layoutWeight(1);
          Row({ space: 4 }) {
            if (this.isSpinning('resume:bar')) {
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
          .opacity(!this.isResuming() ? 1 : 0.6)
          .onClick((): void => {
            if (!this.isResuming()) void this.resumeBot(this.botId, 'bar');
          });
        }
        .width('100%')
        .padding({ left: 14, right: 12, top: 10, bottom: 10 })
        .margin({ left: 10, right: 10, bottom: 10 + this.bottomInset })
        .backgroundColor(this.palette.composerCard)
        .borderRadius(20)
        .border({ width: 0.5, color: this.palette.line })
        .alignItems(VerticalAlign.Center);
      } else {
        Column({ space: 6 }) {
          if (this.firstTiles.length > 0) {
            AttachmentTray({
              items: this.firstTiles,
              draftHost: this.hostId, draftOwner: this.firstDraftId,
              readUnsupported: this.store.draftImageUnsupported[this.hostId] === true,
              readDraftImage: (host: string, id: string, open: () => boolean): Promise<string | undefined> =>
                this.store.readDraftImage(this.firstDraftId, host, id, open),
              palette: this.palette,
              strings: this.strings,
              textSizeIndex: this.store.textSizeIndex,
              onRemoveAttachment: (key: string): void => {
                this.firstBox?.remove(key);
              },
              onPasteAsText: (key: string): void => this.handlePasteAsText(key),
            });
          }

          TextArea({
            placeholder: this.isPersonalAssistant()
              ? this.personalCopy().personalComposerPlaceholder
              : botV2Strings(this.lang()).botChatPlaceholder.replace('{name}', this.currentBotName()),
            text: this.firstDraft, controller: this.firstEditor,
          })
            .enabled(this.voice === null)
            .onTextSelectionChange((_start: number, end: number): void => { this.firstCaret = end; })
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .placeholderColor(this.palette.faint)
            .backgroundColor(Color.Transparent)
            .padding({ left: 4, right: 4, top: 2, bottom: 2 })
            .constraintSize({ minHeight: 44, maxHeight: 120 })
            .onFocus((): void => { this.writing = true; })
            .onBlur((): void => { this.writing = false; })
            .onDisAppear((): void => { this.writing = false; })
            .onChange((v: string): void => this.handleFirstDraftChange(v));

          if (this.voice !== null) {
            VoiceRecordingBar({
              original: this.voice, target: this.chatInView(),
              palette: this.palette, language: this.strings.language, editor: this.firstEditor,
              draft: (): VoiceDraft => this.voiceDraft(),
              keepAccountVoice: this.store.keepAccountVoice, voiceRevision: this.store.voiceRevision,
              keepVoice: this.keepFirstVoice, connected: this.hostConnected(),
              canSendDirectly: this.canSendFirst(true),
              guardSend: (): () => boolean => this.store.hostWriteGuard(this.hostId),
              onFailure: (issue: VoiceIssue): void => { this.voiceIssue = issue; },
              onDirectSend: (text: string): void => {
                if (!this.closed && this.shownChat === this.chatInView() && this.rawSessionId().length === 0 &&
                  text === this.firstDraft && this.canSendFirst()) void this.sendFirstMessage(text);
              },
              insert: (text: string, caret: number): void => {
                this.firstCaret = caret;
                this.setFirstDraft(text);
              },
              onLeaveReady: (leave: () => void): void => { this.leaveVoice = leave; },
              onClose: (): void => { this.leaveVoice = undefined; this.voice = null; },
            });
          } else if (this.voiceIssue !== null) {
            VoiceErrorBanner({
              issue: this.voiceIssue, palette: this.palette, language: this.strings.language,
              busy: this.isSendingFirst(), onSettings: this.onOpenVoiceSettings,
              onDismiss: (): void => { this.voiceIssue = null; },
              onRetry: (): void => { this.voice = this.voiceDraft(true); },
            });
          }
          Row({ space: 6 }) {
            // + menu: Photos, Camera, Files, Quick dispatch…
            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'plus', iconSize: 16, tint: this.palette.ink })
                .accessibilityLevel('no-hide-descendants');
            }
            .width(32)
            .height(32)
            .borderRadius(16)
            .backgroundColor(this.palette.subtle)
            .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(sessionStrings(this.strings.language).addAttachment)
            .bindMenu(this.FirstPlusMenu);

            // Native Permission Mode picker
            if (this.syncingGroupPermissions()) {
              Text(this.effectiveModeLabel())
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
            } else if (this.modeConfig() !== undefined && this.modeConfig()!.choices.length > 0) {
              Row({ space: 4 }) {
                YuyuIcon({
                  icon: modeIconOf(this.effectiveModeValue(), this.effectiveModeName(), this.effectiveAgentId()),
                  iconSize: 15,
                  tint: isFullAccessMode(this.effectiveModeValue(), this.effectiveModeName(), this.effectiveAgentId())
                    ? this.palette.dangerStrong : this.palette.ink,
                });
                Text(this.effectiveModeLabel())
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(isFullAccessMode(this.effectiveModeValue(), this.effectiveModeName(), this.effectiveAgentId())
                    ? this.palette.dangerStrong : this.palette.ink)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .constraintSize({ maxWidth: 88 });
                YuyuIcon({ icon: 'chevron-down', iconSize: 11, tint: this.palette.ink3 }).flexShrink(0);
              }
              .height(32)
              .padding({ left: 8, right: 7 })
              .borderRadius(16)
              .backgroundColor(this.palette.subtle)
              .bindMenu(this.FirstModeMenu);
            }

            Blank();

            // Agent / Model / Effort chip
            Flex({ alignItems: ItemAlign.Center, space: { main: LengthMetrics.vp(4) } }) {
              ModelNameLine({
                words: this.currentFirstModelWords(),
                textSize: scaledFont(12.5, this.store.textSizeIndex),
                nameColor: this.palette.ink2,
                originColor: this.palette.ink3,
              }).flexShrink(1);
              YuyuIcon({ icon: 'chevron-down', iconSize: 11, tint: this.palette.ink3 }).flexShrink(0);
            }
            .width('auto')
            .height(32)
            .constraintSize({ maxWidth: 120 })
            .flexShrink(1)
            .padding({ left: 9, right: 8 })
            .borderRadius(16)
            .border({ width: 0.5, color: this.palette.line })
            .bindMenu(this.FirstModelMenu);
            if (!this.isSendingFirst()) {
              VoiceButton({
                palette: this.palette, language: this.strings.language,
                onStart: (): void => { this.voiceIssue = null; this.voice = this.voiceDraft(); },
              });
            }
            // Send button
            Stack({ alignContent: Alignment.Center }) {
              if (this.isSpinning('send_first')) {
                TurnDots({
                  phase: 'chase',
                  color: this.palette.onFill,
                  dotGridSize: 15,
                  reduceMotion: this.store.reduceMotion,
                });
              } else {
                YuyuIcon({
                  icon: 'send-up',
                  iconSize: 16,
                  tint: this.canSendFirst() ? this.palette.onFill : this.palette.ink3,
                });
              }
            }
            .width(34)
            .height(34)
            .borderRadius(17)
            .backgroundColor(this.canSendFirst() || this.isSendingFirst() ? this.palette.inkFill : this.palette.subtle)
            .opacity(this.isSendingFirst() && !this.isSpinning('send_first') ? 0.6 : 1)
            .responseRegion({ x: -7, y: -7, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(this.strings.composerSend)
            .onClick((): void => {
              if (this.canSendFirst()) {
                void this.sendFirstMessage(this.firstDraft, 'send_first');
              }
            });
          }
          .visibility(this.voice === null ? Visibility.Visible : Visibility.None)
          .width('100%')
          .alignItems(VerticalAlign.Center);
        }
        .padding({ left: 12, right: 12, top: 10, bottom: 10 })
        .margin({ left: 10, right: 10, bottom: 10 + this.bottomInset })
        .backgroundColor(this.palette.composerCard)
        .borderRadius(22)
        .border({ width: 0.5, color: this.palette.line });
      }
    }
    .width('100%')
    .constraintSize({ maxWidth: 680 })
    .enabled(!this.closingChat());
  }

  private closingChat(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isPending('chat:archive');
  }

  private isOutsideGroupCapped(): boolean {
    const ceiling = this.chatCeiling();
    return this.isOutsideGroup() && ceiling !== '' && ceiling !== 'full';
  }

  private modeFooterNote(): string {
    if (this.syncingGroupPermissions()) return '';
    const s = botV2Strings(this.lang());
    if (this.isOutsideGroupCapped()) {
      const ceiling = this.chatCeiling();
      if (ceiling !== '') {
        return s.outsideGroupModeFooter.replace('{level}', grantLevelTitle(ceiling, this.lang()));
      }
    }
    if (this.isOutsideGroup()) {
      return botOutsideUncappedModeFooter(this.lang());
    }
    return s.botChatModeFooter;
  }

  @Builder
  private RenameModal() {
    if (this.renameOpen) {
      Stack({ alignContent: Alignment.Center }) {
        Scrim({ tint: '#55000000', onBack: (): void => { this.renameOpen = false; } });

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
            .onChange((v: string): void => { this.renameDraft = v; });
          Row({ space: 10 }) {
            Button(botV2Strings(this.lang()).cancel, { type: ButtonType.Normal })
              .layoutWeight(1)
              .height(40)
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .backgroundColor(this.palette.subtle)
              .borderRadius(12)
              .onClick((): void => { this.renameOpen = false; });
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
    // Keep the same editor mounted while the computer reconnects.
    this.ShowBotQuickDispatchSheet(this.dispatchBot);
  }

  private coversVoiceInput(): boolean {
    return this.quickDispatchOpen || this.switcherOpen;
  }

  private openArchivedChats(): void {
    if (this.closed || securityLock.isLocked || this.liveBot() === undefined) return;
    const open = this.onArchivedChats;
    if (open !== undefined) {
      this.switcherOpen = false;
      open(this.hostId, this.botId);
    } else {
      this.archivedOpen = true;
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
  private ShowBotChatSwitcherSheet(initial: BotView | undefined) {
    if (initial !== undefined) {
      BotChatSwitcherSheet({
        store: this.store,
        hostId: this.hostId,
        bot: this.liveBot() ?? initial,
        currentChatId: this.effectiveChatId(),
        palette: this.palette,
        lang: this.lang(),
        isDark: this.isDark,
        onDismiss: (): void => { this.switcherOpen = false; },
        onSelectChat: (cId: string): void => this.switchToChat(cId),
        onNewChat: (): void => { void this.startAndSwitchNewChat(); },
        canFindCurrent: this.resolvedFullSessionId().length > 0,
        canOpenSideChat: this.canOpenSideChat(),
        onOpenArchived: (): void => this.openArchivedChats(),
        onFindCurrent: (): void => this.openChatAction('findInSession'),
        onOpenSideChat: (): void => this.openChatAction('sideChat'),
        onRenameCurrent: (): void => {
          const current = this.liveBot();
          if (current !== undefined) {
            this.renameDraft = this.chatDisplayTitle(current);
            this.renameOpen = true;
          }
        },
        onSetDefaultCurrent: (): void => { void this.setCurrentAsDefault(); },
        onArchiveCurrent: (): void => { void this.archiveCurrentChat(); },
        onDeleteCurrent: (): void => {
          const b = this.liveBot();
          const c = this.liveChat();
          if (b !== undefined && c !== undefined) this.confirmDeleteChat(b, c, true);
        },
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
        onDismiss: (): void => { this.archivedOpen = false; },
        onOpenChat: (cId: string): void => this.switchToChat(cId),
        onRestoreChat: (chat: BotChat): Promise<void> => this.restoreChat(chat),
        onDeleteChat: (chat: BotChat): void => {
          const b = this.liveBot();
          if (b !== undefined) this.confirmDeleteChat(b, chat, false);
        },
      });
    }
  }

  @Builder
  private ShowBotColumnSheet(initial: BotView | undefined) {
    if (initial !== undefined) {
      BotColumnSheet({
        store: this.store,
        hostId: this.hostId,
        bot: this.liveBot() ?? initial,
        palette: this.palette,
        lang: this.lang(),
        isDark: this.isDark,
        showTerminal: this.canOpenTerminal(),
        onDismiss: (): void => { this.columnOpen = false; },
        onOpenTerminal: (): void => { if (this.hostConnected() && this.canOpenTerminal()) this.terminalOf = this.resolvedFullSessionId(); },
        onOpenPanel: (tab: BotPanelTab): void => this.onOpenPanel(this.hostId, this.botId, tab),
        onOpenSettings: (tab: BotSettingsTab): void => this.onOpenSettings(this.hostId, this.botId, tab),
        onOpenSession: (fid: string): void => this.onOpenSession(fid),
        onOpenBot: (hId: string, bId: string): void => this.onOpenBot(hId, bId),
        onOpenChat: (cId: string): void => this.switchToChat(cId),
        onQuickDispatch: (): void => { this.openQuickDispatch(); },
        onOpenPausedCalls: (): void => { this.pausedCallsOpen = true; },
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

  build() {
    Stack({ alignContent: Alignment.Center }) {
      PanelCover({ covered: this.coversVoiceInput(), current: (): boolean => this.coversVoiceInput() });
      Column({ space: 0 }) {
        if (this.liveBot() === undefined || (this.hasSearch() && !this.liveChat()?.sessionId)) {
          Row() {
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
          }
          .width('100%')
          .padding({ left: 12, right: 12, top: Math.max(8, this.topInset + 4) });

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
          if (IOS_PARITY_UI === true && this.onAbout !== undefined) {
            YuyuBotChatHeader({
              store: this.store, hostId: this.hostId, bot: this.liveBot(), hostName: this.hostName(),
              status: this.currentBotStatus(), badge: this.isPersonalAssistant() ? this.personalCopy().assistantBadge : '',
              chatId: this.effectiveChatId(), chatTitle: this.currentChatDisplayTitle(),
              online: this.hostConnected(), waiting: this.currentTotalWaitingCount(), active: this.currentBotActiveCount(),
              palette: this.palette, strings: this.strings, isDark: this.isDark, topInset: this.topInset,
              showBack: this.showBackButton, onBack: (): void => this.onBack(),
              onAbout: (): void => {
                if (!this.closed && !securityLock.isLocked && this.liveBot()) this.onAbout?.(this.hostId, this.botId);
              },
              onSelectChat: (id: string): void => this.switchToChat(id),
              onNewChat: (): void => { void this.startAndSwitchNewChat(); },
              onManageChat: (): void => { this.switcherOpen = true; },
              onArchived: (): void => this.openArchivedChats(),
              onWaiting: this.onWaiting, onTools: (): void => { this.columnOpen = true; },
            });
          } else {
            this.NavBar();
          }
          this.StatusBanners();

          if (this.resolvedFullSessionId().length > 0) {
            Stack({ alignContent: Alignment.Bottom }) {
              Column({ space: 0 }) {
                SessionDetailPage({
                  store: this.store,
                  onOpenVoiceSettings: this.onOpenVoiceSettings,
                  sessionId: this.resolvedFullSessionId(),
                  threadVisit: this.threadVisit,
                  revealRequestId: this.revealRequestId,
                  searchEntryId: this.hasSearch() ? this.searchEntryId : '',
                  searchPos: this.hasSearch() ? this.searchPos : -1,
                  fromParitySearch: this.fromParitySearch && this.hasSearch(),
                  palette: this.palette,
                  strings: this.strings,
                  showBackButton: false,
                  hideHeader: true,
                  hideComposer: this.shouldShowApprovalDock(),
                  contentMaxWidth: 680,
                  botSideChat: this.canOpenSideChat(),
                  externalActionSignal: this.sessionActionSignal,
                  botWork: this.shouldShowApprovalDock() ? undefined : this.activeWorkRequest(),
                  botWorkCount: this.activeWorkRequests().length,
                  onOpenBotWork: (): void => this.openActiveWork(),
                  onWriting: (writing: boolean): void => { this.writing = writing; },
                  isDark: this.isDark,
                  topInset: this.topInset,
                  botChatCeiling: this.chatCeiling(),
                  botPermissionSync: this.syncingGroupPermissions() ? yuyuUiCopy(this.lang()).botPermissionSync : '',
                  botHostVersion: this.hostVersion() ?? '',
                  modeFooterNote: this.modeFooterNote(),
                  modeFooterActionTitle: this.isOutsideGroupCapped()
                    ? botV2Strings(this.lang()).settingsEntriesLink
                    : botV2Strings(this.lang()).settingsResourcesLink,
                  onModeFooterAction: (): void => this.onOpenSettings(
                    this.hostId,
                    this.botId,
                    this.isOutsideGroupCapped() ? 'triggers' : 'access',
                  ),
                  onOpenBotMemory: (): void => this.onOpenPanel(this.hostId, this.botId, 'memory'),
                  onOpenBotTasks: (hId: string, bId: string, reqId?: string): void =>
                    this.onOpenPanel(hId, bId, 'tasks', reqId),
                  onOpenNewBot: (hId: string, prefill: NewBotPrefill): void => this.onOpenNewBot(hId, prefill),
                  onOpenSession: (fid: string): void => this.onOpenSession(fid),
                  onOpenMcpServer: this.onOpenMcpServer,
                  onOpenRoutine: this.onOpenRoutine,
                  onOpenTask: this.onOpenTask,
                  onOpenTaskDocument: this.onOpenTaskDocument,
                  onOpenBot: (hId: string, bId: string): void => this.onOpenBot(hId, bId),
                  onOpenBotChat: (hId: string, bId: string, cId: string, quote?: string): void =>
                    this.onOpenBotChat(hId, bId, cId, quote),
                  onOpenUsage: (hId: string): void => this.onOpenUsage(hId),
                });
              }
              .width('100%')
              .height('100%');

              if (this.shouldShowApprovalDock()) {
                Column() {
                  BotWorkApprovalDock({
                    store: this.store,
                    items: this.waitingWorkItems(),
                    palette: this.palette,
                    lang: this.lang(),
                    isDark: this.isDark,
                    arrival: this.dockPlace.entry,
                    onOpenSession: (fid: string): void => this.onOpenSession(fid),
                    onReplyInstead: (): void => this.messageBotInstead(),
                  });
                }
                .width('100%').constraintSize({ maxWidth: 680 }).padding({ left: 8, right: 8, bottom: 8 + this.bottomInset });
              }
            }
            .layoutWeight(1)
            .width('100%')
            // The chat may get its session while this page is open, such as after a first message with no answer.
            .onAppear((): void => this.syncSessionAndVisibility());
          } else {
            this.BlankChatView();
          }
        }
      }
      .width('100%')
      .height('100%');

      if (this.switcherOpen && this.liveBot() !== undefined) {
        this.ShowBotChatSwitcherSheet(this.liveBot());
      }

      if (this.archivedOpen && this.liveBot() !== undefined) {
        this.ShowBotArchivedChatsView(this.liveBot());
      }

      if (this.columnOpen && this.liveBot() !== undefined) {
        this.ShowBotColumnSheet(this.liveBot());
      }

      if (this.terminalOf.length > 0) {
        Column() {
          SurfacesPage({
            store: this.store,
            hostId: this.hostId,
            sessionId: this.terminalOf,
            projectPath: this.terminalFolder(),
            initialFocus: 'terminal',
            palette: this.palette,
            language: this.lang(),
            isDark: this.isDark,
            botChat: true,
            onClose: (): void => { this.terminalOf = ''; },
            onReferenceInConversation: (snippet: string): void => this.referInMessage(snippet),
          });
        }
        .width('100%')
        .height('100%')
        .padding({ top: this.topInset, bottom: this.bottomInset })
        .backgroundColor(this.palette.app);
      }

      if (this.pausedCallsOpen && this.liveBot() !== undefined) {
        this.ShowBotPausedCallsSheet(this.liveBot());
      }

      this.RenameModal();
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.app)
    .bindSheet($$this.quickDispatchOpen, this.QuickDispatchSheetBuilder, {
      detents: [SheetSize.LARGE],
      dragBar: true,
      showClose: false,
      backgroundColor: this.palette.app,
    });
  }
}
