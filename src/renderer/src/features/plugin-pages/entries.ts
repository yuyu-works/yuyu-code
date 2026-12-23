// Where a plugin's pages open from and who it comes from, as the sidebar and a page's header
// show them. A page or entry whose name passes for the app's own is left out here too, so one a
// host kept from before the check never reaches the sidebar.

import { useTranslation } from 'react-i18next'
import { entryNameProblem, isPageIcon, type PageIconName } from '@shared/plugin-pages'
import { pluginText, type PluginSource, type PluginTexts } from '@shared/plugins'
import { surfaceTitle } from '@renderer/features/plugin-views/plugin-text'
import { usePluginSurfacesStore, type PluginPagesSurface } from '@renderer/stores/plugin-surfaces'

export interface PluginPageEntry {
  /** Unique in the sidebar: the plugin's id and the entry's. */
  key: string
  pluginId: string
  pageId: string
  label: string
  icon: PageIconName
  surface: PluginPagesSurface
}

export function localText(texts: PluginTexts, locale: string): string {
  return pluginText(texts, Object.values(texts)[0] ?? '', locale)
}

/** The name a plugin's page shows in the language shown; null when it passes for the app's own. */
export function pageTitle(
  surface: PluginPagesSurface,
  pageId: string,
  locale: string,
  taken: ReadonlySet<string> = new Set(),
): string | null {
  const page = surface.pages.find((item) => item.id === pageId)
  if (!page) return null
  const title = localText(page.title, locale).trim()
  if (!title || entryNameProblem(title) || taken.has(title.toLowerCase())) return null
  return title
}

/**
 * The sidebar entries of a host's plugins, in the order the plugins were read. `taken` holds the
 * labels of the app's own rows in the language shown; an entry with one of them is left out.
 */
export function pageEntries(
  surfaces: readonly PluginPagesSurface[],
  locale: string,
  taken: ReadonlySet<string>,
): PluginPageEntry[] {
  const used = new Set(taken)
  const out: PluginPageEntry[] = []
  for (const surface of surfaces) {
    for (const entry of surface.sidebar) {
      const page = surface.pages.find((item) => item.id === entry.page)
      if (!page) continue
      const title = pageTitle(surface, page.id, locale, taken)
      if (!title) continue
      const label = entry.title ? localText(entry.title, locale).trim() : title
      if (!label || entryNameProblem(label) || taken.has(label.toLowerCase())) continue
      // Two plugins may name their pages alike; the sidebar tells rows apart by their labels.
      const unique = used.has(label.toLowerCase())
        ? `${label} · ${localText(surface.titles, locale) || surface.title}`
        : label
      used.add(unique.toLowerCase())
      const icon = entry.icon ?? page.icon
      out.push({
        key: `${surface.pluginId}:${entry.id}`,
        pluginId: surface.pluginId,
        pageId: page.id,
        label: unique,
        icon: isPageIcon(icon) ? icon : 'file',
        surface,
      })
    }
  }
  return out
}

export type PluginSourceKind = 'market' | 'github' | 'local'

export function sourceKind(surface: Pick<PluginPagesSurface, 'source'>): PluginSourceKind {
  return surface.source.kind === 'kettu'
    ? 'market'
    : surface.source.kind === 'github'
      ? 'github'
      : 'local'
}

export function formatPluginSource(
  source: PluginSource,
  origin: string | null | undefined,
  labels: {
    market: string
    marketBy(publisher: string): string
    github: string
    local: string
    localFull: string
  },
): { short: string; full: string } {
  if (source.kind === 'kettu') {
    const publisher = /^@([^/]+)\//.exec(origin ?? '')?.[1]
    return {
      short: labels.market,
      full: publisher ? labels.marketBy(publisher) : labels.market,
    }
  }
  if (source.kind === 'github') {
    const parts = URL.parse(source.url)?.pathname.split('/').filter(Boolean) ?? []
    const repo = parts.slice(0, 2).join('/')
    return { short: labels.github, full: repo ? `GitHub · ${repo}` : labels.github }
  }
  return { short: labels.local, full: labels.localFull }
}

/** Who a plugin comes from, in a few words: never a folder's path, which stays in the tooltip. */
export function useSourceText(): (surface: Pick<PluginPagesSurface, 'source' | 'origin'>) => {
  short: string
  full: string
} {
  const { t } = useTranslation('plugin-pages')
  const labels = {
    market: t('source.market'),
    marketBy: (publisher: string) => t('source.marketBy', { publisher }),
    github: t('source.github'),
    local: t('source.local'),
    localFull: t('source.localFull'),
  }
  return (surface) => formatPluginSource(surface.source, surface.origin, labels)
}

/**
 * How the app's own windows name a plugin of this computer: as its page's header does, in the
 * language shown. The title the host gives stands in for a plugin without pages.
 */
export function usePluginLabel(
  pluginId: string | undefined,
): (title: string, source: PluginSource) => { name: string; source: string } {
  const { i18n } = useTranslation()
  const sourceText = useSourceText()
  const surface = usePluginSurfacesStore((state) =>
    state.byHost['']?.pages.find((item) => item.pluginId === pluginId),
  )
  return (title, source) => ({
    name: surface ? surfaceTitle(surface, i18n.language) : title,
    source: sourceText({ source, origin: surface?.origin ?? null }).full,
  })
}
