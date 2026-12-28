// Where the conversation a workflow was started from is now, and what to say and do while it is not
// simply there. Only its computer's own answer says that it is gone: one missing from the lists
// here was just not asked about yet.

import { workflowSourceId } from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  SessionSummary, TaskDeliverable, TaskSummary, TaskViewSummary,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { fill, returnCopy } from './YuyuWorkflowReturnText';

export type WorkflowSourceKind =
  'none' | 'missing' | 'checking' | 'here' | 'archived' | 'away' | 'deleted' | 'unknown';

export interface WorkflowSource {
  kind: WorkflowSourceKind;
  /** The workflow came from a conversation, or from before that was kept. */
  tied: boolean;
  /** The conversation, as far as this device knows it. */
  session?: SessionSummary;
}

/** What a computer said of a conversation its lists here do not hold. */
export type WorkflowSourceAnswer = '' | 'gone' | 'failed';

export function workflowSource(
  task: TaskSummary,
  view: TaskViewSummary | undefined,
  session: SessionSummary | undefined,
  archived: boolean,
  answer: WorkflowSourceAnswer,
  online: boolean,
): WorkflowSource {
  const id = workflowSourceId(task);
  const missing = id === undefined && view?.hasSourceRecord === false;
  const tied = id !== undefined || missing;
  if (!online) return { kind: 'away', tied, session };
  if (id === undefined) return { kind: missing ? 'missing' : view === undefined ? 'checking' : 'none', tied };
  if (session !== undefined) return { kind: archived ? 'archived' : 'here', tied, session };
  return { kind: answer === 'gone' ? 'deleted' : answer === 'failed' ? 'unknown' : 'checking', tied };
}

/** What became of the conversation, in place of its agent's mark. */
export function workflowSourceIcon(kind: WorkflowSourceKind): string {
  switch (kind) {
    case 'missing': return 'unlink';
    case 'archived': return 'archive';
    case 'away': return 'wifi-off';
    case 'deleted': return 'trash';
    case 'unknown': return 'help';
    default: return '';
  }
}

export function workflowSourceName(source: WorkflowSource, language: string): string {
  return source.session?.title || returnCopy(language).source;
}

export type WorkflowRemedy = 'restore' | 'reconnect' | 'carry' | 'start' | 'retry';

/** What is missing of that conversation, with the one thing to do about it. */
export interface WorkflowLack {
  icon: string;
  title: string;
  detail: string;
  remedy: WorkflowRemedy;
}

/** Undefined while the conversation is simply there. */
export function workflowLack(
  source: WorkflowSource,
  task: TaskSummary,
  outputs: number,
  computer: string,
  language: string,
): WorkflowLack | undefined {
  const copy = returnCopy(language);
  const icon = workflowSourceIcon(source.kind);
  const ended = task.status === 'cancelled' || task.status === 'dropped';
  switch (source.kind) {
    case 'archived':
      return { icon, title: copy.archived, detail: ended ? copy.archivedBody : copy.archivedReturns, remedy: 'restore' };
    case 'away':
      return {
        icon, title: fill(copy.offline, 'name', computer), detail: source.tied ? copy.offlineBoth : copy.offlineBody,
        remedy: 'reconnect',
      };
    case 'deleted':
      return {
        icon, title: copy.deleted, detail: outputs > 0 ? copy.deletedBody : copy.deletedEmpty,
        remedy: outputs > 0 ? 'carry' : 'start',
      };
    case 'missing':
      return { icon, title: copy.missing, detail: copy.missingBody, remedy: outputs > 0 ? 'carry' : 'start' };
    case 'unknown':
      return { icon, title: copy.unchecked, detail: '', remedy: 'retry' };
    default:
      return undefined;
  }
}

/** The sentences of a text, each to start a line of its own rather than after a word or two of the last. */
export function sentencesOf(text: string): string[] {
  return text.replace(/([。！？]|[.!?](?=\s))\s*(?=\S)/g, '$1\n').split('\n');
}

export function workflowRemedyText(remedy: WorkflowRemedy, busy: boolean, language: string): string {
  const copy = returnCopy(language);
  switch (remedy) {
    case 'restore': return copy.restore;
    case 'reconnect': return busy ? copy.connecting : copy.reconnect;
    case 'carry': return copy.carry;
    case 'start': return copy.newConversation;
    default: return copy.retry;
  }
}

/** The line a new conversation about the results starts with, and what it takes along that is no document. */
export function carriedDraft(title: string, outputs: ReadonlyArray<TaskDeliverable>, language: string): string {
  const lines = [fill(returnCopy(language).carryDraft, 'title', title)];
  for (let i = 0; i < outputs.length; i++) {
    const output = outputs[i];
    if (output.kind === 'document') continue;
    const place = output.kind === 'file' ? output.path : output.url;
    const named = output.kind === 'link' ? output.title : undefined;
    const line = [named, place].filter((part: string | undefined): boolean => !!part).join(' ');
    if (line.length > 0) lines.push(line);
  }
  return lines.join('\n');
}
