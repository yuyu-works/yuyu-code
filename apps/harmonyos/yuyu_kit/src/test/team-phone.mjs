// A phone with an account in a pretend team: its storage, and what it shows of the teams.

import { currentCryptoPrimitives, teamScopeKeys, TeamSecret, TeamStore, TeamSync } from '../main/ets/index.ts';
import { MemoryFiles, MemorySafe } from './team-files.mjs';

export class Phone {
  files = new MemoryFiles();
  safe = new MemorySafe();
  scope = 'self-hosted:shanque';
  /** Wednesday, 9:12 in Shanghai. */
  now = Date.UTC(2026, 11, 23, 1, 12);
  changes = 0;
  /** What it put off for a while, in milliseconds. That is done at once here, unless no time goes by. */
  waited = [];
  isStill = false;
  /** The team whose pages are open. */
  open = '';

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
      after: (delayMs, run) => {
        this.waited.push(delayMs);
        const timer = setImmediate(this.isStill ? () => {} : run);
        return () => clearImmediate(timer);
      },
      first: () => this.open,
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
