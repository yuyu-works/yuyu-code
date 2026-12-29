import { useState } from 'react'
import { Archive03Icon, RefreshIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { isArchivableInboxReport } from '@shared/agent-inbox'
import { refreshOverviewHosts } from '@shared/home-inbox'
import { Icon } from '@renderer/components/affect/app-shell'
import { toast } from '@renderer/components/ui/toast'
import { errorMessage } from '@renderer/lib/host'
import { useAgentInboxStore } from '@renderer/stores/agent-inbox'
import { useBotsStore } from '@renderer/stores/bots'
import { isAway, useOtherHosts } from '@renderer/stores/hosts'
import { useRoutinesStore } from '@renderer/stores/routines'
import { useHostName } from '@renderer/stores/window-host'

type Hosts = readonly (string | null)[]

export function OverviewNoticeActions({ hosts }: { hosts: Hosts }) {
  const { t } = useTranslation('overview')
  const hostName = useHostName()
  const others = useOtherHosts()
  const [busy, setBusy] = useState(false)
  const hasReports = useAgentInboxStore((s) =>
    Object.values(s.byId).some(
      (item) => hosts.includes(s.hosts[item.id] ?? null) && isArchivableInboxReport(item),
    ),
  )

  const run = async (archive: boolean, target: Hosts) => {
    if (busy) return
    setBusy(true)
    try {
      const result = archive
        ? await useAgentInboxStore.getState().archiveReports({ hostIds: target })
        : await refreshOverviewHosts(
            target,
            {
              loadAgentInbox: useAgentInboxStore.getState().load,
              loadRoutines: useRoutinesStore.getState().load,
              loadBots: useBotsStore.getState().load,
            },
            errorMessage,
          )
      if (result.status === 'ok') {
        toast(
          'archived' in result
            ? t('overview.toast.archiveDone', { count: result.archived })
            : t('overview.toast.refreshed'),
        )
        return
      }
      const failed = result.failedHosts.map(({ hostId }) => hostId)
      const names = failed.map(hostName).join(t('overview.away.sep'))
      const partial = result.status === 'partial'
      const title =
        'archived' in result
          ? t(partial ? 'overview.toast.archivePartial' : 'overview.toast.archiveFailed', {
              count: result.archived,
              hosts: names,
            })
          : t(partial ? 'overview.toast.refreshPartial' : 'overview.toast.refreshFailed', {
              hosts: names,
            })
      const errors = result.failedHosts.flatMap((failure) =>
        'error' in failure ? [failure.error] : failure.errors,
      )
      toast(
        title,
        {
          label: t('inbox.requests.retryLoad'),
          onClick: () => void run(archive, failed),
        },
        { tone: 'warning', description: [...new Set(errors)].join('\n') },
      )
    } catch (error) {
      toast(errorMessage(error), undefined, { tone: 'warning' })
    } finally {
      setBusy(false)
    }
  }

  const online = hosts.filter(
    (id) => id === null || others.some((other) => other.id === id && !isAway(other.connection)),
  )
  return (
    <>
      <button
        type="button"
        className="k-ov-pick"
        disabled={busy || online.length === 0}
        title={t('overview.toast.refresh')}
        aria-label={t('overview.toast.refresh')}
        onClick={() => void run(false, online)}
      >
        <Icon icon={RefreshIcon} size={15} />
      </button>
      {hasReports && (
        <button
          type="button"
          className="k-ov-pick"
          disabled={busy}
          title={t('overview.toast.archiveNotices')}
          aria-label={t('overview.toast.archiveNotices')}
          onClick={() => void run(true, hosts)}
        >
          <Icon icon={Archive03Icon} size={15} />
        </button>
      )}
    </>
  )
}
