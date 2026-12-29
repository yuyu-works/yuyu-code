// yuyu: Overview hosts plugin cards below its list again, so Marketplace lists the slot too.
// Neither the Inbox tab nor the standalone Inbox owns these cards.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { PluginContents } from '@shared/plugins'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import InboxPage from '@renderer/features/inbox/inbox-page'
import { contentsCan } from '@renderer/features/marketplace/plugin-can'
import OverviewPage from '@renderer/features/overview/overview-page'
import { useOverviewUiStore } from '@renderer/features/overview/overview-store'
import { applyLanguage, i18n } from '@renderer/lib/i18n'
import { usePluginSurfacesStore } from '@renderer/stores/plugin-surfaces'
import { useRoutinesStore } from '@renderer/stores/routines'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'
import { openOverview } from '@renderer/stores/view'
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

beforeEach(async () => {
  await applyLanguage('en')
  seedStores()
  useOverviewUiStore.getState().resetForTests()
  openOverview()
  act(() =>
    usePluginSurfacesStore.setState({
      byHost: {
        '': {
          plugins: [
            {
              pluginId: 'legacy-card-plugin',
              name: 'Legacy Card',
              title: 'Legacy Card',
              titles: {},
              icon: null,
              revision: '1',
              views: [{ id: 'main', kind: 'list', title: { en: 'Legacy Card' } }],
              panes: [],
              actions: [],
              missing: [],
            },
          ],
          pages: [],
          settings: [],
          installed: ['legacy-card-plugin'],
          names: {},
          slots: {
            'overview.card': [
              {
                decl: {
                  slot: 'overview.card',
                  id: 'card',
                  title: { en: 'Legacy Overview Card' },
                  view: 'main',
                },
                plugin: {
                  pluginId: 'legacy-card-plugin',
                  name: 'Legacy Card',
                  title: 'Legacy Card',
                  titles: {},
                  icon: null,
                  revision: '1',
                  views: [{ id: 'main', kind: 'list', title: { en: 'Legacy Card' } }],
                  panes: [],
                  actions: [],
                  missing: [],
                },
                offered: false,
              },
            ],
          },
          loaded: true,
        },
      },
    }),
  )
})

afterEach(() => {
  cleanup()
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
  it('shows the card after all Overview rows and hides it on the Inbox tab', async () => {
    await showOverview()
    const list = document.querySelector('.k-ov-list')!
    const entries = [...list.querySelectorAll('[data-overview-row], .k-slot-card')]
    expect(list.querySelector('[data-overview-row]')).toBeTruthy()
    expect(entries.at(-1)).toBe(screen.getByRole('region', { name: 'Legacy Overview Card' }))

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
    expect(screen.getByRole('region', { name: 'Legacy Overview Card' })).toBeTruthy()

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
