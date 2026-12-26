// What a sync takes for deleted. An item of a project that is not found may still exist: the
// project is archived, removed, elsewhere or not read, or its files are. So memories only count as
// deleted once they were deleted through Kettu, which the agent host notes, and a project's
// metadata never. A plugin only counts once it was uninstalled, as its record may be lost too.

import { canonicalPluginId } from '@shared/plugin-sync-id'
import { decodeSyncItemId, type SyncRemoteItemMeta } from '@shared/config-sync'
import type {
  HostSyncDeletedMemory,
  HostSyncMemoryEntry,
  SyncUnavailableItem,
} from '@shared/config-sync-bridge'
import { contentKey, sha256 } from '../../agent-host/memory/builtin-driver'
import { memoryItemId, type ExportedSyncItems, type LocalSyncInput } from './provider'

/**
 * The checksum of the content a deletion in the cloud removed, or null when that is not certain.
 * The cloud does not tell, but a deletion only replaces a version its device has seen: one after
 * the version last synced here was made knowing it. An older one never saw what is here.
 */
export function deletedChecksum(
  known: { revision: number; record: { baseChecksum: string | null } } | undefined,
  deletedRevision: number,
): string | null {
  if (!known || known.revision <= 0 || deletedRevision <= known.revision) return null
  return known.record.baseChecksum
}

interface Tracked {
  pendingApply?: string
  pendingUpload?: boolean
  gated?: boolean
  record: { domain: string; itemId: string; value: unknown; deleted?: boolean }
}

/**
 * Whether `deleted` is the item, which other computers may have under another project's key: the
 * same memory of the same repository, whose folder has another name there.
 */
function isSameMemory(deleted: HostSyncDeletedMemory, { itemId, value }: Tracked['record']) {
  if (memoryItemId(deleted) === itemId) return true
  const memory = value as HostSyncMemoryEntry | null
  return (
    deleted.layer === 'project' &&
    memory?.layer === 'project' &&
    memory.id === deleted.id &&
    !!deleted.repoId &&
    memory.repoId === deleted.repoId &&
    sha256(contentKey(memory)) === deleted.content
  )
}

/** A missing damaged item can neither be deleted here nor replaced by a cloud copy.
 * If its ID is unknown, protect only missing items we had already synced. */
export function withUnreadLists(
  input: LocalSyncInput,
  exported: ExportedSyncItems,
  items: Readonly<Record<string, Tracked>>,
): Pick<ExportedSyncItems, 'unavailableItems' | 'unavailableScopes'> {
  const unread: SyncUnavailableItem[] = [...(exported.unavailableItems ?? [])]
  for (const [domain, prefix, ids] of [
    ['optional', 'routine:', input.damagedRoutines],
    ['hosts-network', 'host-alias:', input.damagedHostAliases],
  ] as const) {
    if (ids === undefined) continue
    const candidates =
      ids === null
        ? Object.values(items).flatMap(({ record, pendingApply, pendingUpload, gated }) =>
            // The second local read already sees incoming items waiting for their first write.
            !pendingApply &&
            !gated &&
            (!record.deleted || pendingUpload) &&
            record.domain === domain &&
            record.itemId.startsWith(prefix)
              ? [record.itemId]
              : [],
          )
        : ids.map((id) => prefix + id)
    for (const itemId of candidates) {
      if (!Object.hasOwn(exported[domain], itemId)) {
        unread.push({ domain, itemId, reason: 'read_failed' })
      }
    }
  }
  return { unavailableScopes: exported.unavailableScopes, unavailableItems: unread }
}

/** Whether an item that is not found here may still exist, so its deletion must not be sent. */
export function mayStillExist(
  record: Tracked['record'],
  exported: Pick<ExportedSyncItems, 'deletedMemories'>,
  items: Readonly<Record<string, Tracked>>,
): boolean {
  if (record.domain === 'tasks-board') return true
  if (record.domain !== 'memory') return false
  if (exported.deletedMemories?.some((deleted) => isSameMemory(deleted, record))) return false
  // A Bot's memories go with it.
  const [layer, botId] = record.itemId.split(':')
  return layer !== 'bot' || !items[`optional\0bot-persona:${botId}`]?.record.deleted
}

export function wasUninstalled(
  { domain, itemId }: Pick<Tracked['record'], 'domain' | 'itemId'>,
  { uninstalledPlugins }: Pick<ExportedSyncItems, 'uninstalledPlugins'>,
): boolean {
  return domain === 'plugins' && !!uninstalledPlugins?.includes(canonicalPluginId(itemId))
}

/**
 * Tells whether a plugin that is not here was lost rather than uninstalled, which the agent host
 * notes of each one. The first one is logged.
 */
export function lostPlugins(warn: (message: string) => void) {
  let isSaid = false
  return (
    itemId: string,
    { uninstalledPlugins }: Pick<ExportedSyncItems, 'uninstalledPlugins'>,
  ): boolean => {
    if (!uninstalledPlugins || uninstalledPlugins.includes(canonicalPluginId(itemId))) return false
    if (!isSaid) warn('Config sync kept a plugin that is gone here, but was not uninstalled')
    isSaid = true
    return true
  }
}

/**
 * The projects among deletions in the cloud. Only versions before this one send those, for a
 * project that is not open there any more, and with them deletions of all its memories.
 */
export function projectsLeft(
  remote: readonly SyncRemoteItemMeta[],
  logicalId: (meta: SyncRemoteItemMeta) => string | undefined,
): Set<string> {
  return new Set(
    remote.flatMap((meta) => {
      if (meta.domain !== 'tasks-board' || !meta.deleted) return []
      const itemId = logicalId(meta) ?? decodeSyncItemId(meta.itemId)
      return itemId ? [itemId] : []
    }),
  )
}

/** Whether a deletion in the cloud only says that another computer does not have the project. */
export function isProjectLeft(domain: string, itemId: string, left: ReadonlySet<string>): boolean {
  if (domain === 'tasks-board') return true
  if (domain !== 'memory' || !itemId.startsWith('project:')) return false
  return left.has(itemId.split(':', 2).join(':'))
}

function bareEtag(etag: string | null): string | null {
  return etag === null ? null : etag.replace(/^W\//, '').replace(/^"|"$/g, '')
}

/** Whether `known` already stands for what the cloud lists. */
export function isSameRevision(
  known: { etag: string | null; revision: number },
  meta: SyncRemoteItemMeta,
): boolean {
  if (known.revision !== meta.revision) return false
  return meta.deleted === true || bareEtag(known.etag) === bareEtag(meta.etag)
}
