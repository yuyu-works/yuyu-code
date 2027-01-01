import { useTranslation } from 'react-i18next'
import { isWindows } from '@renderer/lib/platform'
import {
  MAX_SHORTCUTS,
  desktopMenuShortcuts,
  shortcutGroups,
  type ShortcutKey,
} from '@shared/remote-desktop-shortcuts'
import { shortcutText } from './shortcut-text'
import {
  DropdownMenuCheckboxItem,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
} from '@renderer/components/ui/dropdown-menu'
import { Skeleton } from '@renderer/components/ui/skeleton'
import { needsLiteralControl } from '@renderer/stores/remote-desktop-shortcut-input'
import type { useShortcutSettings } from './shortcut-settings'

export function ShortcutMenuItems({
  settings,
  host,
  literal,
  canCapture,
  capture,
  toggle,
  send,
  edit,
}: {
  settings: ReturnType<typeof useShortcutSettings>
  host: string
  literal: boolean
  canCapture: boolean
  capture: boolean
  toggle(pointer: boolean): void
  send?: (key: ShortcutKey) => void
  edit?: (create: boolean) => void
}) {
  const { t } = useTranslation('remoteDesktop')
  const { t: common } = useTranslation('common')
  const { os, items, error, reload } = settings
  const groups = os && items && shortcutGroups(items, os)
  const full = !!groups && groups.hand.length + groups.others.length >= MAX_SHORTCUTS
  return (
    <>
      <DropdownMenuCheckboxItem
        checked={capture}
        aria-label={t('viewer.captureShortcuts')}
        disabled={!canCapture}
        onCheckedChange={(_, { event }) =>
          toggle(event instanceof MouseEvent && event.detail !== 0)
        }
        closeOnClick
      >
        <span className="grid gap-0.5">
          <span>{t('viewer.captureShortcuts')}</span>
          <span className="text-small text-tertiary whitespace-normal">
            {t('shortcuts.captureHint', { keys: os === 'windows' && isWindows ? 'Ctrl+W' : '⌘W' })}
          </span>
        </span>
      </DropdownMenuCheckboxItem>
      <DropdownMenuSeparator />
      <DropdownMenuGroup>
        <DropdownMenuLabel>
          <span className="truncate">{t('shortcuts.sendTo', { host })}</span>
        </DropdownMenuLabel>
        {os && items ? (
          desktopMenuShortcuts(items, os).map((item) => {
            const { name, key, symbol } = shortcutText(item, os, t)
            const blocked = !literal && needsLiteralControl(os, key)
            return (
              <DropdownMenuItem
                key={item.id}
                disabled={!send || blocked}
                className={blocked ? 'flex-wrap gap-y-0.5' : undefined}
                onClick={() => !blocked && send?.(key)}
              >
                <span className="min-w-0 truncate" title={name ?? symbol}>
                  {name ?? symbol}
                </span>
                {name && (
                  <DropdownMenuShortcut className="max-w-2/3 shrink-0 pl-0 text-right break-all">
                    {symbol}
                  </DropdownMenuShortcut>
                )}
                {blocked && (
                  <span className="w-full text-small whitespace-normal">
                    {t('shortcuts.oldControl')}
                  </span>
                )}
              </DropdownMenuItem>
            )
          })
        ) : error === 'read' || !reload ? (
          <DropdownMenuItem closeOnClick={false} onClick={reload} disabled={!reload}>
            {t('shortcuts.loadError')}
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem disabled aria-label={common('loading')}>
            <Skeleton className="h-3 w-full" />
          </DropdownMenuItem>
        )}
      </DropdownMenuGroup>
      {edit && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={!items || full} onClick={() => edit(true)}>
            {t('shortcuts.addMenu')}
            {full && <DropdownMenuShortcut>{t('shortcuts.limit')}</DropdownMenuShortcut>}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!items} onClick={() => edit(false)}>
            {t('shortcuts.edit')}
          </DropdownMenuItem>
        </>
      )}
    </>
  )
}
