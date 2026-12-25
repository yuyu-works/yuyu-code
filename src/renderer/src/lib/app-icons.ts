import inkSheetsUrl from '@renderer/assets/yuyu-icon-ink-sheets.svg'
import inkUrl from '@renderer/assets/yuyu-icon-ink.svg'
import orangeFlatUrl from '@renderer/assets/yuyu-icon-orange-flat.svg'
import origamiIndigoUrl from '@renderer/assets/yuyu-icon-origami-indigo.svg'
import origamiInkUrl from '@renderer/assets/yuyu-icon-origami-ink.svg'
import origamiYuyuUrl from '@renderer/assets/yuyu-icon-origami-yuyu.svg'
import origamiNightUrl from '@renderer/assets/yuyu-icon-origami-night.svg'
import origamiOrangeUrl from '@renderer/assets/yuyu-icon-origami-orange.svg'
import origamiPaperUrl from '@renderer/assets/yuyu-icon-origami-paper.svg'
import origamiRoseUrl from '@renderer/assets/yuyu-icon-origami-rose.svg'
import origamiSageUrl from '@renderer/assets/yuyu-icon-origami-sage.svg'
import origamiWarmUrl from '@renderer/assets/yuyu-icon-origami-warm.svg'
import paperSheetsUrl from '@renderer/assets/yuyu-icon-paper-sheets.svg'
import paperUrl from '@renderer/assets/yuyu-icon-paper.svg'
import yuyuUrl from '@renderer/assets/yuyu-icon.svg'
import { DEFAULT_SETTINGS, normalizeAppIcon, type AppIcon } from '@shared/settings'

/** Vector preview URL for each selectable desktop app icon. */
export const APP_ICON_URLS: Readonly<Record<AppIcon, string>> = {
  kettu: yuyuUrl,
  ink: inkUrl,
  paper: paperUrl,
  'orange-flat': orangeFlatUrl,
  'ink-sheets': inkSheetsUrl,
  'paper-sheets': paperSheetsUrl,
  'origami-kettu': origamiYuyuUrl,
  'origami-warm': origamiWarmUrl,
  'origami-orange': origamiOrangeUrl,
  'origami-ink': origamiInkUrl,
  'origami-paper': origamiPaperUrl,
  'origami-night': origamiNightUrl,
  'origami-sage': origamiSageUrl,
  'origami-indigo': origamiIndigoUrl,
  'origami-rose': origamiRoseUrl,
}

/** Resolves an icon id (or legacy `'default'`) to its preview URL, falling back to `kettu`. */
export function appIconUrl(icon: AppIcon | string | null | undefined): string {
  const normalized = normalizeAppIcon(icon) ?? DEFAULT_SETTINGS.appearance.appIcon
  return APP_ICON_URLS[normalized]
}

/** Whether the app bundle's icon can follow the choice: only another icon than its own is written. */
export function syncsBundleIcon(icon: AppIcon | string | null | undefined): boolean {
  return (normalizeAppIcon(icon) ?? DEFAULT_SETTINGS.appearance.appIcon) !== 'kettu'
}
