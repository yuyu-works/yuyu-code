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
