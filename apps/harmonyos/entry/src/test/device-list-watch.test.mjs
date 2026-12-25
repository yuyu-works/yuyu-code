import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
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
