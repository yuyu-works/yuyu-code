import assert from 'node:assert/strict';
import test from 'node:test';
import { readRoutineHistory, resultPreview, routineResults } from '../main/ets/model/RoutineResults.ts';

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
