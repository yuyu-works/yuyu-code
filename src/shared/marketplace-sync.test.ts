import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  filterPluginsForPage,
  isSyncBackendCommunityPlugin,
  pluginsCommunityScope,
  type SyncPluginCandidate,
} from './marketplace-sync'
import { brandResources } from './yuyu/brand-text'

function readSettingsLocale(locale: 'en' | 'zh-CN'): Record<string, unknown> {
  return JSON.parse(
    readFileSync(new URL(`./locales/${locale}/settings.json`, import.meta.url), 'utf8'),
  ) as Record<string, unknown>
}

const SYNC_S3: SyncPluginCandidate = {
  kind: 'agent-plugin',
  slug: 'sync-s3',
  name: 'S3 Sync',
  description: 'Encrypted cloud sync backend for S3-compatible object storage.',
}

const SYNC_WEBDAV: SyncPluginCandidate = {
  kind: 'agent-plugin',
  slug: 'sync-webdav',
  name: 'WebDAV Sync',
  description: 'Encrypted cloud sync backend over WebDAV.',
}

const OTHER_PLUGIN: SyncPluginCandidate = {
  kind: 'agent-plugin',
  slug: 'wechat-channel',
  name: 'WeChat Channel',
  description: 'Chat with your bots via WeChat.',
}

describe('Cloud sync marketplace copy and filtering', () => {
  it('lists WebDAV and S3 without mentioning nonexistent Git sync plugins', () => {
    for (const locale of ['en', 'zh-CN'] as const) {
      const raw = readSettingsLocale(locale)
      const branded = brandResources({
        [locale]: { settings: raw },
      } as Parameters<typeof brandResources>[0])[locale].settings as {
        sync: { free: { signedOutDesc: string; pluginBackendName: string } }
      }
      const rawFree = (
        raw as { sync: { free: { signedOutDesc: string; pluginBackendName: string } } }
      ).sync.free

      expect(rawFree.signedOutDesc).not.toMatch(/\bGit\b/i)
      expect(rawFree.signedOutDesc).toContain('WebDAV')
      expect(rawFree.signedOutDesc).toContain('S3')

      expect(rawFree.pluginBackendName).not.toMatch(/\bGit\b/i)
      expect(rawFree.pluginBackendName).toContain('WebDAV')
      expect(rawFree.pluginBackendName).toContain('S3')

      expect(branded.sync.free.signedOutDesc).not.toMatch(/\bGit\b/i)
      expect(branded.sync.free.pluginBackendName).not.toMatch(/\bGit\b/i)
      expect(branded.sync.free.pluginBackendName).toContain('WebDAV')
      expect(branded.sync.free.pluginBackendName).toContain('S3')
    }
  })

  it('scopes sync plugin queries and isolates S3 and WebDAV when catalog is on', () => {
    expect(pluginsCommunityScope('all')).toEqual({ kind: 'agent-plugin' })
    expect(pluginsCommunityScope('sync')).toEqual({ kind: 'agent-plugin', q: 'sync' })

    expect(isSyncBackendCommunityPlugin(SYNC_S3)).toBe(true)
    expect(isSyncBackendCommunityPlugin(SYNC_WEBDAV)).toBe(true)
    expect(isSyncBackendCommunityPlugin(OTHER_PLUGIN)).toBe(false)

    const result = filterPluginsForPage({
      filter: 'sync',
      catalogOff: false,
      nativePlugins: ['island', 'remote-desktop'],
      communityItems: [OTHER_PLUGIN, SYNC_S3, SYNC_WEBDAV],
    })
    expect(result.showCatalogGate).toBe(false)
    expect(result.nativePlugins).toEqual([])
    expect(result.communityItems.map((item) => item.slug)).toEqual(['sync-s3', 'sync-webdav'])
  })

  it('replaces the list with the catalog gate when catalog is off in sync filter', () => {
    const gated = filterPluginsForPage({
      filter: 'sync',
      catalogOff: true,
      nativePlugins: ['island', 'remote-desktop'],
      communityItems: [SYNC_S3, SYNC_WEBDAV],
    })
    expect(gated.showCatalogGate).toBe(true)
    expect(gated.nativePlugins).toEqual([])
    expect(gated.communityItems).toEqual([])

    const allPlugins = filterPluginsForPage({
      filter: 'all',
      catalogOff: true,
      nativePlugins: ['island', 'remote-desktop'],
      communityItems: [],
    })
    expect(allPlugins.showCatalogGate).toBe(false)
    expect(allPlugins.nativePlugins).toEqual(['island', 'remote-desktop'])
  })
})
