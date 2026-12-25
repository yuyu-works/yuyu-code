// The pages of a team's flows without a screen: what they show, what the user taps, and what they ask of the phone.

import assert from 'node:assert/strict';
import { reply } from '../../../yuyu_kit/src/test/company-server.mjs';
import { App, SHANQUE, soon } from '../../../yuyu_kit/src/test/team-app.mjs';
import { PHONE, TeamWorld } from '../../../yuyu_kit/src/test/team-world.mjs';
import { TeamFlows } from '../main/ets/yuyu/YuyuTeamFlows.ts';

export const MODEL = 'HUAWEI Mate 70';

const RESULTS = { '': '', right: ' ok', wrong: ' no' };

/** The digits as far as they are typed. The group that takes the next one has a mark. */
function typedIn({ active, groups, hint, results, timeLeft }) {
  const boxes = groups.map((group, i) => `${i === active ? '>' : ''}${group}${RESULTS[results[i]]}`);
  return [boxes.join(' | '), hint, timeLeft];
}

/** Everything on a page from top to bottom. What cannot be tapped is in brackets. */
export function linesOf(view) {
  const { below, buttons, call, digits, entry, facts, notes, remark, rows, text, title, wait } = view;
  return [
    title, text, ...digits, ...(entry === null ? [] : typedIn(entry)),
    ...facts.flatMap(({ fingerprint, name, note, value }) => [name, value, fingerprint, note]),
    ...rows.flatMap(({ button, detail, title: name }) => [name, detail, button]), wait, remark, ...notes,
    ...buttons.map(({ isOff, label }) => (isOff ? `[${label}]` : label)), below, call.length > 0 ? `says ${call}` : '',
  ].filter((line) => line.length > 0);
}

export class Screen {
  language = 'zh-CN';
  /** What becomes of the system's question whether it is the user. */
  identity = 'yes';
  isShared = true;
  isBlocked = false;
  hasComputers = true;
  hasCamera = true;
  /** What comes of each time that the user points the camera at something. They leave it when nothing is said here. */
  scans = [];
  view = null;
  /** The steps in the order in which they came, '' where the pages closed. */
  steps = [];
  /** How often something else was to be drawn. */
  draws = 0;
  /** What the pages had the phone do. */
  did = [];
  signIn = async () => true;

  constructor(app, { name, inText, isHosted } = { name: '山雀内网', inText: '山雀内网', isHosted: false }) {
    this.app = app;
    this.flows = new TeamFlows({
      language: () => this.language, now: () => app.now, model: () => MODEL, desk: () => app.desk,
      after: (delayMs, run) => app.timers.add({ at: app.now + delayMs, run }),
      server: () => ({ name, inText, isHosted }), isBlocked: () => this.isBlocked,
      confirm: async (what) => {
        this.did.push(`confirm ${what}`);
        return this.identity;
      },
      signIn: async () => {
        this.did.push('sign in');
        return this.signIn();
      },
      share: async (text) => {
        this.did.push(`share ${text}`);
        return this.isShared;
      },
      copy: (text) => { this.did.push(`copy ${text}`); },
      canScan: () => this.hasCamera,
      scan: async () => {
        this.did.push('scan');
        return this.scans.shift() ?? { result: 'left', text: '' };
      },
      openTeam: (teamId, page) => {
        this.did.push(`open ${teamId} ${page}`.trim());
        // The app tells the pages of the other team at once.
        this.flows.update();
      },
      hasComputers: () => this.hasComputers, showComputers: () => this.did.push('computers'),
      show: (view) => {
        const id = view?.id ?? '';
        if (this.steps.at(-1) !== id) this.steps.push(id);
        this.draws++;
        this.view = view;
      },
    });
    app.told = () => this.flows.update();
  }

  /** Waits for a step, and as long as it takes for taps to count on it. '' is for no pages at all. */
  async shows(id) {
    for (let i = 0; (this.view?.id ?? '') !== id; i++) {
      assert.ok(i < 3000, `"${this.view?.id ?? ''}" shows and not "${id}": ${JSON.stringify(this.lines)}`);
      await soon();
    }
    this.app.now += 500;
    return this.lines;
  }

  /** Waits until the page says something. */
  async says(line) {
    for (let i = 0; !this.lines.includes(line); i++) {
      assert.ok(i < 3000, `"${line}" does not show: ${JSON.stringify(this.lines)}`);
      await soon();
    }
  }

  get lines() {
    return this.view === null ? [] : linesOf(this.view);
  }

  /** Taps a button, or a row by its title. */
  tap(label) {
    const { buttons, question, rows } = this.view;
    if (question !== null) {
      assert.ok([question.yes, question.no].includes(label), `"${label}" is no answer to "${question.title}"`);
      this.flows.press(label === question.yes ? 'yes' : 'no');
      return;
    }
    const target = buttons.find((button) => button.label === label && !button.isOff) ??
      rows.find(({ title }) => title === label);
    assert.ok(target, `"${label}" cannot be tapped: ${JSON.stringify(this.lines)}`);
    this.flows.press(target.act, target.id);
  }

  /** Types digits one by one. */
  type(digits) {
    for (const digit of digits) this.flows.type(digit);
  }

  /** The camera reads this the next time. */
  willScan(text) {
    this.scans.push({ result: 'read', text });
  }

  /** Lets time go by on the phone and on its server once nothing is under way, and has the page look again. */
  async passes(ms, world = this.app.worlds.get(SHANQUE.scope)) {
    await calm();
    world.time += ms;
    await this.app.pass(ms);
    await calm();
  }
}

/** Until whatever began has come to its end. */
export async function calm() {
  for (let i = 0; i < 60; i++) await soon();
}

/** The pages on a phone that `appOf` made, which has the time of its server from now on. */
export async function screenOf(app, world, language = 'zh-CN') {
  // What is still to be told would wait for as long as the clock goes back.
  await app.pass(0);
  app.now = world.time;
  return Object.assign(new Screen(app), { language });
}

const TEAMS = '/api/v1/teams';

/**
 * A second team of the same person on the server, 会员组, for the `before` of `appOf`. The phone is in that one as well,
 * or it is not.
 */
export async function membership({ app, phone, who, world }, isIn = true) {
  const other = Object.assign(await TeamWorld.start(who, { instanceId: world.instanceId }), { name: '会员组' });
  if (isIn) await phone.holds(await other.addDevice(who, other.computer, { kind: PHONE }), other.teamId);
  const listed = (one) => JSON.parse(one.route({ method: 'GET', path: TEAMS }, who).body).teams;
  world.answer = async (request, asker) => {
    const { method, path } = request;
    return path === TEAMS && method === 'GET' ? reply(200, { teams: [...listed(world), ...listed(other)] }) :
      path.includes(other.teamId) ? other.route(request, asker) : null;
  };
  app.sign = async () => ({ instanceId: world.instanceId, receiptKeys: [world.receiptKey, other.receiptKey] });
  return other;
}

/** Whoever `who` is, signed in on a phone that is not in the team of `world`. It has the time of the server. */
export async function newApp(world, who, server = SHANQUE) {
  const app = Object.assign(new App(), { now: world.time });
  app.worlds.set(server.scope, world);
  app.start();
  await app.desk.setInFront(true);
  await app.use(server, who);
  return app;
}
