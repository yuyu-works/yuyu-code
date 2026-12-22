// What a lead can do to a task on whichever page it has: change it, give it to somebody else or
// call it off. The page's own next step is not here.

import type { TeamTaskDetail, TeamTaskSummary } from '@shared/teams'
import { isWeb } from '@renderer/lib/platform'
import { openTeamTasks } from '@renderer/stores/view'
import { Button } from '../team-parts'
import { useAsked } from './asked'
import { AssignDialog, CancelDialog } from './dialogs'
import { asksWhom } from './model'
import type { TaskScope } from './parts'
import { useTaskText } from './text'

export function TaskActions({ scope, detail }: { scope: TaskScope; detail: TeamTaskDetail }) {
  const t = useTaskText()
  const canceling = useAsked<null>()
  const { task, content, allowed } = detail
  if (isWeb) return null
  const { teamId, projectId, taskId } = task
  return (
    <>
      {allowed.includes('update_content') && content && (
        <Button
          size="md"
          variant="ghost"
          onClick={() => openTeamTasks(teamId, { projectId, taskId, page: 'edit' })}
        >
          {t('task.edit')}
        </Button>
      )}
      {allowed.includes('cancel') && (
        <Button size="md" variant="ghost" onClick={() => canceling.ask(null)}>
          {t('task.cancelTask')}
        </Button>
      )}
      {allowed.includes('assign') && !asksWhom(detail) && (
        <AssignButton scope={scope} detail={detail} variant="secondary" />
      )}
      {canceling.asked && (
        <CancelDialog
          key={canceling.asked.key}
          task={task}
          open={canceling.asked.open}
          onClose={canceling.close}
        />
      )}
    </>
  )
}

export function AssignButton({
  scope,
  detail: { task },
  variant,
  again,
}: {
  scope: TaskScope
  detail: TeamTaskDetail
  variant: 'primary' | 'secondary'
  /** Somebody had it before. */
  again?: boolean
}) {
  const t = useTaskText()
  const assigning = useAsked<TeamTaskSummary>()
  return (
    <>
      <Button size="md" variant={variant} onClick={() => assigning.ask(task)}>
        {t(again || task.assignee ? 'task.reassign' : 'task.assign')}
      </Button>
      {assigning.asked && (
        <AssignDialog
          key={assigning.asked.key}
          scope={scope}
          // While it goes away it does not turn to what it has just changed.
          task={assigning.asked.open ? task : assigning.asked.about}
          open={assigning.asked.open}
          onClose={assigning.close}
        />
      )}
    </>
  )
}
