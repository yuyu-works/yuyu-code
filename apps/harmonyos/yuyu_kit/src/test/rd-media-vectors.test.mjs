import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CursorGate, InputCopies } from '../main/ets/remote-desktop/MediaCopies.ts';
import { decodePicture, matchesConfig, inlineCandidates, validCandidate } from '../main/ets/remote-desktop/MediaProtocol.ts';

const vectors = JSON.parse(readFileSync(
  new URL('../../../../../src/shared/remote/rd-media-vectors.json', import.meta.url), 'utf8',
));
assert.equal(vectors.version, 1);
const bytes = value => new Uint8Array(Buffer.from(value, 'base64'));
const b64 = data => Buffer.from(data).toString('base64');

test('shared pictures, codec configuration and malformed frames', () => {
  const describe = packet => packet ? { ...packet, payload: b64(packet.payload) } : null;
  for (const item of vectors.pictures) {
    const picture = decodePicture(bytes(item.bytes));
    assert.deepEqual(describe(picture?.frame), item.frame);
    assert.deepEqual(describe(picture?.config), item.config);
  }
  for (const item of vectors.matchesConfig) assert.equal(matchesConfig(item.config, item.frame), item.matches);
});

test('shared media descriptions and trickled ICE candidates', () => {
  for (const item of vectors.sdp) {
    const count = inlineCandidates(item.sdp);
    assert.equal(count !== null && count <= 32, item.valid);
  }
  for (const item of vectors.candidates) {
    assert.equal(item.mid === 'v' && validCandidate(item.candidate), item.valid);
  }
});

test('shared input numbering, retransmission instants and exact bytes', () => {
  let now = 0;
  const timers = new Map();
  const sent = [];
  const inputs = new InputCopies({
    now: () => now,
    after(ms, run) {
      timers.set(run, now + ms);
      return () => timers.delete(run);
    },
  }, data => sent.push({ at: now, bytes: b64(data) }));
  for (const step of vectors.inputs.steps) {
    for (const [run, time] of timers) {
      if (time > step.at) continue;
      timers.delete(run);
      now = time;
      run();
    }
    now = step.at;
    if (step.open !== null) inputs.setOpen(step.open);
    if (step.message) assert.deepEqual(inputs.take(step.message), step.reliable);
  }
  assert.deepEqual(sent, vectors.inputs.send);
});

test('shared cursor order and image dependencies', () => {
  const gate = new CursorGate();
  for (const step of vectors.cursors) {
    if (step.image) gate.image(step.image);
    else if (step.reliable) assert.equal(gate.reliable(step.reliable), step.accept);
    else assert.equal(gate.copy(bytes(step.copy)) !== null, step.accept);
  }
});
