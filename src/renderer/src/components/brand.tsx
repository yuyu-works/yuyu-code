import markUrl from '@renderer/assets/yuyu-mark.svg'
import type { AppIcon } from '@shared/settings'
import { appIconUrl } from '@renderer/lib/app-icons'
import { cn } from '@renderer/lib/utils'
import { useSettingsStore } from '@renderer/stores/settings-store'

function isWebRuntime(): boolean {
  return typeof window !== 'undefined' && window.kettu?.client === 'web'
}

/** The fish without its tile; one drawing holds on light and dark grounds. Decorative. */
export function BrandFox({ className }: { className?: string }) {
  return (
    <img
      alt=""
      src={markUrl}
      draggable={false}
      className={cn('inline-block shrink-0', className)}
    />
  )
}

/**
 * The app's icon, `size` px square. Decorative. Follows the user's selected desktop app icon
 * unless `icon` pins a specific variant (such as the official publisher mark).
 */
export function BrandIcon({
  size,
  icon,
  className,
}: {
  size: number
  icon?: AppIcon
  className?: string
}) {
  const chosen = useSettingsStore((s) => s.settings.appearance.appIcon)
  const effective = icon ?? (isWebRuntime() ? 'kettu' : chosen)
  return (
    <img
      alt=""
      src={appIconUrl(effective)}
      width={size}
      height={size}
      draggable={false}
      className={cn('shrink-0', className)}
    />
  )
}
