#!/usr/bin/env node
// Writes Yuyu Code into the iOS app's string catalogs where upstream's text says Kettu, by the
// rules src/shared/yuyu/brand-text.ts applies to the desktop's language packs: Kettu as a word of
// its own becomes Yuyu Code, or 鱼鱼 Code in Chinese, Kettu's site, contact address and
// repository become ours, and so do the relay's program, the daemon's command (`yuyu pair` for
// `kettu pair`) and the app's folder in the home folder (brandCommand's rules for them), while
// links, joined names, paths and header names keep theirs. A few whole texts say something else
// (OWN_TEXT). Where an English key says either, English gets a value of its own. The Chinese we
// word or translate ourselves is in ios-strings.json, by catalog and key.
//
// The catalogs are upstream's with this run over them: sync-upstream.mjs takes upstream's on every
// sync and runs it again, so a change belongs in these rules or in ios-strings.json, not in the
// catalogs. Our own text is in YuyuCode/Resources/Yuyu.xcstrings, which this leaves alone.
//
//   node tools/yuyu/ios-strings.mjs           # write them
//   node tools/yuyu/ios-strings.mjs --check   # exit 1 while one says Kettu or lacks our Chinese,
//                                             # a routine uses a retired key, or symbols clash

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const IOS = fileURLToPath(new URL('../../apps/ios/', import.meta.url))

/** The catalogs of upstream's text, under apps/ios. */
export const CATALOGS = [
  'YuyuCode/Resources/Localizable.xcstrings',
  'YuyuWidgets/Localizable.xcstrings',
  'YuyuShare/Localizable.xcstrings',
  'Packages/YuyuKit/Sources/YuyuKit/Resources/Localizable.xcstrings',
]

// Chinese that always replaces upstream's, or stands where upstream has none or no entry at all.
const OWN_ZH = JSON.parse(readFileSync(new URL('ios-strings.json', import.meta.url), 'utf8'))

// The iOS publishing flow has untranslated keys upstream. Fill only the missing Chinese
// localizations so a later upstream translation takes precedence on sync.
const MARKET_ZH = new Map([
  ['Your page', '你的'],
  ['Your page, %@', '你的，%@'],
  ["Couldn't read your page: %@", '无法读取你的页面，%@'],
  ['Choose your publisher handle on your first publish', '首次发布时设置发布者名称'],
  ['View public page', '查看公开主页'],
  ['Listings', '作品'],
  ['Since %@', '%@ 加入'],
  ["Couldn't load listings: %@", '无法加载作品，%@'],
  ['Nothing public listed here yet.', '暂时没有公开作品。'],
  ['In Kettu', '在鱼鱼 Code 中'],
  ['Prompt instructions only', '仅包含提示词'],
  ['No sign-in needed', '无需登录'],
  ['When agents use it', '何时使用'],
  ['Runs automatically through all steps', '自动执行所有步骤'],
  ['Pauses for your review at %@', '在 %@ 暂停，等你审核'],
  [
    'Appears in the Workflow menu when starting a new task on %@.',
    '在 %@ 上新建任务时，可以从工作流菜单中选择。',
  ],
  ['Runs a plugin script on %@', '在 %@ 上运行插件脚本'],
  ['No background script', '没有后台脚本'],
  [
    "You'll review its exact permissions before anything is installed.",
    '安装前，你可以查看并确认具体权限。',
  ],
  ["This version wasn't approved.", '这个版本未通过审核。'],
  ["it wasn't approved", '未通过审核'],
  ['In review and not listed publicly yet.', '审核中，暂未公开上架。'],
  [
    'Fix the review feedback for %@ %@ (%@) and publish an updated version to the Kettu Marketplace.',
    '请根据审核意见（%3$@）修改 %1$@ %2$@，并将新版本发布到鱼鱼 Code 市场。',
  ],
  ['Fix in a session', '在会话中修复'],
  ['Checks failed for this draft.', '这份草稿未通过检查。'],
  ['A new version is ready', '新版本已准备好'],
  [
    'Fix the check issue in %@ (%@) and publish it to the Kettu Marketplace.',
    '请修复 %1$@ 的检查问题（%2$@），然后发布到鱼鱼 Code 市场。',
  ],
  ['No listings yet', '还没有作品'],
  ['Your listings', '你的作品'],
  ['Only you', '仅自己'],
  [
    'Choose a folder with plugin.json, SKILL.md, workflow.yaml, server.json, or theme.json.',
    '请选择包含 plugin.json、SKILL.md、workflow.yaml、server.json 或 theme.json 的文件夹。',
  ],
  ['Choose a folder on %@…', '选择 %@ 上的文件夹…'],
  ['Other ways', '其他方式'],
  [
    'Kettu checks a folder containing SKILL.md, plugin.json, workflow.yaml, server.json, or theme.json before uploading anything.',
    '上传前，鱼鱼 Code 会检查包含 SKILL.md、plugin.json、workflow.yaml、server.json 或 theme.json 的文件夹。',
  ],
  ["Couldn't check this folder", '无法检查这个文件夹'],
  ['Release notes (optional)', '更新说明（选填）'],
  ['What it does, in one line', '用一句话说明用途'],
  ['Public in Discover after a quick review', '审核通过后在「发现」中公开展示'],
  ['Private to computers signed in to your account', '仅登录你账号的电脑可见'],
  ['Who can find it', '谁能看到'],
  ['Publisher handle', '发布者名称'],
  ['Shown on your listings and public publisher page.', '显示在你的作品和公开主页上。'],
  ['Manifest (%@)', '清单（%@）'],
  ['No secrets detected in checked files', '检查的文件中未发现密钥'],
  [
    'No publishable SKILL.md, plugin.json, workflow.yaml, server.json, or theme.json was found in this folder.',
    '这个文件夹中没有可发布的 SKILL.md、plugin.json、workflow.yaml、server.json 或 theme.json。',
  ],
  [
    "Usually reviewed within a day. You'll see the result on your page.",
    '审核结果会显示在「你的」页面。',
  ],
  [
    'Private listings publish immediately for your computers.',
    '私有作品发布后，你的电脑即可使用。',
  ],
  ['Sent %@ for review', '已提交 %@ 等待审核'],
  ['Published %@', '已发布 %@'],
  [
    'Usually reviewed within a day. You can track status anytime on Your page.',
    '你可以随时在「你的」页面查看审核进度。',
  ],
  ['Version %@ is now live on your page.', '版本 %@ 已在你的页面上架。'],
  ['View on your page', '在「你的」页面查看'],
  [
    'Fix the publishing issues in %@ so it passes Kettu Marketplace checks.',
    '请修复 %@ 的发布问题，让它通过鱼鱼 Code 市场的检查。',
  ],
  ['Fix these publishing check issues in %@: %@', '请修复 %1$@ 的这些发布检查问题。%2$@'],
])

// Some SwiftUI keys have no catalog entry upstream. Without an English override
// SwiftUI displays the key itself. Let upstream supply each entry once it exists.
const MISSING_APP_KEYS = [
  '%@ is signed out of Kettu.',
  'A Kettu plugin works on every agent you run. Add one from GitHub or a folder with +.',
  'Built into Kettu',
  "Couldn't update Kettu's server",
  'Fix the check issue in %@ (%@) and publish it to the Kettu Marketplace.',
  'Fix the publishing issues in %@ so it passes Kettu Marketplace checks.',
  'Fix the review feedback for %@ %@ (%@) and publish an updated version to the Kettu Marketplace.',
  'Gives your agents access to Kettu artifacts, sessions, workflows, browser and devices.',
  'Imported ^[%lld item](inflect: true) into Kettu.',
  'In Kettu',
  'Kettu already keeps a skill named %@. Replace it or import under a new name?',
  'Kettu checks a folder containing SKILL.md, plugin.json, workflow.yaml, server.json, or theme.json before uploading anything.',
  'Kettu checks again as you go. You can already see and touch the screen; until the runner is signed, %@ can’t read it.',
  'Kettu checks manifests, file paths and accidental secrets before uploading.',
  'Kettu copies these into its own library on %@ so all your agents can share them. Original agent files stay untouched.',
  'Kettu lists these read-only. Manage them inside the agent that owns them.',
  'Kettu MCP (%lld tools)',
  'Kettu MCP server',
  'Kettu MCP server & built-in skills',
  'Kettu plugin folder',
  'Name already exists in Kettu',
  "Share Kettu's MCP servers with CLI agents and desktop apps on %@.",
  'Share what you make with Kettu',
  'This removes "%@" from %@. This %@ will switch back to Kettu.',
  'Update Kettu on the host to download this file.',
  "You don't need an account to browse or install. Sign in to Kettu on %@ to publish your own skills, plugins, MCP servers, or workflows.",
]

// Both mobile catalogs name the desktop setting in the update failure hint.
export function updateProxyHint(text) {
  return text
    .replace(
      /(Check Advanced › )Proxy(?= on %@ if the network is the problem\.)/g,
      '$1Network proxy',
    )
    .replace(/(%@ 上的 高级 › )代理(?=。)/g, '$1网络代理')
}

// Android also imports these old pairing prompts from the iOS catalog.
export const OLD_DEVICE_LIMIT_KEYS = [
  'Your Kettu account has reached its signed-in device limit. Sign out an unused device or upgrade your plan to add this host.',
  'Your plan allows up to %lld signed-in devices (%lld used). Sign out an unused device or upgrade your plan to add this host.',
]

export const OLD_ROUTINE_LIMIT_KEYS = [
  'A run asks you before anything else. It stops at the time limit, not counting the time it waits for you.',
  'What its runs may do without asking. A run stops at the time limit, not counting the time it waits for you.',
  'A run is already going. Runs due meanwhile are skipped, and the time it waits doesn’t count toward its time limit.',
]

export const OLD_HEATMAP_GRAY_KEYS = [
  'days outside %@ are gray',
  'days outside the last %lld days are gray',
  'days outside today are gray',
]

// Remove superseded keys from the main app catalog on sync.
const STALE_APP_KEYS = [
  ...OLD_DEVICE_LIMIT_KEYS,
  ...OLD_ROUTINE_LIMIT_KEYS,
  ...OLD_HEATMAP_GRAY_KEYS,
  "Ask before anything that isn't only reading",
  'Each time still asks you',
  'Kettu checks a folder containing SKILL.md, plugin.json, workflow.yaml, or server.json before uploading anything.',
  // The desktop says model provider now, so the model menu has its own text in the Yuyu table.
  'Official models are turned off and no Model API is enabled. Enable one in Agent Settings on your computer.',
]

// Preserve translations for older Bot settings without presenting obsolete permission guidance.
const RETIRED_BOT_KEYS = [
  'Direct chats start at this default permission level; dispatched project work stays within Access.',
  'New chats of your own start at this level. Project work never goes beyond what you granted.',
]

// What macOS calls the permission to control the computer, by version, as mac-permissions.ts has it
// for the desktop. A phone does not say which version a computer runs, so it gives every name.
export const MAC_CONTROL = {
  en: 'Accessibility (macOS 27: Device Control and Data Access; 27.3 and later: System & App Protection Override)',
  zh: '辅助功能（macOS 27 叫设备控制和数据访问，27.3 起叫系统与App保护覆盖）',
}
export const MAC_SCREEN = { en: 'Screen & System Audio Recording', zh: '录屏与系统录音' }

/**
 * Upstream's keys about the two permissions, with our English and Chinese, for iOS and Android.
 * macOS lists the app under them, and not Remote Desktop's helper.
 */
export const MAC_PERMISSION_TEXT = [
  [
    'Lets Kettu read apps’ windows and click and type in them.',
    `Lets Yuyu Code read apps’ windows and click and type in them. In System Settings: ${MAC_CONTROL.en}.`,
    `让鱼鱼 Code 读取应用的窗口，并在里面点击和输入。系统设置里的名称：${MAC_CONTROL.zh}。`,
  ],
  [
    'Allow Kettu Remote Desktop to capture the screen on %@.',
    `Allow Yuyu Code to capture the screen on %@. In System Settings: ${MAC_SCREEN.en}.`,
    `允许鱼鱼 Code 在 %@ 上采集屏幕画面。系统设置里的名称：${MAC_SCREEN.zh}。`,
  ],
  [
    'Allow Kettu Remote Desktop to move the pointer and type on %@.',
    `Allow Yuyu Code to move the pointer and type on %@. In System Settings: ${MAC_CONTROL.en}.`,
    `允许鱼鱼 Code 在 %@ 上移动光标与输入内容。系统设置里的名称：${MAC_CONTROL.zh}。`,
  ],
  ['Allow Accessibility', `Allow ${MAC_CONTROL.en}`, `允许${MAC_CONTROL.zh}`],
  ['Allow Screen Recording', `Allow ${MAC_SCREEN.en}`, `允许${MAC_SCREEN.zh}`],
  [
    'Grant screen and input permissions locally on %@.',
    'Grant screen and input permissions locally on %@.',
    '请在 %@ 上本地授予录屏和控制电脑的权限。',
  ],
  [
    'Screen Recording or Accessibility permission was revoked on %@.',
    'Permission to record the screen or control the computer was revoked on %@.',
    '%@ 上的录屏或控制电脑权限已被撤销。',
  ],
]

export const DEVICE_LIMIT_RETRY = {
  en: 'Your account has reached its signed-in device limit. Sign out a device you no longer use on code.anzhiyu.com, then try again.',
  zh: '你的鱼鱼 Code 账号登录的设备已满。请先在 code.anzhiyu.com 移除一台不用的设备，然后重试。',
}

// Only the account screen uses "Subscription plan" on iOS. Android uses it for providers.
export const MOBILE_ACCOUNT_TEXT = [
  [
    'Requires Kettu Pro. Supports Remote Desktop video streaming.',
    'Requires Yuyu Code Pro. Supports Remote Desktop video streaming.',
    '需要鱼鱼 Code Pro，支持远程桌面视频流。',
  ],
  [
    'Your Kettu account, its plan and where it is signed in',
    'Your Yuyu Code account, limits and signed-in devices',
    '你的鱼鱼 Code 账号、额度和登录的设备',
  ],
  [
    "Your plan's devices are all signed in. Sign one out on kettu.sh, then sign in again.",
    'Your account has reached its signed-in device limit. Sign out a device you no longer use on code.anzhiyu.com, then sign in again.',
    '你的鱼鱼 Code 账号登录的设备已满。请先在 code.anzhiyu.com 移除一台不用的设备，再重新登录。',
  ],
  [
    "Your plan's devices are all signed in. Sign one out on kettu.sh, then try again.",
    DEVICE_LIMIT_RETRY.en,
    DEVICE_LIMIT_RETRY.zh,
  ],
]
// Computer-side credential storage and host jargon shared by iOS and Android catalogs.
// iPhone's own Keychain strings stay untouched on iOS and are overridden separately on Android.
export const COMPUTER_STORAGE_TEXT = [
  [
    '%@ has no keychain, so passwords and keys sit in a plain file.',
    '%@ has no secure storage, so passwords and keys sit in a plain file.',
    '%@ 没有系统安全存储，密码和密钥保存在普通文件里。',
  ],
  [
    "API keys are encrypted in %@'s system keychain and never leave the computer in read requests.",
    'API keys are encrypted in the system’s secure storage on %@ and never leave the computer in read requests.',
    'API 密钥加密保存在 %@ 的系统安全存储中，读取配置时绝不会离开电脑。',
  ],
  [
    'Credentials on %@ are stored without system keychain encryption.',
    'Credentials on %@ are stored without secure storage encryption.',
    '%@ 上的凭据未使用系统安全存储加密保存。',
  ],
  [
    "Encrypted in %@'s keychain.",
    'Encrypted in the system’s secure storage on %@.',
    '加密保存在 %@ 的系统安全存储中。',
  ],
  [
    'Every backup is encrypted, its key kept in the keychain.',
    'Every backup is encrypted, its key kept in the system’s secure storage.',
    '所有备份都加密，密钥存在系统安全存储里。',
  ],
  [
    'Goes to %@’s keychain over the encrypted channel. This %@ keeps nothing, and it is never shown again.',
    'Goes to the system’s secure storage on %@ over the encrypted channel. This %@ keeps nothing, and it is never shown again.',
    '会通过加密通道存进 %1$@ 的系统安全存储。这台 %2$@ 不保留任何内容，之后也不会再显示。',
  ],
  [
    'Hard-coded keys move to the keychain',
    'Hard-coded keys move to secure storage',
    '写死的密钥会移进系统安全存储',
  ],
  ['Its key moves into the keychain', 'Its key moves into secure storage', '密钥移进系统安全存储'],
  [
    'Its keys go to %@ over the encrypted channel and stay in its keychain, never on this iPhone.',
    'Its keys go to %@ over the encrypted channel and stay in its secure storage, never on this iPhone.',
    '密钥经加密通道发到 %@，只存在它的系统安全存储里，不留在这台 iPhone 上。',
  ],
  ["Kept in %@'s keychain", "Kept in %@'s secure storage", '存在 %@ 的系统安全存储里'],
  [
    "Kept in %@'s keychain. Agents never see it.",
    'Kept in the system’s secure storage on %@. Agents never see it.',
    '保存在 %@ 的系统安全存储里，智能体看不到。',
  ],
  [
    "Kept in %@'s keychain. Agents never see them.",
    'Kept in the system’s secure storage on %@. Agents never see them.',
    '保存在 %@ 的系统安全存储里，智能体看不到。',
  ],
  [
    "Kept in %@'s keychain. Not stored on this iPhone.",
    'Kept in the system’s secure storage on %@. Not stored on this iPhone.',
    '存在 %@ 的系统安全存储里，不存在这台 iPhone 上。',
  ],
  [
    "Kept in %@'s keychain. This %@ keeps no copy.",
    'Kept in the system’s secure storage on %@. This %@ keeps no copy.',
    '保存在 %1$@ 的系统安全存储里，这台 %2$@ 不留副本。',
  ],
  [
    'Kept in the computer’s keychain, not on this %@.',
    'Kept in the computer’s secure storage, not on this %@.',
    '存在电脑的系统安全存储里，不存在这台 %@ 上。',
  ],
  [
    'Kept in the keychain of each computer you choose, not on this %@.',
    'Kept in the secure storage of each computer you choose, not on this %@.',
    '存在所选每台电脑的系统安全存储里，不存在这台 %@ 上。',
  ],
  ['Keychain isolated', 'Secure storage isolated', '系统安全存储隔离'],
  [
    "Keys stay in %@'s keychain.",
    'Keys stay in the system’s secure storage on %@.',
    '密钥只保存在 %@ 的系统安全存储里。',
  ],
  [
    "Private keys and passwords are encrypted in %@'s system keychain and never leave it.",
    'Private keys and passwords are encrypted in the system’s secure storage on %@ and never leave it.',
    '私钥和密码加密保存在 %@ 的系统安全存储中，绝不离开电脑。',
  ],
  [
    "Private keys and passwords stay encrypted in %@'s keychain.",
    'Private keys and passwords stay encrypted in the system’s secure storage on %@.',
    '私钥与密码均加密保存在 %@ 的系统安全存储中。',
  ],
  [
    'Sent directly to %@ over the encrypted channel and stored in its keychain.',
    'Sent directly to %@ over the encrypted channel and stored in its secure storage.',
    '经加密通道直接发送至 %@ 并保存在其系统安全存储中。',
  ],
  [
    'Sent to %@ over the encrypted channel and kept in its keychain. Leave a field empty to keep what is there.',
    'Sent to %@ over the encrypted channel and kept in its secure storage. Leave a field empty to keep what is there.',
    '经加密通道发到 %@，存在它的系统安全存储里。留空的项保持原样。',
  ],
  [
    'Sent to %@ over the encrypted channel and kept in its keychain. Not kept on this iPhone, and not shown again.',
    'Sent to %@ over the encrypted channel and kept in its secure storage. Not kept on this iPhone, and not shown again.',
    '经加密通道发到 %@，存在它的系统安全存储里。不存在这台 iPhone 上，也不会再显示。',
  ],
  [
    'Sent to %@ over the encrypted channel and kept in its keychain. This %@ keeps nothing, and the value is never shown again.',
    'Sent to %@ over the encrypted channel and kept in its secure storage. This %@ keeps nothing, and the value is never shown again.',
    '通过加密通道发给 %1$@，保存在它的系统安全存储里。这台 %2$@ 不保存任何内容，这个值之后不会再显示。',
  ],
  ['Set · in the keychain', 'Set · in secure storage', '已设置 · 在系统安全存储里'],
  [
    "Stored in %@'s keychain. Not kept on this iPhone.",
    'Stored in the system’s secure storage on %@. Not kept on this iPhone.',
    '存在 %@ 的系统安全存储里，不留在这台 iPhone 上。',
  ],
  [
    'This command runs with your permissions. Its keys go to %@ over the encrypted channel and stay in its keychain, never on this iPhone.',
    'This command runs with your permissions. Its keys go to %@ over the encrypted channel and stay in its secure storage, never on this iPhone.',
    '这个命令以你的权限运行。密钥经加密通道发到 %@，只存在它的系统安全存储里，不留在这台 iPhone 上。',
  ],
  [
    'This system has no keyring, so the token is stored without the system’s encryption.',
    'This computer has no secure storage, so the token is stored without the system’s encryption.',
    '这台电脑没有系统安全存储，token 会以不加密的方式保存。',
  ],
  [
    'Tokens and keys stay in the keychain',
    'Tokens and keys stay in secure storage',
    '令牌和密钥都留在系统安全存储里',
  ],
  ['Host location', 'Computer', '所在电脑'],
  [
    'Only the owner of this host can change these from here, unless they let paired devices use its terminal.',
    'Only the owner of this computer can change these from here, unless they let paired devices use its terminal.',
    '只有这台电脑的主人能在这里改这些设置，除非主人允许已配对的设备使用终端。',
  ],
  [
    'The plugin host isn’t running on %@.',
    'The plugin service isn’t running on %@.',
    '%@ 上的插件服务未运行。',
  ],
]
const IOS_APP_TEXT = [
  ...MAC_PERMISSION_TEXT,
  ...MOBILE_ACCOUNT_TEXT,
  ...COMPUTER_STORAGE_TEXT,
  // Android adds every key from COMPUTER_STORAGE_TEXT, but only iOS has these two prompts.
  [
    'Kept in the keychain of %@. [Create one at Manus](https://manus.im/app#settings/developers)',
    'Kept in the system’s secure storage on %@. [Create one at Manus](https://manus.im/app#settings/developers)',
    '保存在 %@ 的系统安全存储里。[去 Manus 生成一个](https://manus.im/app#settings/developers)',
  ],
  [
    'With the key you made, kept in the keychain of %@',
    'With the key you made, kept in the system’s secure storage on %@',
    '用你生成的密钥，存在 %@ 的系统安全存储里',
  ],
]

function englishPlural(one, other) {
  const form = (value) => ({ stringUnit: { state: 'translated', value } })
  return { variations: { plural: { one: form(one), other: form(other) } } }
}

function englishSubstitution(value, argNum, one, other) {
  return {
    stringUnit: { state: 'translated', value },
    substitutions: {
      n: { argNum, formatSpecifier: 'lld', ...englishPlural(one, other) },
    },
  }
}

// iOS-specific English overrides that stay separate from `brand()` (shared with Android/HarmonyOS).
const OWN_IOS_EN = new Map([
  [
    'Agents can type passwords and codes from you or the project without asking again, and what they type goes through their model provider.',
    'Let agents type provided passwords and codes without asking again; typed input passes through their model provider.',
  ],
  ['%lld needs you', englishPlural('%lld needs you', '%lld need you')],
  ['Subscription plan', 'Account limits'],
  ['Run now · %@', 'By hand · %@'],
  ['Sent by %@ · Run now', 'Sent by %@ · By hand'],
  ['No runs yet. Run now tries it.', 'No runs yet. Tap “Run now” to try it.'],
  ['When a turn or a Routine fails', 'When a turn or a routine fails'],
  [
    'A run finishes, or Routines pause near a plan limit',
    'A run ended, or routines are on hold near a plan limit',
  ],
  [
    'Routines run on your computers while Kettu is open there. A routine pauses when its agent is within 10% of a plan limit.',
    'Routines run on your computers while Yuyu Code is open there. They go on hold when less than 10% of the agent’s plan limit remains and resume when it resets.',
  ],
  [
    'At 0% left, sessions on this account wait for the window to reset; you can switch one to another agent and carry on. Routines pause before then and run after it.',
    'At 0% left, sessions on this account wait for the window to reset; you can switch one to another agent and carry on. Routines go on hold before then and resume when it resets.',
  ],
  [
    'At 100%, sessions on this account wait for the window to reset; you can switch one to another agent and carry on. Routines pause before then and run after it.',
    'At 100%, sessions on this account wait for the window to reset; you can switch one to another agent and carry on. Routines go on hold before then and resume when it resets.',
  ],
  ['Paused · plan limit reached', 'On hold · Plan limit reached'],
  ['Paused · near plan limit', 'On hold · Near the plan limit'],
  ['Paused near plan limit', 'On hold near the plan limit'],
  [
    'Skipped %lld times · Paused near plan limit',
    englishPlural(
      'Skipped %lld time · On hold near the plan limit',
      'Skipped %lld times · On hold near the plan limit',
    ),
  ],
  ['It is off, so nothing runs.', 'This routine is off and won’t run on schedule.'],
  ['Routines paused', 'Routines on hold'],
  ['Routines paused near a plan limit', 'Routines on hold near a plan limit'],
  [
    'Failed turns, paused routines, and reached plan limits',
    'Failed turns, routines on hold, and reached plan limits',
  ],
  ['It hasn’t run yet. Run now tries it.', 'No runs yet. Tap “Run now” to try it.'],
  ['Paused near the plan limit', 'On hold near the plan limit'],
  ['Paused near the plan limit until %@', 'On hold until %@ · Near the plan limit'],
  ['Run by you · %@', 'By hand · %@'],
  ['%lldh (compact)', '%lldh'],
  ['Official Relay (Pro)', 'Official Relay'],
  [
    'Prefers Official Relay (Pro) on this %@ and falls back automatically if unavailable.',
    'Prefers the official relay on this %@ and falls back automatically if unavailable.',
  ],
  ['As kettu:%@', 'As yuyu:%@'],
  [
    "As kettu:%@. Kettu keeps a copy, so a change in the folder needs Update on the skill's page.",
    "As yuyu:%@. Yuyu Code keeps a copy, so a change in the folder needs Update on the skill's page.",
  ],
  [
    'This computer needs Kettu 0.1.109 or later to change this.',
    'This computer needs Yuyu Code 0.2.18 or later to change this.',
  ],
  ['%lld failures in a row', englishPlural('%lld failure in a row', '%lld failures in a row')],
  [
    'Only the first %lld of %lld items are shown.',
    englishSubstitution(
      'Only the first %1$lld of %#@n@ shown.',
      2,
      '%arg item is',
      '%arg items are',
    ),
  ],
  ...IOS_APP_TEXT.filter(([key, en]) => en !== key).map(([key, en]) => [key, en]),
])

// brand-text.ts's rules, with the addresses of brand.ts and the relay's program.
const WORD = /(?<![\w/\\@#.-])Kettu(?![\w/\\]|-[A-Z])/g
const AFTER_HAN = /([\p{Script=Han}\u3000-\u303f\uff00-\uffef])[ \u00a0]+Kettu(?![\w/\\]|-[A-Z])/gu
const ADDRESSES = [
  [/\bhello@kettu\.sh\b/g, 'yu@anzhiyu.com'],
  [
    /\bgithub\.com\/KettuAI\/relay\/blob\/main\/docs\//g,
    'github.com/yuyu-works/yuyu-code/blob/main/services/relay/docs/',
  ],
  [/\bKettuAI\/ios\b/g, 'yuyu-works/yuyu-code'],
  [/\bKettuAI\/Kettu\b/g, 'yuyu-works/yuyu-code'],
  [/(?<![\w.@-])connectors\.kettu\.sh\b/g, 'yuyu-code-connectors.anzhiyu.com'],
  [/(?<![\w.@-])marketplace\.kettu\.sh\b/g, 'code.anzhiyu.com/marketplace'],
  [/(?<![\w.@-])(?:www\.)?kettu\.sh\b/g, 'code.anzhiyu.com'],
  [/(?<![\w./\\@#:$-])kettu-relay(?![\w/\\@-])/g, 'yuyu-relay'],
  // brandCommand's: the app's folder, as in `~/.kettu/logs`, then the daemon's command, also the
  // name of the app's own MCP server, as a word of its own, as in `kettu pair`; not `kettu://`,
  // `kettu.sh`, a path or a longer name.
  [/(?<=~\/|^|[\s"'`(])\.kettu(?=\/)/g, '.yuyu'],
  [/(?<![\w./\\@#:$-])kettu(?![\w/\\@-]|[.:]\S)/g, 'yuyu'],
]

// Whole texts Yuyu Code says otherwise, beyond the name, as src/shared/yuyu/strings.ts does for the
// desktop: the app icon, a fish where Kettu's is a fox, publishing, which has no address of
// Kettu's.
const OWN_TEXT = new Map([
  [
    'Includes production servers. Production commands require approval outside Full access mode.',
    'Includes production servers. Every production command requires approval, even in Full access.',
  ],
  [
    '包含生产环境服务器。非完全访问模式下，所有生产命令都需要逐条弹窗审批。',
    '包含生产环境服务器。即使在完全访问模式下，每条生产命令也都需要你确认。',
  ],
  [
    "Agents, model providers, SSH servers, cloud sync, memory, remote access and updates sit on %@'s page.",
    "Manage agents, model providers, SSH servers, memory, remote access and updates on %@'s page.",
  ],
  [
    '智能体、模型服务商、SSH 服务器、云同步、记忆、远程访问和更新已移至 %@ 的主页面。',
    '在 %@ 的主页面管理智能体、模型服务商、SSH 服务器、记忆、远程访问和更新。',
  ],
  [
    'Kept on %@. Cloud sync carries it to your other computers, end-to-end encrypted.',
    'Kept on %@.',
  ],
  ['保存在 %@ 上。云同步会以端到端加密方式同步到你的其他电脑。', '保存在 %@ 上。'],
  ['Kept on %@ only, never synced to your other computers.', 'Kept only on %@.'],
  ['只保存在 %@ 上，从不同步到你的其他电脑。', '只保存在 %@ 上。'],
  [
    'Entries hosted by external providers stay in that provider and are not synced via Yuyu Code Cloud Sync.',
    'External providers store the memories they manage.',
  ],
  [
    '由外部提供方托管的记忆保留在对应服务中，不会通过鱼鱼 Code 云同步进行端到端同步。',
    '外部提供方托管的记忆保存在对应服务中。',
  ],
  [
    'External provider entries are not included in Yuyu Code Cloud Sync.',
    'The external provider stores these memories.',
  ],
  ['外部提供方的记忆不纳入鱼鱼 Code 云同步。', '这些记忆由外部提供方保存。'],
  [
    'No. You can pair directly on your local network or through your own self-hosted relay without signing in. A Yuyu Code account adds the official relay, push notifications and E2EE Cloud sync.',
    'No. Pair directly on your local network or through a self-hosted relay. Sign in to Yuyu Code to use the official relay and push notifications.',
  ],
  [
    '不必。你可以在不登录的情况下通过本地网络或自建中继直接配对。登录鱼鱼 Code 账号可额外使用官方中继、推送通知与端到端加密云同步。',
    '不必。你可以通过本地网络或自建中继直接配对。登录鱼鱼 Code 账号后还可以使用官方中继和推送通知。',
  ],
  [
    'Not listed. Installs on the computers signed in to your account, and counts against your cloud storage.',
    'Only available on computers signed in to your account.',
  ],
  ['不进目录，只在登录了你账号的电脑上安装，算进云端存储。', '仅登录你账号的电脑可用。'],
  [
    'This private listing and its uploaded files will be permanently deleted, freeing your cloud storage.',
    'This private listing and its uploaded files will be permanently deleted.',
  ],
  [
    '这个私有条目及其上传的文件会被永久删除，并释放对应的云端存储空间。',
    '这个私有条目及其上传的文件会被永久删除。',
  ],
  [
    'End-to-end encrypted across Free (1 GB), Pro (20 GB), self-hosted yuyu-relay, or storage plugins. Keys never leave your devices.',
    'Keys stay on your devices.',
  ],
  [
    '支持 Free (1 GB)、Pro (20 GB)、自建 yuyu-relay 或存储插件端到端加密同步，密钥永不离开你的设备。',
    '密钥保存在你的设备上。',
  ],
  [
    'The Community Sponsored Pool and main relay do not carry Remote Desktop video traffic.',
    'The official relay does not carry Remote Desktop video.',
  ],
  [
    'Community Sponsored Pool and main relay servers do not carry Remote Desktop video traffic.',
    'The official relay does not carry Remote Desktop video.',
  ],
  ['社区赞助池与主中继不承载远程桌面视频流。', '官方中继不传输远程桌面画面。'],
  ['社区赞助节点池与主中继服务器不承载远程桌面视频流。', '官方中继不传输远程桌面画面。'],
  [
    'Remote Desktop is not available over the Community Sponsored Pool or main relay. Connect on the same network, via VPN, peer-to-peer, Official Relay (Pro), or a self-hosted relay.',
    'Remote Desktop is unavailable over the official relay. Use a direct connection, VPN, P2P or a self-hosted relay.',
  ],
  [
    '远程桌面无法通过社区赞助池或主中继传输。请在同一局域网、VPN、P2P、官方中继（Pro）或自建中继下连接。',
    '官方中继不支持远程桌面。请使用局域网直连、VPN、P2P 或自建中继。',
  ],
  [
    '远程桌面无法通过社区赞助节点池或主中继使用。请在同一局域网、VPN、P2P 点对点、官方中继（Pro）或自建中继下连接。',
    '官方中继不支持远程桌面。请使用局域网直连、VPN、P2P 或自建中继。',
  ],
  [
    "That's the Yuyu Code relay. Enable Official Relay or Community Pool instead.",
    "That's the Yuyu Code relay. Enable the official relay instead.",
  ],
  [
    '这是鱼鱼 Code 云中继地址，请改为启用官方中继或社区赞助池。',
    '这是鱼鱼 Code 的中继地址，请直接启用官方中继。',
  ],
  [
    'Official Relay nodes require Official Relay access on your account. Community Sponsored Pool nodes below remain available.',
    'Dedicated relay nodes require Pro. The official relay below is free.',
  ],
  [
    '官方中继节点需要账号具备官方中继权限。下方的社区赞助节点池节点仍可正常使用。',
    '专属中继节点需要 Pro 权限。下方的官方中继可免费使用。',
  ],
  [
    'Prefers Community Sponsored Pool on this %@ and falls back automatically if unavailable.',
    'Prefers the official relay on this %@ and switches automatically if unavailable.',
  ],
  ['Turn off Community Sponsored Pool?', 'Turn off the official relay?'],
  [
    'Community pool excluded · uses P2P or allowed relays',
    'Official relay excluded · uses P2P or allowed relays',
  ],
  [
    'Off · Free community pool (no Remote Desktop video)',
    'Off · Official relay (no Remote Desktop video)',
  ],
  ['已关闭 · 免费社区节点池（不支持远程桌面视频）', '已关闭 · 官方中继（不支持远程桌面视频）'],
  [
    'Direct LAN / VPN connections always take highest priority whenever reachable. Community Sponsored Pool does not carry Remote Desktop video.',
    'Direct LAN or VPN connections take priority when available. The official relay does not carry Remote Desktop video.',
  ],
  [
    'Community Sponsored Pool does not carry Remote Desktop video.',
    'The official relay does not carry Remote Desktop video.',
  ],
  // The relay nodes, some of which sponsors share.
  ['Cloud relay regions', 'Relay nodes'],
  ['云中继区域', '中继节点'],
  ['Official relay regions', 'Relay nodes'],
  ['官方中继节点', '中继节点'],
  ['Community Sponsored Pool regions', 'Relay nodes'],
  ['官方中继区域', '中继节点'],
  ['Official relay region', 'Node preference'],
  ['Picks the fastest official region', 'Picks the fastest node, official ones first when close'],
  ['自动选择最快的官方区域节点', '选最快的节点，差不多快时优先官方'],
  ['Automatic · Picks the fastest official region', 'Automatic · Picks the fastest node'],
  ['自动择优（选择最快官方区域）', '自动（选最快的节点）'],
  [
    'Only localized Yuyu Code cloud regions are shown here. Self-hosted relays are configured per computer or under self-hosted discovery.',
    'Set up self-hosted relays on each computer or under self-hosted discovery.',
  ],
  [
    '此处仅显示本地化的鱼鱼 Code 云中继区域；自建中继请在各台电脑或自建发现页中配置。',
    '自建中继请在各台电脑或自建发现页里设置。',
  ],
  [
    'Only localized official Yuyu Code regions are shown here. Owner-hosted relays are configured per computer.',
    'Set up self-hosted relays on each computer or under self-hosted discovery.',
  ],
  [
    '仅展示本地化官方中继区域，绝不混入自建中继。自建中继偏好请在对应电脑详情页调整。',
    '自建中继请在各台电脑或自建发现页里设置。',
  ],
  ['折纸白狐', '折纸白鱼'],
  ['The app icon and the fox back in fox orange', 'The app icon redrawn'],
  ['App 图标和狐狸换回狐狸橙', 'App 图标重新画过'],
  ['To kettu.page, following each new version', 'Publish each new version automatically'],
  ['发布到 kettu.page，跟着每个新版本更新', '自动发布每个新版本'],
  [
    'Your Yuyu Code cloud storage is full. Unpublish a page to free space, then try again.',
    'Your cloud storage is full. Shared pages and cloud sync use the same space. Unpublish pages or delete synced content you no longer need, then try again.',
  ],
  [
    '你的鱼鱼 Code 云端存储已满。取消发布一个页面腾出空间后再试。',
    '云端空间满了。分享的页面和云同步共用这份空间。取消发布不用的页面，或删掉不用的同步内容，再试一次。',
  ],
  [
    'Yuyu Code took this page down, so it can no longer be updated. Unpublish it to free its space.',
    'This page was taken down for breaking the rules, so it can no longer be changed. If this is a mistake, write to yu@anzhiyu.com.',
  ],
  [
    '鱼鱼 Code 已下架这个页面，它不能再更新。取消发布可以腾出它占用的空间。',
    '这个页面因违反规则被下架，不能再修改。如有疑问，请写信到 yu@anzhiyu.com 申诉。',
  ],
])

// Upstream sorts its relays into a paid pool and one its sponsors pay for. We run one, the official
// relay, which takes the place of the second wherever text names it; the paid one's own entries
// are hidden (YuyuBrand.PRO_RELAY), and advice to turn it on says a relay of the user's own.
const RELAY_POOLS = [
  [/\bEnable Official Relay or Community Pool instead\b/g, 'Turn on the official relay instead'],
  [/, Official Relay \(Pro\), or /g, ', or '],
  [/\bEnable Official Relay \(Pro\) on /g, 'Set up a self-hosted relay on '],
  [
    /\b([Tt]he) Community Sponsored Pool (?:or|and) main relay do not\b/g,
    '$1 official relay does not',
  ],
  [/\bthe Community Sponsored Pool or main relay\b/g, 'the official relay'],
  [/^Community Sponsored Pool and main relay servers do not\b/g, 'The official relay does not'],
  [/(^|\. )Community Sponsored Pool does not\b/g, '$1The official relay does not'],
  [/\bCommunity pool does not\b/g, 'The official relay does not'],
  [/\bFree community pool\b/g, 'Free official relay'],
  [/\b(Prefers|Turn off) Community Sponsored Pool\b/g, '$1 the official relay'],
  [/\bCommunity (?:Sponsored )?[Pp]ool\b/g, 'Official relay'],
  [/\bOnline · Main relay\b/g, 'Online · Official relay'],
  [/请改为启用官方中继或社区赞助池/g, '请改为启用官方中继'],
  [/(?<=\w)、官方中继（Pro）或自建中继/g, ' 或自建中继'],
  [/、官方中继（Pro）或自建中继/g, '或自建中继'],
  [/(主机端开启|电脑上启用)官方中继（Pro）/g, '$1自建中继'],
  [/社区(?:赞助)?(?:节点)?池[或与]主中继(?:服务器)?/g, '官方中继'],
  [/免费社区节点池/g, '免费官方中继'],
  [/社区(?:赞助)?(?:节点)?池/g, '官方中继'],
  [/在线 · 主中继/g, '在线 · 官方中继'],
  [/官方鱼鱼 Code 中继/g, '官方中继'],
  [/官方节点偏好/g, '节点偏好'],
]

// Workspace sync is hidden (YuyuBrand.CLOUD_SYNC), so a memory layer does not say it stays out of it.
const SYNC_BOUNDARY = [
  [
    /Managed by (%.+?)(?:; excluded from|\. This layer is excluded from) Yuyu Code E2EE Cloud Sync\./g,
    'Managed by $1.',
  ],
  [/由 (%.+?) 托管(?:。该记忆层|，)不参与鱼鱼 Code 端到端加密云同步。/g, '由 $1 托管。'],
]

const replaced = (text, rules) =>
  rules.reduce((result, [pattern, ours]) => result.replace(pattern, ours), text)

export function brand(text, chinese = false) {
  const own = OWN_TEXT.get(text)
  if (own) return own
  const addressed = replaced(text, ADDRESSES)
  const branded = chinese
    ? addressed.replace(AFTER_HAN, '$1鱼鱼 Code').replace(WORD, '鱼鱼 Code')
    : addressed.replace(WORD, 'Yuyu Code')
  // Match both a fresh upstream catalog and an already branded one; the rules cover what no
  // whole text does.
  return OWN_TEXT.get(branded) ?? replaced(replaced(branded, RELAY_POOLS), SYNC_BOUNDARY)
}

/** Brands every value under a localization: plain, plural and device variations, substitutions. */
function brandValues(node, chinese) {
  if (!node || typeof node !== 'object') return
  if (typeof node.stringUnit?.value === 'string') {
    node.stringUnit.value = brand(node.stringUnit.value, chinese)
  }
  for (const [name, child] of Object.entries(node)) {
    if (name !== 'stringUnit') brandValues(child, chinese)
  }
}

/**
 * The entry with Yuyu Code in each language, in English of its own where the key needs it, and in
 * our own Chinese where there is one.
 */
function brandEntry(key, entry, chinese) {
  const localizations = structuredClone(entry.localizations ?? {})
  for (const [language, value] of Object.entries(localizations)) {
    brandValues(value, language.startsWith('zh'))
  }
  const iosEnglish = OWN_IOS_EN.get(key)
  if (iosEnglish) {
    localizations.en =
      typeof iosEnglish === 'string'
        ? { stringUnit: { state: 'translated', value: iosEnglish } }
        : iosEnglish
  } else {
    const english = brand(key)
    if (!localizations.en && english !== key) {
      localizations.en = { stringUnit: { state: 'translated', value: english } }
    }
  }
  if (chinese) {
    localizations['zh-Hans'] = { stringUnit: { state: 'translated', value: chinese } }
  }
  if (!Object.keys(localizations).length) return entry
  const sorted = Object.keys(localizations).sort((a, b) => (a < b ? -1 : 1))
  return {
    ...entry,
    localizations: Object.fromEntries(sorted.map((name) => [name, localizations[name]])),
  }
}

/** Writes each catalog, or with `check` only counts; returns the entries that changed. */
export function brandCatalogs({ check = false } = {}) {
  let changed = 0
  for (const path of CATALOGS) {
    const file = join(IOS, path)
    const source = readFileSync(file, 'utf8')
    const raw = updateProxyHint(source)
    if (source !== raw) changed++
    const catalog = JSON.parse(raw)
    if (`${JSON.stringify(catalog, null, 2)}\n` !== raw) {
      throw new Error(`${path} is not laid out as Xcode writes it; open it in Xcode once`)
    }
    if (path === 'YuyuCode/Resources/Localizable.xcstrings') {
      for (const key of RETIRED_BOT_KEYS) {
        const entry = catalog.strings[key]
        if (entry && entry.extractionState !== 'stale') {
          entry.extractionState = 'stale'
          changed++
        }
      }
      for (const key of STALE_APP_KEYS) {
        if (key in catalog.strings) {
          delete catalog.strings[key]
          changed++
        }
      }
      for (const key of MISSING_APP_KEYS) catalog.strings[key] ??= {}
      for (const [key, value] of MARKET_ZH) {
        const entry = (catalog.strings[key] ??= {})
        const localized = (entry.localizations ??= {})
        if (!localized['zh-Hans']) {
          localized['zh-Hans'] = { stringUnit: { state: 'translated', value } }
          changed++
        }
      }
    }
    const own = new Map(Object.entries(OWN_ZH[path] ?? {}))
    if (path === CATALOGS[0]) {
      for (const [key, , zh] of IOS_APP_TEXT) own.set(key, zh)
    }
    for (const key of own.keys()) catalog.strings[key] ??= {}
    for (const [key, entry] of Object.entries(catalog.strings)) {
      const branded = brandEntry(key, entry, own.get(key))
      if (JSON.stringify(branded) === JSON.stringify(entry)) continue
      catalog.strings[key] = branded
      changed++
    }
    if (!check) writeFileSync(file, `${JSON.stringify(catalog, null, 2)}\n`)
  }
  return changed
}

const PLACEHOLDER = /%(?:%|(?:\d+\$)?[\d.]*l*([@dif]))/g

/**
 * The keys of a table that Xcode would give one Swift symbol, which stops the build: those with the
 * same words and placeholders, whatever their case and punctuation. Only a middle dot counts, as a
 * Swift name may have one. Keys that Xcode took from the code itself get no symbol.
 */
export function sameSymbolKeys(catalog) {
  const bySymbol = new Map()
  for (const [key, { extractionState }] of Object.entries(catalog.strings)) {
    if (extractionState !== 'manual') continue
    const values = []
    const text = key.replace(PLACEHOLDER, (_, kind) => {
      if (kind) values.push(kind)
      return ' '
    })
    const words = text
      .replace(/['’]/g, '')
      .toLowerCase()
      .match(/[\p{L}\p{N}·]+/gu)
    if (!words) continue
    const symbol = `${words.join(' ')}(${values})`
    bySymbol.set(symbol, [...(bySymbol.get(symbol) ?? []), key])
  }
  return [...bySymbol.values()].filter((keys) => keys.length > 1)
}

/** Check Swift symbols and references to routine keys removed during catalog sync. */
function catalogErrors() {
  const paths = ['*.xcstrings', 'YuyuCode/Routines/*.swift']
  const listed = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ...paths],
    { cwd: IOS, encoding: 'utf8' },
  )
  return listed.split('\0').flatMap((path) => {
    const file = join(IOS, path)
    if (!path || !existsSync(file)) return []
    const source = readFileSync(file, 'utf8')
    if (path.endsWith('.swift')) {
      return OLD_ROUTINE_LIMIT_KEYS.filter((key) => source.includes(`"${key}"`)).map(
        (key) => `${path}: retired routine time limit key ${JSON.stringify(key)}`,
      )
    }
    const catalog = JSON.parse(source)
    const errors = sameSymbolKeys(catalog).map(
      (keys) => `${path}: same symbol for ${keys.map((key) => JSON.stringify(key)).join(', ')}`,
    )
    if (path.endsWith('/Yuyu.xcstrings')) {
      for (const [key, entry] of Object.entries(catalog.strings)) {
        if (entry.extractionState === 'manual' && !/\p{L}/u.test(key.replace(PLACEHOLDER, ''))) {
          errors.push(`${path}: no letter for a symbol in ${JSON.stringify(key)}`)
        }
      }
    }
    return errors
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const check = process.argv.includes('--check')
  const changed = brandCatalogs({ check })
  const errors = check ? catalogErrors() : []
  if (check && changed) {
    console.error(
      `${changed} strings in the iOS catalogs say Kettu or lack our Chinese: run node tools/yuyu/ios-strings.mjs`,
    )
  }
  if (errors.length) {
    console.error(`iOS string catalog errors:\n  ${errors.join('\n  ')}`)
  }
  if (check && (changed || errors.length)) process.exit(1)
  console.log(
    check ? 'The iOS catalogs say Yuyu Code.' : `Branded ${changed} strings in the iOS catalogs.`,
  )
}
