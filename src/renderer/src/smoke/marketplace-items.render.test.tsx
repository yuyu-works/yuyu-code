import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MarketListing, PublishKind } from '@shared/market-publish'
import type { CatalogServer, CatalogSkill } from '@shared/marketplace'
import { Root } from '@renderer/app/root'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { emptyGetQueue } from '@shared/marketplace-get'
import * as notifications from '@renderer/components/ui/toast'
import { installServer, uninstallServer } from '@renderer/features/marketplace/actions'
import { UninstallDialog } from '@renderer/features/marketplace/dialogs'
import { checkInstalledMcpUpdate } from '@renderer/features/marketplace/detail-update-check'
import { ListedSkillPage } from '@renderer/features/marketplace/listed-skill'
import { McpProjectsChoice } from '@renderer/features/marketplace/mcp-server-tabs'
import { useSkillAsks } from '@renderer/features/marketplace/skill-get'
import { itemKey } from '@renderer/features/marketplace/model'
import { applyLanguage } from '@renderer/lib/i18n'
import { getProtectedOverlayRoots } from '@renderer/lib/protected-surface'
import { LOCAL_SCOPE } from '@renderer/stores/host-scope'
import {
  createMarketplaceStore,
  marketKeysChanged,
  useMarketplaceStore,
} from '@renderer/stores/marketplace'
import { useProjectsStore } from '@renderer/stores/projects'
import { useSettingsStore } from '@renderer/stores/settings'
import { openMarketplace } from '@renderer/stores/view'
import { mountGuard, seedStores, settle } from './fixtures'

afterEach(cleanup)

const SERVER: CatalogServer = {
  id: 'io.github.example/notes',
  title: 'Notes',
  publisher: 'Example',
  official: false,
  description: 'Reads and writes your notes.\n\nWorks with every agent.',
  version: '1.2.0',
  updated: '2026-12-01T00:00:00.000Z',
  repository: 'https://github.com/example/notes',
  website: 'https://example.com',
  brand: null,
  spec: {
    type: 'http',
    transport: 'streamable-http',
    url: 'https://notes.example.com/mcp',
    headers: [],
    oauth: { flow: 'browser' },
  },
}

const SKILL: CatalogSkill = {
  id: 'example/skills:frontend-design',
  name: 'frontend-design',
  description: 'Builds pages that do not look generic.',
  publisher: 'Example',
  official: false,
  repository: 'https://github.com/example/skills',
  path: 'frontend-design',
  version: '3f2a1c9e',
  license: 'Apache-2.0',
  allowedTools: [],
}

function listing(kind: PublishKind, id: string): MarketListing {
  return {
    id,
    handle: 'kettu-labs',
    slug: id,
    name: `Sample ${kind}`,
    kind,
    description: 'A sample listing for the render smoke test.',
    about: 'What it does, in the original language.',
    locales: { 'zh-CN': { title: '示例', description: '一个示例条目。', about: '它能做什么。' } },
    visibility: 'public',
    official: true,
    version: '1.0.0',
    versions: ['1.0.0'],
    installs: 81,
    homepage: 'https://example.com',
    source: { url: 'https://github.com/example/notes' },
    updatedAt: '2026-12-06T00:00:00.000Z',
    mine: false,
    ...(kind === 'theme'
      ? {
          theme: {
            modes: ['light', 'dark'] as ('light' | 'dark')[],
            preview: {},
            parts: ['colors' as const],
            contrast: {},
            css: false,
          },
        }
      : {}),
  }
}

const KINDS: readonly PublishKind[] = [
  'agent-plugin',
  'skill',
  'workflow',
  'mcp-server',
  'theme',
  'avatar-pack',
]

it('keeps the full project path on shortened MCP access rows', () => {
  seedStores()
  const path = useProjectsStore.getState().projects[0]!.path
  const { container } = render(
    <TooltipProvider>
      <McpProjectsChoice
        server={{
          ...SERVER,
          source: 'registry',
          name: 'notes',
          agents: 'all',
          on: true,
          projects: { mode: 'only', paths: [path] },
        }}
      />
    </TooltipProvider>,
  )
  const row = container.querySelector('.k-mcp-project-list code')
  expect(row?.textContent).toMatch(/^~\//)
  expect(row?.getAttribute('title')).toBe(path)
})

describe.each(['en', 'zh-CN'] as const)('Marketplace item pages mount (%s)', (locale) => {
  it('opens every kind of item page without a crash', { timeout: 40_000 }, async () => {
    applyLanguage(locale)
    seedStores()
    useSettingsStore.setState((s) => ({
      settings: { ...s.settings, onboarding: { ...s.settings.onboarding, done: true } },
    }))
    useMarketplaceStore.setState({
      catalog: { sections: [{ id: 'development', items: [SERVER] }], fetchedAt: 1, error: null },
      skills: { catalog: [SKILL], own: [], error: null },
      communityListings: Object.fromEntries(
        KINDS.map((kind) => [
          `smoke-${kind}`,
          {
            listing: {
              state: 'listed' as const,
              listing: listing(kind, `smoke-${kind}`),
              server: kind === 'mcp-server' ? SERVER : null,
              bundle: null,
            },
            error: null,
          },
        ]),
      ),
    })

    const guard = mountGuard()
    try {
      render(<Root />, guard.rootOptions)
      await settle()
      const items = [
        itemKey({ kind: 'mcp', id: SERVER.id }),
        itemKey({ kind: 'skill', id: SKILL.id }),
        ...KINDS.map((kind) => itemKey({ kind: 'community', id: `smoke-${kind}` })),
      ]
      for (const item of items) {
        act(() => openMarketplace({ item, tab: 'all' }))
        await settle()
        guard.expectNoCrash(`Marketplace › ${item}`)
      }
      act(() => openMarketplace({ tab: 'themes' }))
      await settle()
      guard.expectNoCrash('Marketplace › Appearance')
    } finally {
      guard.restore()
    }
  })
})

it('uses the localized community skill title when queueing SkillSheet confirmation', async () => {
  applyLanguage('zh-CN')
  seedStores()
  useSkillAsks.setState({ queue: emptyGetQueue() })
  const communitySkill: MarketListing = {
    ...listing('skill', 'comm-skill-1'),
    official: false,
  }
  const view = render(
    <TooltipProvider>
      <ListedSkillPage
        listing={communitySkill}
        server={null}
        bundle={null}
        icon={null}
        tab="skills"
        back={{ label: 'Back', onBack: () => {} }}
      />
    </TooltipProvider>,
  )
  await settle()
  fireEvent.click(screen.getByRole('button', { name: '安装' }))
  await settle()
  expect(useSkillAsks.getState().queue.entries[0]?.name).toBe('示例')
  useSkillAsks.setState({ queue: emptyGetQueue() })
  view.unmount()
})

it('marks local bundle installs on the wire and skips registry lookup', async () => {
  applyLanguage('en')
  seedStores()
  const server: CatalogServer = {
    ...SERVER,
    id: 'local-mcpb:notes-1234abcd',
    spec: { type: 'stdio', command: 'node', args: ['notes.js'], env: [] },
  }
  const settings = useSettingsStore.getState()
  const read = vi.fn().mockResolvedValue(settings.settings)
  vi.stubGlobal('kettu', { ...window.kettu, settings: { ...window.kettu?.settings, get: read } })
  const update = vi.spyOn(settings, 'update').mockResolvedValue(undefined)
  const market = useMarketplaceStore.getState()
  const catalog = vi.spyOn(market, 'loadCatalog').mockResolvedValue(undefined)
  const scope = { ...LOCAL_SCOPE, request: vi.fn().mockResolvedValue(undefined) }
  try {
    expect(await installServer(scope, server, 'all', {}, { silentToast: true })).toBe(true)
    const sent = update.mock.calls[0]![0].marketplace!.mcpEdit!.put![0]!
    expect(sent).toMatchObject({ id: server.id, source: 'registry' })
    const entry = { ...sent, source: 'manual' as const }
    const outcome = await checkInstalledMcpUpdate({ scope, server: entry, cloudOff: false })
    expect(outcome).toBe('not-marketplace')
    expect(catalog).not.toHaveBeenCalled()
    const existing = {
      ...entry,
      name: 'private-notes',
      on: false,
      agents: [],
      toolsOff: ['remove'],
      run: { idleMinutes: 20 },
      terminal: false,
    }
    read.mockResolvedValue({
      ...settings.settings,
      marketplace: { ...settings.settings.marketplace, mcp: [existing] },
    })
    const newer = { ...server, version: '2.0.0' }
    expect(await installServer(scope, newer, 'all', {}, { silentToast: true })).toBe(true)
    expect(update.mock.calls[1]![0].marketplace!.mcpEdit!.put).toEqual([
      { ...existing, source: 'registry', version: '2.0.0' },
    ])
    expect(await installServer(scope, server, 'all', {}, { silentToast: true })).toBe(true)
    expect(update).toHaveBeenCalledTimes(2)
    const write = vi.spyOn(useMarketplaceStore.getState(), 'setKeys').mockResolvedValue(undefined)
    try {
      await installServer(scope, server, 'all', { TOKEN: 'test' }, { silentToast: true })
      expect(write).toHaveBeenCalledWith(expect.objectContaining({ target: expect.any(String) }))
    } finally {
      write.mockRestore()
    }
    read.mockResolvedValue(settings.settings)
    const refusal = '"marketplace.mcpEdit.put[0].id" must be manual: and a UUID'
    update.mockRejectedValueOnce(new Error(refusal))
    const options = { silentError: true, onError: vi.fn() }
    expect(await installServer(scope, server, 'all', {}, options)).toBe(false)
    expect(options.onError).toHaveBeenCalledWith(expect.stringMatching(/update/i))
  } finally {
    vi.unstubAllGlobals()
    update.mockRestore()
    catalog.mockRestore()
  }
})

it('discards stale key names when an event refresh fails and retries on the next event', async () => {
  const request = vi.fn().mockResolvedValue({})
  const store = createMarketplaceStore(request, vi.fn())
  request.mockResolvedValueOnce({ notes: ['TOKEN'] })
  await store.getState().loadKeys()
  expect(store.getState().keys).toEqual({ notes: ['TOKEN'] })
  request.mockRejectedValueOnce(new Error('offline'))
  marketKeysChanged(store)
  await vi.waitFor(() => expect(store.getState().keysError).toBe('offline'))
  expect(store.getState().keys).toBeNull()
  request.mockResolvedValueOnce({ notes: [] })
  marketKeysChanged(store)
  await vi.waitFor(() => expect(store.getState().keys).toEqual({ notes: [] }))
})

it.each([true, false])('explains local uninstall before confirmation (keys: %s)', async (keys) => {
  applyLanguage('en')
  seedStores()
  const server = {
    ...SERVER,
    id: 'local-mcpb:notes',
    source: 'manual' as const,
    name: 'notes',
    on: true,
    agents: 'all' as const,
    spec: {
      type: 'stdio' as const,
      command: 'node',
      args: ['notes.js'],
      env: keys ? [{ name: 'TOKEN', input: true as const, required: true, secret: true }] : [],
    },
  }
  const { rerender } = render(
    <TooltipProvider>
      <UninstallDialog open server={server} onOpenChange={() => {}} />
    </TooltipProvider>,
  )
  await settle()
  const body = () =>
    [document, ...getProtectedOverlayRoots()]
      .find((root) => root.querySelector('.mkt-box__b'))
      ?.querySelector('.mkt-box__b')?.textContent
  expect(body()).toMatch(/original \.mcpb file/)
  expect(body()).not.toMatch(/undo|10 minutes/i)
  expect(body()?.includes('Its keys')).toBe(keys)
  rerender(
    <TooltipProvider>
      <UninstallDialog
        open
        server={{ ...server, id: SERVER.id, source: 'registry' }}
        onOpenChange={() => {}}
      />
    </TooltipProvider>,
  )
  await settle()
  expect(body()).toMatch(/undo it for 10 minutes/i)
  expect(body()?.includes('Undo within 10 minutes')).toBe(keys)
})

it('offers file reinstall instead of undo after removing a local bundle', async () => {
  applyLanguage('en')
  seedStores()
  const state = useSettingsStore.getState()
  const local = {
    ...SERVER,
    id: 'local-mcpb:notes',
    source: 'manual' as const,
    name: 'notes',
    on: true,
    agents: 'all' as const,
    spec: { type: 'stdio' as const, command: 'node', args: ['notes.js'], env: [] },
  }
  const registry = { ...local, id: SERVER.id, source: 'registry' as const }
  const update = vi.fn().mockResolvedValue(undefined)
  useSettingsStore.setState({
    settings: {
      ...state.settings,
      marketplace: { ...state.settings.marketplace, mcp: [local, registry] },
    },
    update,
  })
  const notice = vi.spyOn(notifications, 'toast').mockImplementation(() => {})
  try {
    await uninstallServer(LOCAL_SCOPE, local.id)
    expect(update).toHaveBeenCalledWith({ marketplace: { mcpEdit: { remove: [local.id] } } })
    expect(notice.mock.calls[0]![1]).toBeUndefined()
    expect(notice.mock.calls[0]![2]?.description).toMatch(/\.mcpb/)
    await uninstallServer(LOCAL_SCOPE, registry.id)
    expect(notice.mock.calls[1]![1]?.onClick).toBeTypeOf('function')
  } finally {
    useSettingsStore.setState(state)
    notice.mockRestore()
  }
})
