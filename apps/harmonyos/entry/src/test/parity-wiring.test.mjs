import * as subDraft from '../main/ets/state/SubSessionDraft.ts';
import { pendingPlanKey } from '../main/ets/state/RequestStore.ts';
import { downloadOnlyUnsupportedText, supportedFleetStrategy } from '../main/ets/yuyu/YuyuUpdateBatch.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import * as recoveryText from '../main/ets/yuyu/YuyuSessionRecoveryText.ts';
import { localizeTurnFailedTitle } from '../main/ets/yuyu/YuyuServerCopy.ts';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { targetComputerNotPairedText } from '../main/ets/yuyu/YuyuWorkflowText.ts';
import { all, controls, load, mountedComponent, mountedComponents, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { AttachmentDraft, attachmentsReady } from '../main/ets/state/AttachmentDraft.ts';
import { hasUpdatableAgents, tabComputers } from '../main/ets/yuyu/parity/YuyuComputersModel.ts';
import { yuyuInstanceCopy } from '../main/ets/yuyu/YuyuInstanceText.ts';
import { BackSteps } from '../main/ets/state/BackSteps.ts';
import { ThreadPlace } from '../main/ets/state/ThreadPlace.ts';
import * as trail from '../main/ets/state/SettingsTrail.ts';
import { noticedRequest } from '../main/ets/state/NotificationAnswers.ts';
import { libraryWords } from '../main/ets/yuyu/parity/YuyuLibraryText.ts';
import * as model from '../main/ets/yuyu/parity/YuyuShellModel.ts';
import { ShellNav } from '../main/ets/yuyu/parity/YuyuShellNav.ts';
import { routineCardsEnabled } from '../main/ets/yuyu/parity/YuyuRoutineCards.ts';
import { ownAnswers } from '../main/ets/state/HostSessions.ts';
import * as feedback from '../main/ets/state/RequestAnswerFeedback.ts';
import * as routineProtocol from '../main/ets/state/RoutineProtocol.ts';
import { yuyuRoutineText } from '../main/ets/yuyu/YuyuRoutineText.ts';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';
import { launch } from './external-arrival.mjs';

const { stringsFor } = load('theme/Strings.ets');
const { LIGHT_PALETTE, DARK_PALETTE, resolveProtectedPalette } = load('theme/Palette.ets', kit);
const glass = load('components/GlassParts.ets', load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }));
const dock = load('components/BottomNavDock.ets');
const path = 'yuyu/parity/Yuyu';
const parts = { ...kit, stringsFor, YuyuOverviewShell() {}, ...load('theme/PullColors.ets'), downloadOnlyUnsupportedText, supportedFleetStrategy, routineCardsEnabled, ...glass, ...dock, ...model, ShellNav, libraryWords,
  ...load('theme/SystemTabletStrings.ets'), ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }),
  scaledFont: size => size, loadStoredNumberPref: (key, fallback) => fallback, writeAppearancePref() {} };
const KeyType = { Down: 0, Up: 1 };
const KeyCode = Object.fromEntries('1 2 3 4 5 6 7 8 9 N K COMMA B LEFT_BRACKET RIGHT_BRACKET SLASH W F L J U GRAVE A DPAD_LEFT ESCAPE'
  .split(' ').map((name, i) => ['KEYCODE_' + name, i + 1]));
Object.assign(parts, load('components/AdaptiveShellLayout.ets', { ...parts, KeyCode, KeyType, MONO_FONT_FAMILY: 'mono' }));
Object.assign(parts, load(path + 'WideLayout.ets', parts));
// The wide layout draws details before the tab roots. Identify each instance by its own constructor.
const { YuyuShellPage } = load('yuyu/parity/YuyuShellPage.ets', parts);
const { YuyuShellPage: TabRoot } = load('yuyu/parity/YuyuShellPage.ets', parts);
const { YuyuShellTabs } = load('yuyu/parity/YuyuShellTabs.ets', { ...parts, YuyuShellPage: TabRoot });

function phone(enabled = kit.IOS_PARITY_UI, options = {}) {
  const backSteps = new BackSteps();
  const storage = new Map();
  const accountSession = { state: { status: 'signedIn' }, sessionGeneration: 1 };
  const instance = { activeId: 'first', gate: '', certAlert: null, policy: { allowPublicMarketplace: true } };
  const securityLock = { isLocked: false, nowMs: () => 1234 };
  const calls = [];
  const { page, ability } = launch({
    ...parts, ...trail, YuyuShellPage, YuyuShellTabs, TAB_TOP_BAR_HEIGHT: 54,
    IOS_PARITY_UI: enabled, TEAM_INSTANCES: true, SUBSCRIPTION_DATES: false,
    AppStorage: storage, KEYBOARD_UP_KEY: 'keyboard',
    backSteps, accountSession, securityLock, accountScopeKey: () => 'account',
    teamOverviewRows: () => [], showComputers() {}, emptyInstanceSnapshot: () => instance, ...options,
  });
  const { store } = page;
  Object.assign(store, {
    hosts: [{ id: 'a' }, { id: 'b' }], hostById: id => store.hosts.find(h => h.id === id),
    selectedHostId: 'a', activeSessionId: null, pairing: { active: false }, newlyPairedHostId: '',
    frontPairingRequest: null, pairingReviews: [], requestSheetOpen: false, sessionCardHosts: () => store.hosts,
    sessions: [], tasks: [], routines: [], globalNeedItems: () => [], requestsCameUp() {},
    requestBarHeight: 0, overviewReadyCount: () => 0, isHostConnected: () => true,
    closeSession() { store.activeSessionId = null; },
    openSession(id) { store.activeSessionId = id; }, findSession() {},
    closeRequestSheet() { store.requestSheetOpen = false; },
    pickComputer(id) { store.selectedHostId = id; calls.push(['pick', id]); },
    showArtifactLibrary(on) { calls.push(['artifacts', on]); },
  });
  Object.assign(page, {
    account: accountSession.state, linkHostsReady: true, hostForeground: true,
    tabsController: { changeIndex: id => calls.push(['tab', id]) },
    viewportWidth: 390, viewportHeight: 900,
    strings: () => stringsFor('en'), palette: () => LIGHT_PALETTE, isDark: () => false,
    overviewCount: () => 0, teamInFrontId: () => '', SplitEmptyDetailState() {},
  });
  page.syncShellOwner();
  const link = value => {
    page.pendingDeepLink = JSON.stringify({ link: value });
    page.consumeDeepLink();
  };
  const shortcut = yuyuShortcut => {
    ability.onNewWant({ parameters: { yuyuShortcut } });
    page.consumeDeepLink();
  };
  return { page, calls, store, storage, accountSession, instance, securityLock, backSteps, link, shortcut };
}

function coldPhone(t, options = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const instanceStore = { activePolicy: () => ({}) };
  const { page, store, instance, shortcut } = phone(true, { instanceStore, resolveProtectedPalette, ...options });
  const read = Promise.withResolvers();
  Object.assign(store, {
    hosts: [], selectedHostId: null, hostsUnread: false, subagentListSessionId: '',
    restoreHosts: () => read.promise, finishOnboarding() { this.showsOnboarding = false; },
    onHostEvent: () => () => {}, closeConnections() {},
  });
  delete page.applyDemoLaunch; // Exercise Index's real demo startup instead of the external link stub.
  page.linkHostsReady = false;
  return { page, store, read, instance, instanceStore, shortcut };
}

test('a cold demo mounts Home and its dock from the detached store without reading paired computers', t => {
  let home;
  const { page, store } = coldPhone(t, {
    AppStore: class {
      loadDemoHosts() { Object.assign(this, store, { hosts: [{ id: 'demo' }] }); }
    },
    HomeSessionsTab(props) { home = props; },
  });
  const restore = t.mock.method(store, 'restoreHosts');
  page.demoLaunchJson = JSON.stringify({ enabled: true, seq: 1 });
  page.splashActive = true;
  page.aboutToAppear();
  assert.equal(restore.mock.callCount(), 0);
  assert.notEqual(page.store, store);
  assert.equal(page.store.demoOnly, true);
  assert.equal(page.splashActive, false);
  assert.ok(mountedComponent(page, YuyuShellTabs));
  assert.equal(home.store, page.store);
  assert.equal(home.store.hosts[0].id, 'demo');
});

test('a cold classic demo keeps shortcuts pending without a real computer read', t => {
  const { page, store, shortcut } = coldPhone(t, {
    IOS_PARITY_UI: false,
    AppStore: class {
      loadDemoHosts() { Object.assign(this, store, { hosts: [{ id: 'demo' }] }); }
    },
  });
  page.demoLaunchJson = JSON.stringify({ enabled: true, seq: 1 });
  page.aboutToAppear();
  assert.equal(page.store.demoOnly, true);
  shortcut('overview');
  assert.equal(page.topRoute(), undefined);
  assert.equal(JSON.parse(page.pendingDeepLink).link.kind, 'overview');
});

test('routine pauses open the sending computer’s list in the current shell', () => {
  const { page, store, link } = phone(true);
  link(kit.parseExternalDeepLink(kit.buildNotificationDeepLinkUri({ kind: 'routine', hostId: 'b' })));
  assert.deepEqual(page.topRoute().parity, { kind: 'routines', hostId: 'b' });
  assert.equal(store.selectedHostId, 'a');
});

test('an ended workflow notifies unless its page is in front', t => {
  const told = [];
  const { page, store } = coldPhone(t, {
    resolveLanguage: () => 'en', notificationController: { publishTurnEvent: input => told.push(input.taskId) },
  });
  page.aboutToAppear();
  const ended = (foreground, hostId = 'a') => {
    told.length = 0;
    store.onTurnCompleted({ hostId, hostName: 'Mac', sessionId: '', taskId: 't1', sessionTitle: 'Done', summaryText: '', isError: false },
      foreground, null);
    return told.join();
  };
  assert.equal(ended(true), 't1');
  page.navStack = [{ id: 1, kind: 'task_detail', hostId: 'a', taskId: 't1' }];
  assert.equal(ended(true), '');
  assert.equal(ended(false), 't1');
  assert.equal(ended(true, 'b'), 't1', 'the same id on another computer');
  page.navStack = [...page.navStack, { id: 2, kind: 'session', hostId: 'a' }];
  assert.equal(ended(true), 't1');
});

test('a rejected computer read shows Home with the pairing recovery action', async t => {
  let home;
  const { page, store } = coldPhone(t, { HomeSessionsTab(props) { home = props; } });
  store.restoreHosts = async () => { throw new Error('storage unavailable'); };
  page.shellReady = true;
  await page.restoreHostsForLinks();
  assert.ok(mountedComponent(page, YuyuShellTabs));
  assert.equal(home.store.hostsUnread, true);
  home.onRepairPairing();
  assert.equal(page.topRoute().computerPanel, 'damaged');
});

test('a stalled computer read keeps the dark backdrop briefly and then allows recovery', async t => {
  const { page, store } = coldPhone(t);
  page.palette = () => DARK_PALETTE;
  page.isDark = () => true;
  page.aboutToAppear();
  t.mock.timers.tick(100);
  assert.equal(mountedComponent(page, YuyuShellTabs), undefined);
  assert.ok(all(page, 'Column').some(node => node.backgroundColor?.[0] === DARK_PALETTE.app));
  t.mock.timers.tick(5000);
  await settle();
  assert.ok(mountedComponent(page, YuyuShellTabs));
  assert.equal(store.hostsUnread, true);
});

test('switching to a private server while starting uses only its computer read', async t => {
  const { page, store, instance, instanceStore } = coldPhone(t);
  page.aboutToAppear();
  t.mock.timers.tick(100);
  instance.activeId = 'private';
  instanceStore.activePolicy = () => ({ isPrivateInstance: true });
  store.handleInstanceSwitched = async () => {};
  instanceStore.onInstanceSwitched();
  page.onInstanceStateChanged();
  await settle();
  assert.ok(mountedComponent(page, YuyuShellTabs));
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(store.hostsUnread, false);
});

test('a locked cold start restores Home behind the lock and reveals it on unlock', async t => {
  const { page, read } = coldPhone(t);
  page.security.locked = true;
  page.aboutToAppear();
  read.resolve();
  await settle();
  t.mock.timers.tick(100);
  assert.equal(all(page, 'AppLockOverlay').length, 1);
  page.security.locked = false;
  page.onSecurityChange();
  assert.equal(all(page, 'AppLockOverlay').length, 0);
  assert.equal(all(page, 'HomeSessionsTab').length, 1);
});

test('the first welcome screen is independent of the computer read and leads to Home', async t => {
  const { page, store, read } = coldPhone(t);
  store.showsOnboarding = true;
  page.aboutToAppear();
  assert.equal(all(page, 'WelcomeView').length, 1);
  read.resolve();
  await settle();
  t.mock.timers.tick(100);
  assert.equal(all(page, 'WelcomeView').length, 1);
  store.finishOnboarding();
  assert.equal(all(page, 'HomeSessionsTab').length, 1);
});

test('the desktop locks before new page actions are consumed, leaving legacy routes alone', () => {
  for (const enabled of [false, true]) {
    const { page, store } = phone(enabled);
    const route = { id: 1, kind: 'session' };
    page.navStack = [route];
    page.security.locked = true;
    const calls = [];
    store.setDesktopLocked = locked => calls.push([locked, route.initialConsumed]);
    page.onSecurityChange();
    assert.deepEqual(calls, [[true, undefined]]);
    assert.equal(route.initialConsumed, enabled ? true : undefined);
  }
});

test('every route and settings page names its status bar ground in both palettes', () => {
  const routes = {
    app: ['project_panel', 'terminal', 'artifact_viewer', 'session', 'subSessions', 'newSubSession', 'bots_list',
      'bot_chat', 'archived', 'worktreeSettings', 'host_desktop', 'host_agent_limits',
      'host_artifacts_permissions', 'host_device_list', 'host_device_session', 'host_devices', 'create', 'search'],
    desk: ['host_view', 'parity', 'project', 'noProject', 'bot', 'bot_hub', 'bot_panel', 'bot_work_record', 'bot_settings',
      'bot_channel_entry', 'bot_webhook', 'new_bot', 'routine_detail', 'new_routine', 'task_detail', 'task_document',
      'workflow_library', 'workflow_detail', 'hosts', 'host_storage', 'host_import_sessions', 'host_files',
      'host_load', 'host_diagnostics', 'host_report', 'host_computer_use', 'host_updates', 'host_memory', 'host_roles',
      'host_agents', 'host_agent_detail', 'host_harnesses', 'host_general', 'host_sessions', 'host_sharing', 'host_plugins',
      'host_notifications', 'host_providers', 'host_ssh', 'host_sync', 'host_remote_access', 'mcp_server',
      'marketplace_plugin', 'settings', 'overview', 'market', 'team_page'],
  };
  const shell = {
    app: ['artifacts'],
    desk: ['search', 'usage', 'you', 'youDetail', 'overview', 'need', 'library', 'tasks', 'routines', 'botChats', 'botAbout',
      'botRoutines', 'computers', 'addComputer'],
  };
  const settings = {
    app: ['themeLibrary'],
    desk: ['none', 'account', 'server', 'certVerify', 'appearance', 'language', 'about', 'storage', 'help', 'connection',
      'security', 'input', 'voice', 'whatsNew', 'notificationSounds', 'licenses', 'notifications', 'hostNotifications',
      'appIcon', 'report'],
  };

  // A new page needs a deliberate choice here, even when it uses the default ground.
  function covers(file, declaration, groups) {
    const text = readFileSync(new URL(`../main/ets/${file}`, import.meta.url), 'utf8');
    const union = text.match(declaration)[1];
    const kinds = Array.from(union.matchAll(/['"]([^'"]+)['"]/g), match => match[1]);
    assert.deepEqual([...groups.app, ...groups.desk].sort(), kinds.sort(), file);
  }
  covers('pages/Index.ets', /type NavRouteKind\s*=([^;]+);/, routes);
  covers('yuyu/parity/YuyuShellNav.ts', /interface ParityRoute\s*\{\s*kind:([^;]+);/, shell);
  covers('pages/SettingsPage.ets', /type YouSubPage\s*=([^;]+);/, settings);

  for (const palette of [LIGHT_PALETTE, DARK_PALETTE]) {
    const { page } = phone(true);
    page.palette = () => palette;
    for (const ground of ['app', 'desk']) {
      page.settingsSubPage = 'none';
      for (const kind of routes[ground]) {
        page.navStack = [{ id: 1, kind }];
        assert.equal(page.statusBarBackground(), palette[ground], kind);
      }
      for (const kind of shell[ground]) {
        page.navStack = [{ id: 1, kind: 'parity', parity: { kind } }];
        assert.equal(page.statusBarBackground(), palette[ground], kind);
      }
      for (const setting of settings[ground]) {
        page.settingsSubPage = setting;
        page.navStack = [{ id: 1, kind: 'settings', parity: { kind: 'youDetail', setting } }];
        assert.equal(page.statusBarBackground(), palette[ground], setting);
      }
    }
    page.navStack = [{ id: 1, kind: 'task_detail' }];
    page.showsLostSource = true;
    assert.equal(page.statusBarBackground(), palette.app);
  }
});

test('the status bar follows the visible page in both palettes and widths', () => {
  for (const palette of [LIGHT_PALETTE, DARK_PALETTE]) {
    for (const width of [390, 1366]) {
      const { page, store } = phone(true);
      page.viewportWidth = width;
      page.palette = () => palette;
      for (const tab of [0, 1, 2, 3]) {
        page.currentTab = tab;
        assert.equal(page.statusBarBackground(), palette.desk);
      }
      page.currentTab = 0;
      for (const kind of ['you', 'need', 'search', 'usage']) {
        page.pushShell({ kind });
        assert.equal(page.statusBarBackground(), palette.desk, kind);
        page.popRoute();
      }
      for (const kind of ['project', 'noProject', 'host_sessions']) {
        page.navStack = [{ id: 1, kind, hostId: 'a', projectPath: '/work/demo' }];
        assert.equal(page.statusBarBackground(), palette.desk, kind);
        // The lists of one computer still are the classic page.
        page.navStack = [{ id: 1, kind, hostId: 'a', computerList: 'saved' }];
        assert.equal(page.statusBarBackground(), palette.app, kind);
      }
      store.activeSessionId = 'a/s';
      page.navStack = [{ id: 1, kind: 'session', sessionId: 'a/s' }];
      assert.equal(page.statusBarBackground(), palette.app);
      page.pushShell({ kind: 'search' });
      assert.equal(page.statusBarBackground(), palette.desk);
      page.popRoute();
      assert.equal(page.statusBarBackground(), palette.app);
      page.navStack = [];
      assert.equal(page.currentTab, 1);
      assert.equal(page.statusBarBackground(), palette.desk);
      page.currentTab = 0;
      if (width === 1366) assert.equal(page.statusBarBackground(), palette.app);
      store.activeSessionId = null;
      page.security.locked = true;
      assert.equal(page.statusBarBackground(), palette.app);
      page.security.locked = false;
      store.showsOnboarding = true;
      assert.equal(page.statusBarBackground(), palette.app);
      store.showsOnboarding = false;
      page.navStack = [{ id: 3, kind: 'host_desktop' }];
      assert.equal(page.statusBarBackground(), palette.app);
    }
    const classic = phone(false).page;
    classic.palette = () => palette;
    assert.equal(classic.statusBarBackground(), palette.app);
    classic.navStack = [{ id: 1, kind: 'project', hostId: 'a', projectPath: '/work/demo' }];
    assert.equal(classic.statusBarBackground(), palette.app);
    classic.navStack = [{ id: 1, kind: 'task_detail' }];
    assert.equal(classic.statusBarBackground(), palette.desk);
  }
});

test('the frame owns the top inset for both creation forms in compact and split layouts', () => {
  for (const width of [390, 1366]) {
    const insets = [];
    const { page } = phone(true, {
      NewSessionPage: props => insets.push(['create', props.topInset]),
      NewSubSessionPage: props => insets.push(['child', props.topInset]),
    });
    page.viewportWidth = width;
    page.topInset = 42;
    for (const kind of ['create', 'newSubSession']) {
      page.navStack = [{ id: 1, kind, sessionId: 'a/s' }];
      page.build = () => page.ShellLayout();
      textOn(page);
    }
    assert.deepEqual(insets, [['create', 0], ['child', 0]]);
  }
});

test('off keeps all legacy tabs, split session selection, settings, links and notifications', async () => {
  const { page, calls, store, shortcut, link } = phone(false);
  assert.equal(page.shellOwner, '');
  page.build = () => page.ShellLayout();
  page.OldLayout = () => calls.push('old');
  assert.equal(mountedComponent(page, YuyuShellTabs), undefined);
  assert.deepEqual(calls.splice(0), ['old']);
  for (const [i, name] of ['sessions', 'artifacts', 'routines', 'usage'].entries()) {
    page.switchToTab(i);
    assert.equal(page.currentExternalTab(), name);
    assert.deepEqual(calls.splice(0), [['artifacts', i === 1], ['tab', i]]);
  }
  page.openSettings();
  assert.equal(page.topRoute().kind, 'settings');
  page.popRoute();
  page.openHosts();
  assert.equal(page.topRoute().kind, 'hosts');
  page.popRoute();
  page.viewportWidth = 1366;
  page.openSessionInStack('b/s');
  assert.equal(store.activeSessionId, 'b/s');
  assert.equal(page.topRoute(), undefined);
  page.viewportWidth = 390;
  link({ kind: 'usage', hostId: 'b' });
  assert.equal(store.selectedHostId, 'b');
  assert.equal(page.currentTab, 3);
  shortcut('overview');
  assert.equal(page.topRoute().kind, 'overview');
  assert.equal(page.topRoute().parity, undefined);
  page.popRoute();
  await page.handleNoticePress({ sessionId: '' });
  assert.equal(page.topRoute().kind, 'overview');
  assert.equal(page.topRoute().parity.kind, 'need');
});

test('the default layout binds the four dock buttons to one Index and keeps roots and nested results across width changes', () => {
  const { page, calls, backSteps } = phone();
  page.build = () => page.ShellLayout();
  page.linkHostsReady = false;
  assert.equal(mountedComponent(page, YuyuShellTabs), undefined);
  page.linkHostsReady = true;
  const tabs = mountedComponent(page, YuyuShellTabs);
  const labels = ['Home', page.strings().navOverview, libraryWords('en').title, page.strings().navHosts];
  for (const [id, label] of labels.entries()) {
    const button = all(page, 'Stack').find(node => node.accessibilityText?.[0] === label);
    assert.ok(button, label);
    button.onClick[0]();
    assert.equal(page.currentTab, id);
    assert.equal(backSteps.tab, id);
    assert.equal(page.topRoute(), undefined);
  }
  assert.deepEqual(calls, []);
  assert.equal(page.currentExternalTab(), 'sessions');
  textOn(page);
  assert.deepEqual(tabs.visited, [0, 1, 2, 3]);
  const firstRoot = mountedComponent(page, TabRoot);
  const frame = mountedComponent(page, parts.YuyuWideLayout);
  assert.ok(frame);
  tabs.nav.openPage({ kind: 'search' });
  const search = page.topRoute();
  page.shellNav(search.id).openPage({ kind: 'routines' });
  const detail = page.topRoute();
  for (const wide of [false, true, false]) {
    page.viewportWidth = wide ? 1366 : 390;
    textOn(page);
    assert.equal(mountedComponent(page, YuyuShellTabs), tabs);
    assert.equal(mountedComponent(page, TabRoot), firstRoot);
    assert.equal(mountedComponent(page, YuyuShellPage).pageVisible, false);
    assert.equal(mountedComponent(page, parts.YuyuWideLayout), frame);
    assert.equal(tabs.split(), wide);
    assert.equal(tabs.hasDetail, true);
    assert.deepEqual(page.shellDetails(), [search, detail]);
    assert.equal(all(page, 'HomeSessionsTab').length, 1);
  }
  assert.equal(page.onBackPress(), true);
  assert.equal(page.topRoute(), search);
  assert.equal(mountedComponent(page, YuyuShellPage).pageVisible, true);
  assert.equal(page.onBackPress(), true);
  assert.equal(page.currentTab, 3);
  assert.equal(page.topRoute(), undefined);
  assert.equal(mountedComponent(page, YuyuShellPage), undefined);
  assert.equal(mountedComponent(page, TabRoot), firstRoot);
});

function key(name, modifiers = ['Ctrl']) {
  return { type: KeyType.Down, keyCode: KeyCode['KEYCODE_' + name],
    getModifierKeyState: names => names.every(modifier => modifiers.includes(modifier)) };
}

test('Index only switches dock tabs with Ctrl+1 to Ctrl+4 when the shell can accept navigation', () => {
  const legacy = phone(false).page;
  const { page, backSteps } = phone();
  for (let digit = 1; digit <= 4; ++digit) {
    assert.equal(legacy.handleHardwareKeyEvent(key(digit)), false);
    page.sidebarOpenCompact = true;
    assert.equal(page.handleHardwareKeyEvent(key(digit)), true);
    assert.equal(page.currentTab, digit - 1);
    assert.equal(backSteps.tab, digit - 1);
    assert.equal(page.sidebarOpenCompact, false);
  }
  for (const block of [{ linkHostsReady: false }, { security: { locked: true } }, { demoParts: true },
    { teamInFrontId: () => 'team' }, { showingShortcuts: true }, { isGated: () => true }]) {
    const blocked = Object.assign(phone().page, block);
    assert.equal(blocked.handleHardwareKeyEvent(key(2)), false);
    assert.equal(blocked.currentTab, 0);
  }
  for (const kind of ['terminal', 'host_desktop', 'artifact_viewer']) {
    page.pushRoute({ id: page.nextRouteId(), kind, hostId: 'a' });
    assert.equal(page.wideWindow().fullScreen, true);
    assert.equal(page.handleHardwareKeyEvent(key(1)), false);
    assert.equal(page.topRoute().kind, kind);
    page.popRoute();
  }
});

test('Library shortcuts run before focused content can consume tab changes or help', () => {
  const { page, store, backSteps, securityLock } = phone();
  page.build = () => page.ShellLayout();
  const beforeContent = () => all(page, 'Stack').find(node => node.onKeyPreIme)?.onKeyPreIme[0];
  for (const width of [390, 749]) {
    page.viewportWidth = width;
    for (const next of [2, 4, 1, 'SLASH']) {
      assert.equal(page.handleHardwareKeyEvent(key(3)), true);
      assert.equal(page.currentTab, 2);
      const send = beforeContent();
      assert.equal(typeof send, 'function');
      for (const event of [key(1, []), key(1, ['Ctrl', 'Shift']), key('K'), key('ESCAPE', []),
        { ...key(4), type: KeyType.Up }]) assert.equal(send(event), false);
      assert.equal(send(key(next)), true);
      if (next === 'SLASH') {
        assert.equal(page.showingShortcuts, true);
        assert.equal(beforeContent()(key(1)), false);
        mountedComponent(page, parts.KeyboardShortcutsSheet).onDismiss();
      } else {
        assert.equal(page.currentTab, next - 1);
        assert.equal(backSteps.tab, next - 1);
        assert.equal(beforeContent()(key(3)), false);
      }
    }
  }
  const send = beforeContent();
  for (const [target, field] of [[page.security, 'locked'], [securityLock, 'isLocked'], [store, 'requestSheetOpen']]) {
    target[field] = true;
    assert.equal(send(key(3)), false);
    assert.equal(send(key('SLASH')), false);
    target[field] = false;
  }
  const overlay = backSteps.open(() => {}, true, true);
  assert.equal(send(key(3)), false);
  backSteps.close(overlay);
  page.pushShell({ kind: 'search' });
  assert.equal(send(key(1)), false);
  assert.equal(page.currentTab, 2);
  assert.equal(page.showingShortcuts, false);
});

test('Index renders the same workbench from phone to tablet, then shows help and selects Computers', () => {
  let detail;
  const { page, store } = phone(true, { SessionDetailPage(props) { detail = props; } });
  store.activeThread = { entries: [] };
  page.build = () => page.ShellLayout();
  page.openSessionInStack('a/s');
  textOn(page);
  detail.onOpenSwarm();
  for (const width of [390, 700, 1366]) {
    page.viewportWidth = width;
    assert.equal(all(page, 'SessionWorkbenchPane').length, 1);
    const tools = all(page, 'Column').find(column => column.id?.[0] === 'shell-tools');
    assert.equal(tools.visibility[0], 'Visibility.Visible');
    assert.equal(detail.swarmPanelOpen, true);
  }
  assert.equal(page.handleHardwareKeyEvent(key('SLASH')), true);
  const help = mountedComponent(page, parts.KeyboardShortcutsSheet);
  assert.deepEqual(help.tabLabels, ['Home', 'Overview', 'Library', 'Computers']);
  assert.ok(textOn(page).includes(parts.systemTabletStrings('en').shortcutNewTerminal));
  assert.equal(page.handleHardwareKeyEvent(key(4)), false);
  help.onDismiss();
  assert.equal(mountedComponent(page, parts.KeyboardShortcutsSheet), undefined);
  assert.equal(page.handleHardwareKeyEvent(key(4)), true);
  const computers = mountedComponent(page, TabRoot);
  assert.equal(computers.route.kind, 'computers');
  assert.equal(computers.pageVisible, true);
  assert.equal(all(page, 'SessionWorkbenchPane').length, 0);
});

test('Index keeps the docked workbench on a session action and dismisses the floating one', () => {
  let pane;
  const { page, store } = phone(true, { SessionWorkbenchPane: props => { pane = props; } });
  store.activeThread = { entries: [] };
  page.openSessionInStack('a/s');
  page.build = () => page.SplitWorkbenchSlot();
  for (const width of [1366, 820, 819, 390]) {
    page.viewportWidth = width;
    page.openSessionWorkbenchTarget({ kind: 'swarm' });
    textOn(page);
    assert.equal(pane.sessionId, 'a/s');
    pane.onSessionAction('findInSession');
    assert.match(page.sessionActionSignal, /:findInSession$/);
    assert.equal(page.workbenchOpen, width >= 820);
  }
  page.viewportWidth = 700;
  page.openSessionWorkbenchTarget({ kind: 'swarm' });
  assert.equal(page.handleHardwareKeyEvent(key('B')), true);
  assert.equal(page.workbenchOpen, false);
  assert.equal(page.sidebarOpenCompact, true);
  assert.equal(page.handleHardwareKeyEvent(key('SLASH')), true);
  assert.equal(page.showingShortcuts, true);
  page.onBackPress();
  assert.equal(page.showingShortcuts, false);
  assert.equal(page.sidebarOpenCompact, true);
  page.onBackPress();
  assert.equal(page.sidebarOpenCompact, false);
  assert.equal(page.topRoute().kind, 'session');
});

test('switching widths keeps one workbench and back closes its content before the session', () => {
  const { page, backSteps } = phone();
  page.pushShell({ kind: 'search' });
  const source = page.topRoute();
  page.viewportWidth = 1366;
  page.openSessionInStack('a/s');
  const detail = page.topRoute();
  page.openSessionWorkbenchTarget({ kind: 'swarm' });
  const target = page.workbenchTarget;
  assert.equal(page.isSwarmPanelOpen(), true);
  for (const width of [820, 390, 1366, 390]) {
    page.viewportWidth = width;
    assert.equal(page.wideWindow().width, width);
    assert.equal(page.wideWindow().workbenchOpen, true);
    assert.equal(page.phoneWorkbenchOpen, false);
    assert.equal(page.workbenchTarget, target);
    assert.deepEqual(page.navStack, [source, detail]);
  }
  assert.equal(page.coversVoiceInput(), true);
  let closed = false;
  const nested = backSteps.open(() => { closed = true; backSteps.close(nested); });
  assert.equal(page.onBackPress(), true);
  assert.equal(closed, true);
  assert.equal(page.workbenchOpen, true);
  assert.equal(page.onBackPress(), true);
  assert.equal(page.workbenchOpen, false);
  assert.equal(page.topRoute(), detail);
  assert.equal(page.onBackPress(), true);
  assert.equal(page.topRoute(), source);
});

test('routine run receipts cannot take over a new tab or a covering route before the next draw', () => {
  const { page } = phone();
  const nav = page.shellNav();
  nav.selectTab(2);
  const opened = [];
  page.openSessionInStack = id => opened.push(id);
  nav.openPage({ kind: 'routines' });
  const first = page.shellNav(page.topRoute().id);
  first.openRoutineSession('a', 'a/first');
  nav.selectTab(1);
  first.openRoutineSession('a', 'a/late');
  nav.selectTab(2);
  nav.openPage({ kind: 'routines' });
  const pushed = page.shellNav(page.topRoute().id);
  nav.openRoutineSession('a', 'a/covered');
  pushed.openRoutineSession('a', 'a/top');
  pushed.openPage({ kind: 'search' });
  pushed.openRoutineSession('a', 'a/hidden');
  assert.deepEqual(opened, ['a/first', 'a/top']);
});

test('a routine detail run returns to the originating route only while it is current', async () => {
  for (const change of ['tab', 'covered', 'lock', 'owner', 'pairing', 'connection', 'other computer', 'none', 'legacy']) {
    const parity = change !== 'legacy';
    let props;
    const { page, store, accountSession, securityLock } = phone(parity, { routineCardsEnabled: () => false, RoutinePage(p) { props = p; } });
    const { RoutinePage } = load('pages/RoutinePage.ets', { ...kit, IOS_PARITY_UI: parity, securityLock });
    const gate = Promise.withResolvers();
    let paired = 'original';
    let connection = 1;
    securityLock.lockCount = 1;
    Object.assign(store, {
      hostPairingKey: () => paired, hostConnectionGeneration: () => connection,
      runRoutineNow: (host, id) => { assert.deepEqual([host, id], ['a', 'daily']); return gate.promise; },
    });
    const opened = [];
    page.openSessionInStack = id => opened.push(id);
    page.build = () => page.SplitDetailSlot();
    page.openRoutine('a', 'daily');
    textOn(page);
    assert.equal(props?.routineId, 'daily');
    const detail = Object.assign(new RoutinePage.struct(), props);
    const pending = detail.handleRunNow();
    if (change === 'tab') page.shellNav().selectTab(1);
    if (change === 'covered') page.shellNav().openPage({ kind: 'search' });
    if (change === 'lock') securityLock.lockCount++;
    if (change === 'owner') accountSession.sessionGeneration++;
    if (change === 'pairing') paired = 'other';
    if (change === 'connection') connection++;
    gate.resolve({ id: 'event', routineId: 'daily', sessionId: change === 'other computer' ? 'b/late' : 'late' });
    await pending;
    assert.deepEqual(opened, change === 'none' || !parity ? ['a/late'] : [], change);
    assert.equal(detail.runs[0]?.id, 'event');
    assert.equal(detail.runningNow, false);
  }
});

test('usage never selects Computers, changes the global computer or replaces its source', () => {
  const { page, calls, store, shortcut, link } = phone(true, {
    sessionCardFeed: { destination: card => card.cardOwner === 'me' ? { usage: true, hostId: 'b' } : null },
  });
  page.shellNav().selectTab(2);
  page.openSettings();
  const source = page.topRoute();
  assert.deepEqual(source.parity, { kind: 'you' });
  const check = (hostId, open, quota = true) => {
    open();
    assert.deepEqual(page.topRoute().parity, quota ? { kind: 'usage', hostId, openQuota: true } :
      { kind: 'usage', hostId });
    assert.equal(page.currentTab, 2);
    assert.equal(store.selectedHostId, 'a');
    assert.equal(page.onBackPress(), true);
    assert.equal(page.topRoute(), source);
  };
  check('a', () => page.switchToTab(3), false);
  check('', () => page.switchToUsageForHost(''));
  check('b', () => link({ kind: 'usage', hostId: 'b', agentId: 'g' }));
  check('b', () => link({ kind: 'usage', notificationId: 9, hostId: 'b', action: 'open' }));
  check('b', () => link({ kind: 'usage', cardOwner: 'me' }));
  check('a', () => { shortcut('usage'); shortcut('usage'); }, false);
  link({ kind: 'usage', cardOwner: 'other' });
  assert.equal(page.topRoute(), source);
  assert.deepEqual(calls, []);
});

test('overview notification, shortcut and card open the expected level, then pop to the source', async () => {
  const { page, store, backSteps, link, shortcut } = phone(true, {
    sessionCardFeed: { destination: () => ({ overview: true }) },
  });
  page.pushShell({ kind: 'search' });
  const source = page.topRoute();
  let arriveIndex = 0;
  for (const arrive of [() => link({ kind: 'overview' }), () => shortcut('overview'),
    () => link({ kind: 'overview', cardOwner: 'me' }), () => page.handleNoticePress({ sessionId: '' }),
    () => link({ kind: 'notification_action' })]) {
    await arrive();
    const need = page.topRoute();
    assert.equal(need.kind, 'parity');
    assert.equal(need.parity.kind, arriveIndex++ < 3 ? 'overview' : 'need');
    store.requestSheetOpen = true;
    page.onBackPress();
    assert.equal(store.requestSheetOpen, false);
    const selection = backSteps.open(() => backSteps.close(selection));
    const menu = backSteps.open(() => backSteps.close(menu), true);
    page.onBackPress();
    page.onBackPress();
    assert.equal(page.topRoute(), need);
    page.onBackPress();
    assert.equal(page.topRoute(), source);
  }
});

test('Home owns one top bar and opens the exact computer, Bot and chat', () => {
  let home, bar, usage, bars = 0;
  const { page } = phone(true, {
    HomeSessionsTab(props) { home = props; props.shellTopBar?.(); },
    TabTopBar(props) { bars++; bar = props; return { layoutWeight() {} }; },
    GlassButton(props) { usage = props; },
  });
  page.build = () => page.ShellHome();
  textOn(page);
  assert.equal(home.topSpace, 0);
  assert.equal(bars, 1);
  assert.equal(typeof home.shellTopBar, 'function');
  for (const [open, expected] of [
    [bar.onOpenSettings, { kind: 'you' }],
    [bar.onOpenSearch, { kind: 'search' }], [bar.onManageComputers, { kind: 'computers' }],
    [() => home.onOpenHost('b'), { kind: 'computers', hostId: 'b' }],
    [usage.onTap, { kind: 'usage', hostId: 'a' }],
    [() => home.onOpenBot('b', 'same'), { kind: 'botAbout', hostId: 'b', botId: 'same' }],
    [() => home.onOpenBotChats('b', 'same', 'sent', 'a', '/work'),
      { kind: 'botChats', hostId: 'b', botId: 'same', chatTab: 'sent', workHostId: 'a', workPath: '/work' }],
  ]) {
    open();
    assert.deepEqual(page.topRoute().parity, expected);
    assert.ok(page.onBackPress());
    assert.equal(page.topRoute(), undefined);
  }
  bar.onOpenOverview();
  assert.equal(page.currentTab, 1);
  assert.equal(page.overviewRoute.kind, 'need');
  page.selectShellTab(0);
  home.onOpenChat('b', 'same', 'side');
  const chat = page.topRoute();
  assert.deepEqual([chat.kind, chat.hostId, chat.botId, chat.chatId], ['bot_chat', 'b', 'same', 'side']);
  page.onBackPress();
  home.onOpenHostUpdates('b');
  assert.equal(page.topRoute().kind, 'host_updates');
  assert.equal(page.topRoute().hostId, 'b');
  page.onBackPress();
  home.onRepairPairing();
  assert.equal(page.topRoute().computerPanel, 'damaged');
});

test('Bot lists distinguish tabs and the computer and project that received the work', () => {
  const { page } = phone();
  const nav = page.shellNav();
  for (const [chatTab, workHostId, workPath] of [
    ['chats'], ['archived'], ['sent', 'b', '/one'], ['sent', 'a', '/one'], ['sent', 'a', '/two'],
  ]) {
    const target = { kind: 'botChats', hostId: 'b', botId: 'same', chatTab, workHostId, workPath };
    nav.openPage(target);
    nav.openPage(target);
    assert.deepEqual(page.topRoute().parity, target);
  }
  assert.equal(page.navStack.length, 5);
});

test('creating a Bot chat only opens the reply in the original live context', async () => {
  for (const change of ['none', 'lock', 'connection', 'owner', 'route', 'tab']) {
    const { page, store, accountSession, securityLock } = phone();
    const reply = Promise.withResolvers();
    let current, generation = 1;
    securityLock.lockCount = 0;
    store.hostConnectionGeneration = () => generation;
    store.botById = (host, bot) => host === 'b' && bot === 'same' ? { id: bot } : undefined;
    store.newBotChat = (host, bot, guard) => {
      assert.deepEqual([host, bot], ['b', 'same']);
      current = guard;
      return reply.promise;
    };
    page.shellNav().newBotChat('b', 'same');
    assert.equal(current(), true);
    if (change === 'lock') securityLock.lockCount++;
    if (change === 'connection') generation++;
    if (change === 'owner') accountSession.sessionGeneration++;
    if (change === 'route') page.pushShell({ kind: 'search' });
    if (change === 'tab') page.selectShellTab(1);
    const before = page.topRoute();
    assert.equal(current(), change === 'none');
    reply.resolve({ chatId: 'side' });
    await reply.promise;
    if (change === 'none') {
      const { kind, hostId, botId, chatId } = page.topRoute();
      assert.deepEqual([kind, hostId, botId, chatId], ['bot_chat', 'b', 'same', 'side']);
    } else assert.equal(page.topRoute(), before);
  }
});

test('new routes preserve source, computer and chat, even on the wide layout', () => {
  const { page, store, link } = phone();
  page.viewportWidth = 1366;
  page.openSettings();
  const you = page.topRoute();
  page.shellNav(you.id).openPage({ kind: 'youDetail', setting: 'appearance' });
  assert.equal(page.settingsSubPage, 'appearance');
  assert.equal(page.topRoute().kind, 'settings');
  page.onBackPress();
  assert.equal(page.topRoute(), you);
  page.popRoute();
  page.pushShell({ kind: 'search' });
  const search = page.topRoute();
  const nav = page.shellNav(search.id);
  nav.openSession('a', 'b/s', 'entry');
  assert.equal(page.topRoute(), search);
  nav.openSession('b', 'b/s', 'entry');
  assert.equal(store.activeSessionId, 'b/s');
  assert.equal(page.topRoute().entryId, 'entry');
  page.onBackPress();
  assert.equal(page.topRoute(), search);
  for (const open of [
    () => nav.openBotChat('b', 'same', 'parallel', { entryId: 'e', pos: 0 }),
    () => link({ kind: 'bot', hostId: 'b', botId: 'same', chatId: 'parallel' }),
  ]) {
    open();
    const { hostId, botId, chatId } = page.topRoute();
    assert.deepEqual([hostId, botId, chatId], ['b', 'same', 'parallel']);
    page.onBackPress();
    assert.equal(page.topRoute(), search);
  }
  nav.openBot('a', 'same');
  assert.deepEqual(page.topRoute().parity, { kind: 'botAbout', hostId: 'a', botId: 'same' });
  page.onBackPress();
  assert.equal(page.topRoute(), search);
  nav.openPage({ kind: 'computers', hostId: 'b' });
  const computers = page.topRoute();
  page.shellNav(computers.id).openPage({ kind: 'addComputer' });
  assert.equal(page.topRoute().parity.kind, 'addComputer');
  page.onBackPress();
  assert.equal(page.topRoute(), computers);
  page.onBackPress();
  assert.equal(page.topRoute(), search);
});

test('a routine keeps its own computer even when that computer disconnects', () => {
  const { page, store } = phone();
  const { NewRoutinePage } = load('pages/NewRoutinePage.ets', kit);
  page.shellNav().newRoutine('b');
  assert.equal(page.topRoute().kind, 'new_routine');
  const initialHostId = page.topRoute().hostId;
  assert.equal(initialHostId, 'b');
  assert.equal(store.selectedHostId, 'a');
  store.hostAgentsByHost = {};
  store.isHostConnected = id => id === 'a';
  const form = Object.assign(new NewRoutinePage.struct(), { store, initialHostId });
  form.aboutToAppear();
  form.prompt = 'Check builds';
  assert.equal(form.hostId, 'b');
  assert.equal(form.canSubmit(), false);
  form.initialHostId = '';
  form.aboutToAppear();
  assert.equal(form.hostId, 'a');
});

test('a locked page, a closed route and a previous owner cannot navigate or replay pending actions', () => {
  const { page, instance, accountSession, securityLock } = phone();
  const root = page.shellNav();
  page.security.locked = true;
  root.openPage({ kind: 'need' });
  page.routeExternalDeepLink({ kind: 'overview' });
  assert.equal(page.topRoute(), undefined);
  page.security.locked = false;
  securityLock.isLocked = true;
  root.openPage({ kind: 'search' });
  assert.equal(page.topRoute(), undefined);
  securityLock.isLocked = false;
  root.openPage({ kind: 'search' });
  const gone = page.shellNav(page.topRoute().id);
  gone.back();
  gone.openPage({ kind: 'need' });
  assert.equal(page.topRoute(), undefined);
  for (const change of [() => { accountSession.sessionGeneration++; }, () => { instance.activeId = 'next'; }]) {
    const before = page.shellNav();
    before.openPage({ kind: 'search' });
    before.openPage({ kind: 'need' });
    const old = page.shellNav(page.topRoute().id);
    page.pendingDeepLink = JSON.stringify({ link: { kind: 'overview' } });
    page.pendingNotificationAction = 'stale';
    change();
    old.openPage({ kind: 'tasks' });
    assert.equal(page.topRoute().parity.kind, 'need');
    page.syncShellOwner();
    assert.equal(page.pendingDeepLink, '');
    assert.equal(page.pendingNotificationAction, '');
    before.openPage({ kind: 'search' });
    old.openTask('a', 'old');
    assert.equal(page.topRoute(), undefined);
  }
});

test('external message jumps stay independent of search in either layout', () => {
  for (const enabled of [false, true]) {
    let session;
    const { page, store } = phone(enabled, { SessionDetailPage(props) { session = props; } });
    page.build = () => page.CompactShellSlot();
    store.openSession('b/s');
    if (enabled) page.pushShell({ kind: 'search' });
    page.applyExternalRoutes([{ kind: 'session', sessionId: 'b/s' }], 'b/s', 'entry');
    textOn(page);
    assert.equal(session.searchEntryId, 'entry');
    assert.equal(session.fromParitySearch, false);
  }
});

test('host hits locate the message in its chat without treating the message index as a character offset', () => {
  let session, chat;
  const { page } = phone(true, {
    SessionDetailPage(props) { session = props; },
    BotChatPage(props) { chat = props; },
  });
  page.build = () => page.SplitDetailSlot();
  page.pushShell({ kind: 'search' });
  const search = page.topRoute();
  const nav = page.shellNav(search.id);
  for (const pos of [0, 23]) {
    const entryId = 'entry-' + pos;
    nav.openSession('b', 'b/s', entryId);
    textOn(page);
    assert.deepEqual([session.sessionId, session.searchEntryId, session.searchPos ?? -1], ['b/s', entryId, -1]);
    assert.equal(session.fromParitySearch, true);
    session.onBack();
    textOn(page);
    nav.openBotChat('b', 'same', 'parallel', { entryId, pos });
    textOn(page);
    assert.deepEqual([chat.hostId, chat.botId, chat.chatId, chat.searchEntryId, chat.searchPos ?? -1],
      ['b', 'same', 'parallel', entryId, -1]);
    assert.equal(chat.fromParitySearch, true);
    chat.onAbout('a', 'same');
    assert.equal(page.topRoute().kind, 'bot_chat');
    chat.onAbout('b', 'same');
    assert.deepEqual(page.topRoute().parity, { kind: 'botAbout', hostId: 'b', botId: 'same' });
    page.popRoute();
    chat.onArchivedChats('a', 'same');
    assert.equal(page.topRoute().kind, 'bot_chat');
    chat.onArchivedChats('b', 'other');
    assert.equal(page.topRoute().kind, 'bot_chat');
    chat.onArchivedChats('b', 'same');
    assert.deepEqual(page.topRoute().parity, { kind: 'botChats', hostId: 'b', botId: 'same', chatTab: 'archived' });
    page.popRoute();
    chat.onBack();
    chat.onAbout('b', 'same');
    chat.onArchivedChats('b', 'same');
    assert.equal(page.topRoute(), search);
    textOn(page);
  }
  const old = phone(false, { BotChatPage(props) { chat = props; } }).page;
  old.openBotChat('a', 'same', 'main');
  old.build = () => old.CompactShellSlot();
  textOn(old);
  assert.equal(chat.onAbout, undefined);
  assert.equal(chat.onArchivedChats, undefined);
});

test('dispatch, paused calls, a settings row and an installed prompt are consumed once', () => {
  let child;
  const save = props => { child = props; };
  const { page } = phone(true, { BotPage: save, BotSettingsPage: save, SearchMarketplace: save });
  page.build = () => page.SplitDetailSlot();
  const nav = page.shellNav();
  const cases = [
    [() => nav.dispatchBot('b', 'same'), 'initialAction', 'dispatch'],
    [() => nav.openPausedCalls('b', 'same'), 'initialAction', 'pausedCalls'],
    [() => nav.openBotSettings('b', 'same', 'system', 'lifecycle'), 'initialRow', 'lifecycle'],
    [() => nav.openMarket('b', 'installed', { id: 'plug', kind: 'plugin' }, true), 'initialItemId', 'plug'],
  ];
  for (const [open, key, expected] of cases) {
    open();
    textOn(page);
    assert.equal(child.hostId, 'b');
    assert.equal(child[key], expected);
    if (key === 'initialItemId') {
      assert.equal(child.initialItemKind, 'plugin');
      assert.equal(child.initialAnswer, true);
    }
    page.pushShell({ kind: 'search' });
    textOn(page);
    page.popRoute();
    textOn(page);
    assert.equal(child[key], '');
    if (key === 'initialItemId') assert.equal(child.initialAnswer, false);
    page.popRoute();
    textOn(page);
  }
});

test('opening a recent session returns to the same new session draft on Back', () => {
  const { NewSessionPage } = load('pages/NewSessionPage.ets', { IOS_PARITY_UI: true });
  const { page, store } = phone(true, {
    NewSessionPage: props => NewSessionPage({ ...props, build() {}, chooseHost(id) { this.hostId = id; } }),
  });
  Object.assign(store, {
    workflowOwner: () => 'account', newSessionText: () => '', newSessionDraftHost: () => undefined,
    startingNewSession: () => undefined, activeThread: { entries: [] },
  });
  page.build = () => page.ShellLayout();
  page.openNewSession('a', '/initial');
  const create = page.topRoute();
  const draft = mountedComponent(page, NewSessionPage);
  draft.chooseHost('b');
  draft.projectPath = '/selected';
  draft.openExistingSession('a/recent');
  assert.equal(store.activeSessionId, 'a/recent');
  assert.equal(page.topRoute().kind, 'session');
  assert.deepEqual(page.shellDetails(), [create, page.topRoute()]);
  assert.equal(mountedComponent(page, NewSessionPage), draft);
  draft.openExistingSession('a/other');
  assert.equal(store.activeSessionId, 'a/recent');
  assert.equal(page.onBackPress(), true);
  assert.equal(store.activeSessionId, null);
  assert.equal(page.topRoute(), create);
  assert.equal(mountedComponent(page, NewSessionPage), draft);
  assert.equal(draft.hostId, 'b');
  assert.equal(draft.projectPath, '/selected');
  assert.equal(page.onBackPress(), true);
  assert.equal(page.topRoute(), undefined);
});

test('imports, newly created sessions and the original interface still replace New session', () => {
  for (const [enabled, open] of [
    [true, draft => draft.onOpenSession('a/s', true)],
    [true, draft => draft.onCreated('a/s')],
    [false, draft => draft.onOpenSession('a/s')],
  ]) {
    let draft;
    const { page, store } = phone(enabled, { NewSessionPage: props => { draft = props; } });
    store.workflowOwner = () => 'account';
    page.build = () => enabled ? page.SplitDetailSlot() : page.CompactShellSlot();
    page.openNewSession('a');
    textOn(page);
    open(draft);
    assert.equal(page.topRoute().sessionId, 'a/s');
    assert.equal(page.onBackPress(), true);
    assert.equal(page.topRoute(), undefined);
  }
});

test('View all keeps the live new session draft under the artifact list and viewer', () => {
  const { NewSessionPage } = load('pages/NewSessionPage.ets');
  const { page, store } = phone(true, {
    // Exercise the draft lifecycle without loading agents or rendering the editor.
    NewSessionPage: props => NewSessionPage({ ...props, build() {}, chooseHost(id) { this.hostId = id; } }),
  });
  store.workflowOwner = () => 'account';
  page.build = () => page.ShellLayout();
  page.pushShell({ kind: 'search' });
  const source = page.topRoute();
  page.openNewSession('a', '/initial', undefined, 'Suggested text');
  const create = page.topRoute();
  const draft = mountedComponent(page, NewSessionPage);
  draft.chooseHost('b');
  draft.projectPath = '/selected';
  draft.editPrompt('Unsent edits');
  const file = { key: 'notes.txt' };
  create.roleDraft.trial.box = { items: [file], remove: () => assert.fail('discarded the attachment') };
  draft.trialChanged();
  draft.onOpenArtifactsTab();
  const list = page.topRoute();
  assert.deepEqual(list?.parity, { kind: 'artifacts', destination: 'all' });
  assert.equal(page.currentTab, 0);
  assert.deepEqual(page.shellDetails(), [source, create, list]);
  assert.equal(all(page, 'ArtifactsTabView').length, 1);
  assert.equal(mountedComponent(page, NewSessionPage), draft);
  draft.onOpenArtifactsTab();
  assert.equal(page.topRoute(), list);
  page.shellNav(list.id).openArtifact({ id: 'report', hostId: 'b' });
  page.viewportWidth = 1366;
  assert.equal(all(page, 'ArtifactViewerPage').length, 1);
  assert.equal(mountedComponent(page, NewSessionPage), draft);
  assert.equal(page.onBackPress(), true);
  assert.equal(page.topRoute(), list);
  page.viewportWidth = 390;
  assert.equal(all(page, 'ArtifactsTabView').length, 1);
  assert.equal(page.onBackPress(), true);
  assert.equal(page.topRoute(), create);
  assert.equal(mountedComponent(page, NewSessionPage), draft);
  assert.equal(draft.prompt, 'Unsent edits');
  assert.deepEqual(draft.tiles(), [file]);
  assert.equal(draft.hostId, 'b');
  assert.equal(draft.projectPath, '/selected');
  assert.equal(store.selectedHostId, 'a');
  assert.equal(page.navStack[0], source);
  page.pushShell({ kind: 'usage' });
  assert.deepEqual(page.shellDetails(), [source, page.topRoute()]);
});

test('View all still switches to the original artifacts tab when parity is off', () => {
  let draft;
  const { page, calls, store } = phone(false, { NewSessionPage: props => { draft = props; } });
  store.workflowOwner = () => 'account';
  page.build = () => page.CompactShellSlot();
  page.openNewSession('a');
  textOn(page);
  draft.onOpenArtifactsTab();
  assert.equal(page.topRoute(), undefined);
  assert.equal(page.currentTab, 1);
  assert.deepEqual(calls, [['artifacts', true], ['tab', 1]]);
});

test('only the complete artifact list activates the old library reader', () => {
  const { page, calls } = phone();
  page.shellNav().selectTab(2);
  page.onNavStackChanged();
  assert.deepEqual(calls, []);
  page.pushShell({ kind: 'artifacts', hostId: 'b', destination: 'byProject' });
  page.onNavStackChanged();
  page.openArtifactViewer({ id: 'doc', hostId: 'b' });
  page.onNavStackChanged();
  page.popRoute();
  page.onNavStackChanged();
  page.popRoute();
  page.onNavStackChanged();
  assert.deepEqual(calls, [['artifacts', true], ['artifacts', false], ['artifacts', true], ['artifacts', false]]);
});

test('computer panels target existing entries just once without changing the tab', () => {
  let child;
  const capture = props => { child = props; };
  const { page, store } = phone(true, {
    HostViewPage: capture, HostsView: capture, $hostsRemoteAccessHostId: '',
  });
  page.roleConnection = () => 1;
  page.build = () => page.SplitDetailSlot();
  const nav = page.shellNav();
  nav.selectTab(3);
  const check = (key, value) => {
    textOn(page);
    assert.equal(child[key], value);
    child.onInitialConsumed();
    textOn(page);
    assert.equal(child[key], '');
    child.onBack();
    textOn(page);
    assert.equal(page.currentTab, 3);
    assert.equal(page.topRoute(), undefined);
    assert.equal(store.selectedHostId, 'a');
  };
  for (const panel of ['damaged', 'otherAccounts']) {
    nav.openComputersLink(panel);
    check('initialPanel', panel);
  }
  nav.openComputer('b', 'network');
  assert.equal(page.topRoute().hostId, 'b');
  check('initialAction', 'network');
});

test('closing or swiping fleet updates returns directly to All without mounting the old list', () => {
  const strings = load('theme/HostAdminStrings.ets', kit);
  const { FleetUpdateSheet } = load('components/FleetUpdateSheet.ets', { ...parts, ...strings });
  const { page, store } = phone(true, {
    hasUpdatableAgents, tabComputers, FleetUpdateSheet, HostsView: () => assert.fail('mounted the old computer list'),
  });
  Object.assign(store, {
    hostUpdateSupportedByHost: { a: true }, hostOnline: () => true,
    hostRichAgents: id => id === 'b' ? [{ id: 'tool', installed: true, updateAvailable: true, latestVersion: '2' }] : [],
    agentUpdates: () => ({ groups: () => [] }),
    fleetUpdateSummary: () => ({ hosts: [], primaryHosts: [], skippedHosts: [], triggerableCount: 0 }),
  });
  page.build = () => page.ShellLayout();
  const nav = page.shellNav();
  nav.selectTab(3);
  for (const dismiss of ['close', 'swipe']) {
    if (dismiss === 'swipe') store.hostUpdateSupportedByHost = { a: false, b: false };
    nav.openComputersLink('updates');
    assert.equal(page.topRoute(), undefined);
    assert.equal(mountedComponent(page, FleetUpdateSheet).showAgentUpdates, true);
    const sheet = all(page, 'Column').find(node => node.bindSheet?.[0]);
    if (dismiss === 'close') {
      controls(page).find(c => c.label === strings.hostAdminStrings('en').close).press();
      assert.equal(mountedComponent(page, FleetUpdateSheet), undefined);
    }
    sheet.bindSheet[2].onDisappear();
    assert.equal(mountedComponent(page, FleetUpdateSheet), undefined);
    assert.equal(page.currentTab, 3);
    assert.equal(page.topRoute(), undefined);
    assert.equal(store.selectedHostId, 'a');
  }
});

test('computer diagnostics carry the exact recorded span through the shell to the original host report', () => {
  let report;
  const { page, store } = phone(true, { HostReportPage: props => { report = props; } });
  const nav = page.shellNav();
  nav.selectTab(3);
  nav.openComputer('b', 'report', undefined, { from: 120, to: 460 });
  page.build = () => page.ShellLayout();
  textOn(page);
  assert.equal(report.hostId, 'b');
  assert.equal(report.recordedFrom, 120);
  assert.equal(report.recordedTo, 460);
  report.onBack();
  assert.equal(page.topRoute(), undefined);
  assert.equal(store.selectedHostId, 'a');
});

test('computer shortcuts reach their own panels without changing the home computer or opening a desktop', () => {
  let child;
  const capture = kind => props => { child = { ...props, kind }; };
  const { page, store } = phone(true, {
    HostViewPage: capture('detail'), ProjectPage: capture('list'), NewSessionPage: capture('create'),
    HostGeneralSettingsPage: capture('settings'), RemoteDesktopPage: capture('desktop'),
  });
  store.workflowOwner = () => 'account';
  store.showToast = () => {};
  const nav = page.shellNav();
  nav.selectTab(3);
  for (const [action, kind, prop, value] of [
    ['sessions', 'list', 'computerList', 'sessions'], ['saved', 'list', 'computerList', 'saved'],
    ['permissions', 'settings', 'section', 'permissions'], ['developerTools', 'settings', 'section', 'developerTools'],
    ['general', 'settings', 'section', ''], ['commands', 'create', 'initialCommands', true],
    ['screenSetup', 'desktop', 'setupOnly', true], ['remoteDesktop', 'desktop', 'setupOnly', false],
  ]) {
    child = undefined;
    nav.openComputer('b', action);
    assert.equal(page.topRoute().hostId, 'b');
    page.build = () => page.ShellLayout();
    textOn(page);
    assert.equal(child?.kind, kind, action);
    assert.equal(child.hostId ?? child.initialHostId, 'b');
    assert.equal(child[prop], value, action);
    if (kind === 'create') {
      child.onInitialConsumed();
      textOn(page);
      assert.equal(child.initialCommands, false);
    }
    child.onBack();
    assert.equal(page.topRoute(), undefined);
    assert.equal(page.currentTab, 3);
    assert.equal(store.selectedHostId, 'a');
  }
  store.hosts.pop();
  nav.openComputer('b', 'commands');
  assert.equal(page.topRoute(), undefined);
});

test('screen setup only shows the permission guide until the user retries', () => {
  const { DesktopStage } = load('pages/RemoteDesktopPage.ets', {
    ...load('yuyu/RemoteDesktopStrings.ets'), yuyuShownName: kit.yuyuShownName,
    shortcutOS: kit.shortcutOS, shortcutGroups: kit.shortcutGroups,
    loadStoredBooleanPref: (_key, value) => value, loadStoredNumberPref: (_key, value) => value,
  });
  const stage = Object.assign(Object.create(DesktopStage.struct.prototype), {
    setupOnly: true, language: 'zh-CN', info: {}, choices: {}, arrange() {}, openViewer: () => assert.fail('started viewer'),
  });
  stage.aboutToAppear();
  assert.equal(stage.info.phase, 'stopped');
  assert.equal(stage.info.issue, 'permission');
  assert.match(stage.statusText(), /录屏.*辅助功能/);
  assert.equal(stage.choices.reopen, undefined);
});

test('the command picker is consumed once, on its own computer, without sending or editing the draft', () => {
  const { NewSessionPage } = load('pages/NewSessionPage.ets');
  for (const [hostId, current] of [['b', true], ['a', true], ['b', false]]) {
    let consumed = 0;
    const page = { initialHostId: 'b', hostId, initialCommands: true, card: 'none', restoreDraft() {},
      store: { pageEntryGuard: () => () => current }, onInitialConsumed: () => consumed++ };
    NewSessionPage.struct.prototype.aboutToAppear.call(page);
    assert.equal(page.card, hostId === 'b' && current ? 'commands' : 'none');
    page.card = 'none';
    NewSessionPage.struct.prototype.aboutToAppear.call(page);
    assert.equal(page.card, 'none');
    assert.equal(consumed, 1);
  }
});

test('project tools use the session worktree and archives keep the original project and search', () => {
  let project, panel, archive, storage;
  const { page, store } = phone(true, {
    ProjectPage(props) { project = props; },
    SessionWorkbenchPanelContent(props) { panel = props; },
    ArchivedSessionsPage(props) { archive = props; },
    HostStoragePage(props) { storage = props; },
    workbenchPanelTitle: () => 'Files', workbenchSwarmCopy: () => ({}),
  });
  store.projectFor = () => ({ name: 'Demo' });
  page.build = () => page.SplitDetailSlot();
  page.pushShell({ kind: 'search' });
  const search = page.topRoute();
  const nav = page.shellNav(search.id);
  nav.openArchived('b', '/demo');
  textOn(page);
  assert.deepEqual([archive.initialHostId, archive.initialProjectPath, archive.initialBot], ['b', '/demo', null]);
  archive.onBack();
  nav.openArchived('b', '/demo', { hostId: 'a', botId: 'same' });
  textOn(page);
  assert.deepEqual([archive.initialHostId, archive.initialProjectPath, archive.initialBot], ['b', '/demo', { hostId: 'a', botId: 'same' }]);
  archive.onBack();
  nav.openProject('b', '/demo');
  textOn(page);
  const source = page.topRoute();
  assert.equal(project.initialPath, '/demo');
  project.onOpenBotChats('a', 'same', 'sent', 'b', '/demo');
  assert.deepEqual(page.topRoute().parity, {
    kind: 'botChats', hostId: 'a', botId: 'same', chatTab: 'sent', workHostId: 'b', workPath: '/demo',
  });
  assert.ok(page.onBackPress());
  assert.equal(page.topRoute(), source);
  for (const kind of ['files', 'changes', 'artifacts']) {
    const sid = kind === 'artifacts' ? undefined : 'b/s';
    project.onOpenPanel('b', '/demo', kind, sid);
    textOn(page);
    assert.equal(panel.hostId, 'b');
    assert.equal(panel.sessionId, sid ?? '');
    assert.equal(panel.projectPath, sid ? '' : '/demo');
    panel.onClose();
    textOn(page);
  }
  project.onOpenRoutines('b');
  assert.deepEqual(page.topRoute().parity, { kind: 'routines', hostId: 'b' });
  assert.equal(store.selectedHostId, 'a');
  assert.equal(page.currentTab, 0);
  page.popRoute();
  project.onOpenArchived('b', '/demo');
  textOn(page);
  assert.deepEqual(page.shellDetails(), [search, source, page.topRoute()]);
  assert.equal(archive.initialProjectPath, '/demo');
  assert.ok(page.onBackPress());
  assert.equal(page.topRoute(), source);
  project.onBack();
  assert.equal(page.topRoute(), search);
  nav.openComputer('b', 'storage');
  textOn(page);
  storage.onOpenArchived(storage.hostId, storage.projectPath);
  textOn(page);
  assert.deepEqual([archive.initialHostId, archive.initialProjectPath], ['b', null]);
  archive.onBack();
  assert.equal(page.topRoute().kind, 'host_storage');
});

function switchFromProject(width, enabled = true) {
  let props;
  const { ProjectPage } = load('pages/ProjectPage.ets', { ...parts, IOS_PARITY_UI: enabled });
  const { page, store, link } = phone(enabled, {
    ProjectPage(values) { props = values; },
    sessionCardFeed: { destination: () => ({ hostId: 'a', projectPath: '/app' }) },
  });
  store.refreshPendingAsks = () => {};
  page.viewportWidth = width;
  page.build = () => width > 800 ? page.SplitDetailSlot() : page.CompactShellSlot();
  page.openProject('a', '/app');
  textOn(page);
  const project = Object.assign(Object.create(ProjectPage.struct.prototype), props, { activePath: props.initialPath });
  return { page, project, link, shown: () => { textOn(page); return props.initialPath; } };
}

test('in-place project switches let cards and session links return to the requested project', () => {
  for (const width of [390, 1366]) {
    for (const via of ['card', 'session']) {
      const { page, project, link, shown } = switchFromProject(width);
      const previous = page.topRoute().id;
      project.switchProjectInPlace('/other');
      if (via === 'card') link({ kind: 'session', cardOwner: 'me' });
      else {
        page.openSessionInStack('a/job');
        page.openSessionProject('a', '/app');
      }
      assert.notEqual(page.topRoute().id, previous, via + ' ' + width);
      assert.equal(shown(), '/app');
    }
  }
});

test('in-place project switches keep the same stack entry and round-trip No project only with parity on', () => {
  for (const enabled of [true, false]) {
    const { page, project, shown } = switchFromProject(390, enabled);
    const id = page.topRoute().id;
    project.switchProjectInPlace(null);
    assert.equal(page.topRoute().id, id);
    assert.equal(page.topRoute().kind, enabled ? 'noProject' : 'project');
    assert.equal(shown(), enabled ? '' : '/app');
    assert.equal(page.topRoute().projectPath, enabled ? null : '/app');
    project.switchProjectInPlace('/other');
    assert.equal(page.topRoute().kind, 'project');
    assert.equal(shown(), enabled ? '/other' : '/app');
    assert.equal(page.navStack.length, 1);
    if (enabled) {
      page.openSessionInStack('a/job');
      page.openSessionProject('a', '/other');
      assert.equal(page.topRoute().id, id);
      assert.equal(page.navStack.length, 1);
    }
  }
});

test('a covered project cannot rewrite another route when a previous callback arrives late', () => {
  const { page, project } = switchFromProject(1366);
  page.openProject('b', '/app');
  project.switchProjectInPlace('/other');
  assert.equal(project.activePath, '/app');
  assert.deepEqual(page.navStack.map(r => [r.hostId, r.projectPath]), [['a', '/app'], ['b', '/app']]);
});

test('an unassigned project is distinct from a whole computer and from no initial selection', () => {
  for (const enabled of [false, true]) {
    let project;
    const { page, store } = phone(enabled, { ProjectPage(props) { project = props; } });
    store.workflowOwner = () => 'first';
    page.build = () => page.CompactShellSlot();
    page.openProject('b', null);
    textOn(page);
    assert.equal(project.initialPath, enabled ? '' : null);
    project.onNewSession('b', null);
    assert.equal(page.topRoute().noProject, true);
    page.popRoute();
    page.openNewSession('b');
    assert.equal(page.topRoute().noProject, false);
    page.popRoute();
    project.onOpenArchived('b', '');
    assert.equal(page.topRoute().projectPath, '');
    page.popRoute();
    page.openArchived('b');
    assert.equal(page.topRoute().projectPath, null);
  }
});

test('Escape closes only the top layer and stops only its visible session', () => {
  const { page, store, backSteps, calls } = phone();
  const esc = () => page.handleHardwareKeyEvent(key('ESCAPE', []));
  store.sessionAction = (...args) => calls.push(args);
  page.openSessionInStack('a/job');
  const session = page.topRoute();
  const arrow = backSteps.open(() => page.popRoute());
  page.handleHardwareKeyEvent(key('K'));
  const search = page.topRoute();
  const menu = backSteps.open(() => backSteps.close(menu), true, true);
  esc();
  assert.deepEqual(calls, []);
  assert.equal(page.topRoute(), search);
  assert.equal(backSteps.covered, false);
  esc();
  assert.equal(page.topRoute(), session);
  store.requestSheetOpen = true;
  esc();
  assert.equal(store.requestSheetOpen, false);
  const popup = backSteps.open(() => backSteps.close(popup), false, true);
  esc();
  assert.equal(backSteps.covered, false);
  const release = backSteps.registerPanel(() => true);
  assert.equal(esc(), false);
  release();
  assert.equal(page.topRoute(), session);
  assert.deepEqual(calls, []);
  esc();
  assert.deepEqual(calls, [['a/job', 'cancel']]);
  backSteps.close(arrow);
  store.activeSessionId = 'b/other';
  esc();
  assert.equal(calls.length, 1);
});

test('Escape keeps the original stop action with the shell switched off', () => {
  const { page, store, calls } = phone(false);
  store.activeSessionId = 'a/job';
  store.sessionAction = (...args) => calls.push(args);
  page.handleHardwareKeyEvent(key('ESCAPE', []));
  assert.deepEqual(calls, [['a/job', 'cancel']]);
});

test('back restores the visible session across a Bot chat and a search result', () => {
  const { page, store } = phone();
  const opened = [];
  store.openSession = id => { store.activeSessionId = id; opened.push(id); };
  const back = () => assert.equal(page.onBackPress(), true);
  page.openSessionInStack('a/one');
  page.openBotChat('b', 'worker', 'chat');
  store.activeSessionId = 'b/chat-thread';
  back();
  assert.equal(page.topRoute().sessionId, 'a/one');
  assert.equal(store.activeSessionId, 'a/one');
  assert.deepEqual([page.activeBotHostId, page.activeBotId], ['', '']);
  page.pushShell({ kind: 'search' });
  page.shellNav(page.topRoute().id).openSession('b', 'b/two');
  back();
  assert.equal(page.topRoute().kind, 'search');
  back();
  assert.equal(store.activeSessionId, 'a/one');
  page.pushShell({ kind: 'usage', hostId: 'a' });
  back();
  assert.deepEqual(opened, ['a/one', 'a/one', 'b/two', 'a/one']);
  back();
  assert.equal(store.activeSessionId, null);
});

test('back through search restores the exact Bot chat and its computer', () => {
  const { page, store } = phone();
  page.openBotChat('a', 'helper', 'second');
  page.pushShell({ kind: 'search' });
  page.openSessionInStack('b/two');
  page.popRoute();
  page.popRoute();
  assert.equal(page.topRoute().chatId, 'second');
  assert.deepEqual([page.activeBotHostId, page.activeBotId], ['a', 'helper']);
  assert.equal(store.activeSessionId, null);
  page.popRoute();
  assert.deepEqual([page.activeBotHostId, page.activeBotId], ['', '']);
});

test('each settings route restores its live subpage, trail, notification computer and scroll', () => {
  const { page } = phone();
  page.openSettings('security');
  const first = page.topRoute();
  page.settingsScroll.moved('security', 81);
  page.settingsSubPage = 'hostNotifications';
  page.settingsTrail = ['security', 'notifications'];
  page.settingsNotifHostId = 'a';
  page.settingsScroll.moved('hostNotifications', 126);
  page.handleHardwareKeyEvent(key('K'));
  const search = page.topRoute();
  page.shellNav(search.id).openPage({ kind: 'youDetail', setting: 'appearance' });
  assert.equal(page.settingsSubPage, 'appearance');
  assert.deepEqual(page.settingsTrail, []);
  assert.equal(page.settingsNotifHostId, '');
  assert.equal(page.settingsScroll.offsetOf('hostNotifications'), 0);
  page.settingsNotifHostId = 'b';
  page.settingsScroll.moved('appearance', 38);
  page.settingsScroll.moved('hostNotifications', 44);
  page.openSettings('language');
  page.onBackPress();
  assert.equal(page.settingsSubPage, 'appearance');
  assert.equal(page.settingsNotifHostId, 'b');
  assert.equal(page.settingsScroll.offsetOf('appearance'), 38);
  page.onBackPress();
  assert.equal(page.topRoute(), search);
  page.onBackPress();
  assert.equal(page.topRoute(), first);
  assert.equal(page.settingsSubPage, 'hostNotifications');
  assert.deepEqual(page.settingsTrail, ['security', 'notifications']);
  assert.equal(page.settingsNotifHostId, 'a');
  assert.equal(page.settingsScroll.offsetOf('hostNotifications'), 126);
  page.onBackPress();
  assert.equal(page.settingsSubPage, 'notifications');
  page.onBackPress();
  assert.equal(page.settingsSubPage, 'security');
  assert.equal(page.settingsScroll.offsetOf('security'), 81);
  page.onBackPress();
  assert.equal(page.settingsNotifHostId, '');
  assert.equal(page.settingsSubPage, 'none');
  assert.equal(page.settingsScroll.offsetOf('security'), 0);
});

test('sound and license results open the exact detail above Search on both widths', () => {
  for (const width of [390, 1366]) {
    let search;
    const shell = load(path + 'ShellPage.ets', { ...parts, YuyuSearchRoute(props) { search = props; } });
    const { page } = phone(true, shell);
    page.viewportWidth = width;
    page.openSettings('notifications');
    const original = page.topRoute();
    page.handleHardwareKeyEvent(key('K'));
    const route = page.topRoute();
    page.build = () => page.ActiveNavRoute(page.topRoute());
    for (const setting of ['notificationSounds', 'licenses']) {
      textOn(page);
      search.onSettings(setting);
      assert.deepEqual(page.topRoute().parity, { kind: 'youDetail', setting });
      assert.equal(page.settingsSubPage, setting);
      assert.deepEqual(page.settingsTrail, []);
      assert.ok(page.onBackPress());
      assert.equal(page.topRoute(), route);
    }
    assert.ok(page.onBackPress());
    assert.equal(page.topRoute(), original);
    assert.equal(page.settingsSubPage, 'notifications');
  }
});

test('back through search restores the original settings detail', () => {
  const { page } = phone();
  page.openSettings('security');
  page.handleHardwareKeyEvent(key('K'));
  page.openSettings('appearance');
  page.onBackPress();
  page.onBackPress();
  assert.equal(page.topRoute().parity.setting, 'security');
  assert.equal(page.settingsSubPage, 'security');
});

test('the same overview, shortcut and usage card occupy one route per destination', async () => {
  const { page, link, shortcut } = phone(true, {
    sessionCardFeed: { destination: card => card.cardOwner === 'me' ? { usage: true, hostId: 'a' } : null },
  });
  await page.handleNoticePress({ sessionId: '' });
  assert.equal(page.currentTab, 1);
  assert.equal(page.overviewRoute.kind, 'need');
  link({ kind: 'overview' });
  shortcut('overview');
  assert.equal(page.overviewRoute.kind, 'overview');
  assert.deepEqual(page.navStack, []);
  page.pushShell({ kind: 'search' });
  const need = page.topRoute();
  const card = () => link({ kind: 'usage', cardOwner: 'me' });
  card();
  const usage = page.topRoute();
  assert.equal(usage.parity.openQuota, true);
  card();
  assert.ok(usage.parity.visit);
  page.pushShell({ kind: 'usage', hostId: 'a' });
  assert.deepEqual(page.navStack, [need, usage]);
  page.pushShell({ kind: 'usage', hostId: 'b' });
  assert.equal(page.navStack.length, 3);
  page.popRoute();
  assert.equal(page.topRoute(), usage);
  page.popRoute();
  assert.equal(page.topRoute(), need);
});

function waitingRoutine(width = 1366) {
  let bar;
  const { page, store, accountSession, securityLock } = phone(true, {
    noticedRequest, routineCardsEnabled: () => false,
    RequestBar(props) { bar = props; },
    RoutinePage: props => RoutinePage({ ...props, loadRuns: async () => {} }),
  });
  securityLock.lockCount = 0;
  const scope = { pendingPlanKey, ...parts, ...routineProtocol, ...feedback, ownAnswers, resolveProtectedPalette, PendingActionTracker,
    accountSession, accountScopeKey: () => 'account', securityLock, emptySecuritySnapshot: () => ({ locked: false }),
    IOS_PARITY_UI: true, yuyuRoutineText, agentMarkMedia: () => null, $$this: { refreshing: false } };
  for (const name of ['theme/Strings', 'theme/ProjectStrings', 'theme/RoutineStrings', 'theme/BotStrings',
    'theme/RequestStrings', 'components/RequestCopy', 'components/ReviewItemTitle', 'components/QuestionCard',
    'components/RequestSheet', 'yuyu/parity/YuyuRoutineRequests']) Object.assign(scope, load(name + '.ets', scope));
  const { RoutinePage } = load('pages/RoutinePage.ets', scope);
  const run = { id: 'run', status: 'waiting', sessionId: 'one', workingMs: 0, startedAt: 1 };
  const routine = { id: 'daily', name: 'Daily', hostId: 'a', agentId: 'agent', enabled: true, prompt: 'Review',
    scope: { level: 'read' }, options: [], timeLimitMinutes: 10, activeRun: run,
    trigger: { schedule: kit.standardRoutineSchedule() }, unseen: { ended: 0, failed: 0 } };
  const sent = [];
  let row;
  let revision = 0;
  const read = (prompt = 'Database?', requestId = 'r1') => {
    const question = { requestId, sessionId: run.sessionId, prompt, multiSelect: false, choices: [], submitted: false,
      prompts: [{ prompt, choices: [], allowsText: true }, { prompt: 'Key?', choices: [], secret: true }] };
    const request = kit.waitingOpenRequests([{ id: 'first', kind: 'question', createdAt: 100, question }])[0];
    const sessionId = 'a/' + run.sessionId;
    row = { hostId: 'a', sessionId, id: sessionId + '::first', request, hostOnline: true, kind: 'routine_run',
      title: 'Daily', hostName: 'Mac', projectName: '', askedAt: 100 };
    store.pendingAsksBySession = { [sessionId]: { requests: [request], readKey: String(++revision) } };
    store.reading = false;
  };
  Object.assign(store, {
    routineFor: () => routine, workflowOwner: () => 'owner', hostPairingKey: () => 'pair',
    hostConnectionGeneration: () => 1, hostWelcomeFeatures: () => [],
    onHostConnectionChange: () => () => {}, onHostEvent: () => () => {},
    globalNeedItems: () => [row], protectNeedAnswer: () => () => {}, readingPendingAsks: () => store.reading,
    requestsCameUp() { store.reading = true; }, openRequestSheet() { store.requestSheetOpen = true; },
    async submitQuestion(id, token, answers, check) { check(token); sent.push([id, token, answers]); return {}; },
    markRequestAnsweredOptimistically() {}, clearActionIssue() {},
  });
  const card = () => mountedComponent(page, scope.QuestionCard);
  const type = text => all(page, 'TextInput')[0].onChange[0](text);
  page.viewportWidth = width;
  page.sidebarOpenWide = true;
  page.build = () => page.MainTabs();
  read();
  page.openRoutine('a', 'daily');
  textOn(page);
  read();
  const cover = (via, beforeDraw) => {
    if (via === 'search') page.handleHardwareKeyEvent(key('K'));
    else bar.onOpenSheet();
    beforeDraw?.();
    assert.equal(card(), undefined);
  };
  const back = () => {
    page.onBackPress();
    assert.equal(page.topRoute()?.kind, 'routine_detail');
    assert.equal(card(), undefined, 'wait for the fresh read');
  };
  const sheet = () => mountedComponent(page, scope.RequestSheet);
  const ready = () => { sheet().answersWait = false; };
  return { page, store, run, securityLock, accountSession, sent, card, type, cover, back, read, ready, sheet };
}

test('question actions keep the native disabled appearance without a second fade', () => {
  const f = waitingRoutine();
  f.ready();
  const card = f.card();
  card.currentIndex = 1;
  const submit = () => all(card, 'Button').at(-1);
  assert.equal(submit().enabled[0], false);
  assert.equal(submit().opacity?.[0] ?? 1, 1);
  f.type('example');
  assert.equal(submit().enabled[0], true);
  card.online = false;
  const skip = all(card, 'Button')[0];
  assert.equal(skip.enabled[0], false);
  assert.equal(skip.opacity?.[0] ?? 1, 1);
});

test('a routine link belongs to the route after the waiting row goes away', () => {
  const f = waitingRoutine();
  const visible = f.sheet().linkPage();
  f.run.status = 'running';
  assert.equal(f.sheet(), undefined);
  assert.equal(visible(), true);
  f.page.popRoute();
  assert.equal(visible(), false);
});

for (const via of ['requests', 'search']) {
  test('an unfinished routine answer survives ' + via + ' but the old sender and secret do not', async () => {
    const f = waitingRoutine();
    const original = f.card();
    f.type('Please use SQLite');
    original.currentIndex = 1;
    f.type('temporary');
    assert.equal(original.answers.length, 2);
    const check = f.sheet().inlineCurrent;
    let stillCurrent;
    f.cover(via, () => { stillCurrent = check(); });
    if (via === 'search') f.store.hostConnectionGeneration = () => 2;
    f.back();
    f.read();
    const current = f.card();
    assert.notEqual(current, original);
    assert.deepEqual(current.answers, [{ question: 0, choices: [], text: 'Please use SQLite' }]);
    assert.equal(stillCurrent, false, 'the previous sender stops before the covering page draws');
    await original.onSubmit('r1', original.answers);
    assert.deepEqual(f.sent, []);
    f.ready();
    await current.onSubmit('r1', current.answers);
    assert.deepEqual(f.sent, [['a/one', 'r1', current.answers]]);
    f.cover(via);
    f.back();
    f.read();
    assert.deepEqual(f.card().answers, []);
  });
}

test('a routine draft route forgets changed questions, other owners and visits that ended', () => {
  const f = waitingRoutine();
  for (const change of ['question', 'request', 'run', 'session', 'lock', 'pair', 'owner', 'account', 'exit']) {
    f.type(change);
    assert.equal(f.card().answers[0].text, change);
    if (change === 'exit') {
      f.page.onBackPress();
      assert.equal(f.card(), undefined);
      f.page.openRoutine('a', 'daily');
      textOn(f.page);
    } else {
      f.cover('requests');
      if (change === 'run') f.run.id = 'later';
      if (change === 'session') f.run.sessionId = 'two';
      if (change === 'lock') f.securityLock.lockCount++;
      if (change === 'pair') f.store.hostPairingKey = () => 'replaced';
      if (change === 'owner') f.store.workflowOwner = () => 'other';
      if (change === 'account') f.accountSession.sessionGeneration++;
      f.back();
    }
    f.read(change === 'question' ? 'Replacement?' : undefined, change === 'request' ? 'r2' : undefined);
    assert.deepEqual(f.card().answers, [], change);
    f.read();
    assert.deepEqual(f.card().answers, [], 'returning to the original question after ' + change);
  }
});

test('a routine draft route forgets an answer sent from the request sheet', () => {
  const f = waitingRoutine();
  f.type('Old draft');
  f.cover('requests');
  // The sheet records an accepted answer before the next read catches up.
  const previous = f.store.pendingAsksBySession['a/one'];
  f.store.pendingAsksBySession = { 'a/one': { ...previous, requests: [],
    answeredHere: true, answeredRequestIds: ['first'], answeredRequests: previous.requests } };
  f.back();
  f.read();
  assert.deepEqual(f.card().answers, []);
});

test('a routine draft route respects a late receipt while covered', async () => {
  const f = waitingRoutine();
  f.type('Once');
  for (const accepted of [false, true]) {
    const gate = Promise.withResolvers();
    f.store.submitQuestion = (_id, token, _answers, check) => {
      check(token);
      return gate.promise;
    };
    f.ready();
    const card = f.card();
    const pending = card.onSubmit('r1', card.answers);
    f.cover('search');
    gate.resolve(accepted ? {} : { failure: 'offline' });
    await pending;
    f.back();
    f.read();
    assert.equal(f.card().answers[0]?.text, accepted ? undefined : 'Once');
  }
});

test('a routine plan uses the existing artifact opener only while the detail is in front', () => {
  const url = 'yuyu://artifact/art_plan';
  for (const enabled of [true, false]) {
    let detail;
    const opened = [];
    const { page, store } = phone(enabled, { routineCardsEnabled: () => false, RoutinePage(props) { detail = props; } });
    store.openArtifactLink = (link, host) => opened.push([link, host]);
    page.openRoutine('b', 'daily');
    page.build = () => page.ActiveNavRoute(page.topRoute());
    textOn(page);
    if (!enabled) {
      assert.equal(detail.questionDrafts, undefined);
      assert.equal(detail.onOpenArtifactLink, undefined);
      continue;
    }
    detail.onOpenArtifactLink(url, 'b');
    page.popRoute();
    detail.onOpenArtifactLink(url, 'b');
    assert.deepEqual(opened, [[url, 'b']]);
  }
});

test('repeated internal links reuse the target without merging projects, hosts, filters or approvals', () => {
  const { page } = phone();
  const open = jump => {
    const before = page.navStack.length;
    jump();
    const route = page.topRoute();
    jump();
    assert.equal(page.navStack.length, before + 1);
    assert.equal(page.topRoute(), route);
  };
  open(() => page.pushShell({ kind: 'search' }));
  open(() => page.openProject('a', '/work'));
  open(() => page.openProject('a', '/more'));
  open(() => page.openProject('b', '/more'));
  open(() => page.openProject('b', null));
  open(() => page.openArchived('b', '/more'));
  open(() => page.pushShell({ kind: 'need', hostId: 'b', targetId: 'first' }));
  open(() => page.pushShell({ kind: 'need', hostId: 'b', targetId: 'second' }));
  open(() => page.openRoutine('b', 'daily'));
  open(() => page.openTask('b', 'job'));
  open(() => page.pushShell({ kind: 'artifacts', destination: 'all', hostId: 'b', project: '/one' }));
  open(() => page.pushShell({ kind: 'artifacts', destination: 'all', hostId: 'b', project: '/two' }));
  open(() => page.pushShell({ kind: 'artifacts', destination: 'trash', hostId: 'b', project: '/two' }));
});

for (const width of [390, 749, 1366]) {
  test('a notification over an open session returns to that session at width ' + width, async () => {
    for (const viaLink of [true, false]) {
      const { page, store, link } = phone(true, { noticedRequest });
      page.viewportWidth = width;
      store.homeProjectStyle = 'tree';
      page.openSessionInStack('a/original');
      const original = page.topRoute();
      for (let i = 0; i < 2; i++) {
        if (viaLink) link({ kind: 'session', hostId: 'b', sessionId: 'other', entryId: 'target' });
        else await page.handleNoticePress({ action: 'open', sessionId: 'b/other', entryId: 'target', requestId: '', replyText: '' });
      }
      assert.equal(store.activeSessionId, 'b/other');
      assert.equal(page.topRoute().entryId, 'target');
      assert.equal(page.navStack.length, 2);
      assert.equal(page.onBackPress(), true);
      assert.equal(page.topRoute().id, original.id);
      assert.equal(store.activeSessionId, 'a/original');
    }
  });
}

test('a second location reaches the existing session from search, a link or a notification', async () => {
  let shown;
  const { page, link } = phone(true, { noticedRequest, SessionDetailPage(props) { shown = props; } });
  page.build = () => page.SplitDetailSlot();
  const open = page.shellNav().openSession;
  open('a', 'a/job', 'first');
  const first = page.topRoute();
  const check = entry => {
    textOn(page);
    assert.equal(page.navStack.length, 1);
    assert.equal(page.topRoute().id, first.id);
    assert.equal(shown.searchEntryId, entry);
  };
  check('first');
  open('a', 'a/job', 'first');
  check('first');
  open('a', 'a/job', 'second');
  check('second');
  link({ kind: 'session', hostId: 'a', sessionId: 'job', entryId: 'third' });
  check('third');
  await page.handleNoticePress({ action: 'open', sessionId: 'a/job', entryId: 'fourth', requestId: '', replyText: '' });
  check('fourth');
  open('b', 'b/job', 'fourth');
  assert.equal(page.navStack.length, 2);
  page.popRoute();
  check('fourth');
});

function routedChat(width, enabled = true) {
  let props;
  const { page, store, link } = phone(enabled, { noticedRequest, BotChatPage(value) { props = value; } });
  page.viewportWidth = width;
  page.build = () => page.SplitDetailSlot();
  const chats = ['main', 'side'].map(id => ({ id, sessionId: 'sess-' + id }));
  store.botById = () => ({ chats });
  store.activeDraft = { text: 'typed' };
  store.setDraft = (_id, value) => { store.activeDraft.text = value; };
  const { BotChatPage } = load('pages/BotChatPage.ets', {
    ...parts, IOS_PARITY_UI: enabled, botChatById: (bot, id) => bot.chats.find(c => c.id === id),
    defaultBotChat: bot => bot.chats[0],
  });
  function show() {
    textOn(page);
    const chat = Object.assign(Object.create(BotChatPage.struct.prototype), props, {
      currentChatId: props.chatId, screenId: '', activeSessionId: '', appliedDraftQuote: '',
      closeFirstDraft() {}, seedDefaultsFromBot() {}, restoreFirstDraft() {}, openDockPlace() {}, onChatShown() {},
    });
    chat.bindSearch();
    chat.syncSessionAndVisibility();
    return chat;
  }
  return { page, store, show, link };
}

test('MCP notices in Bot chats open the server on the session computer and return to the chat', () => {
  const { NoticeCard } = load('components/NoticeCard.ets', { ...parts, ...recoveryText, localizeTurnFailedTitle });
  for (const host of ['a', 'b']) {
    const { page, show } = routedChat(390);
    page.openBotChat(host, 'helper', 'side');
    const source = page.topRoute();
    const chat = show();
    const before = page.navStack.length;
    const notice = Object.assign(new NoticeCard.struct(), {
      entry: { id: 'n', kind: 'notice', text: 'MCP', severity: 'error', mcpServer: { id: 'calendar' } },
      palette: {}, lang: 'en',
      onOpenMcpServer: chat.onOpenMcpServer && (id => chat.onOpenMcpServer(host, id)),
    });
    const open = controls(notice).find(button => button.label.includes('Open server'));
    assert.ok(open);
    open.press();
    const target = page.topRoute();
    assert.equal(page.navStack.length, before + 1);
    assert.deepEqual([target.kind, target.hostId, target.mcpServerId], ['mcp_server', host, 'calendar']);
    page.onBackPress();
    assert.equal(page.topRoute(), source);
    assert.equal(show().resolvedFullSessionId(), host + '/sess-side');
  }
});

test('opening a routine in a Bot chat returns to that chat on Back', () => {
  for (const width of [390, 1366]) {
    const { page, show } = routedChat(width);
    page.openBotChat('b', 'helper', 'side');
    const source = page.topRoute();
    show().onOpenRoutine('b', 'weekly');
    const detail = page.topRoute();
    assert.deepEqual([detail.kind, detail.hostId, detail.routineId], ['routine_detail', 'b', 'weekly']);
    page.onBackPress();
    assert.equal(page.topRoute(), source);
    assert.equal(show().resolvedFullSessionId(), 'b/sess-side');
  }
});

const incomingNotice = { action: 'open', sessionId: 'b/incoming', entryId: 'target', requestId: '', replyText: '' };

for (const width of [390, 1366]) {
  test('session notices return to the same Bot chat at width ' + width, async () => {
    const { page, store, show } = routedChat(width);
    page.openBotChat('a', 'assistant', 'side');
    const original = page.topRoute();
    assert.equal(show().resolvedFullSessionId(), 'a/sess-side');
    store.homeProjectStyle = 'drilldown';
    store.findSession = id => id === 'b/incoming' ? { hostId: 'b', origin: 'user', projectPath: '/code' } : undefined;
    store.projectFor = () => ({ path: '/code' });
    await page.handleNoticePress(incomingNotice);
    assert.equal(store.activeSessionId, 'b/incoming');
    assert.equal(page.topRoute().entryId, 'target');
    textOn(page);
    await page.handleNoticePress({ ...incomingNotice, entryId: 'next' });
    assert.equal(page.topRoute().entryId, 'next');
    assert.equal(page.onBackPress(), true);
    assert.equal(page.topRoute(), original);
    assert.deepEqual([page.activeBotHostId, page.activeBotId], ['a', 'assistant']);
    assert.equal(show().resolvedFullSessionId(), 'a/sess-side');
  });

  test('session notices restore only a rechecked routine answer at width ' + width, async () => {
    const f = waitingRoutine(width);
    const route = f.page.topRoute();
    const original = f.card();
    f.type('Please use SQLite');
    original.currentIndex = 1;
    f.type('temporary');
    const saved = [{ question: 0, choices: [], text: 'Please use SQLite' }];
    assert.deepEqual([...route.routineDrafts.answers.values()], [saved]);
    const current = f.sheet().inlineCurrent;
    assert.equal(current(), true);
    await f.page.handleNoticePress(incomingNotice);
    assert.equal(current(), false);
    assert.equal(f.store.activeSessionId, 'b/incoming');
    assert.equal(f.card(), undefined);
    f.back();
    assert.equal(f.page.topRoute(), route);
    f.read();
    assert.deepEqual(f.card().answers, saved);
    assert.equal(current(), false);
    assert.equal(f.sheet().inlineCurrent(), true);
    await original.onSubmit('r1', original.answers);
    assert.deepEqual(f.sent, []);
    await f.page.handleNoticePress(incomingNotice);
    assert.equal(f.card(), undefined);
    f.back();
    f.read('Different question?');
    assert.deepEqual(f.card().answers, []);
  });
}

test('a session notice, widget, request, or external link for a Bot conversation opens its chat without leaving a hidden session', async () => {
  const { page, store, link } = phone(true, { noticedRequest });
  page.openBotChat('a', 'assistant', 'side');
  const source = page.topRoute();
  store.findSession = id => ({
    hostId: 'b',
    origin: 'bot_main',
    bot: { botId: 'helper' },
    projectPath: '',
  });
  store.resolveBotHomeHost = () => 'b';
  store.hasPairedHost = () => true;

  // 1. Matching Bot chat without entryId (notification / widget / request / external link) opens that chat, never botAbout.
  store.botById = () => ({
    id: 'helper',
    chats: [{ id: 'side', kind: 'user', sessionId: 'incoming' }],
  });
  await page.handleNoticePress({ ...incomingNotice, entryId: '' });
  const fromNotice = page.topRoute();
  assert.deepEqual([fromNotice.kind, fromNotice.hostId, fromNotice.botId, fromNotice.chatId, fromNotice.entryId],
    ['bot_chat', 'b', 'helper', 'side', '']);
  assert.equal(store.activeSessionId, null);
  page.onBackPress();
  assert.equal(page.topRoute(), source);
  assert.equal(store.activeSessionId, null);

  link({ kind: 'session', hostId: 'b', sessionId: 'incoming' });
  const fromLink = page.topRoute();
  assert.deepEqual([fromLink.kind, fromLink.hostId, fromLink.botId, fromLink.chatId, fromLink.entryId],
    ['bot_chat', 'b', 'helper', 'side', '']);
  assert.equal(store.activeSessionId, null);
  page.onBackPress();
  assert.equal(page.topRoute(), source);

  // Matching Bot chat with entryId still forwards entryId to that chat.
  await page.handleNoticePress(incomingNotice);
  const fromEntry = page.topRoute();
  assert.deepEqual([fromEntry.kind, fromEntry.hostId, fromEntry.botId, fromEntry.chatId, fromEntry.entryId],
    ['bot_chat', 'b', 'helper', 'side', incomingNotice.entryId]);
  assert.equal(store.activeSessionId, null);
  page.onBackPress();
  assert.equal(page.topRoute(), source);

  // 2. While the chat list does not match the session, fall back to the session itself (never botAbout) both with and without entryId.
  store.botById = () => ({ id: 'helper' });
  await page.handleNoticePress({ ...incomingNotice, entryId: '' });
  assert.equal(page.topRoute().kind, 'session');
  assert.equal(page.topRoute().sessionId, incomingNotice.sessionId);
  assert.equal(page.topRoute().entryId, '');
  page.onBackPress();
  assert.equal(page.topRoute(), source);
  assert.equal(store.activeSessionId, null);

  await page.handleNoticePress(incomingNotice);
  assert.equal(page.topRoute().kind, 'session');
  assert.equal(page.topRoute().sessionId, incomingNotice.sessionId);
  assert.equal(page.topRoute().entryId, incomingNotice.entryId);
  page.onBackPress();
  assert.equal(page.topRoute(), source);
  assert.equal(store.activeSessionId, null);
});

for (const [width, height] of [[390, 900], [1366, 900], [820, 920]]) {
  test('Bot links keep the owning computer and their source at width ' + width, () => {
    const { page, store, link } = phone(true, {
      sessionCardFeed: { destination: () => ({ hostId: 'b', botId: 'same' }) },
    });
    Object.assign(page, { viewportWidth: width, viewportHeight: height, sidebarOpenWide: true });
    page.build = () => page.ShellLayout();
    page.pushShell({ kind: 'search' });
    const search = page.topRoute();
    link({ kind: 'bot', hostId: 'b', botId: 'same' });
    const about = page.topRoute();
    assert.deepEqual(about.parity, { kind: 'botAbout', hostId: 'b', botId: 'same' });
    assert.equal(about.parityOwner, page.shellOwner);
    const visible = mountedComponents(page, YuyuShellPage).filter(p => p.pageVisible);
    assert.deepEqual(visible.map(p => p.route.kind), ['botAbout']);
    page.openBot('a', 'same');
    assert.deepEqual(page.topRoute().parity, { kind: 'botAbout', hostId: 'a', botId: 'same' });
    page.onBackPress();
    assert.equal(page.topRoute(), about);
    page.onBackPress();
    assert.equal(page.topRoute(), search);
    link({ kind: 'session', cardOwner: 'me' });
    assert.equal(page.topRoute().chatId, 'main');
    page.onBackPress();
    assert.equal(page.topRoute(), search);
    link({ kind: 'session', hostId: 'b', sessionId: 'job', entryId: 'hit' });
    assert.equal(page.topRoute().entryId, 'hit');
    page.onBackPress();
    assert.equal(page.topRoute(), search);
    page.onBackPress();
    assert.equal(page.activeBotId, '');
    assert.equal(store.activeSessionId, null);
  });
}

test('an external Bot job has a new profile parent while a message opens its exact chat', () => {
  const { page, store, link } = phone();
  store.findSession = id => ({ hostId: 'a', origin: id === 'a/job' ? 'bot_work' : 'bot_main',
    bot: { botId: 'same' }, projectPath: '' });
  store.resolveBotHomeHost = () => 'b';
  store.hasPairedHost = id => id === 'a' || id === 'b';
  store.botById = () => ({ id: 'same', chats: [{ id: 'side', kind: 'user', sessionId: 'source' }] });
  link({ kind: 'session', hostId: 'a', sessionId: 'job', entryId: 'hit' });
  assert.equal(page.topRoute().sessionId, 'a/job');
  page.onBackPress();
  const profile = page.topRoute();
  assert.deepEqual(profile.parity, { kind: 'botAbout', hostId: 'b', botId: 'same' });
  assert.equal(profile.parityOwner, page.shellOwner);
  link({ kind: 'session', hostId: 'a', sessionId: 'source', entryId: 'target' });
  const chat = page.topRoute();
  assert.deepEqual([chat.hostId, chat.botId, chat.chatId, chat.entryId], ['b', 'same', 'side', 'target']);
  page.onBackPress();
  assert.equal(page.topRoute(), profile);
  page.onBackPress();
  assert.equal(page.topRoute(), undefined);
  assert.equal(store.activeSessionId, null);
});

test('leaving a filtered Bot list for a chat keeps its selected tab and query mounted', () => {
  const { page } = phone();
  page.pushShell({ kind: 'botChats', hostId: 'b', botId: 'helper', chatTab: 'sent', workHostId: 'a', workPath: '/p' });
  const list = page.topRoute();
  page.openBotChat('b', 'helper', 'side');
  assert.ok(page.shellDetails().includes(list));
  page.onBackPress();
  assert.equal(page.topRoute(), list);
});

test('cold session and task links leave classic tree choices intact for the Home import', () => {
  for (const enabled of [true, false]) {
    const { page, store } = phone(enabled);
    const expanded = [];
    store.homeProjectStyle = 'tree';
    store.findSession = () => ({ hostId: 'b', origin: 'user', projectPath: '/code' });
    store.projectFor = () => ({ path: '/code' });
    store.ensureHomeProjectExpanded = (host, path) => expanded.push([host, path]);
    page.openSessionWithExternalPlan('b/incoming');
    assert.equal(page.topRoute().sessionId, 'b/incoming');
    page.openNeedItem({ kind: 'task', hostId: 'b', task: { id: 'job', projectPath: '/work' } });
    assert.equal(page.topRoute().taskId, 'job');
    assert.deepEqual(expanded, enabled ? [] : [['b', '/code'], ['b', '/work']]);
  }
});

test('a session notice without a source still fills in a known project in drilldown', async () => {
  const { page, store } = phone(true, { noticedRequest });
  store.homeProjectStyle = 'drilldown';
  store.findSession = () => ({ hostId: 'b', origin: 'user', projectPath: '/code' });
  store.projectFor = () => ({ path: '/code' });
  await page.handleNoticePress(incomingNotice);
  assert.equal(page.topRoute().sessionId, 'b/incoming');
  page.onBackPress();
  const parent = page.topRoute();
  assert.deepEqual([parent.kind, parent.hostId, parent.projectPath], ['project', 'b', '/code']);
});

test('switching Bot chats updates the route before returning or opening a result', () => {
  for (const width of [390, 1366]) {
    const { page, show, link } = routedChat(width);
    page.openBotChat('a', 'bot', 'main', '', 'main-hit');
    const chat = show();
    chat.switchToChat('side');
    assert.equal(page.topRoute().chatId, 'side');
    page.handleHardwareKeyEvent(key('K'));
    textOn(page);
    page.onBackPress();
    const side = show();
    assert.deepEqual([side.resolvedFullSessionId(), side.searchEntryId], ['a/sess-side', '']);
    link({ kind: 'bot', hostId: 'a', botId: 'bot', chatId: 'main', requestId: 'for-main' });
    const main = show();
    assert.deepEqual([main.resolvedFullSessionId(), main.revealRequestId], ['a/sess-main', 'for-main']);
    side.switchToChat('main');
    page.onBackPress();
    assert.equal(show().resolvedFullSessionId(), 'a/sess-side');
  }
});

test('switching back before the next draw keeps the last Bot chat selection', () => {
  const { page, show, link } = routedChat(390);
  page.openBotChat('a', 'bot', 'main');
  const chat = show();
  chat.switchToChat('side');
  chat.switchToChat('main');
  assert.equal(page.topRoute().chatId, 'main');
  link({ kind: 'bot', hostId: 'a', botId: 'bot', chatId: 'main', requestId: 'job' });
  assert.equal(page.navStack.length, 1);
  assert.equal(show().resolvedFullSessionId(), 'a/sess-main');
});

test('a removed Bot quote stays out of the draft until the user requests it again', () => {
  for (const width of [390, 1366]) {
    const { page, store, show, link } = routedChat(width);
    const quote = () => page.openBotChat('a', 'bot', 'main', 'Quote-old');
    quote();
    const initial = page.topRoute().id;
    show();
    assert.equal(store.activeDraft.text, 'typed\nQuote-old');
    store.setDraft('a/sess-main', 'user-edited');
    page.handleHardwareKeyEvent(key('K'));
    textOn(page);
    link({ kind: 'bot', hostId: 'a', botId: 'bot', chatId: 'main', requestId: 'new' });
    show();
    assert.equal(store.activeDraft.text, 'user-edited');
    assert.ok(!page.topRoute().draftQuote);
    quote();
    show();
    assert.equal(page.topRoute().id, initial);
    assert.equal(store.activeDraft.text, 'user-edited\nQuote-old');
    assert.ok(!page.topRoute().draftQuote);
  }
});

test('reopening a session restores its reading position and cards without replaying a hit', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const width of [390, 1366]) {
    let props;
    const { page, store, securityLock, accountSession } = phone(true, {
      SessionDetailPage(value) { props = value; },
    });
    const { SessionDetailPage } = load('pages/SessionDetailPage.ets', {
      ...parts, ThreadPlace, IOS_PARITY_UI: true, securityLock, accountSession, setTargetSightViewportHeight() {},
    });
    page.viewportWidth = width;
    page.build = () => page.SplitDetailSlot();
    const sessionId = 'a/job';
    const entries = [{ id: 'e-old' }];
    Object.assign(store, {
      workflowOwner: () => 'account', hasSwarmFor: () => false, isLive: () => true,
      activeHost: { signal: 'online' }, activeThread: { sessionId, entries },
      conversation: [{ id: 'row', entries }],
    });
    const jumps = [];
    const open = entry => {
      page.shellNav(page.topRoute().id).openSession('a', sessionId, entry);
      textOn(page);
      const detail = Object.assign(Object.create(SessionDetailPage.struct.prototype), props, {
        scrollGeneration: 0, searchPos: -1, revealRequestId: '', modelRequest: 0, pluginLinkGeneration: 0,
        cardsPause: { leave() {}, dispose() {} }, threadRefs: { dispose() {} }, dockPlace: { open() {} },
        pending: { reset() {}, dispose() {} }, resolvedHostId: () => 'a', onStoreChanged() {},
        isSubAgentSession: () => false, syncPanelWatch() {}, releasePanelWatch() {}, refreshOutline() {},
        scroller: { currentOffset: () => ({ yOffset: 40 }), scrollTo: o => jumps.push(o.yOffset) },
        getUIContext: () => ({ px2vp: n => n, getComponentUtils: () => ({
          getRectangleById: id => ({ size: { height: 45 }, windowOffset: { y: id.endsWith(':row') ? 300 : 100 } }),
        }) }),
      });
      detail.resetScroll();
      detail.contentLaidOut({ width: 0 }, { width, height: 1600 });
      t.mock.timers.tick(100);
      t.mock.timers.tick(100);
      return detail;
    };
    const cover = detail => {
      page.handleHardwareKeyEvent(key('K'));
      detail.aboutToDisappear();
      textOn(page);
    };
    page.pushShell({ kind: 'search' });
    const first = open('e-old');
    assert.deepEqual(jumps.splice(0), [224]);
    first.expandedKeys = ['work'];
    first.followReplies = false;
    first.scroller.currentOffset = () => ({ yOffset: 652 });
    cover(first);
    const second = open();
    assert.equal(second.searchEntryId, '');
    assert.deepEqual(second.expandedKeys, ['work']);
    assert.deepEqual(jumps.splice(0), [652]);
    cover(second);
    const third = open('e-old');
    assert.deepEqual(jumps.splice(0), [224]);
    assert.deepEqual(third.expandedKeys, ['work']);
    assert.ok(!page.topRoute().entryId);
    third.aboutToDisappear();
  }
});

test('a Bot request reveals its result once per explicit link, including repeated links', () => {
  const { page, store, show, link } = routedChat(390);
  const { SessionDetailPage } = load('pages/SessionDetailPage.ets', {
    ...parts, IOS_PARITY_UI: true, botJobResultEntryId: id => 'result-' + id,
  });
  const revealed = [];
  const visit = () => {
    const chat = show();
    store.activeThread = { sessionId: store.activeSessionId, entries: [] };
    const detail = Object.assign(Object.create(SessionDetailPage.struct.prototype), {
      store, sessionId: chat.resolvedFullSessionId(), threadVisit: chat.threadVisit,
      revealRequestId: chat.revealRequestId, revealEntry: id => revealed.push(id),
    });
    detail.revealJob();
    assert.ok(!page.topRoute().revealRequestId);
  };
  const result = { kind: 'bot', hostId: 'a', botId: 'bot', chatId: 'main', requestId: 'job' };
  link(result);
  visit();
  page.handleHardwareKeyEvent(key('K'));
  textOn(page);
  page.onBackPress();
  visit();
  assert.deepEqual(revealed, ['result-job']);
  link(result);
  visit();
  assert.deepEqual(revealed, ['result-job', 'result-job']);
});

test('each explicit dispatch opens the same Bot panel once and back only restores the hub', () => {
  for (const width of [390, 1366]) {
    let chat;
    const { BotPage } = load('pages/BotPage.ets', {
      ...parts, IOS_PARITY_UI: true, botStrings: () => ({}), securityLock: { snapshot: () => ({ locked: false }) },
      PendingActionTracker: class { dispose() {} },
    });
    const { page, store } = phone(true, {
      BotChatPage(props) { chat = props; },
      BotPage: props => BotPage({ ...props, registerAndRefresh() {}, build() {} }),
    });
    page.viewportWidth = width;
    page.build = () => page.SplitDetailSlot();
    store.botDisappear = () => {};
    store.botById = (host, bot) => host === 'a' && bot === 'bot' ? { hostId: host, id: bot } : undefined;
    const dispatch = () => {
      textOn(page);
      chat.onAbout('a', 'bot');
      textOn(page);
      page.shellNav(page.topRoute().id).dispatchBot('a', 'bot');
      return mountedComponent(page, BotPage);
    };
    page.openBotChat('a', 'bot', 'main');
    const first = dispatch();
    const route = page.topRoute();
    assert.equal(first.quickDispatchOpen, true);
    first.quickDispatchOpen = false;
    first.onOpenChat('a', 'bot', 'main');
    assert.equal(dispatch().quickDispatchOpen, true);
    assert.equal(page.topRoute(), route);
    assert.ok(!route.botAction);
    page.handleHardwareKeyEvent(key('K'));
    textOn(page);
    page.onBackPress();
    const returned = mountedComponent(page, BotPage);
    assert.equal(returned.quickDispatchOpen, false);
    page.shellNav(route.id).dispatchBot('a', 'bot');
    assert.equal(mountedComponent(page, BotPage).quickDispatchOpen, true);
    assert.ok(!route.botAction);
  }
});

test('off keeps legacy Bot, message and widget navigation without shell callbacks', () => {
  const { page: old, show } = routedChat(390, false);
  old.openBotChat('a', 'bot', 'main', 'quote', 'hit');
  const chat = show();
  assert.equal(chat.onChatChanged, undefined);
  assert.equal(chat.onQuoteApplied, undefined);
  assert.equal(chat.threadVisit, undefined);
  chat.switchToChat('side');
  assert.equal(old.topRoute().chatId, 'main');
  assert.equal(old.topRoute().draftQuote, 'quote');
  assert.equal(old.topRoute().entryId, 'hit');

  let props;
  const capture = incoming => { props = incoming; };
  const { page, store, link } = phone(false, {
    BotPage: capture, SessionDetailPage: capture,
    sessionCardFeed: { destination: () => ({ hostId: 'a', projectPath: '/project' }) },
  });
  page.build = () => page.SplitDetailSlot();
  store.workflowOwner = () => 'me';
  page.openBot('a', 'bot', 'dispatch');
  textOn(page);
  assert.equal(props.initialAction, 'dispatch');
  assert.equal(props.takeAction, undefined);
  page.openSessionInStack('a/job', 'message');
  textOn(page);
  assert.equal(props.searchEntryId, 'message');
  assert.equal(props.threadVisit, undefined);
  page.openNewSession('a', undefined, undefined, 'Suggested');
  const trial = page.topRoute().roleDraft.trial;
  link({ kind: 'session', cardOwner: 'me' });
  page.onNavStackChanged();
  assert.deepEqual(page.navStack.map(r => r.kind), ['project']);
  assert.equal(trial.closed, true);
});

test('a Bot result retargets its chat and releases an earlier message location', () => {
  let shown;
  const { page, link } = phone(true, { BotChatPage(props) { shown = props; } });
  page.build = () => page.SplitDetailSlot();
  page.openBotChat('a', 'bot', 'first', '', 'hit');
  const chat = page.topRoute();
  const check = (entry, request) => {
    textOn(page);
    assert.equal(page.navStack.length, 1);
    assert.equal(page.topRoute().id, chat.id);
    assert.deepEqual([shown.searchEntryId, shown.revealRequestId], [entry, request]);
  };
  check('hit', '');
  page.openBotChat('a', 'bot', 'first', '', 'another');
  check('another', '');
  for (const requestId of ['request', 'next', 'next']) {
    link({ kind: 'bot', hostId: 'a', botId: 'bot', chatId: 'first', requestId });
    check('', requestId);
  }
  page.openBotChat('a', 'bot', 'first', '', 'last');
  check('last', '');
  page.openBotChat('a', 'bot', 'second');
  page.openBotChat('b', 'bot', 'second');
  assert.equal(page.navStack.length, 3);
});

test('reopening a settings target keeps its position and a covered destination is not duplicated', () => {
  const { page } = phone();
  page.openSettings('appearance');
  const settings = page.topRoute();
  page.settingsScroll.moved('appearance', 65);
  page.openSettings('appearance');
  assert.equal(page.topRoute(), settings);
  assert.equal(page.settingsScroll.offsetOf('appearance'), 65);
  page.pushShell({ kind: 'search' });
  page.pushShell({ kind: 'need' });
  page.pushShell({ kind: 'search' });
  assert.equal(page.topRoute().kind, 'search');
  assert.equal(page.navStack.filter(r => r.kind === 'search').length, 1);
});

test('a widget preserves a market trial and its files anywhere in the stack', () => {
  const { NewSessionPage } = load('pages/NewSessionPage.ets', parts);
  for (const width of [390, 1366]) {
    let target = { sessionId: 'a/one' };
    const { page, store, link } = phone(true, { sessionCardFeed: { destination: () => target } });
    page.viewportWidth = width;
    store.workflowOwner = () => 'me';
    page.openSessionInStack('a/one');
    const first = page.topRoute();
    page.handleHardwareKeyEvent(key('K'));
    page.shellNav(page.topRoute().id).openMarket('a', 'discover');
    page.openNewSession('a', undefined, undefined, 'Suggested text');
    page.onNavStackChanged();
    const create = page.topRoute();
    const trial = create.roleDraft.trial;
    const form = Object.assign(Object.create(NewSessionPage.struct.prototype), {
      roleDraft: create.roleDraft, visible: true, shareCurrent: () => true, clearStartFailure() {},
    });
    form.editPrompt('Unsent edits');
    const removed = [];
    trial.box = { items: [{ key: 'photo' }], remove: key => removed.push(key) };
    const tap = () => {
      link({ kind: 'session', cardOwner: 'me' });
      page.onNavStackChanged();
      assert.equal(trial.text, 'Unsent edits');
      assert.ok(!trial.closed);
      assert.deepEqual(removed, []);
    };
    tap();
    assert.equal(page.topRoute(), first);
    target = { sessionId: 'b/other' };
    tap();
    assert.equal(page.topRoute().sessionId, 'b/other');
    page.onBackPress();
    assert.equal(page.topRoute(), first);
    page.onBackPress();
    assert.equal(page.topRoute(), create);
    assert.equal(create.roleDraft.trial.box.items[0].key, 'photo');
    page.onBackPress();
    page.onNavStackChanged();
    assert.deepEqual(removed, ['photo']);
  }
});

test('repeated session, project and Bot cards keep the page and its source', () => {
  for (const [target, visit] of [
    [{ sessionId: 'a/job' }, p => p.openSessionInStack('a/job')],
    [{ hostId: 'a', projectPath: '/work' }, p => p.openProject('a', '/work')],
    [{ hostId: 'a', botId: 'worker' }, p => p.openBotChat('a', 'worker')],
  ]) {
    const { page, link } = phone(true, { sessionCardFeed: { destination: () => target } });
    page.pushShell({ kind: 'search' });
    const source = page.topRoute();
    visit(page);
    const shown = page.topRoute();
    link({ kind: 'session', cardOwner: 'me' });
    link({ kind: 'session', cardOwner: 'me' });
    assert.equal(page.topRoute(), shown);
    page.onBackPress();
    assert.equal(page.topRoute(), source);
  }
});

test('a covered settings destination keeps its own scroll when brought forward', () => {
  const { page } = phone();
  page.openSettings('appearance');
  const first = page.topRoute();
  page.settingsScroll.moved('appearance', 74);
  page.openSettings('security');
  page.settingsScroll.moved('security', 38);
  page.openSettings('appearance');
  assert.equal(page.topRoute(), first);
  assert.equal(page.settingsScroll.offsetOf('appearance'), 74);
  assert.equal(page.navStack.length, 2);
  page.onBackPress();
  assert.equal(page.settingsSubPage, 'security');
  assert.equal(page.settingsScroll.offsetOf('security'), 38);
});

test('different host management pages are distinct but duplicate taps are ignored', () => {
  const { page } = phone();
  const nav = page.shellNav();
  for (const target of ['memory', 'plugins', 'devices', 'storage', 'network', 'permissions', 'developerTools']) {
    const previous = page.navStack.length;
    nav.openComputer('a', target);
    nav.openComputer('a', target);
    assert.equal(page.navStack.length, previous + 1, target);
  }
});

test('add computer shares the localized download link only for the current page and policy', async () => {
  const sent = [];
  const context = {};
  const systemShare = {
    SharedData: class { constructor(record) { this.record = record; } },
    ShareController: class {
      constructor(data) { this.data = data; }
      async show(host, options) { sent.push([host, this.data.record, options]); }
    },
    SharePreviewMode: { DEFAULT: 0 }, SelectionMode: { SINGLE: 1 },
  };
  const { page, store, instance, securityLock } = phone(true, {
    systemShare, canIUse: key => key === 'SystemCapability.Collaboration.SystemShare',
  });
  const notices = [];
  store.showToast = msg => notices.push(msg);
  page.getUIContext = () => ({ getHostContext: () => context });
  page.shellNav().openPage({ kind: 'addComputer' });
  const nav = page.shellNav(page.topRoute().id);
  instance.policy.allowOfficialWebsiteLinks = true;
  for (const lang of ['zh-CN', 'en']) {
    page.strings = () => stringsFor(lang);
    nav.openComputersLink('download');
    await Promise.resolve();
    assert.deepEqual(sent.splice(0), [[context, {
      utd: 'general.hyperlink', content: kit.yuyuSiteUrl('/download/', lang === 'zh-CN'),
    }, { previewMode: 0, selectionMode: 1 }]]);
  }
  assert.deepEqual(notices, []);
  instance.policy.allowOfficialWebsiteLinks = false;
  nav.openComputersLink('download');
  instance.policy.allowOfficialWebsiteLinks = true;
  securityLock.isLocked = true;
  nav.openComputersLink('download');
  securityLock.isLocked = false;
  nav.back();
  nav.openComputersLink('download');
  assert.deepEqual(sent, []);
});

function mountedSession(enabled = true) {
  const { SessionDetailPage } = load('pages/SessionDetailPage.ets', {
    ...kit, IOS_PARITY_UI: enabled, ownAnswers: {}, allocTargetSightViewportOwner: () => 1,
    setTargetSightViewportHeight() {}, AnswerPause: class { setActive() {} dispose() {} },
    ThreadRefDirectory: class { dispose() {} }, PendingActionTracker: class { dispose() {} },
  });
  const f = phone(enabled, {
    SessionDetailPage: props => SessionDetailPage({
      ...props, build() {}, resetScroll() {}, revealJob() {}, isSubAgentSession: () => false,
      onStoreChanged() {}, releasePanelWatch() {}, stopRevealing() {},
    }),
  });
  const { page, store, calls } = f;
  page.getUIContext = () => ({ getFocusController: () => ({ clearFocus: () => calls.push('hide') }) });
  store.refreshSwarmMemberAsks = () => {};
  store.dropArtifactLink = () => {};
  store.sessionAction = (...args) => calls.push(args);
  page.openSessionInStack('a/job');
  page.build = () => page.SplitDetailSlot();
  const detail = mountedComponent(page, SessionDetailPage);
  const esc = () => page.handleHardwareKeyEvent(key('ESCAPE', []));
  const find = () => {
    page.handleHardwareKeyEvent(key('F'));
    assert.equal(mountedComponent(page, SessionDetailPage), detail);
    assert.equal(detail.finding, true);
  };
  return { ...f, detail, esc, find };
}

test('Escape leaves the keyboard, session find and overlay in order before stopping', () => {
  const { calls, detail, find, esc, store } = mountedSession();
  find();
  detail.findQuery = 'word';
  store.requestSheetOpen = true;
  detail.keyboardUp = true;
  esc();
  assert.deepEqual(calls.splice(0), ['hide']);
  assert.equal(detail.finding, true);
  assert.equal(store.requestSheetOpen, true);
  detail.keyboardUp = false;
  esc();
  assert.equal(detail.finding, false);
  assert.equal(detail.findQuery, '');
  assert.equal(store.requestSheetOpen, true);
  esc();
  assert.equal(store.requestSheetOpen, false);
  assert.deepEqual(calls, []);
  esc();
  assert.deepEqual(calls, [['a/job', 'cancel']]);
});

test('Escape leaves find or a keyboard alone without cancelling the session', () => {
  const { calls, find, detail, esc } = mountedSession();
  find();
  esc();
  assert.deepEqual(calls, []);
  assert.equal(detail.finding, false);
  detail.keyboardUp = true;
  esc();
  assert.deepEqual(calls, ['hide']);
});

test('Escape keeps legacy session input behavior without observing or reading keyboard state', t => {
  const { page, calls, find, detail, esc, storage } = mountedSession(false);
  assert.equal('keyboardUp' in page, false);
  const read = t.mock.method(storage, 'get');
  storage.set('keyboard', true);
  find();
  detail.keyboardUp = true;
  esc();
  assert.equal(read.mock.callCount(), 0);
  assert.equal(detail.finding, true);
  assert.deepEqual(calls, [['a/job', 'cancel']]);
});

test('Escape on a covered session leaves the search keyboard first and ignores the old find handler', () => {
  const { page, find, esc, detail, calls, storage } = mountedSession();
  find();
  page.handleHardwareKeyEvent(key('K'));
  storage.set('keyboard', true);
  esc();
  assert.deepEqual(calls, ['hide']);
  assert.equal(page.topRoute().kind, 'search');
  assert.equal(detail.finding, true);
  storage.set('keyboard', false);
  esc();
  assert.equal(page.topRoute().kind, 'session');
  detail.aboutToDisappear();
  esc();
  assert.deepEqual(calls, ['hide', ['a/job', 'cancel']]);
});

test('a sub-session form opened from Home never activates the parent when search closes', () => {
  const { HomeSessionsTab } = load('pages/HomeSessionsTab.ets', { ...parts, PersistentStorage: { persistProp() {} } });
  for (const width of [390, 1366]) {
    let home, form;
    const opened = [];
    const { page, store } = phone(true, {
      HomeSessionsTab(props) { home = props; },
      NewSubSessionPage(props) { form = props; },
    });
    store.openSession = id => { opened.push(id); store.activeSessionId = id; };
    page.viewportWidth = width;
    page.build = () => page.ShellHome();
    textOn(page);
    HomeSessionsTab.struct.prototype.openNewSubSessionFor.call(home, 'a/job');
    page.build = () => page.SplitDetailSlot();
    textOn(page);
    assert.equal(form.parentId, 'a/job');
    page.handleHardwareKeyEvent(key('K'));
    assert.equal(page.onBackPress(), true);
    assert.equal(page.topRoute().kind, 'newSubSession');
    assert.deepEqual(opened, []);
    assert.equal(store.activeSessionId, null);
    assert.equal(page.onBackPress(), true);
    assert.equal(page.topRoute(), undefined);
    assert.equal(store.activeSessionId, null);
    assert.equal(page.onBackPress(), true);
    assert.deepEqual(opened, []);
  }
});

test('back after leaving the root sub-session form stays on Home without swallowing unrelated backs', () => {
  const { page, store } = phone();
  assert.equal(page.onBackPress(), false);
  page.openSubSessionPage('a/job', 'newSubSession');
  store.activeSessionId = 'a/job';
  page.popRoute();
  assert.equal(store.activeSessionId, null);
  assert.equal(page.onBackPress(), true);
  assert.equal(page.onBackPress(), false);
  page.openSettings('security');
  page.popRoute();
  assert.equal(page.onBackPress(), false);
});

test('back from a sub-session form restores only a session actually exposed beneath it', () => {
  const { page, store } = phone();
  const opened = [];
  store.openSession = id => { opened.push(id); store.activeSessionId = id; };
  page.openSessionInStack('b/previous');
  page.openSubSessionPage('a/job', 'newSubSession');
  page.handleHardwareKeyEvent(key('K'));
  page.openSessionInStack('b/result');
  assert.ok(page.onBackPress());
  assert.ok(page.onBackPress());
  assert.deepEqual(opened, ['b/previous', 'b/result']);
  assert.ok(page.onBackPress());
  assert.equal(page.topRoute().sessionId, 'b/previous');
  assert.deepEqual(opened, ['b/previous', 'b/result', 'b/previous']);
  assert.ok(page.onBackPress());
  assert.equal(page.onBackPress(), false);
});

test('the legacy sub-session form still returns to the list with no extra step', () => {
  const { page, store } = phone(false);
  page.openSubSessionPage('a/job', 'newSubSession');
  page.handleHardwareKeyEvent(key('K'));
  assert.ok(page.onBackPress());
  assert.ok(page.onBackPress());
  assert.equal(store.activeSessionId, null);
  assert.equal(page.onBackPress(), false);
});

test('returning to a session from its project search leaves the search step on that page', () => {
  const { page, backSteps } = phone();
  const { YuyuSearchPage } = load('yuyu/parity/YuyuSearchPage.ets', {
    ...parts, backSteps, PersistentStorage: { persistProp() {} }, emptyInstanceSnapshot: () => ({}),
  });
  const search = Object.assign(new YuyuSearchPage.struct(), { refresh() {}, search() {}, remember() {} });
  page.openSessionInStack('a/job');
  const session = page.topRoute();
  page.handleHardwareKeyEvent(key('K'));
  const route = page.topRoute();
  search.aboutToAppear();
  search.query = 'outer';
  search.searchProject({ hostId: 'a', id: '/work', title: 'Project' });
  search.change('inside');
  page.shellNav(route.id).openSession('a', 'a/job');
  assert.equal(page.topRoute(), session);
  assert.equal(page.onBackPress(), true);
  assert.equal(page.topRoute(), route);
  assert.equal(search.project?.path, '/work');
  assert.equal(search.query, 'inside');
  assert.equal(page.onBackPress(), true);
  assert.equal(search.project, undefined);
  assert.equal(search.query, 'outer');
  assert.equal(page.onBackPress(), true);
  assert.equal(page.topRoute(), undefined);
  search.aboutToDisappear();
});

test('reused pages only take their own steps even with newer steps on a hidden page', () => {
  const { page, backSteps } = phone();
  const log = [];
  const step = name => {
    const id = backSteps.open(() => { backSteps.close(id); log.push(name); });
  };
  page.pushShell({ kind: 'search' });
  const search = page.topRoute();
  step('project');
  page.pushShell({ kind: 'computers' });
  const computers = page.topRoute();
  step('computer');
  page.pushShell({ kind: 'search' });
  assert.equal(page.topRoute(), search);
  step('latest');
  const menu = backSteps.open(() => { backSteps.close(menu); log.push('menu'); }, true, true);
  assert.ok(page.onBackPress());
  assert.ok(page.onBackPress());
  assert.ok(page.onBackPress());
  assert.deepEqual(log, ['menu', 'latest', 'project']);
  assert.ok(page.onBackPress());
  assert.equal(page.topRoute(), computers);
  assert.ok(page.onBackPress());
  assert.deepEqual(log, ['menu', 'latest', 'project', 'computer']);
  assert.ok(page.onBackPress());
  assert.equal(page.topRoute(), undefined);
});

function notificationSettings(width, enabled = true) {
  let host;
  const { SettingsPage } = load('pages/SettingsPage.ets', {
    ...kit, ...trail, IOS_PARITY_UI: enabled, getAppVersionName: () => '1', getAppVersionCode: () => 1,
    deviceInfo: {}, HostNotificationsSettingsPage(props) { host = props; },
  });
  const settings = Object.assign(Object.create(SettingsPage.struct.prototype), { livePalette: () => ({}) });
  const { page } = phone(enabled, {
    $settingsSubPage: 'hostNotifications', $settingsTrail: ['notifications'], $settingsNotifHostId: 'a',
    SettingsPage(props) {
      Object.assign(settings, props);
      settings.build();
    },
  });
  page.viewportWidth = width;
  page.openSettings('notifications');
  const first = page.topRoute();
  page.settingsScroll.moved('notifications', 71);
  page.settingsSubPage = 'hostNotifications';
  page.settingsTrail = ['notifications'];
  page.settingsNotifHostId = 'a';
  if (enabled) {
    page.handleHardwareKeyEvent(key('K'));
    page.openSettings('appearance');
    assert.ok(page.onBackPress());
    assert.ok(page.onBackPress());
    assert.equal(page.topRoute(), first);
    assert.equal(page.settingsSubPage, 'hostNotifications');
    assert.equal(page.settingsNotifHostId, 'a');
    assert.deepEqual(page.settingsTrail, ['notifications']);
  }
  page.build = () => page.ShellSettings(first);
  textOn(page);
  assert.equal(host.hostId, 'a');
  assert.equal(settings.splitRole, !enabled && width === 1366 ? 'detail' : 'full');
  return { page, settings, first, host };
}

test('the computer notification arrow restores its parent and scroll after search on both widths', () => {
  for (const width of [390, 1366]) {
    const { settings, host } = notificationSettings(width);
    host.onBack();
    assert.equal(settings.effectiveSubPage(), 'notifications');
    assert.deepEqual(settings.trail, []);
    assert.equal(settings.scroll.offsetOf('notifications'), 71);
  }
});

test('system back keeps the actual notification parent even beside the settings list', () => {
  for (const width of [390, 1366]) {
    const { page, first } = notificationSettings(width);
    assert.ok(page.onBackPress());
    assert.equal(page.topRoute(), first);
    assert.equal(page.settingsSubPage, 'notifications');
    assert.deepEqual(page.settingsTrail, []);
    assert.equal(page.settingsScroll.offsetOf('notifications'), 71);
    assert.ok(page.onBackPress());
    assert.equal(page.topRoute(), undefined);
  }
});

test('wide shell tabs keep the detail arrow and hide the legacy settings sidebar toggle', () => {
  const { settings, page } = notificationSettings(1366, true);
  page.settingsSubPage = settings.subPage = 'appearance';
  assert.equal(settings.showDetailBackButton(), true);
  assert.equal(page.showsDetailSidebarToggleOverlay(), false);
  page.settingsTrail = settings.trail = ['none'];
  assert.equal(settings.showDetailBackButton(), true);
  assert.equal(page.showsDetailSidebarToggleOverlay(), false);
  const legacy = notificationSettings(1366, false);
  legacy.page.settingsSubPage = legacy.settings.subPage = 'appearance';
  assert.equal(legacy.settings.showDetailBackButton(), false);
  assert.equal(legacy.page.showsDetailSidebarToggleOverlay(), true);
  legacy.page.settingsTrail = legacy.settings.trail = ['none', 'appearance'];
  assert.equal(legacy.settings.showDetailBackButton(), true);
  assert.equal(legacy.page.showsDetailSidebarToggleOverlay(), false);
});

test('legacy settings still treat the single step beside the list as its root', () => {
  const { settings, host } = notificationSettings(1366, false);
  host.onBack();
  assert.equal(settings.effectiveSubPage(), 'account');
  const narrow = notificationSettings(390, false);
  narrow.host.onBack();
  assert.equal(narrow.settings.effectiveSubPage(), 'notifications');
});

for (const routed of [true, false]) {
  test('detaching a session during ' + (routed ? 'route' : 'split') + ' updates never passes null to the detail', () => {
    let detail;
    const { page, store } = phone(true, { SessionDetailPage(props) { detail = props; } });
    page.viewportWidth = 749;
    const route = { kind: 'session', id: 1, sessionId: 'a/job' };
    page.build = () => routed ? page.ActiveNavRoute(route) : page.SplitDetailSlot();
    // The guard is drawn first. ArkUI can update a child's props again as the old store closes.
    let active = true;
    Object.defineProperty(store, 'activeSessionId', { enumerable: false, get() {
      if (!active) return null;
      active = false;
      return route.sessionId;
    } });
    textOn(page);
    assert.equal(detail.sessionId, '');
  });
}

test('a detail update with no session does not resolve a computer or reopen watches', () => {
  const { SessionDetailPage } = load('pages/SessionDetailPage.ets', { ...parts, IOS_PARITY_UI: true });
  for (const sessionId of [null, '']) {
    const detail = Object.assign(Object.create(SessionDetailPage.struct.prototype), {
      sessionId, store: {}, threadRefs: { sync: () => assert.fail('detached references') },
      syncGitWatch: () => assert.fail('detached Git watch'),
    });
    detail.resetScroll();
    detail.syncThreadRefs();
    detail.store.activeSummary = { hostId: 'next' };
    assert.equal(detail.resolvedHostId(), '');
  }
});

function taskDetails(enabled = true) {
  let props;
  const { page, store, securityLock } = phone(enabled, { TaskScreen(value) { props = value; } });
  const { TaskScreen } = load('pages/TaskScreen.ets', {
    ...kit, ...load('theme/WorkflowStrings.ets', kit), ...load('theme/PinStrings.ets'),
    IOS_PARITY_UI: enabled, workflowLocaleName: () => '',
  });
  page.build = () => page.ShellLayout();
  const task = { id: 'same', hostId: 'b', status: 'done', title: 'Reviewed' };
  store.tasks = [{ ...task, hostId: 'a' }, task];
  store.taskViewFor = () => undefined;
  store.loadTaskView = async () => {};
  const draw = () => {
    textOn(page);
    const detail = Object.assign(new TaskScreen.struct(), props);
    detail.showsLost = () => false;
    detail.getUIContext = () => ({
      getComponentUtils: () => ({ getRectangleById: () => ({ size: { width: 80, height: 40 }, windowOffset: { x: 0, y: 0 } }) }),
      getFocusController: () => ({ clearFocus() {} }), px2vp: v => v,
    });
    detail.showInitialActions();
    return detail;
  };
  return { page, store, securityLock, task, draw };
}

test('a task long press opens its actions once, even when the detail is drawn again or reused', () => {
  for (const kind of ['library', 'tasks']) {
    const { page, draw } = taskDetails();
    page.pushShell({ kind });
    const nav = page.shellNav(page.topRoute().id);
    nav.openTask('b', 'same', true);
    const route = page.topRoute();
    const detail = draw();
    assert.equal(detail.hostId, 'b');
    assert.equal(detail.menuOpen, true);
    detail.menuOpen = false;
    detail.showInitialActions();
    assert.equal(detail.menuOpen, false);
    assert.equal(draw().menuOpen, false);
    page.pushShell({ kind });
    page.shellNav(page.topRoute().id).openTask('b', 'same', true);
    assert.equal(page.topRoute().id, route.id);
    assert.equal(draw().menuOpen, true);
    page.popRoute();
    page.shellNav(page.topRoute().id).openTask('b', 'same');
    const plain = draw();
    assert.equal(plain.menuOpen, false);
    plain.openMenu('more');
    assert.equal(plain.menuOpen, true);
  }
});

test('the classic task screen retains its manually opened menu', () => {
  const { page, draw } = taskDetails(false);
  page.shellNav().openTask('b', 'same', true);
  const detail = draw();
  assert.equal(detail.menuOpen, false);
  detail.openMenu('more');
  assert.equal(detail.menuOpen, true);
});

test('a pending task menu waits for its own summary and expires when the route leaves or locks', () => {
  for (const until of ['ready', 'back', 'lock']) {
    const { page, store, task, draw, securityLock } = taskDetails();
    store.tasks.pop();
    page.shellNav().openTask('b', 'same', true);
    const detail = draw();
    assert.equal(detail.menuOpen, false);
    if (until === 'back') page.popRoute();
    if (until === 'lock') securityLock.isLocked = true;
    store.tasks.push(task);
    detail.showInitialActions();
    assert.equal(detail.menuOpen, until === 'ready');
  }
});

function teamDrawer(result = 'opened') {
  const servers = ['first', 'other'].map(id => ({ id, origin: 'https://' + id + '.example' }));
  const teams = { servers: servers.map(({ id }) => ({
    serverId: id, accountId: id + '-member', teams: [{ teamId: 'shared' }],
  })) };
  const opened = [];
  const openTeam = (...pair) => { opened.push(pair); return result; };
  const instanceStore = {
    listInstances: () => servers, activeInstance: () => servers[0], canSelectInstance: () => true,
    currentCertAlert: () => instance.certAlert,
  };
  const accountSession = { state: { status: 'signedIn' }, sessionGeneration: 1 };
  const securityLock = { isLocked: false, lockCount: 0 };
  const context = { TEAM_INSTANCES: true, instanceStore, openTeam, accountSession, securityLock, yuyuInstanceCopy };
  const { selectPickerTeam } = load('components/ComputerPicker.ets', { ...kit, ...context });
  const { page, instance, store } = phone(true, {
    ...context, teamDesk: () => ({ state: () => teams }), selectPickerTeam,
  });
  Object.assign(instance, { instances: [...servers], leavingId: '' });
  page.teamState = teams;
  store.showToast = () => {};
  page.navStack = [{ kind: 'parity', id: 17 }];
  const nav = page.shellNav(17);
  const pick = (server = 'other', team = 'shared') => nav.openTeam(server, team);
  return { pick, page, opened, servers, teams, instance, instanceStore, store, accountSession, securityLock };
}

test('a managed team refusal preserves the current session and navigation stack', () => {
  const copy = yuyuInstanceCopy('en');
  for (const [alreadyLocked, result, reason] of [
    [true, 'managed_locked', copy.errorManagedLock],
    [false, 'managed_locked', copy.errorManagedLock],
    [false, 'not_found', copy.errorTeamUnavailable],
  ]) {
    const { pick, page, opened, store, instanceStore, teams } = teamDrawer(result);
    if (alreadyLocked) teams.servers.pop();
    const notices = [];
    store.showToast = message => notices.push(message);
    store.activeSessionId = 'a/job';
    instanceStore.canSelectInstance = id => id !== 'other' || !alreadyLocked;
    assert.equal(pick(), false);
    assert.deepEqual(opened, alreadyLocked ? [] : [['other', 'shared']]);
    assert.equal(store.activeSessionId, 'a/job');
    assert.deepEqual(page.navStack, [{ kind: 'parity', id: 17 }]);
    assert.deepEqual(notices, [reason]);
  }
});

test('the computer drawer clears the old stack only after opening the selected server and team', () => {
  for (const id of ['other', 'first']) {
    const { page, opened, pick, store } = teamDrawer();
    store.closeSession = () => assert.deepEqual(opened, [[id, 'shared']]);
    assert.equal(pick(id), true);
    assert.deepEqual(opened, [[id, 'shared']]);
    assert.deepEqual(page.navStack, []);
    pick(id);
    assert.equal(opened.length, 1);
  }
});

test('the computer drawer checks a changed certificate at the current origin without switching or clearing', () => {
  const { page, opened, pick, instance, servers } = teamDrawer();
  servers[1] = { ...servers[1], origin: 'https://current.example' };
  instance.certAlert = { recordId: 'other' };
  pick();
  assert.equal(page.certOverlayOrigin, 'https://current.example');
  assert.ok(page.certOverlayOpen && page.certOverlayAutoProbe && page.certOverlayReverify);
  assert.deepEqual(opened, []);
  assert.equal(page.navStack.length, 1);
});

test('the computer drawer rejects a stale team, server or owner before clearing the stack', () => {
  for (const invalidate of [
    ({ servers }) => servers.pop(),
    ({ instance }) => { instance.leavingId = 'other'; },
    ({ teams }) => { teams.servers[1].teams = []; },
    ({ accountSession }) => accountSession.sessionGeneration++,
    ({ securityLock }) => { securityLock.isLocked = true; },
  ]) {
    const drawer = teamDrawer();
    invalidate(drawer);
    drawer.pick();
    assert.deepEqual(drawer.opened, []);
    assert.equal(drawer.page.navStack.length, 1);
  }
});

test('checking server eligibility cannot finish a team switch under a different owner, lock or server', () => {
  for (const invalidate of [
    ({ accountSession }) => accountSession.sessionGeneration++,
    ({ securityLock }) => { securityLock.isLocked = true; },
    ({ securityLock }) => { securityLock.lockCount = 1; },
    ({ servers }) => servers.pop(),
    ({ teams }) => { teams.servers[1].accountId = 'replaced'; },
    ({ teams }) => { teams.servers[1].teams = []; },
    ({ instance }) => { instance.certAlert = { recordId: 'other' }; },
  ]) {
    const drawer = teamDrawer();
    let checked = false;
    drawer.instanceStore.canSelectInstance = () => { checked = true; invalidate(drawer); return true; };
    drawer.store.closeSession = () => assert.fail('closed the current session');
    assert.equal(drawer.pick(), false);
    assert.ok(checked);
    assert.equal(drawer.page.navStack.length, 1);
    assert.deepEqual(drawer.opened, []);
  }
});

test('a library artifact closes only its own route before opening the owner session', () => {
  let viewer;
  const { page, store } = phone(true, { ArtifactViewerPage(props) { viewer = props; } });
  page.build = () => page.ShellLayout();
  page.pushShell({ kind: 'artifacts', destination: 'all' });
  const list = page.topRoute();
  page.shellNav(list.id).openArtifact({ hostId: 'b', id: 'report', sessionId: 'job' });
  textOn(page);
  viewer.onClose();
  viewer.onOpenSession('b/job');
  assert.equal(store.activeSessionId, 'b/job');
  assert.equal(page.topRoute()?.sessionId, 'b/job');
  page.popRoute();
  assert.equal(page.topRoute()?.id, list.id);
});

test('wide settings opened from You or Search keep the top back arrow while legacy split stays unchanged', () => {
  const { SettingsPage } = load('pages/SettingsPage.ets', {
    ...kit, ...trail, IOS_PARITY_UI: true, getAppVersionName: () => '1', getAppVersionCode: () => 1, deviceInfo: {},
  });
  for (const source of ['you', 'search']) {
    const settings = Object.assign(Object.create(SettingsPage.struct.prototype), { livePalette: () => ({}) });
    const { page } = phone(true, {
      $settingsSubPage: 'none', $settingsTrail: [], $settingsNotifHostId: '',
      SettingsPage(props) {
        Object.assign(settings, props);
        settings.subPage = page.settingsSubPage;
        settings.trail = page.settingsTrail;
      },
    });
    page.viewportWidth = 1366;
    page.sidebarOpenWide = true;
    page.pushShell({ kind: source });
    const origin = page.topRoute();
    page.openSettings('appearance');
    const route = page.topRoute();
    page.build = () => page.ShellSettings(route);
    textOn(page);
    assert.equal(settings.splitRole, 'full', source);
    assert.deepEqual(page.settingsTrail, []);
    assert.equal(settings.showDetailBackButton(), true, source);
    assert.equal(page.showsDetailSidebarToggleOverlay(), false, source);
    settings.openSub('appIcon');
    page.settingsSubPage = settings.subPage;
    page.settingsTrail = settings.trail;
    assert.equal(settings.showDetailBackButton(), true, source);
    assert.equal(page.onBackPress(), true);
    assert.equal(page.topRoute(), route);
    assert.equal(page.settingsSubPage, 'appearance');
    assert.deepEqual(page.settingsTrail, []);
    assert.equal(page.onBackPress(), true);
    assert.equal(page.topRoute(), origin);
  }
  const legacySettings = Object.assign(Object.create(load('pages/SettingsPage.ets', {
    ...kit, ...trail, IOS_PARITY_UI: false, getAppVersionName: () => '1', getAppVersionCode: () => 1, deviceInfo: {},
  }).SettingsPage.struct.prototype), { livePalette: () => ({}) });
  const { page: legacy } = phone(false, {
    $settingsSubPage: 'none', $settingsTrail: [], $settingsNotifHostId: '',
    SettingsPage(props) {
      Object.assign(legacySettings, props);
      legacySettings.subPage = legacy.settingsSubPage;
      legacySettings.trail = legacy.settingsTrail;
    },
  });
  legacy.viewportWidth = 1366;
  legacy.sidebarOpenWide = true;
  legacy.openSettings('appearance');
  legacy.build = () => legacy.ShellSettings(legacy.topRoute());
  textOn(legacy);
  assert.equal(legacySettings.splitRole, 'detail');
  assert.equal(legacySettings.showDetailBackButton(), false);
  assert.equal(legacy.showsDetailSidebarToggleOverlay(), true);
});

test('routine repair pushes the global create route with full callbacks and keeps detail scroll and expanded cards on Back', async () => {
  let composerProps;
  const { page, store } = phone(true, {
    NewSessionPage(props) { composerProps = props; },
    YuyuRoutineCardPage(props) { return props; },
  });
  store.workflowOwner = () => 'account';
  page.build = () => page.ShellLayout();

  // From the Routines tab root on both phone and wide tablet, nav.newSession pushes kind: 'create' with projectPath.
  for (const width of [390, 1366]) {
    composerProps = undefined;
    page.viewportWidth = width;
    page.sidebarOpenWide = true;
    page.selectShellTab(2);
    textOn(page);
    page.shellNav().newSession('a', '/work/app');
    textOn(page);
    assert.equal(page.topRoute()?.kind, 'create');
    assert.equal(page.topRoute()?.hostId, 'a');
    assert.equal(page.topRoute()?.projectPath, '/work/app');
    assert.equal(page.topRoute()?.noProject, false);
    assert.ok(composerProps, 'NewSessionPage must mount in the detail slot');
    for (const cb of ['onBack', 'onCreated', 'onCreatedTask', 'onOpenWorkflowLibrary', 'onOpenSession',
      'onOpenWorktreeSettings', 'onOpenManageAgents', 'onOpenArtifact', 'onOpenArtifactsTab', 'onAddComputer']) {
      assert.equal(typeof composerProps[cb], 'function', cb);
    }
    const rootSlot = all(page, 'Column').find(node => node.id?.[0] === 'shell-root');
    const detailSlot = all(page, 'Column').find(node => node.id?.[0] === 'shell-detail');
    assert.equal(detailSlot.visibility[0], 'Visibility.Visible');
    assert.equal(rootSlot.visibility[0], width === 1366 ? 'Visibility.Visible' : 'Visibility.None');
    composerProps.onOpenManageAgents('a', 'codex');
    assert.equal(page.topRoute()?.kind, 'host_agent_detail');
    assert.equal(page.topRoute()?.agentId, 'codex');
    assert.equal(page.onBackPress(), true);
    assert.equal(page.topRoute()?.kind, 'create');
    composerProps.onCreatedTask('a', 'task-1');
    assert.equal(page.topRoute()?.kind, 'task_detail');
    assert.equal(page.topRoute()?.taskId, 'task-1');
    page.clearRoutes();
  }

  // From routine_detail, pushing create via repair keeps routine_detail mounted underneath so Back preserves state.
  let detailProps;
  const { page: detailHost, store: detailStore } = phone(true, {
    NewSessionPage(props) { composerProps = props; },
    YuyuRoutineCardPage(props) { detailProps = props; },
  });
  detailStore.workflowOwner = () => 'account';
  detailHost.build = () => detailHost.ShellLayout();
  detailHost.openRoutine('a', 'daily');
  const detailRoute = detailHost.topRoute();
  textOn(detailHost);
  assert.equal(typeof detailProps.onRepair, 'function');
  detailProps.onRepair('a', null);
  const createRoute = detailHost.topRoute();
  textOn(detailHost);
  assert.equal(createRoute.kind, 'create');
  assert.equal(createRoute.hostId, 'a');
  assert.equal(createRoute.noProject, true);
  assert.equal(createRoute.projectPath, undefined);
  assert.deepEqual(detailHost.shellDetails(), [detailRoute, createRoute]);
  composerProps.onOpenManageAgents('a', 'codex');
  assert.deepEqual(detailHost.shellDetails(), [detailRoute, detailHost.topRoute()]);
  assert.equal(detailHost.onBackPress(), true);
  assert.equal(detailHost.onBackPress(), true);
  assert.equal(detailHost.topRoute(), detailRoute);
});

test('a cold routine run backfills only its own Library stack without replacing the reading position', () => {
  const { page, store } = phone();
  page.routeExternalDeepLink({ kind: 'routine', hostId: 'a', sessionId: 'run' });
  const leaf = page.topRoute();
  assert.equal(page.currentTab, 2);
  assert.equal(page.navStack[0].parity.kind, 'routines');
  assert.equal(leaf.sessionId, 'a/run');
  const session = { hostId: 'b', origin: 'routine', routine: { routineId: 'nightly' } };
  store.findSession = () => session;
  page.backfillRoutine();
  assert.equal(page.navStack.length, 2);
  session.hostId = 'a';
  page.syncStatusBar = () => {};
  page.storeChanged();
  page.storeChanged();
  assert.equal(page.topRoute(), leaf);
  assert.equal(page.navStack.length, 3);
  assert.equal(page.navStack[1].routineId, 'nightly');
});

test('only the matching Bot scope and the unique waiting widget row open in Inbox', () => {
  const { page, store, link } = phone(true, {
    sessionCardFeed: { destination: () => ({ sessionId: 'a/run' }) },
  });
  store.globalNeedItems = () => [
    { hostId: 'a', botId: 'same', botHomeHostId: 'b', id: 'run1' },
    { hostId: 'b', botId: 'same', botHomeHostId: 'a', id: 'run2' },
  ];
  page.openWaiting('b', 'same');
  assert.equal(page.overviewRoute.targetId, 'run1');
  assert.equal(page.overviewRoute.hostId, 'a');
  page.openWaiting();
  assert.equal(page.overviewRoute.targetId, undefined);
  link({ kind: 'session', sessionId: 'a/run', cardOwner: 'me', inbox: true });
  assert.equal(page.overviewRoute.targetId, 'a/run');
  assert.equal(page.overviewRoute.hostId, 'a');
});

/** A phone, or a tablet when `split`, whose pages hand over what they were given. */
function heldPages(names, split = false) {
  const shown = {};
  const made = phone(true, { taskDocumentOwner: () => 'account',
    ...Object.fromEntries(names.map(name => [name, props => { shown[name] = props; }])) });
  const { page, store } = made;
  Object.assign(store, { workflowOwner: () => 'account', newSessionText: () => '' });
  if (split) Object.assign(page, { viewportWidth: 1280 });
  page.build = () => split ? page.SplitDetailSlot() : page.CompactShellSlot();
  return { ...made, show: name => { textOn(page); return shown[name]; } };
}

test('a page that hears back once it was left or covered closes only itself', () => {
  const { page, show } = heldPages(['TaskDocumentScreen']);
  page.openTask('a', 't1');
  const task = page.topRoute();
  const open = () => {
    page.openTaskDocument('a', 't1', 'art', 1, 'Plan', 'r1');
    return show('TaskDocumentScreen').onBack;
  };

  open()();
  assert.deepEqual(page.navStack, [task]);

  // Back while the approval was on its way.
  const left = open();
  page.popRoute();
  left();
  assert.deepEqual(page.navStack, [task]);

  // A notification opened its session over the document.
  const covered = open();
  page.openSessionInStack('a/s1');
  const session = page.topRoute();
  covered();
  assert.deepEqual(page.navStack, [task, session]);
});

test('a routine opens in place of its form, not over the page the user went on to', () => {
  const { page, show } = heldPages(['NewRoutinePage']);
  const routine = { hostId: 'a', id: 'r1' };
  page.pushShell({ kind: 'routines' });
  const list = page.topRoute();
  const open = () => {
    page.openNewRoutine(undefined, undefined, 'a');
    return show('NewRoutinePage').onCreated;
  };

  const left = open();
  page.popRoute();
  left(routine);
  assert.deepEqual(page.navStack, [list]);

  const covered = open();
  page.openSessionInStack('a/s1');
  const session = page.topRoute();
  covered(routine);
  assert.deepEqual(page.navStack, [list, session]);
  page.popRoute();

  open()(routine);
  assert.deepEqual(page.navStack.map(route => [route.kind, route.routineId]), [['parity', undefined], ['routine_detail', 'r1']]);
});

test('a session or task started beside a recent one does not take its place', () => {
  for (const [name, args] of [['onCreated', ['a/new']], ['onCreatedTask', ['a', 'made']]]) {
    const { page, store, show } = heldPages(['NewSessionPage'], true);
    page.openNewSession('a', '/work');
    const start = show('NewSessionPage')[name];
    page.openSessionInStack('a/old');
    const session = page.topRoute();
    start(...args);
    assert.deepEqual(page.navStack, [session], name);
    assert.equal(store.activeSessionId, 'a/old', name);

    page.openNewSession('a', '/work');
    show('NewSessionPage')[name](...args);
    assert.equal(page.navStack.length, 2, name);
    assert.equal(page.topRoute().sessionId ?? page.topRoute().taskId, args.at(-1), name);
  }
});

test('a removed Bot takes only its own chat with it', () => {
  const { page, store, show } = heldPages(['BotSettingsPage', 'SessionDetailPage']);
  const settings = () => {
    page.openBotSettings('a', 'bot');
    return show('BotSettingsPage').onDeleted;
  };
  page.openSessionInStack('a/s1');
  const session = page.topRoute();
  page.openBot('a', 'bot');
  settings()();
  assert.deepEqual(page.navStack, [session]);
  assert.equal(store.activeSessionId, 'a/s1');

  // Its chat was open over the session, which shows again.
  page.openBotChat('a', 'bot');
  store.activeSessionId = 'a/chat';
  settings()();
  assert.deepEqual(page.navStack, [session]);
  assert.equal(store.activeSessionId, 'a/s1');

  // Moving a Bot takes a while: the session opened since stays open.
  const moved = settings();
  page.popRoute();
  page.openSessionInStack('a/s2');
  const other = page.topRoute();
  moved();
  assert.equal(page.topRoute(), other);
  assert.equal(store.activeSessionId, 'a/s2');

  page.clearRoutes();
  page.openBotChat('a', 'bot');
  store.activeSessionId = 'a/chat';
  settings()();
  assert.deepEqual(page.navStack, []);
  assert.equal(store.activeSessionId, null);
});

test('every page closes by its own route', () => {
  const source = readFileSync(new URL('../main/ets/pages/Index.ets', import.meta.url), 'utf8');
  for (const name of ['ShellSettings(route: NavRoute)', 'ActiveNavRoute(route: NavRoute)', 'FullScreenSlot()']) {
    const from = source.indexOf(`  private ${name} {\n`);
    assert.ok(from > 0, name);
    const body = source.slice(from, source.indexOf('\n  }\n', from));
    assert.doesNotMatch(body, /this\.popRoute\(\)/, name);
    assert.match(body, /this\.closePage\(route\)/, name);
  }
});

test('a completed child form only opens its session while it is the current page', () => {
  for (const state of ['front', 'covered', 'gone', 'replacement', 'account']) {
    const { page, store, show, accountSession } = heldPages(['NewSubSessionPage']);
    page.openSubSessionPage('a/parent', 'newSubSession');
    const form = page.topRoute();
    const done = show('NewSubSessionPage').onCreated;
    if (state === 'covered') page.openSessionInStack('b/other');
    if (state === 'gone' || state === 'replacement') page.popRoute();
    if (state === 'replacement') page.openSubSessionPage('a/parent', 'newSubSession');
    if (state === 'account') accountSession.sessionGeneration++;
    const stack = page.navStack;
    const current = page.topRoute();
    page.sidebarOpenCompact = state === 'gone';
    done('a/child');
    if (state === 'front') {
      assert.equal(page.topRoute().sessionId, 'a/child');
      assert.equal(store.activeSessionId, 'a/child');
    } else {
      assert.equal(page.topRoute(), current, state);
      assert.notEqual(store.activeSessionId, 'a/child');
      if (state !== 'covered') assert.equal(page.navStack, stack, state);
      if (state === 'gone') assert.equal(page.sidebarOpenCompact, true);
    }
    if (state !== 'account') assert.ok(!page.navStack.includes(form));
  }
});

test('covering a child form keeps its draft until its own route is removed', () => {
  const { page, show } = heldPages(['NewSubSessionPage'], true);
  page.openSubSessionPage('a/parent', 'newSubSession');
  let discarded = 0;
  const saved = { discard() { discarded++; } };
  show('NewSubSessionPage').formForRoute(saved);
  page.openSessionInStack('b/other');
  page.onNavStackChanged();
  page.popRoute();
  page.onNavStackChanged();
  assert.equal(show('NewSubSessionPage').formForRoute({}), saved);
  assert.equal(discarded, 0);
  page.popRoute();
  page.onNavStackChanged();
  assert.equal(discarded, 1);
});

const { NewSubSessionPage } = load('pages/NewSubSessionPage.ets', { ...kit, ...subDraft, attachmentsReady });

function sendingChild(split) {
  const { page, store, show, accountSession } = heldPages(['NewSubSessionPage'], split);
  const answer = Promise.withResolvers();
  const opened = [];
  Object.assign(store, {
    findSession: id => ({ id, agentId: 'agent' }), hostAgentsByHost: { a: [{ id: 'agent' }] },
    agentOptionsByHost: { a: [] }, hostSignal: () => 'connected', isOfficialDisabled: () => false,
    refreshHostAgents() {}, refreshHostModelProviders() {}, refreshAgentOptions: async () => true,
    defaultProviderView: () => null,
    workflowOwner: () => 'owner',
    draftsMap: new Map(),
    boxesMap: new Map(),
    openDraftBox(id, host) {
      let box = store.boxesMap.get(id);
      if (!box) {
        box = new AttachmentDraft(host, [], {}, () => {
          const prev = store.draftsMap.get(id) ?? { text: '' };
          store.draftsMap.set(id, { ...prev, attachments: box.records() });
        });
        store.boxesMap.set(id, box);
      }
      return box;
    },
    closeDraftBox() {},
    draftText(id) { return store.draftsMap.get(id)?.text ?? ''; },
    draftOptions(id) { return store.draftsMap.get(id)?.options; },
    setDraft(id, text) {
      const prev = store.draftsMap.get(id) ?? { text: '' };
      store.draftsMap.set(id, { ...prev, text });
    },
    setDraftOptions(id, options) {
      const prev = store.draftsMap.get(id) ?? { text: '' };
      store.draftsMap.set(id, { ...prev, options });
    },
    clearSentDraft(id) {
      store.setDraft(id, '');
      store.setDraftOptions(id, undefined);
    },
    prepareDraftSend: () => true,
    draftGuard(id) {
      const snap = store.draftsMap.get(id);
      return () => store.draftsMap.get(id) === snap;
    },
    sendOnce: () => answer.promise,
    openSession(id) { opened.push(id); store.activeSessionId = id; },
  });
  page.openSubSessionPage('a/parent', 'newSubSession');
  const route = page.topRoute();
  const mount = () => open(NewSubSessionPage, show('NewSubSessionPage'));
  const first = mount();
  first.prompt = 'Build';
  const sent = first.send();
  assert.equal(first.starting, true);
  first.aboutToDisappear();
  page.openSessionInStack('b/other');
  page.onNavStackChanged();
  const back = () => { page.popRoute(); page.onNavStackChanged(); };
  const finish = async () => { answer.resolve('a/child'); await sent; };
  return { page, store, route, mount, back, finish, opened, accountSession };
}

test('a child sent before a notification opens after remounting the same pending form', async () => {
  for (const split of [false, true]) {
    const f = sendingChild(split);
    f.back();
    assert.equal(f.mount().starting, true);
    await f.finish();
    assert.equal(f.page.topRoute().sessionId, 'a/child');
    assert.equal(f.store.activeSessionId, 'a/child');
    assert.deepEqual(f.opened, ['b/other', 'a/child']);
  }
});

test('a covered child receipt waits for its own route, including across unlock', async () => {
  for (const locked of [false, true]) {
    const f = sendingChild(false);
    f.page.security.locked = locked;
    await f.finish();
    f.page.security.locked = false;
    f.page.onSecurityChange();
    assert.equal(f.store.activeSessionId, 'b/other');
    assert.ok(f.page.navStack.includes(f.route));
    f.back();
    await settle();
    f.page.onNavStackChanged();
    assert.equal(f.page.topRoute().sessionId, 'a/child');
    assert.equal(f.store.activeSessionId, 'a/child');
    assert.deepEqual(f.opened, ['b/other', 'a/child']);
  }
});

test('a remounted child submission still waits for unlock and respects a replacement draft', async () => {
  for (const change of ['none', 'account', 'gone', 'draft', 'queue']) {
    const f = sendingChild(true);
    f.back();
    const current = f.mount();
    f.page.security.locked = true;
    await f.finish();
    assert.deepEqual(f.opened, ['b/other']);
    if (change === 'account') f.accountSession.sessionGeneration++;
    if (change === 'gone') f.back();
    if (change === 'queue') current.form.draft = new AttachmentDraft('a', [], {}, () => {});
    if (change === 'draft') {
      f.page.childForms.delete(f.route.id);
      f.mount().prompt = 'Another task';
    }
    f.page.security.locked = false;
    f.page.onSecurityChange();
    assert.equal(f.store.activeSessionId === 'a/child', change === 'none', change);
    assert.equal(current.starting, false);
  }
});

test('a child sent from a discarded or replaced shared form cannot open', async () => {
  for (const change of ['gone', 'draft', 'account']) {
    const f = sendingChild(false);
    f.back();
    if (change === 'gone') f.back();
    if (change === 'account') f.accountSession.sessionGeneration++;
    if (change === 'draft') f.page.childForms.delete(f.route.id);
    const next = change === 'draft' ? f.mount() : undefined;
    if (next) next.prompt = 'Keep me';
    await f.finish();
    assert.deepEqual(f.opened, ['b/other']);
    if (next) assert.equal(next.prompt, 'Keep me');
  }
});

test('a late child creation leaves a new draft mounted on the same route', () => {
  for (const split of [false, true]) {
    const { page, store, show } = heldPages(['NewSubSessionPage'], split);
    page.openSubSessionPage('a/parent', 'newSubSession');
    const route = page.topRoute();
    const first = show('NewSubSessionPage');
    const sent = first.onVisit?.();
    page.openSessionInStack('b/other');
    assert.equal(page.popRoute(), true);
    const next = show('NewSubSessionPage');
    const editing = next.onVisit?.();
    first.onCreated('a/first', sent);
    assert.equal(page.topRoute(), route);
    assert.notEqual(store.activeSessionId, 'a/first');
    next.onCreated('a/second', editing);
    assert.equal(page.topRoute().sessionId, 'a/second');
    assert.equal(store.activeSessionId, 'a/second');
  }
});

test('removing a Bot reveals the previous chat even when both hosts use the same Bot ID', () => {
  for (const id of ['same', 'other']) {
    const { page, store, show } = heldPages(['BotSettingsPage', 'BotChatPage']);
    page.openBotChat('a', 'same', 'side');
    const previous = page.topRoute();
    page.openBotChat('b', id, 'main');
    store.activeSessionId = 'b/thread';
    page.openBotSettings('b', id);
    show('BotSettingsPage').onDeleted();
    assert.deepEqual(page.navStack, [previous]);
    assert.deepEqual([page.activeBotHostId, page.activeBotId], ['a', 'same']);
    assert.equal(show('BotChatPage').chatId, 'side');
    assert.equal(store.activeSessionId, null);
  }
});

test('unlock consumes a child receipt only for the same submission and account', () => {
  for (const change of ['none', 'account', 'visit', 'gone']) {
    const { page, store, show, accountSession } = heldPages(['NewSubSessionPage']);
    page.openSubSessionPage('a/parent', 'newSubSession');
    const form = show('NewSubSessionPage');
    const sent = form.onVisit();
    page.security.locked = true;
    form.onCreated('a/child', sent);
    assert.notEqual(store.activeSessionId, 'a/child');
    if (change === 'visit') form.onVisit();
    if (change === 'account') accountSession.sessionGeneration++;
    if (change === 'gone') page.popRoute();
    page.security.locked = false;
    page.onSecurityChange();
    assert.equal(store.activeSessionId === 'a/child', change === 'none', change);
  }
});

test('ShellNav openBotChat forwards string entryId from inbox without marking fromParitySearch', () => {
  const { page } = phone();
  page.pushShell({ kind: 'need', hostId: 'b', targetId: 'b/s::q', entryId: 'e1' });
  const nav = page.shellNav();
  nav.openBotChat('b', 'helper', 'side', 'e1');
  const route = page.topRoute();
  assert.deepEqual([route.kind, route.hostId, route.botId, route.chatId, route.entryId, route.fromParitySearch],
    ['bot_chat', 'b', 'helper', 'side', 'e1', false]);
});

test('Index blocks unpaired computers across session, need, and external deep links without false alarms on cold start', async () => {
  const { page, store, link } = phone();
  const toasts = [];
  store.showToast = (text, _a, _b, tone) => toasts.push([text, tone]);
  store.hasPairedHost = id => store.hosts.some(h => h.id === id);
  const expected = [targetComputerNotPairedText('en'), 'alert'];

  // 1. Warm app: unpaired targets across openSessionInStack, openNeedItem, openSessionWithExternalPlan, and all 4 deep-link kinds.
  const calls = [
    () => page.openSessionInStack('unpaired/s1'),
    () => page.openSessionWithExternalPlan('unpaired/s1'),
    () => page.openNeedItem({ kind: 'bot_work', hostId: 'unpaired', sessionId: 'unpaired/s1' }),
    () => page.openNeedItem({ kind: 'bot_work', hostId: 'a', botHomeHostId: 'unpaired', botId: 'bot-1' }),
    () => page.openNeedItem({ kind: 'task', hostId: 'unpaired', task: { id: 't1', projectPath: '' } }),
    () => link({ kind: 'session', hostId: 'unpaired', sessionId: 's1' }),
    () => link({ kind: 'task', hostId: 'unpaired', taskId: 't1' }),
    () => link({ kind: 'bot', hostId: 'unpaired', botId: 'bot-1' }),
    () => link({ kind: 'bot', hostId: 'unpaired', botId: 'bot-1', chatId: 'main' }),
    () => link({ kind: 'routine', hostId: 'unpaired', routineId: 'r1' }),
    () => link({ kind: 'routine', hostId: 'unpaired' }),
  ];
  for (const run of calls) {
    toasts.length = 0;
    run();
    assert.equal(page.topRoute(), undefined);
    assert.equal(store.activeSessionId, null);
    assert.deepEqual(toasts, [expected]);
  }

  const coldOpts = {
    ...parts, ...trail, YuyuShellPage, YuyuShellTabs, IOS_PARITY_UI: true,
    accountScopeKey: () => 'account', accountSession: { state: { status: 'signedIn' }, sessionGeneration: 1 },
    securityLock: { isLocked: false, nowMs: () => 1234 },
    teamOverviewRows: () => [], showComputers() {}, emptyInstanceSnapshot: () => ({ activeId: 'first', gate: '', certAlert: null, policy: {} }),
  };
  // 2. Cold start: deep link for a paired host waits for restoreHosts instead of falsely claiming unpaired.
  const cold = launch(coldOpts);
  const coldToasts = [];
  Object.assign(cold.page.store, {
    hosts: [], hostsUnread: false, unreadableHostIds: [],
    hasPairedHost: id => cold.page.store.hosts.some(h => h.id === id),
    findSession: () => undefined, openSession(id) { cold.page.store.activeSessionId = id; },
    showToast: (text, _a, _b, tone) => coldToasts.push([text, tone]),
  });
  cold.page.teamInFrontId = () => '';
  cold.page.pendingDeepLink = JSON.stringify({ link: { kind: 'session', hostId: 'b', sessionId: 's-cold' } });
  cold.page.aboutToAppear();
  // Before restoreHosts finishes, must NOT have toasted not-paired or navigated yet.
  assert.deepEqual(coldToasts, []);
  assert.equal(cold.page.topRoute(), undefined);
  // Paired hosts finish loading from disk -> link opens cleanly without error.
  cold.page.store.hosts = [{ id: 'b' }];
  cold.restored.resolve();
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));
  assert.deepEqual(coldToasts, []);
  assert.equal(cold.page.topRoute()?.sessionId, 'b/s-cold');

  // 3. Cold start: deep link for an unpaired host waits for restoreHosts and then toasts not-paired.
  const coldUnpaired = launch(coldOpts);
  const unpairedToasts = [];
  Object.assign(coldUnpaired.page.store, {
    hosts: [], hostsUnread: false, unreadableHostIds: [],
    hasPairedHost: id => coldUnpaired.page.store.hosts.some(h => h.id === id),
    findSession: () => undefined, openSession(id) { coldUnpaired.page.store.activeSessionId = id; },
    showToast: (text, _a, _b, tone) => unpairedToasts.push([text, tone]),
  });
  coldUnpaired.page.teamInFrontId = () => '';
  coldUnpaired.page.pendingDeepLink = JSON.stringify({ link: { kind: 'task', hostId: 'ghost', taskId: 't1' } });
  coldUnpaired.page.aboutToAppear();
  assert.deepEqual(unpairedToasts, []);
  coldUnpaired.page.store.hosts = [{ id: 'b' }];
  coldUnpaired.restored.resolve();
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));
  assert.deepEqual(unpairedToasts, [expected]);
  assert.equal(coldUnpaired.page.topRoute(), undefined);

  // 3b. Cold start: notification press for a paired host waits for restoreHosts instead of falsely claiming unpaired.
  const coldNotice = launch({ ...coldOpts, resolvePendingPressEnvelope: raw => JSON.parse(raw) });
  const noticeToasts = [];
  Object.assign(coldNotice.page.store, {
    hosts: [], hostsUnread: false, unreadableHostIds: [],
    hasPairedHost: id => coldNotice.page.store.hosts.some(h => h.id === id),
    findSession: () => undefined, openSession(id) { coldNotice.page.store.activeSessionId = id; },
    showToast: (text, _a, _b, tone) => noticeToasts.push([text, tone]),
  });
  coldNotice.page.consumeNotificationAction = Object.getPrototypeOf(coldNotice.page).consumeNotificationAction;
  coldNotice.page.teamInFrontId = () => '';
  coldNotice.page.pendingNotificationAction = JSON.stringify({
    action: 'open', sessionId: 'b/s-notice', entryId: '', itemId: '', requestId: '', replyText: '',
  });
  coldNotice.page.aboutToAppear();
  assert.deepEqual(noticeToasts, []);
  assert.equal(coldNotice.page.topRoute(), undefined);
  coldNotice.page.store.hosts = [{ id: 'b' }];
  coldNotice.restored.resolve();
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));
  assert.deepEqual(noticeToasts, []);
  assert.equal(coldNotice.page.topRoute()?.sessionId, 'b/s-notice');

  // 4. Unreadable pairing store never falsely reports a computer as unpaired.
  toasts.length = 0;
  store.hostsUnread = true;
  page.openSessionInStack('unreadable-host/s1');
  assert.deepEqual(toasts, []);
  assert.equal(page.topRoute()?.sessionId, 'unreadable-host/s1');
  store.hostsUnread = false;
  page.onBackPress();

  store.unreadableHostIds = ['locked-host'];
  page.openSessionInStack('locked-host/s2');
  assert.deepEqual(toasts, []);
  assert.equal(page.topRoute()?.sessionId, 'locked-host/s2');
  store.unreadableHostIds = [];
  page.onBackPress();
});


test('Index opens Home sessions for computers in the list with other_account, removed, or rejected reasons, and rejects absent computers', () => {
  const expected = [targetComputerNotPairedText('en'), 'alert'];
  for (const reason of ['other_account', 'removed', 'rejected']) {
    let home;
    const { page, store } = phone(true, { HomeSessionsTab(props) { home = props; } });
    const toasts = [];
    store.hosts = [{ id: 'a' }, { id: 'b', connectionReason: reason }];
    store.hostById = id => store.hosts.find(h => h.id === id);
    store.hasPairedHost = id => kit.isPairedBotHomeHost(store.hostById(id));
    store.showToast = (text, _a, _b, tone) => toasts.push([text, tone]);
    assert.equal(store.hasPairedHost('b'), false, reason);
    assert.ok(store.hostById('b'), reason);

    page.build = () => page.ShellLayout();
    textOn(page);
    assert.ok(home && typeof home.onSelectSession === 'function', reason);

    // Home session tap for a listed host with connectionReason opens normally with no alert toast.
    home.onSelectSession('b/s-home');
    assert.equal(page.topRoute()?.kind, 'session', reason);
    assert.equal(page.topRoute()?.sessionId, 'b/s-home', reason);
    assert.equal(store.activeSessionId, 'b/s-home', reason);
    assert.deepEqual(toasts, [], reason);
    page.onBackPress();

    // External session plan for the same listed host also opens normally with no alert toast.
    page.openSessionWithExternalPlan('b/s-ext');
    assert.equal(page.topRoute()?.kind, 'session', reason);
    assert.equal(page.topRoute()?.sessionId, 'b/s-ext', reason);
    assert.deepEqual(toasts, [], reason);
    page.onBackPress();

    // openNeedItem for Bot home on that host does NOT toast "not paired", and keeps hasPairedHost guard against opening Bot.
    page.openNeedItem({ kind: 'bot_work', hostId: 'a', botHomeHostId: 'b', botId: 'bot-1' });
    assert.equal(page.topRoute(), undefined, reason);
    assert.deepEqual(toasts, [], reason);

    // Home session tap for a host completely absent from store.hosts toasts not-paired and does not open.
    home.onSelectSession('ghost/s-gone');
    assert.equal(page.topRoute(), undefined, reason);
    assert.equal(store.activeSessionId, null, reason);
    assert.deepEqual(toasts.splice(0), [expected], reason);

    // External session plan for an absent host also toasts not-paired and does not open.
    page.openSessionWithExternalPlan('ghost/s-gone');
    assert.equal(page.topRoute(), undefined, reason);
    assert.equal(store.activeSessionId, null, reason);
    assert.deepEqual(toasts.splice(0), [expected], reason);
  }
});

test('opening remote desktop over existing pages renders FullScreenSlot reactively and survives layout, lock and background changes', () => {
  // Model ArkUI's @BuilderParam behavior: when YuyuWideLayout enters its detail branch while
  // hasDetail stays true, the inline arrow runs only once and mounts whatever @Builder it called.
  // ets-page.mjs re-runs arrows on every draw, so capture the first mounted @Builder method and
  // re-render only that builder across route changes (static regression guard also lives in
  // arkui-bindings.test.mjs).
  {
    const { PanelCover: RemoteDesktopStub } = load('components/BackStep.ets', {
      backSteps: { registerPanel: () => () => {}, notifyCover() {} },
    });
    const { page } = phone(true, { RemoteDesktopPage: RemoteDesktopStub });
    const firstBuilderFor = setup => {
      page.clearRoutes();
      setup();
      page.build = () => page.ShellLayout();
      textOn(page);
      const tabs = mountedComponent(page, YuyuShellTabs);
      let mountedBuilder = '';
      const proto = Object.getPrototypeOf(page);
      const restore = [];
      for (const name of Object.getOwnPropertyNames(proto)) {
        if (!/^[A-Z]/.test(name) || typeof proto[name] !== 'function') continue;
        const orig = page[name];
        page[name] = function (...args) {
          if (!mountedBuilder) mountedBuilder = name;
          return orig.apply(this, args);
        };
        restore.push(() => { delete page[name]; });
      }
      try {
        page.build = () => tabs.detail();
        textOn(page);
      } finally {
        restore.forEach(fn => fn());
      }
      return mountedBuilder;
    };

    // Computer detail -> remote desktop while hasDetail stays true.
    const detailBuilder = firstBuilderFor(() => page.openHostView('a'));
    page.openHostManage('a', 'remoteDesktop');
    page.build = () => page[detailBuilder]();
    textOn(page);
    assert.ok(mountedComponent(page, RemoteDesktopStub),
      `${detailBuilder} must render RemoteDesktopPage when host_desktop is pushed over computer detail`);

    // Reverse: remote desktop opened directly -> another page pushed over it.
    const desktopBuilder = firstBuilderFor(() => page.openHostManage('a', 'remoteDesktop'));
    page.pushShell({ kind: 'search' });
    page.build = () => page[desktopBuilder]();
    textOn(page);
    assert.equal(mountedComponent(page, RemoteDesktopStub), undefined);
    assert.equal(mountedComponent(page, YuyuShellPage)?.route?.kind, 'search',
      `${desktopBuilder} must render a page pushed over host_desktop instead of going blank`);
  }

  // Full shell walk through YuyuShellTabs -> YuyuWideLayout -> ShellDetailSlot.
  let mounts = 0;
  let unmounts = 0;
  const { PanelCover: RemoteDesktopStub } = load('components/BackStep.ets', {
    backSteps: {
      registerPanel: () => {
        mounts++;
        return () => { unmounts++; };
      },
      notifyCover() {},
    },
  });
  const { page, store } = phone(true, { RemoteDesktopPage: RemoteDesktopStub });
  page.build = () => page.ShellLayout();
  textOn(page);
  const slot = id => all(page, 'Column').find(node => node.id?.[0] === 'shell-' + id);

  // 1. Computer detail -> remote desktop -> back returns one step to computer detail.
  page.openHostView('a');
  textOn(page);
  const computerDetail = page.topRoute();
  assert.deepEqual(computerDetail.parity, { kind: 'computers', hostId: 'a' });
  assert.equal(mountedComponent(page, RemoteDesktopStub), undefined);

  page.openHostManage('a', 'remoteDesktop');
  textOn(page);
  const desktop = mountedComponent(page, RemoteDesktopStub);
  assert.ok(desktop);
  assert.equal(desktop.hostId, 'a');
  assert.equal(desktop.setupOnly, false);
  assert.equal(page.wideWindow().fullScreen, true);
  assert.equal(page.statusBarBackground(), LIGHT_PALETTE.app);

  // Rotation, foldable unfold, tablet two-column split, app lock and background never rebuild it.
  for (const [width, height] of [[390, 844], [844, 390], [832, 741], [1280, 800], [390, 844]]) {
    page.viewportWidth = width;
    page.viewportHeight = height;
    textOn(page);
    assert.equal(mountedComponent(page, RemoteDesktopStub), desktop, `${width}x${height}`);
    if (width === 1280) {
      assert.equal(slot('detail').width[0], 1280);
      assert.equal(slot('root').visibility[0], 'Visibility.None');
    }
  }
  page.security.locked = true;
  textOn(page);
  assert.equal(mountedComponent(page, RemoteDesktopStub), desktop);
  page.security.locked = false;
  textOn(page);
  assert.equal(mountedComponent(page, RemoteDesktopStub), desktop);
  page.hostForeground = false;
  textOn(page);
  assert.equal(mountedComponent(page, RemoteDesktopStub), desktop);
  page.hostForeground = true;
  textOn(page);
  assert.equal(mountedComponent(page, RemoteDesktopStub), desktop);
  assert.equal(mounts, 1);
  assert.equal(unmounts, 0);

  // Back pops only host_desktop and restores computer detail.
  assert.equal(page.onBackPress(), true);
  textOn(page);
  assert.equal(page.topRoute(), computerDetail);
  assert.equal(mountedComponent(page, RemoteDesktopStub), undefined);
  assert.equal(mountedComponent(page, YuyuShellPage)?.route?.kind, 'computers');
  assert.equal(unmounts, 1);

  // 2. Permission guide (setupOnly: true) over computer detail -> back returns one step.
  page.shellNav(computerDetail.id).openComputer('a', 'screenSetup');
  textOn(page);
  const guide = mountedComponent(page, RemoteDesktopStub);
  assert.ok(guide);
  assert.equal(guide.setupOnly, true);
  assert.equal(page.onBackPress(), true);
  textOn(page);
  assert.equal(page.topRoute(), computerDetail);
  assert.equal(mountedComponent(page, RemoteDesktopStub), undefined);

  // 3. Session -> remote desktop -> back returns one step without closing activeSessionId.
  page.clearRoutes();
  page.openSessionInStack('a/s');
  textOn(page);
  const sessionRoute = page.topRoute();
  page.openHostManage('a', 'remoteDesktop');
  textOn(page);
  assert.ok(mountedComponent(page, RemoteDesktopStub));
  assert.equal(page.onBackPress(), true);
  textOn(page);
  assert.equal(page.topRoute(), sessionRoute);
  assert.equal(store.activeSessionId, 'a/s');
  assert.equal(mountedComponent(page, RemoteDesktopStub), undefined);

  // 4. Direct from Computers tab -> remote desktop -> back preserves the root tab instance.
  page.selectShellTab(3);
  textOn(page);
  const rootTab = mountedComponent(page, TabRoot);
  page.openHostManage('a', 'remoteDesktop');
  textOn(page);
  assert.ok(mountedComponent(page, RemoteDesktopStub));
  assert.equal(page.onBackPress(), true);
  textOn(page);
  assert.equal(page.topRoute(), undefined);
  assert.equal(page.currentTab, 3);
  assert.equal(mountedComponent(page, TabRoot), rootTab);

  // 5. Tablet split view restores sidebar when leaving remote desktop.
  page.viewportWidth = 1280;
  page.viewportHeight = 800;
  page.openHostView('a');
  textOn(page);
  assert.equal(slot('root').visibility[0], 'Visibility.Visible');
  page.openHostManage('a', 'remoteDesktop');
  textOn(page);
  assert.equal(slot('root').visibility[0], 'Visibility.None');
  assert.equal(slot('detail').width[0], 1280);
  assert.equal(page.onBackPress(), true);
  textOn(page);
  assert.equal(slot('root').visibility[0], 'Visibility.Visible');
  assert.equal(mountedComponent(page, YuyuShellPage)?.route?.kind, 'computers');
});
