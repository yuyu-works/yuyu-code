// A phone with an account in a pretend team: its storage, and what it shows of the teams.

import assert from 'node:assert/strict';
import {
  currentCryptoPrimitives, TeamObstacle, teamScopeKeys, TeamSecret, TeamStore, TeamSync,
} from '../main/ets/index.ts';
import { MemoryFiles, MemorySafe } from './team-files.mjs';
import { paymentsTeam } from './team-world.mjs';

export class Phone {
  files = new MemoryFiles();
  safe = new MemorySafe();
  scope = 'self-hosted:shanque';
  /** Wednesday, 9:12 in Shanghai. */
  now = Date.UTC(2026, 11, 23, 1, 12);
  changes = 0;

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
      place: { isHosted: this.world.mode === 'hosted', accountId: this.who.id },
      store: this.store, sender: this.world.sender(this.who), signer: () => this.signer(),
      now: () => this.now, changed: () => { this.changes++; },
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

  /** The look at the request that a page takes every few seconds. */
  check() {
    return this.sync.checkRequest(this.world.teamId);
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

/** What stood in the way of something that the user asked for, or ''. */
export async function obstacleOf(work) {
  try {
    await work;
    return '';
  } catch (error) {
    assert.ok(error instanceof TeamObstacle, error);
    return error.reason;
  }
}
