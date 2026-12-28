import type { StepState, TaskSummary } from '@shared/workflow'
import { StepRing, type RingStep } from '@renderer/components/ui/ring'
import { hostOfPath } from '@renderer/lib/host-paths'
import { isAway, useOtherHost } from '@renderer/stores/hosts'

type Ringed = Pick<TaskSummary, 'steps' | 'status'> & Partial<Pick<TaskSummary, 'projectPath'>>

/** A segment's look: a step's state, or `off` for a step an ended task never reached. */
type Segment = StepState | 'off'

const STROKE: Record<Segment, string> = {
  done: 'stroke-(--thread-done)',
  running: 'stroke-(--thread-fox)',
  needs_you: 'stroke-(--attention-dot)',
  error: 'stroke-danger',
  waiting: 'stroke-(--shell-line-strong)',
  not_reached: 'stroke-(--shell-line-strong)',
  off: 'stroke-(--shell-line-strong)',
}

/** The segments of a task's ring, one per step of its workflow in order. */
function taskSegments(task: Ringed, away: boolean): Segment[] {
  const ended = task.status === 'dropped' || task.status === 'cancelled'
  return task.steps.map((step) => {
    if (step.state === 'done') return 'done'
    if (ended) return step.state === 'error' ? 'error' : 'off'
    return away ? 'not_reached' : step.state
  })
}

/**
 * A task's progress as the plan chip's ring draws a plan: a piece per step, green done, orange
 * running or waiting for you, red stuck, gray not reached. While its computer is away only what was
 * done is known, so no piece says it runs.
 */
export function TaskRing({
  task,
  size = 14,
  className,
}: {
  task: Ringed
  size?: number
  className?: string
}) {
  const away = isAway(useOtherHost(hostOfPath(task.projectPath ?? ''))?.connection ?? null)
  const steps = taskSegments(task, away).map((segment): RingStep => ({
    state: segment === 'not_reached' ? 'waiting' : segment,
    look: STROKE[segment],
  }))
  return <StepRing steps={steps} size={size} className={className} />
}
