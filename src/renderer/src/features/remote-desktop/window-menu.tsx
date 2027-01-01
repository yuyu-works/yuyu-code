import { useTranslation } from 'react-i18next'
import { PictureInPictureOnIcon } from '@hugeicons/core-free-icons'
import { Icon } from '@renderer/components/affect/app-shell'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '@renderer/components/ui/dropdown-menu'
import type { RemoteDesktopViewerProps } from './remote-desktop-viewer'

export function WindowMenu({
  move,
  open,
  setOpen,
  busy,
  ready,
  moveScreen,
  shrink,
  split,
}: {
  move: RemoteDesktopViewerProps['move']
  open: boolean
  setOpen: (open: boolean) => void
  busy: boolean
  ready: boolean
  moveScreen: () => void
  shrink?: () => void
  split?: () => void
}) {
  const { t } = useTranslation('remoteDesktop')
  if (!move && !shrink && !split) return null
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        className="k-rd-t k-rd-i k-rd-bar-windows"
        aria-label={move?.label ?? t('viewer.windows')}
        title={t('viewer.windows')}
        aria-busy={move?.busy || undefined}
        data-busy={move?.busy ? '' : undefined}
        disabled={move?.busy || busy || (move?.disabled && !shrink && !split)}
      >
        {move?.busy ? (
          <span className="k-rd-bar-spin" aria-hidden />
        ) : (
          <Icon icon={move?.icon ?? PictureInPictureOnIcon} size={17} stroke={1.7} />
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-54">
        {move && (
          <DropdownMenuItem disabled={move.disabled} onClick={moveScreen}>
            {move.label}
          </DropdownMenuItem>
        )}
        {shrink && (
          <DropdownMenuItem disabled={!ready} onClick={shrink}>
            {t('viewer.smallWindow.shrink')}
          </DropdownMenuItem>
        )}
        {split && <DropdownMenuItem onClick={split}>{t('viewer.twoWindows')}</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
