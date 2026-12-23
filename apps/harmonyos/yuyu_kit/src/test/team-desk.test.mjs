// Which teams the app has open, as servers change and people sign in and out: whose they are, who is asked about them
// and when, and what stays on the phone.

import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountError, openTeamOf, TeamDesk, TeamStore } from '../main/ets/index.ts';
import { reply } from './company-server.mjs';
import { MemoryFiles, MemorySafe } from './team-files.mjs';
import { Phone } from './team-phone.mjs';
import { paymentsTeam, person, PHONE, TeamWorld } from './team-world.mjs';

const OFFICIAL = { id: 'official', scope: 'official', isHosted: true };
const SHANQUE = { id: 'shanque', scope: 'self-hosted:shanque', isHosted: false };
const MINUTE = 60_000;

const soon = () => new Promise((resolve) => setImmediate(resolve));

async function until(check) {
  for (let i = 0; !check(); i++) {
    assert.ok(i < 5000, 'It never happened');
    await soon();
  }
}

/** The app: the servers it knows, the one in use, and who is signed in there. */
class App {
  files = new MemoryFiles();
  safe = new MemorySafe();
  servers = [OFFICIAL, SHANQUE];
  /** What answers on each server. */
  worlds = new Map();
  seat = null;
  now = Date.UTC(2026, 11, 23, 1, 12);
  logged = [];
  /** What was asked, as `scope path`. */
  asked = [];
  states = [];
  /** Holds an answer back until the promise it gives is done. */
  delay = null;
  /** Teams that are listed as well and of which nothing else is told. */
  others = [];
  /** Gives what comes instead of an answer. */
  broken = null;

  /** As after a start of the app: only the files are left. */
  start() {
    this.timers = new Set();
    this.desk = new TeamDesk({
      files: this.files, safe: this.safe, servers: () => this.servers, seat: () => this.seat,
      sender: (request) => this.send(request), signer: () => this.sign(), now: () => this.now,
      after: (delayMs, run) => {
        const timer = { at: this.now + delayMs, run };
        this.timers.add(timer);
        return () => this.timers.delete(timer);
      },
      changed: (state) => this.states.push(state), log: (line) => this.logged.push(line),
    });
  }

  async send(request) {
    const { scope, accountId } = this.seat;
    if (accountId === '') throw new AccountError('expired');
    this.asked.push(`${scope} ${request.path}`);
    const instead = this.broken?.();
    if (instead instanceof Error) throw instead;
    if (instead) return instead;
    const world = this.worlds.get(scope);
    const isList = request.path === '/api/v1/teams';
    const empty = isList ? reply(200, { teams: [] }) : reply(404, { error: 'not_found' });
    const answer = world === undefined ? empty : await world.sender({ id: accountId })(request);
    await this.delay?.(request);
    if (!isList || this.others.length === 0) return answer;
    return reply(200, { teams: [...JSON.parse(answer.body).teams, ...this.others] });
  }

  async sign() {
    const world = this.worlds.get(this.seat.scope);
    return { instanceId: world.instanceId, receiptKeys: [world.receiptKey] };
  }

  /** Whoever `who` is uses this server from now on, or nobody with null. */
  async use(server, who, hasSignedOut = false) {
    this.seat = { scope: server.scope, accountId: who?.id ?? '', hasSignedOut };
    await this.desk.follow();
  }

  /** Lets time go by and does what was put off until then. */
  async pass(ms) {
    this.now += ms;
    for (const timer of [...this.timers].filter(({ at }) => at <= this.now)) {
      this.timers.delete(timer);
      timer.run();
    }
    await soon();
  }

  /** The teams of every server that has some, as `name connection`. */
  get teams() {
    return Object.fromEntries(this.desk.state().servers.map(({ serverId, teams }) =>
      [serverId, teams.map(({ name, connection }) => `${name} ${connection}`)]));
  }

  team(server = SHANQUE) {
    return this.desk.state().servers.find(({ serverId }) => serverId === server.id).teams[0];
  }
}

/** 陈默 signed in to 山雀内网, or another server, on a phone that is approved there, with the app in front. */
async function chensApp(server = SHANQUE) {
  const team = await paymentsTeam({ mode: server.isHosted ? 'hosted' : 'self-hosted' });
  const { world, chen, chenComputer } = team;
  const app = new App();
  app.worlds.set(server.scope, world);
  const device = await world.addDevice(chen, chenComputer, { kind: PHONE });
  const phone = Object.assign(new Phone(world, chen), { files: app.files, safe: app.safe, scope: server.scope });
  phone.start();
  await phone.holds(device);
  app.start();
  await app.desk.setInFront(true);
  await app.use(server, chen);
  return { ...team, app };
}

test('whoever signs in sees the teams of that account, and nobody else does', async () => {
  const { app, tang } = await chensApp();
  assert.deepEqual([app.teams, app.team().approval], [{ shanque: ['支付组 online'] }, 'approved']);
  const used = app.use(SHANQUE, tang);
  assert.deepEqual(app.teams, {});
  await used;
  assert.deepEqual(app.teams, {});
  assert.deepEqual(app.logged, []);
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

test('a sign-in that ended leaves its teams to read, also after a start', async () => {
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

test('signing out hides the teams for good, and signing in again needs no new approval', async () => {
  const { app, chen } = await chensApp();
  await app.use(SHANQUE, null, true);
  assert.deepEqual(app.teams, {});
  app.start();
  // Whether somebody signed out or a sign-in ended is no longer told after a start.
  await app.use(SHANQUE, null, true);
  assert.deepEqual(app.teams, {});
  await app.desk.setInFront(true);
  await app.use(SHANQUE, chen);
  assert.deepEqual([app.teams, app.team().approval], [{ shanque: ['支付组 online'] }, 'approved']);
});

test('nobody signed in after a start is not somebody who signed out', async () => {
  const { app } = await chensApp();
  app.start();
  await app.use(SHANQUE, null, true);
  assert.deepEqual(app.teams, { shanque: ['支付组 waiting'] });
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
    app.seat = { scope: server.scope, accountId: who.id, hasSignedOut: false };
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
  app.seat = { scope: OFFICIAL.scope, accountId: '', hasSignedOut: false };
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

test('a team is not open any more when nobody is signed in to it, or it is off the list', async () => {
  const { app, world, chen } = await chensApp(OFFICIAL);
  await app.desk.choose(OFFICIAL.id, world.teamId);
  await app.use(OFFICIAL, null, true);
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

test('signing out hides the teams even when that cannot be saved, and is saved later', async () => {
  const { app } = await chensApp();
  app.files.fails = noLastUse;
  await app.use(SHANQUE, null, true);
  assert.deepEqual(app.teams, {});
  app.files.fails = () => false;
  await app.desk.follow();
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
