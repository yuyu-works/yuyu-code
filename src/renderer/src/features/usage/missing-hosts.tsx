// What the page says of computers whose usage it could not read: a line over figures that lack
// theirs, or a notice in place of the figures when none of an account's computers answered.

import { useMemo } from 'react'
import { Alert02Icon, InformationCircleIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { Icon } from '@renderer/components/affect/app-shell'
import { Button } from '@renderer/components/ui/button'
import { Notice } from '@renderer/features/routines/kit'
import { useHostsStore } from '@renderer/stores/hosts'
import { reachable, retryUsageTile, retryUsageBody, useUsageStore } from '@renderer/stores/usage'
import { useHostName } from '@renderer/stores/window-host'

interface Props {
  missing: (string | null)[]
  unread?: boolean
  retry?: 'body' | 'tile' | 'both'
}

export function MissingHosts({ missing, unread, retry: target = 'body' }: Props) {
  const { t, i18n } = useTranslation('usage')
  const hostName = useHostName()
  const canRetry = useHostsStore(() => missing.some(reachable))
  const loading = useUsageStore((s) => s.loading)
  const tileReading = useUsageStore((s) => missing.some((host) => s.tileReading.includes(host)))
  const busy = (target !== 'body' && tileReading) || (target !== 'tile' && loading)
  const names = useMemo(
    () => new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(missing.map(hostName)),
    [i18n.language, missing, hostName],
  )
  if (missing.length === 0) return null
  const retry = canRetry && (
    <Button
      size={unread ? 'md' : 'sm'}
      variant="secondary"
      disabled={busy}
      onClick={() => {
        if (target !== 'body') retryUsageTile(missing)
        if (target !== 'tile') retryUsageBody(missing)
      }}
    >
      {t(busy ? 'limits.readingShort' : 'error.retry')}
    </Button>
  )
  if (unread) {
    return (
      <Notice
        tone="amber"
        mark={<Icon icon={Alert02Icon} size={16} />}
        title={t('missing.unknown')}
        action={retry}
      >
        {t('missing.why', { names })}
      </Notice>
    )
  }
  return (
    <div role="status" className="k-u-note k-u-missing">
      <Icon icon={InformationCircleIcon} size={13} />
      <span>{t('missing.text', { names })}</span>
      {retry}
    </div>
  )
}
