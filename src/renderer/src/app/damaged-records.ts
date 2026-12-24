// yuyu: ours. A host that left damaged records out of its files when it started says so once, in a
// notice that stays until it is closed and leads to the copy it kept of the file.

import type { DamagedRecordsNotice } from '@shared/agent-host'
import { noticeToast, toast } from '@renderer/components/ui/toast'
import { copyWithToast } from '@renderer/lib/clipboard'
import { errorCode, errorMessage, hostAt } from '@renderer/lib/host'
import { i18n } from '@renderer/lib/i18n'
import { isWeb } from '@renderer/lib/platform'
import { resolveHostLabel } from '@renderer/stores/hosts'

/** Asks a host, null being this computer's, for what it has not told of yet, and shows it. */
export async function tellDamagedRecords(hostId: string | null): Promise<void> {
  try {
    for (const notice of await hostAt(hostId, 'host.takeDamagedRecords', undefined)) {
      show(hostId, notice)
    }
  } catch (error) {
    // An older host has no such request.
    if (errorCode(error) === 'unknown_method') return
    console.warn(`Could not ask a host about its damaged records: ${errorMessage(error)}`)
  }
}

function show(hostId: string | null, { kind, count, backup }: DamagedRecordsNotice): void {
  const t = i18n.getFixedT(null, 'yuyu')
  const title =
    kind === 'sessions'
      ? count === null
        ? t('damaged.sessionList')
        : t('damaged.sessions', { count })
      : count === null
        ? t('damaged.jobList')
        : t('damaged.jobs', { count })
  noticeToast(
    title,
    // Only this computer's files show in its file manager.
    hostId === null && !isWeb
      ? {
          label: t('damaged.show'),
          onClick: () =>
            void window.kettu.shell
              .showItem(backup)
              .catch((error: unknown) =>
                toast(errorMessage(error), undefined, { tone: 'warning' }),
              ),
        }
      : {
          label: i18n.t('sidebar:project.menu.copyPath'),
          onClick: () => copyWithToast(backup, i18n.t('sidebar:project.copiedPath')),
        },
    () => {},
    hostId === null ? t('damaged.kept') : t('damaged.keptOn', { host: resolveHostLabel(hostId) }),
  )
}
