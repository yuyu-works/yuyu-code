import type { TaskSummary } from '@shared/workflow'
import { hostOfPath } from '@renderer/lib/host-paths'
import { hostOfSession, useSessionsStore } from '@renderer/stores/sessions'
export function useWorkflowSource(task: TaskSummary) {
  const id = task.from?.sessionId
  const home = hostOfPath(task.projectPath)
  return useSessionsStore((s) => {
    const source = id ? s.byId[id] : undefined
    return source && hostOfSession(source) === home ? source : undefined
  })
}
