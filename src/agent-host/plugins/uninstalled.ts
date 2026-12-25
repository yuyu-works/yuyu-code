// Which plugins were uninstalled on this computer. Sync takes that for the reason why one is gone, as
// a list that was lost looks the same.

import type { PluginSource } from '@shared/plugins'
import type { PluginsFile } from './store'

/** How many are kept, the last ones: sync takes each up within a round. */
const KEPT = 200

/** 计算与主进程 `provider.ts` 对齐的非开发插件稳定同步标识。 */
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

/** Forgets those that are installed again. */
export function forgetReinstalled(file: PluginsFile): PluginsFile {
  if (!file.uninstalled) return file
  const here = new Set(Object.values(file.plugins).map(({ source }) => stablePluginSyncId(source)))
  file.uninstalled = file.uninstalled.filter((id) => !here.has(id))
  return file
}
