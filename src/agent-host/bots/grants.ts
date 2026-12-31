// What a Bot may do and where, as text and as checks.

import {
  activeBotGrants,
  BOT_DESCRIPTION_CHARS,
  BOT_MAX_GRANTS,
  botGrantHold,
  botProjectBasename,
  sameBotGrantRef,
  deriveLegacyTargetsFromAuthorizedHosts,
  isBotPlaceGrant,
  normalizeBotProjectPath,
  type Bot,
  type BotCreatedBy,
  type BotGrant,
  type BotGrantLevel,
  type BotGrantRef,
  type BotHostTarget,
  type BotProposerInfo,
  type BotTargetPolicy,
  type BotTemporaryGrant,
  type BotView,
} from '@shared/bots'
import {
  authorizedHostsFromGrants,
  highestGrantLevel,
  normalizeBotGrants,
  scopeOfLevel,
  widerGrantIndices,
} from '@shared/bot-grants'
import type { Platform } from '@shared/platform'
import type { PermissionScope } from '@shared/routines'
import { cutText } from '@shared/whole-text'
import { HostError } from '../errors'
import { tYuyu } from '../i18n'

/** Harnesses that gate each tool call, so a main chat's automatic allows stay in the Bot's folder. */
export const WORKSPACE_SCOPED_HARNESSES = new Set(['claude-code', 'codex'])

/** The grants' highest level as a Routines-style scope, for clients that still show one. */
export function legacyScopeOf(grants: readonly BotGrant[]): PermissionScope | null {
  const high = highestGrantLevel(grants)
  if (high === null) return null
  return scopeOfLevel(high === 'full' ? 'commands' : high)
}

/** What a client that predates grants reads off a Bot: its grants as hosts, scope and mode. */
export function legacyView(
  bot: Bot,
): Pick<
  BotView,
  | 'authorizedHosts'
  | 'unassignedTargetPolicy'
  | 'targetMode'
  | 'targets'
  | 'scope'
  | 'ownerPermissionMode'
> {
  const authorizedHosts = authorizedHostsFromGrants(bot.grants)
  const derived = deriveLegacyTargetsFromAuthorizedHosts(authorizedHosts)
  return {
    authorizedHosts,
    unassignedTargetPolicy: 'ask',
    targetMode: derived.targetMode,
    targets: derived.targets,
    scope: legacyScopeOf(bot.grants) ?? { level: 'read', web: true },
    ownerPermissionMode: highestGrantLevel(bot.grants) === 'full' ? 'full-access' : null,
  }
}

const LEVEL_TEXT: Record<BotGrantLevel, string> = {
  read: 'read-only',
  write: 'read-write files',
  commands: 'read-write + commands',
  full: 'full access',
}

/** The Bot with one authorization no longer waiting for the user. */
export function withoutGrantHold(bot: Bot, ref: BotGrantRef): Bot {
  const holds = bot.grantHolds?.filter((hold) => !sameBotGrantRef(hold, ref)) ?? []
  const next: Bot = { ...bot, grantHolds: holds }
  if (holds.length === 0) delete next.grantHolds
  return next
}

/** One line per grant for the main conversation's context. */
export function describeGrants(bot: Pick<Bot, 'grants' | 'grantHolds'>): string {
  return bot.grants
    .map((grant) => {
      if (grant.kind === 'ssh') {
        if (botGrantHold(bot, { kind: 'ssh', serverId: grant.serverId })) {
          return `- SSH server ${grant.name ?? grant.serverId} [${grant.serverId}]: paused, not usable until the user confirms it in this Bot's settings`
        }
        return `- SSH server ${grant.name ?? grant.serverId} [${grant.serverId}]: ${grant.level === 'exec' ? 'exec' : 'read-only'}`
      }
      if (grant.kind === 'mcp_tool') {
        return `- MCP tool ${grant.server} · ${grant.tool}: always allow`
      }
      const host = grant.hostId === null ? 'this computer' : (grant.hostName ?? grant.hostId)
      const what =
        grant.kind === 'computer'
          ? `every project on ${host}`
          : `${grant.kind} ${grant.name ?? grant.path} [${grant.path}] on ${host}`
      return `- ${what}: ${LEVEL_TEXT[grant.level]}`
    })
    .join('\n')
}

/** The allowlist of computers, projects and folders the Bot's grants name. */
export function targetPolicy(bot: Bot): BotTargetPolicy {
  return { authorizedHosts: authorizedHostsFromGrants(bot.grants) }
}

/** Whether a Bot's permanent or temporary grants reference any paired remote computer. */
export function botAuthorizesRemoteHost(
  bot: Pick<Bot, 'grants'>,
  temporary: readonly BotTemporaryGrant[],
): boolean {
  for (const grant of bot.grants) {
    if (isBotPlaceGrant(grant) && grant.hostId !== null) return true
  }
  for (const grant of temporary) {
    if (grant.hostId !== null) return true
  }
  return false
}

export function normalizeScopeBasename(scope: string): string {
  const part = scope.split('/').pop() ?? scope
  return part.trim().toLowerCase()
}

const MAX_GRANT_DISPLAY_NAME_UNITS = 200

/**
 * Trims a grant display name and caps it to `isBotGrant`'s 200 UTF-16 code-unit limit along
 * Unicode code-point boundaries so multi-unit characters are never split in half.
 */
function truncateGrantDisplayName(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  if (!trimmed) return undefined
  if (trimmed.length <= MAX_GRANT_DISPLAY_NAME_UNITS) return trimmed
  let out = ''
  for (const ch of trimmed) {
    if (out.length + ch.length > MAX_GRANT_DISPLAY_NAME_UNITS) break
    out += ch
  }
  return out.trimEnd() || undefined
}

// Only replace the ID fallback. A display refresh must not re-resolve permissions or
// overwrite a name someone has already chosen, even when the paired host is offline.
export function withGrantHostNames(bot: Bot, targets: readonly BotHostTarget[]): Bot {
  if (!targets.length) return bot
  let grants: BotGrant[] | undefined
  for (const [index, grant] of bot.grants.entries()) {
    if (!isBotPlaceGrant(grant) || !grant.hostId || grant.hostName !== grant.hostId) continue
    const target = targets.find((host) => host.hostId === grant.hostId)
    const hostName = truncateGrantDisplayName(target?.name)
    if (!hostName || hostName === grant.hostId) continue
    grants ??= bot.grants.slice()
    grants[index] = { ...grant, hostName }
  }
  return grants ? { ...bot, grants } : bot
}

export interface ResolveBotGrantNamesOptions {
  targets: readonly BotHostTarget[]
  localHostName?: string
  localPlatform?: Platform
  existingGrants?: readonly BotGrant[]
  sshServerName?: (serverId: string) => string | undefined
}

/**
 * Resolves canonical display names for proposed Bot grants across create, update, and direct-apply
 * paths. Agent-supplied `hostName` and `name` are always ignored:
 * - Computer: local host real name / discovered host real name -> existing grant's stored hostName
 *   for the same hostId -> raw hostId (so older clients never read an empty hostName as this computer).
 * - Project: registered project name -> existing grant's stored name -> path basename.
 * - Folder: existing grant's stored name -> path basename.
 * - SSH: managed SSH server real name -> existing grant's stored name -> omitted.
 */
export function resolveBotGrantDisplayNames(
  grants: readonly BotGrant[],
  options: ResolveBotGrantNamesOptions,
): BotGrant[] {
  const hostById = new Map(options.targets.map((t) => [t.hostId, t]))
  const localPlatform: Platform = options.localPlatform ?? 'linux'
  const platformOf = (hostId: string | null, rawPath?: string): Platform =>
    hostById.get(hostId)?.platform ??
    (hostId === null ? localPlatform : rawPath?.includes('\\') ? 'win32' : 'linux')

  const existingHostName = new Map<string | null, string>()
  const existingProjectName = new Map<string, string>()
  const existingFolderName = new Map<string, string>()
  const existingSshName = new Map<string, string>()

  for (const grant of options.existingGrants ?? []) {
    if (grant.kind === 'ssh') {
      const stored = grant.name?.trim()
      if (stored && !existingSshName.has(grant.serverId)) {
        existingSshName.set(grant.serverId, stored)
      }
      continue
    }
    if (!isBotPlaceGrant(grant)) continue
    const storedHost = grant.hostName?.trim()
    if (storedHost && storedHost !== grant.hostId && !existingHostName.has(grant.hostId)) {
      existingHostName.set(grant.hostId, storedHost)
    }
    if (grant.kind === 'project' || grant.kind === 'folder') {
      const storedName = grant.name?.trim()
      if (storedName) {
        const key = `${grant.hostId ?? ''}:${normalizeBotProjectPath(grant.path, platformOf(grant.hostId, grant.path))}`
        const table = grant.kind === 'project' ? existingProjectName : existingFolderName
        if (!table.has(key)) table.set(key, storedName)
      }
    }
  }

  const localName = options.localHostName?.trim() || undefined

  return grants.map((grant): BotGrant => {
    if (grant.kind === 'mcp_tool') return { ...grant }
    if (grant.kind === 'ssh') {
      const name = truncateGrantDisplayName(
        options.sshServerName?.(grant.serverId)?.trim() || existingSshName.get(grant.serverId),
      )
      return {
        kind: 'ssh',
        serverId: grant.serverId,
        ...(name ? { name } : {}),
        level: grant.level,
      }
    }
    const host = hostById.get(grant.hostId)
    const hostName = truncateGrantDisplayName(
      grant.hostId === null
        ? host?.name?.trim() || localName || existingHostName.get(null)
        : host?.name?.trim() || existingHostName.get(grant.hostId) || grant.hostId,
    )
    if (grant.kind === 'computer') {
      return {
        kind: 'computer',
        hostId: grant.hostId,
        ...(hostName ? { hostName } : {}),
        level: grant.level,
      }
    }
    const platform = platformOf(grant.hostId, grant.path)
    const want = normalizeBotProjectPath(grant.path, platform)
    const key = `${grant.hostId ?? ''}:${want}`
    const matchedProject =
      grant.kind === 'project'
        ? host?.projects.find((p) => normalizeBotProjectPath(p.path, platform) === want)
        : undefined
    const existingName =
      grant.kind === 'project' ? existingProjectName.get(key) : existingFolderName.get(key)
    const name = truncateGrantDisplayName(
      (grant.kind === 'project' ? matchedProject?.name?.trim() : undefined) ||
        existingName ||
        botProjectBasename(grant.path, platform).trim(),
    )
    return {
      kind: grant.kind,
      hostId: grant.hostId,
      ...(hostName ? { hostName } : {}),
      path: grant.path,
      ...(name ? { name } : {}),
      level: grant.level,
    }
  })
}

function grantPermissionSignature(grant: BotGrant): string {
  if (grant.kind === 'mcp_tool') {
    return JSON.stringify(['mcp_tool', grant.server, grant.tool, grant.grantedAt ?? null])
  }
  if (grant.kind === 'ssh') {
    return JSON.stringify(['ssh', grant.serverId, grant.level])
  }
  if (grant.kind === 'computer') {
    return JSON.stringify(['computer', grant.hostId, grant.level])
  }
  return JSON.stringify([grant.kind, grant.hostId, grant.path, grant.level])
}

/**
 * Whether two grant lists confer the exact same permissions, ignoring display names (`hostName`
 * and `name`) and list order.
 */
export function sameBotGrantPermissions(
  before: readonly BotGrant[],
  after: readonly BotGrant[],
): boolean {
  const left = normalizeBotGrants(before).map(grantPermissionSignature).sort()
  const right = normalizeBotGrants(after).map(grantPermissionSignature).sort()
  if (left.length !== right.length) return false
  return left.every((sig, idx) => sig === right[idx])
}

/** Only replay a single SSH edit when its own server is still as the user saw it. */
export function mergeGrantEdit(
  current: BotGrant[],
  requested: BotGrant[],
  base?: BotGrant[],
): BotGrant[] {
  if (!base || sameBotGrantPermissions(base, current)) return requested
  const reason = 'botGrantCard.grantsChanged'
  const conflict = new HostError('conflict', tYuyu(reason), { reason })
  const before = normalizeBotGrants(base)
  const other = (grant: BotGrant) => grant.kind !== 'ssh'
  if (!sameBotGrantPermissions(before.filter(other), requested.filter(other))) throw conflict

  const servers = (grants: BotGrant[]) =>
    new Map(grants.filter((g) => g.kind === 'ssh').map((g) => [g.serverId, g]))
  const old = servers(before)
  const next = servers(requested)
  const changed = [...new Set([...old.keys(), ...next.keys()])].filter(
    (id) => old.get(id)?.level !== next.get(id)?.level,
  )
  if (changed.length === 0) return current
  const id = changed[0]!
  if (changed.length !== 1 || servers(current).get(id)?.level !== old.get(id)?.level) throw conflict
  const grant = next.get(id)
  const kept = current.filter((g) => g.kind !== 'ssh' || g.serverId !== id)
  if (!grant) return kept
  if (kept.length >= BOT_MAX_GRANTS) throw conflict
  return [...kept, grant]
}

export interface EnrichBotProposalParams {
  sessionId: string
  grants: readonly BotGrant[]
  existingGrants?: readonly BotGrant[]
  sessionTitle?: string | null
  requestSnippet?: string | null
  sshServerName?: (serverId: string) => string | undefined
  targets: readonly BotHostTarget[]
  localHostName: string
  localPlatform: Platform
  proposerBot: Pick<Bot, 'id' | 'name' | 'avatar' | 'grants' | 'grantHolds'> | undefined
  now: number
}

/**
 * Enriches proposed Bot grants (on create or update) with canonical display names, marks grants
 * the proposing Bot does not itself hold, and records creation provenance (`createdBy`).
 */
export function enrichBotCreateProposal(params: EnrichBotProposalParams): {
  grants: BotGrant[]
  proposer: BotProposerInfo
} {
  const hostById = new Map(params.targets.map((t) => [t.hostId, t]))
  const platformOf = (hostId: string | null): Platform =>
    hostById.get(hostId)?.platform ?? (hostId === null ? params.localPlatform : 'linux')
  const grants = resolveBotGrantDisplayNames(params.grants, {
    targets: params.targets,
    localHostName: params.localHostName,
    localPlatform: params.localPlatform,
    existingGrants: params.existingGrants,
    sshServerName: params.sshServerName,
  })

  const request = cutText(params.requestSnippet?.trim() ?? '', BOT_DESCRIPTION_CHARS) || undefined
  const proposerBot = params.proposerBot
  if (proposerBot) {
    const wider = widerGrantIndices(
      grants,
      activeBotGrants(proposerBot),
      platformOf,
      params.existingGrants,
    )
    const createdBy: BotCreatedBy = {
      kind: 'bot',
      at: params.now,
      botId: proposerBot.id,
      botName: proposerBot.name,
      sessionId: params.sessionId,
      ...(request ? { request } : {}),
    }
    return {
      grants,
      proposer: {
        botId: proposerBot.id,
        botName: proposerBot.name,
        avatar: proposerBot.avatar,
        ...(wider.length > 0 ? { widerGrantIndices: wider } : {}),
        createdBy,
      },
    }
  }

  const sessionTitle = cutText(params.sessionTitle?.trim() ?? '', 160) || undefined
  const createdBy: BotCreatedBy = {
    kind: 'session',
    at: params.now,
    sessionId: params.sessionId,
    ...(sessionTitle ? { sessionTitle } : {}),
    ...(request ? { request } : {}),
  }
  return { grants, proposer: { createdBy } }
}
