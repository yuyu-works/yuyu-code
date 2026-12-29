import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { SettingsScroll } from '../main/ets/state/SettingsScroll.ts';
import { FileDrafts } from '../main/ets/state/FileDrafts.ts';
import { openApp } from './app-store.mjs';
import { BackSteps } from '../main/ets/state/BackSteps.ts';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as model from '../main/ets/yuyu/parity/YuyuComputersModel.ts';
import { rpcFailureWords } from '../main/ets/yuyu/YuyuServerCopy.ts';
import { hostRenamedText } from '../main/ets/yuyu/YuyuHostText.ts';
import { yuyuAppText } from '../main/ets/yuyu/YuyuAppText.ts';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import { HostStorageClient } from '../main/ets/state/HostStorageProtocol.ts';
import { RolesProtocol, rolesUnsupported } from '../main/ets/state/RolesProtocol.ts';

const screen = { supported: true, installed: true, enabled: true, permissionsReady: true };
const { stringsFor } = load('theme/Strings.ets');
const device = id => ({ id, name: 'Desk ' + id, state: { kind: 'connect', host: {
  relayId: id.repeat(26), publicKey: 'key-' + id, relays: ['relay'],
} } });
function mount(t, hostId = '', showBack = false, extra = {}) {
  const backSteps = new BackSteps();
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
    ...kit, ...model, PersistentStorage: { persistProp() {} }, securityLock: { lockCount: 0, isLocked: false }, backSteps, accountSession, HostCallError, HostStorageClient, RolesProtocol, rolesUnsupported,
    instanceStore: { activeInstance: () => ({ id: instance.activeId }), activePolicy: () => instance.policy, gate: () => false },
    ACCOUNT_COMPUTERS_KEY: 'account_computers', AppStorage: { get: key => key === 'account_computers' ? devices : undefined },
    emptySecuritySnapshot: () => ({ locked: false, rev: 0 }),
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
  const page = open(YuyuComputersRoute, { store, hostId, showBack, ...extra, account, instance, devices, strings: stringsFor('en'), palette: { ink2: '#606064', faint: '#88888C' },
    getUIContext: () => ({ showAlertDialog: options => dialogs.push(options) }),
    onOpen: link => opened.push(link), onHost: (...args) => opened.push(args) });
  t.after(() => page.aboutToDisappear());
  const props = () => { textOn(page); return child; };
  const view = () => model.computersModel(store, props().pairingsRead, child.choice, child.facts, {});
  props();
  return { accountSession, backSteps, calls, connections, devices, dialogs, events, failed, generation, messages, opened,
    page, props, parts: { ...parts, ...rename }, responses, store, view, watching, writes };
}

test('root picks the first computer until an explicit choice, without changing the global selection', t => {
  const f = mount(t);
  assert.equal(f.view().chosen?.id, 'a');
  assert.equal(f.store.selectedHostId, 'c');
  f.props().onChoose('');
  f.page.sync();
  assert.equal(f.view().chosen, undefined);
  f.accountSession.sessionGeneration++;
  f.page.account = { ...f.page.account, reading: { account: { id: 'different' } } };
  const paired = f.store.hosts;
  f.store.hosts = [];
  f.page.sync();
  f.store.hosts = [{ ...paired[0], connectionReason: 'other_account' }, ...paired.slice(1)];
  f.page.sync();
  assert.equal(f.view().chosen?.id, 'b');
  assert.equal(mount(t, 'c').view().chosen?.id, 'c');
  assert.equal(mount(t, '', true).view().chosen, undefined);
});

test('refresh reads only the selected screen or the discovery list on All', async t => {
  const f = mount(t, 'a');
  await settle();
  f.calls.length = 0;
  f.props().onOpen('refresh');
  await settle();
  assert.deepEqual(f.calls.filter(([, method]) => method === 'remoteDesktop.status'), [['a', 'remoteDesktop.status']]);
  assert.ok(!f.calls.some(([id]) => id === 'devices'));
  f.props().onChoose('');
  await settle();
  f.calls.length = 0;
  f.props().onOpen('refresh');
  await settle();
  assert.equal(f.calls.filter(([id]) => id === 'devices').length, 1);
  assert.ok(!f.calls.some(([, method]) => method === 'remoteDesktop.status'));
});

test('computers distinguish loaded, failed, offline and unsupported session lists', async t => {
  const f = mount(t, '', true);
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

test('computer reads limits only for the current detail, ignoring late agents after a reconnect', async t => {
  const f = mount(t, '', true);
  await settle();
  const agents = () => f.calls.filter(([, method]) => method === 'agents.list');
  assert.equal(agents().length, 0);
  const old = Promise.withResolvers();
  const reply = value => [{ id: 'one', name: 'One', state: 'ready', limits: [
    { window: '5h', label: 'Hours', usedPercent: value, state: 'ok', observedAt: 25 },
  ] }];
  const request = f.store.requestHost;
  f.store.requestHost = async (id, method) => {
    if (method !== 'agents.list') return request(id, method);
    f.calls.push([id, method]);
    return agents().length === 1 ? old.promise : reply(55);
  };
  f.props().onChoose('a');
  await settle();
  assert.deepEqual(agents(), [['a', 'agents.list']]);
  f.generation.a++;
  f.page.sync();
  await settle();
  old.resolve(reply(99));
  await settle();
  assert.equal(f.view().chosen.summary.quotas[0].limits[0].usedPercent, 55);
  assert.equal(agents().length, 2);
});

test('computer summaries discard a previous pairing even when the host ID and connection counter are reused', async t => {
  const f = mount(t, 'a');
  const delayed = Promise.withResolvers();
  const request = f.store.requestHost;
  let started = 0;
  f.store.requestHost = async (id, method) => {
    if (method !== 'agents.list') return request(id, method);
    started++;
    return started === 1 ? delayed.promise : [];
  };
  f.props().onOpen('refresh');
  await settle();
  f.store.hostPairingKey = () => 'replacement';
  f.page.sync();
  await settle();
  delayed.resolve([{ id: 'one', name: 'One', state: 'ready', balances: [{ label: 'Money', currency: 'USD', amount: 10 }] }]);
  await settle();
  assert.equal(started, 2);
  assert.deepEqual(f.view().chosen.summary.quotas, []);
});

test('computer detail reads the top controls first and drops queued reports when hidden', async t => {
  const f = mount(t, '', true);
  await settle();
  const gate = Promise.withResolvers();
  const request = f.store.requestHost;
  const started = [];
  let active = 0;
  let peak = 0;
  f.store.hostDetails = () => ({ storage: true, configSync: true });
  f.store.requestHost = async (id, method) => {
    started.push(method);
    peak = Math.max(peak, ++active);
    await gate.promise;
    active--;
    return request(id, method);
  };
  f.props().onChoose('a');
  assert.ok(started.includes('diagnostics.status'));
  assert.ok(started.includes('remoteDesktop.status'));
  assert.ok(!started.includes('storage.scan'));
  assert.ok(peak <= 3);
  const first = started.slice();
  f.page.pageVisible = false;
  f.page.sync();
  gate.resolve();
  await settle();
  assert.deepEqual(started, first);
  f.page.pageVisible = true;
  f.page.sync();
  await settle();
  assert.ok(peak <= 3);
  assert.equal(started.filter(s => s === 'storage.scan').length, 1);
  assert.equal(started.filter(s => s === 'memory.overview').length, 1);
});

test('computer management reads cover global and project memory, active servers and both consent lists', async t => {
  const f = mount(t, '', true);
  const reports = {
    'memory.overview': { enabled: true, global: [{ id: 'a', title: 'Global' }],
      projects: [{ path: '/one', count: 3 }, { path: '/two', count: 2 }] },
    'sshVault.get': { vault: { enabled: true, servers: [{ id: 's', host: 'one' },
      { id: 'gone', host: 'two', deletedAt: 42 }], credentials: [], activeLeasesCount: 2 } },
    'artifacts.consents': [{ artifactId: 'doc' }],
    'devices.allowed': { deviceIds: ['one', 'two'] },
  };
  assert.ok(!f.calls.some(([, method]) => method in reports));
  const request = f.store.requestHost;
  const reads = [];
  f.store.requestHost = async (id, method) => {
    if (!(method in reports)) return request(id, method);
    reads.push([id, method]);
    return reports[method];
  };
  f.props().onChoose('a');
  await settle();
  const get = () => f.view().chosen.summary;
  assert.equal(get().memories, 6);
  assert.equal(get().servers, 1);
  assert.equal(get().leases, 2);
  assert.equal(get().pages, 1);
  assert.equal(get().devicesAllowed, 2);
  assert.deepEqual(reads.sort(), Object.keys(reports).map(method => ['a', method]).sort());
  reports['memory.overview'] = { enabled: true, global: [], projects: [{ path: 'bad' }] };
  reports['sshVault.get'] = { credentials: [], servers: [] };
  reports['artifacts.consents'] = null;
  reports['devices.allowed'] = {};
  f.props().onOpen('refresh');
  await settle();
  for (const field of ['memories', 'vaultOn', 'pages', 'devicesAllowed']) assert.equal(get()[field], undefined);
  assert.ok(!f.view().chosen.detailsFailed);
});

test('computer management reads are cancelled on leaving and cannot follow the user to another host', async t => {
  const f = mount(t, '', true);
  const delayed = Promise.withResolvers();
  const request = f.store.requestHost;
  let cancelled = 0;
  f.store.requestHost = async (id, method, params, start, canSend) => {
    if (method !== 'memory.overview') return request(id, method);
    assert.equal(canSend(), true);
    start(() => { cancelled++; });
    return delayed.promise;
  };
  f.props().onChoose('a');
  await settle();
  f.props().onChoose('b');
  assert.equal(cancelled, 1);
  await settle();
  f.page.aboutToDisappear();
  assert.equal(cancelled, 2);
  delayed.resolve({ enabled: false });
  await settle();
  assert.ok(!f.props().facts.some(item => item.summary?.memoryOn === false));
});

test('computer recording keeps the span, never repeats the stop and only reports the original target', async t => {
  const f = mount(t, 'a');
  await settle();
  const recording = { startedAt: 42, sessionId: 'one' };
  const span = { from: 42, to: 100 };
  let current = recording;
  f.store.hostDiagnostics = () => ({ recording: current });
  const gate = Promise.withResolvers();
  const calls = [];
  f.store.stopDiagnosticsRecording = async (id, canSend) => {
    calls.push([id, canSend()]);
    await gate.promise;
    current = undefined;
    return { span };
  };
  f.page.onReport = (...args) => f.opened.push(args);
  const tap = f.props().onStopRecording;
  assert.ok(tap);
  const target = { host: 'a', attempt: f.view().chosen.summary.diagnostics, locks: 0, ...recording };
  tap(target);
  tap(target);
  assert.deepEqual(calls, [['a', true]]);
  gate.resolve();
  await settle();
  assert.deepEqual(f.opened, [['a', span]]);
});

test('computer recording rechecks the lock, pairing, account, connection, selection and recording before send', async t => {
  for (const change of ['lock', 'pairing', 'account', 'connection', 'selection', 'recording', 'leave']) {
    const f = mount(t, 'a');
    await settle();
    let recording = { startedAt: 42, sessionId: 'one' };
    f.store.hostDiagnostics = () => ({ recording });
    const tap = f.props().onStopRecording;
    assert.ok(tap);
    const target = { host: 'a', attempt: f.view().chosen.summary.diagnostics, locks: 0, ...recording };
    const gate = Promise.withResolvers();
    let guard;
    let calls = 0;
    f.store.stopDiagnosticsRecording = async (id, canSend) => {
      calls++;
      guard = canSend;
      return gate.promise;
    };
    f.page.onReport = (...args) => f.opened.push(args);
    tap(target);
    assert.equal(guard(), true);
    if (change === 'lock') f.parts.securityLock.lockCount++;
    if (change === 'pairing') f.store.hostPairingKey = () => 'different';
    if (change === 'account') f.accountSession.sessionGeneration++;
    if (change === 'connection') f.generation.a++;
    if (change === 'selection') { f.props().onChoose('b'); f.props().onChoose('a'); }
    if (change === 'recording') recording = { ...recording, sessionId: 'new' };
    if (change === 'leave') f.page.aboutToDisappear();
    assert.equal(guard(), false, change);
    gate.resolve({ span: { from: 42, to: 100 } });
    await settle();
    assert.deepEqual(f.opened, [], change);
    tap(target);
    assert.equal(calls, 1);
  }
});

test('computer diagnostics and summaries release their reads while a mounted tab is hidden', async t => {
  const f = mount(t, 'a');
  await settle();
  assert.ok(f.props().facts.length > 0);
  f.page.pageVisible = false;
  f.page.sync();
  assert.equal(f.props().facts.length, 0);
  assert.equal(f.watching.size, 0);
  f.calls.length = 0;
  f.generation.a++;
  f.page.sync();
  assert.equal(f.calls.length, 0);
  f.page.pageVisible = true;
  f.page.sync();
  await settle();
  assert.equal(f.calls.filter(([, method]) => method === 'memory.overview').length, 1);
});

test('computer management reports wait for capabilities and policy, read once and expire with the connection', async t => {
  const f = mount(t, '', true);
  const reads = [];
  let details = {};
  f.store.hostDetails = () => details;
  const request = f.store.requestHost;
  const replies = {
    'remote.status': { devices: [{ id: 'one' }, { id: 'two' }] },
    'storage.scan': { totalBytes: 2048, cleanableBytes: 0, scannedAt: 1, categories: [] },
    'sync.status': { status: 'idle', keyInitialized: true, enabled: true, lastSyncAt: 1,
      conflicts: [{ id: 'x' }], pendingApprovals: [{ status: 'pending' }, { status: 'approved' }] },
  };
  f.store.requestHost = async (id, method) => {
    if (!(method in replies)) return request(id, method);
    reads.push([id, method]);
    return replies[method];
  };
  f.props().onChoose('a');
  await settle();
  assert.deepEqual(reads, [['a', 'remote.status']]);
  details = { storage: true, configSync: true };
  f.page.sync();
  await settle();
  assert.deepEqual(reads.at(-1), ['a', 'storage.scan']);
  f.page.instance.policy.allowCloudSync = true;
  f.page.sync();
  f.page.sync();
  await settle();
  assert.deepEqual(reads.map(row => row[1]), Object.keys(replies));
  const get = () => f.view().chosen.summary;
  assert.equal(get().devices, 2);
  assert.equal(get().bytes, 2048);
  assert.equal(get().sync, 'synced');
  assert.equal(get().pending, 2);
  replies['remote.status'] = {};
  replies['sync.status'] = {};
  replies['storage.scan'] = { totalBytes: 0 };
  f.generation.a++;
  f.page.sync();
  await settle();
  for (const field of ['devices', 'bytes', 'sync', 'pending']) assert.equal(get()[field], undefined);
  assert.ok(!f.view().chosen.detailsFailed);
});

test('a lock or a completed lock cycle dismisses rename and the next edit can save', async t => {
  for (const locked of [true, false]) {
    const f = mount(t, 'a');
    f.props().onHost('a', 'rename');
    all(f.page, 'TextInput')[0].onChange[0]('Discarded');
    const save = controls(f.page).find(c => c.label === 'Save').press;
    const guard = f.page.renameGuard();
    f.parts.securityLock.isLocked = locked;
    f.parts.securityLock.lockCount++;
    f.page.security = { locked, rev: 1 };
    assert.equal(all(f.page, 'TextInput').length, 0);
    assert.doesNotMatch(textOn(f.page), /Cancel|Save/);
    if (locked) {
      f.props().onHost('a', 'rename');
      assert.equal(all(f.page, 'TextInput').length, 0);
    }
    f.parts.securityLock.isLocked = false;
    f.page.security = { locked: false, rev: 2 };
    assert.equal(all(f.page, 'TextInput').length, 0);
    f.props().onHost('a', 'rename');
    assert.equal(guard(), false);
    save();
    assert.deepEqual(f.writes, []);
    saveName(f.page, 'Fresh');
    await settle();
    assert.deepEqual(f.writes.map(write => write.slice(0, 3)), [['rename', 'a', 'Fresh']]);
    assert.equal(all(f.page, 'TextInput').length, 0);
  }
});

test('computer advanced is one back step and an old rename guard expires on lock', async t => {
  const f = mount(t, 'a');
  await settle();
  const mark = f.backSteps.tick();
  assert.equal(typeof f.props().onAdvanced, 'function');
  f.props().onAdvanced('b');
  assert.equal(f.props().advanced, false);
  f.props().onAdvanced('a');
  assert.equal(f.props().advanced, true);
  assert.equal(f.backSteps.back(mark), true);
  assert.equal(f.props().advanced, false);
  f.props().onAdvanced('a');
  f.props().onHost('a', 'rename');
  const current = f.page.renameGuard();
  assert.ok(current());
  f.parts.securityLock.lockCount++;
  assert.equal(current(), false);
  f.generation.a++;
  f.page.sync();
  assert.equal(f.props().advanced, false);
  assert.equal(f.backSteps.back(mark), false);
});

test('phone computer choice survives reopening and falls back when that pairing is gone', t => {
  const first = mount(t);
  first.props().onChoose('b');
  const saved = { remembered: first.page.remembered };
  const next = mount(t, '', false, saved);
  assert.equal(next.props().choice, 'b');
  assert.equal(next.store.selectedHostId, 'c');
  const link = mount(t, 'c', true, saved);
  assert.equal(link.props().choice, 'c');
  link.props().onChoose('a');
  assert.equal(link.page.remembered, saved.remembered);
  next.store.hosts = next.store.hosts.filter(host => host.id !== 'b');
  next.page.sync();
  assert.equal(next.props().choice, 'a');
  const replaced = mount(t, '', false, saved);
  replaced.store.hostPairingKey = id => JSON.stringify(['one', id, id === 'b' ? 1 : 0]);
  replaced.page.sync();
  assert.equal(replaced.props().choice, 'a');
});

test('phone computer choices including All are independent per server and account', t => {
  const f = mount(t);
  const switchTo = (server, owner) => {
    f.page.instance.activeId = server;
    f.page.account.instanceId = server;
    f.page.account.reading.account.id = owner;
    f.accountSession.sessionGeneration++;
    f.page.sync();
    return f.props().choice;
  };
  f.props().onChoose('c');
  assert.equal(switchTo('one', 'other'), 'a');
  f.props().onChoose('');
  assert.equal(switchTo('two', 'me'), 'a');
  f.props().onChoose('b');
  assert.equal(switchTo('one', 'me'), 'c');
  assert.equal(switchTo('one', 'other'), '');
  assert.equal(switchTo('two', 'me'), 'b');
  assert.equal(mount(t, '', false, { remembered: f.page.remembered }).props().choice, 'c');
});

test('wide computer choice survives a fresh route, including All, without affecting a direct link', t => {
  const first = mount(t, '', false, { isWide: true });
  first.props().onChoose('b');
  assert.ok(first.page.remembered);
  const saved = { isWide: true, remembered: first.page.remembered };
  const next = mount(t, '', false, saved);
  assert.equal(next.props().choice, 'b');
  assert.equal(next.store.selectedHostId, 'c');
  assert.equal(mount(t, 'a', true, saved).props().choice, 'a');
  assert.equal(mount(t, '', true, saved).props().choice, '');
  next.props().onChoose('');
  assert.equal(mount(t, '', false, { ...saved, remembered: next.page.remembered }).props().choice, '');
  assert.equal(mount(t, '', false, { ...saved, remembered: '{' }).props().choice, 'a');
});

test('wide computer choice ignores a new restore time but rejects a replacement at the same time', t => {
  const first = mount(t, '', false, { isWide: true });
  first.store.hosts[1].pairedAt = 10000;
  first.props().onChoose('b');
  const next = mount(t, '', false, { isWide: true });
  next.store.hosts[1].pairedAt = 20000;
  next.page.remembered = first.page.remembered;
  next.accountSession.sessionGeneration++;
  next.page.sync();
  assert.equal(next.props().choice, 'b');
  next.store.hostPairingKey = id => JSON.stringify(['one', id, 1]);
  next.page.sync();
  assert.equal(next.props().choice, 'a');
  next.accountSession.sessionGeneration++;
  next.page.sync();
  assert.equal(next.props().choice, 'a');
});

test('wide computer choice waits for pairings and cannot follow an ID to a new pairing or owner', t => {
  const first = mount(t, '', false, { isWide: true });
  first.props().onChoose('b');
  const saved = { isWide: true, remembered: first.page.remembered };
  const next = mount(t, '', false, saved);
  assert.equal(next.props().choice, 'b');
  const hosts = next.store.hosts;
  next.store.hosts = [];
  next.accountSession.sessionGeneration++;
  next.page.sync();
  assert.equal(next.page.choice, undefined);
  next.store.hosts = hosts;
  next.page.sync();
  assert.equal(next.props().choice, 'b');
  next.store.hosts[1].pairedAt++;
  next.store.hostPairingKey = id => JSON.stringify(['one', id, id === 'b' ? 1 : 0]);
  next.page.sync();
  assert.equal(next.props().choice, 'a');
  const other = mount(t, '', false, saved);
  other.page.account = { ...other.page.account, reading: { account: { id: 'different' } } };
  other.page.sync();
  assert.equal(other.props().choice, 'a');
  const switched = mount(t, '', false, saved);
  switched.page.instance = { ...switched.page.instance, activeId: 'different' };
  switched.page.sync();
  assert.equal(switched.props().choice, 'a');
});

test('the existing roles probe passes its count to the selected computer without a second read', async t => {
  const f = mount(t, 'a');
  await settle();
  f.calls.length = 0;
  const request = f.store.requestHost;
  f.store.requestHost = async (id, method) => {
    if (method !== 'roles.listEditable') return request(id, method);
    f.calls.push([id, method]);
    return { roles: [{ slug: 'helper', body: 'Help', origin: { kind: 'user' } }], rolesDir: '/roles' };
  };
  f.props().onOpen('refresh');
  await settle();
  assert.equal(f.view().chosen.roleCount, 1);
  assert.deepEqual(f.calls.filter(([, method]) => method.startsWith('roles.')), [['a', 'roles.listEditable']]);
  f.props().onChoose('b');
  assert.equal(f.view().chosen.roleCount, undefined);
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

test('offline detail uses the last connected list, not the time a cold reconnect failed', t => {
  const f = mount(t);
  const cached = Date.now() - 86400000;
  const since = Date.now() - 120000;
  const cacheReads = [];
  f.store.deviceCache = { lists(id) { cacheReads.push(id); return { savedAt: cached }; } };
  f.store.hostOfflineSince = { c: since };
  f.props().onChoose('');
  assert.deepEqual(cacheReads, []);
  f.props().onChoose('c');
  assert.equal(f.view().chosen.summary.lastOnline, cached);
  assert.deepEqual(cacheReads, ['c']);
  f.store.sessionListReads.c = 1;
  f.props().onOpen('refresh');
  assert.equal(f.view().chosen.summary.lastOnline, since);
  assert.deepEqual(cacheReads, ['c']);
  assert.equal(f.calls.filter(([id]) => id === 'c').length, 0);
});

test('a cold connection that goes offline without a generation change recovers the last contact once', t => {
  const f = mount(t);
  const cached = Date.now() - 86400000;
  const reads = [];
  f.store.deviceCache = { lists(id) { reads.push(id); return { savedAt: cached }; } };
  const host = f.store.hosts.find(item => item.id === 'c');
  host.signal = 'connecting';
  f.props().onChoose('c');
  assert.equal(f.view().chosen.state, 'reading');
  assert.deepEqual(reads, []);
  host.signal = 'unreachable';
  f.store.hostOfflineSince = { c: Date.now() };
  f.connections.forEach(notify => notify('c'));
  f.page.sync();
  assert.equal(f.view().chosen.summary.lastOnline, cached);
  assert.deepEqual(reads, ['c']);
  assert.ok(!f.calls.some(([id]) => id === 'c'));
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

test('the old list reached from Computers cannot remove a renamed or reconnected target', async t => {
  const f = mount(t, 'c');
  const { HostsView } = load('pages/HostsView.ets', {
    ...f.parts, ...load('yuyu/parity/YuyuComputersActions.ets', f.parts), IOS_PARITY_UI: true,
    emptyRelaySnapshot: () => ({ rows: [] }),
  });
  const page = Object.assign(new HostsView.struct(), {
    store: f.store, palette: {}, strings: f.page.strings, build() { this.RemoveConfirmDialog(); },
  });
  const confirm = () => {
    page.askRemove(f.store.hosts[2]);
    return controls(page).find(c => c.label === page.strings.hostsRemoveAction).press;
  };
  const beforeReconnect = confirm();
  f.store.hosts[2] = { ...f.store.hosts[2], name: 'New name', connection: 'direct', signal: 'connected' };
  f.store.hostOnline = () => true;
  f.generation.c++;
  beforeReconnect();
  assert.deepEqual(f.writes, []);
  const beforeRename = confirm();
  f.store.hosts[2].name = 'Another';
  beforeRename();
  const beforePairing = confirm();
  f.store.hostPairingKey = id => id + 'new';
  beforePairing();
  const beforeAccount = confirm();
  f.accountSession.sessionGeneration++;
  beforeAccount();
  assert.deepEqual(f.writes, []);
  confirm()();
  assert.deepEqual(f.writes, [['remove', 'c']]);
});

test('the detail menu reached from Computers pins its removal to the displayed host', t => {
  const f = mount(t, 'a');
  let menu;
  const { HostViewPage } = load('pages/HostViewPage.ets', {
    ...f.parts, ...load('yuyu/parity/YuyuComputersActions.ets', f.parts), IOS_PARITY_UI: true,
    SettingsScroll, emptyRelaySnapshot: () => ({ rows: [] }), $r: id => id,
    PageTitleBar: props => { menu = props.menu; },
  });
  const page = Object.assign(new HostViewPage.struct(), {
    store: f.store, hostId: 'a', host: () => undefined, palette: {}, strings: f.page.strings,
  });
  textOn(page);
  menu.value[2].content.action();
  assert.equal(page.confirmRemoveHost, true);
  f.generation.a++;
  page.removeConfirmedHost();
  assert.deepEqual(f.writes, []);
  assert.equal(page.confirmRemoveHost, false);
  menu.value[2].content.action();
  page.removeConfirmedHost();
  assert.deepEqual(f.writes, [['remove', 'a']]);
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
    const f = mount(t, '', true);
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

test('a shared list in the legacy layout does not publish a computer page revision', async () => {
  const { store } = openApp(new Map(), { IOS_PARITY_UI: false });
  const client = store.clients.get('h1');
  client.call = async req => client.wire.receive({ type: 'response', id: req.id, result: [] });
  await store.loadHostList('h1', client);
  assert.equal(client.wire.sessionListReady, true);
  assert.deepEqual(store.sessionListReads, {});
});

test('shared list versions advance only for accepted lists on the same connection', async () => {
  const { store } = openApp(new Map(), { IOS_PARITY_UI: true });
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

test('a computer choice is one local back step below the menu and above its page', t => {
  const f = mount(t);
  const page = f.backSteps.tick();
  f.props().onChoose('a');
  f.props().onChoose('b');
  const menu = f.backSteps.open(() => f.backSteps.close(menu), true);
  assert.equal(f.backSteps.back(page), true);
  assert.equal(f.props().choice, 'b');
  assert.equal(f.backSteps.back(page), true);
  assert.equal(f.props().choice, '');
  assert.equal(f.backSteps.back(page), false);
  f.props().onChoose('a');
  f.props().onOpen('back');
  assert.equal(f.props().choice, '');
  assert.equal(f.backSteps.back(page), false);
  f.props().onChoose('c');
  f.accountSession.sessionGeneration++;
  f.page.sync();
  assert.equal(f.backSteps.back(page), false);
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

test('a chosen pairing batch resolves only the displayed identities in the current account list', async t => {
  for (const result of ['ready', 'one', 'stale', 'owner', 'server', 'generation', 'locked', 'policy', 'offline',
    'replacement', 'duplicate', 'empty', 'too many', 'private', 'away', 'busy']) {
    const f = mount(t, '', true, { adding: true });
    const ui = f.props();
    const scope = model.pairingScope('me', 'one', ui.actionEpoch, f.parts.securityLock.lockCount);
    const shown = structuredClone(f.devices.computers);
    const keys = shown.map(model.computerPickKey);
    f.devices.computers = [device('p'), device('n'), device('m')];
    if (result === 'one') keys.pop();
    if (result === 'stale') f.devices.owner = 'other';
    if (result === 'owner') f.accountSession.state.reading.account.id = 'other';
    if (result === 'server') f.page.instance.activeId = 'other';
    if (result === 'generation') { f.accountSession.sessionGeneration++; f.page.sync(); }
    if (result === 'locked') f.parts.securityLock.lockCount++;
    if (result === 'policy') f.page.instance.policy.allowOfficialRelay = false;
    if (result === 'offline') f.devices.computers[1].state = { kind: 'offline' };
    if (result === 'replacement') f.devices.computers[1].state.host.publicKey = 'other';
    if (result === 'duplicate') keys[1] = keys[0];
    if (result === 'empty') keys.length = 0;
    if (result === 'too many') {
      f.devices.computers = Array.from('abcdefghijklmnopq', id => device(id));
      keys.splice(0, keys.length, ...f.devices.computers.map(model.computerPickKey));
    }
    if (result === 'private') f.devices.computers[1].state.host.own = true;
    if (result === 'away') f.page.pageVisible = false;
    if (result === 'busy') f.store.pairing.active = true;
    ui.onConnectSelected(keys, scope);
    ui.onConnectSelected(keys, scope);
    await settle();
    const expected = result === 'ready' ? [['all', 'me', 'm', 'n']] : result === 'one' ? [['all', 'me', 'm']] : [];
    assert.deepEqual(f.writes, expected, result);
  }
});

test('a chosen pairing batch checks live records before a pending page refresh', async t => {
  for (const change of ['devices', 'server', 'policy', 'leaving', 'gate']) {
    const f = mount(t, '', true, { adding: true });
    const ui = f.props();
    const scope = model.pairingScope('me', 'one', ui.actionEpoch, f.parts.securityLock.lockCount);
    const keys = f.devices.computers.map(model.computerPickKey);
    if (change === 'devices') f.parts.AppStorage.get = () => ({ ...f.devices, computers: [device('p'), device('n')] });
    if (change === 'server') f.parts.instanceStore.activeInstance = () => ({ id: 'another' });
    if (change === 'policy') f.parts.instanceStore.activePolicy = () => ({ ...f.page.instance.policy, allowDeviceListManagement: false });
    if (change === 'leaving') f.page.instance.leavingId = 'one';
    if (change === 'gate') f.parts.instanceStore.gate = () => true;
    ui.onConnectSelected(keys, scope);
    await settle();
    assert.deepEqual(f.writes, [], change);
  }
});
