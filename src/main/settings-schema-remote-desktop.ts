import { PRIVACY_LOOKS, REMOTE_DESKTOP_QUALITIES } from '@shared/remote-desktop'
import { readRemoteDesktopShortcuts } from '@shared/remote-desktop-shortcuts'

type Check = (value: unknown, path: string) => string | null

/** Require a platform patch. Rejects non-empty lists whose entries are all invalid. */
const shortcutLists: Check = (value, path) => {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.entries(value).some(
      ([os, list]) => (os !== 'mac' && os !== 'windows') || !Array.isArray(list),
    )
  ) {
    return '"' + path + '" must contain only mac or windows shortcut lists'
  }
  for (const [os, list] of Object.entries(value) as ['mac' | 'windows', unknown[]][]) {
    if (list.length > 0 && (readRemoteDesktopShortcuts({ [os]: list })[os]?.length ?? 0) === 0) {
      return '"' + path + '.' + os + '" must contain at least one valid shortcut'
    }
  }
  return null
}

export const REMOTE_DESKTOP_SHORTCUTS_BACKUP = 'settings.remote-desktop-shortcuts.backup.json'

/** Whether an on-disk remoteDesktop.shortcuts value is malformed and would be dropped on save. */
export function isCorruptRemoteDesktopShortcuts(value: unknown): boolean {
  return value !== undefined && shortcutLists(value, 'remoteDesktop.shortcuts') !== null
}

export function remoteDesktopFields(
  isBoolean: Check,
  oneOf: (...values: readonly unknown[]) => Check,
) {
  return {
    enabled: isBoolean,
    defaultQuality: oneOf(...REMOTE_DESKTOP_QUALITIES),
    privacyScreen: isBoolean,
    privacyLook: oneOf(...PRIVACY_LOOKS),
    autoLockOnDisconnect: isBoolean,
    smartModifierMap: isBoolean,
    shareClipboard: isBoolean,
    shortcuts: shortcutLists,
  }
}
