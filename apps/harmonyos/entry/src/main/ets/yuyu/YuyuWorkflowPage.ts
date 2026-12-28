// What a workflow's own page says: where it came from, how it stands, its steps as cards and as
// nodes of its chart, and what one of them did. The desktop and the iPhone say the same.

import {
  latestWorkflowRound,
  workflowLocaleName,
  workflowOutcomeName,
  workflowRounds,
  workflowStepAt,
  workflowStepLook,
  workflowStepName,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  ArrowView,
  DiffFile,
  RoundView,
  SessionSummary,
  SessionThread,
  TaskDeliverable,
  TaskFlowEdge,
  TaskNote,
  TaskStepSummary,
  TaskSummary,
  TaskViewSummary,
  ThreadEntry,
  ToolKind,
  WorkflowOutcome,
  WorkflowStep,
  WorkflowStepLook,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { fill, returnCopy } from './YuyuWorkflowReturnText';
import type { WorkflowSource, WorkflowSourceKind } from './YuyuWorkflowSource';
import {
  workflowClock, workflowDoing, workflowMoment, workflowNeed, workflowSince, workflowStepLine, workflowStepWho,
  workflowTook,
} from './YuyuWorkflowWords';
import type { WorkflowWho } from './YuyuWorkflowWords';

/** Where it came from and when it started, under its name. */
export function workflowOrigin(
  source: WorkflowSource,
  task: TaskSummary,
  view: TaskViewSummary | undefined,
  now: number,
  language: string,
): string {
  const copy = returnCopy(language);
  const from = source.session !== undefined ? fill(copy.startedFrom, 'name', source.session.title || copy.source)
    : source.kind === 'missing' ? copy.noSource : source.kind === 'deleted' ? copy.deleted
    : workflowLocaleName(view, task, language);
  return [from, workflowClock(task.createdAt, now, language)]
    .filter((part: string): boolean => part.length > 0).join(' · ');
}

/** How it stands: what it does, large, between a word before it and a line under it. */
export interface WorkflowStand {
  small: string;
  tone: 'plain' | 'att' | 'danger';
  big: string;
  /** How far it is, and what there is to say beside that. */
  line: string;
}

export function workflowStand(
  task: TaskSummary,
  view: TaskViewSummary | undefined,
  source: WorkflowSourceKind,
  away: boolean,
  now: number,
  language: string,
): WorkflowStand {
  const copy = returnCopy(language);
  const total = String(task.steps.length);
  const at = fill(copy.stepOf, 'at', String(workflowStepAt(task)), 'total', total);
  const joined = (place: string, note: string): string => note.length > 0 ? place + ' · ' + note : place;
  const ended = task.endedAt ?? lastEnd(view);
  const moment = ended === undefined ? '' : workflowMoment(ended, now, language);
  if (task.status === 'done') {
    const note = source === 'here' ? inLine(copy.returnedTo, language)
      : source === 'archived' || source === 'deleted' || source === 'missing' ? inLine(copy.kept, language) : moment;
    const line = joined(task.steps.length === 1 ? copy.stepOne : fill(copy.steps, 'n', total), note);
    return ended === undefined
      ? { small: copy.workflow, tone: 'plain', big: copy.finishedAll, line }
      : { small: copy.doneIn, tone: 'plain', big: workflowTook(ended - task.createdAt, language), line };
  }
  const big = workflowDoing(task, view, language);
  if (task.status === 'cancelled' || task.status === 'dropped') {
    const stopped = task.status === 'cancelled';
    const made = (view?.deliverables ?? []).length > 0 ||
      task.steps.some((step: TaskStepSummary): boolean => step.state === 'done');
    return {
      small: stopped ? copy.stoppedOn : copy.endedOn, tone: 'plain', big,
      line: joined(at, stopped && made ? inLine(copy.allKept, language) : moment),
    };
  }
  if (away) return { small: copy.wasOn, tone: 'plain', big, line: joined(at, inLine(copy.unseen, language)) };
  const need = workflowNeed(task);
  return {
    small: need === 'stuck' ? copy.stuck : need === 'wait' ? copy.needsYou : copy.workingOn,
    tone: need === 'stuck' ? 'danger' : need === 'wait' ? 'att' : 'plain', big,
    line: joined(at, workflowSince(task.createdAt, now, language)),
  };
}

function lastEnd(view: TaskViewSummary | undefined): number | undefined {
  let last: number | undefined;
  for (const round of workflowRounds(view)) {
    if (round.endedAt !== undefined && (last === undefined || round.endedAt > last)) last = round.endedAt;
  }
  return last;
}

/** A sentence's words behind another, where English starts them small. */
function inLine(words: string, language: string): string {
  return language.toLowerCase().startsWith('zh') ? words : words.substring(0, 1).toLowerCase() + words.substring(1);
}

/** What a step made: the document its last round handed in, or the changes that stand so far. */
export interface WorkflowOutput {
  kind: 'document' | 'changes';
  roundId: string;
  artifactId: string;
  version: number;
  title: string;
}

/** What the page says of one step. */
export interface WorkflowStepRow {
  id: string;
  name: string;
  who: WorkflowWho;
  look: WorkflowStepLook;
  /** Who does it, in words, and which time this is once it was sent back. */
  under: string;
  line: string;
  startedAt?: number;
  endedAt?: number;
  output?: WorkflowOutput;
  tap: 'unfold' | 'pick' | '';
}

function workflowStepOf(view: TaskViewSummary | undefined, stepId: string): WorkflowStep | undefined {
  return view?.fullWorkflow?.steps.find((step: WorkflowStep): boolean => step.id === stepId);
}

/** The last step that came to work whose hand-in is its changes to the files. */
function lastWriterOf(view: TaskViewSummary | undefined): string {
  const steps = view?.fullWorkflow?.steps ?? [];
  for (let i = steps.length - 1; i >= 0; i--) {
    if (steps[i].by === 'agent' && steps[i].handIn !== 'document' && steps[i].reviewOf.length === 0 &&
      latestWorkflowRound(view, steps[i].id) !== undefined) return steps[i].id;
  }
  return '';
}

/** `changed` says that the workflow's own worktree holds changes, which are of the last step that writes them. */
export function workflowStepRow(
  step: TaskStepSummary,
  task: TaskSummary,
  view: TaskViewSummary | undefined,
  away: boolean,
  changed: boolean,
  agentName: (agentId: string) => string,
  session: SessionSummary | undefined,
  language: string,
): WorkflowStepRow {
  const copy = returnCopy(language);
  const look = workflowStepLook(task, step, away);
  const who = workflowStepWho(step, view);
  const made = workflowStepOf(view, step.id);
  const last = latestWorkflowRound(view, step.id);
  const names = who === 'you' ? copy.yours : who === 'auto' ? copy.autoAgent : who.length > 0 ? agentName(who) : '';
  const round = step.rounds > 1 ? fill(copy.round, 'n', String(step.rounds)) : '';
  let output: WorkflowOutput | undefined;
  if (last?.document !== undefined) {
    output = {
      kind: 'document', roundId: last.id, artifactId: last.document.artifactId, version: last.document.version,
      title: last.document.title,
    };
  } else if (changed && lastWriterOf(view) === step.id) {
    output = {
      kind: 'changes', roundId: '', artifactId: '', version: 0,
      title: look === 'done' ? copy.codeChanges : copy.changes,
    };
  }
  return {
    id: step.id,
    name: workflowStepName(view, step, language),
    who,
    look,
    under: [names, round].filter((part: string): boolean => part.length > 0).join(' · '),
    line: look === 'now' && last?.state === 'picking'
      ? copy.picking : workflowStepLine(step, look, view, session, language) ?? '',
    startedAt: step.startedAt,
    endedAt: step.endedAt,
    output,
    tap: look !== 'ahead' ? (view === undefined ? '' : 'unfold')
      : task.status === 'running' && !away && made?.by === 'agent' ? 'pick' : '',
  };
}

/** How a step stands, at the end of its card and on its node. */
export interface WorkflowStepEnd {
  text: string;
  tone: 'plain' | 'ink' | 'ok' | 'att' | 'danger';
  dots: boolean;
}

export function workflowStepEnd(row: WorkflowStepRow, now: number, language: string): WorkflowStepEnd {
  const copy = returnCopy(language);
  switch (row.look) {
    case 'done': {
      const text = row.startedAt === undefined || row.endedAt === undefined
        ? '' : workflowTook(row.endedAt - row.startedAt, language);
      return { text, tone: 'ok', dots: false };
    }
    case 'now': return { text: workflowSince(row.startedAt, now, language), tone: 'ink', dots: true };
    case 'wait': return { text: copy.needsYou, tone: 'att', dots: false };
    case 'stuck': return { text: copy.stuck, tone: 'danger', dots: false };
    case 'unseen': return { text: copy.stepUnseen, tone: 'plain', dots: false };
    case 'cut': return { text: copy.stoppedHere, tone: 'plain', dots: false };
    default: return { text: copy.notStarted, tone: 'plain', dots: false };
  }
}

/** One kind of work a step did, and how much of it. */
export interface WorkflowWork {
  kind: ToolKind;
  count: number;
  added: number;
  removed: number;
}

/** A round before the last one. */
export interface WorkflowPastRound {
  id: string;
  text: string;
  /** The session it ran in, by its full id; empty without one. */
  sessionId: string;
}

function fullSessionId(hostId: string, id: string | undefined): string {
  if (id === undefined || id.length === 0) return '';
  return id.startsWith(hostId + '/') ? id : hostId + '/' + id;
}

/** The session a step works in. What the conversation the workflow came from did is no step's own. */
export function workflowStepSession(task: TaskSummary, view: TaskViewSummary | undefined, stepId: string): string {
  const step = task.steps.find((one: TaskStepSummary): boolean => one.id === stepId);
  const id = fullSessionId(task.hostId, latestWorkflowRound(view, stepId)?.sessionId ?? step?.sessionId);
  return id === fullSessionId(task.hostId, task.from?.sessionId ?? view?.from?.sessionId) ? '' : id;
}

export function workflowPastRounds(
  task: TaskSummary,
  view: TaskViewSummary | undefined,
  stepId: string,
  language: string,
): WorkflowPastRound[] {
  const copy = returnCopy(language);
  return workflowRounds(view, stepId).slice(0, -1).map((round: RoundView): WorkflowPastRound => {
    const sentBack = workflowRounds(view).some((one: RoundView): boolean => one.sentBack?.roundId === round.id);
    const outcome = sentBack ? copy.sentBack
      : round.outcome === undefined ? '' : workflowOutcomeName(view, stepId, round.outcome, language);
    const took = round.startedAt === undefined || round.endedAt === undefined
      ? '' : workflowTook(round.endedAt - round.startedAt, language);
    return {
      id: round.id,
      text: [fill(copy.round, 'n', String(round.n)), outcome, took]
        .filter((part: string): boolean => part.length > 0).join(' · '),
      sessionId: fullSessionId(task.hostId, round.sessionId),
    };
  });
}

/** What the user wrote in a step's session, without what the workflow or other sessions sent there. */
export function workflowTyped(thread: SessionThread | undefined): string[] {
  return (thread?.entries ?? []).filter((entry: ThreadEntry): boolean =>
    entry.kind === 'user' && entry.kettu !== true && entry.kettuEvent === undefined && entry.approval !== true &&
    entry.fromSessionId === undefined && entry.fromBot === undefined && entry.fromHandoff === undefined)
    .map((entry: ThreadEntry): string => (entry.text ?? '').trim());
}

/**
 * What the user told a step: sending a review back, as a note while it ran, and in its session. A
 * note from between two steps goes with the one that began after it.
 */
export function workflowStepSaid(
  view: TaskViewSummary | undefined,
  stepId: string,
  typed: ReadonlyArray<string>,
): string[] {
  const rounds = workflowRounds(view, stepId);
  if (rounds.length === 0) return typed.filter((text: string): boolean => text.length > 0);
  const start = rounds[0].startedAt ?? Number.MAX_VALUE;
  const end = rounds[rounds.length - 1].endedAt ?? Number.MAX_VALUE;
  const since = workflowRounds(view).reduce((last: number, round: RoundView): number =>
    round.endedAt !== undefined && round.endedAt <= start ? Math.max(last, round.endedAt) : last, 0);
  const said = rounds.map((round: RoundView): string =>
    round.sentBack?.by === 'person' ? (round.sentBack.note ?? '').trim() : '');
  said.push(...(view?.notes ?? []).filter((note: TaskNote): boolean => note.at >= since && note.at <= end)
    .map((note: TaskNote): string => note.text.trim()));
  said.push(...typed);
  return said.filter((text: string): boolean => text.length > 0);
}

const COUNTED: ToolKind[] = ['read', 'search', 'fetch', 'edit', 'execute'];

function diffsOf(entry: ThreadEntry): DiffFile[] {
  return entry.tool?.diffs ?? (entry.tool?.diff === undefined ? [] : [entry.tool.diff]);
}

/** Counts what a step's session did. Without its earlier part a count would be wrong, so there is none. */
export function workflowStepWork(thread: SessionThread | undefined): WorkflowWork[] {
  if (thread === undefined || thread.older !== undefined) return [];
  const work = new Map<ToolKind, WorkflowWork>();
  const files = new Map<ToolKind, Set<string>>();
  for (const entry of thread.entries) {
    const tool = entry.kind === 'tool' ? entry.tool : undefined;
    if (tool === undefined || tool.status !== 'done') continue;
    const diffs = diffsOf(entry);
    const changes = diffs.length > 0 || tool.category === 'delete' || tool.category === 'move';
    const kind: ToolKind = changes ? 'edit' : tool.category ?? 'other';
    if (!COUNTED.includes(kind)) continue;
    const sum = work.get(kind) ?? { kind, count: 0, added: 0, removed: 0 };
    work.set(kind, sum);
    if (kind !== 'read' && kind !== 'edit') {
      sum.count++;
      continue;
    }
    // A file read or changed twice is one file.
    const seen = files.get(kind) ?? new Set<string>();
    files.set(kind, seen);
    if (diffs.length === 0) seen.add(tool.locations?.[0] ?? tool.target ?? tool.id);
    for (const diff of diffs) {
      seen.add(diff.path);
      sum.added += diff.added;
      sum.removed += diff.removed;
    }
    sum.count = seen.size;
  }
  return Array.from(work.values());
}

/** What it made that no step's card shows already. */
export function workflowLeftOutputs(view: TaskViewSummary | undefined): TaskDeliverable[] {
  const shown = new Set<string>();
  for (const step of view?.summary.steps ?? []) {
    const document = latestWorkflowRound(view, step.id)?.document;
    if (document !== undefined) shown.add(document.artifactId);
  }
  return (view?.deliverables ?? []).filter((output: TaskDeliverable): boolean =>
    output.kind !== 'document' || output.artifactId === undefined || !shown.has(output.artifactId));
}

/** An arrow back in words: its outcome, how often it was and may be taken. */
export interface WorkflowBackWords {
  name: string;
  times: string;
  /** Both in one short line, for an arrow without room for two. */
  short: string;
  usedUp: boolean;
}

export function workflowBackWords(view: TaskViewSummary, edge: TaskFlowEdge, language: string): WorkflowBackWords {
  const copy = returnCopy(language);
  const arrow = (view.arrows ?? []).find((one: ArrowView): boolean => one.from === edge.from &&
    (edge.outcomes.length === 0 ? one.outcome === '' : edge.outcomes.includes(one.outcome)));
  const outcome = workflowStepOf(view, edge.from)?.outcomes.find((one: WorkflowOutcome): boolean =>
    edge.outcomes.includes(one.name));
  const taken = arrow?.taken ?? 0;
  const limit = arrow?.limit ?? outcome?.limit ?? view.fullWorkflow?.sendBackLimit ?? 0;
  const name = edgeName(view, edge, language);
  const times = limit <= 0 ? ''
    : taken === 0 ? fill(copy.upTo, 'n', String(limit))
    : fill(copy.used, 'taken', String(taken), 'limit', String(limit));
  const short = taken > 0 && limit > 0 ? name + ' (' + taken + '/' + limit + ')' : name;
  return { name, times, short: short.trim(), usedUp: limit > 0 && taken >= limit };
}

export function edgeName(view: TaskViewSummary, edge: TaskFlowEdge, language: string): string {
  return edge.outcomes.map((outcome: string): string => workflowOutcomeName(view, edge.from, outcome, language))
    .join(' / ');
}
