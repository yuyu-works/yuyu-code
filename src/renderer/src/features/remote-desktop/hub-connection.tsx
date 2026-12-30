import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@renderer/components/ui/alert-dialog'
import type { RemoteDesktopSessionSnapshot as Session } from '@renderer/stores/remote-desktop-sessions'
import { openSettingsRow } from '@renderer/stores/view'
import { formatRemoteDesktopViewerError, p2pReasonCopyKey } from './viewer-error'

export function RelayConsent({ consent }: { consent: NonNullable<Session['relayConsent']> }) {
  const { t } = useTranslation(['remoteDesktop', 'common'])
  const cancel = useRef<HTMLButtonElement>(null)
  return (
    <AlertDialog open onOpenChange={(open) => !open && consent.answer(false)}>
      <AlertDialogContent initialFocus={cancel}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('viewer.relay.ask', { node: consent.nodeName })}</AlertDialogTitle>
          <AlertDialogDescription>{t('viewer.relay.privacy')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel ref={cancel}>{t('common:actions.cancel')}</AlertDialogCancel>
          <AlertDialogAction onClick={() => consent.answer(true)}>
            {t('viewer.relay.allow')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function CardFailure({ error }: { error: Session['viewerError'] }) {
  const { t } = useTranslation(['remoteDesktop', 'yuyu'])
  const { t: ts } = useTranslation('settings')
  const node = error?.nodeName || t('viewer.relay.node')
  const reason = () => {
    if (!error) return t('viewer.errorTitle')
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
        if (error.relayReason) return t('viewer.relay.failed', { node })
        if (error.officialRelayRestricted || error.code === 'restricted') {
          return (
            <>
              <strong>{t('viewer.p2p.restrictedTitle')}</strong>
              <div>
                {error.p2pReason
                  ? t(p2pReasonCopyKey(error.p2pReason))
                  : t('viewer.p2p.restrictedSummary')}
              </div>
              <ul className="my-2 list-disc ps-4">
                <li>{t('viewer.p2p.guidanceLan')}</li>
                <li>{t('viewer.p2p.guidanceIpv6')}</li>
                <li>{t('viewer.p2p.guidanceOwnRelay')}</li>
              </ul>
              <button
                type="button"
                className="k-rd-btn"
                onClick={() => openSettingsRow('remote', null, 'relay')}
              >
                {ts('remote.relay.group')}
              </button>
            </>
          )
        }
        return formatRemoteDesktopViewerError(error, t)
    }
  }
  return (
    <div className="k-rd-failure" role="alert">
      {reason()}
      {error?.relayReason && error.directReason && (
        <div>
          {t(
            error.directReason === 'unavailable'
              ? 'viewer.relay.noDirectAddress'
              : 'viewer.relay.directFailed',
          )}
        </div>
      )}
      {error?.relayReason && error.p2pReason && <div>{t(p2pReasonCopyKey(error.p2pReason))}</div>}
    </div>
  )
}
