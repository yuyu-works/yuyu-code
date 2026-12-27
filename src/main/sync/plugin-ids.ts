// Match plugin installations and their credentials during desktop and daemon sync.

import { sanitizeUrlSecrets } from '@shared/left-out-values'
import { canonicalPluginId, stablePluginSyncId, syncedGithubSource } from '@shared/plugin-sync-id'
import type { PluginSource } from '@shared/plugins'
import { wasUninstalled } from './deletions'
import type { LocalSyncAdapter } from './manager'
import {
  computeSyncChecksum,
  createActiveRecord,
  withoutLaterFields,
  type CollectionItemRecord,
} from './merge'
import { clearPendingApply, type PendingApply } from './pending-apply'
import type { ExportedSyncItems, LocalSyncInput, PortableSecretItem } from './provider'

interface PluginEntry extends PendingApply {
  record: CollectionItemRecord
  revision: number
  pendingUpload?: boolean
  pluginValuesChecksum?: string
  pluginSourceChecksum?: string
  reread?: true
}

type Tracked = Readonly<Record<string, PluginEntry>>

interface LocalPlugins {
  plugins: LocalSyncInput['plugins']
  exported: ExportedSyncItems
}

/** The local id is already matched. Legacy GitHub ids omit the ref and fold the path. */
export function matchesSecretSource(source: PluginSource, sourceId?: string): boolean {
  if (sourceId === undefined) return source.kind === 'kettu' || source.kind === 'local'
  return stablePluginSyncId(source) === sourceId
}

/** Keep both comparisons across redaction without persisting individual fields. */
export function noteSecretValues(entry: PluginEntry): void {
  const item = entry.record.value as { kind?: string; sourceId?: string } | null
  if (item === null && !entry.record.deleted) return
  if (!entry.pendingApply && item?.kind === 'plugin_secret' && item.sourceId) {
    entry.pluginValuesChecksum = computeSyncChecksum(withoutLaterFields(item))
    entry.pluginSourceChecksum = computeSyncChecksum([entry.record.checksum, item.sourceId])
  } else {
    delete entry.pluginValuesChecksum
    delete entry.pluginSourceChecksum
  }
}

/** A change of installation alone neither assigns another device's value nor removes its tag. */
export function keepSecretSource(
  entry: PluginEntry | undefined,
  local: LocalPlugins,
  isOwn: boolean,
  state: { cursor: number },
): boolean {
  if (!entry) return false
  const { record } = entry
  const item = local.exported.secrets[record.itemId]
  if (item?.kind !== 'plugin_secret' || entry.pendingApply || record.deleted) return false
  if (computeSyncChecksum(item) === record.checksum) return false
  // Undo can hide the installation even on the first read after upgrading an older state file.
  if (!item.sourceId && !local.plugins?.some(({ id }) => id === item.pluginId)) return true
  const unbound = withoutLaterFields(item)
  const checksum = computeSyncChecksum(unbound)
  // Only the original writer can fill in a legacy record when its installation becomes visible.
  if (checksum === record.checksum) {
    if (isOwn) return false
    // Merge a later tag from that writer against the actual legacy value, even after a restart.
    record.value ??= unbound
    return true
  }
  noteSecretValues(entry)
  if (checksum === entry.pluginValuesChecksum) return true
  if (!item.sourceId) return false

  const previous = record.value as PortableSecretItem | null
  if (previous === null) {
    // A confirmed source can still edit its own group offline, including a pending upload.
    if (computeSyncChecksum([record.checksum, item.sourceId]) === entry.pluginSourceChecksum)
      return false
    // A redacted group checksum cannot say which fields changed. Recover the baseline in memory.
    if (!entry.pendingUpload && entry.revision > 0) rereadSecret(state, entry)
    return true
  }
  if (previous.kind !== 'plugin_secret' || previous.pluginId !== item.pluginId || !previous.values)
    return true
  if (previous.sourceId === item.sourceId || (!previous.sourceId && isOwn)) return false
  // A record has one source. Sending just the edited fields would delete the others on older peers.
  return Object.entries(item.values).some(([key, value]) => previous.values[key] === value)
}

function rereadSecret(state: { cursor: number }, entry: PluginEntry): void {
  entry.reread = true
  state.cursor = Math.min(state.cursor, entry.revision - 1)
}

/** A held group can differ from its last synced record even without a pending upload. */
export function hasDeferredSecretEdit(entry: PluginEntry, local: unknown): boolean {
  const { record } = entry
  if (
    record.domain !== 'secrets' ||
    !record.itemId.startsWith('plugin-secret:') ||
    record.deleted ||
    entry.pendingApply ||
    entry.pendingUpload ||
    local === undefined ||
    computeSyncChecksum(local) === record.checksum
  ) {
    return false
  }
  // Installing, hiding or restoring a plugin can change just its source tag.
  const baseline =
    record.value === null
      ? (entry.pluginValuesChecksum ?? record.checksum)
      : computeSyncChecksum(withoutLaterFields(record.value))
  return computeSyncChecksum(withoutLaterFields(local)) !== baseline
}

/** A reread of the exact baseline must neither overwrite a held edit nor conflict with it. */
export function keepSecretOnReread(
  entry: PluginEntry,
  remote: CollectionItemRecord,
  local: unknown,
): boolean {
  if (local === undefined || entry.record.checksum !== remote.checksum) return false
  if (isSecretRetry(entry)) entry.record.value ??= remote.value
  if (!hasDeferredSecretEdit(entry, local)) return false
  delete entry.reread
  return true
}

export function isSecretRetry({ reread, record }: PluginEntry): boolean {
  return (
    reread === true && record.domain === 'secrets' && record.itemId.startsWith('plugin-secret:')
  )
}

/** After uninstall cleanup, read the cloud copy again and let the adapter check the new install. */
export function retrySecret(
  state: { cursor: number },
  entry: PluginEntry,
  local: LocalPlugins,
  adapter: LocalSyncAdapter,
): void {
  const { record, revision } = entry
  if (!record.itemId.startsWith('plugin-secret:') || entry.pendingUpload || revision <= 0) return
  const pluginId = record.itemId.slice('plugin-secret:'.length)
  if (adapter.pluginClearState?.(pluginId)) return
  if (!local.plugins?.some(({ id, source }) => id === pluginId && source?.kind === 'github')) return
  rereadSecret(state, entry)
}

function priority(entry: PluginEntry): number {
  if (entry.record.deleted) return 0
  return entry.pendingApplyReason === 'not_visible' ? 1 : 2
}

/** Keep every key for older clients. Use the latest visible cloud revision for edits. */
function preferredKeys(items: Tracked): Map<string, PluginEntry> {
  const matches = new Map<string, PluginEntry>()
  for (const entry of Object.values(items)) {
    if (entry.record.domain !== 'plugins') continue
    const key = canonicalPluginId(entry.record.itemId)
    const current = matches.get(key)
    if (
      !current ||
      priority(entry) > priority(current) ||
      (priority(entry) === priority(current) && entry.revision > current.revision)
    ) {
      matches.set(key, entry)
    }
  }
  return matches
}

/** Apply one version per source, even when the download fails and needs a retry. */
export function latestUpdates<T extends { domain: string; itemId: string }>(
  updates: T[],
  items: Tracked,
): T[] {
  if (!updates.some(({ domain }) => domain === 'plugins')) return updates
  const matches = preferredKeys(items)
  return updates.filter(({ domain, itemId }) => {
    if (domain !== 'plugins') return true
    const latest = matches.get(canonicalPluginId(itemId))
    if (!latest || latest.record.itemId === itemId) return true
    // Until the selected download lands, this key is missing locally, not uninstalled.
    const entry = items[`plugins\0${itemId}`]!
    entry.pendingApply = 'deferred'
    entry.pendingApplyReason = 'not_visible'
    return false
  })
}

/** The two reads around a remote uninstall must agree even after its entry became a tombstone. */
export function matchPluginIds(exported: ExportedSyncItems, items: Tracked): void {
  const { plugins, untouchedPlugins } = exported
  const ids = Object.keys(plugins)
  if (!ids.length) return
  const matches = preferredKeys(items)
  for (const here of ids) {
    const id = matches.get(canonicalPluginId(here))?.record.itemId
    if (!id || here === id) continue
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
  if (record.domain !== 'plugins') return record
  const value = withOriginalSource(record.itemId, record.value)
  return value === record.value ? record : { value, checksum: computeSyncChecksum(value) }
}

// Compare older approvals and send updates using the exact URL paired with this key.
export function withOriginalSource(id: string, value: unknown): unknown {
  if (!id.startsWith('github:')) return value
  const item = value as { source?: { kind?: string; url?: unknown } } | null
  const source = item?.source
  if (source?.kind !== 'github' || typeof source.url !== 'string') return value
  const url = id.slice('github:'.length)
  if (
    url === source.url ||
    sanitizeUrlSecrets(url).url !== url ||
    syncedGithubSource(url) !== source.url
  ) {
    return value
  }
  return { ...item, source: { ...source, url } }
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

/** A deletion of just one old key leaves the installation under its other key. */
export function keepOtherPluginEntry(id: string, items: Tracked): boolean {
  const canonical = canonicalPluginId(id)
  const other = Object.values(items).find(
    ({ record }) =>
      record.domain === 'plugins' &&
      !record.deleted &&
      record.itemId !== id &&
      canonicalPluginId(record.itemId) === canonical,
  )
  if (!other) return false
  const here = items[`plugins\0${id}`]
  if (here?.pendingUpload && !here.record.deleted) {
    // This edit has no shared baseline with the other key. Its deletion must meet the edit too.
    const { itemId } = other.record
    const value = { ...(here.record.value as object), id: itemId }
    other.record = createActiveRecord({ ...here.record, itemId, value, baseChecksum: null })
    if (other.pendingApplyReason === 'not_visible') clearPendingApply(other)
    other.pendingUpload = true
  }
  return true
}

/** A local export has only one key, even when an older host omits the uninstall list. */
export function installedAlias(entry: PluginEntry, local: ExportedSyncItems): boolean {
  const plugin = pluginAt(local.plugins, entry.record.itemId)
  if (!plugin) return false
  if (
    entry.pendingApplyReason === 'not_visible' &&
    entry.record.checksum === computeSyncChecksum(plugin)
  ) {
    clearPendingApply(entry)
  }
  return true
}

/** An old uninstall does not cancel a later download that has yet to succeed. */
export function uninstalledAlias(entry: PluginEntry, local: ExportedSyncItems): boolean {
  return entry.pendingApplyReason === 'not_visible' && wasUninstalled(entry.record, local)
}
