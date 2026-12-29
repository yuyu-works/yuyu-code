import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as kit from '../main/ets/index.ts';

const vectors = JSON.parse(readFileSync(new URL('./vectors/relay-rest-vectors.json', import.meta.url), 'utf8'));

for (const scenario of vectors.cases) test(scenario.name, () => {
  let history = {};
  for (const step of scenario.events) {
    const { kind, at, url } = step;
    if (kind !== 'check') {
      const before = JSON.stringify(history);
      const previous = history;
      history = kit.relayEvent(history, vectors.main, step, at);
      assert.equal(JSON.stringify(previous), before);
    }
    const node = history[url];
    if (step.failures !== undefined) assert.equal(node?.failures.length ?? 0, step.failures);
    if (step.joins !== undefined) assert.equal(node?.joins.length ?? 0, step.joins);
    if (step.until !== undefined) assert.equal(node?.until ?? 0, step.until);
    if (step.rests !== undefined) assert.equal(node?.rests ?? 0, step.rests);
    if (step.available) {
      assert.deepEqual(kit.availableRelays(step.candidates ?? vectors.nodes, id => id,
        history, vectors.main, step.manual ?? null, at), step.available);
    }
  }
});

test('invalid history is ignored as a whole and old samples expire on read', () => {
  const url = 'https://node.example.test';
  const now = 86_400_001;
  const node = { failures: [0, 2, 3], joins: [0], rests: 1, until: now + 10, lastFailure: null };
  const saved = { version: 1, nodes: { [url]: node } };
  assert.deepEqual(kit.parseRelayHistory(saved, now)[url], { ...node, failures: [2, 3], joins: [] });
  for (const invalid of [
    undefined, null, { ...saved, version: 2 }, { ...saved, nodes: { [url]: null } },
    { ...saved, nodes: { [url]: { ...node, failures: [false] } } },
    { ...saved, nodes: { [url]: { ...node, lastFailure: now + 1 } } },
    { ...saved, nodes: { [url]: { ...node, until: now + 86_400_000 } } },
  ]) assert.deepEqual(kit.parseRelayHistory(invalid, now), {});
});

test('an early manual dial cannot extend a rest and a pending retry still counts', () => {
  let history = {};
  for (const at of [1, 2, 3, 500]) history = kit.relayEvent(history, 'main', { kind: 'unreachable', url: 'a' }, at);
  assert.equal(history.a.until, 3600003);
  assert.deepEqual(kit.availableRelays(['a', 'b'], id => id, history, 'main', null, 3600003, new Set(['a'])), ['b']);
  history = kit.relayEvent(history, 'main', { kind: 'reachable', url: 'a' }, 3600004);
  assert.equal(history.a.until, 0);
  assert.equal(history.a.rests, 1);
});
