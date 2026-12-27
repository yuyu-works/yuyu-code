import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { normalizeProjectPathKey } from '@shared/project-ownership'
import { workflowInHistory } from '@shared/workflow-step-rows'
import type { TaskSummary } from '@shared/workflow'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'
export function useProjectWorkflows(folders: string[]) {
  const paths = useMemo(() => new Set(folders.map(normalizeProjectPathKey)), [folders])
  const tasks = useTasksStore(
    useShallow((s) =>
      Object.values(s.summaries)
        .filter((task) => paths.has(normalizeProjectPathKey(task.projectPath)))
        .sort((a, b) => b.updatedAt - a.updatedAt),
    ),
  )
  const sources = useSessionsStore(
    useShallow((s) => tasks.map((task) => (task.from ? s.byId[task.from.sessionId] : undefined))),
  )
  return useMemo(() => {
    const history: TaskSummary[] = []
    const visible: TaskSummary[] = []
    tasks.forEach((task, index) => {
      if (workflowInHistory(task, sources[index])) history.push(task)
      else if (!task.archivedAt && !task.pinnedAt) visible.push(task)
    })
    return { history, tasks: visible }
  }, [sources, tasks])
}
