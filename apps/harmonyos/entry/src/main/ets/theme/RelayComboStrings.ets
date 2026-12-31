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
  officialDescPro: string;
  officialDescLocked: string;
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
  ownDisconnected: string;
  ownConnecting: string;
  ownConnected: string;
  ownDisabled: string;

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
  previewRdLabel: 'Remote Desktop',
  previewDirectP2pFirst: 'Direct / P2P first',
  previewDirectP2pOnly: 'Direct / P2P only',
  previewRdSkipsCommunity: 'Official relay skipped',
  previewNoRelay: 'Direct / LAN only',

  officialTitle: 'Official relay',
  officialDescPro: 'Dedicated relay nodes',
  officialDescLocked: 'Unavailable for this account.',
  officialDescSignedOut: 'Sign in to a Yuyu Code account on this computer to enable the official relay.',
  officialDescLocal: 'Disabled while local-only mode is active on this computer.',
  officialRegionsOnline: '%d nodes online',
  officialRegionsLabel: 'Official nodes',

  communityTitle: 'Official relay',
  communityBadgeFree: 'Free · Unlimited',
  communityDesc: 'For sessions and tools',
  communityNoRdNote: 'Video requires a separately approved desktop node.',
  communityRegionsOnline: '%d nodes online',

  ownBadge: 'Self-hosted',
  ownDefaultName: 'Self-hosted relay',
  ownLimitCounter: '%d / 8 saved · %d / 5 enabled',
  ownDisconnected: 'Offline',
  ownConnecting: 'Connecting…',
  ownConnected: 'Connected',
  ownDisabled: 'Off',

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
  routeOverrideFollowDesc: 'Follows the computer’s relay priority order and failover rules.',
  routeOverrideAutoDesc: 'Ignores host priority tiers and always picks the lowest-latency relay.',
  routeOverridePreferDesc: 'Always tries the chosen relay first on this device before failing over.',
  routePreferredSlotLabel: 'Preferred relay',
  routeRdPathTitle: 'Remote Desktop path',
  routeRdDirectP2pOnly: 'Direct / P2P only',
  routeRdViaRelays: 'Direct / P2P → %s',
  routeRdCommunitySkipped: 'The official relay does not carry Remote Desktop video.',
  routeBadgeOfficial: 'Official relay',
  routeBadgeOfficialRegion: 'Official · %s',
  routeBadgeCommunity: 'Official relay',
  routeBadgeCommunityRegion: 'Official · %s',
  routeBadgeOwn: 'Self-hosted',
  routeBadgeDirect: 'Direct / LAN',

  pickerOfficialSection: 'Official relay',
  pickerCommunitySection: 'Official relay',
  pickerOfficialSectionSub: 'Dedicated relay nodes',
  pickerCommunitySectionSub: 'For sessions and tools',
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
  previewRdLabel: '远程桌面',
  previewDirectP2pFirst: '直连 / P2P 优先',
  previewDirectP2pOnly: '仅直连 / P2P',
  previewRdSkipsCommunity: '跳过官方中继',
  previewNoRelay: '仅局域网直连',

  officialTitle: '官方中继',
  officialDescPro: '专属中继节点',
  officialDescLocked: '此账号暂不可用。',
  officialDescSignedOut: '请先在此电脑登录鱼鱼 Code 账号以启用官方中继。',
  officialDescLocal: '此电脑当前处于纯本地模式，官方中继已暂停。',
  officialRegionsOnline: '%d 个节点在线',
  officialRegionsLabel: '官方节点',

  communityTitle: '官方中继',
  communityBadgeFree: '免费 · 不限节点',
  communityDesc: '用于会话和工具调用',
  communityNoRdNote: '只有获批的画面节点可通过专用入口转发远程桌面。',
  communityRegionsOnline: '%d 个节点在线',

  ownBadge: '自建',
  ownDefaultName: '自建中继',
  ownLimitCounter: '已保存 %d / 8 · 已启用 %d / 5',
  ownDisconnected: '离线',
  ownConnecting: '连接中…',
  ownConnected: '已连接',
  ownDisabled: '已停用',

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
  routeRdPathTitle: '远程桌面通道',
  routeRdDirectP2pOnly: '仅直连 / P2P',
  routeRdViaRelays: '直连 / P2P → %s',
  routeRdCommunitySkipped: '官方中继不传输远程桌面画面。',
  routeBadgeOfficial: '官方中继',
  routeBadgeOfficialRegion: '官方 · %s',
  routeBadgeCommunity: '官方中继',
  routeBadgeCommunityRegion: '官方 · %s',
  routeBadgeOwn: '自建中继',
  routeBadgeDirect: '局域网直连',

  pickerOfficialSection: '官方中继',
  pickerCommunitySection: '官方中继',
  pickerOfficialSectionSub: '专属中继节点',
  pickerCommunitySectionSub: '用于会话和工具调用',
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
