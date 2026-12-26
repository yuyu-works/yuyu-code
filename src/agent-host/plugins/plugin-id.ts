// The id of an installed plugin, which follows from where it came from.

import { createHash } from 'node:crypto'
import path from 'node:path'
import type { Platform } from '@shared/platform'
import type { PluginSource } from '@shared/plugins'
import { githubSource } from '@shared/github-source'
import { syncedGithubSource } from '@shared/plugin-sync-id'
import { pathKey } from '../paths'

function idFor(key: string): string {
  return `p${createHash('sha256').update(key).digest('hex').slice(0, 12)}`
}

export function pluginId(
  source: PluginSource,
  platform: Platform = process.platform as Platform,
  installed: Readonly<Record<string, { source: PluginSource }>> = {},
): string {
  if (source.kind === 'local') {
    // A new .zip of a plugin updates it, wherever that file is and whatever its name.
    if (source.zip !== undefined) return idFor(`zip:${source.zip}`)
    const resolved = (platform === 'win32' ? path.win32 : path.posix).resolve(source.path)
    return idFor(`local:${pathKey(resolved, platform)}`)
  }
  if (source.kind === 'kettu') return idFor(`kettu:${source.id}`)

  // Keep existing data and permissions under their original local id. Older ids
  // omitted the ref and folded the path, so never infer a match from the id alone.
  const url = syncedGithubSource(source.url)
  for (const [id, { source: other }] of Object.entries(installed)) {
    if (other.kind === 'github' && syncedGithubSource(other.url) === url) return id
  }
  const github = githubSource(url)
  if (github) {
    // Synced credentials and plugin contributions still use the original local id.
    const legacy = idFor(`github:${github.owner}/${github.repo}/${github.path}`.toLowerCase())
    if (!installed[legacy]) return legacy
  }
  return idFor(`github:${url}`)
}
