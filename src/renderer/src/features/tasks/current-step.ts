// Which step of a workflow is the one to name, by one rule wherever its name or number shows.

import type { TaskStepSummary, TaskSummary } from '@shared/workflow'

/** Whether a step began and never finished: its workflow, or an earlier step begun again, cut it. */
export function wasCut(step: Pick<TaskStepSummary, 'state' | 'startedAt'>): boolean {
  return step.state !== 'done' && step.startedAt !== null
}

/**
 * The step the workflow is at: the one at work or waiting for someone, else the one about to
 * start. For one that stopped, the step cut last: a review may have sent back to an earlier one.
 */
export function currentStep(task: TaskSummary): TaskStepSummary | undefined {
  const { steps, status } = task
  const now =
    steps.find(
      (step) => step.state === 'running' || step.state === 'needs_you' || step.state === 'error',
    ) ?? (status === 'running' ? steps.find((step) => step.state === 'waiting') : undefined)
  if (now) return now
  const cut = status === 'running' || status === 'done' ? [] : steps.filter(wasCut)
  return cut.length > 0
    ? cut.reduce((last, step) => ((step.endedAt ?? 0) > (last.endedAt ?? 0) ? step : last))
    : steps[(task.at ?? 1) - 1]
}

/** The place of that step, from 1. */
export function stepAt(task: TaskSummary): number {
  const step = currentStep(task)
  return step ? task.steps.indexOf(step) + 1 : (task.at ?? 1)
}
