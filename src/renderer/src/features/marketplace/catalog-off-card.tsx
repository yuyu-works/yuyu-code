// What stands in for Kettu's catalog in Local mode, where nothing is read from Kettu's service
// until the user turns the public catalog on.

import { openSettingsRow } from '@renderer/stores/view'
import { useState } from 'react'
import { Store01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { Icon } from '@renderer/components/affect/app-shell'
import { toast } from '@renderer/components/ui/toast'
import { errorMessage } from '@renderer/lib/host'
import { isWeb } from '@renderer/lib/platform'
import { useHostScope } from '@renderer/stores/host-scope'
import { useOtherHost } from '@renderer/stores/hosts'
import { useSettingsStore } from '@renderer/stores/settings'
import { useWebHostStore } from '@renderer/stores/web-host'
import { MarketButton } from './market-ui'

export function CatalogOffCard({
  sync = false,
  discover = false,
}: {
  sync?: boolean
  discover?: boolean
}) {
  const { t } = useTranslation('marketplace')
  const { hostId } = useHostScope()
  const otherHost = useOtherHost(hostId)
  const webHostName = useWebHostStore((s) => (isWeb ? s.host?.name : undefined))
  const remoteHostName = (hostId !== null ? otherHost?.name : webHostName)?.trim() || ''
  const [busy, setBusy] = useState(false)
  const turnOn = () => {
    if (busy || hostId !== null || isWeb) return
    if (!sync) return openSettingsRow('account', null, 'marketplace-catalog')
    setBusy(true)
    useSettingsStore
      .getState()
      .update({ cloud: { marketplaceCatalog: true } })
      .catch((error: unknown) => toast(errorMessage(error), undefined, { tone: 'warning' }))
      .finally(() => setBusy(false))
  }
  return (
    <div className="mkt-callout">
      <span
        aria-hidden
        className="ui-as-int-logo k-mkt-tile"
        data-filled=""
        style={{ background: 'var(--tile-sky)', color: 'var(--tile-ink)' }}
      >
        <Icon icon={Store01Icon} />
      </span>
      <div>
        <b>{t(sync ? 'localCatalog.syncTitle' : 'localCatalog.title')}</b>
        <p>
          {t(
            sync
              ? 'localCatalog.syncBody'
              : discover
                ? 'localCatalog.bodyDiscover'
                : 'localCatalog.body',
          )}
        </p>
        {sync && (hostId !== null || isWeb) && (
          <p>
            {remoteHostName
              ? t('localCatalog.syncRemoteHintNamed', { host: remoteHostName })
              : t('localCatalog.syncRemoteHint')}
          </p>
        )}
        <small>{t('localCatalog.privacy')}</small>
      </div>
      {hostId === null && !isWeb && (
        <MarketButton look="main" busy={busy} onClick={turnOn}>
          {t(sync ? 'localCatalog.turnOnCatalog' : 'localCatalog.openSettings')}
        </MarketButton>
      )}
    </div>
  )
}
