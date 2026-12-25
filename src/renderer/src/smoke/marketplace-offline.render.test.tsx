import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentsApi, HostMethod, HostRequestParams, HostResult } from '@shared/agent-host'
import type { CommunityDirectory } from '@shared/market-community'
import type { MarketCatalog, MarketSkills } from '@shared/marketplace'
import { DYNAMIC_ISLAND_PLUGIN_ID, type NativePluginRecord } from '@shared/native-plugins'
import { applyLanguage } from '@renderer/lib/i18n'
import MarketplacePage from '@renderer/features/marketplace/marketplace-page'
import { useNativePluginsStore } from '@renderer/features/marketplace/native-plugin-hooks'
import { useAvatarPacksStore } from '@renderer/stores/avatar-packs'
import { useHostsStore } from '@renderer/stores/hosts'
import { useMarketplaceStore } from '@renderer/stores/marketplace'
import { useSettingsStore } from '@renderer/stores/settings'
import { useThemesStore } from '@renderer/stores/themes'
import { useViewStore } from '@renderer/stores/view'
import { useWorkflowsStore } from '@renderer/stores/workflows'
import { seedStores, settle } from './fixtures'

const BASE_KETTU = window.kettu

afterEach(() => {
  cleanup()
  Object.defineProperty(window, 'kettu', { value: BASE_KETTU, configurable: true })
  useHostsStore.setState({ status: null, kept: [] })
  useViewStore.setState({ hostFilter: null, lastMarketplaceView: null })
  useMarketplaceStore.setState({
    query: '',
    pluginFilter: 'all',
    communityPages: {},
    catalog: null,
    catalogError: null,
    catalogLoading: false,
    skills: null,
    skillsError: null,
    skillsLoading: false,
    plugins: null,
    pluginsError: null,
  })
  useNativePluginsStore.setState({ plugins: [], loading: false, error: null })
  vi.restoreAllMocks()
})

function sampleNativePlugin(): NativePluginRecord {
  return {
    id: DYNAMIC_ISLAND_PLUGIN_ID,
    manifest: {
      id: DYNAMIC_ISLAND_PLUGIN_ID,
      name: 'Dynamic Island',
      version: '1.0.0',
      publisher: 'yuyu',
      official: true,
      runtimeTier: 3,
      category: 'desktop',
      platforms: ['darwin'],
      binaryName: DYNAMIC_ISLAND_PLUGIN_ID,
      sizeBytes: 1024,
      sha256: '0'.repeat(64),
      urls: {},
      minProtocolVersion: 1,
      maxProtocolVersion: 1,
      locales: {
        en: { title: 'Dynamic Island', description: 'Live activity in the notch.' },
        'zh-CN': { title: '灵动岛', description: '在刘海处展示实时动态。' },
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

interface MockOptions {
  locale: 'en' | 'zh-CN'
  catalog: MarketCatalog
  community: CommunityDirectory
  skills?: MarketSkills
  nativePlugins?: NativePluginRecord[]
}

function setupMarketMocks(options: MockOptions) {
  applyLanguage(options.locale)
  seedStores()
  useHostsStore.setState({ status: null, kept: [] })
  useViewStore.setState({ hostFilter: null, lastMarketplaceView: null })
  useSettingsStore.setState((s) => ({
    settings: {
      ...s.settings,
      cloud: { enabled: false, marketplaceCatalog: true },
      marketplace: { ...s.settings.marketplace, mcp: [], skills: [] },
    },
  }))
  useNativePluginsStore.setState({
    plugins: options.nativePlugins ?? [],
    loading: false,
    error: null,
  })
  useThemesStore.setState((s) => ({
    state: { ...s.state, installed: [], failed: null, failedPlugins: [] },
  }))
  useAvatarPacksStore.setState({ packsByHost: {} })
  useWorkflowsStore.setState({
    byHost: { local: { entries: [], loaded: true, loading: false, error: null } },
  })
  useMarketplaceStore.setState({
    query: '',
    pluginFilter: 'all',
    communityPages: {},
    communityGeneration: 0,
    catalog: null,
    catalogError: null,
    catalogLoading: false,
    skills: null,
    skillsError: null,
    skillsLoading: false,
    plugins: [],
    pluginsError: null,
    communityInstalled: { plugins: [], standings: {} },
    terminal: [],
    discovery: { items: [], found: [], checkedAt: Date.now(), errors: [] },
    keys: {},
    connections: {},
    connectionsLoaded: true,
    mcpChecks: {},
    mcpToolChanges: {},
  })

  const catalogCalls = vi.fn(async () => options.catalog)
  const communityCalls = vi.fn(async () => options.community)
  const skillsResult: MarketSkills = options.skills ?? {
    catalog: [],
    own: [],
    repositories: [],
    error: null,
  }

  const handlers: {
    [K in HostMethod]?: (params: HostRequestParams<K>) => Promise<HostResult<K>>
  } = {
    'market.catalog': async () => catalogCalls(),
    'market.community': async () => communityCalls(),
    'market.communityFeatured': async () => [],
    'market.communityInstalled': async () => ({ plugins: [], standings: {} }),
    'market.skills': async () => skillsResult,
    'plugins.list': async () => ({ plugins: [] }),
    'workflows.list': async () => ({ workflows: [] }),
    'market.mcpTerminal': async () => [],
    'market.discoverMcp': async () => ({ items: [], found: [], checkedAt: Date.now(), errors: [] }),
    'market.connections': async () => ({}),
    'market.mcpChecks': async () => ({}),
    'market.mcpToolChanges': async () => [],
    'market.keys': async () => ({}),
    'market.heldKeys': async () => ({}),
    'market.skillTerminal': async () => [],
    'market.commandsAndRoles': async () => ({ commands: [], roles: [] }),
    'market.skillUsage': async () => ({ usedAt: {} }),
    'market.checkSkillUpdates': async () => ({ updates: {} }),
    'market.localSkillSources': async () => ({ sources: {} }),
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

  const patchedKettu = new Proxy(BASE_KETTU, {
    get(target, prop, receiver) {
      if (prop === 'agents') return agentsProxy
      return Reflect.get(target, prop, receiver)
    },
  })
  Object.defineProperty(window, 'kettu', { value: patchedKettu, configurable: true })

  return { catalogCalls, communityCalls }
}

describe.each(['en', 'zh-CN'] as const)(
  'Marketplace offline and installed states (%s)',
  (locale) => {
    const isZh = locale === 'zh-CN'
    const catalogRawError = isZh
      ? '连不上 MCP Registry：net::ERR_NAME_NOT_RESOLVED'
      : 'Could not reach the MCP Registry: net::ERR_NAME_NOT_RESOLVED'
    const communityRawError = isZh
      ? '连不上鱼鱼 Code 市场：net::ERR_NAME_NOT_RESOLVED'
      : 'Could not reach the Yuyu Code Marketplace: net::ERR_NAME_NOT_RESOLVED'

    it('shows unreachable with Retry and folded Details instead of empty catalog when MCP directory fails offline', async () => {
      const { catalogCalls, communityCalls } = setupMarketMocks({
        locale,
        catalog: { sections: [], fetchedAt: null, error: catalogRawError },
        community: { signedIn: false, items: [], yours: [], next: null, error: communityRawError },
      })

      const view = render(<MarketplacePage item={null} tab="mcp" />)
      await settle()

      expect(screen.queryByText(isZh ? '目录是空的' : 'The catalog is empty')).toBeNull()
      expect(
        screen.getByText(isZh ? '无法连接 MCP Registry' : 'Couldn’t reach the MCP Registry'),
      ).toBeTruthy()
      expect(view.container.textContent).not.toContain('net::ERR_NAME_NOT_RESOLVED')
      expect(view.container.querySelectorAll('.k-mkt-stale').length).toBe(0)

      const detailsToggle = screen.getByRole('button', { name: isZh ? '详情' : 'Details' })
      fireEvent.click(detailsToggle)
      expect(view.container.textContent).toContain('net::ERR_NAME_NOT_RESOLVED')

      const beforeCatalog = catalogCalls.mock.calls.length
      const beforeCommunity = communityCalls.mock.calls.length
      fireEvent.click(screen.getByRole('button', { name: isZh ? '重试' : 'Retry' }))
      await settle()
      expect(catalogCalls.mock.calls.length).toBeGreaterThan(beforeCatalog)
      expect(communityCalls.mock.calls.length).toBeGreaterThan(beforeCommunity)
    })

    it('shows empty catalog when MCP directory succeeds with zero servers', async () => {
      setupMarketMocks({
        locale,
        catalog: { sections: [], fetchedAt: Date.now(), error: null },
        community: { signedIn: false, items: [], yours: [], next: null, error: null },
      })

      render(<MarketplacePage item={null} tab="mcp" />)
      await settle()

      expect(screen.getByText(isZh ? '目录是空的' : 'The catalog is empty')).toBeTruthy()
      expect(screen.queryByRole('button', { name: isZh ? '重试' : 'Retry' })).toBeNull()
    })

    it('places offline notes below the Discover header without duplicated text or exposed net::ERR codes', async () => {
      setupMarketMocks({
        locale,
        catalog: { sections: [], fetchedAt: null, error: catalogRawError },
        community: { signedIn: false, items: [], yours: [], next: null, error: communityRawError },
        nativePlugins: [sampleNativePlugin()],
      })

      const view = render(<MarketplacePage item={null} tab="all" />)
      await settle()

      const head = view.container.querySelector('header.mk4-head')
      const notes = view.container.querySelector('.k-mkt-notes')
      expect(head).not.toBeNull()
      expect(notes).not.toBeNull()
      if (!head || !notes) throw new Error('Expected header and offline notes')
      expect(Boolean(head.compareDocumentPosition(notes) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(
        true,
      )

      const text = notes.textContent ?? ''
      expect(text).not.toContain('net::ERR_NAME_NOT_RESOLVED')
      expect(text).not.toMatch(
        /连不上.+连不上|没能读到.+连不上|Couldn’t read.+Could not reach|Couldn’t reach.+Could not reach/,
      )

      const [firstToggle] = screen.getAllByRole('button', { name: isZh ? '详情' : 'Details' })
      expect(firstToggle).toBeDefined()
      if (!firstToggle) throw new Error('Expected details toggle')
      fireEvent.click(firstToggle)
      expect(notes.textContent).toContain('net::ERR_NAME_NOT_RESOLVED')
    })

    it('shows unreachable with Retry on Discover home when offline and nothing is cached', async () => {
      setupMarketMocks({
        locale,
        catalog: { sections: [], fetchedAt: null, error: catalogRawError },
        community: { signedIn: false, items: [], yours: [], next: null, error: communityRawError },
      })

      const view = render(<MarketplacePage item={null} tab="all" />)
      await settle()

      expect(screen.queryByText(isZh ? '目录是空的' : 'The catalog is empty')).toBeNull()
      expect(screen.getByRole('button', { name: isZh ? '重试' : 'Retry' })).toBeTruthy()
      expect(view.container.textContent).not.toContain('net::ERR_NAME_NOT_RESOLVED')
      expect(view.container.querySelectorAll('.k-mkt-stale').length).toBe(0)
    })

    it('matches Installed header count to user-installed items when nothing is installed', async () => {
      setupMarketMocks({
        locale,
        catalog: { sections: [], fetchedAt: Date.now(), error: null },
        community: { signedIn: false, items: [], yours: [], next: null, error: null },
      })

      const view = render(<MarketplacePage item={null} tab="installed" subtab="plugins" />)
      await settle()

      const subtitle =
        view.container.querySelector('header.mk4-head .ui-as-page-sub')?.textContent ?? ''
      expect(subtitle).toContain(isZh ? '这台电脑上共 0 项' : '0 on this computer')
      expect(subtitle).not.toContain(isZh ? '这台电脑上共 1 项' : '1 on this computer')

      const themesTab = view.container.querySelector('[data-installed-tab="themes"]')
      expect(themesTab?.querySelector('.mk5-ktab__n')?.textContent).toBe('0')
    })

    it('shows unreachable with Retry instead of empty state on Plugins, Skills, and Workflows tabs when offline', async () => {
      const githubError = isZh
        ? '连不上 GitHub：net::ERR_NAME_NOT_RESOLVED'
        : 'Could not reach GitHub: net::ERR_NAME_NOT_RESOLVED'
      for (const tab of ['plugins', 'skills', 'workflow'] as const) {
        setupMarketMocks({
          locale,
          catalog: { sections: [], fetchedAt: null, error: catalogRawError },
          community: {
            signedIn: false,
            items: [],
            yours: [],
            next: null,
            error: communityRawError,
          },
          skills: {
            catalog: [],
            own: [],
            error: githubError,
            repositories: [
              {
                id: 'anthropics/skills',
                publisher: 'Anthropic',
                trust: 'official',
                read: false,
                error: githubError,
              },
            ],
          },
        })
        const view = render(<MarketplacePage item={null} tab={tab} />)
        await settle()
        expect(screen.getByRole('button', { name: isZh ? '重试' : 'Retry' })).toBeTruthy()
        expect(view.container.textContent).not.toContain('net::ERR_NAME_NOT_RESOLVED')
        expect(view.container.querySelectorAll('.k-mkt-stale').length).toBe(0)
        cleanup()
      }
    })
  },
)
