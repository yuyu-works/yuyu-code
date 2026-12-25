import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentsApi, HostMethod, HostRequestParams, HostResult } from '@shared/agent-host'
import {
  DEFAULT_SYNC_OPTIONAL_DOMAINS,
  OFFICIAL_SYNC_BACKEND_ID,
  type ConfigSyncCoreDomain,
  type ConfigSyncState,
} from '@shared/config-sync'
import type { CommunityItem } from '@shared/market-community'
import {
  DYNAMIC_ISLAND_PLUGIN_ID,
  REMOTE_DESKTOP_PLUGIN_ID,
  type NativePluginId,
  type NativePluginRecord,
} from '@shared/native-plugins'
import type { SettingsFile, SettingsPatch } from '@shared/settings'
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
  nativePlugin(REMOTE_DESKTOP_PLUGIN_ID, 'Remote Desktop', '远程桌面'),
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
    state: FREE_SYNC_STATE,
    busy: null,
  })
  useNativePluginsStore.setState({ plugins: NATIVE_PLUGINS, loading: false, error: null })
  useMarketplaceStore.setState({
    query: '',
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
