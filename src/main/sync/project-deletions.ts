import type { SyncRemoteItemMeta } from '@shared/config-sync'
import type { SyncGaps } from './availability'
import { deletedChecksum, isProjectLeft, projectsLeft } from './deletions'
import type { SyncApplyItemOutcome } from './manager'
import { computeSyncChecksum, type CollectionItemRecord } from './merge'
import type { ExportedSyncItems } from './provider'
import type { KnownPlace, SyncRanges } from './read-ranges'

export function projectDepartures(
  metas: readonly SyncRemoteItemMeta[],
  lookup: (meta: SyncRemoteItemMeta) => string | undefined,
) {
  const left = projectsLeft(metas, lookup)
  return (meta: SyncRemoteItemMeta, id: string, state: Places, ranges: SyncRanges) => {
    if (!meta.deleted || !isProjectLeft(meta.domain, id, left)) return false
    // A key change also retires the metadata and memories together. Let isMoveOnly
    // settle the old key when a second one is known to hold the same item.
    const item = state.items[`${meta.domain}\0${id}`]
    const home = ranges.homeOf(id, item?.record.value, state.places ?? {})
    return !home || !staysElsewhere(state, ranges, meta.domain, id, home.itemId)
  }
}

interface PlacedItem {
  record: CollectionItemRecord
  revision: number
  etag: string | null
  remoteItemId?: string
  pendingUpload?: boolean
  conflictHold?: boolean
  pendingMemoryDelete?: true
}

/** Recreate a key still used here without trying to match the version the cloud dropped. */
export function noteDroppedKey(
  entry: PlacedItem | undefined,
  revision: number,
  unresolved = false,
) {
  if (!entry || entry.record.deleted) return
  entry.etag = null
  entry.revision = revision
  if (entry.conflictHold || unresolved) return
  entry.pendingUpload = true
  delete entry.remoteItemId
}

interface Places<T extends PlacedItem = PlacedItem> {
  places?: Record<string, KnownPlace>
  items: Record<string, T>
}

interface Local {
  ranges: SyncRanges
  exported: ExportedSyncItems
  gaps: SyncGaps
}

/** Whether the last copy of this memory is in a place this computer cannot read now. */
function isElsewhere(state: Places, { ranges }: Local, entry: PlacedItem): boolean {
  if (entry.record.domain !== 'memory' || entry.record.deleted) return false
  const home = ranges.homeOf(entry.record.itemId, entry.record.value, state.places ?? {})
  return home === null || home.folder === null
}

/** A new version may have replaced a deletion while the project was still away. */
export function baseline(
  state: Places,
  local: Local,
  entry?: PlacedItem,
): string | null | undefined {
  if (entry?.pendingMemoryDelete) return entry.record.baseChecksum
  return entry && isElsewhere(state, local, entry) ? entry.record.checksum : undefined
}

export function defer(
  state: Places,
  local: Local,
  entry: PlacedItem | undefined,
  tombstone: CollectionItemRecord,
  meta: SyncRemoteItemMeta,
): boolean {
  if (!entry || !tombstone.itemId.startsWith('project:') || !isElsewhere(state, local, entry))
    return false
  tombstone.baseChecksum = deletedChecksum(entry, meta.revision)
  return true
}

export function needsRetry(item: SyncApplyItemOutcome): boolean {
  return (
    item.status === 'failed' ||
    (item.domain === 'memory' && item.itemId.startsWith('project:') && item.status === 'deferred')
  )
}

/** One key going away while the same memory stays under another is only a move. */
export function staysElsewhere(
  state: Places,
  ranges: SyncRanges,
  domain: string,
  itemId: string,
  homeId: string,
): boolean {
  return Object.values(state.items).some(
    ({ record, etag }) =>
      record.domain === domain &&
      record.itemId !== itemId &&
      !record.deleted &&
      etag !== null &&
      ranges.homeOf(record.itemId, record.value, state.places ?? {})?.itemId === homeId,
  )
}

/** Run after the pull so a new cloud copy can supersede the deletion before any local write. */
export function retry<T extends PlacedItem>(
  state: Places<T>,
  local: Local,
  incoming: {
    touched: Map<string, T | undefined>
    batch: { deletes: { domain: string; itemId: string }[] }
  },
): void {
  const { ranges, exported, gaps } = local
  for (const [key, entry] of Object.entries(state.items)) {
    if (!entry.pendingMemoryDelete || !entry.record.deleted || entry.record.domain !== 'memory')
      continue
    const { itemId } = entry.record
    const home = ranges.homeOf(itemId, null, state.places ?? {})
    if (!home?.folder || gaps.has('memory', home.itemId)) continue
    if (home.itemId !== itemId || staysElsewhere(state, ranges, 'memory', itemId, itemId)) {
      // The deletion of this computer's key, if any, is handled separately.
      delete entry.pendingMemoryDelete
      continue
    }
    const value = exported.memory[itemId]
    if (!value || computeSyncChecksum(value) !== entry.record.baseChecksum) continue
    incoming.touched.set(key, { ...entry })
    delete entry.pendingMemoryDelete
    incoming.batch.deletes.push({ domain: 'memory', itemId })
  }
}
