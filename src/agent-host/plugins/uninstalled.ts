// Which plugins were uninstalled on this computer. Sync takes that for the reason why one is gone,
// as a list that was lost looks the same.

import type { PluginSource } from '@shared/plugins'
import { pluginId } from './plugin-id'
import type { PluginsFile } from './store'

/** How many are kept, the last ones: sync takes each up within a round. */
const KEPT = 200

/** The id a plugin has in sync, as `sanitizePluginItem` in the main process makes it. */
export function stablePluginSyncId(source: PluginSource): string | null {
  if (source.kind === 'local') return null
  if (source.kind === 'kettu') return `kettu:${source.id}`
  try {
    const parsed = new URL(source.url)
    parsed.username = ''
    parsed.password = ''
    return `github:${parsed.toString()}`
  } catch {
    return `github:${source.url}`
  }
}

export function noteUninstalled(file: PluginsFile, source: PluginSource): void {
  const id = stablePluginSyncId(source)
  if (id !== null) file.uninstalled = [...(file.uninstalled ?? []), id].slice(-KEPT)
}

/** The plugin that sync has the id for: a repository has one id here, but one per spelling there. */
function pluginOf(syncId: string): string {
  const rest = syncId.slice(syncId.indexOf(':') + 1)
  const isListing = syncId.startsWith('kettu:')
  return pluginId(isListing ? { kind: 'kettu', id: rest } : { kind: 'github', url: rest })
}

/** Forgets those that are installed again. */
export function forgetReinstalled(file: PluginsFile): PluginsFile {
  if (!file.uninstalled) return file
  const here = new Set(Object.values(file.plugins).map(({ source }) => pluginId(source)))
  file.uninstalled = file.uninstalled.filter((id) => !here.has(pluginOf(id)))
  return file
}
