import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { openApp } from './app-store.mjs';
import {
  buildDeviceSessionParams, deviceOpenMatches, parseMobileDeviceInfo, parseMobileDeviceWireEvent,
} from '../main/ets/state/MobileDeviceProtocol.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import * as drafts from '../main/ets/state/ComposerDrafts.ts';
import { HostCallError, HostSessions } from '../main/ets/state/HostSessions.ts';
import { normalizeLoadedDraft } from '../main/ets/state/DraftTypes.ts';
import { SessionSendCoordinator } from '../main/ets/state/SessionSendCoordinator.ts';
import { AttachmentDraft, restoredTile } from '../main/ets/state/AttachmentDraft.ts';
import { withSessionChanges, withThread } from '../main/ets/state/SessionUpdates.ts';
import { buildGlobalNeedItems, isSessionPending, pendingAskReadKey } from '../main/ets/state/RequestStore.ts';

function createAppStoreClass() {
  const source = stripTypeScriptTypes(readFileSync(new URL('../main/ets/state/AppStore.ets', import.meta.url), 'utf8')
    .replace(/^@Observed\r?\n/gm, ''))
    .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');
  const factory = new Function(
    ...Object.keys(kit),
    'HostCallError', 'HostSessions', 'AttachmentDraft', 'restoredTile', 'withSessionChanges', 'withThread',
    'buildGlobalNeedItems', 'isSessionPending', 'pendingAskReadKey', 'showAppToast', 'askLinkConfirmation',
    'writeAppearancePref', 'APPEARANCE_KEY_HOST_FILTER', 'APPEARANCE_KEY_HOME_BOT_ORDER',
    'util', ...Object.keys(drafts), 'PreferencesDraftStorage', 'normalizeLoadedDraft', 'SessionSendCoordinator',
    'accountSession', 'relayRegions',
    source + '\nreturn AppStore;',
  );
  return factory(
    ...Object.values(kit),
    HostCallError, HostSessions, AttachmentDraft, restoredTile, withSessionChanges, withThread,
    buildGlobalNeedItems, isSessionPending, pendingAskReadKey, () => {}, () => true,
    () => {}, 'hostFilter', 'homeBotOrder',
    { generateRandomUUID: randomUUID }, ...Object.values(drafts), class { read() { return ''; } async write() {} },
    normalizeLoadedDraft, SessionSendCoordinator,
    { state: { status: 'signedOut' } }, { officialPinOf: () => null },
  );
}

test('LiveSessions builds empty-object devices.watchList / devices.unwatchList requests and forwards devices.restarted', () => {
  const wire = new LiveSessions('h1', 'Mac');
  const watchReq = wire.watchMobileDeviceList();
  const unwatchReq = wire.unwatchMobileDeviceList();

  assert.equal(watchReq.type, 'request');
  assert.equal(watchReq.method, 'devices.watchList');
  assert.deepEqual(watchReq.params, {});

  assert.equal(unwatchReq.type, 'request');
  assert.equal(unwatchReq.method, 'devices.unwatchList');
  assert.deepEqual(unwatchReq.params, {});

  const restarted = wire.receive({ type: 'event', event: { type: 'devices.restarted' } });
  assert.equal(restarted?.hostEvent?.type, 'devices.restarted');
});

test('AppStore coordinates ref-counted device list watch across devices.restarted, non-resume reconnect, and resume', async () => {
  const Store = createAppStoreClass();
  const store = new Store();
  const wire = new LiveSessions('h1', 'Mac');
  const calls = [];
  const host = {
    id: 'h1',
    hostKey: 'hk1',
    name: 'Mac',
    version: '0.1.70',
    platform: 'darwin',
    route: 'direct',
    addresses: [{ host: '127.0.0.1', port: 9001 }],
    connection: 'direct',
    signal: 'connected',
  };
  store.hosts = [host];
  store.savedHosts.set('h1', host);
  store.refreshHostAgents = async () => {};
  store.refreshHostProjects = async () => {};
  store.syncRelayPrefer = async () => {};
  store.refreshDevices = async () => {};
  store.loadHostList = async () => {};
  store.refreshTasks = async () => {};
  store.refreshRoutines = async () => {};
  store.refreshWorkflows = async () => {};
  store.refreshBots = async () => {};
  store.refreshSshServers = async () => {};
  store.refreshPendingDiscovery = async () => {};
  store.refreshHostSettings = async () => {};
  store.refreshStarState = async () => {};
  store.reconcileHostUpdateOnConnect = async () => {};
  store.scheduleNotificationSync = () => {};
  store.clients.set('h1', {
    wire,
    close() { wire.reset(); },
    setConnected() {},
    cancelCalls() {},
    async call(req) {
      if (req.method === 'devices.watchList' || req.method === 'devices.unwatchList') {
        calls.push({ method: req.method, params: req.params });
      }
      return wire.receive({ type: 'response', id: req.id, result: null });
    },
  });

  // Retaining from two overlapping views sends only one devices.watchList with {}.
  store.retainDeviceListWatch('h1', 'surfaces-1');
  store.retainDeviceListWatch('h1', 'settings-1');
  assert.equal(store.isDeviceListWatchRetained('h1', 'surfaces-1'), true);
  assert.equal(store.isDeviceListWatchRetained('h1', 'settings-1'), true);
  await store.flushDeviceListWatch('h1');
  assert.deepEqual(calls, [{ method: 'devices.watchList', params: {} }]);

  // Releasing one view while another remains on screen sends nothing.
  store.releaseDeviceListWatch('h1', 'surfaces-1');
  await store.flushDeviceListWatch('h1');
  assert.equal(calls.length, 1);

  // Incoming devices.restarted event re-sends devices.watchList while watched.
  store.receiveUpdate('h1', { hostEvent: { type: 'devices.restarted', raw: { type: 'devices.restarted' } } });
  await store.flushDeviceListWatch('h1');
  assert.deepEqual(calls.map((c) => c.method), ['devices.watchList', 'devices.watchList']);

  // Disconnect + resume via AppStore.connected(..., true, ...) keeps watch state without redundant RPC.
  store.deviceListWatchersByHost.get('h1')?.disconnected();
  store.connected(host, true, 'dev-1');
  await store.flushDeviceListWatch('h1');
  assert.deepEqual(calls.map((c) => c.method), ['devices.watchList', 'devices.watchList']);

  // Disconnect + non-resume reconnect via AppStore.connected(..., false, ...) re-sends devices.watchList.
  store.deviceListWatchersByHost.get('h1')?.disconnected();
  store.connected(host, false, 'dev-1');
  await store.flushDeviceListWatch('h1');
  assert.deepEqual(calls.map((c) => c.method), ['devices.watchList', 'devices.watchList', 'devices.watchList']);

  // Releasing the last view sends devices.unwatchList with {}, and subsequent devices.restarted sends nothing.
  store.releaseDeviceListWatch('h1', 'settings-1');
  await store.flushDeviceListWatch('h1');
  store.receiveUpdate('h1', { hostEvent: { type: 'devices.restarted', raw: { type: 'devices.restarted' } } });
  await store.flushDeviceListWatch('h1');
  assert.deepEqual(calls, [
    { method: 'devices.watchList', params: {} },
    { method: 'devices.watchList', params: {} },
    { method: 'devices.watchList', params: {} },
    { method: 'devices.unwatchList', params: {} },
  ]);
});

test('AppStore silently ignores unknown_method and method_not_found from older hosts and retries transient errors', async () => {
  const Store = createAppStoreClass();

  for (const errorCode of ['unknown_method', 'method_not_found']) {
    const store = new Store();
    const wire = new LiveSessions('h1', 'Legacy Mac');
    const calls = [];
    store.hosts = [{ id: 'h1', name: 'Legacy Mac', connection: 'direct', signal: 'connected' }];
    store.clients.set('h1', {
      wire,
      close() { wire.reset(); },
      cancelCalls() {},
      async call(req) {
        calls.push(req.method);
        throw new HostCallError(errorCode, `Unknown method: ${req.method}`);
      },
    });

    store.retainDeviceListWatch('h1', 'surfaces-1');
    await store.flushDeviceListWatch('h1');

    // Older host settles cleanly without retrying on resume.
    store.deviceListWatchersByHost.get('h1')?.disconnected();
    store.deviceListWatchersByHost.get('h1')?.resumed();
    await store.flushDeviceListWatch('h1');
    assert.deepEqual(calls, ['devices.watchList']);

    store.releaseDeviceListWatch('h1', 'surfaces-1');
    await store.flushDeviceListWatch('h1');
    assert.deepEqual(calls, ['devices.watchList', 'devices.unwatchList']);
  }

  // Transient host error retries on subsequent resume.
  const retryStore = new Store();
  const retryWire = new LiveSessions('h1', 'Mac');
  let watchAttempts = 0;
  retryStore.hosts = [{ id: 'h1', name: 'Mac', connection: 'direct', signal: 'connected' }];
  retryStore.clients.set('h1', {
    wire: retryWire,
    close() { retryWire.reset(); },
    cancelCalls() {},
    async call(req) {
      if (req.method === 'devices.watchList') {
        watchAttempts += 1;
        if (watchAttempts === 1) {
          throw new HostCallError('unavailable', 'device host starting');
        }
      }
      return retryWire.receive({ type: 'response', id: req.id, result: null });
    },
  });

  retryStore.retainDeviceListWatch('h1', 'surfaces-1');
  await retryStore.flushDeviceListWatch('h1');
  assert.equal(watchAttempts, 1);

  retryStore.deviceListWatchersByHost.get('h1')?.disconnected();
  retryStore.deviceListWatchersByHost.get('h1')?.resumed();
  await retryStore.flushDeviceListWatch('h1');
  assert.equal(watchAttempts, 2);
});

const free = { id: 'phone', state: 'booted', name: 'Phone', kind: 'simulator', platform: 'ios', problems: [] };
const used = { ...free, sessionId: 's' };
const other = { hostId: 'h2', id: 'h2/s', title: 'Other computer' };
const mine = { hostId: 'h1', id: 'h1/s', title: 'My session', projectPath: '/project' };
const settle = () => new Promise(resolve => setImmediate(resolve));

function deviceStore() {
  const lock = { lockCount: 0, isLocked: false, snapshot: () => ({ loaded: true, locked: lock.isLocked }) };
  const { store } = openApp(new Map(), { securityLock: lock, buildDeviceSessionParams, parseMobileDeviceInfo });
  return { store, lock };
}

async function deviceList(t, devices = [], sessions = [other, mine], pageName = 'HostDevicesPage') {
  const calls = [], toasts = [];
  const { store, lock } = deviceStore();
  Object.assign(store, {
    sessions, listMobileDevicesFull: async () => devices, fetchDevicesEnvironment: async () => ({ ios: true }),
    listTerminalsFull: async () => [], hostById: () => ({}),
    listAllowedDevices: async () => ['phone'], forgetAllowedDevice: async (...args) => calls.push(['forget',...args]),
    hostOnline: () => true, isHostConnected: () => true, desktopReachable: () => true,
    refreshBrowserTabs: async () => [], browserTabsForSession: () => [],
    retainDeviceListWatch: (host, token) => calls.push(['retain',host,token]),
    releaseDeviceListWatch: (host, token) => calls.push(['release',host,token]),
    onHostEvent: fn => { store.event = fn; return () => { store.event = null; }; },
    deviceOpen: async (host, id, session) => { calls.push(['open', host, id, session]); return used; },
    showToast: message => toasts.push(message),
  });
  const { deviceDisconnectLabel, formatLiveCopy } = load('components/LiveSurfaceParts.ets', kit);
  const parts = {
    deviceDisconnectLabel, formatLiveCopy,
    ListScroller: class { scrollToIndex() {} },
    ...kit, ...load('theme/TerminalDevicesStrings.ets'), deviceOpenMatches, parseMobileDeviceWireEvent, parseTerminalWireEvent: () => null,
    ...await import('../main/ets/yuyu/YuyuDeviceText.ts'),
    ...await import('../main/ets/yuyu/YuyuProjectToolsText.ts'),
    emptySecuritySnapshot: () => ({ loaded: true }), securityLock: { lockIfDue() {}, snapshot: () => ({ loaded: true }) },
    APPEARANCE_KEY_TERMINAL_SIZE: 'font', APPEARANCE_KEY_TERMINAL_LEFT: 'left',
    loadStoredNumberPref: (_key, fallback) => fallback, writeAppearancePref() {},
    stringsFor: () => ({ back: 'Back', acctRefresh: 'Refresh' }),
    ...load('theme/HostAdminStrings.ets'),
  };
  const component = load('pages/' + pageName + '.ets', parts)[pageName];
  const page = open(component, {
    hostId: 'h1', palette: {}, language: 'en', store, sessionId: mine.id,
    onOpen: (...args) => calls.push(['view', ...args]),
  });
  t.after(() => page.aboutToDisappear());
  await settle();
  return { store, page, calls, toasts, lock, actions: () => calls.filter(([type]) => ['open','view','forget'].includes(type)) };
}

test('an empty computer explains how to find devices and a free one needs a local session', async t => {
  const { page, store, actions } = await deviceList(t, [], [other]);
  assert.match(textOn(page), /No devices/);
  store.event('h1', { type: 'devices.changed', raw: { devices: [free] } });
  page.selectDevice(free);
  assert.match(textOn(page), /Create a session/);
  assert.doesNotMatch(textOn(page), /Other computer/);
  assert.deepEqual(actions(), []);
});

test('occupied device opens only its matching computer and session, a missing owner never opens', async t => {
  const { page, actions, toasts, store } = await deviceList(t, [used]);
  assert.match(textOn(page), /My session/);
  await page.selectDevice(used);
  assert.deepEqual(actions(), [['view', mine.id, 'phone']]);
  store.sessions = [other];
  await page.selectDevice(used);
  assert.equal(actions().length, 1);
  assert.match(toasts.at(-1), /refresh/i);
});

test('cancellation and a lease taken during selection never issue open', async t => {
  const { page, store, actions } = await deviceList(t, [free]);
  page.selectDevice(free);
  page.cancelChoice();
  await page.chooseSession(mine);
  page.selectDevice(free);
  await page.chooseSession(other);
  store.listMobileDevicesFull = async () => [{ ...used, sessionId: 'someone' }];
  await page.chooseSession(mine);
  assert.deepEqual(actions(), []);
});

test('opening a free device waits for success and cannot navigate back across a host change', async t => {
  const { page, store, calls, actions } = await deviceList(t, [free]);
  let resolve;
  store.deviceOpen = (host, id, session) => {
    calls.push(['open', host, id, session]);
    return new Promise(r => { resolve = r; });
  };
  page.selectDevice(free);
  const choosing = page.chooseSession(mine);
  await settle();
  assert.deepEqual(actions(), [['open','h1','phone','s']]);
  page.hostId = 'h2';
  page.onHostChanged();
  resolve(used);
  await choosing;
  page.aboutToDisappear();
  assert.equal(actions().length, 1);
  const subscriptions = calls.filter(([k]) => k === 'retain' || k === 'release');
  assert.deepEqual(subscriptions.map(([k,h]) => [k,h]), [
    ['retain','h1'],['release','h1'],['retain','h2'],['release','h2'],
  ]);
  assert.equal(subscriptions[0][2], subscriptions[1][2]);
  assert.equal(subscriptions[2][2], subscriptions[3][2]);
  assert.equal(store.event, null);
});

test('one open uses the raw session, then navigates with the full id', async t => {
  const { page, actions } = await deviceList(t, [free]);
  page.selectDevice(free);
  await Promise.all([page.chooseSession(mine), page.chooseSession(mine)]);
  assert.deepEqual(actions(), [['open','h1','phone','s'],['view','h1/s','phone']]);
});

test('the session picker waits before selecting and never takes an operator from another session', async t => {
  const held = { ...used, id: 'busy', sessionId: 'other', operator: { user: true } };
  const { page, store, calls, actions } = await deviceList(t, [free,held], [mine], 'SurfacesPage');
  assert.deepEqual(page.openDevices(), []);
  await page.openDeviceSurface(held);
  assert.deepEqual(actions(), []);
  let resolve;
  store.deviceOpen = (host, id, session) => {
    calls.push(['open', host, id, session]);
    return new Promise(r => { resolve = r; });
  };
  const opening = page.openDeviceSurface(free);
  await settle();
  assert.equal(page.selectedDevice(), null);
  store.event('h1', { type: 'devices.changed', raw: { devices: [{ ...used, operator: { user: true } }] } });
  resolve(used);
  await opening;
  assert.equal(page.selectedDevice()?.id, 'phone');
  assert.equal(page.selectedDevice()?.operator.user, true);
  assert.deepEqual(actions(), [['open','h1','phone','s']]);
});

for (const name of ['HostDevicesPage', 'SurfacesPage']) {
  test(name + ' drops a device open across a lock, even after unlock', async t => {
    const { page, store, actions, lock } = await deviceList(t, [free], [mine], name);
    const list = Promise.withResolvers();
    store.listMobileDevicesFull = () => list.promise;
    if (name === 'HostDevicesPage') page.selectDevice(free);
    const opening = name === 'HostDevicesPage' ? page.chooseSession(mine) : page.openDeviceSurface(free);
    lock.lockCount++;
    list.resolve([free]);
    await opening;
    assert.deepEqual(actions(), []);
    assert.equal(page.busy, false);
    assert.ok(!page.openingDeviceId);
    store.listMobileDevicesFull = async () => [free];
    lock.isLocked = true;
    if (name === 'HostDevicesPage') {
      page.selectDevice(free);
      await page.chooseSession(mine);
    } else await page.openDeviceSurface(free);
    assert.deepEqual(actions(), []);
  });

  test(name + ' ignores an open receipt after a newer release', async t => {
    const { page, store, actions } = await deviceList(t, [free], [mine], name);
    const pending = Promise.withResolvers();
    store.deviceOpen = () => pending.promise;
    if (name === 'HostDevicesPage') page.selectDevice(free);
    const opening = name === 'HostDevicesPage' ? page.chooseSession(mine) : page.openDeviceSurface(free);
    await settle();
    for (const device of [used, free]) {
      store.event('h1', { type: 'devices.changed', raw: { devices: [device] } });
    }
    pending.resolve(used);
    await opening;
    assert.deepEqual(actions(), []);
    assert.equal(page.devices[0].sessionId, undefined);
  });
}

test('locking while the computer opens a device invalidates both the write and navigation', async t => {
  const { page, lock, store, actions, toasts } = await deviceList(t, [free]);
  const pending = Promise.withResolvers();
  let allowed;
  store.deviceOpen = (_host, _id, _session, current) => { allowed = current; return pending.promise; };
  page.selectDevice(free);
  const opening = page.chooseSession(mine);
  await settle();
  assert.equal(allowed(), true);
  lock.isLocked = true;
  assert.equal(allowed(), false);
  pending.resolve(used);
  await opening;
  assert.deepEqual(actions(), []);
  assert.deepEqual(toasts, []);
  store.event('h1', { type: 'devices.changed', raw: { devices: [used] } });
  page.selectDevice(used);
  assert.deepEqual(actions(), []);
});

test('archiving the chosen session cancels a queued open without reporting offline', async t => {
  const { page, store, actions, toasts } = await deviceList(t, [free]);
  const pending = Promise.withResolvers();
  let allowed;
  store.deviceOpen = (_host, _id, _session, current) => { allowed = current; return pending.promise; };
  page.selectDevice(free);
  const opening = page.chooseSession(mine);
  await settle();
  assert.equal(allowed(), true);
  store.sessions = [other, { ...mine, archivedAt: 100 }];
  assert.equal(allowed(), false);
  pending.reject(new Error('offline'));
  await opening;
  assert.deepEqual(actions(), []);
  assert.deepEqual(toasts, []);
  assert.equal(page.busy, false);
});

test('switching tabs retires a queued open and its late reply on the same host and session', async t => {
  const second = { ...used, id: 'second' };
  const { page, store, toasts } = await deviceList(t, [free, { ...used, id: 'first' }, second], [mine], 'SurfacesPage');
  const pending = Promise.withResolvers();
  let allowed;
  store.deviceOpen = (_host, _id, _session, current) => { allowed = current; return pending.promise; };
  const opening = page.openDeviceSurface(free);
  await settle();
  page.selectTab('device', second.id);
  const canWrite = allowed?.();
  pending.resolve(used);
  await opening;
  assert.equal(page.selectedDevice()?.id, second.id);
  assert.equal(canWrite, false);
  assert.equal(page.openingDeviceId, '');
  assert.deepEqual(toasts, []);
});

function preview() {
  const { store, lock } = deviceStore();
  const writes = [], toasts = [];
  store.sessions = [other, mine];
  store.readySession = other.id;
  store.showToast = message => toasts.push(message);
  store.clients.get('h1').call = (request, _upload, allowed, mode) => {
    const reply = Promise.withResolvers();
    writes.push({ request, allowed, mode, reply });
    return reply.promise;
  };
  const { DeviceViewerPage } = load('pages/DeviceViewerPage.ets', {
    ...kit, ...load('theme/SessionStrings.ets'), emptySecuritySnapshot: lock.snapshot,
    DeviceVideoController: class {}, parseMobileDeviceWireEvent,
  });
  const device = { ...used, operator: { sessionId: 's', user: false } };
  const page = Object.assign(new DeviceViewerPage.struct(), {
    store, hostId: mine.hostId, sessionId: 's', fullSessionId: mine.id,
    device, initialDevice: device, openedScope: store.hostViewScope, isOnScreen: true, watching: true,
  });
  return { page, store, writes, lock, toasts };
}

test('a computer preview stops its own turn without opening the thread and reports refusal', async () => {
  const { page, store, writes, toasts } = preview();
  assert.equal(store.isLive(mine.id), false);
  const stop = page.handleStopTurn();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].request.method, 'sessions.cancel');
  assert.deepEqual(writes[0].request.params, { sessionId: 's' });
  assert.equal(writes[0].allowed(), true);
  assert.equal(writes[0].mode, 'noReplay');
  writes[0].reply.reject(new Error('refused'));
  await stop;
  assert.equal(toasts.length, 1);
  assert.equal(page.controlBusy, false);
});

test('device writes keep the original lock and lease checks until the first frame', async () => {
  const { page, store, writes, lock } = preview();
  const open = store.deviceOpen('h1', free.id, 's', store.deviceActionGuard('h1'));
  assert.equal(writes[0].request.method, 'devices.open');
  assert.equal(writes[0].allowed(), true);
  lock.lockCount++;
  assert.equal(writes[0].allowed(), false);
  writes[0].reply.resolve({ result: used });
  await open;
  const take = page.handleTakeOver();
  assert.equal(writes[1].request.method, 'devices.stopAgent');
  assert.deepEqual(writes[1].request.params, { deviceId: free.id, sessionId: 's' });
  page.device.operator.user = true;
  assert.equal(writes[1].allowed(), false);
  writes[1].reply.resolve({});
  await take;
  const handBack = page.handleHandBack();
  assert.equal(writes[2].request.method, 'devices.handBack');
  assert.equal(writes[2].allowed(), true);
  writes[2].reply.resolve({});
  await handBack;
});

test('a stale device stop cannot affect the next device or clear its busy flag', async () => {
  const { page, writes, toasts } = preview();
  const first = page.handleStopTurn();
  page.initialDevice = { ...page.device, id: 'second' };
  page.onDevicePropChanged();
  page.watching = true;
  const second = page.handleStopTurn();
  assert.equal(writes.length, 2);
  assert.equal(writes[0].allowed(), false);
  writes[0].reply.reject(new Error('late'));
  await first;
  assert.equal(page.controlBusy, true);
  assert.deepEqual(toasts, []);
  writes[1].reply.resolve({});
  await second;
  assert.equal(page.controlBusy, false);
});

test('a queued stop stays cancelled when the same operator returns to the same device', async () => {
  const { page, writes, toasts } = preview();
  const change = device => page.handleHostEvent({ type: 'devices.changed', raw: { devices: [device] } });
  const first = page.handleStopTurn();
  change(page.initialDevice);
  assert.equal(writes[0].allowed(), true);
  change(used);
  change(page.initialDevice);
  assert.equal(writes[0].allowed(), false);
  assert.equal(page.controlBusy, false);
  const second = page.handleStopTurn();
  assert.equal(writes[1].allowed(), true);
  writes[0].reply.reject(new Error('offline'));
  await first;
  assert.deepEqual(toasts, []);
  assert.equal(page.controlBusy, true);
  writes[1].reply.resolve({});
  await second;
  assert.equal(page.controlBusy, false);
});

test('a new turn retires a queued stop even without a device update', async () => {
  const { page, store, writes, toasts } = preview();
  store.sessions = [other, { ...mine, startedAt: 100 }];
  const stop = page.handleStopTurn();
  store.sessions = [other, { ...mine, startedAt: 200 }];
  assert.equal(writes[0].allowed(), false);
  page.syncVisibility();
  assert.equal(page.controlBusy, false);
  writes[0].reply.reject(new Error('offline'));
  await stop;
  assert.deepEqual(toasts, []);
});

test('a takeover cannot cross a change of control reported by the parent page', async () => {
  const { page, writes, toasts } = preview();
  const first = page.handleTakeOver();
  const original = page.initialDevice;
  page.initialDevice = { ...used, operator: { sessionId: 's', user: true } };
  page.onDevicePropChanged();
  page.initialDevice = original;
  page.onDevicePropChanged();
  assert.equal(writes[0].allowed(), false);
  writes[0].reply.reject(new Error('offline'));
  await first;
  assert.deepEqual(toasts, []);
});

test('a reconnect retires the old operator until a watch or snapshot fallback is ready', async () => {
  const { page, writes } = preview();
  page.stopStream();
  const stale = page.handleStopTurn();
  assert.equal(writes.length, 0);
  await stale;
  page.fallbackReason = 'Snapshots';
  const fresh = page.handleStopTurn();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].allowed(), true);
  writes[0].reply.resolve({});
  await fresh;
});

test('preview controls reject locked, inactive or mismatched targets before sending', async () => {
  const { page, writes, lock } = preview();
  lock.isLocked = true;
  await page.handleStopTurn();
  lock.isLocked = false;
  page.inactive = true;
  await page.handleStopTurn();
  page.inactive = false;
  page.fullSessionId = other.id;
  await page.handleStopTurn();
  page.fullSessionId = mine.id;
  page.device.operator.sessionId = 'different';
  await page.handleStopTurn();
  page.device.sessionId = 'different';
  await page.handleTakeOver();
  assert.deepEqual(writes, []);
});

test('allowed mobile devices still use the independent forget request', async t => {
  const { page, actions } = await deviceList(t, [used], [mine], 'HostDevicesSettingsPage');
  await page.forget('phone');
  assert.deepEqual(actions(), [['forget','h1','phone']]);
});

test('opening a particular device goes to that tab, never another held device', async t => {
  const { page, actions } = await deviceList(t, [{ ...used, id: 'first' }, used], [mine], 'SurfacesPage');
  page.initialFocus = 'device';
  page.initialDeviceId = 'phone';
  page.pickDefaultSelection();
  assert.equal(page.selectedDevice()?.id, 'phone');
  page.initialDeviceId = 'missing';
  page.pickDefaultSelection();
  assert.equal(page.selectedDevice(), null);
  assert.deepEqual(actions(), []);
});

test('a live change of owner beats an older device list request in the session picker', async t => {
  const { page, store, actions } = await deviceList(t, [free], [mine], 'SurfacesPage');
  let resolve;
  store.listMobileDevicesFull = () => new Promise(r => { resolve = r; });
  const opening = page.openDeviceSurface(free);
  store.event('h1', { type: 'devices.changed', raw: { devices: [{ ...used, sessionId: 'other' }] } });
  resolve([free]);
  await opening;
  assert.deepEqual(actions(), []);
});

test('booting an Android virtual device selects its new serial on both paths', async t => {
  const avd = { ...free, platform: 'android', kind: 'emulator', id: 'avd:Pixel', state: 'shutdown' };
  const booted = { ...avd, sessionId: 's', state: 'booted', id: 'android:emulator-5554' };
  const host = await deviceList(t, [avd]);
  host.store.deviceOpen = async () => booted;
  host.page.selectDevice(avd);
  await host.page.chooseSession(mine);
  assert.deepEqual(host.actions(), [['view',mine.id,booted.id]]);
  const session = await deviceList(t, [avd], [mine], 'SurfacesPage');
  session.store.deviceOpen = async () => booted;
  await session.page.openDeviceSurface(avd);
  assert.equal(session.page.selectedDevice()?.id, booted.id);
});

test('leaving a session while a device opens discards its answer, even on the same computer', async t => {
  const { page, store } = await deviceList(t, [free], [mine], 'SurfacesPage');
  const late = Promise.withResolvers();
  store.deviceOpen = () => late.promise;
  const opening = page.openDeviceSurface(free);
  await settle();
  assert.equal(page.openingDeviceId, 'phone');
  page.sessionId = 'h1/other';
  page.onHostChanged();
  await settle();
  late.resolve(used);
  await opening;
  assert.equal(page.openingDeviceId, '');
  assert.equal(page.selectedDevice(), null);
  assert.deepEqual(page.openDevices(), []);
});

test('picker excludes other sessions and rechecks a released row by id', async t => {
  const held = { ...used, name: 'Held', sessionId: 'other' };
  const own = { ...used, id: 'own', name: 'Mine' };
  const { page, store, actions } = await deviceList(t, [held, own], [mine], 'SurfacesPage');
  page.selectedKind = 'picker';
  assert.equal(textOn(page).includes('Held'), false);
  assert.equal(textOn(page).includes('Mine'), true);
  store.event('h1', { type: 'devices.changed', raw: { devices: [free] } });
  store.listMobileDevicesFull = async () => [free];
  assert.ok(textOn(page).includes('Phone'));
  await page.openDeviceSurface(held);
  assert.deepEqual(actions(), [['open', 'h1', 'phone', 's']]);
});

test('failed device reads preserve the list and retry the requested device without a false owner warning', async t => {
  const { page, store, toasts } = await deviceList(t, [free], [mine], 'SurfacesPage');
  page.initialFocus = 'device';
  page.initialDeviceId = 'phone';
  page.embedded = true;
  store.listMobileDevicesFull = async () => { throw new Error('timeout'); };
  await page.reloadAll(true);
  assert.deepEqual(toasts, []);
  assert.equal(page.devices[0].id, 'phone');
  assert.ok(textOn(page).includes('Could not load devices.'));
  assert.ok(textOn(page).includes('Retry'));
  store.hostOnline = () => false;
  assert.ok(textOn(page).includes('Waiting for the computer to reconnect…'));
  store.hostOnline = () => true;
  store.listMobileDevicesFull = async () => [used];
  await page.retryDevices();
  assert.equal(page.selectedDevice()?.id, 'phone');
  assert.deepEqual(toasts, []);
});

test('only a successful current read can show an empty device picker', async t => {
  const { page, store } = await deviceList(t, [], [mine], 'SurfacesPage');
  page.selectedKind = 'picker';
  const late = Promise.withResolvers();
  store.listMobileDevicesFull = () => late.promise;
  const read = page.refreshDevicesList();
  assert.ok(!textOn(page).includes('No other devices'));
  store.event('h1', { type: 'devices.changed', raw: { devices: [] } });
  late.reject(new Error('timeout'));
  await read;
  assert.ok(textOn(page).includes('No other devices'));
  assert.ok(!textOn(page).includes('Retry'));
  await page.refreshDevicesList();
  assert.ok(!textOn(page).includes('No other devices'));
  assert.ok(textOn(page).includes('Retry'));
});

test('device rows identify the system, connection and owning session, keeping availability warnings', async t => {
  const { page } = await deviceList(t, [{ ...used, model: 'iPad Pro', osVersion: '18.5' }]);
  assert.match(textOn(page), /Simulator · iPadOS 18.5 · Used by My session/);
  const phone = { ...free, name: 'Phone', kind: 'physical', state: 'connected', osVersion: '18' };
  assert.match(page.detail({ ...phone, connection: 'usb' }), /iOS 18 · Connected by USB/);
  assert.match(page.detail({ ...phone, connection: 'network' }), /On the same Wi-Fi/);
  assert.doesNotMatch(page.detail(phone), /Wi-Fi|USB|not connected/i);
  assert.match(page.detail({ ...phone, state: 'unavailable' }), /isn't connected/);
  assert.match(page.detail({ ...free, kind: 'emulator', platform: 'android', state: 'shutdown' }),
    /Emulator · Android · This device is shut down/);
  page.language = 'zh-CN';
  assert.match(page.detail({ ...phone, connection: 'usb' }), /通过 USB 连接/);
});

test('the session menu explains what happens on disconnect without implying a shut down device is running', async t => {
  const { page } = await deviceList(t, [used], [mine], 'SurfacesPage');
  const label = device => page.deviceTabMenu(device).find(item => item.value.startsWith('Disconnect')).value;
  assert.equal(label(used), 'Disconnect (It stays on)');
  assert.match(label({ ...used, bootedByHost: true }), /shuts down/);
  assert.equal(label({ ...used, kind: 'physical' }), 'Disconnect (It stays connected)');
  assert.equal(label({ ...used, state: 'shutdown' }), 'Disconnect');
});
