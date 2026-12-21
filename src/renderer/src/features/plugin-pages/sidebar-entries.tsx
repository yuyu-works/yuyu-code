// The left sidebar's "Plugins" group: rows for platform 2 plugins installed on this computer,
// matching the app's row height, active state, drag reorder and arrow-key navigation. Every row
// keeps its plugin name and source badge visible and can be hidden into the "More" menu.

import {
  ArrowDown01Icon,
  ArrowUp01Icon,
  Settings02Icon,
  ViewOffSlashIcon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@renderer/components/ui/context-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { openPluginPage } from '@renderer/features/marketplace/plugin-landing'
import { surfaceTitle } from '@renderer/features/plugin-views/plugin-text'
import { Glyph, MenuGlyph } from '@renderer/features/shell/glyph'
import { SortableGroup, SortableList } from '@renderer/features/sidebar/sortable-list'
import { openPluginPageView } from '@renderer/stores/view'
import { useSourceText } from './entries'
import { PluginSidebarOrigin } from './origin-badge'
import { PAGE_ICONS } from './page-icons'
import { hidePluginEntry, reorderPluginEntries } from './sidebar-prefs'
import { usePluginSidebarEntries } from './use-plugin-sidebar-entries'
import './plugin-pages.css'

/** The "Plugins" group rendered inside the left sidebar list. */
export function PluginSidebarGroup() {
  const { t, i18n } = useTranslation('plugin-pages')
  const sourceText = useSourceText()
  const { hostId, visible, activeKey } = usePluginSidebarEntries()

  if (visible.length === 0) return null

  const keys = visible.map((entry) => entry.key)
  const move = (from: number, to: number) => {
    if (from === to || from < 0 || to < 0 || from >= keys.length || to >= keys.length) return
    reorderPluginEntries(hostId, keys.toSpliced(from, 1).toSpliced(to, 0, keys[from]!))
  }

  return (
    <div className="ui-as-side__group kpp-side-group">
      <span data-kettu-slot="sidebar-group" className="ui-as-side__label">
        {t('sidebar.plugins')}
      </span>
      <SortableList onMove={move}>
        {visible.map((entry, index) => {
          const active = activeKey === entry.key
          const pluginName = surfaceTitle(entry.surface, i18n.language)
          const { full } = sourceText(entry.surface)
          return (
            <SortableGroup
              key={entry.key}
              id={entry.key}
              index={index}
              disabled={visible.length < 2}
            >
              {(handleRef) => (
                <ContextMenu>
                  <Tooltip>
                    <TooltipTrigger
                      delay={700}
                      render={
                        <ContextMenuTrigger
                          render={
                            <button
                              ref={handleRef}
                              type="button"
                              data-kettu-slot="sidebar-item"
                              data-sidebar-row=""
                              data-plugin-page-entry={entry.key}
                              className="ui-as-side__item kpp-side-item"
                              aria-current={active ? 'page' : undefined}
                              aria-label={`${entry.label} — ${pluginName} (${full})`}
                              onClick={() =>
                                openPluginPageView({
                                  hostId,
                                  pluginId: entry.pluginId,
                                  pageId: entry.pageId,
                                })
                              }
                            >
                              <Glyph icon={PAGE_ICONS[entry.icon]} size={16} />
                              <span className="kpp-side-item__body">
                                <span className="ui-as-side__text kpp-side-item__label">
                                  {entry.label}
                                </span>
                                <PluginSidebarOrigin
                                  surface={entry.surface}
                                  entryLabel={entry.label}
                                />
                              </span>
                            </button>
                          }
                        />
                      }
                    />
                    <TooltipContent side="right">
                      <span className="kpp-side-tip">
                        <b>{entry.label}</b>
                        <span>
                          {pluginName} · {full}
                        </span>
                      </span>
                    </TooltipContent>
                  </Tooltip>
                  <ContextMenuContent>
                    <ContextMenuGroup>
                      <ContextMenuLabel className="kpp-side-menu-origin">
                        {pluginName} · {full}
                      </ContextMenuLabel>
                    </ContextMenuGroup>
                    <ContextMenuSeparator />
                    {index > 0 && (
                      <ContextMenuItem onClick={() => move(index, index - 1)}>
                        <MenuGlyph icon={ArrowUp01Icon} />
                        {t('sidebar.moveUp')}
                      </ContextMenuItem>
                    )}
                    {index < visible.length - 1 && (
                      <ContextMenuItem onClick={() => move(index, index + 1)}>
                        <MenuGlyph icon={ArrowDown01Icon} />
                        {t('sidebar.moveDown')}
                      </ContextMenuItem>
                    )}
                    {visible.length > 1 && <ContextMenuSeparator />}
                    <ContextMenuItem onClick={() => hidePluginEntry(hostId, entry.key)}>
                      <MenuGlyph icon={ViewOffSlashIcon} />
                      {t('sidebar.hideInMore')}
                    </ContextMenuItem>
                    <ContextMenuItem
                      onClick={() => openPluginPage(entry.pluginId, { hostId, tab: 'installed' })}
                    >
                      <MenuGlyph icon={Settings02Icon} />
                      {t('header.manage')}
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              )}
            </SortableGroup>
          )
        })}
      </SortableList>
    </div>
  )
}
