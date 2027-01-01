// Confirmation dialog before stopping a workflow (permanent) or batch-stopping multiple items.

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@renderer/components/ui/alert-dialog'
import { Button } from '@renderer/components/ui/button'
import { Spinner } from '@renderer/components/ui/spinner'
import { toast } from '@renderer/components/ui/toast'
import { errorMessage } from '@renderer/lib/host'
import { useTasksStore } from '@renderer/stores/tasks'
import type { OverviewWorkItem } from './overview-model'
import { sameOverviewRound, stopOverviewItem } from './overview-round'

function changedFlow(item: OverviewWorkItem): boolean {
  if (item.kind !== 'flow') return false
  const live = useTasksStore.getState().summaries[item.id]
  const shown = item.activityTask?.task
  return (
    !live ||
    !sameOverviewRound(item) ||
    live.archivedAt != null ||
    live.status !== 'running' ||
    (live.needsYou && !shown?.needsYou) ||
    (live.error && !shown?.error)
  )
}

export function OverviewStopDialog({
  targets,
  open,
  onOpenChange,
  isPicked,
  onSettled,
}: {
  targets: readonly OverviewWorkItem[]
  open: boolean
  onOpenChange: (open: boolean) => void
  isPicked?: (key: string) => boolean
  onSettled?: (succeededKeys: readonly string[]) => void
}) {
  const { t } = useTranslation(['overview', 'common'])
  const [busy, setBusy] = useState(false)

  const single = targets.length === 1 ? targets[0]! : null
  const stale = useTasksStore(() => !isPicked && !!single && changedFlow(single))
  useEffect(() => {
    if (open && stale) onOpenChange(false)
  }, [open, stale, onOpenChange])
  const hasFlows = targets.some((item) => item.kind === 'flow')
  const hasSessions = targets.some((item) => item.kind !== 'flow')

  const title =
    single && single.kind === 'flow'
      ? t('overview.stopDialog.singleFlowTitle', { title: single.title })
      : single
        ? t('overview.stopDialog.singleSessionTitle', { title: single.title })
        : t('overview.stopDialog.manyTitle', { count: targets.length })

  const description =
    single && single.kind === 'flow'
      ? t(
          single.activityTask?.task.branch || isPicked
            ? 'overview.stopDialog.singleFlowBody'
            : 'overview.stopDialog.singleFlowNoBranch',
        )
      : hasFlows && hasSessions
        ? t('overview.stopDialog.mixedBody')
        : hasFlows
          ? t('overview.stopDialog.manyFlowsBody')
          : t('overview.stopDialog.manySessionsBody')

  const handleConfirm = async () => {
    if (busy || stale || targets.length === 0) return
    if (isPicked) setBusy(true)
    else onOpenChange(false)
    const succeeded: string[] = []
    const changed: string[] = []
    const failed: { title: string; reason: string }[] = []

    await Promise.all(
      targets.map(async (item) => {
        if (isPicked && !isPicked(item.key)) return
        if (changedFlow(item) || (isPicked && item.kind !== 'flow' && !sameOverviewRound(item))) {
          changed.push(item.title)
          return
        }
        try {
          if (await stopOverviewItem(item)) succeeded.push(item.key)
        } catch (caught) {
          failed.push({ title: item.title, reason: errorMessage(caught) })
        }
      }),
    )

    if (isPicked) {
      setBusy(false)
      onOpenChange(false)
    }
    onSettled?.(succeeded)

    if (!isPicked && single?.kind === 'flow' && succeeded.length) {
      toast(t('overview.toast.stopped', { title: single.title }))
    }
    if (changed.length) {
      toast(
        t('overview.toast.roundChanged', { names: changed.join(t('overview.away.sep')) }),
        undefined,
        { tone: 'warning' },
      )
    }
    if (failed.length > 0 && succeeded.length > 0) {
      toast(
        t('overview.toast.partialStopFailed', {
          done: succeeded.length,
          total: succeeded.length + failed.length,
          names: failed.map((f) => f.title).join(t('overview.away.sep')),
        }),
        undefined,
        { tone: 'warning' },
      )
    } else if (failed.length > 0) {
      toast(
        t('overview.toast.stopFailed', {
          names: failed.map((f) => f.title).join(t('overview.away.sep')),
          error: failed[0]!.reason,
        }),
        undefined,
        { tone: 'warning' },
      )
    }
  }

  return (
    <AlertDialog
      protected
      surface="confirm"
      open={open && !stale}
      onOpenChange={(next) => (next || !busy) && onOpenChange(next)}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>
            {t('overview.stopDialog.keepGoing')}
          </AlertDialogCancel>
          <Button
            size="md"
            variant="destructive"
            disabled={busy}
            onClick={() => void handleConfirm()}
          >
            {busy && <Spinner data-icon="inline-start" />}
            {t('overview.actions.stop')}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
