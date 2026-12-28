// What a workflow says of itself where it meets its conversation: on the cards there, in Home and
// on its own page. The desktop puts it the same way.

import {
  currentWorkflowStep,
  firstLine,
  isPersonStep,
  latestWorkflowRound,
  workflowSourceId,
  workflowStepAgent,
  workflowStepAt,
  workflowStepName,
  workflowStepPurpose,
  yuyuActivityTitle,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  SessionSummary,
  StuckReason,
  TaskStepSummary,
  TaskSummary,
  TaskViewSummary,
  WorkflowStepLook,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { fill, returnCopy } from './YuyuWorkflowReturnText';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function chinese(language: string): boolean {
  return language.toLowerCase().startsWith('zh');
}

/** "38 min", "1 h 20 min", "45 s". */
export function workflowTook(ms: number, language: string): string {
  const zh = chinese(language);
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return seconds + (zh ? ' 秒' : ' s');
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const parts: string[] = [];
  if (hours > 0) parts.push(hours + (zh ? ' 小时' : ' h'));
  if (minutes > 0) parts.push(minutes + (zh ? ' 分钟' : ' min'));
  return parts.join(' ');
}

/** About how long a workflow takes: to five minutes under an hour, to a quarter of one above. */
export function workflowEstimate(ms: number, language: string): string {
  const minutes = ms / 60_000;
  const step = minutes < 60 ? 5 : 15;
  return workflowTook(Math.max(step, Math.round(minutes / step) * step) * 60_000, language);
}

/** How long something at work has been at it, which says little in its first minute. */
export function workflowSince(startedAt: number | undefined, now: number, language: string): string {
  const ms = startedAt === undefined ? 0 : now - startedAt;
  return ms < 60_000 ? returnCopy(language).justStarted : workflowTook(ms, language);
}

function dayOf(at: number): number {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function clock(at: number): string {
  const date = new Date(at);
  return date.getHours() + ':' + String(date.getMinutes()).padStart(2, '0');
}

/** The time with its day, or alone for today: "8:45", "Yesterday 13:52", "Dec 26, 8:45". */
export function workflowClock(at: number, now: number, language: string): string {
  const day = dayOf(at);
  if (day === dayOf(now)) return clock(at);
  if (day === dayOf(dayOf(now) - 3_600_000)) return fill(returnCopy(language).yesterday, 'time', clock(at));
  const date = new Date(at);
  const past = date.getFullYear() !== new Date(now).getFullYear();
  return chinese(language)
    ? (past ? date.getFullYear() + ' 年 ' : '') + (date.getMonth() + 1) + ' 月 ' + date.getDate() + ' 日 ' + clock(at)
    : MONTHS[date.getMonth()] + ' ' + date.getDate() + ', ' + (past ? date.getFullYear() + ', ' : '') + clock(at);
}

/** The time with its day: "Now", "Today 8:45", "Yesterday 13:52", "Dec 26, 8:45". */
export function workflowMoment(at: number, now: number, language: string): string {
  if (now - at < 60_000) return returnCopy(language).now;
  const time = workflowClock(at, now, language);
  return dayOf(at) === dayOf(now) ? fill(returnCopy(language).today, 'time', time) : time;
}

/** What the ring shows. While its computer is away, nothing is known to be at work. */
export function workflowRingStates(task: TaskSummary, away: boolean): string {
  return task.steps.map((step: TaskStepSummary): string =>
    away && (step.state === 'running' || step.state === 'needs_you' || step.state === 'error')
      ? 'waiting' : step.state).join(',');
}

/** How far it is, such as "2/4". */
export function workflowPlace(task: TaskSummary): string {
  return task.steps.length > 0 ? workflowStepAt(task) + '/' + task.steps.length : '';
}

/** The step a workflow is at or stopped at, by name; its title when it has none yet. */
export function workflowDoing(task: TaskSummary, view: TaskViewSummary | undefined, language: string): string {
  const step = currentWorkflowStep(task);
  return step === undefined ? task.title : workflowStepName(view, step, language);
}

export function workflowTabText(task: TaskSummary, language: string): string {
  const copy = returnCopy(language);
  if (task.status === 'cancelled' || task.status === 'dropped') return copy.tabStopped;
  if (task.status !== 'running' || task.steps.length === 0) return copy.workflow;
  return fill(copy.tabAt, 'at', String(workflowStepAt(task)), 'total', String(task.steps.length));
}

/** The switch's label read out, with what its ring only shows. */
export function workflowTabSpoken(task: TaskSummary, away: boolean, language: string): string {
  const copy = returnCopy(language);
  const need = workflowNeed(task);
  const state = task.status === 'done' ? copy.done : task.status !== 'running' ? '' : away ? copy.unseen
    : need === 'wait' ? copy.needsYou : need === 'stuck' ? copy.stuck : copy.running;
  const text = workflowTabText(task, language);
  return state.length > 0 ? text + (chinese(language) ? '，' : ', ') + state : text;
}

/** What a running workflow waits for, which its row, its card and the switch all say. */
export function workflowNeed(task: TaskSummary): 'wait' | 'stuck' | undefined {
  if (task.status !== 'running') return undefined;
  // A stuck step waits for the user as well; that it is stuck says more.
  if (task.error || task.steps.some((step: TaskStepSummary): boolean => step.state === 'error')) return 'stuck';
  return task.needsYou || task.steps.some((step: TaskStepSummary): boolean => step.state === 'needs_you')
    ? 'wait' : undefined;
}

export function workflowStuckText(
  reason: StuckReason | undefined,
  step: string,
  language: string,
): string | undefined {
  const copy = returnCopy(language);
  switch (reason) {
    case 'send_back_limit': return fill(copy.stuckSentBack, 'step', step);
    case 'no_report': return copy.stuckNoReport;
    case 'no_pick': return copy.stuckNoPick;
    case 'picks_refused': return copy.stuckPicks;
    case 'session_gone': return copy.stuckGone;
    case 'start_failed': return copy.stuckStart;
    case 'merge_failed': return copy.stuckMerge;
    default: return undefined;
  }
}

/** What a step at work does now: its plan's step, the name its agent gave it, or its last call. */
function doing(step: TaskStepSummary, session: SessionSummary | undefined, language: string): string | undefined {
  return firstLine(session?.plan?.current?.text) ?? firstLine(step.generatedTitle) ??
    firstLine(yuyuActivityTitle(session?.activity, chinese(language)));
}

/** The one line a step has for someone reading. */
export function workflowStepLine(
  step: TaskStepSummary,
  look: WorkflowStepLook,
  view: TaskViewSummary | undefined,
  session: SessionSummary | undefined,
  language: string,
): string | undefined {
  const purpose = workflowStepPurpose(view, step.id);
  const round = latestWorkflowRound(view, step.id);
  switch (look) {
    case 'done': return firstLine(round?.note) ?? firstLine(step.generatedTitle) ?? purpose;
    case 'now': return doing(step, session, language) ?? purpose;
    case 'unseen': {
      const last = doing(step, session, language);
      return last === undefined ? purpose : fill(returnCopy(language).before, 'doing', last);
    }
    case 'wait': return firstLine(step.question) ?? purpose;
    case 'stuck':
      return workflowStuckText(round?.stuck?.reason, workflowStepName(view, step, language), language) ?? purpose;
    case 'cut': return firstLine(step.generatedTitle) ?? returnCopy(language).cut;
    default: return undefined;
  }
}

/** Who does a step: an agent by its id, the user, or whoever is picked when it starts. */
export type WorkflowWho = string | 'you' | 'auto' | '';

/** Empty while the workflow was not read, so nobody is named by guess. */
export function workflowStepWho(step: TaskStepSummary, view: TaskViewSummary | undefined): WorkflowWho {
  if (isPersonStep(view, step.id)) return 'you';
  return workflowStepAgent(step, view) ?? (view === undefined ? '' : 'auto');
}

/** A row's second line: a word in front that stands out, and the rest of it. */
export interface WorkflowLine {
  lead: string;
  tone: 'ink' | 'att' | 'danger' | '';
  rest: string;
  /** How far one at work is, such as "2/4". A row that unfolds makes it its switch. */
  place?: string;
}

function joined(parts: ReadonlyArray<string>): string {
  return parts.filter((part: string): boolean => part.length > 0).join(' · ');
}

export function workflowLineText(line: WorkflowLine): string {
  return joined([line.lead, line.rest, line.place ?? '']);
}

/**
 * What a workflow's own row says. `away` is how long its computer has been out of reach, when it
 * is, and `ended` how long ago the workflow ended.
 */
export function workflowRowLine(
  task: TaskSummary,
  away: string | undefined,
  ended: string,
  language: string,
  view?: TaskViewSummary,
): WorkflowLine {
  const copy = returnCopy(language);
  if (task.status === 'done') {
    return { lead: copy.done, tone: 'ink', rest: workflowSourceId(task) === undefined ? ended : copy.kept };
  }
  if (task.status !== 'running') {
    return { lead: '', tone: '', rest: joined([task.status === 'dropped' ? copy.ended : copy.stopped, ended]) };
  }
  if (away !== undefined) return { lead: '', tone: '', rest: joined([copy.unseen, away]) };
  const rest = currentWorkflowStep(task) === undefined ? '' : workflowDoing(task, view, language);
  const place = workflowPlace(task);
  const need = workflowNeed(task);
  if (need === 'wait') return { lead: copy.needsYou, tone: 'att', rest, place };
  if (need === 'stuck') return { lead: copy.stuck, tone: 'danger', rest, place };
  return { lead: copy.running, tone: 'ink', rest, place };
}

/** Writing the result into a conversation moves it too, a moment after the workflow ended. */
const SETTLING = 5_000;

/**
 * What a conversation's row says of workflows: that it asks whether to start one, or what became
 * of the last it started, until the conversation goes on. One at work, or that waits for anything
 * else, says that instead. `when` puts the time the way the list does.
 */
export function sourceRowLine(
  session: SessionSummary,
  tasks: ReadonlyArray<TaskSummary>,
  state: 'asks' | 'busy' | 'quiet',
  when: (at: number) => string,
  language: string,
): WorkflowLine | undefined {
  const copy = returnCopy(language);
  if (state === 'asks') return { lead: copy.decide, tone: 'att', rest: copy.decideAbout };
  if (state === 'busy') return undefined;
  let last: TaskSummary | undefined;
  for (const task of tasks) {
    if (task.archivedAt === undefined && workflowSourceId(task) === session.id &&
      (last === undefined || task.createdAt > last.createdAt)) last = task;
  }
  if (last === undefined || last.status === 'running' || last.endedAt === undefined ||
    session.updatedAt > last.endedAt + SETTLING) return undefined;
  const time = when(last.endedAt);
  if (last.status === 'done') return { lead: copy.returned, tone: 'ink', rest: time };
  return { lead: '', tone: '', rest: joined([last.status === 'dropped' ? copy.ended : copy.stopped, time]) };
}
