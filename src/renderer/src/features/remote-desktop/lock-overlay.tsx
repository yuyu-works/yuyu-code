import { SquareLock02Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { Icon } from '@renderer/components/affect/app-shell'

export function LockOverlay({
  afterSeq,
  unlocking,
  compact,
}: {
  afterSeq?: number
  unlocking?: boolean
  compact?: boolean
}) {
  const { t } = useTranslation('remoteDesktop')
  return (
    <div className="k-rd-overlay" data-locked role="status">
      <div className="k-rd-empty">
        {unlocking ? (
          <p>{t('viewer.locked.afterUnlock')}</p>
        ) : (
          <>
            {!compact && (
              <span className="k-rd-empty__icon" aria-hidden>
                <Icon icon={SquareLock02Icon} size={18} />
              </span>
            )}
            <h2>{t('viewer.locked.title')}</h2>
            <p>{t(afterSeq === undefined ? 'viewer.locked.summary' : 'viewer.locked.waiting')}</p>
          </>
        )}
      </div>
    </div>
  )
}
