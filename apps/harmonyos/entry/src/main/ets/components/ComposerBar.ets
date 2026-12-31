// Session composer bar with 1:1 parity to Kettu for iOS:
// - Plan B1 inline next-message suggestion (`→|` bordered pill, long-press menu, swipe-right & Tab accept)
// - Desktop-aligned periscope message queue (`ComposerQueue`)
// - Rewound header with inline `Put back` undo action
// - Agent handover tab (`SwitchTab`) & Limit-reached switch tab
// - Inline `@` mentions (`MentionList` for files, browser tabs, terminals/devices, plugins)
// - Inline `/` slash command autocomplete popup
// - Inline GitHub PR / Issue link chips & attached `ContentRef` chips
// - Prompt cache tray indicator & dismissible expired-cache notice
// - Device-local input preferences (Return-to-send & RunningSendMode Queue vs Send now / steer)
// - Used / Left plan-limit display mode & keyboard-aware tray folding

import { VoiceButton, VoiceErrorBanner, VoiceRecordingBar } from './VoiceRecordingBar';
import { supportsVoiceInput } from '../state/SystemVoiceInput';
import { VOLCENGINE_SELECTED } from '../state/VoiceVault';
import type { KeepAccountVoice, KeepVoice, VoiceDraft, VoiceIssue } from '../state/VoiceInputController';
import {
  acceptedSuggestionText,
  activeChoice,
  activeSpeed,
  cancelPendingConfigValue,
  canDisplaySuggestion,
  choiceForValue,
  choiceNameForValue,
  composerControls,
  effectiveContextSize,
  extractComposerLinkChips,
  filterSlashCommands,
  formatModelChoiceLabel,
  hasOpenTurn,
  isBooleanOption,
  mentionQueryAt,
  modelLine,
  modelNameOnly,
  previewSuggestionText,
  PromptSuggestionState,
  replaceMentionQuery,
  resolveHardwareReturnKey,
  shortPermissionModeLabel,
  showingPendingModel,
  shownEffortName,
  ultracodeOn,
  waitingPermission,
  waitingPermissionRequest,
  wordedText,
} from '@yuyu/kit';
import type {
  ComposerControls,
  ComposerLinkChip,
  ConfigChoice,
  ContentRefItem,
  HostModelProvider,
  HostSummary,
  MentionQuery,
  PendingConfigWait,
  ModelWords,
  PromptSuggestionVisibilityInput,
  QueuedMessage,
  QueueMoveOutcome,
  RunningSendMode,
  SessionBrowserTab,
  SessionCommand,
  SessionConfig,
  SessionProviderView,
  SessionStatus,
  SessionSummary,
  SessionThread,
  SuggestionHoldToken,
} from '@yuyu/kit';
import type { ActiveDraft } from '../state/AppStore';
import { refKey, withRefs } from '../state/ComposerDrafts';
import { sideQuestion } from '../state/ComposerInput';
import { attachmentsReady } from '../state/AttachmentDraft';
import type { DraftTile } from '../state/AttachmentDraft';
import { visibleHeldCards } from '../state/DraftTypes';
import type { HostMobileDevice, HostTerminalInfo } from '../state/LiveSessions';
import {
  cancelModeSwitchText,
  handingOverToText,
  modePendingBannerText,
  sendingStatusText,
  restoreDraftText,
  slowConnectionWaitingText,
} from '../yuyu/YuyuSessionText';
import {
  cachePhase,
  cacheRemainingMs,
  formatCacheCountdown,
  resolvePromptCacheSnapshot,
} from '../state/PromptCacheModel';
import { APPEARANCE_KEY_CACHE_DROP_NOTICE, APPEARANCE_KEY_CACHE_EXPIRY_NOTICE } from '../state/AppearancePrefs';
import type { CacheExpiryPhase, PromptCacheSnapshot } from '../state/PromptCacheModel';
import { formattedPlanPercent } from '../state/UsageLimitsModel';
import type { PlanLimitDisplayMode } from '../state/UsageLimitsModel';
import type { ThemePalette } from '../theme/Palette';
import { withAlpha } from '../theme/PullColors';
import type { YuyuStrings } from '../theme/Strings';
import { sessionStrings } from '../theme/SessionStrings';
import { providersThemesStrings } from '../theme/ProvidersThemesStrings';
import type { ThreadRefDirectory } from '../state/ThreadRefDirectory';
import { GitHubReferenceChip } from './GitHubReferenceChip';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { AgentBubble } from './AgentMark';
import type { DraftImageReader } from '../state/AttachmentPreview';
import { AttachmentTray } from './AttachmentTray';
import type { ProjectIcon } from '@yuyu/kit';
import { ModelNameLine, OnlineMark } from './ComposerParts';
import { ProjectIconMark } from './ProjectIconMark';
import type { SessionBoardWork } from '@yuyu/kit';
import { ComposerQueue } from './ComposerQueue';
import { ConnectionMark } from './ConnectionMark';
import { ContextPie, LimitRing } from './ContextMarks';
import { YuyuIcon } from './YuyuIcon';
import { MentionList } from './MentionList';
import type { MentionPickPayload, PluginMentionGroupResult } from './MentionList';
import { isFullAccessMode, modeIconOf } from './ModeMenuCard';
import type { ComposerCardKind, ComposerGeometry } from './NewSessionComposer';
import { TurnDots } from './TurnDots';
import { ThemeBackgroundLayer } from './ThemeBackgroundLayer';
import { SlowConnectionPill } from './SlowConnectionBanner';
import { showAppToast } from './ToastOverlay';
import { UsageFormat } from './UsageFormat';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { pendingErrorMessage, slowConnectionShortText } from '../yuyu/YuyuPendingText';
import { BOTTOM_INSET_KEY, WINDOW_WIDTH_KEY } from '../entryability/EntryAbility';
import { minTouchRegion } from '../theme/TouchRegion';

const TRAY_PADDING_VP: number = 8;
const CONTROLS_ROW_PADDING_VP: number = 16;
const CONTROLS_ROW_GAP_VP: number = 4;
const ATTACH_BUTTON_VP: number = 34;
const MODE_CHIP_CHROME_VP: number = 30;
const MODEL_SLOT_MIN_VP: number = 86;
const VOICE_BUTTON_VP: number = 34;
const STOP_BUTTON_VP: number = 30;
const SEND_BUTTON_VP: number = 34;
const MODE_LABEL_MAX_VP: number = 180;
const KEYCODE_TAB = 2049;
const KEYCODE_ENTER = 2054;

interface SuggestionTouch {
  sessionId: string;
  text: string;
  x: number;
  y: number;
}

/** Card above the composer while a message handing the session to another agent awaits the host. */
@Component
struct HandoverBanner {
  @Prop agentId: string = '';
  @Prop agentName: string = '';
  @Prop hostName: string = '';
  @Prop isDark: boolean = false;
  @Prop palette: ThemePalette;
  @Prop language: string = 'en';
  @Prop textSizeIndex: number = 2;
  @State slow: boolean = false;
  private slowTimer: number = -1;

  aboutToAppear(): void {
    this.slow = false;
    this.slowTimer = setTimeout((): void => {
      this.slow = true;
    }, 4000);
  }

  aboutToDisappear(): void {
    clearTimeout(this.slowTimer);
    this.slowTimer = -1;
  }

  build() {
    Row({ space: 8 }) {
      AgentBubble({
        agentId: this.agentId,
        agentName: this.agentName || this.agentId,
        isDark: this.isDark,
        bubbleColor: this.palette.card,
        ink: this.palette.ink,
        bubbleSize: 20,
      });
      Column({ space: 2 }) {
        Text(handingOverToText(this.language, this.agentName || this.agentId))
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        if (this.slow) {
          Text(slowConnectionWaitingText(this.language, this.hostName))
            .fontSize(scaledFont(11.5, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(2);
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);

      TurnDots({ phase: 'chase', color: this.palette.ink3, dotGridSize: 14 });
    }
    .width('100%')
    .padding({ left: 12, right: 10, top: 8, bottom: 8 })
    .borderRadius({ topLeft: 16, topRight: 16 })
    .backgroundColor(this.palette.subtle)
    .border({ width: { top: 0.5, left: 0.5, right: 0.5 }, color: this.palette.line });
  }
}

@Component
export struct ComposerBar {
  @Prop cardInset: number = 0;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @StorageProp(WINDOW_WIDTH_KEY) windowWidthVp: number = 390;
  @StorageProp(VOLCENGINE_SELECTED) voiceCloud: boolean = false;
  @State private voice: VoiceDraft | null = null;
  @State private controlsWide: number = 0;
  @State private trayWide: number = 0;
  @State private modelSlotWide: number = 0;
  @State private voiceIssue: VoiceIssue | null = null;
  onOpenVoiceSettings?: () => void;
  editor: TextAreaController = new TextAreaController();
  currentSession: () => string = (): string => this.session.id;
  currentPrompt: () => string = (): string => this.draftText();
  guardVoiceSend?: () => () => boolean;
  keepAccountVoice?: KeepAccountVoice;
  voiceRevision?: (id: string) => number;
  @Prop @Watch('bindReferences') session: SessionSummary;
  threadRefs?: ThreadRefDirectory;
  @Prop thread: SessionThread;
  @Prop board: SessionBoardWork | undefined = undefined;
  openBoard: () => void = (): void => {};
  @Prop commands: SessionCommand[] = [];
  @Prop sideCommand: boolean = false;
  onSideQuestion: (text: string) => void = () => {};
  @Prop @Watch('draftChanged') recalledText: string = '';
  onLeaveHistory: () => void = () => {};
  @Prop host: HostSummary | undefined = undefined;
  @ObjectLink @Watch('draftChanged') draft: ActiveDraft;
  @Prop queuedSend: string = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  @Prop online: boolean = false;
  @Prop canSend: boolean = false;
  @Prop botPermissionSync: string = '';
  @Prop items: DraftTile[] = [];
  @Prop draftHost: string = '';
  @Prop draftOwner: string = '';
  keepVoice?: KeepVoice;
  @Prop readUnsupported: boolean = false;
  readDraftImage?: DraftImageReader;
  @Prop canAttach: boolean = false;
  @Prop isDark: boolean = false;
  @Prop openCard: ComposerCardKind = 'none';
  /** What to add to the computer's times to get this phone's. */
  @Prop clockOffset: number = 0;
  /** In the empty field in place of the usual words. */
  @Prop hint: string = '';
  /** At the end of the tray, about the words that stand here. */
  @Prop note: string = '';
  @Prop limitPercent: number = -1;
  @Prop limitLabel: string = '';
  @Prop limitLevel: 'ok' | 'warn' | 'bad' = 'ok';
  @Prop limitReached: boolean = false;
  @Prop planLimitDisplayMode: PlanLimitDisplayMode = 'used';
  @Prop returnToSend: boolean = false;
  @Prop runningSendMode: RunningSendMode = 'queue';
  @Prop supportsSteering: boolean = false;
  @Prop queueReorderSupported: boolean = false;
  @Prop promptSuggestionsEnabled: boolean = true;
  @Prop mentionFiles: string[] = [];
  @Prop browserTabs: SessionBrowserTab[] = [];
  @Prop sessionTerminals: HostTerminalInfo[] = [];
  @Prop sessionDevices: HostMobileDevice[] = [];
  @Prop pluginMentionGroups: PluginMentionGroupResult[] = [];
  @Prop mentionSearching: boolean = false;
  @Prop projectIcon: ProjectIcon | undefined = undefined;
  @Prop projectRepo: boolean = false;
  @Prop activeProvider: SessionProviderView | null = null;
  @Prop activeProviderName: string = '';
  @Prop activeProviderModelName: string = '';
  @Prop providers: HostModelProvider[] = [];
  /** The words for the chosen model; null while it is not known. */
  @Prop modelWords: ModelWords | null = null;
  @Prop officialDisabled: boolean = false;
  @Prop hasUsableProvider: boolean = false;
  @Prop reduceMotion: boolean = false;
  @Prop slowHost: boolean = false;
  @State submitting: boolean = false;
  @State editorFocused: boolean = false;
  @State suggestionRevision: number = 0;
  @StorageProp(APPEARANCE_KEY_CACHE_EXPIRY_NOTICE) cacheExpiryNotice: boolean = true;
  @StorageProp(APPEARANCE_KEY_CACHE_DROP_NOTICE) cacheDropNotice: boolean = false;
  @State dismissedDrop: string = '';
  @State cacheNow: number = Date.now();
  @State dismissedCacheExpiry: string = '';
  @State activeMentionQuery: MentionQuery | null = null;
  @State private pendingRev: number = 0;

  onDraft: (text: string) => void = () => {};
  /** A message is being written: the text area has the focus. */
  onWriting: (writing: boolean) => void = () => {};
  /** The text area changed. It also does when the page shown changes, so this is not always typing. */
  onTyped: (text: string) => void = () => {};
  onRefs: (refs: ContentRefItem[]) => void = () => {};
  onDeny: (requestId: string, text: string, refs: ContentRefItem[], compact: boolean) => Promise<boolean> = async () => false;
  onSend: (text: string, action: 'send' | 'now' | 'deny', refs: ContentRefItem[], fromDraft?: boolean,
    compact?: boolean) => Promise<boolean> = async () => false;
  onSwitchAgentSend: (text: string, refs: ContentRefItem[]) => Promise<boolean> = async () => false;
  onCancelSwitchAgent: () => void = () => {};
  onToggleSwitchSummarize: () => void = () => {};
  agentNameFor: (agentId: string) => string = (id: string): string => id;
  onPutBack: () => Promise<void> = async () => {};
  onStop: () => Promise<boolean> = async () => false;
  onQueue: (item: QueuedMessage, action: 'sendNow' | 'edit' | 'remove') => Promise<boolean> = async () => false;
  onMoveQueued: (itemId: string, beforeItemId: string | null) => Promise<QueueMoveOutcome> = async () => 'unchanged';
  onRemoveHeld: (id: string) => void = () => {};
  onRestoreHeld: (id: string) => void = () => {};
  onRemoveAttachment: (key: string) => void = () => {};
  onAttachProjectFile: (path: string) => Promise<void> = async () => {};
  onMentionQueryChange: (query: string | null) => void = () => {};
  onPasteAttachment: (text: string) => boolean = () => false;
  onResume: () => Promise<boolean> = async () => false;
  onCancelModeSwitch: (optionId: string) => void = () => {};
  onCardToggle: (kind: ComposerCardKind) => void = () => {};
  onOpenInfo: () => void = () => {};
  @Prop suppressLimitTab: boolean = false;
  @State private summarizeBeforeColdSend: boolean = false;
  onGeometry: (geometry: ComposerGeometry) => void = () => {};

  private suggestionState: PromptSuggestionState = new PromptSuggestionState();
  private controlsY: number = 0;
  private trayItemY: number = 0;
  private composerY: number = 0;
  private caret: number = 0;
  private suggestionTouch?: SuggestionTouch;
  private cacheTimer: number = -1;
  private lastSessionId: string = '';
  private pending: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingRev++;
  });

  aboutToAppear(): void {
    this.bindReferences();
    this.lastSessionId = this.session.id;
    this.cacheNow = Date.now();
    this.cacheTimer = setInterval((): void => {
      this.cacheNow = Date.now();
    }, 15000);
  }

  aboutToDisappear(): void {
    clearTimeout(this.chipTimer);
    this.stopRepository?.();
    clearInterval(this.cacheTimer);
    this.cacheTimer = -1;
    this.onWriting(false);
    this.pending.dispose();
  }

  private isPendingAction(key: string): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.pending.isPending(key);
  }

  private isSpinningAction(key: string): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.pending.isShowingSpinner(key);
  }

  private isStopPending(): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.pending.isGroupPending('stop');
  }

  private isStopSpinning(): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.pending.isShowingSpinner('stop') || this.pending.isShowingSpinner('primary-stop');
  }

  private isPrimaryBusy(): boolean {
    return this.draft.handingOver || this.isPrimaryPending();
  }

  private isPrimaryPending(): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.submitting || this.pending.isPending('primary') || this.pending.isPending('primary-stop');
  }

  private isPrimarySpinning(): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.pending.isShowingSpinner('primary') || this.pending.isShowingSpinner('primary-stop');
  }

  private voiceDraft(systemOnce: boolean = false): VoiceDraft {
    return {
      id: this.draftOwner, target: this.currentSession(), text: this.currentPrompt(), caret: this.caret, systemOnce,
      storedText: this.recalledText ? this.draft.text : undefined,
    };
  }

  private canSendVoice(): boolean {
    return this.online && this.canSend && !this.isPrimaryBusy() && attachmentsReady(this.items) &&
      !waitingPermission(this.thread.entries) && this.currentSession() === this.session.id;
  }

  private sendVoice(text: string): void {
    if (!this.canSendVoice() || this.currentPrompt() !== text || this.draft.text !== text) return;
    // Editing a recalled message clears history in the parent before its prop refreshes.
    this.recalledText = '';
    void this.submit();
  }

  private syncSessionReset(): void {
    if (this.lastSessionId !== this.session.id) {
      this.lastSessionId = this.session.id;
      this.caret = 0;
      this.suggestionState.reset();
      this.pending.reset();
      this.activeMentionQuery = null;
      this.summarizeBeforeColdSend = false;
    }
  }

  private status(): SessionStatus {
    return this.thread.status ?? (hasOpenTurn(this.session) ? 'running' :
      this.session.phase === 'needs_you' ? 'awaiting_permission' : 'ready');
  }

  private running(): boolean {
    return this.status() === 'running' || this.status() === 'awaiting_permission';
  }

  private hasContent(): boolean {
    return this.draftText().trim().length > 0 || this.items.length > 0 || this.draft.refs.length > 0;
  }

  private switchAgentId(): string {
    return this.draft.switchAgentId;
  }

  private switchAgentName(): string {
    const id = this.draft.switchAgentId;
    return id.length > 0 ? this.agentNameFor(id) : '';
  }

  private isSideDraft(): boolean {
    return this.sideCommand && sideQuestion(this.draftText()) !== undefined;
  }

  private controls(): ComposerControls {
    if (this.isSideDraft()) {
      // A side question leaves pending approvals, staged switches and attachments alone.
      const status = this.status();
      const active = (status === 'running' && !this.thread.waitingBackground) || status === 'awaiting_permission';
      return { action: 'send', enabled: this.online && this.canSend && !this.isPrimaryBusy(),
        separateStop: active, stopEnabled: active && this.online };
    }
    return composerControls(
      this.status(),
      waitingPermission(this.thread.entries),
      this.hasContent(),
      this.canSend && attachmentsReady(this.items) && !this.isPrimaryBusy(),
      this.online,
      this.thread.queuedMessages,
      this.thread.queuePaused === true,
      this.isPrimaryBusy() || this.queuedSend.length > 0,
      this.runningSendMode,
      this.supportsSteering,
      this.thread.waitingBackground === true,
    );
  }

  // MARK: Plan B1 Inline Next-Message Suggestion

  private rawSuggestion(): string | undefined {
    this.syncSessionReset();
    const _rev = this.suggestionRevision;
    void _rev;
    if (!this.promptSuggestionsEnabled) return undefined;
    const raw = this.thread.suggestion;
    this.suggestionState.observe(raw, this.running());
    const visibleText = this.suggestionState.visible(raw);
    if (visibleText === null) return undefined;
    const visInput: PromptSuggestionVisibilityInput = {
      isConnected: this.online,
      status: this.status(),
      isActivelyRunning: this.running(),
      origin: this.thread.origin ?? this.session.origin ?? 'user',
      hasWaitingPermission: waitingPermission(this.thread.entries),
      hasLimitReached: this.limitReached,
      isSwitchingAgent: this.switchAgentId().length > 0,
      isRewound: this.thread.rewound !== undefined,
      hasDraftText: this.draftText().length > 0,
      hasAttachments: this.items.length > 0 || this.draft.refs.length > 0,
      isPickerOpen: this.openCard !== 'none',
    };
    if (this.thread.heldOutside === true || this.isPrimaryBusy()) return undefined;
    return canDisplaySuggestion(visInput) ? visibleText : undefined;
  }

  private suggestionPreview(): string {
    const raw = this.rawSuggestion();
    return raw !== undefined ? (previewSuggestionText(raw) ?? '') : '';
  }

  private acceptSuggestion(focusEditor: boolean): void {
    const raw = this.rawSuggestion();
    if (raw === undefined) return;
    const accepted = acceptedSuggestionText(raw);
    if (accepted === null || accepted.length === 0) return;
    this.onDraft(accepted);
    this.caret = accepted.length;
    if (focusEditor) {
      this.getUIContext().getFocusController().requestFocus('session-reply');
    }
    setTimeout((): void => this.editor.caretPosition(accepted.length), 0);
  }

  private async sendSuggestionNow(): Promise<void> {
    const raw = this.rawSuggestion();
    if (raw === undefined || this.draft.handingOver || this.isPrimaryPending()) return;
    const accepted = acceptedSuggestionText(raw);
    if (accepted === null || accepted.length === 0) return;
    const holdToken: SuggestionHoldToken = this.suggestionState.beginSend(raw);
    this.suggestionRevision++;
    this.submitting = true;
    try {
      const ok = await this.onSend(accepted, 'send', [], false);
      this.suggestionState.endSend(holdToken, !ok);
      this.suggestionRevision++;
    } catch {
      this.suggestionState.endSend(holdToken, true);
      this.suggestionRevision++;
    } finally {
      this.submitting = false;
    }
  }

  private dismissSuggestion(): void {
    const raw = this.rawSuggestion();
    if (raw === undefined) return;
    this.suggestionState.dismiss(raw);
    this.suggestionRevision++;
  }

  private touchEditor(event: TouchEvent): void {
    event.stopPropagation();
    const point = event.changedTouches[0];
    if (event.type === TouchType.Cancel || event.touches.length > 1 || !point) {
      this.suggestionTouch = undefined;
    } else if (event.type === TouchType.Down) {
      const raw = this.rawSuggestion();
      this.suggestionTouch = raw === undefined ? undefined :
        { sessionId: this.session.id, text: raw, x: point.windowX, y: point.windowY };
    } else if (event.type === TouchType.Up) {
      const start = this.suggestionTouch;
      this.suggestionTouch = undefined;
      if (!start || start.sessionId !== this.session.id || start.text !== this.rawSuggestion()) return;
      // Plan B1: swipe RIGHT on empty composer accepts the suggestion into draft.
      const right = point.windowX - start.x;
      if (right < 60 || right < 2 * Math.abs(start.y - point.windowY)) return;
      this.acceptSuggestion(true);
    }
  }

  private handleKeyEvent(event: KeyEvent): void {
    if (event.type !== KeyType.Down) return;
    if (event.keyCode === KEYCODE_TAB && this.rawSuggestion() !== undefined) {
      this.acceptSuggestion(true);
      return;
    }
    if (event.keyCode === KEYCODE_ENTER) {
      let shiftHeld = false;
      try {
        if (event.getModifierKeyState !== undefined) {
          shiftHeld = event.getModifierKeyState(['Shift']);
        }
      } catch {
        shiftHeld = false;
      }
      const action = resolveHardwareReturnKey(
        this.returnToSend,
        this.hasContent() && this.canSend && !this.draft.handingOver,
        false,
        shiftHeld,
        false,
        false,
        false,
      );
      if (action === 'submit' && !this.isPrimaryBusy()) {
        void this.submit();
      }
    }
  }

  // MARK: Mentions, Slash Commands & Link Chips

  private updateDraft(nextText: string): void {
    this.onTyped(nextText);
    const mq = mentionQueryAt(nextText, Math.min(this.caret, nextText.length));
    const prevQuery = this.activeMentionQuery?.query ?? null;
    const nextQuery = mq !== null ? mq.query : null;
    this.activeMentionQuery = mq;
    if (prevQuery !== nextQuery) {
      this.onMentionQueryChange(nextQuery);
    }
  }

  private handleMentionPick(payload: MentionPickPayload): void {
    const mq = this.activeMentionQuery;
    if (mq !== null) {
      const result = replaceMentionQuery(this.draftText(), mq, payload.replacement);
      this.onDraft(result.text);
      this.caret = result.caret;
      setTimeout((): void => this.editor.caretPosition(result.caret), 0);
    }
    this.activeMentionQuery = null;
    this.onMentionQueryChange(null);
    if (payload.projectFilePath !== undefined && payload.projectFilePath.length > 0) {
      void this.onAttachProjectFile(payload.projectFilePath);
    }
    if (payload.ref !== undefined) {
      const ref = payload.ref;
      this.onRefs(withRefs(this.draft.refs, [ref]));
    }
  }

  private removePendingRef(key: string): void {
    this.onRefs(this.draft.refs.filter((ref: ContentRefItem): boolean => refKey(ref) !== key));
  }

  private matchingSlashCommands(): SessionCommand[] {
    if (this.activeMentionQuery !== null) return [];
    const commands = this.commands;
    if (commands.length === 0) return [];
    return filterSlashCommands(this.draftText(), commands).slice(0, 6);
  }

  @State private chips: ComposerLinkChip[] = [];
  private chipTimer: number = -1;
  private chipSession: string = '';
  private chipText: string = '';
  private stopRepository?: () => void;

  private bindReferences(): void {
    if (this.chipSession === this.session.id) return;
    this.voiceIssue = null;
    this.stopRepository?.();
    this.chipSession = this.session.id;
    this.stopRepository = this.threadRefs?.github?.onRepository((): void => this.refreshChips());
    this.refreshChips();
  }

  private draftText(): string {
    return this.recalledText || this.draft.text;
  }

  private draftChanged(): void {
    if (this.draftText() === this.chipText) return;
    clearTimeout(this.chipTimer);
    this.chipText = this.draftText();
    if (!this.chipText.includes('#') && !this.chipText.includes('github.com/')) this.chips = [];
    else this.chipTimer = setTimeout((): void => this.refreshChips(), 200);
  }

  private refreshChips(): void {
    clearTimeout(this.chipTimer);
    this.chipText = this.draftText();
    this.chips = extractComposerLinkChips(this.chipText, this.threadRefs?.github?.repository);
  }

  // MARK: Prompt Cache

  private cacheSnapshot(): PromptCacheSnapshot {
    return resolvePromptCacheSnapshot(this.thread, this.session, null, this.clockOffset);
  }

  private currentCachePhase(): CacheExpiryPhase | null {
    const expiry = this.cacheSnapshot().expiry;
    return expiry !== null ? cachePhase(expiry, this.cacheNow) : null;
  }

  private cacheCountdownText(): string {
    const expiry = this.cacheSnapshot().expiry;
    if (expiry === null) return '';
    return formatCacheCountdown(cacheRemainingMs(expiry, this.cacheNow));
  }

  private shouldShowExpiredCachePop(): boolean {
    if (this.draftText().trim().length === 0) return false;
    const snap = this.cacheSnapshot();
    const expiry = snap.expiry;
    if (expiry === null || expiry.expiresAt === null) return false;
    if (cachePhase(expiry, this.cacheNow) !== 'expired') return false;
    return this.cacheExpiryNotice && this.session.id === this.thread.sessionId &&
      this.dismissedCacheExpiry !== this.session.id + ':' + expiry.lastRequestAt;
  }

  private cacheNotice(): 'ending' | 'expired' | 'drop' | null {
    if ((!this.cacheExpiryNotice && !this.cacheDropNotice) || this.session.id !== this.thread.sessionId) return null;
    const snap = this.cacheSnapshot();
    const expiry = snap.expiry;
    if (this.cacheExpiryNotice && expiry !== null &&
      this.dismissedCacheExpiry !== this.session.id + ':' + expiry.lastRequestAt) {
      const phase = cachePhase(expiry, this.cacheNow);
      if (phase === 'expired' && this.shouldShowExpiredCachePop()) return 'expired';
      if (phase === 'ending' && this.hasContent()) return 'ending';
    }
    if (this.cacheDropNotice && snap.drop !== null && snap.drop.at > 0 &&
      this.dismissedDrop !== this.session.id + ':' + snap.drop.at) return 'drop';
    return null;
  }

  private dismissCacheNotice(): void {
    const notice = this.cacheNotice();
    const snap = this.cacheSnapshot();
    if (notice === 'drop' && snap.drop !== null) {
      this.dismissedDrop = this.session.id + ':' + snap.drop.at;
    } else if ((notice === 'ending' || notice === 'expired') && snap.expiry !== null) {
      this.dismissedCacheExpiry = this.session.id + ':' + snap.expiry.lastRequestAt;
      this.summarizeBeforeColdSend = false;
    }
  }

  private cacheNoticeText(): string {
    const zh = this.strings.language === 'zh-CN';
    if (this.cacheNotice() === 'ending') {
      const remaining = this.cacheCountdownText();
      return zh ? `提示词缓存即将到期，剩余 ${remaining}` : `Prompt cache expires in ${remaining}`;
    }
    const drop = this.cacheSnapshot().drop;
    if (drop === null) return '';
    const before = Math.min(100, Math.max(0, Math.round(drop.baselineShare * 100)));
    const after = Math.min(100, Math.max(0, Math.round(drop.currentShare * 100)));
    return zh ? `缓存命中率从 ${before}% 降至 ${after}%` : `Cache hit rate dropped from ${before}% to ${after}%`;
  }

  // MARK: Paste & Submission

  private pasteAttachment(text: string, event: PasteEvent): void {
    if (event.preventDefault !== undefined && text.length > 10000 && this.canAttach && this.onPasteAttachment(text)) {
      event.preventDefault();
    }
  }

  private pasteAsText(key: string): void {
    const tile = this.items.find((item: DraftTile): boolean => item.key === key);
    if (tile?.pasted === undefined) return;
    const at = Math.max(0, Math.min(this.caret, this.draftText().length));
    this.onDraft(this.draftText().slice(0, at) + tile.pasted + this.draftText().slice(at));
    this.onRemoveAttachment(key);
    const nextCaret = at + tile.pasted.length;
    setTimeout((): void => this.editor.caretPosition(nextCaret), 0);
  }

  private switchWaits(): boolean {
    return this.draft.switchAgentId.length > 0 && !this.draft.switchTaken && !this.draft.switched;
  }

  private canSubmitSwitch(): boolean {
    return this.switchWaits() && !this.isSideDraft() && this.hasContent() && this.canSend &&
      attachmentsReady(this.items) && !this.draft.handingOver;
  }

  private actionLabel(): string {
    if (this.draft.handingOver) return sendingStatusText(this.strings.language);
    const copy = sessionStrings(this.strings.language);
    switch (this.controls().action) {
      case 'stop': return this.strings.composerStop;
      case 'queue': return this.strings.composerQueue;
      case 'steer': return this.supportsSteering ? copy.queueSteerAction : copy.sendNow;
      case 'deny': return copy.denyAndSend;
      case 'sendQueued': return copy.sendNow;
      default: return this.strings.composerSend;
    }
  }

  private placeholder(): string {
    const copy = sessionStrings(this.strings.language);
    if (this.rawSuggestion() !== undefined) return '';
    if (this.status() === 'starting') return copy.starting.replace('{agent}', this.session.agentName);
    if (waitingPermission(this.thread.entries)) return copy.answerInstead.replace('{agent}', this.session.agentName);
    return this.hint.length > 0 ? this.hint : copy.reply;
  }

  private handleSeparateStop(): void {
    if (!this.controls().stopEnabled || this.isStopPending()) return;
    void this.pending.run(
      'stop',
      async (): Promise<void> => {
        const ok = await this.onStop();
        if (!ok) throw new Error('action_failed');
      },
      {
        groupKey: 'stop',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.strings.language), '', undefined, 'alert', 3.0);
        },
      },
    );
  }

  private primaryClick(): () => void {
    // Bind the button to the request it was drawn for, even if a new one arrives before the tap.
    const sessionId = this.session.id;
    const control = this.controls();
    const side = this.isSideDraft();
    const requestId = control.action === 'deny' ? waitingPermissionRequest(this.thread.entries)?.requestId : undefined;
    return (): void => {
      if (this.currentSession() === sessionId && side === this.isSideDraft()) void this.submit(control, requestId);
    };
  }

  private submitSideQuestion(): boolean {
    if (!this.isSideDraft()) return false;
    if (this.currentSession() === this.session.id && this.controls().enabled) this.onSideQuestion(this.draftText());
    return true;
  }

  private async submit(shown?: ComposerControls, requestId?: string): Promise<void> {
    if (this.isPrimaryBusy() || this.submitSideQuestion()) return;
    if (this.switchWaits()) {
      if (!this.canSubmitSwitch()) return;
      await this.sendTrackedDraft('switch');
      return;
    }
    const control = this.controls();
    // Return and voice submit the draft. Only a tap can request a button's other actions.
    if ((control.action === 'stop' || control.action === 'sendQueued') && shown?.action !== control.action) return;
    const action = shown?.action ?? control.action;
    if (action === 'deny' || action === 'steer') {
      if (!this.hasContent() || !attachmentsReady(this.items)) return;
      const target = shown === undefined ? waitingPermissionRequest(this.thread.entries)?.requestId : requestId;
      await this.sendTrackedDraft(action === 'deny' ? 'deny' : 'now',
        this.shouldShowExpiredCachePop() && this.summarizeBeforeColdSend && this.online, target);
      return;
    }
    if (control.action === 'deny') return;
    if (!control.enabled) return;
    if (control.action === 'stop') {
      await this.pending.run(
        'primary-stop',
        async (): Promise<void> => {
          const ok = await this.onStop();
          if (!ok) throw new Error('action_failed');
        },
        {
          groupKey: 'stop',
          onError: (err: Error, timedOut: boolean): void => {
            showAppToast(pendingErrorMessage(err, timedOut, this.strings.language), '', undefined, 'alert', 3.0);
          },
        },
      );
      return;
    }
    if (control.action === 'sendQueued' && control.item !== undefined) {
      const item = control.item;
      await this.pending.run(
        'primary',
        async (): Promise<void> => {
          const ok = await this.onQueue(item, 'sendNow');
          if (!ok) throw new Error('action_failed');
        },
        {
          onError: (err: Error, timedOut: boolean): void => {
            showAppToast(pendingErrorMessage(err, timedOut, this.strings.language), '', undefined, 'alert', 3.0);
          },
        },
      );
      return;
    }
    await this.sendTrackedDraft('send', this.shouldShowExpiredCachePop() && this.summarizeBeforeColdSend && this.online);
  }

  private async sendDraft(action: 'send' | 'now'): Promise<void> {
    if (this.submitSideQuestion()) return;
    if (!this.canSend || this.isPrimaryBusy() || !this.hasContent() || !attachmentsReady(this.items)) return;
    await this.sendTrackedDraft(action);
  }

  private async sendTrackedDraft(action: 'send' | 'now' | 'deny' | 'switch', compact: boolean = false,
    denyRequestId?: string): Promise<void> {
    const text = this.draftText();
    const refsToSend = this.draft.refs.slice();
    await this.pending.run(
      'primary',
      async (): Promise<void> => {
        if (this.recalledText.length > 0) {
          if (this.currentSession() !== this.session.id) return;
          this.onDraft(text);
        }
        if (compact) this.summarizeBeforeColdSend = false;
        const ok = action === 'switch'
          ? await this.onSwitchAgentSend(text, refsToSend)
          : action === 'deny' ? await this.onDeny(denyRequestId ?? '', text, refsToSend, compact)
          : await this.onSend(text, action, refsToSend, true, compact);
        if (!ok) {
          throw new Error('action_failed');
        }
      },
      {
        onError: (err: Error, timedOut: boolean): void => {
          if (timedOut || action === 'switch') {
            showAppToast(pendingErrorMessage(err, timedOut, this.strings.language), '', undefined, 'alert', 3.0);
          }
        },
      },
    );
  }

  private handlePutBack(): void {
    if (!this.online || this.isPendingAction('putBack')) return;
    void this.pending.run(
      'putBack',
      async (): Promise<void> => {
        await this.onPutBack();
      },
      {
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.strings.language), '', undefined, 'alert', 3.0);
        },
      },
    );
  }

  // MARK: Config Chips & Metrics

  private config(): SessionConfig[] {
    return this.thread.config ?? [];
  }

  private modeOption(): SessionConfig | undefined {
    if (this.botPermissionSync.length > 0) return undefined;
    return this.config().find((option: SessionConfig): boolean => option.category === 'mode' && !isBooleanOption(option));
  }

  private pendingModeOption(): SessionConfig | undefined {
    if (this.draft.handingOver || this.switchWaits()) return undefined;
    const option = this.modeOption();
    return option !== undefined && option.pending !== undefined ? option : undefined;
  }

  private pendingModeWait(): PendingConfigWait {
    return this.pendingModeOption()?.pending?.wait ?? 'turn';
  }

  private pendingModeTargetValue(): string {
    return this.pendingModeOption()?.pending?.value ?? '';
  }

  private pendingModeRawName(): string {
    const option = this.pendingModeOption();
    const target = this.pendingModeTargetValue();
    return option !== undefined && target.length > 0 ? choiceNameForValue(option, target) : '';
  }

  private pendingModeShownName(): string {
    const option = this.pendingModeOption();
    const target = this.pendingModeTargetValue();
    if (option === undefined || target.length === 0) return '';
    const choice = choiceForValue(option, target);
    return wordedText(choice?.nameMessage, choice?.name ?? target, this.strings.language);
  }

  private handleCancelModeSwitch(): void {
    const option = this.pendingModeOption();
    if (option === undefined || cancelPendingConfigValue(option) === undefined) return;
    this.onCancelModeSwitch(option.id);
  }

  private composerConfig(): SessionConfig[] {
    return showingPendingModel(this.config());
  }

  private modelOption(): SessionConfig | undefined {
    return this.composerConfig().find((option: SessionConfig): boolean => option.category === 'model' && !isBooleanOption(option));
  }

  private modeChipValue(): string {
    const option = this.modeOption();
    return typeof option?.value === 'string' ? option.value : '';
  }

  private modeChipName(): string {
    const option = this.modeOption();
    if (option === undefined) return '';
    const choice = option.choices.find((item: ConfigChoice): boolean => item.value === option.value);
    return choice?.name ?? String(option.value);
  }

  /** The name as shown; the icon and full access go by the computer's own. */
  private modeChipLabel(): string {
    const option = this.modeOption();
    const message = option === undefined ? undefined : activeChoice(option)?.nameMessage;
    return wordedText(message, this.modeChipName(), this.strings.language);
  }

  private hasSessionTurns(): boolean {
    if (this.thread.older !== undefined) return true;
    for (let i = 0; i < this.thread.entries.length; i++) {
      if (this.thread.entries[i].kind === 'user') return true;
    }
    return false;
  }

  private noModelSourcesActive(): boolean {
    return this.officialDisabled && this.activeProvider === null && !this.hasUsableProvider && !this.hasSessionTurns();
  }

  private modelChipWords(): ModelWords {
    if (this.noModelSourcesActive()) {
      return modelNameOnly(providersThemesStrings(this.strings.language).providersNoModelSourcesBadge);
    }
    if (this.modelWords !== null) return this.modelWords;
    if (this.activeProvider !== null) {
      const name = this.activeProviderModelName.length > 0 ? this.activeProviderModelName : this.activeProvider.model;
      return { source: this.activeProviderName, upstream: '', name };
    }
    const option = this.modelOption();
    if (option === undefined) return modelNameOnly(this.session.agentName);
    const choice = option.choices.find((item: ConfigChoice): boolean => item.value === option.value);
    if (choice !== undefined && choice.name.length > 0) return modelNameOnly(choice.name);
    const fallbackRaw = typeof option.value === 'string' && option.value.length > 0 ? option.value : this.session.model;
    return modelNameOnly(formatModelChoiceLabel(this.session.agentId, fallbackRaw, [], this.providers) ?? fallbackRaw);
  }

  /** The whole button for the screen reader, however much of it the space cuts. */
  private modelChipSpoken(): string {
    return [`${sessionStrings(this.strings.language).model}: ${modelLine(this.modelChipWords())}`, this.speedLabel(), this.effortName()]
      .filter((part: string): boolean => part.length > 0).join(', ');
  }

  /** The effort on the button, where neither a speed nor Ultracode stands in its place. */
  private shownEffort(): string {
    return this.speedBadge() === null && !ultracodeOn(this.composerConfig()) ? this.effortName() : '';
  }

  private speedBadge(): string | null {
    const speed = activeSpeed(this.composerConfig());
    if (speed === null) return null;
    return speed.ultrafast ? 'ultrafast' : 'fast';
  }

  private speedLabel(): string {
    return activeSpeed(this.composerConfig())?.label ?? '';
  }

  private effortName(): string {
    const effort = this.composerConfig().find((option: SessionConfig): boolean => option.category === 'thought_level' && !isBooleanOption(option));
    if (effort === undefined) return '';
    return shownEffortName(effort) ?? '';
  }

  private hasContext(): boolean {
    const usage = this.thread.usage;
    if (usage !== undefined && (effectiveContextSize(usage) > 0 || usage.pending === true)) return true;
    return (this.thread.contextPercent ?? this.session.contextPercent) > 0;
  }

  private contextPending(): boolean {
    return this.thread.usage?.pending === true;
  }

  private contextShare(): number {
    if (this.contextPending()) return 0;
    const usage = this.thread.usage;
    const cap = usage === undefined ? 0 : effectiveContextSize(usage);
    if (usage !== undefined && cap > 0) {
      return Math.min(1, Math.max(0, usage.used / cap));
    }
    const percent = this.thread.contextPercent ?? this.session.contextPercent;
    return Math.min(1, Math.max(0, percent / 100));
  }

  private hasPlanLimit(): boolean {
    if (this.activeProvider !== null || this.officialDisabled) return false;
    return this.online && this.limitPercent >= 0;
  }

  private shownLimitText(): string {
    const usedPct = this.limitReached ? 100 : this.limitPercent;
    return formattedPlanPercent(usedPct, this.planLimitDisplayMode);
  }

  private measure(): void {
    this.onGeometry({ controlsY: this.controlsY, trayItemY: this.trayItemY, composerY: this.composerY });
  }

  // MARK: Menus

  @Builder
  private SendActions() {
    Menu() {
      if (this.isSideDraft()) {
        MenuItem({ content: this.strings.composerSend })
          .enabled(this.controls().enabled)
          .onClick(this.primaryClick());
      } else {
        MenuItem({ content: this.supportsSteering
          ? sessionStrings(this.strings.language).queueSteerAction
          : sessionStrings(this.strings.language).sendNow })
          .enabled(this.canSend && !this.isPrimaryBusy() && this.hasContent() && attachmentsReady(this.items))
          .onClick((): void => { void this.sendDraft('now'); });
        MenuItem({ content: this.strings.composerQueue })
          .enabled(this.canSend && !this.isPrimaryBusy() && this.hasContent() && attachmentsReady(this.items))
          .onClick((): void => { void this.sendDraft('send'); });
      }
    }
  }

  @Builder
  private SuggestionMenu() {
    Menu() {
      MenuItem({ content: sessionStrings(this.strings.language).suggestionEditThis })
        .onClick((): void => { this.acceptSuggestion(true); });
      MenuItem({ content: sessionStrings(this.strings.language).suggestionSendNow })
        .enabled(this.online && this.canSend && !this.isPrimaryBusy())
        .onClick((): void => { void this.sendSuggestionNow(); });
      MenuItem({ content: sessionStrings(this.strings.language).suggestionDismiss })
        .onClick((): void => { this.dismissSuggestion(); });
    }
  }

  // MARK: Floating Popups & Attached Tabs Above Composer

  @Builder
  private SlashPopup() {
    Column({ space: 2 }) {
      ForEach(this.matchingSlashCommands(), (cmd: SessionCommand) => {
        Row({ space: 8 }) {
          Text(cmd.inputHint ? `/${cmd.name} ${cmd.inputHint}` : `/${cmd.name}`)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: '75%' })
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink);
          if (cmd.description.length > 0) {
            Text(cmd.description)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);
          }
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 8, bottom: 8 })
        .borderRadius(10)
        .onClick((): void => {
          const filled = `/${cmd.name} `;
          this.onDraft(filled);
          this.caret = filled.length;
          setTimeout((): void => this.editor.caretPosition(filled.length), 0);
        });
      }, (cmd: SessionCommand): string => JSON.stringify([cmd.name, cmd.description, cmd.inputHint]));
    }
    .width('100%')
    .padding(4)
    .borderRadius(16)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line })
    .shadow({ radius: 14, color: '#20000000', offsetY: -3 });
  }

  @Builder
  private CloseCacheNotice() {
    Stack() {
      YuyuIcon({ icon: 'close', iconSize: 13, tint: this.palette.ink3 });
    }
    .width(32).height(32)
    .accessibilityText(this.strings.language === 'zh-CN' ? '关闭本次提醒' : 'Dismiss this notice')
    .onClick((): void => this.dismissCacheNotice());
  }

  @Builder
  private CacheInfoPop() {
    Row({ space: 10 }) {
      YuyuIcon({ icon: this.cacheNotice() === 'ending' ? 'timer' : 'info', iconSize: 15, tint: this.palette.warning });
      Text(this.cacheNoticeText())
        .layoutWeight(1).fontSize(scaledFont(12.5, this.textSizeIndex)).fontColor(this.palette.ink);
      this.CloseCacheNotice();
    }
    .width('100%').padding({ left: 12, right: 6, top: 4, bottom: 4 })
    .borderRadius(14).backgroundColor(this.palette.warningTint)
    .border({ width: 0.5, color: this.palette.line });
  }

  @Builder
  private CacheExpiredPop() {
    Column({ space: 7 }) {
      Row({ space: 10 }) {
        YuyuIcon({ icon: 'timer', iconSize: 15, tint: this.palette.warning });
        Column({ space: 1 }) {
          Text(sessionStrings(this.strings.language).cacheColdTitle)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
          Text(sessionStrings(this.strings.language).cacheColdBody.replace(
            '{tokens}',
            UsageFormat.count(this.cacheSnapshot().cachedContextTokens, this.strings.language),
          ))
            .fontSize(scaledFont(11.5, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(2);
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);
        this.CloseCacheNotice();
      }
      .width('100%')
      .alignItems(VerticalAlign.Top);

      Row({ space: 8 }) {
        YuyuIcon({ icon: 'compact', iconSize: 13, tint: this.summarizeBeforeColdSend ? this.palette.control : this.palette.ink3 });
        Text(sessionStrings(this.strings.language).cacheSummarizeFirst)
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.summarizeBeforeColdSend ? this.palette.control : this.palette.ink2)
          .layoutWeight(1);
        Toggle({ type: ToggleType.Switch, isOn: this.summarizeBeforeColdSend })
          .selectedColor(this.palette.switchOn)
          .onChange((isOn: boolean): void => { this.summarizeBeforeColdSend = isOn; });
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);
    }
    .width('100%')
    .padding({ left: 12, right: 10, top: 8, bottom: 8 })
    .borderRadius(14)
    .backgroundColor(this.palette.warningTint)
    .border({ width: 0.5, color: this.palette.line });
  }

  @Builder
  private SwitchAgentTab() {
    Row({ space: 8 }) {
      AgentBubble({
        agentId: this.switchAgentId(),
        agentName: this.switchAgentName() || this.switchAgentId(),
        isDark: this.isDark,
        bubbleColor: this.palette.card,
        ink: this.palette.ink,
        bubbleSize: 20,
      });
      Text(sessionStrings(this.strings.language).switchAgentTabTitle.replace(
        '{agent}',
        this.switchAgentName() || this.switchAgentId(),
      ))
        .fontSize(scaledFont(12.5, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);

      Row({ space: 4 }) {
        YuyuIcon({
          icon: this.draft.switchSummarize ? 'check-circle' : 'compact',
          iconSize: 13,
          tint: this.draft.switchSummarize ? this.palette.control : this.palette.ink3,
        });
        Text(sessionStrings(this.strings.language).switchAgentSummarize)
          .fontSize(scaledFont(11.5, this.textSizeIndex))
          .fontColor(this.draft.switchSummarize ? this.palette.control : this.palette.ink3);
      }
      .padding({ left: 7, right: 7, top: 4, bottom: 4 })
      .borderRadius(8)
      .backgroundColor(this.draft.switchSummarize ? this.palette.controlTint : this.palette.card)
      .onClick((): void => this.onToggleSwitchSummarize());

      Stack() {
        YuyuIcon({ icon: 'close', iconSize: 13, tint: this.palette.ink3 })
          .accessibilityLevel('no-hide-descendants');
      }
      .width(28)
      .height(28)
      .responseRegion({ x: -10, y: -10, width: 48, height: 48 })
      .accessibilityRole(AccessibilityRoleType.BUTTON)
      .accessibilityText(this.strings.nsClose)
      .onClick((): void => this.onCancelSwitchAgent());
    }
    .width('100%')
    .padding({ left: 12, right: 8, top: 7, bottom: 7 })
    .borderRadius({ topLeft: 16, topRight: 16 })
    .backgroundColor(this.palette.subtle)
    .border({ width: { top: 0.5, left: 0.5, right: 0.5 }, color: this.palette.line });
  }

  @Builder
  private ModeSwitchBanner() {
    Row({ space: 8 }) {
      YuyuIcon({
        icon: modeIconOf(this.pendingModeTargetValue(), this.pendingModeRawName(), this.session.agentId),
        iconSize: 16,
        tint: isFullAccessMode(this.pendingModeTargetValue(), this.pendingModeRawName(), this.session.agentId)
          ? this.palette.dangerStrong : this.palette.iconInk,
      })
        .flexShrink(0);
      Text(modePendingBannerText(this.strings.language, this.pendingModeWait(), this.pendingModeShownName()))
        .fontSize(scaledFont(12.5, this.textSizeIndex))
        .fontColor(this.palette.ink2)
        .layoutWeight(1);
      if (this.pendingModeWait() !== 'restarting') {
        Text(cancelModeSwitchText(this.strings.language))
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.control)
          .flexShrink(0)
          .maxLines(1)
          .padding({ left: 6, right: 4, top: 6, bottom: 6 })
          .opacity(this.online ? 1 : 0.45)
          .onClick((): void => {
            if (this.online) this.handleCancelModeSwitch();
          });
      }
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
    .padding({ left: 12, right: 10, top: 8, bottom: 8 })
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line })
    .borderRadius(14);
  }

  @Builder
  private LimitSwitchTab() {
    Row({ space: 8 }) {
      YuyuIcon({ icon: 'alert', iconSize: 14, tint: this.palette.warning });
      Text(sessionStrings(this.strings.language).limitTabPrompt)
        .fontSize(scaledFont(12.5, this.textSizeIndex))
        .fontColor(this.palette.ink2)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);
      Text(sessionStrings(this.strings.language).limitTabSwitch)
        .fontSize(scaledFont(12.5, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.control)
        .padding({ left: 6, right: 4, top: 3, bottom: 3 })
        .onClick((): void => this.onCardToggle('model'));
    }
    .width('100%')
    .padding({ left: 12, right: 10, top: 7, bottom: 7 })
    .borderRadius({ topLeft: 16, topRight: 16 })
    .backgroundColor(this.palette.warningTint)
    .border({ width: { top: 0.5, left: 0.5, right: 0.5 }, color: withAlpha(this.palette.warning, 0.3) });
  }

  build() {
    Column({ space: 0 }) {
      // Inline `@` mention popup
      if (this.activeMentionQuery !== null) {
        Column() {
          MentionList({
            query: this.activeMentionQuery.query,
            files: this.mentionFiles,
            browserTabs: this.browserTabs,
            terminals: this.sessionTerminals,
            devices: this.sessionDevices,
            pluginGroups: this.pluginMentionGroups,
            searching: this.mentionSearching,
            palette: this.palette,
            language: this.strings.language,
            textSizeIndex: this.textSizeIndex,
            onPick: (payload: MentionPickPayload): void => this.handleMentionPick(payload),
          });
        }
        .width('100%')
        .padding({ left: 10, right: 10, bottom: 6 });
      } else if (this.matchingSlashCommands().length > 0) {
        Column() {
          this.SlashPopup();
        }
        .width('100%')
        .padding({ left: 10, right: 10, bottom: 6 });
      }

      if (this.recalledText.length > 0) {
        Text(restoreDraftText(this.strings.language))
          .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.control)
          .constraintSize({ minHeight: 36 }).padding({ left: 12, right: 12 })
          .onClick((): void => this.onLeaveHistory());
      }

      // Dismissible expired-cache notice while typing
      if (this.shouldShowExpiredCachePop()) {
        Column() {
          this.CacheExpiredPop();
        }
        .width('100%')
        .padding({ left: 10, right: 10, bottom: 6 });
      } else if (this.cacheNotice() !== null) {
        Column() {
          this.CacheInfoPop();
        }
        .width('100%')
        .padding({ left: 10, right: 10, bottom: 6 });
      }

      // Desktop-aligned periscope message queue stack
      ComposerQueue({
        board: this.board,
        compact: this.editorFocused,
        openBoard: this.openBoard,
        sessionId: this.session.id,
        queuedMessages: this.thread.queuedMessages,
        heldMessages: visibleHeldCards(this.draft.held),
        queuePaused: this.thread.queuePaused === true,
        queuedSend: this.queuedSend,
        online: this.online,
        supportsSteering: this.supportsSteering,
        queueReorderSupported: this.queueReorderSupported,
        reduceMotion: this.reduceMotion,
        palette: this.palette,
        language: this.strings.language,
        textSizeIndex: this.textSizeIndex,
        onQueue: this.onQueue,
        onMoveQueued: this.onMoveQueued,
        onRemoveHeld: this.onRemoveHeld,
        onRestoreHeld: this.onRestoreHeld,
        onResume: this.onResume,
        agentNameFor: this.agentNameFor,
      });

      // Attached tabs above composer card (agent handover or reached limit)
      if (this.draft.handingOver && this.switchAgentId().length > 0) {
        Column() {
          HandoverBanner({
            agentId: this.switchAgentId(),
            agentName: this.switchAgentName() || this.switchAgentId(),
            hostName: this.host?.name || this.session.hostName,
            isDark: this.isDark,
            palette: this.palette,
            language: this.strings.language,
            textSizeIndex: this.textSizeIndex,
          });
        }
        .width('100%')
        .padding({ left: 16, right: 16 });
      } else if (this.switchWaits()) {
        Column() {
          this.SwitchAgentTab();
        }
        .width('100%')
        .padding({ left: 16, right: 16 });
      } else if (this.limitReached && !this.running() && this.online && !this.suppressLimitTab && !this.draft.switchTaken && !this.draft.switched) {
        Column() {
          this.LimitSwitchTab();
        }
        .width('100%')
        .padding({ left: 16, right: 16 });
      }

      if (this.pendingModeOption() !== undefined) {
        Column() {
          this.ModeSwitchBanner();
        }
        .width('100%')
        .padding({ left: 12, right: 12, bottom: 6 });
      }

      // Composer tray + card
      Column() {
        Stack({ alignContent: Alignment.TopStart }) {
          ThemeBackgroundLayer({
            region: 'composer',
            isDark: this.isDark,
            reduceMotion: this.reduceMotion,
          });
          Column({ space: 0 }) {
          // Rewound undo header (`Rewound N turns` + `Put back`)
          if (this.thread.rewound !== undefined) {
            Row({ space: 8 }) {
              YuyuIcon({ icon: 'undo', iconSize: 13, tint: this.palette.ink2 });
              Text(this.thread.rewound.turns === 1
                ? sessionStrings(this.strings.language).rewoundBannerOne
                : sessionStrings(this.strings.language).rewoundBannerMany.replace('{count}', String(this.thread.rewound.turns)))
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontColor(this.palette.ink2)
                .layoutWeight(1);
              if (this.isSpinningAction('putBack')) {
                TurnDots({ phase: 'edit', color: this.palette.control, dotGridSize: 14, reduceMotion: this.reduceMotion });
              } else {
                Text(sessionStrings(this.strings.language).putBackAction)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control)
                  .opacity(this.online && !this.isPendingAction('putBack') ? 1 : 0.45)
                  .padding({ left: 8, right: 4, top: 3, bottom: 3 })
                  .onClick((): void => this.handlePutBack());
              }
            }
            .width('100%')
            .padding({ left: 14, right: 12, top: 6, bottom: 7 })
            .backgroundColor(this.palette.subtle);
            Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
          }

          if (this.items.length > 0) {
            AttachmentTray({
              draftHost: this.draftHost, draftOwner: this.draftOwner, readUnsupported: this.readUnsupported,
              readDraftImage: this.readDraftImage,
              items: this.items,
              palette: this.palette,
              strings: this.strings,
              textSizeIndex: this.textSizeIndex,
              onRemoveAttachment: (key: string): void => this.onRemoveAttachment(key),
              onPasteAsText: (key: string): void => this.pasteAsText(key),
            });
          }

          // Pending ContentRef chips (@page:, @terminal, @device, @plugin) & inline GitHub PR/Issue chips
          if (this.draft.refs.length > 0 || this.chips.length > 0) {
            Scroll() {
              Row({ space: 6 }) {
                ForEach(this.draft.refs, (ref: ContentRefItem) => {
                  Row({ space: 5 }) {
                    YuyuIcon({
                      icon: ref.kind === 'page' ? 'browser' : ref.kind === 'terminal' ? 'terminal' :
                        ref.kind === 'device' ? 'phone' : 'plug',
                      iconSize: 12,
                      tint: this.palette.control,
                    });
                    Text(ref.name)
                      .fontSize(scaledFont(11.5, this.textSizeIndex))
                      .fontColor(this.palette.ink)
                      .maxLines(1)
                      .constraintSize({ maxWidth: 140 })
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                    Stack({ alignContent: Alignment.Center }) {
                      YuyuIcon({ icon: 'close', iconSize: 10, tint: this.palette.ink3 })
                        .accessibilityLevel('no-hide-descendants');
                    }
                    .width(22)
                    .height(22)
                    .responseRegion({ x: -13, y: -13, width: 48, height: 48 })
                    .accessibilityRole(AccessibilityRoleType.BUTTON)
                    .accessibilityText(this.strings.nsClose)
                    .onClick((): void => this.removePendingRef(refKey(ref)));
                  }
                  .padding({ left: 8, right: 7, top: 4, bottom: 4 })
                  .borderRadius(9)
                  .backgroundColor(this.palette.controlTint);
                }, (ref: ContentRefItem): string => refKey(ref));

                ForEach(this.chips, (chip: ComposerLinkChip) => {
                  GitHubReferenceChip({
                    reference: chip, references: this.threadRefs?.github, fallback: true,
                    palette: this.palette, language: this.strings.language, textSizeIndex: this.textSizeIndex,
                  });
                }, (chip: ComposerLinkChip): string => this.session.id + ':' + chip.href);
              }
              .padding({ left: 12, right: 12, top: 4, bottom: 4 });
            }
            .scrollable(ScrollDirection.Horizontal)
            .scrollBar(BarState.Off)
            .width('100%');
          }

          // TextArea + Plan B1 inline suggestion preview (`→|` sits in its own right column, zero overlap)
          Row() {
          Stack({ alignContent: Alignment.TopStart }) {
            TextArea({ placeholder: this.placeholder(), text: this.draftText(), controller: this.editor })
              .id('session-reply')
              .enabled(this.voice === null)
              .fontSize(scaledFont(16, this.textSizeIndex))
              .fontColor(this.palette.ink)
              .placeholderColor(this.palette.faint)
              .backgroundColor(Color.Transparent)
              .enterKeyType(this.returnToSend ? EnterKeyType.Send : EnterKeyType.NEW_LINE)
              .constraintSize({ minHeight: 53, maxHeight: 160 })
              .width('100%')
              .padding({ left: 14, right: 14, bottom: 2 })
              .onFocus((): void => {
                this.editorFocused = true;
                this.onWriting(true);
              })
              .onBlur((): void => {
                this.editorFocused = false;
                this.onWriting(false);
              })
              .onTouch((event: TouchEvent): void => this.touchEditor(event))
              .onKeyEvent((event: KeyEvent): void => this.handleKeyEvent(event))
              .onSubmit((): void => {
                if (this.returnToSend && !this.isPrimaryBusy()) {
                  void this.submit();
                }
              })
              .onTextSelectionChange((_start: number, end: number): void => {
                this.caret = end;
                const mq = mentionQueryAt(this.draftText(), Math.min(end, this.draftText().length));
                const prevQuery = this.activeMentionQuery?.query ?? null;
                const nextQuery = mq !== null ? mq.query : null;
                this.activeMentionQuery = mq;
                if (prevQuery !== nextQuery) this.onMentionQueryChange(nextQuery);
              })
              .onPaste((text: string, event: PasteEvent): void => this.pasteAttachment(text, event))
              .onChange((text: string): void => this.updateDraft(text));

            if (this.rawSuggestion() !== undefined) {
              Text(this.suggestionPreview())
                .fontSize(scaledFont(16, this.textSizeIndex))
                .lineHeight(scaledFont(22, this.textSizeIndex))
                .fontColor(this.palette.faint)
                .maxLines(3)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .width('100%')
                .padding({ left: 16, right: 6, top: 9, bottom: 8 })
                .hitTestBehavior(HitTestMode.None);
            }
          }
          .layoutWeight(1);

          if (this.rawSuggestion() !== undefined) {
            // Plan B1 trailing 28×22vp visual pill in its own 48×48 hit target beside TextArea (zero overlap).
            Stack({ alignContent: Alignment.Center }) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: 'arrow-right-to-line', iconSize: 13, tint: this.palette.ink3 })
                  .accessibilityLevel('no-hide-descendants');
              }
              .width(28)
              .height(22)
              .borderRadius(7.5)
              .backgroundColor(this.palette.card)
              .border({ width: 0.75, color: this.palette.lineStrong });
            }
            .width(48)
            .height(48)
            .accessibilityGroup(true)
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(sessionStrings(this.strings.language).suggestionEditThis)
            .onClick((): void => { this.acceptSuggestion(true); })
            .bindContextMenu(this.SuggestionMenu, ResponseType.LongPress);
          }
          }
          .width('100%')
          .alignItems(VerticalAlign.Bottom);

          // Bottom controls row inside composer card
          if (this.voice !== null) {
            VoiceRecordingBar({
              original: this.voice, target: this.session.id,
              palette: this.palette, language: this.strings.language, editor: this.editor,
              draft: (): VoiceDraft => this.voiceDraft(),
              keepAccountVoice: this.keepAccountVoice, voiceRevision: this.voiceRevision,
              keepVoice: this.keepVoice, connected: this.online,
              canSendDirectly: this.canSendVoice(), guardSend: this.guardVoiceSend,
              onDirectSend: (text: string): void => this.sendVoice(text),
              onFailure: (issue: VoiceIssue): void => { this.voiceIssue = issue; },
              insert: (text: string, caret: number): void => {
                this.caret = caret;
                this.updateDraft(text);
              },
              onClose: (): void => { this.voice = null; },
            });
          } else if (this.voiceIssue !== null) {
            VoiceErrorBanner({
              issue: this.voiceIssue, palette: this.palette, language: this.strings.language,
              busy: this.isPrimaryBusy(), onSettings: this.onOpenVoiceSettings,
              onDismiss: (): void => { this.voiceIssue = null; },
              onRetry: (): void => { this.voice = this.voiceDraft(true); },
            });
          }
          Row({ space: 4 }) {
            this.AttachButton();
            this.ModeChip();
            Row() {
              this.ModelChip();
            }
            .layoutWeight(1)
            .justifyContent(FlexAlign.End)
            .onSizeChange((_old: SizeOptions, next: SizeOptions): void => {
              if (typeof next.width === 'number' && next.width > 0) this.modelSlotWide = next.width;
            });
            if (!this.isPrimaryBusy()) {
              VoiceButton({
                palette: this.palette, language: this.strings.language,
                onStart: (): void => { this.voiceIssue = null; this.voice = this.voiceDraft(); },
              });
            }
            if (this.controls().separateStop) {
              Row() {
                if (this.isStopSpinning()) {
                  TurnDots({ phase: 'chase', color: this.palette.ink3, dotGridSize: 13, reduceMotion: this.reduceMotion });
                } else {
                  YuyuIcon({ icon: 'stop', iconSize: 13, tint: this.palette.ink3 });
                }
              }
              .width(30)
              .height(34)
              .justifyContent(FlexAlign.Center)
              .accessibilityText(this.strings.composerStop)
              .enabled(this.controls().stopEnabled && !this.isStopPending())
              .opacity(this.controls().stopEnabled ? (this.isStopPending() && !this.isStopSpinning() ? 0.55 : 1) : 0.45)
              .onClick((): void => this.handleSeparateStop());
            }
            Row() {
              Stack({ alignContent: Alignment.Center }) {
                if (this.isPrimarySpinning() || this.submitting || (this.draft.handingOver && !this.pending.isPending('primary'))) {
                  TurnDots({
                    phase: 'chase',
                    color: (this.controls().enabled || this.canSubmitSwitch()) &&
                      this.controls().action !== 'stop'
                      ? this.palette.primaryInk : this.palette.ink3,
                    dotGridSize: 16,
                    reduceMotion: this.reduceMotion,
                  });
                } else {
                  YuyuIcon({
                    icon: this.controls().action === 'stop' ? 'stop' :
                      this.controls().action === 'queue' ? 'clock' : 'send-up',
                    iconSize: this.controls().action === 'stop' ? 15 : 17,
                    tint: (this.controls().enabled || this.canSubmitSwitch()) &&
                      this.controls().action !== 'stop'
                      ? this.palette.primaryInk : this.palette.threadFaint,
                  });
                }
              }
              .width(34)
              .height(34)
              .borderRadius(17)
              .backgroundColor(
                (this.controls().enabled || this.canSubmitSwitch()) &&
                this.controls().action !== 'stop' && !this.draft.handingOver
                  ? this.palette.primaryBg : this.palette.selected,
              );
            }
            .responseRegion({ x: -7, y: -7, width: 48, height: 48 })
            .onClick(this.primaryClick())
            .enabled((this.controls().enabled || this.canSubmitSwitch()) && !this.isPrimaryBusy())
            .accessibilityText(this.actionLabel())
            .bindContextMenu(this.SendActions, ResponseType.LongPress);
          }
          .visibility(this.voice === null ? Visibility.Visible : Visibility.None)
          .width('100%')
          .padding({ left: 8, right: 8, bottom: 8 })
          .onSizeChange((_old: SizeOptions, next: SizeOptions): void => {
            if (typeof next.width === 'number' && next.width > 0) this.controlsWide = next.width;
          })
          .onAreaChange((_old: Area, next: Area): void => {
            this.controlsY = Number(next.globalPosition.y);
            this.measure();
          });
          }
          .width('100%')
          .padding({ top: this.thread.rewound !== undefined ? 0 : 7 });
        }
        .width('100%')
        .backgroundColor(this.palette.composerBg)
        .borderRadius(this.palette.radii.composerCard)
        .border({ width: 0.5, color: this.palette.composerBorder })
        .shadow({ radius: 6, color: '#12000000', offsetY: 2 })
        .clip(true);

        // Keyboard-aware tray folding: fold host/project tray row while editor is focused
        if (!this.editorFocused) {
          Row({ space: 8 }) {
            Row({ space: 6 }) {
              Stack({ alignContent: Alignment.BottomEnd }) {
                YuyuIcon({ icon: this.host?.platform === 'win32' ? 'windows' : 'computer', iconSize: 13, tint: this.palette.ink3 });
                ConnectionMark({ signal: this.host?.signal ?? (this.online ? 'connected' : 'offline'), palette: this.palette, dotSize: 5 });
              }
              Text(this.session.hostName)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink2)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .constraintSize({ maxWidth: this.trayWide >= 460 ? 220 : (this.hasPlanLimit() ? 88 : 112) });
            }
            .flexShrink(0)
            .onAreaChange((_old: Area, next: Area): void => {
              this.trayItemY = Number(next.globalPosition.y);
              this.measure();
            });
            Row({ space: 6 }) {
              ProjectIconMark({
                icon: this.session.scratch === true || this.session.projectName.length === 0 ? undefined : this.projectIcon,
                markSize: 15,
                fallbackKind: this.session.scratch === true || this.session.projectName.length === 0 ? 'dashed' : 'folder',
                repo: this.session.scratch === true ? false : this.projectRepo,
                defaultIconTint: this.palette.ink3,
                palette: this.palette,
              });
              Text(this.session.scratch === true || this.session.projectName.length === 0
                ? this.strings.homeNoProject : this.session.projectName)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink2)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
            }
            .layoutWeight(1)
            .clip(true);

            if (!this.online && this.canSend) {
              Text(sessionStrings(this.strings.language).whenConnected)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .flexShrink(0);
            } else if (this.note.length > 0) {
              Text(this.note)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .flexShrink(0);
            } else if (this.online && this.slowHost) {
              SlowConnectionPill({
                label: slowConnectionShortText(this.strings.language),
                palette: this.palette,
                textSizeIndex: this.textSizeIndex,
              });
            } else if (this.hasPlanLimit() || this.hasContext() || this.currentCachePhase() !== null) {
              Row({ space: 8 }) {
                // Prompt cache tray indicator (warm/ending countdown or cold dot)
                if (this.currentCachePhase() !== null) {
                  Row({ space: 3 }) {
                    YuyuIcon({
                      icon: 'timer',
                      iconSize: 13,
                      tint: this.currentCachePhase() === 'warm'
                        ? this.palette.ok
                        : this.currentCachePhase() === 'ending'
                          ? this.palette.warning
                          : this.palette.ink3,
                    });
                    if (this.currentCachePhase() !== 'expired') {
                      Text(this.cacheCountdownText())
                        .fontSize(scaledFont(11.5, this.textSizeIndex))
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontColor(this.palette.ink3)
                        .maxLines(1);
                    }
                  }
                  .constraintSize({ minHeight: 34 })
                  .alignItems(VerticalAlign.Center)
                  .onClick((): void => this.onOpenInfo());
                }

                if (this.hasPlanLimit()) {
                  Row({ space: 5 }) {
                    LimitRing({
                      percent: this.limitReached ? 100 : this.limitPercent,
                      level: this.limitLevel,
                      showRemaining: this.planLimitDisplayMode === 'left',
                      ringSize: 16,
                      strokeWidth: 2.5,
                      palette: this.palette,
                    });
                    Text(this.shownLimitText())
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink2)
                      .maxLines(1);
                  }
                  .constraintSize({ minHeight: 34 })
                  .alignItems(VerticalAlign.Center)
                  .accessibilityGroup(true)
                  .accessibilityText(this.limitLabel.length > 0 ? `${this.limitLabel} ${this.shownLimitText()}` : this.shownLimitText())
                  .onClick((): void => this.onOpenInfo());
                }
                if (this.hasContext()) {
                  Row({ space: 5 }) {
                    ContextPie({
                      share: this.contextShare(),
                      pieSize: 16,
                      palette: this.palette,
                    });
                    Text(this.contextPending() ? '—' : `${Math.round(this.contextShare() * 100)}%`)
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink2)
                      .maxLines(1);
                  }
                  .constraintSize({ minHeight: 34 })
                  .alignItems(VerticalAlign.Center)
                  .accessibilityGroup(true)
                  .accessibilityText(this.contextPending()
                    ? sessionStrings(this.strings.language).session
                    : `${Math.round(this.contextShare() * 100)}%`)
                  .onClick((): void => this.onOpenInfo());
                }
              }
              .flexShrink(0)
              .opacity(this.online ? 1 : 0.45);
            }
          }
          .width('100%')
          .constraintSize({ minHeight: 34 })
          .padding({ left: 18, right: 18 })
          .alignItems(VerticalAlign.Center)
          .onSizeChange((_old: SizeOptions, next: SizeOptions): void => {
            if (typeof next.width === 'number' && next.width > 0) this.trayWide = next.width;
          });
        }
      }
      .width('100%')
      .padding({ left: TRAY_PADDING_VP, right: TRAY_PADDING_VP, bottom: 2 })
      .borderRadius(30)
      .backgroundColor(this.palette.tray)
      .onAreaChange((_old: Area, next: Area): void => {
        this.composerY = Number(next.globalPosition.y);
        this.measure();
      });
    }
    .width('100%')
    .padding({
      left: Math.max(0, this.cardInset - TRAY_PADDING_VP),
      right: Math.max(0, this.cardInset - TRAY_PADDING_VP),
      bottom: this.bottomInset,
    })
    .backgroundColor(this.palette.app);
  }

  // MARK: The controls

  @Builder
  private AttachButton() {
    Row() {
      YuyuIcon({ icon: 'plus', iconSize: 20, tint: this.palette.threadMuted });
    }
    .width(34)
    .height(34)
    .justifyContent(FlexAlign.Center)
    .borderRadius(10)
    .backgroundColor(this.openCard === 'commands' ? this.palette.subtle : Color.Transparent)
    .responseRegion({ x: -7, y: -7, width: 48, height: 48 })
    .accessibilityRole(AccessibilityRoleType.BUTTON)
    .onClick((): void => this.onCardToggle('commands'))
    .accessibilityText(sessionStrings(this.strings.language).addAttachment);
  }

  private showsVoiceButton(): boolean {
    return !this.isPrimaryBusy() && (this.voiceCloud || supportsVoiceInput() === true);
  }

  private estimatedRowWidth(): number {
    const width = this.windowWidthVp > 0 ? this.windowWidthVp : 390;
    return Math.min(width, 760) - TRAY_PADDING_VP * 2 - Math.max(0, this.cardInset - TRAY_PADDING_VP) * 2;
  }

  /** Remaining controls-row width for the mode label after reserving model and trailing buttons. */
  private modeTextMaxWidth(): number {
    const rowWide = this.controlsWide > 0 ? this.controlsWide
      : (this.trayWide > 0 ? this.trayWide : this.estimatedRowWidth());
    let reserved = CONTROLS_ROW_PADDING_VP + ATTACH_BUTTON_VP + MODE_CHIP_CHROME_VP +
      MODEL_SLOT_MIN_VP + SEND_BUTTON_VP + CONTROLS_ROW_GAP_VP * 3;
    if (this.showsVoiceButton()) reserved += VOICE_BUTTON_VP + CONTROLS_ROW_GAP_VP;
    if (this.controls().separateStop) reserved += STOP_BUTTON_VP + CONTROLS_ROW_GAP_VP;
    return Math.max(0, Math.min(MODE_LABEL_MAX_VP, rowWide - reserved));
  }

  /** Full mode button label for screen readers even when the visible text ellipsizes. */
  private modeChipSpoken(): string {
    const title = sessionStrings(this.strings.language).mode;
    const label = this.modeChipLabel();
    return label.length > 0 ? `${title}: ${label}` : title;
  }

  @Builder
  private ModeChip() {
    if (this.botPermissionSync.length > 0) {
      Text(this.botPermissionSync).fontSize(14).fontColor(this.palette.ink3);
    } else if (this.modeOption() !== undefined) {
      Row({ space: 4 }) {
        YuyuIcon({
          icon: modeIconOf(this.modeChipValue(), this.modeChipName(), this.session.agentId),
          iconSize: 18,
          tint: isFullAccessMode(this.modeChipValue(), this.modeChipName(), this.session.agentId)
            ? this.palette.dangerStrong : this.palette.ink,
        })
          .accessibilityLevel('no-hide-descendants');
        Text(shortPermissionModeLabel(
          this.modeChipValue(), this.modeChipName(), this.strings.language, this.modeChipLabel(), this.session.agentId))
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(isFullAccessMode(this.modeChipValue(), this.modeChipName(), this.session.agentId)
            ? this.palette.dangerStrong : this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .constraintSize({ maxWidth: this.modeTextMaxWidth() });
      }
      .constraintSize({ minHeight: 34 })
      .padding({ left: 4, right: 4 })
      .borderRadius(10)
      .backgroundColor(this.openCard === 'mode' ? this.palette.subtle : Color.Transparent)
      .opacity(this.draft.switchTaken ? 0.45 : 1)
      .responseRegion(minTouchRegion(34))
      .accessibilityGroup(true)
      .accessibilityRole(AccessibilityRoleType.BUTTON)
      .onClick((): void => {
        if (!this.draft.switchTaken) this.onCardToggle('mode');
      })
      .accessibilityText(this.modeChipSpoken());
    }
  }

  private modelLineMaxWidth(): number {
    if (this.modelSlotWide <= 0) return 220;
    return Math.max(40, this.modelSlotWide - 46 - (this.speedBadge() !== null ? 58 : 0));
  }

  @Builder
  private ModelChip() {
    Row({ space: 4 }) {
      OnlineMark({
        agentId: this.session.agentId,
        agentName: this.session.agentName,
        markSize: 16,
        online: this.online,
        isDark: this.isDark,
        cardColor: this.palette.card,
      });
      ModelNameLine({
        words: this.modelChipWords(),
        note: this.shownEffort(),
        nameWeight: FontWeight.Medium,
        nameColor: this.noModelSourcesActive() ? this.palette.warning : this.palette.ink,
        originColor: this.palette.threadMuted,
      }).constraintSize({ maxWidth: this.modelLineMaxWidth() });
      if (this.speedBadge() !== null) {
        Row({ space: 2.5 }) {
          YuyuIcon({ icon: 'bolt', iconSize: 11, tint: this.speedBadge() === 'ultrafast' ? this.palette.warning : this.palette.control });
          Text(this.speedLabel())
            .fontSize(11)
            .maxFontScale(1)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.speedBadge() === 'ultrafast' ? this.palette.warning : this.palette.control);
        }
        .padding({ left: 5, right: 5, top: 2, bottom: 2 })
        .constraintSize({ minHeight: 18 })
        .borderRadius(5)
        .backgroundColor(this.speedBadge() === 'ultrafast' ? this.palette.warningTint : this.palette.controlTint);
      }
      YuyuIcon({ icon: 'chevron-down', iconSize: 14, tint: this.palette.threadFaint });
    }
    .constraintSize({ minHeight: 34, maxWidth: '100%' })
    .padding({ left: 4, right: 4 })
    .borderRadius(10)
    .clip(true)
    .backgroundColor(this.openCard === 'model' ? this.palette.subtle : Color.Transparent)
    .opacity(this.draft.switchTaken ? 0.45 : 1)
    .onClick((): void => {
      if (!this.draft.switchTaken) this.onCardToggle('model');
    })
    .accessibilityGroup(true)
    .accessibilityText(this.modelChipSpoken());
  }
}
