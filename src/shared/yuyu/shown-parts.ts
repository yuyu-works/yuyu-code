// Parts of an approval card or plugin consent that older clients cannot display. Clients send the
// names they actually rendered in `shown`; the host refuses confirmation when a required part is
// absent so an unupdated client can never approve something it did not show.

import { HANDOFF_REASON_CHARS, type BotHandoffAsk } from '../bot-handoff-ask'
import type { BotToolItem } from '../bot-tools'
import { permissionRisk } from '../plugin-permissions'
import type { PluginContents, PluginHeldUpdate } from '../plugins'
import type {
  BotChangeEntry,
  BotChannelReplyEntry,
  BotTargetAccessEntry,
  ExtensionChangeEntry,
  ProjectMcpEntry,
  ThreadEntry,
} from '../thread'

export const SHOWN_PARTS = [
  'files',
  'tools',
  'handoff',
  'handoffFullText',
  'grantOutcome',
  'folderTrust',
  'allowedTools',
  'serverInputs',
  'access',
  'hold',
] as const

export type ShownPart = (typeof SHOWN_PARTS)[number]

export const SHOWN_PARTS_MAX = 20
export const SHOWN_PART_MAX_CHARS = 40

const KNOWN_SHOWN_PARTS: ReadonlySet<string> = new Set(SHOWN_PARTS)

export function isShownPart(value: unknown): value is ShownPart {
  return typeof value === 'string' && KNOWN_SHOWN_PARTS.has(value)
}

export function hasShownPart(shown: readonly ShownPart[] | undefined, part: ShownPart): boolean {
  return shown !== undefined && shown.includes(part)
}

export function hasAllShownParts(
  shown: readonly ShownPart[] | undefined,
  required: readonly ShownPart[],
): boolean {
  if (required.length === 0) return true
  return shown !== undefined && required.every((part) => shown.includes(part))
}

/** High-risk permissions older mobile clients already highlighted in red. */
export const LEGACY_HIGH_PERMISSIONS: ReadonlySet<string> = new Set([
  'sessions.content',
  'requests.answer',
  'sessions.start',
  'bots.bridge',
  'network.custom',
  'kettu.connector',
])

export function isNewHighPermission(permission: string): boolean {
  return permissionRisk(permission) === 'high' && !LEGACY_HIGH_PERMISSIONS.has(permission)
}

export type ShownCardEntry =
  | Pick<BotChannelReplyEntry, 'kind' | 'files'>
  | Pick<BotChangeEntry, 'kind' | 'action' | 'bot' | 'before'>
  | Pick<BotTargetAccessEntry, 'kind' | 'handoff'>
  | Pick<ProjectMcpEntry, 'kind' | 'folderTrust'>
  | Pick<ExtensionChangeEntry, 'kind' | 'install'>

/** Canonical identity key of a Bot tool item shared by host checks and approval cards. */
export function botToolKey(item: Pick<BotToolItem, 'kind' | 'id' | 'name' | 'source'>): string {
  return `${item.kind}\0${item.id}\0${item.name}\0${item.source}`
}

export function toolKeys(items: readonly BotToolItem[] | undefined): string[] {
  return (items ?? []).map(botToolKey).sort()
}

function botToolsChanged(before: BotChangeEntry['before'], after: BotChangeEntry['bot']): boolean {
  const beforeInstalled = before?.installedTools !== false
  const afterInstalled = after.installedTools !== false
  if (beforeInstalled !== afterInstalled) return true
  const left = toolKeys(before?.ownTools)
  const right = toolKeys(after.ownTools)
  if (left.length !== right.length) return true
  return left.some((item, index) => item !== right[index])
}

// Keep reporting the extra marker to hosts that require it for long jobs.
export function handoffParts(ask: BotHandoffAsk): ShownPart[] {
  return ask.textLength !== undefined && ask.textLength > HANDOFF_REASON_CHARS
    ? ['handoff', 'handoffFullText']
    : ['handoff']
}

/** Card parts an approval card contains that older clients cannot render. */
export function partsOf(entry: ThreadEntry | ShownCardEntry): ShownPart[] {
  switch (entry.kind) {
    case 'bot_channel_reply':
      return (entry.files?.length ?? 0) > 0 ? ['files'] : []
    case 'bot_change':
      return entry.action !== 'delete' && botToolsChanged(entry.before, entry.bot) ? ['tools'] : []
    case 'bot_target_access':
      // The host checks the complete text on its own card. Older clients report only handoff.
      return entry.handoff ? ['handoff'] : []
    case 'project_mcp':
      return entry.folderTrust === true ? ['folderTrust'] : []
    case 'extension_change': {
      if (entry.install?.kind !== 'plugin') return []
      const parts: ShownPart[] = []
      if (entry.install.allowedTools?.length) parts.push('allowedTools')
      if (entry.install.servers?.some((server) => server.variables?.length || server.usesSecrets))
        parts.push('serverInputs')
      return parts
    }
    default:
      return []
  }
}

/** Whether installing or reviewing a plugin requires the client to declare `access`. */
export function needsFullConsent(
  contents: Pick<PluginContents, 'permissions'> & Partial<Pick<PluginContents, 'allows'>>,
): boolean {
  return (
    contents.permissions.some(isNewHighPermission) ||
    (contents.allows !== undefined && contents.allows.length > 0)
  )
}

/** Whether applying a held plugin update requires the client to declare `access`. */
export function heldNeedsFullConsent(
  held: Pick<PluginHeldUpdate, 'permissions' | 'servers' | 'native' | 'allows'>,
): boolean {
  return (
    held.permissions.some(isNewHighPermission) ||
    (held.servers !== undefined && held.servers.length > 0) ||
    held.native === true ||
    (held.allows !== undefined && held.allows.length > 0)
  )
}
