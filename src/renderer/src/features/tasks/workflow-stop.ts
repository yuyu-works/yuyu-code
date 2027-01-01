import type { TaskSummary } from '@shared/workflow'
import { openSessionHome } from '@renderer/features/bots/open-bot-chat'
import { host, taskHost } from '@renderer/lib/host'
import { hostOfPath } from '@renderer/lib/host-paths'
import { hostOfSession, useSessionsStore } from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'
import { openSession, useViewStore } from '@renderer/stores/view'

export {
  activeWorkflowStep,
  resolveWorkflowStepTrayMode,
  showWorkflowStepHeaderStop,
  stepHeldState,
  type WorkflowStepTrayMode,
} from './workflow-stop-state'

export function navigateToWorkflowOrigin(task: TaskSummary): void {
  const id = task.from?.sessionId
  if (!id) return
  const origin = useSessionsStore.getState().byId[id]
  if (origin && hostOfSession(origin) === hostOfPath(task.projectPath)) openSessionHome(origin)
  else openSession(id, task.projectPath)
}

export function afterWorkflowStopped(task: TaskSummary, returnToOrigin = true): void {
  if (!task.from?.sessionId) return
  useViewStore.setState((s) => ({
    expandedParents: { ...s.expandedParents, [task.id]: false },
  }))
  if (returnToOrigin) navigateToWorkflowOrigin(task)
}

export async function cancelWorkflowNow(task: TaskSummary): Promise<void> {
  const updated = await useTasksStore
    .getState()
    .request(taskHost(task.id), () => host('tasks.cancel', { taskId: task.id }))
  afterWorkflowStopped(updated)
}

export async function retryHeldStep(taskId: string, stepId: string): Promise<void> {
  await useTasksStore
    .getState()
    .request(taskHost(taskId), () => host('tasks.retry', { taskId, stepId }))
}
