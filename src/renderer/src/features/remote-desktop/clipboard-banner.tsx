import { useEffect } from 'react'
import { InformationCircleIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { ClipboardNotice } from '@shared/remote-desktop-viewer-clipboard'
import { Icon } from '@renderer/components/affect/app-shell'
import {
  copyRemoteDesktopText,
  dismissRemoteDesktopClipboardNotice,
} from '@renderer/stores/remote-desktop-sessions'

const LONG_SHOWN_MS = 8_000

/** What became of a text that was copied on one side and could not go to the other by itself. */
export function ClipboardBanner({
  hostId,
  host,
  notice,
}: {
  hostId: string | null
  host: string
  notice: ClipboardNotice
}) {
  const { t } = useTranslation(['remoteDesktop', 'common'])
  useEffect(() => {
    if (!['long', 'large', 'stored', 'imageUnavailable'].includes(notice.kind)) return
    const timer = setTimeout(() => dismissRemoteDesktopClipboardNotice(hostId), LONG_SHOWN_MS)
    return () => clearTimeout(timer)
  }, [hostId, notice])

  // Keep the stage focused. Blurring it cancels the paste before the button click.
  return (
    <div className="k-rd-banner" role="status" onMouseDown={(event) => event.preventDefault()}>
      <span className="k-rd-banner__lead">
        <Icon icon={InformationCircleIcon} size={15} />
        <span>
          {notice.kind === 'progress'
            ? t('viewer.clipboard.progress', { percent: notice.percent })
            : t(`viewer.clipboard.${notice.kind}`, { host })}
        </span>
      </span>
      {notice.kind === 'progress' && (
        <button type="button" className="k-rd-btn" onClick={notice.cancel}>
          {t('common:actions.cancel')}
        </button>
      )}
      {(notice.kind === 'blocked' || notice.kind === 'imageBlocked') && (
        <button
          type="button"
          className="k-rd-btn"
          data-v="primary"
          onClick={() =>
            notice.kind === 'blocked'
              ? copyRemoteDesktopText(hostId, notice.text)
              : void notice.retry()
          }
        >
          {t('viewer.clipboard.copy')}
        </button>
      )}
    </div>
  )
}
