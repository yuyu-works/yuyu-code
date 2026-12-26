import test from 'node:test';
import assert from 'node:assert/strict';
import {
  firstTokenAverageMs,
  generationSpeed,
} from '../../../yuyu_kit/src/main/ets/index.ts';
import { mapOutputSpeed } from '../main/ets/state/LiveSessions.ts';

test('mapOutputSpeed reads streamedTokens and firstToken from newer hosts', () => {
  const speed = mapOutputSpeed({
    basis: 'overall',
    last: {
      tokens: 371,
      ms: 9900,
      approx: false,
      firstTokenMs: 7000,
      streamedTokens: 371,
    },
    recent: [{ rate: 37.5, approx: false, tokens: 371 }],
    turn: { tokens: 371, ms: 9900, requests: 1, approx: 0, since: 1000 },
    session: { tokens: 1200, ms: 24000, requests: 3, approx: 0 },
    firstToken: { ms: 15000, requests: 3 },
  });
  assert.ok(speed);
  assert.equal(speed.last.streamedTokens, 371);
  assert.deepEqual(speed.firstToken, { ms: 15000, requests: 3 });
  assert.equal(Math.round(generationSpeed(speed.last)), 128);
  assert.equal(firstTokenAverageMs(speed.firstToken), 5000);
});

test('mapOutputSpeed still decodes older hosts without streamedTokens or firstToken', () => {
  const speed = mapOutputSpeed({
    last: { tokens: 371, ms: 9900, approx: false, firstTokenMs: 7000 },
    recent: [{ rate: 37.5, approx: false }],
    turn: { tokens: 371, ms: 9900, requests: 1, approx: 0 },
    session: { tokens: 371, ms: 9900, requests: 1, approx: 0 },
  });
  assert.ok(speed);
  assert.equal(speed.last.streamedTokens, undefined);
  assert.equal(speed.firstToken, undefined);
  assert.equal(generationSpeed(speed.last), undefined);
  assert.equal(firstTokenAverageMs(speed.firstToken), undefined);
});
