import { useRef, useState, type CSSProperties } from 'react'
import {
  Archive03Icon,
  BookmarkAdd01Icon,
  Delete02Icon,
  LinkSquare02Icon,
  PencilEdit02Icon,
  PinIcon,
  PinOffIcon,
  SidebarRightIcon,
  StopCircleIcon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { TaskSummary } from '@shared/workflow'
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
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@renderer/components/ui/dropdown-menu'
import { toast } from '@renderer/components/ui/toast'
import { Glyph, MenuGlyph } from '@renderer/features/shell/glyph'
import { UnreadMenuItem } from '@renderer/features/sidebar/unread-menu-item'
import { errorMessage, host, taskHost } from '@renderer/lib/host'
import { useRenameCaret, type CaretPoint } from '@renderer/lib/rename-caret'
import { cn } from '@renderer/lib/utils'
import { useTasksStore } from '@renderer/stores/tasks'
import { sessionTitle } from '@renderer/stores/sessions'
import { openSession, openTask, useViewStore } from '@renderer/stores/view'
import { archiveTask, updateTask } from './actions'
import { stepTitle } from './model'
import { currentStep } from './step-lines'
import { useWorkflowSource } from './use-workflow-source'

/**
 * A task's actions, for its row's context and More menus and its page's More menu: open, pin,
 * mark unread, rename, then archive and delete once it has ended, or cancel while it runs.
 */
export function TaskMenuItems({
  task,
  place = 'row',
  details,
  onSaveWorkflow,
  onRename,
  onCancel,
  onDelete,
}: {
  task: TaskSummary
  place?: 'row' | 'page'
  /** On its page: the sheet beside it with a step's details. */
  details?: { open: boolean; onToggle: () => void }
  /** On the page of one that followed a workflow no library has: keeps that workflow. */
  onSaveWorkflow?: () => void
  onRename?: () => void
  onCancel: () => void
  onDelete: () => void
}) {
  const { t } = useTranslation(['tasks', 'sidebar'])
  const inFront = useViewStore(
    (s) => !s.settings.open && s.main.kind === 'task' && s.main.taskId === task.id,
  )
  const running = task.status === 'running'
  return (
    <>
      <DropdownMenuGroup>
        {place === 'row' && (
          <DropdownMenuItem disabled={inFront} onClick={() => openTask(task.id)}>
            <MenuGlyph icon={LinkSquare02Icon} />
            {t('sidebar:row.open')}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          onClick={() => void updateTask(task.id, { pinned: !task.pinnedAt }).catch(() => {})}
        >
          <MenuGlyph icon={task.pinnedAt ? PinOffIcon : PinIcon} />
          {task.pinnedAt ? t('sidebar:row.unpin') : t('sidebar:row.pin')}
        </DropdownMenuItem>
        <UnreadMenuItem
          targets={[{ hostId: taskHost(task.id), shown: inFront }]}
          unread={!task.unread}
          onMark={() => void updateTask(task.id, { unread: !task.unread }).catch(() => {})}
        />
        {onRename && (
          <DropdownMenuItem onClick={onRename}>
            <MenuGlyph icon={PencilEdit02Icon} />
            {t('sidebar:row.rename')}
          </DropdownMenuItem>
        )}
      </DropdownMenuGroup>
      {(details || onSaveWorkflow) && (
        <DropdownMenuGroup>
          <DropdownMenuSeparator />
          {details && (
            <DropdownMenuItem onClick={details.onToggle}>
              <MenuGlyph icon={SidebarRightIcon} />
              {t(details.open ? 'inspector.hide' : 'inspector.show')}
            </DropdownMenuItem>
          )}
          {onSaveWorkflow && (
            <DropdownMenuItem onClick={onSaveWorkflow}>
              <MenuGlyph icon={BookmarkAdd01Icon} />
              {t('workbench.saveWorkflow')}
            </DropdownMenuItem>
          )}
        </DropdownMenuGroup>
      )}
      <DropdownMenuGroup>
        <DropdownMenuSeparator />
        {running ? (
          <DropdownMenuItem variant="destructive" onClick={onCancel}>
            <Glyph icon={StopCircleIcon} size={15} />
            {t('menu.cancel')}
          </DropdownMenuItem>
        ) : (
          <>
            <DropdownMenuItem onClick={() => archiveTask(task)}>
              <MenuGlyph icon={Archive03Icon} />
              {t('sidebar:row.archive')}
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onClick={onDelete}>
              <Glyph icon={Delete02Icon} size={15} />
              {t('sidebar:row.deleteMenu')}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuGroup>
    </>
  )
}

const BUTTON = 'rounded-(--button-radius-sm)'

/**
 * Cancels a running task after a confirmation: its steps at work stop, and nothing is removed. One
 * that came from a conversation goes back to it, stopped or not.
 */
export function CancelTaskDialog({
  task,
  open,
  onOpenChange,
  onCancelStart,
  onCancelled,
  onCancelSettled,
}: {
  task: TaskSummary
  open: boolean
  onOpenChange: (open: boolean) => void
  onCancelStart?: (task: TaskSummary) => boolean | void
  onCancelled?: (task: TaskSummary) => void
  onCancelSettled?: (task: TaskSummary) => void
}) {
  const { t } = useTranslation(['tasks', 'common'])
  const source = useWorkflowSource(task)
  const view = useTasksStore((s) => s.views[task.id])
  const step = currentStep(task)
  const name = step ? stepTitle(view?.workflow, step.id, step.name) : task.title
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
      await useTasksStore
        .getState()
        .request(taskHost(target.id), () => host('tasks.cancel', { taskId: target.id }))
      onCancelled?.(target)
      if (source) openSession(source.id, source.projectPath)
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
              <>
                <span className="block">
                  {t(view?.deliverables?.length === 0 ? 'return.stopsBare' : 'return.stops', {
                    step: name,
                  })}
                </span>
                <span className="block">
                  {t('return.stopsBack', { name: sessionTitle(source) })}
                </span>
              </>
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
              onClick={() => openSession(source.id, source.projectPath)}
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

/** The task's title as a text field: Enter or a blur saves it, Esc leaves it as it was. */
export function TaskTitleField({
  task,
  caretAt,
  onDone,
  className,
  style,
}: {
  task: TaskSummary
  /** Where the title was pressed to rename it. */
  caretAt: CaretPoint | null
  onDone: (restoreFocus: boolean) => void
  className?: string
  style?: CSSProperties
}) {
  const { t } = useTranslation('tasks')
  const [error, setError] = useState<string | null>(null)
  const field = useRef<HTMLInputElement>(null)
  useRenameCaret(field, caretAt)
  // Enter, Esc and the blur that follows can all land on one edit; only the first counts.
  const settled = useRef(false)
  const finish = async (value: string | null, restoreFocus: boolean) => {
    if (settled.current) return
    settled.current = true
    const title = value?.trim() ?? ''
    if (!title || title === task.title) return onDone(restoreFocus)
    try {
      await updateTask(task.id, { title })
      onDone(restoreFocus)
    } catch (err) {
      settled.current = false
      setError(errorMessage(err))
      field.current?.focus()
    }
  }
  return (
    <input
      ref={field}
      autoFocus
      aria-label={t('menu.renameTitle')}
      aria-invalid={error !== null}
      title={error ?? undefined}
      defaultValue={task.title}
      maxLength={120}
      autoComplete="off"
      spellCheck={false}
      className={cn('min-w-0 outline-none', className)}
      style={style}
      onChange={() => setError(null)}
      onBlur={(event) => void finish(error ? null : event.currentTarget.value, false)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key === 'Enter') {
          event.preventDefault()
          void finish(event.currentTarget.value, true)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          void finish(null, true)
        }
      }}
    />
  )
}
