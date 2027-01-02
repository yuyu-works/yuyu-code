import type { LinkApproval } from '../components/ElicitationCards';
import { text } from '@kit.ArkGraphics2D';
import { transcriptHit } from '../components/TranscriptSearch';
import type { TranscriptHit } from '../components/TranscriptSearch';
import { accountSession } from '../state/AccountState';
import { securityLock } from '../state/SecurityLockStore';
import { showAppAlert } from '../state/AppAlert';
import type {
  AgentProvidersConfig,
  AnswerCheck,
  AskedRequest,
  ArtifactSummary,
  BotGrantLevel,
  BotWorkBackup,
  BotWorkFailureState,
  BoundModelProvider,
  CarriedContentRef,
  ContentRefItem,
  ConversationRow,
  DecisionEntry,
  EditFromFacts,
  FlingScrollSample,
  GitPanelStatus,
  HostModelProvider,
  HostSignal,
  HostSummary,
  ImageBlobRef,
  MarkdownBlock,
  MediaItem,
  NoticeCardActions,
  ModelWords,
  RetryTarget,
  SessionError,
  SessionStartFailureState,
  OpenRequest,
  BotRequest,
  OutlineEntry,
  PinScope,
  QuestionAnswer,
  QueuedMessage,
  QueueMoveOutcome,
  SessionCommand,
  SessionConfig,
  SessionOrigin,
  SessionProviderView,
  SessionStatus,
  SessionSummary,
  SessionThread,
  SessionViewer,
  StepCheckPickItem,
  StepHoldBarState,
  SwarmActivityCounts,
  SwarmPendingApproval,
  SwitchAgentBasic,
  SwitchAgentCandidate,
  SwitchAgentChoices,
  SwitchAgentStartOptions,
  TaskSummary,
  TaskStepSummary,
  TaskViewSummary,
  ThreadEntry,
  WorktreeGoneBarState,
  ThreadRefTarget,
} from '@yuyu/kit';
import {
  IOS_PARITY_UI,
  botChatForSessionId,
  allocTargetSightViewportOwner,
  setTargetSightViewportHeight,
  botJobEntryId,
  botJobResultEntryId,
  buildMediaViewerList,
  canonicalMediaFileKey,
  classifyLocalFileLink,
  displayYuyuToolMediaName,
  computeEditFromFacts,
  countSwarmActivity,
  decisionEntryOf,
  defaultBotChat,
  dockOpenRequests,
  editableEntryIds,
  effectiveSessionPinScope,
  extractMediaReferencesFromMarkdown,
  filterSessionDockRequests,
  findBotWorkRequest,
  findInLoadedEntries,
  goneWorktreeHidesComposer,
  latestStepRound,
  latestWorkflowRound,
  parseGitHubReference,
  hasRetryableFailureForSwitch,
  isBooleanOption,
  isBotWorkHostRestrictedRequest,
  isRetryBlockedByLegacyPausedQueue,
  isWorktreeGone,
  isWorktreeUnreadable,
  mediaBlobSourceKey,
  mediaCarriedSourceKey,
  mediaDisplayName,
  mediaFileSourceKey,
  needsRewindConfirmation,
  newestWorkflow,
  normalizeProjectPathKey,
  rawSessionIdOf,
  remoteStepTask,
  resolveBackupRetryExecution,
  resolveBotWorkFailure,
  resolveSessionStartFailure,
  resolveStepHeldByUser,
  resolveStepHoldBarState,
  sessionStartFailureDetail,
  sessionStartFailureShowStartOver,
  resolveNoticeCardActionsMap,
  resolvePlainRetryExecution,
  resolveSwitchAgentExecution,
  resolveSwitchAgentTargets,
  resolveWorktreeGoneBarState,
  sanitizeOutlineEntries,
  sessionContinuesAtOf,
  showingPendingModel,
  stepCheckDataOf,
  stepSessionKey,
  AnswerNotShown,
  AnswerPause,
  askedRequestOf,
  computeThreadWindow,
  DockPlace,
  flingVelocityAfterPrepend,
  PREPEND_ANCHOR_MAX_WAIT_MS,
  PREPEND_ANCHOR_POLL_MS,
  preservedOffsetAfterPrepend,
  waitingOpenRequests,
  waitingPermission,
  workflowSourceId,
  workflowStepName,
} from '@yuyu/kit';
import { common } from '@kit.AbilityKit';
import { pasteboard } from '@kit.BasicServicesKit';
import type { VoiceDraft } from '../state/VoiceInputController';
import type { AttachmentSource } from '../state/AttachmentPicker';
import { ATTACHMENT_COUNT } from '../state/AttachmentDraft';
import type { RevisionTarget } from '../state/ArtifactRevision';
import type { AppStore } from '../state/AppStore';
import { formatAppActionFailure } from '../state/ActionFeedback';
import { inputHistory, mergeComposerCommands, sideQuestion } from '../state/ComposerInput';
import type { SentText } from '../state/ComposerInput';
import { ThreadPlace, type ReadingPlace } from '../state/ThreadPlace';
import { ownAnswers } from '../state/HostSessions';
import { sessionWorktreeQuestion } from '../state/WorktreeQuestions';
import { resolveThreadRefBotChat, ThreadRefDirectory } from '../state/ThreadRefDirectory';
import { scrollOffsetToShowField } from '../state/ThreadFieldScroll';
import { usageLimitsBarName } from '../state/UsageLimitsFormat';
import type { UsageLimitsCardWindow, UsageLimitsHost, UsageLimitsWindow } from '../state/UsageLimitsModel';
import { resolveLimitBackupAccount } from '../state/LimitBackupAccount';
import type { LimitBackupAccount } from '../state/LimitBackupAccount';
import {
  isBackupAccountAvailable,
  resolveComposerTightestLimit,
  resolveSessionLimitNotice,
} from '../state/SessionLimitRecovery';
import type { ResolvedSessionLimitNotice } from '../state/SessionLimitRecovery';
import type { LiveAgent, LiveAgentStatus } from '../state/LiveSessions';
import type { AgentStartOptions } from '../state/BotProtocol';
import {
  botWorkStartFailedTitleText,
  sessionCouldNotContinueText,
  sessionStoppedTitleText,
  legacyPausedQueueRetryBlockedText,
  noticeContinuePromptText,
  noticeRetryWithBackupText,
  noticeSwitchAgentText,
} from '../yuyu/YuyuSessionRecoveryText';
import { resolveProtectedPalette } from '../theme/Palette';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { sessionStrings } from '../theme/SessionStrings';
import { projectStrings } from '../theme/ProjectStrings';
import { overviewStrings } from '../theme/OverviewStrings';
import { requestStrings } from '../theme/RequestStrings';
import { workbenchSwarmCopy } from '../theme/WorkbenchSwarmStrings';
import { scaledFont } from '../theme/Typography';
import { botV2Strings } from '../theme/BotV2Strings';
import type { NewBotPrefill } from '../theme/BotV2Strings';
import { connectionDroppedUnansweredText, denyBlockedText, hostAppIssueText, sideAnswerReadyText } from '../yuyu/YuyuSessionText';
import { PanelCover } from '../components/BackStep';
import { EmptyReplyNotice } from '../components/EmptyReplyNotice';
import { BotWorkReadOnlyBar } from '../components/BotThreadCardsV2';
import { CodexDeviceSignInSheet } from '../components/CodexDeviceSignInSheet';
import { ComposerBar } from '../components/ComposerBar';
import { ContextSheet } from '../components/ContextSheet';
import { DecisionCompareSheet } from '../components/DecisionCards';
import { EditFromHereSheet } from '../components/EditFromHereSheet';
import { YuyuIcon } from '../components/YuyuIcon';
import { agentAccountLabel } from '../components/LimitReachedNotice';
import { NoticeCard } from '../components/NoticeCard';
import { SwitchAgentRetrySheet } from '../components/SwitchAgentRetrySheet';
import { WorktreeGoneBar, WorktreeGoneNote } from '../components/WorktreeGoneBar';
import { WorktreeSetupCard } from '../components/WorktreeSetupCard';
import { flattenPluginSources } from '../components/MentionList';
import type { PluginMentionGroupResult } from '../components/MentionList';
import { OutlineScrubber } from '../components/OutlineScrubber';
import { BotJobSheet } from '../components/PersonalAgentSheets';
import type { BotJobSheetRequest } from '../components/PersonalAgentSheets';
import { archiveSessionWithPinUndo, executePinChoice } from '../components/PinPlaceSheet';
import type { PinTarget } from '../components/PinPlaceSheet';
import { TurnDots } from '../components/TurnDots';
import { RoutineRunBanner } from './RoutinePage';
import { ComposerMenuLayer } from '../components/NewSessionComposer';
import type { ComposerCardKind, ComposerGeometry } from '../components/NewSessionComposer';
import { PlanStrip, planStripVisible } from '../components/PlanStrip';
import { ReadOnlyBar } from '../components/ReadOnlyBar';
import { askWorktreeRemoval } from '../components/WorktreeRemovalSheet';
import { RequestDock } from '../components/RequestDock';
import { BotLiveWorkStrip } from '../components/BotApprovalViews';
import { RunStatusLine } from '../components/RunStatusLine';
import { BoardWorkButton } from '../components/BoardWorkButton';
import { SessionBarMenuLayer } from '../components/SessionBarMenus';
import type { SessionBarMenuKind, SessionPanelKind, SessionSheetPanelKind } from '../components/SessionBarMenus';
import { YuyuSessionHeader } from '../yuyu/parity/YuyuSessionHeader';
import { SessionFindBar, SessionHeader } from '../components/SessionHeader';
import { ThemeBackgroundLayer } from '../components/ThemeBackgroundLayer';
import { GitHubReferenceSheet } from '../components/GitSheets';
import { PluginLinkSheet } from '../components/PluginLinkSheet';
import type { PluginLinkResult, PluginLinkTarget } from '../state/PluginPanelProtocol';
import { SessionPanelSheet } from '../components/SessionPanelSheets';
import {
  ForkChoiceSheet,
  RateLimitCard,
  SessionBranchesSheet,
  SessionDelegateSheet,
  SessionExportSheet,
  SessionOutlineSheet,
} from '../components/SessionSheets';
import { SideChatSheet } from '../components/SideChatSheet';
import { SubagentBar } from '../components/SubagentViews';
import { SubagentInfoSheet } from '../components/SubagentInfoSheet';
import { SwarmThreadApprovalRows } from '../components/SwarmMarks';
import type { SwarmSidebarMember } from '../state/SwarmProtocol';
import { StoreThreadEntryView, ThreadEntryView } from '../components/ThreadEntryView';
import type { ThreadHostMetaBox, ThreadPaletteBox, ThreadStringsBox } from '../components/ThreadRowBoxes';
import { ThreadRefDetailsSheet } from '../components/ThreadRefViews';
import { ThreadCarriedRefsView } from '../components/ThreadRichCards';
import {
  AlsoOpenOnCapsule,
  BotWorkHeaderPill,
  ComputerUseLiveBanner,
} from '../components/ThreadParityCards';
import type { StepPickName } from '../components/ThreadParityCards';
import { WorkLine } from '../components/WorkLine';
import { StepHoldRow } from '../components/StepHoldRow';
import { WorkflowStopDialog } from '../components/WorkflowStopDialog';
import { AudioClipView, LocalFilePreviewSheet, MediaViewerSheet } from '../components/MediaViewerSheet';
import { ArtifactViewerPage } from './ArtifactViewerPage';
import { showAppToast } from '../components/ToastOverlay';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { pendingErrorMessage } from '../yuyu/YuyuPendingText';
import { BOTTOM_INSET_KEY, HOST_FOREGROUND_KEY, KEYBOARD_UP_KEY } from '../entryability/EntryAbility';
import { codexSignInText } from '../yuyu/YuyuCodexSignInText';
import { returnCopy } from '../yuyu/YuyuWorkflowReturnText';
import { rpcFailureWords } from '../yuyu/YuyuServerCopy';
import { minTouchRegion } from '../theme/TouchRegion';

const THREAD_HORIZONTAL_INSET_VP: number = 16;

type ActiveSheetKind =
  | 'none'
  | 'info'
  | 'sideChat'
  | 'panel'
  | 'pr'
  | 'pluginLink'
  | 'editFromHere'
  | 'media'
  | 'audio'
  | 'localFile'
  | 'artifact'
  | 'outline'
  | 'branches'
  | 'export'
  | 'delegate'
  | 'codexSignIn'
  | 'switchAgent'
  | 'threadRef';

const STEP_HOLD_TIMEOUT_MS: number = 15000;

interface HeldStep {
  key: string;
  stableKey: string;
  roundId: string;
  hostId: string;
  taskId: string;
  stepId: string;
  projectPath: string;
  bar: StepHoldBarState;
  source?: string;
}

export interface ThreadReading {
  sessionId: string;
  offset: number;
  followReplies: boolean;
  expandedKeys: string[];
  /** First rendered row id when leaving the session, so restoring offset aligns with the same window. */
  anchorRowId?: string;
}

interface PrependScrollAnchor {
  sessionId: string;
  firstRowId: string;
  anchorHeight: number;
  resumeFlingVelocity: number;
  waitStartedAtMs: number;
}

export interface ThreadVisit {
  reading?: ThreadReading;
  save: (reading: ThreadReading) => void;
  consume: (entry: string, request: string) => void;
}

const EMPTY_STRING_SET: Set<string> = new Set<string>();
const EMPTY_CARRIED_REFS: CarriedContentRef[] = [];
const EMPTY_AGENT_OPTIONS: AgentStartOptions[] = [];
const EMPTY_PROVIDERS: HostModelProvider[] = [];
const EMPTY_HOST_AGENTS: LiveAgent[] = [];

interface EditableEntryIdsCache {
  live: boolean;
  rewind: boolean;
  archived: boolean;
  thread: SessionThread;
  entries: ThreadEntry[];
  entriesLen: number;
  origin: SessionOrigin | undefined;
  noRewind: boolean | undefined;
  status: SessionStatus | undefined;
  ids: Set<string>;
}

interface SwitchAgentChoicesCache {
  providersRevision: number;
  hostId: string;
  currentAgentId: string;
  summary: SessionSummary | undefined;
  botWorkBackup: BotWorkBackup | undefined;
  rawAll: LiveAgentStatus[] | undefined;
  rawAllLen: number;
  rawLive: LiveAgent[] | undefined;
  rawLiveLen: number;
  rawOpts: AgentStartOptions[] | undefined;
  rawOptsLen: number;
  providers: HostModelProvider[];
  providersLen: number;
  agentProviders: Record<string, AgentProvidersConfig> | undefined;
  language: string;
  base: SwitchAgentChoices;
  usageLimitHosts: UsageLimitsHost[] | undefined;
  usageLimitHostsLen: number;
  backupCheckedAt: number;
  result: SwitchAgentChoices;
}

interface CachedCarriedRefs {
  carriedRefs: CarriedContentRef[];
  carriedRefsLen: number;
  hasImages: boolean;
  result: CarriedContentRef[];
}

@Component
export struct SessionDetailPage {
  threadVisit?: ThreadVisit;
  private restoreOffset?: number;
  private lastOffset?: number;
  private editableCache?: EditableEntryIdsCache;
  private switchChoicesCache?: SwitchAgentChoicesCache;
  private carriedRefsCache?: WeakMap<ThreadEntry, CachedCarriedRefs>;
  private paletteBox: ThreadPaletteBox | undefined = undefined;
  private stringsBox: ThreadStringsBox | undefined = undefined;
  private hostMetaBox: ThreadHostMetaBox | undefined = undefined;
  private readBlobUrl: (key: string) => string | undefined = (key: string): string | undefined =>
    this.store?.sessionBlobsByKey !== undefined ? this.store.sessionBlobsByKey[key] : undefined;
  @State private paletteVersion: number = 0;
  @State private hostMetaVersion: number = 0;
  @State private renderStart: number = 0;
  private windowSessionId: string = '';
  private windowInitialized: boolean = false;
  private windowAnchorRowId: string = '';
  private restoreAnchorRowId: string = '';
  private restoreNeedsFullHistory: boolean = false;
  private prependAnchor?: PrependScrollAnchor;
  private prependFallbackTimer: number = -1;
  private pendingWindowExpandGrowth: boolean = false;
  private flingSamples: FlingScrollSample[] = [];
  private resumingPrependFling: boolean = false;
  private bottomStateTracked: boolean = false;
  private lastBottomStateKey: string = '';
  private lastSecondRowId: string = '';
  private lastSecondRowRev: number = 0;
  private pendingBottomGrowth: boolean = false;
  private closed: boolean = false;
  private linkVisit: number = 0;
  private editor: TextAreaController = new TextAreaController();
  @ObjectLink @Watch('onStoreChanged') store: AppStore;
  @Prop @Watch('resetScroll') sessionId: string;
  @Prop @Watch('onSearchHitChanged') searchEntryId: string = '';
  @Prop @Watch('onSearchHitChanged') searchPos: number = -1;
  @Prop @Watch('onSearchHitChanged') fromParitySearch: boolean = false;
  /** The finished request whose result the chat was opened for, as from its notification. */
  @Prop @Watch('revealJob') revealRequestId: string = '';
  @Prop @Watch('onPaletteChanged') palette: ThemePalette;
  @Prop @Watch('onStringsChanged') strings: YuyuStrings;
  @Prop splitDetail: boolean = false;
  @Prop showBackButton: boolean = true;
  @Prop showPanelButton: boolean = true;
  @Prop hideHeader: boolean = false;
  @Prop @Watch('syncDockPlace') hideComposer: boolean = false;
  @Prop contentMaxWidth: number = 760;
  /** A task the Bot of this chat has running, shown on a strip above the bar. */
  @Prop botWork: BotRequest | undefined = undefined;
  @Prop botWorkCount: number = 0;
  onOpenBotWork: () => void = () => {};
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @StorageProp(KEYBOARD_UP_KEY) @Watch('onKeyboardChanged') keyboardUp: boolean = false;
  @Prop botSideChat: boolean = false;
  @State private sideDraftForAgent: string = '';
  private lastSideAnswer?: string;
  @Prop botChatCeiling: BotGrantLevel | '' = '';
  @Prop botPermissionSync: string = '';
  @Prop botHostVersion: string = '';
  @Prop modeFooterNote: string = '';
  @Prop modeFooterActionTitle: string = '';
  /** Whether the Swarm panel is currently visible for this session. */
  @Prop swarmPanelOpen: boolean = false;
  /** Monotonic `<seq>:<action>` signal from Workbench / keyboard shortcuts. */
  @Prop @Watch('onExternalActionChanged') externalActionSignal: string = '';
  @State followReplies: boolean = true;
  @State searching: boolean = false;
  @State searchRowId: string = '';
  @State private searchHit: TranscriptHit | null = null;
  private searchText?: TextController;
  private currentSearch?: () => boolean;
  @State expandedKeys: string[] = [];
  @State card: ComposerCardKind = 'none';
  @State private modelRefreshFailed: boolean = false;
  private modelRequest: number = 0;
  @State private recalled: SentText | undefined = undefined;
  private recalledSession: string = '';
  /** What the page wrote into the composer for the user, until they change or send it. */
  @State private written: string = '';
  @State geometry: ComposerGeometry = { controlsY: 0, trayItemY: 0, composerY: 0 };

  // Session bar dropdown menus, inline rename, find bar, and interactive sheets.
  @State barMenu: SessionBarMenuKind = 'none';
  @State headerBarHeight: number = 55;
  @State renaming: boolean = false;
  @State renameDraft: string = '';
  @State finding: boolean = false;
  bindInputEscape?: (dismiss: () => boolean) => () => void;
  private releaseInputEscape?: () => void;
  @State findQuery: string = '';
  @State findMatches: string[] = [];
  @State findIndex: number = 0;
  @State findTargetEntryId: string = '';
  @State sheetOpen: boolean = false;
  @State activeSheetKind: ActiveSheetKind = 'none';
  @State activePanel: SessionSheetPanelKind = 'files';
  @State activePrUrl: string = '';
  @State private pluginLink: PluginLinkTarget | undefined = undefined;
  @State private pluginLinkResult: PluginLinkResult = {};
  private pluginLinkGeneration: number = 0;
  @State mediaViewerItems: MediaItem[] = [];
  @State mediaViewerInitialKey: string = '';
  @State audioPreviewPath: string = '';
  @State audioPreviewName: string = '';
  @State localPreviewPath: string = '';
  @State localPreviewLine: number = 0;
  @State viewingArtifact: ArtifactSummary | null = null;
  @State viewingArtifactPlace: string = '';
  @State viewingArtifactInTrash: boolean = false;
  @State viewingResultSessionId: string = '';
  @State viewingArtifactOpenLatest: boolean = false;
  @State jobSheet: BotJobSheetRequest | null = null;
  @State jobSheetOpen: boolean = false;
  /** The entry the chat was just scrolled to for the user, while its card is outlined. */
  @State flashEntryId: string = '';
  @State toastMessage: string = '';
  @State seenChangesKey: string = '';
  @State seenArtifactsCount: number = -1;
  @State suppressedDockSignature: string = '';
  /** A card was handled elsewhere and folded a moment ago, so the ones near it moved; see `AnswerPause`. */
  @State cardsWait: boolean = false;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('onForegroundChanged') hostForeground: boolean = true;
  /** Tells a request that came up by itself while the composer stood there from one the user opened. */
  private dockPlace: DockPlace = new DockPlace();
  private writing: boolean = false;
  private cardsPause: AnswerPause = new AnswerPause(ownAnswers, (waits: boolean): void => { this.cardsWait = waits; });
  @State hasNewBelow: boolean = false;
  @State outlineEntries: OutlineEntry[] = [];
  @State editFromTargetId: string = '';
  @State editFromFacts: EditFromFacts | null = null;
  @State editFromBusy: boolean = false;
  @State editFromError: string = '';
  @State mentionFiles: string[] = [];
  @State pluginMentionGroups: PluginMentionGroupResult[] = [];
  @State mentionSearching: boolean = false;
  @State forkChoiceOpen: boolean = false;
  @State forkTargetEntryId: string = '';
  /** The workflow the user is asked about before it stops. */
  @State private stopTaskId: string = '';
  @State private stopHostId: string = '';
  @State private stepBusy: boolean = false;
  private stepStopGuard?: (view?: TaskViewSummary) => boolean;
  private stepTaskRead: string = '';
  private cancelStepAction?: () => void;
  @State compareDecision: DecisionEntry | null = null;
  @State compareInitialOptionId: string = '';
  @State continueCancelledLocally: boolean = false;
  @State switchAgentSource: 'notice_card' | 'limit_card' | 'startup_card' = 'limit_card';
  private switchFailure?: RetryTarget;
  private menuFailure?: RetryTarget;
  @State noticeActionBusy: boolean = false;
  @State private startOverBusy: boolean = false;
  @State private pendingRev: number = 0;
  @State threadRefTarget: ThreadRefTarget | null = null;
  private threadRefs: ThreadRefDirectory = new ThreadRefDirectory();
  private sightViewportOwner: number = allocTargetSightViewportOwner();

  private pending: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingRev++;
  });
  private scroller: Scroller = new Scroller();
  private place: ThreadPlace = new ThreadPlace();
  private resting?: ReadingPlace;
  private scrollTimer: number = -1;
  private fieldRevealTimer: number = -1;
  @State focusedFieldId: string = '';
  private viewportHeight: number = 0;
  private fieldScrolledAway: boolean = false;
  private touchActive: boolean = false;
  private touchDragging: boolean = false;
  private touchStartY: number = 0;
  private userScrollGesture: boolean = false;
  private revealingFocusedField: boolean = false;
  private searchTimer: number = -1;
  private findTimer: number = -1;
  private toastTimer: number = -1;
  /** The artifact link this page last followed, by its number in the store. */
  private artifactLink: number = 0;
  private mentionSearchTimer: number = -1;
  private mentionSearchGen: number = 0;
  private mentionFilesFolder: string = '';
  private scrollGeneration: number = 0;
  private searchDeadline: number = 0;
  private searchPausedAt?: number;
  private searchPages: number = 0;
  private searchBefore: number = Number.POSITIVE_INFINITY;
  private revealEntryId: string = '';
  private revealTimer: number = -1;
  private revealDeadline: number = 0;
  private receiptShown: boolean = false;
  private flashTimer: number = -1;
  private contentHeight: number = 0;
  private watchedGitHost: string = '';
  private watchedGitFolder: string = '';

  onBack: () => void = () => {};
  onOpenUsage: (hostId: string) => void = () => {};
  onSubSessions: (sessionId: string, page: 'subSessions' | 'newSubSession') => void = () => {};
  onOpenSession: (fullSessionId: string) => void = () => {};
  onOpenBot: (hostId: string, botId: string) => void = () => {};
  onOpenBotChat: (hostId: string, botId: string, chatId: string, draftQuote?: string) => void = () => {};
  onWriting: (writing: boolean) => void = () => {};
  onOpenBotMemory: () => void = () => {};
  onOpenBotTasks: (hostId: string, botId: string, requestId?: string) => void = () => {};
  onOpenNewBot: (hostId: string, prefill: NewBotPrefill) => void = () => {};
  onOpenRoutine?: (hostId: string, routineId: string) => void;
  onOpenTask?: (hostId: string, taskId: string, left?: ReadingPlace) => void;
  /** Where this conversation was left for its workflow, once, on the way back. */
  takePlace: (sessionId: string) => ReadingPlace | undefined = (): ReadingPlace | undefined => undefined;
  onOpenProject?: (hostId: string, path: string | null) => void;
  onOpenTaskDocument?: (hostId: string, artifactId: string, version: number, title: string) => void;
  onOpenMcpServer?: (hostId: string, serverId: string) => void;
  onManageMcp?: (hostId: string) => void;
  onModeFooterAction: () => void = () => {};
  /** Integration hooks for H3 Workbench, Swarm panel, and Computer Use live panel. */
  onOpenWorkbench?: (panel?: SessionPanelKind) => void;
  onOpenSwarm?: () => void;
  onOpenSwarmApproval?: (approval: SwarmPendingApproval) => void;
  onOpenComputerPanel?: () => void;
  onOpenVoiceSettings?: () => void;

  private isBotWorkSession(): boolean {
    return this.store.activeSummary?.origin === 'bot_work' || this.store.activeThread.origin === 'bot_work';
  }

  private resolvedHostId(): string {
    if (!this.sessionId) return '';
    const summaryHost = this.store.activeSummary?.hostId;
    if (summaryHost !== undefined && summaryHost.length > 0) return summaryHost;
    const slash = this.sessionId.indexOf('/');
    return slash > 0 ? this.sessionId.substring(0, slash) : '';
  }

  private sessionModelOnline(): boolean {
    return this.store.hostOnline(this.resolvedHostId());
  }

  private sessionModelLoading(): boolean {
    if (this.store.threadError === this.sessionId) return false;
    return !this.store.isLive(this.sessionId) ||
      this.store.activeThread.sessionId !== this.sessionId ||
      this.store.activeThread.status === 'starting';
  }

  private sessionModelLoadError(): string {
    if (this.store.threadError !== this.sessionId) return '';
    return !this.store.sessionSyncPending
      ? this.strings.chatFailed
      : (this.strings.language === 'zh-CN'
        ? '同步失败。当前会话内容可能不是最新的。'
        : 'Sync failed. This conversation may be out of date.');
  }

  private resolvedFolder(): string {
    const summary = this.store.activeSummary;
    const wt = summary?.worktree;
    if (wt !== undefined && wt.path.length > 0 && wt.state !== 'removed' && wt.state !== 'gone') {
      return wt.path;
    }
    if (summary !== undefined && summary.projectPath.length > 0) return summary.projectPath;
    return this.store.activeThread?.projectPath ?? '';
  }

  private resolvedJumpEntryId(): string {
    return this.findTargetEntryId.length > 0 ? this.findTargetEntryId : this.searchEntryId;
  }

  aboutToAppear(): void {
    this.closed = false;
    this.syncedPaletteBox();
    this.syncedStringsBox();
    this.syncHostMetaBox(false);
    this.releaseInputEscape = this.bindInputEscape?.((): boolean => {
      if (this.keyboardUp) {
        this.getUIContext().getFocusController().clearFocus();
        return true;
      }
      if (!this.finding) return false;
      this.closeFinding();
      return true;
    });
    this.threadRefs.onPluginLink = (url: string): boolean => this.openPluginLink(url);
    this.threadRefs.onGitHub = (url: string): void => this.openGitHub(url);
    this.cardsPause.setActive(this.hostForeground);
    this.threadRefs.onOpen = (target: ThreadRefTarget): void => this.openThreadRef(target);
    this.threadRefs.onDetails = (target: ThreadRefTarget): void => {
      if (this.threadRefs.find(target) === null) return;
      this.threadRefTarget = target;
      this.openSheet('threadRef');
    };
    this.resetScroll();
    this.revealJob();
    this.store.ensureSessionLimits?.(this.sessionId);
    this.store.refreshSwarmMemberAsks(this.sessionId);
    if (this.isSubAgentSession()) {
      const above = this.store.sessionAboveSubagent(this.sessionId);
      if (above.length > 0) this.store.ensureParentModelMenus(above);
    }
  }

  onForegroundChanged(): void {
    this.cardsPause.setActive(this.hostForeground);
  }

  private syncedPaletteBox(): ThreadPaletteBox {
    if (this.paletteBox === undefined) {
      this.paletteBox = { current: this.palette };
    } else if (this.palette !== undefined && this.paletteBox.current !== this.palette) {
      this.paletteBox.current = this.palette;
    }
    return this.paletteBox;
  }

  private syncedStringsBox(): ThreadStringsBox {
    if (this.stringsBox === undefined) {
      this.stringsBox = { current: this.strings };
    } else if (this.strings !== undefined && this.stringsBox.current !== this.strings) {
      this.stringsBox.current = this.strings;
    }
    return this.stringsBox;
  }

  private syncHostMetaBox(notify: boolean): ThreadHostMetaBox {
    const hId = this.resolvedHostId();
    const nextOpts = this.store?.agentOptionsByHost?.[hId] ?? EMPTY_AGENT_OPTIONS;
    const nextProvs = this.store?.providersForHost !== undefined ? this.providersOrEmpty(hId) : EMPTY_PROVIDERS;
    const nextAgents = this.store?.hostAgentsByHost?.[hId] ?? EMPTY_HOST_AGENTS;
    const provRev = this.store?.providersRevision ?? 0;
    if (this.hostMetaBox === undefined) {
      this.hostMetaBox = {
        agentOptions: nextOpts,
        providers: nextProvs,
        hostAgents: nextAgents,
        providersRevision: provRev,
      };
      return this.hostMetaBox;
    }
    if (this.hostMetaBox.agentOptions !== nextOpts ||
      this.hostMetaBox.providers !== nextProvs ||
      this.hostMetaBox.hostAgents !== nextAgents ||
      this.hostMetaBox.providersRevision !== provRev) {
      this.hostMetaBox.agentOptions = nextOpts;
      this.hostMetaBox.providers = nextProvs;
      this.hostMetaBox.hostAgents = nextAgents;
      this.hostMetaBox.providersRevision = provRev;
      if (notify) this.hostMetaVersion++;
    }
    return this.hostMetaBox;
  }

  onPaletteChanged(): void {
    if (this.paletteBox === undefined) {
      this.paletteBox = { current: this.palette };
      this.paletteVersion++;
    } else if (this.paletteBox.current !== this.palette) {
      this.paletteBox.current = this.palette;
      this.paletteVersion++;
    }
  }

  onStringsChanged(): void {
    this.syncedStringsBox();
    this.syncThreadRefs();
  }

  private resetRenderWindowState(reading: ThreadReading | undefined): void {
    this.clearPrependAnchor();
    this.pendingWindowExpandGrowth = false;
    this.flingSamples = [];
    this.resumingPrependFling = false;
    this.bottomStateTracked = false;
    this.lastBottomStateKey = '';
    this.lastSecondRowId = '';
    this.lastSecondRowRev = 0;
    this.pendingBottomGrowth = false;
    this.windowSessionId = this.sessionId;
    this.windowInitialized = false;
    this.windowAnchorRowId = '';
    this.renderStart = 0;
    const restoring = reading !== undefined && !reading.followReplies && !this.revealRequestId;
    this.restoreAnchorRowId = restoring ? (reading.anchorRowId ?? '') : '';
    this.restoreNeedsFullHistory = restoring && reading.anchorRowId === undefined && reading.offset > 0;
  }

  private findRowIndexForEntry(rows: ConversationRow[], entryId: string): number {
    if (entryId.length === 0) return -1;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (row.id === entryId) return i;
      for (let j = 0; j < row.entries.length; j++) {
        if (row.entries[j].id === entryId) return i;
      }
    }
    return -1;
  }

  private initialWindowStartFor(rows: ConversationRow[]): number {
    if (rows.length === 0) return 0;
    if (this.restoreNeedsFullHistory) return 0;
    const jumpId = this.resolvedJumpEntryId();
    const targetIndex = jumpId.length > 0 ? this.findRowIndexForEntry(rows, jumpId) : -1;
    const base = computeThreadWindow({
      totalRows: rows.length,
      currentStart: undefined,
      scrollOffsetVp: 0,
      viewportHeightVp: this.viewportHeight,
      targetIndex: targetIndex >= 0 ? targetIndex : undefined,
      allowNearTopExpand: false,
    }).start;
    if (this.restoreAnchorRowId.length > 0) {
      for (let i = 0; i < rows.length; i++) {
        if (rows[i].id === this.restoreAnchorRowId) {
          return Math.min(base, i);
        }
      }
    }
    return base;
  }

  private currentWindowStart(rows: ConversationRow[]): number {
    if (rows.length === 0) return 0;
    if (!this.windowInitialized || this.windowSessionId !== this.sessionId) {
      return this.initialWindowStartFor(rows);
    }
    return Math.max(0, Math.min(this.renderStart, rows.length - 1));
  }

  private syncRenderWindow(targetIndex?: number): void {
    const rows = this.store?.conversation;
    if (rows === undefined || rows.length === 0) return;
    if (this.windowSessionId !== this.sessionId) {
      this.windowSessionId = this.sessionId;
      this.windowInitialized = false;
      this.windowAnchorRowId = '';
      this.renderStart = 0;
    }
    if (!this.windowInitialized) {
      const initStart = this.initialWindowStartFor(rows);
      const next = targetIndex !== undefined && targetIndex >= 0 && targetIndex < rows.length
        ? computeThreadWindow({
            totalRows: rows.length,
            currentStart: initStart,
            scrollOffsetVp: 0,
            viewportHeightVp: this.viewportHeight,
            targetIndex,
            allowNearTopExpand: false,
          }).start
        : initStart;
      this.windowInitialized = true;
      this.renderStart = next;
      this.windowAnchorRowId = rows[next]?.id ?? '';
      return;
    }
    let prependedRows = 0;
    if (this.renderStart > 0 && this.windowAnchorRowId.length > 0) {
      if (rows[this.renderStart]?.id !== this.windowAnchorRowId) {
        for (let i = 0; i < rows.length; i++) {
          if (rows[i].id === this.windowAnchorRowId) {
            if (i > this.renderStart) prependedRows = i - this.renderStart;
            break;
          }
        }
      }
    }
    const range = computeThreadWindow({
      totalRows: rows.length,
      currentStart: this.renderStart,
      scrollOffsetVp: 0,
      viewportHeightVp: this.viewportHeight,
      targetIndex,
      prependedRows,
      allowNearTopExpand: false,
    });
    this.renderStart = range.start;
    this.windowAnchorRowId = rows[range.start]?.id ?? '';
  }

  private ensureRowIndexRendered(rowIndex: number): boolean {
    const rows = this.store?.conversation;
    if (rows === undefined || rowIndex < 0 || rowIndex >= rows.length) return false;
    const prevStart = this.currentWindowStart(rows);
    this.syncRenderWindow(rowIndex);
    if (this.renderStart < prevStart) {
      this.clearPrependAnchor();
      this.pendingWindowExpandGrowth = true;
      return true;
    }
    return false;
  }

  private ensureEntryRendered(entryId: string): boolean {
    const rows = this.store?.conversation;
    if (rows === undefined || rows.length === 0 || entryId.length === 0) return false;
    const idx = this.findRowIndexForEntry(rows, entryId);
    if (idx < 0) return false;
    return this.ensureRowIndexRendered(idx);
  }

  private firstRenderedRowId(): string {
    const rows = this.store?.conversation;
    if (rows === undefined || rows.length === 0) return '';
    return rows[this.currentWindowStart(rows)]?.id ?? '';
  }

  private clearPrependAnchor(): void {
    clearTimeout(this.prependFallbackTimer);
    this.prependAnchor = undefined;
  }

  private capturePrependAnchor(resumeFlingVelocity: number = 0): PrependScrollAnchor {
    const anchor: PrependScrollAnchor = {
      sessionId: this.sessionId,
      firstRowId: this.firstRenderedRowId(),
      anchorHeight: this.contentHeight,
      resumeFlingVelocity,
      waitStartedAtMs: 0,
    };
    this.prependAnchor = anchor;
    clearTimeout(this.prependFallbackTimer);
    return anchor;
  }

  private applyPrependAnchor(nextHeight: number): boolean {
    const anchor = this.prependAnchor;
    if (anchor === undefined) return false;
    if (anchor.sessionId !== this.sessionId) {
      this.clearPrependAnchor();
      return false;
    }
    const currentFirst = this.firstRenderedRowId();
    // Wait until earlier rows actually prepend above the previous first rendered row.
    // Height changes while firstRowId is unchanged come from the bottom (e.g. streaming).
    if (currentFirst.length === 0 || currentFirst === anchor.firstRowId) {
      if (nextHeight > 0) anchor.anchorHeight = nextHeight;
      return false;
    }
    if (nextHeight <= anchor.anchorHeight) return false;
    this.clearPrependAnchor();
    clearTimeout(this.scrollTimer);
    const nextOffset = preservedOffsetAfterPrepend(
      this.scroller.currentOffset().yOffset,
      anchor.anchorHeight,
      nextHeight,
    );
    const resumeVelocity = (!this.touchActive && !this.followReplies && !this.searching && !this.closed)
      ? anchor.resumeFlingVelocity
      : 0;
    this.resumingPrependFling = true;
    try {
      this.scroller.scrollTo({ xOffset: 0, yOffset: nextOffset });
      if (resumeVelocity > 0 && nextOffset > 0) {
        this.scroller.fling(resumeVelocity);
      }
    } catch (_) {
      // Scroller may be detached during teardown or unsupported in minimal runtimes.
    } finally {
      this.resumingPrependFling = false;
    }
    return true;
  }

  private schedulePrependAnchorFallback(anchor: PrependScrollAnchor): void {
    clearTimeout(this.prependFallbackTimer);
    if (anchor.waitStartedAtMs === 0) anchor.waitStartedAtMs = Date.now();
    this.prependFallbackTimer = setTimeout((): void => {
      if (this.prependAnchor !== anchor) return;
      if (this.applyPrependAnchor(this.contentHeight)) return;
      const currentFirst = this.firstRenderedRowId();
      const rowsPrepended = currentFirst.length > 0 && currentFirst !== anchor.firstRowId;
      const elapsed = Date.now() - anchor.waitStartedAtMs;
      if (rowsPrepended && elapsed < PREPEND_ANCHOR_MAX_WAIT_MS) {
        // Rows are already prepended in the rendered slice, but layout has not reported the taller
        // content height yet. Keep the anchor alive until contentLaidOut arrives (up to the 1s ceiling).
        const remaining = Math.max(16, PREPEND_ANCHOR_MAX_WAIT_MS - elapsed);
        this.prependFallbackTimer = setTimeout((): void => {
          if (this.prependAnchor !== anchor) return;
          if (!this.applyPrependAnchor(this.contentHeight)) {
            this.clearPrependAnchor();
          }
        }, remaining);
        return;
      }
      this.clearPrependAnchor();
    }, PREPEND_ANCHOR_POLL_MS);
  }

  private expandRenderedWindow(expandStep: boolean): boolean {
    const rows = this.store?.conversation;
    if (rows === undefined || rows.length === 0 || this.prependAnchor !== undefined) return false;
    const currentStart = this.currentWindowStart(rows);
    if (currentStart <= 0) return false;
    const offset = this.scroller.currentOffset().yOffset;
    const next = computeThreadWindow({
      totalRows: rows.length,
      currentStart,
      scrollOffsetVp: offset,
      viewportHeightVp: this.viewportHeight,
      contentHeightVp: this.contentHeight,
      expandStep,
      allowNearTopExpand: !this.followReplies && !this.searching && this.restoreOffset === undefined,
    });
    if (next.start >= currentStart) return false;
    const preserve = !this.followReplies && this.contentHeight > 0;
    const resumeVelocity = (preserve && !expandStep && !this.touchActive)
      ? flingVelocityAfterPrepend(this.flingSamples, Date.now())
      : 0;
    this.flingSamples = [];
    const anchor = preserve ? this.capturePrependAnchor(resumeVelocity) : undefined;
    this.windowSessionId = this.sessionId;
    this.windowInitialized = true;
    this.renderStart = next.start;
    this.windowAnchorRowId = rows[next.start]?.id ?? '';
    if (anchor !== undefined && this.prependAnchor === anchor) {
      this.schedulePrependAnchorFallback(anchor);
    }
    return true;
  }

  private computeBottomStateKey(): string {
    const thread = this.store?.activeThread;
    const rows = this.store?.conversation;
    const lastRow = rows !== undefined && rows.length > 0 ? rows[rows.length - 1] : undefined;
    const entries = thread?.entries;
    const lastEntry = entries !== undefined && entries.length > 0 ? entries[entries.length - 1] : undefined;
    let swarmCount: number = 0;
    try {
      swarmCount = this.swarmThreadMemberApprovals().length;
    } catch (_) {
      swarmCount = 0;
    }
    return [
      lastRow?.id ?? '',
      String(lastRow?.revision ?? 0),
      String(lastRow?.entries.length ?? 0),
      lastEntry?.id ?? '',
      String(lastEntry?.text?.length ?? 0),
      lastEntry?.streaming === true ? '1' : '0',
      lastEntry?.tool?.status ?? '',
      String(lastEntry?.tool?.output?.length ?? 0),
      thread?.status ?? '',
      thread?.error ?? '',
      String(swarmCount),
    ].join('|');
  }

  private trackBottomStateChange(): void {
    const rows = this.store?.conversation;
    if (rows === undefined || this.store?.activeThread?.sessionId !== this.sessionId) return;
    const nextKey = this.computeBottomStateKey();
    const secondRow = rows.length >= 2 ? rows[rows.length - 2] : undefined;
    const nextSecondId = secondRow?.id ?? '';
    const nextSecondRev = secondRow?.revision ?? 0;
    if (!this.bottomStateTracked) {
      this.bottomStateTracked = true;
      this.lastBottomStateKey = nextKey;
      this.lastSecondRowId = nextSecondId;
      this.lastSecondRowRev = nextSecondRev;
      this.pendingBottomGrowth = false;
      return;
    }
    const tailChanged = nextKey !== this.lastBottomStateKey ||
      (nextSecondId.length > 0 && nextSecondId === this.lastSecondRowId && nextSecondRev !== this.lastSecondRowRev);
    this.lastBottomStateKey = nextKey;
    this.lastSecondRowId = nextSecondId;
    this.lastSecondRowRev = nextSecondRev;
    if (this.followReplies) {
      this.pendingBottomGrowth = false;
    } else if (tailChanged) {
      this.pendingBottomGrowth = true;
    }
  }

  private visibleConversationRows(): ConversationRow[] {
    const rows = this.store.conversation;
    if (rows.length === 0) return rows;
    const start = this.currentWindowStart(rows);
    return start > 0 ? rows.slice(start) : rows;
  }

  private hasHiddenOlderRows(): boolean {
    const rows = this.store.conversation;
    return rows.length > 0 && this.currentWindowStart(rows) > 0;
  }

  onStoreChanged(): void {
    this.syncThreadRefs();
    this.syncDockPlace();
    this.syncHostMetaBox(true);
    if (this.store.activeThread?.sessionId === this.sessionId) {
      this.syncRenderWindow();
      this.trackBottomStateChange();
    }
    if (this.stepStopGuard && !this.stepStopGuard()) {
      this.stepStopGuard = undefined;
      this.stopTaskId = '';
      this.stopHostId = '';
    }
    this.ensureHeldStepView();
    if (this.currentSearch) {
      const paused = this.searchPausedAt !== undefined;
      if (!this.holdSearch() && paused) this.scheduleSearch();
    }
    if (this.store.activeThread.sessionId !== this.sessionId) return;
    if (this.botSideChat) this.noticeSideAnswer();
    this.cardsPause.showCards(waitingOpenRequests(
      this.store.activeThread.entries,
      this.store.workflowSuggestionsFor(this.sessionId),
    ).map((r: OpenRequest): AskedRequest => askedRequestOf(this.sessionId, r)));
  }

  /** Before the change is drawn, so that the dock learns how it came up. */
  syncDockPlace(): void {
    if (this.store.activeThread.sessionId !== this.sessionId) return;
    this.dockPlace.update(this.shouldShowRequestDock(), this.store.readySession === this.sessionId, this.writing);
  }

  private openGitHub(url: string): void {
    const ref = parseGitHubReference(url);
    if (!ref) return;
    this.activePrUrl = ref.href;
    this.openSheet('pr');
  }

  private openPluginLink(url: string): boolean {
    const target = this.store.pluginLinkFor(this.sessionId, this.resolvedHostId(), url);
    if (!target) return false;
    this.pluginLink = target;
    this.openSheet('pluginLink');
    void this.loadPluginLink();
    return true;
  }

  private async loadPluginLink(): Promise<void> {
    const target = this.pluginLink;
    if (!target) return;
    const hostId = this.resolvedHostId();
    const sessionId = this.sessionId;
    const generation = ++this.pluginLinkGeneration;
    const current = (): boolean => this.pluginLinkGeneration === generation && this.sheetOpen &&
      this.activeSheetKind === 'pluginLink' && this.sessionId === sessionId && this.resolvedHostId() === hostId &&
      this.store.activeSessionId === sessionId;
    this.pluginLinkResult = {};
    const result = await this.store.readPluginLink(sessionId, hostId, target, this.strings.language, current);
    if (current()) this.pluginLinkResult = result;
  }

  private syncThreadRefs(): void {
    if (!this.sessionId) return;
    this.syncGitWatch();
    this.threadRefs.sync(this.store, this.sessionId.split('/')[0], this.strings.language, this.sessionId, this.resolvedFolder());
    // The message that switched it arrived though its answer did not.
    const pendingSwitch = this.store.activeDraft.switchAgentId;
    if (pendingSwitch.length > 0 &&
      pendingSwitch === this.store.findSession(this.sessionId)?.agentId) {
      this.store.cancelSessionSwitch(this.sessionId);
    }
  }

  private unsureWords(): string {
    return sessionStrings(this.strings.language).sendUnsure.replace('{host}', this.store.activeHost?.name ?? '');
  }

  /**
   * Opens the session a reply names, or the job in its Bot's tasks while it has no session listed.
   * The link is an agent's: it can lead to a page of a listed record and do nothing else.
   */
  private openThreadRef(target: ThreadRefTarget): void {
    const record = this.threadRefs.find(target);
    if (record === null) return;
    this.sheetOpen = false;
    const session = record.session;
    if (session !== undefined) {
      const targetChat = resolveThreadRefBotChat(this.store, session);
      if (targetChat !== undefined) {
        this.onOpenBotChat(targetChat.hostId, targetChat.botId, targetChat.chatId);
        return;
      }
      this.onOpenSession(session.id);
    } else if (record.request !== undefined) {
      this.onOpenBotTasks(record.request.hostId, record.request.botId, record.request.id);
    }
  }

  resetScroll(): void {
    this.linkVisit++;
    // A closing detail can receive a final prop update before ArkUI removes it.
    if (!this.sessionId) return;
    this.recalled = undefined;
    this.card = 'none';
    this.modelRequest++;
    this.modelRefreshFailed = false;
    this.pluginLinkGeneration++;
    this.pluginLink = undefined;
    const hostId = this.resolvedHostId();
    if (this.sessionId.startsWith(hostId + '/')) void this.store.refreshPluginRefs?.(hostId);
    this.cardsPause.leave();
    this.writing = false;
    const saved = this.threadVisit?.reading;
    const reading = saved?.sessionId === this.sessionId ? saved : undefined;
    this.resetRenderWindowState(reading);
    this.expandedKeys = reading?.expandedKeys.slice() ?? [];
    this.restoreOffset = undefined;
    this.lastOffset = undefined;
    this.barMenu = 'none';
    this.renaming = false;
    this.finding = false;
    this.findQuery = '';
    this.findMatches = [];
    this.findIndex = 0;
    this.findTargetEntryId = '';
    this.stopRevealing();
    this.jobSheetOpen = false;
    this.sheetOpen = false;
    this.activeSheetKind = 'none';
    this.sideDraftForAgent = '';
    this.lastSideAnswer = undefined;
    this.seenChangesKey = '';
    this.seenArtifactsCount = -1;
    this.suppressedDockSignature = '';
    this.cancelStepAction?.();
    this.stopTaskId = '';
    this.stopHostId = '';
    this.stepStopGuard = undefined;
    this.stepTaskRead = '';
    this.dockPlace.open();
    this.onStoreChanged();
    this.hasNewBelow = false;
    this.place = new ThreadPlace();
    this.outlineEntries = [];
    this.editFromTargetId = '';
    this.editFromFacts = null;
    this.editFromBusy = false;
    this.editFromError = '';
    this.mentionFiles = [];
    this.pluginMentionGroups = [];
    this.mentionSearching = false;
    this.mentionFilesFolder = '';
    this.forkChoiceOpen = false;
    this.forkTargetEntryId = '';
    this.written = '';
    this.compareDecision = null;
    this.compareInitialOptionId = '';
    this.continueCancelledLocally = false;
    this.switchAgentSource = 'limit_card';
    this.noticeActionBusy = false;
    this.startOverBusy = false;
    this.pending.reset();
    this.focusedFieldId = '';
    this.fieldScrolledAway = false;
    this.touchActive = false;
    this.touchDragging = false;
    this.userScrollGesture = false;
    this.revealingFocusedField = false;
    clearTimeout(this.fieldRevealTimer);
    clearTimeout(this.findTimer);
    clearTimeout(this.mentionSearchTimer);
    this.store.ensureSessionLimits?.(this.sessionId);
    if (this.isSubAgentSession()) {
      const above = this.store.sessionAboveSubagent(this.sessionId);
      if (above.length > 0) this.store.ensureParentModelMenus(above);
    }
    if (this.store.hasSwarmFor(this.sessionId)) {
      void this.store.ensureSwarmSnapshot(this.sessionId);
      this.store.refreshSwarmMemberAsks(this.sessionId);
    }
    this.syncPanelWatch();
    void this.refreshOutline();
    const left = this.takePlace(this.sessionId);
    this.searchChanged();
    if (this.searchEntryId.length > 0) return;
    if (left !== undefined) {
      this.goBackTo(left);
      return;
    }
    if (reading && !reading.followReplies && !this.revealRequestId) {
      this.followReplies = false;
      this.restoreOffset = reading.offset;
      return;
    }
    this.followReplies = true;
    this.toBottom();
  }

  aboutToDisappear(): void {
    this.closed = true;
    this.releaseInputEscape?.();
    if (this.threadVisit) {
      // The scroller can already be detached when ArkUI removes a covered page.
      let offset = this.restoreOffset ?? this.lastOffset;
      if (offset === undefined) {
        try { offset = this.scroller.currentOffset()?.yOffset; } catch (_) { offset = 0; }
      }
      this.threadVisit.save({ sessionId: this.sessionId, offset: offset ?? 0,
        followReplies: this.followReplies, expandedKeys: this.expandedKeys.slice(),
        anchorRowId: this.windowAnchorRowId.length > 0 ? this.windowAnchorRowId : undefined });
      this.threadVisit.consume(this.searchEntryId, this.revealRequestId);
    }
    setTargetSightViewportHeight(0, this.sightViewportOwner);
    this.pluginLinkGeneration++;
    this.threadRefs.dispose();
    this.cardsPause.dispose();
    this.cancelSearch();
    this.stopRevealing();
    clearTimeout(this.prependFallbackTimer);
    this.prependAnchor = undefined;
    this.flingSamples = [];
    this.resumingPrependFling = false;
    clearTimeout(this.fieldRevealTimer);
    clearTimeout(this.findTimer);
    clearTimeout(this.toastTimer);
    clearTimeout(this.mentionSearchTimer);
    this.cancelStepAction?.();
    this.pending.dispose();
    this.releasePanelWatch();
    this.store.dropArtifactLink(this.artifactLink);
  }

  private isPageActionPending(key: string): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.pending.isPending(key);
  }

  private isPageActionSpinning(key: string): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.pending.isShowingSpinner(key);
  }

  private runSessionAction(action: 'cancel' | 'retry'): void {
    void this.pending.run(
      action === 'cancel' ? 'stop' : 'retry',
      async (): Promise<void> => {
        const ok = await this.store.sessionAction(this.sessionId, action);
        if (!ok) throw new Error('action_failed');
      },
      {
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.strings.language), '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private handleRetrySession(): void {
    void this.pending.run(
      'retrySession',
      async (): Promise<void> => {
        await this.store.retrySession(this.sessionId);
      },
      {
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.strings.language), '', undefined, 'alert', 3.0);
        },
      },
    );
  }

  private handleRestoreArchived(): void {
    const sid = this.sessionId;
    const title = this.store.activeSummary?.title ?? projectStrings(this.strings.language).untitledSession;
    void this.pending.run(
      'restoreArchived',
      async (): Promise<void> => {
        const ok = await this.store.unarchiveSession(sid);
        if (!ok) throw new Error('action_failed');
        const ps = projectStrings(this.strings.language);
        this.store.showToast(
          ps.restoredOneToast.replace('{title}', title),
          ps.undo,
          (): void => { void this.store.archiveSession(sid); },
          'undo',
        );
      },
      {
        groupKey: 'archivedBar',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.strings.language), '', undefined, 'alert', 3.0);
        },
      },
    );
  }

  private syncGitWatch(): void {
    const nextHost = this.resolvedHostId();
    const nextFolder = this.resolvedFolder();
    if (this.watchedGitHost !== nextHost || this.watchedGitFolder !== nextFolder) {
      this.releasePanelWatch();
      if (nextHost.length > 0 && nextFolder.length > 0) {
        this.watchedGitHost = nextHost;
        this.watchedGitFolder = nextFolder;
        const gitPromise = this.store.watchPanelGit?.(nextHost, nextFolder);
        if (gitPromise !== undefined) {
          void gitPromise.then((): void => {
            if (this.seenChangesKey.length === 0) {
              this.seenChangesKey = this.currentChangesSignature();
            }
          });
        }
      }
    }
  }

  private syncPanelWatch(): void {
    this.syncGitWatch();
    const nextHost = this.resolvedHostId();
    if (nextHost.length > 0) {
      if (this.store.hostRichAgents(nextHost).length === 0 && this.store.isHostConnected(nextHost)) {
        void this.store.refreshHostAgents(nextHost);
      }
      const artPromise = this.store.refreshArtifacts?.(nextHost);
      if (artPromise !== undefined) {
        void artPromise.then((): void => {
          if (this.seenArtifactsCount < 0) {
            this.seenArtifactsCount = this.projectArtifactsCount();
          }
        });
      }
    }
  }

  private releasePanelWatch(): void {
    if (this.watchedGitHost.length > 0 && this.watchedGitFolder.length > 0) {
      this.store.unwatchPanelGit?.(this.watchedGitHost, this.watchedGitFolder);
    }
    this.watchedGitHost = '';
    this.watchedGitFolder = '';
  }

  private cancelSearch(consume: boolean = true, preserveFling: boolean = false): void {
    if (consume && this.searching && !this.findTargetEntryId) this.threadVisit?.consume(this.searchEntryId, '');
    clearTimeout(this.searchTimer);
    clearTimeout(this.scrollTimer);
    this.scrollGeneration++;
    this.searching = false;
    this.searchRowId = '';
    this.resting = undefined;
    this.searchHit = null;
    this.searchText = undefined;
    this.currentSearch = undefined;
    this.searchPausedAt = undefined;
    if (!preserveFling) {
      if (this.flingSamples !== undefined && this.flingSamples.length > 0) this.flingSamples = [];
      if (this.prependAnchor !== undefined) this.prependAnchor.resumeFlingVelocity = 0;
    }
  }

  onSearchHitChanged(): void {
    if (this.threadVisit && this.searchEntryId) this.findTargetEntryId = '';
    if (IOS_PARITY_UI && this.fromParitySearch) {
      if (this.currentSearch && securityLock.isLocked) {
        this.cancelSearch();
        return;
      }
      this.findTargetEntryId = '';
    }
    this.searchChanged();
  }

  // The desktop lock updates the observed store. Stop polling while covered and
  // leave the rest of the search budget for the same target after unlock.
  private holdSearch(): boolean {
    if (!this.currentSearch) return false;
    if (!this.currentSearch() || this.store.activeSessionId !== this.sessionId) {
      this.cancelSearch();
      return true;
    }
    if (securityLock.isLocked) {
      if (this.searchPausedAt === undefined) {
        this.searchPausedAt = Date.now();
        clearTimeout(this.searchTimer);
      }
      return true;
    }
    if (this.searchPausedAt !== undefined) {
      this.searchDeadline += Date.now() - this.searchPausedAt;
      this.searchPausedAt = undefined;
    }
    return false;
  }

  private missingSearchEntry(): void {
    if (this.currentSearch?.()) this.store.showToast(sessionStrings(this.strings.language).mentionEmpty);
    this.cancelSearch();
  }

  searchChanged(): void {
    this.cancelSearch(false);
    if (this.resolvedJumpEntryId().length === 0) return;
    this.restoreOffset = undefined;
    if (IOS_PARITY_UI && this.fromParitySearch && !this.findTargetEntryId && this.searchEntryId) {
      if (this.closed) return;
      const account = accountSession.sessionGeneration;
      const owner = this.store.workflowOwner();
      const session = this.sessionId;
      const entry = this.searchEntryId;
      const position = this.searchPos;
      this.currentSearch = (): boolean => !this.closed && this.sessionId === session &&
        this.fromParitySearch && !this.findTargetEntryId && this.searchEntryId === entry && this.searchPos === position &&
        account === accountSession.sessionGeneration && owner === this.store.workflowOwner();
    }
    this.followReplies = false;
    this.searching = true;
    this.searchPages = 0;
    this.searchBefore = Number.POSITIVE_INFINITY;
    this.searchDeadline = Date.now() + 30000;
    if (this.prependAnchor !== undefined) this.clearPrependAnchor();
    if (this.renderStart > 0) this.ensureEntryRendered(this.resolvedJumpEntryId());
    if (!this.holdSearch()) this.scheduleSearch();
  }

  private scheduleSearch(): void {
    const generation = this.scrollGeneration;
    this.searchTimer = setTimeout((): void => this.seekSearchEntry(generation), this.resting === undefined ? 100 : 16);
  }

  private seekSearchEntry(generation: number): void {
    if (generation !== this.scrollGeneration || this.holdSearch()) return;
    const targetId = this.resolvedJumpEntryId();
    if (targetId.length === 0 || Date.now() >= this.searchDeadline || this.store.activeSessionId !== this.sessionId) {
      this.cancelSearch();
      return;
    }
    const host = this.store.activeHost;
    const offline = host === undefined || (host.signal === undefined ? host.connection === 'offline' : host.signal === 'offline');
    const useCache = offline || this.store.threadError === this.sessionId;
    // Opening a live session replaces cached pages with its latest snapshot.
    if (!this.store.isLive(this.sessionId) && !useCache) {
      this.searchRowId = '';
      this.scheduleSearch();
      return;
    }
    const hit = this.currentSearch && this.searchPos >= 0 ?
      transcriptHit(this.store.conversation, targetId, this.searchPos, this.sessionId) : null;
    const rowIndex = this.store.conversation.findIndex((item: ConversationRow): boolean =>
      hit ? item.id === hit.rowId : item.entries.some((entry): boolean => entry.id === targetId));
    const row = rowIndex >= 0 ? this.store.conversation[rowIndex] : undefined;
    if (this.store.activeThread.sessionId === this.sessionId && row !== undefined) {
      if (this.ensureRowIndexRendered(rowIndex)) {
        // Newly revealed rows above the window must be laid out before measuring.
        this.scheduleSearch();
        return;
      }
      if (this.searchRowId !== row.id || this.searchHit?.block !== hit?.block || this.searchHit?.cell !== hit?.cell) {
        this.searchText = undefined;
        this.searchHit = hit;
        this.searchRowId = row.id;
        if (row.work && this.resting === undefined) {
          this.expandedKeys = Array.from(new Set(this.expandedKeys.concat([row.id, targetId])));
        }
        // Expansion and newly prepended rows must be laid out before measuring.
        this.scheduleSearch();
        return;
      }
      const context = this.getUIContext();
      const components = context.getComponentUtils();
      const anchor = `transcript:${encodeURIComponent(this.sessionId)}:${encodeURIComponent(row.id)}`;
      let target = components.getRectangleById(row.work && row.entries.length > 1 && this.resting === undefined ?
        `${anchor}:${encodeURIComponent(targetId)}` : anchor);
      let lineTop = 0;
      if (hit) {
        const marked = components.getRectangleById(hit.anchor);
        if (marked.size.height > 0) {
          target = marked;
          if (hit.line < 0 && this.searchText) {
            const rects = this.searchText.getLayoutManager().getRectsForRange(
              { start: hit.column, end: hit.column + 1 }, text.RectWidthStyle.TIGHT, text.RectHeightStyle.MAX);
            lineTop = rects[0]?.rect.top ?? 0;
          }
        }
      }
      const viewport = components.getRectangleById(`transcript:${encodeURIComponent(this.sessionId)}`);
      if (target.size.height > 0 && viewport.size.height > 0) {
        const offset = this.scroller.currentOffset().yOffset + context.px2vp(target.windowOffset.y + lineTop - viewport.windowOffset.y);
        this.scroller.scrollTo({ xOffset: 0, yOffset: Math.max(0, offset + (this.resting?.above ?? -16)) });
        this.cancelSearch();
        this.followReplies = false;
        if (targetId === this.revealEntryId) this.flash(targetId);
        return;
      }
    } else if (useCache) {
      this.missingSearchEntry();
      return;
    } else if (!this.store.pageLoading) {
      const before = this.store.activeThread.older;
      // A finite page budget also bounds hosts that keep returning empty pages.
      if (before === undefined || before >= this.searchBefore || this.searchPages >= 20 ||
        this.store.activeThread.entries.some((entry): boolean => entry.id === targetId)) {
        this.missingSearchEntry();
        return;
      }
      this.searchBefore = before;
      this.searchPages++;
      void this.store.loadOlder(this.sessionId).catch((): void => {
        if (generation === this.scrollGeneration) this.cancelSearch();
      });
    }
    this.scheduleSearch();
  }

  /** What is read right now, or nothing at the end, where new replies are followed. */
  private readingPlace(): ReadingPlace | undefined {
    if (this.followReplies) return undefined;
    const context = this.getUIContext();
    const components = context.getComponentUtils();
    const list = `transcript:${encodeURIComponent(this.sessionId)}`;
    const top = components.getRectangleById(list).windowOffset.y;
    const rows = this.store.conversation;
    const start = this.currentWindowStart(rows);
    for (let index = rows.length - 1; index >= start; index--) {
      const drawn = components.getRectangleById(`${list}:${encodeURIComponent(rows[index].id)}`);
      if (drawn.size.height > 0 && (drawn.windowOffset.y <= top || index === start)) {
        return {
          sessionId: this.sessionId,
          entryId: rows[index].entries[0].id,
          above: context.px2vp(top - drawn.windowOffset.y),
          expandedKeys: this.expandedKeys,
        };
      }
    }
    return undefined;
  }

  private goBackTo(place: ReadingPlace): void {
    this.expandedKeys = place.expandedKeys;
    this.jumpToOutlineEntry(place.entryId);
    this.resting = place;
    clearTimeout(this.searchTimer);
    this.scheduleSearch();
  }

  /** Scrolls to an entry's card and outlines it for a moment. */
  private revealEntry(entryId: string): void {
    this.revealEntryId = entryId;
    this.jumpToOutlineEntry(entryId);
  }

  private flash(entryId: string): void {
    clearTimeout(this.flashTimer);
    this.revealEntryId = '';
    this.flashEntryId = entryId;
    this.flashTimer = setTimeout((): void => { this.flashEntryId = ''; }, this.store.reduceMotion ? 1000 : 600);
  }

  /** Shows the result the chat was opened for once it is there, and until then the job's receipt. */
  revealJob(): void {
    // Consuming the request clears the incoming prop while the result is still being laid out.
    if (this.threadVisit && !this.revealRequestId && !this.searchEntryId && this.revealEntryId) return;
    this.stopRevealing();
    if (this.revealRequestId.length === 0) return;
    this.receiptShown = false;
    this.revealDeadline = Date.now() + 30000;
    this.seekJob();
  }

  private stopRevealing(): void {
    clearTimeout(this.revealTimer);
    clearTimeout(this.flashTimer);
    this.revealEntryId = '';
    this.flashEntryId = '';
  }

  private seekJob(): void {
    if (Date.now() >= this.revealDeadline) {
      this.threadVisit?.consume('', this.revealRequestId);
      return;
    }
    if (this.store.activeSessionId === this.sessionId && this.store.activeThread.sessionId === this.sessionId) {
      const entries = this.store.activeThread.entries;
      const result = botJobResultEntryId(this.revealRequestId, '', this.store.botRequests, entries);
      if (result !== undefined) {
        this.revealEntry(result);
        this.threadVisit?.consume('', this.revealRequestId);
        return;
      }
      const receipt = this.receiptShown
        ? undefined : botJobEntryId(this.revealRequestId, '', this.store.botRequests, entries);
      if (receipt !== undefined) {
        this.receiptShown = true;
        this.revealEntry(receipt);
      }
    }
    this.revealTimer = setTimeout((): void => this.seekJob(), 500);
  }

  private toBottom(): void {
    if (this.focusedFieldId && this.focusedFieldId.length > 0) return;
    clearTimeout(this.scrollTimer);
    const generation = this.scrollGeneration;
    this.scrollTimer = setTimeout((): void => {
      if (generation !== this.scrollGeneration || !this.followReplies || this.searching || this.focusedFieldId) return;
      // Not scrollEdge: it glides, which looks like a scroll by hand and stops the following.
      this.scroller.scrollTo({ xOffset: 0, yOffset: this.contentHeight });
    }, 16);
  }

  private toPlace(offset: number): void {
    clearTimeout(this.scrollTimer);
    const generation = this.scrollGeneration;
    this.scrollTimer = setTimeout((): void => {
      if (generation === this.scrollGeneration && !this.searching) this.scroller.scrollTo({ xOffset: 0, yOffset: offset });
    }, 16);
  }

  private listLaidOut(): void {
    // The keyboard makes the list lower, which leaves its end out of sight.
    if (this.followReplies && !this.focusedFieldId) this.toBottom();
  }

  private contentLaidOut(old: Area, next: Area): void {
    const width = Number(next.width);
    const height = Number(next.height);
    // Text wrapped anew for another width is not a new reply.
    const grew = width === Number(old.width) && height > this.contentHeight + 4;
    this.contentHeight = height;
    if (this.prependAnchor !== undefined) {
      if (this.applyPrependAnchor(height)) {
        if (this.pendingBottomGrowth === true && !this.followReplies) {
          this.hasNewBelow = true;
          this.pendingBottomGrowth = false;
        }
        if (this.renderStart > 0 && this.viewportHeight > 0 && height > 0 && height < this.viewportHeight * 2) {
          this.expandRenderedWindow(false);
        }
        return;
      }
    }
    const fromWindowExpand = this.pendingWindowExpandGrowth === true;
    if (grew && fromWindowExpand) this.pendingWindowExpandGrowth = false;
    const allowNewBelow = this.bottomStateTracked === true
      ? this.pendingBottomGrowth === true
      : !fromWindowExpand;
    const back = this.place.laidOut(width, this.scroller.currentOffset().yOffset);
    if (this.focusedFieldId) {
      if (grew && allowNewBelow) {
        this.hasNewBelow = true;
        this.pendingBottomGrowth = false;
      }
      if (this.keyboardUp && !this.fieldScrolledAway) this.scheduleKeepFocusedFieldVisible();
    } else if (this.followReplies) {
      this.pendingBottomGrowth = false;
      this.toBottom();
    } else if (this.restoreOffset !== undefined) {
      if (height > 0 && this.store.activeThread.sessionId === this.sessionId && this.store.conversation.length > 0) {
        this.toPlace(this.restoreOffset);
        this.restoreOffset = undefined;
      }
    } else if (back !== undefined) {
      this.toPlace(back);
    } else if (grew && allowNewBelow) {
      this.hasNewBelow = true;
      this.pendingBottomGrowth = false;
    }
    if (this.renderStart > 0 && this.viewportHeight > 0 && height > 0 && height < this.viewportHeight * 2) {
      this.expandRenderedWindow(false);
    }
  }

  /** Goes to the end and stays there as replies come in, until the user scrolls away. */
  private followToEnd(): void {
    this.cancelSearch();
    clearTimeout(this.revealTimer);
    clearTimeout(this.prependFallbackTimer);
    this.prependAnchor = undefined;
    this.pendingWindowExpandGrowth = false;
    this.pendingBottomGrowth = false;
    this.flingSamples = [];
    this.focusedFieldId = '';
    this.fieldScrolledAway = false;
    this.userScrollGesture = false;
    clearTimeout(this.fieldRevealTimer);
    this.followReplies = true;
    this.hasNewBelow = false;
    this.toBottom();
  }

  private onTranscriptTouch(event: TouchEvent): void {
    if (event.type === TouchType.Down) {
      this.cancelSearch();
      this.touchActive = true;
      this.touchDragging = false;
      this.touchStartY = event.touches.length > 0 ? event.touches[0].y : 0;
    } else if (event.type === TouchType.Move) {
      if (this.touchActive && !this.touchDragging && event.touches.length > 0) {
        if (Math.abs(event.touches[0].y - this.touchStartY) >= 8) {
          this.touchDragging = true;
          this.userScrollGesture = true;
        }
      }
    } else if (event.type === TouchType.Up || event.type === TouchType.Cancel) {
      this.touchActive = false;
      this.touchDragging = false;
    }
  }

  private willScroll(y: number, state: ScrollState, source: ScrollSource): void | OffsetResult {
    if (this.searching || this.revealingFocusedField) return;
    if (!this.focusedFieldId || this.focusedFieldId.length === 0 || this.fieldScrolledAway) return;
    if (source === ScrollSource.DRAG || source === ScrollSource.OTHER_USER_INPUT ||
      source === ScrollSource.SCROLL_BAR || source === ScrollSource.SCROLL_BAR_FLING) {
      this.userScrollGesture = true;
      return;
    }
    if (source === ScrollSource.FLING && this.userScrollGesture) return;
    // Block system keyboard-resize auto-scrolling while keeping a focused thread input visible.
    if (y !== 0 && state !== ScrollState.Idle) {
      return { xOffset: 0, yOffset: 0 };
    }
  }

  private onScrollStopped(): void {
    if (this.resumingPrependFling === true) return;
    if (this.flingSamples !== undefined && this.flingSamples.length > 0) this.flingSamples = [];
    if (!this.touchActive) this.userScrollGesture = false;
    if (this.focusedFieldId && this.focusedFieldId.length > 0 &&
      !this.fieldScrolledAway && this.keyboardUp && !this.revealingFocusedField) {
      this.keepFocusedFieldVisible();
    }
    if (!this.followReplies && !this.searching && this.renderStart > 0 && this.prependAnchor === undefined) {
      this.expandRenderedWindow(false);
    }
  }

  /**
   * Only the user scrolling up stops following. An idle list also moves by itself: it gets taller
   * when the keyboard closes, and shorter when a part of it folds.
   */
  private didScroll(y: number, state: ScrollState): void {
    if (this.threadVisit) {
      this.lastOffset = this.scroller.currentOffset().yOffset;
      if (state !== ScrollState.Idle) this.restoreOffset = undefined;
    }
    const atEnd = this.scroller.isAtEnd();
    this.place.scrolled(y, state !== ScrollState.Idle && (!this.focusedFieldId || this.userScrollGesture), atEnd);
    if (this.searching || state === ScrollState.Idle) {
      if (state === ScrollState.Idle && this.flingSamples !== undefined && this.flingSamples.length > 0) {
        this.flingSamples = [];
      }
      if (state === ScrollState.Idle && !this.touchActive) this.userScrollGesture = false;
      if (state === ScrollState.Idle && this.focusedFieldId && this.focusedFieldId.length > 0 &&
        !this.fieldScrolledAway && this.keyboardUp && !this.revealingFocusedField) {
        this.keepFocusedFieldVisible();
      }
      return;
    }
    if (this.focusedFieldId && this.focusedFieldId.length > 0) {
      if (!this.userScrollGesture) {
        // Non-user scroll (such as ArkUI's keyboard-resize avoidance animation or our own reveal
        // scroll): never treat it as the user scrolling away or turn off followReplies.
        if (!this.fieldScrolledAway && !this.revealingFocusedField) {
          this.keepFocusedFieldVisible();
          this.scheduleKeepFocusedFieldVisible();
        }
        return;
      }
      this.cancelSearch(true, state === ScrollState.Fling);
      this.fieldScrolledAway = true;
      clearTimeout(this.fieldRevealTimer);
    } else {
      this.cancelSearch(true, state === ScrollState.Fling);
    }
    clearTimeout(this.revealTimer);
    if (state === ScrollState.Fling) {
      if (this.prependAnchor === undefined) {
        if (this.flingSamples === undefined) this.flingSamples = [];
        this.flingSamples.push({ deltaYVp: y, atMs: Date.now() });
        if (this.flingSamples.length > 4) this.flingSamples.shift();
      }
    } else if (this.flingSamples !== undefined && this.flingSamples.length > 0) {
      this.flingSamples = [];
    }
    if (atEnd) {
      this.followReplies = true;
      this.hasNewBelow = false;
      this.pendingBottomGrowth = false;
    } else if (y < 0) {
      this.followReplies = false;
      if (this.renderStart > 0) {
        const waitForSecondFlingFrame = state === ScrollState.Fling &&
          this.flingSamples !== undefined && this.flingSamples.length < 2 &&
          this.viewportHeight > 0 && this.scroller.currentOffset().yOffset > this.viewportHeight * 0.25;
        if (!waitForSecondFlingFrame) this.expandRenderedWindow(false);
      }
    } else if (this.followReplies && (!this.focusedFieldId || this.focusedFieldId.length === 0)) {
      this.toBottom();
    }
  }

  private onThreadFieldFocus(fieldId: string): void {
    if (fieldId.length === 0) return;
    this.focusedFieldId = fieldId;
    this.fieldScrolledAway = false;
    this.userScrollGesture = false;
    clearTimeout(this.scrollTimer);
    this.scheduleKeepFocusedFieldVisible();
  }

  private onThreadFieldBlur(fieldId: string): void {
    if (this.focusedFieldId !== fieldId) return;
    this.focusedFieldId = '';
    this.fieldScrolledAway = false;
    clearTimeout(this.fieldRevealTimer);
  }

  onKeyboardChanged(): void {
    if (!this.keyboardUp) {
      if (this.followReplies && (!this.focusedFieldId || this.focusedFieldId.length === 0)) {
        this.toBottom();
      }
      return;
    }
    if (this.focusedFieldId && this.focusedFieldId.length > 0) {
      this.fieldScrolledAway = false;
      this.userScrollGesture = false;
      this.scheduleKeepFocusedFieldVisible();
    } else if (this.followReplies) {
      this.toBottom();
    }
  }

  private onViewportAreaChanged(nextHeight: number): void {
    const prevHeight = this.viewportHeight;
    this.viewportHeight = nextHeight;
    if (prevHeight <= 0 || Math.abs(nextHeight - prevHeight) <= 1) return;
    if (this.focusedFieldId && this.focusedFieldId.length > 0) {
      if (nextHeight < prevHeight) {
        this.fieldScrolledAway = false;
        this.userScrollGesture = false;
      }
      if (!this.fieldScrolledAway) this.scheduleKeepFocusedFieldVisible();
    } else if (nextHeight < prevHeight && this.followReplies) {
      this.toBottom();
    }
  }

  private scheduleKeepFocusedFieldVisible(): void {
    clearTimeout(this.fieldRevealTimer);
    const targetField = this.focusedFieldId;
    const generation = this.scrollGeneration;
    this.fieldRevealTimer = setTimeout((): void => {
      if (generation !== this.scrollGeneration || this.focusedFieldId !== targetField || this.searching) return;
      this.keepFocusedFieldVisible();
    }, 16);
  }

  private keepFocusedFieldVisible(): void {
    if (!this.focusedFieldId || this.focusedFieldId.length === 0 || this.searching) return;
    const context = this.getUIContext();
    const components = context.getComponentUtils();
    const viewport = components.getRectangleById(`transcript:${encodeURIComponent(this.sessionId)}`);
    const target = components.getRectangleById(this.focusedFieldId);
    const nextY = scrollOffsetToShowField(
      this.scroller.currentOffset().yOffset,
      context.px2vp(viewport.windowOffset.y),
      context.px2vp(viewport.size.height),
      context.px2vp(target.windowOffset.y),
      context.px2vp(target.size.height),
    );
    if (nextY !== null) {
      this.revealingFocusedField = true;
      try {
        this.scroller.scrollTo({ xOffset: 0, yOffset: nextY });
      } finally {
        this.revealingFocusedField = false;
      }
    }
  }

  private isThreadRunning(): boolean {
    const status = this.store.activeThread.status;
    return status === 'running' || status === 'awaiting_permission';
  }

  private resolvedLimitNotice(): ResolvedSessionLimitNotice | null {
    return resolveSessionLimitNotice({
      hosts: this.store.usageLimitHosts,
      summary: this.store.activeSummary,
      thread: this.store.activeThread,
      online: this.store.isLive(this.sessionId),
      hasPendingSwitch: this.store.activeDraft.switchAgentId.length > 0,
      effectiveProvider: this.activeSessionProvider(),
    });
  }

  /** Whether the plan shown is what the turn that runs works through. */
  private isPlanRunning(): boolean {
    return this.isThreadRunning() && this.store.activeThread.planOwnTurn === true;
  }

  /** When the running turn began, by this phone's clock; 0 when the computer did not say. */
  private turnStartedAt(): number {
    const at = this.store.activeThread.startedAt ?? 0;
    return at > 0 ? this.store.onPhoneClock(this.sessionId.split('/')[0], at) : 0;
  }

  private reachedPlanLimit(): UsageLimitsWindow | null {
    const resolved = this.resolvedLimitNotice();
    return resolved !== null ? resolved.limit : null;
  }

  private activeAccountLabel(): string {
    const resolved = this.resolvedLimitNotice();
    if (resolved !== null && resolved.account.length > 0) return resolved.account;
    const summary = this.store.activeSummary;
    if (summary === undefined) return '';
    return agentAccountLabel(this.store.usageLimitHosts, summary.hostId, summary.agentId);
  }

  private effectiveLimitContinuesAt(): number {
    if (this.continueCancelledLocally) return 0;
    const resolved = this.resolvedLimitNotice();
    if (resolved !== null && resolved.continuesAt !== null) return resolved.continuesAt;
    return sessionContinuesAtOf(this.sessionId) ?? 0;
  }

  private noticeActionsMap(): Record<string, NoticeCardActions> {
    const summary = this.store.activeSummary;
    const thread = this.store.activeThread;
    return resolveNoticeCardActionsMap({
      entries: thread.entries,
      hasOlder: thread.older !== undefined,
      status: thread.status ?? summary?.status,
      origin: thread.origin ?? summary?.origin,
      online: this.store.isLive(this.sessionId),
      archived: summary?.archivedAt !== undefined,
      heldOutside: thread.heldOutside === true,
      hasPendingSwitch: this.store.activeDraft.switchAgentId.length > 0,
      summary,
      activeAgentId: this.resolvedAgentId(),
    });
  }

  private noticeActionsFor(entryId: string): NoticeCardActions | undefined {
    const map = this.noticeActionsMap();
    return map[entryId];
  }

  private botWorkFailureState(): BotWorkFailureState | null {
    const summary = this.store.activeSummary;
    const thread = this.store.activeThread;
    return resolveBotWorkFailure(
      thread.entries,
      thread.status ?? summary?.status,
      thread.origin ?? summary?.origin,
      summary,
      this.resolvedAgentId(),
      thread.heldOutside === true,
      this.store.isLive(this.sessionId),
    );
  }

  private worktreeGoneState(): WorktreeGoneBarState {
    return resolveWorktreeGoneBarState(
      this.store.activeSummary,
      this.noticeActionsMap(),
      this.botWorkFailureState(),
    );
  }

  private providersOrEmpty(hostId: string): HostModelProvider[] {
    const list = this.store.providersForHost(hostId);
    return list.length > 0 ? list : EMPTY_PROVIDERS;
  }

  private needsAgentMetadata(entry: ThreadEntry | undefined): boolean {
    if (entry === undefined) return false;
    return entry.kind === 'notice' || (entry.kind === 'tool' && stepCheckDataOf(entry) !== undefined);
  }

  private switchAgentChoices(): SwitchAgentChoices {
    const providersRevision = this.store.providersRevision;
    const hId = this.resolvedHostId();
    const currentAgentId = this.resolvedAgentId();
    const summary = this.store.activeSummary;
    const botWorkBackup = summary?.botWorkBackup;
    const rawAll: LiveAgentStatus[] | undefined = this.store.allAgentsByHost[hId];
    const rawAllLen = rawAll !== undefined ? rawAll.length : 0;
    const rawLive: LiveAgent[] | undefined = this.store.hostAgentsByHost[hId];
    const rawLiveLen = rawLive !== undefined ? rawLive.length : 0;
    const rawOpts: AgentStartOptions[] | undefined = this.store.agentOptionsByHost[hId];
    const rawOptsLen = rawOpts !== undefined ? rawOpts.length : 0;
    const providers = this.providersOrEmpty(hId);
    const providersLen = providers.length;
    const agentProviders: Record<string, AgentProvidersConfig> | undefined = this.store.agentProvidersByHost[hId];
    const language = this.strings.language;
    const cached = this.switchChoicesCache;
    const baseHit = cached !== undefined &&
      cached.providersRevision === providersRevision &&
      cached.hostId === hId &&
      cached.currentAgentId === currentAgentId &&
      cached.summary === summary &&
      cached.botWorkBackup === botWorkBackup &&
      cached.rawAll === rawAll &&
      cached.rawAllLen === rawAllLen &&
      cached.rawLive === rawLive &&
      cached.rawLiveLen === rawLiveLen &&
      cached.rawOpts === rawOpts &&
      cached.rawOptsLen === rawOptsLen &&
      cached.providers === providers &&
      cached.providersLen === providersLen &&
      cached.agentProviders === agentProviders &&
      cached.language === language;

    let base: SwitchAgentChoices;
    if (baseHit && cached !== undefined) {
      base = cached.base;
    } else {
      const allAgents: SwitchAgentCandidate[] = [];
      if (rawAll !== undefined) {
        for (let i = 0; i < rawAllLen; i++) {
          const a = rawAll[i];
          allAgents.push({
            id: a.id,
            name: a.name,
            state: a.state,
            registered: a.registered,
            uninstalled: a.uninstalled,
            disabled: a.disabled,
            hidden: a.hidden,
            signIn: a.signIn,
            credentialExpired: a.credentialExpired,
            subscriptionStopped: a.subscriptionStopped,
            cliTooOld: a.cliTooOld,
            accountEmail: a.accountEmail,
          });
        }
      }
      const liveAgents: SwitchAgentBasic[] = [];
      if (rawLive !== undefined) {
        for (let i = 0; i < rawLiveLen; i++) {
          liveAgents.push({
            id: rawLive[i].id,
            name: rawLive[i].name,
            accountEmail: rawLive[i].accountEmail,
          });
        }
      }
      const agentOptions: SwitchAgentStartOptions[] = [];
      if (rawOpts !== undefined) {
        for (let i = 0; i < rawOptsLen; i++) {
          agentOptions.push({
            agentId: rawOpts[i].agentId,
            config: rawOpts[i].config,
            remembered: rawOpts[i].remembered,
          });
        }
      }
      base = resolveSwitchAgentTargets({
        summary,
        currentAgentId,
        allAgents,
        liveAgents,
        agentOptions,
        providers,
        agentProviders: agentProviders ?? {},
        language,
      });
    }

    if (base.backup === null) {
      if (!baseHit) {
        this.switchChoicesCache = {
          providersRevision, hostId: hId, currentAgentId, summary, botWorkBackup,
          rawAll, rawAllLen, rawLive, rawLiveLen, rawOpts, rawOptsLen,
          providers, providersLen, agentProviders, language,
          base, usageLimitHosts: undefined, usageLimitHostsLen: 0, backupCheckedAt: 0, result: base,
        };
      }
      return base;
    }

    const usageLimitHosts = this.store.usageLimitHosts;
    const usageLimitHostsLen = usageLimitHosts.length;
    const now = Date.now();
    if (baseHit && cached !== undefined &&
      cached.usageLimitHosts === usageLimitHosts &&
      cached.usageLimitHostsLen === usageLimitHostsLen &&
      cached.backupCheckedAt === now) {
      return cached.result;
    }

    const available = isBackupAccountAvailable(
      usageLimitHosts,
      hId,
      base.backup,
      rawOpts ?? EMPTY_AGENT_OPTIONS,
      now,
    );
    const result: SwitchAgentChoices = available ? base : { targets: base.targets, backup: null };
    this.switchChoicesCache = {
      providersRevision, hostId: hId, currentAgentId, summary, botWorkBackup,
      rawAll, rawAllLen, rawLive, rawLiveLen, rawOpts, rawOptsLen,
      providers, providersLen, agentProviders, language,
      base, usageLimitHosts, usageLimitHostsLen, backupCheckedAt: now, result,
    };
    return result;
  }

  private activeBackupName(): string {
    return this.switchAgentChoices().backup?.name ?? '';
  }

  /**
   * The account the limit card can run the stopped turn on right away. Not offered on a computer
   * whose retry would also send the messages held in a paused queue.
   */
  private limitBackup(): LimitBackupAccount | null {
    const summary = this.store.activeSummary;
    const thread = this.store.activeThread;
    const retryable = hasRetryableFailureForSwitch(
      thread.entries,
      thread.older !== undefined,
      thread.status ?? summary?.status,
      thread.origin ?? summary?.origin,
      summary,
      this.resolvedAgentId(),
      thread.heldOutside === true,
      this.store.isLive(this.sessionId),
    );
    if (!retryable || this.isLegacyPausedQueueBlocked()) return null;
    const hId = this.resolvedHostId();
    return resolveLimitBackupAccount({
      hosts: this.store.usageLimitHosts,
      hostId: hId,
      currentAgentId: this.resolvedAgentId(),
      config: thread.config,
      summaryModel: summary?.model ?? '',
      targets: this.switchAgentChoices().targets,
      agentOptions: this.store.agentOptionsByHost[hId] ?? [],
      now: Date.now(),
    });
  }

  private switchSheetRetriesImmediately(): boolean {
    return this.switchAgentSource !== 'limit_card';
  }

  private botWorkStartupNoticeEntry(): ThreadEntry {
    const title = botWorkStartFailedTitleText(
      this.strings.language,
      this.store.activeThread.status === 'auth_required',
    );
    const desc = (this.store.activeThread.error ?? '').trim();
    return {
      id: `bot-work-start-failed-${this.sessionId}`,
      kind: 'notice',
      createdAt: Date.now(),
      severity: 'error',
      noticeTitle: title,
      noticeDescription: desc.length > 0 ? desc : undefined,
      text: desc.length > 0 ? `${title}\n${desc}` : title,
    };
  }

  private botWorkStartupNoticeActions(): NoticeCardActions {
    return {
      primaryAction: 'retry',
      showUsageAction: false,
      showCopyDetails: true,
      allowAgentSwitch: true,
    };
  }

  private sessionStartFailure(): SessionStartFailureState {
    const summary = this.store.activeSummary;
    const thread = this.store.activeThread;
    const hostId = this.resolvedHostId();
    const agentId = this.resolvedAgentId();
    const allAgents = this.store.allAgentsByHost[hostId];
    const foundAgent = allAgents?.find((a: LiveAgentStatus): boolean => a.id === agentId);
    const agentRemoved = foundAgent !== undefined ? foundAgent.registered === false : allAgents !== undefined;
    const error: SessionError | undefined = thread.sessionError ?? (thread.error ? { message: thread.error } : undefined);
    return resolveSessionStartFailure({
      status: thread.status ?? summary?.status,
      origin: thread.origin ?? summary?.origin,
      isBotWork: this.isBotWorkSession(),
      error,
      isOnline: this.store.isLive(this.sessionId),
      isArchived: summary?.archivedAt !== undefined,
      worktreeUnreadable: isWorktreeUnreadable(summary?.worktree),
      agentRemoved,
    });
  }

  private sessionStartFailureEntry(failure: SessionStartFailureState): ThreadEntry {
    const agentName = this.resolvedAgentName();
    const title = sessionStoppedTitleText(this.strings.language, agentName);
    const desc = failure.kind === 'failed' && !failure.usesFallbackMessage
      ? failure.message
      : sessionCouldNotContinueText(this.strings.language, agentName);
    return {
      id: `session-start-failed-${this.sessionId}`,
      kind: 'notice',
      createdAt: Date.now(),
      severity: 'error',
      noticeTitle: title,
      noticeDescription: desc,
      text: `${title}\n${desc}`,
    };
  }

  private sessionStartFailureActions(failure: SessionStartFailureState): NoticeCardActions {
    return {
      primaryAction: failure.kind === 'failed' && failure.showRetry ? 'retry' : null,
      showUsageAction: false,
      showCopyDetails: false,
      allowAgentSwitch: false,
    };
  }

  private async handleStartOverNotice(): Promise<void> {
    if (this.noticeActionBusy || this.startOverBusy) return;
    this.noticeActionBusy = true;
    this.startOverBusy = true;
    try {
      await this.store.retrySessionTurn(this.sessionId, undefined, undefined, true);
    } finally {
      this.startOverBusy = false;
      this.noticeActionBusy = false;
    }
  }

  private currentFailure(): RetryTarget | undefined {
    const actions = this.noticeActionsMap();
    return actions[Object.keys(actions)[0]]?.failure;
  }

  private openSwitchAgentPicker(source: 'notice_card' | 'limit_card' | 'startup_card', failure?: RetryTarget): void {
    const hId = this.resolvedHostId();
    if (hId.length > 0) {
      if ((this.store.allAgentsByHost[hId] ?? []).length === 0) {
        void this.store.refreshHostAgents(hId);
      }
      if ((this.store.agentOptionsByHost[hId] ?? []).length === 0) {
        void this.store.refreshAgentOptions(hId);
      }
    }
    this.switchFailure = failure;
    this.switchAgentSource = source;
    this.openSheet('switchAgent');
  }

  private activeHostVersion(): string | undefined {
    return this.store.activeHost?.version;
  }

  private isLegacyPausedQueueBlocked(): boolean {
    const thread = this.store.activeThread;
    return isRetryBlockedByLegacyPausedQueue(
      thread.queuePaused,
      thread.queuedMessages.length,
      this.activeHostVersion(),
    );
  }

  private notifyLegacyPausedQueueBlocked(): void {
    this.store.showToast(
      legacyPausedQueueRetryBlockedText(this.strings.language),
      '',
      undefined,
      'alert-circle',
      4.5,
    );
  }

  private async handleRetryNotice(failure?: RetryTarget): Promise<void> {
    if (this.noticeActionBusy) return;
    const thread = this.store.activeThread;
    const decision = resolvePlainRetryExecution({
      queuePaused: thread.queuePaused,
      queuedCount: thread.queuedMessages.length,
      hostVersion: this.activeHostVersion(),
    });
    if (decision.kind === 'blocked_legacy_paused_queue') {
      this.notifyLegacyPausedQueueBlocked();
      return;
    }
    this.noticeActionBusy = true;
    try {
      await this.store.retrySessionTurn(this.sessionId, undefined, failure);
    } finally {
      this.noticeActionBusy = false;
    }
  }

  private async handleResumeNotice(): Promise<void> {
    if (this.noticeActionBusy) return;
    this.noticeActionBusy = true;
    try {
      await this.store.resumeCutTurn(this.sessionId, noticeContinuePromptText(this.strings.language));
    } finally {
      this.noticeActionBusy = false;
    }
  }

  private async handleRetryWithBackup(
    backup: BotWorkBackup | null = this.switchAgentChoices().backup,
    failure?: RetryTarget,
  ): Promise<void> {
    if (this.noticeActionBusy) return;
    const thread = this.store.activeThread;
    const decision = resolveBackupRetryExecution({
      backup,
      language: this.strings.language,
      queuePaused: thread.queuePaused,
      queuedCount: thread.queuedMessages.length,
      hostVersion: this.activeHostVersion(),
    });
    if (decision === null) return;
    if (decision.kind === 'blocked_legacy_paused_queue') {
      this.notifyLegacyPausedQueueBlocked();
      return;
    }
    this.noticeActionBusy = true;
    try {
      await this.store.retrySessionTurn(this.sessionId, decision.target, failure);
    } finally {
      this.noticeActionBusy = false;
    }
  }

  private async handleSwitchAgentChosen(agentId: string): Promise<void> {
    const choices = this.switchAgentChoices();
    const thread = this.store.activeThread;
    const execution = resolveSwitchAgentExecution({
      source: this.switchAgentSource,
      selectedAgentId: agentId,
      choices,
      queuePaused: thread.queuePaused,
      queuedCount: thread.queuedMessages.length,
      hostVersion: this.activeHostVersion(),
    });
    this.sheetOpen = false;
    this.activeSheetKind = 'none';
    if (execution === null) return;
    if (execution.kind === 'blocked_legacy_paused_queue') {
      this.notifyLegacyPausedQueueBlocked();
      return;
    }
    if (execution.kind === 'retry') {
      if (this.noticeActionBusy) return;
      this.noticeActionBusy = true;
      try {
        await this.store.retrySessionTurn(this.sessionId, execution.target, this.switchFailure);
      } finally {
        this.noticeActionBusy = false;
      }
      return;
    }
    this.store.stageSessionSwitch(this.sessionId, execution.agentId);
    try {
      this.getUIContext().getFocusController().requestFocus('session-reply');
    } catch {
      // Ignore focus error when composer is not mounted.
    }
  }

  private supportsSteeringNow(): boolean {
    const caps = this.store.agentCapabilitiesFor(this.resolvedHostId(), this.resolvedAgentId());
    return caps?.steering === true;
  }

  private supportsQueueReorderNow(): boolean {
    const hostId = this.resolvedHostId();
    if (this.store.activeHost !== undefined && this.store.activeHost.id === hostId) {
      return this.store.activeHost.queueReorderSupported === true;
    }
    return this.store.isHostQueueReorderSupported(hostId);
  }

  private editableEntryIdSet(): Set<string> {
    const live = this.store.isLive(this.sessionId);
    if (!live) {
      this.editableCache = undefined;
      return EMPTY_STRING_SET;
    }
    const caps = this.store.agentCapabilitiesFor(this.resolvedHostId(), this.resolvedAgentId());
    const rewind = caps?.rewind === true;
    const archived = this.store.activeSummary?.archivedAt !== undefined;
    const thread = this.store.activeThread;
    const entries = thread.entries;
    const entriesLen = entries.length;
    const origin = thread.origin;
    const noRewind = thread.noRewind;
    const status = thread.status;
    const cached = this.editableCache;
    if (cached !== undefined &&
      cached.live === live &&
      cached.rewind === rewind &&
      cached.archived === archived &&
      cached.thread === thread &&
      cached.entries === entries &&
      cached.entriesLen === entriesLen &&
      cached.origin === origin &&
      cached.noRewind === noRewind &&
      cached.status === status) {
      return cached.ids;
    }
    const ids = editableEntryIds(entries, thread, caps, archived);
    this.editableCache = { live, rewind, archived, thread, entries, entriesLen, origin, noRewind, status, ids };
    return ids;
  }

  private startEditFromHere(entryId: string): void {
    const caps = this.store.agentCapabilitiesFor(this.resolvedHostId(), this.resolvedAgentId());
    const facts = computeEditFromFacts(this.store.activeThread.entries, this.store.activeThread, caps, entryId);
    if (facts === null) return;
    this.editFromTargetId = entryId;
    this.editFromFacts = facts;
    this.editFromError = '';
    if (!needsRewindConfirmation(facts)) {
      void this.confirmEditFromHere();
      return;
    }
    this.openSheet('editFromHere');
  }

  private async confirmEditFromHere(): Promise<void> {
    if (this.editFromBusy || this.editFromTargetId.length === 0) return;
    this.editFromBusy = true;
    this.editFromError = '';
    const targetId = this.editFromTargetId;
    const res = await this.pending.run(
      'editFromHere',
      async (): Promise<void> => {
        const rewound = await this.store.rewindSession(
          this.sessionId,
          targetId,
          this.store.activeDraft.text,
        );
        if (rewound === null) throw new Error('action_failed');
        this.sheetOpen = false;
        this.activeSheetKind = 'none';
        this.editFromTargetId = '';
        this.editFromFacts = null;
        this.getUIContext().getFocusController().requestFocus('session-reply');
      },
      {
        onError: (error: Error, timedOut: boolean): void => {
          const msg = pendingErrorMessage(error, timedOut, this.strings.language);
          this.editFromError = msg;
          if (!this.sheetOpen) {
            showAppToast(msg, '', undefined, 'alert', 3.0);
          }
        },
      },
    );
    void res;
    this.editFromBusy = false;
  }

  private async handlePutBack(): Promise<void> {
    await this.store.putBackRewound(this.sessionId);
  }

  private async handleSwitchAgentSend(text: string, refs: ContentRefItem[]): Promise<boolean> {
    const targetAgent = this.store.activeDraft.switchAgentId;
    if (targetAgent.length === 0) return false;
    this.followToEnd();
    return await this.store.switchSessionAgent(
      this.sessionId,
      targetAgent,
      text,
      {},
      this.store.activeDraft.switchSummarize,
      refs,
      undefined,
      true,
    );
  }

  private async refreshOutline(): Promise<void> {
    const targetSession = this.sessionId;
    const promise = this.store.fetchSessionOutline?.(targetSession);
    if (promise === undefined) return;
    const entries = await promise;
    if (this.sessionId === targetSession) {
      const thread = this.store.activeThread;
      const summary = this.store.activeSummary;
      this.outlineEntries = sanitizeOutlineEntries(
        entries,
        thread.entries.length > 0 ? thread.entries[0] : undefined,
        {
          origin: thread.origin ?? summary?.origin,
          bot: thread.bot ?? summary?.bot,
          hasOlder: thread.older !== undefined,
        },
      );
    }
  }

  private jumpToOutlineEntry(entryId: string): void {
    this.findTargetEntryId = entryId;
    this.searchChanged();
  }

  private handleMentionQueryChange(query: string | null): void {
    clearTimeout(this.mentionSearchTimer);
    this.mentionSearchGen++;
    const gen = this.mentionSearchGen;
    if (query === null) {
      this.mentionSearching = false;
      this.pluginMentionGroups = [];
      return;
    }
    const hId = this.resolvedHostId();
    const folder = this.resolvedFolder();
    if (hId.length === 0) return;

    void this.store.refreshBrowserTabs(this.sessionId);
    void this.store.refreshSurfaces(hId);

    if (folder.length > 0 && this.mentionFilesFolder !== folder) {
      this.mentionFilesFolder = folder;
      void this.store.listProjectFiles(hId, folder).then((res): void => {
        if (this.mentionFilesFolder === folder) {
          this.mentionFiles = res.paths;
        }
      }).catch((): void => {});
    }

    this.mentionSearching = true;
    this.mentionSearchTimer = setTimeout((): void => {
      void this.runMentionSearch(gen, hId, query);
    }, 180);
  }

  private async runMentionSearch(gen: number, hostId: string, query: string): Promise<void> {
    try {
      const refs = this.store.pluginRefsByHost[hostId] ?? await this.store.refreshPluginRefs(hostId);
      if (gen !== this.mentionSearchGen) return;
      const withMentions = flattenPluginSources(refs);
      const groups: PluginMentionGroupResult[] = [];
      for (let i = 0; i < withMentions.length; i++) {
        const plugin = withMentions[i];
        for (let m = 0; m < plugin.mentions.length; m++) {
          const decl = plugin.mentions[m];
          const res = await this.store.searchPluginMentions(hostId, plugin.pluginId, decl.name, query);
          if (gen !== this.mentionSearchGen) return;
          if (res !== null && res.ok && res.items.length > 0) {
            groups.push({
              pluginId: plugin.pluginId,
              pluginTitle: plugin.title,
              sourceName: decl.name,
              sourceTitle: decl.title,
              items: res.items,
            });
          }
        }
      }
      if (gen === this.mentionSearchGen) {
        this.pluginMentionGroups = groups;
      }
    } finally {
      if (gen === this.mentionSearchGen) {
        this.mentionSearching = false;
      }
    }
  }

  private toggle(id: string): void {
    this.cancelSearch();
    this.followReplies = false;
    this.expandedKeys = this.expandedKeys.includes(id) ? this.expandedKeys.filter((key: string): boolean => key !== id)
      : this.expandedKeys.concat([id]);
  }

  private composerCommands(): SessionCommand[] {
    const thread = this.store.activeThread;
    if (this.store.activeSessionId !== this.sessionId || thread.sessionId !== this.sessionId) return [];
    const host = this.resolvedHostId();
    if (!host || !this.sessionId.startsWith(host + '/')) return [];
    return mergeComposerCommands(thread.commands ?? [], this.store.commandsByHost[host] ?? [],
      this.hasSideCommand() ? sessionStrings(this.strings.language).sideChat : undefined);
  }

  private canOpenBotSideChat(): boolean {
    const thread = this.store.activeThread;
    return this.botSideChat && !this.closed && this.store.activeSessionId === this.sessionId &&
      thread.sessionId === this.sessionId && thread.sideChat !== undefined && !this.isBotWorkSession();
  }

  private noticeSideAnswer(): void {
    if (!this.canOpenBotSideChat()) return;
    const entries = this.store.activeThread.sideChat?.entries ?? [];
    const last = entries[entries.length - 1];
    const previous = this.lastSideAnswer;
    if (previous === undefined) this.lastSideAnswer = '';
    if (last?.status !== 'answered' || last.id === previous) return;
    this.lastSideAnswer = last.id;
    if (previous === undefined || (this.sheetOpen && this.activeSheetKind === 'sideChat')) return;
    const id = this.sessionId;
    const language = this.strings.language;
    showAppToast(sideAnswerReadyText(language), sessionStrings(language).sideChat, (): void => {
      if (!this.sheetOpen && this.sessionId === id && this.canOpenBotSideChat()) this.openSheet('sideChat');
    }, 'side-chat');
  }

  private hasSideCommand(): boolean {
    return this.canOpenBotSideChat() &&
      !this.store.activeThread.commands?.some((command: SessionCommand): boolean => command.name === 'btw');
  }

  private async submitSideQuestion(text: string, agentId?: string): Promise<void> {
    const id = this.sessionId;
    const question = sideQuestion(text);
    if (question === undefined || !this.hasSideCommand() || this.composerText() !== text) return;
    const chat = this.store.activeThread.sideChat;
    if (agentId === undefined) {
      this.openSheet('sideChat');
      if (question && chat?.route === 'none' && !chat.answerAgent) {
        this.sideDraftForAgent = text;
        return;
      }
    }
    const recalled = this.recalled;
    const unchanged = this.store.draftGuard(id);
    if (question.length > 0) {
      const current = this.store.hostWriteGuard(this.resolvedHostId());
      if (!current()) return;
      const result = await this.store.sideAskResult(id, question, undefined, agentId);
      if (!current()) return;
      if (!result.ok) {
        if (this.closed || this.sessionId !== id || this.store.activeSessionId !== id) return;
        showAppToast(formatAppActionFailure('side_chat_ask', result.error, this.strings.language), '', undefined, 'alert', 4.5);
        return;
      }
    }
    // History previews and pending attachments do not belong to the side question.
    if (recalled !== undefined) {
      if (!this.closed && this.sessionId === id && this.recalled === recalled) this.recalled = undefined;
    } else if (unchanged() && this.store.draftText(id) === text) {
      this.store.setDraft(id, '');
    }
  }

  private historyRows(): SentText[] {
    const thread = this.store.activeThread;
    return this.store.activeSessionId === this.sessionId && thread.sessionId === this.sessionId
      ? inputHistory(thread.entries) : [];
  }

  // Browsing is temporary. The original stays in the draft store until the user edits or sends.
  private recalledText(): string {
    return this.recalled !== undefined && this.recalledSession === this.sessionId &&
      this.store.activeSessionId === this.sessionId && this.store.activeThread.sessionId === this.sessionId
      ? this.recalled.text : '';
  }

  private composerText(): string {
    return this.recalledText() || this.store.activeDraft.text;
  }

  /** The start of what to say after a workflow came back. Words of the user's stay, to go on with. */
  private continueWorkflow(): void {
    if (this.composerText().trim().length > 0) {
      try {
        this.getUIContext().getFocusController().requestFocus('session-reply');
      } catch {
        // There is no field to go on in.
      }
      return;
    }
    this.written = returnCopy(this.strings.language).nextDraft;
    this.editComposer(this.written, false);
  }

  /** The workflow that goes with this conversation: at work, or with its result waiting in the archive. */
  private workflowBeside(): TaskSummary | undefined {
    return newestWorkflow(this.store.tasks, this.sessionId,
      this.store.activeSummary?.archivedAt ?? this.parentSessionSummary()?.archivedAt);
  }

  private openWorkflowBeside(): void {
    const task = this.workflowBeside();
    if (task !== undefined) this.openWorkflow(task.hostId, task.id);
  }

  private openWorkflow(hostId: string, taskId: string): void {
    if (this.onOpenTask !== undefined) this.onOpenTask(hostId, taskId, this.readingPlace());
  }

  private ensureHeldStepView(): void {
    if (this.closed || !this.sessionId) return;
    const session = this.store.activeSummary;
    if (!session || session.archivedAt !== undefined || session.id !== this.sessionId || !session.hostId ||
      this.store.activeThread.sessionId !== this.sessionId) return;
    let task: TaskSummary | undefined;
    if (session.task !== undefined) {
      const prefix = session.hostId + '/';
      const taskId = session.task.taskId.startsWith(prefix)
        ? session.task.taskId.substring(prefix.length) : session.task.taskId;
      if (!taskId || taskId.includes('/')) return;
      task = this.store.tasks.find((t: TaskSummary): boolean => t.hostId === session.hostId && t.id === taskId);
    } else {
      const remote = remoteStepTask(this.store.tasks, session.hostId, this.sessionId);
      if (remote === undefined) return;
      if (!this.store.hosts.some((h: HostSummary): boolean => h.id === remote.task.hostId)) return;
      task = remote.task;
    }
    if (task === undefined || task.archivedAt !== undefined) return;
    if (!this.store.hostOnline(task.hostId)) {
      this.stepTaskRead = '';
      return;
    }
    const cached = this.store.taskViewFor(task.hostId, task.id);
    if (cached !== undefined && cached.summary.updatedAt >= task.updatedAt) return;
    const key = JSON.stringify([this.sessionId, task.hostId, task.id, task.updatedAt]);
    if (this.stepTaskRead === key) return;
    this.stepTaskRead = key;
    void this.store.loadTaskView(task.hostId, task.id, task.updatedAt);
  }

  /** Bind the buttons to the displayed round, even when a retry reuses its session. */
  private heldStep(fresh?: TaskViewSummary): HeldStep | undefined {
    const session = this.store.activeSummary;
    if (!session || session.archivedAt !== undefined || session.id !== this.sessionId || !session.hostId ||
      this.store.activeThread.sessionId !== this.sessionId || this.pendingDockRequests().length > 0) return undefined;
    const sessionHostId = session.hostId;
    const sessionPrefix = sessionHostId + '/';
    if (!this.sessionId.startsWith(sessionPrefix)) return undefined;
    const ref = session.task;
    let hostId: string;
    let taskId: string;
    let stepId: string;
    let listed: TaskSummary | undefined;
    if (ref !== undefined) {
      hostId = sessionHostId;
      taskId = ref.taskId.startsWith(sessionPrefix) ? ref.taskId.substring(sessionPrefix.length) : ref.taskId;
      if (!taskId || taskId.includes('/')) return undefined;
      stepId = ref.stepId;
      listed = this.store.tasks.find((t: TaskSummary): boolean => t.hostId === hostId && t.id === taskId);
    } else {
      const remote = remoteStepTask(this.store.tasks, sessionHostId, this.sessionId);
      if (remote === undefined) return undefined;
      hostId = remote.task.hostId;
      if (!this.store.hosts.some((h: HostSummary): boolean => h.id === hostId)) return undefined;
      taskId = remote.task.id;
      stepId = remote.step.id;
      listed = remote.task;
    }
    const cached = fresh ?? this.store.taskViewFor(hostId, taskId);
    // The list can advance before the details of the new round arrive.
    const view = cached && cached.summary.hostId === hostId && cached.summary.id === taskId &&
      (!listed || cached.summary.updatedAt >= listed.updatedAt) ? cached : undefined;
    const task = view?.summary ?? listed;
    if (!task || task.archivedAt !== undefined) return undefined;
    const step = task.steps.find((s: TaskStepSummary): boolean => s.id === stepId);
    if (!step) return undefined;
    if (ref === undefined && step.sessionRound !== undefined && step.sessionRound !== step.rounds) return undefined;
    const round = latestWorkflowRound(view, step.id) ?? latestStepRound(step.id, view);
    if (ref === undefined && round && round.n !== step.rounds) return undefined;
    const matches = (id?: string): boolean => id !== undefined && id.length > 0 && stepSessionKey(hostId, id) === this.sessionId;
    if (fresh && (!view || !round || !matches(step.sessionId) || !round.heldByUser)) return undefined;
    if (task.status === 'running') {
      if (step.sessionId && !matches(step.sessionId)) return undefined;
      if (round && (!matches(round.sessionId) || (round.state !== 'working' && round.state !== 'picking'))) return undefined;
      // A send-back can reuse the session while its reference still names the first round.
      if (round && ref !== undefined && ref.roundId && ref.roundId !== round.id && !view?.rounds.some(r =>
        r.id === ref.roundId && r.stepId === step.id && matches(r.sessionId) && r.n < round.n)) return undefined;
    } else if (ref === undefined) {
      if (!matches(step.sessionId)) return undefined;
      if (round && !matches(round.sessionId)) return undefined;
    }
    const roundId = round?.id ?? ref?.roundId ?? '';
    const source = workflowSourceId(task);
    const canReturnToOrigin = source !== undefined &&
      (hostId === sessionHostId || this.store.hosts.some((h: HostSummary): boolean => h.id === hostId));
    const status = this.store.activeThread.status ?? session.status;
    const bar = resolveStepHoldBarState({
      taskStatus: task.status,
      heldByUser: resolveStepHeldByUser(task, view, this.sessionId, step.id, roundId || undefined),
      isSessionRunning: status === 'running' || status === 'awaiting_permission' || status === 'starting',
      stepName: workflowStepName(view, step, this.strings.language),
      canReturnToOrigin,
    });
    if (!bar) return undefined;
    const stableKey = JSON.stringify([this.sessionId, hostId, taskId, task.createdAt, step.id,
      step.rounds, step.roundStartedAt, bar.kind, source, this.store.workflowOwner(), accountSession.sessionGeneration]);
    const key = JSON.stringify([stableKey, roundId]);
    return { key, stableKey, roundId, hostId, taskId, stepId: step.id, projectPath: task.projectPath ?? '', bar, source };
  }

  private sameHeldStep(shown: HeldStep, live: HeldStep | undefined): boolean {
    return live !== undefined && live.stableKey === shown.stableKey &&
      (shown.roundId.length === 0 || live.roundId.length === 0 || live.roundId === shown.roundId);
  }

  private isTaskProjectArchived(hostId: string, projectPath: string): boolean {
    if (projectPath.length === 0) return false;
    const projects = this.store.hostProjectsByHost[hostId];
    if (projects === undefined) return false;
    const target = normalizeProjectPathKey(projectPath);
    if (target.length === 0) return false;
    for (let i = 0; i < projects.length; i++) {
      const p = projects[i];
      if (p.archivedAt === undefined) continue;
      if (normalizeProjectPathKey(p.path) === target) return true;
      if (p.folders !== undefined) {
        for (let j = 0; j < p.folders.length; j++) {
          if (normalizeProjectPathKey(p.folders[j]) === target) return true;
        }
      }
      if (p.repositories !== undefined) {
        for (let j = 0; j < p.repositories.length; j++) {
          if (normalizeProjectPathKey(p.repositories[j].path) === target) return true;
        }
      }
    }
    return false;
  }

  private canKeepGoingStep(step: HeldStep): boolean {
    return this.store.hostOnline(this.resolvedHostId()) &&
      !this.isTaskProjectArchived(step.hostId, step.projectPath);
  }

  private stepCurrent(step: HeldStep, view?: TaskViewSummary, requireKeepGoing: boolean = false): boolean {
    return !this.closed && !securityLock.isLocked && this.store.activeSessionId === this.sessionId &&
      this.store.hostOnline(step.hostId) && (!requireKeepGoing || this.canKeepGoingStep(step)) &&
      this.sameHeldStep(step, this.heldStep(view));
  }

  private async actOnStep(step: HeldStep, stop: boolean): Promise<void> {
    if (this.stepBusy || this.stopTaskId || !this.stepCurrent(step, undefined, !stop)) return;
    if (stop && step.bar.kind === 'talking') {
      let target = step;
      this.stepStopGuard = (view?: TaskViewSummary): boolean => {
        if (!this.stepCurrent(target, view, false)) return false;
        if (view !== undefined && target.roundId.length === 0) {
          const resolved = this.heldStep(view);
          if (resolved !== undefined) target = resolved;
        }
        return true;
      };
      this.stopHostId = step.hostId;
      this.stopTaskId = step.taskId;
      return;
    }
    this.stepBusy = true;
    let target = step;
    let timedOut = false;
    const deadline = Date.now() + STEP_HOLD_TIMEOUT_MS;
    const remaining = (): number => Math.max(1, deadline - Date.now());
    let timer: number = -1;
    const run = async (): Promise<void> => {
      const current = await this.store.checkStepHold(step.hostId, step.taskId,
        (view?: TaskViewSummary): boolean => {
          if (timedOut || !this.stepBusy || !this.stepCurrent(target, view, !stop)) return false;
          if (view !== undefined && target.roundId.length === 0) {
            const resolved = this.heldStep(view);
            if (resolved !== undefined) target = resolved;
          }
          return true;
        }, remaining());
      if (timedOut || !current()) return;
      const guarded = (): boolean => !timedOut && current();
      if (stop) await this.store.cancelTask(step.hostId, step.taskId, guarded, remaining());
      else await this.store.retryTaskStep(step.hostId, step.taskId, step.stepId, undefined, guarded, remaining());
    };
    try {
      await new Promise<void>((resolve, reject): void => {
        let settled = false;
        let cancel: () => void = (): void => {};
        const finish = (err?: Error): void => {
          if (settled) return;
          settled = true;
          if (timer !== -1) {
            clearTimeout(timer);
            timer = -1;
          }
          if (this.cancelStepAction === cancel) this.cancelStepAction = undefined;
          if (err !== undefined) reject(err);
          else resolve();
        };
        cancel = (): void => {
          timedOut = true;
          finish();
        };
        this.cancelStepAction = cancel;
        timer = setTimeout((): void => {
          timedOut = true;
          finish(new Error('Request timed out'));
        }, STEP_HOLD_TIMEOUT_MS);
        run().then((): void => finish(), (err: Object): void => finish(err as Error));
      });
    } catch (e) {
      if (!this.closed && this.sameHeldStep(target, this.heldStep())) {
        this.store.showToast(rpcFailureWords(e as Error, this.strings.language), '', undefined, 'alert');
      }
    } finally {
      if (timer !== -1) clearTimeout(timer);
      this.stepBusy = false;
    }
  }

  private stepRows(): HeldStep[] {
    const step = this.heldStep();
    return step ? [step] : [];
  }

  @Builder
  private StepHoldBar() {
    ForEach(this.stepRows(), (step: HeldStep) => {
      StepHoldRow({
        kind: step.bar.kind, stepName: step.bar.stepName, canReturnToOrigin: step.bar.canReturnToOrigin,
        online: this.store.hostOnline(step.hostId), canKeepGoing: this.canKeepGoingStep(step),
        busy: this.stepBusy || this.stopTaskId.length > 0,
        palette: this.palette, lang: this.strings.language, textSizeIndex: this.store.textSizeIndex,
        onKeepGoing: (): void => { void this.actOnStep(step, false); },
        onStopWorkflow: (): void => { void this.actOnStep(step, true); },
        onReturnToOrigin: (): void => {
          if (!this.closed && step.source && this.sameHeldStep(step, this.heldStep())) this.onOpenSession(step.source);
        },
      });
    }, (step: HeldStep): string => JSON.stringify([step.key, step.bar.stepName]));
  }

  @Builder
  private StopDialog() {
    if (this.stopTaskId.length > 0) {
      WorkflowStopDialog({
        store: this.store,
        hostId: this.stopHostId || this.resolvedHostId(),
        taskId: this.stopTaskId,
        palette: this.palette,
        lang: this.strings.language,
        canStop: this.stepStopGuard,
        onReturn: (source: string): void => { if (source !== this.sessionId) this.onOpenSession(source); },
        onClose: (): void => { this.stepStopGuard = undefined; this.stopHostId = ''; this.stopTaskId = ''; },
      });
    }
  }

  /** Its computer is away, which the bar in the composer's place says. */
  private showsAwayBar(): boolean {
    return this.store.activeSummary !== undefined && this.store.activeSummary.archivedAt === undefined &&
      !this.isSubAgentSession() && !this.worktreeGoneState().showBar &&
      this.store.activeThread.status !== 'auth_required' && this.store.isHostCutOff(this.resolvedHostId());
  }

  private pickHistory(row: SentText): void {
    if (!this.historyRows().some((item: SentText): boolean => item.id === row.id && item.text === row.text)) return;
    this.recalledSession = this.sessionId;
    this.recalled = row;
    this.closeCard();
    setTimeout((): void => {
      if (this.recalled?.id === row.id && this.recalledText() === row.text) this.editor.caretPosition(row.text.length);
    }, 0);
  }

  private leaveHistory(): void {
    this.recalled = undefined;
    const id = this.sessionId;
    setTimeout((): void => {
      if (this.sessionId === id && this.store.activeSessionId === id) this.editor.caretPosition(this.store.activeDraft.text.length);
    }, 0);
  }

  private keepInterruptedVoice(original: VoiceDraft, text: string): void {
    this.store.keepVoice(original, text);
    if (original.storedText !== undefined && original.id === this.sessionId &&
      this.recalledText() === original.text && this.store.activeDraft.text === text) this.recalled = undefined;
  }

  private editComposer(text: string, typed: boolean): void {
    if (this.store.activeSessionId !== this.sessionId) return;
    if (typed && this.recalled !== undefined && text === this.recalled.text) return;
    this.recalled = undefined;
    if (typed) this.store.typeDraft(this.sessionId, text);
    else this.store.setDraft(this.sessionId, text);
  }

  private async refreshModels(): Promise<void> {
    const id = this.sessionId;
    const request = ++this.modelRequest;
    this.modelRefreshFailed = false;
    const ok = await this.store.refreshModels(id);
    if (request === this.modelRequest && id === this.sessionId && this.card === 'model') this.modelRefreshFailed = !ok;
  }

  private toggleCard(kind: ComposerCardKind): void {
    if (kind === 'mode' && this.botPermissionSync.length > 0) return;
    this.barMenu = 'none';
    if (this.card !== kind && kind === 'model') {
      void this.refreshModels();
      // The room above the card cuts it short: the keyboard goes away while the menu is open.
      this.getUIContext().getFocusController().clearFocus();
    }
    animateTo({ duration: this.store.reduceMotion ? 0 : 150, curve: Curve.EaseOut }, () => {
      this.card = this.card === kind ? 'none' : kind;
    });
  }

  private toggleBarMenu(kind: SessionBarMenuKind): void {
    if (this.barMenu === kind) {
      this.barMenu = 'none';
      return;
    }
    this.getUIContext().getFocusController().clearFocus();
    this.card = 'none';
    this.syncPanelWatch();
    const hId = this.resolvedHostId();
    if (kind === 'panel' && hId.length > 0) {
      void this.store.refreshSurfaces(hId);
    }
    if (kind === 'session') this.menuFailure = this.currentFailure();
    if (kind === 'session' && hId.length > 0) {
      if ((this.store.hostAgentsByHost[hId] ?? []).length === 0) {
        void this.store.refreshHostAgents(hId);
      }
      if (this.store.activeHost?.pushSupported === true && !this.store.canMuteHost(hId)) {
        void this.store.refreshHostNotifications(hId);
      }
    }
    animateTo({ duration: this.store.reduceMotion ? 0 : 140, curve: Curve.EaseOut }, () => {
      this.barMenu = kind;
    });
  }

  private closeBarMenu(): void {
    animateTo({ duration: this.store.reduceMotion ? 0 : 140, curve: Curve.EaseOut }, () => {
      this.barMenu = 'none';
    });
  }

  private openRemoveWorktree(): void {
    const summary = this.store.activeSummary;
    if (summary === undefined) return;
    const question = sessionWorktreeQuestion(this.store, this.sessionId, summary, this.strings.language);
    question.onRemoved = (text: string): void => {
      if (text.length > 0) this.showToast(text);
    };
    this.getUIContext().getFocusController().clearFocus();
    this.barMenu = 'none';
    askWorktreeRemoval(question);
  }

  private openSheet(kind: ActiveSheetKind): void {
    this.getUIContext().getFocusController().clearFocus();
    this.barMenu = 'none';
    this.card = 'none';
    this.sideDraftForAgent = '';
    this.activeSheetKind = kind;
    this.sheetOpen = true;
  }

  private openJobSheet(request: BotJobSheetRequest): void {
    this.getUIContext().getFocusController().clearFocus();
    this.barMenu = 'none';
    this.card = 'none';
    this.jobSheet = request;
    this.jobSheetOpen = true;
  }

  private openPanel(panel: SessionPanelKind): void {
    const hId = this.resolvedHostId();
    if (hId.length > 0) {
      AppStorage.setOrCreate(`kettu.lastPanel.${hId}`, panel);
    }
    if (this.onOpenWorkbench !== undefined) {
      this.closeBarMenu();
      this.onOpenWorkbench(panel);
      return;
    }
    if (panel === 'subSessions') {
      this.closeBarMenu();
      this.onSubSessions(this.sessionId, 'subSessions');
      return;
    }
    if (panel === 'changes') {
      this.seenChangesKey = this.currentChangesSignature();
    } else if (panel === 'artifacts') {
      this.seenArtifactsCount = this.projectArtifactsCount();
    }
    this.activePanel = panel;
    this.openSheet('panel');
  }

  @Builder
  private BoardButton() {
    BoardWorkButton({
      work: this.store.boardWork(this.sessionId), reduceMotion: this.store.reduceMotion,
      language: this.strings.language, palette: this.palette,
      textSizeIndex: this.store.textSizeIndex, onOpen: (): void => this.openPanel('board'),
    });
  }

  private openSwarmPanel(): void {
    if (this.onOpenSwarm !== undefined) {
      this.onOpenSwarm();
      return;
    }
    if (this.onOpenWorkbench !== undefined) {
      this.onOpenWorkbench('board');
      return;
    }
    this.openPanel('board');
  }

  private openComputerPanel(): void {
    if (this.onOpenComputerPanel !== undefined) {
      this.onOpenComputerPanel();
      return;
    }
    if (this.onOpenWorkbench !== undefined) {
      this.onOpenWorkbench('surfaces');
      return;
    }
    this.openPanel('surfaces');
  }

  onExternalActionChanged(): void {
    const raw = this.externalActionSignal;
    if (raw.length === 0) return;
    const colon = raw.indexOf(':');
    const action = colon >= 0 ? raw.slice(colon + 1) : raw;
    if (action === 'sideChat') {
      this.openSheet('sideChat');
    } else if (action === 'outline') {
      this.openSheet('outline');
    } else if (action === 'findInSession') {
      this.startFinding();
    } else if (action === 'sessionInfo') {
      this.openSheet('info');
    } else if (action === 'focusComposer') {
      try {
        this.getUIContext().getFocusController().requestFocus('session-reply');
      } catch {
        // Ignore focus errors when composer is hidden or unmounted.
      }
    } else if (action === 'commands') {
      if (this.card !== 'commands') this.toggleCard('commands');
    } else if (action === 'addFiles' && this.store.activeSessionId === this.sessionId && this.canAttach()) {
      this.closeCard();
      void this.pickAttachment('files');
    }
  }

  private hasSwarmSession(): boolean {
    const rev = this.store.swarmRevision;
    if (rev < 0) return false;
    return this.store.hasSwarmFor(this.sessionId);
  }

  private swarmPendingApprovals(): SwarmPendingApproval[] {
    const rev = this.store.swarmRevision;
    if (rev < 0) return [];
    const fallback = workbenchSwarmCopy(this.strings.language).swarmApprovalFallbackTitle;
    return this.store.swarmApprovalsFor(this.sessionId, fallback, this.strings.language);
  }

  private swarmActivityCounts(): SwarmActivityCounts {
    const rev = this.store.swarmRevision;
    if (rev < 0) return { workingCount: 0, needsYouCount: 0 };
    return countSwarmActivity(
      this.store.swarmSnapshotFor(this.sessionId),
      this.swarmPendingApprovals(),
      this.store.swarmBadgeFor(this.sessionId),
    );
  }

  private swarmThreadMemberApprovals(): SwarmPendingApproval[] {
    if (this.isSubAgentSession() || !this.hasSwarmSession() || this.swarmPanelOpen) return [];
    const all = this.swarmPendingApprovals();
    const out: SwarmPendingApproval[] = [];
    for (let i = 0; i < all.length; i++) {
      if (all[i].sessionId !== this.sessionId) out.push(all[i]);
    }
    return out;
  }

  private openSwarmApproval(approval: SwarmPendingApproval): void {
    if (this.onOpenSwarmApproval !== undefined) {
      this.onOpenSwarmApproval(approval);
      return;
    }
    const snap = this.store.swarmSnapshotFor(this.sessionId);
    this.store.requestOpenSwarmApproval({
      swarmId: snap?.swarmId ?? this.store.swarmCoordinatorIdFor(this.sessionId) ?? this.sessionId,
      sessionId: approval.sessionId,
      entryId: approval.entryId,
      memberName: approval.memberName,
    });
    this.openSwarmPanel();
  }

  private supportsNativeBranches(): boolean {
    const id = this.resolvedAgentId().toLowerCase();
    return id === 'pi' || id.startsWith('pi-') || id.startsWith('pi_');
  }

  private canForkSession(): boolean {
    return this.store.canForkSession(this.resolvedHostId(), this.resolvedAgentId());
  }

  private hasGitProject(): boolean {
    const summary = this.store.activeSummary;
    if (summary === undefined) return false;
    return this.store.projectIsRepo(summary.hostId, summary.projectPath);
  }

  private openForkFlow(entryId: string = ''): void {
    this.closeBarMenu();
    this.forkTargetEntryId = entryId;
    this.forkChoiceOpen = true;
  }

  private otherViewers(): SessionViewer[] {
    return this.store.viewersForSession(this.sessionId);
  }

  private showsBotWorkHeaderPill(): boolean {
    return this.isBotWorkSession() && (this.store.activeSummary?.bot?.botId?.length ?? 0) > 0;
  }

  private showsAlsoOpenCapsule(): boolean {
    return !this.finding &&
      !planStripVisible(this.store.activeThread.plan ?? [], this.isPlanRunning()) &&
      !this.showsBotWorkHeaderPill() &&
      this.otherViewers().length > 0;
  }

  private activeBotHomeHostId(): string {
    return this.store.resolveBotHomeHost(this.resolvedHostId(), this.store.activeSummary?.bot);
  }

  private canOpenActiveBot(): boolean {
    const botRef = this.store.activeSummary?.bot;
    if (botRef === undefined || botRef.botId.length === 0) return false;
    const homeHostId = this.activeBotHomeHostId();
    if (!this.store.hasPairedHost(homeHostId)) return false;
    return this.store.botById(homeHostId, botRef.botId) !== undefined || !this.store.hasCurrentBotList(homeHostId);
  }

  private activeBotName(): string {
    const botRef = this.store.activeSummary?.bot;
    if (botRef === undefined || botRef.botId.length === 0) return '';
    if (!this.canOpenActiveBot()) return botRef.botName ?? '';
    return this.store.botById(this.activeBotHomeHostId(), botRef.botId)?.name ?? botRef.botName ?? '';
  }

  private isComputerUseLive(): boolean {
    if (!this.isThreadRunning() || !this.store.isLive(this.sessionId)) return false;
    const entries = this.store.activeThread.entries;
    const start = Math.max(0, entries.length - 12);
    for (let i = entries.length - 1; i >= start; i--) {
      const e = entries[i];
      if (e.kind === 'tool' && e.tool !== undefined) {
        const lower = e.tool.name.toLowerCase();
        if (lower.includes('computer') || lower.includes('desktop_screenshot') || lower.includes('screen_click')) {
          return true;
        }
      }
      if (e.kind === 'control_ask' && e.controlAsk?.surface === 'computer' && e.controlAsk.outcome === undefined) {
        return true;
      }
      if (e.kind === 'host_request' && e.hostRequest?.subjectKind === 'app' &&
        (e.hostRequest.answer === 'session' || e.hostRequest.answer === 'always')) {
        return true;
      }
    }
    return false;
  }

  private openArtifactById(artifactId: string): void {
    const hId = this.resolvedHostId();
    const match = this.store.artifacts.find((a: ArtifactSummary): boolean => a.hostId === hId && a.id === artifactId);
    if (match !== undefined) {
      this.openArtifactViewer(match);
    } else {
      this.openPanel('artifacts');
    }
  }

  private openLastPanel(): void {
    const hId = this.resolvedHostId();
    if (hId.length === 0) return;
    const saved = AppStorage.get<string>(`kettu.lastPanel.${hId}`);
    if (saved === 'files' || saved === 'changes' || saved === 'artifacts' ||
      saved === 'surfaces' || saved === 'board' || saved === 'subSessions' || saved === 'requests') {
      if (saved === 'surfaces' && !this.showSurfacesRow()) return;
      if (saved === 'subSessions' && this.isSubAgentSession()) return;
      this.openPanel(saved);
    }
  }

  private startRename(): void {
    this.renameDraft = this.store.activeSummary?.rawTitle ?? this.store.activeSummary?.title ?? '';
    this.renaming = true;
  }

  private finishRename(): void {
    if (!this.renaming) return;
    this.renaming = false;
    const trimmed = this.renameDraft.trim();
    const current = this.store.activeSummary?.rawTitle ?? this.store.activeSummary?.title ?? '';
    if (trimmed !== current) {
      void this.store.renameSession(this.sessionId, trimmed);
    }
  }

  private startFinding(): void {
    this.finding = true;
    this.findQuery = '';
    this.findMatches = [];
    this.findIndex = 0;
    this.findTargetEntryId = '';
  }

  private closeFinding(): void {
    clearTimeout(this.findTimer);
    this.finding = false;
    this.findQuery = '';
    this.findMatches = [];
    this.findIndex = 0;
    this.findTargetEntryId = '';
    this.cancelSearch();
  }

  private onFindQueryChange(value: string): void {
    this.findQuery = value;
    clearTimeout(this.findTimer);
    const trimmed = value.trim();
    if (trimmed.length < 2) {
      this.findMatches = [];
      this.findIndex = 0;
      this.findTargetEntryId = '';
      return;
    }
    const targetSession = this.sessionId;
    this.findTimer = setTimeout((): void => {
      void this.runSessionFind(targetSession, trimmed);
    }, 250);
  }

  private async runSessionFind(targetSession: string, query: string): Promise<void> {
    let matches: string[] = [];
    const remote = await this.store.findInSession(targetSession, query);
    if (targetSession !== this.sessionId || this.findQuery.trim() !== query) return;
    if (remote !== null) {
      const seen = new Set<string>();
      for (let i = 0; i < remote.matches.length; i++) {
        const eid = remote.matches[i].entryId;
        if (!seen.has(eid)) {
          seen.add(eid);
          matches.push(eid);
        }
      }
    } else {
      matches = findInLoadedEntries(this.store.activeThread.entries, query);
    }
    this.findMatches = matches;
    this.findIndex = 0;
    this.jumpToCurrentFindMatch();
  }

  private stepFind(delta: number): void {
    if (this.findMatches.length === 0) return;
    this.findIndex = Math.max(0, Math.min(this.findMatches.length - 1, this.findIndex + delta));
    this.jumpToCurrentFindMatch();
  }

  private jumpToCurrentFindMatch(): void {
    if (this.findMatches.length === 0) {
      this.findTargetEntryId = '';
      return;
    }
    const idx = this.findMatches.length - 1 - Math.min(this.findIndex, this.findMatches.length - 1);
    const entryId = this.findMatches[idx];
    if (entryId !== undefined && entryId.length > 0) {
      this.findTargetEntryId = entryId;
      this.searchChanged();
    }
  }

  private showToast(message: string): void {
    clearTimeout(this.toastTimer);
    this.toastMessage = message;
    this.toastTimer = setTimeout((): void => { this.toastMessage = ''; }, 2400);
  }

  private copyToClipboard(text: string, toast: string): void {
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
      void pasteboard.getSystemPasteboard().setData(data);
      this.showToast(toast);
    } catch { /* ignore */ }
  }

  private confirmDeleteSession(): void {
    const sessionId = this.sessionId;
    const summary = this.store.findSession(sessionId);
    if (this.closed || summary === undefined) return;
    const hostId = summary.hostId;
    const copy = sessionStrings(this.strings.language);
    const title = summary.title ?? copy.session;
    const hostName = this.store.hostById(hostId)?.name ?? summary.hostName ?? '';
    showAppAlert(this.getUIContext(), {
      title: copy.deleteConfirmTitle,
      message: copy.deleteConfirmBody.replace('{title}', title).replace('{host}', hostName),
      autoCancel: true,
      alignment: DialogAlignment.Center,
      primaryButton: {
        value: copy.cancelButton,
        fontColor: this.palette.ink2,
        action: (): void => {},
      },
      secondaryButton: {
        value: copy.deleteButton,
        fontColor: this.palette.dangerStrong,
        action: (): void => {
          if (this.sessionId !== sessionId || this.store.findSession(sessionId)?.hostId !== hostId) return;
          void this.store.deleteSession(sessionId).then((ok: boolean): void => {
            if (ok && !this.closed && this.sessionId === sessionId) this.onBack();
          });
        },
      },
    }, (): boolean => !this.closed, (): void => this.confirmDeleteSession());
  }

  private async handleFork(): Promise<void> {
    const forked = await this.store.forkSession(this.sessionId);
    if (forked !== null && forked.length > 0) {
      this.onOpenSession(forked);
    }
  }

  private async handleDetachBotSession(): Promise<void> {
    const hId = this.resolvedHostId();
    const rawId = rawSessionIdOf(this.sessionId);
    if (hId.length === 0 || rawId.length === 0) return;
    const ok = await this.store.detachBotSession(hId, rawId);
    if (ok) {
      this.showToast(sessionStrings(this.strings.language).movedToRegularSessions);
    }
  }

  private quoteIntoComposer(answer: string): void {
    const quoted = answer.split('\n').map((line: string): string => `> ${line}`).join('\n');
    const existing = this.store.activeDraft.text;
    const combined = existing.trim().length > 0 ? `${quoted}\n\n${existing}` : `${quoted}\n\n`;
    this.store.setDraft(this.sessionId, combined);
  }

  private isSubAgentSession(): boolean {
    return (this.store.activeThread.origin ?? this.store.activeSummary?.origin) === 'subagent';
  }

  private activeSwarmMember(): SwarmSidebarMember | undefined {
    if (!this.isSubAgentSession() || this.store.swarmRevision < 0) return undefined;
    const parentId = this.parentSessionSummary()?.id ?? '';
    if (parentId.length === 0) return undefined;
    const members = this.store.swarmSidebarMembersFor(parentId);
    for (let i = 0; i < members.length; i++) {
      if (members[i].sessionId === this.sessionId || members[i].summary?.id === this.sessionId) {
        return members[i];
      }
    }
    return undefined;
  }

  private isBotWorkDirectRestricted(): boolean {
    return this.isBotWorkSession() && this.store.isBotWorkDirectRestricted(this.sessionId);
  }

  private hasBotWorkRestrictedPending(): boolean {
    if (!this.isBotWorkDirectRestricted()) return false;
    const all = waitingOpenRequests(
      this.store.activeThread.entries,
      this.store.workflowSuggestionsFor(this.sessionId),
    );
    for (let i = 0; i < all.length; i++) {
      if (isBotWorkHostRestrictedRequest(all[i].kind)) return true;
    }
    return false;
  }

  private openBotWorkFallbackChat(): void {
    const botRef = this.store.activeSummary?.bot;
    if (botRef === undefined || botRef.botId.length === 0) return;
    const homeHostId = this.activeBotHomeHostId();
    if (!this.store.hasPairedHost(homeHostId)) return;
    const bot = this.store.botById(homeHostId, botRef.botId);
    if (bot === undefined && this.store.hasCurrentBotList(homeHostId)) return;
    let chatId: string | undefined;
    if (bot !== undefined) {
      const jobs = this.store.requestsForBot(homeHostId, bot.id);
      const req = this.store.isBotWorkDirectRestricted(this.sessionId)
        ? findBotWorkRequest(jobs, rawSessionIdOf(this.sessionId), botRef.requestId, this.resolvedHostId())
        : jobs.find(job => job.id === botRef.requestId && job.id.length > 0);
      const matched = botChatForSessionId(bot, req?.escalatedSessionId ?? req?.source.sessionId);
      chatId = matched !== undefined && !matched.archived ? matched.id : defaultBotChat(bot)?.id;
    }
    this.onOpenBotChat(homeHostId, botRef.botId, chatId ?? 'main');
  }

  private pendingDockRequests(): OpenRequest[] {
    const reqs = dockOpenRequests(
      this.store.activeThread.entries,
      this.store.workflowSuggestionsFor(this.sessionId),
    );
    return filterSessionDockRequests(
      reqs,
      this.store.dismissedExtensionChangesFor(this.sessionId),
      this.isBotWorkDirectRestricted(),
    );
  }

  private dockSignature(): string {
    return this.pendingDockRequests().map((r: OpenRequest): string => r.id).join(',');
  }

  private isReplyingInstead(): boolean {
    const sig = this.dockSignature();
    return sig.length > 0 && this.suppressedDockSignature === sig;
  }

  private shouldShowRequestDock(): boolean {
    if (this.hideComposer || this.isSubAgentSession()) return false;
    if (goneWorktreeHidesComposer(this.store.activeSummary)) return false;
    if (this.store.activeThread.status === 'auth_required' || this.store.activeThread.heldOutside) return false;
    if (this.showsAwayBar()) return false;
    if (this.pendingDockRequests().length === 0) return false;
    return !this.isReplyingInstead();
  }

  private resolvedAgentId(): string {
    return this.store.activeSummary?.agentId ?? this.store.activeThread.agentId ?? '';
  }

  private resolvedAgentName(): string {
    const id = this.resolvedAgentId();
    if (this.store.activeSummary !== undefined && this.store.activeSummary.agentName.length > 0) {
      return this.store.activeSummary.agentName;
    }
    return this.store.agentNameForHost(this.resolvedHostId(), id);
  }

  private resolvedHostName(): string {
    return this.store.activeHost?.name ?? this.store.activeSummary?.hostName ?? this.resolvedHostId();
  }

  private activeSessionProvider(): SessionProviderView | null {
    const _rev = this.store.providersRevision;
    void _rev;
    return this.store.effectiveSessionProvider(this.sessionId);
  }

  private baseSessionProvider(): SessionProviderView | null {
    const _rev = this.store.providersRevision;
    void _rev;
    return this.store.baseSessionProvider(this.sessionId);
  }

  private sessionBoundProviders(): BoundModelProvider[] {
    const _rev = this.store.providersRevision;
    void _rev;
    const hId = this.resolvedHostId();
    const aId = this.resolvedAgentId();
    if (hId.length === 0 || aId.length === 0) return [];
    return this.store.boundProviders(hId, aId);
  }

  private sessionOfficialDisabled(): boolean {
    const _rev = this.store.providersRevision;
    void _rev;
    const hId = this.resolvedHostId();
    const aId = this.resolvedAgentId();
    if (hId.length === 0 || aId.length === 0) return false;
    return this.store.isOfficialDisabled(hId, aId);
  }

  private resolvedHostSignal(): HostSignal {
    return this.store.hostSignal(this.store.hostById(this.resolvedHostId()));
  }

  private isReconnecting(): boolean {
    return this.resolvedHostSignal() === 'connecting' || this.resolvedHostSignal() === 'reconnecting';
  }

  private canUseCodexDeviceSignIn(): boolean {
    const _rev = this.store.hostAdminRevision;
    const _provRev = this.store.providersRevision;
    void _rev;
    void _provRev;
    const hId = this.resolvedHostId();
    const aId = this.resolvedAgentId();
    if (hId.length === 0 || aId.length === 0) return false;
    const status = this.store.hostRichAgent(hId, aId);
    return this.store.offersCodexDeviceSignInFor(hId, status);
  }

  private sessionHasTurns(): boolean {
    if (this.store.activeThread.older !== undefined) return true;
    const entries = this.store.activeThread.entries;
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].kind === 'user') return true;
    }
    return false;
  }

  private chosenModelWords(pendingModel: boolean = false): ModelWords | null {
    const config = this.store.activeThread.config ?? [];
    return this.store.chosenModelWords(this.resolvedHostId(), this.resolvedAgentId(), this.activeSessionProvider(),
      pendingModel ? showingPendingModel(config) : config);
  }

  private liveModelValue(): string {
    const model = (this.store.activeThread.config ?? []).find(
      (option: SessionConfig): boolean => option.category === 'model' && !isBooleanOption(option));
    return typeof model?.value === 'string' ? model.value : '';
  }

  private sessionProject(): string | null | undefined {
    const session = this.store.activeSummary;
    if (!IOS_PARITY_UI || !this.onOpenProject || !session || session.id !== this.sessionId ||
      session.task || session.origin === 'task' || session.origin === 'bot_main' || session.origin === 'bot_work' ||
      session.bot?.role === 'work' || session.origin === 'routine') return undefined;
    if (session.scratch) return null;
    const project = this.store.projectFor(session.hostId, session.projectPath);
    return project && project.archivedAt === undefined ? project.path : undefined;
  }

  private parentSessionSummary(): SessionSummary | undefined {
    const fromStore = this.store.parentSummaryOf?.(this.sessionId);
    if (fromStore !== undefined) return fromStore;
    const rawParent = this.store.activeSummary?.parentId ?? this.store.activeThread.parentId;
    if (rawParent === undefined || rawParent.length === 0) return undefined;
    const hId = this.resolvedHostId();
    if (hId.length === 0) return undefined;
    return this.store.findSession(`${hId}/${rawParent}`);
  }

  private currentGitStatus(): GitPanelStatus | undefined {
    return this.store.gitStatusFor(this.resolvedHostId(), this.resolvedFolder());
  }

  private currentChangesSignature(): string {
    const st = this.currentGitStatus();
    if (st === undefined || !st.hasRepo) return '';
    return `${st.changeCount}:${st.changes.insertions}:${st.changes.deletions}`;
  }

  private sessionArtifactsCount(): number {
    const hId = this.resolvedHostId();
    const rawId = rawSessionIdOf(this.sessionId);
    let count = 0;
    for (let i = 0; i < this.store.artifacts.length; i++) {
      const a: ArtifactSummary = this.store.artifacts[i];
      if (a.hostId === hId && a.sessionId === rawId) count++;
    }
    return count;
  }

  private projectArtifactsCount(): number {
    const hId = this.resolvedHostId();
    const proj = this.store.activeSummary?.projectPath || this.store.activeThread.projectPath || '';
    if (proj.length === 0) return this.sessionArtifactsCount();
    let count = 0;
    for (let i = 0; i < this.store.artifacts.length; i++) {
      const a: ArtifactSummary = this.store.artifacts[i];
      if (a.hostId === hId && a.project === proj) count++;
    }
    return count;
  }

  private panelHasNew(): boolean {
    const sig = this.currentChangesSignature();
    if (sig.length > 0 && this.seenChangesKey.length > 0 && this.seenChangesKey !== sig) {
      return true;
    }
    const artCount = this.projectArtifactsCount();
    if (this.seenArtifactsCount >= 0 && artCount !== this.seenArtifactsCount) {
      return true;
    }
    return false;
  }

  private showSurfacesRow(): boolean {
    const hId = this.resolvedHostId();
    return this.store.activeHost?.terminalAllowed === true ||
      this.store.hasDevicesForSession(hId, this.sessionId) ||
      this.store.browserTabsForSession(this.sessionId).length > 0;
  }

  private canAttach(): boolean {
    return this.store.activeHost?.signal === 'connected' && this.store.activeTiles.length < ATTACHMENT_COUNT && this.store.canUpload(this.store.activeSummary?.hostId ?? '');
  }

  private async pickAttachment(source: AttachmentSource): Promise<void> {
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    try {
      await this.store.pickFiles(this.sessionId, this.store.activeSummary?.hostId ?? '', source, context, this.strings.language);
    } catch (error) {
      this.getUIContext().getPromptAction().showToast({ message: (error as Error).message });
    }
  }

  private closeCard(): void {
    animateTo({ duration: this.store.reduceMotion ? 0 : 150, curve: Curve.EaseOut }, () => {
      this.card = 'none';
    });
  }

  private tightestLimit(): UsageLimitsCardWindow | null {
    return resolveComposerTightestLimit({
      hosts: this.store.usageLimitHosts,
      summary: this.store.activeSummary,
      thread: this.store.activeThread,
      online: this.store.isLive(this.sessionId),
      hasPendingSwitch: this.store.activeDraft.switchAgentId.length > 0,
      effectiveProvider: this.activeSessionProvider(),
    });
  }

  private infoMetricsKey(): string {
    const usage = this.store.activeThread.usage;
    const running = this.store.activeThread.status === 'running' || this.store.activeThread.status === 'awaiting_permission';
    const mcpChanged = (this.store.activeThread.mcpChanged ?? []).join(',');
    return `${this.sessionId}:${usage?.used ?? 0}/${usage?.size ?? 0}/${usage?.autoCompactWindow ?? 0}/${usage?.pending === true}/${running}/${mcpChanged}`;
  }

  private compactNow(): void {
    this.sheetOpen = false;
    this.followToEnd();
    void this.store.sendMessage(this.sessionId, '/compact', 'send');
  }

  private async older(): Promise<void> {
    if (this.hasHiddenOlderRows()) {
      this.cancelSearch();
      this.followReplies = false;
      this.expandRenderedWindow(true);
      return;
    }
    if (this.store.pageLoading || !this.store.isLive(this.sessionId)) return;
    this.cancelSearch();
    const sessionId = this.sessionId;
    const first = this.store.activeThread.entries[0]?.id;
    this.followReplies = false;
    const anchor = this.capturePrependAnchor();
    await this.store.loadOlder(this.sessionId);
    if (this.prependAnchor !== anchor || sessionId !== this.sessionId || first === this.store.activeThread.entries[0]?.id) {
      if (this.prependAnchor === anchor) this.clearPrependAnchor();
      return;
    }
    if (this.prependAnchor === anchor) {
      this.schedulePrependAnchorFallback(anchor);
    }
  }

  private collectThreadMediaItems(): MediaItem[] {
    const out: MediaItem[] = [];
    const entries: ThreadEntry[] = this.store.activeThread.entries;
    const projectPath = this.resolvedFolder();
    const blobs = this.store.sessionBlobsByKey;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const imgs = e.images ?? [];
      const imgBlobs = e.imageBlobs ?? [];
      for (let j = 0; j < imgs.length; j++) {
        // The original it stands for is listed below.
        if (imgBlobs.some((b: ImageBlobRef): boolean => b.thumb === imgs[j])) continue;
        const key = `${this.sessionId}/${e.id}#${j}`;
        out.push({
          sourceKey: mediaCarriedSourceKey(key),
          canonicalKey: canonicalMediaFileKey(key),
          sourceKind: 'carried',
          mediaKind: 'image',
          name: `image-${j + 1}.png`,
          sessionId: this.sessionId,
          dataUrl: imgs[j],
          carriedKey: key,
        });
      }
      for (let j = 0; j < imgBlobs.length; j++) {
        const b = imgBlobs[j];
        out.push({
          sourceKey: mediaBlobSourceKey(this.sessionId, b.hash),
          canonicalKey: canonicalMediaFileKey(`${this.sessionId}:${b.hash}`),
          sourceKind: 'blob',
          mediaKind: 'image',
          name: `image-${j + 1}.png`,
          sessionId: this.sessionId,
          blobHash: b.hash,
          mimeType: b.mimeType,
          dataUrl: blobs[`${this.sessionId}:${b.hash}`],
          thumb: b.thumb,
        });
      }
      if (e.tool !== undefined) {
        const tImgs = e.tool.images ?? [];
        for (let j = 0; j < tImgs.length; j++) {
          const key = `${this.sessionId}/${e.id}#tool-${j}`;
          out.push({
            sourceKey: mediaCarriedSourceKey(key),
            canonicalKey: canonicalMediaFileKey(key),
            sourceKind: 'carried',
            mediaKind: 'image',
            name: `${displayYuyuToolMediaName(e.tool.name, this.strings.language === 'zh-CN', e.tool.category, e.tool.rawInput)}-${j + 1}.png`,
            sessionId: this.sessionId,
            dataUrl: tImgs[j],
            carriedKey: key,
          });
        }
      }
      if ((e.kind === 'assistant' || e.kind === 'user' || e.kind === 'session_message') && e.text && e.text.length > 0) {
        const hostId = this.resolvedHostId();
        const refs = extractMediaReferencesFromMarkdown(e.text, projectPath);
        for (let j = 0; j < refs.length; j++) {
          const ref = refs[j];
          if (ref.mediaKind === 'audio') continue;
          const baseName = mediaDisplayName(ref.path);
          const cached = ref.mediaKind === 'image'
            ? this.store.peekGalleryImage(hostId, projectPath, ref.path, this.sessionId)
            : undefined;
          out.push({
            sourceKey: mediaFileSourceKey(projectPath, ref.path, this.sessionId),
            canonicalKey: canonicalMediaFileKey(ref.path, projectPath),
            sourceKind: 'file',
            mediaKind: ref.mediaKind,
            name: baseName,
            projectPath,
            path: ref.path,
            sessionId: this.sessionId,
            thumb: cached?.dataUrl,
            mimeType: cached?.mimeType,
            width: cached?.width,
            height: cached?.height,
            size: cached?.size,
          });
        }
      }
    }
    return out;
  }

  private openMediaItem(tapped: MediaItem): void {
    const all = this.collectThreadMediaItems();
    const list = buildMediaViewerList(all, tapped, new Set<string>());
    this.mediaViewerItems = list;
    this.mediaViewerInitialKey = tapped.sourceKey;
    this.openSheet('media');
  }

  private openGalleryImage(rawPath: string): void {
    const hostId = this.resolvedHostId();
    const projectPath = this.resolvedFolder();
    const cached = this.store.peekGalleryImage(hostId, projectPath, rawPath, this.sessionId);
    const action = classifyLocalFileLink(rawPath, projectPath);
    if (action !== null && action.kind === 'media') {
      const mKind = action.mediaKind === 'video' ? 'video' : 'image';
      this.openMediaItem({
        sourceKey: mediaFileSourceKey(projectPath, action.path, this.sessionId),
        canonicalKey: canonicalMediaFileKey(action.path, projectPath),
        sourceKind: 'file',
        mediaKind: mKind,
        name: mediaDisplayName(action.path),
        projectPath,
        path: action.path,
        sessionId: this.sessionId,
        thumb: mKind === 'image' ? cached?.dataUrl : undefined,
        mimeType: cached?.mimeType,
        width: cached?.width,
        height: cached?.height,
        size: cached?.size,
      });
      return;
    }
    if (cached !== undefined) {
      this.openMediaItem({
        sourceKey: mediaFileSourceKey(projectPath, rawPath, this.sessionId),
        canonicalKey: canonicalMediaFileKey(rawPath, projectPath),
        sourceKind: 'file',
        mediaKind: 'image',
        name: mediaDisplayName(rawPath),
        projectPath,
        path: rawPath,
        sessionId: this.sessionId,
        thumb: cached.dataUrl,
        mimeType: cached.mimeType,
        width: cached.width,
        height: cached.height,
        size: cached.size,
      });
      return;
    }
    this.openLocalFileLink(rawPath);
  }

  private openLocalFileLink(rawPath: string): void {
    const projectPath = this.resolvedFolder();
    const action = classifyLocalFileLink(rawPath, projectPath);
    if (action === null) return;
    const baseName = mediaDisplayName(action.path);
    if (action.kind === 'media') {
      const mKind = action.mediaKind === 'video' ? 'video' : 'image';
      const cached = mKind === 'image'
        ? this.store.peekGalleryImage(this.resolvedHostId(), projectPath, action.path, this.sessionId)
        : undefined;
      this.openMediaItem({
        sourceKey: mediaFileSourceKey(projectPath, action.path, this.sessionId),
        canonicalKey: canonicalMediaFileKey(action.path, projectPath),
        sourceKind: 'file',
        mediaKind: mKind,
        name: baseName,
        projectPath,
        path: action.path,
        sessionId: this.sessionId,
        thumb: cached?.dataUrl,
        mimeType: cached?.mimeType,
        width: cached?.width,
        height: cached?.height,
        size: cached?.size,
      });
      return;
    }
    if (action.kind === 'audio') {
      this.audioPreviewPath = action.path;
      this.audioPreviewName = baseName;
      this.openSheet('audio');
      return;
    }
    if (action.kind === 'projectFile') {
      this.localPreviewPath = action.path;
      this.localPreviewLine = action.line ?? 0;
      this.openSheet('localFile');
      return;
    }
    this.showToast(this.strings.language === 'zh-CN' ? '无法在项目中预览此路径' : 'Cannot preview this file path');
  }

  private openArtifactViewer(
    art: ArtifactSummary,
    initialPlace: string = '',
    inTrash: boolean = false,
    openLatest: boolean = false,
    resultSessionId: string = '',
  ): void {
    this.viewingResultSessionId = resultSessionId;
    this.viewingArtifact = art;
    this.viewingArtifactPlace = initialPlace;
    this.viewingArtifactInTrash = inTrash;
    this.viewingArtifactOpenLatest = openLatest;
    this.openSheet('artifact');
  }

  private reviseArtifact(target: RevisionTarget, prompt: string): void {
    this.store.prependRevision(target.sessionId, prompt);
    if (this.activeSheetKind === 'artifact') {
      this.sheetOpen = false;
      this.activeSheetKind = 'none';
    }
    if (target.sessionId === this.sessionId && this.store.activeSessionId === this.sessionId) {
      try {
        this.getUIContext().getFocusController().requestFocus('session-reply');
      } catch { /* The composer may still be appearing. */ }
    } else if (target.botId && target.chatId) {
      this.onOpenBotChat(target.hostId, target.botId, target.chatId);
    } else {
      this.onOpenSession(target.sessionId);
    }
  }

  private openArtifactLink(rawUrl: string, hostId: string = this.resolvedHostId()): void {
    if (hostId.length === 0) return;
    this.artifactLink = this.store.openArtifactLink(rawUrl, hostId,
      (art: ArtifactSummary, inTrash: boolean, placePath: string): void => {
        this.openArtifactViewer(art, placePath, inTrash, true);
      });
  }

  private handoffPromptToComposer(prompt: string): void {
    const existing = this.store.activeDraft.text;
    const combined = existing.trim().length > 0 ? `${existing}\n\n${prompt}` : prompt;
    this.store.setDraft(this.sessionId, combined);
    this.sheetOpen = false;
  }

  /** What a Bot handed back, which has a card of its own in a Bot's chat or when there is something to open. */
  private isBotResult(entry: ThreadEntry): boolean {
    const result = entry.fromHandoff;
    const hostId = this.resolvedHostId();
    if (result === undefined || !this.store.hostSupportsPersonalAgent(hostId)) return false;
    return (result.deliverables?.length ?? 0) > 0 ||
      this.store.botJobContext(hostId, this.sessionId).chatBotId.length > 0;
  }

  // A settled card can disappear while the same conversation stays on screen.
  private linkPage(): () => boolean {
    const sessionId = this.sessionId;
    const visit = this.linkVisit;
    return (): boolean => !this.closed && this.linkVisit === visit && this.sessionId === sessionId &&
      this.store.readySession === sessionId && this.store.activeThread.sessionId === sessionId;
  }

  private threadLinkApproval(entry: ThreadEntry): LinkApproval {
    const visible = this.linkPage();
    const entryId = entry.id;
    const requestId = entry.permission?.requestId;
    const url = entry.permission?.elicitation?.url;
    return { store: this.store, sessionId: this.sessionId, visible, check: this.threadAnswerCheck(entry, url),
      current: (): boolean => {
        if (!visible() || !this.hostForeground || this.cardsWait || !url) return false;
        const live = this.store.activeThread.entries.find(e => e.id === entryId)?.permission;
        return live?.requestId === requestId && live?.elicitation?.url === url;
      } };
  }

  /** Recheck the visible request after identity verification, just before either route sends. */
  private threadAnswerCheck(shown: ThreadEntry, url?: string): AnswerCheck {
    const entryId = shown.id;
    const visit = this.linkVisit;
    const hostId = this.resolvedHostId();
    const scope = this.store.overviewResolutionScope(hostId);
    const connection = this.store.hostConnectionGeneration(hostId);
    const locks = securityLock.lockCount;
    const request = JSON.stringify(shown.permission ?? shown.question);
    const sessionId = this.sessionId;
    return (sentTo: string): void => {
      if (!this.closed && this.hostForeground && !this.cardsWait && this.sessionId === sessionId &&
        !securityLock.isLocked && securityLock.lockCount === locks && this.linkVisit === visit &&
        hostId === this.resolvedHostId() && this.store.hostConnectionGeneration(hostId) === connection &&
        this.store.overviewResolutionScope(hostId) === scope && this.store.isHostConnected(hostId) &&
        this.store.readySession === sessionId && this.store.activeThread.sessionId === sessionId) {
        const entry = this.store.activeThread.entries.find((row: ThreadEntry): boolean => row.id === entryId);
        if (request !== JSON.stringify(entry?.permission ?? entry?.question)) {
          throw new AnswerNotShown(overviewStrings(this.strings.language).detailItemChanged);
        }
        if (entry?.permission?.requestId === sentTo && entry.permission.resolvedOptionId === undefined &&
          (url === undefined || entry.permission.elicitation?.url === url)) return;
        if (url === undefined && entry?.question?.requestId === sentTo && !entry.question.submitted) return;
      }
      throw new AnswerNotShown(overviewStrings(this.strings.language).detailItemChanged);
    };
  }

  private isStoreBackedRow(row: ConversationRow): boolean {
    const entry = row.entries[0];
    if (entry === undefined) return false;
    const kind = entry.kind;
    if (kind === 'user') return this.isBotResult(entry);
    if (kind === 'question') return entry.question !== undefined;
    if (kind === 'tool') return entry.workflowSuggestionId !== undefined;
    if (kind === 'unsupported') {
      return decisionEntryOf(entry) !== undefined;
    }
    return kind === 'permission' || kind === 'elicitation' || kind === 'device_access' ||
      kind === 'surface_access' || kind === 'host_request' || kind === 'control_ask' ||
      kind === 'project_mcp' || kind === 'project_hooks' || kind === 'extension_change' || kind === 'mcp_change' ||
      kind === 'settings_change' || kind === 'memory' || kind === 'problem_report' ||
      kind === 'market_publish' || kind === 'genui' ||
      kind === 'remote_delegation' || kind === 'file_access' ||
      kind === 'decision' || kind === 'swarm_receipt' ||
      kind === 'bot_dispatch' || kind === 'bot_handoff' || kind === 'bot_change' ||
      kind === 'bot_receipt' || kind === 'bot_delivery' || kind === 'bot_notice' ||
      kind === 'bot_target_access' || kind === 'bot_ssh_access' || kind === 'bot_channel_reply' ||
      kind === 'bot_work_request' || kind === 'subagent' ||
      kind === 'routine_change' || kind === 'task_delivery' ||
      kind === 'ssh_access' || kind === 'ssh_exec' || kind === 'ssh_alert' ||
      kind === 'artifact' || kind === 'ref';
  }

  /** Who the picks of a step check name, by the agents and the models of the session's computer. */
  private stepPickNames(entry: ThreadEntry | undefined): StepPickName[] | undefined {
    const picks = stepCheckDataOf(entry)?.picks;
    if (picks === undefined || picks.length === 0) return undefined;
    const hostId = this.resolvedHostId();
    return picks.map((pick: StepCheckPickItem): StepPickName => ({
      agent: this.store.agentDisplayName(hostId, pick.agentId),
      model: pick.model !== undefined && pick.model.length > 0
        ? this.store.modelWordsFor(hostId, pick.agentId, pick.model) : undefined,
    }));
  }

  private nonDuplicateCarriedRefs(entry: ThreadEntry | undefined): CarriedContentRef[] {
    if (entry === undefined || entry.carriedRefs === undefined || entry.carriedRefs.length === 0) {
      return EMPTY_CARRIED_REFS;
    }
    const carriedRefs = entry.carriedRefs;
    const carriedRefsLen = carriedRefs.length;
    const hasImages = (entry.images?.length ?? 0) > 0 || (entry.imageBlobs?.length ?? 0) > 0;
    let cache = this.carriedRefsCache;
    if (cache === undefined) {
      cache = new WeakMap<ThreadEntry, CachedCarriedRefs>();
      this.carriedRefsCache = cache;
    }
    const cached = cache.get(entry);
    if (cached !== undefined &&
      cached.carriedRefs === carriedRefs &&
      cached.carriedRefsLen === carriedRefsLen &&
      cached.hasImages === hasImages) {
      return cached.result;
    }
    const out: CarriedContentRef[] = [];
    for (let i = 0; i < carriedRefsLen; i++) {
      const ref = carriedRefs[i];
      if (ref.kind === 'image' && hasImages) continue;
      out.push(ref);
    }
    const result = out.length > 0 ? out : EMPTY_CARRIED_REFS;
    cache.set(entry, { carriedRefs, carriedRefsLen, hasImages, result });
    return result;
  }
  private coversVoiceInput(): boolean {
    return this.sheetOpen || this.jobSheetOpen || this.compareDecision !== null;
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      PanelCover({ covered: this.coversVoiceInput(), current: (): boolean => this.coversVoiceInput() });
      ThemeBackgroundLayer({
        region: 'thread',
        fallbackRegion: 'window',
        isDark: this.isDark,
        reduceMotion: this.store.reduceMotion,
      });
      Column() {
        if (!this.hideHeader && IOS_PARITY_UI === true) {
          YuyuSessionHeader({
            workflow: this.workflowBeside(),
            away: this.store.isHostCutOff(this.resolvedHostId()),
            awayBelow: this.showsAwayBar(),
            onWorkflow: (): void => this.openWorkflowBeside(),
            session: this.store.activeSummary,
            host: this.store.activeHost,
            projectIcon: this.store.activeSummary !== undefined
              ? this.store.projectIconFor(this.store.activeSummary.hostId, this.store.activeSummary.projectPath)
              : undefined,
            projectRepo: this.store.activeSummary !== undefined
              ? this.store.projectIsRepo(this.store.activeSummary.hostId, this.store.activeSummary.projectPath)
              : false,
            palette: this.palette,
            strings: this.strings,
            textSizeIndex: this.store.textSizeIndex,
            isDark: this.isDark,
            showBack: this.showBackButton,
            showPanelButton: this.showPanelButton,
            displayTitle: this.store.activeSummary?.title ?? this.store.activeThread.title ?? '',
            isSubAgent: this.isSubAgentSession(),
            parentTitle: this.parentSessionSummary()?.title ?? '',
            openOn: this.showsAlsoOpenCapsule() ? 1 : this.otherViewers().length + 1,
            waitingElsewhere: this.store.waitingElsewhereCount(this.sessionId),
            panelHasNew: this.panelHasNew(),
            renaming: this.renaming,
            renameDraft: this.renameDraft,
            finding: this.finding,
            findQuery: this.findQuery,
            findIndex: this.findIndex,
            findTotal: this.findMatches.length,
            hasSwarm: this.hasSwarmSession(),
            swarmWorkingCount: this.swarmActivityCounts().workingCount,
            swarmNeedsYouCount: this.swarmActivityCounts().needsYouCount,
            swarmPanelOpen: this.swarmPanelOpen,
            slowNotice: this.store.slowNoticeForHost(this.resolvedHostId(), this.strings.language),
            reduceMotion: this.store.reduceMotion,
            onBack: (): void => this.onBack(),
            onRetry: (): void => this.handleRetrySession(),
            onTitle: (): void => this.toggleBarMenu('session'),
            onTools: (): void => {
              if (this.onOpenWorkbench !== undefined) {
                this.onOpenWorkbench();
              } else {
                this.toggleBarMenu('panel');
              }
            },
            onOpenLastPanel: (): void => this.openLastPanel(),
            onOpenSwarm: (): void => this.openSwarmPanel(),
            onViewers: (): void => this.toggleBarMenu('viewers'),
            onRenameChange: (val: string): void => { this.renameDraft = val; },
            onFinishRename: (): void => this.finishRename(),
            onFindQueryChange: (val: string): void => this.onFindQueryChange(val),
            onFindStep: (delta: number): void => this.stepFind(delta),
            onCloseFind: (): void => this.closeFinding(),
            onBarHeightChange: (h: number): void => { this.headerBarHeight = h; },
          });
        } else if (!this.hideHeader) {
          SessionHeader({
            workflow: this.workflowBeside(),
            away: this.store.isHostCutOff(this.resolvedHostId()),
            awayBelow: this.showsAwayBar(),
            onWorkflow: (): void => this.openWorkflowBeside(),
            session: this.store.activeSummary,
            host: this.store.activeHost,
            projectIcon: this.store.activeSummary !== undefined
              ? this.store.projectIconFor(this.store.activeSummary.hostId, this.store.activeSummary.projectPath)
              : undefined,
            projectRepo: this.store.activeSummary !== undefined
              ? this.store.projectIsRepo(this.store.activeSummary.hostId, this.store.activeSummary.projectPath)
              : false,
            palette: this.palette,
            strings: this.strings,
            textSizeIndex: this.store.textSizeIndex,
            isDark: this.isDark,
            showBack: this.showBackButton,
            showPanelButton: this.showPanelButton,
            displayTitle: this.store.activeSummary?.title ?? this.store.activeThread.title ?? '',
            isSubAgent: this.isSubAgentSession(),
            parentTitle: this.parentSessionSummary()?.title ?? '',
            openOn: this.otherViewers().length + 1,
            hideViewersInSubtitle: this.showsAlsoOpenCapsule(),
            waitingElsewhere: this.store.waitingElsewhereCount(this.sessionId),
            panelHasNew: this.panelHasNew(),
            renaming: this.renaming,
            renameDraft: this.renameDraft,
            finding: this.finding,
            findQuery: this.findQuery,
            findIndex: this.findIndex,
            findTotal: this.findMatches.length,
            hasSwarm: this.hasSwarmSession(),
            swarmWorkingCount: this.swarmActivityCounts().workingCount,
            swarmNeedsYouCount: this.swarmActivityCounts().needsYouCount,
            swarmPanelOpen: this.swarmPanelOpen,
            slowNotice: this.store.slowNoticeForHost(this.resolvedHostId(), this.strings.language),
            reduceMotion: this.store.reduceMotion,
            onBack: (): void => this.onBack(),
            onRetry: (): void => this.handleRetrySession(),
            onToggleSessionMenu: (): void => this.toggleBarMenu('session'),
            onTogglePanelMenu: (): void => {
              if (this.onOpenWorkbench !== undefined) {
                this.onOpenWorkbench();
              } else {
                this.toggleBarMenu('panel');
              }
            },
            onOpenLastPanel: (): void => this.openLastPanel(),
            onOpenSwarm: (): void => this.openSwarmPanel(),
            onToggleViewersMenu: (): void => this.toggleBarMenu('viewers'),
            onRenameChange: (val: string): void => { this.renameDraft = val; },
            onFinishRename: (): void => this.finishRename(),
            onFindQueryChange: (val: string): void => this.onFindQueryChange(val),
            onFindStep: (delta: number): void => this.stepFind(delta),
            onCloseFind: (): void => this.closeFinding(),
            onBarHeightChange: (h: number): void => { this.headerBarHeight = h; },
          });
        } else if (this.finding) {
          Column() {
            SessionFindBar({
              findQuery: this.findQuery,
              findIndex: this.findIndex,
              findTotal: this.findMatches.length,
              palette: this.palette,
              strings: this.strings,
              textSizeIndex: this.store.textSizeIndex,
              isDark: this.isDark,
              onFindQueryChange: (val: string): void => this.onFindQueryChange(val),
              onFindStep: (delta: number): void => this.stepFind(delta),
              onCloseFind: (): void => this.closeFinding(),
            });
          }
          .width('100%')
          .padding({ top: 4 });
        }
        if (!this.hideHeader && (this.showsBotWorkHeaderPill() || this.showsAlsoOpenCapsule())) {
          Row({ space: 8 }) {
            if (this.showsBotWorkHeaderPill()) {
              BotWorkHeaderPill({
                botName: this.activeBotName(),
                canTap: this.canOpenActiveBot(),
                palette: this.palette,
                lang: this.strings.language,
                textSizeIndex: this.store.textSizeIndex,
                isDark: this.isDark,
                onTap: (): void => this.openBotWorkFallbackChat(),
              });
            } else if (this.showsAlsoOpenCapsule()) {
              AlsoOpenOnCapsule({
                viewers: this.otherViewers(),
                palette: this.palette,
                lang: this.strings.language,
                textSizeIndex: this.store.textSizeIndex,
                isDark: this.isDark,
                onTap: (): void => this.toggleBarMenu('viewers'),
              });
            }
          }
          .width('100%')
          .justifyContent(FlexAlign.Center)
          .padding({ top: 4, bottom: 2 });
        }
        if (this.store.activeSummary?.routine !== undefined) {
          Column() {
            RoutineRunBanner({
              routineRef: this.store.activeSummary.routine,
              routineName: this.store.routineFor(this.resolvedHostId(), this.store.activeSummary.routine.routineId)?.name ?? '',
              palette: this.palette,
              lang: this.strings.language,
              isDark: this.isDark,
              onOpenRoutine: this.onOpenRoutine !== undefined
                ? (): void => {
                  const ref = this.store.activeSummary?.routine;
                  if (ref !== undefined && this.onOpenRoutine !== undefined) {
                    this.onOpenRoutine(this.resolvedHostId(), ref.routineId);
                  }
                }
                : undefined,
            });
          }
          .width('100%')
          .padding({ left: 12, right: 12, top: 6, bottom: 4 });
        }
        if (this.store.threadError === this.sessionId) {
          Row({ space: 8 }) {
            Text(!this.store.sessionSyncPending ? this.strings.chatFailed :
              (this.strings.language === 'zh-CN' ? '同步失败。当前会话内容可能不是最新的。' :
                'Sync failed. This conversation may be out of date.'))
              .fontColor(this.palette.danger).layoutWeight(1);
            Button() {
              Row({ space: 5 }) {
                if (this.isPageActionSpinning('retrySession')) {
                  TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                }
                Text(this.strings.retry)
                  .fontColor(this.palette.control)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium);
              }
            }
            .constraintSize({ minHeight: 36 })
            .padding({ left: 10, right: 10, top: 6, bottom: 6 })
            .responseRegion(minTouchRegion(36))
            .backgroundColor(Color.Transparent)
            .enabled(!this.isPageActionPending('retrySession'))
            .onClick((): void => this.handleRetrySession());
          }.padding(12).width('100%');
        }
        Stack({ alignContent: Alignment.Top }) {
          Scroll(this.scroller) {
            Column({ space: 16 }) {
              if (this.store.activeThread.older !== undefined || this.hasHiddenOlderRows()) {
                Button(this.store.pageLoading ? sessionStrings(this.strings.language).loading : sessionStrings(this.strings.language).history)
                  .fontColor(this.palette.control).fontSize(scaledFont(13, this.store.textSizeIndex))
                  .backgroundColor(Color.Transparent).constraintSize({ minHeight: 36 }).padding({ left: 10, right: 10, top: 6, bottom: 6 }).responseRegion(minTouchRegion(36)).enabled(!this.store.pageLoading)
                  .onClick((): void => { void this.older(); });
              }
              if (this.store.readySession !== this.sessionId &&
                this.store.activeThread.entries.length === 0 && this.store.threadError === null) {
                TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20, reduceMotion: this.store.reduceMotion });
              }
              ForEach(this.visibleConversationRows(), (row: ConversationRow) => {
                if (row.work) {
                  WorkLine({
                    store: this.store,
                    keyId: row.id, entries: row.entries, times: this.store.toolTimes,
                    anchorId: `transcript:${encodeURIComponent(this.sessionId)}:${encodeURIComponent(row.id)}`,
                    expandedKeys: this.expandedKeys,
                    online: this.store.readySession === this.sessionId &&
                      this.store.activeHost?.connection !== 'offline',
                    paletteBox: this.syncedPaletteBox(),
                    paletteVersion: this.paletteVersion,
                    language: this.strings.language,
                    textSizeIndex: this.store.textSizeIndex,
                    hostId: this.resolvedHostId(),
                    folder: this.resolvedFolder(),
                    sessionId: this.sessionId,
                    blobsRevision: this.store.sessionBlobsRevision,
                    onToggle: (id: string): void => this.toggle(id),
                    onUndoMemory: (entryId: string): Promise<void> => this.store.undoMemory(this.sessionId, entryId),
                    onOpenBotMemory: (): void => this.onOpenBotMemory(),
                    onEnsureBlob: (hash: string): void => this.store.ensureSessionBlob(this.sessionId, hash),
                    onHydrateEntry: (entryId: string): void => {
                      void this.store.hydrateToolEntry(this.sessionId, entryId);
                    },
                    onOpenMedia: (item: MediaItem): void => this.openMediaItem(item),
                    onOpenArtifactLink: (rawUrl: string): void => { void this.openArtifactLink(rawUrl); },
                  });
                } else if (this.isStoreBackedRow(row)) {
                  StoreThreadEntryView({
                    store: this.store,
                    sessionId: this.sessionId,
                    hostId: this.resolvedHostId(),
                    hostName: this.resolvedHostName(),
                    agentId: this.resolvedAgentId(),
                    agentName: this.resolvedAgentName(),
                    folder: this.resolvedFolder(),
                    running: this.store.activeThread.status === 'running' || this.store.activeThread.status === 'awaiting_permission',
                    answersInDock: this.shouldShowRequestDock(),
                    answersWait: this.cardsWait,
                    row,
                    paletteBox: this.syncedPaletteBox(),
                    paletteVersion: this.paletteVersion,
                    stringsBox: this.syncedStringsBox(),
                    language: this.strings.language,
                    textSizeIndex: this.store.textSizeIndex,
                    anchorId: `transcript:${encodeURIComponent(this.sessionId)}:${encodeURIComponent(row.id)}`,
                    online: this.store.readySession === this.sessionId &&
                      this.store.activeHost?.connection !== 'offline',
                    isDark: this.isDark,
                    highlightedEntryId: this.flashEntryId,
                    onResolvePermission: async (requestId: string, optionId: string, note?: string): Promise<void> => {
                      await this.store.resolvePermission(this.sessionId, requestId, optionId, note,
                        this.threadAnswerCheck(row.entries[0]));
                    },
                    linkVisible: this.linkPage(),
                    linkApproval: (): LinkApproval => this.threadLinkApproval(row.entries[0]),
                    onSubmitQuestion: async (requestId: string, answers: QuestionAnswer[]): Promise<void> => {
                      await this.store.submitQuestion(this.sessionId, requestId, answers,
                        this.threadAnswerCheck(row.entries[0]));
                    },
                    onOpenSession: (fullSessionId: string): void => this.onOpenSession(fullSessionId),
                    onOpenBot: (hostId: string, botId: string): void => this.onOpenBot(hostId, botId),
                    onOpenBotTasks: (hostId: string, botId: string): void => this.onOpenBotTasks(hostId, botId),
                    onOpenNewBot: (hostId: string, prefill: NewBotPrefill): void => this.onOpenNewBot(hostId, prefill),
                    onOpenRoutine: this.onOpenRoutine,
                    onContinueWorkflow: (): void => this.continueWorkflow(),
                    onAskStop: (taskId: string): void => { this.stopHostId = this.resolvedHostId(); this.stopTaskId = taskId; },
                    onOpenTask: (hostId: string, taskId: string): void => this.openWorkflow(hostId, taskId),
                    onOpenTaskDocument: this.onOpenTaskDocument,
                    onOpenArtifact: (art: ArtifactSummary, resultSessionId?: string): void =>
                      this.openArtifactViewer(art, '', false, false, resultSessionId ?? ''),
                    onOpenBotChat: (hId: string, bId: string, chatId: string): void =>
                      this.onOpenBotChat(hId, bId, chatId),
                    onAskToRevise: (target: RevisionTarget, prompt: string): void => this.reviseArtifact(target, prompt),
                    onShowEntry: (entryId: string): void => this.revealEntry(entryId),
                    onOpenJobSheet: (request: BotJobSheetRequest): void => this.openJobSheet(request),
                    onOpenArtifactLink: (rawUrl: string, hostId?: string): void => this.openArtifactLink(rawUrl, hostId),
                    onOpenMedia: (item: MediaItem): void => this.openMediaItem(item),
                    onOpenMcpServer: this.onOpenMcpServer,
                    onOpenDecisionCompare: (decEntry: DecisionEntry, selectedOptionId: string): void => {
                      this.compareDecision = decEntry;
                      this.compareInitialOptionId = selectedOptionId;
                    },
                    onFieldFocus: (fieldId: string): void => this.onThreadFieldFocus(fieldId),
                    onFieldBlur: (fieldId: string): void => this.onThreadFieldBlur(fieldId),
                  });
                } else {
                  if (row.entries[0]?.kind === 'turn_end') {
                    EmptyReplyNotice({
                      store: this.store,
                      sessionId: this.sessionId,
                      endId: row.entries[0].id,
                      palette: this.palette,
                      strings: this.strings,
                    });
                  }
                  ThreadEntryView({
                    row,
                    paletteBox: this.syncedPaletteBox(),
                    paletteVersion: this.paletteVersion,
                    stringsBox: this.syncedStringsBox(),
                    language: this.strings.language,
                    textSizeIndex: this.store.textSizeIndex,
                    isDark: this.isDark,
                    sessionId: this.sessionId,
                    hostId: this.resolvedHostId(),
                    hostName: this.resolvedHostName(),
                    agentName: this.resolvedAgentName(),
                    online: this.store.readySession === this.sessionId &&
                      this.store.activeHost?.connection !== 'offline',
                    canFork: this.canForkSession(),
                    pickNames: this.stepPickNames(row.entries[0]),
                    readBlobUrl: this.readBlobUrl,
                    blobsRevision: this.store.sessionBlobsRevision,
                    noticeActions: row.entries[0]?.kind === 'notice'
                      ? this.noticeActionsFor(row.entries[0].id)
                      : undefined,
                    noticeActionBusy: this.noticeActionBusy,
                    noticeCanSwitchAgent: row.entries[0]?.kind === 'notice'
                      ? this.switchAgentChoices().targets.length > 0
                      : false,
                    noticeBackupName: row.entries[0]?.kind === 'notice'
                      ? (this.switchAgentChoices().backup?.name ?? '')
                      : '',
                    hostMetaBox: this.needsAgentMetadata(row.entries[0])
                      ? this.syncHostMetaBox(false)
                      : undefined,
                    hostMetaVersion: this.needsAgentMetadata(row.entries[0])
                      ? this.hostMetaVersion
                      : 0,
                    agentOptions: this.needsAgentMetadata(row.entries[0])
                      ? (this.store.agentOptionsByHost[this.resolvedHostId()] ?? EMPTY_AGENT_OPTIONS)
                      : EMPTY_AGENT_OPTIONS,
                    providers: this.needsAgentMetadata(row.entries[0])
                      ? this.providersOrEmpty(this.resolvedHostId())
                      : EMPTY_PROVIDERS,
                    hostAgents: this.needsAgentMetadata(row.entries[0])
                      ? (this.store.hostAgentsByHost[this.resolvedHostId()] ?? EMPTY_HOST_AGENTS)
                      : EMPTY_HOST_AGENTS,
                    onRetryNotice: (failure?: RetryTarget): void => { void this.handleRetryNotice(failure); },
                    onResumeNotice: (): void => { void this.handleResumeNotice(); },
                    onSwitchAgentNotice: (failure?: RetryTarget): void => this.openSwitchAgentPicker('notice_card', failure),
                    onRetryNoticeWithBackup: (failure?: RetryTarget): void => { void this.handleRetryWithBackup(undefined, failure); },
                    onViewUsageNotice: (): void => this.onOpenUsage(this.resolvedHostId()),
                    onOpenMcpServer: this.onOpenMcpServer,
                    onEnsureBlob: (hash: string): void => this.store.ensureSessionBlob(this.sessionId, hash),
                    canEdit: row.entries[0]?.kind === 'user' && this.editableEntryIdSet().has(row.entries[0].id),
                    takeoverAgentName: row.entries[0]?.takeover !== undefined
                      ? this.store.agentNameForHost(this.resolvedHostId(), row.entries[0].takeover.agentId)
                      : '',
                    onEditFromHere: (entryId: string): void => this.startEditFromHere(entryId),
                    onForkFromEntry: (entryId: string): void => this.openForkFlow(entryId),
                    onOpenSession: (fullSessionId: string): void => this.onOpenSession(fullSessionId),
                    onOpenLocalLink: (rawPath: string): void => this.openLocalFileLink(rawPath),
                    onOpenArtifactLink: (rawUrl: string): void => { void this.openArtifactLink(rawUrl); },
                    onOpenGalleryImage: (rawPath: string): void => this.openGalleryImage(rawPath),
                    galleryLoader: row.markdown?.some((block: MarkdownBlock): boolean => block.kind === 'card_gallery')
                      ? this.store.galleryLoaderFor(this.resolvedHostId(), this.resolvedFolder(), this.sessionId)
                      : undefined,
                    threadRefs: this.threadRefs,
                    onOpenMedia: (item: MediaItem): void => this.openMediaItem(item),
                    anchorId: `transcript:${encodeURIComponent(this.sessionId)}:${encodeURIComponent(row.id)}`,
                    searchTarget: this.searchRowId === row.id,
                    searchHit: this.searchHit?.rowId === row.id ? this.searchHit : null,
                    onSearchText: (controller: TextController): void => {
                      if (this.searchHit?.rowId === row.id) this.searchText = controller;
                    },
                  });
                  if ((row.entries[0]?.kind === 'user' || row.entries[0]?.kind === 'assistant') &&
                    row.id === row.entries[0].id &&
                    this.nonDuplicateCarriedRefs(row.entries[0]).length > 0) {
                    Column() {
                      ThreadCarriedRefsView({
                        store: this.store,
                        hostId: this.resolvedHostId(),
                        sessionId: this.sessionId,
                        projectPath: this.resolvedFolder(),
                        refs: this.nonDuplicateCarriedRefs(row.entries[0]),
                        palette: this.palette,
                        language: this.strings.language,
                        textSizeIndex: this.store.textSizeIndex,
                        onOpenMedia: (item: MediaItem): void => this.openMediaItem(item),
                      });
                    }
                    .width('100%')
                    .padding({ left: row.entries[0].kind === 'user' ? 59 : 0 })
                    .alignItems(row.entries[0].kind === 'user' ? HorizontalAlign.End : HorizontalAlign.Start);
                  }
                }
              }, (row: ConversationRow): string => `${this.sessionId}:${row.id}:${row.revision}`);
              if (this.store.activeThread.status === 'running' || this.store.activeThread.status === 'awaiting_permission') {
                RunStatusLine({
                  status: this.store.activeThread.status, entries: this.store.activeThread.entries,
                  startedAt: this.turnStartedAt(), tokens: this.store.activeThread.tokensUsed ?? 0,
                  palette: this.palette, language: this.strings.language, textSizeIndex: this.store.textSizeIndex,
                  reduceMotion: this.store.reduceMotion,
                });
              }
              if (!this.hideComposer && !this.isBotWorkSession() && !this.isSubAgentSession() &&
                this.store.activeSummary?.id === this.sessionId && this.store.activeSummary.archivedAt === undefined &&
                (this.store.activeSummary.worktree?.state === 'creating' || this.store.activeSummary.worktree?.state === 'setup' ||
                  this.store.activeSummary.worktree?.state === 'setup-failed')) {
                WorktreeSetupCard({
                  store: this.store, sessionId: this.sessionId, palette: this.palette,
                  lang: this.strings.language, textSizeIndex: this.store.textSizeIndex,
                });
              }
              if (this.swarmThreadMemberApprovals().length > 0) {
                SwarmThreadApprovalRows({
                  approvals: this.swarmThreadMemberApprovals(),
                  palette: this.palette,
                  language: this.strings.language,
                  textSizeIndex: this.store.textSizeIndex,
                  onOpenApproval: (approval: SwarmPendingApproval): void => this.openSwarmApproval(approval),
                });
              }
              if (this.botWorkFailureState()?.kind === 'startup' && this.store.activeThread.status === 'failed') {
                NoticeCard({
                  entry: this.botWorkStartupNoticeEntry(),
                  actions: this.botWorkStartupNoticeActions(),
                  actionBusy: this.noticeActionBusy,
                  canSwitchAgent: this.switchAgentChoices().targets.length > 0,
                  backupName: this.switchAgentChoices().backup?.name ?? '',
                  palette: this.palette,
                  lang: this.strings.language,
                  textSizeIndex: this.store.textSizeIndex,
                  onRetry: (): void => { void this.handleRetryNotice(); },
                  onSwitchAgent: (): void => this.openSwitchAgentPicker('startup_card'),
                  onRetryWithBackup: (): void => { void this.handleRetryWithBackup(); },
                });
              } else if ((this.store.activeThread.status ?? this.store.activeSummary?.status) === 'failed' &&
                this.sessionStartFailure().kind === 'failed') {
                NoticeCard({
                  entry: this.sessionStartFailureEntry(this.sessionStartFailure()),
                  actions: this.sessionStartFailureActions(this.sessionStartFailure()),
                  actionBusy: this.noticeActionBusy,
                  detailText: sessionStartFailureDetail(this.sessionStartFailure()),
                  showStartOver: sessionStartFailureShowStartOver(this.sessionStartFailure()),
                  startOverBusy: this.startOverBusy,
                  palette: this.palette,
                  lang: this.strings.language,
                  textSizeIndex: this.store.textSizeIndex,
                  onRetry: (): void => { void this.handleRetryNotice(); },
                  onStartOver: (): void => { void this.handleStartOverNotice(); },
                });
              } else if (this.store.activeThread.error && this.store.activeThread.status !== 'auth_required') {
                Text(this.store.activeThread.error).fontColor(this.palette.danger).fontSize(scaledFont(14, this.store.textSizeIndex))
                  .width('100%');
              }
            }.width('100%').alignItems(HorizontalAlign.Start)
              .padding({
                left: THREAD_HORIZONTAL_INSET_VP,
                right: THREAD_HORIZONTAL_INSET_VP,
                top: planStripVisible(this.store.activeThread.plan ?? [], this.isPlanRunning()) ? 52 : 16,
                bottom: 18,
              })
              .onAreaChange((old: Area, next: Area): void => this.contentLaidOut(old, next));
          }.id(`transcript:${encodeURIComponent(this.sessionId)}`).width('100%').height('100%').align(Alignment.Top).scrollBar(BarState.Off)
            .onAreaChange((_old: Area, next: Area): void => {
              setTargetSightViewportHeight(Number(next.height), this.sightViewportOwner);
              this.onViewportAreaChanged(Number(next.height));
              this.listLaidOut();
            })
            .onTouch((event: TouchEvent): void => this.onTranscriptTouch(event))
            .onWillScroll((_x: number, y: number, state: ScrollState, source: ScrollSource): void | OffsetResult =>
              this.willScroll(y, state, source))
            .onDidScroll((_x: number, y: number, state: ScrollState): void => this.didScroll(y, state))
            .onScrollStop((): void => this.onScrollStopped());
          Column().width('100%').height(18)
            .linearGradient({ angle: 180, colors: [[this.palette.app, 0], ['#00' + this.palette.app.substring(1), 1]] })
            .hitTestBehavior(HitTestMode.None);

          // Floating centered Liquid Glass PlanStrip capsule overlaid at top of transcript
          PlanStrip({
            steps: this.store.activeThread.plan ?? [],
            palette: this.palette,
            isDark: this.isDark,
            textSizeIndex: this.store.textSizeIndex,
            running: this.isPlanRunning(),
            label: sessionStrings(this.strings.language).plan,
          });

          // Trailing-edge outline scrubber for long threads (`sessions.outline`)
          if (this.outlineEntries.length >= 4) {
            Column() {
              OutlineScrubber({
                entries: this.outlineEntries,
                palette: this.palette,
                language: this.strings.language,
                textSizeIndex: this.store.textSizeIndex,
                isDark: this.isDark,
                onJump: (entryId: string): void => this.jumpToOutlineEntry(entryId),
              });
            }
            .width('100%')
            .height('100%')
            .alignItems(HorizontalAlign.End)
            .justifyContent(FlexAlign.Center)
            .hitTestBehavior(HitTestMode.Transparent);
          }

          if (!this.followReplies && !(this.focusedFieldId.length > 0 && this.keyboardUp)) {
            Column() {
              Blank();
              Stack({ alignContent: Alignment.TopEnd }) {
                Button() {
                  YuyuIcon({ icon: 'chevron-down', iconSize: 20, tint: this.palette.ink });
                }
                .width(36)
                .height(36)
                .type(ButtonType.Circle)
                .backgroundColor(this.palette.subtle)
                .border({ width: 0.5, color: this.palette.line })
                .accessibilityText(sessionStrings(this.strings.language).bottom)
                .onClick((): void => {
                  this.followToEnd();
                });
                if (this.hasNewBelow || this.pendingDockRequests().length > 0) {
                  Circle()
                    .width(9)
                    .height(9)
                    .fill(this.pendingDockRequests().length > 0 ? this.palette.attDot : this.palette.control)
                    .border({ width: 1.5, color: this.palette.app })
                    .offset({ x: 1, y: -1 });
                }
              }
              .margin({ bottom: 7 });
            }.height('100%').hitTestBehavior(HitTestMode.Transparent);
          }
        }.width('100%').constraintSize({ maxWidth: this.contentMaxWidth }).layoutWeight(1);
        Column() {
        if (this.isComputerUseLive()) {
          Column() {
            ComputerUseLiveBanner({
              palette: this.palette,
              lang: this.strings.language,
              textSizeIndex: this.store.textSizeIndex,
              isDark: this.isDark,
              onOpen: (): void => this.openComputerPanel(),
            });
          }
          .width('100%')
          .padding({ left: 12, right: 12, top: 4, bottom: 4 });
        }
        if (this.store.hostOnline(this.resolvedHostId()) && this.store.appIssues[this.resolvedHostId()]) {
          Text(hostAppIssueText(this.strings.language, this.store.appIssues[this.resolvedHostId()]))
            .fontColor(this.palette.warning).fontSize(scaledFont(13, this.store.textSizeIndex))
            .padding({ left: 16, right: 16, top: 6, bottom: 2 }).width('100%');
        }
        if (this.store.sessionIssue.length > 0) {
          Text(this.store.sessionIssue === 'draft' ? sessionStrings(this.strings.language).draftFailed :
            this.store.sessionIssue === 'delivery' ? sessionStrings(this.strings.language).deliveryUnknown :
            this.store.sessionIssue.startsWith('deny') ? denyBlockedText(this.strings.language, this.store.sessionIssue) :
            this.store.sessionIssue === 'unanswered'
              ? connectionDroppedUnansweredText(
                this.strings.language,
                this.store.activeSummary?.hostName || this.store.activeHost?.name || '',
              )
              : this.store.sessionIssue === 'unsure' ? this.unsureWords() :
              this.store.sessionIssue === 'send' ? this.strings.sendFailed : sessionStrings(this.strings.language).actionFailed)
            .fontColor(this.store.sessionIssue === 'unsure' ? this.palette.warning : this.palette.danger).fontSize(scaledFont(13, this.store.textSizeIndex))
            .padding({ left: 16, right: 16, top: 6, bottom: 2 }).width('100%');
        }
        // In the column, so it stands above whatever the bar is: the composer or a question card of any height.
        // Not while typing: the keyboard leaves little room, and a note in a question card has to stay in sight.
        if (this.botWork !== undefined && !this.keyboardUp) {
          Column() {
            BotLiveWorkStrip({
              request: this.botWork!,
              palette: this.palette,
              lang: this.strings.language,
              textSizeIndex: this.store.textSizeIndex,
              reduceMotion: this.store.reduceMotion,
              activeCount: this.botWorkCount,
              onTap: (): void => this.onOpenBotWork(),
            });
          }
          .width('100%')
          .padding({ left: 12, right: 12, top: 4, bottom: 6 });
        }
        if (!this.hideComposer && this.isSubAgentSession()) {
          SubagentBar({
            store: this.store,
            sessionId: this.sessionId,
            session: this.store.activeSummary,
            thread: this.store.activeThread,
            online: this.store.isLive(this.sessionId),
            clockOffset: this.store.onPhoneClock(this.sessionId.split('/')[0], 0),
            palette: this.palette,
            strings: this.strings,
            textSizeIndex: this.store.textSizeIndex,
            isDark: this.isDark,
            swarmMember: this.activeSwarmMember(),
            onStop: (): Promise<boolean> => this.store.sessionAction(this.sessionId, 'cancel'),
            onOpenInfo: (): void => this.openSheet('info'),
          });
        } else if (this.store.activeSummary !== undefined && this.store.activeSummary.archivedAt !== undefined) {
          ReadOnlyBar({
            message: returnCopy(this.strings.language).archivedOnly,
            action: returnCopy(this.strings.language).restore,
            busy: this.isPageActionSpinning('restoreArchived'),
            usable: this.store.isHostConnected(this.store.activeSummary.hostId) &&
              !this.isPageActionPending('restoreArchived'),
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
            isDark: this.isDark,
            reduceMotion: this.store.reduceMotion,
            onTap: (): void => this.handleRestoreArchived(),
          });
        } else if (!this.hideComposer && this.worktreeGoneState().showBar) {
          WorktreeGoneBar({
            canRetryInNewWorktree: this.worktreeGoneState().canRetryInNewWorktree,
            canArchive: this.worktreeGoneState().canArchive,
            online: this.store.isHostConnected(this.resolvedHostId()),
            palette: this.palette,
            lang: this.strings.language,
            textSizeIndex: this.store.textSizeIndex,
            isDark: this.isDark,
            onArchive: (): void => {
              void this.store.archiveSession(this.sessionId);
              this.onBack();
            },
          });
        } else if (this.store.activeSummary && this.store.activeThread.status === 'auth_required') {
          Column({ space: 8 }) {
            Text(sessionStrings(this.strings.language).signInTitle.replace('{agent}', this.store.activeSummary.agentName))
              .fontSize(scaledFont(16, this.store.textSizeIndex)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
            Text(sessionStrings(this.strings.language).signInHistory)
              .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink3);
            if (this.canUseCodexDeviceSignIn()) {
              Button(codexSignInText(this.strings.language).buttonLabel)
                .height(38)
                .padding({ left: 16, right: 16 })
                .borderRadius(12)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(600)
                .fontColor(this.store.isHostConnected(this.resolvedHostId()) ? this.palette.onFill : this.palette.ink3)
                .backgroundColor(this.store.isHostConnected(this.resolvedHostId()) ? this.palette.control : this.palette.subtle)
                .enabled(this.store.isHostConnected(this.resolvedHostId()))
                .onClick((): void => { this.openSheet('codexSignIn'); });
            } else {
              Text(sessionStrings(this.strings.language).signInOnHost.replace('{host}', this.store.activeSummary.hostName)
                .replace('{agent}', this.store.activeSummary.agentName))
                .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink);
            }
            if (this.botWorkFailureState()?.kind === 'startup' && this.switchAgentChoices().targets.length > 0) {
              Flex({ wrap: FlexWrap.Wrap }) {
                Button({ type: ButtonType.Normal }) {
                  Row({ space: 5 }) {
                    YuyuIcon({ icon: 'swap', iconSize: 13, tint: this.palette.ink });
                    Text(noticeSwitchAgentText(this.strings.language))
                      .fontSize(scaledFont(13, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink);
                  }
                }
                .constraintSize({ minHeight: 38 })
                .padding({ left: 11, right: 11, top: 7, bottom: 7 })
                .responseRegion(minTouchRegion(38))
                .margin({ right: 8, top: 5, bottom: 5 })
                .borderRadius(10)
                .backgroundColor(this.palette.subtle)
                .enabled(!this.noticeActionBusy)
                .onClick((): void => this.openSwitchAgentPicker('startup_card'));

                if (this.activeBackupName().length > 0) {
                  Button({ type: ButtonType.Normal }) {
                    Row({ space: 5 }) {
                      YuyuIcon({ icon: 'refresh', iconSize: 13, tint: this.palette.primaryInk });
                      Text(noticeRetryWithBackupText(this.strings.language, this.activeBackupName()))
                        .fontSize(scaledFont(13, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.primaryInk);
                    }
                  }
                  .constraintSize({ minHeight: 38 })
                  .padding({ left: 11, right: 11, top: 7, bottom: 7 })
                  .responseRegion(minTouchRegion(38))
                  .margin({ top: 5, bottom: 5 })
                  .borderRadius(10)
                  .backgroundColor(this.palette.primaryBg)
                  .enabled(!this.noticeActionBusy)
                  .onClick((): void => { void this.handleRetryWithBackup(); });
                }
              }
              .width('100%');
            }
          }.width('100%').alignItems(HorizontalAlign.Start)
            .padding({ left: 16, right: 16, top: 16, bottom: 16 + this.bottomInset })
            .backgroundColor(this.palette.card);
        } else if (this.showsAwayBar()) {
          Column() {
            this.BoardButton();
            this.StepHoldBar();
            ReadOnlyBar({
              message: returnCopy(this.strings.language).offlineOnly,
              action: this.isReconnecting()
                ? returnCopy(this.strings.language).connecting : returnCopy(this.strings.language).reconnect,
              busy: this.isReconnecting(),
              palette: this.palette,
              textSizeIndex: this.store.textSizeIndex,
              isDark: this.isDark,
              reduceMotion: this.store.reduceMotion,
              onTap: (): void => { void this.store.tryHostAgain(this.resolvedHostId()); },
            });
          }
          .width('100%');
        } else if (this.store.activeThread.heldOutside) {
          Text(sessionStrings(this.strings.language).terminalHeld)
            .width('100%').padding({ left: 16, right: 16, top: 16, bottom: 16 + this.bottomInset }).fontColor(this.palette.ink3).fontSize(scaledFont(14, this.store.textSizeIndex));
        } else if (this.shouldShowRequestDock()) {
          Column() {
            this.BoardButton();
            RequestDock({
              store: this.store,
              linkVisible: this.linkPage(),
              sessionId: this.sessionId,
              hostId: this.resolvedHostId(),
              hostName: this.resolvedHostName(),
              agentName: this.resolvedAgentName(),
              folder: this.resolvedFolder(),
              requests: this.pendingDockRequests(),
              online: this.store.isLive(this.sessionId),
              palette: this.palette,
              lang: this.strings.language,
              textSizeIndex: this.store.textSizeIndex,
              isDark: this.isDark,
              hideReplyInstead: this.isBotWorkSession(),
              inBotWorkSession: this.isBotWorkSession(),
              arrival: this.dockPlace.entry,
              onReplyInstead: (): void => {
                this.linkVisit++;
                this.suppressedDockSignature = this.dockSignature();
                this.syncDockPlace();
              },
              onAnswered: (): void => { this.suppressedDockSignature = ''; this.syncDockPlace(); },
              onOpenArtifactLink: (rawUrl: string): void => { void this.openArtifactLink(rawUrl); },
              onOpenRequest: (entryId: string): void => this.jumpToOutlineEntry(entryId),
              onOpenDecisionCompare: (decEntry: DecisionEntry, selectedOptionId: string): void => {
                this.compareDecision = decEntry;
                this.compareInitialOptionId = selectedOptionId;
              },
            });
          }
          .width('100%')
          .padding({ left: 10, right: 10, top: 4, bottom: 10 + this.bottomInset });
        } else if (this.isBotWorkSession()) {
          Column({ space: 0 }) {
            this.BoardButton();
            if (this.hasBotWorkRestrictedPending()) {
              Column() {
                Row({ space: 9 }) {
                  Text(botV2Strings(this.strings.language).botWorkRestrictedBanner)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.att)
                    .layoutWeight(1)
                    .maxLines(2);
                  if (this.canOpenActiveBot()) {
                    Button(botV2Strings(this.strings.language).answerInBotChat, { type: ButtonType.Normal })
                      .constraintSize({ minHeight: 36 })
                      .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                      .responseRegion(minTouchRegion(36))
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.primaryInk)
                      .backgroundColor(this.palette.primaryBg)
                      .borderRadius(10)
                      .onClick((): void => this.openBotWorkFallbackChat());
                  }
                }
                .width('100%')
                .padding({ left: 12, right: 12, top: 9, bottom: 9 })
                .backgroundColor(this.palette.attTint)
                .borderRadius(14)
                .border({ width: 0.8, color: this.palette.attRing })
                .alignItems(VerticalAlign.Center);
              }
              .width('100%')
              .padding({ left: 12, right: 12, bottom: 4 });
            }
            BotWorkReadOnlyBar({
              store: this.store,
              sessionId: this.sessionId,
              summary: this.store.activeSummary,
              thread: this.store.activeThread,
              online: this.store.isLive(this.sessionId),
              palette: this.palette,
              lang: this.strings.language,
              isDark: this.isDark,
              onStop: (): Promise<boolean> => this.store.sessionAction(this.sessionId, 'cancel'),
              onTellBot: (hId: string, bId: string, cId: string, quote: string): void =>
                this.onOpenBotChat(hId, bId, cId, quote),
              onOpenSession: (fid: string): void => this.onOpenSession(fid),
            });
          }
          .width('100%');
        } else if (!this.hideComposer && this.store.activeSummary !== undefined) {
          if (this.reachedPlanLimit() !== null) {
            Column() {
              RateLimitCard({
                store: this.store,
                hostId: this.resolvedHostId(),
                fullSessionId: this.sessionId,
                agentId: this.resolvedAgentId(),
                agentName: this.resolvedAgentName(),
                accountLabel: this.activeAccountLabel(),
                limit: this.reachedPlanLimit()!,
                continuesAt: this.effectiveLimitContinuesAt(),
                canSwitchAgent: this.switchAgentChoices().targets.length > 0,
                backup: this.limitBackup(),
                failure: this.currentFailure(),
                retrying: this.noticeActionBusy,
                palette: this.palette,
                lang: this.strings.language,
                textSizeIndex: this.store.textSizeIndex,
                onSwitchAgent: (): void => this.openSwitchAgentPicker('limit_card'),
                onRetryWithBackup: (backup: LimitBackupAccount, failure?: RetryTarget): void => {
                  void this.handleRetryWithBackup(backup, failure);
                },
                onViewUsage: (): void => this.onOpenUsage(this.resolvedHostId()),
                onContinueCancelled: (): void => { this.continueCancelledLocally = true; },
              });
            }
            .width('100%')
            .padding({ left: 12, right: 12, top: 4, bottom: 4 });
          }
          if (isWorktreeGone(this.store.activeSummary.worktree)) {
            Column() {
              WorktreeGoneNote({
                palette: this.palette,
                lang: this.strings.language,
                textSizeIndex: this.store.textSizeIndex,
              });
            }
            .width('100%')
            .padding({ left: 12, right: 12, top: 4, bottom: 4 });
          }
          if (this.isReplyingInstead()) {
            Row({ space: 8 }) {
              Text(requestStrings(this.strings.language).waitingForYou)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.att)
                .layoutWeight(1);
              Text(requestStrings(this.strings.language).backToRequest)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control)
                .onClick((): void => {
                  this.dockPlace.ask();
                  this.suppressedDockSignature = '';
                });
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 7, bottom: 7 })
            .backgroundColor(this.palette.attTint)
            .border({ width: { top: 0.5 }, color: this.palette.attRing });
          }
          this.StepHoldBar();
          ComposerBar({
            board: this.store.boardWork(this.sessionId),
            openBoard: (): void => this.openPanel('board'),
            onOpenVoiceSettings: this.onOpenVoiceSettings,
            currentSession: (): string => this.store.activeSessionId ?? '',
            currentPrompt: (): string => this.composerText(),
            keepAccountVoice: this.store.keepAccountVoice, voiceRevision: this.store.voiceRevision,
            keepVoice: (original: VoiceDraft, text: string): void => this.keepInterruptedVoice(original, text),
            guardVoiceSend: (): () => boolean => {
              const id = this.sessionId;
              const current = this.store.hostWriteGuard(this.resolvedHostId());
              return (): boolean => current() && this.store.activeSessionId === id && this.sessionId === id &&
                this.store.canSend(id) && !waitingPermission(this.store.activeThread.entries);
            },
            threadRefs: this.threadRefs,
            cardInset: this.splitDetail ? THREAD_HORIZONTAL_INSET_VP : 0,
            editor: this.editor,
            onWriting: (writing: boolean): void => {
              this.writing = writing;
              this.onWriting(writing);
            },
            session: this.store.activeSummary, thread: this.store.activeThread, host: this.store.activeHost,
            clockOffset: this.store.onPhoneClock(this.sessionId.split('/')[0], 0),
            projectIcon: this.store.activeSummary !== undefined
              ? this.store.projectIconFor(this.store.activeSummary.hostId, this.store.activeSummary.projectPath)
              : undefined,
            projectRepo: this.store.activeSummary !== undefined
              ? this.store.projectIsRepo(this.store.activeSummary.hostId, this.store.activeSummary.projectPath)
              : false,
            activeProvider: this.activeSessionProvider(),
            modelWords: this.chosenModelWords(true),
            providers: this.store.providersForHost(this.resolvedHostId()),
            officialDisabled: this.sessionOfficialDisabled(),
            hasUsableProvider: this.sessionBoundProviders().length > 0,
            items: this.store.activeTiles,
            draftHost: this.resolvedHostId(), draftOwner: this.sessionId,
            readUnsupported: this.store.draftImageUnsupported[this.resolvedHostId()] === true,
            readDraftImage: (host: string, id: string, open: () => boolean): Promise<string | undefined> =>
              this.store.readDraftImage(this.sessionId, host, id, open),
            canAttach: this.canAttach(),
            onRemoveAttachment: (key: string): void => this.store.removeAttachment(this.sessionId, key),
            onPasteAttachment: (text: string): boolean => this.store.attachPaste(this.sessionId,
              this.store.activeSummary?.hostId ?? '', text, this.strings.language),
            commands: this.composerCommands(),
            sideCommand: this.hasSideCommand(),
            onSideQuestion: (text: string): void => { void this.submitSideQuestion(text); },
            recalledText: this.recalledText(),
            onLeaveHistory: (): void => this.leaveHistory(),
            draft: this.store.activeDraft, queuedSend: this.store.queuedSend,
            palette: this.palette, strings: this.strings, textSizeIndex: this.store.textSizeIndex,
            isDark: this.isDark,
            reduceMotion: this.store.reduceMotion,
            slowHost: this.store.isHostSlow(this.resolvedHostId()),
            online: this.store.isLive(this.sessionId),
            canSend: this.botPermissionSync.length === 0 && this.store.canSend(this.sessionId),
            botPermissionSync: this.botPermissionSync,
            openCard: this.card,
            hint: this.workflowBeside() !== undefined ? returnCopy(this.strings.language).besideHint : '',
            note: this.written.length > 0 && this.composerText() === this.written
              ? returnCopy(this.strings.language).written : '',
            limitPercent: this.tightestLimit()?.percent ?? -1,
            limitLabel: this.tightestLimit() !== null ? usageLimitsBarName(this.tightestLimit()!.limit, this.strings.language) : '',
            limitLevel: this.tightestLimit()?.level ?? 'ok',
            limitReached: this.tightestLimit()?.reached === true,
            planLimitDisplayMode: this.store.planLimitDisplayMode,
            returnToSend: this.store.returnToSend,
            runningSendMode: this.store.runningSendMode,
            supportsSteering: this.supportsSteeringNow(),
            queueReorderSupported: this.supportsQueueReorderNow(),
            promptSuggestionsEnabled: this.store.hostPromptSuggestionsEnabled(this.resolvedHostId()),
            agentNameFor: (agentId: string): string => this.store.agentNameForHost(this.resolvedHostId(), agentId),
            mentionFiles: this.mentionFiles,
            browserTabs: this.store.browserTabsForSession(this.sessionId),
            sessionTerminals: this.store.sessionTerminalsByHost[this.resolvedHostId()] ?? [],
            sessionDevices: this.store.sessionDevicesByHost[this.resolvedHostId()] ?? [],
            pluginMentionGroups: this.pluginMentionGroups,
            mentionSearching: this.mentionSearching,
            onDraft: (text: string): void => this.editComposer(text, false),
            onTyped: (text: string): void => this.editComposer(text, true),
            onRefs: (refs: ContentRefItem[]): void => this.store.setDraftRefs(this.sessionId, refs),
            onDeny: (requestId: string, text: string, refs: ContentRefItem[], compact: boolean): Promise<boolean> => {
              this.followToEnd();
              return this.store.sendMessage(this.sessionId, text, 'deny', refs, true, compact, requestId);
            },
            onSend: (text: string, action: 'send' | 'now' | 'deny', refs: ContentRefItem[], fromDraft: boolean = true,
              compact: boolean = false): Promise<boolean> => {
              this.followToEnd();
              return this.store.sendMessage(this.sessionId, text, action, refs, fromDraft, compact);
            },
            onSwitchAgentSend: (text: string, refs: ContentRefItem[]): Promise<boolean> =>
              this.handleSwitchAgentSend(text, refs),
            onCancelSwitchAgent: (): void => {
              this.store.cancelSessionSwitch(this.sessionId);
            },
            onToggleSwitchSummarize: (): void => {
              this.store.setSessionSwitchSummarize(this.sessionId, !this.store.activeDraft.switchSummarize);
            },
            onPutBack: (): Promise<void> => this.handlePutBack(),
            onAttachProjectFile: async (path: string): Promise<void> => {
              const folder = this.resolvedFolder();
              if (folder.length > 0) {
                await this.store.attachProjectFile(this.sessionId, folder, path);
              }
            },
            onMentionQueryChange: (query: string | null): void => this.handleMentionQueryChange(query),
            onStop: (): Promise<boolean> => this.store.sessionAction(this.sessionId, 'cancel'),
            onQueue: (item: QueuedMessage, action: 'sendNow' | 'edit' | 'remove'): Promise<boolean> =>
              this.store.queueAction(this.sessionId, item, action),
            onMoveQueued: (itemId: string, beforeItemId: string | null): Promise<QueueMoveOutcome> =>
              this.store.moveQueued(this.sessionId, itemId, beforeItemId),
            onRemoveHeld: (id: string): void => { void this.store.removeHeld(this.sessionId, id); },
            onRestoreHeld: (id: string): void => this.store.restoreHeld(this.sessionId, id),
            onResume: (): Promise<boolean> => this.store.sessionAction(this.sessionId, 'resumeQueue'),
            onCancelModeSwitch: (optionId: string): void => {
              void this.store.cancelPendingConfig(this.sessionId, optionId);
            },
            onCardToggle: (kind: ComposerCardKind): void => this.toggleCard(kind),
            onOpenInfo: (): void => this.openSheet('info'),
            suppressLimitTab: this.reachedPlanLimit() !== null,
            onGeometry: (geometry: ComposerGeometry): void => {
              this.geometry = geometry;
            },
          });
        } else if (this.botWork !== undefined) {
          // No bar, as when the app starts with the computer away: the strip keeps clear of the screen's edge.
          Column().width('100%').height(this.bottomInset);
        }
        }.width('100%').constraintSize({ maxWidth: this.contentMaxWidth });
      }.width('100%').height('100%').backgroundColor(this.palette.app)
        .onTouch((event: TouchEvent): void => {
          if (event.type === TouchType.Up) this.editor.stopEditing();
        });

      // Floating liquid-glass dropdown menus from the top session bar (`...`, title, eye badge).
      if (!this.hideHeader) {
        SessionBarMenuLayer({
          menu: this.barMenu,
          topOffset: this.headerBarHeight + 2,
          bottomClearance: (this.hideComposer ? 24 : 136) + this.bottomInset,
          sessionId: this.sessionId,
          summary: this.store.activeSummary,
          thread: this.store.activeThread,
          host: this.store.activeHost,
          hostSessions: this.store.allHostSessions(this.resolvedHostId()),
          board: this.store.boardWork(this.sessionId),
          parentSession: this.parentSessionSummary(),
          showProject: this.sessionProject() !== undefined,
          onOpenProject: (hostId: string, path: string | null): void => {
            if (this.store.activeSummary?.hostId === hostId && this.sessionProject() === path) {
              this.onOpenProject?.(hostId, path);
            }
          },
          agentDisplayName: this.store.agentNameForHost(
            this.resolvedHostId(), this.store.activeThread.agentId || this.store.activeSummary?.agentId || ''),
          modelWords: this.chosenModelWords(),
          hostAgents: this.store.hostAgentsByHost[this.resolvedHostId()] ?? [],
          agentOptions: this.store.agentOptionsByHost[this.resolvedHostId()] ?? [],
          providers: this.store.providersForHost(this.resolvedHostId()),
          viewers: this.store.viewersForSession(this.sessionId),
          gitStatus: this.currentGitStatus(),
          sessionArtifactsCount: this.sessionArtifactsCount(),
          projectArtifactsCount: this.projectArtifactsCount(),
          surfaceNames: this.store.surfaceNamesForSession(this.resolvedHostId(), this.sessionId),
          showSurfaces: this.showSurfacesRow(),
          canFork: this.canForkSession(),
          canMute: this.store.canMuteHost(this.resolvedHostId()),
          isMuted: this.store.isSessionMuted(this.sessionId),
          hasBot: this.canOpenActiveBot() &&
            this.store.botById(this.activeBotHomeHostId(), this.store.activeSummary!.bot!.botId) !== undefined,
          outlineCount: this.outlineEntries.length,
          supportsBranches: this.supportsNativeBranches(),
          supportsSidebarPins: this.store.hostSupportsSidebarPins(this.resolvedHostId()),
          showComputerPinPlace: this.store.showsComputerPinPlace(),
          palette: this.palette,
          strings: this.strings,
          textSizeIndex: this.store.textSizeIndex,
          isDark: this.isDark,
          onClose: (): void => this.closeBarMenu(),
          onOpenPanel: (panel: SessionPanelKind): void => this.openPanel(panel),
          onOpenTask: this.onOpenTask,
          onOpenFind: (): void => this.startFinding(),
          onOpenOutline: (): void => this.openSheet('outline'),
          onOpenBranches: (): void => this.openSheet('branches'),
          onOpenExport: (): void => this.openSheet('export'),
          onOpenDelegate: (): void => this.openSheet('delegate'),
          onOpenSideChat: (): void => this.openSheet('sideChat'),
          onOpenInfo: (): void => this.openSheet('info'),
          onStartRename: (): void => this.startRename(),
          onPickPinScope: (scope: PinScope | null): void => {
            const s = this.store.activeSummary;
            const hostId = this.resolvedHostId();
            const target: PinTarget = {
              kind: 'session',
              hostId,
              hostName: this.store.hostById(hostId)?.name ?? s?.hostName ?? '',
              title: s?.title ?? '',
              sessionId: this.sessionId,
              isScratch: s !== undefined && (s.scratch === true || s.projectPath.length === 0),
              currentScope: s !== undefined ? effectiveSessionPinScope(s.pinnedAt, s.pinScope) : null,
              outOfView: true,
            };
            void executePinChoice(this.store, target, scope, this.strings.language, this.getUIContext());
          },
          onFork: (): void => this.openForkFlow(''),
          onNewSubSession: (): void => this.onSubSessions(this.sessionId, 'newSubSession'),
          onToggleUnread: (): void => {
            const nextUnread = this.store.activeSummary?.unread !== true;
            void this.store.markSessionUnread(this.sessionId, nextUnread);
          },
          onToggleMute: (): void => {
            const nextMuted = !this.store.isSessionMuted(this.sessionId);
            void this.store.toggleSessionMutedAction(this.sessionId, nextMuted, this.strings.language);
          },
          onOpenPullRequest: (url: string): void => this.openGitHub(url),
          onStop: (): void => this.runSessionAction('cancel'),
          onRetry: (): void => { void this.handleRetryNotice(this.menuFailure); },
          onCopyResumeCommand: (cmd: string): void => {
            this.copyToClipboard(cmd, sessionStrings(this.strings.language).copiedResumeCommand);
          },
          onCopySessionId: (rawId: string): void => {
            this.copyToClipboard(rawId, sessionStrings(this.strings.language).copiedSessionId);
          },
          onRemoveWorktree: (): void => this.openRemoveWorktree(),
          onArchive: (): void => {
            void archiveSessionWithPinUndo(this.store, this.sessionId, this.strings.language);
            this.onBack();
          },
          onDelete: (): void => this.confirmDeleteSession(),
          onOpenBotChat: (botId: string): void => {
            if (IOS_PARITY_UI) {
              if (this.store.activeSummary?.id === this.sessionId &&
                this.store.activeSummary?.bot?.botId === botId) this.openBotWorkFallbackChat();
              return;
            }
            const homeHostId = this.activeBotHomeHostId();
            if (this.store.hasPairedHost(homeHostId)) {
              this.onOpenBot(homeHostId, botId);
            }
          },
          onDetachBotSession: (): void => { void this.handleDetachBotSession(); },
          onOpenParentSession: (fullSessionId: string): void => this.onOpenSession(fullSessionId),
          onSwitchAgent: (agentId: string): void => {
            this.store.stageSessionSwitch(this.sessionId, agentId);
            this.getUIContext().getFocusController().requestFocus('session-reply');
          },
        });
      }

      // The floating menu cards over the page, right at their buttons, as on the new session page.
      ComposerMenuLayer({
        canAttach: this.canAttach(),
        botChatCeiling: this.botChatCeiling,
        hostVersion: this.botHostVersion,
        modeFooterNote: this.modeFooterNote,
        modeFooterActionTitle: this.modeFooterActionTitle,
        onModeFooterAction: (): void => this.onModeFooterAction(),
        onPickAttachment: (source: AttachmentSource): void => { void this.pickAttachment(source); },
        card: this.botPermissionSync.length > 0 && this.card === 'mode' ? 'none' : this.card,
        geometry: this.geometry,
        palette: this.palette,
        strings: this.strings,
        textSizeIndex: this.store.textSizeIndex,
        isDark: this.isDark,
        topBarHeight: this.topInset + 52,
        host: this.store.activeHost,
        onlineHosts: [],
        agents: this.store.activeSummary !== undefined ? [{
          id: this.store.activeSummary.agentId,
          name: this.store.activeSummary.agentName,
          harnessId: (this.store.allAgentsByHost[this.resolvedHostId()] ?? [])
            .find((a: LiveAgentStatus): boolean => a.id === this.store.activeSummary?.agentId)?.harnessId,
          account: this.store.agentAccount(this.resolvedHostId(), this.store.activeSummary.agentId),
        }] : [],
        agentId: this.resolvedAgentId(),
        config: showingPendingModel(this.store.activeThread.config ?? []),
        running: this.isThreadRunning(),
        liveModelValue: this.liveModelValue(),
        boundProviders: this.sessionBoundProviders(),
        hostProviders: this.store.providersForHost(this.resolvedHostId()),
        activeProvider: this.activeSessionProvider(),
        baseProvider: this.baseSessionProvider(),
        officialDisabled: this.sessionOfficialDisabled(),
        hasTurns: this.sessionHasTurns(),
        commands: this.composerCommands(),
        modelRefreshFailed: this.modelRefreshFailed,
        modelLoadError: this.sessionModelLoadError(),
        modelOnline: this.sessionModelOnline(),
        modelLoading: this.sessionModelLoading(),
        modelSignedOut: this.store.activeThread.status === 'auth_required' ||
          (!this.sessionOfficialDisabled() && this.sessionBoundProviders().length === 0 &&
            (this.store.allAgentsByHost[this.resolvedHostId()] ?? [])
              .find((a: LiveAgentStatus): boolean => a.id === this.resolvedAgentId())?.signIn === 'required'),
        showSideChat: this.canOpenBotSideChat(),
        onOpenSideChat: (): void => { if (this.canOpenBotSideChat()) this.openSheet('sideChat'); },
        onHistory: (): void => this.toggleCard('history'),
        historyRows: this.card === 'history' ? this.historyRows() : [],
        hasOlder: this.store.activeThread.older !== undefined && this.store.isLive(this.sessionId),
        loadingOlder: this.store.pageLoading,
        onOlder: (): void => { void this.older(); },
        onRecall: (item: SentText): void => this.pickHistory(item),
        onPick: (id: string, value: string | boolean): void => {
          void this.store.setConfig(this.sessionId, id, value);
        },
        onPickProvider: (provider: SessionProviderView | null, officialModelId?: string): void => {
          void this.store.setSessionProvider(this.sessionId, provider, officialModelId);
        },
        onPickCommand: (command: SessionCommand): void => {
          this.editComposer(`/${command.name} ${this.composerText()}`, false);
        },
        onClose: (): void => this.closeCard(),
      });

      // Fork choice modal (new worktree vs same worktree)
      if (this.forkChoiceOpen) {
        ForkChoiceSheet({
          store: this.store,
          hostId: this.resolvedHostId(),
          fullSessionId: this.sessionId,
          entryId: this.forkTargetEntryId,
          hasGitProject: this.hasGitProject(),
          palette: this.palette,
          lang: this.strings.language,
          textSizeIndex: this.store.textSizeIndex,
          onForked: (newFullId: string): void => {
            this.forkChoiceOpen = false;
            this.forkTargetEntryId = '';
            this.onOpenSession(newFullId);
          },
          onDismiss: (): void => {
            this.forkChoiceOpen = false;
            this.forkTargetEntryId = '';
          },
        });
      }

      this.StopDialog();

      // Fullscreen visual decision comparison modal (Swipe / Side-by-side / Flip)
      if (this.compareDecision !== null) {
        DecisionCompareSheet({
          store: this.store,
          hostId: this.resolvedHostId(),
          fullSessionId: this.sessionId,
          entry: this.compareDecision,
          initialOptionId: this.compareInitialOptionId,
          online: this.store.isLive(this.sessionId),
          palette: this.compareDecision.status === 'waiting' ? resolveProtectedPalette(this.isDark) : this.palette,
          lang: this.strings.language,
          textSizeIndex: this.store.textSizeIndex,
          isDark: this.isDark,
          onDismiss: (): void => {
            this.compareDecision = null;
            this.compareInitialOptionId = '';
          },
          onOpenArtifact: (artifactId: string): void => {
            this.compareDecision = null;
            this.compareInitialOptionId = '';
            this.openArtifactById(artifactId);
          },
          onAnswered: (): void => {
            this.compareDecision = null;
            this.compareInitialOptionId = '';
          },
        });
      }

      // Floating confirmation toast pill at top
      if (this.toastMessage.length > 0) {
        Column() {
          Row({ space: 8 }) {
            YuyuIcon({ icon: 'check-circle', iconSize: 16, tint: this.palette.ok });
            Text(this.toastMessage)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.toastInk)
              .maxLines(2);
          }
          .padding({ left: 14, right: 14, top: 10, bottom: 10 })
          .borderRadius(20)
          .backgroundColor(this.palette.toast)
          .shadow({ radius: 16, color: '#33000000', offsetY: 6 })
          .margin({ top: this.headerBarHeight + 10, left: 20, right: 20 });
          Blank();
        }
        .width('100%')
        .height('100%')
        .hitTestBehavior(HitTestMode.None);
      }

      Column()
        .width(0)
        .height(0)
        .hitTestBehavior(HitTestMode.None)
        .bindSheet($$this.jobSheetOpen, this.JobSheet, {
          detents: [SheetSize.MEDIUM, SheetSize.LARGE],
          dragBar: true,
          showClose: false,
          backgroundColor: this.palette.desk,
          onDisappear: (): void => { this.jobSheetOpen = false; },
        });
    }
    .width('100%')
    .height('100%')
    .bindSheet($$this.sheetOpen, this.ActiveSheet, {
      height: (this.activeSheetKind === 'threadRef' || (this.activeSheetKind === 'info' && this.isSubAgentSession()))
        ? SheetSize.FIT_CONTENT : SheetSize.LARGE,
      preferType: this.activeSheetKind === 'media' ? SheetType.CONTENT_COVER : undefined,
      dragBar: true,
      showClose: false,
      backgroundColor: this.palette.card,
      onDisappear: (): void => {
        this.pluginLink = undefined;
        this.pluginLinkResult = {};
        this.sheetOpen = false;
        this.activeSheetKind = 'none';
      },
    });
  }

  @Builder
  private JobSheet() {
    if (this.jobSheet !== null) {
      BotJobSheet({
        store: this.store,
        request: this.jobSheet,
        palette: this.palette,
        lang: this.strings.language,
        isDark: this.isDark,
        onClose: (): void => { this.jobSheetOpen = false; },
      });
    }
  }

  @Builder
  private ActiveSheet() {
    if (this.activeSheetKind === 'info' && this.isSubAgentSession()) {
      SubagentInfoSheet({
        store: this.store,
        sessionId: this.sessionId,
        session: this.store.activeSummary,
        thread: this.store.activeThread,
        palette: this.palette,
        strings: this.strings,
        isDark: this.isDark,
        swarmMember: this.activeSwarmMember(),
        onClose: (): void => { this.sheetOpen = false; },
      });
    } else if (this.activeSheetKind === 'info') {
      ContextSheet({
        store: this.store,
        sessionId: this.sessionId,
        modelWords: this.chosenModelWords(),
        metricsKey: this.infoMetricsKey(),
        palette: this.palette,
        strings: this.strings,
        isDark: this.isDark,
        onClose: (): void => { this.sheetOpen = false; },
        onCompact: (): void => this.compactNow(),
        onOpenUsage: (hostId: string): void => this.onOpenUsage(hostId),
        onManageMcp: (hostId: string): void => {
          if (this.onManageMcp !== undefined) this.onManageMcp(hostId);
        },
        onOpenMcpServer: (hostId: string, serverId: string): void => {
          if (this.onOpenMcpServer !== undefined) this.onOpenMcpServer(hostId, serverId);
        },
      });
    } else if (this.activeSheetKind === 'sideChat') {
      SideChatSheet({
        store: this.store,
        botSideChat: this.botSideChat,
        pendingQuestion: this.sideDraftForAgent.length > 0,
        sessionId: this.sessionId,
        palette: this.palette,
        strings: this.strings,
        isDark: this.isDark,
        onClose: (): void => { this.sheetOpen = false; },
        onAgentPicked: (agentId: string): void => {
          const text = this.sideDraftForAgent;
          this.sideDraftForAgent = '';
          if (text && this.sheetOpen) void this.submitSideQuestion(text, agentId);
        },
        onQuoteToComposer: (answer: string): void => this.quoteIntoComposer(answer),
        onOpenArtifactLink: (rawUrl: string): void => { void this.openArtifactLink(rawUrl); },
      });
    } else if (this.activeSheetKind === 'panel') {
      SessionPanelSheet({
        store: this.store,
        panel: this.activePanel,
        sessionId: this.sessionId,
        palette: this.palette,
        strings: this.strings,
        isDark: this.isDark,
        onClose: (): void => { this.sheetOpen = false; },
        onOpenSession: (fullSessionId: string): void => this.onOpenSession(fullSessionId),
        onHandoffToComposer: (prompt: string): void => this.handoffPromptToComposer(prompt),
      });
    } else if (this.activeSheetKind === 'editFromHere' && this.editFromFacts !== null) {
      EditFromHereSheet({
        facts: this.editFromFacts,
        agentId: this.resolvedAgentId(),
        modelName: this.store.activeSummary?.model ?? '',
        cache: this.store.activeThread.usage?.cache ?? this.store.activeSummary?.cache,
        clockOffset: this.store.onPhoneClock(this.sessionId.split('/')[0], 0),
        busy: this.editFromBusy,
        errorText: this.editFromError,
        palette: this.palette,
        language: this.strings.language,
        textSizeIndex: this.store.textSizeIndex,
        onConfirm: (): void => { void this.confirmEditFromHere(); },
        onCancel: (): void => {
          this.sheetOpen = false;
          this.activeSheetKind = 'none';
        },
      });
    } else if (this.activeSheetKind === 'pluginLink' && this.pluginLink) {
      PluginLinkSheet({
        target: this.pluginLink,
        result: this.pluginLinkResult,
        palette: this.palette,
        language: this.strings.language,
        onRetry: (): void => { void this.loadPluginLink(); },
        onClose: (): void => { this.sheetOpen = false; },
      });
    } else if (this.activeSheetKind === 'pr') {
      GitHubReferenceSheet({
        references: this.threadRefs.github,
        url: this.activePrUrl,
        palette: this.palette,
        language: this.strings.language,
        onClose: (): void => { this.sheetOpen = false; },
      });
    } else if (this.activeSheetKind === 'media') {
      MediaViewerSheet({
        store: this.store,
        hostId: this.resolvedHostId(),
        online: this.store.isHostConnected(this.resolvedHostId()),
        items: this.mediaViewerItems,
        initialSourceKey: this.mediaViewerInitialKey,
        zh: this.strings.language === 'zh-CN',
        palette: this.palette,
        topSafeInset: this.topInset,
        onClose: (): void => { this.sheetOpen = false; },
        onShowInFiles: (_path: string): void => {
          this.activePanel = 'files';
          this.activeSheetKind = 'panel';
        },
      });
    } else if (this.activeSheetKind === 'threadRef' && this.threadRefTarget !== null) {
      ThreadRefDetailsSheet({
        store: this.store,
        target: this.threadRefTarget,
        directory: this.threadRefs,
        palette: this.palette,
        language: this.strings.language,
        isDark: this.isDark,
        onOpen: (): void => {
          if (this.threadRefTarget !== null) this.openThreadRef(this.threadRefTarget);
        },
        onClose: (): void => { this.sheetOpen = false; },
      });
    } else if (this.activeSheetKind === 'audio') {
      Column({ space: 14 }) {
        AudioClipView({
          store: this.store,
          hostId: this.resolvedHostId(),
          projectPath: this.resolvedFolder(),
          filePath: this.audioPreviewPath,
          sessionId: this.sessionId,
          displayName: this.audioPreviewName,
          palette: this.palette,
          zh: this.strings.language === 'zh-CN',
        });
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 20, bottom: 28 })
      .backgroundColor(this.palette.card);
    } else if (this.activeSheetKind === 'localFile') {
      LocalFilePreviewSheet({
        store: this.store,
        hostId: this.resolvedHostId(),
        projectPath: this.resolvedFolder(),
        relativePath: this.localPreviewPath,
        focusLine: this.localPreviewLine,
        zh: this.strings.language === 'zh-CN',
        palette: this.palette,
        onClose: (): void => { this.sheetOpen = false; },
      });
    } else if (this.activeSheetKind === 'outline') {
      SessionOutlineSheet({
        store: this.store,
        hostId: this.resolvedHostId(),
        fullSessionId: this.sessionId,
        entries: this.store.activeThread.entries,
        origin: this.store.activeThread.origin ?? this.store.activeSummary?.origin,
        bot: this.store.activeThread.bot ?? this.store.activeSummary?.bot,
        hasOlder: this.store.activeThread.older !== undefined,
        online: this.store.isLive(this.sessionId),
        palette: this.palette,
        lang: this.strings.language,
        textSizeIndex: this.store.textSizeIndex,
        onJumpToEntry: (entryId: string): void => this.jumpToOutlineEntry(entryId),
        // Keep the builder populated until bindSheet finishes dismissing it.
        onDismiss: (): void => { this.sheetOpen = false; },
      });
    } else if (this.activeSheetKind === 'branches') {
      SessionBranchesSheet({
        store: this.store,
        hostId: this.resolvedHostId(),
        fullSessionId: this.sessionId,
        running: this.isThreadRunning(),
        online: this.store.isLive(this.sessionId),
        palette: this.palette,
        lang: this.strings.language,
        textSizeIndex: this.store.textSizeIndex,
        onSwitched: (): void => {
          this.sheetOpen = false;
          this.activeSheetKind = 'none';
          void this.store.retrySession(this.sessionId);
        },
        onDismiss: (): void => {
          this.sheetOpen = false;
          this.activeSheetKind = 'none';
        },
      });
    } else if (this.activeSheetKind === 'export') {
      SessionExportSheet({
        fullSessionId: this.sessionId,
        title: this.store.activeSummary?.title ?? this.store.activeThread.title ?? '',
        agentName: this.resolvedAgentName(),
        hostName: this.resolvedHostName(),
        projectName: this.store.activeSummary?.projectName ?? '',
        entries: this.store.activeThread.entries,
        palette: this.palette,
        lang: this.strings.language,
        textSizeIndex: this.store.textSizeIndex,
        onDismiss: (): void => {
          this.sheetOpen = false;
          this.activeSheetKind = 'none';
        },
      });
    } else if (this.activeSheetKind === 'delegate') {
      SessionDelegateSheet({
        store: this.store,
        originHostId: this.resolvedHostId(),
        originFullSessionId: this.sessionId,
        summary: this.store.activeSummary,
        thread: this.store.activeThread,
        palette: this.palette,
        lang: this.strings.language,
        textSizeIndex: this.store.textSizeIndex,
        onDelegated: (newFullId: string): void => {
          this.sheetOpen = false;
          this.activeSheetKind = 'none';
          this.onOpenSession(newFullId);
        },
        onDismiss: (): void => {
          this.sheetOpen = false;
          this.activeSheetKind = 'none';
        },
      });
    } else if (this.activeSheetKind === 'codexSignIn') {
      CodexDeviceSignInSheet({
        store: this.store,
        hostId: this.resolvedHostId(),
        hostName: this.resolvedHostName(),
        agentId: this.resolvedAgentId(),
        agentName: this.resolvedAgentName(),
        signal: this.resolvedHostSignal(),
        palette: this.palette,
        language: this.strings.language,
        textSizeIndex: this.store.textSizeIndex,
        onSignedIn: (): void => {
          const hId = this.resolvedHostId();
          if (hId.length > 0) void this.store.refreshHostAgents(hId);
          void this.store.retrySession(this.sessionId);
        },
        onClose: (): void => {
          this.sheetOpen = false;
          this.activeSheetKind = 'none';
        },
      });
    } else if (this.activeSheetKind === 'switchAgent') {
      SwitchAgentRetrySheet({
        targets: this.switchAgentChoices().targets,
        retriesImmediately: this.switchSheetRetriesImmediately(),
        blockedByLegacyPausedQueue: this.switchSheetRetriesImmediately() && this.isLegacyPausedQueueBlocked(),
        busy: this.noticeActionBusy,
        palette: this.palette,
        lang: this.strings.language,
        textSizeIndex: this.store.textSizeIndex,
        isDark: this.isDark,
        onChoose: (agentId: string): void => { void this.handleSwitchAgentChosen(agentId); },
        onDismiss: (): void => {
          this.sheetOpen = false;
          this.activeSheetKind = 'none';
        },
      });
    } else if (this.activeSheetKind === 'artifact' && this.viewingArtifact !== null) {
      ArtifactViewerPage({
        store: this.store,
        art: this.viewingArtifact,
        resultSessionId: this.viewingResultSessionId,
        associatedBotId: this.store.activeSummary?.bot?.botId ?? '',
        inTrash: this.viewingArtifactInTrash,
        palette: this.palette,
        language: this.strings.language,
        isDark: this.isDark,
        initialPlace: this.viewingArtifactPlace,
        openLatest: this.viewingArtifactOpenLatest,
        onClose: (): void => { this.sheetOpen = false; },
        onOpenSession: (fullId: string): void => this.onOpenSession(fullId),
        onRevise: (target: RevisionTarget, prompt: string): void => this.reviseArtifact(target, prompt),
        onOpenArtifactLink: (rawUrl: string): void => this.openArtifactLink(rawUrl,
          this.viewingArtifact?.deliverableSourceHostId || this.viewingArtifact?.hostId),
      });
    }
  }
}
