// Bilingual EN + zh-Hans copy for Workstream H1 additions:
// HomeBotsStrip, EditProjectSheet, HostFolderBrowser New Folder, complete Session menu &
// Archive-with-children confirmation, GlobalSearch Clear, and New Session v21 Block Layout.

import type { AppLanguage } from './Strings';

export interface HomeNewSessionStrings {
  // Home Bots strip
  botsWaitingCount: string;
  botIdleOne: string;
  botIdleMany: string;
  reviewAction: string;
  dismissAction: string;
  botPeekWorking: string;
  botPeekQueued: string;
  botPeekDoneToday: string;
  botPeekNothing: string;
  botPeekWaitingSuffix: string;
  botPeekPaused: string;
  botWorkReadOnlyNote: string;

  // Home & Project actions
  openProject: string;
  editProjectEllipsis: string;
  editProjectTitle: string;
  pinProject: string;
  unpinProject: string;
  archiveProjectEllipsis: string;
  archiveProjectTitle: string;
  archiveProjectBody: string;
  archiveProjectAction: string;
  archiveProjectUnarchive: string;
  showArchivedCount: string;
  sortBy: string;
  sortActivity: string;
  sortCreated: string;
  sortName: string;
  sortCustom: string;
  hideEmptyProjects: string;
  showEmptyProjects: string;
  showBots: string;
  collapseAll: string;
  expandAll: string;
  viewList: string;
  viewTree: string;
  groupByComputer: string;
  groupFlat: string;
  allEmptyHidden: string;
  showAllProjects: string;
  holdDragHint: string;

  // EditProjectSheet
  displayNameLabel: string;
  displayNamePlaceholder: string;
  displayNameHint: string;
  changeIconHint: string;
  repositoriesAndFolders: string;
  rescan: string;
  rescanning: string;
  primaryRoot: string;
  discoveredRepo: string;
  addedFolder: string;
  missingPath: string;
  ignoreAction: string;
  restoreAction: string;
  removeFolderAction: string;
  ignoredRepositories: string;
  addFolderEllipsis: string;
  addFolderNote: string;
  addFolderVerb: string;
  couldNotSaveProject: string;
  couldNotRescanProject: string;

  // HostFolderBrowser New Folder
  newFolder: string;
  folderNamePlaceholder: string;
  createAction: string;
  createsFolderIn: string;
  invalidFolderName: string;
  couldNotCreateFolder: string;

  // Complete Session Context Menu & Archive-with-Children Sheet
  stopAction: string;
  pinAction: string;
  unpinAction: string;
  markAsReadAction: string;
  markAsUnreadAction: string;
  renameEllipsis: string;
  renameSessionTitle: string;
  renamePlaceholder: string;
  renameAction: string;
  muteNotifications: string;
  unmuteNotifications: string;
  forkAction: string;
  newSubSessionAction: string;
  pullRequestNumber: string;
  copyResumeCommand: string;
  copiedResumeToast: string;
  archiveAction: string;
  archiveAllAction: string;
  archiveOnlyThisAction: string;
  archiveOnlyThisShort: string;
  stopAndArchiveAll: string;
  archiveConfirmTitle: string;
  archiveHasSubSessionsOne: string;
  archiveHasSubSessionsMany: string;
  archiveStopsSubSessionsWarn: string;
  runningCommandPrefix: string;
  runningSimple: string;
  idleSimple: string;
  idleFinishedAgo: string;
  deleteSessionEllipsis: string;

  // GlobalSearchPage
  clearRecent: string;
  youPrefix: string;

  // New Session v21 Block Layout
  sessionTab: string;
  workflowTab: string;
  pickUpHeading: string;
  latestArtifactsHeading: string;
  viewAllAction: string;
  artifactVersion: string;
  computerHeading: string;
  allCountAction: string;
  searchComputersPlaceholder: string;
  noMatchingComputers: string;
  updateKettuOnComputer: string;
  computerSwitchFooter: string;
  cpuMemFormat: string;
  projectHeading: string;
  chooseAProject: string;
  scratchFolderOn: string;
  whereItWorks: string;
  afterChooseProject: string;
  localFolder: string;
  newWorktree: string;
  autoBranch: string;
  autoBranchFrom: string;
  branchFromBase: string;
  changedFilesCount: string;
  projectNotOnHost: string;
  searchProjectsPlaceholder: string;
  recentProjectsHeading: string;
  matchingProjectsHeading: string;
  noMatchingProjects: string;
  moreCount: string;
  openFolderOnHost: string;
  agentHeading: string;
  rolesHeading: string;
  defaultBadge: string;
  signInAction: string;
  signInNeeded: string;
  noModelSourcesBadge: string;
  turnedOffSection: string;
  turnedOffStatus: string;
  outdatedSection: string;
  notInstalledSection: string;
  notInstalledStatus: string;
  updateAction: string;
  updatingAction: string;
  installAction: string;
  installingAction: string;
  manageAgentsEllipsis: string;
  startingAsRole: string;
  changeAction: string;
  agentNotOnHostSwitched: string;
  agentNotOnHostNone: string;
  agentOutdatedReason: string;
  apiKeyLabel: string;
  noComputerConnectedTitle: string;
  noComputerConnectedBody: string;
  noAgentsOnHostTitle: string;
  noAgentsOnHostBody: string;
  searchAgentsPlaceholder: string;
  mentionAction: string;
  slashCommandsAction: string;
  noSlashCommands: string;
  workflowHeading: string;
  chooseWorkflow: string;
  modelSettingsTitle: string;
  switchAgentEllipsis: string;
  statusWaiting: string;
  statusWorking: string;
  statusError: string;
  statusSignIn: string;
  statusStopped: string;
}

const EN_STRINGS: HomeNewSessionStrings = {
  botsWaitingCount: '{n} waiting',
  botIdleOne: '1 Bot has been idle for 30+ days',
  botIdleMany: '{n} Bots have been idle for 30+ days',
  reviewAction: 'Review',
  dismissAction: 'Dismiss',
  botPeekWorking: 'Working',
  botPeekQueued: 'Queued',
  botPeekDoneToday: 'Done today',
  botPeekNothing: 'Nothing to do right now',
  botPeekWaitingSuffix: 'waiting',
  botPeekPaused: 'Paused',
  botWorkReadOnlyNote: 'Bot work sessions are read-only.',

  openProject: 'Open project',
  editProjectEllipsis: 'Edit project…',
  editProjectTitle: 'Edit project',
  pinProject: 'Pin project',
  unpinProject: 'Unpin project',
  archiveProjectEllipsis: 'Archive project…',
  archiveProjectTitle: 'Archive {name}?',
  archiveProjectBody: 'Its sessions are archived on {host}. You can restore them later from Archived sessions.',
  archiveProjectAction: 'Archive project',
  archiveProjectUnarchive: 'Unarchive project',
  showArchivedCount: 'Show archived ({n})',
  sortBy: 'Sort by',
  sortActivity: 'Activity',
  sortCreated: 'Created',
  sortName: 'Name',
  sortCustom: 'Custom',
  hideEmptyProjects: 'Hide empty projects',
  showEmptyProjects: 'Show empty projects',
  showBots: 'Show Bots',
  collapseAll: 'Collapse all',
  expandAll: 'Expand all',
  viewList: 'Project list',
  viewTree: 'Expanded tree',
  groupByComputer: 'By computer',
  groupFlat: 'Flat list',
  allEmptyHidden: 'All {n} empty projects are hidden.',
  showAllProjects: 'Show empty projects',
  holdDragHint: 'Hold and drag to reorder',

  displayNameLabel: 'Display name',
  displayNamePlaceholder: 'Project name',
  displayNameHint: 'Leave blank to use the folder name.',
  changeIconHint: 'Tap icon to change',
  repositoriesAndFolders: 'Repositories & folders',
  rescan: 'Rescan',
  rescanning: 'Rescanning…',
  primaryRoot: 'Primary root',
  discoveredRepo: 'Discovered',
  addedFolder: 'Added',
  missingPath: 'Missing',
  ignoreAction: 'Ignore',
  restoreAction: 'Restore',
  removeFolderAction: 'Remove',
  ignoredRepositories: 'Ignored repositories',
  addFolderEllipsis: 'Add folder…',
  addFolderNote: 'Pick another repository or folder to work in alongside this project.',
  addFolderVerb: 'Add folder',
  couldNotSaveProject: 'Couldn’t save project changes',
  couldNotRescanProject: 'Couldn’t rescan repositories',

  newFolder: 'New folder',
  folderNamePlaceholder: 'Folder name',
  createAction: 'Create',
  createsFolderIn: 'Creates a folder in {path}',
  invalidFolderName: 'Enter a valid folder name without slashes.',
  couldNotCreateFolder: 'Couldn’t create folder',

  stopAction: 'Stop',
  pinAction: 'Pin',
  unpinAction: 'Unpin',
  markAsReadAction: 'Mark as read',
  markAsUnreadAction: 'Mark as unread',
  renameEllipsis: 'Rename…',
  renameSessionTitle: 'Rename session',
  renamePlaceholder: 'Title',
  renameAction: 'Rename',
  muteNotifications: 'Mute notifications',
  unmuteNotifications: 'Unmute notifications',
  forkAction: 'Fork',
  newSubSessionAction: 'New sub-session',
  pullRequestNumber: 'Pull request #{n}',
  copyResumeCommand: 'Copy resume command',
  copiedResumeToast: 'Resume command copied',
  archiveAction: 'Archive',
  archiveAllAction: 'Archive all',
  archiveOnlyThisAction: 'Archive only this session',
  archiveOnlyThisShort: 'Archive only this',
  stopAndArchiveAll: 'Stop and archive all',
  archiveConfirmTitle: 'Archive “{title}”?',
  archiveHasSubSessionsOne: 'It has 1 sub-session:',
  archiveHasSubSessionsMany: 'It has {n} sub-sessions:',
  archiveStopsSubSessionsWarn: 'Archiving all stops what the sub-sessions are running, and Undo does not bring it back.',
  runningCommandPrefix: 'Running {cmd}',
  runningSimple: 'Running',
  idleSimple: 'Idle',
  idleFinishedAgo: 'Idle · finished {ago}',
  deleteSessionEllipsis: 'Delete…',

  clearRecent: 'Clear',
  youPrefix: 'You: ',

  sessionTab: 'Session',
  workflowTab: 'Workflow',
  pickUpHeading: 'Pick up where you left off',
  latestArtifactsHeading: 'Latest artifacts',
  viewAllAction: 'View all',
  artifactVersion: 'v{v}',
  computerHeading: 'Computer',
  allCountAction: 'All {n}',
  searchComputersPlaceholder: 'Search computers…',
  noMatchingComputers: 'No matching computers.',
  updateKettuOnComputer: 'Update Yuyu Code on this computer to connect',
  computerSwitchFooter: 'Switching computer keeps the same project and agent when available. Unsent attachments are cleared.',
  cpuMemFormat: 'CPU {cpu}% · Mem {mem}%',
  projectHeading: 'Project',
  chooseAProject: 'Choose a project',
  scratchFolderOn: 'Scratch folder on {host}',
  whereItWorks: 'Working directory',
  afterChooseProject: 'Choose a project first to use a worktree',
  localFolder: 'Local',
  newWorktree: 'New worktree',
  autoBranch: 'Auto branch',
  autoBranchFrom: 'Auto branch from {base}',
  branchFromBase: '{branch} from {base}',
  changedFilesCount: '{n} changed',
  projectNotOnHost: '{name} isn’t on {host}',
  searchProjectsPlaceholder: 'Search projects…',
  recentProjectsHeading: 'Recent',
  matchingProjectsHeading: 'Matching projects',
  noMatchingProjects: 'No matching projects.',
  moreCount: '{n} more',
  openFolderOnHost: 'Open a folder on {host}…',
  agentHeading: 'Agent',
  rolesHeading: 'Roles',
  defaultBadge: 'Default',
  signInAction: 'Sign in',
  signInNeeded: 'Sign in required',
  noModelSourcesBadge: 'No sources',
  turnedOffSection: 'Turned off',
  turnedOffStatus: 'Turned off',
  outdatedSection: 'Update available',
  notInstalledSection: 'Not installed',
  notInstalledStatus: 'Not installed',
  updateAction: 'Update',
  updatingAction: 'Updating…',
  installAction: 'Install',
  installingAction: 'Installing…',
  manageAgentsEllipsis: 'Manage agents…',
  startingAsRole: 'Starting as {role}',
  changeAction: 'Change',
  agentNotOnHostSwitched: '{prev} isn’t on {host} — switched to {next}',
  agentNotOnHostNone: '{prev} isn’t on {host}',
  agentOutdatedReason: 'Update to {ver}',
  apiKeyLabel: 'API key',
  noComputerConnectedTitle: 'No computer is connected',
  noComputerConnectedBody: 'Bring one of your computers online or add a new computer to start a session.',
  noAgentsOnHostTitle: 'No agents ready on {host}',
  noAgentsOnHostBody: 'Install or enable an agent on this computer to start a new session.',
  searchAgentsPlaceholder: 'Search agents…',
  mentionAction: 'Mention (@)',
  slashCommandsAction: 'Slash commands (/)',
  noSlashCommands: 'No commands available yet',
  workflowHeading: 'Workflow',
  chooseWorkflow: 'Choose a workflow',
  modelSettingsTitle: 'Model & options',
  switchAgentEllipsis: 'Switch agent…',
  statusWaiting: 'Waiting',
  statusWorking: 'Working',
  statusError: 'Error',
  statusSignIn: 'Sign in',
  statusStopped: 'Stopped',
};

const ZH_STRINGS: HomeNewSessionStrings = {
  botsWaitingCount: '{n} 项待处理',
  botIdleOne: '1 个 Bot 已闲置超过 30 天',
  botIdleMany: '{n} 个 Bot 已闲置超过 30 天',
  reviewAction: '查看',
  dismissAction: '忽略',
  botPeekWorking: '工作中',
  botPeekQueued: '排队中',
  botPeekDoneToday: '今日完成',
  botPeekNothing: '当前暂无待办',
  botPeekWaitingSuffix: '待处理',
  botPeekPaused: '已暂停',
  botWorkReadOnlyNote: 'Bot 工作会话为只读。',

  openProject: '打开项目',
  editProjectEllipsis: '编辑项目…',
  editProjectTitle: '编辑项目',
  pinProject: '置顶项目',
  unpinProject: '取消置顶',
  archiveProjectEllipsis: '归档项目…',
  archiveProjectTitle: '归档「{name}」？',
  archiveProjectBody: '项目内的会话将在 {host} 上归档，之后可在已归档会话中恢复。',
  archiveProjectAction: '归档项目',
  archiveProjectUnarchive: '取消归档项目',
  showArchivedCount: '查看已归档 ({n})',
  sortBy: '排序方式',
  sortActivity: '最近活跃',
  sortCreated: '创建时间',
  sortName: '名称',
  sortCustom: '自定义',
  hideEmptyProjects: '隐藏空项目',
  showEmptyProjects: '显示空项目',
  showBots: '显示 Bots',
  collapseAll: '全部收起',
  expandAll: '全部展开',
  viewList: '项目列表',
  viewTree: '展开树',
  groupByComputer: '按电脑分组',
  groupFlat: '平铺列表',
  allEmptyHidden: '已隐藏全部 {n} 个空项目。',
  showAllProjects: '显示空项目',
  holdDragHint: '长按拖动可调整顺序',

  displayNameLabel: '显示名称',
  displayNamePlaceholder: '项目名称',
  displayNameHint: '留空则使用文件夹名称。',
  changeIconHint: '点击图标更改',
  repositoriesAndFolders: '仓库与文件夹',
  rescan: '重新扫描',
  rescanning: '扫描中…',
  primaryRoot: '主目录',
  discoveredRepo: '自动发现',
  addedFolder: '已添加',
  missingPath: '路径缺失',
  ignoreAction: '忽略',
  restoreAction: '恢复',
  removeFolderAction: '移除',
  ignoredRepositories: '已忽略的仓库',
  addFolderEllipsis: '添加文件夹…',
  addFolderNote: '选择另一个仓库或文件夹与该项目一起工作。',
  addFolderVerb: '添加文件夹',
  couldNotSaveProject: '无法保存项目更改',
  couldNotRescanProject: '无法重新扫描仓库',

  newFolder: '新建文件夹',
  folderNamePlaceholder: '文件夹名称',
  createAction: '创建',
  createsFolderIn: '将在 {path} 中创建文件夹',
  invalidFolderName: '请输入不含斜杠的有效文件夹名称。',
  couldNotCreateFolder: '无法创建文件夹',

  stopAction: '停止',
  pinAction: '置顶',
  unpinAction: '取消置顶',
  markAsReadAction: '标为已读',
  markAsUnreadAction: '标为未读',
  renameEllipsis: '重命名…',
  renameSessionTitle: '重命名会话',
  renamePlaceholder: '标题',
  renameAction: '重命名',
  muteNotifications: '静音通知',
  unmuteNotifications: '取消静音通知',
  forkAction: '分叉',
  newSubSessionAction: '新建子会话',
  pullRequestNumber: '拉取请求 #{n}',
  copyResumeCommand: '复制恢复命令',
  copiedResumeToast: '已复制恢复命令',
  archiveAction: '归档',
  archiveAllAction: '归档全部',
  archiveOnlyThisAction: '仅归档此会话',
  archiveOnlyThisShort: '仅归档此会话',
  stopAndArchiveAll: '停止并归档全部',
  archiveConfirmTitle: '归档「{title}」？',
  archiveHasSubSessionsOne: '包含 1 个子会话：',
  archiveHasSubSessionsMany: '包含 {n} 个子会话：',
  archiveStopsSubSessionsWarn: '归档全部会停止正在运行的子会话，且撤销后不会自动恢复运行。',
  runningCommandPrefix: '正在运行 {cmd}',
  runningSimple: '运行中',
  idleSimple: '空闲',
  idleFinishedAgo: '空闲 · 完成于 {ago}',
  deleteSessionEllipsis: '删除…',

  clearRecent: '清空',
  youPrefix: '你：',

  sessionTab: '会话',
  workflowTab: '工作流',
  pickUpHeading: '继续之前的会话',
  latestArtifactsHeading: '最新作品',
  viewAllAction: '查看全部',
  artifactVersion: 'v{v}',
  computerHeading: '电脑',
  allCountAction: '全部 {n}',
  searchComputersPlaceholder: '搜索电脑…',
  noMatchingComputers: '没有匹配的电脑。',
  updateKettuOnComputer: '更新此电脑上的鱼鱼 Code 以连接',
  computerSwitchFooter: '切换电脑时会尽量保留同名项目和智能体；未发送的附件会被清空。',
  cpuMemFormat: 'CPU {cpu}% · 内存 {mem}%',
  projectHeading: '项目',
  chooseAProject: '选择项目',
  scratchFolderOn: '{host} 上的临时目录',
  whereItWorks: '工作目录',
  afterChooseProject: '请先选择项目以使用工作树',
  localFolder: '本地目录',
  newWorktree: '新建工作树',
  autoBranch: '自动分支',
  autoBranchFrom: '基于 {base} 自动建分支',
  branchFromBase: '基于 {base} · {branch}',
  changedFilesCount: '{n} 处改动',
  projectNotOnHost: '{host} 上没有「{name}」',
  searchProjectsPlaceholder: '搜索项目…',
  recentProjectsHeading: '最近使用',
  matchingProjectsHeading: '匹配的项目',
  noMatchingProjects: '没有匹配的项目。',
  moreCount: '还有 {n} 个',
  openFolderOnHost: '打开 {host} 上的文件夹…',
  agentHeading: '智能体',
  rolesHeading: '角色',
  defaultBadge: '默认',
  signInAction: '登录',
  signInNeeded: '需要登录',
  noModelSourcesBadge: '无模型来源',
  turnedOffSection: '已关闭',
  turnedOffStatus: '已关闭',
  outdatedSection: '可更新',
  notInstalledSection: '未安装',
  notInstalledStatus: '未安装',
  updateAction: '更新',
  updatingAction: '更新中…',
  installAction: '安装',
  installingAction: '安装中…',
  manageAgentsEllipsis: '管理智能体…',
  startingAsRole: '以「{role}」角色开始',
  changeAction: '更换',
  agentNotOnHostSwitched: '{host} 上没有 {prev}，已切换至 {next}',
  agentNotOnHostNone: '{host} 上没有 {prev}',
  agentOutdatedReason: '可更新至 {ver}',
  apiKeyLabel: 'API 密钥',
  noComputerConnectedTitle: '暂无已连接的电脑',
  noComputerConnectedBody: '请让已配对的电脑上线，或添加一台新电脑以开始会话。',
  noAgentsOnHostTitle: '{host} 上暂无可用智能体',
  noAgentsOnHostBody: '请先在此电脑上安装或启用至少一个智能体。',
  searchAgentsPlaceholder: '搜索智能体…',
  mentionAction: '提及 (@)',
  slashCommandsAction: '斜杠命令 (/)',
  noSlashCommands: '暂无可用命令',
  workflowHeading: '工作流',
  chooseWorkflow: '选择工作流',
  modelSettingsTitle: '模型与选项',
  switchAgentEllipsis: '切换智能体…',
  statusWaiting: '等待中',
  statusWorking: '工作中',
  statusError: '出错',
  statusSignIn: '需登录',
  statusStopped: '已停止',
};

export function homeNewSessionStrings(lang: AppLanguage): HomeNewSessionStrings {
  return lang === 'zh-CN' ? ZH_STRINGS : EN_STRINGS;
}
