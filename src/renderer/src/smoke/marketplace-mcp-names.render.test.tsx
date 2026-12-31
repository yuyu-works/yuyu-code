import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import type { McpDiscoveryRow } from '@shared/mcp-discovery'
import { applyLanguage } from '@renderer/lib/i18n'
import { queryProtectedOverlayLayers } from '@renderer/lib/protected-surface'
import { HostScopeContext, LOCAL_SCOPE } from '@renderer/stores/host-scope'
import { useFoundTools } from '@renderer/features/bots/bot-tools-found'
import { useServerForm } from '@renderer/features/marketplace/market-add-server'
import { McpImportDialog } from '@renderer/features/marketplace/mcp-review'
import { kettuId } from '@shared/market-community'
import type { MarketServer } from '@shared/marketplace'
import { Toaster } from '@renderer/components/ui/toast'
import { checkInstalledMcpUpdate } from '@renderer/features/marketplace/detail-update-check'
import { nameProblem } from '@renderer/features/marketplace/model'

const row: McpDiscoveryRow = {
  id: 'one',
  name: 'yuyu',
  spec: { type: 'stdio', command: 'example', args: [], env: [] },
  sources: [{ id: 'source', path: '', name: 'yuyu', keys: [], agentId: 'codex' }],
  existing: [],
  differentKeys: [],
  isNew: true,
  nameConflict: false,
}

afterEach(() => {
  cleanup()
  LOCAL_SCOPE.useMarketplaceStore.setState({ discovery: null })
})

it('reserves app names in the server form', () => {
  for (const name of [
    'kettu',
    'yuyu',
    'yuyu-code',
    'yuyu_code',
    'kettu_notes',
    'yuyu_x',
    'kettu_',
    'kettu_kettu_a',
    'kettu_yuyu',
  ]) {
    expect(nameProblem(name, [])).toBe('reserved')
  }
  expect(nameProblem('yuyu-2', [])).toBeNull()
})

for (const language of ['en', 'zh-CN'] as const) {
  it(`reserves the app name for manual additions in ${language}`, async () => {
    await applyLanguage(language)
    const form = renderHook(() => useServerForm({ onAdded() {}, onReview() {} }))
    act(() => form.result.current.name.set('yuyu_code'))
    expect(form.result.current.name.error).toBeTruthy()
    act(() => form.result.current.name.set('yuyu-tools'))
    expect(form.result.current.name.error).toBeNull()
  })

  it.each([false, true])(
    `reviews an import in ${language} with name conflict %s`,
    async (nameConflict) => {
      await applyLanguage(language)
      const discovery = { servers: [{ ...row, nameConflict }], errors: [], notice: null }
      render(<McpImportDialog discovery={discovery} target={row.id} close={() => {}} />)
      await waitFor(() => {
        const [dialog] = queryProtectedOverlayLayers('[role="dialog"]')
        expect(dialog?.querySelector('input[aria-invalid="true"]')).toBeTruthy()
        expect(dialog?.querySelector('button[type=submit]')?.hasAttribute('disabled')).toBe(true)
      })
    },
  )
}

it.each([
  ['yuyu', 'yuyu-2'],
  ['kettu_notes', 'notes'],
  ['yuyu_x', 'x'],
  ['kettu_', 'server'],
  ['kettu_kettu_a', 'a'],
  ['kettu_yuyu', 'yuyu-2'],
])('suggests a free name for %s in a bot import', { timeout: 2000 }, async (name, expected) => {
  const request = vi.fn().mockResolvedValue([])
  const scope = { ...LOCAL_SCOPE, request, forBot: { id: 'bot', name: 'Bot' } }
  LOCAL_SCOPE.useMarketplaceStore.setState({
    discovery: { servers: [{ ...row, name }], errors: [], notice: null },
  })
  const found = renderHook(() => useFoundTools('codex'), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <HostScopeContext.Provider value={scope}>{children}</HostScopeContext.Provider>
    ),
  })
  await found.result.current[0]!.add()
  expect(request).toHaveBeenCalledWith('market.importMcp', {
    choices: [{ id: row.id, name: expected, agents: [] }],
  })
})

it('uses the freshly loaded localized name in checkInstalledMcpUpdate toast', async () => {
  await applyLanguage('zh-CN')
  const listingId = 'abcdefgh23'
  LOCAL_SCOPE.useMarketplaceStore.setState({
    communityListings: {},
    communityPages: {},
    communityInstalled: null,
  })
  const prevLoadInstalled = LOCAL_SCOPE.useMarketplaceStore.getState().loadCommunityInstalled
  const prevLoadListing = LOCAL_SCOPE.useMarketplaceStore.getState().loadCommunityListing
  LOCAL_SCOPE.useMarketplaceStore.setState({
    loadCommunityInstalled: async () => {
      LOCAL_SCOPE.useMarketplaceStore.setState({
        communityInstalled: {
          plugins: [],
          standings: {
            [listingId]: { state: 'listed', current: '2.0.0', versions: ['1.0.0', '2.0.0'] },
          },
        },
      })
    },
    loadCommunityListing: async (id: string) => {
      LOCAL_SCOPE.useMarketplaceStore.setState((s) => ({
        communityListings: {
          ...s.communityListings,
          [id]: {
            listing: {
              state: 'listed',
              listing: {
                id,
                handle: 'community',
                slug: 'remote-notes',
                name: 'Raw English MCP',
                kind: 'mcp-server',
                description: 'Notes server',
                about: 'About',
                locales: {
                  'zh-CN': { title: '云端最新 MCP', description: '最新中文说明' },
                },
                visibility: 'public',
                official: false,
                version: '2.0.0',
                versions: ['1.0.0', '2.0.0'],
                installs: 12,
                updatedAt: '2026-12-20T00:00:00Z',
                mine: false,
              },
              server: null,
              bundle: null,
            },
            error: null,
          },
        },
      }))
    },
  })
  const view = render(<Toaster />)
  try {
    const server: MarketServer = {
      id: kettuId(listingId),
      source: 'kettu',
      name: 'internal-mcp-slug',
      title: 'internal-mcp-title',
      version: '1.0.0',
      spec: { type: 'stdio', command: 'node', args: [], env: [] },
      agents: 'all',
      on: true,
    }
    const outcome = await checkInstalledMcpUpdate({
      scope: LOCAL_SCOPE,
      server,
      cloudOff: false,
    })
    expect(outcome).toBe('update-available')
    await waitFor(() => {
      const text = document.querySelector('[data-kettu-slot="toast"]')?.textContent ?? ''
      expect(text).toContain('2.0.0')
      expect(text).toContain('云端最新 MCP')
      expect(text).not.toContain('internal-mcp-title')
    })
  } finally {
    LOCAL_SCOPE.useMarketplaceStore.setState({
      loadCommunityInstalled: prevLoadInstalled,
      loadCommunityListing: prevLoadListing,
      communityListings: {},
      communityInstalled: null,
    })
    view.unmount()
  }
})
