// The pages about teams in Node. What they show comes from a desk over a pretend server, and `did` notes what they ask
// the rest of the app for.

import assert from 'node:assert/strict';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { computePageTitleBarInsets } from '../main/ets/state/PageTitleBarLayout.ts';
import { backSteps } from '../main/ets/state/BackSteps.ts';
import { emptySecuritySnapshot } from '../main/ets/state/SecurityLockModel.ts';
import * as instanceText from '../main/ets/yuyu/YuyuInstanceText.ts';
import * as pageText from '../main/ets/yuyu/YuyuTeamPageText.ts';
import * as leaveText from '../main/ets/yuyu/YuyuTeamLeave.ts';
import * as teamText from '../main/ets/yuyu/YuyuTeamViewText.ts';
import { teamStepText } from '../main/ets/yuyu/YuyuTeamStepText.ts';
import { projectWaitingCount } from '../main/ets/yuyu/YuyuWaitingText.ts';
import { TeamJoinFlow, teamJoinCard } from '../main/ets/yuyu/YuyuTeamJoin.ts';
import { TeamFlows } from '../main/ets/yuyu/YuyuTeamFlows.ts';
import { TeamLetInFlow } from '../main/ets/yuyu/YuyuTeamLetIn.ts';
import { TeamInviteFlow } from '../main/ets/yuyu/YuyuTeamInvite.ts';
import { TeamRevokeFlow } from '../main/ets/yuyu/YuyuTeamRevoke.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { appOf, SHANQUE } from '../../../yuyu_kit/src/test/team-app.mjs';

const MACS = [
  { id: 'macbook', name: '陈默的 MacBook Pro', platform: 'darwin', connection: 'direct', signal: 'connected' },
  { id: 'mini', name: 'Mac mini', platform: 'darwin', connection: 'offline', signal: 'offline' },
];

/** Every color goes by its name. */
const palette = new Proxy({}, { get: (_, name) => name });

export class Pages {
  did = [];
  language = 'zh-CN';
  network = 'wifi';
  account = { status: 'signedIn', busy: false, error: '', reading: { account: { id: '', name: '陈默' } } };
  timers = new Set();
  passed = 0;

  constructor(app = null) {
    this.app = app;
    const note = (name, result) => (...args) => {
      this.did.push([name, ...args].join(' '));
      return result;
    };
    const after = (run, ms, every = 0) => {
      const timer = { at: this.passed + ms, run, every };
      this.timers.add(timer);
      return timer;
    };
    const stop = (timer) => this.timers.delete(timer);
    this.parts = {
      ...kit, computePageTitleBarInsets, ...instanceText, ...teamText, ...pageText, TeamFlows, TeamInviteFlow, TeamJoinFlow, TeamLetInFlow,
      ...leaveText, emptySecuritySnapshot, TeamRevokeFlow, teamJoinCard, teamStepText, projectWaitingCount,
      takeTeamInvite: () => null, canScanQr: () => false, backSteps,
      LengthMetrics: { vp: (n) => n }, TEAM_INSTANCES: true, scaledFont: (size) => size, $r: (name) => name,
      setTimeout: after, setInterval: (run, ms) => after(run, ms, ms), clearTimeout: stop, clearInterval: stop,
      Date: class extends Date { static now = () => app?.now ?? Date.now(); },
      getAppVersionName: () => '1.2.0', accountMessage: ({ error }) => `error ${error}`, teamDesk: () => app?.desk ?? null,
      hdsMaterial: { MaterialType: {}, MaterialLevel: {} }, resolveProtectedPalette: () => palette,
      botStrings: (language) => ({ copy: language === 'zh-CN' ? '复制' : 'Copy' }),
      homeGreeting: (name) => ['早上好', name].filter(Boolean).join('，'),
      openTeam: note('open the team', 'opened'), showComputers: note('show the computers'),
      backToMyComputers: note('back to my computers', true), copyPlainText: (text, toast, copied) => {
        note('copy')(text, ...(toast ? [toast] : []));
        copied?.();
      },
      refreshAccount: note('refresh the account', Promise.resolve()), signInAccount: () => note('sign in')(),
      securityLock: { isLocked: false, lockCount: 0 },
      accountSession: { sessionGeneration: 1, state: this.account, cancel: note('cancel the sign-in') },
      instanceStore: {
        canSelectInstance: () => true, switchInstance: note('switch to', { ok: true }),
        activeInstance: () => this.instance.activeInstance, listInstances: () => this.instance.instances,
        isPersonalAllowed: () => true,
        recheckActiveCompanyServer: note('check the server', Promise.resolve()),
        policyForInstance: () => ({ clientUpgradeRequired: false, policyBlocked: false }),
      },
    };
    this.load('state/InstanceStore.ets', 'emptyInstanceSnapshot', 'managedServerName');
    this.load('pages/AccountPage.ets', 'companyAccountView', 'companySignInAgainProblem');
    this.load('components/PageTitleBar.ets');
    this.load('components/YuyuControls.ets', 'YuyuButton');
    this.load('components/AccountParts.ets', 'SignInEndsSoonLine');
    this.load('components/TeamParts.ets');
    this.load('components/CompanyServerHome.ets');
    this.load('components/TeamPauseNote.ets');
    this.load('pages/TeamStepPage.ets');
    this.load('pages/TeamHomePage.ets');
    this.load('pages/TeamPage.ets');
    this.load('theme/ProjectStrings.ets', 'projectStrings');
    this.load('theme/HomeNewSessionStrings.ets', 'homeNewSessionStrings');
    this.load('theme/Strings.ets', 'stringsFor');
    this.load('theme/SystemTabletStrings.ets', 'systemTabletStrings');
    this.load('components/ComputerPicker.ets');
    this.load('components/TabTopBar.ets');
    this.load('pages/InstanceServerPage.ets');
    const official = this.parts.emptyInstanceSnapshot();
    const record = {
      ...official.activeInstance, id: 'shanque', mode: 'self-hosted', name: '山雀内网',
      origin: 'https://yuyu.shanque.example', oidcIssuer: 'https://login.shanque.example',
    };
    this.official = { ...official, initialized: true, instances: [official.activeInstance, record] };
    this.company = {
      ...this.official, activeId: record.id, activeInstance: record, serverReachability: 'reachable',
      policy: { ...official.policy, isPrivateInstance: true },
    };
    this.instance = this.company;
  }

  /** Takes what a file declares, or only the names given, for the files that come after it. */
  load(path, ...names) {
    const declared = load(path, this.parts, this.stored);
    for (const name of names.length > 0 ? names : Object.keys(declared)) this.parts[name] = declared[name];
  }

  /** What is in the app's storage, as things are now. */
  stored = Object.defineProperties({}, Object.fromEntries(Object.entries({
    instanceState: () => this.instance, account: () => this.account, hostNetwork: () => this.network,
    teamState: () => this.app?.desk.state() ?? null,
  }).map(([name, get]) => [name, { get, enumerable: true }])));

  /** Stands for the app's store, with two computers of the user's own. */
  store = {
    textSizeIndex: 2, reduceMotion: false, chosenDeviceName: '', requestBarHeight: 0, hosts: MACS, personalHosts: [],
    selectedHostId: null, sessions: [], hostOfflineSince: {}, needs: [],
    hostById(id) { return this.hosts.find((host) => host.id === id); },
    isHostConnected(id) { return this.hostById(id).signal === 'connected'; },
    globalNeedItems() { return this.needs; },
  };

  /** What a page is given of what it declares. */
  given(page) {
    const around = {
      ...this.stored, store: this.store, palette, isDark: false, strings: { language: this.language },
      language: this.language, lang: this.language,
      getUIContext: () => ({ getHostContext: () => ({}), getPromptAction: () => ({ async openMenu() {} }) }),
      onOpenPage: this.openPage,
      onOpenHome: () => this.did.push('open the home'), onBack: () => this.did.push('back'),
    };
    const isDeclared = ([name]) => name === 'getUIContext' || Object.hasOwn(page, name);
    return Object.fromEntries(Object.entries(around).filter(isDeclared));
  }

  openPage = (page, id) => this.did.push(`open ${page} ${id}`);

  /** Lets time go by on the pages that are open. */
  pass(ms) {
    this.passed += ms;
    for (const timer of [...this.timers].filter(({ at }) => at <= this.passed)) {
      if (timer.every === 0) this.timers.delete(timer);
      timer.at += timer.every;
      timer.run();
    }
  }

  open(name, props = {}) {
    return open(this.parts[name], { ...this.given(new this.parts[name].struct()), ...props });
  }

  /** Tells a page what has changed since it was opened. */
  update(page) {
    Object.assign(page, this.given(page));
  }
}

export const labels = (page) => controls(page).map(({ label }) => label);

export function press(page, label) {
  const control = controls(page).find((one) => one.label.includes(label));
  assert.ok(control, `${label} is not among ${labels(page).join(' | ')}`);
  return control.press();
}

/** What a page says now. */
export function look(pages, page) {
  pages.update(page);
  return textOn(page);
}

/** How many rows stand for something that is still to come. */
export const loadingRows = (page) => all(page, 'TeamSkeletonRow').length;

export function has(text, ...parts) {
  for (const part of parts) assert.ok(text.includes(part), `${part} is not in: ${text}`);
}

export function hasNot(text, ...parts) {
  for (const part of parts) assert.ok(!text.includes(part), `${part} is in: ${text}`);
}

/** The app with 支付组 open the way 陈默 sees it, or 林晓, who owns the team. */
export async function openTeam(server = SHANQUE, name = 'chen', before) {
  const team = await appOf(name, server, before);
  const { app, world, who } = team;
  await app.desk.choose(server.id, world.teamId);
  const pages = new Pages(app);
  pages.instance = server.isHosted ? pages.official : pages.company;
  pages.account.reading.account = { id: who.id, name: who.name };
  return { ...team, pages };
}
