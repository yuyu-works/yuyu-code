import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ComputerIcon } from '@hugeicons/core-free-icons'
import { Icon } from '@renderer/components/affect/app-shell'
import type { RemoteDesktopSessionSnapshot } from '@renderer/stores/remote-desktop-snapshot'

type Notice = NonNullable<RemoteDesktopSessionSnapshot['notice']>

/** Dismissing a message must leave both the lock cover and the retry action in place. */
export function CaptureFailure({
  notice,
  reconnect,
  pane,
}: {
  notice: Notice
  reconnect: ReactNode
  pane?: boolean
}) {
  const { t } = useTranslation('remoteDesktop')
  const { t: common } = useTranslation('common')
  const reason = notice.code === 'no_active_display' ? 'noActiveDisplay' : 'captureFailed'
  const [dismissed, dismiss] = useState<Notice>()
  if (dismissed === notice) return <div className="k-rd-retry">{reconnect}</div>
  return (
    <div className="k-rd-empty">
      {!pane && (
        <span className="k-rd-empty__icon" aria-hidden>
          <Icon icon={ComputerIcon} size={18} />
        </span>
      )}
      <h2>{t(`viewer.${reason}.title`)}</h2>
      <p>{t(`viewer.${reason}.summary`)}</p>
      <div className="k-rd-empty__actions">
        {reconnect}
        <button
          type="button"
          className={pane ? 'kp-btn' : 'k-rd-btn'}
          onClick={() => dismiss(notice)}
        >
          {common('actions.dismiss')}
        </button>
      </div>
    </div>
  )
}
