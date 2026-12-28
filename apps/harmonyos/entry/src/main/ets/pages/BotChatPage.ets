// Bots A·V Chat screen — 1:1 port of Kettu for iOS BotChatView.swift (PRs #214, #222):
// - Liquid Glass NavBar with tappable chat title switcher (BotChatSwitcherSheet) and top-right
//   BotStatusCapsuleButton opening BotColumnSheet.
// - Blank chat: clean-context header, starter suggestions, initial-chat AttachmentDraft + AttachmentTray
//   (Photo library / Take photo / Choose files / long-paste >10k chars + Quick dispatch…), native Permission Mode
//   and Agent/Model/Effort pickers, and paused/offline read-only bottom bar.
// - Active chat: embeds SessionDetailPage with BotLiveWorkStrip and BotWorkApprovalDock.
// - Visibility & unread sync via store.botAppear / store.botDisappear.

import { showAppAlert } from '../state/AppAlert';
import { securityLock } from '../state/SecurityLockStore';
import { fullAccessVerifyPrompt } from '../yuyu/YuyuNewBotText';
import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import {
  botActiveChannels,
  botChatById,
  botChatCeiling,
  defaultBotChat,
  isBotChatOutsideGroup,
  isBotDefaultChat,
  isBotPermissionModeAllowed,
  picksFullAccess,
  routableBots,
  utf8Encode,
  wordedText,
} from '@yuyu/kit';
import type {
  BotChat,
  BotChatStart,
  BotGrantLevel,
  BotRequest,
  BotView,
  ConfigChoice,
  QueuedBotShare,
  SessionConfig,
  SessionSummary,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { firstMessageDraftId } from '../state/ComposerDrafts';
import type { DraftOptions } from '../state/ComposerDrafts';
import type { VoiceDraft, VoiceIssue } from '../state/VoiceInputController';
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
import { SessionDetailPage } from './SessionDetailPage';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { pendingErrorMessage } from '../yuyu/YuyuPendingText';
import { BackArrow, PanelCover } from '../components/BackStep';
import { Scrim } from '../components/Scrim';

let botChatScreenSeq: number = 0;
const LONG_PASTE_THRESHOLD: number = 10000;

@Component
export struct BotChatPage {
  private closed: boolean = false;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink @Watch('onStoreChanged') store: AppStore;
  @Prop hostId: string;
  @Prop @Watch('onTargetChanged') botId: string;
  @Prop @Watch('onTargetChanged') chatId: string = 'main';
  @Prop draftQuote: string = '';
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
  @State quickDispatchOpen: boolean = false;
  @State pausedCallsOpen: boolean = false;
  @State switcherOpen: boolean = false;
  @State archivedOpen: boolean = false;
  @State columnOpen: boolean = false;
  @State renameOpen: boolean = false;
  @State renameDraft: string = '';
  @State findActionSignal: string = '';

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
  private findActionSeq: number = 0;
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

  onBack: () => void = () => {};
  onOpenSession: (fullSessionId: string) => void = () => {};
  onOpenTask?: (hostId: string, taskId: string) => void;
  onOpenTaskDocument?: (hostId: string, artifactId: string, version: number, title: string) => void;
  onOpenBot: (hostId: string, botId: string) => void = () => {};
  onOpenBotChat: (hostId: string, botId: string, chatId: string, draftQuote?: string) => void = () => {};
  onOpenPanel: (hostId: string, botId: string, tab: BotPanelTab, requestId?: string) => void = () => {};
  onOpenSettings: (hostId: string, botId: string, tab: BotSettingsTab) => void = () => {};
  onOpenNewBot: (hostId: string, prefill: NewBotPrefill) => void = () => {};
  onOpenUsage: (hostId: string) => void = () => {};

  private voiceDraft(systemOnce: boolean = false): VoiceDraft {
    return { target: this.chatInView(), text: this.firstDraft, caret: this.firstCaret, systemOnce };
  }

  aboutToAppear(): void {
    botChatScreenSeq += 1;
    this.screenId = `bot-chat-${botChatScreenSeq}`;
    this.currentChatId = this.chatId.length > 0 ? this.chatId : 'main';
    this.shownChat = this.chatInView();
    this.seedDefaultsFromBot();
    this.restoreFirstDraft();
    this.syncSessionAndVisibility();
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
    return this.pendingActions.isGroupPending('resume');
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
        await this.store.setBotPaused(this.hostId, botId, false);
      },
      {
        groupKey: 'resume',
        onError: (err: Error, timedOut: boolean): void => {
          this.store.showToast(pendingErrorMessage(err, timedOut, this.lang()), '', undefined, 'alert');
        },
      },
    );
  }

  onTargetChanged(): void {
    this.currentChatId = this.chatId.length > 0 ? this.chatId : 'main';
    this.resetForChatSwitch();
  }

  private resetForChatSwitch(): void {
    this.voiceIssue = null;
    this.shownChat = this.chatInView();
    this.closeFirstDraft();
    this.sendError = '';
    this.messageInstead = false;
    this.activeSessionId = '';
    this.appliedDraftQuote = '';
    this.findActionSignal = '';
    this.seedDefaultsFromBot();
    this.restoreFirstDraft();
    this.syncSessionAndVisibility();
  }

  private restoreFirstDraft(): void {
    this.firstDraftCurrent = this.store.firstSendGuard(this.hostId);
    const id = this.store.firstDraftKey(firstMessageDraftId(this.hostId, this.botId, this.effectiveChatId()));
    this.firstDraftId = id;
    this.firstCaret = -1;
    const options = this.store.draftOptions(id);
    this.firstDraft = this.store.draftText(id);
    if (options !== undefined) {
      this.pickedAgentId = options.agentId ?? this.pickedAgentId;
      this.pickedModel = options.model ?? '';
      this.pickedEffort = options.effort ?? '';
      this.pickedMode = options.mode ?? '';
    }
    this.firstBox = this.store.openDraftBox(id, this.hostId, this.firstTilesChanged);
    this.firstTiles = this.firstBox.items.slice();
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
    return { agentId: this.pickedAgentId, model: this.pickedModel, effort: this.pickedEffort, mode: this.pickedMode };
  }

  private keepFirstOptions(): void {
    if (this.firstDraftId.length > 0 && this.firstDraftCurrent()) {
      this.store.setDraftOptions(this.firstDraftId, this.firstOptions());
    }
  }

  private switchToChat(nextChatId: string): void {
    if (nextChatId === this.currentChatId) return;
    this.currentChatId = nextChatId;
    this.resetForChatSwitch();
  }

  private openFindInChat(): void {
    if (this.resolvedFullSessionId().length === 0) return;
    this.findActionSeq += 1;
    this.findActionSignal = `${this.findActionSeq}:findInSession`;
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
    return defaultBotChat(bot);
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
    return this.liveChat()?.sessionId || this.activeSessionId;
  }

  private resolvedFullSessionId(): string {
    const raw = this.rawSessionId();
    return raw.length > 0 ? `${this.hostId}/${raw}` : '';
  }

  private liveSessionSummary(): SessionSummary | undefined {
    const full = this.resolvedFullSessionId();
    return full.length > 0 ? this.store.findSession(full) : undefined;
  }

  private seedDefaultsFromBot(): void {
    const bot = this.liveBot();
    if (bot === undefined) return;
    this.pickedAgentId = bot.agentId;
    this.pickedModel = bot.model ?? '';
    this.pickedEffort = bot.effort ?? '';
    this.pickedMode = '';
  }

  private syncSessionAndVisibility(): void {
    const raw = this.rawSessionId();
    const fullId = this.resolvedFullSessionId();
    if (this.screenId.length > 0) {
      const tracked = raw.length > 0 ? raw : undefined;
      this.store.botAppear(this.hostId, this.screenId, this.botId, tracked);
      this.lastTrackedSessionId = raw;
    }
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

  onStoreChanged(): void {
    // The same chat ID can refer to a different account after sign-in.
    if (this.shownChat.length > 0 && (!this.firstDraftCurrent() ||
      (this.liveBot() !== undefined && this.chatInView() !== this.shownChat))) {
      this.resetForChatSwitch();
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

  private isPersonalAssistant(bot: BotView): boolean {
    return this.store.isPersonalBot(bot);
  }

  private queuedShares(): QueuedBotShare[] {
    return this.store.offlineBotShares.filter((share: QueuedBotShare): boolean =>
      share.hostId === this.hostId && share.botId === this.botId);
  }

  private personalCopy(): YuyuPersonalAgentCopy {
    return personalAgentCopy(this.lang());
  }

  private specialistPeers(bot: BotView): BotView[] {
    return routableBots(this.store.botsInHomeOrder(), this.hostId, bot.id);
  }

  private hasOtherBots(bot: BotView): boolean {
    return this.store.bots.some((other: BotView): boolean => other.hostId === this.hostId && other.id !== bot.id);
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
    const activeModel = this.pickedModel.length > 0 ? this.pickedModel : String(this.modelConfig()?.value ?? '');
    if (activeModel.length > 0 && opt.noLevels !== undefined && opt.noLevels.includes(activeModel)) {
      return undefined;
    }
    return opt.config.find((c: SessionConfig): boolean => c.category === 'thought_level');
  }

  private isOutsideGroup(): boolean {
    const chat = this.liveChat();
    return chat !== undefined && isBotChatOutsideGroup(chat);
  }

  private chatCeiling(): BotGrantLevel | '' {
    const bot = this.liveBot();
    const chat = this.liveChat();
    if (bot === undefined || chat === undefined) return '';
    if (!isBotChatOutsideGroup(chat)) return '';
    return botChatCeiling(bot, chat);
  }

  private effectiveModeValue(): string {
    if (this.pickedMode.length > 0) return this.pickedMode;
    const cfg = this.modeConfig();
    if (cfg !== undefined && typeof cfg.value === 'string') return cfg.value;
    return '';
  }

  private effectiveModeName(): string {
    const cfg = this.modeConfig();
    const val = this.effectiveModeValue();
    if (cfg !== undefined) {
      const hit = cfg.choices.find((c: ConfigChoice): boolean => c.value === val);
      if (hit !== undefined) return hit.name;
    }
    return val.length > 0 ? val : botV2Strings(this.lang()).permissionMode;
  }

  /** The name as shown; the icon and full access go by the computer's own. */
  private effectiveModeLabel(): string {
    const val = this.effectiveModeValue();
    const hit = this.modeConfig()?.choices.find((c: ConfigChoice): boolean => c.value === val);
    return wordedText(hit?.nameMessage, this.effectiveModeName(), this.lang());
  }

  private isModeChoiceLocked(choice: ConfigChoice): boolean {
    const ceiling = this.chatCeiling();
    if (ceiling === '' || ceiling === 'full') return false;
    return !isBotPermissionModeAllowed(this.effectiveAgentId(), choice.value, ceiling);
  }

  private firstModelLabel(bot: BotView): string {
    const activeModel = this.pickedModel.length > 0 ? this.pickedModel : (bot.model ?? '');
    if (activeModel.length > 0) {
      const formatted = this.store.formatModelChoiceLabel(this.hostId, this.effectiveAgentId(), activeModel);
      if (formatted !== null) return formatted;
    }
    return this.store.agentNameForHost(this.hostId, this.effectiveAgentId());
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
    if (this.isSendingFirst() || !this.hostConnected() || this.liveBot()?.paused === true) return false;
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
      this.store.showToast((error as Error).message, '', undefined, 'alert');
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
    const start: BotChatStart = {
      agentId: this.effectiveAgentId().length > 0 ? this.effectiveAgentId() : undefined,
      model: this.pickedModel.length > 0 ? this.pickedModel : undefined,
      effort: this.pickedEffort.length > 0 && this.effortConfig() !== undefined ? this.pickedEffort : undefined,
      mode: this.pickedMode.length > 0 ? this.pickedMode : undefined,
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
      this.store.setDraftOptions(draftId, options);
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

  private async archiveCurrentChat(): Promise<void> {
    const bot = this.liveBot();
    const chat = this.liveChat();
    if (bot === undefined || chat === undefined || !this.hostConnected()) return;
    const wasDefault = isBotDefaultChat(bot, chat);
    const title = this.chatDisplayTitle(bot);
    await this.pendingActions.run(
      'chat:archive',
      async (): Promise<void> => {
        const updated = await this.store.archiveBotChat(this.hostId, bot.id, chat.id);
        const s = botV2Strings(this.lang());
        const nextDefault = defaultBotChat(updated);
        const msg = (wasDefault && nextDefault !== undefined && nextDefault.id !== chat.id)
          ? s.archivedDefaultToast
              .replace('{title}', title)
              .replace('{next}', botChatDisplayTitle(nextDefault, undefined, this.lang()))
          : s.archivedToast.replace('{title}', title);
        this.store.showToast(msg, s.undo, (): void => {
          void this.store.restoreBotChat(this.hostId, bot.id, chat.id).catch(() => {});
        }, 'archive');
        this.onBack();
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
        await this.store.restoreBotChat(this.hostId, this.botId, chat.id);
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
          .onClick((): void => { this.quickDispatchOpen = true; });
      }
    }
  }

  private async pickFirstMode(choice: ConfigChoice): Promise<void> {
    if (this.isModeChoiceLocked(choice)) return;
    const current = this.effectiveModeValue();
    if (picksFullAccess(this.modeConfig(), choice.value, current)) {
      const draft = this.firstDraftId;
      const agent = this.effectiveAgentId();
      if (!await securityLock.mayChooseFullAccess(fullAccessVerifyPrompt(this.lang())) ||
        this.firstDraftId !== draft || this.effectiveAgentId() !== agent ||
        this.effectiveModeValue() !== current || this.isModeChoiceLocked(choice)) return;
    }
    this.pickedMode = choice.value;
    this.keepFirstOptions();
  }

  @Builder
  private FirstModeMenu() {
    Menu() {
      if (this.modeConfig() !== undefined) {
        ForEach(this.modeConfig()!.choices, (choice: ConfigChoice) => {
          MenuItem({
            content: (this.effectiveModeValue() === choice.value ? '✓ ' : '') +
              wordedText(choice.nameMessage, choice.name, this.lang()) +
              (this.isModeChoiceLocked(choice) ? ' 🔒' : ''),
          })
            .enabled(!this.isModeChoiceLocked(choice))
            .onClick((): void => { void this.pickFirstMode(choice); });
        }, (c: ConfigChoice): string => `mode-${c.value}`);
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
        MenuItem({
          content: (this.effectiveAgentId() === agent.id && this.pickedModel.length === 0 ? '✓ ' : '') + agent.name,
        })
          .onClick((): void => {
            this.pickedAgentId = agent.id;
            this.pickedModel = '';
            this.pickedEffort = '';
            this.pickedMode = '';
            this.keepFirstOptions();
          });

        ForEach(
          ((this.store.agentOptionsByHost[this.hostId] ?? [])
            .find((o: AgentStartOptions): boolean => o.agentId === agent.id)
            ?.config.find((c): boolean => c.category === 'model')?.choices) ?? [],
          (choice: ConfigChoice) => {
            MenuItem({
              content: (this.effectiveAgentId() === agent.id && this.pickedModel === choice.value ? '✓ ' : '') +
                `${agent.name} · ${choice.name}`,
            })
              .onClick((): void => {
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
          (c: ConfigChoice): string => `${agent.id}::${c.value}`,
        );
      }, (a: LiveAgent): string => a.id);

      if (this.effortConfig() !== undefined && this.effortConfig()!.choices.length > 0) {
        MenuItemGroup({ header: botV2Strings(this.lang()).effortLabel }) {
          ForEach(this.effortConfig()!.choices, (choice: ConfigChoice) => {
            MenuItem({
              content: ((this.pickedEffort === choice.value || (this.pickedEffort.length === 0 && this.effortConfig()!.value === choice.value)) ? '✓ ' : '') +
                choice.name,
            })
              .onClick((): void => {
                this.pickedEffort = choice.value;
                this.keepFirstOptions();
              });
          }, (c: ConfigChoice): string => `eff-${c.value}`);
        }
      }
    }
  }

  @Builder
  private NavBar(bot: BotView) {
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
        .onClick((): void => this.onBack());
      }

      // Tappable Chat Title Switcher
      Row({ space: 9 }) {
        Column() {
          BotAvatarView({
            avatar: bot.avatar,
            avatarSize: 30,
            status: this.totalWaitingCount(bot) > 0 ? 'needs_you' : bot.status,
            fallbackName: bot.name,
            ground: this.palette.app,
            botHostId: this.hostId,
            botId: bot.id,
            botUpdatedAt: bot.updatedAt,
            customImageUrl: this.store.botAvatarUrl(this.hostId, bot.id),
            palette: this.palette,
            isDark: this.isDark,
            listItem: true,
            reduceMotion: this.store.reduceMotion,
          });
        }
        .grayscale(bot.paused ? 0.85 : 0);

        Column({ space: 1 }) {
          Row({ space: 4 }) {
            Text(this.chatDisplayTitle(bot))
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .flexShrink(1);
            if (this.isPersonalAssistant(bot)) {
              Text(this.personalCopy().assistantBadge)
                .fontSize(scaledFont(10.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control)
                .padding({ left: 6, right: 6, top: 1.5, bottom: 1.5 })
                .backgroundColor(this.palette.controlTint)
                .borderRadius(999);
            }
            YuyuIcon({ icon: 'chevron-down', iconSize: 11, tint: this.palette.ink3 });
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);

          Text(`${bot.name} · ${this.hostName()}`)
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
      .onClick((): void => { this.switcherOpen = true; });

      // Top-right Liquid Glass Status Capsule -> BotColumnSheet
      BotStatusCapsuleButton({
        online: this.hostConnected(),
        paused: bot.paused,
        waitingCount: this.totalWaitingCount(bot),
        activeCount: this.store.botPageActiveCount(bot),
        palette: this.palette,
        lang: this.lang(),
        isDark: this.isDark,
        textSizeIndex: this.store.textSizeIndex,
        reduceMotion: this.store.reduceMotion,
        onTap: (): void => { this.columnOpen = true; },
      });
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: Math.max(8, this.topInset + 4), bottom: 8 })
    .backgroundColor(this.palette.app)
    .border({ width: { bottom: 0.5 }, color: this.palette.lineSubtle })
    .alignItems(VerticalAlign.Center);
  }

  @Builder
  private StatusBanners(bot: BotView) {
    Column({ space: 0 }) {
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
      } else if (bot.paused) {
        Row({ space: 7 }) {
          YuyuIcon({ icon: 'pause', iconSize: 14, tint: this.palette.warning });
          Text((bot.pausedCalls ?? []).length > 0
            ? botV2Strings(this.lang()).pausedChatBannerCalls.replace('{n}', String((bot.pausedCalls ?? []).length))
            : botV2Strings(this.lang()).pausedChatBannerDefault)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.warning)
            .layoutWeight(1)
            .onClick((): void => {
              if ((bot.pausedCalls ?? []).length > 0) this.pausedCallsOpen = true;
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
            if (!this.isResuming()) void this.resumeBot(bot.id, 'banner');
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
  private BlankChatView(bot: BotView) {
    Column({ space: 0 }) {
      Scroll() {
        Column({ space: 0 }) {
          Blank().height(32);
          Column() {
            BotAvatarView({
              avatar: bot.avatar,
              avatarSize: 60,
              status: this.totalWaitingCount(bot) > 0 ? 'needs_you' : bot.status,
              fallbackName: bot.name,
              ground: this.palette.app,
              botHostId: this.hostId,
              botId: bot.id,
              botUpdatedAt: bot.updatedAt,
              customImageUrl: this.store.botAvatarUrl(this.hostId, bot.id),
              palette: this.palette,
              isDark: this.isDark,
              interactive: true,
              reduceMotion: this.store.reduceMotion,
            });
          }
          .grayscale(bot.paused ? 0.85 : 0);

          Row({ space: 6 }) {
            Text(bot.name)
              .fontSize(scaledFont(20, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .flexShrink(1);
            if (this.isPersonalAssistant(bot)) {
              Text(this.personalCopy().assistantBadge)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control)
                .padding({ left: 8, right: 8, top: 2.5, bottom: 2.5 })
                .backgroundColor(this.palette.controlTint)
                .borderRadius(999);
            }
          }
          .alignItems(VerticalAlign.Center)
          .margin({ top: 12 });

          Text(this.isPersonalAssistant(bot)
            ? this.personalCopy().personalEmptyHeadline
            : botV2Strings(this.lang()).blankChatCleanContext.replace('{name}', bot.name))
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .textAlign(TextAlign.Center)
            .constraintSize({ maxWidth: 300 })
            .margin({ top: 6 });

          if (this.isPersonalAssistant(bot)) {
            if (this.specialistPeers(bot).length > 0) {
              Column({ space: 8 }) {
                Text(this.personalCopy().personalEmptyDelegates)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
                Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.Center }) {
                  ForEach(this.specialistPeers(bot).slice(0, 6), (peer: BotView) => {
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
            } else if (!this.hasOtherBots(bot)) {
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
              this.isPersonalAssistant(bot)
                ? this.personalStarters()
                : botStarterSuggestions(bot, this.hostName(), botActiveChannels(bot, this.store.botChannels), this.lang()),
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
                .opacity(!this.isSendingFirst() && this.hostConnected() && !bot.paused ? 1 : 0.45)
                .onClick((): void => {
                  if (this.isSendingFirst() || !this.hostConnected() || bot.paused) return;
                  if (this.isPersonalAssistant(bot) && idx < 2) {
                    if (!this.firstDraft.includes(item.text)) {
                      this.handleFirstDraftChange(joinDraftText(this.firstDraft, `${item.text}\n`));
                    }
                  } else {
                    void this.sendFirstMessage(item.text, `starter:${item.text}`);
                  }
                });
              },
              (item: BotStarterSuggestion): string => item.text,
            );
          }
          .width('100%')
          .padding({ left: 22, right: 22, top: 20, bottom: 20 });
        }
        .width('100%')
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
            onOpenSession: (fid: string): void => this.onOpenSession(fid),
            onReplyInstead: (): void => { this.messageInstead = true; },
          });
        }
        .padding({ left: 8, right: 8, bottom: 8 + this.bottomInset });
      } else {
        this.FirstComposer(bot);
      }
    }
    .layoutWeight(1)
    .width('100%');
  }

  @Builder
  private FirstComposer(bot: BotView) {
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
      } else if (bot.paused) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'pause', iconSize: 15, tint: this.palette.warning });
          Text(botV2Strings(this.lang()).pausedBottomBarText.replace('{name}', bot.name))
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
            if (!this.isResuming()) void this.resumeBot(bot.id, 'bar');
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
            placeholder: this.isPersonalAssistant(bot)
              ? this.personalCopy().personalComposerPlaceholder
              : botV2Strings(this.lang()).botChatPlaceholder.replace('{name}', bot.name),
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
            .onChange((v: string): void => this.handleFirstDraftChange(v));

          if (this.voice !== null) {
            VoiceRecordingBar({
              original: this.voice, target: this.chatInView(),
              palette: this.palette, language: this.strings.language, editor: this.firstEditor,
              draft: (): VoiceDraft => this.voiceDraft(),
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
              onClose: (): void => { this.voice = null; },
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
              YuyuIcon({ icon: 'plus', iconSize: 16, tint: this.palette.ink });
            }
            .width(32)
            .height(32)
            .borderRadius(16)
            .backgroundColor(this.palette.subtle)
            .bindMenu(this.FirstPlusMenu);

            // Native Permission Mode picker
            if (this.modeConfig() !== undefined && this.modeConfig()!.choices.length > 0) {
              Row({ space: 4 }) {
                YuyuIcon({
                  icon: modeIconOf(this.effectiveModeValue(), this.effectiveModeName()),
                  iconSize: 15,
                  tint: isFullAccessMode(this.effectiveModeValue(), this.effectiveModeName())
                    ? this.palette.dangerStrong : this.palette.ink,
                });
                Text(this.effectiveModeLabel())
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(isFullAccessMode(this.effectiveModeValue(), this.effectiveModeName())
                    ? this.palette.dangerStrong : this.palette.ink)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .constraintSize({ maxWidth: 88 });
                YuyuIcon({ icon: 'chevron-down', iconSize: 11, tint: this.palette.ink3 });
              }
              .height(32)
              .padding({ left: 8, right: 7 })
              .borderRadius(16)
              .backgroundColor(this.palette.subtle)
              .bindMenu(this.FirstModeMenu);
            }

            Blank();

            // Agent / Model / Effort chip
            Row({ space: 4 }) {
              Text(this.firstModelLabel(bot))
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink2)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
              YuyuIcon({ icon: 'chevron-down', iconSize: 11, tint: this.palette.ink3 });
            }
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
    .width('100%');
  }

  private isOutsideGroupCapped(): boolean {
    const ceiling = this.chatCeiling();
    return this.isOutsideGroup() && ceiling !== '' && ceiling !== 'full';
  }

  private modeFooterNote(): string {
    const s = botV2Strings(this.lang());
    if (this.isOutsideGroupCapped()) {
      const ceiling = this.chatCeiling();
      if (ceiling !== '') {
        return s.outsideGroupModeFooter.replace('{level}', grantLevelTitle(ceiling, this.lang()));
      }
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
    if (this.liveBot() !== undefined) {
      BotQuickDispatchSheet({
        store: this.store,
        hostId: this.hostId,
        bot: this.liveBot()!,
        palette: this.palette,
        lang: this.lang(),
        isDark: this.isDark,
        onClose: (): void => { this.quickDispatchOpen = false; },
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

  private coversVoiceInput(): boolean {
    return this.quickDispatchOpen || this.switcherOpen;
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      PanelCover({ covered: this.coversVoiceInput(), current: (): boolean => this.coversVoiceInput() });
      Column({ space: 0 }) {
        if (this.liveBot() === undefined) {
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
          this.NavBar(this.liveBot()!);
          this.StatusBanners(this.liveBot()!);

          if (this.resolvedFullSessionId().length > 0) {
            Stack({ alignContent: Alignment.Bottom }) {
              Column({ space: 0 }) {
                SessionDetailPage({
                  store: this.store,
                  onOpenVoiceSettings: this.onOpenVoiceSettings,
                  sessionId: this.resolvedFullSessionId(),
                  revealRequestId: this.revealRequestId,
                  palette: this.palette,
                  strings: this.strings,
                  showBackButton: false,
                  hideHeader: true,
                  hideComposer: this.shouldShowApprovalDock(),
                  externalActionSignal: this.findActionSignal,
                  isDark: this.isDark,
                  topInset: this.topInset,
                  botChatCeiling: this.chatCeiling(),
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
                    onOpenSession: (fid: string): void => this.onOpenSession(fid),
                    onReplyInstead: (): void => { this.messageInstead = true; },
                  });
                }
                .padding({ left: 8, right: 8, bottom: 8 + this.bottomInset });
              } else if (this.activeWorkRequest() !== undefined) {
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
                .padding({ left: 12, right: 12, bottom: 132 + this.bottomInset })
                .hitTestBehavior(HitTestMode.Transparent);
              }
            }
            .layoutWeight(1)
            .width('100%')
            // The chat may get its session while this page is open, such as after a first message with no answer.
            .onAppear((): void => this.syncSessionAndVisibility());
          } else {
            this.BlankChatView(this.liveBot()!);
          }
        }
      }
      .width('100%')
      .height('100%');

      if (this.switcherOpen && this.liveBot() !== undefined) {
        BotChatSwitcherSheet({
          store: this.store,
          hostId: this.hostId,
          bot: this.liveBot()!,
          currentChatId: this.effectiveChatId(),
          palette: this.palette,
          lang: this.lang(),
          isDark: this.isDark,
          onDismiss: (): void => { this.switcherOpen = false; },
          onSelectChat: (cId: string): void => this.switchToChat(cId),
          onNewChat: (): void => { void this.startAndSwitchNewChat(); },
          canFindCurrent: this.resolvedFullSessionId().length > 0,
          onOpenArchived: (): void => { this.archivedOpen = true; },
          onFindCurrent: (): void => this.openFindInChat(),
          onRenameCurrent: (): void => {
            if (this.liveBot() !== undefined) {
              this.renameDraft = this.chatDisplayTitle(this.liveBot()!);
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

      if (this.archivedOpen && this.liveBot() !== undefined) {
        BotArchivedChatsView({
          store: this.store,
          hostId: this.hostId,
          bot: this.liveBot()!,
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

      if (this.columnOpen && this.liveBot() !== undefined) {
        BotColumnSheet({
          store: this.store,
          hostId: this.hostId,
          bot: this.liveBot()!,
          palette: this.palette,
          lang: this.lang(),
          isDark: this.isDark,
          onDismiss: (): void => { this.columnOpen = false; },
          onOpenPanel: (tab: BotPanelTab): void => this.onOpenPanel(this.hostId, this.botId, tab),
          onOpenSettings: (tab: BotSettingsTab): void => this.onOpenSettings(this.hostId, this.botId, tab),
          onOpenSession: (fid: string): void => this.onOpenSession(fid),
          onOpenBot: (hId: string, bId: string): void => this.onOpenBot(hId, bId),
          onOpenChat: (cId: string): void => this.switchToChat(cId),
          onQuickDispatch: (): void => { this.quickDispatchOpen = true; },
          onOpenPausedCalls: (): void => { this.pausedCallsOpen = true; },
        });
      }

      if (this.pausedCallsOpen && this.liveBot() !== undefined) {
        BotPausedCallsSheet({
          bot: this.liveBot()!,
          palette: this.palette,
          lang: this.lang(),
          textSizeIndex: this.store.textSizeIndex,
          onDismiss: (): void => { this.pausedCallsOpen = false; },
        });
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
