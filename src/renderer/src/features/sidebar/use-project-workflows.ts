import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { normalizeProjectPathKey } from '@shared/project-ownership'
import { isGloballyPinned } from '@shared/session-pin'
import { workflowInHistory } from '@shared/workflow-step-rows'
import type { TaskSummary } from '@shared/workflow'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'

const endedAt = (task: TaskSummary): number => task.endedAt ?? task.updatedAt

/** A project's workflows, the latest first: those its list shows, and the ended ones in its record. */
export function useProjectWorkflows(folders: string[]): {
  tasks: TaskSummary[]
  record: TaskSummary[]
} {
  const paths = useMemo(() => new Set(folders.map(normalizeProjectPathKey)), [folders])
  const tasks = useTasksStore(
    useShallow((s) =>
      Object.values(s.summaries)
        .filter(
          (task) => task.archivedAt == null && paths.has(normalizeProjectPathKey(task.projectPath)),
        )
        .sort((a, b) => b.updatedAt - a.updatedAt),
    ),
  )
  const sources = useSessionsStore(
    useShallow((s) => tasks.map((task) => (task.from ? s.byId[task.from.sessionId] : undefined))),
  )
  return useMemo(() => {
    const record: TaskSummary[] = []
    const listed: TaskSummary[] = []
    tasks.forEach((task, index) => {
      if (workflowInHistory(task, sources[index])) record.push(task)
      else if (!isGloballyPinned(task)) listed.push(task)
    })
    record.sort((a, b) => endedAt(b) - endedAt(a))
    return { record, tasks: listed }
  }, [sources, tasks])
}
