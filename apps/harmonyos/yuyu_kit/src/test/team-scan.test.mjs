// The code that a new device shows to another device of the same account, and what that one answers.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  bytesEqual, decodeHex, encodeHex, encodeTeamScanCode, generateTeamDevice, isTeamScanCode, parseTeamScanCode,
  signTeamEnrollment, teamNonceCommit, teamScanAnswer,
} from '../main/ets/index.ts';
import { codeOf } from './team-world.mjs';

const file = readFileSync(new URL('./vectors/team-scan.json', import.meta.url));
const vectors = JSON.parse(file.toString('utf8'));

/** Who answers in a vector, and with what. */
const approverOf = ({ input }) => ({ sign: decodeHex(input.sign), kem: decodeHex(input.kem) });

test('the codes are checked against the same file as on every other client', () => {
  assert.equal(createHash('sha256').update(file).digest('hex'),
    '636eb18396f5935a420c08822c58c49c0bbeeb127f8a769e490d77660ff1a379');
  assert.equal(vectors.length, 8);
});

for (const vector of vectors) {
  test(`the code of ${vector.name} is taken for what it is`, async () => {
    if (vector.expect === 'invalid_format') {
      assert.equal(await codeOf(() => parseTeamScanCode(vector.input.code)), vector.expect);
      return;
    }
    const { enrollment, secret } = parseTeamScanCode(vector.input.code);
    const answer = await teamScanAnswer(enrollment, secret, approverOf(vector));
    assert.equal(encodeHex(answer), vector.output.answer);
    assert.equal(bytesEqual(answer, decodeHex(vector.input.nonce)), vector.expect === 'ok');
  });
}

async function request() {
  const device = await generateTeamDevice();
  const id = (last) => decodeHex(`0000000000004000800000000000000${last}`);
  return signTeamEnrollment({
    instance: id(1), team: id(2), account: id(3), sign: device.sign, kem: device.kem, kind: 2,
    commitment: await teamNonceCommit(new Uint8Array(16)), request: id(4),
  }, device.seed);
}

test('a code has the request and its secret, and nothing else is taken for one', async () => {
  const { body } = await request();
  const secret = new Uint8Array(16).fill(7);
  const code = encodeTeamScanCode(body, secret);
  const read = parseTeamScanCode(code);
  assert.deepEqual([read.body, read.secret, read.enrollment.kind], [body, secret, 2]);
  assert.match(code, /^yuyu-team-enroll:[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$/);
  assert.equal(await codeOf(() => encodeTeamScanCode(body, new Uint8Array(15))), 'invalid_format');

  const [head, tail] = code.split('.');
  // The last character of 16 bytes has four bits that are not used, and they have to be zero.
  const loose = `${tail.slice(0, 21)}x`;
  for (const other of [`${head}.${loose}`, `${code}=`, `${code}\n`, ` ${code}`, code.replace('yuyu-', 'kettu-'),
    code.replace('enroll', 'invite'), code.replace('.', ':'), 'yuyu-team-enroll:', 'yuyu-team-enroll:.',
    `yuyu-team-enroll:.${tail}`, `yuyu-team-enroll:AAAA.${tail}`, 'https://example.com/', '']) {
    assert.equal(await codeOf(() => parseTeamScanCode(other)), 'invalid_format', other);
  }
});

test('a damaged code is still known for one, so that people hear what is wrong with it', () => {
  assert.equal(isTeamScanCode('yuyu-team-enroll:abc'), true);
  for (const other of ['', 'yuyu-team-enroll', 'yuyu://team/invite/1#2', 'https://example.com/yuyu-team-enroll:']) {
    assert.equal(isTeamScanCode(other), false, other);
  }
});

test('an answer is only for the request, the account and the devices it was made with', async () => {
  const { enrollment, secret } = parseTeamScanCode(vectors[0].input.code);
  const approver = approverOf(vectors[0]);
  const right = encodeHex(await teamScanAnswer(enrollment, secret, approver));
  const other = decodeHex('00000000000040008000000000000099');
  const [stranger, second] = [await generateTeamDevice(), await generateTeamDevice()];
  const { sign, kem } = second;
  for (const [what, changed, by] of [
    ['instance', { ...enrollment, instance: other }, approver], ['team', { ...enrollment, team: other }, approver],
    ['request', { ...enrollment, request: other }, approver], ['account', { ...enrollment, account: other }, approver],
    ['new sign key', { ...enrollment, sign }, approver], ['new kem key', { ...enrollment, kem }, approver],
    ['old sign key', enrollment, { ...approver, sign: stranger.sign }],
    ['old kem key', enrollment, { ...approver, kem: stranger.kem }],
  ]) {
    assert.notEqual(encodeHex(await teamScanAnswer(changed, secret, by)), right, what);
  }
  assert.notEqual(encodeHex(await teamScanAnswer(enrollment, new Uint8Array(16), approver)), right, 'secret');
  assert.equal(await codeOf(() => teamScanAnswer(enrollment, new Uint8Array(17), approver)), 'invalid_format');
});
