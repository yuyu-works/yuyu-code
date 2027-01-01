// How a workflow goes with the conversation it was started from, and what each of its steps says of
// itself. The desktop keeps the same rules in src/shared/workflow-step-rows.ts and
// src/renderer/src/features/tasks/step-lines.ts.

import type { SessionSummary } from './DomainModels';
import { stepSessionKey } from './WorkflowModels';
import type {
  RoundView,
  StepPick,
  TaskNeedSummary,
  TaskStepSummary,
  TaskSummary,
  TaskViewSummary,
} from './WorkflowModels';

function onHost(hostId: string, id: string): string {
  const prefix = hostId + '/';
  return id.startsWith(prefix) ? id : prefix + id;
}

/** The conversation a workflow was started from, by its record alone and never by a title. */
export function workflowSourceId(task: TaskSummary): string | undefined {
  return task.from?.sessionId ? onHost(task.hostId, task.from.sessionId) : undefined;
}

export function activeWorkflow(task: TaskSummary): boolean {
  return task.status === 'running' && task.archivedAt === undefined;
}

/** It ended while the conversation it came from was in the archive, out of its reach. */
function waitsToReturn(task: TaskSummary, archivedAt: number | undefined): boolean {
  return task.status === 'done' && archivedAt !== undefined && (task.endedAt ?? 0) > archivedAt;
}

/**
 * The latest workflow of a conversation that goes with it: one that runs, or, with the conversation
 * archived, one whose result waits until it is taken out.
 */
export function newestWorkflow(
  tasks: ReadonlyArray<TaskSummary>,
  source: string,
  archivedAt?: number,
): TaskSummary | undefined {
  let latest: TaskSummary | undefined;
  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    if (task.archivedAt !== undefined || workflowSourceId(task) !== source) continue;
    if (task.status !== 'running' && !waitsToReturn(task, archivedAt)) continue;
    if (latest === undefined ||
      (task.status === latest.status ? task.createdAt > latest.createdAt : task.status === 'running')) {
      latest = task;
    }
  }
  return latest;
}

export interface RemoteStepOwner {
  task: TaskSummary;
  step: TaskStepSummary;
}

/**
 * Finds the workflow on another computer whose latest round of a step runs in `sessionId`.
 * Prefers a running workflow over a cancelled one, then the most recently updated.
 */
export function remoteStepTask(
  tasks: ReadonlyArray<TaskSummary>,
  sessionHostId: string,
  sessionId: string,
): RemoteStepOwner | undefined {
  if (sessionHostId.length === 0 || !sessionId.startsWith(sessionHostId + "/")) return undefined;
  let best: RemoteStepOwner | undefined;
  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    if (task.hostId === sessionHostId || task.archivedAt !== undefined) continue;
    if (task.status !== "running" && task.status !== "cancelled") continue;
    let matched: TaskStepSummary | undefined;
    for (let j = 0; j < task.steps.length; j++) {
      const step = task.steps[j];
      if (step.sessionId !== sessionId) continue;
      if (step.sessionRound !== undefined && step.sessionRound !== step.rounds) continue;
      matched = step;
      if (step.heldByUser !== undefined) break;
    }
    if (matched === undefined) continue;
    if (best === undefined ||
      (task.status === best.task.status
        ? task.updatedAt > best.task.updatedAt
        : task.status === "running")) {
      best = { task, step: matched };
    }
  }
  return best;
}

/** The conversation that was archived: this one, or the one that took it along. */
export function archivedRoot(
  id: string,
  find: (id: string) => SessionSummary | undefined,
): SessionSummary | undefined {
  const seen: Set<string> = new Set();
  let at: string | undefined = id;
  while (at !== undefined && !seen.has(at)) {
    seen.add(at);
    const session = find(at);
    if (session === undefined || session.archivedAt !== undefined) return session;
    at = session.parentId ? onHost(session.hostId, session.parentId) : undefined;
  }
  return undefined;
}

/** The conversations workflows were started from, as far as this device knows them. */
export class WorkflowSources {
  private readonly byId: Map<string, SessionSummary> = new Map();

  /** `others` have no row of their own in the list: archived conversations and Bot chats. */
  constructor(sessions: ReadonlyArray<SessionSummary>, others: ReadonlyArray<SessionSummary> = []) {
    for (let i = 0; i < others.length; i++) this.add(others[i]);
    for (let i = 0; i < sessions.length; i++) this.add(sessions[i]);
  }

  private add(session: SessionSummary): void {
    this.byId.set(onHost(session.hostId, session.id), session);
  }

  find(task: TaskSummary): SessionSummary | undefined {
    const id = workflowSourceId(task);
    return id === undefined ? undefined : this.byId.get(id);
  }

  /** When a conversation went into the archive, by itself or with the one it belongs to. */
  archivedAt(id: string): number | undefined {
    return archivedRoot(id, (one: string): SessionSummary | undefined => this.byId.get(one))?.archivedAt;
  }

  /**
   * Whether a workflow has left the list for its project's record: it was stopped, or its result
   * went back to the conversation it came from.
   */
  recorded(task: TaskSummary): boolean {
    if (task.status === 'cancelled' || task.status === 'dropped') return true;
    if (task.status !== 'done' || task.endedAt === undefined) return false;
    const source = this.find(task);
    return source !== undefined && !waitsToReturn(task, this.archivedAt(onHost(source.hostId, source.id)));
  }
}

/** A project's record, the last to end first. */
export function workflowRecord(
  tasks: ReadonlyArray<TaskSummary>,
  sources: WorkflowSources,
): TaskSummary[] {
  return tasks
    .filter((task: TaskSummary): boolean => task.archivedAt === undefined && sources.recorded(task))
    .sort((a: TaskSummary, b: TaskSummary): number =>
      (b.endedAt ?? b.updatedAt) - (a.endedAt ?? a.updatedAt) || (a.id < b.id ? -1 : 1));
}

/** A project's rows with each running workflow right below the conversation it came from. */
export class WorkflowPairs<T> {
  /** The rows without those workflows. One whose conversation has no row stays among them. */
  readonly rest: T[] = [];
  private readonly below: Map<string, T[]> = new Map();
  private readonly sessionIdOf: (row: T) => string | undefined;

  constructor(
    rows: ReadonlyArray<T>,
    taskOf: (row: T) => TaskSummary | undefined,
    sessionIdOf: (row: T) => string | undefined,
  ) {
    this.sessionIdOf = sessionIdOf;
    const listed: Set<string> = new Set();
    for (let i = 0; i < rows.length; i++) {
      const id = sessionIdOf(rows[i]);
      if (id !== undefined) listed.add(id);
    }
    for (let i = 0; i < rows.length; i++) {
      const task = taskOf(rows[i]);
      const source = task !== undefined && activeWorkflow(task) ? workflowSourceId(task) : undefined;
      if (source === undefined || !listed.has(source)) {
        this.rest.push(rows[i]);
        continue;
      }
      const runs = this.below.get(source) ?? [];
      runs.push(rows[i]);
      this.below.set(source, runs);
    }
  }

  /** The running workflows that go below a conversation's row. */
  runs(row: T): ReadonlyArray<T> {
    return this.below.get(this.sessionIdOf(row) ?? '') ?? [];
  }

  /** Some of `rest`, in the order they are shown, with their workflows back in place. */
  place(rows: ReadonlyArray<T>): T[] {
    const placed: T[] = [];
    for (let i = 0; i < rows.length; i++) placed.push(rows[i], ...this.runs(rows[i]));
    return placed;
  }
}

/** Whether a step began and never finished: its workflow, or an earlier step begun again, cut it. */
function wasCut(step: TaskStepSummary): boolean {
  return step.state !== 'done' && step.startedAt !== undefined;
}

/**
 * The step a workflow is at, by its place from 0: the one at work or waiting for someone, else the
 * one about to start. For one that stopped it is the step cut last, since a review may have sent it
 * back to an earlier step than the furthest it reached, which is all that `at` tells.
 */
function currentStepIndex(task: TaskSummary): number {
  const steps = task.steps;
  const open = steps.findIndex((step: TaskStepSummary): boolean =>
    step.state === 'running' || step.state === 'needs_you' || step.state === 'error');
  if (open >= 0) return open;
  let index = -1;
  if (task.status === 'running') {
    index = steps.findIndex((step: TaskStepSummary): boolean => step.state === 'waiting');
  } else if (task.status === 'cancelled' || task.status === 'dropped') {
    for (let i = 0; i < steps.length; i++) {
      if (!wasCut(steps[i])) continue;
      if (index < 0 || (steps[i].endedAt ?? 0) > (steps[index].endedAt ?? 0)) index = i;
    }
  }
  return index >= 0 ? index : (task.at ?? 1) - 1;
}

/** The step a workflow is at, or stopped at. */
export function currentWorkflowStep(task: TaskSummary): TaskStepSummary | undefined {
  return task.steps[currentStepIndex(task)];
}

/** The place of that step, from 1. */
export function workflowStepAt(task: TaskSummary): number {
  return currentStepIndex(task) + 1;
}

/**
 * The session a line for the current step goes to: that of a step at work or waiting for an answer,
 * never the conversation the workflow came from. Without one, the workflow keeps the line.
 */
export function workflowNoteSession(task: TaskSummary): string | undefined {
  const step = currentWorkflowStep(task);
  if (!task.from || step === undefined || (step.state !== 'running' && step.state !== 'needs_you')) return undefined;
  return step.sessionId && stepSessionKey(task.hostId, step.sessionId) !== workflowSourceId(task)
    ? step.sessionId : undefined;
}

/**
 * Whether stopping loses nothing, so it needs no question: still at its first step, which has made
 * nothing and waits for no review. What is not known yet counts as something to lose.
 */
export function canStopWorkflowImmediately(
  task: TaskSummary,
  outputs?: number,
  needs?: ReadonlyArray<TaskNeedSummary>,
): boolean {
  return activeWorkflow(task) && (task.at ?? 1) === 1 && outputs === 0 && needs !== undefined &&
    !needs.some((need: TaskNeedSummary): boolean => need.kind === 'review') &&
    !task.steps.some((step: TaskStepSummary): boolean => step.state === 'done' || step.rounds > 1);
}

/** How a step stands to someone reading, which an ended or unseen workflow changes. */
export type WorkflowStepLook = 'done' | 'now' | 'wait' | 'stuck' | 'unseen' | 'cut' | 'ahead';

export function workflowStepLook(task: TaskSummary, step: TaskStepSummary, away: boolean): WorkflowStepLook {
  if (step.state === 'done') return 'done';
  if (task.status !== 'running') return task.status !== 'done' && wasCut(step) ? 'cut' : 'ahead';
  if (step.state === 'waiting' || step.state === 'not_reached' || step.state === 'unknown') return 'ahead';
  if (away) return 'unseen';
  return step.state === 'needs_you' ? 'wait' : step.state === 'error' ? 'stuck' : 'now';
}

/** The first line of a text with words in it, without the Markdown that would open one. */
export function firstLine(text: string | undefined): string | undefined {
  const line = (text ?? '').split('\n').find((part: string): boolean => part.trim().length > 0);
  const plain = line?.replace(/^\s*(?:#{1,6}\s+|[-*+>]\s+|\d+[.)]\s+)/, '').trim();
  return plain ? plain : undefined;
}

/** The rounds of one step, or of all of them, the oldest first. */
export function workflowRounds(view: TaskViewSummary | undefined, stepId?: string): RoundView[] {
  return (view?.fullRounds ?? []).filter((round: RoundView): boolean =>
    stepId === undefined || round.stepId === stepId);
}

export function latestWorkflowRound(view: TaskViewSummary | undefined, stepId: string): RoundView | undefined {
  const rounds = workflowRounds(view, stepId);
  return rounds.length > 0 ? rounds[rounds.length - 1] : undefined;
}

/** What a step is for, from the workflow it follows. */
export function workflowStepPurpose(view: TaskViewSummary | undefined, stepId: string): string | undefined {
  const steps = view?.fullWorkflow?.steps ?? [];
  for (let i = 0; i < steps.length; i++) {
    if (steps[i].id === stepId) return firstLine(steps[i].prompt);
  }
  return undefined;
}

/** Whether the user does a step instead of an agent. */
export function isPersonStep(view: TaskViewSummary | undefined, stepId: string): boolean {
  return (view?.fullWorkflow?.steps ?? []).some((step): boolean => step.id === stepId && step.by === 'you');
}

function pickOf(picks: Record<string, StepPick> | undefined, stepId: string): StepPick | undefined {
  return picks !== undefined && Object.keys(picks).includes(stepId) ? picks[stepId] : undefined;
}

/** Who does a step, as far as it is settled: whoever did it last, or whom the user chose for it. */
export function workflowStepAgent(step: TaskStepSummary, view: TaskViewSummary | undefined): string | undefined {
  return latestWorkflowRound(view, step.id)?.by?.agentId ?? step.agentId ??
    (pickOf(view?.stepOverrides, step.id) ?? pickOf(view?.pins, step.id) ?? view?.lockedPick)?.agentId;
}

/** What came out of the whole of it, as the last step that said something put it. */
export function workflowConclusion(view: TaskViewSummary | undefined): string | undefined {
  const rounds = workflowRounds(view);
  for (let i = rounds.length - 1; i >= 0; i--) {
    const line = firstLine(rounds[i].note);
    if (line !== undefined) return line;
  }
  return undefined;
}
