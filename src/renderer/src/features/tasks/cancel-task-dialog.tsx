import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import type { SessionSummary } from '@shared/agent-host'
import type { TaskStepSummary, TaskSummary } from '@shared/workflow'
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
import { toast } from '@renderer/components/ui/toast'
import { errorMessage, host, taskHost } from '@renderer/lib/host'
import { cn } from '@renderer/lib/utils'
import { sessionTitle } from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'
import { openSessionHome } from '@renderer/features/bots/open-bot-chat'
import { currentStep } from './current-step'
import { stepTitle } from './model'
import { useWorkflowSource } from './use-workflow-source'

const BUTTON = 'rounded-(--button-radius-sm)'

/** The step that stops, what it leaves, and the conversation to go back to. */
function StopsAt({
  task,
  source,
  step = currentStep(task),
}: {
  task: TaskSummary
  source: SessionSummary
  step?: TaskStepSummary
}) {
  const { t } = useTranslation('tasks')
  const view = useTasksStore((s) => s.views[task.id])
  const name = step ? stepTitle(view?.workflow, step.id, step.displayName ?? step.name) : task.title
  return (
    <>
      <span className="block">
        {t(view?.deliverables?.length === 0 ? 'return.stopsBare' : 'return.stops', { step: name })}
      </span>
      <span className="block">{t('return.stopsBack', { name: sessionTitle(source) })}</span>
    </>
  )
}

/**
 * Cancels a running task after a confirmation: its steps at work stop, and nothing is removed. One
 * that came from a conversation goes back to it, stopped or not.
 */
export function CancelTaskDialog({
  task,
  step,
  open,
  onOpenChange,
  onCancelStart,
  beforeCancel,
  onCancelled,
  onCancelSettled,
}: {
  task: TaskSummary
  /** The step it was asked from, where several can wait at once. */
  step?: TaskStepSummary
  open: boolean
  onOpenChange: (open: boolean) => void
  onCancelStart?: (task: TaskSummary) => boolean | void
  beforeCancel?: () => Promise<boolean>
  onCancelled?: (task: TaskSummary) => void
  onCancelSettled?: (task: TaskSummary) => void
}) {
  const { t } = useTranslation(['tasks', 'common'])
  const source = useWorkflowSource(task)
  const inFlightIdsRef = useRef<Set<string>>(new Set())
  const cancel = async () => {
    const target = task
    if (inFlightIdsRef.current.has(target.id)) return
    if (onCancelStart?.(target) === false) {
      onOpenChange(false)
      return
    }
    inFlightIdsRef.current.add(target.id)
    onOpenChange(false)
    try {
      if (beforeCancel && !(await beforeCancel())) return
      await useTasksStore
        .getState()
        .request(taskHost(target.id), () => host('tasks.cancel', { taskId: target.id }))
      onCancelled?.(target)
      if (source) openSessionHome(source)
    } catch (error) {
      toast(errorMessage(error))
    } finally {
      inFlightIdsRef.current.delete(target.id)
      onCancelSettled?.(target)
    }
  }
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent className="gap-0 pt-5.5 sm:max-w-110">
        <AlertDialogHeader className="gap-2">
          <AlertDialogTitle className="leading-[calc(23px*var(--ui-scale))] font-semibold">
            {t('return.stopTitle')}
          </AlertDialogTitle>
          <AlertDialogDescription className="text-control leading-[calc(21px*var(--ui-scale))] text-secondary">
            {source ? (
              <StopsAt task={task} source={source} step={step} />
            ) : (
              t(task.branch ? 'menu.cancelBodyBranch' : 'menu.cancelBody')
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="mt-5.5 pt-0">
          {source && (
            <AlertDialogCancel
              variant="ghost"
              size="sm"
              className={cn(BUTTON, 'text-secondary sm:mr-auto sm:-ml-2.75')}
              onClick={() => openSessionHome(source)}
            >
              {t('return.justBack')}
            </AlertDialogCancel>
          )}
          <AlertDialogCancel size="sm" className={BUTTON}>
            {t('menu.keepRunning')}
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            size="sm"
            className={BUTTON}
            onClick={() => void cancel()}
          >
            {t('menu.cancelConfirm')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
