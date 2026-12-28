// A project's record: the workflows that were stopped or gave their result back, out of the list
// but never lost.

import {
  homeProjectFoldKey, workflowRecord, WorkflowSources, workflowStepAt,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type { SessionSummary, TaskSummary } from '../../../../../yuyu_kit/src/main/ets/index';
import { fill, returnCopy } from './YuyuWorkflowReturnText';
import { workflowMoment } from './YuyuWorkflowWords';

/** Holds when this version first ran on a device, and 0 once its user knows of the record. */
export const RECORD_SINCE_KEY = 'yuyu.workflowRecordSince';
export const RECORD_SINCE_UNSET = -1;

export interface RecordedWorkflow {
  task: TaskSummary;
  /** The conversation it came from, as far as this device knows it. */
  source?: SessionSummary;
}

/** The records of all projects, by the key their folder has in the list, the last to end first. */
export function workflowRecords(
  tasks: ReadonlyArray<TaskSummary>,
  sources: WorkflowSources,
): Map<string, RecordedWorkflow[]> {
  const records = new Map<string, RecordedWorkflow[]>();
  for (const task of workflowRecord(tasks, sources)) {
    const source = sources.find(task);
    const folder = source?.scratch === true ? '' : source?.projectPath || task.projectPath;
    const key = homeProjectFoldKey(task.hostId, folder.length > 0 ? folder : null);
    const list = records.get(key) ?? [];
    list.push({ task, source });
    records.set(key, list);
  }
  return records;
}

/** The records of all projects, worked out again only when what they are made of was replaced. */
export class WorkflowRecords {
  private from: ReadonlyArray<ReadonlyArray<object>> = [];
  private byProject: Map<string, RecordedWorkflow[]> = new Map();

  /** Of a conversation that is in several of the lists, the last one counts. */
  read(
    tasks: ReadonlyArray<TaskSummary>,
    ...lists: ReadonlyArray<SessionSummary>[]
  ): WorkflowRecords {
    const from: ReadonlyArray<object>[] = [tasks, ...lists];
    if (from.length !== this.from.length || from.some((list, index): boolean => list !== this.from[index])) {
      this.from = from;
      const sessions: SessionSummary[] = [];
      for (const list of lists) sessions.push(...list);
      this.byProject = workflowRecords(tasks, new WorkflowSources(sessions));
    }
    return this;
  }

  /** Of a project, or of what belongs to none. */
  of(hostId: string, path: string | null): RecordedWorkflow[] {
    return this.byProject.get(homeProjectFoldKey(hostId, path)) ?? [];
  }
}

/**
 * Says once where the stopped workflows went that an earlier version left in the list, and that
 * what they were started from is back in its place. Empty when there is nothing to say.
 */
export function movedNotice(
  record: ReadonlyArray<RecordedWorkflow>,
  since: number,
  language: string,
): string[] {
  if (since <= 0) return [];
  const names = new Map<string, string>();
  let moved = 0;
  for (const run of record) {
    if (run.task.status === 'done' || (run.task.endedAt ?? run.task.updatedAt) >= since) continue;
    moved++;
    if (run.source !== undefined && run.source.archivedAt === undefined) names.set(run.source.id, run.source.title);
  }
  if (moved === 0) return [];
  const copy = returnCopy(language);
  const lines = [moved === 1 ? copy.movedOne : fill(copy.moved, 'n', String(moved))];
  if (names.size === 1) lines.push(fill(copy.backOne, 'name', Array.from(names.values())[0]));
  else if (names.size > 1) lines.push(copy.backAll);
  return lines;
}

/** The second line of a workflow in the record: "Stopped at step 2 · Today 8:45 · From ...". */
export function recordLine(run: RecordedWorkflow, now: number, language: string): string {
  const copy = returnCopy(language);
  const task = run.task;
  const end = task.status === 'done' ? copy.done
    : task.status === 'dropped' ? copy.cutShort : fill(copy.cutAt, 'at', String(workflowStepAt(task)));
  const parts = [end, workflowMoment(task.endedAt ?? task.updatedAt, now, language)];
  if (run.source !== undefined) parts.push(fill(copy.startedFrom, 'name', run.source.title));
  return parts.join(' · ');
}

/** What a search finds in a record: by a workflow's name or its branch, as in the list. */
export function searchRecord(record: ReadonlyArray<RecordedWorkflow>, query: string): RecordedWorkflow[] {
  const needle = query.trim().toLowerCase();
  return needle.length === 0 ? [] : record.filter((run: RecordedWorkflow): boolean =>
    [run.task.title, run.task.branch ?? ''].some((text: string): boolean => text.toLowerCase().includes(needle)));
}

export function recordLabel(count: number, language: string): string {
  const copy = returnCopy(language);
  return count === 1 ? copy.recordOne : fill(copy.recordCount, 'n', String(count));
}
