import { isRunActive, isRunFailed, routineRunTime } from './RoutineModels';
import type { RoutineRun, RoutineRunPage } from './RoutineModels';

export interface RoutineResultRow {
  run: RoutineRun;
  first: boolean;
  daysAgo: number;
  at: number;
  unread: boolean;
  expand: boolean;
  failures: number;
  revision: number;
}

export interface RoutineResultPlan {
  rows: RoutineResultRow[];
  succeeded: number;
  failed: number;
  skipped: number;
  total: number;
}

export function routineResultTime(run: RoutineRun): number {
  return (run.trigger === 'catch-up' ? run.startedAt : undefined) ?? routineRunTime(run) ?? run.endedAt ?? 0;
}

function day(at: number): number {
  const date = new Date(at);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
}

// Match unseenEnded on the host. A skipped slot never consumes an unread result.
export function unreadRoutineEnd(run: RoutineRun): boolean {
  return !run.seen && (isRunFailed(run.status) || run.status === 'succeeded' ||
    run.status === 'cancelled' || run.status === 'interrupted');
}

// ArkUI retains the original builder arguments for an unchanged key. Compare the rendered fields
// without serializing large outputs into each key or including unrelated protocol metadata.
function sameResult(a: RoutineResultRow, b: RoutineResultRow): boolean {
  const x = a.run;
  const y = b.run;
  return a.first === b.first && a.daysAgo === b.daysAgo && a.at === b.at && a.unread === b.unread &&
    a.expand === b.expand && a.failures === b.failures && x.status === y.status && x.trigger === y.trigger &&
    x.sessionId === y.sessionId && x.startedAt === y.startedAt && x.endedAt === y.endedAt &&
    x.workingMs === y.workingMs && x.reason === y.reason && x.stopReason === y.stopReason &&
    x.count === y.count && x.pausePercent === y.pausePercent && x.error?.message === y.error?.message &&
    x.error?.detail === y.error?.detail && x.output === y.output;
}

export function routineResults(history: RoutineRun[], active: RoutineRun | undefined,
  unread: string[], now: number, previousPlan?: RoutineResultPlan,
  expansion?: Map<string, boolean>): RoutineResultPlan {
  const plan: RoutineResultPlan = { rows: [], succeeded: 0, failed: 0, skipped: 0, total: 0 };
  const ids = new Set<string>();
  const blue = new Set<string>(unread);
  const runs = history.slice();
  if (active) runs.unshift(active);
  runs.sort((a, b) => routineResultTime(b) - routineResultTime(a));
  const today = day(now);
  let previous = -Infinity;
  let streak: RoutineResultRow | undefined;
  let latest = true;
  for (const run of runs) {
    if (ids.has(run.id)) continue;
    ids.add(run.id);
    const at = routineResultTime(run);
    const daysAgo = today - day(at);
    const row: RoutineResultRow = { run, at, daysAgo, first: daysAgo !== previous,
      unread: blue.has(run.id), expand: expansion?.get(run.id) ?? (run.status === 'succeeded' && plan.succeeded === 0),
      failures: 0, revision: 0 };
    plan.rows.push(row);
    previous = daysAgo;
    if (isRunActive(run.status)) continue;
    if (run.status === 'skipped') {
      plan.skipped += Math.max(1, run.count);
      continue;
    }
    if (run.status === 'succeeded') plan.succeeded++;
    if (isRunFailed(run.status)) {
      plan.failed++;
      if (latest) streak = row;
      if (streak) streak.failures++;
    } else {
      streak = undefined;
    }
    latest = false;
  }
  if (previousPlan) {
    const previousRows = new Map<string, RoutineResultRow>();
    for (const row of previousPlan.rows) previousRows.set(row.run.id, row);
    for (const row of plan.rows) {
      const before = previousRows.get(row.run.id);
      if (before) row.revision = sameResult(row, before) ? before.revision : before.revision + 1;
    }
  }
  plan.total = plan.succeeded + plan.failed + plan.skipped;
  return plan;
}

export interface DisplayHistory extends RoutineRunPage {
  reachedEnd: boolean;
}

// A recent event can also be at the front of the cache. Only the oldest fetched
// run proves continuity with the cached tail. A host reporting the end wins.
export function routineHistoryForDisplay(fresh: RoutineRunPage, previous: DisplayHistory): DisplayHistory {
  const oldest = fresh.runs[fresh.runs.length - 1];
  if (fresh.older !== undefined && oldest) {
    const boundary = previous.runs.findIndex(run => run.id === oldest.id);
    if (boundary >= 0) {
      const seen = new Set<string>(fresh.runs.map(run => run.id));
      const tail = previous.runs.slice(boundary + 1).filter(run => !seen.has(run.id));
      // A run may have ended offline. Reusing the old cursor would skip its result.
      if (tail.length && !tail.some(run => isRunActive(run.status))) {
        return { runs: fresh.runs.concat(tail), older: previous.older, reachedEnd: previous.reachedEnd };
      }
    }
  }
  return { runs: fresh.runs.slice(), older: fresh.older, reachedEnd: fresh.older === undefined };
}

export interface RoutineHistory {
  runs: RoutineRun[];
  unread: string[];
  older?: number;
  complete: boolean;
}

// Count only runs actually returned in this read, never a cached last-run digest.
export async function readRoutineHistory(
  routineId: string, expected: number, read: (before?: number) => Promise<RoutineRunPage>,
  current: () => boolean, onPage?: (progress: RoutineHistory) => void,
): Promise<RoutineHistory> {
  const result: RoutineHistory = { runs: [], unread: [], complete: false };
  const ids = new Set<string>();
  const cursors = new Set<number>();
  while (current()) {
    const page = await read(result.older);
    if (!current()) return result;
    for (const run of page.runs) {
      if (run.routineId !== routineId || ids.has(run.id)) continue;
      ids.add(run.id);
      result.runs.push(run);
      if (unreadRoutineEnd(run)) result.unread.push(run.id);
    }
    result.older = page.older;
    // Publish the verified prefix even if the next request fails. Only a complete read may mark it seen.
    onPage?.(result);
    if (result.unread.length >= expected || page.older === undefined) {
      result.complete = result.unread.length === expected;
      return result;
    }
    if (cursors.has(page.older) || page.runs.length === 0) break;
    cursors.add(page.older);
  }
  return result;
}

export function resultPreview(text: string, expanded: boolean): string {
  if (expanded || text.length <= 512) return text;
  const end = text.charCodeAt(511);
  return text.slice(0, end >= 0xd800 && end <= 0xdbff ? 511 : 512) + '…';
}
