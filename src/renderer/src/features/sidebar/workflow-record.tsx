import { useEffect, useRef } from 'react'
import { FlowIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { TaskSummary } from '@shared/workflow'
import { GlideList } from '@renderer/components/glide-list'
import { Popover, PopoverContent, PopoverTrigger } from '@renderer/components/ui/popover'
import { Glyph } from '@renderer/features/shell/glyph'
import { endedText } from '@renderer/features/tasks/ended-text'
import { TaskRing } from '@renderer/features/tasks/task-ring'
import { openWorkflowRecord, useWorkflowRecord } from '@renderer/features/tasks/workflow-record'
import { hostOfPath } from '@renderer/lib/host-paths'
import { useNow } from '@renderer/lib/use-now'
import { sessionTitle, useSessionsStore } from '@renderer/stores/sessions'
import { openTaskOn } from '@renderer/stores/task-absence'
import { useViewStore } from '@renderer/stores/view'
import './workflow-record.css'

/** The workflows of a project that ended, behind a count at the end of the project's row. */
export function WorkflowRecord({ tasks }: { tasks: TaskSummary[] }) {
  const { t } = useTranslation('tasks')
  const button = useRef<HTMLButtonElement>(null)
  const open = useWorkflowRecord((s) => s.open !== null && tasks.some(({ id }) => id === s.open))
  useEffect(() => {
    if (open) button.current?.scrollIntoView({ block: 'nearest' })
  }, [open])
  const name = t('return.history')
  return (
    <Popover
      open={open}
      onOpenChange={(next) => openWorkflowRecord(next ? (tasks[0]?.id ?? null) : null)}
    >
      <PopoverTrigger
        render={
          <button
            ref={button}
            type="button"
            className="k-rec"
            title={name}
            aria-label={t('return.historyCount', { count: tasks.length })}
          />
        }
      >
        <Glyph icon={FlowIcon} size={14} />
        {tasks.length}
      </PopoverTrigger>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={8}
        alignOffset={-8}
        aria-label={name}
        className="k-recs"
      >
        <h6>{name}</h6>
        <GlideList
          rows=".k-recs__row"
          className="k-recs__list"
          glideClassName="rounded-lg bg-(--thread-hover)"
        >
          {tasks.map((task) => (
            <RecordRow key={task.id} task={task} />
          ))}
        </GlideList>
      </PopoverContent>
    </Popover>
  )
}

function RecordRow({ task }: { task: TaskSummary }) {
  const { t } = useTranslation('tasks')
  const now = useNow()
  const source = useSessionsStore((s) => (task.from ? s.byId[task.from.sessionId] : undefined))
  const current = useViewStore(
    (s) => !s.settings.open && s.main.kind === 'task' && s.main.taskId === task.id,
  )
  const about = [
    task.status === 'done'
      ? t('return.returned')
      : task.status === 'dropped'
        ? t('return.ended')
        : t('return.cut', { at: task.at ?? 1 }),
    endedText(task.endedAt ?? task.updatedAt, now),
    source && t('return.startedFrom', { name: sessionTitle(source) }),
  ]
    .filter(Boolean)
    .join(t('separator'))
  return (
    <button
      type="button"
      className="k-recs__row"
      aria-current={current ? 'page' : undefined}
      onClick={() => {
        openWorkflowRecord(null)
        openTaskOn(task.id, hostOfPath(task.projectPath))
      }}
    >
      <span className="k-recs__tile">
        <TaskRing task={task} size={16} />
      </span>
      <span className="k-recs__text">
        <b title={task.title}>{task.title}</b>
        <small title={about}>{about}</small>
      </span>
    </button>
  )
}
