import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CommunityDirectory, CommunityItem } from '@shared/market-community'
import type { NativePluginRecord } from '@shared/native-plugins'
import { applyLanguage } from '@renderer/lib/i18n'
import MarketplacePage from '@renderer/features/marketplace/marketplace-page'
import { useNativePluginsStore } from '@renderer/features/marketplace/native-plugin-hooks'
import { SyncFreeHeroCard } from '@renderer/features/settings/sync-section'
import { useConfigSyncStore } from '@renderer/stores/config-sync'
import { useMarketplaceStore } from '@renderer/stores/marketplace'
import { useSettingsStore } from '@renderer/stores/settings'
import { useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

const BASE_KETTU = window.kettu

afterEach(() => {
  cleanup()
  Object.defineProperty(window, 'kettu', { value: BASE_KETTU, configurable: true })
  vi.restoreAllMocks()
})

function nativePlugin(
  id: 'sh.kettu.island' | 'sh.kettu.remote-desktop',
  enTitle: string,
  zhTitle: string,
): NativePluginRecord {
  return {
    id,
    manifest: {
      id,
      name: enTitle,
      publisher: 'kettu',
      official: true,
      version: '1.0.0',
      description: `${enTitle} description`,
      locales: {
        en: { title: enTitle, description: `${enTitle} description` },
        'zh-CN': { title: zhTitle, description: `${zhTitle}说明` },
      },
      platforms: ['darwin'],
    } as unknown as NativePluginRecord['manifest'],
    compatible: true,
    platformLabel: 'macOS',
    installState: 'not-installed',
    installProgress: null,
    installError: null,
    installedVersion: null,
    previousVersion: null,
    installedPath: null,
    diskBytes: null,
    enabled: false,
    runState: { state: 'stopped' },
    runDetail: null,
    permissions: {
      required: [],
      granted: [],
      missing: [],
      allGranted: true,
    } as unknown as NativePluginRecord['permissions'],
    where: [],
    settings: [],
  }
}

const NATIVE_PLUGINS: NativePluginRecord[] = [
  nativePlugin('sh.kettu.island', 'Dynamic Island', '灵动岛'),
  nativePlugin('sh.kettu.remote-desktop', 'Remote Desktop', '远程桌面'),
]

const COMMUNITY_ITEMS: CommunityItem[] = [
  {
    id: 'listing-other',
    handle: 'yuyu',
    slug: 'wechat-channel',
    name: 'WeChat Channel',
    kind: 'agent-plugin',
    description: 'Chat with your bots via WeChat.',
    visibility: 'public',
    official: true,
    version: '1.0.0',
    installs: 999,
    updatedAt: '2026-12-20T00:00:00Z',
  },
  {
    id: 'listing-s3-uploader',
    handle: 'community',
    slug: 's3-image-uploader',
    name: 'S3 Image Uploader',
    kind: 'agent-plugin',
    description: 'Upload images and screenshots to S3.',
    tags: ['s3', 'images'],
    visibility: 'public',
    official: false,
    version: '1.0.0',
    installs: 120,
    updatedAt: '2026-12-20T00:00:00Z',
  },
  {
    id: 'listing-sync-s3',
    handle: 'yuyu',
    slug: 'sync-s3',
    name: 'S3 Sync',
    kind: 'agent-plugin',
    description: 'Encrypted cloud sync backend for S3-compatible object storage.',
    locales: {
      en: { title: 'S3 Sync', description: 'Encrypted cloud sync backend for S3 storage.' },
      'zh-CN': { title: 'S3 云同步', description: '基于 S3 对象存储的加密云同步后端。' },
    },
    visibility: 'public',
    official: true,
    version: '1.0.0',
    installs: 42,
    updatedAt: '2026-12-20T00:00:00Z',
  },
  {
    id: 'listing-sync-webdav',
    handle: 'yuyu',
    slug: 'sync-webdav',
    name: 'WebDAV Sync',
    kind: 'agent-plugin',
    description: 'Encrypted cloud sync backend over WebDAV.',
    locales: {
      en: { title: 'WebDAV Sync', description: 'Encrypted cloud sync backend over WebDAV.' },
      'zh-CN': { title: 'WebDAV 云同步', description: '基于 WebDAV 的加密云同步后端。' },
    },
    visibility: 'public',
    official: true,
    version: '1.0.0',
    installs: 30,
    updatedAt: '2026-12-20T00:00:00Z',
  },
]

function setupSyncAndMarketMocks(options: { marketplaceCatalog: boolean }) {
  seedStores()
  useSettingsStore.setState((s) => ({
    settings: {
      ...s.settings,
      cloud: { enabled: false, marketplaceCatalog: options.marketplaceCatalog },
    },
  }))
  useConfigSyncStore.setState({
    state: {
      enabled: false,
      status: 'disabled',
      plan: 'free',
      availableBackends: [],
      remoteBotBackups: [],
    } as never,
    busy: null,
  })
  useNativePluginsStore.setState({ plugins: NATIVE_PLUGINS, loaded: true, loading: false })
  useMarketplaceStore.setState({
    query: '',
    communityPages: {},
    communityGeneration: 0,
    catalog: { sections: [], fetchedAt: Date.now(), error: null },
    catalogLoading: false,
    skills: { repositories: [], fetchedAt: Date.now(), error: null },
    skillsLoading: false,
  })

  const communityCalls: unknown[] = []
  const updateSpy = vi.fn(async (patch: { cloud?: { marketplaceCatalog?: boolean } }) => {
    const prev = useSettingsStore.getState().settings
    const next = {
      ...prev,
      ...patch,
      cloud: {
        ...prev.cloud,
        ...(patch.cloud ?? {}),
      },
    }
    useSettingsStore.setState({ settings: next })
    return next
  })

  const agentsProxy = new Proxy(BASE_KETTU.agents as unknown as Record<PropertyKey, unknown>, {
    get(target, prop) {
      if (prop === 'request') {
        return async (method: string, params?: unknown) => {
          if (method === 'market.community') {
            communityCalls.push(params)
            const dir: CommunityDirectory = {
              signedIn: false,
              items: COMMUNITY_ITEMS,
              next: null,
              total: COMMUNITY_ITEMS.length,
              yours: [],
              error: null,
            }
            return dir
          }
          if (method === 'market.communityFeatured') return []
          if (method === 'market.communityInstalled') return { standings: {}, items: [] }
          return Reflect.get(target, prop)(method, params)
        }
      }
      return Reflect.get(target, prop)
    },
  })

  const settingsProxy = new Proxy(BASE_KETTU.settings as unknown as Record<PropertyKey, unknown>, {
    get(target, prop) {
      if (prop === 'update') return updateSpy
      return Reflect.get(target, prop)
    },
  })

  const patchedKettu = new Proxy(BASE_KETTU as unknown as Record<PropertyKey, unknown>, {
    get(target, prop) {
      if (prop === 'agents') return agentsProxy
      if (prop === 'settings') return settingsProxy
      return Reflect.get(target, prop)
    },
  })
  Object.defineProperty(window, 'kettu', { value: patchedKettu, configurable: true })

  return { communityCalls, updateSpy }
}

function renderMarketplaceFromView() {
  const main = useViewStore.getState().main
  expect(main.kind).toBe('marketplace')
  if (main.kind !== 'marketplace') throw new Error('expected marketplace view')
  return render(
    <MarketplacePage
      item={main.item ?? null}
      tab={main.tab ?? 'all'}
      subtab={main.subtab}
      hostId={main.hostId}
      from={main.from}
    />,
  )
}

describe.each(['en', 'zh-CN'] as const)('Sync plugins marketplace flow (%s)', (locale) => {
  it('lists only S3 and WebDAV sync plugins when Marketplace catalog is enabled', async () => {
    applyLanguage(locale)
    setupSyncAndMarketMocks({ marketplaceCatalog: true })

    const hero = render(<SyncFreeHeroCard />)
    const browseBtn = screen.getByRole('button', {
      name: locale === 'en' ? /Browse storage backend plugins/i : /浏览第三方同步后端插件/,
    })
    fireEvent.click(browseBtn)
    hero.unmount()

    const market = renderMarketplaceFromView()
    await settle()

    const text = market.container.textContent ?? ''
    expect(text).toContain(locale === 'en' ? 'S3 Sync' : 'S3 云同步')
    expect(text).toContain(locale === 'en' ? 'WebDAV Sync' : 'WebDAV 云同步')
    expect(text).not.toContain('S3 Image Uploader')
    expect(text).not.toContain('Dynamic Island')
    expect(text).not.toContain('灵动岛')
    expect(text).not.toContain('Remote Desktop')
    expect(text).not.toContain('远程桌面')
    expect(text).not.toContain('WeChat Channel')
    market.unmount()
  })

  it('shows a prompt and button without network calls when catalog is off, and loads sync plugins only after clicking', async () => {
    applyLanguage(locale)
    const { communityCalls, updateSpy } = setupSyncAndMarketMocks({ marketplaceCatalog: false })

    const hero = render(<SyncFreeHeroCard />)
    const browseBtn = screen.getByRole('button', {
      name: locale === 'en' ? /Browse storage backend plugins/i : /浏览第三方同步后端插件/,
    })
    fireEvent.click(browseBtn)
    hero.unmount()

    const market = renderMarketplaceFromView()
    await settle()

    // Must never enable the catalog or hit the network silently.
    expect(updateSpy).not.toHaveBeenCalled()
    expect(communityCalls).toHaveLength(0)

    const beforeText = market.container.textContent ?? ''
    expect(beforeText).not.toContain('Dynamic Island')
    expect(beforeText).not.toContain('灵动岛')
    expect(beforeText).not.toContain('Remote Desktop')
    expect(beforeText).not.toContain('远程桌面')

    const enableBtn = screen.getByRole('button', {
      name: locale === 'en' ? /Turn on Marketplace catalog/i : /开启市场目录/,
    })
    await act(async () => {
      fireEvent.click(enableBtn)
      await Promise.resolve()
    })
    await settle()

    expect(updateSpy).toHaveBeenCalledWith({ cloud: { marketplaceCatalog: true } })
    expect(communityCalls.length).toBeGreaterThan(0)

    const afterText = market.container.textContent ?? ''
    expect(afterText).toContain(locale === 'en' ? 'S3 Sync' : 'S3 云同步')
    expect(afterText).toContain(locale === 'en' ? 'WebDAV Sync' : 'WebDAV 云同步')
    expect(afterText).not.toContain('S3 Image Uploader')
    expect(afterText).not.toContain('Dynamic Island')
    expect(afterText).not.toContain('灵动岛')
    expect(afterText).not.toContain('WeChat Channel')
    market.unmount()
  })
})
