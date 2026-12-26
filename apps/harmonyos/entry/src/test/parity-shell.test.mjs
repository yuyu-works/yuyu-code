import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { libraryWords } from '../main/ets/yuyu/parity/YuyuLibraryText.ts';
import * as model from '../main/ets/yuyu/parity/YuyuShellModel.ts';
import { ShellNav } from '../main/ets/yuyu/parity/YuyuShellNav.ts';

const { stringsFor } = load('theme/Strings.ets');
const { LIGHT_PALETTE } = load('theme/Palette.ets', kit);
const glass = load('components/GlassParts.ets', load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }));
const dock = load('components/BottomNavDock.ets');
const path = 'yuyu/parity/Yuyu';
const ui = { palette: LIGHT_PALETTE, strings: stringsFor('zh-CN'), topInset: 17, bottomInset: 28 };
const parts = { ...glass, ...dock, ...model, ShellNav, libraryWords };

test('old positions and external tab names cannot send Usage to Computers', () => {
  for (const [index, name] of ['sessions', 'artifacts', 'routines', 'usage'].entries()) {
    const expected = index < 3 ? { tab: index } : { page: { kind: 'usage', hostId: 'b' } };
    assert.deepEqual(model.legacyTarget(index, 'b'), expected);
    assert.deepEqual(model.legacyTarget(name, 'b'), expected);
  }
  assert.deepEqual(model.legacyTarget('usage', ''), { page: { kind: 'usage', hostId: '' } });
  assert.equal(model.legacyTarget(4, 'b'), undefined);
  assert.equal(model.externalTab(3), 'sessions');
  assert.equal(model.externalTab(1), 'artifacts');
  assert.equal(model.externalTab(2), 'routines');
});

test('links and notifications keep their target and leave replies and other existing actions alone', () => {
  assert.deepEqual(model.externalPage({ kind: 'usage', hostId: 'a', agentId: 'g' }, 'b'),
    { kind: 'usage', hostId: 'a', agentId: 'g' });
  assert.deepEqual(model.externalPage({ kind: 'usage', notificationId: 7 }, 'b'), { kind: 'usage', hostId: 'b' });
  assert.deepEqual(model.externalPage({ kind: 'overview' }, 'b'), { kind: 'need' });
  for (const kind of ['session', 'artifact', 'new_session', 'bot', 'task', 'routine', 'pairing_requests',
    'notification_action', 'marketplace', 'scan_pair', 'pairing_link', 'team_unsupported']) {
    assert.equal(model.externalPage({ kind, hostId: 'a', action: 'allow' }, 'b'), undefined);
  }
  assert.deepEqual(model.searchPage('none'), { kind: 'you' });
  assert.deepEqual(model.searchPage('account'), { kind: 'youDetail', setting: 'account' });
  assert.deepEqual(model.searchPage('computers'), { kind: 'computers' });
  assert.deepEqual(model.searchPage('routines'), { kind: 'routines' });
  assert.deepEqual(model.searchPage('host', 'h'), { kind: 'computers', hostId: 'h' });
});

test('only pending work and unresolved failures mark their tab, with waiting taking precedence', () => {
  const jobs = [{ status: 'running', error: true }];
  const runs = [{ unseen: { failed: 1 } }];
  const marks = (needs, tasks = jobs, routines = runs) => model.shellMarks(needs, tasks, routines);
  assert.deepEqual(marks([]), ['', 'failed', 'failed', '']);
  assert.deepEqual(marks([{ kind: 'task' }, { kind: 'routine_run' }]), ['', 'waiting', 'waiting', '']);
  assert.deepEqual(marks([{ kind: 'session' }, { kind: 'bot_work' }], [], []), ['', '', '', '']);
  assert.deepEqual(marks([], [{ status: 'running', needsYou: true }],
    [{ activeRun: { status: 'waiting' }, unseen: { failed: 0 } }]), ['', 'waiting', 'waiting', '']);
  assert.deepEqual(marks([], [{ status: 'done', error: true }],
    [{ lastRun: { status: 'failed' }, unseen: { failed: 0 } }]), ['', '', '', '']);
});

function store() {
  return {
    hosts: [], hostsUnread: true, tasks: [], routines: [], textSizeIndex: 3, reduceMotion: true,
    requestBarHeight: 44, globalNeedItems: () => [], requests: 0, subscriptions: 0,
    onHostConnectionChange() { this.subscriptions++; return () => this.subscriptions--; },
    onHostEvent() { return () => {}; },
    refreshDevices() { this.requests++; },
  };
}

function recorder() {
  const nav = new ShellNav();
  const calls = [];
  for (const key of Object.keys(nav)) {
    assert.equal(typeof nav[key], 'function');
    nav[key] = (...args) => calls.push([key, ...args]);
  }
  return { nav, calls };
}

function press(page, label) {
  const button = all(page, 'Stack').find(node => node.accessibilityText?.[0] === label);
  assert.ok(button, label);
  button.onClick[0]();
}

test('the dock announces and clears orange and red dots without labels or counts', () => {
  const data = store();
  const { YuyuShellTabs } = load(path + 'ShellTabs.ets', parts);
  const tabs = open(YuyuShellTabs, { ...ui, store: data });
  const dots = () => all(tabs, 'Column').flatMap(node => node.backgroundColor ?? []);
  assert.deepEqual(dots(), []);
  data.tasks = [{ status: 'running', needsYou: true }];
  data.routines = [{ unseen: { failed: 2 } }];
  assert.deepEqual(dots(), [ui.palette.attDot, ui.palette.dangerStrong]);
  assert.deepEqual(all(tabs, 'Text'), []);
  tabs.strings = stringsFor('en');
  const buttons = all(tabs, 'Stack').filter(node => node.accessibilityText);
  assert.deepEqual(buttons.map(node => node.accessibilityText[0]),
    ['Home', 'Library', 'Routines', 'Computers', 'New session']);
  assert.equal(buttons[1].accessibilityDescription[0], 'Something needs you');
  assert.equal(buttons[2].accessibilityDescription[0], 'Something failed');
  data.tasks = [];
  data.routines = [];
  assert.deepEqual(dots(), []);
});

test('the four icon tabs mount once on demand, preserve their own choices across widths and reset by owner', () => {
  const data = store();
  const { nav, calls } = recorder();
  const scope = { ...parts, ...kit, accountSession: { sessionGeneration: 1 }, accountScopeKey: () => 's',
    emptyAccountComputers: () => ({ status: 'loading' }), emptyInstanceSnapshot: () => ({}),
    libraryOwner: () => 's', tabComputers: hosts => hosts, chosenComputer: () => '',
    YuyuLibraryPage() { return { layoutWeight() {} }; }, YuyuRoutinesPage() {}, YuyuComputersPage() {} };
  for (const name of ['Library', 'Routines', 'Computers']) {
    Object.assign(scope, load(path + name + 'Route.ets', scope));
  }
  Object.assign(scope, load(path + 'ShellPage.ets', scope));
  const { YuyuShellTabs } = load(path + 'ShellTabs.ets', scope);
  let homeSpace, detailDraws = 0, barDraws = 0;
  const tabs = open(YuyuShellTabs, { ...ui, store: data, nav, owner: 'first',
    navIndicatorInset: 28, home: space => { homeSpace = space; },
    requestBar: () => barDraws++, detail: () => detailDraws++ });
  assert.equal(textOn(tabs).includes('首页'), false);
  assert.equal(data.subscriptions, 0);
  assert.equal(data.requests, 0);
  assert.equal(homeSpace, dock.computeDockContentClearance(28, 44, 0, 28));
  assert.ok(barDraws > 0);
  assert.equal(detailDraws, 0);
  const choose = (name, index) => {
    press(tabs, name);
    assert.deepEqual(calls.pop(), ['selectTab', index]);
    tabs.currentTab = index;
    textOn(tabs);
  };
  choose('资料库', 1);
  const library = mountedComponent(tabs, scope.YuyuLibraryRoute);
  library.note = 'in progress';
  assert.equal(data.subscriptions, 1);
  choose('定时任务', 2);
  const routines = mountedComponent(tabs, scope.YuyuRoutinesRoute);
  routines.selected = 'a';
  assert.equal(data.requests, 0);
  choose('电脑', 3);
  const computers = mountedComponent(tabs, scope.YuyuComputersRoute);
  computers.choice = 'b';
  assert.equal(data.requests, 1);
  press(tabs, '新建会话');
  assert.deepEqual(calls.pop(), ['newSession']);
  assert.equal(tabs.currentTab, 3);
  tabs.hasDetail = true;
  tabs.isWide = true;
  textOn(tabs);
  assert.ok(detailDraws > 0);
  tabs.isWide = false;
  textOn(tabs);
  tabs.hasDetail = false;
  choose('首页', 0);
  choose('电脑', 3);
  assert.equal(mountedComponent(tabs, scope.YuyuComputersRoute), computers);
  assert.equal(computers.choice, 'b');
  assert.equal(mountedComponent(tabs, scope.YuyuLibraryRoute).note, 'in progress');
  assert.equal(mountedComponent(tabs, scope.YuyuRoutinesRoute).selected, 'a');
  assert.equal(data.subscriptions, 3);
  assert.equal(data.requests, 1);
  tabs.owner = 'second';
  assert.equal(mountedComponent(tabs, scope.YuyuLibraryRoute), undefined);
  assert.equal(mountedComponent(tabs, scope.YuyuRoutinesRoute), undefined);
  assert.equal(mountedComponent(tabs, scope.YuyuComputersRoute).choice, '');
  assert.equal(data.subscriptions, 1);
});

function render(route, events, props = {}) {
  let child;
  const scope = { ...parts };
  for (const name of ['YuyuLibraryRoute', 'YuyuSearchRoute', 'YuyuNeedRoute', 'YuyuRoutinesRoute',
    'YuyuComputersRoute', 'YuyuBotAboutRoute', 'YuyuUsageRoute', 'YuyuYouRoute',
    'UsageTabView', 'ArtifactsTabView', 'RecentlyDeletedArtifactsPage']) {
    scope[name] = args => { child = { name, args }; return { layoutWeight() {} }; };
  }
  const { YuyuShellPage } = load(path + 'ShellPage.ets', scope);
  const view = open(YuyuShellPage, { ...ui, route, store: store(), nav: events.nav,
    settings: setting => { child = { name: 'settings', args: { setting } }; }, ...props });
  textOn(view);
  return child;
}

test('each pushed route uses the expected page, including existing detail screens', () => {
  const events = recorder();
  const cases = [
    [{ kind: 'search' }, 'YuyuSearchRoute', { topInset: 17, bottomInset: 28 }],
    [{ kind: 'usage', hostId: 'b' }, 'YuyuUsageRoute', { hostId: 'b', textSizeIndex: 3 }],
    [{ kind: 'usage', hostId: 'b', agentId: 'g' }, 'UsageTabView', { originHost: 'b', originAgent: 'g' }],
    [{ kind: 'you' }, 'YuyuYouRoute', {}],
    [{ kind: 'youDetail', setting: 'security' }, 'settings', { setting: 'security' }],
    [{ kind: 'need' }, 'YuyuNeedRoute', { isWide: true, reduceMotion: true }],
    [{ kind: 'library' }, 'YuyuLibraryRoute', { allTasks: false }],
    [{ kind: 'tasks' }, 'YuyuLibraryRoute', { allTasks: true }],
    [{ kind: 'artifacts', destination: 'all' }, 'ArtifactsTabView', { bottomSpace: 28 }],
    [{ kind: 'artifacts', destination: 'trash' }, 'RecentlyDeletedArtifactsPage', {}],
    [{ kind: 'routines' }, 'YuyuRoutinesRoute', { language: 'zh-CN' }],
    [{ kind: 'computers', hostId: 'b' }, 'YuyuComputersRoute', { hostId: 'b', adding: false }],
    [{ kind: 'addComputer' }, 'YuyuComputersRoute', { adding: true }],
    [{ kind: 'botAbout', hostId: 'b', botId: 'bot' }, 'YuyuBotAboutRoute', { hostId: 'b', botId: 'bot' }],
  ];
  for (const [route, target, fields] of cases) {
    const { name, args } = render(route, events, { isWide: true, routeOwner: 'one', owner: 'one' });
    assert.equal(name, target);
    for (const [key, value] of Object.entries(fields)) assert.equal(args[key], value, key);
    assert.equal(render(route, events, { owner: 'two', routeOwner: 'one' }), undefined);
  }
  assert.equal(render({ kind: 'botAbout', hostId: 'b' }, events), undefined);
});

test('every navigation callback has a caller and carries the exact computer, row, selection and hit', () => {
  const events = recorder();
  const { nav, calls } = events;
  const page = kind => render({ kind, hostId: 'h', botId: 'b' }, events).args;
  const hit = { entryId: 'e', pos: 0, sessionId: 'h/s' };
  const art = { hostId: 'h', id: 'a' };
  const item = { id: 'plug', kind: 'plugin' };
  const example = { id: 'sample' };
  const card = { hostId: 'h', agentId: 'g' };
  const file = { name: 'usage.csv' };
  const device = { id: 'd' };
  const search = page('search');
  search.onOpenSession('h/s', 'e', 0);
  search.onOpenBotChat('h', 'b', 'chat', hit);
  search.onMarket('h');
  search.onOpenProject('h', '/project');
  search.onHostSettings('h', 'agents', 'g');
  search.onHostSettings('h', 'host', '');
  search.onOpenComputers();
  search.onOpenRoutines();
  search.onSettings('language');
  search.onCancel();
  assert.deepEqual(calls, [
    ['openSession', 'h', 'h/s', 'e', 0], ['openBotChat', 'h', 'b', 'chat', hit],
    ['openMarket', 'h', 'discover'], ['openProject', 'h', '/project'], ['openComputer', 'h', 'agents', 'g'],
    ['openPage', { kind: 'computers', hostId: 'h' }], ['openPage', { kind: 'computers' }],
    ['openPage', { kind: 'routines' }], ['openPage', { kind: 'youDetail', setting: 'language' }], ['back'],
  ]);
  const library = page('library');
  library.onOpenArtifact(art);
  library.onOpenArtifacts('trash');
  library.onOpenTasks();
  library.onTaskActions('h', 't');
  library.onMarketItem('h', item, true);
  library.onCreate();
  const routines = page('routines');
  routines.onNewRoutine('h', example);
  routines.onOpenRoutine('h', 'r');
  routines.onOpenSession('h', 'h/s');
  const start = calls.length;
  routines.onOpenSession('z', 'h/s');
  search.onOpenSession('s', 'e', 4);
  assert.equal(calls.length, start);
  const need = page('need');
  need.onOpenTeam('team', 'req');
  need.onOpenTeamMembers('team');
  need.onOpenTask('h', 't');
  need.onOpenBot('h', 'b');
  need.onOpenDetail('key', 'h');
  need.onOpenLegacy('runs');
  assert.deepEqual(calls.slice(10), [
    ['openArtifact', art], ['openPage', { kind: 'artifacts', destination: 'trash' }], ['openPage', { kind: 'tasks' }],
    ['openTask', 'h', 't', true], ['openMarket', 'h', 'installed', item, true], ['newSession'],
    ['newRoutine', 'h', example], ['openRoutine', 'h', 'r'], ['openSession', 'h', 'h/s'],
    ['openWaitingDevice', 'team', 'req'], ['openTeamMembers', 'team'], ['openTask', 'h', 't'],
    ['openBot', 'h', 'b'], ['openOverviewDetail', 'h', 'key'], ['openOverviewTools', 'runs'],
  ]);
  const at = calls.length;
  const bot = page('botAbout');
  bot.onNewChat('h', 'b');
  bot.onDispatch('h', 'b');
  bot.onOpenPanel('h', 'b', 'memory');
  bot.onOpenSettings('h', 'b', 'system', 'lifecycle');
  bot.onOpenPausedCalls('h', 'b');
  bot.onSetPaused('h', 'b', true);
  const you = page('you');
  you.onOpen('name');
  you.onAccount('signOut');
  you.onStar('h');
  you.onDismissStar();
  const usage = page('usage');
  usage.onDisplayModeChange('left');
  usage.onOpenCard(card);
  usage.onSpendReset(card);
  usage.onOpenRecords('h', 'clear');
  usage.onExport(file);
  const computers = page('computers');
  computers.onOpen('add');
  computers.onOpen('usage');
  computers.onOpen('code');
  computers.onHost('h', 'newSession');
  computers.onRequestRemove('h');
  computers.onReviewPairing('pair');
  computers.onConnect(device);
  computers.onConnectAll([device], 'owner');
  computers.onTeam('server', 'team');
  assert.deepEqual(calls.slice(at), [
    ['newBotChat', 'h', 'b'], ['dispatchBot', 'h', 'b'], ['openBotPanel', 'h', 'b', 'memory'],
    ['openBotSettings', 'h', 'b', 'system', 'lifecycle'], ['openPausedCalls', 'h', 'b'], ['setBotPaused', 'h', 'b', true],
    ['openPage', { kind: 'youDetail', setting: 'name' }], ['accountAction', 'signOut'], ['star', 'h'], ['dismissStar'],
    ['setUsageDisplay', 'left'], ['openUsageCard', card], ['confirmUsageReset', card],
    ['openUsageRecords', 'h', 'clear'], ['exportUsage', file], ['openPage', { kind: 'addComputer' }],
    ['openPage', { kind: 'usage', hostId: '' }], ['openComputersLink', 'code'], ['newSession', 'h'],
    ['confirmRemoveComputer', 'h'], ['reviewPairing', 'pair'], ['connectComputer', device],
    ['connectComputers', [device], 'owner'], ['openTeam', 'server', 'team'],
  ]);
  render({ kind: 'routines' }, events, { root: true }).args.onLeave();
  assert.deepEqual(calls.at(-1), ['selectTab', 0]);
  assert.deepEqual(new Set(calls.map(call => call[0])), new Set(Object.keys(nav)));
});
