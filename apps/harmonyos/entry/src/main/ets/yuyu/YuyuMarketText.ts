// Yuyu Code's own words for the Marketplace. Upstream's theme/*Strings.ets files are replaced verbatim
// on sync, so Yuyu-only keys live here.

export function customizeMcpImport(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '自定义服务器名称和密钥来源' : 'Customize server names and key sources';
}

export function chooseMcpKeySource(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '密钥不同，请选择来源。' : 'Keys differ. Choose a source.';
}

/** Marks a long description shown in English for want of a translation. */
export function yuyuEnglishOriginal(language: string): string {
  return language.toLowerCase().startsWith('zh') ? 'EN 原文' : 'EN';
}

export function yuyuPluginNotInstalled(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '这台电脑上没有安装这个插件。' : 'This plugin isn’t installed on this computer.';
}

export function yuyuPluginUpdateChanged(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '更新已变更，请重新查看' : 'The update changed. Review it again.';
}

export function yuyuPluginUpdateOnComputer(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '请到电脑上更新' : 'Update on your computer';
}

// Plugin permission risk, auto-allowed actions, and bundled native program copy (ohos-gates).
export function yuyuPluginHighRisk(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '高风险' : 'High risk';
}

export function yuyuPluginAllowsHeading(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '装完后不再询问' : 'Allowed without asking';
}

export function yuyuPluginAllowsUnknown(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '未能解析的免询问项' : 'Unlisted auto-allowed action';
}

export function yuyuPluginAllowsFrom(items: string, language: string): string {
  return language.toLowerCase().startsWith('zh') ? `来自：${items}` : `From: ${items}`;
}

export function yuyuPluginNativeHeading(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '自带本机程序' : 'Bundled native program';
}

export function yuyuPluginNativeNote(language: string): string {
  return language.toLowerCase().startsWith('zh')
    ? '包含会在电脑上直接运行的本机程序，不受脚本权限限制。'
    : 'Includes a native program that runs directly on your computer outside script permissions.';
}

export interface MarketControls {
  youCannotPublish: string;
  youReadFailed: string;
  agentSignIn: string;
  detectSignIn: string;
  detecting: string;
  detectFailed: string;
  installedComputers: string;
  installMore: string;
  removeFrom: string;
  confirmRemoval: string;
  removePluginContents: string;
  removeFailed: string;
  removeUnconfirmed: string;
  removeChanged: string;
  installComputers: string;
  installSeveral: string;
  retryComputer: string;
  checkComputer: string;
  installItemFailed: string;
  installStopped: string;
  installReadFailed: string;
  installUnavailable: string;
  signInEach: string;
  keysOnComputers: string;
  replaceThemeOn: string;
  installDifferent: string;
  installReplacement: string;
  installOffline: string;
  installDenied: string;
  installFailed: string;
  installRetry: string;
  installUnconfirmed: string;
  notCheckedYet: string;
  installCheck: string;
  selectComputer: string;
  replaceServer: string;
  replacePlugin: string;
  replace: string;
  callsReadFailed: string;
  turnServerOn: string;
  turnServerOff: string;
  mcpStarted: string;
  mcpLastCall: string;
  mcpStops: string;
  instancesUnread: string;
  scopeOnComputer: string;
  mcpStartPhase: string;
  mcpInitializePhase: string;
  mcpToolsPhase: string;
  mcpSeconds: string;
  mcpToolCount: string;
  mcpSession: string;
  mcpOpenSession: string;
  scopeUnread: string;
  scopeEmpty: string;
  noHostProjects: string;
  mcpNamesOnly: string;
  mcpGateway: string;
  range30d: string;
  noComparableVersion: string;
  serverChanged: string;
  keyDestinationChanged: string;
  keyDestinationChecked: string;
  checkKeyDestination: string;
  restoreFailed: string;
  restoreLater: string;
  restoreChanged: string;
  restoreUnverified: string;
  replaceOnComputer: string;
  restoreCheckKeys: string;
  finishingInstall: string;
  closeSheet: string;
  serverRuns: string;
  serverConnects: string;
  incompleteServers: string;
}

const CONTROLS_EN: MarketControls = {
  youCannotPublish: "You don’t have permission to publish on this computer.",
  youReadFailed: "Couldn’t read publishing information. Check the connection or update the computer app.",
  agentSignIn: "You may need to sign in through the agent.",
  detectSignIn: "Check sign-in method",
  detecting: "Checking sign-in method…",
  detectFailed: "Couldn’t check the sign-in method. Check the address and try again.",
  installedComputers: "Installed on",
  installMore: "Install on more",
  removeFrom: "Remove from {host}…",
  confirmRemoval: "Remove {name} from {host}?",
  removePluginContents: "This also removes the plugin’s skills, MCP servers, commands, roles and workflows.",
  removeFailed: "Couldn’t remove {name} from {host}.",
  removeUnconfirmed: "Removal not confirmed",
  removeChanged: "The installation on {host} changed. Check it before removing it.",
  installComputers: "Install on",
  installSeveral: "Install on {count} computers",
  retryComputer: "Retry on {host}",
  checkComputer: "Check {host}",
  installItemFailed: "Couldn’t install this item",
  installStopped: "Not started",
  installReadFailed: "Couldn’t check what’s installed",
  installUnavailable: "Computer unavailable. Reopen the list to check again.",
  signInEach: "Sign in once for each computer, one after the other.",
  keysOnComputers: "Keys are saved on each computer you choose.",
  replaceThemeOn: "Replace the theme “{name}” on {host}?",
  installDifferent: "The version, permissions or package contents changed. Review it on this computer.",
  installReplacement: "Would replace an installation. Review it on this computer.",
  installOffline: "Computer disconnected",
  installDenied: "No permission to install",
  installFailed: "Couldn’t install the plugin",
  installRetry: "Check again and retry",
  installUnconfirmed: "Installation not confirmed",
  notCheckedYet: "Not checked yet",
  installCheck: "Check installation status",
  selectComputer: "Select a computer",
  replaceServer: "Replace the existing MCP server “{name}” on {host} with “{new}”?",
  replace: "Replace",
  replacePlugin: "Replaces the installed plugin",
  callsReadFailed: "Could not load tool calls.",
  turnServerOn: "Turn on",
  turnServerOff: "Turn off",
  mcpStarted: "Started",
  mcpLastCall: "Last call",
  mcpStops: "Stops if idle",
  instancesUnread: "Could not read running instances.",
  scopeOnComputer: "Change project access on your computer.",
  mcpStartPhase: "Start or connect",
  mcpInitializePhase: "Initialize",
  mcpToolsPhase: "List tools",
  mcpSeconds: "{n} s",
  mcpToolCount: "{n} tools",
  mcpSession: "A session",
  mcpOpenSession: "Open in session",
  scopeUnread: "Couldn’t read project scope",
  scopeEmpty: "No projects selected",
  noHostProjects: "No projects on this computer yet.",
  mcpNamesOnly: "Names only",
  mcpGateway: "Gateway",
  range30d: "30d",
  noComparableVersion: "No comparable version is available for this server.",
  serverChanged: "Couldn’t verify the MCP configuration. Check the computer and try again.",
  keyDestinationChanged: "The key destination changed. Check it before saving again.",
  keyDestinationChecked: "I've checked",
  checkKeyDestination: "Your phone can’t show the new destination. Check it on your computer.",
  restoreLater: "The previous settings haven’t been restored yet. We’ll try again when the computer reconnects. Keep the app running until then.",
  restoreChanged: "The MCP settings changed on the computer. The current settings were kept.",
  restoreUnverified: "The MCP settings were left as they are. Check the server on your computer.",
  replaceOnComputer: "Replacing this server could remove saved inputs. Please replace it on your computer.",
  restoreCheckKeys: "The original server was restored. Please check your keys or sign-in details.",
  finishingInstall: "Finishing up…",
  closeSheet: "Close",
  restoreFailed: "Couldn’t restore the MCP configuration. Check the connection and retry.",
  serverRuns: "Runs",
  serverConnects: "Connects to",
  incompleteServers: "Some MCP commands or destinations are missing. Multiple computers can’t be selected.",
};

const CONTROLS_ZH: MarketControls = {
  youCannotPublish: "你没有在这台电脑上发布的权限。",
  youReadFailed: "无法读取发布信息。请检查连接或更新电脑端。",
  agentSignIn: "这台服务器可能需要通过智能体登录。",
  detectSignIn: "检查登录方式",
  detecting: "正在检查登录方式…",
  detectFailed: "无法检查登录方式，请检查地址后重试。",
  installedComputers: "已安装到以下电脑",
  installMore: "安装到更多电脑",
  removeFrom: "从 {host} 移除…",
  confirmRemoval: "从 {host} 移除“{name}”吗？",
  removePluginContents: "插件自带的技能、MCP 服务器、命令、角色和工作流也会一起移除。",
  removeFailed: "未能从 {host} 移除“{name}”。",
  removeUnconfirmed: "暂时无法确认是否已移除",
  removeChanged: "{host} 上的安装记录已变化，请重新检查后再移除。",
  installComputers: "安装到以下电脑",
  installSeveral: "安装到 {count} 台电脑",
  retryComputer: "在{host}上重试",
  checkComputer: "检查{host}",
  installItemFailed: "未能安装",
  installStopped: "尚未开始",
  installReadFailed: "未能读取已安装清单",
  installUnavailable: "电脑不可用，请重新打开列表再试。",
  signInEach: "接下来需要在每台电脑上依次登录。",
  keysOnComputers: "密钥会保存在你勾选的每台电脑上。",
  replaceThemeOn: "替换{host}上的主题“{name}”？",
  installDifferent: "版本、权限或包内容有变化，请在这台电脑上重新确认。",
  installReplacement: "会替换已有插件，请在这台电脑上重新确认。",
  installOffline: "电脑已断开连接",
  installDenied: "没有安装权限",
  installFailed: "未能安装插件",
  installRetry: "重新检查并重试",
  installUnconfirmed: "结果待确认",
  notCheckedYet: "待检查",
  installCheck: "检查安装结果",
  selectComputer: "请选择电脑",
  replaceServer: "要将「{host}」上已有的 MCP 服务「{name}」替换为「{new}」吗？",
  replace: "替换",
  replacePlugin: "将替换已安装的插件",
  callsReadFailed: "读取工具调用记录失败。",
  turnServerOn: "开启",
  turnServerOff: "关闭",
  mcpStarted: "启动时间",
  mcpLastCall: "上次调用",
  mcpStops: "空闲时停止于",
  instancesUnread: "未能读取运行中的进程。",
  scopeOnComputer: "请在电脑上修改适用项目。",
  mcpStartPhase: "启动或连接",
  mcpInitializePhase: "initialize",
  mcpToolsPhase: "工具列表",
  mcpSeconds: "{n} 秒",
  mcpToolCount: "{n} 个工具",
  mcpSession: "一个会话",
  mcpOpenSession: "在会话里打开",
  scopeUnread: "无法读取适用项目",
  scopeEmpty: "未选择项目",
  noHostProjects: "这台电脑上还没有项目。",
  mcpNamesOnly: "仅工具名称",
  mcpGateway: "经网关",
  range30d: "30 天",
  noComparableVersion: "这个服务没有可供比较的版本。",
  serverChanged: "无法核对 MCP 配置，请检查电脑后重试。",
  keyDestinationChanged: "密钥去处已变，请核对后再保存。",
  keyDestinationChecked: "已核对",
  checkKeyDestination: "新的去处在手机上看不出来，请到电脑上核对。",
  restoreLater: "原来的设置还没恢复，连上电脑以后会接着恢复。在此之前请别退出应用。",
  restoreChanged: "电脑上的 MCP 设置已被修改，已保留当前设置。",
  restoreUnverified: "未能安全恢复原来的 MCP 设置，已保留现状。请在电脑上核对该服务。",
  replaceOnComputer: "替换会影响已保存的输入，请在电脑上替换此服务。",
  restoreCheckKeys: "原来的服务已经放回，密钥或登录信息请核对一遍。",
  finishingInstall: "正在收尾…",
  closeSheet: "关闭",
  restoreFailed: "未能恢复 MCP 配置，请检查连接后重试。",
  serverRuns: "运行命令",
  serverConnects: "连接主机",
  incompleteServers: "部分 MCP 服务缺少命令或目标主机，不能同时安装到多台电脑。",
};

export function marketControls(language: string): MarketControls {
  return language.toLowerCase().startsWith('zh') ? CONTROLS_ZH : CONTROLS_EN;
}

interface MarketNotices {
  unconfirmed: string;
  description: string;
  failed: string;
}

export function marketNotices(language: string): MarketNotices {
  if (language.toLowerCase().startsWith('zh')) {
    return { description: '选择通过这个渠道接收的通知。', failed: '通知选择未保存，已显示电脑上的设置。',
      unconfirmed: '暂时无法确认通知设置，请连接电脑后再试。' };
  }
  return { description: 'Choose which notifications this channel delivers.',
    failed: 'Couldn’t save notification choices. Showing the settings on your computer.',
    unconfirmed: 'Couldn’t confirm notification settings. Reconnect your computer and try again.' };
}

export function noticeKindTitle(kind: string, language: string): string {
  const zh = language.toLowerCase().startsWith('zh');
  switch (kind) {
    case 'permission': return zh ? '权限请求' : 'Permission requests';
    case 'turnEnded': return zh ? '回合完成' : 'Turn completed';
    case 'error': return zh ? '会话错误' : 'Session errors';
    case 'routines': return zh ? '定时任务' : 'Routine runs';
    case 'planLimits': return zh ? '套餐限额' : 'Plan limits';
    default: return kind;
  }
}

export function pluginRiskTitle(risk: string, language: string): string {
  const zh = language.toLowerCase().startsWith('zh');
  if (risk === 'normal') return zh ? '普通' : 'Normal';
  if (risk === 'caution') return zh ? '注意' : 'Caution';
  return yuyuPluginHighRisk(language);
}

export function marketLinkNotice(reason: string, language: string): string {
  const zh = language.toLowerCase().startsWith('zh');
  switch (reason) {
    case 'invalid': return zh ? '市场链接无效，请检查作者和条目名。' : 'Invalid Marketplace link. Check the author and listing name.';
    case 'choose': return zh ? '选择一台电脑打开这个市场条目。' : 'Choose a computer to open this Marketplace listing.';
    case 'opening': return zh ? '正在打开市场条目…' : 'Opening Marketplace listing…';
    case 'gone': return zh ? '找不到这个市场条目。' : 'Marketplace listing not found.';
    case 'taken-down': return zh ? '已下架' : 'Taken down';
    case 'newer': return yuyuPluginUpdateOnComputer(language);
    case 'offline': return zh ? '连接电脑后即可打开这条市场链接。' : 'Connect a computer to open this Marketplace listing.';
    default: return zh ? '无法读取这个条目。' : 'Couldn’t read this listing.';
  }
}

export function marketUpdateResult(language: string, updated: number, total: number): string {
  const zh = language.toLowerCase().startsWith('zh');
  if (updated === 0) return zh ? '没有更新任何项目，请重新检查。' : 'No items were updated. Check again.';
  return zh ? `共 ${total} 项，已更新 ${updated} 项。` : `Updated ${updated} of ${total} items.`;
}

export function marketInstalledNotice(language: string, offline: boolean, categories: string[]): string {
  const zh = language.toLowerCase().startsWith('zh');
  if (offline) return zh ? '电脑离线，已安装清单可能不完整。' : 'Computer offline. The installed list may be incomplete.';
  return zh ? `未能读取${categories.join('、')}清单，显示上次读取的结果（如有）。`
    : `Could not load ${categories.join(', ')}. Showing previous results where available.`;
}
