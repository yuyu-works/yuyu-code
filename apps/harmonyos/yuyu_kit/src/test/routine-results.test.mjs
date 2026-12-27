import assert from 'node:assert/strict';
import test from 'node:test';
import { readRoutineHistory, resultPreview, routineHistoryForDisplay, routineResults } from '../main/ets/model/RoutineResults.ts';

const now = new Date(2026, 11, 24, 0, 2).getTime();
const run = (status, id, count = 1) => ({
  id: String(id), routineId: 'r', status, startedAt: now - id * 60000, count, seen: false,
});

test('one active row, local midnight, newest success and failure streak across skips', () => {
  const rows = [run('waiting', 0), run('skipped', 1, 3), run('failed', 2), run('skipped', 3),
    run('timed_out', 4), run('succeeded', 5), run('failed', 6), run('succeeded', 7)];
  const p = routineResults(rows.reverse(), run('waiting', 0), ['2'], now);
  assert.equal(p.rows.length, 8);
  assert.deepEqual(p.rows.filter(r => r.first).map(r => r.daysAgo), [0, 1]);
  assert.deepEqual(p.rows.map(r => r.failures), [0, 0, 2, 0, 0, 0, 0, 0]);
  assert.deepEqual(p.rows.filter(r => r.unread).map(r => r.run.id), ['2']);
  assert.deepEqual(p.rows.filter(r => r.expand).map(r => r.run.id), ['5']);
  assert.deepEqual([p.total, p.succeeded, p.failed, p.skipped], [9, 2, 3, 4]);
});

test('read through all five unseen kinds, never count duplicate or cached rows', async () => {
  const first = [run('queued', 0), run('skipped', 1), run('failed', 2)];
  const tail = ['succeeded', 'timed_out', 'cancelled', 'interrupted'].map((s, i) => run(s, i + 3));
  const history = await readRoutineHistory('r', 5, async cursor => cursor === undefined ?
    { runs: first, older: 7 } : { runs: [first[2], ...tail], older: 1 }, () => true);
  assert.deepEqual(history.unread, ['2', '3', '4', '5', '6']);
  assert.equal(history.complete, true);
  assert.equal(history.older, 1);
  assert.equal(routineResults(history.runs.map(r => ({ ...r, seen: true })), undefined,
    history.unread, now).rows.filter(r => r.unread).length, 5);
  await assert.rejects(readRoutineHistory('r', 5, async cursor => {
    if (cursor) throw Error('offline');
    return { runs: first, older: 1 };
  }, () => true), /offline/);
  for (const older of [undefined, 1]) {
    const partial = await readRoutineHistory('r', 5, async () => ({ runs: first, older }), () => true);
    assert.equal(partial.complete, false);
  }
});

test('bound collapsed layout without cutting a surrogate pair', () => {
  const text = 'x'.repeat(511) + '😀' + 'y'.repeat(65536);
  assert.equal(resultPreview(text, false), 'x'.repeat(511) + '…');
  assert.equal(resultPreview(text, true), text);
});

test('the reported total includes only the three visible categories', () => {
  const p = routineResults([run('cancelled', 1), run('interrupted', 2), run('succeeded', 3),
    run('failed', 4), run('timed_out', 5), run('skipped', 6, 3)], undefined, [], now);
  assert.equal(p.rows.length, 6);
  assert.deepEqual([p.total, p.succeeded, p.failed, p.skipped], [6, 1, 2, 3]);
  assert.equal(routineResults([run('cancelled', 1), run('interrupted', 2)], undefined, [], now).total, 0);
});

test('an unchanged history keeps row revisions, even with large output and a changed seen flag', () => {
  const text = 'x'.repeat(65535);
  const rows = Array.from({ length: 300 }, (_, i) => ({ ...run('succeeded', i), output: text + 'A' }));
  const first = routineResults(rows, undefined, [], now);
  const refresh = routineResults(rows.map(r => ({ ...r, seen: true })), undefined, [], now, first);
  assert.ok(refresh.rows.every(row => row.revision === 0));
  rows[187] = { ...rows[187], output: text + 'B' };
  const after = routineResults(rows, undefined, [], now, refresh);
  assert.deepEqual(after.rows.filter(row => row.revision).map(row => row.run.id), ['187']);
  const again = routineResults(rows, undefined, [], now, after);
  assert.equal(again.rows[187].revision, 1);
});

test('a leading event does not bridge a gap and an empty host clears cached history', () => {
  const recent = run('succeeded', 80);
  const fresh = { runs: [recent, run('succeeded', 31)], older: 31 };
  const tail = [run('succeeded', 20), run('succeeded', 1)];
  for (const runs of [tail, [recent, ...tail]]) {
    const cached = { runs, reachedEnd: true };
    assert.deepEqual(routineHistoryForDisplay(fresh, cached), { ...fresh, reachedEnd: false });
    assert.deepEqual(routineHistoryForDisplay({ runs: [] }, cached), { runs: [], older: undefined, reachedEnd: true });
    const end = { runs: [recent, tail[0]] };
    assert.deepEqual(routineHistoryForDisplay(end, cached).runs, end.runs);
  }
});

test('the oldest run connects only the rows after it, including on the second unseen page', async () => {
  const recent = run('succeeded', 80);
  const first = { runs: [recent, run('failed', 31)], older: 31 };
  const boundary = run('succeeded', 20);
  const last = run('failed', 19);
  const second = { runs: [run('succeeded', 30), boundary], older: 20 };
  for (const older of [undefined, 19]) {
    const cached = { runs: [recent, run('succeeded', 21), boundary, last], older, reachedEnd: older === undefined };
    const shown = [];
    await readRoutineHistory('r', 4, async cursor => cursor ? second : first, () => true,
      partial => shown.push(routineHistoryForDisplay(partial, cached)));
    assert.deepEqual(shown[0], { ...first, reachedEnd: false });
    assert.deepEqual(shown[1], { ...cached, runs: [...first.runs, ...second.runs, last] });
    assert.deepEqual(routineHistoryForDisplay(second, cached), { ...cached, runs: [...second.runs, last] });
  }
});

test('a run ending offline keeps the next page reachable even with an older cached result', async () => {
  const first = { runs: Array.from({ length: 50 }, (_, i) => run('skipped', 51 - i)), older: 2 };
  const last = run('succeeded', 0);
  const cached = { runs: [run('skipped', 2), run('running', 1), last], reachedEnd: true };
  const finished = run('succeeded', 1);
  const shown = [];
  await readRoutineHistory('r', 2, async before => {
    if (before === undefined) return first;
    assert.equal(before, 2);
    assert.equal(shown[0].older, before);
    return { runs: [finished, last] };
  }, () => true, page => shown.push(routineHistoryForDisplay(page, cached)));
  assert.deepEqual(shown[0], { ...first, reachedEnd: false });
  assert.deepEqual(shown[1], { runs: [...first.runs, finished, last], older: undefined, reachedEnd: true });
});

test('a lone active run can rejoin the history once an event replaces it with its result', () => {
  const boundary = run('skipped', 2);
  const fresh = { runs: [run('skipped', 3), boundary], older: 2 };
  const cached = { runs: [boundary, run('running', 1)], reachedEnd: true };
  assert.deepEqual(routineHistoryForDisplay(fresh, cached), { ...fresh, reachedEnd: false });
  const finished = run('succeeded', 1);
  cached.runs[1] = finished;
  assert.deepEqual(routineHistoryForDisplay(fresh, cached),
    { runs: [...fresh.runs, finished], older: undefined, reachedEnd: true });
});

test('only active runs missing from the fresh page block the cached tail', () => {
  const boundary = run('skipped', 3);
  const fresh = { runs: [run('succeeded', 4), boundary], older: 3 };
  const last = run('failed', 1);
  const cached = { runs: [boundary, run('running', 4), run('skipped', 2), last], older: 1, reachedEnd: false };
  assert.deepEqual(routineHistoryForDisplay(fresh, cached),
    { ...cached, runs: [...fresh.runs, run('skipped', 2), last] });
  cached.runs[3] = run('waiting', 1);
  assert.deepEqual(routineHistoryForDisplay(fresh, cached), { ...fresh, reachedEnd: false });
});
