import { parseClippedDetails } from './PermissionDetails';
import { subscriptionWithdrawal } from './SubscriptionNotices';
import { parsePluginLinks } from './PluginPanelProtocol';
import type { PluginLinkDecl } from './PluginPanelProtocol';
import { parseBrowserTabsRpcResult } from './MobileDeviceProtocol';
import type {
  AddOwnRelayInput, AgentCapabilities, AgentInboxAnswer, AgentInboxChangedEvent, AgentInboxItem, AgentInboxListStatus, AgentInboxSender,
  AgentQuestion, AgentSignInLinkEvent, ArtifactCommentThread, ArtifactProjectFilePending, ArtifactSummary, AttachmentRecord,
  AgentDotColor,
  BackgroundTask, BackgroundTaskStatus,
  BotAvatarCrop, BotChangeDecision, BotChanges, BotChannelBindingPatch, BotChannelConfigPatch, BotChannelTestResult,
  BotChannelView, BotChatPageCursor, BotChatsResult, BotChatStart, BotCheckFolderResult, BotCopiedSessionResult, BotDeliveryAction, BotDispatchParams,
  BotDraft, BotExportResult, BotGrantLevel, BotHostProjectMode, BotHostTarget, BotList, BotMemoryProposal,
  BotNewChatResult, BotPairingCode, BotPersonalState, BotReassignParams, BotReassignResult, BotRequest,
  BotRoutineSummary, BotRoutingMode, BotSendMainResult, BotSpaceList,
  BotGroupsState, BotPinEntry,
  BotSshAccessDecision, BotSshGrantLevel, BotTargetAccessDecision, BotView, BotWebhookInput, BotWebhookSecretResult,
  BotWorkBackup,
  BotWorkspaceEntry, BotWorkspaceFileContent, BotWorkspaceList, BranchList, BuiltReportResult, ClaudeSettings,
  CloudflareConnectionResult, CompactionEntry, CompactionStatus, ComputerAppChoice, ComputerUseStatus, ConfigChoice,
  ContentRefItem, ControlAskAnswer, DelegatedDaemon, DeviceAccessChoice, DeviceActivityEntry, DeviceReport,
  DiagnosticsStopRecordingResult, DiffFile, DiffLine, DiscoveryAnswerResult, FileDiffTooLargeReason,
  DeviceJoin, DiscoveryRequestEvent, ElicitationFormValue, ExtensionChangeDecision, FromBotInfo, GenUiStateMap, GitHubStarState,
  GitPanelChanges, GitPanelStatus, HostDetails, HostDiagnosticsStatus, HostEnvironmentInfo,
  HostInboxStatus, HostLoad, HostNotificationsPatch, HostNotificationsState,
  ContainerPinScope, HarnessUninstallPlan, HostAttentionNotice, TaskEndedNotice,
  HostSettings, HostSettingsPatch, HostUpdateStatus, IdleReleaseState, ImageBlobRef, ImportableSession,
  ImportableSessions, InstalledYuyuPlugin, LastRequest, LastTurnInfo, LastTurnLimit, LightAgentChoice,
  MarketPublishDecision, MarketPublishVisibility, McpChangeDecision, MemoryBackendStatusResponse, MemoryDraft, MemoryEntry,
  MemoryImportResult, MemoryImportScan, MemoryImportSource, MemoryListResult, MemoryOverview, MemoryProvidersConfig, MemoryScope, MoveQueuedResult, NewWorktree, NoProject,
  OutlineEntry, OutputSpeed, OutputSpeedFirstToken, OutputSpeedReading, OutputSpeedSample, OutputSpeedTotals, OwnRelayCheck,
  PendingSessionProvider, PermissionOption,
  PlanProgress, PlanStep, ProblemReportOutcome, Project, ProjectFolderList, ProjectHooksChoice, ProjectIcon, ProjectMcpChoice,
  ModelAccount, PinScope,
  ProjectRepository, ProjectWorktreeSettings, PromptCacheDrop, PromptCacheDropReason, PullRequestRef,
  QuestionAnswer, QuestionChoice, QuestionPrompt, QuestionResult, QueuedMessage, RelayRegionSample, RelayRoutingMode, ReportContext,
  ReportExtra, ReportRange, RetrySwitchAgentParams, RetryTarget, RichAgentStatus, Routine,
  RoutineChangeDecision, RoutineDraft, RoutineRun, RoutineRunPage, RoutineUpdatePatch, RunningWork,
  SessionBrowserTab, SessionCommand, SessionConfig, SessionCost, SessionCostAmount, SessionError, SessionOrigin, SessionOutputs, SessionPromptCache,
  SessionProviderSwitchResult, SessionProviderView, SessionPullRequest,
  SessionRewound, SessionSort, SessionSortGroup, SessionStatus, SessionSummary, SessionTaskRef, SessionThread,
  SessionTokenTotals, SessionUsage, SessionViewer, SessionWorktree, SettingsChangeDecision, SharingStatus, SideChatAgent,
  SideChatEntry, SideChatEntryStatus, SideChatSaw, SideChatSawCopy, SideChatStep, SideChatView, SiteAccessChoice,
  SshAccessDecision, SshAccessLease, SshExecDecision, SshLeaseDurationMinutes, SshRolloutDecision,
  SshVaultSnapshot, StepPick, SubagentEntryInfo, SubmittedReport, SubmittedReportResult, SurfaceAccessChoice, TakeoverEntry,
  TaskExtendLimit, TaskStartInput, TaskSummary, TaskViewSummary, ThreadEntry, ToolContentDigest, ToolInputDigest, ToolKind, ToolStatus,
  StillRunning, UpdateConfirmationAction, UpdateOwnRelayInput, UserForwardsStatus, UnreadableWorkflow, WorkflowEntry, WorkflowFile, WorkflowRefresh,
  WorkflowSettings, WorkflowSuggestionItem, WorkflowSuggestionReply, WorktreeFailure, WorktreeHold, WorktreeInspection,
  WorktreeSavedCommits,
} from '../../../../../yuyu_kit/src/main/ets/index';
import {
  AGENT_DOT_COLORS,
  BOT_CHATS_PAGE_LIMIT,
  buildAgentInboxAnswerParams, buildAgentInboxArchiveReportsParams, buildAgentInboxIdParams,
  botRoutineTitle, buildAgentInboxLaterParams, buildAgentInboxListParams, buildAgentInboxMarkReadParams, buildMoveQueuedParams, commandOfInput,
  DEFAULT_WORKTREE_BRANCH_TEMPLATE, effectiveContextLimit, effectiveContextSize, emptyReplies, encodeProjectIcon, MOVE_QUEUED_METHOD, normalizeBotProjectPath, normalizeFileDiffTooLargeReason, parseAgentInboxChangedEvent, parseAgentInboxCountResult,
  parseAgentInboxItemResult, parseAgentInboxListResponse, parseSessionAutoArchived, parseExtensionChangeEntry, parseHostMessage, parseMoveQueuedResult, parseNoticeMcpServer, parseNoticeMessages,
  parseDeviceJoin, parseMcpToolRef, parsePendingConfig, parsePermissionRisk, parsePermissionRuleMeta, parseProjectIcon, parseQuestionEnd, hasOtherRequestContent, parseRequestTexts,
  parseSessionBrowserTabs, parseSessionComputerUseState, parseSshBuiltInTool, parseSummarySavedCommits, parseWorktreeHolds,
  parseWorktreeInspection, parseWorktreeKept, parseWorktreeSaved, permissionCommandOf, questionFirstLine, registerDecisionEntry,
  parseBotGroupsState, parseContainerPinScope, parseHostAttentionEvent, parseSessionPinScope, parseTaskEndedEvent, rawSessionIdOf,
  registerKettuEvent, registerSessionContinuesAt,
  registerSessionSwarm, registerStepCheckData, registerSwarmReceiptEntry, registerUnknownEntryKind,
  safeReportText, sanitizeOutlineEntries, sessionSwarmOf, sessionWork, sessionWorkPhase, shownLanguage, stepCheckKindOfTitle, unknownEntryMarker, utf8Decode, worktreeExpected,
} from '../../../../../yuyu_kit/src/main/ets/index';
import {
  MAX_DISCOVERY_DEVICE_NAME_LENGTH,
  parseAnswerDiscoveryResult,
  parseDiscoveryRequestEvent,
  parsePendingDiscoveryResult,
  REMOTE_ANSWER_DISCOVERY_METHOD,
  REMOTE_DISCOVERY_EVENT,
  REMOTE_PENDING_DISCOVERY_METHOD,
} from './DiscoveryProtocol';
import {
  encodeElicitationValues, encodeFileAccessDeclineParams, encodeFileAccessDismissFallbackParams,
  extractWorkflowSuggestionId, parseAnsweredFields, parseAskedElicitation,
  parseControlAskEntry, parseControlNoteEntry, parseDecisionEntry, parseDeviceAccessEntry, parseFileAccessEntry,
  parseFromDevice, parseFromKettuEvent, parseGenUiEntry, parseHostRequestEntry, parseMarketPublishEntry,
  parseMcpChangeEntry, parseMemoryWriteEntry, parsePendingElicitation, parsePluginDenialEntry,
  parseProblemReportEntry, parseProjectHooksEntry, parseProjectMcpEntry, parseRemoteDelegationEntry,
  parseSettingsChangeEntry, parseSshAccessEntry, parseSshAccessLeases, parseSshAlertEntry, parseSshExecEntry,
  parseStepCheckFromRawTool, parseSurfaceAccessEntry, parseSwarmReceiptEntry, parseSwarmSnapshotLite,
  parseWorkflowSuggestion,
} from './RequestProtocol';
import {
  parseSwarmBadgeSummaryWire,
  parseSwarmMemberInfo,
  parseSwarmSnapshot,
  registerSwarmBadgeSummary,
  registerSwarmFullSnapshot,
  registerSwarmMemberInfo,
} from './SwarmProtocol';
import {
  encodeStepPick, encodeTaskStart, parseArtifactCommentThreads, parseBranchList, parsePullRequestRef,
  parseSessionOutputs, parseSessionTaskRef, parseTaskDeliveryEntry, parseTaskList, parseTaskSummary,
  parseTaskView, parseWorkflowEntry, parseWorkflowFile, parseWorkflowList, parseWorkflowRefresh,
  parseWorkflowSettings,
} from './WorkflowProtocol';
import {
  encodeRoutineDraft, encodeRoutineUpdateChanges, parseRoutine, parseRoutineChangeEntry, parseRoutineList,
  parseRoutineRef, parseRoutineRun, parseRoutineRunPage,
} from './RoutineProtocol';
import {
  encodeBotAvatarCrop, encodeBotChanges, encodeBotChannelBindingPatch, encodeBotChannelConfigPatch,
  encodeBotChatStart, encodeBotDispatchParams, encodeBotDraft, encodeBotGrants, encodeBotReassignParams, encodeBotSetPersonalParams,
  encodeBotWebhookInput, parseAgentStartOptions,
  parseBotChangeEntry, parseBotChannelReplyEntry, parseBotChannelTestResult, parseBotChannelView,
  parseBotChatsResult, parseBotCheckFolderResult, parseBotDeliveryEntry, parseBotDispatchEntry, parseBotEventEntry, parseBotExportResult,
  parseBotHandoffEntry, parseBotHostTargets, parseBotList, parseBotMemoryProposals, parseBotNewChatResult,
  parseBotNoticeEntry, parseBotOrder, parseBotPairingCode, parseBotPersonalState, parseBotReassignResult,
  parseBotReceiptEntry,
  parseBotRequest, parseBotRoutines,
  parseBotSendMainResult, parseBotSessionRef, parseBotSpaceList, parseBotSshAccessEntry, parseBotTargetAccessEntry,
  parseBotView, parseBotWebhookSecretResult, parseBotWorkRequestEntry, parseBotWorkspaceEntry,
  parseBotWorkspaceFileContent, parseBotWorkspaceList, parseFromHandoff, parseSshVaultSnapshot,
} from './BotProtocol';
import type { AgentStartOptions } from './BotProtocol';
import {
  encodeMemoryDraft, encodeMemoryImportSources, encodeMemoryProvidersConfig, encodeMemoryQueryParams, encodeMemoryScope,
  parseMemoryBackendStatusResponse, parseMemoryEntries, parseMemoryEntry, parseMemoryImportResult, parseMemoryImportScan,
  parseMemoryListResult, parseMemoryOverview, parseMemoryProvidersConfig,
} from './MemoryProtocol';
import {
  encodeHostSettingsPatch, encodeNotificationsPatch, encodeReportExtra, encodeReportRange,
  parseCloudflareConnectResult, parseComputerUseStatus, parseDeviceActivityList, parseDeviceReport,
  parseDiagnosticsStopResult, parseHostDetails, parseHostDiagnosticsStatus, parseHostLoad,
  parseHostNotificationsState, parseHostSettings, parseHostUpdateStatus,
  parseIdleReleaseState, parseInstalledPlugins, parseOwnRelayCheck, parseRelayRegionSamples,
  parseSharingStatus, parseSubmittedReport,
} from './HostAdminProtocol';
import { validSubscriptionDay } from './UsageSubscriptions';
import type { SubscriptionChange } from './UsageSubscriptions';
import {
  parseClaudeSettings, parseHostEnvironment,
  parseHarnessUninstallPlan,
  parseLightAgents, parseRichAgentList, parseRichAgentStatus,
} from './HostAgentsProtocol';
import type { HostUninstallAgentEntry } from './HostAgentsProtocol';
import { parseAutoCompactSettings } from './SessionInfoModel';
import type { AutoCompactSettings } from './SessionInfoModel';
import {
  buildArtifactFileParams,
  buildArtifactReadParams,
} from './ArtifactsProtocol';
import type { ArtifactProxyScope } from './ArtifactsProtocol';
import {
  buildMediaReadParams, decodeFlexibleBase64, mediaBytesToDataUrl, parseArtifactThreadEntry, parseCarriedContentRefs, parseFromSessionEnded,
  parseGitThreadEntry, parseMediaFileMeta, parseMediaReadResult,
} from './MediaProtocol';
import type { MediaReadResult } from './MediaProtocol';
import {
  encodeSessionProviderView, parsePendingSessionProvider, parseSessionProviderSwitchResult, parseSessionProviderView,
} from './ProvidersProtocol';
import type { RawSessionThreadState } from './DraftTypes';
import { parseForwardsChangedEvent, parseHostFsRoots, parseInboxChangedEvent } from './RemoteFilesSyncProtocol';
import { messageContent, OptimisticSend } from './OptimisticSend';
import type { CarriedDocument } from './SessionRoles';
import type { OptimisticReceipt } from './OptimisticSend';
import type { FileCommand } from './ComposerInput';
import { withSessionChanges } from './SessionUpdates';

export type { AttachmentRecord } from '../../../../../yuyu_kit/src/main/ets/index';
export type { AgentStartOptions } from './BotProtocol';

type WireObject = Record<string, unknown>;

export interface LiveSessionRequest {
  type: 'request';
  id: number;
  method: string;
  params: WireObject | null;
}

export interface LiveAgent {
  id: string;
  name: string;
  harnessId?: string;
  color?: string;
  forkSession?: boolean;
  capabilities?: AgentCapabilities;
  accountEmail?: string;
  account?: ModelAccount;
}

export interface LiveAgentStatus extends HostUninstallAgentEntry {
  id: string;
  name: string;
  harnessId?: string;
  harnessName?: string;
  state: string;
  registered: boolean;
  uninstalled: boolean;
  disabled?: boolean;
  hidden?: boolean;
  signIn?: string;
  credentialExpired?: boolean;
  /** The vendor refuses its requests, as the plan ended or a payment is due. */
  subscriptionStopped?: boolean;
  cliInstalled: boolean;
  cliTooOld?: boolean;
  packageInstalled?: boolean;
  packageIsSdk?: boolean;
  hasInstallMethods: boolean;
  taskState?: string;
  taskError?: string;
  accountEmail?: string;
}

export interface AccountAttachResult {
  status: 'attached' | 'already_signed_in' | 'other_account' | 'unsupported';
  accountId?: string;
  clientId?: string;
}

export interface FileSearchMatch {
  path: string;
  line: number;
  text: string;
}

export interface FileSearchResult {
  matches: FileSearchMatch[];
  truncated: boolean;
}

export interface PluginMentionDecl {
  name: string;
  title: string;
  placeholder?: string;
}

export interface PluginRefSource {
  pluginId: string;
  name: string;
  title: string;
  icon?: string;
  mentions: PluginMentionDecl[];
  links: PluginLinkDecl[];
}

export interface PluginMentionItem {
  id: string;
  title: string;
  subtitle?: string;
  end?: string;
  icon?: string;
  word?: string;
}

export interface PluginMentionSearchResult {
  ok: boolean;
  items: PluginMentionItem[];
  truncated: boolean;
  errorCode?: string;
  errorDetail?: string;
}

export interface BrowserTabsEvent {
  sessionId: string;
  tabs: SessionBrowserTab[];
}

export interface RewoundContentResult {
  text: string;
  attachments: AttachmentRecord[];
  refs: ContentRefItem[];
}

export interface SessionFindMatch {
  pos: number;
  entryId: string;
  role: string;
}

export interface SessionFindResult {
  matches: SessionFindMatch[];
  capped: boolean;
  indexing: boolean;
}

export interface GitChangedFile {
  path: string;
  oldPath?: string;
  status: string;
  insertions?: number;
  deletions?: number;
}

export interface GitFileDiffResult {
  path: string;
  oldText?: string;
  newText?: string;
  binary: boolean;
  tooLarge: boolean;
  patch?: string;
  tooLargeReason?: FileDiffTooLargeReason;
}

export interface HostFileList {
  paths: string[];
  folders?: string[];
  ignored?: string[];
  ignoredFolders?: string[];
  truncated: boolean;
}

export interface HostFileContent {
  kind: string;
  path: string;
  size?: number;
  text?: string;
  version?: string;
  editable?: boolean;
  limit?: number;
  mediaName?: string;
  mediaMime?: string;
  mediaKind?: string;
  mediaSize?: number;
  mediaWidth?: number;
  mediaHeight?: number;
}

export interface HostTerminalInfo {
  id: string;
  projectPath: string;
  shell: string;
  title: string;
  busy: boolean;
  exitCode?: number;
  sessionId?: string;
  givenName?: string;
}

export interface HostMobileDevice {
  id: string;
  name: string;
  platform: string;
  state: string;
  kind: string;
  sessionId?: string;
}

export interface ModelRequestActionItem {
  kind: string;
  label: string;
  count: number;
}

export interface ModelRequestSummaryItem {
  id: string;
  turnId: string;
  sentAt?: number;
  endedAt?: number;
  model?: string;
  stop?: string;
  status: string;
  error?: string;
  input?: number;
  cacheRead?: number;
  cacheWrite?: number;
  output?: number;
  reasoning?: number;
  records: number;
  raw: string;
  actions: ModelRequestActionItem[];
}

export interface ModelRequestTurnGroup {
  id: string;
  index?: number;
  prompt: string;
  startedAt?: number;
  requests: ModelRequestSummaryItem[];
}

export interface ModelRequestsPageData {
  source: string;
  turns: ModelRequestTurnGroup[];
  before?: string;
}

export interface ModelRequestsOverviewData {
  source: string;
  requests?: number;
  costUsd?: number;
  input?: number;
  cacheRead?: number;
  cacheWrite?: number;
  output?: number;
}

export interface TaskOutputResult {
  output: string;
  truncated: boolean;
}

export interface SessionViewersEvent {
  sessionId: string;
  viewers: SessionViewer[];
}

export interface SearchHit {
  sessionId: string;
  entryId: string;
  pos: number;
  snippet: string;
  matches: number;
}

export interface ConversationSearch {
  hits: SearchHit[];
  indexing: boolean;
}

export interface SearchRoutine {
  id: string;
  hostId: string;
  name: string;
  prompt: string;
  enabled: boolean;
  state?: string;
  nextRunAt?: number;
}

export interface LiveSessionAck {
  requestId: number;
  method: string;
  sessionId?: string;
  itemId?: string | null;
}

export interface LiveSessionError {
  unreadable?: boolean;
  code: string;
  message: string;
  reason?: string;
  /** What fills in the words that the reason names. */
  params?: unknown;
  /** Why the Marketplace refused, where the host passes that on: its `data.code`. */
  marketCode?: string;
  sharingUnchanged?: boolean;
  serverMessage?: string;
  requestId?: number;
  method?: string;
  sessionId?: string;
}

export class ReportNotSubmittedError extends Error {
  readonly reason: string;
  readonly serverMessage: string | undefined;

  constructor(reason: string, serverMessage?: string, message?: string) {
    super(message ?? (reason || 'Failed to submit problem report'));
    this.name = 'ReportNotSubmittedError';
    this.reason = reason || 'failed';
    this.serverMessage = serverMessage;
  }
}

export interface ArtifactFile {
  path: string;
  type: string;
  size?: number;
}
export interface ArtifactContent {
  title?: string;
  version?: number;
  html: string;
  files: ArtifactFile[];
  typeName?: string;
  typeFormat?: number;
}

export interface HostWireEvent {
  type: string;
  raw: Object;
  sharingStatus?: SharingStatus;
}

export interface PublishedArtifactMark {
  id: string;
  access: 'code' | 'public';
}

/** Some methods carry an explicit failure in a normal response, before any success fields are read. */
function resultFailure(method: string, result: unknown): LiveSessionError | undefined {
  if (method === 'routines.list') {
    const problem = object(result).problem;
    if (problem === null) return undefined;
    const reason = text(object(problem).reason).trim();
    if (!reason) throw new Error('Missing routine problem reason');
    return { code: 'routines_problem', message: 'Routines unavailable: ' + reason, reason, method };
  }
  if (method === 'host.report') {
    const report = object(result);
    if (report.ok !== false) return undefined;
    const reason = text(report.reason).trim();
    if (!reason) throw new Error('Missing report failure reason');
    return { code: 'report_build_failed', message: reason, reason, method };
  }
  // Connecting reads its own failure. Other sharing failures would look like an empty status.
  if (!method.startsWith('sharing.') || method === 'sharing.connect') return undefined;
  const answer = optionalObject(result);
  const reason = text(answer?.failed);
  if (reason.length === 0) return undefined;
  const shareMsg = text(answer?.message);
  const refusal: LiveSessionError = { code: 'sharing_failed', message: shareMsg.trim().length > 0 ? shareMsg : '', reason, method };
  if (answer?.unchanged === true) refusal.sharingUnchanged = true;
  return refusal;
}

function publishedMarks(status: unknown): PublishedArtifactMark[] {
  const marks: PublishedArtifactMark[] = [];
  for (const value of array(object(status).published ?? [])) {
    const page = optionalObject(value);
    if (page && text(page.id) && (page.access === 'code' || page.access === 'public' || page.access === undefined)) {
      marks.push({ id: text(page.id), access: page.access === 'code' ? 'code' : 'public' });
    }
  }
  return marks;
}

export interface BotMemoryProposalsUpdate {
  botId: string;
  proposals: BotMemoryProposal[];
}

/** What removing a task's worktree left: the parts still on disk, what was removed, notices, and commits to get back. */
export interface TaskWorktreeRemoved {
  kept: WorktreeHold[];
  saved: WorktreeSavedCommits[];
  removedPaths?: string[];
  notices?: string[];
}

export interface LiveSessionUpdate {
  /** The computer's clock when it answered, as a snapshot of a session it holds says. */
  hostNow?: number;
  result?: unknown;
  publishes?: boolean;
  publishedMarks?: PublishedArtifactMark[];
  artifacts?: ArtifactSummary[];
  artifactContent?: ArtifactContent;
  artifactBytes?: string;
  artifactsChanged?: boolean;
  sessions?: SessionSummary[];
  subSessions?: SessionSummary[];
  archivedSessions?: SessionSummary[];
  botSessions?: SessionSummary[];
  taskSessions?: SessionSummary[];
  routineSessions?: SessionSummary[];
  tasks?: TaskSummary[];
  taskChanged?: TaskSummary;
  taskView?: TaskViewSummary;
  taskRemovedId?: string;
  summary?: SessionSummary;
  thread?: SessionThread;
  agents?: LiveAgent[];
  allAgents?: LiveAgentStatus[];
  agentChanged?: LiveAgentStatus;
  detectedPrograms?: string[];
  agentStartOptions?: AgentStartOptions[];
  agentOptionChanged?: AgentStartOptions;
  fileCommands?: FileCommand[];
  conversationSearch?: ConversationSearch;
  routines?: SearchRoutine[];
  fullRoutines?: Routine[];
  routinesTimeZone?: string;
  routineChanged?: Routine;
  routineRemovedId?: string;
  routineRunEvent?: RoutineRun;
  routineRunPage?: RoutineRunPage;
  botRoutines?: BotRoutineSummary[];
  workflows?: WorkflowEntry[];
  unreadableWorkflows?: UnreadableWorkflow[];
  workflowEntry?: WorkflowEntry;
  workflowFile?: WorkflowFile;
  workflowRefresh?: WorkflowRefresh;
  workflowSettings?: WorkflowSettings;
  workflowsChanged?: boolean;
  workflowRemaining?: boolean;
  branchList?: BranchList;
  sessionOutputs?: SessionOutputs;
  artifactComments?: ArtifactCommentThread[];
  botList?: BotList;
  botChanged?: BotView;
  botRemovedId?: string;
  botPersonalState?: BotPersonalState;
  botOrder?: string[];
  botReassignResult?: BotReassignResult;
  botRequest?: BotRequest;
  botRequests?: BotRequest[];
  botChannels?: BotChannelView[];
  botChannel?: BotChannelView;
  botTargets?: BotHostTarget[];
  botTargetsChanged?: boolean;
  botCheckFolder?: BotCheckFolderResult;
  botExport?: BotExportResult;
  botDismissedIdleCount?: number;
  botChats?: BotChatsResult;
  botNewChat?: BotNewChatResult;
  botCopiedSession?: BotCopiedSessionResult;
  botSpaceList?: BotSpaceList;
  botSpaceEntry?: BotWorkspaceEntry;
  botMemoryProposals?: BotMemoryProposalsUpdate;
  botWebhookSecret?: BotWebhookSecretResult;
  sshVaultSnapshot?: SshVaultSnapshot;
  sshLeases?: SshAccessLease[];
  sshRevokedCount?: number;
  memoryOverview?: MemoryOverview;
  memoryEntries?: MemoryEntry[];
  memoryListResult?: MemoryListResult;
  memoryEntry?: MemoryEntry;
  memoryGetResult?: MemoryEntry | null;
  memoryProviders?: MemoryProvidersConfig;
  memoryBackendStatus?: MemoryBackendStatusResponse;
  memoryImportScan?: MemoryImportScan;
  memoryImportResult?: MemoryImportResult;
  botWorkspaceList?: BotWorkspaceList;
  botWorkspaceFile?: BotWorkspaceFileContent;
  botWorkspaceRemoved?: number;
  botWorkspaceRevealed?: boolean;
  botSendMain?: BotSendMainResult;
  botDetached?: boolean;
  botArchivedCount?: number;
  botChannelTest?: BotChannelTestResult;
  botPairingCode?: BotPairingCode;
  botAvatarDataUrl?: string | null;
  botGroups?: BotGroupsState;
  // A project registered on the host, from projects.list / projects.changed.
  folderListing?: HostFolderListing;
  driveRoots?: string[];
  projects?: LiveProject[];
  updatedProject?: LiveProject;
  noProject?: NoProject;
  worktreeSettings?: ProjectWorktreeSettings;
  importableSessions?: ImportableSessions;
  sessionRequests?: SessionRequestsResult;
  runningWork?: RunningWork[];
  workingSessionIds?: string[];
  /** A session read without its thread, by `sessionState`. */
  sessionState?: SessionSummary;
  /** A thread read ahead without opening, watching, or touching live thread state. */
  readAheadThread?: SessionThread;
  // The id and config of the session sessions.prepare opened, as New session's menus show them.
  preparedSessionId?: string;
  preparedConfig?: SessionConfig[];
  attachment?: AttachmentRecord;
  heldAttachments?: string[];
  removedSessionId?: string;
  /** The sessions this event or answer says are deleted for good. */
  removedSessionIds?: string[];
  /** Sessions explicitly removed by an incremental `sessions.list` response. */
  sessionListRemovedIds?: string[];
  /** Every session in the host's list, those no list here shows included. */
  listedSessionIds?: string[];
  ack?: LiveSessionAck;
  error?: LiveSessionError;
  resyncSessionId?: string;
  viewers?: SessionViewersEvent;
  gitStatus?: GitPanelStatus;
  filesChanged?: string;
  gitChanges?: GitChangedFile[];
  gitFileDiff?: GitFileDiffResult;
  fileList?: HostFileList;
  projectFolder?: ProjectFolderList;
  homeFolder?: string;
  fileContent?: HostFileContent;
  terminals?: HostTerminalInfo[];
  mobileDevices?: HostMobileDevice[];
  workflowSuggestions?: WorkflowSuggestionItem[];
  workflowSuggestion?: WorkflowSuggestionItem;
  workflowSuggestionFileText?: string;
  cloudEnabled?: boolean;
  promptSuggestions?: boolean;
  starState?: GitHubStarState;
  accountAttachResult?: AccountAttachResult;
  browserTabsEvent?: BrowserTabsEvent;
  browserTabs?: SessionBrowserTab[];
  rewoundContent?: RewoundContentResult;
  outlineEntries?: OutlineEntry[];
  fileSearch?: FileSearchResult;
  pluginRefs?: PluginRefSource[];
  pluginMentions?: PluginMentionSearchResult;
  builtReport?: BuiltReportResult;
  submittedReport?: SubmittedReportResult;
  genUiPromotedArtifactId?: string;
  sessionFind?: SessionFindResult;
  sideAgents?: SideChatAgent[];
  worktreeInspection?: WorktreeInspection;
  worktreeSetupLog?: string;
  taskWorktreeRemoved?: TaskWorktreeRemoved;
  savedCommits?: WorktreeSavedCommits[];
  taskOutput?: TaskOutputResult;
  modelRequestsOverview?: ModelRequestsOverviewData | null;
  modelRequestsPage?: ModelRequestsPageData | null;
  modelRequestRawText?: string;
  mutedSessions?: string[];
  deviceJoin?: DeviceJoin;
  discoveryEvent?: DiscoveryRequestEvent;
  pendingDiscovery?: DiscoveryRequestEvent | null;
  answerDiscoveryResult?: DiscoveryAnswerResult;
  remoteChanged?: Object | null;
  settingsChanged?: Object | null;
  forwardsStatus?: UserForwardsStatus;
  inboxStatus?: HostInboxStatus;
  // HM-6 wire protocol upgrades & Host Admin Suite
  draftImage?: { mimeType: string; bytes: Uint8Array; dataUrl: string };
  sessionBlob?: { hash: string; mimeType: string; dataUrl: string };
  hydratedEntry?: ThreadEntry;
  // HM-7 media & generic live host events
  mediaReadResult?: MediaReadResult;
  agentUninstallError?: string;
  hostAttention?: HostAttentionNotice;
  taskEnded?: TaskEndedNotice;
  hostEvent?: HostWireEvent;
  hostDetails?: HostDetails;
  hostSettings?: HostSettings;
  diagnosticsStatus?: HostDiagnosticsStatus;
  diagnosticsStopResult?: DiagnosticsStopRecordingResult;
  reportDraft?: string;
  deviceReport?: DeviceReport;
  submittedHostReport?: SubmittedReport;
  computerUseStatus?: ComputerUseStatus;
  updateStatus?: HostUpdateStatus;
  hostLoad?: HostLoad;
  appIssue?: string;
  sharingStatus?: SharingStatus;
  cloudflareConnection?: CloudflareConnectionResult;
  moveQueuedResult?: MoveQueuedResult;
  sharedOpenUrl?: string;
  shareVisitors?: number | null;
  installedPlugins?: InstalledYuyuPlugin[];
  pluginsChanged?: boolean;
  deviceActivity?: DeviceActivityEntry[];
  ownRelayCheck?: OwnRelayCheck;
  relayRegionSamples?: RelayRegionSample[];
  notificationsState?: HostNotificationsState;
  idleRelease?: IdleReleaseState;
  richAgents?: RichAgentStatus[];
  richAgentChanged?: RichAgentStatus;
  removedAgentId?: string;
  agentSignInLink?: AgentSignInLinkEvent;
  hostEnvironment?: HostEnvironmentInfo;
  lightAgents?: LightAgentChoice[];
  claudeSettings?: ClaudeSettings;
  autoCompactSettings?: AutoCompactSettings;
  memoryChanged?: boolean;
  providersChanged?: boolean;
  agentProvidersChanged?: string;
  providerSwitchResult?: SessionProviderSwitchResult;
  agentInboxItems?: AgentInboxItem[];
  agentInboxMuted?: AgentInboxSender[];
  agentInboxItem?: AgentInboxItem;
  agentInboxCount?: number;
  agentInboxEvent?: AgentInboxChangedEvent;
}

export interface HostFolderListing {
  folder: string;
  children: string[];
  readable: boolean;
  repoChildren?: string[];
}

export type LiveProject = Project;

export interface ProjectRemovalWork {
  work: RunningWork[];
  busy: string[];
  hidden: Map<string, LiveSessionUpdate>;
}

export interface ProjectRemovalImpact {
  sessionCount: number;
  archivedCount: number;
  runningCount: number;
  runningIds: string[];
  removedIds: string[];
  activeIds: string[];
  signature: string;
}

export interface ProjectUpdatePatch {
  name?: string | null;
  folders?: string[];
  icon?: ProjectIcon | null;
}

export interface TaskUpdatePatch {
  title?: string;
  pinned?: boolean;
  pinScope?: PinScope;
  archived?: boolean;
  unread?: boolean;
}

export interface SessionRequestsResult {
  entries: ThreadEntry[];
  askedAt: Record<string, number>;
  suggestions: WorkflowSuggestionItem[];
}

interface PendingRequest {
  request: LiveSessionRequest;
  listEvents: WireObject[];
  agentEvents?: Map<string, WireObject>;
  removed: boolean;
  /** The last summary its session sent since the request, which the content in the answer can predate. */
  summary?: WireObject;
  listSyncEpoch: number;
  /** True for background read-ahead snapshots, which never mutate live state or buffers. */
  readAhead?: boolean;
  panelOnly?: boolean;
  clockOnly?: boolean;
  peekEntry?: boolean;
  acceptRoutine?: (routine: Routine) => boolean;
  welcomeGeneration?: number;
  onRetryAck?: (failureRevision: number) => void;
  acceptTaskDelete?: () => boolean;
  taskRemoved?: boolean;
}

interface WireThread {
  session: WireObject;
  entries: WireObject[];
  seq: number;
  older?: number;
  plan?: WireObject;
}

interface CachedSummaryEntry {
  raw: WireObject;
  summary: SessionSummary;
}

/** A position after every entry, so a snapshot from there on holds only the session's state. */
const STATE_ONLY = Number.MAX_SAFE_INTEGER;

/** Whether the answer is the session's thread, for the one kept here. */
function readsThread(request: LiveSessionRequest): boolean {
  return request.method === 'sessions.open' ||
    (request.method === 'sessions.snapshot' && request.params?.from !== STATE_ONLY);
}

function parseLiveAgentStatus(agent: WireObject): LiveAgentStatus {
  const id = identifier(agent.id);
  const name = text(agent.name) || id;
  const pkg = agent.package === undefined || agent.package === null ? {} : object(agent.package);
  const cli = optionalObject(agent.cli);
  const accountObj = optionalObject(agent.account);
  const taskObj = optionalObject(agent.task);
  const subscription = optionalObject(agent.subscription);
  const stateStr = text(agent.state);
  const accountEmail = text(accountObj?.email) || undefined;
  const cliInstalledObj = optionalObject(cli?.installed);
  const cliProblemObj = optionalObject(cliInstalledObj?.problem);
  const cliWrongProgram = isWrongCliProgram(cliProblemObj);
  return {
    id,
    name,
    harnessId: text(agent.harnessId) || undefined,
    harnessName: text(agent.harnessName) || undefined,
    state: stateStr,
    registered: agent.registered !== false,
    uninstalled: agent.uninstalled === true,
    disabled: agent.disabled === true ? true : undefined,
    hidden: agent.hidden === true ? true : undefined,
    signIn: text(agent.signIn) || undefined,
    credentialExpired: agent.credentialExpired === true ? true : undefined,
    subscriptionStopped: optionalObject(subscription?.stopped) !== undefined ? true : undefined,
    cliInstalled:
      cli !== undefined && cli.installed !== undefined && cli.installed !== null && !cliWrongProgram,
    cliTooOld: text(cliProblemObj?.kind) === 'too-old' ? true : undefined,
    packageInstalled: typeof pkg.installed === 'boolean' ? pkg.installed : undefined,
    packageIsSdk: typeof pkg.isSdk === 'boolean' ? pkg.isSdk : undefined,
    hasInstallMethods: Array.isArray(agent.installMethods) && agent.installMethods.length > 0,
    taskState: text(taskObj?.state) || text(taskObj?.status) || (taskObj !== undefined ? 'running' : undefined),
    taskError: text(taskObj?.error) || undefined,
    accountEmail,
  };
}

function isWrongCliProgram(problem: Record<string, unknown> | undefined): boolean {
  return text(problem?.kind) === 'failed' && problem?.wrongProgram === true;
}

function optionalObject(value: unknown): WireObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as WireObject : undefined;
}

function object(value: unknown): WireObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Expected a protocol object');
  }
  return value as WireObject;
}

function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('Expected a protocol array');
  return value;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function identifier(value: unknown): string {
  const id = text(value);
  if (id.length === 0) throw new Error('Missing protocol identifier');
  return id;
}

/** The longest `text` the host takes in a message to a Bot. It sends `content` when there is one. */
const BOT_TEXT_MAX = 4_096;

function botText(value: string): string {
  if (value.length <= BOT_TEXT_MAX) return value;
  const last = value.charCodeAt(BOT_TEXT_MAX - 1);
  return value.slice(0, last >= 0xd800 && last < 0xdc00 ? BOT_TEXT_MAX - 1 : BOT_TEXT_MAX);
}

function number(value: unknown, fallback: number = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function mapPromptCache(value: unknown): SessionPromptCache | undefined {
  const raw = optionalObject(value);
  if (raw === undefined) return undefined;
  const lastRequestAt = optionalNumber(raw.lastRequestAt);
  if (lastRequestAt === undefined || lastRequestAt <= 0) return undefined;
  const ttl = optionalNumber(raw.ttl);
  return ttl !== undefined && ttl > 0 ? { lastRequestAt, ttl } : { lastRequestAt };
}

function mapTokenTotals(value: unknown): SessionTokenTotals | undefined {
  const raw = optionalObject(value);
  if (raw === undefined) return undefined;
  const input = optionalNumber(raw.input);
  const output = optionalNumber(raw.output);
  if (input === undefined || output === undefined) return undefined;
  const totals: SessionTokenTotals = { input: Math.max(0, Math.round(input)), output: Math.max(0, Math.round(output)) };
  const cacheRead = optionalNumber(raw.cacheRead);
  const cacheWrite = optionalNumber(raw.cacheWrite);
  if (cacheRead !== undefined) totals.cacheRead = Math.max(0, Math.round(cacheRead));
  if (cacheWrite !== undefined) totals.cacheWrite = Math.max(0, Math.round(cacheWrite));
  return totals;
}

export function mapSessionUsage(value: unknown): SessionUsage | undefined {
  const raw = optionalObject(value);
  if (raw === undefined) return undefined;
  const used = Math.max(0, Math.round(number(raw.used)));
  const size = Math.max(0, Math.round(number(raw.size)));
  const rawCompact = optionalNumber(raw.autoCompactWindow);
  const roundedCompact = rawCompact !== undefined && rawCompact > 0 ? Math.round(rawCompact) : undefined;
  const autoCompactWindow = roundedCompact !== undefined && (size === 0 || roundedCompact < size)
    ? roundedCompact
    : undefined;
  const pending = raw.pending === true ? true : undefined;
  const rawCost = optionalObject(raw.cost);
  let cost: SessionCost | undefined;
  if (rawCost !== undefined) {
    const amount = optionalNumber(rawCost.amount);
    const currency = text(rawCost.currency).trim();
    if (amount !== undefined && amount >= 0 && currency.length > 0) {
      const parsedCost: SessionCost = { amount, currency };
      if (Array.isArray(rawCost.others)) {
        const others: SessionCostAmount[] = [];
        for (let i = 0; i < rawCost.others.length; i++) {
          const item = optionalObject(rawCost.others[i]);
          if (item === undefined) continue;
          const otherAmount = optionalNumber(item.amount);
          const otherCurrency = text(item.currency).trim();
          if (otherAmount !== undefined && otherAmount >= 0 && otherCurrency.length > 0) {
            others.push({ currency: otherCurrency, amount: otherAmount });
          }
        }
        if (others.length > 0) parsedCost.others = others;
      }
      if (rawCost.custom === true) {
        parsedCost.custom = true;
      }
      cost = parsedCost;
    }
  }
  const tokens = mapTokenTotals(raw.tokens);
  const cache = mapPromptCache(raw.cache);
  if (size <= 0 && autoCompactWindow === undefined && pending !== true && tokens === undefined && cache === undefined && cost === undefined) {
    return undefined;
  }
  const result: SessionUsage = { used, size };
  if (autoCompactWindow !== undefined) result.autoCompactWindow = autoCompactWindow;
  if (pending === true) result.pending = true;
  if (cost !== undefined) result.cost = cost;
  if (tokens !== undefined) result.tokens = tokens;
  if (cache !== undefined) result.cache = cache;
  return result;
}

function mapSpeedTotals(value: unknown): OutputSpeedTotals | undefined {
  const raw = optionalObject(value);
  if (raw === undefined) return undefined;
  const totals: OutputSpeedTotals = {
    tokens: Math.max(0, Math.round(number(raw.tokens))),
    ms: Math.max(0, number(raw.ms)),
    requests: Math.max(0, Math.round(number(raw.requests))),
    approx: Math.max(0, Math.round(number(raw.approx))),
  };
  const since = optionalNumber(raw.since);
  if (since !== undefined) totals.since = since;
  return totals;
}

export function mapOutputSpeed(value: unknown): OutputSpeed | undefined {
  const raw = optionalObject(value);
  if (raw === undefined) return undefined;
  const rawLast = optionalObject(raw.last);
  const turn = mapSpeedTotals(raw.turn);
  const session = mapSpeedTotals(raw.session);
  if (rawLast === undefined || turn === undefined || session === undefined) return undefined;
  const last: OutputSpeedSample = {
    tokens: Math.max(0, Math.round(number(rawLast.tokens))),
    ms: Math.max(0, number(rawLast.ms)),
    approx: rawLast.approx === true,
  };
  const firstTokenMs = optionalNumber(rawLast.firstTokenMs);
  if (firstTokenMs !== undefined && firstTokenMs >= 0) last.firstTokenMs = firstTokenMs;
  const streamedTokens = optionalNumber(rawLast.streamedTokens);
  if (streamedTokens !== undefined && streamedTokens >= 0) {
    last.streamedTokens = Math.round(streamedTokens);
  }
  const recent: OutputSpeedReading[] = [];
  if (Array.isArray(raw.recent)) {
    for (const item of raw.recent) {
      const row = optionalObject(item);
      if (row === undefined) continue;
      recent.push({ rate: Math.max(0, number(row.rate)), approx: row.approx === true });
    }
  }
  const speed: OutputSpeed = { last, recent, turn, session };
  const rawFirstToken = optionalObject(raw.firstToken);
  if (rawFirstToken !== undefined) {
    const ms = optionalNumber(rawFirstToken.ms);
    const requests = optionalNumber(rawFirstToken.requests);
    if (ms !== undefined && ms >= 0 && requests !== undefined && Math.round(requests) > 0) {
      const firstToken: OutputSpeedFirstToken = { ms, requests: Math.round(requests) };
      speed.firstToken = firstToken;
    }
  }
  return speed;
}

function mapLastRequest(value: unknown): LastRequest | undefined {
  const raw = optionalObject(value);
  if (raw === undefined) return undefined;
  const at = optionalNumber(raw.at);
  if (at === undefined || at <= 0) return undefined;
  const req: LastRequest = { at };
  const input = optionalNumber(raw.input);
  const cacheRead = optionalNumber(raw.cacheRead);
  const cacheWrite = optionalNumber(raw.cacheWrite);
  const output = optionalNumber(raw.output);
  const ms = optionalNumber(raw.ms);
  if (input !== undefined) req.input = Math.round(input);
  if (cacheRead !== undefined) req.cacheRead = Math.round(cacheRead);
  if (cacheWrite !== undefined) req.cacheWrite = Math.round(cacheWrite);
  if (output !== undefined) req.output = Math.round(output);
  if (ms !== undefined) req.ms = ms;
  return req;
}

function mapCacheDrop(value: unknown): PromptCacheDrop | undefined {
  const raw = optionalObject(value);
  if (raw === undefined) return undefined;
  const at = optionalNumber(raw.at);
  const baselineShare = optionalNumber(raw.baselineShare);
  const currentShare = optionalNumber(raw.currentShare);
  if (at === undefined || baselineShare === undefined || currentShare === undefined) return undefined;
  const reasonText = text(raw.reason);
  const reason: PromptCacheDropReason | undefined =
    reasonText === 'model_changed' || reasonText === 'compacted' || reasonText === 'expired' || reasonText === 'other'
      ? reasonText : (reasonText.length > 0 ? 'other' : undefined);
  const drop: PromptCacheDrop = {
    at,
    baselineShare,
    currentShare,
    baselineCacheRead: Math.max(0, Math.round(number(raw.baselineCacheRead))),
    currentCacheRead: Math.max(0, Math.round(number(raw.currentCacheRead))),
    currentTotalInput: Math.max(0, Math.round(number(raw.currentTotalInput))),
    missedTokens: Math.max(0, Math.round(number(raw.missedTokens))),
  };
  if (reason !== undefined) drop.reason = reason;
  const extraCostUsd = optionalNumber(raw.extraCostUsd);
  if (extraCostUsd !== undefined) drop.extraCostUsd = extraCostUsd;
  return drop;
}

function mapMcpChanged(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const names = value.map((item: unknown): string => text(item)).filter((name: string): boolean => name.length > 0);
  return names.length > 0 ? names : undefined;
}

function mapSessionPullRequests(value: unknown): SessionPullRequest[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result: SessionPullRequest[] = [];
  for (const item of value) {
    const raw = optionalObject(item);
    if (raw === undefined) continue;
    const url = text(raw.url);
    const owner = text(raw.owner);
    const repo = text(raw.repo);
    const num = optionalNumber(raw.number);
    if (url.length === 0 || num === undefined) continue;
    const entry: SessionPullRequest = {
      url,
      owner,
      repo,
      number: Math.round(num),
      failing: raw.failing === true,
    };
    const state = text(raw.state);
    if (state.length > 0) entry.state = state;
    result.push(entry);
  }
  return result.length > 0 ? result : undefined;
}

function mapSessionWorktree(value: unknown): SessionWorktree | undefined {
  const raw = optionalObject(value);
  if (raw === undefined) return undefined;
  const path = text(raw.path);
  const branch = text(raw.branch);
  const state = text(raw.state);
  if (path.length === 0 && branch.length === 0 && state.length === 0) return undefined;
  const wt: SessionWorktree = {
    path,
    branch,
    base: text(raw.base),
    baseOid: text(raw.baseOid),
    state,
  };
  if (raw.externalWorktree === true) wt.externalWorktree = true;
  const rawFail = optionalObject(raw.failure);
  if (rawFail !== undefined) {
    const failure: WorktreeFailure = {
      stage: text(rawFail.stage),
      message: text(rawFail.message),
    };
    const code = optionalNumber(rawFail.exitCode);
    if (code !== undefined) failure.exitCode = Math.round(code);
    if (rawFail.timedOut === true) failure.timedOut = true;
    wt.failure = failure;
  }
  const kept = parseWorktreeKept(raw.kept);
  if (kept.length > 0) wt.kept = kept;
  const saved = parseWorktreeSaved(raw.saved);
  if (saved.length > 0) wt.saved = saved;
  return wt;
}

function mapBackgroundTasks(value: unknown): BackgroundTask[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const tasks: BackgroundTask[] = [];
  for (const item of value) {
    const raw = optionalObject(item);
    if (raw === undefined) continue;
    const id = text(raw.id);
    if (id.length === 0) continue;
    const rawStatus = text(raw.status);
    const status: BackgroundTaskStatus =
      rawStatus === 'running' || rawStatus === 'completed' || rawStatus === 'failed' || rawStatus === 'stopped'
        ? rawStatus : 'other';
    const schedule = optionalObject(raw.schedule);
    const task: BackgroundTask = {
      id,
      daemon: raw.daemon === true,
      schedule: schedule === undefined ? undefined : { mode: text(schedule.mode) },
      kind: text(raw.kind) || 'other',
      title: text(raw.title),
      status,
      startedAt: number(raw.startedAt),
    };
    const cmd = text(raw.command);
    if (cmd.length > 0) task.command = cmd;
    const endedAt = optionalNumber(raw.endedAt);
    if (endedAt !== undefined) task.endedAt = endedAt;
    const summary = text(raw.summary);
    if (summary.length > 0) task.summary = summary;
    tasks.push(task);
  }
  return tasks;
}

function mapSideChatView(value: unknown): SideChatView | undefined {
  const raw = optionalObject(value);
  if (raw === undefined) return undefined;
  const route = text(raw.route);
  if (route.length === 0) return undefined;
  const entries: SideChatEntry[] = [];
  if (Array.isArray(raw.entries)) {
    for (const item of raw.entries) {
      const row = optionalObject(item);
      if (row === undefined) continue;
      const id = text(row.id);
      if (id.length === 0) continue;
      const st = text(row.status);
      const status: SideChatEntryStatus =
        st === 'answering' || st === 'answered' || st === 'failed' || st === 'stopped' ? st : 'other';
      const steps: SideChatStep[] = [];
      if (Array.isArray(row.steps)) {
        for (const stepItem of row.steps) {
          const s = optionalObject(stepItem);
          if (s !== undefined) steps.push({ kind: text(s.kind), title: text(s.title) });
        }
      }
      const entry: SideChatEntry = {
        id,
        question: text(row.question),
        agentId: text(row.agentId),
        route: text(row.route) || route,
        status,
        answer: text(row.answer),
        steps,
        askedAt: number(row.askedAt),
      };
      const quote = text(row.quote);
      if (quote.length > 0) entry.quote = quote;
      const error = text(row.error);
      if (error.length > 0) entry.error = error;
      const answeredAt = optionalNumber(row.answeredAt);
      if (answeredAt !== undefined) entry.answeredAt = answeredAt;
      const rawSaw = optionalObject(row.saw);
      if (rawSaw !== undefined) {
        const saw: SideChatSaw = {
          source: text(rawSaw.source),
          compacted: Math.max(0, Math.round(number(rawSaw.compacted))),
        };
        const rawCopy = optionalObject(rawSaw.copy);
        if (rawCopy !== undefined) {
          const copy: SideChatSawCopy = {
            turns: Math.max(0, Math.round(number(rawCopy.turns))),
            total: Math.max(0, Math.round(number(rawCopy.total))),
            first: rawCopy.first === true,
            bytes: Math.max(0, Math.round(number(rawCopy.bytes))),
          };
          saw.copy = copy;
        }
        const fellBack = text(rawSaw.fellBackFrom);
        if (fellBack.length > 0) saw.fellBackFrom = fellBack;
        entry.saw = saw;
      }
      entries.push(entry);
    }
  }
  const view: SideChatView = { route, entries };
  const answerAgent = text(raw.answerAgent);
  if (answerAgent.length > 0) view.answerAgent = answerAgent;
  return view;
}

function mapSessionViewers(value: unknown): SessionViewer[] {
  if (!Array.isArray(value)) return [];
  const viewers: SessionViewer[] = [];
  for (const item of value) {
    const raw = optionalObject(item);
    if (raw === undefined) continue;
    const kind = text(raw.kind);
    if (kind.length === 0) continue;
    const viewer: SessionViewer = { kind };
    const id = text(raw.id);
    if (id.length > 0) viewer.id = id;
    const name = text(raw.name);
    if (name.length > 0) viewer.name = name;
    viewers.push(viewer);
  }
  return viewers;
}

function mapGitPanelStatus(value: unknown): GitPanelStatus | undefined {
  const raw = optionalObject(value);
  if (raw === undefined) return undefined;
  const projectPath = text(raw.projectPath);
  if (projectPath.length === 0) return undefined;
  const hasRepo = optionalObject(raw.repo) !== undefined;
  const rawChanges = optionalObject(raw.changes);
  const head = optionalObject(raw.head);
  const changes: GitPanelChanges = hasRepo && rawChanges !== undefined ? {
    staged: Math.max(0, Math.round(number(rawChanges.staged))),
    unstaged: Math.max(0, Math.round(number(rawChanges.unstaged))),
    untracked: Math.max(0, Math.round(number(rawChanges.untracked))),
    conflicted: Math.max(0, Math.round(number(rawChanges.conflicted))),
    insertions: Math.max(0, Math.round(number(rawChanges.insertions))),
    deletions: Math.max(0, Math.round(number(rawChanges.deletions))),
  } : { staged: 0, unstaged: 0, untracked: 0, conflicted: 0, insertions: 0, deletions: 0 };
  const changeCount = hasRepo ? (changes.staged + changes.unstaged + changes.untracked + changes.conflicted) : 0;
  const status: GitPanelStatus = {
    projectPath,
    hasRepo,
    changeCount,
    changes,
  };
  const github = optionalObject(optionalObject(raw.remote)?.github);
  if (hasRepo && raw.stale !== true && github && text(github.owner) && text(github.repo)) {
    status.github = { owner: text(github.owner), repo: text(github.repo) };
  }
  const branch = text(head?.branch);
  if (branch.length > 0) status.branch = branch;
  const headOid = text(head?.oid);
  if (headOid.length > 0) status.headOid = headOid;
  return status;
}

function mapGitChangedFiles(value: unknown): GitChangedFile[] {
  if (!Array.isArray(value)) return [];
  const files: GitChangedFile[] = [];
  for (const item of value) {
    const raw = optionalObject(item);
    if (raw === undefined) continue;
    const path = text(raw.path);
    if (path.length === 0) continue;
    const file: GitChangedFile = { path, status: text(raw.status) || 'modified' };
    const oldPath = text(raw.oldPath);
    if (oldPath.length > 0) file.oldPath = oldPath;
    const ins = optionalNumber(raw.insertions);
    if (ins !== undefined) file.insertions = Math.max(0, Math.round(ins));
    const del = optionalNumber(raw.deletions);
    if (del !== undefined) file.deletions = Math.max(0, Math.round(del));
    files.push(file);
  }
  return files;
}

function mapGitFileDiff(value: unknown): GitFileDiffResult {
  const raw = object(value);
  const res: GitFileDiffResult = {
    path: text(raw.path),
    binary: raw.binary === true,
    tooLarge: raw.tooLarge === true,
  };
  if (typeof raw.oldText === 'string') res.oldText = raw.oldText;
  if (typeof raw.newText === 'string') res.newText = raw.newText;
  if (typeof raw.patch === 'string' && raw.patch.length > 0) res.patch = raw.patch;
  const reason = normalizeFileDiffTooLargeReason(raw.tooLargeReason);
  if (reason !== undefined) res.tooLargeReason = reason;
  return res;
}

function filePaths(value: Object[]): string[] {
  const paths: string[] = [];
  for (const item of value) {
    const p = text(item);
    if (p.length > 0) paths.push(p);
  }
  return paths;
}

function nonEmptyStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const item: unknown = value[i];
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed.length > 0) out.push(trimmed);
    }
  }
  return out;
}

function mapFileList(value: unknown): HostFileList {
  const raw = object(value);
  const list: HostFileList = { paths: Array.isArray(raw.paths) ? filePaths(raw.paths) : [], truncated: raw.truncated === true };
  if (Array.isArray(raw.folders)) list.folders = filePaths(raw.folders);
  if (Array.isArray(raw.ignored)) list.ignored = filePaths(raw.ignored);
  if (Array.isArray(raw.ignoredFolders)) list.ignoredFolders = filePaths(raw.ignoredFolders);
  return list;
}

function mapFileContent(value: unknown): HostFileContent {
  const raw = object(value);
  const res: HostFileContent = {
    kind: text(raw.kind) || 'unsupported',
    path: text(raw.path),
  };
  const size = optionalNumber(raw.size);
  if (size !== undefined) res.size = Math.max(0, Math.round(size));
  if (typeof raw.text === 'string') res.text = raw.text;
  const ver = text(raw.version);
  if (ver.length > 0) res.version = ver;
  if (typeof raw.editable === 'boolean') res.editable = raw.editable;
  const limit = optionalNumber(raw.limit);
  if (limit !== undefined) res.limit = Math.max(0, Math.round(limit));
  const mediaMeta = parseMediaFileMeta(raw.media);
  if (mediaMeta !== undefined) {
    if (mediaMeta.name.length > 0) res.mediaName = mediaMeta.name;
    if (mediaMeta.mimeType.length > 0) res.mediaMime = mediaMeta.mimeType;
    res.mediaKind = mediaMeta.kind;
    res.mediaSize = mediaMeta.size;
    if (mediaMeta.width !== undefined) res.mediaWidth = mediaMeta.width;
    if (mediaMeta.height !== undefined) res.mediaHeight = mediaMeta.height;
  }
  return res;
}

function mapTerminals(value: unknown): HostTerminalInfo[] {
  if (!Array.isArray(value)) return [];
  const list: HostTerminalInfo[] = [];
  for (const item of value) {
    const raw = optionalObject(item);
    if (raw === undefined) continue;
    const id = text(raw.id);
    if (id.length === 0) continue;
    const info: HostTerminalInfo = {
      id,
      projectPath: text(raw.projectPath),
      shell: text(raw.shell),
      title: text(raw.title),
      busy: raw.busy === true,
    };
    const exitCode = optionalNumber(raw.exitCode);
    if (exitCode !== undefined) info.exitCode = Math.round(exitCode);
    const sessionId = text(raw.sessionId);
    if (sessionId.length > 0) info.sessionId = sessionId;
    const givenName = text(raw.name);
    if (givenName.length > 0) info.givenName = givenName;
    list.push(info);
  }
  return list;
}

function mapMobileDevices(value: unknown): HostMobileDevice[] {
  if (!Array.isArray(value)) return [];
  const list: HostMobileDevice[] = [];
  for (const item of value) {
    const raw = optionalObject(item);
    if (raw === undefined) continue;
    const id = text(raw.id);
    if (id.length === 0) continue;
    const device: HostMobileDevice = {
      id,
      name: text(raw.name) || id,
      platform: text(raw.platform) || 'other',
      state: text(raw.state) || 'shutdown',
      kind: text(raw.kind) || 'simulator',
    };
    const held = optionalObject(raw.held);
    const sessionId = text(raw.sessionId) || text(held?.sessionId);
    if (sessionId.length > 0) device.sessionId = sessionId;
    list.push(device);
  }
  return list;
}

function mapModelRequestsOverview(value: unknown): ModelRequestsOverviewData | null {
  if (value === null || value === undefined) return null;
  const raw = optionalObject(value);
  if (raw === undefined) return null;
  const tokens = optionalObject(raw.tokens);
  const overview: ModelRequestsOverviewData = { source: text(raw.source) };
  const requests = optionalNumber(raw.requests);
  if (requests !== undefined) overview.requests = Math.max(0, Math.round(requests));
  const costUsd = optionalNumber(raw.costUsd);
  if (costUsd !== undefined) overview.costUsd = costUsd;
  const input = optionalNumber(tokens?.input);
  if (input !== undefined) overview.input = Math.max(0, Math.round(input));
  const cacheRead = optionalNumber(tokens?.cacheRead);
  if (cacheRead !== undefined) overview.cacheRead = Math.max(0, Math.round(cacheRead));
  const cacheWrite = optionalNumber(tokens?.cacheWrite);
  if (cacheWrite !== undefined) overview.cacheWrite = Math.max(0, Math.round(cacheWrite));
  const output = optionalNumber(tokens?.output);
  if (output !== undefined) overview.output = Math.max(0, Math.round(output));
  return overview;
}

function mapModelRequestsPage(value: unknown): ModelRequestsPageData | null {
  if (value === null || value === undefined) return null;
  const raw = optionalObject(value);
  if (raw === undefined) return null;
  const turns: ModelRequestTurnGroup[] = [];
  if (Array.isArray(raw.turns)) {
    for (const turnVal of raw.turns) {
      const turn = optionalObject(turnVal);
      if (turn === undefined) continue;
      const requests: ModelRequestSummaryItem[] = [];
      if (Array.isArray(turn.requests)) {
        for (const reqVal of turn.requests) {
          const req = optionalObject(reqVal);
          if (req === undefined) continue;
          const tokens = optionalObject(req.tokens);
          const actions: ModelRequestActionItem[] = [];
          if (Array.isArray(req.actions)) {
            for (const actVal of req.actions) {
              const act = optionalObject(actVal);
              if (act !== undefined) {
                actions.push({ kind: text(act.kind), label: text(act.label), count: Math.max(1, Math.round(number(act.count, 1))) });
              }
            }
          }
          const item: ModelRequestSummaryItem = {
            id: text(req.id),
            turnId: text(req.turnId),
            status: text(req.status) || 'done',
            records: Math.max(0, Math.round(number(req.records))),
            raw: text(req.raw),
            actions,
          };
          const sentAt = optionalNumber(req.sentAt);
          if (sentAt !== undefined) item.sentAt = sentAt;
          const endedAt = optionalNumber(req.endedAt);
          if (endedAt !== undefined) item.endedAt = endedAt;
          const model = text(req.model);
          if (model.length > 0) item.model = model;
          const stop = text(req.stop);
          if (stop.length > 0) item.stop = stop;
          const err = text(req.error);
          if (err.length > 0) item.error = err;
          const input = optionalNumber(tokens?.input);
          if (input !== undefined) item.input = Math.max(0, Math.round(input));
          const cacheRead = optionalNumber(tokens?.cacheRead);
          if (cacheRead !== undefined) item.cacheRead = Math.max(0, Math.round(cacheRead));
          const cacheWrite = optionalNumber(tokens?.cacheWrite);
          if (cacheWrite !== undefined) item.cacheWrite = Math.max(0, Math.round(cacheWrite));
          const output = optionalNumber(tokens?.output);
          if (output !== undefined) item.output = Math.max(0, Math.round(output));
          const reasoning = optionalNumber(tokens?.reasoning);
          if (reasoning !== undefined) item.reasoning = Math.max(0, Math.round(reasoning));
          requests.push(item);
        }
      }
      const group: ModelRequestTurnGroup = {
        id: text(turn.id),
        prompt: text(turn.prompt),
        requests,
      };
      const idx = optionalNumber(turn.index);
      if (idx !== undefined) group.index = Math.round(idx);
      const startedAt = optionalNumber(turn.startedAt);
      if (startedAt !== undefined) group.startedAt = startedAt;
      turns.push(group);
    }
  }
  const page: ModelRequestsPageData = { source: text(raw.source), turns };
  const before = text(raw.before);
  if (before.length > 0) page.before = before;
  return page;
}

function sequence(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('Invalid protocol sequence');
  }
  return value;
}

function contentText(value: unknown): string {
  if (value === undefined || value === null) return '';
  return array(value).map((item: unknown): string => {
    const part = object(item);
    if (part.type === 'text') return text(part.text);
    if (part.type === 'command') return text(part.text);
    if (part.type === 'markdown') return text(part.markdown);
    return '';
  }).filter((part: string): boolean => part.length > 0).join('\n');
}

function matchesImageType(bytes: Uint8Array, mime: string): boolean {
  if (bytes.length < 12) return false;
  if (mime === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  let header = '';
  for (let i = 0; i < 12; i++) header += String.fromCharCode(bytes[i]);
  if (mime === 'image/png') return header.startsWith('\x89PNG\r\n\x1a\n');
  if (mime === 'image/gif') return header.startsWith('GIF87a') || header.startsWith('GIF89a');
  return mime === 'image/webp' && header.startsWith('RIFF') && header.endsWith('WEBP');
}

function attachmentRecord(value: unknown): AttachmentRecord {
  const raw = object(value);
  for (const field of ['id', 'type', 'name']) {
    if (typeof raw[field] !== 'string' || text(raw[field]).trim().length === 0) {
      throw new Error(`Invalid attachment ${field}`);
    }
  }
  for (const field of ['uri', 'mimeType', 'sent', 'thumb', 'blob']) {
    if (raw[field] != null && typeof raw[field] !== 'string') throw new Error(`Invalid attachment ${field}`);
  }
  if (raw.size != null && (typeof raw.size !== 'number' || !Number.isSafeInteger(raw.size) || raw.size < 0)) {
    throw new Error('Invalid attachment size');
  }
  return { ...raw } as unknown as AttachmentRecord;
}

function attachmentRecords(value: unknown): AttachmentRecord[] {
  if (!Array.isArray(value)) return [];
  const attachments: AttachmentRecord[] = [];
  for (const item of value) {
    const part = optionalObject(item);
    const ref = part?.type === 'ref' ? optionalObject(part.ref) : part;
    if (ref?.kind === 'attachment') attachments.push(attachmentRecord(ref.attachment));
  }
  return attachments;
}

function normalizeBase64(raw: string): string {
  const cleaned = raw.trim().replace(/-/g, '+').replace(/_/g, '/');
  const rem = cleaned.length % 4;
  if (rem === 0) return cleaned;
  return cleaned + '='.repeat(4 - rem);
}

function thumbSource(attachment: WireObject | undefined): string | undefined {
  const thumb = text(attachment?.thumb);
  return thumb.length <= 12000100 && /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(thumb) ? thumb : undefined;
}

function imageBlobRefs(value: unknown): ImageBlobRef[] {
  if (!Array.isArray(value)) return [];
  const refs: ImageBlobRef[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const part = optionalObject(item);
    const ref = part?.type === 'ref' ? optionalObject(part.ref) : part;
    if (ref === undefined) continue;
    if (ref.kind === 'attachment') {
      const att = optionalObject(ref.attachment);
      const blob = text(att?.blob);
      const mimeType = text(att?.mimeType) || 'image/png';
      if (blob.length > 0 && mimeType.startsWith('image/') && !seen.has(blob)) {
        seen.add(blob);
        const thumb = thumbSource(att);
        refs.push(thumb === undefined ? { hash: blob, mimeType } : { hash: blob, mimeType, thumb });
      }
      continue;
    }
    if ((ref.kind ?? ref.type) !== 'image') continue;
    const blob = text(ref.blob) || text(ref.hash);
    const mimeType = text(ref.mimeType) || 'image/png';
    if (blob.length > 0 && !seen.has(blob)) {
      seen.add(blob);
      refs.push({ hash: blob, mimeType });
    }
  }
  return refs;
}

function parseToolInputDigest(value: unknown): ToolInputDigest | undefined {
  const raw = optionalObject(value);
  if (raw === undefined) return undefined;
  const size = optionalNumber(raw.size);
  const lines = optionalNumber(raw.lines);
  if (size === undefined) return undefined;
  return { size: Math.max(0, Math.round(size)), lines: Math.max(0, Math.round(lines ?? 0)) };
}

function parseToolContentDigests(value: unknown): ToolContentDigest[] {
  if (!Array.isArray(value)) return [];
  const out: ToolContentDigest[] = [];
  for (const item of value) {
    const block = optionalObject(item);
    if (block === undefined || block.type !== 'digest') continue;
    const rawOf = text(block.of);
    const ofKind: 'markdown' | 'diff' | 'other' = rawOf === 'markdown' ? 'markdown' : rawOf === 'diff' ? 'diff' : 'other';
    out.push({
      of: ofKind,
      size: Math.max(0, Math.round(number(block.size, 0))),
      lines: optionalNumber(block.lines) !== undefined ? Math.max(0, Math.round(number(block.lines, 0))) : undefined,
      path: text(block.path) || undefined,
      added: optionalNumber(block.added) !== undefined ? Math.max(0, Math.round(number(block.added, 0))) : undefined,
      removed: optionalNumber(block.removed) !== undefined ? Math.max(0, Math.round(number(block.removed, 0))) : undefined,
    });
  }
  return out;
}

function imageSources(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const images: string[] = [];
  for (const item of value) {
    const part = optionalObject(item);
    const ref = part?.type === 'ref' ? optionalObject(part.ref) : part;
    if (ref?.kind === 'attachment') {
      const thumb = thumbSource(optionalObject(ref.attachment));
      if (thumb !== undefined) images.push(thumb);
      continue;
    }
    if (ref === undefined || (ref.kind ?? ref.type) !== 'image') continue;
    const mime = text(ref.mimeType);
    const data = text(ref.data);
    if (['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(mime) && data.length > 0 &&
      data.length <= 12000000 && /^[A-Za-z0-9+/]+={0,2}$/.test(data)) images.push(`data:${mime};base64,${data}`);
  }
  return images;
}

function buildDiffFile(
  path: string,
  oldText: string | undefined,
  newText: string,
  oldStart: number = 1,
  newStart: number = 1,
): DiffFile {
  const oldLines = oldText !== undefined ? oldText.split('\n') : [];
  const newLines = newText.split('\n');
  let prefix = 0;
  let suffix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix++;
  while (suffix < oldLines.length - prefix && suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]) suffix++;
  const removed = oldLines.length - prefix - suffix;
  const added = newLines.length - prefix - suffix;
  const lines: DiffLine[] = [];
  for (let index = Math.max(0, prefix - 3); index < prefix; index++) {
    lines.push({ kind: 'context', oldLine: oldStart + index, newLine: newStart + index, text: oldLines[index] });
  }
  for (let index = prefix; index < prefix + removed; index++) {
    lines.push({ kind: 'remove', oldLine: oldStart + index, text: oldLines[index] });
  }
  for (let index = prefix; index < prefix + added; index++) {
    lines.push({ kind: 'add', newLine: newStart + index, text: newLines[index] });
  }
  for (let index = 0; index < Math.min(suffix, 3); index++) {
    lines.push({ kind: 'context', oldLine: oldStart + prefix + removed + index,
      newLine: newStart + prefix + added + index, text: newLines[prefix + added + index] });
  }
  return { path, added, removed, lines };
}

function buildMultiHunkDiffFile(path: string, rawHunks: unknown[]): DiffFile {
  let totalAdded = 0;
  let totalRemoved = 0;
  const allLines: DiffLine[] = [];
  for (let i = 0; i < rawHunks.length; i++) {
    const hunk = optionalObject(rawHunks[i]);
    if (hunk === undefined) continue;
    const oldStart = Math.max(1, Math.round(optionalNumber(hunk.oldStart) ?? 1));
    const newStart = Math.max(1, Math.round(optionalNumber(hunk.newStart) ?? oldStart));
    const oldText = typeof hunk.oldText === 'string' ? hunk.oldText : undefined;
    const newText = typeof hunk.newText === 'string' ? hunk.newText : '';
    const part = buildDiffFile(path, oldText, newText, oldStart, newStart);
    const oldCount = oldText !== undefined && oldText.length > 0 ? oldText.split('\n').length : 0;
    const newCount = newText.length > 0 ? newText.split('\n').length : 0;
    if (rawHunks.length > 1 || oldStart > 1 || newStart > 1) {
      allLines.push({
        kind: 'hunk',
        text: `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`,
      });
    }
    for (let li = 0; li < part.lines.length; li++) {
      allLines.push(part.lines[li]);
    }
    totalAdded += part.added;
    totalRemoved += part.removed;
  }
  return { path, added: totalAdded, removed: totalRemoved, lines: allLines };
}

function diffs(value: unknown): DiffFile[] {
  if (!Array.isArray(value)) return [];
  const result: DiffFile[] = [];
  for (const item of value) {
    const block = object(item);
    if (block.type !== 'diff') continue;
    const path = text(block.path);
    if (Array.isArray(block.hunks) && block.hunks.length > 0) {
      result.push(buildMultiHunkDiffFile(path, block.hunks));
      continue;
    }
    const oldText = typeof block.oldText === 'string' ? block.oldText : undefined;
    const oldStart = Math.max(1, Math.round(optionalNumber(block.oldStart) ?? 1));
    const newStart = Math.max(1, Math.round(optionalNumber(block.newStart) ?? oldStart));
    result.push(buildDiffFile(path, oldText, text(block.newText), oldStart, newStart));
  }
  return result;
}

function planSteps(value: unknown): PlanStep[] {
  return array(value ?? []).map((value: unknown): PlanStep => {
    const item = object(value);
    return { title: text(item.content),
      status: item.status === 'completed' ? 'done' : item.status === 'in_progress' ? 'in_progress' : 'pending' };
  });
}

function parseContentRefs(value: unknown): ContentRefItem[] {
  if (!Array.isArray(value)) return [];
  const refs: ContentRefItem[] = [];
  for (const item of value) {
    const part = optionalObject(item);
    const ref = part?.type === 'ref' ? optionalObject(part.ref) : part;
    if (ref === undefined) continue;
    const kind = text(ref.kind);
    if (kind === 'page' && text(ref.tabId).length > 0) {
      const tabId = text(ref.tabId);
      const name = text(ref.name) || tabId;
      refs.push({ kind: 'page', id: tabId, name, token: `@page:${tabId}` });
    } else if (kind === 'terminal' && text(ref.terminalId).length > 0) {
      const terminalId = text(ref.terminalId);
      const name = text(ref.name) || terminalId;
      refs.push({ kind: 'terminal', id: terminalId, name, token: `@${name}` });
    } else if (kind === 'device' && text(ref.deviceId).length > 0) {
      const deviceId = text(ref.deviceId);
      const name = text(ref.name) || deviceId;
      refs.push({ kind: 'device', id: deviceId, name, token: `@${name}` });
    } else if (kind === 'plugin' && text(ref.pluginId).length > 0 && text(ref.source).length > 0 && text(ref.item).length > 0) {
      const itemId = text(ref.item);
      const word = text(ref.word) || itemId;
      refs.push({
        kind: 'plugin',
        id: itemId,
        name: text(ref.name) || word,
        token: `@${word}`,
        pluginId: text(ref.pluginId),
        source: text(ref.source),
        word,
      });
    }
  }
  return refs;
}

function parseRewoundContent(value: unknown): RewoundContentResult {
  return {
    text: contentText(value),
    attachments: attachmentRecords(value),
    refs: parseContentRefs(value),
  };
}

function parseDiffEntryFiles(value: unknown): DiffFile[] {
  if (!Array.isArray(value)) return [];
  const result: DiffFile[] = [];
  for (const item of value) {
    const row = optionalObject(item);
    if (row === undefined) continue;
    const filePath = text(row.path);
    if (filePath.length === 0) continue;
    if (Array.isArray(row.edits)) {
      for (const eVal of row.edits) {
        const eObj = optionalObject(eVal);
        if (eObj === undefined) continue;
        const oldText = typeof eObj.oldText === 'string' ? eObj.oldText : undefined;
        result.push(buildDiffFile(filePath, oldText, text(eObj.newText)));
      }
    } else if (typeof row.newText === 'string' || typeof row.oldText === 'string') {
      const oldText = typeof row.oldText === 'string' ? row.oldText : undefined;
      result.push(buildDiffFile(filePath, oldText, text(row.newText)));
    }
  }
  return result;
}

function parseStarState(value: unknown): GitHubStarState | undefined {
  const raw = optionalObject(value);
  if (raw === undefined) return undefined;
  const gh = optionalObject(raw.gh);
  const account = text(gh?.account) || undefined;
  return {
    ghInstalled: gh?.installed === true,
    ghAccount: account,
    starred: raw.starred === true,
    dismissed: raw.dismissed === true,
    opened: raw.opened === true,
    checkedAt: optionalNumber(raw.checkedAt),
  };
}

function parseSessionRewound(value: unknown): SessionRewound | undefined {
  const raw = optionalObject(value);
  if (raw === undefined) return undefined;
  const turns = Math.max(0, Math.round(number(raw.turns, 0)));
  const entryId = text(raw.entryId);
  if (turns <= 0 && entryId.length === 0) return undefined;
  return { turns, entryId };
}

function parseAccountAttachResult(value: unknown): AccountAttachResult {
  const raw = optionalObject(value);
  const status = text(raw?.status);
  if (status !== 'attached' && status !== 'already_signed_in' && status !== 'other_account' && status !== 'unsupported') {
    throw new Error('Invalid account.attach result');
  }
  const result: AccountAttachResult = { status };
  const accountId = text(raw?.accountId);
  if (accountId.length > 0) result.accountId = accountId;
  const clientId = text(raw?.clientId);
  if (clientId.length > 0) result.clientId = clientId;
  return result;
}

function parsePluginRefs(value: unknown): PluginRefSource[] {
  const raw = optionalObject(value);
  const list = raw !== undefined && Array.isArray(raw.plugins) ? raw.plugins : Array.isArray(value) ? value : [];
  const sources: PluginRefSource[] = [];
  for (const item of list) {
    const row = optionalObject(item);
    if (row === undefined) continue;
    const pluginId = text(row.pluginId);
    if (pluginId.length === 0) continue;
    const mentions: PluginMentionDecl[] = [];
    if (Array.isArray(row.mentions)) {
      for (const mVal of row.mentions) {
        const mObj = optionalObject(mVal);
        if (mObj === undefined) continue;
        const mName = text(mObj.name);
        if (mName.length === 0) continue;
        mentions.push({
          name: mName,
          title: text(mObj.title) || mName,
          placeholder: text(mObj.placeholder) || undefined,
        });
      }
    }
    sources.push({
      pluginId,
      name: text(row.name) || pluginId,
      title: text(row.title) || text(row.name) || pluginId,
      icon: text(row.icon) || undefined,
      mentions,
      links: Array.isArray(row.links) ? parsePluginLinks(row.links) : [],
    });
  }
  return sources;
}

function parsePluginMentionSearch(value: unknown): PluginMentionSearchResult {
  const raw = optionalObject(value);
  if (raw === undefined || raw.ok !== true) {
    const err = optionalObject(raw?.error);
    return {
      ok: false,
      items: [],
      truncated: false,
      errorCode: text(err?.code) || 'failed',
      errorDetail: text(err?.detail) || undefined,
    };
  }
  const items: PluginMentionItem[] = [];
  if (Array.isArray(raw.items)) {
    for (const iVal of raw.items) {
      const iObj = optionalObject(iVal);
      if (iObj === undefined) continue;
      const id = text(iObj.id);
      const title = text(iObj.title);
      if (id.length === 0 || title.length === 0) continue;
      items.push({
        id,
        title,
        subtitle: text(iObj.subtitle) || undefined,
        end: text(iObj.end) || undefined,
        icon: text(iObj.icon) || undefined,
        word: text(iObj.word) || undefined,
      });
    }
  }
  return { ok: true, items, truncated: raw.truncated === true };
}

function mapEntry(raw: WireObject, sessionId: string, registerSideEffects: boolean = true): ThreadEntry | null {
  const id = identifier(raw.id);
  const createdAt = number(raw.at);
  if (raw.kind === 'user' || raw.kind === 'session_message') {
    if (raw.approval === true) return null;
    const refs = parseContentRefs(raw.content);
    const carriedRefs = parseCarriedContentRefs(raw.content, sessionId, id);
    const fromObj = optionalObject(raw.from);
    const senderId = text(raw.senderId);
    const fromSessionId = text(fromObj?.sessionId) || senderId || (raw.from != null ? 'external' : undefined);
    const fromSessionTitle = text(fromObj?.title) || undefined;
    const fromSessionReport = fromObj?.report === true ? true : undefined;
    const fromSessionEnded = parseFromSessionEnded(fromObj);
    const fromBotObj = optionalObject(fromObj?.bot);
    const fromBot: FromBotInfo | undefined = fromBotObj !== undefined
      ? { id: text(fromBotObj.id), name: text(fromBotObj.name) }
      : undefined;
    let singleTextPart: boolean | undefined;
    if (Array.isArray(raw.content)) {
      const nonAttachments: unknown[] = [];
      for (let i = 0; i < raw.content.length; i++) {
        const part = optionalObject(raw.content[i]);
        if (part?.type === 'ref' && optionalObject(part.ref)?.kind === 'attachment') continue;
        nonAttachments.push(raw.content[i]);
      }
      singleTextPart = nonAttachments.length === 1 && optionalObject(nonAttachments[0])?.type === 'text';
    }
    const blobs = imageBlobRefs(raw.content);
    const bodyText = contentText(raw.content);
    const kettuEv = parseFromKettuEvent(raw, bodyText);
    if (kettuEv !== undefined && registerSideEffects) {
      registerKettuEvent(id, kettuEv);
    }
    return {
      id,
      kind: raw.kind === 'session_message' ? 'session_message' : 'user',
      createdAt,
      text: bodyText,
      steered: raw.steered === true,
      fromSessionId,
      fromSessionTitle,
      fromSessionReport,
      fromSessionEnded,
      fromBot,
      fromHandoff: parseFromHandoff(fromObj?.handoff),
      singleTextPart,
      kettu: raw.kettu === true ? true : undefined,
      kettuEvent: kettuEv,
      images: imageSources(raw.content),
      imageBlobs: blobs.length > 0 ? blobs : undefined,
      attachments: attachmentRecords(raw.content),
      refs: refs.length > 0 ? refs : undefined,
      carriedRefs: carriedRefs.length > 0 ? carriedRefs : undefined,
    };
  }
  if (raw.kind === 'agent' || raw.kind === 'thought') {
    const blobs = imageBlobRefs(raw.attachments);
    const carriedRefs = parseCarriedContentRefs(raw.attachments, sessionId, id);
    return { id, kind: raw.kind === 'agent' ? 'assistant' : 'thought', createdAt,
      text: text(raw.markdown), streaming: raw.streaming === true, durationMs: number(raw.durationMs) || undefined,
      images: imageSources(raw.attachments),
      imageBlobs: blobs.length > 0 ? blobs : undefined,
      attachments: attachmentRecords(raw.attachments),
      carriedRefs: carriedRefs.length > 0 ? carriedRefs : undefined };
  }
  if (raw.kind === 'tool') {
    const category = (['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch'].includes(text(raw.toolKind))
      ? raw.toolKind : 'other') as ToolKind;
    const input = text(raw.rawInput);
    let params: WireObject | undefined;
    if (input.startsWith('{')) {
      try { params = optionalObject(JSON.parse(input)); } catch { /* Tool input can be plain text. */ }
    }
    const output = contentText(raw.content);
    const locations = Array.isArray(raw.locations) ? raw.locations : [];
    // What the computer sent as the command, and nothing else, is the command: neither a path nor the
    // agent's description of the call stands in for it.
    const command = category === 'execute' ? commandOfInput(input) || text(raw.command)
      : text(params?.command) || text(params?.cmd) || text(raw.command);
    const sshBuiltIn = parseSshBuiltInTool(text(raw.title), input);
    const target = (sshBuiltIn !== null && sshBuiltIn.summary.length > 0 ? sshBuiltIn.summary : '') ||
      command || text(optionalObject(locations[0])?.path) || text(params?.file_path) ||
      text(params?.path) || text(params?.query) || text(params?.pattern) || text(params?.url) ||
      (category === 'execute' ? '' : text(raw.description));
    const detail = diffs(raw.content);
    const toolStatus: ToolStatus = raw.status === 'completed' ? 'done' :
      raw.status === 'failed' ? 'error' : raw.status === 'cancelled' ? 'cancelled' :
        raw.status === 'pending' ? 'pending' : 'running';
    const locationPaths: string[] = [];
    for (const locVal of locations) {
      const locPath = text(optionalObject(locVal)?.path);
      if (locPath.length > 0) locationPaths.push(locPath);
    }
    const rawInputDigest = parseToolInputDigest(raw.rawInputDigest);
    const permission = optionalObject(raw.permission);
    const answered = optionalObject(raw.permissionResult);
    const askedElicitation = parseAskedElicitation(raw.elicitation);
    const questionEnd = parseQuestionEnd(raw.questionEnd);
    if (questionEnd !== undefined && permission === undefined && answered === undefined) {
      const ended: AgentQuestion = {
        requestId: id,
        sessionId,
        title: text(raw.title) || undefined,
        prompt: questionFirstLine(text(raw.question)) || text(raw.title),
        multiSelect: false,
        choices: [],
        selectedIds: [],
        submitted: true,
        resultKind: text(raw.permissionResult) || undefined,
        questionEnd,
      };
      return { id, kind: 'question', createdAt, question: ended };
    }
    if (permission !== undefined || answered !== undefined || typeof raw.permissionResult === 'string') {
      const requestId = text(permission?.requestId) || id;
      const answeredDevice = parseFromDevice(answered?.device);
      const answeredNote = text(answered?.note) || undefined;
      const answeredFields = parseAnsweredFields(answered?.fields);
      const resultKind = typeof raw.permissionResult === 'string'
        ? raw.permissionResult
        : text(answered?.kind) || undefined;
      const resolvedOptionId = raw.permissionResult != null
        ? text(answered?.optionId) || text(raw.permissionResult) || (resultKind ?? 'answered')
        : undefined;
      if (answered !== undefined && Array.isArray(answered.questions)) {
        const results = answered.questions.map((value: unknown): QuestionResult => {
          const item = object(value);
          return { question: text(item.question), answer: typeof item.answer === 'string' ? item.answer : undefined,
            answered: item.answered === true };
        });
        const answeredQuestion: AgentQuestion = {
          requestId,
          sessionId,
          title: text(raw.title) || undefined,
          prompt: results[0]?.question ?? text(raw.question) ?? text(raw.title),
          multiSelect: false,
          choices: [],
          selectedIds: [],
          submitted: true,
          answeredQuestions: results,
          answeredDevice,
          resultKind,
        };
        return { id, kind: 'question', createdAt, questionResults: results, question: answeredQuestion };
      }
      const questions = array(permission?.questions ?? []);
      if (questions.length > 0) {
        const prompts = questions.map((value: unknown): QuestionPrompt => {
          const row = object(value);
          return {
            header: text(row.header) || undefined,
            prompt: text(row.question) || text(row.header),
            multiSelect: row.multiSelect === true,
            allowsText: row.allowsText === true,
            secret: row.secret === true,
            choices: array(row.options ?? []).map((choice: unknown, index: number): QuestionChoice => {
              const option = object(choice);
              return { id: String(index), label: text(option.label), description: text(option.description) || undefined };
            }),
          };
        });
        const first = prompts[0];
        const question: AgentQuestion = {
          requestId,
          sessionId,
          title: text(raw.title) || undefined,
          header: first.header,
          prompt: first.prompt,
          multiSelect: first.multiSelect,
          choices: first.choices,
          allowsText: first.allowsText,
          secret: first.secret,
          selectedIds: [],
          submitted: raw.permissionResult != null,
          prompts,
          answeredDevice,
          resultKind,
        };
        return { id, kind: 'question', createdAt, question };
      }
      const pendingPlanObj = optionalObject(permission?.plan);
      const pendingPlan = pendingPlanObj !== undefined
        ? { markdown: text(pendingPlanObj.markdown), previous: typeof pendingPlanObj.previous === 'string' ? pendingPlanObj.previous : undefined }
        : undefined;
      const planVersion = optionalNumber(raw.planVersion);
      const mcpTool = parseMcpToolRef(permission?.mcpTool);
      const displayMcpTool = parseMcpToolRef(permission?.displayMcpTool);
      const elicitation = parsePendingElicitation(permission?.elicitation);
      const isElicitation = elicitation !== undefined && elicitation.kind !== 'other' || askedElicitation !== undefined;
      const entry: ThreadEntry = {
        id,
        kind: isElicitation ? 'elicitation' : 'permission',
        createdAt,
        permission: {
          requestId,
          sessionId,
          toolKind: category,
          title: text(raw.title),
          titleMessage: parseHostMessage(raw.titleTemplate),
          summary: pendingPlan?.markdown || text(raw.question) || text(raw.description),
          mustAsk: permission?.mustAsk === true || undefined,
          clippedDetails: parseClippedDetails(raw.clippedDetails ?? permission?.clippedDetails),
          risk: parsePermissionRisk(permission?.risk),
          risky: typeof permission?.risky === 'boolean' ? permission.risky : undefined,
          reason: text(permission?.reason) || undefined,
          texts: raw.permissionResult == null ? parseRequestTexts(raw.content) : undefined,
          hasOtherContent: hasOtherRequestContent(raw.content) || undefined,
          command: permissionCommandOf(category, text(raw.title), input || text(raw.command), mcpTool ?? displayMcpTool),
          commandPreview: text(permission?.commandPreview) || undefined,
          commandInput: text(raw.commandInput) || undefined,
          filePath: locationPaths[0],
          locationPaths: locationPaths.length > 0 ? locationPaths : undefined,
          mcpTool,
          displayMcpTool,
          rawInput: input || undefined,
          rawInputDigest: input.length === 0 ? rawInputDigest : undefined,
          description: text(raw.description) || undefined,
          questionText: text(raw.question) || undefined,
          hasPromptDetails: text(raw.label).length > 0 || permission?.questions != null || raw.question != null ||
            raw.commandInput != null || permission?.commandPreview != null || array(raw.content ?? []).length > 0 || undefined,
          diff: detail[0],
          diffs: detail.length > 0 ? detail : undefined,
          toolOutput: output || undefined,
          toolStatus,
          plan: pendingPlan,
          planVersion: planVersion !== undefined ? Math.round(planVersion) : undefined,
          elicitation,
          askedElicitation,
          actionKind: category === 'execute' ? 'execute' : category === 'edit' ? 'edit' : 'review',
          options: array(permission?.options ?? []).map((value: unknown): PermissionOption => {
            const option = object(value);
            const kind = text(option.kind);
            return {
              optionId: identifier(option.id),
              label: text(option.name) || text(option.id),
              kind,
              description: text(option.description) || undefined,
              preferred: option.preferred === true ? true : undefined,
              tone: kind.startsWith('reject') ? 'danger' : kind === 'allow_once' || option.preferred === true ? 'primary' : 'secondary',
              takesNote: option.note === true,
              ruleMeta: parsePermissionRuleMeta(option.ruleMeta),
              labelMessage: parseHostMessage(option.nameTemplate),
              descriptionMessage: parseHostMessage(option.descriptionTemplate),
            };
          }),
          resolvedOptionId,
          resultKind,
          resultLabel: text(answered?.name) || undefined,
          resultMessage: parseHostMessage(answered?.nameTemplate),
          answeredNote,
          answeredDevice,
          answeredFields,
        },
      };
      // A present but unreadable field must not look like an older host that sent no context.
      if (raw.commandInput != null && entry.permission && entry.permission.commandInput === undefined) {
        entry.permission.commandInput = '';
      }
      return entry;
    }
    const workflowSuggestionId = extractWorkflowSuggestionId(raw, output);
    const contentDigests = parseToolContentDigests(raw.content);
    const digestedDiffPaths: string[] = [];
    if (Array.isArray(raw.digestedDiffPaths)) {
      for (const p of raw.digestedDiffPaths) {
        const s = text(p);
        if (s.length > 0) digestedDiffPaths.push(s);
      }
    }
    for (const d of contentDigests) {
      if (d.of === 'diff' && d.path !== undefined && d.path.length > 0 && !digestedDiffPaths.includes(d.path)) {
        digestedDiffPaths.push(d.path);
      }
    }
    const digested = (input.length === 0 && rawInputDigest !== undefined) || contentDigests.length > 0;
    const toolBlobs = imageBlobRefs(raw.content);
    const toolCarried = parseCarriedContentRefs(raw.content, sessionId, id);
    const toolTitle = text(raw.title);
    const stepCheckKind = (toolStatus === 'done' || toolStatus === 'error')
      ? stepCheckKindOfTitle(toolTitle)
      : undefined;
    if (stepCheckKind !== undefined) {
      const checkData = parseStepCheckFromRawTool(
        stepCheckKind,
        toolStatus === 'error',
        input,
        raw.structured ?? raw.structuredContent,
        output,
      );
      if (registerSideEffects) registerStepCheckData(id, checkData);
    }
    return {
      id, kind: 'tool', createdAt,
      workflowSuggestionId,
      tool: {
        id, name: toolTitle, summary: text(raw.description),
        status: toolStatus,
        category, target, rawInput: input, output, diffs: detail,
        locations: locationPaths.length > 0 ? locationPaths : undefined,
        digestedDiffPaths: digestedDiffPaths.length > 0 ? digestedDiffPaths : undefined,
        rawInputDigest,
        contentDigests: contentDigests.length > 0 ? contentDigests : undefined,
        digested: digested ? true : undefined,
        images: imageSources(raw.content),
        imageBlobs: toolBlobs.length > 0 ? toolBlobs : undefined,
        carriedRefs: toolCarried.length > 0 ? toolCarried : undefined,
      },
    };
  }
  if (raw.kind === 'diff') {
    const diffFiles = parseDiffEntryFiles(raw.files);
    if (diffFiles.length === 0) return null;
    return { id, kind: 'diff', createdAt, diffFiles };
  }
  if (raw.kind === 'takeover') {
    const agentId = text(raw.agentId);
    const takeover: TakeoverEntry = {
      id,
      agentId,
      turns: Math.max(0, Math.round(number(raw.turns, 0))),
      omitted: Math.max(0, Math.round(number(raw.omitted, 0))),
      carried: text(raw.carried),
      summarize: raw.summarize === true,
    };
    return { id, kind: 'takeover', createdAt, takeover };
  }
  if (raw.kind === 'plan') {
    return { id, kind: 'plan', createdAt, planSteps: planSteps(raw.items) };
  }
  if (raw.kind === 'notice') {
    const noticeTitle = text(raw.title) || undefined;
    const noticeDescription = text(raw.description) || undefined;
    const noticeCause = text(raw.cause) || undefined;
    const noticeAfter = text(raw.after) || undefined;
    const entry: ThreadEntry = {
      id,
      kind: 'notice',
      createdAt,
      text: [noticeTitle ?? '', noticeDescription ?? ''].filter(Boolean).join('\n'),
      noticeTitle,
      noticeDescription,
      noticeMessages: parseNoticeMessages(raw),
      noticeCause,
      retryTurnId: text(raw.retryTurnId) || undefined,
      noticeAfter,
      severity: raw.severity === 'warning' || raw.severity === 'error' ? raw.severity : 'info',
    };
    if (raw.dismissed === true) entry.dismissed = true;
    const mcpServer = parseNoticeMcpServer(raw.mcpServer);
    if (mcpServer !== undefined) entry.mcpServer = mcpServer;
    if (raw.backgroundEnded === true) entry.backgroundEnded = true;
    return entry;
  }
  if (raw.kind === 'compaction') {
    const rawStatus = text(raw.status);
    const status: CompactionStatus =
      rawStatus === 'in_progress' || rawStatus === 'failed' || rawStatus === 'cancelled'
        ? rawStatus
        : 'completed';
    const rawTrigger = text(raw.trigger);
    const compaction: CompactionEntry = rawTrigger.length > 0 ? { status, trigger: rawTrigger } : { status };
    return {
      id,
      kind: 'compaction',
      createdAt,
      text: text(raw.summary),
      streaming: status === 'in_progress',
      compaction,
    };
  }
  if (raw.kind === 'turn_end') return { id, kind: 'turn_end', createdAt, stopReason: text(raw.stopReason),
    durationMs: number(raw.durationMs), turnUsed: optionalNumber(raw.used) };
  if (raw.kind === 'subagent' || raw.kind === 'session_started') {
    const childSessionId = text(raw.sessionId);
    const title = text(raw.title) || undefined;
    const subagent: SubagentEntryInfo | undefined = childSessionId.length > 0 ? {
      sessionId: childSessionId,
      startedSession: raw.kind === 'session_started',
      title,
    } : undefined;
    return { id, kind: 'subagent', createdAt, text: title || childSessionId, subagent };
  }
  if (raw.kind === 'memory' || raw.kind === 'memory_write') {
    const memoryWrite = parseMemoryWriteEntry(raw);
    return { id, kind: 'memory', createdAt, text: text(raw.summary) || text(raw.title) || (memoryWrite?.title ?? ''), memoryWrite };
  }
  if (raw.kind === 'device_access') {
    const deviceAccess = parseDeviceAccessEntry(raw);
    if (deviceAccess !== undefined) return { id, kind: 'device_access', createdAt, deviceAccess };
  }
  if (raw.kind === 'project_mcp') {
    const projectMcp = parseProjectMcpEntry(raw);
    if (projectMcp !== undefined) return { id, kind: 'project_mcp', createdAt, projectMcp };
  }
  if (raw.kind === 'project_hooks') {
    const projectHooks = parseProjectHooksEntry(raw);
    if (projectHooks !== undefined) return { id, kind: 'project_hooks', createdAt, projectHooks };
  }
  if (raw.kind === 'extension_change') {
    const extensionChange = parseExtensionChangeEntry(raw);
    if (extensionChange !== undefined) return { id, kind: 'extension_change', createdAt, extensionChange };
  }
  if (raw.kind === 'mcp_change') {
    const mcpChange = parseMcpChangeEntry(raw);
    if (mcpChange !== undefined) return { id, kind: 'mcp_change', createdAt, mcpChange };
  }
  if (raw.kind === 'browser_origin' || raw.kind === 'computer_app' || raw.kind === 'computer_setup') {
    const hostRequest = parseHostRequestEntry(text(raw.kind), raw);
    if (hostRequest !== undefined) return { id, kind: 'host_request', createdAt, hostRequest };
  }
  if (raw.kind === 'control_ask') {
    const controlAsk = parseControlAskEntry(raw);
    if (controlAsk !== undefined) return { id, kind: 'control_ask', createdAt, controlAsk };
  }
  if (raw.kind === 'control_note') {
    const controlNote = parseControlNoteEntry(raw);
    if (controlNote !== undefined) return { id, kind: 'control_note', createdAt, controlNote };
  }
  if (raw.kind === 'settings_change') {
    const settingsChange = parseSettingsChangeEntry(raw);
    if (settingsChange !== undefined) return { id, kind: 'settings_change', createdAt, settingsChange };
  }
  if (raw.kind === 'surface_access') {
    const surfaceAccess = parseSurfaceAccessEntry(raw);
    if (surfaceAccess !== undefined) return { id, kind: 'surface_access', createdAt, surfaceAccess };
  }
  if (raw.kind === 'problem_report') {
    const problemReport = parseProblemReportEntry(raw);
    if (problemReport !== undefined) return { id, kind: 'problem_report', createdAt, problemReport };
  }
  if (raw.kind === 'market_publish') {
    const marketPublish = parseMarketPublishEntry(raw);
    if (marketPublish !== undefined) return { id, kind: 'market_publish', createdAt, marketPublish };
  }
  if (raw.kind === 'plugin_denial') {
    const pluginDenial = parsePluginDenialEntry(raw);
    if (pluginDenial !== undefined) return { id, kind: 'plugin_denial', createdAt, pluginDenial };
  }
  if (raw.kind === 'genui') {
    const genUi = parseGenUiEntry(raw);
    if (genUi !== undefined) return { id, kind: 'genui', createdAt, genUi };
  }
  if (raw.kind === 'bot_dispatch') {
    const botDispatch = parseBotDispatchEntry(raw);
    if (botDispatch !== undefined) return { id, kind: 'bot_dispatch', createdAt, botDispatch };
  }
  if (raw.kind === 'bot_handoff') {
    const botHandoff = parseBotHandoffEntry(raw);
    if (botHandoff !== undefined) return { id, kind: 'bot_handoff', createdAt, botHandoff };
  }
  if (raw.kind === 'bot_change') {
    const botChange = parseBotChangeEntry(raw);
    if (botChange !== undefined) return { id, kind: 'bot_change', createdAt, botChange };
  }
  if (raw.kind === 'bot_receipt') {
    const botReceipt = parseBotReceiptEntry(raw);
    if (botReceipt !== undefined) return { id, kind: 'bot_receipt', createdAt, botReceipt };
  }
  if (raw.kind === 'bot_delivery') {
    const botDelivery = parseBotDeliveryEntry(raw);
    if (botDelivery !== undefined) return { id, kind: 'bot_delivery', createdAt, botDelivery };
  }
  if (raw.kind === 'bot_notice') {
    const botNotice = parseBotNoticeEntry(raw);
    if (botNotice !== undefined) return { id, kind: 'bot_notice', createdAt, botNotice };
  }
  if (raw.kind === 'bot_event') {
    const botEvent = parseBotEventEntry(raw);
    if (botEvent !== undefined) return { id, kind: 'bot_event', createdAt, botEvent };
  }
  if (raw.kind === 'bot_target_access') {
    const botTargetAccess = parseBotTargetAccessEntry(raw);
    if (botTargetAccess !== undefined) return { id, kind: 'bot_target_access', createdAt, botTargetAccess };
  }
  if (raw.kind === 'bot_ssh_access') {
    const botSshAccess = parseBotSshAccessEntry(raw);
    if (botSshAccess !== undefined) return { id, kind: 'bot_ssh_access', createdAt, botSshAccess };
  }
  if (raw.kind === 'ssh_access') {
    const sshAccess = parseSshAccessEntry(raw);
    if (sshAccess !== undefined) return { id, kind: 'ssh_access', createdAt, sshAccess };
  }
  if (raw.kind === 'ssh_exec') {
    const sshExec = parseSshExecEntry(raw);
    if (sshExec !== undefined) return { id, kind: 'ssh_exec', createdAt, sshExec };
  }
  if (raw.kind === 'ssh_alert') {
    const sshAlert = parseSshAlertEntry(raw);
    if (sshAlert !== undefined) return { id, kind: 'ssh_alert', createdAt, sshAlert };
  }
  if (raw.kind === 'bot_channel_reply') {
    const botChannelReply = parseBotChannelReplyEntry(raw);
    if (botChannelReply !== undefined) return { id, kind: 'bot_channel_reply', createdAt, botChannelReply };
  }
  if (raw.kind === 'bot_work_request') {
    const botWorkRequest = parseBotWorkRequestEntry(raw);
    if (botWorkRequest !== undefined) {
      botWorkRequest.step = mapEntry({
        ...raw, kind: 'tool', title: raw.toolTitle, titleTemplate: raw.toolTitleTemplate, description: raw.reason,
      }, sessionId, registerSideEffects) ?? undefined;
      const stepPerm = botWorkRequest.step?.permission;
      if (botWorkRequest.permission !== undefined && stepPerm !== undefined) {
        if (botWorkRequest.permission.diff === undefined && stepPerm.diff !== undefined) {
          botWorkRequest.permission.diff = stepPerm.diff;
        }
        if (botWorkRequest.permission.diffs === undefined && stepPerm.diffs !== undefined) {
          botWorkRequest.permission.diffs = stepPerm.diffs;
        }
      }
      return { id, kind: 'bot_work_request', createdAt, botWorkRequest };
    }
  }
  if (raw.kind === 'routine_change') {
    const routineChange = parseRoutineChangeEntry(raw);
    if (routineChange !== undefined) return { id, kind: 'routine_change', createdAt, routineChange };
  }
  if (raw.kind === 'task_delivery') {
    const taskDelivery = parseTaskDeliveryEntry(raw);
    if (taskDelivery !== undefined) return { id, kind: 'task_delivery', createdAt, taskDelivery };
  }
  if (raw.kind === 'artifact') {
    const artifactEntry = parseArtifactThreadEntry(raw);
    if (artifactEntry !== undefined) {
      return { id, kind: 'artifact', createdAt, text: artifactEntry.title, artifactEntry };
    }
  }
  if (raw.kind === 'git') {
    const gitEntry = parseGitThreadEntry(raw);
    if (gitEntry !== undefined) {
      return { id, kind: 'git', createdAt, gitEntry };
    }
    return null;
  }
  if (raw.kind === 'remote_delegation') {
    const remoteDelegation = parseRemoteDelegationEntry(raw);
    if (remoteDelegation !== undefined) {
      return { id, kind: 'remote_delegation', createdAt, remoteDelegation };
    }
  }
  if (raw.kind === 'file_access') {
    const fileAccess = parseFileAccessEntry(raw);
    if (fileAccess !== undefined) {
      return { id, kind: 'file_access', createdAt, fileAccess };
    }
  }
  if (raw.kind === 'decision') {
    const decision = parseDecisionEntry(raw);
    if (decision !== undefined) {
      if (registerSideEffects) registerDecisionEntry(id, decision);
      return { id, kind: 'decision', createdAt, decision };
    }
  }
  if (raw.kind === 'swarm_receipt') {
    const receipt = parseSwarmReceiptEntry(raw);
    if (receipt !== undefined) {
      if (registerSideEffects) registerSwarmReceiptEntry(id, receipt);
      return { id, kind: 'swarm_receipt', createdAt, swarmReceipt: receipt };
    }
  }
  if (raw.kind === 'ref') {
    const carriedRefs = parseCarriedContentRefs([raw], sessionId, id);
    if (carriedRefs.length > 0) {
      return { id, kind: 'ref', createdAt, carriedRefs };
    }
  }
  const unknownKind = text(raw.kind);
  if (unknownKind.length > 0) {
    if (registerSideEffects) registerUnknownEntryKind(id, unknownKind);
    return { id, kind: 'unsupported', createdAt, text: unknownEntryMarker(unknownKind) };
  }
  return null;
}

export function configOptions(value: unknown): SessionConfig[] {
  return array(value ?? []).map((value: unknown): SessionConfig => {
    const option = object(value);
    const pending = parsePendingConfig(option.pending);
    const parsed: SessionConfig = { id: identifier(option.id), category: text(option.category), name: text(option.name),
      description: text(option.description) || undefined, type: text(option.type) || undefined,
      idleOnly: option.idleOnly === true,
      defaultValue: typeof option.defaultValue === 'boolean' ? option.defaultValue : option.defaultValue === null ? null : undefined,
      value: typeof option.value === 'boolean' ? option.value : text(option.value),
      choices: array(option.choices ?? []).map((choice: unknown): ConfigChoice => {
        const item = object(choice);
        return { value: text(item.value), name: text(item.name), group: text(item.group) || undefined,
          description: text(item.description) || undefined, modelId: text(item.modelId) || undefined,
          shownAs: text(item.shownAs) || undefined,
          nameMessage: parseHostMessage(item.nameTemplate), descriptionMessage: parseHostMessage(item.descriptionTemplate) };
      }) };
    if (pending !== undefined) parsed.pending = pending;
    return parsed;
  });
}

function appendOutput(entry: WireObject, delta: string): WireObject {
  if (entry.kind !== 'tool') throw new Error('Output patch requires a tool entry');
  const content = array(entry.content ?? []).map(object);
  const last = content[content.length - 1];
  let previous = '';
  if (last?.type === 'markdown') {
    previous = text(last.markdown);
    const fence = previous.match(/^(`{3,})\n([\s\S]*)\n\1$/);
    if (fence !== null) previous = fence[2];
    if (last.trailingNewline === true) previous += '\n';
    content.pop();
  }
  let output = previous + delta;
  if (output.length > 65536) output = '…\n' + output.slice(-65536);
  let maxTicks = 2;
  for (const line of output.split('\n')) {
    const prefix = /^`+/.exec(line);
    if (prefix !== null) maxTicks = Math.max(maxTicks, prefix[0].length);
  }
  const ticks = '`'.repeat(maxTicks + 1);
  const markdown = ticks + '\n' + output.replace(/\n$/, '') + '\n' + ticks;
  content.push({ type: 'markdown', markdown, trailingNewline: output.endsWith('\n') });
  return { ...entry, content };
}

function sameWireObject(a: WireObject, b: WireObject): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (let i = 0; i < aKeys.length; i++) {
    const key = aKeys[i];
    if (!Object.prototype.hasOwnProperty.call(b, key) || a[key] !== b[key]) return false;
  }
  return true;
}

function findEntryIndexFromEnd(entries: WireObject[], id: string): number {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].id === id) return i;
  }
  return -1;
}

function applyBatch(current: WireThread, batch: WireObject): WireThread {
  const seq = sequence(batch.seq);
  if (seq <= current.seq) return current;
  const first = sequence(batch.from ?? seq);
  if (first !== current.seq + 1 || first > seq) throw new Error('Session patch sequence gap');
  let session = current.session;
  let entries = current.entries.slice();
  let older = current.older;
  let plan = current.plan;
  for (const value of array(batch.patches ?? [])) {
    const patch = object(value);
    if (patch.op === 'session.update') {
      session = { ...session, ...object(patch.changes) };
    } else if (patch.op === 'thread.reset') {
      entries = [];
      older = undefined;
      plan = undefined;
    } else if (patch.op === 'entry.add') {
      const entry = object(patch.entry);
      const id = identifier(entry.id);
      const index = findEntryIndexFromEnd(entries, id);
      if (index < 0) entries.push(entry);
      else entries[index] = entry;
    } else {
      const id = identifier(patch.id);
      const index = findEntryIndexFromEnd(entries, id);
      if (patch.op === 'thread.truncate') {
        if (index < 0) throw new Error('Truncation entry is outside the loaded thread');
        entries = entries.slice(0, index);
      } else if (patch.op === 'entry.appendText' || patch.op === 'entry.appendOutput' || patch.op === 'entry.update') {
        if (index < 0) {
          if (older !== undefined) continue;
          throw new Error('Patch references an unknown entry');
        }
        const entry = entries[index];
        if (patch.op === 'entry.update') {
          entries[index] = { ...entry, ...object(patch.changes) };
        } else {
          if (typeof patch.text !== 'string') throw new Error('Missing patch text');
          if (patch.op === 'entry.appendOutput') entries[index] = appendOutput(entry, patch.text);
          else if (entry.kind === 'compaction') entries[index] = { ...entry, summary: text(entry.summary) + patch.text };
          else if (entry.kind === 'agent' || entry.kind === 'thought') entries[index] = { ...entry, markdown: text(entry.markdown) + patch.text };
          else throw new Error('Text patch requires a text entry');
        }
      } else throw new Error('Unsupported session patch');
    }
  }
  if (session.id !== current.session.id) throw new Error('Session identity changed in a patch');
  return { session, entries, seq, older, plan };
}

/** An event as the pages that listen for it take it, beside what the store reads from it. */
function wireEvent(event: WireObject): HostWireEvent {
  return { type: text(event.type), raw: event as Object };
}

/**
 * Whether the latest plan was made after the prompt that began the latest turn. A steered message
 * joins the turn that runs. A plan from before the entries held here belongs to an earlier turn.
 */
function planIsOfLatestTurn(entries: WireObject[]): boolean {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].kind === 'plan') return true;
    if (entries[i].kind === 'user' && entries[i].steered !== true) return false;
  }
  return false;
}

function attentionUpdate(event: WireObject): LiveSessionUpdate | null {
  const nested = event.type === 'attention';
  const notice = nested ? optionalObject(event.attention) : event;
  if (!notice) return null;
  if (notice.kind === 'plan-limit' || notice.kind === 'routine-paused') {
    if (typeof notice.agentId !== 'string' || !notice.agentId.trim()) return null;
  } else if (nested && notice.kind !== 'subscription-expiry') return null;
  // An empty snapshot withdraws pending alerts. Older flat events can omit the snapshot.
  if (notice.kind === 'subscription-expiry' && notice.items !== undefined &&
    (!Array.isArray(notice.items) || (notice.items.length === 0 && !subscriptionWithdrawal(notice)))) return null;
  return { hostEvent: { type: 'host:attention', raw: notice } };
}

export class LiveSessions {
  private readonly hostId: string;
  private hostName: string;
  connectionGeneration: () => number = (): number => 0;
  private clockThrough: number = 0;
  private nextId: number = 1;
  private sharingThrough: number = 0;
  private latestSharing?: SharingStatus;
  private settingsThrough: number = 0;
  private agentsThrough: number = 0;
  private removedAgents: Set<string> = new Set<string>();
  private notificationsThrough: number = 0;
  private pending: Map<number, PendingRequest> = new Map();
  private summaries: Map<string, WireObject> = new Map();
  // Lookups for hidden parents belong to this list only. Do not publish them as Home sessions.
  private removalParents: Map<string, WireObject> = new Map();
  private setupFailures: Map<string, number> = new Map();
  private nextSetupFailure: number = 1;
  private threads: Map<string, WireThread> = new Map();
  private buffered: Map<string, WireObject[]> = new Map();
  private swarmsOnly: Set<string> = new Set();
  private agentNames: Map<string, string> = new Map();
  private installLogs: Map<string, string[]> = new Map();
  private latestListId: number = 0;
  private sessionListRev: number | undefined;
  private sessionsNeedsBaselineSync: boolean = true;
  private sessionsSyncEpoch: number = 0;
  private completedListEpoch: number = -1;
  private deviceId: string = '';
  private optimistic: Map<string, OptimisticSend> = new Map();
  private mapped: WeakMap<WireObject, ThreadEntry | null> = new WeakMap();
  private summaryCache: Map<string, CachedSummaryEntry> = new Map();

  constructor(hostId: string, hostName: string) {
    this.hostId = hostId;
    this.hostName = hostName;
  }

  get listRevision(): number | undefined {
    return this.sessionListRev;
  }

  // Summary events publish partial arrays too. Only a successfully decoded list establishes this baseline.
  get sessionListReady(): boolean {
    return this.completedListEpoch === this.sessionsSyncEpoch;
  }

  get needsSessionsSync(): boolean {
    return this.sessionsNeedsBaselineSync;
  }

  markSessionsNeedSync(resetRevision: boolean = false): void {
    this.sessionsSyncEpoch++;
    this.sessionsNeedsBaselineSync = true;
    if (resetRevision) this.sessionListRev = undefined;
  }

  /** A failed install keeps the lines it had. The host drops those of its own package when it ends. */
  private keepInstallLog(agent: RichAgentStatus): RichAgentStatus {
    const task = agent.task;
    if (task === undefined) this.installLogs.delete(agent.id);
    else if (task.status === 'failed' && task.lines.length === 0) task.lines = this.installLogs.get(agent.id) ?? [];
    else this.installLogs.set(agent.id, task.lines);
    return agent;
  }

  private advanceSessionListRev(evRev: number | undefined): void {
    if (this.sessionsNeedsBaselineSync || evRev === undefined || !Number.isSafeInteger(evRev) || evRev < 0) return;
    if (this.sessionListRev === undefined || evRev > this.sessionListRev) {
      this.sessionListRev = evRev;
    }
  }

  request(method: string, params: Object | null = {}): LiveSessionRequest {
    const wire = params as WireObject | null;
    const request: LiveSessionRequest = {
      type: 'request',
      id: this.nextId++,
      method,
      // The Marketplace answers in the language it is asked for. An older host takes no params with
      // a request that needs none.
      params: wire !== null && method.startsWith('market.') && Object.keys(wire).length > 0
        ? { ...wire, locale: shownLanguage() } : wire,
    };
    const pending: PendingRequest = { request, listEvents: [], removed: false, listSyncEpoch: this.sessionsSyncEpoch };
    if (method === 'sessions.open' || method === 'sessions.snapshot' || method === 'bots.sendChat' ||
      method === 'bots.sendMain') pending.welcomeGeneration = this.connectionGeneration();
    this.pending.set(request.id, pending);
    return request;
  }

  // Summary/removal events are sent by the host connection without a separate subscribe RPC.
  listSessions(since?: number): LiveSessionRequest {
    if (since !== undefined && Number.isSafeInteger(since) && since >= 0) {
      return this.request('sessions.list', { since });
    }
    return this.request('sessions.list');
  }

  getSessionBlob(sessionId: string, hash: string): LiveSessionRequest {
    return this.request('sessions.blob', { sessionId: identifier(sessionId), hash: identifier(hash) });
  }

  getSessionEntry(sessionId: string, entryId: string, peek: boolean = false): LiveSessionRequest {
    const request = this.request('sessions.entry', { sessionId: identifier(sessionId), entryId: identifier(entryId) });
    const pending = this.pending.get(request.id);
    if (pending !== undefined) pending.peekEntry = peek;
    return request;
  }

  idleRelease(): LiveSessionRequest {
    return this.request('sessions.idleRelease');
  }

  searchConversations(query: string): LiveSessionRequest {
    if (typeof query !== 'string' || query.length === 0 || query.length > 200) throw new Error('Invalid search query');
    return this.request('sessions.search', { query });
  }

  listRoutines(): LiveSessionRequest { return this.request('routines.list'); }

  // Non-blocking Agent Inbox RPCs (`agentInbox.*`)
  listAgentInbox(status: AgentInboxListStatus = 'all', limit?: number): LiveSessionRequest {
    return this.request('agentInbox.list', buildAgentInboxListParams(status, limit, status === 'all' ? true : undefined) as WireObject);
  }

  answerAgentInbox(id: string, answer: AgentInboxAnswer, label?: string): LiveSessionRequest {
    return this.request('agentInbox.answer', buildAgentInboxAnswerParams(identifier(id), answer, label) as WireObject);
  }

  markAgentInboxRead(id: string, unread: boolean = false): LiveSessionRequest {
    return this.request('agentInbox.markRead', buildAgentInboxMarkReadParams(identifier(id), unread) as WireObject);
  }

  markAllAgentInboxRead(): LiveSessionRequest {
    return this.request('agentInbox.markAllRead', {});
  }

  laterAgentInbox(id: string, until?: number): LiveSessionRequest {
    return this.request('agentInbox.later', buildAgentInboxLaterParams(identifier(id), until) as WireObject);
  }

  reopenAgentInbox(id: string): LiveSessionRequest {
    return this.request('agentInbox.reopen', buildAgentInboxIdParams(identifier(id)) as WireObject);
  }

  archiveAgentInbox(id: string): LiveSessionRequest {
    return this.request('agentInbox.archive', buildAgentInboxIdParams(identifier(id)) as WireObject);
  }

  archiveAgentInboxReports(autoGeneratedOnly?: boolean): LiveSessionRequest {
    return this.request('agentInbox.archiveReports', buildAgentInboxArchiveReportsParams(autoGeneratedOnly) as WireObject);
  }

  createRoutine(draft: RoutineDraft, accept?: (routine: Routine) => boolean, requestId?: string): LiveSessionRequest {
    const params = encodeRoutineDraft(draft);
    if (requestId !== undefined && requestId.length > 0) params.requestId = requestId;
    const request = this.request('routines.create', params);
    const pending = this.pending.get(request.id);
    if (pending) pending.acceptRoutine = accept;
    return request;
  }

  updateRoutine(routineId: string, patch: RoutineUpdatePatch, accept?: (routine: Routine) => boolean): LiveSessionRequest {
    const request = this.request('routines.update', { routineId: identifier(routineId), changes: encodeRoutineUpdateChanges(patch) });
    const pending = this.pending.get(request.id);
    if (pending) pending.acceptRoutine = accept;
    return request;
  }

  updateRoutineEnabled(routineId: string, enabled: boolean): LiveSessionRequest {
    return this.request('routines.update', { routineId: identifier(routineId), changes: { enabled } });
  }

  deleteRoutine(routineId: string): LiveSessionRequest {
    return this.request('routines.delete', { routineId: identifier(routineId) });
  }

  runRoutineNow(routineId: string): LiveSessionRequest {
    return this.request('routines.runNow', { routineId: identifier(routineId) });
  }

  listRoutineRuns(routineId: string, before?: number): LiveSessionRequest {
    const params: WireObject = { routineId: identifier(routineId) };
    if (before !== undefined && Number.isFinite(before)) params.before = before;
    return this.request('routines.runs', params);
  }

  markRoutineSeen(routineId: string): LiveSessionRequest {
    return this.request('routines.markSeen', { routineId: identifier(routineId) });
  }

  cancelRoutineRun(runId: string): LiveSessionRequest {
    return this.request('routines.cancelRun', { runId: identifier(runId) });
  }

  answerRoutineChange(sessionId: string, entryId: string, decision: RoutineChangeDecision): LiveSessionRequest {
    return this.request('routines.answerChange', {
      sessionId: identifier(sessionId),
      entryId: identifier(entryId),
      decision,
    });
  }

  listAgents(): LiveSessionRequest { return this.request('agents.list'); }
  readAttachment(id: string): LiveSessionRequest {
    return this.request('attachments.read', { id: identifier(id) });
  }
  listCommands(): LiveSessionRequest { return this.request('commands.list', null); }
  refreshModels(sessionId: string): LiveSessionRequest {
    return this.request('sessions.refreshModels', { sessionId: identifier(sessionId) });
  }
  listAgentOptions(): LiveSessionRequest { return this.request('agents.options'); }
  detectedPrograms(): LiveSessionRequest { return this.request('agents.detectedPrograms'); }
  installAgent(agentId: string, method?: string): LiveSessionRequest {
    const params: WireObject = { agentId: identifier(agentId) };
    if (method !== undefined && method.length > 0) params.method = method;
    return this.request('agents.install', params);
  }

  // MARK: Tasks & Workflow Library RPCs (mirroring YuyuKit HostClient+Tasks.swift)
  listTasks(): LiveSessionRequest { return this.request('tasks.list'); }
  getTask(taskId: string): LiveSessionRequest { return this.request('tasks.get', { taskId: identifier(taskId) }); }
  listTaskSessions(taskId: string): LiveSessionRequest { return this.request('tasks.sessions', { taskId: identifier(taskId) }); }
  startTask(input: TaskStartInput): LiveSessionRequest {
    return this.request('tasks.start', encodeTaskStart(input));
  }
  reviewTaskRound(taskId: string, roundId: string, approve: boolean, note?: string): LiveSessionRequest {
    const params: WireObject = { taskId: identifier(taskId), roundId: identifier(roundId), approve };
    if (note !== undefined && note.trim().length > 0) params.note = note.trim();
    return this.request('tasks.review', params);
  }
  answerTaskStep(taskId: string, roundId: string, outcome: string, note?: string): LiveSessionRequest {
    const params: WireObject = { taskId: identifier(taskId), roundId: identifier(roundId), outcome };
    if (note !== undefined && note.trim().length > 0) params.note = note.trim();
    return this.request('tasks.answer', params);
  }
  retryTaskStep(taskId: string, stepId: string, note?: string): LiveSessionRequest {
    const params: WireObject = { taskId: identifier(taskId), stepId: identifier(stepId) };
    if (note !== undefined && note.trim().length > 0) params.note = note.trim();
    return this.request('tasks.retry', params);
  }
  extendTaskLimit(taskId: string, by: TaskExtendLimit, note?: string): LiveSessionRequest {
    const params: WireObject = { taskId: identifier(taskId) };
    if (by.rounds !== undefined) params.addRounds = by.rounds;
    if (by.minutes !== undefined) params.addDurationMinutes = by.minutes;
    if (note !== undefined && note.trim().length > 0) params.note = note.trim();
    return this.request('tasks.extendCircuitBreaker', params);
  }
  cancelTask(taskId: string): LiveSessionRequest {
    return this.request('tasks.cancel', { taskId: identifier(taskId) });
  }
  addTaskNote(taskId: string, noteText: string, requestId?: string): LiveSessionRequest {
    const params: WireObject = { taskId: identifier(taskId), text: noteText };
    if (requestId !== undefined) params.requestId = requestId;
    return this.request('tasks.note', params);
  }
  pinTaskStep(taskId: string, stepId: string, pick: StepPick | null): LiveSessionRequest {
    return this.request('tasks.pin', {
      taskId: identifier(taskId),
      stepId: identifier(stepId),
      pick: encodeStepPick(pick),
    });
  }
  updateTask(taskId: string, patch: TaskUpdatePatch): LiveSessionRequest {
    const params: WireObject = { taskId: identifier(taskId) };
    if (patch.title !== undefined) params.title = patch.title;
    if (patch.pinned !== undefined) params.pinned = patch.pinned;
    if (patch.pinned === true && patch.pinScope !== undefined) params.pinScope = patch.pinScope;
    if (patch.archived !== undefined) params.archived = patch.archived;
    if (patch.unread !== undefined) params.unread = patch.unread;
    return this.request('tasks.update', params);
  }
  deleteTask(taskId: string, current?: () => boolean): LiveSessionRequest {
    const request = this.request('tasks.delete', { taskId: identifier(taskId) });
    const pending = this.pending.get(request.id);
    if (pending && current) pending.acceptTaskDelete = current;
    return request;
  }
  /** What removing a worktree an ended task left on disk would lose. */
  inspectTaskWorktree(taskId: string, lane: string): LiveSessionRequest {
    return this.request('tasks.inspectWorktree', { taskId: identifier(taskId), lane: identifier(lane) });
  }
  removeTaskWorktree(taskId: string, lane: string, inspected: WorktreeInspection): LiveSessionRequest {
    return this.request('tasks.removeWorktree', {
      taskId: identifier(taskId), lane: identifier(lane), expected: worktreeExpected(inspected),
    });
  }
  saveTaskWorkflow(taskId: string): LiveSessionRequest {
    return this.request('tasks.saveWorkflow', { taskId: identifier(taskId) });
  }
  publishTaskWorkflow(taskId: string): LiveSessionRequest {
    return this.request('tasks.publishWorkflow', { taskId: identifier(taskId) });
  }

  listWorkflows(): LiveSessionRequest { return this.request('workflows.list'); }
  readWorkflow(workflowId: string): LiveSessionRequest {
    return this.request('workflows.read', { workflowId: identifier(workflowId) });
  }
  addWorkflowUrl(url: string): LiveSessionRequest {
    return this.request('workflows.add', { kind: 'url', url });
  }
  addWorkflowFile(fileName: string, content: string): LiveSessionRequest {
    return this.request('workflows.add', { kind: 'file', name: fileName, text: content });
  }
  refreshWorkflow(workflowId: string): LiveSessionRequest {
    return this.request('workflows.update', { workflowId: identifier(workflowId) });
  }
  approveWorkflow(workflowId: string, hash: string): LiveSessionRequest {
    return this.request('workflows.approve', { workflowId: identifier(workflowId), hash });
  }
  keepMyWorkflow(workflowId: string, hash: string): LiveSessionRequest {
    return this.request('workflows.keepMine', { workflowId: identifier(workflowId), hash: identifier(hash) });
  }
  undoWorkflowApprove(workflowId: string, copyId: string): LiveSessionRequest {
    return this.request('workflows.undoApprove', { workflowId: identifier(workflowId), copyId: identifier(copyId) });
  }
  removeWorkflow(workflowId: string): LiveSessionRequest {
    return this.request('workflows.remove', { workflowId: identifier(workflowId) });
  }
  removeBrokenWorkflow(workflowId: string, file: string, hash: string): LiveSessionRequest {
    return this.request('workflows.removeBroken', { workflowId: identifier(workflowId), file, hash });
  }
  pinWorkflowStep(workflowId: string, stepId: string, pick: StepPick | null): LiveSessionRequest {
    return this.request('workflows.pin', {
      workflowId: identifier(workflowId),
      stepId: identifier(stepId),
      pick: encodeStepPick(pick),
    });
  }
  getWorkflowSettings(): LiveSessionRequest { return this.request('workflows.settings'); }
  setWorkflowSettings(suggest?: boolean, autoPick?: Record<string, boolean | null>): LiveSessionRequest {
    const params: WireObject = {};
    if (suggest !== undefined) params.suggest = suggest;
    if (autoPick !== undefined) params.autoPick = autoPick;
    return this.request('workflows.setSettings', params);
  }
  listBots(): LiveSessionRequest { return this.request('bots.list'); }
  getBotGroups(): LiveSessionRequest { return this.request('bots.groups'); }
  pinBot(botId: string, pinned: boolean, scope?: ContainerPinScope): LiveSessionRequest {
    const params: WireObject = { botId: identifier(botId), pinned };
    if (pinned && scope !== undefined) params.scope = scope;
    return this.request('bots.pin', params);
  }
  getBot(botId: string): LiveSessionRequest { return this.request('bots.get', { botId: identifier(botId) }); }
  botChats(botId: string, archived: boolean, before: BotChatPageCursor): LiveSessionRequest {
    return this.request('bots.chats', {
      botId: identifier(botId),
      archived,
      before: { at: before.at, id: before.id },
      limit: BOT_CHATS_PAGE_LIMIT,
    });
  }
  showBot(botId: string | null, chatSessionId?: string): LiveSessionRequest {
    const params: WireObject = { botId };
    if (chatSessionId !== undefined && chatSessionId.length > 0) params.chatSessionId = chatSessionId;
    return this.request('bots.show', params);
  }
  createBot(draft: BotDraft): LiveSessionRequest { return this.request('bots.create', encodeBotDraft(draft)); }
  updateBot(botId: string, changes: BotChanges): LiveSessionRequest {
    const params: WireObject = { botId: identifier(botId), changes: encodeBotChanges(changes) };
    if (changes.baseGrants !== undefined) params.baseGrants = encodeBotGrants(changes.baseGrants);
    return this.request('bots.update', params);
  }
  deleteBot(botId: string, keepSessions: boolean = true): LiveSessionRequest {
    return this.request('bots.delete', { botId: identifier(botId), keepSessions });
  }
  exportBot(botId: string): LiveSessionRequest {
    return this.request('bots.export', { botId: identifier(botId) });
  }
  moveBotHome(botId: string, hostId: string): LiveSessionRequest {
    return this.request('bots.moveHome', { botId: identifier(botId), hostId: identifier(hostId) });
  }
  dismissIdleBots(botIds: string[]): LiveSessionRequest {
    return this.request('bots.dismissIdle', { botIds: botIds.map(identifier) });
  }
  resetBotMain(botId: string): LiveSessionRequest {
    return this.request('bots.resetMain', { botId: identifier(botId) });
  }
  newBotChat(botId: string): LiveSessionRequest {
    return this.request('bots.newChat', { botId: identifier(botId) });
  }
  sendBotChat(
    botId: string,
    chatId: string,
    textValue: string,
    attachments: AttachmentRecord[] = [],
    start?: BotChatStart,
    refs: ContentRefItem[] = [],
    requestId?: string,
  ): LiveSessionRequest {
    const params: WireObject = { botId: identifier(botId), chatId: identifier(chatId), text: botText(textValue) };
    if (requestId !== undefined) params.requestId = requestId;
    if (textValue.length > BOT_TEXT_MAX || attachments.length > 0 || refs.length > 0) {
      params.content = messageContent(textValue, attachments, refs);
    }
    if (start !== undefined) params.start = encodeBotChatStart(start);
    return this.request('bots.sendChat', params);
  }
  archiveBotChat(botId: string, chatId: string): LiveSessionRequest {
    return this.request('bots.archiveChat', { botId: identifier(botId), chatId: identifier(chatId) });
  }
  restoreBotChat(botId: string, chatId: string): LiveSessionRequest {
    return this.request('bots.restoreChat', { botId: identifier(botId), chatId: identifier(chatId) });
  }
  deleteBotChat(botId: string, chatId: string): LiveSessionRequest {
    return this.request('bots.deleteChat', { botId: identifier(botId), chatId: identifier(chatId) });
  }
  renameBotChat(botId: string, chatId: string, title: string): LiveSessionRequest {
    return this.request('bots.renameChat', { botId: identifier(botId), chatId: identifier(chatId), title });
  }
  setBotDefaultChat(botId: string, chatId: string): LiveSessionRequest {
    return this.request('bots.setDefaultChat', { botId: identifier(botId), chatId: identifier(chatId) });
  }
  setBotChatLevel(botId: string, chatId: string, level: BotGrantLevel): LiveSessionRequest {
    return this.request('bots.setChatLevel', { botId: identifier(botId), chatId: identifier(chatId), level });
  }
  listBotTargets(botId?: string): LiveSessionRequest {
    const params: WireObject = {};
    if (botId !== undefined && botId.length > 0) params.botId = botId;
    return this.request('bots.listTargets', params);
  }
  checkBotFolder(hostId: string | null, path: string): LiveSessionRequest {
    return this.request('bots.checkFolder', { hostId, path });
  }
  uploadBotAvatar(
    botId: string,
    mimeType: string,
    dataBase64: string,
    crop?: BotAvatarCrop,
  ): LiveSessionRequest {
    const params: WireObject = { botId: identifier(botId), mimeType, dataBase64 };
    if (crop !== undefined) params.crop = encodeBotAvatarCrop(crop);
    return this.request('bots.uploadAvatar', params);
  }
  botSpaceList(botId: string): LiveSessionRequest {
    return this.request('bots.spaceList', { botId: identifier(botId) });
  }
  botSpaceAdd(botId: string, name: string): LiveSessionRequest {
    return this.request('bots.spaceAdd', { botId: identifier(botId), name, bytes: null });
  }
  botWorkspaceList(botId: string, path?: string): LiveSessionRequest {
    const params: WireObject = { botId: identifier(botId) };
    if (path !== undefined && path.length > 0) params.path = path;
    return this.request('bots.workspaceList', params);
  }
  botWorkspaceRead(botId: string, path: string): LiveSessionRequest {
    return this.request('bots.workspaceRead', { botId: identifier(botId), path });
  }
  botWorkspaceClean(botId: string, path?: string): LiveSessionRequest {
    const params: WireObject = { botId: identifier(botId) };
    if (path !== undefined && path.length > 0) params.path = path;
    return this.request('bots.workspaceClean', params);
  }
  botWorkspaceReveal(botId: string, path?: string): LiveSessionRequest {
    const params: WireObject = { botId: identifier(botId) };
    if (path !== undefined && path.length > 0) params.path = path;
    return this.request('bots.workspaceReveal', params);
  }
  botMemoryProposals(botId: string): LiveSessionRequest {
    return this.request('bots.memoryProposals', { botId: identifier(botId) });
  }
  answerBotMemoryProposal(botId: string, sessionId: string, entryId: string, remember: boolean, digest?: string): LiveSessionRequest {
    return this.request('bots.answerMemoryProposal', {
      botId: identifier(botId),
      sessionId: identifier(sessionId),
      entryId: identifier(entryId),
      decision: remember ? 'remember' : 'skip',
      digest: remember ? digest : undefined,
    });
  }
  sendBotMain(
    botId: string,
    textValue: string,
    sourceSessionId?: string,
    sourceHostId?: string,
    attachments: AttachmentRecord[] = [],
    refs: ContentRefItem[] = [],
    start?: BotChatStart,
  ): LiveSessionRequest {
    const params: WireObject = { botId: identifier(botId), text: botText(textValue) };
    if (textValue.length > BOT_TEXT_MAX || attachments.length > 0 || refs.length > 0) {
      params.content = messageContent(textValue, attachments, refs);
    }
    if (sourceSessionId !== undefined) params.sourceSessionId = sourceSessionId;
    if (sourceHostId !== undefined) params.sourceHostId = sourceHostId;
    if (start !== undefined) params.start = encodeBotChatStart(start);
    return this.request('bots.sendMain', params);
  }
  setBotPaused(botId: string, paused: boolean): LiveSessionRequest {
    return this.request('bots.setPaused', { botId: identifier(botId), paused });
  }
  setPersonalBot(botId: string | null, routingMode?: BotRoutingMode): LiveSessionRequest {
    const cleanId = botId !== null ? identifier(botId) : null;
    return this.request('bots.setPersonal', encodeBotSetPersonalParams(cleanId, routingMode));
  }
  /** With `ifUnset` it hands over this device's own order, and the host keeps the one it has. */
  setBotOrder(order: string[], ifUnset: boolean): LiveSessionRequest {
    const params: WireObject = { order };
    if (ifUnset) params.ifUnset = true;
    return this.request('bots.setOrder', params);
  }
  reassignBot(params: BotReassignParams): LiveSessionRequest {
    return this.request('bots.reassign', encodeBotReassignParams(params));
  }
  copyBotWorkAsMySession(sessionId: string): LiveSessionRequest {
    return this.request('bots.copyAsMySession', { sessionId: identifier(sessionId) });
  }
  detachBotSession(sessionId: string): LiveSessionRequest {
    return this.request('bots.detachSession', { sessionId: identifier(sessionId) });
  }
  dispatchBot(params: BotDispatchParams): LiveSessionRequest {
    return this.request('bots.dispatch', encodeBotDispatchParams(params));
  }
  retryPendingBotRequest(requestId: string): LiveSessionRequest {
    return this.request('bots.retryPending', { requestId: identifier(requestId) });
  }
  cancelBotRequest(requestId: string): LiveSessionRequest {
    return this.request('bots.cancelRequest', { requestId: identifier(requestId) });
  }
  /**
   * `inspected` is what the user was shown before a discard that loses work: refused with `conflict`
   * when it changed since. Without it, a host that knows of such work keeps the worktree.
   */
  botDeliveryAction(requestId: string, action: BotDeliveryAction, inspected?: WorktreeInspection): LiveSessionRequest {
    const params: WireObject = { requestId: identifier(requestId), action };
    if (inspected !== undefined) params.expected = worktreeExpected(inspected);
    return this.request('bots.deliveryAction', params);
  }
  moveBotRequest(requestId: string, hostId: string | null): LiveSessionRequest {
    return this.request('bots.moveRequest', { requestId: identifier(requestId), hostId });
  }
  moveBotRequestToFront(requestId: string): LiveSessionRequest {
    return this.request('bots.moveToFront', { requestId: identifier(requestId) });
  }
  archiveDoneBotRequests(botId: string): LiveSessionRequest {
    return this.request('bots.archiveDone', { botId: identifier(botId) });
  }
  archiveBotRequests(requestIds: string[]): LiveSessionRequest {
    return this.request('bots.archiveRequests', { requestIds: requestIds.map(identifier) });
  }
  unarchiveBotRequests(requestIds: string[]): LiveSessionRequest {
    return this.request('bots.unarchiveRequests', { requestIds: requestIds.map(identifier) });
  }
  answerBotChange(
    sessionId: string,
    entryId: string,
    decision: BotChangeDecision,
    keepSessions?: boolean,
    createdBotId?: string,
    shown?: string[],
  ): LiveSessionRequest {
    const params: WireObject = { sessionId: identifier(sessionId), entryId: identifier(entryId), decision };
    if (keepSessions !== undefined) params.keepSessions = keepSessions;
    if (createdBotId !== undefined && createdBotId.length > 0) params.createdBotId = createdBotId;
    if (decision === 'confirm' && shown !== undefined && shown.length > 0) params.shown = shown;
    return this.request('bots.answerChange', params);
  }
  answerBotTargetAccess(
    sessionId: string,
    entryId: string,
    decision: BotTargetAccessDecision,
    projectMode?: BotHostProjectMode,
    projectPaths?: string[],
    level?: BotGrantLevel,
    registerProject?: boolean,
    shown?: string[],
    grantRevision?: number,
  ): LiveSessionRequest {
    const params: WireObject = { sessionId: identifier(sessionId), entryId: identifier(entryId), decision };
    if (projectMode !== undefined) params.projectMode = projectMode;
    if (projectPaths !== undefined) params.projectPaths = projectPaths;
    if (level !== undefined) params.level = level;
    if (decision !== 'decline' && grantRevision !== undefined) params.grantRevision = grantRevision;
    if (registerProject === true) params.registerProject = true;
    if (decision !== 'decline' && shown !== undefined && shown.length > 0) params.shown = shown;
    return this.request('sessions.answerBotTargetAccess', params);
  }
  answerBotSshAccess(
    sessionId: string,
    entryId: string,
    decision: BotSshAccessDecision,
    level?: BotSshGrantLevel,
  ): LiveSessionRequest {
    const params: WireObject = { sessionId: identifier(sessionId), entryId: identifier(entryId), decision };
    if (level !== undefined) params.level = level;
    return this.request('sessions.answerBotSshAccess', params);
  }
  answerSshAccess(
    sessionId: string,
    entryId: string,
    decision: SshAccessDecision,
    durationMinutes?: SshLeaseDurationMinutes,
  ): LiveSessionRequest {
    const params: WireObject = { sessionId: identifier(sessionId), entryId: identifier(entryId), decision };
    if (decision !== 'deny' && durationMinutes !== undefined) {
      params.durationMinutes = durationMinutes;
    }
    return this.request('sessions.answerSshAccess', params);
  }
  answerSshExec(
    sessionId: string,
    entryId: string,
    decision: SshExecDecision,
    canary?: boolean,
    canaryAlias?: string,
  ): LiveSessionRequest {
    const params: WireObject = { sessionId: identifier(sessionId), entryId: identifier(entryId), decision };
    if (decision !== 'deny') {
      if (canary !== undefined) params.canary = canary;
      if (canaryAlias !== undefined && canaryAlias.length > 0) params.canaryAlias = canaryAlias;
    }
    return this.request('sessions.answerSshExec', params);
  }
  answerSshRollout(
    sessionId: string,
    entryId: string,
    decision: SshRolloutDecision,
  ): LiveSessionRequest {
    return this.request('sessions.answerSshRollout', {
      sessionId: identifier(sessionId),
      entryId: identifier(entryId),
      decision,
    });
  }
  listSshLeases(sessionId?: string): LiveSessionRequest {
    const params: WireObject = {};
    if (sessionId !== undefined && sessionId.length > 0) {
      params.sessionId = identifier(sessionId);
    }
    return this.request('ssh.listLeases', params);
  }
  revokeSshLease(leaseId?: string, all?: boolean): LiveSessionRequest {
    const params: WireObject = {};
    if (leaseId !== undefined && leaseId.length > 0) params.leaseId = identifier(leaseId);
    if (all !== undefined) params.all = all;
    return this.request('ssh.revokeLease', params);
  }
  listBotChannels(): LiveSessionRequest { return this.request('bots.channelsList'); }
  configureBotChannel(channelKey: string, config: BotChannelConfigPatch): LiveSessionRequest {
    return this.request('bots.channelConfigure', { channelKey: identifier(channelKey), config: encodeBotChannelConfigPatch(config) });
  }
  bindBotChannel(botId: string, channelKey: string, binding: BotChannelBindingPatch): LiveSessionRequest {
    return this.request('bots.channelBind', {
      botId: identifier(botId),
      channelKey: identifier(channelKey),
      binding: encodeBotChannelBindingPatch(binding),
    });
  }
  connectBotChannel(botId: string, channelKey: string, credentials: Record<string, string>): LiveSessionRequest {
    return this.request('bots.channelConnect', {
      botId: identifier(botId),
      channelKey: identifier(channelKey),
      credentials,
    });
  }
  disconnectBotChannel(botId: string, channelKey: string): LiveSessionRequest {
    return this.request('bots.channelDisconnect', {
      botId: identifier(botId),
      channelKey: identifier(channelKey),
    });
  }
  unbindBotChannelOwner(botId: string, channelKey: string, ownerId: string): LiveSessionRequest {
    return this.request('bots.channelOwnerUnbind', {
      botId: identifier(botId),
      channelKey: identifier(channelKey),
      ownerId: identifier(ownerId),
    });
  }
  answerBotChannelGroup(botId: string, channelKey: string, chatId: string, join: boolean): LiveSessionRequest {
    return this.request('bots.channelGroupAnswer', {
      botId: identifier(botId),
      channelKey: identifier(channelKey),
      chatId: identifier(chatId),
      join,
    });
  }
  removeBotChannelGroup(botId: string, channelKey: string, chatId: string): LiveSessionRequest {
    return this.request('bots.channelGroupRemove', {
      botId: identifier(botId),
      channelKey: identifier(channelKey),
      chatId: identifier(chatId),
    });
  }
  answerBotChannelReply(
    botId: string,
    replyId: string,
    sendToChannel: boolean,
    replyText?: string,
    shown?: string[],
  ): LiveSessionRequest {
    const params: WireObject = {
      botId: identifier(botId),
      replyId: identifier(replyId),
      action: sendToChannel ? 'send' : 'keep',
    };
    if (replyText !== undefined) params.text = replyText;
    if (sendToChannel && shown !== undefined && shown.length > 0) params.shown = shown;
    return this.request('bots.channelReplyAnswer', params);
  }
  testBotChannel(channelKey: string, botId?: string): LiveSessionRequest {
    const params: WireObject = { channelKey: identifier(channelKey) };
    if (botId !== undefined && botId.length > 0) params.botId = botId;
    return this.request('bots.channelTest', params);
  }
  startBotChannelPairing(channelKey: string, botId?: string): LiveSessionRequest {
    const params: WireObject = { channelKey: identifier(channelKey) };
    if (botId !== undefined && botId.length > 0) params.botId = botId;
    return this.request('bots.channelPairStart', params);
  }
  createBotWebhook(botId: string, webhook: BotWebhookInput): LiveSessionRequest {
    return this.request('bots.webhookCreate', {
      botId: identifier(botId),
      webhook: encodeBotWebhookInput(webhook),
    });
  }
  updateBotWebhook(botId: string, webhookId: string, changes: BotWebhookInput): LiveSessionRequest {
    return this.request('bots.webhookUpdate', {
      botId: identifier(botId),
      webhookId: identifier(webhookId),
      changes: encodeBotWebhookInput(changes),
    });
  }
  rotateBotWebhook(botId: string, webhookId: string): LiveSessionRequest {
    return this.request('bots.webhookRotate', {
      botId: identifier(botId),
      webhookId: identifier(webhookId),
    });
  }
  removeBotWebhook(botId: string, webhookId: string): LiveSessionRequest {
    return this.request('bots.webhookRemove', {
      botId: identifier(botId),
      webhookId: identifier(webhookId),
    });
  }
  readBotAvatar(botId: string, file?: string): LiveSessionRequest {
    const params: WireObject = { botId: identifier(botId) };
    if (file !== undefined) params.file = file;
    return this.request('bots.readAvatar', params);
  }
  getSshVault(): LiveSessionRequest {
    return this.request('sshVault.get');
  }

  // MARK: Host Memory RPCs (mirroring YuyuKit HostClient+Memory.swift)
  memoryOverview(): LiveSessionRequest {
    return this.request('memory.overview');
  }
  listMemory(scope: MemoryScope): LiveSessionRequest {
    return this.request('memory.list', { scope: encodeMemoryScope(scope) });
  }
  queryMemory(scope: MemoryScope, query?: string, offset?: number, limit?: number): LiveSessionRequest {
    return this.request('memory.query', encodeMemoryQueryParams(scope, query, offset, limit));
  }
  getMemory(scope: MemoryScope, id: string): LiveSessionRequest {
    return this.request('memory.get', {
      scope: encodeMemoryScope(scope),
      id: identifier(id),
    });
  }
  saveMemory(scope: MemoryScope, id: string | null, draft: MemoryDraft): LiveSessionRequest {
    return this.request('memory.save', {
      scope: encodeMemoryScope(scope),
      id,
      draft: encodeMemoryDraft(draft),
    });
  }
  removeMemory(scope: MemoryScope, id: string): LiveSessionRequest {
    return this.request('memory.remove', {
      scope: encodeMemoryScope(scope),
      id: identifier(id),
    });
  }
  moveMemoryToGlobal(project: string, id: string): LiveSessionRequest {
    return this.request('memory.moveToGlobal', { project, id: identifier(id) });
  }
  setMemoryEnabled(enabled: boolean): LiveSessionRequest {
    return this.request('memory.setEnabled', { enabled });
  }
  setBotMemoryEnabled(enabled: boolean): LiveSessionRequest {
    return this.request('memory.setBotEnabled', { enabled });
  }
  setMemoryProviders(config: MemoryProvidersConfig): LiveSessionRequest {
    return this.request('memory.setProviders', encodeMemoryProvidersConfig(config));
  }
  memoryBackendStatus(backendId: string): LiveSessionRequest {
    return this.request('memory.backendStatus', { backendId: identifier(backendId) });
  }
  memoryImportScan(): LiveSessionRequest {
    return this.request('memory.importScan');
  }
  importMemory(sources: MemoryImportSource[], globalKeys: string[]): LiveSessionRequest {
    return this.request('memory.import', {
      sources: encodeMemoryImportSources(sources),
      global: globalKeys,
    });
  }

  hostInfo(): LiveSessionRequest { return this.request('host.info'); }
  sharingStatus(): LiveSessionRequest { return this.request('sharing.status'); }

  pendingDiscovery(): LiveSessionRequest {
    return this.request(REMOTE_PENDING_DISCOVERY_METHOD, null);
  }

  answerDiscovery(requestId: number, add: boolean, name: string): LiveSessionRequest {
    if (!Number.isSafeInteger(requestId) || requestId <= 0) {
      throw new Error('Invalid discovery request id');
    }
    const cleanName = name.trim().slice(0, MAX_DISCOVERY_DEVICE_NAME_LENGTH);
    return this.request(REMOTE_ANSWER_DISCOVERY_METHOD, { requestId, add, name: cleanName });
  }

  listArtifacts(deleted: boolean = false): LiveSessionRequest {
    return this.request('artifacts.list', deleted ? { deleted: true } : {});
  }

  readArtifact(id: string, version?: number, proxy?: ArtifactProxyScope): LiveSessionRequest {
    return this.request('artifacts.read', buildArtifactReadParams(id, version, proxy) as unknown as WireObject);
  }

  mediaRead(
    projectPath: string,
    path: string,
    sessionId?: string,
    offset?: number,
    length?: number,
  ): LiveSessionRequest {
    return this.request('media.read', buildMediaReadParams(projectPath, path, sessionId, offset, length) as unknown as WireObject);
  }

  artifactFile(id: string, version: number, path: string, proxy?: ArtifactProxyScope): LiveSessionRequest {
    return this.request('artifacts.file', buildArtifactFileParams(id, version, path, proxy) as unknown as WireObject);
  }

  artifactComments(id: string): LiveSessionRequest {
    return this.request('artifacts.comments', { id });
  }

  changeArtifact(id: string, method: 'rename' | 'delete' | 'undelete', title?: string): LiveSessionRequest {
    return this.request('artifacts.' + method, title === undefined ? { id } : { id, title });
  }

  createSession(agentId: string, projectPath: string | null, options: Record<string, string | boolean> = {},
    promptText?: string, preparedId?: string, attachments: AttachmentRecord[] = [], parentId?: string,
    worktree?: NewWorktree, provider?: SessionProviderView | null, role?: string, requestId?: string,
    documents: CarriedDocument[] = []): LiveSessionRequest {
    const params: WireObject = { agentId: identifier(agentId), projectPath, options };
    if (requestId !== undefined) params.requestId = requestId;
    const content = messageContent(promptText ?? '', attachments);
    for (const document of documents) {
      content.push({ type: 'ref', ref: { kind: 'link', uri: document.link, name: document.name } });
    }
    if (content.length > 0) params.prompt = content;
    if (preparedId !== undefined && preparedId.length > 0) params.preparedId = preparedId;
    if (role !== undefined && role.length > 0) params.role = role;
    if (parentId !== undefined && parentId.length > 0) params.parentId = parentId;
    if (worktree !== undefined) {
      const wt: WireObject = { base: worktree.base };
      if (worktree.branch !== undefined && worktree.branch.length > 0) wt.branch = worktree.branch;
      params.worktree = wt;
    }
    if (provider !== undefined) {
      params.provider = encodeSessionProviderView(provider);
    }
    return this.request('sessions.create', params);
  }

  sessionOutputs(sessionId: string): LiveSessionRequest {
    return this.request('sessions.outputs', { sessionId: identifier(sessionId) });
  }

  renameSession(sessionId: string, title: string | null): LiveSessionRequest {
    return this.request('sessions.rename', { sessionId: identifier(sessionId), title });
  }

  pinSession(sessionId: string, pinned: boolean, scope?: PinScope): LiveSessionRequest {
    const params: WireObject = { sessionId: identifier(sessionId), pinned };
    if (pinned && scope !== undefined) params.scope = scope;
    return this.request('sessions.pin', params);
  }

  archiveSession(sessionId: string, subSessions: boolean = true): LiveSessionRequest {
    const params: WireObject = { sessionId: identifier(sessionId) };
    if (!subSessions) params.subSessions = false;
    return this.request('sessions.archive', params);
  }

  unarchiveSession(sessionId: string): LiveSessionRequest {
    return this.request('sessions.unarchive', { sessionId: identifier(sessionId) });
  }

  deleteSession(sessionId: string): LiveSessionRequest {
    return this.request('sessions.delete', { sessionId: identifier(sessionId) });
  }

  sessionRequests(sessionId: string): LiveSessionRequest {
    return this.request('sessions.requests', { sessionId: identifier(sessionId) });
  }

  runningWork(sessionIds: string[]): LiveSessionRequest {
    return this.request('sessions.runningWork', { sessionIds: sessionIds.map(identifier) });
  }

  markSessionUnread(sessionId: string, unread: boolean): LiveSessionRequest {
    return this.request('sessions.markUnread', { sessionId: identifier(sessionId), unread });
  }

  forkSession(sessionId: string, entryId?: string): LiveSessionRequest {
    const params: WireObject = { sessionId: identifier(sessionId) };
    if (entryId !== undefined && entryId.length > 0) params.entryId = entryId;
    return this.request('sessions.fork', params);
  }

  findInSession(sessionId: string, query: string): LiveSessionRequest {
    return this.request('sessions.find', { sessionId: identifier(sessionId), query });
  }

  sideAsk(sessionId: string, question: string, quote?: string, agentId?: string, requestId?: string): LiveSessionRequest {
    const params: WireObject = { sessionId: identifier(sessionId), question };
    if (requestId !== undefined) params.requestId = requestId;
    if (quote !== undefined && quote.length > 0) params.quote = quote;
    if (agentId !== undefined && agentId.length > 0) params.agentId = agentId;
    return this.request('sessions.sideAsk', params);
  }

  sideStop(sessionId: string): LiveSessionRequest {
    return this.request('sessions.sideStop', { sessionId: identifier(sessionId) });
  }

  sideClear(sessionId: string, undo: boolean = false): LiveSessionRequest {
    const params: WireObject = { sessionId: identifier(sessionId) };
    if (undo) params.undo = true;
    return this.request('sessions.sideClear', params);
  }

  sideAgents(sessionId: string): LiveSessionRequest {
    return this.request('sessions.sideAgents', { sessionId: identifier(sessionId) });
  }

  setupFailureRevision(sessionId: string): number {
    return this.setupFailures.get(sessionId) ?? 0;
  }

  // Only sessions.summary carries worktree state. Preserve unrelated changes since the lookup.
  worktreeSetupEvent(sessionId: string, update: LiveSessionUpdate): WireObject {
    const raw = optionalObject(object(update.result).summary);
    const previous = this.summaries.get(sessionId);
    if (raw?.id !== sessionId || previous === undefined || !mapSessionWorktree(raw.worktree)?.state) {
      throw new Error('Missing or mismatched worktree summary');
    }
    const summary = withSessionChanges(previous, { worktree: raw.worktree });
    return { type: 'session.summary', summary };
  }

  worktreeSetupLog(sessionId: string): LiveSessionRequest {
    return this.request('worktrees.setupLog', { sessionId: identifier(sessionId) });
  }

  retryWorktreeSetup(sessionId: string, onRetryAck: (failureRevision: number) => void): LiveSessionRequest {
    const request = this.request('worktrees.retrySetup', { sessionId: identifier(sessionId) });
    const pending = this.pending.get(request.id);
    if (pending !== undefined) pending.onRetryAck = onRetryAck;
    return request;
  }

  skipWorktreeSetup(sessionId: string): LiveSessionRequest {
    return this.request('worktrees.skipSetup', { sessionId: identifier(sessionId) });
  }

  inspectWorktree(sessionId: string): LiveSessionRequest {
    return this.request('worktrees.inspect', { sessionId: identifier(sessionId) });
  }

  /** One session as the host has it now. */
  sessionSummary(sessionId: string): LiveSessionRequest {
    return this.request('sessions.summary', { sessionId: identifier(sessionId) });
  }

  removeWorktree(sessionId: string, deleteBranch: boolean, inspected: WorktreeInspection): LiveSessionRequest {
    return this.request('worktrees.remove', {
      sessionId: identifier(sessionId),
      branch: deleteBranch ? 'delete' : 'keep',
      expected: worktreeExpected(inspected),
    });
  }

  gitStatus(projectPath: string, watcher?: string): LiveSessionRequest {
    const params: WireObject = { projectPath };
    if (watcher !== undefined && watcher.length > 0) params.watcher = watcher;
    return this.request('git.status', params);
  }

  gitBranches(projectPath: string): LiveSessionRequest {
    return this.request('git.branches', { projectPath });
  }

  gitUnwatch(projectPath: string, watcher?: string): LiveSessionRequest {
    const params: WireObject = { projectPath };
    if (watcher !== undefined && watcher.length > 0) params.watcher = watcher;
    return this.request('git.unwatch', params);
  }

  gitChanges(projectPath: string): LiveSessionRequest {
    return this.request('git.changes', { projectPath });
  }

  fileDiff(projectPath: string, path: string, oldPath: string | null = null, ref: string | null = null): LiveSessionRequest {
    return this.request('git.fileDiff', { projectPath, path, oldPath, ref });
  }

  watchFiles(projectPath: string, enable: boolean): LiveSessionRequest {
    return this.request(enable ? 'files.watch' : 'files.unwatch', { projectPath });
  }

  listFiles(projectPath: string): LiveSessionRequest {
    return this.request('files.list', { projectPath });
  }

  listProjectFolder(projectPath: string, path: string): LiveSessionRequest {
    return this.request('files.listFolder', { projectPath, path });
  }

  readFile(projectPath: string, path: string): LiveSessionRequest {
    return this.request('files.read', { projectPath, path });
  }

  readRawFile(path: string, projectPath?: string, offset: number = 0, length: number = 2 * 1024 * 1024): LiveSessionRequest {
    const params: WireObject = { path, offset, length };
    if (projectPath !== undefined && projectPath.length > 0) params.projectPath = projectPath;
    return this.request('file.read', params);
  }

  archiveFiles(paths: string[], projectPath?: string, archiveName?: string): LiveSessionRequest {
    const params: WireObject = { paths };
    if (projectPath !== undefined && projectPath.length > 0) params.projectPath = projectPath;
    if (archiveName !== undefined && archiveName.length > 0) params.archiveName = archiveName;
    return this.request('file.archive', params);
  }

  fsRoots(): LiveSessionRequest {
    return this.request('fs.roots', {});
  }

  fsListDir(path: string, includeHidden: boolean = false, limit?: number): LiveSessionRequest {
    const params: WireObject = { path, includeHidden };
    if (limit !== undefined) params.limit = limit;
    return this.request('fs.listDir', params);
  }

  fsRead(path: string, asText: boolean = false): LiveSessionRequest {
    return this.request('fs.read', { path, asText });
  }

  fsWrite(path: string, text: string, version: string | null): LiveSessionRequest {
    return this.request('fs.write', { path, text, version });
  }

  fsDelete(paths: string[], permanently: boolean = false): LiveSessionRequest {
    return this.request('fs.delete', permanently ? { paths, permanently } : { paths });
  }

  filesUpload(projectPath: string, path: string, replace: boolean = false): LiveSessionRequest {
    const params: WireObject = { projectPath, path, source: { bytes: null } };
    if (replace) params.replace = true;
    return this.request('files.upload', params);
  }

  fsMkdir(path: string, parent: string): LiveSessionRequest {
    return this.request('fs.mkdir', { path, parent });
  }

  fsRename(from: string, to: string): LiveSessionRequest {
    return this.request('fs.rename', { from, to });
  }

  forwardsStatus(): LiveSessionRequest {
    return this.request('forwards.status', {});
  }

  inboxStatus(): LiveSessionRequest {
    return this.request('inbox.status', {});
  }

  syncSetEnabled(enabled: boolean): LiveSessionRequest {
    return this.request('sync.setEnabled', { enabled });
  }

  syncSetRequireExecutableGate(enabled: boolean): LiveSessionRequest {
    return this.request('sync.setRequireExecutableGate', { enabled });
  }

  listTerminals(projectPath?: string): LiveSessionRequest {
    const params: WireObject = {};
    if (projectPath !== undefined && projectPath.length > 0) params.projectPath = projectPath;
    return this.request('terminals.list', params);
  }

  listMobileDevices(): LiveSessionRequest {
    return this.request('devices.list', {});
  }

  watchMobileDeviceList(): LiveSessionRequest {
    return this.request('devices.watchList', {});
  }

  unwatchMobileDeviceList(): LiveSessionRequest {
    return this.request('devices.unwatchList', {});
  }

  taskOutput(sessionId: string, taskId: string): LiveSessionRequest {
    return this.request('sessions.taskOutput', { sessionId: identifier(sessionId), taskId: identifier(taskId) });
  }

  stopTask(sessionId: string, taskId: string): LiveSessionRequest {
    return this.request('sessions.stopTask', { sessionId: identifier(sessionId), taskId: identifier(taskId) });
  }

  modelRequestsOverview(sessionId: string): LiveSessionRequest {
    return this.request('sessions.modelRequestsOverview', { sessionId: identifier(sessionId) });
  }

  modelRequests(sessionId: string, before?: string): LiveSessionRequest {
    const params: WireObject = { sessionId: identifier(sessionId) };
    if (before !== undefined && before.length > 0) params.before = before;
    return this.request('sessions.modelRequests', params);
  }

  modelRequestRaw(sessionId: string, raw: string, full: boolean = false): LiveSessionRequest {
    const params: WireObject = { sessionId: identifier(sessionId), raw };
    if (full) params.full = true;
    return this.request('sessions.modelRequestRaw', params);
  }

  getNotifications(): LiveSessionRequest {
    return this.request('notifications.get', null);
  }

  setMutedSessions(muted: string[]): LiveSessionRequest {
    return this.request('notifications.set', { choices: { muted } });
  }

  // Opens this connection's prepared session, the one New session's first message will use, so
  // the composer's menus show what the agent lists for the values picked. Hosts before
  // sessions.prepare answer unknown_method.
  prepareSession(agentId: string, projectPath: string | null, options: Record<string, string | boolean> = {},
    provider?: SessionProviderView | null): LiveSessionRequest {
    const params: WireObject = { agentId: identifier(agentId), projectPath };
    if (Object.keys(options).length > 0) params.options = options;
    if (provider !== undefined) params.provider = encodeSessionProviderView(provider);
    return this.request('sessions.prepare', params);
  }

  // Removes a prepared session that no message started; one already started is left.
  discardSession(sessionId: string): LiveSessionRequest {
    return this.request('sessions.discard', { sessionId: identifier(sessionId) });
  }

  listFolder(path: string): LiveSessionRequest {
    return this.request('paths.complete', { path });
  }

  listDrives(): LiveSessionRequest { return this.request('paths.drives'); }

  addProject(path: string): LiveSessionRequest { return this.request('projects.add', { path }); }

  listProjects(): LiveSessionRequest {
    return this.request('projects.list');
  }

  updateProject(path: string, patch: ProjectUpdatePatch): LiveSessionRequest {
    const params: WireObject = { path };
    if (patch.name !== undefined) {
      params.name = patch.name;
    }
    if (patch.folders !== undefined) {
      params.folders = patch.folders;
    }
    if (patch.icon !== undefined) {
      params.icon = patch.icon === null ? null : encodeProjectIcon(patch.icon);
    }
    return this.request('projects.update', params);
  }

  removeProject(path: string): LiveSessionRequest {
    return this.request('projects.remove', { path });
  }

  moveProject(path: string, before: string | null): LiveSessionRequest {
    return this.request('projects.move', { path, before });
  }

  pinProject(path: string | null, pinned: boolean, scope?: ContainerPinScope): LiveSessionRequest {
    const params: WireObject = { path, pinned };
    if (pinned && scope !== undefined) params.scope = scope;
    return this.request('projects.pin', params);
  }

  noProject(): LiveSessionRequest {
    return this.request('projects.noProject');
  }

  setSessionSort(sort: SessionSort, group: SessionSortGroup, order?: string[]): LiveSessionRequest {
    const params: WireObject = { sort };
    if (group.kind === 'project') {
      params.path = group.projectPath ?? '';
    } else if (group.kind === 'no_project') {
      params.path = null;
    } else {
      params.pinned = true;
    }
    if (order !== undefined) params.order = order;
    return this.request('projects.setSessionSort', params);
  }

  worktreeSettings(path: string): LiveSessionRequest {
    return this.request('projects.worktreeSettings', { path });
  }

  setWorktreeSettings(path: string, settings: ProjectWorktreeSettings): LiveSessionRequest {
    return this.request('projects.setWorktreeSettings', {
      path,
      settings: {
        branchTemplate: settings.branchTemplate,
        copy: settings.copy,
        setup: settings.setup,
        waitForSetup: settings.waitForSetup,
      },
    });
  }

  importableSessions(agentId: string, projectPath: string, cursor?: string): LiveSessionRequest {
    const params: WireObject = { agentId: identifier(agentId), projectPath };
    if (cursor !== undefined && cursor.length > 0) params.cursor = cursor;
    return this.request('agents.listSessions', params);
  }

  importSession(agentId: string, projectPath: string, acpSessionId: string, fork: boolean = false): LiveSessionRequest {
    const params: WireObject = {
      agentId: identifier(agentId),
      projectPath,
      acpSessionId: identifier(acpSessionId),
    };
    if (fork) params.fork = true;
    return this.request('sessions.import', params);
  }

  identify(hostName: string, deviceId: string, resumed: boolean): void {
    if (this.hostName !== hostName) this.summaryCache.clear();
    this.hostName = hostName;
    this.deviceId = deviceId;
    if (!resumed) {
      this.threads.clear();
      this.markSessionsNeedSync(false);
    }
  }

  resync(): string[] { return Array.from(this.threads.keys()); }

  openSession(sessionId: string): LiveSessionRequest[] {
    identifier(sessionId);
    this.swarmsOnly.delete(sessionId);
    this.buffered.set(sessionId, []);
    return [this.request('sessions.watch', { sessionId }), this.request('sessions.open', { sessionId })];
  }

  watchSwarm(sessionId: string): LiveSessionRequest {
    this.swarmsOnly.add(identifier(sessionId));
    return this.request('sessions.watch', { sessionId });
  }

  /** A panel needs session metadata without publishing a thread or draining an open in progress. */
  panelSnapshot(sessionId: string): LiveSessionRequest {
    const request = this.sessionState(sessionId);
    const pending = this.pending.get(request.id);
    if (pending !== undefined) pending.panelOnly = true;
    return request;
  }

  isPanelSnapshot(requestId: number): boolean {
    return this.pending.get(requestId)?.panelOnly === true;
  }

  snapshotSession(sessionId: string): LiveSessionRequest {
    identifier(sessionId);
    if (!this.buffered.has(sessionId)) this.buffered.set(sessionId, []);
    return this.request('sessions.snapshot', { sessionId });
  }

  /** Reads a session snapshot strictly for caching ahead, without buffering or updating live state. */
  readAheadSnapshot(sessionId: string): LiveSessionRequest {
    identifier(sessionId);
    const req = this.request('sessions.snapshot', { sessionId });
    const pending = this.pending.get(req.id);
    if (pending !== undefined) pending.readAhead = true;
    return req;
  }

  /** Drops a pending read-ahead request whose streamed reply bypassed LiveSessions.receive(). */
  dropReadAheadRequest(requestId: number): void {
    const pending = this.pending.get(requestId);
    if (pending !== undefined && pending.readAhead === true) {
      this.pending.delete(requestId);
    }
  }

  /** Full host summary map (including archived, routine, and prepared) without side-effect registries. */
  allSummaries(): Map<string, SessionSummary> {
    const out = new Map<string, SessionSummary>();
    const nextCache = new Map<string, CachedSummaryEntry>();
    for (const [id, raw] of this.summaries.entries()) {
      const cached = this.summaryCache.get(id);
      if (cached !== undefined && cached.raw === raw) {
        out.set(id, cached.summary);
        nextCache.set(id, cached);
      } else {
        const summary = this.mapSummary(raw, false);
        out.set(id, summary);
        nextCache.set(id, { raw, summary });
      }
    }
    this.summaryCache = nextCache;
    return out;
  }

  // sessions.list omits workflow steps and routine runs, but can include their subagents.
  missingRemovalParents(): string[] {
    const missing = new Set<string>();
    this.summaries.forEach((raw: WireObject): void => {
      if (raw.origin !== 'subagent' || raw.prepared != null) return;
      const parent = text(raw.parentId);
      if (parent && !this.summaries.has(parent) && !this.removalParents.has(parent)) missing.add(parent);
    });
    return Array.from(missing);
  }

  workflowSource(id: string, update: LiveSessionUpdate): SessionSummary | null | undefined {
    const result = object(update.result);
    if (result.summary === null) return null;
    const summary = optionalObject(result.summary);
    return summary?.id === id ? this.mapSummary(summary, false) : undefined;
  }

  readRemovalParent(id: string, update: LiveSessionUpdate): void {
    const result = object(update.result);
    const parent = optionalObject(result.summary);
    if (!parent || parent.id !== id || this.summaries.has(id)) return;
    const chain = new Map<string, WireObject>();
    chain.set(id, parent);
    for (const item of array(result.related ?? [])) {
      const related = object(item);
      if (related.id !== id) chain.set(identifier(related.id), related);
    }
    // Follow just this parent chain. A missing or malformed reply cannot establish ownership.
    let cursor = id;
    const seen = new Set<string>();
    while (!this.summaries.has(cursor)) {
      const raw = chain.get(cursor);
      if (!raw || seen.has(cursor) || raw.prepared != null) return;
      const session = this.mapSummary(raw, false);
      if (!session.origin || session.origin === 'unknown' || (!session.scratch && !session.projectPath)) return;
      seen.add(cursor);
      if (session.origin !== 'subagent' || !session.parentId) break;
      cursor = session.parentId;
    }
    for (const key of seen) this.removalParents.set(key, chain.get(key)!);
  }

  // Match the desktop's primary path, explicit folder owner, then the first project using the folder.
  // Use the full list: Home omits archived children and can show the same Bot work in several places.
  projectRemovalImpact(projects: Project[], path: string, platform: string, tasks: TaskSummary[] = [],
    routines: Routine[] = [], checked?: ProjectRemovalWork): ProjectRemovalImpact | undefined {
    const key = (value: string): string => normalizeBotProjectPath(value, platform);
    const primary = new Map<string, Set<string>>();
    const folders = new Map<string, string>();
    for (const project of projects) {
      const owner = key(project.path);
      const paths = new Set<string>();
      for (const folder of project.folders ?? []) {
        const folderKey = key(folder);
        paths.add(folderKey);
        if (!folders.has(folderKey)) folders.set(folderKey, owner);
      }
      primary.set(owner, paths);
    }
    const target = key(path);
    const targetFolders = new Set<string>([target]);
    for (const folder of primary.get(target) ?? []) targetFolders.add(folder);
    const owns = (projectPath: string, explicit: string = ''): boolean => {
      if (!projectPath) return false;
      const folder = key(projectPath);
      if (primary.has(folder)) return folder === target;
      const owner = explicit ? key(explicit) : '';
      if (primary.get(owner)?.has(folder)) return owner === target;
      return (folders.get(folder) ?? owner) === target;
    };
    const belongs = (session: SessionSummary): boolean => {
      const raw = this.summaries.get(session.id) ?? this.removalParents.get(session.id);
      return !session.scratch && owns(session.projectPath, text(raw?.projectOwner));
    };
    const ignoreUnresolved = (session: SessionSummary): boolean => {
      if (session.scratch) return true;
      if (belongs(session) || !session.projectPath) return false;
      const folder = key(session.projectPath);
      return !targetFolders.has(folder) && (primary.has(folder) || folders.has(folder));
    };
    const all = this.allSummaries();
    const members: string[] = [];
    const removedIds: string[] = [];
    const active = new Set<string>();
    const running = new Set<string>();
    const fullId = (id: string): string => this.hostId + '/' + id;
    let archivedCount = 0;
    for (const session of all.values()) {
      if (session.prepared) continue;
      let root = session;
      if (root.origin === 'subagent') {
        const seen = new Set<string>();
        let unresolved = false;
        while (root.origin === 'subagent' && root.parentId) {
          if (seen.has(root.id)) {
            unresolved = true;
            break;
          }
          seen.add(root.id);
          let parent = all.get(root.parentId);
          if (!parent) {
            const extra = this.removalParents.get(root.parentId);
            if (!extra) {
              unresolved = true;
              break;
            }
            parent = this.mapSummary(extra, false);
            // Visit only ancestors that the current list still refers to.
            all.set(parent.id, parent);
          }
          if (parent.prepared) {
            unresolved = true;
            break;
          }
          root = parent;
        }
        if (unresolved) {
          if (ignoreUnresolved(session)) continue;
          return undefined;
        }
      }
      if (!belongs(session) && (root === session || !belongs(root))) continue;
      const archived = this.isArchived(session.id, all);
      // removeProject stops live steps and runs too, but preserves their entire history.
      if (root.origin !== 'task' && root.origin !== 'routine') {
        members.push(JSON.stringify([session.id, session.createdAt, archived]));
        removedIds.push(fullId(session.id));
        if (archived) archivedCount++;
      }
      if (archived) continue;
      // The host reports a subagent's work with the session that started it.
      const id = fullId(belongs(root) ? root.id : session.id);
      active.add(id);
      if (session.phase === 'running' || session.phase === 'background' || session.status === 'running' ||
        session.status === 'awaiting_permission' || session.pendingRequestCount > 0) running.add(id);
    }
    // The task and routine lists can be current before their session summaries arrive.
    const addRun = (id: string, projectPath: string): void => {
      const session = all.get(id);
      if (session ? !belongs(session) : !owns(projectPath)) return;
      active.add(fullId(id));
      running.add(fullId(id));
    };
    for (const task of tasks) {
      if (task.hostId !== this.hostId || task.status !== 'running') continue;
      for (const step of task.steps) {
        if (step.sessionId && (step.state === 'running' || step.state === 'needs_you')) {
          addRun(rawSessionIdOf(step.sessionId), task.projectPath);
        }
      }
    }
    for (const routine of routines) {
      if (routine.hostId === this.hostId && routine.activeRun?.sessionId) {
        addRun(routine.activeRun.sessionId, routine.projectPath ?? '');
      }
    }
    const activeIds = Array.from(active).sort();
    // Keep a key for the live lists alone. A reply from before a turn started or ended must
    // not mask that change, even if the combined number of running sessions stays the same.
    const signature = JSON.stringify([Array.from(primary.get(target) ?? []).sort(), members.sort(),
      activeIds, Array.from(running).sort()]);
    for (const sessionId of checked?.busy ?? []) {
      const id = fullId(sessionId);
      if (active.has(id)) {
        running.add(id);
        continue;
      }
      // A step can be running before either its task or its session has reached this phone.
      const detail = checked?.hidden.get(sessionId);
      if (!detail || all.has(sessionId)) continue;
      const raw = optionalObject(detail.result)?.summary;
      if (raw === null) continue; // The run has ended or is a team task with no session.
      const summary = optionalObject(raw);
      if (summary?.id !== sessionId || !text(summary.origin)) return undefined;
      if (summary.scratch) continue;
      if (!text(summary.projectPath)) return undefined;
      if (!owns(text(summary.projectPath), text(summary.projectOwner))) continue;
      if (summary.origin !== 'task' && summary.origin !== 'routine') return undefined;
      running.add(id);
    }
    for (const item of checked?.work ?? []) {
      const id = fullId(item.sessionId);
      if (active.has(id) && (item.turn || item.waiting > 0 || item.commands.length > 0 ||
        item.tasks.length > 0 || item.subagents.length > 0 || item.scheduled > 0 || item.unnamed)) running.add(id);
    }
    const runningIds = Array.from(running).sort();
    return { sessionCount: removedIds.length, removedIds, archivedCount, runningCount: runningIds.length, runningIds,
      activeIds, signature };
  }

  /** The session as it is now, without its entries. The thread kept here stays as it is. */
  sessionState(sessionId: string): LiveSessionRequest {
    return this.request('sessions.snapshot', { sessionId: identifier(sessionId), from: STATE_ONLY });
  }

  /** The sessions in a turn, as far as the host's list and events tell. A subagent counts as its session. */
  runningSessionIds(): string[] {
    const ids: string[] = [];
    for (const [id, raw] of this.summaries.entries()) {
      if ((raw.status === 'running' || raw.status === 'awaiting_permission') && raw.origin !== 'subagent') ids.push(id);
    }
    return ids;
  }

  /** Asks for the computer's clock alone: a snapshot from past the end of a session, without its entries. */
  readClock(sessionId: string): LiveSessionRequest {
    const request = this.sessionState(sessionId);
    const pending = this.pending.get(request.id);
    if (pending !== undefined) pending.clockOnly = true;
    return request;
  }

  unwatchSession(sessionId: string): LiveSessionRequest {
    identifier(sessionId);
    if (!this.swarmsOnly.delete(sessionId)) this.buffered.delete(sessionId);
    return this.request('sessions.unwatch', { sessionId });
  }

  sendText(
    sessionId: string,
    message: string,
    attachments: AttachmentRecord[] = [],
    refs: ContentRefItem[] = [],
    requestId?: string,
  ): LiveSessionRequest {
    return this.textRequest('sessions.prompt', sessionId, message, attachments, refs, requestId);
  }

  queueText(
    sessionId: string,
    message: string,
    attachments: AttachmentRecord[] = [],
    refs: ContentRefItem[] = [],
    requestId?: string,
  ): LiveSessionRequest {
    return this.textRequest('sessions.queue', sessionId, message, attachments, refs, requestId);
  }

  /**
   * Whether the message sent with this `requestId` to `scope`, a session or a Bot, arrived. Older
   * computers answer `unknown_method`, and run a message sent again a second time.
   */
  checkSend(scope: string, requestId: string): LiveSessionRequest {
    return this.request('sessions.checkSend', { scope: identifier(scope), requestId: identifier(requestId) });
  }

  rewindSession(
    sessionId: string,
    entryId: string,
    draftText: string,
    attachments: AttachmentRecord[] = [],
    refs: ContentRefItem[] = [],
  ): LiveSessionRequest {
    return this.request('sessions.rewind', {
      sessionId: identifier(sessionId),
      entryId: identifier(entryId),
      draft: messageContent(draftText, attachments, refs),
    });
  }

  /** Sends the message again whose turn ended at the `turn_end` entry `entryId` with nothing. */
  retryEmptyReply(sessionId: string, entryId: string, requestId: string): LiveSessionRequest {
    return this.request('sessions.retryEmpty', {
      sessionId: identifier(sessionId),
      entryId: identifier(entryId),
      requestId,
    });
  }

  putBackSession(sessionId: string): LiveSessionRequest {
    return this.request('sessions.putBack', { sessionId: identifier(sessionId) });
  }

  switchSessionAgent(
    sessionId: string,
    agentId: string,
    message: string,
    options: Record<string, string | boolean> = {},
    summarize: boolean = false,
    attachments: AttachmentRecord[] = [],
    refs: ContentRefItem[] = [],
    provider?: SessionProviderView | null,
    requestId?: string,
  ): LiveSessionRequest {
    const content = messageContent(message, attachments, refs);
    if (content.length === 0) throw new Error('Message text is empty');
    const params: WireObject = { sessionId: identifier(sessionId), agentId: identifier(agentId), content };
    if (requestId !== undefined) params.requestId = requestId;
    if (Object.keys(options).length > 0) params.options = options;
    if (summarize) params.summarize = true;
    if (provider !== undefined) params.provider = encodeSessionProviderView(provider);
    return this.request('sessions.switchAgent', params);
  }

  setSessionProvider(
    sessionId: string,
    provider: SessionProviderView | null,
    sameProtocol?: boolean,
  ): LiveSessionRequest {
    const params: WireObject = {
      sessionId: identifier(sessionId),
      provider: encodeSessionProviderView(provider),
    };
    if (sameProtocol !== undefined) params.sameProtocol = sameProtocol;
    return this.request('sessions.setProvider', params);
  }

  sessionOutline(sessionId: string): LiveSessionRequest {
    return this.request('sessions.outline', { sessionId: identifier(sessionId) });
  }

  searchFiles(projectPath: string, query: string): LiveSessionRequest {
    return this.request('files.search', { projectPath, query });
  }

  addProjectAttachment(projectPath: string, path: string): LiveSessionRequest {
    return this.request('attachments.add', { source: { projectPath, path }, thumb: null });
  }

  listPluginRefs(): LiveSessionRequest {
    return this.request('plugins.refs', null);
  }

  searchPluginMentions(pluginId: string, source: string, query: string): LiveSessionRequest {
    return this.request('plugins.mentionSearch', { pluginId: identifier(pluginId), source: identifier(source), query });
  }

  browserTabs(sessionId: string): LiveSessionRequest {
    return this.request('browser.tabs', { sessionId: identifier(sessionId) });
  }

  starState(): LiveSessionRequest {
    return this.request('star.state', null);
  }

  starAdd(): LiveSessionRequest {
    return this.request('star.add', null);
  }

  starDismiss(): LiveSessionRequest {
    return this.request('star.dismiss', null);
  }

  starOpened(): LiveSessionRequest {
    return this.request('star.opened', null);
  }

  accountAttach(delegated: DelegatedDaemon): LiveSessionRequest {
    return this.request('account.attach', {
      account: {
        id: delegated.account.id,
        email: delegated.account.email,
        name: delegated.account.name ?? null,
        avatarUrl: delegated.account.avatarUrl ?? null,
      },
      subscription: delegated.subscription,
      refreshToken: delegated.refreshToken,
    });
  }

  updatePromptSuggestions(enabled: boolean): LiveSessionRequest {
    return this.request('settings.update', { patch: { general: { promptSuggestions: enabled } } });
  }

  addAttachment(name: string, mimeType: string, thumb: string | null): LiveSessionRequest {
    if (name.trim().length === 0) throw new Error('Attachment name is empty');
    if (mimeType.trim().length === 0) throw new Error('Attachment MIME type is empty');
    return this.request('attachments.add', { source: { bytes: null, name, mimeType }, thumb });
  }

  heldAttachments(ids: string[]): LiveSessionRequest {
    return this.request('attachments.held', { ids: ids.map(identifier) });
  }

  removeAttachment(id: string): LiveSessionRequest {
    return this.request('attachments.remove', { id: identifier(id) });
  }

  page(sessionId: string, before: number): LiveSessionRequest {
    return this.request('sessions.page', { sessionId, before: sequence(before) });
  }

  show(sessionIds: string[]): LiveSessionRequest {
    return this.request('sessions.show', { sessionIds, patchResync: true });
  }

  sessionAction(method: 'cancel' | 'resumeQueue' | 'retry', sessionId: string): LiveSessionRequest {
    return this.request(`sessions.${method}`, { sessionId });
  }

  /**
   * Retries the latest failed turn, optionally switching to another agent atomically on the host.
   * Never resumes paused queued user messages; those remain paused until the user taps Resume.
   */
  retrySession(
    sessionId: string,
    switchAgent?: RetrySwitchAgentParams,
    failure?: RetryTarget,
    startOver?: boolean,
  ): LiveSessionRequest {
    const params: WireObject = { sessionId: identifier(sessionId) };
    if (startOver === true) {
      params.startOver = true;
      return this.request('sessions.retry', params);
    }
    if (failure !== undefined) {
      const clicked: RetryTarget = { noticeId: identifier(failure.noticeId), turnId: identifier(failure.turnId) };
      params.failure = clicked;
    }
    if (switchAgent !== undefined) {
      const target: WireObject = { agentId: identifier(switchAgent.agentId) };
      if (switchAgent.options !== undefined && Object.keys(switchAgent.options).length > 0) {
        target.options = switchAgent.options;
      }
      if (switchAgent.provider !== undefined) {
        target.provider = encodeSessionProviderView(switchAgent.provider);
      }
      if (switchAgent.summarize === true) {
        target.summarize = true;
      }
      if (switchAgent.language !== undefined && switchAgent.language.length > 0) {
        target.language = switchAgent.language;
      }
      params.switchAgent = target;
    }
    return this.request('sessions.retry', params);
  }

  queueAction(method: 'unqueue' | 'sendNow' | 'steer', sessionId: string, itemId: string): LiveSessionRequest {
    return this.request(`sessions.${method}`, { sessionId, itemId });
  }

  moveQueued(sessionId: string, itemId: string, beforeItemId: string | null): LiveSessionRequest {
    const params = buildMoveQueuedParams(
      identifier(sessionId),
      identifier(itemId),
      beforeItemId === null ? null : identifier(beforeItemId),
    );
    return this.request(MOVE_QUEUED_METHOD, {
      sessionId: params.sessionId,
      itemId: params.itemId,
      beforeItemId: params.beforeItemId,
    });
  }

  setConfig(sessionId: string, optionId: string, value: string | boolean): LiveSessionRequest {
    return this.request('sessions.setConfigOption', { sessionId, optionId, value });
  }

  respond(sessionId: string, requestId: string, optionId: string, note?: string): LiveSessionRequest {
    const params: WireObject = { sessionId, requestId, optionId };
    if (note) params.note = note;
    return this.request('permissions.respond', params);
  }

  answer(sessionId: string, requestId: string, answers: QuestionAnswer[]): LiveSessionRequest {
    return this.request('permissions.respond', { sessionId, requestId, answers });
  }

  respondWithValues(sessionId: string, requestId: string, values: Record<string, ElicitationFormValue>): LiveSessionRequest {
    return this.request('permissions.respond', { sessionId, requestId, values: encodeElicitationValues(values) });
  }

  answerDeviceAccess(sessionId: string, entryId: string, decision: DeviceAccessChoice): LiveSessionRequest {
    return this.request('devices.answerAccess', { sessionId: identifier(sessionId), entryId: identifier(entryId), decision });
  }

  revokeDeviceAccess(sessionId: string, deviceId: string): LiveSessionRequest {
    return this.request('devices.revokeAccess', { sessionId: identifier(sessionId), deviceId: identifier(deviceId) });
  }

  answerProjectMcp(sessionId: string, entryId: string, decision: ProjectMcpChoice, shown?: string[]): LiveSessionRequest {
    const params: WireObject = { sessionId: identifier(sessionId), entryId: identifier(entryId), decision };
    if (decision !== 'skip' && shown !== undefined && shown.length > 0) params.shown = shown;
    return this.request('sessions.answerProjectMcp', params);
  }

  answerProjectHooks(sessionId: string, entryId: string, decision: ProjectHooksChoice): LiveSessionRequest {
    return this.request('sessions.answerProjectHooks', { sessionId: identifier(sessionId), entryId: identifier(entryId), decision });
  }

  answerExtensionChange(sessionId: string, entryId: string, decision: ExtensionChangeDecision, shown?: string[]): LiveSessionRequest {
    const params: WireObject = { sessionId: identifier(sessionId), entryId: identifier(entryId), decision };
    if (decision === 'confirm' && shown !== undefined && shown.length > 0) params.shown = shown;
    return this.request('market.answerExtensionChange', params);
  }

  answerMcpChange(sessionId: string, entryId: string, decision: McpChangeDecision): LiveSessionRequest {
    return this.request('market.answerMcpChange', { sessionId: identifier(sessionId), entryId: identifier(entryId), decision });
  }

  undoExtensionChange(sessionId: string, entryId: string): LiveSessionRequest {
    return this.request('market.undoExtensionChange', { sessionId: identifier(sessionId), entryId: identifier(entryId) });
  }

  undoMcpChange(sessionId: string, entryId: string): LiveSessionRequest {
    return this.request('market.undoMcpChange', { sessionId: identifier(sessionId), entryId: identifier(entryId) });
  }

  answerMemory(sessionId: string, entryId: string, remember: boolean): LiveSessionRequest {
    return this.request('sessions.answerMemory', {
      sessionId: identifier(sessionId),
      entryId: identifier(entryId),
      decision: remember ? 'remember' : 'skip',
    });
  }

  undoMemory(sessionId: string, entryId: string): LiveSessionRequest {
    return this.request('sessions.undoMemory', { sessionId: identifier(sessionId), entryId: identifier(entryId) });
  }

  answerControlAsk(sessionId: string, entryId: string, outcome: ControlAskAnswer): LiveSessionRequest {
    return this.request('control.answerAsk', { sessionId: identifier(sessionId), entryId: identifier(entryId), outcome });
  }

  answerComputerApp(sessionId: string, entryId: string, decision: ComputerAppChoice): LiveSessionRequest {
    return this.request('computer.answerApp', { sessionId: identifier(sessionId), entryId: identifier(entryId), decision });
  }

  declineComputerSetup(sessionId: string, entryId: string): LiveSessionRequest {
    return this.request('computer.declineSetup', { sessionId: identifier(sessionId), entryId: identifier(entryId) });
  }

  declineFileAccess(sessionId: string, entryId: string): LiveSessionRequest {
    return this.request('fileAccess.decline', encodeFileAccessDeclineParams(identifier(sessionId), identifier(entryId)));
  }

  dismissFileAccessFallback(sessionId: string, entryId: string): LiveSessionRequest {
    return this.request(
      'fileAccess.dismissFallback',
      encodeFileAccessDismissFallbackParams(identifier(sessionId), identifier(entryId)),
    );
  }

  answerBrowserOrigin(sessionId: string, entryId: string, decision: SiteAccessChoice): LiveSessionRequest {
    return this.request('browser.answerOrigin', { sessionId: identifier(sessionId), entryId: identifier(entryId), decision });
  }

  answerSettingsChange(sessionId: string, entryId: string, decision: SettingsChangeDecision): LiveSessionRequest {
    return this.request('settings.answerChange', { sessionId: identifier(sessionId), entryId: identifier(entryId), decision });
  }

  undoSettingsChange(sessionId: string, entryId: string): LiveSessionRequest {
    return this.request('settings.undoChange', { sessionId: identifier(sessionId), entryId: identifier(entryId) });
  }

  answerSurfaceAccess(sessionId: string, entryId: string, decision: SurfaceAccessChoice): LiveSessionRequest {
    return this.request('surfaces.answerAccess', { sessionId: identifier(sessionId), entryId: identifier(entryId), decision });
  }

  revokeTerminalAccess(sessionId: string, terminalId: string): LiveSessionRequest {
    return this.request('terminals.revokeAccess', { sessionId: identifier(sessionId), terminalId: identifier(terminalId) });
  }

  getHostSettings(): LiveSessionRequest {
    return this.request('settings.get', null);
  }

  updateHostSettings(patch: HostSettingsPatch): LiveSessionRequest {
    const params: WireObject = { patch: encodeHostSettingsPatch(patch) };
    const disabled = patch.disabledAgents;
    if (disabled !== undefined && !Array.isArray(disabled)) params.disabledAgentIds = [identifier(disabled.agentId)];
    return this.request('settings.update', params);
  }

  setShellPath(shellPath: string): LiveSessionRequest {
    return this.request('settings.setShellPath', { path: shellPath });
  }

  /** Adds an agent to a harness, in a folder on the host or, for null, one the host makes. */
  addAgent(harnessId: string, name: string, folder: string | null): LiveSessionRequest {
    return this.request('settings.addAgent', { harnessId: identifier(harnessId), name, folder });
  }

  /** `trash` also moves a folder the host made for the agent to the trash. */
  removeAgent(agentId: string, trash: boolean): LiveSessionRequest {
    return this.request('settings.removeAgent', { agentId: identifier(agentId), trash });
  }

  removeCustomAgent(agentId: string): LiveSessionRequest {
    // The page does not ask about the agent's folder, so the folder stays.
    return this.request('settings.removeAgent', { agentId: identifier(agentId), trash: false });
  }

  renameAgent(agentId: string, name: string): LiveSessionRequest {
    return this.request('settings.renameAgent', { agentId: identifier(agentId), name });
  }

  /** The program every agent of the harness runs; the host checks that it may run it. */
  setAgentBinary(harnessId: string, path: string): LiveSessionRequest {
    return this.request('settings.setAgentBinary', { harnessId: identifier(harnessId), path });
  }

  setAgentColor(agentId: string, color: string): LiveSessionRequest {
    return this.request('settings.setAgentColor', { agentId: identifier(agentId), color });
  }

  removeAllSessions(): LiveSessionRequest {
    return this.request('sessions.removeAll', {});
  }

  // Diagnostics & Debug Mode (iOS PR #90)
  diagnosticsStatus(): LiveSessionRequest {
    return this.request('diagnostics.status', null);
  }

  diagnosticsStartRecording(): LiveSessionRequest {
    return this.request('diagnostics.startRecording', null);
  }

  diagnosticsStopRecording(): LiveSessionRequest {
    return this.request('diagnostics.stopRecording', null);
  }

  diagnosticsClearVerbose(): LiveSessionRequest {
    return this.request('diagnostics.clearVerbose', null);
  }

  diagnosticsRestartNormally(): LiveSessionRequest {
    return this.request('diagnostics.restartNormally', null);
  }

  // Computer Use Read-Only State & Emergency Controls (iOS PR #89)
  computerStatus(): LiveSessionRequest {
    return this.request('computer.status', null);
  }

  // The host does nothing for a session that does not have the computer, and answers as if it had.
  computerHandBack(sessionId: string): LiveSessionRequest {
    return this.request('computer.handBack', { sessionId: identifier(sessionId) });
  }

  computerStop(sessionId: string): LiveSessionRequest {
    return this.request('computer.stop', { sessionId: identifier(sessionId) });
  }

  // Host Updates / Fleet Update (iOS PR #46)
  updatesStatus(): LiveSessionRequest { return this.request('updates.status', null); }
  // Every session at work on the host, also the routine runs and workflow steps `sessions.list` leaves out.
  hostRunningWork(): LiveSessionRequest { return this.request('updates.runningWork', null); }
  updatesCheck(): LiveSessionRequest { return this.request('updates.check', null); }
  updatesDownload(): LiveSessionRequest { return this.request('updates.download', null); }
  updatesDownloadOnly(): LiveSessionRequest { return this.request('updates.downloadOnly', null); }
  updatesConfirm(requestId: string, action: UpdateConfirmationAction): LiveSessionRequest {
    return this.request('updates.confirm', { requestId: identifier(requestId), action });
  }
  updatesRestart(): LiveSessionRequest { return this.request('updates.restart', null); }
  updatesCancel(): LiveSessionRequest { return this.request('updates.cancel', null); }
  updatesDismiss(): LiveSessionRequest { return this.request('updates.dismiss', null); }

  // Host Load & Power (iOS PR #1)
  watchHostLoad(): LiveSessionRequest {
    return this.request('host.load.watch', null);
  }

  unwatchHostLoad(): LiveSessionRequest {
    return this.request('host.load.unwatch', null);
  }

  // Sharing & Cloudflare
  setAutoPublish(enabled: boolean): LiveSessionRequest {
    return this.request('sharing.setAuto', { enabled });
  }

  refreshSharing(): LiveSessionRequest {
    return this.request('sharing.refresh', null);
  }

  connectCloudflare(token: string, accountId?: string): LiveSessionRequest {
    return this.request('sharing.connect', { token, accountId: accountId ?? null });
  }

  removeCloudflare(): LiveSessionRequest {
    return this.request('sharing.remove', null);
  }

  openSharedLink(id: string): LiveSessionRequest {
    return this.request('sharing.openLink', { id: identifier(id) });
  }

  shareVisitors(id: string): LiveSessionRequest {
    return this.request('sharing.visitors', { id: identifier(id) });
  }

  unpublishShared(id: string): LiveSessionRequest {
    return this.request('sharing.unpublish', { id: identifier(id) });
  }

  // Installed Plugins
  listPlugins(): LiveSessionRequest { return this.request('plugins.list', null); }

  setPluginEnabled(id: string, enabled: boolean): LiveSessionRequest {
    return this.request('plugins.setEnabled', { pluginId: identifier(id), enabled });
  }

  setPluginSetting(id: string, key: string, value: boolean | string | null): LiveSessionRequest {
    return this.request('plugins.setSetting', { pluginId: identifier(id), key, value });
  }

  setPluginSecret(id: string, key: string, value: string | null): LiveSessionRequest {
    return this.request('plugins.setSecret', { pluginId: identifier(id), key, value });
  }

  checkPluginUpdates(): LiveSessionRequest { return this.request('plugins.checkUpdates', null); }

  applyPluginUpdate(id: string, updateToken?: string): LiveSessionRequest {
    const pluginId = identifier(id);
    if (updateToken === undefined) return this.request('plugins.applyUpdate', { pluginId });
    return this.request('plugins.applyUpdate', { pluginId, updateToken });
  }

  declinePluginUpdate(id: string): LiveSessionRequest {
    return this.request('plugins.declineUpdate', { pluginId: identifier(id) });
  }

  rollBackPlugin(id: string): LiveSessionRequest {
    return this.request('plugins.rollBack', { pluginId: identifier(id) });
  }

  uninstallPlugin(id: string): LiveSessionRequest {
    return this.request('plugins.uninstall', { pluginId: identifier(id) });
  }

  // Remote Access, Activity & Own Relay
  remoteStatus(): LiveSessionRequest { return this.request('remote.status', null); }

  remoteActivity(deviceId: string): LiveSessionRequest {
    return this.request('remote.activity', { id: identifier(deviceId) });
  }

  remoteRetryDirect(): LiveSessionRequest { return this.request('remote.retryDirect', null); }
  remoteRetryRelay(): LiveSessionRequest { return this.request('remote.retryRelay', null); }
  remoteMeasureRelays(): LiveSessionRequest { return this.request('remote.measureRelays', null); }

  remoteAddOwnRelay(input: AddOwnRelayInput): LiveSessionRequest {
    const params: WireObject = {
      url: input.url,
      key: input.key,
      pin: input.pin,
    };
    if (input.name !== undefined) params.name = input.name;
    return this.request('remote.addOwnRelay', params);
  }

  remoteUpdateOwnRelay(input: UpdateOwnRelayInput): LiveSessionRequest {
    const params: WireObject = { id: identifier(input.id) };
    if (input.name !== undefined) params.name = input.name;
    if (input.url !== undefined) params.url = input.url;
    if (input.key !== undefined) params.key = input.key;
    if (input.pin !== undefined) params.pin = input.pin;
    if (input.enabled !== undefined) params.enabled = input.enabled;
    return this.request('remote.updateOwnRelay', params);
  }

  remoteRemoveOwnRelay(id: string): LiveSessionRequest {
    return this.request('remote.removeOwnRelay', { id: identifier(id) });
  }

  remoteReorderRelays(order: string[]): LiveSessionRequest {
    return this.request('remote.reorderRelays', { order: order.slice() });
  }

  remoteSetRelayMode(mode: RelayRoutingMode): LiveSessionRequest {
    return this.request('remote.setRelayMode', { mode });
  }

  // Full Notifications Choices
  setNotifications(patch: HostNotificationsPatch): LiveSessionRequest {
    return this.request('notifications.set', encodeNotificationsPatch(patch));
  }

  // Agents, Harnesses & Providers
  agentEnvironment(): LiveSessionRequest { return this.request('agents.environment', null); }
  reloadEnvironment(): LiveSessionRequest { return this.request('agents.reloadEnvironment', null); }
  checkAgents(agentId?: string): LiveSessionRequest {
    if (agentId !== undefined && agentId.length > 0) {
      return this.request('agents.check', { agentId: identifier(agentId) });
    }
    return this.request('agents.check', null);
  }
  checkAgentUpdates(): LiveSessionRequest { return this.request('agents.checkUpdates', null); }

  installAgentMethod(agentId: string, methodId?: string): LiveSessionRequest {
    const params: WireObject = { agentId: identifier(agentId) };
    if (methodId !== undefined && methodId.length > 0) params.method = methodId;
    return this.request('agents.install', params);
  }

  reinstallAgent(agentId: string): LiveSessionRequest {
    return this.request('agents.reinstall', { agentId: identifier(agentId) });
  }

  uninstallAgent(agentId: string, removeProgram: boolean = false): LiveSessionRequest {
    return this.request('agents.uninstall', { agentId: identifier(agentId), removeProgram });
  }

  updateAgent(agentId: string): LiveSessionRequest {
    return this.request('agents.update', { agentId: identifier(agentId) });
  }

  updateAgentCli(agentId: string): LiveSessionRequest {
    return this.request('agents.updateCli', { agentId: identifier(agentId) });
  }

  retryAgent(agentId: string): LiveSessionRequest {
    return this.request('agents.retry', { agentId: identifier(agentId) });
  }

  cancelAgentTask(agentId: string): LiveSessionRequest {
    return this.request('agents.cancelTask', { agentId: identifier(agentId) });
  }

  skipAgentUpdate(agentId: string): LiveSessionRequest {
    return this.request('agents.skipUpdate', { agentId: identifier(agentId) });
  }

  unskipAgentUpdate(agentId: string): LiveSessionRequest {
    return this.request('agents.unskipUpdate', { agentId: identifier(agentId) });
  }

  authenticateAgent(agentId: string, methodId: string, signInId?: string): LiveSessionRequest {
    const params: WireObject = {
      agentId: identifier(agentId),
      methodId: identifier(methodId),
    };
    if (signInId !== undefined && signInId.length > 0) params.signInId = signInId;
    return this.request('agents.authenticate', params);
  }

  cancelAgentSignIn(agentId: string, signInId?: string): LiveSessionRequest {
    const params: WireObject = { agentId: identifier(agentId) };
    if (signInId !== undefined && signInId.length > 0) params.signInId = signInId;
    return this.request('agents.cancelSignIn', params);
  }

  logoutAgent(agentId: string): LiveSessionRequest {
    return this.request('agents.logout', { agentId: identifier(agentId) });
  }

  refreshAgentAccount(agentId: string): LiveSessionRequest {
    return this.request('agents.refreshAccount', { agentId: identifier(agentId) });
  }

  setAgentSubscription(agentId: string, change: SubscriptionChange): LiveSessionRequest {
    const params: Record<string, Object | null> = { agentId: identifier(agentId) };
    if (change.day === undefined && change.renews === undefined) throw new Error('Missing subscription change');
    if (change.day !== undefined) {
      if (change.day !== null && !validSubscriptionDay(change.day)) throw new Error('Invalid subscription day');
      params['day'] = change.day;
    }
    if (change.renews !== undefined) {
      if (change.renews !== null && typeof change.renews !== 'boolean') throw new Error('Invalid renewal choice');
      params['renews'] = change.renews;
    }
    return this.request('agents.setSubscription', params);
  }

  /** Saves a key for the agent, or for one of the providers it signs in to by itself. */
  setAgentApiKey(agentId: string, key: string, providerId?: string): LiveSessionRequest {
    if (providerId !== undefined && providerId.length > 0) {
      return this.setAgentProviderKey(agentId, providerId, key);
    }
    return this.request('agents.setApiKey', { agentId: identifier(agentId), key });
  }

  clearAgentApiKey(agentId: string): LiveSessionRequest {
    return this.request('agents.clearApiKey', { agentId: identifier(agentId) });
  }

  // The key of one of the providers the agent signs in to itself; `agents.setApiKey` is the agent's own.
  setAgentProviderKey(agentId: string, providerId: string, key: string): LiveSessionRequest {
    return this.request('agents.providerAction', {
      agentId: identifier(agentId), providerId: identifier(providerId), action: 'set-key', key,
    });
  }

  claudeSettings(agentId: string): LiveSessionRequest {
    return this.request('agents.claudeSettings', { agentId: identifier(agentId) });
  }

  /** '5m', '1h', or null for Claude Code's own choice. */
  setPromptCacheTtl(agentId: string, value: string | null): LiveSessionRequest {
    return this.request('agents.setClaudeSetting', {
      agentId: identifier(agentId), change: { setting: 'promptCacheTtl', value },
    });
  }

  autoCompactSettings(agentId: string): LiveSessionRequest {
    return this.request('agents.autoCompact', { agentId: identifier(agentId) });
  }

  /** A null model means every model, and a null value the harness's own choice. */
  setAutoCompact(agentId: string, model: string | null, value: number | null): LiveSessionRequest {
    return this.request('agents.setAutoCompact', { agentId: identifier(agentId), change: { model, value } });
  }

  lightAgents(): LiveSessionRequest { return this.request('agents.lightAgents', null); }

  draftReport(language: string, error: string = ''): LiveSessionRequest {
    const screened = safeReportText(error).slice(0, 4000);
    return this.request('agents.draftReport', {
      language, origin: null, sessionId: null, agentId: null, error: screened.length > 0 ? screened : null,
    });
  }

  buildHostReport(description: string, range: ReportRange, extra: ReportExtra, context?: ReportContext): LiveSessionRequest {
    const ctx: WireObject | null = context === undefined ? null : {
      sessionId: context.sessionId ?? null,
      agentId: context.agentId ?? null,
      error: context.error ?? null,
    };
    return this.request('host.report', {
      request: {
        description,
        range: encodeReportRange(range),
        extras: encodeReportExtra(extra),
        context: ctx,
      },
    });
  }

  buildReport(description: string, range: string, extras: string[], context?: ReportContext): LiveSessionRequest {
    const ctx: WireObject | null = context === undefined ? null : {
      sessionId: context.sessionId ?? null,
      agentId: context.agentId ?? null,
      error: context.error ?? null,
    };
    return this.request('host.report', {
      request: { description, range: { kind: range }, extras, context: ctx },
    });
  }

  submitReport(ref: string): LiveSessionRequest {
    return this.request('host.submitReport', { ref: identifier(ref) });
  }

  answerReport(sessionId: string, entryId: string, outcome: ProblemReportOutcome): LiveSessionRequest {
    const payload: WireObject = outcome.kind === 'sent'
      ? { kind: 'sent', reportId: outcome.reportId ?? '' }
      : { kind: outcome.kind };
    return this.request('sessions.answerReport', {
      sessionId: identifier(sessionId),
      entryId: identifier(entryId),
      outcome: payload,
    });
  }

  answerPublish(
    sessionId: string,
    entryId: string,
    decision: MarketPublishDecision,
    visibility?: MarketPublishVisibility,
    notes?: string,
    handle?: string,
  ): LiveSessionRequest {
    const params: WireObject = { sessionId: identifier(sessionId), entryId: identifier(entryId), decision };
    if (decision === 'confirm') {
      if (visibility !== undefined) params.visibility = visibility;
      if (notes !== undefined) params.notes = notes;
      if (handle !== undefined && handle.length > 0) params.handle = handle;
    }
    return this.request('market.answerPublish', params);
  }

  listWorkflowSuggestions(sessionId: string): LiveSessionRequest {
    return this.request('workflows.suggestions', { sessionId: identifier(sessionId) });
  }

  workflowSuggestionFile(id: string): LiveSessionRequest {
    return this.request('workflows.suggestionFile', { id: identifier(id) });
  }

  answerWorkflowSuggestion(
    id: string,
    reply: WorkflowSuggestionReply,
    agentId?: string,
    options?: Record<string, string | boolean>,
  ): LiveSessionRequest {
    const params: WireObject = { id: identifier(id), answer: reply };
    if (agentId !== undefined && agentId.length > 0) params.agentId = agentId;
    if (options !== undefined && Object.keys(options).length > 0) params.options = options;
    return this.request('workflows.answerSuggestion', params);
  }

  genUiSaveState(sessionId: string, entryId: string, state: GenUiStateMap): LiveSessionRequest {
    return this.request('genui.saveState', { sessionId: identifier(sessionId), entryId: identifier(entryId), state });
  }

  genUiSubmit(
    sessionId: string,
    entryId: string,
    action: string,
    state: GenUiStateMap,
    label?: string,
    summary?: string,
    payload?: GenUiStateMap,
  ): LiveSessionRequest {
    const params: WireObject = { sessionId: identifier(sessionId), entryId: identifier(entryId), action, state };
    if (label !== undefined && label.length > 0) params.label = label;
    if (summary !== undefined && summary.length > 0) params.summary = summary;
    if (payload !== undefined && Object.keys(payload).length > 0) params.payload = payload;
    return this.request('genui.submit', params);
  }

  genUiDismiss(sessionId: string, entryId: string): LiveSessionRequest {
    return this.request('genui.dismiss', { sessionId: identifier(sessionId), entryId: identifier(entryId) });
  }

  genUiPromote(sessionId: string, entryId: string): LiveSessionRequest {
    return this.request('genui.promote', { sessionId: identifier(sessionId), entryId: identifier(entryId) });
  }

  hasOptimistic(sessionId: string): boolean { return this.optimistic.get(sessionId)?.waiting === true; }

  ownDeviceId(): string { return this.deviceId; }

  rawThreadState(sessionId: string): RawSessionThreadState | undefined {
    const raw = this.threads.get(sessionId);
    if (raw === undefined) return undefined;
    return {
      entries: raw.entries,
      queue: array(raw.session.queue ?? []).map(object),
      older: raw.older,
      agentId: text(raw.session.agentId) || undefined,
      provider: raw.session.provider === null ? null : parseSessionProviderView(raw.session.provider),
    };
  }

  takeSettledOptimistic(sessionId: string): string[] {
    return this.optimistic.get(sessionId)?.takeSettled() ?? [];
  }

  beginOptimistic(
    sessionId: string,
    id: string,
    message: string,
    steered: boolean,
    at: number,
    receipt?: OptimisticReceipt,
    attachments: AttachmentRecord[] = [],
    refs: ContentRefItem[] = [],
  ): SessionThread | undefined {
    const thread = this.threads.get(sessionId);
    if (thread === undefined) return undefined;
    let queue = this.optimistic.get(sessionId);
    if (queue === undefined) {
      queue = new OptimisticSend();
      this.optimistic.set(sessionId, queue);
    }
    queue.append(thread.entries, id, message, steered, at, receipt, attachments, refs);
    return this.mapThread(thread);
  }

  rollbackOptimistic(sessionId: string, id: string): boolean {
    return this.optimistic.get(sessionId)?.remove(id) === true;
  }

  thread(sessionId: string): SessionThread | undefined {
    const thread = this.threads.get(sessionId);
    return thread === undefined ? undefined : this.mapThread(thread);
  }

  threadSequence(sessionId: string): number | undefined {
    return this.threads.get(sessionId)?.seq;
  }

  private textRequest(
    method: string,
    sessionId: string,
    message: string,
    attachments: AttachmentRecord[],
    refs: ContentRefItem[] = [],
    requestId?: string,
  ): LiveSessionRequest {
    identifier(sessionId);
    const content = messageContent(message, attachments, refs);
    if (content.length === 0) throw new Error('Message text is empty');
    const params: WireObject = { sessionId, content };
    if (requestId !== undefined) params.requestId = requestId;
    return this.request(method, params);
  }

  // Clear pending requests on transport loss. Request IDs stay monotonic to reject late replies.
  reset(): void {
    this.pending.clear();
    this.latestSharing = undefined;
    this.summaries.clear();
    this.removalParents.clear();
    this.setupFailures.clear();
    this.summaryCache.clear();
    this.threads.clear();
    this.buffered.clear();
    this.swarmsOnly.clear();
    this.agentNames.clear();
    this.optimistic.clear();
    this.sessionListRev = undefined;
    this.sessionsNeedsBaselineSync = true;
    this.sessionsSyncEpoch++;
  }

  failRequest(requestId: number, message: string): LiveSessionUpdate | null {
    const pending = this.pending.get(requestId);
    if (pending === undefined) return null;
    this.pending.delete(requestId);
    const request = pending.request;
    if (pending.readAhead !== true) this.releaseBuffer(request);
    return { error: { requestId, method: request.method, sessionId: text(request.params?.sessionId) || undefined, code: 'transport', message } };
  }

  private releaseBuffer(request: LiveSessionRequest): void {
    if (!readsThread(request)) return;
    const sessionId = text(request.params?.sessionId);
    for (const pending of this.pending.values()) {
      if (pending.readAhead !== true && pending.request.params?.sessionId === sessionId && readsThread(pending.request)) return;
    }
    this.buffered.delete(sessionId);
  }

  private invalidateRegistration(id: string, update: LiveSessionUpdate): void {
    // The event and the local acknowledgement can arrive in either order. Only the first
    // invalidates outstanding lists, so a confirmation read started afterwards can finish.
    if (!id || this.removedAgents.has(id)) return;
    this.agentsThrough = this.nextId - 1;
    this.removedAgents.add(id);
    update.removedAgentId = id;
  }

  // Accept decoded JSON or JSON text. null means the message belongs to another handler.
  receive(message: unknown, forwardAgentStatus: boolean = false): LiveSessionUpdate | null {
    let request: LiveSessionRequest | undefined;
    let sessionId: string | undefined;
    let listEpoch: number | undefined;
    let resyncSessionId: string | undefined;
    try {
      const raw = object(typeof message === 'string' ? JSON.parse(message) : message);
      if (raw.type === 'response' || raw.type === 'error') {
        const id = sequence(raw.id);
        const pending = this.pending.get(id);
        if (pending === undefined) return null;
        request = pending.request;
        sessionId = text(request.params?.sessionId) || undefined;
        this.pending.delete(id);
        if (raw.type === 'error') {
          if (pending.readAhead !== true) this.releaseBuffer(request);
          const error = object(raw.error);
          const data = error.data === undefined || error.data === null ? {} : object(error.data);
          const errorMsg = text(error.message);
          return { error: { requestId: id, method: request.method, sessionId,
            code: text(error.code) || 'internal', message: errorMsg.trim().length > 0 ? errorMsg : '', reason: text(data.reason) || undefined,
            params: data.params, marketCode: text(data.code) || undefined } };
        }
        if (pending.removed) return { ack: { requestId: id, method: request.method, sessionId } };
        // A later snapshot or a settings event already describes the computer. Settle the
        // original call without republishing its older state (including the raw result).
        if (request.method === 'settings.get' || request.method === 'settings.update') {
          if (id <= this.settingsThrough) return { ack: { requestId: id, method: request.method } };
          this.settingsThrough = id;
        }
        if (request.method === 'notifications.get' || request.method === 'notifications.set') {
          if (id <= this.notificationsThrough) return { ack: { requestId: id, method: request.method } };
          this.notificationsThrough = id;
        }
        const refusal = resultFailure(request.method, raw.result);
        if (refusal !== undefined) {
          refusal.requestId = id;
          return { error: refusal };
        }
        if (pending.readAhead !== true && readsThread(request)) resyncSessionId = sessionId;
        const agentList = request.method === 'agents.list' || request.method === 'agents.check';
        if (agentList && id <= this.agentsThrough) return { ack: { requestId: id, method: request.method } };
        if (request.method === 'sessions.list') listEpoch = pending.listSyncEpoch;
        const update = this.response(pending, raw.result);
        if (agentList && update.agents !== undefined) this.agentsThrough = id;
        if (request.method === 'settings.removeAgent') {
          this.invalidateRegistration(text(request.params?.agentId), update);
        }
        if (update.sharingStatus !== undefined) {
          // A later event must win in the viewer cache as well as in the drawer.
          if (id <= this.sharingThrough) {
            // Refresh can itself cause the event. Only the identical reply confirms that read.
            update.sharingStatus = request.method === 'sharing.refresh' && this.latestSharing &&
              JSON.stringify(this.latestSharing) === JSON.stringify(update.sharingStatus) ? this.latestSharing : undefined;
            update.publishedMarks = undefined;
          } else {
            this.sharingThrough = id;
            this.latestSharing = update.sharingStatus;
          }
        }
        // HostSessions publishes the Bot before the caller resumes. Keep the receipt but drop an old Bot.
        if (update.botSendMain !== undefined && pending.welcomeGeneration !== this.connectionGeneration()) {
          update.botChanged = undefined;
        }
        // Only publish samples from this connection in request order, including clock-only reads.
        if (update.hostNow !== undefined) {
          if (update.hostNow <= 0 || pending.welcomeGeneration !== this.connectionGeneration() || id <= this.clockThrough) {
            update.hostNow = undefined;
          } else {
            this.clockThrough = id;
          }
        }
        // A summary can arrive before the promise continuation runs. Capture the boundary here.
        if (pending.onRetryAck !== undefined && sessionId !== undefined) {
          pending.onRetryAck(this.setupFailureRevision(sessionId));
        }
        update.result = raw.result;
        const ack: LiveSessionAck = { requestId: id, method: request.method, sessionId };
        if (request.method === 'sessions.queue') {
          ack.itemId = raw.result === null || raw.result === undefined ? null : text(object(raw.result).itemId) || null;
        }
        update.ack = ack;
        return update;
      }
      const event = raw.type === 'event' ? object(raw.event) : raw;
      if (event.type === 'sharing.changed') {
        const hostEvent = wireEvent(event);
        try {
          hostEvent.sharingStatus = parseSharingStatus(event.status);
        } catch {
          return { hostEvent };
        }
        this.sharingThrough = this.nextId - 1;
        this.latestSharing = hostEvent.sharingStatus;
        return {
          publishedMarks: publishedMarks(event.status),
          sharingStatus: this.latestSharing,
          hostEvent,
        };
      }
      if (event.type === 'diagnostics.changed') {
        return { diagnosticsStatus: parseHostDiagnosticsStatus(event.status ?? event) };
      }
      if (event.type === 'updates.changed') {
        return { updateStatus: parseHostUpdateStatus(event.status ?? event) };
      }
      if (event.type === 'host.load') {
        const snapshot = parseHostLoad(event.load ?? event);
        return snapshot !== undefined ? { hostLoad: snapshot } : {};
      }
      if (event.type === 'host.app') {
        const issue = text(event.issue);
        return { appIssue: issue === 'suspended' || issue === 'unresponsive' ? issue : '' };
      }
      if (event.type === 'plugins.changed') {
        const list = event.plugins !== undefined ? parseInstalledPlugins(event.plugins) : undefined;
        const hostEvent = wireEvent(event);
        return list !== undefined
          ? { installedPlugins: list, pluginsChanged: true, hostEvent }
          : { pluginsChanged: true, hostEvent };
      }
      if (event.type === 'agent.options') {
        const option = parseAgentStartOptions([event.options])[0];
        return option !== undefined ? { agentOptionChanged: option } : {};
      }
      if (event.type === 'agent.removed') {
        const update: LiveSessionUpdate = {};
        this.invalidateRegistration(text(event.agentId), update);
        return update;
      }
      if (event.type === 'agent.status') {
        const raw = event.agent ?? event.status ?? event;
        const rich = parseRichAgentStatus(raw);
        if (rich === undefined || this.removedAgents.has(rich.id)) return {};
        // Even a ready registration can now belong to a different login.
        for (const read of this.pending.values()) {
          if (read.request.method !== 'agents.list' && read.request.method !== 'agents.check') continue;
          if (!read.agentEvents) read.agentEvents = new Map();
          read.agentEvents.set(rich.id, object(raw));
        }
        const update: LiveSessionUpdate = {
          agentChanged: parseLiveAgentStatus(object(raw)), richAgentChanged: this.keepInstallLog(rich),
        };
        if (forwardAgentStatus) update.hostEvent = wireEvent(event);
        return update;
      }
      if (event.type === 'agents.signInLink') {
        const agentId = text(event.agentId);
        const url = text(event.url);
        if (agentId.length === 0 || url.length === 0) return {};
        const signInId = typeof event.signInId === 'string' && event.signInId.length > 0 ? event.signInId : undefined;
        const deviceCode = typeof event.deviceCode === 'string' && event.deviceCode.length > 0 ? event.deviceCode : undefined;
        return { agentSignInLink: { agentId, url, signInId, deviceCode } };
      }
      if (event.type === 'environment.changed') {
        return { hostEnvironment: parseHostEnvironment(event.environment ?? event) };
      }
      if (event.type === 'memory.changed') {
        return { memoryChanged: true, hostEvent: wireEvent(event) };
      }
      if (event.type === 'providers.changed') {
        return { providersChanged: true, hostEvent: wireEvent(event) };
      }
      if (event.type === 'agentProviders.changed') {
        return { agentProvidersChanged: text(event.agentId), hostEvent: wireEvent(event) };
      }
      if (event.type === REMOTE_DISCOVERY_EVENT) {
        const discoveryEvent = parseDiscoveryRequestEvent(event.event);
        return discoveryEvent !== null ? { discoveryEvent } : {};
      }
      if (event.type === 'remote.deviceJoined') {
        return { deviceJoin: parseDeviceJoin(event) };
      }
      if (event.type === 'remote.changed') {
        return { remoteChanged: (event.status ?? event) as Object | null };
      }
      if (event.type === 'forwards.changed') {
        const forwardsStatus = parseForwardsChangedEvent(event);
        return forwardsStatus !== undefined
          ? { forwardsStatus, hostEvent: { type: 'forwards.changed', raw: event as Object } }
          : {};
      }
      if (event.type === 'inbox.changed') {
        const inboxStatus = parseInboxChangedEvent(event);
        return inboxStatus !== undefined
          ? { inboxStatus, hostEvent: { type: 'inbox.changed', raw: event as Object } }
          : {};
      }
      if (event.type === 'settings.changed') {
        this.settingsThrough = this.nextId - 1;
        const rawSettings = event.settings ?? event;
        const settingsObj = optionalObject(rawSettings);
        const cloud = optionalObject(settingsObj?.cloud);
        const general = optionalObject(settingsObj?.general);
        const update: LiveSessionUpdate = {
          settingsChanged: rawSettings as Object | null,
          hostSettings: parseHostSettings(rawSettings),
          hostEvent: wireEvent(event),
        };
        if (cloud !== undefined && typeof cloud.enabled === 'boolean') update.cloudEnabled = cloud.enabled;
        if (general !== undefined && typeof general.promptSuggestions === 'boolean') {
          update.promptSuggestions = general.promptSuggestions;
        }
        return update;
      }
      if (event.type === 'star.changed') {
        const starState = parseStarState(event.state);
        return starState !== undefined ? { starState } : {};
      }
      if (event.type === 'browser.tabs') {
        const sid = text(event.sessionId);
        return sid.length > 0 ? { browserTabsEvent: { sessionId: sid, tabs: parseSessionBrowserTabs(event.tabs) } } : {};
      }
      if (event.type === 'projects.changed') {
        const projects: LiveProject[] = [];
        for (const value of array(event.projects ?? [])) {
          const parsed = mapProject(value);
          if (parsed !== undefined) projects.push(parsed);
        }
        const noProject = event.noProject !== undefined && event.noProject !== null
          ? mapNoProject(event.noProject) : undefined;
        return noProject !== undefined ? { projects, noProject } : { projects };
      }
      if (event.type === 'artifacts.changed') return { artifactsChanged: true, hostEvent: wireEvent(event) };
      if (event.type === 'session.viewers') {
        const sid = text(event.sessionId);
        return sid.length > 0 ? { viewers: { sessionId: sid, viewers: mapSessionViewers(event.viewers) } } : {};
      }
      if (event.type === 'files.changed') {
        const projectPath = text(event.projectPath);
        return projectPath.length > 0 ? { filesChanged: projectPath } : null;
      }
      if (event.type === 'git.changed') {
        const status = mapGitPanelStatus(event.status);
        return status !== undefined ? { gitStatus: status } : {};
      }
      if (event.type === 'bot.changed') {
        const bot = parseBotView(event.bot, this.hostId);
        return bot !== undefined ? { botChanged: bot } : {};
      }
      if (event.type === 'bot.removed') {
        const botId = text(event.botId);
        return botId.length > 0 ? { botRemovedId: botId } : {};
      }
      if (event.type === 'bot.personalChanged') {
        const state = parseBotPersonalState(event);
        return state !== undefined ? { botPersonalState: state } : {};
      }
      if (event.type === 'bot.orderChanged') {
        const order = parseBotOrder(event.order);
        return order !== undefined ? { botOrder: order } : {};
      }
      if (event.type === 'bot.request') {
        const req = parseBotRequest(event.request, this.hostId);
        return req !== undefined ? { botRequest: req } : {};
      }
      if (event.type === 'bot.memoryProposals') {
        const botId = text(event.botId);
        if (botId.length === 0) return {};
        return { botMemoryProposals: { botId, proposals: parseBotMemoryProposals(event.proposals) } };
      }
      if (event.type === 'bot.channelsChanged') {
        const channels: BotChannelView[] = [];
        for (const item of Array.isArray(event.channels) ? event.channels : []) {
          const parsed = parseBotChannelView(item, this.hostId);
          if (parsed !== undefined) channels.push(parsed);
        }
        return { botChannels: channels };
      }
      if (event.type === 'bot.targetsChanged') {
        return { botTargetsChanged: true };
      }
      if (event.type === 'bot.groupsChanged') {
        return { botGroups: parseBotGroupsState(event) };
      }
      if (event.type === 'bot.hostOnline') return {};
      if (event.type === 'sshVault.changed') {
        return { sshVaultSnapshot: parseSshVaultSnapshot(event.snapshot ?? event.vault ?? event) };
      }
      if (event.type === 'ssh.leases') {
        return { sshLeases: parseSshAccessLeases(event.leases) };
      }
      if (event.type === 'agentInbox.changed') {
        const agentInboxEvent = parseAgentInboxChangedEvent(event);
        return agentInboxEvent !== null ? { agentInboxEvent } : {};
      }
      if (event.type === 'workflows.suggestion') {
        const card = parseWorkflowSuggestion(event.suggestion);
        return card !== undefined ? { workflowSuggestion: card } : {};
      }
      if (event.type === 'workflows.changed') {
        return { workflowsChanged: true };
      }
      if (event.type === 'routine.changed') {
        const routineChanged = parseRoutine(event.routine, this.hostId);
        return routineChanged !== undefined ? { routineChanged, hostEvent: wireEvent(event) } : {};
      }
      if (event.type === 'routine.removed') {
        const routineRemovedId = text(event.routineId);
        return routineRemovedId.length > 0 ? { routineRemovedId } : {};
      }
      if (event.type === 'routine.run') {
        const routineRunEvent = parseRoutineRun(event.run);
        return routineRunEvent !== undefined ? { routineRunEvent, hostEvent: wireEvent(event) } : {};
      }
      if (event.type === 'task.changed') {
        const taskView = parseTaskView(event.task, this.hostId, this.hostName);
        const taskChanged = taskView?.summary ?? parseTaskSummary(event.task, this.hostId, this.hostName);
        if (taskChanged === undefined) return {};
        return taskView !== undefined ? { taskChanged, taskView } : { taskChanged };
      }
      if (event.type === 'task.removed') {
        return this.taskRemovalUpdate(text(event.taskId));
      }
      if (event.type === 'attention') {
        const hostAttention = parseHostAttentionEvent(event);
        if (hostAttention !== null) return { hostAttention, hostEvent: wireEvent(event) };
        const taskEnded = parseTaskEndedEvent(event);
        return taskEnded !== null ? { taskEnded } : attentionUpdate(event);
      }
      if (event.type === 'session.summary' || event.type === 'session.removed') {
        const evRev = optionalNumber(event.rev);
        this.advanceSessionListRev(evRev);
        this.applyListEvent(this.summaries, event);
        this.removalParents.delete(event.type === 'session.removed' ? text(event.sessionId) : text(object(event.summary).id));
        for (const pending of this.pending.values()) {
          if (pending.request.method === 'sessions.list') pending.listEvents.push(event);
          if (event.type === 'session.removed' && pending.request.params?.sessionId === event.sessionId) pending.removed = true;
        }
        if (event.type === 'session.removed') {
          const removedSessionId = identifier(event.sessionId);
          this.threads.delete(removedSessionId);
          this.optimistic.delete(removedSessionId);
          this.buffered.delete(removedSessionId);
          const lists = this.partitionedLists();
          return {
            sessions: lists.topLevel,
            subSessions: lists.subSessions,
            archivedSessions: lists.archivedSessions,
            botSessions: lists.botSessions,
            taskSessions: lists.taskSessions,
            routineSessions: lists.routineSessions,
            removedSessionId,
            removedSessionIds: [removedSessionId],
          };
        }
        const summary = object(event.summary);
        // Count reports, including pin and title changes. Only a retry receipt gives this count meaning.
        if (optionalObject(summary.worktree)?.state === 'setup-failed') {
          this.setupFailures.set(identifier(summary.id), this.nextSetupFailure++);
        }
        for (const pending of this.pending.values()) {
          if (pending.request.params?.sessionId === summary.id) pending.summary = summary;
        }
        const prepared = optionalObject(summary.prepared);
        const current = this.threads.get(identifier(summary.id));
        if (current !== undefined) {
          this.threads.set(identifier(summary.id), { ...current, session: { ...current.session, ...summary } });
        }
        const lists = this.partitionedLists();
        return {
          sessions: lists.topLevel,
          subSessions: lists.subSessions,
          archivedSessions: lists.archivedSessions,
          botSessions: lists.botSessions,
          taskSessions: lists.taskSessions,
          routineSessions: lists.routineSessions,
          summary: prepared === undefined ? this.mapSummary(summary) : undefined,
          preparedSessionId: prepared === undefined ? undefined : identifier(summary.id),
          preparedConfig: prepared === undefined ? undefined : configOptions(prepared.config),
        };
      }
      if (event.type === 'session.patches') {
        const batch = object(event.batch);
        sessionId = identifier(batch.sessionId);
        if (this.swarmsOnly.has(sessionId)) {
          const bringsSwarm = array(batch.patches ?? []).some((value: unknown): boolean => {
            const patch = optionalObject(value);
            return optionalObject(patch?.changes)?.swarm !== undefined || optionalObject(patch?.session)?.swarm !== undefined;
          });
          return bringsSwarm ? { hostEvent: wireEvent(event) } : {};
        }
        resyncSessionId = sessionId;
        const waiting = this.buffered.get(sessionId);
        if (waiting !== undefined) {
          waiting.push(batch);
          return {};
        }
        const current = this.threads.get(sessionId);
        if (current === undefined) return {};
        const next = applyBatch(current, batch);
        if (next !== current) this.reconcileBatch(sessionId, current, next, batch);
        return this.publishThread(sessionId, next);
      }
      const eventType = text(event.type);
      if (eventType === 'host:attention') return attentionUpdate(event);
      if (eventType === 'session.patch' || eventType === 'swarm.changed' || eventType === 'swarm.snapshot' ||
        eventType === 'git.pr' || eventType === 'git.reference' ||
        eventType === 'themes.changed' ||
        eventType === 'host:sound' ||
        eventType === 'terminal' ||
        eventType === 'terminals.restarted' ||
        eventType.startsWith('terminal.') ||
        eventType.startsWith('device.') ||
        eventType.startsWith('devices.') ||
        eventType.startsWith('market.') ||
        eventType === 'artifacts.version' ||
        eventType === 'artifacts.activity' ||
        eventType === 'artifacts.comments' ||
        eventType === 'artifacts.runtime' ||
        eventType === 'artifacts.consentAsked' ||
        eventType === 'artifacts.consentSettled' ||
        eventType === 'artifacts.consentsChanged') {
        return { hostEvent: wireEvent(event) };
      }
      return null;
    } catch (cause) {
      if (request !== undefined && listEpoch !== undefined && request.id >= this.latestListId) {
        this.latestListId = request.id;
        if (listEpoch === this.sessionsSyncEpoch) this.markSessionsNeedSync(true);
        else this.sessionListRev = undefined;
      }
      if (request !== undefined) this.releaseBuffer(request);
      if (cause instanceof ReportNotSubmittedError) {
        const error: LiveSessionError = {
          code: 'report_not_submitted',
          message: cause.message,
          reason: cause.reason,
          serverMessage: cause.serverMessage,
          requestId: request?.id,
          method: request?.method,
          sessionId,
        };
        return { error, resyncSessionId };
      }
      const error: LiveSessionError = {
        unreadable: true, code: 'invalid_message', message: cause instanceof Error ? cause.message : 'Invalid session message',
        requestId: request?.id, method: request?.method, sessionId,
      };
      return { error, resyncSessionId };
    }
  }

  private response(pending: PendingRequest, result: unknown): LiveSessionUpdate {
    const request = pending.request;
    if (request.method === MOVE_QUEUED_METHOD) {
      return { moveQueuedResult: parseMoveQueuedResult(result as Object | null | undefined) };
    }
    if (request.method === 'sessions.search') {
      const raw = object(result);
      if (raw.indexing !== undefined && raw.indexing !== null) {
        const progress = object(raw.indexing);
        sequence(progress.done);
        sequence(progress.total);
      }
      const hits = array(raw.hits).map((value: unknown): SearchHit => {
        const hit = object(value);
        if (typeof hit.snippet !== 'string') throw new Error('Invalid search snippet');
        // Hosts before match counts still return one matching message per hit.
        const matches = hit.matches === undefined ? 1 : sequence(hit.matches);
        if (matches === 0) throw new Error('Invalid search match count');
        return { sessionId: this.hostId + '/' + identifier(hit.sessionId), entryId: identifier(hit.entryId),
          pos: sequence(hit.pos), snippet: hit.snippet, matches };
      });
      return { conversationSearch: { hits, indexing: raw.indexing !== undefined && raw.indexing !== null } };
    }
    if (request.method === 'agentInbox.list') {
      const items = Array.isArray(result) ? result : optionalObject(result)?.items;
      const list = parseAgentInboxListResponse(result as Object);
      if (!Array.isArray(items) || list.items.length !== items.length) return {};
      return { agentInboxItems: list.items, agentInboxMuted: list.muted };
    }
    if (request.method === 'agentInbox.answer' ||
      request.method === 'agentInbox.markRead' ||
      request.method === 'agentInbox.later' ||
      request.method === 'agentInbox.reopen' ||
      request.method === 'agentInbox.archive') {
      const agentInboxItem = parseAgentInboxItemResult(result);
      return agentInboxItem !== null ? { agentInboxItem } : {};
    }
    if (request.method === 'agentInbox.markAllRead' || request.method === 'agentInbox.archiveReports') {
      return { agentInboxCount: parseAgentInboxCountResult(result) };
    }
    if (request.method === 'routines.list') {
      const raw = object(result);
      const routines = array(raw.routines).map((value: unknown): SearchRoutine => {
        const routine = object(value);
        if (typeof routine.name !== 'string' || typeof routine.prompt !== 'string' || typeof routine.enabled !== 'boolean') {
          throw new Error('Invalid search routine');
        }
        return { id: identifier(routine.id), hostId: this.hostId, name: routine.name,
          prompt: routine.prompt, enabled: routine.enabled, state: text(routine.state) || undefined,
          nextRunAt: optionalNumber(routine.nextRunAt) };
      });
      const list = parseRoutineList(result, this.hostId);
      return {
        routines,
        fullRoutines: list.routines,
        routinesTimeZone: list.timeZone,
        botRoutines: parseBotRoutines(result, this.hostId),
      };
    }
    if (request.method === 'routines.create' || request.method === 'routines.update') {
      const routineChanged = parseRoutine(result, this.hostId);
      // HostSessions publishes receipts before the awaiting caller can check them.
      if (pending.acceptRoutine && (!routineChanged || typeof object(result).enabled !== 'boolean' ||
        !pending.acceptRoutine(routineChanged))) return {};
      return routineChanged !== undefined ? { routineChanged } : {};
    }
    if (request.method === 'routines.delete') {
      const routineRemovedId = text(request.params?.routineId);
      return routineRemovedId.length > 0 ? { routineRemovedId } : {};
    }
    if (request.method === 'routines.runNow') {
      const routineRunEvent = parseRoutineRun(result);
      return routineRunEvent !== undefined ? { routineRunEvent } : {};
    }
    if (request.method === 'routines.runs') {
      return { routineRunPage: parseRoutineRunPage(result) };
    }
    if (request.method === 'routines.markSeen' || request.method === 'routines.cancelRun' ||
      request.method === 'routines.answerChange') {
      return {};
    }
    if (request.method === 'agents.detectedPrograms') {
      const detectedPrograms: string[] = [];
      for (const item of array(result ?? [])) {
        if (typeof item === 'string' && item.length > 0) detectedPrograms.push(item);
      }
      return { detectedPrograms };
    }
    if (request.method === 'agents.install') {
      return {};
    }
    if (request.method === 'commands.list') {
      const fileCommands: FileCommand[] = [];
      for (const item of array(object(result).commands)) {
        const entry = optionalObject(item);
        const origin = optionalObject(entry?.origin);
        const name = text(entry?.name);
        const description = text(entry?.description);
        const inputHint = text(entry?.inputHint) || undefined;
        if (!name || /[\s/:#]/.test(name)) continue;
        if (origin?.kind === 'user') {
          fileCommands.push({ name, description, inputHint, qualifier: 'user' });
        } else if (origin?.kind === 'plugin') {
          const pluginId = text(origin.id);
          const qualifier = text(origin.name);
          if (pluginId && qualifier && !/[\s/:#]/.test(pluginId + qualifier)) {
            fileCommands.push({ name, description, inputHint, qualifier, pluginId });
          }
        }
      }
      return { fileCommands };
    }
    if (request.method === 'agents.options') {
      return { agentStartOptions: parseAgentStartOptions(result) };
    }
    if (request.method === 'workflows.suggestions') {
      const list: WorkflowSuggestionItem[] = [];
      for (const item of Array.isArray(result) ? result : []) {
        const parsed = parseWorkflowSuggestion(item);
        if (parsed !== undefined) list.push(parsed);
      }
      return { workflowSuggestions: list };
    }
    if (request.method === 'workflows.answerSuggestion') {
      const card = parseWorkflowSuggestion(result);
      return card !== undefined ? { workflowSuggestion: card } : {};
    }
    if (request.method === 'workflows.suggestionFile') {
      const raw = optionalObject(result);
      return { workflowSuggestionFileText: text(raw?.text) };
    }
    if (request.method === 'settings.get' || request.method === 'settings.update') {
      const raw = optionalObject(result);
      const cloud = optionalObject(raw?.cloud);
      const general = optionalObject(raw?.general);
      const update: LiveSessionUpdate = {
        cloudEnabled: typeof cloud?.enabled === 'boolean' ? cloud.enabled : undefined,
        hostSettings: parseHostSettings(result),
      };
      if (general !== undefined && typeof general.promptSuggestions === 'boolean') {
        update.promptSuggestions = general.promptSuggestions;
      } else if (request.method === 'settings.get') {
        update.promptSuggestions = general?.promptSuggestions !== false;
      }
      return update;
    }
    if (request.method === 'sessions.blob') {
      const raw = object(result);
      const mimeType = text(raw.mimeType) || 'image/png';
      const rawBytes = text(raw.bytes);
      if (rawBytes.length === 0) throw new Error('Invalid session blob');
      const b64 = normalizeBase64(rawBytes);
      const hash = text(request.params?.hash);
      return { sessionBlob: { hash, mimeType, dataUrl: `data:${mimeType};base64,${b64}` } };
    }
    if (request.method === 'sessions.entry') {
      const sessionId = identifier(request.params?.sessionId);
      const entryId = identifier(request.params?.entryId);
      const rawEntry = object(result);
      const hydrated = mapEntry(rawEntry, sessionId, !pending.peekEntry);
      if (pending.peekEntry) {
        if (hydrated === null || hydrated.id !== entryId ||
          (rawEntry.outcome != null && hydrated.botChange?.outcome === undefined)) return {};
        return { hydratedEntry: hydrated };
      }
      const current = this.threads.get(sessionId);
      if (current !== undefined) {
        let replaced = false;
        const nextEntries = current.entries.map((item: WireObject): WireObject => {
          if (text(item.id) === entryId) {
            replaced = true;
            this.mapped.delete(item);
            return rawEntry;
          }
          return item;
        });
        if (replaced) {
          const pub = this.publishThread(sessionId, { ...current, entries: nextEntries });
          if (hydrated !== null) pub.hydratedEntry = hydrated;
          return pub;
        }
      }
      return hydrated !== null ? { hydratedEntry: hydrated } : {};
    }
    if (request.method === 'sessions.idleRelease') {
      return { idleRelease: parseIdleReleaseState(result) };
    }
    if (request.method === 'diagnostics.status' || request.method === 'diagnostics.startRecording' ||
      request.method === 'diagnostics.clearVerbose') {
      return { diagnosticsStatus: parseHostDiagnosticsStatus(result) };
    }
    // The computer only says that it is done.
    if (request.method === 'diagnostics.clearVerbose') return {};
    if (request.method === 'diagnostics.stopRecording') {
      const stopped = parseDiagnosticsStopResult(result);
      return { diagnosticsStopResult: stopped, diagnosticsStatus: stopped.status };
    }
    if (request.method === 'computer.status' || request.method === 'computer.handBack' ||
      request.method === 'computer.stop') {
      return result !== null && result !== undefined && typeof result === 'object'
        ? { computerUseStatus: parseComputerUseStatus(result) }
        : {};
    }
    if (request.method === 'updates.status' || request.method === 'updates.check' ||
      request.method === 'updates.download' || request.method === 'updates.downloadOnly' ||
      request.method === 'updates.confirm' ||
      request.method === 'updates.restart' || request.method === 'updates.cancel' ||
      request.method === 'updates.dismiss') {
      return result !== null && result !== undefined && typeof result === 'object'
        ? { updateStatus: parseHostUpdateStatus(result) }
        : {};
    }
    if (request.method === 'host.load.watch') {
      const snapshot = parseHostLoad(result);
      return snapshot !== undefined ? { hostLoad: snapshot } : {};
    }
    if (request.method === 'sharing.setAuto' || request.method === 'sharing.refresh' ||
      request.method === 'sharing.remove' || request.method === 'sharing.unpublish' ||
      request.method === 'sharing.publish' || request.method === 'sharing.update' ||
      request.method === 'sharing.setAccess' || request.method === 'sharing.newCode') {
      const statusObj = optionalObject(result)?.status ?? result;
      return {
        publishedMarks: publishedMarks(statusObj),
        sharingStatus: parseSharingStatus(statusObj),
      };
    }
    if (request.method === 'sharing.connect') {
      const conn = parseCloudflareConnectResult(result);
      const update: LiveSessionUpdate = { cloudflareConnection: conn };
      if (conn.connected !== undefined) {
        update.sharingStatus = conn.connected;
      }
      return update;
    }
    if (request.method === 'sharing.openLink') {
      const raw = optionalObject(result);
      const url = text(raw?.url);
      if (url.length === 0) throw new Error(text(raw?.message) || text(raw?.failed) || 'Failed to open shared link');
      return { sharedOpenUrl: url };
    }
    if (request.method === 'sharing.visitors') {
      return { shareVisitors: optionalNumber(result) ?? null };
    }
    if (request.method === 'plugins.list' || request.method === 'plugins.setEnabled' ||
      request.method === 'plugins.setSetting' || request.method === 'plugins.setSecret' ||
      request.method === 'plugins.checkUpdates' || request.method === 'plugins.applyUpdate' ||
      request.method === 'plugins.declineUpdate' || request.method === 'plugins.rollBack' ||
      request.method === 'plugins.uninstall') {
      const hasList = Array.isArray(result) || Array.isArray(optionalObject(result)?.plugins);
      return hasList ? { installedPlugins: parseInstalledPlugins(result) } : { pluginsChanged: true };
    }
    if (request.method === 'remote.activity') {
      return { deviceActivity: parseDeviceActivityList(result) };
    }
    if (request.method === 'remote.addOwnRelay' || request.method === 'remote.updateOwnRelay') {
      return { ownRelayCheck: parseOwnRelayCheck(result) };
    }
    if (request.method === 'remote.removeOwnRelay' ||
      request.method === 'remote.reorderRelays' ||
      request.method === 'remote.setRelayMode') {
      return {};
    }
    if (request.method === 'remote.measureRelays') {
      return { relayRegionSamples: parseRelayRegionSamples(result) };
    }
    if (request.method === 'agents.environment' || request.method === 'agents.reloadEnvironment') {
      return { hostEnvironment: parseHostEnvironment(result) };
    }
    if (request.method === 'agents.uninstall') {
      const raw = optionalObject(result);
      const err = text(raw?.error);
      return err.length > 0 ? { agentUninstallError: err } : {};
    }
    if (request.method === 'agents.lightAgents') {
      return { lightAgents: parseLightAgents(result) };
    }
    if (request.method === 'agents.claudeSettings') {
      return { claudeSettings: parseClaudeSettings(result) };
    }
    if (request.method === 'agents.autoCompact') {
      return { autoCompactSettings: parseAutoCompactSettings(result as Object | null) ?? undefined };
    }
    if (request.method === 'star.state' || request.method === 'star.add') {
      const starState = parseStarState(result);
      return starState !== undefined ? { starState } : {};
    }
    if (request.method === 'account.attach') {
      return { accountAttachResult: parseAccountAttachResult(result) };
    }
    if (request.method === 'sessions.rewind') {
      const raw = optionalObject(result);
      return { rewoundContent: parseRewoundContent(raw?.content) };
    }
    if (request.method === 'sessions.putBack') {
      const raw = optionalObject(result);
      return { rewoundContent: parseRewoundContent(raw?.draft) };
    }
    if (request.method === 'sessions.outline') {
      const raw = optionalObject(result);
      const list: OutlineEntry[] = [];
      for (const item of raw !== undefined && Array.isArray(raw.entries) ? raw.entries : []) {
        const row = optionalObject(item);
        if (row === undefined) continue;
        const entryId = text(row.entryId) || text(row.id);
        if (entryId.length === 0) continue;
        list.push({
          id: entryId,
          pos: Math.max(0, Math.round(number(row.pos, 0))),
          text: text(row.text),
          at: optionalNumber(row.at),
          title: text(row.title) || undefined,
        });
      }
      const sid = text(request.params?.sessionId);
      const wireThread = sid.length > 0 ? this.threads.get(sid) : undefined;
      const summaryRaw = sid.length > 0 ? this.summaries.get(sid) : undefined;
      const rawSession = wireThread?.session ?? summaryRaw;
      const rawOrigin = text(rawSession?.origin);
      const origin: SessionOrigin | undefined =
        rawOrigin === 'user' || rawOrigin === 'subagent' || rawOrigin === 'routine' ||
        rawOrigin === 'task' || rawOrigin === 'bot_main' || rawOrigin === 'bot_work'
          ? rawOrigin : (rawOrigin.length > 0 ? 'unknown' : undefined);
      const bot = parseBotSessionRef(wireThread?.session?.bot ?? summaryRaw?.bot);
      const hasOlder = wireThread !== undefined ? wireThread.older !== undefined : false;
      let firstEntry: ThreadEntry | undefined;
      if (wireThread !== undefined && !hasOlder && wireThread.entries.length > 0) {
        const rawFirst = wireThread.entries[0];
        const cached = this.mapped.get(rawFirst);
        firstEntry = cached !== undefined ? (cached ?? undefined) : (mapEntry(rawFirst, sid) ?? undefined);
      }
      return { outlineEntries: sanitizeOutlineEntries(list, firstEntry, { origin, bot, hasOlder }) };
    }
    if (request.method === 'files.search') {
      const raw = optionalObject(result);
      const matches: FileSearchMatch[] = [];
      for (const item of raw !== undefined && Array.isArray(raw.matches) ? raw.matches : []) {
        const row = optionalObject(item);
        if (row === undefined) continue;
        const p = text(row.path);
        if (p.length === 0) continue;
        matches.push({ path: p, line: Math.max(1, Math.round(number(row.line, 1))), text: text(row.text) });
      }
      return { fileSearch: { matches, truncated: raw?.truncated === true } };
    }
    if (request.method === 'plugins.refs') {
      return { pluginRefs: parsePluginRefs(result) };
    }
    if (request.method === 'plugins.mentionSearch') {
      return { pluginMentions: parsePluginMentionSearch(result) };
    }
    if (request.method === 'browser.tabs') {
      return { browserTabs: parseBrowserTabsRpcResult(result) };
    }
    if (request.method === 'agents.draftReport') {
      const raw = optionalObject(result);
      return { reportDraft: safeReportText(text(raw?.draft)) };
    }
    if (request.method === 'host.report') {
      const raw = optionalObject(result);
      if (raw?.ok !== true || !text(raw?.ref)) {
        throw new Error('Invalid problem report');
      }
      const files = Array.isArray(raw.files) ? raw.files.length : 0;
      return {
        builtReport: { ref: text(raw.ref), size: Math.max(0, Math.round(number(raw.size, 0))), fileCount: files },
        deviceReport: parseDeviceReport(raw),
      };
    }
    if (request.method === 'host.submitReport') {
      const raw = optionalObject(result);
      if (raw?.ok !== true || !text(raw?.id)) {
        const reason = text(raw?.reason);
        const serverMessage = text(raw?.message);
        throw new ReportNotSubmittedError(
          reason.length > 0 ? reason : 'failed',
          serverMessage.length > 0 ? serverMessage : undefined,
          reason.length > 0 ? reason : 'Failed to submit problem report',
        );
      }
      return {
        submittedReport: { id: text(raw.id), version: text(raw.version), system: text(raw.system) },
        submittedHostReport: parseSubmittedReport(raw),
      };
    }
    if (request.method === 'genui.promote') {
      const raw = optionalObject(result);
      return { genUiPromotedArtifactId: text(raw?.artifactId) || undefined };
    }
    if (request.method === REMOTE_PENDING_DISCOVERY_METHOD) {
      return { pendingDiscovery: parsePendingDiscoveryResult(result) };
    }
    if (request.method === REMOTE_ANSWER_DISCOVERY_METHOD) {
      return { answerDiscoveryResult: parseAnswerDiscoveryResult(result) };
    }
    if (request.method === 'tasks.list') {
      const tasks = parseTaskList(result, this.hostId, this.hostName);
      const liveIds = new Set(tasks.map((t: TaskSummary): string => t.id));
      const dropped = this.dropTaskStepSessions((taskId: string): boolean => !liveIds.has(taskId));
      return dropped.length > 0
        ? { tasks, taskSessions: this.partitionedLists().taskSessions, removedSessionIds: dropped }
        : { tasks };
    }
    if (request.method === 'tasks.get' || request.method === 'tasks.update' ||
      request.method === 'tasks.start' || request.method === 'tasks.review' ||
      request.method === 'tasks.answer' || request.method === 'tasks.retry' ||
      request.method === 'tasks.extendCircuitBreaker' ||
      request.method === 'tasks.cancel' || request.method === 'tasks.note' ||
      request.method === 'tasks.pin') {
      const taskView = parseTaskView(result, this.hostId, this.hostName);
      if (taskView !== undefined) return { taskView, taskChanged: taskView.summary };
      const taskChanged = parseTaskSummary(result, this.hostId, this.hostName);
      return taskChanged !== undefined ? { taskChanged } : {};
    }
    if (request.method === 'tasks.removeWorktree') {
      const raw = object(result);
      const removedPaths = nonEmptyStrings(raw.removedPaths);
      const notices = nonEmptyStrings(raw.notices);
      const taskWorktreeRemoved: TaskWorktreeRemoved = {
        kept: parseWorktreeHolds(raw.kept), saved: parseWorktreeSaved(raw.saved),
      };
      if (removedPaths.length > 0) taskWorktreeRemoved.removedPaths = removedPaths;
      if (notices.length > 0) taskWorktreeRemoved.notices = notices;
      if (pending.taskRemoved) return { taskWorktreeRemoved };
      if (raw.taskRemoved === true) {
        const update = this.taskRemovalUpdate(text(request.params?.taskId));
        update.taskWorktreeRemoved = taskWorktreeRemoved;
        return update;
      }
      const taskView = parseTaskView(raw.task, this.hostId, this.hostName);
      return taskView !== undefined
        ? { taskView, taskChanged: taskView.summary, taskWorktreeRemoved } : { taskWorktreeRemoved };
    }
    if (request.method === 'tasks.saveWorkflow') {
      const workflowEntry = parseWorkflowEntry(result, this.hostId);
      return workflowEntry !== undefined ? { workflowEntry } : {};
    }
    if (request.method === 'tasks.publishWorkflow') {
      return {};
    }
    if (request.method === 'workflows.list') {
      if (!Array.isArray(result)) return {};
      const unreadableWorkflows: UnreadableWorkflow[] = [];
      const workflows = parseWorkflowList(result, this.hostId, unreadableWorkflows);
      return { workflows, unreadableWorkflows };
    }
    if (request.method === 'workflows.read') {
      const workflowFile = parseWorkflowFile(result, this.hostId);
      return workflowFile !== undefined ? { workflowFile } : {};
    }
    if (request.method === 'workflows.add' || request.method === 'workflows.approve' ||
      request.method === 'workflows.keepMine' || request.method === 'workflows.undoApprove' ||
      request.method === 'workflows.pin') {
      const workflowEntry = parseWorkflowEntry(result, this.hostId);
      return workflowEntry !== undefined ? { workflowEntry } : {};
    }
    if (request.method === 'workflows.update') {
      const workflowRefresh = parseWorkflowRefresh(result, this.hostId);
      return workflowRefresh !== undefined ? { workflowRefresh, workflowEntry: workflowRefresh.entry } : {};
    }
    if (request.method === 'workflows.removeBroken') {
      const remaining = optionalObject(result)?.remaining;
      return typeof remaining === 'boolean' ? { workflowRemaining: remaining } : {};
    }
    if (request.method === 'workflows.remove') {
      return { workflowsChanged: true };
    }
    if (request.method === 'workflows.settings' || request.method === 'workflows.setSettings') {
      const workflowSettings = parseWorkflowSettings(result);
      return workflowSettings !== undefined ? { workflowSettings } : {};
    }
    if (request.method === 'tasks.delete') {
      // This response updates the task and its steps before the caller resumes.
      if (pending.acceptTaskDelete && !pending.acceptTaskDelete()) return {};
      return this.taskRemovalUpdate(text(request.params?.taskId));
    }
    if (request.method === 'tasks.sessions') {
      for (const value of array(result ?? [])) {
        const raw = optionalObject(value);
        if (raw === undefined || !text(raw.id)) continue;
        this.mapSummary(raw);
        this.summaries.set(identifier(raw.id), raw);
      }
      const lists = this.partitionedLists();
      return {
        sessions: lists.topLevel,
        subSessions: lists.subSessions,
        archivedSessions: lists.archivedSessions,
        taskSessions: lists.taskSessions,
        routineSessions: lists.routineSessions,
      };
    }
    if (request.method === 'bots.list') {
      return { botList: parseBotList(result, this.hostId) };
    }
    if (request.method === 'bots.setPersonal') {
      const state = parseBotPersonalState(result);
      return state !== undefined ? { botPersonalState: state } : {};
    }
    if (request.method === 'bots.setOrder') {
      const order = parseBotOrder(object(result).order);
      if (order === undefined) throw new Error('Missing Bot order in host response');
      return { botOrder: order };
    }
    if (request.method === 'bots.reassign') {
      const reassigned = parseBotReassignResult(result, this.hostId);
      if (reassigned === undefined) return {};
      const update: LiveSessionUpdate = { botReassignResult: reassigned };
      if (reassigned.request !== undefined) update.botRequest = reassigned.request;
      return update;
  }

    if (request.method === 'bots.groups') {
      return { botGroups: parseBotGroupsState(result) };
    }
    if (request.method === 'bots.pin') {
      const raw = optionalObject(result);
      if (raw !== undefined && (raw.pins !== undefined || raw.state !== undefined || raw.botGroups !== undefined)) {
        return { botGroups: parseBotGroupsState(raw) };
      }
      return {};
    }
    if (request.method === 'bots.get' || request.method === 'bots.create' || request.method === 'bots.update' ||
        request.method === 'bots.resetMain' || request.method === 'bots.setPaused' ||
        request.method === 'bots.uploadAvatar' || request.method === 'bots.archiveChat' ||
        request.method === 'bots.restoreChat' || request.method === 'bots.deleteChat' ||
        request.method === 'bots.renameChat' || request.method === 'bots.setDefaultChat' ||
        request.method === 'bots.setChatLevel' || request.method === 'bots.channelBind' ||
        request.method === 'bots.channelConnect' || request.method === 'bots.channelDisconnect' ||
        request.method === 'bots.channelReplyAnswer' || request.method === 'bots.webhookUpdate' ||
        request.method === 'bots.webhookRemove') {
      const bot = parseBotView(result, this.hostId);
      return bot !== undefined ? { botChanged: bot } : {};
    }
    if (request.method === 'bots.chats') {
      const page = parseBotChatsResult(result);
      if (page === undefined) throw new Error('Malformed bot chats response');
      return { botChats: page };
    }
    if (request.method === 'bots.delete') {
      return { botRemovedId: text(request.params?.botId) };
    }
    if (request.method === 'bots.export') {
      const exported = parseBotExportResult(result);
      if (exported === undefined) throw new Error('Malformed bot export response');
      return { botExport: exported };
    }
    if (request.method === 'bots.dismissIdle') {
      const raw = optionalObject(result);
      return { botDismissedIdleCount: Math.max(0, Math.round(number(raw?.dismissed, 0))) };
    }
    if (request.method === 'bots.newChat') {
      const created = parseBotNewChatResult(result, this.hostId);
      return created !== undefined ? { botNewChat: created, botChanged: created.bot } : {};
    }
    if (request.method === 'bots.listTargets') {
      return { botTargets: parseBotHostTargets(result) };
    }
    if (request.method === 'bots.checkFolder') {
      return { botCheckFolder: parseBotCheckFolderResult(result) };
    }
    if (request.method === 'bots.spaceList') {
      return { botSpaceList: parseBotSpaceList(result, text(request.params?.botId)) };
    }
    if (request.method === 'bots.spaceAdd') {
      const entry = parseBotWorkspaceEntry(result);
      return entry !== undefined ? { botSpaceEntry: entry } : {};
    }
    if (request.method === 'bots.workspaceList') {
      return { botWorkspaceList: parseBotWorkspaceList(result, text(request.params?.botId)) };
    }
    if (request.method === 'bots.workspaceRead') {
      return { botWorkspaceFile: parseBotWorkspaceFileContent(result) };
    }
    if (request.method === 'bots.workspaceClean') {
      const raw = optionalObject(result);
      return { botWorkspaceRemoved: Math.max(0, Math.round(number(raw?.removed, 0))) };
    }
    if (request.method === 'bots.workspaceReveal') {
      const raw = optionalObject(result);
      return { botWorkspaceRevealed: raw?.ok === true };
    }
    if (request.method === 'bots.memoryProposals') {
      const botId = text(request.params?.botId);
      return { botMemoryProposals: { botId, proposals: parseBotMemoryProposals(result) } };
    }
    if (request.method === 'bots.sendMain' || request.method === 'bots.sendChat') {
      const sent = parseBotSendMainResult(result, this.hostId);
      return sent !== undefined ? { botSendMain: sent, botChanged: sent.bot } : {};
    }
    if (request.method === 'bots.copyAsMySession') {
      const raw = optionalObject(result);
      const rawSession = optionalObject(raw?.session);
      if (rawSession !== undefined) {
        const mapped = this.mapSummary(rawSession);
        const targetHostId = raw?.hostId === null || raw?.hostId === undefined ? null : (text(raw.hostId) || null);
        if (targetHostId !== null) mapped.hostId = targetHostId;
        return { botCopiedSession: { session: mapped, hostId: targetHostId } };
      }
      return {};
    }
    if (request.method === 'bots.detachSession') {
      const raw = optionalObject(result);
      return { botDetached: raw?.ok !== false };
    }
    if (request.method === 'bots.dispatch' || request.method === 'bots.retryPending' ||
        request.method === 'bots.cancelRequest' || request.method === 'bots.deliveryAction' ||
        request.method === 'bots.moveRequest' || request.method === 'bots.moveToFront') {
      const req = parseBotRequest(result, this.hostId);
      return req !== undefined ? { botRequest: req } : {};
    }
    if (request.method === 'bots.archiveDone') {
      const raw = optionalObject(result);
      return { botArchivedCount: Math.max(0, Math.round(number(raw?.archived, 0))) };
    }
    if (request.method === 'bots.archiveRequests' || request.method === 'bots.unarchiveRequests') {
      const raw = optionalObject(result);
      const items = raw !== undefined && Array.isArray(raw.requests) ? raw.requests : (Array.isArray(result) ? result : []);
      const requests: BotRequest[] = [];
      for (const item of items) {
        const parsed = parseBotRequest(item, this.hostId);
        if (parsed !== undefined) requests.push(parsed);
      }
      return { botRequests: requests };
    }
    if (request.method === 'bots.channelsList') {
      const channels: BotChannelView[] = [];
      for (const item of Array.isArray(result) ? result : []) {
        const parsed = parseBotChannelView(item, this.hostId);
        if (parsed !== undefined) channels.push(parsed);
      }
      return { botChannels: channels };
    }
    if (request.method === 'bots.channelConfigure') {
      const ch = parseBotChannelView(result, this.hostId);
      return ch !== undefined ? { botChannel: ch } : {};
    }
    if (request.method === 'bots.channelTest') {
      return { botChannelTest: parseBotChannelTestResult(result) };
    }
    if (request.method === 'bots.channelPairStart') {
      return { botPairingCode: parseBotPairingCode(result) };
    }
    if (request.method === 'bots.webhookCreate' || request.method === 'bots.webhookRotate') {
      const created = parseBotWebhookSecretResult(result, this.hostId);
      return created !== undefined ? { botWebhookSecret: created, botChanged: created.bot } : {};
    }
    if (request.method === 'bots.readAvatar') {
      if (result === null || result === undefined) return { botAvatarDataUrl: null };
      const raw = optionalObject(result);
      return { botAvatarDataUrl: typeof raw?.dataUrl === 'string' ? raw.dataUrl : null };
    }
    if (request.method === 'sshVault.get') {
      return { sshVaultSnapshot: parseSshVaultSnapshot(result) };
    }
    if (request.method === 'ssh.listLeases') {
      return { sshLeases: parseSshAccessLeases(result) };
    }
    if (request.method === 'ssh.revokeLease') {
      const raw = optionalObject(result);
      return { sshRevokedCount: Math.max(0, Math.round(number(raw?.revoked, 0))) };
    }
    if (request.method === 'memory.overview') {
      return { memoryOverview: parseMemoryOverview(result) };
    }
    if (request.method === 'memory.list') {
      return { memoryEntries: parseMemoryEntries(result) };
    }
    if (request.method === 'memory.query') {
      return { memoryListResult: parseMemoryListResult(result) };
    }
    if (request.method === 'memory.get') {
      return { memoryGetResult: result === null || result === undefined ? null : (parseMemoryEntry(result) ?? null) };
    }
    if (request.method === 'memory.setProviders') {
      return { memoryProviders: parseMemoryProvidersConfig(result) };
    }
    if (request.method === 'memory.backendStatus') {
      const status = parseMemoryBackendStatusResponse(result);
      return status !== undefined ? { memoryBackendStatus: status } : {};
    }
    if (request.method === 'memory.save' || request.method === 'memory.moveToGlobal') {
      const entry = parseMemoryEntry(result);
      return entry !== undefined ? { memoryEntry: entry } : {};
    }
    if (request.method === 'memory.importScan') {
      return { memoryImportScan: parseMemoryImportScan(result) };
    }
    if (request.method === 'memory.import') {
      return { memoryImportResult: parseMemoryImportResult(result) };
    }
    if (request.method === 'host.info') {
      const details = parseHostDetails(result);
      return {
        publishes: object(result).sharing === true,
        hostDetails: details,
        cloudEnabled: details?.cloudEnabled,
      };
    }
    if (request.method === 'sharing.status') {
      return {
        publishedMarks: publishedMarks(result),
        sharingStatus: parseSharingStatus(result),
      };
    }
    if (request.method === 'media.read') {
      return { mediaReadResult: parseMediaReadResult(result) };
    }
    if (request.method === 'artifacts.list') {
      const artifacts: ArtifactSummary[] = [];
      for (const value of array(result)) {
        const row = optionalObject(value);
        if (!row || !text(row.id) || typeof row.title !== 'string' || typeof row.project !== 'string' ||
          typeof row.version !== 'number' || !Number.isSafeInteger(row.version) || row.version < 1 ||
          typeof row.updatedAt !== 'number' || !Number.isFinite(row.updatedAt)) continue;
        const editing: string[] = [];
        if (Array.isArray(row.editing)) {
          for (const e of row.editing) {
            const s = text(e);
            if (s.length > 0) editing.push(s);
          }
        }
        const deletedAt = optionalNumber(row.deletedAt);
        const pages = optionalNumber(row.pages);
        const size = optionalNumber(row.size);
        const typeName = text(row.type) || undefined;
        const summary: ArtifactSummary = {
          id: text(row.id),
          title: row.title,
          hostId: this.hostId,
          hostName: this.hostName,
          sessionId: text(row.sessionId),
          project: row.scratch === true ? '' : row.project,
          scratch: row.scratch === true ? true : undefined,
          version: row.version,
          updatedAt: row.updatedAt,
          writing: editing.length > 0,
          editing: editing.length > 0 ? editing : undefined,
          deletedAt,
          pages: pages !== undefined ? Math.max(0, Math.round(pages)) : undefined,
          size: size !== undefined ? Math.max(0, Math.round(size)) : undefined,
          canvas: row.canvas === true ? true : undefined,
          typeName,
          kind: row.type === 'document' || row.type === 'slides' || row.type === 'sheet' ? row.type :
            row.canvas === true || number(row.pages) >= 2 ? 'canvas' : 'page',
        };
        if (typeof row.projectFile === 'string') summary.projectFile = row.projectFile;
        const pending = optionalObject(row.projectFilePending);
        if (pending && typeof pending.path === 'string' &&
          (pending.reason === 'changed' || pending.reason === 'unverified')) {
          const file: ArtifactProjectFilePending = { path: pending.path, reason: pending.reason };
          if (typeof pending.currentHash === 'string') file.currentHash = pending.currentHash;
          summary.projectFilePending = file;
        }
        artifacts.push(summary);
      }
      return { artifacts };
    }
    if (request.method === 'artifacts.read') {
      const row = object(result);
      const requestedVersion = optionalNumber(request.params?.version);
      const actualVersion = optionalNumber(row.version);
      if (typeof row.html !== 'string' ||
        (requestedVersion !== undefined && actualVersion !== undefined && actualVersion !== requestedVersion)) {
        throw new Error('Invalid artifact version');
      }
      const files = array(row.files ?? []).map((value: unknown): ArtifactFile => {
        const file = object(value);
        const f: ArtifactFile = { path: identifier(file.path), type: identifier(file.type).split(';')[0] };
        const sz = optionalNumber(file.size);
        if (sz !== undefined) f.size = Math.max(0, Math.round(sz));
        return f;
      });
      const typeObj = optionalObject(row.type);
      const content: ArtifactContent = {
        html: row.html,
        files,
      };
      const titleStr = text(row.title);
      if (titleStr.length > 0) content.title = titleStr;
      if (actualVersion !== undefined) content.version = Math.round(actualVersion);
      if (typeObj !== undefined) {
        const tName = text(typeObj.name);
        if (tName.length > 0) content.typeName = tName;
        const tFormat = optionalNumber(typeObj.format);
        if (tFormat !== undefined) content.typeFormat = Math.round(tFormat);
      }
      return { artifactContent: content };
    }
    if (request.method === 'artifacts.file') {
      const rawBytes = object(result).bytes;
      const bytes = typeof rawBytes === 'string' ? rawBytes : object(rawBytes)['$bytes'];
      if (typeof bytes !== 'string') throw new Error('Invalid artifact file');
      return { artifactBytes: bytes };
    }
    if (request.method === 'artifacts.comments') {
      return { artifactComments: parseArtifactCommentThreads(result) };
    }
    if (request.method === 'attachments.read') {
      const raw = object(result);
      const mimeType = text(raw.mimeType);
      const encoded = text(raw.bytes);
      const limit = 20 * 1024 * 1024;
      if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(mimeType) ||
        !encoded || encoded.length > Math.ceil(limit / 3) * 4 ||
        (encoded.includes('=') && (encoded.length % 4 !== 0 || encoded.indexOf('=') < encoded.length - 2))) return {};
      const bytes = decodeFlexibleBase64(encoded);
      if (bytes === null || bytes.length > limit || !matchesImageType(bytes, mimeType)) return {};
      return { draftImage: { mimeType, bytes, dataUrl: mediaBytesToDataUrl(encoded, mimeType) } };
    }
    if (request.method === 'attachments.add') return { attachment: attachmentRecord(result) };
    if (request.method === 'attachments.held') return { heldAttachments: array(result).map(identifier) };
    if (request.method === 'sessions.list') {
      if (request.id < this.latestListId) return {};
      const syncEpochUnchanged = pending.listSyncEpoch === this.sessionsSyncEpoch;
      let summaries: Map<string, WireObject>;
      let changed: unknown[];
      let deltaRev: number | undefined;
      let isFull: boolean;
      let sessionListRemovedIds: string[] | undefined;
      let removedSet: Set<string> | undefined;
      if (Array.isArray(result)) {
        isFull = true;
        summaries = new Map();
        // Preserve loaded step sessions (origin === 'task') across full reloads, matching iOS HostCache.
        for (const [existingId, existing] of this.summaries.entries()) {
          if (existing.origin === 'task') summaries.set(existingId, existing);
        }
        changed = result;
        if (syncEpochUnchanged) {
          this.sessionListRev = undefined;
          this.sessionsNeedsBaselineSync = false;
        }
      } else {
        const delta = object(result);
        if (typeof delta.full !== 'boolean') throw new Error('Invalid session list result');
        const rev = sequence(delta.revision);
        changed = array(delta.changed ?? []);
        const rawRemoved = array(delta.removed ?? []);
        isFull = delta.full;
        deltaRev = rev;
        if (delta.full || this.sessionListRev === undefined || rev > this.sessionListRev) {
          this.sessionListRev = rev;
        }
        if (syncEpochUnchanged) {
          this.sessionsNeedsBaselineSync = false;
        }
        summaries = delta.full ? new Map() : new Map(this.summaries);
        if (delta.full) {
          for (const [existingId, existing] of this.summaries.entries()) {
            if (existing.origin === 'task') summaries.set(existingId, existing);
          }
        }
        const removedIds: string[] = [];
        for (const rawId of rawRemoved) {
          const id = text(rawId);
          if (id.length === 0) continue;
          removedIds.push(id);
          summaries.delete(id);
        }
        if (isFull) removedSet = new Set(removedIds);
        else sessionListRemovedIds = removedIds;
      }
      for (const value of changed) {
        const summary = optionalObject(value);
        if (summary === undefined) continue;
        const id = text(summary.id);
        if (id.length === 0) continue;
        try {
          this.mapSummary(summary);
          summaries.set(id, summary);
        } catch {
          if (isFull && !summaries.has(id) && !(removedSet?.has(id) ?? false)) {
            const existing = this.summaries.get(id);
            if (existing !== undefined) summaries.set(id, existing);
          }
        }
      }
      for (const event of pending.listEvents) {
        const evRev = optionalNumber(event.rev);
        if (deltaRev !== undefined && evRev !== undefined && evRev <= deltaRev) continue;
        this.applyListEvent(summaries, event);
        if (syncEpochUnchanged) this.advanceSessionListRev(evRev);
      }
      this.summaries = summaries;
      this.removalParents.clear();
      this.latestListId = request.id;
      const lists = this.partitionedLists();
      if (syncEpochUnchanged) this.completedListEpoch = pending.listSyncEpoch;
      return {
        sessions: lists.topLevel,
        subSessions: lists.subSessions,
        archivedSessions: lists.archivedSessions,
        botSessions: lists.botSessions,
        taskSessions: lists.taskSessions,
        routineSessions: lists.routineSessions,
        listedSessionIds: Array.from(summaries.keys()),
        ...(sessionListRemovedIds === undefined ? {} : { sessionListRemovedIds }),
      };
    }
    if (request.method === 'agents.list' || (request.method === 'agents.check' && Array.isArray(result))) {
      const agents: LiveAgent[] = [];
      const allAgents: LiveAgentStatus[] = [];
      const names: Map<string, string> = new Map();
      // A list can predate a stop, sign-in change or recovery already shown on the agent page.
      const rows = pending.agentEvents ? array(result).slice() : array(result);
      const events = pending.agentEvents;
      if (events) {
        for (let i = 0; i < rows.length; i++) {
          const id = text(object(rows[i]).id);
          if (events.has(id)) {
            rows[i] = events.get(id);
            events.delete(id);
          }
        }
        for (const status of events.values()) rows.push(status);
      }
      const visibleRows = rows.filter((value: unknown): boolean => {
        const row = object(value);
        const id = text(row.id);
        if (row.registered === false || !this.removedAgents.has(id)) return true;
        if (request.method !== 'agents.list') return false;
        this.removedAgents.delete(id);
        return true;
      });
      for (const value of visibleRows) {
        const agent = object(value);
        const status = parseLiveAgentStatus(agent);
        allAgents.push(status);
        names.set(status.id, status.name);
        const capabilities = optionalObject(agent.capabilities);
        const missing = ['not-installed', 'node-missing', 'node-outdated'].includes(status.state);
        if (!missing && status.registered && !status.uninstalled &&
          !status.disabled && !status.hidden &&
          (status.packageInstalled !== false || (agent.cli !== undefined && agent.cli !== null))) {
          const entry: LiveAgent = { id: status.id, name: status.name };
          const accountObj = optionalObject(agent.account);
          if (accountObj !== undefined) entry.account = { kind: text(accountObj.kind), label: text(accountObj.label) };
          if (status.accountEmail !== undefined) entry.accountEmail = status.accountEmail;
          if (capabilities !== undefined) {
            if (typeof capabilities.forkSession === 'boolean') entry.forkSession = capabilities.forkSession;
            entry.capabilities = {
              listSessions: capabilities.listSessions === true ? true : undefined,
              rewind: capabilities.rewind === true ? true : undefined,
              rewindFiles: capabilities.rewindFiles === true ? true : undefined,
              steering: capabilities.steering === true ? true : undefined,
              forkSession: capabilities.forkSession === true ? true : undefined,
              forkAtMessage: capabilities.forkAtMessage === true ? true : undefined,
              reports: capabilities.reports === true ? true : undefined,
              mcpHttp: capabilities.mcpHttp === true ? true : undefined,
            };
          }
          agents.push(entry);
        }
      }
      this.agentNames = names;
      const richAgents = parseRichAgentList(visibleRows).map((agent: RichAgentStatus): RichAgentStatus => this.keepInstallLog(agent));
      if (request.method === 'agents.check') {
        return { agents, allAgents, richAgents };
      }
      this.summaryCache.clear();
      const lists = this.partitionedLists();
      return {
        agents,
        allAgents,
        richAgents,
        sessions: lists.topLevel,
        subSessions: lists.subSessions,
        archivedSessions: lists.archivedSessions,
        botSessions: lists.botSessions,
        taskSessions: lists.taskSessions,
        routineSessions: lists.routineSessions,
      };
    }
    if (request.method === 'sessions.create' || request.method === 'sessions.fork' ||
        request.method === 'sessions.import' || request.method === 'worktrees.remove') {
      const raw = object(result);
      const summary = this.mapSummary(raw);
      this.summaries.set(summary.id, raw);
      const current = this.threads.get(summary.id);
      if (current !== undefined) {
        this.threads.set(summary.id, { ...current, session: { ...current.session, ...raw } });
      }
      for (const pendingItem of this.pending.values()) {
        if (pendingItem.request.method === 'sessions.list') pendingItem.listEvents.push({ type: 'session.summary', summary: raw });
      }
      const lists = this.partitionedLists();
      return {
        summary,
        sessions: lists.topLevel,
        subSessions: lists.subSessions,
        archivedSessions: lists.archivedSessions,
        botSessions: lists.botSessions,
        taskSessions: lists.taskSessions,
        routineSessions: lists.routineSessions,
      };
    }
    if (request.method === 'sessions.requests') {
      const raw = optionalObject(result);
      const sessionId = identifier(request.params?.sessionId);
      const entries: ThreadEntry[] = [];
      for (const item of array(raw?.entries ?? [])) {
        const entryObj = optionalObject(item);
        if (entryObj === undefined) continue;
        const mapped = mapEntry(entryObj, sessionId);
        if (mapped !== null) entries.push(mapped);
      }
      const askedAt: Record<string, number> = {};
      const rawAskedAt = optionalObject(raw?.askedAt);
      if (rawAskedAt !== undefined) {
        for (const k of Object.keys(rawAskedAt)) {
          const v = optionalNumber(rawAskedAt[k]);
          if (v !== undefined) askedAt[k] = v;
        }
      }
      const suggestions: WorkflowSuggestionItem[] = [];
      for (const item of array(raw?.suggestions ?? [])) {
        const parsed = parseWorkflowSuggestion(item);
        if (parsed !== undefined) suggestions.push(parsed);
      }
      return { sessionRequests: { entries, askedAt, suggestions } };
    }
    if (request.method === 'sessions.runningWork') {
      const list: RunningWork[] = [];
      for (const item of array(object(result).sessions)) {
        const row = object(item);
        list.push({
          sessionId: identifier(row.sessionId),
          agentId: text(row.agentId),
          title: text(row.title) || undefined,
          turn: row.turn === true,
          waiting: Math.max(0, Math.round(number(row.waiting, 0))),
          commands: array(row.commands ?? []).map((v: unknown): string => text(v)).filter((v: string): boolean => v.length > 0),
          tasks: array(row.tasks ?? []).map((v: unknown): string => text(v)).filter((v: string): boolean => v.length > 0),
          subagents: array(row.subagents ?? []).map((v: unknown): string => text(v)).filter((v: string): boolean => v.length > 0),
          scheduled: Math.max(0, Math.round(number(row.scheduled, 0))),
          unnamed: row.unnamed === true,
        });
      }
      return { runningWork: list };
    }
    if (request.method === 'sessions.find') {
      const raw = object(result);
      const matches: SessionFindMatch[] = [];
      for (const item of array(raw.matches ?? [])) {
        const m = optionalObject(item);
        if (m === undefined) continue;
        const entryId = text(m.entryId);
        if (entryId.length === 0) continue;
        matches.push({ pos: Math.max(0, Math.round(number(m.pos))), entryId, role: text(m.role) || 'agent' });
      }
      return { sessionFind: { matches, capped: raw.capped === true, indexing: raw.indexing !== undefined && raw.indexing !== null } };
    }
    if (request.method === 'sessions.sideAgents') {
      const raw = object(result);
      const sideAgents: SideChatAgent[] = [];
      for (const item of array(raw.agents ?? [])) {
        const a = optionalObject(item);
        if (a === undefined) continue;
        const agentId = text(a.agentId);
        if (agentId.length === 0) continue;
        sideAgents.push({ agentId, name: text(a.name) || agentId });
      }
      return { sideAgents };
    }
    if (request.method === 'sessions.summary') {
      return { savedCommits: parseSummarySavedCommits(result) };
    }
    if (request.method === 'worktrees.setupLog') {
      const raw = object(result);
      if (typeof raw.log !== 'string') throw new Error('Invalid worktree setup log');
      return { worktreeSetupLog: raw.log };
    }
    if (request.method === 'worktrees.inspect' || request.method === 'tasks.inspectWorktree') {
      return { worktreeInspection: parseWorktreeInspection(result) };
    }
    if (request.method === 'git.status') {
      const gitStatus = mapGitPanelStatus(result);
      return gitStatus !== undefined ? { gitStatus } : {};
    }
    if (request.method === 'git.branches') {
      return { branchList: parseBranchList(result) };
    }
    if (request.method === 'sessions.outputs') {
      return { sessionOutputs: parseSessionOutputs(result) };
    }
    if (request.method === 'git.changes') {
      return { gitChanges: mapGitChangedFiles(result) };
    }
    if (request.method === 'git.fileDiff') {
      return { gitFileDiff: mapGitFileDiff(result) };
    }
    if (request.method === 'files.list') {
      return { fileList: mapFileList(result) };
    }
    if (request.method === 'files.listFolder') {
      const raw = object(result);
      if (!Array.isArray(raw.files) || !Array.isArray(raw.folders)) throw new Error('Malformed folder listing');
      return { projectFolder: {
        files: filePaths(raw.files), folders: filePaths(raw.folders), truncated: raw.truncated === true,
      } };
    }
    if (request.method === 'fs.roots') {
      const roots = parseHostFsRoots(result);
      return { homeFolder: roots.home || roots.roots.find(root => root.kind === 'home')?.path };
    }
    if (request.method === 'files.read' || request.method === 'fs.read') {
      return { fileContent: mapFileContent(result) };
    }
    if (request.method === 'terminals.list') {
      return { terminals: mapTerminals(result) };
    }
    if (request.method === 'devices.list') {
      return { mobileDevices: mapMobileDevices(result) };
    }
    if (request.method === 'sessions.taskOutput') {
      const raw = optionalObject(result);
      return { taskOutput: { output: text(raw?.output), truncated: raw?.truncated === true } };
    }
    if (request.method === 'sessions.modelRequestsOverview') {
      return { modelRequestsOverview: mapModelRequestsOverview(result) };
    }
    if (request.method === 'sessions.modelRequests') {
      return { modelRequestsPage: mapModelRequestsPage(result) };
    }
    if (request.method === 'sessions.modelRequestRaw') {
      const raw = optionalObject(result);
      const records = raw?.records ?? result;
      return { modelRequestRawText: JSON.stringify(records, null, 2) };
    }
    if (request.method === 'notifications.get' || request.method === 'notifications.set') {
      const notificationsState = parseHostNotificationsState(result);
      return {
        mutedSessions: notificationsState.choices.muted,
        notificationsState,
      };
    }
    if (request.method === 'sessions.setProvider') {
      return { providerSwitchResult: parseSessionProviderSwitchResult(result) };
    }
    if (request.method === 'sessions.prepare') {
      const raw = object(result);
      const prepared = optionalObject(raw.prepared);
      return { preparedSessionId: identifier(raw.id), preparedConfig: configOptions(prepared?.config) };
    }
    if (request.method === 'paths.complete') {
      const raw = object(result);
      const entries = array(raw.entries).map(object);
      const children: string[] = [];
      const repoChildren: string[] = [];
      for (const entry of entries) {
        if (entry.kind !== 'folder') continue;
        const name = identifier(entry.name);
        if (name.startsWith('.')) continue;
        children.push(name);
        if (entry.repo === true) repoChildren.push(name);
      }
      const listing: HostFolderListing = {
        folder: identifier(raw.folder),
        children,
        readable: optionalObject(raw.exact)?.kind === 'folder' || entries.length > 0,
      };
      if (repoChildren.length > 0) listing.repoChildren = repoChildren;
      return { folderListing: listing };
    }
    if (request.method === 'paths.drives') return { driveRoots: array(result).map(identifier) };
    if (request.method === 'projects.list') {
      const projects: LiveProject[] = [];
      for (const value of array(result)) {
        const parsed = mapProject(value);
        if (parsed !== undefined) projects.push(parsed);
      }
      return { projects };
    }
    if (request.method === 'projects.add' || request.method === 'projects.update') {
      const parsed = mapProject(result);
      return parsed !== undefined ? { updatedProject: parsed } : {};
    }
    if (request.method === 'projects.pin') {
      if (Array.isArray(result)) {
        const projects: LiveProject[] = [];
        for (const value of result) {
          const parsed = mapProject(value);
          if (parsed !== undefined) projects.push(parsed);
        }
        return { projects };
      }
      const raw = optionalObject(result);
      if (raw !== undefined) {
        const out: LiveSessionUpdate = {};
        if (Array.isArray(raw.projects)) {
          const projects: LiveProject[] = [];
          for (const value of raw.projects) {
            const parsed = mapProject(value);
            if (parsed !== undefined) projects.push(parsed);
          }
          out.projects = projects;
        }
        if (raw.noProject !== undefined && raw.noProject !== null) {
          const np = mapNoProject(raw.noProject);
          if (np !== undefined) out.noProject = np;
        }
        if (out.projects === undefined && out.noProject === undefined) {
          const single = mapProject(raw);
          if (single !== undefined) out.updatedProject = single;
        }
        return out;
      }
      return {};
    }
    if (request.method === 'projects.noProject') {
      const noProject = mapNoProject(result);
      return noProject !== undefined ? { noProject } : {};
    }
    if (request.method === 'projects.worktreeSettings') {
      return { worktreeSettings: mapWorktreeSettings(result) };
    }
    if (request.method === 'agents.listSessions') {
      return { importableSessions: mapImportableSessions(result) };
    }
    if (request.method === 'updates.runningWork') {
      return { workingSessionIds: array(object(result).sessions)
        .map((value: unknown): string => identifier(object(value).sessionId)) };
    }
    if (request.method === 'sessions.snapshot' && !readsThread(request)) {
      if (pending.clockOnly === true) return { hostNow: optionalNumber(object(result).hostNow) };
      const session = object(object(result).session);
      if (session.id !== request.params?.sessionId) throw new Error('Snapshot session does not match request');
      if (pending.panelOnly === true) return {};
      return { sessionState: this.mapSummary(session) };
    }
    if (request.method === 'sessions.open' || request.method === 'sessions.snapshot') {
      const raw = object(result);
      const hostNow = optionalNumber(raw.hostNow);
      const sessionId = identifier(request.params?.sessionId);
      const session = object(raw.session);
      if (session.id !== sessionId) throw new Error('Snapshot session does not match request');
      let thread: WireThread = { session, entries: array(raw.entries ?? []).map(object), seq: sequence(raw.seq),
        older: raw.older != null ? sequence(raw.older) : undefined, plan: optionalObject(raw.plan) };
      if (pending.readAhead === true) {
        return { readAheadThread: this.mapThread(thread, false) };
      }
      let reset = false;
      for (const batch of this.buffered.get(sessionId) ?? []) {
        const next = applyBatch(thread, batch);
        if (next !== thread && array(batch.patches ?? []).some((value: unknown): boolean => object(value).op === 'thread.reset')) reset = true;
        thread = next;
      }
      const current = this.threads.get(sessionId);
      if (current !== undefined && current.seq > thread.seq) {
        this.releaseBuffer(request);
        return { hostNow };
      }
      if (reset) this.optimistic.get(sessionId)?.reset();
      this.optimistic.get(sessionId)?.reconcile(thread.entries, this.deviceId);
      const update = this.publishThread(sessionId, thread, pending.summary);
      this.buffered.delete(sessionId);
      update.hostNow = hostNow;
      return update;
    }
    if (request.method === 'sessions.page') {
      const sessionId = identifier(request.params?.sessionId);
      const current = this.threads.get(sessionId);
      if (current === undefined || current.older === undefined || current.older !== request.params?.before) return {};
      const resultPage = object(result);
      const older = resultPage.older == null ? undefined : sequence(resultPage.older);
      if (older !== undefined && older >= current.older) throw new Error('History cursor did not advance');
      const seen = new Set(current.entries.map((entry: WireObject): unknown => entry.id));
      const preceding = array(resultPage.entries ?? []).map(object).filter((entry: WireObject): boolean => {
        const id = identifier(entry.id);
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });
      const entries = preceding.concat(current.entries);
      this.optimistic.get(sessionId)?.reconcile(entries, this.deviceId);
      return this.publishThread(sessionId, { ...current, entries, older });
    }
    return {};
  }

  private reconcileBatch(sessionId: string, previous: WireThread, next: WireThread, batch: WireObject): void {
    const queue = this.optimistic.get(sessionId);
    if (queue === undefined) return;
    const added = new Set<unknown>();
    const existing = new Set(previous.entries.map((entry: WireObject): unknown => entry.id));
    for (const value of array(batch.patches ?? [])) {
      const patch = object(value);
      if (patch.op === 'thread.reset') { queue.reset(); return; }
      if (patch.op === 'entry.add') {
        const id = object(patch.entry).id;
        if (!existing.has(id)) added.add(id);
      }
    }
    queue.reconcile(next.entries, this.deviceId, added);
  }

  private mapThread(raw: WireThread, registerSideEffects: boolean = true): SessionThread {
    const sessionId = identifier(raw.session.id);
    const fullSessionId = `${this.hostId}/${sessionId}`;
    if (registerSideEffects) {
      if (raw.session.swarm !== undefined) {
        const parsedSwarm = parseSwarmSnapshotLite(raw.session.swarm);
        registerSessionSwarm(sessionId, parsedSwarm);
        registerSessionSwarm(fullSessionId, parsedSwarm);
        const fullSwarm = parseSwarmSnapshot(raw.session.swarm);
        if (fullSwarm !== null) {
          registerSwarmFullSnapshot(sessionId, fullSwarm);
          registerSwarmFullSnapshot(fullSessionId, fullSwarm);
        } else {
          const badgeSwarm = parseSwarmBadgeSummaryWire(raw.session.swarm);
          if (badgeSwarm !== null) {
            registerSwarmBadgeSummary(sessionId, badgeSwarm);
            registerSwarmBadgeSummary(fullSessionId, badgeSwarm);
          }
        }
      }
      const rawSubagentMeta = optionalObject(raw.session.subagent);
      const parsedSwarmMember = parseSwarmMemberInfo(rawSubagentMeta?.swarmMember ?? raw.session.swarmMember);
      if (parsedSwarmMember !== null) {
        registerSwarmMemberInfo(sessionId, parsedSwarmMember);
        registerSwarmMemberInfo(fullSessionId, parsedSwarmMember);
      }
      const rawLastTurn = optionalObject(raw.session.lastTurn);
      const continuesAt = optionalNumber(rawLastTurn?.continuesAt);
      if (continuesAt !== undefined) {
        registerSessionContinuesAt(sessionId, continuesAt);
        registerSessionContinuesAt(fullSessionId, continuesAt);
      } else if (raw.session.lastTurn !== undefined) {
        registerSessionContinuesAt(sessionId, null);
        registerSessionContinuesAt(fullSessionId, null);
      }
    }
    const queue = registerSideEffects ? this.optimistic.get(sessionId) : undefined;
    const entries: ThreadEntry[] = [];
    let plan = raw.plan === undefined ? undefined : planSteps(raw.plan.items);
    const sourceEntries = queue === undefined ? raw.entries : raw.entries.concat(queue.entries());
    for (const entry of sourceEntries) {
      let mapped: ThreadEntry | null | undefined;
      if (registerSideEffects) {
        mapped = this.mapped.get(entry);
        if (mapped === undefined) {
          mapped = mapEntry(entry, sessionId, true);
          this.mapped.set(entry, mapped);
        }
      } else {
        mapped = mapEntry(entry, sessionId, false);
      }
      if (mapped === null) continue;
      if (mapped.planSteps !== undefined) plan = mapped.planSteps;
      const renderId = queue?.renderId(entry);
      entries.push(renderId === undefined ? mapped : { ...mapped, renderId });
    }
    return buildMappedThread(raw, sessionId, entries, plan, queue?.waiting === true);
  }

  // The list keeps what a later summary says over the content.
  private publishThread(sessionId: string, raw: WireThread, later?: WireObject): LiveSessionUpdate {
    const thread = this.mapThread(raw);
    const known = this.summaries.get(sessionId);
    const merged: WireObject = { ...known, ...raw.session, ...later };
    // Only a summary carries the user's name, including a rename received during an open.
    if (later?.title === undefined && known?.title !== undefined) merged.title = known.title;
    this.threads.set(sessionId, raw);
    if (later === undefined && known !== undefined && sameWireObject(known, merged)) {
      return { thread };
    }
    const summary = this.mapSummary(merged);
    this.summaries.set(sessionId, merged);
    const lists = this.partitionedLists();
    return {
      thread,
      summary,
      sessions: lists.topLevel,
      subSessions: lists.subSessions,
      archivedSessions: lists.archivedSessions,
      botSessions: lists.botSessions,
      taskSessions: lists.taskSessions,
      routineSessions: lists.routineSessions,
    };
  }

  private applyListEvent(summaries: Map<string, WireObject>, event: WireObject): void {
    if (event.type === 'session.removed') summaries.delete(identifier(event.sessionId));
    else {
      const summary = object(event.summary);
      this.mapSummary(summary);
      summaries.set(identifier(summary.id), summary);
    }
  }

  private isArchived(id: string, byId: Map<string, SessionSummary>): boolean {
    const start = byId.get(id);
    if (start === undefined) return false;
    if (start.archivedAt !== undefined) return true;
    const visited = new Set<string>([id]);
    let current = start;
    while (current.parentId !== undefined && current.parentId.length > 0) {
      const parentId = current.parentId;
      if (visited.has(parentId)) break;
      visited.add(parentId);
      const parent = byId.get(parentId);
      if (parent === undefined) break;
      if (parent.archivedAt !== undefined) return true;
      current = parent;
    }
    return false;
  }

  private taskRemovalUpdate(taskId: string): LiveSessionUpdate {
    if (taskId.length === 0) return {};
    for (const pending of this.pending.values()) {
      if (pending.request.params?.taskId !== taskId) continue;
      // A removal still needs its receipt, even when its task snapshot is obsolete.
      if (pending.request.method === 'tasks.removeWorktree') pending.taskRemoved = true;
      if (pending.request.method === 'tasks.get') pending.removed = true;
    }
    const dropped = this.dropTaskStepSessions((id: string): boolean => id === taskId);
    return dropped.length > 0
      ? { taskRemovedId: taskId, taskSessions: this.partitionedLists().taskSessions, removedSessionIds: dropped }
      : { taskRemovedId: taskId };
  }

  /** The ids of the sessions that went with their tasks. */
  private dropTaskStepSessions(shouldDrop: (taskId: string) => boolean): string[] {
    const dropped: string[] = [];
    for (const [id, raw] of this.summaries.entries()) {
      const taskRef = parseSessionTaskRef(raw.task);
      if (taskRef !== undefined && shouldDrop(taskRef.taskId)) {
        this.summaries.delete(id);
        dropped.push(id);
      }
    }
    return dropped;
  }

  private partitionedLists(): {
    topLevel: SessionSummary[];
    subSessions: SessionSummary[];
    archivedSessions: SessionSummary[];
    botSessions: SessionSummary[];
    taskSessions: SessionSummary[];
    routineSessions: SessionSummary[];
  } {
    const all: SessionSummary[] = [];
    const byId = new Map<string, SessionSummary>();
    for (const summary of this.summaries.values()) {
      if (summary.prepared != null) continue;
      const mapped = this.mapSummary(summary);
      all.push(mapped);
      byId.set(mapped.id, mapped);
    }
    for (const id of this.setupFailures.keys()) {
      if (byId.get(id)?.worktree?.state !== 'setup-failed') this.setupFailures.delete(id);
    }
    const topLevel: SessionSummary[] = [];
    const subSessions: SessionSummary[] = [];
    const archivedSessions: SessionSummary[] = [];
    const botSessions: SessionSummary[] = [];
    const taskSessions: SessionSummary[] = [];
    const routineSessions: SessionSummary[] = [];
    for (const s of all) {
      if (s.archivedAt !== undefined && s.origin !== 'subagent' && s.origin !== 'bot_main') {
        archivedSessions.push(s);
      }
      if (s.origin === 'bot_main' || s.origin === 'bot_work') {
        if (s.origin === 'bot_main' && s.archivedAt !== undefined) continue;
        botSessions.push(s);
        continue;
      }
      if (s.origin === 'task') {
        taskSessions.push(s);
        continue;
      }
      if (this.isArchived(s.id, byId)) continue;
      if (s.origin === 'routine') {
        routineSessions.push(s);
        continue;
      }
      if (s.origin === 'subagent') {
        subSessions.push(s);
        continue;
      }
      if (s.origin !== undefined && s.origin !== 'user') continue;
      if (s.parentId !== undefined && s.parentId.length > 0 && s.parentId !== s.id && byId.has(s.parentId)) {
        subSessions.push(s);
        continue;
      }
      topLevel.push(s);
    }
    archivedSessions.sort((a: SessionSummary, b: SessionSummary): number => {
      const ta = a.archivedAt ?? a.updatedAt;
      const tb = b.archivedAt ?? b.updatedAt;
      if (ta !== tb) return tb - ta;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    return { topLevel, subSessions, archivedSessions, botSessions, taskSessions, routineSessions };
  }

  private mapSummary(raw: WireObject, registerSideEffects: boolean = true): SessionSummary {
    const id = identifier(raw.id);
    const agentId = identifier(raw.agentId);
    const scratch = raw.scratch === true ? true : undefined;
    const projectPath = text(raw.projectPath);
    const projectName = scratch === true ? '' : (projectPath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '');
    const pendingRequestCount = number(raw.permissionCount);
    const activity = optionalObject(raw.activity);
    const status = text(raw.status);
    const validStatus: SessionStatus | undefined =
      status === 'starting' || status === 'auth_required' || status === 'ready' ||
      status === 'running' || status === 'awaiting_permission' || status === 'failed' || status === 'closed'
        ? status : undefined;
    const needsYou = pendingRequestCount > 0 || raw.attention === 'permission' || status === 'awaiting_permission' || status === 'auth_required';
    const usage = raw.usage === undefined || raw.usage === null ? {} : object(raw.usage);
    const limit = effectiveContextLimit(number(usage.size), optionalNumber(usage.autoCompactWindow));
    const cache = mapPromptCache(raw.cache ?? usage.cache);
    const rawOrigin = text(raw.origin);
    const origin: SessionOrigin | undefined =
      rawOrigin === 'user' || rawOrigin === 'subagent' || rawOrigin === 'routine' ||
      rawOrigin === 'task' || rawOrigin === 'bot_main' || rawOrigin === 'bot_work'
        ? rawOrigin : (rawOrigin.length > 0 ? 'unknown' : undefined);
    const parentId = text(raw.parentId) || undefined;
    const rawSubagent = optionalObject(raw.subagent);
    const description = text(raw.description).trim() || text(rawSubagent?.description).trim() || undefined;
    const subagentCanCancel = rawSubagent !== undefined && typeof rawSubagent.canCancel === 'boolean'
      ? rawSubagent.canCancel : undefined;
    const bot = parseBotSessionRef(raw.bot);
    const trimmedTitle = text(raw.title).trim();
    const rawTitle = typeof raw.title === 'string' && trimmedTitle.length > 0 ? raw.title : undefined;
    const cleanedRoutineTitle = (origin === 'routine' || bot !== undefined) && trimmedTitle.length > 0
      ? (botRoutineTitle(trimmedTitle) ?? trimmedTitle)
      : trimmedTitle;
    const title = origin === 'subagent'
      ? (trimmedTitle || description || '')
      : (cleanedRoutineTitle || projectName || agentId);
    const supportsTargetedRetry = raw.supportsTargetedRetry === true ? true : undefined;
    const canRetryBotWorkWithAgent = raw.canRetryBotWorkWithAgent === true ? true : undefined;
    const botWorkBackup = mapBotWorkBackup(raw.botWorkBackup);
    const createdAt = optionalNumber(raw.createdAt);
    const archivedAt = optionalNumber(raw.archivedAt);
    const autoArchived = parseSessionAutoArchived(raw.autoArchived as Object | undefined);
    const pinnedAt = optionalNumber(raw.pinnedAt);
    const pinScope = pinnedAt !== undefined ? parseSessionPinScope(raw.pinScope) : undefined;
    const rawAttention = text(raw.attention);
    const attention = rawAttention === 'none' || rawAttention === 'permission' || rawAttention === 'unread' || rawAttention === 'error'
      ? rawAttention : undefined;
    const acpSessionId = text(raw.acpSessionId) || undefined;
    const task = parseSessionTaskRef(raw.task);
    const routine = parseRoutineRef(raw.routine);
    const pr = parsePullRequestRef(raw.pr);
    const prs = mapSessionPullRequests(raw.prs);
    const worktree = mapSessionWorktree(raw.worktree);
    const lastTurn = mapLastTurn(raw.lastTurn);
    const lastTurnReason = lastTurn?.reason;
    const still = mapStillRunning(raw.stillRunning);
    const work = sessionWork({
      status: validStatus,
      holdsTurn: raw.phase === 'waiting_background',
      failed: raw.attention === 'error' || lastTurnReason === 'failed' || lastTurnReason === 'limit',
      still,
    });
    const rawLastTurn = optionalObject(raw.lastTurn);
    const continuesAt = optionalNumber(rawLastTurn?.continuesAt);
    if (registerSideEffects) {
      const fullSummaryId = `${this.hostId}/${id}`;
      if (continuesAt !== undefined) {
        registerSessionContinuesAt(id, continuesAt);
        registerSessionContinuesAt(fullSummaryId, continuesAt);
      } else if (raw.lastTurn !== undefined) {
        registerSessionContinuesAt(id, null);
        registerSessionContinuesAt(fullSummaryId, null);
      }
      if (raw.swarm !== undefined) {
        const fullSwarm = parseSwarmSnapshot(raw.swarm);
        if (fullSwarm !== null) {
          registerSwarmFullSnapshot(id, fullSwarm);
          registerSwarmFullSnapshot(fullSummaryId, fullSwarm);
        } else {
          const badgeSwarm = parseSwarmBadgeSummaryWire(raw.swarm);
          if (badgeSwarm !== null) {
            registerSwarmBadgeSummary(id, badgeSwarm);
            registerSwarmBadgeSummary(fullSummaryId, badgeSwarm);
          }
        }
        const parsedSwarm = parseSwarmSnapshotLite(raw.swarm);
        if (parsedSwarm !== null) {
          const existing = sessionSwarmOf(fullSummaryId) ?? sessionSwarmOf(id);
          if (existing !== undefined && existing.members.length > 0 && parsedSwarm.members.length === 0) {
            // Preserve full SwarmSnapshot member roster & overview when a badge-only SessionSummary.swarm arrives.
            const mergedSwarm = {
              id: existing.id,
              title: parsedSwarm.title.length > 0 ? parsedSwarm.title : existing.title,
              goal: existing.goal,
              status: existing.status,
              members: existing.members,
              doneCount: existing.doneCount,
              totalCount: parsedSwarm.totalCount > 0 ? parsedSwarm.totalCount : existing.totalCount,
              boardPostCount: Math.max(existing.boardPostCount, parsedSwarm.boardPostCount),
              updatedAt: Math.max(existing.updatedAt, parsedSwarm.updatedAt),
            };
            registerSessionSwarm(id, mergedSwarm);
            registerSessionSwarm(fullSummaryId, mergedSwarm);
          } else {
            registerSessionSwarm(id, parsedSwarm);
            registerSessionSwarm(fullSummaryId, parsedSwarm);
          }
        }
      }
      const parsedSummarySwarmMember = parseSwarmMemberInfo(rawSubagent?.swarmMember ?? raw.swarmMember);
      if (parsedSummarySwarmMember !== null) {
        registerSwarmMemberInfo(id, parsedSummarySwarmMember);
        registerSwarmMemberInfo(fullSummaryId, parsedSummarySwarmMember);
      }
    }
    const plan = mapPlanProgress(raw.plan);
    const mcpChanged = mapMcpChanged(raw.mcpChanged);
    const provider = raw.provider === null ? null : parseSessionProviderView(raw.provider);
    const pendingProvider = raw.pendingProvider === null ? null : parsePendingSessionProvider(raw.pendingProvider);
    const computer = raw.computer === undefined ? undefined : parseSessionComputerUseState(raw.computer);
    return {
      id, hostId: this.hostId, hostName: this.hostName,
      title, rawTitle, projectName, projectPath, scratch,
      branch: text(raw.branch) || undefined, agentId, agentName: this.agentNames.get(agentId) ?? agentId,
      model: text(raw.model), effort: 'medium', permissionMode: 'default',
      status: validStatus, attention,
      phase: needsYou ? 'needs_you' : status === 'failed' || raw.attention === 'error' ? 'error' : sessionWorkPhase(work),
      needsYouReason: needsYou ? status : undefined, pendingRequestCount,
      activity: activity === undefined ? undefined : {
        title: text(activity.title), detail: text(activity.detail), toolKind: text(activity.toolKind),
      },
      contextPercent: limit > 0 ? Math.min(100, Math.max(0, number(usage.used) * 100 / limit)) : 0,
      cache,
      createdAt, updatedAt: number(raw.updatedAt), startedAt: number(raw.turnStartedAt) || undefined,
      unread: raw.attention === 'unread', pinned: raw.pinnedAt != null, pinnedAt, pinScope,
      parentId, acpSessionId, prs, worktree, origin, description, subagentCanCancel, task, routine, pr, lastTurnReason, lastTurn, plan, bot, canRetryBotWorkWithAgent, supportsTargetedRetry, botWorkBackup, archivedAt, autoArchived, prepared: raw.prepared != null ? true : undefined, mcpChanged, provider, pendingProvider, computer,
      waitsOnBackground: raw.phase === 'waiting_background' ? true : undefined,
      backgroundWork: still === undefined ? undefined : work.kind === 'background',
      backgroundTasks: work.tasks,
      stillRunningSubagents: still !== undefined && still !== null ? still.subagents : undefined,
      stillRunning: still,
      interrupted: raw.interrupted !== undefined && raw.interrupted !== null ? true : undefined,
    };
  }
}

/** A summary's `stillRunning`: null means none is running, undefined that the host is too old to tell. */
function mapStillRunning(raw: unknown): StillRunning | null | undefined {
  if (raw === null) return null;
  const still = optionalObject(raw);
  if (still === undefined) return undefined;
  return {
    commands: number(still.commands),
    subagents: number(still.subagents),
    monitors: number(still.monitors),
    workflows: number(still.workflows),
    scheduled: number(still.scheduled),
    unnamed: still.unnamed === true,
  };
}

function parseSessionSort(raw: unknown): SessionSort | undefined {
  if (raw === 'activity' || raw === 'created' || raw === 'name' || raw === 'custom' || raw === 'pin') {
    return raw;
  }
  return undefined;
}

function mapProject(value: unknown): Project | undefined {
  const project = optionalObject(value);
  if (project === undefined) return undefined;
  const path = text(project.path);
  if (path.length === 0) return undefined;
  const fallbackName = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
  const name = text(project.name) || fallbackName;
  const customName = typeof project.customName === 'boolean' ? project.customName : undefined;
  const icon = project.icon !== undefined && project.icon !== null
    ? parseProjectIcon(project.icon as Object) : undefined;
  const folders = Array.isArray(project.folders)
    ? project.folders.filter((f: unknown): f is string => typeof f === 'string' && f.length > 0)
    : undefined;
  const missing = project.missing === true;
  const lastOpenedAt = optionalNumber(project.lastOpenedAt) ?? 0;
  const pinnedAt = optionalNumber(project.pinnedAt);
  const pinScope = pinnedAt !== undefined ? parseContainerPinScope(project.pinScope) : undefined;
  const archivedAt = optionalNumber(project.archivedAt);
  const order = optionalNumber(project.order);
  const movable = project.movable === true || Object.prototype.hasOwnProperty.call(project, 'order') || order !== undefined;
  const sessionSort = parseSessionSort(project.sessionSort);
  const sessionOrder = Array.isArray(project.sessionOrder)
    ? project.sessionOrder.filter((s: unknown): s is string => typeof s === 'string' && s.length > 0)
    : undefined;
  let repositories: ProjectRepository[] | undefined = undefined;
  let isRepository = project.isRepository === true;
  if (Array.isArray(project.repositories)) {
    repositories = [];
    for (const item of project.repositories) {
      const repoObj = optionalObject(item);
      if (repoObj === undefined) continue;
      const repoPath = text(repoObj.path);
      if (repoPath.length === 0) continue;
      const git = repoObj.git === true;
      if (git) isRepository = true;
      repositories.push({
        path: repoPath,
        name: text(repoObj.name) || repoPath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || repoPath,
        source: text(repoObj.source) || 'root',
        git,
        missing: typeof repoObj.missing === 'boolean' ? repoObj.missing : undefined,
      });
    }
  }
  const out: Project = {
    path,
    name,
    missing,
    lastOpenedAt,
    movable,
    isRepository,
  };
  if (customName !== undefined) out.customName = customName;
  if (icon !== undefined) out.icon = icon;
  if (folders !== undefined) out.folders = folders;
  if (Array.isArray(project.ignoreRepositories)) {
    out.ignoreRepositories = project.ignoreRepositories
      .filter((p: unknown): p is string => typeof p === 'string' && p.length > 0);
  }
  if (project.worktreeDefault === 'local' || project.worktreeDefault === 'worktree') {
    out.worktreeDefault = project.worktreeDefault;
  }
  if (pinnedAt !== undefined) out.pinnedAt = pinnedAt;
  if (pinScope !== undefined) out.pinScope = pinScope;
  if (archivedAt !== undefined) out.archivedAt = archivedAt;
  if (order !== undefined) out.order = order;
  if (sessionSort !== undefined) out.sessionSort = sessionSort;
  if (sessionOrder !== undefined) out.sessionOrder = sessionOrder;
  if (repositories !== undefined) out.repositories = repositories;
  return out;
}

function mapNoProject(value: unknown): NoProject | undefined {
  const obj = optionalObject(value);
  if (obj === undefined) return undefined;
  const out: NoProject = {};
  const pinnedAt = optionalNumber(obj.pinnedAt);
  if (pinnedAt !== undefined) out.pinnedAt = pinnedAt;
  const pinScope = pinnedAt !== undefined ? parseContainerPinScope(obj.pinScope) : undefined;
  if (pinScope !== undefined) out.pinScope = pinScope;
  if (obj.sidebarPins === true) out.sidebarPins = true;
  const sessionSort = parseSessionSort(obj.sessionSort);
  if (sessionSort !== undefined) out.sessionSort = sessionSort;
  if (Array.isArray(obj.sessionOrder)) {
    out.sessionOrder = obj.sessionOrder.filter((s: unknown): s is string => typeof s === 'string' && s.length > 0);
  }
  const pinnedSessionSort = parseSessionSort(obj.pinnedSessionSort);
  if (pinnedSessionSort !== undefined) out.pinnedSessionSort = pinnedSessionSort;
  if (Array.isArray(obj.pinnedSessionOrder)) {
    out.pinnedSessionOrder = obj.pinnedSessionOrder.filter((s: unknown): s is string => typeof s === 'string' && s.length > 0);
  }
  if (Array.isArray(obj.pinnedProjectOrder)) {
    out.pinnedProjectOrder = obj.pinnedProjectOrder.filter((s: unknown): s is string => typeof s === 'string' && s.length > 0);
  }
  if (Array.isArray(obj.pinnedBotOrder)) {
    out.pinnedBotOrder = obj.pinnedBotOrder.filter((s: unknown): s is string => typeof s === 'string' && s.length > 0);
  }
  if (obj.pinnedProjectSort === 'custom' || obj.pinnedProjectSort === 'activity' || obj.pinnedProjectSort === 'name') {
    out.pinnedProjectSort = obj.pinnedProjectSort;
  }
  return out;
}

function mapWorktreeSettings(value: unknown): ProjectWorktreeSettings {
  const obj = optionalObject(value);
  const branchTemplate = text(obj?.branchTemplate).trim() || DEFAULT_WORKTREE_BRANCH_TEMPLATE;
  const copy = obj !== undefined && Array.isArray(obj.copy)
    ? obj.copy.filter((s: unknown): s is string => typeof s === 'string' && s.length > 0)
    : [];
  const rawSetup = text(obj?.setup).trim();
  const setup = rawSetup.length > 0 ? rawSetup : null;
  const waitForSetup = obj?.waitForSetup !== false;
  return { branchTemplate, copy, setup, waitForSetup };
}

function mapImportableSessions(value: unknown): ImportableSessions {
  const obj = optionalObject(value);
  const sessions: ImportableSession[] = [];
  for (const item of array(obj?.sessions ?? [])) {
    const row = optionalObject(item);
    if (row === undefined) continue;
    const acpSessionId = text(row.acpSessionId);
    if (acpSessionId.length === 0) continue;
    const updatedAt = text(row.updatedAt) || undefined;
    const parsedTime = updatedAt !== undefined ? Date.parse(updatedAt) : NaN;
    const updatedTime = Number.isFinite(parsedTime) ? parsedTime : undefined;
    sessions.push({
      acpSessionId,
      title: text(row.title) || undefined,
      updatedAt,
      updatedTime,
      imported: row.imported === true,
      cache: mapPromptCache(row.cache),
      held: typeof row.held === 'boolean' ? row.held : undefined,
    });
  }
  const nextCursor = text(obj?.nextCursor) || undefined;
  return { sessions, nextCursor };
}

function mapPlanProgress(value: unknown): PlanProgress | undefined {
  const obj = optionalObject(value);
  if (obj === undefined) return undefined;
  const done = optionalNumber(obj.done);
  const total = optionalNumber(obj.total);
  if (done === undefined || total === undefined || total <= 0) return undefined;
  const curObj = optionalObject(obj.current);
  const lastObj = optionalObject(obj.lastCompleted);
  const out: PlanProgress = {
    done: Math.max(0, Math.round(done)),
    total: Math.max(0, Math.round(total)),
  };
  if (curObj !== undefined) {
    out.current = { index: Math.max(0, Math.round(number(curObj.index, 0))), text: text(curObj.text) };
  }
  if (lastObj !== undefined) {
    out.lastCompleted = { index: Math.max(0, Math.round(number(lastObj.index, 0))), text: text(lastObj.text) };
  }
  return out;
}

function mapLastTurn(value: unknown): LastTurnInfo | undefined {
  const obj = optionalObject(value);
  if (obj === undefined) return undefined;
  const reason = text(obj.reason);
  if (reason.length === 0) return undefined;
  const out: LastTurnInfo = {
    reason,
    endedAt: optionalNumber(obj.endedAt) ?? 0,
  };
  const workedMs = optionalNumber(obj.workedMs);
  if (workedMs !== undefined) out.workedMs = workedMs;
  const changedFiles = optionalNumber(obj.changedFiles);
  if (changedFiles !== undefined) out.changedFiles = Math.round(changedFiles);
  const summary = text(obj.summary);
  if (summary.length > 0) out.summary = summary;
  const exitCode = optionalNumber(obj.exitCode);
  if (exitCode !== undefined) out.exitCode = Math.round(exitCode);
  const err = text(obj.error);
  if (err.length > 0) out.error = err;
  if (typeof obj.cancelledByUser === 'boolean') out.cancelledByUser = obj.cancelledByUser;
  if (obj.rateLimited === true) out.rateLimited = true;
  const switchAgentNoticeId = text(obj.switchAgentNoticeId).trim();
  if (reason === 'failed' && switchAgentNoticeId.length > 0) {
    out.switchAgentNoticeId = switchAgentNoticeId;
  }
  if (obj.continuesAt === null) {
    out.continuesAt = null;
  } else {
    const continuesAt = optionalNumber(obj.continuesAt);
    if (continuesAt !== undefined) out.continuesAt = continuesAt;
  }
  const limObj = optionalObject(obj.limit);
  if (limObj !== undefined) {
    const lim: LastTurnLimit = {
      window: text(limObj.window),
      label: text(limObj.label),
      account: text(limObj.account),
      resetsAt: optionalNumber(limObj.resetsAt),
    };
    out.limit = lim;
  }
  return out;
}

function mapBotWorkBackup(value: unknown): BotWorkBackup | undefined {
  const obj = optionalObject(value);
  if (obj === undefined) return undefined;
  const agentId = text(obj.agentId).trim();
  const name = text(obj.name).trim();
  if (agentId.length === 0 || name.length === 0) return undefined;
  const options: Record<string, string | boolean> = {};
  const rawOptions = optionalObject(obj.options);
  if (rawOptions !== undefined) {
    const keys = Object.keys(rawOptions);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = rawOptions[k];
      if (typeof v === 'string' || typeof v === 'boolean') {
        options[k] = v;
      }
    }
  }
  return { agentId, name, options };
}

function workingSwarmSessions(raw: WireObject | undefined): string[] | undefined {
  const members = raw?.members;
  if (!Array.isArray(members)) return undefined;
  const sessions: string[] = [];
  for (const item of members) {
    const member = optionalObject(item);
    if (member?.state === 'working' && member.role !== 'coordinator') sessions.push(text(member.sessionId));
  }
  return sessions;
}

function parseSessionError(value: unknown): SessionError | undefined {
  if (typeof value === 'string') {
    return value.length > 0 ? { message: value } : undefined;
  }
  const err = optionalObject(value);
  if (err === undefined) return undefined;
  const message = text(err.message);
  const detail = text(err.detail) || undefined;
  const canStartOver = err.canStartOver === true ? true : undefined;
  if (message.length === 0 && detail === undefined && canStartOver === undefined) return undefined;
  return { message, detail, canStartOver };
}

function buildMappedThread(
  raw: WireThread,
  sessionId: string,
  entries: ThreadEntry[],
  plan: PlanStep[] | undefined,
  queueWaiting: boolean,
): SessionThread {
  const queuedMessages = array(raw.session.queue ?? []).map((item: unknown): QueuedMessage => {
      const queued = object(item);
      const content = array(queued.content ?? []);
      const attachments = attachmentRecords(content);
      const refs = parseContentRefs(content);
      const message: QueuedMessage = { id: identifier(queued.id),
        text: [contentText(content), ...attachments.map((attachment: AttachmentRecord): string => attachment.name)].filter(Boolean).join('\n'),
        textOnly: content.length > 0 && content.every((value: unknown): boolean => object(value).type === 'text'),
        sendable: content.length > 0 && queued.approval !== true && queued.kettu !== true &&
          optionalObject(queued.from)?.ended == null };
      if (queued.from != null) {
        const fromObj = optionalObject(queued.from);
        message.fromSessionId = text(fromObj?.sessionId) || 'external';
        const fromTitle = text(fromObj?.title);
        if (fromTitle.length > 0) message.fromSessionTitle = fromTitle;
        if (fromObj?.ended != null) message.fromEnded = true;
      }
      if (queued.kettu === true) message.kettu = true;
      if (queued.approval === true) message.approval = true;
      if (refs.length > 0) message.refs = refs;
      if (attachments.length > 0) message.attachments = attachments;
      return message;
    });
    const config = configOptions(raw.session.config);
    const sessionUsage = mapSessionUsage(raw.session.usage);
    const used = sessionUsage?.used ?? 0;
    const size = effectiveContextSize(sessionUsage);
    const turnStartUsed = raw.session.turnStartUsed;
    const rawOrigin = text(raw.session.origin);
    const origin: SessionOrigin | undefined =
      rawOrigin === 'user' || rawOrigin === 'subagent' || rawOrigin === 'routine' ||
      rawOrigin === 'task' || rawOrigin === 'bot_main' || rawOrigin === 'bot_work'
        ? rawOrigin : (rawOrigin.length > 0 ? 'unknown' : undefined);
    const bot = parseBotSessionRef(raw.session.bot);
    const threadTitle = text(raw.session.title) || undefined;
    const threadAgentId = text(raw.session.agentId) || undefined;
    const threadProjectPath = text(raw.session.projectPath) || undefined;
    const parentId = text(raw.session.parentId) || undefined;
    const rawSubagent = optionalObject(raw.session.subagent);
    const subagentCanCancel = rawSubagent !== undefined && typeof rawSubagent.canCancel === 'boolean'
      ? rawSubagent.canCancel : undefined;
    const subagentDescription = text(rawSubagent?.description).trim() || undefined;
    const subagentModel = text(rawSubagent?.model).trim() || undefined;
    const subagentEffort = text(rawSubagent?.effort).trim() || undefined;
    const rawSubagentSwarm = optionalObject(rawSubagent?.swarmMember);
    const subagentSwarmModel = text(rawSubagentSwarm?.model).trim() || undefined;
    const sessionError = parseSessionError(raw.session.error);
    return { sessionId, entries, queuedMessages, plan, config, older: raw.older, queuePaused: raw.session.queuePaused === true,
      title: threadTitle, agentId: threadAgentId, projectPath: threadProjectPath,
      sideChat: mapSideChatView(raw.session.sideChat),
      background: mapBackgroundTasks(raw.session.background),
      hasSwarm: optionalObject(raw.session.swarm) !== undefined,
      workingSwarmSessions: workingSwarmSessions(optionalObject(raw.session.swarm)),
      suggestion: queueWaiting ? undefined : text(raw.session.suggestion).trim() || undefined,
      status: text(raw.session.status) as SessionStatus,
      updatedAt: optionalNumber(raw.session.updatedAt),
      waitingBackground: raw.session.waitingBackground === true ? true : undefined,
      emptyReplies: emptyReplies(raw.entries, {
        origin: rawOrigin, waitingBackground: raw.session.waitingBackground === true,
      }),
      noRewind: raw.session.noRewind === true ? true : undefined,
      rewound: parseSessionRewound(raw.session.rewound),
      heldOutside: raw.session.heldOutside === true,
      origin, bot, parentId, subagentCanCancel, subagentDescription, subagentModel, subagentEffort, subagentSwarmModel,
      planOwnTurn: planIsOfLatestTurn(raw.entries),
      startedAt: number(raw.session.turnStartedAt) || undefined,
      tokensUsed: typeof turnStartUsed === 'number' && used >= turnStartUsed ? used - turnStartUsed : undefined,
      contextPercent: size > 0 ? Math.min(100, Math.max(0, used * 100 / size)) : undefined,
      usage: sessionUsage,
      speed: mapOutputSpeed(raw.session.speed),
      lastRequest: mapLastRequest(raw.session.lastRequest),
      cacheDrop: mapCacheDrop(raw.session.cacheDrop),
      mcpChanged: mapMcpChanged(raw.session.mcpChanged),
      provider: raw.session.provider === null ? null : parseSessionProviderView(raw.session.provider),
      pendingProvider: raw.session.pendingProvider === null ? null : parsePendingSessionProvider(raw.session.pendingProvider),
      computer: parseSessionComputerUseState(raw.session.computer),
      error: sessionError?.message || undefined,
      sessionError,
      commands: array(raw.session.commands ?? []).map((value: unknown): SessionCommand => {
        const command = object(value);
        return { name: text(command.name), description: text(command.description),
          inputHint: text(command.inputHint) || undefined };
      }) };
}

/** Parses and maps a streamed `sessions.snapshot` result payload without any UI or registry side effects. */
export function decodeReadAheadSnapshotBytes(
  bytes: Uint8Array,
  expectedSessionId: string,
): SessionThread | undefined {
  try {
    const parsed: unknown = JSON.parse(utf8Decode(bytes));
    const raw = object(parsed);
    const sessionId = identifier(expectedSessionId);
    const session = object(raw.session);
    if (session.id !== sessionId) return undefined;
    const wire: WireThread = {
      session,
      entries: array(raw.entries ?? []).map(object),
      seq: sequence(raw.seq),
      older: raw.older != null ? sequence(raw.older) : undefined,
      plan: optionalObject(raw.plan),
    };
    const entries: ThreadEntry[] = [];
    let plan = wire.plan === undefined ? undefined : planSteps(wire.plan.items);
    for (let i = 0; i < wire.entries.length; i++) {
      const mapped = mapEntry(wire.entries[i], sessionId, false);
      if (mapped === null) continue;
      if (mapped.planSteps !== undefined) plan = mapped.planSteps;
      entries.push(mapped);
    }
    return buildMappedThread(wire, sessionId, entries, plan, false);
  } catch {
    return undefined;
  }
}
