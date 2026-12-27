import { useTasksStore } from '@renderer/stores/tasks'
import { useThreadsStore } from '@renderer/stores/threads'
import { useSuggestionsStore } from '@renderer/stores/workflow-suggestions'
import { cardIdOf } from './workflow-tools'
export function useHasWorkflowCard(sessionId: string, taskId?: string) {
  const linked = useTasksStore((s) => taskId && s.summaries[taskId]?.from?.sessionId === sessionId)
  const id = useSuggestionsStore(
    (s) =>
      linked &&
      Object.values(s.byId).find(
        (c) =>
          c.sessionId === sessionId && c.answer.kind === 'started' && c.answer.taskId === taskId,
      )?.id,
  )
  return useThreadsStore((s) => {
    const thread = id && s.replicas[sessionId]?.state
    return (
      !!thread &&
      thread.order.some((key) => {
        const item = thread.byId[key]
        return item?.kind === 'tool' && cardIdOf(item) === id
      })
    )
  })
}
