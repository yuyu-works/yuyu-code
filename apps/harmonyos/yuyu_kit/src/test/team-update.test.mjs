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

test('a write that requires an update is not repeated by the next read', async () => {
  const { world, phone } = await newPhone();
  world.answer = async ({ method, path }) =>
    method === 'POST' && path.endsWith('/devices/requests') ? update() : null;
  assert.equal(await obstacleOf(phone.ask()), 'update-required');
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
