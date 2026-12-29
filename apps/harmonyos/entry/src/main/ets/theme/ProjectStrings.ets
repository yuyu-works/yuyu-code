// Bilingual EN + zh-Hans copy for Custom Project Icons, Home Projects & Bots strip,
// Global RequestBar/RequestSheet, Computer Scope Picker, ProjectPage, ImportSessions,
// WorktreeSettings, and ArchivedSessions — matching Kettu for iOS copy 1:1.

import type { ProjectIconColor, ProjectIconName } from '@yuyu/kit';
import type { AppLanguage } from './Strings';

export interface ProjectStrings {
  // Project icon picker
  customizeIcon: string;
  customizeIconAction: string;
  iconsTab: string;
  emojiTab: string;
  searchIcons: string;
  iconColor: string;
  defaultColor: string;
  noMatchingIcons: string;
  typeOrPasteEmoji: string;
  useEmoji: string;
  enterSingleEmoji: string;
  computerOffline: string;
  reset: string;
  save: string;
  saving: string;
  couldNotUpdateIcon: string;

  // Computer scope & picker
  all: string;
  allComputers: string;
  computersTitle: string;
  ofOnline: string;
  needsYouCount: string;
  runningCount: string;
  sameNetwork: string;
  yourRelay: string;
  kettuRelay: string;
  kettuRelayRegion: string;
  connectingDots: string;
  reconnectingDots: string;
  reconnectingMin: string;
  needsKettuUpdate: string;
  cantConnect: string;
  offline: string;
  offlineSince: string;
  pickerFooterMulti: string;
  pickerFooterSingle: string;
  addComputerEllipsis: string;
  manageComputersEllipsis: string;
  addComputer: string;
  manageComputers: string;

  // Global RequestBar & RequestSheet
  needsYouTitle: string;
  needYouCount: string;
  readingRequest: string;
  waitingForYou: string;
  waitingForAnswer: string;
  waitingForPlan: string;
  waitingForSignIn: string;
  allClear: string;
  requestOfflineHost: string;
  suggestsWorkflow: string;
  openSession: string;
  openBotName: string;
  openRun: string;
  openTask: string;
  reviewStep: string;
  answerAction: string;
  stepWaitingReview: string;
  yourTurnStep: string;
  stepStuck: string;
  stepCantStart: string;
  branchDidntMerge: string;
  stepOf: string;
  documentLabel: string;

  // Home greeting, Bots strip, Projects list & Edit order
  onHost: string;
  goodMorning: string;
  goodAfternoon: string;
  goodEvening: string;
  upLate: string;
  noSessionsYet: string;
  connectingToHost: string;
  connectingToHosts: string;
  noneConnected: string;
  nothingNeedsYou: string;
  readyCount: string;
  offlineSyncedBanner: string;
  retry: string;
  botsTitle: string;
  newBot: string;
  openBot: string;
  newChat: string;
  tasks: string;
  pause: string;
  resume: string;
  botSettings: string;
  pausedLabel: string;
  projectsTitle: string;
  noProject: string;
  editOrder: string;
  done: string;
  archivedSessions: string;
  alwaysFirst: string;
  offlineCantReorder: string;
  updateToReorder: string;
  noProjectsOnHost: string;
  noComputersTitle: string;
  noComputersBody: string;
  offlineProjectsWait: string;
  connectingHostLine: string;
  hostIsOffline: string;
  waitingSingle: string;
  waitingMulti: string;
  runningMulti: string;
  unreadMulti: string;
  failedRow: string;
  limitRow: string;
  resetsAt: string;
  markAsRead: string;
  markAllAsRead: string;
  newSession: string;
  files: string;
  changes: string;
  artifacts: string;
  removeProjectEllipsis: string;
  removeProjectTitle: string;
  removeProjectAction: string;
  removeProjectSessionsLeave: string;
  removeProjectRunningStopOne: string;
  removeProjectRunningStop: string;
  removeProjectFolderStays: string;
  couldNotRemoveProject: string;

  // ProjectPage & NoProjectPage
  projectGone: string;
  searchSessionsPromptOne: string;
  searchSessionsPrompt: string;
  noSessionsOutsideProject: string;
  sessionsStartedInProject: string;
  pinned: string;
  today: string;
  yesterday: string;
  earlierThisWeek: string;
  sessionsGroup: string;
  sessionCountOne: string;
  sessionCountMany: string;
  newSessionInProject: string;
  importSessionsEllipsis: string;
  importSessionsTitle: string;
  worktreeSettingsEllipsis: string;
  worktreeSettingsTitle: string;
  worktreesTitle: string;
  worktreesFooter: string;
  botsWorkingHere: string;
  noBotsWorkingHere: string;
  viewWorkSession: string;
  moveUp: string;
  moveDown: string;
  moveLeft: string;
  moveRight: string;
  switchProjectHint: string;

  // ImportSessionsSheet
  importIntro: string;
  noImportableAgents: string;
  selectAllN: string;
  selectNone: string;
  showOlderSessions: string;
  readingDots: string;
  noneLabel: string;
  selectedOfTotal: string;
  toImportCount: string;
  noSessionsForFolder: string;
  untitledSession: string;
  importedLabel: string;
  heldInTerminal: string;
  cacheMinLeft: string;
  forkACopy: string;
  nothingSelected: string;
  selectedFromAgents: string;
  importingDots: string;
  importAction: string;
  importNSessions: string;
  justNow: string;
  minAgo: string;
  hAgo: string;
  dAgo: string;
  wAgo: string;

  // WorktreeSettingsPage
  terminalPermissionRequired: string;
  branchNameHeading: string;
  branchNameHint: string;
  filesToCopyHeading: string;
  filesToCopyHint: string;
  setupCommandHeading: string;
  setupCommandHint: string;
  firstMessageWaits: string;
  firstMessageWaitsHint: string;
  cleanupHeading: string;
  cleanupHint: string;
  worktreeSaved: string;
  worktreeCopyPlaceholder: string;
  worktreeSetupPlaceholder: string;

  // ArchivedSessionsPage & ArchivedBar
  searchArchivedPrompt: string;
  selectAction: string;
  cancel: string;
  noneSelect: string;
  nSelected: string;
  selectSessions: string;
  matchCountOne: string;
  matchCountMany: string;
  projectFilter: string;
  allProjectsCount: string;
  agentFilter: string;
  allAgentsCount: string;
  selectGroup: string;
  deselectGroup: string;
  openReadOnly: string;
  restore: string;
  deleteAction: string;
  deleteEllipsis: string;
  deleteSessionTitle: string;
  deleteSessionBody: string;
  deleteBatchTitle: string;
  deleteBatchBody: string;
  noArchivedSessions: string;
  noMatchingArchived: string;
  clearFiltersHint: string;
  clearFilters: string;
  restoredOneToast: string;
  restoredManyToast: string;
  undo: string;
  subSessionOf: string;
  archivedReadOnlyBar: string;
}

const EN_PROJECT_STRINGS: ProjectStrings = {
  customizeIcon: 'Customize icon',
  customizeIconAction: 'Customize icon…',
  iconsTab: 'Icons',
  emojiTab: 'Emoji',
  searchIcons: 'Search icons…',
  iconColor: 'Icon color',
  defaultColor: 'Default',
  noMatchingIcons: 'No matching icons.',
  typeOrPasteEmoji: 'Type or paste an emoji…',
  useEmoji: 'Use',
  enterSingleEmoji: 'Enter a single emoji.',
  computerOffline: 'This computer is offline.',
  reset: 'Reset',
  save: 'Save',
  saving: 'Saving…',
  couldNotUpdateIcon: 'Could not update project icon',

  all: 'All',
  allComputers: 'All computers',
  computersTitle: 'Computers',
  ofOnline: '{online} of {total} online',
  needsYouCount: '{n} needs you',
  runningCount: '{n} running',
  sameNetwork: 'Local network',
  yourRelay: 'Your relay',
  kettuRelay: 'Official relay',
  kettuRelayRegion: 'Official relay · {region}',
  connectingDots: 'Connecting…',
  reconnectingDots: 'Reconnecting…',
  reconnectingMin: 'Reconnecting · {min} min',
  needsKettuUpdate: 'Update Yuyu Code to connect',
  cantConnect: 'Can’t connect',
  offline: 'Offline',
  offlineSince: 'Offline since {when}',
  pickerFooterMulti: 'Sessions, Bots, Artifacts and Usage show the computer you pick.',
  pickerFooterSingle: 'Add another computer to see its sessions here too.',
  addComputerEllipsis: 'Add a computer…',
  manageComputersEllipsis: 'Manage computers…',
  addComputer: 'Add a computer',
  manageComputers: 'Manage computers',

  needsYouTitle: 'Needs you',
  needYouCount: '{n} need you',
  readingRequest: 'Reading the request…',
  waitingForYou: 'Waiting for you',
  waitingForAnswer: 'Waiting for your answer',
  waitingForPlan: 'Plan ready for your review',
  waitingForSignIn: 'Sign in required',
  allClear: 'All caught up',
  requestOfflineHost: '{host} is offline — reconnect to answer',
  suggestsWorkflow: 'Suggests a workflow: {title}',
  openSession: 'Open session',
  openBotName: 'Open {name}',
  openRun: 'Open run',
  openTask: 'Open task',
  reviewStep: 'Review {step}',
  answerAction: 'Answer',
  stepWaitingReview: '{step} is waiting for your review',
  yourTurnStep: 'Your turn: {step}',
  stepStuck: '{step} is stuck',
  stepCantStart: '{step} can’t start',
  branchDidntMerge: 'The task’s branch didn’t merge at the end',
  stepOf: 'Step {at} of {total} · {words}',
  documentLabel: 'Document',

  onHost: 'On {host}',
  goodMorning: 'Good morning',
  goodAfternoon: 'Good afternoon',
  goodEvening: 'Good evening',
  upLate: 'Up late',
  noSessionsYet: 'No sessions yet',
  connectingToHost: 'Connecting to {host}…',
  connectingToHosts: 'Connecting to {n} computers…',
  noneConnected: 'None of your computers is connected',
  nothingNeedsYou: 'Nothing needs you here',
  readyCount: '{n} ready',
  offlineSyncedBanner: 'Showing what it last synced. New sessions and requests appear once it’s back.',
  retry: 'Retry',
  botsTitle: 'Bots',
  newBot: 'New Bot',
  openBot: 'Open Bot',
  newChat: 'New chat',
  tasks: 'Tasks',
  pause: 'Pause',
  resume: 'Resume',
  botSettings: 'Bot settings',
  pausedLabel: 'Paused',
  projectsTitle: 'Projects',
  noProject: 'No project',
  editOrder: 'Edit order',
  done: 'Done',
  archivedSessions: 'Archived sessions',
  alwaysFirst: 'Always first',
  offlineCantReorder: 'offline, can’t reorder',
  updateToReorder: 'update Yuyu Code there to reorder',
  noProjectsOnHost: 'No projects on {host} yet.',
  noComputersTitle: 'No computers paired yet',
  noComputersBody: 'Pair a computer running Yuyu Code to see your projects, sessions, and bots here.',
  offlineProjectsWait: '{host} is offline. Its projects show here once it is back.',
  connectingHostLine: 'Connecting to {host}…',
  hostIsOffline: '{host} is offline',
  waitingSingle: 'Waiting · {title}',
  waitingMulti: '{n} waiting · {title}',
  runningMulti: '{n} running · {titles}',
  unreadMulti: '{n} unread · {title}',
  failedRow: 'Failed · {title}',
  limitRow: '{label} limit',
  resetsAt: 'resets {time}',
  markAsRead: 'Mark as read',
  markAllAsRead: 'Mark all as read',
  newSession: 'New session',
  files: 'Files',
  changes: 'Changes',
  artifacts: 'Artifacts',
  removeProjectEllipsis: 'Remove project…',
  removeProjectTitle: 'Remove {name}?',
  removeProjectAction: 'Remove',
  removeProjectSessionsLeave: 'Its {n} sessions leave Yuyu Code.',
  removeProjectRunningStopOne: '1 running session stops.',
  removeProjectRunningStop: '{n} running sessions stop.',
  removeProjectFolderStays: 'The folder and its files stay on {host}.',
  couldNotRemoveProject: 'Couldn’t remove the project',

  projectGone: 'This project is gone',
  searchSessionsPromptOne: 'Search 1 session',
  searchSessionsPrompt: 'Search {n} sessions',
  noSessionsOutsideProject: 'No sessions outside a project on {host}.',
  sessionsStartedInProject: 'Sessions started in {name} show here.',
  pinned: 'Pinned',
  today: 'Today',
  yesterday: 'Yesterday',
  earlierThisWeek: 'Earlier this week',
  sessionsGroup: 'Sessions',
  sessionCountOne: '1 session',
  sessionCountMany: '{n} sessions',
  newSessionInProject: 'New session in {name}',
  importSessionsEllipsis: 'Import sessions…',
  importSessionsTitle: 'Import sessions',
  worktreeSettingsEllipsis: 'Worktree settings…',
  worktreeSettingsTitle: 'Worktree settings',
  worktreesTitle: 'Worktrees',
  worktreesFooter: 'Made by Yuyu Code for its sessions.',
  botsWorkingHere: 'Bots working here',
  noBotsWorkingHere: 'No Bots working here',
  viewWorkSession: 'View work session',
  moveUp: 'Move up',
  moveDown: 'Move down',
  moveLeft: 'Move left',
  moveRight: 'Move right',
  switchProjectHint: 'Switch project',

  importIntro: 'Sessions your agents already have for this folder, such as ones started in a terminal.',
  noImportableAgents: 'No agent here can list its sessions.',
  selectAllN: 'Select all {n}',
  selectNone: 'Select none',
  showOlderSessions: 'Show older sessions',
  readingDots: 'Reading…',
  noneLabel: 'None',
  selectedOfTotal: '{picked} / {total} selected',
  toImportCount: '{n} to import',
  noSessionsForFolder: 'No sessions for this folder.',
  untitledSession: 'Untitled session',
  importedLabel: 'Imported',
  heldInTerminal: 'Open in a terminal · exit it there first',
  cacheMinLeft: 'Cache {min} min left',
  forkACopy: 'Fork a copy',
  nothingSelected: 'Nothing selected',
  selectedFromAgents: '{count} sessions from {agents} agents',
  importingDots: 'Importing…',
  importAction: 'Import',
  importNSessions: 'Import {n} sessions',
  justNow: 'just now',
  minAgo: '{n} min ago',
  hAgo: '{n} h ago',
  dAgo: '{n} d ago',
  wAgo: '{n} w ago',

  terminalPermissionRequired: 'Only the owner of this host can change these from here, unless they let paired devices use its terminal.',
  branchNameHeading: 'Branch name',
  branchNameHint: '{slug} is generated from the first message, {type} is the kind of change, and {issue} is an issue number. Default: yuyu/{slug}.',
  filesToCopyHeading: 'Files to copy',
  filesToCopyHint: 'Paths in the project, one per line, copied into each new worktree. The project’s .worktreeinclude is read too.',
  setupCommandHeading: 'Setup command',
  setupCommandHint: 'Runs on {host} in each new worktree, for at most 10 minutes. Kept in Yuyu Code, never read from the repository.',
  firstMessageWaits: 'First message waits for setup',
  firstMessageWaitsHint: 'The agent starts once files are copied and the command has finished.',
  cleanupHeading: 'Cleanup',
  cleanupHint: 'When the last session in a worktree is archived, Yuyu Code asks whether to remove it. Worktrees you made yourself are never touched.',
  worktreeSaved: 'Worktree settings saved',
  worktreeCopyPlaceholder: '.env\n.env.local',
  worktreeSetupPlaceholder: 'pnpm install',

  searchArchivedPrompt: 'Search {n} archived',
  selectAction: 'Select',
  cancel: 'Cancel',
  noneSelect: 'None',
  nSelected: '{n} selected',
  selectSessions: 'Select sessions',
  matchCountOne: '1 match',
  matchCountMany: '{n} matches',
  projectFilter: 'Project',
  allProjectsCount: 'All projects ({n})',
  agentFilter: 'Agent',
  allAgentsCount: 'All agents ({n})',
  selectGroup: 'Select group',
  deselectGroup: 'Deselect group',
  openReadOnly: 'Open read-only',
  restore: 'Restore',
  deleteAction: 'Delete',
  deleteEllipsis: 'Delete…',
  deleteSessionTitle: 'Delete “{title}”?',
  deleteSessionBody: 'The conversation is deleted from {host}. This can’t be undone.',
  deleteBatchTitle: 'Delete {n} archived sessions?',
  deleteBatchBody: 'These conversations are permanently deleted from {host}. This can’t be undone.',
  noArchivedSessions: 'No archived sessions',
  noMatchingArchived: 'No matching archived sessions',
  clearFiltersHint: 'Try clearing the search or filter to see more archived sessions.',
  clearFilters: 'Clear filters',
  restoredOneToast: 'Restored “{title}”',
  restoredManyToast: 'Restored {n} sessions',
  undo: 'Undo',
  subSessionOf: 'Sub-session of “{parent}”',
  archivedReadOnlyBar: 'Archived · read-only',
};

const ZH_PROJECT_STRINGS: ProjectStrings = {
  customizeIcon: '自定义图标',
  customizeIconAction: '自定义图标…',
  iconsTab: '图标',
  emojiTab: '表情',
  searchIcons: '搜索图标…',
  iconColor: '图标颜色',
  defaultColor: '默认',
  noMatchingIcons: '没有匹配的图标。',
  typeOrPasteEmoji: '输入或粘贴一个表情…',
  useEmoji: '使用',
  enterSingleEmoji: '请输入单个有效表情。',
  computerOffline: '此电脑当前离线。',
  reset: '恢复默认',
  save: '保存',
  saving: '保存中…',
  couldNotUpdateIcon: '无法更新项目图标',

  all: '全部',
  allComputers: '全部电脑',
  computersTitle: '电脑',
  ofOnline: '{online}/{total} 台在线',
  needsYouCount: '{n} 项待处理',
  runningCount: '{n} 运行中',
  sameNetwork: '局域网',
  yourRelay: '自建中继',
  kettuRelay: '官方中继',
  kettuRelayRegion: '官方中继 · {region}',
  connectingDots: '连接中…',
  reconnectingDots: '重新连接中…',
  reconnectingMin: '重连中 · {min} 分钟',
  needsKettuUpdate: '更新鱼鱼 Code 以连接',
  cantConnect: '无法连接',
  offline: '离线',
  offlineSince: '离线于 {when}',
  pickerFooterMulti: '会话、Bot、作品与用量都会按所选电脑筛选。',
  pickerFooterSingle: '添加另一台电脑即可在此查看它的会话。',
  addComputerEllipsis: '添加电脑…',
  manageComputersEllipsis: '管理电脑…',
  addComputer: '添加电脑',
  manageComputers: '管理电脑',

  needsYouTitle: '等你处理',
  needYouCount: '{n} 项需要你',
  readingRequest: '正在读取请求…',
  waitingForYou: '等待你处理',
  waitingForAnswer: '等待你的答复',
  waitingForPlan: '计划等待你确认',
  waitingForSignIn: '需要登录',
  allClear: '已全部处理',
  requestOfflineHost: '{host} 当前离线，重新连接后可回复',
  suggestsWorkflow: '建议工作流：{title}',
  openSession: '打开会话',
  openBotName: '打开 {name}',
  openRun: '打开运行记录',
  openTask: '打开任务',
  reviewStep: '审阅 {step}',
  answerAction: '回复',
  stepWaitingReview: '{step} 正在等待你审阅',
  yourTurnStep: '轮到你：{step}',
  stepStuck: '{step} 卡住了',
  stepCantStart: '{step} 无法启动',
  branchDidntMerge: '任务分支在结束时未能合并',
  stepOf: '第 {at}/{total} 步 · {words}',
  documentLabel: '文档',

  onHost: '在 {host}',
  goodMorning: '早上好',
  goodAfternoon: '下午好',
  goodEvening: '晚上好',
  upLate: '夜深了',
  noSessionsYet: '暂无会话',
  connectingToHost: '正在连接 {host}…',
  connectingToHosts: '正在连接 {n} 台电脑…',
  noneConnected: '当前没有已连接的电脑',
  nothingNeedsYou: '暂时没有待处理事项',
  readyCount: '{n} 项已就绪',
  offlineSyncedBanner: '当前显示上次同步内容，电脑重新上线后会同步新会话和请求。',
  retry: '重试',
  botsTitle: 'Bots',
  newBot: '新建 Bot',
  openBot: '打开 Bot',
  newChat: '新建对话',
  tasks: '任务',
  pause: '暂停',
  resume: '恢复',
  botSettings: 'Bot 设置',
  pausedLabel: '已暂停',
  projectsTitle: '项目',
  noProject: '无项目',
  editOrder: '编辑排序',
  done: '完成',
  archivedSessions: '已归档会话',
  alwaysFirst: '始终置顶',
  offlineCantReorder: '离线，无法排序',
  updateToReorder: '更新此电脑上的鱼鱼 Code 后可排序',
  noProjectsOnHost: '{host} 上还没有项目。',
  noComputersTitle: '还没有已配对的电脑',
  noComputersBody: '配对一台运行鱼鱼 Code 的电脑后，这里会显示你的项目、会话和 Bot。',
  offlineProjectsWait: '{host} 当前离线，重新连上后会显示其项目。',
  connectingHostLine: '正在连接 {host}…',
  hostIsOffline: '{host} 已离线',
  waitingSingle: '待处理 · {title}',
  waitingMulti: '{n} 项待处理 · {title}',
  runningMulti: '{n} 运行中 · {titles}',
  unreadMulti: '{n} 条未读 · {title}',
  failedRow: '失败 · {title}',
  limitRow: '{label}限额已满',
  resetsAt: '{time} 重置',
  markAsRead: '标为已读',
  markAllAsRead: '全部标为已读',
  newSession: '新建会话',
  files: '文件',
  changes: '变更',
  artifacts: '作品',
  removeProjectEllipsis: '移除项目…',
  removeProjectTitle: '移除「{name}」？',
  removeProjectAction: '移除',
  removeProjectSessionsLeave: '该项目下的 {n} 个会话将从鱼鱼 Code 中移除。',
  removeProjectRunningStopOne: '1 个运行中的会话将停止。',
  removeProjectRunningStop: '{n} 个运行中的会话将停止。',
  removeProjectFolderStays: '{host} 上的文件夹和本地文件不会被删除。',
  couldNotRemoveProject: '无法移除项目',

  projectGone: '此项目已不存在',
  searchSessionsPromptOne: '搜索 1 个会话',
  searchSessionsPrompt: '搜索 {n} 个会话',
  noSessionsOutsideProject: '{host} 上暂无无项目会话。',
  sessionsStartedInProject: '在 {name} 中发起的会话会显示在这里。',
  pinned: '置顶',
  today: '今天',
  yesterday: '昨天',
  earlierThisWeek: '本周更早',
  sessionsGroup: '会话',
  sessionCountOne: '1 个会话',
  sessionCountMany: '{n} 个会话',
  newSessionInProject: '在 {name} 中新建会话',
  importSessionsEllipsis: '导入会话…',
  importSessionsTitle: '导入会话',
  worktreeSettingsEllipsis: 'Worktree 设置…',
  worktreeSettingsTitle: 'Worktree 设置',
  worktreesTitle: '工作树',
  worktreesFooter: '由鱼鱼 Code 为会话自动创建。',
  botsWorkingHere: '在此工作的 Bot',
  noBotsWorkingHere: '当前没有在此工作的 Bot',
  viewWorkSession: '查看工作会话',
  moveUp: '上移',
  moveDown: '下移',
  moveLeft: '左移',
  moveRight: '右移',
  switchProjectHint: '切换项目',

  importIntro: 'Agent 在此目录中已有的会话（例如在终端中启动的会话）。',
  noImportableAgents: '此电脑上没有支持列出历史会话的 Agent。',
  selectAllN: '全选 {n} 项',
  selectNone: '取消全选',
  showOlderSessions: '加载更早会话',
  readingDots: '读取中…',
  noneLabel: '无',
  selectedOfTotal: '已选 {picked}/{total}',
  toImportCount: '{n} 个可导入',
  noSessionsForFolder: '该目录下没有可导入的会话。',
  untitledSession: '未命名会话',
  importedLabel: '已导入',
  heldInTerminal: '正在终端中打开 · 请先在终端退出',
  cacheMinLeft: '缓存剩余 {min} 分钟',
  forkACopy: '复制副本',
  nothingSelected: '未选择会话',
  selectedFromAgents: '已选 {count} 个会话（来自 {agents} 个 Agent）',
  importingDots: '导入中…',
  importAction: '导入',
  importNSessions: '导入 {n} 个会话',
  justNow: '刚刚',
  minAgo: '{n} 分钟前',
  hAgo: '{n} 小时前',
  dAgo: '{n} 天前',
  wAgo: '{n} 周前',

  terminalPermissionRequired: '仅宿主机拥有者可在此修改这些设置，除非允许配对设备使用该电脑终端。',
  branchNameHeading: '分支名称模板',
  branchNameHint: '{slug} 由首条消息生成，{type} 为变更类型，{issue} 为关联议题号。默认：yuyu/{slug}。',
  filesToCopyHeading: '需复制的文件',
  filesToCopyHint: '项目内相对路径，每行一条，创建新 Worktree 时自动复制。同时也会读取项目的 .worktreeinclude。',
  setupCommandHeading: '初始化命令',
  setupCommandHint: '创建新 Worktree 时在 {host} 上执行，最长 10 分钟。仅保存在鱼鱼 Code，不会读取仓库脚本。',
  firstMessageWaits: '首条消息等待初始化完成',
  firstMessageWaitsHint: '等文件复制和初始化命令完成后再启动 Agent。',
  cleanupHeading: '清理策略',
  cleanupHint: '当某个 Worktree 的最后一个会话归档时，鱼鱼 Code 会询问是否清理。你自己创建的 Worktree 不会被改动。',
  worktreeSaved: '已保存 Worktree 设置',
  worktreeCopyPlaceholder: '.env\n.env.local',
  worktreeSetupPlaceholder: 'pnpm install',

  searchArchivedPrompt: '搜索 {n} 个已归档会话',
  selectAction: '选择',
  cancel: '取消',
  noneSelect: '取消全选',
  nSelected: '已选 {n} 项',
  selectSessions: '选择会话',
  matchCountOne: '1 条匹配',
  matchCountMany: '{n} 条匹配',
  projectFilter: '项目',
  allProjectsCount: '全部项目 ({n})',
  agentFilter: '智能体',
  allAgentsCount: '全部智能体 ({n})',
  selectGroup: '全选本组',
  deselectGroup: '取消本组',
  openReadOnly: '只读查看',
  restore: '恢复',
  deleteAction: '删除',
  deleteEllipsis: '删除…',
  deleteSessionTitle: '删除「{title}」？',
  deleteSessionBody: '将从 {host} 上永久删除此对话，无法撤销。',
  deleteBatchTitle: '删除 {n} 个已归档会话？',
  deleteBatchBody: '将从 {host} 上永久删除这些对话，无法撤销。',
  noArchivedSessions: '暂无已归档会话',
  noMatchingArchived: '没有匹配的已归档会话',
  clearFiltersHint: '试试清空搜索词或筛选条件查看更多已归档会话。',
  clearFilters: '清除筛选',
  restoredOneToast: '已恢复「{title}」',
  restoredManyToast: '已恢复 {n} 个会话',
  undo: '撤销',
  subSessionOf: '「{parent}」的子会话',
  archivedReadOnlyBar: '已归档 · 只读',
};

export function projectStrings(lang: AppLanguage): ProjectStrings {
  return lang === 'zh-CN' ? ZH_PROJECT_STRINGS : EN_PROJECT_STRINGS;
}

export function localizedProjectIconColorName(color: ProjectIconColor | null, lang: AppLanguage): string {
  const zh = lang === 'zh-CN';
  if (color === null) return zh ? '默认' : 'Default';
  switch (color) {
    case 'red': return zh ? '红色' : 'Red';
    case 'orange': return zh ? '橙色' : 'Orange';
    case 'yellow': return zh ? '黄色' : 'Yellow';
    case 'green': return zh ? '绿色' : 'Green';
    case 'blue': return zh ? '蓝色' : 'Blue';
    case 'purple': return zh ? '紫色' : 'Purple';
    case 'pink': return zh ? '粉色' : 'Pink';
    case 'slate': return zh ? '灰蓝' : 'Slate';
  }
}

export function localizedProjectIconName(name: ProjectIconName, lang: AppLanguage): string {
  const zh = lang === 'zh-CN';
  switch (name) {
    case 'folder': return zh ? '文件夹' : 'Folder';
    case 'code': return zh ? '代码' : 'Source code';
    case 'terminal': return zh ? '终端' : 'Terminal';
    case 'git-branch': return zh ? 'Git 分支' : 'Git branch';
    case 'bug': return zh ? '调试' : 'Bug';
    case 'wrench': return zh ? '工具' : 'Tools';
    case 'settings': return zh ? '设置' : 'Settings';
    case 'globe': return zh ? '网页' : 'Web';
    case 'server': return zh ? '服务器' : 'Server';
    case 'database': return zh ? '数据库' : 'Database';
    case 'cloud': return zh ? '云端' : 'Cloud';
    case 'cpu': return zh ? '芯片' : 'CPU';
    case 'smartphone': return zh ? '移动端' : 'Mobile';
    case 'laptop': return zh ? '桌面端' : 'Desktop';
    case 'sparkles': return zh ? '智能' : 'AI';
    case 'brain': return zh ? '大脑' : 'Brain';
    case 'robot': return zh ? '机器人' : 'Robot';
    case 'flask': return zh ? '实验' : 'Lab';
    case 'rocket': return zh ? '火箭' : 'Rocket';
    case 'bolt': return zh ? '闪电' : 'Bolt';
    case 'palette': return zh ? '设计' : 'Design';
    case 'layers': return zh ? '架构' : 'Layers';
    case 'cube': return zh ? '模块' : 'Module';
    case 'package': return zh ? '依赖包' : 'Package';
    case 'file': return zh ? '文档' : 'Document';
    case 'book': return zh ? '知识库' : 'Book';
    case 'notebook': return zh ? '笔记' : 'Notes';
    case 'briefcase': return zh ? '工作' : 'Work';
    case 'chart': return zh ? '图表' : 'Analytics';
    case 'shield': return zh ? '安全' : 'Security';
    case 'lock': return zh ? '私密' : 'Private';
    case 'compass': return zh ? '探索' : 'Explore';
    case 'home': return zh ? '主项目' : 'Home';
    case 'star': return zh ? '星标' : 'Favorite';
    case 'heart': return zh ? '喜欢' : 'Heart';
    case 'flame': return zh ? '核心' : 'Flame';
    case 'bulb': return zh ? '灵感' : 'Idea';
    case 'coffee': return zh ? '日常' : 'Coffee';
    case 'gamepad': return zh ? '游戏' : 'Game';
    case 'music': return zh ? '音乐' : 'Music';
    case 'camera': return zh ? '影像' : 'Media';
    case 'bookmark': return zh ? '书签' : 'Bookmark';
  }
}

/** What a session waits for, in words: `reason` is its state as the computer sends it. */
export function needsYouWords(reason: string, lang: AppLanguage): string {
  const s = projectStrings(lang);
  switch (reason) {
    case 'awaiting_permission':
    case 'awaiting_question':
      return s.waitingForAnswer;
    case 'plan_approval':
      return s.waitingForPlan;
    case 'auth_required':
      return s.waitingForSignIn;
    // The other states say how the session runs, not what it waits for.
    default:
      return s.waitingForYou;
  }
}

export function formatMonthHeading(year: number, monthIndex: number, lang: AppLanguage, nowYear: number = new Date().getFullYear()): string {
  if (lang === 'zh-CN') {
    const m = monthIndex + 1;
    return year === nowYear ? `${m}月` : `${year}年${m}月`;
  }
  const months: string[] = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];
  const label = months[monthIndex] ?? '';
  return year === nowYear ? label : `${label} ${year}`;
}
