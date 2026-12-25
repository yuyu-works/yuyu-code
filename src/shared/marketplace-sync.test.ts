import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { CommunityItem } from './market-community'
import {
  filterPluginsForPage,
  isSyncBackendCommunityPlugin,
  pluginsCommunityScope,
} from './marketplace-sync'
import { brandResources } from './yuyu/brand-text'

type TestSyncPlugin = Pick<CommunityItem, 'kind' | 'slug' | 'name' | 'description' | 'tags'>

function readSettingsLocale(locale: 'en' | 'zh-CN'): Record<string, unknown> {
  return JSON.parse(
    readFileSync(new URL(`./locales/${locale}/settings.json`, import.meta.url), 'utf8'),
  ) as Record<string, unknown>
}

const SYNC_S3: TestSyncPlugin = {
  kind: 'agent-plugin',
  slug: 'sync-s3',
  name: 'S3 Sync',
  description: 'Encrypted cloud sync backend for S3-compatible object storage.',
}

const SYNC_WEBDAV: TestSyncPlugin = {
  kind: 'agent-plugin',
  slug: 'sync-webdav',
  name: 'WebDAV Sync',
  description: 'Encrypted cloud sync backend over WebDAV.',
}

const TAGGED_SYNC_BACKEND: TestSyncPlugin = {
  kind: 'agent-plugin',
  slug: 'r2-storage',
  name: 'R2 Storage',
  description: 'Encrypted storage adapter.',
  tags: ['sync-backend'],
}

const TAGGED_CLOUD_SYNC: TestSyncPlugin = {
  kind: 'agent-plugin',
  slug: 'nas-vault',
  name: 'NAS Vault',
  description: 'Personal backup target.',
  tags: ['cloud-sync'],
}

const S3_IMAGE_UPLOADER: TestSyncPlugin = {
  kind: 'agent-plugin',
  slug: 's3-image-uploader',
  name: 'S3 Image Uploader',
  description: 'Upload images and screenshots to S3.',
  tags: ['s3', 'images'],
}

const WEBDAV_NOTES: TestSyncPlugin = {
  kind: 'agent-plugin',
  slug: 'webdav-notes',
  name: 'WebDAV Notes',
  description: 'Read and edit notes stored on WebDAV.',
  tags: ['webdav', 'sync'],
}

const OTHER_PLUGIN: TestSyncPlugin = {
  kind: 'agent-plugin',
  slug: 'wechat-channel',
  name: 'WeChat Channel',
  description: 'Chat with your bots via WeChat.',
}

describe('Cloud sync marketplace copy and filtering', () => {
  it('lists WebDAV and S3 without mentioning nonexistent Git sync plugins', () => {
    for (const locale of ['en', 'zh-CN'] as const) {
      const raw = readSettingsLocale(locale)
      type SyncFreeCopy = {
        signedOutDesc: string
        pluginBackendName: string
        pluginBackendDesc: string
      }
      const branded = brandResources({
        [locale]: { settings: raw },
      } as Parameters<typeof brandResources>[0])[locale].settings as {
        sync: { free: SyncFreeCopy }
      }
      const rawFree = (raw as { sync: { free: SyncFreeCopy } }).sync.free

      expect(rawFree.signedOutDesc).not.toMatch(/\bGit\b/i)
      expect(rawFree.signedOutDesc).toContain('WebDAV')
      expect(rawFree.signedOutDesc).toContain('S3')

      expect(rawFree.pluginBackendName).not.toMatch(/\bGit\b/i)
      expect(rawFree.pluginBackendName).toContain('WebDAV')
      expect(rawFree.pluginBackendName).toContain('S3')

      expect(rawFree.pluginBackendDesc).not.toMatch(/\bGit\b/i)
      expect(rawFree.pluginBackendDesc).toContain('WebDAV')
      expect(rawFree.pluginBackendDesc).toContain(locale === 'en' ? 'S3' : '对象存储')

      expect(branded.sync.free.signedOutDesc).not.toMatch(/\bGit\b/i)
      expect(branded.sync.free.pluginBackendName).not.toMatch(/\bGit\b/i)
      expect(branded.sync.free.pluginBackendName).toContain('WebDAV')
      expect(branded.sync.free.pluginBackendName).toContain('S3')
      expect(branded.sync.free.pluginBackendDesc).not.toMatch(/\bGit\b/i)
      expect(branded.sync.free.pluginBackendDesc).toContain('WebDAV')
    }
  })

  it('scopes sync plugin queries and matches only sync- slugs or explicit sync backend tags', () => {
    expect(pluginsCommunityScope('all')).toEqual({ kind: 'agent-plugin' })
    expect(pluginsCommunityScope('sync')).toEqual({ kind: 'agent-plugin', q: 'sync' })

    expect(isSyncBackendCommunityPlugin(SYNC_S3)).toBe(true)
    expect(isSyncBackendCommunityPlugin(SYNC_WEBDAV)).toBe(true)
    expect(isSyncBackendCommunityPlugin(TAGGED_SYNC_BACKEND)).toBe(true)
    expect(isSyncBackendCommunityPlugin(TAGGED_CLOUD_SYNC)).toBe(true)
    expect(isSyncBackendCommunityPlugin(OTHER_PLUGIN)).toBe(false)

    const result = filterPluginsForPage({
      filter: 'sync',
      catalogOff: false,
      nativePlugins: ['island', 'remote-desktop'],
      communityItems: [OTHER_PLUGIN, SYNC_S3, SYNC_WEBDAV, TAGGED_SYNC_BACKEND, TAGGED_CLOUD_SYNC],
    })
    expect(result.showCatalogGate).toBe(false)
    expect(result.nativePlugins).toEqual([])
    expect(result.communityItems.map((item) => item.slug)).toEqual([
      'sync-s3',
      'sync-webdav',
      'r2-storage',
      'nas-vault',
    ])
  })

  it('excludes non-sync plugins even when their description and tags mention S3 or WebDAV', () => {
    expect(isSyncBackendCommunityPlugin(S3_IMAGE_UPLOADER)).toBe(false)
    expect(isSyncBackendCommunityPlugin(WEBDAV_NOTES)).toBe(false)

    const result = filterPluginsForPage({
      filter: 'sync',
      catalogOff: false,
      nativePlugins: ['island'],
      communityItems: [S3_IMAGE_UPLOADER, WEBDAV_NOTES, SYNC_S3],
    })
    expect(result.communityItems.map((item) => item.slug)).toEqual(['sync-s3'])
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
