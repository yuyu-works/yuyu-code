import { macPermissionGuide, type MacPermission } from '@shared/yuyu/mac-permissions'
import { currentLocale } from './i18n'

export function permissionGuide(permission: MacPermission, here: boolean) {
  return macPermissionGuide(permission, currentLocale(), here ? window.kettu.macVersion : undefined)
}

/** Keep the scope of access visible even when there is no setup left to do. */
export function permissionDescription(
  purpose: string,
  permission: MacPermission,
  granted: boolean,
  remote = false,
): string {
  if (granted) return purpose
  return [purpose, permissionGuide(permission, !remote).description].join(
    currentLocale() === 'zh-CN' ? '' : ' ',
  )
}
