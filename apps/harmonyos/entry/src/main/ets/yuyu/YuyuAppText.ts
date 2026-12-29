// Copy for features that Yuyu Code keeps independently of the shared catalogs.
export interface YuyuAppText {
  renameHost: string;
  renameHostTitle: string;
  renameHostPlaceholder: string;
  renameHostFootnote: string;
  hostManageOwnRelay: string;
  mcpSectionTitle: string;
  mcpEnabledLabel: string;
  updateAutoDownload: string;
  agentDefaultModel: string;
  agentCustomCommand: string;
  agentCustomArgs: string;
  agentClaudeThinking: string;
  generalLightModel: string;
  generalDefaultBranch: string;
  generalUsageAlerts: string;
  ownRelayTitle: string;
  ownRelayDescription: string;
  ownRelayUrlLabel: string;
  ownRelayUrlPlaceholder: string;
  ownRelayAccessKeyLabel: string;
  ownRelayAccessKeyPlaceholder: string;
  ownRelayPinLabel: string;
  ownRelayPasteLink: string;
  ownRelayTestAction: string;
  ownRelaySaveAction: string;
  ownRelayRemoveAction: string;
  ownRelayTestOk: string;
  ownRelayInvalidUrl: string;
  ownRelayActiveBadge: string;
  remotePairNewDevice: string;
  remoteClosePairing: string;
  remotePairingCode: string;
  remoteCopyPairingLink: string;
  remotePendingApprovals: string;
  remoteApprove: string;
  remoteDeny: string;
  remoteRemoveDevice: string;
  remoteConnectionActions: string;
  remoteResetAction: string;
  remoteResetConfirm: string;
  alertQuotaReached: string;
  sshAliasLabel: string;
  syncApproveSelected: string;
  syncRejectSelected: string;
  syncSasBody: string;
  syncSasApprove: string;
  syncSasReject: string;
  appIconHarmonyNote: string;
  remoteAllowTerminal: string;
  remoteAllowTerminalSub: string;
  remoteDirectPortInvalid: string;
  remoteResetBtn: string;
  remoteGuardTitle: string;
  remoteGuardConfirmBtn: string;
  remoteGuardDisableRemote: string;
  remoteGuardDisableRelay: string;
  remoteGuardDisableOwnRelay: string;
  remoteGuardDisableDirect: string;
  remoteGuardChangePort: string;
  remoteGuardReset: string;
  remoteGuardRemoveThisDevice: string;
  hostAddedNamePlaceholder: string;
  officialBadgePro: string;
  officialDescFreeLocked: string;
  ownAddButton: string;
  ownLimitReached: string;
  ownMaxEnabledReached: string;
  ownEditTitle: string;
  ownAddTitle: string;
  ownNameLabel: string;
  ownNamePlaceholder: string;
  ownUrlLabel: string;
  ownUrlPlaceholder: string;
  ownKeyLabel: string;
  ownKeyPlaceholder: string;
  ownKeyKeepPlaceholder: string;
  ownPinLabel: string;
  ownPinPlaceholder: string;
  ownPasteLink: string;
  ownSaveAndConnect: string;
  ownSaveChanges: string;
  ownRemoveButton: string;
  ownChecking: string;
  ownMoveUp: string;
  ownMoveDown: string;
  ownTapToEdit: string;
  problemAddress: string;
  problemKettu: string;
  problemHttp: string;
  problemKey: string;
  problemUnreachable: string;
  problemCertificate: string;
  problemNotKettu: string;
  problemProtocol: string;
  problemNoAccessKey: string;
  problemKeyRefused: string;
  problemDuplicate: string;
  problemLimitReached: string;
  problemNotFound: string;
  problemInvalidName: string;
  problemGeneric: string;
  warnDisableTitle: string;
  warnRemoveTitle: string;
  warnLastRelayBody: string;
  warnOfflineDevicesBody: string;
  warnContinueDisable: string;
  warnContinueRemove: string;
  accountPlanHeader: string;
  raOfflineWarnTitle: string;
  raOfflineWarnOfficialBody: string;
  raOfflineWarnOwnBody: string;
  raNoRelayWarnTitle: string;
  raNoRelayWarnBody: string;
  raWarnContinue: string;
  skip: string;
  done: string;
  tapToTakeOverBrowserDetail: string;
  allTabs: string;
  newTab: string;
  enterAddress: string;
  releasedToSaveMemory: string;
  wakeTabHint: string;
  agentUsingTab: string;
  takeOverTabHint: string;
  youHaveTab: string;
  signInThenDone: string;
  agentWaitingForYou: string;
  pageSize: string;
  pageSizeDesktop: string;
  pageSizeDesktopSub: string;
  pageSizeTablet: string;
  pageSizePhone: string;
  reload: string;
  closeTab: string;
  agentCanUseIt: string;
  agentIsUsingIt: string;
  allTabsHint: string;
  computerPrivacyNote: string;
  typeIntoWindow: string;
  subNeedsYou: string;
}

const EN: YuyuAppText = {
  renameHost: 'Rename',
  renameHostTitle: 'Rename computer',
  renameHostPlaceholder: 'Computer name',
  renameHostFootnote: 'Shown across all paired devices.',
  hostManageOwnRelay: 'Own Relay',
  mcpSectionTitle: 'Yuyu Code MCP server',
  mcpEnabledLabel: 'Expose Yuyu Code tools via MCP',
  updateAutoDownload: 'Auto-download updates',
  agentDefaultModel: 'Default model',
  agentCustomCommand: 'Command',
  agentCustomArgs: 'Arguments (space-separated)',
  agentClaudeThinking: 'Always enable extended thinking',
  generalLightModel: 'Model for lightweight tasks',
  generalDefaultBranch: 'Default branch',
  generalUsageAlerts: 'Plan limit alerts',
  ownRelayTitle: 'Own Relay',
  ownRelayDescription: 'Route remote traffic through your self-hosted Yuyu Code relay server instead of or alongside the official relay.',
  ownRelayUrlLabel: 'Relay URL',
  ownRelayUrlPlaceholder: 'https://relay.example.com or #key=krk_...',
  ownRelayAccessKeyLabel: 'Access key (optional)',
  ownRelayAccessKeyPlaceholder: 'Shared relay access key',
  ownRelayPinLabel: 'TLS SPKI pin (optional)',
  ownRelayPasteLink: 'Paste relay link (#key=…&pin=… or yuyu://relay)',
  ownRelayTestAction: 'Test connection',
  ownRelaySaveAction: 'Save & enable',
  ownRelayRemoveAction: 'Remove own relay',
  ownRelayTestOk: 'Relay reachable',
  ownRelayInvalidUrl: 'Enter a valid http(s):// host URL without a path or credentials.',
  ownRelayActiveBadge: 'Configured',
  remotePairNewDevice: 'Create pairing link',
  remoteClosePairing: 'Close pairing link',
  remotePairingCode: 'Verification code',
  remoteCopyPairingLink: 'Copy pairing link',
  remotePendingApprovals: 'Pending pairing requests',
  remoteApprove: 'Approve',
  remoteDeny: 'Decline',
  remoteRemoveDevice: 'Revoke',
  remoteConnectionActions: 'Connection tools',
  remoteResetAction: 'Reset remote identity',
  remoteResetConfirm: 'Reset remote access on this computer? All paired devices will be disconnected.',
  alertQuotaReached: '{name} plan limit reached',
  sshAliasLabel: 'Alias',
  syncApproveSelected: 'Approve selected',
  syncRejectSelected: 'Reject selected',
  syncSasBody: 'Confirm this code matches the code shown on {device} before approving key transfer.',
  syncSasApprove: 'Approve transfer',
  syncSasReject: 'Reject',
  appIconHarmonyNote: 'Preview the full Yuyu Code icon collection. Dynamic launcher icon switching on HarmonyOS uses your selected preference when supported by the system.',
  remoteAllowTerminal: 'Allow remote terminals',
  remoteAllowTerminalSub: 'Let paired devices open interactive shell terminals on this computer.',
  remoteDirectPortInvalid: 'Port must be between 1024 and 65535 (or 0 for automatic).',
  remoteResetBtn: 'Reset remote access…',
  remoteGuardTitle: 'This change may disconnect this phone',
  remoteGuardConfirmBtn: 'Continue anyway',
  remoteGuardDisableRemote: 'Turning off remote access will immediately disconnect this phone. You will need physical access to the computer to turn it back on.',
  remoteGuardDisableRelay: 'This phone is currently connected through the official relay (or has no other enabled transport). Turning it off may disconnect you.',
  remoteGuardDisableOwnRelay: 'This phone is currently connected through your own relay (or has no other enabled transport). Turning it off may disconnect you.',
  remoteGuardDisableDirect: 'This phone is currently connected directly over the local network (or has no other enabled transport). Turning it off may disconnect you.',
  remoteGuardChangePort: 'You are currently connected over a direct port. Changing the TCP port will drop this connection while the host rebinds.',
  remoteGuardReset: 'Resetting remote access regenerates this computer’s identity key and unpairs every device, including this phone.',
  remoteGuardRemoveThisDevice: 'Removing this phone revokes its pairing immediately. You will need to pair again from the computer.',
  hostAddedNamePlaceholder: 'e.g. Studio Mac',
  officialBadgePro: 'Dedicated',
  officialDescFreeLocked: 'Unavailable for this account.',
  ownAddButton: 'Add self-hosted relay…',
  ownLimitReached: 'Maximum 8 self-hosted relays saved.',
  ownMaxEnabledReached: 'Up to 5 self-hosted relays can be enabled at once.',
  ownEditTitle: 'Edit self-hosted relay',
  ownAddTitle: 'Add self-hosted relay',
  ownNameLabel: 'Name (optional)',
  ownNamePlaceholder: 'e.g. Home NAS, Office Relay',
  ownUrlLabel: 'Relay URL or link',
  ownUrlPlaceholder: 'https://relay.example.com#key=krk_...',
  ownKeyLabel: 'Access key',
  ownKeyPlaceholder: 'krk_...',
  ownKeyKeepPlaceholder: 'Leave blank to keep saved key',
  ownPinLabel: 'Certificate pin (optional)',
  ownPinPlaceholder: 'Base64url SHA-256 SPKI pin',
  ownPasteLink: 'Paste link',
  ownSaveAndConnect: 'Check & Add',
  ownSaveChanges: 'Save changes',
  ownRemoveButton: 'Remove relay',
  ownChecking: 'Checking relay…',
  ownMoveUp: 'Move up',
  ownMoveDown: 'Move down',
  ownTapToEdit: 'Edit',
  problemAddress: 'Enter a valid http:// or https:// relay address.',
  problemKettu: 'Yuyu Code domains cannot be added as a self-hosted relay.',
  problemHttp: 'Plain http:// is only allowed for localhost / loopback addresses.',
  problemKey: 'Enter a valid relay access key.',
  problemUnreachable: 'Could not reach the relay server. Check the URL and network.',
  problemCertificate: 'TLS certificate mismatch or untrusted certificate. Check the certificate pin.',
  problemNotKettu: 'This server did not respond as a Yuyu Code relay.',
  problemProtocol: 'Relay protocol version is incompatible with this host.',
  problemNoAccessKey: 'This relay does not accept access keys.',
  problemKeyRefused: 'The relay refused this access key.',
  problemDuplicate: 'A self-hosted relay with this URL is already configured.',
  problemLimitReached: 'Self-hosted relay limit reached (max 8 saved, 5 enabled).',
  problemNotFound: 'This self-hosted relay no longer exists on the host.',
  problemInvalidName: 'Relay name is too long or contains invalid characters.',
  problemGeneric: 'Could not verify the self-hosted relay.',
  warnDisableTitle: 'Turn off relay?',
  warnRemoveTitle: 'Remove self-hosted relay?',
  warnLastRelayBody: 'Turning off the last active relay will stop remote relay access for {count} paired device(s). Only local network or VPN will work.',
  warnOfflineDevicesBody: '{count} paired device(s) ({names}) are currently offline and may lose remote reachability until they reconnect or re-pair.',
  warnContinueDisable: 'Turn off',
  warnContinueRemove: 'Remove',
  accountPlanHeader: 'Account limits',
  raOfflineWarnTitle: 'Offline devices may lose connection',
  raOfflineWarnOfficialBody: '{count} paired device(s) are currently offline ({names}). Turning off the official relay means they will not receive this update and may fail to reconnect next time.',
  raOfflineWarnOwnBody: '{count} paired device(s) are currently offline ({names}). Turning off your own relay means they will not receive this update and may fail to reconnect next time.',
  raNoRelayWarnTitle: 'Disable all remote relays?',
  raNoRelayWarnBody: 'Turning this off leaves no active relay for {count} paired device(s). They will only reach this computer over your local network or VPN.',
  raWarnContinue: 'Turn off anyway',
  skip: 'Skip',
  done: 'Done',
  tapToTakeOverBrowserDetail: 'Take over to click and type here.',
  allTabs: 'All tabs',
  newTab: 'New tab',
  enterAddress: 'Enter an address',
  releasedToSaveMemory: 'Released to save memory',
  wakeTabHint: 'Select or reload this tab in Yuyu Code on {host} to wake it.',
  agentUsingTab: '{agent} is using this tab',
  takeOverTabHint: 'Take over to tap and type here yourself',
  youHaveTab: 'You have this tab',
  signInThenDone: 'Sign in here, then press Done',
  agentWaitingForYou: '{agent} is waiting for you',
  pageSize: 'Page size',
  pageSizeDesktop: 'Desktop',
  pageSizeDesktopSub: 'Fits the panel',
  pageSizeTablet: 'Tablet',
  pageSizePhone: 'Phone',
  reload: 'Reload',
  closeTab: 'Close tab',
  agentCanUseIt: '{agent} can use it',
  agentIsUsingIt: '{agent} is using it',
  allTabsHint: 'Tap a tab to show it. Use its menu to reference it in the conversation, copy its link, or close it.',
  computerPrivacyNote: 'Only the window {agent} uses shows here. Your other windows stay out of it.',
  typeIntoWindow: 'Type into {app}…',
  subNeedsYou: '{count} needs you',
};

const ZH: YuyuAppText = {
  renameHost: '重命名',
  renameHostTitle: '重命名电脑',
  renameHostPlaceholder: '电脑名称',
  renameHostFootnote: '将在所有已配对设备上同步显示。',
  hostManageOwnRelay: '自建中继',
  mcpSectionTitle: '鱼鱼 Code MCP 服务',
  mcpEnabledLabel: '通过 MCP 提供鱼鱼 Code 工具',
  updateAutoDownload: '自动下载更新',
  agentDefaultModel: '默认模型',
  agentCustomCommand: '启动命令',
  agentCustomArgs: '命令参数（空格分隔）',
  agentClaudeThinking: '始终启用扩展思考',
  generalLightModel: '轻量任务的模型',
  generalDefaultBranch: '默认分支',
  generalUsageAlerts: '用量配额提醒',
  ownRelayTitle: '自建中继',
  ownRelayDescription: '通过你自行部署的鱼鱼 Code 中继服务器转发远程流量，可替代官方中继或与其并行。',
  ownRelayUrlLabel: '中继地址',
  ownRelayUrlPlaceholder: 'https://relay.example.com 或粘贴含 #key= 的链接',
  ownRelayAccessKeyLabel: '访问密钥（可选）',
  ownRelayAccessKeyPlaceholder: '共享中继访问密钥',
  ownRelayPinLabel: 'TLS SPKI 指纹（可选）',
  ownRelayPasteLink: '粘贴自建中继链接（#key=…&pin=… 或 yuyu://relay）',
  ownRelayTestAction: '测试连通性',
  ownRelaySaveAction: '保存并启用',
  ownRelayRemoveAction: '移除自建中继',
  ownRelayTestOk: '中继连接正常',
  ownRelayInvalidUrl: '请输入合法的 http(s):// 主机地址（不含路径或账号密码）。',
  ownRelayActiveBadge: '已配置',
  remotePairNewDevice: '生成配对链接',
  remoteClosePairing: '关闭配对链接',
  remotePairingCode: '核对码',
  remoteCopyPairingLink: '复制配对链接',
  remotePendingApprovals: '待审批设备请求',
  remoteApprove: '批准',
  remoteDeny: '拒绝',
  remoteRemoveDevice: '吊销',
  remoteConnectionActions: '连接诊断',
  remoteResetAction: '重置远程身份',
  remoteResetConfirm: '重置此电脑的远程访问身份？所有已配对设备都将断开并需重新配对。',
  alertQuotaReached: '{name} 额度已达上限',
  sshAliasLabel: '别名',
  syncApproveSelected: '批准所选',
  syncRejectSelected: '拒绝所选',
  syncSasBody: '请确认下方安全码与「{device}」上显示的完全一致后再批准密钥交接。',
  syncSasApprove: '批准交接',
  syncSasReject: '拒绝',
  appIconHarmonyNote: '浏览完整鱼鱼 Code 图标合集；在系统支持动态桌面图标切换时将应用您的选择。',
  remoteAllowTerminal: '允许远程终端',
  remoteAllowTerminalSub: '允许已配对设备在此电脑打开交互式终端。',
  remoteDirectPortInvalid: '端口必须在 1024–65535 之间（填 0 表示自动分配）。',
  remoteResetBtn: '重置远程访问…',
  remoteGuardTitle: '此更改可能导致当前手机断开连接',
  remoteGuardConfirmBtn: '仍然继续',
  remoteGuardDisableRemote: '关闭远程访问后，当前手机会立即断开，且只能在电脑本机重新开启。',
  remoteGuardDisableRelay: '当前手机正通过官方中继连接（或无其他可用通道），关闭后可能会断连。',
  remoteGuardDisableOwnRelay: '当前手机正通过自建中继连接（或无其他可用通道），关闭后可能会断连。',
  remoteGuardDisableDirect: '当前手机正通过局域网直连（或无其他可用通道），关闭后可能会断连。',
  remoteGuardChangePort: '当前手机正在使用直连端口，修改 TCP 端口后主机重新绑定会导致本次连接中断。',
  remoteGuardReset: '重置远程访问会重新生成电脑身份密钥并解除全部设备配对（包含本机）。',
  remoteGuardRemoveThisDevice: '移除当前手机会立即撤销配对授权，之后需在电脑端重新配对。',
  hostAddedNamePlaceholder: '例如：Studio Mac',
  officialBadgePro: '专属',
  officialDescFreeLocked: '此账号暂不可用。',
  ownAddButton: '添加自建中继…',
  ownLimitReached: '最多可保存 8 个自建中继。',
  ownMaxEnabledReached: '最多同时启用 5 个自建中继。',
  ownEditTitle: '编辑自建中继',
  ownAddTitle: '添加自建中继',
  ownNameLabel: '名称（选填）',
  ownNamePlaceholder: '例如：家里 NAS、公司专线',
  ownUrlLabel: '中继地址或完整链接',
  ownUrlPlaceholder: 'https://relay.example.com#key=krk_...',
  ownKeyLabel: '访问密钥',
  ownKeyPlaceholder: 'krk_...',
  ownKeyKeepPlaceholder: '留空则保留当前已存密钥',
  ownPinLabel: '证书指纹（选填）',
  ownPinPlaceholder: 'Base64url SHA-256 SPKI 指纹',
  ownPasteLink: '粘贴链接',
  ownSaveAndConnect: '检测并添加',
  ownSaveChanges: '保存更改',
  ownRemoveButton: '移除此中继',
  ownChecking: '正在检测中继…',
  ownMoveUp: '上移',
  ownMoveDown: '下移',
  ownTapToEdit: '编辑',
  problemAddress: '请输入有效的 http:// 或 https:// 中继地址。',
  problemKettu: '鱼鱼 Code 官方域名不能作为自建中继添加。',
  problemHttp: '仅本机回环地址允许使用明文 http://。',
  problemKey: '请输入有效的自建中继访问密钥。',
  problemUnreachable: '无法连接到该中继服务器，请检查地址和网络。',
  problemCertificate: 'TLS 证书校验失败或指纹不匹配，请检查证书指纹。',
  problemNotKettu: '该地址未返回有效的鱼鱼 Code 中继响应。',
  problemProtocol: '该中继协议版本与此主机不兼容。',
  problemNoAccessKey: '该中继不支持访问密钥认证。',
  problemKeyRefused: '中继拒绝了此访问密钥。',
  problemDuplicate: '该自建中继地址已存在。',
  problemLimitReached: '已达到自建中继数量上限（最多保存 8 个、启用 5 个）。',
  problemNotFound: '主机上已找不到该自建中继。',
  problemInvalidName: '中继名称过长或包含非法字符。',
  problemGeneric: '自建中继检测失败。',
  warnDisableTitle: '关闭此中继？',
  warnRemoveTitle: '移除自建中继？',
  warnLastRelayBody: '关闭最后一个启用中的中继后，{count} 台已配对设备将无法通过中继远程连接，仅限局域网或 VPN 访问。',
  warnOfflineDevicesBody: '{count} 台已配对设备（{names}）当前离线，关闭后可能暂时无法远程连接，直到重新上线或重新配对。',
  warnContinueDisable: '仍要关闭',
  warnContinueRemove: '仍要移除',
  accountPlanHeader: '账号额度',
  raOfflineWarnTitle: '离线设备可能失联',
  raOfflineWarnOfficialBody: '当前有 {count} 台已配对设备处于离线状态（{names}）。关闭官方中继后，它们无法收到路由更新，下次连接可能失败。',
  raOfflineWarnOwnBody: '当前有 {count} 台已配对设备处于离线状态（{names}）。关闭自建中继后，它们无法收到路由更新，下次连接可能失败。',
  raNoRelayWarnTitle: '关闭全部远程中继？',
  raNoRelayWarnBody: '关闭后此电脑将没有可用的中继通道，{count} 台已配对设备仅能通过局域网或 VPN 访问。',
  raWarnContinue: '仍然关闭',
  skip: '跳过',
  done: '完成',
  tapToTakeOverBrowserDetail: '接管后即可在此点击和输入。',
  allTabs: '全部标签',
  newTab: '新建标签页',
  enterAddress: '输入网址',
  releasedToSaveMemory: '已释放以节省内存',
  wakeTabHint: '在 {host} 的鱼鱼 Code 中选中或重新加载该标签以唤醒它。',
  agentUsingTab: '{agent} 正在使用此标签页',
  takeOverTabHint: '接管后即可亲自点击和输入',
  youHaveTab: '你已接管此标签页',
  signInThenDone: '请在此完成登录后点击“完成”',
  agentWaitingForYou: '{agent} 正在等你',
  pageSize: '页面尺寸',
  pageSizeDesktop: '桌面',
  pageSizeDesktopSub: '适应面板',
  pageSizeTablet: '平板',
  pageSizePhone: '手机',
  reload: '重新加载',
  closeTab: '关闭标签页',
  agentCanUseIt: '{agent} 可使用',
  agentIsUsingIt: '{agent} 正在使用',
  allTabsHint: '点按标签可切换到该页；打开右侧菜单可引用到对话、复制链接或关闭标签。',
  computerPrivacyNote: '这里仅显示 {agent} 正在操作的窗口，你的其他窗口不会出现在画面中。',
  typeIntoWindow: '输入文字到 {app}…',
  subNeedsYou: '{count} 项待处理',
};

export function yuyuAppText(language: string): YuyuAppText {
  return language.toLowerCase().startsWith('zh') ? ZH : EN;
}

export function ownRelayProblemText(problem: string | undefined, language: string): string {
  const s = yuyuAppText(language);
  switch (problem) {
    case 'address': return s.problemAddress;
    case 'kettu': return s.problemKettu;
    case 'http': return s.problemHttp;
    case 'key': return s.problemKey;
    case 'unreachable': return s.problemUnreachable;
    case 'certificate': return s.problemCertificate;
    case 'not_kettu': return s.problemNotKettu;
    case 'protocol': return s.problemProtocol;
    case 'no_access_key': return s.problemNoAccessKey;
    case 'key_refused': return s.problemKeyRefused;
    case 'duplicate': return s.problemDuplicate;
    case 'limit_reached': return s.problemLimitReached;
    case 'not_found': return s.problemNotFound;
    case 'invalid_name': return s.problemInvalidName;
    default: return s.problemGeneric;
  }
}

export interface AppIconOption {
  id: string;
  nameEn: string;
  nameZh: string;
  group: 'classic' | 'origami';
  bgHex: string;
  accentHex: string;
  markHex: string;
}

/** 15-icon catalog aligned with mobile hi-fi & iOS PR #222 (Classic 6 + Origami 9). */
export const APP_ICON_CATALOG: AppIconOption[] = [
  // Classic (6)
  { id: 'classic-light', nameEn: 'Yuyu Code Light', nameZh: '经典浅色', group: 'classic', bgHex: '#F9F9F8', accentHex: '#2563EB', markHex: '#18181A' },
  { id: 'classic-dark', nameEn: 'Yuyu Code Dark', nameZh: '经典深色', group: 'classic', bgHex: '#141416', accentHex: '#4D8DFF', markHex: '#F4F4F5' },
  { id: 'classic-cobalt', nameEn: 'Cobalt', nameZh: '钴蓝', group: 'classic', bgHex: '#2563EB', accentHex: '#93C5FD', markHex: '#FFFFFF' },
  { id: 'classic-slate', nameEn: 'Slate', nameZh: '石墨灰', group: 'classic', bgHex: '#334155', accentHex: '#38BDF8', markHex: '#F8FAFC' },
  { id: 'classic-ember', nameEn: 'Ember', nameZh: '余烬橙', group: 'classic', bgHex: '#D95D39', accentHex: '#FDE68A', markHex: '#FFFFFF' },
  { id: 'classic-forest', nameEn: 'Forest', nameZh: '松林绿', group: 'classic', bgHex: '#166534', accentHex: '#86EFAC', markHex: '#FFFFFF' },
  // Origami (9)
  { id: 'origami-fox', nameEn: 'Origami Fish', nameZh: '折纸白鱼', group: 'origami', bgHex: '#FFF7ED', accentHex: '#EA580C', markHex: '#9A3412' },
  { id: 'origami-midnight', nameEn: 'Midnight Fold', nameZh: '午夜折纸', group: 'origami', bgHex: '#0F172A', accentHex: '#60A5FA', markHex: '#E2E8F0' },
  { id: 'origami-sakura', nameEn: 'Sakura', nameZh: '樱粉', group: 'origami', bgHex: '#FDF2F8', accentHex: '#EC4899', markHex: '#9D174D' },
  { id: 'origami-mint', nameEn: 'Mint', nameZh: '薄荷青', group: 'origami', bgHex: '#ECFDF5', accentHex: '#10B981', markHex: '#065F46' },
  { id: 'origami-indigo', nameEn: 'Indigo', nameZh: '靛蓝', group: 'origami', bgHex: '#312E81', accentHex: '#A5B4FC', markHex: '#EEF2FF' },
  { id: 'origami-amber', nameEn: 'Amber', nameZh: '琥珀金', group: 'origami', bgHex: '#FEF3C7', accentHex: '#D97706', markHex: '#78350F' },
  { id: 'origami-crimson', nameEn: 'Crimson', nameZh: '绯红', group: 'origami', bgHex: '#881337', accentHex: '#FDA4AF', markHex: '#FFF1F2' },
  { id: 'origami-paper', nameEn: 'Paper', nameZh: '宣纸白', group: 'origami', bgHex: '#F5F5F4', accentHex: '#57534E', markHex: '#1C1917' },
  { id: 'origami-obsidian', nameEn: 'Obsidian', nameZh: '黑曜石', group: 'origami', bgHex: '#09090B', accentHex: '#3C85E9', markHex: '#FFFFFF' },
];
