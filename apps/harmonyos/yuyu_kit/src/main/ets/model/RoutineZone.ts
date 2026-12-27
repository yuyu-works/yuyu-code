import { nextScheduleRuns, scheduleProblem, SCHEDULE_DAY_MS } from './RoutineModels';
import type { RoutineSchedule, ScheduleProblem } from './RoutineModels';

export type ZoneOffset = (at: number) => number;

export interface RoutinePreview {
  times: number[];
  problem?: ScheduleProblem;
}

export function routineZone(schedule: RoutineSchedule, host?: string): string {
  if (schedule.kind !== 'every' && schedule.kind !== 'unknown' && schedule.timeZone) return schedule.timeZone;
  return host ?? '';
}

const intervalSteps: number[] = [5, 10, 15, 20, 30, 60, 120, 180, 240, 360, 480, 720];

export function stepRoutineInterval(minutes: number, direction: number): number {
  if (direction > 0) return intervalSteps.find(step => step > minutes) ?? minutes;
  if (direction < 0) {
    for (let i = intervalSteps.length - 1; i >= 0; i--) {
      if (intervalSteps[i] < minutes) return intervalSteps[i];
    }
  }
  return minutes;
}

export function untilNext(ms: number): number {
  return Math.max(0, Math.floor(ms / (ms >= 3600000 ? 3600000 : 60000)));
}

// The existing calculator enumerates calendar slots at zero offset. Resolve each slot separately:
// an overlap runs once at the first occurrence, a missing time runs at the end of the gap.
export function routineInstant(wall: number, offset: ZoneOffset): number {
  const before = offset(wall - SCHEDULE_DAY_MS);
  const after = offset(wall + SCHEDULE_DAY_MS);
  if (before === after) return wall - before;
  const early = wall - Math.max(before, after);
  const late = wall - Math.min(before, after);
  if (early + offset(early) === wall) return early;
  if (late + offset(late) === wall) return late;
  let low = early;
  let high = late;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (mid + offset(mid) >= wall) high = mid;
    else low = mid;
  }
  return high;
}

export function previewSchedule(schedule: RoutineSchedule, now: number, offset: ZoneOffset): RoutinePreview {
  const elapsed = schedule.kind === 'every';
  const start = elapsed ? now : now + offset(now);
  const problem = scheduleProblem(schedule, start, 0);
  if (problem && problem.kind !== 'past') return { times: [], problem };
  const count = schedule.kind === 'cron' ? 200 : 4;
  const slots = nextScheduleRuns(schedule, start, count, Infinity, 0);
  const times: number[] = [];
  for (const slot of slots) {
    const at = elapsed ? slot.at : routineInstant(slot.at, offset);
    // scheduleProblem checks the local interval. Distinct wall slots can coincide in a DST gap.
    if (at <= now || (times.length && at <= times[times.length - 1])) continue;
    times.push(at);
    if (times.length === 3) break;
  }
  if (!times.length && schedule.kind === 'once') return { times, problem: { field: 'time', kind: 'past' } };
  return { times };
}
