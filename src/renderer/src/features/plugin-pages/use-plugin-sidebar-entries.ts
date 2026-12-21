import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { usePluginSurfaces } from '@renderer/stores/plugin-surfaces'
import { useViewStore } from '@renderer/stores/view'
import { useWindowHosts } from '@renderer/stores/window-host'
import { pageEntries, type PluginPageEntry } from './entries'
import { orderEntries, usePluginSidebarPrefs } from './sidebar-prefs'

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
    const activeEntry =
      activeMain && activeMain.hostId === null
        ? all.find(
            (entry) =>
              entry.pluginId === activeMain.pluginId &&
              (entry.pageId === activeMain.pageId ||
                entry.surface.pages.some((p) => p.id === activeMain.pageId)),
          )
        : undefined
    return {
      hostId: null,
      visible,
      hidden,
      activeKey: activeEntry?.key ?? null,
    }
  }, [includesLocal, pages, i18n.language, taken, prefs.order, prefs.hidden, activeMain])
}
