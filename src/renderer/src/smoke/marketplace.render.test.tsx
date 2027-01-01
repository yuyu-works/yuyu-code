import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TEMPLATE_METHODS } from '@shared/market-template-calls'
import { newSession } from '@renderer/app/actions'
import { Root } from '@renderer/app/root'
import { hiddenMarketTab, KIND_ORDER, LISTED_AS } from '@renderer/features/marketplace/market-kinds'
import { computeMarketPagination } from '@renderer/features/marketplace/pagination-model'
import { applyLanguage } from '@renderer/lib/i18n'
import { useSettingsStore } from '@renderer/stores/settings'
import {
  MARKETPLACE_INSTALLED_TABS,
  openMarketplace,
  resolveMarketplaceRoute,
  setMarketplaceSubtab,
  useViewStore,
  type MarketplaceInstalledTabLink,
  type MarketplaceTabLink,
} from '@renderer/stores/view'
import { mountGuard, seedStores, settle } from './fixtures'

afterEach(() => cleanup())

const RAIL: MarketplaceTabLink[] = [
  'all',
  'mcp',
  'skills',
  'workflow',
  'plugins',
  'themes',
  'installed',
  'published',
]

// Links older versions and other pages still open: each must land in its new home.
const LEGACY: {
  tab: MarketplaceTabLink
  subtab?: MarketplaceInstalledTabLink
  item?: string
}[] = [
  { tab: 'cards' },
  { tab: 'updates' },
  { tab: 'builtin' },
  { tab: 'installed', subtab: 'overview' },
  { tab: 'installed', subtab: 'cards' },
  { tab: 'installed', subtab: 'mcp', item: 'builtin:kettu' },
  { tab: 'installed', subtab: 'commands' },
]

it('keeps the five catalog categories and does not resolve a template scope', () => {
  expect(KIND_ORDER).toEqual(['mcp', 'skills', 'workflow', 'plugins', 'themes'])
  expect(hiddenMarketTab('templates')).toBe(true)
  expect(LISTED_AS).not.toHaveProperty('templates')
  expect(resolveMarketplaceRoute('templates', undefined, 'skills')).toEqual({ tab: 'all' })
  expect(resolveMarketplaceRoute('installed', 'templates', 'skills')).toEqual({
    tab: 'installed',
    subtab: 'all',
  })
  expect(MARKETPLACE_INSTALLED_TABS).not.toContain('templates')
})

it('requests another cursor page only when the selected page needs it', () => {
  const input = {
    entries: ['a', 'b'],
    totalCount: 4,
    totalIsOpen: false,
    hasMorePages: true,
    loadingMore: false,
    moreError: null,
    pageSize: 2,
    localCount: 0,
    loadedCommunityCount: 2,
  }
  expect(computeMarketPagination({ ...input, rawPage: 1 })).toMatchObject({
    shown: ['a', 'b'],
    needsMore: false,
  })
  expect(computeMarketPagination({ ...input, rawPage: 2 })).toMatchObject({
    shown: [],
    needsMore: true,
    neededCommunity: 4,
  })
})

describe.each(['en', 'zh-CN'] as const)('Marketplace mounts every page (%s)', (locale) => {
  it('opens each rail entry, Installed tab and old link without a crash', async () => {
    applyLanguage(locale)
    seedStores()
    useSettingsStore.setState((s) => ({
      settings: { ...s.settings, onboarding: { ...s.settings.onboarding, done: true } },
    }))
    newSession()

    const guard = mountGuard()
    const methods = new Set<string>()
    const agents = window.kettu.agents
    const request = new Proxy(agents.request, {
      apply(target, self, args) {
        methods.add(String(args[0]))
        return Reflect.apply(target, self, args)
      },
    })
    Object.assign(window.kettu, {
      agents: new Proxy(agents, {
        get: (target, key) => (key === 'request' ? request : Reflect.get(target, key)),
      }),
    })
    try {
      render(<Root />, guard.rootOptions)
      await settle()
      for (const tab of RAIL) {
        act(() => openMarketplace({ tab }))
        await settle()
        guard.expectNoCrash(`Marketplace › ${tab}`)
      }
      act(() => openMarketplace({ tab: 'installed' }))
      for (const subtab of MARKETPLACE_INSTALLED_TABS) {
        act(() => setMarketplaceSubtab(subtab))
        await settle()
        guard.expectNoCrash(`Marketplace › Installed › ${subtab}`)
      }
      for (const link of LEGACY) {
        act(() => openMarketplace(link))
        await settle()
        guard.expectNoCrash(`Marketplace › ${link.tab}${link.subtab ? ` › ${link.subtab}` : ''}`)
      }

      // Leaving Marketplace for another view and returning must preserve the exact Installed subtab.
      act(() => openMarketplace({ tab: 'installed', subtab: 'skills' }))
      await settle()
      act(() => newSession())
      await settle()
      act(() => openMarketplace())
      await settle()
      expect(useViewStore.getState().main).toMatchObject({
        kind: 'marketplace',
        tab: 'installed',
        subtab: 'skills',
      })

      // Selecting the active navigation item returns to the catalog home.
      act(() => openMarketplace())
      await settle()
      expect(useViewStore.getState().main).toEqual({ kind: 'marketplace' })
      for (const route of [
        { tab: 'templates', item: 'disabled' },
        { tab: 'installed', subtab: 'templates', item: 'disabled' },
      ] as const) {
        act(() => openMarketplace(route))
        await settle()
        expect(useViewStore.getState().main).not.toHaveProperty('item')
        expect(useViewStore.getState().main).toEqual(
          route.tab === 'installed'
            ? { kind: 'marketplace', tab: 'installed', subtab: 'all' }
            : { kind: 'marketplace' },
        )
      }
      expect(methods.size).toBeGreaterThan(0)
      expect(TEMPLATE_METHODS.filter((method) => methods.has(method))).toEqual([])
    } finally {
      Object.assign(window.kettu, { agents })
      guard.restore()
    }
  })
})
