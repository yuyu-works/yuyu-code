import { PRODUCT_NAME } from '@shared/yuyu/brand-text'

/** Extracts the target Bot handle and remaining text from a leading `@handle` message. */
export function parseLeadingBotMention(text: string): { handle: string; body: string } | null {
  const match = text.match(/^@([a-z0-9][a-z0-9_-]{0,31})(?:\s+([\s\S]*))?$/i)
  if (!match) return null
  return {
    handle: match[1]!.toLowerCase(),
    body: (match[2] ?? '').trim(),
  }
}

/** 句中 `@handle` 命中的真实 Bot 摘要，用于向底层 Agent 注入隐藏交接引导。 */
export interface BotMentionTarget {
  id: string
  name: string
  handle: string
  paused?: boolean
  /** Paired host ID when this Bot lives on another host; omitted for local Bots. */
  hostId?: string
  /** Paired host display name when this Bot lives on another host; omitted for local Bots. */
  hostName?: string
}

/** 普通会话中 `handoff_to_bot` 工具的当前可用状态。 */
export type BotMentionGuidanceMode = 'enabled' | 'disabled_by_setting' | 'mcp_unavailable'

/**
 * 匹配文本中符合词边界的 `@handle`（与 `parseLeadingBotMention` 使用同一套 handle 字符规范）：
 * - 允许中文、标点、空白等紧贴（如「让@auditor帮我审一下」「Ask @auditor.」）；
 * - 排除邮箱（`foo@auditor.com`）、域名/文件名（`@auditor.com`、`@auditor.ts`）、
 *   路径/作用域包（`@scope/pkg`、`/path/@auditor`）及超长标识符。
 */
const INLINE_BOT_MENTION_RE =
  /(?<![a-zA-Z0-9._+/\\@-])@([a-z0-9][a-z0-9_-]{0,31})(?![a-zA-Z0-9_@/-]|\\|\.[a-zA-Z0-9])/gi

/** 提取消息文本中出现的所有候选 Bot handle（统一转小写，按首次出现顺序去重）。 */
export function extractBotMentionHandles(text: string): string[] {
  if (!text.includes('@')) return []
  const seen = new Set<string>()
  const out: string[] = []
  INLINE_BOT_MENTION_RE.lastIndex = 0
  for (
    let match = INLINE_BOT_MENTION_RE.exec(text);
    match;
    match = INLINE_BOT_MENTION_RE.exec(text)
  ) {
    const handle = match[1]!.toLowerCase()
    if (seen.has(handle)) continue
    seen.add(handle)
    out.push(handle)
  }
  return out
}

/** 清洗 Bot 名称中的换行和尖括号，避免在 `<kettu-bot-mention>` 隐藏块中破坏标签边界。 */
function cleanMentionBotName(name: string): string {
  return (
    name
      .replace(/[\r\n<>]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || 'Bot'
  )
}

/**
 * 为普通会话中提及的真实 Bot 构造仅发往底层 Agent 的 `<kettu-bot-mention>` 隐藏引导块；
 * 仅在命中真实可见 Bot 时返回非空文本，无命中时返回 null。
 */
export function buildBotMentionGuidance(
  targets: readonly BotMentionTarget[],
  mode: BotMentionGuidanceMode,
): string | null {
  if (targets.length === 0) return null
  const lines = targets.map((bot) => {
    const hostSuffix = bot.hostId
      ? `, host: ${cleanMentionBotName(bot.hostName ?? bot.hostId)} [${bot.hostId}]`
      : ''
    const label = `"${cleanMentionBotName(bot.name)}" (@${bot.handle}${hostSuffix})`
    return bot.paused ? `- ${label} [paused]` : `- ${label}`
  })
  const firstActive = targets.find((bot) => !bot.paused)
  const firstHandle = targets[0]!.handle
  const anyPaused = targets.some((bot) => bot.paused === true)
  const body: string[] = [`The user mentioned existing ${PRODUCT_NAME} Bot(s):`, ...lines]
  if (mode === 'enabled') {
    if (firstActive) {
      const exampleArgs = firstActive.hostId
        ? `bot: "@${firstActive.handle}", host: "${firstActive.hostId}"`
        : `bot: "@${firstActive.handle}"`
      body.push(
        `If the user wants to delegate a task to any active Bot above, you MUST call \`handoff_to_bot\` with its handle (for example \`${exampleArgs}\`).`,
      )
      body.push(
        'NEVER call `start_session` or `invoke_subagent` to impersonate a Bot or recreate its persona as an ordinary sub-session.',
      )
      if (anyPaused) {
        body.push(
          'Paused Bots cannot accept `handoff_to_bot`; tell the user to unpause them or start a message with `@handle <task>` to reach them directly.',
        )
      }
      body.push(
        'If the user is only discussing or referencing the Bot rather than delegating work, reply normally without calling `handoff_to_bot`.',
      )
    } else {
      body.push(
        'Paused Bots cannot accept `handoff_to_bot` right now. NEVER call `start_session` or `invoke_subagent` to impersonate a Bot or recreate its persona as an ordinary sub-session.',
      )
      body.push(
        `If the user wants to assign work to a paused Bot, tell them it is paused and that they can unpause it or start a message with \`@handle <task>\` (for example \`@${firstHandle} ...\`) to reach it directly. If they are only discussing the Bot, reply normally.`,
      )
    }
  } else if (mode === 'disabled_by_setting') {
    body.push(
      'Calling `handoff_to_bot` from regular sessions is currently disabled in Settings (Settings -> Bots -> Allow agent handoff).',
    )
    body.push(
      'NEVER call `start_session` or `invoke_subagent` to impersonate a Bot or recreate its persona as an ordinary sub-session.',
    )
    body.push(
      `If the user wants to delegate work to any of these Bots, tell them they can start a message with \`@handle <task>\` (for example \`@${firstHandle} ...\`) to hand off directly, or enable agent handoff in Settings -> Bots. If they are only discussing the Bot, reply normally.`,
    )
  } else {
    body.push(
      `\`handoff_to_bot\` is unavailable in this session because ${PRODUCT_NAME} MCP tools are not connected.`,
    )
    body.push(
      'NEVER call `start_session` or `invoke_subagent` to impersonate a Bot or recreate its persona as an ordinary sub-session.',
    )
    body.push(
      `If the user wants to delegate work to any of these Bots, tell them to start a message with \`@handle <task>\` (for example \`@${firstHandle} ...\`) to hand off directly. If they are only discussing the Bot, reply normally.`,
    )
  }
  return ['<kettu-bot-mention>', ...body, '</kettu-bot-mention>'].join('\n')
}
