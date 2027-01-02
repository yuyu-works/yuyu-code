// Yuyu Code's own UI copy on HarmonyOS for strings added outside upstream's
// entry/src/main/ets/theme/*Strings.ets tables. Because sync-upstream.mjs replaces
// upstream tables verbatim on every sync, Yuyu-only keys live here instead.

import type { GitFileDiffView } from '../../../../../yuyu_kit/src/main/ets/model/UnifiedPatch';

export interface YuyuUiCopy {
  // Artifacts
  versionNumber: string;
  imageFallback: string;
  canvasFrameRetry: string;
  // Bots
  botPermissionSync: string;
  botPermissionRetry: string;
  scopePlaceholder: string;
  discardChangeTitle: string;
  discardChangeBody: string;
  keepsHistoricalSessions: string;
  deletesHistoricalSessions: string;
  // Git & session PR / token telemetry
  prApproved: string;
  prReviewRequired: string;
  prChangesRequested: string;
  githubIssue: string;
  githubLoading: string;
  githubOffline: string;
  githubUnsupported: string;
  githubFailed: string;
  githubRetry: string;
  githubClosedBy: string;
  githubNotPlanned: string;
  gitLoadFailed: string;
  gitEmptyCommit: string;
  gitRefresh: string;
  gitRefreshRequired: string;
  gitCommitted: string;
  gitPushed: string;
  gitIncomingOne: string;
  gitIncoming: string;
  gitMoreLocalOne: string;
  gitMoreLocal: string;
  gitMorePushedOne: string;
  gitMorePushed: string;
  gitOnlyLocal: string;
  gitBehind: string;
  gitNotPublished: string;
  gitFromBranch: string;
  prConflict: string;
  prWaiting: string;
  prChecksFailing: string;
  prBlocked: string;
  prChecksCompact: string;
  prChecksSummary: string;
  tokensLabel: string;
  tokensInputShort: string;
  tokensOutputShort: string;
  // Host admin & settings
  generalIdleReleaseSummary: string;
  testFailed: string;
  saveFailed: string;
  removeFailed: string;
  connectionFailed: string;
  updateFailed: string;
  reportBuildFailed: string;
  reportSendFailed: string;
  screenshotUnavailable: string;
  screenshotSaved: string;
  screenshotDeclined: string;
  screenshotFailed: string;
  deleteFailed: string;
  moveFailed: string;
  saveKeyFailed: string;
  addAgentFailed: string;
  importFailed: string;
  // Marketplace attention, add sheets, plugins & themes
  attentionSignInExpired: string;
  attentionConnectionError: string;
  attentionToolsChangedOne: string;
  attentionToolsChangedMany: string;
  attentionFoundElsewhere: string;
  attentionScriptDisabled: string;
  attentionNeedsSetup: string;
  attentionUpdateNeedsApproval: string;
  attentionNeedsApproval: string;
  mcpKeysHeld: string;
  mcpKeysHeldNote: string;
  mcpKeysHeldWhere: string;
  mcpKeyHeld: string;
  addGitHubUrlLabel: string;
  pluginCommandsCount: string;
  pluginRolesCount: string;
  pluginCommandsPrefix: string;
  pluginRolesPrefix: string;
  pluginSkillsPrefix: string;
  pluginWorkflowsPrefix: string;
  pluginMcpServersPrefix: string;
  builtInMcpServerTitle: string;
  themePluginFallback: string;
  themeImportFailed: string;
  themeImportZipTooLarge: string;
  themeImportJsonTooLarge: string;
  // Overview, projects, providers/sync, requests & plugins
  requestFailed: string;
  accessNotListed: string;
  showAllCount: string;
  planFallback: string;
  providerContextShort: string;
  providerModelsMissing: string;
  syncAnotherDevice: string;
  agentFallback: string;
  genUiFallbackTitle: string;
  pluginSubmit: string;
  thirdPartyNotices: string;
  noticeLoadFailed: string;
  searchPresets: string;
  providerGetKey: string;
  memoryProviderReady: string;
  // Large-file & unified diff notices
  diffBinaryNotice: string;
  diffSameNotice: string;
  diffPartialPatchNotice: string;
  diffTooLargeLegacyNotice: string;
  diffTooLargeFileNotice: string;
  diffTooLargeDiffNotice: string;
  diffTooLargeLongLinesNotice: string;
  diffShowMoreOneLine: string;
  diffShowMoreLines: string;
  diffRevealOne: string;
  diffReveal: string;
  diffRevealBatch: string;
  // Screen-reader labels for icon-only controls
  previousItem: string;
  browserForward: string;
  playAudio: string;
}

const EN: YuyuUiCopy = {
  versionNumber: 'Version {n}',
  imageFallback: 'Image',
  canvasFrameRetry: 'Couldn’t load. Tap to retry.',
  botPermissionSync: 'Syncing',
  botPermissionRetry: 'Couldn’t sync group permissions. Tap to retry.',
  scopePlaceholder: 'e.g. yuyu-works/yuyu-code',
  discardChangeTitle: 'Discard this change?',
  discardChangeBody: 'This deletes its worktree and local branch on the computer, with anything not committed or pushed. This can’t be undone.',
  keepsHistoricalSessions: 'Keeps {n} historical sessions',
  deletesHistoricalSessions: 'Deletes {n} historical sessions',
  gitLoadFailed: 'Could not load changes.',
  gitEmptyCommit: 'This commit changes no files.',
  gitRefresh: 'Refresh',
  gitRefreshRequired: 'Refresh the changes before continuing.',
  gitCommitted: 'Changes committed.',
  gitPushed: 'Branch pushed.',
  gitIncomingOne: '1 new commit on {remote}',
  gitIncoming: '{n} new commits on {remote}',
  gitMoreLocalOne: '1 more local commit',
  gitMoreLocal: '{n} more local commits',
  gitMorePushedOne: '1 more pushed commit',
  gitMorePushed: '{n} more pushed commits',
  gitOnlyLocal: '{n} only on this computer',
  gitBehind: '{n} behind',
  gitNotPublished: 'Not on {remote} yet',
  gitFromBranch: 'from {branch}',
  prConflict: 'Has conflicts with {base}',
  prWaiting: 'Waiting for a review',
  prChecksFailing: 'Checks are failing',
  prBlocked: 'Blocked by branch rules',
  prChecksCompact: '{passed} passed / {failed} failed',
  prApproved: 'Approved',
  prReviewRequired: 'Review required',
  prChangesRequested: 'Changes requested',
  githubIssue: 'Issue',
  githubLoading: 'Loading details…',
  githubOffline: 'Computer offline.',
  githubUnsupported: 'This computer does not support GitHub details.',
  githubFailed: 'Could not load details.',
  githubRetry: 'Retry',
  githubClosedBy: 'Closed by',
  githubNotPlanned: 'Not planned',
  prChecksSummary: 'Checks: {passed} passed · {failed} failed · {pending} pending',
  tokensLabel: 'Tokens',
  tokensInputShort: 'in {count}',
  tokensOutputShort: 'out {count}',
  generalIdleReleaseSummary: '{live} live · {released} released · {minutes}m',
  testFailed: 'Test failed',
  saveFailed: 'Save failed',
  removeFailed: 'Failed to remove',
  connectionFailed: 'Connection failed',
  updateFailed: 'Update failed',
  reportBuildFailed: 'Failed to prepare report',
  reportSendFailed: 'Failed to send report',
  screenshotUnavailable: 'Could not capture the device screen',
  screenshotSaved: 'Screenshot saved to Photos',
  screenshotDeclined: 'Screenshot not saved',
  screenshotFailed: 'Could not save screenshot',
  deleteFailed: 'Delete failed',
  moveFailed: 'Move failed',
  saveKeyFailed: 'Failed to save key',
  addAgentFailed: 'Failed to add agent',
  importFailed: 'Import failed',
  attentionSignInExpired: 'Sign-in expired',
  attentionConnectionError: 'Connection error',
  attentionToolsChangedOne: '1 tool changed',
  attentionToolsChangedMany: '{n} tools changed',
  attentionFoundElsewhere: 'Found elsewhere',
  attentionScriptDisabled: 'Script disabled',
  attentionNeedsSetup: 'Needs setup',
  attentionUpdateNeedsApproval: 'Update needs approval',
  attentionNeedsApproval: 'Needs approval',
  mcpKeysHeld: 'Keys not confirmed',
  mcpKeysHeldNote: 'Agents can use it once you confirm its saved keys on {computer}.',
  mcpKeysHeldWhere: 'Confirm them on {computer}',
  mcpKeyHeld: 'Not confirmed',
  addGitHubUrlLabel: 'GitHub URL',
  pluginCommandsCount: 'Commands ({n})',
  pluginRolesCount: 'Roles ({n})',
  pluginCommandsPrefix: 'Commands: ',
  pluginRolesPrefix: 'Roles: ',
  pluginSkillsPrefix: 'Skills: ',
  pluginWorkflowsPrefix: 'Workflows: ',
  pluginMcpServersPrefix: 'MCP servers: ',
  builtInMcpServerTitle: 'Yuyu Code MCP',
  themePluginFallback: 'Plugin',
  themeImportFailed: 'Could not import theme.',
  themeImportZipTooLarge: 'Theme package exceeds the 20 MB limit.',
  themeImportJsonTooLarge: 'Theme JSON file exceeds the 128 KB limit.',
  requestFailed: 'Request failed',
  accessNotListed: 'The access it asks for isn’t listed here. Find out what it needs before you allow it.',
  showAllCount: 'Show all {n}',
  planFallback: 'Plan',
  providerContextShort: 'Ctx',
  providerModelsMissing: 'No longer listed at the address. Pick the ones to remove.',
  syncAnotherDevice: 'Another device',
  agentFallback: 'Agent',
  genUiFallbackTitle: 'Interactive card',
  pluginSubmit: 'Submit',
  thirdPartyNotices: 'Third-party notices',
  noticeLoadFailed: 'Couldn’t load {name}',
  searchPresets: 'Search presets',
  providerGetKey: 'Get an API key from {console}',
  memoryProviderReady: 'Available',
  diffBinaryNotice: 'A binary file’s change is not shown.',
  diffSameNotice: 'Both sides of this file are the same now.',
  diffPartialPatchNotice: 'File exceeds 1 MB — showing changed hunks only.',
  diffTooLargeLegacyNotice: 'Diff is too large to display.',
  diffTooLargeFileNotice: 'One side of this change is over 1 MB and no patch preview is available.',
  diffTooLargeDiffNotice: 'The diff exceeds the 256 KB preview limit.',
  diffTooLargeLongLinesNotice: 'This change includes lines over 4,000 characters, such as a minified file.',
  diffShowMoreOneLine: 'Show more (1 line left)',
  diffShowMoreLines: 'Show more ({n} lines left)',
  diffRevealOne: 'Show 1 unchanged line',
  diffReveal: 'Show {n} unchanged lines',
  diffRevealBatch: 'Show {n} unchanged lines ({left} left)',
  previousItem: 'Previous',
  browserForward: 'Forward',
  playAudio: 'Play',
};

const ZH: YuyuUiCopy = {
  versionNumber: '第 {n} 版',
  imageFallback: '图片',
  canvasFrameRetry: '没取到，点一下重试',
  botPermissionSync: '同步中',
  botPermissionRetry: '没能同步群聊权限，点这里重试。',
  scopePlaceholder: '例如：yuyu-works/yuyu-code',
  discardChangeTitle: '丢弃这次改动？',
  discardChangeBody: '电脑上的工作树和本地分支会被删掉，没提交、没推送的改动也一起删掉。无法恢复。',
  keepsHistoricalSessions: '保留 {n} 个历史会话',
  deletesHistoricalSessions: '删除 {n} 个历史会话',
  gitLoadFailed: '未能载入改动。',
  gitEmptyCommit: '这次提交没有改动文件。',
  gitRefresh: '刷新',
  gitRefreshRequired: '请刷新改动后再继续。',
  gitCommitted: '已提交更改。',
  gitPushed: '已推送分支。',
  gitIncomingOne: '{remote} 上有 1 个新提交',
  gitIncoming: '{remote} 上有 {n} 个新提交',
  gitMoreLocalOne: '还有 1 个本地提交',
  gitMoreLocal: '还有 {n} 个本地提交',
  gitMorePushedOne: '还有 1 个已推送的提交',
  gitMorePushed: '还有 {n} 个已推送的提交',
  gitOnlyLocal: '{n} 个只在这台电脑上',
  gitBehind: '落后 {n} 个提交',
  gitNotPublished: '{remote} 上还没有',
  gitFromBranch: '来自 {branch}',
  prConflict: '与 {base} 有冲突',
  prWaiting: '等待审核',
  prChecksFailing: '检查未通过',
  prBlocked: '分支规则阻止合并',
  prChecksCompact: '{passed} 项通过 / {failed} 项失败',
  prApproved: '已批准',
  prReviewRequired: '等待审核',
  prChangesRequested: '需要修改',
  githubIssue: '议题',
  githubLoading: '正在读取详情…',
  githubOffline: '电脑已离线。',
  githubUnsupported: '这台电脑不支持查看 GitHub 详情。',
  githubFailed: '读取详情失败。',
  githubRetry: '重试',
  githubClosedBy: '关闭此议题的 PR',
  githubNotPlanned: '不计划处理',
  prChecksSummary: '检查：{passed} 项通过 · {failed} 项失败 · {pending} 项进行中',
  tokensLabel: 'Token 数',
  tokensInputShort: '输入 {count}',
  tokensOutputShort: '输出 {count}',
  generalIdleReleaseSummary: '{live} 个活跃 · {released} 个已释放 · {minutes} 分钟',
  testFailed: '测试失败',
  saveFailed: '保存失败',
  removeFailed: '移除失败',
  connectionFailed: '连接失败',
  updateFailed: '更新失败',
  reportBuildFailed: '准备问题报告失败',
  reportSendFailed: '发送问题报告失败',
  screenshotUnavailable: '未能截取设备画面',
  screenshotSaved: '已保存设备截屏',
  screenshotDeclined: '未保存设备截屏',
  screenshotFailed: '设备截屏保存失败',
  deleteFailed: '删除失败',
  moveFailed: '移动失败',
  saveKeyFailed: '保存密钥失败',
  addAgentFailed: '添加智能体失败',
  importFailed: '导入失败',
  attentionSignInExpired: '登录已过期',
  attentionConnectionError: '连接异常',
  attentionToolsChangedOne: '1 个工具已变更',
  attentionToolsChangedMany: '{n} 个工具已变更',
  attentionFoundElsewhere: '在其他工具中发现',
  attentionScriptDisabled: '脚本已停用',
  attentionNeedsSetup: '需要配置',
  attentionUpdateNeedsApproval: '更新等待批准',
  attentionNeedsApproval: '等待批准',
  mcpKeysHeld: '密钥待确认',
  mcpKeysHeldNote: '在 {computer} 上确认已存的密钥后，智能体才能使用它。',
  mcpKeysHeldWhere: '请在 {computer} 上确认',
  mcpKeyHeld: '待确认',
  addGitHubUrlLabel: 'GitHub 链接',
  pluginCommandsCount: '命令（{n}）',
  pluginRolesCount: '角色（{n}）',
  pluginCommandsPrefix: '命令：',
  pluginRolesPrefix: '角色：',
  pluginSkillsPrefix: '技能：',
  pluginWorkflowsPrefix: '工作流：',
  pluginMcpServersPrefix: 'MCP 服务器：',
  builtInMcpServerTitle: '鱼鱼 Code MCP',
  themePluginFallback: '插件',
  themeImportFailed: '无法导入主题。',
  themeImportZipTooLarge: '主题包体积超过 20 MB 上限。',
  themeImportJsonTooLarge: '主题 JSON 文件超过 128 KB 上限。',
  requestFailed: '请求失败',
  accessNotListed: '这里没列出它要哪些权限，弄清楚再允许。',
  showAllCount: '显示全部 {n} 条',
  planFallback: '套餐',
  providerContextShort: '上下文',
  providerModelsMissing: '服务商已不再列出这些模型，勾选要移除的。',
  syncAnotherDevice: '另一台设备',
  agentFallback: '智能体',
  genUiFallbackTitle: '交互卡片',
  pluginSubmit: '提交',
  thirdPartyNotices: '第三方许可声明',
  noticeLoadFailed: '无法加载 {name}',
  searchPresets: '搜索预设',
  providerGetKey: '去{console}获取 API 密钥',
  memoryProviderReady: '可用',
  diffBinaryNotice: '不显示二进制文件的更改。',
  diffSameNotice: '此文件两侧的内容现在相同。',
  diffPartialPatchNotice: '文件超过 1 MB，仅展示变更片段。',
  diffTooLargeLegacyNotice: '差异过大，无法完整显示。',
  diffTooLargeFileNotice: '此更改有一侧超过 1 MB，且无法生成局部差异预览。',
  diffTooLargeDiffNotice: '本次改动超过 256 KB 预览上限。',
  diffTooLargeLongLinesNotice: '此更改包含超过 4,000 字符的超长单行（如压缩文件）。',
  diffShowMoreOneLine: '显示更多（剩余 1 行）',
  diffShowMoreLines: '显示更多（剩余 {n} 行）',
  diffRevealOne: '显示 1 行未更改的内容',
  diffReveal: '显示 {n} 行未更改的内容',
  diffRevealBatch: '显示 {n} 行未更改的内容（剩余 {left} 行）',
  previousItem: '上一个',
  browserForward: '前进',
  playAudio: '播放',
};

/** Returns Yuyu Code's own HarmonyOS UI copy for the given language code. */
export function yuyuUiCopy(language: string): YuyuUiCopy {
  return language.toLowerCase().startsWith('zh') ? ZH : EN;
}

/** Returns the localized message for non-renderable `git.fileDiff` states. */
export function gitFileDiffNoticeText(view: GitFileDiffView, language: string): string {
  const copy = yuyuUiCopy(language);
  if (view.kind === 'binary') return copy.diffBinaryNotice;
  if (view.kind === 'same') return copy.diffSameNotice;
  if (view.kind === 'too-large') {
    if (view.legacy) return copy.diffTooLargeLegacyNotice;
    if (view.reason === 'diff-too-large') return copy.diffTooLargeDiffNotice;
    if (view.reason === 'long-lines') return copy.diffTooLargeLongLinesNotice;
    return copy.diffTooLargeFileNotice;
  }
  return '';
}

/** Formats a file count with singular/plural English and unchanged Chinese. */
export function formatFileCount(count: number, language: string): string {
  if (language.toLowerCase().startsWith('zh')) {
    return `${count} 个文件`;
  }
  return count === 1 ? '1 file' : `${count} files`;
}
