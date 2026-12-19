import type { TaskView } from '@shared/workflow'
import { HostError, notFound } from '../errors'
import { t } from '../i18n'
import type { TaskEngine } from './engine'

/** A card can cancel only its own session's task. Menu cancellations have no session scope. */
export async function cancelTask(
  tasks: Pick<TaskEngine, 'get' | 'cancel' | 'update'>,
  taskId: string,
  sessionId?: string,
): Promise<TaskView> {
  const task = tasks.get(taskId)
  if (sessionId !== undefined && task.from?.sessionId !== sessionId) {
    throw notFound(t('tasks.notFound'))
  }
  if (task.status !== 'running') {
    if (sessionId !== undefined) throw new HostError('conflict', t('tasks.ended'))
    return task
  }
  const cancelled = await tasks.cancel(taskId)
  // A previous round may have finished even if the step is now being retried.
  if (
    cancelled.status !== 'cancelled' ||
    cancelled.archivedAt !== null ||
    cancelled.rounds.some((round) => round.state === 'done')
  ) {
    return cancelled
  }
  return tasks.update(taskId, { archived: true })
}
