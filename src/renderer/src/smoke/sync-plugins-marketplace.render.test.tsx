import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentsApi, HostMethod, HostRequestParams, HostResult } from '@shared/agent-host'
import {
  DEFAULT_SYNC_OPTIONAL_DOMAINS,
  OFFICIAL_SYNC_BACKEND_ID,
  type ConfigSyncCoreDomain,
  type ConfigSyncState,
} from '@shared/config-sync'
import type { CommunityDirectory, CommunityItem } from '@shared/market-community'
import {
  DYNAMIC_ISLAND_PLUGIN_ID,
  type NativePluginId,
  type NativePluginRecord,
} from '@shared/native-plugins'
import type { SettingsFile, SettingsPatch } from '@shared/settings'
import { applyLanguage } from '@renderer/lib/i18n'
import { CatalogOffCard } from '@renderer/features/marketplace/catalog-off-card'
import MarketplacePage from '@renderer/features/marketplace/marketplace-page'
import { useNativePluginsStore } from '@renderer/features/marketplace/native-plugin-hooks'
import { SyncFreeHeroCard } from '@renderer/features/settings/sync-section'
import { useConfigSyncStore } from '@renderer/stores/config-sync'
import { HostScopeContext, LOCAL_SCOPE, scopeOfHost } from '@renderer/stores/host-scope'
import { useHostsStore, type OtherHost } from '@renderer/stores/hosts'
import { useMarketplaceStore } from '@renderer/stores/marketplace'
import { useSettingsStore } from '@renderer/stores/settings'
import { openMarketplace, useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

const BASE_KETTU = window.kettu

afterEach(() => {
  cleanup()
  Object.defineProperty(window, 'kettu', { value: BASE_KETTU, configurable: true })
  useHostsStore.setState({ status: null, kept: [] })
  useViewStore.setState({ hostFilter: null, lastMarketplaceView: null })
  useMarketplaceStore.setState({ query: '', pluginFilter: 'all', communityPages: {} })
  vi.restoreAllMocks()
})

const REMOTE_HOST: OtherHost = {
  id: 'remote-mac',
  name: 'Remote Mac',
  platform: 'darwin',
  connection: { state: 'online', peer: true },
  lastOnlineAt: Date.now(),
}

const IDLE_CORE_DOMAINS: Record<ConfigSyncCoreDomain, boolean> = {
  settings: true,
  themes: true,
  skills: true,
  mcp: true,
  workflows: true,
  'commands-roles': true,
  plugins: true,
  memory: true,
  secrets: true,
  'hosts-network': true,
  'tasks-board': true,
  'client-prefs': true,
}

const FREE_SYNC_STATE: ConfigSyncState = {
  enabled: false,
  status: 'disabled',
  plan: 'free',
  cloudOff: true,
  keyInitialized: false,
  keyFingerprint: null,
  lastKeyVerifiedAt: null,
  lastSyncAt: null,
  vaultGeneration: 0,
  objectCount: 0,
  syncedDomainCount: 0,
  usedBytes: 0,
  quotaBytes: null,
  coreDomains: IDLE_CORE_DOMAINS,
  optionalDomains: { ...DEFAULT_SYNC_OPTIONAL_DOMAINS },
  remoteBotBackups: [],
  backendId: OFFICIAL_SYNC_BACKEND_ID,
  availableBackends: [],
  relayPushEnabled: false,
  autoTrustPairedKeyHandoff: true,
  requireExecutableGate: false,
  pendingApprovals: [],
  conflicts: [],
  snapshots: [],
  maxSnapshots: 0,
  handoff: null,
  onlinePeers: [],
  managePlanUrl: '',
  error: null,
}

function nativePlugin(id: NativePluginId, enTitle: string, zhTitle: string): NativePluginRecord {
  return {
    id,
    manifest: {
      id,
      name: enTitle,
      version: '1.0.0',
      publisher: 'yuyu',
      official: true,
      runtimeTier: 3,
      category: 'desktop',
      platforms: ['darwin'],
      binaryName: id,
      sizeBytes: 1024,
      sha256: '0'.repeat(64),
      urls: {},
      minProtocolVersion: 1,
      maxProtocolVersion: 1,
      locales: {
        en: { title: enTitle, description: `${enTitle} description` },
        'zh-CN': { title: zhTitle, description: `${zhTitle}说明` },
      },
    },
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
    runState: { state: 'off' },
    runDetail: null,
    permissions: {
      transport: 'stdio-json',
      tccPermissions: [],
      notarized: true,
      sha256Verified: true,
      signingIdentity: null,
      summary: 'Local stdio IPC only',
    },
    where: [],
    settings: [],
  }
}

const NATIVE_PLUGINS: NativePluginRecord[] = [
  nativePlugin(DYNAMIC_ISLAND_PLUGIN_ID, 'Dynamic Island', '灵动岛'),
  nativePlugin('com.example.remote-desktop', 'Remote Desktop', '远程桌面'),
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

function setupSyncAndMarketMocks(options: {
  marketplaceCatalog: boolean
  communityHandler?: (params: HostRequestParams<'market.community'>) => Promise<CommunityDirectory>
}) {
  seedStores()
  useHostsStore.setState({ status: null, kept: [] })
  useViewStore.setState({ hostFilter: null, lastMarketplaceView: null })
  useSettingsStore.setState((s) => ({
    settings: {
      ...s.settings,
      cloud: { enabled: false, marketplaceCatalog: options.marketplaceCatalog },
    },
  }))
  useConfigSyncStore.setState({
    state: FREE_SYNC_STATE,
    busy: null,
  })
  useNativePluginsStore.setState({ plugins: NATIVE_PLUGINS, loading: false, error: null })
  useMarketplaceStore.setState({
    query: '',
    pluginFilter: 'all',
    communityPages: {},
    communityGeneration: 0,
    catalog: { sections: [], fetchedAt: Date.now(), error: null },
    catalogLoading: false,
    skills: { catalog: [], own: [], repositories: [], error: null },
    skillsLoading: false,
  })

  const communityCalls: HostRequestParams<'market.community'>[] = []
  const updateSpy = vi.fn(async (patch: SettingsPatch): Promise<SettingsFile> => {
    const prev = useSettingsStore.getState().settings
    const next: SettingsFile = {
      ...prev,
      cloud: {
        enabled: patch.cloud?.enabled ?? prev.cloud.enabled,
        marketplaceCatalog: patch.cloud?.marketplaceCatalog ?? prev.cloud.marketplaceCatalog,
      },
    }
    useSettingsStore.setState({ settings: next })
    return next
  })

  const handlers: {
    [K in HostMethod]?: (params: HostRequestParams<K>) => Promise<HostResult<K>>
  } = {
    'market.community': async (params) => {
      communityCalls.push(params)
      if (options.communityHandler) {
        return options.communityHandler(params)
      }
      return {
        signedIn: false,
        items: COMMUNITY_ITEMS,
        next: null,
        total: COMMUNITY_ITEMS.length,
        yours: [],
        error: null,
      }
    },
    'market.communityFeatured': async () => [],
    'market.communityInstalled': async () => ({ plugins: [], standings: {} }),
  }

  const baseRequest = BASE_KETTU.agents.request
  const requestAgents: AgentsApi['request'] = <M extends HostMethod>(
    method: M,
    params: HostRequestParams<M>,
  ): Promise<HostResult<M>> => {
    const handler = handlers[method]
    return handler ? handler(params) : baseRequest(method, params)
  }

  const agentsProxy = new Proxy(BASE_KETTU.agents, {
    get(target, prop, receiver) {
      if (prop === 'request') return requestAgents
      return Reflect.get(target, prop, receiver)
    },
  })

  const settingsProxy = new Proxy(BASE_KETTU.settings, {
    get(target, prop, receiver) {
      if (prop === 'update') return updateSpy
      return Reflect.get(target, prop, receiver)
    },
  })

  const patchedKettu = new Proxy(BASE_KETTU, {
    get(target, prop, receiver) {
      if (prop === 'agents') return agentsProxy
      if (prop === 'settings') return settingsProxy
      return Reflect.get(target, prop, receiver)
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

describe('Sync plugins filter lifecycle and pagination', () => {
  it('opens this computer with sync filter when sidebar picks a remote host, preserves filter on detail return, and clears it on other entries or home click', async () => {
    applyLanguage('en')
    setupSyncAndMarketMocks({ marketplaceCatalog: true })
    useHostsStore.setState({ status: null, kept: [REMOTE_HOST] })
    useViewStore.setState({ hostFilter: REMOTE_HOST.id })
    const remoteScope = scopeOfHost(REMOTE_HOST.id)
    remoteScope.useMarketplaceStore.setState({ pluginFilter: 'all', communityPages: {} })

    // 1. From Cloud sync while sidebar selects a remote computer: opens this computer with sync filter.
    const hero = render(<SyncFreeHeroCard />)
    fireEvent.click(screen.getByRole('button', { name: /Browse storage backend plugins/i }))
    hero.unmount()

    expect(useViewStore.getState().main).toEqual({
      kind: 'marketplace',
      tab: 'plugins',
      hostId: null,
    })
    expect(LOCAL_SCOPE.useMarketplaceStore.getState().pluginFilter).toBe('sync')
    expect(remoteScope.useMarketplaceStore.getState().pluginFilter).toBe('all')

    const synced = renderMarketplaceFromView()
    await settle()
    expect(synced.container.textContent).toContain('S3 Sync')
    expect(synced.container.textContent).toContain('WebDAV Sync')
    expect(synced.container.textContent).not.toContain('WeChat Channel')
    expect(synced.container.textContent).not.toContain('Dynamic Island')
    synced.unmount()

    // 2. Open an item detail page from the filtered list, then return with restoreScroll: filter stays.
    act(() => openMarketplace({ item: 'community:listing-sync-s3', tab: 'plugins' }))
    expect(LOCAL_SCOPE.useMarketplaceStore.getState().pluginFilter).toBe('sync')
    act(() => openMarketplace({ tab: 'plugins', restoreScroll: true }))
    expect(useViewStore.getState().main).toEqual({
      kind: 'marketplace',
      tab: 'plugins',
      hostId: null,
    })
    expect(LOCAL_SCOPE.useMarketplaceStore.getState().pluginFilter).toBe('sync')

    // 3. Leave Marketplace and return via sidebar no-arg openMarketplace(): keeps last position and filter.
    act(() => useViewStore.setState({ main: { kind: 'launch' } }))
    act(() => openMarketplace())
    expect(useViewStore.getState().main).toEqual({
      kind: 'marketplace',
      tab: 'plugins',
      hostId: null,
    })
    expect(LOCAL_SCOPE.useMarketplaceStore.getState().pluginFilter).toBe('sync')

    // 4. Already in Marketplace, clicking Marketplace again returns to home and clears the sync filter.
    act(() => openMarketplace())
    expect(useViewStore.getState().main).toEqual({ kind: 'marketplace' })
    expect(LOCAL_SCOPE.useMarketplaceStore.getState().pluginFilter).toBe('all')

    // 5. Re-enter from Cloud sync, then open Plugins from another entry (e.g. Bot settings): filter resets.
    const heroAgain = render(<SyncFreeHeroCard />)
    fireEvent.click(screen.getByRole('button', { name: /Browse storage backend plugins/i }))
    heroAgain.unmount()
    expect(LOCAL_SCOPE.useMarketplaceStore.getState().pluginFilter).toBe('sync')

    act(() => openMarketplace({ tab: 'plugins', hostId: null }))
    expect(LOCAL_SCOPE.useMarketplaceStore.getState().pluginFilter).toBe('all')

    const allPlugins = renderMarketplaceFromView()
    await settle()
    expect(allPlugins.container.textContent).toContain('WeChat Channel')
    expect(allPlugins.container.textContent).toContain('Dynamic Island')
    expect(allPlugins.container.textContent).toContain('S3 Sync')
    allPlugins.unmount()
  })

  it('keeps loading skeletons and loads page 2 when page 1 has only non-sync plugins', async () => {
    applyLanguage('en')
    const page2: { resolve: ((dir: CommunityDirectory) => void) | null } = { resolve: null }

    setupSyncAndMarketMocks({
      marketplaceCatalog: true,
      communityHandler: async (params) => {
        if (!params.cursor) {
          return {
            signedIn: false,
            items: [COMMUNITY_ITEMS[0]!, COMMUNITY_ITEMS[1]!],
            next: 'page-2',
            total: 4,
            yours: [],
            error: null,
          }
        }
        return new Promise<CommunityDirectory>((resolve) => {
          page2.resolve = resolve
        })
      },
    })

    act(() => openMarketplace({ tab: 'plugins', hostId: null, pluginFilter: 'sync' }))
    const market = renderMarketplaceFromView()
    try {
      await settle()

      // While page 2 is still in flight, filtered page 1 is empty and must show loading skeletons, not empty state.
      expect(page2.resolve).not.toBeNull()
      expect(market.container.querySelectorAll('.mkt-card.mkt-bones').length).toBeGreaterThan(0)
      expect(market.container.textContent).not.toContain('No plugins to show')

      const resolvePage2 = page2.resolve
      if (!resolvePage2) throw new Error('expected page 2 request in flight')
      page2.resolve = null
      await act(async () => {
        resolvePage2({
          signedIn: false,
          items: [COMMUNITY_ITEMS[2]!, COMMUNITY_ITEMS[3]!],
          next: null,
          total: 4,
          yours: [],
          error: null,
        })
        await Promise.resolve()
      })
      await settle()

      expect(market.container.textContent).toContain('S3 Sync')
      expect(market.container.textContent).toContain('WebDAV Sync')
      expect(market.container.textContent).not.toContain('WeChat Channel')
      expect(market.container.textContent).not.toContain('S3 Image Uploader')
    } finally {
      page2.resolve?.({
        signedIn: false,
        items: [],
        next: null,
        total: 4,
        yours: [],
        error: null,
      })
      market.unmount()
    }
  })

  it('shows Retry instead of empty state when page 1 filters empty and page 2 fails, then recovers on Retry', async () => {
    applyLanguage('en')
    let page2Attempts = 0

    setupSyncAndMarketMocks({
      marketplaceCatalog: true,
      communityHandler: async (params) => {
        if (!params.cursor) {
          return {
            signedIn: false,
            items: [COMMUNITY_ITEMS[0]!, COMMUNITY_ITEMS[1]!],
            next: 'page-2',
            total: 4,
            yours: [],
            error: null,
          }
        }
        page2Attempts += 1
        if (page2Attempts === 1) {
          return {
            signedIn: false,
            items: [],
            next: 'page-2',
            total: 4,
            yours: [],
            error: 'temporary failure',
          }
        }
        return {
          signedIn: false,
          items: [COMMUNITY_ITEMS[2]!, COMMUNITY_ITEMS[3]!],
          next: null,
          total: 4,
          yours: [],
          error: null,
        }
      },
    })

    act(() => openMarketplace({ tab: 'plugins', hostId: null, pluginFilter: 'sync' }))
    const market = renderMarketplaceFromView()
    await settle()

    expect(page2Attempts).toBe(1)
    expect(market.container.textContent).not.toContain('No plugins to show')
    const retryBtn = screen.getByRole('button', { name: /Retry/i })

    await act(async () => {
      fireEvent.click(retryBtn)
      await Promise.resolve()
    })
    await settle()

    expect(page2Attempts).toBe(2)
    expect(market.container.textContent).toContain('S3 Sync')
    expect(market.container.textContent).toContain('WebDAV Sync')
    expect(market.container.textContent).not.toContain('WeChat Channel')
    market.unmount()
  })
})

describe.each(['en', 'zh-CN'] as const)('Remote host sync catalog-off hint (%s)', (locale) => {
  it('names the remote computer instead of saying this computer', () => {
    applyLanguage(locale)
    seedStores()
    useHostsStore.setState({ status: null, kept: [REMOTE_HOST] })
    const remoteScope = scopeOfHost(REMOTE_HOST.id)

    const named = render(
      <HostScopeContext.Provider value={remoteScope}>
        <CatalogOffCard sync />
      </HostScopeContext.Provider>,
    )
    const namedText = named.container.textContent ?? ''
    expect(namedText).toContain(REMOTE_HOST.name)
    expect(namedText).not.toContain(locale === 'en' ? 'on this computer' : '在这台电脑')
    named.unmount()

    useHostsStore.setState({ status: null, kept: [] })
    const unnamed = render(
      <HostScopeContext.Provider value={remoteScope}>
        <CatalogOffCard sync />
      </HostScopeContext.Provider>,
    )
    const unnamedText = unnamed.container.textContent ?? ''
    expect(unnamedText).not.toContain(locale === 'en' ? 'on this computer' : '在这台电脑')
    unnamed.unmount()
  })
})
