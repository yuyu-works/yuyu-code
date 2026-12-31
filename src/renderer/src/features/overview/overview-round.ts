import { create } from 'zustand'
import { host, taskHost } from '@renderer/lib/host'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'
import type { OverviewWorkItem } from './overview-model'

const stopping = create<ReadonlySet<string>>(() => new Set())

export function useStopping(key: string): boolean {
  return stopping((keys) => keys.has(key))
}

/** A row, its menu and its detail pane all refer to the same in-flight stop. */
export async function stopOverviewItem(item: OverviewWorkItem): Promise<boolean> {
  if (stopping.getState().has(item.key)) return false
  stopping.setState((keys) => new Set(keys).add(item.key), true)
  try {
    if (item.kind === 'flow') {
      await useTasksStore
        .getState()
        .request(taskHost(item.id), () => host('tasks.cancel', { taskId: item.id }))
    } else {
      await host('sessions.cancel', { sessionId: item.id })
    }
    return true
  } finally {
    const keys = new Set(stopping.getState())
    keys.delete(item.key)
    stopping.setState(keys, true)
  }
}

/** Compare the confirmed snapshot with live rounds, ignoring progress and title updates. */
export function sameOverviewRound(item: OverviewWorkItem): boolean {
  if (item.kind === 'flow') {
    const shown = item.activityTask?.task
    const live = useTasksStore.getState().summaries[item.id]
    if (!shown || !live || shown.steps.length !== live.steps.length) return false
    const steps = new Map(live.steps.map((step) => [step.id, step]))
    return shown.steps.every((step) => {
      const current = steps.get(step.id)
      return (
        current !== undefined &&
        step.rounds === current.rounds &&
        step.roundStartedAt === current.roundStartedAt &&
        step.sessionId === current.sessionId
      )
    })
  }
  const shown = item.activitySession?.node.summary ?? item.idleNode?.summary
  const live = useSessionsStore.getState().byId[item.id]
  if (!shown || !live) return false
  if (shown.turnStartedAt != null || live.turnStartedAt != null) {
    return shown.turnStartedAt === live.turnStartedAt
  }
  return shown.lastTurn?.endedAt === live.lastTurn?.endedAt && shown.userTurnAt === live.userTurnAt
}
