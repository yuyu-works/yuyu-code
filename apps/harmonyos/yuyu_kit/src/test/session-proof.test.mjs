// The proof a company server checks with every token request of a sign-in it renews, against the
// vectors the server's own tests use.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import {
  decodeBase64,
  decodeHex,
  decodeTeamCbor,
  encodeBase64,
  encodeHex,
  sessionKeyHash,
  signSessionProof,
} from '../main/ets/index.ts';

const vectors = JSON.parse(readFileSync(new URL('./vectors/session-proof.json', import.meta.url), 'utf8'));
const seed = decodeHex(vectors.seed);

test('a sign-in names its key the way the server compares it', async () => {
  const publicKey = decodeHex(vectors.public_key);
  assert.equal(encodeBase64(publicKey), vectors.bind_pk);
  assert.equal(await sessionKeyHash(publicKey), vectors.bind_pk_sha256);
});

for (const vector of vectors.vectors) {
  test(`signs byte for byte as the server expects: ${vector.name}`, async () => {
    const header = await signSessionProof({
      seed,
      instanceId: vectors.instance_id,
      path: vector.path,
      body: vector.body,
      time: vector.time,
      nonce: decodeHex(vector.nonce),
    });
    assert.equal(header, vector.header);
    const [payload, signature] = header.split('.').map((part) => encodeHex(decodeBase64(part)));
    assert.equal(payload, vector.payload);
    assert.equal(signature, vector.signature);
  });
}

test('covers the bytes that are sent, escapes included, with a new number each time', async () => {
  const body = 'bind_pk=a%2Bb%2Fc%3D&code=x+y%25&state=1=2';
  const sign = async () => {
    const header = await signSessionProof({
      seed, instanceId: vectors.instance_id, path: '/api/oauth/token', body, time: 1,
    });
    return decodeTeamCbor(decodeBase64(header.split('.')[0]), true).asMap();
  };
  const [first, second] = [await sign(), await sign()];
  assert.equal(encodeHex(first.get(3).asBytes()), createHash('sha256').update(body, 'utf8').digest('hex'));
  assert.notDeepEqual(first.get(5).asBytes(16), second.get(5).asBytes(16));
});
