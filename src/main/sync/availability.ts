// Tells what this computer could not read from what the user deleted. Everything an export leaves
// out is looked up here, so a file that is too large or a folder without permission never reads as
// a deletion, and an incoming change never lands on content nobody could compare it with.

import {
  decodeSyncItemId,
  SYNC_HASHED_ITEM_ID_PREFIX,
  type ConfigSyncDomain,
  type SyncOptionalDomains,
} from '@shared/config-sync'
import type {
  HostSyncProjectMetaItem,
  SyncUnavailableItem,
  SyncUnavailableScope,
} from '@shared/config-sync-bridge'
import {
  effectiveSetting,
  sameSettingValue,
  type PluginSetting,
  type PluginSettingValue,
} from '@shared/plugin-settings'
import type { ExportedSyncItems, PortablePluginItem } from './provider'

type CollectionDomain = Exclude<ConfigSyncDomain, 'settings'>

/** Items every computer has from the start: the cloud's copy wins on a first connection. */
export const SINGLETON_ITEM_IDS: ReadonlySet<string> = new Set([
  '_builtin-disabled',
  '_kettu-builtin',
  'prefs:default',
  'relay-prefs:default',
])

/**
 * Whether an item is only what every computer has by itself: a singleton, or a project nobody
 * gave an icon, a script, a pin or a group. Such a copy yields to the other side without asking.
 */
export function isUntouchedItem(domain: CollectionDomain, itemId: string, value: unknown): boolean {
  if (SINGLETON_ITEM_IDS.has(itemId)) return true
  if (domain !== 'tasks-board' || !value || typeof value !== 'object') return false
  const meta = value as Partial<HostSyncProjectMetaItem>
  return (
    !meta.icon &&
    !meta.scripts?.length &&
    meta.pinnedAt == null &&
    meta.groupName == null &&
    (!meta.folderName || meta.folderName.toLowerCase() === meta.name?.toLowerCase())
  )
}

/** Whether a plugin is as its installation left it: its user chose nothing for it yet. */
export function isAsInstalled(
  { enabled, values, toolAgents, channelKinds = {} }: PortablePluginItem,
  settings: readonly PluginSetting[],
): boolean {
  // A setting nobody touched is there too, with what it holds by itself.
  const isUntouched = ([key, value]: [string, PluginSettingValue]): boolean =>
    settings.some(
      (setting) => setting.key === key && sameSettingValue(effectiveSetting(setting, null), value),
    )
  return (
    enabled &&
    toolAgents === 'all' &&
    Object.keys(channelKinds).length === 0 &&
    Object.entries(values).every(isUntouched)
  )
}

/** Matches a logical ID by its prefix, also when the ID was hashed for being too long. */
export function hasSyncPrefixToken(itemId: string, prefixWithColon: string): boolean {
  const logical = decodeSyncItemId(itemId) ?? itemId
  if (logical.startsWith(prefixWithColon)) return true
  if (itemId.startsWith(SYNC_HASHED_ITEM_ID_PREFIX)) {
    const stem = prefixWithColon.slice(0, -1)
    const rest = itemId.slice(SYNC_HASHED_ITEM_ID_PREFIX.length)
    return rest.startsWith(`${stem}-`) || rest.startsWith(`${stem}_`)
  }
  return false
}

/** Which switch of the `optional` domain an item belongs to, or null when it has none. */
export function optionalDomainKeyOf(
  itemId: string,
  value?: unknown,
): keyof SyncOptionalDomains | null {
  if (value && typeof value === 'object' && 'kind' in value) {
    const kind = (value as { kind?: unknown }).kind
    if (kind === 'bot_persona') return 'botPersonas'
    if (kind === 'routine') return 'routines'
    if (kind === 'ssh_bookmark' || kind === 'ssh_credential') return 'sshBookmarks'
    if (kind === 'model_provider') return 'modelProviders'
  }
  if (hasSyncPrefixToken(itemId, 'bot-persona:')) return 'botPersonas'
  if (hasSyncPrefixToken(itemId, 'routine:')) return 'routines'
  if (
    hasSyncPrefixToken(itemId, 'ssh-bookmark:') ||
    hasSyncPrefixToken(itemId, 'ssh-credential:')
  ) {
    return 'sshBookmarks'
  }
  if (hasSyncPrefixToken(itemId, 'model-provider:')) return 'modelProviders'
  return null
}

// Each stamped folder can be restored without forgetting other parts of the same domain.
export function folderScope(name: string): SyncUnavailableScope | undefined {
  if (name === 'bots') return 'optional.botPersonas'
  if (name === 'themes' || name === 'theme-tweaks') return name
  return undefined
}

/** The part of a domain that is read as one, or null for an item that is read on its own. */
export function scopeOfItem(domain: CollectionDomain, itemId: string): SyncUnavailableScope | null {
  switch (domain) {
    case 'themes':
      return hasSyncPrefixToken(itemId, 'tweak:') ? 'theme-tweaks' : 'themes'
    case 'plugins':
      return 'plugins'
    case 'memory':
      return 'memory'
    case 'tasks-board':
      return 'tasksBoard'
    case 'workflows':
      return 'workflows'
    case 'skills':
      return hasSyncPrefixToken(itemId, 'custom:') ? 'skills.custom' : null
    case 'commands-roles':
      return hasSyncPrefixToken(itemId, 'role:') ? 'commandsRoles.roles' : 'commandsRoles.commands'
    case 'hosts-network':
      return hasSyncPrefixToken(itemId, 'host-alias:') ? 'hostsNetwork.hostAliases' : null
    case 'optional': {
      const key = optionalDomainKeyOf(itemId)
      return key === null || key === 'sshBookmarks' ? null : `optional.${key}`
    }
    case 'secrets': {
      if (hasSyncPrefixToken(itemId, 'ssh-secret:')) return 'secrets.ssh'
      const logical = decodeSyncItemId(itemId) ?? itemId
      if (logical === 'service:cloudflare-token') return 'secrets.cloudflare'
      if (logical === 'service:own-relay-key' || hasSyncPrefixToken(itemId, 'service:')) {
        return 'secrets.ownRelayKeys'
      }
      return 'secrets.marketKeys'
    }
    default:
      return null
  }
}

const MEMORY_LAYERS = ['global', 'project', 'bot'] as const

export function isScopeUnavailable(
  domain: CollectionDomain,
  itemId: string,
  unavailableScopes: ReadonlySet<SyncUnavailableScope>,
): boolean {
  if (unavailableScopes.size === 0) return false
  if (domain === 'memory') {
    const layer = MEMORY_LAYERS.find((name) => hasSyncPrefixToken(itemId, `${name}:`))
    if (layer && unavailableScopes.has(`memory.${layer}`)) return true
  }
  const scope = scopeOfItem(domain, itemId)
  return scope !== null && unavailableScopes.has(scope)
}

/** What one export could not read, as scopes and as single items. */
export class SyncGaps {
  private readonly scopes: Set<SyncUnavailableScope>
  private readonly items = new Map<string, SyncUnavailableItem>()

  constructor(source: {
    unavailableScopes?: readonly SyncUnavailableScope[]
    unavailableItems?: readonly SyncUnavailableItem[]
  }) {
    this.scopes = new Set(source.unavailableScopes ?? [])
    for (const item of source.unavailableItems ?? []) {
      this.items.set(`${item.domain}\0${item.itemId}`, item)
    }
  }

  addScope(scope: SyncUnavailableScope): void {
    this.scopes.add(scope)
  }

  /** Older snapshots do not say whether a missing folder had synced content. */
  static fromSnapshot(snapshot: ExportedSyncItems): SyncGaps {
    const gaps = new SyncGaps(snapshot)
    for (const scope of snapshot.missingScopes ?? []) gaps.addScope(scope)
    return gaps
  }

  blocksRestore(domain: CollectionDomain, itemId: string): boolean {
    if (domain === 'commands-roles' || domain === 'workflows') return this.has(domain, itemId)
    if (domain === 'skills' && itemId.startsWith('custom:')) return this.has(domain, itemId)
    if (domain === 'optional' || domain === 'hosts-network') {
      return (
        /^(model-provider|ssh-credential|ssh-bookmark):/.test(itemId) && this.has(domain, itemId)
      )
    }
    return false
  }

  has(domain: CollectionDomain, itemId: string): boolean {
    return (
      this.items.has(`${domain}\0${decodeSyncItemId(itemId) ?? itemId}`) ||
      this.items.has(`${domain}\0${itemId}`) ||
      isScopeUnavailable(domain, itemId, this.scopes)
    )
  }

  listItems(): SyncUnavailableItem[] {
    return [...this.items.values()]
  }
}
