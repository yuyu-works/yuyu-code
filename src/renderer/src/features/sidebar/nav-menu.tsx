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
import { MarketplaceSignalMark } from './nav-ends'
import { customizeSidebar, hidePage, OPEN_PAGE, PAGE_ICON } from './sidebar-pages'

/** The desktop session row offers local import. Page rows can be hidden. */
export function NavMenu({
  row,
  page,
  tooltip,
}: {
  row: ReactElement
  page?: SidebarPage
  tooltip?: ReactNode
}) {
  const { t } = useTranslation('sidebar')
  const [importing, setImporting] = useState(false)
  return (
    <>
      <ContextMenu>
        {tooltip ? (
          <Tooltip>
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
            <ContextMenuItem onClick={() => hidePage(page)}>
              <MenuGlyph icon={ViewOffSlashIcon} />
              {t('nav.hidePage')}
            </ContextMenuItem>
          )}
          <ContextMenuItem onClick={() => customizeSidebar(page)}>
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
  labels,
  activePage,
  marketplaceSignal,
  onOpenMarketplace,
  onOpenChange,
  pluginPages = [],
  activePluginKey = null,
  pluginHostId = null,
}: {
  row: ReactElement
  pages: readonly SidebarPage[]
  labels: Record<SidebarPage, string>
  activePage: SidebarPage | null
  marketplaceSignal?: SidebarMarketplaceSignal
  onOpenMarketplace?: () => void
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
            key={page}
            data-sidebar-hidden-page={page}
            onClick={() =>
              page === 'marketplace' && onOpenMarketplace ? onOpenMarketplace() : OPEN_PAGE[page]()
            }
          >
            <MenuGlyph icon={PAGE_ICON[page]} />
            <span className="min-w-0 flex-1 truncate">{labels[page]}</span>
            {page === 'marketplace' && marketplaceSignal && (
              <MarketplaceSignalMark signal={marketplaceSignal} />
            )}
            {activePage === page && (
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
            <DropdownMenuItem onClick={() => customizeSidebar(pages[0])}>
              <MenuGlyph icon={SlidersHorizontalIcon} />
              {t('sidebar:nav.customize')}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
