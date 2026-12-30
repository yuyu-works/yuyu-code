import { useState, type ReactElement, type ReactNode } from 'react'
import {
  Download04Icon,
  SlidersHorizontalIcon,
  Tick02Icon,
  ViewIcon,
  ViewOffSlashIcon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { SidebarPage } from '@shared/settings'
import type { SidebarMarketplaceSignal } from '@shared/marketplace-updates'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@renderer/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { Glyph, MenuGlyph } from '@renderer/features/shell/glyph'
import type { PluginPageEntry } from '@renderer/features/plugin-pages/entries'
import { PluginSidebarOrigin } from '@renderer/features/plugin-pages/origin-badge'
import { PAGE_ICONS } from '@renderer/features/plugin-pages/page-icons'
import { showPluginEntry } from '@renderer/features/plugin-pages/sidebar-prefs'
import { openPluginPageView } from '@renderer/stores/view'
import { isWeb } from '@renderer/lib/platform'
import { ImportLocalDialog } from './import-local'
import { drawnKey } from '@renderer/features/theme-components/hooks'
import type { SidebarPageEntry } from '@renderer/features/slots/sidebar-slot'
import { PluginHomeItem } from '@renderer/features/slots/slot-menu'
import { MarketplaceSignalMark } from './nav-ends'
import { customizeSidebar, hidePage } from './sidebar-pages'

/** The desktop session row offers local import. Page rows can be hidden. */
export function NavMenu({
  row,
  page,
  tooltip,
}: {
  row: ReactElement
  page?: SidebarPageEntry
  tooltip?: ReactNode
}) {
  const { t } = useTranslation('sidebar')
  const [importing, setImporting] = useState(false)
  return (
    <>
      <ContextMenu>
        {tooltip ? (
          <Tooltip key={drawnKey(row)}>
            <TooltipTrigger render={<ContextMenuTrigger render={row} />} delay={700} />
            <TooltipContent side="right">{tooltip}</TooltipContent>
          </Tooltip>
        ) : (
          <ContextMenuTrigger render={row} />
        )}
        <ContextMenuContent>
          {!page && !isWeb && (
            <ContextMenuItem onClick={() => setImporting(true)}>
              <MenuGlyph icon={Download04Icon} />
              {t('import.local.menu')}
            </ContextMenuItem>
          )}
          {page && (
            <ContextMenuItem onClick={() => hidePage(page.key)}>
              <MenuGlyph icon={ViewOffSlashIcon} />
              {t('nav.hidePage')}
            </ContextMenuItem>
          )}
          {page?.plugin && <PluginHomeItem plugin={page.plugin} />}
          <ContextMenuItem onClick={() => customizeSidebar(page?.key)}>
            <MenuGlyph icon={SlidersHorizontalIcon} />
            {t('nav.customize')}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      {importing && <ImportLocalDialog onClose={() => setImporting(false)} />}
    </>
  )
}

/**
 * Restrained "More" overflow popover listing pages hidden via `appearance.sidebarHidden` for
 * temporary access without changing the user's hidden settings.
 */
export function HiddenPagesMenu({
  row,
  pages,
  activePage,
  marketplaceSignal,
  onOpen,
  onOpenChange,
  pluginPages = [],
  activePluginKey = null,
  pluginHostId = null,
}: {
  row: ReactElement
  pages: readonly SidebarPageEntry[]
  activePage: SidebarPage | null
  marketplaceSignal?: SidebarMarketplaceSignal
  onOpen: (page: SidebarPageEntry) => void
  onOpenChange?: (open: boolean) => void
  pluginPages?: readonly PluginPageEntry[]
  activePluginKey?: string | null
  pluginHostId?: string | null
}) {
  const { t } = useTranslation(['sidebar', 'plugin-pages'])
  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger render={row} />
      <DropdownMenuContent side="right" align="start" sideOffset={6} className="min-w-48">
        {pages.map((page) => (
          <DropdownMenuItem
            key={page.key}
            data-sidebar-hidden-page={page.key}
            onClick={() => onOpen(page)}
          >
            <MenuGlyph icon={page.icon} />
            <span className="min-w-0 flex-1 truncate" title={page.title ?? page.label}>
              {page.title ?? page.label}
            </span>
            {page.key === 'marketplace' && marketplaceSignal && (
              <MarketplaceSignalMark signal={marketplaceSignal} />
            )}
            {activePage === page.key && (
              <Glyph icon={Tick02Icon} size={14} className="ml-auto opacity-70" />
            )}
          </DropdownMenuItem>
        ))}
        {pages.length > 0 && pluginPages.length > 0 && <DropdownMenuSeparator />}
        {pluginPages.map((entry) => (
          <div key={entry.key} className="kpp-more-row">
            <DropdownMenuItem
              data-sidebar-hidden-plugin={entry.key}
              className="kpp-more-row__open"
              onClick={() =>
                openPluginPageView({
                  hostId: pluginHostId,
                  pluginId: entry.pluginId,
                  pageId: entry.pageId,
                })
              }
            >
              <MenuGlyph icon={PAGE_ICONS[entry.icon]} />
              <span className="kpp-more-row__text">
                <span className="kpp-more-row__label">{entry.label}</span>
                <PluginSidebarOrigin surface={entry.surface} entryLabel={entry.label} />
              </span>
              {activePluginKey === entry.key && (
                <Glyph icon={Tick02Icon} size={14} className="ml-auto shrink-0 opacity-70" />
              )}
            </DropdownMenuItem>
            <button
              type="button"
              className="kpp-more-row__show"
              aria-label={t('plugin-pages:sidebar.showEntry', { name: entry.label })}
              title={t('plugin-pages:sidebar.showEntry', { name: entry.label })}
              onClick={(event) => {
                event.stopPropagation()
                showPluginEntry(pluginHostId, entry.key)
              }}
            >
              <Glyph icon={ViewIcon} size={14} />
            </button>
          </div>
        ))}
        {pages.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => customizeSidebar(pages[0]?.key)}>
              <MenuGlyph icon={SlidersHorizontalIcon} />
              {t('sidebar:nav.customize')}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
