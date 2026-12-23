// Commits that this device writes: the same bytes as every other client's, and only what others will take.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  applyTeamCommit, decodeHex, draftTeamCommit, encodeHex, encodeTeamCbor, encodeTeamCommit, initialTeamState,
  openTeamEnvelope, parseTeamCommit, parseTeamSigned,
} from '../main/ets/index.ts';
import { hexOf, idBytes } from './team-ids.mjs';
import { codeOf, COMPUTER, fields, newDevice, paymentsTeam, person, PHONE } from './team-world.mjs';

const vectors = JSON.parse(readFileSync(new URL('./vectors/team-suite1.json', import.meta.url), 'utf8'));
const KEY = new Uint8Array(32).fill(9);
const TIME = 1_800_000_000;

const signerOf = (device) => ({ id: idBytes(device.id), signSeed: device.seed });
const addDevice = (device, method, request = '00000000-0000-4000-8000-0000000000aa') => ({
  code: 6, kind: device.kind, method, keys: { sign: device.sign, kem: device.kem }, target: idBytes(device.owner.id),
  request: idBytes(request),
});

const getsKey = ({ envelopes }, { id }) => envelopes.some(({ device }) => encodeHex(device) === hexOf(id));

/** Opens what was sealed for a device, as that device will. */
async function keyFor(device, { next, envelopes, record }) {
  const { envelope, epoch } = envelopes.find((one) => encodeHex(one.device) === hexOf(device.id));
  const { ops } = parseTeamCommit(record.body);
  return openTeamEnvelope({
    instance: next.instance, team: next.team, project: next.project, epoch, recipient: idBytes(device.id),
    check: ops.at(-1).check,
  }, device.secret, envelope);
}

test('a commit that was read is written the same way again, whatever it does', () => {
  const codes = new Set();
  let count = 0;
  for (const { kind, expect, input } of vectors) {
    if (kind !== 'chain' || expect !== 'ok') continue;
    const { body } = parseTeamSigned(decodeHex(input.signed));
    const commit = parseTeamCommit(body);
    assert.deepEqual(encodeTeamCbor(encodeTeamCommit(commit)), body);
    commit.ops.forEach(({ code }) => codes.add(code));
    count += 1;
  }
  assert.ok(count > 100, String(count));
  assert.deepEqual([...codes].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 21, 22, 23, 24, 25, 27, 28]);
});

test('somebody new comes in with a device, and everybody in the team gets the next key', async () => {
  const { world, chen } = await paymentsTeam();
  const tang = person('唐棠');
  const phone = await newDevice(tang, PHONE);
  const before = world.team.state;
  const draft = await draftTeamCommit(signerOf(world.computer), before, {
    ops: [{ code: 2, target: idBytes(tang.id) }, addDevice(phone, 4)], nextKey: KEY, time: TIME,
  });
  assert.equal(draft.next.members.get(hexOf(tang.id)).role, 2);
  assert.equal(draft.next.epoch, before.epoch + 1);
  assert.deepEqual(draft.envelopes.map(({ device }) => device), draft.next.recipients);
  for (const device of [phone, world.computer, world.deviceOf(chen)]) {
    assert.deepEqual(await keyFor(device, draft), KEY);
  }
  const commit = parseTeamCommit(draft.record.body);
  assert.deepEqual([commit.seq, commit.previous, commit.time], [before.head.seq + 1, before.head.hash, TIME]);
  assert.deepEqual(await applyTeamCommit(before, draft.record), draft.next);
});

test('a device lets in another one of the same person without a new key', async () => {
  const { world, chen } = await paymentsTeam();
  const phone = await newDevice(chen, PHONE);
  const draft = await draftTeamCommit(signerOf(world.deviceOf(chen)), world.team.state, {
    ops: [addDevice(phone, 1)], time: TIME,
  });
  assert.equal(draft.next.epoch, world.team.state.epoch);
  assert.equal(draft.next.devices.get(hexOf(phone.id)).account, hexOf(chen.id));
  assert.deepEqual(draft.envelopes, []);
});

test('a device that is taken out gets no key, and tasks and projects are named in order', async () => {
  const { world, chen } = await paymentsTeam();
  const lost = world.deviceOf(chen);
  const anchors = world.anchors().map(({ project, seq, hash }) => ({ project: idBytes(project), head: { seq, hash } }));
  assert.equal(anchors.length, 2);
  const events = ['02', '01'].map((last) => decodeHex(`000000000000400080000000000000${last}`));
  const draft = await draftTeamCommit(signerOf(world.computer), world.team.state, {
    ops: [{ code: 7, target: idBytes(lost.id), reason: 1 }], nextKey: KEY, events, anchors: anchors.toReversed(),
    time: TIME,
  });
  assert.equal(draft.next.devices.get(hexOf(lost.id)).revoked, true);
  assert.equal(getsKey(draft, lost), false);
  const commit = parseTeamCommit(draft.record.body);
  assert.deepEqual(commit.events, events.toReversed());
  assert.deepEqual(commit.anchors, anchors);
});

test('a project gets its next key with the team as it is, for its own people alone', async () => {
  const { world, chen, checkout } = await paymentsTeam();
  const zhou = person('周宁');
  const theirs = await world.join(zhou);
  const other = person('何川');
  const outside = await world.join(other, { kind: COMPUTER });
  const draft = await draftTeamCommit(signerOf(world.computer), checkout.state, {
    ops: [{ code: 22, target: idBytes(zhou.id), role: 2 }], nextKey: KEY, time: TIME,
  }, world.team.state);
  assert.deepEqual(parseTeamCommit(draft.record.body).teamHead, world.team.state.head);
  for (const device of [theirs, world.computer, world.deviceOf(chen)]) {
    assert.deepEqual(await keyFor(device, draft), KEY);
  }
  assert.equal(getsKey(draft, outside), false);
  assert.deepEqual(await applyTeamCommit(checkout.state, draft.record, world.team.state), draft.next);
});

test('whoever leaves a project does not get its next key, and neither does the backup that they kept', async () => {
  const { world, chen, settlement } = await paymentsTeam();
  const { state } = world.team;
  const theirs = world.deviceOf(chen);
  const backup = await newDevice(chen, 4);
  await world.commit(settlement, theirs, [fields(24, backup.sign, backup.kem, idBytes(chen.id))], {
    rotate: (draft) => {
      draft.devices.set(hexOf(backup.id), {
        id: idBytes(backup.id), sign: backup.sign, kem: backup.kem, kind: 4, account: hexOf(chen.id), revoked: false,
        added: 0,
      });
    },
  });
  const whoGets = (draft) => [world.computer, theirs, backup].map((device) => getsKey(draft, device));
  const plain = await draftTeamCommit(signerOf(theirs), settlement.state, { ops: [], nextKey: KEY, time: TIME }, state);
  assert.deepEqual(whoGets(plain), [true, true, true]);
  const draft = await draftTeamCommit(signerOf(world.computer), settlement.state, {
    ops: [{ code: 23, target: idBytes(chen.id), reason: 1 }, { code: 25, target: idBytes(backup.id) }], nextKey: KEY,
    time: TIME,
  }, state);
  assert.equal(draft.next.members.has(hexOf(chen.id)), false);
  assert.deepEqual(whoGets(draft), [true, false, false]);
});

test('what others would refuse is not handed out', async () => {
  const { world, chen } = await paymentsTeam();
  const tang = person('唐棠');
  const phone = await newDevice(tang, PHONE);
  const { state } = world.team;
  const [member, owner] = [signerOf(world.deviceOf(chen)), signerOf(world.computer)];
  const join = [{ code: 2, target: idBytes(tang.id) }, addDevice(phone, 4)];
  for (const [what, signer, plan, code] of [
    ['a member lets somebody in', member, { ops: join, nextKey: KEY }, 'commit_forbidden'],
    ['somebody comes in without a new key', owner, { ops: join }, 'stale_epoch'],
    ['a second device of somebody else', owner, { ops: [addDevice(await newDevice(chen), 4)] }, 'commit_forbidden'],
    ['a key of another length', owner, { ops: join, nextKey: new Uint8Array(31) }, 'invalid_format'],
  ]) {
    assert.equal(await codeOf(() => draftTeamCommit(signer, state, { ...plan, time: TIME })), code, what);
  }
  const noTeam = initialTeamState(state, 2);
  assert.equal(await codeOf(() => draftTeamCommit(owner, noTeam, { ops: join, time: TIME })), 'invalid_commit');
});
