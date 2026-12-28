import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { SettingsScroll } from '../main/ets/state/SettingsScroll.ts';
import { FileDrafts } from '../main/ets/state/FileDrafts.ts';
import { openApp } from './app-store.mjs';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as model from '../main/ets/yuyu/parity/YuyuComputersModel.ts';
import { rpcFailureWords } from '../main/ets/yuyu/YuyuServerCopy.ts';
import { hostRenamedText } from '../main/ets/yuyu/YuyuHostText.ts';
import { yuyuAppText } from '../main/ets/yuyu/YuyuAppText.ts';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import { RolesProtocol, rolesUnsupported } from '../main/ets/state/RolesProtocol.ts';

const screen = { supported: true, installed: true, enabled: true, permissionsReady: true };
const { stringsFor } = load('theme/Strings.ets');
const device = id => ({ id, name: 'Desk ' + id, state: { kind: 'connect', host: {
  relayId: id.repeat(26), publicKey: 'key-' + id, relays: ['relay'],
} } });
function mount(t, hostId = '') {
  const connections = new Set(), watching = new Set(), events = new Set(), calls = [], opened = [];
  const failed = new Set(['b']), old = new Set(['old']), responses = new Map();
  const account = { status: 'signedIn', instanceId: 'one', reading: { account: { id: 'me' } } };
  const accountSession = { sessionGeneration: 1, state: account };
  const dialogs = [], messages = [], writes = [];
  const devices = { status: 'ready', owner: 'me', computers: [device('m'), device('n')] };
  const instance = { activeId: 'one', policy: { allowDeviceListManagement: true, allowOfficialRelay: true } };
  const generation = { a: 1, b: 1, c: 1, old: 1 };
  const listen = group => fn => { group.add(fn); return () => group.delete(fn); };
  const store = {
    pendingHostRenames: [], hostPairingKey: id => JSON.stringify([instance.activeId, id, 0]),
    pairing: { active: false }, textSizeIndex: 2, showToast: msg => messages.push(msg),
    async reconnect(id) { writes.push(['retry', id]); },
    async removeHost(id) { writes.push(['remove', id]); store.hosts = store.hosts.filter(h => h.id !== id); },
    openPairingSheet() { writes.push(['pair']); },
    reopenPairingRequestSheet() { writes.push(['review']); },
    async pairWithComputer(row) { writes.push(['one', row.id]); },
    async pairWithComputers(rows, owner) { writes.push(['all', owner, ...rows.map(row => row.id)]); },
    async renameHost(id, name, current) { writes.push(['rename', id, name, current]); return 'computer'; },
    hosts: Object.keys(generation).map(id => ({ id, pairedAt: 1, name: id, terminalAllowed: true,
      signal: id === 'c' ? 'offline' : 'connected', connection: id === 'c' ? 'offline' : 'direct' })),
    sessions: [{ hostId: 'a', phase: 'running' }], selectedHostId: 'c',
    sessionListReads: { b: 2 }, failedListHosts: [], hostsUnread: false, unreadableHostIds: [], hostStorageError: false, nothingPaired: false,
    hostUpdateSupportedByHost: { a: true, b: false }, hostConnectionGeneration: id => generation[id],
    hostOnline: id => id !== 'c', hasPairedHost: () => true, desktopReachable: id => id !== 'c',
    hostDetails: () => ({}), hostRichAgents: () => [{ id: 'agent' }], hostDiagnostics: () => ({}),
    hostSettings: () => ({}), isHostLoadSupported: id => id === 'a', probeHostFiles: async id => !old.has(id),
    onHostConnectionChange: listen(connections), onHostEvent: listen(events),
    startWatchingHostLoad: id => watching.add(id), stopWatchingHostLoad: id => watching.delete(id),
    retryCardList(id) {
      if (!store.failedListHosts.includes(id)) return;
      store.failedListHosts = store.failedListHosts.filter(key => key !== id);
      calls.push([id, 'sessions.list']);
    },
    async refreshDevices() { calls.push(['devices']); },
    async requestHost(id, method) {
      calls.push([id, method]);
      if (old.has(id)) throw new HostCallError('unknown_method', 'Unavailable');
      if (failed.has(id)) throw new Error('Read failed');
      if (method === 'remoteDesktop.status') return responses.get(id) ?? screen;
      if (method === 'sessions.list') return [];
      if (method === 'roles.listEditable') return { roles: [], rolesDir: '/roles' };
      return {};
    },
  };
  let child;
  const parts = {
    ...kit, ...model, accountSession, HostCallError, RolesProtocol, rolesUnsupported,
    rpcFailureWords, hostRenamedText, yuyuAppText, yuyuUiCopy, showAppToast: msg => messages.push(msg),
    ...load('theme/HostAdminStrings.ets', kit), ...load('theme/Typography.ets'), emptyInstanceSnapshot: () => instance,
    emptyAccountComputers: () => ({ status: 'ready', computers: [] }),
    emptyOwnRelayComputers: () => ({ status: 'ready', computers: [] }),
  };
  const rename = load('components/HostRenameSheet.ets', parts);
  const { YuyuComputersRoute } = load('yuyu/parity/YuyuComputersRoute.ets', {
    ...parts, ...load('yuyu/parity/YuyuComputersActions.ets', parts), ...rename,
    YuyuComputersPage: props => { child = props; },
  });
  const page = open(YuyuComputersRoute, { store, hostId, account, instance, devices, strings: stringsFor('en'),
    palette: { ink2: '#606064', faint: '#88888C' },
    getUIContext: () => ({ showAlertDialog: options => dialogs.push(options) }),
    onOpen: link => opened.push(link), onHost: (...args) => opened.push(args) });
  t.after(() => page.aboutToDisappear());
  const props = () => { textOn(page); return child; };
  const view = () => model.computersModel(store, props().pairingsRead, child.choice, child.facts, {});
  props();
  return { accountSession, calls, connections, devices, dialogs, events, failed, generation, messages, opened,
    page, props, parts: { ...parts, ...rename }, responses, store, view, watching, writes };
}

test('computers distinguish loaded, failed, offline and unsupported session lists', async t => {
  const f = mount(t);
  await settle();
  assert.deepEqual(f.view().rows.map(row => row.state), ['ready', 'failed', 'offline', 'unsupported']);
  assert.equal(f.view().rows[0].counts.running, 1);
  assert.equal(f.view().rows[1].counts, undefined);
  assert.ok(!f.calls.some(([id, method]) => id === 'c' || (id === 'a' && method === 'sessions.list')));
  assert.ok(!f.calls.some(([, method]) => method === 'remoteDesktop.status'));
  assert.ok(f.view().across.includes('updates'));
});

test('retry distinguishes a confirmed empty list and keeps local navigation and actions separate', async t => {
  const f = mount(t, 'b');
  await settle();
  assert.equal(f.view().chosen.state, 'failed');
  f.failed.clear();
  f.props().onOpen('refresh');
  await settle();
  assert.equal(f.view().chosen.state, 'empty');
  assert.equal(f.view().chosen.counts.total, 0);
  assert.ok(f.view().chosen.quick.includes('remoteDesktop'));
  f.props().onHost('b', 'updates');
  assert.deepEqual(f.opened, [['b', 'updates']]);
  f.props().onChoose('old');
  await settle();
  assert.equal(f.store.selectedHostId, 'c');
  assert.ok(!f.view().chosen.quick.includes('files'));
  assert.ok(!f.view().chosen.quick.includes('remoteDesktop'));
  assert.ok(!f.view().chosen.sections.some(group => group.actions.includes('roles')));
});

test('a delayed screen check belongs to one selection, connection, account and attempt', async t => {
  const f = mount(t, 'a');
  await settle();
  for (const change of ['selection', 'connection', 'account', 'refresh']) {
    const gate = Promise.withResolvers();
    f.responses.set('a', gate.promise);
    f.props().onOpen('refresh');
    await settle();
    f.responses.clear();
    if (change === 'selection') { f.props().onChoose('b'); f.props().onChoose('a'); }
    if (change === 'connection') { f.generation.a++; for (const fn of f.connections) fn('a'); }
    if (change === 'account') { f.accountSession.sessionGeneration++; f.page.account = {}; f.props(); }
    if (change === 'refresh') f.props().onOpen('refresh');
    await settle();
    assert.ok(f.view().chosen.quick.includes('remoteDesktop'));
    gate.resolve({ ...screen, permissionsReady: false });
    await settle();
    assert.ok(f.view().chosen.quick.includes('remoteDesktop'));
    assert.ok(!f.view().chosen.quick.includes('screenSetup'));
  }
});

test('leaving computers releases load and connection watchers and ignores outstanding reads', async t => {
  const f = mount(t, 'a');
  const gate = Promise.withResolvers();
  f.responses.set('a', gate.promise);
  f.props().onOpen('refresh');
  await settle();
  assert.deepEqual([...f.watching], ['a']);
  const before = f.props().facts;
  f.page.aboutToDisappear();
  gate.resolve(screen);
  await settle();
  assert.equal(f.connections.size + f.events.size + f.watching.size, 0);
  assert.equal(f.props().facts, before);
});

test('a previous account cannot publish a screen status while the observer is pending', async t => {
  const f = mount(t, 'a');
  const gate = Promise.withResolvers();
  f.responses.set('a', gate.promise);
  f.props().onOpen('refresh');
  await settle();
  f.accountSession.sessionGeneration++;
  gate.resolve(screen);
  await settle();
  assert.equal(f.props().facts[0].desktop, undefined);
});

test('a failed store list is retried once and an empty result survives a local selection', async t => {
  const f = mount(t, 'c');
  f.failed.clear();
  f.store.failedListHosts = ['b'];
  f.props().onChoose('b');
  await settle();
  assert.equal(f.view().chosen.state, 'failed');
  f.props().onOpen('refresh');
  await settle();
  assert.equal(f.view().chosen.state, 'empty');
  f.props().onChoose('a');
  f.props().onChoose('b');
  await settle();
  assert.equal(f.view().chosen.state, 'empty');
  assert.equal(f.calls.filter(([id, method]) => id === 'b' && method === 'sessions.list').length, 1);
});

test('offline details are navigable and reconnect is local, guarded and only started once', async t => {
  const f = mount(t, 'c');
  assert.ok(f.view().chosen.sections.some(s => s.group !== 'later' && s.actions.includes('details')));
  f.props().onHost('c', 'details');
  const retry = f.props().onHost;
  retry('c', 'retry');
  retry('c', 'retry');
  await settle();
  assert.deepEqual(f.writes, [['retry', 'c']]);
  assert.deepEqual(f.opened, [['c', 'details']]);
  const failed = mount(t, 'c');
  failed.store.reconnect = async () => { throw new Error('Unavailable'); };
  failed.props().onHost('c', 'retry');
  await settle();
  assert.equal(failed.messages.length, 1);
  const stale = mount(t, 'c');
  const action = stale.props().onHost;
  stale.generation.c++;
  action('c', 'retry');
  assert.deepEqual(stale.writes, []);
});

test('removal needs explicit confirmation of the same pairing, connection and account', async t => {
  for (const change of ['none', 'account', 'paired', 'connection', 'gone', 'cancel', 'failed']) {
    const f = mount(t, 'c');
    const remove = f.props().onRequestRemove;
    remove('c');
    remove('c');
    assert.equal(f.dialogs.length, 1);
    assert.deepEqual(f.writes, []);
    const [dialog] = f.dialogs;
    assert.match(dialog.title, /Remove c /);
    if (change === 'account') f.accountSession.sessionGeneration++;
    if (change === 'paired') f.store.hosts[2].pairedAt++;
    if (change === 'connection') f.generation.c++;
    if (change === 'gone') f.store.hosts.splice(2, 1);
    if (change === 'failed') f.store.removeHost = async () => { f.store.hostStorageError = true; };
    if (change === 'cancel') dialog.primaryButton.action();
    dialog.secondaryButton.action();
    dialog.secondaryButton.action();
    await settle();
    assert.deepEqual(f.writes, change === 'none' ? [['remove', 'c']] : [], change);
    assert.equal(f.messages.length, change === 'failed' ? 1 : 0);
  }
});

test('scan and code share a panel and review only reopens a matching pending request', async t => {
  for (const action of ['scan', 'code', 'review']) {
    for (const stop of ['none', 'owner', 'changed', 'error']) {
      const f = mount(t);
      f.store.frontPairingRequest = { key: 'one', targets: [{ hostId: 'a' }] };
      f.store.pairingRequestDismissed = true;
      const props = f.props();
      if (stop === 'owner') f.accountSession.sessionGeneration++;
      if (stop === 'changed') {
        f.store.frontPairingRequest = { key: 'other', targets: [{ hostId: 'b' }] };
        f.store.pairing.active = true;
      }
      if (stop === 'error') {
        f.store.openPairingSheet = f.store.reopenPairingRequestSheet = () => { throw new Error('Failed'); };
      }
      const run = () => action === 'review' ? props.onReviewPairing('one') : props.onOpen(action);
      run();
      run();
      await settle();
      assert.deepEqual(f.writes, stop === 'none' ? [[action === 'review' ? 'review' : 'pair']] : []);
      assert.deepEqual(f.opened, []);
      assert.equal(f.messages.length, stop === 'error' ? 1 : 0);
    }
  }
});

test('pairing checks the current discovery selection and never broadens a group', async t => {
  for (const batch of [false, true]) {
    for (const stop of ['none', 'account', 'owner', 'changed', 'gone', 'error']) {
      const f = mount(t);
      const rows = structuredClone(f.devices.computers);
      const ui = f.props();
      if (stop === 'account') f.accountSession.sessionGeneration++;
      if (stop === 'owner') f.devices.owner = 'other';
      if (stop === 'changed') f.devices.computers[0].state.host.publicKey = 'replaced';
      if (stop === 'gone') f.devices.computers.shift();
      if (stop === 'error') {
        f.store.pairWithComputer = f.store.pairWithComputers = async () => { throw new Error('Pairing failed'); };
      }
      const run = () => batch ? ui.onConnectAll(rows, 'me') : ui.onConnect(rows[0]);
      run();
      run();
      await settle();
      assert.deepEqual(f.writes, stop === 'none' ? [batch ? ['all', 'me', 'm', 'n'] : ['one', 'm']] : [], stop);
      assert.equal(f.messages.length, stop === 'error' ? 1 : 0);
    }
  }
  const f = mount(t);
  const before = f.devices.computers.slice();
  f.devices.computers.push(device('p'));
  f.props().onConnectAll(before, 'me');
  assert.deepEqual(f.writes, []);
});

test('host rename uses the host sheet, guards its send and retains input on failure', async t => {
  for (const outcome of ['success', 'failed', 'changed', 'offline']) {
    const f = mount(t, 'a');
    const gate = Promise.withResolvers();
    f.store.renameHost = (id, name, current) => { f.writes.push([id, name, current]); return gate.promise; };
    f.props().onHost('a', 'rename');
    assert.equal(f.opened.length, 0);
    const field = all(f.page, 'TextInput')[0];
    assert.deepEqual(field.placeholderColor, [f.page.palette.faint]);
    field.onChange[0]('  New name  ');
    const save = controls(f.page).find(c => c.label === 'Save').press;
    if (outcome === 'offline') f.store.hostOnline = () => false;
    save();
    save();
    if (outcome === 'offline') {
      assert.deepEqual(f.writes, []);
      continue;
    }
    assert.equal(f.writes.length, 1);
    assert.deepEqual(f.writes[0].slice(0, 2), ['a', 'New name']);
    if (outcome === 'changed') f.generation.a++;
    assert.equal(f.writes[0][2](), outcome !== 'changed');
    if (outcome === 'failed') gate.reject(new Error('Save failed'));
    else gate.resolve('computer');
    await settle();
    if (outcome === 'failed') assert.match(textOn(f.page), /Save failed/);
    assert.equal(f.messages.length, outcome === 'success' ? 1 : 0);
  }
});

test('only a newer shared list for the failed computer replaces its error, including an empty list', async t => {
  for (const total of [0, 250]) {
    const f = mount(t);
    await settle();
    const row = () => f.view().rows.find(item => item.id === 'b');
    assert.equal(row().state, 'failed');
    f.store.sessions = [...f.store.sessions, { hostId: 'b', phase: 'running' }];
    f.store.sessionListReads = { a: 3, b: 2 };
    assert.equal(row().state, 'failed');
    assert.equal(row().counts, undefined);
    f.store.sessions = Array.from({ length: total }, (_, i) => ({ hostId: 'b', phase: i % 5 ? 'done' : 'running' }));
    f.store.sessionListReads = { a: 3, b: 3 };
    assert.equal(row().state, total ? 'ready' : 'empty');
    assert.deepEqual(row().counts, { total, running: total / 5, waiting: 0 });
    assert.equal(f.calls.filter(([id, method]) => id === 'b' && method === 'sessions.list').length, 1);
  }
});

test('a late page failure cannot hide a shared success during the same read', async t => {
  const f = mount(t, 'c');
  const gate = Promise.withResolvers();
  const request = f.store.requestHost;
  f.store.requestHost = (id, method) => method === 'sessions.list' ? gate.promise : request(id, method);
  f.props().onChoose('b');
  f.store.sessionListReads = { b: 3 };
  assert.equal(f.view().chosen.state, 'empty');
  gate.reject(new Error('Failed'));
  await settle();
  assert.equal(f.view().chosen.state, 'empty');
});

test('shared list versions advance only for accepted lists on the same connection', async () => {
  const { store } = openApp();
  const client = store.clients.get('h1');
  const link = store.connections.get('h1');
  link.connectionGeneration = 1;
  const loadList = () => store.loadHostList('h1', client);
  const reply = req => client.wire.receive({ type: 'response', id: req.id, result: [] });
  client.call = async req => reply(req);
  await loadList();
  assert.equal(store.sessionListReads.h1, 1);
  const pending = Promise.withResolvers();
  client.call = async req => { await pending.promise; return reply(req); };
  const old = loadList();
  link.connectionGeneration++;
  pending.resolve();
  await old;
  assert.equal(store.sessionListReads.h1, 1);
  client.call = async () => ({});
  await loadList();
  assert.equal(store.sessionListReads.h1, 1);
  client.call = async req => reply(req);
  await loadList();
  assert.equal(store.sessionListReads.h1, 2);
});

for (const change of ['replacement', 'server', 'disconnect']) {
  test('a removal dialog expires after ' + change + ' even with the same name, time and generation', async t => {
    const f = mount(t, 'a');
    f.props().onRequestRemove('a');
    if (change === 'replacement') f.store.hostPairingKey = id => JSON.stringify(['one', id, 1]);
    if (change === 'server') f.page.instance.activeId = 'two';
    if (change === 'disconnect') {
      const online = f.store.hostOnline;
      f.store.hostOnline = id => id !== 'a' && online(id);
      for (const fn of f.connections) fn('a');
      f.store.hostOnline = online;
      for (const fn of f.connections) fn('a');
    }
    f.dialogs[0].secondaryButton.action();
    await settle();
    assert.deepEqual(f.writes, []);
  });
}

test('a completed removal clears only the original server after switching servers', async () => {
  let scope = 'official';
  const pending = Promise.withResolvers();
  const { store, disk } = openApp(new Map(), {
    currentHostStorageScope: () => scope, LiveHost: { forgetHost: () => pending.promise },
  });
  const removed = [];
  store.deviceCache = { remove: id => removed.push(['official', id]) };
  store.fileDrafts = new FileDrafts();
  store.refreshFileDraftOwner();
  store.fileDrafts.scope('h1').open('/a').remember('first', '', '1', false);
  disk.set('nf.official.h1', 'first');
  const removal = store.removeHost('h1', () => scope === 'official');
  scope = 'second';
  store.refreshFileDraftOwner();
  store.deviceCache = { remove: id => removed.push(['second', id]) };
  store.fileDrafts.scope('h1').open('/a').remember('second', '', '2', false);
  disk.set('nf.second.h1', 'second');
  store.hosts = [{ id: 'h1', name: 'second' }];
  store.hostFilesView = { hostId: 'h1' };
  const link = { connectionGeneration: 1 };
  store.connections.set('h1', link);
  pending.resolve(true);
  await removal;
  assert.deepEqual([...disk], [['nf.second.h1', 'second']]);
  assert.deepEqual(removed, [['official', 'h1']]);
  assert.equal(store.hosts[0].name, 'second');
  assert.equal(store.connections.get('h1'), link);
  assert.equal(store.hostFilesView.hostId, 'h1');
  assert.equal(store.fileDrafts.scope('h1').open('/a').snapshot().text, 'second');
  scope = 'official';
  store.refreshFileDraftOwner();
  assert.equal(store.fileDrafts.scope('h1').open('/a').snapshot(), undefined);
});

test('a stale single discovery row refreshes instead of starting another round', async () => {
  const { store } = openApp();
  const calls = [];
  store.startAccountRound = async targets => calls.push(targets.map(target => target.publicKey));
  store.refreshDevices = async () => calls.push('refresh');
  store.savedHosts.set('key-m', {});
  await store.pairWithComputer(device('m'));
  await store.pairWithComputer(device('n'));
  assert.deepEqual(calls, ['refresh', ['key-n']]);
});

function detailRename(f, hostId) {
  let menu;
  const { HostViewPage } = load('pages/HostViewPage.ets', {
    ...f.parts, SettingsScroll, emptyRelaySnapshot: () => ({ rows: [] }), $r: id => id,
    PageTitleBar: props => { menu = props.menu; },
  });
  const page = Object.assign(new HostViewPage.struct(), {
    store: f.store, hostId, host: () => undefined, palette: {}, strings: f.page.strings,
  });
  textOn(page);
  return { page, open: () => menu.value[0].content.action() };
}

function saveName(page, name) {
  all(page, 'TextInput')[0].onChange[0](name);
  // Exercise the handler even if the button has just become disabled.
  all(page, 'Button').at(-1).onClick[0]();
}

for (const entry of ['computers', 'offline detail']) {
  test('a reopened rename sheet owns its own reply on ' + entry, async t => {
    const f = mount(t, 'a');
    const gate = Promise.withResolvers();
    f.store.renameHost = (id, name, current) => { f.writes.push([id, name, current]); return gate.promise; };
    const { page, open } = entry === 'computers'
      ? { page: f.page, open: () => f.props().onHost('a', 'rename') }
      : detailRename(f, 'c');
    open();
    saveName(page, 'First');
    assert.equal(f.writes.length, 1);
    const current = f.writes[0][2] ?? (() => true);
    assert.equal(current(), true);
    controls(page).find(c => c.label === 'Cancel').press();
    assert.equal(all(page, 'TextInput').length, 0);
    open();
    saveName(page, 'Second');
    assert.equal(current(), false);
    assert.equal(f.writes.length, 1);
    assert.ok(!controls(page).some(c => c.label === 'Save'));
    gate.resolve(entry === 'computers' ? 'computer' : 'this_device');
    await settle();
    assert.equal(f.messages.length, 0);
    assert.equal(all(page, 'TextInput').length, 1);
    controls(page).find(c => c.label === 'Save').press();
    await settle();
    assert.equal(f.writes[1][1], 'Second');
    assert.equal(all(page, 'TextInput').length, 0);
    assert.deepEqual(f.messages, [entry === 'computers' ? 'Renamed' : 'Changed the name on this phone only']);
  });
}

test('a pending rename is shared by both pages only for that computer', async t => {
  const f = mount(t, 'a');
  const gate = Promise.withResolvers();
  f.store.renameHost = (id, name, current) => { f.writes.push([id, name, current]); return gate.promise; };
  const details = detailRename(f, 'a');
  details.open();
  saveName(details.page, 'First');
  details.page.aboutToDisappear();
  f.props().onHost('a', 'rename');
  saveName(f.page, 'Second');
  const other = detailRename(f, 'c');
  other.open();
  saveName(other.page, 'Other');
  assert.deepEqual(f.writes.map(([id]) => id), ['a', 'c']);
  gate.resolve('computer');
  await settle();
  assert.equal(f.messages.length, 1);
  assert.equal(all(f.page, 'TextInput').length, 1);
});
