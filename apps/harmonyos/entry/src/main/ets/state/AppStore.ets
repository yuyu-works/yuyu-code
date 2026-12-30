// Reactive root application store coordinating hosts, sessions, threads, pairing, and preferences.

import { AgentUpdates } from '../yuyu/parity/YuyuAgentUpdates';
import { forgetHomeModes } from '../yuyu/parity/YuyuHomeModeStore';
import { parseDeviceActivityList } from './HostAdminProtocol';
import { buildSessionsSnapshotParams } from './SwarmProtocol';
import {
  activeWorkflow, canStopWorkflowImmediately, retargetPendingShareAfterSend, sameShareImportSnapshot,
  clearAllGenUiDrafts, clearGenUiDraftsForHost, clearGenUiDraftsForSession, workflowNoteSession,
} from '@yuyu/kit';
import type { ShareImportSnapshot } from '@yuyu/kit';
import { marketControls, marketLinkNotice, yuyuPluginUpdateChanged, yuyuPluginUpdateOnComputer } from '../yuyu/YuyuMarketText';
import {
  activeSshServers,
  activeProjectOwnerByPath,
  isActiveBotWork,
  projectGroupPath,
  PhoneReportLog,
  AgentInboxAnswer,
  HomeMessageDraft,
  AgentInboxItem,
  AgentInboxStoreState,
  InboxSenderThread,
  inboxSenderThreads,
  taskStepSessions,
  resolvedInboxSender,
  shouldFallbackLegacyUnarchive,
  buildAgentInboxMuteParams,
  buildAgentInboxRemoveSenderParams,
  buildAgentInboxRestoreSenderParams,
  parseAgentInboxListResponse,
  parseAgentInboxRemoveSenderResult,
  AGENT_INBOX_DEFAULT_LATER_MS,
  cloneAgentInboxItemLater,
  cloneAgentInboxItemRead,
  cloneAgentInboxItemReopened,
  applyAgentInboxEvent,
  applyAgentInboxList,
  applyAgentInboxMarkAllRead,
  applyOptimisticQueueMove,
  chainOptimisticQueueOrder,
  OptimisticQueueOrder,
  queueIdsEqual,
  QueueMoveOutcome,
  queueOrderIds,
  reconcileOptimisticQueueOrder,
  resolveDisplayedQueue,
  settleOptimisticQueueOrder,
  cloneAgentInboxItemAnswered,
  countUnreadOpenAgentInbox,
  createEmptyAgentInboxState,
  isUnsupportedAgentInboxRpcError,
  removeAgentInboxHost,
  ScopedAgentInboxItem,
  selectDoneAgentInboxItems,
  selectOpenAgentInboxItems,
  selectPendingBotWorktreeDeliveries,
  setShownLanguage,
  IOS_PARITY_UI,
  AccountComputer,
  AccountError,
  AccountHost,
  X25519KeyPair, AccountPairing, createPairGroup, DiscoveryPairGroup, DiscoveryTranscript, GroupTranscriptInput, outgoingGroupCode,
  AccountPairingFailure,
  AccountPairingStep,
  AgentCapabilities,
  AgentDefaultProviderChoice,
  AgentProvidersConfig,
  AgentSignInLinkEvent,
  artifactLinkHostStatus,
  ArtifactLinkHostHandle,
  ArtifactLinkHostProbeResult,
  ArtifactLinkSearch,
  ArtifactSummary,
  resolveArtifactLinkOnHosts,
  BoundModelProvider,
  boundProvidersFor,
  CancelSignal,
  classifyProviderSwitch,
  CodexDeviceSignInTransport,
  CodexSignInTransportError,
  defaultProviderViewFor,
  formatEffortChoiceLabel,
  formatModelChoiceLabel,
  formatProviderChoicesInText,
  selectableEffortOption,
  selectableModelChoices,
  HostModelProvider,
  isOfficialDisabledFor,
  offersCodexDeviceSignIn,
  resolveEffectiveSessionProvider,
  ConfigChoice,
  BatchPermissionTarget,
  KETTU_ALLOW_BOT_MCP_OPTION_ID,
  KETTU_ALLOW_SESSION_OPTION_ID,
  picksFullAccess,
  permissionFingerprint,
  permissionToVerify,
  PermissionRequest,
  waitingPermissionRequest,
  SessionProviderView,
  appendLiveLoad,
  BotAvatarCache,
  BotAvatarCrop,
  BotAvatarDiskCache,
  botAvatarFile,
  botAvatarKey,
  botAvatarKeyPrefix,
  BotChangeDecision,
  BotChanges,
  BotChannelBindingPatch,
  BotChannelConfigPatch,
  BotChannelTestResult,
  BotChannelView,
  botChatForSessionId,
  BotChatPageCursor,
  BotChatsLoadOutcome,
  BotChatsOrder,
  BotChatsResult,
  loadBotChatPages,
  BotChatStart,
  BotCheckFolderDenied,
  BotCheckFolderResult,
  BotCopiedSessionResult,
  BotDeliveryAction,
  BotDispatchParams,
  BotDraft,
  BotExportResult,
  botGrantIsFullAccess,
  BotGrantLabelStore,
  BotGrantLevel,
  BotHandoffView,
  BotGroupsState,
  BotHostProjectMode,
  BotHostTarget,
  BotJobContext,
  botJobEnding,
  BotMemoryProposal,
  BotNewChatResult,
  BotPairingCode,
  BotPersonalState,
  BotReassignParams,
  BotReassignResult,
  BotReassignTarget,
  botReportPlace,
  BotPinEntry,
  BotRequest,
  BotRoutineSummary,
  BotRoutingMode,
  BotScreens,
  BotSendMainResult,
  BotSessionRef,
  BotShareQueue,
  BotShowTransport,
  BotSpaceList,
  BotSshAccessDecision,
  BotSshGrantLevel,
  BotTargetAccessDecision,
  botTotalWaitingCount,
  BotView,
  BotWebhookInput,
  BotWebhookSecretResult,
  BotWorkApprovalRoute,
  BotWorkApprovalRouteInput,
  BotWorkspaceEntry,
  BotWorkspaceFileContent,
  BotWorkspaceList,
  classifyReassignResult,
  defaultBotChat,
  deliverablesOfRequest,
  emptyBotSpaceList,
  emptySshVaultSnapshot,
  findBotWorkRequest,
  hostBotsShowOrigamiSupport,
  hostSupportsOrigamiBotAvatars,
  isBotPersonalAgent,
  isInvalidBotAvatarError,
  isUnknownMethodError,
  ManagedSshServer,
  markdownPlainText,
  MemoryBackendStatusResponse,
  MemoryDraft,
  MemoryEntry,
  MemoryImportResult,
  MemoryImportScan,
  MemoryImportSource,
  MemoryListResult,
  MemoryOverview,
  MemoryProvidersConfig,
  MemoryScope,
  MEMORY_QUERY_DEFAULT_LIMIT,
  otherSourceHostId,
  primaryDeliverableOf,
  PrimaryDeliverable,
  PendingSystemShare,
  UploadGate,
  QueuedBotShare,
  BotHomeHostSnapshot,
  BotHomeHostSnapshotProvider,
  buildBotHomeHostSnapshots,
  isPairedBotHomeHost,
  resolveBotHomeHost,
  botWorkApprovalRecipients,
  botWorkChatRequestId,
  resolveBotWorkApprovalRoute,
  selectTurnCompletionRequest,
  ShareAccount,
  ShareRecipient,
  shareAccountOf,
  isShareRefusal,
  ShareAttemptError,
  sharedDraftState,
  SharedDraftState,
  SharedItemKind,
  shouldFallbackFromBotWorkDirectError,
  shouldSuppressBotWorkCompletionNotification,
  SshAccessDecision,
  SshAccessLease,
  SshExecDecision,
  SshLeaseDurationMinutes,
  SshRolloutDecision,
  SshVaultSnapshot,
  sshLeaseIsActive,
  threadHasGrantedSshLease,
  undoReassignParams,
  wireBotAvatarForHost,
  isPictureAvatar,
  withBotUnread,
  buildBotPinPayload,
  buildHarmonyHello,
  buildHomeGroups,
  buildPreferMessage,
  buildProjectPinPayload,
  buildSessionPinPayload,
  buildTaskPinPatch,
  ContainerPinScope,
  countOverviewReady,
  effectiveContainerPinScope,
  effectiveSessionPinScope,
  InboxNeedFilter,
  ComputerAppChoice,
  ComputerUseStatus,
  ContentRefItem,
  ControlAskAnswer,
  ConversationBuildContext,
  ConversationRow,
  ConversationRows,
  CloudflareConnectionResult,
  deriveHostRelayCapabilities,
  DeviceAccessChoice,
  DeviceActivityEntry,
  DeviceReport,
  DiagnosticsStopRecordingResult,
  DiscoveryAnswerResult,
  DiscoveryRequestEvent,
  dialAccountHost,
  dialOwnRelayHost,
  directSubagents,
  ElicitationFormValue,
  emptyHostUpdateTracker,
  updateCanCancel,
  updateTargetVersion,
  FleetHostInput,
  FleetUpdateStrategy,
  FleetUpdateSummary,
  GenUiEntry,
  GenUiStateMap,
  GitHubStarState,
  GitPanelStatus,
  HarmonyChannelCompression,
  HarmonyTransportDialer,
  healPairedHostRelay,
  shownHostName,
  HOST_LOAD_RENEW_MS,
  HOME_DISPLAY_STORAGE_KEYS,
  homeBotOrderId,
  homeHostFoldKey,
  homeProjectFoldKey,
  HomeProjectLayout,
  HomeProjectSort,
  HomeProjectStyle,
  HostDetails,
  HostDiagnosticsStatus,
  HostEnvironmentInfo,
  HostInboxStatus,
  HostResponseError,
  HostLoad,
  enabledNotificationKinds,
  NotificationKindKey,
  parseHostSoundScenario,
  HostNotificationChoices,
  notificationPatchMatches,
  notificationKindsPatch,
  offeredNotificationKinds,
  HostNotificationsPatch,
  HostNotificationsState,
  HostRelayCapabilities,
  HostSettings,
  HostSettingsAgentPatch,
  HostSettingsPatch,
  HostSummary,
  HostRelay,
  HostRelayRoutePreference,
  hostOwnRelays,
  ArchiveWriter,
  HostSendCheck,
  HostSendMode,
  HostSignal,
  HostUpdateStatus,
  HostUpdateTrackerState,
  IdleReleaseState,
  ImportableSessions,
  InstalledYuyuPlugin,
  pluginUpdateNeedsComputer,
  isOwnRelayDiscoveredHost,
  keepDeviceLocalState,
  KnownHostRef,
  LightAgentChoice,
  LiveLoadState,
  MarketPublishDecision,
  MarketPublishVisibility,
  McpChangeDecision,
  moveHomeBotOrder,
  moveSequence,
  NoProject,
  normalizeHostRelayRoute,
  OpenRequest,
  OpenRequestKind,
  openRequestFromEntry,
  orderBotsWithPersonalFirst,
  orderedBySequence,
  orderHomeBots,
  OutlineEntry,
  OwnRelayEndpoint,
  ownRelayDisplayName,
  ownRelayEndpoint,
  PairedHost,
  PairingAnswerOutcome,
  PairingHostMeta,
  PairingQueueNotificationSummary,
  DeviceJoinHost, DeviceJoins, DeviceJoinNotice, PairingRequestQueue,
  ParentSubSessionStats,
  RetrySwitchAgentParams,
  RetryTarget,
  isRetryBlockedByLegacyPausedQueue,
  resolveNoticeCardActionsMap,
  parseHomeProjectLayout,
  parseHomeProjectSort,
  parseHomeProjectStyle,
  parseHostRemoteSettings,
  parseRelayOwnMessage,
  parseRemoteStatus,
  partitionHostSessions,
  PendingPairingCard,
  PinScope,
  ProblemReportOutcome,
  Project,
  ProjectFolderList,
  ProjectHooksChoice,
  ProjectIcon,
  ProjectMcpChoice,
  ProjectWorktreeSettings,
  RelayGroup,
  RelayRegionSample,
  removeFromSequence,
  removePrefixFromSequence,
  ReportExtra,
  ReportRange,
  ReportOwner,
  ResolvedBotPin,
  resolveBotPin,
  RichAgentStatus,
  seedSequence,
  SessionBlobCache,
  SharingStatus,
  SubmittedReport,
  effectiveUpdatePhase,
  summarizeFleetUpdates,
  trackerApplyStatus,
  trackerBeginAction,
  trackerConnectionChanged,
  trackerDismissCompleted,
  trackerFailAction,
  trackerFinishAction,
  trackerIsRestarting,
  trackerIsRestartTimedOut,
  trackerReconcileAfterReconnect,
  UpdateConfirmationAction,
  UpdatePendingAction,
  UpdateOwnRelayInput,
  UserForwardsStatus,
  decodeBase64Url,
  encodeBase64Url,
  rawSessionIdOf,
  sessionBoardWork,
  BackgroundTask,
  SessionBoardWork,
  RemoteAccessSettingsData,
  RemoteAccessStatusData,
  RemotePairedDevice,
  ArtifactCommentAnchor,
  ArtifactCommentThread,
  ArtifactCommentThreadFull,
  ArtifactConsent,
  ArtifactExportFormat,
  ArtifactExportResult,
  ArtifactVersionSummary,
  BranchList,
  GitChangedFileItem,
  GitCommitDetails,
  GitOperationResult,
  GitPullRequestDraft,
  GitPullRequestFull,
  GitRepoStatus,
  GitToolsInfo,
  McpCallRecord,
  McpCheck,
  McpConnectStart,
  McpDiscoveryResult,
  McpDiscoveryRowFull,
  McpImportChoice,
  McpInstanceInfo,
  McpLibraryServer,
  McpMarketConnection,
  McpOpenConnectResult,
  McpServerInsight,
  McpServerLog,
  McpStatusResult,
  McpTerminalBackup,
  McpTerminalDrift,
  McpTerminalOffPlan,
  McpTerminalPlan,
  McpTerminalRow,
  McpToolChangesFull,
  McpToolDiff,
  MediaAvailability,
  MobileDeviceAppearance,
  MobileDeviceChrome,
  MobileDeviceEnvironment,
  MobileDeviceInfo,
  MobileDeviceInput,
  MobileDeviceListWatcher,
  MobileDeviceListWatchTransport,
  MobileDeviceScreen,
  TerminalInfoFull,
  isRunActive,
  replacesLastRun,
  tellsRunEnd,
  isUnsupportedTerminalSettingError,
  NewWorktree,
  RemoteSettingsPatch,
  ReportContext,
  Routine,
  RoutineChangeDecision,
  RoutineDraft,
  RoutineRun,
  RoutineRunPage,
  RoutineUpdatePatch,
  routineRowStatus,
  RunningWork,
  sanitizeOfficialRegionLabel,
  SessionOutputs,
  SessionSort,
  SessionSortGroup,
  SettingsChangeDecision,
  SiteAccessChoice,
  sortBotsHomeOrder,
  StepPick,
  SubSessionIndex,
  SurfaceAccessChoice,
  encodeHex,
  utf8Encode,
  waitingOpenRequests,
  permissionAnswerKey,
  HostConnectionKind,
  isOwnRelay,
  normalizeShortPairingCode,
  ownHostIdOf,
  pairingInputText,
  PairingPayload,
  parseHttpOrigin,
  parsePairingLink,
  redeemShortPairingCode,
  QueuedMessage,
  QuestionAnswer,
  RELAY_REGIONS_FEATURE,
  SPONSORS_CHANNEL_FEATURE,
  SponsorNode,
  RelayAttempt,
  RelayEndpoint,
  relayPreferenceRaw,
  ResolveRelayOptions,
  SessionConfig,
  RELAY_URL,
  resolveTurnRunState,
  SessionBrowserTab,
  SessionSummary,
  SessionThread,
  SessionViewer,
  SideChatAgent,
  TaskStartInput,
  TaskStepSummary,
  TaskSummary,
  TaskViewSummary,
  ToolTimes,
  TurnRunState,
  UnreadableWorkflow,
  WorkflowEntry,
  WorkflowFile,
  WorkflowRefresh,
  WorkflowSettings,
  WorkflowSuggestionItem,
  WorkflowSuggestionReply,
  WorktreeInspection,
  WorktreeSavedCommits,
  CommunityListingDetail,
  CommunityWorkflowDetail,
  InspectedPluginPlan,
  KeptMarketSkill,
  MarketplaceInstalledRawSources,
  MarketplaceDiscoverItem,
  ParsedAgentOwnPlugin,
  ParsedBuiltinSkillInfo,
  ParsedBundlePlan,
  ParsedPublishPlan,
  ParsedSkillFiles,
  ParsedSkillTerminalRow,
  ParsedSkillUpdateInfo,
  ParsedVersionFile,
  checkedMarketSkills,
  computeUniqueMcpServerName,
  isWorkflowUsable,
  parseAgentOwnPlugins,
  parseBuiltinSkillsResult,
  parseBundlePlan,
  parseCommunityListingDetail,
  parseCommunityWorkflowDetail,
  parseInspectedPluginPlan,
  orderedContents,
  parseKeptMarketSkill,
  parseKeptMarketSkillsFromSettings,
  parseMarketplaceCommunityDirectory,
  parsePublishPlan,
  parseSkillFilesResult,
  parseSkillTerminalRows,
  parseSkillUpdatesResult,
  parseVersionFilesResult,
  applyOptimisticConfigPick,
  cancelPendingConfigValue,
  classifyExtensionChangeError,
  extensionChangeWaits,
  matchesPendingConfig,
  NEW_SESSION_DRAFT_PREFIX,
  newSessionDraftKey,
} from '@yuyu/kit';
import type { ExtensionChangeDecision, ExtensionChangeEntry, ExtensionChangeRpcOutcome, ExtensionUndoState, ThreadEntry } from '@yuyu/kit';
import { accountSession, accountTransport, daemonRequests, refreshAccount } from './AccountState';
import {
  appStoreFallbackError,
  AppStoreFallbackErrorKind,
  effectiveAppLanguageTag,
  EffectiveAppLanguage,
  effectiveLocaleTag,
  preferredSystemLanguageTag,
} from './LanguagePreferenceSync';
import { themeStore } from './ThemeStore';
import { runHostHarnessUninstall } from './HostAgentsProtocol';
import type { HostHarnessUninstallOps } from './HostAgentsProtocol';
import {
  listAllAgentProviders,
  listModelProviders,
  ProvidersRpcCaller,
  setAgentDefaultProvider as rpcSetAgentDefaultProvider,
  setAgentOfficialDisabled as rpcSetAgentOfficialDisabled,
} from './ProvidersProtocol';
import {
  buildAddCatalogSkillParams,
  buildAddCommunitySkillParams,
  buildAddCommunityWorkflowParams,
  buildAddGitHubSkillParams,
  buildAddLocalSkillParams,
  buildBundleCommitParams,
  buildCheckFolderParams,
  buildCommunityQueryParams,
  buildDisabledBuiltinSkillsPatchParams,
  buildImportExternalSkillParams,
  buildRawLegacySkillsFullPatchParams,
  encodeKeptSkillForPut,
  buildListingIdParams,
  buildNewMcpServerEntry,
  buildPathParams,
  buildPluginIdOnlyParams,
  buildPluginInspectCommunityParams,
  buildPluginInspectGitHubParams,
  buildPluginInspectLocalParams,
  buildPluginTokenParams,
  buildPluginToolAgentsParams,
  buildPublishFolderParams,
  buildRawLegacyMcpFullPatchParams,
  buildRawMcpEditPutParams,
  buildReportCommunityParams,
  buildSetPublisherParams,
  buildSetSkillTerminalParams,
  buildSkillEditPutParams,
  buildSkillEditRemoveParams,
  buildSkillFilesParams,
  buildUpdateListingParams,
  buildVersionFilesParams,
  buildWithdrawVersionParams,
  buildWorkflowEnabledParams,
  ListingChangePayload,
} from './MarketplaceProtocol';
import type { AutoCompactSettings } from './SessionInfoModel';
import { getAppVersionName } from './AppVersion';
import type { BotAvatarFetchResult, BotAvatarImageBridge } from './BotAvatarImageCache';
import { deviceKey } from './DeviceKey';
import { refreshAccountComputers, refreshOwnRelayComputers } from './AccountComputers';
import { ownRelayDiscoveryStore, SaveOwnRelayDiscoveryResult } from './OwnRelayDiscoveryStore';
import { relayRegions } from './RelayRegionStore';
import type { RelayRegionRow } from './RelayRegionStore';
import { util } from '@kit.ArkTS';
import { deviceInfo } from '@kit.BasicServicesKit';
import { common } from '@kit.AbilityKit';
import { openGuardedExternalLink } from './ExternalLinkGuard';
import { ATTACHMENT_COUNT, AttachmentDraft, restoredTile } from './AttachmentDraft';
import type { DraftTile, UploadData } from './AttachmentDraft';
import { svgToPngDataUrl } from './BotAvatarPixels';
import {
  ActionInFlightGate,
  botActionFailedLead,
  botPauseActionKey,
  botRestoreChatActionKey,
  botUnarchiveTasksActionKey,
  formatBotActionFailure,
  formatBotBatchFailure,
} from './BotActionFeedback';
import type { BotActionError, BotBatchOutcome } from './BotActionFeedback';
import { formatAppActionFailure } from './ActionFeedback';
import type { ActionResult } from './ActionFeedback';
import {
  pickAttachments, prepareAttachment, prepareSharedFile, attachmentName, isImageAttachment, releaseCameraCapture,
  SharedFileError,
} from './AttachmentPicker';
import type { AttachmentSource } from './AttachmentPicker';
import type {
  AgentStartOptions, ArtifactContent, ArtifactFile, PublishedArtifactMark, AttachmentRecord,
  ConversationSearch, FileSearchResult, GitChangedFile, GitFileDiffResult, HostFileContent,
  HostFileList, HostFolderListing, HostMobileDevice, HostTerminalInfo, HostWireEvent, LiveAgent, LiveAgentStatus, LiveProject, LiveSessionRequest, TaskWorktreeRemoved,
  LiveSessions, LiveSessionUpdate, ModelRequestsOverviewData, ModelRequestsPageData, PluginMentionSearchResult, PluginRefSource,
  ProjectRemovalImpact, ProjectRemovalWork, ProjectUpdatePatch, RewoundContentResult, SearchRoutine, SessionFindResult, TaskOutputResult, TaskUpdatePatch,
} from './LiveSessions';
import { matchPluginLink, parsePluginLinkResult } from './PluginPanelProtocol';
import type { PluginLinkTarget, PluginLinkResult } from './PluginPanelProtocol';
import type { ArtifactTitles } from './ArtifactTitles';
import {
  MediaAvailabilityCache,
  MediaReadParams,
  MediaReadResult,
  parseMediaReadResult,
  readMediaWithFallback,
} from './MediaProtocol';
import { ReplyGalleryCache } from './ReplyGalleryCache';
import type { LoadedGalleryImage, ReplyGalleryLoader } from './ReplyGalleryCache';
import {
  parseRawFileChunkReadResult,
} from './DeliverableFileLoader';
import type { RawFileChunkReadResult } from './DeliverableFileLoader';
import {
  artifactLinkCancelText, artifactLinkNoticeText, artifactLinkOpeningText, artifactLinkRetryText,
  artifactLinkSwitchedHostText,
} from '../yuyu/YuyuArtifactLinkText';
import { personalAgentCopy, shareFailureText } from '../yuyu/YuyuPersonalAgentText';
import { restoreWelcomeSteps, savedWelcomeSteps, WELCOME_PATH_KEY } from '../yuyu/parity/YuyuWelcomeSteps';
import type { WelcomeStageStep } from '../yuyu/parity/YuyuWelcomeSteps';
import type { YuyuPersonalAgentCopy } from '../yuyu/YuyuPersonalAgentText';
import { botActionErrorWords, shareRefusal } from '../yuyu/YuyuBotRefusalText';
import {
  buildFilesCopyParams,
  buildFilesCreateParams,
  buildFilesDeleteParams,
  buildFilesRenameParams,
  buildGitCommitChangesParams,
  buildGitCommitDetailsParams,
  buildGitCommitMessageParams,
  buildGitCreatePullRequestParams,
  buildGitDiscardChangesParams,
  buildGitProjectPathParams,
  buildGitPublishBranchParams,
  buildGitPublishRepoParams,
  buildGitPullRequestDraftParams,
  buildGitPushParams,
  buildGitSwitchBranchParams,
  parseFilesCopyResult,
  parseGitChangedFiles,
  parseGitCommitDetails,
  parseGitCommitMessage,
  parseGitOperationResult,
  parseGitPullRequestDraft,
  parseGitPullRequestFull,
  parseGitRepoStatus,
  parseGitToolsInfo,
} from './GitFilesProtocol';
import { GitHubReferenceWatch } from './GitHubReferences';
import {
  buildArtifactCloseFrameParams,
  buildArtifactCommentParams,
  buildArtifactConsentAnswerParams,
  buildArtifactExportParams,
  buildArtifactFrameRuntimeParams,
  buildArtifactIdParams,
  buildArtifactOpenFrameParams,
  buildArtifactPrintPdfParams,
  buildArtifactReplyParams,
  buildArtifactResolveParams,
  buildArtifactRestoreVersionParams,
  buildArtifactVersionsParams,
  buildSharingNewCodeParams,
  buildSharingPublishParams,
  buildSharingSetAccessParams,
  buildSharingUpdateParams,
  parseArtifactCommentThreadFull,
  parseArtifactCommentThreadsFull,
  parseArtifactConsents,
  parseArtifactExportResult,
  parseArtifactOpenFrameResult,
  parseArtifactPrintPdfResult,
  parseArtifactRestoredVersion,
  parseArtifactVersions,
} from './ArtifactsProtocol';
import type { ArtifactProxyScope } from './ArtifactsProtocol';
import {
  buildRunCommandParams,
  buildTerminalsAckParams,
  buildTerminalsAttachParams,
  buildTerminalsCreateParams,
  buildTerminalsIdParams,
  buildTerminalsInputParams,
  buildTerminalsListParams,
  buildTerminalsRenameParams,
  buildTerminalsResizeParams,
  parseTerminalAttachReplay,
  parseTerminalInfoFull,
  parseTerminalInfoList,
  parseTerminalWireEvent,
} from './TerminalProtocol';
import {
  buildDeviceAckParams,
  buildDeviceCloseParams,
  buildDeviceForgetParams,
  buildDeviceInputParams,
  buildDeviceSessionParams,
  buildDeviceSetAppearanceParams,
  findComputerHolder,
  parseMobileDeviceAllowed,
  parseMobileDeviceAppearance,
  parseMobileDeviceChrome,
  parseMobileDeviceEnvironment,
  parseMobileDeviceInfo,
  parseMobileDeviceList,
  parseMobileDeviceScreen,
  parseMobileDeviceScreenshot,
} from './MobileDeviceProtocol';
import type { ComputerHolder } from './MobileDeviceProtocol';
import {
  buildAcceptMcpToolsParams,
  legacyMcpEntry,
  buildMarketplaceSetKeysParams,
  buildMcpCallsParams,
  buildMcpConnectParams,
  buildMcpEditPutParams,
  buildMcpEditRemoveParams,
  buildMcpImportChoicesParams,
  buildMcpLoginIdParams,
  buildMcpNoticeParams,
  buildMcpOpenConnectParams,
  buildMcpPreviewParams,
  buildMcpServerIdParams,
  buildMcpTargetParams,
  buildMcpTerminalOnParams,
  buildMcpTerminalResolveParams,
  buildMcpTerminalRestoreParams,
  parseMcpCallsResponse,
  parseMcpCheck,
  parseMcpChecksMap,
  parseMcpConnectionsMap,
  parseMcpConnectStart,
  parseMcpDiscoveryResult,
  parseMcpInsights,
  parseMcpInstances,
  parseMcpHeldKeysMap,
  parseMcpKeysMap,
  parseMcpLibraryServersFromSettings,
  mcpInstallServers,
  matchesMcpInstall,
  McpInstallChange,
  parseMcpLogs,
  parseMcpOpenConnectResult,
  parseMcpPreviewRows,
  parseMcpStatus,
  parseMcpTerminalBackups,
  parseMcpTerminalDrifts,
  parseMcpTerminalOffPlan,
  parseMcpTerminalPlan,
  parseMcpTerminalRows,
  parseMcpToolChangesList,
  parseMcpToolDiffs,
} from './McpProtocol';
import {
  buildGlobalNeedItems,
  isSessionPending,
  pendingAskReadKey,
  retainPlanDrafts,
} from './RequestStore';
import type { NeedItem, PendingAskRead, PendingSessionAskState } from './RequestStore';
import type { AnswerOutcome } from './RequestAnswerFeedback';
import { formatRequestAnswerError } from './RequestAnswerFeedback';
import type { WaitingPlace } from './PublishedNotices';
import { dismissAppToast, showAppToast } from '../components/ToastOverlay';
import { classifyHostErrorDelivery, friendlyErrorWords } from './ErrorWords';
import { needWords } from '../yuyu/parity/YuyuNeedText';
import { askLinkConfirmation } from '../components/LinkConfirmationSheet';
import {
  allDiscoveredBotTargets,
  botHandoffAskedIn,
  botHandoffTasks,
  collectWaitingBotWork,
  extractPendingAsk,
  waitingBotWorkCountForBot,
} from './BotHelpers';
import type { BotHandoffTasks, PendingBotAsk, WaitingBotWorkItem } from './BotHelpers';
import type { ImportCopies } from './HostImportState';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { HostCallError, HostRequestNotStarted, HostSessions, isUnsentHostRequest } from './HostSessions';
import type { ApprovalCheck } from './HostSessions';
import { transferQueuedShare } from './QueuedShareTransfer';
import type { ConfirmDrafts, FileDrafts, HostFilesView } from './FileDrafts';
import { slowConnectionBannerText } from '../yuyu/YuyuPendingText';
import { rpcFailureWords } from '../yuyu/YuyuServerCopy';
import type { ComputerLiveConnection, ComputerLiveStatus, DesktopConnection, DesktopEnd, DesktopEvent, SessionComputerUseState } from '@yuyu/kit';
import { currentHostStorageScope, LiveHost } from './LiveHost';
import type { NativeHostCallbacks, StoredHosts } from './LiveHost';
import { finishInBackground } from './BackgroundWork';
import type { FileCommand } from './ComposerInput';
import { withSessionChanges, withThread } from './SessionUpdates';
import { requestStrings } from '../theme/RequestStrings';
import { botV2Strings } from '../theme/BotV2Strings';
import { sessionStrings } from '../theme/SessionStrings';
import type { AppLanguage } from '../theme/Strings';
import { PreferencesDraftStorage } from './DraftStore';
import type { VoiceDraft } from './VoiceInputController';
import type { SessionTrial } from './SessionRoles';
import type {
  SessionDraft as CoordSessionDraft,
  SessionSwitchPick,
} from './DraftTypes';
import type { RevisionLookup } from './ArtifactRevision';
import { joinDraftText } from './DraftTypes';
import type { OfflineShareReader } from './OfflineShareStore';
import {
  beginOfflineShareLoad,
  cleanupStagedShareFiles,
  stagedShareFileExists,
  pendingShares,
  removePendingShare,
  savePendingShare,
  shareOwner,
  readOfflineShareClaims,
  readOfflineShares,
  writeOfflineShares,
} from './OfflineShareStore';
import {
  boxIsEmpty, boxIsUnedited, canHold, ComposerDrafts, firstBotDelivery, isFirstBotSend, sharedMessage, withRefs,
} from './ComposerDrafts';
import type { DraftOptions, DraftShare, DraftStorage, HeldMessage, SessionDraft, SharedSessionSend } from './ComposerDrafts';
import type { RoleEdit } from './RoleEditor';
import { afterFailure, cannotCheck, confirmSend, mayHaveArrived, nextSend, SendOnce, sentMessage, withOtherOptions } from './PendingSend';
import type { PendingSend } from './PendingSend';
import type { OptimisticReceipt, SentMark } from './OptimisticSend';
import { SessionSendCoordinator } from './SessionSendCoordinator';
import { queuedForLaterText } from '../yuyu/YuyuSessionText';
import type { PendingSendStatus, RawSessionThreadState, SendRequestInput, SessionSendAdapter } from './SessionSendCoordinator';
import { deliverOverviewDecisionNote } from './OverviewDecisionNote';
import type { OverviewDecisionNoteResult, PermissionResolveResult } from './OverviewDecisionNote';
import type { DeviceCache } from './DeviceCache';
import { ThreadReadAhead } from './ThreadReadAhead';
import type {
  ReadAheadClock, ReadAheadRequestHandle, ThreadReadAheadLimits, ThreadReadAheadNetwork, ThreadReadAheadSource,
} from './ThreadReadAhead';
import {
  APPEARANCE_KEY_CACHE_DROP_NOTICE, APPEARANCE_KEY_CACHE_EXPIRY_NOTICE,
  APPEARANCE_KEY_DEVICE_NAME, APPEARANCE_KEY_HOME_BOT_ORDER, APPEARANCE_KEY_HOME_BOT_ORDER_UNSENT,
  APPEARANCE_KEY_HOST_FILTER, APPEARANCE_KEY_LANGUAGE,
  APPEARANCE_KEY_PLAN_LIMIT_DISPLAY, APPEARANCE_KEY_REDUCE_MOTION, APPEARANCE_KEY_RETURN_TO_SEND,
  APPEARANCE_KEY_RUNNING_SEND_MODE, APPEARANCE_KEY_SHOW_FINISHED_SUBAGENTS, APPEARANCE_KEY_STAR_RECORD,
  APPEARANCE_KEY_TEXT_SIZE_FOLLOWS_SYSTEM,
  APPEARANCE_KEY_TEXT_SIZE_INDEX, APPEARANCE_KEY_THEME, deleteAppearancePref, loadAppearancePrefs, loadHomeFolds,
  loadStoredBooleanPref, loadStoredOptionalBooleanPref, loadStoredStringListPref, loadStoredStringPref,
  saveAppearancePref, writeAppearancePref,
  writeHomeFolds, writeStoredStringListPref,
} from './AppearancePrefs';
import {
  loadPersistedDeviceName,
  persistChosenDeviceName,
  resolveDefaultDeviceName,
  resolveEffectiveDeviceName,
} from './DeviceNameModel';
import type { DeviceNameStorage } from './DeviceNameModel';
import { AnswerNotShown, clockOffsetOf, RequestRounds, sameOpenRequests, sendAnswer } from '@yuyu/kit';
import { securityLock } from './SecurityLockStore';
import { notificationController } from './NotificationController';
import { fullAccessVerifyPrompt } from '../yuyu/YuyuNewBotText';
import { yuyuSecurityText } from '../yuyu/YuyuSecurityText';
import { tabComputers } from '../yuyu/parity/YuyuComputersModel';
import { usageWords } from '../yuyu/parity/YuyuUsageText';
import type { AnswerCheck } from '@yuyu/kit';
import {
  EmptyReplyRetries, hasOpenTurn, hostSupportsAttentionEvents, isQuietTurnNotice, resolveRunningSendMode, turnNotice,
} from '@yuyu/kit';
import type { HostAttentionNotice, NotificationSoundScenario, RunningSendMode, TurnNoticeKind } from '@yuyu/kit';
import {
  decodeProviderModelChoice, isBooleanOption, modelLine, modelWords, namedModelChoices, providerModelWords, ranModel,
  shownEffortName, subagentRanModel,
} from '@yuyu/kit';
import type { AddOwnRelayInput, OwnRelayCheck, RelayRoutingMode, ClaudeSettings, ModelAccount, ModelWords, NamedModelChoice, RanModel, SubagentRawModel } from '@yuyu/kit';
import { SubagentReadsStore } from './SubagentReads';
import type { ParentModelMenus, SubSessionDetail } from './SubagentReads';
import { resolvePlanLimitDisplayMode } from './UsageLimitsModel';
import type { PlanLimitDisplayMode } from './UsageLimitsModel';
import { TEXT_SCALE_STEPS, setTextSizePinned } from '../theme/Typography';
import {
  addAgentsPatch,
  disabledAgentsWith,
  eligibleForDefault,
  eligibleForSession,
  sameHostAccount,
  findLiveAgentStatus,
  harnessKeyForAgent,
  needsInstallAfterTakeBack,
  shouldRegisterInstalledAgent,
  takeBackHarnessPatch,
} from './AgentSettingsModel';
import { UsageFeed } from './UsageFeed';
import { UsageLimitsFeed } from './UsageLimitsFeed';
import type { SubscriptionInbox } from './SubscriptionNotices';
import { SUBSCRIPTION_DATES } from './UsageSubscriptions';
import type { SubscriptionChange } from './UsageSubscriptions';
import { WorkflowNote, workflowNoteId, WorkflowStepOver } from './WorkflowNote';
import type { UsageLimitsFeedState, UsageLimitsPhase, UsageLimitsSpendCode } from './UsageLimitsFeed';
import type { UsageLimitsCards, UsageLimitsHost, UsageLimitsPlace } from './UsageLimitsModel';
import { UsageCalendar } from './UsageCalendar';
import type { UsageHost, UsageRange, UsageScope, UsageState } from './UsageTypes';
import {
  createDemoPairedHosts,
  createGlobalPinDemoHosts,
  DemoHostResponder,
  GlobalPinDemoResponder,
  PIN_DEMO_BUILD_ID,
} from './DemoHostResponder';
import {
  deriveSwarmSidebarMembers,
  extractSwarmFromHostEvent,
  extractSwarmPendingApprovals,
  parseSwarmFromSessionSnapshot,
  registerSwarmFullSnapshot,
  registerSwarmMemberInfo,
  resolveSwarmMemberSessionId,
  swarmBadgeSummaryOf,
  swarmEventSessionId,
  swarmFullSnapshotOf,
  swarmMemberInfoOf,
} from './SwarmProtocol';
import type {
  SwarmApprovalOpenTarget,
  SwarmBadgeSummary,
  SwarmMemberApprovalSource,
  SwarmPendingApproval,
  SwarmSidebarMember,
  SwarmSnapshot,
} from './SwarmProtocol';
import {
  acceptedUpdate, batchAnswer, canStartUpdate, continuesUpdate, matchesCompletedUpdate, sameUpdateBatch,
  sameUpdateTarget, supportedFleetStrategy, UpdateBatchItem,
} from '../yuyu/YuyuUpdateBatch';
import { allowsNotificationKind } from './HostNotificationScope';
import { i18n } from '@kit.LocalizationKit';

type HomeListState = 'reading' | 'ready' | 'failed' | 'unsupported';
type HomeListName = 'projects' | 'tasks' | 'bots' | 'routines';
type HostSwitchGroup = 'settings' | 'notifications' | 'memory';

interface HostClockOffset {
  generation: number;
  offset: number;
}

interface BotShareClaim {
  item: QueuedBotShare;
  result: Promise<boolean>;
}

// Scope a completed verification to its original operation, separately from the outgoing request.
const VERIFIED_BOT_CHANGE = 'bots.answerChange';
const VERIFIED_BOT_TARGET = 'sessions.answerBotTargetAccess';
const VERIFIED_PERMISSION = 'permissions.respond';
const VERIFIED_PLUGIN_INSTALL = 'plugins.install';
const VERIFIED_PLUGIN_UPDATE = 'plugins.applyUpdate';

interface PendingHostSwitch {
  field: string;
  reads?: number;
  readable: (update: LiveSessionUpdate) => boolean;
}

interface AttentionSound {
  kind?: string;
  items?: Object[];
}

export type { AnswerOutcome } from './RequestAnswerFeedback';
export type HostEventListener = (hostId: string, event: HostWireEvent) => void;
export type HostEventUnsubscribe = () => void;
type AgentSignInLinkListener = (hostId: string, event: AgentSignInLinkEvent) => void;

export interface AppTurnCompletedEvent {
  hostId: string;
  botHomeHostId?: string | null;
  hostName: string;
  sessionId: string;
  sessionTitle: string;
  agentName?: string;
  summaryText: string;
  isError: boolean;
  /** What the change is worth saying; a finished or failed turn when absent. */
  notice?: TurnNoticeKind;
  /** The background tasks left, when they can be counted. */
  backgroundTasks?: number;
  isRoutine?: boolean;
  isSubtask?: boolean;
  isBot?: boolean;
  sessionOrigin?: string;
  parentId?: string;
  soundScenario?: NotificationSoundScenario;
  routineId?: string;
  botId?: string;
  chatId?: string;
  botName?: string;
  requestId?: string;
  deliverableCount?: number;
  primaryDeliverable?: PrimaryDeliverable;
  supportsPersonalAgent?: boolean;
}

interface PinnedProjectOrderPayload {
  order: string[];
}

export interface LinkOpening {
  context: common.UIAbilityContext;
  visible: () => boolean;
}

interface LinkAttempt {
  sameRecipient?: () => boolean;
  cancelled?: boolean;
  recipient: string;
  requestId: string;
  url: string;
  active: boolean;
  checking: boolean;
  received: boolean;
}

export const NEW_SESSION_DRAFT = 'new-session';

export interface PendingBotDraft {
  text: string;
  attachments: AttachmentRecord[];
}

interface BotDraftClaim {
  hostId: string;
  botId: string;
  owner: string;
  shown: PendingBotDraft;
  retries: Promise<boolean>[];
  saving?: Promise<boolean>;
}

interface RawFileReadWireParams {
  path: string;
  projectPath?: string;
  offset?: number;
  length?: number;
}

export type ThemePreference = 'system' | 'light' | 'dark';
export type LanguagePreference = 'system' | AppLanguage;
export type OnboardingStep = 'welcome' | 'pair';

/** Maps a system language tag (e.g. zh-Hans, en-Latn-US) to a supported app language. */
export function resolveLanguage(preference: LanguagePreference, systemLanguage: string): AppLanguage {
  if (preference !== 'system') {
    return preference;
  }
  return systemLanguage.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}

interface UsageReimportParams {
  agentId: string;
}

export interface PreparedSessionInfo {
  id: string;
  config: SessionConfig[];
}

export interface PairingMemberView {
  id: string;
  attempt: number;
  name: string;
  phase: 'connecting' | 'compare' | 'waiting' | 'saving' | 'added' | 'failed';
  code: string;
  failure: string;
}

interface PairingMember extends PairingMemberView {
  target: AccountHost;
  pairing?: AccountPairing;
  transcript?: DiscoveryTranscript;
  review?: string;
  confirmed: boolean;
}

interface AccountPairingRound {
  generation: number;
  session: number;
  key?: Promise<X25519KeyPair>;
  account?: string;
  group?: DiscoveryPairGroup;
  members: PairingMember[];
  code: string;
}

/** Display fields only. The link and its pairing secret stay with the pending submission. */
export interface PairingPreview {
  id: number;
  code: string;
  addresses: string[];
  official: boolean;
  ownRelays: string[];
  fingerprint: string;
  canConfirm: boolean;
}

export interface PairingFlowState {
  preview?: PairingPreview;
  expiredLookupId?: number;
  members?: PairingMemberView[];
  retryAttempt?: number;
  active: boolean;
  /** link: pairing link or QR scan; account: quick-connect to an account or own-relay computer. */
  kind: 'link' | 'account';
  step: 'input' | 'review' | 'resolving' | 'preparing' | 'connecting' | 'verifying' | 'daemonAdd' | 'adding' | 'paired' | 'error';
  computerName?: string;
  accountLabel?: string;
  decisionId?: number;
  verificationCode: string;
  matched?: boolean;
  /** Target host platform (`darwin`, `win32`, `linux`) when pairing via discovery. */
  targetPlatform?: string;
  isOwnRelay?: boolean;
  ownRelayLabel?: string;
  errorMessage: string;
  /** The discovery pairing failure, for a kind 'account' error. */
  failure: string;
}

interface DraftImageRead {
  current: () => boolean;
  result: Promise<LiveSessionUpdate>;
}

interface CommandLoad {
  loading: boolean;
  error?: Error;
}

interface CommandRead {
  client: HostSessions;
  generation: number;
  changed: boolean;
}

type TaskUpdateApplied = (current: () => boolean, before: TaskSummary) => void;

interface TaskUpdateQueue {
  owned: () => boolean;
  state: () => boolean;
  intent: string;
  tail?: Promise<boolean>;
  checkRequest?: number;
}

interface PendingSessionArchive {
  id: string;
  hostId: string;
  checking: boolean;
}

interface PendingAskOwner {
  client: HostSessions;
  scope: string;
}

interface AgentLogin {
  agent: RichAgentStatus;
  listedOptions?: AgentStartOptions;
}

interface LiveSessionTarget {
  client: HostSessions;
  generation: number;
  id: string;
}

interface PendingSessionShow {
  client: HostSessions;
  sessionId: string | null;
  request?: LiveSessionRequest;
  timer: number;
  delay: number;
}

interface GitWatchConnection {
  link: LiveHost;
  generation: number;
}

interface ProjectFileWatch {
  listeners: Set<() => void>;
  ready: Promise<boolean>;
}

interface GitPanelWatch {
  // Zero keeps an unconfirmed unwatch until the link resumes or is replaced.
  count: number;
  pendingId?: number;
}

interface SwarmFollower {
  sessionId: string;
  coordinator: string | null;
}

interface SessionRead {
  client: HostSessions;
  requests: LiveSessionRequest[];
}

interface DeferredConfig {
  value: string | boolean;
}

interface RemoteSettingsPatchContainer {
  remote: RemoteSettingsPatch;
}

interface RemoteSettingsUpdateParams {
  patch: RemoteSettingsPatchContainer;
}

interface RemoteDeviceIdParams {
  id: string;
}

/** Who took a computer's new name: the computer itself, or only this device while it is not connected. */
export type HostRename = 'computer' | 'this_device';

interface RemoteRenameDeviceParams {
  id: string;
  name: string;
}

interface SavedStarRecord {
  sessions: number;
  dismissed: boolean;
  opened: boolean;
  starred: boolean;
}

class SubIndexCache {
  private ref: SessionSummary[] | null = null;
  private index: SubSessionIndex = new SubSessionIndex();

  get(subSessions: SessionSummary[]): SubSessionIndex {
    if (this.ref !== subSessions) {
      this.index = new SubSessionIndex(subSessions);
      this.ref = subSessions;
    }
    return this.index;
  }
}

// Only the composer observes edits to the selected session's draft.
interface CoordHeldMeta {
  late?: boolean;
  bubbleId?: string;
  switchTo?: SessionSwitchPick;
  sent?: SentMark;
}

export type AppHeldMessage = HeldMessage;

@Observed
export class ActiveDraft implements SessionDraft {
  text: string = '';
  held: AppHeldMessage[] = [];
  switchAgentId: string = '';
  switchSummarize: boolean = false;
  handingOver: boolean = false;
  switchTaken: boolean = false;
  switched: boolean = false;
  refs: ContentRefItem[] = [];
}

function recordSet<T>(source: Record<string, T>, key: string, value: T): Record<string, T> {
  const next: Record<string, T> = {};
  for (const k of Object.keys(source)) next[k] = source[k];
  next[key] = value;
  return next;
}

function recordDropKey<T>(source: Record<string, T>, key: string): Record<string, T> {
  const next: Record<string, T> = {};
  for (const k of Object.keys(source)) {
    if (k !== key) next[k] = source[k];
  }
  return next;
}

function recordDropPrefix<T>(source: Record<string, T>, prefix: string): Record<string, T> {
  const next: Record<string, T> = {};
  for (const k of Object.keys(source)) {
    if (!k.startsWith(prefix)) next[k] = source[k];
  }
  return next;
}

type PermissionGuard = (fallback: boolean, resending?: boolean) => boolean;
export type VerifiedPermissionBatch = (target: BatchPermissionTarget, current: () => boolean,
  active: () => boolean) => Promise<PermissionResolveResult>;

export interface OverviewResolutionTarget {
  hostId: string;
  resolutionScope: string;
}

export interface OverviewResolvedRecord extends OverviewResolutionTarget {
  key: string;
  hostName: string;
  title: string;
  answerLabel: string;
  declined: boolean;
  at: number;
  sessionId?: string;
  taskId?: string;
  botId?: string;
  agentId?: string;
  agentName?: string;
  projectName: string;
  note?: string;
}

interface SnapshotRequestParams {
  sessionId: string;
  from?: number;
}

/** The computer takes a day at most, so this leaves room for a phone whose clock runs ahead. */
const VERBOSE_MS: number = 24 * 60 * 60 * 1000 - 10 * 60 * 1000;

@Observed
export class AppStore implements BotGrantLabelStore, RevisionLookup {
  themePreference: ThemePreference = 'system';
  languagePreference: LanguagePreference = 'system';
  // Set once the onboarding is left (paired or "Skip for now"), as Android's finishWelcome().
  onboardingFinished: boolean = false;
  onboardingStep: OnboardingStep = 'welcome';
  welcomeSteps: WelcomeStageStep[] = [];
  // The picked text size step; while textSizeFollowsSystem holds it sits at the neutral step and
  // the fp scale of the system carries the size alone (TextSizeChoice on iOS).
  textSizeIndex: number = 2;
  textSizeFollowsSystem: boolean = true;
  reduceMotion: boolean = false;
  planLimitDisplayMode: PlanLimitDisplayMode = 'used';
  private savingPlanDisplay: boolean = false;
  returnToSend: boolean = false;
  cacheExpiryNotice: boolean = true;
  cacheDropNotice: boolean = false;
  savingCacheExpiry: boolean = false;
  savingCacheDrop: boolean = false;
  runningSendMode: RunningSendMode = 'queue';
  relayUrl: string = RELAY_URL;

  hosts: HostSummary[] = [];
  /** Non-secret summaries of personal computers (shown in switcher while on a company server). */
  personalHosts: HostSummary[] = [];
  pendingOfficialHostId: string | null = null;
  sessions: SessionSummary[] = [];
  subSessions: SessionSummary[] = [];
  archivedSessions: SessionSummary[] = [];
  private readonly subIndexCache: SubIndexCache = new SubIndexCache();
  tasks: TaskSummary[] = [];
  taskSessions: SessionSummary[] = [];
  // Live routine summaries are separate from the inbox, home lists and their caches.
  routineSessions: Map<string, SessionSummary> = new Map();
  taskViews: Record<string, TaskViewSummary> = {};
  homeFolds: Record<string, boolean> = {};
  private homeFoldOrder: string[] = [];
  private taskViewLoadedAt: Map<string, number> = new Map();
  private taskViewInFlight: Set<string> = new Set();
  private taskSessionsInFlight: Set<string> = new Set();
  noProjectByHost: Record<string, NoProject> = {};
  projectsLoadedHosts: Record<string, boolean> = {};
  homeListReads: Record<string, HomeListState> = {};
  private homeListRequests: Map<string, number> = new Map();
  hostOfflineSince: Record<string, number> = {};
  /** When each computer went offline that the user then had tried again. */
  private readonly hostTriedAgain: Map<string, number> = new Map();
  slowHosts: Record<string, boolean> = {};
  homeBotOrder: string = '';
  hostOrder: string[] = [];
  homeProjectStyle: HomeProjectStyle = IOS_PARITY_UI ? 'tree' : 'drilldown';
  homeProjectLayout: HomeProjectLayout = 'computer';
  homeProjectSort: HomeProjectSort = 'custom';
  homeShowEmptyProjects: boolean = true;
  homeShowBots: boolean | null = null;
  homeFlatProjectOrder: string[] = [];
  pendingAsksBySession: Record<string, PendingSessionAskState> = {};
  dismissedExtensionChangesBySession: Record<string, string[]> = {};
  private extensionUndos: Record<string, ExtensionUndoState> = {};
  private pendingAskInFlight: Map<string, PendingAskOwner> = new Map();
  private pendingAskReads: Map<string, Promise<void>> = new Map();
  private stalledAskReads: WeakSet<Promise<void>> = new WeakSet();
  private staleAskThreads: WeakSet<SessionThread> = new WeakSet();
  private pendingAskNeedsDrain: boolean = false;
  /** Says when the requests of a session may be others, so they are read again. */
  private requestRounds: RequestRounds = new RequestRounds();
  /** How many answers were given here in each session: a read that began before one is not taken. */
  private pendingAskAnswers: Map<string, number> = new Map();
  requestSheetOpen: boolean = false;
  requestSheetVisit: number = 0;
  requestSheetStartId: string = '';
  requestSheetScopeHostId: string | null = null;
  requestSheetGroup: Set<string> | null = null;
  requestSheetFilter: InboxNeedFilter = 'all';
  requestBarHeight: number = 0;
  dustHiddenSessionIds: string[] = [];
  dustHiddenTaskIds: string[] = [];
  private taskUpdates: Map<string, TaskUpdateQueue> = new Map();
  private sessionArchives: Map<string, PendingSessionArchive> = new Map();
  private dustHeldSessionIds: Set<string> = new Set();
  private dustHeldTaskIds: Set<string> = new Set();
  threads: Record<string, SessionThread> = {};
  usage: UsageState | null = null;
  usageLimits: UsageLimitsCards = { cards: [], unreported: [] };
  usageLimitHosts: UsageLimitsHost[] = [];
  usageLimitsBusy: boolean = false;
  usageLimitsPhase: UsageLimitsPhase = 'reading';
  usageLimitsFailedHosts: string[] = [];
  bots: BotView[] = [];
  /** Host-stored Bot pins keyed by hostId -> botId -> BotPinEntry (from bots.groups / bot.groupsChanged). */
  botPinsByHost: Record<string, Record<string, BotPinEntry>> = {};
  /** Legacy phone-local Bot pins persisted in BOT_PINS_PREF_KEY (`${hostId}/${botId}`). */
  localBotPinnedKeys: string[] = [];
  private pendingLocalBotPins: Set<string> = new Set();
  botRequests: BotRequest[] = [];
  botChannels: BotChannelView[] = [];
  botSessions: SessionSummary[] = [];
  botTargetsByHost: Record<string, BotHostTarget[]> = {};
  personalBotIdByHost: Record<string, string | null> = {};
  personalRoutingModeByHost: Record<string, BotRoutingMode> = {};
  personalAgentSupportedByHost: Record<string, boolean> = {};
  personalAgentRevision: number = 0;
  /** The order each computer keeps of its Bots by ID: empty until one is set, null on one that keeps none. */
  botOrderByHost: Record<string, string[] | null> = {};
  /** Computers that have not taken the last move of their Bots made here, which outlasts the app. */
  botOrderUnsentHosts: string[] = [];
  // The last order on its way to each computer; the answer to an earlier one is out of date.
  private botOrderSends: Map<string, number> = new Map();
  private botOrderSendCount: number = 0;
  /** What was shared to Bots and has not reached them, as `botShares` last reported it. */
  private queuedBotShares: QueuedBotShare[] = [];
  private botShares: BotShareQueue | null = null;
  private shareReader: OfflineShareReader = { current: true };
  private readonly botShareClaims: Map<string, BotShareClaim> = new Map();
  private sharesPaused: boolean = false;
  private shareWaiters: Set<() => void> = new Set();
  private botChatsOrder: BotChatsOrder = new BotChatsOrder();
  // Answers taken as they came in, which the calls they answer hand over again.
  private takenBotAnswers: WeakSet<BotView> = new WeakSet();
  /** Computers whose own Bot list was read, so that a Bot missing from it is really gone. */
  private botListsRead: Set<string> = new Set();
  // Sequence overlapping list reads per connection, independently of the launcher account.
  private listReadSequence: number = 0;
  private botListGeneration: WeakMap<HostSessions, number> = new WeakMap();
  private lastBotList: WeakMap<HostSessions, number> = new WeakMap();
  private lastProjectList: WeakMap<HostSessions, number> = new WeakMap();
  private projectListGeneration: WeakMap<HostSessions, number> = new WeakMap();
  private sidebarPinsGeneration: WeakMap<HostSessions, string> = new WeakMap();
  private notifiedBotRequestIds: Set<string> = new Set();
  private notifiedDeliverableRequestIds: Set<string> = new Set();
  sshServersByHost: Record<string, ManagedSshServer[]> = {};
  private sshVaultReads: Map<string, LiveSessionRequest> = new Map();
  sshLeasesByHost: Record<string, SshAccessLease[]> = {};
  private sshLeasesLoadedHosts: Set<string> = new Set();
  private sshLeasesInFlight: Set<string> = new Set();
  botMemoryProposalsByKey: Record<string, BotMemoryProposal[]> = {};
  /** Pictures read from the computers, by computer, Bot and file (`botAvatarKey`). */
  botAvatars: Record<string, string> = {};
  private botAvatarRevision: number = 0;
  botPendingAsks: Record<string, PendingBotAsk> = {};
  /** Tracks `bot_work` sessions whose host rejected direct in-place approvals with `restricted`. */
  botWorkRestrictedSessions: Record<string, boolean> = {};
  agentOptionsByHost: Record<string, AgentStartOptions[]> = {};
  private optionUpdates: Map<string, Map<string, AgentStartOptions>> = new Map();
  private agentLogins: Map<string, Map<string, AgentLogin>> = new Map();
  commandsByHost: Record<string, FileCommand[]> = {};
  commandLoadsByHost: Record<string, CommandLoad> = {};
  private commandReads: Map<string, CommandRead> = new Map();
  // A prepared session may publish its models after the initial response.
  preparedConfigsByKey: Record<string, SessionConfig[]> = {};
  hostAgentsByHost: Record<string, LiveAgent[]> = {};
  removalRevision: Record<string, number> = {};
  allAgentsByHost: Record<string, LiveAgentStatus[]> = {};
  hostProvidersByHost: Record<string, HostModelProvider[]> = {};
  agentProvidersByHost: Record<string, Record<string, AgentProvidersConfig>> = {};
  providersRevision: number = 0;
  private optimisticProviderBySession: Map<string, SessionProviderView | null> = new Map();
  private providerSwitchTokens: Map<string, number> = new Map();
  hostProjectsByHost: Record<string, LiveProject[]> = {};
  routines: Routine[] = [];
  // Each active list read tracks the rows changed or removed since it started.
  private routineReads: Map<string, Set<string>> = new Map();
  routinesLoadedByHost: Record<string, boolean> = {};
  routinesUnsupportedByHost: Record<string, boolean> = {};
  routinesErrorByHost: Record<string, string> = {};
  routineRunsByKey: Record<string, RoutineRun[]> = {};
  workflows: WorkflowEntry[] = [];
  unreadableWorkflows: UnreadableWorkflow[] = [];
  private workflowReads: Map<string, LiveSessionRequest> = new Map();
  // A missing key means no current reply. False means the request ended without a usable list.
  workflowsLoadedByHost: Record<string, boolean> = {};
  workflowsErrorByHost: Record<string, string> = {};
  sessionOutputsByKey: Record<string, SessionOutputs> = {};
  private sessionOutputsStamp: Map<string, number> = new Map();
  private sessionOutputsInFlight: Set<string> = new Set();
  private botAvatarCache: BotAvatarCache = new BotAvatarCache(
    (): BotAvatarDiskCache | null => this.deviceCache?.avatar === undefined ? null : this.deviceCache,
    (): void => {
      if (this.botAvatarImages === null) this.botAvatars = this.botAvatarCache.exactSnapshot();
      this.botAvatarRevision++;
    },
  );
  private botActionGate: ActionInFlightGate | null = null;
  botActionBusyTick: number = 0;
  private botAskPending: Set<string> = new Set();
  private botRetryPending: Map<string, Promise<BotRequest>> = new Map();
  private legacyBotAvatarHosts: Map<string, string> = new Map();
  private botScreensByHost: Map<string, BotScreens> = new Map();
  /** What to add to each computer's times to get this phone's; a computer not in here has told no clock. */
  clockOffsetByHost: Record<string, HostClockOffset> = {};
  /** The computers whose clock was measured, or asked for, over the connection they have now. */
  private clockAsked: Set<string> = new Set();
  private deviceListWatchersByHost: Map<string, MobileDeviceListWatcher> = new Map();
  private gitHubWatches: Map<string, GitHubReferenceWatch> = new Map();
  artifacts: ArtifactSummary[] = [];
  deletedArtifacts: ArtifactSummary[] = [];
  artifactLoading: string[] = [];
  artifactFailures: string[] = [];
  private artifactRequests: Map<string, number> = new Map();
  /** The computers whose lists of artifacts are read and have not changed since. */
  private artifactHostsRead: Set<string> = new Set();
  // What links in replies take the titles of artifacts from. Null in isolated unit tests.
  private artifactTitles: ArtifactTitles | null = null;
  private libraryVisible: boolean = false;
  publishedArtifacts: Map<string, PublishedArtifactMark[]> = new Map();
  sessionViewers: Record<string, SessionViewer[]> = {};
  appIssues: Record<string, string> = {};
  mutedSessionsByHost: Record<string, string[]> = {};
  /** Hosts that have already sent a live `attention` wire event on this connection. */
  private attentionEventHosts: Set<string> = new Set();
  gitStatusByKey: Record<string, GitPanelStatus> = {};
  artifactsRevision: number = 0;
  swarmRevision: number = 0;
  subagentDetailsRevision: number = 0;
  showFinishedSubagents: boolean = false;
  subagentListSessionId: string = '';
  private subagentReads: SubagentReadsStore | null = null;
  /** The coordinator each open swarm panel follows, by the panel's token; empty until it is known. */
  pendingSwarmApprovalOpen: SwarmApprovalOpenTarget | null = null;
  swarmFocusById: Record<string, string> = {};
  private panelReads: Map<string, LiveSessionRequest> = new Map();
  private swarmFollowers: Map<string, SwarmFollower> = new Map();
  private swarmFetchInFlight: Set<string> = new Set();
  sessionTerminalsByHost: Record<string, HostTerminalInfo[]> = {};
  sessionDevicesByHost: Record<string, HostMobileDevice[]> = {};
  workflowSuggestionsBySession: Record<string, WorkflowSuggestionItem[]> = {};
  private projectFileWatches: Map<string, ProjectFileWatch> = new Map();
  private gitPanelWatches: Map<string, GitPanelWatch> = new Map();
  private gitWatchConnections: Map<string, GitWatchConnection> = new Map();
  private hostEventListeners: Set<HostEventListener> = new Set();
  private agentSignInLinkListeners: Set<AgentSignInLinkListener> = new Set();
  private mediaAvailability: MediaAvailabilityCache | null = null;
  private replyGalleryCache: ReplyGalleryCache | null = null;

  onHostEvent(listener: HostEventListener): HostEventUnsubscribe {
    this.hostEventListeners.add(listener);
    return (): void => {
      this.hostEventListeners.delete(listener);
    };
  }

  private publishHostEvent(hostId: string, event: HostWireEvent): void {
    if (this.subscriptionInbox?.hold(hostId, event, this.connections.get(hostId)?.connectionGeneration ?? 0,
      this.hostNotificationsByHost[hostId]?.choices)) return;
    this.hostEventListeners.forEach((listener: HostEventListener): void => {
      try {
        listener(hostId, event);
      } catch {
        // Keep dispatching to remaining listeners.
      }
    });
  }

  subscribeAgentSignInLink(hostId: string, listener: (event: AgentSignInLinkEvent) => void): () => void {
    const wrapped: AgentSignInLinkListener = (eventHostId: string, event: AgentSignInLinkEvent): void => {
      if (eventHostId === hostId) listener(event);
    };
    this.agentSignInLinkListeners.add(wrapped);
    return (): void => {
      this.agentSignInLinkListeners.delete(wrapped);
    };
  }

  private async readSharing(hostId: string): Promise<void> {
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) return;
    try {
      if ((await client.call(client.wire.hostInfo())).publishes && this.clients.get(hostId) === client) {
        await client.call(client.wire.sharingStatus());
      }
    } catch { /* Sharing is optional on older computers and daemons. */ }
  }

  showArtifactLibrary(visible: boolean): void {
    this.libraryVisible = visible;
    if (visible) for (const host of this.hosts) {
      void this.refreshArtifacts(host.id);
      void this.readSharing(host.id);
    }
  }

  async refreshArtifacts(hostId: string): Promise<void> {
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) return;
    const request = client.wire.listArtifacts();
    this.artifactRequests.set(hostId, request.id);
    if (!this.artifactLoading.includes(hostId)) this.artifactLoading = this.artifactLoading.concat(hostId);
    const current = (): boolean => this.clients.get(hostId) === client && this.artifactRequests.get(hostId) === request.id;
    try {
      const live = await client.call(request);
      if (!current() || live.artifacts === undefined) return;
      this.artifacts = this.artifacts.filter(a => a.hostId !== hostId).concat(live.artifacts);
      this.artifactsRevision++;
      this.shareArtifactTitles();
      this.saveListsToCache(hostId);
      const deleted = await client.call(client.wire.listArtifacts(true));
      if (!current() || deleted.artifacts === undefined) return;
      this.deletedArtifacts = this.deletedArtifacts.filter(a => a.hostId !== hostId).concat(deleted.artifacts);
      this.shareArtifactTitles();
      this.artifactHostsRead.add(hostId);
      this.artifactFailures = this.artifactFailures.filter(id => id !== hostId);
    } catch {
      if (current() && !this.artifactFailures.includes(hostId)) this.artifactFailures = this.artifactFailures.concat(hostId);
    } finally {
      if (current()) this.artifactLoading = this.artifactLoading.filter(id => id !== hostId);
    }
  }

  attachArtifactTitles(titles: ArtifactTitles): void {
    this.artifactTitles = titles;
    titles.setReader((): void => {
      for (const host of this.hosts) {
        if (this.artifactHostsRead.has(host.id) || this.artifactLoading.includes(host.id)) continue;
        void this.refreshArtifacts(host.id);
      }
    });
  }

  private shareArtifactTitles(): void {
    this.artifactTitles?.update(this.deletedArtifacts.concat(this.artifacts));
  }

  private artifactClient(art: ArtifactSummary): HostSessions {
    const client = this.clients.get(art.hostId);
    if (!client || !this.hostOnline(art.hostId)) throw new Error('offline');
    return client;
  }

  /**
   * Builds the #607 deliverable proxy scope for `artifacts.read/file/versions/export`.
   * Always returns `undefined` unless the home host advertises `personal-agent-v1` and
   * the artifact came from a Bot deliverable (`deliverableSourceHostId !== undefined`).
   */
  proxyScopeForArtifact(art: ArtifactSummary): ArtifactProxyScope | undefined {
    if (art.deliverableSourceHostId === undefined || !this.hostSupportsPersonalAgent(art.hostId)) {
      return undefined;
    }
    const rawSid = art.deliverableSessionId !== undefined && art.deliverableSessionId.length > 0
      ? rawSessionIdOf(art.deliverableSessionId)
      : '';
    const hostId = otherSourceHostId(art.deliverableSourceHostId, art.hostId);
    return rawSid.length > 0 ? { hostId, sessionId: rawSid } : { hostId };
  }

  async readArtifact(art: ArtifactSummary): Promise<ArtifactContent> {
    const client = this.artifactClient(art);
    const proxy = this.proxyScopeForArtifact(art);
    const update = await client.call(client.wire.readArtifact(art.id, art.version, proxy));
    if (!update.artifactContent) throw new Error('Missing artifact content');
    return update.artifactContent;
  }

  private artifactFileCache: Map<string, Uint8Array> = new Map();
  private artifactFileInFlight: Map<string, Promise<Uint8Array>> = new Map();

  async readArtifactFile(art: ArtifactSummary, path: string): Promise<Uint8Array> {
    const cleanPath = path.replace(/^\/+/, '');
    const sourceKey = art.deliverableSourceHostId === undefined
      ? ''
      : (art.deliverableSourceHostId === null ? '__local__' : art.deliverableSourceHostId);
    const cacheKey = `${art.hostId}\u0000${sourceKey}\u0000${art.id}\u0000${art.version}\u0000${cleanPath}`;
    const cached = this.artifactFileCache.get(cacheKey);
    if (cached !== undefined) {
      return cached;
    }
    const existing = this.artifactFileInFlight.get(cacheKey);
    if (existing !== undefined) {
      return existing;
    }
    const proxy = this.proxyScopeForArtifact(art);
    const pending: Promise<Uint8Array> = (async (): Promise<Uint8Array> => {
      const client = this.artifactClient(art);
      const update = await client.call(client.wire.artifactFile(art.id, art.version, cleanPath, proxy));
      const bytes = update.artifactBytes === undefined ? null :
        decodeBase64Url(update.artifactBytes.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
      if (!bytes) throw new Error('Invalid file bytes');
      this.artifactFileCache.set(cacheKey, bytes);
      if (this.artifactFileCache.size > 128) {
        const oldest = this.artifactFileCache.keys().next();
        if (!oldest.done) this.artifactFileCache.delete(oldest.value);
      }
      return bytes;
    })();
    this.artifactFileInFlight.set(cacheKey, pending);
    try {
      return await pending;
    } finally {
      if (this.artifactFileInFlight.get(cacheKey) === pending) {
        this.artifactFileInFlight.delete(cacheKey);
      }
    }
  }

  async changeArtifact(art: ArtifactSummary, method: 'rename' | 'delete' | 'undelete', title?: string): Promise<void> {
    const client = this.artifactClient(art);
    await client.call(client.wire.changeArtifact(art.id, method, title));
    await this.refreshArtifacts(art.hostId);
  }

  private async probeArtifactOnHost(hostId: string, artifactId: string): Promise<ArtifactLinkHostProbeResult> {
    const cachedLive = this.artifacts.find((a: ArtifactSummary): boolean =>
      a.hostId === hostId && a.id === artifactId);
    if (cachedLive !== undefined) {
      return { status: 'found', artifact: cachedLive, inTrash: false };
    }
    const cachedDeleted = this.deletedArtifacts.find((a: ArtifactSummary): boolean =>
      a.hostId === hostId && a.id === artifactId);
    if (cachedDeleted !== undefined) {
      return { status: 'found', artifact: cachedDeleted, inTrash: true };
    }
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) {
      return { status: 'error' };
    }
    try {
      const live = await client.call(client.wire.listArtifacts(false));
      if (live.artifacts === undefined) return { status: 'error' };
      this.artifacts = this.artifacts.filter((a: ArtifactSummary): boolean => a.hostId !== hostId).concat(live.artifacts);
      this.artifactsRevision++;
      this.shareArtifactTitles();
      const foundLive = live.artifacts.find((a: ArtifactSummary): boolean => a.id === artifactId);
      if (foundLive !== undefined) {
        return { status: 'found', artifact: foundLive, inTrash: false };
      }
      const deleted = await client.call(client.wire.listArtifacts(true));
      if (deleted.artifacts === undefined) return { status: 'error' };
      this.deletedArtifacts = this.deletedArtifacts
        .filter((a: ArtifactSummary): boolean => a.hostId !== hostId)
        .concat(deleted.artifacts);
      this.shareArtifactTitles();
      const foundDeleted = deleted.artifacts.find((a: ArtifactSummary): boolean => a.id === artifactId);
      if (foundDeleted !== undefined) {
        return { status: 'found', artifact: foundDeleted, inTrash: true };
      }
      return { status: 'missing' };
    } catch {
      return { status: 'error' };
    }
  }

  /** The number of the last artifact link, and that of the last toast of one, or 0 before there is any. */
  private artifactLink: number = 0;
  private artifactLinkToast: number = 0;

  /** The paired computers as an artifact link finds them, or null while they are still being read. */
  private artifactLinkHosts(): ArtifactLinkHostHandle[] | null {
    if (this.hosts.length === 0 && !this.hostsRead) return null;
    return this.hosts.map((host: HostSummary): ArtifactLinkHostHandle => {
      const hostId = host.id;
      const tracker = this.hostUpdateTrackersByHost[hostId] ?? emptyHostUpdateTracker();
      return {
        id: hostId,
        name: host.name,
        status: artifactLinkHostStatus({
          signal: this.signal(host),
          reason: host.connectionReason,
          timeToDial: this.connections.get(hostId)?.timeToDial ?? null,
          isRestarting: trackerIsRestarting(tracker) && !trackerIsRestartTimedOut(tracker),
        }),
        findArtifact: (artifactId: string): Promise<ArtifactLinkHostProbeResult> =>
          this.probeArtifactOnHost(hostId, artifactId),
      };
    });
  }

  /**
   * Opens the artifact of a link once a computer answers that it has it, and says when that takes time or fails.
   * `hostId` is the computer whose page has the link, or empty for a link from elsewhere. Returns the number
   * of the link for `dropArtifactLink`. A link that still waits gives way to the next.
   */
  openArtifactLink(
    rawUrl: string,
    hostId: string,
    open: (artifact: ArtifactSummary, inTrash: boolean, placePath: string) => void,
  ): number {
    this.dropArtifactLink();
    const link = this.artifactLink;
    void this.followArtifactLink(link, rawUrl, hostId, open);
    return link;
  }

  /** Gives up on the link that still waits, or only on the one numbered `link`, and takes its toast away. */
  dropArtifactLink(link?: number): void {
    if (link !== undefined && link !== this.artifactLink) return;
    this.artifactLink++;
    if (this.artifactLinkToast !== 0) dismissAppToast(this.artifactLinkToast);
  }

  private async followArtifactLink(
    link: number,
    rawUrl: string,
    hostId: string,
    open: (artifact: ArtifactSummary, inTrash: boolean, placePath: string) => void,
  ): Promise<void> {
    const language = this.effectiveAppLanguage();
    const search: ArtifactLinkSearch = {
      hosts: (): ArtifactLinkHostHandle[] | null => this.artifactLinkHosts(),
      onWait: (): void => {
        // It goes when the wait ends, which is well before its own time.
        this.artifactLinkToast = showAppToast(artifactLinkOpeningText(language), artifactLinkCancelText(language),
          (): void => this.dropArtifactLink(link), '', 60);
      },
      isCancelled: (): boolean => link !== this.artifactLink,
    };
    if (hostId.length > 0) {
      search.onlyHostId = hostId;
    } else if (this.selectedHostId !== null) {
      search.firstHostId = this.selectedHostId;
    }
    const result = await resolveArtifactLinkOnHosts(rawUrl, search);
    if (link !== this.artifactLink || result.kind === 'cancelled') return;
    dismissAppToast(this.artifactLinkToast);
    if (result.kind === 'open' && result.artifact !== undefined) {
      if (result.switchedHost === true) this.showToast(artifactLinkSwitchedHostText(result.hostName ?? '', language));
      open(result.artifact, result.inTrash === true, result.placePath ?? '');
      return;
    }
    const text = artifactLinkNoticeText(result.noticeCode, result.hostName ?? '', language);
    if (result.noticeCode !== 'host_unanswered' && result.noticeCode !== 'some_unanswered') {
      this.showToast(text);
      return;
    }
    this.artifactLinkToast = showAppToast(text, artifactLinkRetryText(language), (): void => {
      if (link !== this.artifactLink) return;
      // By itself the app waits longer each time before it dials a computer again.
      for (const host of this.hosts) {
        if (this.connections.get(host.id)?.timeToDial !== 0) void this.reconnect(host.id);
      }
      void this.followArtifactLink(link, rawUrl, hostId, open);
    }, '', 6);
  }

  selectedHostId: string | null = null;
  // The GitHub star card on the You screen, dismissed for the rest of the run.
  starDismissed: boolean = false;
  starStateByHost: Record<string, GitHubStarState> = {};
  starBusy: boolean = false;
  starBurst: number = 0;
  starSessionsCount: number = 0;
  starDismissedPersistent: boolean = false;
  starOpenedPersistent: boolean = false;
  starStarredPersistent: boolean = false;
  readonly phoneReportLog: PhoneReportLog = new PhoneReportLog();
  cloudEnabledByHost: Record<string, boolean> = {};
  promptSuggestionsByHost: Record<string, boolean> = {};
  browserTabsBySession: Record<string, SessionBrowserTab[]> = {};
  pluginRefsByHost: Record<string, PluginRefSource[]> = {};
  private pluginRefRequests: Map<string, number> = new Map();
  private pluginLinksUnsupported: Set<string> = new Set();
  activeSessionId: string | null = null;
  // User-chosen device name shown to paired computers; null falls back to the device model.
  chosenDeviceName: string | null = null;

  pairingScanRequested: boolean = false;
  pairing: PairingFlowState = {
    active: false,
    kind: 'link',
    step: 'input',
    verificationCode: '',
    errorMessage: '',
    failure: '',
  };
  frontPairingRequest: PendingPairingCard | null = null;
  pendingPairingCount: number = 0;
  pairingRequestDismissed: boolean = false;
  newlyPairedHostId: string = '';
  remoteAccessStatusByHost: Record<string, RemoteAccessStatusData> = {};
  private remoteStatusRawByHost: Map<string, Object> = new Map();
  private routinesFallbackErrorByHost: Map<string, AppStoreFallbackErrorKind> = new Map();
  private workflowsFallbackErrorByHost: Map<string, AppStoreFallbackErrorKind> = new Map();
  private hostUpdateFallbackErrorByHost: Map<string, AppStoreFallbackErrorKind> = new Map();
  remoteAccessSettingsByHost: Record<string, RemoteAccessSettingsData> = {};
  remoteAccessRevision: number = 0;

  // HM-6 Host Admin Suite, Live Load, Fleet Updates & Wire Protocol caches
  hostDetailsByHost: Record<string, HostDetails> = {};
  readonly importCopiesByHost: Map<string, ImportCopies> = new Map();
  hostSettingsByHost: Record<string, HostSettings> = {};
  private failedSettings: Set<string> = new Set();

  needsSessionAccountPick(hostId: string): boolean {
    return this.hostSettingsByHost[hostId] === undefined && this.failedSettings.has(hostId) &&
      this.soleSessionAgent(hostId) === undefined;
  }

  // A missing default cannot change the destination when the live menu has only one usable registration.
  soleSessionAgent(hostId: string): RichAgentStatus | undefined {
    const menu = this.hostAgentsByHost[hostId];
    if (!menu || menu.length !== 1 || !this.hostOnline(hostId) || this.changingAccounts.has(hostId)) return undefined;
    // An agent.status update can introduce another login before the next full menu.
    const agents = this.hostRichAgents(hostId).filter((agent: RichAgentStatus): boolean =>
      eligibleForSession(agent) && !this.hostSettingsByHost[hostId]?.disabledAgents?.includes(agent.id));
    return agents.length === 1 && agents[0].id === menu[0].id ? agents[0] : undefined;
  }

  sessionLoginId(hostId: string, agentId: string): string | undefined {
    const row = this.hostRichAgent(hostId, agentId);
    if (!row || row.registered === false) return undefined;
    if (row.account?.id) return row.account.id;
    const email = row.account?.email?.trim();
    const name = row.account?.label?.trim() || row.name?.trim();
    if (!email && !name) return undefined;
    try {
      const digest = cryptoFramework.createMd('SHA256');
      digest.updateSync({ data: utf8Encode(JSON.stringify([agentId, email ? 'email' : 'name', email || name])) });
      return 'legacy:' + encodeHex(digest.digestSync().data);
    } catch {
      return undefined;
    }
  }
  private changingAccounts: Set<string> = new Set<string>();
  hostForwardsByHost: Record<string, UserForwardsStatus> = {};
  hostInboxByHost: Record<string, HostInboxStatus> = {};
  hostDiagnosticsByHost: Record<string, HostDiagnosticsStatus> = {};
  hostComputerUseByHost: Record<string, ComputerUseStatus> = {};
  hostUpdateTrackersByHost: Record<string, HostUpdateTrackerState> = {};
  hostUpdateSupportedByHost: Record<string, boolean> = {};
  hostUpdateErrorByHost: Record<string, string> = {};
  fleetStrategy: FleetUpdateStrategy = 'whenIdle';
  fleetCheckingAll: boolean = false;
  private fleetAgents?: AgentUpdates;
  private updateForegroundEpoch: number = 0;
  private hostUpdateCalls: Map<string, number> = new Map();
  private fleetInBatchHosts: Map<string, UpdateBatchItem> = new Map();
  fleetSkippedHosts: Record<string, boolean> = {};
  hostLoadByHost: Record<string, LiveLoadState> = {};
  hostSharingByHost: Record<string, SharingStatus> = {};
  // Raw MCP settings belong to this account in memory only, never to the device cache.
  private readonly mcpInstalls = new Map<string, Map<string, McpInstallChange>>();
  private readonly mcpInstallResets = new Set<(hostId?: string) => void>();
  readonly marketInstalledByHost: Map<string, MarketplaceInstalledRawSources> = new Map();
  hostPluginsByHost: Record<string, InstalledYuyuPlugin[]> = {};
  hostNotificationsByHost: Record<string, HostNotificationsState> = {};
  private readonly retainedNotificationClients: WeakSet<HostSessions> = new WeakSet();
  private readonly notificationWrites: Set<string> = new Set();
  private pendingHostSwitches: Record<string, PendingHostSwitch> = {};
  hostRichAgentsByHost: Record<string, RichAgentStatus[]> = {};
  hostEnvironmentByHost: Record<string, HostEnvironmentInfo> = {};
  hostAdminRevision: number = 0;
  hostConnectionRev: number = 0;
  hostLoadRevision: number = 0;
  hostUpdatesRevision: number = 0;
  hostMemoryRevision: number = 0;
  sessionBlobsByKey: Record<string, string> = {};
  sessionBlobsRevision: number = 0;

  // Inbox messages and drafts remain scoped to the pairing that supplied them.
  agentInboxState: AgentInboxStoreState = createEmptyAgentInboxState();
  agentInboxRevision: number = 0;
  // Each edit gets its own identity, including typing the same words again.
  readonly inboxNotes: Map<string, HomeMessageDraft> = new Map<string, HomeMessageDraft>();
  overviewDeferredAt: Record<string, number> = {};
  private resolvedRequests: OverviewResolvedRecord[] = [];
  overviewDismissedAlerts: string[] = [];

  private agentInboxUnsupportedHosts: Set<string> = new Set();
  private inboxWrites: Set<string> = new Set();
  readonly inboxTaskWrites: Set<string> = new Set<string>();
  readonly inboxReplies: Map<string, string[]> = new Map<string, string[]>();
  private sessionBlobCache: SessionBlobCache = new SessionBlobCache();
  private sessionBlobInFlight: Map<string, Promise<string>> = new Map();
  private hydratingEntries: Set<string> = new Set();
  private hostLoadWatchCounts: Map<string, number> = new Map();
  private hostLoadRenewTimers: Map<string, number> = new Map();

  deviceJoins: DeviceJoinNotice[] = [];
  private readonly recentJoins = new DeviceJoins();
  private joinTimer: number = -1;
  private deviceJoinsViewing: boolean = false;
  private readonly pairingQueue: PairingRequestQueue = new PairingRequestQueue();
  private pairingExpiryTimer: number = -1;
  private hostDeviceIds: Map<string, string> = new Map();
  pendingHostRenames: string[] = [];
  private savedHosts: Map<string, PairedHost> = new Map();
  private connections: Map<string, LiveHost> = new Map();
  private clients: Map<string, HostSessions> = new Map();
  hostFilesView?: HostFilesView;
  fileDrafts?: FileDrafts;
  fileDraftRevision: number = 0;
  private demoHosts: Set<string> = new Set();
  /** When true, this store holds in-memory demo data only and never reads/writes disk storage or real paired hosts. */
  demoOnly: boolean = false;
  private demoResponders: Map<string, DemoHostResponder | GlobalPinDemoResponder> = new Map();
  private usageFeed: UsageFeed | null = null;
  private usageLimitsFeed: UsageLimitsFeed | null = null;
  private usageHostId: string | undefined;
  pairingReviews: string[] = [];
  private pendingPair: LiveHost | null = null;
  private pairingReviewId: number = 0;
  private pairingDecision: ((approved: boolean) => void) | null = null;
  private readonly deferredPairConnections = new Map<string, PairedHost>();
  private accountRound: AccountPairingRound | null = null;
  private accountAttempt = 0;
  private pairingGeneration: number = 0;
  private signedInAccount: string | undefined;
  private preferSent: Map<string, string> = new Map();
  private sponsorPreferSent: Map<string, string> = new Map();
  private hostGeneration: number = 0;
  private hostRemovalRevision: number = 0;
  private openGeneration: number = 0;
  private sessionRead: SessionRead | null = null;
  private sessionShows: Map<string, PendingSessionShow> = new Map();
  // Only the active session is watched. A null target means there is no outstanding gap.
  private resyncSeq: number | null = null;
  private resyncAgain: boolean = false;
  private resyncTimer: number = -1;
  private resyncDelay: number = 1000;
  threadError: string | null = null;
  readonly emptyRetries: EmptyReplyRetries = new EmptyReplyRetries();
  emptyRetryRevision: number = 0;
  readySession: string | null = null;
  hostStorageError: boolean = false;
  /** Whether the paired computers have been read. Until then an empty `hosts` says nothing. */
  private hostsRead: boolean = false;
  /** Computers whose stored record could not be read; it stays until they are paired again or removed. */
  unreadableHostIds: string[] = [];
  /** Those of them a copy was stored of. Only these can be removed. */
  removableHostIds: string[] = [];
  /** Why there is no copy of the others; empty when there is one of each. */
  hostCopyProblem: string = '';
  /** The store of paired computers could not be read at all. */
  hostsUnread: boolean = false;
  failedListHosts: string[] = [];
  // A cached summary or an individual session event does not complete a shared list read.
  sessionListReads: Record<string, number> = {};
  // The current list request, or zero after a successful full read.
  private listRequests: Map<string, number> = new Map();
  /** `<host>/<list>` of each list read since the app started. */
  private listsRead: Set<string> = new Set();
  private pairedHostsRead: boolean = false;
  activeThread: SessionThread = { sessionId: '', entries: [], queuedMessages: [] };
  conversation: ConversationRow[] = [];
  toolTimes: ToolTimes = new ToolTimes();
  private readonly conversationBuilder: ConversationRows = new ConversationRows();
  activeSummary: SessionSummary | undefined = undefined;
  activeHost: HostSummary | undefined = undefined;
  readonly activeDraft: ActiveDraft = new ActiveDraft();
  activeTiles: DraftTile[] = [];
  newTiles: DraftTile[] = [];
  newDraftRevision: number = 0;
  private selectedNewDraft?: string;
  private attachmentDrafts: Map<string, AttachmentDraft> = new Map();
  private draftImageReads: Map<string, DraftImageRead> = new Map();
  draftImageUnsupported: Record<string, boolean> = {};
  private unusedAttachments: Map<string, Map<string, string>> = new Map();
  sessionIssue: string = '';
  queuedSend: string = '';
  pageLoading: boolean = false;
  private foreground: boolean = true;
  private approvalEpoch: number = 0;
  private linkAnswers: Map<string, LinkAttempt> = new Map();
  private desktopLocked: boolean = false;
  private accountConnectionEpoch: number = 0;
  private readonly hostConnectionGenByHost: Map<string, number> = new Map();
  private readonly hostConnectionListeners: Set<(hostId: string) => void> = new Set();
  private readonly sessionComputerListeners: Set<(fullSessionId: string, state: SessionComputerUseState | null) => void> = new Set();
  private cellularOnly: boolean | null = null;
  private networkSeen: boolean = false;
  readonly draftStorage: DraftStorage = new PreferencesDraftStorage();
  private readonly botDraftClaims: Map<string, BotDraftClaim> = new Map();
  private drafts: ComposerDrafts = new ComposerDrafts(this.draftStorage,
    (id: string, problem: string): void => {
      if (problem === 'invalid') {
        this.showToast(this.shareCopy().draftInvalid);
        return;
      }
      this.issue(id, problem);
      if (problem === 'draft' && this.tileWatchers.has(id)) {
        this.showToast(sessionStrings(this.effectiveAppLanguage()).draftFailed);
      }
    }, undefined, (id: string, draft: SessionDraft): void => this.recoveredDraft(id, draft),
    (id: string, write: Promise<boolean>): void => this.trackBotShareRetry(id, write));
  private tileWatchers: Map<string, (recoveredText?: string) => void> = new Map();
  private heldTimer: number = -1;
  private knownDraftIds: Set<string> = new Set();
  readonly roleDrafts: Map<string, RoleEdit[]> = new Map();
  private switchDrafts: Map<string, SessionSwitchPick> = new Map();
  private coordHeldMeta: Map<string, CoordHeldMeta> = new Map();
  private coordDraftsLoaded: Set<string> = new Set();
  private readonly sendCoordinator: SessionSendCoordinator = this.createSendCoordinator();
  /** The latest wait for word of each draft's unanswered send; an earlier one stops. */
  private beforeFirstReceipt: Map<string, () => void> = new Map();
  private sendChecks: Map<string, number> = new Map();
  private sendOnces: Map<string, SendOnce> = new Map();
  private queueSends: Map<string, string> = new Map();
  private optimisticQueueBySession: Map<string, OptimisticQueueOrder> = new Map();
  private queueMoveChains: Map<string, Promise<boolean>> = new Map();
  private queueMoveEpochs: Map<string, number> = new Map();
  private queueMoveGlobalEpoch: number = 0;
  private queueMoveSeq: number = 0;
  private configOverrides: Map<string, Map<string, DeferredConfig>> = new Map();
  private loadingPage: Set<string> = new Set();
  private sessionIssues: Map<string, string> = new Map();
  private activeRunState: TurnRunState = 'idle';
  private activeConversationContextKey: string = '';
  private browserTabReads: Map<string, LiveSessionRequest> = new Map();
  private browserTabsUnsupportedHosts: Set<string> = new Set();
  private daemonDecisionId: number = 0;
  private daemonDecision: ((approved: boolean) => void) | null = null;
  // Disk copy of host lists and recent threads, as Kettu for iOS DeviceCache. Null in tests.
  deviceCache: DeviceCache | null = null;
  private readAheads: Map<string, ThreadReadAhead> = new Map();
  private hostSummariesByHost: Map<string, Map<string, SessionSummary>> = new Map();
  private deletedSessionsByHost: Map<string, Set<string>> = new Map();
  private readAheadNetwork: ThreadReadAheadNetwork | undefined = undefined;
  readAheadClock: ReadAheadClock | undefined = undefined;
  readAheadLimits: ThreadReadAheadLimits | undefined = undefined;
  onServerChosen: (() => void) | null = null;
  isOfficialRelayAllowedByPolicy: (() => boolean) | null = null;
  /** Answers true where a computer cannot be added, after it told the user where it can. */
  onAddComputerRefused: (() => boolean) | null = null;
  // Decoded PixelMap + disk cache bridge for Bot photo avatars. Null in isolated unit tests.
  botAvatarImages: BotAvatarImageBridge | null = null;

  attachBotAvatarImages(bridge: BotAvatarImageBridge): void {
    this.botAvatarImages = bridge;
    bridge.setFetcher(async (hostId: string, botId: string, file: string): Promise<BotAvatarFetchResult> => {
      const client = this.clients.get(hostId);
      if (!client || !this.hostOnline(hostId)) {
        const offline: BotAvatarFetchResult = { kind: 'transient' };
        return offline;
      }
      try {
        // The computer reads the main picture unless it is asked for one of a pack's others.
        const avatar = this.botById(hostId, botId)?.avatar;
        const requestedFile = typeof file === 'string' ? file : '';
        const other = avatar?.kind === 'pack' && requestedFile.length > 0 && requestedFile !== avatar.file;
        const res = await client.call(client.wire.readBotAvatar(botId, other ? requestedFile : undefined));
        if (typeof res.botAvatarDataUrl === 'string' && res.botAvatarDataUrl.length > 0) {
          const fetchedFile = requestedFile.length > 0 ? requestedFile : (avatar !== undefined ? botAvatarFile(avatar) : '');
          if (!other && fetchedFile.length > 0 && this.clients.get(hostId) === client &&
            this.botById(hostId, botId)?.avatar.file === fetchedFile) {
            // Share the native image fetch with the first-frame cache, including pack SVGs.
            void this.loadBotAvatar(hostId, botId, res.botAvatarDataUrl);
            const key = botAvatarKey(hostId, botId, fetchedFile);
            if (this.botAvatars[key] !== res.botAvatarDataUrl) {
              const next = recordDropPrefix(this.botAvatars, botAvatarKeyPrefix(hostId, botId));
              next[key] = res.botAvatarDataUrl;
              this.botAvatars = next;
            }
          }
          const ok: BotAvatarFetchResult = { kind: 'ok', dataUrl: res.botAvatarDataUrl };
          return ok;
        }
        const missing: BotAvatarFetchResult = { kind: 'missing' };
        return missing;
      } catch (error) {
        if (this.isMethodUnavailable(error as Error)) {
          const missing: BotAvatarFetchResult = { kind: 'missing' };
          return missing;
        }
        const transient: BotAvatarFetchResult = { kind: 'transient' };
        return transient;
      }
    });
  }

  private syncBotAvatarForBot(bot: BotView): void {
    if (isPictureAvatar(bot.avatar)) {
      this.botAvatarImages?.prefetch(bot.hostId, bot.id, bot.avatar.file ?? '', bot.updatedAt);
    } else {
      this.botAvatarImages?.evictBot(bot.hostId, bot.id);
      this.botAvatars = recordDropPrefix(this.botAvatars, botAvatarKeyPrefix(bot.hostId, bot.id));
    }
  }
  // Integration hooks registered by Index.ets (null in isolated unit tests).
  subscriptionInbox?: SubscriptionInbox;
  onHostConnected: ((hostId: string) => void) | null = null;
  onSessionCardChange: ((freshHost?: string) => void) | null = null;

  cardOwner: (() => number) | null = null;
  onCardProjects: ((hostId: string) => void) | null = null;
  onCardBots: ((hostId: string) => void) | null = null;
  onCardUsage: (() => void) | null = null;
  onCardRead: ((id: string, method: string, params: Object | null) =>
    ((reply: Object | null) => void) | undefined) | null = null;
  usagePageOpen: boolean = false;

  cardForeground(): boolean { return this.foreground; }

  get sessionCardHostsReady(): boolean {
    return this.hostsRead && !this.hostsUnread && this.unreadableHostIds.length === 0;
  }

  sessionCardListReady(hostId: string): boolean {
    return this.clients.get(hostId)?.wire.sessionListReady === true;
  }

  sessionCardHosts(): HostSummary[] {
    return this.hosts.filter((host: HostSummary): boolean => {
      const owner = this.savedHosts.get(host.id)?.account;
      return !owner || owner === this.signedInAccount;
    });
  }

  onNotificationStateChanged: ((
    items: NeedItem[],
    pendingPairingCount: number,
    pairingSummary: PairingQueueNotificationSummary | null,
    foreground: boolean,
    activeSessionId: string | null,
  ) => void) | null = null;
  onTurnCompleted: ((
    event: AppTurnCompletedEvent,
    foreground: boolean,
    activeSessionId: string | null,
  ) => void) | null = null;
  private notifSyncTimer: number = -1;

  dismissNewlyPairedSetup(): void {
    this.newlyPairedHostId = '';
  }

  pairingNotificationSummary(): PairingQueueNotificationSummary | null {
    return this.pairingQueue.summaryForNotification(Date.now(), (hostId: string): boolean =>
      this.allowsLocalNotification(hostId, 'device'));
  }

  syncNotificationsNow(): void {
    clearTimeout(this.notifSyncTimer);
    this.notifSyncTimer = -1;
    const hook = this.onNotificationStateChanged;
    if (hook === null) return;
    const pairing = this.pairingNotificationSummary();
    const hostIds = tabComputers(this.hosts).map((host: HostSummary): string => host.id);
    const waiting = this.globalNeedItems(hostIds).filter((item: NeedItem): boolean => {
      const kind: NotificationKindKey = item.request !== undefined ? 'permission' :
        item.kind === 'task' ? 'tasks' : item.kind === 'routine_run' ? 'routines' : 'permission';
      return this.allowsLocalNotification(item.hostId, kind);
    });
    hook(
      waiting,
      pairing?.totalPendingCards ?? 0,
      pairing,
      this.foreground,
      this.activeSessionId,
    );
  }

  private scheduleNotificationSync(): void {
    if (this.onNotificationStateChanged === null) return;
    clearTimeout(this.notifSyncTimer);
    this.notifSyncTimer = setTimeout((): void => {
      this.notifSyncTimer = -1;
      this.syncNotificationsNow();
    }, 60);
  }

  private usageHosts(): UsageHost[] {
    const selected = this.usageHostId ?? this.selectedHostId;
    return this.allUsageHosts().filter((host: UsageHost): boolean => selected === null || host.id === selected);
  }

  private allUsageHosts(): UsageHost[] {
    return this.hosts.map((host: HostSummary): UsageHost => ({ id: host.id, name: host.name, online: this.hostOnline(host.id) }));
  }

  private async usageRequest(id: string, method: string, params: Object | null): Promise<Object | null> {
    const accept = this.onCardRead?.(id, method, params);
    const value = await this.requestHost(id, method, params);
    if (accept) {
      accept(value);
      this.onSessionCardChange?.();
    }
    return value;
  }

  private ensureUsageLimitsFeed(): UsageLimitsFeed {
    if (this.usageLimitsFeed === null) {
      this.usageLimitsFeed = new UsageLimitsFeed(
        (id: string, method: string, params: Object | null): Promise<Object | null> => this.usageRequest(id, method, params),
        (state: UsageLimitsFeedState): void => {
          this.usageLimits = state.limits;
          this.usageLimitHosts = state.hosts;
          this.usageLimitsBusy = state.busy;
          if (SUBSCRIPTION_DATES) {
            this.usageLimitsPhase = state.phase;
            this.usageLimitsFailedHosts = state.failedHosts;
          }
        });
    }
    return this.usageLimitsFeed;
  }

  /** Ensures agent plan-limit readings are loaded for connected hosts when viewing a session. */
  ensureSessionLimits(sessionId: string): void {
    const session = this.findSession(sessionId);
    const limitsFeed = this.ensureUsageLimitsFeed();
    const all = this.allUsageHosts();
    limitsFeed.updateHosts(all, this.usageHosts().map((host: UsageHost): string => host.id));
    for (const host of all) {
      if (host.online) limitsFeed.ensureHostAgents(host.id);
    }
    if (session && this.hostOnline(session.hostId)) {
      limitsFeed.ensureHostAgents(session.hostId);
      if ((this.allAgentsByHost[session.hostId] ?? []).length === 0) {
        void this.refreshHostAgents(session.hostId);
      }
      if ((this.agentOptionsByHost[session.hostId] ?? []).length === 0) {
        void this.refreshAgentOptions(session.hostId);
      }
    }
  }

  openUsage(hostId?: string): void {
    this.usagePageOpen = true;
    this.usageHostId = hostId;
    if (this.usageFeed === null) {
      this.usageFeed = new UsageFeed(
        (id: string, method: string, params: Object | null): Promise<Object | null> => this.usageRequest(id, method, params),
        (state: UsageState): void => { this.usage = state; this.usageLimitsFeed?.setUsed(state.used); },
        (): UsageCalendar => new UsageCalendar(
          i18n.getCalendar(this.effectiveUsageLocale()).getFirstDayOfWeek() - 1,
          i18n.getTimeZone().getID(),
        ), Date.now, this.deviceCache ?? undefined);
    }
    this.usageFeed.setForeground(this.foreground);
    this.usageFeed.open(this.usageHosts(), this.allUsageHosts());
    const limitsFeed = this.ensureUsageLimitsFeed();
    limitsFeed.setUsed(this.usage?.used ?? {});
    limitsFeed.open(this.allUsageHosts(), this.usageHosts().map((host: UsageHost): string => host.id));
  }

  waitForUsageAgents(hostId: string): Promise<void> { return this.ensureUsageLimitsFeed().waitForAgents(hostId); }
  closeUsage(): void {
    this.usagePageOpen = false;
    this.usageFeed?.close();
    this.usageLimitsFeed?.close();
    this.usageHostId = undefined;
  }
  updateUsageHosts(): void {
    this.usageFeed?.updateHosts(this.usageHosts(), this.allUsageHosts());
    this.usageLimitsFeed?.updateHosts(this.allUsageHosts(), this.usageHosts().map((host: UsageHost): string => host.id));
  }
  readUsageTodayForFilters(): void { this.usageFeed?.readTodayForFilters(); }
  setUsageRange(range: UsageRange): void { this.usageFeed?.setRange(range); }
  setUsageScope(scope: UsageScope): void { this.usageFeed?.setScope(scope); }
  async refreshUsage(): Promise<void> { await this.usageFeed?.refresh(); }

  async refreshUsageLimits(): Promise<void> { await this.usageLimitsFeed?.refresh(); }
  async refreshUsageLimit(hostId: string, agentId: string): Promise<void> {
    if (SUBSCRIPTION_DATES) {
      const feed = this.ensureUsageLimitsFeed();
      feed.updateHosts(this.allUsageHosts(), this.usageHosts().map(host => host.id));
      return feed.refreshAgent(hostId, agentId);
    }
    if (this.usageLimitsFeed === null) throw new Error('Usage is closed');
    await this.usageLimitsFeed.refreshAgent(hostId, agentId);
  }
  async spendUsageReset(hostId: string, agentId: string, creditId: string, requestId: string,
    feed: UsageLimitsFeed | null = this.usageLimitsFeed): Promise<UsageLimitsSpendCode> {
    if (feed === null) throw new Error('Usage is closed');
    return feed.spendReset(hostId, agentId, creditId, requestId);
  }
  async reimportUsage(hostId: string, agentId: string): Promise<void> {
    if (this.usageFeed !== null) {
      await this.usageFeed.reimportAgent(hostId, agentId);
    } else {
      const params: UsageReimportParams = { agentId };
      await this.requestHost(hostId, 'usage.reimport', params);
    }
  }
  async clearUsageRecord(hostId: string): Promise<void> {
    if (this.usageFeed !== null) {
      await this.usageFeed.clearRecord(hostId);
    } else {
      const file = this.deviceCache?.usageFile(hostId);
      await this.requestHost(hostId, 'usage.clearRecord', null);
      await file?.clear();
    }
  }

  async requestHost(hostId: string, method: string, params: Object | null = null,
    onStart?: (cancel: () => void) => void, canSend?: () => boolean, mode?: 'noReplay',
    answering?: () => void): Promise<Object | null> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('offline');
    const request = client.wire.request(method, params);
    onStart?.((): void => client.cancelRequest(request.id));
    const update = await client.call(request, undefined, canSend, mode, undefined, undefined, answering);
    return update.result as Object | null;
  }

  async searchConversations(hostId: string, query: string): Promise<ConversationSearch> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('offline');
    const update = await client.call(client.wire.searchConversations(query));
    if (update.conversationSearch === undefined) throw new Error('Invalid conversation search response');
    return update.conversationSearch;
  }

  async searchRoutines(hostId: string): Promise<SearchRoutine[]> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('offline');
    const update = await client.call(client.wire.listRoutines());
    if (update.routines === undefined) throw new Error('Invalid routine search response');
    return update.routines;
  }

  get hasWorkspace(): boolean {
    return this.hosts.length > 0;
  }

  /** Whether no computer is paired. Those that could not be read are, and the tabs say so. */
  get nothingPaired(): boolean {
    return !this.hasWorkspace && !this.hostsUnread && this.unreadableHostIds.length === 0;
  }

  get showsOnboarding(): boolean {
    return !this.onboardingFinished && (this.nothingPaired || this.welcomeSteps[2] === 'computers');
  }

  rememberWelcomeSteps(steps: WelcomeStageStep[]): void {
    if (!IOS_PARITY_UI || this.onboardingFinished) return;
    const path = savedWelcomeSteps(steps);
    if (path === this.welcomeSteps.join(',')) return;
    this.welcomeSteps = path ? restoreWelcomeSteps(path) : [];
    if (path) writeAppearancePref(WELCOME_PATH_KEY, path);
    else deleteAppearancePref(WELCOME_PATH_KEY);
  }

  private finishPairingOnboarding(): void {
    // Account pairing returns to the list. Continue checks what the connected computer can offer.
    if (this.welcomeSteps[2] !== 'computers') this.finishOnboarding();
  }

  finishOnboarding(): void {
    this.onboardingFinished = true;
    if (this.welcomeSteps.length > 0) {
      this.welcomeSteps = [];
      deleteAppearancePref(WELCOME_PATH_KEY);
    }
    this.onServerChosen?.();
  }

  // Appearance preferences persisted in kettu-appearance (AppearancePrefs). Every setter writes
  // at once; loadAppearance restores them before the first frame.
  loadAppearance(): void {
    const prefs = loadAppearancePrefs();
    if (IOS_PARITY_UI && !this.onboardingFinished) {
      const path = restoreWelcomeSteps(loadStoredStringPref(WELCOME_PATH_KEY, ''));
      this.welcomeSteps = path.length > 1 ? path : [];
    }
    if (prefs.theme === 'light' || prefs.theme === 'dark') {
      this.themePreference = prefs.theme;
    }
    if (prefs.language === 'zh-CN' || prefs.language === 'en') {
      this.languagePreference = prefs.language;
    }
    this.applyPreferredSystemLanguage(this.languagePreference);
    setShownLanguage(this.effectiveAppLanguage());
    themeStore.refreshLanguage(this.effectiveAppLanguage());
    const steps = TEXT_SCALE_STEPS.length;
    // Following the system always draws at the neutral step; the fp scale carries the size alone.
    this.textSizeIndex = prefs.textSizeFollowsSystem ? 2 :
      Math.max(0, Math.min(steps - 1, Math.round(prefs.textSizeIndex)));
    this.textSizeFollowsSystem = prefs.textSizeFollowsSystem;
    this.reduceMotion = prefs.reduceMotion;
    this.planLimitDisplayMode = resolvePlanLimitDisplayMode(prefs.planLimitDisplayMode);
    this.returnToSend = prefs.returnToSend;
    this.restoreCacheNotices(prefs.cacheExpiryNotice, prefs.cacheDropNotice);
    this.runningSendMode = resolveRunningSendMode(prefs.runningSendMode);
    this.chosenDeviceName = loadPersistedDeviceName(this.deviceNameStorage(), this.defaultDeviceName());
    this.loadStarRecord();
    setTextSizePinned(!prefs.textSizeFollowsSystem);
    const savedFolds = loadHomeFolds();
    this.homeFolds = savedFolds;
    this.homeFoldOrder = Object.keys(savedFolds);
    const savedHostFilter = loadStoredStringPref(APPEARANCE_KEY_HOST_FILTER, '').trim();
    this.selectedHostId = savedHostFilter.length > 0 ? savedHostFilter : null;
    this.homeBotOrder = loadStoredStringPref(APPEARANCE_KEY_HOME_BOT_ORDER, '');
    this.botOrderUnsentHosts = loadStoredStringListPref(APPEARANCE_KEY_HOME_BOT_ORDER_UNSENT);
    this.hostOrder = loadStoredStringListPref(HOME_DISPLAY_STORAGE_KEYS.hostOrder);
    this.homeProjectStyle = parseHomeProjectStyle(
      loadStoredStringPref(HOME_DISPLAY_STORAGE_KEYS.projectStyle, IOS_PARITY_UI ? 'tree' : 'drilldown'),
    );
    this.homeProjectLayout = parseHomeProjectLayout(
      loadStoredStringPref(HOME_DISPLAY_STORAGE_KEYS.projectLayout, 'computer'),
    );
    this.homeProjectSort = parseHomeProjectSort(
      loadStoredStringPref(HOME_DISPLAY_STORAGE_KEYS.projectSort, 'custom'),
    );
    this.homeShowEmptyProjects = loadStoredBooleanPref(HOME_DISPLAY_STORAGE_KEYS.showEmptyProjects, true);
    this.homeShowBots = loadStoredOptionalBooleanPref(HOME_DISPLAY_STORAGE_KEYS.showBots);
    this.homeFlatProjectOrder = loadStoredStringListPref(HOME_DISPLAY_STORAGE_KEYS.flatProjectOrder);
    this.localBotPinnedKeys = loadStoredStringListPref('botsTabPinnedKeys');
    this.showFinishedSubagents = loadStoredBooleanPref(APPEARANCE_KEY_SHOW_FINISHED_SUBAGENTS, false);
    if (this.hosts.length > 1) {
      this.hosts = this.applyHostOrder(this.hosts);
    }
  }

  private applyHostOrder(list: HostSummary[]): HostSummary[] {
    return orderedBySequence(list, this.hostOrder, (h: HostSummary): string => h.id);
  }

  setHomeProjectStyle(style: HomeProjectStyle): void {
    if (this.homeProjectStyle === style) return;
    this.homeProjectStyle = style;
    if (!this.demoOnly) writeAppearancePref(HOME_DISPLAY_STORAGE_KEYS.projectStyle, style);
  }

  setHomeProjectLayout(layout: HomeProjectLayout): void {
    if (this.homeProjectLayout === layout) return;
    this.homeProjectLayout = layout;
    if (!this.demoOnly) writeAppearancePref(HOME_DISPLAY_STORAGE_KEYS.projectLayout, layout);
  }

  setHomeProjectSort(sort: HomeProjectSort): void {
    if (this.homeProjectSort === sort) return;
    this.homeProjectSort = sort;
    if (!this.demoOnly) writeAppearancePref(HOME_DISPLAY_STORAGE_KEYS.projectSort, sort);
  }

  setHomeShowEmptyProjects(show: boolean): void {
    if (this.homeShowEmptyProjects === show) return;
    this.homeShowEmptyProjects = show;
    if (!this.demoOnly) writeAppearancePref(HOME_DISPLAY_STORAGE_KEYS.showEmptyProjects, show);
  }

  setHomeShowBots(show: boolean): void {
    if (this.homeShowBots === show) return;
    this.homeShowBots = show;
    if (!this.demoOnly) writeAppearancePref(HOME_DISPLAY_STORAGE_KEYS.showBots, show);
  }

  moveHosts(fromIndex: number, toIndex: number): void {
    const shownIds: string[] = [];
    for (let i = 0; i < this.hosts.length; i++) {
      shownIds.push(this.hosts[i].id);
    }
    const nextOrder = moveSequence(fromIndex, toIndex, shownIds, this.hostOrder);
    this.hostOrder = nextOrder;
    if (!this.demoOnly) writeStoredStringListPref(HOME_DISPLAY_STORAGE_KEYS.hostOrder, nextOrder);
    this.hosts = this.applyHostOrder(this.hosts);
  }

  moveFlatProjects(shownIds: string[], fromIndex: number, toIndex: number): void {
    const nextOrder = moveSequence(fromIndex, toIndex, shownIds, this.homeFlatProjectOrder);
    this.homeFlatProjectOrder = nextOrder;
    if (!this.demoOnly) writeStoredStringListPref(HOME_DISPLAY_STORAGE_KEYS.flatProjectOrder, nextOrder);
  }

  seedFlatProjectOrder(shownIds: string[]): void {
    const nextOrder = seedSequence(shownIds, this.homeFlatProjectOrder);
    this.homeFlatProjectOrder = nextOrder;
    if (!this.demoOnly) writeStoredStringListPref(HOME_DISPLAY_STORAGE_KEYS.flatProjectOrder, nextOrder);
  }

  /** Shows a global dark-pill toast lifted above the bottom bar and floating RequestBar. */
  showToast(message: string, actionLabel: string = '', onAction?: () => void, icon: string = '', seconds: number = 4): void {
    showAppToast(message, actionLabel, onAction, icon, seconds);
  }

  private ensureBotActionGate(): ActionInFlightGate {
    if (this.botActionGate === null) {
      this.botActionGate = new ActionInFlightGate();
    }
    return this.botActionGate;
  }

  /** Whether a keyed Bot action is currently in flight (reads `botActionBusyTick` for ArkUI observation). */
  isBotActionBusy(key: string): boolean {
    return this.botActionBusyTick >= 0 && this.botActionGate !== null && this.botActionGate.isBusy(key);
  }

  /**
   * Runs one user-triggered Bot action with in-flight deduplication and localized failure reporting.
   * Returns `true` when the action succeeded, `false` when it failed or was skipped as a duplicate tap.
   */
  async runBotAction(
    key: string,
    failureLead: string,
    language: string,
    work: () => Promise<void>,
    onSuccess?: () => void,
  ): Promise<boolean> {
    const result = await this.ensureBotActionGate().run(
      key,
      work,
      (error: BotActionError): void => {
        const message = formatBotActionFailure(failureLead, error, language);
        this.showToast(message, '', undefined, 'alert', 4.5);
      },
      (): void => {
        this.botActionBusyTick += 1;
      },
    );
    if (result.status === 'ok') {
      onSuccess?.();
      return true;
    }
    return false;
  }

  /**
   * Serializes distinct Bot setting mutations sharing `queueKey` while still deduplicating
   * repeated taps on the same `actionKey`. `work` runs only when its turn arrives, so callers
   * read the latest `BotView` after earlier queued updates finish.
   */
  async runQueuedBotAction(
    queueKey: string,
    actionKey: string,
    failureLead: string,
    language: string,
    work: () => Promise<void>,
    onSuccess?: () => void,
  ): Promise<boolean> {
    const result = await this.ensureBotActionGate().runQueued(
      queueKey,
      actionKey,
      work,
      (error: BotActionError): void => {
        const message = formatBotActionFailure(failureLead, error, language);
        this.showToast(message, '', undefined, 'alert', 4.5);
      },
      (): void => {
        this.botActionBusyTick += 1;
      },
    );
    if (result.status === 'ok') {
      onSuccess?.();
      return true;
    }
    return false;
  }

  /**
   * Runs a batch of Bot actions under one deduplication key and reports a single counted toast
   * if one or more items fail.
   */
  async runBotBatchAction<T>(
    key: string,
    items: T[],
    oneFailureLead: string,
    manyFailureLead: string,
    language: string,
    work: (item: T) => Promise<void>,
    weightOf?: (item: T) => number,
  ): Promise<BotBatchOutcome> {
    const outcome = await this.ensureBotActionGate().runBatch(
      key,
      items,
      work,
      weightOf,
      (): void => {
        this.botActionBusyTick += 1;
      },
    );
    if (!outcome.skipped && outcome.failed > 0) {
      const message = formatBotBatchFailure(
        outcome.failed,
        oneFailureLead,
        manyFailureLead,
        outcome.firstError,
        language,
      );
      this.showToast(message, '', undefined, 'alert', 4.5);
    }
    return outcome;
  }

  /** Pauses or resumes a Bot with deduplication and clear failure wording stating the real state. */
  toggleBotPausedAction(hostId: string, botId: string, paused: boolean, language: string): Promise<boolean> {
    return this.runBotAction(
      botPauseActionKey(hostId, botId),
      botActionFailedLead(paused ? 'bot_pause' : 'bot_resume', language),
      language,
      async (): Promise<void> => {
        await this.setBotPaused(hostId, botId, paused);
      },
    );
  }

  /** Restores an archived Bot chat with deduplication and failure reporting (safe after the sheet/page closes). */
  restoreBotChatAction(hostId: string, botId: string, chatId: string, language: string): Promise<boolean> {
    return this.runBotAction(
      botRestoreChatActionKey(hostId, botId, chatId),
      botActionFailedLead('bot_restore_chat', language),
      language,
      async (): Promise<void> => {
        await this.restoreBotChat(hostId, botId, chatId);
      },
    );
  }

  /** Unarchives dismissed Bot tasks with deduplication and failure reporting (safe after the sheet closes). */
  unarchiveBotRequestsAction(hostId: string, requestIds: string[], language: string): Promise<boolean> {
    return this.runBotAction(
      botUnarchiveTasksActionKey(hostId, requestIds),
      botActionFailedLead('bot_unarchive_tasks', language, '', requestIds.length),
      language,
      async (): Promise<void> => {
        await this.unarchiveBotRequests(hostId, requestIds);
      },
    );
  }

  /** Prompts the user with the global external-link confirmation sheet before opening an http(s) URL. */
  requestOpenExternalLink(url: string): boolean {
    return askLinkConfirmation(url);
  }

  /** Selects a computer scope (`null` = All computers), persists it, and returns true if the host needs a Kettu update. */
  pickComputer(hostId: string | null): boolean {
    this.selectedHostId = hostId;
    if (!this.demoOnly) writeAppearancePref(APPEARANCE_KEY_HOST_FILTER, hostId ?? '');
    this.updateUsageHosts();
    if (hostId === null) return false;
    const host = this.hostById(hostId);
    return host?.connectionReason === 'update_host';
  }

  /** Moves a Bot tile on Home. */
  moveHomeBot(botKey: string, delta: number, visibleKeys: string[]): void {
    const from = visibleKeys.indexOf(botKey);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= visibleKeys.length) return;
    this.placeHomeBot(botKey, visibleKeys[to], visibleKeys);
  }

  moveHomeBotByIndex(fromIndex: number, toIndex: number, visibleKeys: string[]): void {
    if (fromIndex < 0 || fromIndex >= visibleKeys.length) return;
    const clampedTo = Math.max(0, Math.min(toIndex, visibleKeys.length - 1));
    if (fromIndex === clampedTo) return;
    this.placeHomeBot(visibleKeys[fromIndex], visibleKeys[clampedTo], visibleKeys);
  }

  // Saves this device's own order, and tells the Bot's computer when its own Bots changed places in it.
  private placeHomeBot(botKey: string, targetKey: string, visibleKeys: string[]): void {
    const nextOrder = moveHomeBotOrder(botKey, targetKey, visibleKeys, this.homeBotOrder);
    if (nextOrder === undefined) return;
    this.homeBotOrder = nextOrder;
    writeAppearancePref(APPEARANCE_KEY_HOME_BOT_ORDER, nextOrder);
    const moved = this.bots.find((b: BotView): boolean => homeBotOrderId(b.hostId, b.id) === botKey);
    if (moved === undefined) return;
    const shown = visibleKeys.filter((key: string): boolean => key.startsWith(moved.hostId + '/'));
    const ids = this.ownBotOrder(moved.hostId, nextOrder);
    if (ids.map((id: string): string => homeBotOrderId(moved.hostId, id)).join('\n') === shown.join('\n')) return;
    this.setBotOrder(moved.hostId, ids);
  }

  setRequestBarHeight(height: number): void {
    const clamped = Math.max(0, Math.round(height));
    if (this.requestBarHeight !== clamped) {
      this.requestBarHeight = clamped;
    }
  }

  /** Updates local Dust-Dissolve hide lists so rows vanish smoothly after particle sweep before/during RPC commit. */
  private syncDustHiddenLists(): void {
    // Keep the live summaries intact. A refused archive only removes its own reason to hide a row.
    this.dustHiddenSessionIds = Array.from(this.dustHeldSessionIds).concat(Array.from(this.sessionArchives.keys()));
    this.dustHiddenTaskIds = Array.from(this.dustHeldTaskIds);
  }

  holdDeleteSession(fullSessionId: string): void {
    this.dustHeldSessionIds.add(fullSessionId);
    this.syncDustHiddenLists();
  }

  commitDeleteSession(fullSessionId: string): void {
    this.dustHeldSessionIds.delete(fullSessionId);
    this.sessions = this.sessions.filter((s: SessionSummary): boolean => s.id !== fullSessionId);
    this.onSessionCardChange?.();
    this.subSessions = this.subSessions.filter((s: SessionSummary): boolean => s.id !== fullSessionId);
    this.archivedSessions = this.archivedSessions.filter((s: SessionSummary): boolean => s.id !== fullSessionId);
    this.syncDustHiddenLists();
  }

  rollbackDeleteSession(fullSessionId: string): void {
    this.dustHeldSessionIds.delete(fullSessionId);
    this.syncDustHiddenLists();
  }

  holdDeleteTask(hostId: string, taskId: string): void {
    this.dustHeldTaskIds.add(`${hostId}/task/${taskId}`);
    this.syncDustHiddenLists();
  }

  commitDeleteTask(hostId: string, taskId: string): void {
    this.dustHeldTaskIds.delete(`${hostId}/task/${taskId}`);
    this.removeTaskLocal(hostId, taskId);
    this.syncDustHiddenLists();
  }

  rollbackDeleteTask(hostId: string, taskId: string): void {
    this.dustHeldTaskIds.delete(`${hostId}/task/${taskId}`);
    this.syncDustHiddenLists();
  }

  // Observe the existing reads only. An older completion must not clear a failure
  // or capability result from a different connection or a newer request.
  private trackHomeList(id: string, client: HostSessions, list: HomeListName): (state: HomeListState) => void {
    if (!IOS_PARITY_UI) return () => {};
    const key = id + '/' + list;
    const request = ++this.listReadSequence;
    const generation = this.hostConnectionGeneration(id);
    this.homeListRequests.set(key, request);
    if (!this.homeListReads[key] || this.homeListReads[key] === 'failed') {
      this.homeListReads = recordSet(this.homeListReads, key, 'reading');
    }
    return (state: HomeListState): void => {
      if (this.homeListRequests.get(key) !== request || this.clients.get(id) !== client ||
        generation !== this.hostConnectionGeneration(id)) return;
      this.homeListRequests.delete(key);
      if (this.homeListReads[key] !== state) this.homeListReads = recordSet(this.homeListReads, key, state);
    };
  }

  private markListRead(hostId: string, list: 'tasks' | 'routines' | 'bots'): void {
    this.listsRead.add(`${hostId}/${list}`);
    this.scheduleNotificationSync();
  }

  /**
   * Whether this phone knows by now what waits where a notification points: each computer that tells is
   * connected and has been read, or is no longer paired. `items` is what waits as far as it is known.
   */
  waitsKnown(place: WaitingPlace, items: NeedItem[]): boolean {
    if (!this.pairedHostsRead || this.pendingAskNeedsDrain) return false;
    for (const hostId of place.hostIds) {
      if (this.unreadableHostIds.includes(hostId)) return false;
      if (!this.savedHosts.has(hostId)) continue;
      if (!this.hostOnline(hostId) || this.listRequests.get(hostId) !== 0) return false;
      for (const list of ['tasks', 'routines', 'bots']) {
        if (!this.listsRead.has(`${hostId}/${list}`)) return false;
      }
    }
    if (place.sessionId.length === 0) return true;
    // The sessions of a task's steps are read one task at a time.
    const listed = this.findSession(place.sessionId) !== undefined;
    if (!listed && this.tasks.some((task: TaskSummary): boolean => task.steps.some((step: TaskStepSummary): boolean =>
      `${task.hostId}/${step.sessionId ?? ''}` === place.sessionId))) return false;
    if (!items.some((item: NeedItem): boolean => item.sessionId === place.sessionId)) return true;
    const asks = this.pendingAsksBySession[place.sessionId];
    return asks !== undefined && !asks.loading && asks.failure === undefined;
  }

  /** App-wide RequestStore: every pending request across all (or specified) paired hosts. */
  globalNeedItems(hostIds?: string[]): NeedItem[] {
    let cachedSnapshots: BotHomeHostSnapshot[] | undefined = undefined;
    const getSnapshots: BotHomeHostSnapshotProvider = (): ReadonlyArray<BotHomeHostSnapshot> => {
      if (cachedSnapshots === undefined) {
        cachedSnapshots = this.botHomeHostSnapshots();
      }
      return cachedSnapshots;
    };
    return buildGlobalNeedItems({
      hosts: this.hosts,
      hostOnline: (id: string): boolean => this.hostOnline(id),
      sessions: this.sessions,
      subSessions: this.subSessions,
      tasks: this.tasks,
      taskSessions: this.taskSessions,
      bots: this.bots,
      botRequests: this.botRequests,
      botSessions: this.botSessions,
      routines: this.routines,
      pendingAsks: this.currentPendingAsks(),
      hostIds,
      botHomeHostSnapshots: getSnapshots,
    });
  }

  /** Counts Ready to deliver items across all paired hosts (legacy helper; badge strictly uses blocking). */
  overviewReadyCount(): number {
    const combinedSessions = this.sessions.concat(this.subSessions);
    const groups = buildHomeGroups(combinedSessions, this.tasks, this.taskSessions, null, this.hostProjectsByHost, this.unlistedSessions());
    const allNodes = groups.needsYou.concat(groups.running).concat(groups.recent);
    return countOverviewReady(allNodes);
  }

  /** Strictly counts blocking items only for the orange Overview badge. */
  overviewBlockingBadgeCount(): number {
    return this.globalNeedItems().length;
  }

  // Paired computers can have identical message IDs, senders and session IDs.
  private isAgentInboxMethodUnsupported(err: Object | null | undefined): boolean {
    if (err instanceof HostCallError) {
      return isUnsupportedAgentInboxRpcError(err.code, err.message);
    }
    const msg = (err as Error)?.message ?? '';
    return isUnsupportedAgentInboxRpcError('', msg);
  }

  private async fetchHostAgentInbox(hid: string): Promise<void> {
    if (this.agentInboxUnsupportedHosts.has(hid)) return;
    const client = this.clients.get(hid);
    if (client === undefined || !this.hostOnline(hid)) return;
    const owner = this.hostWriteOwner(hid);
    const before = this.agentInboxState;
    const current = (): boolean => {
      if (!owner() || before.loadedHosts[hid] !== this.agentInboxState.loadedHosts[hid] ||
        before.mutedByHost?.get(hid) !== this.agentInboxState.mutedByHost?.get(hid)) return false;
      for (const row of Object.values(before.byKey)) {
        if (row.hostId === hid && this.agentInboxState.byKey[row.key] !== row) return false;
      }
      return !Object.values(this.agentInboxState.byKey).some(row => row.hostId === hid && !before.byKey[row.key]);
    };
    try {
      const res = await client.call(client.wire.listAgentInbox('all'));
      if (!current() || res.agentInboxItems === undefined) return;
      this.agentInboxState = applyAgentInboxList(this.agentInboxState, hid, res.agentInboxItems, res.agentInboxMuted);
      this.agentInboxRevision++;
    } catch (err) {
      if (current() && this.isAgentInboxMethodUnsupported(err as Object)) {
        this.agentInboxUnsupportedHosts.add(hid);
        this.agentInboxState = applyAgentInboxList(this.agentInboxState, hid, []);
        this.agentInboxRevision++;
      }
    }
  }

  /** Loads `agentInbox.list` for one host (or every online paired host when `hostId` is null/undefined). */
  async refreshAgentInbox(hostId?: string | null): Promise<void> {
    const targets: string[] = [];
    if (hostId !== undefined && hostId !== null && hostId.length > 0) {
      targets.push(hostId);
    } else {
      for (let i = 0; i < this.hosts.length; i++) {
        if (this.hostOnline(this.hosts[i].id)) {
          targets.push(this.hosts[i].id);
        }
      }
    }
    const tasks: Promise<void>[] = [];
    for (let i = 0; i < targets.length; i++) {
      tasks.push(this.fetchHostAgentInbox(targets[i]));
    }
    await Promise.allSettled(tasks);
  }

  openAgentInboxItems(hostId?: string | null, nowMs: number = Date.now()): ScopedAgentInboxItem[] {
    const _rev = this.agentInboxRevision;
    void _rev;
    return selectOpenAgentInboxItems(this.agentInboxState, nowMs, hostId);
  }

  doneAgentInboxItems(hostId?: string | null): ScopedAgentInboxItem[] {
    const _rev = this.agentInboxRevision;
    void _rev;
    return selectDoneAgentInboxItems(this.agentInboxState, hostId);
  }

  unreadAgentInboxCount(hostId?: string | null): number {
    const _rev = this.agentInboxRevision;
    void _rev;
    return countUnreadOpenAgentInbox(this.agentInboxState, hostId);
  }

  inboxThreads(): InboxSenderThread[] {
    const state = this.agentInboxState;
    const archivedTasks = new Set<string>();
    const bySession = new Map<string, string>();
    for (const task of this.tasks) {
      if (task.archivedAt !== undefined) archivedTasks.add(task.hostId + '/' + task.id);
      for (const step of task.steps ?? []) {
        for (const sid of taskStepSessions(step)) bySession.set(task.hostId + '/' + sid, task.id);
      }
    }
    return inboxSenderThreads(Object.values(state.byKey), state.mutedByHost,
      (hostId, sessionId) => this.isSessionArchived(hostId + '/' + sessionId),
      (hostId, taskId) => archivedTasks.has(hostId + '/' + taskId),
      (hostId, sessionId) => this.findSession(hostId + '/' + sessionId)?.task?.taskId ??
        bySession.get(hostId + '/' + sessionId));
  }

  async markInboxThread(thread: InboxSenderThread, unread: boolean): Promise<boolean> {
    const items = unread ? [thread.latest] : thread.allItems.filter(item => item.unread);
    const results = await Promise.all(items.map(item =>
      this.markAgentInboxRead(thread.hostId, item.id, unread, item)));
    return results.every(ok => ok);
  }

  private inboxSenderGuard(thread: InboxSenderThread): () => boolean {
    const id = thread.hostId;
    if (!thread.supportsSenderActions || !this.clients.has(id) || !this.hostOnline(id)) return () => false;
    const active = this.hostWriteGuard(id);
    const scope = this.overviewResolutionScope(id);
    const current = (): boolean => active() && this.overviewResolutionScope(id) === scope && this.inboxThreads().some(row =>
      row.id === thread.id && row.supportsSenderActions && row.latest.id === thread.latest.id &&
      row.isMuted === thread.isMuted);
    return current;
  }

  async changeInboxSender(thread: InboxSenderThread, action: 'mute' | 'unmute'): Promise<boolean> {
    const current = this.inboxSenderGuard(thread);
    if (!current()) return false;
    const id = thread.hostId;
    try {
      const raw = await this.requestHost(id, 'agentInbox.mute', buildAgentInboxMuteParams(thread.sender, action === 'mute'),
        undefined, current, 'noReplay');
      if (!current()) return false;
      const muted = parseAgentInboxListResponse(raw).muted;
      if (!muted) return false;
      this.agentInboxState = applyAgentInboxEvent(this.agentInboxState, id, { muted });
      this.agentInboxRevision++;
      return true;
    } catch {
      return false;
    }
  }

  async removeInboxSender(thread: InboxSenderThread): Promise<(() => Promise<boolean>) | undefined> {
    const current = this.inboxSenderGuard(thread);
    if (!current()) return undefined;
    const id = thread.hostId;
    const owner = this.hostWriteGuard(id);
    const scope = this.overviewResolutionScope(id);
    const active = (): boolean => owner() && this.overviewResolutionScope(id) === scope;
    const snapshot = this.inboxThreads().find(row => row.id === thread.id);
    if (!snapshot) return undefined;
    try {
      const raw = parseAgentInboxRemoveSenderResult(await this.requestHost(id, 'agentInbox.removeSender',
        buildAgentInboxRemoveSenderParams(thread.sender), undefined, current, 'noReplay'));
      if (!active() || !raw || !raw.removedIds.length) return undefined;
      const removed = new Set<string>(raw.removedIds);
      const until = raw.undoUntil;
      for (const item of snapshot.allItems) {
        if (removed.has(item.id) && this.agentInboxState.byKey[id + '/' + item.id]?.item === item) {
          this.agentInboxState = applyAgentInboxEvent(this.agentInboxState, id, { removedId: item.id });
        }
      }
      this.agentInboxRevision++;
      let used = false;
      return async (): Promise<boolean> => {
        const valid = (): boolean => active() && this.hostClockNow(id) < until;
        if (used || !valid()) return false;
        used = true;
        try {
          const restored = await this.requestHost(id, 'agentInbox.restoreSender',
            buildAgentInboxRestoreSenderParams(thread.sender), undefined, valid, 'noReplay');
          if (!active()) return false;
          const items = parseAgentInboxListResponse(restored).items;
          if (items.length === 0 || items.some(item => {
            const sender = resolvedInboxSender(item);
            return !removed.has(item.id) || sender.kind !== thread.sender.kind || sender.id !== thread.sender.id;
          })) return false;
          for (const item of items) {
            if (!this.agentInboxState.byKey[id + '/' + item.id]) {
              this.agentInboxState = applyAgentInboxEvent(this.agentInboxState, id, { item });
            }
          }
          this.agentInboxRevision++;
          return true;
        } catch {
          return false;
        }
      };
    } catch {
      return undefined;
    }
  }

  pendingBotDeliveries(hostId?: string | null): BotRequest[] {
    return selectPendingBotWorktreeDeliveries(this.botRequests, hostId);
  }

  private putInboxItem(hostId: string, item: AgentInboxItem): void {
    this.agentInboxState = applyAgentInboxEvent(this.agentInboxState, hostId, { item });
    this.agentInboxRevision++;
  }

  /** A receipt or rollback can replace only the item this write left on the original pairing. */
  private beginAgentInboxWrite(hostId: string, original: AgentInboxItem, optimistic?: AgentInboxItem): () => boolean {
    const owner = this.hostWriteOwner(hostId);
    const pairing = this.hostPairingKey(hostId);
    const key = hostId + '/' + original.id;
    if (optimistic !== undefined) this.putInboxItem(hostId, optimistic);
    return (): boolean => owner() && this.hostPairingKey(hostId) === pairing &&
      this.agentInboxState.byKey[key]?.item === (optimistic ?? original);
  }

  async answerAgentInbox(
    hostId: string,
    id: string,
    answer: AgentInboxAnswer,
    label?: string,
    check?: AnswerCheck,
  ): Promise<AgentInboxItem> {
    const client = this.requireHostClient(hostId);
    const key = hostId + '/' + id;
    const prev = this.agentInboxState.byKey[key]?.item;
    if (!prev || prev.status !== 'open') throw new AnswerNotShown('Item changed');
    const writeKey = JSON.stringify([this.overviewResolutionScope(hostId), key]);
    if (this.inboxWrites.has(writeKey)) throw new AnswerNotShown('Already sending');
    const unlocked = this.hostWriteGuard(hostId);
    const optimistic = cloneAgentInboxItemAnswered(prev, answer, Date.now(), label);
    check?.(id);
    this.inboxWrites.add(writeKey);
    const current = this.beginAgentInboxWrite(hostId, prev, optimistic);
    const valid = (): boolean => {
      if (!unlocked() || !current()) return false;
      try {
        check?.(id);
        return true;
      } catch {
        return false;
      }
    };
    try {
      const send = (): Promise<LiveSessionUpdate> => client.call(
        answer === 'archive' ? client.wire.archiveAgentInbox(id) : client.wire.answerAgentInbox(id, answer, label),
        undefined, valid, 'noReplay');
      let res: LiveSessionUpdate;
      try {
        res = await send();
      } catch (err) {
        if (answer === 'archive' || !this.canRestoreInboxSession(hostId, prev, err as Error) || !valid()) throw err as Error;
        await client.call(client.wire.unarchiveSession(prev.sessionId), undefined, valid, 'noReplay');
        if (!valid()) throw new AnswerNotShown('Item changed');
        res = await send();
      }
      const receipt = res.agentInboxItem;
      if (!receipt || receipt.id !== id || receipt.sessionId !== prev.sessionId || receipt.status === 'open') {
        throw new Error('Missing answered inbox item');
      }
      if (current()) this.putInboxItem(hostId, receipt);
      return receipt;
    } catch (caught) {
      if (current()) this.putInboxItem(hostId, prev);
      throw caught as Error;
    } finally {
      this.inboxWrites.delete(writeKey);
    }
  }

  private canRestoreInboxSession(hostId: string, item: AgentInboxItem, error: Error): boolean {
    if (!(error instanceof HostCallError) || !item.sessionId) return false;
    if (!item.sessionArchived && !this.isSessionArchived(hostId + '/' + item.sessionId)) return false;
    return shouldFallbackLegacyUnarchive(error.code, error.hostText);
  }

  // A follow-up to a finished message goes to its session, never to another open item.
  async replyToCompletedInbox(hostId: string, id: string, text: string, check: AnswerCheck): Promise<void> {
    const client = this.requireHostClient(hostId);
    const key = hostId + '/' + id;
    const item = this.agentInboxState.byKey[key]?.item;
    if (!item || item.status !== 'done' || !text.trim() || !item.sessionId) throw new AnswerNotShown('Item changed');
    const owner = this.hostWriteGuard(hostId);
    const current = (): boolean => {
      if (!owner() || this.agentInboxState.byKey[key]?.item !== item) return false;
      try {
        check(id);
        return true;
      } catch {
        return false;
      }
    };
    const writeKey = JSON.stringify([this.overviewResolutionScope(hostId), key]);
    if (!current() || this.inboxWrites.has(writeKey)) throw new AnswerNotShown('Item changed');
    this.inboxWrites.add(writeKey);
    try {
      const restore = item.sessionArchived === true || this.isSessionArchived(hostId + '/' + item.sessionId);
      await this.sendOnce(hostId, 'inbox', item.sessionId, [this.overviewResolutionScope(hostId), id, text],
        async (requestId: string): Promise<void> => {
          const send = (unarchive: boolean): Promise<LiveSessionUpdate> => {
            const request = client.wire.queueText(item.sessionId, text, [], [], requestId);
            if (unarchive && request.params) request.params['unarchive'] = true;
            return client.call(request, undefined, current, 'noReplay');
          };
          try {
            await send(restore);
          } catch (err) {
            if (!this.canRestoreInboxSession(hostId, item, err as Error) || !current()) throw err as Error;
            await client.call(client.wire.unarchiveSession(item.sessionId), undefined, current, 'noReplay');
            if (!current()) throw new AnswerNotShown('Item changed');
            await send(false);
          }
        });
      if (owner() && this.agentInboxState.byKey[key]?.item.createdAt === item.createdAt) {
        const replyKey = key + '/' + item.createdAt;
        const replies = this.inboxReplies.get(replyKey) ?? [];
        this.inboxReplies.set(replyKey, replies.concat([text]));
        this.agentInboxRevision++;
      }
    } finally {
      this.inboxWrites.delete(writeKey);
    }
  }

  async markAgentInboxRead(hostId: string, id: string, unread: boolean = false,
    expected?: AgentInboxItem): Promise<boolean> {
    const key = hostId + '/' + id;
    const prev = this.agentInboxState.byKey[key]?.item;
    if (!prev || this.agentInboxUnsupportedHosts.has(hostId)) return false;
    if (expected && (prev.createdAt !== expected.createdAt || prev.sessionId !== expected.sessionId ||
      prev.title !== expected.title || prev.context !== expected.context)) return false;
    if (prev.unread === unread) return true;
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) return false;
    const active = this.hostWriteGuard(hostId);
    const read = cloneAgentInboxItemRead(prev, unread);
    const current = this.beginAgentInboxWrite(hostId, prev, expected ? undefined : read);
    try {
      const res = await client.call(client.wire.markAgentInboxRead(id, unread), undefined,
        (): boolean => active() && current(), 'noReplay');
      if (!current()) return active() && this.agentInboxState.byKey[key]?.item.unread === unread;
      const receipt = res.agentInboxItem;
      if (receipt?.id !== id || receipt.sessionId !== prev.sessionId || receipt.unread !== unread) {
        throw new Error('Missing read receipt');
      }
      if (expected && !active()) return false;
      this.putInboxItem(hostId, expected ? read : receipt);
      return true;
    } catch {
      if (!expected && current()) this.putInboxItem(hostId, prev);
      return false;
    }
  }

  async markAllAgentInboxRead(hostId?: string | null, current?: () => boolean): Promise<'read' | 'failed' | 'unsupported' | 'empty'> {
    const before = this.agentInboxState;
    const outcome = applyAgentInboxMarkAllRead(this.agentInboxState, hostId);
    if (outcome.affectedHosts.length === 0) return 'empty';
    // The overview reports each computer separately. Keep unread items until that computer confirms.
    if (current !== undefined) {
      if (!hostId || !current()) return 'failed';
      if (this.agentInboxUnsupportedHosts.has(hostId)) return 'unsupported';
      const client = this.clients.get(hostId);
      if (!client || !this.hostOnline(hostId)) return 'failed';
      try {
        const reply = await client.call(client.wire.markAllAgentInboxRead(), undefined, current, 'noReplay');
        if (!current() || this.clients.get(hostId) !== client || reply.agentInboxCount === undefined) return 'failed';
      } catch (err) {
        return this.isAgentInboxMethodUnsupported(err as Object) ? 'unsupported' : 'failed';
      }
      // A message that arrived or changed during the write retains its newer state.
      const latest = this.agentInboxState;
      const byKey: Record<string, ScopedAgentInboxItem> = {};
      for (const key of Object.keys(latest.byKey)) {
        const row = latest.byKey[key];
        byKey[key] = row === before.byKey[key] ? outcome.state.byKey[key] : row;
      }
      this.agentInboxState = { byKey, loadedHosts: latest.loadedHosts, mutedByHost: latest.mutedByHost };
      this.agentInboxRevision++;
      return 'read';
    }
    this.agentInboxState = outcome.state;
    this.agentInboxRevision++;
    const failedHosts: string[] = [];
    for (let i = 0; i < outcome.affectedHosts.length; i++) {
      const hid = outcome.affectedHosts[i];
      if (this.agentInboxUnsupportedHosts.has(hid)) continue;
      const client = this.clients.get(hid);
      if (client === undefined || !this.hostOnline(hid)) continue;
      try {
        await client.call(client.wire.markAllAgentInboxRead());
      } catch (err) {
        if (!this.isAgentInboxMethodUnsupported(err as Object)) {
          failedHosts.push(hid);
        }
      }
    }
    for (let i = 0; i < failedHosts.length; i++) {
      void this.refreshAgentInbox(failedHosts[i]);
    }
    return failedHosts.length ? 'failed' : 'read';
  }

  async laterAgentInbox(hostId: string, id: string, until?: number, check?: AnswerCheck): Promise<AgentInboxItem> {
    return this.updateInboxItem(hostId, id, false, check, until);
  }

  async reopenAgentInbox(hostId: string, id: string, check?: AnswerCheck): Promise<AgentInboxItem> {
    return this.updateInboxItem(hostId, id, true, check);
  }

  private async updateInboxItem(hostId: string, id: string, reopen: boolean, check?: AnswerCheck,
    until?: number): Promise<AgentInboxItem> {
    const client = this.requireHostClient(hostId);
    const key = hostId + '/' + id;
    const prev = this.agentInboxState.byKey[key]?.item;
    if (!prev || prev.status !== (reopen ? 'done' : 'open')) throw new AnswerNotShown('Item changed');
    const owner = this.hostWriteGuard(hostId);
    if (!owner()) throw new AnswerNotShown('Item changed');
    check?.(id);
    // A detail or undo callback rechecks the original message until the frame is sent.
    const now = Date.now();
    const optimistic = check ? undefined : (reopen ? cloneAgentInboxItemReopened(prev, now)
      : cloneAgentInboxItemLater(prev, until ?? now + AGENT_INBOX_DEFAULT_LATER_MS, now));
    const same = this.beginAgentInboxWrite(hostId, prev, optimistic);
    const current = (): boolean => {
      if (!owner() || !same()) return false;
      try {
        check?.(id);
        return true;
      } catch {
        return false;
      }
    };
    try {
      const request = reopen ? client.wire.reopenAgentInbox(id) : client.wire.laterAgentInbox(id, until);
      const res = await client.call(request, undefined, current, 'noReplay');
      if (res.agentInboxItem?.id !== id || res.agentInboxItem.sessionId !== prev.sessionId) {
        throw new Error('Missing inbox item');
      }
      if (current()) this.putInboxItem(hostId, res.agentInboxItem);
      return res.agentInboxItem;
    } catch (err) {
      if (optimistic && same()) this.putInboxItem(hostId, prev);
      throw err as Error;
    }
  }

  async archiveAgentInbox(hostId: string, id: string, check?: AnswerCheck): Promise<AgentInboxItem> {
    return this.answerAgentInbox(hostId, id, 'archive', 'Archived', check);
  }

  deferOverviewItem(key: string): void {
    this.overviewDeferredAt = recordSet(this.overviewDeferredAt, key, Date.now());
  }

  // Old menus and queued input must not target a matching host ID on another server.
  get hostViewScope(): string {
    return JSON.stringify([this.workflowOwner(), this.accountConnectionEpoch, this.hostGeneration]);
  }

  // Capture this with the request. A new connection to the same pairing keeps its history.
  overviewResolutionScope(hostId: string): string {
    const account = this.savedHosts.get(hostId)?.account;
    if (!this.hasPairedHost(hostId) || (account && account !== this.signedInAccount)) return '';
    return JSON.stringify([this.hostViewScope, this.hostPairingKey(hostId)]);
  }

  isCurrentOverviewResolution(target: OverviewResolutionTarget): boolean {
    return !!target.resolutionScope && target.resolutionScope === this.overviewResolutionScope(target.hostId);
  }

  get overviewResolvedRecords(): OverviewResolvedRecord[] {
    return this.resolvedRequests.filter(record => this.isCurrentOverviewResolution(record));
  }

  private forgetRequestScope(hostId?: string): void {
    const prefix = hostId === undefined ? '' : hostId + '/';
    for (const key of this.linkAnswers.keys()) {
      const link = this.linkAnswers.get(key);
      if (key.startsWith(prefix) || link?.recipient.startsWith(prefix)) this.linkAnswers.delete(key);
    }
    for (const key of this.inboxReplies.keys()) {
      if (key.startsWith(prefix)) this.inboxReplies.delete(key);
    }
    for (const key of this.inboxNotes.keys()) {
      if (key.startsWith(prefix)) this.inboxNotes.delete(key);
    }
    this.resolvedRequests = hostId === undefined ? [] : this.resolvedRequests.filter(record => record.hostId !== hostId);
    this.pendingAsksBySession = hostId === undefined ? {} : recordDropPrefix(this.pendingAsksBySession, prefix);
    for (const id of this.pendingAskInFlight.keys()) {
      if (id.startsWith(prefix)) this.pendingAskInFlight.delete(id);
    }
    // A still-open thread can outlive the account or pairing that supplied its requests.
    for (const id of Object.keys(this.threads)) {
      if (id.startsWith(prefix)) this.staleAskThreads.add(this.threads[id]);
    }
  }

  private pendingAskScope(id: string): string {
    return this.overviewResolutionScope(id.substring(0, id.indexOf('/')));
  }

  private currentPendingAsks(): Record<string, PendingSessionAskState> {
    const result: Record<string, PendingSessionAskState> = {};
    for (const id of Object.keys(this.pendingAsksBySession)) {
      const state = this.pendingAsksBySession[id];
      if (state.resolutionScope && state.resolutionScope === this.pendingAskScope(id)) result[id] = state;
    }
    return result;
  }

  recordOverviewResolved(record: OverviewResolvedRecord): void {
    if (!this.isCurrentOverviewResolution(record)) return;
    const filtered = this.resolvedRequests.filter(
      (item: OverviewResolvedRecord): boolean => item.hostId !== record.hostId || item.key !== record.key,
    );
    const next = [record].concat(filtered);
    this.resolvedRequests = next.length > 100 ? next.slice(0, 100) : next;
  }

  dismissOverviewAlert(id: string): void {
    if (id.length === 0 || this.overviewDismissedAlerts.includes(id)) return;
    this.overviewDismissedAlerts = this.overviewDismissedAlerts.concat([id]);
  }

  isOverviewAlertDismissed(id: string): boolean {
    return this.overviewDismissedAlerts.includes(id);
  }

  /** Ensures plan-limit readings are primed for Overview alerts and the Panorama quota ring. */
  ensureOverviewUsageLimits(): void {
    const feed = this.ensureUsageLimitsFeed();
    const all = this.allUsageHosts();
    const selected = this.usageHosts().map((h: UsageHost): string => h.id);
    feed.updateHosts(all, selected);
    for (let i = 0; i < all.length; i++) {
      if (all[i].online) {
        feed.ensureHostAgents(all[i].id);
      }
    }
  }

  requestSheetKey(hostId: string, id: string): string {
    return hostId.length + ':' + hostId + id;
  }

  /** Opens the shared RequestSheet modal optionally focused on a specific Inbox request and filter. */
  openRequestSheet(
    startItemId: string = '',
    scopeHostId: string | null = null,
    filter: InboxNeedFilter = 'all',
    group?: NeedItem[],
  ): void {
    // Keep only the identities shown on the overview. The pager reads live contents and answers.
    if (IOS_PARITY_UI) this.requestSheetVisit++;
    this.requestSheetGroup = group ? new Set<string>(group.map((item: NeedItem): string =>
      this.requestSheetKey(item.hostId, item.id))) : null;
    this.requestSheetStartId = startItemId;
    this.requestSheetScopeHostId = scopeHostId;
    this.requestSheetFilter = filter;
    this.requestSheetOpen = true;
    this.requestsCameUp();
  }

  /** Closes the shared RequestSheet modal and resets its Inbox targeting state. */
  closeRequestSheet(): void {
    this.requestSheetOpen = false;
    this.requestSheetStartId = '';
    this.requestSheetScopeHostId = null;
    this.requestSheetGroup = null;
    this.requestSheetFilter = 'all';
  }

  /** A page that shows the waiting requests came up: they are read again, and what is shown stays meanwhile. */
  requestsCameUp(fullSessionId?: string): void {
    if (fullSessionId !== undefined) {
      this.requestsMayDiffer(fullSessionId);
      return;
    }
    this.requestRounds.nextAll();
    this.refreshPendingAsks();
  }

  /** The requests of a session may be others than those read before, though nothing in the lists says so. */
  private requestsMayDiffer(fullSessionId: string): void {
    this.requestRounds.next(fullSessionId);
    this.refreshPendingAsks([fullSessionId]);
  }

  /** Fetches exact pending requests for waiting sessions via `sessions.requests` (with `sessions.snapshot` fallback). */
  refreshPendingAsks(targetSessionIds?: string[], force: boolean = false): void {
    const candidates: SessionSummary[] = [];
    const seen = new Set<string>();
    const addCandidate = (s: SessionSummary): void => {
      if (seen.has(s.id)) return;
      if (targetSessionIds !== undefined && !targetSessionIds.includes(s.id)) return;
      if (!isSessionPending(s)) return;
      seen.add(s.id);
      candidates.push(s);
    };
    for (let i = 0; i < this.sessions.length; i++) addCandidate(this.sessions[i]);
    for (let i = 0; i < this.subSessions.length; i++) addCandidate(this.subSessions[i]);
    for (let i = 0; i < this.taskSessions.length; i++) addCandidate(this.taskSessions[i]);
    for (let i = 0; i < this.botSessions.length; i++) addCandidate(this.botSessions[i]);
    // Also include waiting routine runs (RoutineNeeds.sources) so RequestBar/RequestSheet/RoutinesView load their asks.
    for (let i = 0; i < this.routines.length; i++) {
      const r = this.routines[i];
      const st = routineRowStatus(r);
      const run = r.activeRun;
      if (st.kind !== 'waiting' || run === undefined || run.sessionId === undefined || run.sessionId.length === 0) continue;
      const fullId = run.sessionId.startsWith(`${r.hostId}/`) ? run.sessionId : `${r.hostId}/${run.sessionId}`;
      if (seen.has(fullId)) continue;
      if (targetSessionIds !== undefined && !targetSessionIds.includes(fullId)) continue;
      seen.add(fullId);
      const host = this.hostById(r.hostId);
      const synthetic: SessionSummary = {
        id: fullId,
        hostId: r.hostId,
        hostName: host?.name ?? r.hostId,
        title: r.name,
        projectName: r.projectPath !== undefined ? (r.projectPath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '') : '',
        projectPath: r.projectPath ?? '',
        agentId: r.agentId,
        agentName: this.agentDisplayName(r.hostId, r.agentId),
        model: '',
        effort: 'medium',
        permissionMode: 'default',
        phase: 'needs_you',
        attention: 'permission',
        pendingRequestCount: 1,
        contextPercent: 0,
        updatedAt: st.since ?? run.startedAt ?? r.updatedAt,
        unread: false,
      };
      candidates.push(synthetic);
    }
    if (targetSessionIds === undefined) {
      const counts: Map<string, number> = new Map();
      for (let i = 0; i < candidates.length; i++) counts.set(candidates[i].id, candidates[i].pendingRequestCount);
      this.requestRounds.counted(counts);
    }

    // Prune stale entries for sessions no longer waiting (full or targeted).
    const nextMap: Record<string, PendingSessionAskState> = {};
    let pruned = false;
    const existingKeys = Object.keys(this.pendingAsksBySession);
    for (let i = 0; i < existingKeys.length; i++) {
      const k = existingKeys[i];
      const existing = this.pendingAsksBySession[k];
      const keep = seen.has(k) || (targetSessionIds !== undefined && !targetSessionIds.includes(k));
      const sameOwner = !!existing.resolutionScope && existing.resolutionScope === this.pendingAskScope(k);
      if (keep && sameOwner) {
        nextMap[k] = existing;
      } else {
        if (!sameOwner && this.threads[k]) this.staleAskThreads.add(this.threads[k]);
        this.pendingAskInFlight.delete(k);
        pruned = true;
      }
    }
    if (pruned) {
      this.pendingAsksBySession = nextMap;
    }

    let launched = 0;
    let remainingSkipped = false;
    for (let i = 0; i < candidates.length; i++) {
      const s = candidates[i];
      if (!this.hostOnline(s.hostId)) continue;
      const resolutionScope = this.overviewResolutionScope(s.hostId);
      if (!resolutionScope) continue;
      const readKey = pendingAskReadKey(s, this.requestRounds.of(s.id));
      const current = this.pendingAsksBySession[s.id];
      if (!force && current !== undefined && current.readKey === readKey && !current.loading && current.failure === undefined) {
        continue;
      }
      // Only the open session's thread is kept up to date, so only that one tells what waits.
      const thread = this.threads[s.id];
      const memThread = force || (thread && this.staleAskThreads.has(thread)) ? undefined : thread;
      if (memThread !== undefined && (s.id === this.activeSessionId && this.readySession === s.id)) {
        const rawMemReqs = waitingOpenRequests(memThread.entries, this.workflowSuggestionsFor(s.id));
        const liveAnswered = current?.readKey === readKey ? current.answeredRequestIds : undefined;
        const memReqs = this.filterPendingRequests(s.id, rawMemReqs, liveAnswered, this.dismissedExtensionChangesFor(s.id));
        this.setPendingAskState(s.id, {
          resolutionScope,
          requests: memReqs,
          askedAt: s.updatedAt,
          askedAtByEntry: current?.askedAtByEntry,
          answeredHere: rawMemReqs.length > 0 && memReqs.length === 0,
          answeredRequestIds: liveAnswered,
          loading: false,
          readKey,
        });
        continue;
      }
      if (memThread !== undefined && (current === undefined || current.requests.length === 0)) {
        const rawMemReqs = waitingOpenRequests(memThread.entries, this.workflowSuggestionsFor(s.id));
        if (rawMemReqs.length > 0) {
          const liveAnswered = current?.readKey === readKey ? current.answeredRequestIds : undefined;
          const memReqs = this.filterPendingRequests(s.id, rawMemReqs, liveAnswered, this.dismissedExtensionChangesFor(s.id));
          this.setPendingAskState(s.id, {
            resolutionScope,
            requests: memReqs,
            askedAt: s.updatedAt,
            askedAtByEntry: current?.askedAtByEntry,
            answeredHere: memReqs.length === 0,
            answeredRequestIds: liveAnswered,
            loading: false,
            readKey,
          });
        }
      }
      const inFlight = this.pendingAskInFlight.get(s.id);
      if (!force && inFlight?.client === this.clients.get(s.hostId) && inFlight?.scope === resolutionScope) continue;
      if (targetSessionIds === undefined && launched >= 4) {
        remainingSkipped = true;
        break;
      }
      launched++;
      void this.loadPendingAskForSession(s, readKey, resolutionScope);
    }
    if (targetSessionIds === undefined) {
      this.pendingAskNeedsDrain = remainingSkipped;
    }
    this.scheduleNotificationSync();
  }

  private setPendingAskState(fullSessionId: string, state: PendingSessionAskState): void {
    const previous = this.pendingAsksBySession[fullSessionId];
    if (previous?.planDrafts && previous.resolutionScope === state.resolutionScope) {
      retainPlanDrafts(previous.planDrafts, state);
    }
    this.pendingAsksBySession = recordSet(this.pendingAsksBySession, fullSessionId, state);
    if (this.swarmCoordinatorIdFor(fullSessionId) !== null) {
      this.swarmRevision++;
    }
    this.scheduleNotificationSync();
  }

  // A background refresh keeps the old rows visible without setting their loading flag.
  readingPendingAsks(sessionId: string, includePlaceholder: boolean = true): boolean {
    return this.pendingAskInFlight.has(sessionId) ||
      (includePlaceholder && this.pendingAsksBySession[sessionId]?.loading === true);
  }

  // Bound only the answer's wait. Other views share the read, and a retry can request a fresh one.
  async waitForPendingAsks(sessionId: string): Promise<string | undefined> {
    if (!this.readingPendingAsks(sessionId)) return undefined;
    let reading = this.pendingAskReads.get(sessionId);
    if (reading && this.stalledAskReads.has(reading)) this.refreshPendingAsks([sessionId], true);
    let timer = -1;
    const deadline = new Promise<void>((_, reject) => {
      timer = setTimeout((): void => reject(new Error('Request timed out')), 15000);
    });
    try {
      // A forced refresh may replace the read. Keep the same deadline across replacements.
      while (this.readingPendingAsks(sessionId)) {
        reading = this.pendingAskReads.get(sessionId);
        if (!reading) throw new Error('Host request failed');
        await Promise.race([reading, deadline]);
      }
      return undefined;
    } catch (error) {
      if (reading && reading === this.pendingAskReads.get(sessionId)) this.stalledAskReads.add(reading);
      return rpcFailureWords(error, this.effectiveAppLanguage());
    } finally {
      clearTimeout(timer);
    }
  }

  private async loadPendingAskForSession(session: SessionSummary, readKey: string, resolutionScope: string): Promise<void> {
    const reading = this.readPendingAsks(session, readKey, resolutionScope);
    this.pendingAskReads.set(session.id, reading);
    try {
      await reading;
    } finally {
      if (this.pendingAskReads.get(session.id) === reading) this.pendingAskReads.delete(session.id);
    }
  }

  private async readPendingAsks(session: SessionSummary, readKey: string, resolutionScope: string): Promise<void> {
    const fullId = session.id;
    const client = this.clients.get(session.hostId);
    if (client === undefined || !this.hostOnline(session.hostId)) return;
    // A forced read supersedes even another read on the same connection.
    const owner: PendingAskOwner = { client, scope: resolutionScope };
    this.pendingAskInFlight.set(fullId, owner);
    const current = (): boolean => this.pendingAskInFlight.get(fullId) === owner &&
      this.clients.get(session.hostId) === client && this.overviewResolutionScope(session.hostId) === resolutionScope;
    const round = this.requestRounds.of(fullId);
    const answers = this.pendingAskAnswers.get(fullId) ?? 0;
    const prev = this.pendingAsksBySession[fullId];
    // A new summary can reuse the same entry for a different permission. Keep the old rows
    // visible, but no longer actionable. A new read round alone need not redraw them.
    const changed = prev !== undefined && prev.readKey !== '' && !prev.readKey.startsWith(pendingAskReadKey(session));
    if (prev === undefined || changed || (prev.requests.length === 0 && !prev.answeredHere)) {
      this.setPendingAskState(fullId, {
        resolutionScope,
        requests: prev?.requests ?? [],
        askedAt: prev?.askedAt ?? session.updatedAt,
        askedAtByEntry: prev?.askedAtByEntry,
        answeredHere: false,
        loading: true,
        readKey,
      });
    }
    let read: PendingAskRead | undefined = undefined;
    let failure = '';
    try {
      read = await this.readPendingAsk(client, session, current);
    } catch (err) {
      failure = (err as Error).message;
    }
    if (this.pendingAskInFlight.get(fullId) !== owner) return;
    const active = current();
    this.pendingAskInFlight.delete(fullId);
    if (!active) return;
    const live = this.pendingAsksBySession[fullId];
    const answeredMeanwhile = (this.pendingAskAnswers.get(fullId) ?? 0) !== answers;
    if (answeredMeanwhile) {
      // This read may still hold the request that was answered.
      if (live !== undefined) live.readKey = '';
    } else if (read !== undefined) {
      this.takePendingAsk(fullId, read, readKey, resolutionScope);
    } else if (live !== undefined && live.requests.length > 0) {
      // Keep the last cards visible, but publish that they need a successful read before answering.
      this.setPendingAskState(fullId, withSessionChanges(live, { loading: false, readKey: '' }));
    } else {
      this.setPendingAskState(fullId, {
        resolutionScope,
        requests: [],
        askedAt: live?.askedAt ?? session.updatedAt,
        askedAtByEntry: live?.askedAtByEntry,
        answeredHere: false,
        loading: false,
        failure,
        readKey,
      });
    }
    if (this.pendingAskNeedsDrain) {
      this.pendingAskNeedsDrain = false;
      this.refreshPendingAsks();
    } else if (read !== undefined || answeredMeanwhile || this.requestRounds.of(fullId) !== round) {
      // Reads again when something changed while the computer was asked.
      this.refreshPendingAsks([fullId]);
    }
  }

  private async readPendingAsk(client: HostSessions, session: SessionSummary, current: () => boolean): Promise<PendingAskRead> {
    const rawId = rawSessionIdOf(session.id);
    try {
      const payload = (await client.call(client.wire.sessionRequests(rawId), undefined, current)).sessionRequests;
      if (payload !== undefined) {
        if (!current()) throw new Error('Connection changed');
        if (payload.suggestions.length > 0) {
          this.workflowSuggestionsBySession = recordSet(this.workflowSuggestionsBySession, session.id, payload.suggestions);
        }
        let latestAskedAt: number = session.updatedAt;
        const askedKeys = Object.keys(payload.askedAt);
        for (let k = 0; k < askedKeys.length; k++) {
          const ts = payload.askedAt[askedKeys[k]];
          if (ts > latestAskedAt || k === 0) {
            latestAskedAt = ts;
          }
        }
        return {
          requests: waitingOpenRequests(payload.entries, payload.suggestions),
          askedAt: latestAskedAt,
          askedAtByEntry: payload.askedAt,
        };
      }
    } catch {
      // An older computer does not know the method: its snapshot tells as well.
    }
    if (!current()) throw new Error('Connection changed');
    // A compatibility read must not replace the live summary or drain a concurrent open.
    const thread = (await client.call(client.wire.readAheadSnapshot(rawId), undefined, current)).readAheadThread;
    if (thread === undefined) throw new Error('Missing thread in snapshot');
    return {
      requests: waitingOpenRequests(thread.entries, this.workflowSuggestionsFor(session.id)),
      askedAt: session.updatedAt,
      askedAtByEntry: this.pendingAsksBySession[session.id]?.askedAtByEntry,
    };
  }

  /** Shows what was read, and draws nothing anew when it is what was shown. */
  private takePendingAsk(fullId: string, read: PendingAskRead, readKey: string, resolutionScope: string): void {
    const live = this.pendingAsksBySession[fullId];
    const answered = live !== undefined && (live.readKey === readKey || live.readKey === '')
      ? live.answeredRequestIds : undefined;
    const requests = this.filterPendingRequests(fullId, read.requests, answered, this.dismissedExtensionChangesFor(fullId));
    const answeredReqs = answered !== undefined && answered.length > 0
      ? read.requests.filter((r: OpenRequest): boolean => answered.includes(permissionAnswerKey(fullId, r) ?? r.id))
      : undefined;
    const answeredHere = read.requests.length > 0 && requests.length === 0;
    if (live !== undefined && live.readKey !== '' && !live.loading && live.failure === undefined && live.answeredHere === answeredHere &&
      live.askedAt === read.askedAt && sameOpenRequests(live.requests, requests) &&
      JSON.stringify(live.askedAtByEntry) === JSON.stringify(read.askedAtByEntry)) {
      live.readKey = readKey;
      live.answeredRequestIds = answered;
      live.answeredRequests = answeredReqs !== undefined && answeredReqs.length > 0 ? answeredReqs : live.answeredRequests;
      return;
    }
    this.setPendingAskState(fullId, {
      resolutionScope,
      requests,
      askedAt: read.askedAt,
      askedAtByEntry: read.askedAtByEntry,
      answeredHere,
      answeredRequestIds: answered,
      answeredRequests: answeredReqs !== undefined && answeredReqs.length > 0 ? answeredReqs : undefined,
      loading: false,
      readKey,
    });
  }

  /** Optimistically marks a session's pending request as answered so RequestBar/RequestSheet/Inbox advance cleanly. */
  markRequestAnsweredOptimistically(
    fullSessionId: string, openRequestId?: string, permissionId?: string, original?: PendingSessionAskState,
  ): void {
    const resolutionScope = this.pendingAskScope(fullSessionId);
    const prev = this.pendingAsksBySession[fullSessionId];
    if (!resolutionScope || (prev && prev.resolutionScope !== resolutionScope)) return;
    // A receipt belongs to a single permission in the list that was read before sending.
    if (permissionId !== undefined && (!prev || prev !== original || prev.loading || !openRequestId || !permissionId ||
      !prev.requests.some((r: OpenRequest): boolean => r.id === openRequestId &&
        (r.asks ?? r).entry?.permission?.requestId === permissionId))) return;
    this.pendingAskAnswers.set(fullSessionId, (this.pendingAskAnswers.get(fullSessionId) ?? 0) + 1);
    const session = this.findSession(fullSessionId);
    const fallbackKey = session !== undefined ? pendingAskReadKey(session, this.requestRounds.of(fullSessionId)) : '';
    let nextReqs: OpenRequest[];
    const newlyAnswered: OpenRequest[] = [];
    if (prev === undefined) {
      nextReqs = [];
    } else if (openRequestId !== undefined && openRequestId.length > 0) {
      nextReqs = [];
      for (let i = 0; i < prev.requests.length; i++) {
        const req = prev.requests[i];
        if (req.id === openRequestId &&
          (permissionId === undefined || (req.asks ?? req).entry?.permission?.requestId === permissionId)) {
          newlyAnswered.push(req);
        } else nextReqs.push(req);
      }
    } else {
      if (prev.requests.length > 0) newlyAnswered.push(prev.requests[0]);
      nextReqs = prev.requests.length > 1 ? prev.requests.slice(1) : [];
    }
    const nextAnsweredIds: string[] = prev?.answeredRequestIds !== undefined ? prev.answeredRequestIds.slice() : [];
    if (openRequestId) {
      const key = permissionAnswerKey(fullSessionId, newlyAnswered[0]) ?? openRequestId;
      if (!nextAnsweredIds.includes(key)) nextAnsweredIds.push(key);
    }
    const nextAnsweredReqs: OpenRequest[] = prev?.answeredRequests !== undefined ? prev.answeredRequests.slice() : [];
    for (let i = 0; i < newlyAnswered.length; i++) {
      const req = newlyAnswered[i];
      if (!nextAnsweredReqs.some((r: OpenRequest): boolean => r.id === req.id)) {
        nextAnsweredReqs.push(req);
      }
    }
    this.setPendingAskState(fullSessionId, {
      resolutionScope,
      requests: nextReqs,
      askedAt: prev?.askedAt ?? session?.updatedAt,
      askedAtByEntry: prev?.askedAtByEntry,
      answeredHere: nextReqs.length === 0,
      answeredRequestIds: nextAnsweredIds,
      answeredRequests: nextAnsweredReqs.length > 0 ? nextAnsweredReqs : undefined,
      loading: false,
      readKey: prev !== undefined && prev.readKey.length > 0 ? prev.readKey : fallbackKey,
    });
  }

  private filterPendingRequests(
    sessionId: string,
    raw: ReadonlyArray<OpenRequest>,
    liveAnswered: ReadonlyArray<string> | undefined,
    dismissedExt: ReadonlyArray<string>,
  ): OpenRequest[] {
    const handled = new Set<string>(this.overviewResolvedRecords
      .filter(record => record.sessionId === sessionId).map(record => record.key));
    if (!handled.size && (liveAnswered === undefined || liveAnswered.length === 0) && dismissedExt.length === 0) {
      return raw.slice();
    }
    return raw.filter((r: OpenRequest): boolean => {
      const key = permissionAnswerKey(sessionId, r);
      if ((key !== undefined && handled.has(key)) || liveAnswered?.includes(key ?? r.id)) return false;
      if (r.kind === 'extension_change' && dismissedExt.includes(r.entryId)) return false;
      return true;
    });
  }

  dismissedExtensionChangesFor(sessionId: string): string[] {
    return this.dismissedExtensionChangesBySession[sessionId] ?? [];
  }

  isExtensionChangeDismissed(sessionId: string, entryId: string): boolean {
    return this.dismissedExtensionChangesFor(sessionId).includes(entryId);
  }

  private markExtensionChangeDismissed(sessionId: string, entryId: string): void {
    if (entryId.length === 0) return;
    const prev = this.dismissedExtensionChangesBySession[sessionId] ?? [];
    if (prev.includes(entryId)) return;
    this.dismissedExtensionChangesBySession = recordSet(
      this.dismissedExtensionChangesBySession,
      sessionId,
      prev.concat([entryId]),
    );
  }

  private pruneDismissedExtensionChanges(sessionId: string, entries: ReadonlyArray<ThreadEntry>): void {
    const prev = this.dismissedExtensionChangesBySession[sessionId];
    if (prev === undefined || prev.length === 0) return;
    const stillWaiting: string[] = [];
    for (let i = 0; i < prev.length; i++) {
      const id = prev[i];
      let waitingInThread = false;
      for (let j = 0; j < entries.length; j++) {
        const entry = entries[j];
        if (entry.id === id && entry.kind === 'extension_change' &&
          entry.extensionChange !== undefined && extensionChangeWaits(entry.extensionChange)) {
          waitingInThread = true;
          break;
        }
      }
      if (waitingInThread) stillWaiting.push(id);
    }
    if (stillWaiting.length === prev.length) return;
    if (stillWaiting.length === 0) {
      this.dismissedExtensionChangesBySession = recordDropKey(this.dismissedExtensionChangesBySession, sessionId);
    } else {
      this.dismissedExtensionChangesBySession = recordSet(
        this.dismissedExtensionChangesBySession,
        sessionId,
        stillWaiting,
      );
    }
  }

  private refreshSessionSnapshotQuietly(sessionId: string): void {
    const target = this.target(sessionId);
    if (target === undefined || !this.isLive(sessionId)) return;
    void target.client.call(target.client.wire.snapshotSession(target.id)).catch((): void => {});
  }

  /** Reverts an optimistic RequestSheet answer if the RPC fails. */
  restoreRequestAnswerFailure(fullSessionId: string, failureMessage: string): void {
    const resolutionScope = this.pendingAskScope(fullSessionId);
    const prev = this.pendingAsksBySession[fullSessionId];
    if (!resolutionScope || (prev && prev.resolutionScope !== resolutionScope)) return;
    this.setPendingAskState(fullSessionId, {
      resolutionScope,
      requests: prev?.requests ?? [],
      askedAt: prev?.askedAt,
      answeredHere: false,
      loading: false,
      failure: failureMessage,
      readKey: '',
    });
    const session = this.findSession(fullSessionId);
    if (session !== undefined) {
      this.refreshPendingAsks([fullSessionId]);
    }
  }

  // MARK: Project & Session Order RPCs (HM-2)

  projectsForHost(hostId: string): Project[] {
    return this.hostProjectsByHost[hostId] ?? [];
  }

  projectFor(hostId: string, projectPath: string): Project | undefined {
    const list = this.hostProjectsByHost[hostId] ?? [];
    for (let i = 0; i < list.length; i++) {
      if (list[i].path === projectPath) return list[i];
    }
    return undefined;
  }

  projectIconFor(hostId: string, projectPath: string): ProjectIcon | undefined {
    return this.projectFor(hostId, projectPath)?.icon;
  }

  projectIsRepo(hostId: string, projectPath: string): boolean {
    const p = this.projectFor(hostId, projectPath);
    if (p === undefined) return false;
    return p.isRepository === true || (p.repositories !== undefined && p.repositories.length > 0);
  }

  canSetHostDefaultAgent(hostId: string, agentId: string): boolean {
    return eligibleForDefault(this.hostRichAgent(hostId, agentId), this.hostSettingsByHost[hostId]);
  }

  configuredStartAgentId(hostId: string): string {
    const id = this.hostSettingsByHost[hostId]?.general.defaultAgent ?? '';
    return id && this.canSetHostDefaultAgent(hostId, id) ? id : '';
  }

  defaultStartAgentForHost(hostId: string): LiveAgent | undefined {
    const list = this.hostAgentsByHost[hostId] ?? [];
    const id = this.configuredStartAgentId(hostId);
    return list.find((agent: LiveAgent): boolean => agent.id === id) ??
      list.find((agent: LiveAgent): boolean => !this.sessionAgentUnavailable(hostId, agent.id));
  }

  sessionAgentUnavailable(hostId: string, agentId: string): boolean {
    const rich = this.hostRichAgent(hostId, agentId);
    return this.hostSettingsByHost[hostId]?.disabledAgents?.includes(agentId) === true ||
      rich?.enabled === false || rich?.registered === false || rich?.uninstalled === true || rich?.hidden === true;
  }

  sessionAgentCurrent(hostId: string, agentId: string, explicit: boolean): boolean {
    if (!this.hostOnline(hostId) || this.changingAccounts.has(hostId) ||
      this.sessionAgentUnavailable(hostId, agentId)) return false;
    const listed = this.hostAgentsByHost[hostId]?.some((agent: LiveAgent): boolean => agent.id === agentId);
    const preferred = this.configuredStartAgentId(hostId);
    return listed === true && (explicit || (!this.needsSessionAccountPick(hostId) && (!preferred || preferred === agentId)));
  }

  // Only a successful write supersedes earlier reads. A newer request may still fail.
  private async readProjectList(hostId: string, client: HostSessions): Promise<LiveProject[] | undefined> {
    const owner = this.cardOwner?.();
    const generation = this.hostConnectionGeneration(hostId);
    const request = ++this.listReadSequence;
    const res = await client.call(client.wire.listProjects());
    if (this.clients.get(hostId) !== client || this.hostConnectionGeneration(hostId) !== generation ||
      res.projects === undefined) return undefined;
    // Edits replace whole folder lists, so callers must also see the winning reply or event.
    if (request < (this.lastProjectList.get(client) ?? 0)) return this.hostProjectsByHost[hostId];
    this.projectsLoadedHosts = recordSet(this.projectsLoadedHosts, hostId, true);
    this.hostProjectsByHost = recordSet(this.hostProjectsByHost, hostId, res.projects);
    this.lastProjectList.set(client, request);
    this.projectListGeneration.set(client, generation);
    this.saveListsToCache(hostId);
    if (owner === this.cardOwner?.()) this.onCardProjects?.(hostId);
    return res.projects;
  }

  async refreshHostProjects(hostId: string): Promise<void> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) return;
    await Promise.all([
      (async (): Promise<void> => {
        const report = this.trackHomeList(hostId, client, 'projects');
        try {
          const projects = await this.readProjectList(hostId, client);
          report(projects === undefined ? 'failed' : 'ready');
        } catch (err) {
          report(this.isMethodUnavailable(err as Error) ? 'unsupported' : 'failed');
          if (this.isMethodUnavailable(err as Error)) {
            this.projectsLoadedHosts = recordSet(this.projectsLoadedHosts, hostId, true);
          }
        }
      })(),
      (async (): Promise<void> => {
        try {
          const generation = this.sidebarPinsConnection(hostId, client);
          const res = await client.call(client.wire.noProject());
          if (this.clients.get(hostId) === client && generation === this.sidebarPinsConnection(hostId, client) &&
            res.noProject !== undefined) {
            if (res.noProject.sidebarPins === true) this.sidebarPinsGeneration.set(client, generation);
            else this.sidebarPinsGeneration.delete(client);
            this.noProjectByHost = recordSet(this.noProjectByHost, hostId, res.noProject);
            this.saveListsToCache(hostId);
            if (res.noProject.sidebarPins === true) {
              void this.refreshBotGroups(hostId);
            }
          }
        } catch {
          // Older hosts before projects.noProject omit scratch sort settings.
        }
      })(),
    ]);
  }

  /** A project as the computer has it now, not as it was last listed. */
  async readHostProject(hostId: string, projectPath: string): Promise<Project> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('offline');
    const projects = await this.readProjectList(hostId, client);
    const found = projects?.find((p: Project): boolean => p.path === projectPath);
    if (found === undefined) throw new Error('');
    return found;
  }

  async updateProjectIcon(hostId: string, projectPath: string, icon: ProjectIcon | null): Promise<Project> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('offline');
    const patch: ProjectUpdatePatch = { icon };
    const res = await client.call(client.wire.updateProject(projectPath, patch));
    const updated = res.updatedProject;
    if (updated === undefined) throw new Error('Missing project in host response');
    this.upsertHostProject(hostId, updated);
    return updated;
  }

  private upsertHostProject(hostId: string, updated: Project): void {
    const list = this.hostProjectsByHost[hostId] ?? [];
    const nextList = list.some((p: Project): boolean => p.path === updated.path)
      ? list.map((p: Project): Project => p.path === updated.path ? updated : p)
      : list.concat([updated]);
    this.hostProjectsByHost = recordSet(this.hostProjectsByHost, hostId, nextList);
    this.onSessionCardChange?.();
    this.saveListsToCache(hostId);
  }

  async setPinnedProjectOrderResult(hostId: string, order: string[]): Promise<ActionResult> {
    const payload: PinnedProjectOrderPayload = { order };
    try {
      await this.requestHost(hostId, 'projects.setPinnedOrder', payload);
      await this.refreshHostProjects(hostId).catch((): void => {});
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error as BotActionError };
    }
  }

  async moveProject(hostId: string, projectPath: string, beforePath: string | null): Promise<boolean> {
    return (await this.moveProjectResult(hostId, projectPath, beforePath)).ok;
  }

  async moveProjectResult(hostId: string, projectPath: string, beforePath: string | null): Promise<ActionResult> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) {
      return { ok: false, error: new Error('offline') };
    }
    const prev = (this.hostProjectsByHost[hostId] ?? []).slice();
    const movingIdx = prev.findIndex((p: Project): boolean => p.path === projectPath);
    if (movingIdx < 0) return { ok: false, error: new Error('not_found') };
    const reordered = prev.slice();
    const moving = reordered.splice(movingIdx, 1)[0];
    if (beforePath === null) {
      reordered.push(moving);
    } else {
      const targetIdx = reordered.findIndex((p: Project): boolean => p.path === beforePath);
      if (targetIdx >= 0) reordered.splice(targetIdx, 0, moving);
      else reordered.push(moving);
    }
    this.hostProjectsByHost = recordSet(this.hostProjectsByHost, hostId, reordered);
    try {
      const res = await client.call(client.wire.moveProject(projectPath, beforePath));
      if (res.projects !== undefined) {
        this.hostProjectsByHost = recordSet(this.hostProjectsByHost, hostId, res.projects);
      }
      this.saveListsToCache(hostId);
      return { ok: true };
    } catch (error) {
      this.hostProjectsByHost = recordSet(this.hostProjectsByHost, hostId, prev);
      return { ok: false, error: error as BotActionError };
    }
  }

  // Keep the cached projects visible, but only count ownership confirmed on this connection.
  private hasCurrentProjectList(hostId: string, client: HostSessions): boolean {
    return this.projectsLoadedHosts[hostId] === true &&
      this.projectListGeneration.get(client) === this.hostConnectionGeneration(hostId);
  }

  projectRemovalImpact(hostId: string, path: string, checked?: ProjectRemovalWork): ProjectRemovalImpact | undefined {
    const client = this.clients.get(hostId);
    if (!client || !client.wire.sessionListReady || this.failedListHosts.includes(hostId) ||
      !this.hasCurrentProjectList(hostId, client) || (this.listRequests.get(hostId) ?? 0) !== 0) return undefined;
    return client.wire.projectRemovalImpact(this.hostProjectsByHost[hostId] ?? [], path,
      this.hostById(hostId)?.platform ?? '', this.tasks, this.routines, checked);
  }

  async readProjectRemovalLists(hostId: string, current?: () => boolean): Promise<void> {
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) return;
    const connection = this.hostConnectionGeneration(hostId);
    const same = (): boolean => this.clients.get(hostId) === client &&
      this.hostConnectionGeneration(hostId) === connection && (!current || current());
    const reads: Promise<void>[] = [];
    if (!this.hasCurrentProjectList(hostId, client)) {
      reads.push(this.readProjectList(hostId, client).then((): void => {}, (): void => {}));
    }
    if ((!client.wire.sessionListReady || this.failedListHosts.includes(hostId)) &&
      (this.listRequests.get(hostId) ?? 0) === 0) reads.push(this.loadHostList(hostId, client));
    await Promise.all(reads);
    if (!same() || !client.wire.sessionListReady) return;
    const parents = client.wire.missingRemovalParents();
    await Promise.all(parents.map(async (id: string): Promise<void> => {
      try {
        const update = await client.call(client.wire.sessionSummary(id), undefined, same);
        if (same()) client.wire.readRemovalParent(id, update);
      } catch {
        // Keep the parent unresolved. The caller must not confirm an incomplete list.
      }
    }));
  }

  // Both removal screens can ask for the same counts and compare the live signature again at dispatch.
  async readProjectRemovalImpact(hostId: string, path: string, current: () => boolean): Promise<ProjectRemovalImpact | undefined> {
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId) || !current()) return undefined;
    const generation = this.hostConnectionGeneration(hostId);
    const same = (): boolean => this.clients.get(hostId) === client &&
      this.hostConnectionGeneration(hostId) === generation && current();
    for (let attempt = 0; attempt < 2 && same(); attempt++) {
      let initial = this.projectRemovalImpact(hostId, path);
      if (!initial) {
        await this.readProjectRemovalLists(hostId, same);
        if (!same()) return undefined;
        initial = this.projectRemovalImpact(hostId, path);
        if (!initial) return undefined;
      }
      // Read known sessions and the host's list of running steps and routines concurrently.
      const work = initial.activeIds.length > 0 ? this.readRunningWork(hostId, initial.activeIds, same) :
        Promise.resolve<RunningWork[]>([]);
      let busy: string[] = [];
      try {
        const update = await client.call(client.wire.hostRunningWork(), undefined, same);
        busy = update.workingSessionIds ?? [];
      } catch (error) {
        if (!this.isMethodUnavailable(error as Error)) return undefined;
      }
      const sessions = await work;
      if (!sessions || !same()) return undefined;
      const checked: ProjectRemovalWork = { work: sessions, busy, hidden: new Map<string, LiveSessionUpdate>() };
      const known = client.wire.allSummaries();
      for (const id of checked.busy) {
        if (known.has(id) || checked.hidden.has(id) || initial.activeIds.includes(hostId + '/' + id)) continue;
        try {
          const detail = await client.call(client.wire.sessionSummary(id), undefined, same);
          if (!same()) return undefined;
          checked.hidden.set(id, detail);
        } catch {
          return undefined;
        }
      }
      const latest = this.projectRemovalImpact(hostId, path, checked);
      if (latest && latest.signature === initial.signature) return latest;
    }
    return undefined;
  }

  async removeProject(hostId: string, projectPath: string, current?: () => boolean): Promise<boolean> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) return false;
    try {
      await client.call(client.wire.removeProject(projectPath), undefined, current, current ? 'noReplay' : undefined);
      if (current && (this.clients.get(hostId) !== client || !current())) return true;
      const nextList = (this.hostProjectsByHost[hostId] ?? []).filter((p: Project): boolean => p.path !== projectPath);
      this.hostProjectsByHost = recordSet(this.hostProjectsByHost, hostId, nextList);
      this.onSessionCardChange?.();
      this.saveListsToCache(hostId);
      return true;
    } catch {
      return false;
    }
  }

  async setProjectSessionSort(
    hostId: string,
    sort: SessionSort,
    group: SessionSortGroup,
    order?: string[],
  ): Promise<boolean> {
    return (await this.setProjectSessionSortResult(hostId, sort, group, order)).ok;
  }

  async setProjectSessionSortResult(
    hostId: string,
    sort: SessionSort,
    group: SessionSortGroup,
    order?: string[],
  ): Promise<ActionResult> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) {
      return { ok: false, error: new Error('offline') };
    }
    try {
      const owned = IOS_PARITY_UI && group.kind !== 'pinned' ? this.projectWriteGuard(hostId) : undefined;
      const path = group.projectPath;
      const current = owned ? (): boolean => owned() &&
        (group.kind === 'no_project' || (path !== undefined && this.projectFor(hostId, path) !== undefined)) : undefined;
      if (current && !current()) return { ok: false, error: new Error('offline') };
      const res = await client.call(client.wire.setSessionSort(sort, group, order), undefined, current,
        current ? 'noReplay' : undefined);
      if (current && !current()) return { ok: false, error: new Error('offline') };
      if (res.projects !== undefined) {
        this.hostProjectsByHost = recordSet(this.hostProjectsByHost, hostId, res.projects);
      }
      if (res.noProject !== undefined) {
        this.noProjectByHost = recordSet(this.noProjectByHost, hostId, res.noProject);
      }
      this.saveListsToCache(hostId);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error as BotActionError };
    }
  }

  async fetchWorktreeSettings(hostId: string, projectPath: string): Promise<ProjectWorktreeSettings> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('offline');
    const res = await client.call(client.wire.worktreeSettings(projectPath));
    if (res.worktreeSettings === undefined) throw new Error('Missing worktree settings');
    return res.worktreeSettings;
  }

  async saveWorktreeSettings(
    hostId: string,
    projectPath: string,
    settings: ProjectWorktreeSettings,
  ): Promise<ProjectWorktreeSettings> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('offline');
    const res = await client.call(client.wire.setWorktreeSettings(projectPath, settings));
    return res.worktreeSettings ?? settings;
  }

  async fetchImportableSessions(
    hostId: string,
    agentId: string,
    projectPath: string,
    cursor?: string,
  ): Promise<ImportableSessions> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('offline');
    const res = await client.call(client.wire.importableSessions(agentId, projectPath, cursor));
    return res.importableSessions ?? { sessions: [] };
  }

  async importSession(
    hostId: string,
    agentId: string,
    projectPath: string,
    acpSessionId: string,
    fork: boolean = false,
  ): Promise<string | null> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('offline');
    const res = await client.call(client.wire.importSession(agentId, projectPath, acpSessionId, fork));
    if (res.summary === undefined) return null;
    return `${hostId}/${res.summary.id}`;
  }

  // A resumed link can keep its generation even though the client disconnected.
  private sidebarPinsConnection(hostId: string, client: HostSessions): string {
    return `${this.hostConnectionGeneration(hostId)}/${client.disconnectCount}`;
  }

  /** True when the computer advertises NoProject.sidebarPins === true. */
  hostSupportsSidebarPins(hostId: string): boolean {
    // Cached projects are display data. Only a live announcement on this connection enables scoped pins.
    if (this.noProjectByHost[hostId]?.sidebarPins !== true) return false;
    const client = this.clients.get(hostId);
    return this.demoOnly || (client !== undefined &&
      this.hostOnline(hostId) && this.sidebarPinsGeneration.get(client) === this.sidebarPinsConnection(hostId, client));
  }

  /** True only when Home lists projects by computer with several computers shown. */
  showsComputerPinPlace(): boolean {
    return this.selectedHostId === null && this.hosts.length > 1 && this.homeProjectLayout === 'computer';
  }

  // Keep pending keys in every preference write, but hide them during optimistic updates.
  visibleLocalBotPins(): string[] {
    return this.pendingLocalBotPins.size === 0 ? this.localBotPinnedKeys :
      this.localBotPinnedKeys.filter((key: string): boolean => !this.pendingLocalBotPins.has(key));
  }

  /** Resolves a Bot's effective pin, combining host BotGroupsState.pins with phone-local legacy pins. */
  botPinOf(hostId: string, botId: string): ResolvedBotPin | null {
    return resolveBotPin(hostId, botId, this.botPinsByHost[hostId], this.visibleLocalBotPins());
  }

  /** Effective pin scope for a Bot ('global' | 'sidebar' | null). */
  effectiveBotPinScope(hostId: string, botId: string): ContainerPinScope | null {
    return this.botPinOf(hostId, botId)?.scope ?? null;
  }

  async refreshBotGroups(hostId: string): Promise<void> {
    if (!this.hostSupportsSidebarPins(hostId)) return;
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) return;
    try {
      const res = await client.call(client.wire.getBotGroups());
      if (this.clients.get(hostId) === client && res.botGroups !== undefined) {
        this.botPinsByHost = recordSet(this.botPinsByHost, hostId, res.botGroups.pins ?? {});
        this.saveListsToCache(hostId);
      }
    } catch {
      // Ignore transient errors or hosts that do not support bots.groups yet.
    }
  }

  /**
   * Pins or unpins a project (or No project when projectPath === null) optimistically with rollback on refusal.
   * Enforces the sidebarPins capability gate so older hosts never receive `scope`.
   */
  private cloneProjectWithPin(
    p: LiveProject,
    pinned: boolean,
    pinnedAt: number | undefined,
    pinScope: 'sidebar' | undefined,
  ): LiveProject {
    const out: LiveProject = {
      path: p.path,
      name: p.name,
      customName: p.customName,
      icon: p.icon,
      folders: p.folders,
      missing: p.missing,
      lastOpenedAt: p.lastOpenedAt,
      archivedAt: p.archivedAt,
      order: p.order,
      movable: p.movable,
      sessionSort: p.sessionSort,
      sessionOrder: p.sessionOrder,
      repositories: p.repositories,
      ignoreRepositories: p.ignoreRepositories,
      isRepository: p.isRepository,
    };
    if (pinned && pinnedAt !== undefined) {
      out.pinnedAt = pinnedAt;
      if (pinScope === 'sidebar') out.pinScope = 'sidebar';
    }
    return out;
  }

  private cloneNoProjectWithPin(
    np: NoProject | undefined,
    pinned: boolean,
    pinnedAt: number | undefined,
    pinScope: 'sidebar' | undefined,
  ): NoProject {
    const out: NoProject = {
      sidebarPins: np?.sidebarPins,
      sessionSort: np?.sessionSort,
      sessionOrder: np?.sessionOrder,
      pinnedSessionSort: np?.pinnedSessionSort,
      pinnedSessionOrder: np?.pinnedSessionOrder,
      pinnedProjectOrder: np?.pinnedProjectOrder,
      pinnedBotOrder: np?.pinnedBotOrder,
      pinnedProjectSort: np?.pinnedProjectSort,
    };
    if (pinned && pinnedAt !== undefined) {
      out.pinnedAt = pinnedAt;
      if (pinScope === 'sidebar') out.pinScope = 'sidebar';
    }
    return out;
  }

  private cloneTaskWithPin(
    t: TaskSummary,
    pinned: boolean,
    pinnedAt: number | undefined,
    pinScope: PinScope | undefined,
    archivedAt?: number,
  ): TaskSummary {
    const out: TaskSummary = {
      id: t.id,
      hostId: t.hostId,
      hostName: t.hostName,
      projectPath: t.projectPath,
      projectName: t.projectName,
      title: t.title,
      workflowId: t.workflowId,
      workflowName: t.workflowName,
      status: t.status,
      end: t.end,
      steps: t.steps,
      at: t.at,
      needsYou: t.needsYou,
      needKinds: t.needKinds,
      error: t.error,
      running: t.running,
      branch: t.branch,
      worktreePath: t.worktreePath,
      agents: t.agents,
      archivedAt: archivedAt !== undefined ? archivedAt : t.archivedAt,
      unread: t.unread,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
      endedAt: t.endedAt,
      from: t.from,
    };
    if (pinned && pinnedAt !== undefined) {
      out.pinnedAt = pinnedAt;
      if (pinScope !== undefined) out.pinScope = pinScope;
    }
    return out;
  }

  private cloneTaskViewWithSummary(view: TaskViewSummary, summary: TaskSummary): TaskViewSummary {
    return {
      summary,
      workflow: view.workflow,
      fullWorkflow: view.fullWorkflow,
      text: view.text,
      pace: view.pace,
      paceReason: view.paceReason,
      workflowHash: view.workflowHash,
      pins: view.pins,
      notes: view.notes,
      rounds: view.rounds,
      fullRounds: view.fullRounds,
      waiting: view.waiting,
      arrows: view.arrows,
      needs: view.needs,
      from: view.from,
      deliverables: view.deliverables,
      keptWorktrees: view.keptWorktrees,
    };
  }

  projectConnectionGuard(hostId: string): () => boolean {
    const client = this.clients.get(hostId);
    const pairing = this.hostPairingKey(hostId);
    const generation = this.hostConnectionGeneration(hostId);
    return (): boolean => this.clients.get(hostId) === client && this.hostPairingKey(hostId) === pairing &&
      this.hostConnectionGeneration(hostId) === generation;
  }

  projectWriteGuard(hostId: string): () => boolean {
    if (!this.clients.has(hostId) || !this.hostOnline(hostId)) return (): boolean => false;
    const allowed = this.hostWriteGuard(hostId);
    const pairing = this.hostPairingKey(hostId);
    return (): boolean => allowed() && this.hostPairingKey(hostId) === pairing;
  }

  projectEditGuard(hostId: string, path: string): () => boolean {
    const allowed = this.projectWriteGuard(hostId);
    const owner = this.workflowOwner();
    const project = this.projectFor(hostId, path);
    if (!project) return (): boolean => false;
    const archived = project.archivedAt;
    return (): boolean => {
      const live = this.projectFor(hostId, path);
      return allowed() && owner === this.workflowOwner() && live !== undefined && live.archivedAt === archived;
    };
  }

  // Project cards display the owning project for linked folders. Keep the actual folder for writes.
  private matchesProjectFolder(hostId: string, folder: string, shown: string): boolean {
    return folder === shown ||
      projectGroupPath(activeProjectOwnerByPath(this.projectsForHost(hostId)), folder) === shown;
  }

  private archiveProjectPath(hostId: string, folder: string, scratch?: boolean): string | null {
    return projectGroupPath(activeProjectOwnerByPath(this.projectsForHost(hostId)), folder, scratch);
  }

  private archiveProjectChanged(hostId: string): boolean {
    this.showToast(needWords(this.effectiveAppLanguage()).archiveMoved, '', undefined, 'alert');
    void this.refreshHostProjects(hostId);
    return false;
  }

  canEditSession(session: SessionSummary): boolean {
    if (session.origin !== 'bot_work') return true;
    const visibility = session.bot?.visibility;
    if (visibility !== undefined) return visibility === 'project';
    return this.resolveBotForSession(session.hostId, session.bot)?.showWorkInProjects === true;
  }

  sessionWriteGuard(id: string, requireEditable: boolean = false, shown?: SessionSummary): () => boolean {
    const session = this.findSession(id);
    if (!session || !id.startsWith(session.hostId + '/') || (shown && (shown.hostId !== session.hostId ||
      shown.id !== id || shown.createdAt !== session.createdAt || shown.scratch !== session.scratch))) {
      return (): boolean => false;
    }
    const allowed = this.projectWriteGuard(session.hostId);
    const path = session.projectPath;
    const scratch = session.scratch;
    const created = session.createdAt;
    const displayed = shown?.projectPath ?? path;
    return (): boolean => {
      const live = this.findSession(id);
      return allowed() && live !== undefined && live.hostId === session.hostId && live.archivedAt === undefined &&
        live.projectPath === path && live.scratch === scratch && live.createdAt === created &&
        this.matchesProjectFolder(live.hostId, path, displayed) && (!requireEditable || this.canEditSession(live));
    };
  }

  projectPinGuard(hostId: string, path: string | null): () => boolean {
    const allowed = this.projectWriteGuard(hostId);
    const project = path === null ? undefined : this.projectFor(hostId, path);
    const pin = path === null ? this.noProjectByHost[hostId] : project;
    const at = pin?.pinnedAt;
    const scope = pin?.pinScope;
    return (): boolean => {
      const live = path === null ? this.noProjectByHost[hostId] : this.projectFor(hostId, path);
      return allowed() && (path === null || (project !== undefined && live !== undefined)) &&
        live?.pinnedAt === at && live?.pinScope === scope;
    };
  }

  sessionPinGuard(id: string): () => boolean {
    const allowed = this.sessionWriteGuard(id, true);
    const session = this.findSession(id);
    const at = session?.pinnedAt;
    const scope = session?.pinScope;
    return (): boolean => {
      const live = this.findSession(id);
      return allowed() && live !== undefined && live.pinnedAt === at && live.pinScope === scope;
    };
  }

  async pinProject(
    hostId: string,
    projectPath: string | null,
    pinned: boolean,
    scope?: ContainerPinScope,
  ): Promise<boolean> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) return false;
    const sidebarPins = this.hostSupportsSidebarPins(hostId);
    const payload = buildProjectPinPayload(projectPath, pinned, scope, sidebarPins);
    if (payload === null) return false;

    if (IOS_PARITY_UI) {
      // Wait for the host. A refusal must not put back a snapshot from another list or account.
      const owned = this.projectWriteGuard(hostId);
      const current = this.projectPinGuard(hostId, projectPath);
      if (!current()) return false;
      try {
        const res = await client.call(client.wire.pinProject(payload.path, payload.pinned, payload.scope),
          undefined, current, 'noReplay');
        if (!current()) {
          // A change event can publish the host timestamp before its acknowledgement.
          const live = projectPath === null ? this.noProjectByHost[hostId] : this.projectFor(hostId, projectPath);
          return owned() && live !== undefined &&
            effectiveContainerPinScope(live.pinnedAt, live.pinScope) === (pinned ? payload.scope ?? 'global' : null);
        }
        const reply = projectPath === null ? res.noProject :
          res.updatedProject ?? res.projects?.find((p: LiveProject): boolean => p.path === projectPath);
        const at = pinned ? reply?.pinnedAt ?? Date.now() : undefined;
        const place = pinned && (reply ? reply.pinScope === 'sidebar' : payload.scope === 'sidebar') ? 'sidebar' : undefined;
        if (projectPath === null) {
          this.noProjectByHost = recordSet(this.noProjectByHost, hostId,
            this.cloneNoProjectWithPin(this.noProjectByHost[hostId], pinned, at, place));
        } else {
          const rows = this.hostProjectsByHost[hostId].map((p: LiveProject): LiveProject =>
            p.path === projectPath ? this.cloneProjectWithPin(p, pinned, at, place) : p);
          this.hostProjectsByHost = recordSet(this.hostProjectsByHost, hostId, rows);
        }
        this.onSessionCardChange?.();
        this.saveListsToCache(hostId);
        return true;
      } catch {
        return false;
      }
    }

    const prevProjects = this.hostProjectsByHost[hostId];
    const prevNoProject = this.noProjectByHost[hostId];
    const now = Date.now();
    const nextPinScope: 'sidebar' | undefined = payload.scope === 'sidebar' ? 'sidebar' : undefined;
    if (projectPath !== null) {
      const list = prevProjects ?? [];
      const nextList: LiveProject[] = list.map((p: LiveProject): LiveProject => {
        if (p.path !== projectPath) return p;
        return this.cloneProjectWithPin(p, pinned, pinned ? now : undefined, nextPinScope);
      });
      this.hostProjectsByHost = recordSet(this.hostProjectsByHost, hostId, nextList);
    } else {
      const nextNp: NoProject = this.cloneNoProjectWithPin(
        prevNoProject,
        pinned,
        pinned ? now : undefined,
        nextPinScope,
      );
      this.noProjectByHost = recordSet(this.noProjectByHost, hostId, nextNp);
    }

    try {
      const res = await client.call(client.wire.pinProject(payload.path, payload.pinned, payload.scope));
      if (res.projects !== undefined) {
        this.hostProjectsByHost = recordSet(this.hostProjectsByHost, hostId, res.projects);
      }
      if (res.updatedProject !== undefined) {
        this.upsertHostProject(hostId, res.updatedProject);
      }
      if (res.noProject !== undefined) {
        this.noProjectByHost = recordSet(this.noProjectByHost, hostId, res.noProject);
      }
      this.saveListsToCache(hostId);
      return true;
    } catch {
      if (projectPath !== null) {
        if (prevProjects !== undefined) {
          this.hostProjectsByHost = recordSet(this.hostProjectsByHost, hostId, prevProjects);
        }
      } else if (prevNoProject !== undefined) {
        this.noProjectByHost = recordSet(this.noProjectByHost, hostId, prevNoProject);
      } else {
        this.noProjectByHost = recordDropKey(this.noProjectByHost, hostId);
      }
      return false;
    }
  }

  /**
   * Pins or unpins a Bot:
   * - On a host with sidebarPins: show the change now and retire the local pin only after the reply.
   * - On a host without sidebarPins: never calls `bots.pin`; keeps phone-local marks for `'global'`/Unpin
   *   and refuses `'sidebar'`.
   */
  async pinBot(
    hostId: string,
    botId: string,
    pinned: boolean,
    scope?: ContainerPinScope,
  ): Promise<boolean> {
    const sidebarPins = this.hostSupportsSidebarPins(hostId);
    const localKey = `${hostId}/${botId}`;
    if (!sidebarPins) {
      if (pinned && scope === 'sidebar') return false;
      const hadLocal = this.localBotPinnedKeys.includes(localKey);
      if (pinned && !hadLocal) {
        this.localBotPinnedKeys = [localKey].concat(this.localBotPinnedKeys);
        if (!this.demoOnly) writeStoredStringListPref('botsTabPinnedKeys', this.localBotPinnedKeys);
      } else if (!pinned && hadLocal) {
        this.localBotPinnedKeys = this.localBotPinnedKeys.filter((k: string): boolean => k !== localKey);
        if (!this.demoOnly) writeStoredStringListPref('botsTabPinnedKeys', this.localBotPinnedKeys);
      }
      return true;
    }

    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) return false;
    const payload = buildBotPinPayload(botId, pinned, scope, true);
    if (payload === null) return false;

    const pins: Record<string, BotPinEntry> = this.botPinsByHost[hostId] ?? {};
    const previous = pins[botId];
    const next = recordDropKey(pins, botId);
    if (pinned) {
      next[botId] = payload.scope === 'sidebar'
        ? { pinnedAt: Date.now(), pinScope: 'sidebar' }
        : { pinnedAt: Date.now() };
    }
    const hadLocal = this.localBotPinnedKeys.includes(localKey);
    if (hadLocal) this.pendingLocalBotPins.add(localKey);
    this.botPinsByHost = recordSet(this.botPinsByHost, hostId, next);

    let res: LiveSessionUpdate;
    try {
      res = await client.call(client.wire.pinBot(payload.botId, payload.pinned, payload.scope));
    } catch {
      this.pendingLocalBotPins.delete(localKey);
      const current: Record<string, BotPinEntry> = this.botPinsByHost[hostId] ?? {};
      const restored = previous === undefined ? recordDropKey(current, botId) : recordSet(current, botId, previous);
      this.botPinsByHost = recordSet(this.botPinsByHost, hostId, restored);
      if (hadLocal && !this.localBotPinnedKeys.includes(localKey)) {
        this.localBotPinnedKeys = [localKey].concat(this.localBotPinnedKeys);
        if (!this.demoOnly) writeStoredStringListPref('botsTabPinnedKeys', this.localBotPinnedKeys);
      }
      return false;
    }
    this.pendingLocalBotPins.delete(localKey);
    if (hadLocal) {
      this.localBotPinnedKeys = this.localBotPinnedKeys.filter((key: string): boolean => key !== localKey);
      if (!this.demoOnly) writeStoredStringListPref('botsTabPinnedKeys', this.localBotPinnedKeys);
    }
    if (res.botGroups !== undefined) {
      this.botPinsByHost = recordSet(this.botPinsByHost, hostId, res.botGroups.pins ?? {});
    }
    this.saveListsToCache(hostId);
    return true;
  }

  async pinTask(hostId: string, taskId: string, pinned: boolean, pinScope?: PinScope,
    onApplied?: (current: () => boolean) => void): Promise<boolean> {
    const sidebarPins = this.hostSupportsSidebarPins(hostId);
    const patch = buildTaskPinPatch(pinned, pinScope, sidebarPins);
    if (patch === null) return false;
    if (IOS_PARITY_UI) return this.updateTask(hostId, taskId, patch, onApplied);
    const prevTask = this.tasks.find((t: TaskSummary): boolean => t.hostId === hostId && t.id === taskId);
    const viewKey = `${hostId}/${taskId}`;
    const prevView = this.taskViews[viewKey];
    const now = Date.now();
    if (prevTask !== undefined) {
      this.tasks = this.tasks.map((t: TaskSummary): TaskSummary => {
        if (t.hostId !== hostId || t.id !== taskId) return t;
        return this.cloneTaskWithPin(t, pinned, pinned ? now : undefined, patch.pinScope);
      });
    }
    if (prevView !== undefined) {
      const summaryCopy: TaskSummary = this.cloneTaskWithPin(
        prevView.summary,
        pinned,
        pinned ? now : undefined,
        patch.pinScope,
      );
      this.taskViews = recordSet(this.taskViews, viewKey, this.cloneTaskViewWithSummary(prevView, summaryCopy));
    }
    const ok = await this.updateTask(hostId, taskId, patch);
    if (!ok) {
      if (prevTask !== undefined) {
        this.tasks = this.tasks.map((t: TaskSummary): TaskSummary => {
          if (t.hostId !== hostId || t.id !== taskId) return t;
          return withSessionChanges(t, { pinnedAt: prevTask.pinnedAt, pinScope: prevTask.pinScope });
        });
      }
      const view = this.taskViews[viewKey];
      if (prevView !== undefined && view !== undefined) {
        const summary = withSessionChanges(view.summary, {
          pinnedAt: prevView.summary.pinnedAt, pinScope: prevView.summary.pinScope,
        });
        this.taskViews = recordSet(this.taskViews, viewKey, this.cloneTaskViewWithSummary(view, summary));
      }
      return false;
    }
    return true;
  }

  async archiveTaskClearingPin(hostId: string, taskId: string,
    onApplied?: (current: () => boolean) => void): Promise<PinScope | null | undefined> {
    const prevTask = this.tasks.find((t: TaskSummary): boolean => t.hostId === hostId && t.id === taskId);
    let prevPinScope: PinScope | null = prevTask !== undefined
      ? effectiveSessionPinScope(prevTask.pinnedAt, prevTask.pinScope)
      : null;
    if (IOS_PARITY_UI) {
      if (!prevTask || prevTask.archivedAt !== undefined) {
        this.taskUpdateFailed(true);
        return undefined;
      }
      const archived = await this.updateTask(hostId, taskId, { archived: true, pinned: false },
        (current: () => boolean, before: TaskSummary): void => {
          prevPinScope = effectiveSessionPinScope(before.pinnedAt, before.pinScope);
          onApplied?.(current);
        });
      return archived ? prevPinScope : undefined;
    }
    const prevTasks = this.tasks;
    if (prevTask !== undefined) {
      this.tasks = this.tasks.map((t: TaskSummary): TaskSummary => {
        if (t.hostId !== hostId || t.id !== taskId) return t;
        return this.cloneTaskWithPin(t, false, undefined, undefined, Date.now());
      });
    }
    const ok = await this.updateTask(hostId, taskId, { archived: true });
    if (!ok) {
      this.tasks = prevTasks;
      return undefined;
    }
    return prevPinScope;
  }

  async unarchiveTaskRestoringPin(hostId: string, taskId: string, prevPinScope: PinScope | null): Promise<boolean> {
    if (IOS_PARITY_UI) {
      if (this.taskRow(hostId, taskId)?.archivedAt === undefined) return false;
      const patch: TaskUpdatePatch = { archived: false };
      if (prevPinScope !== null) {
        const pin = buildTaskPinPatch(true, prevPinScope, this.hostSupportsSidebarPins(hostId));
        if (!pin) return false;
        patch.pinned = true;
        patch.pinScope = pin.pinScope;
      }
      return this.updateTask(hostId, taskId, patch);
    }
    const ok = await this.updateTask(hostId, taskId, { archived: false });
    if (ok && prevPinScope !== null) {
      await this.pinTask(hostId, taskId, true, prevPinScope);
    }
    return ok;
  }

  async unarchiveSession(fullSessionId: string): Promise<boolean> {
    const target = this.target(fullSessionId);
    if (target === undefined) return false;
    return this.call(fullSessionId, target, target.client.wire.unarchiveSession(target.id));
  }

  async unarchiveSessionRestoringPin(fullSessionId: string, prevPinScope: PinScope | null,
    canSend?: () => boolean): Promise<boolean> {
    if (IOS_PARITY_UI) {
      const target = this.target(fullSessionId);
      if (!target) return false;
      const hostId = fullSessionId.split('/')[0];
      const owned = this.projectWriteGuard(hostId);
      const current = (): boolean => owned() && (!canSend || canSend());
      if (!current()) return false;
      try {
        await target.client.call(target.client.wire.unarchiveSession(target.id), undefined, current, 'noReplay');
      } catch {
        if (current()) this.issue(fullSessionId, 'action');
        return false;
      }
      if (prevPinScope === null) return owned();
      if (!current()) return false;
      // The unarchive acknowledgement can precede the first live summary.
      const live = this.findSession(fullSessionId);
      if (live && live.archivedAt === undefined) return this.pinSession(fullSessionId, true, prevPinScope, current);
      const payload = buildSessionPinPayload(target.id, true, prevPinScope, this.hostSupportsSidebarPins(hostId));
      if (!payload) return false;
      try {
        await target.client.call(target.client.wire.pinSession(target.id, true, payload.scope), undefined, current, 'noReplay');
        return owned();
      } catch {
        if (current()) this.issue(fullSessionId, 'action');
        return false;
      }
    }
    const ok = await this.unarchiveSession(fullSessionId);
    if (ok && prevPinScope !== null) {
      await this.pinSession(fullSessionId, true, prevPinScope);
    }
    return ok;
  }

  async fetchRunningWork(hostId: string, fullSessionIds: string[]): Promise<RunningWork[]> {
    return (await this.readRunningWork(hostId, fullSessionIds)) ?? [];
  }

  // Removal needs a confirmed list. A failed read cannot establish that nothing is running.
  private async readRunningWork(hostId: string, fullSessionIds: string[], current?: () => boolean): Promise<RunningWork[] | undefined> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) return undefined;
    if (fullSessionIds.length === 0) return [];
    const rawIds = fullSessionIds.map((id: string): string => rawSessionIdOf(id));
    try {
      const res = await client.call(client.wire.runningWork(rawIds), undefined, current);
      return res.runningWork;
    } catch {
      return undefined;
    }
  }

  private taskRow(hostId: string, taskId: string): TaskSummary | undefined {
    return this.tasks.find((row: TaskSummary): boolean => row.hostId === hostId && row.id === taskId);
  }

  private taskStamp(task: TaskSummary, state: boolean, path: string = task.projectPath): string {
    return JSON.stringify([task.hostId, task.id, path, task.workflowId, task.createdAt,
      state ? task.pinnedAt : undefined, state ? task.pinScope : undefined, state ? task.archivedAt : undefined]);
  }

  taskWriteGuard(hostId: string, taskId: string, shown?: TaskSummary): () => boolean {
    const task = this.taskRow(hostId, taskId);
    if (!task) return (): boolean => false;
    const owned = this.projectWriteGuard(hostId);
    const stamp = this.taskStamp(task, true);
    if (shown && this.taskStamp(shown, true, task.projectPath) !== stamp) return (): boolean => false;
    const displayed = shown?.projectPath ?? task.projectPath;
    return (): boolean => {
      const live = this.taskRow(hostId, taskId);
      return owned() && live !== undefined && this.taskStamp(live, true) === stamp &&
        this.matchesProjectFolder(hostId, live.projectPath, displayed);
    };
  }

  private mergeTaskPatch(row: TaskSummary, patch: TaskUpdatePatch, reply: TaskSummary | undefined,
    now: number): TaskSummary {
    const next = withSessionChanges(row, {});
    if (patch.pinned !== undefined) {
      next.pinnedAt = patch.pinned ? reply?.pinnedAt ?? now : undefined;
      next.pinScope = patch.pinned ? reply?.pinScope ?? patch.pinScope : undefined;
    }
    if (patch.archived !== undefined) next.archivedAt = patch.archived ? reply?.archivedAt ?? now : undefined;
    if (patch.unread !== undefined) next.unread = reply?.unread ?? patch.unread;
    if (patch.title !== undefined) next.title = reply?.title ?? patch.title;
    if (reply && reply.updatedAt > next.updatedAt) next.updatedAt = reply.updatedAt;
    return next;
  }

  private async updateListedTask(client: HostSessions, hostId: string, taskId: string,
    patch: TaskUpdatePatch, onApplied?: TaskUpdateApplied): Promise<boolean> {
    const task = this.taskRow(hostId, taskId);
    const key = hostId + '/' + taskId;
    const owner = this.projectWriteGuard(hostId);
    if (!task || !owner()) return this.taskUpdateFailed(true);
    const stamp = this.taskStamp(task, false);
    const existing = this.taskUpdates.get(key);
    // Capture the project before waiting behind another write. Its linked folder can move independently.
    const project = patch.archived === true ? this.archiveProjectPath(hostId, task.projectPath) : undefined;
    const intent = JSON.stringify([patch, project]);
    // Only adjacent identical writes share a result. Read, unread, read must keep all three.
    const queue: TaskUpdateQueue = existing && existing.owned() ? existing : {
      owned: (): boolean => {
        const row = this.taskRow(hostId, taskId);
        return owner() && row !== undefined && this.taskStamp(row, false) === stamp;
      },
      state: this.taskWriteGuard(hostId, taskId, task), intent,
    };
    const previous = queue.tail;
    if (previous && queue.intent === intent) return previous;
    this.taskUpdates.set(key, queue);
    const send = (): Promise<boolean> => this.sendTaskUpdate(client, task, patch, queue, project, onApplied);
    const result = previous ? previous.then(send) : send();
    queue.intent = intent;
    queue.tail = result;
    try {
      return await result;
    } finally {
      if (queue.tail === result && this.taskUpdates.get(key) === queue) this.taskUpdates.delete(key);
    }
  }

  private taskUpdateFailed(changed: boolean): boolean {
    const words = needWords(this.effectiveAppLanguage());
    this.showToast(changed ? words.taskChanged : words.writeFailed, '', undefined, 'alert');
    return false;
  }

  private taskValuesConflict(row: TaskSummary, patch: TaskUpdatePatch, reply?: TaskSummary): boolean {
    return (patch.title !== undefined && row.title !== (reply?.title ?? patch.title)) ||
      (patch.unread !== undefined && row.unread !== (reply?.unread ?? patch.unread));
  }

  private async checkTaskValues(client: HostSessions, queue: TaskUpdateQueue, taskId: string,
    current: () => boolean): Promise<TaskSummary | undefined> {
    const request = client.wire.getTask(taskId);
    queue.checkRequest = request.id;
    try {
      const read = await client.call(request, undefined, current, 'noReplay');
      return read.taskChanged ?? read.taskView?.summary;
    } finally {
      queue.checkRequest = undefined;
    }
  }

  private async sendTaskUpdate(client: HostSessions, task: TaskSummary, patch: TaskUpdatePatch,
    queue: TaskUpdateQueue, project: string | null | undefined, onApplied?: TaskUpdateApplied): Promise<boolean> {
    const hostId = task.hostId;
    const taskId = task.id;
    const key = hostId + '/' + taskId;
    const stamp = this.taskStamp(task, false);
    const owned = (): boolean => this.taskUpdates.get(key) === queue && queue.owned();
    const bound = queue.state;
    const current = (): boolean => owned() && bound();
    const sameProject = (): boolean => project === undefined || this.archiveProjectPath(hostId, task.projectPath) === project;
    const canSend = (): boolean => current() && sameProject();
    const before = this.taskRow(hostId, taskId);
    const beforeDetail = this.taskViews[key]?.summary;
    if (!before || !current() || (before.archivedAt !== task.archivedAt && patch.archived !== false)) {
      return this.taskUpdateFailed(true);
    }
    if (!sameProject()) return this.archiveProjectChanged(hostId);
    try {
      const update = await client.call(client.wire.updateTask(taskId, patch), undefined, canSend, 'noReplay');
      const live = this.taskRow(hostId, taskId);
      const reply = update.taskChanged ?? update.taskView?.summary;
      if (!owned() || !live || (reply && this.taskStamp(reply, false) !== stamp)) return this.taskUpdateFailed(true);
      // A task event can reach the list before the reply. Never overwrite a later pin or archive.
      if (!bound()) {
        if (!reply || this.taskStamp(live, true) !== this.taskStamp(reply, true)) return this.taskUpdateFailed(true);
        queue.state = this.taskWriteGuard(hostId, taskId, live);
        onApplied?.(queue.state, before);
        return true;
      }
      const view = this.taskViews[key];
      const detail = view && this.taskStamp(view.summary, false) === stamp ? view.summary : undefined;
      let values = reply;
      if (patch.title !== undefined || patch.unread !== undefined) {
        // A summary-only event can lead the detail or vice versa. Use the most recent version
        // for just the edited fields. A tie with a concurrent edit needs an authoritative read.
        const latest = detail && detail.updatedAt > live.updatedAt ? detail : live;
        const ambiguous = (live !== before && this.taskValuesConflict(live, patch, reply)) ||
          (detail && detail !== beforeDetail && this.taskValuesConflict(detail, patch, reply));
        if (reply && reply.updatedAt > 0 && latest.updatedAt > reply.updatedAt) {
          values = latest;
        } else if (ambiguous && (!reply || !reply.updatedAt || !latest.updatedAt || latest.updatedAt === reply.updatedAt)) {
          const checked = await this.checkTaskValues(client, queue, taskId, current);
          if (!current()) return this.taskUpdateFailed(true);
          if (!checked || this.taskStamp(checked, false) !== stamp) return this.taskUpdateFailed(false);
          // An event arriving during the read has already refreshed the live task.
          if (this.taskRow(hostId, taskId) !== live || this.taskViews[key] !== view) return true;
          if (checked.updatedAt < latest.updatedAt) return this.taskUpdateFailed(false);
          values = checked;
        }
      }
      const now = Date.now();
      const applied = this.mergeTaskPatch(live, patch, values, now);
      this.upsertTask(applied);
      queue.state = this.taskWriteGuard(hostId, taskId, applied);
      onApplied?.(queue.state, before);
      if (view && detail) {
        this.taskViews = recordSet(this.taskViews, key, withSessionChanges(view, {
          summary: this.mergeTaskPatch(detail, patch, values, now),
        }));
      }
      this.scheduleNotificationSync();
      return true;
    } catch (err) {
      if ((err instanceof HostRequestNotStarted || isUnsentHostRequest(err as Error)) && owned() && !sameProject()) {
        return this.archiveProjectChanged(hostId);
      }
      return this.taskUpdateFailed(!current());
    }
  }

  async updateTask(hostId: string, taskId: string, patch: TaskUpdatePatch,
    onApplied?: TaskUpdateApplied): Promise<boolean> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) return IOS_PARITY_UI ? this.taskUpdateFailed(true) : false;
    const safePatch: TaskUpdatePatch = {};
    if (patch.title !== undefined) safePatch.title = patch.title;
    if (patch.pinned !== undefined) safePatch.pinned = patch.pinned;
    if (patch.archived !== undefined) safePatch.archived = patch.archived;
    if (patch.unread !== undefined) safePatch.unread = patch.unread;
    if (patch.pinScope !== undefined && this.hostSupportsSidebarPins(hostId) && patch.pinned === true) {
      safePatch.pinScope = patch.pinScope;
    }
    if (IOS_PARITY_UI) return this.updateListedTask(client, hostId, taskId, safePatch, onApplied);
    try {
      const res = await client.call(client.wire.updateTask(taskId, safePatch));
      if (res.taskChanged !== undefined) this.upsertTask(res.taskChanged);
      return true;
    } catch {
      return false;
    }
  }

  async deleteTask(hostId: string, taskId: string, current?: () => boolean): Promise<boolean> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId) || (current && !current())) return false;
    try {
      await client.call(client.wire.deleteTask(taskId, current), undefined, current, current ? 'noReplay' : undefined);
      if (!current || current()) this.removeTaskLocal(hostId, taskId);
      return true;
    } catch {
      return false;
    }
  }

  isHomeNodeOpen(nodeId: string, defaultOpen: boolean): boolean {
    const choice = this.homeFolds[nodeId];
    return choice !== undefined ? choice : defaultOpen;
  }

  setHomeNodeFold(nodeId: string, open: boolean): void {
    const updatedOrder = this.homeFoldOrder.filter((k: string): boolean => k !== nodeId).concat(nodeId);
    const trimmedOrder = updatedOrder.length > 400
      ? updatedOrder.slice(updatedOrder.length - 400)
      : updatedOrder;
    const next: Record<string, boolean> = {};
    for (let i = 0; i < trimmedOrder.length; i++) {
      const k = trimmedOrder[i];
      if (k === nodeId) {
        next[k] = open;
      } else if (this.homeFolds[k] !== undefined) {
        next[k] = this.homeFolds[k];
      }
    }
    this.homeFoldOrder = trimmedOrder;
    this.homeFolds = next;
    if (!this.demoOnly) writeHomeFolds(this.homeFoldOrder, next);
  }

  private setHomeFoldsBatch(keys: string[], open: boolean): void {
    if (keys.length === 0) return;
    const targetKeys = new Set<string>();
    const targetList: string[] = [];
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (!targetKeys.has(key)) {
        targetKeys.add(key);
        targetList.push(key);
      }
    }
    const updatedOrder = this.homeFoldOrder
      .filter((k: string): boolean => !targetKeys.has(k))
      .concat(targetList);
    const trimmedOrder = updatedOrder.length > 400
      ? updatedOrder.slice(updatedOrder.length - 400)
      : updatedOrder;
    const next: Record<string, boolean> = {};
    for (let i = 0; i < trimmedOrder.length; i++) {
      const k = trimmedOrder[i];
      if (targetKeys.has(k)) {
        next[k] = open;
      } else if (this.homeFolds[k] !== undefined) {
        next[k] = this.homeFolds[k];
      }
    }
    this.homeFoldOrder = trimmedOrder;
    this.homeFolds = next;
    if (!this.demoOnly) writeHomeFolds(this.homeFoldOrder, next);
  }

  setHomeHostFolds(hostIds: string[], open: boolean): void {
    const keys: string[] = [];
    for (let i = 0; i < hostIds.length; i++) {
      keys.push(homeHostFoldKey(hostIds[i]));
    }
    this.setHomeFoldsBatch(keys, open);
  }

  setHomeProjectFolds(foldKeys: string[], open: boolean): void {
    this.setHomeFoldsBatch(foldKeys, open);
  }

  ensureHomeProjectExpanded(hostId: string, projectPath: string | null): void {
    if (this.homeProjectStyle !== 'tree') return;
    const key = homeProjectFoldKey(hostId, projectPath);
    if (this.homeFolds[key] === true) return;
    this.setHomeNodeFold(key, true);
  }

  toggleHomeNodeFold(nodeId: string, defaultOpen: boolean): void {
    const nextOpen = !this.isHomeNodeOpen(nodeId, defaultOpen);
    this.setHomeNodeFold(nodeId, nextOpen);
    if (nextOpen) {
      const marker = '/task/';
      const idx = nodeId.indexOf(marker);
      if (idx > 0) {
        const hostId = nodeId.substring(0, idx);
        const taskId = nodeId.substring(idx + marker.length);
        void this.loadTaskView(hostId, taskId);
        void this.loadTaskSessions(hostId, taskId);
      }
    }
  }

  taskViewFor(hostId: string, taskId: string): TaskViewSummary | undefined {
    return this.taskViews[`${hostId}/${taskId}`];
  }

  async refreshTasks(hostId: string): Promise<void> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) return;
    const report = this.trackHomeList(hostId, client, 'tasks');
    try {
      const update = await client.call(client.wire.listTasks());
      if (this.clients.get(hostId) !== client) return;
      report(update.tasks === undefined ? 'failed' : 'ready');
      if (update.tasks !== undefined) {
        this.dropGoneTaskViews(hostId, update.tasks);
        this.tasks = this.tasks.filter((t: TaskSummary): boolean => t.hostId !== hostId).concat(update.tasks);
        this.saveListsToCache(hostId);
        this.prefetchTasksMeta(hostId, update.tasks);
        this.markListRead(hostId, 'tasks');
      }
    } catch (error) {
      report(this.isMethodUnavailable(error as Error) ? 'unsupported' : 'failed');
      if (this.isMethodUnavailable(error)) this.markListRead(hostId, 'tasks');
    }
  }

  /** Forgets what tasks looked like that were deleted on the computer while this device was away. */
  private dropGoneTaskViews(hostId: string, listed: TaskSummary[]): void {
    const ids = new Set<string>(listed.map((t: TaskSummary): string => t.id));
    for (const task of this.tasks) {
      if (task.hostId !== hostId || ids.has(task.id)) continue;
      const key = `${hostId}/${task.id}`;
      this.taskViewLoadedAt.delete(key);
      if (this.taskViews[key] !== undefined) this.taskViews = recordDropKey(this.taskViews, key);
    }
  }

  private prefetchTasksMeta(hostId: string, hostTasks: TaskSummary[]): void {
    const live = hostTasks
      .filter((t: TaskSummary): boolean => t.archivedAt === undefined)
      .slice()
      .sort((a: TaskSummary, b: TaskSummary): number => b.updatedAt - a.updatedAt)
      .slice(0, 20);
    for (let i = 0; i < live.length; i++) {
      const task = live[i];
      void this.loadTaskView(hostId, task.id, task.updatedAt);
      if (this.hasMissingTaskSessions(hostId, task)) {
        void this.loadTaskSessions(hostId, task.id);
      }
    }
  }

  private hasMissingTaskSessions(hostId: string, task: TaskSummary): boolean {
    for (let i = 0; i < task.steps.length; i++) {
      const sid = task.steps[i].sessionId;
      if (sid !== undefined && sid.length > 0 && this.findSession(`${hostId}/${sid}`) === undefined) {
        return true;
      }
    }
    return false;
  }

  async loadTaskView(hostId: string, taskId: string, expectedUpdatedAt?: number): Promise<void> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) return;
    const key = `${hostId}/${taskId}`;
    if (expectedUpdatedAt !== undefined && this.taskViewLoadedAt.get(key) === expectedUpdatedAt &&
      this.taskViews[key] !== undefined) {
      return;
    }
    if (this.taskViewInFlight.has(key)) return;
    this.taskViewInFlight.add(key);
    try {
      const update = await client.call(client.wire.getTask(taskId));
      if (this.clients.get(hostId) !== client) return;
      if (update.taskView !== undefined) {
        this.upsertTaskView(hostId, update.taskView);
      }
    } catch {
      // Older hosts or deleted tasks simply stay on the summary.
    } finally {
      this.taskViewInFlight.delete(key);
    }
  }

  async loadTaskSessions(hostId: string, taskId: string): Promise<void> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) return;
    const key = `${hostId}/${taskId}`;
    if (this.taskSessionsInFlight.has(key)) return;
    this.taskSessionsInFlight.add(key);
    try {
      await client.call(client.wire.listTaskSessions(taskId));
    } catch {
      // Older hosts or deleted tasks simply omit step session metadata.
    } finally {
      this.taskSessionsInFlight.delete(key);
      this.scheduleNotificationSync();
    }
  }

  private upsertTask(task: TaskSummary): void {
    const idx = this.tasks.findIndex((t: TaskSummary): boolean => t.hostId === task.hostId && t.id === task.id);
    if (idx >= 0) {
      const next = this.tasks.slice();
      next[idx] = task;
      this.tasks = next;
    } else {
      this.tasks = this.tasks.concat(task);
    }
    this.saveListsToCache(task.hostId);
    if (task.archivedAt === undefined && this.hasMissingTaskSessions(task.hostId, task)) {
      void this.loadTaskSessions(task.hostId, task.id);
    }
  }

  private upsertTaskView(hostId: string, view: TaskViewSummary): void {
    const key = `${hostId}/${view.summary.id}`;
    this.taskViewLoadedAt.set(key, view.summary.updatedAt);
    const next: Record<string, TaskViewSummary> = {};
    const keys = Object.keys(this.taskViews);
    for (let i = 0; i < keys.length; i++) {
      next[keys[i]] = this.taskViews[keys[i]];
    }
    next[key] = view;
    this.taskViews = next;
  }

  private removeTaskLocal(hostId: string, taskId: string): void {
    const key = `${hostId}/${taskId}`;
    this.forgetWorkflowNote(hostId, taskId);
    this.taskViewLoadedAt.delete(key);
    this.tasks = this.tasks.filter((t: TaskSummary): boolean => !(t.hostId === hostId && t.id === taskId));
    if (this.taskViews[key] !== undefined) {
      const next: Record<string, TaskViewSummary> = {};
      const keys = Object.keys(this.taskViews);
      for (let i = 0; i < keys.length; i++) {
        if (keys[i] !== key) next[keys[i]] = this.taskViews[keys[i]];
      }
      this.taskViews = next;
    }
    this.saveListsToCache(hostId);
  }

  // MARK: Display helpers for Routines, Tasks, Workflows & Overview

  agentDisplayName(hostId: string, agentId: string): string {
    const live = this.hostAgentsByHost[hostId] ?? [];
    for (let i = 0; i < live.length; i++) {
      if (live[i].id === agentId && live[i].name.length > 0) return live[i].name;
    }
    const all = this.allAgentsByHost[hostId] ?? [];
    for (let i = 0; i < all.length; i++) {
      if (all[i].id === agentId && all[i].name.length > 0) return all[i].name;
    }
    if (agentId === 'claude-code') return 'Claude Code';
    if (agentId === 'codex') return 'Codex';
    if (agentId === 'opencode') return 'OpenCode';
    if (agentId === 'pi') return 'Pi';
    return agentId;
  }

  harnessDisplayName(hostId: string, agentId: string): string {
    const all = this.allAgentsByHost[hostId] ?? [];
    for (let i = 0; i < all.length; i++) {
      if (all[i].id === agentId && all[i].harnessName !== undefined && all[i].harnessName!.length > 0) {
        return all[i].harnessName!;
      }
    }
    const harness = agentId.split(':')[0];
    if (harness === 'claude-code') return 'Claude Code';
    if (harness === 'codex') return 'Codex';
    if (harness === 'opencode') return 'OpenCode';
    if (harness === 'pi') return 'Pi';
    return this.agentDisplayName(hostId, agentId);
  }

  projectNameFor(hostId: string, projectPath: string): string {
    const projs = this.hostProjectsByHost[hostId] ?? [];
    for (let i = 0; i < projs.length; i++) {
      if (projs[i].path === projectPath && projs[i].name.length > 0) return projs[i].name;
    }
    const trimmed = projectPath.replace(/[\\/]+$/, '');
    const parts = trimmed.split(/[\\/]/);
    return parts.length > 0 && parts[parts.length - 1].length > 0 ? parts[parts.length - 1] : projectPath;
  }

  // MARK: Routines CRUD, runs & routine_change approval (mirroring iOS RoutinesStore & HostClient+Routines)

  routineFor(hostId: string, routineId: string): Routine | undefined {
    for (let i = 0; i < this.routines.length; i++) {
      if (this.routines[i].hostId === hostId && this.routines[i].id === routineId) return this.routines[i];
    }
    return undefined;
  }

  routineRunsFor(hostId: string, routineId: string): RoutineRun[] {
    return this.routineRunsByKey[`${hostId}/${routineId}`] ?? [];
  }

  private cloneRoutineWithRuns(routine: Routine, activeRun: RoutineRun | undefined, lastRun: RoutineRun | undefined): Routine {
    const next: Routine = {
      id: routine.id,
      hostId: routine.hostId,
      name: routine.name,
      prompt: routine.prompt,
      agentId: routine.agentId,
      projectPath: routine.projectPath,
      botId: routine.botId,
      botFullAccess: routine.botFullAccess,
      options: routine.options,
      trigger: routine.trigger,
      scope: routine.scope,
      timeLimitMinutes: routine.timeLimitMinutes,
      enabled: routine.enabled,
      createdAt: routine.createdAt,
      updatedAt: routine.updatedAt,
      checkedThrough: routine.checkedThrough,
      state: routine.state,
      nextRunAt: routine.nextRunAt,
      pause: routine.pause,
      pausePercent: routine.pausePercent,
      activeRun,
      lastRun,
      unseen: routine.unseen,
      sessions: routine.sessions,
    };
    return next;
  }

  private upsertRoutineLocal(routine: Routine): void {
    this.routineReads.get(routine.hostId)?.add(routine.id);
    const idx = this.routines.findIndex((r: Routine): boolean => r.hostId === routine.hostId && r.id === routine.id);
    if (idx >= 0) {
      const next = this.routines.slice();
      next[idx] = routine;
      this.routines = next;
    } else {
      this.routines = this.routines.concat([routine]);
    }
  }

  private removeRoutineLocal(hostId: string, routineId: string): void {
    this.routineReads.get(hostId)?.add(routineId);
    this.routines = this.routines.filter((r: Routine): boolean => !(r.hostId === hostId && r.id === routineId));
    this.routineRunsByKey = recordDropKey(this.routineRunsByKey, `${hostId}/${routineId}`);
  }

  private recordRoutineRunLocal(hostId: string, run: RoutineRun): void {
    const routine = this.routineFor(hostId, run.routineId);
    if (routine !== undefined) {
      if (isRunActive(run.status)) {
        this.upsertRoutineLocal(this.cloneRoutineWithRuns(routine, run, routine.lastRun));
      } else if (routine.activeRun === undefined || routine.activeRun.id === run.id) {
        const last = replacesLastRun(routine.lastRun, run) ? run : routine.lastRun;
        this.upsertRoutineLocal(this.cloneRoutineWithRuns(routine, undefined, last));
      }
    }
    const key = `${hostId}/${run.routineId}`;
    const existing = this.routineRunsByKey[key];
    if (existing !== undefined) {
      const idx = existing.findIndex((r: RoutineRun): boolean => r.id === run.id);
      const nextRuns = existing.slice();
      if (idx >= 0) nextRuns[idx] = run;
      else if (isRunActive(run.status) || replacesLastRun(existing[0], run)) nextRuns.unshift(run);
      this.routineRunsByKey = recordSet(this.routineRunsByKey, key, nextRuns);
    }
  }

  private installRoutineList(hostId: string, rows: Routine[]): void {
    this.routines = this.routines.filter((r: Routine): boolean => r.hostId !== hostId).concat(rows);
    this.routinesLoadedByHost = recordSet(this.routinesLoadedByHost, hostId, true);
    this.routinesUnsupportedByHost = recordDropKey(this.routinesUnsupportedByHost, hostId);
    this.routinesErrorByHost = recordDropKey(this.routinesErrorByHost, hostId);
    this.routinesFallbackErrorByHost.delete(hostId);
  }

  private async readRoutineList(hostId: string, client: HostSessions, current?: () => boolean,
    onStart?: (cancel: () => void) => void): Promise<Routine[] | undefined> {
    const generation = this.hostConnectionGeneration(hostId);
    const changed = new Set<string>();
    this.routineReads.set(hostId, changed);
    const report = this.trackHomeList(hostId, client, 'routines');
    const valid = (): boolean => this.routineReads.get(hostId) === changed && this.clients.get(hostId) === client &&
      this.hostConnectionGeneration(hostId) === generation && (!current || current());
    try {
      const request = client.wire.listRoutines();
      onStart?.((): void => client.cancelRequest(request.id));
      const res = await client.call(request, undefined, current);
      if (!valid()) return undefined;
      if (res.fullRoutines === undefined) throw new Error('Missing routines');
      const fresh = res.fullRoutines.filter((row: Routine): boolean => !changed.has(row.id));
      const newer = this.routines.filter((row: Routine): boolean => row.hostId === hostId && changed.has(row.id));
      report('ready');
      this.installRoutineList(hostId, fresh.concat(newer));
      this.refreshPendingAsks();
      // A row touched during this read needs its own fresh check before a write.
      return fresh;
    } catch (error) {
      if (!valid()) return undefined;
      report(this.isMethodUnavailable(error as Error) ? 'unsupported' : 'failed');
      throw error as Error;
    } finally {
      if (this.routineReads.get(hostId) === changed) this.routineReads.delete(hostId);
    }
  }

  async refreshRoutines(hostId: string, onStart?: (cancel: () => void) => void, current?: () => boolean): Promise<void> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) return;
    try {
      if (await this.readRoutineList(hostId, client, current, onStart)) this.markListRead(hostId, 'routines');
    } catch (error) {
      if (current && !current()) return;
      if (this.isMethodUnavailable(error)) {
        this.routinesUnsupportedByHost = recordSet(this.routinesUnsupportedByHost, hostId, true);
        this.routinesLoadedByHost = recordDropKey(this.routinesLoadedByHost, hostId);
        this.routinesErrorByHost = recordDropKey(this.routinesErrorByHost, hostId);
        this.routinesFallbackErrorByHost.delete(hostId);
        this.markListRead(hostId, 'routines');
        return;
      }
      this.routinesUnsupportedByHost = recordDropKey(this.routinesUnsupportedByHost, hostId);
      let kind: AppStoreFallbackErrorKind | undefined;
      if (error instanceof HostCallError && error.code === 'routines_problem') {
        if (error.reason === 'corrupt') kind = 'routines_corrupt';
        if (error.reason === 'newer') kind = 'routines_newer';
      }
      const message = error instanceof Error ? error.message : '';
      if (message.trim().length === 0) kind = 'load_routines';
      if (kind === undefined) this.routinesFallbackErrorByHost.delete(hostId);
      else this.routinesFallbackErrorByHost.set(hostId, kind);
      const msg = kind !== undefined ? this.fallbackError(kind)
        : error instanceof HostResponseError ? rpcFailureWords(error, this.effectiveAppLanguage()) : message;
      this.routinesErrorByHost = recordSet(this.routinesErrorByHost, hostId, msg);
    }
  }

  async fetchFreshRoutine(hostId: string, routineId: string, current?: () => boolean,
    onStart?: (cancel: () => void) => void): Promise<Routine | undefined> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const fresh = await this.readRoutineList(hostId, client, current, onStart);
    return fresh?.find((r: Routine): boolean => r.id === routineId);
  }

  async createRoutine(hostId: string, draft: RoutineDraft, current?: () => boolean): Promise<Routine> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const res = await client.call(client.wire.createRoutine(draft), undefined, current, current ? 'noReplay' : undefined);
    if (current && !current()) throw new Error('Routine changed');
    if (res.routineChanged === undefined) throw new Error('Missing routine');
    this.upsertRoutineLocal(res.routineChanged);
    return res.routineChanged;
  }

  async updateRoutine(hostId: string, routineId: string, patch: RoutineUpdatePatch, current?: () => boolean): Promise<Routine> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const res = await client.call(client.wire.updateRoutine(routineId, patch), undefined, current, current ? 'noReplay' : undefined);
    if (res.routineChanged === undefined) throw new Error('Missing routine');
    if (!current || current()) this.upsertRoutineLocal(res.routineChanged);
    return res.routineChanged;
  }

  async duplicateRoutine(hostId: string, routine: Routine, copySuffix: string, current?: () => boolean): Promise<Routine> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const generation = this.hostConnectionGeneration(hostId);
    const valid = (): boolean => this.clients.get(hostId) === client && this.hostOnline(hostId) &&
      this.hostConnectionGeneration(hostId) === generation && (!current || current());
    const warning = (): Error => {
      const message = this.effectiveAppLanguage() === 'zh-CN'
        ? '副本可能仍处于开启状态，请在定时任务列表中查看并手动关闭。'
        : 'The copy may still be on. Check the routines list and turn it off.';
      // The route suppresses ordinary errors after a disconnect.
      if (current && !current()) this.showToast(message, '', undefined, 'alert');
      return new Error(message);
    };
    const draft: RoutineDraft = {
      name: `${routine.name} ${copySuffix}`.trim(),
      enabled: false,
      prompt: routine.prompt,
      agentId: routine.agentId,
      projectPath: routine.projectPath ?? null,
      options: routine.options.slice(),
      schedule: routine.trigger.schedule,
      scope: { level: routine.scope.level, web: routine.scope.web },
      timeLimitMinutes: routine.timeLimitMinutes,
    };
    const create = client.wire.createRoutine(draft, row => valid() && row.id !== routine.id);
    const reply = await client.call(create, undefined, valid, 'noReplay');
    const created = reply.routineChanged;
    if (!created || created.hostId !== hostId || created.id === routine.id) throw warning();
    if (valid()) this.upsertRoutineLocal(created);
    if (created.enabled === false) return created;
    if (!valid()) throw warning();

    // Older hosts ignore the initial switch. Never repeat the create.
    let updated: Routine | undefined;
    try {
      const change = client.wire.updateRoutine(created.id, { enabled: false }, row => valid() && row.id === created.id);
      updated = (await client.call(change, undefined, valid, 'noReplay')).routineChanged;
    } catch {
      throw warning();
    }
    if (!valid() || !updated || updated.hostId !== hostId || updated.id !== created.id) throw warning();
    this.upsertRoutineLocal(updated);
    if (updated.enabled !== false) throw warning();
    return updated;
  }

  async deleteRoutine(hostId: string, routineId: string, current?: () => boolean): Promise<void> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    await client.call(client.wire.deleteRoutine(routineId), undefined, current, current ? 'noReplay' : undefined);
    if (!current || current()) this.removeRoutineLocal(hostId, routineId);
  }

  async runRoutineNow(hostId: string, routineId: string, current?: () => boolean): Promise<RoutineRun> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const res = await client.call(client.wire.runRoutineNow(routineId), undefined, current, current ? 'noReplay' : undefined);
    if (res.routineRunEvent === undefined) throw new Error('Missing routine run');
    if (!current || current()) this.recordRoutineRunLocal(hostId, res.routineRunEvent);
    return res.routineRunEvent;
  }

  async loadRoutineRuns(hostId: string, routineId: string, before?: number): Promise<RoutineRunPage> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) return { runs: [] };
    const res = await client.call(client.wire.listRoutineRuns(routineId, before));
    const page: RoutineRunPage = res.routineRunPage ?? { runs: [] };
    const key = `${hostId}/${routineId}`;
    if (before === undefined) {
      this.routineRunsByKey = recordSet(this.routineRunsByKey, key, page.runs);
    } else {
      const prev = this.routineRunsByKey[key] ?? [];
      const seen = new Set<string>(prev.map((r: RoutineRun): string => r.id));
      const merged = prev.slice();
      for (let i = 0; i < page.runs.length; i++) {
        if (!seen.has(page.runs[i].id)) merged.push(page.runs[i]);
      }
      this.routineRunsByKey = recordSet(this.routineRunsByKey, key, merged);
    }
    return page;
  }

  async markRoutineSeen(hostId: string, routineId: string): Promise<void> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    await client.call(client.wire.markRoutineSeen(routineId));
  }

  async cancelRoutineRun(hostId: string, runId: string, current?: () => boolean): Promise<void> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    try {
      await client.call(client.wire.cancelRoutineRun(runId), undefined, current, current ? 'noReplay' : undefined);
    } catch (error) {
      if (error instanceof HostCallError && error.code === 'not_found') return;
      throw error instanceof Error ? error : new Error('Failed to cancel run');
    }
  }

  async answerRoutineChange(fullSessionId: string, entryId: string, decision: RoutineChangeDecision): Promise<void> {
    const hostId = fullSessionId.split('/')[0];
    const rawId = rawSessionIdOf(fullSessionId);
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    await this.sendSessionAnswer(fullSessionId, { client, id: rawId,
      generation: this.hostConnectionGeneration(hostId) }, client.wire.answerRoutineChange(rawId, entryId, decision));
  }

  // MARK: Full Workflow Task actions (mirroring iOS TaskPageModel & HostClient+Tasks)

  async startTask(hostId: string, input: TaskStartInput, draftId: string | undefined,
    selectionCurrent: () => boolean): Promise<TaskViewSummary> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const current = this.hostAccountGuard(hostId, input.agentId, selectionCurrent);
    if (!current()) throw new Error('stale');
    const sent = draftId === undefined ? undefined : this.drafts.submittedVersion(draftId, hostId, input.text);
    const res = await client.call(client.wire.startTask(input), undefined, current);
    if (res.taskView === undefined) throw new Error('Missing started task');
    this.upsertTask(res.taskView.summary);
    this.upsertTaskView(hostId, res.taskView);
    if (draftId !== undefined && sent !== undefined) await this.retireNewDraft(draftId, hostId, sent);
    return res.taskView;
  }

  async reviewTaskRound(hostId: string, taskId: string, roundId: string, approve: boolean, note?: string,
    current?: () => boolean): Promise<TaskViewSummary> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const res = await client.call(client.wire.reviewTaskRound(taskId, roundId, approve, note), undefined,
      current, current ? 'noReplay' : undefined);
    if (res.taskView !== undefined) {
      if (current) return res.taskView;
      this.upsertTask(res.taskView.summary);
      this.upsertTaskView(hostId, res.taskView);
      return res.taskView;
    }
    throw new Error('Missing task view');
  }

  async answerTaskStep(hostId: string, taskId: string, roundId: string, outcome: string, note?: string,
    current?: () => boolean): Promise<TaskViewSummary> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const res = await client.call(client.wire.answerTaskStep(taskId, roundId, outcome, note), undefined,
      current, current ? 'noReplay' : undefined);
    if (res.taskView !== undefined) {
      if (current) return res.taskView;
      this.upsertTask(res.taskView.summary);
      this.upsertTaskView(hostId, res.taskView);
      return res.taskView;
    }
    throw new Error('Missing task view');
  }

  async retryTaskStep(hostId: string, taskId: string, stepId: string, note?: string,
    canSend?: () => boolean): Promise<TaskViewSummary> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const res = await client.call(client.wire.retryTaskStep(taskId, stepId, note), undefined, canSend,
      canSend ? 'noReplay' : undefined);
    if (res.taskView !== undefined) {
      // HostSessions already published this reply. A successful retry invalidates its own send guard.
      if (canSend) return res.taskView;
      this.upsertTask(res.taskView.summary);
      this.upsertTaskView(hostId, res.taskView);
      return res.taskView;
    }
    throw new Error('Missing task view');
  }

  private readonly workflowNotes: Map<string, WorkflowNote> = new Map();
  /** Grows with every change of one that was not typed. */
  workflowNoteRevision: number = 0;

  /** What is typed to a workflow's steps, for who uses its computer now. */
  workflowNote(hostId: string, taskId: string): WorkflowNote {
    const id = workflowNoteId(hostId, taskId, this.workflowOwner());
    let note = this.workflowNotes.get(id);
    if (note === undefined) {
      const changed = (): void => { this.workflowNoteRevision++; };
      note = new WorkflowNote(id, this.drafts, (scope: string, requestId: string): Promise<boolean> =>
        this.checkSend(hostId, scope, requestId), (): string => util.generateRandomUUID(), changed);
      this.workflowNotes.set(id, note);
      // Told too when one that could not be read is read after all.
      this.tileWatchers.set(id, changed);
    }
    return note;
  }

  private forgetWorkflowNote(hostId: string, taskId: string): void {
    const id = workflowNoteId(hostId, taskId, this.workflowOwner());
    this.workflowNotes.delete(id);
    this.tileWatchers.delete(id);
    void this.drafts.discard(id);
  }

  async resolveWorkflowSource(hostId: string, id: string): Promise<SessionSummary | null | undefined> {
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) return undefined;
    try {
      const result = await client.call(client.wire.sessionSummary(id));
      if (client === this.clients.get(hostId)) return client.wire.workflowSource(id, result);
    } catch (error) {
      if (client === this.clients.get(hostId) && (error as HostCallError).code === 'not_found') return null;
    }
    return undefined;
  }

  /** Reads what a workflow's step did without opening its session. */
  async readStepThread(hostId: string, sessionId: string): Promise<SessionThread | undefined> {
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) return undefined;
    try {
      const thread = (await client.call(client.wire.readAheadSnapshot(rawSessionIdOf(sessionId)))).readAheadThread;
      return this.clients.get(hostId) === client ? thread : undefined;
    } catch {
      return undefined;
    }
  }

  /** Stops a workflow that has nothing to lose. False when it has by now, so the user is asked first. */
  async stopEmptyWorkflow(hostId: string, taskId: string): Promise<boolean> {
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) return false;
    // Whoever uses the computer by the time it answers did not ask for this.
    const mine = this.hostWriteGuard(hostId);
    const view = (await client.call(client.wire.getTask(taskId))).taskView;
    if (!view || !mine()) return false;
    this.upsertTaskView(hostId, view);
    if (!activeWorkflow(view.summary)) return true;
    if (!canStopWorkflowImmediately(view.summary, view.deliverables?.length, view.needs)) return false;
    await this.cancelTask(hostId, taskId);
    return true;
  }

  /**
   * Tells the step at work what is typed to it, in its own session, or without one the workflow
   * itself. Returns where it went, undefined when nothing did. Throws `WorkflowStepOver` once the
   * workflow is past that step.
   */
  async sendWorkflowNote(hostId: string, taskId: string, stepId: string, current?: () => boolean): Promise<string | undefined> {
    const note = this.workflowNote(hostId, taskId);
    if (!this.prepareDraftSend(workflowNoteId(hostId, taskId, this.workflowOwner()))) return undefined;
    const client = this.requireHostClient(hostId);
    // Whoever uses the computer by the time it answers did not write this.
    const mine = this.hostWriteGuard(hostId);
    return await note.send(async (): Promise<string> => {
      if (stepId.length === 0) return taskId;
      const view = (await client.call(client.wire.getTask(taskId))).taskView;
      if (view === undefined) throw new Error('Missing task view');
      if (this.clients.get(hostId) === client) this.upsertTaskView(hostId, view);
      if (!activeWorkflow(view.summary) || workflowNoteSession(view.summary) !== stepId) throw new WorkflowStepOver();
      return stepId;
    }, async (words: string, requestId: string): Promise<void> => {
      if (!mine() || (current && !current())) throw new HostRequestNotStarted('offline');
      if (stepId.length === 0) await this.addTaskNote(hostId, taskId, words, requestId, current);
      else await client.call(client.wire.queueText(stepId, words, [], [], requestId), undefined, current, current ? 'noReplay' : undefined);
    });
  }

  async cancelTask(hostId: string, taskId: string, current?: () => boolean): Promise<TaskViewSummary> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const res = await client.call(client.wire.cancelTask(taskId), undefined, current, current ? 'noReplay' : undefined);
    if (res.taskView !== undefined) {
      // HostSessions has already published the guarded response.
      if (current) return res.taskView;
      this.upsertTask(res.taskView.summary);
      this.upsertTaskView(hostId, res.taskView);
      return res.taskView;
    }
    throw new Error('Missing task view');
  }

  private async addTaskNote(hostId: string, taskId: string, text: string, requestId: string,
    current?: () => boolean): Promise<TaskViewSummary> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const res = await client.call(client.wire.addTaskNote(taskId, text, requestId), undefined, current, current ? 'noReplay' : undefined);
    if (res.taskView !== undefined) {
      if (current) return res.taskView;
      this.upsertTask(res.taskView.summary);
      this.upsertTaskView(hostId, res.taskView);
      return res.taskView;
    }
    throw new Error('Missing task view');
  }

  async pinTaskStep(hostId: string, taskId: string, stepId: string, pick: StepPick | null): Promise<TaskViewSummary> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const res = await client.call(client.wire.pinTaskStep(taskId, stepId, pick));
    if (res.taskView !== undefined) {
      this.upsertTask(res.taskView.summary);
      this.upsertTaskView(hostId, res.taskView);
      return res.taskView;
    }
    throw new Error('Missing task view');
  }

  /** What removing a worktree an ended task left on disk would lose. */
  async inspectTaskWorktree(hostId: string, taskId: string, lane: string): Promise<WorktreeInspection> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const res = await client.call(client.wire.inspectTaskWorktree(taskId, lane));
    if (res.worktreeInspection === undefined) throw new Error('Missing worktree inspection');
    return res.worktreeInspection;
  }

  async removeTaskWorktree(hostId: string, taskId: string, lane: string,
    inspected: WorktreeInspection): Promise<TaskWorktreeRemoved> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const res = await client.call(client.wire.removeTaskWorktree(taskId, lane, inspected));
    if (res.taskView !== undefined) {
      this.upsertTask(res.taskView.summary);
      this.upsertTaskView(hostId, res.taskView);
    }
    return res.taskWorktreeRemoved ?? { kept: [], saved: [] };
  }

  async saveTaskWorkflow(hostId: string, taskId: string): Promise<WorkflowEntry> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const res = await client.call(client.wire.saveTaskWorkflow(taskId));
    if (res.workflowEntry === undefined) throw new Error('Missing workflow');
    this.upsertWorkflowLocal(res.workflowEntry);
    return res.workflowEntry;
  }

  async publishTaskWorkflow(hostId: string, taskId: string): Promise<void> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    await client.call(client.wire.publishTaskWorkflow(taskId));
  }

  // MARK: Workflow Library RPCs (mirroring iOS WorkflowLibrary & HostClient+Tasks)

  private workflowChoices(): Record<string, string> {
    try {
      const choices = JSON.parse(loadStoredStringPref('project-workflows', '{}')) as Record<string, string>;
      if (choices !== null && typeof choices === 'object' && !Array.isArray(choices)) return choices;
    } catch { /* No readable preference. */ }
    return {};
  }

  workflowOwner(): string {
    return JSON.stringify([currentHostStorageScope(), this.signedInAccount ?? '']);
  }

  projectWorkflow(hostId: string, path: string, choice?: string): string {
    if (!hostId || !path) return '';
    const key = JSON.stringify([currentHostStorageScope(), this.signedInAccount ?? '', hostId, path]);
    const choices = this.workflowChoices();
    if (choice !== undefined && choices[key] !== choice) {
      choices[key] = choice;
      writeAppearancePref('project-workflows', JSON.stringify(choices));
    }
    return typeof choices[key] === 'string' ? choices[key] : '';
  }

  workflowsForHost(hostId: string): WorkflowEntry[] {
    return this.workflows.filter((w: WorkflowEntry): boolean => w.hostId === hostId);
  }

  startableWorkflows(hostId: string): WorkflowEntry[] {
    if (!hostId || !this.workflowsLoadedByHost[hostId] || this.workflowsErrorByHost[hostId]) return [];
    return this.workflowsForHost(hostId).filter((entry: WorkflowEntry): boolean =>
      entry.enabled !== false && isWorkflowUsable(entry));
  }

  workflowFor(hostId: string, workflowId: string): WorkflowEntry | undefined {
    for (let i = 0; i < this.workflows.length; i++) {
      if (this.workflows[i].hostId === hostId && this.workflows[i].id === workflowId) return this.workflows[i];
    }
    return undefined;
  }

  private upsertWorkflowLocal(entry: WorkflowEntry): void {
    const idx = this.workflows.findIndex((w: WorkflowEntry): boolean => w.hostId === entry.hostId && w.id === entry.id);
    if (idx >= 0) {
      const next = this.workflows.slice();
      next[idx] = entry;
      this.workflows = next;
    } else {
      this.workflows = this.workflows.concat([entry]);
    }
  }

  private removeWorkflowLocal(hostId: string, workflowId: string): void {
    this.workflows = this.workflows.filter((w: WorkflowEntry): boolean => !(w.hostId === hostId && w.id === workflowId));
  }

  private setWorkflowList(hostId: string, entries: WorkflowEntry[], unreadable: UnreadableWorkflow[] = []): void {
    this.unreadableWorkflows = this.unreadableWorkflows.filter((row: UnreadableWorkflow): boolean =>
      row.hostId !== hostId).concat(unreadable);
    this.workflows = this.workflows.filter((w: WorkflowEntry): boolean => w.hostId !== hostId).concat(entries);
    this.workflowsLoadedByHost = recordSet(this.workflowsLoadedByHost, hostId, entries.length > 0 || unreadable.length === 0);
  }

  async retryWorkflow(row: UnreadableWorkflow): Promise<void> {
    const hostId = row.hostId;
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId) || !this.unreadableWorkflows.includes(row)) return;
    if (row.id === undefined) {
      // Only the list can identify an entry without a usable id.
      await this.refreshWorkflows(hostId);
      return;
    }
    const generation = this.hostConnectionGeneration(hostId);
    const res = await client.call(client.wire.readWorkflow(row.id));
    const entry = res.workflowFile?.entry;
    if (this.clients.get(hostId) !== client || this.hostConnectionGeneration(hostId) !== generation ||
      this.workflowReads.has(hostId) || !this.unreadableWorkflows.includes(row) ||
      entry === undefined || entry.id !== row.id || entry.hostId !== hostId) return;
    const missing = this.unreadableWorkflows.filter((w: UnreadableWorkflow): boolean => w.hostId === hostId && w !== row);
    const entries = this.workflowsForHost(hostId).filter((w: WorkflowEntry): boolean => w.id !== row.id);
    const skipped = missing.filter((w: UnreadableWorkflow): boolean => w.index < row.index).length;
    entries.splice(Math.max(0, row.index - skipped), 0, entry);
    this.setWorkflowList(hostId, entries, missing);
  }

  async refreshWorkflows(hostId: string): Promise<void> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) return;
    let request: LiveSessionRequest | undefined;
    const generation = this.hostConnectionGeneration(hostId);
    this.workflowsLoadedByHost = recordDropKey(this.workflowsLoadedByHost, hostId);
    this.workflowsErrorByHost = recordDropKey(this.workflowsErrorByHost, hostId);
    this.workflowsFallbackErrorByHost.delete(hostId);
    const current = (): boolean => this.clients.get(hostId) === client && this.workflowReads.get(hostId) === request &&
      generation === this.hostConnectionGeneration(hostId);
    try {
      request = client.wire.listWorkflows();
      this.workflowReads.set(hostId, request);
      const res = await client.call(request);
      if (!current()) return;
      if (res.workflows === undefined) return;
      this.setWorkflowList(hostId, res.workflows, res.unreadableWorkflows);
    } catch (error) {
      if (!current() || this.isMethodUnavailable(error)) return;
      const hasMsg = error instanceof Error && error.message.trim().length > 0;
      const msg = hasMsg ? error.message : this.fallbackError('load_workflows');
      if (hasMsg) {
        this.workflowsFallbackErrorByHost.delete(hostId);
      } else {
        this.workflowsFallbackErrorByHost.set(hostId, 'load_workflows');
      }
      this.workflowsErrorByHost = recordSet(this.workflowsErrorByHost, hostId, msg);
    } finally {
      if (current() && !this.workflowsLoadedByHost[hostId]) {
        this.workflowsLoadedByHost = recordSet(this.workflowsLoadedByHost, hostId, false);
      }
      if (this.workflowReads.get(hostId) === request) this.workflowReads.delete(hostId);
    }
  }

  async readWorkflowFile(hostId: string, workflowId: string): Promise<WorkflowFile> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const res = await client.call(client.wire.readWorkflow(workflowId));
    if (res.workflowFile === undefined) throw new Error('Workflow file not found');
    this.upsertWorkflowLocal(res.workflowFile.entry);
    return res.workflowFile;
  }

  async addWorkflowUrl(hostId: string, url: string): Promise<WorkflowEntry> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const res = await client.call(client.wire.addWorkflowUrl(url));
    if (res.workflowEntry === undefined) throw new Error('Missing workflow');
    this.upsertWorkflowLocal(res.workflowEntry);
    return res.workflowEntry;
  }

  async addWorkflowFile(hostId: string, fileName: string, text: string): Promise<WorkflowEntry> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const res = await client.call(client.wire.addWorkflowFile(fileName, text));
    if (res.workflowEntry === undefined) throw new Error('Missing workflow');
    this.upsertWorkflowLocal(res.workflowEntry);
    return res.workflowEntry;
  }

  async refreshWorkflowEntry(hostId: string, workflowId: string): Promise<WorkflowRefresh> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const res = await client.call(client.wire.refreshWorkflow(workflowId));
    if (res.workflowRefresh === undefined) throw new Error('Missing workflow refresh result');
    this.upsertWorkflowLocal(res.workflowRefresh.entry);
    return res.workflowRefresh;
  }

  async approveWorkflow(hostId: string, workflowId: string, hash: string): Promise<WorkflowEntry> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const res = await client.call(client.wire.approveWorkflow(workflowId, hash));
    if (res.workflowEntry === undefined) throw new Error('Missing approved workflow');
    this.upsertWorkflowLocal(res.workflowEntry);
    return res.workflowEntry;
  }

  async removeWorkflow(hostId: string, workflowId: string): Promise<void> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    await client.call(client.wire.removeWorkflow(workflowId));
    this.removeWorkflowLocal(hostId, workflowId);
  }

  async pinWorkflowStep(hostId: string, workflowId: string, stepId: string, pick: StepPick | null): Promise<WorkflowEntry> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const res = await client.call(client.wire.pinWorkflowStep(workflowId, stepId, pick));
    if (res.workflowEntry === undefined) throw new Error('Missing workflow');
    this.upsertWorkflowLocal(res.workflowEntry);
    return res.workflowEntry;
  }

  async fetchWorkflowSettings(hostId: string): Promise<WorkflowSettings | undefined> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) return undefined;
    try {
      const res = await client.call(client.wire.getWorkflowSettings());
      return res.workflowSettings;
    } catch {
      return undefined;
    }
  }

  // MARK: Worktree branches, AgentGuide, SessionOutputs & Artifact Document reading

  async fetchGitBranches(hostId: string, projectPath: string): Promise<BranchList> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const res = await client.call(client.wire.gitBranches(projectPath));
    return res.branchList ?? { branches: [], remoteBranches: [], remotes: [] };
  }

  async redetectHostAgents(hostId: string): Promise<string[]> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const res = await client.call(client.wire.detectedPrograms());
    await this.refreshHostAgents(hostId);
    return res.detectedPrograms ?? [];
  }

  async installHostAgent(hostId: string, agentId: string): Promise<void> {
    await this.installHostAgentMethod(hostId, agentId);
  }

  sessionOutputsFor(hostId: string, fullOrRawSessionId: string): SessionOutputs | undefined {
    const rawId = rawSessionIdOf(fullOrRawSessionId);
    return this.sessionOutputsByKey[`${hostId}/${rawId}`];
  }

  async refreshSessionOutputs(hostId: string, fullOrRawSessionId: string, updatedAt: number): Promise<void> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) return;
    const rawId = rawSessionIdOf(fullOrRawSessionId);
    const key = `${hostId}/${rawId}`;
    if (this.sessionOutputsStamp.get(key) === updatedAt && this.sessionOutputsByKey[key] !== undefined) return;
    if (this.sessionOutputsInFlight.has(key)) return;
    this.sessionOutputsInFlight.add(key);
    try {
      const res = await client.call(client.wire.sessionOutputs(rawId));
      if (res.sessionOutputs !== undefined) {
        this.sessionOutputsStamp.set(key, updatedAt);
        this.sessionOutputsByKey = recordSet(this.sessionOutputsByKey, key, res.sessionOutputs);
      }
    } catch {
      // Older hosts without sessions.outputs gracefully fall back to summary/thread data.
    } finally {
      this.sessionOutputsInFlight.delete(key);
    }
  }

  async readArtifactDocumentMarkdown(hostId: string, artifactId: string, version: number): Promise<string | null> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const meta = await client.call(client.wire.readArtifact(artifactId, version));
    const files: ArtifactFile[] = meta.artifactContent?.files ?? [];
    const docEntry = files.find((f: ArtifactFile): boolean => f.path === 'document.md' || f.path.endsWith('.md'));
    if (docEntry === undefined) return null;
    const fileRes = await client.call(client.wire.artifactFile(artifactId, version, docEntry.path));
    const b64 = fileRes.artifactBytes ?? '';
    if (b64.length === 0) return '';
    try {
      const helper = new util.Base64Helper();
      const bytes = helper.decodeSync(b64);
      const decoder = util.TextDecoder.create('utf-8');
      return decoder.decodeToString(bytes);
    } catch {
      return '';
    }
  }

  async fetchArtifactComments(hostId: string, artifactId: string): Promise<ArtifactCommentThread[]> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) return [];
    try {
      const res = await client.call(client.wire.artifactComments(artifactId));
      return res.artifactComments ?? [];
    } catch {
      return [];
    }
  }

  setThemePreference(pref: ThemePreference): void {
    this.themePreference = pref;
    if (!this.demoOnly) writeAppearancePref(APPEARANCE_KEY_THEME, pref);
  }

  setLanguagePreference(pref: LanguagePreference): void {
    this.languagePreference = pref;
    if (this.demoOnly) return;
    writeAppearancePref(APPEARANCE_KEY_LANGUAGE, pref);
    this.applyPreferredSystemLanguage(pref);
    this.syncLanguageDerivedState();
  }

  onSystemLanguageChanged(): void {
    if (this.languagePreference !== 'system') {
      return;
    }
    this.syncLanguageDerivedState();
  }

  private syncLanguageDerivedState(): void {
    const effectiveLang = this.effectiveAppLanguage();
    setShownLanguage(effectiveLang);
    accountSession.setLanguage(effectiveLang);
    if (accountSession.state.status === 'signedIn') {
      void refreshAccount(effectiveLang);
    }
    themeStore.refreshLanguage(effectiveLang);
    this.refreshHostRelayLabels();
    this.refreshRemoteStatusLabels();
    this.refreshLocalizedFallbackErrors();
    this.syncNotificationsNow();
    this.onSessionCardChange?.();
    this.usageFeed?.tick();
  }

  private applyPreferredSystemLanguage(pref: LanguagePreference): void {
    try {
      i18n.System.setAppPreferredLanguage(preferredSystemLanguageTag(pref));
    } catch {
      // Ignore on runtimes where setAppPreferredLanguage is unsupported.
    }
  }

  private effectiveAppLanguage(): EffectiveAppLanguage {
    let sysLang = 'zh-Hans';
    try {
      sysLang = i18n.System.getSystemLanguage();
    } catch {
      sysLang = 'zh-Hans';
    }
    return effectiveAppLanguageTag(this.languagePreference, sysLang);
  }

  private effectiveUsageLocale(): string {
    let sysLocale = '';
    try {
      sysLocale = i18n.System.getSystemLocale();
    } catch {
      sysLocale = '';
    }
    return effectiveLocaleTag(this.languagePreference, sysLocale);
  }

  private fallbackError(kind: AppStoreFallbackErrorKind): string {
    return appStoreFallbackError(kind, this.effectiveAppLanguage());
  }

  private refreshLocalizedFallbackErrors(): void {
    const lang = this.effectiveAppLanguage();
    const staleRoutines: string[] = [];
    this.routinesFallbackErrorByHost.forEach((kind: AppStoreFallbackErrorKind, hostId: string): void => {
      if (this.routinesErrorByHost[hostId] === undefined) {
        staleRoutines.push(hostId);
        return;
      }
      this.routinesErrorByHost = recordSet(this.routinesErrorByHost, hostId, appStoreFallbackError(kind, lang));
    });
    for (let i = 0; i < staleRoutines.length; i++) {
      this.routinesFallbackErrorByHost.delete(staleRoutines[i]);
    }
    const staleWorkflows: string[] = [];
    this.workflowsFallbackErrorByHost.forEach((kind: AppStoreFallbackErrorKind, hostId: string): void => {
      if (this.workflowsErrorByHost[hostId] === undefined) {
        staleWorkflows.push(hostId);
        return;
      }
      this.workflowsErrorByHost = recordSet(this.workflowsErrorByHost, hostId, appStoreFallbackError(kind, lang));
    });
    for (let i = 0; i < staleWorkflows.length; i++) {
      this.workflowsFallbackErrorByHost.delete(staleWorkflows[i]);
    }
    const staleHostUpdates: string[] = [];
    let updatedHostError = false;
    this.hostUpdateFallbackErrorByHost.forEach((kind: AppStoreFallbackErrorKind, hostId: string): void => {
      if (this.hostUpdateErrorByHost[hostId] === undefined) {
        staleHostUpdates.push(hostId);
        return;
      }
      this.hostUpdateErrorByHost = recordSet(this.hostUpdateErrorByHost, hostId, appStoreFallbackError(kind, lang));
      updatedHostError = true;
    });
    for (let i = 0; i < staleHostUpdates.length; i++) {
      this.hostUpdateFallbackErrorByHost.delete(staleHostUpdates[i]);
    }
    if (updatedHostError) {
      this.hostUpdatesRevision++;
    }
  }

  private refreshRemoteStatusLabels(): void {
    this.remoteStatusRawByHost.forEach((raw: Object, hostId: string): void => {
      this.applyRemoteStatusRaw(hostId, raw);
    });
  }

  private relayLanguage(): string {
    return this.effectiveAppLanguage() === 'zh-CN' ? 'zh-cn' : 'en';
  }

  private resolveHostRelayIsOwn(host: PairedHost | undefined, origin: string | undefined): boolean {
    if (origin === undefined || origin.length === 0) {
      return false;
    }
    if (host?.lastRelayOwn !== undefined && host.lastRelay === origin) {
      return host.lastRelayOwn;
    }
    if (host?.relay !== undefined) {
      const owns = hostOwnRelays(host.relay, RELAY_URL);
      for (let i = 0; i < owns.length; i++) {
        if (owns[i].url === origin) {
          return true;
        }
      }
      const own = ownRelayEndpoint(host.relay, RELAY_URL);
      if (own !== null && own.url === origin) {
        return true;
      }
    }
    const liveStatus = host !== undefined && typeof relayRegions.hostRelayStatus === 'function'
      ? relayRegions.hostRelayStatus(host.id)
      : null;
    if (liveStatus !== null) {
      if (liveStatus.ownOrigin !== null && liveStatus.ownOrigin === origin) {
        return true;
      }
      if (liveStatus.ownRelays !== undefined) {
        for (let i = 0; i < liveStatus.ownRelays.length; i++) {
          if (liveStatus.ownRelays[i].url === origin) {
            return true;
          }
        }
      }
    }
    return false;
  }

  private refreshHostRelayLabels(): void {
    const language = this.relayLanguage();
    let labelsChanged = false;
    const updatedHosts = this.hosts.map((row: HostSummary): HostSummary => {
      if (row.connection !== 'relay' || row.relayOrigin === undefined) return row;
      const saved = this.savedHosts.get(row.id);
      const nextIsOwn = this.resolveHostRelayIsOwn(saved, row.relayOrigin);
      let nextRegion: string | undefined = undefined;
      if (!nextIsOwn) {
        const rawRegion = relayRegions.regionName(row.relayOrigin, language);
        const cleanRegion = rawRegion !== null ? sanitizeOfficialRegionLabel(rawRegion, '') : '';
        nextRegion = cleanRegion.length > 0 ? cleanRegion : undefined;
      }
      const nextLatency = typeof relayRegions.rttForOrigin === 'function'
        ? relayRegions.rttForOrigin(row.relayOrigin)
        : row.latencyMs;
      if (nextRegion === row.relayRegion && nextIsOwn === row.relayIsOwn && nextLatency === row.latencyMs) {
        return row;
      }
      labelsChanged = true;
      return {
        id: row.id,
        name: row.name,
        version: row.version,
        platform: row.platform,
        connection: row.connection,
        signal: row.signal,
        connectionReason: row.connectionReason,
        restoredAt: row.restoredAt,
        latencyMs: nextLatency,
        relayRegion: nextRegion,
        relayOrigin: row.relayOrigin,
        relayIsOwn: nextIsOwn,
        relayPreference: row.relayPreference,
        addresses: row.addresses,
        activeSessions: row.activeSessions,
        needsYouCount: row.needsYouCount,
        cpuPercent: row.cpuPercent,
        memoryPercent: row.memoryPercent,
        terminalAllowed: row.terminalAllowed,
        pushSupported: row.pushSupported,
        loadSupported: row.loadSupported,
        personalAgentSupported: row.personalAgentSupported,
        queueReorderSupported: row.queueReorderSupported,
        cloudEnabled: row.cloudEnabled,
        pairedAt: row.pairedAt,
      };
    });
    if (labelsChanged) {
      this.hosts = updatedHosts;
      this.hostAdminRevision++;
    }
  }

  // Picking a step pins it, as dragging the slider does on iOS.
  pinTextSize(stepIndex: number): void {
    const steps = TEXT_SCALE_STEPS.length;
    this.textSizeIndex = Math.max(0, Math.min(steps - 1, Math.round(stepIndex)));
    this.textSizeFollowsSystem = false;
    setTextSizePinned(true);
    if (!this.demoOnly) {
      writeAppearancePref(APPEARANCE_KEY_TEXT_SIZE_INDEX, this.textSizeIndex);
      writeAppearancePref(APPEARANCE_KEY_TEXT_SIZE_FOLLOWS_SYSTEM, false);
    }
  }

  followSystemTextSize(): void {
    this.textSizeFollowsSystem = true;
    this.textSizeIndex = 2;
    setTextSizePinned(false);
    if (!this.demoOnly) {
      writeAppearancePref(APPEARANCE_KEY_TEXT_SIZE_FOLLOWS_SYSTEM, true);
    }
  }

  setReduceMotion(on: boolean): void {
    this.reduceMotion = on;
    writeAppearancePref(APPEARANCE_KEY_REDUCE_MOTION, on);
  }

  setPlanLimitDisplayMode(mode: PlanLimitDisplayMode): void {
    if (this.savingPlanDisplay || mode === this.planLimitDisplayMode) return;
    this.savingPlanDisplay = true;
    void saveAppearancePref(APPEARANCE_KEY_PLAN_LIMIT_DISPLAY, mode).then((saved: boolean): void => {
      this.savingPlanDisplay = false;
      if (!saved) {
        this.showToast(usageWords(this.effectiveAppLanguage()).saveFailed);
        return;
      }
      this.planLimitDisplayMode = mode;
      this.onSessionCardChange?.();
    });
  }

  // Publish only confirmed preferences to composers already open behind settings.
  private restoreCacheNotices(expiry: boolean, drop: boolean): void {
    this.cacheExpiryNotice = expiry;
    this.cacheDropNotice = drop;
    AppStorage.setOrCreate<boolean>(APPEARANCE_KEY_CACHE_EXPIRY_NOTICE, expiry);
    AppStorage.setOrCreate<boolean>(APPEARANCE_KEY_CACHE_DROP_NOTICE, drop);
  }

  async setCacheNotice(kind: 'expiry' | 'drop', on: boolean): Promise<void> {
    const expiry = kind === 'expiry';
    if (expiry ? this.savingCacheExpiry : this.savingCacheDrop) return;
    if ((expiry ? this.cacheExpiryNotice : this.cacheDropNotice) === on) return;
    if (expiry) this.savingCacheExpiry = true;
    else this.savingCacheDrop = true;
    try {
      const key = expiry ? APPEARANCE_KEY_CACHE_EXPIRY_NOTICE : APPEARANCE_KEY_CACHE_DROP_NOTICE;
      if (!await saveAppearancePref(key, on)) {
        throw new Error(this.effectiveAppLanguage() === 'zh-CN' ?
          '未能保存缓存提醒设置。' : 'Could not save cache reminder settings.');
      }
      this.restoreCacheNotices(expiry ? on : this.cacheExpiryNotice, expiry ? this.cacheDropNotice : on);
    } finally {
      if (expiry) this.savingCacheExpiry = false;
      else this.savingCacheDrop = false;
    }
  }

  setReturnToSend(on: boolean): void {
    this.returnToSend = on;
    writeAppearancePref(APPEARANCE_KEY_RETURN_TO_SEND, on);
  }

  setRunningSendMode(mode: RunningSendMode): void {
    this.runningSendMode = mode;
    writeAppearancePref(APPEARANCE_KEY_RUNNING_SEND_MODE, mode);
  }

  /** Counts unarchived sessions awaiting permission across ALL paired hosts excluding `currentSessionId`. */
  waitingElsewhereCount(currentSessionId: string): number {
    let total = 0;
    const all = this.sessions.concat(this.subSessions);
    for (let i = 0; i < all.length; i++) {
      const s = all[i];
      if (s.id === currentSessionId || s.archivedAt !== undefined) continue;
      if (s.phase === 'needs_you' || s.attention === 'permission' || s.pendingRequestCount > 0) {
        total++;
      }
    }
    return total;
  }

  private loadStarRecord(): void {
    const raw = loadStoredStringPref(APPEARANCE_KEY_STAR_RECORD, '');
    if (raw.length === 0) return;
    try {
      const parsed = JSON.parse(raw) as SavedStarRecord;
      if (parsed !== null && typeof parsed === 'object') {
        this.starSessionsCount = typeof parsed.sessions === 'number' && Number.isFinite(parsed.sessions) ? parsed.sessions : 0;
        this.starDismissedPersistent = parsed.dismissed === true;
        this.starOpenedPersistent = parsed.opened === true;
        this.starStarredPersistent = parsed.starred === true;
        if (this.starDismissedPersistent) this.starDismissed = true;
      }
    } catch {
      // Ignore malformed stored star record.
    }
  }

  private saveStarRecord(): void {
    const record: SavedStarRecord = {
      sessions: this.starSessionsCount,
      dismissed: this.starDismissedPersistent,
      opened: this.starOpenedPersistent,
      starred: this.starStarredPersistent,
    };
    writeAppearancePref(APPEARANCE_KEY_STAR_RECORD, JSON.stringify(record));
  }

  countSessionOpen(): void {
    this.starSessionsCount++;
    this.saveStarRecord();
  }

  isStarred(): boolean {
    if (this.starStarredPersistent) return true;
    const keys = Object.keys(this.starStateByHost);
    for (let i = 0; i < keys.length; i++) {
      if (this.starStateByHost[keys[i]]?.starred === true) return true;
    }
    return false;
  }

  starHostId(): string | null {
    for (let i = 0; i < this.hosts.length; i++) {
      const h = this.hosts[i];
      if (!this.hostOnline(h.id)) continue;
      const st = this.starStateByHost[h.id];
      if (st !== undefined && st.ghInstalled && st.ghAccount !== undefined && st.ghAccount.length > 0) {
        return h.id;
      }
    }
    return null;
  }

  starHostViaAccount(): string {
    const id = this.starHostId();
    if (id === null) return '';
    return this.starStateByHost[id]?.ghAccount ?? '';
  }

  shouldShowStarPrompt(): boolean {
    if (this.isStarred() || this.starDismissed || this.starDismissedPersistent || this.starOpenedPersistent) {
      return false;
    }
    const keys = Object.keys(this.starStateByHost);
    for (let i = 0; i < keys.length; i++) {
      const st = this.starStateByHost[keys[i]];
      if (st !== undefined && (st.starred || st.dismissed || st.opened)) return false;
    }
    return this.starSessionsCount >= 3 || this.sessions.length >= 3;
  }

  async refreshStarState(hostId: string): Promise<void> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) return;
    try {
      const update = await client.call(client.wire.starState());
      if (update.starState !== undefined) {
        this.applyStarState(hostId, update.starState);
      }
    } catch {
      // Older hosts do not implement star.state.
    }
  }

  private applyStarState(hostId: string, state: GitHubStarState): void {
    this.starStateByHost = recordSet(this.starStateByHost, hostId, state);
    if (state.starred && !this.starStarredPersistent) {
      this.starStarredPersistent = true;
      this.saveStarRecord();
    }
    if (state.dismissed && !this.starDismissedPersistent) {
      this.starDismissedPersistent = true;
      this.starDismissed = true;
      this.saveStarRecord();
    }
    if (state.opened && !this.starOpenedPersistent) {
      this.starOpenedPersistent = true;
      this.saveStarRecord();
    }
  }

  /** Stars Kettu via a connected host's GitHub CLI when available; returns true if starred inline. */
  async starViaHost(target?: string, current?: () => boolean): Promise<boolean> {
    const hostId = target ?? this.starHostId();
    if (current && !current()) return false;
    if (hostId === null || this.starBusy) return false;
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) return false;
    this.starBusy = true;
    try {
      const update = await client.call(client.wire.starAdd(), undefined, current, current ? 'noReplay' : undefined);
      if (current && !current()) return false;
      if (update.starState !== undefined) {
        this.applyStarState(hostId, update.starState);
        if (update.starState.starred) {
          this.starBurst++;
          return true;
        }
      }
      return false;
    } catch {
      return false;
    } finally {
      this.starBusy = false;
    }
  }

  markStarOpened(current?: () => boolean): void {
    this.starOpenedPersistent = true;
    this.saveStarRecord();
    for (let i = 0; i < this.hosts.length; i++) {
      const h = this.hosts[i];
      const client = this.clients.get(h.id);
      if (client !== undefined && this.hostOnline(h.id)) {
        void client.call(client.wire.starOpened(), undefined, current, current ? 'noReplay' : undefined).catch((): void => {});
      }
    }
  }

  dismissStarPrompt(current?: () => boolean): void {
    this.starDismissed = true;
    this.starDismissedPersistent = true;
    this.saveStarRecord();
    for (let i = 0; i < this.hosts.length; i++) {
      const h = this.hosts[i];
      const client = this.clients.get(h.id);
      if (client !== undefined && this.hostOnline(h.id)) {
        void client.call(client.wire.starDismiss(), undefined, current, current ? 'noReplay' : undefined).catch((): void => {});
      }
    }
  }

  isHostCloudEnabled(hostId: string): boolean {
    if (hostId.length === 0) return true;
    const known = this.cloudEnabledByHost[hostId];
    if (known !== undefined) return known;
    const host = this.hostById(hostId);
    return host?.cloudEnabled !== false;
  }

  hostPromptSuggestionsEnabled(hostId: string): boolean {
    if (hostId.length === 0) return true;
    const known = this.promptSuggestionsByHost[hostId];
    return known !== false;
  }

  private setHostCloudEnabled(hostId: string, enabled: boolean): void {
    if (this.cloudEnabledByHost[hostId] === enabled) return;
    this.cloudEnabledByHost = recordSet(this.cloudEnabledByHost, hostId, enabled);
    this.hosts = this.hosts.map((row: HostSummary): HostSummary => {
      if (row.id !== hostId || row.cloudEnabled === enabled) return row;
      return {
        id: row.id, name: row.name, version: row.version, platform: row.platform,
        connection: row.connection, signal: row.signal, connectionReason: row.connectionReason,
        relayRegion: row.relayRegion, relayOrigin: row.relayOrigin, relayIsOwn: row.relayIsOwn,
        relayPreference: row.relayPreference, latencyMs: row.latencyMs, addresses: row.addresses,
        activeSessions: row.activeSessions, needsYouCount: row.needsYouCount,
        cpuPercent: row.cpuPercent, memoryPercent: row.memoryPercent,
        terminalAllowed: row.terminalAllowed, pushSupported: row.pushSupported,
        loadSupported: row.loadSupported,
        personalAgentSupported: row.personalAgentSupported,
        queueReorderSupported: row.queueReorderSupported,
        cloudEnabled: enabled,
        pairedAt: row.pairedAt, restoredAt: row.restoredAt,
      };
    });
    this.syncSelection();
  }

  async refreshHostSettings(hostId: string): Promise<boolean> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) return false;
    const connection = this.hostConnectionGeneration(hostId);
    const before = this.hostSettingsByHost[hostId];
    try {
      const request = client.wire.getHostSettings();
      const update = await this.readHostSwitch(hostId, 'settings', client, request);
      if (this.clients.get(hostId) !== client || !this.hostOnline(hostId) ||
        this.hostConnectionGeneration(hostId) !== connection) return false;
      // HostSessions publishes each parsed snapshot before the awaiting caller resumes.
      // A superseded read carries only its acknowledgement, never the older settings.
      const latest = this.hostSettingsByHost[hostId];
      const replaced = latest !== undefined && latest !== before;
      if (update.hostSettings === undefined) {
        if (latest === undefined) this.failedSettings.add(hostId);
        return replaced && update.result === undefined && update.ack?.requestId === request.id &&
          update.ack.method === 'settings.get';
      }
      if (replaced && latest !== update.hostSettings) return true;
      if (update.cloudEnabled !== undefined) this.setHostCloudEnabled(hostId, update.cloudEnabled);
      if (update.promptSuggestions !== undefined) {
        this.promptSuggestionsByHost = recordSet(this.promptSuggestionsByHost, hostId, update.promptSuggestions);
      }
      if (update.result !== undefined && update.result !== null) {
        this.applyRemoteSettingsRaw(hostId, update.result as Object);
      }
      return true;
    } catch (error) {
      if (this.clients.get(hostId) === client && this.hostConnectionGeneration(hostId) === connection &&
        this.hostSettingsByHost[hostId] === undefined) {
        if (this.isMethodUnavailable(error as Error)) this.failedSettings.delete(hostId);
        else this.failedSettings.add(hostId);
      }
      return false;
    }
  }

  async setHostPromptSuggestions(hostId: string, enabled: boolean): Promise<boolean> {
    return (await this.setHostPromptSuggestionsResult(hostId, enabled)).ok;
  }

  async setHostPromptSuggestionsResult(hostId: string, enabled: boolean): Promise<ActionResult> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) {
      return { ok: false, error: new Error('offline') };
    }
    const previous = this.hostPromptSuggestionsEnabled(hostId);
    this.promptSuggestionsByHost = recordSet(this.promptSuggestionsByHost, hostId, enabled);
    try {
      const update = await client.call(client.wire.updatePromptSuggestions(enabled));
      if (update.promptSuggestions !== undefined) {
        this.promptSuggestionsByHost = recordSet(this.promptSuggestionsByHost, hostId, update.promptSuggestions);
      }
      if (update.cloudEnabled !== undefined) {
        this.setHostCloudEnabled(hostId, update.cloudEnabled);
      }
      return { ok: true };
    } catch (error) {
      this.promptSuggestionsByHost = recordSet(this.promptSuggestionsByHost, hostId, previous);
      return { ok: false, error: error as BotActionError };
    }
  }

  agentCapabilitiesFor(hostId: string, agentId: string): AgentCapabilities | undefined {
    const list = this.hostAgentsByHost[hostId] ?? [];
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === agentId) return list[i].capabilities;
    }
    return undefined;
  }

  async rewindSession(
    sessionId: string,
    entryId: string,
    draftText: string,
    refs: ContentRefItem[] = [],
  ): Promise<RewoundContentResult | null> {
    if (!this.isLive(sessionId)) return null;
    const target = this.target(sessionId);
    if (target === undefined) return null;
    const box = this.attachmentDrafts.get(sessionId);
    const draftAttachments = box?.records() ?? [];
    const update = await target.client.call(
      target.client.wire.rewindSession(target.id, entryId, draftText, draftAttachments, refs),
    );
    const rewound = update.rewoundContent ?? { text: '', attachments: [], refs: [] };
    this.setDraft(sessionId, rewound.text);
    const summary = this.findSession(sessionId);
    if (summary !== undefined) {
      const activeBox = this.attachmentBox(sessionId, summary.hostId);
      activeBox.replaceRecords(rewound.attachments);
    }
    return rewound;
  }

  isHostSlow(hostId: string): boolean {
    return hostId.length > 0 && this.slowHosts[hostId] === true && this.hostOnline(hostId);
  }

  slowNoticeForHost(hostId: string, lang: AppLanguage): string {
    if (!this.isHostSlow(hostId)) return '';
    const hostName = this.hostById(hostId)?.name ?? '';
    return slowConnectionBannerText(hostName, lang);
  }

  private setHostSlow(hostId: string, slow: boolean): void {
    if (hostId.length === 0) return;
    if (slow) {
      if (this.slowHosts[hostId] !== true) {
        this.slowHosts = recordSet(this.slowHosts, hostId, true);
      }
    } else if (this.slowHosts[hostId] !== undefined) {
      this.slowHosts = recordDropKey(this.slowHosts, hostId);
    }
  }

  async putBackRewound(sessionId: string): Promise<RewoundContentResult | null> {
    if (!this.isLive(sessionId)) throw new Error('offline');
    const target = this.target(sessionId);
    if (target === undefined) throw new Error('offline');
    const update = await target.client.call(target.client.wire.putBackSession(target.id));
    const restored = update.rewoundContent ?? { text: '', attachments: [], refs: [] };
    this.setDraft(sessionId, restored.text);
    const summary = this.findSession(sessionId);
    if (summary !== undefined) {
      const activeBox = this.attachmentBox(sessionId, summary.hostId);
      activeBox.replaceRecords(restored.attachments);
    }
    return restored;
  }

  stageSessionSwitch(
    sessionId: string,
    agentId: string,
    options?: Record<string, string | boolean>,
    provider?: SessionProviderView | null,
  ): void {
    const pick: SessionSwitchPick = { agentId, summarize: false };
    if (options !== undefined && Object.keys(options).length > 0) pick.options = options;
    if (provider !== undefined) pick.provider = provider;
    this.sendCoordinator.stageSwitch(sessionId, pick);
  }

  setSessionSwitchSummarize(sessionId: string, summarize: boolean): void {
    this.sendCoordinator.setSwitchSummarize(sessionId, summarize);
  }

  cancelSessionSwitch(sessionId: string): void {
    this.sendCoordinator.cancelSwitch(sessionId);
  }

  async switchSessionAgent(
    sessionId: string,
    agentId: string,
    text: string,
    options: Record<string, string | boolean> = {},
    summarize: boolean = false,
    refs: ContentRefItem[] = [],
    provider?: SessionProviderView | null,
    fromDraft: boolean = false,
  ): Promise<boolean> {
    if (!this.prepareDraftSend(sessionId)) return false;
    const box = this.attachmentDrafts.get(sessionId);
    if (box?.ready === false) return false;
    const attachments = box?.records() ?? [];
    this.loadDraft(sessionId);
    const staged = this.switchDrafts.get(sessionId);
    const pick: SessionSwitchPick = {
      agentId,
      summarize,
    };
    const mergedOptions = Object.keys(options).length > 0 ? options : staged?.options;
    if (mergedOptions !== undefined && Object.keys(mergedOptions).length > 0) pick.options = mergedOptions;
    const mergedProvider = provider !== undefined ? provider : staged?.provider;
    if (mergedProvider !== undefined) pick.provider = mergedProvider;
    let tiles: DraftTile[] = [];
    const req: SendRequestInput = {
      text,
      attachments,
      refs,
      explicitSwitch: pick,
      fromDraft,
      onTaken: (): void => {
        tiles = box?.take() ?? [];
        if (refs.length > 0) this.setDraftRefs(sessionId, []);
      },
      onPutBackAttachments: (): void => {
        if (tiles.length > 0) box?.putBack(tiles);
        if (refs.length > 0) this.setDraftRefs(sessionId, withRefs(refs, this.loadDraft(sessionId).refs ?? []));
      },
      onReleaseAttachments: (): void => {
        if (tiles.length > 0) box?.releaseTiles(tiles);
      },
    };
    return await this.sendCoordinator.send(sessionId, req);
  }

  async fetchSessionOutline(sessionId: string): Promise<OutlineEntry[]> {
    const target = this.target(sessionId);
    if (target === undefined || !this.isLive(sessionId)) return [];
    try {
      const update = await target.client.call(target.client.wire.sessionOutline(target.id));
      return update.outlineEntries ?? [];
    } catch {
      return [];
    }
  }

  async searchProjectFiles(hostId: string, projectPath: string, query: string): Promise<FileSearchResult | null> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId) || projectPath.length === 0) return null;
    try {
      const update = await client.call(client.wire.searchFiles(projectPath, query));
      return update.fileSearch ?? null;
    } catch {
      return null;
    }
  }

  async attachProjectFile(sessionId: string, projectPath: string, path: string): Promise<boolean> {
    const summary = this.findSession(sessionId);
    if (summary === undefined) return false;
    const client = this.clients.get(summary.hostId);
    if (client === undefined || !this.hostOnline(summary.hostId)) return false;
    try {
      const update = await client.call(client.wire.addProjectAttachment(projectPath, path));
      if (update.attachment === undefined) return false;
      const box = this.attachmentBox(sessionId, summary.hostId);
      box.addRecord(update.attachment);
      return true;
    } catch {
      return false;
    }
  }

  private invalidatePluginRefs(hostId: string): void {
    this.pluginRefRequests.delete(hostId);
    this.pluginRefsByHost = recordDropKey(this.pluginRefsByHost, hostId);
    if (this.activeSessionId?.startsWith(hostId + '/') && this.hostOnline(hostId)) {
      void this.refreshPluginRefs(hostId);
    }
  }

  async refreshPluginRefs(hostId: string): Promise<PluginRefSource[]> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) return [];
    const generation = this.hostConnectionGeneration(hostId);
    try {
      const request = client.wire.listPluginRefs();
      this.pluginRefRequests.set(hostId, request.id);
      const update = await client.call(request);
      if (this.clients.get(hostId) !== client || !this.hostOnline(hostId) ||
        this.hostConnectionGeneration(hostId) !== generation || this.pluginRefRequests.get(hostId) !== request.id) return [];
      const refs = update.pluginRefs ?? [];
      this.pluginRefsByHost = recordSet(this.pluginRefsByHost, hostId, refs);
      return refs;
    } catch {
      return [];
    }
  }

  pluginLinkFor(sessionId: string, hostId: string, url: string): PluginLinkTarget | undefined {
    if (this.activeSessionId !== sessionId || !sessionId.startsWith(hostId + '/') ||
      !this.hostOnline(hostId) || this.pluginLinksUnsupported.has(hostId)) return undefined;
    return matchPluginLink(this.pluginRefsByHost[hostId] ?? [], url);
  }

  async readPluginLink(sessionId: string, hostId: string, target: PluginLinkTarget, locale: string,
    current: () => boolean): Promise<PluginLinkResult> {
    const client = this.clients.get(hostId);
    const generation = this.hostConnectionGeneration(hostId);
    const refs = this.pluginRefsByHost[hostId];
    const valid = (): boolean => current() && this.activeSessionId === sessionId && this.hostOnline(hostId) &&
      this.clients.get(hostId) === client && this.hostConnectionGeneration(hostId) === generation &&
      this.pluginRefsByHost[hostId] === refs;
    const match = this.pluginLinkFor(sessionId, hostId, target.url);
    if (!client || !match || match.pluginId !== target.pluginId || match.link !== target.link) {
      return { error: 'unavailable' };
    }
    try {
      const request = client.wire.request('plugins.linkCard', {
        pluginId: target.pluginId, link: target.link, url: target.url, locale,
      });
      const update = await client.call(request, undefined, valid);
      return valid() ? parsePluginLinkResult(update.result as Object | null) : { error: 'unavailable' };
    } catch (error) {
      if (!valid()) return { error: 'unavailable' };
      if (error instanceof HostCallError) {
        if (error.code === 'unknown_method' || error.code === 'method_not_found') {
          this.pluginLinksUnsupported.add(hostId);
          return { error: 'unknown_method' };
        }
        return { error: error.code };
      }
      return { error: error instanceof Error && error.message === 'Request timed out' ? 'timeout' : 'unavailable' };
    }
  }

  async searchPluginMentions(
    hostId: string,
    pluginId: string,
    source: string,
    query: string,
  ): Promise<PluginMentionSearchResult | null> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) return null;
    try {
      const update = await client.call(client.wire.searchPluginMentions(pluginId, source, query));
      return update.pluginMentions ?? null;
    } catch {
      return null;
    }
  }

  browserTabsForSession(sessionId: string): SessionBrowserTab[] {
    return this.browserTabsBySession[sessionId] ?? [];
  }

  async refreshBrowserTabs(sessionId: string): Promise<SessionBrowserTab[]> {
    const target = this.target(sessionId);
    if (target === undefined || !target.id) return [];
    const hostId = sessionId.split('/')[0];
    if (this.browserTabsUnsupportedHosts.has(hostId) || !this.hostOnline(hostId)) {
      return this.browserTabsBySession[sessionId] ?? [];
    }
    const request = target.client.wire.browserTabs(target.id);
    this.browserTabReads.set(sessionId, request);
    try {
      const update = await target.client.call(request);
      if (!this.sameSessionConnection(sessionId, target)) return [];
      // A newer read or a live event takes precedence over this snapshot.
      if (this.browserTabReads.get(sessionId) !== request) return this.browserTabsForSession(sessionId);
      const tabs = update.browserTabs ?? [];
      this.browserTabsBySession = recordSet(this.browserTabsBySession, sessionId, tabs);
      return tabs;
    } catch (error) {
      if (!this.sameSessionConnection(sessionId, target)) return [];
      if (this.browserTabReads.get(sessionId) === request && error instanceof HostCallError &&
        error.code === 'unknown_method') {
        this.browserTabsUnsupportedHosts.add(hostId);
      }
      return this.browserTabsForSession(sessionId);
    } finally {
      if (this.browserTabReads.get(sessionId) === request) this.browserTabReads.delete(sessionId);
    }
  }

  subSessionIndex(): SubSessionIndex {
    return this.subIndexCache.get(this.subSessions);
  }

  subSessionStats(fullParentId: string): ParentSubSessionStats | undefined {
    return this.subSessionIndex().stats(fullParentId);
  }

  /** All unarchived sub-agents under `fullParentId` at any depth (nested sub-agents included). */
  allSubagentsOf(fullParentId: string): SessionSummary[] {
    return this.subSessionIndex().allSubagents(fullParentId);
  }

  /**
   * How many sub-agents under `fullParentId` run now (running, starting, or awaiting approval),
   * nested sub-agents included, non-subagent sub-sessions and archived ones excluded.
   */
  runningSubagentCount(fullParentId: string): number {
    return this.subSessionIndex().runningSubagentCount(fullParentId, this.findSession(fullParentId));
  }

  setShowFinishedSubagents(show: boolean): void {
    if (this.showFinishedSubagents === show) return;
    this.showFinishedSubagents = show;
    if (!this.demoOnly) writeAppearancePref(APPEARANCE_KEY_SHOW_FINISHED_SUBAGENTS, show);
  }

  openSubagentList(fullSessionId: string): void {
    this.subagentListSessionId = fullSessionId;
  }

  closeSubagentList(): void {
    this.subagentListSessionId = '';
  }

  /** Account dot hex color for an agent when the host assigned one (multiple accounts of one agent). */
  agentDotColor(hostId: string, agentId: string): string {
    if (hostId.length === 0 || agentId.length === 0) return '';
    const rich = (this.hostRichAgentsByHost[hostId] ?? []).find((a: RichAgentStatus): boolean => a.id === agentId);
    if (rich?.color !== undefined && rich.color.length > 0) return rich.color;
    const live = (this.hostAgentsByHost[hostId] ?? []).find((a: LiveAgent): boolean => a.id === agentId);
    return live?.color ?? '';
  }

  /** Walks up `parentId` past intermediate sub-agents to the non-subagent session they work for. */
  sessionAboveSubagent(fullSessionId: string): string {
    const seen: Set<string> = new Set<string>();
    let current = this.findSession(fullSessionId);
    let currentId = fullSessionId;
    let steps = 0;
    while (steps < 8 && !seen.has(currentId)) {
      seen.add(currentId);
      steps += 1;
      const origin = current?.origin ?? this.threads[currentId]?.origin;
      if (origin !== 'subagent') return currentId;
      const parentRaw = current?.parentId ?? this.threads[currentId]?.parentId;
      if (parentRaw === undefined || parentRaw.length === 0) return '';
      const hostId = current?.hostId ?? currentId.slice(0, Math.max(0, currentId.indexOf('/')));
      const parentFull = hostId.length > 0 && !parentRaw.startsWith(hostId + '/') ? `${hostId}/${parentRaw}` : parentRaw;
      const parentSummary = this.findSession(parentFull);
      if (parentSummary === undefined) return parentFull;
      current = parentSummary;
      currentId = parentSummary.id;
    }
    return currentId;
  }

  private ensureSubagentReads(): SubagentReadsStore {
    if (this.subagentReads === null) {
      this.subagentReads = new SubagentReadsStore({
        isHostOnline: (hostId: string): boolean => this.hostOnline(hostId),
        requestSnapshot: (hostId: string, rawSessionId: string, from?: number): Promise<Object | null> => {
          const params: SnapshotRequestParams = from !== undefined
            ? { sessionId: rawSessionId, from }
            : { sessionId: rawSessionId };
          return this.requestHost(hostId, 'sessions.snapshot', params);
        },
        parentAbove: (fullSessionId: string): string => this.sessionAboveSubagent(fullSessionId),
        loadedParentMenus: (parentFullId: string): ParentModelMenus | null => {
          const thread = this.threads[parentFullId];
          if (thread !== undefined && thread.config !== undefined && thread.config.length > 0) {
            return {
              config: thread.config,
              provider: this.effectiveSessionProvider(parentFullId),
              loaded: true,
            };
          }
          return null;
        },
        onPhoneClock: (hostId: string, hostMs: number): number => this.onPhoneClock(hostId, hostMs),
        onChanged: (): void => {
          this.subagentDetailsRevision += 1;
        },
      });
    }
    return this.subagentReads;
  }

  subagentDetailOf(fullSessionId: string): SubSessionDetail | undefined {
    const _rev = this.subagentDetailsRevision;
    void _rev;
    return this.subagentReads?.getDetail(fullSessionId);
  }

  followSubagentDetail(summary: SessionSummary): void {
    this.ensureSubagentReads().follow(summary);
  }

  refreshSubagentDetail(summary: SessionSummary): void {
    this.ensureSubagentReads().refresh(summary);
  }

  cancelPendingSubagentRead(fullSessionId: string): void {
    this.subagentReads?.cancelPending(fullSessionId);
  }

  markSubagentAskAnswered(fullSessionId: string): void {
    this.subagentReads?.markAnswered(fullSessionId);
  }

  parentModelMenusOf(parentFullId: string): ParentModelMenus | null {
    const _rev = this.subagentDetailsRevision;
    void _rev;
    if (parentFullId.length === 0) return null;
    const thread = this.threads[parentFullId];
    if (thread !== undefined && thread.config !== undefined && thread.config.length > 0) {
      return {
        config: thread.config,
        provider: this.effectiveSessionProvider(parentFullId),
        loaded: true,
      };
    }
    return this.subagentReads?.getMenus(parentFullId) ?? null;
  }

  ensureParentModelMenus(parentFullId: string): void {
    if (parentFullId.length === 0) return;
    void this.ensureSubagentReads().ensureParentMenus(parentFullId);
  }

  /**
   * Names a sub-agent's own reported model & effort using its parent session's options AND provider.
   * Returns `null` while the parent's menus have not been read yet (avoiding a raw model ID flash)
   * or when the sub-agent reported no model.
   */
  subagentRanModelOf(subagentFullId: string, raw: SubagentRawModel | undefined): RanModel | null {
    const _rev = this.subagentDetailsRevision;
    const _provRev = this.providersRevision;
    void _rev;
    void _provRev;
    if (raw === undefined) return null;
    const aboveId = this.sessionAboveSubagent(subagentFullId);
    const menus = aboveId.length > 0 ? this.parentModelMenusOf(aboveId) : null;
    if (aboveId.length > 0 && menus === null) {
      this.ensureParentModelMenus(aboveId);
      return null;
    }
    const slash = subagentFullId.indexOf('/');
    const hostId = slash > 0 ? subagentFullId.substring(0, slash) : '';
    const parentSummary = aboveId.length > 0 ? this.findSession(aboveId) : undefined;
    const subSummary = this.findSession(subagentFullId);
    const agentId = parentSummary?.agentId ?? subSummary?.agentId ?? '';
    const config = menus?.config ?? [];
    const choicesOf = (category: string): ConfigChoice[] | undefined =>
      config.find((c: SessionConfig): boolean => c.category === category && !isBooleanOption(c))?.choices;
    const providerId = menus?.provider?.providerId ?? (aboveId.length > 0 ? (this.effectiveSessionProvider(aboveId)?.providerId ?? '') : '');
    const modelChoices = choicesOf('model');
    return subagentRanModel(raw, {
      choices: modelChoices !== undefined && modelChoices.length > 0 ? modelChoices : this.startModelChoices(hostId, agentId),
      efforts: choicesOf('thought_level') ?? [],
      providerId,
      providers: this.menuProviders(hostId, agentId, providerId),
      account: this.agentAccount(hostId, agentId),
    });
  }

  /** Names either a sub-agent's or a user child sub-session's model and effort. */
  subSessionModelOf(summary: SessionSummary, detail: SubSessionDetail | undefined): RanModel | null {
    const _rev = this.subagentDetailsRevision;
    const _provRev = this.providersRevision;
    void _rev;
    void _provRev;
    if (summary.origin === 'subagent') {
      const loaded = this.threads[summary.id];
      const raw: SubagentRawModel | undefined = detail?.rawModel ??
        ((loaded?.subagentModel !== undefined || loaded?.subagentEffort !== undefined || loaded?.subagentSwarmModel !== undefined)
          ? { model: loaded.subagentModel, effort: loaded.subagentEffort, swarmMemberModel: loaded.subagentSwarmModel }
          : undefined);
      return this.subagentRanModelOf(summary.id, raw);
    }
    const loaded = this.threads[summary.id];
    const config = (loaded?.config !== undefined && loaded.config.length > 0) ? loaded.config : (detail?.ownConfig ?? []);
    if (config.length === 0) return null;
    const provider = loaded?.provider !== undefined ? loaded.provider : (detail?.ownProvider ?? summary.provider ?? null);
    const words = this.chosenModelWords(summary.hostId, summary.agentId, provider, config);
    if (words === null) return null;
    const effortOpt = config.find((c: SessionConfig): boolean => c.category === 'thought_level' && !isBooleanOption(c));
    const effort = effortOpt !== undefined ? (shownEffortName(effortOpt) ?? '') : '';
    return { words, effort };
  }

  get needsYouTotal(): number {
    return buildHomeGroups(this.sessions.concat(this.subSessions), this.tasks, this.taskSessions, null, this.hostProjectsByHost, this.unlistedSessions()).totalNeedsYou;
  }

  /** Conversations without a row in the list that a workflow may have come from. */
  unlistedSessions(): SessionSummary[] {
    return this.archivedSessions.concat(this.botSessions);
  }

  get botNeedsYouTotal(): number {
    let total = 0;
    for (let i = 0; i < this.bots.length; i++) {
      const bot = this.bots[i];
      total += Math.max(bot.needsYouCount, this.waitingBotWorkCount(bot.id));
    }
    return total;
  }

  botById(hostId: string, botId: string): BotView | undefined {
    return this.bots.find((b: BotView): boolean => b.hostId === hostId && b.id === botId);
  }

  hostById(hostId: string): HostSummary | undefined {
    return this.hosts.find((h: HostSummary): boolean => h.id === hostId);
  }

  isHostConnected(hostId: string): boolean {
    const h = this.hostById(hostId);
    return h !== undefined && this.signal(h) === 'connected';
  }

  /**
   * Out of reach, also while the user has it tried again: what is shown of it stays as it was instead
   * of flashing by.
   */
  isHostCutOff(hostId: string): boolean {
    const signal = this.signal(this.hostById(hostId));
    if (signal === 'offline' || signal === 'unreachable') return true;
    const tried = this.hostTriedAgain.get(hostId);
    return signal !== 'connected' && tried !== undefined && tried === this.hostOfflineSince[hostId];
  }

  async tryHostAgain(hostId: string): Promise<void> {
    const since = this.hostOfflineSince[hostId];
    if (since !== undefined) this.hostTriedAgain.set(hostId, since);
    await this.reconnect(hostId);
  }

  requestsForBot(hostId: string, botId: string): BotRequest[] {
    return this.botRequests.filter((r: BotRequest): boolean => r.hostId === hostId && r.botId === botId);
  }

  channelsForHost(hostId: string): BotChannelView[] {
    return this.botChannels.filter((c: BotChannelView): boolean => c.hostId === hostId);
  }

  waitingBotWorkCount(botId: string): number {
    return waitingBotWorkCountForBot(botId, this.botSessions, this.bots, this.botRequests);
  }

  /** The jobs a Bot handed to others, by where each one stands. */
  botHandoffTasks(bot: BotView): BotHandoffTasks {
    return botHandoffTasks(bot, this.botRequests);
  }

  /** What waits for the user in a Bot's own pages, which list the jobs it handed out too. */
  botPageWaitingCount(bot: BotView): number {
    // What its own chats ask for them is in `needsYouCount` already.
    const askedElsewhere = this.botHandoffTasks(bot).needsYou.filter((ho: BotHandoffView): boolean =>
      botHandoffAskedIn(bot, ho, this.botRequests) === undefined);
    return Math.max(botTotalWaitingCount(bot), this.waitingBotWorkCount(bot.id)) + askedElsewhere.length;
  }

  /** What is being worked on for a Bot in its own pages, the jobs it handed out included. */
  botPageActiveCount(bot: BotView): number {
    return bot.activeCount + this.botHandoffTasks(bot).running.length;
  }

  hasPairedHost(hostId: string): boolean {
    for (let i = 0; i < this.hosts.length; i++) {
      if (this.hosts[i].id === hostId) return isPairedBotHomeHost(this.hosts[i]);
    }
    return false;
  }

  botHomeHostSnapshots(): BotHomeHostSnapshot[] {
    return buildBotHomeHostSnapshots(
      this.hosts,
      this.bots,
      this.botRequests,
      this.botSessions.concat(this.sessions),
      this.remoteAccessStatusByHost,
    );
  }

  resolveBotHomeHost(
    sessionHostId: string,
    botRef: BotSessionRef | undefined,
    snapshots?: ReadonlyArray<BotHomeHostSnapshot> | BotHomeHostSnapshotProvider,
  ): string {
    return resolveBotHomeHost(
      sessionHostId,
      botRef,
      snapshots !== undefined ? snapshots : (): BotHomeHostSnapshot[] => this.botHomeHostSnapshots(),
    );
  }

  resolveBotForSession(
    sessionHostId: string,
    botRef: BotSessionRef | undefined,
    snapshots?: ReadonlyArray<BotHomeHostSnapshot> | BotHomeHostSnapshotProvider,
  ): BotView | undefined {
    if (botRef === undefined || botRef.botId.length === 0) return undefined;
    const homeHostId = this.resolveBotHomeHost(sessionHostId, botRef, snapshots);
    if (!this.hasPairedHost(homeHostId)) return undefined;
    return this.botById(homeHostId, botRef.botId);
  }

  waitingBotWorkItems(bots: BotView[]): WaitingBotWorkItem[] {
    let cachedSnapshots: BotHomeHostSnapshot[] | undefined = undefined;
    const getSnapshots: BotHomeHostSnapshotProvider = (): ReadonlyArray<BotHomeHostSnapshot> => {
      if (cachedSnapshots === undefined) {
        cachedSnapshots = this.botHomeHostSnapshots();
      }
      return cachedSnapshots;
    };
    return collectWaitingBotWork(
      bots,
      this.botRequests,
      this.botSessions,
      this.hosts,
      this.bots,
      getSnapshots,
    );
  }

  discoveredTargetsForHost(host: HostSummary): BotHostTarget[] {
    return allDiscoveredBotTargets(
      host,
      this.hosts,
      (h: HostSummary): boolean => this.signal(h) === 'connected',
      this.botTargetsByHost,
      this.hostProjectsByHost,
      this.hostAgentsByHost,
    );
  }

  agentNameForHost(hostId: string, agentId: string): string {
    const found = (this.hostAgentsByHost[hostId] ?? []).find((a: LiveAgent): boolean => a.id === agentId);
    return found !== undefined ? found.name : agentId;
  }

  private isMethodUnavailable(error: Error): boolean {
    if (error instanceof HostCallError) {
      return error.code === 'unknown_method' || error.code === 'method_not_found';
    }
    return error.message.includes('unknown_method') || error.message.includes('method_not_found');
  }

  private requireBotClient(hostId: string): HostSessions {
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) throw new Error('Host is offline');
    return client;
  }

  private botScreensFor(hostId: string): BotScreens {
    const existing = this.botScreensByHost.get(hostId);
    if (existing !== undefined) return existing;
    const transport: BotShowTransport = {
      showBot: async (botId: string | null, chatSessionId?: string): Promise<void> => {
        const client = this.clients.get(hostId);
        if (!client || !this.hostOnline(hostId)) throw new Error('Host is offline');
        try {
          await client.call(client.wire.showBot(botId, chatSessionId));
        } catch (error) {
          if (this.isMethodUnavailable(error as Error)) return;
          throw error instanceof Error ? error : new Error(String(error));
        }
      },
    };
    const screens = new BotScreens(transport);
    if (this.hostOnline(hostId)) {
      screens.reconnected();
    }
    this.botScreensByHost.set(hostId, screens);
    return screens;
  }

  botAppear(hostId: string, screenId: string, botId: string, chatSessionId?: string): void {
    if (this.hostOnline(hostId)) {
      this.clearBotUnreadOptimistically(hostId, botId);
    }
    this.botScreensFor(hostId).appear(screenId, botId, chatSessionId);
  }

  botDisappear(hostId: string, screenId: string): void {
    this.botScreensByHost.get(hostId)?.disappear(screenId);
  }

  isBotShowing(hostId: string, botId: string): boolean {
    return this.botScreensByHost.get(hostId)?.isShowing(botId) === true;
  }

  async flushBotScreens(hostId: string): Promise<void> {
    const screens = this.botScreensByHost.get(hostId);
    if (screens !== undefined) {
      await screens.flush();
    }
  }

  gitHubReferenceWatch(hostId: string): GitHubReferenceWatch {
    const existing = this.gitHubWatches.get(hostId);
    if (existing) return existing;
    const watch = new GitHubReferenceWatch((method: string, params: Object,
      onStart?: (cancel: () => void) => void): Promise<Object | null> =>
      this.requestHost(hostId, method, params, onStart));
    if (!this.hostOnline(hostId)) watch.disconnected();
    if (this.savedHosts.has(hostId)) this.gitHubWatches.set(hostId, watch);
    return watch;
  }

  private deviceListWatcherFor(hostId: string): MobileDeviceListWatcher {
    const existing = this.deviceListWatchersByHost.get(hostId);
    if (existing !== undefined) return existing;
    const transport: MobileDeviceListWatchTransport = {
      watchList: async (): Promise<void> => {
        const client = this.clients.get(hostId);
        if (!client || !this.hostOnline(hostId)) throw new Error('Host is offline');
        try {
          await client.call(client.wire.watchMobileDeviceList());
        } catch (error) {
          if (this.isMethodUnavailable(error as Error)) return;
          throw error instanceof Error ? error : new Error(String(error));
        }
      },
      unwatchList: async (): Promise<void> => {
        const client = this.clients.get(hostId);
        if (!client || !this.hostOnline(hostId)) throw new Error('Host is offline');
        try {
          await client.call(client.wire.unwatchMobileDeviceList());
        } catch (error) {
          if (this.isMethodUnavailable(error as Error)) return;
          throw error instanceof Error ? error : new Error(String(error));
        }
      },
    };
    const watcher = new MobileDeviceListWatcher(transport);
    if (this.hostOnline(hostId)) {
      watcher.reconnected();
    }
    this.deviceListWatchersByHost.set(hostId, watcher);
    return watcher;
  }

  retainDeviceListWatch(hostId: string, token: string): void {
    if (hostId.length === 0 || token.length === 0) return;
    this.deviceListWatcherFor(hostId).retain(token);
  }

  releaseDeviceListWatch(hostId: string, token: string): void {
    if (hostId.length === 0 || token.length === 0) return;
    this.deviceListWatchersByHost.get(hostId)?.release(token);
  }

  isDeviceListWatchRetained(hostId: string, token: string): boolean {
    if (hostId.length === 0 || token.length === 0) return false;
    return this.deviceListWatchersByHost.get(hostId)?.isRetained(token) === true;
  }

  async flushDeviceListWatch(hostId: string): Promise<void> {
    const watcher = this.deviceListWatchersByHost.get(hostId);
    if (watcher !== undefined) {
      await watcher.flush();
    }
  }

  private normalizeVisibleBot(bot: BotView): BotView {
    if (this.hostOnline(bot.hostId) && this.isBotShowing(bot.hostId, bot.id) && bot.unread === true) {
      return withBotUnread(bot, false);
    }
    return bot;
  }

  private clearBotUnreadOptimistically(hostId: string, botId: string): void {
    const idx = this.bots.findIndex((b: BotView): boolean => b.hostId === hostId && b.id === botId);
    if (idx < 0 || this.bots[idx].unread !== true) return;
    const next = this.bots.slice();
    next[idx] = withBotUnread(next[idx], false);
    this.bots = next;
    this.onSessionCardChange?.();
    this.saveListsToCache(hostId);
  }

  private clearUnreadForVisibleBots(hostId: string): void {
    if (!this.hostOnline(hostId)) return;
    const screens = this.botScreensByHost.get(hostId);
    if (screens === undefined) return;
    const shown = screens.shownBotIds();
    shown.forEach((botId: string): void => {
      this.clearBotUnreadOptimistically(hostId, botId);
    });
  }

  /** Takes a Bot from the answer to a call, or from its computer's own `bot.changed` when `pushed`. */
  private upsertBot(received: BotView, pushed: boolean = false, forceAvatarRefresh: boolean = false): void {
    if (!pushed) {
      // Newer states may have come before the call hands its answer over.
      if (this.takenBotAnswers.has(received)) return;
      this.takenBotAnswers.add(received);
    }
    const bot = pushed ? this.botChatsOrder.pushed(received) : this.botChatsOrder.answered(received);
    if (hostBotsShowOrigamiSupport([bot])) {
      this.clearLegacyBotAvatarHost(bot.hostId);
    }
    const normalized = this.normalizeVisibleBot(bot);
    const previous = this.botById(normalized.hostId, normalized.id);
    this.botAvatarCache.onBotChanged(previous, normalized, forceAvatarRefresh);
    const filtered = this.bots.filter((b: BotView): boolean => !(b.hostId === normalized.hostId && b.id === normalized.id));
    this.bots = sortBotsHomeOrder(filtered.concat([normalized]));
    this.onSessionCardChange?.();
    this.syncBotAvatarForBot(normalized);
    this.saveListsToCache(normalized.hostId);
    void this.loadBotAvatar(normalized.hostId, normalized.id);
  }

  private removeBotLocal(hostId: string, botId: string): void {
    this.bots = this.bots.filter((b: BotView): boolean => !(b.hostId === hostId && b.id === botId));
    this.onSessionCardChange?.();
    this.botChatsOrder.keepOnly(this.bots);
    this.botRequests = this.botRequests.filter((r: BotRequest): boolean => !(r.hostId === hostId && r.botId === botId));
    if (this.personalBotIdByHost[hostId] === botId) {
      this.personalBotIdByHost = recordSet(this.personalBotIdByHost, hostId, null);
      this.personalAgentRevision++;
    }
    this.botMemoryProposalsByKey = recordDropKey(this.botMemoryProposalsByKey, `${hostId}/${botId}`);
    this.botAvatarCache.forgetBot(hostId, botId);
    this.botAvatars = recordDropPrefix(this.botAvatars, botAvatarKeyPrefix(hostId, botId));
    this.botAvatarImages?.evictBot(hostId, botId);
    this.botShareQueue().removeBot(hostId, botId);
    this.discardSessionDraft(this.botFirstDraftId(hostId, botId));
    this.saveListsToCache(hostId);
  }

  private olderBotRequest(current: BotRequest | undefined, incoming: BotRequest): boolean {
    return current !== undefined && incoming.updatedAt < current.updatedAt;
  }

  private upsertBotRequest(req: BotRequest): void {
    const prev = this.botRequests.find((r: BotRequest): boolean => r.hostId === req.hostId && r.id === req.id);
    if (this.olderBotRequest(prev, req)) return;
    const filtered = this.botRequests.filter((r: BotRequest): boolean => !(r.hostId === req.hostId && r.id === req.id));
    this.botRequests = filtered.concat([req]).sort((a: BotRequest, b: BotRequest): number => b.updatedAt - a.updatedAt);
    this.maybeNotifyBotRequestDelivered(prev, req);
    this.saveListsToCache(req.hostId);
  }

  private maybeNotifyBotRequestDelivered(prev: BotRequest | undefined, req: BotRequest): void {
    const hook = this.onTurnCompleted;
    if (hook === null) return;
    if (!this.allowsLocalNotification(req.hostId, 'turnEnded')) return;
    if (!this.hostSupportsPersonalAgent(req.hostId)) return;
    const becameDone = req.status === 'delivered' && prev !== undefined && prev.status !== 'delivered';
    if (!becameDone) return;
    const deliverables = deliverablesOfRequest(req);
    if (deliverables.length === 0) return;
    const dedupKey = `${req.hostId}/${req.id}`;
    if (this.notifiedBotRequestIds.has(dedupKey)) return;
    this.notifiedBotRequestIds.add(dedupKey);
    if (this.notifiedBotRequestIds.size > 200) {
      const first = Array.from(this.notifiedBotRequestIds)[0];
      this.notifiedBotRequestIds.delete(first);
    }
    const bot = this.botById(req.hostId, req.botId);
    const hostName = this.hostById(req.hostId)?.name ?? req.hostId;
    const place = botReportPlace(req, this.bots);
    hook({
      hostId: req.hostId,
      hostName,
      sessionId: place.sessionId.length > 0 ? `${req.hostId}/${place.sessionId}` : '',
      sessionTitle: req.title.length > 0 ? req.title : (bot?.name ?? hostName),
      summaryText: botJobEnding(req.summary) === undefined ? markdownPlainText(req.summary ?? '') : '',
      isError: false,
      isBot: true,
      sessionOrigin: 'bot_main',
      botId: place.botId.length > 0 ? place.botId : undefined,
      chatId: place.chatId.length > 0 ? place.chatId : undefined,
      botName: bot?.name,
      requestId: req.id,
      deliverableCount: deliverables.length,
      primaryDeliverable: primaryDeliverableOf(deliverables),
      supportsPersonalAgent: true,
    }, this.foreground, this.activeSessionId);
  }

  /** What the computer said as it last connected. A link on its way to another path says nothing for a moment. */
  hostSupportsPersonalAgent(hostId: string): boolean {
    return this.personalAgentSupportedByHost[hostId] === true;
  }

  anyHostSupportsPersonalAgent(): boolean {
    for (let i = 0; i < this.hosts.length; i++) {
      if (this.hostSupportsPersonalAgent(this.hosts[i].id)) return true;
    }
    return false;
  }

  personalBotIdForHost(hostId: string): string | null {
    if (!this.hostSupportsPersonalAgent(hostId)) return null;
    return this.personalBotIdByHost[hostId] ?? null;
  }

  isPersonalBot(bot: BotView): boolean {
    return isBotPersonalAgent(
      bot,
      this.personalBotIdByHost[bot.hostId] ?? null,
      this.hostSupportsPersonalAgent(bot.hostId),
    );
  }

  personalBotIdMap(): Map<string, string | null> {
    const out = new Map<string, string | null>();
    for (const hostId of Object.keys(this.personalBotIdByHost)) {
      out.set(hostId, this.personalBotIdByHost[hostId]);
    }
    return out;
  }

  personalAgentSupportedHostSet(): Set<string> {
    const out = new Set<string>();
    for (let i = 0; i < this.hosts.length; i++) {
      if (this.hostSupportsPersonalAgent(this.hosts[i].id)) {
        out.add(this.hosts[i].id);
      }
    }
    return out;
  }

  onlineHostSet(): Set<string> {
    const out = new Set<string>();
    for (let i = 0; i < this.hosts.length; i++) {
      if (this.isHostConnected(this.hosts[i].id)) {
        out.add(this.hosts[i].id);
      }
    }
    return out;
  }

  private applyPersonalState(hostId: string, state: BotPersonalState): void {
    this.personalBotIdByHost = recordSet(this.personalBotIdByHost, hostId, state.personalBotId);
    this.personalRoutingModeByHost = recordSet(this.personalRoutingModeByHost, hostId, state.routingMode);
    this.personalAgentRevision++;
    this.saveListsToCache(hostId);
  }

  /**
   * The orders computers keep of their Bots, by host ID. This device's own stands for one that
   * keeps none, and after a move here until the computer has taken it.
   */
  keptBotOrders(): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const hostId of Object.keys(this.botOrderByHost)) {
      const order = this.botOrderByHost[hostId];
      if (order !== null && !this.botOrderUnsentHosts.includes(hostId)) out.set(hostId, order);
    }
    return out;
  }

  /** Every Bot as Home orders them, before it moves the assistant to the front. */
  botsInHomeOrder(): BotView[] {
    return orderHomeBots(this.bots, this.homeBotOrder, this.keptBotOrders());
  }

  // A computer's Bots by ID in this device's own order.
  private ownBotOrder(hostId: string, saved: string): string[] {
    return orderBotsWithPersonalFirst(
      orderHomeBots(this.bots.filter((b: BotView): boolean => b.hostId === hostId), saved),
      this.personalBotIdMap(),
      this.personalAgentSupportedHostSet(),
    ).map((b: BotView): string => b.id);
  }

  private applyBotOrder(hostId: string, order: string[]): void {
    this.botOrderByHost = recordSet(this.botOrderByHost, hostId, order);
    this.saveListsToCache(hostId);
    if (this.botOrderUnsentHosts.includes(hostId)) this.settleBotOrder(hostId);
  }

  private setBotOrderUnsent(hostId: string, unsent: boolean): void {
    if (this.botOrderUnsentHosts.includes(hostId) === unsent) return;
    this.botOrderUnsentHosts = unsent
      ? this.botOrderUnsentHosts.concat([hostId])
      : this.botOrderUnsentHosts.filter((id: string): boolean => id !== hostId);
    writeStoredStringListPref(APPEARANCE_KEY_HOME_BOT_ORDER_UNSENT, this.botOrderUnsentHosts);
  }

  // Puts a computer's Bots in `ids` order, which Home already shows and this device saved, on the
  // computer, which tells the other devices. One that is away takes it once it is back.
  private setBotOrder(hostId: string, ids: string[]): void {
    if (this.botOrderByHost[hostId] === null) return;
    this.setBotOrderUnsent(hostId, true);
    void this.sendBotOrder(hostId, ids, false);
  }

  // Follows the order a computer sent with its Bots: sends again a move it has not taken, and hands
  // over this device's own order while the computer has none.
  private settleBotOrder(hostId: string): void {
    const ids = this.ownBotOrder(hostId, this.homeBotOrder);
    const kept = this.botOrderByHost[hostId] ?? null;
    if (kept === null || ids.length === 0) {
      this.setBotOrderUnsent(hostId, false);
      return;
    }
    if (this.botOrderSends.has(hostId)) return;
    if (this.botOrderUnsentHosts.includes(hostId)) {
      void this.sendBotOrder(hostId, ids, false);
    } else if (kept.length === 0 && ids.join('\n') !== this.ownBotOrder(hostId, '').join('\n')) {
      void this.sendBotOrder(hostId, ids, true);
    }
  }

  private async sendBotOrder(hostId: string, ids: string[], ifUnset: boolean): Promise<void> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) return;
    this.botOrderSendCount++;
    const send = this.botOrderSendCount;
    this.botOrderSends.set(hostId, send);
    try {
      // The store takes the order from the answer as it does from the event.
      await client.call(client.wire.setBotOrder(ids, ifUnset));
      if (this.botOrderSends.get(hostId) !== send) return;
      this.botOrderSends.delete(hostId);
      this.setBotOrderUnsent(hostId, false);
    } catch (error) {
      if (this.botOrderSends.get(hostId) !== send) return;
      this.botOrderSends.delete(hostId);
      // Once a reply started, the next list must settle the order without writing it again.
      if (error instanceof HostResponseError) {
        this.setBotOrderUnsent(hostId, false);
        return;
      }
      const refusal = error instanceof HostCallError ? error : undefined;
      if (refusal === undefined) return;
      this.setBotOrderUnsent(hostId, false);
      if (this.isMethodUnavailable(error as Error)) {
        this.botOrderByHost = recordSet(this.botOrderByHost, hostId, null);
        return;
      }
      if (ifUnset) return;
      this.showToast(rpcFailureWords(refusal, this.effectiveAppLanguage(), undefined, this.hostById(hostId)?.name));
      void this.refreshBots(hostId);
    }
  }

  /** Where the draft of a Bot without a chat is stored, beside the drafts of the sessions. */
  private botFirstDraftId(hostId: string, botId: string): string {
    return `${hostId}/bot:${botId}`;
  }

  /** What was put into the draft of a Bot without a chat, which stays stored until it is sent. */
  botFirstDraft(hostId: string, botId: string): PendingBotDraft | null {
    const draft = this.loadDraft(this.botFirstDraftId(hostId, botId));
    const attachments = draft.attachments ?? [];
    return draft.text.length === 0 && attachments.length === 0 ? null : { text: draft.text, attachments };
  }

  setBotFirstDraft(hostId: string, botId: string, text: string, attachments: AttachmentRecord[]): void {
    const id = this.botFirstDraftId(hostId, botId);
    this.updateDraft(id, withSessionChanges(this.loadDraft(id), {
      text, attachments, attachmentHost: hostId, botDraftVersion: util.generateRandomUUID(),
    }));
    void this.persistDraft(id);
  }

  /** The editor can disappear before its write finishes. Reserve the backup for the owning draft. */
  claimBotShare(hostId: string, botId: string, owner: string, shown: PendingBotDraft, missing: AttachmentRecord[]): void {
    const claim: BotDraftClaim = { hostId, botId, owner, shown, retries: [] };
    this.botDraftClaims.set(this.botFirstDraftId(hostId, botId), claim);
    claim.saving = this.finishBotShareSave(claim, this.addToSessionDraft(owner, '', missing));
  }

  /** After a failed write, retry the owning chat's current draft, including any edits made since. */
  pendingBotShareSave(hostId: string, botId: string, owner?: string): Promise<boolean> | undefined {
    const claim = this.botDraftClaims.get(this.botFirstDraftId(hostId, botId));
    if (!claim || (owner !== undefined && claim.owner !== owner)) return undefined;
    if (!claim.saving) claim.saving = this.finishBotShareSave(claim, this.persistDraft(claim.owner));
    return claim.saving;
  }

  /** Closing the editor can queue another write before the first one reports failure. */
  private trackBotShareRetry(id: string, write: Promise<boolean>): void {
    for (const claim of this.botDraftClaims.values()) {
      if (claim.owner !== id) continue;
      if (claim.saving) claim.retries.push(write);
      else claim.saving = this.finishBotShareSave(claim, write);
      return;
    }
  }

  private async finishBotShareSave(claim: BotDraftClaim, write: Promise<boolean>): Promise<boolean> {
    let saved = await write;
    while (!saved && claim.retries.length > 0) saved = await claim.retries.shift()!;
    claim.saving = undefined;
    if (!saved || this.botDraftClaims.get(this.botFirstDraftId(claim.hostId, claim.botId)) !== claim) return false;
    this.consumeBotShare(claim.hostId, claim.botId, claim.owner);
    return true;
  }

  /** A save or a send retires only the part displayed before addToBotDraft appended more. */
  consumeBotShare(hostId: string, botId: string, owner: string): void {
    const id = this.botFirstDraftId(hostId, botId);
    const claim = this.botDraftClaims.get(id);
    if (!claim || claim.owner !== owner) return;
    this.botDraftClaims.delete(id);
    const current = this.botFirstDraft(hostId, botId);
    if (!current) return;
    const shown = claim.shown;
    let later = current.text;
    if (shown.text.length > 0) {
      if (later === shown.text) later = '';
      else if (later.startsWith(shown.text + '\n\n')) later = later.slice(shown.text.length + 2);
    }
    const seen = new Set<string>(shown.attachments.map((file: AttachmentRecord): string => file.id));
    const added = current.attachments.filter((file: AttachmentRecord): boolean => !seen.has(file.id));
    if (later !== current.text || added.length !== current.attachments.length) {
      this.setBotFirstDraft(hostId, botId, later, added);
    }
  }

  /** Once the Bot has a chat, what waited for it belongs there. */
  moveBotFirstDraft(hostId: string, botId: string, fullSessionId: string): Promise<void> {
    const id = this.botFirstDraftId(hostId, botId);
    if (this.botDraftClaims.has(id)) return Promise.resolve();
    return this.moveFirstDraft(id, fullSessionId);
  }

  /** Transfer directly from the owning draft, keeping it until the session has been saved. */
  async moveFirstDraft(id: string, fullSessionId: string): Promise<void> {
    const hostId = id.split('/')[0];
    if (!this.drafts.retryRead(id)) return;
    let source = this.loadDraft(id);
    if (source.pending || (source.outgoing?.length ?? 0) > 0 || boxIsEmpty(source)) return;
    if (!this.drafts.retryRead(fullSessionId)) return;
    // Give a chat draft or an older incoming share a stable identity before moving it.
    if (!source.botDraftVersion) {
      source = withSessionChanges(source, { botDraftVersion: util.generateRandomUUID() });
      this.updateDraft(id, source);
      if (!await this.persistDraft(id) || this.loadDraft(id) !== source) return;
    }
    const target = this.loadDraft(fullSessionId);
    if (target.movedBotVersion !== source.botDraftVersion) {
      const files = source.attachments ?? [];
      const box = this.attachmentBox(fullSessionId, hostId);
      const missing = files.filter((file: AttachmentRecord): boolean =>
        !box.items.some((tile: DraftTile): boolean => tile.record?.id === file.id));
      if (missing.length > box.room) {
        this.issue(fullSessionId, 'draft');
        return;
      }
      for (const file of missing) box.addRecord(file);
      this.changeDraft(fullSessionId, {
        text: joinDraftText(target.text, source.text), movedBotVersion: source.botDraftVersion,
      });
    }
    if (!await this.persistDraft(fullSessionId) || this.loadDraft(id) !== source) return;
    const box = this.attachmentDrafts.get(id);
    if (box) box.releaseTiles(box.take());
    this.updateDraft(id, { text: '', held: [] });
    await this.persistDraft(id);
  }

  /** Adds to a session's draft; resolves once that is stored. The files are with its computer already. */
  async addToSessionDraft(fullSessionId: string, text: string, files: AttachmentRecord[] = []): Promise<boolean> {
    if (files.length > 0) {
      const box = this.attachmentBox(fullSessionId, fullSessionId.split('/')[0]);
      for (let i = 0; i < files.length; i++) box.addRecord(files[i]);
    }
    this.setDraft(fullSessionId, joinDraftText(this.loadDraft(fullSessionId).text, text));
    return this.persistDraft(fullSessionId);
  }

  /** Adds to the draft of a Bot's default chat, also when that chat has not begun. */
  async addToBotDraft(hostId: string, botId: string, text: string, files: AttachmentRecord[] = []): Promise<boolean> {
    const sessionId = this.botDefaultSessionId(hostId, botId);
    if (sessionId.length > 0) return this.addToSessionDraft(`${hostId}/${sessionId}`, text, files);
    const id = this.botFirstDraftId(hostId, botId);
    const before = this.loadDraft(id);
    this.changeDraft(id, { text: joinDraftText(before.text, text),
      attachments: (before.attachments ?? []).concat(files), attachmentHost: hostId,
      botDraftVersion: util.generateRandomUUID() });
    return this.persistDraft(id);
  }

  /** Only change the text. Keep the session's references, attachments and options intact. */
  prependRevision(id: string, prompt: string): void {
    const current = this.draftText(id);
    if (!prompt || current.startsWith(prompt)) return;
    this.setDraft(id, current.length > 0 ? prompt + '\n\n' + current : prompt);
  }

  /** The chat that shares and drafts for a Bot go to. */
  botDefaultChatId(hostId: string, botId: string): string {
    const bot = this.botById(hostId, botId);
    return (bot !== undefined ? defaultBotChat(bot)?.id : undefined) ?? 'main';
  }

  private botDefaultSessionId(hostId: string, botId: string): string {
    const bot = this.botById(hostId, botId);
    const chat = bot !== undefined ? defaultBotChat(bot) : undefined;
    return chat?.sessionId ?? bot?.mainSessionId ?? '';
  }

  private shareDraftId(hostId: string, botId: string, fullSessionId: string): string {
    if (!botId) return fullSessionId;
    const session = this.botDefaultSessionId(hostId, botId);
    return session ? `${hostId}/${session}` : this.botFirstDraftId(hostId, botId);
  }

  private importedFileIds(draft: SessionDraft, shareId: string): string[] {
    const previous = draft.importedShares?.find((item: DraftShare): boolean => item.id === shareId);
    return previous?.fileIds.map((id: string): string =>
      draft.attachments?.some((file: AttachmentRecord): boolean => file.id === id) ? id : '') ?? [];
  }

  /** Whether shared files can go into the draft of a Bot, or of a session when `botId` is empty. */
  sharedDraftStateFor(hostId: string, botId: string, fullSessionId: string, fileCount: number,
    shareId: string = ''): SharedDraftState {
    const draftId = this.shareDraftId(hostId, botId, fullSessionId);
    const draft = this.loadDraft(draftId);
    const held = this.attachmentDrafts.get(draftId)?.items.length ?? draft.attachments?.length ?? 0;
    const reused = this.importedFileIds(draft, shareId).filter((id: string): boolean => !!id).length;
    return sharedDraftState(
      this.hostSignal(this.hostById(hostId)), this.canUpload(hostId), fileCount - reused, ATTACHMENT_COUNT - held);
  }

  private sameShareRecipient(item: QueuedBotShare): boolean {
    return item.pairingKey === this.hostPairingKey(item.hostId) &&
      item.hostAccountId === (this.savedHosts.get(item.hostId)?.account ?? '');
  }

  private shareRecipient(item: QueuedBotShare): ShareRecipient {
    if (this.sameShareRecipient(item)) {
      return item.accountId && item.hostAccountId && item.accountId !== item.hostAccountId ? 'account' : 'same';
    }
    if (!this.savedHosts.has(item.hostId) && (!item.scope || !this.hostsRead || this.hostsUnread ||
      this.unreadableHostIds.includes(item.hostId))) return 'loading';
    if (!item.pairingKey) return 'legacy';
    return item.pairingKey === this.hostPairingKey(item.hostId) ? 'account' : 'pairing';
  }

  get offlineBotShares(): QueuedBotShare[] {
    return this.queuedBotShares.filter(item => this.botShareQueue().visible(item));
  }

  /** Built on first use from the observed store, so that what it reports reaches the screen. */
  private botShareQueue(): BotShareQueue {
    if (this.botShares === null) {
      this.botShares = new BotShareQueue({
        writer: (): OfflineShareReader => this.shareReader,
        save: (items: ReadonlyArray<QueuedBotShare>): Promise<void> => writeOfflineShares(items),
        changed: (items: QueuedBotShare[]): void => {
          this.queuedBotShares = items;
          this.wakeShareWaiters();
        },
        discardFiles: (uris: ReadonlyArray<string>): void => cleanupStagedShareFiles(uris),
        online: (hostId: string): boolean => this.hostOnline(hostId),
        canProcess: (): boolean => this.shareReader.current && this.canProcessShares(),
        account: (): ShareAccount => shareAccountOf(accountSession.state),
        scope: (): string => currentHostStorageScope(),
        recipient: (item: QueuedBotShare): ShareRecipient => this.shareRecipient(item),
        botGone: (hostId: string, botId: string): boolean =>
          this.botListsRead.has(hostId) && this.botById(hostId, botId) === undefined,
        deliver: (item: QueuedBotShare, onDispatch: () => void, current: () => boolean): Promise<void> =>
          finishInBackground((): Promise<void> => this.deliverShare(item, onDispatch, current)),
        describe: (error: Error): ShareAttemptError => this.describeShareError(error),
        delivered: (item: QueuedBotShare): void => this.showToast(
          this.shareCopy().shareSentToast.replace('{name}', this.shareBotName(item)), '', undefined, 'check-circle'),
        stopped: (item: QueuedBotShare): void => this.showToast(
          shareFailureText(item, this.shareBotName(item), this.effectiveAppLanguage()),
          '', undefined, 'alert'),
        dropped: (items: QueuedBotShare[]): void => this.showToast(
          this.shareCopy().shareBotGoneToast.replace('{name}', items[0].botName), '', undefined, 'alert'),
      });
    }
    return this.botShares;
  }

  private shareCopy(): YuyuPersonalAgentCopy {
    return personalAgentCopy(this.effectiveAppLanguage());
  }

  private shareBotName(item: QueuedBotShare): string {
    return this.botById(item.hostId, item.botId)?.name ?? item.botName;
  }

  private describeShareError(error: Error): ShareAttemptError {
    if (error instanceof SharedFileError) return { fileMissing: true };
    if (error.message === 'share_upload_unconfirmed') return { mayHaveArrived: true };
    if (error instanceof HostCallError) return shareRefusal(error);
    return { message: error.message, mayHaveArrived: mayHaveArrived(error) };
  }

  /** Why shared content could not be put where the user wanted it. */
  shareErrorText(error: Error, target: string, hostId: string): string {
    if (error.message === 'share_draft_read') return this.shareCopy().shareDraftUnread;
    if (error.message === 'share_upload_unconfirmed') return this.shareCopy().shareUploadUnconfirmed;
    if (error.message === 'share_draft_write') return this.shareCopy().shareNotStored;
    if (error instanceof SharedFileError) return this.shareCopy().shareFileMissing;
    if (error instanceof HostCallError && error.code === 'unsupported') return this.shareCopy().shareUploadUnsupported;
    return botActionErrorWords(
      error, target, this.shareCopy().shareFailedToast, this.effectiveAppLanguage(), this.hostById(hostId)?.name);
  }

  loadOfflineBotShares(): void {
    const reader = beginOfflineShareLoad();
    this.shareReader = reader;
    if (!reader.pending) {
      this.restoreOfflineBotShares();
      return;
    }
    reader.pending = reader.pending.then((): void => {
      if (!reader.current) return;
      reader.pending = undefined;
      this.restoreOfflineBotShares();
      // A computer may have connected while the previous page was saving.
      this.sharesPaused = true;
      this.resumeShares();
    });
  }

  private restoreOfflineBotShares(): void {
    const saved = readOfflineShares() ?? [];
    // Restore ownership before a host connects and drains the queue.
    for (const item of saved.concat(readOfflineShareClaims())) {
      if (!this.botShareClaims.has(item.id)) {
        this.botShareClaims.set(item.id, { item, result: Promise.resolve(true) });
      }
    }
    this.botShareQueue().load(saved);
    this.botShareQueue().accountChanged();
  }

  finishBotShare(shareId: string): void {
    if (!removePendingShare(shareId, false)) return;
    const account = shareAccountOf(accountSession.state);
    this.botShareClaims.delete(JSON.stringify([currentHostStorageScope(), account.id, shareId]));
  }

  /**
   * Hands shared content to a Bot: false when too much waits already, rejects when it could not be
   * stored. From then on the queue owns the staged files, and sends once the computer is online.
   */
  handOverToBot(
    bot: BotView,
    promptText: string,
    previewTitle: string,
    fileUris: string[],
    fileNames: string[],
    fileKinds: SharedItemKind[],
    shareId: string = '',
  ): Promise<boolean> {
    const account = shareAccountOf(accountSession.state);
    const id = shareId ? JSON.stringify([currentHostStorageScope(), account.id, shareId]) : util.generateRandomUUID();
    const claimed = this.botShareClaims.get(id);
    const original = claimed?.item ?? this.queuedBotShares.find(item => item.id === id);
    if (original) {
      if (original.hostId !== bot.hostId || original.botId !== bot.id || !this.sameShareRecipient(original) ||
        original.promptText !== promptText || JSON.stringify(original.fileUris) !== JSON.stringify(fileUris) ||
        JSON.stringify(original.fileNames) !== JSON.stringify(fileNames) ||
        JSON.stringify(original.fileKinds) !== JSON.stringify(fileKinds)) {
        return Promise.reject(new Error('share_claim_changed'));
      }
      return claimed?.result ?? Promise.resolve(true);
    }
    const item: QueuedBotShare = {
      id,
      hostId: bot.hostId,
      scope: currentHostStorageScope(),
      pairingKey: this.hostPairingKey(bot.hostId),
      hostAccountId: this.savedHosts.get(bot.hostId)?.account ?? '',
      botId: bot.id,
      botName: bot.name,
      promptText,
      previewTitle,
      fileUris: fileUris.slice(),
      fileNames: fileNames.slice(),
      fileKinds: fileKinds.slice(),
      createdAt: Date.now(),
      status: 'waiting_host',
    };
    if (account.id.length > 0) item.accountId = account.id;
    const session = accountSession.sessionGeneration;
    const sameOwner = (): boolean => this.shareReader.current && session === accountSession.sessionGeneration &&
      account.id === shareAccountOf(accountSession.state).id && this.sameShareRecipient(item);
    if (this.shareReader.pending) {
      // Repeat the claim lookup against the settled queue before accepting another handoff.
      return this.shareReader.pending.then((): Promise<boolean> => {
        if (!sameOwner()) throw new Error('Share owner changed.');
        return this.handOverToBot(bot, promptText, previewTitle, item.fileUris, item.fileNames, item.fileKinds, shareId);
      });
    }
    if (!shareId) return this.enqueueBotShare(item);
    // Claim before publishing or saving. A replacement sheet awaits the very same result.
    const result = Promise.resolve().then((): Promise<boolean> => {
      if (!sameOwner()) {
        this.botShareClaims.delete(id);
        throw new Error('Share owner changed.');
      }
      return this.enqueueBotShare(item);
    });
    this.botShareClaims.set(id, { item, result });
    return result;
  }

  private async enqueueBotShare(item: QueuedBotShare): Promise<boolean> {
    let accepted = false;
    try {
      accepted = await this.botShareQueue().add(item);
      if (accepted) void this.flushOfflineBotShares(item.hostId);
      return accepted;
    } finally {
      if (!accepted) this.botShareClaims.delete(item.id);
    }
  }

  cancelOfflineBotShare(shareId: string): Promise<boolean> {
    return this.botShareQueue().cancel(shareId);
  }

  async retryOfflineBotShare(shareId: string): Promise<void> {
    await this.botShareQueue().retry(shareId);
  }

  get sharesBlocked(): boolean {
    return this.isAppLocked() || securityLock.canProcessShares === false ||
      (!this.foreground && securityLock.snapshot().enabled);
  }

  private canProcessShares(): boolean {
    if (!this.sharesBlocked) return true;
    this.sharesPaused = true;
    return false;
  }

  private resumeShares(returning: boolean = false): void {
    // A failed removal can be the only item, even when delivery was never paused.
    if ((returning || this.sharesPaused) && !this.shareReader.pending) void this.botShares?.savePendingStops();
    if (!this.sharesPaused || !this.canProcessShares()) return;
    this.sharesPaused = false;
    this.wakeShareWaiters();
    const hosts = new Set<string>();
    for (const item of this.queuedBotShares) {
      if (item.status === 'waiting_host') hosts.add(item.hostId);
    }
    for (const id of hosts) void this.flushOfflineBotShares(id);
  }

  async flushOfflineBotShares(hostId: string): Promise<void> {
    const reader = this.shareReader;
    if (!reader.current || reader.pending) return;
    const saving = this.botShares?.savePendingStops(hostId);
    if (saving) {
      await saving;
      if (!reader.current) return;
    }
    if (!this.queuedBotShares.some(item => item.hostId === hostId && item.status === 'waiting_host')) return;
    if (!shareAccountOf(accountSession.state).known) {
      this.sharesPaused = true;
      return;
    }
    if (this.canProcessShares()) await this.botShareQueue().flush(hostId);
  }

  private wakeShareWaiters(): void {
    if (!this.shareWaiters.size) return;
    const waiting = Array.from(this.shareWaiters);
    this.shareWaiters.clear();
    for (const wake of waiting) wake();
  }

  private async waitForShareAccess(current: () => boolean): Promise<void> {
    while (current() && !this.canProcessShares()) {
      await new Promise<void>((resolve): void => { this.shareWaiters.add(resolve); });
    }
  }

  private shareUploadGate(hostId: string, present?: () => boolean): UploadGate {
    const owner = this.hostWriteOwner(hostId, true);
    return {
      current: (): boolean => owner() && (!present || present()),
      paused: (): boolean => !this.canProcessShares(),
      watch: (wake: () => void): () => void => {
        this.shareWaiters.add(wake);
        return (): void => { this.shareWaiters.delete(wake); };
      },
    };
  }

  private async shareCall(client: HostSessions, request: () => LiveSessionRequest, gate: UploadGate,
    upload?: Uint8Array, current?: () => boolean, onDispatch?: () => void): Promise<LiveSessionUpdate> {
    while (true) {
      if (gate.paused()) await this.waitForShareAccess(gate.current);
      if (!gate.current() || (current && !current())) throw new HostRequestNotStarted('offline');
      let paused = false;
      const canSend = (_resending?: boolean, writing: boolean = true): boolean => {
        if (!gate.current() || (current && !current())) return false;
        paused = gate.paused();
        if (paused) return false;
        if (writing) onDispatch?.();
        return true;
      };
      try {
        return await client.call(request(), upload, canSend, 'noReplay', gate);
      } catch (error) {
        // Only a locally deferred first write can reuse the already uploaded records.
        if (paused && (isUnsentHostRequest(error as Error) || error instanceof HostRequestNotStarted)) continue;
        throw error as Error;
      }
    }
  }

  private async uploadShareAttachment(client: HostSessions, name: string, data: UploadData,
    gate: UploadGate, current: (() => boolean) | undefined, unconfirmed: string): Promise<AttachmentRecord> {
    try {
      const result = await this.shareCall(client, (): LiveSessionRequest =>
        client.wire.addAttachment(name, data.mimeType, data.thumb), gate, data.bytes, current);
      if (result.attachment === undefined) throw new HostResponseError('invalid_message');
      return result.attachment;
    } catch (error) {
      if (isUnsentHostRequest(error as Error) || error instanceof HostRequestNotStarted) throw error as Error;
      if (error instanceof HostCallError && isShareRefusal(error.code)) throw error as Error;
      throw new Error(unconfirmed);
    }
  }

  async uploadSharedFiles(
    hostId: string,
    fileUris: ReadonlyArray<string>,
    fileNames: ReadonlyArray<string>,
    fileKinds: ReadonlyArray<SharedItemKind>,
    current?: () => boolean,
    transfer?: UploadGate,
  ): Promise<AttachmentRecord[]> {
    const records: AttachmentRecord[] = [];
    if (fileUris.length === 0) return records;
    if (!this.hostOnline(hostId)) throw new Error('offline');
    if (!this.canUpload(hostId)) {
      throw new HostCallError('unsupported', 'This computer does not support file uploads.');
    }
    const client = this.clientFor(hostId);
    const gate = transfer ?? this.shareUploadGate(hostId);
    try {
      for (let i = 0; i < fileUris.length; i++) {
        if (gate.paused()) await this.waitForShareAccess(gate.current);
        if (!gate.current() || (current && !current())) throw new Error('offline');
        const uri = fileUris[i];
        const prepared = await prepareSharedFile(uri, fileKinds[i] === 'image' ? 'photos' : 'files');
        const name = (fileNames[i] ?? '').length > 0 ? fileNames[i] : attachmentName(uri);
        const record = await this.uploadShareAttachment(client, name, prepared, gate, current, 'share_upload_unconfirmed');
        if (!gate.current() || (current && !current())) throw new Error('offline');
        records.push(record);
      }
    } catch (error) {
      if (gate.current() && !gate.paused() && (!current || current())) {
        for (let i = 0; i < records.length; i++) this.discardAttachment(hostId, records[i].id);
      }
      throw error as Error;
    }
    return records;
  }

  newSessionRouteCurrent(owner: string, revision: number): boolean {
    return !this.isAppLocked() && this.newDraftRevision === revision && this.workflowOwner() === owner;
  }

  get newSessionDraftId(): string {
    return newSessionDraftKey(currentHostStorageScope(), this.signedInAccount);
  }

  private selectNewSessionDraft(): void {
    const key = this.newSessionDraftId;
    if (key === this.selectedNewDraft) return;
    if (this.selectedNewDraft) this.flushDraft(this.selectedNewDraft);
    this.selectedNewDraft = key;
    this.newDraftRevision++;
    this.newTiles = this.attachmentDrafts.get(key)?.items ?? [];
  }

  // Keep each share apart from ordinary new-session text, options and attachment ids.
  newDraftKey(shareId: string): string {
    return shareId ? NEW_SESSION_DRAFT + ':' + shareId : this.newSessionDraftId;
  }

  shareTarget(id: string, hostId: string, path: string): PendingSystemShare | undefined {
    return pendingShares().find((item: PendingSystemShare): boolean => item.payload.id === id &&
      item.newSession && item.hostId === hostId && item.projectPath === path && !!path);
  }

  hasSharedDraft(id: string): boolean {
    return !!id && this.loadDraft(this.newDraftKey(id)).sharedFileIds !== undefined;
  }

  sharedSendUnconfirmed(id: string): boolean {
    if (!id) return false;
    const draft = this.loadDraft(this.newDraftKey(id));
    return draft.shareSends?.some((send: SharedSessionSend): boolean =>
      send.hostId === draft.attachmentHost && send.projectPath === draft.options?.projectPath) === true;
  }

  sharedSessionState(id: string, hostId: string, count: number): SharedDraftState {
    const key = this.newDraftKey(id);
    const draft = this.loadDraft(key);
    if (draft.sharedFileIds === undefined) return this.sharedDraftStateFor(hostId, '', key, count);
    if (draft.attachmentHost === hostId) return 'ready';
    return sharedDraftState(this.hostSignal(this.hostById(hostId)), this.canUpload(hostId),
      draft.attachments?.length ?? 0, ATTACHMENT_COUNT);
  }

  private sharedBoxCurrent(key: string, hostId: string): boolean {
    if (key.startsWith(NEW_SESSION_DRAFT_PREFIX)) {
      if (key !== this.newSessionDraftId) return false;
      const draft = this.loadDraft(key);
      return !draft.attachmentHost || draft.attachmentHost === hostId;
    }
    return !key.startsWith(NEW_SESSION_DRAFT + ':') || (!this.isAppLocked() &&
      pendingShares().some((s: PendingSystemShare): boolean =>
        this.newDraftKey(s.payload.id) === key && s.newSession && s.hostId === hostId));
  }

  private importingShares: Set<string> = new Set();
  private startingShares: Set<string> = new Set();

  async importSessionShare(id: string, hostId: string, path: string, text: string, uris: string[], names: string[],
    kinds: SharedItemKind[], open: () => boolean): Promise<void> {
    const key = this.newDraftKey(id);
    const share = this.shareTarget(id, hostId, path);
    if (!share || !open() || this.importingShares.has(id) || !this.canProcessShares()) throw new Error('stale');
    const owner = this.hostWriteOwner(hostId, true);
    const originalAttachmentOwner = this.attachmentOwner(hostId);
    const snapshot = (): ShareImportSnapshot => ({
      shareId: id,
      shareOwner: shareOwner(),
      hostId,
      projectPath: path,
      scope: currentHostStorageScope(),
      sessionGeneration: accountSession.sessionGeneration,
      accountStatus: accountSession.state.status,
      accountId: accountSession.state.reading?.account.id,
      savedHostAccount: this.savedHosts.get(hostId)?.account,
      pairingKey: this.hostPairingKey(hostId),
    });
    const initial = snapshot();
    const samePairingAccount = (): boolean =>
      this.attachmentOwner(hostId) === originalAttachmentOwner &&
      currentHostStorageScope() === initial.scope &&
      shareOwner() === initial.shareOwner;
    const sameClaim = (): boolean => owner() && sameShareImportSnapshot(initial, snapshot()) &&
      share.owner === initial.shareOwner && this.shareTarget(id, hostId, path) === share;
    const files = share.payload.fileItems;
    if (!sameClaim() || files.length !== uris.length || files.some((item, i): boolean => item.uri !== uris[i] ||
      item.title !== names[i] || item.kind !== kinds[i])) throw new Error('stale');
    this.importingShares.add(id);
    const uploaded: AttachmentRecord[] = [];
    let committed = false;
    let pausedDuringImport = false;
    try {
      let locks = securityLock.lockCount;
      const waitUntilUnlocked = async (): Promise<void> => {
        if (!this.canProcessShares()) {
          pausedDuringImport = true;
          await this.waitForShareAccess(sameClaim);
        }
        if (!sameClaim() || !this.canProcessShares()) throw new Error('stale');
      };
      const verifyProjectUnlocked = async (initialProjects?: LiveProject[]): Promise<void> => {
        let list = initialProjects;
        while (true) {
          await waitUntilUnlocked();
          if (list !== undefined && !pausedDuringImport && securityLock.lockCount === locks) {
            if (!list.some((p: LiveProject): boolean =>
              !p.missing && p.archivedAt === undefined && p.path === path)) throw new Error('project');
            return;
          }
          pausedDuringImport = false;
          locks = securityLock.lockCount;
          const fresh = await this.listProjects(hostId, true);
          if (!sameClaim()) throw new Error('stale');
          if (!this.canProcessShares() || securityLock.lockCount !== locks) {
            pausedDuringImport = true;
            list = undefined;
            continue;
          }
          if (!fresh.some((p: LiveProject): boolean =>
            !p.missing && p.archivedAt === undefined && p.path === path)) throw new Error('project');
          return;
        }
      };
      const initialProjects = await this.listProjects(hostId, true);
      if (!sameClaim()) throw new Error('stale');
      await verifyProjectUnlocked(initialProjects);
      if (!this.drafts.retryRead(key)) throw new Error('storage');
      const draft = this.loadDraft(key);
      const previous = draft.sharedFileIds;
      const moving = previous !== undefined && draft.attachmentHost !== hostId;
      const options: DraftOptions = { hostId, projectPath: path, agentId: share.agentId, accountId: share.agentAccountId };
      if (this.sharedSessionState(id, hostId, files.length) !== 'ready') throw new Error('offline');
      if (!previous || moving) {
        const held = draft.attachments ?? [];
        const box = this.attachmentDrafts.get(key);
        if (box?.items.some((tile: DraftTile): boolean => !tile.expired && (!tile.record || !!tile.error || !!tile.confirming)) ||
          held.some((a: AttachmentRecord): boolean => !previous?.includes(a.id))) {
          throw new Error('extra');
        }
        const indexes: number[] = [];
        for (let i = 0; i < files.length; i++) {
          if (!previous || held.some((a: AttachmentRecord): boolean => a.id === previous[i])) indexes.push(i);
        }
        const gate: UploadGate = {
          current: sameClaim,
          paused: (): boolean => {
            if (!this.canProcessShares()) {
              pausedDuringImport = true;
              return true;
            }
            return false;
          },
          watch: (wake: () => void): () => void => {
            this.shareWaiters.add(wake);
            return (): void => { this.shareWaiters.delete(wake); };
          },
        };
        if (indexes.length > 0) {
          if (!this.hostOnline(hostId)) throw new Error('offline');
          if (!this.canUpload(hostId)) {
            throw new HostCallError('unsupported', 'This computer does not support file uploads.');
          }
          const client = this.clientFor(hostId);
          for (let i = 0; i < indexes.length; i++) {
            await waitUntilUnlocked();
            const idx = indexes[i];
            const prepared = await prepareSharedFile(uris[idx], kinds[idx] === 'image' ? 'photos' : 'files');
            await waitUntilUnlocked();
            const name = (names[idx] ?? '').length > 0 ? names[idx] : attachmentName(uris[idx]);
            const record = await this.uploadShareAttachment(client, name, prepared, gate, sameClaim, 'share_upload_unconfirmed');
            uploaded.push(record);
            if (!sameClaim()) throw new Error('stale');
          }
        }
        // Write nothing while locked. Wait for unlock, then re-verify share, account, pairing, and project before claiming.
        await verifyProjectUnlocked(initialProjects);
        if (this.loadDraft(key) !== draft || !sameClaim() || !this.canProcessShares()) throw new Error('stale');
        const ids = uris.map((): string => '');
        for (let i = 0; i < uploaded.length; i++) ids[indexes[i]] = uploaded[i].id;
        const next: SessionDraft = { text: previous ? draft.text : text, held: [], sharedFileIds: ids,
          shareSends: draft.shareSends, attachments: uploaded.slice(), attachmentHost: hostId, options };
        this.updateDraft(key, next);
        if (moving) this.attachmentDrafts.delete(key);
        this.attachmentBox(key, hostId).replaceRecords(uploaded);
        committed = true;
      } else if (draft.options?.projectPath !== path || (!(draft.options?.automaticAgent && !share.agentId) &&
        (draft.options?.agentId !== share.agentId || draft.options?.accountId !== share.agentAccountId))) {
        await verifyProjectUnlocked(initialProjects);
        if (this.loadDraft(key) !== draft || !sameClaim() || !this.canProcessShares()) throw new Error('stale');
        this.setDraftOptions(key, options);
      }
      if (!sameClaim() || !this.canProcessShares() || !await this.persistDraft(key)) throw new Error('storage');
      await waitUntilUnlocked();
    } finally {
      if (!committed && uploaded.length > 0 && samePairingAccount()) {
        for (let i = 0; i < uploaded.length; i++) this.discardAttachment(hostId, uploaded[i].id);
      }
      this.importingShares.delete(id);
    }
  }

  canReuploadShare(id: string, fileId: string): boolean {
    const share = pendingShares().find((item: PendingSystemShare): boolean => item.payload.id === id);
    if (!share?.newSession) return false;
    const draft = this.loadDraft(this.newDraftKey(id));
    const index = draft.sharedFileIds?.indexOf(fileId) ?? -1;
    return draft.attachmentHost === share.hostId && draft.expiredFileIds?.includes(fileId) === true &&
      index >= 0 && stagedShareFileExists(share.payload.fileItems[index]?.uri ?? '');
  }

  async reuploadSharedFile(id: string, hostId: string, path: string, fileId: string): Promise<void> {
    const key = this.newDraftKey(id);
    const share = this.shareTarget(id, hostId, path);
    const box = this.attachmentDrafts.get(key);
    if (!share || !box || this.importingShares.has(id) || !this.canReuploadShare(id, fileId)) throw new Error('stale');
    const index = this.loadDraft(key).sharedFileIds?.indexOf(fileId) ?? -1;
    const file = share.payload.fileItems[index];
    if (!file?.uri) throw new Error('stale');
    const allowed = this.hostWriteGuard(hostId);
    const current = (): boolean => allowed() && this.shareTarget(id, hostId, path) === share &&
      this.attachmentDrafts.get(key) === box && box.items.some((tile: DraftTile): boolean => tile.expired?.id === fileId);
    this.importingShares.add(id);
    try {
      const records = await this.uploadSharedFiles(hostId, [file.uri], [file.title], [file.kind], current);
      if (!current()) throw new Error('stale');
      const draft = this.loadDraft(key);
      const ids = draft.sharedFileIds?.slice() ?? [];
      if (ids[index] !== fileId) throw new Error('stale');
      ids[index] = records[0].id;
      this.drafts.replace(key, withSessionChanges(draft, { sharedFileIds: ids }));
      box.replaceExpired(fileId, records[0]);
      if (!await this.persistDraft(key)) throw new Error('share_draft_write');
    } finally {
      this.importingShares.delete(id);
    }
  }

  /** Replaced on each edit, so an old discard prompt cannot approve a newer draft. */
  sharedDraftForDiscard(id: string): SessionDraft {
    return this.loadDraft(this.newDraftKey(id));
  }

  sharedDraftNeedsConfirmation(id: string): boolean {
    return this.drafts.needsDiscardConfirmation(this.newDraftKey(id));
  }

  discardSharedDraft(id: string): void {
    const key = this.newDraftKey(id);
    this.attachmentDrafts.delete(key);
    void this.drafts.discard(key);
  }

  private async deliverShare(item: QueuedBotShare, onDispatch: () => void, present: () => boolean): Promise<void> {
    const gate = this.shareUploadGate(item.hostId, present);
    const client = this.requireBotClient(item.hostId);
    let result: BotSendMainResult | undefined;
    try {
      const records = await transferQueuedShare(item, this.botShareQueue(), {
        gate,
        wait: (): Promise<void> => this.waitForShareAccess(gate.current),
        canUpload: this.canUpload(item.hostId),
        held: async (ids: string[]): Promise<string[] | undefined> =>
          (await this.shareCall(client, (): LiveSessionRequest => client.wire.heldAttachments(ids), gate)).heldAttachments,
        upload: async (index: number): Promise<AttachmentRecord> => {
          const uri = item.fileUris[index];
          const data = await prepareSharedFile(uri, item.fileKinds[index] === 'image' ? 'photos' : 'files');
          return this.uploadShareAttachment(client, item.fileNames[index] || attachmentName(uri), data,
            gate, undefined, 'share_upload_unconfirmed');
        },
      });
      const bot = this.botById(item.hostId, item.botId);
      const chat = bot && bot.chats?.length ? defaultBotChat(bot) : undefined;
      const message = (): LiveSessionRequest => chat ?
        client.wire.sendBotChat(item.botId, chat.id, item.promptText, records) :
        client.wire.sendBotMain(item.botId, item.promptText, undefined, undefined, records);
      const response = await this.shareCall(client, message, gate, undefined, undefined, onDispatch);
      result = response.botSendMain;
      if (!result) throw new HostResponseError('invalid_message');
    } finally {
      // Keep the actual receipt, including a refusal, until the original owner can see it.
      if (present() && !this.canProcessShares()) await this.waitForShareAccess(present);
    }
    if (gate.current()) this.upsertBot(result.bot);
  }

  /** Puts shared content into a draft; its files go to the computer first, which keeps them. */
  async saveSharedToDraft(
    hostId: string,
    botId: string,
    fullSessionId: string,
    promptText: string,
    fileUris: ReadonlyArray<string>,
    fileNames: ReadonlyArray<string>,
    fileKinds: ReadonlyArray<SharedItemKind>,
    shareId: string = '',
  ): Promise<void> {
    const id = this.shareDraftId(hostId, botId, fullSessionId);
    if (!this.drafts.retryRead(id)) throw new Error('share_draft_read');
    const ids = this.importedFileIds(this.loadDraft(id), shareId);
    const missing: number[] = [];
    for (let i = 0; i < fileUris.length; i++) if (!ids[i]) missing.push(i);
    const files = await finishInBackground((): Promise<AttachmentRecord[]> =>
      this.uploadSharedFiles(hostId, missing.map((i: number): string => fileUris[i]),
        missing.map((i: number): string => fileNames[i]), missing.map((i: number): SharedItemKind => fileKinds[i])));
    const draft = this.loadDraft(id);
    const held = this.attachmentDrafts.get(id)?.items.length ?? draft.attachments?.length ?? 0;
    if (id !== this.shareDraftId(hostId, botId, fullSessionId) || held + files.length > ATTACHMENT_COUNT ||
      JSON.stringify(this.importedFileIds(draft, shareId)) !== JSON.stringify(ids)) {
      for (const file of files) this.discardAttachment(hostId, file.id);
      throw new Error('share_draft_write');
    }
    if (shareId) {
      const previous = draft.importedShares ?? [];
      if (previous.some((item: DraftShare): boolean => item.id === shareId) && draft.text.includes(promptText)) {
        promptText = '';
      }
      for (let i = 0; i < files.length; i++) ids[missing[i]] = files[i].id;
      const imports = previous.filter((item: DraftShare): boolean => item.id !== shareId &&
        pendingShares().some((s: PendingSystemShare): boolean => s.payload.id === item.id));
      imports.push({ id: shareId, fileIds: ids });
      this.drafts.replace(id, withSessionChanges(draft, { importedShares: imports }));
    }
    const saved = botId.length > 0 ? await this.addToBotDraft(hostId, botId, promptText, files) :
      await this.addToSessionDraft(fullSessionId, promptText, files);
    if (!saved) throw new Error('share_draft_write');
  }

  private upsertBotRequests(hostId: string, updated: BotRequest[]): void {
    if (updated.length === 0) return;
    const incoming = new Map<string, BotRequest>();
    for (let i = 0; i < updated.length; i++) {
      const req = updated[i];
      if (!this.olderBotRequest(incoming.get(req.id), req)) incoming.set(req.id, req);
    }
    const kept = this.botRequests.filter((current: BotRequest): boolean => {
      if (current.hostId !== hostId) return true;
      const next = incoming.get(current.id);
      if (next === undefined) return true;
      if (!this.olderBotRequest(current, next)) return false;
      incoming.delete(current.id);
      return true;
    });
    if (incoming.size === 0) return;
    this.botRequests = kept.concat(Array.from(incoming.values()))
      .sort((a: BotRequest, b: BotRequest): number => b.updatedAt - a.updatedAt);
    this.saveListsToCache(hostId);
  }

  private upsertBotChannel(channel: BotChannelView): void {
    const idx = this.botChannels.findIndex((c: BotChannelView): boolean =>
      c.hostId === channel.hostId && c.channelKey === channel.channelKey);
    const next = this.botChannels.slice();
    if (idx >= 0) next[idx] = channel;
    else next.push(channel);
    this.botChannels = next;
    this.saveListsToCache(channel.hostId);
  }

  hasCurrentBotList(hostId: string): boolean {
    const client = this.clients.get(hostId);
    return client !== undefined && this.botListGeneration.get(client) === this.hostConnectionGeneration(hostId);
  }

  async refreshBots(hostId?: string): Promise<void> {
    const targetIds: string[] = hostId !== undefined
      ? [hostId]
      : this.hosts.filter((h: HostSummary): boolean => this.signal(h) === 'connected').map((h: HostSummary): string => h.id);
    await Promise.all(targetIds.map(async (id: string): Promise<void> => {
      const client = this.clients.get(id);
      if (!client || !this.hostOnline(id)) return;
      await Promise.all([
        (async (): Promise<void> => {
          const report = this.trackHomeList(id, client, 'bots');
          try {
            const owner = this.cardOwner?.();
            const askedAt = this.botChatsOrder.taken;
            const request = ++this.listReadSequence;
            const generation = this.hostConnectionGeneration(id);
            const update = await client.call(client.wire.listBots());
            report(update.botList === undefined ? 'failed' : 'ready');
            if (this.clients.get(id) !== client || update.botList === undefined ||
              request < (this.lastBotList.get(client) ?? 0)) return;
            this.lastBotList.set(client, request);
            this.botListGeneration.set(client, generation);
            const list = update.botList;
            if (hostBotsShowOrigamiSupport(list.bots)) {
              this.clearLegacyBotAvatarHost(id);
            }
            const prevHostBots = this.bots.filter((b: BotView): boolean => b.hostId === id);
            const normalizedBots = list.bots.map((b: BotView): BotView =>
              this.normalizeVisibleBot(this.botChatsOrder.listed(b, askedAt)));
            this.botAvatarCache.onBotsListed(id, prevHostBots, normalizedBots);
            this.bots = sortBotsHomeOrder(this.bots.filter((b: BotView): boolean => b.hostId !== id).concat(normalizedBots));
            if (owner === this.cardOwner?.()) this.onCardBots?.(id);
            this.botChatsOrder.keepOnly(this.bots);
            this.botRequests = this.botRequests.filter((r: BotRequest): boolean => r.hostId !== id)
              .concat(list.requests)
              .sort((a: BotRequest, b: BotRequest): number => b.updatedAt - a.updatedAt);
            this.botChannels = this.botChannels.filter((c: BotChannelView): boolean => c.hostId !== id).concat(list.channels);
            if (list.personalBotId !== undefined) {
              this.personalBotIdByHost = recordSet(this.personalBotIdByHost, id, list.personalBotId);
            } else if (!this.hostSupportsPersonalAgent(id)) {
              this.personalBotIdByHost = recordSet(this.personalBotIdByHost, id, null);
            }
            if (list.routingMode !== undefined) {
              this.personalRoutingModeByHost = recordSet(this.personalRoutingModeByHost, id, list.routingMode);
            }
            this.botOrderByHost = recordSet(this.botOrderByHost, id, list.order ?? null);
            this.personalAgentRevision++;
            this.botAvatarImages?.retryHost(id);
            const liveBotIds = new Set<string>();
            const liveImageBotIds: string[] = [];
            for (let i = 0; i < normalizedBots.length; i++) {
              liveBotIds.add(normalizedBots[i].id);
              if (isPictureAvatar(normalizedBots[i].avatar)) {
                liveImageBotIds.push(normalizedBots[i].id);
              }
            }
            this.botAvatarImages?.reconcileHost(id, liveImageBotIds);
            this.botListsRead.add(id);
            for (let i = 0; i < normalizedBots.length; i++) {
              this.syncBotAvatarForBot(normalizedBots[i]);
            }
            for (let i = 0; i < prevHostBots.length; i++) {
              if (!liveBotIds.has(prevHostBots[i].id)) {
                this.botAvatarImages?.evictBot(id, prevHostBots[i].id);
                this.botAvatars = recordDropPrefix(this.botAvatars, botAvatarKeyPrefix(id, prevHostBots[i].id));
              }
            }
            this.saveListsToCache(id);
            this.settleBotOrder(id);
            this.markListRead(id, 'bots');
            void this.loadBotAvatars(id, normalizedBots.map((b: BotView): string => b.id));
          } catch (error) {
            report(this.isMethodUnavailable(error as Error) ? 'unsupported' : 'failed');
            if (!this.isMethodUnavailable(error as Error)) {
              console.warn('bots.list failed:', (error as Error).message);
            } else {
              this.markListRead(id, 'bots');
            }
          }
          // After the list, so that nothing is uploaded for a Bot that is gone.
          void this.flushOfflineBotShares(id);
        })(),
        this.refreshBotTargets(id),
        this.refreshBotGroups(id),
        this.refreshHostBotMeta(id),
      ]);
    }));
  }

  private async refreshHostBotMeta(hostId: string): Promise<void> {
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) return;
    await Promise.all([
      this.refreshHostAgents(hostId),
      (async (): Promise<void> => {
        try {
          await this.readProjectList(hostId, client);
        } catch { /* ignore */ }
      })(),
      this.refreshAgentOptions(hostId),
    ]);
  }

  private forgetComposerLists(hostId: string): void {
    this.commandReads.delete(hostId);
    this.draftImageUnsupported = recordDropKey(this.draftImageUnsupported, hostId);
    this.commandsByHost = recordDropKey(this.commandsByHost, hostId);
    this.commandLoadsByHost = recordDropKey(this.commandLoadsByHost, hostId);
    this.optionUpdates.delete(hostId);
    this.agentLogins.get(hostId)?.forEach((login: AgentLogin): void => { login.listedOptions = undefined; });
  }

  async refreshCommands(hostId: string, changed: boolean = false): Promise<void> {
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) return;
    const generation = this.hostConnectionGeneration(hostId);
    const pending = this.commandReads.get(hostId);
    if (pending?.client === client && pending.generation === generation) {
      if (changed) pending.changed = true;
      return;
    }
    const read: CommandRead = { client, generation, changed: false };
    this.commandReads.set(hostId, read);
    this.commandLoadsByHost = recordSet<CommandLoad>(this.commandLoadsByHost, hostId, { loading: true });
    let commands: FileCommand[] | undefined;
    let failure: Error | undefined;
    try {
      const result = await client.call(client.wire.listCommands());
      if (result.fileCommands === undefined) throw new HostResponseError('invalid_message');
      commands = result.fileCommands;
    } catch (error) {
      failure = error as Error;
    }
    if (this.commandReads.get(hostId) !== read) return;
    this.commandReads.delete(hostId);
    this.commandLoadsByHost = recordDropKey(this.commandLoadsByHost, hostId);
    if (this.clients.get(hostId) !== client || !this.hostOnline(hostId) ||
      generation !== this.hostConnectionGeneration(hostId)) return;
    if (read.changed) {
      void this.refreshCommands(hostId);
    } else if (commands !== undefined) {
      this.commandsByHost = recordSet(this.commandsByHost, hostId, commands);
    } else {
      this.commandLoadsByHost = recordSet<CommandLoad>(this.commandLoadsByHost, hostId, { loading: false, error: failure });
    }
  }

  async refreshModels(sessionId: string): Promise<boolean> {
    const target = this.target(sessionId);
    if (!target || this.activeSessionId !== sessionId) return true;
    try {
      await target.client.call(target.client.wire.refreshModels(target.id));
      return true;
    } catch (error) {
      return !this.sameSessionConnection(sessionId, target) || this.isMethodUnavailable(error);
    }
  }

  private setHostRichAgents(hostId: string, agents: RichAgentStatus[]): void {
    const previous = this.agentLogins.get(hostId);
    const next = new Map<string, AgentLogin>();
    for (const agent of agents) {
      if (agent.registered === false) continue;
      const prior = previous?.get(agent.id);
      // Keep identity across status updates, but never across a sign-out, even for the same account.
      const login: AgentLogin = prior && sameHostAccount(prior.agent, agent) ? prior : { agent };
      next.set(agent.id, login);
    }
    this.agentLogins.set(hostId, next);
    this.hostRichAgentsByHost = recordSet(this.hostRichAgentsByHost, hostId, agents);
    this.hostAdminRevision++;
  }

  listedAgentOptions(hostId: string, agentId: string): AgentStartOptions | undefined {
    return this.agentLogins.get(hostId)?.get(agentId)?.listedOptions;
  }

  async refreshAgentOptions(hostId: string): Promise<boolean> {
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) return false;
    const generation = this.hostConnectionGeneration(hostId);
    const requestedLogins = this.agentLogins.get(hostId);
    const changes = new Map<string, AgentStartOptions>();
    this.optionUpdates.set(hostId, changes);
    try {
      const res = await client.call(client.wire.listAgentOptions());
      if (this.clients.get(hostId) !== client || generation !== this.hostConnectionGeneration(hostId) ||
        this.optionUpdates.get(hostId) !== changes || res.agentStartOptions === undefined) return false;
      // Events only name an agent. Only the unmerged reply can confirm permissions for this login.
      const listed = new Map<string, AgentStartOptions | undefined>();
      const rows = res.agentStartOptions.map((option: AgentStartOptions): AgentStartOptions => {
        const id = option.agentId;
        listed.set(id, listed.has(id) ? undefined : option);
        return changes.get(id) ?? option;
      });
      this.agentLogins.get(hostId)?.forEach((login: AgentLogin, id: string): void => {
        if (login === requestedLogins?.get(id)) login.listedOptions = listed.get(id);
      });
      changes.forEach((option: AgentStartOptions): void => {
        if (!listed.has(option.agentId)) rows.push(option);
      });
      this.agentOptionsByHost = recordSet(this.agentOptionsByHost, hostId, rows);
      return true;
    } catch { return false; }
    finally {
      if (this.optionUpdates.get(hostId) === changes) this.optionUpdates.delete(hostId);
    }
  }

  async refreshBotTargets(hostId: string): Promise<void> {
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) return;
    try {
      const res = await client.call(client.wire.listBotTargets());
      if (this.clients.get(hostId) === client && res.botTargets !== undefined) {
        const next: Record<string, BotHostTarget[]> = {};
        for (const k of Object.keys(this.botTargetsByHost)) next[k] = this.botTargetsByHost[k];
        next[hostId] = res.botTargets;
        this.botTargetsByHost = next;
      }
    } catch { /* Older hosts omit bots.listTargets */ }
  }

  async refreshBotChannels(hostId: string): Promise<void> {
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) return;
    try {
      const res = await client.call(client.wire.listBotChannels());
      if (this.clients.get(hostId) === client && res.botChannels !== undefined) {
        this.botChannels = this.botChannels.filter((c: BotChannelView): boolean => c.hostId !== hostId)
          .concat(res.botChannels);
        this.saveListsToCache(hostId);
      }
    } catch { /* ignore */ }
  }

  private hostVersionKey(hostId: string): string {
    return (this.hostById(hostId)?.version ?? '').trim();
  }

  private markLegacyBotAvatarHost(hostId: string): void {
    this.legacyBotAvatarHosts.set(hostId, this.hostVersionKey(hostId));
  }

  private clearLegacyBotAvatarHost(hostId: string): void {
    this.legacyBotAvatarHosts.delete(hostId);
  }

  hostSupportsOrigamiAvatars(hostId: string): boolean {
    const hostBots = this.bots.filter((b: BotView): boolean => b.hostId === hostId);
    if (hostBotsShowOrigamiSupport(hostBots)) {
      this.clearLegacyBotAvatarHost(hostId);
      return true;
    }
    const cachedVersion = this.legacyBotAvatarHosts.get(hostId);
    if (cachedVersion !== undefined) {
      if (cachedVersion === this.hostVersionKey(hostId)) return false;
      this.clearLegacyBotAvatarHost(hostId);
    }
    return hostSupportsOrigamiBotAvatars(this.hostById(hostId)?.version, hostBots);
  }

  private withWireDraftAvatar(draft: BotDraft, supportsOrigami: boolean, supportsPersonalAgent: boolean): BotDraft {
    const stripRouting = !supportsPersonalAgent && draft.routing !== undefined;
    if (draft.avatar === undefined && !stripRouting) return draft;
    return {
      name: draft.name,
      handle: draft.handle,
      description: draft.description,
      avatar: draft.avatar !== undefined ? wireBotAvatarForHost(draft.avatar, supportsOrigami) : undefined,
      agentId: draft.agentId,
      model: draft.model,
      effort: draft.effort,
      grants: draft.grants,
      authorizedHosts: draft.authorizedHosts,
      unassignedTargetPolicy: draft.unassignedTargetPolicy,
      targetMode: draft.targetMode,
      targets: draft.targets,
      scope: draft.scope,
      ownerPermissionMode: draft.ownerPermissionMode,
      limits: draft.limits,
      channels: draft.channels,
      roleMarkdown: draft.roleMarkdown,
      createdBy: draft.createdBy,
      chatLevel: draft.chatLevel,
      routing: supportsPersonalAgent ? draft.routing : undefined,
    };
  }

  private withWireChangesAvatar(changes: BotChanges, supportsOrigami: boolean, supportsPersonalAgent: boolean): BotChanges {
    const stripRouting = !supportsPersonalAgent && (changes.routing !== undefined || changes.clearRouting === true);
    if (changes.avatar === undefined && !stripRouting) return changes;
    return {
      name: changes.name,
      handle: changes.handle,
      description: changes.description,
      avatar: changes.avatar !== undefined ? wireBotAvatarForHost(changes.avatar, supportsOrigami) : undefined,
      agentId: changes.agentId,
      model: changes.model,
      effort: changes.effort,
      clearModel: changes.clearModel,
      clearEffort: changes.clearEffort,
      grants: changes.grants,
      authorizedHosts: changes.authorizedHosts,
      unassignedTargetPolicy: changes.unassignedTargetPolicy,
      targetMode: changes.targetMode,
      targets: changes.targets,
      scope: changes.scope,
      ownerPermissionMode: changes.ownerPermissionMode,
      limits: changes.limits,
      channels: changes.channels,
      roleMarkdown: changes.roleMarkdown,
      paused: changes.paused,
      chatLevel: changes.chatLevel,
      notify: changes.notify,
      collab: changes.collab,
      routing: supportsPersonalAgent ? changes.routing : undefined,
      clearRouting: supportsPersonalAgent ? changes.clearRouting : undefined,
    };
  }

  async createBot(hostId: string, draft: BotDraft, current?: () => boolean): Promise<BotView> {
    const client = this.requireHostClient(hostId);
    const supports = this.hostSupportsOrigamiAvatars(hostId);
    const supportsPa = this.hostSupportsPersonalAgent(hostId);
    const send = (origami: boolean): Promise<LiveSessionUpdate> => client.call(
      client.wire.createBot(this.withWireDraftAvatar(draft, origami, supportsPa)), undefined, current, 'noReplay',
    );
    let res: LiveSessionUpdate;
    try {
      res = await send(supports);
    } catch (error) {
      if (!(error instanceof HostCallError) || error.code !== 'invalid_params' || !supports ||
        draft.avatar?.kind !== 'preset' || !isInvalidBotAvatarError(error.hostText)) throw error as Error;
      this.markLegacyBotAvatarHost(hostId);
      res = await send(false);
    }
    if (res.botChanged === undefined) throw new Error('Missing bot in host response');
    this.upsertBot(res.botChanged);
    return res.botChanged;
  }

  async updateBot(hostId: string, botId: string, changes: BotChanges, current?: () => boolean): Promise<BotView> {
    const client = this.requireBotClient(hostId);
    const supports = this.hostSupportsOrigamiAvatars(hostId);
    const supportsPa = this.hostSupportsPersonalAgent(hostId);
    let res: LiveSessionUpdate;
    try {
      res = await client.call(client.wire.updateBot(botId, this.withWireChangesAvatar(changes, supports, supportsPa)),
        undefined, current, current ? 'noReplay' : undefined);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (supports && changes.avatar !== undefined && changes.avatar.kind === 'preset' && isInvalidBotAvatarError(msg)) {
        this.markLegacyBotAvatarHost(hostId);
        res = await client.call(client.wire.updateBot(botId, this.withWireChangesAvatar(changes, false, supportsPa)),
          undefined, current, current ? 'noReplay' : undefined);
      } else {
        throw error instanceof Error ? error : new Error(msg);
      }
    }
    if (res.botChanged === undefined) throw new Error('Missing bot in host response');
    this.upsertBot(res.botChanged);
    return res.botChanged;
  }

  async deleteBot(hostId: string, botId: string, keepSessions: boolean = true): Promise<void> {
    const client = this.requireBotClient(hostId);
    await client.call(client.wire.deleteBot(botId, keepSessions));
    this.removeBotLocal(hostId, botId);
  }

  async resetBotMain(hostId: string, botId: string): Promise<BotView> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.resetBotMain(botId));
    if (res.botChanged === undefined) throw new Error('Missing bot in host response');
    this.upsertBot(res.botChanged);
    return res.botChanged;
  }

  async sendBotMain(
    hostId: string,
    botId: string,
    textValue: string,
    attachments: AttachmentRecord[] = [],
    start?: BotChatStart,
    refs: ContentRefItem[] = [],
  ): Promise<BotSendMainResult> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(
      client.wire.sendBotMain(botId, textValue, undefined, undefined, attachments, refs, start),
    );
    if (res.botSendMain === undefined) throw new Error('Missing sendMain response');
    this.upsertBot(res.botSendMain.bot);
    return res.botSendMain;
  }

  async setBotPaused(hostId: string, botId: string, paused: boolean, current?: () => boolean): Promise<BotView> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.setBotPaused(botId, paused), undefined, current, current ? 'noReplay' : undefined);
    if (res.botChanged === undefined) throw new Error('Missing bot in host response');
    if (!current || current()) this.upsertBot(res.botChanged);
    return res.botChanged;
  }

  async setPersonalBot(
    hostId: string,
    botId: string | null,
    routingMode?: BotRoutingMode,
    current?: () => boolean,
  ): Promise<BotPersonalState> {
    if (!this.hostSupportsPersonalAgent(hostId)) {
      throw new Error('This computer does not support Personal Assistant yet.');
    }
    const client = this.requireBotClient(hostId);
    const allowed = current ?? this.hostWriteGuard(hostId);
    if (!allowed()) throw new HostRequestNotStarted('offline');
    const res = await client.call(client.wire.setPersonalBot(botId, routingMode), undefined, allowed, 'noReplay');
    if (res.botPersonalState === undefined) throw new Error('Missing personal agent state');
    if (allowed()) this.applyPersonalState(hostId, res.botPersonalState);
    return res.botPersonalState;
  }

  async reassignBotJob(hostId: string, params: BotReassignParams): Promise<BotReassignResult> {
    if (!this.hostSupportsPersonalAgent(hostId)) {
      throw new Error('This computer does not support task reassignment yet.');
    }
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.reassignBot(params));
    if (res.botReassignResult === undefined) throw new Error('Missing reassign response');
    if (res.botReassignResult.request !== undefined) {
      this.upsertBotRequest(res.botReassignResult.request);
    }
    void this.refreshBots(hostId);
    return res.botReassignResult;
  }

  /**
   * Gives a reassigned job back to who had it and forgets the rule the reassignment left. False
   * when the computer kept the job where it went.
   */
  async undoBotReassign(
    hostId: string,
    done: BotReassignResult,
    previous: BotReassignTarget,
    originBotId: string,
  ): Promise<boolean> {
    const params = undoReassignParams(done, previous);
    if (params === undefined) return false;
    const undone = await this.reassignBotJob(hostId, params);
    if (classifyReassignResult(undone) !== 'succeeded') return false;
    if (done.rememberedMemoryId !== null && originBotId.length > 0) {
      // The job is back either way, and the rule can still be removed in the Bot's memory.
      await this.removeMemory(hostId, { layer: 'bot', botId: originBotId }, done.rememberedMemoryId)
        .catch((): void => {});
    }
    return true;
  }

  /** What is known around the jobs in a chat. */
  botJobContext(hostId: string, fullSessionId: string): BotJobContext {
    const sessionId = rawSessionIdOf(fullSessionId, hostId);
    const chatBotId = this.findSession(fullSessionId)?.bot?.botId ??
      this.bots.find((bot: BotView): boolean =>
        bot.hostId === hostId && botChatForSessionId(bot, sessionId) !== undefined)?.id ?? '';
    return {
      hostId,
      bots: this.bots,
      requests: this.botRequests,
      chatBotId,
      personalBotId: this.personalBotIdForHost(hostId) ?? '',
      sessionId,
    };
  }

  async dispatchBot(hostId: string, params: BotDispatchParams): Promise<BotRequest> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.dispatchBot(params));
    if (res.botRequest === undefined) throw new Error('Missing dispatch request');
    this.upsertBotRequest(res.botRequest);
    return res.botRequest;
  }

  async detachBotSession(hostId: string, sessionId: string): Promise<boolean> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.detachBotSession(sessionId));
    const ok = res.botDetached === true;
    if (ok) void this.refreshBots(hostId);
    return ok;
  }

  /**
   * Runs a job again, or resumes one a restart interrupted. A second tap while the first is on its
   * way waits for the same answer: the computer would refuse it.
   */
  retryBotRequest(hostId: string, requestId: string): Promise<BotRequest> {
    const key = `${hostId}/${requestId}`;
    const underWay = this.botRetryPending.get(key);
    if (underWay !== undefined) return underWay;
    const retry = this.sendBotRetry(hostId, requestId).finally((): void => {
      this.botRetryPending.delete(key);
    });
    this.botRetryPending.set(key, retry);
    return retry;
  }

  private async sendBotRetry(hostId: string, requestId: string): Promise<BotRequest> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.retryPendingBotRequest(requestId));
    if (res.botRequest === undefined) throw new Error('Missing request in response');
    this.upsertBotRequest(res.botRequest);
    return res.botRequest;
  }

  async cancelBotRequest(hostId: string, requestId: string): Promise<void> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.cancelBotRequest(requestId));
    if (res.botRequest !== undefined) this.upsertBotRequest(res.botRequest);
  }

  async archiveDoneBotRequests(hostId: string, botId: string): Promise<number> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.archiveDoneBotRequests(botId));
    await this.refreshBots(hostId);
    return res.botArchivedCount ?? 0;
  }

  private approvalThread(sessionId: string): SessionThread {
    const target = this.target(sessionId);
    return target?.client.pendingThread?.(target.id) ?? this.getThread(sessionId);
  }

  private approvalEntry(sessionId: string, entryId: string): ThreadEntry | PendingBotAsk | undefined {
    const thread = this.approvalThread(sessionId).entries.find((item: ThreadEntry): boolean => item.id === entryId);
    if (thread !== undefined) return thread;
    const ask = this.botPendingAsks[sessionId];
    if (ask?.requestId === entryId) return ask;
    for (const request of this.pendingAsksBySession[sessionId]?.requests ?? []) {
      const entry = request.asks?.entry ?? request.entry;
      if (entry?.id === entryId) return entry;
    }
    return undefined;
  }

  botWriteGuard(hostId: string): () => boolean {
    const paired = this.hostPairingKey(hostId);
    const allowed = this.hostWriteGuard(hostId);
    const client = this.clients.get(hostId);
    const disconnects = client?.disconnectCount;
    const epoch = this.approvalEpoch;
    return (): boolean => allowed() && this.hostPairingKey(hostId) === paired &&
      client?.disconnectCount === disconnects && this.approvalEpoch === epoch;
  }

  // The thread and the Bot list can receive an answer in either order.
  private botAnswerState(hostId: string, id: string, botId?: string): string {
    const client = this.clients.get(hostId);
    const prefix = hostId + '/';
    for (const sid of Object.keys(this.threads)) {
      if (!sid.startsWith(prefix)) continue;
      const thread = client?.pendingThread(sid.substring(prefix.length)) ?? this.threads[sid];
      for (const entry of thread.entries) {
        if (botId !== undefined && entry.botChannelReply?.botId === botId && entry.botChannelReply.replyId === id) {
          return JSON.stringify(entry.botChannelReply);
        }
        if (botId === undefined && entry.botDelivery?.requestId === id) return JSON.stringify(entry.botDelivery);
      }
    }
    return '';
  }

  // Compare only the request being answered. Unrelated updates can arrive during the prompt.
  private approvalState(hostId: string, request: LiveSessionRequest): string {
    const params = request.params;
    if (!params) return '';
    if (typeof params.sessionId === 'string') {
      const id = hostId + '/' + params.sessionId;
      if (typeof params.entryId === 'string') {
        const pending = this.pendingAsksBySession[id];
        return JSON.stringify([this.approvalEntry(id, params.entryId),
          pending?.answeredRequestIds?.includes(params.entryId),
          pending?.requests.find(item => item.entryId === params.entryId)]);
      }
      if (typeof params.requestId === 'string') return JSON.stringify([this.permissionForAnswer(id, params.requestId)]);
    }
    if (typeof params.taskId === 'string') {
      const view = this.taskViewFor(hostId, params.taskId);
      const task = this.tasks.find(item => item.hostId === hostId && item.id === params.taskId);
      return JSON.stringify([view?.rounds.find(item => item.id === params.roundId),
        view?.needs.find(item => item.roundId === params.roundId), task?.status, task?.needsYou]);
    }
    if (typeof params.workflowId === 'string') {
      const workflow = this.workflowFor(hostId, params.workflowId);
      return JSON.stringify([workflow?.hash, workflow?.approval]);
    }
    if (request.method === 'workflows.answerSuggestion' && typeof params.id === 'string') {
      for (const id of Object.keys(this.workflowSuggestionsBySession)) {
        if (!id.startsWith(hostId + '/')) continue;
        const card = this.workflowSuggestionsFor(id).find(item => item.id === params.id);
        if (card) return JSON.stringify(card);
      }
    }
    if (typeof params.botId === 'string' && typeof params.replyId === 'string') {
      const bot = this.botById(hostId, params.botId);
      return JSON.stringify([bot?.channelReplies?.find(item => item.id === params.replyId),
        this.botAnswerState(hostId, params.replyId, params.botId)]);
    }
    if (request.method === 'bots.deliveryAction' && typeof params.requestId === 'string') {
      return JSON.stringify([this.botRequests.find(item => item.hostId === hostId && item.id === params.requestId),
        this.botAnswerState(hostId, params.requestId)]);
    }
    return '';
  }

  requiresApprovalVerification(): boolean {
    return notificationController.snapshot().prefs.requireAuthBeforeAllow;
  }

  private installApprovalCheck(hostId: string, client: HostSessions): void {
    client.isAppLocked = (): boolean => this.isAppLocked();
    client.approvalCheck = (request: LiveSessionRequest): ApprovalCheck | undefined => {
      if (!this.requiresApprovalVerification()) return undefined;
      const allowed = this.botWriteGuard(hostId);
      const before = this.approvalState(hostId, request);
      const copy = yuyuSecurityText(this.effectiveAppLanguage());
      return {
        current: (): boolean => this.clients.get(hostId) === client && allowed() &&
          this.approvalState(hostId, request) === before,
        verify: async (): Promise<boolean> => await securityLock.verifySensitiveAction(copy.promptAllow) === 'success',
      };
    };
  }

  async mayApproveBotChange(full: boolean, creating: boolean = false): Promise<boolean> {
    if (this.isAppLocked()) return false;
    const language = this.effectiveAppLanguage();
    const title = fullAccessVerifyPrompt(language);
    if (this.requiresApprovalVerification()) {
      const copy = yuyuSecurityText(language);
      const result = await securityLock.verifySensitiveAction(full ? title : copy.promptAllow);
      if (this.isAppLocked()) return false;
      if (creating && (result === 'notEnrolled' || result === 'unsupported')) {
        this.showToast(copy.setupApprovalLock.replace('{setting}', copy.confirmApprovals), '', undefined, 'alert');
      }
      return result === 'success';
    }
    if (!full) return true;
    return creating ? securityLock.confirmRoutineFullAccess(title) : securityLock.mayChooseFullAccess(title);
  }

  async answerBotChange(
    fullSessionId: string,
    entryId: string,
    decision: BotChangeDecision,
    keepSessions?: boolean,
    createdBotId?: string,
    shown?: string[],
    check?: AnswerCheck,
    current?: () => boolean,
  ): Promise<void> {
    const target = this.target(fullSessionId);
    if (target === undefined) throw new Error('Host is offline');
    const entry = this.approvalEntry(fullSessionId, entryId)?.botChange;
    let canSend: HostSendCheck | undefined = current;
    let verified = createdBotId !== undefined && current !== undefined;
    if (decision === 'confirm' && createdBotId === undefined && entry?.action !== 'delete') {
      const before = JSON.stringify(entry);
      const allowed = this.botWriteGuard(fullSessionId.split('/')[0]);
      canSend = (resending?: boolean): boolean => !resending && allowed() && (current === undefined || current()) &&
        this.sameSessionConnection(fullSessionId, target) && entry?.outcome === undefined &&
        JSON.stringify(this.approvalEntry(fullSessionId, entryId)?.botChange) === before;
      const full = entry === undefined || entry.bot.grants?.some(botGrantIsFullAccess) === true;
      verified = this.requiresApprovalVerification();
      if (!await this.mayApproveBotChange(full) || !canSend()) {
        throw new Error(yuyuSecurityText(this.effectiveAppLanguage()).verificationRequired);
      }
    }
    check?.(entryId);
    const card = this.cardCurrent(check, entryId);
    const guard: HostSendCheck | undefined = card ?
      (retry?: boolean): boolean => card() && (!canSend || canSend(retry)) : canSend;
    await target.client.call(
      target.client.wire.answerBotChange(target.id, entryId, decision, keepSessions, createdBotId, shown),
      undefined, guard, guard ? 'noReplay' : undefined, undefined, verified ? VERIFIED_BOT_CHANGE : undefined,
    );
  }

  async answerBotTargetAccess(
    fullSessionId: string,
    entryId: string,
    decision: BotTargetAccessDecision,
    projectMode?: BotHostProjectMode,
    projectPaths?: string[],
    level?: BotGrantLevel,
    registerProject?: boolean,
    shown?: string[],
    check?: AnswerCheck,
  ): Promise<void> {
    const target = this.target(fullSessionId);
    if (target === undefined) throw new Error('Host is offline');
    const entry = this.approvalEntry(fullSessionId, entryId)?.botTargetAccess;
    if (decision !== 'decline' && entry?.unregisterProjectOnly === true) throw new AnswerNotShown(entryId);
    let canSend: HostSendCheck | undefined = undefined;
    if (decision !== 'decline' && (level ?? entry?.level) === 'full') {
      const before = JSON.stringify(entry);
      const allowed = this.botWriteGuard(fullSessionId.split('/')[0]);
      canSend = (resending?: boolean): boolean => !resending && allowed() &&
        this.sameSessionConnection(fullSessionId, target) && entry?.outcome === undefined &&
        JSON.stringify(this.approvalEntry(fullSessionId, entryId)?.botTargetAccess) === before;
      if (!await this.mayApproveBotChange(true) || !canSend()) {
        throw new Error(yuyuSecurityText(this.effectiveAppLanguage()).verificationRequired);
      }
    }
    check?.(entryId);
    const card = this.cardCurrent(check, entryId);
    const guard: HostSendCheck | undefined = card ?
      (retry?: boolean): boolean => card() && (!canSend || canSend(retry)) : canSend;
    await target.client.call(
      target.client.wire.answerBotTargetAccess(
        target.id,
        entryId,
        decision,
        projectMode,
        projectPaths,
        level,
        registerProject,
        shown,
      ),
      undefined, guard, guard ? 'noReplay' : undefined, undefined,
      canSend ? VERIFIED_BOT_TARGET : undefined,
    );
  }

  async answerBotSshAccess(
    fullSessionId: string,
    entryId: string,
    decision: BotSshAccessDecision,
    level?: BotSshGrantLevel,
  ): Promise<void> {
    const target = this.target(fullSessionId);
    if (target === undefined) throw new Error('Host is offline');
    await this.sendSessionAnswer(
      fullSessionId, target, target.client.wire.answerBotSshAccess(target.id, entryId, decision, level),
    );
  }

  async answerSshAccess(
    fullSessionId: string,
    entryId: string,
    decision: SshAccessDecision,
    durationMinutes?: SshLeaseDurationMinutes,
  ): Promise<void> {
    const target = this.target(fullSessionId);
    if (target === undefined) throw new Error('Host is offline');
    await this.sendSessionAnswer(
      fullSessionId, target, target.client.wire.answerSshAccess(target.id, entryId, decision, durationMinutes),
    );
  }

  async answerSshExec(
    fullSessionId: string,
    entryId: string,
    decision: SshExecDecision,
    canary?: boolean,
    canaryAlias?: string,
  ): Promise<void> {
    const target = this.target(fullSessionId);
    if (target === undefined) throw new Error('Host is offline');
    await this.sendSessionAnswer(
      fullSessionId, target, target.client.wire.answerSshExec(target.id, entryId, decision, canary, canaryAlias),
    );
  }

  async answerSshRollout(
    fullSessionId: string,
    entryId: string,
    decision: SshRolloutDecision,
  ): Promise<void> {
    const target = this.target(fullSessionId);
    if (target === undefined) throw new Error('Host is offline');
    await this.sendSessionAnswer(
      fullSessionId, target, target.client.wire.answerSshRollout(target.id, entryId, decision),
    );
  }

  sshLeasesForHost(hostId: string): SshAccessLease[] {
    return this.sshLeasesByHost[hostId] ?? [];
  }

  isSshLeaseActive(hostId: string, leaseId: string | undefined): boolean {
    if (hostId.length === 0 || leaseId === undefined || leaseId.length === 0) return false;
    return sshLeaseIsActive(this.sshLeasesByHost[hostId] ?? [], leaseId);
  }

  ensureSshLeasesLoaded(hostId: string): void {
    if (hostId.length === 0) return;
    if (this.sshLeasesLoadedHosts.has(hostId) || this.sshLeasesInFlight.has(hostId)) return;
    if (!this.hostOnline(hostId)) return;
    void this.refreshSshLeases(hostId);
  }

  async refreshSshLeases(hostId: string, sessionId?: string): Promise<SshAccessLease[]> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) {
      return this.sshLeasesForHost(hostId);
    }
    const trackAll = sessionId === undefined || sessionId.length === 0;
    if (trackAll) {
      if (this.sshLeasesInFlight.has(hostId)) return this.sshLeasesForHost(hostId);
      this.sshLeasesInFlight.add(hostId);
    }
    try {
      const res = await client.call(client.wire.listSshLeases(sessionId));
      const leases = res.sshLeases ?? [];
      if (trackAll && this.clients.get(hostId) === client) {
        this.sshLeasesByHost = recordSet(this.sshLeasesByHost, hostId, leases);
        this.sshLeasesLoadedHosts.add(hostId);
      }
      return leases;
    } catch (error) {
      if (trackAll && this.isMethodUnavailable(error as Error)) {
        this.sshLeasesLoadedHosts.add(hostId);
      }
      return this.sshLeasesForHost(hostId);
    } finally {
      if (trackAll) this.sshLeasesInFlight.delete(hostId);
    }
  }

  async revokeSshLease(hostId: string, leaseId?: string, all?: boolean): Promise<number> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) {
      throw new Error('Host is offline');
    }
    const res = await client.call(client.wire.revokeSshLease(leaseId, all));
    if (all === true) {
      this.sshLeasesByHost = recordSet(this.sshLeasesByHost, hostId, []);
    } else if (leaseId !== undefined && leaseId.length > 0) {
      const current = this.sshLeasesByHost[hostId] ?? [];
      const next = current.filter((item: SshAccessLease): boolean => item.id !== leaseId);
      this.sshLeasesByHost = recordSet(this.sshLeasesByHost, hostId, next);
    }
    return res.sshRevokedCount ?? 0;
  }

  // MARK: Bots v2 Lifecycle, Multi-chat, Tasks, Delivery, Space, Channels, Webhooks, SSH & Memory

  async getBot(hostId: string, botId: string): Promise<BotView | null> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.getBot(botId));
    if (res.botChanged === undefined) return null;
    this.upsertBot(res.botChanged);
    return this.normalizeVisibleBot(res.botChanged);
  }

  private applyAppendedBotChats(hostId: string, botId: string): boolean {
    const idx = this.bots.findIndex((b: BotView): boolean => b.hostId === hostId && b.id === botId);
    if (idx < 0) return false;
    const merged = this.botChatsOrder.withHostChats(this.bots[idx]);
    const normalized = this.normalizeVisibleBot(merged);
    const next = this.bots.slice();
    next[idx] = normalized;
    this.bots = next;
    this.onSessionCardChange?.();
    this.saveListsToCache(hostId);
    return true;
  }

  async loadBotChats(
    hostId: string,
    botId: string,
    archived: boolean,
    createdAt: number,
    isActive?: () => boolean,
  ): Promise<BotChatsLoadOutcome> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId) || !this.hasCurrentBotList(hostId)) return 'cancelled';
    const generation = this.hostConnectionGeneration(hostId);
    return await loadBotChatPages({
      isValid: (): boolean => {
        if (isActive !== undefined && !isActive()) return false;
        if (!this.hostOnline(hostId) || !this.hasCurrentBotList(hostId)) return false;
        if (this.clients.get(hostId) !== client) return false;
        if (this.hostConnectionGeneration(hostId) !== generation) return false;
        const live = this.botById(hostId, botId);
        return live !== undefined && live.createdAt === createdAt;
      },
      liveBot: (): BotView | undefined => this.botById(hostId, botId),
      taken: (): number => this.botChatsOrder.taken,
      sequenceOf: (): number | undefined => this.botChatsOrder.sequenceOf(hostId, botId),
      fetchPage: async (before: BotChatPageCursor): Promise<BotChatsResult | undefined> => {
        const res = await client.call(client.wire.botChats(botId, archived, before), undefined, undefined, 'noReplay');
        return res.botChats;
      },
      append: (result: BotChatsResult, before: BotChatPageCursor, askedAt: number): boolean => {
        if (!this.botChatsOrder.append(hostId, botId, result, archived, before, askedAt)) return false;
        return this.applyAppendedBotChats(hostId, botId);
      },
    }, archived);
  }

  async exportBot(hostId: string, botId: string): Promise<BotExportResult> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.exportBot(botId));
    if (res.botExport === undefined) throw new Error('Missing bot export archive');
    return res.botExport;
  }

  async moveBotHome(hostId: string, botId: string, targetHostId: string): Promise<void> {
    const client = this.requireBotClient(hostId);
    await client.call(client.wire.moveBotHome(botId, targetHostId));
    this.removeBotLocal(hostId, botId);
  }

  async dismissIdleBots(hostId: string, botIds: string[]): Promise<number> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.dismissIdleBots(botIds));
    void this.refreshBots(hostId);
    return res.botDismissedIdleCount ?? 0;
  }

  async uploadBotAvatar(
    hostId: string,
    botId: string,
    mimeType: string,
    dataBase64: string,
    crop?: BotAvatarCrop,
  ): Promise<BotView> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.uploadBotAvatar(botId, mimeType, dataBase64, crop));
    if (res.botChanged === undefined) throw new Error('Missing bot in host response');
    // An older computer keeps the name of the file when its picture changes.
    const avatarFile = botAvatarFile(res.botChanged.avatar);
    await this.botAvatarImages?.seedFromBase64(
      hostId,
      botId,
      avatarFile,
      res.botChanged.updatedAt,
      dataBase64,
    );
    if (avatarFile.length > 0) {
      const next = recordDropPrefix(this.botAvatars, botAvatarKeyPrefix(hostId, botId));
      next[botAvatarKey(hostId, botId, avatarFile)] = `data:${mimeType};base64,${dataBase64}`;
      this.botAvatars = next;
    }
    this.upsertBot(res.botChanged, false, true);
    if (this.botAvatarImages !== null && avatarFile.length > 0) {
      void this.loadBotAvatar(hostId, botId, `data:${mimeType};base64,${dataBase64}`);
    }
    return res.botChanged;
  }

  async checkBotFolder(hostId: string, targetHostId: string | null, path: string): Promise<BotCheckFolderResult> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.checkBotFolder(targetHostId, path));
    if (res.botCheckFolder !== undefined) return res.botCheckFolder;
    const denied: BotCheckFolderDenied = {
      ok: false,
      code: 'check_failed',
      reason: 'Missing folder check result',
    };
    return denied;
  }

  sshServersForHost(hostId: string): ManagedSshServer[] {
    return this.sshServersByHost[hostId] ?? [];
  }

  private receiveSshVault(hostId: string, snapshot: SshVaultSnapshot): void {
    this.sshVaultReads.delete(hostId);
    this.sshServersByHost = recordSet(this.sshServersByHost, hostId, activeSshServers(snapshot));
  }

  async getSshVault(hostId: string): Promise<SshVaultSnapshot> {
    const client = this.requireBotClient(hostId);
    const generation = this.hostConnectionGeneration(hostId);
    const request = client.wire.getSshVault();
    this.sshVaultReads.set(hostId, request);
    try {
      const res = await client.call(request, undefined, undefined, 'noReplay');
      // A push or a newer read may have overtaken a multipart response.
      if (this.sshVaultReads.get(hostId) !== request || this.clients.get(hostId) !== client ||
        this.hostConnectionGeneration(hostId) !== generation || !res.sshVaultSnapshot) return emptySshVaultSnapshot();
      this.receiveSshVault(hostId, res.sshVaultSnapshot);
      return res.sshVaultSnapshot;
    } catch (error) {
      if (this.isMethodUnavailable(error as Error)) return emptySshVaultSnapshot();
      throw error instanceof Error ? error : new Error(this.fallbackError('load_ssh_vault'));
    } finally {
      if (this.sshVaultReads.get(hostId) === request) this.sshVaultReads.delete(hostId);
    }
  }

  async refreshSshServers(hostId: string): Promise<ManagedSshServer[]> {
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) return this.sshServersForHost(hostId);
    try {
      const snapshot = await this.getSshVault(hostId);
      return activeSshServers(snapshot);
    } catch {
      return this.sshServersForHost(hostId);
    }
  }

  async newBotChat(hostId: string, botId: string, current?: () => boolean): Promise<BotNewChatResult> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.newBotChat(botId), undefined, current, current ? 'noReplay' : undefined);
    if (res.botNewChat === undefined) throw new Error('Missing newChat response');
    if (!current || current()) this.upsertBot(res.botNewChat.bot);
    return res.botNewChat;
  }

  async sendBotChat(
    hostId: string,
    botId: string,
    chatId: string,
    textValue: string,
    attachments: AttachmentRecord[] = [],
    start?: BotChatStart,
    refs: ContentRefItem[] = [],
    requestId?: string,
  ): Promise<BotSendMainResult> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.sendBotChat(botId, chatId, textValue, attachments, start, refs, requestId));
    if (res.botSendMain === undefined) throw new HostResponseError('invalid_message');
    this.upsertBot(res.botSendMain.bot);
    return res.botSendMain;
  }

  async archiveBotChat(hostId: string, botId: string, chatId: string): Promise<BotView> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.archiveBotChat(botId, chatId));
    if (res.botChanged === undefined) throw new Error('Missing bot in host response');
    this.upsertBot(res.botChanged);
    return res.botChanged;
  }

  async restoreBotChat(hostId: string, botId: string, chatId: string): Promise<BotView> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.restoreBotChat(botId, chatId));
    if (res.botChanged === undefined) throw new Error('Missing bot in host response');
    this.upsertBot(res.botChanged);
    return res.botChanged;
  }

  async deleteBotChat(hostId: string, botId: string, chatId: string): Promise<BotView> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.deleteBotChat(botId, chatId));
    if (res.botChanged === undefined) throw new Error('Missing bot in host response');
    this.upsertBot(res.botChanged);
    return res.botChanged;
  }

  async renameBotChat(hostId: string, botId: string, chatId: string, title: string): Promise<BotView> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.renameBotChat(botId, chatId, title));
    if (res.botChanged === undefined) throw new Error('Missing bot in host response');
    this.upsertBot(res.botChanged);
    return res.botChanged;
  }

  async setBotDefaultChat(hostId: string, botId: string, chatId: string): Promise<BotView> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.setBotDefaultChat(botId, chatId));
    if (res.botChanged === undefined) throw new Error('Missing bot in host response');
    this.upsertBot(res.botChanged);
    return res.botChanged;
  }

  async setBotChatLevel(hostId: string, botId: string, chatId: string, level: BotGrantLevel): Promise<BotView> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.setBotChatLevel(botId, chatId, level));
    if (res.botChanged === undefined) throw new Error('Missing bot in host response');
    this.upsertBot(res.botChanged);
    return res.botChanged;
  }

  /** `inspected` is what the user was shown before a discard that loses work. */
  async botDeliveryAction(hostId: string, requestId: string, action: BotDeliveryAction,
    inspected?: WorktreeInspection, check?: AnswerCheck): Promise<BotRequest> {
    const client = this.requireBotClient(hostId);
    const res = await sendAnswer(requestId, check, (): Promise<LiveSessionUpdate> =>
      client.call(client.wire.botDeliveryAction(requestId, action, inspected)));
    if (res.botRequest === undefined) throw new Error('Missing request in deliveryAction response');
    this.upsertBotRequest(res.botRequest);
    return res.botRequest;
  }

  async moveBotRequest(hostId: string, requestId: string, targetHostId: string | null): Promise<BotRequest> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.moveBotRequest(requestId, targetHostId));
    if (res.botRequest === undefined) throw new Error('Missing request in moveRequest response');
    this.upsertBotRequest(res.botRequest);
    return res.botRequest;
  }

  async moveBotRequestToFront(hostId: string, requestId: string): Promise<BotRequest> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.moveBotRequestToFront(requestId));
    if (res.botRequest === undefined) throw new Error('Missing request in moveToFront response');
    this.upsertBotRequest(res.botRequest);
    return res.botRequest;
  }

  async archiveBotRequests(hostId: string, requestIds: string[]): Promise<BotRequest[]> {
    if (requestIds.length === 0) return [];
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.archiveBotRequests(requestIds));
    const updated = res.botRequests ?? [];
    this.upsertBotRequests(hostId, updated);
    return updated;
  }

  async unarchiveBotRequests(hostId: string, requestIds: string[]): Promise<BotRequest[]> {
    if (requestIds.length === 0) return [];
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.unarchiveBotRequests(requestIds));
    const updated = res.botRequests ?? [];
    this.upsertBotRequests(hostId, updated);
    return updated;
  }

  async copyBotWorkAsMySession(hostId: string, sessionId: string): Promise<BotCopiedSessionResult> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.copyBotWorkAsMySession(sessionId));
    if (res.botCopiedSession === undefined) throw new Error('Missing copied session response');
    return res.botCopiedSession;
  }

  async botSpaceList(hostId: string, botId: string): Promise<BotSpaceList> {
    const client = this.requireBotClient(hostId);
    try {
      const res = await client.call(client.wire.botSpaceList(botId));
      return res.botSpaceList ?? emptyBotSpaceList(botId);
    } catch (error) {
      if (this.isMethodUnavailable(error as Error)) {
        const legacy = await this.botWorkspaceList(hostId, botId);
        return {
          botId: legacy.botId,
          displayPath: legacy.displayPath,
          totalBytes: legacy.totalBytes,
          notes: legacy.entries,
          inbox: [],
          temp: [],
        };
      }
      throw error instanceof Error ? error : new Error('Bot space request failed');
    }
  }

  async botSpaceAdd(hostId: string, botId: string, name: string, bytes: Uint8Array): Promise<BotWorkspaceEntry> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.botSpaceAdd(botId, name), bytes);
    if (res.botSpaceEntry === undefined) throw new Error('Missing space entry in response');
    return res.botSpaceEntry;
  }

  botMemoryProposalsFor(hostId: string, botId: string): BotMemoryProposal[] {
    return this.botMemoryProposalsByKey[`${hostId}/${botId}`] ?? [];
  }

  async botMemoryProposals(hostId: string, botId: string): Promise<BotMemoryProposal[]> {
    const client = this.requireBotClient(hostId);
    try {
      const res = await client.call(client.wire.botMemoryProposals(botId));
      const proposals = res.botMemoryProposals?.proposals ?? [];
      this.botMemoryProposalsByKey = recordSet(this.botMemoryProposalsByKey, `${hostId}/${botId}`, proposals);
      return proposals;
    } catch (error) {
      if (this.isMethodUnavailable(error as Error)) return [];
      throw error instanceof Error ? error : new Error('Memory proposals request failed');
    }
  }

  async answerBotMemoryProposal(
    hostId: string,
    botId: string,
    sessionId: string,
    entryId: string,
    remember: boolean,
    digest?: string,
  ): Promise<void> {
    const client = this.requireBotClient(hostId);
    await client.call(client.wire.answerBotMemoryProposal(botId, sessionId, entryId, remember, digest));
    const key = `${hostId}/${botId}`;
    const current = this.botMemoryProposalsByKey[key];
    if (current !== undefined) {
      const filtered = current.filter((p: BotMemoryProposal): boolean =>
        !(p.sessionId === sessionId && p.entryId === entryId));
      this.botMemoryProposalsByKey = recordSet(this.botMemoryProposalsByKey, key, filtered);
    }
  }

  async memoryOverview(hostId: string, forSwitches?: () => boolean): Promise<MemoryOverview> {
    const client = this.requireBotClient(hostId);
    // Memory overviews live on their page. A read for a different view cannot update the switches.
    const request = client.wire.memoryOverview();
    const res = forSwitches === undefined ? await client.call(request) :
      await this.readHostSwitch(hostId, 'memory', client, request, forSwitches);
    if (res.memoryOverview !== undefined) return res.memoryOverview;
    const empty: MemoryOverview = { enabled: false, global: [], projects: [], importable: 0 };
    return empty;
  }

  async listMemory(hostId: string, scope: MemoryScope): Promise<MemoryEntry[]> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.listMemory(scope));
    return res.memoryEntries ?? [];
  }

  async queryMemory(
    hostId: string,
    scope: MemoryScope,
    query?: string,
    offset?: number,
    limit?: number,
  ): Promise<MemoryListResult> {
    const client = this.requireBotClient(hostId);
    try {
      const res = await client.call(client.wire.queryMemory(scope, query, offset, limit));
      if (res.memoryListResult !== undefined) return res.memoryListResult;
      return { items: [], hasMore: false };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!isUnknownMethodError(msg)) {
        throw err instanceof Error ? err : new Error(msg);
      }
      // Graceful fallback for older hosts that only support `memory.list`.
      const all = await this.listMemory(hostId, scope);
      const q = (query ?? '').trim().toLowerCase();
      const filtered = q.length === 0
        ? all
        : all.filter((e: MemoryEntry): boolean =>
          e.title.toLowerCase().includes(q) ||
          e.description.toLowerCase().includes(q) ||
          e.body.toLowerCase().includes(q));
      const start = offset !== undefined && offset > 0 ? Math.floor(offset) : 0;
      const pageSize = limit !== undefined && limit > 0 ? Math.floor(limit) : MEMORY_QUERY_DEFAULT_LIMIT;
      const slice = filtered.slice(start, start + pageSize);
      return {
        items: slice,
        hasMore: start + slice.length < filtered.length,
        total: filtered.length,
        mode: 'keyword',
      };
    }
  }

  async getMemory(hostId: string, scope: MemoryScope, id: string): Promise<MemoryEntry | null> {
    const client = this.requireBotClient(hostId);
    try {
      const res = await client.call(client.wire.getMemory(scope, id));
      return res.memoryGetResult ?? null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!isUnknownMethodError(msg)) {
        throw err instanceof Error ? err : new Error(msg);
      }
      const all = await this.listMemory(hostId, scope);
      for (let i = 0; i < all.length; i++) {
        if (all[i].id === id) return all[i];
      }
      return null;
    }
  }

  async setMemoryProviders(hostId: string, config: MemoryProvidersConfig): Promise<MemoryProvidersConfig> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.setMemoryProviders(config));
    return res.memoryProviders ?? config;
  }

  async memoryBackendStatus(hostId: string, backendId: string): Promise<MemoryBackendStatusResponse | null> {
    const client = this.requireBotClient(hostId);
    try {
      const res = await client.call(client.wire.memoryBackendStatus(backendId));
      return res.memoryBackendStatus ?? null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isUnknownMethodError(msg)) return null;
      throw err instanceof Error ? err : new Error(msg);
    }
  }

  async saveMemory(hostId: string, scope: MemoryScope, id: string | null, draft: MemoryDraft): Promise<MemoryEntry> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.saveMemory(scope, id, draft));
    if (res.memoryEntry === undefined) throw new Error('Missing memory entry in response');
    return res.memoryEntry;
  }

  async removeMemory(hostId: string, scope: MemoryScope, id: string): Promise<void> {
    const client = this.requireBotClient(hostId);
    await client.call(client.wire.removeMemory(scope, id));
  }

  async moveMemoryToGlobal(hostId: string, project: string, id: string): Promise<MemoryEntry> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.moveMemoryToGlobal(project, id));
    if (res.memoryEntry === undefined) throw new Error('Missing memory entry in response');
    return res.memoryEntry;
  }

  private async changeMemorySwitch(hostId: string, enabled: boolean, bot: boolean): Promise<void> {
    const client = this.requireBotClient(hostId);
    const valid = this.hostWriteGuard(hostId);
    const check: PendingHostSwitch = {
      field: bot ? 'botEnabled' : 'enabled',
      readable: (answer: LiveSessionUpdate): boolean => {
        const overview = answer.result as MemoryOverview | undefined;
        return typeof (bot ? overview?.botEnabled : overview?.enabled) === 'boolean' && answer.memoryOverview !== undefined;
      },
    };
    await this.writeHostSwitch(hostId, 'memory', check, (): Promise<LiveSessionUpdate> =>
      client.call(bot ? client.wire.setBotMemoryEnabled(enabled) : client.wire.setMemoryEnabled(enabled), undefined, valid));
  }

  async setMemoryEnabled(hostId: string, enabled: boolean): Promise<void> {
    await this.changeMemorySwitch(hostId, enabled, false);
  }

  async setBotMemoryEnabled(hostId: string, enabled: boolean): Promise<void> {
    await this.changeMemorySwitch(hostId, enabled, true);
  }

  async memoryImportScan(hostId: string): Promise<MemoryImportScan> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.memoryImportScan());
    if (res.memoryImportScan !== undefined) return res.memoryImportScan;
    const empty: MemoryImportScan = { sources: [] };
    return empty;
  }

  async importMemory(
    hostId: string,
    sources: MemoryImportSource[],
    globalKeys: string[],
  ): Promise<MemoryImportResult> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.importMemory(sources, globalKeys));
    if (res.memoryImportResult !== undefined) return res.memoryImportResult;
    const empty: MemoryImportResult = { imported: 0, skipped: 0, global: 0 };
    return empty;
  }

  async connectBotChannel(
    hostId: string,
    botId: string,
    channelKey: string,
    credentials: Record<string, string>,
  ): Promise<BotView> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.connectBotChannel(botId, channelKey, credentials));
    if (res.botChanged === undefined) throw new Error('Missing bot in response');
    this.upsertBot(res.botChanged);
    return res.botChanged;
  }

  async disconnectBotChannel(hostId: string, botId: string, channelKey: string): Promise<BotView> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.disconnectBotChannel(botId, channelKey));
    if (res.botChanged === undefined) throw new Error('Missing bot in response');
    this.upsertBot(res.botChanged);
    return res.botChanged;
  }

  async unbindBotChannelOwner(hostId: string, botId: string, channelKey: string, ownerId: string): Promise<void> {
    const client = this.requireBotClient(hostId);
    await client.call(client.wire.unbindBotChannelOwner(botId, channelKey, ownerId));
  }

  async answerBotChannelGroup(
    hostId: string,
    botId: string,
    channelKey: string,
    chatId: string,
    join: boolean,
  ): Promise<void> {
    const client = this.requireBotClient(hostId);
    await client.call(client.wire.answerBotChannelGroup(botId, channelKey, chatId, join));
  }

  async removeBotChannelGroup(hostId: string, botId: string, channelKey: string, chatId: string): Promise<void> {
    const client = this.requireBotClient(hostId);
    await client.call(client.wire.removeBotChannelGroup(botId, channelKey, chatId));
  }

  async answerBotChannelReply(
    hostId: string,
    botId: string,
    replyId: string,
    sendToChannel: boolean,
    replyText?: string,
    check?: AnswerCheck,
    shown?: string[],
  ): Promise<BotView> {
    const client = this.requireBotClient(hostId);
    const res = await sendAnswer(replyId, check, (): Promise<LiveSessionUpdate> =>
      client.call(client.wire.answerBotChannelReply(botId, replyId, sendToChannel, replyText, shown)));
    if (res.botChanged === undefined) throw new Error('Missing bot in response');
    this.upsertBot(res.botChanged);
    return res.botChanged;
  }

  async createBotWebhook(hostId: string, botId: string, webhook: BotWebhookInput): Promise<BotWebhookSecretResult> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.createBotWebhook(botId, webhook));
    if (res.botWebhookSecret === undefined) throw new Error('Missing webhook secret response');
    this.upsertBot(res.botWebhookSecret.bot);
    return res.botWebhookSecret;
  }

  async updateBotWebhook(
    hostId: string,
    botId: string,
    webhookId: string,
    changes: BotWebhookInput,
  ): Promise<BotView> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.updateBotWebhook(botId, webhookId, changes));
    if (res.botChanged === undefined) throw new Error('Missing bot in response');
    this.upsertBot(res.botChanged);
    return res.botChanged;
  }

  async rotateBotWebhook(hostId: string, botId: string, webhookId: string): Promise<BotWebhookSecretResult> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.rotateBotWebhook(botId, webhookId));
    if (res.botWebhookSecret === undefined) throw new Error('Missing webhook secret response');
    this.upsertBot(res.botWebhookSecret.bot);
    return res.botWebhookSecret;
  }

  async removeBotWebhook(hostId: string, botId: string, webhookId: string): Promise<BotView> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.removeBotWebhook(botId, webhookId));
    if (res.botChanged === undefined) throw new Error('Missing bot in response');
    this.upsertBot(res.botChanged);
    return res.botChanged;
  }

  async botWorkspaceList(hostId: string, botId: string, path?: string): Promise<BotWorkspaceList> {
    const client = this.requireBotClient(hostId);
    try {
      const res = await client.call(client.wire.botWorkspaceList(botId, path));
      return res.botWorkspaceList ?? { botId, displayPath: '', currentPath: path ?? '', totalBytes: 0, entries: [] };
    } catch (error) {
      if (this.isMethodUnavailable(error as Error)) {
        return { botId, displayPath: '', currentPath: path ?? '', totalBytes: 0, entries: [] };
      }
      throw error instanceof Error ? error : new Error('Workspace request failed');
    }
  }

  async botWorkspaceRead(hostId: string, botId: string, path: string): Promise<BotWorkspaceFileContent> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.botWorkspaceRead(botId, path));
    if (res.botWorkspaceFile === undefined) throw new Error('Missing file content');
    return res.botWorkspaceFile;
  }

  async botWorkspaceClean(hostId: string, botId: string, path?: string): Promise<number> {
    const client = this.requireBotClient(hostId);
    try {
      const res = await client.call(client.wire.botWorkspaceClean(botId, path));
      return res.botWorkspaceRemoved ?? 0;
    } catch (error) {
      if (this.isMethodUnavailable(error as Error)) return 0;
      throw error instanceof Error ? error : new Error('Clean workspace failed');
    }
  }

  async botWorkspaceReveal(hostId: string, botId: string, path?: string): Promise<boolean> {
    const client = this.requireBotClient(hostId);
    try {
      const res = await client.call(client.wire.botWorkspaceReveal(botId, path));
      return res.botWorkspaceRevealed === true;
    } catch (error) {
      if (this.isMethodUnavailable(error as Error)) return false;
      throw error instanceof Error ? error : new Error('Reveal workspace failed');
    }
  }

  async configureBotChannel(hostId: string, channelKey: string, config: BotChannelConfigPatch): Promise<BotChannelView> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.configureBotChannel(channelKey, config));
    if (res.botChannel === undefined) throw new Error('Missing channel in response');
    this.upsertBotChannel(res.botChannel);
    return res.botChannel;
  }

  async bindBotChannel(hostId: string, botId: string, channelKey: string, binding: BotChannelBindingPatch): Promise<BotView> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.bindBotChannel(botId, channelKey, binding));
    if (res.botChanged === undefined) throw new Error('Missing bot in response');
    this.upsertBot(res.botChanged);
    return res.botChanged;
  }

  async testBotChannel(hostId: string, channelKey: string, botId?: string): Promise<BotChannelTestResult> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.testBotChannel(channelKey, botId));
    return res.botChannelTest ?? { ok: false, error: 'Missing test result' };
  }

  async startBotChannelPairing(hostId: string, channelKey: string, botId?: string): Promise<BotPairingCode> {
    const client = this.requireBotClient(hostId);
    const res = await client.call(client.wire.startBotChannelPairing(channelKey, botId));
    if (res.botPairingCode === undefined) throw new Error('Missing pairing code');
    const existing = this.botChannels.find((c: BotChannelView): boolean =>
      c.hostId === hostId && c.channelKey === channelKey);
    if (existing !== undefined && botId === undefined) {
      const updated: BotChannelView = {
        hostId: existing.hostId,
        channelKey: existing.channelKey,
        pluginId: existing.pluginId,
        pluginName: existing.pluginName,
        pluginTitle: existing.pluginTitle,
        pluginIcon: existing.pluginIcon,
        channelId: existing.channelId,
        title: existing.title,
        description: existing.description,
        shortLabel: existing.shortLabel,
        capabilities: existing.capabilities,
        howToAsk: existing.howToAsk,
        missingRequiredSettings: existing.missingRequiredSettings,
        config: existing.config,
        state: existing.state,
        detail: existing.detail,
        connectedAt: existing.connectedAt,
        pairingCode: res.botPairingCode,
        mode: existing.mode,
        connection: existing.connection,
        connections: existing.connections,
      };
      this.upsertBotChannel(updated);
    }
    return res.botPairingCode;
  }

  /** The Bot's own picture, or '' while there is none: it is still being read, or drawn here. */
  botAvatarUrl(hostId: string, botId: string): string {
    const bot = this.botById(hostId, botId);
    if (bot === undefined) return '';
    const file = botAvatarFile(bot.avatar);
    if (file.length === 0) return '';
    const exact = this.botAvatars[botAvatarKey(hostId, botId, file)];
    if (exact !== undefined) return exact;
    const revision = this.botAvatarRevision;
    void revision;
    return this.botAvatarCache.urlFor(hostId, bot);
  }

  /** One after another, so a list of Bots does not hold up what else the computer sends. */
  private async loadBotAvatars(hostId: string, botIds: string[]): Promise<void> {
    for (const botId of botIds) await this.loadBotAvatar(hostId, botId);
  }

  /** Reads the Bot's picture from its computer, once for each file. */
  async loadBotAvatar(hostId: string, botId: string, fetched?: string): Promise<void> {
    const bot = this.botById(hostId, botId);
    if (this.botAvatarImages !== null && fetched === undefined) {
      this.botAvatarImages.prefetch(hostId, botId, bot?.avatar.file ?? '', bot?.updatedAt ?? 0);
      return;
    }
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) return;
    await this.botAvatarCache.load(
      hostId,
      botId,
      (): BotView | undefined => this.botById(hostId, botId),
      async (): Promise<string | undefined> => {
        if (fetched !== undefined) return fetched;
        const answer = await client.call(client.wire.readBotAvatar(botId));
        return answer.botAvatarDataUrl ?? undefined;
      },
      async (svg: string): Promise<string> => {
        try {
          return await svgToPngDataUrl(svg);
        } catch (error) {
          console.warn('A Bot avatar could not be drawn:', (error as Error).message);
          return '';
        }
      },
    );
  }

  async listBotRoutines(hostId: string): Promise<BotRoutineSummary[]> {
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) return [];
    try {
      const res = await client.call(client.wire.listRoutines());
      return res.botRoutines ?? [];
    } catch {
      return [];
    }
  }

  async toggleBotRoutine(hostId: string, routineId: string, enabled: boolean): Promise<boolean> {
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) return false;
    try {
      await client.call(client.wire.updateRoutineEnabled(routineId, enabled));
      return true;
    } catch {
      return false;
    }
  }

  refreshPendingBotAsks(items: WaitingBotWorkItem[]): void {
    for (const item of items) {
      if (item.sessionId === undefined || item.fullSessionId === undefined) continue;
      const fullId = item.fullSessionId;
      const cached = this.threads[fullId];
      if (cached !== undefined) {
        const ask = extractPendingAsk(item.targetHostId, item.sessionId, cached);
        if (ask !== null) {
          this.setPendingBotAsk(fullId, ask);
        }
      }
      if (this.botAskPending.has(fullId)) continue;
      const client = this.clients.get(item.targetHostId);
      if (!client || !this.hostOnline(item.targetHostId)) continue;
      this.botAskPending.add(fullId);
      const rawSid = item.sessionId;
      const hostId = item.targetHostId;
      void client.call(client.wire.snapshotSession(rawSid)).then((res: LiveSessionUpdate): void => {
        if (res.thread !== undefined) {
          const ask = extractPendingAsk(hostId, rawSid, res.thread);
          if (ask !== null) this.setPendingBotAsk(fullId, ask);
          else this.clearPendingBotAsk(fullId);
        }
      }).catch((): void => {}).finally((): void => {
        this.botAskPending.delete(fullId);
      });
    }
  }

  private setPendingBotAsk(fullId: string, ask: PendingBotAsk): void {
    const existing = this.botPendingAsks[fullId];
    if (existing !== undefined && existing.kind === ask.kind && existing.requestId === ask.requestId &&
      existing.headline === ask.headline && existing.command === ask.command &&
      permissionFingerprint(existing.permission ?? existing.botWorkRequest?.permission) ===
        permissionFingerprint(ask.permission ?? ask.botWorkRequest?.permission) &&
      (ask.botTargetAccess?.unregisterProjectOnly !== true ||
        JSON.stringify(existing.botTargetAccess) === JSON.stringify(ask.botTargetAccess))) return;
    const next: Record<string, PendingBotAsk> = {};
    for (const k of Object.keys(this.botPendingAsks)) next[k] = this.botPendingAsks[k];
    next[fullId] = ask;
    this.botPendingAsks = next;
  }

  private clearPendingBotAsk(fullId: string): void {
    if (this.botPendingAsks[fullId] === undefined) return;
    const next: Record<string, PendingBotAsk> = {};
    for (const k of Object.keys(this.botPendingAsks)) {
      if (k !== fullId) next[k] = this.botPendingAsks[k];
    }
    this.botPendingAsks = next;
  }

  async answerPendingBotAsk(
    ask: PendingBotAsk,
    approve: boolean,
    overrideOptionId?: string,
    check?: AnswerCheck,
  ): Promise<void> {
    if (ask.kind === 'permission' || ask.kind === 'bot_work_request') {
      const optionId = overrideOptionId !== undefined && overrideOptionId.length > 0
        ? overrideOptionId
        : (approve ? ask.approveOptionId : ask.declineOptionId);
      if (optionId === undefined) throw new Error(this.fallbackError('request_failed'));
      let targetFullSessionId = ask.fullSessionId;
      if (ask.kind === 'bot_work_request' && ask.botWorkRequest !== undefined) {
        const wr = ask.botWorkRequest;
        const rawHost = wr.workHostId;
        const wHost = rawHost !== null && rawHost !== undefined && rawHost.length > 0 ? rawHost : ask.hostId;
        targetFullSessionId = `${wHost}/${wr.workSessionId}`;
      }
      const outcome = await this.resolvePermission(targetFullSessionId, ask.requestId, optionId, undefined, check);
      if (outcome.failure !== undefined) throw new Error(outcome.failure);
    } else if (ask.kind === 'bot_change') {
      await this.answerBotChange(
        ask.fullSessionId,
        ask.requestId,
        approve ? 'confirm' : 'decline',
        ask.botChange?.bot.keepSessions,
        undefined, undefined, check,
      );
    } else if (ask.kind === 'bot_target_access' && ask.botTargetAccess !== undefined) {
      const ta = ask.botTargetAccess;
      if (approve && ta.unregisterProjectOnly === true) throw new AnswerNotShown(ask.requestId);
      const registerOnly = ta.registerProjectOnly === true;
      const decision: BotTargetAccessDecision = approve
        ? (registerOnly ? 'allow_permanent' : 'allow_once')
        : 'decline';
      const paths: string[] | undefined = approve && ta.requestedProjectPath !== undefined
        ? [ta.requestedProjectPath]
        : undefined;
      const mode: BotHostProjectMode | undefined = approve
        ? (paths !== undefined ? 'selected_projects' : 'all_projects')
        : undefined;
      await this.answerBotTargetAccess(
        ask.fullSessionId,
        ask.requestId,
        decision,
        mode,
        paths,
        approve ? (ta.level ?? 'read') : undefined,
        approve && registerOnly ? true : undefined,
        undefined, check,
      );
    } else {
      throw new Error(this.fallbackError('request_failed'));
    }
    // A later question can replace the one whose answer just arrived.
    if (this.botPendingAsks[ask.fullSessionId] === ask) this.clearPendingBotAsk(ask.fullSessionId);
  }

  findRoutineSession(sessionId: string): SessionSummary | undefined {
    return this.routineSessions.get(sessionId) ?? this.findSession(sessionId);
  }

  private replaceRoutineSessions(hostId: string, sessions: SessionSummary[]): void {
    const next = new Map<string, SessionSummary>();
    this.routineSessions.forEach((session: SessionSummary, id: string): void => {
      if (session.hostId !== hostId) next.set(id, session);
    });
    for (const session of sessions) {
      const full = this.qualifySession(hostId, session);
      next.set(full.id, full);
    }
    this.routineSessions = next;
  }

  findSession(sessionId: string): SessionSummary | undefined {
    for (let i = 0; i < this.sessions.length; i++) {
      if (this.sessions[i].id === sessionId) {
        return this.sessions[i];
      }
    }
    for (let i = 0; i < this.subSessions.length; i++) {
      if (this.subSessions[i].id === sessionId) {
        return this.subSessions[i];
      }
    }
    for (let i = 0; i < this.botSessions.length; i++) {
      if (this.botSessions[i].id === sessionId) {
        return this.botSessions[i];
      }
    }
    for (let i = 0; i < this.taskSessions.length; i++) {
      if (this.taskSessions[i].id === sessionId) {
        return this.taskSessions[i];
      }
    }
    for (let i = 0; i < this.archivedSessions.length; i++) {
      if (this.archivedSessions[i].id === sessionId) {
        return this.archivedSessions[i];
      }
    }
    return undefined;
  }

  subSessionsOf(fullParentId: string): SessionSummary[] {
    return this.subSessionIndex().children(fullParentId);
  }

  directSubagentsOf(fullParentId: string): SessionSummary[] {
    return directSubagents(fullParentId, this.subSessions);
  }

  parentSummaryOf(fullSessionId: string): SessionSummary | undefined {
    const summary = this.findSession(fullSessionId);
    const parentId = summary?.parentId;
    if (parentId !== undefined && parentId.length > 0) {
      return this.findSession(parentId);
    }
    const threadParent = this.getThread(fullSessionId).parentId;
    if (threadParent !== undefined && threadParent.length > 0) {
      const slash = fullSessionId.indexOf('/');
      const qualified = threadParent.includes('/') || slash <= 0
        ? threadParent : fullSessionId.substring(0, slash) + '/' + threadParent;
      return this.findSession(qualified);
    }
    return undefined;
  }

  private qualifySession(hostId: string, s: SessionSummary): SessionSummary {
    const prefix = hostId + '/';
    const id = s.id.startsWith(prefix) ? s.id : prefix + s.id;
    const parentId = s.parentId !== undefined && s.parentId.length > 0
      ? (s.parentId.startsWith(prefix) ? s.parentId : prefix + s.parentId)
      : undefined;
    return withSessionChanges(s, { id, parentId });
  }

  getThread(sessionId: string): SessionThread {
    const existing = this.threads[sessionId];
    if (existing !== undefined) {
      return existing;
    }
    return {
      sessionId,
      entries: [],
      queuedMessages: [],
    };
  }

  private installThread(id: string, thread: SessionThread): void {
    this.threads = withThread(this.threads, id, withSessionChanges(thread, { sessionId: id }));
    this.pruneDismissedExtensionChanges(id, thread.entries);
    if (id === this.activeSessionId) this.syncActiveThread(id);
    if (thread.computer !== undefined) {
      const nextComputer = thread.computer;
      this.sessionComputerListeners.forEach((listener: (sid: string, state: SessionComputerUseState | null) => void): void => {
        try { listener(id, nextComputer); } catch { /* Listener failure cannot interrupt thread updates. */ }
      });
    }
  }

  private conversationContextFor(id: string, thread: SessionThread): ConversationBuildContext {
    const summary = this.findSession(id);
    const origin = thread.origin ?? summary?.origin;
    const bot: BotSessionRef | undefined = thread.bot ?? summary?.bot;
    return {
      origin,
      bot,
      hasOlder: thread.older !== undefined,
      assistantChat: bot?.role === 'main' && bot.botId === this.personalBotIdForHost(id.substring(0, id.indexOf('/'))),
    };
  }

  private conversationContextKey(ctx: ConversationBuildContext): string {
    const b = ctx.bot;
    return `${ctx.origin ?? ''}|${ctx.hasOlder === true ? '1' : '0'}|${ctx.assistantChat === true ? '1' : '0'}|${b?.botId ?? ''}|${b?.botName ?? ''}|${b?.botHandle ?? ''}|${b?.sourceKind ?? ''}`;
  }

  private syncActiveThread(id: string): void {
    const thread = this.getThread(id);
    const runState = resolveTurnRunState(thread.status, thread.waitingBackground);
    const ctx = this.conversationContextFor(id, thread);
    const ctxKey = this.conversationContextKey(ctx);
    if (this.activeThread.entries !== thread.entries ||
      this.activeThread.sessionId !== id ||
      this.activeRunState !== runState ||
      this.activeConversationContextKey !== ctxKey) {
      this.activeRunState = runState;
      this.activeConversationContextKey = ctxKey;
      this.toolTimes.update(id, thread.entries, Date.now());
      this.conversation = this.conversationBuilder.build(thread.entries, runState, ctx);
      if (threadHasGrantedSshLease(thread.entries)) {
        const slash = id.indexOf('/');
        if (slash > 0) this.ensureSshLeasesLoaded(id.substring(0, slash));
      }
    }
    const optimistic = this.optimisticQueueBySession.get(id) ?? null;
    const queuedMessages = resolveDisplayedQueue(thread.queuedMessages, optimistic);
    const overrides = this.configOverrides.get(id);
    if (overrides === undefined) {
      this.activeThread = queuedMessages === thread.queuedMessages
        ? thread
        : withSessionChanges(thread, { queuedMessages });
      return;
    }
    const config = (thread.config ?? []).map((item: SessionConfig): SessionConfig => {
      const override = overrides.get(item.id);
      if (override === undefined) return item;
      if ((override.value === item.value && item.pending === undefined) || matchesPendingConfig(item, override.value)) {
        overrides.delete(item.id);
        return item;
      }
      return applyOptimisticConfigPick(item, override.value);
    });
    this.activeThread = queuedMessages === thread.queuedMessages
      ? withSessionChanges(thread, { config })
      : withSessionChanges(thread, { config, queuedMessages });
  }

  private syncSelection(): void {
    const id = this.activeSessionId;
    this.activeSummary = id === null ? undefined : this.findSession(id);
    const hostId = this.activeSummary?.hostId ??
      (id !== null && id.indexOf('/') > 0 ? id.substring(0, id.indexOf('/')) : undefined);
    this.activeHost = hostId === undefined ? undefined : this.hosts.find((host: HostSummary): boolean => host.id === hostId);
    if (id !== null && this.activeThread.sessionId === id && this.activeThread.entries.length > 0) {
      const ctxKey = this.conversationContextKey(this.conversationContextFor(id, this.activeThread));
      if (ctxKey !== this.activeConversationContextKey) {
        this.syncActiveThread(id);
      }
    }
  }

  private target(sessionId: string): LiveSessionTarget | undefined {
    const session = this.findSession(sessionId);
    if (session !== undefined) {
      const client = this.clients.get(session.hostId);
      return client === undefined ? undefined : {
        client, id: sessionId.substring(session.hostId.length + 1), generation: this.hostConnectionGeneration(session.hostId),
      };
    }
    const slash = sessionId.indexOf('/');
    if (slash > 0) {
      const hostId = sessionId.substring(0, slash);
      const client = this.clients.get(hostId);
      if (client !== undefined) {
        return { client, id: sessionId.substring(slash + 1), generation: this.hostConnectionGeneration(hostId) };
      }
    }
    return undefined;
  }

  private sameSessionConnection(sessionId: string, before: LiveSessionTarget): boolean {
    const current = this.target(sessionId);
    return current !== undefined && current.client === before.client && current.generation === before.generation;
  }

  private clearIssue(id: string): void {
    this.sessionIssues.delete(id);
    if (id === this.activeSessionId) this.sessionIssue = '';
    this.noteUnsure(id, this.loadDraft(id));
  }

  /** Says that the message in the box may have arrived, for as long as that is not known. */
  private noteUnsure(id: string, draft: SessionDraft): void {
    const unsure = draft.pending?.unsure === true;
    const said = this.sessionIssues.get(id);
    if (unsure && said === undefined) this.issue(id, 'unsure');
    else if (!unsure && said === 'unsure') this.clearIssue(id);
  }

  private issue(id: string, code: string): void {
    this.sessionIssues.set(id, code);
    if (id === this.activeSessionId) this.sessionIssue = code;
  }

  /** Clears the generic session action error when the active request surface already displays it. */
  clearActionIssue(sessionId: string): void {
    if (this.sessionIssues.get(sessionId) === 'action') {
      this.clearIssue(sessionId);
    }
  }

  private failureOutcomeFor(error: Object | null | undefined): AnswerOutcome {
    const code = (error as HostCallError)?.code;
    const msg = (error as Error)?.message;
    const raw = (msg !== undefined && msg.length > 0)
      ? msg
      : (code !== undefined && code.length > 0 ? code : 'Request failed');
    if (code !== undefined && code.length > 0) {
      return { failure: raw, failureCode: code };
    }
    return { failure: raw };
  }

  private async call(sessionId: string, target: LiveSessionTarget, request: LiveSessionRequest,
    current?: () => boolean): Promise<boolean> {
    if (current && !current()) return false;
    this.clearIssue(sessionId);
    try {
      await target.client.call(request, undefined, current, current ? 'noReplay' : undefined);
      return !current || current();
    } catch {
      if (!current || current()) this.issue(sessionId, 'action');
      return false;
    }
  }

  /** An answer came too late: says so, and reads what waits now. */
  private requestWasGone(sessionId: string): void {
    this.requestsMayDiffer(sessionId);
    this.showToast(this.requestsGoneText());
  }

  /** What to say when `count` requests answered here were gone by then. */
  requestsGoneText(count: number = 1): string {
    const strings = requestStrings(this.relayLanguage() === 'zh-cn' ? 'zh-CN' : 'en');
    return count === 1 ? strings.requestGone : strings.requestsGone.replace('{n}', String(count));
  }

  /** Sends an answer whose card shows by itself why it failed. */
  private async sendSessionAnswer(sessionId: string, target: LiveSessionTarget, request: LiveSessionRequest): Promise<void> {
    try {
      await target.client.call(request);
    } catch (error) {
      if ((error as HostCallError)?.code === 'not_found') this.requestsMayDiffer(sessionId);
      throw error as Error;
    }
  }

  // A card can be dismissed while its answer waits for the connection or a system prompt.
  private cardCurrent(check: AnswerCheck | undefined, id: string): HostSendCheck | undefined {
    if (!IOS_PARITY_UI || !check) return undefined;
    return (): boolean => {
      try {
        check(id);
        return true;
      } catch {
        return false;
      }
    };
  }

  private async callSessionRequestOutcome(sessionId: string, target: LiveSessionTarget, request: LiveSessionRequest,
    answers: boolean = true, current?: HostSendCheck): Promise<AnswerOutcome> {
    this.clearIssue(sessionId);
    try {
      await target.client.call(request, undefined, current, current ? 'noReplay' : undefined);
      return {};
    } catch (error) {
      const code = (error as HostCallError)?.code;
      if (code === 'not_found') {
        if (answers) this.requestWasGone(sessionId);
        return { gone: true };
      }
      this.issue(sessionId, 'action');
      return this.failureOutcomeFor(error as Error);
    }
  }

  /** `answers` is false for a call that takes back what was allowed: that is no request that waits. */
  private async callSessionRequest(sessionId: string, target: LiveSessionTarget, request: LiveSessionRequest,
    answers: boolean = true): Promise<boolean> {
    const outcome = await this.callSessionRequestOutcome(sessionId, target, request, answers);
    if (outcome.failure !== undefined) throw new Error(outcome.failure);
    return true;
  }

  isBotWorkDirectRestricted(fullSessionId: string): boolean {
    return this.botWorkRestrictedSessions[fullSessionId] === true;
  }

  private markBotWorkDirectRestricted(fullSessionId: string): void {
    if (this.botWorkRestrictedSessions[fullSessionId] === true) return;
    const next: Record<string, boolean> = {};
    const keys = Object.keys(this.botWorkRestrictedSessions);
    for (let i = 0; i < keys.length; i++) {
      next[keys[i]] = this.botWorkRestrictedSessions[keys[i]];
    }
    next[fullSessionId] = true;
    this.botWorkRestrictedSessions = next;
  }

  private clearBotWorkDirectRestricted(fullSessionId: string): void {
    if (this.botWorkRestrictedSessions[fullSessionId] !== true) return;
    const next: Record<string, boolean> = {};
    const keys = Object.keys(this.botWorkRestrictedSessions);
    for (let i = 0; i < keys.length; i++) {
      if (keys[i] !== fullSessionId) next[keys[i]] = this.botWorkRestrictedSessions[keys[i]];
    }
    this.botWorkRestrictedSessions = next;
  }

  botWorkApprovalRouteFor(fullSessionId: string, requestKind: OpenRequestKind,
    requestId?: string, localOnly?: boolean): BotWorkApprovalRoute | undefined {
    const slash = fullSessionId.indexOf('/');
    if (slash <= 0) return undefined;
    const workHostId = fullSessionId.substring(0, slash);
    const workSessionId = fullSessionId.substring(slash + 1);
    const summary = this.findSession(fullSessionId);
    const thread = this.getThread(fullSessionId);
    const isBotWork = summary?.origin === 'bot_work' || thread.origin === 'bot_work' || summary?.bot?.role === 'work';
    const botRef = summary?.bot;
    const botHomeHostId = this.resolveBotHomeHost(workHostId, botRef);
    const homePaired = this.hasPairedHost(botHomeHostId);
    const botId = botRef?.botId ?? '';
    const hostRequests = homePaired && botId.length > 0 ? this.requestsForBot(botHomeHostId, botId) : [];
    const workReq = findBotWorkRequest(hostRequests, workSessionId, botRef?.requestId, workHostId);
    const bot = workReq === undefined ? undefined : this.botById(botHomeHostId, botId);
    const botMainSessionId = bot === undefined ? undefined : (defaultBotChat(bot)?.sessionId ?? bot.mainSessionId);
    const routeInput: BotWorkApprovalRouteInput = {
      isBotWorkSession: isBotWork,
      requestKind,
      workHostId,
      workSessionId,
      workRequest: workReq,
      botHomeHostId,
      botHomeHostPaired: homePaired,
      botHomeHostOnline: homePaired && this.hostOnline(botHomeHostId),
      botMainSessionId,
      directRestrictedByHost: this.isBotWorkDirectRestricted(fullSessionId),
    };
    const route = resolveBotWorkApprovalRoute(routeInput);
    // The session can arrive before bots.list after a reconnect. Never infer a chat or
    // ignore a conflicting job, even when findBotWorkRequest rejected an ambiguous match.
    if (requestId && botRef?.role === 'work' && botId && summary && summary.hostId === workHostId &&
      workHostId === botHomeHostId && routeInput.botHomeHostOnline && !routeInput.directRestrictedByHost) {
      const unlisted = !workReq && !this.hasCurrentBotList(workHostId) &&
        !this.botRequests.some((job: BotRequest): boolean => job.hostId === workHostId &&
          (job.id === botRef.requestId || (job.sessionId === workSessionId && (job.targetHostId ?? job.hostId) === workHostId)));
      // A live work card can also arrive before the matching job changes to waiting_user.
      const starting = workReq?.status === 'running' || workReq?.status === 'queued';
      if (unlisted || starting || (localOnly && workReq && route.kind === 'direct')) {
        const rows = this.approvalRows(fullSessionId, (entry: ThreadEntry): boolean =>
          (entry.permission?.requestId ?? entry.question?.requestId) === requestId, summary);
        if (rows.length !== 1) return route;
        const entry = rows[0];
        const session = entry.permission?.sessionId ?? entry.question?.sessionId;
        const card = openRequestFromEntry(entry);
        if (card && (!session || session === workSessionId) &&
          (requestKind === 'permission' ? entry.permission !== undefined : card.kind === requestKind)) {
          const key = JSON.stringify([workHostId, botId, botRef.requestId, entry.id, requestId,
            permissionFingerprint(entry.permission), entry.question]);
          return { kind: 'direct', targetHostId: workHostId, targetSessionId: workSessionId, workKey: key, localOnly: true };
        }
      }
    }
    return route;
  }

  private approvalRecipient(sessionId: string): (resume?: boolean) => boolean {
    const hostId = sessionId.split('/')[0];
    const target = this.target(sessionId);
    if (!target || !this.hostOnline(hostId)) return (): boolean => false;
    const allowed = this.botWriteGuard(hostId);
    const recipient = this.hostWriteOwner(hostId, false, true);
    const pairing = this.hostPairingKey(hostId);
    const epoch = this.approvalEpoch;
    const locks = securityLock.lockCount;
    return (resume?: boolean): boolean => {
      if (!resume) return allowed() && this.sameSessionConnection(sessionId, target);
      return recipient() && this.hostPairingKey(hostId) === pairing && this.approvalEpoch === epoch &&
        this.foreground && !this.isAppLocked() && securityLock.lockCount === locks;
    };
  }

  private approvalRows(sessionId: string, matches: (entry: ThreadEntry) => boolean, summary?: SessionSummary): ThreadEntry[] {
    const rows = this.approvalThread(sessionId).entries.filter(matches);
    if (rows.length > 0) return rows;
    // A chat does not have to be open for its waiting cards to have arrived.
    const state = this.pendingAsksBySession[sessionId];
    if (state && !state.loading && !state.failure && !state.answeredHere) {
      if (summary && (!isSessionPending(summary) || state.resolutionScope !== this.overviewResolutionScope(summary.hostId) ||
        state.readKey !== pendingAskReadKey(summary, this.requestRounds.of(sessionId)))) return rows;
      for (const request of state.requests) {
        if (request.entry && matches(request.entry)) rows.push(request.entry);
      }
    }
    return rows;
  }

  private approvalRequestId(sessionId: string, requestId: string, recipient: string | undefined,
    route?: BotWorkApprovalRoute): string | undefined {
    if (!recipient) return undefined;
    // A local chat shares the work session's id for the request. A remote chat assigns its own.
    if (sessionId.split('/')[0] === recipient.split('/')[0]) return requestId;
    const entryId = route?.escalatedEntryId;
    if (!entryId || !route?.workKey || !requestId) return undefined;
    const work = this.approvalRows(sessionId, entry =>
      (entry.permission?.requestId ?? entry.question?.requestId) === requestId);
    if (work.length !== 1) return undefined;
    const rows = this.approvalRows(recipient, entry => entry.id === entryId);
    if (rows.length > 1) return undefined;
    const card = rows.length === 1 ? rows[0].botWorkRequest : this.botPendingAsks[recipient]?.botWorkRequest;
    return card && botWorkChatRequestId(sessionId, work[0], entryId, card);
  }

  private answerInBotChat(sessionId: string): PermissionResolveResult {
    this.markBotWorkDirectRestricted(sessionId);
    return { status: 'failed', failureCode: 'restricted',
      error: botV2Strings(this.effectiveAppLanguage()).botWorkRestrictedBanner };
  }

  // One prompt can cover both attempts only while the original recipients and request still match.
  private approvalRouteGuard(sessionId: string, kind: OpenRequestKind, requestId: string, pending: () => boolean):
    PermissionGuard {
    const route = this.botWorkApprovalRouteFor(sessionId, kind, requestId);
    if (route?.kind === 'fallback_banner') this.markBotWorkDirectRestricted(sessionId);
    const shown = botWorkApprovalRecipients(sessionId, route);
    const primaryId = this.approvalRequestId(sessionId, requestId, shown.primary, route);
    const fallbackId = this.approvalRequestId(sessionId, requestId, shown.fallback, route);
    const epoch = this.accountConnectionEpoch;
    const source = this.approvalRecipient(sessionId);
    const primary = shown.primary === sessionId ? source : this.approvalRecipient(shown.primary);
    const alternate = shown.fallback === undefined ? undefined : this.approvalRecipient(shown.fallback);
    return (fallback: boolean, resending?: boolean): boolean => {
      const now = this.botWorkApprovalRouteFor(sessionId, kind, requestId, route?.localOnly);
      if (epoch !== this.accountConnectionEpoch || now?.kind === 'fallback_banner' ||
        route?.kind === 'fallback_banner' || now?.workKey !== route?.workKey) return false;
      const current = botWorkApprovalRecipients(sessionId, now);
      // Only the connection that received an unread Bot permission can advance.
      // The work session and, on fallback, the first attempt stay bound to the original connection.
      const recipient = fallback ? shown.fallback : shown.primary;
      if (this.approvalRequestId(sessionId, requestId, recipient, now) !== (fallback ? fallbackId : primaryId)) return false;
      if (resending && (kind !== 'permission' || !route?.workKey || !recipient || recipient === sessionId)) return false;
      return source() && primary(!fallback && resending) && current.primary === shown.primary &&
        (!fallback || (current.fallback === shown.fallback && alternate !== undefined && alternate(resending))) && pending();
    };
  }

  private async callSessionApprovalWithBotWorkFallback(
    sessionId: string,
    requestKind: OpenRequestKind,
    buildRequest: (wire: LiveSessions, rawSessionId: string, recipientId: string) => LiveSessionRequest,
    requestId: string,
    check?: AnswerCheck,
    /** Told why the answer was not taken, also when the request waits no longer. */
    refused?: (error: Error) => void,
    verified?: PermissionGuard,
    batchCurrent?: () => boolean,
    batchActive?: () => boolean,
    commandGuard?: PermissionGuard,
    link?: LinkAttempt,
  ): Promise<PermissionResolveResult> {
    const route = this.botWorkApprovalRouteFor(sessionId, requestKind, requestId);
    if (route?.kind === 'fallback_banner') {
      this.markBotWorkDirectRestricted(sessionId);
      return { status: 'failed', failureCode: 'restricted', error: this.fallbackError('request_failed') };
    }
    const recipients = botWorkApprovalRecipients(sessionId, route);
    const alternate = recipients.fallback === undefined ? undefined : this.target(recipients.fallback);
    const primaryFullId = recipients.primary;
    if (batchCurrent && (primaryFullId !== sessionId || !batchCurrent())) throw new AnswerNotShown(requestId);
    const primaryId = this.approvalRequestId(sessionId, requestId, primaryFullId, route);
    if (!primaryId) return this.answerInBotChat(sessionId);
    const fallbackId = this.approvalRequestId(sessionId, requestId, recipients.fallback, route);
    const primaryTarget = this.target(primaryFullId);
    const slash = primaryFullId.indexOf('/');
    const primaryHostId = slash > 0 ? primaryFullId.substring(0, slash) : '';
    if (batchCurrent && primaryTarget?.client !== this.clients.get(primaryHostId)) throw new AnswerNotShown(requestId);
    if (primaryTarget === undefined || (primaryHostId.length > 0 && !this.hostOnline(primaryHostId))) {
      return { status: 'failed', failureCode: 'offline', error: this.fallbackError('computer_offline') };
    }
    if (requestKind === 'mcp_ask' && (recipients.fallback !== undefined || primaryFullId !== sessionId) &&
      this.requiresApprovalVerification()) {
      const copy = yuyuSecurityText(this.effectiveAppLanguage());
      const before = JSON.stringify(this.permissionForAnswer(sessionId, requestId));
      verified = this.approvalRouteGuard(sessionId, requestKind, requestId,
        (): boolean => JSON.stringify(this.permissionForAnswer(sessionId, requestId)) === before);
      if (!verified(false) || await securityLock.verifySensitiveAction(copy.promptAllow) !== 'success' || !verified(false)) {
        return { status: 'failed', verificationFailed: true, error: copy.verificationRequired };
      }
    }
    const reviewGuard = verified ?? commandGuard;
    const card = this.cardCurrent(check, requestId);
    // A queued answer or a restricted retry can outlive the selected job, even without a prompt.
    const maySend = (fallback: boolean, resending?: boolean): boolean => {
      // Verification checks the original job and connections too, including an unread recipient's resume.
      if ((link && (!link.active || resending)) || (card && !card())) return false;
      const target = fallback ? recipients.fallback : primaryFullId;
      if (this.approvalRequestId(sessionId, requestId, target, route) !== (fallback ? fallbackId : primaryId)) return false;
      if (reviewGuard !== undefined) return reviewGuard(fallback, resending);
      const currentRoute = this.botWorkApprovalRouteFor(sessionId, requestKind, requestId, route?.localOnly);
      if (currentRoute?.kind === 'fallback_banner' || currentRoute?.workKey !== route?.workKey) return false;
      const current = botWorkApprovalRecipients(sessionId, currentRoute);
      if (current.primary !== primaryFullId || !this.sameSessionConnection(primaryFullId, primaryTarget)) return false;
      return !fallback || (alternate !== undefined && recipients.fallback !== undefined &&
        recipients.fallback === current.fallback && this.sameSessionConnection(recipients.fallback, alternate));
    };
    const resumeBot = !link && requestKind === 'permission' && !!route?.workKey && !!verified && !batchCurrent;
    this.clearIssue(sessionId);
    try {
      if (link) {
        link.recipient = primaryFullId;
        link.requestId = primaryId;
        if (primaryFullId !== sessionId) link.sameRecipient = this.linkRecipient(primaryFullId, primaryId, link.url);
      }
      const guard = (resending?: boolean): boolean =>
        (!batchCurrent || (!resending && batchCurrent())) && maySend(false, resending);
      await sendAnswer(requestId, check, (): Promise<LiveSessionUpdate> =>
        primaryTarget.client.call(buildRequest(primaryTarget.client.wire, primaryTarget.id, primaryId), undefined,
          guard, resumeBot && primaryFullId !== sessionId ? 'resumeBotAnswer' :
            link || reviewGuard || batchCurrent || route?.localOnly ? 'noReplay' : undefined,
          undefined, verified ? VERIFIED_PERMISSION : undefined));
      // A summary clearing the last permission can arrive before its successful receipt.
      if (!batchActive || batchActive()) this.clearBotWorkDirectRestricted(sessionId);
      return { status: 'answered' };
    } catch (error) {
      if (error instanceof AnswerNotShown) throw error as Error;
      if (requestKind === 'permission' && !batchCurrent && (error instanceof HostRequestNotStarted ||
        (reviewGuard && isUnsentHostRequest(error as Error)))) {
        return { status: 'failed', notStarted: true, error: (error as Error).message };
      }
      if (requestKind === 'mcp_ask' && error instanceof HostRequestNotStarted) {
        return { status: 'failed', verificationFailed: true, error: error.message };
      }
      if (batchActive && !batchActive()) return { status: 'failed' };
      if (batchCurrent && !(error instanceof HostCallError)) {
        if (error instanceof HostRequestNotStarted || isUnsentHostRequest(error as Error)) throw new AnswerNotShown(requestId);
        return { status: 'failed' };
      }
      const code = (error as HostCallError)?.code;
      if (code === 'not_found') {
        refused?.(error as Error);
        if (primaryHostId !== sessionId.split('/')[0]) return this.answerInBotChat(sessionId);
        return { status: 'already_answered' };
      }
      if (!batchCurrent && shouldFallbackFromBotWorkDirectError(code)) {
        const fallbackFullId = recipients.fallback;
        if (fallbackFullId !== undefined && route?.fallbackHostId !== undefined) {
          if (!fallbackId) return this.answerInBotChat(sessionId);
          if (!maySend(true)) {
            return { status: 'failed', verificationFailed: true,
              error: yuyuSecurityText(this.effectiveAppLanguage()).verificationRequired };
          }
          const fallbackTarget = this.target(fallbackFullId);
          if (fallbackTarget !== undefined && this.hostOnline(route.fallbackHostId)) {
            try {
              if (link) {
                link.recipient = fallbackFullId;
                link.requestId = fallbackId;
                link.sameRecipient = this.linkRecipient(fallbackFullId, fallbackId, link.url);
              }
              await sendAnswer(requestId, check, (): Promise<LiveSessionUpdate> =>
                fallbackTarget.client.call(buildRequest(fallbackTarget.client.wire, fallbackTarget.id, fallbackId), undefined,
                  (resending?: boolean): boolean => maySend(true, resending),
                  resumeBot && fallbackFullId !== sessionId ? 'resumeBotAnswer' : link || reviewGuard ? 'noReplay' : undefined,
                  undefined, verified ? VERIFIED_PERMISSION : undefined));
              return { status: 'answered' };
            } catch (fallbackErr) {
              if (fallbackErr instanceof AnswerNotShown) throw fallbackErr as Error;
              if (requestKind === 'permission' && (fallbackErr instanceof HostRequestNotStarted ||
                (reviewGuard && isUnsentHostRequest(fallbackErr as Error)))) {
                return { status: 'failed', notStarted: true, error: (fallbackErr as Error).message };
              }
              const fbCode = (fallbackErr as HostCallError)?.code;
              if (fbCode === 'not_found') {
                refused?.(fallbackErr as Error);
                if (route.fallbackHostId !== sessionId.split('/')[0]) return this.answerInBotChat(sessionId);
                return { status: 'already_answered' };
              }
              if (shouldFallbackFromBotWorkDirectError(fbCode)) {
                this.markBotWorkDirectRestricted(sessionId);
              }
              refused?.(fallbackErr as Error);
              this.issue(sessionId, 'action');
              const fbMsg = (fallbackErr as Error)?.message;
              return {
                status: 'failed', failureCode: fbCode,
                error: fbMsg !== undefined && fbMsg.length > 0 ? fbMsg : this.fallbackError('request_failed'),
              };
            }
          }
        }
        this.markBotWorkDirectRestricted(sessionId);
      }
      refused?.(error as Error);
      this.issue(sessionId, 'action');
      const msg = (error as Error)?.message;
      return {
        status: 'failed', failureCode: code,
        error: msg !== undefined && msg.length > 0 ? msg : this.fallbackError('request_failed'),
      };
    }
  }

  private permissionForAnswer(sessionId: string, requestId: string): PermissionRequest | undefined {
    const entries = this.approvalThread(sessionId).entries;
    for (let i = entries.length - 1; i >= 0; i--) {
      const permission = entries[i].permission ?? entries[i].botWorkRequest?.permission;
      if (permission?.requestId === requestId) return permission;
    }
    for (const request of this.pendingAsksBySession[sessionId]?.requests ?? []) {
      const permission = request.asks?.entry?.permission ?? request.entry?.permission;
      if (permission?.requestId === requestId) return permission;
    }
    for (const ask of Object.values(this.botPendingAsks)) {
      if (ask.requestId !== requestId) continue;
      const work = ask.botWorkRequest;
      const target = work === undefined ? ask.fullSessionId : `${work.workHostId || ask.hostId}/${work.workSessionId}`;
      if (target === sessionId) return ask.permission;
    }
    return undefined;
  }

  private permissionGuard(sessionId: string, requestId: string, optionId: string,
    permission: PermissionRequest | undefined): PermissionGuard {
    const before = permissionToVerify(permission, optionId);
    return this.approvalRouteGuard(sessionId, 'permission', requestId, (): boolean =>
      before !== undefined && permissionToVerify(this.permissionForAnswer(sessionId, requestId), optionId) === before);
  }

  // Bind one prompt to the original one-time choices, including their recipients before verification.
  async verifyPermissionBatch(targets: BatchPermissionTarget[]): Promise<VerifiedPermissionBatch> {
    const guards = new Map<string, PermissionGuard>();
    const key = (target: BatchPermissionTarget): string =>
      JSON.stringify([target.id, target.sessionId, target.requestId, target.optionId]);
    for (const target of targets) {
      const permission = this.permissionForAnswer(target.sessionId, target.requestId);
      const options = permission?.options.filter(option => option.optionId === target.optionId);
      if (!options || options.length !== 1 || options[0].kind !== 'allow_once' || options[0].takesNote ||
        target.optionId === KETTU_ALLOW_SESSION_OPTION_ID || target.optionId === KETTU_ALLOW_BOT_MCP_OPTION_ID) continue;
      const guard = this.permissionGuard(target.sessionId, target.requestId, target.optionId, permission);
      if (guard(false)) guards.set(key(target), guard);
    }
    if (!guards.size) throw new AnswerNotShown('');
    const copy = yuyuSecurityText(this.effectiveAppLanguage());
    if (await securityLock.verifySensitiveAction(copy.promptAllow) !== 'success') {
      throw new HostRequestNotStarted(copy.verificationRequired);
    }
    return async (target: BatchPermissionTarget, current: () => boolean, active: () => boolean): Promise<PermissionResolveResult> => {
      const id = key(target);
      const guard = guards.get(id);
      guards.delete(id);
      if (!guard || !guard(false) || !active() || !current()) throw new AnswerNotShown(target.requestId);
      return this.sendPermissionChoice(target.sessionId, target.requestId, target.optionId,
        undefined, undefined, current, active, guard);
    };
  }

  private async sendPermissionChoice(
    sessionId: string, requestId: string, optionId: string, note?: string, check?: AnswerCheck,
    batchCurrent?: () => boolean,
    batchActive?: () => boolean,
    verified?: PermissionGuard,
    link?: LinkAttempt,
  ): Promise<PermissionResolveResult> {
    if (this.isAppLocked()) {
      return { status: 'failed', error: yuyuSecurityText(this.effectiveAppLanguage()).unlockFirst, verificationFailed: true };
    }
    const sessionAllow = optionId === KETTU_ALLOW_SESSION_OPTION_ID;
    const verifyFull = sessionAllow && securityLock.snapshot().confirmFullAccess;
    const verify = verifyFull || (!verified && this.requiresApprovalVerification());
    const permission = this.permissionForAnswer(sessionId, requestId);
    // A read or search can gain commandInput while its answer is waiting for the first write.
    const mayRunCommand = permission?.commandInput !== undefined || permission?.toolKind === 'execute' ||
      permission?.toolKind === 'read' || permission?.toolKind === 'search';
    let commandGuard: PermissionGuard | undefined = undefined;
    if (verify || (!verified && mayRunCommand)) {
      const kind = permission?.options.find((option) => option.optionId === optionId)?.kind;
      const refusal = kind === 'reject_once' || kind === 'reject_always' || kind === 'deny' ||
        kind === 'reject' || kind === 'cancelled';
      if (sessionAllow || !refusal) {
        const language = this.effectiveAppLanguage();
        const copy = yuyuSecurityText(language);
        const current = this.permissionGuard(sessionId, requestId, optionId, permission);
        if (verify) {
          const prompt = verifyFull ? fullAccessVerifyPrompt(language) : copy.promptAllow;
          if (!current(false) || await securityLock.verifySensitiveAction(prompt) !== 'success') {
            return { status: 'failed', error: copy.verificationRequired, verificationFailed: true };
          }
          if (batchCurrent) {
            const error = await this.waitForPendingAsks(sessionId);
            if (error) return { status: 'failed', error };
          }
        }
        if (!current(false)) {
          return { status: 'failed', error: copy.verificationRequired, verificationFailed: true };
        }
        if (verify) {
          verified = current;
        } else {
          commandGuard = (fallback: boolean, resending?: boolean): boolean =>
            !this.requiresApprovalVerification() && (!sessionAllow || !securityLock.snapshot().confirmFullAccess) &&
            current(fallback, resending);
        }
      }
    }
    return this.callSessionApprovalWithBotWorkFallback(
      sessionId,
      'permission',
      (wire: LiveSessions, rawSid: string, id: string): LiveSessionRequest => wire.respond(rawSid, id, optionId, note),
      requestId,
      check,
      undefined,
      verified,
      batchCurrent,
      batchActive,
      commandGuard,
      link,
    );
  }

  // A batch owns the precise open request id. Do not remove the session's first pending request here.
  async resolveBatchPermission(
    sessionId: string, requestId: string, optionId: string, current: () => boolean, active?: () => boolean,
  ): Promise<PermissionResolveResult> {
    if (!current()) throw new AnswerNotShown(requestId);
    return this.sendPermissionChoice(sessionId, requestId, optionId, undefined, undefined, current, active);
  }

  private approvalOutcome(sessionId: string, result: PermissionResolveResult): AnswerOutcome {
    if (result.status === 'answered') return {};
    if (result.status === 'already_answered') {
      this.requestWasGone(sessionId);
      return { gone: true };
    }
    return { failure: result.error || this.fallbackError('request_failed'), failureCode: result.failureCode };
  }

  // The next tap after an uncertain answer is a read, including when a Bot chat took the request.
  private async recheckLink(attempt: LinkAttempt, current: () => boolean): Promise<AnswerOutcome> {
    const target = this.target(attempt.recipient);
    if (!target) throw new Error('offline');
    const response = await target.client.call(target.client.wire.sessionRequests(target.id), undefined, current, 'noReplay');
    if (!current() || !response.sessionRequests) throw new Error('Request unavailable');
    const pending = response.sessionRequests.entries.some(entry => {
      const permission = entry.permission ?? entry.botWorkRequest?.step?.permission ?? entry.botWorkRequest?.permission;
      return permission?.requestId === attempt.requestId && permission.elicitation?.url === attempt.url;
    });
    if (!pending || attempt.received) return { gone: true };
    return { failure: this.effectiveAppLanguage() === 'zh-CN' ?
      '电脑仍在等待，请重新确认。' : 'The computer is still waiting. Review the request again.' };
  }

  // Paging by hand leaves a request. A host update advancing the pager does not.
  cancelLinkOpening(sessionId: string, requestId: string): void {
    const attempt = this.linkAnswers.get(sessionId + '/' + requestId);
    if (attempt) attempt.cancelled = true;
  }

  // A settled tool loses its request id. Remember the row to check its recorded URL
  // if it survives. A Bot chat carries that URL on the step inside the work card.
  private linkRecipient(sessionId: string, requestId: string, url: string): () => boolean {
    const current = this.approvalRecipient(sessionId);
    const permission = (entry: ThreadEntry): PermissionRequest | undefined =>
      entry.permission ?? entry.botWorkRequest?.step?.permission;
    const original = this.approvalRows(sessionId, entry => permission(entry)?.requestId === requestId)[0]?.id;
    const matches = (entry: ThreadEntry): boolean => {
      const live = permission(entry);
      if (live?.requestId === requestId && live.resolvedOptionId === undefined) return live.elicitation?.url === url;
      const asked = live?.askedElicitation?.url;
      return entry.id !== original || !asked || asked === url;
    };
    return (): boolean => {
      if (!current() || !this.approvalThread(sessionId).entries.every(matches)) return false;
      for (const request of this.pendingAsksBySession[sessionId]?.requests ?? []) {
        const entry = request.asks?.entry ?? request.entry;
        if (entry && !matches(entry)) return false;
      }
      const step = this.botPendingAsks[sessionId]?.botWorkRequest?.step;
      return !step || matches(step);
    };
  }

  async resolveLink(sessionId: string, requestId: string, optionId: string, url: string,
    check: AnswerCheck, opening?: LinkOpening): Promise<AnswerOutcome> {
    const hostId = sessionId.split('/')[0];
    const key = sessionId + '/' + requestId;
    const previous = this.linkAnswers.get(key);
    if (previous && previous.url !== url) {
      this.linkAnswers.delete(key);
      throw new AnswerNotShown('');
    }
    if (previous?.active || previous?.checking || !url) throw new AnswerNotShown('');
    const owner = this.botWriteGuard(hostId);
    const original = opening && !previous ? this.linkRecipient(sessionId, requestId, url) : undefined;
    const deadline = Date.now() + 15000;
    // The read shares the receipt, but must never make a timed-out send active again.
    const attempt: LinkAttempt = previous ?? { recipient: sessionId, requestId, url,
      active: true, checking: false, received: false };
    const same = (): boolean => this.linkAnswers.get(key) === attempt && owner();
    let waiting = true;
    const current = (): boolean => waiting && same() && Date.now() < deadline;
    const stillShown = (id: string): void => {
      if (!current() || id !== requestId || attempt.url !== url) throw new AnswerNotShown('');
      check(id);
    };
    attempt.checking = previous !== undefined;
    this.linkAnswers.set(key, attempt);
    let timer = -1;
    const timeout: AnswerOutcome = { failureCode: 'timeout', failure: 'Request timed out' };
    const wait = new Promise<AnswerOutcome>(resolve => {
      timer = setTimeout((): void => resolve(timeout), 15000);
    });
    const send = async (): Promise<AnswerOutcome> => {
      const result = await this.sendPermissionChoice(sessionId, requestId, optionId, undefined, stillShown,
        undefined, undefined, undefined, attempt);
      if (result.status === 'answered') {
        attempt.received = true;
        if (!current() && same()) this.showToast(requestStrings(this.effectiveAppLanguage()).allowed);
      }
      return this.approvalOutcome(sessionId, result);
    };
    try {
      const result = await Promise.race([previous ? this.recheckLink(attempt, current) : send(), wait]);
      if (!current() || result === timeout) return timeout;
      if (previous && attempt.received) {
        this.linkAnswers.delete(key);
        return { gone: true };
      }
      if (result.failureCode !== 'timeout' && result.failureCode !== 'host_restarted') this.linkAnswers.delete(key);
      // Only this send can open the link. Neither a late receipt nor a read can do so.
      if (attempt.received && opening && !attempt.cancelled && original?.() &&
        (!attempt.sameRecipient || attempt.sameRecipient()) && opening.visible()) {
        openGuardedExternalLink(opening.context, url, this.effectiveAppLanguage(), { appLinkingOnly: false });
      }
      return result;
    } catch (error) {
      if (!previous && same()) this.linkAnswers.delete(key);
      throw error as Error;
    } finally {
      waiting = false;
      attempt.active = false;
      attempt.sameRecipient = undefined;
      attempt.checking = false;
      clearTimeout(timer);
    }
  }

  async resolvePermission(sessionId: string, requestId: string, optionId: string, note?: string,
    check?: AnswerCheck): Promise<AnswerOutcome> {
    const result = await this.sendPermissionChoice(sessionId, requestId, optionId, note, check);
    // The transcript awaits rejection when a review changes before the first frame.
    if (result.notStarted) throw new HostRequestNotStarted(result.error);
    return this.approvalOutcome(sessionId, result);
  }

  /** Sends a permission response and distinguishes answered, already-answered elsewhere, and failure. */
  async resolvePermissionOutcome(
    sessionId: string,
    requestId: string,
    optionId: string,
    note?: string,
    check?: AnswerCheck,
  ): Promise<PermissionResolveResult> {
    const original = this.pendingAsksBySession[sessionId];
    const scope = this.pendingAskScope(sessionId);
    const res = await this.sendPermissionChoice(sessionId, requestId, optionId, note, check);
    if (scope !== this.pendingAskScope(sessionId)) return res;
    if (res.status === 'failed') {
      // The notification and overview display the failure directly. A lost receipt is not a refusal.
      if (!res.verificationFailed) {
        this.clearActionIssue(sessionId);
        if (res.failureCode === 'timeout' || res.failureCode === 'host_restarted') {
          res.error = formatRequestAnswerError({ code: res.failureCode, message: res.error }, this.effectiveAppLanguage());
        }
      }
    } else {
      const requests = original?.requests ?? [];
      const answered = requests.find((request: OpenRequest): boolean =>
        (request.asks?.entry?.permission ?? request.entry?.permission ?? request.entry?.botWorkRequest?.permission)?.requestId === requestId);
      if (answered !== undefined && original === this.pendingAsksBySession[sessionId] && !original?.loading) {
        const permission = (answered.asks ?? answered).entry?.permission;
        this.markRequestAnsweredOptimistically(sessionId, answered.id, permission?.requestId, original);
      }
      if (res.status === 'already_answered') this.requestRounds.next(sessionId);
      const slash = sessionId.indexOf('/');
      const hostId = slash > 0 ? sessionId.slice(0, slash) : '';
      if (hostId.length > 0 && this.demoHosts.has(hostId)) {
        const client = this.clients.get(hostId);
        if (client !== undefined) {
          try {
            await client.call(client.wire.listSessions());
          } catch {
            // Ignore demo list refresh failures.
          }
        }
      }
      this.refreshPendingAsks([sessionId]);
      this.swarmRevision++;
    }
    return res;
  }

  /** Sends a permission response and returns the failure reason when the host rejects or is offline. */
  async resolvePermissionWithReason(
    sessionId: string,
    requestId: string,
    optionId: string,
    note?: string,
    check?: AnswerCheck,
  ): Promise<string | undefined> {
    const res = await this.resolvePermissionOutcome(sessionId, requestId, optionId, note, check);
    if (res.status === 'already_answered') return this.requestsGoneText();
    return res.status === 'failed' ? res.error : undefined;
  }

  // MARK: - Swarm State, Approvals, Focus & Sidebar Helpers

  swarmCoordinatorIdFor(fullSessionId: string): string | null {
    if (fullSessionId.length === 0) return null;
    if (swarmFullSnapshotOf(fullSessionId) !== undefined || swarmBadgeSummaryOf(fullSessionId) !== undefined) {
      return fullSessionId;
    }
    const slash = fullSessionId.indexOf('/');
    const hostId = slash > 0 ? fullSessionId.slice(0, slash) : '';
    const qualify = (id: string): string => (hostId.length > 0 && !id.includes('/') ? `${hostId}/${id}` : id);

    const directInfo = swarmMemberInfoOf(fullSessionId);
    if (directInfo !== undefined && directInfo.coordinatorSessionId.length > 0) {
      return qualify(directInfo.coordinatorSessionId);
    }

    const visited = new Set<string>([fullSessionId]);
    let cursor: string | undefined = this.findSession(fullSessionId)?.parentId ?? this.threads[fullSessionId]?.parentId;
    for (let depth = 0; depth < 12 && cursor !== undefined && cursor.length > 0; depth++) {
      const fullCursor = qualify(cursor);
      if (visited.has(fullCursor)) break;
      visited.add(fullCursor);
      if (swarmFullSnapshotOf(fullCursor) !== undefined || swarmBadgeSummaryOf(fullCursor) !== undefined) {
        return fullCursor;
      }
      const ancestorInfo = swarmMemberInfoOf(fullCursor);
      if (ancestorInfo !== undefined && ancestorInfo.coordinatorSessionId.length > 0) {
        return qualify(ancestorInfo.coordinatorSessionId);
      }
      cursor = this.findSession(fullCursor)?.parentId ?? this.threads[fullCursor]?.parentId;
    }
    return null;
  }

  swarmSnapshotFor(fullSessionId: string): SwarmSnapshot | null {
    const coordId = this.swarmCoordinatorIdFor(fullSessionId);
    if (coordId === null) return null;
    return swarmFullSnapshotOf(coordId) ?? null;
  }

  swarmBadgeFor(fullSessionId: string): SwarmBadgeSummary | null {
    const coordId = this.swarmCoordinatorIdFor(fullSessionId);
    if (coordId === null) return null;
    return swarmBadgeSummaryOf(coordId) ?? null;
  }

  hasSwarmFor(fullSessionId: string): boolean {
    return this.swarmCoordinatorIdFor(fullSessionId) !== null;
  }

  swarmApprovalsFor(fullSessionId: string, fallbackTitle: string = 'Approval requested', shown: string = 'en'): SwarmPendingApproval[] {
    const coordId = this.swarmCoordinatorIdFor(fullSessionId);
    if (coordId === null) return [];
    const slash = coordId.indexOf('/');
    const hostId = slash > 0 ? coordId.slice(0, slash) : '';
    if (hostId.length === 0) return [];

    const hostSessions = this.allHostSessions(hostId);
    const byId = new Map<string, SessionSummary>();
    for (let i = 0; i < hostSessions.length; i++) {
      byId.set(hostSessions[i].id, hostSessions[i]);
    }
    const snapshot = swarmFullSnapshotOf(coordId) ?? null;
    const sources: SwarmMemberApprovalSource[] = [];
    const seenSessionIds = new Set<string>();

    const addBinding = (memberName: string, sid: string): void => {
      if (seenSessionIds.has(sid)) return;
      const summary = byId.get(sid);
      if (summary === undefined || summary.archivedAt !== undefined) return;
      seenSessionIds.add(sid);
      const memThread = this.threads[sid];
      const fromThread = memThread !== undefined ? waitingOpenRequests(memThread.entries, this.workflowSuggestionsFor(sid)) : [];
      const askState = this.pendingAsksBySession[sid];
      if (fromThread.length === 0 && askState?.answeredHere === true && askState.requests.length === 0) {
        return;
      }
      const requests = fromThread.length > 0 ? fromThread : (askState?.requests ?? []);
      sources.push({
        memberName,
        sessionId: sid,
        summary,
        requests,
        askedAtByEntry: askState?.askedAtByEntry,
      });
    };

    if (snapshot !== null) {
      for (let i = 0; i < snapshot.members.length; i++) {
        const m = snapshot.members[i];
        const sid = resolveSwarmMemberSessionId(m, hostId, coordId, hostSessions);
        if (sid !== null) addBinding(m.name, sid);
      }
    } else {
      addBinding('coordinator', coordId);
      const subs = this.directSubagentsOf(coordId);
      for (let i = 0; i < subs.length; i++) {
        const cleaned = subs[i].title.trim().replace(/^@+/, '');
        addBinding(cleaned.length > 0 ? cleaned : rawSessionIdOf(subs[i].id), subs[i].id);
      }
    }

    return extractSwarmPendingApprovals(sources, fallbackTitle, shown);
  }

  swarmMemberTurnStartedAtFor(fullSessionId: string): Record<string, number> {
    const out: Record<string, number> = {};
    const coordId = this.swarmCoordinatorIdFor(fullSessionId);
    if (coordId === null) return out;
    const slash = coordId.indexOf('/');
    const hostId = slash > 0 ? coordId.slice(0, slash) : '';
    if (hostId.length === 0) return out;
    const hostSessions = this.allHostSessions(hostId);
    const byId = new Map<string, SessionSummary>();
    for (let i = 0; i < hostSessions.length; i++) byId.set(hostSessions[i].id, hostSessions[i]);
    const snapshot = swarmFullSnapshotOf(coordId) ?? null;
    if (snapshot !== null) {
      for (let i = 0; i < snapshot.members.length; i++) {
        const m = snapshot.members[i];
        const sid = resolveSwarmMemberSessionId(m, hostId, coordId, hostSessions);
        const s = sid !== null ? byId.get(sid) : undefined;
        if (s?.startedAt !== undefined && s.startedAt > 0) {
          out[m.name.trim().toLowerCase()] = s.startedAt;
        }
      }
    }
    return out;
  }

  swarmSidebarMembersFor(coordinatorFullSessionId: string): SwarmSidebarMember[] {
    if (coordinatorFullSessionId.length === 0) return [];
    const hasSwarm = swarmFullSnapshotOf(coordinatorFullSessionId) !== undefined ||
      swarmBadgeSummaryOf(coordinatorFullSessionId) !== undefined;
    if (!hasSwarm) return [];
    const snapshot = swarmFullSnapshotOf(coordinatorFullSessionId) ?? null;
    const subagents = this.directSubagentsOf(coordinatorFullSessionId);
    return deriveSwarmSidebarMembers(true, snapshot, subagents);
  }

  /** Read panel metadata separately from an open thread and its read-ahead cache. */
  async readPanelSnapshot(hostId: string, rawId: string): Promise<Object | null> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) return null;
    const fullId = hostId + '/' + rawId;
    const before = swarmFullSnapshotOf(fullId);
    const memberBefore = swarmMemberInfoOf(fullId);
    const generation = this.hostConnectionGeneration(hostId);
    const request = client.wire.panelSnapshot(rawId);
    this.panelReads.set(fullId, request);
    let update: LiveSessionUpdate;
    let latest = false;
    try {
      update = await client.call(request);
    } finally {
      latest = this.panelReads.get(fullId) === request;
      if (latest) this.panelReads.delete(fullId);
    }
    if (!latest || this.clients.get(hostId) !== client || generation !== this.hostConnectionGeneration(hostId)) return null;
    const raw = update.result as Object | null;
    const state = parseSwarmFromSessionSnapshot(raw, rawId);
    if (state.memberInfo !== null && swarmMemberInfoOf(fullId) === memberBefore) {
      registerSwarmMemberInfo(rawId, state.memberInfo);
      registerSwarmMemberInfo(fullId, state.memberInfo);
    }
    // A live update may already have overtaken this snapshot.
    if (state.snapshot !== null && swarmFullSnapshotOf(fullId) === before) {
      registerSwarmFullSnapshot(rawId, state.snapshot);
      registerSwarmFullSnapshot(fullId, state.snapshot);
      this.swarmRevision++;
    }
    return raw;
  }

  async followSwarm(token: string, sessionId: string): Promise<void> {
    const hostId = sessionId.split('/')[0];
    this.unfollowSwarm(token);
    const follower: SwarmFollower = { sessionId, coordinator: null };
    this.swarmFollowers.set(token, follower);
    if (this.swarmCoordinatorIdFor(sessionId) === null) {
      await this.readPanelSnapshot(hostId, rawSessionIdOf(sessionId)).catch(() => null);
    }
    if (this.swarmFollowers.get(token) !== follower) return;
    const coordinator = this.swarmCoordinatorIdFor(sessionId);
    if (coordinator === null || !coordinator.startsWith(hostId + '/')) return;
    const watching = this.followsSwarm(coordinator);
    follower.coordinator = coordinator;
    if (!watching) await this.watchSwarm(coordinator);
  }

  private followsSwarm(id: string): boolean {
    return Array.from(this.swarmFollowers.values()).some((f: SwarmFollower): boolean => f.coordinator === id);
  }

  unfollowSwarm(token: string): void {
    const coordinator = this.swarmFollowers.get(token)?.coordinator;
    this.swarmFollowers.delete(token);
    if (!coordinator || coordinator === this.activeSessionId || this.followsSwarm(coordinator)) return;
    const client = this.clients.get(coordinator.split('/')[0]);
    if (client === undefined) return;
    void client.call(client.wire.unwatchSession(rawSessionIdOf(coordinator))).catch((): void => {});
  }

  private async watchSwarm(coordinator: string): Promise<void> {
    const hostId = coordinator.split('/')[0];
    const client = this.clients.get(hostId);
    if (client === undefined) return;
    const rawId = rawSessionIdOf(coordinator);
    if (coordinator !== this.activeSessionId) {
      await client.call(client.wire.watchSwarm(rawId)).catch((): void => {});
    }
    // Read after subscribing, including on hosts that only support snapshots.
    if (this.followsSwarm(coordinator) && this.clients.get(hostId) === client) {
      await this.readPanelSnapshot(hostId, rawId).catch(() => null);
    }
  }

  private async restoreSwarmWatches(hostId: string): Promise<void> {
    const coordinators = new Set<string>();
    const reads: Promise<void>[] = [];
    Array.from(this.swarmFollowers.keys()).forEach((token: string): void => {
      const follower = this.swarmFollowers.get(token);
      if (follower === undefined) return;
      if (!follower.sessionId.startsWith(hostId + '/')) return;
      if (follower.coordinator === null) reads.push(this.followSwarm(token, follower.sessionId));
      else coordinators.add(follower.coordinator);
    });
    coordinators.forEach((id: string): void => { reads.push(this.watchSwarm(id)); });
    await Promise.all(reads);
  }

  async ensureSwarmSnapshot(fullSessionId: string, force: boolean = false): Promise<SwarmSnapshot | null> {
    if (fullSessionId.length === 0) return null;
    const slash = fullSessionId.indexOf('/');
    if (slash <= 0) return null;
    const hostId = fullSessionId.slice(0, slash);
    const rawId = fullSessionId.slice(slash + 1);
    if (!force) {
      const cached = this.swarmSnapshotFor(fullSessionId);
      if (cached !== null) {
        this.refreshSwarmMemberAsks(fullSessionId);
        return cached;
      }
    }
    const fetchKey = `${hostId}/${rawId}`;
    if (this.swarmFetchInFlight.has(fetchKey)) {
      return this.swarmSnapshotFor(fullSessionId);
    }
    this.swarmFetchInFlight.add(fetchKey);
    try {
      await this.readPanelSnapshot(hostId, rawId);
      const coordinator = this.swarmCoordinatorIdFor(fullSessionId);
      if (coordinator !== null && coordinator !== fullSessionId && coordinator.startsWith(hostId + '/')) {
        await this.readPanelSnapshot(hostId, rawSessionIdOf(coordinator));
      }
      const snapshot = this.swarmSnapshotFor(fullSessionId);
      if (snapshot !== null) this.refreshSwarmMemberAsks(coordinator ?? fullSessionId);
      return snapshot;
    } catch {
      return this.swarmSnapshotFor(fullSessionId);
    } finally {
      this.swarmFetchInFlight.delete(fetchKey);
    }
  }

  refreshSwarmMemberAsks(fullSessionId: string): void {
    const coordId = this.swarmCoordinatorIdFor(fullSessionId);
    if (coordId === null) return;
    const slash = coordId.indexOf('/');
    const hostId = slash > 0 ? coordId.slice(0, slash) : '';
    if (hostId.length === 0) return;
    const hostSessions = this.allHostSessions(hostId);
    const snapshot = swarmFullSnapshotOf(coordId) ?? null;
    const targets: string[] = [coordId];
    if (snapshot !== null) {
      for (let i = 0; i < snapshot.members.length; i++) {
        const sid = resolveSwarmMemberSessionId(snapshot.members[i], hostId, coordId, hostSessions);
        if (sid !== null && !targets.includes(sid)) targets.push(sid);
      }
    } else {
      const subs = this.directSubagentsOf(coordId);
      for (let i = 0; i < subs.length; i++) {
        if (!targets.includes(subs[i].id)) targets.push(subs[i].id);
      }
    }
    this.refreshPendingAsks(targets);
  }

  setSwarmFocus(swarmId: string, agentId: string | null): void {
    if (swarmId.length === 0) return;
    if (agentId === null || agentId.length === 0) {
      this.swarmFocusById = recordDropKey(this.swarmFocusById, swarmId);
    } else {
      this.swarmFocusById = recordSet(this.swarmFocusById, swarmId, agentId);
    }
  }

  swarmFocusFor(swarmId: string): string | null {
    const val = this.swarmFocusById[swarmId];
    return val !== undefined && val.length > 0 ? val : null;
  }

  requestOpenSwarmApproval(target: SwarmApprovalOpenTarget): void {
    this.pendingSwarmApprovalOpen = target;
  }

  clearOpenSwarmApproval(): void {
    this.pendingSwarmApprovalOpen = null;
  }

  async submitQuestion(sessionId: string, requestId: string, answers: QuestionAnswer[],
    check?: AnswerCheck): Promise<AnswerOutcome> {
    const res = await this.callSessionApprovalWithBotWorkFallback(
      sessionId,
      'questions',
      (wire: LiveSessions, rawSid: string, id: string): LiveSessionRequest => wire.answer(rawSid, id, answers),
      requestId,
      check,
    );
    return this.approvalOutcome(sessionId, res);
  }

  /**
   * Answers a question with what was typed on its notification. An answer goes by the id of its
   * request, which the computer takes once. False when it was not taken, or nobody knows.
   */
  async submitTypedReply(sessionId: string, requestId: string, text: string, check?: AnswerCheck): Promise<boolean> {
    return this.submitNoticeAnswer(sessionId, requestId, [{ question: 0, choices: [], text }], check);
  }

  /** The same for a choice on the notification. */
  async submitNoticeAnswer(sessionId: string, requestId: string, answers: QuestionAnswer[],
    check?: AnswerCheck): Promise<boolean> {
    const refusals: Error[] = [];
    const res = await this.callSessionApprovalWithBotWorkFallback(
      sessionId,
      'questions',
      (wire: LiveSessions, rawSid: string, id: string): LiveSessionRequest => wire.answer(rawSid, id, answers),
      requestId,
      check,
      (error: Error): void => { refusals.push(error); },
    );
    if (res.status === 'already_answered') this.requestWasGone(sessionId);
    if (refusals.some(mayHaveArrived)) this.issue(sessionId, 'delivery');
    return res.status === 'answered' && refusals.length === 0;
  }

  async submitElicitationForm(sessionId: string, requestId: string, values: Record<string, ElicitationFormValue>,
    check?: AnswerCheck): Promise<AnswerOutcome> {
    const res = await this.callSessionApprovalWithBotWorkFallback(
      sessionId,
      'mcp_ask',
      (wire: LiveSessions, rawSid: string, id: string): LiveSessionRequest => wire.respondWithValues(rawSid, id, values),
      requestId,
      check,
    );
    if (res.status === 'failed' && res.verificationFailed) throw new HostRequestNotStarted(res.error);
    return this.approvalOutcome(sessionId, res);
  }

  async answerDeviceAccess(sessionId: string, entryId: string, decision: DeviceAccessChoice,
    check?: AnswerCheck): Promise<AnswerOutcome> {
    const target = this.target(sessionId);
    if (target === undefined) return { failure: this.fallbackError('computer_offline'), failureCode: 'offline' };
    return this.callSessionRequestOutcome(sessionId, target, target.client.wire.answerDeviceAccess(target.id, entryId, decision),
      true, this.cardCurrent(check, entryId));
  }

  async revokeDeviceAccess(sessionId: string, deviceId: string): Promise<void> {
    const target = this.target(sessionId);
    if (target !== undefined) {
      await this.callSessionRequest(sessionId, target, target.client.wire.revokeDeviceAccess(target.id, deviceId), false);
    }
  }

  async answerProjectMcp(sessionId: string, entryId: string, decision: ProjectMcpChoice,
    shown?: string[]): Promise<AnswerOutcome> {
    const target = this.target(sessionId);
    if (target === undefined) return { failure: this.fallbackError('computer_offline'), failureCode: 'offline' };
    return this.callSessionRequestOutcome(sessionId, target, target.client.wire.answerProjectMcp(target.id, entryId, decision, shown));
  }

  async answerProjectHooks(sessionId: string, entryId: string, decision: ProjectHooksChoice): Promise<AnswerOutcome> {
    const target = this.target(sessionId);
    if (target === undefined) return { failure: this.fallbackError('computer_offline'), failureCode: 'offline' };
    return this.callSessionRequestOutcome(sessionId, target, target.client.wire.answerProjectHooks(target.id, entryId, decision));
  }

  async answerExtensionChange(
    sessionId: string,
    entryId: string,
    decision: ExtensionChangeDecision,
    shown?: string[],
  ): Promise<ExtensionChangeRpcOutcome> {
    const target = this.target(sessionId);
    const slash = sessionId.indexOf('/');
    const hostId = slash > 0 ? sessionId.substring(0, slash) : '';
    if (target === undefined || (hostId.length > 0 && !this.hostOnline(hostId))) {
      const offline: ExtensionChangeRpcOutcome = { kind: 'failed', offline: true };
      return offline;
    }
    this.clearIssue(sessionId);
    try {
      await target.client.call(target.client.wire.answerExtensionChange(target.id, entryId, decision, shown));
      this.markRequestAnsweredOptimistically(sessionId, entryId);
      this.refreshPendingAsks([sessionId]);
      const ok: ExtensionChangeRpcOutcome = { kind: 'ok' };
      return ok;
    } catch (error) {
      const hostErr = error instanceof HostCallError ? error : undefined;
      const msg = error instanceof Error ? error.message : '';
      const outcome = classifyExtensionChangeError(hostErr?.code, hostErr?.reason, msg);
      if (outcome.kind === 'already_answered') {
        this.markExtensionChangeDismissed(sessionId, entryId);
        this.markRequestAnsweredOptimistically(sessionId, entryId);
        this.refreshPendingAsks([sessionId]);
        if (hostErr?.code === 'not_found') {
          this.refreshSessionSnapshotQuietly(sessionId);
        }
      } else if (outcome.kind === 'failed') {
        this.issue(sessionId, 'action');
      }
      return outcome;
    }
  }

  private extensionUndoKey(sessionId: string, entryId: string): string {
    return sessionId.split('/')[0] + '/' + JSON.stringify([sessionId, entryId]);
  }

  extensionUndoState(sessionId: string, entryId: string): ExtensionUndoState {
    return this.extensionUndos[this.extensionUndoKey(sessionId, entryId)] ?? 'idle';
  }

  async undoExtensionChange(sessionId: string, entryId: string): Promise<void> {
    const target = this.target(sessionId);
    const hostId = sessionId.split('/')[0];
    const state = this.extensionUndoState(sessionId, entryId);
    if (!target || state === 'busy' || state === 'conflict' || state === 'unsupported' ||
      sessionId !== hostId + '/' + target.id || this.findSession(sessionId)?.hostId !== hostId) return;
    const current = (): boolean => this.activeSessionId === sessionId && this.isLive(sessionId) &&
      this.sameSessionConnection(sessionId, target);
    const entry = (): ExtensionChangeEntry | undefined => target.client.wire.thread(target.id)?.entries
      .find((item: ThreadEntry): boolean => item.kind === 'extension_change' && item.id === entryId)?.extensionChange;
    const canSend = (): boolean => current() && entry()?.canUndo === true;
    if (!canSend()) return;
    const key = this.extensionUndoKey(sessionId, entryId);
    this.extensionUndos = recordSet<ExtensionUndoState>(this.extensionUndos, key, 'busy');
    let next: ExtensionUndoState = 'uncertain';
    try {
      // The host can still be undoing the change while a snapshot says it is undoable.
      if (state !== 'uncertain') {
        let passedSendCheck = false;
        try {
          const request = target.client.wire.undoExtensionChange(target.id, entryId);
          await target.client.call(request, undefined, (): boolean => {
            // Keep the confirmation current until the first write.
            passedSendCheck = canSend();
            return passedSendCheck;
          });
        } catch (error) {
          if (error instanceof HostCallError) {
            if (error.code === 'permission_denied' || error.code === 'denied' || error.code === 'restricted' || error.code === 'forbidden') {
              next = 'denied';
              return;
            }
            if (error.code === 'conflict' || error.code === 'stale' || error.reason === 'stale') next = 'conflict';
            else if (error.code === 'unknown_method' || error.code === 'method_not_found') {
              next = 'unsupported';
              return;
            } else if (error.code === 'unavailable' || error.code === 'invalid_params' || error.code === 'not_found') {
              next = 'retry';
            }
          } else if (!passedSendCheck || isUnsentHostRequest(error as Error)) {
            next = 'retry';
            return;
          }
        }
      }
      if (!current()) return;
      const live = entry();
      if (live?.outcome?.undone || live?.outcome?.stale) {
        next = 'idle';
        return;
      }
      const update = await target.client.call(target.client.wire.snapshotSession(target.id));
      if (!current() || !update.thread) return;
      const refreshed = entry();
      if (refreshed?.outcome?.undone || refreshed?.outcome?.stale) next = 'idle';
    } catch {
      // Keep the read-only status check available across a reconnect.
    } finally {
      if (this.extensionUndos[key] === 'busy') {
        this.extensionUndos = next === 'idle' ? recordDropKey(this.extensionUndos, key) :
          recordSet<ExtensionUndoState>(this.extensionUndos, key, next);
      }
    }
  }

  async answerMcpChange(sessionId: string, entryId: string, decision: McpChangeDecision): Promise<AnswerOutcome> {
    const target = this.target(sessionId);
    if (target === undefined) return { failure: this.fallbackError('computer_offline'), failureCode: 'offline' };
    return this.callSessionRequestOutcome(sessionId, target, target.client.wire.answerMcpChange(target.id, entryId, decision));
  }

  async undoMcpChange(sessionId: string, entryId: string): Promise<void> {
    const target = this.target(sessionId);
    if (target !== undefined) {
      await this.callSessionRequest(sessionId, target, target.client.wire.undoMcpChange(target.id, entryId), false);
    }
  }

  async answerMemory(sessionId: string, entryId: string, remember: boolean): Promise<AnswerOutcome> {
    const target = this.target(sessionId);
    if (target === undefined) return { failure: this.fallbackError('computer_offline'), failureCode: 'offline' };
    return this.callSessionRequestOutcome(sessionId, target, target.client.wire.answerMemory(target.id, entryId, remember));
  }

  async undoMemory(sessionId: string, entryId: string): Promise<void> {
    const target = this.target(sessionId);
    if (target !== undefined) {
      await this.callSessionRequest(sessionId, target, target.client.wire.undoMemory(target.id, entryId), false);
    }
  }

  async answerControlAsk(sessionId: string, entryId: string, outcome: ControlAskAnswer): Promise<AnswerOutcome> {
    const target = this.target(sessionId);
    if (target === undefined) return { failure: this.fallbackError('computer_offline'), failureCode: 'offline' };
    return this.callSessionRequestOutcome(sessionId, target, target.client.wire.answerControlAsk(target.id, entryId, outcome));
  }

  async answerComputerApp(sessionId: string, entryId: string, decision: ComputerAppChoice): Promise<AnswerOutcome> {
    const target = this.target(sessionId);
    if (target === undefined) return { failure: this.fallbackError('computer_offline'), failureCode: 'offline' };
    return this.callSessionRequestOutcome(sessionId, target, target.client.wire.answerComputerApp(target.id, entryId, decision));
  }

  async declineComputerSetup(sessionId: string, entryId: string): Promise<AnswerOutcome> {
    const target = this.target(sessionId);
    if (target === undefined) return { failure: this.fallbackError('computer_offline'), failureCode: 'offline' };
    return this.callSessionRequestOutcome(sessionId, target, target.client.wire.declineComputerSetup(target.id, entryId));
  }

  async declineFileAccess(sessionId: string, entryId: string): Promise<AnswerOutcome> {
    const target = this.target(sessionId);
    if (target === undefined) return { failure: this.fallbackError('computer_offline'), failureCode: 'offline' };
    return this.callSessionRequestOutcome(sessionId, target, target.client.wire.declineFileAccess(target.id, entryId));
  }

  async dismissFileAccessFallback(sessionId: string, entryId: string): Promise<void> {
    const target = this.target(sessionId);
    if (target !== undefined) {
      await this.callSessionRequest(sessionId, target, target.client.wire.dismissFileAccessFallback(target.id, entryId));
    }
  }

  async answerBrowserOrigin(sessionId: string, entryId: string, decision: SiteAccessChoice): Promise<AnswerOutcome> {
    const target = this.target(sessionId);
    if (target === undefined) return { failure: this.fallbackError('computer_offline'), failureCode: 'offline' };
    return this.callSessionRequestOutcome(sessionId, target, target.client.wire.answerBrowserOrigin(target.id, entryId, decision));
  }

  async answerSettingsChange(sessionId: string, entryId: string, decision: SettingsChangeDecision,
    check?: AnswerCheck): Promise<AnswerOutcome> {
    const target = this.target(sessionId);
    if (target === undefined) return { failure: this.fallbackError('computer_offline'), failureCode: 'offline' };
    return this.callSessionRequestOutcome(sessionId, target, target.client.wire.answerSettingsChange(target.id, entryId, decision),
      true, this.cardCurrent(check, entryId));
  }

  async undoSettingsChange(sessionId: string, entryId: string): Promise<void> {
    const target = this.target(sessionId);
    if (target !== undefined) {
      await this.callSessionRequest(sessionId, target, target.client.wire.undoSettingsChange(target.id, entryId), false);
    }
  }

  async answerSurfaceAccess(sessionId: string, entryId: string, decision: SurfaceAccessChoice,
    check?: AnswerCheck): Promise<AnswerOutcome> {
    const target = this.target(sessionId);
    if (target === undefined) return { failure: this.fallbackError('computer_offline'), failureCode: 'offline' };
    return this.callSessionRequestOutcome(sessionId, target, target.client.wire.answerSurfaceAccess(target.id, entryId, decision),
      true, this.cardCurrent(check, entryId));
  }

  async revokeTerminalAccess(sessionId: string, terminalId: string): Promise<void> {
    const target = this.target(sessionId);
    if (target !== undefined) {
      await this.callSessionRequest(sessionId, target, target.client.wire.revokeTerminalAccess(target.id, terminalId), false);
    }
  }

  async submitProblemReport(sessionId: string, entryId: string, description: string, errorText?: string): Promise<string> {
    const target = this.target(sessionId);
    if (target === undefined) throw new Error('Host is offline');
    const summary = this.findSession(sessionId);
    let cloud = true;
    try {
      const settingsRes = await target.client.call(target.client.wire.getHostSettings());
      if (settingsRes.cloudEnabled === false) cloud = false;
    } catch { /* Older hosts default to cloud enabled. */ }
    const ctx: ReportContext = {
      sessionId: target.id,
      agentId: summary?.agentId ?? this.getThread(sessionId).agentId,
      error: errorText,
    };
    const built = await target.client.call(target.client.wire.buildReport(description, 'day', ['session'], ctx));
    const ref = built.builtReport?.ref ?? '';
    if (ref.length === 0) throw new Error('Could not build report');
    if (cloud) {
      const submitted = await target.client.call(target.client.wire.submitReport(ref));
      const reportId = submitted.submittedReport?.id ?? '';
      const outcome = await this.answerReportOutcome(sessionId, entryId, { kind: 'sent', reportId });
      if (outcome.failure !== undefined && outcome.failure.length > 0) {
        throw new HostCallError(outcome.failureCode ?? 'request_failed', outcome.failure);
      }
      return reportId;
    }
    const outcome = await this.answerReportOutcome(sessionId, entryId, { kind: 'saved' });
    if (outcome.failure !== undefined && outcome.failure.length > 0) {
      throw new HostCallError(outcome.failureCode ?? 'request_failed', outcome.failure);
    }
    return '';
  }

  async answerReportOutcome(sessionId: string, entryId: string, outcome: ProblemReportOutcome): Promise<AnswerOutcome> {
    const target = this.target(sessionId);
    if (target === undefined) return { failure: this.fallbackError('computer_offline'), failureCode: 'offline' };
    return this.callSessionRequestOutcome(sessionId, target, target.client.wire.answerReport(target.id, entryId, outcome));
  }

  async answerPublish(
    sessionId: string,
    entryId: string,
    decision: MarketPublishDecision,
    visibility?: MarketPublishVisibility,
    notes?: string,
    handle?: string,
  ): Promise<void> {
    const target = this.target(sessionId);
    if (target === undefined) throw new Error('Host is offline');
    try {
      await target.client.call(target.client.wire.answerPublish(target.id, entryId, decision, visibility, notes, handle));
    } catch (error) {
      const code = (error as HostCallError)?.code;
      if (code === 'not_found') {
        this.requestWasGone(sessionId);
        return;
      }
      throw error as Error;
    }
  }

  workflowSuggestionsFor(fullSessionId: string): WorkflowSuggestionItem[] {
    return this.workflowSuggestionsBySession[fullSessionId] ?? [];
  }

  private upsertWorkflowSuggestion(hostId: string, card: WorkflowSuggestionItem): void {
    const key = hostId + '/' + card.sessionId;
    const current = this.workflowSuggestionsBySession[key] ?? [];
    const next = current.filter((item: WorkflowSuggestionItem): boolean => item.id !== card.id).concat([card]);
    this.workflowSuggestionsBySession = recordSet(this.workflowSuggestionsBySession, key, next);
  }

  async refreshWorkflowSuggestions(sessionId: string): Promise<void> {
    const target = this.target(sessionId);
    if (target === undefined) return;
    try {
      const res = await target.client.call(target.client.wire.listWorkflowSuggestions(target.id));
      if (res.workflowSuggestions !== undefined) {
        this.workflowSuggestionsBySession = recordSet(this.workflowSuggestionsBySession, sessionId, res.workflowSuggestions);
      }
    } catch { /* Older hosts throw unknown_method. */ }
  }

  async answerWorkflowSuggestion(sessionId: string, cardId: string, reply: WorkflowSuggestionReply): Promise<AnswerOutcome> {
    const target = this.target(sessionId);
    if (target === undefined) return { failure: this.fallbackError('computer_offline'), failureCode: 'offline' };
    const options: Record<string, string | boolean> = {};
    if (reply === 'start') {
      const config = this.getThread(sessionId).config ?? [];
      for (let i = 0; i < config.length; i++) {
        if (config[i].category !== 'mode') options[config[i].id] = config[i].value;
      }
    }
    const agentId = this.findSession(sessionId)?.agentId ?? this.getThread(sessionId).agentId;
    this.clearIssue(sessionId);
    try {
      const res = await target.client.call(target.client.wire.answerWorkflowSuggestion(cardId, reply, agentId, options));
      if (res.workflowSuggestion !== undefined) {
        const slash = sessionId.indexOf('/');
        const hostId = slash > 0 ? sessionId.substring(0, slash) : (this.findSession(sessionId)?.hostId ?? '');
        if (hostId.length > 0) this.upsertWorkflowSuggestion(hostId, res.workflowSuggestion);
      }
      return {};
    } catch (error) {
      const code = (error as HostCallError)?.code;
      if (code === 'not_found') {
        this.requestWasGone(sessionId);
        return { gone: true };
      }
      this.issue(sessionId, 'action');
      return this.failureOutcomeFor(error as Error);
    }
  }

  async loadWorkflowSuggestionFile(sessionId: string, cardId: string): Promise<string> {
    const target = this.target(sessionId);
    if (target === undefined) return '';
    const res = await target.client.call(target.client.wire.workflowSuggestionFile(cardId));
    return res.workflowSuggestionFileText ?? '';
  }

  liveThreadGenUiEntry(sessionId: string, entryId: string): GenUiEntry | undefined {
    if (sessionId.length === 0 || entryId.length === 0) return undefined;
    if (sessionId !== this.activeSessionId || this.readySession !== sessionId) return undefined;
    const thread = this.threads[sessionId];
    if (thread === undefined || this.staleAskThreads.has(thread)) return undefined;
    return thread.entries.find((e: ThreadEntry): boolean =>
      e.kind === 'genui' && e.genUi?.id === entryId)?.genUi;
  }

  async genUiSaveState(sessionId: string, entryId: string, state: GenUiStateMap): Promise<boolean> {
    const target = this.target(sessionId);
    if (target === undefined) return false;
    const pendingBefore = this.pendingAsksBySession[sessionId];
    const savedJson = JSON.stringify(state);
    try {
      await target.client.call(target.client.wire.genUiSaveState(target.id, entryId, state));
      if (
        pendingBefore !== undefined &&
        this.target(sessionId)?.client === target.client &&
        this.pendingAsksBySession[sessionId] === pendingBefore
      ) {
        let changed = false;
        const nextReqs: OpenRequest[] = pendingBefore.requests.map((r: OpenRequest): OpenRequest => {
          const genUi = r.kind === 'genui' ? r.entry?.genUi : undefined;
          if (
            genUi === undefined ||
            genUi.id !== entryId ||
            r.entry === undefined ||
            (genUi.status !== 'waiting' && genUi.status !== 'active') ||
            genUi.stateJson === savedJson
          ) {
            return r;
          }
          changed = true;
          const nextGenUi = withSessionChanges(genUi, { stateJson: savedJson });
          const nextEntry: ThreadEntry = withSessionChanges(r.entry, { genUi: nextGenUi });
          return withSessionChanges(r, { entry: nextEntry });
        });
        if (changed) {
          this.pendingAsksBySession = recordSet(
            this.pendingAsksBySession,
            sessionId,
            withSessionChanges(pendingBefore, { requests: nextReqs }),
          );
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  async genUiSubmit(
    sessionId: string,
    entryId: string,
    action: string,
    state: GenUiStateMap,
    label?: string,
    summary?: string,
    payload?: GenUiStateMap,
  ): Promise<AnswerOutcome> {
    const target = this.target(sessionId);
    if (target === undefined) return { failure: this.fallbackError('computer_offline'), failureCode: 'offline' };
    return this.callSessionRequestOutcome(
      sessionId, target, target.client.wire.genUiSubmit(target.id, entryId, action, state, label, summary, payload));
  }

  async genUiDismiss(sessionId: string, entryId: string): Promise<AnswerOutcome> {
    const target = this.target(sessionId);
    if (target === undefined) return { failure: this.fallbackError('computer_offline'), failureCode: 'offline' };
    return this.callSessionRequestOutcome(sessionId, target, target.client.wire.genUiDismiss(target.id, entryId));
  }

  async genUiPromote(sessionId: string, entryId: string): Promise<string | undefined> {
    const target = this.target(sessionId);
    if (target === undefined) return undefined;
    const res = await target.client.call(target.client.wire.genUiPromote(target.id, entryId));
    return res.genUiPromotedArtifactId;
  }

  private createSendCoordinator(): SessionSendCoordinator {
    const adapter: SessionSendAdapter = {
      now: (): number => Date.now(),
      nextId: (): string => util.generateRandomUUID(),
      isLive: (sessionId: string): boolean => this.isLive(sessionId),
      canSend: (sessionId: string): boolean => this.canSendBase(sessionId),
      isRunning: (sessionId: string): boolean => {
        const target = this.target(sessionId);
        const current = target !== undefined ? (target.client.wire.thread(target.id) ?? this.getThread(sessionId))
          : this.getThread(sessionId);
        return current.status === 'running' || current.status === 'awaiting_permission';
      },
      hasOptimistic: (sessionId: string): boolean => {
        const target = this.target(sessionId);
        return target !== undefined && target.client.wire.hasOptimistic(target.id);
      },
      ownDeviceId: (sessionId: string): string => {
        const target = this.target(sessionId);
        const fromWire = target?.client.wire.ownDeviceId() ?? '';
        if (fromWire.length > 0) return fromWire;
        const slash = sessionId.indexOf('/');
        const hostId = this.findSession(sessionId)?.hostId ?? (slash > 0 ? sessionId.substring(0, slash) : '');
        return hostId.length > 0 ? this.deviceIdForHost(hostId) : '';
      },
      rawThread: (sessionId: string): RawSessionThreadState | undefined => {
        const target = this.target(sessionId);
        return target?.client.wire.rawThreadState(target.id);
      },
      loadDraft: (sessionId: string): CoordSessionDraft => this.toCoordDraft(sessionId, this.loadDraft(sessionId)),
      updateDraft: (sessionId: string, draft: CoordSessionDraft): void =>
        this.updateDraft(sessionId, this.fromCoordDraft(sessionId, draft)),
      persistDraft: (sessionId: string): Promise<boolean> => this.persistDraft(sessionId),
      clearIssue: (sessionId: string): void => this.clearIssue(sessionId),
      setIssue: (sessionId: string, code: string): void => this.issue(sessionId, code),
      onStillQueued: (): void => this.showToast(queuedForLaterText(this.effectiveAppLanguage())),
      onSummaryFailure: (): void => this.showToast(this.effectiveAppLanguage() === 'zh-CN'
        ? '未能确认总结结果，正在继续发送消息。' : 'Could not confirm the summary. Sending the message anyway.'),
      putBackDraft: (
        sessionId: string,
        text: string,
        attachments: AttachmentRecord[],
        refs: ContentRefItem[],
        switchTo?: SessionSwitchPick,
      ): void => this.putBack(sessionId, text, attachments, refs, switchTo),
      beginOptimistic: (
        sessionId: string,
        id: string,
        text: string,
        steered: boolean,
        at: number,
        receipt: OptimisticReceipt,
        attachments: AttachmentRecord[],
        refs: ContentRefItem[],
      ): void => {
        const target = this.target(sessionId);
        if (target === undefined) return;
        const thread = target.client.wire.beginOptimistic(
          target.id, id, text, steered, at, receipt, attachments, refs,
        );
        if (thread !== undefined) this.installThread(sessionId, thread);
      },
      rollbackOptimistic: (sessionId: string, id: string): void => {
        const target = this.target(sessionId);
        if (target === undefined) return;
        target.client.wire.rollbackOptimistic(target.id, id);
        const thread = target.client.wire.thread(target.id);
        if (thread !== undefined) this.installThread(sessionId, thread);
      },
      createPendingSend: (sessionId: string, item: HeldMessage): PendingSend | undefined => {
        const slash = sessionId.indexOf('/');
        const rawSid = slash > 0 ? sessionId.substring(slash + 1) : sessionId;
        const scope = this.target(sessionId)?.id ?? rawSid;
        const hostId = this.findSession(sessionId)?.hostId ?? (slash > 0 ? sessionId.substring(0, slash) : '');
        let options = '';
        if (item.switchTo !== undefined) {
          const resolvedProvider = hostId.length > 0
            ? this.resolveProviderForStart(hostId, item.switchTo.agentId, item.switchTo.provider)
            : item.switchTo.provider;
          options = JSON.stringify([
            item.switchTo.agentId,
            item.switchTo.options ?? {},
            item.switchTo.summarize === true,
            resolvedProvider ?? null,
          ]);
        }
        return nextSend(
          undefined,
          scope,
          sentMessage(item.text, item.attachments ?? [], item.refs ?? []),
          options,
          (): string => util.generateRandomUUID(),
        );
      },
      checkPendingSend: async (sessionId: string, send: PendingSend): Promise<PendingSendStatus> => {
        const slash = sessionId.indexOf('/');
        const hostId = this.findSession(sessionId)?.hostId ?? (slash > 0 ? sessionId.substring(0, slash) : '');
        try {
          const arrived = await this.checkSend(hostId, send.scope, send.requestId);
          return arrived ? 'arrived' : 'missing';
        } catch (error) {
          if (cannotCheck(error as Error)) return 'unsupported';
          throw error as Error;
        }
      },
      sendSwitchAgent: async (
        sessionId: string,
        switchTo: SessionSwitchPick,
        text: string,
        attachments: AttachmentRecord[],
        refs: ContentRefItem[],
        requestId?: string,
      ): Promise<void> => {
        const target = this.target(sessionId);
        if (target === undefined) throw new Error('offline');
        const slash = sessionId.indexOf('/');
        const hostId = this.findSession(sessionId)?.hostId ?? (slash > 0 ? sessionId.substring(0, slash) : '');
        const resolvedProvider = hostId.length > 0
          ? this.resolveProviderForStart(hostId, switchTo.agentId, switchTo.provider)
          : switchTo.provider;
        const opts: Record<string, string | boolean> = switchTo.options ?? {};
        if (requestId !== undefined) {
          await target.client.call(
            target.client.wire.switchSessionAgent(
              target.id,
              switchTo.agentId,
              text,
              opts,
              switchTo.summarize === true,
              attachments,
              refs,
              resolvedProvider,
              requestId,
            ),
          );
          return;
        }
        await this.sendOnce(
          hostId,
          'switch',
          target.id,
          [switchTo.agentId, text, JSON.stringify(opts), String(switchTo.summarize === true),
            JSON.stringify(attachments), JSON.stringify(refs), JSON.stringify(resolvedProvider ?? null)],
          async (reqId: string): Promise<void> => {
            await target.client.call(
              target.client.wire.switchSessionAgent(
                target.id,
                switchTo.agentId,
                text,
                opts,
                switchTo.summarize === true,
                attachments,
                refs,
                resolvedProvider,
                reqId,
              ),
            );
          },
        );
      },
      sendQueue: async (
        sessionId: string,
        text: string,
        attachments: AttachmentRecord[],
        refs: ContentRefItem[],
        requestId?: string,
      ): Promise<string | null> => {
        const target = this.target(sessionId);
        if (target === undefined) throw new Error('offline');
        const slash = sessionId.indexOf('/');
        const hostId = this.findSession(sessionId)?.hostId ?? (slash > 0 ? sessionId.substring(0, slash) : '');
        if (requestId !== undefined) {
          const update = await target.client.call(
            target.client.wire.queueText(target.id, text, attachments, refs, requestId),
          );
          return update.ack?.itemId ?? null;
        }
        return await this.sendOnce(
          hostId,
          'queue',
          target.id,
          [text, JSON.stringify(attachments), JSON.stringify(refs)],
          async (reqId: string): Promise<string | null> => {
            const update = await target.client.call(
              target.client.wire.queueText(target.id, text, attachments, refs, reqId),
            );
            return update.ack?.itemId ?? null;
          },
        );
      },
      sendNow: async (sessionId: string, itemId: string): Promise<void> => {
        const target = this.target(sessionId);
        if (target === undefined) throw new Error('offline');
        await this.sendNow(sessionId, target, itemId);
      },
      prepareDeny: (
        sessionId: string,
        requestId: string,
        text: string,
        attachments: AttachmentRecord[],
        refs: ContentRefItem[],
      ): (() => Promise<boolean>) | undefined => {
        const target = this.target(sessionId);
        if (target === undefined || !requestId) return undefined;
        const current = (): PermissionRequest | undefined =>
          waitingPermissionRequest(target.client.wire.thread(target.id)?.entries ?? []);
        const reject = current();
        if (reject === undefined || reject.requestId !== requestId) return undefined;
        const option = reject.options.find((opt) => opt.kind === 'reject_once') ??
          reject.options.find((opt) => opt.kind === 'reject_always') ??
          reject.options.find((opt) => opt.tone === 'danger');
        if (option === undefined) return undefined;
        const takesNote: boolean = option.takesNote === true && attachments.length === 0 && refs.length === 0;
        const before = permissionToVerify(reject, option.optionId);
        const stillOpen = (): boolean => this.isLive(sessionId) && this.sameSessionConnection(sessionId, target) &&
          before !== undefined && permissionToVerify(current(), option.optionId) === before;
        return async (): Promise<boolean> => {
          // A summary or an upload ahead of this response may outlive the request.
          if (!stillOpen()) throw new Error('Permission changed');
          await target.client.call(
            target.client.wire.respond(target.id, requestId, option.optionId, takesNote ? text : undefined),
            undefined, stillOpen, 'noReplay',
          );
          return takesNote;
        };
      },
      resyncSession: (sessionId: string): void => {
        if (this.activeSessionId !== sessionId) return;
        const snapshotOnly = this.readySession === sessionId;
        this.readySession = null;
        this.resyncAgain = true;
        this.resyncSeq = Math.max(this.resyncSeq ?? 0, 0);
        if (this.resyncTimer === -1) void this.loadSession(sessionId, snapshotOnly);
      },
      onStateChanged: (sessionId: string): void => {
        if (sessionId === this.activeSessionId) this.syncActiveDraftState(sessionId);
      },
    };
    return new SessionSendCoordinator(adapter);
  }

  private hydrateCoordDraft(id: string, draft: SessionDraft): void {
    if (this.coordDraftsLoaded.has(id) || this.drafts.isUnread(id)) return;
    this.coordDraftsLoaded.add(id);
    const switchTo = draft.switchTo ?? draft.held.find((item: HeldMessage): boolean => item.switchTo !== undefined)?.switchTo;
    if (switchTo !== undefined) this.switchDrafts.set(id, switchTo);
    for (const item of draft.held) {
      if (!this.coordHeldMeta.has(item.id) && (item.switchTo !== undefined || item.sent !== undefined)) {
        this.coordHeldMeta.set(item.id, { switchTo: item.switchTo, sent: item.sent });
      }
    }
  }

  private recoveredDraft(id: string, draft: SessionDraft): void {
    if (this.sessionIssues.get(id) === 'draft') this.clearIssue(id);
    this.showDraft(id, draft);
    const box = this.attachmentDrafts.get(id);
    if (id === this.newSessionDraftId && draft.attachmentHost && box && box.hostId !== draft.attachmentHost) {
      this.attachmentDrafts.delete(id);
      this.newTiles = [];
    }
    if (box && (!draft.attachmentHost || draft.attachmentHost === box.hostId)) {
      const missing = (draft.attachments ?? []).filter((file: AttachmentRecord): boolean =>
        !box.items.some((tile: DraftTile): boolean => tile.record?.id === file.id || tile.expired?.id === file.id));
      if (missing.length > 0) {
        box.items = box.items.concat(missing.map((file: AttachmentRecord): DraftTile => restoredTile(file, true)));
        if (id === this.newSessionDraftId) this.newTiles = box.items;
        this.restoreAttachments(id, box.hostId);
      }
    }
    if (id === this.newSessionDraftId) this.noteOtherDrafts(draft);
    this.tileWatchers.get(id)?.(draft.text);
    if (draft.held.length > 0 || draft.pending?.unsure) this.scheduleHeld(id);
  }

  /** A tap applies to the visible message and queue. Let the user see any recovered content first. */
  prepareDraftSend(id: string): boolean {
    const before = this.loadDraft(id);
    if (!this.drafts.isUnread(id)) return true;
    if (!this.drafts.retryRead(id)) return false;
    const after = this.loadDraft(id);
    return before.text === after.text && before.held.length === after.held.length &&
      sentMessage(before.text, before.attachments, before.refs) === sentMessage(after.text, after.attachments, after.refs) &&
      before.switchTo === after.switchTo && before.pending === after.pending;
  }

  private withHeldMeta(item: HeldMessage): AppHeldMessage {
    const meta = this.coordHeldMeta.get(item.id);
    const out: AppHeldMessage = { id: item.id, text: item.text };
    if (item.sending !== undefined) out.sending = item.sending;
    if (item.sendNow === true) out.sendNow = true;
    if (item.compactBeforeSend === true) out.compactBeforeSend = true;
    if (item.denyRequestId !== undefined) out.denyRequestId = item.denyRequestId;
    if (item.attachments !== undefined) out.attachments = item.attachments;
    if (item.refs !== undefined) out.refs = item.refs;
    if (item.send !== undefined) out.send = item.send;
    if (meta?.late !== undefined) out.late = meta.late;
    if (meta?.bubbleId !== undefined) out.bubbleId = meta.bubbleId;
    if (meta?.switchTo !== undefined) out.switchTo = meta.switchTo;
    if (meta?.sent !== undefined) out.sent = meta.sent;
    return out;
  }

  private toCoordDraft(id: string, draft: SessionDraft): CoordSessionDraft {
    const held: HeldMessage[] = draft.held.map((item: HeldMessage): HeldMessage => {
      const meta = this.coordHeldMeta.get(item.id);
      const out: HeldMessage = { id: item.id, text: item.text };
      if (item.sending !== undefined) out.sending = item.sending;
      if (item.sendNow === true) out.sendNow = true;
      if (item.compactBeforeSend === true) out.compactBeforeSend = true;
      if (item.denyRequestId !== undefined) out.denyRequestId = item.denyRequestId;
      if (item.attachments !== undefined) out.attachments = item.attachments;
      if (item.refs !== undefined) out.refs = item.refs;
      if (item.send !== undefined) out.send = item.send;
      if (meta?.late !== undefined) out.late = meta.late;
      if (meta?.bubbleId !== undefined) out.bubbleId = meta.bubbleId;
      if (meta?.switchTo !== undefined) out.switchTo = meta.switchTo;
      if (meta?.sent !== undefined) out.sent = meta.sent;
      return out;
    });
    const out: CoordSessionDraft = { text: draft.text, held };
    if (draft.attachments !== undefined) out.attachments = draft.attachments;
    if (draft.attachmentHost !== undefined) out.attachmentHost = draft.attachmentHost;
    const switchTo = this.switchDrafts.get(id);
    if (switchTo !== undefined) out.switchTo = switchTo;
    return out;
  }

  private fromCoordDraft(id: string, coord: CoordSessionDraft): SessionDraft {
    if (coord.switchTo !== undefined) this.switchDrafts.set(id, coord.switchTo);
    else this.switchDrafts.delete(id);
    const current = this.drafts.load(id);
    const liveIds: Set<string> = new Set();
    const held: AppHeldMessage[] = coord.held.map((item: HeldMessage): AppHeldMessage => {
      liveIds.add(item.id);
      if (item.late !== undefined || item.bubbleId !== undefined || item.switchTo !== undefined || item.sent !== undefined) {
        const meta: CoordHeldMeta = {};
        if (item.late !== undefined) meta.late = item.late;
        if (item.bubbleId !== undefined) meta.bubbleId = item.bubbleId;
        if (item.switchTo !== undefined) meta.switchTo = item.switchTo;
        if (item.sent !== undefined) meta.sent = item.sent;
        this.coordHeldMeta.set(item.id, meta);
      } else {
        this.coordHeldMeta.delete(item.id);
      }
      const out: AppHeldMessage = { id: item.id, text: item.text };
      if (item.sending !== undefined) out.sending = item.sending;
      if (item.sendNow === true) out.sendNow = true;
      if (item.compactBeforeSend === true) out.compactBeforeSend = true;
      if (item.denyRequestId !== undefined) out.denyRequestId = item.denyRequestId;
      if (item.attachments !== undefined) out.attachments = item.attachments;
      if (item.refs !== undefined) out.refs = item.refs;
      if (item.switchTo !== undefined) out.switchTo = item.switchTo;
      if (item.sent !== undefined) out.sent = item.sent;
      if (item.send !== undefined) out.send = item.send;
      return out;
    });
    for (let i = 0; i < current.held.length; i++) {
      if (!liveIds.has(current.held[i].id)) this.coordHeldMeta.delete(current.held[i].id);
    }
    const next: SessionDraft = { text: coord.text, held };
    if (coord.attachments !== undefined) next.attachments = coord.attachments;
    if (coord.attachmentHost !== undefined) next.attachmentHost = coord.attachmentHost;
    if (current.refs !== undefined) next.refs = current.refs;
    if (current.options !== undefined) next.options = current.options;
    if (current.pending !== undefined) next.pending = current.pending;
    if (current.outgoing !== undefined) next.outgoing = current.outgoing;
    if (current.movedBotVersion !== undefined) next.movedBotVersion = current.movedBotVersion;
    if (coord.switchTo !== undefined) next.switchTo = coord.switchTo;
    return next;
  }

  private syncActiveDraftState(id: string): void {
    this.showDraft(id, this.loadDraft(id));
  }

  private loadDraft(id: string): SessionDraft {
    this.knownDraftIds.add(id);
    const draft = this.drafts.load(id);
    this.hydrateCoordDraft(id, draft);
    return draft;
  }

  newSessionText(changed?: (recoveredText?: string) => void): string {
    const id = this.newSessionDraftId;
    // Reopening the editor (including after unlock) is a fresh chance to read a cached failure.
    if (changed && this.drafts.isUnread(id)) this.drafts.retryRead(id);
    const draft = this.loadDraft(id);
    if (changed) this.tileWatchers.set(id, changed);
    return draft.text;
  }

  private async retireNewDraft(id: string, hostId: string, version: number): Promise<void> {
    if (this.drafts.retireSubmission(id, hostId, version)) this.tileWatchers.get(id)?.('');
    await this.persistDraft(id);
  }

  private noteOtherDrafts(draft: SessionDraft): void {
    const others = draft.otherDrafts?.filter((other: SessionDraft): boolean => !!other.attachments?.length) ?? [];
    if (!others.length) return;
    const names = others.map((other: SessionDraft): string =>
      this.hosts.find((host: HostSummary): boolean => host.id === other.attachmentHost)?.name ?? other.attachmentHost ?? '');
    this.showToast(this.shareCopy().draftOnOtherComputer.replace('{host}', names.join(', ')));
  }

  private draftUploadHost(id: string): string | undefined {
    const box = this.attachmentDrafts.get(id);
    if (!box) return undefined;
    const uploading = box.items.some((tile: DraftTile): boolean =>
      tile.record === undefined && tile.error === undefined);
    return uploading ? box.hostId : undefined;
  }

  /** Keep the current target until the upload has a record that can move with its draft. */
  blockingNewDraftUpload(hostId: string): DraftOptions | undefined {
    const key = this.newSessionDraftId;
    const uploadHost = this.draftUploadHost(key);
    if (!uploadHost || uploadHost === hostId) return undefined;
    this.showToast(this.shareCopy().draftUploading);
    const options = this.loadDraft(key).options;
    return options?.hostId === uploadHost ? options : { hostId: uploadHost };
  }

  /** Undefined means the switch was blocked, false means it needed no draft restoration. */
  selectNewDraftHost(hostId: string, userInitiated: boolean, opening: boolean): boolean | undefined {
    if (this.blockingNewDraftUpload(hostId)) return undefined;
    const key = this.newSessionDraftId;
    const restored = this.drafts.selectHost(key, hostId, userInitiated);
    if (opening) this.noteOtherDrafts(this.loadDraft(key));
    const old = this.attachmentDrafts.get(key);
    if (!restored && (!old || old.hostId === hostId)) return false;
    old?.releaseTiles(old.items);
    this.attachmentDrafts.delete(key);
    this.newTiles = [];
    return restored;
  }

  newSessionDraftHost(attachmentsOnly: boolean = false): string | undefined {
    const key = this.newSessionDraftId;
    const box = this.attachmentDrafts.get(key);
    if (box && box.items.length > 0) return box.hostId;
    const state = this.loadDraft(key);
    if (attachmentsOnly) return state.attachments?.length ? state.attachmentHost : undefined;
    // An empty editor binds edits immediately, but has nothing to reopen on that computer.
    if (boxIsEmpty(state)) return undefined;
    return state.attachmentHost || state.options?.hostId;
  }

  flushDraft(id: string): void { this.drafts.flush(id); }

  /** What a session's text area reports. Ignored unless the session is open: see ComposerDrafts.type. */
  typeDraft(id: string, text: string): void {
    this.showDraft(id, this.drafts.type(id, text));
  }

  setDraftRefs(id: string, refs: ContentRefItem[]): void { this.changeDraft(id, { refs }); }

  setDraftOptions(id: string, options: DraftOptions | undefined): void {
    if (JSON.stringify(this.loadDraft(id).options) === JSON.stringify(options)) return;
    this.changeDraft(id, { options });
  }

  /** Whether the message in this draft went out and no answer came. */
  draftIsUnsure(id: string): boolean { return this.loadDraft(id).pending?.unsure === true; }

  draftOptions(id: string): DraftOptions | undefined {
    const uploadHost = id === this.newSessionDraftId ? this.draftUploadHost(id) : undefined;
    return this.drafts.restoreOptions(id, uploadHost);
  }

  draftText(id: string): string { return this.loadDraft(id).text; }

  /** An identical retyped message is a new draft, even if the receipt arrives on another page. */
  draftGuard(id: string): () => boolean {
    const submitted = this.loadDraft(id);
    return (): boolean => this.loadDraft(id) === submitted;
  }

  /** The attachments of a draft that belongs to no session yet, for the page that shows them. */
  openDraftBox(id: string, hostId: string, changed: (recoveredText?: string) => void,
    beforeReceipt?: () => void): AttachmentDraft {
    this.tileWatchers.set(id, changed);
    if (beforeReceipt) this.beforeFirstReceipt.set(id, beforeReceipt);
    const box = this.attachmentBox(id, hostId);
    if (id.startsWith(NEW_SESSION_DRAFT + ':')) box.setContentDigestEnabled(true);
    this.restoreAttachments(id, hostId);
    return box;
  }

  closeDraftBox(id: string, changed: (recoveredText?: string) => void): void {
    this.drafts.flush(id);
    if (this.tileWatchers.get(id) === changed) {
      this.tileWatchers.delete(id);
      this.beforeFirstReceipt.delete(id);
      if (id.startsWith(NEW_SESSION_DRAFT + ':')) {
        this.attachmentDrafts.get(id)?.setContentDigestEnabled(false);
      }
    }
  }

  canUpload(hostId: string): boolean {
    return (this.demoHosts.has(hostId) || this.connections.get(hostId)?.carriesBytes === true) && this.hostOnline(hostId);
  }

  private clientFor(hostId: string): HostSessions {
    const client = this.clients.get(hostId);
    if (client === undefined) throw new Error('offline');
    return client;
  }

  private attachmentOwner(hostId: string): string {
    return JSON.stringify([this.hostPairingKey(hostId), accountSession.sessionGeneration, accountSession.state.status,
      accountSession.state.reading?.account.id, this.savedHosts.get(hostId)?.account]);
  }

  private discardAttachment(hostId: string, id: string): void {
    let unused = this.unusedAttachments.get(hostId);
    if (unused === undefined) {
      unused = new Map<string, string>();
      this.unusedAttachments.set(hostId, unused);
    }
    unused.set(id, this.attachmentOwner(hostId));
    this.releaseAttachments(hostId);
  }

  private resumeAttachmentCleanup(): void {
    for (const id of this.unusedAttachments.keys()) this.releaseAttachments(id);
  }

  private releaseAttachments(hostId: string): void {
    const client = this.clients.get(hostId);
    const unused = this.unusedAttachments.get(hostId);
    if (!unused || !unused.size || !this.foreground || this.isAppLocked() || !this.canUpload(hostId) || !client) return;
    unused.forEach((owner: string, id: string): void => {
      unused.delete(id);
      const current = (): boolean => owner === this.attachmentOwner(hostId);
      if (!current()) return;
      const locks = securityLock.lockCount;
      void client.call(client.wire.removeAttachment(id), undefined, current).catch((error: Error): void => {
        if (!current()) return;
        unused.set(id, owner);
        // Unlock can precede the rejection of a queued request.
        if (locks !== securityLock.lockCount && (isUnsentHostRequest(error) || error instanceof HostRequestNotStarted)) {
          this.releaseAttachments(hostId);
        }
      });
    });
  }

  makeAttachmentDraft(hostId: string, saved: AttachmentRecord[], changed: () => void,
    current?: () => boolean): AttachmentDraft {
    const owner = this.attachmentOwner(hostId);
    return new AttachmentDraft(hostId, saved, {
      add: async (name: string, data: UploadData): Promise<AttachmentRecord> => {
        const client = this.clientFor(hostId);
        if (current && !current()) throw new Error('stale');
        if (current) {
          const attachment = await this.uploadShareAttachment(client, name, data, this.shareUploadGate(hostId),
            current, this.shareCopy().shareUploadUnconfirmed);
          if (!current()) throw new Error('stale');
          return attachment;
        }
        const result = await client.call(client.wire.addAttachment(name, data.mimeType, data.thumb), data.bytes);
        if (result.attachment === undefined) throw new Error('Invalid attachment response');
        return result.attachment;
      },
      remove: (recordId: string): void => {
        if (owner === this.attachmentOwner(hostId) && (!current || current())) this.discardAttachment(hostId, recordId);
      },
      held: async (ids: string[]): Promise<string[]> => {
        const client = this.clientFor(hostId);
        const result = await client.call(client.wire.heldAttachments(ids), undefined, current);
        if (current && !current()) throw new Error('stale');
        if (result.heldAttachments === undefined) throw new Error('Invalid held attachments');
        return result.heldAttachments;
      },
      releaseLocalUri: (uri: string): void => {
        void releaseCameraCapture(uri).catch((): void => {});
      },
    }, changed);
  }

  private attachmentBox(id: string, hostId: string): AttachmentDraft {
    const existing = this.attachmentDrafts.get(id);
    if (existing?.hostId === hostId) return existing;
    const state = this.loadDraft(id);
    if (existing) {
      for (const tile of existing.items) existing.remove(tile.key);
    } else if (state.attachmentHost && state.attachmentHost !== hostId) {
      for (const record of state.attachments ?? []) this.discardAttachment(state.attachmentHost, record.id);
    }
    const saved = state.attachmentHost === undefined || state.attachmentHost === hostId ? state.attachments ?? [] : [];
    const ordinary = id.startsWith(NEW_SESSION_DRAFT_PREFIX);
    const current = id.startsWith(NEW_SESSION_DRAFT + ':')
      ? (): boolean => this.attachmentDrafts.get(id) === box && this.sharedBoxCurrent(id, hostId) : undefined;
    const box: AttachmentDraft = this.makeAttachmentDraft(hostId, saved, (): void => {
      if (this.attachmentDrafts.get(id) !== box || (current && !current())) return;
      if (id === this.activeSessionId) this.activeTiles = box.items;
      if (ordinary && id === this.newSessionDraftId) this.newTiles = box.items;
      const expired = current ? box.items.flatMap((tile: DraftTile): string[] => tile.expired ? [tile.expired.id] : []) : [];
      this.changeDraft(id, { attachments: box.records(current !== undefined), attachmentHost: hostId,
        expiredFileIds: expired.length ? expired : undefined });
      this.tileWatchers.get(id)?.();
    }, current);
    if (current && state.expiredFileIds) box.restoreExpired(state.expiredFileIds);
    this.attachmentDrafts.set(id, box);
    if (id === this.activeSessionId) this.activeTiles = box.items;
    if (ordinary && id === this.newSessionDraftId) this.newTiles = box.items;
    if (state.attachmentHost && state.attachmentHost !== hostId) {
      this.updateDraft(id, withSessionChanges(state, { attachments: [], attachmentHost: hostId }));
      void this.persistDraft(id);
    }
    return box;
  }

  restoreAttachments(id: string, hostId: string): void {
    const box = this.attachmentBox(id, hostId);
    if (id === this.activeSessionId) this.activeTiles = box.items;
    if (this.canUpload(hostId)) void box.confirm().catch((): void => { this.issue(id, 'draft'); });
  }

  async pickFiles(id: string, hostId: string, source: AttachmentSource, context: common.UIAbilityContext,
    language: AppLanguage): Promise<void> {
    if (!this.canUpload(hostId) || !this.sharedBoxCurrent(id, hostId)) return;
    const box = this.attachmentBox(id, hostId);
    await this.pickDraftFiles(box, source, context, language, (): boolean =>
      this.attachmentDrafts.get(id) === box && this.sharedBoxCurrent(id, hostId));
  }

  async pickDraftFiles(box: AttachmentDraft, source: AttachmentSource, context: common.UIAbilityContext,
    language: AppLanguage, current: () => boolean): Promise<void> {
    if (box.room === 0) return;
    const uris = await pickAttachments(source, box.room, context);
    const retained = new Set<string>();
    try {
      if (!current()) return;
      await Promise.all(uris.slice(0, box.room).map((uri: string): Promise<void> => {
        const name = source === 'files' ? attachmentName(uri) : box.nextName(language === 'en' ? 'Image' : '图片');
        const localUri = isImageAttachment(uri, source) ? uri : undefined;
        if (localUri !== undefined) retained.add(localUri);
        return box.add({ key: util.generateRandomUUID(), name, localUri }, (): Promise<UploadData> => prepareAttachment(uri, source));
      }));
    } finally {
      if (source === 'camera') {
        for (const uri of uris) {
          if (!retained.has(uri)) await releaseCameraCapture(uri);
        }
      }
    }
  }

  attachPaste(id: string, hostId: string, text: string, language: AppLanguage): boolean {
    if (!this.canUpload(hostId) || !this.sharedBoxCurrent(id, hostId)) return false;
    const box = this.attachmentBox(id, hostId);
    if (box.room === 0) return false;
    const name = box.nextName(language === 'en' ? 'Pasted text' : '粘贴的文本');
    void box.add({ key: util.generateRandomUUID(), name, pasted: text }, async (): Promise<UploadData> => {
      return { bytes: utf8Encode(text), mimeType: 'text/plain', thumb: null };
    });
    return true;
  }

  async readDraftImage(draftId: string, hostId: string, id: string, open: () => boolean,
    transient?: AttachmentDraft): Promise<string | undefined> {
    const box = transient ?? this.attachmentDrafts.get(draftId);
    if (!box || !hostId || hostId !== box.hostId || !id) return undefined;
    const record = box.items.find((item: DraftTile): boolean => item.record?.id === id && !item.error)?.record;
    if (record?.type !== 'image') return undefined;
    const generation = this.hostConnectionGeneration(hostId);
    const current = (): boolean => open() && generation === this.hostConnectionGeneration(hostId) &&
      this.sharedBoxCurrent(draftId, hostId) &&
      box.items.some((item: DraftTile): boolean => item.record === record && !item.error) &&
      (transient !== undefined ? draftId.startsWith(hostId + '/') :
        this.attachmentDrafts.get(draftId) === box && (draftId.startsWith(NEW_SESSION_DRAFT_PREFIX) ||
          draftId.startsWith(NEW_SESSION_DRAFT + ':')
          ? this.loadDraft(draftId).attachmentHost === hostId
          : draftId.startsWith(hostId + '/') && (this.activeSessionId === draftId || this.tileWatchers.has(draftId))));
    if (!current()) return undefined;
    const cache = this.deviceCache?.pictures?.of(hostId);
    const revision = cache?.clearingRevision ?? 0;
    const kept = await cache?.attached(id);
    if (!current()) return undefined;
    if (kept) return kept;
    const client = this.clients.get(hostId);
    const online = (): boolean => current() && this.clients.get(hostId) === client && this.hostOnline(hostId);
    if (!client || !online() || this.draftImageUnsupported[hostId]) return undefined;
    const key = JSON.stringify([hostId, id]);
    let read = this.draftImageReads.get(key);
    if (!read || !read.current()) {
      read = { current: online, result: client.call(client.wire.readAttachment(id), undefined, online) };
      this.draftImageReads.set(key, read);
    }
    try {
      const picture = (await read.result).draftImage;
      if (!online() || !picture || (record.mimeType && record.mimeType !== picture.mimeType) ||
        (record.size != null && record.size !== picture.bytes.length)) return undefined;
      if (this.draftImageReads.get(key) === read) cache?.keepAttached(picture.bytes, picture.mimeType, id, revision);
      return picture.dataUrl;
    } catch (error) {
      if (online() && this.isMethodUnavailable(error)) {
        this.draftImageUnsupported = recordSet(this.draftImageUnsupported, hostId, true);
      }
      return undefined;
    } finally {
      if (this.draftImageReads.get(key) === read) this.draftImageReads.delete(key);
    }
  }

  removeAttachment(id: string, key: string): void { this.attachmentDrafts.get(id)?.remove(key); }

  /** Use the key captured when recording began, including when another page is already open. */
  readonly keepVoice = (original: VoiceDraft, text: string): void => {
    const id = original.id;
    // A removal leaves an empty placeholder in the cache. Never revive it, even for an empty recording base.
    if (!id || !this.knownDraftIds.has(id)) return;
    const host = id.startsWith(NEW_SESSION_DRAFT_PREFIX) ? original.target : undefined;
    if (!this.drafts.keepVoice(id, original.storedText ?? original.text, text, host, original.caret)) return;
    this.syncActiveDraftState(id);
    this.tileWatchers.get(id)?.(this.drafts.load(id).text);
  };

  setDraft(id: string, text: string): void {
    if (this.loadDraft(id).text !== text) this.changeDraft(id, { text });
  }

  private changeDraft(id: string, changes: Partial<SessionDraft>): void {
    const next = this.drafts.change(id, changes);
    this.showDraft(id, next);
    this.noteUnsure(id, next);
  }

  /** Adds to what the user already wrote there instead of replacing it. */
  addToDraft(id: string, text: string): void {
    const current = this.loadDraft(id).text;
    if (!current.includes(text)) this.setDraft(id, joinDraftText(current, text));
  }

  private updateDraft(id: string, draft: SessionDraft): void {
    this.loadDraft(id);
    this.drafts.replace(id, draft);
    this.showDraft(id, draft);
    this.noteUnsure(id, draft);
  }

  private showDraft(id: string, draft: SessionDraft): void {
    this.knownDraftIds.add(id);
    this.hydrateCoordDraft(id, draft);
    if (id !== this.activeSessionId) return;
    this.activeDraft.text = draft.text;
    this.activeDraft.held = draft.held.map((item: HeldMessage): AppHeldMessage => this.withHeldMeta(item));
    this.activeDraft.refs = draft.refs ?? [];
    const switchTo = this.switchDrafts.get(id);
    this.activeDraft.switchAgentId = switchTo?.agentId ?? '';
    this.activeDraft.switchSummarize = switchTo?.summarize === true;
    this.activeDraft.handingOver = this.sendCoordinator.isHandingOver(id);
    this.activeDraft.switchTaken = this.sendCoordinator.isSwitchTaken(id);
    this.activeDraft.switched = this.sendCoordinator.isSwitched(id);
  }

  private persistDraft(id: string): Promise<boolean> { return this.drafts.save(id); }

  /**
   * Takes the message from its box and saves it, in one write, until its answer comes. The same
   * message sent again after one without an answer is the same send, which the computer runs once.
   */
  startSend(id: string, scope: string, text: string, attachments: AttachmentRecord[], refs: ContentRefItem[],
    options: string = ''): HeldMessage {
    const draft = this.loadDraft(id);
    const fromBox = draft.text.trim() === text.trim();
    const send = nextSend(fromBox ? draft.pending : undefined, scope, sentMessage(text, attachments, refs), options, (): string => util.generateRandomUUID());
    const item: HeldMessage = { id: util.generateRandomUUID(), text, attachments, refs, send };
    this.updateDraft(id, withSessionChanges(draft, {
      text: fromBox ? '' : draft.text, pending: fromBox ? undefined : draft.pending, attachments: [],
      refs: refs.length > 0 ? [] : draft.refs, outgoing: (draft.outgoing ?? []).concat([item]) }));
    void this.persistDraft(id);
    return item;
  }

  /** The message got an answer, or goes on from another place. */
  endSend(id: string, item: HeldMessage): void {
    const draft = this.loadDraft(id);
    this.updateDraft(id, withSessionChanges(draft, {
      outgoing: draft.outgoing?.filter((sent: HeldMessage): boolean => sent.id !== item.id) }));
    void this.persistDraft(id);
  }

  /**
   * Keeps a message that may have arrived, under its own `requestId`: back in the box, or in the
   * outbox when something else was written meanwhile. False when it did not run, or fits neither.
   */
  keepUnanswered(id: string, item: HeldMessage, error: Error, text: string, box?: AttachmentDraft | null,
    tiles: DraftTile[] = []): boolean {
    const pending = item.send === undefined ? undefined : afterFailure(item.send, error);
    const first = isFirstBotSend(id, pending);
    // Persist the transition from outgoing to pending together. Neither write may lose the request.
    if (!first) this.endSend(id, item);
    if (pending === undefined) return false;
    const draft = this.loadDraft(id);
    if (boxIsEmpty(draft) || first) {
      // A first message has start options and cannot go in a session's outbox.
      // Keep its request even when the user has started writing the next message.
      if (first && text.length > 0 && draft.text.length > 0) {
        pending.firstFollowUp = draft.text;
        text = `${text}\n\n${draft.text}`;
      }
      box?.putBack(tiles);
      const outgoing = first ? draft.outgoing?.filter((sent: HeldMessage): boolean => sent.id !== item.id) : draft.outgoing;
      this.changeDraft(id, { text: text || draft.text, refs: item.refs ?? [], pending, outgoing });
      void this.persistDraft(id);
      this.checkPendingSend(id);
      return true;
    }
    if (!canHold(item)) return false;
    this.updateDraft(id, withSessionChanges(draft, {
      held: [withSessionChanges(item, { send: pending })].concat(draft.held) }));
    void this.persistDraft(id);
    this.scheduleHeld(id);
    return true;
  }

  async checkSend(hostId: string, scope: string, requestId: string, current?: () => boolean,
    requireFinal: boolean = false): Promise<boolean> {
    const client = this.clientFor(hostId);
    if (!this.hostOnline(hostId)) throw new Error('offline');
    const update = await client.call(client.wire.checkSend(scope, requestId), undefined, current, current ? 'noReplay' : undefined);
    const answer = update.result as Record<string, Object> | null | undefined;
    if (typeof answer?.['sent'] !== 'boolean') {
      // A malformed reply cannot authorize a manual retry on an older host.
      if (requireFinal) throw new HostResponseError('invalid_message');
      throw new HostCallError('unknown_method', 'Unknown method');
    }
    // Only a final negative receipt lets a changed batch replace its request id.
    if (requireFinal && answer['sent'] === false && answer['pending'] === true) throw new Error('pending');
    return answer['sent'] === true;
  }

  firstDraftKey(id: string): string {
    const account = accountSession.state;
    const owner = account.status === 'signedIn' ? account.reading?.account.id : undefined;
    return this.drafts.firstDraftKey(id, newSessionDraftKey(currentHostStorageScope(), owner));
  }

  /** A reconnect can still confirm the same request. A different account or pairing cannot. */
  firstSendGuard(hostId: string): () => boolean {
    const owner = this.attachmentOwner(hostId);
    return (): boolean => this.attachmentOwner(hostId) === owner;
  }

  /** Asks whether the message in a draft arrived, retiring only what was sent. */
  checkPendingSend(id: string): void {
    const send = this.loadDraft(id).pending;
    if (send?.unsure !== true) return;
    const turn = (this.sendChecks.get(id) ?? 0) + 1;
    this.sendChecks.set(id, turn);
    const hostId = id.split('/')[0];
    const owner = isFirstBotSend(id, send) ? this.firstSendGuard(hostId) : undefined;
    const pending = (): boolean => (!owner || owner()) && this.loadDraft(id).pending?.requestId === send.requestId;
    const current = (): boolean => this.sendChecks.get(id) === turn && pending();
    const accept = owner ? pending : current;
    void confirmSend(send, (scope: string, requestId: string): Promise<boolean> =>
      this.checkSend(hostId, scope, requestId, owner), current, undefined, accept)
      .then((arrived: boolean): void => { if (arrived && accept()) this.sendArrived(id); });
  }

  /** The original call can still succeed after the button timed out and restored its draft. */
  firstSendAnswered(id: string, item: HeldMessage): void {
    // A timeout already retired the outgoing item. Do not invalidate a transfer started by a check.
    const draft = this.loadDraft(id);
    if (draft.outgoing?.some((sent: HeldMessage): boolean => sent.id === item.id)) this.endSend(id, item);
    if (item.send && draft.pending?.requestId === item.send.requestId) this.sendArrived(id);
  }

  /** What was written since is another message, and stays. */
  private sendArrived(id: string): void {
    // Capture speech against the original text before retiring the prefix or moving the draft.
    this.beforeFirstReceipt.get(id)?.();
    const draft = this.loadDraft(id);
    const delivered = firstBotDelivery(id, draft);
    if (delivered) {
      const box = this.attachmentDrafts.get(id);
      const sent = (tile: DraftTile): boolean => delivered.fileIds.includes(tile.record?.id ?? tile.expired?.id ?? '');
      if (box && box.items.some(sent)) {
        const tiles = box.take();
        box.releaseTiles(tiles.filter(sent));
        box.putBack(tiles.filter((tile: DraftTile): boolean => !sent(tile)));
      }
      const attachments = draft.attachments?.filter((file: AttachmentRecord): boolean => !delivered.fileIds.includes(file.id));
      this.changeDraft(id, { text: delivered.remainingText, attachments, pending: undefined });
    } else if (boxIsUnedited(draft)) {
      this.attachmentDrafts.get(id)?.take();
      this.changeDraft(id, { text: '', attachments: [], refs: [], options: undefined, pending: undefined });
    } else this.changeDraft(id, { pending: undefined });
    void this.persistDraft(id);
    this.tileWatchers.get(id)?.();
  }

  /** The user chose another option for the session: the message in its box is a new send with it. */
  private sendOptionsChanged(id: string): void {
    const pending = this.loadDraft(id).pending;
    if (pending !== undefined) this.changeDraft(id, { pending: withOtherOptions(pending) });
  }

  /** Sends once from a place without a draft; see `SendOnce.send`. */
  sendOnce<T>(hostId: string, place: string, to: string, sent: string[], send: (requestId: string) => Promise<T>,
    arrived?: () => void): Promise<T> {
    let once = this.sendOnces.get(hostId);
    if (once === undefined) {
      once = new SendOnce((scope: string, requestId: string): Promise<boolean> => this.checkSend(hostId, scope, requestId),
        (): string => util.generateRandomUUID());
      this.sendOnces.set(hostId, once);
    }
    return once.send(place, to, sent, send, arrived);
  }

  /** Why a message was not sent, or that nobody knows. */
  sendFailureWords(hostId: string, error: Error, language: AppLanguage): string {
    if (!mayHaveArrived(error)) return friendlyErrorWords(error, language);
    const name = this.hosts.find((host: HostSummary): boolean => host.id === hostId)?.name ?? '';
    return sessionStrings(language).maybeArrived.replace('{host}', name);
  }

  private putBack(
    id: string,
    text: string,
    attachments: AttachmentRecord[] = [],
    refs: ContentRefItem[] = [],
    switchTo?: SessionSwitchPick,
  ): void {
    if (attachments.length > 0) {
      const hostId = this.findSession(id)?.hostId ?? id.split('/')[0];
      const box = this.attachmentBox(id, hostId);
      box.putBack(attachments.map((record: AttachmentRecord): DraftTile => restoredTile(record, false)));
    }
    if (refs.length > 0) this.setDraftRefs(id, withRefs(refs, this.loadDraft(id).refs ?? []));
    const current = this.loadDraft(id);
    const mergedText = current.text.length > 0 && text.length > 0 ? `${text}\n\n${current.text}` : text || current.text;
    if (switchTo !== undefined && !this.switchDrafts.has(id)) {
      this.switchDrafts.set(id, switchTo);
    }
    const nextDraft: SessionDraft = withSessionChanges(current, { text: mergedText });
    const activeSwitch = this.switchDrafts.get(id);
    if (activeSwitch !== undefined) nextDraft.switchTo = activeSwitch;
    this.updateDraft(id, nextDraft);
    void this.persistDraft(id);
  }

  private async queueHeld(sessionId: string, message: string, attachments: AttachmentRecord[],
    refs: ContentRefItem[], send?: PendingSend): Promise<boolean> {
    const state = this.loadDraft(sessionId);
    const item: HeldMessage = { id: util.generateRandomUUID(), text: message, attachments, refs, send };
    this.updateDraft(sessionId, withSessionChanges(state, { held: state.held.concat([item]) }));
    if (!await this.persistDraft(sessionId)) {
      const current = this.loadDraft(sessionId);
      this.updateDraft(sessionId, withSessionChanges(current, { held: current.held.filter((held: HeldMessage): boolean => held.id !== item.id) }));
      this.putBack(sessionId, message, attachments, refs);
      return false;
    }
    return true;
  }

  /** A removed blank chat may be followed by another with the same key. */
  discardClosedBotDraft(id: string, box: AttachmentDraft): void {
    if (this.attachmentDrafts.get(id) === box) this.discardSessionDraft(id);
  }

  private discardSessionDraft(fullSessionId: string, removingHost: boolean = false): void {
    this.botDraftClaims.delete(fullSessionId);
    const draft = this.loadDraft(fullSessionId);
    const hostId = draft.attachmentHost ?? fullSessionId.substring(0, fullSessionId.indexOf('/'));
    const attachmentsByHost: Map<string, Set<string>> = new Map();
    const addAttachment = (attachmentHost: string, attachmentId: string): void => {
      const attachments = attachmentsByHost.get(attachmentHost) ?? new Set<string>();
      attachments.add(attachmentId);
      attachmentsByHost.set(attachmentHost, attachments);
    };
    for (const attachment of draft.attachments ?? []) addAttachment(hostId, attachment.id);
    for (const held of draft.held) {
      for (const attachment of held.attachments ?? []) addAttachment(hostId, attachment.id);
    }
    const box = this.attachmentDrafts.get(fullSessionId);
    if (box !== undefined) {
      for (const item of box.items) if (item.record !== undefined) addAttachment(box.hostId, item.record.id);
    }
    attachmentsByHost.forEach((attachments: Set<string>, attachmentHost: string): void => {
      const pictures = this.deviceCache?.pictures?.of(attachmentHost);
      attachments.forEach((attachmentId: string): void => pictures?.removed(attachmentId));
    });
    if (box !== undefined) {
      box.releaseTiles(box.items);
      this.attachmentDrafts.delete(fullSessionId);
    }
    this.sendCoordinator.discardSession(fullSessionId);
    clearGenUiDraftsForSession(fullSessionId);
    for (let i = 0; i < draft.held.length; i++) {
      this.coordHeldMeta.delete(draft.held[i].id);
    }
    this.switchDrafts.delete(fullSessionId);
    this.knownDraftIds.delete(fullSessionId);
    this.coordDraftsLoaded.delete(fullSessionId);
    if (!removingHost) void this.drafts.discard(fullSessionId);
    this.dropSessionBlobs(`${fullSessionId}:`);
    this.sessionIssues.delete(fullSessionId);
    if (fullSessionId === this.activeSessionId) {
      this.activeDraft.text = '';
      this.activeDraft.held = [];
      this.activeDraft.refs = [];
      this.activeDraft.switchAgentId = '';
      this.activeDraft.switchSummarize = false;
      this.activeDraft.handingOver = false;
      this.activeDraft.switchTaken = false;
      this.activeDraft.switched = false;
      this.activeTiles = [];
      this.sessionIssue = '';
    }
  }

  private releaseHostDrafts(hostId: string): void {
    for (const edit of this.roleDrafts.get(hostId) ?? []) {
      edit.editor.close();
      edit.notify = undefined;
    }
    this.roleDrafts.delete(hostId);
    const prefix = hostId + '/';
    this.sendCoordinator.discardHost(hostId);
    clearGenUiDraftsForHost(hostId);
    // Release live state here. The storage queue also removes chats and backups never opened.
    for (const id of Array.from(this.knownDraftIds)) {
      if (id.startsWith(prefix)) this.discardSessionDraft(id, true);
    }
  }

  private discardHostDrafts(hostId: string): Promise<void> {
    this.releaseHostDrafts(hostId);
    return this.drafts.discardPrefix(hostId + '/');
  }

  restoreHeld(id: string, itemId: string): void {
    const item = this.loadDraft(id).held.find((entry: HeldMessage): boolean => entry.id === itemId);
    if (!item || item.sending === true || (item.denyRequestId === undefined && !item.send?.needsReview)) return;
    this.dropHeld(id, itemId);
    this.coordHeldMeta.delete(itemId);
    this.putBack(id, item.text, item.attachments, item.refs, item.switchTo);
    if (!this.drafts.isUnread(id)) this.issue(id, 'delivery');
  }

  async removeHeld(id: string, itemId: string): Promise<void> {
    const removed = await this.sendCoordinator.removeHeld(id, itemId);
    if (removed !== undefined) {
      for (const record of removed.attachments ?? []) this.discardAttachment(id.split('/')[0], record.id);
    }
  }

  private scheduleHeld(id: string, delay: number = 1000): void {
    if (id !== this.activeSessionId || !this.foreground || !this.prepareDraftSend(id)) return;
    this.checkPendingSend(id);
    if (this.loadDraft(id).held.length === 0) return;
    clearTimeout(this.heldTimer);
    this.heldTimer = setTimeout((): void => { void this.flushHeld(id); }, delay);
  }

  private changeHeld(id: string, itemId: string, changes: Partial<HeldMessage>): void {
    const draft = this.loadDraft(id);
    this.updateDraft(id, withSessionChanges(draft, { held: draft.held.map((item: HeldMessage): HeldMessage =>
      item.id === itemId ? withSessionChanges(item, changes) : item) }));
  }

  private dropHeld(id: string, itemId: string): void {
    const draft = this.loadDraft(id);
    this.updateDraft(id, withSessionChanges(draft, {
      held: draft.held.filter((item: HeldMessage): boolean => item.id !== itemId) }));
  }

  /** Whether a held message that got no answer before had arrived. Throws when the computer cannot say. */
  private async heldArrived(id: string, item: HeldMessage): Promise<boolean> {
    if (item.send?.unsure !== true) return false;
    return await this.checkSend(id.split('/')[0], item.send.scope, item.send.requestId);
  }

  private async flushHeld(id: string): Promise<void> {
    if (this.activeSessionId !== id || !this.isLive(id) || !this.foreground) return;
    clearTimeout(this.heldTimer);
    if (!this.prepareDraftSend(id)) return;
    await this.sendCoordinator.flushHeld(id);
  }

  async sendMessage(
    sessionId: string,
    text: string,
    action: 'send' | 'now' | 'deny' = 'send',
    refs: ContentRefItem[] = [],
    fromDraft: boolean = false,
    compactBeforeSend: boolean = false,
    denyRequestId?: string,
  ): Promise<boolean> {
    if (!this.prepareDraftSend(sessionId)) return false;
    const box = this.attachmentDrafts.get(sessionId);
    if (box?.ready === false) return false;
    const attachments = box?.records() ?? [];
    let tiles: DraftTile[] = [];
    const req: SendRequestInput = {
      text,
      attachments,
      refs,
      action,
      denyRequestId,
      fromDraft,
      compactBeforeSend,
      onTaken: (): void => {
        tiles = box?.take() ?? [];
        if (refs.length > 0) this.setDraftRefs(sessionId, []);
      },
      onPutBackAttachments: (): void => {
        if (tiles.length > 0) box?.putBack(tiles);
        if (refs.length > 0) this.setDraftRefs(sessionId, withRefs(refs, this.loadDraft(sessionId).refs ?? []));
      },
      onReleaseAttachments: (): void => {
        if (tiles.length > 0) box?.releaseTiles(tiles);
      },
    };
    return await this.sendCoordinator.send(sessionId, req);
  }

  /** Queues an Overview note, then steers allowed decisions or immediately sends denied ones. */
  async deliverOverviewDecisionNote(
    sessionId: string,
    text: string,
    allows: boolean,
    pendingItemId: string | null = null,
    pendingRequestId: string | null = null,
    current?: () => boolean,
  ): Promise<OverviewDecisionNoteResult> {
    const requestId = pendingRequestId ?? util.generateRandomUUID();
    // A queued note, its steer/send-now and any retry must all reach the original pairing.
    const target = this.target(sessionId);
    const active = (): boolean => target !== undefined && this.sameSessionConnection(sessionId, target) &&
      (current === undefined || current());
    return await deliverOverviewDecisionNote({
      queue: async (sid: string, note: string, queueRequestId: string): Promise<string | null> => {
        if (!target || sid !== sessionId || !active()) throw new Error('offline');
        const update = await target.client.call(
          target.client.wire.queueText(target.id, note, [], [], queueRequestId), undefined, active, 'noReplay',
        );
        return update.ack?.itemId ?? null;
      },
      steer: async (sid: string, itemId: string): Promise<void> => {
        if (!target || sid !== sessionId || !active()) throw new Error('offline');
        await target.client.call(target.client.wire.queueAction('steer', target.id, itemId), undefined, active, 'noReplay');
      },
      sendNow: async (sid: string, itemId: string): Promise<void> => {
        if (!target || sid !== sessionId || !active()) throw new Error('offline');
        await this.sendNow(sid, target, itemId, active);
      },
      canLeaveAllowedNoteQueued: (error: Error): boolean =>
        error instanceof HostCallError && (error.code === 'restricted' || error.code === 'busy'),
    }, sessionId, text, allows, requestId, pendingItemId);
  }

  running(id: string): boolean {
    const status = this.getThread(id).status;
    const session = this.findSession(id);
    return status === 'running' || status === 'awaiting_permission' ||
      (status === undefined && session !== undefined && (hasOpenTurn(session) || session.needsYouReason === 'awaiting_permission'));
  }

  isLive(id: string): boolean {
    const host = this.hosts.find((host: HostSummary): boolean => host.id === this.findSession(id)?.hostId);
    return this.signal(host) === 'connected' && this.readySession === id;
  }

  hostSignal(host?: HostSummary): HostSignal {
    return this.signal(host);
  }

  private signal(host?: HostSummary): HostSignal {
    return host?.signal ?? (host !== undefined && host.connection !== 'offline' ? 'connected' : 'offline');
  }

  private canSendBase(id: string): boolean {
    const session = this.findSession(id);
    if (session === undefined) return false;
    const thread = this.getThread(id);
    if (session.origin === 'subagent' || thread.origin === 'subagent') return false;
    if (thread.heldOutside || thread.status === 'starting' || thread.status === 'auth_required') return false;
    const signal = this.signal(this.hosts.find((host: HostSummary): boolean => host.id === session.hostId));
    return this.isLive(id) || signal === 'reconnecting' || signal === 'connecting';
  }

  canSend(id: string): boolean {
    return this.sendCoordinator.canAcceptSend(id);
  }

  async cancelPendingConfig(id: string, optionId: string): Promise<void> {
    const thread = this.getThread(id);
    const option = thread.config?.find((item: SessionConfig): boolean => item.id === optionId);
    if (option === undefined) return;
    const cancelValue = cancelPendingConfigValue(option);
    if (cancelValue === undefined) return;
    await this.setConfig(id, option.id, cancelValue);
  }

  async setConfig(id: string, optionId: string, value: string | boolean): Promise<void> {
    const thread = this.getThread(id);
    const option = thread.config?.find((item: SessionConfig): boolean => item.id === optionId);
    const cancellingPending = option !== undefined && option.pending !== undefined &&
      option.pending.wait !== 'restarting' && value === option.value;
    if (option === undefined || (option.idleOnly === true && this.running(id) && !cancellingPending)) return;
    if (matchesPendingConfig(option, value)) return;
    const localPick = this.configOverrides.get(id)?.get(optionId);
    const agentId = this.findSession(id)?.agentId ?? thread.agentId;
    if (picksFullAccess(option, value, option.value, agentId) ||
      (localPick !== undefined && picksFullAccess(option, value, localPick.value, agentId))) {
      const connection = this.target(id);
      if (connection === undefined || !this.isLive(id) || this.activeSessionId !== id) return;
      // A text patch rebuilds every config object even if no mode changed.
      const previous = option.value;
      const pending = option.pending?.value;
      const wait = option.pending?.wait;
      if (!await securityLock.mayChooseFullAccess(fullAccessVerifyPrompt(this.effectiveAppLanguage()))) return;
      const live = this.getThread(id);
      const current = live.config?.find((item: SessionConfig): boolean => item.id === optionId);
      if (this.activeSessionId !== id || !this.sameSessionConnection(id, connection) || current?.category !== 'mode' ||
        (this.findSession(id)?.agentId ?? live.agentId) !== agentId ||
        this.configOverrides.get(id)?.get(optionId) !== localPick ||
        current.value !== previous || current.pending?.value !== pending || current.pending?.wait !== wait ||
        !current.choices.some((choice: ConfigChoice): boolean => choice.value === value) ||
        (current.idleOnly === true && this.running(id))) return;
    }
    const target = this.target(id);
    if (target === undefined || !this.isLive(id)) return;
    let overrides = this.configOverrides.get(id);
    if (overrides === undefined) {
      overrides = new Map();
      this.configOverrides.set(id, overrides);
    }
    const override: DeferredConfig = { value };
    overrides.set(optionId, override);
    this.sendOptionsChanged(id);
    if (id === this.activeSessionId) this.syncActiveThread(id);
    const ok = await this.call(id, target, target.client.wire.setConfig(target.id, optionId, value));
    const clear = (): void => {
      if (overrides?.get(optionId) !== override) return;
      overrides.delete(optionId);
      if (id === this.activeSessionId) this.syncActiveThread(id);
    };
    if (ok) setTimeout(clear, 3000);
    else clear();
  }

  private providersRpcFor(hostId: string): ProvidersRpcCaller {
    return (method: string, params: Object | null): Promise<Object | null> =>
      this.requestHost(hostId, method, params);
  }

  providersForHost(hostId: string): HostModelProvider[] {
    return this.hostProvidersByHost[hostId] ?? [];
  }

  formatModelChoiceLabel(
    hostId: string,
    agentId: string,
    rawValue: string | null | undefined,
    includeProvider: boolean = true,
  ): string | null {
    return formatModelChoiceLabel(
      agentId,
      rawValue,
      this.agentOptionsByHost[hostId] ?? [],
      this.providersForHost(hostId),
      includeProvider,
    );
  }

  formatEffortChoiceLabel(
    hostId: string,
    agentId: string,
    modelRawValue: string | null | undefined,
    effortRawValue: string | null | undefined,
  ): string | null {
    return formatEffortChoiceLabel(
      agentId,
      modelRawValue,
      effortRawValue,
      this.agentOptionsByHost[hostId] ?? [],
      this.providersForHost(hostId),
    );
  }

  formatProviderChoicesInText(
    hostId: string,
    text: string,
    includeProvider: boolean = true,
  ): string {
    return formatProviderChoicesInText(text, this.providersForHost(hostId), includeProvider);
  }

  selectableModelChoices(
    hostId: string,
    agentId: string,
    currentModel?: string | null,
  ): ConfigChoice[] {
    return selectableModelChoices(
      agentId,
      this.agentOptionsByHost[hostId] ?? [],
      this.providersForHost(hostId),
      this.agentProviderConfig(hostId, agentId),
      currentModel,
    );
  }

  selectableEffortOption(
    hostId: string,
    agentId: string,
    model?: string | null,
  ): SessionConfig | undefined {
    return selectableEffortOption(
      agentId,
      model,
      this.agentOptionsByHost[hostId] ?? [],
      this.providersForHost(hostId),
    );
  }

  providerForHost(hostId: string, providerId: string): HostModelProvider | undefined {
    const list = this.providersForHost(hostId);
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === providerId) return list[i];
    }
    return undefined;
  }

  agentProviderConfig(hostId: string, agentId: string): AgentProvidersConfig {
    const map = this.agentProvidersByHost[hostId];
    if (map !== undefined && map[agentId] !== undefined) {
      return map[agentId];
    }
    return { bindings: [] };
  }

  boundProviders(hostId: string, agentId: string): BoundModelProvider[] {
    return boundProvidersFor(agentId, this.agentProviderConfig(hostId, agentId), this.providersForHost(hostId));
  }

  agentAccount(hostId: string, agentId: string): ModelAccount | undefined {
    return (this.hostAgentsByHost[hostId] ?? []).find((a: LiveAgent): boolean => a.id === agentId)?.account;
  }

  private startModelChoices(hostId: string, agentId: string): ConfigChoice[] {
    return (this.agentOptionsByHost[hostId] ?? []).find((o: AgentStartOptions): boolean => o.agentId === agentId)
      ?.config.find((c: SessionConfig): boolean => c.category === 'model')?.choices ?? [];
  }

  /** The providers in an agent's menu, and `providerId` also when it is not in it any more. */
  private menuProviders(hostId: string, agentId: string, providerId: string): HostModelProvider[] {
    const bound = this.boundProviders(hostId, agentId).map((b: BoundModelProvider): HostModelProvider => b.provider);
    const own = this.providerForHost(hostId, providerId);
    const listed = bound.some((p: HostModelProvider): boolean => p.id === providerId);
    return own === undefined || listed ? bound : bound.concat([own]);
  }

  /** The words for the models an agent starts with, in its order. */
  startModelWords(hostId: string, agentId: string): NamedModelChoice[] {
    return namedModelChoices(this.startModelChoices(hostId, agentId), this.agentAccount(hostId, agentId));
  }

  /** The words for a model kept by its value, such as a Bot's or a workflow step's. */
  modelWordsFor(hostId: string, agentId: string, value: string): ModelWords {
    const providerId = decodeProviderModelChoice(value)?.providerId;
    return modelWords(value, this.startModelChoices(hostId, agentId),
      providerId === undefined ? [] : this.menuProviders(hostId, agentId, providerId), this.agentAccount(hostId, agentId));
  }

  /** `modelWordsFor` as text: source, upstream and name. */
  modelLineFor(hostId: string, agentId: string, value: string): string {
    return modelLine(this.modelWordsFor(hostId, agentId, value));
  }

  /** The words for the model a session runs on, by its provider or else its options; null while unknown. */
  chosenModelWords(
    hostId: string,
    agentId: string,
    provider: SessionProviderView | null,
    config: SessionConfig[],
  ): ModelWords | null {
    const option = config.find((c: SessionConfig): boolean => c.category === 'model' && !isBooleanOption(c));
    const choices = option?.choices ?? [];
    if (provider !== null) {
      return providerModelWords(provider.providerId, provider.model,
        this.menuProviders(hostId, agentId, provider.providerId), choices);
    }
    if (typeof option?.value !== 'string' || option.value.length === 0) return null;
    return modelWords(option.value, choices, [], this.agentAccount(hostId, agentId));
  }

  /** Names a model that ran for a session, a turn's, a sub-agent's or a swarm member's, by that session's menus. */
  ranModelOf(sessionId: string, id: string): RanModel {
    const hostId = sessionId.slice(0, Math.max(0, sessionId.indexOf('/')));
    const agentId = this.findSession(sessionId)?.agentId ?? '';
    const menus = this.parentModelMenusOf(sessionId);
    const config = menus?.config ?? this.getThread(sessionId).config ?? [];
    const choicesOf = (category: string): ConfigChoice[] | undefined =>
      config.find((c: SessionConfig): boolean => c.category === category && !isBooleanOption(c))?.choices;
    const providerId = menus?.provider?.providerId ?? this.effectiveSessionProvider(sessionId)?.providerId ?? '';
    return ranModel(id, {
      choices: choicesOf('model') ?? this.startModelChoices(hostId, agentId),
      efforts: choicesOf('thought_level') ?? [],
      providerId,
      providers: this.menuProviders(hostId, agentId, providerId),
      account: this.agentAccount(hostId, agentId),
    });
  }

  isOfficialDisabled(hostId: string, agentId: string): boolean {
    return isOfficialDisabledFor(agentId, this.agentProviderConfig(hostId, agentId));
  }

  defaultProviderView(hostId: string, agentId: string): SessionProviderView | null {
    return defaultProviderViewFor(agentId, this.agentProviderConfig(hostId, agentId), this.providersForHost(hostId));
  }

  baseSessionProvider(sessionId: string): SessionProviderView | null {
    const thread = this.getThread(sessionId);
    if (thread.provider !== undefined) return thread.provider;
    const summary = this.findSession(sessionId);
    return summary?.provider ?? null;
  }

  effectiveSessionProvider(sessionId: string): SessionProviderView | null {
    const hasOpt = this.optimisticProviderBySession.has(sessionId);
    const opt = hasOpt ? (this.optimisticProviderBySession.get(sessionId) ?? null) : null;
    const thread = this.getThread(sessionId);
    const summary = this.findSession(sessionId);
    const pending = thread.pendingProvider !== undefined ? thread.pendingProvider : summary?.pendingProvider;
    const base = thread.provider !== undefined ? thread.provider : summary?.provider;
    return resolveEffectiveSessionProvider(hasOpt, opt, pending, base);
  }

  async refreshHostProviders(hostId: string): Promise<void> {
    if (!this.hostOnline(hostId)) return;
    try {
      const list = await listModelProviders(this.providersRpcFor(hostId));
      this.hostProvidersByHost = recordSet(this.hostProvidersByHost, hostId, list);
      this.providersRevision++;
    } catch {
      // Optional on older hosts.
    }
  }

  async refreshAgentProviders(hostId: string): Promise<void> {
    if (!this.hostOnline(hostId)) return;
    try {
      const map = await listAllAgentProviders(this.providersRpcFor(hostId));
      this.agentProvidersByHost = recordSet(this.agentProvidersByHost, hostId, map);
      this.providersRevision++;
    } catch {
      // Optional on older hosts.
    }
  }

  async refreshHostModelProviders(hostId: string): Promise<void> {
    if (!this.hostOnline(hostId)) return;
    await Promise.all([
      this.refreshHostProviders(hostId),
      this.refreshAgentProviders(hostId),
    ]);
  }

  async setAgentDefaultProvider(
    hostId: string,
    agentId: string,
    choice: AgentDefaultProviderChoice | null,
  ): Promise<AgentProvidersConfig | null> {
    if (!this.hostOnline(hostId)) return null;
    try {
      const updated = await rpcSetAgentDefaultProvider(this.providersRpcFor(hostId), agentId, choice);
      const current = this.agentProvidersByHost[hostId] ?? {};
      this.agentProvidersByHost = recordSet(
        this.agentProvidersByHost,
        hostId,
        recordSet(current, agentId, updated),
      );
      this.providersRevision++;
      return updated;
    } catch {
      return null;
    }
  }

  async setAgentOfficialDisabled(
    hostId: string,
    agentId: string,
    disabled: boolean,
  ): Promise<AgentProvidersConfig | null> {
    if (!this.hostOnline(hostId)) return null;
    try {
      const updated = await rpcSetAgentOfficialDisabled(this.providersRpcFor(hostId), agentId, disabled);
      const current = this.agentProvidersByHost[hostId] ?? {};
      this.agentProvidersByHost = recordSet(
        this.agentProvidersByHost,
        hostId,
        recordSet(current, agentId, updated),
      );
      this.providersRevision++;
      return updated;
    } catch {
      return null;
    }
  }

  private resolveProviderForStart(
    hostId: string,
    agentId: string,
    provider?: SessionProviderView | null,
  ): SessionProviderView | null | undefined {
    if (this.isOfficialDisabled(hostId, agentId)) {
      if (provider !== undefined && provider !== null) return provider;
      const fallback = this.defaultProviderView(hostId, agentId);
      return fallback !== null ? fallback : undefined;
    }
    return provider;
  }

  async setSessionProvider(
    id: string,
    provider: SessionProviderView | null,
    officialModelId?: string,
  ): Promise<boolean> {
    const target = this.target(id);
    if (target === undefined || !this.isLive(id)) return false;
    const summary = this.findSession(id);
    const thread = this.getThread(id);
    const slash = id.indexOf('/');
    const hostId = summary?.hostId ?? (slash > 0 ? id.substring(0, slash) : '');
    const agentId = summary?.agentId ?? thread.agentId ?? '';
    if (provider === null && hostId.length > 0 && agentId.length > 0 && this.isOfficialDisabled(hostId, agentId)) {
      return false;
    }
    const base = this.baseSessionProvider(id);
    let hasTurns = thread.older !== undefined;
    if (!hasTurns) {
      for (let i = 0; i < thread.entries.length; i++) {
        if (thread.entries[i].kind === 'user') {
          hasTurns = true;
          break;
        }
      }
    }
    const switchMode = classifyProviderSwitch(agentId, hasTurns, base, provider);
    const sameProtocol = switchMode === 'same-protocol';
    this.sendOptionsChanged(id);
    const nextToken = (this.providerSwitchTokens.get(id) ?? 0) + 1;
    this.providerSwitchTokens.set(id, nextToken);
    this.optimisticProviderBySession.set(id, provider);
    this.providersRevision++;
    try {
      await target.client.call(target.client.wire.setSessionProvider(target.id, provider, sameProtocol));
      if (provider === null && officialModelId !== undefined && officialModelId.length > 0) {
        const modelOpt = (thread.config ?? []).find((opt: SessionConfig): boolean => opt.category === 'model');
        if (modelOpt !== undefined) {
          await this.setConfig(id, modelOpt.id, officialModelId);
        }
      }
      setTimeout((): void => {
        if (this.providerSwitchTokens.get(id) !== nextToken) return;
        this.optimisticProviderBySession.delete(id);
        this.providersRevision++;
      }, 450);
      return true;
    } catch {
      if (this.providerSwitchTokens.get(id) === nextToken) {
        this.optimisticProviderBySession.delete(id);
        this.providersRevision++;
      }
      this.issue(id, 'action');
      return false;
    }
  }

  private isRetryBlockedForLegacyPausedQueue(id: string): boolean {
    const thread: SessionThread | undefined = this.threads[id] ??
      (id === this.activeSessionId ? this.activeThread : undefined);
    if (thread === undefined) return false;
    const summary = this.findSession(id);
    const hostId = summary?.hostId ?? (id.indexOf('/') > 0 ? id.substring(0, id.indexOf('/')) : '');
    const host = hostId.length > 0 ? this.hostById(hostId) : this.activeHost;
    return isRetryBlockedByLegacyPausedQueue(
      thread.queuePaused,
      thread.queuedMessages.length,
      host?.version,
    );
  }

  async sessionActionResult(id: string, action: 'cancel' | 'resumeQueue' | 'retry', valid?: () => boolean): Promise<ActionResult> {
    // A job in the overview may belong to a session that is not open on this phone.
    const hostId = id.substring(0, id.indexOf('/'));
    if (!this.hostOnline(hostId) || (action !== 'cancel' && !this.isLive(id))) {
      return { ok: false, error: new Error('offline') };
    }
    if (this.isAppLocked()) {
      return { ok: false, error: new Error(yuyuSecurityText(this.effectiveAppLanguage()).unlockFirst) };
    }
    if (action === 'retry' && this.isRetryBlockedForLegacyPausedQueue(id)) {
      return { ok: false, error: new Error('Queue paused') };
    }
    const target = this.target(id);
    if (target === undefined) return { ok: false, error: new Error('offline') };
    try {
      const current = (): boolean => (!valid || valid()) && !this.isAppLocked() && this.hostOnline(hostId) &&
        this.sameSessionConnection(id, target);
      if (!current()) return { ok: false, error: new Error('offline') };
      await target.client.call(target.client.wire.sessionAction(action, target.id), undefined, current,
        valid ? 'noReplay' : undefined);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error as BotActionError };
    }
  }

  async sessionAction(id: string, action: 'cancel' | 'resumeQueue' | 'retry'): Promise<boolean> {
    if (!this.isLive(id)) return false;
    if (action === 'retry' && this.isRetryBlockedForLegacyPausedQueue(id)) return false;
    const target = this.target(id);
    if (target === undefined) return false;
    return await this.call(id, target, target.client.wire.sessionAction(action, target.id),
      IOS_PARITY_UI && action === 'cancel' ? this.sessionWriteGuard(id) : undefined);
  }

  /**
   * Retries a failed turn, optionally handing over to another agent atomically on the host.
   * Keeps queued user messages paused until the user explicitly taps Resume.
   */
  async retrySessionTurn(
    id: string,
    switchAgent?: RetrySwitchAgentParams,
    failure?: RetryTarget,
    startOver?: boolean,
  ): Promise<boolean> {
    if (!this.isLive(id)) return false;
    if (startOver !== true && this.isRetryBlockedForLegacyPausedQueue(id)) return false;
    this.clearIssue(id);
    const target = this.target(id);
    if (target === undefined) return false;
    const summary = this.activeSessionId === id ? this.activeSummary : this.findSession(id);
    const status = this.activeSessionId === id ? this.activeThread.status ?? summary?.status : summary?.status;
    const startup = status === 'failed' || status === 'auth_required';
    const limited = summary?.lastTurn?.reason === 'limit' && (status === 'ready' || status === 'closed');
    if (startOver !== true) {
      if ((limited || failure !== undefined) && summary?.supportsTargetedRetry === true && this.activeSessionId === id) {
        const thread = this.activeThread;
        const actions = resolveNoticeCardActionsMap({
          entries: thread.entries, hasOlder: thread.older !== undefined, status, origin: thread.origin,
          online: true, summary, activeAgentId: thread.agentId,
        });
        const current = actions[Object.keys(actions)[0]]?.failure;
        // With no card on either side, the host can continue a limit-stopped background turn.
        if (current?.noticeId !== failure?.noticeId || current?.turnId !== failure?.turnId) {
          this.requestResync(id);
          return false;
        }
      } else if (failure === undefined && !startup && (summary === undefined || summary.supportsTargetedRetry === true)) {
        this.requestResync(id);
        return false;
      }
    }
    try {
      const update = await target.client.call(
        target.client.wire.retrySession(
          target.id,
          startOver === true ? undefined : switchAgent,
          startOver === true ? undefined : failure,
          startOver,
        ),
      );
      if (update.result === 'skipped') {
        this.requestResync(id);
        return false;
      }
      return true;
    } catch {
      this.issue(id, 'action');
      return false;
    }
  }

  /** Resumes a cut turn (`agent_stopped` / `update_resume_blocked`) by queueing a continue message. */
  async resumeCutTurn(id: string, promptText: string): Promise<boolean> {
    if (!this.isLive(id) || promptText.trim().length === 0) return false;
    this.clearIssue(id);
    const target = this.target(id);
    if (target === undefined) return false;
    try {
      await target.client.call(target.client.wire.queueText(target.id, promptText));
      return true;
    } catch {
      this.issue(id, 'action');
      return false;
    }
  }

  private async sendNow(id: string, target: LiveSessionTarget, itemId: string, current?: () => boolean): Promise<void> {
    if (this.queueSends.has(id)) throw new Error('A queued message is already being sent');
    this.queueSends.set(id, itemId);
    if (id === this.activeSessionId) this.queuedSend = itemId;
    try {
      await target.client.call(target.client.wire.queueAction('sendNow', target.id, itemId), undefined,
        current, current ? 'noReplay' : undefined);
    } finally {
      this.queueSends.delete(id);
      if (id === this.activeSessionId) this.queuedSend = '';
    }
  }

  async queueAction(id: string, item: QueuedMessage, action: 'sendNow' | 'edit' | 'remove'): Promise<boolean> {
    if (!this.isLive(id) || (action === 'edit' && item.textOnly !== true)) return false;
    this.clearIssue(id);
    const target = this.target(id);
    if (target === undefined) return false;
    try {
      if (action === 'sendNow') await this.sendNow(id, target, item.id);
      else await target.client.call(target.client.wire.queueAction('unqueue', target.id, item.id));
      if (action === 'edit') this.putBack(id, item.text);
      return true;
    } catch {
      this.issue(id, 'action');
      return false;
    }
  }

  private bumpQueueMoveEpoch(id: string): void {
    this.queueMoveEpochs.set(id, (this.queueMoveEpochs.get(id) ?? 0) + 1);
  }

  async moveQueued(id: string, itemId: string, beforeItemId: string | null): Promise<QueueMoveOutcome> {
    if (!this.isLive(id)) return 'unchanged';
    const target = this.target(id);
    if (target === undefined) return 'unchanged';
    const slash = id.indexOf('/');
    const hostId = this.findSession(id)?.hostId ?? (slash > 0 ? id.substring(0, slash) : '');
    if (!this.isHostQueueReorderSupported(hostId)) return 'unchanged';
    if (this.queueSends.get(id) === itemId) return 'unchanged';
    const currentThread = this.threads[id];
    if (currentThread === undefined) return 'unchanged';
    const serverQueue = currentThread.queuedMessages;
    const existingOptimistic = this.optimisticQueueBySession.get(id) ?? null;
    const visibleQueue = resolveDisplayedQueue(serverQueue, existingOptimistic);
    const nextQueue = applyOptimisticQueueMove(visibleQueue, itemId, beforeItemId);
    if (nextQueue === null) return 'unchanged';

    const token = ++this.queueMoveSeq;
    const globalEpoch = this.queueMoveGlobalEpoch;
    const sessionEpoch = this.queueMoveEpochs.get(id) ?? 0;
    const priorChain = this.queueMoveChains.get(id) ?? null;
    const optimistic = chainOptimisticQueueOrder(
      existingOptimistic,
      id,
      token,
      queueOrderIds(serverQueue),
      queueOrderIds(nextQueue),
    );
    this.optimisticQueueBySession.set(id, optimistic);
    if (id === this.activeSessionId) this.syncActiveThread(id);

    let resolveStep: (ok: boolean) => void = (): void => {};
    const stepDone: Promise<boolean> = new Promise<boolean>((resolve: (ok: boolean) => void): void => {
      resolveStep = resolve;
    });
    this.queueMoveChains.set(id, stepDone);

    let outcome: QueueMoveOutcome = 'unchanged';
    try {
      if (priorChain !== null) {
        const priorOk = await priorChain;
        if (!priorOk) {
          return 'unchanged';
        }
        if (this.queueMoveGlobalEpoch !== globalEpoch || (this.queueMoveEpochs.get(id) ?? 0) !== sessionEpoch) {
          return 'unchanged';
        }
        if (!this.isLive(id) || !this.isHostQueueReorderSupported(hostId) || this.queueSends.get(id) === itemId) {
          this.optimisticQueueBySession.delete(id);
          this.bumpQueueMoveEpoch(id);
          if (id === this.activeSessionId) this.syncActiveThread(id);
          return 'unchanged';
        }
      }
      const liveTarget = this.target(id);
      if (liveTarget === undefined) {
        this.optimisticQueueBySession.delete(id);
        this.bumpQueueMoveEpoch(id);
        if (id === this.activeSessionId) this.syncActiveThread(id);
        return 'unchanged';
      }
      const update = await liveTarget.client.call(liveTarget.client.wire.moveQueued(liveTarget.id, itemId, beforeItemId));
      const moved = update.moveQueuedResult?.moved === true;
      const latestServer = this.threads[id]?.queuedMessages ?? [];
      const nextState = settleOptimisticQueueOrder(
        this.optimisticQueueBySession.get(id) ?? null,
        token,
        moved,
        queueOrderIds(latestServer),
      );
      if (nextState === null) this.optimisticQueueBySession.delete(id);
      else this.optimisticQueueBySession.set(id, nextState);
      if (!moved) {
        this.bumpQueueMoveEpoch(id);
      }
      if (id === this.activeSessionId) this.syncActiveThread(id);
      outcome = moved ? 'moved' : 'unchanged';
      return outcome;
    } catch {
      const latestServer = this.threads[id]?.queuedMessages ?? [];
      const nextState = settleOptimisticQueueOrder(
        this.optimisticQueueBySession.get(id) ?? null,
        token,
        false,
        queueOrderIds(latestServer),
      );
      if (nextState === null) this.optimisticQueueBySession.delete(id);
      else this.optimisticQueueBySession.set(id, nextState);
      this.bumpQueueMoveEpoch(id);
      if (id === this.activeSessionId) this.syncActiveThread(id);
      outcome = 'failed';
      return outcome;
    } finally {
      if (this.queueMoveChains.get(id) === stepDone) {
        this.queueMoveChains.delete(id);
      }
      resolveStep(outcome === 'moved');
    }
  }

  async loadOlder(id: string): Promise<void> {
    const target = this.target(id);
    const before = this.getThread(id).older;
    if (target === undefined || before === undefined || !this.isLive(id) || this.loadingPage.has(id)) return;
    this.loadingPage.add(id);
    if (id === this.activeSessionId) this.pageLoading = true;
    try {
      await this.call(id, target, target.client.wire.page(target.id, before));
    } finally {
      this.loadingPage.delete(id);
      if (id === this.activeSessionId) this.pageLoading = false;
    }
  }

  // Saves what is in memory back into the cache after it was cleared, as the app reads it again.
  resaveCache(): void {
    if (this.deviceCache === null) return;
    for (const host of this.hosts) this.saveListsToCache(host.id);
    for (const id of Object.keys(this.threads)) {
      const slash = id.indexOf('/');
      if (slash > 0) this.saveThreadToCache(id.substring(0, slash), id.substring(slash + 1));
    }
    this.notifyReadAheadUpdate();
  }

  // Window changes can reach the store before the page observes the new snapshot.
  private isAppLocked(): boolean {
    return this.desktopLocked || securityLock.isLocked;
  }

  // An entry target can wait for layout, but never across a lock or a change of owner.
  pageEntryGuard(): () => boolean {
    const owner = this.workflowOwner();
    const hostId = this.selectedHostId;
    const session = accountSession.sessionGeneration;
    const locks = securityLock.lockCount;
    const allowed = this.foreground && !this.isAppLocked();
    return (): boolean => allowed && this.foreground && !this.isAppLocked() && locks === securityLock.lockCount &&
      session === accountSession.sessionGeneration && owner === this.workflowOwner() && hostId === this.selectedHostId;
  }

  setDesktopLocked(locked: boolean): void {
    if (this.desktopLocked === locked) {
      if (!locked) {
        this.resumeShares();
        this.resumeAttachmentCleanup();
      }
      return;
    }
    this.desktopLocked = locked;
    if (locked) this.approvalEpoch++;
    this.publishDeviceJoins();
    if (locked && this.pairing.active) this.closePairingSheet();
    for (const link of this.connections.values()) link.setDesktopLocked(locked);
    if (!locked) {
      this.resumeShares();
      this.resumeAttachmentCleanup();
      this.connectDeferredPairs();
      this.notifyHostAvailabilityChanged('');
      for (const id of this.mcpInstalls.keys()) void this.retryMcpRestores(id);
    }
  }

  get inForeground(): boolean {
    return this.foreground;
  }

  setForeground(foreground: boolean): void {
    const returning = foreground && !this.foreground;
    if (this.foreground && !foreground) {
      // An unsent choice expires even when the same connection survives a short absence.
      this.approvalEpoch++;
      this.updateForegroundEpoch++;
      this.fleetInBatchHosts.clear();
    }
    this.foreground = foreground;
    this.publishDeviceJoins();
    if (returning) this.hostUpdatesRevision++;
    // A QR scan can background the input sheet. Leaving during review or pairing cancels it.
    if (!foreground && (this.pairing.step === 'review' || this.pairing.step === 'resolving' ||
      this.pairing.step === 'preparing' || this.pairing.step === 'connecting' || this.pairing.step === 'verifying' ||
      this.pairing.step === 'daemonAdd' || this.pairing.step === 'adding')) {
      this.closePairingSheet();
    }
    if (returning) this.onCardUsage?.();
    this.usageFeed?.setForeground(foreground);
    if (foreground) {
      this.pruneExpiredPairingRequests();
      void this.refreshDevices();
    } else {
      this.drafts.flushAll();
      this.deviceCache?.flush();
      this.subscriptionInbox?.flush();
    }
    for (const link of this.connections.values()) link.setForeground(foreground);
    this.notifyReadAheadUpdate();
    if (returning) {
      this.resumeShares(true);
      this.resumeAttachmentCleanup();
      this.connectDeferredPairs();
      // The store may be readable by now.
      if (this.hostsUnread) void this.restoreHosts();
      this.notifyHostAvailabilityChanged('');
      const toReload: Set<string> = new Set(this.failedListHosts);
      for (const id of this.clients.keys()) {
        if (this.clients.get(id)?.wire.needsSessionsSync === true) toReload.add(id);
      }
      for (const id of toReload) {
        const client = this.clients.get(id);
        if (client && (this.listRequests.get(id) ?? 0) === 0 && this.hostOnline(id)) void this.loadHostList(id, client);
      }
      // A computer that is not connected now is read when it connects.
      for (const id of Array.from(this.clients.keys())) {
        if (this.hostOnline(id)) this.readChangingLists(id);
      }
      if (this.activeSessionId !== null) void this.refreshBrowserTabs(this.activeSessionId);
      this.requestsCameUp();
    }
    const active = this.activeSessionId;
    this.scheduleNotificationSync();
    if (active === null) return;
    if (returning && this.resyncSeq !== null && this.resyncTimer === -1 &&
        this.signal(this.activeHost) === 'connected') void this.loadSession(active);
    if (foreground) this.scheduleHeld(active);
  }

  setNetworkCost(cost: string): void {
    let next: ThreadReadAheadNetwork | undefined = undefined;
    if (cost === 'free') {
      next = { isExpensive: false, isConstrained: false };
    } else if (cost === 'metered') {
      next = { isExpensive: true, isConstrained: false };
    }
    const same = (this.readAheadNetwork === undefined && next === undefined) ||
      (this.readAheadNetwork !== undefined && next !== undefined &&
        this.readAheadNetwork.isExpensive === next.isExpensive &&
        this.readAheadNetwork.isConstrained === next.isConstrained);
    if (same) return;
    this.readAheadNetwork = next;
    this.notifyReadAheadUpdate();
  }

  networkChanged(cellularOnly: boolean | null): void {
    // Index sends the initial bearer on startup. Keep any saved rest deadlines on that first sync.
    const changed = this.networkSeen;
    if (cellularOnly !== null) this.networkSeen = true;
    this.cellularOnly = cellularOnly;
    if (typeof relayRegions.networkChanged === 'function') {
      relayRegions.networkChanged(cellularOnly, changed);
    }
    for (const link of this.connections.values()) link.networkChanged(cellularOnly);
    this.readAheads.forEach((ahead: ThreadReadAhead): void => {
      ahead.networkChanged();
    });
    this.notifyHostAvailabilityChanged('');
    if (this.foreground) void this.refreshDevices();
  }

  refreshFileDraftOwner(): void {
    if (this.fileDrafts === undefined) return;
    const account = accountSession.state.status === 'signedIn' ? accountSession.state.reading?.account.id : undefined;
    if (!this.fileDrafts.select(currentHostStorageScope(), account ?? '')) return;
    this.hostFilesView = undefined;
    this.fileDraftRevision++;
  }

  private syncCacheOwner(): boolean {
    const status = accountSession.state.status;
    if (status !== 'loading') {
      this.deviceCache?.pictures?.selectOwner(this.workflowOwner());
      this.deviceCache?.selectUsageOwner?.(this.workflowOwner());
    }
    return this.subscriptionInbox?.selectOwner(
      shareAccountOf(accountSession.state).known ? this.workflowOwner() : undefined, this.hosts.map(h => h.id)) ?? false;
  }

  accountChanged(): void {
    this.refreshFileDraftOwner();
    // Before the comparison below, which cannot tell a sign-in still being read from none.
    this.botShareQueue().accountChanged();
    const account = accountSession.state.status === 'signedIn' ? accountSession.state.reading?.account.id : undefined;
    const changed = account !== this.signedInAccount;
    if (changed) this.signedInAccount = account;
    this.selectNewSessionDraft();
    // A cold start signed out also needs to check who last used this cache.
    const restored = this.syncCacheOwner();
    if (!changed) {
      if (restored) {
        for (const hostId of Object.keys(this.hostNotificationsByHost)) {
          const replay = this.subscriptionInbox?.confirmed(hostId);
          if (replay) this.publishHostEvent(hostId, replay);
        }
      }
      this.resumeShares();
      return;
    }
    this.draftImageReads.clear();
    this.recentJoins.clear();
    this.publishDeviceJoins();
    this.accountConnectionEpoch++;
    this.usageFeed?.close();
    this.usageFeed = null;
    this.usage = null;
    // HostSessions publishes replies before the awaiting caller resumes. Retire
    // both reads and writes even when the same direct connection stays alive.
    this.clients.forEach((client: HostSessions, id: string): void => {
      client.cancelCalls?.('notifications.');
      if (this.connections.get(id)?.pushSupported || this.hostNotificationsByHost[id] || this.canMuteHost(id)) {
        this.retainedNotificationClients.add(client);
      }
    });
    this.mutedSessionsByHost = {};
    this.hostNotificationsByHost = {};
    this.hostAdminRevision++;
    this.resetHostUpdates();
    const hadPending = Object.keys(this.pendingAsksBySession).length > 0;
    this.forgetRequestScope();
    this.clearMcpInstalls();
    this.hostConnectionGenByHost.clear();
    this.closePairingSheet();
    this.preferSent.clear();
    this.sponsorPreferSent.clear();
    relayRegions.accountChanged();
    for (const link of this.connections.values()) link.accountChanged();
    this.notifyHostConnectionChanged('');
    if (this.usagePageOpen) this.openUsage(this.usageHostId);
    this.syncNotificationsNow();
    this.clients.forEach((client: HostSessions, id: string): void => {
      if ((this.subscriptionInbox || this.retainedNotificationClients.has(client)) && this.hostOnline(id)) {
        void this.refreshHostNotifications(id);
      }
    });
    if (hadPending) this.refreshPendingAsks();
    this.resumeShares();
    void this.refreshDevices();
  }

  closeConnections(): void {
    this.subscriptionInbox?.disconnect();
    this.hostGeneration++;
    this.forgetRequestScope();
    this.deferredPairConnections.clear();
    this.dropArtifactLink();
    clearTimeout(this.notifSyncTimer);
    this.notifSyncTimer = -1;
    this.closeUsage();
    this.usageFeed = null;
    this.usage = null;
    this.closePairingSheet();
    this.closeSubagentList();
    this.subagentReads?.clearAll();
    this.clearAllPairingRequests();
    this.recentJoins.clear();
    this.publishDeviceJoins();
    this.closeSession();
    this.pendingAskInFlight.clear();
    this.pendingAskAnswers.clear();
    this.dismissedExtensionChangesBySession = {};
    this.extensionUndos = {};
    this.sendCoordinator.disposeAll();
    this.stopAllReadAheads();
    this.hostSummariesByHost.clear();
    this.deletedSessionsByHost.clear();
    this.deviceCache?.flush();
    for (const id of this.clients.keys()) this.closeClient(id);
    this.optimisticQueueBySession.clear();
    this.queueMoveChains.clear();
    this.queueMoveEpochs.clear();
    this.queueMoveGlobalEpoch++;
    this.artifactRequests.clear();
    this.artifactLoading = [];
    this.artifactFailures = [];
    this.publishedArtifacts = new Map();
    this.sessionViewers = {};
    this.appIssues = {};
    this.mutedSessionsByHost = {};
    this.hostNotificationsByHost = {};
    this.pendingHostSwitches = {};
    this.hostSettingsByHost = {};
    this.attentionEventHosts.clear();
    this.failedSettings.clear();
    this.marketInstalledByHost.clear();
    this.clearMcpInstalls();
    this.gitStatusByKey = {};
    this.sessionTerminalsByHost = {};
    this.sessionDevicesByHost = {};
    this.remoteAccessStatusByHost = {};
    this.remoteStatusRawByHost.clear();
    this.routinesFallbackErrorByHost.clear();
    this.workflowsFallbackErrorByHost.clear();
    this.resetHostUpdates();
    this.remoteAccessSettingsByHost = {};
    this.cloudEnabledByHost = {};
    this.promptSuggestionsByHost = {};
    this.starStateByHost = {};
    this.browserTabsBySession = {};
    this.pluginRefsByHost = {};
    this.pluginRefRequests.clear();
    this.pluginLinksUnsupported.clear();
    this.browserTabReads.clear();
    this.browserTabsUnsupportedHosts.clear();
    this.remoteAccessRevision++;
    this.hostDeviceIds.clear();
    this.gitPanelWatches.clear();
    this.gitWatchConnections.clear();
    this.gitHubWatches.clear();
    this.swarmFollowers.clear();
    this.panelReads.clear();
    for (const link of this.connections.values()) { link.disconnect(); }
    this.connections.clear();
    this.deviceListWatchersByHost.forEach((watcher: MobileDeviceListWatcher): void => {
      watcher.disconnected();
    });
    this.preferSent.clear();
    this.sponsorPreferSent.clear();
    this.legacyBotAvatarHosts.clear();
    this.listRequests.clear();
    this.taskUpdates.clear();
    if (this.sessionArchives.size > 0) {
      this.sessionArchives.clear();
      this.syncDustHiddenLists();
    }
    this.listsRead.clear();
    this.homeListReads = {};
    this.homeListRequests.clear();
    this.pairedHostsRead = false;
    this.sessionListReads = {};
    this.failedListHosts = [];
    this.hostStorageError = false;
    this.hostsUnread = false;
    this.unreadableHostIds = [];
    this.removableHostIds = [];
    this.hostCopyProblem = '';
    this.hostsRead = false;
  }

  /**
   * Resets all in-memory host, session, project, bot, artifact, and inbox state on server switch,
   * swaps to the new instance's DeviceCache, and restores the new instance's isolated paired hosts.
   */
  handleInstanceSwitched(nextCache: DeviceCache | null): Promise<void> {
    clearAllGenUiDrafts();
    this.subscriptionInbox?.forget(undefined, this.hosts.map(h => h.id));
    if (IOS_PARITY_UI && !this.demoOnly) forgetHomeModes();
    this.refreshFileDraftOwner();
    const switchingToPrivate = currentHostStorageScope() !== 'official';
    if (switchingToPrivate && this.hosts.length > 0) {
      this.personalHosts = this.hosts.slice();
    }
    this.closeConnections();
    this.savedHosts.clear();
    this.hosts = [];
    this.sessions = [];
    this.routineSessions = new Map();
    this.subSessions = [];
    this.archivedSessions = [];
    this.tasks = [];
    this.taskSessions = [];
    this.taskViews = {};
    this.threads = {};
    this.bots = [];
    this.botChatsOrder.keepOnly(this.bots);
    this.botRequests = [];
    this.botChannels = [];
    this.botSessions = [];
    this.botTargetsByHost = {};
    this.botMemoryProposalsByKey = {};
    this.botOrderByHost = {};
    this.botAvatarCache.clear();
    this.botAvatars = {};
    this.replyGalleryCache = null;
    this.botPendingAsks = {};
    this.botWorkRestrictedSessions = {};
    this.sshServersByHost = {};
    this.sshVaultReads.clear();
    this.sshLeasesByHost = {};
    this.sshLeasesLoadedHosts.clear();
    this.sshLeasesInFlight.clear();
    this.agentOptionsByHost = {};
    this.optionUpdates.clear();
    this.agentLogins.clear();
    this.commandsByHost = {};
    this.commandLoadsByHost = {};
    this.commandReads.clear();
    this.draftImageReads.clear();
    this.draftImageUnsupported = {};
    this.preparedConfigsByKey = {};
    this.hostAgentsByHost = {};
    this.removalRevision = {};
    this.allAgentsByHost = {};
    this.hostProvidersByHost = {};
    this.agentProvidersByHost = {};
    this.hostProjectsByHost = {};
    this.noProjectByHost = {};
    this.projectsLoadedHosts = {};
    this.hostOfflineSince = {};
    this.routines = [];
    this.routinesLoadedByHost = {};
    this.routinesUnsupportedByHost = {};
    this.routinesErrorByHost = {};
    this.routineRunsByKey = {};
    this.workflows = [];
    this.unreadableWorkflows = [];
    this.workflowReads.clear();
    this.workflowsLoadedByHost = {};
    this.workflowsErrorByHost = {};
    this.artifacts = [];
    this.deletedArtifacts = [];
    this.artifactHostsRead.clear();
    this.artifactsRevision++;
    this.shareArtifactTitles();
    this.agentInboxState = createEmptyAgentInboxState();
    this.agentInboxUnsupportedHosts.clear();
    this.agentInboxRevision++;
    this.selectedHostId = null;
    this.signedInAccount = accountSession.state.status === 'signedIn'
      ? accountSession.state.reading?.account.id
      : undefined;
    this.selectNewSessionDraft();
    this.deviceCache = nextCache;
    this.syncCacheOwner();
    const restored = this.restoreHosts();
    if (switchingToPrivate && this.personalHosts.length === 0) {
      void this.loadPersonalHostSummaries();
    }
    void this.refreshDevices();
    return restored;
  }

  private async loadPersonalHostSummaries(): Promise<void> {
    const generation = this.hostGeneration;
    try {
      const saved = await LiveHost.loadScopeHosts('official');
      if (generation !== this.hostGeneration) return;
      const summaries: HostSummary[] = [];
      for (let i = 0; i < saved.length; i++) {
        const h = saved[i];
        const platform = h.platform === 'win32'
          ? 'win32'
          : (h.platform === 'linux' ? 'linux' : 'darwin');
        summaries.push({
          id: h.id,
          name: h.name,
          platform,
          version: h.version,
          connection: 'offline',
          signal: 'offline',
          latencyMs: null,
          addresses: [],
          activeSessions: 0,
          needsYouCount: 0,
          pairedAt: 0,
        });
      }
      this.personalHosts = summaries;
    } catch {
      // Non-fatal: switcher still offers Official service / Back to my computer.
    }
  }

  // Only lists the host sent are saved, never restored copies with events on top. Copies are read
  // lazily when the debounced cache write runs, so a list or thread that keeps changing is not
  // serialized for every batch.
  private saveListsToCache(hostId: string): void {
    if (this.demoOnly || this.demoHosts.has(hostId)) return;
    this.deviceCache?.saveLists(hostId, () => ({
      savedAt: Date.now(),
      sessions: this.sessions.filter((s: SessionSummary): boolean => s.hostId === hostId),
      subSessions: this.subSessions.filter((s: SessionSummary): boolean => s.hostId === hostId),
      archivedSessions: this.archivedSessions.filter((s: SessionSummary): boolean => s.hostId === hostId),
      projects: this.hostProjectsByHost[hostId] ?? [],
      noProject: this.noProjectByHost[hostId],
      tasks: this.tasks.filter((t: TaskSummary): boolean => t.hostId === hostId),
      taskSessions: this.taskSessions.filter((s: SessionSummary): boolean => s.hostId === hostId),
      artifacts: this.artifacts.filter(a => a.hostId === hostId),
      bots: this.bots.filter((b: BotView): boolean => b.hostId === hostId),
      botPins: this.botPinsByHost[hostId],
      botRequests: this.botRequests.filter((r: BotRequest): boolean => r.hostId === hostId),
      botChannels: this.botChannels.filter((c: BotChannelView): boolean => c.hostId === hostId),
      personalBotId: this.personalBotIdByHost[hostId] ?? null,
      personalRoutingMode: this.personalRoutingModeByHost[hostId],
      personalAgentSupported: this.hostSupportsPersonalAgent(hostId),
      botOrder: this.botOrderByHost[hostId] ?? undefined,
    }));
  }

  private isArchivedInSummaries(sessionId: string, summaries: Map<string, SessionSummary>): boolean {
    const seen = new Set<string>();
    let current = summaries.get(sessionId);
    while (current !== undefined && !seen.has(current.id)) {
      seen.add(current.id);
      if (current.archivedAt !== undefined) return true;
      const parentId = current.parentId;
      if (parentId === undefined || parentId.length === 0) break;
      current = summaries.get(parentId);
    }
    return false;
  }

  private isSessionArchivedOnHost(hostId: string, sessionId: string): boolean {
    const live = this.hostSummariesByHost.get(hostId);
    if (live !== undefined && live.size > 0) {
      return this.isArchivedInSummaries(sessionId, live);
    }
    const byId = new Map<string, SessionSummary>();
    const all = this.allHostSessions(hostId)
      .concat(this.archivedSessions.filter((s: SessionSummary): boolean => s.hostId === hostId));
    for (let i = 0; i < all.length; i++) {
      const s = all[i];
      const rawId = rawSessionIdOf(s.id, hostId);
      const rawParent = s.parentId !== undefined && s.parentId.length > 0
        ? rawSessionIdOf(s.parentId, hostId) : undefined;
      byId.set(rawId, withSessionChanges(s, { id: rawId, parentId: rawParent }));
    }
    return this.isArchivedInSummaries(sessionId, byId);
  }

  private isSessionDeletedOnHost(hostId: string, sessionId: string): boolean {
    const deleted = this.deletedSessionsByHost.get(hostId);
    if (deleted === undefined || !deleted.has(sessionId)) return false;
    const live = this.hostSummariesByHost.get(hostId);
    if (live !== undefined && live.has(sessionId)) return false;
    return true;
  }

  private deleteSavedThreads(hostId: string, sessionIds: string[]): void {
    if (sessionIds.length === 0) return;
    let deleted = this.deletedSessionsByHost.get(hostId);
    if (deleted === undefined) {
      deleted = new Set<string>();
      this.deletedSessionsByHost.set(hostId, deleted);
    }
    for (let i = 0; i < sessionIds.length; i++) {
      deleted.add(sessionIds[i]);
    }
    this.deviceCache?.removeSessions(hostId, sessionIds);
  }

  private forgetMissingSavedThreads(hostId: string, known: SessionSummary[], listed: string[]): void {
    const present = new Set<string>(listed);
    const missing: string[] = [];
    const seen = new Set<string>();
    const check = (id: string, origin: string | undefined): void => {
      if (seen.has(id)) return;
      seen.add(id);
      if (origin !== 'task' && origin !== 'routine' && origin !== 'unknown' && !present.has(id)) {
        missing.push(id);
      }
    };
    for (let i = 0; i < known.length; i++) {
      check(rawSessionIdOf(known[i].id, hostId), known[i].origin);
    }
    const prev = this.hostSummariesByHost.get(hostId);
    if (prev !== undefined) {
      prev.forEach((summary: SessionSummary, id: string): void => {
        check(id, summary.origin);
      });
    }
    if (missing.length > 0) this.deleteSavedThreads(hostId, missing);
  }

  private notifyReadAheadUpdate(): void {
    this.readAheads.forEach((ahead: ThreadReadAhead): void => {
      ahead.update();
    });
  }

  private stopReadAhead(hostId: string): void {
    const existing = this.readAheads.get(hostId);
    if (existing !== undefined) {
      this.readAheads.delete(hostId);
      existing.stop();
    }
  }

  private stopAllReadAheads(): void {
    const list = Array.from(this.readAheads.values());
    this.readAheads.clear();
    for (let i = 0; i < list.length; i++) {
      list[i].stop();
    }
  }

  private ensureReadAhead(hostId: string, client: HostSessions): ThreadReadAhead | undefined {
    const existing = this.readAheads.get(hostId);
    if (existing !== undefined) return existing;
    const cache = this.deviceCache;
    if (cache === null) return undefined;
    const source: ThreadReadAheadSource = {
      summaries: (): Map<string, SessionSummary> => {
        const liveClient = this.clients.get(hostId);
        if (liveClient !== undefined) {
          const current = liveClient.wire.allSummaries();
          if (current.size > 0 || !this.hostSummariesByHost.has(hostId)) return current;
        }
        return this.hostSummariesByHost.get(hostId) ?? new Map<string, SessionSummary>();
      },
      isInFront: (): boolean => this.foreground,
      isAwaited: (): boolean => {
        let waiting = false;
        this.clients.forEach((c: HostSessions): void => {
          if (c.isAwaited) waiting = true;
        });
        return waiting;
      },
      network: (): ThreadReadAheadNetwork | undefined => this.readAheadNetwork,
      follows: (sessionId: string): boolean => this.activeSessionId === hostId + '/' + sessionId,
      didReadAhead: (sessionId: string): void => {
        const fullId = hostId + '/' + sessionId;
        if (this.activeSessionId === fullId) return;
        if (this.threads[fullId] !== undefined) {
          this.threads = recordDropKey(this.threads, fullId);
        }
      },
    };
    const ahead = new ThreadReadAhead(
      hostId,
      cache,
      source,
      (sessionId: string): ReadAheadRequestHandle => {
        const active = client.startReadAhead(sessionId);
        const handle: ReadAheadRequestHandle = {
          promise: active.promise,
          cancel: (): void => client.cancelRequest(active.requestId),
        };
        return handle;
      },
      this.readAheadLimits,
      this.readAheadClock,
    );
    this.readAheads.set(hostId, ahead);
    return ahead;
  }

  private syncReadAheadSummaries(hostId: string): void {
    const client = this.clients.get(hostId);
    if (client === undefined) return;
    const prev = this.hostSummariesByHost.get(hostId);
    const next = client.wire.allSummaries();
    this.hostSummariesByHost.set(hostId, next);
    const ahead = this.readAheads.get(hostId);
    if (ahead === undefined) return;
    let touched = false;
    let newlyArchived = false;
    next.forEach((summary: SessionSummary, id: string): void => {
      const old = prev?.get(id);
      if (old !== undefined) {
        if (old.updatedAt !== summary.updatedAt ||
            old.status !== summary.status ||
            old.attention !== summary.attention ||
            old.pendingRequestCount !== summary.pendingRequestCount ||
            old.archivedAt !== summary.archivedAt ||
            old.parentId !== summary.parentId ||
            old.origin !== summary.origin ||
            old.prepared !== summary.prepared) {
          touched = true;
          ahead.changed(old, summary);
        }
      } else {
        touched = true;
      }
      if (summary.archivedAt !== undefined && old?.archivedAt === undefined) {
        newlyArchived = true;
      }
    });
    if (prev !== undefined) {
      prev.forEach((_old: SessionSummary, id: string): void => {
        if (!next.has(id)) touched = true;
      });
    }
    if (newlyArchived) ahead.tidy();
    if (touched) ahead.update();
  }

  private saveThreadToCache(hostId: string, sessionId: string): void {
    if (this.isSessionArchivedOnHost(hostId, sessionId) || this.isSessionDeletedOnHost(hostId, sessionId)) {
      return;
    }
    if (this.demoOnly || this.demoHosts.has(hostId)) return;
    const id = hostId + '/' + sessionId;
    this.deviceCache?.saveThread(hostId, sessionId, () => {
      if (this.isSessionArchivedOnHost(hostId, sessionId) || this.isSessionDeletedOnHost(hostId, sessionId)) {
        return undefined;
      }
      const thread = this.threads[id];
      return thread === undefined ? undefined : { savedAt: Date.now(), thread };
    });
  }

  private receiveUpdate(hostId: string, update: LiveSessionUpdate): void {
    // These callers merge only the requested fields, after checking for newer events.
    if (IOS_PARITY_UI && (update.ack?.method === 'projects.pin' || update.ack?.method === 'tasks.update')) return;
    if (IOS_PARITY_UI && update.ack?.method === 'tasks.get') {
      const task = update.taskChanged ?? update.taskView?.summary;
      if (task && this.taskUpdates.get(hostId + '/' + task.id)?.checkRequest === update.ack.requestId) return;
    }
    if (update.sessionListRemovedIds !== undefined) {
      for (const sessionId of update.sessionListRemovedIds) this.discardSessionDraft(hostId + '/' + sessionId);
      this.deviceCache?.pictures?.of(hostId).forget(update.sessionListRemovedIds);
      this.deleteSavedThreads(hostId, update.sessionListRemovedIds);
    } else if (update.listedSessionIds !== undefined) {
      const known = this.allHostSessions(hostId)
        .concat(this.archivedSessions.filter((s: SessionSummary): boolean => s.hostId === hostId));
      this.deviceCache?.pictures?.of(hostId).forgetMissing(known, update.listedSessionIds);
      this.forgetMissingSavedThreads(hostId, known, update.listedSessionIds);
    }
    if (update.publishedMarks !== undefined) {
      const marks = new Map(this.publishedArtifacts);
      marks.set(hostId, update.publishedMarks);
      this.publishedArtifacts = marks;
    }
    if (update.artifactsChanged) {
      this.artifactsRevision++;
      this.artifactHostsRead.delete(hostId);
      if (this.libraryVisible || this.activeSessionId?.startsWith(hostId + '/') || this.artifactTitles?.needed() ||
        this.artifactLoading.includes(hostId)) {
        void this.refreshArtifacts(hostId);
      }
    }
    if (update.viewers !== undefined) {
      this.sessionViewers = recordSet(this.sessionViewers, hostId + '/' + update.viewers.sessionId, update.viewers.viewers);
    }
    if (update.filesChanged !== undefined) {
      const key = this.projectFileWatchKey(hostId, update.filesChanged);
      this.projectFileWatches.get(key)?.listeners.forEach((notify: () => void): void => notify());
    }
    if (update.gitStatus !== undefined) {
      this.gitStatusByKey = recordSet(this.gitStatusByKey, hostId + '\n' + update.gitStatus.projectPath, update.gitStatus);
    }
    const visibleNotificationHost = (update.mutedSessions !== undefined || update.notificationsState !== undefined) &&
      tabComputers(this.hosts).some((host: HostSummary): boolean => host.id === hostId);
    if (visibleNotificationHost && update.mutedSessions !== undefined) {
      this.mutedSessionsByHost = recordSet(this.mutedSessionsByHost, hostId, update.mutedSessions);
    }
    if (update.removedAgentId !== undefined) {
      const removed = update.removedAgentId;
      const live = this.hostAgentsByHost[hostId] ?? [];
      const rich = this.hostRichAgentsByHost[hostId] ?? [];
      const all = this.allAgentsByHost[hostId] ?? [];
      this.hostAgentsByHost = recordSet(this.hostAgentsByHost, hostId, live.filter((a: LiveAgent): boolean => a.id !== removed));
      this.setHostRichAgents(hostId, rich.filter((a: RichAgentStatus): boolean => a.id !== removed));
      this.allAgentsByHost = recordSet(this.allAgentsByHost, hostId, all.filter((a: LiveAgentStatus): boolean => a.id !== removed));
      this.removalRevision = recordSet(this.removalRevision, hostId, (this.removalRevision[hostId] ?? 0) + 1);
    }
    if (update.agents !== undefined) {
      this.hostAgentsByHost = recordSet(this.hostAgentsByHost, hostId, update.agents);
    }
    // HostSessions publishes before the awaiting caller resumes. Only readProjectList applies list replies.
    if (update.projects !== undefined && update.ack?.method !== 'projects.list') {
      const client = this.clients.get(hostId);
      this.hostProjectsByHost = recordSet(this.hostProjectsByHost, hostId, update.projects);
      if (client) {
        this.lastProjectList.set(client, ++this.listReadSequence);
        this.projectListGeneration.set(client, this.hostConnectionGeneration(hostId));
      }
      if (update.ack === undefined && this.onCardProjects) this.onCardProjects(hostId);
      else this.onSessionCardChange?.();
      this.projectsLoadedHosts = recordSet(this.projectsLoadedHosts, hostId, true);
      this.saveListsToCache(hostId);
    }
    if (update.updatedProject !== undefined) {
      this.upsertHostProject(hostId, update.updatedProject);
    }
    // The awaiting caller checks the connection that requested projects.noProject.
    if (update.noProject !== undefined && update.ack?.method !== 'projects.noProject') {
      const hadSidebarPins = this.hostSupportsSidebarPins(hostId);
      const client = this.clients.get(hostId);
      if (client && update.ack === undefined) {
        if (update.noProject.sidebarPins === true) {
          this.sidebarPinsGeneration.set(client, this.sidebarPinsConnection(hostId, client));
        } else {
          this.sidebarPinsGeneration.delete(client);
        }
      }
      this.noProjectByHost = recordSet(this.noProjectByHost, hostId, update.noProject);
      this.saveListsToCache(hostId);
      if (!hadSidebarPins && update.noProject.sidebarPins === true) {
        void this.refreshBotGroups(hostId);
      }
    }
    if (update.workflowSuggestion !== undefined) {
      this.upsertWorkflowSuggestion(hostId, update.workflowSuggestion);
    }
    if (update.deviceJoin && this.connections.has(hostId) && this.hostOnline(hostId)) {
      this.recentJoins.receive(this.pairingHostMeta(hostId), update.deviceJoin);
      this.publishDeviceJoins();
    }
    if (update.discoveryEvent !== undefined) {
      void this.handleDiscoveryEvent(hostId, update.discoveryEvent);
    }
    if (update.remoteChanged !== undefined) {
      this.applyRemoteStatusRaw(hostId, update.remoteChanged);
    }
    if (update.settingsChanged !== undefined) {
      this.applyRemoteSettingsRaw(hostId, update.settingsChanged);
    }
    if (update.cloudEnabled !== undefined) {
      this.setHostCloudEnabled(hostId, update.cloudEnabled);
    }
    if (update.promptSuggestions !== undefined) {
      this.promptSuggestionsByHost = recordSet(this.promptSuggestionsByHost, hostId, update.promptSuggestions);
    }
    if (update.starState !== undefined) {
      this.applyStarState(hostId, update.starState);
    }
    if (update.browserTabsEvent !== undefined) {
      const qualifiedId = hostId + '/' + update.browserTabsEvent.sessionId;
      this.browserTabReads.delete(qualifiedId);
      this.browserTabsBySession = recordSet(this.browserTabsBySession, qualifiedId, update.browserTabsEvent.tabs);
    }
    if (update.botChanged !== undefined) this.upsertBot(update.botChanged, update.ack === undefined);
    if (update.botRemovedId !== undefined) this.removeBotLocal(hostId, update.botRemovedId);
    if (update.botPersonalState !== undefined) this.applyPersonalState(hostId, update.botPersonalState);
    if (update.botOrder !== undefined) this.applyBotOrder(hostId, update.botOrder);
    if (update.botGroups !== undefined) {
      this.botPinsByHost = recordSet(this.botPinsByHost, hostId, update.botGroups.pins ?? {});
      this.saveListsToCache(hostId);
    }
    if (update.botRequest !== undefined) this.upsertBotRequest(update.botRequest);
    if (update.botRequests !== undefined) this.upsertBotRequests(hostId, update.botRequests);
    if (update.botMemoryProposals !== undefined) {
      const key = `${hostId}/${update.botMemoryProposals.botId}`;
      this.botMemoryProposalsByKey = recordSet(this.botMemoryProposalsByKey, key, update.botMemoryProposals.proposals);
    }
    if (update.botTargetsChanged === true) {
      void this.refreshBotTargets(hostId);
    }
    if (update.sshVaultSnapshot !== undefined && update.ack === undefined) {
      this.receiveSshVault(hostId, update.sshVaultSnapshot);
    }
    if (update.sshLeases !== undefined) {
      this.sshLeasesByHost = recordSet(this.sshLeasesByHost, hostId, update.sshLeases);
      this.sshLeasesLoadedHosts.add(hostId);
    }
    if (update.botChannels !== undefined) {
      this.botChannels = this.botChannels.filter((c: BotChannelView): boolean => c.hostId !== hostId)
        .concat(update.botChannels);
      this.saveListsToCache(hostId);
    }
    let selectionDirty = false;
    let listsDirty = false;
    if (update.routineSessions !== undefined) this.replaceRoutineSessions(hostId, update.routineSessions);
    if (update.botSessions !== undefined) {
      const prevBot = this.botSessions;
      const nextHostBot = update.botSessions.map((s: SessionSummary): SessionSummary => this.qualifySession(hostId, s));
      this.botSessions = prevBot.filter((s: SessionSummary): boolean => s.hostId !== hostId).concat(nextHostBot);
      this.emitTurnCompletions(hostId, prevBot, nextHostBot);
      selectionDirty = true;
    }
    if (update.subSessions !== undefined) {
      const prevSub = this.subSessions;
      const nextHostSub = update.subSessions.map((s: SessionSummary): SessionSummary => this.qualifySession(hostId, s));
      this.subSessions = prevSub.filter((s: SessionSummary): boolean => s.hostId !== hostId).concat(nextHostSub);
      this.emitTurnCompletions(hostId, prevSub, nextHostSub);
      selectionDirty = true;
      listsDirty = true;
    }
    if (update.taskSessions !== undefined) {
      const prevTask = this.taskSessions;
      const nextHostTask = update.taskSessions.map((s: SessionSummary): SessionSummary =>
        withSessionChanges(s, { id: hostId + '/' + s.id }));
      this.taskSessions = prevTask.filter((s: SessionSummary): boolean => s.hostId !== hostId).concat(nextHostTask);
      this.emitTurnCompletions(hostId, prevTask, nextHostTask);
      this.syncSelection();
      this.saveListsToCache(hostId);
    }
    if (update.taskView !== undefined) this.upsertTaskView(hostId, update.taskView);
    if (update.taskChanged !== undefined) this.upsertTask(update.taskChanged);
    if (update.taskRemovedId !== undefined) this.removeTaskLocal(hostId, update.taskRemovedId);
    if (update.taskChanged !== undefined || update.taskRemovedId !== undefined) this.scheduleNotificationSync();
    // Only the owner of a list request can reconcile its reply with intervening events.
    if (update.fullRoutines !== undefined && update.ack?.method !== 'routines.list') {
      this.installRoutineList(hostId, update.fullRoutines);
      listsDirty = true;
    }
    if (update.routineChanged !== undefined) {
      this.upsertRoutineLocal(update.routineChanged);
      listsDirty = true;
    }
    if (update.routineRemovedId !== undefined) {
      this.removeRoutineLocal(hostId, update.routineRemovedId);
      listsDirty = true;
    }
    if (update.routineRunEvent !== undefined) {
      const active = this.routineFor(hostId, update.routineRunEvent.routineId)?.activeRun;
      this.recordRoutineRunLocal(hostId, update.routineRunEvent);
      if (tellsRunEnd(active, update.routineRunEvent)) this.emitRoutineRunCompletion(hostId, update.routineRunEvent);
      listsDirty = true;
    }
    // List replies must pass the request and connection checks in refreshWorkflows.
    if (update.workflows !== undefined && update.ack?.method !== 'workflows.list') {
      this.setWorkflowList(hostId, update.workflows, update.unreadableWorkflows);
      this.workflowsErrorByHost = recordDropKey(this.workflowsErrorByHost, hostId);
      this.workflowsFallbackErrorByHost.delete(hostId);
    }
    if (update.workflowEntry !== undefined) {
      this.upsertWorkflowLocal(update.workflowEntry);
    }
    if (update.workflowsChanged === true) {
      void this.refreshWorkflows(hostId);
    }
    if (update.agentOptionChanged !== undefined) {
      const option = update.agentOptionChanged;
      this.optionUpdates.get(hostId)?.set(option.agentId, option);
      const rows = (this.agentOptionsByHost[hostId] ?? []).slice();
      const index = rows.findIndex((row: AgentStartOptions): boolean => row.agentId === option.agentId);
      if (index < 0) rows.push(option);
      else rows[index] = option;
      this.agentOptionsByHost = recordSet(this.agentOptionsByHost, hostId, rows);
    }
    if (update.allAgents !== undefined) {
      this.allAgentsByHost = recordSet(this.allAgentsByHost, hostId, update.allAgents);
    } else if (update.agentChanged !== undefined) {
      const changed = update.agentChanged;
      const current = this.allAgentsByHost[hostId] ?? [];
      const index = current.findIndex((agent: LiveAgentStatus) => agent.id === changed.id);
      if (index >= 0) {
        const next = current.slice();
        next[index] = changed;
        this.allAgentsByHost = recordSet(this.allAgentsByHost, hostId, next);
      }
    }
    if (update.richAgents !== undefined) {
      this.setHostRichAgents(hostId, update.richAgents);
    }
    if (update.richAgentChanged !== undefined) {
      const current = this.hostRichAgentsByHost[hostId] ?? [];
      let replaced = false;
      const next: RichAgentStatus[] = [];
      for (let i = 0; i < current.length; i++) {
        if (current[i].id === update.richAgentChanged.id) {
          next.push(update.richAgentChanged);
          replaced = true;
        } else {
          next.push(current[i]);
        }
      }
      if (!replaced) next.push(update.richAgentChanged);
      this.setHostRichAgents(hostId, next);
    }
    if (update.hostDetails !== undefined) {
      this.hostDetailsByHost = recordSet(this.hostDetailsByHost, hostId, update.hostDetails);
      this.hostAdminRevision++;
      this.hostUpdatesRevision++;
    }
    if (update.hostSettings !== undefined) {
      this.failedSettings.delete(hostId);
      this.hostSettingsByHost = recordSet(this.hostSettingsByHost, hostId, update.hostSettings);
      this.hostAdminRevision++;
    }
    if (update.forwardsStatus !== undefined) {
      this.hostForwardsByHost = recordSet(this.hostForwardsByHost, hostId, update.forwardsStatus);
      this.remoteAccessRevision++;
    }
    if (update.inboxStatus !== undefined) {
      this.hostInboxByHost = recordSet(this.hostInboxByHost, hostId, update.inboxStatus);
      this.remoteAccessRevision++;
    }
    if (update.diagnosticsStatus !== undefined) {
      this.hostDiagnosticsByHost = recordSet(this.hostDiagnosticsByHost, hostId, update.diagnosticsStatus);
      this.hostAdminRevision++;
    }
    if (update.computerUseStatus !== undefined) {
      this.hostComputerUseByHost = recordSet(this.hostComputerUseByHost, hostId, update.computerUseStatus);
      this.hostAdminRevision++;
    }
    if (update.updateStatus !== undefined && this.hostOnline(hostId)) {
      this.applyHostUpdateStatus(hostId, update.updateStatus);
    }
    if (update.appIssue !== undefined) {
      this.appIssues = update.appIssue.length > 0
        ? recordSet(this.appIssues, hostId, update.appIssue)
        : recordDropKey(this.appIssues, hostId);
    }
    if (update.hostLoad !== undefined) {
      const nextLoad = appendLiveLoad(this.hostLoadByHost[hostId], update.hostLoad, Date.now());
      this.hostLoadByHost = recordSet(this.hostLoadByHost, hostId, nextLoad);
      this.hostLoadRevision++;
    }
    if (update.sharingStatus !== undefined) {
      this.hostSharingByHost = recordSet(this.hostSharingByHost, hostId, update.sharingStatus);
      this.hostAdminRevision++;
    }
    if (update.pluginsChanged === true) {
      void this.refreshCommands(hostId, true);
      this.invalidatePluginRefs(hostId);
    }
    if (update.installedPlugins !== undefined) {
      this.hostPluginsByHost = recordSet(this.hostPluginsByHost, hostId, update.installedPlugins);
      this.hostAdminRevision++;
    } else if (update.pluginsChanged === true) {
      void this.refreshHostPlugins(hostId);
    }
    if (visibleNotificationHost && update.notificationsState !== undefined) {
      // Older releases stored the preference before they could send reminders.
      // Hide it from both individual switches and the choices copied between computers.
      if (update.notificationsState.choices.subscriptionExpiry !== undefined && this.predatesExpiryNotices(hostId)) {
        update.notificationsState.choices.subscriptionExpiry = undefined;
      }
      this.hostNotificationsByHost = recordSet(this.hostNotificationsByHost, hostId, update.notificationsState);
      const replay = this.subscriptionInbox?.confirmed(hostId, update.ack?.requestId);
      if (replay) this.publishHostEvent(hostId, replay);
      this.scheduleNotificationSync();
      this.hostAdminRevision++;
    }
    if (update.hostEnvironment !== undefined) {
      this.hostEnvironmentByHost = recordSet(this.hostEnvironmentByHost, hostId, update.hostEnvironment);
      this.hostAdminRevision++;
    }
    if (update.memoryChanged === true) {
      this.hostMemoryRevision++;
    }
    if (update.providersChanged === true) {
      void this.refreshHostProviders(hostId);
    }
    if (update.agentProvidersChanged !== undefined) {
      void this.refreshAgentProviders(hostId);
    }
    if (update.agentInboxEvent !== undefined) {
      this.agentInboxState = applyAgentInboxEvent(this.agentInboxState, hostId, update.agentInboxEvent);
      this.agentInboxRevision++;
    }
    if (update.agentSignInLink !== undefined) {
      const linkEvent = update.agentSignInLink;
      this.agentSignInLinkListeners.forEach((listener: AgentSignInLinkListener): void => {
        try {
          listener(hostId, linkEvent);
        } catch {
          // Keep dispatching to remaining listeners.
        }
      });
  }

    if (update.hostAttention !== undefined) {
      this.attentionEventHosts.add(hostId);
      this.emitHostAttentionTurn(hostId, update.hostAttention);
    }
    if (update.hostEvent !== undefined) {
      const ev = update.hostEvent;
      if (ev.type === 'attention') {
        this.attentionEventHosts.add(hostId);
      }
      if (ev.type === 'devices.restarted') {
        this.deviceListWatchersByHost.get(hostId)?.onDevicesRestarted();
      }
      if (ev.type === 'terminal') {
        const parsedTerm = parseTerminalWireEvent(ev.type, ev.raw);
        if (parsedTerm !== null && parsedTerm.kind === 'terminal.allowed' && parsedTerm.allowed !== undefined) {
          const allowedVal = parsedTerm.allowed;
          this.hosts = this.hosts.map((h: HostSummary): HostSummary => {
            if (h.id !== hostId) return h;
            return {
              id: h.id,
              name: h.name,
              version: h.version,
              platform: h.platform,
              connection: h.connection,
              signal: h.signal,
              connectionReason: h.connectionReason,
              latencyMs: h.latencyMs,
              addresses: h.addresses,
              activeSessions: h.activeSessions,
              needsYouCount: h.needsYouCount,
              pairedAt: h.pairedAt,
              restoredAt: h.restoredAt,
              cpuPercent: h.cpuPercent,
              memoryPercent: h.memoryPercent,
              terminalAllowed: allowedVal,
              pushSupported: h.pushSupported,
              loadSupported: h.loadSupported,
              personalAgentSupported: h.personalAgentSupported,
              queueReorderSupported: h.queueReorderSupported,
              cloudEnabled: h.cloudEnabled,
              relayPreference: h.relayPreference,
              relayOrigin: h.relayOrigin,
              relayIsOwn: h.relayIsOwn,
              relayRegion: h.relayRegion,
            };
          });
        }
      }
      if (ev.type === 'session.patches' || ev.type === 'session.patch' ||
        ev.type === 'swarm.changed' || ev.type === 'swarm.snapshot') {
        const rawSid = swarmEventSessionId(ev.type, ev.raw);
        if (rawSid.length > 0) {
          const swSnap = extractSwarmFromHostEvent(ev.type, ev.raw, rawSid);
          if (swSnap !== null) {
            registerSwarmFullSnapshot(rawSid, swSnap);
            registerSwarmFullSnapshot(`${hostId}/${rawSid}`, swSnap);
            this.swarmRevision++;
          }
        }
      }
      this.publishHostEvent(hostId, ev);
    }
    if (update.archivedSessions !== undefined) {
      this.archivedSessions = this.archivedSessions.filter((s: SessionSummary): boolean => s.hostId !== hostId)
        .concat(update.archivedSessions.map((s: SessionSummary): SessionSummary => this.qualifySession(hostId, s)));
      selectionDirty = true;
      listsDirty = true;
    }
    if (update.sessions) {
      const prevTop = this.sessions;
      const nextHostTop = update.sessions.map((s: SessionSummary) => this.qualifySession(hostId, s));
      this.sessions = prevTop.filter((s: SessionSummary) => s.hostId !== hostId).concat(nextHostTop);
      this.emitTurnCompletions(hostId, prevTop, nextHostTop);
      this.onSessionCardChange?.(this.sessionCardListReady(hostId) ? hostId : undefined);
      this.onCardUsage?.();
      selectionDirty = true;
      listsDirty = true;
    }
    if (selectionDirty) this.syncSelection();
    if (listsDirty) {
      this.saveListsToCache(hostId);
      this.refreshPendingAsks();
      this.swarmRevision++;
    }
    if (update.hostNow !== undefined) this.takeHostClock(hostId, update.hostNow);
    else if (listsDirty) this.measureHostClock(hostId);
    const thread = update.thread;
    if (thread) {
      const id = hostId + '/' + thread.sessionId;
      const resumeHeld = id === this.activeSessionId && this.activeDraft.held.length > 0 && !this.canSend(id);
      const prevOptimistic = this.optimisticQueueBySession.get(id) ?? null;
      const incomingIds = queueOrderIds(thread.queuedMessages);
      const nextOptimistic = reconcileOptimisticQueueOrder(prevOptimistic, id, incomingIds);
      if (nextOptimistic === null) {
        this.optimisticQueueBySession.delete(id);
        if (prevOptimistic !== null && !prevOptimistic.settled && !queueIdsEqual(prevOptimistic.orderedIds, incomingIds)) {
          this.bumpQueueMoveEpoch(id);
        }
      } else {
        this.optimisticQueueBySession.set(id, nextOptimistic);
      }
      this.installThread(id, thread);
      const settled = this.clients.get(hostId)?.wire.takeSettledOptimistic(thread.sessionId) ?? [];
      this.sendCoordinator.onThreadUpdated(id, settled, false);
      if (resumeHeld && this.canSend(id)) this.scheduleHeld(id);
      this.saveThreadToCache(hostId, thread.sessionId);
    }
    if (update.preparedSessionId !== undefined && update.preparedConfig !== undefined) {
      const key = hostId + '/' + update.preparedSessionId;
      this.preparedConfigsByKey = recordSet(this.preparedConfigsByKey, key, update.preparedConfig);
    }
    if (update.sessions !== undefined || update.subSessions !== undefined ||
        update.archivedSessions !== undefined || update.botSessions !== undefined ||
        update.taskSessions !== undefined || update.summary !== undefined ||
        update.removedSessionIds !== undefined || update.removedSessionId !== undefined ||
        update.listedSessionIds !== undefined) {
      this.syncReadAheadSummaries(hostId);
    }
    if (update.removedSessionIds !== undefined) {
      for (const sessionId of update.removedSessionIds) {
        this.clearPreparedState(hostId, sessionId);
        this.discardSessionDraft(hostId + '/' + sessionId);
      }
      this.deviceCache?.pictures?.of(hostId).forget(update.removedSessionIds);
      this.deleteSavedThreads(hostId, update.removedSessionIds);
    }
    if (update.removedSessionId) {
      this.clearPreparedState(hostId, update.removedSessionId);
      this.discardSessionDraft(hostId + '/' + update.removedSessionId);
      this.deleteSavedThreads(hostId, [update.removedSessionId]);
    }
    if (update.removedSessionId && this.activeSessionId === hostId + '/' + update.removedSessionId) {
      this.closeSession();
    }
    if (update.resyncSessionId && !update.error?.requestId) {
      this.requestResync(hostId + '/' + update.resyncSessionId);
    }
  }

  private hostUsesAttentionEvents(hostId: string): boolean {
    const version = this.hostById(hostId)?.version;
    return hostSupportsAttentionEvents(version, this.attentionEventHosts.has(hostId));
  }

  private emitHostAttentionTurn(hostId: string, attention: HostAttentionNotice): void {
    if (attention.kind !== 'turn-ended' && attention.kind !== 'error' && attention.kind !== 'routine-ended') {
      return;
    }
    const hook = this.onTurnCompleted;
    if (hook === null) return;
    const fullSessionId = attention.sessionId.length > 0 ? `${hostId}/${attention.sessionId}` : '';
    if (fullSessionId.length > 0 && this.isSessionMuted(fullSessionId)) return;
    const isError = attention.kind === 'error';
    const isRoutineNotice = attention.kind === 'routine-ended';
    const choices = this.hostNotificationsByHost[hostId]?.choices;
    if (choices !== undefined) {
      if (isError && choices.errors === false) return;
      if (isRoutineNotice && choices.routines === false) return;
      if (!isError && !isRoutineNotice && choices.turnEnded === false) return;
    }
    const session = fullSessionId.length > 0 ? this.findSession(fullSessionId) : undefined;
    const hostName = this.hostById(hostId)?.name ?? hostId;
    const notice: TurnNoticeKind = isError
      ? 'failed'
      : (session?.phase === 'background' ? 'replied' : 'finished');
    const isSubtask = session !== undefined
      ? (session.origin === 'subagent' || session.origin === 'task' || session.origin === 'routine' ||
        session.origin === 'bot_work' || (session.parentId !== undefined && session.parentId.length > 0))
      : isRoutineNotice;
    const isBot = session !== undefined
      ? (session.origin === 'bot_main' || session.bot !== undefined)
      : attention.soundScenario === 'bot';
    hook({
      hostId,
      hostName,
      sessionId: fullSessionId,
      sessionTitle: attention.title.length > 0 ? attention.title : (session?.title ?? ''),
      agentName: session?.agentName,
      summaryText: attention.body.length > 0 ? attention.body : (session?.description ?? ''),
      isError,
      notice,
      backgroundTasks: session?.backgroundTasks,
      isRoutine: isRoutineNotice || session?.origin === 'routine' || session?.routine !== undefined,
      isSubtask,
      isBot,
      sessionOrigin: session?.origin ?? (isRoutineNotice ? 'routine' : undefined),
      parentId: session?.parentId,
      soundScenario: attention.soundScenario,
      routineId: session?.routine?.routineId,
    }, this.foreground, this.activeSessionId);
  }

  private emitTurnCompletions(
    hostId: string,
    prevList: ReadonlyArray<SessionSummary>,
    nextHostList: ReadonlyArray<SessionSummary>,
  ): void {
    const hook = this.onTurnCompleted;
    if (hook === null) return;
    const usesAttention = this.hostUsesAttentionEvents(hostId);
    const prevById: Map<string, SessionSummary> = new Map();
    for (let i = 0; i < prevList.length; i++) {
      if (prevList[i].hostId === hostId) prevById.set(prevList[i].id, prevList[i]);
    }
    const hostName = this.hostById(hostId)?.name ?? hostId;
    let cachedBotHomeSnapshots: BotHomeHostSnapshot[] | undefined = undefined;
    const getBotHomeSnapshots: BotHomeHostSnapshotProvider = (): ReadonlyArray<BotHomeHostSnapshot> => {
      if (cachedBotHomeSnapshots === undefined) {
        cachedBotHomeSnapshots = this.botHomeHostSnapshots();
      }
      return cachedBotHomeSnapshots;
    };
    for (let i = 0; i < nextHostList.length; i++) {
      const next = nextHostList[i];
      const prev = prevById.get(next.id);
      if (prev === undefined) continue;
      const notice = turnNotice(prev, next);
      if (notice === null) continue;
      // Hosts with attention support decide via filtered `attention` events which finished/failed turns alert;
      // keep quiet background-task updates (`left`/`allDone`/`resumed`) so already-shown notices update in place.
      if (usesAttention && !isQuietTurnNotice(notice)) continue;
      if (!isQuietTurnNotice(notice) && this.isSessionMuted(next.id)) continue;
      const isError = notice === 'failed';
      const kind: NotificationKindKey = next.origin === 'routine' || next.routine !== undefined ? 'routines' :
        next.origin === 'task' ? 'tasks' : isError ? 'errors' : 'turnEnded';
      if (!this.allowsLocalNotification(hostId, kind)) continue;
      const supportsPersonal = this.hostSupportsPersonalAgent(hostId);
      if (shouldSuppressBotWorkCompletionNotification(next.origin, supportsPersonal, isError)) {
        continue;
      }
      const isSubtask = next.origin === 'subagent' || next.origin === 'task' || next.origin === 'routine' ||
        next.origin === 'bot_work' || (next.parentId !== undefined && next.parentId.length > 0);
      const isBot = next.origin === 'bot_main' || next.bot !== undefined;
      const botId = next.bot?.botId;
      const botHomeHostId = this.resolveBotHomeHost(hostId, next.bot, getBotHomeSnapshots);
      const canOpenBotHome = isBot && this.hasPairedHost(botHomeHostId);
      const botView = botId !== undefined && canOpenBotHome ? this.botById(botHomeHostId, botId) : undefined;
      const chatSessionId = rawSessionIdOf(next.id, hostId);
      const latestReq = (!isBot || canOpenBotHome)
        ? selectTurnCompletionRequest(
          chatSessionId,
          next.bot?.requestId,
          this.botRequests,
          this.bots,
          isBot ? botHomeHostId : hostId,
          prev.updatedAt,
          this.notifiedDeliverableRequestIds,
        )
        : undefined;
      if (latestReq !== undefined) {
        this.notifiedDeliverableRequestIds.add(latestReq.id);
        if (this.notifiedDeliverableRequestIds.size > 200) {
          let oldest = '';
          this.notifiedDeliverableRequestIds.forEach((reqId: string): void => {
            if (oldest.length === 0) oldest = reqId;
          });
          if (oldest.length > 0) this.notifiedDeliverableRequestIds.delete(oldest);
        }
      }
      const reqDeliverables = deliverablesOfRequest(latestReq);
      // Work reports to the chat that asked for it, which is where its notification leads.
      const work = next.origin === 'bot_work' && canOpenBotHome ? this.botRequests.find((r: BotRequest): boolean =>
        r.hostId === botHomeHostId && r.id === next.bot?.requestId) : undefined;
      const place = work !== undefined ? botReportPlace(work, this.bots) : undefined;
      const chatId = canOpenBotHome
        ? (place?.chatId ?? (botView !== undefined ? botChatForSessionId(botView, chatSessionId)?.id : undefined))
        : undefined;
      const resolvedBotId = canOpenBotHome
        ? (place !== undefined && place.botId.length > 0 ? place.botId : botId)
        : undefined;
      hook({
        hostId,
        botHomeHostId: isBot ? (canOpenBotHome ? botHomeHostId : null) : undefined,
        hostName,
        sessionId: next.id,
        sessionTitle: next.title,
        agentName: next.agentName,
        summaryText: next.description ?? '',
        isError: notice === 'failed',
        notice,
        backgroundTasks: next.backgroundTasks,
        isRoutine: next.origin === 'routine' || next.routine !== undefined,
        isSubtask,
        isBot,
        sessionOrigin: next.origin,
        parentId: next.parentId,
        routineId: next.routine?.routineId,
        botId: resolvedBotId,
        chatId,
        botName: botView?.name ?? next.bot?.botName,
        requestId: next.bot?.requestId ?? latestReq?.id,
        deliverableCount: reqDeliverables.length > 0 ? reqDeliverables.length : undefined,
        primaryDeliverable: primaryDeliverableOf(reqDeliverables),
        supportsPersonalAgent: supportsPersonal,
      }, this.foreground, this.activeSessionId);
    }
  }

  private emitRoutineRunCompletion(hostId: string, run: RoutineRun): void {
    const hook = this.onTurnCompleted;
    if (hook === null) return;
    if (!this.allowsLocalNotification(hostId, 'routines')) return;
    const isSucceeded = run.status === 'succeeded';
    const isFailed = run.status === 'failed' || run.status === 'timed_out';
    if (!isSucceeded && !isFailed) return;
    const hostName = this.hostById(hostId)?.name ?? hostId;
    let routineName = run.routineId;
    for (let i = 0; i < this.routines.length; i++) {
      if (this.routines[i].hostId === hostId && this.routines[i].id === run.routineId) {
        routineName = this.routines[i].name;
        break;
      }
    }
    hook({
      hostId,
      hostName,
      sessionId: run.sessionId !== undefined && run.sessionId.length > 0 ? `${hostId}/${run.sessionId}` : '',
      sessionTitle: routineName,
      summaryText: isFailed ? (run.error?.message ?? '') : (run.output ?? ''),
      isError: isFailed,
      isRoutine: true,
      isSubtask: true,
      sessionOrigin: 'routine',
      routineId: run.routineId,
    }, this.foreground, this.activeSessionId);
  }

  private closeClient(hostId: string): void {
    this.subscriptionInbox?.disconnect(hostId);
    this.forgetComposerLists(hostId);
    this.agentOptionsByHost = recordDropKey(this.agentOptionsByHost, hostId);
    this.disconnectGitWatches(hostId, true);
    this.stopReadAhead(hostId);
    this.hostSummariesByHost.delete(hostId);
    this.deletedSessionsByHost.delete(hostId);
    this.cancelSessionShow(hostId);
    this.clients.get(hostId)?.close();
    this.clients.delete(hostId);
    this.setHostSlow(hostId, false);
  }

  private cancelSessionShow(hostId: string): void {
    const pending = this.sessionShows.get(hostId);
    if (pending === undefined) return;
    this.sessionShows.delete(hostId);
    clearTimeout(pending.timer);
    if (pending.request !== undefined) pending.client.cancelRequest(pending.request.id);
  }

  private reportSession(hostId: string, sessionId: string | null): void {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) return;
    let pending = this.sessionShows.get(hostId);
    if (pending === undefined) {
      pending = { client, sessionId, timer: -1, delay: 1000 };
      this.sessionShows.set(hostId, pending);
    } else {
      if (pending.sessionId === sessionId) return;
      pending.sessionId = sessionId;
      pending.delay = 1000;
      clearTimeout(pending.timer);
      if (pending.request !== undefined) return;
    }
    void this.sendSessionShow(hostId, pending);
  }

  private async sendSessionShow(hostId: string, pending: PendingSessionShow): Promise<void> {
    const sessionId = pending.sessionId;
    const client = pending.client;
    pending.request = client.wire.show(sessionId === null ? [] : [sessionId]);
    let retry = false;
    try {
      await client.call(pending.request);
    } catch (error) {
      retry = !this.isMethodUnavailable(error as Error);
    }
    if (this.sessionShows.get(hostId) !== pending) return;
    pending.request = undefined;
    // Never replay a failed report after a newer screen has replaced it.
    if (pending.sessionId !== sessionId) {
      void this.sendSessionShow(hostId, pending);
    } else if (retry && this.hostOnline(hostId)) {
      pending.timer = setTimeout((): void => {
        if (this.sessionShows.get(hostId) === pending && this.hostOnline(hostId)) {
          void this.sendSessionShow(hostId, pending);
        }
      }, pending.delay);
      pending.delay = Math.min(30000, pending.delay * 2);
    } else {
      this.sessionShows.delete(hostId);
    }
  }

  private clearSessionRead(): void {
    const read = this.sessionRead;
    this.sessionRead = null;
    if (read === null) return;
    for (const request of read.requests) read.client.cancelRequest(request.id);
  }

  closeSession(): void {
    this.openGeneration++;
    this.clearSessionRead();
    this.clearResync();
    this.drafts.close();
    const id = this.activeSessionId;
    this.activeSessionId = null;
    this.readySession = null;
    this.threadError = null;
    this.sessionIssue = '';
    this.activeThread = { sessionId: '', entries: [], queuedMessages: [] };
    this.activeRunState = 'idle';
    this.activeConversationContextKey = '';
    this.conversation = this.conversationBuilder.build([], 'idle');
    this.toolTimes.update('', [], Date.now());
    this.syncSelection();
    this.activeDraft.text = '';
    this.activeDraft.held = [];
    this.activeDraft.switchAgentId = '';
    this.activeDraft.switchSummarize = false;
    this.activeDraft.handingOver = false;
    this.activeDraft.switchTaken = false;
    this.activeDraft.switched = false;
    this.activeDraft.refs = [];
    this.activeTiles = [];
    this.queuedSend = '';
    this.pageLoading = false;
    clearTimeout(this.heldTimer);
    if (id === null) { return; }
    this.optimisticQueueBySession.delete(id);
    this.bumpQueueMoveEpoch(id);
    const hostId = id.split('/')[0];
    const client = this.clients.get(hostId);
    if (client) {
      const rawId = id.substring(hostId.length + 1);
      const request = this.followsSwarm(id) ? client.wire.watchSwarm(rawId) : client.wire.unwatchSession(rawId);
      void client.call(request).catch(() => {});
      this.reportSession(hostId, null);
    }
    this.readAheads.get(hostId)?.update();
    this.scheduleNotificationSync();
  }

  async openSession(id: string): Promise<void> {
    if (this.activeSessionId === id) return;
    this.closeSession();
    this.activeSessionId = id;
    this.syncSelection();
    this.restoreCachedThread(id);
    this.syncActiveThread(id);
    const draft = this.drafts.open(id);
    this.showDraft(id, draft);
    this.noteUnsure(id, draft);
    this.sessionIssue = this.sessionIssues.get(id) ?? '';
    this.queuedSend = this.queueSends.get(id) ?? '';
    this.pageLoading = this.loadingPage.has(id);
    if (this.activeSummary) this.restoreAttachments(id, this.activeSummary.hostId);
    this.countSessionOpen();
    this.scheduleHeld(id);
    this.scheduleNotificationSync();
    if (this.signal(this.activeHost) === 'connected') await this.loadSession(id);
  }

  // The thread as it was saved while the host was connected, drawn until the host's snapshot
  // replaces it — and all there is while the host is offline.
  private restoreCachedThread(id: string): void {
    if (this.threads[id] !== undefined) return;
    const hostId = id.split('/')[0];
    const cached = this.deviceCache?.thread(hostId, id.substring(hostId.length + 1));
    if (cached === undefined) return;
    this.threads = withThread(this.threads, id, withSessionChanges(cached.thread, { sessionId: id }));
  }

  get sessionSyncPending(): boolean {
    return this.resyncSeq !== null;
  }

  private requestResync(id: string, seq?: number): void {
    if (this.activeSessionId !== id) return;
    if (seq !== undefined) {
      const target = this.target(id);
      if (target !== undefined && (target.client.wire.threadSequence(target.id) ?? -1) >= seq) return;
    } else {
      // A legacy invalidation has no sequence to compare with an in-flight snapshot.
      this.resyncAgain = true;
    }
    this.resyncSeq = Math.max(this.resyncSeq ?? 0, seq ?? 0);
    if (this.resyncTimer === -1) void this.loadSession(id, this.readySession === id);
  }

  private clearResync(): void {
    clearTimeout(this.resyncTimer);
    this.resyncTimer = -1;
    this.resyncDelay = 1000;
    this.resyncSeq = null;
    this.resyncAgain = false;
  }

  private async loadSession(id: string, snapshotOnly: boolean = false): Promise<void> {
    if (this.activeSessionId !== id || this.sessionRead !== null) return;
    clearTimeout(this.resyncTimer);
    this.resyncTimer = -1;
    if (this.resyncSeq === null) this.threadError = null;
    this.readySession = null;
    const target = this.target(id);
    if (target === undefined) {
      this.threadError = id;
      return;
    }
    const generation = this.openGeneration;
    const client = target.client;
    try {
      while (true) {
        const requestedSeq = this.resyncSeq;
        this.resyncAgain = false;
        const requests = snapshotOnly ? [client.wire.snapshotSession(target.id)] : client.wire.openSession(target.id);
        this.sessionRead = { client, requests };
        await Promise.all(requests.map((request) => client.call(request)));
        if (generation !== this.openGeneration || this.activeSessionId !== id) return;
        if (!snapshotOnly) {
          snapshotOnly = true;
          this.reportSession(id.split('/')[0], target.id);
          void this.refreshWorkflowSuggestions(id);
          void this.refreshBrowserTabs(id);
        }
        if (this.resyncSeq === null) break;
        const applied = client.wire.threadSequence(target.id) ?? -1;
        if (!this.resyncAgain && applied >= this.resyncSeq) break;
        // A newer notification can overtake the answer. Back off if even the original gap remains.
        if (requestedSeq !== null && applied < requestedSeq) {
          throw new Error('Snapshot does not cover the missing patches');
        }
      }
      this.clearResync();
      this.threadError = null;
      this.readySession = id;
      this.sendCoordinator.onThreadUpdated(id, client.wire.takeSettledOptimistic(target.id), true);
      if (threadHasGrantedSshLease(this.activeThread.entries)) {
        const slash = id.indexOf('/');
        if (slash > 0) this.ensureSshLeasesLoaded(id.substring(0, slash));
      }
      void this.flushHeld(id);
    } catch {
      if (generation !== this.openGeneration || this.activeSessionId !== id) return;
      if (this.signal(this.activeHost) !== 'connected') return;
      this.threadError = id;
      if (this.resyncSeq === null) return;
      this.resyncTimer = setTimeout((): void => {
        this.resyncTimer = -1;
        if (generation === this.openGeneration && this.foreground && this.signal(this.activeHost) === 'connected') {
          void this.loadSession(id, snapshotOnly);
        }
      }, this.resyncDelay);
      this.resyncDelay = Math.min(this.resyncDelay * 2, 30000);
    } finally {
      if (generation === this.openGeneration) this.clearSessionRead();
    }
  }

  isSessionArchived(id: string): boolean {
    return this.findSession(id)?.archivedAt !== undefined;
  }

  /** Whether the message of an empty reply can go again now: connected, and no turn runs. */
  canRetryEmptyReply(id: string): boolean {
    const thread = this.getThread(id);
    return this.isLive(id) && thread.heldOutside !== true && (thread.status === 'ready' || thread.status === 'closed');
  }

  /** Has the computer send the message again whose turn ended at `endId` with nothing. */
  async retryEmptyReply(id: string, endId: string): Promise<void> {
    const target = this.target(id);
    if (target === undefined || !this.canRetryEmptyReply(id)) return;
    await this.emptyRetries.press(id, endId, (): string => util.generateRandomUUID(),
      async (requestId: string): Promise<void> => {
        await target.client.call(target.client.wire.retryEmptyReply(target.id, endId, requestId));
      },
      (): void => { this.emptyRetryRevision++; });
  }

  /** Why the last press of Retry sent nothing; empty when it did not fail. */
  emptyRetryFailure(id: string, endId: string, language: AppLanguage): string {
    const error = this.emptyRetries.failure(id, endId);
    if (error === undefined) return '';
    const strings = sessionStrings(language);
    if (this.isMethodUnavailable(error)) return strings.emptyReplyHostTooOld;
    return error instanceof HostCallError && error.message.length > 0 ? error.message : strings.actionFailed;
  }

  async retrySession(id: string): Promise<void> {
    const session = this.findSession(id);
    if (session !== undefined && this.signal(this.activeHost) !== 'connected') {
      await this.reconnect(session.hostId);
      return;
    }
    await this.loadSession(id);
  }

  async availableAgents(hostId: string): Promise<LiveAgent[]> {
    const client = this.clients.get(hostId);
    if (!client) { throw new Error('Host is offline'); }
    const generation = this.hostConnectionGeneration(hostId);
    // HostSessions publishes once, before resolving the call. A continuation can already be stale.
    await client.call(client.wire.listAgents());
    const agents = this.hostAgentsByHost[hostId];
    if (this.clients.get(hostId) !== client || generation !== this.hostConnectionGeneration(hostId) ||
      agents === undefined) throw new Error('stale');
    return agents;
  }

  async refreshHostAgents(hostId: string): Promise<void> {
    if (!this.hostOnline(hostId)) return;
    try { await this.availableAgents(hostId); } catch { /* Best effort. */ }
  }

  async refreshHostNotifications(hostId: string, connected: boolean = false): Promise<void> {
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) return;
    const connection = this.hostConnectionGeneration(hostId);
    const current = (): boolean => this.clients.get(hostId) === client && this.hostOnline(hostId) &&
      connection === this.hostConnectionGeneration(hostId);
    try {
      const request = client.wire.getNotifications();
      if (connected) this.subscriptionInbox?.connected(hostId, request.id);
      const res = await this.readHostSwitch(hostId, 'notifications', client, request, current);
      // The session reader has already published both caches, unless a newer reply won.
      if (current() && res.notificationsState && this.retainedNotificationClients.has(client)) {
        this.syncNotificationsNow();
      }
    } catch { /* Push notifications are optional on older hosts. */ }
  }

  boardWork(id: string): SessionBoardWork {
    const hostId = id.split('/')[0];
    const summary = this.findRoutineSession(id);
    const rows = this.allHostSessions(hostId);
    if (summary !== undefined && this.routineSessions.has(id)) rows.push(summary);
    // Routine runs can be watched without making the rest of their session editable.
    const thread = this.threads[id];
    const live = summary?.hostId === hostId && this.hostOnline(hostId) && this.clients.has(hostId) &&
      this.readySession === id && thread?.sessionId === id;
    return sessionBoardWork(rows, id, thread, live);
  }

  allHostSessions(hostId: string): SessionSummary[] {
    const out: SessionSummary[] = [];
    const seen = new Set<string>();
    const append = (list: SessionSummary[]): void => {
      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        if (s.hostId === hostId && !seen.has(s.id)) {
          seen.add(s.id);
          out.push(s);
        }
      }
    };
    append(this.sessions);
    append(this.subSessions);
    append(this.botSessions);
    append(this.taskSessions);
    return out;
  }

  viewersForSession(fullSessionId: string): SessionViewer[] {
    return this.sessionViewers[fullSessionId] ?? [];
  }

  gitStatusFor(hostId: string, folder: string): GitPanelStatus | undefined {
    if (hostId.length === 0 || folder.length === 0) return undefined;
    return this.gitStatusByKey[hostId + '\n' + folder];
  }

  canMuteHost(hostId: string): boolean {
    return this.mutedSessionsByHost[hostId] !== undefined;
  }

  isSessionMuted(fullSessionId: string): boolean {
    const slash = fullSessionId.indexOf('/');
    if (slash <= 0) return false;
    const hostId = fullSessionId.substring(0, slash);
    const rawId = fullSessionId.substring(slash + 1);
    const list = this.mutedSessionsByHost[hostId];
    return list !== undefined && list.includes(rawId);
  }

  canForkSession(hostId: string, agentId: string): boolean {
    const agents = this.hostAgentsByHost[hostId];
    if (agents === undefined || agents.length === 0) return true;
    const match = agents.find((a: LiveAgent): boolean => a.id === agentId);
    return match?.forkSession !== false;
  }

  async renameSession(fullSessionId: string, title: string): Promise<boolean> {
    const target = this.target(fullSessionId);
    if (target === undefined) return false;
    const trimmed = title.trim();
    return this.call(fullSessionId, target, target.client.wire.renameSession(target.id, trimmed.length > 0 ? trimmed : null),
      IOS_PARITY_UI && this.findSession(fullSessionId) ? this.sessionWriteGuard(fullSessionId, true) : undefined);
  }

  async pinSession(fullSessionId: string, pinned: boolean, scope?: PinScope, canSend?: () => boolean): Promise<boolean> {
    const target = this.target(fullSessionId);
    if (target === undefined) return false;
    const slash = fullSessionId.indexOf('/');
    const hostId = slash > 0 ? fullSessionId.substring(0, slash) : '';
    const sidebarPins = hostId.length > 0 && this.hostSupportsSidebarPins(hostId);
    const prevSession = this.findSession(fullSessionId);
    const isScratch = prevSession !== undefined && (prevSession.scratch === true || prevSession.projectPath.length === 0);
    const payload = buildSessionPinPayload(target.id, pinned, scope, sidebarPins, isScratch);
    if (payload === null) return false;

    // A direct session may open before it appears on the computer's list.
    if (IOS_PARITY_UI && (prevSession !== undefined || canSend !== undefined)) {
      const current = this.sessionPinGuard(fullSessionId);
      const allowed = (): boolean => current() && (!canSend || canSend());
      if (!allowed()) return false;
      const owned = this.sessionWriteGuard(fullSessionId);
      try {
        await target.client.call(target.client.wire.pinSession(payload.sessionId, payload.pinned, payload.scope),
          undefined, allowed, 'noReplay');
        if (!current()) {
          const live = this.findSession(fullSessionId);
          return owned() && live !== undefined &&
            effectiveSessionPinScope(live.pinnedAt, live.pinScope) === (pinned ? payload.scope ?? 'global' : null);
        }
        this.sessions = this.sessions.map((s: SessionSummary): SessionSummary => s.id !== fullSessionId ? s :
          withSessionChanges(s, { pinned, pinnedAt: pinned ? Date.now() : undefined, pinScope: payload.scope }));
        this.syncSelection();
        return true;
      } catch {
        return false;
      }
    }

    const now = Date.now();
    if (prevSession !== undefined) {
      this.sessions = this.sessions.map((s: SessionSummary): SessionSummary => {
        if (s.id !== fullSessionId) return s;
        if (pinned) {
          return withSessionChanges(s, {
            pinned: true,
            pinnedAt: now,
            pinScope: payload.scope,
          });
        }
        return withSessionChanges(s, {
          pinned: false,
          pinnedAt: undefined,
          pinScope: undefined,
        });
      });
      this.syncSelection();
    }

    const ok = await this.call(fullSessionId, target, target.client.wire.pinSession(payload.sessionId, payload.pinned, payload.scope));
    if (!ok && prevSession !== undefined) {
      this.sessions = this.sessions.map((s: SessionSummary): SessionSummary => {
        if (s.id !== fullSessionId) return s;
        return withSessionChanges(s, {
          pinned: prevSession.pinned,
          pinnedAt: prevSession.pinnedAt,
          pinScope: prevSession.pinScope,
        });
      });
      this.syncSelection();
    }
    return ok;
  }

  async markSessionUnread(fullSessionId: string, unread: boolean): Promise<boolean> {
    const target = this.target(fullSessionId);
    if (target === undefined) return false;
    return this.call(fullSessionId, target, target.client.wire.markSessionUnread(target.id, unread),
      IOS_PARITY_UI ? this.sessionWriteGuard(fullSessionId, true) : undefined);
  }

  async forkSession(fullSessionId: string): Promise<string | null> {
    const target = this.target(fullSessionId);
    if (target === undefined) return null;
    const current = IOS_PARITY_UI ? this.sessionWriteGuard(fullSessionId, true) : undefined;
    if (current && !current()) return null;
    this.clearIssue(fullSessionId);
    try {
      const update = await target.client.call(target.client.wire.forkSession(target.id), undefined, current,
        current ? 'noReplay' : undefined);
      if (!update.summary || (current && !current())) return null;
      const slash = fullSessionId.indexOf('/');
      const hostId = slash > 0 ? fullSessionId.substring(0, slash) : update.summary.hostId;
      return hostId + '/' + update.summary.id;
    } catch {
      if (!current || current()) this.issue(fullSessionId, 'action');
      return null;
    }
  }

  private finishSessionArchive(archive: PendingSessionArchive): void {
    if (this.sessionArchives.get(archive.id) !== archive) return;
    this.sessionArchives.delete(archive.id);
    this.syncDustHiddenLists();
  }

  private archivesToCheck(hostId: string): PendingSessionArchive[] {
    return Array.from(this.sessionArchives.values()).filter((a: PendingSessionArchive): boolean =>
      a.hostId === hostId && a.checking);
  }

  private async archiveListedSession(id: string, target: LiveSessionTarget, subSessions: boolean,
    guard?: () => boolean): Promise<boolean> {
    const session = this.findSession(id);
    if (!session || isActiveBotWork(session) || session.archivedAt !== undefined || this.sessionArchives.has(id) ||
      !this.hostOnline(session.hostId)) return false;
    const hostId = session.hostId;
    const pairing = this.hostPairingKey(hostId);
    const owned = this.hostWriteGuard(hostId);
    const archive: PendingSessionArchive = { id, hostId, checking: false };
    const current = (): boolean => this.sessionArchives.get(id) === archive && this.hostPairingKey(hostId) === pairing;
    const sameRow = this.sessionWriteGuard(id, false, session);
    const project = this.archiveProjectPath(hostId, session.projectPath, session.scratch);
    const sameProject = (): boolean => this.archiveProjectPath(hostId, session.projectPath, session.scratch) === project;
    const canSend = (): boolean => {
      const live = this.findSession(id);
      return current() && sameRow() && sameProject() && live !== undefined && !isActiveBotWork(live) &&
        (!guard || guard());
    };
    this.sessionArchives.set(id, archive);
    this.syncDustHiddenLists();
    this.clearIssue(id);
    let failure: Error | undefined;
    try {
      await target.client.call(target.client.wire.archiveSession(target.id, subSessions), undefined, canSend, 'noReplay');
    } catch (err) {
      failure = err as Error;
    }
    if (!current()) {
      this.finishSessionArchive(archive);
      return false;
    }
    if (failure !== undefined) {
      if (failure instanceof HostRequestNotStarted || isUnsentHostRequest(failure) ||
        (failure instanceof HostCallError && classifyHostErrorDelivery(failure) === 'definite')) {
        this.finishSessionArchive(archive);
        if (owned() && !sameProject()) return this.archiveProjectChanged(hostId);
        this.issue(id, 'action');
        return false;
      }
      this.showToast(needWords(this.effectiveAppLanguage()).writeFailed, '', undefined, 'alert');
    }
    const latest = this.findSession(id);
    if (failure === undefined && (!latest || latest.archivedAt !== undefined)) {
      this.finishSessionArchive(archive);
    } else {
      // A dropped reply can follow a committed archive. Only a subsequent list can settle it.
      archive.checking = true;
      const client = this.clients.get(hostId);
      if (client && this.hostOnline(hostId)) void this.loadHostList(hostId, client);
    }
    return failure === undefined && owned();
  }

  async archiveSession(fullSessionId: string, subSessions: boolean = true, canSend?: () => boolean): Promise<boolean> {
    const target = this.target(fullSessionId);
    if (target === undefined) return false;
    if (IOS_PARITY_UI) return this.archiveListedSession(fullSessionId, target, subSessions, canSend);
    const prevSessions = this.sessions;
    const prevSession = this.findSession(fullSessionId);
    if (prevSession !== undefined && prevSession.pinnedAt !== undefined) {
      this.sessions = this.sessions.map((s: SessionSummary): SessionSummary =>
        s.id === fullSessionId
          ? withSessionChanges(s, { pinned: false, pinnedAt: undefined, pinScope: undefined })
          : s);
      this.syncSelection();
    }
    const ok = await this.call(fullSessionId, target, target.client.wire.archiveSession(target.id, subSessions));
    if (!ok) {
      this.sessions = prevSessions;
      this.syncSelection();
      return false;
    }
    return true;
  }

  async deleteSession(fullSessionId: string, current?: () => boolean): Promise<boolean> {
    const target = this.target(fullSessionId);
    if (target === undefined || (current && !current())) return false;
    const request = target.client.wire.deleteSession(target.id);
    const deleted = current ? await target.client.call(request, undefined, current, 'noReplay')
      .then((): boolean => true, (): boolean => false) : await this.call(fullSessionId, target, request);
    if (deleted && (!current || current())) {
      this.discardSessionDraft(fullSessionId);
      const slash = fullSessionId.indexOf('/');
      if (slash > 0) this.deleteSavedThreads(fullSessionId.substring(0, slash), [target.id]);
    }
    return deleted;
  }

  async setSessionMuted(fullSessionId: string, muted: boolean): Promise<boolean> {
    return (await this.setSessionMutedResult(fullSessionId, muted)).ok;
  }

  async setSessionMutedResult(fullSessionId: string, muted: boolean): Promise<ActionResult> {
    const slash = fullSessionId.indexOf('/');
    if (slash <= 0) return { ok: false, error: new Error('invalid_params') };
    const target = this.target(fullSessionId);
    if (target === undefined) return { ok: false, error: new Error('offline') };
    const hostId = fullSessionId.substring(0, slash);
    const rawId = fullSessionId.substring(slash + 1);
    const row = IOS_PARITY_UI && this.findSession(fullSessionId) ? this.sessionWriteGuard(fullSessionId) : undefined;
    const owner = (): boolean => this.sameSessionConnection(fullSessionId, target) && this.hostOnline(hostId) &&
      (!row || row());
    // The whole list is sent, so one the computer has not told yet must not be taken for an empty one.
    if (!this.canMuteHost(hostId)) await this.refreshHostNotifications(hostId);
    if (!owner()) return { ok: false, error: new Error('offline') };
    const current = this.mutedSessionsByHost[hostId];
    if (current === undefined) {
      this.issue(fullSessionId, 'action');
      return { ok: false, error: new Error('Missing muted sessions') };
    }
    const next = muted
      ? (current.includes(rawId) ? current.slice() : current.concat([rawId]))
      : current.filter((id: string): boolean => id !== rawId);
    try {
      const res = await target.client.call(target.client.wire.setMutedSessions(next), undefined,
        (): boolean => owner() && this.mutedSessionsByHost[hostId] === current);
      // An older reply can be acknowledged without a snapshot. Never put the sent list back.
      return { ok: owner() && res.mutedSessions !== undefined && this.isSessionMuted(fullSessionId) === muted };
    } catch (error) {
      if (owner()) this.issue(fullSessionId, 'action');
      return { ok: false, error: error as BotActionError };
    }
  }

  /** Mutes or unmutes a session and shows a localized failure toast if the computer refuses or disconnects. */
  async toggleSessionMutedAction(fullSessionId: string, muted: boolean, language: string): Promise<boolean> {
    const res = await this.setSessionMutedResult(fullSessionId, muted);
    if (!res.ok) {
      this.showToast(
        formatAppActionFailure(muted ? 'session_mute' : 'session_unmute', res.error, language),
        '',
        undefined,
        'alert',
        4.5,
      );
      return false;
    }
    return true;
  }

  async createSubSession(parentFullId: string, agentId: string, options: Record<string, string | boolean>,
    promptText: string, attachments: AttachmentRecord[], provider?: SessionProviderView | null,
    externalRequestId?: string): Promise<string> {
    const parent = this.findSession(parentFullId);
    if (!parent) throw new Error('Parent session unavailable');
    if (!promptText.trim() && attachments.length === 0) throw new Error('Missing first message');
    const client = this.clientFor(parent.hostId);
    const resolvedProvider = this.resolveProviderForStart(parent.hostId, agentId, provider);
    const response = await client.call(client.wire.createSession(agentId, parent.projectPath || null, options,
      promptText.trim(), undefined, attachments, rawSessionIdOf(parent.id, parent.hostId), undefined, resolvedProvider,
      undefined, externalRequestId));
    if (!response.summary) throw new Error('Missing session');
    return parent.hostId + '/' + response.summary.id;
  }

  async findInSession(fullSessionId: string, query: string): Promise<SessionFindResult | null> {
    const target = this.target(fullSessionId);
    if (target === undefined) return null;
    try {
      const update = await target.client.call(target.client.wire.findInSession(target.id, query));
      return update.sessionFind ?? null;
    } catch {
      return null;
    }
  }

  async sideAsk(fullSessionId: string, question: string, quote?: string, agentId?: string): Promise<boolean> {
    return (await this.sideAskResult(fullSessionId, question, quote, agentId)).ok;
  }

  async sideAskResult(fullSessionId: string, question: string, quote?: string, agentId?: string): Promise<ActionResult> {
    const target = this.target(fullSessionId);
    if (target === undefined) return { ok: false, error: new Error('offline') };
    this.clearIssue(fullSessionId);
    try {
      await this.sendOnce(fullSessionId.split('/')[0], 'side', target.id, [question, quote ?? '', agentId ?? ''],
        async (requestId: string): Promise<void> => {
          await target.client.call(target.client.wire.sideAsk(target.id, question, quote, agentId, requestId));
        });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error as BotActionError };
    }
  }

  async sideStop(fullSessionId: string): Promise<boolean> {
    return (await this.sideStopResult(fullSessionId)).ok;
  }

  async sideStopResult(fullSessionId: string): Promise<ActionResult> {
    const target = this.target(fullSessionId);
    if (target === undefined) return { ok: false, error: new Error('offline') };
    try {
      await target.client.call(target.client.wire.sideStop(target.id));
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error as BotActionError };
    }
  }

  async sideClear(fullSessionId: string, undo: boolean = false): Promise<boolean> {
    return (await this.sideClearResult(fullSessionId, undo)).ok;
  }

  async sideClearResult(fullSessionId: string, undo: boolean = false): Promise<ActionResult> {
    const target = this.target(fullSessionId);
    if (target === undefined) return { ok: false, error: new Error('offline') };
    try {
      await target.client.call(target.client.wire.sideClear(target.id, undo));
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error as BotActionError };
    }
  }

  async sideAgents(fullSessionId: string): Promise<SideChatAgent[]> {
    const target = this.target(fullSessionId);
    if (target === undefined) return [];
    try {
      const update = await target.client.call(target.client.wire.sideAgents(target.id));
      return update.sideAgents ?? [];
    } catch {
      return [];
    }
  }

  private setupTarget(id: string): LiveSessionTarget {
    const target = this.target(id);
    const summary = this.activeSummary;
    if (target === undefined || this.activeSessionId !== id || summary?.id !== id ||
        !this.isLive(id) || !this.desktopReachable(summary.hostId)) throw new Error('offline');
    return target;
  }

  // There is no setup flag in welcome. Probe with the read-only call before offering either write.
  async worktreeSetupLog(id: string): Promise<string | null> {
    const target = this.setupTarget(id);
    try {
      const update = await target.client.call(target.client.wire.worktreeSetupLog(target.id));
      if (!this.sameSessionConnection(id, target) || update.worktreeSetupLog === undefined) throw new Error('offline');
      return update.worktreeSetupLog;
    } catch (error) {
      const cause = error instanceof Error ? error : new Error(String(error));
      if (this.isMethodUnavailable(cause)) return null;
      throw cause;
    }
  }

  worktreeFailureRevision(id: string): number {
    const target = this.target(id);
    return target === undefined ? 0 : target.client.wire.setupFailureRevision(target.id);
  }

  async recheckWorktreeSetup(id: string, current: () => boolean): Promise<void> {
    const target = this.setupTarget(id);
    const opened = this.openGeneration;
    const request = target.client.wire.sessionSummary(target.id);
    const timer = setTimeout((): void => target.client.cancelRequest(request.id, 'Request timed out'), 15000);
    try {
      const update = await target.client.call(request);
      if (opened !== this.openGeneration || this.activeSessionId !== id || !this.sameSessionConnection(id, target) ||
          !this.isLive(id) || !current()) return;
      target.client.receive(target.client.wire.worktreeSetupEvent(target.id, update));
    } finally {
      clearTimeout(timer);
    }
  }

  canRunWorktreeSetup(id: string): boolean {
    const summary = this.activeSummary;
    return summary?.id === id && summary.worktree?.state === 'setup-failed' && !summary.worktree.externalWorktree &&
      summary.archivedAt === undefined && summary.origin !== 'bot_work' && summary.origin !== 'subagent' &&
      !this.activeThread.heldOutside && this.activeThread.status !== 'auth_required';
  }

  async runWorktreeSetup(id: string, action: 'retry' | 'skip', current: () => boolean,
    onRetryAck: (failureRevision: number) => void): Promise<boolean> {
    const target = this.setupTarget(id);
    if (!this.canRunWorktreeSetup(id)) throw new Error('Worktree setup changed');
    const wire = target.client.wire;
    const opened = this.openGeneration;
    const canSend = (): boolean => opened === this.openGeneration && this.activeSessionId === id &&
      this.sameSessionConnection(id, target) && this.isLive(id) && this.activeSummary !== undefined &&
      this.desktopReachable(this.activeSummary.hostId) && this.canRunWorktreeSetup(id) && current();
    try {
      const request = action === 'retry' ? wire.retryWorktreeSetup(target.id, onRetryAck) : wire.skipWorktreeSetup(target.id);
      await target.client.call(request, undefined, canSend);
      if (!this.sameSessionConnection(id, target)) throw new Error('offline');
      return true;
    } catch (error) {
      const cause = error instanceof Error ? error : new Error(String(error));
      if (this.isMethodUnavailable(cause)) return false;
      throw cause;
    }
  }

  async inspectWorktree(fullSessionId: string): Promise<WorktreeInspection> {
    const target = this.target(fullSessionId);
    if (target === undefined) throw new Error('Host is offline');
    const update = await target.client.call(target.client.wire.inspectWorktree(target.id));
    if (!update.worktreeInspection) throw new Error('Missing worktree inspection');
    return update.worktreeInspection;
  }

  async removeWorktree(fullSessionId: string, deleteBranch: boolean, inspected: WorktreeInspection): Promise<SessionSummary | null> {
    const target = this.target(fullSessionId);
    if (target === undefined) throw new Error('Host is offline');
    const update = await target.client.call(target.client.wire.removeWorktree(target.id, deleteBranch, inspected));
    return update.summary ?? null;
  }

  /** The commits a session's removed worktree left; none when its computer does not answer. */
  async savedWorktreeCommits(fullSessionId: string): Promise<WorktreeSavedCommits[]> {
    const target = this.target(fullSessionId);
    if (target === undefined) return [];
    try {
      return (await target.client.call(target.client.wire.sessionSummary(target.id))).savedCommits ?? [];
    } catch {
      return [];
    }
  }

  /**
   * Ends the terminals open in a folder and those of the sessions working in it, sub-sessions
   * included, after the computer confirms removal of the whole worktree.
   */
  async endWorktreeTerminals(hostId: string, path: string, sessionIds: string[]): Promise<void> {
    if (path.length === 0 || this.hostById(hostId)?.terminalAllowed !== true) return;
    const known = this.sessions.concat(this.subSessions, this.archivedSessions, this.botSessions, this.taskSessions);
    const working = new Set<string>(sessionIds);
    let size = 0;
    while (size !== working.size) {
      size = working.size;
      for (const session of known) {
        if (session.parentId !== undefined && working.has(session.parentId)) working.add(session.id);
      }
    }
    let terminals: TerminalInfoFull[] = [];
    try {
      terminals = await this.listTerminalsFull(hostId);
    } catch { /* Without the list, the computer decides. */ }
    for (const terminal of terminals) {
      if (terminal.exitCode !== undefined) continue;
      if (terminal.projectPath !== path && !working.has(`${hostId}/${terminal.sessionId ?? ''}`)) continue;
      try {
        await this.terminalKill(hostId, terminal.id);
      } catch { /* It ended by itself. */ }
    }
  }

  // HostLink replays unread requests on resume. These watches are rebuilt from the current pages.
  private disconnectGitWatches(hostId: string, closed: boolean = false): void {
    this.gitWatchConnections.delete(hostId);
    this.gitHubWatches.get(hostId)?.disconnected();
    const prefix = hostId + '\n';
    this.gitPanelWatches.forEach((watch: GitPanelWatch, key: string): void => {
      if (!key.startsWith(prefix)) return;
      this.cancelPanelRequest(hostId, watch);
      if (closed && (watch.count === 0 || !this.savedHosts.has(hostId))) this.gitPanelWatches.delete(key);
    });
  }

  private cancelPanelRequest(hostId: string, watch: GitPanelWatch): void {
    if (watch.pendingId === undefined) return;
    this.clients.get(hostId)?.cancelRequest(watch.pendingId);
    watch.pendingId = undefined;
  }

  async watchPanelGit(hostId: string, folder: string): Promise<GitPanelStatus | undefined> {
    if (!this.savedHosts.has(hostId) || folder.length === 0) return undefined;
    const key = hostId + '\n' + folder;
    const existing = this.gitPanelWatches.get(key);
    if (existing && existing.count > 0) {
      existing.count++;
      return this.gitStatusByKey[key];
    }
    if (existing) this.cancelPanelRequest(hostId, existing);
    const watch: GitPanelWatch = { count: 1 };
    this.gitPanelWatches.set(key, watch);
    return this.refreshPanelGit(hostId, folder, watch);
  }

  private async refreshPanelGit(hostId: string, folder: string, watch: GitPanelWatch): Promise<GitPanelStatus | undefined> {
    this.cancelPanelRequest(hostId, watch);
    const key = hostId + '\n' + folder;
    const previous = this.gitStatusByKey[key];
    if (previous?.github !== undefined) {
      // Keep the header stable while the new read verifies the remote for bare issue numbers.
      const status: GitPanelStatus = {
        projectPath: previous.projectPath, hasRepo: previous.hasRepo, branch: previous.branch,
        headOid: previous.headOid, changeCount: previous.changeCount, changes: previous.changes,
      };
      this.gitStatusByKey = recordSet(this.gitStatusByKey, key, status);
    }
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) return undefined;
    const request = client.wire.gitStatus(folder, 'panel');
    watch.pendingId = request.id;
    try {
      await client.call(request);
    } catch { /* Folder may not be a git repository or host is older. */ }
    return this.gitStatusByKey[key];
  }

  unwatchPanelGit(hostId: string, folder: string): void {
    if (hostId.length === 0 || folder.length === 0) return;
    const key = hostId + '\n' + folder;
    const watch = this.gitPanelWatches.get(key);
    if (!watch || watch.count === 0 || --watch.count > 0) return;
    this.cancelPanelRequest(hostId, watch);
    if (!this.clients.has(hostId)) this.gitPanelWatches.delete(key);
    else void this.sendPanelUnwatch(hostId, folder, watch);
  }

  private async sendPanelUnwatch(hostId: string, folder: string, watch: GitPanelWatch): Promise<void> {
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) return;
    const key = hostId + '\n' + folder;
    const request = client.wire.gitUnwatch(folder, 'panel');
    watch.pendingId = request.id;
    try {
      await client.call(request);
      if (this.gitPanelWatches.get(key) === watch) this.gitPanelWatches.delete(key);
    } catch { /* A resumed link may still be watching this folder. */ }
  }

  async gitChanges(hostId: string, folder: string): Promise<GitChangedFile[]> {
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) throw new Error('Host is offline');
    return (await client.call(client.wire.gitChanges(folder))).gitChanges ?? [];
  }

  async gitFileDiff(
    hostId: string,
    folder: string,
    path: string,
    oldPath: string | null = null,
    ref: string | null = null,
    current?: () => boolean,
  ): Promise<GitFileDiffResult> {
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const diff = (await client.call(client.wire.fileDiff(folder, path, oldPath, ref), undefined, current)).gitFileDiff;
    if (!diff) throw new Error('Missing diff');
    return diff;
  }

  canReadProjectFiles(hostId: string): boolean {
    return this.desktopReachable(hostId) && !this.isAppLocked();
  }

  private projectFileWatchKey(hostId: string, folder: string): string {
    return JSON.stringify([hostId, folder, this.hostConnectionGeneration(hostId)]);
  }

  // The host keeps one watch per project and connection, even with several open panels.
  watchProjectFiles(hostId: string, folder: string, changed: () => void, ready: () => void): () => void {
    const client = this.clients.get(hostId);
    if (!client || !this.canReadProjectFiles(hostId)) return (): void => {};
    const key = this.projectFileWatchKey(hostId, folder);
    const connected = (): boolean => this.clients.get(hostId) === client && this.hostOnline(hostId) &&
      key === this.projectFileWatchKey(hostId, folder);
    let watch = this.projectFileWatches.get(key);
    if (!watch) {
      const listeners = new Set<() => void>();
      listeners.add(changed);
      const started = client.call(client.wire.watchFiles(folder, true), undefined,
        (): boolean => connected() && listeners.size > 0 && this.canReadProjectFiles(hostId), 'noReplay')
        .then((): boolean => true).catch((): boolean => false);
      watch = { listeners, ready: started };
      this.projectFileWatches.set(key, watch);
    } else {
      watch.listeners.add(changed);
    }
    const listeners = watch.listeners;
    void watch.ready.then((ok: boolean): void => {
      if (ok && connected() && listeners.has(changed)) ready();
    });
    return (): void => {
      if (!listeners.delete(changed) || listeners.size > 0) return;
      this.projectFileWatches.delete(key);
      if (!connected()) return;
      void client.call(client.wire.watchFiles(folder, false), undefined,
        (): boolean => connected() && !this.projectFileWatches.has(key), 'noReplay').catch((): void => {});
    };
  }

  async listProjectFiles(hostId: string, folder: string, current?: () => boolean): Promise<HostFileList> {
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const files = (await client.call(client.wire.listFiles(folder), undefined, current)).fileList;
    return files ?? { paths: [], truncated: false };
  }

  async listProjectFolder(hostId: string, folder: string, path: string, current?: () => boolean): Promise<ProjectFolderList> {
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const list = (await client.call(client.wire.listProjectFolder(folder, path), undefined, current)).projectFolder;
    if (!list) throw new Error('Missing folder listing');
    return list;
  }

  async readProjectFile(hostId: string, folder: string, path: string, current?: () => boolean): Promise<HostFileContent> {
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) throw new Error('Host is offline');
    const content = (await client.call(client.wire.readFile(folder, path), undefined, current)).fileContent;
    if (!content) throw new Error('Missing file content');
    return content;
  }

  async refreshSurfaces(hostId: string): Promise<void> {
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) return;
    await Promise.all([
      (async (): Promise<void> => {
        try {
          const res = await client.call(client.wire.listTerminals());
          if (this.clients.get(hostId) === client && res.terminals !== undefined) {
            this.sessionTerminalsByHost = recordSet(this.sessionTerminalsByHost, hostId, res.terminals);
          }
        } catch { /* Terminals may be disabled. */ }
      })(),
      (async (): Promise<void> => {
        try {
          const res = await client.call(client.wire.listMobileDevices());
          if (this.clients.get(hostId) === client && res.mobileDevices !== undefined) {
            this.sessionDevicesByHost = recordSet(this.sessionDevicesByHost, hostId, res.mobileDevices);
          }
        } catch { /* Mobile devices may be unavailable. */ }
      })(),
    ]);
  }

  surfaceNamesForSession(hostId: string, fullSessionId: string): string[] {
    const rawId = rawSessionIdOf(fullSessionId);
    const terms = (this.sessionTerminalsByHost[hostId] ?? []).filter(
      (t: HostTerminalInfo): boolean => t.sessionId === rawId);
    const ordered = terms.filter((t: HostTerminalInfo): boolean => t.busy)
      .concat(terms.filter((t: HostTerminalInfo): boolean => !t.busy));
    const names: string[] = [];
    if (ordered.length > 0) {
      const first = ordered[0];
      names.push(first.givenName || first.title || first.shell);
    }
    const devs = (this.sessionDevicesByHost[hostId] ?? []).filter(
      (d: HostMobileDevice): boolean => d.sessionId === rawId);
    if (devs.length > 0) {
      names.push(devs[0].name);
    }
    return names;
  }

  hasDevicesForSession(hostId: string, fullSessionId: string): boolean {
    const rawId = rawSessionIdOf(fullSessionId);
    return (this.sessionDevicesByHost[hostId] ?? []).some(
      (d: HostMobileDevice): boolean => d.sessionId === rawId);
  }

  async readTaskOutput(fullSessionId: string, taskId: string): Promise<TaskOutputResult> {
    const target = this.target(fullSessionId);
    if (target === undefined) throw new Error('Host is offline');
    const res = await target.client.call(target.client.wire.taskOutput(target.id, taskId));
    return res.taskOutput ?? { output: '', truncated: false };
  }

  async stopBackgroundTask(fullSessionId: string, taskId: string): Promise<boolean> {
    const work = this.boardWork(fullSessionId);
    if (!work.live || !work.tasks.some((task: BackgroundTask): boolean => task.id === taskId && task.status === 'running')) {
      return false;
    }
    const target = this.target(fullSessionId);
    if (target === undefined) return false;
    return this.call(fullSessionId, target, target.client.wire.stopTask(target.id, taskId));
  }

  async fetchModelRequestsOverview(fullSessionId: string): Promise<ModelRequestsOverviewData | null> {
    const target = this.target(fullSessionId);
    if (target === undefined) return null;
    try {
      const res = await target.client.call(target.client.wire.modelRequestsOverview(target.id));
      return res.modelRequestsOverview ?? null;
    } catch {
      return null;
    }
  }

  async fetchModelRequests(fullSessionId: string, before?: string): Promise<ModelRequestsPageData | null> {
    const target = this.target(fullSessionId);
    if (target === undefined) return null;
    try {
      const res = await target.client.call(target.client.wire.modelRequests(target.id, before));
      return res.modelRequestsPage ?? null;
    } catch {
      return null;
    }
  }

  async fetchModelRequestRaw(fullSessionId: string, raw: string, full: boolean = false): Promise<string> {
    const target = this.target(fullSessionId);
    if (target === undefined) throw new Error('Host is offline');
    const res = await target.client.call(target.client.wire.modelRequestRaw(target.id, raw, full));
    return res.modelRequestRawText ?? '';
  }

  // New session can run without a project, but a shared draft requires a project on this computer.
  async listProjects(hostId: string, requireSupport: boolean = false): Promise<LiveProject[]> {
    const client = this.clients.get(hostId);
    if (!client) { throw new Error('Host is offline'); }
    try {
      return (await this.readProjectList(hostId, client)) ?? [];
    } catch (error) {
      if (error instanceof Error && this.isMethodUnavailable(error)) {
        if (requireSupport) throw new Error('projects_unsupported');
        return [];
      }
      throw error instanceof Error ? error : new Error('Host request failed');
    }
  }

  async listFolder(hostId: string, path: string): Promise<HostFolderListing> {
    const client = this.clients.get(hostId);
    if (!client) throw new Error('Host is offline');
    const listing = (await client.call(client.wire.listFolder(path))).folderListing;
    if (!listing) throw new Error('Missing folder listing');
    return listing;
  }

  async listDrives(hostId: string): Promise<string[]> {
    const client = this.clients.get(hostId);
    if (!client) throw new Error('Host is offline');
    const roots = (await client.call(client.wire.listDrives())).driveRoots;
    if (!roots) throw new Error('Missing drive listing');
    return roots;
  }

  async addProject(hostId: string, path: string): Promise<LiveProject> {
    const client = this.clients.get(hostId);
    if (!client) throw new Error('Host is offline');
    const project = (await client.call(client.wire.addProject(path))).updatedProject;
    if (!project) throw new Error('Missing project in host response');
    return project;
  }

  private clearPreparedState(hostId: string, preparedId: string): void {
    const key = hostId + '/' + preparedId;
    if (this.preparedConfigsByKey[key] !== undefined) {
      this.preparedConfigsByKey = recordDropKey(this.preparedConfigsByKey, key);
    }
  }

  // Opens the prepared session New session's menus read their options from. Hosts before
  // sessions.prepare answer unknown_method: no config, and the session starts without one.
  async prepareSession(hostId: string, agentId: string, path: string | null,
    options: Record<string, string | boolean> = {},
    provider?: SessionProviderView | null, current?: () => boolean): Promise<PreparedSessionInfo | null> {
    const client = this.clients.get(hostId);
    if (!client) { throw new Error('Host is offline'); }
    const resolvedProvider = this.resolveProviderForStart(hostId, agentId, provider);
    try {
      const response = await client.call(client.wire.prepareSession(agentId, path, options, resolvedProvider),
        undefined, current);
      if (response.preparedSessionId === undefined) { return null; }
      return { id: response.preparedSessionId, config: response.preparedConfig ?? [] };
    } catch (error) {
      if ((error as Error).message.includes('unknown_method')) { return null; }
      throw error instanceof Error ? error : new Error('Host request failed');
    }
  }

  // Sets one option of the prepared session, so its menus follow what was picked.
  async setPreparedConfig(hostId: string, sessionId: string, optionId: string, value: string | boolean): Promise<boolean> {
    const client = this.clients.get(hostId);
    if (!client) return false;
    try {
      await client.call(client.wire.setConfig(sessionId, optionId, value));
      return true;
    } catch {
      return false;
    }
  }

  // Removes the prepared session New session's page leaves unused; one already started is left.
  async discardSession(hostId: string, sessionId: string): Promise<void> {
    this.clearPreparedState(hostId, sessionId);
    const client = this.clients.get(hostId);
    if (!client) { return; }
    try { await client.call(client.wire.discardSession(sessionId)); } catch { /* The host drops it with the connection. */ }
  }

  async createSession(hostId: string, agentId: string, path: string | null,
    options: Record<string, string | boolean> = {}, promptText?: string, preparedId?: string,
    worktree?: NewWorktree, provider?: SessionProviderView | null, role?: string, shareId: string = '',
    trial?: SessionTrial, selectionCurrent?: () => boolean, externalRequestId?: string): Promise<string> {
    const key = this.newDraftKey(shareId);
    const share = shareId ? this.shareTarget(shareId, hostId, path ?? '') : undefined;
    // ComposerDrafts replaces the object on every edit, even on a page reopened for the same share.
    let sentDraft = share ? this.loadDraft(key) : undefined;
    const allowed = shareId || selectionCurrent ? this.hostWriteGuard(hostId) : undefined;
    const current = (): boolean => (!allowed || allowed()) && (!selectionCurrent || selectionCurrent()) &&
      (!shareId || (share !== undefined &&
        this.shareTarget(shareId, hostId, path ?? '') === share));
    if (selectionCurrent && !current()) throw new Error('stale');
    if (shareId && (!current() || sentDraft?.sharedFileIds === undefined || sentDraft.attachmentHost !== hostId ||
      sentDraft.text.trim() !== (promptText ?? '') || sentDraft.options?.projectPath !== path)) throw new Error('stale');
    const client = this.clients.get(hostId);
    if (!client) { throw new Error('Host is offline'); }
    const box = trial ? trial.box : this.attachmentBox(key, hostId);
    if (!box || box.hostId !== hostId || !box.ready) throw new Error('Attachments are not ready');
    const attachments = box.records();
    const taken = share ? [] : box.take();
    const sent = share || trial ? undefined : this.drafts.submittedVersion(key, hostId, promptText ?? '');
    const sentOptions = taken.length > 0 && !trial ? this.loadDraft(key).options : undefined;
    const resolvedProvider = this.resolveProviderForStart(hostId, agentId, provider);
    const previous = sentDraft?.shareSends ?? [];
    const destination = (send: SharedSessionSend): boolean => send.hostId === hostId && send.projectPath === path;
    let requestId: string | undefined = externalRequestId;
    const sameVersion = (): boolean => share !== undefined &&
      this.shareTarget(shareId, hostId, path ?? '') === share && this.loadDraft(key) === sentDraft;
    if (share && this.startingShares.has(shareId)) throw new Error('share_unconfirmed');
    let dispatched = false;
    try {
      if (share && sentDraft) {
        const message = sharedMessage(sentDraft.text, attachments.map((file: AttachmentRecord): string => file.id),
          sentDraft.sharedFileIds ?? [], sentDraft.attachmentDigests);
        const prior = previous.find((send: SharedSessionSend): boolean => destination(send) && send.message === message);
        requestId = prior?.requestId ?? util.generateRandomUUID();
        this.startingShares.add(shareId);
        if (!prior) {
          const send: SharedSessionSend = { hostId, projectPath: path ?? '', message, requestId };
          this.changeDraft(key, { shareSends: previous.concat([send]) });
        }
        sentDraft = this.loadDraft(key);
        if (!await this.persistDraft(key)) throw new Error('share_draft_write');
        if (!current() || !sameVersion()) throw new Error('stale');
      }
      dispatched = true;
      const carried = trial?.carried;
      const response = await client.call(client.wire.createSession(agentId, path, options, promptText, preparedId,
        attachments, undefined, worktree, resolvedProvider, role, requestId,
        carried?.hostId === hostId ? carried.documents : []), undefined, allowed ? current : undefined,
        share ? 'noReplay' : undefined);
      if (!response.summary) throw new Error('Missing session');
      if (preparedId !== undefined) this.clearPreparedState(hostId, preparedId);
      if (share) {
        // A receipt still counts while locked. Only the original owner's sent version can be retired.
        if (sameVersion()) {
          const remaining = previous.filter((send: SharedSessionSend): boolean =>
            !destination(send) || send.requestId !== requestId);
          if (remaining.length > 0) {
            const retargeted = retargetPendingShareAfterSend(share, remaining);
            if (retargeted === share || savePendingShare(retargeted)) {
              this.changeDraft(key, { shareSends: remaining });
              await this.persistDraft(key);
            }
          } else if (removePendingShare(shareId, true)) {
            box.releaseTiles(box.take());
            this.discardSharedDraft(shareId);
          }
        }
        return hostId + '/' + response.summary.id;
      }
      if (sent !== undefined) await this.retireNewDraft(key, hostId, sent);
      // The user's own draft went along with it, unless it was changed or taken out since.
      if (carried?.before && promptText?.includes(carried.before) && this.draftText(key).trim() === carried.before) {
        this.setDraft(key, '');
      }
      box.releaseTiles(taken);
      return hostId + '/' + response.summary.id;
    } catch (error) {
      if (share) {
        if (!dispatched || error instanceof HostRequestNotStarted || isUnsentHostRequest(error as Error) ||
          (error instanceof HostCallError && isShareRefusal(error.code))) {
          if (sameVersion() && !previous.some((send: SharedSessionSend): boolean => send.requestId === requestId)) {
            this.changeDraft(key, { shareSends: previous });
            this.flushDraft(key);
          }
          throw error as Error;
        }
        throw new Error('share_unconfirmed');
      }
      const err = error instanceof Error ? error : new Error('Host request failed');
      const active = trial ? trial.box : this.attachmentDrafts.get(key);
      if (active === box || (!trial && active?.hostId === hostId)) {
        active.putBack(taken);
      } else if (!trial && taken.length > 0) {
        this.drafts.restoreSubmittedFiles(key, hostId, attachments, sentOptions);
        await this.persistDraft(key);
        box.releaseTiles(taken);
      } else {
        box.releaseTiles(taken);
        if (!dispatched || !mayHaveArrived(err)) {
          for (const record of attachments) this.discardAttachment(hostId, record.id);
        }
      }
      throw err;
    } finally {
      if (share) this.startingShares.delete(shareId);
    }
  }

  async refreshSessions(): Promise<void> {
    await this.restoreHosts();
    await Promise.all(this.hosts.filter((host: HostSummary): boolean => this.signal(host) === 'connected')
      .map(async (host: HostSummary): Promise<void> => {
        const client = this.clients.get(host.id);
        if (client === undefined) return;
        await this.loadHostList(host.id, client);
        void this.refreshTasks(host.id);
    }));
  }

  desktopReachable(hostId: string): boolean {
    return !this.desktopLocked && this.foreground && this.hostOnline(hostId);
  }

  desktopConnection(hostId: string, onEvent: (event: DesktopEvent) => void,
    onDisconnect: (why: DesktopEnd) => void): DesktopConnection | undefined {
    if (!this.desktopReachable(hostId)) return undefined;
    return this.connections.get(hostId)?.desktopConnection(hostId, onEvent, onDisconnect);
  }

  computerLiveConnection(
    hostId: string,
    requestId: string,
    sessionId: string,
    onStatus: (status: ComputerLiveStatus) => void,
    onDisconnect: () => void,
  ): ComputerLiveConnection | undefined {
    if (this.desktopLocked || !this.foreground || !this.hostOnline(hostId)) return undefined;
    return this.connections.get(hostId)?.computerLiveConnection(hostId, requestId, sessionId, onStatus, onDisconnect);
  }

  hostWelcomeFeatures(hostId: string): string[] {
    return this.connections.get(hostId)?.welcomeFeatures ?? [];
  }

  hostPairingKey(hostId: string): string {
    return LiveHost.pairingKey(hostId);
  }

  hostConnectionGeneration(hostId: string): number {
    return this.accountConnectionEpoch * 1_048_576 + (this.connections.get(hostId)?.connectionGeneration ?? 0);
  }

  sessionComputerState(fullSessionId: string): SessionComputerUseState | null {
    const thread = this.threads[fullSessionId];
    if (thread !== undefined && thread.computer !== undefined) {
      return thread.computer;
    }
    const summary = this.findSession(fullSessionId);
    if (summary !== undefined && summary.computer !== undefined) {
      return summary.computer;
    }
    return null;
  }

  async refreshSessionComputer(hostId: string, rawSessionId: string): Promise<SessionComputerUseState | null> {
    const fullId = `${hostId}/${rawSessionId}`;
    const client = this.clients.get(hostId);
    if (client === undefined || rawSessionId.length === 0) {
      return this.sessionComputerState(fullId);
    }
    const update = await client.call(client.wire.snapshotSession(rawSessionId));
    if (update.thread !== undefined) {
      return update.thread.computer ?? null;
    }
    return this.sessionComputerState(fullId);
  }

  onSessionComputerChange(listener: (fullSessionId: string, state: SessionComputerUseState | null) => void): () => void {
    this.sessionComputerListeners.add(listener);
    return (): void => { this.sessionComputerListeners.delete(listener); };
  }

  async confirmShowingSession(hostId: string, rawSessionId: string): Promise<boolean> {
    const client = this.clients.get(hostId);
    if (client === undefined || rawSessionId.length === 0 || this.desktopLocked ||
      !this.foreground || !this.hostOnline(hostId)) {
      return false;
    }
    const gen = this.hostConnectionGeneration(hostId);
    try {
      await client.call(client.wire.show([rawSessionId]));
    } catch {
      return false;
    }
    return this.clients.get(hostId) === client && this.hostConnectionGeneration(hostId) === gen &&
      !this.desktopLocked && this.foreground && this.hostOnline(hostId);
  }

  onHostConnectionChange(listener: (hostId: string) => void): () => void {
    this.hostConnectionListeners.add(listener);
    return (): void => { this.hostConnectionListeners.delete(listener); };
  }

  private notifyHostConnectionChanged(hostId: string): void {
    if (hostId.length > 0) {
      this.pluginLinksUnsupported.delete(hostId);
      this.invalidatePluginRefs(hostId);
    }
    this.hostConnectionRev++;
    this.notifyHostAvailabilityChanged(hostId);
  }

  private notifyHostAvailabilityChanged(hostId: string): void {
    this.wakeShareWaiters();
    this.hostConnectionListeners.forEach((listener: (id: string) => void): void => {
      try { listener(hostId); } catch { /* Listener failure cannot interrupt host updates. */ }
    });
  }

  /** A computer's time by this phone's clock, for a time that runs on from it. */
  onPhoneClock(hostId: string, at: number): number {
    const sample = this.clockOffsetByHost[hostId];
    return sample !== undefined && sample.generation === this.hostConnectionGeneration(hostId) ? at + sample.offset : at;
  }

  /** What a computer's clock says now. */
  hostClockNow(hostId: string): number {
    return Date.now() - this.onPhoneClock(hostId, 0);
  }

  private takeHostClock(hostId: string, hostNow: number): void {
    this.clockAsked.add(hostId);
    const offset = clockOffsetOf(hostNow, Date.now());
    const generation = this.hostConnectionGeneration(hostId);
    const previous = this.clockOffsetByHost[hostId];
    if (previous?.generation === generation && previous.offset === offset) return;
    const sample: HostClockOffset = { generation, offset };
    this.clockOffsetByHost = recordSet(this.clockOffsetByHost, hostId, sample);
  }

  /** Lists show how long a session runs before any was opened: asks one that runs for the clock, once a connection. */
  private measureHostClock(hostId: string): void {
    const client = this.clients.get(hostId);
    if (client === undefined || this.clockAsked.has(hostId) || !this.hostOnline(hostId)) return;
    const running = [this.sessions, this.subSessions, this.taskSessions, this.botSessions]
      .map((list: SessionSummary[]): SessionSummary | undefined =>
        list.find((s: SessionSummary): boolean => s.hostId === hostId && s.phase === 'running'))
      .find((s: SessionSummary | undefined): boolean => s !== undefined);
    if (running === undefined) return;
    this.clockAsked.add(hostId);
    void client.call(client.wire.readClock(rawSessionIdOf(running.id))).catch((): void => {});
  }

  hostOnline(id: string): boolean {
    return this.hosts.some((host: HostSummary): boolean => host.id === id && this.signal(host) === 'connected');
  }

  retryCardList(id: string): void {
    const client = this.clients.get(id);
    if (client && this.failedListHosts.includes(id) && this.hostOnline(id) &&
      (this.listRequests.get(id) ?? 0) === 0) void this.loadHostList(id, client);
  }

  private async loadHostList(id: string, client: HostSessions): Promise<void> {
    const link = this.connections.get(id);
    const deltaSupported = link?.sessionListDeltaSupported === true;
    for (let attempt = 0; attempt < 2; attempt++) {
      const checking = this.archivesToCheck(id);
      const since = attempt === 0 && deltaSupported && !checking.length ? client.wire.listRevision : undefined;
      const request = client.wire.listSessions(since);
      const generation = this.hostConnectionGeneration(id);
      this.listRequests.set(id, request.id);
      if (this.failedListHosts.includes(id)) {
        this.failedListHosts = this.failedListHosts.filter(host => host !== id);
        this.onSessionCardChange?.();
      }
      let update: LiveSessionUpdate;
      try {
        update = await client.call(request);
      } catch {
        if (this.clients.get(id) !== client || this.listRequests.get(id) !== request.id) return;
        this.listRequests.delete(id);
        if (!this.hostOnline(id)) return; // The next welcome will fetch the missing list.
        if (attempt === 0) continue;
        if (!this.failedListHosts.includes(id)) this.failedListHosts = this.failedListHosts.concat(id);
        this.onSessionCardChange?.();
        return;
      }
      if (this.clients.get(id) !== client || this.listRequests.get(id) !== request.id) return;
      this.listRequests.set(id, 0);
      if (update?.sessions !== undefined && client.wire.sessionListReady &&
        generation === this.hostConnectionGeneration(id)) {
        for (const archive of checking) this.finishSessionArchive(archive);
        if (IOS_PARITY_UI) {
          this.sessionListReads = recordSet(this.sessionListReads, id, (this.sessionListReads[id] ?? 0) + 1);
        }
      }
      this.scheduleNotificationSync();
      this.readAheads.get(id)?.synced();
      return;
    }
  }

  get pairingRevision(): number {
    return this.pairingGeneration;
  }

  openPairingSheet(): void {
    if (this.onAddComputerRefused?.() === true) {
      return;
    }
    this.closePairingSheet();
    this.pairing = { active: true, kind: 'link', step: 'input', verificationCode: '', errorMessage: '', failure: '' };
  }

  private pairingHostMeta(hostId: string): PairingHostMeta {
    const saved = this.savedHosts.get(hostId);
    const summary = this.hostById(hostId);
    const meta: PairingHostMeta = {
      hostId,
      hostName: saved !== undefined ? shownHostName(saved) : summary?.name ?? hostId,
      platform: saved?.platform ?? summary?.platform ?? '',
    };
    if (saved?.relay?.id !== undefined && saved.relay.id.length > 0) {
      meta.relayId = saved.relay.id;
    }
    return meta;
  }

  setDeviceJoinsViewing(viewing: boolean): void {
    if (this.deviceJoinsViewing === viewing) return;
    this.deviceJoinsViewing = viewing;
    this.publishDeviceJoins();
  }

  private publishDeviceJoins(): void {
    clearTimeout(this.joinTimer);
    const now = Date.now();
    this.recentJoins.setDisplayActive(this.deviceJoinsViewing && !this.desktopLocked && this.foreground, now);
    const knownHosts: DeviceJoinHost[] = this.hosts.map((host: HostSummary): DeviceJoinHost => ({
      hostId: host.id,
      hostName: host.name,
      platform: host.platform,
    }));
    this.deviceJoins = this.desktopLocked ? [] : this.recentJoins.recent(now, knownHosts);
    const expiry = this.recentJoins.nextExpiry();
    if (expiry !== undefined && !this.desktopLocked) {
      this.joinTimer = setTimeout((): void => this.publishDeviceJoins(), Math.max(1, expiry - now));
    }
  }

  private publishPairingRequests(): void {
    this.frontPairingRequest = this.pairingQueue.front();
    this.pendingPairingCount = this.pairingQueue.size;
    this.pairingRequestDismissed = this.pairingQueue.isFrontDismissed();
    clearTimeout(this.pairingExpiryTimer);
    this.pairingExpiryTimer = -1;
    const nextExpiry = this.pairingQueue.nextExpiryMs();
    if (nextExpiry !== null) {
      const delay = Math.max(50, nextExpiry - Date.now() + 50);
      this.pairingExpiryTimer = setTimeout((): void => {
        this.pairingExpiryTimer = -1;
        this.pruneExpiredPairingRequests();
      }, delay);
    }
    this.scheduleNotificationSync();
  }

  /** Collapses the front approval sheet while keeping the pending request for banner reopen. */
  dismissPairingRequestSheet(): void {
    if (this.pairingQueue.dismiss()) {
      this.publishPairingRequests();
    }
  }

  /** Reopens the collapsed approval sheet from the Computers top pending banner. */
  reopenPairingRequestSheet(): void {
    if (this.pairingQueue.reopen()) {
      this.publishPairingRequests();
    }
  }

  async handleDiscoveryEvent(hostId: string, event: DiscoveryRequestEvent): Promise<void> {
    await this.pairingQueue.applyEvent(this.pairingHostMeta(hostId), event, Date.now());
    this.publishPairingRequests();
  }

  async refreshPendingDiscovery(hostId: string): Promise<void> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) {
      return;
    }
    const token = this.pairingQueue.beginPendingFetch(hostId);
    try {
      const event = await client.pendingDiscovery();
      if (this.clients.get(hostId) !== client || !this.hostOnline(hostId)) {
        return;
      }
      await this.pairingQueue.applyPendingSnapshot(this.pairingHostMeta(hostId), event, token, Date.now());
      this.publishPairingRequests();
    } catch {
      // Older hosts without remote.pendingDiscovery simply leave the queue untouched.
    }
  }

  async answerPairingRequest(cardKey: string, add: boolean, deviceName: string): Promise<PairingAnswerOutcome> {
    if (this.isAppLocked()) return { settled: false, counted: false, allGone: false, failedHostIds: [] };
    const outcome = await this.pairingQueue.answer(
      cardKey,
      add,
      deviceName,
      async (hostId: string, requestId: number, approve: boolean, name: string): Promise<DiscoveryAnswerResult> => {
        const client = this.clients.get(hostId);
        if (client === undefined || !this.hostOnline(hostId)) {
          throw new Error('offline');
        }
        if (!approve) return client.answerDiscovery(requestId, false, name);
        const finish = this.recentJoins.approving(hostId, name);
        let counted = false;
        try {
          const result = await client.answerDiscovery(requestId, true, name);
          counted = result === 'counted';
          return result;
        } finally {
          finish(counted);
          this.publishDeviceJoins();
        }
      },
      Date.now(),
    );
    this.publishPairingRequests();
    return outcome;
  }

  pruneExpiredPairingRequests(): void {
    if (this.pairingQueue.pruneExpired(Date.now())) {
      this.publishPairingRequests();
    }
  }

  private clearHostPairingRequests(hostId: string): void {
    if (this.pairingQueue.removeHost(hostId)) {
      this.publishPairingRequests();
    }
  }

  private clearAllPairingRequests(): void {
    clearTimeout(this.pairingExpiryTimer);
    this.pairingExpiryTimer = -1;
    if (this.pairingQueue.clear() || this.frontPairingRequest !== null || this.pendingPairingCount !== 0 ||
        this.pairingRequestDismissed) {
      this.frontPairingRequest = null;
      this.pendingPairingCount = 0;
      this.pairingRequestDismissed = false;
      this.scheduleNotificationSync();
    }
  }

  private rememberReview(id: string): void {
    if (!this.pairingReviews.includes(id)) this.pairingReviews = this.pairingReviews.concat(id);
  }

  private async clearReview(id: string): Promise<void> {
    try {
      await LiveHost.clearPairingReview(id);
      this.pairingReviews = this.pairingReviews.filter(other => other !== id);
    } catch {
      this.rememberReview(id);
    }
  }

  async reviewedPairings(): Promise<void> {
    if (this.isAppLocked() || this.pairing.active) return;
    await Promise.all(this.pairingReviews.map(id => this.clearReview(id)));
  }

  private pairingCurrent(generation: number, session: number, account?: string): boolean {
    const signedIn = accountSession.state.status === 'signedIn' ? accountSession.state.reading?.account.id : undefined;
    return generation === this.pairingGeneration && accountSession.sessionGeneration === session &&
      signedIn === account && !this.isAppLocked();
  }

  closePairingSheet(): void {
    this.pairingScanRequested = false;
    this.pairingGeneration++;
    this.pairingDecision?.(false);
    this.pairingDecision = null;
    this.answerDaemonAdd(this.daemonDecisionId, false);
    const link = this.pendingPair;
    this.pendingPair = null;
    if (link) void link.discardPairing();
    const round = this.accountRound;
    this.accountRound = null;
    if (round) {
      for (const member of round.members) {
        if (member.phase === 'added') continue;
        member.pairing?.cancel();
        if (member.review) this.rememberReview(member.review);
      }
    }
    this.pairing = { active: false, kind: 'link', step: 'input', verificationCode: '', errorMessage: '', failure: '' };
  }

  async pairWithComputer(computer: AccountComputer): Promise<void> {
    if (computer.state.kind !== 'connect') return;
    if (this.savedHosts.has(computer.state.host.publicKey)) {
      await this.refreshDevices();
      return;
    }
    await this.startAccountRound([computer.state.host]);
  }

  async pairWithComputers(computers: AccountComputer[], owner: string): Promise<void> {
    if (accountSession.state.status !== 'signedIn' || accountSession.state.reading?.account.id !== owner ||
      computers.length === 0 || computers.length > 16) return;
    const targets: AccountHost[] = [];
    const keys = new Set<string>();
    for (const computer of computers) {
      if (computer.state.kind !== 'connect') return;
      const target = computer.state.host;
      if (isOwnRelayDiscoveredHost(target) || this.savedHosts.has(target.publicKey) ||
        keys.has(target.publicKey) || target.relays.length === 0) return;
      keys.add(target.publicKey);
      targets.push(target);
    }
    if (targets.length === 1) return this.pairWithComputer(computers[0]);
    const group = createPairGroup(targets.map(target => target.relayId));
    if (!group) return;
    targets.sort((a, b) => group.hosts.indexOf(a.relayId) - group.hosts.indexOf(b.relayId));
    await this.startAccountRound(targets, group);
  }

  private newPairingMember(host: AccountHost): PairingMember {
    return { target: JSON.parse(JSON.stringify(host)) as AccountHost, id: host.relayId,
      name: host.name, attempt: ++this.accountAttempt, phase: 'connecting', code: '', failure: '', confirmed: false };
  }

  private async startAccountRound(targets: AccountHost[], group?: DiscoveryPairGroup): Promise<void> {
    if (this.isAppLocked() || (!relayRegions.relayOn && targets.some(target => !isOwnRelayDiscoveredHost(target)))) return;
    this.closePairingSheet();
    const round: AccountPairingRound = {
      generation: this.pairingGeneration, session: accountSession.sessionGeneration,
      account: accountSession.state.status === 'signedIn' ? accountSession.state.reading?.account.id : undefined,
      group, members: targets.map(target => this.newPairingMember(target)), code: '',
    };
    this.accountRound = round;
    this.publishAccountRound(round);
    await Promise.all(round.members.map(member => this.startPairingMember(round, member, group)));
  }

  private isCurrentMember(round: AccountPairingRound, member: PairingMember): boolean {
    return this.accountRound === round && this.pairingCurrent(round.generation, round.session, round.account) &&
      (relayRegions.relayOn || isOwnRelayDiscoveredHost(member.target)) &&
      round.members.includes(member) && member.id === member.target.relayId;
  }

  private publishAccountRound(round: AccountPairingRound): void {
    if (this.accountRound !== round) return;
    const first = round.members[0];
    const target = first.target;
    const own = isOwnRelayDiscoveredHost(target);
    const multiple = round.members.length > 1;
    this.pairing = {
      active: true, kind: 'account',
      step: multiple ? 'verifying' : first.phase === 'failed' ? 'error' :
        first.phase === 'connecting' ? 'connecting' : 'verifying',
      targetPlatform: target.platform, isOwnRelay: own,
      ownRelayLabel: own ? ownRelayDisplayName(target.ownRelayOrigin ?? target.relays[0] ?? '') : '',
      verificationCode: multiple ? round.code : first.code,
      errorMessage: '', failure: multiple ? '' : first.failure,
      retryAttempt: !multiple && first.phase === 'failed' ? first.attempt : undefined,
      matched: !multiple && (first.phase === 'waiting' || first.phase === 'saving' || first.phase === 'added'),
      members: multiple ? round.members.map((item: PairingMember): PairingMemberView => {
        return { id: item.id, name: item.name, attempt: item.attempt,
          phase: item.phase, code: item.code, failure: item.failure };
      }) : undefined,
    };
  }

  private async startPairingMember(round: AccountPairingRound, member: PairingMember,
    group?: DiscoveryPairGroup): Promise<void> {
    const target = member.target;
    const isOwn = isOwnRelayDiscoveredHost(target);
    const sessionGeneration = round.session;
    // Share first-use key creation. A failed read must not poison individual retries.
    const pendingKey = round.key ?? deviceKey();
    round.key = pendingKey;
    let key: X25519KeyPair;
    try {
      key = await pendingKey;
    } catch {
      if (round.key === pendingKey) round.key = undefined;
      if (this.isCurrentMember(round, member)) this.failMember(round, member, 'storage');
      return;
    }
    if (!this.isCurrentMember(round, member)) return;
    try {
      const model = deviceInfo.marketName || deviceInfo.productModel || 'HarmonyOS';
      const signedInAccountId = round.account;
      const pairing = new AccountPairing(target, key, () => buildHarmonyHello(
        getAppVersionName(), deviceInfo.osFullName || 'HarmonyOS',
        { name: this.chosenDeviceName || model, model },
        signedInAccountId,
      ), async (signal: CancelSignal) => {
        const dialer = new HarmonyTransportDialer();
        if (isOwn) {
          return dialOwnRelayHost(target, dialer, { signal });
        }
        dialer.pinOf = (origin: string): string | null => relayRegions.officialPinOf(origin);
        const pairingToken = async (refused: string, mainOnly: boolean): Promise<string | null> => {
          if (accountSession.sessionGeneration !== sessionGeneration) return null;
          const token = mainOnly ? await relayRegions.mainCredential(refused)
            : (await accountSession.relayToken(refused))?.token ?? null;
          return accountSession.sessionGeneration === sessionGeneration ? token : null;
        };
        return dialAccountHost(target, dialer, {
          signal,
          isSignedIn: (): boolean => accountSession.state.status === 'signedIn',
          relayCredentialCheck: (token: string) => relayRegions.relayCredentialCheck(token),
          getRelayToken: (refused: string): Promise<string | null> => pairingToken(refused, false),
          getMainRelayToken: (refused: string): Promise<string | null> => pairingToken(refused, true),
          getRelayPin: (origin: string): string | null => relayRegions.officialPinOf(origin),
          onRelayAttempted: (origin: string, attempt: RelayAttempt): void =>
            relayRegions.dialed(origin, attempt),
        });
      }, (step: AccountPairingStep): void => {
        if (member.pairing !== pairing || round !== this.accountRound) return;
        if (!this.isCurrentMember(round, member)) {
          this.closePairingSheet();
          if (!this.isAppLocked()) {
            this.pairing = { active: true, kind: 'account', step: 'error', verificationCode: '',
              errorMessage: '', failure: 'signed_out' };
          }
          return;
        }
        this.accountPairingStep(round, member, step, key.privateKey);
      }, group, new HarmonyChannelCompression());
      member.pairing = pairing;
      void pairing.run();
    } catch {
      if (this.isCurrentMember(round, member)) this.failMember(round, member, 'unreachable');
    }
  }

  private failMember(round: AccountPairingRound, member: PairingMember, failure: string): void {
    member.phase = 'failed';
    member.failure = failure;
    member.pairing?.cancel();
    member.pairing = undefined;
    if (member.review) {
      if (failure === 'rejected') {
        void this.clearReview(member.review);
      } else {
        // A confirmation can take effect before the computer's welcome reaches us.
        member.failure = 'unconfirmed';
        this.rememberReview(member.review);
      }
      member.review = undefined;
    }
    this.publishAccountRound(round);
  }

  private async computePairingCode(round: AccountPairingRound): Promise<void> {
    const group = round.group;
    if (!group) return;
    const parts: GroupTranscriptInput[] = [];
    for (const member of round.members) {
      // An individual match does not change the exchanges the approving device grouped.
      if (!member.transcript) return;
      parts.push({ relayId: member.id, transcript: member.transcript });
    }
    const code = await outgoingGroupCode(group, parts).catch(() => null);
    if (round.group !== group || !code || !round.members.every(item => this.isCurrentMember(round, item))) return;
    round.code = code;
    this.publishAccountRound(round);
  }

  private accountPairingStep(round: AccountPairingRound, member: PairingMember, step: AccountPairingStep,
    privateKey: Uint8Array): void {
    switch (step.kind) {
      case 'connecting': break;
      case 'compare':
        if (step.matched) break;
        if (member.phase !== 'connecting' || !/^\d{6}$/.test(step.code)) {
          this.failMember(round, member, 'confirmation_incomplete');
          return;
        }
        member.phase = 'compare';
        member.code = step.code;
        member.transcript = step.transcript;
        this.publishAccountRound(round);
        void this.computePairingCode(round);
        break;
      case 'failed':
        this.failMember(round, member, step.failure);
        break;
      case 'added':
        if (!member.confirmed || member.phase !== 'waiting' || !member.review ||
          step.host.id !== member.target.publicKey || step.host.hostKey !== member.target.publicKey ||
          (step.host.relay && step.host.relay.id !== member.id) ||
          (!isOwnRelayDiscoveredHost(member.target) && step.host.account && step.host.account !== round.account)) {
          this.failMember(round, member, 'confirmation_incomplete');
          return;
        }
        member.phase = 'saving';
        member.pairing = undefined;
        this.publishAccountRound(round);
        void this.finishAccountPairing(step.host, privateKey, round.generation, round, member);
        break;
    }
  }

  async retryPairingMember(attempt: number): Promise<void> {
    const round = this.accountRound;
    if (!round) return;
    const index = round.members.findIndex(item => item.attempt === attempt && item.phase === 'failed');
    if (index < 0 || !this.isCurrentMember(round, round.members[index])) return;
    const target = round.members[index].target;
    if (this.savedHosts.has(target.publicKey)) return;
    const member = this.newPairingMember(target);
    round.members[index] = member;
    round.group = undefined;
    round.code = '';
    this.publishAccountRound(round);
    await this.startPairingMember(round, member);
  }

  private async matchMember(round: AccountPairingRound, member: PairingMember): Promise<void> {
    if (!this.isCurrentMember(round, member) || member.phase !== 'compare' || !member.pairing) return;
    member.phase = 'waiting';
    this.publishAccountRound(round);
    try {
      const id = await LiveHost.beginPairingReview();
      if (!this.isCurrentMember(round, member) || member.phase !== 'waiting' || !member.pairing) {
        void this.clearReview(id);
        return;
      }
      member.review = id;
      member.confirmed = true;
      await member.pairing.confirm(true);
    } catch {
      if (this.isCurrentMember(round, member)) this.failMember(round, member, 'storage');
    }
  }

  async confirmPairingMember(attempt: number): Promise<void> {
    const round = this.accountRound;
    const member = round?.members.find(item => item.attempt === attempt);
    if (!round || !member || member.phase !== 'compare') return;
    await this.matchMember(round, member);
  }

  private async finishAccountPairing(host: PairedHost, privateKey: Uint8Array, generation: number,
    round: AccountPairingRound, member: PairingMember): Promise<void> {
    const hostGeneration = this.hostGeneration;
    const current = (): boolean => hostGeneration === this.hostGeneration && this.isCurrentMember(round, member) &&
      member.phase === 'saving' && member.confirmed && member.target.publicKey === host.id && host.hostKey === host.id;
    const review = member.review;
    if (!review || !current()) return;
    keepDeviceLocalState(host, this.savedHosts.get(host.id));
    try {
      await LiveHost.savePairedHost(host, privateKey, { review, current });
    } catch {
      if (current()) this.failMember(round, member, 'storage');
      else this.rememberReview(review);
      return;
    }
    if (!current()) {
      this.rememberReview(review);
      return;
    }
    const retired = this.discardHostDrafts(host.id);
    member.phase = 'added';
    member.review = undefined;
    void this.clearReview(review);
    this.publishAccountRound(round);
    this.pairedAgainOrRemoved(host.id);
    this.subscriptionInbox?.paired(host.id);
    const wasKnown = this.savedHosts.has(host.id);
    const wasOnboarding = this.showsOnboarding;
    const existing = this.connections.get(host.id);
    this.connections.delete(host.id);
    existing?.disconnect();
    this.closeClient(host.id);
    this.deviceListWatchersByHost.get(host.id)?.disconnected();
    this.savedHosts.set(host.id, host);
    this.showHost(host, 'connecting');
    this.finishOnboarding();
    await retired;
    if (hostGeneration !== this.hostGeneration || this.savedHosts.get(host.id) !== host) return;
    await this.reconnect(host.id);
    if (!this.isCurrentMember(round, member) || this.savedHosts.get(host.id) !== host) return;
    if (round.members.length === 1) {
      this.closePairingSheet();
      if (!wasKnown && !wasOnboarding) this.newlyPairedHostId = host.id;
    }
    void this.refreshDevices();
  }

  private knownHostRefs(): KnownHostRef[] {
    const known: KnownHostRef[] = [];
    for (const host of this.savedHosts.values()) {
      const ref: KnownHostRef = {
        id: host.id, publicKey: host.hostKey, name: host.name, platform: host.platform,
      };
      if (host.account !== undefined) {
        ref.account = host.account;
      }
      if (host.localName !== undefined) {
        ref.shownName = host.localName;
      }
      known.push(ref);
    }
    return known;
  }

  async refreshDevices(): Promise<void> {
    const known = this.knownHostRefs();
    const relays: HostRelay[] = [];
    for (const host of this.savedHosts.values()) {
      if (host.relay !== undefined) relays.push(host.relay);
    }
    void relayRegions.registerOwnRelays(relays);
    const officialTask = refreshAccountComputers(known);
    const ownTask = refreshOwnRelayComputers(known);
    const listed = await officialTask;
    if (Array.isArray(listed) && listed.length > 0) {
      this.healOfflineHostsFromDiscovery(listed);
    }
    await ownTask;
  }

  async refreshOwnRelayDevices(): Promise<void> {
    await refreshOwnRelayComputers(this.knownHostRefs());
  }

  async saveOwnRelayDiscoveryLink(rawLink: string): Promise<SaveOwnRelayDiscoveryResult> {
    const result = await ownRelayDiscoveryStore.saveLink(rawLink);
    if (result.ok) {
      void this.refreshOwnRelayDevices();
    }
    return result;
  }

  /** Adds (or updates by URL) one self-hosted relay discovery link with its own isolated AssetStore key. */
  async addOwnRelayDiscoveryLink(rawLink: string, name: string = ''): Promise<SaveOwnRelayDiscoveryResult> {
    const result = await ownRelayDiscoveryStore.addLink(rawLink, name);
    if (result.ok) {
      void this.refreshOwnRelayDevices();
    }
    return result;
  }

  /** Removes one self-hosted relay discovery link and its isolated AssetStore key. */
  async removeOwnRelayDiscoveryLink(id: string): Promise<void> {
    await ownRelayDiscoveryStore.removeLink(id);
    await this.refreshOwnRelayDevices();
  }

  async clearOwnRelayDiscoveryLink(): Promise<void> {
    await ownRelayDiscoveryStore.clearLink();
    await this.refreshOwnRelayDevices();
  }

  /**
   * Same-account offline relay auto-heal: when discovery returns a host whose public key
   * matches an already-paired host that is currently offline/disconnected, updates its
   * stored official relay metadata and triggers an automatic reconnect.
   */
  private healOfflineHostsFromDiscovery(listed: AccountHost[]): void {
    const terminalReasons: string[] = [
      'other_account', 'removed', 'rejected', 'update_client', 'update_host', 'invalid',
    ];
    let healedAnyRelay = false;
    for (let i = 0; i < listed.length; i++) {
      const discovered = listed[i];
      if (isOwnRelayDiscoveredHost(discovered)) {
        continue;
      }
      let matched: PairedHost | undefined = undefined;
      for (const candidate of this.savedHosts.values()) {
        if (candidate.hostKey === discovered.publicKey) {
          matched = candidate;
          break;
        }
      }
      if (matched === undefined || this.hostOnline(matched.id)) {
        continue;
      }
      const summary = this.hosts.find((row: HostSummary): boolean => row.id === matched?.id);
      if (summary?.connectionReason !== undefined && terminalReasons.includes(summary.connectionReason)) {
        continue;
      }
      const healed = healPairedHostRelay(matched, discovered);
      if (healed === null) {
        continue;
      }
      if (healed.changed) {
        this.savedHosts.set(matched.id, healed.host);
        healedAnyRelay = true;
        if (!this.demoOnly && !this.demoHosts.has(matched.id)) {
          void LiveHost.updatePairedHost(healed.host).catch((): void => {});
        }
      }
      const link = this.connections.get(matched.id);
      if (link !== undefined) {
        if (healed.changed && healed.host.relay !== undefined) {
          link.updateHostRelay(healed.host.relay, healed.host.lastRelay, healed.host.lastRelayOwn);
        } else if (summary === undefined || summary.signal === 'offline' || summary.signal === 'unreachable') {
          link.retry();
        }
      } else {
        void this.reconnect(matched.id);
      }
    }
    if (healedAnyRelay) {
      const relays: HostRelay[] = [];
      for (const host of this.savedHosts.values()) {
        if (host.relay !== undefined) relays.push(host.relay);
      }
      void relayRegions.registerOwnRelays(relays);
    }
  }

  private deviceNameStorage(): DeviceNameStorage {
    return {
      read: (): string => loadStoredStringPref(APPEARANCE_KEY_DEVICE_NAME, ''),
      write: (value: string): void => {
        writeAppearancePref(APPEARANCE_KEY_DEVICE_NAME, value);
      },
      remove: (): void => {
        deleteAppearancePref(APPEARANCE_KEY_DEVICE_NAME);
      },
    };
  }

  /** Returns the factory device name used when no custom device name is stored. */
  defaultDeviceName(): string {
    return resolveDefaultDeviceName(deviceInfo.marketName, deviceInfo.productModel);
  }

  /** Persists a custom device name, or clears the preference key when empty or equal to default. */
  setChosenDeviceName(raw: string | null): void {
    this.chosenDeviceName = persistChosenDeviceName(
      this.deviceNameStorage(),
      raw,
      this.defaultDeviceName(),
    );
  }

  /** Returns the device name presented to paired computers. */
  effectiveDeviceName(): string {
    return resolveEffectiveDeviceName(this.chosenDeviceName, this.defaultDeviceName());
  }

  /** Returns this device's paired ID on `hostId`, if connected. */
  deviceIdForHost(hostId: string): string {
    return this.hostDeviceIds.get(hostId) ?? '';
  }

  /** Returns whether `hostId` supports official/community/own relays and its multi-relay metadata. */
  hostRelayCapabilities(hostId: string): HostRelayCapabilities {
    const relay = this.savedHosts.get(hostId)?.relay;
    const live = typeof relayRegions.hostRelayStatus === 'function'
      ? relayRegions.hostRelayStatus(hostId)
      : null;
    return deriveHostRelayCapabilities(relay, live);
  }

  /** Returns saved `HostRelay` metadata for a paired host (for Host Detail chain & RD path). */
  savedHostRelay(hostId: string): HostRelay | undefined {
    return this.savedHosts.get(hostId)?.relay;
  }

  /** Returns whether `hostId` advertises multi-relay combination management (`HostInfo.multiRelay`). */
  hostMultiRelaySupported(hostId: string): boolean {
    if (this.hostDetailsByHost[hostId]?.multiRelay === true) {
      return true;
    }
    if (this.remoteAccessStatusByHost[hostId]?.multiRelay === true) {
      return true;
    }
    if (this.remoteAccessSettingsByHost[hostId]?.multiRelay === true) {
      return true;
    }
    return false;
  }

  /** Returns the signed-in account's authorized relay pool groups (`['official', 'community']` or `['community']`). */
  accountRelayGroups(): RelayGroup[] {
    if (accountSession.state.status !== 'signedIn') {
      return [];
    }
    return accountSession.relayGroups;
  }

  remoteStatusForHost(hostId: string): RemoteAccessStatusData | undefined {
    return this.remoteAccessStatusByHost[hostId];
  }

  remoteSettingsForHost(hostId: string): RemoteAccessSettingsData | undefined {
    return this.remoteAccessSettingsByHost[hostId];
  }

  private applyRemoteStatusRaw(hostId: string, raw: Object | null | undefined): void {
    const lang = this.relayLanguage();
    const isZh = lang.startsWith('zh');
    const knownRows: RelayRegionRow[] = typeof relayRegions.knownRegionRows === 'function'
      ? relayRegions.knownRegionRows()
      : [];
    const parsed = parseRemoteStatus(
      raw,
      this.deviceIdForHost(hostId),
      lang,
      isZh ? '主中继' : 'Main relay',
      isZh ? '官方中继' : 'Official relay',
      knownRows,
    );
    if (parsed !== null) {
      if (raw !== null && raw !== undefined) {
        this.remoteStatusRawByHost.set(hostId, raw);
      }
      this.remoteAccessStatusByHost = recordSet(this.remoteAccessStatusByHost, hostId, parsed);
      this.remoteAccessRevision++;
    }
  }

  private applyRemoteSettingsRaw(hostId: string, raw: Object | null | undefined): void {
    const parsed = parseHostRemoteSettings(raw);
    if (parsed !== null) {
      this.remoteAccessSettingsByHost = recordSet(this.remoteAccessSettingsByHost, hostId, parsed);
      this.remoteAccessRevision++;
    }
  }

  async refreshHostRemoteStatus(hostId: string): Promise<void> {
    if (!this.hostOnline(hostId)) return;
    try {
      const val = await this.requestHost(hostId, 'remote.status', null);
      if (val !== null) {
        this.applyRemoteStatusRaw(hostId, val);
      }
    } catch {
      // Older hosts or transient disconnects may not return remote.status; retry on next connect or remote.changed.
    }
  }

  async loadHostRemoteAccess(hostId: string): Promise<void> {
    if (!this.hostOnline(hostId)) {
      throw new Error('offline');
    }
    let loadedAny = false;
    let firstError: Error | null = null;
    const captureError = (err: Object): void => {
      if (firstError === null) {
        firstError = err instanceof Error ? err : new Error(String(err));
      }
    };
    const statusTask = this.requestHost(hostId, 'remote.status', null).then((val: Object | null): void => {
      if (val !== null) {
        this.applyRemoteStatusRaw(hostId, val);
        loadedAny = true;
      }
    }).catch(captureError);
    const settingsTask = this.requestHost(hostId, 'settings.get', null).then((val: Object | null): void => {
      if (val !== null) {
        this.applyRemoteSettingsRaw(hostId, val);
        loadedAny = true;
      }
    }).catch(captureError);
    await Promise.all([statusTask, settingsTask]);
    if (!loadedAny) {
      throw firstError ?? new Error(this.fallbackError('load_remote_access'));
    }
  }

  async updateHostRemoteSettings(hostId: string, remotePatch: RemoteSettingsPatch): Promise<void> {
    const remoteContainer: RemoteSettingsPatchContainer = { remote: remotePatch };
    const payload: RemoteSettingsUpdateParams = { patch: remoteContainer };
    await this.requestHost(hostId, 'settings.update', payload);
    await this.loadHostRemoteAccess(hostId).catch((): void => {});
  }

  async retryHostRemoteRelay(hostId: string): Promise<void> {
    await this.requestHost(hostId, 'remote.retryRelay', null);
    await this.loadHostRemoteAccess(hostId).catch((): void => {});
  }

  async measureHostRemoteRelays(hostId: string): Promise<void> {
    await this.requestHost(hostId, 'remote.measureRelays', null);
    await this.loadHostRemoteAccess(hostId).catch((): void => {});
  }

  async removeHostPairedDevice(hostId: string, deviceId: string): Promise<boolean> {
    const payload: RemoteDeviceIdParams = { id: deviceId };
    if (await this.requestHost(hostId, 'remote.removeDevice', payload) === 'not_removed') {
      throw new Error(this.fallbackError('request_failed'));
    }
    const removedSelf = deviceId.length > 0 && deviceId === this.deviceIdForHost(hostId);
    if (removedSelf) {
      this.botAvatarCache.forgetHost(hostId);
      this.botAvatars = recordDropPrefix(this.botAvatars, hostId + '/');
      this.botAvatarImages?.evictHost(hostId);
    } else {
      await this.loadHostRemoteAccess(hostId).catch((): void => {});
    }
    return removedSelf;
  }

  async renameHostPairedDevice(hostId: string, deviceId: string, name: string): Promise<void> {
    const payload: RemoteRenameDeviceParams = { id: deviceId, name };
    if (await this.requestHost(hostId, 'remote.renameDevice', payload) === 'not_renamed') {
      throw new Error(this.fallbackError('request_failed'));
    }
    // The name a sign-in tells the account, unless the user already chose one here.
    if (deviceId.length > 0 && deviceId === this.deviceIdForHost(hostId) && this.chosenDeviceName === null) {
      this.setChosenDeviceName(name);
    }
    await this.loadHostRemoteAccess(hostId).catch((): void => {});
  }

  /** Sets a host's per-host relay route override (`follow` | `auto` | `prefer:*` | legacy), persisting and rerouting. */
  setHostRelayPreference(hostId: string, preference: HostRelayRoutePreference): void {
    const host = this.savedHosts.get(hostId);
    if (host === undefined) {
      return;
    }
    const normalized = normalizeHostRelayRoute(preference) ?? 'follow';
    const stored: HostRelayRoutePreference | undefined = normalized === 'follow' ? undefined : normalized;
    if (host.relayPreference === stored) {
      return;
    }
    const updated: PairedHost = {
      id: host.id,
      hostKey: host.hostKey,
      name: host.name,
      platform: host.platform,
      version: host.version,
      route: host.route,
      addresses: host.addresses,
    };
    if (host.relay !== undefined) {
      updated.relay = host.relay;
    }
    if (host.account !== undefined) {
      updated.account = host.account;
    }
    if (host.lastRelay !== undefined) {
      updated.lastRelay = host.lastRelay;
    }
    if (host.lastRelayOwn !== undefined) {
      updated.lastRelayOwn = host.lastRelayOwn;
    }
    if (stored !== undefined) {
      updated.relayPreference = stored;
    }
    if (host.localName !== undefined) {
      updated.localName = host.localName;
    }
    this.savedHosts.set(hostId, updated);
    relayRegions.setHostRoutePreference(hostId, normalized);
    if (!this.demoOnly && !this.demoHosts.has(hostId)) {
      void LiveHost.updatePairedHost(updated).catch((): void => {});
    }
    const current = this.hosts.find((row: HostSummary): boolean => row.id === hostId);
    if (current !== undefined) {
      this.showHost(updated, this.signal(current), current.connectionReason);
    }
    const link = this.connections.get(hostId);
    if (link !== undefined) {
      link.setRelayPreference(normalized);
    }
  }

  /** `relay.prefer` for one connected host, resent only when its content changes. */
  private async syncRelayPrefer(id: string): Promise<void> {
    void this.syncSponsorPrefer(id);
    const link = this.connections.get(id);
    const signed = relayRegions.signedList();
    if (link === undefined || signed === null || !relayRegions.relayOn) {
      return;
    }
    if (accountSession.state.status !== 'signedIn') {
      return;
    }
    const regions = relayRegions.preferredRegions();
    // Never send an empty preference list before RTT measurements finish (mirrors iOS preferMessage).
    if (regions.length === 0) {
      return;
    }
    const tag = JSON.stringify([regions, signed.payload]);
    if (this.preferSent.get(id) === tag) {
      return;
    }
    // A prefer goes only while the device holds a valid relay token.
    if ((await accountSession.relayToken()) === null) {
      return;
    }
    try {
      await link.sendControl(JSON.stringify(buildPreferMessage(regions, signed)));
      if (this.connections.get(id) === link) {
        this.preferSent.set(id, tag);
      }
    } catch {
      // A prefer that never sent is retried at the next change or reconnect.
    }
  }

  /** `relay.prefer-sponsor` for one connected host that reads it, resent only when its content changes. */
  private async syncSponsorPrefer(id: string): Promise<void> {
    const link = this.connections.get(id);
    if (link === undefined || !this.hostWelcomeFeatures(id).includes(SPONSORS_CHANNEL_FEATURE)) {
      return;
    }
    if (relayRegions.preferSponsorMessage() === null || (await accountSession.relayToken()) === null) {
      return;
    }
    // Worked out after the wait, so that nothing older goes out after a newer one.
    const raw = relayRegions.preferSponsorMessage();
    if (raw === null || this.connections.get(id) !== link || this.sponsorPreferSent.get(id) === raw) {
      return;
    }
    // Noted before the send, or a change meanwhile would send the same again.
    this.sponsorPreferSent.set(id, raw);
    try {
      await link.sendControl(raw);
    } catch {
      // One that never went is sent again at the next change or reconnect.
      if (this.connections.get(id) === link && this.sponsorPreferSent.get(id) === raw) {
        this.sponsorPreferSent.delete(id);
      }
    }
  }

  private hostSummary(host: PairedHost, connection: HostConnectionKind, signal: HostSignal, reason?: string): HostSummary {
    const previous = this.hosts.find((row: HostSummary): boolean => row.id === host.id);
    const link = this.connections.get(host.id);
    const summary: HostSummary = {
      id: host.id, name: shownHostName(host), version: host.version,
      platform: host.platform === 'darwin' ? 'darwin' : host.platform === 'win32' ? 'win32' : 'linux',
      connection, signal, connectionReason: reason, latencyMs: null, addresses: host.addresses.map((address) => address.host),
      activeSessions: 0, needsYouCount: 0, pairedAt: previous?.pairedAt ?? Date.now(),
      restoredAt: signal === 'connected' && previous?.signal === 'reconnecting' ? Date.now() : previous?.restoredAt,
      cpuPercent: previous?.cpuPercent,
      memoryPercent: previous?.memoryPercent,
      terminalAllowed: link?.terminalAllowed === true,
      pushSupported: link?.pushSupported === true,
      loadSupported: link?.loadSupported === true,
      personalAgentSupported: this.hostSupportsPersonalAgent(host.id),
      queueReorderSupported: this.demoHosts.has(host.id) || link?.queueReorderSupported === true,
      cloudEnabled: this.cloudEnabledByHost[host.id] ?? previous?.cloudEnabled ?? true,
      relayPreference: host.relayPreference ?? 'follow',
    };
    if (connection === 'relay' && host.lastRelay !== undefined) {
      summary.relayOrigin = host.lastRelay;
      const isOwn = this.resolveHostRelayIsOwn(host, host.lastRelay);
      summary.relayIsOwn = isOwn;
      if (!isOwn) {
        const region = relayRegions.regionName(host.lastRelay, this.relayLanguage());
        const cleanRegion = region !== null ? sanitizeOfficialRegionLabel(region, '') : '';
        if (cleanRegion.length > 0) {
          summary.relayRegion = cleanRegion;
        }
      }
      if (typeof relayRegions.rttForOrigin === 'function') {
        summary.latencyMs = relayRegions.rttForOrigin(host.lastRelay);
      }
    }
    return summary;
  }

  private showHost(host: PairedHost, signal: HostSignal, reason?: string): void {
    this.botShares?.checkRecipients();
    const previous = this.hosts.find((row: HostSummary): boolean => row.id === host.id);
    if (signal === 'connected') {
      if (this.hostOfflineSince[host.id] !== undefined) {
        this.hostOfflineSince = recordDropKey(this.hostOfflineSince, host.id);
      }
    } else if (previous?.signal === 'connected' || (this.hostOfflineSince[host.id] === undefined && (signal === 'offline' || signal === 'unreachable' || signal === 'reconnecting'))) {
      this.hostOfflineSince = recordSet(this.hostOfflineSince, host.id, Date.now());
    }
    const next = this.hostSummary(host, signal === 'connected' ? host.route : 'offline', signal, reason);
    if (isPairedBotHomeHost(next) && previous?.signal !== signal &&
      (host.account === undefined || host.account === accountSession.state.reading?.account.id)) {
      const owner: ReportOwner = { scope: currentHostStorageScope(), generation: accountSession.sessionGeneration };
      if (signal === 'connected') this.phoneReportLog.record(owner, 'connected');
      else if (previous?.signal === 'connected') this.phoneReportLog.record(owner, 'disconnected');
      else if (signal === 'unreachable') this.phoneReportLog.record(owner, 'unavailable');
    }
    if (this.hosts.some((row: HostSummary): boolean => row.id === host.id)) {
      this.hosts = this.applyHostOrder(
        this.hosts.map((row: HostSummary): HostSummary => row.id === host.id ? next : row),
      );
    } else {
      this.hosts = this.applyHostOrder(this.hosts.concat([next]));
    }
    if (signal !== 'connected') {
      this.setHostSlow(host.id, false);
    }
    if (!isPairedBotHomeHost(next)) {
      this.forgetRequestScope(host.id);
      this.remoteAccessStatusByHost = recordDropKey(this.remoteAccessStatusByHost, host.id);
      this.botAvatarCache.forgetHost(host.id);
      this.botAvatars = recordDropPrefix(this.botAvatars, host.id + '/');
      this.botAvatarImages?.evictHost(host.id);
    }
    if (signal !== 'connected' && this.artifactLoading.includes(host.id)) {
      this.artifactRequests.delete(host.id);
      this.artifactLoading = this.artifactLoading.filter(id => id !== host.id);
    }
    this.syncSelection();
    this.updateUsageHosts();
    this.onSessionCardChange?.();
  }

  // Page-only events must not flush the frame of pending session patches.
  private publishUsageEvent(hostId: string, value: Record<string, Object>): boolean {
    const raw = value['type'] === 'event' ? value['event'] : value;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
    const type = (raw as Record<string, Object>)['type'];
    if (type !== 'usage.changed' && type !== 'usage.status') return false;
    this.publishHostEvent(hostId, { type: type as string, raw });
    return true;
  }

  private receiveUsage(hostId: string, value: Record<string, Object>): boolean {
    const consumed = this.usageFeed?.receive(hostId, value) === true;
    if (!consumed) this.usageLimitsFeed?.receive(hostId, value);
    return (IOS_PARITY_UI && this.publishUsageEvent(hostId, value)) || consumed;
  }

  private newLink(id: string): LiveHost {
    const model = deviceInfo.marketName || deviceInfo.productModel || 'HarmonyOS';
    const callbacks: NativeHostCallbacks = {
      onAnswering: (requestId: number): void => {
        if (this.connections.get(id) === link) this.clients.get(id)?.answering(requestId);
      },
      onReceive: (raw: string): void => {
        if (this.connections.get(id) !== link) return;
        const value = JSON.parse(raw) as Record<string, Object>;
        if (this.receiveUsage(id, value)) return;
        if (value['type'] === 'relay.own') {
          const savedHost = this.savedHosts.get(id);
          const parsedOwn = parseRelayOwnMessage(value, RELAY_URL);
          if (savedHost !== undefined && savedHost.relay !== undefined && parsedOwn !== null) {
            const nextRelay: HostRelay = { id: savedHost.relay.id, urls: savedHost.relay.urls.slice() };
            if (savedHost.relay.pin !== undefined) {
              nextRelay.pin = savedHost.relay.pin;
            }
            if (parsedOwn.owns !== undefined) {
              const nextOwns: OwnRelayEndpoint[] = [];
              for (let i = 0; i < parsedOwn.owns.length; i++) {
                const item = parsedOwn.owns[i];
                const ep: OwnRelayEndpoint = { url: item.url };
                if (item.pin !== null) ep.pin = item.pin;
                if (item.id !== undefined) ep.id = item.id;
                if (item.name !== undefined && item.name !== null) ep.name = item.name;
                nextOwns.push(ep);
              }
              if (nextOwns.length > 0) {
                nextRelay.own = nextOwns[0];
                nextRelay.owns = nextOwns;
              } else {
                nextRelay.owns = [];
              }
            } else if (parsedOwn.own !== null) {
              nextRelay.own = parsedOwn.own.pin !== null
                ? { url: parsedOwn.own.url, pin: parsedOwn.own.pin }
                : { url: parsedOwn.own.url };
            }
            if (parsedOwn.groups !== undefined) {
              nextRelay.groups = parsedOwn.groups.slice();
            } else if (savedHost.relay.groups !== undefined) {
              nextRelay.groups = savedHost.relay.groups.slice();
            }
            if (parsedOwn.policy !== undefined) {
              nextRelay.policy = { mode: parsedOwn.policy.mode, order: parsedOwn.policy.order.slice() };
            } else if (savedHost.relay.policy !== undefined) {
              nextRelay.policy = { mode: savedHost.relay.policy.mode, order: savedHost.relay.policy.order.slice() };
            }
            const updatedHost: PairedHost = {
              id: savedHost.id,
              hostKey: savedHost.hostKey,
              name: savedHost.name,
              platform: savedHost.platform,
              version: savedHost.version,
              route: savedHost.route,
              addresses: savedHost.addresses,
              relay: nextRelay,
              account: savedHost.account,
              lastRelay: savedHost.lastRelay,
              lastRelayOwn: savedHost.lastRelayOwn,
              relayPreference: savedHost.relayPreference,
              localName: savedHost.localName,
            };
            this.savedHosts.set(id, updatedHost);
            this.refreshHostRelayLabels();
            this.hostAdminRevision++;
          }
          const relayHostId = savedHost?.relay?.id;
          if (relayHostId !== undefined) {
            void relayRegions.adoptHostOwn(relayHostId, value).then((): void => {
              if (this.connections.get(id) === link) {
                this.refreshHostRelayLabels();
                this.hostAdminRevision++;
                link.relayRegionsChanged();
              }
            });
          }
          return;
        }
        if (value['type'] === 'relay.sponsors') {
          if (this.connections.get(id) === link) {
            void relayRegions.adoptHostSponsors(this.savedHosts.get(id)?.relay?.id ?? id, value).then((): void => {
              if (this.connections.get(id) === link) {
                this.refreshHostRelayLabels();
                link.relayRegionsChanged();
              }
            });
          }
          return;
        }
        if (value['type'] === 'relay.regions') {
          const relayHostId = this.savedHosts.get(id)?.relay?.id;
          if (relayHostId !== undefined) {
            void relayRegions.adoptHostRegions(relayHostId, value).then((): void => {
              if (this.connections.get(id) === link) {
                this.refreshHostRelayLabels();
                this.hostAdminRevision++;
                link.relayRegionsChanged();
                void this.syncRelayPrefer(id);
              }
            });
          }
          return;
        }
        const active = this.activeSessionId;
        if (value['type'] === 'resync') {
          const sessionId = value['sessionId'];
          const seq = value['seq'];
          if (sessionId === undefined) {
            const client = this.clients.get(id);
            client?.wire.markSessionsNeedSync?.(true);
            if (client && this.hostOnline(id)) void this.loadHostList(id, client);
            if (active?.startsWith(id + '/')) this.requestResync(active);
          } else if (active?.startsWith(id + '/') && typeof sessionId === 'string' && typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0) {
            this.requestResync(id + '/' + sessionId, seq);
          }
        } else {
          this.clients.get(id)?.receive(value, IOS_PARITY_UI);
        }
      },
      onDisconnect: (): void => {
        if (this.connections.get(id) !== link) { return; }
        this.connections.delete(id);
        this.hostConnectionGenByHost.delete(id);
        this.preferSent.delete(id);
        this.sponsorPreferSent.delete(id);
        this.clearLegacyBotAvatarHost(id);
        this.closeClient(id);
        this.sessionViewers = recordDropPrefix(this.sessionViewers, id + '/');
        this.appIssues = recordDropKey(this.appIssues, id);
        this.mutedSessionsByHost = recordDropKey(this.mutedSessionsByHost, id);
        this.gitStatusByKey = recordDropPrefix(this.gitStatusByKey, id + '\n');
        this.sessionTerminalsByHost = recordDropKey(this.sessionTerminalsByHost, id);
        this.sessionDevicesByHost = recordDropKey(this.sessionDevicesByHost, id);
        this.hostDeviceIds.delete(id);
        this.botScreensByHost.get(id)?.disconnected();
        this.deviceListWatchersByHost.get(id)?.disconnected();
        this.subagentReads?.clearHost(id);
        this.clearHostPairingRequests(id);
        this.markHostUpdateDisconnected(id);
        this.stopHostLoadTimerOnly(id);
        const host = this.savedHosts.get(id);
        if (host) { this.showHost(host, 'unreachable'); }
        this.notifyHostConnectionChanged(id);
        if (this.activeSessionId?.startsWith(id + '/')) this.readySession = null;
      },
      onState: (signal: HostSignal, reason?: string): void => {
        if (this.connections.get(id) !== link || signal === 'connected') return;
        this.clients.get(id)?.setConnected(false);
        if (this.hostUpdateBusy(id) || this.fleetInBatchHosts.has(id)) this.markHostUpdateDisconnected(id);
        this.forgetComposerLists(id);
        this.disconnectGitWatches(id);
        if (reason === 'removed' || reason === 'rejected') {
          this.subscriptionInbox?.forget(id);
          if (reason === 'removed') void this.discardHostDrafts(id);
          deleteAppearancePref(this.notificationChoicesKey(id));
          this.stopReadAhead(id);
          this.hostSummariesByHost.delete(id);
          this.deletedSessionsByHost.delete(id);
          this.deviceCache?.remove(id);
        } else {
          this.subscriptionInbox?.disconnect(id);
          this.readAheads.get(id)?.disconnected();
        }
        this.hostConnectionGenByHost.delete(id);
        this.cancelSessionShow(id);
        this.botScreensByHost.get(id)?.disconnected();
        this.deviceListWatchersByHost.get(id)?.disconnected();
        this.subagentReads?.clearHost(id);
        this.clearHostPairingRequests(id);
        if (this.usageFeed !== null) this.clients.get(id)?.cancelCalls('usage.');
        if (signal === 'unreachable' || signal === 'offline') {
          this.clients.get(id)?.cancelCalls('agents.authenticate');
        }
        const host = this.savedHosts.get(id);
        if (host === undefined) return;
        this.showHost(host, signal, reason);
        this.notifyHostConnectionChanged(id);
        if (signal === 'unreachable' || signal === 'offline') relayRegions.failed();
        if (this.activeSessionId?.startsWith(id + '/')) this.threadError = null;
        this.scheduleNotificationSync();
      },
      onConnected: (host: PairedHost, resumed: boolean, deviceId: string): void => {
        if (this.connections.get(id) === link) this.connected(host, resumed, deviceId);
      },
      onComputerLiveReady: (): void => {
        if (this.connections.get(id) !== link) return;
        const nextGen = link.connectionGeneration;
        if (this.hostConnectionGenByHost.get(id) !== nextGen) {
          this.hostConnectionGenByHost.set(id, nextGen);
          this.notifyHostConnectionChanged(id);
        } else {
          this.notifyHostAvailabilityChanged(id);
        }
      },
      onVerificationCode: (code: string): void => {
        if (this.pendingPair === link) {
          this.pairing = { active: true, kind: 'link', step: 'verifying', verificationCode: code, errorMessage: '', failure: '' };
        }
      },
    };
    const link: LiveHost = new LiveHost({
      appVersion: getAppVersionName(), osVersion: deviceInfo.osFullName || 'HarmonyOS',
      device: { name: this.chosenDeviceName || model, model },
      account: accountSession.state.reading?.account.id,
      getAccount: (): string | undefined => accountSession.state.status === 'signedIn'
        ? accountSession.state.reading?.account.id : undefined,
      features: [RELAY_REGIONS_FEATURE],
      getRelayToken: async (refused?: string): Promise<string | null> =>
        (await accountSession.relayToken(refused ?? ''))?.token ?? null,
      getMainRelayToken: (refused?: string): Promise<string | null> =>
        relayRegions.mainCredential(refused ?? ''),
      getRelayPin: (origin: string): string | null => relayRegions.officialPinOf(origin),
      getSponsorNode: (origin: string): SponsorNode | null => relayRegions.sponsorNode(origin),
      isRelayBarred: (origin: string): boolean => relayRegions.isRelayBarred(origin),
      isOfficialRelayAllowed: (): boolean =>
        relayRegions.relayOn && accountSession.state.status === 'signedIn' &&
        (this.isOfficialRelayAllowedByPolicy === null || this.isOfficialRelayAllowedByPolicy()),
      relayCredentialCheck: (token: string) => relayRegions.relayCredentialCheck(token),
      prepareRelayToken: (refused?: string): Promise<string | null> =>
        relayRegions.token(refused ?? ''),
      resolveRelayTargets: (relay: HostRelay, opts: ResolveRelayOptions): RelayEndpoint[] =>
        relayRegions.resolveTargets(relay, opts),
      onRelayAttempted: (origin: string, attempt: RelayAttempt, sent?: SponsorNode): void =>
        relayRegions.dialed(origin, attempt, sent),
      onRelayFailed: (origin: string, unexpected: boolean): void => relayRegions.failed(origin, unexpected),
      onRelayStable: (origin: string, since: number): void => relayRegions.stable(origin, since),
      getRelayPenalty: (origin: string): number => relayRegions.regionPenalty(origin),
      resolveRelayEndpoints: (relay) => {
        const own = ownRelayEndpoint(relay, RELAY_URL);
        const officialOk = accountSession.state.status === 'signedIn' &&
          (this.isOfficialRelayAllowedByPolicy === null || this.isOfficialRelayAllowedByPolicy());
        return officialOk
          ? relayRegions.resolveEndpoints(relay) : own === null ? [] : [own.url];
      },
      onRelayDrain: (origin: string, official?: boolean, probe?: boolean): void => {
        relayRegions.noteDrain(origin, official ?? true);
        if (!probe && this.connections.get(id) === link) link.relayDrained(origin);
      },
    }, callbacks);
    if (this.desktopLocked) link.setDesktopLocked(true);
    link.setForeground(this.foreground);
    link.networkChanged(this.cellularOnly);
    return link;
  }

  private connected(host: PairedHost, resumed: boolean, deviceId: string): void {
    const client = this.clients.get(host.id);
    if (client === undefined) return;
    // Metadata updates repeat this callback. A route change can skip the disconnect callback,
    // so cancel old watches before anything on the new connection can flush the queue.
    const liveLink = this.connections.get(host.id);
    const nextConnGen = liveLink?.connectionGeneration ?? 0;
    this.subscriptionInbox?.welcome(host.id, nextConnGen, resumed);
    const nextGitGen = liveLink?.welcomeGeneration ?? nextConnGen;
    const previous = this.gitWatchConnections.get(host.id);
    const restoreGit = !previous || previous.link !== liveLink || previous.generation !== nextGitGen;
    if (restoreGit) {
      this.disconnectGitWatches(host.id);
      if (liveLink) this.gitWatchConnections.set(host.id, { link: liveLink, generation: nextGitGen });
    }
    if (!resumed) this.appIssues = recordDropKey(this.appIssues, host.id);
    const wasOnline = this.hostOnline(host.id);
    const cachedLegacyVersion = this.legacyBotAvatarHosts.get(host.id);
    if (!resumed || (cachedLegacyVersion !== undefined && cachedLegacyVersion !== (host.version ?? '').trim())) {
      this.clearLegacyBotAvatarHost(host.id);
    }
    // The link still has the name from when it was dialed; it stores this same object next.
    host.localName = this.savedHosts.get(host.id)?.localName;
    this.savedHosts.set(host.id, host);
    if (liveLink !== undefined) {
      this.personalAgentSupportedByHost = recordSet(
        this.personalAgentSupportedByHost,
        host.id,
        liveLink.personalAgentSupported,
      );
      if (!liveLink.personalAgentSupported) {
        this.personalBotIdByHost = recordSet(this.personalBotIdByHost, host.id, null);
      }
      this.personalAgentRevision++;
    }
    if (deviceId.length > 0) {
      this.hostDeviceIds.set(host.id, deviceId);
    }
    client.wire.identify(shownHostName(host), deviceId, resumed);
    client.setConnected(true);
    const ahead = this.ensureReadAhead(host.id, client);
    if (!resumed) {
      client.cancelCalls('agents.authenticate');
      this.botChatsOrder.reconnected(host.id);
      ahead?.connected();
    }
    this.showHost(host, 'connected');
    if (!wasOnline) this.refreshPendingAsks();
    if (restoreGit) {
      const prefix = host.id + '\n';
      this.gitPanelWatches.forEach((watch: GitPanelWatch, key: string): void => {
        if (!key.startsWith(prefix)) return;
        const folder = key.substring(prefix.length);
        if (watch.count > 0) void this.refreshPanelGit(host.id, folder, watch);
        else if (resumed) void this.sendPanelUnwatch(host.id, folder, watch);
        else this.gitPanelWatches.delete(key);
      });
      const references = this.gitHubWatches.get(host.id);
      if (resumed) references?.resumed();
      else references?.reconnected();
    }
    const newConnection = this.hostConnectionGenByHost.get(host.id) !== nextConnGen;
    if (newConnection) {
      this.hostConnectionGenByHost.set(host.id, nextConnGen);
      this.hostSettingsByHost = recordDropKey(this.hostSettingsByHost, host.id);
      this.forgetComposerLists(host.id);
      void this.refreshCommands(host.id);
      void this.refreshAgentOptions(host.id);
      this.notifyHostConnectionChanged(host.id);
    }
    this.clockAsked.delete(host.id);
    this.subagentReads?.clearHost(host.id);
    this.measureHostClock(host.id);
    this.requestRounds.nextHost(host.id);
    this.refreshPendingAsks();
    if (this.usageLimitsFeed !== null) {
      this.usageLimitsFeed.ensureHostAgents(host.id);
    }
    this.artifactHostsRead.delete(host.id);
    if (this.libraryVisible || this.activeSessionId?.startsWith(host.id + '/') || this.artifactTitles?.needed()) {
      void this.refreshArtifacts(host.id);
      if (this.libraryVisible) void this.readSharing(host.id);
    }
    void this.refreshHostAgents(host.id);
    if (this.subscriptionInbox || this.connections.get(host.id)?.pushSupported === true) {
      void this.refreshHostNotifications(host.id, newConnection);
    }
    this.preferSent.delete(host.id);
    this.sponsorPreferSent.delete(host.id);
    void this.syncRelayPrefer(host.id);
    void this.refreshDevices();
    this.releaseAttachments(host.id);
    this.attachmentDrafts.forEach((box: AttachmentDraft, draftId: string): void => {
      if (box.hostId === host.id && this.sharedBoxCurrent(draftId, host.id)) {
        void box.confirm().catch((): void => { this.issue(draftId, 'draft'); });
      }
    });
    const active = this.activeSessionId;
    this.cancelSessionShow(host.id);
    if (resumed) {
      this.reportSession(host.id, active?.startsWith(host.id + '/') ? active.substring(host.id.length + 1) : null);
    }
    if (active?.startsWith(host.id + '/')) {
      if (!resumed || (this.sessionRead === null && this.readySession !== active) ||
          this.sendCoordinator.hasUnverifiedHeld(active)) {
        this.openGeneration++;
        this.clearSessionRead();
        // A restarted host can begin a new sequence for this session.
        if (!resumed && this.resyncSeq !== null) this.resyncSeq = 0;
        void this.loadSession(active);
      } else {
        this.scheduleHeld(active);
      }
    }
    const needsListLoad = !resumed || this.archivesToCheck(host.id).length > 0 || (!wasOnline && !this.listRequests.has(host.id)) ||
      (client.wire.needsSessionsSync === true && (this.listRequests.get(host.id) ?? 0) === 0);
    if (needsListLoad) {
      void this.loadHostList(host.id, client);
    } else if (resumed && this.listRequests.get(host.id) === 0) {
      ahead?.synced();
    }
    if (resumed) this.onCardUsage?.();
    this.readChangingLists(host.id);
    if (!resumed || !wasOnline) {
      this.botAvatarCache.onHostConnected(host.id);
    }
    const botScreens = this.botScreensByHost.get(host.id);
    if (botScreens !== undefined) {
      if (resumed) botScreens.resumed();
      else botScreens.reconnected();
      this.clearUnreadForVisibleBots(host.id);
    }
    void this.refreshBots(host.id);
    void this.refreshSshServers(host.id);
    this.agentInboxUnsupportedHosts.delete(host.id);
    void this.refreshAgentInbox(host.id);
    const deviceListWatcher = this.deviceListWatchersByHost.get(host.id);
    if (deviceListWatcher !== undefined) {
      if (resumed) deviceListWatcher.resumed();
      else deviceListWatcher.reconnected();
    }
    void this.restoreSwarmWatches(host.id);
    void this.refreshPendingDiscovery(host.id);
    void this.refreshHostSettings(host.id);
    void this.refreshHostRemoteStatus(host.id);
    void this.refreshStarState(host.id);
    void this.reconcileHostUpdateOnConnect(host.id, host.version);
    if ((this.hostLoadWatchCounts.get(host.id) ?? 0) > 0 && this.connections.get(host.id)?.loadSupported === true) {
      void this.renewHostLoadLease(host.id);
    }
    void this.retryMcpRestores(host.id);
    this.onHostConnected?.(host.id);
    this.scheduleNotificationSync();
  }

  /**
   * Reads again what a computer otherwise tells through events, for the ones missed while the app was
   * away or not connected. Session changes come with the session list.
   */
  private readChangingLists(hostId: string): void {
    void this.refreshTasks(hostId);
    void this.refreshRoutines(hostId);
    void this.refreshWorkflows(hostId);
    void this.refreshHostProjects(hostId);
    void this.refreshHostModelProviders(hostId);
  }

  // The host's sessions as this device saved them while it was connected, shown until the live
  // list lands; a live update for the host always replaces them wholesale.
  private restoreCachedLists(hostId: string): void {
    const cached = this.deviceCache?.lists(hostId);
    if (cached === undefined) return;
    if (!this.sessions.some((s: SessionSummary): boolean => s.hostId === hostId)) {
      const combined = cached.sessions.concat(cached.subSessions ?? [])
        .map((s: SessionSummary): SessionSummary => this.qualifySession(hostId, s));
      const partitioned = partitionHostSessions(combined);
      this.sessions = this.sessions.concat(partitioned.topLevel);
      if (!this.subSessions.some((s: SessionSummary): boolean => s.hostId === hostId)) {
        this.subSessions = this.subSessions.concat(partitioned.subSessions);
      }
    }
    if (cached.archivedSessions && !this.archivedSessions.some((s: SessionSummary): boolean => s.hostId === hostId)) {
      this.archivedSessions = this.archivedSessions.concat(
        cached.archivedSessions.map((s: SessionSummary): SessionSummary => this.qualifySession(hostId, s)),
      );
    }
    if (cached.projects && this.hostProjectsByHost[hostId] === undefined) {
      this.hostProjectsByHost = recordSet(this.hostProjectsByHost, hostId, cached.projects);
    }
    if (cached.noProject && this.noProjectByHost[hostId] === undefined) {
      this.noProjectByHost = recordSet(this.noProjectByHost, hostId, cached.noProject);
    }
    if (cached.tasks && !this.tasks.some((t: TaskSummary): boolean => t.hostId === hostId)) {
      this.tasks = this.tasks.concat(cached.tasks);
    }
    if (cached.taskSessions && !this.taskSessions.some((s: SessionSummary): boolean => s.hostId === hostId)) {
      this.taskSessions = this.taskSessions.concat(cached.taskSessions);
    }
    if (cached.artifacts) {
      this.artifacts = this.artifacts.filter(a => a.hostId !== hostId).concat(cached.artifacts);
      this.shareArtifactTitles();
    }
    if (cached.bots && !this.bots.some((b: BotView): boolean => b.hostId === hostId)) {
      this.bots = sortBotsHomeOrder(this.bots.concat(cached.bots));
      for (let i = 0; i < cached.bots.length; i++) {
        const bot = cached.bots[i];
        if (isPictureAvatar(bot.avatar)) {
          this.botAvatarImages?.warmFromDisk(bot.hostId, bot.id, bot.avatar.file ?? '', bot.updatedAt);
        }
      }
      this.botAvatarCache.restoreFromDisk(hostId, cached.bots);
    }
    if (cached.botPins && this.botPinsByHost[hostId] === undefined) {
      this.botPinsByHost = recordSet(this.botPinsByHost, hostId, cached.botPins);
    }
    if (cached.botRequests && !this.botRequests.some((r: BotRequest): boolean => r.hostId === hostId)) {
      this.botRequests = this.botRequests.concat(cached.botRequests)
        .sort((a: BotRequest, b: BotRequest): number => b.updatedAt - a.updatedAt);
    }
    if (cached.botChannels && !this.botChannels.some((c: BotChannelView): boolean => c.hostId === hostId)) {
      this.botChannels = this.botChannels.concat(cached.botChannels);
    }
    if (cached.personalAgentSupported !== undefined && this.personalAgentSupportedByHost[hostId] === undefined) {
      this.personalAgentSupportedByHost = recordSet(
        this.personalAgentSupportedByHost,
        hostId,
        cached.personalAgentSupported,
      );
    }
    if (cached.personalBotId !== undefined && this.personalBotIdByHost[hostId] === undefined) {
      this.personalBotIdByHost = recordSet(this.personalBotIdByHost, hostId, cached.personalBotId);
    }
    if (cached.personalRoutingMode !== undefined && this.personalRoutingModeByHost[hostId] === undefined) {
      this.personalRoutingModeByHost = recordSet(this.personalRoutingModeByHost, hostId, cached.personalRoutingMode);
    }
    if (cached.botOrder !== undefined && this.botOrderByHost[hostId] === undefined) {
      this.botOrderByHost = recordSet(this.botOrderByHost, hostId, cached.botOrder);
    }
    this.syncSelection();
  }

  async restoreHosts(): Promise<void> {
    if (this.demoOnly) return;
    const generation = this.hostGeneration;
    const removals = this.hostRemovalRevision;
    // Region or timing changes resend `relay.prefer` to every connected host.
    if (relayRegions.onStateChange === null) {
      let relayOn = relayRegions.relayOn;
      let officialOnly = relayRegions.officialOnly;
      let nodeTokens = relayRegions.nodeTokensRevision;
      let preference = relayPreferenceRaw(relayRegions.preferring);
      let signedPayload = relayRegions.signedList()?.payload ?? '';
      relayRegions.onStateChange = (): void => {
        const nextPreference = relayPreferenceRaw(relayRegions.preferring);
        const preferenceChanged = nextPreference !== preference;
        preference = nextPreference;
        const nextSignedPayload = relayRegions.signedList()?.payload ?? '';
        const listChanged = nextSignedPayload.length > 0 && nextSignedPayload !== signedPayload;
        signedPayload = nextSignedPayload;
        const nodeTokensCame = nodeTokens !== relayRegions.nodeTokensRevision;
        nodeTokens = relayRegions.nodeTokensRevision;
        const officialOnlyChanged = officialOnly !== relayRegions.officialOnly;
        officialOnly = relayRegions.officialOnly;
        if (relayOn !== relayRegions.relayOn) {
          relayOn = relayRegions.relayOn;
          if (!relayOn && this.accountRound?.members.some(member => !isOwnRelayDiscoveredHost(member.target))) {
            this.closePairingSheet();
          }
          for (const link of this.connections.values()) link.relayChanged();
          void this.refreshDevices();
        } else if (preferenceChanged) {
          for (const link of this.connections.values()) link.relayChanged(true);
        } else if (officialOnlyChanged) {
          for (const link of this.connections.values()) link.relayChanged();
        } else if (listChanged || nodeTokensCame) {
          for (const link of this.connections.values()) link.relayRegionsChanged();
        }
        for (const id of Array.from(this.connections.keys())) {
          void this.syncRelayPrefer(id);
        }
        // Refresh cached region names on connected relay host rows once the signed list loads.
        this.refreshHostRelayLabels();
      };
    }
    let stored: StoredHosts;
    try {
      stored = await LiveHost.loadPairedHosts();
    } catch {
      if (generation === this.hostGeneration) this.hostsUnread = true;
      return;
    }
    if (generation !== this.hostGeneration) { return; }
    // A read can span a removal. Read the remaining pairings again before starting any connections.
    if (removals !== this.hostRemovalRevision) return this.restoreHosts();
    this.hostStorageError = false;
    this.hostsUnread = false;
    stored.reviews?.forEach(id => this.rememberReview(id));
    this.unreadableHostIds = stored.unreadable;
    this.removableHostIds = stored.copied;
    this.hostCopyProblem = stored.copyProblem;
    if (stored.hosts.length > 0) {
      this.onServerChosen?.();
    }
    for (const host of stored.hosts) {
      if (this.connections.has(host.id)) { continue; }
      this.savedHosts.set(host.id, host);
      if (host.relayPreference !== undefined) {
        relayRegions.setHostRoutePreference(host.id, host.relayPreference);
      }
      this.showHost(host, 'connecting');
      this.restoreCachedLists(host.id);
      void this.reconnect(host.id);
    }
    this.hostsRead = true;
    this.botShares?.accountChanged();
    this.onSessionCardChange?.();
    // Apply pending personal computer selection after switching back from a company server.
    if (currentHostStorageScope() === 'official') {
      this.personalHosts = this.hosts.slice();
      if (this.pendingOfficialHostId !== null && this.savedHosts.has(this.pendingOfficialHostId)) {
        this.selectedHostId = this.pendingOfficialHostId;
        this.pendingOfficialHostId = null;
      }
    } else if (this.personalHosts.length === 0) {
      void this.loadPersonalHostSummaries();
    }
    // Clear persisted host filter if that computer is no longer paired.
    if (this.selectedHostId !== null && !this.savedHosts.has(this.selectedHostId)) {
      this.selectedHostId = null;
      writeAppearancePref(APPEARANCE_KEY_HOST_FILTER, '');
    }
  }

  private async forgetPairing(id: string, samePairing?: () => boolean): Promise<boolean> {
    const scope = currentHostStorageScope();
    const pairing = LiveHost.pairingKey?.(id);
    const current = (): boolean => currentHostStorageScope() === scope && LiveHost.pairingKey?.(id) === pairing &&
      (!samePairing || samePairing());
    const removed = await this.drafts.forgetPairing(id + '/', async (): Promise<boolean> =>
      !this.isAppLocked() && current() && await LiveHost.forgetHost(id, current) !== false);
    if (removed) this.hostRemovalRevision++;
    if (removed && current()) {
      this.subscriptionInbox?.forget(id);
      this.releaseHostDrafts(id);
      this.drafts.clearPrefix(id + '/');
      try { await this.drafts.forgetHostShareSends(id, current); } catch { /* Share draft cleanup cannot fail host removal. */ }
    }
    return removed;
  }

  /** Removes the unreadable records there is a copy of, and nothing else. Returns why it did not work, or null. */
  async removeUnreadableHosts(): Promise<string | null> {
    if (this.isAppLocked()) return yuyuSecurityText(this.effectiveAppLanguage()).unlockFirst;
    if (this.demoOnly) return null;
    for (const id of this.removableHostIds.slice()) {
      // Paired again meanwhile, so the record is a good one now.
      if (this.savedHosts.has(id)) { continue; }
      try {
        const choicesKey = this.notificationChoicesKey(id);
        if (!await this.forgetPairing(id, (): boolean => !this.savedHosts.has(id))) continue;
        this.clearMcpInstalls(id);
        if (IOS_PARITY_UI && choicesKey === this.notificationChoicesKey(id)) forgetHomeModes(this.workflowOwner(), id);
        deleteAppearancePref(choicesKey);
      } catch (error) {
        return (error as Error).message;
      }
      this.pairedAgainOrRemoved(id);
    }
    return null;
  }

  private pairedAgainOrRemoved(id: string): void {
    this.forgetRequestScope(id);
    this.unreadableHostIds = this.unreadableHostIds.filter((other: string): boolean => other !== id);
    this.removableHostIds = this.removableHostIds.filter((other: string): boolean => other !== id);
    if (this.removableHostIds.length === this.unreadableHostIds.length) this.hostCopyProblem = '';
  }

  // Closing the optional sign-in sheet cannot cancel a pairing already committed on disk.
  private async connectCommittedPair(id: string, host: PairedHost): Promise<void> {
    if (this.savedHosts.get(id) !== host || host.id !== id || host.hostKey !== id || this.connections.has(id)) return;
    if (!this.foreground || this.isAppLocked()) {
      this.deferredPairConnections.set(id, host);
      return;
    }
    await this.reconnect(id);
  }

  private connectDeferredPairs(): void {
    if (!this.foreground || this.isAppLocked()) return;
    this.deferredPairConnections.forEach((host: PairedHost, id: string): void => {
      this.deferredPairConnections.delete(id);
      void this.connectCommittedPair(id, host);
    });
  }

  async reconnect(id: string): Promise<void> {
    const host = this.savedHosts.get(id);
    if (!host) { return; }
    const existing = this.connections.get(id);
    if (existing !== undefined) {
      existing.retry();
      return;
    }
    const link = this.newLink(id);
    this.connections.set(id, link);
    this.sshLeasesLoadedHosts.delete(id);
    this.sshLeasesInFlight.delete(id);
    const client = new HostSessions(
      id,
      shownHostName(host),
      (raw: string, upload?: Uint8Array, onRawResponse?: (bytes: Uint8Array) => void,
        canSend?: HostSendCheck, mode?: HostSendMode, uploadGate?: UploadGate, writeArchive?: ArchiveWriter): Promise<void> =>
        link.send(raw, upload, onRawResponse, canSend, mode, uploadGate, writeArchive),
      (update: LiveSessionUpdate): void => {
        if (this.clients.get(id) === client) this.receiveUpdate(id, update);
      },
      (requestId: number): void => link.cancelRequest(requestId),
      (slow: boolean): void => this.setHostSlow(id, slow),
      this.deviceCache?.pictures?.of(id),
      (): void => this.notifyReadAheadUpdate(),
    );
    this.installApprovalCheck(id, client);
    client.writeGuard = (): (() => boolean) => {
      if (this.clients.get(id) !== client || !this.hostOnline(id)) return (): boolean => false;
      return this.hostWriteGuard(id);
    };
    client.wire.connectionGeneration = (): number => this.hostConnectionGeneration(id);
    this.clients.set(id, client);
    this.stopReadAhead(id);
    this.ensureReadAhead(id, client);
    try {
      await link.connect(host);
    } catch {
      if (this.connections.get(id) === link) {
        this.connections.delete(id);
        this.closeClient(id);
        link.disconnect();
        this.clearHostPairingRequests(id);
        this.showHost(host, 'unreachable');
      }
    }
  }

  // Numeric comparison pairs the computer. Only a separate, live Add approves sign-in.
  private askDaemonAdd(name: string, account: string, reason: string): Promise<boolean> {
    const decisionId = ++this.daemonDecisionId;
    return new Promise<boolean>((resolve: (approved: boolean) => void): void => {
      const timeout = setTimeout((): void => this.answerDaemonAdd(decisionId, false), 60000);
      this.daemonDecision = (approved: boolean): void => {
        clearTimeout(timeout);
        resolve(approved);
      };
      this.pairing = {
        active: true, kind: 'link', step: 'daemonAdd', verificationCode: '', errorMessage: '',
        computerName: name, accountLabel: account, failure: reason, decisionId,
      };
    });
  }

  answerDaemonAdd(decisionId: number, approved: boolean): void {
    if (approved && this.isAppLocked()) return;
    if (decisionId !== this.daemonDecisionId || this.daemonDecision === null) return;
    const decide = this.daemonDecision;
    this.daemonDecision = null;
    this.pairing = { active: true, kind: 'link', step: 'adding', verificationCode: '', errorMessage: '', failure: '' };
    decide(approved);
  }

  private async offerDaemonAdd(link: LiveHost, host: PairedHost, known: boolean): Promise<string> {
    const account = accountSession.state.reading?.account;
    const info = link.pairingDaemon;
    if (!account || !account.id || !account.email || !info) return '';
    const owner = account.id;
    const label = account.email;
    const generation = accountSession.sessionGeneration;
    const id = host.id;
    const key = host.hostKey;
    let started = Date.now();
    const current = (): boolean => {
      const elapsed = Date.now() - started;
      return elapsed >= 0 && elapsed < 60000 && this.foreground && !this.isAppLocked() && this.pendingPair === link &&
        this.pairing.active && link.pairingDaemon === info && this.savedHosts.get(id) === host && !this.connections.has(id) &&
        host.id === id && host.hostKey === key && key === id && !host.account &&
        host.relayPreference !== 'own' && !host.lastRelayOwn && !this.resolveHostRelayIsOwn(host, host.lastRelay) &&
        accountSession.sessionGeneration === generation && accountSession.state.status === 'signedIn' &&
        accountSession.state.reading?.account.id === owner && accountSession.state.reading?.account.email === label;
    };
    const signedOut = async (): Promise<boolean> => {
      if (!current()) return false;
      try {
        return await link.pairingSignedOut() && current();
      } catch {
        return false;
      }
    };
    if (!current()) return '';
    this.pairing = { active: true, kind: 'link', step: 'adding', verificationCode: '', errorMessage: '', failure: '' };
    if (!(await signedOut()) || !current()) return '';
    const confirm = async (reason: string): Promise<boolean> => {
      if (!current()) return false;
      started = Date.now();
      const accepted = await this.askDaemonAdd(host.name, label, reason);
      if (!accepted || !current()) return false;
      started = Date.now();
      return true;
    };
    if (!(await confirm(''))) return '';
    let delivered = false;
    try {
      await daemonRequests.run(owner, key, async (requestId: string): Promise<void> => {
        if (!(await signedOut()) || !current()) throw new AccountError('cancelled');
        const grant = await accountSession.grantDaemon(info, known ? 'existing' : 'new', requestId, current, signedOut);
        delivered = true;
        // A missing reply may mean the computer has already stored and refreshed the grant.
        if (grant.account.id !== owner || !(await signedOut()) || !current() ||
          !(await link.attachPairedDaemon(grant))) throw new AccountError('unconfirmed');
      }, confirm);
      void this.refreshDevices();
      return '';
    } catch (error) {
      if (delivered) return 'unconfirmed';
      return error instanceof AccountError ? error.code : 'service';
    }
  }

  private pairingTarget(payload: PairingPayload, hex: string): PairingPreview {
    const addresses = payload.addresses.map(address => {
      const host = address.host.includes(':') ? '[' + address.host + ']' : address.host;
      return host + ':' + String(address.port);
    });
    const ownRelays: string[] = [];
    let official = false;
    const relay = payload.relay;
    if (relay) {
      const origins = relay.urls.slice();
      if (relay.groups !== undefined ? relay.groups.length > 0 : !isOwnRelay(relay, RELAY_URL)) {
        origins.push(RELAY_URL);
      }
      if (relay.own) origins.push(relay.own.url);
      for (const own of relay.owns ?? []) origins.push(own.url);
      for (const origin of origins) {
        if (relayRegions.isOfficialOrigin(origin)) {
          official = true;
        } else {
          const host = parseHttpOrigin(origin)?.host;
          if (host && !ownRelays.includes(host)) ownRelays.push(host);
        }
      }
    }
    // Match the desktop's four groups of four hex digits, even for computers sharing a relay.
    const fingerprint = [hex.slice(0, 4), hex.slice(4, 8), hex.slice(8, 12), hex.slice(12, 16)].join(' ');
    return { id: ++this.pairingReviewId, code: '', addresses, official, ownRelays, fingerprint,
      canConfirm: addresses.length > 0 || official || ownRelays.length > 0 };
  }

  private reviewPairing(preview: PairingPreview): Promise<boolean> {
    return new Promise<boolean>((resolve: (approved: boolean) => void): void => {
      this.pairingDecision = resolve;
      this.pairing = { active: true, kind: 'link', step: 'review', preview,
        verificationCode: '', errorMessage: '', failure: '' };
    });
  }

  answerPairingReview(id: number, approved: boolean): void {
    const preview = this.pairing.preview;
    const decide = this.pairingDecision;
    if (this.pairing.step !== 'review' || !preview || preview.id !== id || !decide) return;
    if (!approved || !preview.canConfirm) {
      this.closePairingSheet();
      return;
    }
    this.pairingDecision = null;
    decide(true);
  }

  async submitPairingLink(rawLink: string): Promise<boolean> {
    this.closePairingSheet();
    const generation = this.pairingGeneration;
    const session = accountSession.sessionGeneration;
    const account = accountSession.state.status === 'signedIn' ? accountSession.state.reading?.account.id : undefined;
    const scope = currentHostStorageScope();
    const current = (): boolean => this.pairingCurrent(generation, session, account) && currentHostStorageScope() === scope;
    const allowed = (requireForeground: boolean): boolean => {
      if (current() && (!requireForeground || this.foreground) && this.onAddComputerRefused?.() !== true) return true;
      if (this.pairingGeneration === generation) this.closePairingSheet();
      return false;
    };
    if (!allowed(false)) return false;
    const trimmed = pairingInputText(rawLink);
    let resolvedLink = trimmed;
    let parsed = parsePairingLink(trimmed);
    if (!parsed) {
      const shortCode = normalizeShortPairingCode(trimmed);
      if (shortCode === null) {
        this.pairing = { active: true, kind: 'link', step: 'error', verificationCode: '', errorMessage: 'invalid_link', failure: '' };
        return false;
      }
      // Permission to send a short code to the account service never authorizes a connection.
      const lookup: PairingPreview = { id: ++this.pairingReviewId, code: shortCode, addresses: [],
        official: false, ownRelays: [], fingerprint: '', canConfirm: true };
      if (!(await this.reviewPairing(lookup)) || !allowed(true)) return false;
      this.pairing = { active: true, kind: 'link', step: 'resolving', verificationCode: '', errorMessage: '', failure: '' };
      const redeemed = await redeemShortPairingCode(shortCode, accountTransport);
      if (!allowed(true)) return false;
      if (!redeemed.ok) {
        const errKey = redeemed.reason === 'not_found'
          ? 'code_not_found'
          : redeemed.reason === 'rate_limited'
            ? 'rate_limited'
            : redeemed.reason === 'invalid'
              ? 'invalid_link'
              : 'connection';
        this.pairing = { active: true, kind: 'link', step: 'error', verificationCode: '', errorMessage: errKey,
          expiredLookupId: errKey === 'code_not_found' ? lookup.id : undefined, failure: '' };
        return false;
      }
      resolvedLink = redeemed.link;
      parsed = parsePairingLink(resolvedLink);
      if (!parsed) {
        this.pairing = { active: true, kind: 'link', step: 'error', verificationCode: '', errorMessage: 'connection', failure: '' };
        return false;
      }
    }
    const id = encodeBase64Url(parsed.hostKey);
    this.pairing = { active: true, kind: 'link', step: 'preparing', verificationCode: '', errorMessage: '', failure: '' };
    const hex = await ownHostIdOf(id).catch(() => null);
    if (!allowed(false)) return false;
    if (hex === null) {
      this.pairing = { active: true, kind: 'link', step: 'error', verificationCode: '', errorMessage: 'connection', failure: '' };
      return false;
    }
    if (!(await this.reviewPairing(this.pairingTarget(parsed, hex))) || !allowed(true)) return false;
    const link = this.newLink(id);
    this.pendingPair = link;
    let needsReview = false;
    this.pairing = { active: true, kind: 'link', step: 'connecting', verificationCode: '', errorMessage: '', failure: '' };
    try {
      const host = await link.pair(resolvedLink, this.savedHosts.get(id),
        (): boolean => this.pendingPair === link && current(), (review: string, uncertain: boolean): void => {
          needsReview = uncertain;
          this.rememberReview(review);
        });
      if (this.pendingPair !== link || !current()) {
        if (this.pendingPair === link) this.closePairingSheet();
        return false;
      }
      if (host.id !== id || host.hostKey !== id) throw new Error('Wrong pairing target');
      const retired = this.discardHostDrafts(id);
      this.pairedAgainOrRemoved(host.id);
      this.subscriptionInbox?.paired(host.id);
      const previous = this.savedHosts.get(id);
      const wasKnown = previous !== undefined;
      const hostGeneration = this.hostGeneration;
      const wasOnboarding = this.showsOnboarding;
      const existing = this.connections.get(host.id);
      this.connections.delete(host.id);
      existing?.disconnect();
      this.closeClient(host.id);
      this.deviceListWatchersByHost.get(host.id)?.disconnected();
      this.savedHosts.set(host.id, host);
      this.showHost(host, 'connecting');
      this.finishPairingOnboarding();
      const failure = previous?.relayPreference === 'own' ? '' : await this.offerDaemonAdd(link, host, wasKnown);
      if (this.pendingPair === link) {
        this.pendingPair = null;
        link.disconnect();
      }
      await retired;
      if (hostGeneration !== this.hostGeneration || this.savedHosts.get(id) !== host) return true;
      await this.connectCommittedPair(id, host);
      if (this.pairingGeneration !== generation) return true;
      this.closePairingSheet();
      if (failure.length > 0) {
        this.pairing = { active: true, kind: 'link', step: 'paired', verificationCode: '', errorMessage: '', failure };
      } else if (!wasKnown && !wasOnboarding) {
        this.newlyPairedHostId = id;
      }
      return true;
    } catch {
      if (this.pendingPair === link) {
        this.pendingPair = null;
        void link.discardPairing();
        if (!current()) return false;
        this.pairing = { active: true, kind: 'link', step: 'error', verificationCode: '',
          errorMessage: 'connection', failure: needsReview ? 'unconfirmed' : '' };
      }
      return false;
    }
  }

  async confirmPairing(code?: string): Promise<void> {
    if (this.isAppLocked() || this.pairing.step !== 'verifying') return;
    if (this.pairing.kind === 'account') {
      const round = this.accountRound;
      if (!round) return;
      if (round.members.length === 1) return this.matchMember(round, round.members[0]);
      const group = round.group;
      if (!group || !round.code || code !== round.code || group.hosts.length !== round.members.length ||
        !round.members.every((item, index) => this.isCurrentMember(round, item) &&
          item.id === group.hosts[index] && item.transcript !== undefined)) return;
      const remaining = round.members.filter(item => item.phase === 'compare' && !item.confirmed);
      await Promise.all(remaining.map(item => this.matchMember(round, item)));
      return;
    }
    this.pendingPair?.confirmPairing(true);
    this.pairing = { active: true, kind: 'link', step: 'connecting', verificationCode: '', errorMessage: '', failure: '' };
  }

  async removeHost(hostId: string, samePairing?: () => boolean): Promise<void> {
    if (this.isAppLocked() || (samePairing && !samePairing())) return;
    const localOnly = this.demoOnly || this.demoHosts.has(hostId);
    if (!localOnly) {
      const scope = currentHostStorageScope();
      const choicesKey = this.notificationChoicesKey(hostId);
      const cache = this.deviceCache;
      const drafts = this.fileDrafts;
      try {
        if (!await this.forgetPairing(hostId, samePairing)) return;
      } catch {
        if (scope !== currentHostStorageScope() || (samePairing && !samePairing())) return;
        this.hostStorageError = true;
        return;
      }
      // The completed write belongs to the original server even if the visible list has changed.
      deleteAppearancePref(choicesKey);
      drafts?.forgetHost(hostId, scope);
      cache?.remove(hostId);
      if (scope !== currentHostStorageScope() || (samePairing && !samePairing())) return;
      if (scope === 'official') this.personalHosts = this.personalHosts.filter(host => host.id !== hostId);
    }
    this.clearMcpInstalls(hostId);
    if (this.hostFilesView?.hostId === hostId) this.hostFilesView = undefined;
    this.stopReadAhead(hostId);
    this.hostSummariesByHost.delete(hostId);
    this.deletedSessionsByHost.delete(hostId);
    this.usageFeed?.forget(hostId);
    this.usageLimitsFeed?.forget(hostId);
    this.publishedArtifacts.delete(hostId);
    this.artifactRequests.delete(hostId);
    this.artifactLoading = this.artifactLoading.filter(id => id !== hostId);
    this.artifactFailures = this.artifactFailures.filter(id => id !== hostId);
    this.artifacts = this.artifacts.filter(a => a.hostId !== hostId);
    this.deletedArtifacts = this.deletedArtifacts.filter(a => a.hostId !== hostId);
    this.artifactHostsRead.delete(hostId);
    this.shareArtifactTitles();
    this.sessionViewers = recordDropPrefix(this.sessionViewers, hostId + '/');
    this.appIssues = recordDropKey(this.appIssues, hostId);
    this.dropSessionBlobs(hostId + '/');
    this.mutedSessionsByHost = recordDropKey(this.mutedSessionsByHost, hostId);
    this.attentionEventHosts.delete(hostId);
    this.gitStatusByKey = recordDropPrefix(this.gitStatusByKey, hostId + '\n');
    this.sessionTerminalsByHost = recordDropKey(this.sessionTerminalsByHost, hostId);
    this.sessionDevicesByHost = recordDropKey(this.sessionDevicesByHost, hostId);
    this.remoteAccessStatusByHost = recordDropKey(this.remoteAccessStatusByHost, hostId);
    this.remoteStatusRawByHost.delete(hostId);
    this.routinesFallbackErrorByHost.delete(hostId);
    this.workflowsFallbackErrorByHost.delete(hostId);
    this.hostUpdateFallbackErrorByHost.delete(hostId);
    this.remoteAccessSettingsByHost = recordDropKey(this.remoteAccessSettingsByHost, hostId);
    this.cloudEnabledByHost = recordDropKey(this.cloudEnabledByHost, hostId);
    this.promptSuggestionsByHost = recordDropKey(this.promptSuggestionsByHost, hostId);
    this.starStateByHost = recordDropKey(this.starStateByHost, hostId);
    this.browserTabsBySession = recordDropPrefix(this.browserTabsBySession, hostId + '/');
    this.pluginRefsByHost = recordDropKey(this.pluginRefsByHost, hostId);
    this.pluginRefRequests.delete(hostId);
    this.pluginLinksUnsupported.delete(hostId);
    this.browserTabReads.forEach((_: LiveSessionRequest, id: string): void => {
      if (id.startsWith(hostId + '/')) this.browserTabReads.delete(id);
    });
    this.browserTabsUnsupportedHosts.delete(hostId);
    this.remoteAccessRevision++;
    this.hostDeviceIds.delete(hostId);
    this.workflowSuggestionsBySession = recordDropPrefix(this.workflowSuggestionsBySession, hostId + '/');
    this.routines = this.routines.filter((r: Routine): boolean => r.hostId !== hostId);
    this.routinesLoadedByHost = recordDropKey(this.routinesLoadedByHost, hostId);
    this.routinesUnsupportedByHost = recordDropKey(this.routinesUnsupportedByHost, hostId);
    this.routinesErrorByHost = recordDropKey(this.routinesErrorByHost, hostId);
    this.routineRunsByKey = recordDropPrefix(this.routineRunsByKey, hostId + '/');
    this.workflows = this.workflows.filter((w: WorkflowEntry): boolean => w.hostId !== hostId);
    this.unreadableWorkflows = this.unreadableWorkflows.filter((w: UnreadableWorkflow): boolean => w.hostId !== hostId);
    this.workflowsLoadedByHost = recordDropKey(this.workflowsLoadedByHost, hostId);
    this.workflowsErrorByHost = recordDropKey(this.workflowsErrorByHost, hostId);
    this.allAgentsByHost = recordDropKey(this.allAgentsByHost, hostId);
    this.sessionOutputsByKey = recordDropPrefix(this.sessionOutputsByKey, hostId + '/');
    this.agentInboxState = removeAgentInboxHost(this.agentInboxState, hostId);
    this.agentInboxUnsupportedHosts.delete(hostId);
    this.agentInboxRevision++;
    this.listRequests.delete(hostId);
    this.sessionArchives.forEach((archive: PendingSessionArchive): void => {
      if (archive.hostId === hostId) this.finishSessionArchive(archive);
    });
    for (const list of ['projects', 'tasks', 'routines', 'bots']) {
      const key = hostId + '/' + list;
      this.homeListRequests.delete(key);
      if (this.homeListReads[key]) this.homeListReads = recordDropKey(this.homeListReads, key);
    }
    for (const list of ['tasks', 'routines', 'bots']) this.listsRead.delete(`${hostId}/${list}`);
    this.sessionListReads = recordDropKey(this.sessionListReads, hostId);
    this.clearLegacyBotAvatarHost(hostId);
    this.botAvatars = recordDropPrefix(this.botAvatars, hostId + '/');
    this.botAvatarImages?.evictHost(hostId);
    this.failedListHosts = this.failedListHosts.filter(id => id !== hostId);
    this.savedHosts.delete(hostId);
    this.forgetRequestScope(hostId);
    this.clockAsked.delete(hostId);
    this.subagentReads?.clearHost(hostId);
    this.clockOffsetByHost = recordDropKey(this.clockOffsetByHost, hostId);
    if (!this.demoOnly && !this.demoHosts.has(hostId)) {
      relayRegions.setHostRoutePreference(hostId, 'auto');
    }
    const link = this.connections.get(hostId);
    this.connections.delete(hostId);
    this.closeClient(hostId);
    link?.disconnect();
    this.clearHostPairingRequests(hostId);
    const retained: Record<string, SessionThread> = {};
    for (const id of Object.keys(this.threads)) {
      if (!id.startsWith(hostId + '/')) { retained[id] = this.threads[id]; }
    }
    this.threads = retained;
    if (this.activeSessionId?.startsWith(hostId + '/')) { this.closeSession(); }
    this.hosts = this.hosts.filter((h) => h.id !== hostId);
    const nextHostOrder = removeFromSequence(hostId, this.hostOrder);
    if (nextHostOrder.length !== this.hostOrder.length) {
      this.hostOrder = nextHostOrder;
      if (!this.demoOnly) writeStoredStringListPref(HOME_DISPLAY_STORAGE_KEYS.hostOrder, nextHostOrder);
    }
    const nextFlatOrder = removePrefixFromSequence(`${hostId}/`, this.homeFlatProjectOrder);
    if (nextFlatOrder.length !== this.homeFlatProjectOrder.length) {
      this.homeFlatProjectOrder = nextFlatOrder;
      if (!this.demoOnly) writeStoredStringListPref(HOME_DISPLAY_STORAGE_KEYS.flatProjectOrder, nextFlatOrder);
    }
    const foldKey = homeHostFoldKey(hostId);
    if (IOS_PARITY_UI && !localOnly) forgetHomeModes(this.workflowOwner(), hostId);
    const projectFoldPrefix = `project:${hostId}/`;
    let foldChanged = false;
    let nextFolds = this.homeFolds;
    if (nextFolds[foldKey] !== undefined) {
      nextFolds = recordDropKey(nextFolds, foldKey);
      foldChanged = true;
    }
    const beforeProjKeys = Object.keys(nextFolds).length;
    nextFolds = recordDropPrefix(nextFolds, projectFoldPrefix);
    if (Object.keys(nextFolds).length !== beforeProjKeys) {
      foldChanged = true;
    }
    if (foldChanged) {
      this.homeFoldOrder = this.homeFoldOrder.filter(
        (k: string): boolean => k !== foldKey && !k.startsWith(projectFoldPrefix),
      );
      this.homeFolds = nextFolds;
      if (!this.demoOnly) writeHomeFolds(this.homeFoldOrder, this.homeFolds);
    }
    this.sessions = this.sessions.filter((s) => s.hostId !== hostId);
    this.subSessions = this.subSessions.filter((s: SessionSummary): boolean => s.hostId !== hostId);
    this.archivedSessions = this.archivedSessions.filter((s: SessionSummary): boolean => s.hostId !== hostId);
    this.hostProjectsByHost = recordDropKey(this.hostProjectsByHost, hostId);
    this.noProjectByHost = recordDropKey(this.noProjectByHost, hostId);
    this.projectsLoadedHosts = recordDropKey(this.projectsLoadedHosts, hostId);
    this.hostOfflineSince = recordDropKey(this.hostOfflineSince, hostId);
    this.setHostSlow(hostId, false);
    this.extensionUndos = recordDropPrefix(this.extensionUndos, hostId + '/');
    this.dismissedExtensionChangesBySession = recordDropPrefix(this.dismissedExtensionChangesBySession, hostId + '/');
    this.tasks = this.tasks.filter((t: TaskSummary): boolean => t.hostId !== hostId);
    this.replaceRoutineSessions(hostId, []);
    this.taskSessions = this.taskSessions.filter((s: SessionSummary): boolean => s.hostId !== hostId);
    const retainedViews: Record<string, TaskViewSummary> = {};
    const viewKeys = Object.keys(this.taskViews);
    for (let i = 0; i < viewKeys.length; i++) {
      if (!viewKeys[i].startsWith(hostId + '/')) {
        retainedViews[viewKeys[i]] = this.taskViews[viewKeys[i]];
      }
    }
    this.taskViews = retainedViews;
    this.bots = this.bots.filter((b: BotView): boolean => b.hostId !== hostId);
    this.botChatsOrder.keepOnly(this.bots);
    this.botRequests = this.botRequests.filter((r: BotRequest): boolean => r.hostId !== hostId);
    this.botChannels = this.botChannels.filter((c: BotChannelView): boolean => c.hostId !== hostId);
    this.botAvatarCache.forgetHost(hostId);
    this.botSessions = this.botSessions.filter((s: SessionSummary): boolean => s.hostId !== hostId);
    this.botTargetsByHost = recordDropKey(this.botTargetsByHost, hostId);
    this.personalBotIdByHost = recordDropKey(this.personalBotIdByHost, hostId);
    this.personalRoutingModeByHost = recordDropKey(this.personalRoutingModeByHost, hostId);
    this.personalAgentSupportedByHost = recordDropKey(this.personalAgentSupportedByHost, hostId);
    this.botOrderByHost = recordDropKey(this.botOrderByHost, hostId);
    this.botOrderSends.delete(hostId);
    this.setBotOrderUnsent(hostId, false);
    this.botShareQueue().removeHost(hostId);
    this.botListsRead.delete(hostId);
    this.sshServersByHost = recordDropKey(this.sshServersByHost, hostId);
    this.sshVaultReads.delete(hostId);
    this.sshLeasesByHost = recordDropKey(this.sshLeasesByHost, hostId);
    this.sshLeasesLoadedHosts.delete(hostId);
    this.sshLeasesInFlight.delete(hostId);
    this.botMemoryProposalsByKey = recordDropPrefix(this.botMemoryProposalsByKey, hostId + '/');
    this.botScreensByHost.delete(hostId);
    this.deviceListWatchersByHost.delete(hostId);
    this.gitHubWatches.delete(hostId);
    this.hostDetailsByHost = recordDropKey(this.hostDetailsByHost, hostId);
    this.hostSettingsByHost = recordDropKey(this.hostSettingsByHost, hostId);
    this.hostForwardsByHost = recordDropKey(this.hostForwardsByHost, hostId);
    this.hostInboxByHost = recordDropKey(this.hostInboxByHost, hostId);
    this.hostDiagnosticsByHost = recordDropKey(this.hostDiagnosticsByHost, hostId);
    this.hostComputerUseByHost = recordDropKey(this.hostComputerUseByHost, hostId);
    this.hostUpdateTrackersByHost = recordDropKey(this.hostUpdateTrackersByHost, hostId);
    this.hostUpdateSupportedByHost = recordDropKey(this.hostUpdateSupportedByHost, hostId);
    this.hostUpdateErrorByHost = recordDropKey(this.hostUpdateErrorByHost, hostId);
    this.fleetInBatchHosts.delete(hostId);
    this.hostUpdateCalls.delete(hostId);
    this.fleetSkippedHosts = recordDropKey(this.fleetSkippedHosts, hostId);
    this.hostLoadByHost = recordDropKey(this.hostLoadByHost, hostId);
    this.hostSharingByHost = recordDropKey(this.hostSharingByHost, hostId);
    this.hostPluginsByHost = recordDropKey(this.hostPluginsByHost, hostId);
    this.marketInstalledByHost.delete(hostId);
    this.hostNotificationsByHost = recordDropKey(this.hostNotificationsByHost, hostId);
    this.pendingHostSwitches = recordDropPrefix(this.pendingHostSwitches, hostId + '/');
    this.hostRichAgentsByHost = recordDropKey(this.hostRichAgentsByHost, hostId);
    this.agentLogins.delete(hostId);
    this.hostAgentsByHost = recordDropKey(this.hostAgentsByHost, hostId);
    this.removalRevision = recordDropKey(this.removalRevision, hostId);
    this.hostEnvironmentByHost = recordDropKey(this.hostEnvironmentByHost, hostId);
    this.stopHostLoadTimerOnly(hostId);
    this.hostLoadWatchCounts.delete(hostId);
    this.importCopiesByHost.delete(hostId);
    this.syncSelection();
    this.onSessionCardChange?.();
    if (this.selectedHostId === hostId) {
      this.selectedHostId = null;
      if (!this.demoOnly) writeAppearancePref(APPEARANCE_KEY_HOST_FILTER, '');
    }
    void this.refreshDevices();
  }

  // ==================================================================  // HM-6 Wire Protocol (image-refs / tool-digests) & Host Admin Suite Methods
  // ==================================================================
  private dropSessionBlobs(prefix: string): void {
    this.sessionBlobCache.syncExternal(this.sessionBlobsByKey);
    this.sessionBlobInFlight.forEach((_: Promise<string>, key: string): void => {
      if (key.startsWith(prefix)) this.sessionBlobInFlight.delete(key);
    });
    const result = this.sessionBlobCache.dropPrefix(prefix);
    if (result.changed) {
      this.sessionBlobsByKey = result.snapshot;
      this.sessionBlobsRevision++;
    }
  }

  sessionBlobUrl(fullSessionId: string, hash: string): string | undefined {
    const key = `${fullSessionId}:${hash}`;
    const url = this.sessionBlobsByKey[key];
    if (url !== undefined) {
      this.sessionBlobCache.syncExternal(this.sessionBlobsByKey);
      this.sessionBlobCache.touch(key);
    }
    return url;
  }

  /** One read at a time for each picture, whoever asks for it meanwhile. */
  fetchSessionBlobUrl(fullSessionId: string, hash: string): Promise<string> {
    if (hash.length === 0) return Promise.resolve('');
    const key = `${fullSessionId}:${hash}`;
    const existing = this.sessionBlobsByKey[key];
    if (existing !== undefined && existing.length > 0) {
      this.sessionBlobCache.syncExternal(this.sessionBlobsByKey);
      this.sessionBlobCache.touch(key);
      return Promise.resolve(existing);
    }
    const underWay = this.sessionBlobInFlight.get(key);
    if (underWay !== undefined) return underWay;
    let reading: Promise<string> | undefined = undefined;
    reading = this.readSessionBlob(fullSessionId, hash).then((url: string): string => {
      if (url.length > 0 && reading !== undefined && this.sessionBlobInFlight.get(key) === reading) {
        this.sessionBlobCache.syncExternal(this.sessionBlobsByKey);
        const protectedPrefix = this.activeSessionId !== null && this.activeSessionId.length > 0
          ? `${this.activeSessionId}:` : undefined;
        this.sessionBlobsByKey = this.sessionBlobCache.set(key, url, protectedPrefix);
        this.sessionBlobsRevision++;
      }
      return url;
    }).catch((): string => '').finally((): void => {
      if (reading !== undefined && this.sessionBlobInFlight.get(key) === reading) {
        this.sessionBlobInFlight.delete(key);
      }
    });
    this.sessionBlobInFlight.set(key, reading);
    return reading;
  }

  /** The picture as this device kept it, asked of the computer only when it is not here. */
  private async readSessionBlob(fullSessionId: string, hash: string): Promise<string> {
    const slash = fullSessionId.indexOf('/');
    const kept = await this.deviceCache?.pictures?.of(fullSessionId.substring(0, slash))
      .picture(hash, fullSessionId.substring(slash + 1));
    if (kept !== undefined) return kept;
    const target = this.target(fullSessionId);
    if (target === undefined) return '';
    const res = await target.client.call(target.client.wire.getSessionBlob(target.id, hash));
    return res.sessionBlob?.dataUrl ?? '';
  }

  ensureSessionBlob(fullSessionId: string, hash: string): void {
    void this.fetchSessionBlobUrl(fullSessionId, hash);
  }

  async hydrateToolEntry(fullSessionId: string, entryId: string): Promise<boolean> {
    if (entryId.length === 0) return false;
    const key = `${fullSessionId}:${entryId}`;
    if (this.hydratingEntries.has(key)) return false;
    const target = this.target(fullSessionId);
    if (target === undefined) return false;
    this.hydratingEntries.add(key);
    try {
      await target.client.call(target.client.wire.getSessionEntry(target.id, entryId));
      return true;
    } catch {
      return false;
    } finally {
      this.hydratingEntries.delete(key);
    }
  }

  requireHostClient(hostId: string): HostSessions {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) {
      throw new Error('offline');
    }
    return client;
  }

  async probeHostFiles(hostId: string): Promise<boolean> {
    try {
      const client = this.requireHostClient(hostId);
      await client.call(client.wire.fsRoots());
      return true;
    } catch (error) {
      return !this.isMethodUnavailable(error as Error);
    }
  }

  isHostLoadSupported(hostId: string): boolean {
    return this.demoHosts.has(hostId) || this.connections.get(hostId)?.loadSupported === true;
  }

  isHostQueueReorderSupported(hostId: string): boolean {
    if (hostId.length === 0) return false;
    return this.demoHosts.has(hostId) || this.connections.get(hostId)?.queueReorderSupported === true;
  }

  /**
   * Debug-only helper that mounts in-memory fixture hosts through the real HostSessions wire pipeline.
   * Never invoked unless BuildProfile.DEBUG && want.parameters['kettu_demo'] === true.
   */
  loadDemoHosts(): void {
    const seeds = createDemoPairedHosts();
    this.onboardingFinished = true;
    this.hostStorageError = false;
    for (let i = 0; i < seeds.length; i++) {
      const seed = seeds[i];
      const host: PairedHost = {
        id: seed.id,
        hostKey: seed.hostKey,
        name: seed.name,
        platform: seed.platform,
        version: seed.version,
        route: seed.route,
        addresses: seed.addresses,
        relay: seed.relay,
      };
      if (this.demoHosts.has(host.id) && this.clients.has(host.id)) {
        continue;
      }
      const responder = new DemoHostResponder(host.id);
      this.demoHosts.add(host.id);
      this.demoResponders.set(host.id, responder);
      this.savedHosts.set(host.id, host);
      const client = new HostSessions(
        host.id,
        host.name,
        async (raw: string, _upload?: Uint8Array): Promise<void> => {
          const reply = responder.handle(raw);
          const pushes = responder.drainPushEvents();
          if (reply !== null || pushes.length > 0) {
            setTimeout((): void => {
              const activeClient = this.clients.get(host.id);
              if (activeClient !== client) return;
              if (reply !== null) {
                try {
                  const parsed = JSON.parse(reply) as Record<string, Object>;
                  if (!this.receiveUsage(host.id, parsed)) activeClient.receive(parsed, IOS_PARITY_UI);
                } catch {
                  // Ignore malformed demo payload.
                }
              }
              for (let j = 0; j < pushes.length; j++) {
                try {
                  const eventParsed = JSON.parse(pushes[j]) as Record<string, Object>;
                  if (IOS_PARITY_UI && this.publishUsageEvent(host.id, eventParsed)) continue;
                  activeClient.receive(eventParsed, IOS_PARITY_UI);
                } catch {
                  // Ignore malformed demo push payload.
                }
              }
            }, 0);
          }
        },
        (update: LiveSessionUpdate): void => {
          if (this.clients.get(host.id) === client) this.receiveUpdate(host.id, update);
        },
        undefined,
        (slow: boolean): void => this.setHostSlow(host.id, slow),
      );
      this.installApprovalCheck(host.id, client);
      this.clients.set(host.id, client);
      this.connected(host, false, 'demo-harmony-phone');
    }
  }

  /**
   * Debug-only helper mounting the neutral, personal-data-free three-host fixture strictly in memory
   * (online modern host with sidebarPins, online older host without sidebarPins, offline cached host).
   * Runs on a detached in-memory AppStore (`demoOnly = true`, `deviceCache = null`);
   * never touches real paired hosts, preferences, or device cache on disk.
   */
  loadGlobalPinDemoHosts(): void {
    this.demoOnly = true;
    this.deviceCache = null;
    this.resetForDemoOnboarding();
    this.hostProjectsByHost = {};
    this.noProjectByHost = {};
    this.hostOfflineSince = {};
    this.tasks = [];
    this.taskViews = {};
    this.subSessions = [];
    this.botRequests = [];
    this.botPendingAsks = {};
    this.pendingAsksBySession = {};
    this.botChannels = [];
    this.botSessions = [];
    this.localBotPinnedKeys = [];
    this.threads = {};
    const seeds = createGlobalPinDemoHosts();
    this.onboardingFinished = true;
    this.hostStorageError = false;
    const now = Date.now();
    for (let i = 0; i < seeds.length; i++) {
      const seed = seeds[i];
      const host: PairedHost = {
        id: seed.id,
        hostKey: seed.hostKey,
        name: seed.name,
        platform: seed.platform,
        version: seed.version,
        route: seed.route,
        addresses: seed.addresses,
        relay: seed.relay,
      };
      this.demoHosts.add(host.id);
      this.savedHosts.set(host.id, host);

      if (host.id === PIN_DEMO_BUILD_ID) {
        const offlineSummary: HostSummary = {
          id: host.id,
          name: host.name,
          platform: 'linux',
          version: host.version,
          connection: 'offline',
          signal: 'offline',
          latencyMs: null,
          addresses: [],
          activeSessions: 0,
          needsYouCount: 0,
          pairedAt: now - 864000000,
        };
        this.hosts = this.hosts.concat([offlineSummary]);
        const nextOffline: Record<string, number> = {};
        const offKeys = Object.keys(this.hostOfflineSince);
        for (let k = 0; k < offKeys.length; k++) nextOffline[offKeys[k]] = this.hostOfflineSince[offKeys[k]];
        nextOffline[host.id] = now - 86400000;
        this.hostOfflineSince = nextOffline;

        const nextNp: Record<string, NoProject> = {};
        const npKeys = Object.keys(this.noProjectByHost);
        for (let k = 0; k < npKeys.length; k++) nextNp[npKeys[k]] = this.noProjectByHost[npKeys[k]];
        nextNp[host.id] = { sidebarPins: true };
        this.noProjectByHost = nextNp;

        const nextProjs: Record<string, Project[]> = {};
        const pKeys = Object.keys(this.hostProjectsByHost);
        for (let k = 0; k < pKeys.length; k++) nextProjs[pKeys[k]] = this.hostProjectsByHost[pKeys[k]];
        nextProjs[host.id] = [{
          name: 'ci-images',
          path: '/srv/demo/ci-images',
          folders: ['/srv/demo/ci-images'],
          isRepository: true,
          missing: false,
          movable: true,
          lastOpenedAt: now - 172800000,
          icon: { kind: 'icon', value: 'terminal', color: 'slate' },
        }];
        this.hostProjectsByHost = nextProjs;

        const offlineSession: SessionSummary = {
          id: `${host.id}/sess-slim-image`,
          hostId: host.id,
          hostName: host.name,
          agentId: 'codex',
          agentName: 'Codex',
          model: 'gpt-5.3-codex',
          effort: 'medium',
          permissionMode: 'default',
          title: 'Trim build container image',
          projectPath: '/srv/demo/ci-images',
          projectName: 'ci-images',
          phase: 'idle',
          pendingRequestCount: 0,
          contextPercent: 0,
          unread: false,
          pinned: false,
          updatedAt: now - 172800000,
          createdAt: now - 259200000,
        };
        this.sessions = this.sessions.concat([offlineSession]);

        const offlineBot: BotView = {
          id: 'bot-logs',
          hostId: host.id,
          name: 'Log Watch',
          handle: 'log-watch',
          description: 'Aggregates build logs overnight',
          avatar: { kind: 'preset', preset: 'penguin', palette: 'slate' },
          agentId: 'claude-code',
          targets: [],
          status: 'idle',
          paused: false,
          activeCount: 0,
          needsYouCount: 0,
          pendingHostCount: 0,
          todayCount: 1,
          memoryCount: 0,
          unread: false,
          createdAt: now - 864000000,
          updatedAt: now - 86400000,
          lastActivityAt: now - 86400000,
          roleMarkdown: '',
          scope: { level: 'read', web: false },
          limits: { maxConcurrent: 4, maxDaily: 40, timeLimitMinutes: 20, maxUnattendedRounds: 6 },
          chats: [],
          authorizedHosts: [],
          webhooks: [],
        };
        this.bots = this.bots.concat([offlineBot]);

        const nextBotPins: Record<string, Record<string, BotPinEntry>> = {};
        const bpKeys = Object.keys(this.botPinsByHost);
        for (let k = 0; k < bpKeys.length; k++) nextBotPins[bpKeys[k]] = this.botPinsByHost[bpKeys[k]];
        nextBotPins[host.id] = {
          'bot-logs': { pinnedAt: now - 290000, pinScope: 'sidebar' },
        };
        this.botPinsByHost = nextBotPins;
        continue;
      }

      const responder = new GlobalPinDemoResponder(host.id);
      this.demoResponders.set(host.id, responder);
      const client = new HostSessions(
        host.id,
        host.name,
        async (raw: string, _upload?: Uint8Array): Promise<void> => {
          const reply = responder.handle(raw);
          if (reply !== null) {
            setTimeout((): void => {
              const activeClient = this.clients.get(host.id);
              if (activeClient !== client) return;
              try {
                const parsed = JSON.parse(reply) as Record<string, Object>;
                activeClient.receive(parsed);
              } catch {
                // Ignore malformed demo payload.
              }
            }, 0);
          }
        },
        (update: LiveSessionUpdate): void => this.receiveUpdate(host.id, update),
      );
      client.isAppLocked = (): boolean => this.isAppLocked();
      this.clients.set(host.id, client);
      this.connected(host, false, 'demo-harmony-phone');
    }
  }

  /** Debug-only reset to inspect onboarding flows on an emulator even after demo hosts loaded. */
  resetForDemoOnboarding(): void {
    for (const id of Array.from(this.demoHosts)) {
      this.closeClient(id);
      this.savedHosts.delete(id);
      this.demoResponders.delete(id);
      this.deviceListWatchersByHost.delete(id);
      this.gitHubWatches.delete(id);
    }
    this.demoHosts.clear();
    this.hosts = [];
    this.sessions = [];
    this.routineSessions = new Map();
    this.bots = [];
    this.botChatsOrder.keepOnly(this.bots);
    this.botPinsByHost = {};
    this.artifacts = [];
    this.routines = [];
    this.agentInboxState = createEmptyAgentInboxState();
    this.agentInboxUnsupportedHosts.clear();
    this.agentInboxRevision++;
    this.overviewDeferredAt = {};
    this.forgetRequestScope();
    this.onboardingFinished = false;
    this.onboardingStep = 'welcome';
    this.onSessionCardChange?.();
  }

  hostDetails(hostId: string): HostDetails | undefined {
    return this.hostDetailsByHost[hostId];
  }

  hostSettings(hostId: string): HostSettings | undefined {
    return this.hostSettingsByHost[hostId];
  }

  hostForwardsStatus(hostId: string): UserForwardsStatus | undefined {
    return this.hostForwardsByHost[hostId];
  }

  hostInboxStatus(hostId: string): HostInboxStatus | undefined {
    return this.hostInboxByHost[hostId];
  }

  hostDiagnostics(hostId: string): HostDiagnosticsStatus | undefined {
    return this.hostDiagnosticsByHost[hostId];
  }

  hostComputerUse(hostId: string): ComputerUseStatus | undefined {
    return this.hostComputerUseByHost[hostId];
  }

  hostLoadState(hostId: string): LiveLoadState | undefined {
    return this.hostLoadByHost[hostId];
  }

  hostRichAgents(hostId: string): RichAgentStatus[] {
    return this.hostRichAgentsByHost[hostId] ?? [];
  }

  hostRichAgent(hostId: string, agentId: string): RichAgentStatus | undefined {
    const list = this.hostRichAgentsByHost[hostId] ?? [];
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === agentId) return list[i];
    }
    return undefined;
  }

  offersCodexDeviceSignInFor(hostId: string, agent: RichAgentStatus | undefined): boolean {
    if (agent === undefined) return false;
    return offersCodexDeviceSignIn(agent, this.isOfficialDisabled(hostId, agent.id));
  }

  createCodexDeviceSignInTransport(hostId: string): CodexDeviceSignInTransport {
    return {
      authenticate: async (agentId: string, methodId: string, signInId: string): Promise<void> => {
        await this.authenticateHostAgent(hostId, agentId, methodId, signInId);
      },
      cancelSignIn: async (agentId: string, signInId: string): Promise<void> => {
        await this.cancelHostAgentSignIn(hostId, agentId, signInId);
      },
      subscribeSignInLink: (listener: (event: AgentSignInLinkEvent) => void): (() => void) => {
        return this.subscribeAgentSignInLink(hostId, listener);
      },
    };
  }

  hostPlugins(hostId: string): InstalledYuyuPlugin[] {
    return this.hostPluginsByHost[hostId] ?? [];
  }

  async loadHostAdminCore(hostId: string): Promise<void> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) return;
    const current = this.hostUpdateReader(hostId, client);
    await Promise.all([
      client.call(client.wire.hostInfo()).catch((): void => {}),
      this.readHostSwitch(hostId, 'settings', client, client.wire.getHostSettings()).catch((): void => {}),
      client.call(client.wire.diagnosticsStatus()).catch((): void => {}),
      client.call(client.wire.updatesStatus(), undefined, current).then((): void => {
        if (current()) this.hostUpdateSupportedByHost = recordSet(this.hostUpdateSupportedByHost, hostId, true);
      }).catch((err: Error): void => {
        if (current() && err instanceof HostCallError && err.code === 'unknown_method') {
          this.hostUpdateSupportedByHost = recordSet(this.hostUpdateSupportedByHost, hostId, false);
        }
      }),
      this.refreshHostAgents(hostId).catch((): void => {}),
      this.refreshHostProjects(hostId).catch((): void => {}),
    ]);
  }

  /**
   * Renames a computer. A connected one takes the name itself, so a refusal throws and changes nothing.
   * One that is not connected keeps its own name, and only this device shows the new one.
   */
  async renameHost(hostId: string, name: string, current?: () => boolean): Promise<HostRename> {
    if (current && !current()) throw new Error('offline');
    if (!this.hostOnline(hostId)) {
      const saved = this.savedHosts.get(hostId);
      if (saved === undefined) throw new Error('offline');
      const pairing = this.hostPairingKey(hostId);
      const updated = this.copyOfHost(saved, saved.name, name === saved.name ? undefined : name);
      await LiveHost.updatePairedHost(updated);
      if (this.savedHosts.has(hostId) && this.hostPairingKey(hostId) === pairing) this.showRenamedHost(updated);
      return 'this_device';
    }
    const client = this.requireHostClient(hostId);
    const reply = await client.call(client.wire.updateHostSettings({ remote: { name } }), undefined, current,
      current ? 'noReplay' : undefined);
    if (current && !current()) return 'computer';
    const taken = reply.hostSettings?.remote.name ?? '';
    const saved = this.savedHosts.get(hostId);
    const shown = taken.length > 0 ? taken : name;
    if (saved !== undefined) {
      const updated = this.copyOfHost(saved, shown, undefined);
      this.showRenamedHost(updated);
      void LiveHost.updatePairedHost(updated).catch((): void => {});
    }
    const details = this.hostDetailsByHost[hostId];
    if (details !== undefined) {
      details.name = shown;
      this.hostDetailsByHost = recordSet(this.hostDetailsByHost, hostId, details);
      this.hostAdminRevision++;
    }
    return 'computer';
  }

  private copyOfHost(saved: PairedHost, name: string, localName: string | undefined): PairedHost {
    return {
      id: saved.id,
      hostKey: saved.hostKey,
      name,
      platform: saved.platform,
      version: saved.version,
      route: saved.route,
      addresses: saved.addresses,
      relay: saved.relay,
      account: saved.account,
      lastRelay: saved.lastRelay,
      lastRelayOwn: saved.lastRelayOwn,
      relayPreference: saved.relayPreference,
      localName,
    };
  }

  private showRenamedHost(host: PairedHost): void {
    this.savedHosts.set(host.id, host);
    const summary = this.hostById(host.id);
    if (summary !== undefined) this.showHost(host, this.signal(summary), summary.connectionReason);
  }

  // Bind a confirmation to the pairing, account and unlocked connection that asked for it.
  hostSwitchStatus(hostId: string, group: HostSwitchGroup, field?: string): string {
    void this.hostAdminRevision;
    const check = this.pendingHostSwitches[hostId + '/' + group];
    if (check === undefined || (field !== undefined && check.field !== field)) return '';
    const zh = this.effectiveAppLanguage() === 'zh-CN';
    if (!this.hostOnline(hostId)) return zh ? '结果待核实，重连后核对' : 'Will check after reconnecting';
    if ((check.reads ?? 0) > 0) return zh ? '正在与电脑核对…' : 'Checking with the computer…';
    return zh ? '结果待核实，点按核对' : 'Result pending. Tap to check';
  }

  // Keep only a description of the answer we need. Never retain a write to replay on reconnect.
  private async writeHostSwitch(
    hostId: string, group: HostSwitchGroup, check: PendingHostSwitch,
    send: () => Promise<LiveSessionUpdate>,
  ): Promise<void> {
    const key = hostId + '/' + group;
    if (this.pendingHostSwitches[key] !== undefined) return;
    const generation = this.hostGeneration;
    const account = this.accountConnectionEpoch;
    try {
      const answer = await send();
      if (check.readable(answer)) return;
    } catch (err) {
      if (err instanceof HostRequestNotStarted) throw err as Error;
      if (isUnsentHostRequest(err as Error)) {
        throw new Error(this.effectiveAppLanguage() === 'zh-CN' ?
          '设置未发出，请重试。' : 'Change not sent. Try again.');
      }
      if (err instanceof HostCallError) throw err as Error;
      // A lost or unreadable reply, including HostResponseError, cannot tell us whether it was saved.
    }
    // Account changes cancel notification calls even on a retained direct connection.
    if (group === 'notifications' && account !== this.accountConnectionEpoch) return;
    if (generation !== this.hostGeneration || this.hostById(hostId) === undefined) return;
    this.pendingHostSwitches = recordSet(this.pendingHostSwitches, key, check);
    // Memory writes only acknowledge the request. The page reads the overview to confirm both switches.
    if (this.hostOnline(hostId)) {
      if (group === 'settings') await this.refreshHostSettings(hostId);
      if (group === 'notifications') await this.refreshHostNotifications(hostId);
    }
  }

  private async readHostSwitch(
    hostId: string, group: HostSwitchGroup, client: HostSessions, request: LiveSessionRequest,
    current?: () => boolean,
  ): Promise<LiveSessionUpdate> {
    const key = hostId + '/' + group;
    const check = this.pendingHostSwitches[key];
    // A snapshot already in flight when the write failed cannot settle it.
    if (check === undefined) return client.call(request);
    const connection = this.hostConnectionGeneration(hostId);
    check.reads = (check.reads ?? 0) + 1;
    this.hostAdminRevision++;
    try {
      const answer = await client.call(request);
      if (check === this.pendingHostSwitches[key] && this.clients.get(hostId) === client &&
        connection === this.hostConnectionGeneration(hostId) && this.hostOnline(hostId) &&
        (current === undefined || current()) && check.readable(answer)) {
        this.pendingHostSwitches = recordDropKey(this.pendingHostSwitches, key);
      }
      return answer;
    } finally {
      check.reads = (check.reads ?? 1) - 1;
      this.hostAdminRevision++;
    }
  }

  overviewBatchGuard(hostId: string): () => boolean {
    if (!this.clients.has(hostId) || !this.hostOnline(hostId)) return (): boolean => false;
    return this.hostWriteGuard(hostId);
  }

  // HostLink also calls this right before the first frame, after any queued attachment.
  hostWriteGuard(hostId: string): () => boolean {
    const current = this.hostWriteOwner(hostId);
    const locks = securityLock.lockCount;
    return (): boolean => this.foreground && !this.isAppLocked() && securityLock.lockCount === locks && current();
  }

  private hostWriteOwner(hostId: string, sharing: boolean = false, recipientResume: boolean = false): () => boolean {
    const client = this.requireHostClient(hostId);
    const connection = this.hostConnectionGeneration(hostId);
    const scope = currentHostStorageScope();
    const session = accountSession.sessionGeneration;
    const owner = accountSession.state.reading?.account.id;
    const status = accountSession.state.status;
    const pairedOwner = this.savedHosts.get(hostId)?.account;
    return (): boolean => this.hostOnline(hostId) && this.clients.get(hostId) === client &&
      (recipientResume || this.hostConnectionGeneration(hostId) === connection) &&
      scope === currentHostStorageScope() && session === accountSession.sessionGeneration &&
      accountSession.state.status === status && accountSession.state.reading?.account.id === owner &&
      this.savedHosts.get(hostId)?.account === pairedOwner &&
      (!sharing || shareAccountOf(accountSession.state).known) &&
      (pairedOwner === undefined || (status === 'signedIn' && owner === pairedOwner) ||
        (status === 'signedOut' && this.hosts.some(host => host.id === hostId && host.connection === 'direct')));
  }

  async updateHostSettingsPatch(
    hostId: string, patch: HostSettingsPatch, active?: () => boolean,
  ): Promise<HostSettings | undefined> {
    const client = this.requireHostClient(hostId);
    const strict = patch.general?.strictPermissions;
    const passwords = patch.general?.agentPasswords;
    if (active === undefined && strict === undefined && passwords === undefined) {
      return (await client.call(client.wire.updateHostSettings(patch))).hostSettings;
    }

    if (this.pendingHostSwitches[hostId + '/settings'] !== undefined) return undefined;
    const original = this.hostSettingsByHost[hostId];
    const current = this.hostWriteGuard(hostId);
    const valid = (): boolean => current() && active !== undefined && active() &&
      original !== undefined && original === this.hostSettingsByHost[hostId];
    const changed = this.effectiveAppLanguage() === 'zh-CN' ?
      '当前电脑或设置已变更，请重新确认。' : 'The computer or its settings changed. Check again.';
    if (!valid()) throw new Error(changed);
    if (strict === false || passwords === true) {
      const text = yuyuSecurityText(this.effectiveAppLanguage());
      if (await securityLock.verifySensitiveAction(text.verificationRequired) !== 'success') {
        throw new Error(text.verificationRequired);
      }
    }
    if (!valid()) throw new Error(changed);
    const field = strict !== undefined ? 'strictPermissions' : passwords !== undefined ? 'agentPasswords' :
      patch.git?.backgroundFetch !== undefined ? 'backgroundFetch' : 'autoFixMaxFailures';
    const check: PendingHostSwitch = {
      field,
      readable: (answer: LiveSessionUpdate): boolean => {
        const settings = answer.hostSettings;
        if (field === 'strictPermissions') return settings?.general.strictPermissions !== undefined;
        if (field === 'agentPasswords') return settings?.general.agentPasswords !== undefined;
        if (field === 'backgroundFetch') return settings?.git.backgroundFetch !== undefined;
        return settings?.git.autoFixMaxFailures !== undefined;
      },
    };
    await this.writeHostSwitch(hostId, 'settings', check, (): Promise<LiveSessionUpdate> =>
      client.call(client.wire.updateHostSettings(patch), undefined, valid));
    if (this.pendingHostSwitches[hostId + '/settings'] !== undefined) return undefined;
    return this.hostSettingsByHost[hostId];
  }

  /** Empty goes back to the computer's own shell. */
  async setHostShellPath(hostId: string, shellPath: string): Promise<void> {
    if (shellPath.length === 0) {
      await this.updateHostSettingsPatch(hostId, { terminal: { shellPath: null } });
      return;
    }
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.setShellPath(shellPath));
    await client.call(client.wire.getHostSettings()).catch((): void => {});
  }

  async removeAllHostSessions(hostId: string): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.removeAllSessions());
    await this.loadHostList(hostId, client);
  }

  async fetchIdleRelease(hostId: string): Promise<IdleReleaseState | undefined> {
    const client = this.requireHostClient(hostId);
    const res = await client.call(client.wire.idleRelease());
    return res.idleRelease;
  }

  // Diagnostics & Reports (iOS PR #90)
  async refreshHostDiagnostics(hostId: string): Promise<HostDiagnosticsStatus | undefined> {
    const client = this.requireHostClient(hostId);
    const res = await client.call(client.wire.diagnosticsStatus());
    return res.diagnosticsStatus;
  }

  async startDiagnosticsRecording(hostId: string): Promise<HostDiagnosticsStatus | undefined> {
    const client = this.requireHostClient(hostId);
    const res = await client.call(client.wire.diagnosticsStartRecording());
    return res.diagnosticsStatus;
  }

  async stopDiagnosticsRecording(hostId: string, canSend?: () => boolean): Promise<DiagnosticsStopRecordingResult | undefined> {
    const client = this.requireHostClient(hostId);
    const res = await client.call(client.wire.diagnosticsStopRecording(), undefined, canSend, canSend ? 'noReplay' : undefined);
    return res.diagnosticsStopResult;
  }

  /** Deletes the detailed records the computer has kept. It refuses while it still keeps them. */
  async clearDiagnosticsVerbose(hostId: string): Promise<HostDiagnosticsStatus | undefined> {
    const client = this.requireHostClient(hostId);
    return (await client.call(client.wire.diagnosticsClearVerbose())).diagnosticsStatus;
  }

  async setDiagnosticsVerbose(hostId: string, verbose: boolean): Promise<void> {
    await this.updateHostSettingsPatch(hostId, { diagnostics: { verboseUntil: verbose ? Date.now() + VERBOSE_MS : null } });
  }

  async restartHostNormally(hostId: string): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.diagnosticsRestartNormally());
  }

  async draftHostProblemReport(hostId: string, language: string, error: string, canSend: () => boolean): Promise<string> {
    const client = this.requireHostClient(hostId);
    const res = await client.call(client.wire.draftReport(language, error), undefined, canSend);
    return res.reportDraft ?? '';
  }

  async buildHostProblemReport(
    hostId: string,
    description: string,
    range: ReportRange,
    extra: ReportExtra,
    sessionId?: string,
    canSend?: () => boolean,
  ): Promise<DeviceReport> {
    const client = this.requireHostClient(hostId);
    let ctx: ReportContext | undefined = undefined;
    if (sessionId !== undefined && sessionId.length > 0) {
      const reportCtx: ReportContext = { sessionId: rawSessionIdOf(sessionId) };
      ctx = reportCtx;
    }
    const res = await client.call(client.wire.buildHostReport(description, range, extra, ctx), undefined, canSend);
    if (res.deviceReport === undefined) throw new Error('Failed to build report');
    return res.deviceReport;
  }

  async submitHostProblemReport(hostId: string, ref: string, canSend?: () => boolean): Promise<SubmittedReport> {
    const client = this.requireHostClient(hostId);
    const res = await client.call(client.wire.submitReport(ref), undefined, canSend);
    if (res.submittedHostReport !== undefined) return res.submittedHostReport;
    if (res.submittedReport !== undefined) return { id: res.submittedReport.id };
    throw new Error('Failed to submit report');
  }

  // Computer Use (iOS PR #89)
  async refreshHostComputerUse(hostId: string): Promise<ComputerUseStatus | undefined> {
    const client = this.requireHostClient(hostId);
    const res = await client.call(client.wire.computerStatus());
    return res.computerUseStatus;
  }

  async computerHandBack(hostId: string, sessionId: string): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.computerHandBack(sessionId));
    await this.refreshHostComputerUse(hostId).catch((): void => {});
  }

  async computerStop(hostId: string, sessionId: string): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.computerStop(sessionId));
    await this.refreshHostComputerUse(hostId).catch((): void => {});
  }

  /** The session that uses this computer now. Only one does at a time, and only while it works. */
  async computerHolder(hostId: string): Promise<ComputerHolder | undefined> {
    const atWork = this.allHostSessions(hostId)
      .filter((s: SessionSummary): boolean => s.archivedAt === undefined && hasOpenTurn(s))
      .map((s: SessionSummary): string => rawSessionIdOf(s.id));
    return findComputerHolder(atWork, (id: string): Promise<Object | null> =>
      this.requestHost(hostId, 'sessions.snapshot', buildSessionsSnapshotParams(id)));
  }

  // Host Live Load Lease Watcher (iOS PR #1)
  startWatchingHostLoad(hostId: string): void {
    const count = (this.hostLoadWatchCounts.get(hostId) ?? 0) + 1;
    this.hostLoadWatchCounts.set(hostId, count);
    if (count === 1) {
      void this.renewHostLoadLease(hostId);
    }
  }

  stopWatchingHostLoad(hostId: string): void {
    const prev = this.hostLoadWatchCounts.get(hostId) ?? 0;
    if (prev <= 1) {
      this.hostLoadWatchCounts.delete(hostId);
      this.stopHostLoadTimerOnly(hostId);
      const client = this.clients.get(hostId);
      if (client !== undefined && this.hostOnline(hostId) && this.isHostLoadSupported(hostId)) {
        void client.call(client.wire.unwatchHostLoad()).catch((): void => {});
      }
    } else {
      this.hostLoadWatchCounts.set(hostId, prev - 1);
    }
  }

  private stopHostLoadTimerOnly(hostId: string): void {
    const timer = this.hostLoadRenewTimers.get(hostId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.hostLoadRenewTimers.delete(hostId);
    }
  }

  private async renewHostLoadLease(hostId: string): Promise<void> {
    this.stopHostLoadTimerOnly(hostId);
    if ((this.hostLoadWatchCounts.get(hostId) ?? 0) <= 0) return;
    if (!this.hostOnline(hostId) || !this.isHostLoadSupported(hostId)) return;
    const client = this.clients.get(hostId);
    if (client === undefined) return;
    try {
      await client.call(client.wire.watchHostLoad());
    } catch {
      // Older or offline host: ignore.
    }
    if ((this.hostLoadWatchCounts.get(hostId) ?? 0) > 0 && this.hostOnline(hostId)) {
      const timer = setTimeout((): void => {
        void this.renewHostLoadLease(hostId);
      }, HOST_LOAD_RENEW_MS);
      this.hostLoadRenewTimers.set(hostId, timer);
    }
  }

  // Fleet & Host Updates (iOS PR #46)
  private resetHostUpdates(): void {
    // Stop old replies before HostSessions publishes them, even if this computer stays paired.
    this.hostUpdateCalls.clear();
    this.fleetInBatchHosts.clear();
    for (const client of this.clients.values()) client.cancelCalls?.('updates.');
    this.hostUpdateTrackersByHost = {};
    this.hostUpdateSupportedByHost = {};
    this.hostUpdateErrorByHost = {};
    this.hostUpdateFallbackErrorByHost.clear();
    this.fleetCheckingAll = false;
    this.fleetSkippedHosts = {};
    this.fleetStrategy = 'whenIdle';
    this.hostUpdatesRevision++;
  }

  private hostUpdateReader(hostId: string, client: HostSessions): () => boolean {
    const connection = this.hostConnectionGeneration(hostId);
    return (): boolean => this.clients.get(hostId) === client && this.hostOnline(hostId) &&
      connection === this.hostConnectionGeneration(hostId);
  }

  private applyHostUpdateStatus(hostId: string, status: HostUpdateStatus): void {
    const prev = this.hostUpdateTrackersByHost[hostId] ?? emptyHostUpdateTracker();
    const next = trackerApplyStatus(prev, status, Date.now());
    this.hostUpdateTrackersByHost = recordSet(this.hostUpdateTrackersByHost, hostId, next);
    this.hostUpdateSupportedByHost = recordSet(this.hostUpdateSupportedByHost, hostId, true);
    if (this.hostUpdateErrorByHost[hostId] !== undefined) {
      this.hostUpdateErrorByHost = recordDropKey(this.hostUpdateErrorByHost, hostId);
    }
    this.hostUpdateFallbackErrorByHost.delete(hostId);
    this.hostUpdatesRevision++;

    this.followBatchUpdate(hostId, status);
  }

  // Status events may arrive before the reply. Only the call that took this slot can release it.
  hostUpdateBusy(hostId: string): boolean {
    const _rev = this.hostUpdatesRevision;
    void _rev;
    return this.hostUpdateCalls.has(hostId);
  }

  hostUpdateAccepted(hostId: string): boolean {
    return this.hostUpdateTrackersByHost[hostId]?.status?.phase === 'accepted';
  }

  private beginHostUpdate(hostId: string): (() => boolean) | undefined {
    if (this.hostUpdateBusy(hostId)) return undefined;
    const token = this.hostUpdatesRevision + 1;
    this.hostUpdateCalls.set(hostId, token);
    this.hostUpdatesRevision++;
    return (): boolean => this.hostUpdateCalls.get(hostId) === token;
  }

  private endHostUpdate(hostId: string, active: () => boolean): void {
    if (!active()) return;
    this.hostUpdateCalls.delete(hostId);
    this.hostUpdatesRevision++;
    const status = this.hostUpdateTrackersByHost[hostId]?.status;
    if (status) this.followBatchUpdate(hostId, status);
  }

  private followBatchUpdate(hostId: string, status: HostUpdateStatus): void {
    const item = this.fleetInBatchHosts.get(hostId);
    if (!item?.requestId) return;
    if (!continuesUpdate(item, status)) {
      this.fleetInBatchHosts.delete(hostId);
      return;
    }
    if (!status.confirmation || this.hostUpdateBusy(hostId)) return;
    // Consume this decision even when the user needs to answer it manually.
    this.fleetInBatchHosts.delete(hostId);
    const action = batchAnswer(item, status);
    if (action) void this.updateAnswer(hostId, action)().catch((): void => {});
  }

  private markHostUpdateDisconnected(hostId: string): void {
    if (this.hostUpdateCalls.delete(hostId)) {
      this.clients.get(hostId)?.cancelCalls('updates.');
      this.hostUpdatesRevision++;
    }
    this.fleetInBatchHosts.delete(hostId);
    const prev = this.hostUpdateTrackersByHost[hostId];
    if (prev === undefined) return;
    const next = trackerConnectionChanged(prev, false, Date.now());
    this.hostUpdateTrackersByHost = recordSet(this.hostUpdateTrackersByHost, hostId, next);
    this.hostUpdatesRevision++;
  }

  private async reconcileHostUpdateOnConnect(hostId: string, version: string): Promise<void> {
    const client = this.clients.get(hostId);
    if (client === undefined || !this.hostOnline(hostId)) return;
    const current = this.hostUpdateReader(hostId, client);
    try {
      const res = await client.call(client.wire.updatesStatus(), undefined, current);
      if (!current()) return;
      const prev = this.hostUpdateTrackersByHost[hostId] ?? emptyHostUpdateTracker();
      const next = trackerReconcileAfterReconnect(prev, version, res.updateStatus, Date.now());
      this.hostUpdateTrackersByHost = recordSet(this.hostUpdateTrackersByHost, hostId, next);
      this.hostUpdateSupportedByHost = recordSet(this.hostUpdateSupportedByHost, hostId, true);
      this.hostUpdatesRevision++;
    } catch (err) {
      if (!current()) return;
      const prev = this.hostUpdateTrackersByHost[hostId];
      if (prev !== undefined) {
        const next = trackerReconcileAfterReconnect(prev, version, undefined, Date.now());
        this.hostUpdateTrackersByHost = recordSet(this.hostUpdateTrackersByHost, hostId, next);
        this.hostUpdatesRevision++;
      }
      if (err instanceof HostCallError && err.code === 'unknown_method') {
        this.hostUpdateSupportedByHost = recordSet(this.hostUpdateSupportedByHost, hostId, false);
        this.hostUpdatesRevision++;
      }
    }
  }

  fleetUpdateSummary(): FleetUpdateSummary {
    const inputs: FleetHostInput[] = [];
    const hosts = tabComputers(this.hosts);
    for (let i = 0; i < hosts.length; i++) {
      const h = hosts[i];
      let runningSessions = 0;
      for (let j = 0; j < this.sessions.length; j++) {
        if (this.sessions[j].hostId === h.id && this.sessions[j].status === 'running') {
          runningSessions++;
        }
      }
      inputs.push({
        id: h.id,
        name: h.name,
        currentVersion: h.version,
        isConnected: this.hostOnline(h.id),
        supportsUpdates: this.hostUpdateSupportedByHost[h.id],
        supportsDownloadOnly: this.hostDetailsByHost[h.id]?.remoteDownloadOnly === true,
        tracker: this.hostUpdateTrackersByHost[h.id] ?? emptyHostUpdateTracker(),
        runningSessions,
        localError: this.hostUpdateErrorByHost[h.id],
        inBatch: this.fleetInBatchHosts.has(h.id),
        batchSkipped: this.fleetSkippedHosts[h.id] === true,
      });
    }
    const summary = summarizeFleetUpdates(inputs, this.fleetCheckingAll, Date.now(), this.fleetStrategy);
    for (let i = 0; i < summary.primaryHosts.length; i++) {
      const item = summary.primaryHosts[i];
      if (item.canTrigger && this.hostUpdateBusy(item.id)) {
        item.canTrigger = false;
        summary.triggerableCount--;
      }
    }
    return summary;
  }

  setFleetUpdateStrategy(strategy: FleetUpdateStrategy): void {
    this.fleetStrategy = strategy;
    this.hostUpdatesRevision++;
    if (strategy === 'downloadOnly') this.refreshFleetHostDetails();
  }

  refreshFleetHostDetails(): void {
    const hosts = tabComputers(this.hosts);
    for (let i = 0; i < hosts.length; i++) {
      const h = hosts[i];
      if (!this.hostOnline(h.id)) continue;
      const client = this.clients.get(h.id);
      if (client === undefined) continue;
      const current = this.hostUpdateReader(h.id, client);
      void client.call(client.wire.hostInfo(), undefined, current).catch((): void => {});
    }
  }

  setFleetHostSkipped(hostId: string, skipped: boolean): void {
    if (skipped) {
      this.fleetSkippedHosts = recordSet(this.fleetSkippedHosts, hostId, true);
    } else {
      this.fleetSkippedHosts = recordDropKey(this.fleetSkippedHosts, hostId);
    }
    this.hostUpdatesRevision++;
  }

  /** Keeps why the computer refused or failed an update request, for the fleet sheet to show. */
  private failHostUpdate(hostId: string, err: Error, kind: AppStoreFallbackErrorKind): void {
    if (err.message.trim().length > 0) {
      this.hostUpdateFallbackErrorByHost.delete(hostId);
      this.hostUpdateErrorByHost = recordSet(this.hostUpdateErrorByHost, hostId,
        rpcFailureWords(err, this.effectiveAppLanguage()));
    } else {
      this.hostUpdateFallbackErrorByHost.set(hostId, kind);
      this.hostUpdateErrorByHost = recordSet(this.hostUpdateErrorByHost, hostId, this.fallbackError(kind));
    }
    this.hostUpdatesRevision++;
  }

  private clearHostUpdateError(hostId: string): void {
    this.hostUpdateErrorByHost = recordDropKey(this.hostUpdateErrorByHost, hostId);
    this.hostUpdateFallbackErrorByHost.delete(hostId);
  }

  /** Runs an update request that shows as pending, and puts the tracker back when it fails. */
  private async runHostUpdate(
    hostId: string,
    pending: UpdatePendingAction,
    kind: AppStoreFallbackErrorKind,
    expectedRestart: boolean,
    request: (client: HostSessions) => LiveSessionRequest,
    current?: () => boolean,
    batch?: UpdateBatchItem,
    ignoreActiveConflict: boolean = false,
  ): Promise<void> {
    if (current && !current()) return;
    const active = this.beginHostUpdate(hostId);
    if (!active) return;
    if (batch) this.fleetInBatchHosts.set(hostId, batch);
    else this.fleetInBatchHosts.delete(hostId);
    this.clearHostUpdateError(hostId);
    try {
      const client = this.requireHostClient(hostId);
      const prev = this.hostUpdateTrackersByHost[hostId] ?? emptyHostUpdateTracker();
      this.hostUpdateTrackersByHost = recordSet(this.hostUpdateTrackersByHost, hostId, trackerBeginAction(prev, pending));
      this.hostUpdatesRevision++;
      const canSend = (): boolean => active() && (!current || current());
      const res = await client.call(request(client), undefined, canSend, 'noReplay');
      if (!active()) return;
      const cur = this.hostUpdateTrackersByHost[hostId] ?? emptyHostUpdateTracker();
      this.hostUpdateTrackersByHost = recordSet(this.hostUpdateTrackersByHost, hostId,
        trackerFinishAction(cur, res.updateStatus, expectedRestart, Date.now()));
      this.hostUpdatesRevision++;
      if (batch && this.fleetInBatchHosts.get(hostId) === batch) {
        batch.requestId = acceptedUpdate(batch, res.updateStatus);
        if (!batch.requestId || batch.requestId === prev.status?.requestId) this.fleetInBatchHosts.delete(hostId);
      }
    } catch (caught) {
      if (!active()) return;
      if (batch && this.fleetInBatchHosts.get(hostId) === batch) this.fleetInBatchHosts.delete(hostId);
      const err = caught as Error;
      if (ignoreActiveConflict && err instanceof HostCallError && err.code === 'conflict' && (!current || current())) {
        const client = this.clients.get(hostId);
        if (client !== undefined) {
          try {
            const reader = this.hostUpdateReader(hostId, client);
            const latest = await client.call(client.wire.updatesStatus(), undefined,
              (): boolean => active() && reader());
            if (!active()) return;
            if (latest.updateStatus !== undefined) {
              const phase = effectiveUpdatePhase(latest.updateStatus);
              if (phase === 'downloading' || phase === 'moving' || phase === 'accepted' || phase === 'ready' ||
                phase === 'waiting_for_idle' || phase === 'awaiting_confirmation' ||
                phase === 'awaiting_host_confirmation' || phase === 'restarting') {
                this.applyHostUpdateStatus(hostId, latest.updateStatus);
                return;
              }
            }
          } catch {
            if (!active()) return;
          }
        }
      }
      const next = trackerFailAction(this.hostUpdateTrackersByHost[hostId] ?? emptyHostUpdateTracker());
      this.hostUpdateTrackersByHost = recordSet(this.hostUpdateTrackersByHost, hostId, next);
      this.hostUpdatesRevision++;
      if (current && !current()) return;
      // A computer that restarts as asked may drop the connection before it answers.
      if (expectedRestart && !(err instanceof HostCallError) && trackerIsRestarting(next)) return;
      this.failHostUpdate(hostId, err, kind);
      throw err;
    } finally {
      this.endHostUpdate(hostId, active);
    }
  }

  async checkHostUpdate(hostId: string): Promise<void> {
    const active = this.beginHostUpdate(hostId);
    if (!active) return;
    this.clearHostUpdateError(hostId);
    try {
      const client = this.requireHostClient(hostId);
      const res = await client.call(client.wire.updatesCheck(), undefined, active, 'noReplay');
      if (!active()) return;
      if (res.updateStatus !== undefined) this.applyHostUpdateStatus(hostId, res.updateStatus);
    } catch (err) {
      if (!active()) return;
      this.failHostUpdate(hostId, err as Error, 'check_update');
      throw err as Error;
    } finally {
      this.endHostUpdate(hostId, active);
    }
  }

  private updateOwner(hostId: string): () => boolean {
    if (!this.foreground || !this.hostOnline(hostId) || !this.clients.has(hostId)) return (): boolean => false;
    const epoch = this.updateForegroundEpoch;
    const pairing = this.hostPairingKey(hostId);
    const owner = this.hostWriteGuard(hostId);
    return (): boolean => epoch === this.updateForegroundEpoch && owner() && pairing === this.hostPairingKey(hostId);
  }

  updateStart(hostId: string, action: 'download' | 'downloadOnly' | 'restart', batch?: UpdateBatchItem): () => Promise<void> {
    const owner = batch?.current ?? this.updateOwner(hostId);
    const shown = this.hostUpdateTrackersByHost[hostId]?.status;
    // The offer only applies through the first write. The accepted request changes phase as it progresses.
    const current = (): boolean => owner() &&
      (!batch || (supportedFleetStrategy(batch.strategy) &&
        (batch.strategy !== 'downloadOnly' || action === 'downloadOnly'))) &&
      canStartUpdate(shown, action, this.hostDetailsByHost[hostId]?.remoteDownloadOnly === true) &&
      sameUpdateTarget(shown, this.hostUpdateTrackersByHost[hostId]?.status);
    if (action === 'restart') {
      return (): Promise<void> => this.runHostUpdate(hostId, { kind: 'restarting' }, 'restart_update', true,
        (client: HostSessions): LiveSessionRequest => client.wire.updatesRestart(), current, batch);
    }
    if (action === 'downloadOnly') {
      return (): Promise<void> => this.runHostUpdate(hostId, { kind: 'downloading' }, 'download_update', false,
        (client: HostSessions): LiveSessionRequest => client.wire.updatesDownloadOnly(), current, batch, true);
    }
    return (): Promise<void> => this.runHostUpdate(hostId, { kind: 'downloading' }, 'download_update', false,
      (client: HostSessions): LiveSessionRequest => client.wire.updatesDownload(), current, batch);
  }

  downloadHostUpdate(hostId: string, batch?: UpdateBatchItem): Promise<void> {
    return this.updateStart(hostId, 'download', batch)();
  }

  restartHostUpdate(hostId: string, batch?: UpdateBatchItem): Promise<void> {
    return this.updateStart(hostId, 'restart', batch)();
  }

  // An update can stop needing an answer, or gain unsaved work, even with the same request ID.
  updateAnswer(hostId: string, action: UpdateConfirmationAction): () => Promise<void> {
    const question = this.hostUpdateTrackersByHost[hostId]?.status?.confirmation;
    if (!question?.choices.includes(action) || !this.hostOnline(hostId) || !this.clients.has(hostId)) {
      return async (): Promise<void> => {};
    }
    const owner = this.updateOwner(hostId);
    const signature = (): string => {
      const status = this.hostUpdateTrackersByHost[hostId]?.status;
      return status ? JSON.stringify([status.requestId, updateTargetVersion(status), status.confirmation]) : '';
    };
    const shown = signature();
    const current = (): boolean => owner() && shown === signature();
    return (): Promise<void> => this.confirmHostUpdate(hostId, question.requestId, action, current);
  }

  async confirmHostUpdate(hostId: string, requestId: string, action: UpdateConfirmationAction,
    current?: () => boolean): Promise<void> {
    await this.runHostUpdate(hostId, { kind: 'confirming', confirmAction: action }, 'request_failed', action === 'now',
      (client: HostSessions): LiveSessionRequest => client.wire.updatesConfirm(requestId, action), current);
  }

  updateAction(hostId: string, action: 'download' | 'downloadOnly' | 'restart' | UpdateConfirmationAction): () => Promise<void> {
    if (action === 'download' || action === 'downloadOnly' || action === 'restart') {
      return this.updateStart(hostId, action);
    }
    const shown = this.hostUpdateTrackersByHost[hostId]?.status;
    if (action !== 'cancel' || shown?.confirmation) return this.updateAnswer(hostId, action);

    // Download and idle cancellation have no request ID on the wire. Keep progress changes on the same request.
    const owner = this.updateOwner(hostId);
    const device = this.deviceIdForHost(hostId);
    const current = (): boolean => {
      const latest = this.hostUpdateTrackersByHost[hostId]?.status;
      return owner() && device === this.deviceIdForHost(hostId) && latest !== undefined &&
        !latest.confirmation && sameUpdateTarget(shown, latest) && updateCanCancel(latest, device);
    };
    return (): Promise<void> => this.runHostUpdate(hostId, { kind: 'cancelling' }, 'request_failed', false,
      (client: HostSessions): LiveSessionRequest => client.wire.updatesCancel(), current);
  }

  cancelHostUpdate(hostId: string): Promise<void> {
    return this.updateAction(hostId, 'cancel')();
  }

  canDismissHostUpdate(hostId: string): boolean {
    const status = this.hostUpdateTrackersByHost[hostId]?.status;
    if (!status || (status.stateKind !== 'ready' && status.stateKind !== 'available')) return false;
    const version = updateTargetVersion(status);
    return !!version && status.dismissed !== version;
  }

  dismissHostUpdate(hostId: string, completed: boolean): () => Promise<void> {
    const owner = this.updateOwner(hostId);
    const tracker = this.hostUpdateTrackersByHost[hostId];
    const shown = tracker?.status;
    const notice = tracker?.completedUpdate;
    // The wire request has no version. Check the displayed notice again at the first write.
    const current = (): boolean => {
      const latest = this.hostUpdateTrackersByHost[hostId]?.status;
      return owner() && sameUpdateTarget(shown, latest) && (completed ?
        matchesCompletedUpdate(latest, notice) : this.canDismissHostUpdate(hostId));
    };
    return async (): Promise<void> => {
      if (completed) {
        const cur = this.hostUpdateTrackersByHost[hostId];
        if (!notice || cur?.completedUpdate !== notice) return;
        this.hostUpdateTrackersByHost = recordSet(this.hostUpdateTrackersByHost, hostId, trackerDismissCompleted(cur));
        this.hostUpdatesRevision++;
      }
      if (!current()) return;
      const active = this.beginHostUpdate(hostId);
      if (!active) return;
      this.fleetInBatchHosts.delete(hostId);
      try {
        const client = this.requireHostClient(hostId);
        await client.call(client.wire.updatesDismiss(), undefined, (): boolean => active() && current(), 'noReplay');
        // The reply is null. The status event can arrive on either side of it.
        if (!completed && active() && current()) {
          const status = this.hostUpdateTrackersByHost[hostId]?.status;
          if (status) status.dismissed = updateTargetVersion(status);
        }
      } catch (err) {
        if (!completed && active() && current()) throw err as Error;
      } finally {
        this.endHostUpdate(hostId, active);
      }
    };
  }

  async fleetCheckAll(): Promise<void> {
    if (this.fleetCheckingAll) return;
    const account = this.accountConnectionEpoch;
    const generation = this.hostGeneration;
    this.fleetCheckingAll = true;
    this.hostUpdatesRevision++;
    try {
      const tasks: Promise<void>[] = [];
      const hosts = tabComputers(this.hosts);
      for (let i = 0; i < hosts.length; i++) {
        const h = hosts[i];
        if (!this.hostOnline(h.id) || this.hostUpdateSupportedByHost[h.id] === false) continue;
        tasks.push(this.checkHostUpdate(h.id).catch((): void => {}));
      }
      await Promise.all(tasks);
    } finally {
      if (account === this.accountConnectionEpoch && generation === this.hostGeneration) {
        this.fleetCheckingAll = false;
        this.hostUpdatesRevision++;
      }
    }
  }

  private updateBatch(): UpdateBatchItem[] {
    const items: UpdateBatchItem[] = [];
    if (!supportedFleetStrategy(this.fleetStrategy)) return items;
    for (const host of this.fleetUpdateSummary().primaryHosts) {
      if (!host.canTrigger || !this.clients.has(host.id)) continue;
      if (this.fleetStrategy === 'downloadOnly') {
        if (host.phase !== 'available' && host.phase !== 'failed') continue;
        if (this.hostDetailsByHost[host.id]?.remoteDownloadOnly !== true) continue;
        items.push({
          hostId: host.id, action: 'downloadOnly',
          version: host.targetVersion ?? '', device: this.deviceIdForHost(host.id), strategy: this.fleetStrategy,
          current: this.updateOwner(host.id),
        });
        continue;
      }
      if (host.phase !== 'ready' && host.phase !== 'available' && host.phase !== 'failed') continue;
      items.push({
        hostId: host.id, action: host.phase === 'ready' ? 'restart' : 'download',
        version: host.targetVersion ?? '', device: this.deviceIdForHost(host.id), strategy: this.fleetStrategy,
        current: this.updateOwner(host.id),
      });
    }
    return items;
  }

  fleetUpdateAction(): () => void {
    const shown = this.updateBatch();
    return (): void => { void this.fleetUpdateAll(shown); };
  }

  async fleetUpdateAll(shown?: UpdateBatchItem[]): Promise<void> {
    const batch = this.updateBatch();
    // Validate the whole selection before any computer starts and changes the summary.
    if (shown && !sameUpdateBatch(shown, batch)) {
      this.hostUpdatesRevision++;
      return;
    }
    const tasks: Promise<void>[] = [];
    for (const item of batch) {
      const start = this.updateStart(item.hostId, item.action, item);
      tasks.push(start().catch((): void => {}));
    }
    await Promise.all(tasks);
  }

  // Sharing & Cloudflare
  async hostPublishes(hostId: string): Promise<boolean> {
    const client = this.requireHostClient(hostId);
    return (await client.call(client.wire.hostInfo())).publishes === true;
  }

  async shareVisitors(hostId: string, id: string): Promise<number | undefined> {
    const client = this.requireHostClient(hostId);
    const res = await client.call(client.wire.shareVisitors(id));
    return res.shareVisitors ?? undefined;
  }

  async changeSharedPage(hostId: string, method: string, params: Object,
    current: () => boolean): Promise<SharingStatus | undefined> {
    const client = this.requireHostClient(hostId);
    const owner = this.hostWriteGuard(hostId);
    const res = await client.call(client.wire.request(method, params), undefined,
      (): boolean => owner() && current(), 'noReplay');
    return res.sharingStatus;
  }

  async refreshHostSharing(hostId: string): Promise<SharingStatus | undefined> {
    const client = this.requireHostClient(hostId);
    const res = await client.call(client.wire.refreshSharing());
    return res.sharingStatus;
  }

  async loadHostSharingStatus(hostId: string): Promise<SharingStatus | undefined> {
    const client = this.requireHostClient(hostId);
    const res = await client.call(client.wire.sharingStatus());
    return res.sharingStatus;
  }

  async setHostAutoPublish(hostId: string, enabled: boolean): Promise<SharingStatus | undefined> {
    const client = this.requireHostClient(hostId);
    const res = await client.call(client.wire.setAutoPublish(enabled));
    return res.sharingStatus;
  }

  async connectHostCloudflare(hostId: string, token: string, accountId?: string): Promise<CloudflareConnectionResult> {
    const client = this.requireHostClient(hostId);
    const res = await client.call(client.wire.connectCloudflare(token, accountId));
    return res.cloudflareConnection ?? { failedReason: 'failed' };
  }

  async removeHostCloudflare(hostId: string): Promise<SharingStatus | undefined> {
    const client = this.requireHostClient(hostId);
    const res = await client.call(client.wire.removeCloudflare());
    return res.sharingStatus;
  }

  async openHostSharedLink(hostId: string, artifactId: string): Promise<string> {
    const client = this.requireHostClient(hostId);
    const res = await client.call(client.wire.openSharedLink(artifactId));
    if (res.sharedOpenUrl === undefined) throw new Error('No shared link returned');
    return res.sharedOpenUrl;
  }

  async unpublishHostArtifact(hostId: string, artifactId: string): Promise<SharingStatus | undefined> {
    const client = this.requireHostClient(hostId);
    const res = await client.call(client.wire.unpublishShared(artifactId));
    return res.sharingStatus;
  }

  // Installed Plugins
  async refreshHostPlugins(hostId: string, requireFresh: boolean = false): Promise<InstalledYuyuPlugin[]> {
    const client = this.requireHostClient(hostId);
    const res = await client.call(client.wire.listPlugins());
    if (requireFresh && res.installedPlugins === undefined) throw new Error('Missing plugin list');
    return res.installedPlugins ?? this.hostPlugins(hostId);
  }

  async setHostPluginEnabled(hostId: string, pluginId: string, enabled: boolean): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.setPluginEnabled(pluginId, enabled));
    await this.refreshHostPlugins(hostId).catch((): void => {});
  }

  async setHostPluginSetting(hostId: string, pluginId: string, key: string, value: boolean | string): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.setPluginSetting(pluginId, key, value));
    await this.refreshHostPlugins(hostId).catch((): void => {});
  }

  async setHostPluginSecret(hostId: string, pluginId: string, key: string, value: string | null): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.setPluginSecret(pluginId, key, value));
    await this.refreshHostPlugins(hostId).catch((): void => {});
  }

  async checkHostPluginUpdates(hostId: string): Promise<InstalledYuyuPlugin[]> {
    const client = this.requireHostClient(hostId);
    const result = await client.call(client.wire.checkPluginUpdates());
    return result.installedPlugins ?? await this.refreshHostPlugins(hostId, true);
  }

  // One click can install on several computers or apply several reviewed updates.
  // Capture ownership before the prompt and keep the resulting checks local to this submission.
  async verifyPluginBatch(hostIds: string[]): Promise<((hostId: string) => boolean) | undefined> {
    if (!this.requiresApprovalVerification() || !hostIds.length) return undefined;
    const checks = new Map<string, () => boolean>();
    for (const id of hostIds) checks.set(id, this.botWriteGuard(id));
    const current = (id: string): boolean => checks.get(id)?.() === true;
    const copy = yuyuSecurityText(this.effectiveAppLanguage());
    if (!hostIds.every(current) || await securityLock.verifySensitiveAction(copy.promptAllow) !== 'success' ||
      !hostIds.every(current)) {
      throw new HostRequestNotStarted(copy.verificationRequired);
    }
    return current;
  }

  async applyHostPluginUpdate(hostId: string, shown: InstalledYuyuPlugin, canSend?: () => boolean,
    verified?: (hostId: string) => boolean): Promise<void> {
    const client = this.requireHostClient(hostId);
    const heldRevision = shown.held?.revision;
    const updateToken = shown.held?.updateToken;
    const held = shown.held !== undefined;
    const availableRevision = shown.availableUpdate?.revision;
    const currentOffer = (): InstalledYuyuPlugin | undefined => {
      const plugin = this.hostPlugins(hostId).find((item: InstalledYuyuPlugin): boolean => item.id === shown.id);
      if (plugin === undefined) return undefined;
      if (!held) {
        if (plugin.held !== undefined || availableRevision === undefined ||
          plugin.availableUpdate?.revision !== availableRevision) return undefined;
      } else if (!plugin.held || plugin.held.revision !== heldRevision || plugin.held.updateToken !== updateToken) {
        return undefined;
      }
      return plugin;
    };
    const plugin = currentOffer();
    if (plugin === undefined) {
      throw new Error(yuyuPluginUpdateChanged(this.effectiveAppLanguage()));
    }
    if (pluginUpdateNeedsComputer(shown) || pluginUpdateNeedsComputer(plugin)) {
      throw new Error(yuyuPluginUpdateOnComputer(this.effectiveAppLanguage()));
    }
    try {
      const current = (resending?: boolean): boolean => {
        const latest = currentOffer();
        return latest !== undefined && !pluginUpdateNeedsComputer(latest) && (!canSend || canSend()) &&
          (!verified || (!resending && verified(hostId)));
      };
      if (verified && !current()) throw new HostRequestNotStarted(yuyuSecurityText(this.effectiveAppLanguage()).verificationRequired);
      await client.call(client.wire.applyPluginUpdate(shown.id, updateToken), undefined, current,
        canSend || verified ? 'noReplay' : undefined, undefined, verified ? VERIFIED_PLUGIN_UPDATE : undefined);
    } catch (error) {
      if (error instanceof HostCallError && (error.code === 'conflict' || error.code === 'restricted')) {
        await this.refreshHostPlugins(hostId).catch((): void => {});
      }
      throw error as Error;
    }
    await this.refreshHostPlugins(hostId).catch((): void => {});
  }

  async declineHostPluginUpdate(hostId: string, pluginId: string): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.declinePluginUpdate(pluginId));
    await this.refreshHostPlugins(hostId).catch((): void => {});
  }

  async rollBackHostPlugin(hostId: string, pluginId: string): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.rollBackPlugin(pluginId));
    await this.refreshHostPlugins(hostId).catch((): void => {});
  }

  async uninstallHostPlugin(hostId: string, pluginId: string): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.uninstallPlugin(pluginId));
    await this.refreshHostPlugins(hostId).catch((): void => {});
  }

  // Remote Activity & Own Relay
  async fetchHostDeviceActivity(hostId: string, deviceId?: string): Promise<DeviceActivityEntry[]> {
    if (deviceId !== undefined) {
      const client = this.requireHostClient(hostId);
      const res = await client.call(client.wire.remoteActivity(deviceId));
      if (res.deviceActivity === undefined) {
        throw new Error(this.fallbackError('request_failed'));
      }
      return res.deviceActivity;
    }
    const devices = this.remoteStatusForHost(hostId)?.devices ?? [];
    let failed = 0;
    const lists = await Promise.all(devices.map(async (device: RemotePairedDevice): Promise<DeviceActivityEntry[]> => {
      const payload: RemoteDeviceIdParams = { id: device.id };
      try {
        const entries = parseDeviceActivityList(await this.requestHost(hostId, 'remote.activity', payload));
        if (entries === undefined) throw new Error('activity unavailable');
        for (const entry of entries) {
          entry.deviceId = device.id;
          entry.deviceName = device.name;
        }
        return entries;
      } catch {
        failed++;
        return [];
      }
    }));
    if (devices.length > 0 && failed === devices.length) throw new Error('activity unavailable');
    const all: DeviceActivityEntry[] = [];
    lists.forEach((list: DeviceActivityEntry[]): void => list.forEach((entry: DeviceActivityEntry): void => { all.push(entry); }));
    return all.sort((a: DeviceActivityEntry, b: DeviceActivityEntry): number => b.at - a.at);
  }

  async addHostOwnRelay(hostId: string, input: AddOwnRelayInput): Promise<OwnRelayCheck> {
    const client = this.requireHostClient(hostId);
    const res = await client.call(client.wire.remoteAddOwnRelay(input));
    const check = res.ownRelayCheck ?? { ok: false, problem: 'unreachable', error: 'unreachable' };
    if (check.ok) {
      await this.loadHostRemoteAccess(hostId).catch((): void => {});
    }
    return check;
  }

  async updateHostOwnRelay(hostId: string, input: UpdateOwnRelayInput): Promise<OwnRelayCheck> {
    const client = this.requireHostClient(hostId);
    const res = await client.call(client.wire.remoteUpdateOwnRelay(input));
    const check = res.ownRelayCheck ?? { ok: false, problem: 'unreachable', error: 'unreachable' };
    if (check.ok) {
      await this.loadHostRemoteAccess(hostId).catch((): void => {});
    }
    return check;
  }

  async removeHostOwnRelay(hostId: string, id: string): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.remoteRemoveOwnRelay(id));
    await this.loadHostRemoteAccess(hostId).catch((): void => {});
  }

  async reorderHostRelays(hostId: string, order: string[]): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.remoteReorderRelays(order));
    await this.loadHostRemoteAccess(hostId).catch((): void => {});
  }

  async setHostRelayMode(hostId: string, mode: RelayRoutingMode): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.remoteSetRelayMode(mode));
    await this.loadHostRemoteAccess(hostId).catch((): void => {});
  }

  async measureHostRelays(hostId: string): Promise<RelayRegionSample[]> {
    const client = this.requireHostClient(hostId);
    const res = await client.call(client.wire.remoteMeasureRelays());
    return res.relayRegionSamples ?? [];
  }

  // Per-host Notification Choices
  private predatesExpiryNotices(hostId: string): boolean {
    // Development builds (0.0.0) and unversioned hosts can advertise the choice themselves.
    const match = /^v?0\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.+-]+)?$/i.exec(this.hostVersionKey(hostId));
    if (!match) return false;
    const minor = Number(match[1]);
    const patch = Number(match[2]);
    return (minor > 0 || patch > 0) && (minor < 2 || (minor === 2 && patch < 18));
  }

  private allowsLocalNotification(hostId: string, kind: NotificationKindKey): boolean {
    const client = this.clients.get(hostId);
    return allowsNotificationKind(this.hostNotificationsByHost[hostId]?.choices, kind, SUBSCRIPTION_DATES,
      client !== undefined && this.retainedNotificationClients.has(client));
  }

  allowsHostSound(hostId: string, event: HostWireEvent): boolean {
    // Expiry uses its own notification category, even when the host supplies a sound scenario.
    if (event.type === 'host:attention' && (event.raw as AttentionSound)?.kind === 'subscription-expiry') {
      // A withdrawal still needs to reach the controller after the category was muted.
      const items = (event.raw as AttentionSound).items;
      return (SUBSCRIPTION_DATES && Array.isArray(items) && items.length === 0) ||
        this.allowsLocalNotification(hostId, 'subscriptionExpiry');
    }
    const scenario = parseHostSoundScenario(event.type, event.raw);
    if (scenario === null) return false;
    if (event.type === 'host:attention') {
      const kind = (event.raw as AttentionSound).kind;
      if (kind === 'routine-ended' || kind === 'routine-paused') return this.allowsLocalNotification(hostId, 'routines');
      if (kind === 'task-ended' || kind === 'task-needs-you') return this.allowsLocalNotification(hostId, 'tasks');
      if (kind === 'plan-limit') return this.allowsLocalNotification(hostId, 'planLimits');
    }
    return this.allowsLocalNotification(hostId, scenario === 'approval' ? 'permission' :
      scenario === 'error' ? 'errors' : 'turnEnded');
  }

  hostNotificationsEnabled(hostId: string): boolean | undefined {
    const choices = this.hostNotificationsByHost[hostId]?.choices;
    if (choices === undefined || offeredNotificationKinds(choices, SUBSCRIPTION_DATES).length === 0) return undefined;
    return enabledNotificationKinds(choices, SUBSCRIPTION_DATES).length > 0;
  }

  // Keep every account's choices under the pairing so forgetting it removes them together.
  // A private scope is 29 bytes and a host id is 43, within the 80-byte preference key limit.
  private notificationChoicesKey(hostId: string): string {
    return 'nf.' + currentHostStorageScope() + '.' + hostId;
  }

  async setHostNotificationsEnabled(hostId: string, on: boolean): Promise<void> {
    if (this.pendingHostSwitches[hostId + '/notifications'] !== undefined) return;
    const wasOn = this.hostNotificationsEnabled(hostId);
    if (wasOn === undefined || wasOn === on || this.notificationWrites.has(hostId)) return;
    const current = this.hostWriteGuard(hostId);
    const state = this.hostNotificationsByHost[hostId];
    const valid = (): boolean => current() && this.hostNotificationsByHost[hostId] === state;
    if (!valid()) throw new Error('offline');
    this.notificationWrites.add(hostId);
    try {
      const key = this.notificationChoicesKey(hostId);
      const account = accountSession.state.status === 'signedIn' ? accountSession.state.reading?.account.id : '';
      const prefix = JSON.stringify(account ?? '') + ':';
      const saved = loadStoredStringListPref(key);
      const peers: HostNotificationChoices[] = [];
      let restore: string[] = [];
      if (on) {
        restore = saved.filter((item: string): boolean => item.startsWith(prefix))
          .map((item: string): string => item.substring(prefix.length));
        for (const host of this.hosts) {
          if (host.id !== hostId && this.hostOnline(host.id) && this.hostNotificationsEnabled(host.id)) {
            peers.push(this.hostNotificationsByHost[host.id].choices);
          }
        }
      } else {
        const keep = saved.filter((item: string): boolean => !item.startsWith(prefix));
        for (const kind of enabledNotificationKinds(state.choices, SUBSCRIPTION_DATES)) keep.push(prefix + kind);
        if (!await saveAppearancePref(key, JSON.stringify(keep))) {
          throw new Error(this.effectiveAppLanguage() === 'zh-CN' ?
            '未能保存通知类型，已保留原设置。' : 'Could not save notification types. Your choices are unchanged.');
        }
      }
      if (!valid()) throw new Error('offline');
      const patch = notificationKindsPatch(state.choices, restore, peers, on, SUBSCRIPTION_DATES);
      await this.updateHostNotifications(hostId, patch, valid);
      if (this.pendingHostSwitches[hostId + '/notifications'] !== undefined) return;
      if (this.hostNotificationsEnabled(hostId) !== on) throw new Error(this.effectiveAppLanguage() === 'zh-CN' ?
        '电脑未确认通知设置。' : 'The computer did not confirm the notification settings.');
    } finally {
      this.notificationWrites.delete(hostId);
    }
  }

  async refreshHostNotificationState(hostId: string): Promise<HostNotificationsState | undefined> {
    const client = this.requireHostClient(hostId);
    const res = await this.readHostSwitch(hostId, 'notifications', client, client.wire.getNotifications());
    return res.notificationsState;
  }

  async updateHostNotifications(
    hostId: string, patch: HostNotificationsPatch, valid?: () => boolean,
    source: 'settings' | 'pairing' = 'settings',
  ): Promise<HostNotificationsState | undefined> {
    if (patch.subscriptionExpiry !== undefined && (!SUBSCRIPTION_DATES || this.predatesExpiryNotices(hostId) ||
      this.hostNotificationsByHost[hostId]?.choices.subscriptionExpiry === undefined)) return undefined;
    const client = this.requireHostClient(hostId);
    const current = this.hostWriteGuard(hostId);
    const key = hostId + '/notifications';
    if (source === 'pairing' && this.pendingHostSwitches[key] !== undefined) {
      const answer = await this.readHostSwitch(hostId, 'notifications', client, client.wire.getNotifications(), current);
      const state = answer.notificationsState;
      if (!current() || this.pendingHostSwitches[key] !== undefined || !state) return undefined;
      if (notificationPatchMatches(state.choices, patch)) return state;
    }
    const fields = Object.keys(patch);
    const check: PendingHostSwitch = {
      field: 'choices',
      readable: (answer: LiveSessionUpdate): boolean => {
        const choices = (answer.result as HostNotificationsState | undefined)?.choices;
        if (choices === undefined || choices === null || answer.notificationsState === undefined) return false;
        const offered = offeredNotificationKinds(answer.notificationsState.choices, SUBSCRIPTION_DATES);
        return fields.every((key: string): boolean => key === 'muted' ? Array.isArray(choices.muted) :
          key === 'onlyAway' ? typeof choices.onlyAway === 'boolean' :
          key === 'details' ? typeof choices.details === 'boolean' : offered.includes(key as NotificationKindKey));
      },
    };
    await this.writeHostSwitch(hostId, 'notifications', check, (): Promise<LiveSessionUpdate> =>
      client.call(client.wire.setNotifications(patch), undefined, (): boolean => current() && (!valid || valid())));
    if (this.pendingHostSwitches[key] !== undefined) return undefined;
    const state = this.hostNotificationsByHost[hostId];
    if (state === undefined || !notificationPatchMatches(state.choices, patch)) {
      throw new Error(this.effectiveAppLanguage() === 'zh-CN' ?
        '电脑未确认通知设置。' : 'The computer did not confirm the notification settings.');
    }
    return state;
  }

  // Agents, Harnesses, Providers & Environment
  async refreshHostEnvironment(hostId: string): Promise<HostEnvironmentInfo | undefined> {
    const client = this.requireHostClient(hostId);
    const res = await client.call(client.wire.agentEnvironment());
    return res.hostEnvironment;
  }

  async reloadHostEnvironment(hostId: string): Promise<HostEnvironmentInfo | undefined> {
    const client = this.requireHostClient(hostId);
    const res = await client.call(client.wire.reloadEnvironment());
    return res.hostEnvironment;
  }

  async checkHostAgents(hostId: string): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.checkAgents());
    await this.refreshHostAgents(hostId).catch((): void => {});
  }

  async checkHostAgentUpdates(hostId: string): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.checkAgentUpdates());
    await this.refreshHostAgents(hostId).catch((): void => {});
  }

  hostAccountGuard(hostId: string, agentId: string, open: () => boolean): () => boolean {
    if (!this.hostOnline(hostId) || !this.clients.has(hostId)) return (): boolean => false;
    const connected = this.hostWriteGuard(hostId);
    const target = this.hostRichAgent(hostId, agentId);
    const login = this.agentLogins.get(hostId)?.get(agentId);
    return (): boolean => open() && connected() &&
      (!agentId || (login === this.agentLogins.get(hostId)?.get(agentId) &&
        sameHostAccount(target, this.hostRichAgent(hostId, agentId))));
  }

  async setHostDefaultAgent(hostId: string, agentId: string, current?: () => boolean,
    unset?: 'ask' | 'last'): Promise<void> {
    await this.changeHostAccount(hostId, agentId, 'default', current, unset);
  }

  async setHostAgentEnabled(hostId: string, agentId: string, enabled: boolean, current?: () => boolean): Promise<void> {
    await this.changeHostAccount(hostId, agentId, enabled ? 'enable' : 'disable', current);
  }

  /** Remove only the registration. Never uninstall the harness or trash its folder. */
  async removeHostAgent(hostId: string, agentId: string, current?: () => boolean): Promise<void> {
    await this.changeHostAccount(hostId, agentId, 'remove', current);
  }

  private async changeHostAccount(hostId: string, agentId: string,
    action: 'enable' | 'disable' | 'default' | 'remove', current?: () => boolean,
    unset?: 'ask' | 'last'): Promise<void> {
    const client = this.requireHostClient(hostId);
    const connected = this.hostWriteGuard(hostId);
    const valid = this.hostAccountGuard(hostId, agentId, current ?? ((): boolean => true));
    const target = this.hostRichAgent(hostId, agentId);
    const original = this.hostSettingsByHost[hostId];
    if (this.changingAccounts.has(hostId) || !valid() || original?.disabledAgents === undefined ||
      (action === 'default' && original.general.defaultAgent === undefined)) throw new Error('stale');
    this.changingAccounts.add(hostId);
    try {
      let settings = (await client.call(client.wire.getHostSettings())).hostSettings;
      if (!valid() || settings?.disabledAgents === undefined) throw new Error('stale');
      // Re-read even when the id still exists. A sign-in can change without a navigation event.
      if (agentId) {
        const list = await client.call(client.wire.listAgents());
        const fresh = list.richAgents?.find((a: RichAgentStatus): boolean => a.id === agentId);
        if (!sameHostAccount(target, fresh) || (action === 'default' && !eligibleForDefault(fresh, settings))) {
          throw new Error('stale');
        }
      }
      if (action === 'enable' || action === 'disable') {
        if (!valid()) throw new Error('stale');
        settings = (await client.call(client.wire.getHostSettings())).hostSettings;
        if (settings?.disabledAgents === undefined) throw new Error('stale');
      }
      const ready = (): boolean => valid() && settings === this.hostSettingsByHost[hostId];
      if (!ready()) throw new Error('stale');
      if (action === 'remove') {
        await client.call(client.wire.removeAgent(agentId, false), undefined, ready, 'noReplay');
        await client.call(client.wire.getHostSettings());
      } else {
        if (action === 'default' && settings.general.defaultAgent === undefined) throw new Error('unsupported');
        if (unset !== undefined && (agentId !== '' || settings.general.defaultAgentUnset === undefined)) {
          throw new Error('unsupported');
        }
        const patch: HostSettingsPatch = action === 'default' ?
          { general: { defaultAgent: agentId, defaultAgentUnset: unset } } :
          { disabledAgents: disabledAgentsWith(settings, agentId, action === 'enable') };
        await client.call(client.wire.updateHostSettings(patch), undefined, ready, 'noReplay');
      }
      // A settings.changed event can supersede the reply. Verify what is now shown.
      const actual = this.hostSettingsByHost[hostId];
      if (!connected() || actual === settings || actual?.disabledAgents === undefined ||
        (settings.general.defaultAgent !== undefined && actual.general.defaultAgent === undefined)) throw new Error('stale');
      if (action === 'default') {
        if (actual.general.defaultAgent !== agentId ||
          (unset !== undefined && actual.general.defaultAgentUnset !== unset)) throw new Error('stale');
        return;
      }
      if (actual.disabledAgents.includes(agentId) !== (action === 'disable') ||
        (action === 'remove' && actual.general.defaultAgent === agentId)) throw new Error('stale');
      // refreshHostAgents is best effort. This operation requires a readable, confirmed list.
      const after = await client.call(client.wire.listAgents());
      if (after.richAgents === undefined || !connected()) {
        throw new Error('stale');
      }
      const remaining = after.richAgents.find((a: RichAgentStatus): boolean => a.id === agentId && a.registered !== false);
      if (action === 'remove' ? remaining !== undefined : remaining?.enabled !== (action === 'enable')) {
        throw new Error('stale');
      }
    } finally {
      this.changingAccounts.delete(hostId);
    }
  }

  async renameHostAgent(hostId: string, agentId: string, name: string): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.renameAgent(agentId, name));
    await this.refreshHostAgents(hostId).catch((): void => {});
    this.usageLimitsFeed?.ensureHostAgents(hostId);
  }

  async setHostAgentBinary(hostId: string, harnessId: string, path: string): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.setAgentBinary(harnessId, path));
    await this.refreshHostAgents(hostId).catch((): void => {});
  }

  async setHostAgentColor(hostId: string, agentId: string, color: string): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.setAgentColor(agentId, color));
    await this.refreshHostAgents(hostId);
  }

  async setHostAgentStartMode(hostId: string, agentId: string, mode: string | null): Promise<void> {
    const startModes: Record<string, string | null> = {};
    startModes[agentId] = mode;
    await this.updateHostSettingsPatch(hostId, { startModes });
  }

  async addHostAgent(hostId: string, harnessId: string, name: string, folder?: string): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.addAgent(harnessId, name, folder ?? null));
    await this.refreshHostAgents(hostId).catch((): void => {});
  }

  async installHostAgentMethod(hostId: string, agentId: string, methodId?: string): Promise<void> {
    const client = this.requireHostClient(hostId);
    const cachedStatus = findLiveAgentStatus(this.allAgentsByHost[hostId], agentId);
    const richList = this.hostRichAgentsByHost[hostId] ?? [];
    let cachedRich: RichAgentStatus | undefined = undefined;
    for (let i = 0; i < richList.length; i++) {
      if (richList[i].id === agentId) {
        cachedRich = richList[i];
        break;
      }
    }
    const wasUninstalled = cachedStatus?.uninstalled === true || cachedRich?.uninstalled === true;
    let current: LiveAgentStatus | undefined = cachedStatus;
    let needsInstall = true;

    if (wasUninstalled) {
      const takeBackKey = harnessKeyForAgent(agentId, cachedStatus, cachedRich);
      await client.call(client.wire.updateHostSettings(takeBackHarnessPatch(takeBackKey)));
      const checkedRes = await client.call(client.wire.checkAgents(agentId));
      current = findLiveAgentStatus(checkedRes.allAgents, agentId);
      if (current === undefined || current.uninstalled || current.taskState === 'running' || current.state === 'installing') {
        await this.refreshHostAgents(hostId).catch((): void => {});
        return;
      }
      needsInstall = needsInstallAfterTakeBack(current);
    }

    if (needsInstall) {
      await client.call(client.wire.installAgentMethod(agentId, methodId));
      const checkedRes = await client.call(client.wire.checkAgents(agentId));
      current = findLiveAgentStatus(checkedRes.allAgents, agentId);
    }

    if (current !== undefined && shouldRegisterInstalledAgent(current)) {
      const harnessKey = harnessKeyForAgent(agentId, current, cachedRich);
      await client.call(client.wire.updateHostSettings(addAgentsPatch(harnessKey)));
    }
    await this.refreshHostAgents(hostId).catch((): void => {});
  }

  async reinstallHostAgent(hostId: string, agentId: string): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.reinstallAgent(agentId));
    await this.refreshHostAgents(hostId).catch((): void => {});
  }

  async uninstallHostAgent(
    hostId: string,
    agentId: string,
    removeProgram: boolean = false,
  ): Promise<string | undefined> {
    const client = this.requireHostClient(hostId);
    const current = this.hostWriteGuard(hostId);
    const allAgents = this.allAgentsByHost[hostId] ?? [];
    const status = findLiveAgentStatus(allAgents, agentId);
    const harnessId = this.hostRichAgent(hostId, agentId)?.harnessId ?? harnessKeyForAgent(agentId, status);
    // Keep all three writes on the connection and account that confirmed the uninstall.
    const ops: HostHarnessUninstallOps = {
      uninstall: async (id: string, removeCli: boolean): Promise<string | undefined> => {
        const res = await client.call(client.wire.uninstallAgent(id, removeCli), undefined, current, 'noReplay');
        return res.agentUninstallError;
      },
      removeAgent: async (id: string): Promise<void> => {
        await client.call(client.wire.removeCustomAgent(id), undefined, current, 'noReplay');
      },
      markUninstalled: async (id: string): Promise<void> => {
        const entry: HostSettingsAgentPatch = { uninstalled: true, enabled: false };
        const agents = recordSet<HostSettingsAgentPatch>({}, id, entry);
        await client.call(client.wire.updateHostSettings({ agents }), undefined, current, 'noReplay');
      },
    };
    try {
      return await runHostHarnessUninstall(harnessId, allAgents, ops, removeProgram);
    } finally {
      if (current()) await this.refreshHostAgents(hostId);
    }
  }

  async updateHostAgentCli(hostId: string, agentId: string): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.updateAgentCli(agentId));
    await this.refreshHostAgents(hostId).catch((): void => {});
  }

  agentUpdates(): AgentUpdates {
    if (!this.fleetAgents) {
      this.fleetAgents = new AgentUpdates(this, (): string => {
        if (!this.foreground || this.isAppLocked()) return '';
        return JSON.stringify([this.workflowOwner(), accountSession.sessionGeneration, securityLock.lockCount,
          this.updateForegroundEpoch]);
      }, (): void => { this.hostAdminRevision++; });
    }
    return this.fleetAgents;
  }

  async updateHostAgent(hostId: string, agentId: string, current?: () => boolean): Promise<void> {
    const client = this.requireHostClient(hostId);
    const agent = this.hostRichAgents(hostId).find((a: RichAgentStatus): boolean => a.id === agentId);
    try {
      const request = agent?.updateRoute === 'cli' ? client.wire.updateAgentCli(agentId) : client.wire.updateAgent(agentId);
      if (current) await client.call(request, undefined, (resending?: boolean): boolean => !resending && current());
      else await client.call(request);
    } catch (error) {
      if (current) throw error as Error;
      const reason = (error as Error).message;
      if (reason.length > 0) this.showToast(reason, '', undefined, 'alert');
    } finally {
      if (!current || this.clients.get(hostId) === client) {
        await this.refreshHostAgents(hostId).catch((): void => {});
      }
    }
  }

  async retryHostAgent(hostId: string, agentId: string): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.retryAgent(agentId));
    await this.refreshHostAgents(hostId).catch((): void => {});
  }

  async cancelHostAgentTask(hostId: string, agentId: string): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.cancelAgentTask(agentId));
    await this.refreshHostAgents(hostId).catch((): void => {});
  }

  async skipHostAgentUpdate(hostId: string, agentId: string): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.skipAgentUpdate(agentId));
    await this.refreshHostAgents(hostId).catch((): void => {});
  }

  async unskipHostAgentUpdate(hostId: string, agentId: string): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.unskipAgentUpdate(agentId));
    await this.refreshHostAgents(hostId).catch((): void => {});
  }

  async authenticateHostAgent(hostId: string, agentId: string, methodId: string, signInId: string): Promise<void> {
    const client = this.requireHostClient(hostId);
    try {
      await client.call(client.wire.authenticateAgent(agentId, methodId, signInId));
    } catch (err) {
      if (err instanceof HostCallError) {
        throw new CodexSignInTransportError(err.code, err.message);
      }
      throw err instanceof Error ? err : new Error('Sign-in failed');
    }
  }

  async cancelHostAgentSignIn(hostId: string, agentId: string, signInId: string): Promise<void> {
    const client = this.clients.get(hostId);
    if (client === undefined) return;
    // Clear the local pending authenticate RPC immediately so it cannot linger in HostSessions
    // when offline/reconnecting, on older hosts without agents.cancelSignIn, or race with a retry.
    client.cancelCalls('agents.authenticate');
    if (!this.hostOnline(hostId)) return;
    await client.call(client.wire.cancelAgentSignIn(agentId, signInId));
  }

  async logoutHostAgent(hostId: string, agentId: string): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.logoutAgent(agentId));
    await this.refreshHostAgents(hostId).catch((): void => {});
  }

  async saveUsageSubscription(key: string, change: SubscriptionChange,
    retry?: UsageLimitsPlace[]): Promise<UsageLimitsPlace[]> {
    if (!SUBSCRIPTION_DATES) throw new Error('Subscription unavailable');
    return this.ensureUsageLimitsFeed().saveSubscription(key, change,
      async (hostId: string, agentId: string, patch: SubscriptionChange): Promise<void> => {
        const client = this.requireHostClient(hostId);
        await client.call(client.wire.setAgentSubscription(agentId, patch));
        if (this.clients.get(hostId) === client) await this.refreshHostAgents(hostId);
      }, retry);
  }

  async refreshHostAgentAccount(hostId: string, agentId: string): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.refreshAgentAccount(agentId));
    await this.refreshHostAgents(hostId).catch((): void => {});
  }

  async setHostAgentApiKey(hostId: string, agentId: string, key: string, providerId?: string): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(providerId !== undefined
      ? client.wire.setAgentProviderKey(agentId, providerId, key)
      : client.wire.setAgentApiKey(agentId, key));
    await this.refreshHostAgents(hostId).catch((): void => {});
  }

  async clearHostAgentApiKey(hostId: string, agentId: string): Promise<void> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.clearAgentApiKey(agentId));
    await this.refreshHostAgents(hostId).catch((): void => {});
  }

  async fetchHostLightAgents(hostId: string): Promise<LightAgentChoice[]> {
    const client = this.requireHostClient(hostId);
    const res = await client.call(client.wire.lightAgents());
    return res.lightAgents ?? [];
  }

  async fetchHostClaudeSettings(hostId: string, agentId: string): Promise<ClaudeSettings | undefined> {
    const client = this.requireHostClient(hostId);
    const res = await client.call(client.wire.claudeSettings(agentId));
    return res.claudeSettings;
  }

  /** Undefined for Claude Code's own choice; answers with the settings as they are then. */
  async setHostPromptCacheTtl(hostId: string, agentId: string, value?: string): Promise<ClaudeSettings | undefined> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.setPromptCacheTtl(agentId, value ?? null));
    return this.fetchHostClaudeSettings(hostId, agentId);
  }

  async fetchHostAutoCompact(hostId: string, agentId: string): Promise<AutoCompactSettings | undefined> {
    const client = this.requireHostClient(hostId);
    const res = await client.call(client.wire.autoCompactSettings(agentId));
    return res.autoCompactSettings;
  }

  /** Answers with the settings as they are then. */
  async setHostAutoCompact(hostId: string, agentId: string, model?: string, value?: number): Promise<AutoCompactSettings | undefined> {
    const client = this.requireHostClient(hostId);
    await client.call(client.wire.setAutoCompact(agentId, model ?? null, value ?? null));
    return this.fetchHostAutoCompact(hostId, agentId);
  }

  // =====================================================================  // HM-7 Pillar 1: Media Read & Availability Probing (`media.read`)
  // =====================================================================
  async readMediaFile(
    hostId: string,
    projectPath: string,
    path: string,
    sessionId?: string,
    offset?: number,
    length?: number,
  ): Promise<MediaReadResult> {
    const rawSid = sessionId !== undefined ? rawSessionIdOf(sessionId) : undefined;
    return readMediaWithFallback(
      async (params: MediaReadParams): Promise<MediaReadResult> => {
        const raw = await this.requestHost(hostId, 'media.read', params as Object);
        return parseMediaReadResult(raw);
      },
      projectPath,
      path,
      rawSid,
      offset,
      length,
    );
  }

  async readHostRawFile(
    hostId: string,
    path: string,
    projectPath: string,
    offset?: number,
    length?: number,
  ): Promise<RawFileChunkReadResult> {
    const params: RawFileReadWireParams = { path };
    if (projectPath.length > 0) params.projectPath = projectPath;
    if (offset !== undefined && Number.isFinite(offset) && offset >= 0) params.offset = Math.floor(offset);
    if (length !== undefined && Number.isFinite(length) && length >= 0) params.length = Math.floor(length);
    const raw = await this.requestHost(hostId, 'file.read', params as Object);
    return parseRawFileChunkReadResult(raw);
  }

  private ensureReplyGalleryCache(): ReplyGalleryCache {
    if (this.replyGalleryCache === null) {
      this.replyGalleryCache = new ReplyGalleryCache(
        (hostId: string, projectPath: string, path: string, sessionId?: string): Promise<MediaReadResult> =>
          this.readMediaFile(hostId, projectPath, path, sessionId),
        (svgText: string): Promise<string> => svgToPngDataUrl(svgText),
      );
    }
    return this.replyGalleryCache;
  }

  galleryLoaderFor(hostId: string, projectPath: string, sessionId?: string): ReplyGalleryLoader | undefined {
    if (hostId.length === 0) return undefined;
    return this.ensureReplyGalleryCache().loaderFor(hostId, projectPath, sessionId);
  }

  peekGalleryImage(
    hostId: string,
    projectPath: string,
    path: string,
    sessionId?: string,
  ): LoadedGalleryImage | undefined {
    if (this.replyGalleryCache === null || hostId.length === 0) return undefined;
    return this.replyGalleryCache.peek(hostId, projectPath, path, sessionId);
  }

  async probeMediaAvailability(
    hostId: string,
    projectPath: string,
    path: string,
    sessionId: string | undefined,
    canonicalKey: string,
  ): Promise<MediaAvailability> {
    if (this.mediaAvailability === null) this.mediaAvailability = new MediaAvailabilityCache();
    const cached = this.mediaAvailability.get(hostId, canonicalKey);
    if (cached !== undefined) return cached;
    try {
      const res = await this.readMediaFile(hostId, projectPath, path, sessionId, 0, 0);
      const state: MediaAvailability = res.kind === 'granted'
        ? 'available'
        : (res.kind === 'not_found' || res.kind === 'forbidden' ? 'gone' : 'available');
      this.mediaAvailability.set(hostId, canonicalKey, state);
      return state;
    } catch {
      return 'available';
    }
  }

  // =====================================================================  // HM-7 Pillar 2: Git & Files Write Actions (`git.*` & `files.*`)
  // =====================================================================
  gitDraftOwner(hostId: string): string {
    // Like pending attachments, text can survive a connection change but not a new pairing or account.
    const account = accountSession.state;
    if (account.status === 'loading' || (account.status === 'signedIn' && !account.reading?.account.id)) return '';
    return JSON.stringify([currentHostStorageScope(), this.attachmentOwner(hostId)]);
  }

  async gitFullStatus(hostId: string, projectPath: string): Promise<GitRepoStatus> {
    const raw = await this.requestHost(hostId, 'git.status', buildGitProjectPathParams(projectPath));
    const parsed = parseGitRepoStatus(raw);
    if (parsed === null) throw new Error('Invalid git status');
    return parsed;
  }

  async gitTools(hostId: string): Promise<GitToolsInfo> {
    const raw = await this.requestHost(hostId, 'git.tools', null);
    return parseGitToolsInfo(raw);
  }

  async gitChangesDetailed(hostId: string, projectPath: string, current?: () => boolean): Promise<GitChangedFileItem[]> {
    const raw = await this.requestHost(hostId, 'git.changes', buildGitProjectPathParams(projectPath), undefined, current);
    return parseGitChangedFiles(raw);
  }

  async listGitBranches(hostId: string, projectPath: string): Promise<BranchList> {
    const client = this.requireHostClient(hostId);
    const res = await client.call(client.wire.gitBranches(projectPath));
    return res.branchList ?? { branches: [], remoteBranches: [], remotes: [] };
  }

  async gitCurrentPullRequest(hostId: string, projectPath: string): Promise<GitPullRequestFull | null> {
    const raw = await this.requestHost(hostId, 'git.currentPullRequest', buildGitProjectPathParams(projectPath));
    return parseGitPullRequestFull(raw);
  }

  async gitCommitDetails(hostId: string, projectPath: string, oid: string): Promise<GitCommitDetails | null> {
    const raw = await this.requestHost(hostId, 'git.commit', buildGitCommitDetailsParams(projectPath, oid));
    return parseGitCommitDetails(raw);
  }

  async gitDraftCommitMessage(hostId: string, projectPath: string, paths: string[]): Promise<string | null> {
    const raw = await this.requestHost(hostId, 'git.commitMessage', buildGitCommitMessageParams(projectPath, paths));
    return parseGitCommitMessage(raw);
  }

  private async gitWrite(hostId: string, method: string, params: Object, current?: () => boolean): Promise<Object | null> {
    if (!current) return this.requestHost(hostId, method, params);
    const allowed = this.hostWriteGuard(hostId);
    const canSend = (): boolean => current() && allowed();
    if (!canSend()) throw new Error('offline');
    return this.requestHost(hostId, method, params, undefined, canSend, 'noReplay');
  }

  async gitCommitChanges(hostId: string, projectPath: string, message: string, paths: string[],
    current?: () => boolean): Promise<GitOperationResult> {
    const raw = await this.gitWrite(hostId, 'git.commitChanges', buildGitCommitChangesParams(projectPath, message, paths), current);
    const parsed = parseGitOperationResult(raw);
    if (parsed === null) throw new Error('Invalid git commit response');
    return parsed;
  }

  async gitDiscardChanges(hostId: string, projectPath: string, paths: string[],
    current?: () => boolean): Promise<GitOperationResult> {
    const raw = await this.gitWrite(hostId, 'git.discardChanges', buildGitDiscardChangesParams(projectPath, paths), current);
    const parsed = parseGitOperationResult(raw);
    if (parsed === null) throw new Error('Invalid git discard response');
    return parsed;
  }

  async gitFetch(hostId: string, projectPath: string,
    current?: () => boolean): Promise<GitOperationResult> {
    const raw = await this.gitWrite(hostId, 'git.fetch', buildGitProjectPathParams(projectPath), current);
    const parsed = parseGitOperationResult(raw);
    if (parsed === null) throw new Error('Invalid git fetch response');
    return parsed;
  }

  async gitPull(hostId: string, projectPath: string,
    current?: () => boolean): Promise<GitOperationResult> {
    const raw = await this.gitWrite(hostId, 'git.pull', buildGitProjectPathParams(projectPath), current);
    const parsed = parseGitOperationResult(raw);
    if (parsed === null) throw new Error('Invalid git pull response');
    return parsed;
  }

  async gitPush(hostId: string, projectPath: string, remote: string, branch: string, tags?: string[],
    current?: () => boolean): Promise<GitOperationResult> {
    const raw = await this.gitWrite(hostId, 'git.push', buildGitPushParams(projectPath, remote, branch, tags), current);
    const parsed = parseGitOperationResult(raw);
    if (parsed === null) throw new Error('Invalid git push response');
    return parsed;
  }

  async gitSwitchBranch(hostId: string, projectPath: string, branch: string, create: boolean,
    current?: () => boolean): Promise<GitOperationResult> {
    const raw = await this.gitWrite(hostId, 'git.switchBranch', buildGitSwitchBranchParams(projectPath, branch, create), current);
    const parsed = parseGitOperationResult(raw);
    if (parsed === null) throw new Error('Invalid git switch branch response');
    return parsed;
  }

  async gitPublishBranch(hostId: string, projectPath: string, remote: string, tags?: string[],
    current?: () => boolean): Promise<GitOperationResult> {
    const raw = await this.gitWrite(hostId, 'git.publishBranch', buildGitPublishBranchParams(projectPath, remote, tags), current);
    const parsed = parseGitOperationResult(raw);
    if (parsed === null) throw new Error('Invalid git publish branch response');
    return parsed;
  }

  async gitPublishRepo(hostId: string, projectPath: string, name: string, visibility: 'private' | 'public',
    current?: () => boolean): Promise<GitOperationResult> {
    const raw = await this.gitWrite(hostId, 'git.publish', buildGitPublishRepoParams(projectPath, name, visibility), current);
    const parsed = parseGitOperationResult(raw);
    if (parsed === null) throw new Error('Invalid git publish response');
    return parsed;
  }

  async gitPullRequestDraft(hostId: string, projectPath: string, base: string): Promise<GitPullRequestDraft | null> {
    const raw = await this.requestHost(hostId, 'git.pullRequestDraft', buildGitPullRequestDraftParams(projectPath, base));
    return parseGitPullRequestDraft(raw);
  }

  async gitCreatePullRequest(
    hostId: string,
    projectPath: string,
    title: string,
    body: string,
    base: string,
    draft: boolean,
    current?: () => boolean,
  ): Promise<GitPullRequestFull> {
    const raw = await this.gitWrite(
      hostId,
      'git.createPullRequest',
      buildGitCreatePullRequestParams(projectPath, title, body, base, draft),
      current,
    );
    const parsed = parseGitPullRequestFull(raw);
    if (parsed === null) throw new Error('Invalid pull request response');
    return parsed;
  }

  async filesCreate(hostId: string, projectPath: string, path: string, kind: 'file' | 'folder'): Promise<void> {
    await this.requestHost(hostId, 'files.create', buildFilesCreateParams(projectPath, path, kind));
  }

  async filesRename(hostId: string, projectPath: string, from: string, to: string,
    confirm?: ConfirmDrafts): Promise<boolean> {
    const change = this.fileDrafts?.scope(hostId, projectPath).change([from]);
    if (change !== undefined && change.items.length > 0 &&
        (!confirm || !await confirm(change.items) || !change.current())) return false;
    await this.requestHost(hostId, 'files.rename', buildFilesRenameParams(projectPath, from, to));
    change?.finish();
    return true;
  }

  async filesCopy(hostId: string, projectPath: string, paths: string[], folder: string): Promise<string[]> {
    const raw = await this.requestHost(hostId, 'files.copy', buildFilesCopyParams(projectPath, paths, folder));
    return parseFilesCopyResult(raw);
  }

  async filesDelete(hostId: string, projectPath: string, paths: string[], permanently: boolean = false,
    confirm?: ConfirmDrafts): Promise<boolean> {
    const change = this.fileDrafts?.scope(hostId, projectPath).change(paths);
    if (change !== undefined && change.items.length > 0 &&
        (!confirm || !await confirm(change.items) || !change.current())) return false;
    await this.requestHost(hostId, 'files.delete', buildFilesDeleteParams(projectPath, paths, permanently));
    change?.finish();
    return true;
  }

  // =====================================================================  // HM-7 Pillar 3: Artifacts Collaboration, Versions, Export, Runtime & Sharing
  // =====================================================================
  async watchArtifact(hostId: string, artifactId: string): Promise<void> {
    await this.requestHost(hostId, 'artifacts.watch', buildArtifactIdParams(artifactId));
  }

  async unwatchArtifact(hostId: string, artifactId: string): Promise<void> {
    await this.requestHost(hostId, 'artifacts.unwatch', buildArtifactIdParams(artifactId));
  }

  async listArtifactVersions(
    hostId: string,
    artifactId: string,
    proxy?: ArtifactProxyScope,
  ): Promise<ArtifactVersionSummary[]> {
    const effectiveProxy = proxy !== undefined && this.hostSupportsPersonalAgent(hostId) ? proxy : undefined;
    const raw = await this.requestHost(hostId, 'artifacts.versions', buildArtifactVersionsParams(artifactId, effectiveProxy));
    return parseArtifactVersions(raw);
  }

  async restoreArtifactVersion(hostId: string, artifactId: string, version: number, baseVersion: number): Promise<number> {
    const raw = await this.requestHost(
      hostId,
      'artifacts.restoreVersion',
      buildArtifactRestoreVersionParams(artifactId, version, baseVersion),
    );
    const restored = parseArtifactRestoredVersion(raw, baseVersion + 1);
    void this.refreshArtifacts(hostId);
    return restored;
  }

  async readArtifactCommentsFull(hostId: string, artifactId: string): Promise<ArtifactCommentThreadFull[]> {
    const raw = await this.requestHost(hostId, 'artifacts.comments', buildArtifactIdParams(artifactId));
    return parseArtifactCommentThreadsFull(raw);
  }

  async createArtifactComment(
    hostId: string,
    artifactId: string,
    anchor: ArtifactCommentAnchor,
    body: string,
  ): Promise<ArtifactCommentThreadFull | null> {
    const raw = await this.requestHost(hostId, 'artifacts.comment', buildArtifactCommentParams(artifactId, anchor, body));
    return parseArtifactCommentThreadFull(raw);
  }

  async replyArtifactComment(hostId: string, artifactId: string, threadId: string, body: string): Promise<void> {
    await this.requestHost(hostId, 'artifacts.reply', buildArtifactReplyParams(artifactId, threadId, body));
  }

  async resolveArtifactComment(hostId: string, artifactId: string, threadId: string, resolved: boolean): Promise<void> {
    await this.requestHost(hostId, 'artifacts.resolve', buildArtifactResolveParams(artifactId, threadId, resolved));
  }

  async printArtifactPdf(hostId: string, artifactId: string, version: number): Promise<string | null> {
    const raw = await this.requestHost(hostId, 'artifacts.printPdf', buildArtifactPrintPdfParams(artifactId, version));
    return parseArtifactPrintPdfResult(raw);
  }

  async exportArtifact(
    hostId: string,
    artifactId: string,
    version: number,
    format: ArtifactExportFormat,
    proxy?: ArtifactProxyScope,
  ): Promise<ArtifactExportResult | null> {
    const effectiveProxy = proxy !== undefined && this.hostSupportsPersonalAgent(hostId) ? proxy : undefined;
    const raw = await this.requestHost(hostId, 'artifacts.export', buildArtifactExportParams(artifactId, version, format, effectiveProxy));
    return parseArtifactExportResult(raw);
  }

  async openArtifactFrame(hostId: string, artifactId: string): Promise<string | null> {
    const raw = await this.requestHost(hostId, 'artifacts.openFrame', buildArtifactOpenFrameParams(artifactId));
    return parseArtifactOpenFrameResult(raw);
  }

  async closeArtifactFrame(hostId: string, path: string): Promise<void> {
    await this.requestHost(hostId, 'artifacts.closeFrame', buildArtifactCloseFrameParams(path));
  }

  async callArtifactFrameRuntime(hostId: string, path: string, message: Object, stream?: string): Promise<Object | null> {
    return this.requestHost(hostId, 'artifacts.frameRuntime', buildArtifactFrameRuntimeParams(path, message, stream));
  }

  async answerArtifactConsent(hostId: string, requestId: string, allow: boolean, current?: () => boolean): Promise<void> {
    await this.requestHost(hostId, 'artifacts.consent', buildArtifactConsentAnswerParams(requestId, allow),
      undefined, allow ? current : undefined);
  }

  async listArtifactConsents(hostId: string): Promise<ArtifactConsent[]> {
    const raw = await this.requestHost(hostId, 'artifacts.consents', null);
    return parseArtifactConsents(raw);
  }

  async revokeArtifactConsent(hostId: string, artifactId: string): Promise<void> {
    await this.requestHost(hostId, 'artifacts.revokeConsent', buildArtifactIdParams(artifactId));
  }

  async fetchSharingStatus(hostId: string): Promise<SharingStatus | null> {
    const client = this.requireHostClient(hostId);
    const res = await client.call(client.wire.sharingStatus());
    return res.sharingStatus ?? null;
  }

  async sharingPublishArtifact(
    hostId: string,
    artifactId: string,
    version: number,
    target: 'kettu' | 'cloudflare',
    access: 'private' | 'code' | 'public',
  ): Promise<void> {
    await this.requestHost(hostId, 'sharing.publish', buildSharingPublishParams(artifactId, version, target, access));
  }

  async sharingUpdateVersion(hostId: string, artifactId: string, version: number): Promise<void> {
    await this.requestHost(hostId, 'sharing.update', buildSharingUpdateParams(artifactId, version));
  }

  async sharingSetAccess(hostId: string, artifactId: string, access: 'private' | 'code' | 'public'): Promise<void> {
    await this.requestHost(hostId, 'sharing.setAccess', buildSharingSetAccessParams(artifactId, access));
  }

  async sharingNewCode(hostId: string, artifactId: string): Promise<void> {
    await this.requestHost(hostId, 'sharing.newCode', buildSharingNewCodeParams(artifactId));
  }

  async unpublishArtifact(hostId: string, artifactId: string): Promise<void> {
    await this.unpublishHostArtifact(hostId, artifactId);
  }

  // =====================================================================  // HM-7 Pillar 4: Interactive VT100 Terminal (`terminals.*`) & Mobile Devices (`devices.*`)
  // =====================================================================
  async terminalHomeFolder(hostId: string): Promise<string | undefined> {
    const client = this.clients.get(hostId);
    if (!client || !this.hostOnline(hostId)) return undefined;
    try {
      return (await client.call(client.wire.fsRoots())).homeFolder;
    } catch {
      return undefined;
    }
  }

  async listTerminalsFull(hostId: string, projectPath?: string): Promise<TerminalInfoFull[]> {
    const raw = await this.requestHost(hostId, 'terminals.list', buildTerminalsListParams(projectPath));
    return parseTerminalInfoList(raw);
  }

  private async requestTerminalWrite(hostId: string, method: string, params: Object,
    canSend: () => boolean): Promise<Object | null> {
    // Older links also cancel requests that never got past the first-send check.
    let started = false;
    try {
      return await this.requestHost(hostId, method, params, undefined, (): boolean => {
        started = this.foreground && !this.isAppLocked() && this.hostOnline(hostId) &&
          this.hostById(hostId)?.terminalAllowed === true && canSend();
        return started;
      });
    } catch (err) {
      if (!started && err instanceof Error && !(err instanceof HostCallError) && err.message === 'Request cancelled') {
        throw new Error('offline');
      }
      throw err instanceof Error ? err : new Error(String(err));
    }
  }

  async terminalCreate(
    hostId: string,
    projectPath: string,
    cols: number,
    rows: number,
    sessionId: string | undefined,
    canSend: () => boolean,
    folder?: string,
    commandText?: string,
    commandRun: boolean = false,
  ): Promise<TerminalInfoFull | null> {
    const raw = await this.requestTerminalWrite(hostId, 'terminals.create',
      buildTerminalsCreateParams(projectPath, cols, rows, sessionId, folder, commandText, commandRun), canSend);
    return parseTerminalInfoFull(raw);
  }

  /** The output so far; what the terminal prints after `answering` is told is not in it. */
  async terminalAttach(hostId: string, terminalId: string, answering?: () => void): Promise<string> {
    const raw = await this.requestHost(hostId, 'terminals.attach', buildTerminalsAttachParams(terminalId),
      undefined, undefined, undefined, answering);
    return parseTerminalAttachReplay(raw);
  }

  async terminalInput(hostId: string, terminalId: string, data: string, canSend: () => boolean): Promise<void> {
    await this.requestTerminalWrite(hostId, 'terminals.input', buildTerminalsInputParams(terminalId, data), canSend);
  }

  async terminalResize(hostId: string, terminalId: string, cols: number, rows: number,
    current: () => boolean): Promise<void> {
    await this.requestHost(hostId, 'terminals.resize', buildTerminalsResizeParams(terminalId, cols, rows), undefined, current);
  }

  async terminalAck(hostId: string, terminalId: string, chars: number): Promise<void> {
    await this.requestHost(hostId, 'terminals.ack', buildTerminalsAckParams(terminalId, chars));
  }

  async terminalKill(hostId: string, terminalId: string): Promise<void> {
    await this.requestHost(hostId, 'terminals.kill', buildTerminalsIdParams(terminalId));
  }

  async terminalRename(hostId: string, terminalId: string, name: string): Promise<TerminalInfoFull | null> {
    const raw = await this.requestHost(hostId, 'terminals.rename', buildTerminalsRenameParams(terminalId, name));
    return parseTerminalInfoFull(raw);
  }

  async terminalRestart(hostId: string, terminalId: string): Promise<TerminalInfoFull | null> {
    const raw = await this.requestHost(hostId, 'terminals.restart', buildTerminalsIdParams(terminalId));
    return parseTerminalInfoFull(raw);
  }

  async terminalTakeOver(hostId: string, terminalId: string): Promise<void> {
    await this.requestHost(hostId, 'terminals.takeOver', buildTerminalsIdParams(terminalId));
  }

  async terminalHandBack(hostId: string, terminalId: string): Promise<void> {
    await this.requestHost(hostId, 'terminals.handBack', buildTerminalsIdParams(terminalId));
  }

  async runSessionCommand(hostId: string, sessionId: string, command: string, notify: boolean): Promise<void> {
    await this.requestHost(hostId, 'sessions.runCommand', buildRunCommandParams(rawSessionIdOf(sessionId), command, notify));
  }

  async listMobileDevicesFull(hostId: string): Promise<MobileDeviceInfo[]> {
    const raw = await this.requestHost(hostId, 'devices.list', null);
    return parseMobileDeviceList(raw);
  }

  async fetchDevicesEnvironment(hostId: string): Promise<MobileDeviceEnvironment> {
    const raw = await this.requestHost(hostId, 'devices.environment', null);
    return parseMobileDeviceEnvironment(raw);
  }

  async listAllowedDevices(hostId: string): Promise<string[]> {
    const raw = await this.requestHost(hostId, 'devices.allowed', null);
    return parseMobileDeviceAllowed(raw);
  }

  async forgetAllowedDevice(hostId: string, deviceId: string): Promise<void> {
    await this.requestHost(hostId, 'devices.forget', buildDeviceForgetParams(deviceId));
  }

  // Capture the host and lock count at the tap, before waiting for device discovery.
  deviceActionGuard(hostId: string): () => boolean {
    if (!this.clients.has(hostId) || !this.desktopReachable(hostId)) return (): boolean => false;
    const allowed = this.hostWriteGuard(hostId);
    return (): boolean => {
      const state = securityLock.snapshot();
      return state.loaded && !state.locked && !state.authenticating && allowed();
    };
  }

  async deviceOpen(hostId: string, deviceId: string, sessionId: string,
    current: () => boolean): Promise<MobileDeviceInfo | null> {
    const raw = await this.requestHost(hostId, 'devices.open', buildDeviceSessionParams(deviceId, rawSessionIdOf(sessionId)),
      undefined, current, 'noReplay');
    return parseMobileDeviceInfo(raw);
  }

  async deviceClose(hostId: string, deviceId: string, sessionId: string, shutdown: boolean): Promise<void> {
    await this.requestHost(hostId, 'devices.close', buildDeviceCloseParams(deviceId, rawSessionIdOf(sessionId), shutdown));
  }

  async deviceWatch(hostId: string, deviceId: string, sessionId: string): Promise<MobileDeviceScreen | null> {
    const raw = await this.requestHost(hostId, 'devices.watch', buildDeviceSessionParams(deviceId, rawSessionIdOf(sessionId)));
    return parseMobileDeviceScreen(raw);
  }

  async deviceUnwatch(hostId: string, deviceId: string, sessionId: string): Promise<void> {
    await this.requestHost(hostId, 'devices.unwatch', buildDeviceSessionParams(deviceId, rawSessionIdOf(sessionId)));
  }

  async deviceFrame(hostId: string, deviceId: string, sessionId: string): Promise<MobileDeviceChrome | null> {
    const raw = await this.requestHost(hostId, 'devices.frame', buildDeviceSessionParams(deviceId, rawSessionIdOf(sessionId)));
    return parseMobileDeviceChrome(raw);
  }

  async deviceAck(hostId: string, deviceId: string, sessionId: string, seq: number): Promise<void> {
    await this.requestHost(hostId, 'devices.ack', buildDeviceAckParams(deviceId, rawSessionIdOf(sessionId), seq));
  }

  async deviceSendInput(hostId: string, deviceId: string, sessionId: string, input: MobileDeviceInput): Promise<void> {
    await this.requestHost(hostId, 'devices.input', buildDeviceInputParams(deviceId, rawSessionIdOf(sessionId), input));
  }

  async deviceScreenshot(hostId: string, deviceId: string, sessionId: string): Promise<string | null> {
    const raw = await this.requestHost(hostId, 'devices.screenshot', buildDeviceSessionParams(deviceId, rawSessionIdOf(sessionId)));
    return parseMobileDeviceScreenshot(raw);
  }

  async deviceHandBack(hostId: string, deviceId: string, sessionId: string, current: () => boolean): Promise<void> {
    await this.requestHost(hostId, 'devices.handBack', buildDeviceSessionParams(deviceId, rawSessionIdOf(sessionId)),
      undefined, current, 'noReplay');
  }

  async deviceStopAgent(hostId: string, deviceId: string, sessionId: string, current: () => boolean): Promise<void> {
    await this.requestHost(hostId, 'devices.stopAgent', buildDeviceSessionParams(deviceId, rawSessionIdOf(sessionId)),
      undefined, current, 'noReplay');
  }

  async deviceAppearance(hostId: string, deviceId: string, sessionId: string): Promise<MobileDeviceAppearance | null> {
    const raw = await this.requestHost(hostId, 'devices.appearance', buildDeviceSessionParams(deviceId, rawSessionIdOf(sessionId)));
    return parseMobileDeviceAppearance(raw);
  }

  async deviceSetAppearance(
    hostId: string,
    deviceId: string,
    sessionId: string,
    appearance: MobileDeviceAppearance,
  ): Promise<void> {
    await this.requestHost(
      hostId,
      'devices.setAppearance',
      buildDeviceSetAppearanceParams(deviceId, rawSessionIdOf(sessionId), appearance),
    );
  }

  // =====================================================================  // HM-7 Pillar 5: Full MCP Library, Inspector, Tool-Diff Review, Terminal Sync & OAuth
  // =====================================================================
  async fetchMcpStatus(hostId: string): Promise<McpStatusResult> {
    const raw = await this.requestHost(hostId, 'mcp.status', null);
    return parseMcpStatus(raw);
  }

  async fetchMcpLibraryServers(hostId: string): Promise<McpLibraryServer[]> {
    const raw = await this.requestHost(hostId, 'settings.get', null);
    return parseMcpLibraryServersFromSettings(raw);
  }

  private async legacyMcpList(hostId: string): Promise<McpLibraryServer[]> {
    const rows = mcpInstallServers(await this.requestHost(hostId, 'settings.get'));
    if (!rows) throw new Error(marketLinkNotice('failed', this.effectiveAppLanguage()));
    return rows;
  }

  async putMcpLibraryServers(hostId: string, servers: McpLibraryServer[],
    edit?: (fresh: McpLibraryServer) => boolean): Promise<void> {
    try {
      await this.requestHost(hostId, 'settings.update', buildMcpEditPutParams(servers));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isUnsupportedTerminalSettingError(msg) || !msg.includes('marketplace.mcpEdit')) {
        throw (err instanceof Error ? err : new Error(msg));
      }
      const rows = await this.legacyMcpList(hostId);
      const entries = rows.map((row: McpLibraryServer): Object => row.raw as Object);
      for (const change of servers) {
        const index = rows.findIndex((row: McpLibraryServer): boolean => row.id === change.id);
        if (index < 0) throw new Error(marketLinkNotice('gone', this.effectiveAppLanguage()));
        const fresh = rows[index];
        // The installed list changes only the switch. Details can reapply a more specific edit.
        if (!edit) fresh.on = change.on;
        else if (!edit(fresh)) throw new Error(marketControls(this.effectiveAppLanguage()).restoreChanged);
        entries[index] = legacyMcpEntry(fresh);
      }
      await this.requestHost(hostId, 'settings.update', buildRawLegacyMcpFullPatchParams(entries));
    }
  }

  async removeMcpLibraryServer(hostId: string, serverId: string): Promise<void> {
    try {
      await this.requestHost(hostId, 'settings.update', buildMcpEditRemoveParams([serverId]));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes('marketplace.mcpEdit')) throw (err instanceof Error ? err : new Error(msg));
      const rows = await this.legacyMcpList(hostId);
      const remaining = rows.filter((row: McpLibraryServer): boolean => row.id !== serverId);
      if (remaining.length === rows.length) return;
      await this.requestHost(hostId, 'settings.update',
        buildRawLegacyMcpFullPatchParams(remaining.map((row: McpLibraryServer): Object => row.raw as Object)));
    }
  }

  async discoverMcp(hostId: string): Promise<McpDiscoveryResult> {
    const raw = await this.requestHost(hostId, 'market.discoverMcp', null);
    return parseMcpDiscoveryResult(raw);
  }

  async dismissMcpNotice(hostId: string, notice: string): Promise<void> {
    await this.requestHost(hostId, 'market.dismissMcpNotice', buildMcpNoticeParams(notice));
  }

  async importMcp(hostId: string, choices: McpImportChoice[]): Promise<void> {
    await this.requestHost(hostId, 'market.importMcp', buildMcpImportChoicesParams(choices));
  }

  async previewMcp(hostId: string, text: string): Promise<McpDiscoveryRowFull[]> {
    const raw = await this.requestHost(hostId, 'market.previewMcp', buildMcpPreviewParams(text));
    return parseMcpPreviewRows(raw);
  }

  async addMcp(hostId: string, choices: McpImportChoice[]): Promise<void> {
    await this.requestHost(hostId, 'market.addMcp', buildMcpImportChoicesParams(choices));
  }

  async checkMcp(hostId: string, serverId: string): Promise<McpCheck | null> {
    const raw = await this.requestHost(hostId, 'market.checkMcp', buildMcpServerIdParams(serverId));
    return parseMcpCheck(raw);
  }

  async fetchMcpChecks(hostId: string): Promise<Record<string, McpCheck>> {
    const raw = await this.requestHost(hostId, 'market.mcpChecks', null);
    return parseMcpChecksMap(raw);
  }

  async fetchMcpInsights(hostId: string, serverId?: string): Promise<McpServerInsight[]> {
    const params = serverId !== undefined && serverId.length > 0 ? buildMcpServerIdParams(serverId) : null;
    const raw = await this.requestHost(hostId, 'market.mcpInsight', params);
    return parseMcpInsights(raw);
  }

  async fetchMcpInstances(hostId: string, serverId: string): Promise<McpInstanceInfo[]> {
    const raw = await this.requestHost(hostId, 'market.mcpInstances', buildMcpServerIdParams(serverId));
    return parseMcpInstances(raw);
  }

  async fetchMcpCalls(
    hostId: string,
    serverId: string,
    failed: boolean,
    sinceMs: number,
    query?: string,
  ): Promise<McpCallRecord[]> {
    const raw = await this.requestHost(hostId, 'market.mcpCalls', buildMcpCallsParams(serverId, failed, sinceMs, query));
    return parseMcpCallsResponse(raw);
  }

  async fetchMcpLogs(hostId: string, serverId: string): Promise<McpServerLog[]> {
    const raw = await this.requestHost(hostId, 'market.mcpLogs', buildMcpServerIdParams(serverId));
    return parseMcpLogs(raw);
  }

  async fetchMcpToolChanges(hostId: string): Promise<McpToolChangesFull[]> {
    const raw = await this.requestHost(hostId, 'market.mcpToolChanges', null);
    return parseMcpToolChangesList(raw);
  }

  async fetchMcpToolDiff(hostId: string, serverId: string): Promise<McpToolDiff[]> {
    const raw = await this.requestHost(hostId, 'market.mcpToolDiff', buildMcpServerIdParams(serverId));
    return parseMcpToolDiffs(raw);
  }

  async acceptMcpTools(hostId: string, serverId: string, names: string[]): Promise<void> {
    await this.requestHost(hostId, 'market.acceptMcpTools', buildAcceptMcpToolsParams(serverId, names));
  }

  async fetchMcpTerminalRows(hostId: string): Promise<McpTerminalRow[]> {
    const raw = await this.requestHost(hostId, 'market.mcpTerminal', null);
    return parseMcpTerminalRows(raw);
  }

  async fetchMcpTerminalPlan(hostId: string, target: string): Promise<McpTerminalPlan | null> {
    const raw = await this.requestHost(hostId, 'market.mcpTerminalPlan', buildMcpTargetParams(target));
    return parseMcpTerminalPlan(raw);
  }

  async mcpTerminalOn(hostId: string, target: string, planId: string): Promise<void> {
    await this.requestHost(hostId, 'market.mcpTerminalOn', buildMcpTerminalOnParams(target, planId));
  }

  async fetchMcpTerminalOffPlan(hostId: string, target: string): Promise<McpTerminalOffPlan | null> {
    const raw = await this.requestHost(hostId, 'market.mcpTerminalOffPlan', buildMcpTargetParams(target));
    return parseMcpTerminalOffPlan(raw);
  }

  async mcpTerminalOff(hostId: string, target: string): Promise<void> {
    await this.requestHost(hostId, 'market.mcpTerminalOff', buildMcpTargetParams(target));
  }

  async fetchMcpTerminalDrift(hostId: string, target: string): Promise<McpTerminalDrift[]> {
    const raw = await this.requestHost(hostId, 'market.mcpTerminalDrift', buildMcpTargetParams(target));
    return parseMcpTerminalDrifts(raw);
  }

  async resolveMcpTerminalDrift(hostId: string, target: string, choices: Record<string, 'file' | 'kettu'>): Promise<void> {
    await this.requestHost(hostId, 'market.mcpTerminalResolve', buildMcpTerminalResolveParams(target, choices));
  }

  async fetchMcpTerminalBackups(hostId: string, target: string): Promise<McpTerminalBackup[]> {
    const raw = await this.requestHost(hostId, 'market.mcpTerminalBackups', buildMcpTargetParams(target));
    return parseMcpTerminalBackups(raw);
  }

  async restoreMcpTerminalBackup(hostId: string, target: string, backupId: string): Promise<void> {
    await this.requestHost(hostId, 'market.mcpTerminalRestore', buildMcpTerminalRestoreParams(target, backupId));
  }

  async fetchMcpKeys(hostId: string): Promise<Record<string, string[]>> {
    const raw = await this.requestHost(hostId, 'market.keys', null);
    return parseMcpKeysMap(raw);
  }

  /** The saved keys the computer asks about before it uses them; not in fetchMcpKeys. Older computers have no such call. */
  async fetchMcpHeldKeys(hostId: string): Promise<Record<string, string[]>> {
    const raw = await this.requestHost(hostId, 'market.heldKeys', null);
    return parseMcpHeldKeysMap(raw);
  }

  async setMcpKeys(hostId: string, serverId: string, values: Record<string, string | null>,
    current?: () => boolean, expectedTargetVersion?: string): Promise<void> {
    await this.requestHost(hostId, 'marketplace.setKeys', buildMarketplaceSetKeysParams(serverId, values, expectedTargetVersion),
      undefined, current, current ? 'noReplay' : undefined);
  }

  async fetchMcpConnections(hostId: string): Promise<Record<string, McpMarketConnection>> {
    const raw = await this.requestHost(hostId, 'market.connections', null);
    return parseMcpConnectionsMap(raw);
  }

  async connectMcp(hostId: string, serverId: string, openOnHost?: boolean,
    current?: () => boolean): Promise<McpConnectStart | null> {
    const raw = await this.requestHost(hostId, 'market.connect', buildMcpConnectParams(serverId, openOnHost),
      undefined, current, current ? 'noReplay' : undefined);
    return parseMcpConnectStart(raw);
  }

  async marketConnect(hostId: string, serverId: string, openOnHost: boolean = true,
    current?: () => boolean): Promise<McpConnectStart | null> {
    return this.connectMcp(hostId, serverId, openOnHost, current);
  }

  async marketOpenConnect(hostId: string, loginId: string, current?: () => boolean): Promise<McpOpenConnectResult> {
    const raw = await this.requestHost(hostId, 'market.openConnect', buildMcpOpenConnectParams(loginId),
      undefined, current);
    return parseMcpOpenConnectResult(raw);
  }

  async cancelConnectMcp(hostId: string, loginId: string): Promise<void> {
    await this.requestHost(hostId, 'market.cancelConnect', buildMcpLoginIdParams(loginId));
  }

  async disconnectMcp(hostId: string, serverId: string): Promise<void> {
    await this.requestHost(hostId, 'market.disconnect', buildMcpServerIdParams(serverId));
  }

  // MARK: - Marketplace Discovery, Install, Manage & Publish RPCs

  async fetchCommunityListing(hostId: string, listingId: string): Promise<CommunityListingDetail | null> {
    const raw = await this.requestHost(hostId, 'market.communityListing', buildListingIdParams(listingId));
    return parseCommunityListingDetail(raw);
  }

  async fetchCommunityWorkflow(hostId: string, listingId: string): Promise<CommunityWorkflowDetail | null> {
    const raw = await this.requestHost(hostId, 'market.communityWorkflow', buildListingIdParams(listingId));
    return parseCommunityWorkflowDetail(raw);
  }

  async addCommunityWorkflow(hostId: string, listingId: string, approve: boolean = true): Promise<Object | null> {
    const res = await this.requestHost(
      hostId,
      'market.addCommunityWorkflow',
      buildAddCommunityWorkflowParams(listingId, approve),
    );
    void this.refreshWorkflows(hostId);
    return res;
  }

  async reportCommunityListing(hostId: string, listingId: string, message: string): Promise<void> {
    await this.requestHost(hostId, 'market.reportCommunity', buildReportCommunityParams(listingId, message));
  }

  async fetchKeptMarketSkills(hostId: string): Promise<KeptMarketSkill[]> {
    const raw = await this.requestHost(hostId, 'settings.get', null);
    return parseKeptMarketSkillsFromSettings(raw);
  }

  private async legacySkillList(hostId: string): Promise<KeptMarketSkill[]> {
    const rows = checkedMarketSkills(await this.requestHost(hostId, 'settings.get'));
    if (!rows) throw new Error(marketLinkNotice('failed', this.effectiveAppLanguage()));
    return rows;
  }

  async putKeptMarketSkills(hostId: string, skills: KeptMarketSkill[],
    field: 'on' | 'agents' | 'install' = 'on', current?: () => boolean): Promise<void> {
    if (current && !current()) throw new HostRequestNotStarted('offline');
    try {
      await this.requestHost(hostId, 'settings.update', buildSkillEditPutParams(skills), undefined, current,
        current ? 'noReplay' : undefined);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes('skillsEdit') || (current && (!(err instanceof HostCallError) ||
        err.code !== 'invalid_params' || !current()))) throw (err instanceof Error ? err : new Error(msg));
      const rows = await this.legacySkillList(hostId);
      const entries = rows.map((row: KeptMarketSkill): Object => row.raw as Object);
      for (const change of skills) {
        const index = rows.findIndex((row: KeptMarketSkill): boolean => row.id === change.id);
        if (field === 'install') {
          const installed = encodeKeptSkillForPut(change);
          if (index < 0) entries.push(installed);
          else entries[index] = installed;
        } else {
          if (index < 0) throw new Error(marketLinkNotice('gone', this.effectiveAppLanguage()));
          const fresh = rows[index].raw as KeptMarketSkill;
          entries[index] = field === 'agents' ? withSessionChanges(fresh, { agents: change.agents })
            : withSessionChanges(fresh, { on: change.on });
        }
      }
      if (current && !current()) throw new HostRequestNotStarted('offline');
      await this.requestHost(hostId, 'settings.update', buildRawLegacySkillsFullPatchParams(entries),
        undefined, current, current ? 'noReplay' : undefined);
    }
  }

  async removeKeptMarketSkill(hostId: string, skillId: string): Promise<void> {
    try {
      await this.requestHost(hostId, 'settings.update', buildSkillEditRemoveParams([skillId]));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes('skillsEdit')) throw (err instanceof Error ? err : new Error(msg));
      const rows = await this.legacySkillList(hostId);
      const remaining = rows.filter((row: KeptMarketSkill): boolean => row.id !== skillId);
      if (remaining.length === rows.length) return;
      await this.requestHost(hostId, 'settings.update',
        buildRawLegacySkillsFullPatchParams(remaining.map((row: KeptMarketSkill): Object => row.raw as Object)));
    }
  }

  async installMarketSkill(
    hostId: string,
    sourceKind: 'catalog' | 'kettu' | 'github' | 'local',
    sourceValue: string,
    agents: 'all' | string[] = 'all',
    current?: () => boolean,
  ): Promise<KeptMarketSkill> {
    const params = sourceKind === 'catalog'
      ? buildAddCatalogSkillParams(sourceValue)
      : (sourceKind === 'kettu'
        ? buildAddCommunitySkillParams(sourceValue)
        : (sourceKind === 'github'
          ? buildAddGitHubSkillParams(sourceValue)
          : buildAddLocalSkillParams(sourceValue)));
    if (current && !current()) throw new HostRequestNotStarted('offline');
    const raw = await this.requestHost(hostId, 'market.addSkill', params, undefined, current,
      current ? 'noReplay' : undefined);
    const parsed = parseKeptMarketSkill(raw);
    if (parsed === null) {
      throw new Error('Host returned an empty skill entry.');
    }
    const readySkill: KeptMarketSkill = {
      id: parsed.id,
      name: parsed.name,
      description: parsed.description,
      source: parsed.source,
      origin: parsed.origin,
      version: parsed.version,
      agents,
      on: true,
      raw: parsed.raw,
    };
    await this.putKeptMarketSkills(hostId, [readySkill], 'install', current);
    return readySkill;
  }

  async fetchSkillFiles(
    hostId: string,
    id: string,
    kind: 'installed' | 'builtin' | 'local' = 'installed',
    path?: string,
  ): Promise<ParsedSkillFiles | null> {
    const raw = await this.requestHost(hostId, 'market.skillFiles', buildSkillFilesParams(id, kind, path));
    return parseSkillFilesResult(raw);
  }

  async reloadKeptSkill(hostId: string, skillId: string): Promise<KeptMarketSkill | null> {
    const raw = await this.requestHost(hostId, 'market.reloadSkill', buildListingIdParams(skillId));
    return parseKeptMarketSkill(raw);
  }

  async importExternalSkill(
    hostId: string,
    path: string,
    agents: 'all' | string[] = 'all',
    conflict: 'check' | 'replace' | 'rename' = 'replace',
    newName?: string,
  ): Promise<Object | null> {
    return this.requestHost(
      hostId,
      'market.importExternalSkill',
      buildImportExternalSkillParams(path, agents, conflict, newName),
    );
  }

  async fetchSkillTerminalRows(hostId: string): Promise<Object | null> {
    return this.requestHost(hostId, 'market.skillTerminal', null);
  }

  async setSkillTerminalSync(hostId: string, agentId: string, on: boolean): Promise<Object | null> {
    return this.requestHost(hostId, 'market.setSkillTerminal', buildSetSkillTerminalParams(agentId, on));
  }

  async setDisabledBuiltinSkills(hostId: string, disabledNames: string[]): Promise<void> {
    await this.requestHost(hostId, 'settings.update', buildDisabledBuiltinSkillsPatchParams(disabledNames));
  }

  // A host can fail to return the reply after committing a write. Only a refusal before execution
  // rules that out, for both the server entry and its separately saved inputs.
  private mcpWriteNotApplied(error: Error): boolean {
    if (error instanceof HostRequestNotStarted || isUnsentHostRequest(error)) return true;
    if (!(error instanceof HostCallError)) return false;
    return error.code === 'invalid_params' || error.code === 'forbidden' || error.code === 'denied' ||
      error.code === 'unknown_method' || error.code === 'method_not_found';
  }

  private async editDiscoverServer(
    hostId: string, id: string, before: Object | null, after: Object,
    current: () => boolean, install?: McpInstallChange,
  ): Promise<Object | null> {
    const patch = buildRawMcpEditPutParams([after]);
    let preparingLegacy = false;
    try {
      try {
        return await this.requestHost(hostId, 'settings.update', patch, undefined, current, 'noReplay');
      } catch (err) {
        if (!(err instanceof HostCallError) || err.code !== 'invalid_params' ||
          !err.hostText.includes('marketplace.mcpEdit')) throw err as Error;
      }
      // The first patch was refused. No write is possible until the legacy list is checked.
      preparingLegacy = true;
      if (!current()) throw new Error(marketControls(this.effectiveAppLanguage()).serverChanged);
      const servers = mcpInstallServers(await this.requestHost(hostId, 'settings.get'));
      const found = servers?.find((s: McpLibraryServer): boolean => s.id === id);
      if (!servers || !current() || JSON.stringify(found?.raw ?? null) !== JSON.stringify(before)) {
        throw new Error(marketControls(this.effectiveAppLanguage()).serverChanged);
      }
      const entries: Object[] = [];
      for (const server of servers) {
        if (server.id !== id) entries.push(server.raw as Object);
        else entries.push(after);
      }
      if (!found) entries.push(after);
      preparingLegacy = false;
      return await this.requestHost(hostId, 'settings.update', buildRawLegacyMcpFullPatchParams(entries),
        undefined, current, 'noReplay');
    } catch (err) {
      // Keep this boundary around the write only. A failed readback says nothing about delivery.
      if (install && (preparingLegacy || this.mcpWriteNotApplied(err as Error))) {
        this.finishMcpInstall(install);
      }
      throw err as Error;
    }
  }

  onMcpInstallReset(listener: (hostId?: string) => void): () => void {
    this.mcpInstallResets.add(listener);
    return (): void => { this.mcpInstallResets.delete(listener); };
  }

  private clearMcpInstalls(hostId?: string): void {
    for (const id of this.mcpInstalls.keys()) {
      if (hostId !== undefined && hostId !== id) continue;
      this.mcpInstalls.get(id)?.forEach((change: McpInstallChange): void => {
        change.onRestored = undefined;
        change.restorePending = false;
        change.previous = null;
        const cleared: Record<string, Object> = {};
        change.written = cleared;
      });
      this.mcpInstalls.delete(id);
    }
    // A sheet can already hold inputs while its first settings read is pending.
    this.mcpInstallResets.forEach((listener: (id?: string) => void): void => listener(hostId));
  }

  hasMcpInstall(change: McpInstallChange): boolean {
    return this.mcpInstalls.get(change.hostId)?.get(change.id) === change;
  }

  // A late login may need cancellation after the sheet has finished restoring the server.
  // The per-computer map survives that restore, but not account changes or forgetting the computer.
  mcpLoginOwner(hostId: string): () => boolean {
    const installs = this.mcpInstalls.get(hostId);
    return (): boolean => installs !== undefined && this.mcpInstalls.get(hostId) === installs;
  }

  finishMcpInstall(change: McpInstallChange): void {
    if (!this.hasMcpInstall(change)) return;
    this.mcpInstalls.get(change.hostId)?.delete(change.id);
    const notify = change.onRestored;
    change.onRestored = undefined;
    notify?.();
  }

  private async retryMcpRestores(hostId: string): Promise<void> {
    const installs = this.mcpInstalls.get(hostId);
    if (!installs || this.isAppLocked() || !this.hostOnline(hostId)) return;
    for (const change of installs.values()) {
      if (!change.restorePending) continue;
      // Reconnection can precede rejection of the old request. Give the new connection one attempt.
      if (change.restoring) await change.restoring.catch((): void => {});
      if (!this.hasMcpInstall(change) || !change.restorePending || change.restoring ||
        this.isAppLocked() || !this.hostOnline(hostId)) continue;
      try {
        await this.rollbackDiscoverMcpServer(change);
      } catch {
        if (this.hasMcpInstall(change) && !this.isAppLocked()) {
          this.showToast(marketControls(this.effectiveAppLanguage()).restoreFailed, '', undefined, 'alert');
        }
      }
    }
  }

  async rollbackDiscoverMcpServer(change: McpInstallChange): Promise<void> {
    if (!this.hasMcpInstall(change)) return;
    if (change.previous === null) {
      this.finishMcpInstall(change);
      return;
    }
    change.restorePending = true;
    if (change.restoring) return change.restoring;
    if (this.isAppLocked()) throw new Error(marketControls(this.effectiveAppLanguage()).restoreFailed);
    change.restoring = this.restoreMcpInstall(change);
    try {
      await change.restoring;
    } finally {
      change.restoring = undefined;
    }
  }

  private finishIfRestored(change: McpInstallChange, server: Object | null): boolean {
    const exact = orderedContents(server) === orderedContents(change.previous);
    if (!exact && (!server || !change.previous || !matchesMcpInstall(server, change.previous))) return false;
    this.finishMcpInstall(change);
    if (!exact || change.checkKeys) {
      this.showToast(marketControls(this.effectiveAppLanguage()).restoreCheckKeys, '', undefined, 'alert');
    }
    return true;
  }

  private async restoreMcpInstall(change: McpInstallChange): Promise<void> {
    const current = (): boolean => this.hasMcpInstall(change) && change.restorePending;
    const copy = marketControls(this.effectiveAppLanguage());
    const servers = mcpInstallServers(await this.requestHost(change.hostId, 'settings.get'));
    if (!current()) return;
    if (!servers || this.isAppLocked()) throw new Error(copy.restoreFailed);
    const found = servers.find((s: McpLibraryServer): boolean => s.id === change.id)?.raw ?? null;
    // A lost reply can mean either write (installation or restoration) already took effect.
    if (this.finishIfRestored(change, found)) return;
    const ours = change.verified ? orderedContents(found) === orderedContents(change.written)
      : found !== null && matchesMcpInstall(found, change.written);
    if (!ours) {
      this.finishMcpInstall(change);
      this.showToast(copy.restoreChanged, '', undefined, 'alert');
      return;
    }
    if (change.previous === null) return;
    const reply = await this.editDiscoverServer(change.hostId, change.id, found, change.previous,
      (): boolean => current() && !this.isAppLocked());
    if (!current()) return;
    if (this.isAppLocked()) throw new Error(copy.restoreFailed);
    const restored = mcpInstallServers(reply ?? await this.requestHost(change.hostId, 'settings.get'));
    if (!current()) return;
    const server = restored?.find((s: McpLibraryServer): boolean => s.id === change.id)?.raw ?? null;
    if (!restored || this.isAppLocked() || !this.finishIfRestored(change, server)) throw new Error(copy.restoreFailed);
  }

  async installDiscoverMcpServer(
    hostId: string,
    id: string,
    title: string,
    source: 'registry' | 'kettu' | 'manual',
    version: string | null,
    specRaw: Object,
    agents: 'all' | string[],
    confirm: (server: McpLibraryServer) => Promise<boolean>,
    inSheet: () => boolean,
    onWriting: (change: McpInstallChange) => void,
  ): Promise<McpInstallChange | null> {
    const error = marketControls(this.effectiveAppLanguage()).serverChanged;
    const installs = this.mcpInstalls.get(hostId) ?? new Map<string, McpInstallChange>();
    this.mcpInstalls.set(hostId, installs);
    const pending = installs.get(id);
    if (pending) {
      if (!pending.restorePending) throw new Error(error);
      await this.rollbackDiscoverMcpServer(pending);
    }
    const current = (): boolean => inSheet() && this.mcpInstalls.get(hostId) === installs && !installs.has(id);
    if (!current()) return null;
    const existing = mcpInstallServers(await this.requestHost(hostId, 'settings.get'));
    if (!existing) throw new Error(error);
    if (!current()) return null;
    const same = existing.find((s: McpLibraryServer): boolean => s.id === id);
    if (same) {
      if (!await confirm(same) || !current()) return null;
      const latest = mcpInstallServers(await this.requestHost(hostId, 'settings.get'));
      const found = latest?.find((s: McpLibraryServer): boolean => s.id === id);
      if (!same.raw || JSON.stringify(found?.raw) !== JSON.stringify(same.raw)) throw new Error(error);
    }
    if (!current()) return null;
    const previous = same?.raw ?? null;
    const name = same?.name ?? computeUniqueMcpServerName(id, existing.map((s: McpLibraryServer): string => s.name));
    const entry = buildNewMcpServerEntry(id, name, title, source, version, specRaw, agents);
    // Retain the original before sending, including when the computer applies a write but never replies.
    const change: McpInstallChange = { hostId, id, previous, written: entry, verified: false, restorePending: false };
    installs.set(id, change);
    onWriting(change);
    const canWrite = (): boolean => inSheet() && this.hasMcpInstall(change) && !change.restorePending;
    const updated = await this.editDiscoverServer(hostId, id, previous, entry, canWrite, change);
    if (!this.hasMcpInstall(change)) throw new Error(error);
    // A settings.changed event can leave only the acknowledgement in the update reply.
    const settings = updated ?? await this.requestHost(hostId, 'settings.get');
    const written = mcpInstallServers(settings)?.find((s: McpLibraryServer): boolean => s.id === id)?.raw;
    if (!this.hasMcpInstall(change) || !written || !matchesMcpInstall(written, entry)) throw new Error(error);
    change.written = written;
    change.verified = true;
    return change;
  }

  async saveDiscoverMcpInputs(change: McpInstallChange, secretValues: Record<string, string>,
    current: () => boolean): Promise<void> {
    const filledKeys = Object.keys(secretValues);
    const nonEmpty: Record<string, string | null> = {};
    let hasNonEmpty = false;
    for (let i = 0; i < filledKeys.length; i++) {
      const k = filledKeys[i];
      const v = secretValues[k].trim();
      if (v.length > 0) {
        nonEmpty[k] = v;
        hasNonEmpty = true;
      }
    }
    if (hasNonEmpty) {
      const servers = mcpInstallServers(await this.requestHost(change.hostId, 'settings.get'));
      const found = servers?.find((s: McpLibraryServer): boolean => s.id === change.id);
      if (!current() || !this.hasMcpInstall(change) || JSON.stringify(found?.raw) !== JSON.stringify(change.written)) {
        throw new Error(marketControls(this.effectiveAppLanguage()).serverChanged);
      }
      try {
        await this.setMcpKeys(change.hostId, change.id, nonEmpty,
          (): boolean => current() && this.hasMcpInstall(change), found?.keyTargetVersion);
        // A cancellation can arrive while the host saves inputs separately from the server entry.
        change.checkKeys = change.previous !== null;
      } catch (err) {
        change.checkKeys = !this.mcpWriteNotApplied(err as Error);
        throw err as Error;
      }
    }
  }

  async inspectPluginSource(
    hostId: string,
    kind: 'kettu' | 'github' | 'local',
    value: string,
  ): Promise<InspectedPluginPlan | null> {
    const params = kind === 'kettu'
      ? buildPluginInspectCommunityParams(value)
      : (kind === 'github' ? buildPluginInspectGitHubParams(value) : buildPluginInspectLocalParams(value));
    const raw = await this.requestHost(hostId, 'plugins.inspect', params);
    return parseInspectedPluginPlan(raw);
  }

  async installInspectedPlugin(hostId: string, token: string, current?: () => boolean,
    verified?: (hostId: string) => boolean): Promise<void> {
    const client = this.requireHostClient(hostId);
    const canSend = (resending?: boolean): boolean => !resending && (!current || current()) &&
      (!verified || verified(hostId));
    if (!canSend()) {
      throw new HostRequestNotStarted(yuyuSecurityText(this.effectiveAppLanguage()).verificationRequired);
    }
    await client.call(client.wire.request('plugins.install', buildPluginTokenParams(token)),
      undefined, canSend, 'noReplay', undefined, verified ? VERIFIED_PLUGIN_INSTALL : undefined);
    void this.refreshHostPlugins(hostId);
  }

  async discardInspectedPlugin(hostId: string, token: string): Promise<void> {
    await this.requestHost(hostId, 'plugins.discard', buildPluginTokenParams(token));
  }

  async setPluginToolAgents(hostId: string, pluginId: string, agents: 'all' | string[]): Promise<void> {
    await this.requestHost(hostId, 'plugins.setToolAgents', buildPluginToolAgentsParams(pluginId, agents));
    void this.refreshHostPlugins(hostId);
  }

  async reloadHostPlugin(hostId: string, pluginId: string): Promise<void> {
    await this.requestHost(hostId, 'plugins.reload', buildPluginIdOnlyParams(pluginId));
    void this.refreshHostPlugins(hostId);
  }

  async prepareBundle(hostId: string, listingId: string): Promise<ParsedBundlePlan | null> {
    const raw = await this.requestHost(hostId, 'market.bundlePrepare', buildListingIdParams(listingId));
    return parseBundlePlan(raw);
  }

  async prepareLocalBundle(hostId: string, path: string): Promise<ParsedBundlePlan | null> {
    const raw = await this.requestHost(hostId, 'market.bundlePrepareLocal', buildPathParams(path));
    return parseBundlePlan(raw);
  }

  async commitBundle(hostId: string, token: string, values: Record<string, string>,
    current?: () => boolean): Promise<Object | null> {
    return this.requestHost(hostId, 'market.bundleCommit', buildBundleCommitParams(token, values),
      undefined, current, 'noReplay');
  }

  async cancelBundle(hostId: string, token: string): Promise<void> {
    await this.requestHost(hostId, 'market.bundleCancel', buildPluginTokenParams(token));
  }

  async setWorkflowEnabled(hostId: string, workflowId: string, enabled: boolean): Promise<void> {
    await this.requestHost(hostId, 'workflows.setEnabled', buildWorkflowEnabledParams(workflowId, enabled));
    void this.refreshWorkflows(hostId);
  }

  async checkFolderForPublish(hostId: string, path: string, draftId?: string): Promise<ParsedPublishPlan | null> {
    const raw = await this.requestHost(hostId, 'market.checkFolder', buildCheckFolderParams(path, draftId));
    return parsePublishPlan(raw);
  }

  async publishFolderToMarket(
    hostId: string,
    path: string,
    visibility: 'public' | 'private',
    notes?: string,
    handle?: string,
    draftId?: string,
  ): Promise<Object | null> {
    return this.requestHost(
      hostId,
      'market.publishFolder',
      buildPublishFolderParams(path, visibility, notes, handle, draftId),
    );
  }

  async setPublisherHandle(hostId: string, handle: string): Promise<Object | null> {
    return this.requestHost(hostId, 'market.setPublisher', buildSetPublisherParams(handle));
  }

  async updateMarketListing(hostId: string, listingId: string, change: ListingChangePayload): Promise<Object | null> {
    return this.requestHost(hostId, 'market.updateListing', buildUpdateListingParams(listingId, change));
  }

  async withdrawListingVersion(hostId: string, listingId: string, version: string): Promise<Object | null> {
    return this.requestHost(hostId, 'market.withdrawVersion', buildWithdrawVersionParams(listingId, version));
  }

  async deleteMarketListing(hostId: string, listingId: string): Promise<void> {
    await this.requestHost(hostId, 'market.deleteListing', buildListingIdParams(listingId));
  }

  async discardMarketDraft(hostId: string, draftId: string): Promise<void> {
    await this.requestHost(hostId, 'market.discardPublishDraft', buildListingIdParams(draftId));
  }

  async convertFolderToPlugin(hostId: string, path: string): Promise<Object | null> {
    return this.requestHost(hostId, 'market.convertFolder', buildPathParams(path));
  }

  async convertListingToPlugin(hostId: string, listingId: string): Promise<Object | null> {
    return this.requestHost(hostId, 'market.convertListing', buildListingIdParams(listingId));
  }

  async fetchListingVersionFiles(hostId: string, listingId: string, version: string): Promise<Object | null> {
    return this.requestHost(hostId, 'market.versionFiles', buildVersionFilesParams(listingId, version));
  }

  async fetchParsedVersionFiles(
    hostId: string,
    listingId: string,
    version: string,
  ): Promise<ParsedVersionFile[]> {
    const raw = await this.fetchListingVersionFiles(hostId, listingId, version);
    return parseVersionFilesResult(raw);
  }

  async fetchBuiltinSkills(hostId: string): Promise<ParsedBuiltinSkillInfo[]> {
    const raw = await this.requestHost(hostId, 'market.builtinSkills', null);
    return parseBuiltinSkillsResult(raw);
  }

  async fetchParsedSkillTerminalRows(hostId: string): Promise<ParsedSkillTerminalRow[]> {
    const raw = await this.fetchSkillTerminalRows(hostId);
    return parseSkillTerminalRows(raw);
  }

  async toggleSkillTerminalSync(hostId: string, agentId: string, on: boolean): Promise<ParsedSkillTerminalRow[]> {
    const raw = await this.setSkillTerminalSync(hostId, agentId, on);
    return parseSkillTerminalRows(raw);
  }

  async checkMarketSkillUpdates(hostId: string): Promise<Record<string, ParsedSkillUpdateInfo>> {
    const raw = await this.requestHost(hostId, 'market.checkSkillUpdates', null);
    return parseSkillUpdatesResult(raw);
  }

  async fetchAgentOwnPlugins(hostId: string): Promise<ParsedAgentOwnPlugin[]> {
    const raw = await this.requestHost(hostId, 'market.ownPlugins', null);
    return parseAgentOwnPlugins(raw);
  }

  async fetchCommunityByPublisher(hostId: string, publisherHandle: string): Promise<MarketplaceDiscoverItem[]> {
    const raw = await this.requestHost(
      hostId,
      'market.community',
      buildCommunityQueryParams({ publisher: publisherHandle, refresh: true }),
    );
    const dir = parseMarketplaceCommunityDirectory(raw, null);
    return dir !== null ? dir.items : [];
  }
}
