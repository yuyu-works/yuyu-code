// The check that every test of company sign-ins ends with: it finds each secret, and nothing else.

import test from 'node:test';
import assert from 'node:assert/strict';
import { withPhone } from './company-server.mjs';

/** The secrets of the sign-in that `phone` has. */
function secretsOf({ secrets, server }) {
  const [record] = [...secrets.values()].map((value) => JSON.parse(value));
  const seed = Buffer.from(record.seed, 'base64url');
  const proof = server.seen.map(({ headers }) => headers['yuyu-session-proof']).find((value) => value !== undefined);
  return [
    ['the refresh token', record.refreshToken],
    ['a refresh token cut short', record.refreshToken.slice(0, 12)],
    ['the seed', record.seed],
    ['the seed in hex', seed.toString('hex')],
    ['the bytes of the seed', new Uint8Array(seed)],
    ['the record', JSON.stringify(record)],
    ['a field for a seed', { seed: 'short' }],
    ['the proof', proof],
    ['the name of the proof', 'yuyu-session-proof: none'],
  ];
}

test('random text that happens to spell the name of a secret is none', () => withPhone(async ({ server, phone }) => {
  await phone.signIn();
  const { instanceId } = server;
  const file = JSON.parse(phone.files.get(instanceId));
  for (const text of ['Qx7sEEDk2', 'Qx7-seed-k2', 'Qx7ycr_k2', 'Qx7-YCR_k2', 'Qx7yca_k2']) {
    const verifier = text.padEnd(43, 'A');
    phone.files.set(instanceId, JSON.stringify({ ...file, verifier }));
    phone.logged = [verifier];
    phone.assertSecretsKept();
  }
}));

test('a secret outside the store of secrets is found', () => withPhone(async ({ server, phone }) => {
  await phone.signIn();
  const { instanceId } = server;
  const kept = phone.files.get(instanceId);
  for (const [what, secret] of secretsOf(phone)) {
    phone.files.set(instanceId, JSON.stringify({ ...JSON.parse(kept), extra: secret }));
    assert.throws(() => phone.assertSecretsKept(), assert.AssertionError, `${what} in a file`);
    phone.files.set(instanceId, kept);
    phone.states.push({ extra: secret });
    assert.throws(() => phone.assertSecretsKept(), assert.AssertionError, `${what} in a state`);
    phone.states.pop();
  }
}));
