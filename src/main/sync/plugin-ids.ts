import { canonicalPluginId, syncedGithubSource } from '@shared/plugin-sync-id'
import type { ExportedSyncItems } from './provider'

type Tracked = Readonly<
  Record<string, { record: { domain: string; itemId: string; deleted?: boolean } }>
>

/** The two reads around a remote uninstall must agree even after its entry became a tombstone. */
export function matchPluginIds(exported: ExportedSyncItems, items: Tracked): void {
  const { plugins, untouchedPlugins } = exported
  const local = new Map(Object.keys(plugins).map((id) => [canonicalPluginId(id), id]))
  if (!local.size) return
  const matches = new Map<string, Tracked[string]['record']>()
  for (const { record } of Object.values(items)) {
    if (record.domain !== 'plugins') continue
    const here = local.get(canonicalPluginId(record.itemId))
    if (!here) continue
    const current = matches.get(here)
    if (
      !current ||
      (current.deleted && !record.deleted) ||
      (current.deleted === record.deleted && record.itemId === here)
    ) {
      matches.set(here, record)
    }
  }
  for (const [here, { itemId: id }] of matches) {
    if (here === id) continue
    plugins[id] = { ...plugins[here]!, id }
    delete plugins[here]
    if (untouchedPlugins?.includes(here)) untouchedPlugins.push(id)
  }
}

/** Compare the same plugin under the requested key on both sides of the merge. */
export function pluginAt(plugins: ExportedSyncItems['plugins'], id: string) {
  if (Object.hasOwn(plugins, id)) return plugins[id]
  const local = plugins[canonicalPluginId(id)]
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
