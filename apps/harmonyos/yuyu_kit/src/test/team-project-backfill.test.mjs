// A project can have a key for a member whose new phone was approved outside the project.

import assert from 'node:assert/strict';
import test from 'node:test';
import { TEAM_REQUEST_BUDGET } from '../main/ets/team/TeamHttp.ts';
import { reply } from './company-server.mjs';
import { Phone } from './team-phone.mjs';
import { ADMIN, paymentsTeam, person } from './team-world.mjs';

async function replacementPhone({ readBefore = false } = {}) {
  const { world, chen, chenComputer, tang, checkout } = await paymentsTeam();
  const admin = await world.join(person('Admin'), { role: ADMIN });
  const own = await world.addDevice(chen, chenComputer);
  const phone = new Phone(world, chen);
  await phone.holds(own);
  const old = await world.join(tang);
  await world.grant(checkout, tang);
  await world.revoke(old);
  await world.refresh(checkout);
  if (readBefore) await phone.sync.refresh();
  const replacement = await world.addDevice(tang, admin, { method: 4 });
  // The fixture normally supplies every key. This admin only has the team's keys.
  checkout.envelopes = checkout.envelopes.filter((row) => row.deviceId !== replacement.id);
  return { world, phone, own, tang, checkout, replacement };
}

const isUpload = ({ method, path }) => method === 'POST' && path.endsWith('/envelopes');
const uploads = (world) => world.seen.filter(isUpload);
const epochs = (world) => uploads(world).map(({ body }) => JSON.parse(body).envelopes.map((row) => row.epoch));

test('a project peer supplies a replacement phone once, newest key first', async () => {
  const { world, phone, own, checkout, replacement } = await replacementPhone();
  const keys = [4, 3].map((epoch) => checkout.keys.get(epoch));
  await phone.sync.refresh();
  const path = `/api/v1/teams/${world.teamId}/projects/${checkout.project}/envelopes`;
  assert.deepEqual(uploads(world).map((row) => row.path), [path]);
  const sent = JSON.parse(uploads(world)[0].body);
  assert.equal(sent.senderDeviceId, own.id);
  // The grant made epoch 3. Taking the old device out made epoch 4.
  assert.deepEqual(sent.envelopes.map(({ deviceId, epoch }) => [deviceId, epoch]),
    [[replacement.id, 4], [replacement.id, 3]]);
  assert.deepEqual(checkout.envelopes.filter((row) => row.deviceId === replacement.id).map((row) => row.epoch), [4, 3]);
  // The server fixture has the receiving phone open each envelope.
  assert.deepEqual([4, 3].map((epoch) => checkout.keys.get(epoch)), keys);
  await phone.sync.refresh();
  await phone.restart();
  await phone.sync.refresh();
  assert.equal(uploads(world).length, 1);
  assert.deepEqual(phone.pauses, {});
});

test('a long refresh leaves room for delivery and rechecks suspensions after the break', async () => {
  const { world, phone, tang } = await replacementPhone();
  const bring = phone.sync.bring.bind(phone.sync);
  // As if reading other projects left only two requests in every pass.
  phone.sync.bring = async (teamId, api, ...args) => {
    const end = await bring(teamId, api, ...args);
    api.asked = TEAM_REQUEST_BUDGET - 2;
    return end;
  };
  phone.meanwhile = async () => { world.suspended.add(tang.id); };
  await phone.sync.refresh(false, true);
  assert.deepEqual(epochs(world), []);
  assert.ok(phone.waited.includes(60_000));
  world.suspended.clear();
  phone.meanwhile = async () => {};
  await phone.sync.refresh(false, true);
  assert.deepEqual(epochs(world), [[4, 3]]);
  const rests = phone.waited.length;
  await phone.sync.refresh(false, true);
  assert.equal(phone.waited.length, rests);
});

test('a later team approval is found, but keys from later project rotations are already there', async () => {
  const { world, phone, checkout } = await replacementPhone({ readBefore: true });
  assert.deepEqual(epochs(world), []);
  await world.refresh(checkout);
  await phone.sync.refresh(false, true);
  await world.join(person('Visitor'));
  await phone.sync.refresh(false, true);
  assert.deepEqual(epochs(world), [[4, 3]]);
});

test('a gap in the sending phone keys stays pending across restarts', async () => {
  const { world, phone, checkout, own } = await replacementPhone();
  const older = checkout.envelopes.find((row) => row.deviceId === own.id && row.epoch === 3);
  assert.ok(older);
  checkout.envelopes = checkout.envelopes.filter((row) => row !== older);
  await phone.sync.refresh();
  assert.deepEqual(epochs(world), [[4]]);
  await phone.restart();
  checkout.envelopes.push(older);
  await phone.sync.refresh();
  await phone.sync.refresh();
  assert.deepEqual(epochs(world), [[4], [3]]);
});

test('an outage, throttling, rekey or invalid receipt defers the batch until a fresh read', async () => {
  const { world, phone } = await replacementPhone();
  for (const response of [null, reply(429, { error: 'rate_limited' }), reply(409, { error: 'rekey_pending' }),
    reply(200, {}), reply(200, { stored: 3 })]) {
    const before = uploads(world).length;
    world.answer = async (request) => {
      if (!isUpload(request)) return null;
      if (response === null) throw new Error('offline');
      return response;
    };
    await phone.sync.refresh();
    assert.equal(uploads(world).length, before + 1);
    phone.now += 60_000;
    assert.deepEqual(phone.pauses, {});
  }
  world.answer = null;
  await phone.restart();
  await phone.sync.refresh();
  await phone.sync.refresh();
  assert.deepEqual(epochs(world), Array.from({ length: 6 }, () => [4, 3]));
});

test('a manual refresh observes the upload delay and rechecks eligibility after it', async () => {
  const { world, phone, replacement } = await replacementPhone();
  world.answer = async (r) => isUpload(r) ?
    reply(429, { error: 'rate_limited' }, { 'Retry-After': '60' }) : null;
  await phone.sync.refresh();
  world.answer = null;
  phone.now += 59_999;
  await phone.sync.refresh();
  assert.equal(uploads(world).length, 1);
  await world.revoke(replacement);
  phone.now += 1;
  await phone.sync.refresh();
  assert.equal(uploads(world).length, 1);
});

test('a lost receipt can be reconciled with stored zero without overwriting a single envelope', async () => {
  const { world, phone, checkout, replacement } = await replacementPhone();
  const delivered = () => checkout.envelopes.filter((row) => row.deviceId === replacement.id);
  world.answer = async (request, who) => {
    if (!isUpload(request)) return null;
    await world.route(request, who);
    throw new Error('lost response');
  };
  await phone.sync.refresh();
  const before = delivered();
  assert.equal(before.length, 2);
  world.answer = null;
  await phone.restart();
  await phone.sync.refresh();
  await phone.sync.refresh();
  assert.deepEqual(epochs(world), [[4, 3], [4, 3]]);
  assert.deepEqual(delivered(), before);
});

test('a full slot splits the batch and a busy second half never repeats the first', async () => {
  const { world, phone, checkout, replacement } = await replacementPhone();
  const givers = [world.computer, await world.join(person('Peer A')), await world.join(person('Peer B'))];
  for (const sender of givers) await world.seal(checkout, 3, replacement.id, sender);
  world.answer = async (request) => {
    if (!isUpload(request)) return null;
    const { envelopes } = JSON.parse(request.body);
    return envelopes[0].epoch === 3 ? reply(429, { error: 'rate_limited' }) : null;
  };
  await phone.sync.refresh();
  assert.deepEqual(epochs(world), [[4, 3], [4], [3]]);
  world.answer = null;
  await phone.restart();
  await phone.sync.refresh();
  await phone.sync.refresh();
  assert.deepEqual(epochs(world), [[4, 3], [4], [3], [3]]);
});

test('pending delivery never survives revocation, removal, or a later grant', async () => {
  for (const reason of ['device', 'team', 'project', 'rejoin']) {
    const { world, phone, tang, checkout, replacement } = await replacementPhone();
    world.answer = async (req) => isUpload(req) ? reply(429, { error: 'rate_limited' }) : null;
    await phone.sync.refresh();
    world.answer = null;
    if (reason === 'device') await world.revoke(replacement);
    else if (reason === 'team') await world.remove(tang);
    else {
      await world.takeOut(checkout, tang);
      if (reason === 'rejoin') await world.grant(checkout, tang);
    }
    await phone.restart();
    await phone.sync.refresh();
    assert.deepEqual(epochs(world), [[4, 3]], reason);
  }
});

test('the signed records alone do not override suspensions, pending changes or missing lists', async () => {
  const { world, phone, checkout, tang, replacement } = await replacementPhone();
  phone.isStill = true;
  world.suspended.add(tang.id);
  await phone.sync.refresh();
  world.suspended.clear();
  world.isRestoring = true;
  await phone.sync.refresh();
  world.isRestoring = false;
  world.changes.due('something_new', { project: checkout });
  await phone.sync.refresh();
  world.rekeys.length = 0;
  for (const list of ['members', 'devices', 'rekey']) {
    world.answer = async ({ path }) => path.endsWith(`/${list}`) ? reply(502, '') : null;
    await phone.sync.refresh();
  }
  for (const list of ['members', 'devices']) {
    world.answer = async (request, who) => {
      if (!request.path.endsWith(`/${list}`)) return null;
      const data = JSON.parse(world.route(request, who).body);
      if (list === 'members') data.members.find((row) => row.accountId === tang.id).accountStatus = 'disabled';
      else data.devices.find((row) => row.deviceId === replacement.id).revokedAt = new Date(world.time).toISOString();
      return reply(200, data);
    };
    await phone.sync.refresh();
  }
  assert.deepEqual(epochs(world), []);
  world.answer = null;
  await phone.sync.refresh();
  assert.deepEqual(epochs(world), [[4, 3]]);
});

test('the project can remove a recipient while the phone reads its contents', async () => {
  const { world, phone, checkout, tang } = await replacementPhone();
  let changed = false;
  world.answer = async ({ path }) => {
    if (!changed && path.endsWith(`/${checkout.project}/resources`)) {
      await world.takeOut(checkout, tang);
      changed = true;
    }
    return null;
  };
  await phone.sync.refresh();
  assert.ok(changed);
  assert.deepEqual(epochs(world), []);
});

test('delayed operations use no network slots and do not trip the offline cutoff', async () => {
  const { phone, world } = await replacementPhone();
  const api = phone.sync.refreshApi(true, () => true);
  world.answer = async (r) => r.path.endsWith('/devices') ? reply(429, { error: 'rate_limited', retryAfter: 60 }) : null;
  await assert.rejects(api.devices(world.teamId));
  const requests = phone.sync.recentCount();
  await assert.rejects(api.devices(world.teamId));
  await assert.rejects(api.devices(world.teamId));
  assert.equal(phone.sync.recentCount(), requests);
  assert.equal(api.asked, 1);
  assert.ok((await api.members(world.teamId)).length > 0);
});
