// The app around its teams in Node: the servers it knows, who is signed in, and what they answer.

import assert from 'node:assert/strict';
import { AccountError, TeamDesk } from '../main/ets/index.ts';
import { reply } from './company-server.mjs';
import { MemoryFiles, MemorySafe } from './team-files.mjs';
import { Phone } from './team-phone.mjs';
import { paymentsTeam, PHONE } from './team-world.mjs';

export const OFFICIAL = { id: 'official', scope: 'official', isHosted: true, origin: 'https://code.anzhiyu.com' };
export const SHANQUE = {
  id: 'shanque', scope: 'self-hosted:shanque', isHosted: false, origin: 'https://yuyu.shanque.example',
};
export const soon = () => new Promise((resolve) => setImmediate(resolve));

export async function until(check) {
  for (let i = 0; !check(); i++) {
    assert.ok(i < 5000, 'It never happened');
    await soon();
  }
}

export class App {
  files = new MemoryFiles();
  safe = new MemorySafe();
  servers = [OFFICIAL, SHANQUE];
  /** What answers on each server. */
  worlds = new Map();
  seat = null;
  now = Date.UTC(2026, 11, 23, 1, 12);
  /** A change to the phone's date, independent of timers and elapsed time. */
  drift = 0;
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
  /** Hears of every change that pages would show. */
  told = () => {};

  /** As after a start of the app: only the files are left. */
  start() {
    this.timers = new Set();
    this.desk = new TeamDesk({
      files: this.files, safe: this.safe, servers: () => this.servers, seat: () => this.seat,
      sender: (request) => this.send(request), signer: () => this.sign(),
      now: () => this.now + this.drift, uptime: () => this.now,
      after: (delayMs, run) => {
        const timer = { at: this.now + delayMs, run };
        this.timers.add(timer);
        return () => this.timers.delete(timer);
      },
      changed: (state) => {
        this.states.push(state);
        this.told();
      },
      log: (line) => this.logged.push(line),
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
  async use(server, who) {
    this.seat = { scope: server.scope, accountId: who?.id ?? '' };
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
export const chensApp = (server) => appOf('chen', server);

/** The same for `lin`, who owns the team. `before` can change something before the phone asks for the first time. */
export async function appOf(name, server = SHANQUE, before = () => {}) {
  const team = await paymentsTeam({ mode: server.isHosted ? 'hosted' : 'self-hosted' });
  const { world, [name]: who } = team;
  const app = new App();
  app.worlds.set(server.scope, world);
  const device = await world.addDevice(who, name === 'lin' ? world.computer : team.chenComputer, { kind: PHONE });
  const phone = Object.assign(new Phone(world, who), { files: app.files, safe: app.safe, scope: server.scope });
  phone.start();
  await phone.holds(device);
  await before({ ...team, who, device, app, phone });
  app.start();
  await app.desk.setInFront(true);
  await app.use(server, who);
  return { ...team, who, device, app };
}
