#!/usr/bin/env node
// Writes Yuyu Code into the HarmonyOS app's text where upstream's says Kettu, by the rules
// ios-strings.mjs applies to the iOS app's catalogs: Kettu as a word of its own becomes Yuyu Code,
// or its localized name in Chinese, Kettu's site, contact address, relay and repository become ours, and so
// do the relay's program and the daemon's command (`yuyu pair` for `kettu pair`).
//
// Most of the text lives in bilingual TypeScript tables under entry/src/main/ets/theme/*Strings.ets,
// plus the four HarmonyOS element/string.json resource files.
//
// These files are upstream's with this run over them: sync-upstream.mjs takes upstream's on every
// sync and runs it again, so a change belongs in these rules, not in the files.
//
//   node tools/yuyu/harmonyos-strings.mjs           # write them
//   node tools/yuyu/harmonyos-strings.mjs --check   # exit 1 while one still says Kettu

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { brand } from './ios-strings.mjs'

export const HARMONYOS = fileURLToPath(new URL('../../apps/harmonyos/', import.meta.url))

const RESOURCES = [
  ['AppScope/resources/base/element/string.json', false],
  ['AppScope/resources/zh_CN/element/string.json', true],
  ['entry/src/main/resources/base/element/string.json', false],
  ['entry/src/main/resources/zh_CN/element/string.json', true],
]

const TABLES = [
  'entry/src/main/ets/theme/ArtifactStrings.ets',
  'entry/src/main/ets/theme/BotStrings.ets',
  'entry/src/main/ets/theme/BotV2Strings.ets',
  'entry/src/main/ets/theme/GitFilesStrings.ets',
  'entry/src/main/ets/theme/HomeNewSessionStrings.ets',
  'entry/src/main/ets/theme/HostAdminStrings.ets',
  'entry/src/main/ets/theme/MarketplaceStrings.ets',
  'entry/src/main/ets/theme/McpStrings.ets',
  'entry/src/main/ets/theme/OverviewStrings.ets',
  'entry/src/main/ets/theme/ProjectStrings.ets',
  'entry/src/main/ets/theme/ProvidersThemesStrings.ets',
  'entry/src/main/ets/theme/RelayComboStrings.ets',
  'entry/src/main/ets/theme/RemoteDesktopStrings.ets',
  'entry/src/main/ets/theme/RequestStrings.ets',
  'entry/src/main/ets/theme/RoutineStrings.ets',
  'entry/src/main/ets/theme/SessionStrings.ets',
  'entry/src/main/ets/theme/SshSessionStrings.ets',
  'entry/src/main/ets/theme/Strings.ets',
  'entry/src/main/ets/theme/SystemTabletStrings.ets',
  'entry/src/main/ets/theme/TerminalDevicesStrings.ets',
  'entry/src/main/ets/theme/UsageFilterStrings.ets',
  'entry/src/main/ets/theme/WorkbenchSwarmStrings.ets',
  'entry/src/main/ets/theme/WorkflowStrings.ets',
]

/** The files of upstream's text, under apps/harmonyos. */
export const STRINGS = [...TABLES, ...RESOURCES.map(([path]) => path)]

const HARMONY_ADDRESSES = [
  [/\bKettuAI\/harmonyos\b/g, 'yuyu-works/yuyu-code'],
  [/(?<![\w.@-])relay\.kettu\.sh\b/g, 'yuyu-code-relay.anzhiyu.com'],
  [/(?<![\w.@-])kettu\.page\b/g, 'yuyu-code-pages.anzhiyu.com'],
  [/\bkettu:\/\/relay\b/g, 'yuyu://relay'],
  [/\bkettu\/\{slug\}/g, 'yuyu/{slug}'],
]

// Whole-string overrides specific to HarmonyOS copy (our fish icon and Help FAQ answers, which
// share answerEn/answerZh keys across entries).
const HARMONY_OWN_TEXT = new Map([
  ['Origami Fox', 'Origami Fish'],
  ['折纸狐', '折纸白鱼'],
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
    'Picks the fastest official relay region automatically',
  ],
  ['entry/src/main/ets/theme/Strings.ets:zh:connPickerAutoNote', '自动选择延迟最低的官方中继节点'],
  [
    'entry/src/main/ets/theme/Strings.ets:en:connPickerFooter',
    'Applies to the official relay only. Per-computer own relay preferences live in each computer’s details.',
  ],
  ['entry/src/main/ets/theme/Strings.ets:en:raOfficialRelayTitle', 'Official relay'],
  ['entry/src/main/ets/theme/ProvidersThemesStrings.ets:en:remoteOfficialRelay', 'Official relay'],
  ['entry/src/main/ets/theme/ProvidersThemesStrings.ets:zh:remoteOfficialRelay', '官方中继'],
  [
    'entry/src/main/ets/theme/ProvidersThemesStrings.ets:en:remoteGuardDisableRelay',
    'This phone is currently connected through the official relay (or has no other enabled transport). Turning it off may disconnect you.',
  ],
  [
    'entry/src/main/ets/theme/ProvidersThemesStrings.ets:zh:remoteGuardDisableRelay',
    '当前手机正通过官方中继连接（或无其他可用通道），关闭后可能会断连。',
  ],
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
  ['entry/src/main/ets/theme/BotV2Strings.ets:zh:handlePlaceholder', '标识名'],
  [
    'entry/src/main/ets/theme/BotV2Strings.ets:zh:roleDeliveryFooter',
    '如需让 {name} 自动推送、提 PR 或合并，请在 ROLE.md 中写明 # Delivery 规则。',
  ],
  ['entry/src/main/ets/theme/BotV2Strings.ets:zh:folderPathPlaceholder', '/文件夹绝对路径'],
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
  ['entry/src/main/ets/theme/Strings.ets:zh:ovModeFlow', '流程'],
  ['entry/src/main/ets/theme/Strings.ets:zh:ovModeTimeline', '时间线'],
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
  ['officialBadgePro', 'Dedicated', '专属'],
  ['officialDescPro', 'Dedicated relay nodes', '专属中继节点'],
  ['officialDescFreeLocked', 'Unavailable for this account.', '此账号暂不可用。'],
  [
    'officialDescSignedOut',
    'Sign in to a Yuyu Code account on this host to enable the official relay.',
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

function brandValue(text, chinese, path = '', key = '') {
  const keyed = OWN_BY_KEY.get(`${path}:${chinese ? 'zh' : 'en'}:${key}`)
  if (keyed !== undefined) return keyed
  const addressed = HARMONY_ADDRESSES.reduce(
    (result, [pattern, ours]) => result.replace(pattern, ours),
    text,
  )
  const branded = brand(addressed, chinese)
  return HARMONY_OWN_TEXT.get(branded) ?? branded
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
  if (/^(?:EN|OVERVIEW_EN)(?:_|$)/.test(name)) return 'en'
  if (/^(?:ZH|OVERVIEW_ZH)(?:_|$)/.test(name)) return 'zh'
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

/** Rewrites every localized string literal inside one declaration body. */
function brandBlock(block, mode, path) {
  let out = ''
  let i = 0
  let currentKey = ''
  let changed = 0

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
        const decoded = unescapeJsString(raw)
        const next = brandValue(decoded, chinese, path, currentKey)
        if (next !== decoded) changed++
        out += `${quote}${escapeJsString(next, quote)}${quote}`
      } else {
        out += block.slice(i, end + 1)
      }
      i = end + 1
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

  return { text: out, changed }
}

function brandTableFile(source, path) {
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
    const branded = brandBlock(source.slice(openIdx, endIdx), mode, path)
    out += branded.text
    changed += branded.changed
    cursor = endIdx
    DECL.lastIndex = endIdx
  }
  out += source.slice(cursor)
  // Sync restores this entire table, including the upstream preset label function.
  if (path.endsWith('/BotStrings.ets') && !out.includes('return yuyuMonsterLabel(')) {
    const label = /^(export function botPresetShortLabel\([^\n]+\{)[\s\S]*?^}/m
    if (!label.test(out)) throw new Error('Missing botPresetShortLabel in ' + path)
    out = out
      .replace(/^import type /m, "import { yuyuMonsterLabel } from '@yuyu/kit';\nimport type ")
      .replace(label, "$1\n  return yuyuMonsterLabel(preset, lang === 'zh-CN');\n}")
    changed++
  }
  return { text: out, changed }
}

function brandResourceFile(source, chinese, path) {
  const data = JSON.parse(source)
  let changed = 0
  for (const item of data.string ?? []) {
    if (typeof item.value !== 'string') continue
    const next = brandValue(item.value, chinese, path, item.name ?? '')
    if (next !== item.value) {
      item.value = next
      changed++
    }
  }
  const trailing = source.endsWith('\n') ? '\n' : ''
  return { text: `${JSON.stringify(data, null, 2)}${trailing}`, changed }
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const check = process.argv.includes('--check')
  const changed = brandHarmonyStrings({ check })
  if (check && changed) {
    console.error(
      `${changed} strings in the HarmonyOS app still say Kettu: run node tools/yuyu/harmonyos-strings.mjs`,
    )
    process.exit(1)
  }
  console.log(
    check
      ? 'The HarmonyOS strings say Yuyu Code.'
      : `Branded ${changed} strings in the HarmonyOS app.`,
  )
}
