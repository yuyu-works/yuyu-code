import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { PluginSlotDecl } from '@shared/plugin-slots'
import { useSidebarPages, type SidebarPageEntry } from '@renderer/features/slots/sidebar-slot'
import { applyLanguage } from '@renderer/lib/i18n'
import {
  usePluginSurfacesStore,
  type PluginSlotSource,
  type PluginSurface,
} from '@renderer/stores/plugin-surfaces'
import { seedStores, settle } from './fixtures'

function makeSource(
  pluginId: string,
  pluginTitle: string,
  pluginTitles: Record<string, string>,
  id: string,
  title: Record<string, string>,
): PluginSlotSource {
  const decl: PluginSlotDecl = {
    slot: 'sidebar.page',
    id,
    title,
    view: 'v1',
  }
  const plugin: PluginSurface = {
    pluginId,
    name: pluginId,
    title: pluginTitle,
    titles: pluginTitles,
    icon: null,
    revision: '1',
    views: [{ id: 'v1', kind: 'list', title: { en: 'View' } }],
    panes: [],
    actions: [],
    missing: [],
  }
  return { decl, plugin, offered: false }
}

beforeEach(async () => {
  await applyLanguage('en')
  seedStores()
  await settle()
})

afterEach(() => {
  cleanup()
  usePluginSurfacesStore.setState({ byHost: {} })
})

describe('useSidebarPages name guard', () => {
  it('filters out sidebar.page entries with impersonating labels or plugin titles and disambiguates duplicates', async () => {
    const sources: PluginSlotSource[] = [
      makeSource('p-bad-en', 'Good Plugin', {}, 'settings', { en: 'Settings' }),
      makeSource('p-bad-zh', 'Good Plugin', {}, 'zh-settings', { en: '设置' }),
      makeSource('p-bad-app', 'Good Plugin', {}, 'app', { en: 'Yuyu Code' }),
      makeSource('p-bad-own', 'Good Plugin', {}, 'own', { en: 'Overview' }),
      makeSource('p-bad-maker', 'Yuyu Code', {}, 'clean', { en: 'Clean Label' }),
      makeSource('p-bad-maker-loc', 'Clean', { 'zh-CN': '设置' }, 'clean2', { en: 'Also Clean' }),
      makeSource('p-good-1', 'Alpha', {}, 'board', { en: 'Board' }),
      makeSource('p-good-2', 'Beta', {}, 'board', { en: 'Board' }),
    ]

    usePluginSurfacesStore.setState({
      byHost: {
        '': {
          plugins: sources.map((s) => s.plugin),
          pages: [],
          settings: [],
          installed: sources.map((s) => s.plugin.pluginId),
          names: {},
          slots: { 'sidebar.page': sources },
          loaded: true,
        },
      },
    })

    let pages: SidebarPageEntry[] = []
    function Probe() {
      pages = useSidebarPages()
      return null
    }
    render(<Probe />)
    await settle()

    const pluginPages = pages.filter((page) => page.plugin !== null)
    expect(pluginPages.map((page) => page.label)).toEqual(['Board', 'Board · Beta'])
  })
})
