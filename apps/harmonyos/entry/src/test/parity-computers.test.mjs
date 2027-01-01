import { downloadOnlyUnsupportedText, supportedFleetStrategy } from '../main/ets/yuyu/YuyuUpdateBatch.ts';
import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as model from '../main/ets/yuyu/parity/YuyuComputersModel.ts';
import { AgentUpdates } from '../main/ets/yuyu/parity/YuyuAgentUpdates.ts';

function host(id, signal = 'connected') {
  return { id, name: 'Computer ' + id, platform: 'linux', version: '1', signal,
    connection: signal === 'connected' ? 'direct' : 'offline', terminalAllowed: true, latencyMs: null };
}

const policy = { allowPublicMarketplace: true, allowCloudSync: true, allowPublicSharing: true,
  allowOfficialWebsiteLinks: true, allowOfficialRelay: true, allowDeviceListManagement: true };
const desktop = { supported: true, installed: true, enabled: true, permissionsReady: true };
const features = ['files', 'devices', 'roles', 'agents', 'general', 'providers', 'harnesses', 'memory', 'ssh',
  'commands', 'workflows', 'permissions', 'developerTools', 'remoteAccess', 'plugins', 'notifications',
  'artifactsPermissions', 'mobileDevices', 'archived', 'diagnostics', 'newSession', 'rename'];
const facts = { hostId: 'a', generation: 7, mine: true, features, desktop, sessionsRead: true };

function store(hosts = []) {
  return { hosts, sessions: [], selectedHostId: 'global', failedListHosts: [], hostsUnread: false,
    unreadableHostIds: [], frontPairingRequest: null, deviceJoins: [], setDeviceJoinsViewing: () => {}, textSizeIndex: 2, reduceMotion: false,
    hostConnectionGeneration: () => 7, desktopReachable: () => true, isHostLoadSupported: () => true,
    hostDetails: () => ({ storage: true, configSync: true, computerUse: true, sharing: true }),
    hostSettings: () => ({}), hostUpdateSupportedByHost: { a: true }, hostLoadState: () => undefined,
    hostUpdateBusy: () => false, fleetUpdateAction: () => () => {}, hostUpdateErrorByHost: {}, fleetSkippedHosts: {},
    hostOnline: id => hosts.some(h => h.id === id && h.signal === 'connected'),
    isDirectOnlyUnreachableHost: () => false, isPhoneDevice: () => true,
    hostPairingKey: id => id, agentUpdates() { return new AgentUpdates(this, () => 'here', () => {}); },
    fleetUpdateSummary() {
      return kit.summarizeFleetUpdates(this.hosts.map(h => ({
        id: h.id, name: h.name, currentVersion: h.version, isConnected: h.signal === 'connected',
        supportsUpdates: this.hostUpdateSupportedByHost[h.id], runningSessions: 0, inBatch: false,
        tracker: this.hostUpdateTrackersByHost[h.id] ?? kit.emptyHostUpdateTracker(),
        batchSkipped: this.fleetSkippedHosts[h.id] === true,
      })), false);
    },
    hostRichAgents: () => [], hostClockNow: () => Date.now(), hostOfflineSince: {}, hostDiagnostics: () => undefined, hostRichAgentsByHost: {}, hostProvidersByHost: {}, hostUpdateTrackersByHost: {},
    workflowsLoadedByHost: {}, workflowsErrorByHost: {}, sshLeasesByHost: {}, agentDisplayName: (_, id) => id };
}

test('only a completed pairing read can be empty, and computers fail independently', () => {
  const data = store();
  const page = (choice = '', read = true) => model.computersModel(data, read, choice, [facts], policy);
  assert.equal(page('', false).state, 'reading');
  assert.equal(page().state, 'empty');
  data.hostsUnread = true;
  assert.equal(page('', false).state, 'failed');
  data.hostsUnread = false;
  data.unreadableHostIds = ['broken'];
  assert.equal(page().state, 'failed');
  data.hosts = [host('a')];
  assert.equal(page().chosen.id, 'a');
  data.unreadableHostIds = [];
  data.hosts.push(host('b', 'offline'));
  data.sessions = [{ hostId: 'a', phase: 'running' }, { hostId: 'a', phase: 'needs_you' },
    { hostId: 'a', archivedAt: 1, phase: 'running' }, { hostId: 'b', phase: 'running' }];
  assert.equal(page().chosen, undefined);
  assert.equal(page('b').chosen.state, 'offline');
  assert.equal(page('a').chosen.state, 'ready');
  assert.deepEqual(page('a').chosen.counts, { total: 2, running: 1, waiting: 1 });
  data.hosts[1] = host('b', 'connecting');
  assert.equal(page('b').chosen.state, 'reading');
  data.hosts[1] = host('b');
  data.failedListHosts = ['b'];
  assert.deepEqual(page().rows.map(row => row.state), ['ready', 'failed']);
  assert.equal(page('b').chosen.counts, undefined);
  assert.equal(page('gone').chosen, undefined);
  assert.equal(data.selectedHostId, 'global');
});

test('screen, method support and policy belong to the current computer and connection', () => {
  const data = store([host('a')]);
  const card = (patch = {}, rules = policy) =>
    model.computersModel(data, true, '', [{ ...facts, ...patch }], rules).chosen;
  const targets = row => row.sections.flatMap(section => section.actions);
  assert.deepEqual(card().quick, ['terminal', 'files', 'devices', 'remoteDesktop']);
  assert.ok(card().menu.includes('remoteDesktop'));
  for (const key of ['supported', 'enabled', 'installed']) {
    assert.ok(!card({ desktop: { ...desktop, [key]: false } }).quick.includes('remoteDesktop'));
  }
  const setup = card({ desktop: { ...desktop, permissionsReady: false } });
  assert.ok(setup.quick.includes('screenSetup'));
  assert.ok(!setup.menu.includes('remoteDesktop'));
  assert.ok(!card({ desktop: undefined }).quick.includes('remoteDesktop'));
  assert.deepEqual(card({ mine: false }).quick, []);
  assert.deepEqual(card({ generation: 6 }).quick, []);
  assert.ok(!card({ features: ['agents'] }).quick.includes('files'));
  assert.ok(!targets(card({ features: ['agents'] })).includes('roles'));
  for (const action of ['notifications', 'artifactsPermissions', 'mobileDevices', 'archived', 'storage', 'sync']) {
    assert.ok(targets(card()).includes(action), action);
  }
  const restricted = targets(card({}, {}));
  for (const action of ['workflows', 'sync', 'sharing']) assert.ok(!restricted.includes(action));
  data.desktopReachable = () => false;
  assert.ok(!card().quick.includes('remoteDesktop'));
  data.hostDetails = () => ({ sessionImportV2: true });
  assert.ok(targets(card()).includes('importSessions'));
  assert.ok(!targets(card()).includes('storage'));
  data.hosts[0].connectionReason = 'removed';
  assert.deepEqual(card().quick, []);
  assert.deepEqual(card().menu, ['remove']);
});

function device(id, own = false) {
  return { id, name: 'Desk ' + id, state: { kind: 'connect', host: {
    relayId: id.repeat(26), publicKey: 'key-' + id, relays: ['relay'], own,
  } } };
}

test('account discovery deduplicates own relays and never batches a stale or private target', () => {
  const devices = { status: 'ready', owner: 'me', computers: [device('a'), device('b')] };
  const own = { status: 'ready', computers: [device('a', true), device('c', true)] };
  const list = () => model.computerDiscovery('me', devices, own, policy, false);
  assert.deepEqual(list().group.map(row => row.id), ['a', 'b']);
  assert.deepEqual(list().own.map(row => row.id), ['c']);
  devices.status = 'unavailable';
  assert.equal(list().state, 'failed');
  assert.equal(list().group.length, 0);
  devices.status = 'ready';
  devices.owner = 'past';
  assert.equal(list().account.length, 0);
  assert.equal(list().group.length, 0);
  assert.equal(list().own.length, 2);
  devices.owner = 'me';
  devices.computers = Array.from('abcdefghijklmnopq', id => device(id));
  assert.equal(list().group.length, 0);
  assert.deepEqual(model.addComputerLinks({}, false), []);
  assert.deepEqual(model.addComputerLinks({ allowOfficialWebsiteLinks: true }, false), ['download']);
  assert.deepEqual(model.computerTeams(false, null, [], '', 'en'), []);
});

import { computersWords } from '../main/ets/yuyu/parity/YuyuComputersText.ts';
import { yuyuAppText } from '../main/ets/yuyu/YuyuAppText.ts';
import { devicePreviewText } from '../main/ets/yuyu/YuyuDeviceText.ts';
import { hostFilesCopy } from '../main/ets/yuyu/YuyuHostFilesText.ts';
import { yuyuInstanceCopy } from '../main/ets/yuyu/YuyuInstanceText.ts';
import { pairingText } from '../main/ets/yuyu/YuyuPairingText.ts';
import { partsWords } from '../main/ets/yuyu/YuyuParityText.ts';
import { terminalPageText } from '../main/ets/yuyu/YuyuProjectToolsText.ts';
import { roleText } from '../main/ets/yuyu/YuyuRoleText.ts';
import { computerWaitingCount } from '../main/ets/yuyu/YuyuWaitingText.ts';

const { stringsFor } = load('theme/Strings.ets');
const metrics = load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } });
const parts = {
  securityLock: { lockCount: 0, isLocked: false }, emptySecuritySnapshot: () => ({ locked: false }),
  ...kit, downloadOnlyUnsupportedText, supportedFleetStrategy, ...model, ...metrics, Scroller: class {}, computersWords, yuyuAppText, devicePreviewText, hostFilesCopy, yuyuInstanceCopy, pairingText,
  partsWords, terminalPageText, roleText, computerWaitingCount, scaledFont: (n, index) => n * index / 2,
  emptyAccountComputers: () => ({ status: 'signedOut', computers: [] }),
  emptyOwnRelayComputers: () => ({ status: 'idle', computers: [] }),
  emptyRelaySnapshot: () => ({ sponsorRows: [] }), emptyInstanceSnapshot: () => ({ policy, instances: [] }),
  $pulledUp: false, ...load('yuyu/ConnectionStrings.ets'), ...load('yuyu/HostStorageStrings.ets'),
  ...load('theme/DamagedPairingsStrings.ets'), ...load('theme/HostAdminStrings.ets'), ...load('theme/McpStrings.ets'),
  ...load('theme/ProvidersThemesStrings.ets'), ...load('theme/SessionStrings.ets'),
};
Object.assign(parts, load('components/GlassParts.ets', parts), { PopEntry: load('components/PopMenu.ets', parts).PopEntry });

function mount(data, language = 'en', enabled = true, scaledFont = parts.scaledFont, teams = kit.TEAM_INSTANCES, instanceStore) {
  const { YuyuComputersPage } = load('yuyu/parity/YuyuComputersPage.ets',
    { ...parts, instanceStore, scaledFont, IOS_PARITY_UI: enabled, TEAM_INSTANCES: teams });
  return open(YuyuComputersPage, {
    store: data, strings: stringsFor(language), isDark: language === 'zh-CN', palette: { ink: 'ink', desk: 'desk' },
    pairingsRead: true, facts: [facts, { ...facts, hostId: 'b' }],
    getUIContext: () => ({ px2vp: n => n, getComponentUtils: () => ({
      getRectangleById: () => ({ windowOffset: { x: 2, y: 3 }, size: { width: 320, height: 480 } }),
    }) }),
  });
}

function button(page, label) {
  const hit = controls(page).find(control => control.label.includes(label));
  assert.ok(hit, label + ' in ' + textOn(page));
  return hit;
}

test('the disabled page draws nothing, and both languages build empty, full and large presentations', () => {
  assert.equal(textOn(mount(store(), 'en', false)), '');
  for (const lang of ['zh-CN', 'en']) {
    const data = store();
    const page = mount(data, lang);
    const w = computersWords(lang);
    assert.ok(textOn(page).includes(w.empty));
    page.pairingsRead = false;
    assert.ok(!textOn(page).includes(w.empty));
    data.hostsUnread = true;
    assert.ok(!textOn(page).includes(w.empty));
    data.hostsUnread = false;
    data.hostStorageError = true;
    page.pairingsRead = true;
    assert.ok(!textOn(page).includes(w.empty));
    data.hostStorageError = false;
    data.textSizeIndex = 6;
    data.hosts = [host('a'), host('b')];
    data.hosts[1].name = 'A long computer name '.repeat(10);
    data.hostRichAgents = () => [{ id: 'one', name: 'Example agent', registered: true, installed: true }];
    assert.ok(textOn(page).includes(w.limits));
    assert.ok(textOn(page).includes(data.hosts[1].name));
    assert.ok(all(page, 'Text').some(set => set.fontSize?.[0] > 40));
    page.choice = 'a';
    for (const label of ['Example agent', w.screen, w.deviceAccess, w.pageAccess, page.strings.tabSessions]) {
      assert.ok(textOn(page).includes(label), label);
    }
    page.adding = true;
    for (const label of [w.installed, w.scan, w.code, w.own, w.missing, w.send]) {
      assert.ok(textOn(page).includes(label), label);
    }
    assert.ok(!textOn(page).includes(lang === 'zh-CN' ? '通过 SSH' : 'Over SSH'));
    const share = button(page, w.send);
    const opened = [];
    page.onOpen = action => opened.push(action);
    share.press();
    page.instance.policy = { ...policy, allowOfficialWebsiteLinks: false };
    share.press();
    assert.deepEqual(opened, ['download']);
    assert.ok(!textOn(page).includes(w.missing));
    assert.ok(!textOn(page).includes(w.send));
    assert.ok(!textOn(page).includes(yuyuInstanceCopy(lang).serverSwitcherTitle));
  }
});

test('the team drawer hides restricted servers and stays open on a refused switch', () => {
  const allowed = new Set(['a', 'b']);
  const page = mount(store([host('a')]), 'en', true, parts.scaledFont, true, {
    canSelectInstance: id => allowed.has(id),
  });
  page.instance.instances = ['a', 'b'].map(id => ({ id, name: id }));
  page.teams = { servers: ['a', 'b'].map(serverId => ({
    serverId, isInUse: false, teams: [{ teamId: 'id', name: serverId + ' team' }],
  })) };
  page.drawerOpen = true;
  page.drawerLocks = parts.securityLock.lockCount;
  const offered = () => page.teamLines().filter(row => row.key?.endsWith('/id'));
  const previous = offered().find(row => row.key === 'b/id');
  assert.ok(previous);
  page.onTeam = () => false;
  previous.tap();
  assert.equal(page.drawerOpen, true);
  allowed.delete('b');
  assert.deepEqual(offered().map(row => row.key), ['a/id']);
  page.onTeam = () => true;
  offered()[0].tap();
  assert.equal(page.drawerOpen, false);
});

test('a lock closes the computer menu and drawer and invalidates both sets of callbacks', () => {
  const page = mount(store([host('a')]), 'en', true, parts.scaledFont, true);
  const calls = [];
  page.onOpen = link => calls.push(link);
  page.onHost = (id, action) => calls.push(action);
  page.onRequestRemove = () => calls.push('remove');
  const drawerButton = all(page, 'Stack').find(n => n.accessibilityText?.[0] === yuyuInstanceCopy('en').teamsGroupTitle);
  drawerButton.onClick[0]();
  assert.equal(page.drawerOpen, true);
  const drawer = page.teamLines()[0];
  page.showMenu('a', 'computer-more');
  const menu = page.entries();
  assert.equal(page.menuOpen, true);
  parts.securityLock.lockCount++;
  page.security = { locked: true };
  textOn(page);
  page.security = { locked: false };
  textOn(page);
  assert.deepEqual([page.drawerOpen, page.menuOpen], [false, false]);
  drawer.tap();
  menu.find(item => item.danger).action();
  menu.find(item => item.name === 'Rename').action();
  assert.deepEqual(calls, []);
  page.showMenu('a', 'computer-more');
  page.entries().find(item => item.name === 'Rename').action();
  assert.deepEqual(calls, ['rename']);
});

test('the rename menu item has a localized label and targets the current computer', () => {
  for (const [lang, label] of [['en', 'Rename'], ['zh-CN', '重命名']]) {
    const page = mount(store([host('a')]), lang);
    const calls = [];
    page.onHost = (id, action) => calls.push([id, action]);
    page.showMenu('a', 'computer-more');
    const rename = page.entries().find(entry => entry.name === label);
    assert.ok(rename, label);
    rename.action();
    assert.deepEqual(calls, [['a', 'rename']]);
  }
});

test('the computers tab starts at the same top inset as library and routines', () => {
  const page = mount(store([host('a'), host('b')]));
  for (const showBack of [false, true]) {
    page.showBack = showBack;
    const body = all(page, 'Column').find(node => node.constraintSize?.[0]?.maxWidth === 760);
    assert.equal(body.padding[0].top, showBack ? metrics.BarSize.edge : 0);
    assert.equal(body.padding[0].left, metrics.BarSize.edge);
  }
});

test('the computer title shrinks before the selected computer actions move to another row', () => {
  const data = store([host('a'), host('b')]);
  const { scaledFont } = load('theme/Typography.ets');
  const page = mount(data, 'en', true, scaledFont);
  const ui = page.getUIContext();
  const width = (text, font) => Math.ceil((text === 'Computers' ? 5.4 : 2) * font);
  ui.getMeasureUtils = () => ({
    measureTextSize: ({ textContent, fontSize }) => ({ width: width(textContent, parseFloat(fontSize)) }),
  });
  page.getUIContext = () => ui;
  const title = () => textNodes(page).find(node => node.text === page.strings.navHosts).set;
  const resize = (header, actions) => {
    all(page, 'Column').find(node => node.onSizeChange).onSizeChange[0]({}, { width: header });
    all(page, 'Row').find(node => node.onSizeChange).onSizeChange[0]({}, { width: actions });
  };
  const minimum = scaledFont(metrics.TypeSize.navTitle, 6);
  const maximum = scaledFont(metrics.TypeSize.tabTitle, 6);
  const actionWidth = 136;
  const room = 360 - 2 * metrics.BarSize.edge;
  data.textSizeIndex = 6;
  assert.equal(title().maxLines[0], 2);
  resize(room, 90);
  assert.equal(title().maxFontSize[0], maximum);
  assert.equal(page.actionsBelowTitle(), false);
  page.choice = 'a';
  resize(room, actionWidth);
  assert.ok(width('Computers', maximum) > room - actionWidth - metrics.BarSize.gap);
  assert.ok(width('Computers', minimum) <= room - actionWidth - metrics.BarSize.gap);
  assert.equal(title().minFontSize[0], minimum);
  assert.equal(page.actionsBelowTitle(), false);
  const narrow = width('Computers', minimum) + actionWidth;
  resize(narrow, actionWidth);
  assert.equal(page.actionsBelowTitle(), true);
  assert.equal(title().maxLines[0], 2);
  assert.equal(all(page, 'GlassButton').filter(node => node.id?.[0] === 'computer-more').length, 1);
  assert.equal(all(page, 'TitlePill').length, 1);
  page.strings = stringsFor('zh-CN');
  assert.equal(page.actionsBelowTitle(), false);
  page.strings = stringsFor('en');
  data.textSizeIndex = 2;
  assert.equal(page.actionsBelowTitle(), false);
  assert.equal(title().maxFontSize[0], metrics.TypeSize.tabTitle);
  data.hosts = [{ ...host('a'), name: 'Studio computer with a very long name' }];
  ui.getMeasureUtils = () => ({ measureTextSize: () => ({ width: 480 }) });
  assert.equal(page.actionsBelowTitle(), true);
  assert.equal(textNodes(page).find(node => node.text === data.hosts[0].name).set.maxLines, undefined);
});

test('pulling down refreshes the current computer or All without changing selection', () => {
  const page = mount(store([host('a'), host('b')]));
  const requests = [];
  page.onOpen = link => requests.push([page.choice, link]);
  for (const choice of ['', 'b']) {
    page.choice = choice;
    const refresh = all(page, 'Refresh')[0];
    assert.ok(refresh?.onRefreshing);
    refresh.onRefreshing[0]();
  }
  assert.deepEqual(requests, [['', 'refresh'], ['b', 'refresh']]);
});

test('All lists the same agent-only offer as the new sheet and keeps the old sheet unchanged', () => {
  const data = store([host('a'), host('b')]);
  data.hostUpdateSupportedByHost = { a: true, b: true };
  const current = { status: { stateKind: 'idle', current: '1' } };
  data.hostUpdateTrackersByHost = { a: current, b: current };
  data.hostRichAgents = id => id === 'b' ?
    [{ id: 'tool', name: 'Example agent', installed: true, updateAvailable: true, updateRoute: 'cli',
      cli: { version: '1.7' }, latestVersion: '2.0' }] : [];
  const page = mount(data);
  const updates = page.cards().flatMap(card => card.lines).find(line => line.key === 'updates');
  const opened = [];
  page.onOpen = link => opened.push(link);
  updates.tap();
  assert.deepEqual(opened, ['updates']);
  const { FleetUpdateSheet } = load('components/FleetUpdateSheet.ets', parts);
  const props = { store: data, palette: {}, language: 'en' };
  const original = open(FleetUpdateSheet, props);
  const sheet = open(FleetUpdateSheet, { ...props, showAgentUpdates: true });
  assert.deepEqual(sheet.summary().primaryHosts, []);
  assert.equal(sheet.summary().triggerableCount, 0);
  const updateAll = parts.hostAdminStrings('en').fleetUpdateAll;
  assert.ok(!textOn(original).includes('Example agent'));
  assert.equal(controls(original).some(control => control.label === updateAll), false);
  assert.equal(updates.status, '1');
  assert.equal(updates.note, '1 agent');
  assert.match(textOn(sheet), /Example agent/);
  assert.match(textOn(sheet), /Computer b/);
  assert.match(textOn(sheet), /1\.7 → 2\.0/);
  assert.ok(controls(sheet).some(control => control.label === updateAll));
  data.hostUpdateSupportedByHost = { a: false, b: false };
  assert.equal(page.cards().flatMap(card => card.lines).find(line => line.key === 'updates').status, '1');
});

test('All counts connected routes, other accounts and distinct visible agent versions', () => {
  const data = store([host('a'), host('b'), host('late', 'offline'), { ...host('other'), connectionReason: 'other_account' }]);
  data.hostUpdateSupportedByHost = { a: true, b: true, other: true, late: true };
  const ready = { status: { stateKind: 'ready', current: '1', readyVersion: '4' } };
  data.hostUpdateTrackersByHost = { a: ready, b: { status: { stateKind: 'idle', current: '1' } }, other: ready, late: ready };
  const shared = { id: 'tool', name: 'Tool', installed: true, updateAvailable: true, latestVersion: '5' };
  data.hostRichAgents = id => [{ ...shared, name: ['other', 'late'].includes(id) ? id : shared.name },
    { ...shared, id: 'hidden', updateSkipped: true, name: id }, { ...shared, id: 'gone', uninstalled: true, name: 'Gone' }];
  const page = mount(data);
  const status = key => page.cards().flatMap(card => card.lines).find(line => line.key === key)?.status;
  assert.equal(status('updates'), '2');
  assert.equal(status('otherAccounts'), '1');
  assert.equal(status('network'), '2 routes');
  data.hostRichAgents = () => [];
  data.hostUpdateTrackersByHost = {};
  data.hosts[1].signal = 'reconnecting';
  assert.equal(status('updates'), undefined);
  assert.equal(status('network'), '1 route');
  page.strings = stringsFor('zh-CN');
  assert.equal(status('network'), '1 条线路');
});

test('the update summary combines computer and agent offers without dismissed, skipped or custom entries', () => {
  const data = store([host('a'), host('b')]);
  data.hostUpdateSupportedByHost = { a: true, b: true };
  data.hostUpdateTrackersByHost = {
    a: { status: { stateKind: 'ready', current: '1', readyVersion: '1.0.9', dismissed: '1.0.9' } },
    b: { status: { stateKind: 'available', current: '1', availableVersion: '1.0.10' } },
  };
  const agent = { id: 'tool', name: 'Agent', installed: true, updateAvailable: true, latestVersion: '2.0' };
  data.hostRichAgents = () => [agent, { ...agent, name: 'Extra', custom: true }];
  const page = mount(data);
  const updates = () => page.cards().flatMap(card => card.lines).find(line => line.key === 'updates');
  assert.equal(updates().status, '2');
  assert.equal(updates().note, 'Yuyu Code 1.0.10 · 1 agent');
  data.hostUpdateTrackersByHost.a.status.dismissed = '1.0.8';
  assert.equal(updates().status, '3');
  assert.equal(updates().note, 'Yuyu Code 1.0.10 · 1 agent');
  page.strings = stringsFor('zh-CN');
  assert.equal(updates().note, '鱼鱼 Code 1.0.10 · 1 个智能体');
  data.hostRichAgents = id => [{ ...agent, latestVersion: id === 'a' ? '2.0' : '2.1' }];
  assert.equal(updates().note, '鱼鱼 Code 1.0.10 · 2 个智能体');
  assert.equal(updates().status, '4');
  data.hostRichAgents = () => [];
  data.fleetSkippedHosts.b = true;
  assert.equal(updates().status, '1');
  assert.equal(updates().note, '鱼鱼 Code 1.0.9');
  data.hostUpdateTrackersByHost.a.status.mode = 'link';
  assert.equal(updates().status, undefined);
  assert.equal(updates().note, undefined);
});

test('computer limits use the tightest account window, the selected mode and the first balance', () => {
  const data = store([host('a')]);
  const page = mount(data);
  const first = { id: 'one', name: 'One', installed: true, account: { id: 'owner' } };
  const second = { id: 'two', name: 'Two', installed: true };
  data.hostRichAgents = () => [first, second, { ...second, id: 'three', name: 'Three' }];
  const limit = usedPercent => ({ window: '5h', label: 'Hours', usedPercent, state: 'ok', observedAt: 5 });
  const account = { id: 'owner', kind: 'account', label: 'Pro' };
  const response = [
    { id: 'one', name: 'One', state: 'ok', account, limits: [limit(25), limit(85)] },
    { id: 'two', name: 'Two', state: 'ok', balances: [{ label: 'Credits', amount: 7, currency: 'credits' }] },
    { id: 'three', name: 'Three', state: 'ok', limits: [limit(null)] },
  ];
  assert.ok(model.computerQuotas);
  page.facts = [{ ...facts, summary: { quotas: model.computerQuotas('a', response) } }];
  data.planLimitDisplayMode = 'left';
  assert.match(textOn(page), /15% left/);
  assert.match(textOn(page), /7 credits/);
  assert.doesNotMatch(textOn(page), /100%/);
  data.planLimitDisplayMode = 'used';
  assert.match(textOn(page), /85% used/);
  first.account.id = 'someone-else';
  assert.doesNotMatch(textOn(page), /85%/);
  second.signIn = 'required';
  assert.doesNotMatch(textOn(page), /7 credits/);
  first.account.id = 'owner';
  first.enabled = false;
  assert.doesNotMatch(textOn(page), /85%/);
  first.enabled = true;
  data.hostConnectionGeneration = () => 8;
  assert.doesNotMatch(textOn(page), /85%/);
});

test('computer details show a ready DeepSeek balance only for the matching computer and account', () => {
  const data = store([host('a')]);
  const account = { kind: 'account', id: 'alice', label: 'DeepSeek', email: 'alice@example.org' };
  const agent = { id: 'deepseek', name: 'DeepSeek Harness', installed: true, state: 'ready', limits: [], account };
  data.hostRichAgents = () => [agent];
  data.hostClockNow = () => 100;
  const page = mount(data);
  const amount = { label: 'Balance', amount: 12, currency: 'CNY' };
  const balance = { state: 'ready', limits: [], balances: [amount], observedAt: 90, error: null };
  const read = (report, changes = {}, hostId = 'a') => {
    const quotas = model.computerQuotas(hostId, [{ ...agent, balance: report, ...changes }]);
    page.facts = [{ ...facts, summary: { quotas } }];
    return page.cards().flatMap(card => card.lines).find(line => line.title === agent.name).status;
  };
  const withAmount = changes => ({ ...balance, balances: [{ ...amount, ...changes }] });
  assert.match(read(balance), /12\.00/);
  assert.match(read(withAmount({ amount: 0, expiresAt: 101 })), /0\.00/);
  for (const value of [
    read(null), read({ ...balance, state: 'error', error: 'offline' }), read({ ...balance, state: 'unsupported' }),
    read({ ...balance, balances: [] }), read(withAmount({ amount: NaN })), read(withAmount({ currency: ' ' })),
    read(withAmount({ expiresAt: 100 })), read(withAmount({ expiresAt: 'future' })),
    read(balance, { account: { ...account, id: 'bob' } }), read(balance, {}, 'b'),
  ]) assert.equal(value, 'Limit unavailable');
  agent.account = { kind: 'api_key', label: 'API key' };
  assert.match(read(balance), /12\.00/);
  assert.equal(read(balance, { account }), 'Limit unavailable');
});

test('computer limits distinguish exhausted, unreported, expired and mismatched account readings', () => {
  const data = store([host('a')]);
  const page = mount(data);
  const account = { kind: 'account', id: 'alice', label: 'Pro', email: 'a@example.org' };
  const agent = { id: 'one', name: 'One', installed: true, account };
  data.hostRichAgents = () => [agent];
  data.planLimitDisplayMode = 'left';
  const read = (usedPercent, overrides = {}, hostId = 'a') => {
    const limit = { window: '5h', label: 'Hours', usedPercent, state: 'ok', observedAt: 5 };
    const quotas = model.computerQuotas(hostId, [{ ...agent, state: 'ready', limits: [limit], ...overrides }]);
    page.facts = [{ ...facts, summary: { quotas } }];
    return textOn(page);
  };
  assert.match(read(100), /0% left/);
  for (const text of [
    read(null), read(33, {}, 'b'), read(33, { account: { ...account, id: 'bob' } }),
    read(33, { limitsError: 'offline' }),
    read(25, { limits: [{ window: '5h', label: 'Hours', usedPercent: 25, state: 'ok', observedAt: 5, resetsAt: 15 }] }),
  ]) {
    assert.match(text, /Limit unavailable/);
    assert.doesNotMatch(text, /\d+% left/);
  }
  data.planLimitDisplayMode = 'used';
  assert.match(read(33), /33% used.*67% left/);
  page.strings = stringsFor('zh-CN');
  assert.match(read(null), /额度没读到/);
  assert.match(read(30), /剩余 70%/);
});

test('computer management rows distinguish off, zero, active and unreadable reports', () => {
  const data = store([host('a')]);
  const page = mount(data);
  const summary = value => { page.facts = [{ ...facts, summary: value }]; };
  const line = key => page.action(page.view().chosen, key);
  for (const key of ['memory', 'ssh', 'permissions']) assert.equal(line(key).status, undefined);
  summary({ memoryOn: true, memories: 0, vaultOn: true, servers: 0, pages: 0, devicesAllowed: 0 });
  assert.equal(line('memory').status, '0');
  assert.equal(line('ssh').status, '0');
  assert.equal(line('permissions').status, '0 always allowed');
  assert.equal(line('memory').note, 'On');
  assert.match(line('ssh').note, /Vault on.*lock status unavailable/i);
  data.sshLeasesByHost.a = [{ expiresAt: null }];
  summary({ memoryOn: false, memories: 3, vaultOn: false, servers: 4 });
  assert.equal(line('memory').status, 'Off');
  assert.equal(line('ssh').status, 'Off');
  assert.equal(line('ssh').note, undefined);
  summary({ memoryOn: true, memories: 3, vaultOn: true, servers: 4, pages: 2, devicesAllowed: 3 });
  assert.equal(line('memory').status, '3');
  assert.equal(line('ssh').status, '4');
  assert.match(line('ssh').note, /1 in use/);
  assert.equal(line('permissions').status, '5 always allowed');
  assert.equal(line('artifactsPermissions').status, '2 pages always allowed');
  assert.equal(line('mobileDevices').status, '3 always allowed');
  page.strings = stringsFor('zh-CN');
  summary({ pages: 2, vaultOn: false });
  assert.equal(line('permissions').note, '没读到');
  assert.equal(line('artifactsPermissions').status, '始终允许 2 页');
  assert.equal(line('mobileDevices').note, '没读到');
  assert.equal(line('ssh').status, '已关闭');
});

test('an incomplete management snapshot never implies zero or a usable vault', () => {
  const page = mount(store([host('a')]), 'zh-CN');
  const summary = {};
  model.applyComputerReport(summary, 'memory.overview', {
    enabled: true, global: [], projects: [{ path: '/one', count: 0, countUnknown: true }],
  });
  model.applyComputerReport(summary, 'devices.allowed', { deviceIds: [''] });
  page.facts = [{ ...facts, summary }];
  const line = key => page.action(page.view().chosen, key);
  assert.equal(summary.memories, undefined);
  assert.equal(line('memory').status, '已开启');
  assert.match(line('memory').note, /没读到/);
  for (const key of ['remoteAccess', 'storage', 'ssh', 'permissions', 'artifactsPermissions', 'mobileDevices']) {
    assert.equal(line(key).status, undefined, key);
    assert.match(line(key).note, /没读到/, key);
  }
  model.applyComputerReport(summary, 'artifacts.consents', []);
  assert.equal(line('artifactsPermissions').status, '始终允许 0 页');
  assert.equal(line('permissions').status, undefined);
});

test('computer offline time belongs to the current host and is not fabricated for a missing observation', () => {
  const data = store([host('a', 'offline')]);
  const page = mount(data);
  const when = new Date(2026, 4, 12, 13, 27).getTime();
  data.hostOfflineSince = { b: when };
  assert.doesNotMatch(textOn(page), /May 12/);
  data.hostOfflineSince.a = when;
  assert.match(textOn(page), /May 12/);
  data.hosts[0].connectionReason = 'removed';
  assert.doesNotMatch(textOn(page), /May 12/);
  data.hosts = [host('a')];
  assert.doesNotMatch(textOn(page), /May 12/);
});

test('the top diagnostic action belongs to the chosen computer, with a labeled offline time', () => {
  const data = store([host('a', 'offline')]);
  const page = mount(data);
  const opened = [];
  page.onHost = (...args) => opened.push(args);
  const lastOnline = new Date(2025, 4, 12, 13, 27).getTime();
  page.facts = [{ ...facts, summary: { lastOnline } }];
  assert.match(textOn(page), /Last online.*May 12/);
  const shortcut = button(page, computersWords('en').logs);
  shortcut.press();
  assert.deepEqual(opened, [['a', 'diagnostics']]);
  page.strings = stringsFor('zh-CN');
  assert.match(textOn(page), /最后在线/);
  data.hosts = [host('a')];
  page.facts = [{ ...facts, summary: { diagnostics: 1 } }];
  const labels = textOn(page);
  assert.ok(labels.indexOf(computersWords('zh-CN').logs) < labels.indexOf(page.strings.tabSessions));
  button(page, computersWords('zh-CN').logs).press();
  assert.equal(opened.length, 2);
  data.hosts = [{ ...host('a', 'offline'), connectionReason: 'removed' }];
  assert.doesNotMatch(textOn(page), /最后在线|诊断和日志/);
  shortcut.press();
  assert.equal(opened.length, 2);
});

test('diagnostics and debug links replace both render keys and callbacks on computer changes', () => {
  for (const debug of [false, true]) {
    const data = store([host('a'), host('b')]);
    data.hostDiagnostics = () => ({ debugMode: debug ? { inspectors: [] } : undefined });
    const page = mount(data);
    const opened = [];
    page.onHost = (...args) => opened.push(args);
    const link = id => {
      page.choice = id;
      page.facts = [{ ...facts, hostId: id, generation: data.hostConnectionGeneration(id), summary: { diagnostics: 1 } }];
      const cards = page.cards();
      const index = cards.findIndex(card => card.lines.length === 1 && card.lines[0].icon === 'bug');
      const card = cards[index];
      const line = card.lines[0];
      return { group: JSON.stringify([page.actionEpoch, index, card]), item: JSON.stringify(line), tap: line.tap };
    };
    const switchTo = (before, id) => {
      const after = link(id);
      assert.notEqual(before.group, after.group);
      assert.notEqual(before.item, after.item);
      before.tap();
      assert.deepEqual(opened, []);
      return after;
    };
    const second = switchTo(link('a'), 'b');
    data.hostPairingKey = id => id + '/new';
    const paired = switchTo(second, 'b');
    data.hostConnectionGeneration = () => 8;
    const current = switchTo(paired, 'b');
    current.tap();
    assert.deepEqual(opened, [['b', 'diagnostics']]);
  }
});

test('computer diagnostics show the active recording and debug details only on a confirmed connection', () => {
  const data = store([host('a')]);
  const page = mount(data);
  const recording = { startedAt: 123, sessionId: 'rec' };
  data.hostDiagnostics = () => ({ recording, debugMode: { inspectors: [] } });
  const opened = [];
  page.onHost = (...args) => opened.push(args);
  page.onStopRecording = target => opened.push(target);
  assert.doesNotMatch(textOn(page), /Recording diagnostics/);
  page.facts = [{ ...facts, summary: { diagnostics: 7 } }];
  const words = parts.hostAdminStrings('en');
  button(page, words.stopAndReport).press();
  assert.equal(opened[0].host, 'a');
  assert.equal(opened[0].startedAt, 123);
  assert.equal(opened[0].attempt, 7);
  button(page, words.debugModeBanner).press();
  assert.deepEqual(opened[1], ['a', 'diagnostics']);
  data.hosts = [host('a', 'offline')];
  assert.doesNotMatch(textOn(page), /Recording diagnostics|Debug Mode/);
});

test('computer system summaries keep zero distinct from unknown and show pending sync first', () => {
  const page = mount(store([host('a')]));
  const status = key => page.action(page.view().chosen, key).status;
  for (const key of ['remoteAccess', 'storage', 'sync']) assert.equal(status(key), undefined);
  const summary = { devices: 0, bytes: 0, sync: 'synced', pending: 0 };
  page.facts = [{ ...facts, summary }];
  assert.equal(status('remoteAccess'), '0 devices');
  assert.equal(status('storage'), kit.formatDiskBytes(0));
  assert.equal(status('sync'), 'Synced');
  page.facts = [{ ...facts, summary: { devices: 1, bytes: 1048576, sync: 'synced', pending: 2 } }];
  assert.equal(status('remoteAccess'), '1 device');
  assert.equal(status('storage'), kit.formatDiskBytes(1048576));
  assert.equal(status('sync'), '2 pending');
  page.strings = stringsFor('zh-CN');
  assert.equal(status('sync'), '2 项待处理');
});

test('computer advanced groups the proxy, logs, sharing, name and removal using current actions', () => {
  const data = store([host('a')]);
  data.hostSettings = () => ({ proxy: { mode: 'custom', url: 'http://private.example' } });
  const page = mount(data);
  const calls = [];
  page.onAdvanced = id => calls.push(['advanced', id]);
  page.onHost = (...args) => calls.push(args);
  page.onRequestRemove = id => calls.push(['remove', id]);
  page.onOpen = item => calls.push([item]);
  const h = parts.hostAdminStrings('en');
  button(page, 'Proxy, logs').press();
  assert.deepEqual(calls, [['advanced', 'a']]);
  page.advanced = true;
  const labels = textOn(page);
  assert.ok(labels.indexOf(h.proxySectionTitle) < labels.indexOf(h.hostManageSharing));
  assert.doesNotMatch(labels, /private\.example/);
  button(page, h.proxySectionTitle).press();
  button(page, h.hostManageSharing).press();
  button(page, yuyuAppText('en').renameHost).press();
  button(page, page.strings.hostsRemoveFromDevice).press();
  assert.deepEqual(calls.slice(1), [['a', 'diagnostics'], ['a', 'sharing'], ['a', 'rename'], ['remove', 'a']]);
  page.instance.policy = { ...policy, allowPublicSharing: false };
  assert.ok(!textOn(page).includes(h.hostManageSharing));
});

test('computer chips stay single-line and left-aligned inside the horizontal rail', () => {
  const laptop = { ...host('a'), name: 'An unusually long computer name', platform: 'darwin' };
  const data = store([laptop, host('b')]);
  data.textSizeIndex = 6;
  const page = mount(data, 'en');
  page.choice = 'a';
  const rail = all(page, 'Scroll').find(node => node.id?.[0] === 'computer-chips');
  assert.equal(rail.align?.[0], 'Alignment.Start');
  const chip = all(page, 'Row').find(node => node.id?.[0] === 'computer-chip-a');
  assert.equal(chip.accessibilitySelected[0], true);
  assert.equal(chip.accessibilityText[0], laptop.name + ' ' + page.route(laptop));
  assert.equal(textNodes(page).find(node => node.text === laptop.name).set.maxLines[0], 1);
  assert.equal(textNodes(page).find(node => node.text === page.route(laptop)).set.maxLines[0], 1);
});

test('computer chips reveal a selected computer beyond the viewport and leave visible chips alone', () => {
  const page = mount(store([host('a'), host('b')]));
  const offsets = [];
  page.chips = { currentOffset: () => ({ xOffset: 15 }), scrollTo: at => offsets.push(at.xOffset) };
  let x = 290;
  page.getUIContext = () => ({ px2vp: n => n / 2, getComponentUtils: () => ({
    getRectangleById: id => id === 'computer-chips' ? { windowOffset: { x: 10 }, size: { width: 300 } } :
      { windowOffset: { x }, size: { width: 100 } },
  }) });
  page.choice = 'b';
  assert.equal(typeof page.revealChoice, 'function');
  page.revealChoice();
  x = 100;
  page.revealChoice();
  x = -90;
  page.choice = '';
  page.revealChoice();
  assert.deepEqual(offsets, [55, 0]);
});

test('computer detail shows latency and only announces a live update restart', () => {
  const computer = { ...host('a'), latencyMs: 34 };
  const data = store([computer]);
  const page = mount(data);
  assert.match(textOn(page), /34 ms/);
  computer.signal = 'offline';
  computer.connection = 'offline';
  data.hostUpdateTrackersByHost.b = { restartSession: { startedAt: Date.now() } };
  assert.doesNotMatch(textOn(page), /34 ms|Restarting/);
  data.hostUpdateTrackersByHost.a = { restartSession: { startedAt: Date.now() } };
  assert.match(textOn(page), /Restarting to install/);
  assert.doesNotMatch(textOn(page), /Try again|asleep/);
  data.hostUpdateTrackersByHost.a.restartSession.startedAt -= 600000;
  assert.doesNotMatch(textOn(page), /Restarting/);
});

test('computer detail keeps the session total alongside activity and hides it on read failure', () => {
  const data = store([host('a')]);
  const page = mount(data);
  data.sessions = [{ hostId: 'b', phase: 'needs_you' }, { hostId: 'a', phase: 'running' },
    { hostId: 'a', phase: 'done' }];
  const line = () => page.action(page.view().chosen, 'sessions');
  assert.equal(line().status, '2');
  assert.equal(line().note, '1 running');
  data.failedListHosts = ['a'];
  assert.equal(line().status, undefined);
});

test('agent rows group installed agents by harness and show known counts and the default by name', () => {
  const data = store([host('a')]);
  const page = mount(data);
  const action = key => page.action(page.view().chosen, key);
  assert.equal(action('agents').status, undefined);
  assert.equal(action('providers').status, undefined);
  const tool = { id: 'x', name: 'First', installed: true, harnessId: 'x' };
  const agents = [tool, { ...tool, name: 'Second', id: 'y', harnessId: 'y' },
    { ...tool, name: 'Helper', id: 'x~helper', custom: true },
    { ...tool, name: 'Third', id: 'z', harnessId: 'z' },
    { ...tool, name: 'Missing', id: 'n', installed: false },
    { ...tool, name: 'Removed', id: 'm', uninstalled: true }];
  data.hostRichAgentsByHost = { a: agents };
  data.hostRichAgents = id => data.hostRichAgentsByHost[id] ?? [];
  data.hostSettings = () => ({ general: { defaultAgent: 'x~helper' } });
  data.hostProvidersByHost = { a: [], b: [{}] };
  assert.equal(action('agents').status, '4');
  assert.equal(action('providers').status, '0');
  assert.equal(action('general').note, 'Helper');
  assert.equal(action('harnesses').status, '3 installed');
  const labels = page.cards().flatMap(card => card.lines).filter(row => row.icon === 'sparkles').map(row => row.title);
  assert.deepEqual(labels, ['First', 'Helper', 'Second']);
  data.hostRichAgentsByHost.a = [];
  assert.equal(action('agents').status, '0');
});

test('computer tools show only known workflow totals, active leases and the developer tools hint', () => {
  const data = store([host('a')]);
  const page = mount(data);
  const action = key => page.action(page.view().chosen, key);
  assert.equal(action('workflows').status, undefined);
  assert.equal(action('ssh').status, undefined);
  data.workflowsLoadedByHost = { a: true };
  data.workflowsForHost = id => id === 'a' ? [{}, {}] : [];
  data.sshLeasesByHost = { a: [{ expiresAt: null }, { expiresAt: 1 }], b: [{ expiresAt: null }] };
  data.onPhoneClock = (id, time) => time;
  assert.equal(action('workflows').status, '2');
  assert.equal(action('ssh').status, '1 in use');
  assert.equal(action('developerTools').note, 'Git, shell');
  data.workflowsErrorByHost = { a: 'read failed' };
  assert.equal(action('workflows').status, undefined);
  page.strings = stringsFor('zh-CN');
  assert.equal(action('ssh').status, '1 个使用中');
});

test('role totals are shown only for a positive result from this connection', () => {
  const page = mount(store([host('a')]));
  const roles = () => page.action(page.view().chosen, 'roles').status;
  for (const [generation, roleCount, expected] of [[7, 2, '2'], [7, 0, undefined], [6, 4, undefined]]) {
    page.facts = [{ ...facts, generation, roleCount }];
    assert.equal(roles(), expected);
  }
});

test('computer activity shows one, many or no waiting sessions in both languages', () => {
  const data = store([host('a'), host('b')]);
  const page = mount(data);
  const running = { hostId: 'a', phase: 'running' };
  for (const [count, english] of [[0, '1 running'], [1, '1 needs you · 1 running'],
    [2, '2 need you · 1 running'], [8, '8 need you · 1 running']]) {
    data.sessions = [running, ...Array.from({ length: count }, (_, i) => ({
      id: 'wait-' + i, hostId: 'a', phase: 'needs_you',
    }))];
    for (const choice of ['', 'a']) {
      page.choice = choice;
      page.strings = stringsFor('en');
      assert.ok(textNodes(page).some(node => node.text === english), english);
      page.strings = stringsFor('zh-CN');
      const chinese = count ? count + ' 个等你处理 · 1 个运行中' : '1 个运行中';
      assert.ok(textNodes(page).some(node => node.text === chinese), chinese);
    }
  }
});

test('a chip, a quick action, the menu and a pending banner only call the current target', () => {
  const data = store([host('a'), host('b')]);
  const page = mount(data);
  const calls = [];
  page.onChoose = id => { page.choice = id; };
  page.onHost = (id, target) => calls.push([id, target]);
  page.onRequestRemove = id => calls.push(['ask', id]);
  page.onReviewPairing = key => calls.push(['review', key]);
  button(page, 'Computer a').press();
  const old = button(page, 'Screen');
  old.press();
  button(page, 'Computer b').press();
  old.press();
  page.strings = stringsFor('zh-CN');
  button(page, '屏幕').press();
  page.showMenu('b', 'computer-more');
  const menu = page.entries();
  menu.find(entry => entry.danger).action();
  data.hosts[1] = host('b', 'offline');
  menu.find(entry => entry.name === '屏幕').action();
  assert.ok(!textOn(page).includes('屏幕'));
  button(page, page.strings.hostsDetails).press();
  assert.equal(data.selectedHostId, 'global');
  data.frontPairingRequest = { key: 'first', device: { name: 'Phone' }, targets: [{ hostName: 'Mac' }] };
  data.pendingPairingCount = 1;
  const pending = button(page, 'Phone');
  data.frontPairingRequest = { key: 'next', device: { name: 'Tablet' }, targets: [{ hostName: 'Other' }] };
  pending.press();
  const previous = button(page, 'Tablet');
  data.hostConnectionGeneration = () => 8;
  previous.press();
  button(page, 'Tablet').press();
  assert.deepEqual(calls, [['a', 'remoteDesktop'], ['b', 'remoteDesktop'], ['ask', 'b'], ['b', 'details'], ['review', 'next']]);
});

test('adding a computer exposes only current discovery choices and forwards the existing pairing flow', () => {
  const page = mount(store());
  page.adding = true;
  page.account = { status: 'signedIn', reading: { account: { id: 'me' } } };
  page.devices = { owner: 'me', status: 'ready', computers: [device('a'), device('b')] };
  const log = [];
  page.onOpen = action => log.push(action);
  page.onConnect = row => log.push(row.id);
  page.onConnectAll = (rows, owner) => log.push([rows.length, owner]);
  button(page, 'Scan the code').press();
  const single = button(page, 'Desk a');
  const group = button(page, 'Connect all');
  single.press();
  group.press();
  page.actionEpoch++;
  single.press();
  group.press();
  page.account = kit.initialAccountState();
  single.press();
  group.press();
  assert.deepEqual(log, ['scan', 'a', [2, 'me']]);
});

test('a single computer can open agent-only updates with or without desktop updates support', () => {
  for (const supported of [true, false]) {
    const data = store([host('a')]);
    data.hostUpdateSupportedByHost.a = supported;
    data.hostUpdateTrackersByHost.a = { status: { stateKind: 'idle', current: '1' } };
    const agent = { id: 'tool', name: 'Example agent', installed: true, updateAvailable: false, updateRoute: 'cli',
      cli: { version: '1.7' }, latestVersion: '2.0' };
    data.hostRichAgents = () => [agent];
    const page = mount(data);
    const opened = [];
    page.onOpen = link => opened.push(link);
    page.onHost = (id, action) => opened.push([id, action]);
    const lines = () => page.cards().flatMap(card => card.lines);
    const summary = () => lines().find(line => line.key === 'updates');
    assert.equal(summary(), undefined);
    data.hostAdminRevision = 1;
    agent.updateAvailable = true;
    assert.equal(data.fleetUpdateSummary().primaryHosts.length, 0);
    assert.equal(summary().note, '1 agent');
    summary().tap();
    const desktop = lines().find(line => line.title === parts.hostAdminStrings('en').hostManageUpdates);
    assert.equal(!!desktop, supported);
    desktop?.tap();
    assert.deepEqual(opened, supported ? ['updates', ['a', 'updates']] : ['updates']);
    agent.updateAvailable = false;
    data.hostAdminRevision++;
    assert.equal(summary(), undefined);
  }
});

test('a single computer with an update keeps both its controls and the fleet strategy sheet', () => {
  const data = store([host('a')]);
  const page = mount(data);
  const opened = [];
  page.onOpen = link => opened.push(link);
  page.onHost = (id, action) => opened.push([id, action]);
  const strategy = parts.hostAdminStrings('en').fleetSheetTitle;
  const links = () => page.cards().flatMap(card => card.lines);
  assert.ok(!links().some(line => line.title === strategy));
  data.hostUpdateTrackersByHost.a = { status: { stateKind: 'ready', current: '1', readyVersion: '2' } };
  const fleet = links().find(line => line.title === strategy);
  assert.ok(fleet);
  fleet.tap();
  links().find(line => line.title === parts.hostAdminStrings('en').hostManageUpdates).tap();
  assert.deepEqual(opened, ['updates', ['a', 'updates']]);
  data.hosts.push(host('b'));
  page.choice = 'a';
  assert.ok(!links().some(line => line.title === strategy));
});

function selectingComputers(ids, language = 'en') {
  const page = mount(store(), language);
  page.adding = true;
  page.account = { status: 'signedIn', reading: { account: { id: 'me' } } };
  page.devices = { owner: 'me', status: 'ready', computers: Array.from(ids, id => device(id)) };
  const log = [];
  page.onConnect = row => log.push(['one', row.id]);
  page.onConnectAll = rows => log.push(['all', ...rows.map(row => row.id)]);
  page.onConnectSelected = (keys, scope) => {
    assert.equal(scope, model.pairingScope('me', page.instance.activeId, page.actionEpoch, parts.securityLock.lockCount));
    log.push(model.selectedComputers(keys, page.discovery()).map(row => row.id));
  };
  button(page, pairingText(language).select).press();
  return { page, log };
}

test('adding lets me choose a subset and cancel without changing single or all pairing', () => {
  for (const lang of ['en', 'zh-CN']) {
    const { page, log } = selectingComputers('abc', lang);
    const words = pairingText(lang);
    assert.ok(!controls(page).some(item => item.label.includes(words.connect.replace('%d', '0'))));
    button(page, 'Desk a').press();
    button(page, 'Desk b').press();
    button(page, 'Desk a').press();
    assert.ok(button(page, 'Desk b').label.includes(words.selected));
    button(page, page.strings.actionCancel).press();
    assert.deepEqual(log, []);
    button(page, 'Desk a').press();
    button(page, words.select).press();
    button(page, 'Desk c').press();
    button(page, words.connect.replace('%d', '1')).press();
    assert.deepEqual(log, [['one', 'a'], ['c']]);
    assert.ok(button(page, words.select));
  }
});

test('adding can pick sixteen from a longer list, and a refresh cannot add a new computer', () => {
  const ids = 'abcdefghijklmnopq';
  const { page, log } = selectingComputers(ids);
  for (const id of ids.slice(0, 16)) button(page, 'Desk ' + id).press();
  assert.ok(!controls(page).some(item => item.label.includes('Desk q')));
  button(page, 'Desk c').press();
  button(page, 'Desk q').press();
  const send = button(page, 'Connect selected (16)');
  page.devices.computers = [device('r'), ...page.devices.computers.toReversed()];
  send.press();
  send.press();
  assert.deepEqual(log, [Array.from('abdefghijklmnopq')]);
});

test('choosing computers invalidates the previous single and all controls', () => {
  const { page, log } = selectingComputers('abc');
  button(page, page.strings.actionCancel).press();
  const one = button(page, 'Desk b');
  const all = button(page, 'Connect all 3');
  button(page, 'Select computers').press();
  button(page, 'Desk a').press();
  one.press();
  all.press();
  assert.deepEqual(log, []);
  page.devices.computers[0].state.host.publicKey = 'other';
  page.refreshPicks();
  assert.ok(!controls(page).some(item => item.label.includes('Connect selected')));
  button(page, 'Desk c').press();
  button(page, 'Connect selected (1)').press();
  assert.deepEqual(log, [['c']]);
});

test('a selected computer cannot be replaced, added to, or submitted under a new identity', () => {
  for (const change of [
    page => { page.account.reading.account.id = 'another'; },
    page => { page.devices.owner = 'another'; },
    page => { page.actionEpoch++; },
    page => { page.instance.activeId = 'another'; },
    page => { page.devices.computers[1].state.host.publicKey = 'other'; },
    page => { page.devices.computers[1].state.host.relayId = 'x'.repeat(26); },
    page => { page.devices.computers.splice(1, 1); },
    page => { page.devices.computers[1].state = { kind: 'offline' }; },
    page => { button(page, 'Desk c').press(); },
    page => { button(page, page.strings.actionCancel).press(); },
    () => { parts.securityLock.lockCount++; },
  ]) {
    const { page, log } = selectingComputers('abc');
    button(page, 'Desk a').press();
    button(page, 'Desk b').press();
    const send = button(page, 'Connect selected (2)');
    change(page);
    send.press();
    assert.deepEqual(log, []);
  }
});

test('without paired computers only Add can pull to refresh and it waits for discovery to finish', async () => {
  const page = mount(store());
  assert.equal(all(page, 'Refresh').length, 0);
  page.adding = true;
  const calls = [];
  let finish;
  page.onOpen = action => {
    calls.push(action);
    return new Promise(resolve => { finish = resolve; });
  };
  const pull = all(page, 'Refresh')[0]?.onRefreshing?.[0];
  assert.ok(pull);
  page.refreshing = true;
  pull();
  pull();
  assert.deepEqual(calls, ['refresh']);
  assert.equal(page.refreshing, true);
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.refreshing, false);
  page.adding = false;
  pull();
  assert.deepEqual(calls, ['refresh']);
});

test('YuyuComputersPage reports join notice visibility and disambiguates same-name computers', () => {
  const viewing = [];
  const macHost = { ...host('host-mac-1'), name: 'Studio', platform: 'darwin' };
  const winHost = { ...host('host-win-2'), name: 'Studio', platform: 'win32' };
  const data = store([macHost, winHost]);
  data.setDeviceJoinsViewing = value => viewing.push(value);
  data.deviceJoins = [{
    id: 'a'.repeat(32),
    name: 'iPad',
    hosts: ['Studio'],
    hostEntries: [{ hostId: macHost.id, hostName: macHost.name, platform: macHost.platform }],
    receivedAt: 1000,
  }];

  const enPage = mount(data, 'en');
  assert.equal(viewing.at(-1), true);
  assert.match(textOn(enPage), /iPad joined Studio \(macOS\)/);

  enPage.pageVisible = false;
  enPage.syncDeviceJoinsViewing();
  assert.equal(viewing.at(-1), false);
  enPage.pageVisible = true;
  enPage.syncDeviceJoinsViewing();
  assert.equal(viewing.at(-1), true);

  enPage.security = { locked: true };
  enPage.lockChanged();
  assert.equal(viewing.at(-1), false);
  enPage.security = { locked: false };
  enPage.lockChanged();
  assert.equal(viewing.at(-1), true);

  enPage.choice = macHost.id;
  enPage.advanced = true;
  enPage.syncDeviceJoinsViewing();
  assert.equal(viewing.at(-1), false);
  enPage.advanced = false;
  enPage.syncDeviceJoinsViewing();
  assert.equal(viewing.at(-1), true);

  enPage.aboutToDisappear();
  assert.equal(viewing.at(-1), false);

  const zhPage = mount(data, 'zh-CN');
  assert.match(textOn(zhPage), /iPad 已加入 Studio（macOS）/);
  zhPage.aboutToDisappear();
});
