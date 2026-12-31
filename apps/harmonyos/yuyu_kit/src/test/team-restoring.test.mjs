// What a phone keeps while its server is brought back from a backup. Such a server may lack the newest commits, and
// know nobody who came after the backup, until somebody's computer brings all of that again.

import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountError } from '../main/ets/index.ts';
import { DAY, HOUR, MINUTE, reply } from './company-server.mjs';
import { newcomer, newPhone, obstacleOf, Phone } from './team-phone.mjs';
import { fields, paymentsTeam, person, PHONE, TeamWorld } from './team-world.mjs';

/** The phone of somebody in the team, which is approved and has read it. */
async function approvedPhone(name = 'chen') {
  const team = await paymentsTeam();
  const { world, chenComputer, [name]: who } = team;
  const device = await world.addDevice(who, name === 'lin' ? world.computer : chenComputer, { kind: PHONE });
  const phone = new Phone(world, who);
  await phone.holds(device);
  await phone.sync.refresh();
  return { ...team, phone };
}

for (const notice of ['farewell.json', 'leave.json']) {
  test(`a damaged ${notice} hides the old view until a fresh team and project check`, async () => {
    const { phone, world, settlement } = await approvedPhone();
    const { deviceId } = phone.team;
    const [keyFile] = phone.files.find('/keys');
    const path = keyFile.replace(/keys$/, notice);
    const damaged = new TextEncoder().encode('{');
    phone.files.all.set(path, damaged);
    await phone.restart();
    assert.deepEqual([phone.team.approval, phone.content], ['unknown', null]);
    world.seen.length = 0;
    const exposed = [];
    phone.sync.changed = () => {
      if (phone.team?.content) exposed.push(phone.team.approval);
    };
    world.answer = ({ path }) => path.includes(`${settlement.project}/chain/`)
      ? reply(503, { error: 'unavailable' }) : null;
    await phone.sync.refresh();
    assert.deepEqual([exposed, phone.content, phone.safe.keys.size], [[], null, 1]);
    assert.deepEqual(phone.files.all.get(path), damaged);
    assert.ok(world.seen.some((request) => request.path.includes(`${settlement.project}/chain/`)));
    world.answer = null;
    await phone.sync.refresh();
    assert.deepEqual([phone.team.approval, phone.team.deviceId, phone.content?.projects.length],
      ['approved', deviceId, 2]);
    assert.deepEqual(phone.files.all.get(`${path}.damaged`), damaged);
    await phone.restart();
    assert.deepEqual([phone.team.approval, phone.content?.projects.length], ['approved', 2]);
  });
}

test('a damaged notice cannot reopen an unlisted project or bypass the current device list', async () => {
  const { phone, world, settlement, checkout } = await approvedPhone();
  const [keyFile] = phone.files.find('/keys');
  const path = keyFile.replace(/keys$/, 'leave.json');
  phone.files.all.set(path, new TextEncoder().encode('{'));
  await phone.restart();
  world.seen.length = 0;
  world.answer = ({ path }) => path.endsWith('/devices') ? reply(200, { devices: [] }) : null;
  await phone.sync.refresh();
  assert.deepEqual([phone.team.approval, phone.content, phone.safe.keys.size], ['unknown', null, 1]);
  assert.equal(phone.files.all.has(path), true);
  world.answer = ({ path }) => path.endsWith('/projects')
    ? reply(200, { projects: [{ id: checkout.project, code: 'P-2' }] }) : null;
  await phone.sync.resync(world.teamId);
  assert.deepEqual(phone.content?.projects.map(({ id }) => id), [checkout.project]);
  assert.ok(phone.team.heldProjects.includes(settlement.project));
  assert.equal(world.seen.some(({ method }) => method !== 'GET'), false);
  await phone.restart();
  assert.deepEqual(phone.content?.projects.map(({ id }) => id), [checkout.project]);
  world.answer = null;
  await phone.sync.refresh();
  assert.equal(phone.content.projects.length, 2);
});

test('a damaged notice preserves the restore window across a restart', async () => {
  const { phone, world } = await approvedPhone();
  const [keys] = phone.files.find('/keys');
  const path = keys.replace(/keys$/, 'leave.json');
  const original = new TextEncoder().encode('{');
  phone.files.all.set(path, original);
  await phone.restart();
  forgetEverybody(world);
  pauseTeam(world);
  await phone.sync.refresh();
  await phone.restart();
  world.answer = null;
  phone.now += DAY;
  await phone.sync.refresh();
  assert.deepEqual([phone.content, phone.safe.keys.size, phone.files.all.get(path)], [null, 1, original]);
  rememberEverybody(world);
  await phone.sync.refresh();
  assert.equal(phone.team.approval, 'approved');
});

test('a damaged notice cannot send pending work while checking eligibility', async () => {
  const { phone, world } = await approvedPhone();
  const { marks } = await phone.saved();
  marks.alarms.push('chain_conflict');
  await phone.store.writeMarks(world.teamId, marks);
  const [keys] = phone.files.find('/keys');
  phone.files.all.set(keys.replace(/keys$/, 'farewell.json'), new TextEncoder().encode('{'));
  await phone.restart();
  world.seen.length = 0;
  world.answer = ({ path }) => path.endsWith('/devices') ? reply(200, { devices: [] }) : null;
  await phone.sync.refresh();
  assert.equal(phone.content, null);
  assert.deepEqual(world.seen.filter(({ method }) => method !== 'GET').map(({ path }) => path), []);
  world.answer = null;
  await phone.sync.refresh();
  assert.deepEqual((await phone.saved()).marks.alarms, ['chain_conflict']);
});

test('a confirmed removal stays hidden across a locked restart', async () => {
  const { phone, world, chen } = await approvedPhone();
  await world.remove(chen);
  phone.safe.isLocked = true;
  await assert.rejects(phone.sync.refresh(), /locked/);
  await phone.restart();
  assert.deepEqual([phone.content, phone.safe.keys.size], [null, 1]);
  phone.safe.isLocked = false;
  await phone.sync.refresh();
  assert.deepEqual([phone.team.farewell?.reason, phone.content, phone.safe.keys.size], ['removed', null, 0]);
});

test('a damaged departure cannot bring back a team after a verified removal', async () => {
  const { phone, world, chen } = await approvedPhone();
  const [keys] = phone.files.find('/keys');
  phone.files.all.set(keys.replace(/keys$/, 'leave.json'), new TextEncoder().encode('{'));
  await world.remove(chen);
  await phone.restart();
  await phone.sync.refresh();
  assert.deepEqual([phone.team.farewell?.reason, phone.content, phone.safe.keys.size], ['removed', null, 0]);
});

test('a confirmed removal hides the team even when key deletion must be retried', async () => {
  const { phone, world, chen } = await approvedPhone();
  await world.remove(chen);
  phone.safe.isLocked = true;
  await assert.rejects(phone.sync.refresh(), /locked/);
  assert.equal(phone.files.find('/farewell.json').length, 1);
  assert.equal(phone.content, null);
  assert.notEqual(phone.team.approval, 'approved');
  assert.equal(phone.safe.keys.size, 1);
  phone.safe.isLocked = false;
  await phone.sync.refresh();
  assert.deepEqual([phone.team.farewell?.reason, phone.content, phone.safe.keys.size], ['removed', null, 0]);
});

/** The server goes back to a time before anybody in the team was there, or to now. */
const forgetEverybody = (world) => { world.isMember = () => false; };
const rememberEverybody = (world) => { delete world.isMember; };

/** What is left of a team, and what is said of it. */
const stateOf = ({ team, pauses, safe }) =>
  [team.isRestoring, team.connection, team.farewell?.reason ?? '', pauses, safe.keys.size];

const waits = [true, 'online', '', {}, 1];

function pauseTeam(world) {
  world.answer = ({ path }) => (path.includes(`${world.teamId}/chain/`)
    ? reply(409, { error: 'restore_replay_mode' }) : null);
}

test('a first read can report a restore before the list does, without ever showing a removal', async () => {
  const { world, chen } = await paymentsTeam();
  const phone = new Phone(world, chen);
  const farewells = [];
  phone.sync.changed = () => {
    if (phone.team?.farewell) farewells.push(phone.team.farewell.reason);
  };
  pauseTeam(world);
  await phone.sync.refresh();
  assert.deepEqual([stateOf(phone), phone.content, farewells], [[true, 'online', '', {}, 0], null, []]);
  assert.equal(await obstacleOf(phone.ask('HUAWEI Mate 70')), 'restoring');
  forgetEverybody(world);
  await phone.sync.refresh();
  assert.equal(phone.team.isRestoring, true);
  await phone.restart();
  assert.equal(phone.team.isRestoring, true);
  world.answer = null;
  await phone.sync.refresh();
  assert.deepEqual([phone.team.isRestoring, phone.team.farewell], [true, null]);
  rememberEverybody(world);
  await phone.sync.refresh();
  assert.deepEqual([phone.team.isRestoring, phone.content.people.length], [false, 2]);
});

test('only the exact team restore response starts a wait', async () => {
  const { phone, world } = await approvedPhone();
  for (const response of [reply(409, { error: 'team_conflict' }),
    reply(503, { error: 'restore_replay_mode' }), reply(409, '<html>restore_replay_mode</html>')]) {
    world.answer = ({ path }) => path.includes(`${world.teamId}/chain/`) ? response : null;
    await phone.sync.refresh();
    assert.deepEqual([phone.team.isRestoring, phone.team.farewell, (await phone.saved()).rows.missedAt],
      [false, null, 0]);
  }
});

test('a restore reported by the team keeps its keys, receipts and offline content across restarts', async () => {
  const { phone, world } = await approvedPhone();
  const before = await phone.saved();
  const [keyFile] = phone.files.find('/keys');
  const sealedKeys = phone.files.all.get(keyFile);
  const content = structuredClone(phone.content);
  forgetEverybody(world);
  pauseTeam(world);
  world.seen.length = 0;
  await phone.sync.refresh();
  assert.deepEqual(stateOf(phone), waits);
  phone.now += 5 * DAY;
  await phone.sync.refresh();
  assert.equal(world.seen.some(({ method }) => method === 'POST'), false);
  const saved = await phone.saved();
  assert.equal(saved.rows.missedAt, phone.now);
  assert.deepEqual(saved.rows.scopes, before.rows.scopes);
  assert.ok(sealedKeys && phone.files.all.get(keyFile) === sealedKeys);
  assert.equal(saved.content, before.content);
  world.answer = null;
  phone.now += 7 * DAY - 10 * MINUTE;
  await phone.restart();
  assert.deepEqual([stateOf(phone), phone.content], [[true, 'waiting', '', {}, 1], content]);
  await phone.sync.refresh();
  assert.deepEqual([stateOf(phone), phone.content], [waits, content]);
  phone.now += 10 * MINUTE - 1;
  await phone.sync.refresh();
  assert.deepEqual([stateOf(phone), phone.content], [waits, content]);
  phone.now += 1;
  await phone.sync.refresh();
  assert.deepEqual(stateOf(phone), [false, 'online', 'removed', {}, 0]);
});

test('a signed removal ends the wait even within a week of the team reporting a restore', async () => {
  const { phone, world, chen, lin } = await approvedPhone();
  forgetEverybody(world);
  pauseTeam(world);
  await phone.sync.refresh();
  assert.deepEqual(stateOf(phone), waits);
  rememberEverybody(world);
  await world.remove(chen);
  world.answer = (request) => (request.path.includes('/chain/') ? world.route(request, lin) : null);
  phone.now += DAY;
  await phone.sync.refresh();
  assert.deepEqual(stateOf(phone), [false, 'online', 'removed', {}, 0]);
});

test('a list alone cannot end the restore window if the record is unreadable after restart', async () => {
  const { phone, world } = await approvedPhone();
  forgetEverybody(world);
  pauseTeam(world);
  await phone.sync.refresh();
  const missed = phone.now;
  phone.now += DAY;
  await phone.restart();
  rememberEverybody(world);
  world.answer = ({ path }) => path.includes(`${world.teamId}/chain/`)
    ? reply(503, { error: 'unavailable' }) : null;
  await phone.sync.refresh();
  assert.equal((await phone.saved()).rows.missedAt, missed);
  forgetEverybody(world);
  world.answer = null;
  await phone.sync.refresh();
  assert.deepEqual(stateOf(phone), waits);
});

test('a page polling during a restore keeps the request without bringing the next check forward', async () => {
  const { world, phone } = await newPhone();
  await phone.ask('HUAWEI Mate 70');
  const { requestId } = phone.asking;
  forgetEverybody(world);
  pauseTeam(world);
  await phone.sync.refresh();
  world.seen.length = 0;
  await phone.check();
  await phone.sync.checkWaiting(world.teamId);
  assert.equal(world.seen.length, 0);
  assert.equal(await obstacleOf(phone.sync.withdraw(world.teamId)), 'restoring');
  assert.equal(phone.asking.requestId, requestId);
});

test('a team that a restored server does not know yet stays, and for a week after that', async () => {
  const { phone, world } = await approvedPhone();
  const before = structuredClone(phone.content);
  forgetEverybody(world);
  world.isRestoring = true;
  world.seen.length = 0;
  await phone.sync.refresh();
  assert.deepEqual([stateOf(phone), phone.content], [waits, before]);
  // The server is asked for a team without a word about it, and makes none.
  assert.deepEqual(world.seen.filter(({ method }) => method === 'POST').map(({ path, body }) => [path, body]),
    [['/api/v1/teams', '{}']]);
  // It takes changes again before the last team is back.
  world.isRestoring = false;
  phone.now += 7 * DAY - 10 * MINUTE;
  await phone.restart();
  assert.deepEqual(stateOf(phone), [true, 'waiting', '', {}, 1]);
  await phone.sync.refresh();
  assert.deepEqual([stateOf(phone), phone.content, world.alarms], [waits, before, []]);
  phone.now += 10 * MINUTE - 1;
  await phone.sync.refresh();
  assert.deepEqual([stateOf(phone), phone.content, world.alarms], [waits, before, []]);
  phone.now += 1;
  await phone.sync.refresh();
  assert.deepEqual(stateOf(phone), [false, 'online', 'removed', {}, 0]);
});

test('the week begins when the server is seen to be restored for the last time', async () => {
  const { phone, world } = await approvedPhone();
  forgetEverybody(world);
  world.isRestoring = true;
  await phone.sync.refresh();
  phone.now += 5 * DAY;
  phone.files.log.length = 0;
  await phone.sync.refresh();
  phone.now += MINUTE;
  await phone.sync.refresh();
  // What changes by a minute is not worth writing all of the record again.
  assert.deepEqual(phone.files.log.map((line) => line.split('/').at(-1)), ['record.json']);
  world.isRestoring = false;
  phone.now += 6 * DAY;
  await phone.sync.refresh();
  assert.deepEqual(stateOf(phone), waits);
  phone.now += DAY;
  await phone.sync.refresh();
  assert.equal(phone.team.farewell.reason, 'removed');
});

test('once the team is back, all goes on, and whoever is taken out then is out', async () => {
  const { phone, world, chen } = await approvedPhone();
  forgetEverybody(world);
  world.isRestoring = true;
  await phone.sync.refresh();
  world.isRestoring = false;
  rememberEverybody(world);
  await world.join(person('何佳'));
  phone.now += DAY;
  await phone.sync.refresh();
  assert.deepEqual([stateOf(phone), phone.content.people.length, phone.content.savedAt],
    [[false, 'online', '', {}, 1], 3, phone.now]);
  await world.remove(chen);
  await phone.sync.refresh();
  assert.deepEqual(stateOf(phone), [false, 'online', 'removed', {}, 0]);
});

test('another team being restored does not prevent a removal after the fallback probe', async () => {
  const { phone, world } = await approvedPhone();
  const other = { id: '0b6f1c55-7d0e-4a51-9f0a-52a1c6a1d701', name: '会员组', role: 'member', restoreReplayMode: true };
  forgetEverybody(world);
  world.answer = ({ method, path }) =>
    (method === 'GET' && path === '/api/v1/teams' ? reply(200, { teams: [other] }) : null);
  world.seen.length = 0;
  await phone.sync.refresh();
  assert.deepEqual(stateOf(phone), [false, 'online', 'removed', {}, 0]);
  assert.equal(world.seen.some(({ method, path }) => method === 'POST' && path === '/api/v1/teams'), true);
});

test('without a clear answer about a restore nobody is taken for removed', async () => {
  const { phone, world } = await approvedPhone();
  const before = structuredClone(phone.content);
  forgetEverybody(world);
  const answers = [
    () => { throw new AccountError('network'); },
    () => reply(400, '<html>Bad request</html>'), () => reply(409, '<html>restore_replay_mode</html>'),
    () => reply(200, { teams: [] }), () => reply(201, { id: world.teamId }), () => reply(200, '<html>Sign in</html>'),
    () => reply(403, { error: 'forbidden' }), () => reply(404, { error: 'not_found' }),
    () => reply(409, { error: 'team_conflict' }), () => reply(429, { error: 'rate_limited' }),
    () => reply(503, { error: 'restore_replay_mode' }), () => reply(500, { error: 'server_error' }),
  ];
  for (const answer of answers) {
    // Each case needs a real probe, including those after the default one-minute rate limit.
    phone.now += MINUTE;
    world.seen.length = 0;
    world.answer = ({ method }) => (method === 'POST' ? answer() : null);
    await phone.sync.refresh();
    assert.ok(world.seen.some(({ method, path }) => method === 'POST' && path === '/api/v1/teams'));
    assert.deepEqual([stateOf(phone), phone.content], [[false, 'offline', '', {}, 1], before], String(answer));
  }
  world.answer = ({ method }) => (method === 'POST' ? reply(401, { error: 'invalid_token' }) : null);
  await phone.sync.refresh();
  assert.deepEqual(stateOf(phone), [false, 'signed-out', '', {}, 1]);
  world.answer = null;
  await phone.sync.refresh();
  assert.deepEqual(stateOf(phone), [false, 'online', 'removed', {}, 0]);
});

test('a record that says that this phone is out counts at once, also during a restore', async () => {
  const { phone, world, lin, chen } = await approvedPhone();
  await world.remove(chen);
  world.isRestoring = true;
  world.answer = (request) => (request.path.includes('/chain/') ? world.route(request, lin) : null);
  await phone.sync.refresh();
  assert.deepEqual(stateOf(phone), [false, 'online', 'removed', {}, 0]);
});

test('an owner waits as well, and hears that the team is gone as soon as the restore is over', async () => {
  const { phone, world } = await approvedPhone('lin');
  forgetEverybody(world);
  world.isRestoring = true;
  await phone.sync.refresh();
  assert.deepEqual(stateOf(phone), waits);
  world.isRestoring = false;
  await phone.sync.refresh();
  assert.deepEqual([stateOf(phone), world.alarms], [[false, 'online', '', { team: 'team_missing' }, 1], []]);
  // Nothing was given up, so it goes on once the team is there.
  rememberEverybody(world);
  await phone.sync.refresh();
  assert.deepEqual(stateOf(phone), [false, 'online', '', {}, 1]);
});

test('a team is not taken off while its server may get it back, nor once it is there again', async () => {
  const { phone, world } = await approvedPhone('lin');
  forgetEverybody(world);
  await phone.sync.refresh();
  assert.deepEqual(stateOf(phone), [false, 'online', '', { team: 'team_missing' }, 1]);
  // The phone has heard of neither yet. The keys may be the last ones, so it asks before they go.
  world.isRestoring = true;
  await phone.sync.remove(world.teamId);
  assert.deepEqual(stateOf(phone), [true, 'online', '', { team: 'team_missing' }, 1]);
  world.isRestoring = false;
  rememberEverybody(world);
  await phone.sync.remove(world.teamId);
  assert.deepEqual([stateOf(phone), phone.team.isChecking], [[false, 'online', '', {}, 1], false]);
  // A server that cannot be reached holds nobody up.
  forgetEverybody(world);
  await phone.sync.refresh();
  world.answer = () => { throw new AccountError('network'); };
  await phone.sync.remove(world.teamId);
  assert.deepEqual([phone.team, phone.files.all.size, phone.safe.keys.size], [undefined, 0, 0]);
});

test('a phone without an approval waits in the same way, and tells an owner what it tells there', async () => {
  for (const [name, end] of [['chen', ['removed', {}]], ['lin', ['', { team: 'team_missing' }]]]) {
    const { world, [name]: who } = await paymentsTeam();
    const phone = new Phone(world, who);
    await phone.sync.refresh();
    const before = structuredClone(phone.content);
    forgetEverybody(world);
    world.isRestoring = true;
    await phone.sync.refresh();
    assert.deepEqual([stateOf(phone).slice(0, 4), phone.content, phone.team.approval],
      [[true, 'online', '', {}], before, 'none']);
    world.isRestoring = false;
    phone.now += DAY;
    // Whoever asks to be let in meanwhile hears why that has to wait.
    assert.equal(await obstacleOf(phone.ask('HUAWEI Mate 70')), 'restoring');
    phone.now += 6 * DAY;
    await phone.sync.refresh();
    assert.deepEqual([phone.team.isRestoring, phone.team.farewell?.reason ?? '', phone.pauses], [false, ...end]);
  }
});

test('a record that only ends earlier than the one here is waited for', async () => {
  const { phone, world } = await approvedPhone();
  await world.join(person('何佳'));
  await phone.sync.refresh();
  const before = structuredClone(phone.content);
  const isAsBefore = async (isRestoring) => {
    phone.now += MINUTE;
    await phone.sync.refresh();
    assert.deepEqual([stateOf(phone), phone.content, world.alarms], [[isRestoring, 'online', '', {}, 1], before, []]);
  };
  const bringBack = world.goBack(world.team, 1);
  world.isRestoring = true;
  await isAsBefore(true);
  world.isRestoring = false;
  await isAsBefore(false);
  await phone.restart();
  await isAsBefore(false);
  // Nor is it anything else when the server has no record at all, or the phone has lost its own.
  const hasNone = ({ path }) => (path.includes(`${world.teamId}/chain/`)
    ? reply(409, { error: 'not_initialized' }) : null);
  world.answer = hasNone;
  await isAsBefore(false);
  await phone.sync.resync(world.teamId);
  await isAsBefore(false);
  phone.files.all.delete(phone.files.find('/record.json')[0]);
  await phone.restart();
  await isAsBefore(false);
  world.answer = null;
  await isAsBefore(false);
  bringBack();
  await world.join(person('王敏'));
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.content.people.length, phone.content.savedAt], [{}, 4, phone.now]);
  // The commits alone, without the keys beside them, are a record as well.
  world.answer = hasNone;
  phone.files.all.delete(phone.files.find('/keys')[0]);
  await phone.restart();
  await phone.sync.refresh();
  assert.equal(phone.content, null);
});

test('a project whose record ends earlier waits, and the rest of the team goes on', async () => {
  const { phone, world, settlement, checkout } = await approvedPhone();
  await world.publish(settlement, 1, settlement.project, fields('结算服务', '每周的结算。'));
  await phone.sync.refresh();
  const { savedAt } = phone.content;
  world.goBack(settlement, 1);
  await world.publish(checkout, 1, checkout.project, fields('收银台', '收款和退款。'));
  phone.now += MINUTE;
  await phone.sync.refresh();
  const about = () => phone.content.projects.map((project) => project.about);
  assert.deepEqual([phone.pauses, about(), phone.team.connection, phone.content.savedAt, world.alarms],
    [{}, ['每周的结算。', '收款和退款。'], 'online', savedAt, []]);
  // Another commit in the place of the last one is something else.
  await world.publish(settlement, 1, settlement.project, fields('结算服务', '每月的结算。'));
  await phone.sync.refresh();
  const { seq } = settlement.state.head;
  assert.deepEqual([phone.pauses, about(), world.alarms],
    [{ 'P-1': 'chain_conflict' }, ['每周的结算。', '收款和退款。'], [['chain_conflict', settlement.project, seq]]]);
});

test('a check from the start tells a record that ends earlier from another one, and passes neither', async () => {
  const { phone, world, settlement } = await approvedPhone();
  const publish = (name) => world.publish(settlement, 1, settlement.project, fields(name));
  for (const name of ['结算 2', '结算 3', '结算 4']) await publish(name);
  world.answer = ({ path }) => (path.endsWith(`${settlement.project}/versions/4`)
    ? reply(404, { error: 'not_found' }) : null);
  await phone.sync.refresh();
  world.answer = null;
  const paused = { 'P-1': 'invalid_object' };
  assert.deepEqual([phone.pauses, world.alarms.length], [paused, 1]);
  const bringBack = world.goBack(settlement, 2);
  await phone.sync.resync(world.teamId);
  assert.deepEqual([phone.pauses, world.alarms.length], [paused, 1]);
  world.goBack(settlement, 1);
  await publish('别的');
  await phone.sync.resync(world.teamId);
  assert.deepEqual([phone.pauses, world.alarms.length], [{ 'P-1': 'chain_conflict' }, 2]);
  bringBack();
  await phone.sync.resync(world.teamId);
  assert.deepEqual([phone.pauses, phone.content.projects[0].name], [{}, '结算 4']);
});

// From here on: phones that are still on their way into the team, and those that let them in.

/**
 * What the server has now is its last backup. The result takes it back to that, and returns what brings the record up
 * to date again. Nothing brings back requests and invitations.
 */
function backUp(world) {
  const { length } = world.team.rows;
  const [requests, invites] = [world.requests, world.invites].map((rows) => rows.map((row) => ({ ...row })));
  return () => {
    const bringBack = world.goBack(world.team, world.team.rows.length - length);
    world.requests.splice(0, Infinity, ...requests);
    world.invites.splice(0, Infinity, ...invites);
    world.isRestoring = true;
    return bringBack;
  };
}

/** The user of a phone has said that the digits are the same as on `computer`, which has let the phone in since. */
async function letInUnseen(world, phone, computer, method) {
  const { requestId } = phone.asking;
  await world.check(requestId, computer);
  await phone.check();
  await phone.sync.pick(world.teamId, computer.id);
  await phone.sync.answer(world.teamId, requestId, true);
  await world.approve(requestId, computer, method);
}

/** What a phone asks for when its page looks how its request stands. */
async function askedByLooking(world, phone) {
  world.seen.length = 0;
  await phone.check();
  return world.seen.map(({ method, path }) => `${method} ${path.split('/').at(-1)}`);
}

/** Everything that finds out how a request stands, one after the other. */
const looksOf = (phone) => [
  () => phone.sync.refresh(), () => phone.check(), () => phone.restart(), () => phone.sync.refresh(),
];

/** Without the digits themselves, which each start puts into something new. */
const shownOf = ({ asking }) => JSON.parse(JSON.stringify(asking));
const endOf = ({ asking, team }) => [team.approval, asking?.step ?? '', asking?.end?.reason ?? '', team.isRestoring];

for (const isBack of [true, false]) {
  const end = isBack ? 'comes back' : 'is lost';

  test(`a request waits for a restore to be over, and the approval ${end}`, async () => {
    const { world, phone, computer } = await newPhone();
    const restore = backUp(world);
    await phone.ask('HUAWEI Mate 70');
    await letInUnseen(world, phone, computer, 2);
    const asking = shownOf(phone);
    const bringBack = restore();
    for (const look of looksOf(phone)) {
      await look();
      assert.deepEqual([shownOf(phone), world.alarms], [asking, []]);
    }
    assert.deepEqual([phone.team.isRestoring, phone.team.connection], [true, 'online']);
    // The list of teams tells of the restore, so there is nothing to write down about it.
    phone.files.log.length = 0;
    await phone.sync.refresh();
    assert.deepEqual(phone.files.log, []);
    // A page looks every few seconds, so that stays little to ask for.
    assert.deepEqual(await askedByLooking(world, phone), [`GET ${asking.requestId}`, 'POST teams']);
    if (isBack) bringBack();
    world.isRestoring = false;
    await phone.check();
    if (isBack) assert.deepEqual(endOf(phone), ['approved', '', '', false]);
    else assert.deepEqual([shownOf(phone), phone.team.isRestoring], [asking, false]);
  });

  test(`a request whose time is up in a backup waits as well, and the approval ${end}`, async () => {
    const { world, phone, computer } = await newPhone();
    await phone.ask('HUAWEI Mate 70');
    const restore = backUp(world);
    await letInUnseen(world, phone, computer, 2);
    const { requestId } = phone.asking;
    const bringBack = restore();
    world.time += 49 * HOUR;
    await phone.sync.refresh();
    assert.deepEqual([endOf(phone), phone.asking.requestId], [['none', 'comparing', '', true], requestId]);
    assert.deepEqual(await askedByLooking(world, phone), [`GET ${requestId}`, 'POST teams']);
    if (isBack) bringBack();
    world.isRestoring = false;
    await phone.check();
    assert.deepEqual(endOf(phone), isBack ? ['approved', '', '', false] : ['none', 'over', 'expired', false]);
  });
}

test('an approval by code waits as well until it is known who read the code', async () => {
  const { world, phone, computer } = await newPhone();
  const restore = backUp(world);
  await phone.ask('HUAWEI Mate 70');
  const { asking, code } = phone;
  await world.readCode(code, computer);
  await world.approve(asking.requestId, computer, 1);
  const bringBack = restore();
  await phone.sync.refresh();
  bringBack();
  await phone.sync.refresh();
  assert.deepEqual([phone.asking, phone.code, world.alarms], [asking, code, []]);
  world.isRestoring = false;
  await phone.sync.refresh();
  assert.deepEqual([phone.asking, phone.code, phone.team.approval, world.alarms], [asking, code, 'none', []]);
});

test('without a clear answer about a restore no request ends', async () => {
  const { world, phone } = await newPhone();
  await phone.ask('HUAWEI Mate 70');
  const { asking } = phone;
  world.requests.length = 0;
  for (const answer of [
    () => { throw new AccountError('network'); }, () => reply(400, '<html>Bad request</html>'),
    () => reply(404, { error: 'not_found' }), () => reply(503, { error: 'server_error' }),
  ]) {
    world.answer = ({ method, path }) => (method === 'POST' && path === '/api/v1/teams' ? answer() : null);
    for (const look of [() => phone.check(), () => phone.sync.refresh()]) {
      await look();
      assert.deepEqual([phone.asking, phone.team.connection], [asking, 'offline'], String(answer));
    }
    assert.equal(await obstacleOf(phone.sync.withdraw(world.teamId)), 'unreached');
    assert.deepEqual(phone.asking, asking);
  }
  world.answer = null;
  await phone.check();
  assert.deepEqual(phone.asking, asking);
});

test('what the user says while the server is asked about a restore counts', async () => {
  const { world, phone, computer } = await newPhone();
  await phone.ask('HUAWEI Mate 70');
  const { requestId } = phone.asking;
  await world.check(requestId, computer);
  await phone.check();
  await phone.sync.pick(world.teamId, computer.id);
  world.requests.length = 0;
  let said;
  world.answer = ({ method, path }) => {
    if (method === 'POST' && path === '/api/v1/teams') said ??= phone.sync.answer(world.teamId, requestId, false);
    return null;
  };
  await phone.sync.refresh();
  await said;
  assert.equal(phone.asking.end.reason, 'mismatch');
});

test('a request that did not get there goes out when the restore is over', async () => {
  const { world, phone } = await newPhone();
  const isAsking = ({ method, path }) => method === 'POST' && path.endsWith('/devices/requests');
  world.answer = (request) => { if (isAsking(request)) throw new AccountError('network'); return null; };
  assert.equal(await obstacleOf(phone.ask('HUAWEI Mate 70')), 'unreached');
  const { requestId } = phone.asking;
  world.answer = null;
  world.isRestoring = true;
  await phone.sync.refresh();
  assert.deepEqual([phone.asking.requestId, phone.asking.expiresAt, world.requests], [requestId, 0, []]);
  world.isRestoring = false;
  await phone.sync.refresh();
  assert.deepEqual([phone.asking.expiresAt > 0, world.requests.map((row) => row.requestId)], [true, [requestId]]);
});

test('nobody asks to be let in or takes that back during a restore', async () => {
  const { world, phone } = await newPhone();
  world.isRestoring = true;
  assert.equal(await obstacleOf(phone.ask('HUAWEI Mate 70')), 'restoring');
  assert.deepEqual([phone.asking, phone.files.find('/marks.json')], [null, []]);
  world.isRestoring = false;
  const restore = backUp(world);
  await phone.ask('HUAWEI Mate 70');
  const { asking } = phone;
  // The server knows the account in the team, and then not even that.
  restore();
  for (const forgets of [() => {}, () => forgetEverybody(world)]) {
    forgets();
    assert.equal(await obstacleOf(phone.sync.withdraw(world.teamId)), 'restoring');
    assert.equal(await obstacleOf(phone.ask('HUAWEI Mate 70')), 'restoring');
    assert.deepEqual(phone.asking, asking);
  }
  world.answer = ({ method, path }) =>
    (method === 'POST' && path === '/api/v1/teams' ? reply(503, { error: 'server_error' }) : null);
  assert.equal(await obstacleOf(phone.ask('HUAWEI Mate 70')), 'unreached');
  world.answer = null;
  // Somebody who came by an invitation that the server has forgotten hears the same.
  rememberEverybody(world);
  const guest = new Phone(world, person('何佳'));
  world.isRestoring = false;
  const again = backUp(world);
  await guest.take(world.invitations.make().web);
  await guest.sync.withdraw(world.teamId);
  again();
  assert.equal(await obstacleOf(guest.ask('HUAWEI Mate 70')), 'restoring');
  assert.deepEqual([guest.team.isGuest, guest.team.isRestoring, guest.asking], [true, true, null]);
});

test('what was given up during a restore is taken back after it', async () => {
  const { world, phone, computer } = await newPhone();
  await phone.ask('HUAWEI Mate 70');
  const { requestId } = phone.asking;
  await world.check(requestId, computer);
  await phone.check();
  await phone.sync.pick(world.teamId, computer.id);
  world.isRestoring = true;
  await phone.sync.answer(world.teamId, requestId, false);
  await phone.sync.refresh();
  // A note about it is taken at any time.
  assert.deepEqual([phone.asking.end.reason, world.request(requestId).status, world.alarms.length],
    ['mismatch', undefined, 1]);
  world.isRestoring = false;
  await phone.sync.refresh();
  assert.equal(world.request(requestId).status, 'withdrawn');
});

test('an open invitation that a restored server does not know counts until the restore is over', async () => {
  for (const isKnownAgain of [true, false]) {
    const { world, tang } = await paymentsTeam();
    const phone = new Phone(world, tang);
    const restore = backUp(world);
    await phone.take(world.invitations.make().web);
    const { asking } = phone;
    const used = world.invites.at(-1);
    restore();
    for (const look of looksOf(phone)) {
      await look();
      assert.deepEqual([phone.asking, phone.team.isGuest, phone.team.isRestoring], [asking, true, true]);
    }
    assert.deepEqual(await askedByLooking(world, phone), [`GET ${asking.requestId}`, 'POST teams']);
    if (isKnownAgain) {
      // Another backup has it, and still not the request.
      world.invites.push(used);
      await phone.sync.refresh();
      assert.deepEqual([phone.asking, phone.team.isRestoring], [asking, true]);
      world.isRestoring = false;
      await phone.sync.refresh();
      assert.deepEqual([phone.asking, phone.team.isRestoring], [asking, false]);
      continue;
    }
    world.isRestoring = false;
    await phone.sync.refresh();
    // Nothing brings it back, so there is no week to wait for that, and another one is as good.
    assert.deepEqual(endOf(phone), ['none', 'over', 'invite-gone', false]);
    await phone.take(world.invitations.make().web);
    assert.deepEqual([phone.asking.step, phone.team.isRestoring], ['waiting', false]);
  }
});

test('a server that shows the record again to somebody with an open invitation is not waited for', async () => {
  const { world, tang } = await paymentsTeam();
  const phone = new Phone(world, tang);
  await phone.take(world.invitations.make().web);
  const used = world.invites.splice(0, Infinity);
  world.isRestoring = true;
  await phone.sync.refresh();
  assert.equal(phone.team.isRestoring, true);
  world.isRestoring = false;
  world.invites.push(...used);
  await phone.sync.refresh();
  assert.deepEqual([phone.team.isGuest, phone.team.isRestoring, phone.asking.step], [true, false, 'waiting']);
});

test('an account that the record does not have yet is out as soon as the restore is over', async () => {
  const { world, tang } = await paymentsTeam();
  const phone = new Phone(world, tang);
  await phone.take(world.invitations.make({ who: tang }).app);
  world.invited.clear();
  world.isRestoring = true;
  await phone.sync.refresh();
  assert.deepEqual([phone.asking.step, phone.team.isRestoring], ['waiting', true]);
  world.isRestoring = false;
  await phone.sync.refresh();
  assert.deepEqual([phone.team.farewell.reason, phone.team.isRestoring], ['removed', false]);
});

test('nobody is let into a team that is being restored, or that the server does not know again yet', async () => {
  const { phone, world, chen } = await approvedPhone();
  const second = await newcomer(world, chen, 'HUAWEI Mate 70');
  const { requestId } = second.asking;
  await phone.sync.refresh();
  const device = phone.waits(requestId);
  const { code } = (await phone.readCode(second.code));
  const isRefused = async () => {
    world.seen.length = 0;
    for (const run of [
      () => phone.approve(device, code), () => phone.startCheck(device), () => phone.readCode(second.code),
      () => phone.decline(device),
    ]) {
      assert.equal(await obstacleOf(run()), 'restoring');
    }
    // Nothing that this phone signed or made up has left it.
    assert.deepEqual(world.seen.filter(({ method, path }) => method === 'POST' && !path.endsWith('/decline') &&
      path !== '/api/v1/teams'), []);
    assert.deepEqual([phone.waits(requestId), phone.step(requestId)], [device, '']);
  };
  world.isRestoring = true;
  await isRefused();
  forgetEverybody(world);
  await isRefused();
  world.isRestoring = false;
  await isRefused();
  rememberEverybody(world);
  await phone.approve(device, code);
  await second.sync.refresh();
  assert.equal(second.team.approval, 'approved');
});

test('a failed first removal notice isolates only that directory through an offline restart', async () => {
  const { phone, world, chen } = await approvedPhone();
  const second = await TeamWorld.start(chen);
  const other = Object.assign(new Phone(second, chen), { files: phone.files, safe: phone.safe });
  other.start();
  await other.holds(second.computer);
  await other.sync.refresh();
  assert.ok(other.content);
  assert.equal(phone.content.projects.length, 2);
  await world.remove(chen);
  let failed = false;
  phone.files.fails = step => {
    if (failed || !step.startsWith('write ') || !step.endsWith('/' + world.teamId + '/farewell.json')) return false;
    failed = true;
    return true;
  };
  await assert.rejects(phone.sync.refresh(), /no storage/);
  assert.ok(failed);
  assert.equal(phone.content, null);
  assert.ok(phone.files.log.some(step => step.startsWith('move ') && step.endsWith('/' + world.teamId)));
  world.answer = () => { throw new AccountError('network'); };
  await phone.restart();
  const visible = () => phone.sync.teams().filter(row => row.content).map(row => row.teamId);
  assert.deepEqual(visible(), [second.teamId]);
  await phone.sync.refresh();
  assert.deepEqual(visible(), [second.teamId]);
  assert.equal(phone.safe.keys.size, 1);
  assert.deepEqual(phone.files.find('/keys').map(path => path.split('/').at(-2)), [second.teamId]);
});
