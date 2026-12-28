import assert from 'node:assert/strict';
import test from 'node:test';
import { parseRoutineList, encodeRoutineUpdateChanges } from '../../../entry/src/main/ets/state/RoutineProtocol.ts';
import { previewSchedule, routineZone, stepRoutineInterval, untilNext } from '../main/ets/model/RoutineZone.ts';

const hour = 3600000;
const ny = at => at < Date.parse('2026-03-08T07:00Z') || at >= Date.parse('2026-11-01T06:00Z') ? -5 * hour : -4 * hour;

test('host fallback is kept apart from the explicit schedule zone on the wire', () => {
  for (const schedule of [{ kind: 'once', at: '2026-12-30T01:00' }, { kind: 'weekly', days: [3], time: '04:00' },
    { kind: 'cron', expression: '0 1 * * *' }, { kind: 'every', minutes: 20, from: 100 }]) {
    for (const explicit of [false, true]) {
      if (explicit && schedule.kind !== 'every') schedule.timeZone = 'Asia/Kathmandu';
      const obj = { timeZone: 'America/New_York', routines: [{ id: 'r', trigger: { schedule } }] };
      const row = parseRoutineList(obj, 'h').routines[0];
      assert.equal(routineZone(row.trigger.schedule, row.hostTimeZone), schedule.timeZone ?? obj.timeZone);
      assert.deepEqual(encodeRoutineUpdateChanges({ schedule: row.trigger.schedule }).trigger.schedule, schedule);
    }
  }
});

test('use wall time through gaps and overlaps and elapsed time for intervals', () => {
  const now = Date.parse('2026-03-07T00:00Z');
  for (const schedule of [{ kind: 'weekly', days: [0,1,2,3,4,5,6], time: '02:30' },
    { kind: 'cron', expression: '30 2 * * *' }]) {
    assert.deepEqual(previewSchedule(schedule, now, ny).times,
      ['07T07:30', '08T07:00', '09T06:30'].map(day => Date.parse('2026-03-' + day + 'Z')));
  }
  const once = { kind: 'once', at: '2026-11-01T01:30' };
  assert.equal(previewSchedule(once, Date.parse('2026-11-01T06:10Z'), ny).problem.kind, 'past');
  assert.deepEqual(previewSchedule(once, now, ny).times, [Date.parse('2026-11-01T05:30Z')]);
  const at = Date.parse('2026-03-08T06:50Z');
  assert.deepEqual(previewSchedule({ kind: 'every', from: at, minutes: 30 }, at, ny).times,
    [at + hour / 2, at + hour, at + hour * 1.5]);
});

test('future and invalid schedules, clock rounding and phone fallback', () => {
  const now = Date.parse('2026-12-27T10:00Z');
  const s = { kind: 'once', at: '2026-12-27T12:00' };
  assert.equal(previewSchedule(s, now, () => 8 * hour).problem.kind, 'past');
  assert.equal(previewSchedule(s, now, ny).times[0], now + 7 * hour);
  assert.equal(routineZone(s, undefined), '');
  assert.equal(previewSchedule({ kind: 'cron', expression: '* * * * *' }, now, ny).problem.kind, 'frequent');
  assert.equal(previewSchedule({ kind: 'weekly', time: '08:30', days: [] }, now, ny).problem.kind, 'empty');
  assert.equal(untilNext(2.99 * hour), 2);
  assert.equal(untilNext(179999), 2);
});

test('spring cron collisions run once and the second autumn hour still previews three days', () => {
  const spring = previewSchedule({ kind: 'cron', expression: '0,30 2 * * *' }, Date.parse('2026-03-08T06:10Z'), ny);
  assert.equal(spring.problem, undefined);
  assert.deepEqual(spring.times, ['08T07:00', '09T06:00', '09T06:30'].map(v => Date.parse('2026-03-' + v + 'Z')));
  const fall = Date.parse('2026-11-01T06:10Z');
  for (const schedule of [{ kind: 'weekly', days: [0, 1, 2, 3, 4, 5, 6], time: '01:30' },
    { kind: 'cron', expression: '30 1 * * *' }]) {
    assert.deepEqual(previewSchedule(schedule, fall, ny).times,
      [2, 3, 4].map(day => Date.parse('2026-11-0' + day + 'T06:30Z')));
  }
});

test('interval steps move from a custom duration to its nearest neighbors and stop at both ends', () => {
  const steps = [5, 10, 15, 20, 30, 60, 120, 180, 240, 360, 480, 720];
  steps.forEach((n, i) => {
    assert.equal(stepRoutineInterval(n, -1), steps[i - 1] ?? n);
    assert.equal(stepRoutineInterval(n, 1), steps[i + 1] ?? n);
  });
  assert.equal(stepRoutineInterval(45, -1), 30);
  assert.equal(stepRoutineInterval(45, 1), 60);
});
