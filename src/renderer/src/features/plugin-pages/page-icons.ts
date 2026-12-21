import { Image01Icon, Image02Icon } from '@hugeicons/core-free-icons'
import type { IconSvgElement } from '@hugeicons/react'
import type { PageIconName } from '@shared/plugin-pages'
import { VIEW_ICONS } from '@renderer/features/plugin-views/icons'

/** The icons a page may name, drawn from the app's own icon set. */
export const PAGE_ICONS: Record<PageIconName, IconSvgElement> = {
  ...VIEW_ICONS,
  image: Image01Icon,
  images: Image02Icon,
}
