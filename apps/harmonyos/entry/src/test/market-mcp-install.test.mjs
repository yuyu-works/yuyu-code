import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as mcp from '../main/ets/state/McpProtocol.ts';
import * as market from '../main/ets/state/MarketplaceProtocol.ts';
import * as copy from '../main/ets/yuyu/YuyuMarketText.ts';
import { openApp } from './app-store.mjs';

const old = {
  id: 'example.org/test', name: 'kept', title: 'Original', version: '1', source: 'registry',
  spec: { type: 'http', url: 'https://example.org/old' }, on: false, agents: ['agent'],
  toolsOff: ['edit'], terminal: true, importedWith: { path: 'custom' },
};

function install(previous = [old]) {
  const deps = { ...kit, ...mcp, ...market, ...copy };
  const { store, disk } = openApp(new Map(), {
    ...deps, writeAppearancePref() {}, writeStoredStringListPref() {}, LiveHost: { async forgetHost() {} },
    relayRegions: { officialPinOf: () => null, setHostRoutePreference() {}, accountChanged() {} },
  });
  const state = { A: [], B: structuredClone(previous), writes: [], cancelled: [], done: [] };
  state.disk = disk;
  state.messages = [];
  store.showToast = text => state.messages.push(text);
  store.hosts = ['A', 'B'].map(id => ({ id, name: 'Computer ' + id, connection: 'direct' }));
  store.onHostEvent = fn => { state.event = fn; return () => {}; };
  store.cancelConnectMcp = async (...args) => state.cancelled.push(args);
  store.requestHost = async (host, method, params) => {
    if (state.offline) throw new Error('offline');
    if (method === 'market.connect') return { loginId: 'login', kind: 'device' };
    if (method === 'settings.update') {
      const patch = structuredClone(params.patch.marketplace);
      if (state.legacy && patch.mcpEdit) throw new Error('marketplace.mcpEdit');
      state.writes.push(host);
      if (patch.mcp) state[host] = patch.mcp;
      for (const server of patch.mcpEdit?.put ?? []) {
        state[host] = state[host].filter(s => s.id !== server.id).concat(server);
      }
      for (const id of patch.mcpEdit?.remove ?? []) state[host] = state[host].filter(s => s.id !== id);
    }
    return { marketplace: { mcp: structuredClone(state[host]) } };
  };
  const { MarketplaceInstallSheet } = load('components/MarketplaceInstallSheet.ets', {
    ...deps, marketplaceStrings: () => ({ actionCancel: 'Cancel' }),
    setInterval: () => 1, clearInterval() {},
  });
  const page = Object.assign(new MarketplaceInstallSheet.struct(), {
    store, initialHostId: 'A', item: { id: old.id, source: 'registry', version: '2', name: 'New',
      description: '', specRaw: { type: 'http', url: 'https://example.org/new' }, oauthFlow: 'device' },
    getUIContext: () => ({ showAlertDialog: options => { state.dialog = options; } }),
    onInstalled: id => state.done.push(id),
    onClose: () => { state.closed = true; page.aboutToDisappear(); },
    bindDismiss: handler => { state.dismiss = handler; },
  });
  page.aboutToAppear();
  page.switchTargetHost('B');
  state.page = page;
  return state;
}

test('changing computers requires consent for the exact existing server before writing', async () => {
  const s = install();
  const pending = s.page.submitInstall();
  await settle();
  assert.deepEqual(s.writes, []);
  assert.match(s.dialog.message, /Computer B/);
  assert.match(s.dialog.message, /Original/);
  s.B[0].on = true;
  s.dialog.secondaryButton.action();
  await pending;
  await settle();
  assert.deepEqual(s.writes, []);
  assert.equal(s.B[0].on, true);
});

test('new servers save inputs before sign-in and replacements wait for success', async () => {
  for (const replacing of [false, true]) {
    const s = install(replacing ? [old] : []);
    s.page.item.oauthFlow = 'browser';
    s.page.inputValues = { workspace: 'sample' };
    const calls = [];
    const request = s.page.store.requestHost;
    s.page.store.requestHost = async (host, method, params) => {
      if (method !== 'settings.get') calls.push(method);
      if (method === 'market.connect') return { loginId: 'login', kind: 'browser' };
      return request(host, method, params);
    };
    const pending = s.page.submitInstall();
    await settle();
    if (replacing) s.dialog.secondaryButton.action();
    await pending;
    assert.equal(s.page.stage, 'waiting', s.page.errorText);
    const beforeLogin = replacing ? ['settings.update', 'market.connect']
      : ['settings.update', 'marketplace.setKeys', 'market.connect'];
    assert.deepEqual(calls, beforeLogin);
    s.event('B', { type: 'market.connectionChanged', raw: {
      serverId: old.id, loginId: 'login', connection: { state: 'connected' },
    } });
    await settle();
    assert.deepEqual(calls, replacing ? [...beforeLogin, 'marketplace.setKeys'] : beforeLogin);
    assert.deepEqual(s.done, ['B']);
  }
});

test('cancel, closing the sheet and failed sign-in restore the original raw entry on its computer', async () => {
  for (const exit of ['cancel', 'close', 'error', 'connect', 'legacy']) {
    const s = install();
    s.legacy = exit === 'legacy';
    if (exit === 'connect') s.page.store.marketConnect = async () => { throw new Error('offline'); };
    const pending = s.page.submitInstall();
    await settle();
    s.dialog?.secondaryButton.action();
    await pending;
    await settle();
    if (exit !== 'connect') assert.equal(s.page.stage, 'device', s.page.errorText);
    if (exit === 'close') s.page.aboutToDisappear();
    else if (exit === 'error') {
      s.event('B', { type: 'market.connectionChanged', raw: {
        serverId: old.id, loginId: 'login', connection: { state: 'error' }, error: 'failed',
      } });
    } else if (exit !== 'connect') await s.page.cancelAndRollback();
    await settle();
    assert.deepEqual(s.B, [old], exit);
    assert.deepEqual(s.writes, ['B', 'B']);
    assert.deepEqual(s.done, []);
  }
});

test('cancel only removes a fresh server still matching the installation receipt', async () => {
  for (const edit of [true, false]) {
    const s = install([]);
    await s.page.submitInstall();
    assert.equal(s.page.stage, 'device', s.page.errorText);
    if (edit) s.B[0].on = false;
    await s.page.cancelAndRollback();
    assert.deepEqual(s.cancelled, [['B', 'login']]);
    assert.deepEqual(s.B.map(x => x.on), edit ? [false] : []);
  }
});

test('only the active login can finish, even when its result arrives before the device code', async () => {
  const s = install([]);
  s.page.store.marketConnect = async () => {
    for (const loginId of ['login', 'other']) {
      s.event('B', { type: 'market.connectionChanged', raw: {
        serverId: old.id, loginId, connection: { state: loginId === 'login' ? 'connected' : 'error' },
      } });
    }
    return { loginId: 'login', kind: 'device' };
  };
  await s.page.submitInstall();
  await settle();
  assert.deepEqual(s.done, ['B']);
  assert.equal(s.page.stage, 'ready');
});

test('retry after a failed restore only retries the restore and keeps changes on other servers', async () => {
  const s = install();
  const pending = s.page.submitInstall();
  await settle();
  s.dialog.secondaryButton.action();
  await pending;
  const request = s.page.store.requestHost;
  s.page.store.showToast = () => {};
  s.page.store.requestHost = async () => { throw new Error('offline'); };
  await s.page.cancelAndRollback();
  assert.equal(s.page.restorePending, true);
  s.page.store.requestHost = request;
  const other = { ...old, id: 'other', name: 'other' };
  s.B.push(other);
  await s.page.submitInstall();
  assert.deepEqual(s.B, [other, old]);
  assert.deepEqual(s.done, []);
});

test('an unreadable server list never authorizes a new installation', async () => {
  const s = install([{}]);
  await s.page.submitInstall();
  assert.deepEqual(s.writes, []);
  assert.ok(s.page.errorText);
});

test('a settings event before the update reply requires a matching readback before connecting', async () => {
  for (const changed of [true, false]) {
    const s = install();
    const request = s.page.store.requestHost;
    s.page.store.requestHost = async (host, method, params) => {
      const result = await request(host, method, params);
      if (method !== 'settings.update') return result;
      if (changed) s.B[0].title = 'Edited elsewhere';
      return null;
    };
    const pending = s.page.submitInstall();
    await settle();
    s.dialog.secondaryButton.action();
    await pending;
    if (changed) {
      assert.equal(s.page.stage, 'form');
      assert.equal(s.B[0].title, 'Edited elsewhere');
    } else {
      assert.equal(s.page.stage, 'device', s.page.errorText);
      await s.page.cancelAndRollback();
      assert.deepEqual(s.B, [old]);
    }
  }
});

async function replace(s) {
  const pending = s.page.submitInstall();
  await settle();
  s.dialog.secondaryButton.action();
  s.dialog = undefined;
  await pending;
}

async function reconnect(s, id = 'B') {
  s.offline = false;
  const { store } = s.page;
  for (const method of ['refreshHostAgents', 'refreshHostModelProviders', 'refreshHostProjects', 'syncRelayPrefer',
    'refreshDevices', 'loadHostList', 'refreshTasks', 'refreshRoutines', 'refreshWorkflows', 'refreshSshServers',
    'refreshAgentInbox', 'refreshPendingDiscovery', 'refreshHostSettings', 'refreshStarState',
    'reconcileHostUpdateOnConnect', 'refreshHostRemoteStatus', 'refreshBots', 'refreshCommands', 'refreshAgentOptions']) {
    store[method] = async () => {};
  }
  store.clients.set(id, { wire: { identify() {} }, setConnected() {}, cancelCalls() {} });
  store.connected({ id, name: id, route: 'direct', platform: 'darwin', addresses: [] }, false, 'phone');
  await settle();
}

test('offline cancellation keeps a replacement in memory after confirmed dismissal until its computer reconnects', async () => {
  const s = install();
  await replace(s);
  s.offline = true;
  await s.page.cancelAndRollback();
  assert.equal(s.page.restorePending, true);
  assert.equal(s.disk.size, 0);
  assert.equal(typeof s.dismiss, 'function');
  s.dismiss();
  assert.match(s.dialog.message, /reconnect/i);
  s.dialog.primaryButton.action();
  assert.ok(!s.closed);
  s.dismiss();
  s.dialog.secondaryButton.action();
  assert.equal(s.closed, true);
  await reconnect(s, 'A');
  assert.deepEqual(s.writes, ['B']);
  await reconnect(s);
  assert.deepEqual(s.B, [old]);
  assert.deepEqual(s.writes, ['B', 'B']);
  await reconnect(s);
  assert.deepEqual(s.writes, ['B', 'B']);
});

test('a later edit survives reconnection and the user hears why it was kept', async () => {
  const s = install();
  await replace(s);
  s.offline = true;
  await s.page.cancelAndRollback();
  s.page.aboutToDisappear();
  await settle();
  s.B[0].title = 'Edited elsewhere';
  s.messages.length = 0;
  await reconnect(s);
  assert.equal(s.B[0].title, 'Edited elsewhere');
  assert.deepEqual(s.writes, ['B']);
  assert.match(s.messages.join(' '), /changed/i);
  await reconnect(s);
  assert.equal(s.messages.length, 1);
});

test('a replacement applied before a lost reply is restored even without the sheet', async () => {
  const s = install();
  const request = s.page.store.requestHost;
  s.page.store.requestHost = async (...args) => {
    const result = await request(...args);
    if (args[1] === 'settings.update' && s.writes.length === 1) {
      s.offline = true;
      throw new Error('reply lost');
    }
    return result;
  };
  await replace(s);
  s.page.aboutToDisappear();
  await settle();
  assert.deepEqual(s.writes, ['B']);
  await reconnect(s);
  assert.deepEqual(s.B, [old]);
  assert.deepEqual(s.done, []);
});

test('reconnection does not undo an active login or a completed replacement', async () => {
  const s = install();
  await replace(s);
  await reconnect(s);
  assert.deepEqual(s.writes, ['B']);
  s.event('B', { type: 'market.connectionChanged', raw: {
    serverId: old.id, loginId: 'login', connection: { state: 'connected' },
  } });
  await settle();
  await reconnect(s);
  assert.deepEqual(s.done, ['B']);
  assert.deepEqual(s.writes, ['B']);
});

test('a pending restore cannot cross accounts or a forgotten computer', async () => {
  for (const action of ['account', 'forget']) {
    const s = install();
    const { store } = s.page;
    await replace(s);
    s.offline = true;
    await s.page.cancelAndRollback();
    s.page.aboutToDisappear();
    store.connections.clear();
    store.refreshDevices = async () => {};
    if (action === 'account') {
      store.signedInAccount = 'previous';
      store.botShareQueue = () => ({ accountChanged() {} });
      store.accountChanged();
    } else {
      store.isAppLocked = () => false;
      await store.removeHost('B');
    }
    await reconnect(s);
    assert.deepEqual(s.writes, ['B'], action);
  }
});

test('a reconnect resolves the retry state even when the sheet stays open', async () => {
  const s = install();
  await replace(s);
  s.offline = true;
  await s.page.cancelAndRollback();
  await reconnect(s);
  assert.deepEqual(s.B, [old]);
  assert.equal(s.page.restorePending, false);
  assert.equal(s.page.change, null);
  assert.equal(s.page.errorText, '');
});
