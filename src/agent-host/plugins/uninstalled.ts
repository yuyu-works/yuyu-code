// Which plugins were uninstalled on this computer. Sync takes that for the reason why one is gone,
// as a list that was lost looks the same.

import { canonicalPluginId, stablePluginSyncId } from '@shared/plugin-sync-id'
import type { PluginSource } from '@shared/plugins'
import type { PluginsFile } from './store'

/** How many are kept, the last ones: sync takes each up within a round. */
const KEPT = 200

export function noteUninstalled(file: PluginsFile, source: PluginSource): void {
  const id = stablePluginSyncId(source)
  if (id !== null) file.uninstalled = [...(file.uninstalled ?? []), id].slice(-KEPT)
}

/** Forgets those that are installed again. */
export function forgetReinstalled(file: PluginsFile): PluginsFile {
  if (!file.uninstalled) return file
  const here = new Set(Object.values(file.plugins).map(({ source }) => stablePluginSyncId(source)))
  file.uninstalled = file.uninstalled.map(canonicalPluginId).filter((id) => !here.has(id))
  return file
}
