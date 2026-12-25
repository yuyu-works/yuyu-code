import { AlertCircleIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { Glyph } from '@renderer/features/shell/glyph'
import { StateRow } from './tray-state'

/** The thread could not be refreshed: what it shows is from before, until Retry reads it again. */
export function StaleRow({
  reason,
  error,
  onRetry,
}: {
  /** Why the refresh failed; null while it is tried again. */
  reason: string | null
  error: string | null
  onRetry: () => void
}) {
  const { t } = useTranslation(['yuyu', 'common'])
  const title = t('yuyu:connection.stale')
  const note = reason ?? t('yuyu:connection.refreshing')
  return (
    <StateRow
      kind="stale"
      tone="amber"
      data-state="stale"
      mark={<Glyph icon={AlertCircleIcon} size={15} />}
      title={title}
      note={note}
      error={error}
      hint={`${title} · ${error ?? note}`}
      actions={[
        {
          id: 'retry',
          label: t('common:actions.retry'),
          variant: 'amber',
          main: true,
          disabled: reason === null,
          onPress: onRetry,
        },
      ]}
    />
  )
}
