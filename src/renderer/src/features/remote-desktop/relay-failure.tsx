import { useTranslation } from 'react-i18next'
import type { RemoteDesktopViewerError } from '@shared/remote-desktop'
import { p2pReasonCopyKey } from './viewer-error'

export function RelayFailure({ error }: { error: RemoteDesktopViewerError }) {
  const { t } = useTranslation(['remoteDesktop', 'yuyu'])
  const node = error.nodeName || t('viewer.relay.node')
  const message = () => {
    switch (error.relayReason) {
      case 'busy':
        return t('viewer.relay.busy', { node })
      case 'account-limit':
        return error.maxStreams && error.maxStreams > 0
          ? t('viewer.relay.accountLimit', { count: error.maxStreams })
          : t('viewer.relay.limitUnknown')
      case 'forbidden':
        return t('viewer.relay.forbidden')
      case 'unsupported':
        return t('viewer.relay.unsupported')
      case 'host-disabled':
        return t('viewer.relay.hostDisabled')
      case 'host-signed-out':
        return t('viewer.relay.hostSignedOut')
      default:
        return t('viewer.relay.failed', { node })
    }
  }
  return (
    <>
      <h2>{t('viewer.relay.title')}</h2>
      <p>{message()}</p>
      {(error.directReason || error.p2pReason) && (
        <div className="k-rd-guidance">
          <p className="k-rd-guidance__title">{t('viewer.relay.attempts')}</p>
          <ul>
            {error.directReason && (
              <li>
                {t(
                  error.directReason === 'unavailable'
                    ? 'viewer.relay.noDirectAddress'
                    : 'viewer.relay.directFailed',
                )}
              </li>
            )}
            {error.p2pReason && <li>{t(p2pReasonCopyKey(error.p2pReason))}</li>}
          </ul>
        </div>
      )}
    </>
  )
}
