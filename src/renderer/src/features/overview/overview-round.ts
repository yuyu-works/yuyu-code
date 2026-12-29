import { useSessionsStore } from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'
import type { OverviewWorkItem } from './overview-model'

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
