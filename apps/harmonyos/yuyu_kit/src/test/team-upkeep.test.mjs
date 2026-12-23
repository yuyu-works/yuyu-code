// What a phone still does for those that it let into a team: it hands older keys over, and seals what is there again for
// people who are new. Whoever cannot get in any more is not shown.

import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeTeamCbor } from '../main/ets/index.ts';
import { askToJoin, fields, LEAD, MEMBER, person } from './team-world.mjs';
import { base64Of, bytesOf, hexOf, idBytes } from './team-ids.mjs';
import { DAY, reply } from './company-server.mjs';
import { ownersPhone } from './team-phone.mjs';

const NO_NETWORK = () => { throw new Error('no network'); };
const isPost = (action) => ({ method, path }) => method === 'POST' && path.endsWith(`/${action}`);
const epochsFor = (scope, deviceId) => scope.envelopes.filter((row) => row.deviceId === deviceId)
  .map(({ epoch }) => epoch).sort((a, b) => a - b);
const epochOf = (bytes) => decodeTeamCbor(bytesOf(bytes)).asMap().get(7).asUint();
/** Whether somebody who only has the newest key can open everything that counts in a scope. */
const isReadable = (scope) => [...scope.objects.values()].every((versions) => {
  const { header, wraps } = versions.at(-1);
  return [header, ...wraps.map(({ record }) => record)].some((bytes) => epochOf(bytes) === scope.state.epoch);
});

/** Compares digits with the device behind a request and lets it in. */
async function letIn({ world, phone, own }, { requestId }) {
  await phone.sync.refresh();
  const seen = phone.waits(requestId);
  await phone.startCheck(seen);
  world.request(requestId).revealedNonce = base64Of(new Uint8Array(16));
  await phone.approve(seen, (await world.digits(requestId, own)).split(' '));
}

/** 唐棠 has come by a link for 结算服务, and what is there is still to be sealed again. */
async function newInProject() {
  const team = await ownersPhone();
  const { world, tang, settlement } = team;
  const invite = world.openInvite(tang, { project: settlement });
  await letIn(team, await askToJoin(world, tang, { inviteId: invite.id }));
  assert.equal(isReadable(settlement), false);
  return team;
}

test('a key that enough others gave counts as given, and does not hold back the rest', async () => {
  const team = await ownersPhone();
  const { world, phone, lin, chen, tang, chenComputer, settlement } = team;
  const givers = [chenComputer, await world.join(tang), await world.join(person('何佳'))];
  await world.refresh(settlement);
  await world.refresh(settlement);
  const row = await askToJoin(world, lin);
  await letIn(team, row);
  const { envelope } = settlement.envelopes[0];
  for (const { id } of givers) settlement.envelopes.push({ deviceId: row.deviceId, epoch: 2, senderDeviceId: id, envelope });
  await phone.sync.refresh();
  assert.deepEqual(epochsFor(settlement, row.deviceId), [1, 2, 2, 2, 3, 4]);
  // That is all there was to do.
  world.seen.length = 0;
  await phone.sync.refresh();
  assert.deepEqual([world.seen.filter(isPost('envelopes')).length, settlement.state.members.has(hexOf(chen.id))], [0, true]);
});

test('a key that is not here yet goes along once it is', async () => {
  const team = await ownersPhone();
  const { world, phone, lin, own, settlement, checkout } = team;
  await world.refresh(settlement);
  const isNewest = ({ deviceId, epoch }) => deviceId === own.id && epoch === settlement.state.epoch;
  const [key] = settlement.envelopes.filter(isNewest);
  settlement.envelopes = settlement.envelopes.filter((row) => !isNewest(row));
  const row = await askToJoin(world, lin);
  await letIn(team, row);
  await phone.sync.refresh();
  assert.deepEqual([phone.project('结算服务').keyState, epochsFor(settlement, row.deviceId), epochsFor(checkout, row.deviceId)],
    ['waiting', [], [1, 2]]);
  settlement.envelopes.push(key);
  await phone.sync.refresh();
  assert.deepEqual(epochsFor(settlement, row.deviceId), [1, 2, 3]);
});

test('nothing goes out for a project that is paused', async () => {
  const team = await newInProject();
  const { world, phone, lin, settlement, checkout } = team;
  const row = await askToJoin(world, lin);
  await letIn(team, row);
  const { receipt } = settlement.rows.at(-1);
  await world.refresh(settlement);
  settlement.rows.at(-1).receipt = receipt;
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, epochsFor(settlement, row.deviceId).filter((epoch) => epoch < settlement.state.epoch - 1)],
    [{ 'P-1': 'invalid_receipt' }, []]);
  assert.deepEqual([epochsFor(checkout, row.deviceId), isReadable(settlement)], [[1, 2], false]);
});

test('what is there is sealed again only when everybody with the newest key may have it', async () => {
  const { world, phone, chen, settlement } = await newInProject();
  // 陈默 is out of the team, and the project still has the key from before.
  await world.remove(chen);
  await phone.sync.refresh();
  assert.deepEqual([isReadable(settlement), world.count('/objects/wraps')], [false, 0]);
  await world.refresh(settlement, [chen]);
  await phone.sync.refresh();
  assert.deepEqual([isReadable(settlement), phone.pauses], [true, {}]);
});

test('nor while the project waits for somebody to look at who is in it', async () => {
  const { world, phone, chenComputer, settlement } = await newInProject();
  const he = person('何佳');
  await world.join(he);
  const before = world.anchors();
  // 陈默 takes 何佳 in at the same time as the computer that does so is taken out of the team.
  settlement.lead = chenComputer;
  await world.commit(settlement, chenComputer, [fields(22, idBytes(he.id), MEMBER)], {
    rotate: (draft) => {
      draft.members.set(hexOf(he.id), { role: MEMBER, since: world.team.state.head.seq, epoch: draft.epoch + 1 });
    },
  });
  await world.commit(world.team, world.computer, [fields(7, idBytes(chenComputer.id), 1)], {
    rotate: (draft) => { draft.devices.get(hexOf(chenComputer.id)).revoked = true; }, anchors: before,
  });
  settlement.lead = world.computer;
  await world.refresh(settlement);
  await phone.sync.refresh();
  assert.deepEqual([isReadable(settlement), phone.pauses], [false, {}]);
  await world.takeOut(settlement, he);
  await phone.sync.refresh();
  assert.equal(isReadable(settlement), true);
});

test('what the server does not take for good is not sent again, and the rest is', async () => {
  for (const [answer, times] of [
    [() => reply(400, { error: 'invalid_object' }), 1], [() => reply(403, { error: 'forbidden' }), 1],
    [() => reply(409, { error: 'chain_conflict' }), 3], [() => reply(403, '<html></html>'), 3], [NO_NETWORK, 3],
  ]) {
    const { world, phone } = await newInProject();
    world.answer = async (request) => (isPost('wraps')(request) ? answer() : null);
    for (let i = 0; i < 3; i++) await phone.sync.refresh();
    assert.equal(world.count('/objects/wraps'), times, `${answer}`);
  }
});

test('texts that a project uses are sealed again too, and those that were taken back are not', async () => {
  const team = await ownersPhone();
  const { world, phone, tang, settlement } = team;
  const review = await world.write(settlement, { name: '对账前检查', body: '先看昨天的差额。' });
  const old = await world.write(settlement, { name: '旧流程', body: '手工对账。' });
  await world.withdraw(settlement, [old]);
  const invite = world.openInvite(tang, { project: settlement });
  await letIn(team, await askToJoin(world, tang, { inviteId: invite.id }));
  await phone.sync.refresh();
  const wrapsOf = ({ id }) => settlement.objects.get(`3-${id}`)[1].wraps.length;
  assert.deepEqual([wrapsOf(review), wrapsOf(old), settlement.state.members.get(hexOf(tang.id)).role === LEAD],
    [1, 0, false]);
});

test('whoever nobody can let in any more does not wait here', async () => {
  const { world, phone, tang } = await ownersPhone();
  const invite = world.openInvite(tang, { expiresAt: world.time + DAY });
  const row = await askToJoin(world, tang, { inviteId: invite.id });
  await phone.sync.refresh();
  // The time of the link counts when it is shorter than that of the request.
  assert.deepEqual([phone.waits(row.requestId).invite, phone.waits(row.requestId).expiresAt], ['open', Date.parse(invite.expiresAt)]);
  world.time += DAY;
  // Without an answer about who is in the team, nobody can tell.
  world.answer = async ({ path }) => (path.endsWith('/members') ? NO_NETWORK() : null);
  await phone.sync.refresh();
  assert.equal(phone.content.waiting.length, 1);
  world.answer = null;
  await phone.sync.refresh();
  assert.deepEqual([phone.content.waiting, phone.content.rejected], [[], 0]);
  // Once the server has taken them in, they do.
  world.invite(tang);
  await phone.sync.refresh();
  assert.deepEqual([phone.waits(row.requestId).invite, phone.waits(row.requestId).name], ['', '唐棠']);
});
