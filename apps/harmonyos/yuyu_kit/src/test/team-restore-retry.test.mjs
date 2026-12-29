import test from 'node:test';
import assert from 'node:assert/strict';
import { DAY, MINUTE, reply } from './company-server.mjs';
import { chensApp, SHANQUE, until } from './team-app.mjs';
import { askToJoin } from './team-world.mjs';

const restoring = () => reply(409, { error: 'restore_replay_mode' });
const chain = (id) => `/teams/${id}/chain/from/`;

async function minute(app) {
  await app.pass(MINUTE);
  await until(() => [...app.timers].some(({ at }) => at === app.now + MINUTE));
}

test('only the restoring team waits ten minutes while another keeps reading and writing', async () => {
  const { app, world, chen } = await chensApp();
  const other = { id: '0b6f1c55-7d0e-4a51-9f0a-52a1c6a1d701', name: '会员组', role: 'member', restoreReplayMode: true };
  world.answer = (request, who) => {
    if (request.path.includes(chain(other.id))) return restoring();
    if (request.method !== 'GET' || request.path !== '/api/v1/teams') return null;
    const { teams } = JSON.parse(world.route(request, who).body);
    return reply(200, { teams: [...teams, other] });
  };
  const team = (id) => app.desk.state().servers[0].teams.find(({ teamId }) => teamId === id);
  await app.desk.refresh();
  assert.equal(world.count(chain(other.id)), 1);
  await app.desk.choose(SHANQUE.id, other.id);
  const request = await askToJoin(world, chen);
  for (let i = 1; i <= 11; i++) {
    world.seen.length = 0;
    await minute(app);
    assert.equal(world.count(chain(other.id)), i === 10 ? 1 : 0, `minute ${i}`);
    assert.equal(world.count(chain(world.teamId)), 1);
    assert.equal(team(other.id).isRestoring, true);
    assert.equal(team(world.teamId).isRestoring, false);
    if (i === 1) {
      const [device] = team(world.teamId).content.waiting;
      assert.equal(device.requestId, request.requestId);
      assert.equal(await app.desk.decline(world.teamId, device), null);
      assert.equal(request.status, 'declined');
    }
  }
  await world.remove(chen);
  await minute(app);
  assert.equal(team(world.teamId).farewell?.reason, 'removed');
  assert.equal(team(other.id).isRestoring, true);
});

test('refresh, recheck, network return and reopening check a restoring team immediately', async () => {
  const { app, world } = await chensApp();
  const pathToChain = chain(world.teamId);
  world.answer = ({ path }) => path.includes(pathToChain) ? restoring() : null;
  await app.desk.refresh();
  await minute(app);
  for (const look of [
    () => app.desk.refresh(), () => app.desk.resync(world.teamId), () => app.desk.networkIsBack(),
    () => app.desk.follow(),
    async () => { await app.desk.setInFront(false); await app.desk.setInFront(true); },
  ]) {
    world.seen.length = 0;
    await look();
    assert.equal(world.count(pathToChain), 1, String(look));
    assert.equal(app.team().isRestoring, true);
  }
  world.answer = null;
  world.seen.length = 0;
  await app.desk.refresh();
  assert.equal(app.team().isRestoring, false);
  await minute(app);
  assert.equal(world.count(pathToChain), 2);
});

const listPath = '/api/v1/teams';
const lists = (world) => world.seen.filter(({ path }) => path === listPath).length;
const timers = (app) => [...app.timers].filter(({ at }) => at > app.now).length;

async function restoringApp() {
  const { app, world } = await chensApp();
  world.answer = ({ path }) => path.includes(chain(world.teamId)) ? restoring() : null;
  await app.desk.refresh();
  assert.equal(app.team().isRestoring, true);
  world.seen.length = 0;
  return { app, world };
}

test('publishing the server policy just before returning to the foreground leads to one check', async () => {
  const { app, world } = await restoringApp();
  await app.desk.setInFront(false);
  await Promise.all([app.desk.follow(), app.desk.setInFront(true)]);
  assert.deepEqual([lists(world), world.count(chain(world.teamId)), timers(app)], [1, 1, 1]);
});

test('a new sign-in for the same account checks a restoring team immediately', async () => {
  const { app, world } = await restoringApp();
  app.seat = { ...app.seat, sessionGeneration: 1 };
  await app.desk.follow(false);
  assert.deepEqual([lists(world), world.count(chain(world.teamId)), timers(app)], [1, 1, 1]);
});

async function reopening() {
  const { app, world } = await restoringApp();
  await app.desk.setInFront(false);
  let release;
  app.delay = ({ path }) => path === listPath && new Promise((resolve) => { release = resolve; });
  const opened = app.desk.setInFront(true);
  await until(() => release !== undefined);
  app.delay = null;
  return { app, world, opened, release };
}

test('an account status update shares the foreground check of a restoring team', async () => {
  const { app, world, opened, release } = await reopening();
  const status = app.desk.follow(false);
  release();
  await Promise.all([opened, status]);
  assert.deepEqual([lists(world), world.count(chain(world.teamId)), timers(app)], [1, 1, 1]);
});

test('only the new list starts team reads after returning to the foreground before the old list arrives', async () => {
  const { app, world, opened, release } = await reopening();
  await app.desk.setInFront(false);
  const resumed = app.desk.setInFront(true);
  release();
  await Promise.all([opened, resumed]);
  assert.deepEqual(world.seen.slice(0, 2).map(({ path }) => path), [listPath, listPath]);
  assert.deepEqual([lists(world), world.count(chain(world.teamId)), timers(app)], [2, 1, 1]);
});

for (const [reason, request] of [
  ['a manual refresh', (desk) => desk.refresh()],
  ['a change notification', (desk) => desk.follow()],
]) {
  test(`${reason} while the foreground list is pending checks the restoring team again immediately`, async () => {
    const { app, world, opened, release } = await reopening();
    const next = request(app.desk);
    release();
    await Promise.all([opened, next]);
    assert.deepEqual([lists(world), world.count(chain(world.teamId)), timers(app)], [2, 2, 1]);
  });
}

for (const [reason, stop, resume] of [
  ['the app goes into the background', (desk) => desk.setInFront(false), (desk) => desk.setInFront(true)],
  ['the network goes down', (desk) => desk.networkIsDown(), (desk) => desk.networkIsBack()],
]) {
  test(`when ${reason} during the list request, team reads wait until resuming`, async () => {
    const { app, world, opened, release } = await reopening();
    await stop(app.desk);
    release();
    await opened;
    assert.equal(timers(app), 0);
    await app.pass(MINUTE);
    assert.deepEqual(world.seen.map(({ path }) => path), [listPath]);
    world.seen.length = 0;
    await resume(app.desk);
    assert.deepEqual([lists(world), world.count(chain(world.teamId)), timers(app)], [1, 1, 1]);
    await stop(app.desk);
    assert.equal(timers(app), 0);
    await app.pass(MINUTE);
    assert.equal(lists(world), 1);
  });

  test(`when ${reason} during a record read, the rest of the refresh waits`, async () => {
    const { app, world } = await chensApp();
    world.seen.length = 0;
    let release;
    app.delay = ({ path }) => path.includes(chain(world.teamId)) && new Promise((resolve) => { release = resolve; });
    const reading = app.desk.refresh();
    await until(() => release !== undefined);
    await stop(app.desk);
    app.delay = null;
    release();
    await reading;
    assert.equal(world.seen.length, 2);
    assert.equal(timers(app), 0);
    await resume(app.desk);
    assert.equal(world.count(chain(world.teamId)), 2);
    assert.equal(timers(app), 1);
  });
}

test('a delayed automatic renewal waits for the app to resume before reading the team', async () => {
  const { app, world } = await chensApp();
  world.changes.due('wrap_limit');
  await app.desk.refresh();
  assert.ok([...app.timers].some(({ at }) => at < app.now + MINUTE));
  await app.desk.setInFront(false);
  world.seen.length = 0;
  await app.pass(MINUTE);
  assert.equal(world.seen.length, 0);
  await app.desk.setInFront(true);
  assert.equal(lists(world), 1);
});

test('signing out and switching accounts keep the restore window with its account', async () => {
  const { app, world, chen, lin } = await chensApp();
  const { content } = app.team();
  world.out.add(chen.id);
  const pathToChain = chain(world.teamId);
  world.answer = ({ path }, who) => who.id === chen.id && path.includes(pathToChain) ? restoring() : null;
  await app.desk.refresh();
  await app.use(SHANQUE, null);
  world.seen.length = 0;
  await app.pass(MINUTE);
  assert.deepEqual([app.team().content, world.seen], [content, []]);
  await app.use(SHANQUE, lin);
  assert.equal(world.count(pathToChain), 1);
  assert.deepEqual([app.team().isRestoring, app.team().approval], [false, 'none']);
  world.answer = null;
  await app.use(SHANQUE, chen);
  assert.equal(world.count(pathToChain), 2);
  assert.deepEqual([app.team().isRestoring, app.team().approval, app.team().content], [true, 'approved', content]);
  await app.pass(7 * DAY - MINUTE);
  await until(() => [...app.timers].some(({ at }) => at === app.now + MINUTE));
  assert.equal(app.team().farewell.reason, 'removed');
});
