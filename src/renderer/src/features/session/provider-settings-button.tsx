import { useTranslation } from 'react-i18next'
import { Button } from '@renderer/components/ui/button'
import { openHostSettingsItem } from '@renderer/features/settings/host-sections'
import { hostOfSession, useSessionsStore } from '@renderer/stores/sessions'
import { useThreadsStore } from '@renderer/stores/threads'

/** Opens the settings of the model provider a session runs over, where its key, route and balance are. */
export function ProviderSettingsButton({
  sessionId,
  size = 'compact',
  disabled = false,
}: {
  sessionId: string
  size?: 'compact' | 'xs'
  disabled?: boolean
}) {
  const { t } = useTranslation('yuyu')
  const providerId = useThreadsStore(
    (s) => s.replicas[sessionId]?.state?.session.provider?.providerId,
  )
  const hostId = useSessionsStore((s) => {
    const summary = s.byId[sessionId]
    return summary ? hostOfSession(summary) : null
  })
  if (!providerId) return null
  return (
    <Button
      type="button"
      size={size}
      variant="outline"
      disabled={disabled}
      onClick={() => openHostSettingsItem(hostId, 'providers', providerId)}
    >
      {t('turnFailure.openSettings')}
    </Button>
  )
}
