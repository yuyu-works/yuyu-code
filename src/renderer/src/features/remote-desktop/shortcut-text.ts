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
  // The desktop list spells Escape out, including in the Force Quit chord.
  const symbol = shortcutSymbol(key, os, t('shortcuts.space')).replace('⎋', 'Esc')
  const name = item.key ? item.name : t(`shortcuts.${item.id}`)
  return { name, key, symbol }
}
