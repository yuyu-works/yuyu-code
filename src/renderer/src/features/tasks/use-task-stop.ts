import { useEffect, useRef, useState } from 'react'
import type { TaskSummary } from '@shared/workflow'
import { taskHost } from '@renderer/lib/host'
import { hostOfPath } from '@renderer/lib/host-paths'
import { isHostOnline, otherHosts, useHostsStore } from '@renderer/stores/hosts'
import { useTasksStore } from '@renderer/stores/tasks'

interface StopTarget {
  task: TaskSummary
  hostId: string | null
}

// A first round and its session can arrive separately as the workflow advances.
function sameStopRun(task: TaskSummary, live: TaskSummary): boolean {
  if (task === live) return true
  if (task.id !== live.id || task.steps.length !== live.steps.length) return false
  const steps = new Map(live.steps.map((step) => [step.id, step]))
  return task.steps.every((step) => {
    const next = steps.get(step.id)
    return (
      next &&
      (step.rounds === next.rounds || (step.rounds === 0 && next.rounds === 1)) &&
      (step.sessionId == null || step.sessionId === next.sessionId) &&
      (step.startedAt == null || step.startedAt === next.startedAt) &&
      (step.roundStartedAt == null || step.roundStartedAt === next.roundStartedAt)
    )
  })
}

// Offline summaries can outlive the route to their host. Never fall back to a local write.
export function taskHostAvailable(task: TaskSummary, hostId = taskHost(task.id)): boolean {
  return (
    (useTasksStore.getState().hosts[task.id] ?? hostOfPath(task.projectPath)) === hostId &&
    taskHost(task.id) === hostId &&
    (hostId === null ||
      isHostOnline(
        otherHosts(useHostsStore.getState()).find((host) => host.id === hostId)?.connection,
      ))
  )
}

function canStop({ task, hostId }: StopTarget): boolean {
  const live = useTasksStore.getState().summaries[task.id]
  return (
    live?.status === 'running' &&
    live.archivedAt == null &&
    taskHostAvailable(live, hostId) &&
    sameStopRun(task, live)
  )
}

/** Only watch while open. A brief disconnect must invalidate the confirmation even between renders. */
export function useTaskStop(task: TaskSummary) {
  const [open, setOpen] = useState(false)
  const target = useRef<StopTarget | null>(null)
  useEffect(() => {
    if (!open) return
    const check = () => {
      const shown = target.current
      if (!shown || shown.task.id !== task.id || !canStop(shown)) {
        target.current = null
        setOpen(false)
      } else {
        shown.task = useTasksStore.getState().summaries[task.id]!
      }
    }
    check()
    const offTasks = useTasksStore.subscribe(check)
    const offHosts = useHostsStore.subscribe(check)
    return () => {
      offTasks()
      offHosts()
    }
  }, [open, task.id])

  const request = () => {
    const shown = {
      task,
      hostId: useTasksStore.getState().hosts[task.id] ?? hostOfPath(task.projectPath),
    }
    const stopping = useTasksStore.getState().stepActions[task.id]
    if (!stopping && task.status === 'running' && canStop(shown)) {
      target.current = shown
      setOpen(true)
    }
  }
  return {
    request,
    dialog: {
      task,
      open,
      onOpenChange: (next: boolean) => {
        if (!next) target.current = null
        setOpen(next)
      },
      onCancelStart: () => {
        const shown = target.current
        return shown !== null && shown.task.id === task.id && canStop(shown)
      },
    },
  }
}
