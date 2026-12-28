import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as model from '../main/ets/yuyu/parity/YuyuComputersModel.ts';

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
    unreadableHostIds: [], frontPairingRequest: null, deviceJoins: [], textSizeIndex: 2, reduceMotion: false,
    hostConnectionGeneration: () => 7, desktopReachable: () => true, isHostLoadSupported: () => true,
    hostDetails: () => ({ storage: true, configSync: true, computerUse: true, sharing: true }),
    hostSettings: () => ({}), hostUpdateSupportedByHost: { a: true }, hostLoadState: () => undefined,
    hostRichAgents: () => [], hostUpdateTrackersByHost: {} };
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
  assert.deepEqual(model.addComputerLinks({}, false), ['overSsh']);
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
  ...kit, ...model, ...metrics, computersWords, yuyuAppText, devicePreviewText, hostFilesCopy, yuyuInstanceCopy, pairingText,
  partsWords, terminalPageText, roleText, computerWaitingCount, scaledFont: (n, index) => n * index / 2,
  emptyAccountComputers: () => ({ status: 'signedOut', computers: [] }),
  emptyOwnRelayComputers: () => ({ status: 'idle', computers: [] }),
  emptyRelaySnapshot: () => ({ sponsorRows: [] }), emptyInstanceSnapshot: () => ({ policy, instances: [] }),
  $pulledUp: false, ...load('yuyu/ConnectionStrings.ets'), ...load('yuyu/HostStorageStrings.ets'),
  ...load('theme/DamagedPairingsStrings.ets'), ...load('theme/HostAdminStrings.ets'), ...load('theme/McpStrings.ets'),
  ...load('theme/ProvidersThemesStrings.ets'), ...load('theme/SessionStrings.ets'),
};
Object.assign(parts, load('components/GlassParts.ets', parts), { PopEntry: load('components/PopMenu.ets', parts).PopEntry });

function mount(data, language = 'en', enabled = true, scaledFont = parts.scaledFont) {
  const { YuyuComputersPage } = load('yuyu/parity/YuyuComputersPage.ets', { ...parts, scaledFont, IOS_PARITY_UI: enabled });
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
    data.hostRichAgents = () => [{ id: 'one', name: 'Example agent', registered: true }];
    assert.ok(textOn(page).includes(w.limits));
    assert.ok(textOn(page).includes(data.hosts[1].name));
    assert.ok(all(page, 'Text').some(set => set.fontSize?.[0] > 40));
    page.choice = 'a';
    for (const label of ['Example agent', w.screen, w.deviceAccess, w.pageAccess, page.strings.tabSessions]) {
      assert.ok(textOn(page).includes(label), label);
    }
    page.adding = true;
    for (const label of [w.installed, w.scan, w.code, w.own, w.missing, w.ssh, w.send]) {
      assert.ok(textOn(page).includes(label), label);
    }
    page.instance.policy = { ...policy, allowOfficialWebsiteLinks: false };
    assert.ok(!textOn(page).includes(w.send));
    assert.ok(!textOn(page).includes(yuyuInstanceCopy(lang).serverSwitcherTitle));
  }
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
  assert.equal(title().maxLines?.[0], 1);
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
  assert.equal(title().maxLines[0], 1);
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

test('only Add a computer can pull to refresh and it waits for discovery to finish', async () => {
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
