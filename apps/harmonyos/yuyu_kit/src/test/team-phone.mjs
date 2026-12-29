// A phone with an account in a pretend team: its storage, and what it shows of the teams.

import assert from 'node:assert/strict';
import {
  currentCryptoPrimitives, readTeamInvitation, TeamObstacle, teamScopeKeys, TeamSecret, TeamStore, TeamSync,
} from '../main/ets/index.ts';
import { MemoryFiles, MemorySafe } from './team-files.mjs';
import { paymentsTeam } from './team-world.mjs';

export class Phone {
  files = new MemoryFiles();
  safe = new MemorySafe();
  scope = 'self-hosted:shanque';
  /** Wednesday, 9:12 in Shanghai. */
  now = Date.UTC(2026, 11, 23, 1, 12);
  /** A change to the phone's date, independent of elapsed time. */
  drift = 0;
  changes = 0;
  /** What it put off for a while, in milliseconds. That is done at once here, unless no time goes by. */
  waited = [];
  isStill = false;
  /** What goes on elsewhere while it waits. */
  meanwhile = async () => {};
  /** Between 0 and 1. */
  chance = 0.5;
  /** The team whose pages are open. */
  open = '';
  /** What the server knows of the sign-in, which outlives the app. */
  login = { devices: new Set() };

  constructor(world, who) {
    this.world = world;
    this.who = who;
    this.signer = async () => ({ instanceId: world.instanceId, receiptKeys: [world.receiptKey] });
    this.start();
  }

  /** Begins as after a start of the app, with nothing but the files. */
  start() {
    this.store = new TeamStore(this.files, this.safe, this.scope, this.who.id);
    this.sync = new TeamSync({
      place: { isHosted: this.world.mode === 'hosted', origin: this.world.origin, accountId: this.who.id },
      store: this.store, sender: this.world.sender(this.who, this.login), signer: () => this.signer(),
      now: () => this.now + this.drift, uptime: () => this.now, changed: () => { this.changes++; },
      after: (delayMs, run) => {
        this.waited.push(delayMs);
        const timer = setImmediate(this.isStill ? () => {} : () => this.meanwhile().then(run));
        return () => clearImmediate(timer);
      },
      first: () => this.open, random: () => this.chance,
    });
  }

  /** As if `device` was this phone and had just been approved. */
  async holds(device, teamId = this.world.teamId) {
    const { rows, keys } = await this.store.read(teamId);
    keys.device = {
      id: device.id, sign: device.sign, kem: device.kem, signSeed: new TeamSecret(device.seed.slice()),
      kemSecret: new TeamSecret(device.secret.slice()),
    };
    keys.content = new TeamSecret(currentCryptoPrimitives().randomBytes(32));
    teamScopeKeys(keys, '');
    await this.store.writeRows(teamId, { ...rows, deviceId: device.id });
    await this.store.writeKeys(teamId, keys);
  }

  async restart() {
    this.start();
    await this.sync.open();
  }

  /** Looks at everything, and then does what there is to do without the user. */
  async look() {
    await this.sync.refresh();
    await Promise.all(this.sync.renewing.values());
  }

  /** The team as pages show it. */
  get team() {
    return this.sync.teams().find(({ teamId }) => teamId === this.world.teamId);
  }

  get content() {
    return this.team.content;
  }

  /** How the phone's own request stands. */
  get asking() {
    return this.team.asking;
  }

  /** What another phone of the account reads from its screen. */
  get code() {
    return this.sync.scanCode(this.world.teamId);
  }

  ask(model) {
    return this.sync.ask(this.world.teamId, model);
  }

  /** Uses an invitation the way its page does, which shows first what it is for. */
  async take(text, model = 'HUAWEI Mate 70') {
    const invitation = readTeamInvitation(text);
    await this.sync.join(invitation, await this.sync.preview(invitation), model);
  }

  /** The look at the request that a page takes every few seconds. */
  check() {
    return this.sync.checkRequest(this.world.teamId);
  }

  /** The device behind a request, as the list of those that wait has it. */
  waits(requestId) {
    return this.content.waiting.find((device) => device.requestId === requestId);
  }

  /** How far this phone is with comparing digits for a request. */
  step(requestId) {
    return this.team.checks.get(requestId)?.step ?? '';
  }

  readCode(text) {
    return this.sync.readCode(text);
  }

  startCheck(device) {
    return this.sync.startCheck(this.world.teamId, device);
  }

  readCheck(device) {
    return this.sync.readCheck(this.world.teamId, device);
  }

  /** `proof` is a code, or the groups of digits that somebody typed. */
  approve(device, proof) {
    return this.sync.approve(this.world.teamId, device, proof);
  }

  decline(device) {
    return this.sync.decline(this.world.teamId, device);
  }

  revoke(...devices) {
    return this.sync.revoke(this.world.teamId, devices.map(({ id }) => id));
  }

  /** What the files have. */
  saved() {
    return this.store.read(this.world.teamId);
  }

  project(name) {
    return this.content.projects.find((project) => project.name === name);
  }

  /** Why what is paused, by the project's name in the pretend team. */
  get pauses() {
    return Object.fromEntries([...this.team.pauses].map(([scope, { reason }]) =>
      [scope === '' ? 'team' : this.world.codes.get(scope), reason]));
  }
}

/** Puts a network between a phone and its server that nothing gets through. */
export function cut(world) {
  world.answer = async () => { throw new Error('no network'); };
}

/** 唐棠 has a computer in 林晓's team, and a new phone that is not in it. */
export async function newPhone() {
  const team = await paymentsTeam();
  const { world, tang } = team;
  const computer = await world.join(tang);
  const phone = new Phone(world, tang);
  await phone.sync.refresh();
  return { ...team, computer, phone };
}

/** 林晓's own phone, which is in the team beside the computer. */
export async function ownersPhone(options) {
  const team = await paymentsTeam(options);
  const { world, lin } = team;
  const own = await world.addDevice(lin, world.computer);
  const phone = new Phone(world, lin);
  await phone.holds(own);
  await phone.sync.refresh();
  return { ...team, own, phone };
}

/** One more phone of `who` that has asked to be let in. */
export async function newcomer(world, who, model) {
  const phone = new Phone(world, who);
  await phone.sync.refresh();
  await phone.ask(model);
  return phone;
}

/** What stood in the way of something that the user asked for, or '', and the account that this is about. */
export async function obstacleBy(work) {
  try {
    await work;
    return ['', ''];
  } catch (error) {
    assert.ok(error instanceof TeamObstacle, error);
    return [error.reason, error.by];
  }
}

export async function obstacleOf(work) {
  return (await obstacleBy(work))[0];
}
