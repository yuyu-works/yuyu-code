// What a conversation knows of a workflow it handed work to: from the lists and the workflow
// itself, or, once that is gone, from the entry its result left in the conversation.

import {
  currentWorkflowStep, firstLine, workflowConclusion, workflowStepAt, workflowStepName,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  TaskDeliverable, TaskDeliveryEntry, TaskSummary, TaskViewSummary,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { fill, returnCopy } from './YuyuWorkflowReturnText';
import { workflowMoment, workflowNeed, workflowRingStates } from './YuyuWorkflowWords';

export interface WorkflowRun {
  standing: 'running' | 'stopped' | 'dropped' | 'done';
  title: string;
  /** What its ring shows, joined by commas. */
  states: string;
  /** The step it is at or ended at, by number and by name when that is known. */
  at: number;
  /** The furthest step that began. */
  reached: number;
  total: number;
  step: string;
  need?: 'wait' | 'stuck';
  endedAt?: number;
  took?: number;
  conclusion?: string;
  /** Left out while it is not known what it made. */
  outputs?: TaskDeliverable[];
  branch: string;
  /** Nothing goes on by itself with the result. */
  held: boolean;
  /** Its result is in the conversation. */
  delivered: boolean;
}

export function workflowRun(
  task: TaskSummary | undefined,
  view: TaskViewSummary | undefined,
  delivery: TaskDeliveryEntry | undefined,
  away: boolean,
  language: string,
): WorkflowRun | undefined {
  if (task === undefined) return delivery === undefined ? undefined : deliveredRun(delivery);
  const step = currentWorkflowStep(task);
  const outputs = delivery?.deliverables ?? view?.deliverables;
  const run: WorkflowRun = {
    standing: task.status === 'done' ? 'done' : task.status === 'dropped' ? 'dropped'
      : task.status === 'cancelled' ? 'stopped' : 'running',
    title: task.title,
    states: workflowRingStates(task, away),
    at: workflowStepAt(task),
    reached: task.at ?? 1,
    total: task.steps.length,
    step: step === undefined ? '' : workflowStepName(view, step, language),
    need: away ? undefined : workflowNeed(task),
    endedAt: task.endedAt,
    took: delivery?.durationMs ?? (task.endedAt === undefined ? undefined : task.endedAt - task.createdAt),
    conclusion: firstLine(delivery?.conclusion) ?? workflowConclusion(view),
    outputs,
    branch: outputs !== undefined && outputs.length > 0 ? task.branch ?? '' : '',
    held: delivery?.heldForUser === true,
    delivered: delivery !== undefined,
  };
  return run;
}

function deliveredRun(delivery: TaskDeliveryEntry): WorkflowRun {
  const done = delivery.status === 'done';
  const steps = Math.max(1, delivery.steps);
  return {
    standing: done ? 'done' : delivery.status === 'dropped' ? 'dropped' : 'stopped',
    title: delivery.title,
    states: new Array<string>(steps).fill(done ? 'done' : 'waiting').join(','),
    at: steps,
    reached: steps,
    total: steps,
    step: '',
    took: delivery.durationMs,
    conclusion: firstLine(delivery.conclusion),
    outputs: delivery.deliverables,
    branch: '',
    held: delivery.heldForUser === true,
    delivered: true,
  };
}

/** After this long a workflow may have changed files without handing anything in. */
const TOO_SHORT_FOR_WORK = 120_000;

/** It was stopped before anything came of it. */
export function leftNothing(run: WorkflowRun): boolean {
  return run.standing === 'stopped' && run.reached <= 1 && run.outputs !== undefined && run.outputs.length === 0 &&
    run.took !== undefined && run.took < TOO_SHORT_FOR_WORK;
}

/** Where it ended and when: "Stopped at step 2, "Implement" · Today 8:45". */
export function endedLine(run: WorkflowRun, now: number, language: string): string {
  const copy = returnCopy(language);
  if (leftNothing(run)) return copy.nothingMade;
  const at = String(run.at);
  const place = run.step.length > 0 ? fill(copy.stoppedStep, 'at', at, 'step', run.step) : fill(copy.cutAt, 'at', at);
  return run.endedAt === undefined ? place : place + ' · ' + workflowMoment(run.endedAt, now, language);
}

/** What came of it, in one sentence. */
export function endText(run: WorkflowRun, language: string): string {
  const copy = returnCopy(language);
  if (run.standing === 'stopped') return copy.stoppedKept;
  if (run.conclusion !== undefined) return run.conclusion;
  return run.standing === 'dropped'
    ? fill(copy.endedAt, 'at', String(run.at))
    : fill(copy.allDone, 'total', String(run.total));
}
