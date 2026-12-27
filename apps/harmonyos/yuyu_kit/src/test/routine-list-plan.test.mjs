import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { routineListPlan } from '../main/ets/model/RoutineListPlan.ts';

const cases = JSON.parse(readFileSync(new URL('routine-list-cases.json', import.meta.url), 'utf8'));
const timestamp = value => value === null ? undefined : new Date(value).getTime();

function inZone(zone, read) {
  const previous = process.env.TZ;
  try {
    process.env.TZ = zone;
    return read();
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
}

function plan(sample) {
  return inZone(sample.zone, () => {
    return routineListPlan(sample.hosts, sample.routines.map(item => ({
      ...item, active: item.active ?? undefined, last: item.last ?? undefined,
      next: timestamp(item.next), resumes: timestamp(item.resumes), since: timestamp(item.since),
    })), timestamp(sample.now));
  });
}

assert.equal(cases.length, 26);
for (const sample of cases) {
  test(sample.name, () => {
    const result = plan(sample);
    assert.equal(result.on, sample.want.on);
    const sections = result.sections.map(section => ({
      key: section.key, ids: section.rows.map(row => row.id),
    }));
    assert.deepEqual(sections, sample.want.sections);
    const rows = Object.fromEntries(result.sections.flatMap(section =>
      section.rows.map(({ id, host, ...content }) => [id, content])));
    assert.deepEqual(rows, sample.want.rows);
    assert.equal(result.next, inZone(sample.zone, () => timestamp(sample.want.next)));
  });
}

test('local calendar days can be 23 or 25 hours long', () => {
  for (const [now, next, key] of [
    ['2026-03-08T07:00', '2026-03-09T00:10', 'tomorrow'],
    ['2026-11-01T07:00', '2026-11-01T23:30', 'today'],
  ]) {
    const result = plan({ zone: 'America/New_York', now, hosts: cases[1].hosts,
      routines: [{ ...cases[1].routines[0], next }] });
    assert.equal(result.sections[0].key, key);
  }
});

test('a routine id is scoped to its own computer', () => {
  const sample = cases[1];
  const item = sample.routines[0];
  const result = plan({ ...sample, hosts: [...sample.hosts, { id: 'second', online: false }],
    routines: [item, { ...item, host: 'second' }] });
  assert.deepEqual(result.sections.map(s => s.rows[0].host), ['mbp', 'second']);
});
