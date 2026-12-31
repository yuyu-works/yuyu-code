import type { StepPick } from '@shared/workflow'

/**
 * A step's pick as a phone sends it, with what it left out taken from the pick it replaces: where the
 * step runs and what it may do, and its speed while the agent stays the same. Phone apps before 0.2.19
 * know the agent, model and effort alone. A computer sends the whole pick, so what it leaves out is gone.
 *
 * `own` is the pick kept in the same place. `workflow` is the workflow's, under the one of a task: the
 * task still reads the computer and the permission from it, but not the speed.
 */
export function phoneStepPick(
  pick: StepPick | null,
  own: StepPick | null | undefined,
  workflow?: StepPick | null,
): StepPick | null {
  if (!pick) return pick
  const speed = own ?? workflow
  const keepsSpeed =
    speed?.agentId === pick.agentId && pick.fast === undefined && pick.serviceTier === undefined
  return {
    ...(own?.host !== undefined ? { host: own.host } : {}),
    ...(own?.project !== undefined ? { project: own.project } : {}),
    ...(own?.permissionMode !== undefined ? { permissionMode: own.permissionMode } : {}),
    ...(keepsSpeed && speed.fast !== undefined ? { fast: speed.fast } : {}),
    ...(keepsSpeed && speed.serviceTier !== undefined ? { serviceTier: speed.serviceTier } : {}),
    ...pick,
  }
}
