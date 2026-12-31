import test from 'node:test';
import assert from 'node:assert/strict';
import { readTeamInvitation } from '../main/ets/index.ts';
import { reply } from './company-server.mjs';
import { chensApp, SHANQUE } from './team-app.mjs';
import { newPhone, obstacleOf, Phone } from './team-phone.mjs';
import { paymentsTeam } from './team-world.mjs';

const update = () => reply(426, { error: 'client_upgrade_required' });

test('only a coded 426 asks for an update and keeps the last verified team readable', async () => {
  const { app, world, chen } = await chensApp();
  for (const answer of [
    reply(426, { error: 'unavailable' }), reply(503, { error: 'client_upgrade_required' }),
    { status: 426, body: '<html>upgrade</html>' },
  ]) {
    app.broken = () => answer;
    await app.desk.refresh();
    assert.ok(!app.desk.state().updateRequired && !app.team().updateRequired);
  }
  const before = structuredClone(app.team().content);
  app.broken = update;
  await app.desk.refresh();
  assert.equal(app.desk.state().updateRequired, true);
  assert.equal(app.team().updateRequired, true);
  assert.deepEqual([app.team().content, app.team().approval, app.team().pauses.size, world.alarms],
    [before, 'approved', 0, []]);
  app.asked = [];
  await app.pass(120_000);
  await app.desk.networkIsBack();
  await app.desk.refresh();
  assert.deepEqual(app.asked, []);
  app.start();
  app.broken = null;
  await app.desk.setInFront(true);
  await app.use(SHANQUE, chen);
  assert.ok(!app.team().updateRequired);
  assert.deepEqual([app.team().connection, app.team().approval], ['online', 'approved']);
});

test('a project update requirement stops that team without changing its saved content', async () => {
  const { app, world, settlement } = await chensApp();
  const before = structuredClone(app.team().content);
  world.answer = async ({ path }) => path.includes(settlement.project) ? update() : null;
  await app.desk.refresh();
  assert.equal(app.team().updateRequired, true);
  assert.ok(!app.desk.state().updateRequired);
  assert.deepEqual([app.team().content, app.team().pauses.size, world.alarms], [before, 0, []]);
  app.asked = [];
  await app.pass(120_000);
  assert.deepEqual(app.asked, []);
  await app.desk.refresh();
  await app.desk.resync(world.teamId);
  await app.desk.checkWaiting(world.teamId);
  assert.ok(app.asked.every(path => !path.includes(world.teamId)));
});

test('a waiting-device poll that requires an update stops without reporting the team offline', async () => {
  const { app, world } = await chensApp();
  const before = structuredClone(app.team().content);
  world.answer = async ({ path }) => path.endsWith('/devices/requests') ? update() : null;
  await app.desk.checkWaiting(world.teamId);
  assert.equal(app.team().updateRequired, true);
  assert.deepEqual([app.team().connection, app.team().content, world.alarms], ['online', before, []]);
  app.asked = [];
  await app.desk.checkWaiting(world.teamId);
  await app.pass(120_000);
  assert.deepEqual(app.asked, []);
});

test('a write that requires an update is not repeated by a second tap or the next read', async () => {
  const { world, phone } = await newPhone();
  world.answer = async ({ method, path }) =>
    method === 'POST' && path.endsWith('/devices/requests') ? update() : null;
  assert.deepEqual(await Promise.all([obstacleOf(phone.ask()), obstacleOf(phone.ask())]),
    ['update-required', 'update-required']);
  assert.equal(phone.team.updateRequired, true);
  await phone.check();
  await phone.sync.refresh();
  assert.equal(world.seen.filter(r => r.method === 'POST' && r.path.endsWith('/devices/requests')).length, 1);
  assert.deepEqual(world.alarms, []);
});

test('an invitation can require an update before the phone knows the team', async () => {
  const { world, tang } = await paymentsTeam();
  const phone = new Phone(world, tang);
  const invitation = readTeamInvitation(world.invitations.make({ who: tang }).app);
  world.answer = async () => update();
  assert.equal(await obstacleOf(phone.sync.preview(invitation)), 'update-required');
  assert.equal(await obstacleOf(phone.sync.preview(invitation)), 'update-required');
  assert.equal(world.count('/preview'), 1);
  assert.deepEqual([phone.sync.teams(), world.alarms], [[], []]);
});

test('a new sign-in retries the team without resetting the request limits', async () => {
  const { app, world, chen, tang } = await chensApp();
  world.answer = async ({ path }) => path.endsWith('/members') ?
    reply(429, { error: 'rate_limited', retryAfter: 120 }) : null;
  await app.desk.refresh();
  world.answer = async ({ path }) => path.endsWith('/devices/requests') ? update() : null;
  await app.desk.checkWaiting(world.teamId);
  assert.equal(app.team().updateRequired, true);
  world.answer = null;
  await app.use(SHANQUE, tang);
  assert.ok(!app.desk.needsUpdate(world.teamId));
  app.asked = [];
  await app.use(SHANQUE, chen);
  assert.ok(!app.team().updateRequired);
  assert.ok(app.asked.some(path => path.endsWith('/devices/requests')));
  assert.ok(!app.asked.some(path => path.endsWith('/members')));
});

test('completed project checks survive a refresh interrupted by an update', async () => {
  const { app, world, chen, settlement, checkout } = await chensApp();
  await world.refresh(settlement);
  await app.desk.refresh();
  await world.replaceLast(settlement);
  world.answer = async ({ path }) => path.includes(checkout.project) ? update() : null;
  await app.desk.refresh();
  assert.equal(app.team().updateRequired, true);
  const pause = app.team().pauses.get(settlement.project);
  assert.equal(pause?.reason, 'chain_conflict');
  await app.desk.close();
  app.start();
  await app.use(SHANQUE, chen);
  assert.deepEqual(app.team().pauses.get(settlement.project), pause);
});

test('a late list from an earlier sign-in does not stop the new one', async () => {
  const { app, world } = await chensApp();
  const pending = Promise.withResolvers();
  const sent = Promise.withResolvers();
  world.answer = async () => {
    sent.resolve();
    return pending.promise;
  };
  const old = app.desk.refresh();
  await sent.promise;
  world.answer = null;
  app.seat = { ...app.seat, sessionGeneration: 2 };
  const current = app.desk.follow(false);
  pending.resolve(update());
  await Promise.all([old, current]);
  assert.ok(!app.desk.state().updateRequired && !app.team().updateRequired);
  assert.equal(app.team().connection, 'online');
});

test('a team update on one phone leaves other teams and devices free to refresh', async () => {
  const { app, world, chen } = await chensApp();
  const other = '0b6f1c55-7d0e-4a51-9f0a-52a1c6a1d701';
  app.others = [{ id: other, name: '会员组', role: 'member' }];
  world.answer = async ({ path }) => path.includes(world.teamId) ? update() : null;
  await app.desk.refresh();
  assert.ok(app.desk.needsUpdate(world.teamId) && !app.desk.needsUpdate(other));
  world.answer = null;
  app.asked = [];
  app.desk.networkIsDown();
  await app.desk.networkIsBack();
  assert.ok(app.asked.some(path => path.includes(other)));
  assert.ok(!app.asked.some(path => path.includes(world.teamId)));
  const second = new Phone(world, chen);
  await second.sync.refresh();
  assert.equal(second.team.connection, 'online');
  assert.ok(!second.team.updateRequired && app.desk.needsUpdate(world.teamId));
});
