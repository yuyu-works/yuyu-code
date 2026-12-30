#!/usr/bin/env node
// Writes Yuyu Code into the Android app's text where upstream's says Kettu, by the rules
// ios-strings.mjs applies to the iOS app's catalogs: Kettu as a word of its own becomes Yuyu Code,
// or 鱼鱼 Code in Chinese, Kettu's site, contact address and repository become ours, and so do
// the relay's program and the daemon's command (`yuyu pair` for `kettu pair`), while links, joined
// names, paths and header names keep theirs. Where an English key says Kettu, English gets a value
// of its own.
//
// Most of the text is in YuyuStrings.kt, which upstream writes with tools/l10n/generate.mjs from
// the iOS app's catalogs and Android's own additions, then adds to by hand, so those sources no
// longer give the file upstream ships. This reads the tables out of the file instead, writes Yuyu
// Code into them and has upstream's generator write them again, in its order. The rest is in the
// resources' strings.xml, in English and in Chinese.
//
// These files are upstream's with this run over them: sync-upstream.mjs takes upstream's on every
// sync and runs it again, so a change belongs in these rules, not in the files.
//
//   node tools/yuyu/android-strings.mjs           # write them
//   node tools/yuyu/android-strings.mjs --check   # also reject retired routine keys in Kotlin

import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { STALE_OVERVIEW_COUNTS, STALE_OVERVIEW_KEYS } from './android-overview-strings.mjs'
import { BOT_EXTRA_TEXT } from './android-bot-strings.mjs'
import { WORKFLOW_TEXT } from './android-workflow-strings.mjs'
import {
  brand,
  COMPUTER_STORAGE_TEXT,
  MAC_CONTROL,
  MAC_PERMISSION_TEXT,
  MAC_SCREEN,
  MOBILE_ACCOUNT_TEXT,
  OLD_DEVICE_LIMIT_KEYS,
  OLD_HEATMAP_GRAY_KEYS,
  OLD_ROUTINE_LIMIT_KEYS,
  updateProxyHint,
} from './ios-strings.mjs'

export const ANDROID = fileURLToPath(new URL('../../apps/android/', import.meta.url))
const TABLE = 'app/src/main/kotlin/com/anzhiyu/yuyucode/android/app/YuyuStrings.kt'
const ACCOUNT_SEARCH = 'You › Sign in, profile and plan'
const STALE_DEVICE_KEYS = [
  ...OLD_DEVICE_LIMIT_KEYS,
  'Device limit reached (%@ of %@ devices used). Remove an unused device or upgrade your plan.',
  'Device limit reached for your Kettu account. Remove an unused device or upgrade your plan.',
]
const STALE_ROUTINE_KEYS = [
  ...OLD_ROUTINE_LIMIT_KEYS,
  'Anything else needs your approval. Runs stop at the time limit, excluding time waiting for you.',
]
const COUNT_FORMS = 'app/src/main/kotlin/com/anzhiyu/yuyucode/android/app/CountForms.kt'
const RESOURCES = [
  ['app/src/main/res/values/strings.xml', false],
  ['app/src/main/res/values-zh-rCN/strings.xml', true],
]
/** The files of upstream's text, under apps/android. */
export const STRINGS = [TABLE, COUNT_FORMS, ...RESOURCES.map(([path]) => path)]
const ENTRY = /^\s+(this|m)\["((?:[^"\\]|\\.)*)"\] = "((?:[^"\\]|\\.)*)"$/gm
const unescape = (text) =>
  text.replace(/\\(.)/g, (_, char) => ({ n: '\n', r: '\r', t: '\t' })[char] ?? char)

/** The English overrides and the Chinese table YuyuStrings.kt holds, in its order. */
function readTable(text) {
  const english = new Map()
  const chinese = new Map()
  const entries = [...text.matchAll(ENTRY)]
  // An entry written some other way would be left out of the file this writes.
  if (entries.length !== (text.match(/^\s+(?:this|m)\[/gm) ?? []).length) {
    throw new Error(`${TABLE} has entries laid out as its generator does not write them`)
  }
  for (const [, map, key, value] of entries) {
    ;(map === 'this' ? english : chinese).set(unescape(key), unescape(value))
  }
  return { english, chinese }
}

const same = (a, b) => a.size === b.size && [...a].every(([key, value]) => b.get(key) === value)

/**
 * YuyuStrings.kt as upstream's generator writes it from these tables, given to it as the iOS
 * app's catalog, without Android's additions, which the tables already hold.
 */
function generate({ english, chinese }) {
  const dir = mkdtempSync(join(tmpdir(), 'yuyu-android-strings-'))
  try {
    const generator = join(dir, 'android/tools/l10n/generate.mjs')
    mkdirSync(dirname(generator), { recursive: true })
    mkdirSync(join(dir, 'android', dirname(TABLE)), { recursive: true })
    copyFileSync(join(ANDROID, 'tools/l10n/generate.mjs'), generator)
    const strings = {}
    for (const key of new Set([...chinese.keys(), ...english.keys()])) {
      const localizations = {}
      if (chinese.has(key)) localizations['zh-Hans'] = { stringUnit: { value: chinese.get(key) } }
      if (english.has(key)) localizations.en = { stringUnit: { value: english.get(key) } }
      strings[key] = { localizations }
    }
    const catalogs = ['YuyuCode/Resources', 'Packages/YuyuKit/Sources/YuyuKit/Resources']
    for (const [i, folder] of catalogs.entries()) {
      mkdirSync(join(dir, 'ios', folder), { recursive: true })
      const catalog = { strings: i === 0 ? strings : {} }
      writeFileSync(join(dir, 'ios', folder, 'Localizable.xcstrings'), JSON.stringify(catalog))
    }
    // It sorts the keys with localeCompare, so the order follows the locale it runs in.
    execFileSync(process.execPath, [generator, join(dir, 'ios')], {
      env: { ...process.env, LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' },
      stdio: ['ignore', 'ignore', 'inherit'],
    })
    return readFileSync(join(dir, 'android', TABLE), 'utf8')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// Upstream's formatter leaves the space a template has around a placeholder, which shows between
// two Han characters once a Chinese word fills it.
const FORMATTER = [
  [
    '        return try {\n            String.format(locale, pattern, *args)',
    '        val formatted = try {\n            String.format(locale, pattern, *args)',
  ],
  [
    '            withSeq.replace("%%", "%")\n        }\n    }\n',
    `            withSeq.replace("%%", "%")
        }
        return if (locale.language == "zh") HAN_GAP_REGEX.replace(formatted, "") else formatted
    }

    /** A space the template keeps around a placeholder, left between two Han characters once a Chinese word fills it. */
    private val HAN_GAP_REGEX = Regex("""(?<=\\p{sc=Han}) +(?=\\p{sc=Han})""")
`,
  ],
]

/** YuyuStrings.kt with a formatter that closes those gaps. */
function closeHanGaps(text) {
  if (text.includes('private val HAN_GAP_REGEX')) return text
  return FORMATTER.reduce((code, [from, to]) => {
    if (code.split(from).length !== 2) throw new Error(`${TABLE} has another formatter`)
    return code.replace(from, () => to)
  }, text)
}

const PUBLISHING_AS = 'Publishing as %@. Your public page lives at marketplace.kettu.sh/@<handle>.'
// Android has no iOS Keychain; replace device-local and Android-only keychain wording separately.
const ANDROID_STORAGE_TEXT = [
  [
    "Couldn't save the access key in this device's Keychain.",
    "Couldn't save the access key in this device's secure storage.",
    '无法将访问密钥保存到此设备的系统安全存储。',
  ],
  [
    "Each access key is isolated in this device's Keychain and sent only to its own relay.",
    "Each access key is isolated in this device's secure storage and sent only to its own relay.",
    '每个访问密钥均在本机系统安全存储中独立存储，且仅发送至其对应的中继服务器。',
  ],
  [
    "Save up to 8 self-hosted relays in this device's Keychain. Each access key is stored separately and never sent to Kettu's servers.",
    "Save up to 8 self-hosted relays in this device's secure storage. Each access key is stored separately and never sent to Yuyu Code's servers.",
    '最多可在本机系统安全存储中保存 8 个自建中继。每个访问密钥均独立隔离存储，绝不发送至鱼鱼 Code 服务器。',
  ],
  [
    "Saved securely in this device's Keychain so you can find computers on your relay without a Kettu account.",
    "Saved securely in this device's secure storage so you can find computers on your relay without a Yuyu Code account.",
    '安全保存在此设备的系统安全存储中，无需登录鱼鱼 Code 账号也能发现自建中继上的电脑。',
  ],
  [
    "Saved securely in this device's Keychain. Works without signing in to a Kettu account and even when the official Kettu relay is off.",
    "Saved securely in this device's secure storage. Works without signing in to a Yuyu Code account and even when the official Yuyu Code relay is off.",
    '安全保存在此设备的系统安全存储中。无需登录鱼鱼 Code 账号，即使关闭官方中继也可使用。',
  ],
  [
    "Stored in this device's Keychain and never sent to Kettu's servers.",
    "Stored in this device's secure storage and never sent to Yuyu Code's servers.",
    '仅保存在此设备的系统安全存储中，绝不会发送给鱼鱼 Code 服务器。',
  ],
  [
    "The access key will be removed from this device's Keychain. Paired computers stay on this device.",
    "The access key will be removed from this device's secure storage. Paired computers stay on this device.",
    '访问密钥将从此设备的系统安全存储中移除。已配对的电脑仍会保留在本机。',
  ],
  ['Keychain', 'Secure storage', '系统安全存储'],
  [
    'System keychain unavailable on this host; SSH secrets are stored locally without OS encryption.',
    'System secure storage is unavailable on this computer; SSH secrets are stored locally without OS encryption.',
    '此电脑的系统安全存储不可用；SSH 密钥将以非系统加密方式保存在本地。',
  ],
]
// Android's own keys about the permissions a Mac asks for, beside those it shares with iOS.
const ANDROID_MAC_PERMISSION_TEXT = [
  ['Mac control permission', MAC_CONTROL.en, MAC_CONTROL.zh],
  ['Mac screen permission', MAC_SCREEN.en, MAC_SCREEN.zh],
  ['Accessibility permission', MAC_CONTROL.en, MAC_CONTROL.zh],
  ['Screen recording permission', MAC_SCREEN.en, MAC_SCREEN.zh],
  [
    'Screen Recording or Accessibility permission was revoked on the computer.',
    'Permission to record the screen or control the computer was revoked.',
    '电脑上的录屏或控制电脑权限已被撤销。',
  ],
]

/** YuyuStrings.kt with Yuyu Code in its tables, and how many strings that changed. */
function brandTable(source) {
  const text = closeHanGaps(updateProxyHint(source))
  const table = readTable(text)
  let changed = text === source ? 0 : 1
  const ours = (value, branded) => {
    if (branded !== value) changed++
    return branded
  }
  const chinese = new Map(
    [...table.chinese].map(([key, value]) => [key, ours(value, brand(value, true))]),
  )
  const english = new Map(
    [...table.english].map(([key, value]) => [key, ours(value, brand(value))]),
  )
  const overrides = [
    ['Archived · %lld', '已归档 · %lld'],
    ['Could not update item', '未能更新此项'],
    ['Failed to send', '发送失败'],
    ['Latest reply', '最新回复'],
    ['Open routine', '打开定时任务'],
    ['More from this sender', '同一来源的其他消息'],
    ['No matching work', '没有符合条件的工作'],
    ['Nothing in progress', '没有正在进行的工作'],
    ['Open session to resume', '打开会话继续'],
    ['Quiet projects · %lld', '没有动静的项目 · %lld'],
    ['Quiet sessions', '没有动静的会话'],
    ['Refresh overview', '刷新总览'],
    ['Remove from inbox', '从收件箱移除'],
    ['Removed from inbox', '已从收件箱移除'],
    ['Reopened in inbox', '已在收件箱重新打开'],
    ['Restore and send', '恢复并发送'],
    ['Select a message', '选择一条消息'],
    ['Sending in 5 seconds', '5 秒后发送'],
    ['Some items could not be updated', '部分工作未能更新'],
    ['Stop %lld items?', '停止这 %lld 项工作？'],
    [
      'Stopped workflows cannot be resumed. Sessions, worktrees and branches are kept.',
      '停止的工作流无法恢复。会话、工作树和分支会保留。',
    ],
    ['Stopped · %lld', '已停止 · %lld'],
    ['Sub-sessions · %lld', '子会话 · %lld'],
    ['While you were away', '你不在的时候'],
    ['Write a reply…', '写回复…'],
    ['Your inbox is empty', '收件箱是空的'],
    [
      'The computer hasn’t confirmed these comments. Check the original session before trying again.',
      '电脑还没确认收到这些批注，请先查看原会话再重试。',
    ],
    [
      'Couldn’t access the comment delivery record. Try again later.',
      '没能读写批注发送记录，请稍后重试。',
    ],
    ['The computer hasn’t replied. The link didn’t open.', '电脑还没回话，链接没打开'],
    [
      'This removes all imported history on %@ for this agent and other instances sharing its logs, then reads the logs again. Entries missing from the logs cannot be recovered.',
      '将清除 %@ 上这个智能体和共用这份日志的其他实例在所有日期的已导入记录，再重新读取日志。原始日志中已不存在的记录无法恢复。',
    ],
    ['The logs changed. Review them before re-importing.', '日志记录已变化，请核对后再重新导入。'],
    ['Set as main chat', '设为主对话'],
    ['Dispatched by %@', '%@ 派出去的'],
    ['is still running, with no activity for %lld minutes', '还在运行，但已 %lld 分钟没有动静'],
    ['Yuyu Code sent this session a message', '鱼鱼 Code 给这个会话发了一条消息'],
    ['Start a new chat with %@', '跟 %@ 开新对话'],
    ['Delete %lld chats?', '删除 %lld 个对话？'],
    ['Archived %lld chats', '已归档 %lld 个对话'],
    ['Sessions on Home', '首页的会话'],
    ['Show at most', '展开时最多显示'],
    ['Show when shortened', '收短后显示'],
    ['%lld rows', '%lld 个'],
    [
      'How many each Bot or project lists on Home. The rest go into the last stack. If none of the listed ones needs you, one that does is added.',
      '一个 Bot、一个项目在首页列几个，其余的收在最后一叠。等你处理的没列进来时，会多列一个。',
    ],
    ['Account limits', '账号额度'],
    ['This account is unavailable. Choose another account.', '此账号不可用，请重新选择账号。'],
    ['Viewing %@', '正在查看 %@'],
    ['New session default', '新会话默认'],
    ['Set as default for new sessions', '设为新会话默认'],
    ['Remove from this computer…', '从这台电脑移除…'],
    ['Remove %@ from %@?', '从 %2$@ 移除 %1$@？'],
    [
      'The account list changed. Check the account and confirm again.',
      '账号列表已变化，请核对账号后重新确认。',
    ],
    ['Disable %@ on %@?', '在 %2$@ 上停用 %1$@？'],
    [
      'Running sessions will stop. Sign-in and settings stay.',
      '运行中的会话将停止。保留登录状态和设置。',
    ],
    [
      'Running sessions will stop. History, files and the program stay. This does not sign you out.',
      '运行中的会话将停止。保留会话历史、文件和程序，不会退出登录。',
    ],
    [ACCOUNT_SEARCH, '你 › 登录、资料与账号额度'],
    ['Loading server details…', '正在读取服务器资料…'],
    ['Could not load SSH server details.', '未能读取 SSH 服务器资料。'],
    ['SSH server %@ was not found on this computer.', '这台电脑上找不到 SSH 服务器 %@。'],
    ['Choose another server', '重选服务器'],
    ['Update on your computer', '请到电脑上更新'],
    [
      'Some changes cannot be fully shown on this phone. Review and apply on your computer.',
      '还有这台手机看不懂的内容，请到电脑上看',
    ],
    ['%@ wants to run a routine on %@ now', '%1$@ 想现在跑 %2$@ 上的一个定时任务'],
    ['run a routine now', '现在跑定时任务'],
    ['Run routine now', '现在跑定时任务'],
    ['Run now', '现在跑'],
    ['Run now · %@', '手动 · %@'],
    ['Sent by %@ · Run now', '由 %@ 发送 · 手动'],
    ['No runs yet. Run now tries it.', '还没跑过。点「现在跑」可以先试一次。'],
    ['A turn or a routine failed', '一轮对话失败或定时任务没跑成'],
    [
      "A turn, a session's start or a routine's run fails",
      '一轮对话失败、会话未能启动或定时任务没跑成',
    ],
    ['When a turn or a Routine fails', '当一轮对话失败或定时任务没跑成时'],
    [
      'A run finishes, or Routines pause near a plan limit',
      '一次运行结束，或定时任务因套餐额度快用完而先停着',
    ],
    [
      'Routines run on your computers while Kettu is open there. A routine pauses when its agent is within 10% of a plan limit.',
      '定时任务在开着鱼鱼 Code 的电脑上运行。智能体的套餐额度剩下不到 10% 时，定时任务会先停着，恢复后接着跑。',
    ],
    [
      'At 0% left, sessions on this account wait for the window to reset; you can switch one to another agent and carry on. Routines pause before then and run after it.',
      '剩余 0% 后，这个账号上的会话会等窗口重置；你可以把会话切换到另一个智能体接着做。定时任务会在那之前先停着，额度恢复后接着跑。',
    ],
    [
      'At 100%, sessions on this account wait for the window to reset; you can switch one to another agent and carry on. Routines pause before then and run after it.',
      '用到 100% 后，这个账号上的会话会等窗口重置；你可以把会话切换到另一个智能体接着做。定时任务会在那之前先停着，额度恢复后接着跑。',
    ],
    ['Paused · plan limit reached', '先停着 · 额度用完了'],
    ['Paused · near plan limit', '先停着 · 额度快用完了'],
    ['Paused near plan limit', '额度快用完了，先停着'],
    ['Skipped %lld times · Paused near plan limit', '已跳过 %lld 次 · 额度快用完了，先停着'],
    ['Near the plan limit until %@', '额度快用完了，%@ 恢复'],
    ['Near the plan limit', '额度快用完了'],
    ['It is off, so nothing runs.', '任务关着，不会按计划跑。'],
    ['Routines paused', '定时任务先停着'],
    ['Routines paused near a plan limit', '套餐额度快用完了，定时任务先停着'],
    ['Off (routine)', '关着'],
    [
      'A run stops at its time limit, including time spent waiting for approval.',
      '每次运行到时限就会停止，等你批准的时间也算在内。',
    ],
    ['Waiting for you · Timer still running', '正在等你确认，等待时间计入时限'],
    ['Started "%@"', '「%@」开始跑了'],
    [
      'The %@ data connection opened, but the host blocked Remote Desktop. Other route results are unavailable.',
      '已通过 %@ 建立数据通道，但电脑拒绝了远程桌面连接。其他线路的尝试结果未知。',
    ],
    ['The direct connection timed out.', '直连超时。'],
    ['Direct skipped. The host provided no addresses.', '跳过直连。电脑没有提供直连地址。'],
    [
      'Direct skipped. Only LAN addresses were available on cellular.',
      '跳过直连。当前使用蜂窝网络，电脑只提供了局域网地址。',
    ],
    ['Direct failed. No host address was reachable.', '直连失败。无法连接到电脑提供的任何地址。'],
    ['Direct connected, but the secure handshake failed.', '直连已接通，但安全握手失败。'],
    ['P2P skipped. The control connection was offline.', '跳过 P2P。与电脑的控制连接已断开。'],
    ['P2P skipped. One device does not support it.', '跳过 P2P。手机或电脑不支持此连接方式。'],
    ['P2P opened, but the secure handshake failed.', 'P2P 通道已建立，但安全握手失败。'],
    [
      'P2P received no STUN responses. This network may block UDP.',
      'P2P 未收到 STUN 响应，当前网络可能限制了 UDP。',
    ],
    [
      'Relay skipped. No supported relay was available.',
      '跳过中继。没有可传输远程桌面画面的中继。',
    ],
    ['Could not connect through a supported relay.', '尝试了受支持的中继，但未能连接。'],
    ['Sponsored · Supports Remote Desktop', '赞助 · 可传远程桌面'],
    [
      'Used when direct and P2P connections fail. Any signed-in account can use it.',
      '直连和 P2P 失败后使用，登录即可。',
    ],
    ['Set up self-hosted relays separately for each computer.', '自建中继按电脑分别设置。'],
    [
      'Remote Desktop tries LAN or VPN first, then P2P. Only sponsored nodes marked for Remote Desktop can relay video.',
      '远程桌面先试局域网或 VPN 直连，再试 P2P。赞助节点中，只有标有「远程桌面」的节点能转发画面。',
    ],
    ['Off · Free relay', '已关闭 · 免费中继'],
    ['Relay video via %@?', '通过 %@ 转发画面？'],
    [
      'When neither a direct nor a P2P connection gets through, this sponsored node forwards your end-to-end encrypted video. Once allowed, every connection prepares this route as well. It sees connection addresses, times and traffic volume, but cannot see your screen.',
      '直连和 P2P 没接通时，由这个赞助节点转发端到端加密的画面。允许后，每次连接都会同时准备好这条线路。节点能看到连接地址、时间和流量，看不到画面。',
    ],
    [
      'To stop using sponsored nodes, turn on “Official nodes only” in Settings › Connection.',
      '如需停用赞助节点，请在「设置」的「连接」中打开「只用官方节点」。',
    ],
    ['Video via %@', '画面经 %@'],
    ['Session connection · %@', '会话连接 · %@'],
    ['Video bandwidth on %@ is full. Try again later.', '%@ 的画面带宽已满，请稍后重试。'],
    [
      'This account has reached its Remote Desktop limit. Close one stream and try again.',
      '这个账号同时观看的远程桌面已达上限。请先关闭一路再试。',
    ],
    [
      'This account is already viewing one remote desktop. Close it and try again.',
      '这个账号已在观看 1 路远程桌面。请先关闭这一路再试。',
    ],
    [
      'This account is already viewing %lld remote desktops. Close one and try again.',
      '这个账号已同时观看 %lld 路远程桌面。请先关闭一路再试。',
    ],
    [
      'Turn on Remote Desktop in Settings › Remote access on the computer.',
      '请在电脑的「设置 › 远程访问」中开启远程桌面。',
    ],
    [
      'Relay skipped. Sign in to Yuyu Code on this device. Free accounts are supported.',
      '跳过中继。请在这台设备上登录鱼鱼 Code，免费账号即可使用。',
    ],
    ['Relay skipped. “Official nodes only” is on.', '跳过中继。已设置「只用官方节点」。'],
    ['Relay skipped. Cloud relays are off on this device.', '跳过中继。这台设备已关闭云中继。'],
    [
      'Relay skipped. You chose not to use a sponsored node.',
      '跳过中继。你选择了暂不使用赞助节点。',
    ],
    ['Relay node approval timed out', '节点审批超时'],
    [
      'Relay node approval timed out (not approved within 2 minutes).',
      '节点审批超时（2 分钟内未批准）。',
    ],
    [
      'Tap Retry to reconnect. If a relay node is needed, you’ll be asked again.',
      '点按「重试」重新连接。如果需要经节点转发画面，会再次询问你。',
    ],
    [
      'Relay node approval timed out (not approved within 2 minutes). Tap Retry to reconnect; if a relay node is needed, you’ll be asked again.',
      '节点审批超时（2 分钟内未批准）。点按「重试」重新连接；如果需要经节点转发画面，会再次询问你。',
    ],
    ['Tried to relay video via %@.', '已尝试通过 %@ 转发画面。'],
    [
      'Relay skipped. Sign in to the same Yuyu Code account on the computer. Free accounts are supported.',
      '跳过中继。请先在被控电脑上登录同一个鱼鱼 Code 账号，免费账号即可使用。',
    ],
    [
      'Relay skipped. Check the relay settings on the computer.',
      '跳过中继。请在被控电脑上检查中继设置。',
    ],
    [
      'Relay access denied. Check that both devices use the same Yuyu Code account.',
      '中继拒绝了连接。请核对两端是否登录同一个鱼鱼 Code 账号。',
    ],
    [
      'Relay skipped. Update Yuyu Code on the computer to relay video.',
      '跳过中继。请更新被控电脑上的鱼鱼 Code，才能通过节点看画面。',
    ],
    ['Could not connect to %@ for video.', '连接画面节点 %@ 失败。'],
    ['P2P closed before the connection was ready.', 'P2P 在连接就绪前已关闭。'],
    [
      'The host blocked this route without reporting direct, P2P or relay attempts.',
      '电脑拒绝了当前线路，未返回直连、P2P 或中继的尝试详情。',
    ],
    [
      'Change remote access, permissions, direct connections and relays on the host computer.',
      '请在电脑上修改远程访问开关、权限、直连和中继设置。',
    ],
    ['Retry with %@', '用 %@ 重试'],
    ['Retries the failed turn immediately', '选择后立即重试失败的这一轮'],
    ['Publish a theme', '发布主题'],
    [
      'There’s not enough space for reports and reply attachments. Delete old reports under My account › Feedback on the website, then try again.',
      '问题报告和回复附件共用的空间不足。请到官网的「我的账号 › 反馈」删除不再需要的报告后重试。',
    ],
    [
      'Publish folders containing plugin.json, SKILL.md, workflow.yaml, server.json, or theme.json.',
      '支持发布包含 plugin.json、SKILL.md、workflow.yaml、server.json 或 theme.json 的文件夹。',
    ],
    [
      'Publish a skill, workflow, plugin, MCP server, or theme from this computer.',
      '从这台电脑发布技能、工作流、插件、MCP 服务器或主题。',
    ],
    [
      "Sign in on %@ to publish skills, workflows, plugins, MCP servers and themes, and to see how they're used. Browsing and installing work without an account.",
      '登录 %@ 后即可发布技能、工作流、插件、MCP 服务器和主题，并查看它们的使用情况。无需登录即可浏览和安装。',
    ],
    [
      'We couldn’t confirm whether this device still has access. Check the paired devices on your computer.',
      '无法确认本设备是否仍有访问权限。请在电脑上核对已配对设备。',
    ],
    // The pairing page, worded as the desktop's `pair` strings in yuyu.json are.
    ['Pair with this computer?', '和这台电脑配对？'],
    ['Pair with these %lld computers?', '和这 %lld 台电脑配对？'],
    [
      'Pair only with your own computers.\nIf you did not start this, choose Cancel.',
      '只和自己的电脑配对。\n不是你发起的，就点取消。',
    ],
    [
      'The pairing window on your computer shows the same fingerprint, so you can compare them.',
      '电脑的配对窗口里有同一串指纹，可以对一下。',
    ],
    [
      'Once connected, your computer asks whether to add this device.\nKeep the screen on: locking it cancels this pairing.',
      '连上以后，电脑上会弹出确认窗口。\n先别锁屏，锁屏会取消这次配对。',
    ],
    ['Compare these 6 digits', '核对这 6 位数字'],
    [
      'If your computer shows the same digits, agree there.\nIf not, cancel.',
      '和电脑上的数字一样，就在电脑上点同意。\n不一样就取消。',
    ],
    ['Waiting for you to agree on the computer', '正在等电脑那边点同意'],
    ['Not paired', '没配上'],
    [
      'Could not reach this computer.\nCheck that it is on, then try again.',
      '连不上这台电脑。\n看看它是不是开着，再试一次。',
    ],
    [
      'Could not reach the account service, so no address was found.\nCheck your network, then try again.',
      '没连上账号服务，没查到地址。\n看看网络，再试一次。',
    ],
    ['Try again (pairing)', '再试一次'],
    ['Find a computer with this code?', '用这个配对码找电脑？'],
    [
      'The code goes to the Yuyu Code account service to look up the address.\nYou will be asked again before pairing.',
      '配对码会发给鱼鱼 Code 账号服务查地址。\n配对前还会让你再确认一次。',
    ],
    ['Look it up', '联网查询'],
    ['Looking up the address…', '正在查地址…'],
    ['Once it is found, you will be asked again.', '查到以后，会让你再确认一次。'],
    ['Let this computer sign in again?', '让这台电脑重新登录？'],
    [
      'You removed this computer from your account, so you are asked once more.',
      '你在账号里移除过这台电脑，所以再问你一次。',
    ],
    ['The last request expired, so you are asked once more.', '上次的申请过期了，所以再问你一次。'],
    [
      'If you choose Allow, it signs in to your account again.',
      '点「同意」，它会重新登录你的账号。',
    ],
    ['Allow (pairing)', '同意'],
    ['%lld more (addresses)', '还有 %lld 个'],
    ['Check the devices on your computer', '请在电脑上核对设备'],
    // Page sharing, worded as `sharing` in yuyu.json is.
    ['Let anyone with the link open this page?', '让任何拿到链接的人都能打开？'],
    ['Make public', '设为公开'],
    [
      'Anyone who gets the link can open it, with no sign-in or access code. You can change this later.',
      '拿到链接的人不用登录，也不用访问密码，就能打开这个页面。之后可以随时改回来。',
    ],
    [
      'Page sharing is closed for now, so this page cannot be opened or changed.',
      '页面分享暂未开放，这个页面现在打不开，也不能修改。',
    ],
    [
      'Invalid Marketplace link. Check the author and listing name.',
      '市场链接无效，请检查作者和条目名。',
    ],
    ['Opening Marketplace listing…', '正在打开市场条目…'],
    ['Connect a computer to open this Marketplace listing.', '连接电脑后即可打开这条市场链接。'],
    ['Marketplace listing not found.', '找不到这个市场条目。'],
    ['Taken down', '已下架'],
    [
      'This page was taken down for breaking the rules, so nobody can open it. If this is a mistake, write to yu@anzhiyu.com before you unpublish it, which deletes the page.',
      '这个页面因违反规则被下架，任何人都打不开。如有疑问，请写信到 yu@anzhiyu.com 申诉。取消发布会删掉页面，申诉有结果前先别取消。',
    ],
    [
      'Sharing was stopped for this account, so it cannot publish and its pages cannot be opened. If this is a mistake, write to yu@anzhiyu.com.',
      '这个账号的页面分享已被停用，不能再发布，已有的页面也打不开。如有疑问，请写信到 yu@anzhiyu.com 申诉。',
    ],
    ['Page sharing is closed for now. Try again later.', '页面分享暂未开放，请稍后再试。'],
    [
      'This page has a file that cannot be shared, such as an installer, a program or an archive. Remove it and publish again.',
      '页面里有不能分享的文件，比如安装包、可执行文件或压缩包。去掉后再发布。',
    ],
    // `sharing` in yuyu.json says 访问密码 for the access code of a shared page.
    ['%@\nAccess code: %@', '%1$@\n访问密码：%2$@'],
    ['Access code', '访问密码'],
    ['Access code %@', '访问密码 %@'],
    ['Anyone with the link and its access code can open it.', '拿到链接和访问密码的人都能打开。'],
    ['Code', '访问密码'],
    ['Copies the access code', '复制访问密码'],
    ['Passcode: %@', '访问密码：%@'],
    [
      'Too many wrong codes were entered, so the page takes none for now. A new code lets people in again.',
      '输错访问密码的次数太多，页面暂时不再接受访问密码。换一个访问密码就能让大家重新进入。',
    ],
    ['with a code', '需访问密码'],
    ['Edit access code', '修改访问密码'],
    [
      'Leave blank for a random 4-character code, or enter 4–16 letters or numbers.',
      '留空就随机生成 4 位访问密码，也可以自己定 4–16 位字母或数字。',
    ],
    ['Always deny', '始终拒绝'],
    [
      'The access it asks for isn’t listed here. Find out what it needs before you allow it.',
      '这里没列出它要哪些权限，弄清楚再允许。',
    ],
    ['None', '无'],
    [PUBLISHING_AS, '将以 %@ 身份发布。'],
    ["A publisher name can't be only digits and hyphens.", '发布者名不能只有数字和连字符。'],
    ['Community Sponsored Pool regions', '中继节点'],
    [
      'The name, line and about are reviewed, so they can’t be edited here. Change your files and publish them with “New version…”. The new text replaces this once approved.',
      '名字、一句话描述和介绍都要审核，不能直接改。先改文件，再点「新版本…」发布，审核通过后一起换上。',
    ],
    // Single-window streaming, matching the Computer page on iOS.
    ['Takeover requires a current window image', '收到最新窗口画面后才能接管'],
    [
      '%@ is waiting. Hand back to let the agent continue, or take over again.',
      '%@ 在等你：交还让它继续，或再次接管',
    ],
    ['The computer did not respond in time. Try again.', '电脑未及时响应，请重试。'],
    ['The agent hasn’t selected a window yet.', '智能体还没选定窗口。'],
    ['The computer is no longer in use.', '当前没有使用电脑。'],
    ['No new picture arrived. Try again.', '未能及时收到画面，请重试。'],
    [
      'You canceled the connection to the sponsored node. No window images were sent.',
      '你已取消使用赞助节点，本次没有传输窗口画面。',
    ],
    [
      'Only the official relay is connected. It cannot carry window images. Try the same local network or a VPN.',
      '当前只连上官方中继，不能传窗口画面。可试同一局域网或 VPN。',
    ],
    [
      'Check the allowed nodes on both devices, or try the same local network or a VPN.',
      '请检查手机和电脑允许使用的节点，也可试同一局域网或 VPN。',
    ],
    [
      'No Remote Desktop node is available. Try the same local network or a VPN.',
      '暂无可传画面的远程桌面节点。可试同一局域网或 VPN。',
    ],
    [
      'Sign in on both devices to use a Remote Desktop node.',
      '请在手机和电脑上登录后再使用远程桌面节点。',
    ],
    ['Sign in to the same account on both devices.', '请在手机和电脑上登录同一账号。'],
    ['The node is at capacity. Try again later.', '节点带宽已满，请稍后重试。'],
    [
      'Close another viewing session for this account and try again.',
      '账号观看路数已满，请先关闭另一路画面。',
    ],
    ['Update Yuyu Code on the computer to see the window.', '请更新电脑上的鱼鱼 Code 以查看窗口。'],
    ['Update Yuyu Code on this device to see the window.', '请更新手机上的鱼鱼 Code 以查看窗口。'],
    [
      'Disconnected from the computer. Waiting to reconnect.',
      '与电脑的连接已断开，正在等待重新连接。',
    ],
    [
      'On the computer, enable Computer use in Settings and allow the agent to use this app.',
      '请在电脑的「设置 → Computer use」中开启「允许智能体使用这台电脑」，并允许使用此应用。',
    ],
    [
      'On the computer, enable the Remote Desktop plugin. In Settings → Remote Access → Remote Desktop, allow paired owner devices to control this computer.',
      '请在电脑上前往「设置 → 远程访问 → 远程桌面」，到市场启用插件并开启「允许已配对的主人设备控制此电脑」。',
    ],
    [
      'Approve the agent’s request to use this app on the computer.',
      '请在电脑上批准智能体使用此应用的请求。',
    ],
    [
      'Access to this window was denied or revoked. Check pairing and session access on the computer.',
      '无权查看此窗口，或授权已撤销。请在电脑上检查设备配对和会话权限。',
    ],
    [
      'On the Mac, open System Settings → Privacy & Security → Screen & System Audio Recording and allow Yuyu Code.',
      '请在 Mac「系统设置 → 隐私与安全性 → 录屏与系统录音」中允许鱼鱼 Code 录屏。',
    ],
    [
      `View only. To take over, open System Settings → Privacy & Security on the Mac and allow Yuyu Code under ${MAC_CONTROL.en}.`,
      `当前只能查看。要接管，请在 Mac「系统设置 → 隐私与安全性」的${MAC_CONTROL.zh}中允许鱼鱼 Code。`,
    ],
    [
      `In System Settings on the computer, check ${MAC_SCREEN.en} and ${MAC_CONTROL.en}, then try again.`,
      `请在电脑的系统设置里检查${MAC_SCREEN.zh}和${MAC_CONTROL.zh}，再重试。`,
    ],
    ['Restore the minimized window on the computer.', '窗口已最小化，请在电脑上恢复窗口。'],
    ['The window is hidden or on another desktop.', '窗口已隐藏或不在当前桌面。'],
    ['The window has closed.', '窗口已关闭。'],
    ['Unlock the computer to see this window.', '电脑已锁定，请先在电脑上解锁。'],
    [
      'This session is using the full screen. Only a single window can be shown here.',
      '当前在操作整个屏幕，这里只能显示单个窗口。',
    ],
    [
      'The agent is using another computer. Open the session on that computer.',
      '智能体正在操作另一台电脑，请在那台电脑上查看会话。',
    ],
    ['This computer cannot share an individual window.', '这台电脑不支持单窗口画面。'],
    ['Couldn’t capture or display this window. Try again.', '无法获取或显示窗口画面，请重试。'],
    [
      'The window image is too large. Make the window smaller and try again.',
      '画面压缩后仍过大，请缩小窗口再重试。',
    ],
    [
      'Someone else is controlling this window. Try again later.',
      '其他人正在控制此窗口，请稍后重试。',
    ],
    ['Control was released. Take over again to interact.', '控制权已释放，请重新接管。'],
    [
      'The picture changed. Check the latest image and try again.',
      '画面已变化，请确认最新画面后重试。',
    ],
    ['Tap the text field in this window again before typing.', '请重新点选窗口中的输入框再输入。'],
    [
      'This window is view only. Check the Remote Desktop plugin’s control permission on the computer.',
      '此窗口只支持查看。请检查电脑上「远程桌面」插件的控制权限。',
    ],
    ['This window can’t be shown right now. Try again.', '暂时无法显示窗口，请重试。'],
    ['Checking the window…', '正在确认窗口…'],
    ['Trying a direct connection…', '正在尝试直连…'],
    ['Trying a P2P connection…', '正在尝试 P2P 连接…'],
    ['Trying a Remote Desktop node…', '正在尝试远程桌面节点…'],
    ['Connected. Getting the window…', '已连上，正在获取窗口…'],
    ['Window unavailable', '暂时无法查看窗口'],
    ['Viewing only', '仅可查看'],
    ['Waiting for control…', '正在等待接管…'],
    ['Send up to 4,096 bytes at a time.', '每次最多发送 4096 字节，请分段输入。'],
    ['Refresh window', '刷新窗口'],
    ['This control can’t receive remote input.', '这个控件不支持远程输入。'],
    ['Type in this window', '在此窗口输入文字'],
    ['Remote Desktop node', '远程桌面节点'],
    // Extension approval preview rows (ExtensionPreview.kt).
    ['Activate', '启用'],
    ['Applied', '已应用'],
    ['Change extensions', '更改扩展'],
    ['Changed again', '已再次更改'],
    ['External', '外部'],
    ['Install extension', '安装扩展'],
    ['Low', '低'],
    ['Native code', '原生代码'],
    ['Risk', '风险'],
    ['Runs with your permissions', '以你的权限运行'],
    ['Runtime', '运行方式'],
    // The link to the website's guide to running a relay, which upstream has no text for.
    ['How to set up your own relay', '如何自建中继'],
    // A message on its way over a slow or broken connection, worded as Yuyu.xcstrings is.
    ['Handing over to %@…', '正在交给 %@…'],
    ['Slow connection. Waiting for %@…', '线路较慢，正在等 %@ 回应…'],
    ['Slow connection', '线路较慢'],
    ['Goes to %@ when it is back', '恢复连接后交给 %@'],
    [
      'The connection dropped before %@ answered. Check the conversation before you send this again.',
      '%@ 还没回应，连接就断了。再发之前，先看看对话里有没有这条。',
    ],
    // A session link opened before every computer has sent its session list.
    [
      "Can't open this session yet. %@ hasn't sent its list.",
      '暂时打不开这个会话，还没读到 %@ 的会话列表。',
    ],
    [
      "Can't open this session yet. Some computers haven't sent their lists.",
      '暂时打不开这个会话，还没读到部分电脑的会话列表。',
    ],
    // Any other link opened while computers are still connecting.
    ['Opening artifact…', '正在打开产物…'],
    ["Can't open this artifact yet. %@ hasn't answered.", '暂时打不开这个产物，%@ 还没有回应。'],
    [
      "Can't open this artifact yet. Some computers haven't answered.",
      '暂时打不开这个产物，部分电脑还没有回应。',
    ],
    [
      "Can't import this provider yet. %@ hasn't answered.",
      '暂时不能导入这个服务商，%@ 还没有回应。',
    ],
    // Asked before a Bot's change is thrown away, worded as Yuyu.xcstrings is.
    ['Discard this change?', '丢弃这次改动？'],
    [
      'This deletes its worktree and local branch on the computer, with anything not committed or pushed. This can’t be undone.',
      '电脑上的工作树和本地分支会被删掉，没提交、没推送的改动也一起删掉。无法恢复。',
    ],
    // Missing catalog keys referenced by Android UI.
    ['Changed the name on this phone only', '只改了这台手机上的名字'],
    ['Directory', '目录'],
    ['What it just said', '它刚刚说'],
    ['Ask for decision', '请求你做决定'],
    ['Show keyboard', '显示键盘'],
    ['Could not prepare session', '无法准备会话'],
    ["Can't run", '无法运行'],
    ['The turn failed', '本轮对话失败'],
    ['Host display is asleep and could not be woken.', '电脑显示器处于休眠状态，无法唤醒。'],
    ['No active display is available on the host computer.', '电脑上没有可用的活动显示器。'],
    [
      'Turn on Remote Desktop in Settings › Remote access on %@. Remote devices cannot enable it.',
      '请在 %@ 的“设置 › 远程访问”中开启远程桌面。远程设备无法代为开启。',
    ],
    // Untranslated entries that previously mirrored English.
    ['Computer use', '电脑操控'],
    ['Harness', '引擎'],
    ['Star', '标星'],
    ['Starring…', '正在标星…'],
    ['Starred', '已标星'],
    ['%lldd', '%lld 天'],
    ['%lldh', '%lld 小时'],
    ['Agent Plugins', '智能体插件'],
    ['Control', '控制'],
    ['Flow', '流程'],
    ['Responses', '响应'],
    ['System (request part)', '系统'],
    ['Authorization', '授权'],
    ['my-server', '我的服务器'],
    ['notes / inbox', '笔记 / 收件箱'],
    ['owner/repo', '所有者/仓库'],
    // Keep Chinese placeholder counts aligned with English templates.
    [
      '%lld %@ added or changed since this session started.',
      '自本次会话开始以来，这 %1$lld 项（%2$@）有新增或改动。',
    ],
    [
      '%lld %@ runs %@ itself once used, so Kettu shows no calls or tool changes for them.',
      '使用后这 %1$lld 个服务器（%3$@）由 %2$@ 自己运行，鱼鱼 Code 看不到其调用和工具变化。',
    ],
    [
      'This %@ is connected through the official Kettu relay right now. Turning it off will disconnect this %@ immediately while it switches over to your own relay or local network.',
      '这台 %1$@ 当前正通过官方中继连接。关闭后这台 %2$@ 会立即断开连接，并尝试切往你的自建中继或本地网络。',
    ],
    [
      'This %@ is connected through your own relay right now. Turning it off will disconnect this %@ immediately while it switches to the official Kettu relay or local network.',
      '这台 %1$@ 当前正通过你的自建中继连接。关闭后这台 %2$@ 会立即断开连接，并尝试切往官方中继或本地网络。',
    ],
    // Remove retired Pro relay tier wording from dormant relay strings.
    ['Official Relay (Pro)', '官方中继'],
    [
      'Prefers Official Relay (Pro) on this %@ and falls back automatically if unavailable.',
      '本 %@ 优先使用官方中继，不可用时自动切换至备用路线。',
    ],
    // Cross-platform Chinese wording aligned with ios-strings.json.
    ['As kettu:%@', '作为 yuyu:%@'],
    [
      "As kettu:%@. Kettu keeps a copy, so a change in the folder needs Update on the skill's page.",
      '作为 yuyu:%@ 交给智能体。鱼鱼 Code 保留一份副本，所以文件夹改了要在这个 Skill 的页上点更新。',
    ],
    ['Built into Kettu', '鱼鱼 Code 内置'],
    ['Share what you make with Kettu', '分享你用鱼鱼 Code 做的东西'],
    ['%@ is ready', '%@ 可以用了'],
    [
      'All chats, memory, files, and configuration will move to %@. Make sure no active tasks are running.',
      '所有对话、记忆、文件和配置都会移到 %@。请先确认没有正在运行的任务。',
    ],
    [
      'Its memory, files, and configuration will move to %@. Make sure no active tasks are running.',
      '记忆、文件和配置会移到 %@。请先确认没有正在运行的任务。',
    ],
    [
      'External channels are capped at Commands and never grant Full access.',
      '外部渠道最高仅限“命令”级别，绝不授予“完全访问”权限。',
    ],
    [
      'Its chats don’t move: they stay in Archived on %@, where you can read but not continue them.',
      '对话不会搬过去，会留在 %@ 的「已归档」里，只能在那台电脑上看，不能接着发。',
    ],
    [
      'Its chats don’t move: they will be permanently deleted from %@.',
      '对话不会搬过去，会从 %@ 上永久删除。',
    ],
    ['Keys not confirmed', '密钥待确认'],
    [
      'The key destination changed. Check it before saving again.',
      '密钥去处已变，请核对后再保存。',
    ],
    ["I've checked", '已核对'],
    ['Check the destination on your computer.', '请在电脑上核对去处。'],
    ['not confirmed', '待确认'],
    ['Confirm them on %@', '请在 %@ 上确认'],
    [
      'Agents can use it once you confirm its saved keys on %@.',
      '在 %@ 上确认已存的密钥后，智能体才能使用它。',
    ],
    ['Allow loopback port forwarding', '允许转发本机端口'],
    [
      'Also allow forwarding private LAN targets reachable from %@.',
      '同时允许转发 %@ 能访问到的局域网地址。',
    ],
    ['An MCP server', 'MCP 服务器'],
    ['Bot personas', 'Bot 人设'],
    ['Browse Discover', '浏览「发现」'],
    ['Credentials vault (E2EE)', '凭据库（端到端加密）'],
    ['Edit identity', '编辑身份'],
    ['Fork from here', '从这里分叉'],
    ['Fork session', '分叉会话'],
    ['From a GitHub repository', '从 GitHub 仓库'],
    ['From a folder on %@', '从 %@ 上的文件夹'],
    ['Hosts & relay preferences', '电脑和中继偏好'],
    ['Import what your agents set up', '导入你的智能体已有的配置'],
    ['In the Workflow menu', '在工作流菜单里'],
    [
      'Initialize end-to-end encrypted Cloud sync on %@ in Settings › Cloud sync, or transfer the key from an online paired computer.',
      '在 %@ 的「设置 › 云同步」里初始化端到端加密的云同步，或从一台在线的已配对电脑传输密钥。',
    ],
    ['Loading earlier runs…', '正在加载更早的运行…'],
    ['Memory (global, project & bot)', '记忆（全局、项目和 Bot）'],
    ['Nothing installed yet', '还没有安装任何内容'],
    ['Only selected', '仅选中的'],
    [
      'Paired devices can tunnel localhost ports on %@.',
      '已配对的设备可以转发 %@ 的 localhost 端口。',
    ],
    ['People usually start with', '大家通常先装'],
    ['Projects & scripts metadata', '项目和脚本信息'],
    ['Removes it from every agent on %@', '从 %@ 上的每个智能体中移除'],
    ['Settings & preferences', '设置和偏好'],
    ['Slash commands & roles', '斜杠命令和角色'],
    ['Using app', '正在使用应用'],
    ['View in Discover', '在「发现」中查看'],
    ['What it tells agents', '它给智能体的说明'],
    [
      'When an agent in this session uses an app on %@, that one window shows here live, and you can take over.',
      '当这个会话里的智能体使用 %@ 上的应用时，那个窗口会实时显示在这里，你可以接管。',
    ],
    ['Who can use it', '谁可以用'],
    ['You decide', '由你决定'],
    // Localized messages for structured client-side errors in yuyu-kit and RequestAnswers.
    ['This request changed. Review it and confirm again.', '请求已变更，请重新核对并确认。'],
    ['%@ took too long to answer. Try again.', '%@ 响应超时，请重试。'],
    ['Request is too large to send.', '请求体过大，无法发送。'],
    ["Device name can't be empty.", '设备名称不能为空。'],
    ['File not found on the host.', '在电脑上找不到这个文件。'],
    ['Access to this file was refused.', '没有权限访问这个文件。'],
    ['That path is a folder.', '这个路径是文件夹。'],
    ["Couldn't open this page. Try again.", '无法打开此页面，请重试。'],
    [
      'Yuyu Code on this computer does not support plugins yet. Update Yuyu Code on the host and try again.',
      '当前电脑上的鱼鱼 Code 版本不支持插件功能，请先更新主机端鱼鱼 Code 后重试。',
    ],
    ["Couldn't connect to %@. Try again.", '无法连接到 %@，请重试。'],
    ["This device isn't allowed to open that connection.", '这台设备无权建立此连接。'],
    ['Cached theme snapshot could not be read.', '无法读取已缓存的主题快照。'],
    ['Sign in to your Yuyu Code account to continue.', '请先登录鱼鱼 Code 账号。'],
    ['Sign-in was cancelled.', '已取消登录。'],
    ['Account service returned an unexpected error. Try again.', '账号服务返回异常，请稍后重试。'],
    ['Computer declined pairing.', '电脑拒绝了这次配对。'],
    ['Peer-to-peer connection failed. Try again.', '点对点连接失败，请重试。'],
    // Accessibility action for opening an attached composer image in the full-screen viewer.
    ['Open picture', '打开图片'],
    // Queued message reorder menu and TalkBack announcement copy.
    ['Drag to reorder', '拖动调整顺序'],
    ['Move to front', '移到最前'],
    ['Moved to position %lld', '已移到第 %lld 条'],
    // Limit card: what each of its buttons does, and when.
    [
      'Same-model account %@ is ready (%lld%% left) and can retry now. Another agent takes over from your next message.',
      '检测到同模型可用账号 %1$@（剩余 %2$lld%%），可以马上重试。换智能体的话，从你的下一条消息起接手。',
    ],
    [
      'Same-model account %@ is ready and can retry now. Another agent takes over from your next message.',
      '检测到同模型可用账号 %@，可以马上重试。换智能体的话，从你的下一条消息起接手。',
    ],
    [
      'Another agent can carry on in this session from your next message.',
      '可以换一个智能体在这个会话里继续，从你的下一条消息起接手。',
    ],
    [
      'Wait for the limit to reset, or view usage across your accounts.',
      '可等待限额重置，或打开用量查看各账号额度。',
    ],
    // What a session can still do once its worktree and branch are gone.
    ['Worktree and branch removed', '原工作树和分支已删除'],
    [
      'Your next message creates a new worktree from the latest default branch',
      '下一条消息会基于最新默认分支自动新建工作树继续',
    ],
    ['Retry runs the request again in a new worktree', '重试会在新工作树里重新执行这项任务'],
    // Personal Assistant (#408) mobile share, routing receipts, reassignment, deliverables, and artifact forwarding.
    // A key the app had before keeps its Chinese: another meaning takes a key of its own, ending in (assistant).
    ['Personal Assistant', '个人助理'],
    ['Personal Assistant (tab)', '个人助理'],
    ['Assistant', '助理'],
    ['Hand over', '交给它'],
    ['Save to draft', '放进草稿'],
    ['Hand over to', '交给'],
    ['It picks the right Bot and notifies you when done.', '它会挑对口的 Bot 去做，做完通知你'],
    ['Handles it directly and notifies you when done.', '直接交给它处理，做完通知你'],
    ['Add a note (optional)…', '补一句（可不填）…'],
    [
      'Computers are offline. It will be sent automatically once back online.',
      '电脑都不在线，上线后自动交出去',
    ],
    [
      '%@ is offline. It will be sent automatically once back online.',
      '%@ 当前离线，上线后自动交出去',
    ],
    ['Queued for %@. It will send once %@ is back online.', '已放进待发，%2$@ 上线后自动交给 %1$@'],
    [
      'May have already been sent. Check the conversation before retrying.',
      '可能已发送，请确认对话后再重试。',
    ],
    ["Couldn't send to %@: %@", '没交给 %1$@：%2$@'],
    ['Waiting for %@ to come online', '等待 %@ 上线后自动交给它'],
    ['Queued locally', '待发送'],
    ['Sending… (assistant)', '正在交给它…'],
    ['Removed from outbox', '已从待发移除'],
    [
      'Computer is offline. Will send automatically once it is back.',
      '电脑不在线，上线后会自动交出去',
    ],
    ['Pair a computer in Yuyu Code first', '先在鱼鱼 Code 里配对一台电脑'],
    ['Open Yuyu Code', '打开鱼鱼 Code'],
    ['No Personal Assistant set up yet', '还没有设置个人助理'],
    [
      'Pick a Bot below, or set a Personal Assistant in Bot settings.',
      '可以先在下面选一个 Bot，或在 Bot 设置里指定个人助理。',
    ],
    ['Handed to %@ (assistant)', '交给 %@'],
    ['Doing it itself', '自己做'],
    ['%@ does it itself', '%@ 自己做'],
    ['What it did so far is kept', '做过的都还在，可以接着做'],
    ['Reassign', '改派'],
    ['Reassign to', '改派给'],
    ['Reassign to %@', '改派给 %@'],
    [
      'The original request is no longer available after a restart. Add a short task description to reassign.',
      '电脑重启后原始任务内容已不可用，请补一句任务说明再改派。',
    ],
    ['Describe the task to re-run…', '补一句要继续办的事…'],
    ['Current (assistant)', '现在是它'],
    ['Runs in a clean conversation and brings the result back', '开一个新会话，干完把结果带回来'],
    ['Remember for similar tasks', '以后类似的活也这样派'],
    ['Future similar tasks will go to your chosen Bot first.', '以后类似的活优先交给你选的 Bot'],
    ['Reassigned to %@', '已改派给 %@'],
    ['Reassigned', '已改派'],
    ['Hand to someone else', '交给别人'],
    ['Where it runs', '在哪做'],
    ['Why it was picked', '为什么交给它'],
    ['What it can see', '它能看到'],
    ['Hide details', '收起详情'],
    ['%@ will start once online', '%@ 上线后自动开始'],
    ['Handed back', '交回了'],
    ["Couldn't finish", '没做成'],
    ['Jump to result', '跳到结果'],
    ['Unavailable (paused)', '已暂停'],
    ['Unpause this Bot before reassigning work to it.', '请先恢复该 Bot，再把活改派给它。'],
    ['This Bot is paused and will resume once unpaused.', '该 Bot 已暂停，恢复后才会开始。'],
    ['Only you can change this while the computer is online.', '电脑在线时才能改派。'],
    ['%@ delivered', '%@ 交回了'],
    ["%@ couldn't finish", '%@ 没做成'],
    ['Took %@', '用了 %@'],
    ['Send back (assistant)', '发回去'],
    ['Send back to %@', '发回给 %@'],
    ['Ask for changes', '让它再改改'],
    ['Suggested reply', '可以这样回'],
    ['Suggested reply to %@', '可以这样回 %@'],
    ['Copy reply', '复制回话'],
    ['Copy summary', '复制摘要'],
    ['Share files…', '分享文件…'],
    [
      'Open the Android share sheet to forward to WeChat, Feishu, or other apps',
      '调起系统分享，发到微信、飞书或其他应用',
    ],
    ['Share PDF only', '只发 PDF'],
    ['Easy to open on any phone', '对方在手机上也能直接打开'],
    ['Paste this after sending the file', '发完文件后直接粘贴这段话'],
    ['Copied reply', '已复制回话'],
    ['Loading deliverables…', '正在加载文件…'],
    [
      'Source computer is offline. Available once it comes back online.',
      '源电脑离线，上线后可查看',
    ],
    ['Spreadsheet', '表格'],
    ['Document', '文档'],
    ['Slides (assistant)', '演示文稿'],
    ['Web page', '网页'],
    ['Canvas', '画布'],
    ['Revise “%@”: ', '请基于《%@》继续修改：'],
    ['Ask assistant to revise', '让助理继续改'],
    ['Forward to another app', '转发到其他应用'],
    ['Share file…', '分享文件…'],
    ['Share HTML file…', '分享网页文件…'],
    ['Share summary', '分享文字摘要'],
    ['View deliverable', '查看产物'],
    ['%@ and %lld more deliverables · Tap to view', '《%1$@》等 %2$lld 份结果 · 点开查看'],
    ['%@ · Tap to view', '《%@》· 点开查看'],
    ['%lld deliverables ready · Tap to view', '产出 %lld 份结果 · 点开查看'],
    ['Tap to view the result', '点开查看结果'],
    ['Send me a chat, screenshot, or file', '把要办的事丢给我：聊天、截图、文件都行'],
    [
      'Hands matching tasks to your Bots, or runs them in a clean session and brings results back.',
      '顺手的活交给对口的 Bot，其余自己开会话做完把结果带回来。',
    ],
    ['Can hand off to:', '可以交给这些 Bot：'],
    [
      'No other Bots yet — it will handle tasks in clean sessions for you.',
      '现在还没有别的 Bot，活都由它自己开会话做。',
    ],
    ['Turn a customer chat into a clean quote sheet', '把客户聊天整理成报价单'],
    ["Summarize this week's updates into a weekly report", '把这周进展整理成周报'],
    ['Check why the order export returned 500', '查一下后台导出订单为什么报 500'],
    ['Set as Personal Assistant', '设为个人助理'],
    ['Remove Personal Assistant role', '取消个人助理身份'],
    ['Set as your Personal Assistant', '已设为个人助理'],
    ['Removed Personal Assistant role', '已取消个人助理身份'],
    ['Forwarded', '已转发'],
    ['Forward (assistant)', '转发'],
    ['Hand to another Bot', '交给别人'],
    ['Waiting for computer (assistant)', '等电脑'],
    ['Returned', '交回了'],
    ['Where (assistant)', '在哪做'],
    ['Why this pick', '为什么交给它'],
    ['Can see', '它能看到'],
    ['You can reassign once the computer is back online.', '电脑重新上线后就可以改派了。'],
    ['Reassignment undone', '已撤销改派'],
    ['This job has already been reassigned.', '这项活已经改派过了。'],
    ['That Bot reached its daily task limit.', '该 Bot 今天已达到任务上限。'],
    ['You reached your current plan limit.', '当前套餐额度已用完。'],
    ['That Bot cannot accept handed-off work.', '该 Bot 不接收转交的活。'],
    ['This item is no longer available.', '该内容已不可用。'],
    [
      'The computer did not respond. Check its connection and try again.',
      '电脑未响应，请检查连接后再试。',
    ],
    ['This action is no longer available for the current status.', '当前状态下无法执行该操作。'],
    ['%@ stayed offline', '%@ 一直没上线'],
    ['No one answered within 24 hours', '24 小时内没人回应'],
    ['Send all %lld files to another app', '把这 %lld 份文件一起发到其他应用'],
    ['Send to WeChat, Feishu, or another app', '发到微信、飞书或其他应用'],
    ['Plain text without Markdown formatting', '复制纯文本，不带 Markdown 符号'],
    ['Send plain-text summary to another app', '把纯文本总结发到其他应用'],
    ['Handed over to %@', '已交给 %@'],
    ['%@ asks you', '%@ 问你'],
    ['%@ asks you: %@', '%1$@ 问你：%2$@'],
    ['%@ asked: %@', '%1$@ 问：%2$@'],
    ['You answered: %@', '你答了：%@'],
    ['You skipped it', '你跳过了'],
    ['Hand off to Bot', '转交给 Bot'],
    [
      'Queued for %@. It will send next time you open Yuyu Code.',
      '已暂存，下次打开鱼鱼 Code 时发给 %@',
    ],
    [
      'Computers are offline. It will send next time you open Yuyu Code when a computer is online.',
      '电脑都不在线，下次打开鱼鱼 Code 且电脑上线时自动发出',
    ],
    [
      '%@ is offline. It will send next time you open Yuyu Code when it is online.',
      '%@ 当前离线，下次打开鱼鱼 Code 且电脑上线时自动发出',
    ],
    [
      'Waiting for %@ (sends next time you open Yuyu Code)',
      '等 %@ 上线（下次打开鱼鱼 Code 时自动发出）',
    ],
    [
      '%@ characters too long. Before version 0.2.7, Yuyu Code on %@ takes at most %@ at once: update it, or save this to the draft and shorten it there.',
      '超出 %@ 字。%@ 上的鱼鱼 Code 在 0.2.7 之前一次最多收 %@ 字：先更新它，或放进草稿改短后再发。',
    ],
    ['Daily limit', '每日上限'],
    ['Goes into the draft once %@ is connected', '等 %@ 连上后放进草稿'],
    ["Couldn't add this to the draft", '没能放进草稿'],
    [
      "Couldn't save this to the draft. Check the free space on this phone.",
      '没能存进草稿，看看手机空间还够不够',
    ],
    // Remote Desktop's toolbar, mouse keys and Controls panel, named as on iPhone and HarmonyOS.
    ['All windows', '展开所有窗口'],
    ['Desktop (remote desktop)', '显示桌面'],
    ['Controls (remote desktop)', '操作'],
    ['Touch (remote desktop)', '屏幕触控'],
    ['Pointer (remote desktop)', '鼠标指针'],
    ['Hide keyboard (remote desktop)', '收起'],
    ['View only', '仅观看'],
    ['Privacy screen', '隐私屏'],
    ['Only the device in control can uncover the screen', '正在控制的那台设备才能撤掉隐私屏'],
    [
      'Couldn’t cover %@’s screen. People nearby can still see it.',
      '没能盖住 %@ 的屏幕，旁边的人还看得到。',
    ],
    ['Voice input', '语音输入'],
    ['Switch display', '换显示器'],
    ['Switch node', '切换节点'],
    ['%@ · In use', '%@ · 使用中'],
    ['Connected directly. No node is needed.', '现在是直连，用不上节点'],
    ['Couldn’t switch nodes.', '未能切换节点。'],
    ['Return to %@', '返回%@'],
    ['Fit screen', '适合屏幕'],
    ['Pointer speed', '指针速度'],
    ['Show mouse buttons', '显示鼠标按键'],
    ['Crisp', '清晰'],
    ['Left mouse button', '鼠标左键'],
    ['Right mouse button', '鼠标右键'],
    ['Middle mouse button', '鼠标中键'],
    ['Scroll wheel', '滚轮'],
    ['Scroll up', '向上滚动'],
    ['Scroll down', '向下滚动'],
    ['Wait until the computer is connected.', '连上电脑后才能用。'],
    ['View only is on. Turn it off in Controls.', '仅观看已打开，可以在「操作」里关掉。'],
    ['%@ is controlling. Take over in Controls.', '%@ 正在控制，可以在「操作」里接管。'],
    ['You are only viewing. Take control in Controls.', '现在只能观看，可以在「操作」里开始控制。'],
    // Cloud sync on a computer, worded as on HarmonyOS (YuyuCloudSyncText.ts).
    ['Not synced', '尚未同步'],
    ['Waiting for you (sync)', '等你处理'],
    [
      'The content on this computer was synced with another account. Confirm on the computer whether to merge it.',
      '这台电脑上的内容之前和另一个账号同步过。要不要合并到现在的账号，请在电脑上确认。',
    ],
    [
      'The synced content in the cloud was reset. Confirm on the computer to go on syncing.',
      '云端的同步内容被重置过。请在电脑上确认，之后会继续同步。',
    ],
    [
      'The cloud content has a new recovery code. Enter it on the computer.',
      '云端内容的恢复码换过了。请在电脑上输入新的恢复码。',
    ],
    ['The current account plan does not include cloud sync.', '当前账号不支持云同步。'],
    ['Extra content', '扩展内容'],
    ['Other content', '其他内容'],
    ['No name', '没有名称'],
    ['see why on the Cloud sync page of the computer', '原因请到电脑的云同步页查看'],
    ['%@ asks %@ for the sync key', '%1$@ 向 %2$@ 请求同步密钥'],
    ['The other computer', '另一台电脑'],
    ['the other computer', '另一台电脑'],
    [
      'Security code %@. Check that %@ shows the same one, and confirm there in Settings › Cloud sync.',
      '安全码 %1$@。请到 %2$@ 的「设置 › 云同步」核对同一个安全码并确认。',
    ],
    [
      'Security code %@. Check that %@ shows the same one, and confirm on %@ in Settings › Cloud sync.',
      '安全码 %1$@。请核对 %2$@ 上是同一个安全码，再到 %3$@ 的「设置 › 云同步」确认。',
    ],
    [
      'Official models are turned off and no model provider is enabled. Enable one in Agent Settings on your computer.',
      '官方模型已关闭，且未启用模型服务商。请在电脑端智能体设置中开启。',
    ],
    // Model provider, worded as on the desktop.
    ['Could not create provider', '无法创建模型服务商'],
    ['Loading model providers…', '正在加载模型服务商…'],
    ['Model providers are not supported by this computer.', '此电脑不支持模型服务商管理。'],
    [
      "Not selected by any agent yet. Choose model providers on each agent's page.",
      '暂未被任何智能体选用。请在各智能体页面选择模型服务商。',
    ],
    ['Provider removed', '模型服务商已移除'],
    [
      "Providers supply endpoints, keys, and models. Choose which providers an agent uses on that agent's page.",
      '模型服务商提供端点、密钥与模型。请在各智能体页面选择要使用的服务商。',
    ],
    ['Remove provider', '移除模型服务商'],
    ['Rename provider', '重命名模型服务商'],
    ['This model provider was removed.', '此模型服务商已被移除。'],
    // Provider alone, the short form of model provider.
    ['%@ is offline. Connect to import this provider.', '%@ 已离线。连接后再导入此服务商。'],
    [
      'Agents using this provider will stop working until a new key is set.',
      '使用此服务商的智能体将停止工作，直到重新设置密钥。',
    ],
    ['Custom API provider', '自定义 API 服务商'],
    ['Invalid provider import link.', '服务商导入链接无效。'],
    ['Load provider presets', '加载服务商预设'],
    ['Loading provider…', '正在加载服务商…'],
    [
      'No computer connected. Pair a computer first to import this provider.',
      '未连接任何电脑。请先配对一台电脑再导入此服务商。',
    ],
    [
      'This removes the provider and its stored key from this computer.',
      '将从此电脑移除该服务商及其保存的密钥。',
    ],
    ['Add a provider', '添加服务商'],
    ['Add provider', '添加服务商'],
    ['Couldn’t read providers.', '无法读取服务商。'],
    [
      'Hold a provider for Use and Log out. An API key goes to %@, where OpenCode stores it. Signing in with a plan opens a browser, so it is done on the computer.',
      '长按一个服务商可以使用或退出登录。API key 会交给 %@，由 OpenCode 保存。用套餐登录要打开浏览器，所以在电脑上进行。',
    ],
    [
      "It can tap, type and take screenshots, and the screenshots go to the agent's model provider.",
      '它可以点按、输入和截屏，截图会交给智能体的模型服务商。',
    ],
    ['No provider is connected yet.', '还没有连接服务商。'],
    ['No provider matches.', '没有匹配的服务商。'],
    ['OpenCode reported no providers.', 'OpenCode 未提供服务商信息。'],
    [
      'OpenCode stores the key on %@. Kettu uses it only to read usage from this provider, and this %@ keeps no copy.',
      'key 由 OpenCode 保存在 %1$@ 上。鱼鱼 Code 仅用它向这个服务商查询用量，这台 %2$@ 不留副本。',
    ],
    ['Subscription expiry', '订阅到期'],
    ['A subscription needs your attention.', '有个订阅要你处理'],
    ['When a plan stops or expires in 7 days or 1 day', '订阅停了，或者还有 7 天、1 天就到期'],
    ['Plan stopped', '已停'],
    ['Plan: Resets %@', '%@ 后重置'],
    ['Plan: Ended', '已停'],
    ['Renews today', '今天续费'],
    [
      'Approximate dates are based on the start date. Check the provider’s website. Tap an account to edit.',
      '写「约」的日期是按开通日推算的，实际以官网为准。点开账号可以改。',
    ],
    ['Ended %@', '%@停了'],
    ['Detected %@', '%@发现的'],
    ['Not renewed or payment failed. Detected %@.', '没续费，或者扣款没成。%@ 发现的。'],
    [
      'Not renewed or payment failed. New sessions can’t start.',
      '没续费，或者扣款没成。现在开不了新会话。',
    ],
    ['Sign-in expired. Sign in again on %@.', '登录过期了。到 %@ 上重新登录。'],
    ['New sessions can’t start after that.', '到期后开不了新会话。'],
    ['Ends today', '今天到期'],
    ['Ends tomorrow', '明天到期'],
    ['Ends in %lld days', '%lld 天后到期'],
    ['Ends %@', '%@到期'],
    ['Plan: %lld days left', '还有 %lld 天'],
    ['No new date has been confirmed', '还没核对到新日期'],
    ['Set by you', '你填的'],
    ['From the vendor’s sign-in', '来自官网的登录信息'],
    [
      'Estimated from the subscription start date. Check the provider’s website',
      '按开通日每月续一次推算，实际以官网为准',
    ],
    ['No date in the sign-in', '登录信息里没有日期'],
    ['Set end date', '填到期日'],
    ['Plan: %@.', '%@。'],
    ['Plan: %@. %@', '%1$@。%2$@'],
    ['Plan: Ended %lld', '已停 %lld'],
    ['Plan: Sign in %lld', '要登录 %lld'],
    ['Plan: Ending soon %lld', '快到期 %lld'],
    ['Recheck', '重新检查'],
    ['Manage subscription', '管理订阅'],
    ['Choose another account', '换个账号'],
    ['%lld routines', '%lld 个定时任务'],
    ['%lld Bots', '%lld 个 Bot'],
    ['%@, %@ (plan impact)', '%1$@、%2$@'],
    ['%@. Resumes after renewal.', '%@，续好以后自己接着跑'],
    ['Skip advance reminders. You’ll still hear if it stops.', '到期前不提醒，没续上才告诉你'],
    ['No computer that can edit this account is online', '没有能改这个账号的电脑在线'],
    [
      'Choose the date shown on the website. It stays on %@ and isn’t sent elsewhere.',
      '照官网上写的那天选。只记在 %@ 上，不会传到别处。',
    ],
    ['The date and email stay on %@ only.', '日期和邮箱只存在 %@ 上。'],
    ['Usage windows', '限额窗口'],
    ['Limits are unavailable after the plan ends', '停了以后读不到'],
    ['Last read %@', '上次读取 %@'],
    ['Offline · Last read %@', '已离线 · 上次读取 %@'],
    ['Last read %@: %@.', '最后一次是%1$@ 读的：%2$@。'],
    ['%@: %@ used', '%1$@用了 %2$@'],
    ['Plan: Try again', '再试'],
    ['Plan stopped · %@', '%@ 发现订阅已停'],
    ['The plan ended or a payment failed.', '没续费，或者扣款没成。'],
    ['Plan: Sign in again', '要重新登录'],
    ['Sign in again on %@', '请在 %@ 上重新登录'],
    ['Sign in with a device code', '用设备码登录'],
    ['Expires today', '今天到期'],
    ['Expires tomorrow', '明天到期'],
    ['Expires in %lld days', '%lld 天后到期'],
    ['Plan: Expires %@', '%@到期'],
    ['Renews %@', '%@续费'],
    ['around %@', '约%@'],
    ['As of %@', '截至%@'],
    ['%@ · Entered by you', '%@（你填的）'],
    ['%@ has passed', '%@过了'],
    ['%@ has passed. Awaiting confirmation.', '%@过了，还没核对到新日期'],
    ['Waiting for the next estimate', '等待电脑更新推算日期'],
    ['No expiry date yet', '还没有到期日'],
    ['From the provider’s sign-in information', '来自服务商的登录信息'],
    ['Estimated from the monthly start date', '按开通日逐月推算，实际以官网为准'],
    ['Entered by you', '你填的'],
    [
      'Approximate dates are based on the start date. Check the provider’s website.',
      '写「约」的日期是按开通日推算的，实际以官网为准。',
    ],
    ['1 account needs your attention', '1 个账号要你处理'],
    ['%lld accounts need your attention', '%lld 个账号要你处理'],
    ['Stopped %lld · Sign in %lld · Expiring %lld', '已停 %lld · 要登录 %lld · 快到期 %lld'],
    ['Plan: Needs your attention', '要你处理'],
    ['Plan: Other accounts', '其余'],
    ['Plan: Open website', '打开官网'],
    ['View usage for this account', '看这个账号的用量'],
    ['Renews automatically', '会自动续费'],
    ['Only remind me if renewal fails.', '到期前不提醒，没续上才告诉你。'],
    ['Use default renewal setting', '恢复默认续费设置'],
    ['Set date', '填日期'],
    ['Change date', '改日期'],
    ['Clear date', '清除手填日期'],
    ['This date has passed. You can still save it.', '这个日期已经过了，仍可保存。'],
    ['Saved only on %@', '只保存在 %@ 上'],
    ['Routines · %lld', '%lld 个定时任务'],
    ['Bots · %lld', '%lld 个 Bot'],
    ['Will stop when the plan ends', '到期后会停下来的'],
    ['Already stopped', '已经停下来的'],
    [
      'Choose a routine or Bot, then select its new account.',
      '选择定时任务或 Bot，再为它选择新账号。',
    ],
    ['Routines on %@', '%@ 上的定时任务'],
    ['Reset credits · %lld', '%lld 次重置额度'],
    ['Reset credits', '重置额度'],
    ['Could not update %@', '%@ 更新失败'],
    ['Sign in with a verifiable account to edit this plan.', '登录并确认账号归属后才能修改订阅。'],
    ['No matching computer is online', '还没有能修改这个账号的在线电脑'],
    ['This account is no longer available. Select it again.', '这个账号已不可用，请重新选择。'],
    ['Reading plan limits…', '正在读取套餐限额…'],
    ['Plan limits unavailable while offline', '电脑离线，暂时读不到套餐限额'],
    ['Reading limits timed out', '读取限额超时'],
    ['Could not reach the provider', '连不上服务商'],
    ['Access to limits was denied', '服务商拒绝了读取请求'],
    ['Could not read plan limits', '没能读取套餐限额'],
    ['Providers', '服务商'],
    ['Search providers', '搜索服务商'],
    [
      'Search the providers OpenCode knows, then add an API key. OpenCode stores it on %@; Kettu uses it only to read usage from that provider.',
      '搜索 OpenCode 支持的服务商，然后添加 API key。key 由 OpenCode 保存在 %@ 上；鱼鱼 Code 仅用它向对应服务商查询用量。',
    ],
    ['Your own key and provider, in place of a sign-in.', '用你自己的 key 和服务商，代替登录。'],
    ['Results', '结果'],
    ['Open this run', '打开这次运行'],
    ['By hand', '手动'],
    ['Earlier runs', '更早的运行记录'],
    ['Finished without leaving a message.', '已完成，没有留下内容。'],
    ['Last ^[%lld run](inflect: true)', '最近 %lld 次'],
    ['%lld succeeded', '成功 %lld'],
    ['%lld skipped', '跳过 %lld'],
    ['Skipped ^[%lld time](inflect: true), near the plan limit', '跳过 %lld 次，额度快用完了'],
    [
      'Skipped ^[%lld time](inflect: true), %@ of the plan limit used',
      '跳过 %1$lld 次，套餐额度用了 %2$@',
    ],
    ['First run %@. Tap Run now to try it first.', '第一次在%@。点「现在跑」可以先试一次。'],
    ['Hasn’t run yet', '还没跑过'],
    ['<1 min', '不到 1 分钟'],
    ['in <1 min', '不到 1 分钟后'],
    ['Stop requested', '已请求停止运行'],
    ['Failed to stop run', '停止运行失败'],
    ['Couldn’t load artifacts', '没能读取产物'],
    ['Increase interval', '增加间隔'],
    ['Decrease interval', '缩短间隔'],
    ['Select at least one day', '至少保留一天'],
    ['This computer is offline. Changes can’t be saved.', '电脑离线，无法保存修改。'],
    ['This routine changed. Review it and confirm again.', '任务已被修改，请重新确认'],
    ['Failed to save routine', '保存修改失败'],
    [
      'Save “Edit and run commands” first to enable Full access.',
      '请先保存「可以改项目并运行命令」，再确认完全访问。',
    ],
    ['Anything else needs your approval.', '除此之外的事，运行时都会先问你。'],
    [
      'Each project session uses the lower of this routine’s permissions and the Bot’s grant for that target. The Bot’s own workspace is limited to editing and running commands.',
      '每个项目会话都按本任务的权限和 Bot 对该目标的授权中较低的一档运行。Bot 自己的工作目录最高只允许编辑并运行命令。',
    ],
    ['Full access was not saved.', '完全访问未保存。'],
    ['Once on, runs %@', '打开以后，%@ 跑'],
    ['Once, ran %@', '只一次，%@ 跑过了'],
    ['%@ used, resumes %@', '额度用了 %1$@，%2$@ 恢复'],
    ['%@ used, paused', '额度用了 %@，先停着'],
    ['Who runs it', '由谁运行'],
    ['What it can do', '允许做的事'],
    ['What %@ can do', '%@ 能做的事'],
    [
      'Anything else needs your approval. The run stops at the time limit, including time spent waiting for approval.',
      '除此之外的事，运行时都会先问你。到时限就停止，等你批准的时间也算在内。',
    ],
    ['Routine no longer exists', '该定时任务已不存在'],
    ['Routine deleted', '已删除定时任务'],
    ['Failed to delete routine', '删除失败'],
    ['Run started', '已触发运行'],
    ['Could not start run', '启动运行失败'],
    ['%@ (copy)', '%@（副本）'],
    ['The change wasn’t saved.', '修改未保存。'],
    ['Current value on the computer', '电脑上的当前内容'],
    ['Ask %@ to fix it', '让 %@ 修复'],
    ['Failed ^[%lld time](inflect: true) in a row', '没跑成，连着 %lld 次了'],
    ['Waiting %@', '等了 %@'],
    ['Wants to open %@', '想打开 %@'],
    ['^[%lld request](inflect: true) need your OK', '有 %lld 件事等你点头'],
    [
      'The routine “%@” failed. Find out why and fix it.\n\nPrompt\n%@\n\nFailure\n%@',
      '定时任务“%1$@”没跑成。请找出原因并修复。\n\n它收到的提示词\n%2$@\n\n停止的原因\n%3$@',
    ],
    // Consistent Chinese wording: singular Bot and localized term for coding agents.
    ['%@ · Agent tools', '%@ · 智能体工具'],
    [
      '%@ opens in the browser there. Kettu keeps the sign-in; agents never see it.',
      '将在那台电脑的浏览器中打开 %@。鱼鱼 Code 保管登录状态，智能体永远看不到凭据。',
    ],
    ['%lld agents need you to sign in again', '%lld 个智能体登录已过期，需要重新登录'],
    ['Accept handoffs from other Bots', '接受其他 Bot 的任务移交'],
    ['Active Bots', '活跃 Bot'],
    ['Agent & model', '智能体与模型'],
    ['Agent is using', '智能体正在使用'],
    ['Agent question', '智能体提问'],
    ['Agent tools', '智能体工具'],
    ["Agents can't use %@ until you sign in again", '重新登录前，智能体无法使用 %@'],
    ['Agents reach %@ through Kettu, at %@.', '智能体通过鱼鱼 Code 访问 %1$@（%2$@）。'],
    ['All agents (%lld)', '全部智能体 (%lld)'],
    [
      'Bind these channels to a Bot in Bots to chat with agents from external apps.',
      '在 Bot 设置中绑定这些渠道，即可从外部聊天软件与智能体对话。',
    ],
    ['Bots', 'Bot'],
    ['Bots active in %@', '在 %@ 中活跃的 Bot'],
    [
      'Bots selected here may still hand work to %@ when you ask them directly.',
      '当你直接指示时，此处选中的 Bot 仍可将任务移交给 %@。',
    ],
    ['Choose agent', '选择智能体'],
    [
      "Choose which agents receive this plugin's tools in new sessions.",
      '选择哪些智能体在新会话中获得该插件提供的工具。',
    ],
    ['Clean up idle Bots', '清理闲置 Bot'],
    ['Connect and manage bots using these channels on %@', '在 %@ 上绑定并管理使用这些渠道的 Bot'],
    ["Couldn't clean up Bots", '无法清理 Bot'],
    ["Couldn't update tool agents for %@: %@", '无法更新 %1$@ 的工具智能体分配：%2$@'],
    [
      'Discovered in agents’ own skill folders. Importing copies the skill into Kettu without removing the original.',
      '发现自各智能体自身的 Skill 目录。导入会复制到鱼鱼 Code 统一库，不会删除原文件。',
    ],
    [
      'Enter a short code at %@. Kettu keeps the sign-in; agents never see it.',
      '在 %@ 输入简短验证码。鱼鱼 Code 保管登录状态，智能体永远看不到凭据。',
    ],
    [
      'Kettu only lists these. Change them where the agent keeps them.',
      '鱼鱼 Code 仅作只读展示，请在对应智能体中修改。',
    ],
    ['Managed by agents', '由智能体管理'],
    ['Meet Kettu Bots', '认识鱼鱼 Code Bot'],
    ['No Bots working here', '此处暂无运行中的 Bot'],
    ['Open Bots', '前往 Bot'],
    [
      'Pages, documents, and slides agents write for this work show here.',
      '智能体为当前工作生成的页面、文档和幻灯片会显示在这里。',
    ],
    ['Permission requests and agent questions', '智能体请求授权或提问'],
    [
      'Private Bots stay hidden from other Bots and only accept private owner chats (no groups or webhooks).',
      '私密 Bot 对其他 Bot 隐藏，仅响应主人私聊（不接收群聊或 Webhooks）。',
    ],
    ['Ready · Every agent', '可用 · 所有智能体'],
    ['Review updated tools before agents run them', '在智能体调用前先审查更新后的工具'],
    ['Show Bots', '显示 Bot'],
    ['Switching branches is disabled while the agent is running.', '智能体运行时无法切换分支。'],
    ['Target agent', '目标智能体'],
    [
      'The agent already continued with the recommended default. Leave it as is, or pick another option to redirect it.',
      '智能体已先按推荐默认继续执行。确认无误可保持默认，换选或补充说明会通知它调整。',
    ],
    [
      "They set these up themselves, so your other agents can't use them yet.",
      '这些是它们各自配置的，其他智能体目前还无法使用。',
    ],
    ['Undone — asked the agent to hold off', '已撤回，已通知智能体先别做'],
    ['Uses agent tools', '使用智能体工具'],
    [
      'You hold %lld resets, or another agent can carry on in this session.',
      '你有 %lld 次重置额度，或者换一个智能体在此会话继续。',
    ],
    [
      'You hold 1 reset, or another agent can carry on in this session.',
      '你有 1 次重置额度，或者换一个智能体在此会话继续。',
    ],
    ['Your Bots', '你的 Bot'],
    ['Your last request was declined. Check the digits this time.', '上次被拒绝了，这次核对数字'],
    [
      'Voice input was interrupted, and the recognized text wasn’t kept.',
      '语音输入已中断，识别到的文字没有保留。',
    ],
    [
      'This server doesn’t support leaving a team from your phone yet. Leave from your computer, or ask an admin to update the server.',
      '这台服务器还不支持在手机上退出团队。请在电脑上退出，或请管理员更新服务器。',
    ],
    [
      'Your running tasks here will stop. Code on your computers, including undelivered changes, will be kept, but you may lose access to it in the app. To review or deliver your work first, cancel and use your computer.',
      '你在这里运行的任务会停止。电脑上的代码和未交付的改动都会保留，但退出后可能无法再从应用里找到它们。要先检查或交付，请取消退出，去电脑上处理。',
    ],
    [
      'Your company’s settings don’t allow cloud speech recognition.',
      '公司的设置不允许使用云端语音识别。',
    ],
    [
      'These projects will still have members. Counts include you.',
      '以下项目在你退出后仍有其他成员。当前人数包含你本人。',
    ],
    [
      'Membership changed or the preview expired. Tap Leave team to review the projects again.',
      '成员已变化或预览已过期。请再点一次“退出团队”，重新核对项目。',
    ],
    [
      'The server can’t verify which projects you’d leave. You’re still in the team.',
      '服务器无法核实你将退出哪些项目。你仍在团队中。',
    ],
    [
      'Too many requests. Wait before reviewing the projects again.',
      '请求过于频繁，请稍后重新核对项目。',
    ],
    [
      'Sign in again or use another approved device to leave.',
      '请重新登录或换一台已核准的设备退出。',
    ],
    [
      'Couldn’t confirm whether you left. Saved content is hidden until membership is verified.',
      '暂时无法确认是否已退出。已隐藏缓存内容，核实成员身份后再显示。',
    ],
    ['Minimum context usage', '最低上下文占用'],
    [
      "Automatically compact Google Antigravity sessions after a turn once context usage reaches this percentage (default 85%; choose Off to disable). Independent of agy's built-in compaction and the Idle sessions switch.",
      'Google Antigravity 一轮结束后，上下文占用达到该比例就自动压缩（默认 85%；选「关闭」可停用），与 agy 内置压缩和「空闲会话」开关互不影响。',
    ],
    [
      'Only compact idle sessions once context usage reaches this percentage of the window.',
      '空闲会话的上下文占用达到该比例后，才自动压缩。',
    ],
    [
      'Also compact sessions using a 5-minute prompt cache. Off by default because short caches expire quickly.',
      '同时覆盖 5 分钟短缓存的空闲会话。短缓存过期很快，默认关闭。',
    ],
    [
      'Currently supported for Claude Code (1-hour prompt caches by default; 5-minute short caches are skipped unless enabled below). Google Antigravity threshold auto-compaction is configured on its own agent page and is unaffected.',
      '目前支持 Claude Code（默认针对 1 小时提示词缓存；5 分钟短缓存需在下方开启）。Google Antigravity 的阈值自动压缩在其智能体页面单独配置，不受此开关影响。',
    ],
    ['Automatic compaction at threshold cancelled', '已取消阈值触发的自动压缩'],
    ['Compact context while idle', '会话空闲时压缩上下文'],
    ['Compact before cache expires', '缓存过期前触发'],
    ['Include 5-minute short caches', '对 5 分钟短缓存也生效'],
  ]
  for (const [key, value] of overrides) {
    if (chinese.get(key) !== value) {
      chinese.set(key, value)
      changed++
    }
  }
  for (const key of [
    'Preview uses this phone’s time zone.',
    'If direct and P2P connections fail, two signed-in devices can send end-to-end encrypted video through a sponsored node marked for Remote Desktop. The node sees connection addresses, timing and traffic volume. It cannot see the video. Turn on “Official nodes only” to disable this.',
    'View only. On the Mac, allow Yuyu Code in System Settings → Privacy & Security → Accessibility to take over.',
    'Check Screen Recording and Accessibility permissions on the computer, then try again.',
    'Official models are turned off and no Model API is enabled. Enable one in Agent Settings on your computer.',
  ]) {
    if (chinese.delete(key)) changed++
  }
  for (const [key, en, zh] of [
    ['Read (Inbox)', 'Read', '已读'],
    ['Needs you (Inbox)', 'Needs you', '等你'],
    ['%lld waiting (Overview)', '%lld waiting', '%lld 件等你'],
    ['%lld running (Overview)', '%lld running', '%lld 件进行中'],
    ['Quiet (Overview)', 'Quiet', '没有动静'],
    ['Release to archive', 'Release to archive', '松手归档'],
    ['Active only (Home)', 'Active only', '只看有动静的'],
    ['Waiting for approval (Home)', 'Waiting for approval', '等你批准'],
    ['Failed (Home)', 'Failed', '出错了'],
    ['Can’t connect to this computer', 'Can’t connect to this computer', '连不上这台电脑'],
    ['^[%lld member](inflect: true) (Home)', '^[%lld member](inflect: true)', '%lld 个成员'],
    ['^[%lld sub-session](inflect: true)', '^[%lld sub-session](inflect: true)', '%lld 个子会话'],
    [
      '^[%lld sub-session](inflect: true) running',
      '^[%lld sub-session](inflect: true) running',
      '%lld 个子会话在跑',
    ],
    ['1 sub-session needs you', '1 sub-session needs you', '1 个子会话等你'],
    [
      '^[%lld sub-session](inflect: true) need you',
      '^[%lld sub-session](inflect: true) need you',
      '%lld 个子会话等你',
    ],
    ['Dispatched (Home)', 'Dispatched', '派出去的'],
    ['Show fewer (Home)', 'Show fewer', '收短'],
    ['Show more (Home)', 'Show more', '展开'],
    ['All ^[%lld chat](inflect: true)', 'All ^[%lld chat](inflect: true)', '全部 %lld 个对话'],
    [
      'All ^[%lld session](inflect: true)',
      'All ^[%lld session](inflect: true)',
      '全部 %lld 个会话',
    ],
    ['^[%lld chat](inflect: true) (Home)', '^[%lld chat](inflect: true)', '共 %lld 个对话'],
    ['^[%lld session](inflect: true) (Home)', '^[%lld session](inflect: true)', '共 %lld 个会话'],
    [
      '^[%lld dispatched session](inflect: true)',
      '^[%lld dispatched session](inflect: true)',
      '派出去的 %lld 个会话',
    ],
    ['%lld more running', '%lld more running', '另有 %lld 个运行中'],
    ['%lld new (Home)', '%lld new', '%lld 个有新结果'],
    ['Failed (routine)', 'Failed', '没跑成'],
    ['%lld failed (routine)', '%lld failed', '没跑成 %lld'],
    ['Next (routine)', 'Next', '下一次'],
    ['On hold (routine)', 'On hold', '先停着'],
    ['Once (routine)', 'Once', '只一次'],
    ['Every %@ (routine)', 'Every %@', '每%@'],
    ['Review (routine)', 'Review', '去处理'],
    ['Asks: %@ (routine)', 'Asks: %@', '问你：%@'],
    [
      'This name is reserved for the app. Choose another.',
      'This name is reserved for the app. Choose another.',
      '这个名字留给应用自带的服务器，请换一个。',
    ],
    [
      "Your company hasn't allowed this relay.",
      "Your company hasn't allowed this relay.",
      '公司没有允许这个中继。',
    ],
    [
      'New chats of your own start at this level. Work you give it in a project you granted runs at the higher of the chat level and the project’s grant, unless you pick a lower level for that run. Routines, group chats, outside channels and handoffs from other Bots stay within the project’s grant.',
      'New chats of your own start at this level. Work you give it in a project you granted runs at the higher of the chat level and the project’s grant, unless you pick a lower level for that run. Routines, group chats, outside channels and handoffs from other Bots stay within the project’s grant.',
      '你新开的对话从这个权限开始。你自己派到已授权项目的活，按对话权限和项目授权中较高的一个执行，单次可以选更低的；定时任务、群聊、外部渠道和其他 Bot 转来的活，不超过项目授权。',
    ],
    [
      'New chats of your own follow each agent’s permission mode; pick a level to pin it. Work you give it in a project you granted runs at the higher of the chat level and the project’s grant, unless you pick a lower level for that run. Routines, group chats, outside channels and handoffs from other Bots stay within the project’s grant.',
      'New chats of your own follow each agent’s permission mode; pick a level to pin it. Work you give it in a project you granted runs at the higher of the chat level and the project’s grant, unless you pick a lower level for that run. Routines, group chats, outside channels and handoffs from other Bots stay within the project’s grant.',
      '现在跟随各智能体自己的权限模式，选一个就固定成它。你自己派到已授权项目的活，按对话权限和项目授权中较高的一个执行，单次可以选更低的；定时任务、群聊、外部渠道和其他 Bot 转来的活，不超过项目授权。',
    ],
    [
      'Applies to this chat. Work you send from here to a project you granted runs at the higher of this level and the project’s grant.',
      'Applies to this chat. Work you send from here to a project you granted runs at the higher of this level and the project’s grant.',
      '只管当前对话。你从这里派到已授权项目的活，按这个权限和项目授权中较高的一个执行。',
    ],
    ['Removed from sidebar', 'Removed from sidebar', '已从侧边栏移除'],
    ['Follow agent default', 'Follow agent default', '跟随智能体默认'],
    ['Daily (plan window)', 'Daily', '每日'],
    ['%@-minute', '%@-minute', '%@ 分钟'],
    ['%@-hour', '%@-hour', '%@ 小时'],
    ['%@-day', '%@-day', '%@ 天'],
    [
      '“%@” is archived. To show it in the sidebar, restore it from Archived projects in Settings.',
      '“%@” is archived. To show it in the sidebar, restore it from Archived projects in Settings.',
      '“%@”已归档。如需在侧边栏显示，请到设置的“已归档项目”中恢复。',
    ],
    [
      'Couldn’t confirm project registration. The Bot can still access %@ (%@). Try adding the project again.',
      'Couldn’t confirm project registration. The Bot can still access %@ (%@). Try adding the project again.',
      '未能确认项目已添加。Bot 仍可访问“%1$@”（%2$@），请重试添加项目。',
    ],
    ...BOT_EXTRA_TEXT,
    ["Doesn't support download only", "Doesn't support download only", '不支持仅下载'],
    [
      '%@ could not continue this session.',
      '%@ could not continue this session.',
      '%@ 无法继续此会话。',
    ],
    ['Continue in a new conversation', 'Continue in a new conversation', '用新对话继续'],
    ['Fill in', 'Fill in', '去填写'],
    ['Open server', 'Open server', '打开服务器'],
    [
      'No models to pick here. It uses the one set in the agent itself.',
      'No models to pick here. It uses the one set in the agent itself.',
      '没有可选的模型，用的是它自己设好的那个。',
    ],
    [
      'Update Yuyu Code on this computer to pick a model here.',
      'Update Yuyu Code on this computer to pick a model here.',
      '把这台电脑上的鱼鱼 Code 更新一下，就能在这里选模型。',
    ],
    [
      'Could not refresh models. Reopen to retry.',
      'Could not refresh models. Reopen to retry.',
      '刷新模型失败，重新打开菜单可重试。',
    ],
    ...MOBILE_ACCOUNT_TEXT,
    ...COMPUTER_STORAGE_TEXT,
    ...ANDROID_STORAGE_TEXT,
    ...MAC_PERMISSION_TEXT,
    ...ANDROID_MAC_PERMISSION_TEXT,
    [
      'Couldn’t revoke the agent’s terminal access. Revoke it on the computer running the terminal.',
      'Couldn’t revoke the agent’s terminal access. Revoke it on the computer running the terminal.',
      '未能收回智能体的终端权限，请到运行终端的那台电脑上收回。',
    ],
    ...WORKFLOW_TEXT,
  ]) {
    if (en !== key) english.set(key, ours(english.get(key), en))
    chinese.set(key, ours(chinese.get(key), zh))
  }
  // Drop superseded prompts and dormant Pro relay entitlement copy.
  for (const key of [
    ...STALE_DEVICE_KEYS,
    ...STALE_ROUTINE_KEYS,
    ...OLD_HEATMAP_GRAY_KEYS,
    'Official Relay nodes require Official Relay access on your account. Community Sponsored Pool nodes below remain available.',
    'Direct chats start at this default permission level; dispatched project work stays within Access.',
    'New chats of your own start at this level. Project work never goes beyond what you granted.',
  ]) {
    if (chinese.delete(key)) changed++
    if (english.delete(key)) changed++
  }
  // Authors have no public page of their own here.
  english.set(PUBLISHING_AS, ours(english.get(PUBLISHING_AS), 'Publishing as %@.'))
  // Keys told apart from upstream's same English, which reads as before.
  for (const [key, en] of [
    [ACCOUNT_SEARCH, 'You › Sign in, profile and account limits'],
    ['Plan: Resets %@', 'Resets %@'],
    ['Plan: Ended', 'Ended'],
    ['Plan: %lld days left', '%lld days left'],
    ['Plan: %@.', '%@.'],
    ['Plan: %@. %@', '%@. %@'],
    ['Plan: Ended %lld', 'Ended %lld'],
    ['Plan: Sign in %lld', 'Sign in %lld'],
    ['Plan: Ending soon %lld', 'Ending soon %lld'],
    ['%@, %@ (plan impact)', '%@, %@'],
    ['Plan: Try again', 'Try again'],
    ['Plan: Open website', 'Open website'],
    ['Plan: Needs your attention', 'Needs your attention'],
    ['Plan: Other accounts', 'Other accounts'],
    ['Plan: Expires %@', 'Expires %@'],
    ['Plan: Sign in again', 'Sign in again'],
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
      'Skipped %lld times · On hold near the plan limit',
    ],
    ['It is off, so nothing runs.', 'This routine is off and won’t run on schedule.'],
    ['Routines paused', 'Routines on hold'],
    ['Routines paused near a plan limit', 'Routines on hold near a plan limit'],
    ['Off (routine)', 'Off'],
    ['As kettu:%@', 'As yuyu:%@'],
    [
      "As kettu:%@. Kettu keeps a copy, so a change in the folder needs Update on the skill's page.",
      "As yuyu:%@. Yuyu Code keeps a copy, so a change in the folder needs Update on the skill's page.",
    ],
    ['Try again (pairing)', 'Try again'],
    ['Desktop (remote desktop)', 'Desktop'],
    ['Controls (remote desktop)', 'Controls'],
    ['Touch (remote desktop)', 'Touch'],
    ['Pointer (remote desktop)', 'Pointer'],
    ['Hide keyboard (remote desktop)', 'Hide keyboard'],
    ['Waiting for you (sync)', 'Waiting for you'],
    ['Allow (pairing)', 'Allow'],
    // A third of a phone's width has no room for the full name.
    ['Personal Assistant (tab)', 'Assistant'],
    ['Sending… (assistant)', 'Sending…'],
    ['Handed to %@ (assistant)', 'Handed to %@'],
    ['Current (assistant)', 'Current'],
    ['Send back (assistant)', 'Send back'],
    ['Slides (assistant)', 'Slides'],
    ['Forward (assistant)', 'Forward'],
    ['Waiting for computer (assistant)', 'Waiting for computer'],
    ['Where (assistant)', 'Where'],
    ['%lld more (addresses)', '%lld more'],
    ['Official Relay (Pro)', 'Official relay'],
    [
      'Prefers Official Relay (Pro) on this %@ and falls back automatically if unavailable.',
      'Prefers the official relay on this %@ and falls back automatically if unavailable.',
    ],
    [
      'Change remote access, permissions, direct connections and relays on the host computer.',
      'Change remote access, permissions, direct connections and relays on the computer.',
    ],
  ]) {
    english.set(key, ours(english.get(key), en))
  }
  // The listing and the visibility picker use separate keys for the same policy.
  for (const period of ['', '.']) {
    const key = 'Only people with the link can find and install it' + period
    const en =
      'Hidden from the catalog and search. Only the author and people who installed it can open, ' +
      'use or update it. Others can’t install it from a link' +
      period
    const zh =
      '不在目录和搜索结果中显示。只有作者和安装过的人可以打开、使用和更新。其他人即使有链接也无法安装' +
      (period ? '。' : '')
    english.set(key, ours(english.get(key), en))
    chinese.set(key, ours(chinese.get(key), zh))
  }
  for (const key of chinese.keys()) {
    if (!english.has(key) && brand(key) !== key) english.set(key, ours(key, brand(key)))
  }
  // Discard labels specific to the former three-tab workbench on every upstream import.
  for (const key of STALE_OVERVIEW_KEYS) {
    if (chinese.delete(key)) changed++
    if (english.delete(key)) changed++
  }
  const generated = closeHanGaps(generate({ english, chinese }))
  const written = readTable(generated)
  if (!same(written.english, english) || !same(written.chinese, chinese)) {
    throw new Error(`upstream's generator left out strings of ${TABLE}`)
  }
  if (generated === source) return { text: source, changed: 0 }
  return { text: generated, changed: Math.max(changed, 1) }
}

const RESOURCE = /(<(string|item)\b[^>]*>)([\s\S]*?)(<\/\2>)/g
const EXTRA_RESOURCES = [
  ['widget_overview', 'Overview', '总览'],
  ['widget_overview_desc', 'Lead waiting request and plan limits', '待处理请求与套餐限额概览'],
]
const UPSTREAM_UNUSED_COMMENT =
  '    <!-- Retained from upstream syncs; Kotlin UI strings are served by YuyuStrings.kt. -->'

/**
 * A strings.xml with Yuyu Code in its values, and how many that changed. Each escape stands in
 * for a character of its own while the rules run, one that is not part of a word, so it bounds
 * Kettu as the character it escapes does and comes back as it was.
 */
function brandResources(text, chinese) {
  let changed = 0
  let updated = text
  const missing = EXTRA_RESOURCES.filter(([name]) => !updated.includes(`name="${name}"`))
  if (missing.length) {
    const lines = missing
      .map(([name, en, zh]) => `    <string name="${name}">${chinese ? zh : en}</string>`)
      .join('\n')
    const anchor = /([ \t]*<string name="widget_sessions_desc">[\s\S]*?<\/string>)/
    if (anchor.test(updated)) {
      updated = updated.replace(anchor, `$1\n${lines}`)
    } else {
      updated = updated.replace(/<\/resources>/, `${lines}\n</resources>`)
    }
    changed += missing.length
  }
  if (
    updated.includes('name="genui_interactive_ui"') &&
    !updated.includes(UPSTREAM_UNUSED_COMMENT)
  ) {
    updated = updated.replace(
      /([ \t]*<string name="genui_interactive_ui">)/,
      `${UPSTREAM_UNUSED_COMMENT}\n$1`,
    )
    changed++
  }
  const branded = updated.replace(RESOURCE, (whole, open, _tag, value, close) => {
    const escapes = []
    const plain = value.replace(/\\./g, (escape) => {
      escapes.push(escape)
      return String.fromCodePoint(0xe000 + escapes.length - 1)
    })
    const ours = brand(plain, chinese)
    if (ours === plain) return whole
    changed++
    return (
      open +
      ours.replace(/[\ue000-\uf8ff]/g, (char) => escapes[char.codePointAt(0) - 0xe000]) +
      close
    )
  })
  return { text: branded, changed }
}

const COUNT_FORM_ENTRY = /^(\s*"(?:[^"\\]|\\.)*"\s+to\s+)"((?:[^"\\]|\\.)*)"(,\s*)$/gm

/** Brands the right-hand English templates of CountForms.kt while keeping lookup keys intact. */
function brandCountForms(text) {
  let changed = 0
  text = text.replace(/^ {4}"([^"]+)" to "[^\n]+\n/gm, (line, key) => {
    if (!STALE_OVERVIEW_COUNTS.includes(key)) return line
    changed++
    return ''
  })
  let branded = text.replace(COUNT_FORM_ENTRY, (whole, prefix, value, suffix) => {
    const ours =
      value === 'Skipped %lld {time|times} · Paused near plan limit'
        ? 'Skipped %lld {time|times} · On hold near the plan limit'
        : brand(value)
    if (ours === value) return whole
    changed++
    return `${prefix}"${ours}"${suffix}`
  })
  // Keep Android-only count forms when a sync replaces the upstream table.
  for (const [key, form] of [
    ['%lld Bots', '%lld {Bot|Bots}'],
    ['%lld routines', '%lld {routine|routines}'],
    ['Ends in %lld days', 'Ends in %lld {day|days}'],
    ['Plan: %lld days left', '%lld {day|days} left'],
    ['Stop %lld items?', 'Stop %lld {item|items}?'],
    [
      'is still running, with no activity for %lld minutes',
      'is still running, with no activity for %lld {minute|minutes}',
    ],
    ['%lld needs you', '%lld {needs|need} you'],
    ['^[%lld request](inflect: true) need your OK', '%lld {request needs|requests need} your OK'],
  ]) {
    if (branded.includes(`    "${key}" to "`)) continue
    const end = branded.lastIndexOf('\n)')
    if (end < 0) throw new Error('Could not locate the end of COUNT_FORMS')
    branded = branded.slice(0, end) + `\n    "${key}" to "${form}",` + branded.slice(end)
    changed++
  }
  return { text: branded, changed }
}

/** Writes each file, or with `check` only counts; returns the strings that changed. */
export function brandStrings({ check = false } = {}) {
  let changed = 0
  const files = [
    [TABLE, brandTable],
    [COUNT_FORMS, brandCountForms],
    ...RESOURCES.map(([path, chinese]) => [path, (text) => brandResources(text, chinese)]),
  ]
  for (const [path, brandFile] of files) {
    const file = join(ANDROID, path)
    const result = brandFile(readFileSync(file, 'utf8'))
    changed += result.changed
    if (!check && result.changed) writeFileSync(file, result.text)
  }
  return changed
}

// A removed key still renders its English text when a screen keeps using it.
function routineKeyErrors() {
  const dir = join(ANDROID, 'app/src/main/kotlin/com/anzhiyu/yuyucode/android/ui/routines')
  return readdirSync(dir, { recursive: true }).flatMap((path) => {
    if (!path.endsWith('.kt')) return []
    const source = readFileSync(join(dir, path), 'utf8')
    return STALE_ROUTINE_KEYS.filter((key) => source.includes(`"${key}"`)).map(
      (key) => `${path}: retired routine time limit key ${JSON.stringify(key)}`,
    )
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const check = process.argv.includes('--check')
  const changed = brandStrings({ check })
  const errors = check ? routineKeyErrors() : []
  if (check && changed) {
    console.error(
      `${changed} strings in the Android app are out of date: run node tools/yuyu/android-strings.mjs`,
    )
  }
  if (errors.length) console.error(errors.join('\n'))
  if (check && (changed || errors.length)) process.exit(1)
  console.log(
    check ? 'The Android app says Yuyu Code.' : `Branded ${changed} strings in the Android app.`,
  )
}
