#!/usr/bin/env node
// Writes Yuyu Code into the HarmonyOS app's text where upstream's says Kettu, by the rules
// ios-strings.mjs applies to the iOS app's catalogs: Kettu as a word of its own becomes Yuyu Code,
// or its localized name in Chinese, Kettu's site, contact address, relay and repository become ours, and so
// do the relay's program and the daemon's command (`yuyu pair` for `kettu pair`).
//
// Most of the text lives in bilingual TypeScript tables under entry/src/main/ets/theme/*Strings.ets,
// plus the six HarmonyOS element/string.json resource files.
//
// These files are upstream's with this run over them: sync-upstream.mjs takes upstream's on every
// sync and runs it again, so a change belongs in these rules, not in the files. Text that is ours
// alone belongs under entry/src/main/ets/yuyu/.
//
//   node tools/yuyu/harmonyos-strings.mjs                  # write them
//   node tools/yuyu/harmonyos-strings.mjs --check          # exit 1 on Kettu text or upstream drift
//   node tools/yuyu/harmonyos-strings.mjs --update-baseline # refresh baseline from upstream-bases.json

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brand, DEVICE_LIMIT_RETRY, MAC_CONTROL, MAC_SCREEN } from './ios-strings.mjs'
import { renamedTree } from './rename-upstream.mjs'

export const HARMONYOS = fileURLToPath(new URL('../../apps/harmonyos/', import.meta.url))
export const BASELINE_PATH = fileURLToPath(
  new URL('./harmonyos-strings-baseline.json', import.meta.url),
)
const UPSTREAM_BASES_PATH = fileURLToPath(new URL('./upstream-bases.json', import.meta.url))

const UPSTREAM_RESOURCES = [
  ['AppScope/resources/base/element/string.json', false],
  ['AppScope/resources/zh_CN/element/string.json', true],
  ['entry/src/main/resources/base/element/string.json', false],
  ['entry/src/main/resources/zh_CN/element/string.json', true],
]

// Local en_US resources added by Yuyu Code; absent upstream so sync-upstream.mjs must not restore them.
const OWN_RESOURCES = [
  ['AppScope/resources/en_US/element/string.json', false],
  ['entry/src/main/resources/en_US/element/string.json', false],
]

const RESOURCES = [...UPSTREAM_RESOURCES, ...OWN_RESOURCES]

const TABLES = [
  'entry/src/main/ets/theme/ArtifactStrings.ets',
  'entry/src/main/ets/theme/BotStrings.ets',
  'entry/src/main/ets/theme/BotV2Strings.ets',
  'entry/src/main/ets/theme/DamagedPairingsStrings.ets',
  'entry/src/main/ets/theme/GitFilesStrings.ets',
  'entry/src/main/ets/theme/HomeNewSessionStrings.ets',
  'entry/src/main/ets/theme/HostAdminStrings.ets',
  'entry/src/main/ets/theme/MarketplaceStrings.ets',
  'entry/src/main/ets/theme/McpStrings.ets',
  'entry/src/main/ets/theme/OverviewStrings.ets',
  'entry/src/main/ets/theme/PinStrings.ets',
  'entry/src/main/ets/theme/ProjectStrings.ets',
  'entry/src/main/ets/theme/ProvidersThemesStrings.ets',
  'entry/src/main/ets/theme/RelayComboStrings.ets',
  'entry/src/main/ets/theme/RequestStrings.ets',
  'entry/src/main/ets/theme/RoutineStrings.ets',
  'entry/src/main/ets/theme/SessionStrings.ets',
  'entry/src/main/ets/theme/SshSessionStrings.ets',
  'entry/src/main/ets/theme/Strings.ets',
  'entry/src/main/ets/theme/SystemTabletStrings.ets',
  'entry/src/main/ets/theme/TerminalDevicesStrings.ets',
  'entry/src/main/ets/theme/ThreadRefStrings.ets',
  'entry/src/main/ets/theme/UsageFilterStrings.ets',
  'entry/src/main/ets/theme/WorkbenchSwarmStrings.ets',
  'entry/src/main/ets/theme/WorkflowStrings.ets',
  'entry/src/main/ets/theme/WorktreeStrings.ets',
]

/** The files of upstream's text, under apps/harmonyos. */
export const STRINGS = [...TABLES, ...UPSTREAM_RESOURCES.map(([path]) => path)]

const HARMONY_ADDRESSES = [
  [/\bKettuAI\/harmonyos\b/g, 'yuyu-works/yuyu-code'],
  [/(?<![\w.@-])relay\.kettu\.sh\b/g, 'yuyu-code-relay.anzhiyu.com'],
  [/(?<![\w.@-])kettu\.page\b/g, 'yuyu-code-pages.anzhiyu.com'],
  [/\bkettu:\/\/relay\b/g, 'yuyu://relay'],
  [/\bkettu\/\{slug\}/g, 'yuyu/{slug}'],
]

// Whole-string overrides specific to HarmonyOS copy (Help FAQ answers, which
// share answerEn/answerZh keys across entries).
const HARMONY_OWN_TEXT = new Map([
  [
    'Yuyu Code desktop must be running on your computer with Remote Access turned on. If you are away from home, make sure Yuyu Code Relay or your own relay is enabled on that computer.',
    'Yuyu Code desktop must be running on your computer with Remote Access turned on. If you are away from home, make sure the official relay or your own relay is enabled on that computer.',
  ],
  [
    '请确保电脑上的鱼鱼 Code 桌面端正在运行且已开启远程访问。如果您不在同一局域网内，还需要在该电脑开启鱼鱼 Code 官方中继或自建中继。',
    '请确保电脑上的鱼鱼 Code 桌面端正在运行且已开启远程访问。如果您不在同一局域网内，还需要在该电脑开启官方中继或自建中继。',
  ],
  [
    'No. Connections between your phone and computer are end-to-end encrypted with Noise keys generated on your devices. Even when using Yuyu Code Relay, traffic is opaque ciphertext.',
    'No. Connections between your phone and computer are end-to-end encrypted with Noise keys generated on your devices. Even when using the official relay, traffic is opaque ciphertext.',
  ],
  [
    '不会。手机与电脑之间的通信由设备本地生成的 Noise 密钥端到端加密，即使经过鱼鱼 Code 官方中继也只是密文转发。',
    '不会。手机与电脑之间的通信由设备本地生成的 Noise 密钥端到端加密，即使经过官方中继也只是密文转发。',
  ],
  ['模型供应商与智能体之间是什么关系？', '模型服务商与智能体之间是什么关系？'],
  [
    '模型供应商只统一管理端点、密钥与模型列表；每个智能体会在各自的详情设置中主动选择 1 个或多个模型供应商。',
    '模型服务商只统一管理端点、密钥与模型列表；每个智能体会在各自的详情设置中主动选择 1 个或多个模型服务商。',
  ],
])

// Keyed overrides for terms where Yuyu Code uses its own wording in both languages or in Chinese.
const OWN_BY_KEY = new Map([
  [
    'entry/src/main/ets/theme/Strings.ets:en:aboutUpdateAvailableHint',
    'Installed %s. Sign the HAP locally and install in developer mode.',
  ],
  [
    'entry/src/main/ets/theme/Strings.ets:zh:aboutUpdateAvailableHint',
    '当前版本 %s。请在本地签名后用开发者模式安装。',
  ],
  [
    'entry/src/main/ets/theme/Strings.ets:en:appIconUnsupported',
    'The community preview uses a fixed app icon.',
  ],
  ['entry/src/main/ets/theme/Strings.ets:zh:appIconUnsupported', '社区预览版不支持更换应用图标。'],
  ['entry/src/main/ets/theme/Strings.ets:en:aboutUpdateDownloadHap', 'Download unsigned HAP'],
  ['entry/src/main/ets/theme/Strings.ets:zh:aboutUpdateDownloadHap', '下载未签名 HAP'],
  ['entry/src/main/ets/theme/Strings.ets:en:hostsRelayLabel', 'Official relay'],
  ['entry/src/main/ets/theme/Strings.ets:zh:hostsRelayLabel', '官方中继'],
  ['entry/src/main/ets/theme/Strings.ets:en:hostsRelayRegion', 'Official relay · %s'],
  ['entry/src/main/ets/theme/Strings.ets:zh:hostsRelayRegion', '官方中继 · %s'],
  [
    'entry/src/main/ets/theme/Strings.ets:en:hostRoutePrefOfficialDesc',
    'Routes through the official relay only and skips this computer’s own relay.',
  ],
  ['entry/src/main/ets/theme/Strings.ets:en:connOfficialTitle', 'Use official relay'],
  ['entry/src/main/ets/theme/Strings.ets:en:connOfficialAccountNeeded', 'Official relay'],
  [
    'entry/src/main/ets/theme/Strings.ets:en:connNeedsAccountFooter',
    'The official relay needs a Yuyu Code account. Without one this device reaches your computers on your local network or VPN only.',
  ],
  [
    'entry/src/main/ets/theme/Strings.ets:en:connNeedsAccountOwnFooter',
    'The official relay needs a Yuyu Code account. Computers on your own relay still connect without one.',
  ],
  [
    'entry/src/main/ets/theme/Strings.ets:en:connPickerAutoNote',
    'Picks the fastest node automatically',
  ],
  ['entry/src/main/ets/theme/Strings.ets:zh:connPickerAutoNote', '自动选择延迟最低的节点'],
  [
    'entry/src/main/ets/theme/Strings.ets:en:connPickerFooter',
    'Applies to the official relay only. Per-computer own relay preferences live in each computer’s details.',
  ],
  ['entry/src/main/ets/theme/Strings.ets:en:raOfficialRelayTitle', 'Official relay'],
  ['entry/src/main/ets/theme/ProvidersThemesStrings.ets:en:remoteOfficialRelay', 'Official relay'],
  ['entry/src/main/ets/theme/ProvidersThemesStrings.ets:zh:remoteOfficialRelay', '官方中继'],
  ['entry/src/main/ets/theme/HostAdminStrings.ets:en:hostRelayOfficial', 'Official relay'],
  ['entry/src/main/ets/theme/HostAdminStrings.ets:zh:hostRelayOfficial', '官方中继'],
  ['entry/src/main/ets/theme/BotV2Strings.ets:en:origamiTab', 'Monsters'],
  ['entry/src/main/ets/theme/BotV2Strings.ets:zh:origamiTab', '几何小怪'],
  ['entry/src/main/ets/theme/BotV2Strings.ets:en:avatarTabAnimal', 'Monsters'],
  ['entry/src/main/ets/theme/BotV2Strings.ets:zh:avatarTabAnimal', '几何小怪'],
  ['entry/src/main/ets/theme/ArtifactStrings.ets:zh:accessCode', '访问密码'],
  ['entry/src/main/ets/theme/ArtifactStrings.ets:zh:newCode', '更换访问密码'],
  // Localized zh-CN fixes for untranslated upstream entries and missing placeholders.
  ['entry/src/main/ets/theme/BotStrings.ets:zh:agentLabel', '智能体'],
  ['entry/src/main/ets/theme/BotV2Strings.ets:zh:handlePlaceholder', '代号'],
  [
    'entry/src/main/ets/theme/BotV2Strings.ets:zh:roleDeliveryFooter',
    '如需让 {name} 自动推送、提 PR 或合并，请在 ROLE.md 中写明 # Delivery 规则。',
  ],
  ['entry/src/main/ets/theme/BotV2Strings.ets:zh:folderPathPlaceholder', '/文件夹绝对路径'],
  // The Tasks group holds more than approvals. The iPhone and Android say the same.
  ['entry/src/main/ets/theme/BotV2Strings.ets:zh:waitingForYou', '等你处理'],
  ['entry/src/main/ets/theme/MarketplaceStrings.ets:zh:pageTitle', '市场'],
  ['entry/src/main/ets/theme/MarketplaceStrings.ets:zh:searchDiscoverPlaceholder', '搜索市场'],
  ['entry/src/main/ets/theme/MarketplaceStrings.ets:zh:catSkills', '技能'],
  ['entry/src/main/ets/theme/MarketplaceStrings.ets:zh:catWorkflows', '工作流'],
  [
    'entry/src/main/ets/theme/MarketplaceStrings.ets:zh:addFolderPathPlaceholder',
    '/路径/文件夹或扩展包.mcpb',
  ],
  [
    'entry/src/main/ets/theme/MarketplaceStrings.ets:zh:importAllSubtitle',
    '将 {host} 上其他智能体已配置的 MCP 服务器与技能统一导入鱼鱼 Code。',
  ],
  ['entry/src/main/ets/theme/MarketplaceStrings.ets:zh:importAllSkillsGroup', '技能'],
  ['entry/src/main/ets/theme/MarketplaceStrings.ets:zh:youEditHandlePlaceholder', '你的标识'],
  ['entry/src/main/ets/theme/ProjectStrings.ets:zh:worktreesTitle', '工作树'],
  ['entry/src/main/ets/theme/ProjectStrings.ets:zh:agentFilter', '智能体'],
  ['entry/src/main/ets/theme/ProjectStrings.ets:zh:allAgentsCount', '全部智能体 ({n})'],
  ['entry/src/main/ets/theme/RoutineStrings.ets:zh:fieldAgent', '智能体'],
  ['entry/src/main/ets/theme/SshSessionStrings.ets:zh:prodBadge', '生产'],
  ['entry/src/main/ets/theme/Strings.ets:zh:ovModeInbox', '收件箱'],
  ['entry/src/main/ets/theme/WorkflowStrings.ets:zh:worktreeChipNew', '新工作树'],
])

// Keep upstream keys for sync. The community slot is the free official relay.
for (const [key, en, zh] of [
  ['communityTitle', 'Official relay', '官方中继'],
  ['communityDesc', 'For sessions and tools', '用于会话和工具调用'],
  [
    'communityNoRdNote',
    'Video requires a separately approved desktop node.',
    '只有获批的画面节点可通过专用入口转发远程桌面。',
  ],
  ['routeBadgeCommunity', 'Official relay', '官方中继'],
  ['routeBadgeCommunityRegion', 'Official · %s', '官方 · %s'],
  ['pickerCommunitySection', 'Official relay', '官方中继'],
  ['pickerCommunitySectionSub', 'For sessions and tools', '用于会话和工具调用'],
  ['officialTitle', 'Official relay', '官方中继'],
  ['officialDescPro', 'Dedicated relay nodes', '专属中继节点'],
  ['officialDescLocked', 'Unavailable for this account.', '此账号暂不可用。'],
  [
    'officialDescSignedOut',
    'Sign in to a Yuyu Code account on this computer to enable the official relay.',
    '请先在此电脑登录鱼鱼 Code 账号以启用官方中继。',
  ],
  ['routeBadgeOfficial', 'Official relay', '官方中继'],
  ['pickerOfficialSection', 'Official relay', '官方中继'],
  ['pickerOfficialSectionSub', 'Dedicated relay nodes', '专属中继节点'],
  ['previewRdLabel', 'Remote Desktop', '远程桌面'],
  ['previewRdSkipsCommunity', 'Official relay skipped', '跳过官方中继'],
  ['routeRdPathTitle', 'Remote Desktop path', '远程桌面通道'],
  ['routeRdDirectP2pOnly', 'Direct / P2P only', '仅直连 / P2P'],
  [
    'routeRdCommunitySkipped',
    'The official relay does not carry Remote Desktop video.',
    '官方中继不传输远程桌面画面。',
  ],
]) {
  OWN_BY_KEY.set(`entry/src/main/ets/theme/RelayComboStrings.ets:en:${key}`, en)
  OWN_BY_KEY.set(`entry/src/main/ets/theme/RelayComboStrings.ets:zh:${key}`, zh)
}

for (const [table, key, en, zh] of [
  ['SystemTabletStrings', 'onbDeviceLimitLead', DEVICE_LIMIT_RETRY.en, DEVICE_LIMIT_RETRY.zh],
  ['RoutineStrings', 'runNow', 'Run now', '现在跑'],
  ['RoutineStrings', 'sectionOff', 'Off', '关着'],
  [
    'RoutineStrings',
    'sectionLimits',
    'A run stops at its time limit, including time spent waiting for approval.',
    '每次运行到时限就会停止，等你批准的时间也算在内。',
  ],
  [
    'RoutineStrings',
    'runsEmptyHint',
    'No runs yet. Tap “Run now” to try it.',
    '还没跑过。点「现在跑」可以先试一次。',
  ],
  ['RoutineStrings', 'runBannerManual', 'By hand', '手动'],
  ['RoutineStrings', 'runTriggerManual', 'By hand', '手动'],
  ['RoutineStrings', 'runStatusFailed', 'Failed', '没跑成'],
  ['RoutineStrings', 'rcRunHeading', 'Run routine now', '现在跑定时任务'],
  ['RoutineStrings', 'rcConfirmRun', 'Run now', '现在跑'],
  [
    'RoutineStrings',
    'pausedUsageNote',
    'On hold until the agent’s plan limit resets.',
    '先停着，智能体的套餐额度恢复后接着跑。',
  ],
  ['OverviewStrings', 'menuRefresh', 'Refresh inbox', '刷新收件箱'],
  ['OverviewStrings', 'toastReopened', 'Returned to your inbox', '已放回收件箱'],
  ['OverviewStrings', 'queueCaughtUpTitle', 'All caught up', '没有等你处理的事了'],
  ['OverviewStrings', 'queueEmptyNoSelection', 'Select an item to see details', '选择一项查看详情'],
  ['OverviewStrings', 'sheetNoDiff', 'No changes for this item', '这一项暂无代码改动'],
  ['OverviewStrings', 'sheetNoArtifact', 'No artifacts for this item', '这一项没有关联产物'],
  [
    'SystemTabletStrings',
    'onbNotifRowErrorsSub',
    'A turn or a routine failed',
    '一轮对话失败或定时任务没跑成时提醒',
  ],
  ['HostAdminStrings', 'computerUseAccessibility', MAC_CONTROL.en, MAC_CONTROL.zh],
  ['HostAdminStrings', 'computerUseScreenRecording', MAC_SCREEN.en, MAC_SCREEN.zh],
  [
    'HostAdminStrings',
    'hostRemoveConfirm',
    'Its cached sessions leave this device, and you will need to pair again to reconnect. Sessions and settings stay safe on this computer.',
    '本机缓存的会话将被清除，重新连接需要再次配对。这台电脑上的会话与设置均不受影响。',
  ],
  ['RequestStrings', 'setupStepAccessibility', `Allow ${MAC_CONTROL.en}`, `允许${MAC_CONTROL.zh}`],
  ['RequestStrings', 'setupStepScreenRecording', `Allow ${MAC_SCREEN.en}`, `允许${MAC_SCREEN.zh}`],
  [
    'ProvidersThemesStrings',
    'providersKeyUnconfirmedBody',
    'Enter the key again here, or confirm on that computer that the saved key can be used for the addresses below.',
    '请在这里重新填写密钥，或到那台电脑上确认已保存的密钥可用于以下地址。',
  ],
  // Worded as the desktop's agentPicker.noModelSourcesDesc in composer.json.
  [
    'ProvidersThemesStrings',
    'providersNoModelSourcesDesc',
    'The official source is disabled and no usable model provider is turned on. Open Agent Settings to re-enable the official source or enable a model provider.',
    '已停用官方来源且尚未开启任何可用模型服务商。前往智能体设置重新启用官方来源，或打开至少一个模型服务商。',
  ],
  [
    'BotV2Strings',
    'privateModeActiveNote',
    'It only takes your private chats and work from the Bots you list as exceptions. Groups, comments and webhooks are paused.',
    '只接你的私聊和你列为例外的 Bot 交来的活，群、评论和 Webhook 都停着。',
  ],
]) {
  OWN_BY_KEY.set(`entry/src/main/ets/theme/${table}.ets:en:${key}`, en)
  OWN_BY_KEY.set(`entry/src/main/ets/theme/${table}.ets:zh:${key}`, zh)
}
// Model provider, worded as on the desktop.
for (const [key, zh] of [
  ['providersTitle', '模型服务商'],
  ['providersEmptyTitle', '尚未添加模型服务商'],
  ['providersEmptyBody', '先在这台电脑上添加模型服务商，再前往各智能体设置中选择要使用的服务商。'],
  ['providersImported', '已导入模型服务商'],
  ['providersSaveUnread', '没有保存：没能从电脑上读到这个服务商（{error}）'],
  ['providersSaveModelGone', '没有保存：这个服务商里已经没有 {model}。'],
  ['providersSaveModelExists', '没有添加：这个服务商里已经有 {model}。'],
  ['providersRemoveConfirmTitle', '移除模型服务商？'],
  ['providersWizardTitle', '添加模型服务商'],
  ['providersAdd', '添加服务商'],
  ['providersUsedInSection', '正在使用此服务商的智能体'],
  ['providersFinish', '创建服务商'],
  ['providersNamePlaceholder', '服务商名称'],
]) {
  OWN_BY_KEY.set(`entry/src/main/ets/theme/ProvidersThemesStrings.ets:zh:${key}`, zh)
}
for (const [key, zh] of [
  ['hostManageAgents', '智能体与服务商'],
  ['agentsTitle', '智能体与服务商'],
  ['agentProvidersSection', '服务商'],
]) {
  OWN_BY_KEY.set(`entry/src/main/ets/theme/HostAdminStrings.ets:zh:${key}`, zh)
}
OWN_BY_KEY.set(
  'entry/src/main/ets/theme/TerminalDevicesStrings.ets:zh:computerOwnerFootnote',
  '同一时间仅允许一个会话操作电脑。电脑主人可以在这里开关此项；系统权限仍需在电脑端授予。',
)

// Consistent Chinese wording: singular Bot and localized term for coding agents.
for (const [table, key, zh] of [
  ['BotStrings', 'bots', 'Bot'],
  ['BotStrings', 'meetKettuBots', '认识鱼鱼 Code Bot'],
  ['BotStrings', 'yourBots', '你的 Bot'],
  ['BotStrings', 'harnessAndModel', '智能体与模型'],
  ['BotStrings', 'agentAndModel', '智能体与模型'],
  ['BotStrings', 'agentDefault', '智能体默认'],
  ['HomeNewSessionStrings', 'showBots', '显示 Bot'],
  ['HostAdminStrings', 'memoryScopeBots', 'Bot'],
  ['MarketplaceStrings', 'secBotsTitle', 'Bot 与告警'],
  ['MarketplaceStrings', 'secBotsSub', '在你常用的聊天应用里联系你的 Bot'],
  ['ProjectStrings', 'botsTitle', 'Bot'],
  ['ProjectStrings', 'importIntro', '智能体在此目录中已有的会话（例如在终端中启动的会话）。'],
  ['ProjectStrings', 'noImportableAgents', '此电脑上没有支持列出历史会话的智能体。'],
  ['ProjectStrings', 'selectedFromAgents', '已选 {count} 个会话（来自 {agents} 个智能体）'],
  ['ProjectStrings', 'firstMessageWaitsHint', '等文件复制和初始化命令完成后再启动智能体。'],
  ['RequestStrings', 'useDeviceBody', '允许智能体查看屏幕并操作该设备。'],
  ['RequestStrings', 'selfRunNote', '由智能体自行启动：{names}'],
  ['RequestStrings', 'mcpAgentsLabel', '适用智能体'],
  ['RequestStrings', 'mcpAllAgents', '所有智能体'],
  ['RequestStrings', 'computerSetupBody', '请在 {host} 上完成以下步骤，以便智能体操作桌面应用。'],
  ['RequestStrings', 'controlPaused', '你在 {app} 中点击，已暂停智能体操作'],
  ['RequestStrings', 'surfaceReadWrite', '允许智能体读取并操作此窗口。'],
  [
    'RoutineStrings',
    'emptyDetail',
    '按计划自动运行智能体 —— 每日汇总 PR、检查依赖更新或在后台定期巡检。',
  ],
  ['RoutineStrings', 'fieldPromptPlaceholder', '每次触发定时任务时，智能体应该做什么？'],
  ['Strings', 'tabBots', 'Bot'],
  [
    'Strings',
    'welcomeSubtitle',
    '随时随地连接你电脑上的 Claude Code、Codex、OpenCode、Pi 等 48 款编码智能体，全程端到端加密。',
  ],
  ['Strings', 'composerPlaceholder', '给智能体发消息…'],
  ['Strings', 'botsSubtitle', '跨电脑统筹的鱼鱼 Code Bot 与外部消息渠道。'],
  ['Strings', 'homeShowBots', '显示 Bot'],
  ['WorkflowStrings', 'statusPicking', '正在选派智能体…'],
  ['WorkflowStrings', 'pickStepTitle', '选择执行智能体'],
  ['WorkflowStrings', 'pickAutoDetail', '由鱼鱼 Code 为该步骤自动选择最合适的智能体与模型。'],
  ['WorkflowStrings', 'pickConflictReviewer', '与被评审步骤使用同一智能体'],
  [
    'WorkflowStrings',
    'workflowsEmptyDetail',
    '通过 GitHub 链接或 YAML 文件添加工作流，编排多步骤智能体任务。',
  ],
  ['WorkflowStrings', 'workflowPickerChatDetail', '与单个智能体进行单线对话。'],
  ['WorkflowStrings', 'agentGuideTitle', '在这台电脑上安装智能体'],
  ['WorkflowStrings', 'agentGuideDetail', '安装任一受支持的智能体 CLI 后，即可在此电脑发起会话。'],
  ['WorkflowStrings', 'agentGuideNoneFound', '暂未检测到可用智能体'],
]) {
  OWN_BY_KEY.set(`entry/src/main/ets/theme/${table}.ets:zh:${key}`, zh)
}

// Plain words for host jargon and cross-platform secure storage (aligned with desktop and iOS/Android).
for (const [table, lang, key, value] of [
  ['BotStrings', 'zh', 'homeComputer', '主电脑'],
  ['BotStrings', 'en', 'hostLocation', 'Computer'],
  ['BotStrings', 'zh', 'hostLocation', '所在电脑'],
  [
    'BotV2Strings',
    'en',
    'disconnectConfirmBody',
    'Credentials are deleted from the system’s secure storage on {host} and this Bot stops receiving messages here.',
  ],
  [
    'BotV2Strings',
    'zh',
    'disconnectConfirmBody',
    '凭据将从 {host} 的系统安全存储中删除，该 Bot 不再从此处接收消息。',
  ],
  [
    'BotV2Strings',
    'en',
    'rotateSecretFooter',
    'Secrets are stored only in the system’s secure storage on {host} and shown once on creation or rotation.',
  ],
  [
    'BotV2Strings',
    'zh',
    'rotateSecretFooter',
    '密钥仅保存在 {host} 的系统安全存储中，仅在创建或轮换时展示一次。',
  ],
  [
    'McpStrings',
    'en',
    'keysSubtitle',
    'Stored securely in the system’s secure storage on this computer. Leave blank to keep existing value.',
  ],
  ['McpStrings', 'zh', 'keysSubtitle', '安全保存在此电脑的系统安全存储中。留空则保持现有值不变。'],
  [
    'ProjectStrings',
    'en',
    'terminalPermissionRequired',
    'Only the owner of this computer can change these from here, unless they let paired devices use its terminal.',
  ],
  [
    'ProjectStrings',
    'zh',
    'terminalPermissionRequired',
    '仅这台电脑的拥有者可在此修改这些设置，除非允许配对设备使用该电脑终端。',
  ],
  [
    'WorkbenchSwarmStrings',
    'en',
    'pluginUnavailableHost',
    "The plugin service isn't running on {host}.",
  ],
  ['WorkbenchSwarmStrings', 'zh', 'pluginUnavailableHost', '{host} 上的插件服务未运行。'],
  [
    'RelayComboStrings',
    'en',
    'officialDescLocal',
    'Disabled while local-only mode is active on this computer.',
  ],
  [
    'RelayComboStrings',
    'en',
    'routeOverrideFollowDesc',
    'Follows the computer’s relay priority order and failover rules.',
  ],
  [
    'BotV2Strings',
    'en',
    'botChatModeFooter',
    'Applies to this chat. Work you send from here to a project you granted runs at the higher of this level and the project’s grant.',
  ],
  [
    'BotV2Strings',
    'zh',
    'botChatModeFooter',
    '只管当前对话。你从这里派到已授权项目的活，按这个权限和项目授权中较高的一个执行。',
  ],
  [
    'HostAdminStrings',
    'zh',
    'generalIdleCompactDesc',
    '会话空闲、提示词缓存快要过期且上下文达到设定占用时，自动压缩一次。压缩会用掉一些额度，早期细节会变成摘要；完整记录仍可查看。',
  ],
  [
    'HostAdminStrings',
    'zh',
    'generalIdleCompactShortCacheDesc',
    '同时对 5 分钟提示词缓存的会话生效（过期前 1 分钟触发）。默认关闭，避免短暂停顿触发压缩。',
  ],
  [
    'HostAdminStrings',
    'zh',
    'generalIdleCompactSupport',
    '支持 Claude Code（默认仅对 1 小时等长缓存生效，5 分钟短缓存需在下方开启）。其他智能体不提供缓存时长，暂不支持。Google Antigravity 的阈值自动压缩在其智能体页单独配置，不受这个开关影响。',
  ],
  [
    'HostAdminStrings',
    'zh',
    'agentAgyCompactDesc',
    '一轮结束后，上下文占用达到该比例时，由鱼鱼 Code 自动发送 /compact（默认 85%）；选「关闭」可停用。这是鱼鱼 Code 按阈值发起的压缩，与 agy 自身的压缩及「空闲会话」开关无关。',
  ],
  ['SessionStrings', 'zh', 'compactionCancelledThreshold', '已取消阈值触发的自动压缩'],
]) {
  OWN_BY_KEY.set(`entry/src/main/ets/theme/${table}.ets:${lang}:${key}`, value)
}

function hash16(text) {
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

function baseBrand(text, chinese) {
  const addressed = HARMONY_ADDRESSES.reduce(
    (result, [pattern, ours]) => result.replace(pattern, ours),
    text,
  )
  return brand(addressed, chinese)
}

function brandValue(
  text,
  chinese,
  path = '',
  key = '',
  ownByKey = OWN_BY_KEY,
  harmonyOwnText = HARMONY_OWN_TEXT,
) {
  const keyed = ownByKey.get(`${path}:${chinese ? 'zh' : 'en'}:${key}`)
  if (keyed !== undefined) return keyed
  const branded = baseBrand(text, chinese)
  return harmonyOwnText.get(branded) ?? branded
}

function unescapeJsString(raw) {
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1]
      if (next === 'n') out += '\n'
      else if (next === 'r') out += '\r'
      else if (next === 't') out += '\t'
      else out += next
      i++
    } else {
      out += raw[i]
    }
  }
  return out
}

function escapeJsString(value, quote) {
  let out = ''
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]
    if (ch === '\\') out += '\\\\'
    else if (ch === quote) out += `\\${quote}`
    else if (ch === '\n') out += '\\n'
    else if (ch === '\r') out += '\\r'
    else if (ch === '\t') out += '\\t'
    else out += ch
  }
  return out
}

const DECL = /^(?:export\s+)?const\s+(\w+)\b[^=]*=\s*([{[ ])/gm

function tableMode(name) {
  if (name === 'en' || /^(?:EN|OVERVIEW_EN)(?:_|$)/.test(name)) return 'en'
  if (name === 'zh' || /^(?:ZH|OVERVIEW_ZH)(?:_|$)/.test(name)) return 'zh'
  if (name === 'HELP_FAQ_ITEMS' || name === 'APP_ICON_CATALOG') return 'bilingual'
  return null
}

/** Finds the matching closing brace/bracket starting from the opening delimiter at `start`. */
function findBlockEnd(source, start) {
  const open = source[start]
  const close = open === '{' ? '}' : ']'
  let depth = 0
  let i = start
  while (i < source.length) {
    const ch = source[i]
    if (ch === '/' && source[i + 1] === '/') {
      const nl = source.indexOf('\n', i + 2)
      i = nl < 0 ? source.length : nl + 1
      continue
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2)
      i = end < 0 ? source.length : end + 2
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const q = ch
      i++
      while (i < source.length) {
        if (source[i] === '\\') {
          i += 2
          continue
        }
        if (source[i] === q) {
          i++
          break
        }
        i++
      }
      continue
    }
    if (ch === open) depth++
    else if (ch === close) {
      depth--
      if (depth === 0) return i + 1
    }
    i++
  }
  return source.length
}

/** Walks one declaration body, letting `onString` inspect or replace each localized literal. */
function scanBlock(block, declName, mode, onString) {
  let out = ''
  let i = 0
  let currentKey = ''
  const isArray = block[0] === '['
  let braceDepth = 0
  let itemIndex = -1
  let arrayIndex = 0

  while (i < block.length) {
    const ch = block[i]
    if (ch === '/' && block[i + 1] === '/') {
      const nl = block.indexOf('\n', i + 2)
      const end = nl < 0 ? block.length : nl + 1
      out += block.slice(i, end)
      i = end
      continue
    }
    if (ch === '/' && block[i + 1] === '*') {
      const endIdx = block.indexOf('*/', i + 2)
      const end = endIdx < 0 ? block.length : endIdx + 2
      out += block.slice(i, end)
      i = end
      continue
    }
    if (ch === "'" || ch === '"') {
      const quote = ch
      let end = i + 1
      while (end < block.length) {
        if (block[end] === '\\') {
          end += 2
          continue
        }
        if (block[end] === quote) break
        end++
      }
      const raw = block.slice(i + 1, end)
      const shouldBrand =
        mode === 'en' ||
        mode === 'zh' ||
        (mode === 'bilingual' && (currentKey.endsWith('En') || currentKey.endsWith('Zh')))
      if (shouldBrand) {
        const chinese = mode === 'zh' || (mode === 'bilingual' && currentKey.endsWith('Zh'))
        const lang = chinese ? 'zh' : 'en'
        const key = isArray && mode !== 'bilingual' ? '' : currentKey
        const slot = !isArray
          ? `${declName}.${currentKey}`
          : mode === 'bilingual'
            ? `${declName}[${itemIndex}].${currentKey}`
            : `${declName}[${arrayIndex++}]`
        const decoded = unescapeJsString(raw)
        out += onString({ slot, lang, key, chinese, quote, raw, decoded })
      } else {
        out += block.slice(i, end + 1)
      }
      i = end + 1
      continue
    }
    if (ch === '{') {
      if (isArray && mode === 'bilingual' && braceDepth === 0) itemIndex++
      braceDepth++
      currentKey = ''
      out += ch
      i++
      continue
    }
    if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1)
      currentKey = ''
      out += ch
      i++
      continue
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1
      while (end < block.length && /[A-Za-z0-9_$]/.test(block[end])) end++
      const ident = block.slice(i, end)
      let look = end
      while (look < block.length && /\s/.test(block[look])) look++
      if (block[look] === ':') currentKey = ident
      out += ident
      i = end
      continue
    }
    out += ch
    i++
  }

  return out
}

// Names upstream writes in a function, outside the tables that OWN_BY_KEY reaches.
const PROVIDERS_LABEL = [
  "case 'providers': return zh ? '模型供应商'",
  "case 'providers': return zh ? '模型服务商'",
]

// The old review, panorama and resolved screens are gone. Apply the same edits to both
// languages, their interfaces and the baseline after each mobile sync.
function patchOverviewStrings(source) {
  return source
    .replace(/^\/\/ Bilingual [^\n]+\n\/\/ & Panorama [^\n]+\n\/\/ [^\n]+\n/, '')
    .replace(/^ {2}\/\/ (?!Tag labels|Context preview).*\n/gm, '')
    .replace(/^ {2}(?:title|subtitle\w+|separator|tab\w+|alert\w+|filter\w+|group\w+): .*\n/gm, '')
    .replace(
      /^ {2}(?:menu(?!Refresh)\w+|toast(?:ArchivedReports|Refreshed|Stopped|RoutineStarted)): .*\n/gm,
      '',
    )
    .replace(/^ {2}queue(?!CaughtUpTitle|EmptyNoSelection)\w+: .*\n/gm, '')
    .replace(/^ {2}(?:pulse|live(?!StatusWaiting)|delivery|bots|routines|resolved)\w+: .*\n/gm, '')
    .replace(/^ {2}(?:detailSinceThen|detailReopen|detailFactHost|sheetClose): .*\n/gm, '')
    .replace(/^export function fmt(?:OverviewDayHeading|ShortCountdown)\([\s\S]*?^}\n/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\{\n\n/g, '{\n')
    .replace(/\n\n}/g, '\n}')
    .trim()
    .concat('\n')
}

function patchCode(source, path) {
  if (path.endsWith('/OverviewStrings.ets')) {
    const text = patchOverviewStrings(source)
    return { text, changed: Number(text !== source) }
  }
  if (path.endsWith('/Strings.ets')) {
    const text = source
      .replace(/^ {2}\/\/ Overview screen .*Timeline modes\n/m, '')
      .replace(
        /^ {2}ov(?:ModeFlow|ModeTimeline|Ready|AllDone|StepsSuffix|EarlierWindow|Now): .*\n/gm,
        '',
      )
      .replace(
        /^ {2}ov(?:CollapsedRunning|CollapsedStopped|CaughtUpTitle|CaughtUpBody|EmptyTitle|EmptyBody): .*\n/gm,
        '',
      )
    return { text, changed: Number(text !== source) }
  }
  if (path.endsWith('/RoutineStrings.ets')) {
    let text = source
    for (const [from, to] of [
      ['额度暂停 · ', '先停着 · '],
      ['Paused · resets ', 'On hold until '],
      ['因额度暂停', '先停着'],
      ['Paused on usage limit', 'On hold'],
      ["? '已关闭' : 'Off'", "? '关着' : 'Off'"],
      ['上次失败', '上次没跑成'],
      ['接近套餐限额而暂停', '额度快用完了，先停着'],
      ['Paused near plan limit', 'On hold near the plan limit'],
    ]) {
      text = text.replaceAll(from, to)
    }
    // Only a run can fail to run. Keep the action error for create, update and delete.
    text = text.replace(
      'return msg.length > 0 ? `${c.rcSettledFailed}: ${msg}` : c.rcSettledFailed;',
      "const failed = entry.action === 'run' ? c.runStatusFailed : c.rcSettledFailed;\n" +
        '  return msg.length > 0 ? `${failed}: ${msg}` : failed;',
    )
    // Presets are formatted by routinePermissionModeLabel in YuyuRoutineText.ts; drop the legacy branch.
    text = text.replace(
      "  if (permissionMode === 'full-access' || permissionMode === 'full' || permissionMode === 'bypassPermissions') {\n" +
        "    return lang === 'zh-CN' ? '完全权限' : 'Full access';\n" +
        '  }\n',
      '',
    )
    return { text, changed: Number(text !== source) }
  }
  if (path.endsWith('/BotV2Strings.ets')) {
    let text = source
    for (const line of [
      '  replyModeSilent: string;\n',
      "  replyModeSilent: 'Silent',\n",
      "  replyModeSilent: '静默',\n",
      '  collabBlockExceptions: string;\n',
      "  collabBlockExceptions: 'Block handoffs from these Bots',\n",
      "  collabBlockExceptions: '屏蔽以下 Bot 交接任务',\n",
    ]) {
      text = text.replace(line, '')
    }
    return { text, changed: Number(text !== source) }
  }
  if (path.endsWith('/WorkflowStrings.ets')) {
    let text = source
    for (const [from, to] of [
      ['当前没有可用于该步骤的 Agent。', '当前没有可用于该步骤的智能体。'],
      ['Agent 额度已达上限', '智能体额度已达上限'],
      ['，等待重置或切换 Agent。', '，等待重置或切换智能体。'],
      ['选定的 Agent 当前不可用。', '选定的智能体当前不可用。'],
      ['当前没有可用于分配步骤的 Agent。', '当前没有可用于分配步骤的智能体。'],
      ['正在为该步骤选择 Agent…', '正在为该步骤选择智能体…'],
    ]) {
      text = text.replaceAll(from, to)
    }
    return { text, changed: Number(text !== source) }
  }
  if (!path.endsWith('/ProvidersThemesStrings.ets')) return patchBotStrings(source, path)
  const [theirs, ours] = source.includes("case 'modelProviders':")
    ? PROVIDERS_LABEL.map((line) => line.replace("'providers'", "'modelProviders'"))
    : PROVIDERS_LABEL
  if (source.includes(ours)) return { text: source, changed: 0 }
  if (!source.includes(theirs)) throw new Error('Missing the providers label in ' + path)
  return { text: source.replace(theirs, ours), changed: 1 }
}

function patchBotStrings(source, path) {
  // Sync restores this entire table, including the upstream preset label function.
  if (!path.endsWith('/BotStrings.ets') || source.includes('return yuyuMonsterLabel(')) {
    return { text: source, changed: 0 }
  }
  const label = /^(export function botPresetShortLabel\([^\n]+\{)[\s\S]*?^}/m
  if (!label.test(source)) throw new Error('Missing botPresetShortLabel in ' + path)
  return {
    text: source
      .replace(/^import type /m, "import { yuyuMonsterLabel } from '@yuyu/kit';\nimport type ")
      .replace(label, "$1\n  return yuyuMonsterLabel(preset, lang === 'zh-CN');\n}"),
    changed: 1,
  }
}

function brandTableFile(source, path, ownByKey = OWN_BY_KEY, harmonyOwnText = HARMONY_OWN_TEXT) {
  let out = ''
  let cursor = 0
  let changed = 0
  DECL.lastIndex = 0
  let match
  while ((match = DECL.exec(source)) !== null) {
    const mode = tableMode(match[1])
    if (!mode) continue
    let openIdx = match.index + match[0].length - 1
    while (openIdx < source.length && source[openIdx] !== '{' && source[openIdx] !== '[') {
      openIdx++
    }
    if (openIdx >= source.length) continue
    const endIdx = findBlockEnd(source, openIdx)
    out += source.slice(cursor, openIdx)
    out += scanBlock(
      source.slice(openIdx, endIdx),
      match[1],
      mode,
      ({ chinese, key, quote, decoded }) => {
        const next = brandValue(decoded, chinese, path, key, ownByKey, harmonyOwnText)
        if (next !== decoded) changed++
        return `${quote}${escapeJsString(next, quote)}${quote}`
      },
    )
    cursor = endIdx
    DECL.lastIndex = endIdx
  }
  out += source.slice(cursor)
  const patched = patchCode(out, path)
  return { text: patched.text, changed: changed + patched.changed }
}

function inspectTableFile(source, path, { applyPatches = false } = {}) {
  const text = applyPatches ? patchCode(source, path).text : source
  let skeleton = ''
  let cursor = 0
  /** @type {Array<{ slot: string; lang: string; key: string; chinese: boolean; value: string }>} */
  const entries = []
  const seen = new Set()
  /** @type {string[]} */
  const duplicates = []

  DECL.lastIndex = 0
  let match
  while ((match = DECL.exec(text)) !== null) {
    const mode = tableMode(match[1])
    if (!mode) continue
    let openIdx = match.index + match[0].length - 1
    while (openIdx < text.length && text[openIdx] !== '{' && text[openIdx] !== '[') {
      openIdx++
    }
    if (openIdx >= text.length) continue
    const endIdx = findBlockEnd(text, openIdx)
    skeleton += text.slice(cursor, openIdx)
    skeleton += scanBlock(
      text.slice(openIdx, endIdx),
      match[1],
      mode,
      ({ slot, lang, key, chinese, decoded }) => {
        if (seen.has(slot)) duplicates.push(slot)
        else seen.add(slot)
        entries.push({ slot, lang, key, chinese, value: decoded })
        return '<STR>'
      },
    )
    cursor = endIdx
    DECL.lastIndex = endIdx
  }
  skeleton += text.slice(cursor)
  return { skeleton: hash16(skeleton), entries, duplicates }
}

function brandResourceFile(
  source,
  chinese,
  path,
  ownByKey = OWN_BY_KEY,
  harmonyOwnText = HARMONY_OWN_TEXT,
) {
  const data = JSON.parse(source)
  let changed = 0
  for (const item of data.string ?? []) {
    if (typeof item.value !== 'string') continue
    const next = brandValue(item.value, chinese, path, item.name ?? '', ownByKey, harmonyOwnText)
    if (next !== item.value) {
      item.value = next
      changed++
    }
  }
  const trailing = source.endsWith('\n') ? '\n' : ''
  return { text: `${JSON.stringify(data, null, 2)}${trailing}`, changed }
}

function inspectResourceFile(source, chinese) {
  const data = JSON.parse(source)
  /** @type {Array<{ slot: string; lang: string; key: string; chinese: boolean; value: string }>} */
  const entries = []
  const seen = new Set()
  /** @type {string[]} */
  const duplicates = []
  const skeletonStrings = []
  for (const item of data.string ?? []) {
    if (typeof item.value === 'string') {
      const name = item.name ?? ''
      if (seen.has(name)) duplicates.push(name)
      else seen.add(name)
      entries.push({
        slot: name,
        lang: chinese ? 'zh' : 'en',
        key: name,
        chinese,
        value: item.value,
      })
      skeletonStrings.push({ ...item, value: '' })
    } else {
      skeletonStrings.push(item)
    }
  }
  const skeletonData = { ...data, string: skeletonStrings }
  return { skeleton: hash16(JSON.stringify(skeletonData)), entries, duplicates }
}

function readUpstreamHarmonyCommit(basesPath = UPSTREAM_BASES_PATH) {
  const bases = JSON.parse(readFileSync(basesPath, 'utf8'))
  if (typeof bases.harmonyos !== 'string' || !/^[0-9a-f]{40}$/.test(bases.harmonyos)) {
    throw new Error(`Invalid harmonyos commit in ${basesPath}`)
  }
  return bases.harmonyos
}

function readBaseline(baselinePath = BASELINE_PATH) {
  return JSON.parse(readFileSync(baselinePath, 'utf8'))
}

/**
 * Builds the expected upstream baseline (per-file skeleton hash and per-slot base-branded hash)
 * from raw renamed upstream files before OWN_BY_KEY / HARMONY_OWN_TEXT overrides.
 */
export function buildHarmonyStringsBaseline({
  commit,
  readFile,
  files = STRINGS,
  resources = RESOURCES,
}) {
  const resourceChinese = new Map(resources)
  /** @type {Record<string, { skeleton: string; entries: Record<string, string> }>} */
  const baselineFiles = {}
  for (const path of files) {
    const source = readFile(path)
    const inspected = path.endsWith('.json')
      ? inspectResourceFile(source, resourceChinese.get(path) ?? false)
      : inspectTableFile(source, path, { applyPatches: true })
    if (inspected.duplicates.length) {
      throw new Error(
        `Duplicate string keys in upstream ${path}: ${inspected.duplicates.join(', ')}`,
      )
    }
    /** @type {Record<string, string>} */
    const entryHashes = {}
    for (const entry of inspected.entries) {
      entryHashes[entry.slot] = hash16(baseBrand(entry.value, entry.chinese))
    }
    baselineFiles[path] = { skeleton: inspected.skeleton, entries: entryHashes }
  }
  return { commit, files: baselineFiles }
}

/**
 * Records the upstream baseline from the unbranded upstream files currently restored on disk.
 * Called by sync-upstream.mjs right before brandHarmonyStrings().
 */
export function writeHarmonyStringsBaselineFromDisk(
  commit,
  { harmonyosDir = HARMONYOS, baselinePath = BASELINE_PATH } = {},
) {
  const baseline = buildHarmonyStringsBaseline({
    commit,
    readFile: (path) => readFileSync(join(harmonyosDir, path), 'utf8'),
  })
  writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`)
  return baseline
}

function buildBaselineFromUpstreamGit(commit) {
  const tree = renamedTree(commit, 'apps/harmonyos')
  return buildHarmonyStringsBaseline({
    commit,
    readFile: (path) =>
      execFileSync('git', ['show', `${tree}:apps/harmonyos/${path}`], {
        encoding: 'utf8',
        maxBuffer: 1 << 26,
      }),
  })
}

/**
 * Verifies every upstream HarmonyOS string file against Kettu branding rules and the upstream
 * baseline so extra keys, undeclared value edits, and non-string edits fail in CI.
 */
export function checkHarmonyStrings({
  harmonyosDir = HARMONYOS,
  baseline = readBaseline(),
  expectedCommit = readUpstreamHarmonyCommit(),
  tables = TABLES,
  resources = RESOURCES,
  upstreamFiles = STRINGS,
  ownByKey = OWN_BY_KEY,
  harmonyOwnText = HARMONY_OWN_TEXT,
} = {}) {
  /** @type {string[]} */
  const errors = []
  let pendingBrandCount = 0

  if (expectedCommit && baseline.commit !== expectedCommit) {
    errors.push(
      `tools/yuyu/harmonyos-strings-baseline.json commit (${baseline.commit}) does not match tools/yuyu/upstream-bases.json (${expectedCommit}); run node tools/yuyu/harmonyos-strings.mjs --update-baseline`,
    )
  }

  const baselineFiles = baseline.files ?? {}
  const upstreamSet = new Set(upstreamFiles)
  const tableSet = new Set(tables)
  const resourceChinese = new Map(resources)

  for (const path of upstreamFiles) {
    if (!Object.hasOwn(baselineFiles, path)) {
      errors.push(
        `${path}: listed in STRINGS but missing from tools/yuyu/harmonyos-strings-baseline.json`,
      )
    }
  }
  for (const path of Object.keys(baselineFiles)) {
    if (!upstreamSet.has(path)) {
      errors.push(
        `${path}: present in tools/yuyu/harmonyos-strings-baseline.json but missing from STRINGS`,
      )
    }
  }

  // Reject Yuyu-only *Strings.{ets,ts} tables dropped directly into upstream's ets/theme/ directory.
  const themeDir = join(harmonyosDir, 'entry/src/main/ets/theme')
  if (existsSync(themeDir)) {
    for (const name of readdirSync(themeDir).sort()) {
      if (!/Strings\.e?ts$/.test(name)) continue
      const rel = `entry/src/main/ets/theme/${name}`
      if (!tableSet.has(rel)) {
        errors.push(
          `${rel}: not an upstream string table; move Yuyu-only copy to apps/harmonyos/entry/src/main/ets/yuyu/`,
        )
      }
    }
  }

  /** @type {Map<string, { from: string; to: string }>} */
  const ownTextByHash = new Map()
  for (const [from, to] of harmonyOwnText) {
    ownTextByHash.set(hash16(from), { from, to })
  }
  const usedOwnByKey = new Set()
  const usedOwnText = new Set()

  for (const path of upstreamFiles) {
    const file = join(harmonyosDir, path)
    if (!existsSync(file)) {
      errors.push(`${path}: file is missing`)
      continue
    }
    const source = readFileSync(file, 'utf8')
    const isJson = path.endsWith('.json')
    const chinese = resourceChinese.get(path) ?? false
    const branded = isJson
      ? brandResourceFile(source, chinese, path, ownByKey, harmonyOwnText)
      : brandTableFile(source, path, ownByKey, harmonyOwnText)
    pendingBrandCount += branded.changed

    const expected = baselineFiles[path]
    if (!expected) continue

    const actual = isJson ? inspectResourceFile(source, chinese) : inspectTableFile(source, path)
    for (const dup of actual.duplicates) {
      errors.push(`${path}: duplicate key ${dup}`)
    }

    const expectedEntries = expected.entries ?? {}
    const seenSlots = new Set()
    let hasKeyDiff = false

    for (const entry of actual.entries) {
      seenSlots.add(entry.slot)
      const expectedBaseHash = expectedEntries[entry.slot]
      if (expectedBaseHash === undefined) {
        hasKeyDiff = true
        errors.push(
          `${path}: extra key ${entry.slot} is not in upstream; move Yuyu-only copy to apps/harmonyos/entry/src/main/ets/yuyu/`,
        )
        continue
      }
      const ownKeyId = `${path}:${entry.lang}:${entry.key}`
      const keyed = ownByKey.get(ownKeyId)
      if (keyed !== undefined) {
        usedOwnByKey.add(ownKeyId)
        if (entry.value !== keyed) {
          errors.push(
            `${path}: ${entry.slot} does not match OWN_BY_KEY; run node tools/yuyu/harmonyos-strings.mjs`,
          )
        }
        continue
      }
      const ownText = ownTextByHash.get(expectedBaseHash)
      if (ownText !== undefined) {
        usedOwnText.add(ownText.from)
        if (entry.value !== ownText.to) {
          errors.push(
            `${path}: ${entry.slot} does not match HARMONY_OWN_TEXT; run node tools/yuyu/harmonyos-strings.mjs`,
          )
        }
        continue
      }
      if (hash16(entry.value) !== expectedBaseHash) {
        errors.push(
          `${path}: ${entry.slot} differs from upstream without an override in OWN_BY_KEY or HARMONY_OWN_TEXT in tools/yuyu/harmonyos-strings.mjs`,
        )
      }
    }

    for (const slot of Object.keys(expectedEntries)) {
      if (!seenSlots.has(slot)) {
        hasKeyDiff = true
        errors.push(`${path}: missing upstream key ${slot}`)
      }
    }

    if (!hasKeyDiff && actual.skeleton !== expected.skeleton) {
      errors.push(
        `${path}: code outside localized string values differs from upstream; move Yuyu-only code to apps/harmonyos/entry/src/main/ets/yuyu/`,
      )
    }
  }

  for (const ownKeyId of ownByKey.keys()) {
    if (!usedOwnByKey.has(ownKeyId)) {
      errors.push(`OWN_BY_KEY entry ${ownKeyId} does not match any upstream key`)
    }
  }
  for (const from of harmonyOwnText.keys()) {
    if (!usedOwnText.has(from)) {
      errors.push(
        `HARMONY_OWN_TEXT entry ${JSON.stringify(from)} does not match any upstream string`,
      )
    }
  }

  return { errors, pendingBrandCount }
}

/** Brands every HarmonyOS string table and resource file, or with `check` only counts. */
export function brandHarmonyStrings({ check = false } = {}) {
  let changed = 0
  for (const path of TABLES) {
    const file = join(HARMONYOS, path)
    const source = readFileSync(file, 'utf8')
    const result = brandTableFile(source, path)
    changed += result.changed
    if (!check && result.text !== source) writeFileSync(file, result.text)
  }
  for (const [path, chinese] of RESOURCES) {
    const file = join(HARMONYOS, path)
    const source = readFileSync(file, 'utf8')
    const result = brandResourceFile(source, chinese, path)
    changed += result.changed
    if (!check && result.text !== source) writeFileSync(file, result.text)
  }
  return changed
}

const isMain =
  Boolean(process.argv[1]) &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))

if (isMain) {
  const args = new Set(process.argv.slice(2))
  if (args.has('--update-baseline')) {
    const commit = readUpstreamHarmonyCommit()
    const baseline = buildBaselineFromUpstreamGit(commit)
    writeFileSync(BASELINE_PATH, `${JSON.stringify(baseline, null, 2)}\n`)
    console.log(
      `Updated ${BASELINE_PATH} from upstream ${commit.slice(0, 12)} (${Object.keys(baseline.files).length} files).`,
    )
  } else if (args.has('--check')) {
    const { errors, pendingBrandCount } = checkHarmonyStrings()
    if (args.has('--verify-upstream')) {
      const commit = readUpstreamHarmonyCommit()
      const expected = `${JSON.stringify(buildBaselineFromUpstreamGit(commit), null, 2)}\n`
      const actual = readFileSync(BASELINE_PATH, 'utf8')
      if (actual !== expected) {
        errors.push(
          `tools/yuyu/harmonyos-strings-baseline.json does not match upstream ${commit}; run node tools/yuyu/harmonyos-strings.mjs --update-baseline`,
        )
      }
    }
    if (pendingBrandCount) {
      console.error(
        `${pendingBrandCount} strings in the HarmonyOS app still need branding: run node tools/yuyu/harmonyos-strings.mjs`,
      )
    }
    for (const error of errors) console.error(error)
    if (pendingBrandCount || errors.length) process.exit(1)
    console.log('The HarmonyOS strings say Yuyu Code and match the upstream baseline.')
  } else {
    const changed = brandHarmonyStrings({ check: false })
    console.log(`Branded ${changed} strings in the HarmonyOS app.`)
  }
}
