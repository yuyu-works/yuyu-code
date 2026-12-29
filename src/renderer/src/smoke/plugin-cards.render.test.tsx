// yuyu: Overview hosts plugin cards below its list again, so Marketplace lists the slot too.
// Neither the Inbox tab nor the standalone Inbox owns these cards.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pluginSlotKey } from '@shared/plugin-slot-key'
import { slotOffered, type PluginSlotDecl } from '@shared/plugin-slots'
import type { PluginPageContent } from '@shared/plugin-views'
import type { PluginContents } from '@shared/plugins'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import InboxPage from '@renderer/features/inbox/inbox-page'
import { contentsCan } from '@renderer/features/marketplace/plugin-can'
import OverviewPage from '@renderer/features/overview/overview-page'
import { useOverviewUiStore } from '@renderer/features/overview/overview-store'
import { applyLanguage, i18n } from '@renderer/lib/i18n'
import * as rpc from '@renderer/lib/host'
import {
  type HostSurfaces,
  type PluginSurface,
  usePluginSurfacesStore,
} from '@renderer/stores/plugin-surfaces'
import { useRoutinesStore } from '@renderer/stores/routines'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useSettingsStore } from '@renderer/stores/settings'
import { useTasksStore } from '@renderer/stores/tasks'
import { openOverview, THIS_COMPUTER, useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

function makePluginContents(slots: NonNullable<PluginContents['slots']>): PluginContents {
  return {
    name: 'legacy-card-plugin',
    title: 'Legacy Card',
    description: 'Legacy plugin with overview.card and usage.card slots',
    version: '1.0.0',
    author: null,
    homepage: null,
    repository: null,
    license: null,
    titles: {},
    descriptions: {},
    kettu: null,
    icon: null,
    skills: [],
    commands: [],
    roles: [],
    workflows: [],
    themes: [],
    templates: [],
    servers: [],
    views: [{ id: 'main', kind: 'list', title: { en: 'Summary' } }],
    permissions: [],
    events: [],
    tools: [],
    mentions: [],
    links: [],
    actions: [],
    slots,
    script: null,
    settings: [],
    hooks: false,
    warnings: [],
  }
}

function cardsFor(...names: string[]): HostSurfaces {
  const plugins: PluginSurface[] = names.map((name) => ({
    pluginId: name,
    name,
    title: name,
    titles: {},
    icon: null,
    revision: '1',
    views: [{ id: 'main', kind: 'list', title: { en: name } }],
    panes: [],
    actions: [],
    missing: [],
  }))
  return {
    plugins,
    pages: [],
    settings: [],
    installed: names,
    names: {},
    slots: {
      'overview.card': plugins.map((plugin) => ({
        decl: {
          slot: 'overview.card',
          id: 'card',
          title: { en: `${plugin.name} card` },
          view: 'main',
        },
        plugin,
        offered: false,
      })),
    },
    loaded: true,
  }
}

beforeEach(async () => {
  await applyLanguage('en')
  seedStores()
  useOverviewUiStore.getState().resetForTests()
  openOverview()
  usePluginSurfacesStore.setState({ byHost: { '': cardsFor('Legacy Overview') } })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useViewStore.setState({ hostFilter: null })
  useOverviewUiStore.getState().setTab('overview')
  usePluginSurfacesStore.setState(usePluginSurfacesStore.getInitialState())
})

async function showOverview() {
  render(
    <TooltipProvider>
      <OverviewPage />
    </TooltipProvider>,
  )
  await settle()
}

describe('overview.card plugin slot', () => {
  it.each([
    { filter: THIS_COMPUTER, expected: ['Both card'] },
    { filter: 'studio', expected: ['Both card', 'Far card'] },
    { filter: null, expected: ['Both card, This Mac', 'Both card, Studio', 'Far card'] },
  ])('shows the selected computers’ cards (filter=$filter)', async ({ filter, expected }) => {
    usePluginSurfacesStore.setState({
      byHost: { '': cardsFor('Both'), studio: cardsFor('Both', 'Far') },
    })
    useViewStore.setState({ hostFilter: filter })
    await showOverview()
    const cards = [...document.querySelectorAll('.k-slot-card')]
    expect(cards.map((card) => card.getAttribute('aria-label'))).toEqual(expected)
  })

  it('opens the opted-in todo-board cards view and sends its row action from Overview', async () => {
    // The Marketplace board offers its page of cards here as an alternative to its sidebar page.
    const title = { en: 'To-do', 'zh-CN': '待办' }
    const decl: PluginSlotDecl = {
      slot: 'overview.card',
      id: 'overview',
      title,
      icon: 'list',
      view: 'cards',
      of: 'board',
    }
    const local = cardsFor('p123456789abc')
    const plugin = local.plugins[0]!
    plugin.name = 'todo-board'
    plugin.title = 'To-do board'
    plugin.views = [
      { id: 'board', kind: 'custom', title, icon: 'list', fallback: 'cards', pane: true },
      { id: 'cards', kind: 'page', title, icon: 'list' },
    ]
    local.slots['overview.card'] = [{ decl, plugin, offered: slotOffered(decl, [decl]) }]
    usePluginSurfacesStore.setState({ byHost: { '': local } })
    const page: PluginPageContent = {
      kind: 'page',
      blocks: [
        {
          type: 'form',
          id: 'new',
          fields: [
            {
              type: 'text',
              key: 'title',
              label: 'New card',
              value: '',
              maxLength: 120,
              required: true,
            },
            {
              type: 'choice',
              key: 'column',
              label: 'Column',
              options: [
                { value: 'backlog', label: 'Backlog' },
                { value: 'todo', label: 'To do' },
              ],
              value: 'todo',
            },
          ],
          submit: { id: 'add', label: 'Add', primary: true },
        },
        {
          type: 'list',
          id: 'cards',
          groups: [{ id: 'todo', title: 'To do', end: '1' }],
          rows: [
            {
              id: 'ship',
              group: 'todo',
              title: 'Check release',
              subtitle: 'App · Verify package',
              badges: [{ text: 'review' }],
              actions: [{ id: 'to-doing', label: 'Start work' }],
            },
          ],
        },
      ],
    }
    const { hostAt } = rpc
    const request = vi.spyOn(rpc, 'hostAt').mockImplementation((hostId, method, params) => {
      if (method === 'plugins.viewData') return Promise.resolve({ ok: true, view: page } as const)
      if (method === 'plugins.viewAction') return Promise.resolve({ ok: true } as const)
      return hostAt(hostId, method, params)
    })
    await showOverview()
    expect(document.querySelector('.k-slot-card')).toBeNull()
    const { settings } = useSettingsStore.getState()
    const { appearance } = settings
    const key = pluginSlotKey(plugin.pluginId, decl.id)
    try {
      act(() =>
        useSettingsStore.setState({
          settings: {
            ...settings,
            appearance: { ...appearance, pluginSlots: { ...appearance.pluginSlots, [key]: true } },
          },
        }),
      )
      await settle()
      const row = screen.getByText('Check release')
      const card = screen.getByRole('region', { name: 'To-do' })
      const target = {
        pluginId: plugin.pluginId,
        viewId: 'cards',
        about: { kind: 'card', entry: 'overview' },
      }
      expect(request).toHaveBeenCalledWith(
        null,
        'plugins.viewData',
        expect.objectContaining(target),
      )
      expect(card.contains(row)).toBe(true)
      expect(card.textContent).toContain('To do')
      expect(card.textContent).toContain('App · Verify package')
      expect(card.textContent).toContain('review')
      fireEvent.click(row)
      await settle()
      expect(request).toHaveBeenCalledWith(
        null,
        'plugins.viewAction',
        expect.objectContaining({ ...target, action: 'to-doing', block: 'cards', row: 'ship' }),
      )
      fireEvent.change(screen.getByRole('textbox', { name: /New card/ }), {
        target: { value: 'Write notes' },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Add' }))
      await settle()
      expect(request).toHaveBeenCalledWith(
        null,
        'plugins.viewAction',
        expect.objectContaining({
          ...target,
          action: 'add',
          block: 'new',
          values: { title: 'Write notes', column: 'todo' },
        }),
      )
    } finally {
      act(() => useSettingsStore.setState({ settings }))
    }
  })

  it('shows the card after all Overview rows and hides it on the Inbox tab', async () => {
    await showOverview()
    const list = document.querySelector('.k-ov-list')!
    const entries = [...list.querySelectorAll('[data-overview-row], .k-slot-card')]
    expect(list.querySelector('[data-overview-row]')).toBeTruthy()
    expect(entries.at(-1)).toBe(screen.getByRole('region', { name: 'Legacy Overview card' }))

    fireEvent.click(screen.getByRole('tab', { name: /Inbox/ }))
    await settle()
    expect(document.querySelector('[data-kettu-region="overview-inbox"]')).toBeTruthy()
    expect(document.querySelector('.k-slot-card')).toBeNull()
  })

  it('shows the card on an empty Overview and leaves no block after removal', async () => {
    useSessionsStore.getState().setAll([])
    useTasksStore.setState({ summaries: {}, views: {}, hosts: {} })
    useRoutinesStore.setState({ byId: {}, order: [] })
    await showOverview()
    const empty = '[data-kettu-region="overview-empty"]'
    expect(document.querySelector(empty)).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Legacy Overview card' })).toBeTruthy()

    act(() => {
      const local = usePluginSurfacesStore.getState().byHost['']!
      usePluginSurfacesStore.setState({
        byHost: { '': { ...local, plugins: [], installed: [], slots: {} } },
      })
    })
    expect(document.querySelector('.k-slot-cards')).toBeNull()
    expect(document.querySelector(`${empty} ~ :not([aria-hidden="true"])`)).toBeNull()
  })

  it('loads cleanly with Inbox without crashing or rendering a slot card', async () => {
    render(
      <TooltipProvider>
        <InboxPage />
      </TooltipProvider>,
    )
    await settle()

    expect(document.querySelector('[data-kettu-region="overview"]')).toBeTruthy()
    expect(document.querySelector('.k-slot-card')).toBeNull()
  })

  it('lists overview.card and usage.card in Marketplace summaries', () => {
    const t = i18n.getFixedT('en', 'marketplace')
    const contents = makePluginContents([
      {
        slot: 'overview.card',
        id: 'old-card',
        title: { en: 'Old Overview Card' },
        view: 'main',
      },
      {
        slot: 'usage.card',
        id: 'usage-card',
        title: { en: 'Quota Breakdown' },
        view: 'main',
      },
    ])

    const lines = contentsCan(t, contents)
    expect(lines.some((line) => line.key === 'slot:overview.card')).toBe(true)
    expect(lines.some((line) => line.key === 'slot:usage.card')).toBe(true)
  })
})
