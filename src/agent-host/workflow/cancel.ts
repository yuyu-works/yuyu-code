import type { HostParams } from '@shared/agent-host'
import type { TaskView } from '@shared/workflow'
import { HostError } from '../errors'
import { t } from '../i18n'
import type { TaskEngine } from './engine'

function hasOutput(task: TaskView): boolean {
  // Cancellation turns reviewing and picking rounds into stopped rounds, but keeps the report.
  return (
    Boolean(task.deliverables?.length) ||
    task.rounds.some(
      (round) => round.state === 'done' || round.state === 'reviewing' || round.outcome !== null,
    )
  )
}

/** A card can cancel only its own session's task. Menu cancellations have no session scope. */
export async function cancelTask(
  tasks: Pick<TaskEngine, 'get' | 'cancel' | 'update'>,
  taskId: string,
  {
    sessionId,
    archive,
  }: { sessionId?: string; archive?: HostParams<'tasks.cancel'>['archive'] } = {},
): Promise<TaskView> {
  if (archive === undefined && sessionId === undefined) return tasks.cancel(taskId)
  const task = tasks.get(taskId)
  if (sessionId !== undefined && task.from?.sessionId !== sessionId) {
    throw new HostError('restricted', t('workflow.cardNotFound'))
  }
  const cancelled = task.status === 'running' ? await tasks.cancel(taskId) : task
  if (
    archive !== 'if-no-output' ||
    cancelled.status !== 'cancelled' ||
    cancelled.archivedAt !== null ||
    hasOutput(task) ||
    hasOutput(cancelled)
  ) {
    return cancelled
  }
  return tasks.update(taskId, { archived: true })
}
