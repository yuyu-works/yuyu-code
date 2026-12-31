// Edits from clients that show less of a Bot's authorizations than it has. What they cannot show is
// taken from the Bot itself.

import {
  authorizedHostsFromGrants,
  grantLevelForTarget,
  grantLevelOfScope,
  grantLevelRank,
  grantsFromAuthorizedHosts,
  highestGrantLevel,
  minGrantLevel,
} from '@shared/bot-grants'
import { BOT_OWNER_ROLE, type BotRoleChoices } from '@shared/bot-channel-roles'
import {
  isBotPlaceGrant,
  normalizeAuthorizedHosts,
  normalizeBotProjectPath,
  type BotAuthorizedHost,
  type BotChanges,
  type BotChannelBinding,
  type BotChannelBindingPatch,
  type BotGrant,
  type BotGrantLevel,
} from '@shared/bots'
import type { Platform } from '@shared/platform'
import { legacyScopeOf } from './grants'

/** An edit of the places a Bot may go, from a client that predates `grants`. */
type OlderEdit = Pick<BotChanges, 'authorizedHosts' | 'scope' | 'ownerPermissionMode'>

/** The one level the edit gives a place, and whether the user picked it or was just shown it. */
function levelOf(
  edit: OlderEdit,
  current: readonly BotGrant[],
): { level: BotGrantLevel; picked: 'higher' | 'lower' | null } {
  const { scope, ownerPermissionMode: mode } = edit
  const high = highestGrantLevel(current)
  const shown = legacyScopeOf(current)?.level
  const level = mode === 'full-access' ? 'full' : grantLevelOfScope(scope?.level ?? shown ?? 'edit')
  const picked =
    mode === 'full-access'
      ? high !== 'full'
      : (mode !== undefined && high === 'full') || (scope !== undefined && scope.level !== shown)
  if (!picked) return { level, picked: null }
  const lower = high !== null && grantLevelRank(level) < grantLevelRank(high)
  return { level, picked: lower ? 'lower' : 'higher' }
}

/** A place the edit names, at the level the Bot has there already. */
function atKeptLevel(
  grant: BotGrant,
  current: readonly BotGrant[],
  platformOf: (hostId: string | null) => Platform,
): BotGrant {
  if (grant.kind === 'computer') {
    const before = current.find((item) => item.kind === 'computer' && item.hostId === grant.hostId)
    return before?.kind === 'computer' ? { ...grant, level: before.level } : grant
  }
  if (grant.kind === 'project') {
    const target = { hostId: grant.hostId, path: grant.path, source: 'project' as const }
    const level = grantLevelForTarget(current, [], target, platformOf(grant.hostId))
    return level ? { ...grant, level } : grant
  }
  // A folder is sent as read-only or not, so only a change between the two is the user's.
  if (grant.kind !== 'folder' || grant.level === 'read') return grant
  const pathOf = (path: string) => normalizeBotProjectPath(path, platformOf(grant.hostId))
  const before = current.find(
    (item) =>
      item.kind === 'folder' &&
      item.hostId === grant.hostId &&
      item.level !== 'read' &&
      pathOf(item.path) === pathOf(grant.path),
  )
  return before?.kind === 'folder' ? { ...grant, level: before.level } : grant
}

function atMost(grant: BotGrant, level: BotGrantLevel): BotGrant {
  return isBotPlaceGrant(grant) ? { ...grant, level: minGrantLevel(grant.level, level) } : grant
}

/**
 * Folders the client does not know: it wrote none for their computer, not even an empty list. Those of
 * a computer it did show go when the user took that computer off.
 */
function foldersLeftOut(
  sent: readonly BotAuthorizedHost[],
  current: readonly BotGrant[],
): Extract<BotGrant, { kind: 'folder' }>[] {
  const idOf = (host: BotAuthorizedHost) => host.hostId?.trim() ?? null
  const named = new Set(sent.map(idOf))
  const written = new Set(sent.filter((host) => host.extraFolders !== undefined).map(idOf))
  const shown = new Set<string | null>()
  for (const grant of current) {
    if (grant.kind === 'computer' || grant.kind === 'project') shown.add(grant.hostId)
  }
  return current.filter(
    (grant) =>
      grant.kind === 'folder' &&
      !written.has(grant.hostId) &&
      (named.has(grant.hostId) || (written.size === 0 && !shown.has(grant.hostId))),
  ) as Extract<BotGrant, { kind: 'folder' }>[]
}

/**
 * The places an older client's edit leaves a Bot with. A place it kept stays at the level it had, and a
 * new one gets the level the client showed. A higher level the user picked there goes for every place
 * the client shows, a lower one only holds back those above it.
 */
export function placesOfOlderEdit(
  edit: OlderEdit,
  current: readonly BotGrant[],
  platformOf: (hostId: string | null) => Platform,
): BotGrant[] {
  const { level, picked } = levelOf(edit, current)
  const hosts = normalizeAuthorizedHosts(edit.authorizedHosts ?? authorizedHostsFromGrants(current))
  const asked = grantsFromAuthorizedHosts(hosts, level)
  const folders = foldersLeftOut(edit.authorizedHosts ?? hosts, current)
  if (picked === 'higher') return [...asked, ...folders]
  const whole = new Set(
    hosts.filter((host) => host.projectMode === 'all_projects').map((host) => host.hostId),
  )
  const kept = [
    ...asked.map((grant) => atKeptLevel(grant, current, platformOf)),
    // Projects with a level of their own on a computer the client shows as a whole.
    ...current.filter((grant) => grant.kind === 'project' && whole.has(grant.hostId)),
    ...folders,
  ]
  return picked === 'lower' ? kept.map((grant) => atMost(grant, level)) : kept
}

/**
 * A channel's settings as a phone raises its level from reading again. A phone shows that level and
 * none of the other people the channel answers, so those who acted without asking do not come back
 * with it: they ask first, until the owner picks otherwise where they are shown.
 */
export function othersAskFirst(
  binding: BotChannelBinding,
  patch: BotChannelBindingPatch,
): BotChannelBinding {
  const raised = patch.maxLevel !== undefined && patch.maxLevel !== 'read'
  if (binding.maxLevel !== 'read' || !raised || patch.access || patch.chatAccess) return binding
  const asking = (choices: BotRoleChoices): BotRoleChoices =>
    Object.fromEntries(
      Object.entries(choices).map(([role, access]) => [
        role,
        access === 'act' && role !== BOT_OWNER_ROLE ? 'ask' : access,
      ]),
    )
  const { access, chatAccess } = binding
  return {
    ...binding,
    ...(access ? { access: asking(access) } : {}),
    ...(chatAccess
      ? {
          chatAccess: Object.fromEntries(
            Object.entries(chatAccess).map(([chatId, choices]) => [chatId, asking(choices)]),
          ),
        }
      : {}),
  }
}
