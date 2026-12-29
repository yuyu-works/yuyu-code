import type { SessionActivity } from '../agent-host'
import { KETTU_SERVER, mcpCallOf, parseJsonToolInput } from '../mcp-call'
import type { PluginActivityKind } from '../plugin-activity'
import type { ToolKind } from '../thread'
import { BUILTIN_SKILL_GROUP, builtinSkillName } from '../yuyu-builtin'
import { productName } from './brand-text'
import { hasUnlistedJoinedTool, joinedToolName } from './joined-tools'

const BUILTIN_SKILLS: ReadonlySet<string> = new Set(Object.keys(BUILTIN_SKILL_GROUP))

// Only for display. Permission matching and tool dispatch need the original spelling.
export function builtinToolName(name: string): string {
  if (name === 'read_kettu_guide') return 'read_guide'
  if (name === 'call_kettu_tool') return 'call_tool'
  return name
}

export function builtinToolTitle(tool: string, locale: string): string {
  return productName(locale) + (locale.startsWith('zh') ? '：' : ': ') + builtinToolName(tool)
}

/** A server where approvals, forms, grants, or MCP status name it: only exact `kettu`. */
export function displayServerName(server: string, locale: string): string {
  return server === KETTU_SERVER ? productName(locale) : server
}

/** A server in usage/context lists, where Codex may hold the built-in server under `kettu-kettu(-N)`. */
export function displayUsageServerName(server: string, locale: string): string {
  return /^kettu(?:-kettu(?:-\d+)?)?$/.test(server) ? productName(locale) : server
}

/**
 * Formats an MCP server or skill name shown in workflow requirements, step summaries, and
 * missing-tool notices. Exact `kettu` (case-insensitive) formats as the app name for MCP, and
 * known built-in `kettu-*` skills (in `BUILTIN_SKILL_GROUP`, case-insensitive) format via
 * `builtinSkillName`; third-party names like `kettu-fork` or `kettu-notes` stay verbatim.
 */
export function displayWorkflowToolName(
  name: string,
  locale: string,
  kind: 'mcp' | 'skill' | 'any' = 'any',
): string {
  const lower = name.toLowerCase()
  if ((kind === 'mcp' || kind === 'any') && lower === KETTU_SERVER) {
    return productName(locale)
  }
  if ((kind === 'skill' || kind === 'any') && BUILTIN_SKILLS.has(lower)) {
    return builtinSkillName(lower)
  }
  return name
}

/** A Bot MCP tool grant as lists and cards show it; keys and revocations keep the original ids. */
export function displayBotMcpGrant(
  grant: { server: string; tool: string },
  locale: string,
): string {
  return grant.server === KETTU_SERVER
    ? builtinToolTitle(grant.tool, locale)
    : `${grant.server} · ${grant.tool}`
}

/**
 * Formats an entry in a context MCP tool list. When a server name is present, check it first:
 * built-in `kettu` (and Codex's `kettu-kettu*` aliases) formats as the app's tool title, while
 * any other server keeps both tool and server names verbatim. Guess from `name` only when no
 * server is given. Returns null when the row should render as written.
 */
export function displayContextTool(
  name: string,
  server: string | null | undefined,
  locale: string,
): string | null {
  const trimmedServer = server?.trim() || null
  if (trimmedServer !== null) {
    if (displayUsageServerName(trimmedServer, locale) === trimmedServer) return null
    const call = mcpCallOf(name)
    const tool = call?.server === KETTU_SERVER ? call.tool : name
    return builtinToolTitle(tool, locale)
  }
  const trimmedName = name.trim()
  const serverLabel = displayUsageServerName(trimmedName, locale)
  if (serverLabel !== trimmedName) return serverLabel
  const label = displayToolTitle(name, locale)
  return label === name ? null : label
}

const EXPLICIT_BUILTIN = /^(?:mcp__kettu__(\S+)|kettu\s*[:：]\s*([a-z0-9_]+))$/
const RUN_PREFIX = /^run\s+/i
const AMBIGUOUS_BUILTIN = /^kettu[_./]([a-z0-9_]+)$/
const AMBIGUOUS_TOOL_KINDS = new Set<ToolKind>([
  'execute',
  'read',
  'edit',
  'delete',
  'move',
  'search',
  'fetch',
  'think',
])

function isNonCommandExecuteInput(rawInput: string | undefined): boolean {
  const input = parseJsonToolInput(rawInput)
  if (!input) return false
  return !('command' in input) && !('cmd' in input)
}

/** Whether `toolKind`/`rawInput` allow rewriting ambiguous `kettu[_./]` or bare tool spellings. */
export function allowsAmbiguousToolTitle(toolKind?: ToolKind | null, rawInput?: string): boolean {
  if (!toolKind || !AMBIGUOUS_TOOL_KINDS.has(toolKind)) return true
  if (toolKind === 'execute') return isNonCommandExecuteInput(rawInput)
  return false
}

/**
 * Display-only guard for MCP tool label, icon, and action helpers: blocks only when `title`
 * (after stripping a leading `Run `) has an ambiguous built-in segment (`kettu_x`, `kettu.x`,
 * `kettu/x`) on a `toolKind`/`rawInput` that disallows ambiguous built-in branding.
 */
export function hasBlockedAmbiguousBuiltinTitle(entry: {
  title: string
  toolKind?: ToolKind | null
  rawInput?: string
}): boolean {
  if (allowsAmbiguousToolTitle(entry.toolKind, entry.rawInput)) return false
  const bare = entry.title.trim().replace(RUN_PREFIX, '')
  if (!bare.includes(KETTU_SERVER)) return false
  return bare.split(',').some((part) => AMBIGUOUS_BUILTIN.test(part.trim()))
}

/**
 * Rewrites ambiguous built-in tool spellings (`kettu_x`, `kettu.x`, `kettu/x`, `mcp_kettu_x`,
 * `mcp__kettu_x`, or bare `read_kettu_guide`/`call_kettu_tool`) into locale-neutral explicit
 * `kettu: <tool>` syntax when `toolKind`/`rawInput` allow it. Leaves already-explicit titles,
 * third-party tools, and disallowed kinds unchanged.
 */
export function normalizeBuiltInToolTitle(
  title: string,
  context: { toolKind?: ToolKind | null; rawInput?: string },
): string {
  if (!title.includes(KETTU_SERVER)) return title
  if (!allowsAmbiguousToolTitle(context.toolKind, context.rawInput)) return title
  if (hasUnlistedJoinedTool(title)) return title
  const parts = title.split(',')
  const out: string[] = []
  let changed = false
  for (const part of parts) {
    const name = part.trim()
    if (EXPLICIT_BUILTIN.test(name)) {
      out.push(name)
      continue
    }
    const joined = joinedToolName(name)
    const call = joined ? { server: KETTU_SERVER, tool: joined } : mcpCallOf(name)
    if (call?.server === KETTU_SERVER) {
      out.push(`${KETTU_SERVER}: ${call.tool}`)
      changed = true
      continue
    }
    if (builtinToolName(name) !== name) {
      out.push(`${KETTU_SERVER}: ${name}`)
      changed = true
      continue
    }
    if (call) {
      out.push(name)
      continue
    }
    return normalizeDottedToolList(title) ?? title
  }
  return changed ? out.join(', ') : title
}

const LOWER_TOOL_NAME = /^[a-z0-9_]+$/

function normalizeDottedToolList(title: string): string | null {
  const parts = title.split(',').map((part) => part.trim())
  const prefix = KETTU_SERVER + '.'
  if (
    !parts.some((part) => part.startsWith(prefix)) ||
    !parts.every((part) => DOTTED_TOOL.test(part))
  ) {
    return null
  }
  return parts
    .map((part) => {
      const dot = part.indexOf('.')
      const server = part.slice(0, dot)
      const tool = part.slice(dot + 1)
      if (server === KETTU_SERVER) {
        return LOWER_TOOL_NAME.test(tool)
          ? `${KETTU_SERVER}: ${tool}`
          : `mcp__${KETTU_SERVER}__${tool}`
      }
      return `mcp__${server}__${tool}`
    })
    .join(', ')
}

/**
 * Brands only unambiguous built-in tool names (`mcp__kettu__<tool>`, `kettu: <tool>`,
 * `kettu：<tool>`). Mixed comma-separated lists keep third-party `mcp__<server>__<tool>` segments
 * verbatim and return the whole title unchanged if any segment is ambiguous or unrecognized.
 */
export function displayExplicitToolTitle(title: string, locale: string): string {
  if (!title.includes(KETTU_SERVER)) return title
  const parts = title.split(',')
  if (hasUnlistedJoinedTool(title)) return title
  const names: string[] = []
  let branded = false
  for (const part of parts) {
    const name = part.trim()
    const match = EXPLICIT_BUILTIN.exec(name)
    if (match) {
      names.push(builtinToolTitle(match[1] ?? match[2]!, locale))
      branded = true
      continue
    }
    const call = mcpCallOf(name)
    if (call && call.server !== KETTU_SERVER) {
      names.push(name)
      continue
    }
    return title
  }
  return branded ? names.join(', ') : title
}

const DOTTED_TOOL = /^[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*$/

/** Formats a comma-separated script tool list such as OpenCode's when it mixes built-in and other servers. */
function displayDottedToolList(title: string, locale: string): string | null {
  const parts = title.split(',').map((part) => part.trim())
  const prefix = KETTU_SERVER + '.'
  if (
    !parts.some((part) => part.startsWith(prefix)) ||
    !parts.every((part) => DOTTED_TOOL.test(part))
  ) {
    return null
  }
  return parts
    .map((part) =>
      part.startsWith(prefix)
        ? builtinToolTitle(part.slice(prefix.length), locale)
        : part.replace('.', ': '),
    )
    .join(', ')
}

/**
 * Brands a comma-separated list only when every segment parses as a named tool call (or bare
 * built-in alias), matching mainline's tool recognition without dotted-list fallback. Returns
 * null when any segment cannot be parsed as a named tool call.
 */
export function displayNamedTools(
  title: string,
  locale: string,
  forLayout = false,
): string | null {
  if (!forLayout && hasUnlistedJoinedTool(title)) return title
  if (!title.includes(KETTU_SERVER)) return null
  const names: string[] = []
  for (const part of title.split(',')) {
    const name = part.trim()
    const joined = joinedToolName(name)
    const call =
      mcpCallOf(name) ??
      (forLayout || joined ? mcpCallOf(name.replace(/^mcp__?kettu_/, 'kettu: ')) : null)
    if (call?.server === KETTU_SERVER) names.push(builtinToolTitle(call.tool, locale))
    else if (call || builtinToolName(name) !== name) names.push(builtinToolName(name))
    else return null
  }
  return names.join(', ')
}

export function displayToolTitle(
  title: string,
  locale: string,
  context?: { toolKind?: ToolKind | null; rawInput?: string },
): string {
  if (!title.includes(KETTU_SERVER)) return title
  if (context && !allowsAmbiguousToolTitle(context.toolKind, context.rawInput)) {
    return displayExplicitToolTitle(title, locale)
  }
  return displayNamedTools(title, locale) ?? displayDottedToolList(title, locale) ?? title
}

/** A running call's summary, or the names of all tools in a script when it has no summary. */
export function displayActivityText(
  activity: SessionActivity | null | undefined,
  locale: string,
): string | undefined {
  if (activity?.detail?.trim()) return activity.detail
  if (activity && hasUnlistedJoinedTool(activity.title)) return activity.title
  const title = activity?.title.trim()
  if (!title) return undefined
  const allowsAmbiguous = allowsAmbiguousToolTitle(activity?.toolKind)
  const parts = title.split(',').map((part) => part.trim())
  const names: string[] = []
  for (const part of parts) {
    const call = mcpCallOf(part)
    if (!call) {
      return allowsAmbiguous ? displayToolTitle(title, locale) : title
    }
    if (call.server === KETTU_SERVER) {
      if (!allowsAmbiguous && !EXPLICIT_BUILTIN.test(part)) {
        return title
      }
      names.push(builtinToolTitle(call.tool, locale))
    } else {
      names.push(`${call.server}: ${call.tool}`)
    }
  }
  return names.join(', ')
}

// Older hosts send the already translated notification with the original tool id.
export function permissionBody(body: string, locale?: string): string {
  for (const [prefix, prefixLocale] of [
    ['Wants to use ', 'en'],
    ['想使用 ', 'zh-CN'],
  ] as const) {
    if (body.startsWith(prefix)) {
      return prefix + displayToolTitle(body.slice(prefix.length), prefixLocale)
    }
  }
  return displayExplicitToolTitle(body, locale ?? (body.includes('：') ? 'zh-CN' : 'en'))
}

const LEGACY_BUILTIN_MEMORY_SETTING = /^(memory\..*): Kettu$/

/**
 * Formats a recorded plugin activity target for display: approvals use explicit-only tool
 * branding, tool calls use standard tool branding, and legacy `memory.*: Kettu` setting records
 * brand the trailing built-in memory label while leaving all other setting records untouched.
 */
export function displayPluginActivityTarget(
  kind: PluginActivityKind,
  target: string,
  locale: string,
): string {
  if (kind === 'approval') return displayExplicitToolTitle(target, locale)
  if (kind === 'tool') return displayToolTitle(target, locale)
  if (kind === 'setting') {
    const match = LEGACY_BUILTIN_MEMORY_SETTING.exec(target)
    if (match) return `${match[1]}: ${productName(locale)}`
  }
  return target
}
