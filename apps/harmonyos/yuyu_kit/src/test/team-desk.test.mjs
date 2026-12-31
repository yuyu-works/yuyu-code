// Which teams the app has open, as servers change and people sign in and out: whose they are, who is asked about them
// and when, and what stays on the phone.

import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountError, openTeamOf, readTeamInvitation, TeamStore } from '../main/ets/index.ts';
import { appOf, chensApp, OFFICIAL, SHANQUE, soon, until } from './team-app.mjs';
import { reply } from './company-server.mjs';
import { hexOf } from './team-ids.mjs';
import { newcomer, Phone } from './team-phone.mjs';
import { askToJoin, person, TeamWorld } from './team-world.mjs';

const MINUTE = 60_000;

test('whoever signs in sees the teams of that account, and nobody else does', async () => {
  const { app, tang } = await chensApp();
  assert.deepEqual([app.teams, app.team().approval], [{ shanque: ['支付组 online'] }, 'approved']);
  const used = app.use(SHANQUE, tang);
  assert.deepEqual(app.teams, {});
  await used;
  assert.deepEqual(app.teams, {});
  assert.deepEqual(app.logged, []);
});

test('whoever comes back to a server finds their teams, and learns what they are out of by now', async () => {
  const { app, world, lin, chen } = await chensApp();
  const { content } = app.team();
  // Somebody else in the team used this phone meanwhile, which is not approved for them.
  await app.use(SHANQUE, lin);
  assert.deepEqual([app.teams, app.team().approval], [{ shanque: ['支付组 online'] }, 'none']);
  let answer;
  app.delay = () => new Promise((resolve) => { answer = resolve; });
  const used = app.use(SHANQUE, chen);
  await until(() => answer !== undefined);
  assert.deepEqual([app.teams, app.team().approval, app.team().content],
    [{ shanque: ['支付组 waiting'] }, 'approved', content]);
  app.delay = null;
  answer();
  await used;
  await app.use(SHANQUE, lin);
  const { size } = app.safe.keys;
  await world.remove(chen);
  await app.use(SHANQUE, chen);
  assert.deepEqual([app.team().farewell?.reason, size - app.safe.keys.size], ['removed', 1]);
});

test('a phone that only knows which team was open, as from a backup, shows the home and stays there', async () => {
  const { app, world, chen } = await chensApp(OFFICIAL);
  await app.desk.choose(OFFICIAL.id, world.teamId);
  const startAs = async (who) => {
    app.start();
    await app.desk.setInFront(true);
    await app.use(OFFICIAL, who);
    return [app.desk.state().openTeam, app.teams];
  };
  const loseTeams = () => {
    for (const path of app.files.all.keys()) if (!path.endsWith('last.json')) app.files.all.delete(path);
    app.safe.keys.clear();
  };
  assert.deepEqual(await startAs(null), [world.teamId, { official: ['支付组 signed-out'] }]);
  // With a sign-in the server still has a say.
  loseTeams();
  assert.deepEqual(await startAs(chen), [world.teamId, { official: ['支付组 online'] }]);
  loseTeams();
  for (const who of [null, chen, chen]) {
    assert.deepEqual(await startAs(who), ['', who === null ? {} : { official: ['支付组 online'] }]);
  }
  loseTeams();
  app.files.log.length = 0;
  assert.deepEqual([await startAs(null), app.files.log], [['', {}], []]);
});

test('a start shows what was saved before anybody answers, and nothing before it is known who is signed in', async () => {
  const { app, chen } = await chensApp();
  const { content } = app.team();
  app.start();
  app.seat = null;
  app.asked = [];
  await app.desk.follow();
  assert.deepEqual([app.teams, app.asked], [{}, []]);
  let answer;
  app.delay = () => new Promise((resolve) => { answer = resolve; });
  await app.desk.setInFront(true);
  const used = app.use(SHANQUE, chen);
  await until(() => answer !== undefined);
  assert.deepEqual([app.teams, app.team().content.projects], [{ shanque: ['支付组 waiting'] }, content.projects]);
  app.delay = null;
  answer();
  await used;
  assert.deepEqual(app.teams, { shanque: ['支付组 online'] });
});

test('whoever signed out, or whose sign-in ended, still reads their teams, also after a start', async () => {
  const { app, chen } = await chensApp();
  await app.use(SHANQUE, null);
  assert.deepEqual([app.teams, app.team().content.projects.length], [{ shanque: ['支付组 signed-out'] }, 2]);
  app.start();
  await app.desk.setInFront(true);
  await app.use(SHANQUE, null);
  assert.deepEqual([app.teams, app.team().content.projects.length], [{ shanque: ['支付组 signed-out'] }, 2]);
  assert.equal(app.desk.state().servers[0].accountId, chen.id);
  await app.use(SHANQUE, chen);
  assert.deepEqual([app.teams, app.team().approval], [{ shanque: ['支付组 online'] }, 'approved']);
});

test('the servers that are not in use show what was saved and are not asked', async () => {
  const { app, chen } = await chensApp();
  const lin = person('林晓');
  const book = await TeamWorld.start(lin, { mode: 'hosted' });
  book.name = '读书会';
  app.worlds.set(OFFICIAL.scope, book);
  await app.use(OFFICIAL, lin);
  assert.deepEqual(Object.keys(app.teams), ['official', 'shanque']);
  assert.deepEqual(app.desk.state().servers.map(({ isInUse }) => isInUse), [true, false]);
  app.asked = [];
  await app.desk.refresh();
  assert.ok(app.asked.length > 0 && app.asked.every((line) => line.startsWith('official ')));
  await app.use(SHANQUE, chen);
  assert.deepEqual([app.teams.shanque, app.desk.state().servers.map(({ isInUse }) => isInUse)],
    [['支付组 online'], [false, true]]);
});

test('nobody is asked about the teams of another server or account', async () => {
  const other = person('何佳');
  for (const seat of [[OFFICIAL, other], [SHANQUE, other], [OFFICIAL, null]]) {
    const { app, chen } = await chensApp();
    const [server, who] = seat[1] === null ? [OFFICIAL, chen] : seat;
    // The sign-in changes first, and the desk hears of it later. All there is then is a server without the team.
    app.seat = { scope: server.scope, accountId: who.id };
    app.asked = [];
    await app.desk.refresh();
    assert.deepEqual([app.asked, app.team().farewell, app.team().approval], [[], null, 'approved']);
    await app.desk.follow();
    await app.use(SHANQUE, chen);
    assert.deepEqual([app.teams.shanque, app.team().farewell, app.team().approval],
      [['支付组 online'], null, 'approved']);
  }
});

test('what still runs for a team has ended before the team is opened again', async () => {
  const { app, world, chen, tang } = await chensApp();
  await world.join(person('何佳'));
  let write;
  const steps = [];
  app.files.waits = (step) => {
    steps.push(step.split(' ')[0]);
    return step.startsWith('write') && write === undefined ? new Promise((resolve) => { write = resolve; }) : null;
  };
  const refreshed = app.desk.refresh();
  await until(() => write !== undefined);
  steps.length = 0;
  const left = app.use(SHANQUE, tang);
  for (let i = 0; i < 20; i++) await soon();
  const back = app.use(SHANQUE, chen);
  for (let i = 0; i < 20; i++) await soon();
  assert.ok(!steps.includes('read'), String(steps));
  write();
  await Promise.all([refreshed, left, back]);
  assert.deepEqual([app.teams, app.team().approval, app.team().content.people.length],
    [{ shanque: ['支付组 online'] }, 'approved', 3]);
});

test('while no server may be used, no team is open', async () => {
  const { app, chen } = await chensApp();
  const { servers } = app;
  app.servers = [];
  await app.use({ scope: 'recovery' }, null);
  assert.deepEqual(app.teams, {});
  app.servers = servers;
  await app.desk.setInFront(false);
  await app.use(SHANQUE, chen);
  // It was closed, so it starts with what was saved.
  assert.deepEqual([app.teams, app.team().approval], [{ shanque: ['支付组 waiting'] }, 'approved']);
});

test('a server that is removed takes its teams and their keys along', async () => {
  const { app, world } = await chensApp();
  assert.ok(app.safe.keys.size > 0);
  await world.join(person('何佳'));
  // Something is just being written.
  let write;
  app.files.waits = (step) => step.startsWith('write') && write === undefined
    ? new Promise((resolve) => { write = resolve; }) : null;
  const refreshed = app.desk.refresh();
  await until(() => write !== undefined);
  app.seat = { scope: OFFICIAL.scope, accountId: '' };
  const forgotten = app.desk.forget(SHANQUE.scope);
  for (let i = 0; i < 20; i++) await soon();
  write();
  await Promise.all([forgotten, refreshed]);
  assert.deepEqual([[...app.files.all.keys()], app.safe.keys.size, app.teams], [[], 0, {}]);
});

test('in front it asks once a minute, and only where there are teams', async () => {
  const { app, chen, tang } = await chensApp();
  const lists = () => app.asked.filter((line) => line.endsWith('/api/v1/teams')).length;
  const waitsAgain = () => [...app.timers].some(({ at }) => at === app.now + MINUTE);
  app.asked = [];
  await app.pass(MINUTE - 1);
  assert.equal(lists(), 0);
  await app.pass(1);
  await until(() => lists() === 1 && waitsAgain());
  await app.pass(MINUTE);
  await until(() => lists() === 2 && waitsAgain());
  // One begins while another still runs, and ends later.
  let answer;
  app.delay = () => {
    app.now += 1000;
    return answer === undefined ? new Promise((resolve) => { answer = resolve; }) : null;
  };
  const first = app.desk.refresh();
  await until(() => answer !== undefined);
  const second = app.desk.refresh();
  answer();
  await Promise.all([first, second]);
  app.delay = null;
  assert.equal([...app.timers].filter(({ at }) => at > app.now).length, 1);
  assert.equal(lists(), 4);
  await app.desk.setInFront(false);
  await app.pass(10 * MINUTE);
  assert.equal(lists(), 4);
  await app.desk.setInFront(true);
  assert.equal(lists(), 5);
  await app.use(SHANQUE, tang);
  assert.equal(lists(), 6);
  await app.pass(10 * MINUTE);
  assert.equal(lists(), 6);
  await app.use(SHANQUE, chen);
  await app.use(SHANQUE, null);
  app.asked = [];
  await app.pass(10 * MINUTE);
  assert.deepEqual(app.asked, []);
  // The teams that another server has are no reason to ask this one.
  await app.use(OFFICIAL, tang);
  assert.deepEqual([lists(), Object.keys(app.teams)], [1, ['shanque']]);
  await app.pass(10 * MINUTE);
  assert.equal(lists(), 1);
});

test('nothing is asked in the background', async () => {
  const { app, chen } = await chensApp();
  app.start();
  app.asked = [];
  await app.use(SHANQUE, chen);
  assert.deepEqual([app.teams, app.asked], [{ shanque: ['支付组 waiting'] }, []]);
  await app.desk.networkIsBack();
  assert.deepEqual(app.asked, []);
  await app.desk.setInFront(true);
  assert.deepEqual(app.teams, { shanque: ['支付组 online'] });
  app.asked = [];
  await app.desk.networkIsBack();
  assert.ok(app.asked.length > 0);
});

test('the team whose pages are open is asked about before the others', async () => {
  const { app, world } = await chensApp(OFFICIAL);
  app.others = [{ id: '0b6f1c55-7d0e-4a51-9f0a-52a1c6a1d701', name: '会员组', role: 'member' }];
  for (const { id } of [app.others[0], { id: world.teamId }, app.others[0]]) {
    await app.desk.choose(OFFICIAL.id, id);
    app.asked = [];
    await app.desk.refresh();
    assert.ok(app.asked[1].startsWith(`official /api/v1/teams/${id}/`), app.asked[1]);
  }
});

test('only a refresh that the user asked for may say that the server is out of reach', async () => {
  const { app } = await chensApp();
  const quiet = [];
  app.delay = ({ quiet: isQuiet }) => { quiet.push(isQuiet === true); };
  await app.desk.networkIsBack();
  assert.ok(quiet.length > 0 && quiet.every((isQuiet) => isQuiet));
  quiet.length = 0;
  await app.desk.refresh();
  assert.ok(quiet.length > 0 && quiet.every((isQuiet) => !isQuiet));
});

test('the team that was open is open again after a start, and on a server once that is in use', async () => {
  const { app, chen, world } = await chensApp(OFFICIAL);
  const open = () => {
    const state = app.desk.state();
    const opened = openTeamOf(state);
    assert.deepEqual([opened?.team.teamId ?? '', opened?.server.serverId ?? ''],
      [state.openTeam, state.openTeam === '' ? '' : OFFICIAL.id]);
    return state.openTeam;
  };
  // The user's own computers are there too, and show until a team is chosen.
  assert.deepEqual([open(), openTeamOf(null)], ['', null]);
  await app.desk.choose(OFFICIAL.id, world.teamId);
  assert.equal(open(), world.teamId);
  app.start();
  await app.use(OFFICIAL, chen);
  assert.equal(open(), world.teamId);
  await app.use(SHANQUE, null);
  assert.equal(open(), '');
  await app.use(OFFICIAL, chen);
  assert.equal(open(), world.teamId);
  await app.desk.choose(OFFICIAL.id, '');
  assert.equal(open(), '');
  app.start();
  await app.use(SHANQUE, null);
  // Another server's team is chosen first and opens when that server is in use.
  await app.desk.choose(OFFICIAL.id, world.teamId);
  assert.equal(open(), '');
  await app.use(OFFICIAL, chen);
  assert.equal(open(), world.teamId);
});

test('a company server has nothing to show but teams, so one of them is open by itself', async () => {
  const { app, chen, world } = await chensApp();
  const open = () => app.desk.state().openTeam;
  const others = [{ id: '0b6f1c55-7d0e-4a51-9f0a-52a1c6a1d701', name: '会员组', role: 'member' }];
  app.others = others;
  assert.equal(open(), world.teamId);
  // It stays the same one when another gets in front of it.
  await app.desk.refresh();
  assert.deepEqual([app.teams.shanque.map((line) => line.split(' ')[0]), open()], [['会员组', '支付组'], world.teamId]);
  await app.desk.choose(SHANQUE.id, others[0].id);
  assert.equal(open(), others[0].id);
  // Nothing is saved of it but that it was chosen, so after a start it is there once the server has answered.
  app.start();
  await app.desk.setInFront(true);
  app.states = [];
  app.delay = () => app.pass(0);
  await app.use(SHANQUE, chen);
  app.delay = null;
  assert.equal(open(), others[0].id);
  assert.deepEqual([...new Set(app.states.map(({ openTeam }) => openTeam))], ['', others[0].id]);
  app.others = [];
  await app.desk.refresh();
  assert.equal(open(), world.teamId);
});

test('the team that opens by itself does not hang on which was read first', async () => {
  const { app, chen, world } = await chensApp();
  const second = await TeamWorld.start(chen);
  second.name = '会员组';
  const other = Object.assign(new Phone(second, chen), { files: app.files, safe: app.safe });
  other.start();
  await other.sync.refresh();
  app.start();
  let read;
  app.files.waits = (step) => step.startsWith('read') && step.includes(second.teamId) && read === undefined
    ? new Promise((resolve) => { read = resolve; }) : null;
  const used = app.use(SHANQUE, chen);
  await until(() => read !== undefined && app.desk.held.get(SHANQUE.scope).sync.teams().length === 1);
  const followed = app.desk.follow();
  assert.equal(app.desk.state().openTeam, '');
  read();
  await Promise.all([used, followed]);
  assert.deepEqual([app.teams, app.desk.state().openTeam],
    [{ shanque: ['会员组 waiting', '支付组 waiting'] }, second.teamId]);
  assert.notEqual(second.teamId, world.teamId);
});

test('a team that cannot be cleared away holds no other team up', async () => {
  const { app, chen, world } = await chensApp();
  const gone = '0b6f1c55-7d0e-4a51-9f0a-52a1c6a1d701';
  await new TeamStore(app.files, app.safe, SHANQUE.scope, chen.id)
    .sayFarewell(gone, { reason: 'removed', name: '会员组', at: app.now });
  app.others = [{ id: gone, name: '会员组', role: 'member' }];
  app.start();
  app.files.fails = (step) => step.startsWith('list') && step.includes(gone);
  await app.use(SHANQUE, chen);
  assert.deepEqual([app.teams, app.desk.state().openTeam], [{ shanque: ['支付组 waiting'] }, world.teamId]);
  await app.desk.setInFront(true);
  assert.deepEqual(app.teams, { shanque: ['支付组 online'] });
  assert.ok(app.logged.length > 0);
});

test('a company server without teams is told apart from one that has not answered', async () => {
  const { app, tang } = await chensApp();
  const answer = () => app.desk.state().answer;
  assert.equal(answer(), 'told');
  let go;
  app.delay = () => new Promise((resolve) => { go = resolve; });
  const used = app.use(SHANQUE, tang);
  assert.equal(answer(), 'waiting');
  await until(() => go !== undefined);
  assert.equal(answer(), 'waiting');
  app.delay = null;
  go();
  app.states = [];
  await used;
  await app.pass(0);
  assert.deepEqual([answer(), app.states.at(-1)?.answer, app.teams], ['told', 'told', {}]);
  // Without an answer nothing is known, so it asks again.
  app.start();
  await app.desk.setInFront(true);
  app.broken = () => new AccountError('network');
  await app.use(SHANQUE, tang);
  assert.equal(answer(), 'failed');
  app.broken = null;
  await app.pass(MINUTE);
  await until(() => answer() === 'told');
  app.broken = () => new AccountError('network');
  await app.desk.refresh();
  assert.equal(answer(), 'told');
  // One that has no teams at all refuses the list itself.
  app.start();
  await app.desk.setInFront(true);
  app.broken = () => reply(404, { error: 'not_found' });
  await app.use(SHANQUE, tang);
  assert.equal(answer(), 'told');
  app.start();
  await app.desk.setInFront(true);
  app.broken = () => reply(404, 'Not Found');
  await app.use(SHANQUE, tang);
  assert.equal(answer(), 'failed');
  // Whoever is signed in without an ID that teams know has none.
  await app.use(SHANQUE, { id: 'somebody' });
  assert.equal(answer(), 'told');
  app.start();
  assert.equal(answer(), 'waiting');
});

test('what the user chose while the app still starts counts, not what was saved', async () => {
  const { app, chen, world } = await chensApp(OFFICIAL);
  app.start();
  const followed = app.use(OFFICIAL, chen);
  const chosen = app.desk.choose(OFFICIAL.id, world.teamId);
  await Promise.all([followed, chosen]);
  assert.equal(app.desk.state().openTeam, world.teamId);
});

test('a team stays open without a sign-in, and not for somebody else or once it is taken off the list', async () => {
  const { app, world, chen, tang } = await chensApp(OFFICIAL);
  await app.desk.choose(OFFICIAL.id, world.teamId);
  await app.use(OFFICIAL, null);
  assert.deepEqual([app.desk.state().openTeam, app.teams], [world.teamId, { official: ['支付组 signed-out'] }]);
  await app.use(OFFICIAL, tang);
  assert.equal(app.desk.state().openTeam, '');
  await app.use(OFFICIAL, chen);
  assert.equal(app.desk.state().openTeam, '');
  await app.desk.choose(OFFICIAL.id, world.teamId);
  await world.remove(chen);
  await app.desk.refresh();
  assert.equal(app.team(OFFICIAL).farewell.reason, 'removed');
  await app.desk.remove(world.teamId);
  assert.deepEqual([app.desk.state().openTeam, app.teams], ['', {}]);
});

test('what the user asks for goes to the server in use, and says what stood in the way', async () => {
  const { app, world, chen, tang } = await chensApp();
  const { teamId } = world;
  world.invite(tang);
  const computer = await world.join(tang);
  await app.use(SHANQUE, tang);
  const { desk } = app;
  const asking = () => app.team().asking;
  assert.equal(desk.scanCode(teamId), '');
  assert.equal(await desk.ask(teamId, 'HUAWEI Mate 70'), null);
  assert.deepEqual([asking().step, world.requests[0].deviceModel, desk.scanCode(teamId).startsWith('yuyu-team-enroll:')],
    ['waiting', 'HUAWEI Mate 70', true]);
  const { requestId } = asking();
  await world.check(requestId, computer);
  assert.equal(await desk.checkRequest(teamId), null);
  assert.equal(await desk.pick(teamId, computer.id), null);
  assert.equal(asking().step, 'comparing');
  assert.equal((await desk.pick(teamId, world.computer.id)).reason, 'gone');
  assert.equal(await desk.answer(teamId, requestId, true), null);
  assert.equal(asking().isConfirmed, true);
  assert.equal(await desk.answer(teamId, requestId, false), null);
  assert.equal(asking().end.reason, 'mismatch');
  assert.equal((await desk.review(teamId, requestId, true)).reason, 'gone');
  assert.equal(await desk.ask(teamId), null);
  assert.equal(await desk.withdraw(teamId), null);
  assert.equal(asking(), null);
  // What is known to happen is nothing for the log.
  app.broken = () => new AccountError('network');
  assert.equal((await desk.ask(teamId)).reason, 'unreached');
  app.broken = null;
  assert.deepEqual(app.logged, []);
  await world.remove(tang);
  await desk.refresh();
  world.invite(tang);
  app.files.fails = (step) => step.startsWith('remove');
  assert.equal((await desk.ask(teamId)).reason, 'cannot-keep');
  assert.equal(app.logged.length, 1);
  app.files.fails = () => false;
  // Whoever is signed out, or on another server, asks nobody for anything.
  await app.use(OFFICIAL, chen);
  const { length } = world.requests;
  for (const act of [() => desk.ask(teamId), () => desk.withdraw(teamId), () => desk.answer(teamId, requestId, true)]) {
    assert.equal((await act()).reason, 'gone');
  }
  app.start();
  assert.deepEqual([(await app.desk.ask(teamId)).reason, app.desk.scanCode(teamId), world.requests.length],
    ['unreached', '', length]);
});

test('what the user does about devices of their own says what stood in the way as well', async () => {
  const { app, world, chen, chenComputer, device, settlement } = await chensApp();
  const { desk } = app;
  const { teamId } = world;
  const listed = () => app.team().content.devices.map(({ id }) => id);
  await askToJoin(world, chen);
  const { requestId } = await askToJoin(world, chen);
  await desk.refresh();
  assert.equal(app.team().content.waiting.length, 2);
  assert.equal(await desk.withdrawFor(teamId, requestId), null);
  assert.equal(app.team().content.waiting.length, 1);
  assert.equal(await desk.revoke(teamId, [chenComputer.id]), null);
  assert.deepEqual(listed(), [device.id]);
  // There is a good key here, so no other one is made.
  const { length } = settlement.rows;
  assert.deepEqual([await desk.replaceKey(teamId, settlement.project), await desk.replaceKey(teamId)], [null, null]);
  assert.equal(settlement.rows.length, length);
  const reasons = async () => (await Promise.all([
    app.desk.revoke(teamId, [device.id]), app.desk.replaceKey(teamId), app.desk.withdrawFor(teamId, requestId),
  ])).map((obstacle) => obstacle?.reason);
  app.broken = () => new AccountError('network');
  assert.deepEqual(await reasons(), ['unreached', 'unreached', 'unreached']);
  app.broken = null;
  assert.equal(await desk.revoke(teamId, [device.id]), null);
  assert.deepEqual([app.team().farewell.reason, app.logged], ['revoked', []]);
  // Whoever is on another server asks nobody for anything.
  await app.use(OFFICIAL, chen);
  world.seen.length = 0;
  assert.deepEqual([(await reasons()).slice(0, 2), world.seen], [['gone', 'gone'], []]);
  app.start();
  assert.deepEqual([await reasons(), world.seen], [['unreached', 'unreached', 'unreached'], []]);
});

test('this phone leaves the teams of the server in use, and of no other', async () => {
  const { app, world, device } = await chensApp();
  const { desk } = app;
  const isIn = () => world.team.state.devices.get(hexOf(device.id)).revoked === false;
  await desk.leave(OFFICIAL.scope);
  assert.deepEqual([isIn(), app.team().approval], [true, 'approved']);
  await desk.leave(SHANQUE.scope);
  assert.deepEqual([isIn(), app.team().farewell.reason, app.logged], [false, 'revoked', []]);
  app.start();
  await app.desk.leave(SHANQUE.scope);
});

test('a server that does not answer holds nobody up for more than ten seconds', async () => {
  const { app, world, device } = await chensApp();
  app.delay = () => new Promise(() => {});
  let isLeft = false;
  const leaving = app.desk.leave(SHANQUE.scope).then(() => { isLeft = true; });
  await app.pass(10_000 - 1);
  assert.equal(isLeft, false);
  await app.pass(1);
  await leaving;
  assert.equal(world.team.state.devices.get(hexOf(device.id)).revoked, false);
  // What is there of the teams goes all the same.
  await app.desk.forget(SHANQUE.scope);
  assert.deepEqual([app.teams, app.safe.keys.size, app.files.find('/record.json')], [{}, 0, []]);
});

for (const server of [OFFICIAL, SHANQUE]) {
  test(`the first team on ${server.id} is there as soon as somebody joins it`, async () => {
    const { app, world, tang } = await chensApp(server);
    world.origin = server.origin;
    await app.use(server, tang);
    await app.pass(0);
    assert.deepEqual([app.teams, app.timers.size], [{}, 0]);
    const { desk } = app;
    const invitation = readTeamInvitation(world.invitations.make({ who: tang }).app);
    const foreign = readTeamInvitation(world.invitations.make({ who: tang }).web.replace('https://', 'https://a.'));
    assert.deepEqual([await desk.isFor(invitation), await desk.isFor(foreign)], [true, false]);
    assert.equal((await desk.preview(foreign)).reason, 'refused');
    const preview = await desk.preview(invitation);
    assert.deepEqual([preview.name, preview.isChecked], ['支付组', true]);
    assert.equal(await desk.join(invitation, preview, 'HUAWEI Mate 70'), null);
    const { asking, isGuest } = app.team(server);
    assert.deepEqual([app.teams[server.id], asking.step, isGuest], [['支付组 online'], 'waiting', false]);
    assert.equal(world.requests[0].deviceModel, 'HUAWEI Mate 70');
    // From here on it is asked about like any other team.
    await until(() => app.timers.size > 0);
    await world.approve(asking.requestId, world.computer, 3);
    await app.pass(MINUTE);
    await until(() => app.team(server).approval === 'approved');
    assert.deepEqual([app.logged, app.desk.state().openTeam], [[], server === SHANQUE ? world.teamId : '']);
  });
}

test('an invitation that cannot be used says why, and one that nobody wants is turned down', async () => {
  const { app, world, chen, tang } = await chensApp();
  await app.use(SHANQUE, tang);
  const { desk } = app;
  const { row, app: link } = world.invitations.make({ who: tang });
  const invitation = readTeamInvitation(link);
  const preview = await desk.preview(invitation);
  app.broken = () => new AccountError('network');
  const reasons = async () => {
    const obstacles = await Promise.all([
      app.desk.preview(invitation), app.desk.join(invitation, preview), app.desk.declineInvite(invitation),
    ]);
    return obstacles.map((obstacle) => obstacle?.reason);
  };
  assert.deepEqual([await reasons(), app.teams], [['unreached', 'unreached', 'unreached'], {}]);
  app.broken = null;
  assert.equal(await desk.declineInvite(invitation), null);
  assert.deepEqual([row.isRevoked, (await desk.preview(invitation)).reason, app.logged], [true, 'gone', []]);
  // Whoever is on another server asks nobody for anything.
  app.worlds.set(OFFICIAL.scope, await TeamWorld.start(chen, { mode: 'hosted' }));
  await app.use(OFFICIAL, chen);
  world.seen.length = 0;
  assert.equal(await desk.isFor(invitation), false);
  assert.deepEqual([await reasons(), world.seen], [['refused', 'refused', 'refused'], []]);
  app.start();
  assert.equal((await app.desk.isFor(invitation)).reason, 'unreached');
  assert.deepEqual(await reasons(), ['unreached', 'unreached', 'unreached']);
});

test('a device that the user lets in gets the rest of its keys without anybody asking', async () => {
  const { app, world, lin } = await appOf('lin');
  const { desk } = app;
  const { teamId } = world;
  const next = await newcomer(world, lin);
  const { code, device, result } = await desk.readCode(next.code);
  assert.equal(result, 'device');
  assert.equal(await desk.approve(teamId, device, code), null);
  // The next refresh would only be due in a minute.
  await until(() => world.seen.filter(({ method, path }) => method === 'POST' && path.endsWith('/envelopes')).length === 2);
  await next.sync.refresh();
  assert.deepEqual([next.team.approval, next.content.projects.map(({ keyState }) => keyState)], ['approved', ['open', 'open']]);
  assert.deepEqual([app.team().content.waiting, app.team().content.devices.length, app.logged], [[], 3, []]);
});

test('what the user does about the devices of others says what stood in the way as well', async () => {
  const { app, world, lin, tang, chen } = await appOf('lin');
  const { desk } = app;
  const { teamId } = world;
  world.invite(tang);
  const [hers, own] = [await newcomer(world, tang), await newcomer(world, lin)];
  await desk.refresh();
  const waiting = () => app.team().content.waiting;
  const seen = waiting().find(({ accountId }) => accountId === tang.id);
  const step = () => app.team().checks.get(seen.requestId)?.step;
  assert.equal((await desk.readCheck(teamId, seen)).reason, 'gone');
  assert.equal(await desk.startCheck(teamId, seen), null);
  assert.equal(step(), 'started');
  await hers.check();
  await hers.sync.pick(teamId, app.team().deviceId);
  assert.equal(await desk.readCheck(teamId, seen), null);
  assert.equal(step(), 'entering');
  assert.equal((await desk.approve(teamId, seen, ['1', '2', '3'])).reason, 'mismatch');
  await desk.putAside(teamId, seen.requestId);
  assert.deepEqual([step(), waiting().map(({ accountId }) => accountId)], [undefined, [lin.id]]);
  const [mine] = waiting();
  assert.equal(await desk.decline(teamId, mine), null);
  assert.deepEqual([waiting(), app.team().content.handled.map(({ isApproved }) => isApproved)], [[], [false]]);
  // What is known to happen is nothing for the log.
  app.broken = () => new AccountError('network');
  const reasons = async () => {
    const acts = [
      app.desk.readCode(own.code), app.desk.startCheck(teamId, mine), app.desk.approve(teamId, mine, []),
      app.desk.decline(teamId, mine),
    ];
    return (await Promise.all(acts)).map((obstacle) => obstacle.reason);
  };
  assert.deepEqual(await reasons(), ['unreached', 'unreached', 'unreached', 'unreached']);
  app.broken = null;
  assert.deepEqual(app.logged, []);
  // Whoever is on another server asks nobody for anything.
  await app.use(OFFICIAL, chen);
  world.seen.length = 0;
  await desk.putAside(teamId, mine.requestId);
  assert.deepEqual([(await reasons()).slice(1), world.seen], [['gone', 'gone', 'gone'], []]);
  app.start();
  await app.desk.putAside(teamId, mine.requestId);
  assert.deepEqual([await reasons(), world.seen], [['unreached', 'unreached', 'unreached', 'unreached'], []]);
});

test('storage that fails keeps nothing else from opening, and says nothing about anybody', async () => {
  const { app, world, chen } = await chensApp();
  const lin = person('林晓');
  app.worlds.set(OFFICIAL.scope, await TeamWorld.start(lin, { mode: 'hosted' }));
  await app.use(OFFICIAL, lin);
  const { size } = app.files.all;
  const folderOf = ({ scope }) => `teams/${Buffer.from(scope).toString('hex')}`;
  for (const [broken, others] of [
    [OFFICIAL, { shanque: ['支付组 waiting'] }], [SHANQUE, { official: ['支付组 online'] }],
  ]) {
    app.start();
    await app.desk.setInFront(true);
    app.files.fails = (step) => step.includes(folderOf(broken));
    await app.use(OFFICIAL, lin);
    assert.deepEqual(app.teams, others);
  }
  assert.ok(app.logged.length > 0);
  for (const line of app.logged) {
    for (const secret of [chen.id, lin.id, world.teamId, folderOf(OFFICIAL), folderOf(SHANQUE), '支付组']) {
      assert.ok(!line.includes(secret), line);
    }
  }
  app.files.fails = () => false;
  await app.desk.follow();
  assert.deepEqual([app.teams, app.files.all.size],
    [{ official: ['支付组 online'], shanque: ['支付组 waiting'] }, size]);
});

test('teams that could not be opened are tried again, and meanwhile nothing says that there are none', async () => {
  const { app, chen } = await chensApp();
  for (const again of [() => app.desk.refresh(), () => app.pass(MINUTE), () => app.desk.networkIsBack()]) {
    app.start();
    await app.desk.setInFront(true);
    app.files.fails = (step) => step.startsWith('read');
    await app.use(SHANQUE, chen);
    assert.deepEqual([app.teams, app.desk.state().answer], [{}, 'failed']);
    app.files.fails = () => false;
    await again();
    await until(() => app.desk.state().answer === 'told');
    assert.deepEqual(app.teams, { shanque: ['支付组 online'] });
  }
});

/** Nothing of who used a server last can be written. */
const noLastUse = (step) => step.startsWith('write') && step.endsWith('last.json');

test('a choice that cannot be saved holds nothing else up', async () => {
  const { app, world, chen } = await chensApp();
  app.files.fails = noLastUse;
  await app.desk.choose(SHANQUE.id, world.teamId);
  assert.equal(app.desk.state().openTeam, world.teamId);
  await app.use(OFFICIAL, null);
  app.files.fails = () => false;
  await app.use(SHANQUE, chen);
  assert.deepEqual([app.teams, app.desk.state().openTeam], [{ shanque: ['支付组 online'] }, world.teamId]);
});

test('what is chosen already is neither saved nor told again', async () => {
  const { app, world, chen } = await chensApp(OFFICIAL);
  const choose = async (teamId, server = OFFICIAL) => {
    await app.pass(0);
    app.files.log.length = 0;
    app.states = [];
    await app.desk.choose(server.id, teamId);
    await app.pass(0);
    return [app.files.log.length > 0, app.states.length];
  };
  assert.deepEqual(await choose(''), [false, 0]);
  assert.deepEqual(await choose(world.teamId), [true, 1]);
  assert.deepEqual(await choose(world.teamId), [false, 0]);
  app.files.fails = noLastUse;
  assert.deepEqual(await choose(''), [false, 1]);
  app.files.fails = () => false;
  assert.deepEqual(await choose(''), [true, 1]);
  // A company server opens a team by itself, and that one is saved once the user picks it.
  app.worlds.set(SHANQUE.scope, await TeamWorld.start(chen));
  await app.use(SHANQUE, chen);
  const { openTeam } = app.desk.state();
  assert.notEqual(openTeam, '');
  assert.deepEqual(await choose(openTeam, SHANQUE), [true, 1]);
  assert.deepEqual(await choose(openTeam, SHANQUE), [false, 0]);
});

test('whose teams are to be seen counts also when it cannot be saved, and is saved later', async () => {
  const { app, chen, tang } = await chensApp();
  app.files.fails = noLastUse;
  await app.use(SHANQUE, tang);
  await app.use(SHANQUE, null);
  assert.deepEqual(app.teams, {});
  await app.use(SHANQUE, chen);
  assert.deepEqual(app.teams, { shanque: ['支付组 online'] });
  await app.use(SHANQUE, tang);
  app.files.fails = () => false;
  await app.use(SHANQUE, tang);
  app.files.log.length = 0;
  await app.desk.follow();
  assert.deepEqual(app.files.log, []);
  app.start();
  await app.use(SHANQUE, null);
  assert.deepEqual(app.teams, {});
});

test('many changes at once are told once', async () => {
  const { app } = await chensApp();
  await app.pass(0);
  app.states = [];
  await app.desk.refresh();
  assert.equal(app.states.length, 0);
  await app.pass(0);
  assert.equal(app.states.length, 1);
  assert.deepEqual(app.states[0], app.desk.state());
});

for (const listed of [false, true]) {
  test('key deletion alone cannot select a removed team, listed: ' + listed, async () => {
    const { app, chen, world } = await chensApp();
    const gone = '0b6f1c55-7d0e-4a51-9f0a-52a1c6a1d701';
    const store = new TeamStore(app.files, app.safe, SHANQUE.scope, chen.id);
    await store.sayFarewell(gone, { reason: 'removed', name: '会员组', at: app.now });
    if (listed) app.others = [{ id: gone, name: '会员组', role: 'member' }];
    const forget = app.safe.forget.bind(app.safe);
    let attempts = 0;
    app.safe.forget = async () => { attempts++; throw new Error('locked'); };
    app.start();
    await app.use(SHANQUE, chen);
    assert.deepEqual([app.teams, app.desk.state().openTeam], [{ shanque: ['支付组 waiting'] }, world.teamId]);
    await app.desk.setInFront(true);
    assert.deepEqual([app.teams, app.desk.state().openTeam], [{ shanque: ['支付组 online'] }, world.teamId]);
    assert.ok(app.logged.length);
    assert.ok(attempts >= 2);
    let retried = false;
    app.safe.forget = async name => { retried = true; await forget(name); };
    await app.desk.refresh();
    assert.ok(retried);
    assert.equal(app.desk.state().openTeam, world.teamId);
  });
}

test('hosted foreground waits only the rest of a minute and keeps the empty account cadence', async () => {
  const { app, tang } = await chensApp(OFFICIAL);
  const lists = () => app.asked.filter(line => line.endsWith('/api/v1/teams')).length;
  app.asked = [];
  await app.desk.setInFront(false);
  await app.pass(45000);
  app.desk.resumeHosted();
  await app.pass(14999);
  assert.equal(lists(), 0);
  await app.pass(1);
  await until(() => lists() === 1 && [...app.timers].some(t => t.at === app.now + MINUTE));
  await app.desk.setInFront(false);
  await app.pass(61000);
  app.desk.resumeHosted();
  await until(() => lists() === 2);
  await app.use(OFFICIAL, tang);
  await app.desk.setInFront(false);
  await app.pass(61000);
  app.asked = [];
  app.desk.resumeHosted();
  await app.pass(59999);
  assert.equal(lists(), 0);
});
