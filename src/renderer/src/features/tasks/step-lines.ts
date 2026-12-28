// What one step of a workflow says about itself in a line, on its card and on its page.

import type { SessionSummary } from '@shared/agent-host'
import type { AgentId } from '@shared/thread'
import type { TaskStepSummary, TaskSummary, TaskView } from '@shared/workflow'
import { displayActivityText } from '@shared/yuyu/tool-labels'
import { i18n } from '@renderer/lib/i18n'
import { latestRound } from './model'

/** Its first line with words in it, without the Markdown that would open one. */
export function firstLine(text: string | null | undefined): string | null {
  const line = text?.split('\n').find((part) => part.trim())
  return line?.replace(/^\s*(?:#{1,6}\s+|[-*+>]\s+|\d+[.)]\s+)/, '').trim() || null
}

/** The step the workflow is at: the one at work or waiting, else the furthest that started. */
export function currentStep(task: TaskSummary): TaskStepSummary | undefined {
  return (
    task.steps.find(
      (step) => step.state === 'running' || step.state === 'needs_you' || step.state === 'error',
    ) ?? task.steps[(task.at ?? 1) - 1]
  )
}

/** How a step stands to someone reading, which an ended or unseen workflow changes. */
export type StepLook = 'done' | 'now' | 'wait' | 'stuck' | 'unseen' | 'cut' | 'ahead'

export function stepLook(task: TaskSummary, step: TaskStepSummary, away: boolean): StepLook {
  if (step.state === 'done') return 'done'
  if (task.status !== 'running')
    return task.status !== 'done' && step.startedAt !== null && currentStep(task)?.id === step.id
      ? 'cut'
      : 'ahead'
  if (step.state === 'waiting' || step.state === 'not_reached') return 'ahead'
  if (away) return 'unseen'
  return step.state === 'needs_you' ? 'wait' : step.state === 'error' ? 'stuck' : 'now'
}

/** The words for how a step stands, as the panel of its conversation heads it. */
export const STEP_LOOK_WORDS = {
  done: 'return.returned',
  now: 'stepTitle.working',
  wait: 'return.waiting',
  stuck: 'page.stuck',
  unseen: 'return.step.unseen',
  cut: 'return.step.here',
  ahead: 'flow.notStarted',
} as const satisfies Record<StepLook, string>

/** What a step at work does now: its plan's step, the name its agent gave it, or its last call. */
export function stepDoing(
  step: TaskStepSummary,
  session: SessionSummary | undefined,
): string | null {
  return (
    firstLine(session?.plan?.current?.text) ??
    firstLine(step.generatedTitle) ??
    firstLine(displayActivityText(session?.activity, i18n.language))
  )
}

/** What a step reported when it was done. */
export function stepReport(view: TaskView | undefined, stepId: string): string | null {
  return firstLine(latestRound(view, stepId)?.note)
}

/** What a step is for, from the workflow it follows. */
export function stepPurpose(view: TaskView | undefined, stepId: string): string | null {
  return firstLine(view?.workflow.steps.find((step) => step.id === stepId)?.prompt)
}

/** Who does a step, as far as it is settled: whoever did it last, or whom the user chose for it. */
export function stepAgent(
  step: TaskStepSummary,
  view: TaskView | undefined,
): { agentId: AgentId; hostId?: string | null } | null {
  const round = latestRound(view, step.id)
  if (round?.by) return { agentId: round.by.agentId, hostId: round.hostId }
  if (step.agentId) return { agentId: step.agentId, hostId: step.hostId }
  const chosen =
    view?.stepOverrides?.[step.id] ??
    view?.pins[step.id] ??
    (view?.stepModel?.mode === 'locked' ? view.stepModel.pick : null)
  return chosen ? { agentId: chosen.agentId } : null
}

/** What came out of the whole of it, as the last step that said something put it. */
export function conclusionOf(view: TaskView | undefined): string | null {
  return firstLine(view?.rounds.findLast((round) => round.note?.trim())?.note)
}
