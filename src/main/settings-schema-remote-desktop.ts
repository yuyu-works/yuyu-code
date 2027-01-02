import { PRIVACY_LOOKS, REMOTE_DESKTOP_QUALITIES } from '@shared/remote-desktop'

type Check = (value: unknown, path: string) => string | null

/** Require a platform patch. Invalid individual entries are discarded by the shared reader. */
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
  return null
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
