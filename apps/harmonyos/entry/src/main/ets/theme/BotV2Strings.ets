// Complete bilingual (English / Simplified Chinese) copy and pure display helpers for Kettu Bots v2:
// BotPage (Plan C hub), BotPanelPage (Tasks / Memory / Space / Work Record), BotChatPage v2,
// all 8 bot_* thread cards + BotWorkReadOnlyBar, 5-tab BotSettingsPage, 1:1 Channels & Webhooks,
// NewBotPage wizard, BotDeleteSheet, IdleBotsCleanupSheet, and ProjectBotsAtWorkSheet.
// Ported 1:1 from Kettu for iOS BotRoutes.swift and Localizable.xcstrings.

import {
  allBotChats,
  botChatForSessionId,
  botNotDoneBuckets,
  botRequestEndTimestampMs,
  botRequestOneLineError,
  defaultBotChat,
} from '@yuyu/kit';
import type {
  BotAvatar,
  BotChat,
  BotDeliveryStep,
  BotGrant,
  BotGrantLevel,
  BotLimits,
  BotNotDoneCategory,
  BotRequest,
  BotRequestStatus,
  BotResolvedChatInfo,
  BotSettingsTab,
  BotSshGrantLevel,
  BotView,
  BotWebhookAuthMode,
  BotWebhookCause,
} from '@yuyu/kit';
import type { ThemePalette } from './Palette';
import type { AppLanguage } from './Strings';

export type BotPanelTab = 'tasks' | 'memory' | 'space';
export type { BotSettingsTab };

export interface BotTone {
  ink: string;
  tint: string;
}

export interface BotStatusBadgeSpec {
  text: string;
  ink: string;
  tint: string;
}

/** Prefill payload passed to NewBotPage from example templates or bot_change "Edit first". */
export interface NewBotPrefill {
  name: string;
  handle: string;
  description: string;
  avatar: BotAvatar;
  agentId: string;
  model?: string;
  effort?: string;
  grants: BotGrant[];
  roleMarkdown: string;
  limits: BotLimits;
  chatLevel?: BotGrantLevel;
  sourceSessionId?: string;
  sourceEntryId?: string;
}

export interface BotV2Strings {
  // Navigation & Tabs
  tasks: string;
  memory: string;
  space: string;
  role: string;
  resources: string;
  collab: string;
  entries: string;
  advanced: string;
  botSettings: string;
  workRecord: string;
  allWorkRecord: string;
  last7Days: string;
  taskDetails: string;
  activeBots: string;
  cleanUpIdleBots: string;
  // Plan C BotPage Hub
  waitingTag: string;
  idleTag: string;
  defaultSection: string;
  yourChatsSection: string;
  channelsSection: string;
  archivedChats: string;
  searchChatPrompt: string;
  searchChatsPrompt: string;
  botChatCount: string;
  botChatsCount: string;
  newChat: string;
  newChatWith: string;
  defaultChatSubtitle: string;
  defaultChatHandleSubtitle: string;
  noMessagesYet: string;
  readyLabel: string;
  workingEllipsis: string;
  replyAwaitingReview: string;
  waitingForYourApproval: string;
  hostOfflineTitle: string;
  hostOfflineBody: string;
  hostOfflineReadOnly: string;
  pausedCallsBanner: string;
  pausedBannerDefault: string;
  pausedChatBannerCall: string;
  pausedChatBannerCalls: string;
  pausedChatBannerDefault: string;
  turnedAwayWhilePaused: string;
  noPausedCalls: string;
  renameChat: string;
  rename: string;
  chatTitlePlaceholder: string;
  setAsDefaultChat: string;
  closeEmptyChat: string;
  closeDraftBody: string;
  keepDraft: string;
  closedChatToast: string;
  archiveChat: string;
  archiveThisChat: string;
  restoreChat: string;
  deleteChatMenu: string;
  deleteThisChatMenu: string;
  deleteChatTitle: string;
  deleteChatBody: string;
  deletePermanently: string;
  archiveInstead: string;
  archivedToast: string;
  archivedDefaultToast: string;
  deletedToast: string;
  deletedDefaultToast: string;
  nowDefaultChatToast: string;
  undo: string;
  ok: string;
  save: string;
  cancel: string;
  close: string;
  done: string;
  // BotPanel · Tasks
  slotsUsage: string;
  slotsUsageUnlimited: string;
  todayUsage: string;
  todayUsageUnlimited: string;
  allChats: string;
  needsYou: string;
  running: string;
  queued: string;
  waitingForComputer: string;
  doneToday: string;
  allCount: string;
  noTasksYet: string;
  noTasksYetBody: string;
  noActiveWork: string;
  notDoneBelow: string;
  history: string;
  endedViewByDayOrChat: string;
  dismiss: string;
  dismissAll: string;
  dismissAllIssues: string;
  dismissed: string;
  dismissedOneToast: string;
  dismissedManyToast: string;
  notDone: string;
  notDoneCount: string;
  view: string;
  restart: string;
  retry: string;
  tryAgain: string;
  moveToFront: string;
  moveToAnotherComputer: string;
  moveComputer: string;
  moveTask: string;
  movedToHostToast: string;
  chooseOnlineComputer: string;
  noOnlineComputers: string;
  noOnlineComputersBody: string;
  homeComputerLabel: string;
  waitingForFolderWriter: string;
  waitingForEarlierTask: string;
  handedOffTask: string;
  handedTo: string;
  reviewAction: string;
  sshAccessLabel: string;
  requestingGrantOn: string;
  groupReply: string;
  replyHeldForReview: string;
  botSpace: string;
  mergedLabel: string;
  mergedPr: string;
  sentBackTo: string;
  deliveryUnfinishedLine: string;
  deliveryReadyLine: string;
  deliveryUnfinishedNotice: string;
  continueDelivery: string;
  pushAndPr: string;
  merge: string;
  discard: string;
  holdBeforeMerging: string;
  heldBeforeMerging: string;
  continueAction: string;
  noFileChanges: string;
  worktreeCleanedUp: string;
  mergedInto: string;
  pushedBranchForPr: string;
  codeDelivery: string;
  details: string;
  computer: string;
  folder: string;
  project: string;
  branch: string;
  agent: string;
  worked: string;
  attempt: string;
  created: string;
  instruction: string;
  taskNotFound: string;
  errorDetails: string;
  copyError: string;
  copied: string;
  timeoutBodyFallback: string;
  swipeToDismissHint: string;
  allFilter: string;
  byDay: string;
  byChat: string;
  noUnfinishedIssues: string;
  nothingLast7Days: string;
  // Work Record
  searchWorkRecord: string;
  allSources: string;
  sourceChat: string;
  sourceChannels: string;
  sourceWebhooks: string;
  sourceRoutines: string;
  sourceHandoffs: string;
  allResults: string;
  resultDone: string;
  resultFailed: string;
  resultActive: string;
  noMatchingRecords: string;
  triesLabel: string;
  // BotPanel · Memory
  noMemoriesYet: string;
  noMemoriesYetBody: string;
  memoryPriorityShort: string;
  memoryPriorityFooter: string;
  addMemory: string;
  editMemory: string;
  searchMemory: string;
  waitingForYou: string;
  rememberAction: string;
  skipAction: string;
  externalProposalFooter: string;
  sharedMemory: string;
  noSharedMemoriesYet: string;
  noMatchingMemories: string;
  clearSearch: string;
  copyMarkdown: string;
  copiedMemory: string;
  deleteMemoryTitle: string;
  deleteMemoryBody: string;
  deleteAction: string;
  editAction: string;
  memoryLayers: string;
  memoryTitlePlaceholder: string;
  memoryDescPlaceholder: string;
  memoryBodyPlaceholder: string;
  globalMemoryAlwaysAsks: string;
  botMemoryProposedNote: string;
  // BotPanel · Space
  noFilesYet: string;
  noFilesYetBody: string;
  addFile: string;
  notesSection: string;
  fromYouSection: string;
  tempSection: string;
  cleanAction: string;
  cleaningAction: string;
  tempFooter: string;
  botSpaceUnavailable: string;
  pullToReload: string;
  itemsCount: string;
  binaryFileTitle: string;
  binaryFileDesc: string;
  truncatedPreviewNote: string;
  couldNotReadFile: string;
  revealOnHost: string;
  revealedOnHost: string;
  copyText: string;
  uploadedFileToast: string;
  // BotChatPage v2 & Permission Mode
  resourcesAndGrants: string;
  noResources: string;
  grantedCount: string;
  outsideGroupModeFooter: string;
  botChatModeFooter: string;
  settingsEntriesLink: string;
  settingsResourcesLink: string;
  permissionMode: string;
  // Thread Cards V2 & Read-Only Bar
  dispatchedOneTask: string;
  dispatchedManyTasks: string;
  sessionLink: string;
  visibleOnlyToYou: string;
  botPausedEvent: string;
  botResumedEvent: string;
  asksForTarget: string;
  wholeComputer: string;
  grantLevelPrefix: string;
  justThisOnce: string;
  addToGrants: string;
  deny: string;
  addedTargetGrant: string;
  allowedTargetOnce: string;
  deniedTargetAccess: string;
  expiredTargetAccess: string;
  endedTargetAccess: string;
  productionBadge: string;
  addedSshGrant: string;
  allowedSshOnce: string;
  deniedSshAccess: string;
  expiredSshAccess: string;
  endedSshAccess: string;
  replyToTarget: string;
  willSendAs: string;
  sendAction: string;
  keepInKettu: string;
  editBeforeSending: string;
  replyCopy: string;
  editedSentReply: string;
  sentReplyTo: string;
  keptReplyInKettu: string;
  failedSendReply: string;
  waitingSendReply: string;
  openAction: string;
  allowedLabel: string;
  declinedLabel: string;
  cancelledLabel: string;
  withdrawnLabel: string;
  managedByReadOnly: string;
  stopAction: string;
  tellBot: string;
  copyAsMine: string;
  copyAsMineTitle: string;
  copyAsMineBodyRunning: string;
  copyAsMineBodyIdle: string;
  proposedBy: string;
  widerThanProposer: string;
  editFirst: string;
  // BotSettingsPage & Sub-pages
  identity: string;
  botNamePlaceholder: string;
  handlePlaceholder: string;
  oneLineSummary: string;
  saveIdentity: string;
  roleMd: string;
  roleMdPlaceholder: string;
  saveRoleMd: string;
  updatedAt: string;
  roleDeliveryFooter: string;
  coordinatorRuntime: string;
  modelLabel: string;
  effortLabel: string;
  agentDefault: string;
  defaultChatLevel: string;
  addResourceButton: string;
  projectsFoldersComputers: string;
  noHostGrantsYet: string;
  managedSshServers: string;
  noSshGrantsYet: string;
  grantFullAccessTitle: string;
  allowFullAccess: string;
  grantFullAccessBody: string;
  removeAction: string;
  wholeComputerSubtitle: string;
  acceptHandoffsToggle: string;
  privateBotToggle: string;
  privateBotFooter: string;
  handoffExceptions: string;
  handoffExceptionsFooter: string;
  recentHandoffs: string;
  notificationsSection: string;
  notifyWaiting: string;
  notifyDone: string;
  notifyFailed: string;
  deliveryDefaultsSection: string;
  deliveryDefaultsBody: string;
  chatChannels: string;
  noChannelPluginsInstalled: string;
  configuredLabel: string;
  notConnected: string;
  sharedAppActive: string;
  sharedAppOff: string;
  webhooksSection: string;
  newWebhookButton: string;
  privateNoWebhooksFooter: string;
  signInForWebhooksFooter: string;
  offBadge: string;
  guardrailsAndLimits: string;
  maxConcurrent: string;
  dailyLimit: string;
  timeLimitMin: string;
  homeComputerSection: string;
  livesOn: string;
  moveToOtherComputerMenu: string;
  moveBotTitle: string;
  moveBotBody: string;
  lifecycleSection: string;
  pauseNamedBot: string;
  resumeNamedBot: string;
  exportBotZip: string;
  exportingZip: string;
  exportedZipToast: string;
  resetMainChat: string;
  resetMainConfirmTitle: string;
  resetMainConfirmBody: string;
  deleteNamedBotMenu: string;
  // Add Resource Sheet
  addResourcesTitle: string;
  projectsAndComputersTab: string;
  sshServersTab: string;
  grantLevelForAdded: string;
  extraFolderHeader: string;
  folderPathPlaceholder: string;
  verifyAndAddFolder: string;
  folderCannotBeGranted: string;
  sshAccessLevel: string;
  noManagedSshServers: string;
  grantedTag: string;
  addSelectedCount: string;
  // Avatar Picker
  botAvatarTitle: string;
  origamiTab: string;
  lettersTab: string;
  photoTab: string;
  oneOrTwoLetters: string;
  choosePhotoFromLibrary: string;
  uploadingPhoto: string;
  photoCropHint: string;
  photoZoomLabel: string;
  // Delete Sheet
  deleteBotTitle: string;
  deleteNamedBotQuestion: string;
  willBeDeleted: string;
  willDeleteChats: string;
  willDeleteMemory: string;
  willDeleteSpace: string;
  willDeleteWebhooks: string;
  willStay: string;
  keepProjectWorkSessions: string;
  workSessionsStayCount: string;
  workSessionsStayGeneric: string;
  exportBackupFirst: string;
  buildingZip: string;
  exportIncludesFooter: string;
  deleteNamedBotButton: string;
  // Channel Entry & Webhooks
  notConnectedYet: string;
  sharedAppRoutesBy: string;
  pollingConflictWarning: string;
  enabledForBot: string;
  botConnectionSection: string;
  connectCredentials: string;
  updateCredentials: string;
  testConnection: string;
  testingConnection: string;
  connectedLabel: string;
  testFailedLabel: string;
  disconnectForget: string;
  disconnectConfirmTitle: string;
  disconnectConfirmBody: string;
  disconnectAction: string;
  sendPairCodeHint: string;
  copyAction: string;
  generatePairCode: string;
  pairedOwners: string;
  pairedAt: string;
  unbindAction: string;
  pairedOwnersFooter: string;
  groupsSection: string;
  mentionInGroupHint: string;
  askingLabel: string;
  joinGroup: string;
  declineAction: string;
  lastMention: string;
  behaviorAndSafety: string;
  groupRepliesLabel: string;
  replyLengthLabel: string;
  groupCeilingLabel: string;
  groupProjectLabel: string;
  botSpaceDefault: string;
  routingScopes: string;
  routingScopesFooter: string;
  addAction: string;
  connectChannelTitle: string;
  savedLeaveBlank: string;
  connectAction: string;
  savingAction: string;
  channelNotFound: string;
  webhookEnabled: string;
  endpointUrl: string;
  copyUrl: string;
  copiedUrl: string;
  configurationSection: string;
  nameField: string;
  whatToDoWhenCalled: string;
  maxLevelLabel: string;
  runInLabel: string;
  callbackUrlOptional: string;
  saveChanges: string;
  signingSecret: string;
  secretRotated: string;
  rotateSigningSecret: string;
  rotateSecretFooter: string;
  rotateConfirmTitle: string;
  rotateConfirmBody: string;
  rotateAction: string;
  recentCalls: string;
  noCallsYet: string;
  acceptedLabel: string;
  callbackOk: string;
  callbackErr: string;
  deleteWebhook: string;
  deleteWebhookTitle: string;
  deleteWebhookBody: string;
  webhookNotFound: string;
  newWebhookTitle: string;
  webhookNamePlaceholder: string;
  webhookInstructionPlaceholder: string;
  scopeAndSafety: string;
  createAction: string;
  creatingAction: string;
  webhookSecretTitle: string;
  saveSecretOnceWarning: string;
  signingSecretHmac: string;
  copySecret: string;
  copiedSecret: string;
  iveSavedIt: string;
  // NewBotPage
  newBotTitle: string;
  examplesMenu: string;
  startFromExample: string;
  newBotNamePlaceholder: string;
  whatDoesBotHelp: string;
  computerAndAgent: string;
  resourcesCountHeader: string;
  optionalResourcesFooter: string;
  roleNewBotPlaceholder: string;
  // Idle cleanup & Project active bots
  idleBannerText: string;
  idleFor30Days: string;
  idleDeleteFooter: string;
  deleteSelectedBots: string;
  keepAllDismiss: string;
  lastActive: string;
  neverActive: string;
  noBotsWorkingHere: string;
  activeBotTasksAppearHere: string;
  viewWorkSession: string;
  openNamedBot: string;
  botsActiveInProject: string;
  botWorkReadOnlyFooter: string;
  botNotFound: string;
  botNotFoundBody: string;
  // Additional UI copy aliases for Tasks / Work Record / Memory / Space / Settings / Wizard / Cleanup
  projectLabel: string;
  computerLabel: string;
  agentLabel: string;
  branchLabel: string;
  startedLabel: string;
  durationLabel: string;
  summaryLabel: string;
  earlierAttempts: string;
  openWorkSession: string;
  dispatchNow: string;
  moveToComputerTitle: string;
  homeComputerBadge: string;
  notDoneTitle: string;
  filterAll: string;
  filterNotDone: string;
  noHistoryIn7Days: string;
  deliveryReadyBadge: string;
  sshAccessAskTitle: string;
  sourceYou: string;
  sourceChannel: string;
  sourceWebhook: string;
  sourceRoutine: string;
  filterActive: string;
  filterDone: string;
  noMatchingWork: string;
  noMatchingWorkBody: string;
  retryCount: string;
  retriesCount: string;
  noMemoryYet: string;
  noMemoryYetBody: string;
  cleanedTempOneToast: string;
  cleanedTempToast: string;
  copiedAction: string;
  binaryFileNote: string;
  fileTruncatedNote: string;
  botSpaceEmpty: string;
  botSpaceEmptyBody: string;
  spaceNotes: string;
  spaceFromYou: string;
  uploading: string;
  spaceTemp: string;
  cleaning: string;
  saveBotBeforePhoto: string;
  avatarPickerTitle: string;
  avatarTabAnimal: string;
  avatarTabMonogram: string;
  avatarTabPhoto: string;
  monogramPlaceholder: string;
  choosePhotoAction: string;
  avatarZoomLabel: string;
  addResourceTitle: string;
  permissionLevelLabel: string;
  wholeComputerOption: string;
  alreadyAddedBadge: string;
  sshLevelLabel: string;
  addSelectedResources: string;
  selectResourcesPrompt: string;
  fullAccessConfirmTitle: string;
  fullAccessConfirmBody: string;
  grantFullAccessAction: string;
  willBeDeletedHeader: string;
  deleteItemProfileAndRole: string;
  deleteItemMemoryAndSpace: string;
  deleteItemEntriesAndWebhooks: string;
  deleteItemChatsAndWork: string;
  willStayHeader: string;
  stayItemProjectFiles: string;
  stayItemHistorySessions: string;
  keepHistoricalSessionsLabel: string;
  keepHistoricalSessionsBody: string;
  exportZipFirst: string;
  deleteNamedBotAction: string;
  channelConnectedToast: string;
  channelDisconnectedToast: string;
  connectionTestOk: string;
  connectionTestFailed: string;
  noDefaultProject: string;
  channelConnectedStatus: string;
  channelNotConnectedStatus: string;
  channelConflictWarning: string;
  editCredentialsAction: string;
  testAction: string;
  pairedOwnersHeader: string;
  groupsAskingHeader: string;
  joinGroupAction: string;
  groupsJoinedHeader: string;
  enableForBot: string;
  replyModeLabel: string;
  replyModeAuto: string;
  replyModeReview: string;
  replyModeSilent: string;
  defaultProjectLabel: string;
  webhookSecretWarning: string;
  endpointUrlLabel: string;
  signingSecretLabel: string;
  webhookCallbackPlaceholder: string;
  savedToast: string;
  enabledLabel: string;
  rotateSecretAction: string;
  recentDeliveriesHeader: string;
  deleteWebhookAction: string;
  movedHomeToast: string;
  roleMarkdownPlaceholder: string;
  grantedResourcesHeader: string;
  noResourcesGranted: string;
  noResourcesGrantedBody: string;
  acceptHandoffsLabel: string;
  acceptHandoffsBody: string;
  privateBotLabel: string;
  privateBotBody: string;
  collabAllowExceptions: string;
  collabBlockExceptions: string;
  notificationsHeader: string;
  notifyWhenWaiting: string;
  notifyWhenDone: string;
  notifyWhenFailed: string;
  recentHandoffsHeader: string;
  noChannelsInstalled: string;
  webhooksHeader: string;
  newWebhookAction: string;
  noWebhooksYet: string;
  unlimitedLabel: string;
  maxConcurrentLabel: string;
  maxConcurrentHint: string;
  maxDailyLabel: string;
  maxDailyHint: string;
  timeLimitLabel: string;
  timeLimitHint: string;
  unattendedRoundsLabel: string;
  unattendedRoundsHint: string;
  exportBotZipAction: string;
  moveHomeComputerAction: string;
  resetDefaultChatAction: string;
  moveHomeConfirmTitle: string;
  moveHomeConfirmBody: string;
  moveAction: string;
  resetDefaultChatTitle: string;
  resetDefaultChatBody: string;
  resetAction: string;
  resetDefaultChatToast: string;
  examplesMenuTitle: string;
  newBotResourcesOptional: string;
  lastUsedPrefix: string;
  neverDispatchedLabel: string;
  keepAllAction: string;
  idleCleanupBody: string;
  keepAction: string;
  pauseAction: string;
  idleDeleteConfirmBody: string;
  // Bot v3 tabs & overview header
  brainTab: string;
  accessTab: string;
  triggersTab: string;
  systemTab: string;
  workspaceTitle: string;
  botMemoryTitle: string;
  memoryCount: string;
  memoriesCount: string;
  proposalsToReview: string;
  privateFilesHint: string;
  allClearLabel: string;
  waitingCountLabel: string;
  runningCountLabel: string;
  queuedCountLabel: string;
  // Bot v3 Settings sections
  memorySummaryHeader: string;
  viewAllMemories: string;
  pendingProposalsBadge: string;
  pendingAccessHeader: string;
  mcpToolGrantsHeader: string;
  noMcpToolGrants: string;
  revokeAction: string;
  workspaceQuickSubtitle: string;
  directChatsHeader: string;
  noDirectChats: string;
  botRoutinesHeader: string;
  privateModeActiveNote: string;
  // Webhook flexible auth (#4808)
  webhookAuthLabel: string;
  webhookAuthSignature: string;
  webhookAuthToken: string;
  webhookAuthNone: string;
  webhookAuthBadgeSignature: string;
  webhookAuthBadgeToken: string;
  webhookAuthBadgeNone: string;
  webhookAuthHeaderLabel: string;
  webhookAuthHeaderPlaceholder: string;
  webhookAuthHeaderInvalid: string;
  webhookAuthTokenHelp: string;
  webhookAuthNoneWarning: string;
  webhookTokenSecretLabel: string;
  // bot_target_access project registration (#4405)
  wantsRegisterProject: string;
  addAsProjectAndAllow: string;
  allowFolderPermanent: string;
  promotedTargetProject: string;
  registerProjectAskTitle: string;
  // bot_work Watch-only & restricted fallback (#4795, #4023)
  watchOnlyManagedBy: string;
  botWorkRestrictedBanner: string;
  answerInBotChat: string;
  // Bot-scoped MCP tool grants (#4605)
  alwaysAllowForBot: string;
  alwaysAllowedBadge: string;
  openNamedBotAction: string;
  idleBannerOne: string;
  idleBannerMany: string;
  // Bots A·V Redesign (g8-bots)
  filesTab: string;
  terminalTab: string;
  allChevron: string;
  nothingWaitingOrRunning: string;
  giveBotJobHint: string;
  cameInWhilePaused: string;
  waitingForYourOk: string;
  dontAction: string;
  rememberedHeader: string;
  sharedMemoryPrecedence: string;
  searchBotMemory: string;
  semanticSearchBotMemory: string;
  searchBotFiles: string;
  botWroteThese: string;
  chatsAndChannelsHint: string;
  clearedAfter7Days: string;
  cleanTempFiles: string;
  newBadge: string;
  copiedFileContent: string;
  moveToGlobal: string;
  movedToGlobalToast: string;
  oneSharedMemory: string;
  botChatsTitle: string;
  thisChatSection: string;
  statusOffline: string;
  statusPaused: string;
  statusIdle: string;
  statusWorkingOn: string;
  statusWaitingOn: string;
  pausedBottomBarText: string;
  offlineBottomBarText: string;
  botOverviewTitle: string;
  avatarTabLetters: string;
  // Single-page 8-section Bot Settings
  settingsJumpRole: string;
  settingsJumpModel: string;
  settingsJumpAccess: string;
  settingsJumpWhoCanCall: string;
  settingsJumpNotifications: string;
  settingsJumpLimits: string;
  settingsJumpComputer: string;
  settingsJumpPauseOrDelete: string;
  deliveryRulesBadge: string;
  editIdentityTitle: string;
  roleLineCount: string;
  roleLinesCount: string;
  previewMode: string;
  editMode: string;
  // BotDeleteSheet
  deletedHeader: string;
  keptHeader: string;
  exportFirstToggleLabel: string;
  exportAndDeleteAction: string;
  // NewBotPage 2-step
  startBlankAction: string;
  templatesBackLabel: string;
  // Task progress & detail
  progressReceived: string;
  progressWorktree: string;
  progressWork: string;
  progressSelfCheck: string;
  progressDeliver: string;
  metaFrom: string;
  metaWhere: string;
  metaWorktree: string;
  metaWho: string;
  metaLevel: string;
  copyAsMineAction: string;
  copiedAsMineToast: string;
  currentComputerLabel: string;
  nowBadge: string;
  // Bots list pin & sort
  pinnedSection: string;
  pinAction: string;
  unpinAction: string;
  sortByLabel: string;
  sortStatusPriority: string;
  sortLastConversation: string;
  // Initial chat attachments & copy
  photoLibraryAction: string;
  takePhotoAction: string;
  chooseFilesAction: string;
  blankChatCleanContext: string;
  botChatPlaceholder: string;
  // Work record & channel & webhook polish
  sourceHandoff: string;
  replyLengthSummary: string;
  replyLengthFull: string;
  webhookUntrustedPayloadNote: string;
  restoreToCarryOnFooter: string;
  noArchivedChats: string;
  fileCount: string;
  filesCount: string;
  fileSummaryFooter: string;
  filesSummaryFooter: string;
  todayHeader: string;
  workingHeader: string;
  waitingComputerHeader: string;
  queuedHeader: string;
  todayAndWorkingSummary: string;
  pausedCallTurnedAway: string;
  pausedCallsTurnedAway: string;
  pausedActiveJobNote: string;
  pausedActiveJobsNote: string;
  channelPluginMarketplaceHint: string;
}

const EN_BOT_V2: BotV2Strings = {
  tasks: 'Tasks',
  memory: 'Memory',
  space: 'Space',
  role: 'Role',
  resources: 'Resources',
  collab: 'Collab',
  entries: 'Entries',
  advanced: 'Advanced',
  botSettings: 'Bot settings',
  workRecord: 'Work record',
  allWorkRecord: 'All work record',
  last7Days: 'Last 7 days',
  taskDetails: 'Task details',
  activeBots: 'Active Bots',
  cleanUpIdleBots: 'Clean up idle Bots',

  waitingTag: 'waiting',
  idleTag: 'Idle',
  defaultSection: 'Default',
  yourChatsSection: 'Your chats',
  channelsSection: 'Channels',
  archivedChats: 'Archived chats',
  searchChatPrompt: 'Search {n} chat',
  searchChatsPrompt: 'Search {n} chats',
  botChatCount: '{n} chat',
  botChatsCount: '{n} chats',
  newChat: 'New chat',
  newChatWith: 'New chat with {name}',
  defaultChatSubtitle: 'Default chat · task reports land here',
  defaultChatHandleSubtitle: 'Default chat · @{handle} and task reports land here',
  noMessagesYet: 'No messages yet',
  readyLabel: 'Ready',
  workingEllipsis: 'Working…',
  replyAwaitingReview: 'Reply awaiting review',
  waitingForYourApproval: 'Waiting for your approval',
  hostOfflineTitle: '{host} is offline',
  hostOfflineBody: 'Cached chats are shown read-only until it reconnects.',
  hostOfflineReadOnly: '{host} is offline · Read-only until reconnected',
  pausedCallsBanner: '{n} external calls turned away while paused ›',
  pausedBannerDefault: 'New tasks and external calls wait until resumed.',
  pausedChatBannerCall: 'Paused · {n} external call turned away',
  pausedChatBannerCalls: 'Paused · {n} external calls turned away',
  pausedChatBannerDefault: 'Paused · Not dispatching new tasks',
  turnedAwayWhilePaused: 'Turned away while paused',
  noPausedCalls: 'No paused calls',
  renameChat: 'Rename chat',
  rename: 'Rename',
  chatTitlePlaceholder: 'Chat title',
  setAsDefaultChat: 'Set as default chat',
  closeEmptyChat: 'Close empty chat',
  closeDraftBody: 'Closing this chat discards your unsent draft. Keep the chat or discard the draft?',
  keepDraft: 'Keep chat',
  closedChatToast: 'Closed “{title}”',
  archiveChat: 'Archive chat',
  archiveThisChat: 'Archive this chat',
  restoreChat: 'Restore chat',
  deleteChatMenu: 'Delete chat…',
  deleteThisChatMenu: 'Delete this chat…',
  deleteChatTitle: 'Delete “{title}”?',
  deleteChatBody: 'This permanently deletes all messages in this chat and cannot be undone. {name}’s memory, space, grants and running work sessions are not affected.',
  deletePermanently: 'Delete permanently',
  archiveInstead: 'Archive instead',
  archivedToast: 'Archived “{title}”',
  archivedDefaultToast: 'Archived “{title}”; “{next}” is now default',
  deletedToast: 'Deleted “{title}”',
  deletedDefaultToast: 'Deleted “{title}”; “{next}” is now default',
  nowDefaultChatToast: '“{title}” is now the default chat',
  undo: 'Undo',
  ok: 'OK',
  save: 'Save',
  cancel: 'Cancel',
  close: 'Close',
  done: 'Done',

  slotsUsage: 'Running {active} / {max}',
  slotsUsageUnlimited: 'Running {active}',
  todayUsage: 'Today {used} / {max}',
  todayUsageUnlimited: 'Today {used}',
  allChats: 'All chats',
  needsYou: 'Needs you',
  running: 'Running',
  queued: 'Queued',
  waitingForComputer: 'Waiting for computer',
  doneToday: 'Done today',
  allCount: 'All {n}',
  noTasksYet: 'No tasks yet',
  noTasksYetBody: 'Tasks {name} dispatches across your computers show up here.',
  noActiveWork: 'No active work',
  notDoneBelow: '{n} not done below',
  history: 'History',
  endedViewByDayOrChat: '{n} ended · View by day or chat',
  dismiss: 'Dismiss',
  dismissAll: 'Dismiss all',
  dismissAllIssues: 'Dismiss all issues',
  dismissed: 'Dismissed',
  dismissedOneToast: 'Dismissed 1 task · kept in Work record',
  dismissedManyToast: 'Dismissed {n} not-done · kept in Work record',
  notDone: 'Not done',
  notDoneCount: '{n} not done',
  view: 'View',
  restart: 'Restart',
  retry: 'Retry',
  tryAgain: 'Try again',
  moveToFront: 'Move to front',
  moveToAnotherComputer: 'Move to another computer',
  moveComputer: 'Move computer',
  moveTask: 'Move task',
  movedToHostToast: 'Moved to {host}',
  chooseOnlineComputer: 'Choose an online computer',
  noOnlineComputers: 'No online computers available',
  noOnlineComputersBody: 'Another paired computer needs to be online to take over this task.',
  homeComputerLabel: 'Home computer',
  waitingForFolderWriter: 'Waiting for folder writer',
  waitingForEarlierTask: 'Waiting for earlier task',
  handedOffTask: 'Handed-off task',
  handedTo: 'Handed to {name} · {time}',
  reviewAction: 'Review',
  sshAccessLabel: 'SSH access · {alias}',
  requestingGrantOn: 'Requesting {level} on {host}',
  groupReply: 'Group reply',
  replyHeldForReview: 'Reply held for your review · {time}',
  botSpace: 'Bot space',
  mergedLabel: 'Merged',
  mergedPr: 'Merged #{pr}',
  sentBackTo: 'Sent back to {channel}',
  deliveryUnfinishedLine: 'Delivery unfinished · Continue or discard',
  deliveryReadyLine: 'Ready to deliver · Choose Push PR, Merge, or Discard',
  deliveryUnfinishedNotice: 'Turn ended with delivery steps left unfinished.',
  continueDelivery: 'Continue delivery',
  pushAndPr: 'Push & PR',
  merge: 'Merge',
  discard: 'Discard',
  holdBeforeMerging: 'Hold before merging',
  heldBeforeMerging: 'Held before merging',
  continueAction: 'Continue',
  noFileChanges: 'No file changes to deliver.',
  worktreeCleanedUp: 'Worktree cleaned up.',
  mergedInto: 'Merged into {base}',
  pushedBranchForPr: 'Pushed branch for pull request',
  codeDelivery: 'Code delivery',
  details: 'Details',
  computer: 'Computer',
  folder: 'Folder',
  project: 'Project',
  branch: 'Branch',
  agent: 'Agent',
  worked: 'Worked',
  attempt: 'Attempt',
  created: 'Created',
  instruction: 'Instruction',
  taskNotFound: 'Task not found',
  errorDetails: 'Error details',
  copyError: 'Copy error',
  copied: 'Copied',
  timeoutBodyFallback: 'No answer in 30 min, so its slot was freed',
  swipeToDismissHint: 'Swipe left to dismiss · Work record stays intact',
  allFilter: 'All',
  byDay: 'By day',
  byChat: 'By chat',
  noUnfinishedIssues: 'No unfinished issues',
  nothingLast7Days: 'Nothing in the last 7 days',

  searchWorkRecord: 'Search work record',
  allSources: 'All sources',
  sourceChat: 'Chat',
  sourceChannels: 'Channels',
  sourceWebhooks: 'Webhooks',
  sourceRoutines: 'Routines',
  sourceHandoffs: 'Handoffs',
  allResults: 'All results',
  resultDone: 'Done',
  resultFailed: 'Failed',
  resultActive: 'Active',
  noMatchingRecords: 'No matching records',
  triesLabel: '{n} tries',

  noMemoriesYet: 'No memories yet',
  noMemoriesYetBody: 'Notes you save here are shared with {name} across every chat.',
  memoryPriorityShort: 'Priority: Project › {name} › Global',
  memoryPriorityFooter: 'Priority: Project › {name} › Global. Higher-priority memory wins when layers disagree.',
  addMemory: 'Add memory',
  editMemory: 'Edit memory',
  searchMemory: 'Search memory',
  waitingForYou: 'Waiting for you',
  rememberAction: 'Remember',
  skipAction: 'Skip',
  externalProposalFooter: 'Proposed by external channel or group chats. Nothing enters {name}’s memory until you approve.',
  sharedMemory: 'Shared memory',
  noSharedMemoriesYet: 'No shared memories yet',
  noMatchingMemories: 'No matching memories',
  clearSearch: 'Clear search',
  copyMarkdown: 'Copy Markdown',
  copiedMemory: 'Copied memory',
  deleteMemoryTitle: 'Delete “{title}”?',
  deleteMemoryBody: 'It is removed from {name}’s memory, and won’t be used in future chats.',
  deleteAction: 'Delete',
  editAction: 'Edit',
  memoryLayers: 'Memory layers',
  memoryTitlePlaceholder: 'Short title',
  memoryDescPlaceholder: 'One-line summary (when this matters)',
  memoryBodyPlaceholder: 'Markdown notes…',
  globalMemoryAlwaysAsks: 'Global memory always asks',
  botMemoryProposedNote: 'Bot memory · proposed from an outside chat',

  noFilesYet: 'No files yet',
  noFilesYetBody: 'Notes {name} keeps and files you upload appear here.',
  addFile: 'Add file',
  notesSection: 'Notes',
  fromYouSection: 'From you',
  tempSection: 'Temp',
  cleanAction: 'Clean',
  cleaningAction: 'Cleaning…',
  tempFooter: 'Temporary outputs generated by {name}. Clean anytime without touching Notes or your uploads.',
  botSpaceUnavailable: 'Bot space unavailable',
  pullToReload: 'Pull down to reload.',
  itemsCount: '{n} items',
  binaryFileTitle: 'Binary file',
  binaryFileDesc: '{name} ({size}) cannot be previewed as text.',
  truncatedPreviewNote: 'Showing the first portion of this large file.',
  couldNotReadFile: 'Couldn’t read file',
  revealOnHost: 'Reveal on {host}',
  revealedOnHost: 'Opened folder on {host}',
  copyText: 'Copy text',
  uploadedFileToast: 'Uploaded {name}',

  resourcesAndGrants: 'Resources & grants',
  noResources: 'No resources',
  grantedCount: '{n} granted',
  outsideGroupModeFooter: 'Outside group chats are capped at {level}; higher modes are locked.',
  botChatModeFooter: 'Applies to this chat. Work you send from here to a project you granted runs at the higher of this level and the project’s grant.',
  settingsEntriesLink: 'Settings › Triggers',
  settingsResourcesLink: 'Settings › Access',
  permissionMode: 'Permission mode',

  dispatchedOneTask: 'Dispatched 1 task',
  dispatchedManyTasks: 'Dispatched {n} tasks',
  sessionLink: 'Session',
  visibleOnlyToYou: 'Visible only to you',
  botPausedEvent: '{name} paused',
  botResumedEvent: '{name} resumed',
  asksForTarget: '{bot} asks for {target}',
  wholeComputer: 'Whole computer',
  grantLevelPrefix: 'Grant level:',
  justThisOnce: 'Just this once',
  addToGrants: 'Add to grants',
  deny: 'Deny',
  addedTargetGrant: 'Added {target} to grants ({level})',
  allowedTargetOnce: 'Allowed {target} once ({level})',
  deniedTargetAccess: 'Denied access to {target}',
  expiredTargetAccess: 'Access request for {target} expired',
  endedTargetAccess: 'Access request for {target} ended',
  productionBadge: 'Production',
  addedSshGrant: 'Added SSH {name} to grants ({level})',
  allowedSshOnce: 'Allowed SSH {name} once ({level})',
  deniedSshAccess: 'Denied SSH access to {name}',
  expiredSshAccess: 'SSH request for {name} expired',
  endedSshAccess: 'SSH request for {name} ended',
  replyToTarget: 'Reply to {target}',
  willSendAs: 'Will send as {name}',
  sendAction: 'Send',
  keepInKettu: 'Keep in Yuyu Code',
  editBeforeSending: 'Edit before sending',
  replyCopy: 'Reply copy',
  editedSentReply: 'Edited & sent reply to {target}',
  sentReplyTo: 'Sent reply to {target}',
  keptReplyInKettu: 'Kept reply for {target} in Yuyu Code',
  failedSendReply: 'Failed to send reply to {target}: {error}',
  waitingSendReply: 'Waiting to send reply to {target}',
  openAction: 'Open',
  allowedLabel: 'Allowed',
  declinedLabel: 'Declined',
  cancelledLabel: 'Cancelled',
  withdrawnLabel: 'Withdrawn',
  managedByReadOnly: 'Watch-only · Managed by {name}',
  stopAction: 'Stop',
  tellBot: 'Tell {name}',
  copyAsMine: 'Copy as mine',
  copyAsMineTitle: 'Copy as your own session?',
  copyAsMineBodyRunning: 'This stops {name}’s run here and copies the full conversation into a new session you control.',
  copyAsMineBodyIdle: 'This copies the full conversation into a new session you control in this project.',
  proposedBy: 'Proposed by {name}',
  widerThanProposer: 'Wider than proposer',
  editFirst: 'Edit first',

  identity: 'Identity',
  botNamePlaceholder: 'Bot name',
  handlePlaceholder: 'handle',
  oneLineSummary: 'One-line summary',
  saveIdentity: 'Save identity',
  roleMd: 'ROLE.md',
  roleMdPlaceholder: 'Describe responsibilities, conventions, and code delivery rules…',
  saveRoleMd: 'Save ROLE.md',
  updatedAt: 'Updated {time}',
  roleDeliveryFooter: 'Include a Delivery section if you want {name} to push, open PRs, or merge automatically.',
  coordinatorRuntime: 'Coordinator runtime',
  modelLabel: 'Model',
  effortLabel: 'Reasoning effort',
  agentDefault: 'Agent default',
  defaultChatLevel: 'Default chat level',
  addResourceButton: 'Add project, folder, computer, or SSH…',
  projectsFoldersComputers: 'Projects, folders & computers ({n})',
  noHostGrantsYet: 'No projects or computers granted yet. {name} will ask you in chat before touching anything.',
  managedSshServers: 'Managed SSH servers ({n})',
  noSshGrantsYet: 'No SSH servers granted.',
  grantFullAccessTitle: 'Grant Full access?',
  allowFullAccess: 'Allow Full access',
  grantFullAccessBody: 'Full access lets {name} edit files and run commands on {target} without routine confirmation prompts.',
  removeAction: 'Remove',
  wholeComputerSubtitle: 'Whole computer · all projects',
  acceptHandoffsToggle: 'Accept handoffs from other Bots',
  privateBotToggle: 'Private Bot',
  privateBotFooter: 'Private Bots stay hidden from other Bots and only accept private owner chats (no groups or webhooks).',
  handoffExceptions: 'Handoff exceptions',
  handoffExceptionsFooter: 'Bots selected here may still hand work to {name} when you ask them directly.',
  recentHandoffs: 'Recent handoffs',
  notificationsSection: 'Notifications',
  notifyWaiting: 'Waiting for approval',
  notifyDone: 'Task finished',
  notifyFailed: 'Task failed',
  deliveryDefaultsSection: 'Code delivery defaults',
  deliveryDefaultsBody: 'Code delivery follows the # Delivery section in ROLE.md. Without a rule, completed work pauses so you can pick Push & PR, Merge, or Discard.',
  chatChannels: 'Chat channels',
  noChannelPluginsInstalled: 'No chat channel plugins installed on {host}. Install Telegram, Feishu, or GitHub plugins from Marketplace.',
  configuredLabel: 'Configured',
  notConnected: 'Not connected',
  sharedAppActive: 'Shared app · Active',
  sharedAppOff: 'Shared app · Off',
  webhooksSection: 'Webhooks ({n})',
  newWebhookButton: 'New webhook…',
  privateNoWebhooksFooter: 'Private Bots do not accept webhooks. Turn off Private Bot below to add one.',
  signInForWebhooksFooter: 'Sign in to a Yuyu Code account on {host} to receive external webhook calls.',
  offBadge: 'Off',
  guardrailsAndLimits: 'Optional limits',
  maxConcurrent: 'Max concurrent',
  dailyLimit: 'Daily limit',
  timeLimitMin: 'Time limit (min)',
  homeComputerSection: 'Home computer',
  livesOn: 'Lives on',
  moveToOtherComputerMenu: 'Move to another computer…',
  moveBotTitle: 'Move {name} to {host}?',
  moveBotBody: 'All chats, memory, space files, and configuration will move to {host}. Make sure no active tasks are running.',
  lifecycleSection: 'Lifecycle',
  pauseNamedBot: 'Pause {name}',
  resumeNamedBot: 'Resume {name}',
  exportBotZip: 'Export Bot (.zip)',
  exportingZip: 'Exporting .zip…',
  exportedZipToast: 'Saved {file}',
  resetMainChat: 'Reset default chat',
  resetMainConfirmTitle: 'Start a fresh default chat?',
  resetMainConfirmBody: 'The current conversation history stays archived while a clean default chat opens.',
  deleteNamedBotMenu: 'Delete {name}…',

  addResourcesTitle: 'Add resources',
  projectsAndComputersTab: 'Projects & Computers',
  sshServersTab: 'SSH Servers',
  grantLevelForAdded: 'Grant level for added items',
  extraFolderHeader: 'Extra folder (outside sidebar projects)',
  folderPathPlaceholder: '/absolute/path/to/folder',
  verifyAndAddFolder: 'Verify & add folder',
  folderCannotBeGranted: 'This folder cannot be granted.',
  sshAccessLevel: 'SSH access level',
  noManagedSshServers: 'No Yuyu Code-managed SSH servers configured on {host}.',
  grantedTag: 'Granted',
  addSelectedCount: 'Add ({n})',

  botAvatarTitle: 'Bot avatar',
  origamiTab: 'Monsters',
  lettersTab: 'Letters',
  photoTab: 'Photo',
  oneOrTwoLetters: '1 or 2 letters',
  choosePhotoFromLibrary: 'Choose photo from library',
  uploadingPhoto: 'Uploading photo…',
  photoCropHint: 'Photos are cropped to a square and stored on {host}.',
  photoZoomLabel: 'Zoom',

  deleteBotTitle: 'Delete Bot',
  deleteNamedBotQuestion: 'Delete {name}?',
  willBeDeleted: 'Will be deleted',
  willDeleteChats: 'All {n} chats with {name}',
  willDeleteMemory: '{n} shared memory entries',
  willDeleteSpace: 'All files in {name}’s space and ROLE.md',
  willDeleteWebhooks: 'Attached webhooks and per-Bot channel credentials',
  willStay: 'Will stay',
  keepProjectWorkSessions: 'Keep project work sessions',
  workSessionsStayCount: '{n} work sessions stay in their projects as regular sessions.',
  workSessionsStayGeneric: 'Past project work sessions stay in their projects as your own.',
  exportBackupFirst: 'Export .zip backup first',
  buildingZip: 'Building .zip archive…',
  exportIncludesFooter: 'Includes definition, ROLE.md, chats, memory, and space files.',
  deleteNamedBotButton: 'Delete {name}',

  notConnectedYet: 'Not connected yet',
  sharedAppRoutesBy: 'Shared app · Routes by @{handle}',
  pollingConflictWarning: 'Another instance is polling this bot token. Disconnect it elsewhere so messages arrive reliably.',
  enabledForBot: 'Enabled for {name}',
  botConnectionSection: 'Bot connection',
  connectCredentials: 'Connect credentials…',
  updateCredentials: 'Update credentials…',
  testConnection: 'Test connection',
  testingConnection: 'Testing connection…',
  connectedLabel: 'Connected',
  testFailedLabel: 'Test failed',
  disconnectForget: 'Disconnect & forget credentials',
  disconnectConfirmTitle: 'Disconnect {channel}?',
  disconnectConfirmBody: 'Credentials are deleted from the system’s secure storage on {host} and this Bot stops receiving messages here.',
  disconnectAction: 'Disconnect',
  sendPairCodeHint: 'Send this code in a private message to pair:',
  copyAction: 'Copy',
  generatePairCode: 'Generate 6-digit /pair code',
  pairedOwners: 'Paired owners',
  pairedAt: 'Paired {time}',
  unbindAction: 'Unbind',
  pairedOwnersFooter: 'Only paired owner accounts count as you. Everyone else is treated as outside input.',
  groupsSection: 'Groups ({n})',
  mentionInGroupHint: 'Mention this Bot in any group to request joining.',
  askingLabel: 'Asking',
  joinGroup: 'Join group',
  declineAction: 'Decline',
  lastMention: 'Last mention {time}',
  behaviorAndSafety: 'Behavior & safety',
  groupRepliesLabel: 'Group replies',
  replyLengthLabel: 'Reply length',
  groupCeilingLabel: 'Group ceiling',
  groupProjectLabel: 'Group project',
  botSpaceDefault: 'Bot space (default)',
  routingScopes: 'Routing scopes',
  routingScopesFooter: 'Limit which repositories or topics route to {name}.',
  addAction: 'Add',
  connectChannelTitle: 'Connect {channel}',
  savedLeaveBlank: 'Saved · leave blank to keep',
  connectAction: 'Connect',
  savingAction: 'Saving…',
  channelNotFound: 'Channel not found',

  webhookEnabled: 'Enabled',
  endpointUrl: 'Endpoint URL',
  copyUrl: 'Copy URL',
  copiedUrl: 'Copied URL',
  configurationSection: 'Configuration',
  nameField: 'Name',
  whatToDoWhenCalled: 'What to do when called',
  maxLevelLabel: 'Max level',
  runInLabel: 'Run in',
  callbackUrlOptional: 'Callback URL (optional)',
  saveChanges: 'Save changes',
  signingSecret: 'Signing secret',
  secretRotated: 'Secret rotated',
  rotateSigningSecret: 'Rotate signing secret',
  rotateSecretFooter: 'Secrets are stored only in the system’s secure storage on {host} and shown once on creation or rotation.',
  rotateConfirmTitle: 'Rotate signing secret?',
  rotateConfirmBody: 'The old secret stops working immediately.',
  rotateAction: 'Rotate',
  recentCalls: 'Recent calls ({n})',
  noCallsYet: 'No calls received yet.',
  acceptedLabel: 'Accepted',
  callbackOk: 'Callback ok',
  callbackErr: 'Callback err',
  deleteWebhook: 'Delete webhook',
  deleteWebhookTitle: 'Delete webhook?',
  deleteWebhookBody: 'Incoming requests to this URL will be rejected immediately.',
  webhookNotFound: 'Webhook not found',
  newWebhookTitle: 'New webhook',
  webhookNamePlaceholder: 'Name (e.g. Sentry alerts)',
  webhookInstructionPlaceholder: 'Instruction for each incoming payload',
  scopeAndSafety: 'Scope & safety',
  createAction: 'Create',
  creatingAction: 'Creating…',
  webhookSecretTitle: 'Webhook secret',
  saveSecretOnceWarning: 'Save this signing secret now. It will never be shown again.',
  signingSecretHmac: 'Signing secret (HMAC-SHA256)',
  copySecret: 'Copy secret',
  copiedSecret: 'Copied secret',
  iveSavedIt: 'I’ve saved it',

  newBotTitle: 'New Bot',
  examplesMenu: 'Examples',
  startFromExample: 'Start from example',
  newBotNamePlaceholder: 'Bot name (e.g. Dev Manager)',
  whatDoesBotHelp: 'What does this Bot help you with?',
  computerAndAgent: 'Computer & agent',
  resourcesCountHeader: 'Resources ({n})',
  optionalResourcesFooter: 'Optional. You can always approve new projects or SSH servers right in chat later.',
  roleNewBotPlaceholder: 'Instructions, coding rules, and how to deliver changes…',

  idleBannerText: '{n} Bots idle for 30+ days',
  idleFor30Days: 'Idle for 30+ days',
  idleDeleteFooter: 'Deleting removes the Bot and its Space files while keeping historical work sessions.',
  deleteSelectedBots: 'Delete {n} selected',
  keepAllDismiss: 'Keep all & dismiss reminder',
  lastActive: 'Last active {time}',
  neverActive: 'Never active',
  noBotsWorkingHere: 'No Bots working here',
  activeBotTasksAppearHere: 'Active Bot tasks in {project} appear here.',
  viewWorkSession: 'View work session',
  openNamedBot: 'Open {name}',
  botsActiveInProject: 'Bots active in {project}',
  botWorkReadOnlyFooter: 'Bot work sessions are read-only. Tell the Bot from its page or the session footer to steer.',
  botNotFound: 'Bot not found',
  botNotFoundBody: 'This Bot was removed or its computer is not available.',
  projectLabel: 'Project',
  computerLabel: 'Computer',
  agentLabel: 'Agent',
  branchLabel: 'Branch',
  startedLabel: 'Started',
  durationLabel: 'Duration',
  summaryLabel: 'Summary',
  earlierAttempts: 'Earlier attempts ({n})',
  openWorkSession: 'View work session',
  dispatchNow: 'Dispatch now',
  moveToComputerTitle: 'Move to another computer',
  homeComputerBadge: 'Home computer',
  notDoneTitle: '{n} not done',
  filterAll: 'All',
  filterNotDone: 'Not done',
  noHistoryIn7Days: 'No finished tasks in the last 7 days.',
  deliveryReadyBadge: 'Delivery ready',
  sshAccessAskTitle: 'SSH access',
  sourceYou: 'You',
  sourceChannel: 'Channel',
  sourceWebhook: 'Webhook',
  sourceRoutine: 'Routine',
  filterActive: 'Active',
  filterDone: 'Done',
  noMatchingWork: 'No matching work',
  noMatchingWorkBody: 'Try another search query or clear filters.',
  retryCount: '+{n} retry',
  retriesCount: '+{n} retries',
  noMemoryYet: 'No memory yet',
  noMemoryYetBody: 'Facts {name} learns across chats and work sessions appear here.',
  cleanedTempOneToast: 'Removed {n} temp item',
  cleanedTempToast: 'Removed {n} temp items',
  copiedAction: 'Copied',
  binaryFileNote: 'Binary file cannot be previewed here.',
  fileTruncatedNote: 'Preview truncated to fit.',
  botSpaceEmpty: 'Bot space is empty',
  botSpaceEmptyBody: 'Notes, files you upload, and temporary outputs for {name} live here.',
  spaceNotes: 'Notes',
  spaceFromYou: 'From you',
  uploading: 'Uploading…',
  spaceTemp: 'Temp',
  cleaning: 'Cleaning…',
  saveBotBeforePhoto: 'Create the Bot first, then upload a custom photo in Settings.',
  avatarPickerTitle: 'Choose avatar',
  avatarTabAnimal: 'Monsters',
  avatarTabMonogram: 'Monogram',
  avatarTabPhoto: 'Photo',
  monogramPlaceholder: '1–2 letters',
  choosePhotoAction: 'Choose from Photos',
  avatarZoomLabel: 'Zoom',
  addResourceTitle: 'Add resource',
  permissionLevelLabel: 'Access level',
  wholeComputerOption: 'Whole computer',
  alreadyAddedBadge: 'Added',
  sshLevelLabel: 'SSH access level',
  addSelectedResources: 'Add {n} selected',
  selectResourcesPrompt: 'Select resources to add',
  fullAccessConfirmTitle: 'Grant full access?',
  fullAccessConfirmBody: 'Full access lets this Bot run commands and edit files without asking first.',
  grantFullAccessAction: 'Grant full access',
  willBeDeletedHeader: 'Will be deleted',
  deleteItemProfileAndRole: 'Bot profile, avatar, and ROLE.md instructions',
  deleteItemMemoryAndSpace: 'Bot shared memory and Bot space files',
  deleteItemEntriesAndWebhooks: '1:1 channel bindings and webhooks',
  deleteItemChatsAndWork: 'Historical Bot chats and work sessions',
  willStayHeader: 'Will stay',
  stayItemProjectFiles: 'Your project repositories and local files',
  stayItemHistorySessions: 'Historical chat and work sessions (kept in archive)',
  keepHistoricalSessionsLabel: 'Keep historical sessions',
  keepHistoricalSessionsBody: 'Turn off to permanently remove this Bot’s chat and work sessions too.',
  exportZipFirst: 'Export .zip backup first',
  deleteNamedBotAction: 'Delete {name}',
  channelConnectedToast: 'Channel connected',
  channelDisconnectedToast: 'Channel disconnected',
  connectionTestOk: 'Connection verified',
  connectionTestFailed: 'Connection test failed',
  noDefaultProject: 'None',
  channelConnectedStatus: 'Connected',
  channelNotConnectedStatus: 'Not connected',
  channelConflictWarning: 'Another client or Bot is already using these credentials.',
  editCredentialsAction: 'Edit credentials',
  testAction: 'Test',
  pairedOwnersHeader: 'Paired owners',
  groupsAskingHeader: 'Groups asking to join',
  joinGroupAction: 'Join group',
  groupsJoinedHeader: 'Joined groups',
  enableForBot: 'Enable for this Bot',
  replyModeLabel: 'Reply mode',
  replyModeAuto: 'Auto',
  replyModeReview: 'Review first',
  replyModeSilent: 'Silent',
  defaultProjectLabel: 'Default project',
  webhookSecretWarning: 'Save this signing secret now. It will not be shown again.',
  endpointUrlLabel: 'Endpoint URL',
  signingSecretLabel: 'Signing secret',
  webhookCallbackPlaceholder: 'Optional callback URL (https://…)',
  savedToast: 'Saved',
  enabledLabel: 'Enabled',
  rotateSecretAction: 'Rotate secret',
  recentDeliveriesHeader: 'Recent deliveries',
  deleteWebhookAction: 'Delete webhook',
  movedHomeToast: 'Moved Bot home computer',
  roleMarkdownPlaceholder: 'Instructions, style, and boundaries for this Bot…',
  grantedResourcesHeader: 'Granted resources',
  noResourcesGranted: 'No resources granted yet',
  noResourcesGrantedBody: 'Add computers, projects, folders, or SSH servers that {name} may work on.',
  acceptHandoffsLabel: 'Accept handoffs',
  acceptHandoffsBody: 'Allow other Bots to delegate tasks to this Bot.',
  privateBotLabel: 'Private Bot',
  privateBotBody: 'Hide this Bot from other Bots unless listed as an exception.',
  collabAllowExceptions: 'Allow handoffs only from these Bots',
  collabBlockExceptions: 'Block handoffs from these Bots',
  notificationsHeader: 'Notifications',
  notifyWhenWaiting: 'When waiting for approval',
  notifyWhenDone: 'When a task finishes',
  notifyWhenFailed: 'When a task fails',
  recentHandoffsHeader: 'Recent handoffs',
  noChannelsInstalled: 'No channel plugins installed on this computer.',
  webhooksHeader: 'Webhooks',
  newWebhookAction: 'New webhook',
  noWebhooksYet: 'No webhooks yet. Add one to trigger this Bot from CI or external tools.',
  unlimitedLabel: 'Unlimited',
  maxConcurrentLabel: 'At the same time',
  maxConcurrentHint: 'Unlimited by default; set a cap to queue extra jobs first come, first served',
  maxDailyLabel: 'A day at most',
  maxDailyHint: 'Unlimited by default; caps unattended triggers only (your direct chats are never blocked)',
  timeLimitLabel: 'Time limit for triggered sessions',
  timeLimitHint: 'Unlimited by default; counts working time only, not time waiting for you or a computer',
  unattendedRoundsLabel: 'Unattended back-and-forth',
  unattendedRoundsHint: 'Unlimited by default; pauses unattended report wakeups after this many rounds',
  exportBotZipAction: 'Export Bot (.zip)',
  moveHomeComputerAction: 'Move home computer',
  resetDefaultChatAction: 'Reset default chat',
  moveHomeConfirmTitle: 'Move {name} to {host}?',
  moveHomeConfirmBody: 'Moves this Bot’s profile, memory, and space to the selected computer.',
  moveAction: 'Move',
  resetDefaultChatTitle: 'Reset default chat?',
  resetDefaultChatBody: 'Starts a fresh default chat for {name}. Previous messages stay in history.',
  resetAction: 'Reset',
  resetDefaultChatToast: 'Default chat reset',
  examplesMenuTitle: 'Examples',
  newBotResourcesOptional: 'Optional — you can also grant projects, computers, or SSH servers later.',
  lastUsedPrefix: 'Last used',
  neverDispatchedLabel: 'Never dispatched',
  keepAllAction: 'Keep all',
  idleCleanupBody: 'These Bots haven’t run any tasks in 30+ days and have no active channels or webhooks.',
  keepAction: 'Keep',
  pauseAction: 'Pause',
  idleDeleteConfirmBody: 'Deletes this idle Bot while keeping its historical sessions.',
  brainTab: 'Brain',
  accessTab: 'Access',
  triggersTab: 'Triggers',
  systemTab: 'System',
  workspaceTitle: 'Workspace',
  botMemoryTitle: 'Bot memory',
  memoryCount: '{n} memory',
  memoriesCount: '{n} memories',
  proposalsToReview: '{n} to review',
  privateFilesHint: 'Private files',
  allClearLabel: 'All clear',
  waitingCountLabel: '{n} waiting',
  runningCountLabel: '{n} running',
  queuedCountLabel: '{n} queued',
  memorySummaryHeader: 'Bot memory',
  viewAllMemories: 'View all memories',
  pendingProposalsBadge: '{n} pending',
  pendingAccessHeader: 'Pending access requests',
  mcpToolGrantsHeader: 'MCP tool grants',
  noMcpToolGrants: 'No Bot-scoped MCP tool grants yet. Choose “Always allow for this Bot” on an MCP permission prompt to add one.',
  revokeAction: 'Revoke',
  workspaceQuickSubtitle: 'Notes, uploads, and temporary files',
  directChatsHeader: 'Direct chats',
  noDirectChats: 'No active chats yet.',
  botRoutinesHeader: 'Routines',
  privateModeActiveNote: 'Private mode is on: webhooks and cross-Bot handoffs are blocked unless listed in exceptions.',
  webhookAuthLabel: 'Authentication',
  webhookAuthSignature: 'HMAC signature',
  webhookAuthToken: 'Static token',
  webhookAuthNone: 'No auth (URL only)',
  webhookAuthBadgeSignature: 'HMAC',
  webhookAuthBadgeToken: 'Token',
  webhookAuthBadgeNone: 'No auth',
  webhookAuthHeaderLabel: 'Custom header (optional)',
  webhookAuthHeaderPlaceholder: 'e.g. X-Webhook-Token',
  webhookAuthHeaderInvalid: 'Use letters, digits, and hyphens only (max 64 characters).',
  webhookAuthTokenHelp: 'Checks your custom header (if set), built-in platform headers, Authorization: Bearer, and ?token= or ?secret= query parameters.',
  webhookAuthNoneWarning: 'No authentication: anyone with this URL can trigger this Bot.',
  webhookTokenSecretLabel: 'Static token',
  wantsRegisterProject: '{bot} wants to register {target} as a project',
  addAsProjectAndAllow: 'Add as project & allow',
  allowFolderPermanent: 'Allow folder',
  promotedTargetProject: 'Added {target} as a project and granted {level}',
  registerProjectAskTitle: 'Register project',
  watchOnlyManagedBy: 'Watch-only · Managed by {name}',
  botWorkRestrictedBanner: 'This computer requires approving this request in the Bot’s chat.',
  answerInBotChat: 'Answer in Bot chat',
  alwaysAllowForBot: 'Always allow for this Bot',
  alwaysAllowedBadge: 'Always allow',
  openNamedBotAction: 'Open {name}',
  idleBannerOne: '{name} has been idle for 30+ days',
  idleBannerMany: '{n} Bots have been idle for 30+ days',
  // Bots A·V Redesign (g8-bots)
  filesTab: 'Files',
  terminalTab: 'Terminal',
  allChevron: 'All',
  nothingWaitingOrRunning: 'Nothing waiting or running',
  giveBotJobHint: 'Give {name} a job in the chat, or let a Routine start one.',
  cameInWhilePaused: 'Came in while paused',
  waitingForYourOk: 'Waiting for your OK',
  dontAction: 'Don’t',
  rememberedHeader: 'Remembered',
  sharedMemoryPrecedence: 'Shared by every chat · Project › {name} › Global',
  searchBotMemory: 'Search {name}’s memory',
  semanticSearchBotMemory: 'Search {name}’s memory semantically…',
  searchBotFiles: 'Search {name}’s files',
  botWroteThese: '{name} wrote these',
  chatsAndChannelsHint: 'chats and channels',
  clearedAfter7Days: 'cleared after 7 days',
  cleanTempFiles: 'Clean temp files',
  newBadge: 'NEW',
  copiedFileContent: 'Copied file content',
  moveToGlobal: 'Move to global',
  movedToGlobalToast: 'Moved to Global memory',
  oneSharedMemory: 'One shared memory',
  botChatsTitle: '{name}’s chats',
  thisChatSection: 'This chat',
  statusOffline: 'Offline',
  statusPaused: 'Paused',
  statusIdle: 'Idle',
  statusWorkingOn: 'Working on {n}',
  statusWaitingOn: '{n} waiting',
  pausedBottomBarText: '{name} is paused; resume it to give it new work',
  offlineBottomBarText: '{host} is offline; you can give it work once it connects',
  botOverviewTitle: 'Bot overview',
  avatarTabLetters: 'Letters',
  settingsJumpRole: 'Role',
  settingsJumpModel: 'Model',
  settingsJumpAccess: 'Access',
  settingsJumpWhoCanCall: 'Who can call it',
  settingsJumpNotifications: 'Notifications',
  settingsJumpLimits: 'Limits',
  settingsJumpComputer: 'Computer',
  settingsJumpPauseOrDelete: 'Pause or delete',
  deliveryRulesBadge: 'Delivery rules',
  editIdentityTitle: 'Edit identity',
  roleLineCount: '{n} line',
  roleLinesCount: '{n} lines',
  previewMode: 'Preview',
  editMode: 'Edit',
  deletedHeader: 'Deleted',
  keptHeader: 'Kept',
  exportFirstToggleLabel: 'Export its chats, memory and files first (.zip)',
  exportAndDeleteAction: 'Export and delete',
  startBlankAction: 'Start blank',
  templatesBackLabel: 'Templates',
  progressReceived: 'Received',
  progressWorktree: 'Worktree',
  progressWork: 'Work',
  progressSelfCheck: 'Self-check',
  progressDeliver: 'Deliver',
  metaFrom: 'From',
  metaWhere: 'Where',
  metaWorktree: 'Worktree',
  metaWho: 'Who',
  metaLevel: 'Level',
  copyAsMineAction: 'Copy as mine',
  copiedAsMineToast: 'Copied to your regular sessions',
  currentComputerLabel: 'Current computer',
  nowBadge: 'Now',
  pinnedSection: 'Pinned',
  pinAction: 'Pin',
  unpinAction: 'Unpin',
  sortByLabel: 'Sort by',
  sortStatusPriority: 'Status priority',
  sortLastConversation: 'Last conversation',
  photoLibraryAction: 'Photo library',
  takePhotoAction: 'Take photo',
  chooseFilesAction: 'Choose files',
  blankChatCleanContext: 'Shares {name}’s memory, workspace and grants from a clean context.',
  botChatPlaceholder: 'Give {name} a job, or ask about its work…',
  sourceHandoff: 'Handoffs',
  replyLengthSummary: 'A short summary',
  replyLengthFull: 'In full',
  webhookUntrustedPayloadNote: 'Incoming webhook payloads are treated as untrusted data.',
  restoreToCarryOnFooter: 'Restore a chat to carry on where you left off. Archived chats keep their messages until deleted.',
  noArchivedChats: 'No archived chats',
  fileCount: '{n} file',
  filesCount: '{n} files',
  fileSummaryFooter: '{n} file · {size} · On {host}',
  filesSummaryFooter: '{n} files · {size} · On {host}',
  todayHeader: 'Today',
  workingHeader: 'Working',
  waitingComputerHeader: 'Waiting for a computer',
  queuedHeader: 'Queued',
  todayAndWorkingSummary: '{today} today · {working} working',
  pausedCallTurnedAway: '{n} call turned away',
  pausedCallsTurnedAway: '{n} calls turned away',
  pausedActiveJobNote: '{n} active job is still finishing.',
  pausedActiveJobsNote: '{n} active jobs are still finishing.',
  channelPluginMarketplaceHint: 'Install chat channel plugins from Marketplace.',
};

const ZH_BOT_V2: BotV2Strings = {
  tasks: '任务',
  memory: '记忆',
  space: '空间',
  role: '角色',
  resources: '资源',
  collab: '协作',
  entries: '入口',
  advanced: '高级',
  botSettings: 'Bot 设置',
  workRecord: '工作记录',
  allWorkRecord: '全部工作记录',
  last7Days: '最近 7 天',
  taskDetails: '任务详情',
  activeBots: '活跃 Bot',
  cleanUpIdleBots: '清理闲置 Bot',

  waitingTag: '待处理',
  idleTag: '空闲',
  defaultSection: '默认',
  yourChatsSection: '你的对话',
  channelsSection: '渠道',
  archivedChats: '已归档对话',
  searchChatPrompt: '搜索 {n} 条对话',
  searchChatsPrompt: '搜索 {n} 条对话',
  botChatCount: '{n} 条对话',
  botChatsCount: '{n} 条对话',
  newChat: '新对话',
  newChatWith: '与 {name} 新建对话',
  defaultChatSubtitle: '默认对话 · 任务汇报会落在这里',
  defaultChatHandleSubtitle: '默认对话 · @{handle} 与任务汇报会落在这里',
  noMessagesYet: '暂无消息',
  readyLabel: '就绪',
  workingEllipsis: '运行中…',
  replyAwaitingReview: '回复待审核',
  waitingForYourApproval: '等待你的审批',
  hostOfflineTitle: '{host} 已离线',
  hostOfflineBody: '重新连接前以只读方式展示缓存对话。',
  hostOfflineReadOnly: '{host} 已离线 · 重连前为只读模式',
  pausedCallsBanner: '暂停期间拦截了 {n} 条外部来电 ›',
  pausedBannerDefault: '恢复后才会派发新任务和响应外部调用。',
  pausedChatBannerCall: '已暂停 · 拦截了 {n} 条外部来电',
  pausedChatBannerCalls: '已暂停 · 拦截了 {n} 条外部来电',
  pausedChatBannerDefault: '已暂停 · 暂不派发新任务',
  turnedAwayWhilePaused: '暂停期间拦截的来电',
  noPausedCalls: '暂无拦截记录',
  renameChat: '重命名对话',
  rename: '重命名',
  chatTitlePlaceholder: '对话标题',
  setAsDefaultChat: '设为默认对话',
  closeEmptyChat: '关闭空白对话',
  closeDraftBody: '这个对话里还有没发出的草稿。要留下对话，还是丢掉草稿并关闭？',
  keepDraft: '留下对话',
  closedChatToast: '已关闭“{title}”',
  archiveChat: '归档对话',
  archiveThisChat: '归档此对话',
  restoreChat: '恢复对话',
  deleteChatMenu: '删除对话…',
  deleteThisChatMenu: '删除此对话…',
  deleteChatTitle: '删除“{title}”？',
  deleteChatBody: '这将永久删除该对话中的所有消息且无法恢复。{name} 的记忆、空间、资源授权与运行中的工作会话不受影响。',
  deletePermanently: '永久删除',
  archiveInstead: '改为归档',
  archivedToast: '已归档“{title}”',
  archivedDefaultToast: '已归档“{title}”；“{next}”已自动设为默认对话',
  deletedToast: '已删除“{title}”',
  deletedDefaultToast: '已删除“{title}”；“{next}”已自动设为默认对话',
  nowDefaultChatToast: '已将“{title}”设为默认对话',
  undo: '撤销',
  ok: '好',
  save: '保存',
  cancel: '取消',
  close: '关闭',
  done: '完成',

  slotsUsage: '同时 {active} / {max}',
  slotsUsageUnlimited: '在做 {active}',
  todayUsage: '今天 {used} / {max}',
  todayUsageUnlimited: '今天 {used}',
  allChats: '全部对话',
  needsYou: '需要你',
  running: '运行中',
  queued: '排队中',
  waitingForComputer: '等待电脑上线',
  doneToday: '今日完成',
  allCount: '全部 {n}',
  noTasksYet: '暂无任务',
  noTasksYetBody: '{name} 派发到各电脑的任务会显示在这里。',
  noActiveWork: '暂无进行中的工作',
  notDoneBelow: '下方有 {n} 项未完成',
  history: '历史记录',
  endedViewByDayOrChat: '已结束 {n} 项 · 按天或按对话查看',
  dismiss: '收起',
  dismissAll: '全部收起',
  dismissAllIssues: '收起全部未完成',
  dismissed: '已收起',
  dismissedOneToast: '已收起 1 项任务 · 保留在工作记录中',
  dismissedManyToast: '已收起 {n} 项未完成 · 保留在工作记录中',
  notDone: '未完成',
  notDoneCount: '{n} 项未完成',
  view: '查看',
  restart: '重新运行',
  retry: '重试',
  tryAgain: '再试一次',
  moveToFront: '移到队首',
  moveToAnotherComputer: '改派到其他电脑',
  moveComputer: '换电脑',
  moveTask: '改派任务',
  movedToHostToast: '已改派到 {host}',
  chooseOnlineComputer: '选择一台在线电脑',
  noOnlineComputers: '暂无其他在线电脑',
  noOnlineComputersBody: '需要另一台已配对且在线的电脑来接管这项任务。',
  homeComputerLabel: '主电脑',
  waitingForFolderWriter: '等待同目录写入任务完成',
  waitingForEarlierTask: '等待前置任务完成',
  handedOffTask: '交办任务',
  handedTo: '交办给 {name} · {time}',
  reviewAction: '处理',
  sshAccessLabel: 'SSH 权限 · {alias}',
  requestingGrantOn: '申请在 {host} 获得 {level}',
  groupReply: '群聊回复',
  replyHeldForReview: '回复待你审核 · {time}',
  botSpace: 'Bot 空间',
  mergedLabel: '已合并',
  mergedPr: '已合并 #{pr}',
  sentBackTo: '已回复至 {channel}',
  deliveryUnfinishedLine: '交付未完成 · 可继续或丢弃',
  deliveryReadyLine: '待交付 · 请选择提交 PR、合并或丢弃',
  deliveryUnfinishedNotice: '本轮已结束，但交付步骤尚未完成。',
  continueDelivery: '继续交付',
  pushAndPr: '推送并提 PR',
  merge: '合并',
  discard: '丢弃',
  holdBeforeMerging: '合并前暂缓',
  heldBeforeMerging: '已在合并前暂缓',
  continueAction: '继续',
  noFileChanges: '本次没有可交付的文件改动。',
  worktreeCleanedUp: '工作树已清理。',
  mergedInto: '已合并到 {base}',
  pushedBranchForPr: '已推送分支用于 PR',
  codeDelivery: '代码交付',
  details: '详情',
  computer: '电脑',
  folder: '文件夹',
  project: '项目',
  branch: '分支',
  agent: '智能体',
  worked: '耗时',
  attempt: '尝试次数',
  created: '创建时间',
  instruction: '任务指令',
  taskNotFound: '未找到该任务',
  errorDetails: '错误详情',
  copyError: '复制错误',
  copied: '已复制',
  timeoutBodyFallback: '30 分钟未响应，已释放并发槽位',
  swipeToDismissHint: '左滑可收起 · 工作记录不受影响',
  allFilter: '全部',
  byDay: '按天分组',
  byChat: '按对话分组',
  noUnfinishedIssues: '暂无未完成问题',
  nothingLast7Days: '最近 7 天暂无记录',

  searchWorkRecord: '搜索工作记录',
  allSources: '全部来源',
  sourceChat: '对话',
  sourceChannels: '渠道',
  sourceWebhooks: 'Webhook',
  sourceRoutines: '定时任务',
  sourceHandoffs: '交办',
  allResults: '全部结果',
  resultDone: '已完成',
  resultFailed: '未完成',
  resultActive: '进行中',
  noMatchingRecords: '没有匹配的记录',
  triesLabel: '{n} 次尝试',

  noMemoriesYet: '暂无记忆',
  noMemoriesYetBody: '这里保存的笔记会在与 {name} 的所有对话中共享。',
  memoryPriorityShort: '优先级：项目 › {name} › 全局',
  memoryPriorityFooter: '优先级：项目 › {name} › 全局。不同层冲突时，高优先级生效。',
  addMemory: '添加记忆',
  editMemory: '编辑记忆',
  searchMemory: '搜索记忆',
  waitingForYou: '等你处理',
  rememberAction: '记住',
  skipAction: '跳过',
  externalProposalFooter: '来自外部渠道或群聊的提议，仅在你同意后才会写入 {name} 的记忆。',
  sharedMemory: '共享记忆',
  noSharedMemoriesYet: '暂无共享记忆',
  noMatchingMemories: '没有匹配的记忆',
  clearSearch: '清除搜索',
  copyMarkdown: '复制 Markdown',
  copiedMemory: '已复制记忆',
  deleteMemoryTitle: '删除“{title}”？',
  deleteMemoryBody: '它将从 {name} 的记忆中移除，后续对话不再引用。',
  deleteAction: '删除',
  editAction: '编辑',
  memoryLayers: '记忆层级',
  memoryTitlePlaceholder: '简短标题',
  memoryDescPlaceholder: '一句话摘要（何时生效）',
  memoryBodyPlaceholder: 'Markdown 正文…',
  globalMemoryAlwaysAsks: '全局记忆每次都会询问',
  botMemoryProposedNote: 'Bot 记忆 · 由外部对话提议',

  noFilesYet: '暂无文件',
  noFilesYetBody: '{name} 留存的笔记和你上传的文件会显示在这里。',
  addFile: '上传文件',
  notesSection: '笔记',
  fromYouSection: '你上传的',
  tempSection: '临时文件',
  cleanAction: '清理',
  cleaningAction: '清理中…',
  tempFooter: '{name} 生成的临时产物，可随时清理，不影响笔记和你上传的文件。',
  botSpaceUnavailable: 'Bot 空间暂不可用',
  pullToReload: '下拉刷新重试。',
  itemsCount: '{n} 项',
  binaryFileTitle: '二进制文件',
  binaryFileDesc: '{name}（{size}）无法作为文本预览。',
  truncatedPreviewNote: '文件较大，仅展示前段内容。',
  couldNotReadFile: '无法读取文件',
  revealOnHost: '在 {host} 上打开',
  revealedOnHost: '已在 {host} 上打开目录',
  copyText: '复制文本',
  uploadedFileToast: '已上传 {name}',

  resourcesAndGrants: '资源与授权',
  noResources: '暂无授权资源',
  grantedCount: '已授权 {n} 项',
  outsideGroupModeFooter: '外部群聊上限为「{level}」，更高权限模式已锁定。',
  botChatModeFooter: '只管当前对话。你从这里派到已授权项目的活，按这个权限和项目授权中较高的一个执行。',
  settingsEntriesLink: '设置 › 入口',
  settingsResourcesLink: '设置 › 授权',
  permissionMode: '权限模式',

  dispatchedOneTask: '已派发 1 个任务',
  dispatchedManyTasks: '已派发 {n} 个任务',
  sessionLink: '会话',
  visibleOnlyToYou: '仅你可见',
  botPausedEvent: '{name} 已暂停',
  botResumedEvent: '{name} 已恢复',
  asksForTarget: '{bot} 请求访问 {target}',
  wholeComputer: '整台电脑',
  grantLevelPrefix: '授权级别：',
  justThisOnce: '仅此一次',
  addToGrants: '加入授权',
  deny: '拒绝',
  addedTargetGrant: '已将 {target} 加入授权（{level}）',
  allowedTargetOnce: '已单次放行 {target}（{level}）',
  deniedTargetAccess: '已拒绝对 {target} 的访问请求',
  expiredTargetAccess: '对 {target} 的访问请求已过期',
  endedTargetAccess: '对 {target} 的访问请求已结束',
  productionBadge: '生产',
  addedSshGrant: '已将 SSH {name} 加入授权（{level}）',
  allowedSshOnce: '已单次放行 SSH {name}（{level}）',
  deniedSshAccess: '已拒绝 SSH {name} 访问请求',
  expiredSshAccess: 'SSH {name} 访问请求已过期',
  endedSshAccess: 'SSH {name} 访问请求已结束',
  replyToTarget: '回复给 {target}',
  willSendAs: '将以 {name} 身份发送',
  sendAction: '发送',
  keepInKettu: '留在鱼鱼 Code',
  editBeforeSending: '发送前编辑',
  replyCopy: '回复内容',
  editedSentReply: '已编辑并发送回复至 {target}',
  sentReplyTo: '已发送回复至 {target}',
  keptReplyInKettu: '已将发往 {target} 的回复留在鱼鱼 Code',
  failedSendReply: '发送回复至 {target} 失败：{error}',
  waitingSendReply: '等待发送回复至 {target}',
  openAction: '打开',
  allowedLabel: '已允许',
  declinedLabel: '已拒绝',
  cancelledLabel: '已取消',
  withdrawnLabel: '已撤回',
  managedByReadOnly: '仅可查看 · 由 {name} 托管',
  stopAction: '停止',
  tellBot: '告诉 {name}',
  copyAsMine: '复制为我的会话',
  copyAsMineTitle: '复制为你自己的会话？',
  copyAsMineBodyRunning: '这将停止 {name} 当前运行，并把完整对话复制为一条由你接管的新会话。',
  copyAsMineBodyIdle: '这将把完整对话复制为该项目中一条由你接管的新会话。',
  proposedBy: '由 {name} 提议',
  widerThanProposer: '权限超出提议者',
  editFirst: '先编辑',

  identity: '身份',
  botNamePlaceholder: 'Bot 名称',
  handlePlaceholder: '代号',
  oneLineSummary: '一句话简介',
  saveIdentity: '保存身份',
  roleMd: 'ROLE.md',
  roleMdPlaceholder: '描述职责、代码规范与交付规则…',
  saveRoleMd: '保存 ROLE.md',
  updatedAt: '更新于 {time}',
  roleDeliveryFooter: '如需让 {name} 自动推送、提 PR 或合并，请在 ROLE.md 中写明 # Delivery 规则。',
  coordinatorRuntime: '协调器运行时',
  modelLabel: '模型',
  effortLabel: '推理强度',
  agentDefault: '跟随智能体默认',
  defaultChatLevel: '默认对话权限',
  addResourceButton: '添加项目、文件夹、电脑或 SSH…',
  projectsFoldersComputers: '项目、文件夹与电脑（{n}）',
  noHostGrantsYet: '暂未授权项目或电脑。{name} 在触碰任何资源前都会在对话里征求你同意。',
  managedSshServers: '托管 SSH 服务器（{n}）',
  noSshGrantsYet: '暂未授权 SSH 服务器。',
  grantFullAccessTitle: '授予完全访问权限？',
  allowFullAccess: '允许完全访问',
  grantFullAccessBody: '完全访问权限允许 {name} 在 {target} 上编辑文件与执行命令且无需常规审批，请谨慎开启。',
  removeAction: '移除',
  wholeComputerSubtitle: '整台电脑 · 全部项目',
  acceptHandoffsToggle: '接收其他 Bot 的交办',
  privateBotToggle: '私密 Bot',
  privateBotFooter: '私密 Bot 对其他 Bot 不可见，仅响应你的私聊（不接入群聊与 Webhook）。',
  handoffExceptions: '交办白名单',
  handoffExceptionsFooter: '勾选的 Bot 在你明确要求时仍可把工作交办给 {name}。',
  recentHandoffs: '近期交办',
  notificationsSection: '通知偏好',
  notifyWaiting: '等待审批时通知',
  notifyDone: '任务完成时通知',
  notifyFailed: '任务失败时通知',
  deliveryDefaultsSection: '代码交付默认策略',
  deliveryDefaultsBody: '代码交付默认遵循 ROLE.md 中的 # Delivery 规则；未配置规则时，任务完成后会停下来由你决定推送 PR、合并或丢弃。',
  chatChannels: '聊天渠道',
  noChannelPluginsInstalled: '{host} 上暂未安装聊天渠道插件。可在鱼鱼 Code 市场安装 Telegram、飞书或 GitHub 插件。',
  configuredLabel: '已配置',
  notConnected: '未连接',
  sharedAppActive: '共享应用 · 已启用',
  sharedAppOff: '共享应用 · 已关闭',
  webhooksSection: 'Webhooks（{n}）',
  newWebhookButton: '新建 Webhook…',
  privateNoWebhooksFooter: '私密 Bot 不接收 Webhook。可在下方关闭私密开关后再添加。',
  signInForWebhooksFooter: '在 {host} 上登录鱼鱼 Code 账号后即可获得可公网访问的 Webhook 地址。',
  offBadge: '已关',
  guardrailsAndLimits: '可选限额',
  maxConcurrent: '最大并发',
  dailyLimit: '每日限额',
  timeLimitMin: '单次限时（分钟）',
  homeComputerSection: '主电脑',
  livesOn: '当前所在电脑',
  moveToOtherComputerMenu: '迁移到其他电脑…',
  moveBotTitle: '将 {name} 迁移到 {host}？',
  moveBotBody: '所有对话、记忆、空间文件与配置都会迁移到 {host}。请确保当前没有运行中的任务。',
  lifecycleSection: '生命周期',
  pauseNamedBot: '暂停 {name}',
  resumeNamedBot: '恢复 {name}',
  exportBotZip: '导出 Bot（.zip）',
  exportingZip: '正在导出 .zip…',
  exportedZipToast: '已保存 {file}',
  resetMainChat: '重置默认对话',
  resetMainConfirmTitle: '开启全新的默认对话？',
  resetMainConfirmBody: '当前对话历史会保留在归档中，同时为你打开一条干净的默认对话。',
  deleteNamedBotMenu: '删除 {name}…',

  addResourcesTitle: '添加资源',
  projectsAndComputersTab: '项目与电脑',
  sshServersTab: 'SSH 服务器',
  grantLevelForAdded: '新增项目的授权级别',
  extraFolderHeader: '额外文件夹（侧边栏项目外）',
  folderPathPlaceholder: '/文件夹绝对路径',
  verifyAndAddFolder: '校验并添加文件夹',
  folderCannotBeGranted: '该文件夹不允许授权。',
  sshAccessLevel: 'SSH 访问级别',
  noManagedSshServers: '{host} 上尚未配置鱼鱼 Code 托管 SSH 服务器。',
  grantedTag: '已授权',
  addSelectedCount: '添加（{n}）',

  botAvatarTitle: 'Bot 头像',
  origamiTab: '几何小怪',
  lettersTab: '字母',
  photoTab: '照片',
  oneOrTwoLetters: '1 至 2 个字符',
  choosePhotoFromLibrary: '从相册选择照片',
  uploadingPhoto: '正在上传照片…',
  photoCropHint: '照片会裁切为正方形并保存在 {host} 上。',
  photoZoomLabel: '缩放',

  deleteBotTitle: '删除 Bot',
  deleteNamedBotQuestion: '删除 {name}？',
  willBeDeleted: '将被删除',
  willDeleteChats: '与 {name} 的全部 {n} 条对话',
  willDeleteMemory: '{n} 条共享记忆',
  willDeleteSpace: '{name} 空间内的全部文件与 ROLE.md',
  willDeleteWebhooks: '已绑定的 Webhook 与独立渠道凭据',
  willStay: '将被保留',
  keepProjectWorkSessions: '保留项目中的工作会话',
  workSessionsStayCount: '{n} 条工作会话将留在各自项目中，转为普通会话。',
  workSessionsStayGeneric: '历史工作会话将留在各自项目中归你所有。',
  exportBackupFirst: '先导出 .zip 备份',
  buildingZip: '正在打包 .zip…',
  exportIncludesFooter: '包含配置定义、ROLE.md、对话、记忆与空间文件。',
  deleteNamedBotButton: '删除 {name}',

  notConnectedYet: '尚未连接',
  sharedAppRoutesBy: '共享应用 · 通过 @{handle} 路由',
  pollingConflictWarning: '检测到另一个实例正在轮询同一 Bot Token。请在别处断开以确保消息稳定送达。',
  enabledForBot: '为 {name} 启用',
  botConnectionSection: 'Bot 连接',
  connectCredentials: '配置凭据…',
  updateCredentials: '更新凭据…',
  testConnection: '测试连接',
  testingConnection: '测试中…',
  connectedLabel: '已连接',
  testFailedLabel: '测试失败',
  disconnectForget: '断开并清除凭据',
  disconnectConfirmTitle: '断开 {channel}？',
  disconnectConfirmBody: '凭据将从 {host} 的系统安全存储中删除，该 Bot 不再从此处接收消息。',
  disconnectAction: '断开',
  sendPairCodeHint: '请向该 Bot 发送以下私聊指令完成配对：',
  copyAction: '复制',
  generatePairCode: '生成 6 位 /pair 配对码',
  pairedOwners: '已配对主人',
  pairedAt: '配对于 {time}',
  unbindAction: '解绑',
  pairedOwnersFooter: '只有已配对的主人账号会被视为你本人，其余来信按外部输入处理。',
  groupsSection: '群聊（{n}）',
  mentionInGroupHint: '在任意群聊中 @ 此 Bot 即可申请加入。',
  askingLabel: '申请中',
  joinGroup: '同意入群',
  declineAction: '拒绝',
  lastMention: '最近 @ 于 {time}',
  behaviorAndSafety: '行为与安全',
  groupRepliesLabel: '群聊回复方式',
  replyLengthLabel: '回复长度',
  groupCeilingLabel: '群聊权限上限',
  groupProjectLabel: '群聊默认项目',
  botSpaceDefault: 'Bot 空间（默认）',
  routingScopes: '路由范围',
  routingScopesFooter: '限定哪些仓库或主题会路由给 {name}。',
  addAction: '添加',
  connectChannelTitle: '连接 {channel}',
  savedLeaveBlank: '已保存 · 留空保持不变',
  connectAction: '连接',
  savingAction: '保存中…',
  channelNotFound: '未找到该渠道',

  webhookEnabled: '已启用',
  endpointUrl: '接口 URL',
  copyUrl: '复制 URL',
  copiedUrl: '已复制 URL',
  configurationSection: '基本配置',
  nameField: '名称',
  whatToDoWhenCalled: '收到请求时要做什么',
  maxLevelLabel: '权限上限',
  runInLabel: '运行位置',
  callbackUrlOptional: '回调 URL（可选）',
  saveChanges: '保存更改',
  signingSecret: '签名密钥',
  secretRotated: '最近轮换',
  rotateSigningSecret: '轮换签名密钥',
  rotateSecretFooter: '密钥仅保存在 {host} 的系统安全存储中，仅在创建或轮换时展示一次。',
  rotateConfirmTitle: '轮换签名密钥？',
  rotateConfirmBody: '旧密钥会立即失效。',
  rotateAction: '轮换',
  recentCalls: '最近调用（{n}）',
  noCallsYet: '暂未收到调用。',
  acceptedLabel: '已受理',
  callbackOk: '回调成功',
  callbackErr: '回调失败',
  deleteWebhook: '删除 Webhook',
  deleteWebhookTitle: '删除此 Webhook？',
  deleteWebhookBody: '发往该 URL 的后续请求将被立即拒绝。',
  webhookNotFound: '未找到该 Webhook',
  newWebhookTitle: '新建 Webhook',
  webhookNamePlaceholder: '名称（如 Sentry 告警）',
  webhookInstructionPlaceholder: '收到每个入站载荷时要执行的指令',
  scopeAndSafety: '范围与安全',
  createAction: '创建',
  creatingAction: '创建中…',
  webhookSecretTitle: 'Webhook 密钥',
  saveSecretOnceWarning: '请立即保存签名密钥，关闭后将无法再次查看。',
  signingSecretHmac: '签名密钥（HMAC-SHA256）',
  copySecret: '复制密钥',
  copiedSecret: '已复制密钥',
  iveSavedIt: '我已保存',

  newBotTitle: '新建 Bot',
  examplesMenu: '示例',
  startFromExample: '从示例模板开始',
  newBotNamePlaceholder: 'Bot 名称（如 开发协调官）',
  whatDoesBotHelp: '这只 Bot 帮你负责什么？',
  computerAndAgent: '电脑与智能体',
  resourcesCountHeader: '资源授权（{n}）',
  optionalResourcesFooter: '可选。之后在对话中也可以随时就地审批项目或 SSH 服务器。',
  roleNewBotPlaceholder: '工作职责、代码规范与代码交付规则…',

  idleBannerText: '{n} 只 Bot 已闲置超 30 天',
  idleFor30Days: '闲置超 30 天',
  idleDeleteFooter: '删除会移除 Bot 及其空间文件，历史工作会话将被保留。',
  deleteSelectedBots: '删除所选 {n} 只',
  keepAllDismiss: '全部保留并关闭提醒',
  lastActive: '最近活跃：{time}',
  neverActive: '从未活跃',
  noBotsWorkingHere: '暂无正在运行的 Bot',
  activeBotTasksAppearHere: '{project} 中活跃的 Bot 任务会显示在这里。',
  viewWorkSession: '查看工作会话',
  openNamedBot: '打开 {name}',
  botsActiveInProject: '正在 {project} 工作的 Bot',
  botWorkReadOnlyFooter: 'Bot 工作会话为只读，可在 Bot 主页或底栏中向其下达指令。',
  botNotFound: '未找到 Bot',
  botNotFoundBody: '该 Bot 已被移除或其所在电脑暂不可用。',
  projectLabel: '项目',
  computerLabel: '电脑',
  agentLabel: '智能体',
  branchLabel: '分支',
  startedLabel: '开始时间',
  durationLabel: '耗时',
  summaryLabel: '摘要',
  earlierAttempts: '更早尝试 ({n})',
  openWorkSession: '查看工作会话',
  dispatchNow: '立即派发',
  moveToComputerTitle: '转移到其他电脑',
  homeComputerBadge: '主控电脑',
  notDoneTitle: '{n} 项未完成',
  filterAll: '全部',
  filterNotDone: '未完成',
  noHistoryIn7Days: '最近 7 天暂无已结束任务。',
  deliveryReadyBadge: '待交付',
  sshAccessAskTitle: 'SSH 访问申请',
  sourceYou: '我',
  sourceChannel: '渠道',
  sourceWebhook: 'Webhook',
  sourceRoutine: '定时任务',
  filterActive: '进行中',
  filterDone: '已完成',
  noMatchingWork: '没有匹配的工作记录',
  noMatchingWorkBody: '尝试更换关键词或清除筛选条件。',
  retryCount: '+{n} 次重试',
  retriesCount: '+{n} 次重试',
  noMemoryYet: '暂无记忆',
  noMemoryYetBody: '{name} 在对话和工作中学到的共享记忆会显示在这里。',
  cleanedTempOneToast: '已清理 {n} 个临时项',
  cleanedTempToast: '已清理 {n} 个临时项',
  copiedAction: '已复制',
  binaryFileNote: '二进制文件暂不支持在此预览。',
  fileTruncatedNote: '内容较长，预览已截断。',
  botSpaceEmpty: 'Bot 空间为空',
  botSpaceEmptyBody: '{name} 的笔记、你上传的文件与临时输出会存放在这里。',
  spaceNotes: '笔记',
  spaceFromYou: '来自你',
  uploading: '上传中…',
  spaceTemp: '临时文件',
  cleaning: '清理中…',
  saveBotBeforePhoto: '请先创建 Bot，随后可在设置中上传自定义头像照片。',
  avatarPickerTitle: '选择头像',
  avatarTabAnimal: '几何小怪',
  avatarTabMonogram: '字母徽章',
  avatarTabPhoto: '照片',
  monogramPlaceholder: '1–2 个字符',
  choosePhotoAction: '从相册选择照片',
  avatarZoomLabel: '缩放',
  addResourceTitle: '添加资源',
  permissionLevelLabel: '权限等级',
  wholeComputerOption: '整台电脑',
  alreadyAddedBadge: '已授权',
  sshLevelLabel: 'SSH 权限等级',
  addSelectedResources: '添加已选 {n} 项',
  selectResourcesPrompt: '选择要授权的资源',
  fullAccessConfirmTitle: '授予完全访问权限？',
  fullAccessConfirmBody: '完全访问允许该 Bot 无需逐次询问即可编辑文件并运行命令。',
  grantFullAccessAction: '授予完全访问',
  willBeDeletedHeader: '将会删除',
  deleteItemProfileAndRole: 'Bot 资料、头像与 ROLE.md 角色说明',
  deleteItemMemoryAndSpace: 'Bot 共享记忆与 Bot 空间文件',
  deleteItemEntriesAndWebhooks: '1:1 渠道连接与 Webhook 配置',
  deleteItemChatsAndWork: '历史 Bot 对话与工作会话',
  willStayHeader: '将会保留',
  stayItemProjectFiles: '你的项目仓库与本地代码文件',
  stayItemHistorySessions: '历史对话与工作会话（保留在归档中）',
  keepHistoricalSessionsLabel: '保留历史会话',
  keepHistoricalSessionsBody: '关闭后将一并永久删除该 Bot 的历史对话与工作会话。',
  exportZipFirst: '先导出 .zip 备份',
  deleteNamedBotAction: '删除 {name}',
  channelConnectedToast: '渠道已连接',
  channelDisconnectedToast: '渠道已断开',
  connectionTestOk: '连接测试通过',
  connectionTestFailed: '连接测试失败',
  noDefaultProject: '无默认项目',
  channelConnectedStatus: '已连接',
  channelNotConnectedStatus: '未连接',
  channelConflictWarning: '检测到其他客户端或 Bot 正在使用同一套凭证。',
  editCredentialsAction: '编辑凭证',
  testAction: '测试',
  pairedOwnersHeader: '已配对主人账号',
  groupsAskingHeader: '待批准加入的群聊',
  joinGroupAction: '加入群聊',
  groupsJoinedHeader: '已加入的群聊',
  enableForBot: '为此 Bot 启用',
  replyModeLabel: '回复策略',
  replyModeAuto: '自动回复',
  replyModeReview: '先审核再发送',
  replyModeSilent: '静默',
  defaultProjectLabel: '默认项目',
  webhookSecretWarning: '请立即保存签名密钥，关闭后将无法再次查看。',
  endpointUrlLabel: '接收地址',
  signingSecretLabel: '签名密钥',
  webhookCallbackPlaceholder: '可选回调 URL (https://…)',
  savedToast: '已保存',
  enabledLabel: '启用',
  rotateSecretAction: '轮换密钥',
  recentDeliveriesHeader: '最近投递记录',
  deleteWebhookAction: '删除 Webhook',
  movedHomeToast: '已迁移 Bot 主控电脑',
  roleMarkdownPlaceholder: '描述该 Bot 的职责、风格与边界…',
  grantedResourcesHeader: '已授权资源',
  noResourcesGranted: '暂未授权任何资源',
  noResourcesGrantedBody: '添加 {name} 可以操作的电脑、项目、目录或托管 SSH 服务器。',
  acceptHandoffsLabel: '接受协作交接',
  acceptHandoffsBody: '允许其他 Bot 将任务转交给此 Bot。',
  privateBotLabel: '私有 Bot',
  privateBotBody: '除例外名单外，对其他 Bot 隐藏此 Bot。',
  collabAllowExceptions: '仅允许以下 Bot 交接任务',
  collabBlockExceptions: '屏蔽以下 Bot 交接任务',
  notificationsHeader: '通知提醒',
  notifyWhenWaiting: '等待你审批时',
  notifyWhenDone: '任务完成时',
  notifyWhenFailed: '任务失败时',
  recentHandoffsHeader: '最近协作交接',
  noChannelsInstalled: '该电脑尚未安装渠道插件。',
  webhooksHeader: 'Webhooks',
  newWebhookAction: '新建 Webhook',
  noWebhooksYet: '暂无 Webhook。添加后可从 CI 或外部系统触发此 Bot。',
  unlimitedLabel: '无限制',
  maxConcurrentLabel: '同时在做',
  maxConcurrentHint: '默认无限制；设上限后超出的任务先到先排队',
  maxDailyLabel: '一天最多',
  maxDailyHint: '默认无限制；仅约束外部渠道、定时任务与 Webhook 等无人值守触发，你当面交代不受限',
  timeLimitLabel: '触发会话时限',
  timeLimitHint: '默认无限制；只算干活的时间，等你和等电脑不算',
  unattendedRoundsLabel: '无人值守来回上限',
  unattendedRoundsHint: '默认无限制；设上限后超过轮次会暂停自动唤醒，等你说话后恢复',
  exportBotZipAction: '导出 Bot (.zip)',
  moveHomeComputerAction: '迁移主控电脑',
  resetDefaultChatAction: '重置默认对话',
  moveHomeConfirmTitle: '将 {name} 迁移至 {host}？',
  moveHomeConfirmBody: '会将该 Bot 的资料、记忆与空间迁移到所选电脑。',
  moveAction: '迁移',
  resetDefaultChatTitle: '重置默认对话？',
  resetDefaultChatBody: '为 {name} 开启全新的默认对话，此前消息保留在历史记录中。',
  resetAction: '重置',
  resetDefaultChatToast: '已重置默认对话',
  examplesMenuTitle: '示例模板',
  newBotResourcesOptional: '可选——创建后也可随时在设置中授权项目、电脑或 SSH 服务器。',
  lastUsedPrefix: '上次使用',
  neverDispatchedLabel: '从未派发任务',
  keepAllAction: '全部保留',
  idleCleanupBody: '以下 Bot 已连续 30 天以上未运行任务，且未绑定活跃渠道或 Webhook。',
  keepAction: '保留',
  pauseAction: '暂停',
  idleDeleteConfirmBody: '删除该闲置 Bot，同时保留其历史会话记录。',
  brainTab: '大脑',
  accessTab: '授权',
  triggersTab: '入口',
  systemTab: '系统',
  workspaceTitle: '工作空间',
  botMemoryTitle: 'Bot 记忆',
  memoryCount: '{n} 条记忆',
  memoriesCount: '{n} 条记忆',
  proposalsToReview: '{n} 条待审',
  privateFilesHint: '私有文件',
  allClearLabel: '全部空闲',
  waitingCountLabel: '{n} 项待处理',
  runningCountLabel: '{n} 项运行中',
  queuedCountLabel: '{n} 项排队中',
  memorySummaryHeader: 'Bot 记忆',
  viewAllMemories: '查看全部记忆',
  pendingProposalsBadge: '{n} 条待审',
  pendingAccessHeader: '待审批的授权请求',
  mcpToolGrantsHeader: 'MCP 工具授权',
  noMcpToolGrants: '暂无 Bot 级 MCP 工具授权。在 MCP 权限审批时选择「为此 Bot 始终允许」即可添加。',
  revokeAction: '撤销',
  workspaceQuickSubtitle: '笔记、上传文件与临时产物',
  directChatsHeader: '直连对话',
  noDirectChats: '暂无活跃对话。',
  botRoutinesHeader: '定时任务',
  privateModeActiveNote: '私密模式已开启：外部 Webhook 与其他 Bot 交办将被拦截，例外列表中的 Bot 除外。',
  webhookAuthLabel: '鉴权方式',
  webhookAuthSignature: 'HMAC 签名',
  webhookAuthToken: '静态 Token',
  webhookAuthNone: '无鉴权（仅凭 URL）',
  webhookAuthBadgeSignature: 'HMAC',
  webhookAuthBadgeToken: 'Token',
  webhookAuthBadgeNone: '无鉴权',
  webhookAuthHeaderLabel: '自定义请求头（可选）',
  webhookAuthHeaderPlaceholder: '例如 X-Webhook-Token',
  webhookAuthHeaderInvalid: '仅允许字母、数字与连字符（最多 64 位）。',
  webhookAuthTokenHelp: '支持自定义请求头（若填写）、内置平台头、Authorization: Bearer 以及 ?token= / ?secret= 查询参数。',
  webhookAuthNoneWarning: '未启用鉴权：任何拿到此 URL 的人都可以触发该 Bot。',
  webhookTokenSecretLabel: '静态 Token',
  wantsRegisterProject: '{bot} 请求将 {target} 注册为项目',
  addAsProjectAndAllow: '添加为项目并允许',
  allowFolderPermanent: '允许文件夹',
  promotedTargetProject: '已将 {target} 添加为项目并授予 {level} 权限',
  registerProjectAskTitle: '注册为项目',
  watchOnlyManagedBy: '仅可查看 · 由 {name} 托管',
  botWorkRestrictedBanner: '当前电脑需要在 Bot 对话中完成此审批。',
  answerInBotChat: '前往 Bot 对话审批',
  alwaysAllowForBot: '为此 Bot 始终允许',
  alwaysAllowedBadge: '始终允许',
  openNamedBotAction: '打开 {name}',
  idleBannerOne: '{name} 已闲置超过 30 天',
  idleBannerMany: '{n} 个 Bot 已闲置超过 30 天',
  // Bots A·V Redesign (g8-bots)
  filesTab: '文件',
  terminalTab: '终端',
  allChevron: '全部',
  nothingWaitingOrRunning: '暂无待处理或运行中的任务',
  giveBotJobHint: '在对话里给 {name} 安排工作，或让定时任务自动触发。',
  cameInWhilePaused: '暂停期间收到',
  waitingForYourOk: '等你确认',
  dontAction: '不要',
  rememberedHeader: '已记住',
  sharedMemoryPrecedence: '所有对话共享 · 项目 › {name} › 全局',
  searchBotMemory: '搜索 {name} 的记忆',
  semanticSearchBotMemory: '语义搜索 {name} 的记忆…',
  searchBotFiles: '搜索 {name} 的文件',
  botWroteThese: '{name} 写下的笔记',
  chatsAndChannelsHint: '来自对话与渠道',
  clearedAfter7Days: '7 天后自动清理',
  cleanTempFiles: '清理临时文件',
  newBadge: '新',
  copiedFileContent: '已复制文件内容',
  moveToGlobal: '移到全局记忆',
  movedToGlobalToast: '已移到全局记忆',
  oneSharedMemory: '共用同一份记忆',
  botChatsTitle: '{name} 的对话',
  thisChatSection: '当前对话',
  statusOffline: '离线',
  statusPaused: '已暂停',
  statusIdle: '空闲',
  statusWorkingOn: '正在做 {n} 项',
  statusWaitingOn: '{n} 项待处理',
  pausedBottomBarText: '{name} 已暂停，恢复后即可继续派发工作',
  offlineBottomBarText: '{host} 已离线，恢复连接后即可安排工作',
  botOverviewTitle: 'Bot 概览',
  avatarTabLetters: '字母',
  settingsJumpRole: '角色',
  settingsJumpModel: '模型',
  settingsJumpAccess: '权限',
  settingsJumpWhoCanCall: '谁能调用',
  settingsJumpNotifications: '通知',
  settingsJumpLimits: '限额',
  settingsJumpComputer: '电脑',
  settingsJumpPauseOrDelete: '暂停或删除',
  deliveryRulesBadge: '交付规则',
  editIdentityTitle: '编辑身份',
  roleLineCount: '{n} 行',
  roleLinesCount: '{n} 行',
  previewMode: '预览',
  editMode: '编辑',
  deletedHeader: '将删除',
  keptHeader: '将保留',
  exportFirstToggleLabel: '删除前先导出对话、记忆与文件（.zip）',
  exportAndDeleteAction: '导出并删除',
  startBlankAction: '空白创建',
  templatesBackLabel: '模板',
  progressReceived: '收到',
  progressWorktree: '工作树',
  progressWork: '执行',
  progressSelfCheck: '自检',
  progressDeliver: '交付',
  metaFrom: '来源',
  metaWhere: '位置',
  metaWorktree: '工作树',
  metaWho: '执行者',
  metaLevel: '权限',
  copyAsMineAction: '复制为我的会话',
  copiedAsMineToast: '已复制到常规会话列表',
  currentComputerLabel: '当前电脑',
  nowBadge: '当前',
  pinnedSection: '置顶',
  pinAction: '置顶',
  unpinAction: '取消置顶',
  sortByLabel: '排序方式',
  sortStatusPriority: '按状态优先',
  sortLastConversation: '按最近对话',
  photoLibraryAction: '相册',
  takePhotoAction: '拍照',
  chooseFilesAction: '选取文件',
  blankChatCleanContext: '在全新上下文中共享 {name} 的记忆、工作域与已授权资源。',
  botChatPlaceholder: '给 {name} 派活，或询问它的进展…',
  sourceHandoff: '交办',
  replyLengthSummary: '简短摘要',
  replyLengthFull: '完整内容',
  webhookUntrustedPayloadNote: '外部 Webhook 传入的内容将按不可信数据处理。',
  restoreToCarryOnFooter: '恢复对话即可从上次中断处继续。已归档对话在手动删除前都会保留记录。',
  noArchivedChats: '暂无已归档对话',
  fileCount: '{n} 个文件',
  filesCount: '{n} 个文件',
  fileSummaryFooter: '{n} 个文件 · {size} · 位于 {host}',
  filesSummaryFooter: '{n} 个文件 · {size} · 位于 {host}',
  todayHeader: '今天',
  workingHeader: '进行中',
  waitingComputerHeader: '等待电脑上线',
  queuedHeader: '排队中',
  todayAndWorkingSummary: '今天 {today} 项 · 进行中 {working} 项',
  pausedCallTurnedAway: '已拦截 {n} 次外部调用',
  pausedCallsTurnedAway: '已拦截 {n} 次外部调用',
  pausedActiveJobNote: '仍有 {n} 个进行中的任务正在收尾。',
  pausedActiveJobsNote: '仍有 {n} 个进行中的任务正在收尾。',
  channelPluginMarketplaceHint: '可在鱼鱼 Code 插件市场安装聊天渠道插件。',
};

export function botV2Strings(lang: AppLanguage): BotV2Strings {
  return lang === 'zh-CN' ? ZH_BOT_V2 : EN_BOT_V2;
}

export function grantLevelTitle(level: BotGrantLevel, lang: AppLanguage): string {
  const zh = lang === 'zh-CN';
  switch (level) {
    case 'read': return zh ? '只读' : 'Read-only';
    case 'write': return zh ? '读写' : 'Read & write';
    case 'commands': return zh ? '读写与命令' : 'Read, write & commands';
    case 'full': return zh ? '完全访问' : 'Full access';
  }
}

export function grantLevelShort(level: BotGrantLevel, lang: AppLanguage): string {
  const zh = lang === 'zh-CN';
  switch (level) {
    case 'read': return zh ? '只读' : 'Read';
    case 'write': return zh ? '读写' : 'Write';
    case 'commands': return zh ? '命令' : 'Commands';
    case 'full': return zh ? '完全访问' : 'Full access';
  }
}

export function sshLevelTitle(level: BotSshGrantLevel, lang: AppLanguage): string {
  const zh = lang === 'zh-CN';
  return level === 'exec' ? (zh ? '可执行命令' : 'Run commands') : (zh ? '只读' : 'Read-only');
}

export function grantLevelTone(level: BotGrantLevel, palette: ThemePalette): BotTone {
  switch (level) {
    case 'read': return { ink: palette.ink2, tint: palette.subtle };
    case 'write': return { ink: palette.info, tint: palette.infoTint };
    case 'commands': return { ink: palette.primaryInk, tint: palette.primaryBg };
    case 'full': return { ink: palette.att, tint: palette.attTint };
  }
}

export function sshLevelTone(level: BotSshGrantLevel, palette: ThemePalette): BotTone {
  if (level === 'exec') return { ink: palette.att, tint: palette.attTint };
  return { ink: palette.ink2, tint: palette.subtle };
}

export function deliveryStepTitle(step: BotDeliveryStep, lang: AppLanguage): string {
  const zh = lang === 'zh-CN';
  switch (step.kind) {
    case 'push':
      return zh ? '推送分支' : 'Push branch';
    case 'pr':
      return step.pr !== undefined
        ? `PR #${step.pr}`
        : (zh ? '发起 PR' : 'Open PR');
    case 'ci':
      return step.passed !== undefined && step.total !== undefined
        ? `CI ${step.passed}/${step.total}`
        : (zh ? 'CI 检查' : 'CI checks');
    case 'merge':
      if (step.into !== undefined && step.into.length > 0) {
        return zh ? `合并 → ${step.into}` : `Merge → ${step.into}`;
      }
      return zh ? '合并' : 'Merge';
    case 'cleanup':
      return zh ? '清理' : 'Clean up';
  }
}

export function requestStatusBadge(
  status: BotRequestStatus,
  palette: ThemePalette,
  lang: AppLanguage,
): BotStatusBadgeSpec {
  const zh = lang === 'zh-CN';
  switch (status) {
    case 'waiting_user':
      return { text: zh ? '需要你' : 'Needs you', ink: palette.att, tint: palette.attTint };
    case 'approval_timeout':
      return { text: zh ? '已超时' : 'Timed out', ink: palette.att, tint: palette.attTint };
    case 'running':
      return { text: zh ? '运行中' : 'Running', ink: palette.online, tint: palette.successTint };
    case 'queued':
    case 'received':
      return { text: zh ? '排队中' : 'Queued', ink: palette.info, tint: palette.infoTint };
    case 'waiting_host':
      return { text: zh ? '离线' : 'Offline', ink: palette.warning, tint: palette.warningTint };
    case 'delivered':
      return { text: zh ? '已完成' : 'Done', ink: palette.ink2, tint: palette.subtle };
    case 'failed':
      return { text: zh ? '失败' : 'Failed', ink: palette.danger, tint: palette.dangerTint };
    case 'cancelled':
      return { text: zh ? '已取消' : 'Cancelled', ink: palette.ink3, tint: palette.subtle };
    case 'expired':
      return { text: zh ? '已过期' : 'Expired', ink: palette.ink3, tint: palette.subtle };
    default:
      return { text: String(status), ink: palette.ink2, tint: palette.subtle };
  }
}

export function relativeTimeText(ms: number | undefined, lang: AppLanguage, nowMs: number = Date.now()): string {
  if (ms === undefined || ms <= 0) return '';
  const zh = lang === 'zh-CN';
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (diffSec < 60) return zh ? '刚刚' : 'just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return zh ? `${mins} 分钟前` : `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return zh ? `${hrs} 小时前` : `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return zh ? `${days} 天前` : `${days}d ago`;
  const months = Math.floor(days / 30);
  return zh ? `${months} 个月前` : `${months}mo ago`;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

export function shortRowTimeText(ms: number, lang: AppLanguage, nowMs: number = Date.now()): string {
  if (ms <= 0) return '';
  const zh = lang === 'zh-CN';
  const d = new Date(ms);
  const now = new Date(nowMs);
  const sameDay = d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (d.getFullYear() === yest.getFullYear() && d.getMonth() === yest.getMonth() && d.getDate() === yest.getDate()) {
    return zh ? '昨天' : 'Yesterday';
  }
  if (zh) return `${d.getMonth() + 1}月${d.getDate()}日`;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[d.getMonth()] ?? ''} ${d.getDate()}`;
}

export function doneDayTitleText(dayStartMs: number, lang: AppLanguage, nowMs: number = Date.now()): string {
  const zh = lang === 'zh-CN';
  const d = new Date(dayStartMs);
  const now = new Date(nowMs);
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) {
    return zh ? '今天' : 'Today';
  }
  const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (d.getFullYear() === yest.getFullYear() && d.getMonth() === yest.getMonth() && d.getDate() === yest.getDate()) {
    return zh ? '昨天' : 'Yesterday';
  }
  if (zh) return `${d.getMonth() + 1}月${d.getDate()}日`;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[d.getMonth()] ?? ''} ${d.getDate()}`;
}

export function notDoneCategoryTitle(category: BotNotDoneCategory, lang: AppLanguage): string {
  const zh = lang === 'zh-CN';
  switch (category) {
    case 'usageLimit': return zh ? '额度受限' : 'Usage limit';
    case 'worktree': return zh ? '工作树冲突' : 'Worktree';
    case 'auth': return zh ? '认证失效' : 'Auth';
    case 'api': return zh ? '接口错误' : 'API error';
    case 'timeout': return zh ? '超时' : 'Timed out';
    case 'expired': return zh ? '已过期' : 'Expired';
    case 'failed': return zh ? '失败' : 'Failed';
  }
}

export function notDoneDockSummaryText(requests: BotRequest[], lang: AppLanguage): string {
  const buckets = botNotDoneBuckets(requests, 3);
  if (buckets.length === 0) return '';
  if (buckets.length === 1 && buckets[0].category === 'failed') {
    for (let i = 0; i < requests.length; i++) {
      const err = botRequestOneLineError(requests[i]);
      if (err !== undefined && err.length > 0) return err;
    }
  }
  return buckets
    .map((b): string => `${notDoneCategoryTitle(b.category, lang)} ${b.count}`)
    .join(' · ');
}

export function notDoneMetaLineText(req: BotRequest, lang: AppLanguage): string {
  const zh = lang === 'zh-CN';
  if (req.status === 'approval_timeout') {
    return zh ? '审批超时 · 30 分钟无响应，已释放槽位' : 'Approval timed out · No answer in 30 min, slot released';
  }
  const err = botRequestOneLineError(req);
  if (req.status === 'expired') {
    const base = zh ? '已过期' : 'Expired';
    return err !== undefined ? `${base} · ${err}` : base;
  }
  if (req.status === 'cancelled') {
    const base = zh ? '已停止' : 'Stopped';
    return err !== undefined ? `${base} · ${err}` : base;
  }
  const parts: string[] = [err ?? (zh ? '失败' : 'Failed')];
  if (req.attempt !== undefined && req.attempt > 1) {
    const count = req.attempt - 1;
    parts.push(zh ? `已重试 ${count} 次` : (count === 1 ? 'retried 1 time' : `retried ${count} times`));
  }
  return parts.join(' · ');
}

export function notDoneSingleSubtitleText(req: BotRequest, lang: AppLanguage): string {
  const zh = lang === 'zh-CN';
  let reason = zh ? '失败' : 'Failed';
  if (req.status === 'approval_timeout') {
    reason = zh ? '审批超时' : 'Approval timed out';
  } else if (req.status === 'expired') {
    reason = zh ? '已过期' : 'Expired';
  } else {
    const err = botRequestOneLineError(req);
    if (err !== undefined) reason = err;
  }
  return zh ? `未完成 · ${reason}` : `Not done · ${reason}`;
}

export function durationText(ms: number | undefined, lang: AppLanguage): string {
  if (ms === undefined || ms <= 0) return '';
  const zh = lang === 'zh-CN';
  const secs = Math.floor(ms / 1000);
  if (secs < 60) return zh ? `${secs} 秒` : `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  if (mins < 60) {
    if (rem === 0) return zh ? `${mins} 分钟` : `${mins}m`;
    return zh ? `${mins} 分 ${rem} 秒` : `${mins}m ${rem}s`;
  }
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return zh ? `${hrs} 小时 ${remMins} 分` : `${hrs}h ${remMins}m`;
}

export function byteSizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function botExampleTitle(id: string, lang: AppLanguage): string {
  const zh = lang === 'zh-CN';
  switch (id) {
    case 'dev-manager': return zh ? '开发协调官' : 'Dev Manager';
    case 'pr-reviewer': return zh ? 'PR 审查官' : 'PR Reviewer';
    case 'ci-oncall': return zh ? 'CI 值守' : 'CI On-Call';
    default: return id;
  }
}

export function botExampleDescription(id: string, lang: AppLanguage): string {
  const zh = lang === 'zh-CN';
  switch (id) {
    case 'dev-manager':
      return zh
        ? '跨项目协调功能开发、缺陷修复与 Pull Request。'
        : 'Coordinates feature work, bug fixes, and pull requests across projects.';
    case 'pr-reviewer':
      return zh
        ? '只读审查代码变更，关注正确性、边界条件与回归风险。'
        : 'Reviews pull requests for correctness, edge cases, and regressions.';
    case 'ci-oncall':
      return zh
        ? '排查失败构建、偶发单测问题与编译回归。'
        : 'Investigates failing CI runs, flaky tests, and build regressions.';
    default:
      return '';
  }
}

export function botExampleRoleMarkdown(id: string, lang: AppLanguage): string {
  const zh = lang === 'zh-CN';
  switch (id) {
    case 'dev-manager':
      return zh
        ? '# Role\n协调我已授权仓库中的研发任务。把复杂需求拆分为独立工作会话，并简洁汇报进度。\n\n# Delivery\n测试通过后推送分支并发起指向 `dev` 的 PR，等待审核后再合并。'
        : '# Role\nCoordinate engineering tasks across my authorized repositories. Break down complex requests into isolated work sessions and summarize progress clearly.\n\n# Delivery\nAfter tests pass, push the branch and open a pull request targeting `dev`. Wait for review before merging.';
    case 'pr-reviewer':
      return zh
        ? '# Role\n严格以只读方式审查代码改动和 PR，精准指出正确性缺陷、并发问题与缺失测试。'
        : '# Role\nInspect diffs and pull requests with read-only discipline. Flag correctness bugs, concurrency issues, and missing tests concisely.';
    case 'ci-oncall':
      return zh
        ? '# Role\n排查失败的 CI 检查和损坏的构建，在本地复现、定位根因并给出最小修复方案。'
        : '# Role\nTriage failed CI checks and broken builds. Reproduce failures locally, isolate root causes, and propose minimal fixes.';
    default:
      return '';
  }
}

export function webhookAuthModeLabel(mode: BotWebhookAuthMode, lang: AppLanguage): string {
  const s = botV2Strings(lang);
  if (mode === 'token') return s.webhookAuthToken;
  if (mode === 'none') return s.webhookAuthNone;
  return s.webhookAuthSignature;
}

export function webhookAuthModeBadge(mode: BotWebhookAuthMode, lang: AppLanguage): string {
  const s = botV2Strings(lang);
  if (mode === 'token') return s.webhookAuthBadgeToken;
  if (mode === 'none') return s.webhookAuthBadgeNone;
  return s.webhookAuthBadgeSignature;
}

export function webhookCauseText(
  cause: BotWebhookCause | undefined,
  fallback: string | undefined,
  lang: AppLanguage,
): string {
  const zh = lang === 'zh-CN';
  switch (cause) {
    case 'no_secret': return zh ? '未设置密钥' : 'Secret not set';
    case 'off': return zh ? 'Webhook 已禁用' : 'Webhook disabled';
    case 'paused': return zh ? 'Bot 已暂停' : 'Bot paused';
    case 'private': return zh ? 'Bot 处于私密模式' : 'Bot is private';
    case 'grant_gone': return zh ? '项目授权已移除' : 'Project grant removed';
    case 'start_failed': return zh ? '启动任务失败' : 'Failed to start work';
    case 'queue_full': return zh ? '任务队列已满' : 'Queue is full';
    default: return (fallback !== undefined && fallback.length > 0) ? fallback : (zh ? '已拒绝' : 'Rejected');
  }
}

export function botChatDisplayTitle(
  chat: BotChat,
  sessionTitle: string | undefined,
  lang: AppLanguage,
): string {
  if (chat.channel?.chatTitle !== undefined && chat.channel.chatTitle.length > 0) {
    return chat.channel.chatTitle;
  }
  if (chat.title.length > 0) return chat.title;
  if (sessionTitle !== undefined && sessionTitle.length > 0) return sessionTitle;
  return botV2Strings(lang).newChat;
}

export function resolveDoneChatOrigin(
  req: BotRequest,
  bot: BotView,
  resolveSessionTitle: (sessionId: string) => string | undefined,
  lang: AppLanguage,
): BotResolvedChatInfo {
  const zh = lang === 'zh-CN';
  const source = req.source;
  const chats = allBotChats(bot);
  if (source.kind === 'channel') {
    for (let i = 0; i < chats.length; i++) {
      const c = chats[i];
      if (c.channel?.channelKey === source.channelKey && c.channel?.chatId === source.chatId) {
        const sTitle = c.sessionId !== undefined ? resolveSessionTitle(c.sessionId) : undefined;
        return { id: c.id, title: botChatDisplayTitle(c, sTitle, lang) };
      }
    }
    const chTitle = (source.channelTitle !== undefined && source.channelTitle.length > 0)
      ? source.channelTitle : (zh ? '渠道' : 'Channel');
    return { id: `channel:${source.channelKey ?? chTitle}`, title: chTitle };
  }
  if (source.kind === 'routine') return { id: 'routine', title: zh ? '定时任务' : 'Routine' };
  if (source.kind === 'webhook') return { id: 'webhook', title: 'Webhook' };
  if (source.kind === 'handoff') return { id: 'handoff', title: zh ? '交办' : 'Handoff' };
  if (source.kind === 'mention') return { id: 'mention', title: zh ? '提及' : 'Mentioned' };
  if (source.sessionId !== undefined) {
    const matched = botChatForSessionId(bot, source.sessionId);
    if (matched !== undefined) {
      const sTitle = matched.sessionId !== undefined ? resolveSessionTitle(matched.sessionId) : undefined;
      return { id: matched.id, title: botChatDisplayTitle(matched, sTitle, lang) };
    }
  }
  const def = defaultBotChat(bot);
  if (def !== undefined) {
    const sTitle = def.sessionId !== undefined ? resolveSessionTitle(def.sessionId) : undefined;
    return { id: def.id, title: botChatDisplayTitle(def, sTitle, lang) };
  }
  return { id: 'main', title: zh ? '默认对话' : 'Main chat' };
}

export function deriveBotHandle(name: string): string {
  const lowered = name.toLowerCase();
  let out = '';
  let lastDash = false;
  for (let i = 0; i < lowered.length; i++) {
    const code = lowered.charCodeAt(i);
    const isAlphaNum = (code >= 48 && code <= 57) || (code >= 97 && code <= 122);
    if (isAlphaNum) {
      out += lowered.charAt(i);
      lastDash = false;
    } else if (!lastDash && out.length > 0) {
      out += '-';
      lastDash = true;
    }
  }
  while (out.endsWith('-')) out = out.substring(0, out.length - 1);
  return out.substring(0, 24);
}

export function requestEndTs(req: BotRequest): number {
  return botRequestEndTimestampMs(req);
}
