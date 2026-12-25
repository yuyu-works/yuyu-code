// Local mode catalog card shown at the top of Discover and on catalog-only kind pages
// (Workflows, Bot avatars, and empty Plugins) when Kettu cloud is off and the anonymous
// public Marketplace catalog toggle is off.

import { useState } from 'react'
import { Shield01Icon, Store01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { Icon } from '@renderer/components/affect/app-shell'
import { Button } from '@renderer/components/affect/button'
import { toast } from '@renderer/components/ui/toast'
import { errorMessage } from '@renderer/lib/host'
import { isWeb } from '@renderer/lib/platform'
import { useHostScope } from '@renderer/stores/host-scope'
import { useSettingsStore } from '@renderer/stores/settings'
import { openSettingsRow } from '@renderer/stores/view'

/**
 * Explains why Kettu's public catalog is absent in Local mode.
 * Default pages link to Settings › Account › Marketplace catalog; the sync-plugins variant
 * offers an explicit opt-in button that enables the catalog only when clicked by the user.
 */
export function LocalCatalogOffCard({
  className,
  discover = false,
  variant = 'default',
}: {
  className?: string
  /** Set on Discover, where GitHub skills and MCP Registry servers are listed below the card. */
  discover?: boolean
  /** `sync-plugins` explains why sync backend plugins are absent and lets the user opt in directly. */
  variant?: 'default' | 'sync-plugins'
}) {
  const { t } = useTranslation('marketplace')
  const { hostId } = useHostScope()
  const canControlLocalSettings = hostId === null && !isWeb
  const [enabling, setEnabling] = useState(false)

  const handleEnableCatalog = async (): Promise<void> => {
    if (enabling) return
    setEnabling(true)
    try {
      await useSettingsStore.getState().update({ cloud: { marketplaceCatalog: true } })
    } catch (error) {
      toast(errorMessage(error), undefined, { tone: 'warning' })
    } finally {
      setEnabling(false)
    }
  }

  const isSyncPlugins = variant === 'sync-plugins'
  const titleKey = isSyncPlugins ? 'localCatalog.syncTitle' : 'localCatalog.title'
  const bodyKey = isSyncPlugins
    ? 'localCatalog.syncBody'
    : discover
      ? 'localCatalog.bodyDiscover'
      : 'localCatalog.body'

  return (
    <div className={className ? `mk4-catalog-wrap ${className}` : 'mk4-catalog-wrap'}>
      <div className="mk4-catalog">
        <span className="mk4-catalog__ic" aria-hidden="true">
          <Icon icon={Store01Icon} size={18} />
        </span>
        <div className="mk4-catalog__b">
          <b>{t(titleKey)}</b>
          <p>{t(bodyKey)}</p>
          {isSyncPlugins && !canControlLocalSettings && <p>{t('localCatalog.syncRemoteHint')}</p>}
          <small>
            <Icon icon={Shield01Icon} size={13} />
            <span>{t('localCatalog.privacy')}</span>
          </small>
        </div>
        {canControlLocalSettings && (
          <span className="mk4-catalog__end">
            {isSyncPlugins ? (
              <Button
                size="md"
                variant="primary"
                loading={enabling}
                onClick={() => void handleEnableCatalog()}
              >
                {t('localCatalog.turnOnCatalog')}
              </Button>
            ) : (
              <Button
                size="md"
                variant="secondary"
                onClick={() => openSettingsRow('account', null, 'marketplace-catalog')}
              >
                {t('localCatalog.openSettings')}
              </Button>
            )}
          </span>
        )}
      </div>
    </div>
  )
}
