// A project can have a key for a member whose new phone was approved outside the project.

import assert from 'node:assert/strict';
import test from 'node:test';
import { TEAM_REQUEST_BUDGET } from '../main/ets/team/TeamHttp.ts';
import { reply } from './company-server.mjs';
import { Phone } from './team-phone.mjs';
import { ADMIN, paymentsTeam, person } from './team-world.mjs';

async function replacementPhone({ readBefore = false, both = false } = {}) {
  const { world, chen, chenComputer, tang, checkout, settlement } = await paymentsTeam();
  const admin = await world.join(person('Admin'), { role: ADMIN });
  const own = await world.addDevice(chen, chenComputer);
  const phone = new Phone(world, chen);
  await phone.holds(own);
  const old = await world.join(tang);
  await world.grant(checkout, tang);
  if (both) await world.grant(settlement, tang);
  await world.revoke(old);
  if (both) await world.refresh(settlement);
  await world.refresh(checkout);
  if (readBefore) await phone.sync.refresh();
  const replacement = await world.addDevice(tang, admin, { method: 4 });
  // The fixture normally supplies every key. This admin only has the team's keys.
  checkout.envelopes = checkout.envelopes.filter((row) => row.deviceId !== replacement.id);
  if (both) settlement.envelopes = settlement.envelopes.filter((row) => row.deviceId !== replacement.id);
  return { world, phone, own, tang, checkout, replacement, settlement };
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

for (const [cached, headerOnly] of [[false, false], [true, false], [true, true]]) {
  test(`a project key read limit preserves progress (cached: ${cached}, header only: ${headerOnly})`, async () => {
    const { world, phone, settlement, checkout } = await replacementPhone({ both: true, readBefore: cached });
    const project = () => phone.content.projects.find((p) => p.id === settlement.project);
    const before = cached ? structuredClone(project()) : null;
    if (cached) await world.refresh(settlement);
    const reads = (scope) => ({ method, path }) => method === 'GET' &&
      path.includes(scope.project + '/devices/') && path.includes('/envelopes/from/');
    const sent = (scope) => uploads(world).filter(({ path }) => path.includes(scope.project)).length;
    world.seen.length = 0;
    const limit = headerOnly ? reply(429, '', { 'Retry-After': '90' })
      : reply(429, { error: 'rate_limited', retryAfter: 90 });
    world.answer = async (request) => reads(settlement)(request) ? limit : null;
    await phone.sync.refresh();
    assert.equal(sent(checkout), 1);
    assert.equal(sent(settlement), 0);
    if (!cached) assert.equal(world.seen.filter(reads(checkout)).length, 1);
    if (cached) assert.deepEqual(project(), before);
    const progress = async () => JSON.parse((await phone.store.read(world.teamId)).content).content;
    const cursor = (await progress()).nextDelivery;
    assert.ok(cursor);
    world.answer = null;
    phone.now += 30_000;
    await phone.sync.refresh();
    if (cached) assert.deepEqual(project(), before);
    assert.equal((await progress()).nextDelivery, cursor);
    assert.equal(world.seen.filter(reads(settlement)).length, 1);
    assert.deepEqual([sent(settlement), sent(checkout)], [0, 1]);
    phone.now += 60_000;
    await phone.sync.refresh();
    assert.equal(world.seen.filter(reads(settlement)).length, 2);
    assert.deepEqual([sent(settlement), sent(checkout)], [1, 1]);
  });
}

test('delivery precedes resources and rotates across short passes, even over a restart', async () => {
  const { world, phone, checkout, settlement } = await replacementPhone({ both: true });
  // Leave only enough for one project per pass. The other project must get the next turn.
  const limit = () => {
    const create = phone.sync.refreshApi.bind(phone.sync);
    phone.sync.refreshApi = (...args) => {
      const api = create(...args);
      const submit = api.handOver.bind(api);
      api.handOver = async (...params) => {
        try { await submit(...params); } finally { api.asked = TEAM_REQUEST_BUDGET - 2; }
      };
      return api;
    };
  };
  limit();
  world.answer = async (req) => isUpload(req) ? reply(409, { error: 'rekey_pending' }) : null;
  await phone.sync.refresh();
  assert.equal(uploads(world).length, 1);
  const resource = world.seen.findIndex(({ path }) => path.endsWith('/resources'));
  assert.ok(resource === -1 || world.seen.findIndex(isUpload) < resource);
  assert.ok(!phone.waited.includes(60_000));
  await phone.restart();
  world.answer = null;
  limit();
  await phone.sync.refresh();
  assert.equal(uploads(world).length, 2);
  assert.deepEqual(new Set(uploads(world).map(({ path }) => path.split('/').at(-2))),
    new Set([checkout.project, settlement.project]));
  await phone.sync.refresh();
  assert.equal(uploads(world).length, 3);
});

test('a mismatched local epoch is fetched again and never delays its neighbors', async () => {
  const { world, phone, checkout } = await replacementPhone({ readBefore: true });
  const keys = phone.sync.entries.get(world.teamId).work.saved.keys.scopes.get(checkout.project).keys;
  keys.get(3).bytes().fill(0);
  await phone.sync.refresh();
  assert.deepEqual(epochs(world), [[4]]);
  await phone.restart();
  await phone.sync.refresh();
  assert.deepEqual(epochs(world), [[4], [3]]);
  assert.deepEqual(phone.pauses, {});
});

test('a receipt reaches disk before the next half, and a conflict has a finite retry budget', async () => {
  const { world, phone, checkout } = await replacementPhone();
  const pending = async () => {
    const saved = await phone.store.read(world.teamId);
    return JSON.parse(saved.content).content.backfill.find((item) => item.projectId === checkout.project);
  };
  let onDisk;
  world.answer = async (request) => {
    if (!isUpload(request)) return null;
    const batch = JSON.parse(request.body).envelopes;
    if (batch.length === 1 && batch[0].epoch === 4) return null;
    if (batch.length === 1 && !onDisk) onDisk = await pending();
    return reply(409, { error: 'team_conflict' });
  };
  await phone.sync.refresh();
  assert.deepEqual(epochs(world), [[4, 3], [4], [3]]);
  assert.deepEqual(onDisk.pending.map(({ first, last }) => [first, last]), [[3, 3]]);
  for (let i = 0; i < 5; i++) {
    await phone.restart();
    phone.now += 60_000;
    await phone.sync.refresh();
  }
  assert.deepEqual(epochs(world), [[4, 3], [4], [3], [3], [3]]);
  assert.equal((await pending()).conflicts[0].attempts, 3);
});

test('a failed receipt write stops delivery until the next pass', async () => {
  const { world, phone } = await replacementPhone();
  const write = phone.store.writeContent.bind(phone.store);
  let failed = false;
  phone.store.writeContent = async (...args) => {
    if (!failed && uploads(world).length > 1) {
      failed = true;
      throw new Error('storage unavailable');
    }
    await write(...args);
  };
  world.answer = async (r) => isUpload(r) && JSON.parse(r.body).envelopes.length > 1
    ? reply(409, { error: 'team_conflict' }) : null;
  await phone.sync.refresh();
  assert.equal(failed, true);
  assert.deepEqual(epochs(world), [[4, 3], [4]]);
  await phone.restart();
  await phone.sync.refresh();
  assert.deepEqual(epochs(world), [[4, 3], [4], [3]]);
});

test('a split batch gets fresh checks before either half leaves', async () => {
  const { world, phone, replacement } = await replacementPhone();
  world.answer = async (request) => {
    if (!isUpload(request)) return null;
    if (uploads(world).length === 1) await world.revoke(replacement);
    return reply(409, { error: 'team_conflict' });
  };
  await phone.sync.refresh();
  assert.deepEqual(epochs(world), [[4, 3]]);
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

test('the project can remove a recipient between discovery and submission', async () => {
  const { world, phone, checkout, tang } = await replacementPhone();
  let reads = 0;
  let changed = false;
  world.answer = async ({ path }) => {
    if (path.includes(`/${checkout.project}/chain/from/`) && ++reads === 2) {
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

for (const status of [403, 404]) {
  test(`project peers defer a ${status} and recheck the recipient before retrying`, async () => {
    const { world, phone, settlement, checkout, tang } = await replacementPhone({ both: true });
    world.answer = async (request) => isUpload(request)
      ? reply(status, { error: status === 403 ? 'forbidden' : 'not_found' }) : null;
    await phone.sync.refresh();
    assert.equal(uploads(world).length, 2);
    world.answer = null;
    await phone.sync.refresh();
    await phone.restart();
    await phone.sync.refresh();
    assert.equal(uploads(world).length, 2);
    await world.takeOut(settlement, tang);
    phone.now += 60_000;
    await phone.sync.refresh();
    assert.equal(uploads(world).length, 3);
    assert.ok(uploads(world).at(-1).path.endsWith(checkout.project + '/envelopes'));
  });
}
