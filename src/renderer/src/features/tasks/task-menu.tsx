import { useRef, useState, type CSSProperties } from 'react'
import {
  Archive03Icon,
  BookmarkAdd01Icon,
  Delete02Icon,
  LinkSquare02Icon,
  PencilEdit02Icon,
  SidebarRightIcon,
  StopCircleIcon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { sessionPinScope } from '@shared/session-pin'
import { planPinMenu } from '@shared/sidebar-pin-model'
import type { TaskSummary } from '@shared/workflow'
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@renderer/components/ui/dropdown-menu'
import { Glyph, MenuGlyph } from '@renderer/features/shell/glyph'
import { useHostLabel } from '@renderer/features/sidebar/host-label'
import { runPinTask, useHasHostLayer } from '@renderer/features/sidebar/pin-actions'
import { PinMenuEntry } from '@renderer/features/sidebar/pin-menu'
import { UnreadMenuItem } from '@renderer/features/sidebar/unread-menu-item'
import { errorMessage, taskHost } from '@renderer/lib/host'
import { resolveInlineRenameValue } from '@shared/inline-rename'
import { useRenameSelection } from '@renderer/lib/rename-selection'
import { cn } from '@renderer/lib/utils'
import { isAway, useOtherHost } from '@renderer/stores/hosts'
import { hostSupportsSidebarPins, useProjectsStore } from '@renderer/stores/projects'
import { useTaskStopping } from '@renderer/stores/tasks'
import { openTask, useViewStore } from '@renderer/stores/view'
import { archiveTask, updateTask } from './actions'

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
  const hostId = taskHost(task.id)
  const hostLabel = useHostLabel(hostId)
  const away = isAway(useOtherHost(hostId)?.connection ?? null)
  const hasHostLayer = useHasHostLayer()
  const supportsSidebarPins = useProjectsStore((s) => hostSupportsSidebarPins(s.noProjects, hostId))
  const pinPlan = planPinMenu({
    kind: 'task',
    scope: sessionPinScope(task),
    hasHostLayer,
    hostSupportsSidebarPins: supportsSidebarPins,
    canProjectPin: true,
    away,
  })
  const inFront = useViewStore(
    (s) => !s.settings.open && s.main.kind === 'task' && s.main.taskId === task.id,
  )
  const running = task.status === 'running'
  const stopping = useTaskStopping(task.id)
  return (
    <>
      <DropdownMenuGroup>
        {place === 'row' && (
          <DropdownMenuItem disabled={inFront} onClick={() => openTask(task.id)}>
            <MenuGlyph icon={LinkSquare02Icon} />
            {t('sidebar:row.open')}
          </DropdownMenuItem>
        )}
        <PinMenuEntry
          plan={pinPlan}
          hostName={hostLabel}
          onChoose={(nextPlace) => void runPinTask(task, nextPlace, hasHostLayer)}
        />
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
          <DropdownMenuItem variant="destructive" disabled={stopping} onClick={onCancel}>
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

/** The task's title as a text field: Enter or a blur saves it, Esc leaves it as it was. */
export function TaskTitleField({
  task,
  onDone,
  className,
  style,
}: {
  task: TaskSummary
  onDone: (restoreFocus: boolean) => void
  className?: string
  style?: CSSProperties
}) {
  const { t } = useTranslation('tasks')
  const [openedWith] = useState(task.title)
  const [error, setError] = useState<string | null>(null)
  const field = useRef<HTMLInputElement>(null)
  useRenameSelection(field)
  // Enter, Esc and the blur that follows can all land on one edit; only the first counts.
  const settled = useRef(false)
  const finish = async (value: string | null, restoreFocus: boolean) => {
    if (settled.current) return
    settled.current = true
    const resolved = resolveInlineRenameValue({
      value,
      openedWith,
      current: task.title,
      allowEmpty: false,
    })
    if (!resolved.commit) return onDone(restoreFocus)
    try {
      await updateTask(task.id, { title: resolved.value })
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
      defaultValue={openedWith}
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
