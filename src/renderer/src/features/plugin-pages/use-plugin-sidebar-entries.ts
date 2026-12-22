import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { usePluginSurfaces } from '@renderer/stores/plugin-surfaces'
import { useViewStore, type MainView } from '@renderer/stores/view'
import { useWindowHosts } from '@renderer/stores/window-host'
import { pageEntries, type PluginPageEntry } from './entries'
import { orderEntries, usePluginSidebarPrefs } from './sidebar-prefs'

type ActivePluginPage = Pick<
  Extract<MainView, { kind: 'plugin-page' }>,
  'hostId' | 'pluginId' | 'pageId' | 'returnTo'
>

/**
 * Resolves which sidebar entry should highlight for the active plugin page:
 * 1. Exact `pageId` match on the same plugin.
 * 2. For subpages, walk `returnTo` to keep the sidebar entry the user opened it from.
 * 3. Only when a plugin has a single entry declaring the page, highlight that entry.
 */
export function findActiveSidebarEntry(
  entries: readonly PluginPageEntry[],
  activeMain: ActivePluginPage | null,
): PluginPageEntry | undefined {
  if (!activeMain || activeMain.hostId !== null) return undefined
  const samePlugin = entries.filter((entry) => entry.pluginId === activeMain.pluginId)
  if (samePlugin.length === 0) return undefined
  const exact = samePlugin.find((entry) => entry.pageId === activeMain.pageId)
  if (exact) return exact
  let cursor = activeMain.returnTo
  while (cursor && cursor.kind === 'page') {
    const returnPageId = cursor.pageId
    const origin = samePlugin.find((entry) => entry.pageId === returnPageId)
    if (origin) return origin
    cursor = cursor.returnTo
  }
  if (
    samePlugin.length === 1 &&
    samePlugin[0]!.surface.pages.some((page) => page.id === activeMain.pageId)
  ) {
    return samePlugin[0]
  }
  return undefined
}

/**
 * Visible and hidden plugin sidebar entries for the current window host scope. Platform 2 desktop
 * pages run on this computer (`hostId: null`), so entries show whenever this computer is in scope.
 */
export function usePluginSidebarEntries(): {
  hostId: string | null
  visible: PluginPageEntry[]
  hidden: PluginPageEntry[]
  activeKey: string | null
} {
  const { t, i18n } = useTranslation(['sidebar', 'usage', 'remoteDesktop'])
  const windowHosts = useWindowHosts()
  const includesLocal = windowHosts.includes(null)
  const { pages } = usePluginSurfaces(null)
  const prefs = usePluginSidebarPrefs(null)
  const activeMain = useViewStore((s) =>
    s.main.kind === 'plugin-page' && !s.settings.open ? s.main : null,
  )

  const taken = useMemo(
    () =>
      new Set(
        [
          t('sidebar:nav.newSession'),
          t('sidebar:nav.more'),
          t('sidebar:nav.overview'),
          t('sidebar:nav.artifacts'),
          t('sidebar:nav.routines'),
          t('sidebar:nav.marketplace'),
          t('usage:nav.usage'),
          t('remoteDesktop:title'),
        ].map((label) => label.trim().toLowerCase()),
      ),
    [t],
  )

  return useMemo(() => {
    if (!includesLocal || pages.length === 0) {
      return { hostId: null, visible: [], hidden: [], activeKey: null }
    }
    const all = orderEntries(pageEntries(pages, i18n.language, taken), prefs.order)
    const hiddenSet = new Set(prefs.hidden)
    const visible: PluginPageEntry[] = []
    const hidden: PluginPageEntry[] = []
    for (const entry of all) {
      if (hiddenSet.has(entry.key)) hidden.push(entry)
      else visible.push(entry)
    }
    const activeEntry = findActiveSidebarEntry(all, activeMain)
    return {
      hostId: null,
      visible,
      hidden,
      activeKey: activeEntry?.key ?? null,
    }
  }, [includesLocal, pages, i18n.language, taken, prefs.order, prefs.hidden, activeMain])
}
