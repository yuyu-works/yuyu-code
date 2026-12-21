// Provenance badges that stay visible on sidebar entries, page headers and plugin dialogs so a
// plugin page can never pass for a built-in screen of the app.

import { Folder01Icon, GithubIcon, Store01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { PluginTile } from '@renderer/features/plugin-views/plugin-tile'
import { surfaceTitle } from '@renderer/features/plugin-views/plugin-text'
import { Glyph } from '@renderer/features/shell/glyph'
import type { PluginPagesSurface } from '@renderer/stores/plugin-surfaces'
import { sourceKind, useSourceText } from './entries'

const SOURCE_ICON = {
  market: Store01Icon,
  github: GithubIcon,
  local: Folder01Icon,
} as const

/** Fixed plugin name and source badge shown in a page header and ordinary plugin dialogs. */
export function PluginOriginPill({
  surface,
  compact,
}: {
  surface: PluginPagesSurface
  compact?: boolean
}) {
  const { i18n } = useTranslation('plugin-pages')
  const sourceText = useSourceText()
  const kind = sourceKind(surface)
  const { short, full } = sourceText(surface)
  const pluginName = surfaceTitle(surface, i18n.language)
  return (
    <span
      className="kpp-origin"
      data-kind={kind}
      data-compact={compact || undefined}
      title={`${pluginName} · ${full}`}
    >
      <PluginTile name={surface.name} icon={surface.icon} size={14} />
      <span className="kpp-origin__plugin">{pluginName}</span>
      <span className="kpp-origin__sep" aria-hidden>
        ·
      </span>
      <span className="kpp-origin__source">
        <Glyph icon={SOURCE_ICON[kind]} size={11} />
        <span>{compact ? short : full}</span>
      </span>
    </span>
  )
}

/** Compact source mark at the end of a sidebar entry, showing plugin name when it differs. */
export function PluginSidebarOrigin({
  surface,
  entryLabel,
}: {
  surface: PluginPagesSurface
  entryLabel: string
}) {
  const { i18n } = useTranslation('plugin-pages')
  const sourceText = useSourceText()
  const kind = sourceKind(surface)
  const { short, full } = sourceText(surface)
  const pluginName = surfaceTitle(surface, i18n.language)
  const sameName = pluginName.trim().toLowerCase() === entryLabel.trim().toLowerCase()
  return (
    <span className="kpp-side-origin" data-kind={kind} title={`${pluginName} · ${full}`}>
      {!sameName && <span className="kpp-side-origin__name">{pluginName}</span>}
      <span className="kpp-side-origin__tag">{short}</span>
    </span>
  )
}
