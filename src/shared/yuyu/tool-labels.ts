import type { SessionActivity } from '../agent-host'
import { KETTU_SERVER, mcpCallOf, mcpCallsOf } from '../mcp-call'
import { productName } from './brand-text'

// Only for display. Permission matching and tool dispatch need the original spelling.
export function builtinToolName(name: string): string {
  if (name === 'read_kettu_guide') return 'read_guide'
  if (name === 'call_kettu_tool') return 'call_tool'
  return name
}

export function builtinToolTitle(tool: string, locale: string): string {
  return productName(locale) + (locale.startsWith('zh') ? '：' : ': ') + builtinToolName(tool)
}

/** A server where a list names it: the app for its own, which Codex may hold under a longer name. */
export function displayServerName(server: string, locale: string): string {
  return /^kettu(?:-kettu(?:-\d+)?)?$/.test(server) ? productName(locale) : server
}

export function displayToolTitle(title: string, locale: string): string {
  if (!title.includes(KETTU_SERVER)) return title
  const parts = title.split(',')
  const names: string[] = []
  for (const part of parts) {
    const name = part.trim()
    const call = mcpCallOf(name) ?? mcpCallOf(name.replace(/^mcp__?kettu_/, 'kettu: '))
    if (call?.server === KETTU_SERVER) {
      names.push(builtinToolTitle(call.tool, locale))
    } else if (call || builtinToolName(name) !== name) {
      names.push(builtinToolName(name))
    } else {
      return title
    }
  }
  return names.join(', ')
}

/** A running call's summary, or the names of all tools in a script when it has no summary. */
export function displayActivityText(
  activity: SessionActivity | null | undefined,
  locale: string,
): string | undefined {
  if (activity?.detail?.trim()) return activity.detail
  const title = activity?.title.trim()
  if (!title) return undefined
  const calls = mcpCallsOf(title)
  if (!calls) {
    const parts = title.split(',').map((part) => part.trim())
    const prefix = KETTU_SERVER + '.'
    if (
      !parts.some((part) => part.startsWith(prefix)) ||
      !parts.every((part) => /^[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*$/.test(part))
    ) {
      return displayToolTitle(title, locale)
    }
    return parts
      .map((part) =>
        part.startsWith(prefix)
          ? builtinToolTitle(part.slice(prefix.length), locale)
          : part.replace('.', ': '),
      )
      .join(', ')
  }
  return calls
    .map(({ server, tool }) =>
      server === KETTU_SERVER ? builtinToolTitle(tool, locale) : `${server}: ${tool}`,
    )
    .join(', ')
}

// Older hosts send the already translated notification with the original tool id.
export function permissionBody(body: string): string {
  for (const [prefix, locale] of [
    ['Wants to use ', 'en'],
    ['想使用 ', 'zh-CN'],
  ] as const) {
    if (body.startsWith(prefix)) return prefix + displayToolTitle(body.slice(prefix.length), locale)
  }
  return displayToolTitle(body, body.includes('：') ? 'zh-CN' : 'en')
}
