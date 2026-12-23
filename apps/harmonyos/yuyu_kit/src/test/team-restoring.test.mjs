// What a phone keeps while its server is brought back from a backup. Such a server may lack the newest commits, and
// know nobody who came after the backup, until somebody's computer brings all of that again.

import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountError } from '../main/ets/index.ts';
import { reply } from './company-server.mjs';
import { Phone } from './team-phone.mjs';
import { fields, paymentsTeam, person, PHONE } from './team-world.mjs';

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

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

/** The server goes back to a time before anybody in the team was there, or to now. */
const forgetEverybody = (world) => { world.isMember = () => false; };
const rememberEverybody = (world) => { delete world.isMember; };

/** What is left of a team, and what is said of it. */
const stateOf = ({ team, pauses, safe }) =>
  [team.isRestoring, team.connection, team.farewell?.reason ?? '', pauses, safe.keys.size];

const waits = [true, 'online', '', {}, 1];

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
  phone.now += 7 * DAY - 1;
  await phone.restart();
  assert.deepEqual(stateOf(phone), [true, 'waiting', '', {}, 1]);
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

test('another team of the account tells as well that the server is being restored', async () => {
  const { phone, world } = await approvedPhone();
  const other = { id: '0b6f1c55-7d0e-4a51-9f0a-52a1c6a1d701', name: '会员组', role: 'member', restoreReplayMode: true };
  forgetEverybody(world);
  world.answer = ({ method, path }) =>
    (method === 'GET' && path === '/api/v1/teams' ? reply(200, { teams: [other] }) : null);
  world.seen.length = 0;
  await phone.sync.refresh();
  assert.deepEqual([stateOf(phone), world.seen.some(({ method }) => method === 'POST')], [waits, false]);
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
    world.answer = ({ method }) => (method === 'POST' ? answer() : null);
    await phone.sync.refresh();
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
    phone.now += 7 * DAY;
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
