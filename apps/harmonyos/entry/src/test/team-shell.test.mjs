// The main page around a team: what the team takes the place of, what opens over it, and how one gets back.

import test from 'node:test';
import assert from 'node:assert/strict';
import { all, controls } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { OFFICIAL, SHANQUE, soon, until } from '../../../yuyu_kit/src/test/team-app.mjs';
import { askToJoin, COMPUTER } from '../../../yuyu_kit/src/test/team-world.mjs';
import { ShellNav } from '../main/ets/yuyu/parity/YuyuShellNav.ts';
import { BackSteps } from '../main/ets/state/BackSteps.ts';
import { formatCount } from '../main/ets/state/CountWords.ts';
import { SettingsScroll } from '../main/ets/state/SettingsScroll.ts';
import { SystemColorMode } from '../main/ets/state/SystemColorMode.ts';
import { projectWaitingCount } from '../main/ets/yuyu/YuyuWaitingText.ts';
import { routineCardsEnabled } from '../main/ets/yuyu/parity/YuyuRoutineCards.ts';
import * as settingsTrail from '../main/ets/state/SettingsTrail.ts';
import { calm } from './team-flows.mjs';
import { has, hasNot, labels, look, openTeam, press } from './team-pages.mjs';
import { hexOf } from '../../../yuyu_kit/src/test/team-ids.mjs';
import { readTeamInvitation } from '../../../yuyu_kit/src/main/ets/index.ts';

const PHONE = { windowWidthVp: 390, windowHeightVp: 840 };
const TABLET = { windowWidthVp: 1200, windowHeightVp: 800 };
const SESSION = 'macbook/s-1';

/**
 * The app's main page on 陈默's phone or that of `name`, or on a larger screen, with 支付组 open. `before` can change
 * what there is before the page comes up.
 */
async function mainPage({ server = OFFICIAL, name = 'chen', screen = PHONE, before = () => {} } = {}) {
  const team = await openTeam(server, name);
  const { app, pages, world } = team;
  const store = {
    ...pages.store, reduceMotion: true, activeSessionId: null, activeThread: { entries: [] }, newlyPairedHostId: '',
    frontPairingRequest: null, pairing: { active: false }, requestSheetOpen: false, usage: null, usageLimitsBusy: false,
    isPastFirstRun: false,
    get showsOnboarding() { return !this.isPastFirstRun && this.hosts.length === 0; },
    finishOnboarding() { this.isPastFirstRun = true; },
    findSession: () => undefined, pickComputer(id) { this.selectedHostId = id; },
    openSession(id) { this.activeSessionId = id; }, closeSession() { this.activeSessionId = null; },
  };
  // What the page only tells the store is of no interest here.
  pages.store = new Proxy(store, { get: (known, name) => name in known ? known[name] : () => {} });
  const choose = (id, teamId) => { void app.desk.choose(id, teamId); return 'opened'; };
  Object.assign(pages.parts, {
    ShellNav, IOS_PARITY_UI: false, accountScopeKey: () => name, routineCardsEnabled, openTeam: choose, showComputers: () => choose(OFFICIAL.id, ''),
    backToMyComputers: () => { choose(OFFICIAL.id, ''); return true; },
    AppStorage: { get() {}, setOrCreate() {} }, HdsTabsController: class { changeIndex() {} applyMiniBarStyle() {} },
    notificationController: {}, updateSessionCard() {}, systemColorMode: new SystemColorMode(),
    themeStore: { attachUIContext() {}, initialize() {} }, deviceCache: () => null, botAvatarImageStore: null,
    emptySecuritySnapshot: () => ({ locked: false }), stringsFor: (language) => ({ language }), $rawfile: () => '',
    shareOwner: () => '', securityLock: { isLocked: false },
    resolvePalette: pages.parts.resolveProtectedPalette, resolveLanguage: () => pages.language,
    appUpdateStore: { checkForUpdates() {} }, $settingsSubPage: 'none', $settingsTrail: [], $settingsNotifHostId: '',
    backSteps: new BackSteps(), formatCount, ...settingsTrail, SettingsScroll, handleActiveCertVerifyBackPress: () => false,
    artifactTitles: undefined, deviceInfo: { marketName: 'Test phone' }, projectWaitingCount,
  });
  Object.assign(pages.parts.instanceStore, { activePolicy: () => pages.instance.policy, prepareUpdateCheck() {} });
  await before({ ...team, store });
  pages.load('components/ComputerPicker.ets');
  pages.load('components/TabTopBar.ets');
  pages.load('components/BottomNavDock.ets');
  pages.load('components/AdaptiveShellLayout.ets', 'AdaptiveShellLayout', 'dispatchHardwareKeyShortcut');
  pages.load('pages/TeamMainView.ets');
  pages.load('pages/Index.ets', 'Index');
  const getUIContext = () => ({ getHostContext: () => ({}), setKeyboardAvoidMode() {}, getFont: () => ({ registerFont() {} }) });
  const page = pages.open('Index', { ...screen, getUIContext });
  pages.pass(100);
  const says = () => look(pages, page).replace(/\s+/g, ' ');
  return {
    ...team, page, store, says,
    /** How many of a component are on screen. */
    count: (name) => { says(); return all(page, name).length; },
    /** Presses a row of the switcher, which stands over everything else. */
    async pick(words) {
      press(page, 'chevron-down');
      has(says(), '电脑和团队');
      controls(page).findLast(({ label }) => label.includes(words)).press();
      await soon();
    },
    isInTeam: () => { has(says(), '早上好，陈默', '这里没有需要你处理的', '成员与核准'); return true; },
    teamId: world.teamId,
  };
}

test('a team takes the place of the computers, whose tabs and search are away', async () => {
  const { page, count, says, isInTeam, pick } = await mainPage();
  assert.ok(isInTeam());
  has(says(), 'users 支付组 官方服务 chevron-down overview');
  hasNot(says(), 'search');
  // What the computers ask for stays within reach.
  assert.deepEqual([count('TeamHomePage'), count('HdsTabs'), count('RequestBar')], [1, 0, 1]);
  await pick('Mac mini');
  assert.deepEqual([count('TeamHomePage'), count('HdsTabs'), count('RequestBar')], [0, 1, 1]);
  has(says(), 'chevron-down overview search');
  assert.equal(page.store.selectedHostId, 'mini');
});

test('back closes a page of the team and never leaves the team', async () => {
  const { page, says, isInTeam } = await mainPage();
  press(page, '成员与核准');
  has(says(), '邀请、改角色、停用和移出');
  hasNot(says(), '早上好，陈默');
  assert.equal(page.onBackPress(), true);
  assert.ok(isInTeam());
  // Then the system takes over, which leaves the app and not the team.
  assert.equal(page.onBackPress(), false);
  assert.ok(isInTeam());
});

test('the bar and the home of a team lead to what is about the app, and back is the team', async () => {
  const { page, pages, count, isInTeam } = await mainPage({ server: SHANQUE });
  const opens = async (name, act, levels = 1) => {
    act();
    await soon();
    assert.equal(count(name), 1, name);
    for (let level = 0; level < levels; level++) assert.equal(page.onBackPress(), true, name);
    assert.equal(count('TeamHomePage'), 1, name);
  };
  await opens('YuyuShellPage', () => press(page, 'overview'));
  // The user's picture has no words.
  await opens('SettingsPage', () => controls(page).find(({ label }) => label === '').press());
  assert.ok(isInTeam());
  pages.instance = { ...pages.company, policy: { ...pages.company.policy, clientUpgradeRequired: true } };
  // Within the settings, updates are on the page about the app.
  await opens('SettingsPage', () => press(page, '检查更新'), 2);
  // Another certificate is told of at once, and again whenever the user wants to check it.
  pages.instance = { ...pages.company, certAlert: { recordId: 'shanque', detectedAtMs: 1 } };
  await opens('InstanceCertVerifyPage', () => {});
  assert.equal(count('InstanceCertVerifyPage'), 0);
  await opens('InstanceCertVerifyPage', () => press(page, '核对'));
});

test('the way back to the team from one of its pages opens the team, whatever is in front', async () => {
  const { app, page, says, world, chen, checkout, count, pick } = await mainPage();
  await pick('全部电脑');
  page.openTeamPage(world.teamId, 'project', checkout.project);
  has(says(), '收银台');
  await world.takeOut(checkout, chen);
  await app.desk.refresh();
  says();
  press(page, '回到支付组');
  await soon();
  assert.deepEqual([count('TeamHomePage'), count('TeamPage')], [1, 0]);
  assert.equal(page.onBackPress(), false);
});

test('a page goes once this phone may not look into its team any more, and what is over it stays', async () => {
  const { app, page, says, world, chen, count } = await mainPage();
  press(page, '成员与核准');
  page.routeExternalDeepLink({ kind: 'overview' });
  assert.equal(count('YuyuShellPage'), 1);
  await app.desk.refresh();
  says();
  assert.deepEqual(page.navStack.map(({ kind }) => kind), ['team_page', 'overview']);
  await world.remove(chen);
  await app.desk.refresh();
  assert.equal(count('YuyuShellPage'), 1);
  assert.equal(page.onBackPress(), true);
  has(says(), '你已被移出「支付组」');
});

test('in a team there is one column on every screen, also for what opens over it', async () => {
  const { page, count, isInTeam, pick } = await mainPage({ screen: TABLET });
  assert.ok(isInTeam());
  assert.deepEqual([count('HomeSessionsTab'), count('HdsTabs')], [0, 0]);
  page.openSessionInStack(SESSION);
  assert.deepEqual([count('SessionDetailPage'), count('HomeSessionsTab')], [1, 0]);
  assert.equal(page.onBackPress(), true);
  assert.ok(isInTeam());
  // The computers have their list beside what is open.
  await pick('全部电脑');
  assert.deepEqual([count('HomeSessionsTab'), count('HdsTabs')], [1, 0]);
  page.openSessionInStack(SESSION);
  assert.deepEqual([count('SessionDetailPage'), count('HomeSessionsTab')], [1, 1]);
});

test('a link to a section about computers leaves the team, and the way home from the settings does not', async () => {
  const { page, count, isInTeam } = await mainPage();
  page.openSettings();
  assert.equal(count('SettingsPage'), 1);
  page.selectSectionFromSidebar(0);
  await soon();
  assert.ok(isInTeam());
  page.routeExternalDeepLink({ kind: 'usage' });
  await soon();
  assert.equal(count('HdsTabs'), 1);
  assert.equal(page.currentTab, 3);
});

test('the inbox counts the devices that wait with everything else, wherever its button is', async () => {
  const between = { windowWidthVp: 700, windowHeightVp: 900 };
  for (const [screen, name] of [[PHONE, 'HdsTabs'], [between, 'HomeSessionsTab'], [TABLET, 'HomeSessionsTab']]) {
    let overview;
    const { app, world, chen, page, says, count, pick, store, teamId } = await mainPage({
      screen, before: ({ pages }) => { pages.parts.YuyuShellPage = (props) => { overview = props; }; },
    });
    const inbox = () => /(?<=overview)(?: \d+)?/.exec(says())[0];
    assert.equal(inbox(), '');
    const { requestId } = await askToJoin(world, chen, { kind: COMPUTER });
    await app.desk.refresh();
    assert.equal(inbox(), ' 1');
    store.needs = [{ id: 'one' }, { id: 'two' }];
    assert.equal(inbox(), ' 3');
    await pick('全部电脑');
    assert.equal(count(name), 1);
    assert.equal(inbox(), ' 3');
    // The approval opens over the inbox and leaves the underlying computer view in place.
    press(page, 'overview');
    says();
    overview.nav.openWaitingDevice(teamId, requestId);
    assert.equal(page.teamStep?.id, `device ${requestId}`);
    assert.deepEqual(page.navStack.map(({ kind }) => kind), ['overview']);
    assert.equal(page.onBackPress(), true);
    assert.deepEqual(page.navStack.map(({ kind }) => kind), ['overview']);
    // A device that somebody has seen to is told of among the members, where nothing is to be approved any more.
    overview.nav.openTeamMembers(teamId);
    assert.equal(page.teamStep, null);
    assert.deepEqual(page.navStack.map(({ kind, teamPage }) => [kind, teamPage]),
      [['overview', undefined], ['team_page', 'members']]);
    assert.equal(page.onBackPress(), true);
    assert.equal(page.onBackPress(), true);
    assert.equal(count(name), 1);
  }
});

test('whoever picks a team sees it, whatever was open beside the list of sessions', async () => {
  const { page, store, count, isInTeam, pick } = await mainPage({ screen: TABLET });
  await pick('全部电脑');
  page.openSessionInStack(SESSION);
  page.openProject('macbook', '/code');
  assert.equal(count('ProjectPage'), 1);
  await pick('支付组');
  assert.ok(isInTeam());
  // A session that nobody sees any more has to tell when it needs somebody.
  assert.equal(store.activeSessionId, null);
});

for (const [screen, name, open] of [
  [PHONE, 'a phone', (page) => page.openSessionInStack(SESSION)],
  [TABLET, 'a tablet', (page) => page.openSessionInStack(SESSION)],
  [TABLET, 'a tablet, from a notification', (page) => page.openSessionWithExternalPlan(SESSION)],
  [TABLET, 'a tablet, for a Bot', (page) => page.openBot('macbook', 'bot-1')],
]) {
  test(`what is opened at a start before the last team is there stays on the screen: ${name}`, async () => {
    const { app, chen, page, count, isInTeam } = await mainPage({
      screen,
      // Who is signed in is read first, and what is saved of the teams after that.
      before: async (given) => {
        given.app.start();
        given.app.seat = null;
        await given.app.desk.follow();
      },
    });
    const shown = name.endsWith('Bot') ? 'BotPage' : 'SessionDetailPage';
    assert.equal(count('TeamHomePage'), 0);
    open(page);
    assert.equal(count(shown), 1);
    await app.use(OFFICIAL, chen);
    await soon();
    assert.equal(count(shown), 1);
    // A phone has one page at a time, so there the team waits below.
    if (screen === PHONE) {
      page.onBackPress();
      assert.ok(isInTeam());
    }
  });
}

test('whoever is in a team is not new here, also without a computer', async () => {
  const withoutComputers = ({ store }) => { store.hosts = []; };
  const { store, count, isInTeam } = await mainPage({ before: withoutComputers });
  assert.ok(isInTeam());
  assert.deepEqual([count('WelcomeView'), store.isPastFirstRun], [0, true]);
  // Without a team the first run goes on, until one is open.
  const { app, teamId, ...fresh } = await mainPage({
    before: async (given) => {
      withoutComputers(given);
      await given.app.desk.choose(OFFICIAL.id, '');
    },
  });
  assert.deepEqual([fresh.count('WelcomeView'), fresh.store.isPastFirstRun], [1, false]);
  await app.desk.choose(OFFICIAL.id, teamId);
  assert.equal(fresh.count('WelcomeView'), 0);
  assert.ok(fresh.isInTeam());
});

test('on a company server its team is all there is, and the way back leads to the computers', async () => {
  const { pages, count, isInTeam, says } = await mainPage({ server: SHANQUE });
  assert.ok(isInTeam());
  has(says(), 'users 支付组 山雀内网 chevron-down');
  // Its team is still told of when another server is in use already.
  pages.instance = pages.official;
  assert.deepEqual([count('TeamHomePage'), count('HdsTabs')], [0, 1]);
});

test('with teams switched off the main page is as before', async () => {
  const off = ({ app, pages }) => {
    pages.app = null;
    pages.parts.TEAM_INSTANCES = false;
    app.desk.choose = () => assert.fail('There are no teams');
  };
  const phone = await mainPage({ before: off });
  assert.deepEqual([phone.count('HdsTabs'), phone.count('TabTopBar'), phone.count('RequestBar')], [1, 1, 1]);
  has(phone.says(), 'layers 全部 chevron-down overview search');
  const tablet = await mainPage({ screen: TABLET, before: off });
  assert.deepEqual([tablet.count('HomeSessionsTab'), tablet.count('HdsTabs')], [1, 0]);
});


test('a device in the team home opens approval for that request', async () => {
  const { app, world, chen, page, says } = await mainPage();
  const { requestId } = await askToJoin(world, chen, { kind: COMPUTER });
  await app.desk.refresh();
  has(says(), '你的新电脑');
  press(page, '你的新电脑');
  assert.equal(page.teamStep?.id, `device ${requestId}`);
  assert.equal(page.onBackPress(), true);
  assert.equal(page.teamStep, null);
});

test('a revoked phone starts a fresh request from the team home', async () => {
  const { app, world, device, page, says } = await mainPage();
  await world.revoke(device);
  await app.desk.refresh();
  has(says(), '这台手机被注销了');
  assert.equal(world.requests.length, 0);
  press(page, '重新核准这台手机');
  await until(() => page.teamStep?.id === 'start');
  assert.equal(world.requests.length, 1);
  assert.equal(app.team(OFFICIAL).asking.requestId, world.requests[0].requestId);
});

test('an incoming invite opens its preview and joins only after the page action', async () => {
  let pending;
  const { app, world, page, pages, says } = await mainPage({
    before: ({ pages }) => {
      pages.parts.takeTeamInvite = () => {
        const invite = pending;
        pending = null;
        return invite;
      };
    },
  });
  const token = 'A'.repeat(43);
  const invite = readTeamInvitation(`${pages.official.activeInstance.origin}/team/invite#${token}`);
  assert.ok(invite);
  const seen = [];
  const preview = {
    teamId: world.teamId, name: '邀请里的团队', inviterName: '林晓', projectCode: '',
    recovery: { isByCompany: false, fingerprint: '' }, isChecked: false, expiresAt: app.now + 60_000,
  };
  app.desk.preview = async (input) => { seen.push(['preview', input]); return preview; };
  app.desk.join = async (input, selected) => { seen.push(['join', input, selected]); return null; };
  pages.parts.accountSession.state = { status: 'signedIn', reading: { account: { id: app.desk.state().servers[0].accountId } } };
  // It may come while the app is locked, and waits for the user then.
  page.security = { locked: true };
  page.onSecurityChange();
  pending = invite;
  page.teamInviteArrival = 1;
  page.consumeTeamInvite();
  await soon();
  assert.deepEqual([page.teamStep, seen, pending], [null, [], invite]);
  page.security = { locked: false };
  page.onSecurityChange();
  await soon();
  has(says(), '邀请里的团队', '林晓');
  assert.deepEqual(seen, [['preview', invite]]);
  app.now += 500;
  press(page, '加入团队');
  await soon();
  assert.deepEqual(seen, [['preview', invite], ['join', invite, preview]]);
});

test('the revoked team home starts a fresh approval request for this phone', async () => {
  const { app, world, device, page, pages, says } = await mainPage({ server: SHANQUE });
  pages.instance = { ...pages.instance, personalAllowed: false };
  await world.revoke(device);
  await app.desk.refresh();
  assert.equal(app.team().farewell?.reason, 'revoked');
  assert.equal(app.team().asking, null);
  has(says(), '这台手机被注销了', '重新核准这台手机');
  hasNot(says(), '回到我的电脑');

  press(page, '重新核准这台手机');
  await until(() => (app.team().asking?.requestId ?? '').length > 0);

  const { requestId } = app.team().asking;
  assert.equal(world.request(requestId).accountId, pages.app.desk.state().servers[0].accountId);
  assert.ok(page.teamStep);
});

test('the devices page revokes the selected device only after confirmation', async () => {
  const verified = [];
  let routeProps;
  const { app, world, chenComputer, device, page, pages, says } = await mainPage({
    before: ({ pages }) => {
      const TeamPage = pages.parts.TeamPage;
      pages.parts.TeamPage = Object.assign((props) => {
        routeProps = props;
        return TeamPage(props);
      }, { struct: TeamPage.struct });
      pages.parts.securityLock = {
        confirmIdentity: async (title) => { verified.push(title); return 'success'; },
      };
    },
  });
  const isRevoked = ({ id }) => world.team.state.devices.get(hexOf(id)).revoked;
  has(says(), '设备与安全');
  press(page, '设备与安全');
  says();
  // The nested renderer creates a fresh child on each draw. Mount that route's props to keep row expansion.
  const devicesPage = pages.open('TeamPage', routeProps);
  press(devicesPage, 'computer 电脑');
  press(devicesPage, '注销');
  assert.equal(page.teamStep?.title, '注销这台电脑？');
  app.now += 500;
  press(page, '取消');
  assert.equal(page.teamStep, null);
  assert.deepEqual(verified, []);
  assert.equal(isRevoked(chenComputer), false);

  press(devicesPage, '注销');
  assert.equal(page.teamStep?.title, '注销这台电脑？');
  app.now += 500;
  press(page, '注销');
  await until(() => isRevoked(chenComputer) && page.teamStep === null);
  assert.equal(isRevoked(device), false);
  assert.deepEqual(verified, ['确认是你本人，再注销这台设备']);
});

test('the keys of a team that its server lacks go once the user has said so, and not behind the lock', async () => {
  const { app, world, page, says } = await mainPage({ server: SHANQUE, name: 'lin' });
  world.isMember = () => false;
  await app.desk.refresh();
  has(says(), '团队记录对不上，已经停下');
  const dialogs = [];
  page.getUIContext = () => ({ showAlertDialog: (dialog) => dialogs.push(dialog) });
  press(page, '从列表中移除');
  await calm();
  assert.deepEqual([dialogs.length, app.safe.keys.size], [1, 1]);
  // A dialog of the system stays there while the app locks.
  page.security = { locked: true };
  dialogs[0].secondaryButton.action();
  await calm();
  assert.equal(app.safe.keys.size, 1);
  page.security = { locked: false };
  // The new confirmation asks the server once more.
  press(page, '从列表中移除');
  assert.equal(dialogs.length, 2);
  const answer = Promise.withResolvers();
  app.delay = () => answer.promise;
  dialogs[1].secondaryButton.action();
  await calm();
  has(says(), '从列表中移除');
  assert.ok(!labels(page).includes('从列表中移除'));
  answer.resolve();
  await until(() => app.desk.state().servers.length === 0);
  assert.equal(app.safe.keys.size, 0);
});

test('what a team has open goes away with the lock and is back as soon as the app is open', async () => {
  const { app, world, chen, page, says } = await mainPage();
  const { requestId } = await askToJoin(world, chen, { kind: COMPUTER });
  await app.desk.refresh();
  says();
  press(page, '你的新电脑');
  assert.equal(page.teamStep?.id, `device ${requestId}`);
  // The page itself tells its pages, so they do not wait for the next look at the team.
  const lock = (locked) => {
    page.security = { locked };
    page.onSecurityChange();
  };
  lock(true);
  assert.equal(page.teamStep, null);
  lock(false);
  assert.equal(page.teamStep?.id, `device ${requestId}`);
});

test('The lock screen covers every page (28)', async () => {
  const { page, app, pages, says } = await mainPage();
  const text = `${pages.official.activeInstance.origin}/team/invite#${'A'.repeat(43)}`;
  page.openTeamInvite(null);
  has(says(), '粘贴团队邀请');
  all(page, 'TextInput').at(-1).onChange[0](text);
  page.security = { locked: true };
  page.onSecurityChange();
  assert.equal(page.teamStep, null);
  says();
  page.security = { locked: false };
  page.onSecurityChange();
  app.now += 600;
  const pressed = [];
  page.teamFlows.press = (...args) => pressed.push(args);
  press(page, '查看邀请');
  assert.deepEqual(pressed, [['preview-input', text]]);
});

test('workbench plugin actions stay with the computer that displayed the panel', async () => {
  for (const screen of [PHONE, TABLET]) {
    let panel;
    const { page, store, pick, says } = await mainPage({
      screen, before: ({ pages }) => {
        pages.parts.SessionWorkbenchSheet = pages.parts.SessionWorkbenchPane = props => { panel = props; };
      },
    });
    await pick('Mac mini');
    store.activeSummary = { hostId: 'macbook', projectPath: '/project' };
    page.openSessionInStack(SESSION);
    says();
    page.openSessionWorkbench();
    says();
    const old = panel;
    assert.equal(old?.hostId, 'macbook', String(screen.windowWidthVp));
    store.activeSummary = { hostId: 'mini', projectPath: '/project' };
    page.openSessionInStack('mini/s-1');
    says();
    if (screen === PHONE) page.openSessionWorkbench();
    says();
    assert.equal(panel.hostId, 'mini');
    const routes = page.navStack.slice();
    old.onOpenPluginSettings('board');
    old.onOpenMarketplace();
    assert.deepEqual(page.navStack, routes);
    if (screen === PHONE) assert.equal(page.phoneWorkbenchOpen, true);
    panel.onOpenPluginSettings('board');
    assert.equal(page.navStack.at(-1).hostId, 'mini');
    assert.equal(page.navStack.at(-1).pluginId, 'board');
  }
});

test('phone and tablet workbenches open this session’s plugin settings and plugin shelf', async () => {
  for (const screen of [PHONE, TABLET]) {
    let panel, settings, market;
    const { page, store, pick, says, count } = await mainPage({
      screen, before: ({ pages }) => {
        pages.parts.SessionWorkbenchSheet = pages.parts.SessionWorkbenchPane = props => { panel = props; };
        pages.parts.HostPluginsSettingsPage = props => { settings = props; };
        pages.parts.SearchMarketplace = props => { market = props; };
      },
    });
    await pick('Mac mini');
    store.activeSummary = { hostId: 'macbook', projectPath: '/project' };
    page.openSessionInStack(SESSION);
    assert.equal(count('SessionDetailPage'), 1);
    page.openSessionWorkbench();
    says();
    assert.equal(panel.hostId, 'macbook');
    panel.onOpenPluginSettings('board');
    says();
    assert.equal(page.phoneWorkbenchOpen, false);
    assert.equal(settings.hostId, 'macbook');
    assert.equal(settings.pluginId, 'board');
    settings.onBack();
    if (screen === PHONE) page.openSessionWorkbench();
    says();
    panel.onOpenMarketplace();
    says();
    assert.equal(page.phoneWorkbenchOpen, false);
    assert.deepEqual([market.hostId, market.initialSpace, market.initialCategory], ['macbook', 'discover', 'plugin']);
  }
});

test('onboarding waits for sign-in, allows another attempt and resumes only the opened link', async () => {
  let pending, attempts = 0, previews = 0;
  const { app, page, pages, store, says, who } = await mainPage({
    before: async ({ pages, store, app }) => {
      store.hosts = [];
      await app.desk.choose(OFFICIAL.id, '');
      const session = pages.parts.accountSession;
      session.state = { status: 'signedOut', reading: null };
      Object.assign(pages.parts, {
        TEAM_INSTANCES: false, canOpenTeamInvite: () => true, prepareTeamInvite: async () => {},
        finishTeamInvite() {}, takeTeamInvite() { const link = pending; pending = null; return link; },
        signInAccount: async () => {
          if (++attempts === 2) session.state = { status: 'signedIn', reading: { account: { id: who.id } } };
        },
      });
    },
  });
  assert.ok(store.showsOnboarding);
  page.openTeamInvite(null);
  assert.equal(page.teamStep, null);
  pending = readTeamInvitation(pages.official.activeInstance.origin + '/team/invite#' + 'A'.repeat(43));
  app.desk.preview = async () => {
    previews++;
    return { teamId: 'team', name: '预览', inviterName: '林晓', projectCode: '', isChecked: true,
      recovery: { isByCompany: false, fingerprint: '' }, expiresAt: app.now + 60000 };
  };
  page.teamInviteArrival = 1;
  page.consumeTeamInvite();
  assert.equal(page.teamStep?.id, 'sign-in');
  has(says(), '登录鱼鱼 Code 账号');
  for (let i = 0; i < 2; i++) {
    app.now += 600;
    page.teamFlows.press('sign-in', '');
    await calm();
    if (i === 0) assert.deepEqual([page.teamStep?.id, previews], ['sign-in', 0]);
  }
  await until(() => page.teamStep?.id === 'invite-preview');
  assert.equal(previews, 1);
  assert.equal(page.teamFlowAccountId, who.id);
});

test('a list update leaves a partly entered invitation available until the user closes it', async () => {
  const { app, page, says } = await mainPage();
  page.openTeamInvite(null);
  has(says(), '粘贴团队邀请');
  const part = 'https://example.org/team/invite#part';
  all(page, 'TextInput').at(-1).onChange[0](part);
  app.broken = () => ({ status: 426, body: '{"error":"client_upgrade_required"}' });
  await app.desk.refresh();
  page.onTeamsChanged();
  has(says(), '这个团队用到了新版功能，更新鱼鱼 Code 后再打开', '检查更新');
  assert.equal(page.teamInviteDraft, part);
  assert.ok(all(page, 'TextInput').some(input => input.maxLength?.[0] === 2048));
  page.teamFlows.goBack();
  assert.equal(page.teamInviteDraft, '');
});

test('a quick tap after Paste again keeps the invite until the page accepts it', async () => {
  const { app, page, pages, says, world } = await mainPage();
  const { code, row } = world.invitations.make();
  row.isRevoked = true;
  page.openTeamInvite(readTeamInvitation(code));
  app.now += 500;
  page.teamFlows.press('select-invite-server', OFFICIAL.id);
  await calm();
  has(says(), '找不到这条邀请');
  app.now += 500;
  press(page, '重新粘贴');
  has(says(), '粘贴团队邀请');

  const text = pages.official.activeInstance.origin + '/team/invite#' + 'A'.repeat(43);
  all(page, 'TextInput').at(-1).onChange[0](text);
  const sent = [];
  app.desk.preview = async invite => {
    sent.push(invite.link().token);
    return { teamId: world.teamId, name: '新邀请', inviterName: '林晓', projectCode: '', isChecked: true,
      recovery: { isByCompany: false, fingerprint: '' }, expiresAt: app.now + 60_000 };
  };
  // Press the same mounted button twice without restoring its input from the parent's draft.
  const submit = controls(page).find(button => button.label.includes('查看邀请'));
  app.now += 250;
  submit.press();
  assert.equal(page.teamStep.id, 'invite-entry');
  assert.deepEqual(sent, []);
  assert.equal(page.teamInviteDraft, text);
  app.now += 251;
  submit.press();
  await calm();
  assert.deepEqual(sent, ['A'.repeat(43)]);
  has(says(), '新邀请');
  assert.equal(page.teamInviteDraft, '');

  page.teamFlows.goBack();
  says();
  page.openTeamInvite(null);
  has(says(), '粘贴团队邀请');
  assert.equal(page.teamInviteDraft, '');
  app.now += 500;
  press(page, '查看邀请');
  await calm();
  assert.equal(page.teamStep.id, 'invite-entry');
  assert.equal(sent.length, 1);
});
