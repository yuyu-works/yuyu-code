import { canonicalPluginId } from '@shared/plugin-sync-id'
import type { ExportedSyncItems } from './provider'

type Tracked = Readonly<
  Record<string, { record: { domain: string; itemId: string; deleted?: boolean } }>
>

/** Keep using a lone legacy entry's wire key and ETag, without creating a duplicate. */
export function matchPluginIds(exported: ExportedSyncItems, items: Tracked): void {
  const { plugins } = exported
  if (!Object.keys(plugins).length) return
  for (const { record } of Object.values(items)) {
    if (record.domain !== 'plugins' || record.deleted) continue
    const id = record.itemId
    const canonical = canonicalPluginId(id)
    const current = items[`plugins\0${canonical}`]
    if (id === canonical || (current && !current.record.deleted)) continue
    const local = plugins[canonical]
    if (!local) continue
    plugins[id] = { ...local, id }
    delete plugins[canonical]
    if (exported.untouchedPlugins?.includes(canonical)) exported.untouchedPlugins.push(id)
  }
}

/** A second spelling may arrive before or after the list on disk was read. */
export function pluginAt(plugins: ExportedSyncItems['plugins'], id: string) {
  return plugins[id] ?? plugins[canonicalPluginId(id)]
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
