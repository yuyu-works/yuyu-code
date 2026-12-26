import { encodeSyncItemId } from '@shared/config-sync'
import { sanitizeUrlSecrets } from '@shared/left-out-values'
import { canonicalPluginId, syncedGithubSource } from '@shared/plugin-sync-id'
import { wasUninstalled } from './deletions'
import type { SyncRunResult } from './manager'
import { computeSyncChecksum, type CollectionItemRecord } from './merge'
import { clearPendingApply, type PendingApply } from './pending-apply'
import type { ExportedSyncItems } from './provider'

interface PluginEntry extends PendingApply {
  record: CollectionItemRecord
  etag: string | null
  remoteItemId?: string
  pendingUpload?: boolean
  conflictHold?: boolean
  gated?: boolean
  /** Local receipt for a successful refresh whose duplicate may still need retiring. */
  pluginDuplicate?: { id: string; etag: string }
}

type Tracked = Readonly<Record<string, PluginEntry>>

function priority(entry: PluginEntry, here: string): number {
  if (entry.record.deleted) return 0
  if (entry.pluginDuplicate) return 4
  if (entry.pendingApplyReason === 'not_visible') return 1
  return entry.record.itemId === here ? 3 : 2
}

/** The two reads around a remote uninstall must agree even after its entry became a tombstone. */
export function matchPluginIds(exported: ExportedSyncItems, items: Tracked): void {
  const { plugins, untouchedPlugins } = exported
  const local = new Map(Object.keys(plugins).map((id) => [canonicalPluginId(id), id]))
  if (!local.size) return
  const matches = new Map<string, PluginEntry>()
  for (const entry of Object.values(items)) {
    const { record } = entry
    if (record.domain !== 'plugins') continue
    const here = local.get(canonicalPluginId(record.itemId))
    if (!here) continue
    const current = matches.get(here)
    if (!current || priority(entry, here) > priority(current, here)) matches.set(here, entry)
  }
  for (const [here, { record }] of matches) {
    const id = record.itemId
    if (here === id) continue
    plugins[id] = { ...plugins[here]!, id }
    delete plugins[here]
    if (untouchedPlugins?.includes(here)) untouchedPlugins.push(id)
  }
}

/** Compare the same plugin under the requested key on both sides of the merge. */
export function pluginAt(plugins: ExportedSyncItems['plugins'], id: string) {
  if (Object.hasOwn(plugins, id)) return plugins[id]
  const canonical = canonicalPluginId(id)
  const local = Object.values(plugins).find((plugin) => canonicalPluginId(plugin.id) === canonical)
  return local && { ...local, id }
}

/** Compare a URL written by an older client in the same form as a local export. */
export function withSyncedSource(value: unknown): unknown {
  const item = value as { source?: { kind?: string; url?: unknown } } | null
  const source = item?.source
  if (source?.kind !== 'github' || typeof source.url !== 'string') return value
  const url = syncedGithubSource(source.url)
  return url === source.url ? value : { ...item, source: { ...source, url } }
}

/** A newly joined older client computes the key from the URL it installs. Keep them paired. */
export function forUpload(
  record: CollectionItemRecord,
): Pick<CollectionItemRecord, 'value' | 'checksum'> {
  if (record.domain !== 'plugins' || !record.itemId.startsWith('github:')) return record
  const item = record.value as { source?: { kind?: string; url?: unknown } } | null
  const source = item?.source
  if (source?.kind !== 'github' || typeof source.url !== 'string') return record
  const url = record.itemId.slice('github:'.length)
  if (
    url === source.url ||
    sanitizeUrlSecrets(url).url !== url ||
    syncedGithubSource(url) !== source.url
  ) {
    return record
  }
  const value = { ...item, source: { ...source, url } }
  return { value, checksum: computeSyncChecksum(value) }
}

/** Normalize the saved baseline too, without marking an unsent local edit as synced. */
export function normalizePluginRecord(record: CollectionItemRecord): void {
  if (record.domain !== 'plugins' || record.deleted) return
  const value = withSyncedSource(record.value)
  if (value === record.value) return
  const checksum = computeSyncChecksum(value)
  if (record.baseChecksum === record.checksum) record.baseChecksum = checksum
  record.value = value
  record.checksum = checksum
}

/** Retiring one of two cloud keys must not uninstall the one plugin they refer to. */
export function otherPluginEntry(id: string, items: Tracked): boolean {
  const canonical = canonicalPluginId(id)
  return Object.values(items).some(
    ({ record }) =>
      record.domain === 'plugins' &&
      !record.deleted &&
      record.itemId !== id &&
      canonicalPluginId(record.itemId) === canonical,
  )
}

/** An old uninstall does not cancel a later download that has yet to succeed. */
export function uninstalledAlias(entry: PluginEntry, local: ExportedSyncItems): boolean {
  return entry.pendingApplyReason === 'not_visible' && wasUninstalled(entry.record, local)
}

/**
 * Two old clients stored the very same install twice. Each recognized its own key and marked
 * the other as not visible. Keep the other's key: an older peer still uses it for uninstall.
 * Refresh it conditionally first so two upgrades cannot each delete the other's last copy.
 */
export function duplicates<T extends PluginEntry>(
  items: Record<string, T>,
  exported: ExportedSyncItems,
  { deviceId }: { deviceId: string },
  canWrite: (entry: T) => boolean,
): Map<T, T> {
  const duplicates = new Map<T, T>()
  const local = new Map(Object.keys(exported.plugins).map((id) => [canonicalPluginId(id), id]))
  if (!local.size) return duplicates
  for (const other of Object.values(items)) {
    const { domain, itemId, deleted } = other.record
    if (domain !== 'plugins' || deleted) continue
    const retry = other.pluginDuplicate
    if (retry ? other.pendingApply : other.pendingApplyReason !== 'not_visible') continue
    const canonical = canonicalPluginId(itemId)
    const here = retry?.id ?? local.get(canonical)
    if (!here || here === itemId) continue
    const own = items[`plugins\0${here}`]
    if (!own?.etag || own.record.deviceId !== deviceId || own.pendingApply || own.record.deleted)
      continue
    if (
      retry &&
      (retry.etag !== own.etag || canonicalPluginId(here) !== canonical || !local.has(canonical))
    )
      continue
    if (
      ![own, other].every(
        (entry) =>
          entry.etag &&
          !entry.pendingUpload &&
          !entry.gated &&
          !entry.conflictHold &&
          entry.remoteItemId === encodeSyncItemId(entry.record.itemId) &&
          entry.record.checksum === entry.record.baseChecksum &&
          entry.record.checksum ===
            computeSyncChecksum(pluginAt(exported.plugins, entry.record.itemId)),
      )
    )
      continue
    const keep: T = { ...other, record: { ...other.record, deviceId }, pendingUpload: true }
    clearPendingApply(keep)
    if (!canWrite(keep) || !canWrite({ ...own, pendingUpload: true })) continue
    if (retry) delete keep.pendingUpload
    keep.pluginDuplicate = { id: here, etag: own.etag }
    duplicates.set(keep, own)
  }
  return duplicates
}

/** A failed refresh or conditional delete leaves the old key and its baseline intact. */
export async function retire<T extends PluginEntry>(
  copies: Map<T, T>,
  items: Record<string, T>,
  remove: (copy: T) => Promise<SyncRunResult | null>,
): Promise<SyncRunResult | null> {
  for (const [keep, old] of copies) {
    if (keep.pendingUpload) continue
    items[`plugins\0${keep.record.itemId}`] = keep
    const copy = { ...old }
    const stopped = await remove(copy)
    if (stopped) return stopped
    if (copy.etag === null) {
      delete items[`plugins\0${old.record.itemId}`]
      delete keep.pluginDuplicate
    }
  }
  return null
}
