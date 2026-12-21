// Bilingual (English / Simplified Chinese) copy for Kettu Bots screens, sheets, badges, and dialogs.
// Aligned 1:1 with Kettu for iOS Localizable.xcstrings.

import { yuyuMonsterLabel } from '@yuyu/kit';
import type {
  BotChannelConnectionState,
  BotRequestStatus,
  PermissionScopeLevel,
} from '@yuyu/kit';
import type { AppLanguage } from './Strings';

export interface BotStrings {
  bots: string;
  bot: string;
  newBot: string;
  editBot: string;
  createBot: string;
  saveChanges: string;
  meetKettuBots: string;
  meetKettuBotsBody: string;
  startFromTemplate: string;
  oneTapSetup: string;
  createCustomBot: string;
  activeNow: string;
  quiet: string;
  yourBots: string;
  swipeToPause: string;
  channelPlugins: string;
  connectAnytime: string;
  tapToConfigure: string;
  noChannelPlugins: string;
  noChannelPluginsBody: string;
  openMarketplacePlugins: string;
  openPluginSettings: string;
  readyAcrossComputers: string;
  waitingForApproval: string;
  working: string;
  channelConnected: string;
  channelsConnected: string;
  liveAcrossComputers: string;
  needsApproval: string;
  waitingHost: string;
  running: string;
  queued: string;
  done: string;
  failed: string;
  cancelled: string;
  expired: string;
  paused: string;
  idle: string;
  ready: string;
  anyProject: string;
  thisComputer: string;
  zeroComputers: string;
  zeroProjects: string;
  pauseBot: string;
  resumeBot: string;
  pause: string;
  resume: string;
  managedProjects: string;
  approve: string;
  deny: string;
  decline: string;
  reviewAndApprove: string;
  openSession: string;
  approvalsStayInKettu: string;
  messageBot: string;
  botNotFound: string;
  botNotFoundBody: string;
  pausedBanner: string;
  quickDispatch: string;
  dispatch: string;
  workbench: string;
  botWorkspace: string;
  archiveCompletedWork: string;
  archiveDone: string;
  view: string;
  send: string;
  youCanSendWhenBack: string;
  messagePlaceholder: string;
  // Editor
  newBotNote: string;
  editBotNote: string;
  template: string;
  blank: string;
  avatar: string;
  identity: string;
  nameLabel: string;
  namePlaceholder: string;
  handleLabel: string;
  oneLineRole: string;
  oneLineRolePlaceholder: string;
  runtimeAndScope: string;
  homeComputer: string;
  harnessAndModel: string;
  permissionCeiling: string;
  defaultLabel: string;
  // Projects sheet
  anyProjectOnDemand: string;
  anyProjectOnDemandBody: string;
  noProjectsOnComputer: string;
  selectAll: string;
  clear: string;
  online: string;
  offline: string;
  saveScopeAny: string;
  useAnyProject: string;
  // Quick dispatch
  botIsPaused: string;
  botIsPausedBody: string;
  dailyLimitReached: string;
  dailyLimitReachedBody: string;
  queuedUntilOnline: string;
  retryNow: string;
  retry: string;
  targetComputerAndProject: string;
  manage: string;
  loadingAuthorizedProjects: string;
  noAuthorizedProjects: string;
  noAuthorizedProjectsBody: string;
  manageAuthorizedProjects: string;
  computer: string;
  offlineQueuesLocally: string;
  project: string;
  noProjectsAuthorized: string;
  change: string;
  authorize: string;
  noRemoteAuthorized: string;
  pairedRemoteNotAuthorized: string;
  webAccessOn: string;
  webAccessOff: string;
  task: string;
  taskTitleOptional: string;
  taskTitlePlaceholder: string;
  instructions: string;
  instructionsPlaceholder: string;
  options: string;
  agentAndModel: string;
  useBotDefault: string;
  agentDefault: string;
  isolateWorktree: string;
  isolateWorktreeBody: string;
  queueOffline: string;
  dispatchWorkSession: string;
  dispatchFailedFallback: string;
  homeBadge: string;
  // Channel config
  setup: string;
  needsSetup: string;
  needsSetupOn: string;
  configurePluginSettings: string;
  enableChannel: string;
  activeFor: string;
  defaultBot: string;
  none: string;
  replyMode: string;
  allowGroupMentions: string;
  ownerPairing: string;
  expiresIn: string;
  sendInDmToPair: string;
  noActivePairingCode: string;
  generatePairingCodeHint: string;
  generate: string;
  copy: string;
  copied: string;
  howToSummon: string;
  allowedScopes: string;
  optionalFilter: string;
  addScope: string;
  add: string;
  testConnection: string;
  newPairCode: string;
  connectionVerified: string;
  connectionTestFailed: string;
  pairedOwnerDm: string;
  // Workbench
  tabWork: string;
  tabFiles: string;
  tabChannels: string;
  tabDetails: string;
  managedComputers: string;
  editScope: string;
  waitingForComputer: string;
  activeAndQueued: string;
  completed: string;
  noDispatchedWork: string;
  noDispatchedWorkBody: string;
  dispatchNow: string;
  cancel: string;
  cancelRequest: string;
  moveToRegularSession: string;
  moveToRegularConfirmBody: string;
  movedToRegularSessions: string;
  sessionNoLongerManaged: string;
  back: string;
  tryAgain: string;
  workspaceEmpty: string;
  workspaceEmptyBody: string;
  storageAndIsolation: string;
  hostLocation: string;
  workspaceSize: string;
  writePolicy: string;
  botScratchOnly: string;
  workspaceFooterNote: string;
  revealOn: string;
  reveal: string;
  cleanTemp: string;
  cleanTempTitle: string;
  cleanTempBody: string;
  openedWorkspaceOn: string;
  couldNotRevealOn: string;
  noTempFilesToClean: string;
  folder: string;
  binaryFile: string;
  binaryFileBody: string;
  previewTruncated: string;
  copyText: string;
  couldNotReadFile: string;
  boundChannels: string;
  boundRoutines: string;
  noRoutinesBound: string;
  noRoutinesBoundBody: string;
  channelsFooterNote: string;
  statusAndLimits: string;
  active: string;
  todaysDispatches: string;
  concurrentCeiling: string;
  runningNow: string;
  unlimited: string;
  scopeAndInstructions: string;
  defaultModel: string;
  botMemories: string;
  empty: string;
  threadAndMaintenance: string;
  startFreshMainThread: string;
  startFreshConfirmTitle: string;
  startFreshConfirmBody: string;
  deleteBot: string;
  deleteBotKeepSessions: string;
  deleteBotAndSessions: string;
  deleteBotConfirmBody: string;
  roleStandingInstructions: string;
  saveRoleMd: string;
  // Thread cards
  replied: string;
  sent: string;
  createBotCard: string;
  updateBotCard: string;
  deleteBotCard: string;
  updateBotRoleCard: string;
  dontAction: string;
  createAction: string;
  updateAction: string;
  deleteAction: string;
  saveRoleAction: string;
  agentLabel: string;
  aboutLabel: string;
  limitsLabel: string;
  sessionsLabel: string;
  createdBotLine: string;
  updatedBotLine: string;
  deletedBotLine: string;
  updatedRoleLine: string;
  botChangeFailedLine: string;
  botChangeExpiredLine: string;
  declinedBotChangeLine: string;
  // Permission labels
  permRead: string;
  permEdit: string;
  permEditRun: string;
  permReadTitle: string;
  permEditTitle: string;
  permCommandsTitle: string;
  permReadDetail: string;
  permEditDetail: string;
  permCommandsDetail: string;
  // Channel states & reply modes
  stateConnected: string;
  stateConnecting: string;
  stateReconnecting: string;
  stateError: string;
  stateOff: string;
  replyReviewFirst: string;
  replyAuto: string;
  replyKettuOnly: string;
  replySummary: string;
  replyFull: string;
  channelFallback: string;
  handoffFallback: string;
  mentionFallback: string;
  chatFallback: string;
  scopePlaceholder: string;
}

const EN_BOT_STRINGS: BotStrings = {
  bots: 'Bots',
  bot: 'Bot',
  newBot: 'New Bot',
  editBot: 'Edit Bot',
  createBot: 'Create Bot',
  saveChanges: 'Save changes',
  meetKettuBots: 'Meet Yuyu Code Bots',
  meetKettuBotsBody: 'Always-on coordinators that manage projects across your computers and reply in your connected channels.',
  startFromTemplate: 'Start from a template',
  oneTapSetup: '1-tap setup',
  createCustomBot: 'Create custom Bot',
  activeNow: 'Active now',
  quiet: 'Quiet',
  yourBots: 'Your Bots',
  swipeToPause: 'Long press to pause',
  channelPlugins: 'Channel plugins',
  connectAnytime: 'Connect anytime',
  tapToConfigure: 'Tap to configure',
  noChannelPlugins: 'No channel plugins installed',
  noChannelPluginsBody: 'Install Bot channel plugins from the Yuyu Code Marketplace to connect external messaging or event platforms.',
  openMarketplacePlugins: 'Browse channel plugins',
  openPluginSettings: 'Open plugin settings',
  readyAcrossComputers: 'Ready across your computers',
  waitingForApproval: 'waiting for approval',
  working: 'working',
  channelConnected: 'channel connected',
  channelsConnected: 'channels connected',
  liveAcrossComputers: 'Live across',
  needsApproval: 'Needs approval',
  waitingHost: 'Waiting host',
  running: 'Running',
  queued: 'Queued',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
  expired: 'Expired',
  paused: 'Paused',
  idle: 'Idle',
  ready: 'Ready',
  anyProject: 'Any project',
  thisComputer: 'This computer',
  zeroComputers: '0 computers',
  zeroProjects: '0 projects',
  pauseBot: 'Pause Bot',
  resumeBot: 'Resume Bot',
  pause: 'Pause',
  resume: 'Resume',
  managedProjects: 'Managed projects',
  approve: 'Approve',
  deny: 'Deny',
  decline: 'Decline',
  reviewAndApprove: 'Review & approve',
  openSession: 'Open session',
  approvalsStayInKettu: 'Approvals stay inside Yuyu Code',
  messageBot: 'Message Bot',
  botNotFound: 'Bot not found',
  botNotFoundBody: 'This Bot was removed or its computer is not available.',
  pausedBanner: 'Paused · Resume from menu to dispatch work',
  quickDispatch: 'Quick dispatch',
  dispatch: 'Dispatch',
  workbench: 'Workbench',
  botWorkspace: 'Bot workspace',
  archiveCompletedWork: 'Archive completed work',
  archiveDone: 'Archive done',
  view: 'View',
  send: 'Send',
  youCanSendWhenBack: 'You can send when {host} is back',
  messagePlaceholder: 'Message {name}…',
  newBotNote: 'Create an always-on coordinator on your computer',
  editBotNote: 'Update identity, runtime, and managed scope',
  template: 'Template',
  blank: 'Blank',
  avatar: 'Avatar',
  identity: 'Identity',
  nameLabel: 'Name',
  namePlaceholder: 'e.g. Release Coordinator',
  handleLabel: 'Handle (for @mentions)',
  oneLineRole: 'One-line role',
  oneLineRolePlaceholder: 'What this Bot coordinates or monitors',
  runtimeAndScope: 'Runtime & scope',
  homeComputer: 'Home computer',
  harnessAndModel: 'Harness & model',
  permissionCeiling: 'Permission ceiling',
  defaultLabel: 'Default',
  anyProjectOnDemand: 'Any project on demand',
  anyProjectOnDemandBody: 'Let this Bot dispatch into any folder you name',
  noProjectsOnComputer: 'No projects listed on this computer yet.',
  selectAll: 'Select all',
  clear: 'Clear',
  online: 'Online',
  offline: 'Offline',
  saveScopeAny: 'Save scope (Any project)',
  useAnyProject: 'Use any project',
  botIsPaused: 'Bot is paused',
  botIsPausedBody: 'Resume this Bot before dispatching a new work session.',
  dailyLimitReached: 'Daily dispatch limit reached',
  dailyLimitReachedBody: 'This Bot has already used {used}/{limit} dispatches today.',
  queuedUntilOnline: 'Queued until {host} is online',
  retryNow: 'Retry now',
  retry: 'Retry',
  targetComputerAndProject: 'Target computer & project',
  manage: 'Manage',
  loadingAuthorizedProjects: 'Loading authorized projects…',
  noAuthorizedProjects: 'No authorized projects available',
  noAuthorizedProjectsBody: 'Authorize at least one project on this computer or a paired remote computer before dispatching a work session.',
  manageAuthorizedProjects: 'Manage authorized projects',
  computer: 'Computer',
  offlineQueuesLocally: 'Offline · Queues locally',
  project: 'Project',
  noProjectsAuthorized: 'No projects authorized on this computer',
  change: 'Change',
  authorize: 'Authorize',
  noRemoteAuthorized: 'No remote computers are authorized for this Bot yet.',
  pairedRemoteNotAuthorized: 'Paired remote computers not authorized yet: {names}',
  webAccessOn: 'Web access on',
  webAccessOff: 'Web access off',
  task: 'Task',
  taskTitleOptional: 'Task title (optional)',
  taskTitlePlaceholder: 'Defaults to first line of instructions',
  instructions: 'Instructions',
  instructionsPlaceholder: 'Describe what this work session should do…',
  options: 'Options',
  agentAndModel: 'Agent & model',
  useBotDefault: 'Use Bot default',
  agentDefault: 'Agent default',
  isolateWorktree: 'Isolate in git worktree',
  isolateWorktreeBody: 'Run changes on a separate branch without touching the main checkout',
  queueOffline: 'Queue offline',
  dispatchWorkSession: 'Dispatch work session',
  dispatchFailedFallback: 'Dispatch failed. Check the target computer and try again.',
  homeBadge: 'Home',
  setup: 'Setup',
  needsSetup: 'Needs setup',
  needsSetupOn: 'Needs setup on {host}',
  configurePluginSettings: 'Configure {fields} in plugin settings on {host}.',
  enableChannel: 'Enable channel',
  activeFor: 'Active for {name}',
  defaultBot: 'Default Bot',
  none: 'None',
  replyMode: 'Reply mode',
  allowGroupMentions: 'Allow group @mentions',
  ownerPairing: 'Owner pairing',
  expiresIn: 'Expires in',
  sendInDmToPair: 'Send in a direct message to pair your account',
  noActivePairingCode: 'No active pairing code',
  generatePairingCodeHint: 'Generate a 6-digit /pair code to link your owner account',
  generate: 'Generate',
  copy: 'Copy',
  copied: 'Copied',
  howToSummon: 'How to summon',
  allowedScopes: 'Allowed scopes',
  optionalFilter: 'Optional filter',
  addScope: 'Add scope',
  add: 'Add',
  testConnection: 'Test connection',
  newPairCode: 'New /pair code',
  connectionVerified: 'Connection verified',
  connectionTestFailed: 'Connection test failed',
  pairedOwnerDm: 'Paired owner DM',
  tabWork: 'Work',
  tabFiles: 'Files',
  tabChannels: 'Channels',
  tabDetails: 'Details',
  managedComputers: 'Managed computers',
  editScope: 'Edit scope',
  waitingForComputer: 'Waiting for computer',
  activeAndQueued: 'Active & queued',
  completed: 'Completed',
  noDispatchedWork: 'No dispatched work yet',
  noDispatchedWorkBody: 'Send a message to {name} or use Quick dispatch to start a scoped project session.',
  dispatchNow: 'Dispatch now',
  cancel: 'Cancel',
  cancelRequest: 'Cancel request',
  moveToRegularSession: 'Move to regular session',
  moveToRegularConfirmBody: 'Removes Bot ownership and moves this session into your regular project list.',
  movedToRegularSessions: 'Moved to regular sessions',
  sessionNoLongerManaged: 'This session is no longer managed by the Bot.',
  back: 'Back',
  tryAgain: 'Try again',
  workspaceEmpty: 'Workspace is empty',
  workspaceEmptyBody: 'Drafts, reports, and channel attachments saved by {name} appear here.',
  storageAndIsolation: 'Storage & isolation',
  hostLocation: 'Host location',
  workspaceSize: 'Workspace size',
  writePolicy: 'Write policy',
  botScratchOnly: 'Bot scratch only',
  workspaceFooterNote: 'Private scratch space for drafts, summaries, and channel attachments. Project code is still modified only through scoped work sessions.',
  revealOn: 'Reveal on {host}',
  reveal: 'Reveal',
  cleanTemp: 'Clean temp',
  cleanTempTitle: 'Clean temporary workspace files?',
  cleanTempBody: 'Removes temporary scratch files inside this Bot\'s workspace without touching any project repositories.',
  openedWorkspaceOn: 'Opened workspace on {host}',
  couldNotRevealOn: 'Could not reveal workspace on {host}',
  noTempFilesToClean: 'No temporary files to clean',
  folder: 'Folder',
  binaryFile: 'Binary file',
  binaryFileBody: 'Reveal this file on {host} to open it with a desktop app.',
  previewTruncated: 'Showing a preview of the beginning of this file.',
  copyText: 'Copy text',
  couldNotReadFile: 'Couldn\'t read file',
  boundChannels: 'Bound channels',
  boundRoutines: 'Bound routines',
  noRoutinesBound: 'No routines bound to {name}',
  noRoutinesBoundBody: 'Scheduled routines assigned to this Bot will run with its role and report here.',
  channelsFooterNote: 'Tap any channel row to edit reply mode, pairing codes, summon handles, and allowed scopes. Approvals always stay inside Yuyu Code.',
  statusAndLimits: 'Status & limits',
  active: 'Active',
  todaysDispatches: 'Today\'s dispatches',
  concurrentCeiling: 'Concurrent ceiling',
  runningNow: 'Running',
  unlimited: 'Unlimited',
  scopeAndInstructions: 'Scope & instructions',
  defaultModel: 'Default model',
  botMemories: 'Bot memories',
  empty: 'Empty',
  threadAndMaintenance: 'Thread & maintenance',
  startFreshMainThread: 'Start fresh main thread',
  startFreshConfirmTitle: 'Start a fresh main thread?',
  startFreshConfirmBody: 'Clears the active main thread context for {name}. Dispatched project sessions stay untouched.',
  deleteBot: 'Delete Bot',
  deleteBotKeepSessions: 'Delete Bot (Keep sessions)',
  deleteBotAndSessions: 'Delete Bot & sessions',
  deleteBotConfirmBody: 'Choose whether historical work sessions should stay in your project lists as normal sessions.',
  roleStandingInstructions: 'Standing instructions for {name}',
  saveRoleMd: 'Save ROLE.md',
  replied: 'Replied',
  sent: 'Sent',
  createBotCard: 'Create Bot',
  updateBotCard: 'Update Bot',
  deleteBotCard: 'Delete Bot',
  updateBotRoleCard: 'Update Bot role',
  dontAction: 'Don\'t',
  createAction: 'Create',
  updateAction: 'Update',
  deleteAction: 'Delete',
  saveRoleAction: 'Save role',
  agentLabel: 'Agent',
  aboutLabel: 'About',
  limitsLabel: 'Limits',
  sessionsLabel: 'Sessions',
  createdBotLine: 'Created Bot {name}',
  updatedBotLine: 'Updated Bot {name}',
  deletedBotLine: 'Deleted Bot {name}',
  updatedRoleLine: 'Updated role for {name}',
  botChangeFailedLine: 'Bot change failed: {message}',
  botChangeExpiredLine: 'Bot change expired',
  declinedBotChangeLine: 'Declined Bot change for {name}',
  permRead: 'Read',
  permEdit: 'Edit',
  permEditRun: 'Edit & run',
  permReadTitle: 'Read only',
  permEditTitle: 'Edit project files',
  permCommandsTitle: 'Edit & run commands',
  permReadDetail: 'Inspect code, diffs, and logs without modifying project files.',
  permEditDetail: 'Modify files inside authorized projects; shell commands stay disabled.',
  permCommandsDetail: 'Edit files and run builds or tests; sensitive actions still ask for approval.',
  stateConnected: 'Connected',
  stateConnecting: 'Connecting…',
  stateReconnecting: 'Reconnecting…',
  stateError: 'Connection error',
  stateOff: 'Off',
  replyReviewFirst: 'Review before posting',
  replyAuto: 'Post automatically',
  replyKettuOnly: 'Keep in Yuyu Code',
  replySummary: 'Summary only',
  replyFull: 'Full reply',
  channelFallback: 'Channel',
  handoffFallback: 'Handoff',
  mentionFallback: 'Mention',
  chatFallback: 'Chat',
  scopePlaceholder: 'e.g. yuyu-works/yuyu-code',
};

const ZH_BOT_STRINGS: BotStrings = {
  bots: 'Bots',
  bot: 'Bot',
  newBot: '新建 Bot',
  editBot: '编辑 Bot',
  createBot: '创建 Bot',
  saveChanges: '保存修改',
  meetKettuBots: '认识鱼鱼 Code Bots',
  meetKettuBotsBody: '常驻跨电脑协调助手，管理你的项目并在已接入渠道中代你回复。',
  startFromTemplate: '从模板开始',
  oneTapSetup: '一键配置',
  createCustomBot: '创建自定义 Bot',
  activeNow: '正在活跃',
  quiet: '空闲',
  yourBots: '你的 Bots',
  swipeToPause: '长按可暂停',
  channelPlugins: '渠道插件',
  connectAnytime: '随时接入',
  tapToConfigure: '点按配置',
  noChannelPlugins: '未安装渠道插件',
  noChannelPluginsBody: '从鱼鱼 Code 插件市场安装 Bot 渠道插件，即可接入外部消息或事件平台。',
  openMarketplacePlugins: '浏览渠道插件',
  openPluginSettings: '打开插件设置',
  readyAcrossComputers: '已在你的电脑上就绪',
  waitingForApproval: '等待审批',
  working: '进行中',
  channelConnected: '个渠道已连接',
  channelsConnected: '个渠道已连接',
  liveAcrossComputers: '在线于',
  needsApproval: '待审批',
  waitingHost: '等待主机',
  running: '运行中',
  queued: '排队中',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消',
  expired: '已过期',
  paused: '已暂停',
  idle: '空闲',
  ready: '就绪',
  anyProject: '任意项目',
  thisComputer: '本机',
  zeroComputers: '0 台电脑',
  zeroProjects: '0 个项目',
  pauseBot: '暂停 Bot',
  resumeBot: '恢复 Bot',
  pause: '暂停',
  resume: '恢复',
  managedProjects: '受管项目',
  approve: '批准',
  deny: '拒绝',
  decline: '拒绝',
  reviewAndApprove: '查看并审批',
  openSession: '打开会话',
  approvalsStayInKettu: '审批始终保留在鱼鱼 Code 内',
  messageBot: '发消息给 Bot',
  botNotFound: '未找到 Bot',
  botNotFoundBody: '该 Bot 已被删除，或其所在电脑暂不可用。',
  pausedBanner: '已暂停 · 从菜单恢复后可派发任务',
  quickDispatch: '快速派发',
  dispatch: '派发',
  workbench: '工作台',
  botWorkspace: 'Bot 工作域',
  archiveCompletedWork: '归档已完成任务',
  archiveDone: '归档已完成',
  view: '查看',
  send: '发送',
  youCanSendWhenBack: '{host} 重新连上后即可发送',
  messagePlaceholder: '给 {name} 发消息…',
  newBotNote: '在你的电脑上创建常驻协调助手',
  editBotNote: '更新身份、运行时与受管项目范围',
  template: '模板',
  blank: '空白',
  avatar: '头像',
  identity: '身份信息',
  nameLabel: '名称',
  namePlaceholder: '例如：发布协调官',
  handleLabel: 'Handle（用于 @ 提及）',
  oneLineRole: '一句话职责',
  oneLineRolePlaceholder: '该 Bot 负责协调或值守什么事务',
  runtimeAndScope: '运行与权限范围',
  homeComputer: '宿主电脑',
  harnessAndModel: 'Agent 与模型',
  permissionCeiling: '权限上限',
  defaultLabel: '默认',
  anyProjectOnDemand: '按需任意项目',
  anyProjectOnDemandBody: '允许该 Bot 派发到你指定的任意项目目录',
  noProjectsOnComputer: '这台电脑暂未登记项目。',
  selectAll: '全选',
  clear: '清空',
  online: '在线',
  offline: '离线',
  saveScopeAny: '保存范围（任意项目）',
  useAnyProject: '使用任意项目',
  botIsPaused: 'Bot 已暂停',
  botIsPausedBody: '请先恢复该 Bot，再派发新的工作会话。',
  dailyLimitReached: '今日派发次数已达上限',
  dailyLimitReachedBody: '该 Bot 今日已使用 {used}/{limit} 次派发。',
  queuedUntilOnline: '已排队，等待 {host} 上线',
  retryNow: '立即重试',
  retry: '重试',
  targetComputerAndProject: '目标电脑与项目',
  manage: '管理',
  loadingAuthorizedProjects: '正在加载已授权项目…',
  noAuthorizedProjects: '暂无可用受管项目',
  noAuthorizedProjectsBody: '派发工作会话前，请先为本机或已配对远程电脑授权至少一个项目。',
  manageAuthorizedProjects: '管理受管项目',
  computer: '电脑',
  offlineQueuesLocally: '离线 · 本地排队',
  project: '项目',
  noProjectsAuthorized: '该电脑暂未授权项目',
  change: '切换',
  authorize: '去授权',
  noRemoteAuthorized: '尚未为该 Bot 授权远程电脑。',
  pairedRemoteNotAuthorized: '尚未授权的已配对远程电脑：{names}',
  webAccessOn: '允许联网',
  webAccessOff: '禁止联网',
  task: '任务内容',
  taskTitleOptional: '任务标题（选填）',
  taskTitlePlaceholder: '留空则默认取指令第一行',
  instructions: '任务指令',
  instructionsPlaceholder: '描述本次工作会话要完成的内容…',
  options: '执行选项',
  agentAndModel: 'Agent 与模型',
  useBotDefault: '使用 Bot 默认',
  agentDefault: 'Agent 默认',
  isolateWorktree: '在 Git worktree 中隔离',
  isolateWorktreeBody: '在独立分支中修改，不影响主工作区',
  queueOffline: '离线排队',
  dispatchWorkSession: '派发工作会话',
  dispatchFailedFallback: '派发失败，请检查目标电脑后重试。',
  homeBadge: '本机',
  setup: '去配置',
  needsSetup: '待配置',
  needsSetupOn: '需在 {host} 上配置',
  configurePluginSettings: '请在 {host} 的插件设置中配置 {fields}。',
  enableChannel: '启用渠道',
  activeFor: '为 {name} 启用',
  defaultBot: '默认 Bot',
  none: '无',
  replyMode: '回复策略',
  allowGroupMentions: '允许群聊 @ 提及',
  ownerPairing: '主人配对',
  expiresIn: '剩余有效时间',
  sendInDmToPair: '在私聊中发送即可绑定主人账号',
  noActivePairingCode: '暂无有效配对码',
  generatePairingCodeHint: '生成 6 位 /pair 配对码以绑定你的主人账号',
  generate: '生成',
  copy: '复制',
  copied: '已复制',
  howToSummon: '如何召唤',
  allowedScopes: '允许范围',
  optionalFilter: '可选过滤',
  addScope: '添加范围',
  add: '添加',
  testConnection: '测试连接',
  newPairCode: '新 /pair 码',
  connectionVerified: '连接已验证',
  connectionTestFailed: '连接测试失败',
  pairedOwnerDm: '已配对主人私聊',
  tabWork: '任务',
  tabFiles: '工作域',
  tabChannels: '渠道',
  tabDetails: '详情',
  managedComputers: '受管电脑',
  editScope: '编辑范围',
  waitingForComputer: '等待电脑上线',
  activeAndQueued: '进行中与排队',
  completed: '已完成',
  noDispatchedWork: '暂无已派发任务',
  noDispatchedWorkBody: '给 {name} 发消息或点击快速派发，即可启动受控项目会话。',
  dispatchNow: '立即派发',
  cancel: '取消',
  cancelRequest: '取消请求',
  moveToRegularSession: '转为普通会话',
  moveToRegularConfirmBody: '移除 Bot 归属，并将该会话移入常规项目会话列表。',
  movedToRegularSessions: '已转为普通会话',
  sessionNoLongerManaged: '该会话已不再由 Bot 管理。',
  back: '返回',
  tryAgain: '重试',
  workspaceEmpty: '工作域为空',
  workspaceEmptyBody: '{name} 保存的草稿、汇报与渠道附件会显示在这里。',
  storageAndIsolation: '存储与隔离',
  hostLocation: '宿主位置',
  workspaceSize: '工作域大小',
  writePolicy: '写入策略',
  botScratchOnly: '仅限 Bot 隔离区',
  workspaceFooterNote: '用于存放草稿、摘要与渠道附件的独立空间。项目代码仍仅通过受控工作会话修改。',
  revealOn: '在 {host} 上显示',
  reveal: '在电脑显示',
  cleanTemp: '清理临时文件',
  cleanTempTitle: '清理工作域临时文件？',
  cleanTempBody: '仅移除该 Bot 工作域内的临时草稿文件，不会触碰任何项目仓库。',
  openedWorkspaceOn: '已在 {host} 上打开工作域',
  couldNotRevealOn: '无法在 {host} 上显示工作域',
  noTempFilesToClean: '没有可清理的临时文件',
  folder: '文件夹',
  binaryFile: '二进制文件',
  binaryFileBody: '请在 {host} 上显示该文件并用桌面应用打开。',
  previewTruncated: '仅预览文件开头部分内容。',
  copyText: '复制文本',
  couldNotReadFile: '无法读取文件',
  boundChannels: '已绑定渠道',
  boundRoutines: '已绑定定时任务',
  noRoutinesBound: '尚未绑定定时任务到 {name}',
  noRoutinesBoundBody: '指派给该 Bot 的定时任务会遵循其角色配置并在此汇报。',
  channelsFooterNote: '点按任意渠道行可编辑回复策略、配对码、召唤指令与允许范围。审批始终保留在鱼鱼 Code 内。',
  statusAndLimits: '状态与限额',
  active: '启用中',
  todaysDispatches: '今日派发',
  concurrentCeiling: '并发上限',
  runningNow: '在做',
  unlimited: '无限制',
  scopeAndInstructions: '范围与指令',
  defaultModel: '默认模型',
  botMemories: 'Bot 记忆',
  empty: '空',
  threadAndMaintenance: '会话与维护',
  startFreshMainThread: '开启全新主对话',
  startFreshConfirmTitle: '开启全新主对话？',
  startFreshConfirmBody: '将清空 {name} 当前主对话上下文，已派发的项目会话不受影响。',
  deleteBot: '删除 Bot',
  deleteBotKeepSessions: '删除 Bot（保留历史会话）',
  deleteBotAndSessions: '删除 Bot 及全部会话',
  deleteBotConfirmBody: '选择是否将历史工作会话保留为常规项目会话。',
  roleStandingInstructions: '{name} 的常驻角色指令',
  saveRoleMd: '保存 ROLE.md',
  replied: '已回复',
  sent: '已发送',
  createBotCard: '创建 Bot',
  updateBotCard: '更新 Bot',
  deleteBotCard: '删除 Bot',
  updateBotRoleCard: '更新 Bot 角色',
  dontAction: '拒绝',
  createAction: '创建',
  updateAction: '更新',
  deleteAction: '删除',
  saveRoleAction: '保存角色',
  agentLabel: '智能体',
  aboutLabel: '简介',
  limitsLabel: '限额',
  sessionsLabel: '会话',
  createdBotLine: '已创建 Bot {name}',
  updatedBotLine: '已更新 Bot {name}',
  deletedBotLine: '已删除 Bot {name}',
  updatedRoleLine: '已更新 {name} 的角色',
  botChangeFailedLine: 'Bot 变更失败：{message}',
  botChangeExpiredLine: 'Bot 变更已过期',
  declinedBotChangeLine: '已拒绝 {name} 的 Bot 变更',
  permRead: '只读',
  permEdit: '编辑',
  permEditRun: '编辑与运行',
  permReadTitle: '仅只读',
  permEditTitle: '编辑项目文件',
  permCommandsTitle: '编辑文件并运行命令',
  permReadDetail: '检查代码、差异与日志，不修改任何项目文件。',
  permEditDetail: '可在已授权项目中修改文件，禁用终端命令执行。',
  permCommandsDetail: '可编辑文件并运行构建或测试，敏感操作仍需审批。',
  stateConnected: '已连接',
  stateConnecting: '连接中…',
  stateReconnecting: '重连中…',
  stateError: '连接异常',
  stateOff: '未开启',
  replyReviewFirst: '发前审核',
  replyAuto: '自动回复',
  replyKettuOnly: '仅保留在鱼鱼 Code',
  replySummary: '仅摘要',
  replyFull: '完整回复',
  channelFallback: '渠道',
  handoffFallback: '转交',
  mentionFallback: '提及',
  chatFallback: '对话',
  scopePlaceholder: '例如：yuyu-works/yuyu-code',
};

export function botStrings(lang: AppLanguage): BotStrings {
  return lang === 'zh-CN' ? ZH_BOT_STRINGS : EN_BOT_STRINGS;
}

export function botPermissionLabel(level: PermissionScopeLevel, lang: AppLanguage): string {
  const s = botStrings(lang);
  if (level === 'read') return s.permReadTitle;
  if (level === 'edit') return s.permEdit;
  return s.permEditRun;
}

export function botPermissionTitle(level: PermissionScopeLevel, lang: AppLanguage): string {
  const s = botStrings(lang);
  if (level === 'read') return s.permReadTitle;
  if (level === 'edit') return s.permEditTitle;
  return s.permCommandsTitle;
}

export function botPermissionDetail(level: PermissionScopeLevel, lang: AppLanguage): string {
  const s = botStrings(lang);
  if (level === 'read') return s.permReadDetail;
  if (level === 'edit') return s.permEditDetail;
  return s.permCommandsDetail;
}

export function botPermissionSegment(level: PermissionScopeLevel, lang: AppLanguage): string {
  const s = botStrings(lang);
  if (level === 'read') return s.permRead;
  if (level === 'edit') return s.permEdit;
  return s.permEditRun;
}

export function botChannelStateText(state: BotChannelConnectionState, lang: AppLanguage): string {
  const s = botStrings(lang);
  switch (state) {
    case 'connected': return s.stateConnected;
    case 'connecting': return s.stateConnecting;
    case 'reconnecting': return s.stateReconnecting;
    case 'error': return s.stateError;
    default: return s.stateOff;
  }
}

export function botReplyModeText(mode: string, lang: AppLanguage): string {
  const s = botStrings(lang);
  switch (mode) {
    case 'review_first': return s.replyReviewFirst;
    case 'auto': return s.replyAuto;
    case 'kettu_only': return s.replyKettuOnly;
    case 'summary': return s.replySummary;
    case 'full': return s.replyFull;
    default: return mode;
  }
}

export function botRequestStatusLabel(status: BotRequestStatus, lang: AppLanguage): string {
  const s = botStrings(lang);
  switch (status) {
    case 'waiting_user': return s.needsApproval;
    case 'running': return s.running;
    case 'received':
    case 'queued': return s.queued;
    case 'waiting_host': return s.waitingHost;
    case 'delivered': return s.done;
    case 'failed': return s.failed;
    case 'cancelled': return s.cancelled;
    case 'expired': return s.expired;
    default: return status;
  }
}

export function botPlural(count: number, singular: string, plural: string, lang: AppLanguage, zhUnit?: string): string {
  if (lang === 'zh-CN' && zhUnit !== undefined) {
    return `${count} ${zhUnit}`;
  }
  return count === 1 ? `1 ${singular}` : `${count} ${plural}`;
}

export function botPresetShortLabel(preset: string, lang: AppLanguage): string {
  return yuyuMonsterLabel(preset, lang === 'zh-CN');
}
