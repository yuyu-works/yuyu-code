import type { TaskSummary } from '@shared/workflow'

/** Compare the step sessions and rounds the user saw, ignoring title and progress updates. */
export function sameTaskRound(shown: TaskSummary, live: TaskSummary | undefined): boolean {
  if (!live || shown.id !== live.id || shown.steps.length !== live.steps.length) return false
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
