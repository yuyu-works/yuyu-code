import test from 'node:test';
import assert from 'node:assert/strict';
import {
  firstTokenAverageMs,
  generationSpeed,
} from '../main/ets/index.ts';

test('generationSpeed computes streaming rate matching shared output-speed rules', () => {
  const rate = generationSpeed({
    tokens: 371,
    ms: 9900,
    approx: false,
    firstTokenMs: 7000,
    streamedTokens: 371,
  });
  assert.notEqual(rate, undefined);
  assert.equal(Math.round(rate), 128);
  assert.ok(Math.abs(rate - (371 * 1000) / 2900) < 1e-9);
});

test('generationSpeed returns undefined when streamedTokens is absent or thresholds fail', () => {
  assert.equal(
    generationSpeed({ tokens: 371, ms: 9900, approx: false, firstTokenMs: 7000 }),
    undefined,
  );
  assert.equal(
    generationSpeed({
      tokens: 371,
      ms: 9900,
      approx: false,
      firstTokenMs: 7000,
      streamedTokens: 49,
    }),
    undefined,
  );
  assert.equal(
    generationSpeed({
      tokens: 371,
      ms: 7499,
      approx: false,
      firstTokenMs: 7000,
      streamedTokens: 371,
    }),
    undefined,
  );
  // Slower than with wait included (hidden thinking did not all precede first output).
  assert.equal(
    generationSpeed({
      tokens: 1000,
      ms: 10000,
      approx: false,
      firstTokenMs: 1000,
      streamedTokens: 50,
    }),
    undefined,
  );
  assert.equal(
    generationSpeed({ tokens: 371, ms: 9900, approx: false, streamedTokens: 371 }),
    undefined,
  );
});

test('firstTokenAverageMs divides total wait by request count and rejects zero requests', () => {
  assert.equal(firstTokenAverageMs({ ms: 14000, requests: 4 }), 3500);
  assert.equal(firstTokenAverageMs({ ms: 14000, requests: 0 }), undefined);
  assert.equal(firstTokenAverageMs(undefined), undefined);
});
