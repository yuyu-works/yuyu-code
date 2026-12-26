// Bilingual EN / zh-CN strings for Pillar 5: MCP Library, Server Inspector,
// Tool-Diff Review, Import & Add, Keys & OAuth, Terminal & Apps Sync, and Session MCP.

import type { AppLanguage } from './Strings';

export interface McpStrings {
  // Library & Discovery
  yourServers: string;
  foundElsewhere: string;
  terminalAndApps: string;
  addServerTitle: string;
  addServerHint: string;
  addServerPlaceholder: string;
  addAction: string;
  adding: string;
  importTitle: string;
  importAction: string;
  importing: string;
  importSubtitle: string;
  importDifferentKeys: string;
  importAlreadyAdded: string;
  importNameConflict: string;
  importAsAnother: string;
  dismissNotice: string;
  discoveryNoticeTitle: string;
  checkAction: string;
  checking: string;
  connectedTools: string;
  needsSignIn: string;
  projectOnly: string;
  checkError: string;
  reviewTools: string;
  toolsChangedHeld: string;
  manage: string;
  openServerPage: string;
  detectSignIn: string;
  detecting: string;
  detectFailed: string;
  agentSignIn: string;
  signIn: string;
  signOut: string;
  disconnect: string;
  keysTitle: string;
  keysSubtitle: string;
  keysSaved: string;
  save: string;
  saving: string;
  cancel: string;
  close: string;
  retry: string;
  done: string;
  copy: string;
  copied: string;

  // OAuth Connect sheet
  connectTitle: string;
  connectContinueOnHost: string;
  connectBrowserPromptBody: string;
  connectWaitingTitle: string;
  connectWaitingOpenedBody: string;
  connectWaitingManualBody: string;
  connectOpenAgain: string;
  connectCopySignInLink: string;
  connectReopenedToast: string;
  connectFallbackCopiedToast: string;
  connectBrowserBody: string;
  connectDeviceBody: string;
  openSignInPage: string;
  copyCode: string;
  waitingForSignIn: string;
  signInComplete: string;

  // Tool-Diff Review sheet
  toolReviewTitle: string;
  toolReviewSubtitle: string;
  toolReviewPreselectHint: string;
  toolReviewEmpty: string;
  toolAddedBadge: string;
  toolChangedBadge: string;
  toolRemovedBadge: string;
  toolTagReadOnly: string;
  toolTagChanges: string;
  toolTagDeletes: string;
  toolRemovedNote: string;
  sectionDescription: string;
  sectionParameters: string;
  selectAll: string;
  clearSelection: string;
  keepAllHeld: string;
  acceptSelected: string;
  accepting: string;

  // Server Inspector Tabs
  tabOverview: string;
  tabTools: string;
  tabCalls: string;
  tabLogs: string;
  tabSettings: string;

  // Overview tab
  statusSection: string;
  runCheck: string;
  runningInstances: string;
  noRunningInstances: string;
  stopInstance: string;
  projectsScope: string;
  scopeAllProjects: string;
  scopeOnlyProjects: string;
  scopeExceptProjects: string;
  agentsSection: string;
  allAgents: string;
  tokensPerTurn: string;
  aboutSection: string;
  sourceLabel: string;
  versionLabel: string;
  endpointLabel: string;
  commandLabel: string;
  importedFromLabel: string;

  // Tools tab
  searchTools: string;
  filterAll: string;
  filterOn: string;
  filterOff: string;
  filterHeld: string;
  toolsEmpty: string;
  toolHeldHint: string;

  // Calls tab
  searchCalls: string;
  callsAll: string;
  callsFailed: string;
  range1h: string;
  range24h: string;
  range7d: string;
  callsEmpty: string;

  // Logs tab
  logsEmpty: string;
  copyLogs: string;
  runningBadge: string;
  stoppedBadge: string;

  // Settings tab
  enabledToggle: string;
  connectionSection: string;
  addressLabel: string;
  commandLineLabel: string;
  invalidCommandLine: string;
  authAndKeysSection: string;
  configureKeys: string;
  keysConfiguredCount: string;
  runModeSection: string;
  runModeSession: string;
  runModeFolder: string;
  runModeAll: string;
  runModeAgent: string;
  idleMinutesLabel: string;
  startSecondsLabel: string;
  removeServer: string;
  removeServerConfirm: string;
  removeConfirmAction: string;
  serverSaved: string;
  serverRemoved: string;

  // Terminal & Apps Sync
  terminalSyncTitle: string;
  terminalSyncSubtitle: string;
  terminalSummaryCount: string;
  terminalCopyPath: string;
  terminalBackedUpAt: string;
  terminalSharedCount: string;
  terminalOwnCount: string;
  terminalDriftCount: string;
  terminalOnTitle: string;
  terminalOnAction: string;
  terminalOffTitle: string;
  terminalOffAction: string;
  terminalDriftTitle: string;
  terminalDriftKeepFile: string;
  terminalDriftUseKettu: string;
  terminalDriftApply: string;
  terminalDriftIntro: string;
  terminalDriftChanged: string;
  terminalDriftRemoved: string;
  terminalDriftLeaveOut: string;
  terminalDriftHasKey: string;
  terminalDriftFileRuns: string;
  terminalDriftAppGone: string;
  terminalDriftTerminalGone: string;
  terminalDriftUnreadable: string;
  terminalDriftThroughKettu: string;
  terminalDriftBackup: string;
  terminalRestoreTitle: string;
  terminalRestoreAction: string;
  terminalNoBackups: string;
  terminalDiffBefore: string;
  terminalDiffAfter: string;
  terminalImportsHeading: string;
  terminalEntriesHeading: string;
  terminalBackHeading: string;
  terminalRemovedHeading: string;
  terminalResolveAction: string;
  terminalBackupsAction: string;
  terminalManageEmpty: string;
  terminalManageBack: string;

  // McpChange target labels
  targetServer: string;
  targetAgent: string;
  targetProject: string;
  targetTool: string;
  openAction: string;
  endedLine: string;
}

const EN: McpStrings = {
  yourServers: 'Your servers',
  foundElsewhere: 'Found elsewhere',
  terminalAndApps: 'Terminal & apps',
  addServerTitle: 'Add MCP server',
  addServerHint: 'Paste a command, HTTP/SSE URL, or JSON mcpServers config.',
  addServerPlaceholder: 'npx -y @modelcontextprotocol/server-github or https://…',
  addAction: 'Add server',
  adding: 'Adding…',
  importTitle: 'Import MCP servers',
  importAction: 'Import selected',
  importing: 'Importing…',
  importSubtitle: 'Choose discovered servers from your other tools to manage in Yuyu Code.',
  importDifferentKeys: 'Different keys across files',
  importAlreadyAdded: 'Already in Yuyu Code',
  importNameConflict: 'Name in use',
  importAsAnother: 'Import as separate server',
  dismissNotice: 'Dismiss',
  discoveryNoticeTitle: 'MCP servers discovered',
  checkAction: 'Check',
  checking: 'Checking…',
  connectedTools: '{n} tools',
  needsSignIn: 'Needs sign-in',
  projectOnly: 'Project only',
  checkError: 'Check failed',
  reviewTools: 'Review',
  toolsChangedHeld: '{n} tools changed, held back',
  manage: 'Manage',
  openServerPage: 'Open server page',
  detectSignIn: "Check sign-in method",
  detecting: "Checking sign-in method…",
  detectFailed: "Couldn’t check the sign-in method. Check the address and try again.",
  agentSignIn: "You may need to sign in through the agent.",
  signIn: 'Sign in',
  signOut: 'Sign out',
  disconnect: 'Disconnect',
  keysTitle: 'Server keys',
  keysSubtitle: 'Stored securely in this computer\'s keychain. Leave blank to keep existing value.',
  keysSaved: 'Keys saved',
  save: 'Save',
  saving: 'Saving…',
  cancel: 'Cancel',
  close: 'Close',
  retry: 'Retry',
  done: 'Done',
  copy: 'Copy',
  copied: 'Copied',

  connectTitle: 'Sign in to {name}',
  connectContinueOnHost: 'Continue on {host}',
  connectBrowserPromptBody: 'Sign-in opens in the browser on {host}. This screen updates automatically once you finish.',
  connectWaitingTitle: 'Finish on {host}',
  connectWaitingOpenedBody: '{domain} opened on {host}. Complete sign-in there and this screen will update automatically.',
  connectWaitingManualBody: "Couldn't open {domain} automatically on {host}. Copy the sign-in link and open it in a browser on {host}.",
  connectOpenAgain: 'Open {domain} again',
  connectCopySignInLink: 'Copy sign-in link',
  connectReopenedToast: 'Opened {domain} on {host}',
  connectFallbackCopiedToast: "Couldn't open automatically on {host}. Sign-in link copied.",
  connectBrowserBody: 'Finish signing in using your browser, then return here.',
  connectDeviceBody: 'Enter the code below on the verification page to finish signing in.',
  openSignInPage: 'Open sign-in page',
  copyCode: 'Copy code',
  waitingForSignIn: 'Waiting for sign-in…',
  signInComplete: 'Connected',

  toolReviewTitle: 'Review tool changes',
  toolReviewSubtitle: 'Select each changed or added tool you trust before exposing it to agents.',
  toolReviewPreselectHint: 'Safe tools without risk tags are preselected; review tools that change or delete data before accepting.',
  toolReviewEmpty: 'No pending tool changes for this server.',
  toolAddedBadge: 'New',
  toolChangedBadge: 'Changed',
  toolRemovedBadge: 'Removed',
  toolTagReadOnly: 'Read-only',
  toolTagChanges: 'Changes things',
  toolTagDeletes: 'Deletes',
  toolRemovedNote: 'Gone from the server; nothing to accept.',
  sectionDescription: 'DESCRIPTION',
  sectionParameters: 'PARAMETERS',
  selectAll: 'Select all',
  clearSelection: 'Clear',
  keepAllHeld: 'Keep all held',
  acceptSelected: 'Accept {n}',
  accepting: 'Accepting…',

  tabOverview: 'Overview',
  tabTools: 'Tools',
  tabCalls: 'Calls',
  tabLogs: 'Logs',
  tabSettings: 'Settings',

  statusSection: 'Status',
  runCheck: 'Check connection',
  runningInstances: 'Running instances',
  noRunningInstances: 'No running instances right now.',
  stopInstance: 'Stop',
  projectsScope: 'Projects',
  scopeAllProjects: 'All projects',
  scopeOnlyProjects: 'Only selected projects',
  scopeExceptProjects: 'All except selected projects',
  agentsSection: 'Agents',
  allAgents: 'All agents',
  tokensPerTurn: '~{n} tok / turn',
  aboutSection: 'About',
  sourceLabel: 'Source',
  versionLabel: 'Version',
  endpointLabel: 'Endpoint',
  commandLabel: 'Command',
  importedFromLabel: 'Imported from',

  searchTools: 'Filter tools',
  filterAll: 'All',
  filterOn: 'On',
  filterOff: 'Off',
  filterHeld: 'Held',
  toolsEmpty: 'No tools discovered yet. Run a connection check first.',
  toolHeldHint: 'Held pending review',

  searchCalls: 'Filter tool calls',
  callsAll: 'All',
  callsFailed: 'Failed',
  range1h: '1h',
  range24h: '24h',
  range7d: '7d',
  callsEmpty: 'No tool calls recorded in this range.',

  logsEmpty: 'No logs captured yet.',
  copyLogs: 'Copy logs',
  runningBadge: 'Running',
  stoppedBadge: 'Stopped',

  enabledToggle: 'Enabled',
  connectionSection: 'Connection',
  addressLabel: 'Server URL',
  commandLineLabel: 'Command & arguments',
  invalidCommandLine: 'Check for unclosed quotes in the command.',
  authAndKeysSection: 'Authentication & keys',
  configureKeys: 'Configure keys',
  keysConfiguredCount: '{n} keys set',
  runModeSection: 'Process sharing & timeouts',
  runModeSession: 'Per session',
  runModeFolder: 'Per folder',
  runModeAll: 'Shared globally',
  runModeAgent: 'Run by agent',
  idleMinutesLabel: 'Idle stop (min)',
  startSecondsLabel: 'Start timeout (sec)',
  removeServer: 'Remove server',
  removeServerConfirm: 'Remove {name} from Yuyu Code on this computer?',
  removeConfirmAction: 'Remove',
  serverSaved: 'Saved',
  serverRemoved: 'Server removed',

  terminalSyncTitle: 'Terminal & desktop apps',
  terminalSyncSubtitle: 'Share Yuyu Code\'s MCP servers with CLI tools and desktop editors.',
  terminalSummaryCount: "{active} of {total} use Yuyu Code's servers",
  terminalCopyPath: 'Copy path',
  terminalBackedUpAt: 'Last backup {time}',
  terminalSharedCount: '{n} shared',
  terminalOwnCount: '{n} own',
  terminalDriftCount: '{n} changed outside Yuyu Code',
  terminalOnTitle: 'Turn on sync for {name}',
  terminalOnAction: 'Apply changes',
  terminalOffTitle: 'Turn off sync for {name}',
  terminalOffAction: 'Turn off & restore',
  terminalDriftTitle: 'Resolve config drift · {name}',
  terminalDriftKeepFile: 'Keep the file’s version',
  terminalDriftUseKettu: 'Put Yuyu Code’s back',
  terminalDriftApply: 'Apply choices',
  terminalDriftIntro: 'In {file}, entries Yuyu Code wrote were changed outside Yuyu Code. Yuyu Code won’t change them back on its own.',
  terminalDriftChanged: 'Changed',
  terminalDriftRemoved: 'Removed',
  terminalDriftLeaveOut: 'Leave it out',
  terminalDriftHasKey: 'has a key',
  terminalDriftFileRuns: '{name} runs it itself, and Yuyu Code lists it under Found elsewhere',
  terminalDriftAppGone: '{name} goes without this server',
  terminalDriftTerminalGone: '{name} goes without this server in a terminal',
  terminalDriftUnreadable: 'What the file has now can’t be read. Look at it on the computer before you choose.',
  terminalDriftThroughKettu: '{name} gets it through Yuyu Code again',
  terminalDriftBackup: 'Yuyu Code backs up the file again before it writes.',
  terminalRestoreTitle: 'Backups · {name}',
  terminalRestoreAction: 'Restore',
  terminalNoBackups: 'No backups recorded yet.',
  terminalDiffBefore: 'Before',
  terminalDiffAfter: 'After',
  terminalImportsHeading: 'Will import into Yuyu Code',
  terminalEntriesHeading: 'Entries written to config',
  terminalBackHeading: 'Will restore original entries',
  terminalRemovedHeading: 'Will remove Yuyu Code entries',
  terminalResolveAction: 'Resolve',
  terminalBackupsAction: 'Backups',
  terminalManageEmpty: 'No terminal apps detected on this computer.',
  terminalManageBack: 'Back',

  targetServer: 'server',
  targetAgent: 'for {name}',
  targetProject: 'in {name}',
  targetTool: 'tool {name}',
  openAction: 'Open',
  endedLine: 'Session ended before MCP change was answered',
};

const ZH: McpStrings = {
  yourServers: '你的服务器',
  foundElsewhere: '在其他工具中发现',
  terminalAndApps: '终端与应用同步',
  addServerTitle: '添加 MCP 服务器',
  addServerHint: '粘贴命令、HTTP/SSE 地址或 JSON mcpServers 配置。',
  addServerPlaceholder: 'npx -y @modelcontextprotocol/server-github 或 https://…',
  addAction: '添加服务器',
  adding: '添加中…',
  importTitle: '导入 MCP 服务器',
  importAction: '导入所选',
  importing: '导入中…',
  importSubtitle: '选择其他工具中发现的服务器，统一交由鱼鱼 Code 管理。',
  importDifferentKeys: '不同文件中的配置键存在差异',
  importAlreadyAdded: '已在鱼鱼 Code 中',
  importNameConflict: '名称冲突',
  importAsAnother: '作为独立服务器导入',
  dismissNotice: '忽略',
  discoveryNoticeTitle: '发现其他 MCP 服务器',
  checkAction: '检查',
  checking: '检查中…',
  connectedTools: '{n} 个工具',
  needsSignIn: '需要登录',
  projectOnly: '仅项目可用',
  checkError: '检查失败',
  reviewTools: '审查',
  toolsChangedHeld: '{n} 个工具已变更，已暂缓',
  manage: '管理',
  openServerPage: '打开服务器详情',
  detectSignIn: "检查登录方式",
  detecting: "正在检查登录方式…",
  detectFailed: "无法检查登录方式，请检查地址后重试。",
  agentSignIn: "这台服务器可能需要通过智能体登录。",
  signIn: '登录',
  signOut: '退出登录',
  disconnect: '断开连接',
  keysTitle: '服务器密钥',
  keysSubtitle: '安全保存在此电脑钥匙串中。留空则保持现有值不变。',
  keysSaved: '密钥已保存',
  save: '保存',
  saving: '保存中…',
  cancel: '取消',
  close: '关闭',
  retry: '重试',
  done: '完成',
  copy: '复制',
  copied: '已复制',

  connectTitle: '登录 {name}',
  connectContinueOnHost: '在 {host} 上继续',
  connectBrowserPromptBody: '将在 {host} 的浏览器中打开登录页；完成登录后此处会自动连接。',
  connectWaitingTitle: '请在 {host} 上完成登录',
  connectWaitingOpenedBody: '已在 {host} 上打开 {domain}。完成登录后此页面会自动更新。',
  connectWaitingManualBody: '无法在 {host} 上自动打开 {domain}。请复制登录链接，在 {host} 的浏览器中打开完成登录。',
  connectOpenAgain: '重新打开 {domain}',
  connectCopySignInLink: '复制登录链接',
  connectReopenedToast: '已在 {host} 上重新打开 {domain}',
  connectFallbackCopiedToast: '无法在 {host} 上自动打开浏览器，已复制登录链接。',
  connectBrowserBody: '请在浏览器中完成登录，然后返回此页面。',
  connectDeviceBody: '请在验证页面输入下方验证码以完成登录。',
  openSignInPage: '打开登录页面',
  copyCode: '复制验证码',
  waitingForSignIn: '等待登录完成…',
  signInComplete: '已连接',

  toolReviewTitle: '审查工具变更',
  toolReviewSubtitle: '请先勾选并确认你信任的新增或变更工具，再向智能体开放。',
  toolReviewPreselectHint: '已预先勾选无风险标签的工具；涉及修改或删除数据的工具请核对后手动勾选。',
  toolReviewEmpty: '该服务器暂无待审查的工具变更。',
  toolAddedBadge: '新增',
  toolChangedBadge: '变更',
  toolRemovedBadge: '已移除',
  toolTagReadOnly: '只读',
  toolTagChanges: '修改数据',
  toolTagDeletes: '删除数据',
  toolRemovedNote: '该工具已从服务器移除，无需接受。',
  sectionDescription: '描述',
  sectionParameters: '参数',
  selectAll: '全选',
  clearSelection: '清空',
  keepAllHeld: '全部保持暂缓',
  acceptSelected: '接受 {n} 项',
  accepting: '提交中…',

  tabOverview: '概览',
  tabTools: '工具',
  tabCalls: '调用',
  tabLogs: '日志',
  tabSettings: '设置',

  statusSection: '状态',
  runCheck: '检查连接',
  runningInstances: '运行中的实例',
  noRunningInstances: '当前没有运行中的实例。',
  stopInstance: '停止',
  projectsScope: '适用项目',
  scopeAllProjects: '全部项目',
  scopeOnlyProjects: '仅所选项目',
  scopeExceptProjects: '除所选项目外全部',
  agentsSection: '智能体',
  allAgents: '全部智能体',
  tokensPerTurn: '每轮约 {n} tok',
  aboutSection: '关于',
  sourceLabel: '来源',
  versionLabel: '版本',
  endpointLabel: '地址',
  commandLabel: '命令',
  importedFromLabel: '导入自',

  searchTools: '筛选工具',
  filterAll: '全部',
  filterOn: '已开启',
  filterOff: '已关闭',
  filterHeld: '暂缓',
  toolsEmpty: '尚未发现工具，请先运行连接检查。',
  toolHeldHint: '等待审查放行',

  searchCalls: '筛选工具调用',
  callsAll: '全部',
  callsFailed: '失败',
  range1h: '1 小时',
  range24h: '24 小时',
  range7d: '7 天',
  callsEmpty: '所选时间范围内暂无调用记录。',

  logsEmpty: '暂无日志输出。',
  copyLogs: '复制日志',
  runningBadge: '运行中',
  stoppedBadge: '已停止',

  enabledToggle: '启用',
  connectionSection: '连接方式',
  addressLabel: '服务器地址',
  commandLineLabel: '命令与参数',
  invalidCommandLine: '命令中存在未闭合的引号。',
  authAndKeysSection: '认证与密钥',
  configureKeys: '配置密钥',
  keysConfiguredCount: '已配置 {n} 项密钥',
  runModeSection: '进程共享与超时',
  runModeSession: '按会话隔离',
  runModeFolder: '按目录共享',
  runModeAll: '全局共享',
  runModeAgent: '由智能体运行',
  idleMinutesLabel: '空闲停止（分钟）',
  startSecondsLabel: '启动超时（秒）',
  removeServer: '移除服务器',
  removeServerConfirm: '确定要从此电脑的鱼鱼 Code 中移除 {name} 吗？',
  removeConfirmAction: '移除',
  serverSaved: '已保存',
  serverRemoved: '已移除服务器',

  terminalSyncTitle: '终端与桌面应用',
  terminalSyncSubtitle: '将鱼鱼 Code 中的 MCP 服务器共享给命令行工具与桌面编辑器。',
  terminalSummaryCount: '{active} / {total} 个正在使用鱼鱼 Code 服务器',
  terminalCopyPath: '复制路径',
  terminalBackedUpAt: '上次备份 {time}',
  terminalSharedCount: '已共享 {n} 项',
  terminalOwnCount: '自带 {n} 项',
  terminalDriftCount: '{n} 项在外部被修改',
  terminalOnTitle: '开启 {name} 同步',
  terminalOnAction: '应用变更',
  terminalOffTitle: '关闭 {name} 同步',
  terminalOffAction: '关闭并还原',
  terminalDriftTitle: '解决配置漂移 · {name}',
  terminalDriftKeepFile: '保留文件里的版本',
  terminalDriftUseKettu: '改回鱼鱼 Code 的',
  terminalDriftApply: '应用选择',
  terminalDriftIntro: '{file} 里有鱼鱼 Code 写的条目在鱼鱼 Code 之外被改过。鱼鱼 Code 不会自己改回去。',
  terminalDriftChanged: '已改动',
  terminalDriftRemoved: '已移除',
  terminalDriftLeaveOut: '不要了',
  terminalDriftHasKey: '带密钥',
  terminalDriftFileRuns: '{name} 自己运行它，鱼鱼 Code 把它列在“在其他工具中发现”里',
  terminalDriftAppGone: '{name} 不再有这个服务器',
  terminalDriftTerminalGone: '终端里的 {name} 不再有这个服务器',
  terminalDriftUnreadable: '读不出文件里现在的内容。先在电脑上看一下再选。',
  terminalDriftThroughKettu: '{name} 重新经过鱼鱼 Code 用它',
  terminalDriftBackup: '鱼鱼 Code 写入之前会再备份一次。',
  terminalRestoreTitle: '配置备份 · {name}',
  terminalRestoreAction: '恢复',
  terminalNoBackups: '暂无备份记录。',
  terminalDiffBefore: '变更前',
  terminalDiffAfter: '变更后',
  terminalImportsHeading: '将导入到鱼鱼 Code',
  terminalEntriesHeading: '将写入配置文件',
  terminalBackHeading: '将恢复原配置项',
  terminalRemovedHeading: '将移除鱼鱼 Code 配置项',
  terminalResolveAction: '处理',
  terminalBackupsAction: '备份',
  terminalManageEmpty: '此电脑上暂未检测到可同步的终端或应用。',
  terminalManageBack: '返回',

  targetServer: '服务器',
  targetAgent: '对 {name}',
  targetProject: '在 {name}',
  targetTool: '工具 {name}',
  openAction: '打开',
  endedLine: '会话结束前未回应 MCP 变更请求',
};

export function mcpStrings(lang: AppLanguage): McpStrings {
  return lang === 'zh-CN' ? ZH : EN;
}
