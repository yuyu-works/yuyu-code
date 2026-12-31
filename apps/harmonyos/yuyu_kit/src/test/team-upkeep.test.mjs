// What a phone still does for those that it let into a team: it hands older keys over, and seals what is there again for
// people who are new. Whoever cannot get in any more is not shown.

import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeTeamCbor } from '../main/ets/index.ts';
import { askToJoin, fields, MEMBER, person } from './team-world.mjs';
import { base64Of, bytesOf, hexOf, idBytes } from './team-ids.mjs';
import { DAY, reply } from './company-server.mjs';
import { obstacleOf, ownersPhone } from './team-phone.mjs';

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

async function fullSlot(count = 1) {
  const team = await ownersPhone();
  const { world, lin, tang, chenComputer, settlement } = team;
  const givers = [chenComputer, await world.join(tang), await world.join(person('何佳'))];
  for (let i = 0; i < count; i++) await world.refresh(settlement);
  await world.refresh(settlement);
  const row = await askToJoin(world, lin);
  await letIn(team, row);
  const { envelope } = settlement.envelopes[0];
  for (let epoch = 2; epoch < 2 + count; epoch++) {
    for (const { id } of givers) settlement.envelopes.push({ deviceId: row.deviceId, epoch, senderDeviceId: id, envelope });
  }
  return { ...team, row };
}

for (const status of [403, 404]) {
  test(`a split conflict refused with ${status} waits before another retry, even after restart`, async () => {
    const { world, phone, settlement, row } = await fullSlot();
    await phone.sync.refresh();
    phone.now += 60_000;
    world.seen.length = 0;
    const sending = isPost(settlement.project + '/envelopes');
    world.answer = async (request) => sending(request)
      ? reply(status, { error: status === 403 ? 'forbidden' : 'not_found' }) : null;
    await phone.sync.refresh();
    assert.equal(world.seen.filter(sending).length, 1);
    await phone.sync.refresh();
    await phone.restart();
    await phone.sync.refresh();
    assert.equal(world.seen.filter(sending).length, 1);
    world.answer = null;
    phone.now += 60_000;
    await phone.sync.refresh();
    assert.equal(world.seen.filter(sending).length, 2);
    const { owed } = JSON.parse((await phone.store.read(world.teamId)).content).content;
    const approval = owed.find((item) => item.deviceId === row.deviceId);
    assert.equal(approval.projects.find((p) => p.projectId === settlement.project).conflicts[0].attempts, 2);
  });
}

test('a full slot waits separately while the approving phone delivers the rest', async () => {
  const { world, phone, chen, settlement, row } = await fullSlot();
  await phone.sync.refresh();
  assert.deepEqual(epochsFor(settlement, row.deviceId), [1, 2, 2, 2, 3, 4]);
  const { owed } = JSON.parse((await phone.store.read(world.teamId)).content).content;
  const approval = owed.find((item) => item.deviceId === row.deviceId);
  assert.equal(approval.done.includes(settlement.project), false);
  assert.equal(approval.projects.find((p) => p.projectId === settlement.project).conflicts[0].epoch, 2);
  // No immediate retry.
  world.seen.length = 0;
  await phone.sync.refresh();
  assert.deepEqual([world.seen.filter(isPost('envelopes')).length, settlement.state.members.has(hexOf(chen.id))], [0, true]);
  for (let i = 0; i < 4; i++) {
    phone.now += 60_000;
    await phone.sync.refresh();
  }
  assert.equal(gifts(world, settlement), 2);
  const final = JSON.parse((await phone.store.read(world.teamId)).content).content;
  const kept = final.owed.find((item) => item.deviceId === row.deviceId);
  assert.equal(kept.done.includes(settlement.project), false);
  assert.equal(kept.projects.find((p) => p.projectId === settlement.project).conflicts[0].attempts, 3);
});

async function shelvedApproval() {
  const team = await fullSlot();
  const { world, phone, settlement, row } = team;
  for (let i = 0; i < 4; i++) {
    await phone.sync.refresh();
    phone.now += 61_000;
  }
  const conflict = async () => {
    const { owed } = JSON.parse((await phone.store.read(world.teamId)).content).content;
    const approval = owed.find((item) => item.deviceId === row.deviceId);
    return approval.projects.find((p) => p.projectId === settlement.project).conflicts[0];
  };
  assert.equal((await conflict()).attempts, 3);
  await phone.restart();
  world.seen.length = 0;
  await phone.sync.refresh();
  const sent = () => world.seen.filter(isPost(settlement.project + '/envelopes'));
  assert.equal(sent().length, 0);
  return { ...team, sent, conflict };
}

test('revoking this device retries a shelved slot once even after a restart', async () => {
  const { phone, world, own, sent } = await shelvedApproval();
  await phone.revoke(own);
  assert.equal(sent().length, 1);
  assert.equal(world.seen.filter(isPost('chain')).length, 1);
  assert.equal(phone.team.farewell.reason, 'revoked');
});

test('a long list of shelved slots can finish in one manual revocation across request windows', async () => {
  const { world, phone, settlement, row, own } = await fullSlot(17);
  for (let pass = 0; pass < 12; pass++) {
    await phone.sync.refresh();
    phone.now += 61_000;
    const { owed } = JSON.parse((await phone.store.read(world.teamId)).content).content;
    const approval = owed.find((item) => item.deviceId === row.deviceId);
    const progress = approval.projects.find((p) => p.projectId === settlement.project);
    if (progress.conflicts?.filter((item) => item.attempts === 3).length === 17) break;
    assert.ok(pass < 11, 'all 17 slots should reach the background limit');
  }
  await phone.restart();
  await phone.sync.refresh();
  world.seen.length = 0;
  phone.meanwhile = async () => { phone.now += 60_000; };
  assert.equal(await obstacleOf(phone.revoke(own)), '');
  const posts = world.seen.filter(isPost(settlement.project + '/envelopes'));
  assert.equal(posts.length, 17);
  assert.equal(new Set(posts.map((post) => JSON.parse(post.body).envelopes[0].epoch)).size, 17);
  assert.equal(phone.team.farewell.reason, 'revoked');
});

test('restoring during a local budget wait stops the final delivery and revocation', async () => {
  const { phone, world, own, sent } = await shelvedApproval();
  phone.sync.recentRequests = Array(100).fill(phone.now);
  phone.meanwhile = async () => {
    phone.now += 60_000;
    world.isRestoring = true;
  };
  assert.equal(await obstacleOf(phone.revoke(own)), 'restoring');
  assert.equal(sent().length, 0);
  assert.equal(world.seen.filter(isPost('chain')).length, 0);
});

for (const step of ['members', 'envelopes']) {
  test(`a header-only rate limit on ${step} pauses a manual revocation`, async () => {
    const { phone, world, own, conflict } = await shelvedApproval();
    let lists = 0;
    world.answer = async ({ path }) => {
      if (step === 'members' && path.endsWith('/members') && ++lists === 2 ||
        step === 'envelopes' && path.endsWith('/envelopes')) return reply(429, '', { 'retry-after': '90' });
      return null;
    };
    assert.equal(await obstacleOf(phone.revoke(own)), 'too-often');
    assert.equal(world.seen.filter(isPost('chain')).length, 0);
    assert.equal(phone.team.deviceId, own.id);
    assert.equal((await conflict()).attempts, 3);
  });
}

test('revocation waits through rate limits and network loss on a shelved slot', async () => {
  const { phone, world, own, sent, conflict } = await shelvedApproval();
  for (const [answer, reason] of [
    [NO_NETWORK, 'unreached'], [() => reply(429, { error: 'rate_limited', retryAfter: 90 }), 'too-often'],
  ]) {
    world.seen.length = 0;
    world.answer = async (request) => isPost('envelopes')(request) ? answer() : null;
    assert.equal(await obstacleOf(phone.revoke(own)), reason);
    assert.equal(sent().length, 1);
    assert.equal(world.seen.filter(isPost('chain')).length, 0);
    assert.equal(phone.team.deviceId, own.id);
    assert.equal((await conflict()).attempts, 3);
  }
  world.answer = null;
  phone.now += 91_000;
  await phone.restart();
  await phone.sync.refresh();
  await phone.revoke(own);
  assert.equal(phone.team.farewell.reason, 'revoked');
});

test('a pause stops a manual retry, and a full slot is still not a receipt', async () => {
  const { phone, world, own, settlement, sent, conflict } = await shelvedApproval();
  world.changes.due('something_new', { project: settlement });
  assert.equal(await obstacleOf(phone.revoke(own)), 'paused');
  assert.equal(sent().length, 0);
  world.rekeys.length = 0;
  world.answer = async (request) => isPost('chain')(request) ? reply(403, { error: 'forbidden' }) : null;
  await assert.rejects(phone.revoke(own));
  assert.equal(sent().length, 1);
  assert.equal((await conflict()).attempts, 3);
  await phone.sync.refresh();
  assert.equal(sent().length, 1);
});

test('only confirming a project departure retries a shelved slot', async () => {
  const { phone, world, own, lin, chen, settlement, sent, conflict } = await shelvedApproval();
  const id = settlement.project;
  const leave = (scope) => phone.sync.membership(world.teamId, own.id, id, scope, () => true);
  world.answer = async (request) => {
    if (request.path.endsWith(id + '/members')) {
      return reply(200, { members: [lin, chen].map(({ id: accountId }) => ({ accountId, role: 'lead' })) });
    }
    if (isPost('envelopes')(request)) return reply(429, { error: 'rate_limited', retryAfter: 90 });
    if (isPost('leave')(request)) return reply(200, { accountId: lin.id });
    return null;
  };
  const scope = await leave(null);
  assert.equal(sent().length, 0);
  assert.equal(await obstacleOf(leave(scope)), 'too-often');
  assert.equal(sent().length, 1);
  assert.equal(world.seen.filter(isPost('leave')).length, 0);
  assert.equal((await conflict()).attempts, 3);
});

test('a successful final delivery is saved even when revocation itself fails', async () => {
  const { phone, world, own, settlement, row, sent, conflict } = await shelvedApproval();
  const i = settlement.envelopes.findIndex((key) => key.deviceId === row.deviceId && key.epoch === 2);
  settlement.envelopes.splice(i, 1);
  world.answer = async (request) => isPost('chain')(request) ? reply(403, { error: 'forbidden' }) : null;
  await assert.rejects(phone.revoke(own));
  assert.equal(sent().length, 1);
  assert.equal(await conflict(), undefined);
  await phone.restart();
  await phone.sync.refresh();
  assert.equal(sent().length, 1);
});

test('the approving phone defers project keys while a device is being removed', async () => {
  const team = await ownersPhone();
  const { world, phone, lin, settlement } = team;
  const row = await askToJoin(world, lin);
  await letIn(team, row);
  world.answer = async (request, who) => {
    if (!request.path.endsWith('/devices')) return null;
    const data = JSON.parse(world.route(request, who).body);
    data.devices.find((device) => device.deviceId === row.deviceId).revokedAt = new Date(world.time).toISOString();
    return reply(200, data);
  };
  await phone.sync.refresh();
  assert.equal(gifts(world, settlement), 0);
  world.answer = null;
  await phone.sync.refresh();
  assert.deepEqual(epochsFor(settlement, row.deviceId), [1, 2]);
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

test('a previous approval still gets a missing older key once the approving phone has it', async () => {
  const team = await ownersPhone();
  const { world, phone, lin, own, settlement } = team;
  await world.refresh(settlement);
  await world.refresh(settlement);
  const older = settlement.envelopes.find((row) => row.deviceId === own.id && row.epoch === 3);
  assert.ok(older);
  settlement.envelopes = settlement.envelopes.filter((row) => row !== older);
  const row = await askToJoin(world, lin);
  await letIn(team, row);
  await phone.sync.refresh();
  assert.deepEqual(epochsFor(settlement, row.deviceId), [1, 2, 4]);
  settlement.envelopes.push(older);
  await phone.restart();
  await phone.sync.refresh();
  assert.deepEqual(epochsFor(settlement, row.deviceId), [1, 2, 3, 4]);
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

test('what is in a paused project is sealed again once that has passed its check', async () => {
  const { world, phone, settlement } = await newInProject();
  const { id } = await world.write(settlement, { name: '对账前检查', body: '先看昨天的差额。' });
  const [, info] = settlement.objects.get(`1-${settlement.project}`);
  const [, text] = settlement.objects.get(`3-${id}`);
  const { signature } = text;
  text.signature = info.signature;
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, world.count('/objects/wraps')], [{ 'P-1': 'invalid_signature' }, 0]);
  text.signature = signature;
  await phone.sync.resync(world.teamId);
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, epochOf(info.wraps.at(-1).record)], [{}, settlement.state.epoch]);
});

/** The keys that this phone has sent for a scope, as often as it did. */
const gifts = ({ seen }, { project = '/envelopes' }) => seen.filter((request) =>
  isPost('envelopes')(request) && request.path.includes(project)).length;

test('an approval that gets into the record later still brings the keys', async () => {
  for (const [isLate, isOffline, isDone] of [[false, false, true], [true, true, true], [true, false, false]]) {
    const team = await ownersPhone();
    const { world, phone, lin, settlement } = team;
    const row = await askToJoin(world, lin);
    const isRecord = ({ path }) => path.startsWith(`/api/v1/teams/${world.teamId}/chain/`);
    const { seq } = world.team.state.head;
    const { body } = world.route({ method: 'GET', path: `/api/v1/teams/${world.teamId}/chain/from/${seq + 1}` }, lin);
    let [isBehind, isAway] = [false, false];
    world.answer = async (request) => {
      if (isPost('approve')(request)) isBehind = true;
      if (isAway && request.path !== '/api/v1/teams') NO_NETWORK();
      return isBehind && isRecord(request) ? reply(200, body) : null;
    };
    await letIn(team, row);
    await phone.sync.refresh();
    assert.equal(world.count('/envelopes/from/') > 0 && gifts(world, settlement), 0);
    if (isLate) phone.now += 3 * DAY;
    isAway = isOffline;
    await phone.sync.refresh();
    // Its time only counts when somebody has said that it is not in the record.
    [isBehind, isAway] = [false, false];
    await phone.sync.refresh();
    assert.deepEqual(epochsFor(settlement, row.deviceId), isDone ? [1, 2] : [], `${isLate} ${isOffline}`);
  }
});

test('whoever comes back to the team gets nothing of a project that has not taken them in again', async () => {
  const team = await ownersPhone();
  const { world, phone, tang, settlement } = team;
  await world.join(tang);
  await world.grant(settlement, tang);
  await world.remove(tang);
  // 唐棠 came back and has lost that device too. The project still has them from before.
  await world.revoke(await world.join(tang));
  const row = await askToJoin(world, tang);
  await letIn(team, row);
  await phone.sync.refresh();
  assert.equal(settlement.state.members.has(hexOf(tang.id)), true);
  assert.deepEqual([epochsFor(settlement, row.deviceId), gifts(world, settlement), phone.pauses], [[], 0, {}]);
  assert.equal(epochsFor(world.team, row.deviceId).length, 3);
});

for (const status of [403, 404]) {
  test(`a ${status} keeps the approving device's batch pending for a fresh check`, async () => {
    const team = await ownersPhone();
    const { world, phone, lin, settlement } = team;
    await world.refresh(settlement);
    const row = await askToJoin(world, lin);
    await letIn(team, row);
    const sending = isPost(settlement.project + '/envelopes');
    world.answer = async (request) => sending(request)
      ? reply(status, { error: status === 403 ? 'forbidden' : 'not_found' }) : null;
    await phone.sync.refresh();
    world.answer = null;
    await phone.sync.refresh();
    assert.equal(world.seen.filter(sending).length, 1);
    assert.deepEqual(epochsFor(settlement, row.deviceId), []);
    await phone.restart();
    phone.now += 60_000;
    await phone.sync.refresh();
    assert.deepEqual(epochsFor(settlement, row.deviceId), [1, 2, 3]);
    assert.equal(world.seen.filter(sending).length, 2);
  });
}

test('keys that the server refuses are not sent again immediately', async () => {
  for (const [answer, times] of [
    [() => reply(400, { error: 'invalid_request' }), 1], [() => reply(403, { error: 'forbidden' }), 1],
    [() => reply(409, { error: 'rekey_pending' }), 3], [() => reply(403, '<html></html>'), 3], [NO_NETWORK, 3],
  ]) {
    const team = await ownersPhone();
    const { world, phone, lin, settlement } = team;
    await letIn(team, await askToJoin(world, lin));
    world.answer = async (request) => (isPost('envelopes')(request) ? answer() : null);
    for (let i = 0; i < 3; i++) await phone.sync.refresh();
    assert.equal(gifts(world, settlement), times, `${answer}`);
  }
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

test('unconfirmed membership pauses both kinds of delivery without a rekey task', async () => {
  const team = await ownersPhone();
  const { world, phone, settlement, lin, tang, chenComputer } = team;
  const old = await world.join(tang);
  await world.grant(settlement, tang);
  await world.revoke(old);
  await world.refresh(settlement);
  const row = await askToJoin(world, lin);
  await letIn(team, row);
  const peer = await world.addDevice(tang, world.computer, { method: 4 });
  const visitor = person('Visitor');
  await world.join(visitor);
  const before = world.anchors();
  // The grant is beyond the anchor of its signer's revocation.
  settlement.lead = chenComputer;
  await world.grant(settlement, visitor);
  await world.commit(world.team, world.computer, [fields(7, idBytes(chenComputer.id), 1)], {
    rotate: (draft) => { draft.devices.get(hexOf(chenComputer.id)).revoked = true; }, anchors: before,
  });
  settlement.lead = world.computer;
  await world.refresh(settlement);
  const sent = () => world.seen.filter((r) => isPost('envelopes')(r) && r.path.includes(settlement.project))
    .flatMap((r) => JSON.parse(r.body).envelopes.map((item) => item.deviceId));
  assert.equal(world.rekeys.length, 0);
  await phone.sync.refresh();
  assert.deepEqual(sent(), []);
  await world.takeOut(settlement, visitor);
  await phone.sync.refresh();
  assert.deepEqual(new Set(sent()), new Set([row.deviceId, peer.id]));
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

test('what is there waits for the newest key, and for nobody once it is sealed', async () => {
  const { world, phone, own, settlement } = await newInProject();
  await world.refresh(settlement);
  const isNewest = ({ deviceId, epoch }) => deviceId === own.id && epoch === settlement.state.epoch;
  const [key] = settlement.envelopes.filter(isNewest);
  settlement.envelopes = settlement.envelopes.filter((row) => !isNewest(row));
  await phone.sync.refresh();
  assert.equal(world.count('/objects/wraps'), 0);
  settlement.envelopes.push(key);
  await phone.sync.refresh();
  assert.deepEqual([isReadable(settlement), world.count('/objects/wraps')], [true, 1]);
  const other = await newInProject();
  await other.world.rewrapAll(other.settlement);
  await other.phone.sync.refresh();
  assert.equal(other.world.count('/objects/wraps'), 0);
});

test('whoever leads the project no longer seals nothing there', async () => {
  const { world, phone, lin, chenComputer, settlement } = await newInProject();
  await world.commit(settlement, chenComputer, [fields(22, idBytes(lin.id), MEMBER)], {
    rotate: (draft) => { draft.members.get(hexOf(lin.id)).role = MEMBER; },
  });
  await phone.sync.refresh();
  assert.deepEqual([isReadable(settlement), world.count('/objects/wraps')], [false, 0]);
  // Nor does it look at what is there again and again.
  world.seen.length = 0;
  await phone.sync.refresh();
  assert.equal(world.count('/versions/'), 0);
});

test('a version that counts is sealed again beside a newer one that does not', async () => {
  const team = await ownersPhone();
  const { world, phone, tang, chenComputer, settlement } = team;
  const before = world.anchors();
  // 陈默 writes on the computer at the same time as that is taken out of the team.
  await world.publish(settlement, 1, settlement.project, fields('结算', '改过的介绍'), chenComputer);
  await world.commit(world.team, world.computer, [fields(7, idBytes(chenComputer.id), 1)], {
    rotate: (draft) => { draft.devices.get(hexOf(chenComputer.id)).revoked = true; }, anchors: before,
  });
  await world.refresh(settlement);
  const invite = world.openInvite(tang, { project: settlement });
  await letIn(team, await askToJoin(world, tang, { inviteId: invite.id }));
  await phone.sync.refresh();
  assert.equal(phone.content.projects[0].name, '结算服务');
  const [, ...versions] = settlement.objects.get(`1-${settlement.project}`);
  const { epoch } = settlement.state;
  assert.deepEqual(versions.map(({ wraps }) => epochOf(wraps.at(-1).record)), [epoch, epoch]);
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

test('skills and prompts from before stay the way they are', async () => {
  const team = await ownersPhone();
  const { world, phone, tang, settlement } = team;
  const review = await world.write(settlement, { name: '对账前检查', body: '先看昨天的差额。' });
  await world.activate(settlement, [review]);
  const shared = await world.write(world.team, { name: '代码审查', body: '先看测试。' });
  const invite = world.openInvite(tang, { project: settlement });
  await letIn(team, await askToJoin(world, tang, { inviteId: invite.id }));
  await phone.sync.refresh();
  const wrapsOf = (scope, key) => scope.objects.get(key)[1].wraps.length;
  assert.deepEqual([wrapsOf(settlement, `3-${review.id}`), wrapsOf(world.team, `3-${shared.id}`),
    wrapsOf(settlement, `4-${settlement.project}`)], [0, 0, 1]);
});

test('what is no longer there, or is something else by now, holds up nothing of the rest', async () => {
  const team = await ownersPhone();
  const { world, phone, tang, settlement } = team;
  const review = await world.write(settlement, { name: '对账前检查', body: '先看昨天的差额。' });
  await world.activate(settlement, [review]);
  const id = await world.addRepository(settlement, 1, 'https://git.example.test/pay/settlement');
  const invite = world.openInvite(tang, { project: settlement });
  const row = await askToJoin(world, tang, { inviteId: invite.id });
  await phone.sync.refresh();
  assert.deepEqual([phone.content.projects[0].inUse, phone.pauses], [1, {}]);
  const kept = settlement.objects.get(`2-${id}`)[1];
  const { body, ciphertext, signature } =
    await world.encrypt(settlement, 2, id, 1, fields(1, 'https://git.example.test/other'), world.computer);
  Object.assign(kept, { header: base64Of(body), ciphertext: base64Of(ciphertext), signature: base64Of(signature) });
  settlement.objects.get(`4-${settlement.project}`)[1] = undefined;
  await letIn(team, row);
  await phone.sync.refresh();
  const [, info] = settlement.objects.get(`1-${settlement.project}`);
  assert.deepEqual([epochOf(info.wraps.at(-1).record), kept.wraps.length, world.count('/objects/wraps')],
    [settlement.state.epoch, 0, 1]);
  await phone.sync.refresh();
  assert.equal(world.count('/objects/wraps'), 1);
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

test('an invitation brings in nobody but whoever has used it', async () => {
  const { world, phone, lin, tang } = await ownersPhone();
  const [he, zhou, wu, out] = ['何佳', '周衡', '吴越', '郑和'].map(person);
  const good = await askToJoin(world, he, { inviteId: world.openInvite(he).id });
  // 唐棠 has none, and the one that 周衡 came by is over, whatever else there is.
  await askToJoin(world, tang, { inviteId: '' });
  const over = world.openInvite(zhou);
  over.isRevoked = true;
  world.openInvite(zhou);
  await askToJoin(world, zhou, { inviteId: over.id });
  // Whoever used one that was meant for them is in the team by that, or not at all.
  await askToJoin(world, wu, { inviteId: world.openInvite(wu, { who: wu }).id });
  await world.join(out);
  await world.remove(out, { reason: 2 });
  await askToJoin(world, out, { inviteId: '' });
  world.openInvite(lin);
  const own = await askToJoin(world, lin);
  await phone.sync.refresh();
  assert.deepEqual(phone.content.waiting.map(({ requestId, invite }) => [requestId, invite]).sort(),
    [[good.requestId, 'open'], [own.requestId, '']].sort());
});

for (const list of ['projects', 'members', 'devices', 'projects on leave']) {
  test('a gap in the last ' + list + ' list cannot waive a shelved delivery', async () => {
    const { phone, world, own, lin, chen, settlement, row, sent, conflict } = await shelvedApproval();
    const leaving = list === 'projects on leave';
    const name = leaving ? 'projects' : list;
    const last = leaving ? 3 : 2;
    let reads = 0;
    world.answer = async (request, who) => {
      if (request.path.endsWith(settlement.project + '/members')) {
        return reply(200, { members: [lin, chen].map(({ id: accountId }) => ({ accountId, role: 'lead' })) });
      }
      if (request.path.endsWith(world.teamId + '/' + name) && ++reads === last) {
        const data = JSON.parse(world.route(request, who).body);
        const before = data[name].length;
        data[name] = data[name].filter(item => item.id !== settlement.project &&
          (name !== 'members' || item.accountId !== lin.id) && item.deviceId !== row.deviceId);
        assert.equal(data[name].length, before - 1);
        return reply(200, data);
      }
      if (isPost('envelopes')(request)) return reply(429, { error: 'rate_limited', retryAfter: 90 });
      if (isPost('leave')(request)) return reply(200, { accountId: lin.id });
      return null;
    };
    const leave = scope => phone.sync.membership(world.teamId, own.id, settlement.project, scope, () => true);
    const result = await obstacleOf(leaving ? leave(await leave(null)) : phone.revoke(own));
    assert.equal(reads, last);
    assert.equal(result, 'changed');
    assert.equal(sent().length, 0);
    assert.equal(world.seen.filter(isPost(leaving ? 'leave' : 'chain')).length, 0);
    assert.equal(phone.team.deviceId, own.id);
    assert.equal((await conflict()).attempts, 3);
  });
}

test('an explicit revocation of the recipient lets this phone retire without delivering', async () => {
  const { phone, world, own, row, sent } = await shelvedApproval();
  world.answer = async (request, who) => {
    if (!request.path.endsWith('/devices')) return null;
    const data = JSON.parse(world.route(request, who).body);
    data.devices.find(device => device.deviceId === row.deviceId).revokedAt = new Date(world.time).toISOString();
    return reply(200, data);
  };
  await phone.revoke(own);
  assert.equal(sent().length, 0);
  assert.equal(world.seen.filter(isPost('chain')).length, 1);
  assert.equal(phone.team.farewell.reason, 'revoked');
});
