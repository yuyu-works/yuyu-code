import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentsApi, HostMethod, HostRequestParams, HostResult } from '@shared/agent-host'
import type { CommunityDirectory, CommunityItem } from '@shared/market-community'
import type { MarketPublished } from '@shared/market-publish'
import type {
  MarketCatalog,
  MarketSearch,
  MarketSkillRepository,
  MarketSkills,
} from '@shared/marketplace'
import { DYNAMIC_ISLAND_PLUGIN_ID, type NativePluginRecord } from '@shared/native-plugins'
import type { WireWorkflowEntry } from '@shared/workflow'
import { applyLanguage } from '@renderer/lib/i18n'
import MarketplacePage from '@renderer/features/marketplace/marketplace-page'
import { WorkflowListing } from '@renderer/features/marketplace/workflow-listing'
import { YourListingsPage } from '@renderer/features/marketplace/your-listings'
import { useNativePluginsStore } from '@renderer/features/marketplace/native-plugin-hooks'
import { useWorkflowChoice } from '@renderer/features/session/new-session/workflow-choice'
import { WorkflowLaunchCard } from '@renderer/features/session/new-session/workflow-launch-card'
import { useAvatarPacksStore } from '@renderer/stores/avatar-packs'
import { LOCAL_SCOPE } from '@renderer/stores/host-scope'
import { useHostsStore } from '@renderer/stores/hosts'
import { publishedStore } from '@renderer/stores/market-published'
import { communityScopeKey, useMarketplaceStore } from '@renderer/stores/marketplace'
import { useSettingsStore } from '@renderer/stores/settings'
import { useThemesStore } from '@renderer/stores/themes'
import { openMarketplace, useViewStore } from '@renderer/stores/view'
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
  useWorkflowsStore.setState({ byHost: {} })
  useWorkflowChoice.setState({
    chosen: {},
    modes: {},
    selections: {},
    recentIds: [],
    draftOverrides: {},
    roleChecks: {},
    aiPlans: {},
  })
  publishedStore(null, LOCAL_SCOPE.request).setState({
    account: undefined,
    published: null,
    error: null,
    loading: false,
  })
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
  catalogHandler?: () => Promise<MarketCatalog>
  catalogOff?: boolean
  community: CommunityDirectory
  communityHandler?: (params: HostRequestParams<'market.community'>) => Promise<CommunityDirectory>
  skills?: MarketSkills
  skillsHandler?: () => Promise<MarketSkills>
  skillRepoHandler?: (
    params: HostRequestParams<'market.skillRepository'>,
  ) => Promise<MarketSkillRepository>
  searchResult?: MarketSearch
  workflowsHandler?: () => Promise<HostResult<'workflows.list'>>
  published?: MarketPublished
  nativePlugins?: NativePluginRecord[]
}

function sampleCommunityItem(
  kind: 'theme' | 'avatar-pack' | 'workflow',
  id: string,
  name: string,
): CommunityItem {
  return {
    id,
    handle: 'yuyu',
    slug: id,
    name,
    kind,
    description: `${name} description`,
    visibility: 'public',
    official: true,
    version: '1.0.0',
    installs: 10,
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...(kind === 'avatar-pack'
      ? {
          avatarPack: {
            count: 1,
            states: ['idle', 'working', 'needs', 'paused', 'done'],
            modes: ['fullBleed'],
            sample: [],
          },
        }
      : kind === 'theme'
        ? {
            theme: {
              modes: ['light', 'dark'],
              preview: {
                light: { bg: '#ffffff', panel: '#f4f4f5', accent: '#2563eb', text: '#111827' },
              },
              parts: [],
              contrast: {},
              css: false,
            },
          }
        : {
            steps: ['Plan', 'Ship'],
          }),
  }
}

function sampleLocalWorkflow(id: string, name: string): WireWorkflowEntry {
  return {
    id,
    source: 'user',
    workflow: null,
    name,
    problems: [],
    approval: 'approved',
    hash: '0'.repeat(64),
    origin: null,
    file: `${id}.yaml`,
    addedAt: 1,
    approvedAt: 1,
    changedAt: null,
    pins: {},
    enabled: true,
  }
}

function setupMarketMocks(options: MockOptions) {
  applyLanguage(options.locale)
  seedStores()
  useHostsStore.setState({ status: null, kept: [] })
  useViewStore.setState({ hostFilter: null, lastMarketplaceView: null })
  useSettingsStore.setState((s) => ({
    settings: {
      ...s.settings,
      cloud: { enabled: false, marketplaceCatalog: !(options.catalogOff ?? false) },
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
    byHost: options.workflowsHandler
      ? {}
      : { '': { entries: [], settings: null, loaded: true, loading: false, error: null } },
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
    discovery: { servers: [], errors: [], notice: null },
    keys: {},
    connections: {},
    connectionsLoaded: true,
    mcpChecks: {},
    mcpToolChanges: {},
  })

  const catalogCalls = vi.fn(async () =>
    options.catalogHandler ? options.catalogHandler() : options.catalog,
  )
  const communityCalls = vi.fn(async (params: HostRequestParams<'market.community'>) =>
    options.communityHandler ? options.communityHandler(params) : options.community,
  )
  const skillsResult: MarketSkills = options.skills ?? {
    catalog: [],
    own: [],
    repositories: [],
    error: null,
  }
  const skillsCalls = vi.fn(async () =>
    options.skillsHandler ? options.skillsHandler() : skillsResult,
  )
  const skillRepoCalls = vi.fn(
    async (params: HostRequestParams<'market.skillRepository'>): Promise<MarketSkillRepository> =>
      options.skillRepoHandler
        ? options.skillRepoHandler(params)
        : {
            repository: {
              id: params.id,
              publisher: params.id,
              trust: 'official',
              url: `https://github.com/${params.id}`,
              read: false,
              error: null,
            },
            skills: [],
          },
  )
  const workflowsCalls = vi.fn(async () =>
    options.workflowsHandler ? options.workflowsHandler() : [],
  )

  const handlers: {
    [K in HostMethod]?: (params: HostRequestParams<K>) => Promise<HostResult<K>>
  } = {
    'market.catalog': async () => catalogCalls(),
    'market.community': async (params) => communityCalls(params),
    'avatarPacks.list': async () => ({ packs: [] }),
    'market.communityFeatured': async () => [],
    'market.communityInstalled': async () => ({ plugins: [], standings: {} }),
    'market.skills': async () => skillsCalls(),
    'market.skillRepository': async (params) => skillRepoCalls(params),
    'market.search': async (params) =>
      options.searchResult ?? {
        query: params.query,
        items: [],
        error: null,
      },
    'market.account': async () => ({ account: options.published?.account ?? null }),
    'market.published': async () =>
      options.published ?? {
        account: null,
        mine: null,
        error: null,
        drafts: [],
        origins: {},
      },
    'workflows.list': async () => workflowsCalls(),
    'workflows.settings': async () => ({ suggest: false, agents: [] }),
    'market.mcpTerminal': async () => [],
    'market.discoverMcp': async () => ({ servers: [], errors: [], notice: null }),
    'market.connections': async () => ({}),
    'market.mcpChecks': async () => ({}),
    'market.mcpToolChanges': async () => [],
    'market.keys': async () => ({}),
    'market.heldKeys': async () => ({}),
    'market.skillTerminal': async () => [],
    'market.commandsAndRoles': async () => ({
      commands: [],
      roles: [],
      commandsDir: '',
      rolesDir: '',
    }),
    'market.skillUsage': async () => ({ trackedSince: 0, usage: {}, recentUpdates: [] }),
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

  return { catalogCalls, communityCalls, skillsCalls, skillRepoCalls, workflowsCalls }
}

describe('Marketplace home Appearance card', () => {
  function pack(slug: string, name: string, ...ids: string[]) {
    const item = sampleCommunityItem('avatar-pack', slug, name)
    item.avatarPack!.sample = ids.map((id) => ({ id, name: id, mode: 'tinted', states: {} }))
    item.avatarPackPreviews = Object.fromEntries(ids.map((id) => [id, { idle: `/${id}.png` }]))
    return item
  }

  async function renderCard(packs: CommunityItem[]) {
    const dark = sampleCommunityItem('theme', 'rose-pine', 'Rose Pine')
    dark.theme!.preview.dark = dark.theme!.preview.light
    const items = [dark, sampleCommunityItem('theme', 'paper', 'Paper'), ...packs]
    setupMarketMocks({
      locale: 'en',
      catalog: { sections: [], fetchedAt: Date.now(), error: null },
      community: { signedIn: true, items, yours: [], next: null, error: null },
    })
    const { container } = render(<MarketplacePage item={null} tab="all" />)
    await settle()
    return container.querySelector('.mkt-kind[data-k="look"]')!
  }

  const origami = pack('origami', 'Origami Animals', 'fox', 'owl')
  const pixel = pack('pixel-bots', 'Pixel Bots', 'terminal-cat')
  const linecraft = pack('linecraft', 'Linecraft Crew', 'architect')
  const kawaii = pack('kawaii-buddies', 'Kawaii Buddies', 'ghost')
  const empty = pack('kawaii-buddies', 'Kawaii Buddies')

  it.each([
    { packs: [origami, pixel, linecraft, kawaii], face: 'ghost', target: kawaii },
    { packs: [origami, pixel, linecraft], face: 'architect', target: linecraft },
    { packs: [origami, pixel, empty], face: 'terminal-cat', target: pixel },
    { packs: [origami], face: 'owl', target: origami },
  ])('shows $face and opens its pack', async ({ packs, face, target }) => {
    const card = await renderCard(packs)
    const button = card.querySelector('.mkt-art-item--f')!
    expect(button.querySelector('img')?.getAttribute('src')).toBe(`/${face}.png`)
    expect(button.getAttribute('aria-label')).toBe(target.name)
    fireEvent.click(button)
    expect(useViewStore.getState().main).toMatchObject({
      kind: 'marketplace',
      tab: 'themes',
      item: `community:${target.id}`,
    })
  })

  it('shows only the two theme windows without avatar packs', async () => {
    const card = await renderCard([])
    expect(card.querySelectorAll('.mkt-win')).toHaveLength(2)
    expect(card.querySelector('.mkt-art-item--f')).toBeNull()
  })
})

describe.each(['en', 'zh-CN'] as const)(
  'Marketplace offline and installed states (%s)',
  (locale) => {
    const isZh = locale === 'zh-CN'
    const emptyKind = isZh ? '这里还没有东西' : 'Nothing here yet'
    const retryLabel = isZh ? '重试' : 'Try again'
    const appearanceLabel = isZh ? '外观' : 'Appearance'
    const chip = (root: HTMLElement, name: string) => {
      const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('.mkt-chips button'))
      const found = buttons.find((button) => button.querySelector('.mkt-w')?.textContent === name)
      if (!found) throw new Error(`Missing installed filter ${name}`)
      return found
    }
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

      expect(screen.queryByText(emptyKind)).toBeNull()
      expect(screen.getByText(isZh ? '连不上市场' : 'Couldn’t reach the Marketplace')).toBeTruthy()
      expect(view.container.textContent).not.toContain('net::ERR_NAME_NOT_RESOLVED')
      expect(view.container.querySelectorAll('.k-mkt-stale').length).toBe(0)

      const detailsToggle = screen.getByRole('button', { name: isZh ? '详情' : 'Details' })
      fireEvent.click(detailsToggle)
      const detailCode = view.container.querySelector('.k-mkt-details__code')?.textContent ?? ''
      expect(detailCode).toContain('net::ERR_NAME_NOT_RESOLVED')
      expect(detailCode).toContain(isZh ? '市场、MCP 目录：' : 'Marketplace, MCP catalog: ')
      expect(detailCode).not.toContain(isZh ? '发现' : 'Discover')

      const beforeCatalog = catalogCalls.mock.calls.length
      const beforeCommunity = communityCalls.mock.calls.length
      fireEvent.click(screen.getByRole('button', { name: retryLabel }))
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

      expect(screen.getByText(emptyKind)).toBeTruthy()
      expect(screen.queryByRole('button', { name: retryLabel })).toBeNull()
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

      const head = view.container.querySelector('nav.mkt-nav')
      const notes = view.container.querySelector('.mkt-alert[role=status]')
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

      expect(screen.queryByText(emptyKind)).toBeNull()
      expect(screen.getByRole('button', { name: retryLabel })).toBeTruthy()
      expect(view.container.textContent).not.toContain('net::ERR_NAME_NOT_RESOLVED')
      expect(view.container.querySelectorAll('.k-mkt-stale').length).toBe(0)
    })

    it('excludes the built-in appearance from the installed counts', async () => {
      setupMarketMocks({
        locale,
        catalog: { sections: [], fetchedAt: Date.now(), error: null },
        community: { signedIn: false, items: [], yours: [], next: null, error: null },
      })

      const view = render(<MarketplacePage item={null} tab="installed" subtab="plugins" />)
      await settle()

      const counts = Array.from(view.container.querySelectorAll('.mkt-chips button small'))
      expect(counts.length).toBeGreaterThan(0)
      expect(counts.every((count) => count.textContent === '0')).toBe(true)
      expect(chip(view.container, appearanceLabel).querySelector('small')?.textContent).toBe('0')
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
                url: 'https://github.com/anthropics/skills',
                read: false,
                error: githubError,
              },
            ],
          },
        })
        const view = render(<MarketplacePage item={null} tab={tab} />)
        await settle()
        expect(screen.getByRole('button', { name: retryLabel })).toBeTruthy()
        expect(view.container.textContent).not.toContain('net::ERR_NAME_NOT_RESOLVED')
        expect(view.container.querySelectorAll('.k-mkt-stale').length).toBe(0)
        if (tab === 'skills') {
          fireEvent.click(screen.getByRole('button', { name: isZh ? '详情' : 'Details' }))
          const detailCode = view.container.querySelector('.k-mkt-details__code')?.textContent ?? ''
          expect(detailCode).toContain('anthropics/skills')
          expect(detailCode).not.toContain(isZh ? '发现' : 'Discover')
        }
        cleanup()
      }
    })
    it('distinguishes loading, failed, partial failure, and truly empty Bot avatar packs on Appearance', async () => {
      const emptyDiscoverText = emptyKind
      const sampleTheme = sampleCommunityItem('theme', 'sunset-theme', 'Sunset Theme')
      const sampleAvatarPack = sampleCommunityItem('avatar-pack', 'fox-pack', 'Fox Pack')

      // 1. Both theme and avatar-pack fail offline on All (no installed avatar packs):
      // One warning retries every failed source exactly once.
      const bothFail = setupMarketMocks({
        locale,
        catalog: { sections: [], fetchedAt: null, error: null },
        community: { signedIn: false, items: [], yours: [], next: null, error: communityRawError },
      })
      const view1 = render(<MarketplacePage item={null} tab="themes" />)
      await settle()
      expect(view1.container.textContent).not.toContain(emptyDiscoverText)
      expect(view1.container.textContent).not.toContain('net::ERR_NAME_NOT_RESOLVED')
      const topNote1 = view1.container.querySelector('.mkt-alert[role=status]')
      expect(topNote1).not.toBeNull()
      expect(topNote1?.textContent).toContain(
        isZh ? '连不上市场' : 'Couldn’t reach the Marketplace',
      )
      bothFail.communityCalls.mockClear()
      fireEvent.click(screen.getByRole('button', { name: retryLabel }))
      await settle()
      expect(bothFail.communityCalls.mock.calls.map(([p]) => p?.kind).sort()).toEqual([
        'avatar-pack',
        'theme',
      ])
      cleanup()

      // 2. Theme succeeds, only avatar-pack fails on All (no installed avatar packs):
      // The shared warning leaves the working theme list visible.
      const avatarOnlyFail = setupMarketMocks({
        locale,
        catalog: { sections: [], fetchedAt: null, error: null },
        community: { signedIn: true, items: [], yours: [], next: null, error: null },
        communityHandler: async (params) =>
          params?.kind === 'avatar-pack'
            ? { signedIn: false, items: [], yours: [], next: null, error: communityRawError }
            : { signedIn: true, items: [sampleTheme], yours: [], next: null, error: null },
      })
      const view2 = render(<MarketplacePage item={null} tab="themes" />)
      await settle()
      expect(view2.container.textContent).toContain('Sunset Theme')
      expect(view2.container.textContent).not.toContain(emptyDiscoverText)
      expect(view2.container.querySelectorAll('.mkt-alert[role=status]')).toHaveLength(1)
      expect(view2.container.querySelectorAll('.k-mkt-stale').length).toBe(0)
      const retryButtons2 = screen.getAllByRole('button', { name: retryLabel })
      expect(retryButtons2).toHaveLength(1)
      expect(screen.getAllByRole('button', { name: isZh ? '详情' : 'Details' })).toHaveLength(1)
      avatarOnlyFail.communityCalls.mockClear()
      const [avatarRetry2] = retryButtons2
      if (!avatarRetry2) throw new Error('Expected Retry button for failed avatar-pack')
      fireEvent.click(avatarRetry2)
      await settle()
      expect(avatarOnlyFail.communityCalls.mock.calls.map(([p]) => p?.kind)).toEqual([
        'avatar-pack',
      ])

      // A kind with no usable rows has no filter. Details stay folded until requested.
      expect(view2.container.textContent).not.toContain('net::ERR_NAME_NOT_RESOLVED')
      expect(screen.queryByRole('button', { name: isZh ? 'Bot 头像' : 'Bot avatars' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: isZh ? '详情' : 'Details' }))
      expect(view2.container.textContent).toContain('net::ERR_NAME_NOT_RESOLVED')
      cleanup()

      // 3. Avatar-pack succeeds, only theme fails: avatar packs list normally, top Retry reloads only theme.
      const themeOnlyFail = setupMarketMocks({
        locale,
        catalog: { sections: [], fetchedAt: null, error: null },
        community: { signedIn: true, items: [], yours: [], next: null, error: null },
        communityHandler: async (params) =>
          params?.kind === 'theme'
            ? { signedIn: false, items: [], yours: [], next: null, error: communityRawError }
            : { signedIn: true, items: [sampleAvatarPack], yours: [], next: null, error: null },
      })
      const view3 = render(<MarketplacePage item={null} tab="themes" />)
      await settle()
      expect(view3.container.textContent).toContain('Fox Pack')
      themeOnlyFail.communityCalls.mockClear()
      fireEvent.click(screen.getByRole('button', { name: retryLabel }))
      await settle()
      expect(themeOnlyFail.communityCalls.mock.calls.map(([p]) => p?.kind)).toEqual(['theme'])
      cleanup()

      // 4. Avatar-pack loading shows skeleton (never emptyDiscover), then truly empty shows emptyDiscover.
      let resolveAvatars: (dir: CommunityDirectory) => void = () => {}
      setupMarketMocks({
        locale,
        catalog: { sections: [], fetchedAt: null, error: null },
        community: { signedIn: true, items: [], yours: [], next: null, error: null },
        communityHandler: async (params) => {
          if (params?.kind === 'avatar-pack') {
            return new Promise<CommunityDirectory>((resolve) => {
              resolveAvatars = resolve
            })
          }
          return { signedIn: true, items: [], yours: [], next: null, error: null }
        },
      })
      const view4 = render(<MarketplacePage item={null} tab="themes" />)
      await settle()
      expect(view4.container.textContent).not.toContain(emptyDiscoverText)
      resolveAvatars({ signedIn: true, items: [], yours: [], next: null, error: null })
      await settle()
      expect(view4.container.textContent).toContain(emptyDiscoverText)
    })
    it('prefers request-level errors, keeps top-level skills error with empty repositories, and hides Skills controls on failure', async () => {
      // 1. Existing empty catalog object + newer request-level catalogError must still render failed (not empty).
      setupMarketMocks({
        locale,
        catalog: { sections: [], fetchedAt: Date.now(), error: null },
        community: { signedIn: false, items: [], yours: [], next: null, error: null },
      })
      useMarketplaceStore.setState({
        catalog: { sections: [], fetchedAt: Date.now(), error: null },
        catalogError: catalogRawError,
        catalogLoading: false,
      })
      render(<MarketplacePage item={null} tab="mcp" />)
      await settle()
      expect(screen.queryByText(emptyKind)).toBeNull()
      expect(screen.getByRole('button', { name: retryLabel })).toBeTruthy()
      cleanup()

      // 2. skills.repositories: [] with a top-level skills error must still render failed and hide top-right controls.
      setupMarketMocks({
        locale,
        catalog: { sections: [], fetchedAt: Date.now(), error: null },
        community: { signedIn: true, items: [], yours: [], next: null, error: null },
        skills: {
          catalog: [],
          own: [],
          repositories: [],
          error: isZh
            ? '连不上 GitHub：net::ERR_NAME_NOT_RESOLVED'
            : 'Could not reach GitHub: net::ERR_NAME_NOT_RESOLVED',
        },
      })
      const skillsView = render(<MarketplacePage item={null} tab="skills" />)
      await settle()
      expect(screen.queryByText(isZh ? '没有可显示的技能' : 'No skills to show')).toBeNull()
      expect(screen.getByRole('button', { name: retryLabel })).toBeTruthy()
      expect(skillsView.container.querySelector('.mkt-filters')).toBeNull()
    })

    it('retries only failed sources on Workflows and Skills without flashing empty state during retry', async () => {
      // 1. Workflows: only workflows.list failed; Retry calls only workflows.list and never flashes empty while loading.
      let resolveRetryWorkflows: (entries: HostResult<'workflows.list'>) => void = () => {}
      let retryPending = false
      const wfMocks = setupMarketMocks({
        locale,
        catalog: { sections: [], fetchedAt: Date.now(), error: null },
        community: { signedIn: true, items: [], yours: [], next: null, error: null },
        workflowsHandler: async () => {
          if (!retryPending) throw new Error('net::ERR_NAME_NOT_RESOLVED')
          return new Promise<HostResult<'workflows.list'>>((resolve) => {
            resolveRetryWorkflows = resolve
          })
        },
      })
      const wfView = render(<MarketplacePage item={null} tab="workflow" />)
      await settle()
      expect(screen.getByRole('button', { name: retryLabel })).toBeTruthy()
      retryPending = true
      wfMocks.communityCalls.mockClear()
      wfMocks.workflowsCalls.mockClear()
      fireEvent.click(screen.getByRole('button', { name: retryLabel }))
      await settle()
      expect(wfMocks.workflowsCalls).toHaveBeenCalledTimes(1)
      expect(wfMocks.communityCalls).not.toHaveBeenCalled()
      expect(wfView.container.textContent).not.toContain(isZh ? '这里还没有' : 'Nothing here yet')
      resolveRetryWorkflows([])
      await settle()
      cleanup()

      // 2. Skills: only anthropics/skills failed (community + another repo succeeded); Retry calls only that repo.
      let resolveRepoRetry: (res: MarketSkillRepository) => void = () => {}
      const skMocks = setupMarketMocks({
        locale,
        catalog: { sections: [], fetchedAt: Date.now(), error: null },
        community: { signedIn: true, items: [], yours: [], next: null, error: null },
        skills: {
          catalog: [],
          own: [],
          error: null,
          repositories: [
            {
              id: 'anthropics/skills',
              publisher: 'Anthropic',
              trust: 'official',
              url: 'https://github.com/anthropics/skills',
              read: false,
              error: 'net::ERR_NAME_NOT_RESOLVED',
            },
            {
              id: 'healthy/skills',
              publisher: 'Healthy',
              trust: 'official',
              url: 'https://github.com/healthy/skills',
              read: true,
              error: null,
            },
          ],
        },
        skillRepoHandler: async () =>
          new Promise<MarketSkillRepository>((resolve) => {
            resolveRepoRetry = resolve
          }),
      })
      const skView = render(<MarketplacePage item={null} tab="skills" />)
      await settle()
      skMocks.communityCalls.mockClear()
      skMocks.skillsCalls.mockClear()
      skMocks.skillRepoCalls.mockClear()
      fireEvent.click(screen.getByRole('button', { name: retryLabel }))
      await settle()
      expect(skMocks.skillRepoCalls).toHaveBeenCalledTimes(1)
      expect(skMocks.skillRepoCalls).toHaveBeenCalledWith({
        id: 'anthropics/skills',
        refresh: true,
      })
      expect(skMocks.communityCalls).not.toHaveBeenCalled()
      expect(skMocks.skillsCalls).not.toHaveBeenCalled()
      expect(skView.container.textContent).not.toContain(
        isZh ? '没有可显示的技能' : 'No skills to show',
      )
      resolveRepoRetry({
        repository: {
          id: 'anthropics/skills',
          publisher: 'Anthropic',
          trust: 'official',
          url: 'https://github.com/anthropics/skills',
          read: true,
          error: null,
        },
        skills: [],
      })
      await settle()
    })

    it('suppresses duplicate notes on SearchFailed, treats offline short query with catalog off as failed, and folds pagination moreError', async () => {
      // 1. Full search failure must not stack DiscoverNotes above SearchFailed.
      setupMarketMocks({
        locale,
        catalog: { sections: [], fetchedAt: null, error: catalogRawError },
        community: { signedIn: false, items: [], yours: [], next: null, error: communityRawError },
        searchResult: { query: 'figma', items: [], error: catalogRawError },
      })
      useMarketplaceStore.setState({ query: 'figma' })
      const view1 = render(<MarketplacePage item={null} tab="all" />)
      await settle()
      expect(screen.getByText(isZh ? '搜索没有完成' : 'Couldn’t finish the search')).toBeTruthy()
      expect(view1.container.querySelectorAll('.k-mkt-stale').length).toBe(0)
      cleanup()

      // 2. Catalog off + 2-char offline query must show SearchFailed, not "Nothing found".
      setupMarketMocks({
        locale,
        catalogOff: true,
        catalog: { sections: [], fetchedAt: null, error: catalogRawError },
        community: { signedIn: false, items: [], yours: [], next: null, error: null },
      })
      useMarketplaceStore.setState({ query: 'ab' })
      const view2 = render(<MarketplacePage item={null} tab="all" />)
      await settle()
      expect(screen.getByText(isZh ? '搜索没有完成' : 'Couldn’t finish the search')).toBeTruthy()
      expect(view2.container.textContent).not.toContain(
        isZh ? '没有找到「ab」' : 'Nothing matches “ab”',
      )
      cleanup()

      // 3. Search pagination moreError must fold raw net::ERR into Details instead of exposing it inline.
      const matchedItem = sampleCommunityItem('theme', 'figma-theme', 'Figma Theme')
      setupMarketMocks({
        locale,
        catalog: { sections: [], fetchedAt: Date.now(), error: null },
        community: {
          signedIn: true,
          items: [matchedItem],
          yours: [],
          next: 'cursor-2',
          error: null,
        },
      })
      useMarketplaceStore.setState({
        query: 'figma',
        communityPages: {
          [communityScopeKey({ q: 'figma' })]: {
            signedIn: true,
            items: [matchedItem],
            yours: [],
            next: 'cursor-2',
            total: 2,
            loading: false,
            error: null,
            moreError: communityRawError,
            at: Date.now(),
          },
        },
      })
      const view3 = render(<MarketplacePage item={null} tab="all" />)
      await settle()
      const pagerErr = view3.container.querySelector('.mx-pager-error')
      expect(pagerErr).not.toBeNull()
      expect(pagerErr?.textContent).not.toContain('net::ERR_NAME_NOT_RESOLVED')
      const detailsBtn = pagerErr?.querySelector('button.k-mkt-details__toggle')
      expect(detailsBtn).not.toBeNull()
      if (detailsBtn) fireEvent.click(detailsBtn)
      expect(pagerErr?.textContent).toContain('net::ERR_NAME_NOT_RESOLVED')
    })

    it('keeps short offline searches pending instead of flashing nothing found during cold load and retry', async () => {
      const nothingFoundText = isZh ? '没有找到「ab」' : 'Nothing matches “ab”'
      const searchFailedTitle = isZh ? '搜索没有完成' : 'Couldn’t finish the search'

      // 1. Catalog off + short query: cold load and Retry while catalog request is pending must never flash Nothing found.
      let resolveCatalog: (cat: MarketCatalog) => void = () => {}
      const catMocks = setupMarketMocks({
        locale,
        catalogOff: true,
        catalog: { sections: [], fetchedAt: null, error: null },
        catalogHandler: async () =>
          new Promise<MarketCatalog>((resolve) => {
            resolveCatalog = resolve
          }),
        community: { signedIn: false, items: [], yours: [], next: null, error: null },
      })
      useMarketplaceStore.setState({ query: 'ab' })
      const view1 = render(<MarketplacePage item={null} tab="all" />)
      await settle()
      expect(view1.container.textContent).not.toContain(nothingFoundText)

      resolveCatalog({ sections: [], fetchedAt: null, error: catalogRawError })
      await settle()
      expect(screen.getByText(searchFailedTitle)).toBeTruthy()

      catMocks.catalogCalls.mockClear()
      fireEvent.click(screen.getByRole('button', { name: isZh ? '重试' : 'Retry' }))
      await settle()
      expect(catMocks.catalogCalls).toHaveBeenCalledTimes(1)
      expect(view1.container.textContent).not.toContain(nothingFoundText)

      resolveCatalog({ sections: [], fetchedAt: Date.now(), error: null })
      await settle()
      expect(view1.container.textContent).toContain(nothingFoundText)
      cleanup()

      // 2. Short query where skills failed (top-level error): Retry while skills request is pending never flashes Nothing found.
      let resolveSkills: (sk: MarketSkills) => void = () => {}
      let retrySkillsPending = false
      const skillsMocks = setupMarketMocks({
        locale,
        catalogOff: true,
        catalog: { sections: [], fetchedAt: Date.now(), error: null },
        community: { signedIn: false, items: [], yours: [], next: null, error: null },
        skillsHandler: async () => {
          if (!retrySkillsPending) {
            return {
              catalog: [],
              own: [],
              repositories: [],
              error: isZh
                ? '连不上 GitHub：net::ERR_NAME_NOT_RESOLVED'
                : 'Could not reach GitHub: net::ERR_NAME_NOT_RESOLVED',
            }
          }
          return new Promise<MarketSkills>((resolve) => {
            resolveSkills = resolve
          })
        },
      })
      useMarketplaceStore.setState({ query: 'ab' })
      const view2 = render(<MarketplacePage item={null} tab="all" />)
      await settle()
      expect(screen.getByText(searchFailedTitle)).toBeTruthy()

      retrySkillsPending = true
      skillsMocks.skillsCalls.mockClear()
      fireEvent.click(screen.getByRole('button', { name: isZh ? '重试' : 'Retry' }))
      await settle()
      expect(skillsMocks.skillsCalls).toHaveBeenCalledTimes(1)
      expect(view2.container.textContent).not.toContain(nothingFoundText)

      resolveSkills({ catalog: [], own: [], repositories: [], error: null })
      await settle()
      expect(view2.container.textContent).toContain(nothingFoundText)
    })

    it('folds WorkflowListing error details and keeps retrying pending without flashing missing', async () => {
      let resolveListingRetry: (entries: HostResult<'workflows.list'>) => void = () => {}
      let listingRetryPending = false
      setupMarketMocks({
        locale,
        catalog: { sections: [], fetchedAt: Date.now(), error: null },
        community: { signedIn: true, items: [], yours: [], next: null, error: null },
        workflowsHandler: async () => {
          if (!listingRetryPending) throw new Error('net::ERR_NAME_NOT_RESOLVED')
          return new Promise<HostResult<'workflows.list'>>((resolve) => {
            resolveListingRetry = resolve
          })
        },
      })
      const listingView = render(<WorkflowListing id="missing-wf" tab="workflow" back={() => {}} />)
      await settle()
      expect(screen.getByText(isZh ? '无法读取工作流' : 'Couldn’t read the workflows')).toBeTruthy()
      expect(listingView.container.textContent).not.toContain('net::ERR_NAME_NOT_RESOLVED')
      fireEvent.click(screen.getByRole('button', { name: isZh ? '详情' : 'Details' }))
      expect(listingView.container.textContent).toContain('net::ERR_NAME_NOT_RESOLVED')

      listingRetryPending = true
      fireEvent.click(screen.getByRole('button', { name: isZh ? '重试' : 'Retry' }))
      await settle()
      expect(listingView.container.textContent).not.toContain(
        isZh ? '找不到这个工作流' : 'This workflow isn’t here',
      )
      resolveListingRetry([])
      await settle()
      expect(screen.getByText(isZh ? '找不到这个工作流' : 'This workflow isn’t here')).toBeTruthy()
    })

    it('keeps WorkflowLaunchCard retrying pending without flashing unreadableHint', async () => {
      let resolveCardRetry: (entries: HostResult<'workflows.list'>) => void = () => {}
      let cardRetryPending = false
      setupMarketMocks({
        locale,
        catalog: { sections: [], fetchedAt: Date.now(), error: null },
        community: { signedIn: true, items: [], yours: [], next: null, error: null },
        workflowsHandler: async () => {
          if (!cardRetryPending) throw new Error('net::ERR_NAME_NOT_RESOLVED')
          return new Promise<HostResult<'workflows.list'>>((resolve) => {
            resolveCardRetry = resolve
          })
        },
      })
      useWorkflowChoice.setState({
        chosen: { '/repo': 'missing-wf' },
        modes: { '/repo': 'workflow' },
        selections: { '/repo': { kind: 'library', workflowId: 'missing-wf' } },
      })
      const cardView = render(
        <WorkflowLaunchCard hostId={null} projectPath="/repo" sessionPick={null} />,
      )
      await settle()
      const cardRetryBtn = screen.getByRole('button', { name: isZh ? '重试' : 'Retry' })
      cardRetryPending = true
      fireEvent.click(cardRetryBtn)
      await settle()
      expect(cardView.container.textContent).not.toContain(
        isZh ? '文件读不出来' : "Its file doesn't read",
      )
      resolveCardRetry([])
      await settle()
      expect(cardView.container.textContent).toContain(
        isZh ? '文件读不出来' : "Its file doesn't read",
      )
    })

    it('avoids stacked skeletons when community workflows loaded and avoids empty flash when retrying with local workflows', async () => {
      // 1. Community workflows loaded while local workflows are still pending: no stacked skeletons.
      let resolvePendingLocal: (entries: HostResult<'workflows.list'>) => void = () => {}
      const communityWorkflow = sampleCommunityItem('workflow', 'ship-release', 'Ship Release')
      setupMarketMocks({
        locale,
        catalog: { sections: [], fetchedAt: Date.now(), error: null },
        community: {
          signedIn: true,
          items: [communityWorkflow],
          yours: [],
          next: null,
          error: null,
        },
        workflowsHandler: async () =>
          new Promise<HostResult<'workflows.list'>>((resolve) => {
            resolvePendingLocal = resolve
          }),
      })
      const pendingWfView = render(<MarketplacePage item={null} tab="workflow" />)
      try {
        await settle()
        expect(pendingWfView.container.textContent).toContain('Ship Release')
        expect(pendingWfView.container.querySelectorAll('.mx-drow--skeleton')).toHaveLength(0)
      } finally {
        resolvePendingLocal([])
        await settle()
      }
      cleanup()

      // 2. Existing local non-community workflow + empty community catalog: retrying failed local load
      // must keep pending instead of flashing communityEmpty.
      let resolveLocalRetry: (entries: HostResult<'workflows.list'>) => void = () => {}
      const localOnly = sampleLocalWorkflow('own-wf', 'Own Workflow')
      const localRetryMocks = setupMarketMocks({
        locale,
        catalog: { sections: [], fetchedAt: Date.now(), error: null },
        community: { signedIn: true, items: [], yours: [], next: null, error: null },
        workflowsHandler: async () =>
          new Promise<HostResult<'workflows.list'>>((resolve) => {
            resolveLocalRetry = resolve
          }),
      })
      useWorkflowsStore.setState({
        byHost: {
          '': {
            entries: [localOnly],
            settings: null,
            loaded: true,
            loading: false,
            error: 'net::ERR_NAME_NOT_RESOLVED',
          },
        },
      })
      const localWfView = render(<MarketplacePage item={null} tab="workflow" />)
      await settle()
      const wfRetryBtn = screen.getByRole('button', { name: retryLabel })
      localRetryMocks.workflowsCalls.mockClear()
      fireEvent.click(wfRetryBtn)
      await settle()
      expect(localRetryMocks.workflowsCalls).toHaveBeenCalledTimes(1)
      expect(localWfView.container.textContent).not.toContain(
        isZh ? '这里还没有' : 'Nothing here yet',
      )
      resolveLocalRetry([localOnly])
      await settle()
    })

    it('places Published read-failed note below page header and hides noHandle when mine is null', async () => {
      const account = {
        email: 'user@example.com',
        name: 'Test User',
        publishing: true,
      }
      setupMarketMocks({
        locale,
        catalog: { sections: [], fetchedAt: Date.now(), error: null },
        community: { signedIn: true, items: [], yours: [], next: null, error: null },
        published: {
          account,
          mine: null,
          error: communityRawError,
          drafts: [],
          origins: {},
        },
      })
      const view = render(<YourListingsPage />)
      await settle()

      const head = view.container.querySelector('header.mkt-head')
      const notes = view.container.querySelector('.mkt-list .k-alert[role=status]')
      expect(head).not.toBeNull()
      expect(notes).not.toBeNull()
      if (!head || !notes) throw new Error('Expected Published header and read-failed note')
      expect(Boolean(head.compareDocumentPosition(notes) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(
        true,
      )
      expect(view.container.textContent).not.toContain(
        isZh ? '第一次发布时定发布者名' : 'You choose your publisher name at your first publish',
      )
    })
    it('labels the built-in appearance and switches installed filters by their counts', async () => {
      // The built-in appearance has a label, but never counts as an installation.
      setupMarketMocks({
        locale,
        catalog: { sections: [], fetchedAt: Date.now(), error: null },
        community: { signedIn: true, items: [], yours: [], next: null, error: null },
      })
      const themesView = render(<MarketplacePage item={null} tab="installed" subtab="themes" />)
      await settle()
      const inUseCard = themesView.container.querySelector('.mkt-use')
      expect(inUseCard?.querySelector(':scope > div:last-child > p')?.textContent).toBe(
        isZh ? '内置' : 'Built in',
      )
      expect(inUseCard?.querySelector('.mkt-tag')?.textContent).toBe(isZh ? '使用中' : 'In use')
      expect(chip(themesView.container, appearanceLabel).querySelector('small')?.textContent).toBe(
        '0',
      )
      cleanup()

      // A user-installed theme and MCP server count even when the plugin filter is empty.
      setupMarketMocks({
        locale,
        catalog: { sections: [], fetchedAt: Date.now(), error: null },
        community: { signedIn: true, items: [], yours: [], next: null, error: null },
      })
      useSettingsStore.setState((s) => ({
        settings: {
          ...s.settings,
          marketplace: {
            ...s.settings.marketplace,
            mcp: [
              {
                id: 'manual:demo',
                name: 'demo',
                title: 'Demo MCP',
                source: 'manual',
                version: null,
                spec: {
                  type: 'http',
                  transport: 'streamable-http',
                  url: 'https://example.com/mcp',
                  headers: [],
                },
                agents: 'all',
                on: true,
              },
            ],
          },
        },
      }))
      useThemesStore.setState((s) => ({
        state: {
          ...s.state,
          installed: [
            {
              id: 'sunset-theme',
              theme: { name: 'Sunset Theme' },
              ignored: [],
            },
          ],
          failed: null,
          failedPlugins: [],
        },
      }))
      openMarketplace({ tab: 'installed', subtab: 'plugins' })
      function InstalledHarness() {
        const subtab = useViewStore((st) =>
          st.main.kind === 'marketplace' ? (st.main.subtab ?? 'plugins') : 'plugins',
        )
        return <MarketplacePage item={null} tab="installed" subtab={subtab} />
      }
      const view = render(<InstalledHarness />)
      await settle()

      const mcp = chip(view.container, isZh ? 'MCP 服务器' : 'MCP servers')
      const themesJump = chip(view.container, appearanceLabel)
      expect(mcp.querySelector('small')?.textContent).toBe('1')
      expect(themesJump.querySelector('small')?.textContent).toBe('1')
      expect(themesJump.getAttribute('aria-pressed')).toBe('false')
      fireEvent.click(themesJump)
      await settle()
      expect(chip(view.container, appearanceLabel).getAttribute('aria-pressed')).toBe('true')
      expect(view.container.textContent).toContain('Sunset Theme')
    })
  },
)
