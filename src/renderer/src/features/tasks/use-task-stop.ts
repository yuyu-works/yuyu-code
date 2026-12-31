import { useEffect, useState } from 'react'
import type { TaskSummary } from '@shared/workflow'
import { taskHost } from '@renderer/lib/host'
import { hostOfPath } from '@renderer/lib/host-paths'
import { isHostOnline, otherHosts, useHostsStore } from '@renderer/stores/hosts'
import { useTasksStore } from '@renderer/stores/tasks'
import { sameTaskRound } from './same-task-round'

interface StopTarget {
  task: TaskSummary
  hostId: string | null
}

function canStop({ task, hostId }: StopTarget): boolean {
  const state = useTasksStore.getState()
  const live = state.summaries[task.id]
  return (
    live?.status === 'running' &&
    live.archivedAt == null &&
    (state.hosts[task.id] ?? hostOfPath(live.projectPath)) === hostId &&
    taskHost(task.id) === hostId &&
    (hostId === null ||
      isHostOnline(
        otherHosts(useHostsStore.getState()).find((host) => host.id === hostId)?.connection,
      )) &&
    sameTaskRound(task, live)
  )
}

/** Only watch while open. A brief disconnect must invalidate the confirmation even between renders. */
export function useTaskStop(task: TaskSummary) {
  const [target, setTarget] = useState<StopTarget | null>(null)
  useEffect(() => {
    if (!target) return
    const check = () => {
      if (target.task.id !== task.id || !canStop(target)) setTarget(null)
    }
    check()
    const offTasks = useTasksStore.subscribe(check)
    const offHosts = useHostsStore.subscribe(check)
    return () => {
      offTasks()
      offHosts()
    }
  }, [target, task.id])

  const request = () => {
    const shown = {
      task,
      hostId: useTasksStore.getState().hosts[task.id] ?? hostOfPath(task.projectPath),
    }
    if (task.status === 'running' && canStop(shown)) setTarget(shown)
  }
  return {
    request,
    dialog: {
      task: target?.task ?? task,
      open: target !== null,
      onOpenChange: (open: boolean) => {
        if (!open) setTarget(null)
      },
      onCancelStart: () => target !== null && target.task.id === task.id && canStop(target),
    },
  }
}
