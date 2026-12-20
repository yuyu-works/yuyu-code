// Bilingual strings (English + Simplified Chinese) for Three-Tier Relay Combinations,
// Priority/Auto routing previews, QoS Remote Desktop path rules, and Multi-Own-Relay management.

export interface RelayComboStrings {
  // Remote Access › Relay Combination & Failover
  sectionTitle: string;
  modeLabel: string;
  modePriority: string;
  modeAuto: string;
  modePriorityHint: string;
  modeAutoHint: string;
  previewNormalLabel: string;
  previewRdLabel: string;
  previewDirectP2pFirst: string;
  previewDirectP2pOnly: string;
  previewRdSkipsCommunity: string;
  previewNoRelay: string;

  // Tier names & badges
  officialTitle: string;
  officialBadgePro: string;
  officialDescPro: string;
  officialDescFreeLocked: string;
  officialDescSignedOut: string;
  officialDescLocal: string;
  officialRegionsOnline: string;
  officialRegionsLabel: string;

  communityTitle: string;
  communityBadgeFree: string;
  communityDesc: string;
  communityNoRdNote: string;
  communityRegionsOnline: string;

  ownBadge: string;
  ownDefaultName: string;
  ownLimitCounter: string;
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
  ownDisconnected: string;
  ownConnecting: string;
  ownConnected: string;
  ownDisabled: string;

  // OwnRelayProblem messages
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

  // Multi-relay disable/remove warnings
  warnDisableTitle: string;
  warnRemoveTitle: string;
  warnLastRelayBody: string;
  warnOfflineDevicesBody: string;
  warnContinueDisable: string;
  warnContinueRemove: string;

  // Host Detail › Route & Failover Status
  routeSectionTitle: string;
  routePrimaryOnline: string;
  routeFailoverBadge: string;
  routeFailoverDetail: string;
  routeAutoFailbackHint: string;
  routeActiveChainLabel: string;
  routeOverrideLabel: string;
  routeOverrideFollow: string;
  routeOverrideAuto: string;
  routeOverridePrefer: string;
  routeOverrideFollowDesc: string;
  routeOverrideAutoDesc: string;
  routeOverridePreferDesc: string;
  routePreferredSlotLabel: string;
  routeRdPathTitle: string;
  routeRdDirectP2pOnly: string;
  routeRdViaRelays: string;
  routeRdCommunitySkipped: string;
  routeBadgeOfficial: string;
  routeBadgeOfficialRegion: string;
  routeBadgeCommunity: string;
  routeBadgeCommunityRegion: string;
  routeBadgeOwn: string;
  routeBadgeDirect: string;

  // Connection Settings › Cloud Pools & Multi-Own Discovery
  pickerOfficialSection: string;
  pickerCommunitySection: string;
  pickerOfficialSectionSub: string;
  pickerCommunitySectionSub: string;
  ownDiscAddLink: string;
  ownDiscLinksCount: string;
  ownDiscHostsFound: string;
  ownDiscIsolatedFooter: string;
  ownDiscLimitReached: string;
  ownDiscRemoveEntry: string;
  ownDiscAliasPlaceholder: string;
  ownDiscMultipleRelaysHeader: string;
}

const EN_RELAY_COMBO: RelayComboStrings = {
  sectionTitle: 'Relay combination & failover',
  modeLabel: 'Routing mode',
  modePriority: 'Priority',
  modeAuto: 'Auto',
  modePriorityHint: 'Connects in your list order. Automatically falls back on outage and returns to higher-priority tiers once recovered.',
  modeAutoHint: 'Connects to the lowest-latency reachable relay across all enabled tiers.',
  previewNormalLabel: 'Normal',
  previewRdLabel: 'Remote Desktop on other clients',
  previewDirectP2pFirst: 'Direct / P2P first',
  previewDirectP2pOnly: 'Direct / P2P only',
  previewRdSkipsCommunity: 'Community relay skipped',
  previewNoRelay: 'Direct / LAN only',

  officialTitle: 'Official Relay',
  officialBadgePro: 'Pro',
  officialDescPro: 'Managed high-speed nodes',
  officialDescFreeLocked: 'Upgrade to Pro to unlock managed high-speed nodes.',
  officialDescSignedOut: 'Sign in to a Yuyu Code account on this host to enable Official Relay.',
  officialDescLocal: 'Disabled while local-only mode is active on this host.',
  officialRegionsOnline: '%d nodes online',
  officialRegionsLabel: 'Official nodes',

  communityTitle: 'Community relay',
  communityBadgeFree: 'Free · Unlimited',
  communityDesc: 'Shared global community relays · Sessions & tools',
  communityNoRdNote: 'Community nodes carry sessions and tools only.',
  communityRegionsOnline: '%d nodes online',

  ownBadge: 'Self-hosted',
  ownDefaultName: 'Self-hosted relay',
  ownLimitCounter: '%d / 8 saved · %d / 5 enabled',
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
  ownDisconnected: 'Offline',
  ownConnecting: 'Connecting…',
  ownConnected: 'Connected',
  ownDisabled: 'Off',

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

  routeSectionTitle: 'Route & failover',
  routePrimaryOnline: 'Primary online',
  routeFailoverBadge: 'Failed over · #%d',
  routeFailoverDetail: 'Primary (%s) unavailable — auto-returns after recovery.',
  routeAutoFailbackHint: 'Follows host priority chain with automatic failback.',
  routeActiveChainLabel: 'Host relay chain',
  routeOverrideLabel: 'Route override on this device',
  routeOverrideFollow: 'Follow host',
  routeOverrideAuto: 'Auto',
  routeOverridePrefer: 'Prefer',
  routeOverrideFollowDesc: 'Follows the host computer’s relay priority order and failover rules.',
  routeOverrideAutoDesc: 'Ignores host priority tiers and always picks the lowest-latency relay.',
  routeOverridePreferDesc: 'Always tries the chosen relay first on this device before failing over.',
  routePreferredSlotLabel: 'Preferred relay',
  routeRdPathTitle: 'Remote Desktop path on other clients',
  routeRdDirectP2pOnly: 'Direct / P2P only (community nodes excluded)',
  routeRdViaRelays: 'Direct / P2P → %s',
  routeRdCommunitySkipped: 'Community nodes skipped for video',
  routeBadgeOfficial: 'Official Relay',
  routeBadgeOfficialRegion: 'Official · %s',
  routeBadgeCommunity: 'Community relay',
  routeBadgeCommunityRegion: 'Community · %s',
  routeBadgeOwn: 'Self-hosted',
  routeBadgeDirect: 'Direct / LAN',

  pickerOfficialSection: 'Official Relay (Pro)',
  pickerCommunitySection: 'Community nodes',
  pickerOfficialSectionSub: 'Managed high-speed nodes',
  pickerCommunitySectionSub: 'Free shared community nodes · Sessions & tools',
  ownDiscAddLink: 'Add self-hosted discovery link…',
  ownDiscLinksCount: '%d saved',
  ownDiscHostsFound: '%d online',
  ownDiscIsolatedFooter: 'Each self-hosted relay access key is isolated in HarmonyOS AssetStore and never sent to Yuyu Code servers or other relays.',
  ownDiscLimitReached: 'Up to 8 self-hosted discovery links can be saved.',
  ownDiscRemoveEntry: 'Remove',
  ownDiscAliasPlaceholder: 'Optional alias (e.g. Home NAS)',
  ownDiscMultipleRelaysHeader: '%d self-hosted relays',
};

const ZH_RELAY_COMBO: RelayComboStrings = {
  sectionTitle: '中继组合与故障切换',
  modeLabel: '路由模式',
  modePriority: '优先级顺序',
  modeAuto: '自动最优',
  modePriorityHint: '严格按列表顺序连接。主线路故障时自动切换备选，恢复后自动切回高优先级线路。',
  modeAutoHint: '在所有已启用线路中自动选择延迟最低的可用中继。',
  previewNormalLabel: '常规链路',
  previewRdLabel: '其他客户端的远程桌面',
  previewDirectP2pFirst: '直连 / P2P 优先',
  previewDirectP2pOnly: '仅直连 / P2P',
  previewRdSkipsCommunity: '跳过公益节点',
  previewNoRelay: '仅局域网直连',

  officialTitle: '官方中继',
  officialBadgePro: 'Pro',
  officialDescPro: '官方托管高速节点',
  officialDescFreeLocked: '升级 Pro 即可解锁官方高速中继节点。',
  officialDescSignedOut: '请先在此电脑登录鱼鱼 Code 账号以启用官方中继。',
  officialDescLocal: '此电脑当前处于纯本地模式，官方中继已暂停。',
  officialRegionsOnline: '%d 个节点在线',
  officialRegionsLabel: '官方节点',

  communityTitle: '社区公益节点池',
  communityBadgeFree: '免费 · 不限节点',
  communityDesc: '全球社区共享中继 · 适用于会话与工具调用',
  communityNoRdNote: '公益节点仅支持会话和工具调用。',
  communityRegionsOnline: '%d 个节点在线',

  ownBadge: '自建',
  ownDefaultName: '自建中继',
  ownLimitCounter: '已保存 %d / 8 · 已启用 %d / 5',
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
  ownDisconnected: '离线',
  ownConnecting: '连接中…',
  ownConnected: '已连接',
  ownDisabled: '已停用',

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

  routeSectionTitle: '路由与故障切换',
  routePrimaryOnline: '主线路在线',
  routeFailoverBadge: '故障切换 · #%d',
  routeFailoverDetail: '主线路（%s）暂不可用，恢复后将自动切回。',
  routeAutoFailbackHint: '遵循电脑端中继优先级并支持恢复自动回切。',
  routeActiveChainLabel: '电脑端中继链',
  routeOverrideLabel: '本设备路由偏好',
  routeOverrideFollow: '跟随电脑',
  routeOverrideAuto: '自动最优',
  routeOverridePrefer: '优先指定',
  routeOverrideFollowDesc: '跟随此电脑配置的中继优先级顺序与故障切换策略。',
  routeOverrideAutoDesc: '忽略电脑端优先级层级，始终选择当前延迟最低的可用中继。',
  routeOverridePreferDesc: '本设备始终优先尝试指定中继，不可用时再自动回落。',
  routePreferredSlotLabel: '优先中继',
  routeRdPathTitle: '其他客户端的远程桌面通道',
  routeRdDirectP2pOnly: '仅直连 / P2P（公益节点不可用于远程桌面）',
  routeRdViaRelays: '直连 / P2P → %s',
  routeRdCommunitySkipped: '远程桌面已自动跳过公益节点',
  routeBadgeOfficial: '官方中继',
  routeBadgeOfficialRegion: '官方 · %s',
  routeBadgeCommunity: '公益节点',
  routeBadgeCommunityRegion: '公益 · %s',
  routeBadgeOwn: '自建中继',
  routeBadgeDirect: '局域网直连',

  pickerOfficialSection: '官方中继（Pro）',
  pickerCommunitySection: '社区公益节点池',
  pickerOfficialSectionSub: '官方托管高速节点',
  pickerCommunitySectionSub: '免费社区共享节点 · 适用于会话与工具',
  ownDiscAddLink: '添加自建中继发现链接…',
  ownDiscLinksCount: '已存 %d 个',
  ownDiscHostsFound: '%d 台在线',
  ownDiscIsolatedFooter: '每个自建中继密钥均独立加密存于鸿蒙 AssetStore，绝不上传官方服务器或跨中继发送。',
  ownDiscLimitReached: '最多可保存 8 个自建中继发现链接。',
  ownDiscRemoveEntry: '移除',
  ownDiscAliasPlaceholder: '备注名称（选填，如家里 NAS）',
  ownDiscMultipleRelaysHeader: '%d 个自建中继',
};

export function relayComboStrings(language: string): RelayComboStrings {
  return language === 'zh-CN' || language.toLowerCase().startsWith('zh') ? ZH_RELAY_COMBO : EN_RELAY_COMBO;
}

export function ownRelayProblemText(problem: string | undefined, language: string): string {
  const s = relayComboStrings(language);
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
