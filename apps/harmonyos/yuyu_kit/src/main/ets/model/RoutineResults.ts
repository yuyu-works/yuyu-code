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

export function routineResults(history: RoutineRun[], active: RoutineRun | undefined,
  unread: string[], now: number): RoutineResultPlan {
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
      unread: blue.has(run.id), expand: run.status === 'succeeded' && plan.succeeded === 0, failures: 0 };
    plan.rows.push(row);
    previous = daysAgo;
    if (isRunActive(run.status)) continue;
    if (run.status === 'skipped') {
      plan.skipped += Math.max(1, run.count);
      plan.total += Math.max(1, run.count);
      continue;
    }
    plan.total++;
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
  return plan;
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
