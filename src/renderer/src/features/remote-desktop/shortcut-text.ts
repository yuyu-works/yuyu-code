import type { TFunction } from 'i18next'
import {
  shortcutKey,
  shortcutSymbol,
  type RemoteDesktopShortcut,
  type ShortcutOS,
} from '@shared/remote-desktop-shortcuts'
export function shortcutText(
  item: RemoteDesktopShortcut,
  os: ShortcutOS,
  t: TFunction<'remoteDesktop'>,
) {
  const key = shortcutKey(item, os)
  const symbol = shortcutSymbol(key, os, t('shortcuts.space'))
  const name = item.key ? item.name : t(`shortcuts.${item.id}`)
  return { name, key, symbol }
}
