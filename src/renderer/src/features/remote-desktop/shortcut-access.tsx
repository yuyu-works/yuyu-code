import { InformationCircleIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { Icon } from '@renderer/components/affect/app-shell'
import { DropdownMenuItem } from '@renderer/components/ui/dropdown-menu'

export function ShortcutAccess({ menu = false }: { menu?: boolean }) {
  const { t } = useTranslation('remoteDesktop')
  const hint = t('viewer.shortcutAccess')
  const open = () => void window.kettu.remoteDesktop.systemKeys?.openAccessibility().catch(() => {})
  return menu ? (
    <DropdownMenuItem className="max-w-64 whitespace-normal" onClick={open}>
      {hint}
    </DropdownMenuItem>
  ) : (
    <button
      type="button"
      className="k-rd-toggle-btn k-rd-bar-icon k-rd-bar-shortcuts"
      title={hint}
      aria-label={hint}
      onClick={open}
    >
      <Icon icon={InformationCircleIcon} size={14} />
    </button>
  )
}
