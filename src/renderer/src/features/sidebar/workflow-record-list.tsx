import { useTranslation } from 'react-i18next'
import type { TaskSummary } from '@shared/workflow'
import { GlideList } from '@renderer/components/glide-list'
import { stepAt } from '@renderer/features/tasks/current-step'
import { endedText } from '@renderer/features/tasks/ended-text'
import { TaskRing } from '@renderer/features/tasks/task-ring'
import { openWorkflowRecord } from '@renderer/features/tasks/workflow-record'
import { hostOfPath } from '@renderer/lib/host-paths'
import { useNow } from '@renderer/lib/use-now'
import { sessionTitle, useSessionsStore } from '@renderer/stores/sessions'
import { openTaskOn } from '@renderer/stores/task-absence'
import { useViewStore } from '@renderer/stores/view'

/** What the count at the end of a project's row opens. */
export function RecordList({ tasks }: { tasks: TaskSummary[] }) {
  const { t } = useTranslation('tasks')
  return (
    <>
      <h6>{t('return.history')}</h6>
      <GlideList
        rows=".k-recs__row"
        className="k-recs__list"
        glideClassName="rounded-lg bg-(--thread-hover)"
      >
        {tasks.map((task) => (
          <RecordRow key={task.id} task={task} />
        ))}
      </GlideList>
    </>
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
        : t('return.cut', { at: stepAt(task) }),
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
