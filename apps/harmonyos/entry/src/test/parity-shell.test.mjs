import { pendingPlanKey } from '../main/ets/state/RequestStore.ts';
import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { BackSteps } from '../main/ets/state/BackSteps.ts';
import { ownAnswers } from '../main/ets/state/HostSessions.ts';
import * as inlineMath from '../main/ets/state/InlineMathCache.ts';
import { withSessionChanges } from '../main/ets/state/SessionUpdates.ts';
import { botWorkAskedInChats } from '../main/ets/state/RequestStore.ts';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';
import { partsWords } from '../main/ets/yuyu/YuyuParityText.ts';
import { homeWaitingCount } from '../main/ets/yuyu/YuyuWaitingText.ts';
import * as team from '../main/ets/yuyu/YuyuTeamViewText.ts';
import * as needModel from '../main/ets/yuyu/parity/YuyuNeedModel.ts';
import * as needText from '../main/ets/yuyu/parity/YuyuNeedText.ts';
import { libraryWords } from '../main/ets/yuyu/parity/YuyuLibraryText.ts';
import * as model from '../main/ets/yuyu/parity/YuyuShellModel.ts';
import { ShellNav } from '../main/ets/yuyu/parity/YuyuShellNav.ts';
import { routineCardsEnabled } from '../main/ets/yuyu/parity/YuyuRoutineCards.ts';

const { stringsFor } = load('theme/Strings.ets');
const { LIGHT_PALETTE, DARK_PALETTE } = load('theme/Palette.ets', kit);
const glass = load('components/GlassParts.ets', load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }));
const dock = load('components/BottomNavDock.ets');
const path = 'yuyu/parity/Yuyu';
const ui = { palette: LIGHT_PALETTE, strings: stringsFor('zh-CN'), topInset: 17, bottomInset: 28 };
const parts = { ...kit, ...load('theme/PullColors.ets'), routineCardsEnabled, ...glass, ...dock, ...model, ShellNav, libraryWords,
  ...load('theme/SystemTabletStrings.ets'), ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }),
  scaledFont: size => size, loadStoredNumberPref: (key, fallback) => fallback, writeAppearancePref() {} };
const KeyType = { Down: 0, Up: 1 };
const KeyCode = Object.fromEntries('1 2 3 4 5 6 7 8 9 N K COMMA B LEFT_BRACKET RIGHT_BRACKET SLASH W F L J U GRAVE A DPAD_LEFT ESCAPE'
  .split(' ').map((name, i) => ['KEYCODE_' + name, i + 1]));
Object.assign(parts, load('components/AdaptiveShellLayout.ets', { ...parts, KeyCode, KeyType, MONO_FONT_FAMILY: 'mono' }));
Object.assign(parts, load(path + 'WideLayout.ets', parts));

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
    checkRoutineCopies() {},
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
  const dots = () => all(tabs, 'Column').filter(node => node.width?.[0] === 10 && node.height?.[0] === 10)
    .flatMap(node => node.backgroundColor ?? []);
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
  let shownComputer, shownRoot;
  const scope = { ...parts, ...kit, PersistentStorage: { persistProp() {} }, accountSession: { sessionGeneration: 1 }, accountScopeKey: () => 's',
    securityLock: { lockCount: 0, isLocked: false }, emptySecuritySnapshot: () => ({ locked: false }),
    emptyOwnRelayComputers: () => ({}), ComputerActions: class {},
    emptyAccountComputers: () => ({ status: 'loading' }), emptyInstanceSnapshot: () => ({}),
    libraryOwner: () => 's', tabComputers: hosts => hosts, chosenComputer: () => '',
    YuyuLibraryPage() { return { layoutWeight() {} }; }, YuyuRoutineCardsPage(props) { shownRoot = props.root; },
    YuyuComputersPage(props) { shownComputer = props.choice; } };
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
  assert.equal(shownRoot, true);
  assert.equal(routines.pageVisible, true);
  tabs.hasDetail = true;
  textOn(tabs);
  assert.equal(routines.pageVisible, false);
  tabs.hasDetail = false;
  textOn(tabs);
  assert.equal(routines.pageVisible, true);
  routines.selected = 'a';
  assert.equal(data.requests, 0);
  choose('电脑', 3);
  assert.equal(routines.pageVisible, false);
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
  assert.equal(shownComputer, 'b');
  assert.equal(mountedComponent(tabs, scope.YuyuLibraryRoute).note, 'in progress');
  assert.equal(mountedComponent(tabs, scope.YuyuRoutinesRoute).selected, 'a');
  assert.equal(data.subscriptions, 2);
  assert.equal(data.requests, 1);
  tabs.owner = 'second';
  assert.equal(mountedComponent(tabs, scope.YuyuLibraryRoute), undefined);
  assert.equal(mountedComponent(tabs, scope.YuyuRoutinesRoute), undefined);
  const fresh = mountedComponent(tabs, scope.YuyuComputersRoute);
  assert.notEqual(fresh, computers);
  assert.equal(fresh.choice, undefined); // The new owner is still waiting for the first pairing read.
  assert.equal(shownComputer, '');
  assert.equal(data.subscriptions, 1);
});

function render(route, events, props = {}) {
  let child;
  const scope = { ...parts };
  for (const name of ['YuyuLibraryRoute', 'YuyuSearchRoute', 'YuyuNeedRoute', 'YuyuRoutinesRoute',
    'YuyuComputersRoute', 'YuyuBotChatsRoute', 'YuyuBotAboutRoute', 'YuyuBotRoutinesPage', 'YuyuUsageRoute', 'YuyuYouRoute',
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
    [{ kind: 'artifacts', destination: 'all' }, 'ArtifactsTabView', { bottomSpace: 28, grouped: false, scopeHostId: null }],
    [{ kind: 'artifacts', hostId: 'b', destination: 'byProject' }, 'ArtifactsTabView', { grouped: true, scopeHostId: 'b' }],
    [{ kind: 'artifacts', hostId: 'b', destination: 'trash', project: '/p' }, 'RecentlyDeletedArtifactsPage',
      { scopeHostId: 'b', scopeProject: '/p' }],
    [{ kind: 'routines' }, 'YuyuRoutinesRoute', { language: 'zh-CN' }],
    [{ kind: 'routines', hostId: 'b' }, 'YuyuRoutinesRoute', { scopeHostId: 'b' }],
    [{ kind: 'computers', hostId: 'b' }, 'YuyuComputersRoute', { hostId: 'b', adding: false }],
    [{ kind: 'addComputer' }, 'YuyuComputersRoute', { adding: true }],
    [{ kind: 'botChats', hostId: 'a', botId: 'bot', workHostId: 'b', workPath: '/work', chatTab: 'sent' },
      'YuyuBotChatsRoute', { hostId: 'a', botId: 'bot', workHostId: 'b', workPath: '/work', initialTab: 'sent' }],
    [{ kind: 'botAbout', hostId: 'b', botId: 'bot' }, 'YuyuBotAboutRoute', { hostId: 'b', botId: 'bot' }],
    [{ kind: 'botRoutines', hostId: 'b', botId: 'bot' }, 'YuyuBotRoutinesPage', { hostId: 'b', botId: 'bot' }],
  ];
  for (const [route, target, fields] of cases) {
    const { name, args } = render(route, events, { isWide: true, routeOwner: 'one', owner: 'one' });
    assert.equal(name, target);
    for (const [key, value] of Object.entries(fields)) assert.equal(args[key], value, key);
    assert.equal(render(route, events, { owner: 'two', routeOwner: 'one' }), undefined);
  }
  assert.equal(render({ kind: 'botAbout', hostId: 'b' }, events), undefined);
  assert.equal(render({ kind: 'botRoutines', hostId: 'b' }, events), undefined);
  const about = render({ kind: 'botAbout', hostId: 'b', botId: 'bot' }, events);
  about.args.onOpenSettings('b', 'bot', 'routines', 'routines');
  assert.deepEqual(events.calls.pop(), ['openPage', { kind: 'botRoutines', hostId: 'b', botId: 'bot' }]);
  about.args.onOpenSettings('b', 'bot', 'access', 'access');
  assert.deepEqual(events.calls.pop(), ['openBotSettings', 'b', 'bot', 'access', 'access']);
  const botRoutines = render({ kind: 'botRoutines', hostId: 'b', botId: 'bot' }, events);
  botRoutines.args.onAllRoutines();
  assert.deepEqual(events.calls.pop(), ['openPage', { kind: 'routines', hostId: 'b' }]);
});

// Follow the shell's callbacks through the inline cards, including the Markdown link in a plan.
function wideOverviewControls(t, props, url) {
  const securityLock = { lockCount: 0, snapshot: () => ({ locked: false }) };
  const scope = {
    pendingPlanKey, ...parts, ...team, ...needModel, ...needText, withSessionChanges, ownAnswers, botWorkAskedInChats,
    PendingActionTracker, partsWords, homeWaitingCount, securityLock, emptySecuritySnapshot: securityLock.snapshot,
    accountSession: { sessionGeneration: 1 }, accountScopeKey: () => 'me', ANSWER_WAIT_OPACITY: 0.5,
    ...inlineMath, inlineMathStore: { ensureStorageInitialized() {} }, $r: name => name,
    ...load('theme/Typography.ets'),
    ...load('theme/Palette.ets', kit),
  };
  for (const file of ['theme/Strings', 'theme/OverviewStrings', 'theme/ProjectStrings', 'theme/RequestStrings',
    'theme/SessionStrings', 'theme/BotStrings', 'theme/BotV2Strings', 'theme/RoutineStrings', 'theme/WorkflowStrings',
    'components/RequestCopy', 'components/OverviewReviewTypes', 'components/ReviewItemTitle', 'components/MarkdownText',
    'components/RequestDock', 'components/TaskDock', 'components/RequestSheet', path + 'NeedPage', path + 'NeedRoute']) {
    Object.assign(scope, load(file + '.ets', scope));
  }
  const [request] = kit.waitingOpenRequests([{ id: 'entry', kind: 'permission', createdAt: 100, permission: {
    requestId: 'plan', title: 'Plan', summary: '', options: [], plan: { markdown: '[See prototype](' + url + ')' },
  } }]);
  const summary = { id: 'task-7', updatedAt: 123, needsYou: true, steps: [] };
  const task = { summary, needs: [{ kind: 'review', stepId: 'draft', roundId: 'round-4' }], rounds: [],
    fullRounds: [{ id: 'round-4', document: { artifactId: 'report', version: 3, title: 'Release notes' } }] };
  const common = { hostOnline: true, folder: '', projectName: '', askedAt: 100, agentIds: [] };
  const rows = [
    { ...common, id: 'ask', hostId: 'worker', hostName: 'Laptop', kind: 'session', title: 'Design',
      sessionId: 'worker/session-2', request },
    { ...common, id: 'review', hostId: 'desk', hostName: 'Desktop', kind: 'task', title: 'Review', task: summary },
  ];
  Object.assign(props.store, {
    hosts: [{ id: 'home', name: 'Home' }, ...rows.map(row => ({ id: row.hostId, name: row.hostName }))],
    selectedHostId: 'home',
    hostsUnread: false, unreadableHostIds: [], isHostConnected: () => true, hostConnectionGeneration: () => 1,
    hostPairingKey: id => id, workflowOwner: () => 'me', globalNeedItems: () => rows, pendingAsksBySession: {},
    overviewResolutionScope: id => id,
    protectNeedAnswer: () => () => {}, readingPendingAsks: () => false, availableForNeedBatch: () => false,
    agentInboxState: { ...kit.createEmptyAgentInboxState(), loadedHosts: { home: true, worker: true, desk: true } },
    openAgentInboxItems: () => [], doneAgentInboxItems: () => [], overviewDeferredAt: {}, overviewResolvedRecords: [],
    sessions: [], botSessions: [], bots: [], botRequests: [], pendingBotDeliveries: () => [], onPhoneClock: (_, at) => at,
    loadTaskView() {}, taskViewFor: (host, id) => host === 'desk' && id === summary.id ? task : undefined,
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const route = open(scope.YuyuNeedRoute, props);
  t.after(() => { route.isWide = false; textOn(route); route.aboutToDisappear(); });
  textOn(route);
  t.mock.timers.tick(kit.OPEN_PAUSE_MS);
  return controls(route);
}

test('every navigation callback has a caller and carries the exact computer, row, selection and hit', t => {
  const events = recorder();
  const { nav, calls } = events;
  const page = kind => render({ kind, hostId: 'h', botId: 'b' }, events).args;
  const hit = { entryId: 'e', pos: 0, sessionId: 'h/s' };
  const art = { hostId: 'h', id: 'a' };
  const item = { id: 'plug', kind: 'plugin' };
  const example = { id: 'sample' };
  const card = { hostId: 'h', agentId: 'g' };
  const search = page('search');
  search.onOpenSession('h/s', 'e');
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
    ['openSession', 'h', 'h/s', 'e'], ['openBotChat', 'h', 'b', 'chat', hit],
    ['openMarket', 'h', 'discover'], ['openProject', 'h', '/project'], ['openComputer', 'h', 'agents', 'g'],
    ['openPage', { kind: 'computers', hostId: 'h' }], ['openPage', { kind: 'computers' }],
    ['openPage', { kind: 'routines' }], ['openPage', { kind: 'youDetail', setting: 'language' }], ['back'],
  ]);
  const library = page('library');
  library.onOpenArtifact(art);
  library.onOpenArtifacts('trash', 'b', '/p');
  library.onOpenTasks();
  library.onTaskActions('h', 't');
  library.onMarketItem('h', item, true);
  library.onCreate();
  const routines = page('routines');
  routines.onNewRoutine('h', example);
  routines.onOpenRoutine('h', 'r');
  routines.onOpenSession('h', 'h/s');
  routines.onRunSession('h', 'h/run');
  routines.onRepair('h', '/work/app');
  const start = calls.length;
  routines.onOpenSession('z', 'h/s');
  search.onOpenSession('s', 'e');
  assert.equal(calls.length, start);
  const need = render({ kind: 'need' }, events, { isWide: true, strings: stringsFor('en') }).args;
  const url = 'yuyu://artifact/art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3/frame/prototype';
  const cards = wideOverviewControls(t, need, url);
  for (const title of ['Design', 'See prototype', 'Release notes']) {
    const button = cards.find(button => button.label.includes(title));
    assert.ok(button, title + ' missing from ' + JSON.stringify(cards.map(control => control.label)));
    button.press();
  }
  need.onOpenTeam('team', 'req');
  need.onOpenTeamMembers('team');
  need.onOpenTask('h', 't');
  need.onOpenBot('h', 'b');
  need.onOpenDetail('key', 'h');
  need.onOpenLegacy('runs');
  assert.deepEqual(calls.slice(10), [
    ['openArtifact', art], ['openPage', { kind: 'artifacts', destination: 'trash', hostId: 'b', project: '/p' }], ['openPage', { kind: 'tasks' }],
    ['openTask', 'h', 't', true], ['openMarket', 'h', 'installed', item, true], ['newSession'],
    ['newRoutine', 'h', example], ['openRoutine', 'h', 'r'], ['openSession', 'h', 'h/s'],
    ['openRoutineSession', 'h', 'h/run'], ['newSession', 'h', '/work/app'],
    ['openSession', 'worker', 'worker/session-2'], ['openArtifactLink', url, 'worker'],
    ['openTaskDocument', 'desk', 'task-7', 'report', 3, 'Release notes', 'round-4'],
    ['openWaitingDevice', 'team', 'req'], ['openTeamMembers', 'team'], ['openTask', 'h', 't'],
    ['openBot', 'h', 'b'], ['openOverviewDetail', 'h', 'key'], ['openOverviewTools', 'runs'],
  ]);
  const at = calls.length;
  const chats = page('botChats');
  chats.onNewChat('h', 'b');
  chats.onOpenSession('worker', 'worker/child');
  chats.onOpenArchived('worker', '/p');
  const bot = page('botAbout');
  bot.onOpenHub('h', 'b');
  bot.onOpenChat('h', 'b', 'parallel');
  bot.onDispatch('h', 'b');
  bot.onOpenPanel('h', 'b', 'memory');
  bot.onOpenSettings('h', 'b', 'system', 'lifecycle');
  bot.onOpenPausedCalls('h', 'b');
  const you = page('you');
  you.onOpen('account');
  const usage = page('usage');
  usage.onOpenCard(card);
  const computers = page('computers');
  computers.onOpen('add');
  computers.onOpen('usage');
  computers.onOpen('updates');
  computers.onHost('h', 'newSession');
  const recorded = { from: 1, to: 5 };
  assert.ok(computers.onReport);
  computers.onReport('h', recorded);
  computers.onTeam('server', 'team');
  assert.deepEqual(calls.slice(at), [
    ['newBotChat', 'h', 'b'], ['openSession', 'worker', 'worker/child'], ['openArchived', 'worker', '/p'],
    ['openPage', { kind: 'botChats', hostId: 'h', botId: 'b', chatTab: 'chats' }],
    ['openBotChat', 'h', 'b', 'parallel'], ['dispatchBot', 'h', 'b'], ['openBotPanel', 'h', 'b', 'memory'],
    ['openBotSettings', 'h', 'b', 'system', 'lifecycle'], ['openPausedCalls', 'h', 'b'],
    ['openPage', { kind: 'youDetail', setting: 'account' }], ['openUsageCard', card],
    ['openPage', { kind: 'addComputer' }], ['openPage', { kind: 'usage', hostId: '' }],
    ['openComputersLink', 'updates'], ['newSession', 'h'], ['openComputer', 'h', 'report', undefined, recorded],
    ['openTeam', 'server', 'team'],
  ]);
  render({ kind: 'routines' }, events, { root: true }).args.onLeave();
  assert.deepEqual(calls.at(-1), ['selectTab', 0]);
  search.onOpenArchived('h', '/project');
  assert.deepEqual(calls.at(-1), ['openArchived', 'h', '/project']);
  assert.deepEqual(new Set(calls.map(call => call[0])), new Set(Object.keys(nav)));
});

const { workbenchPanelTitle } = load('components/SessionWorkbenchSheet.ets');
const { workbenchSwarmCopy } = load('theme/WorkbenchSwarmStrings.ets');

function wideFixture(saved = new Map()) {
  const backSteps = new BackSteps();
  const { nav, calls } = recorder();
  const roots = { count: 0, active: 0 };
  const { PanelCover, BackStep } = load('components/BackStep.ets', { backSteps: {
    registerPanel() { roots.count++; roots.active++; return () => roots.active--; },
    open() { return 1; }, close() {},
  } });
  const scope = { ...parts, ...kit, ...load('theme/SystemTabletStrings.ets'), scaledFont: size => size,
    loadStoredNumberPref: (key, fallback) => saved.get(key) ?? fallback,
    writeAppearancePref: (key, value) => saved.set(key, value) };
  const steps = load('components/BackStep.ets', { backSteps });
  Object.assign(scope, load('components/Scrim.ets', steps));
  let selectPanel;
  const { SessionWorkbenchPane } = load('components/SessionWorkbenchPane.ets', {
    ...steps, workbenchSwarmCopy, workbenchPanelTitle, PAGE_TITLE_BAR_HEIGHT: 52,
    SessionWorkbenchGrid: props => { selectPanel = props.onSelectPanel; },
  });
  Object.assign(scope, load('components/AdaptiveShellLayout.ets', { ...scope, KeyCode, KeyType, MONO_FONT_FAMILY: 'mono' }));
  Object.assign(scope, load(path + 'WideLayout.ets', scope));
  const { YuyuShellTabs } = load(path + 'ShellTabs.ets', scope);
  const stack = ['session'];
  const set = fields => { page.wide = { ...page.wide, ...fields }; textOn(page); };
  const page = open(YuyuShellTabs, {
    ...ui, nav, store: store(), owner: 'me', hasDetail: true, strings: stringsFor('en'),
    wide: { width: 1366, height: 900, sidebarOpenWide: true, sidebarOpenCompact: false,
      workbenchOpen: false, canOpenWorkbench: true, fullScreen: false },
    home: () => PanelCover({ covered: false }),
    detail: () => BackStep({ over: false, route: stack.at(-1) }),
    workbench: () => SessionWorkbenchPane({ palette: ui.palette, strings: page.strings,
      store: page.store, sessionId: 'one', onCollapsePane: page.onToggleWorkbench }),
    onToggleSidebar: () => set(scope.toggleWideSidebar(page.wide)),
    onToggleWorkbench: () => set({ workbenchOpen: !page.wide.workbenchOpen }),
    onShowShortcuts: () => { page.showingShortcuts = true; },
    onDismissShortcuts: () => { page.showingShortcuts = false; },
  });
  textOn(page);
  const root = () => mountedComponent(page, PanelCover);
  const detail = () => mountedComponent(page, BackStep);
  const pane = () => mountedComponent(page, SessionWorkbenchPane);
  const slot = id => all(page, 'Column').find(node => node.id?.[0] === 'shell-' + id);
  const drag = id => all(page, 'Stack').find(node => node.id?.[0] === 'shell-resize-' + id).gesture[0].set;
  const resize = (id, offsetX) => {
    const pan = drag(id);
    pan.onActionStart[0]();
    pan.onActionUpdate[0]({ offsetX });
    pan.onActionEnd[0]();
  };
  return { page, stack, root, detail, pane, roots, resize, drag, slot, set, backSteps, calls,
    selectPanel: target => selectPanel(target) };
}

test('the list can collapse, reopen and remember a chosen width without recreating the root', () => {
  const saved = new Map();
  const f = wideFixture(saved);
  const root = f.root();
  root.scroll = 420;
  assert.equal(f.slot('root').width[0], 320);
  f.resize('root', 40);
  assert.equal(f.slot('root').width[0], 360);
  press(f.page, 'Toggle sidebar');
  assert.equal(f.slot('root').visibility[0], 'Visibility.None');
  press(f.page, 'Toggle sidebar');
  assert.equal(f.root(), root);
  assert.equal(f.root().scroll, 420);
  assert.deepEqual(f.roots, { count: 1, active: 1 });
  assert.equal(wideFixture(saved).slot('root').width[0], 360);
});

test('the third column opens, resizes from its leading edge and yields room for detail', () => {
  const f = wideFixture();
  press(f.page, 'Open Workbench');
  assert.ok(f.pane());
  assert.equal(f.slot('tools').width[0], 402);
  f.resize('tools', 42);
  assert.equal(f.slot('tools').width[0], 360);
  f.set({ width: 1100 });
  assert.ok(f.slot('detail').width[0] >= 440);
  assert.equal(f.slot('root').width[0] + f.slot('detail').width[0] + f.slot('tools').width[0], 1100);
  f.set({ width: 900 });
  assert.equal(f.slot('root').visibility[0], 'Visibility.None');
  assert.equal(f.slot('detail').width[0], 540);
  press(f.page, 'Close Workbench');
  assert.equal(f.slot('root').visibility[0], 'Visibility.Visible');
  assert.equal(f.slot('detail').width[0], 604);
});

test('desktop, artifact and terminal take the full width without discarding the visited roots', () => {
  const f = wideFixture();
  const root = f.root();
  root.scroll = 321;
  f.set({ workbenchOpen: true });
  for (const route of ['host_desktop', 'artifact_viewer', 'terminal']) {
    f.stack.push(route);
    f.set({ fullScreen: true, canOpenWorkbench: false });
    assert.equal(f.detail().route, route);
    assert.equal(f.slot('detail').width[0], 1366);
    assert.equal(f.slot('root').visibility[0], 'Visibility.None');
    assert.equal(f.slot('tools').visibility[0], 'Visibility.None');
    f.stack.pop();
    f.set({ fullScreen: false, canOpenWorkbench: true });
    assert.equal(f.slot('tools').width[0], 402);
    assert.equal(f.root(), root);
    assert.equal(f.root().scroll, 321);
    assert.deepEqual(f.roots, { count: 1, active: 1 });
  }
});

function key(name, modifiers = ['Ctrl']) {
  return { type: KeyType.Down, keyCode: KeyCode['KEYCODE_' + name],
    getModifierKeyState: names => names.every(modifier => modifiers.includes(modifier)) };
}

test('the four dock shortcuts are opt-in and never take plain request digits', () => {
  const f = wideFixture();
  const dispatch = parts.dispatchHardwareKeyShortcut;
  const actions = { onAnswerRequest: digit => f.calls.push(['answer', digit]) };
  for (let i = 1; i <= 9; ++i) {
    assert.equal(dispatch(key(i), actions), false);
    assert.equal(dispatch(key(i, []), actions), true);
    assert.deepEqual(f.calls.pop(), ['answer', i]);
  }
  actions.onSelectTab = f.page.nav.selectTab;
  for (let i = 1; i <= 4; ++i) {
    assert.equal(dispatch(key(i), actions), true);
    assert.deepEqual(f.calls.pop(), ['selectTab', i - 1]);
    assert.equal(dispatch(key(i, []), actions), true);
    assert.deepEqual(f.calls.pop(), ['answer', i]);
  }
  for (const event of [key(5), key(1, ['Alt']), key(2, ['Ctrl', 'Shift']), { ...key(1), type: KeyType.Up }]) {
    assert.equal(dispatch(event, actions), false);
  }
  assert.deepEqual(f.calls, []);
});

test('hardware keys still reach the main page actions with the new tabs', () => {
  const f = wideFixture();
  const { Index } = load('pages/Index.ets', {
    ...parts, IOS_PARITY_UI: true, backSteps: f.backSteps, securityLock: { isLocked: false },
    AppStorage: new Map(), KEYBOARD_UP_KEY: 'keyboard',
  });
  const actions = [];
  const main = Object.assign(Object.create(Index.struct.prototype), {
    security: {}, store: { activeSessionId: 'a', sessionAction: (id, action) => actions.push(action),
      globalNeedItems: () => [{}], openRequestSheet: () => actions.push('answer') },
    isSplitLayout: () => true, layoutMetrics: () => kit.resolveAdaptiveLayout(1366),
    wideWindow: () => f.page.wide, shellNav: () => f.page.nav, selectShellTab: f.page.nav.selectTab,
    teamInFrontId: () => '', topRoute: () => ({ kind: 'session', sessionId: 'a' }), nextRouteId: () => 1,
    isGated: () => false, coversVoiceInput: () => false,
    pushRoute: route => actions.push(route.kind), pushShell: route => actions.push(route.kind),
    openNewSession: () => actions.push('new'), openSettings: () => actions.push('you'),
    onBackPress: () => actions.push('back'), stepAdjacentSession: n => actions.push(n),
    triggerSessionAction: name => actions.push(name), openSessionWorkbenchTarget: panel => actions.push(panel.kind),
    sidebarOpenWide: true, showingShortcuts: false,
  });
  const send = (name, mods) => assert.equal(main.handleHardwareKeyEvent(key(name, mods)), true, name);
  for (const name of ['N', 'K', 'COMMA', 'LEFT_BRACKET', 'W', 'F', 'L', 'J', 'U', 'GRAVE']) send(name);
  for (const name of ['LEFT_BRACKET', 'RIGHT_BRACKET', 'J', 'A', 'GRAVE']) send(name, ['Ctrl', 'Shift']);
  send('DPAD_LEFT', ['Alt']);
  send('ESCAPE', []);
  send(9, []);
  assert.deepEqual(actions, ['new', 'search', 'you', 'back', 'back', 'findInSession', 'focusComposer', 'sideChat',
    'addFiles', 'terminal', -1, 1, 'outline', 'commands', 'terminal', 'back', 'cancel', 'answer']);
  send('B');
  f.set({ sidebarOpenWide: main.sidebarOpenWide });
  assert.equal(f.slot('root').visibility[0], 'Visibility.None');
  send('SLASH');
  f.page.showingShortcuts = main.showingShortcuts;
  const help = textOn(f.page);
  for (const label of ['Home', 'Library', 'Routines', 'Computers']) assert.ok(help.includes(label), label);
  assert.ok(help.includes(parts.systemTabletStrings('en').shortcutNewTerminal));
  assert.equal(f.backSteps.back(), true);
  assert.equal(f.page.showingShortcuts, false);
  assert.deepEqual(f.stack, ['session']);
  assert.deepEqual(f.roots, { count: 1, active: 1 });
});

test('legacy compact, drawer, split, full-screen and keyboard slots stay opt-in', () => {
  const seen = [];
  const page = open(parts.AdaptiveShellLayout, {
    ...ui, viewportWidth: 390, canOpenWorkbench: true,
    compactContent: () => seen.push('compact'), sidebarContent: () => seen.push('list'),
    detailContent: () => seen.push('detail'), workbenchContent: () => seen.push('tools'),
    fullScreenContent: () => seen.push('cover'),
  });
  function check(fields, slots) {
    Object.assign(page, fields);
    seen.length = 0;
    const text = textOn(page);
    assert.deepEqual(seen, [...slots, 'cover']);
    assert.equal(mountedComponent(page, parts.YuyuWideLayout), undefined);
    return text;
  }
  check({}, ['compact']);
  check({ viewportWidth: 600, sidebarOpenCompact: true }, ['detail', 'list']);
  check({ sidebarOpenCompact: false, workbenchOpen: true }, ['detail', 'tools']);
  check({ viewportWidth: 820 }, ['detail', 'tools']);
  check({ viewportWidth: 1100 }, ['list', 'detail', 'tools']);
  check({ artifactFullScreen: true }, ['detail']);
  const help = check({ showingShortcuts: true }, ['detail']);
  assert.ok(help.includes(parts.systemTabletStrings('zh-CN').shortcutsTitle));
  assert.ok(!help.includes('首页'));
});

test('folding, rotating and resizing keep one root, one stack and the same open workbench panel', () => {
  const f = wideFixture();
  f.stack.unshift('project', 'search');
  const root = f.root();
  const detail = f.detail();
  detail.draft = 'draft between rotations';
  press(f.page, 'Open Workbench');
  const pane = f.pane();
  f.selectPanel({ kind: 'terminal' });
  for (const [width, height] of [[1100, 810], [1099, 810], [820, 820], [819, 820], [600, 820],
    [599, 810], [390, 844], [390, 390], [608, 500], [933, 730], [1366, 900]]) {
    f.set({ width, height });
    assert.equal(f.root(), root);
    assert.deepEqual(f.roots, { count: 1, active: 1 });
    assert.equal(f.detail(), detail);
    assert.equal(f.detail().draft, 'draft between rotations');
    assert.equal(f.detail().route, 'session');
    assert.deepEqual(f.stack, ['project', 'search', 'session']);
    assert.equal(f.pane(), pane);
    assert.equal(f.pane().activeTarget.kind, 'terminal');
    assert.equal(f.slot('tools').visibility[0], 'Visibility.Visible');
    assert.equal(f.slot('root').visibility[0], width >= 1100 ? 'Visibility.Visible' : 'Visibility.None');
    if (width < 600) {
      assert.equal(f.slot('detail').width[0], '100%');
      assert.equal(f.slot('tools').width[0], '100%');
    }
  }
});

test('sidebar priority and system back close the presented column before leaving the session', () => {
  const f = wideFixture();
  f.set({ width: 920, workbenchOpen: true });
  press(f.page, 'Toggle sidebar');
  assert.equal(f.slot('root').visibility[0], 'Visibility.Visible');
  assert.equal(f.slot('tools').visibility[0], 'Visibility.None');
  f.set({ width: 650 });
  press(f.page, 'Toggle sidebar');
  assert.equal(f.slot('root').visibility[0], 'Visibility.Visible');
  assert.equal(f.backSteps.back(), true);
  assert.equal(f.slot('root').visibility[0], 'Visibility.None');
  press(f.page, 'Open Workbench');
  assert.ok(f.pane());
  for (const width of [650, 390]) {
    f.set({ width, workbenchOpen: true });
    assert.equal(f.backSteps.back(), true);
    assert.equal(f.pane(), undefined);
    assert.deepEqual(f.stack, ['session']);
  }
  assert.equal(f.backSteps.back(), false);
});

test('only a docked list with no selection has an empty detail and cancelled drags never persist', () => {
  const saved = new Map();
  const f = wideFixture(saved);
  f.page.hasDetail = false;
  f.set({ canOpenWorkbench: false });
  assert.ok(textOn(f.page).includes('Select a session'));
  assert.equal(f.detail(), undefined);
  press(f.page, 'New session');
  assert.deepEqual(f.calls.pop(), ['newSession']);
  press(f.page, parts.systemTabletStrings('en').shortcutsTitle);
  assert.deepEqual(f.calls, []);
  assert.equal(f.page.showingShortcuts, true);
  const help = textOn(f.page);
  assert.ok(help.includes(parts.systemTabletStrings('en').shortcutNewTerminal), help);
  assert.equal(f.backSteps.back(), true);
  assert.equal(f.page.showingShortcuts, false);
  const pan = f.drag('root');
  pan.onActionStart[0]();
  pan.onActionUpdate[0]({ offsetX: 10000 });
  assert.equal(f.slot('root').width[0], 402);
  pan.onActionCancel[0]();
  assert.equal(f.slot('root').width[0], 320);
  assert.equal(saved.size, 0);
  for (const width of [819, 390]) {
    f.set({ width });
    assert.equal(f.slot('root').width[0], '100%');
    assert.ok(!textOn(f.page).includes('Select a session'));
    assert.equal(f.slot('detail').visibility[0], 'Visibility.None');
  }
});

test('status refreshes keep a drag alive, while a narrower window only clamps the saved widths', () => {
  const saved = new Map();
  const f = wideFixture(saved);
  f.set({ workbenchOpen: true });
  f.resize('root', 60);
  const pan = f.drag('tools');
  pan.onActionStart[0]();
  pan.onActionUpdate[0]({ offsetX: 10 });
  f.set({ workbenchHasAttention: true });
  pan.onActionUpdate[0]({ offsetX: 24 });
  pan.onActionEnd[0]();
  assert.equal(f.slot('tools').width[0], 378);
  f.set({ width: 1100 });
  assert.equal(f.slot('detail').width[0], 440);
  const again = wideFixture(saved);
  again.set({ workbenchOpen: true });
  assert.equal(again.slot('root').width[0], 380);
  assert.equal(again.slot('tools').width[0], 378);
});

test('an outside tap over the request bar or dock dismisses the anchored menu first', () => {
  const backSteps = new BackSteps();
  const { YuyuShellTabs } = load(path + 'ShellTabs.ets', { ...parts, backSteps });
  const tabs = open(YuyuShellTabs, { ...ui, store: store(), requestBar() {}, home() {} });
  const shield = () => all(tabs, 'Column').find(c => c.id?.[0] === 'menu-dock-shield');
  assert.equal(shield(), undefined);
  tabs.activeMenuStep = backSteps.open(() => { tabs.activeMenuStep = 0; }, true, true);
  assert.equal(shield().height[0], tabs.contentSpace());
  shield().onClick[0]();
  assert.equal(shield(), undefined);
  assert.equal(tabs.currentTab, 0);
});

test('Home fades only inside the dock and request clearance in both themes', () => {
  const { YuyuShellTabs } = load(path + 'ShellTabs.ets', parts);
  for (const palette of [LIGHT_PALETTE, DARK_PALETTE]) {
    const data = store();
    let clearance;
    const tabs = open(YuyuShellTabs, { ...ui, palette, store: data,
      home: space => { clearance = space; }, requestBar() {} });
    for (const height of [0, 44, 72]) {
      data.requestBarHeight = height;
      const fade = all(tabs, 'Column').find(node => node.linearGradient);
      assert.equal(fade.height[0], dock.computeDockContentClearance(ui.bottomInset, height));
      assert.equal(clearance, fade.height[0]);
      assert.equal(fade.hitTestBehavior[0], 'HitTestMode.None');
      const [top, solid, bottom] = fade.linearGradient[0].colors;
      assert.deepEqual(top, [parts.withAlpha(palette.desk, 0), 0]);
      assert.equal(solid[0], palette.desk);
      assert.ok(clearance * (1 - solid[1]) >= dock.computeRequestBarBottomOffset(ui.bottomInset) + height);
      assert.deepEqual(bottom, [palette.desk, 1]);
    }
  }
});

test('Routines fades behind the dock like Home while Library and Computers end above it', () => {
  const { YuyuShellTabs } = load(path + 'ShellTabs.ets', parts);
  for (const palette of [LIGHT_PALETTE, DARK_PALETTE]) {
    const data = store();
    const tabs = open(YuyuShellTabs, { ...ui, palette, store: data, requestBar() {} });
    const fade = () => all(tabs, 'Column').find(node => node.linearGradient);
    for (const height of [0, 44, 72]) {
      data.requestBarHeight = height;
      tabs.currentTab = 0;
      const home = fade();
      tabs.currentTab = 2;
      const routines = fade();
      assert.ok(routines, 'Routines needs the dock fade');
      assert.deepEqual(routines.linearGradient, home.linearGradient);
      assert.equal(routines.height[0], dock.computeDockContentClearance(ui.bottomInset, height));
      assert.equal(routines.hitTestBehavior[0], 'HitTestMode.None');
      for (const tab of [1, 3]) {
        tabs.currentTab = tab;
        assert.equal(fade(), undefined);
      }
    }
  }
});
