import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import {
  shortcutKey,
  shortcutLabelKey,
  shortcutSymbol,
  type RemoteDesktopShortcut,
  type ShortcutKey,
  type ShortcutOS,
} from '@shared/remote-desktop-shortcuts'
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

export function shortcutText(
  item: RemoteDesktopShortcut,
  os: ShortcutOS,
  t: TFunction<'remoteDesktop'>,
) {
  const key = shortcutKey(item, os)
  const symbol = shortcutSymbol(key, os, t('shortcuts.space'))
  const name = item.key ? item.name : t(`shortcuts.${shortcutLabelKey(item.id, os)}`)
  return { name, key, symbol }
}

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
  toggle(): void
  send?: (key: ShortcutKey) => void
  edit(): void
}) {
  const { t } = useTranslation('remoteDesktop')
  const { t: common } = useTranslation('common')
  const { os, items, error, retry } = settings
  return (
    <>
      <DropdownMenuCheckboxItem
        checked={capture}
        disabled={!canCapture}
        onCheckedChange={toggle}
        closeOnClick
      >
        {t('viewer.captureShortcuts')}
      </DropdownMenuCheckboxItem>
      <DropdownMenuSeparator />
      <DropdownMenuGroup>
        <DropdownMenuLabel>
          <span className="truncate">{t('shortcuts.sendTo', { host })}</span>
        </DropdownMenuLabel>
        {os && items ? (
          items.map((item) => {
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
        ) : error || !os ? (
          <DropdownMenuItem closeOnClick={false} onClick={retry} disabled={!os}>
            {t('shortcuts.loadError')} {os && common('actions.retry')}
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem disabled aria-label={common('loading')}>
            <Skeleton className="h-3 w-full" />
          </DropdownMenuItem>
        )}
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuItem disabled={!items} onClick={edit}>
        {t('shortcuts.edit')}
      </DropdownMenuItem>
    </>
  )
}
