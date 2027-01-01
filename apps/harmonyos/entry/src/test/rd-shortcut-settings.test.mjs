import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import * as kit from '@yuyu/kit';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { HostSessions } from '../main/ets/state/HostSessions.ts';
import { openApp } from './app-store.mjs';

const list = (...ids) => ids.map(id => ({ id, hand: true }));
const defaults = [];
const protections = { enabled: false, shareClipboard: false, privacyScreen: true, autoLockOnDisconnect: true };
const combo = { id: 'u-42abcxyz', name: 'Launch', key: { code: 'F3', modifiers: ['shift', 'meta'] } };

function gate(t) {
  const pending = Promise.withResolvers();
  t.after(() => pending.resolve());
  return pending;
}

function computer(shortcuts = {}) {
  const clients = new Set();
  return {
    clients, settings: { general: { promptSuggestions: true }, remoteDesktop: { ...protections, shortcuts } },
    publish(snapshot = this.settings) {
      for (const client of clients) client.receive({ type: 'settings.changed', settings: structuredClone(snapshot) });
    },
  };
}

// Use the real store and settings protocol on every phone. Only the preferences
// device and the computer at the far end of each HostSessions link are simulated.
function phone(t, host, { id = 'h1', disk = new Map(), scope = 'official', pairing = 1, account = '' } = {}) {
  const accountSession = { state: account === null ? { status: 'loading' } : account
    ? { status: 'signedIn', reading: { account: { id: account } } } : { status: 'signedOut' } };
  const device = { disk, scope, pairing, accountSession, requests: [], writes: [] };
  const prefs = load('state/AppearancePrefs.ets', {
    preferences: { getPreferencesSync: () => ({
      getAllSync: () => Object.fromEntries(disk),
      getSync: (key, fallback) => disk.get(key) ?? fallback,
      hasSync: key => disk.has(key),
      putSync: (key, value) => disk.set(key, value),
      deleteSync: key => disk.delete(key),
      async flush() { await device.flush; if (device.readOnly) throw new Error('Read only'); },
    }) },
  });
  prefs.initializeAppearancePrefs({});
  const currentHostStorageScope = () => device.scope;
  const LiveHost = { pairingKey: hostId => JSON.stringify([device.scope, hostId, device.pairing]) };
  const { store } = openApp(new Map(), { currentHostStorageScope, LiveHost });
  store.hosts[0].id = id;
  store.connections.set(id, { carriesBytes: true, connectionGeneration: 1 });
  const client = new HostSessions(id, 'Desktop', async (raw, upload, response, canSend, mode) => {
    const request = JSON.parse(raw);
    const { method, params } = request;
    device.requests.push(method);
    const reply = result => client.receive({ type: 'response', id: request.id, result });
    const reject = () => client.receive({
      type: 'error', id: request.id, error: { code: 'forbidden', message: 'Unavailable' },
    });
    if (method === 'settings.get') {
      const snapshot = structuredClone(host.settings);
      await device.read;
      if (device.denyRead) return reject();
      return reply(snapshot);
    }
    if (method !== 'settings.update') throw new Error(method);
    await device.beforeSend;
    if (!canSend(false, true)) throw new Error('Disconnected');
    device.writes.push({ params, mode });
    await device.apply;
    if (device.denyWrite) return reject();
    Object.assign(host.settings.remoteDesktop.shortcuts, params.patch.remoteDesktop.shortcuts);
    const snapshot = structuredClone(host.settings);
    host.publish();
    await device.ack;
    reply(snapshot);
  }, update => store.receiveUpdate(id, update));
  host.clients.add(client);
  store.clients.set(id, client);
  t.after(() => host.clients.delete(client));
  const { DesktopShortcutSettings } = load('state/DesktopShortcutSettings.ets', {
    ...kit, ...prefs, currentHostStorageScope, accountSession,
  });
  device.open = async (platform = 'darwin') => {
    const view = { failures: 0, seen: [], errors: [] };
    const settings = new DesktopShortcutSettings(store, id, platform, (items, local) => {
      view.items = items;
      view.local = local;
      view.seen.push(items);
    }, kind => { view.errors.push(kind); view.failures++; }, () => !device.switched);
    t.after(() => settings.close());
    view.settings = settings;
    settings.start();
    await setImmediate();
    return view;
  };
  return Object.assign(device, { prefs, store, DesktopShortcutSettings });
}

test('a second phone reads the edited list and only the target OS is ever written', async t => {
  const host = computer({ windows: list('taskView') });
  const a = phone(t, host);
  const first = await a.open();
  assert.deepEqual(first.items, defaults);
  assert.equal(first.local, false);
  first.settings.update([combo, { id: 'save', hand: true, enabled: true }, { id: 'save', hand: true }, { id: 'unknown', hand: true }]);
  const expected = [combo, { id: 'save', hand: true }];
  assert.deepEqual(first.items, defaults);
  await setImmediate();
  assert.deepEqual(first.items, expected);
  assert.deepEqual(a.writes, [{
    params: { patch: { remoteDesktop: { shortcuts: { mac: expected } } } }, mode: 'guarded',
  }]);
  const b = phone(t, host);
  assert.deepEqual((await b.open()).items, expected);
  const linux = await b.open('linux');
  assert.equal(linux.settings.os, 'windows');
  assert.deepEqual(linux.items, list('taskView'));
  linux.settings.update([]);
  await setImmediate();
  assert.deepEqual(b.writes, [{
    params: { patch: { remoteDesktop: { shortcuts: { windows: [] } } } }, mode: 'guarded',
  }]);
  assert.deepEqual(host.settings.remoteDesktop, { ...protections, shortcuts: { mac: expected, windows: [] } });
  assert.deepEqual(first.items, expected);
  assert.deepEqual((await a.open('win32')).items, []);
  assert.equal(a.disk.size + b.disk.size, 0);
});

test('the last arrival wins even when the first phone is still waiting for its reply', async t => {
  const host = computer({ windows: list('paste') });
  const a = phone(t, host);
  const b = phone(t, host);
  const first = await a.open();
  const second = await b.open();
  const delayed = gate(t);
  a.ack = delayed.promise;
  first.settings.update(list('save'));
  await setImmediate();
  assert.deepEqual(second.items, list('save'));
  second.settings.update(list('undo', 'search'));
  await setImmediate();
  delayed.resolve();
  await setImmediate();
  assert.deepEqual(first.items, list('undo', 'search'));
  assert.deepEqual(second.items, first.items);
  assert.deepEqual(host.settings.remoteDesktop.shortcuts, { windows: list('paste'), mac: first.items });
  assert.equal(first.failures + second.failures, 0);
});

test('one edit locks the list until a fresh read after the reply, without a second write', async t => {
  const host = computer({ mac: list('copy') });
  const device = phone(t, host);
  const view = await device.open();
  const delayed = gate(t);
  device.ack = delayed.promise;
  view.settings.update(list('save'));
  view.settings.update(list('undo'));
  await setImmediate();
  host.settings.remoteDesktop.shortcuts.mac = list('search');
  host.publish({ remoteDesktop: { shortcuts: { mac: list('paste') } } });
  await setImmediate();
  assert.equal(view.settings.ready, false);
  assert.deepEqual(view.items, list('copy'));
  assert.deepEqual(device.requests, ['settings.get', 'settings.update']);
  delayed.resolve();
  await setImmediate();
  assert.deepEqual(device.requests, ['settings.get', 'settings.update', 'settings.get']);
  assert.deepEqual(view.items, list('search'));
  assert.equal(view.settings.ready, true);
});

test('a settings notice only invalidates the snapshot, including during a read', async t => {
  const host = computer();
  const device = phone(t, host);
  const delayed = gate(t);
  device.read = delayed.promise;
  const view = await device.open();
  host.settings.remoteDesktop.shortcuts.mac = [...list('copy', 'copy'), { id: 'broken', hand: true }, { id: 'save', hand: true }];
  device.read = undefined;
  host.publish({ remoteDesktop: { shortcuts: { mac: list('search') } } });
  await setImmediate();
  assert.deepEqual(device.requests, ['settings.get', 'settings.get']);
  assert.deepEqual(view.items, list('copy', 'save'));
  delayed.resolve();
  await setImmediate();
  assert.equal(view.seen.length, 1);
  const size = device.store.hostEventListeners.size;
  view.settings.close();
  assert.equal(device.store.hostEventListeners.size, size - 1);
  host.publish();
  await setImmediate();
  assert.equal(device.requests.length, 2);
});

test('only a successful snapshot missing shortcuts enables the pairing-specific phone list', async t => {
  const host = computer();
  delete host.settings.remoteDesktop.shortcuts;
  const disk = new Map();
  const a = phone(t, host, { disk });
  a.denyRead = true;
  const view = await a.open();
  assert.equal(view.failures, 1);
  assert.equal(view.local, undefined);
  view.settings.update(list('search'));
  assert.equal(disk.size, 0);
  a.denyRead = false;
  view.settings.start();
  await setImmediate();
  assert.equal(view.local, true);
  assert.deepEqual(view.items, defaults);
  view.settings.update([combo]);
  await setImmediate();
  assert.equal(a.writes.length, 0);
  assert.deepEqual((await phone(t, host, { disk }).open()).items, [combo]);
  assert.deepEqual((await a.open('win32')).items, defaults);
  for (const other of [{ disk, scope: 'company' }, { disk, pairing: 2 }, { disk, id: 'h2' }, {}]) {
    assert.deepEqual((await phone(t, host, other).open()).items, defaults);
  }
  a.readOnly = true;
  view.settings.update([]);
  await setImmediate();
  assert.equal(view.failures, 2);
  assert.deepEqual(view.items, [combo]);
  a.prefs.forgetDesktopSound('official', 'h1');
  assert.equal(disk.size, 0);
  host.settings.remoteDesktop.shortcuts = {};
  host.publish();
  await setImmediate();
  assert.equal(view.local, false);
  assert.deepEqual(view.items, defaults);
});

test('a malformed snapshot or failed edit does not turn into an old-computer preference', async t => {
  const host = computer(null);
  const device = phone(t, host);
  const view = await device.open();
  assert.equal(view.failures, 1);
  assert.equal(view.local, undefined);
  host.settings.remoteDesktop.shortcuts = { mac: list('save') };
  host.publish();
  await setImmediate();
  device.denyWrite = true;
  view.settings.update(list('copy'));
  await setImmediate();
  assert.deepEqual(view.items, list('save'));
  assert.equal(view.failures, 2);
  assert.equal(view.local, false);
  assert.equal(device.disk.size, 0);
});

for (const reason of ['account', 'pairing', 'reconnect', 'computer', 'offline']) {
  test(`${reason} blocks a delayed send from the old desktop`, async t => {
    const host = computer();
    const device = phone(t, host);
    const view = await device.open();
    const delayed = gate(t);
    device.beforeSend = delayed.promise;
    view.settings.update(list('search'));
    await setImmediate();
    assert.equal(device.requests.filter(m => m === 'settings.update').length, 1);
    if (reason === 'account') device.accountSession.state = { status: 'signedIn', reading: { account: { id: 'bob' } } };
    if (reason === 'computer') device.switched = true;
    if (reason === 'offline') device.store.hosts[0].signal = 'offline';
    if (reason === 'pairing') device.pairing++;
    if (reason === 'reconnect') device.store.connections.get('h1').connectionGeneration++;
    delayed.resolve();
    await setImmediate();
    view.settings.update(list('save'));
    assert.deepEqual(device.writes, []);
    assert.deepEqual(host.settings.remoteDesktop.shortcuts, {});
    assert.equal(view.failures, 0);
    assert.deepEqual(view.items, defaults);
  });
}

test('paired phone lists stay with their signed-in account or guest across restarts and unpairing', async t => {
  const host = computer();
  delete host.settings.remoteDesktop.shortcuts;
  const disk = new Map();
  const phones = [];
  for (const [account, items] of [['alice', [combo]], ['', []], ['bob', list('save')]]) {
    const device = phone(t, host, { account, disk });
    const view = await device.open();
    assert.deepEqual(view.items, defaults);
    view.settings.update(items);
    await setImmediate();
    device.accountSession.state = { status: 'signedIn', reading: { account: { id: 'changed' } } };
    view.settings.update(list('lockScreen'));
    await setImmediate();
    phones.push(device);
  }
  const unknown = phone(t, host, { account: null, disk });
  const hidden = await unknown.open();
  assert.equal(hidden.items, undefined);
  hidden.settings.update([combo]);
  assert.deepEqual(unknown.requests, []);
  for (const [account, items] of [['alice', [combo]], ['', []], ['bob', list('save')]]) {
    const device = phone(t, host, { account, disk });
    assert.deepEqual((await device.open()).items, items);
  }
  assert.equal(phones.flatMap(device => device.writes).length, 0);
  phones[0].prefs.forgetDesktopSound('official', 'h1');
  assert.equal(disk.size, 0);
  assert.deepEqual((await phone(t, host, { account: 'alice', disk }).open()).items, defaults);
});

for (const fails of [false, true]) {
  test('a reopened desktop waits for its single outstanding write, failure=' + fails, async t => {
    const host = computer({ mac: list('copy') });
    const device = phone(t, host);
    const view = await device.open();
    const delayed = gate(t);
    device.beforeSend = delayed.promise;
    device.denyWrite = fails;
    view.settings.update(list('save'));
    view.settings.close();
    const next = await device.open();
    assert.equal(next.settings.ready, false);
    assert.deepEqual(device.requests, ['settings.get', 'settings.update']);
    delayed.resolve();
    await setImmediate();
    assert.deepEqual(device.requests, ['settings.get', 'settings.update', 'settings.get']);
    assert.deepEqual(next.items, list(fails ? 'copy' : 'save'));
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.items, list('copy'));
  });
}

test('failed writes leave the host list in place and never resend', async t => {
  const host = computer({ mac: list('copy') });
  const device = phone(t, host);
  const view = await device.open();
  device.denyWrite = true;
  view.settings.update(list('save'));
  assert.deepEqual(view.items, list('copy'));
  await setImmediate();
  assert.deepEqual(view.errors, ['write']);
  assert.deepEqual(view.items, list('copy'));
  assert.equal(view.settings.ready, true);
  assert.equal(device.disk.size, 0);
  view.settings.close();
  device.denyWrite = false;
  assert.deepEqual((await device.open()).items, list('copy'));
  assert.equal(device.writes.length, 1);
});

test('a phone list also waits for durable storage before showing one edit', async t => {
  const host = computer();
  delete host.settings.remoteDesktop.shortcuts;
  const device = phone(t, host);
  const view = await device.open();
  const saving = gate(t);
  device.flush = saving.promise;
  view.settings.update([combo]);
  view.settings.update(list('paste'));
  assert.equal(view.settings.ready, false);
  assert.deepEqual(view.items, defaults);
  saving.resolve();
  await setImmediate();
  assert.deepEqual(view.items, [combo]);
  assert.equal(view.settings.ready, true);
  assert.deepEqual(device.writes, []);
});

test('edits wait for a successful read on this opening even after a previous success', async t => {
  const host = computer({ mac: list('copy') });
  const device = phone(t, host);
  const view = await device.open();
  const delayed = gate(t);
  device.read = delayed.promise;
  device.denyRead = true;
  view.settings.start();
  view.settings.update(list('search'));
  delayed.resolve();
  await setImmediate();
  view.settings.update(list('save'));
  await setImmediate();
  assert.deepEqual(device.writes, []);
  assert.deepEqual(view.errors, ['read']);
  const { desktopShortcutStrings } = load('yuyu/DesktopShortcutStrings.ets', { ...kit, ...load('yuyu/RemoteDesktopStrings.ets') });
  assert.equal(desktopShortcutStrings('zh-CN').failed, '读不到，再试一次');
  assert.equal(desktopShortcutStrings('zh-CN').notSaved, '没存上，再试一次');
});

function useDirectDesktop(store) {
  const link = new kit.HostLink({}, {}, {});
  Object.assign(link, {
    host: { id: 'h1', name: 'Mac', platform: 'darwin', addresses: [] }, key: {},
    welcomed: true, compareSoon() {},
    connection: { isDirect: true, failure: null, carriesBytes: true, networkChanged() {}, probe() {},
      welcomeFeatures: [kit.DATA_LANE_FEATURE] },
  });
  const binding = link.desktopConnection('h1', () => {}, () => assert.fail('the direct lane stays open'));
  binding.options.selected('direct');
  store.connections.set('h1', link);
  store.foreground = false;
  return binding;
}

for (const duringRead of [true, false]) {
  test(`a direct desktop resubscribes to shortcut settings after a network change (reading: ${duringRead})`, async t => {
    const host = computer({ mac: list('copy') });
    const device = phone(t, host);
    const { store, DesktopShortcutSettings } = device;
    const binding = useDirectDesktop(store);
    const { DesktopStage } = load('pages/RemoteDesktopPage.ets', { ...kit, DesktopShortcutSettings });
    const stage = Object.assign(Object.create(DesktopStage.struct.prototype), {
      store, hostId: 'h1', visible: true, foreground: true, security: {}, choices: binding,
      info: { phase: 'live', control: true, hasPicture: true }, platform: () => 'darwin',
      arrange() {}, shortcutItems: [], shortcutOS: 'mac', shortcutPlan: { shortcuts: {} },
    });
    t.after(() => stage.stopShortcuts());
    const delayed = gate(t);
    if (duringRead) device.read = delayed.promise;
    stage.loadShortcuts();
    await setImmediate();
    const old = stage.shortcutSettings;
    host.settings.remoteDesktop.shortcuts.mac = list('search');
    device.read = undefined;
    store.networkChanged(false);
    await setImmediate();
    assert.equal(binding.allowed(), true);
    assert.deepEqual(stage.shortcutItems, list('search'));
    assert.equal(device.requests.filter(m => m === 'settings.get').length, 2);
    delayed.resolve();
    old.update(list('paste'));
    await setImmediate();
    assert.deepEqual(stage.shortcutItems, list('search'));
    assert.equal(device.writes.length, 0);
    host.settings.remoteDesktop.shortcuts.mac = list('lockScreen');
    host.publish();
    await setImmediate();
    assert.deepEqual(stage.shortcutItems, list('lockScreen'));
    stage.shortcutSettings.update(list('lockScreen', 'save'));
    await setImmediate();
    assert.equal(device.writes.length, 1);
    assert.equal(store.hostEventListeners.size, 1);
    stage.stopShortcuts();
    assert.equal(store.hostConnectionListeners.size, 0);
  });
}

for (const reason of ['account', 'pairing', 'offline', 'reconnect']) {
  test('an open editor closes on ' + reason + ' and discards a late read', async t => {
    const host = computer({ mac: list('save') });
    const device = phone(t, host);
    const { store, DesktopShortcutSettings } = device;
    const closed = [];
    const { DesktopStage } = load('pages/RemoteDesktopPage.ets', {
      ...kit, DesktopShortcutSettings, backSteps: { open: () => 42, close: id => closed.push(id) },
    });
    const stage = Object.assign(Object.create(DesktopStage.struct.prototype), {
      store, hostId: 'h1', visible: true, foreground: true, security: {}, choices: {}, chrome: true,
      info: { phase: 'live', control: true, hasPicture: true }, platform: () => 'darwin',
      arrange() {}, shortcutItems: [], shortcutOS: 'mac', shortcutPlan: { shortcuts: {} },
    });
    t.after(() => stage.stopShortcuts());
    stage.syncShortcuts();
    await setImmediate();
    const read = gate(t);
    device.read = read.promise;
    stage.editShortcuts();
    assert.equal(stage.shortcutStep, 42);
    assert.equal(stage.shortcutStatus, 'reading');
    if (reason === 'account') device.accountSession.state = { status: 'signedIn', reading: { account: { id: 'b' } } };
    if (reason === 'pairing') device.pairing++;
    if (reason === 'offline') store.hosts[0].signal = 'offline';
    if (reason === 'reconnect') store.connections.get('h1').connectionGeneration++;
    host.settings.remoteDesktop.shortcuts.mac = list('paste');
    device.read = undefined;
    store.notifyHostConnectionChanged('');
    assert.deepEqual(closed, [42]);
    assert.equal(stage.shortcutStep, 0);
    read.resolve();
    await setImmediate();
    assert.deepEqual(stage.shortcutItems, reason === 'offline' ? [] : list('paste'));
  });
}

for (const denied of [true, false]) {
  test('a failed write reports only the result of the recovery read, denied=' + denied, async t => {
    const host = computer({ mac: list('copy') });
    const device = phone(t, host);
    const view = await device.open();
    const read = gate(t);
    device.read = read.promise;
    device.denyRead = denied;
    device.denyWrite = true;
    host.settings.remoteDesktop.shortcuts.mac = list('search');
    view.settings.update(list('save'));
    await setImmediate();
    assert.deepEqual(device.requests, ['settings.get', 'settings.update', 'settings.get']);
    assert.deepEqual(view.errors, []);
    assert.equal(view.settings.ready, false);
    read.resolve();
    await setImmediate();
    assert.deepEqual(view.errors, [denied ? 'read' : 'write']);
    assert.equal(view.settings.ready, !denied);
    if (denied) {
      view.settings.update(list('undo'));
      device.denyRead = false;
      view.settings.start();
      await setImmediate();
      assert.deepEqual(view.errors, ['read']);
    }
    assert.deepEqual(view.items, list('search'));
    assert.equal(device.writes.length, 1);
  });
}

for (const denied of [false, true]) {
  for (const networkFirst of [true, false]) {
    test(`a direct viewer waits across network generations, denied=${denied}, network first=${networkFirst}`, async t => {
      const host = computer({ mac: list('copy') });
      const device = phone(t, host);
      const binding = useDirectDesktop(device.store);
      const first = await device.open();
      const delayed = gate(t);
      device.apply = delayed.promise;
      device.denyWrite = denied;
      first.settings.update(list('save'));
      await setImmediate();
      assert.equal(device.writes.length, 1);
      first.settings.close();
      if (!networkFirst) {
        delayed.resolve();
        await setImmediate();
      }
      device.store.networkChanged(false);
      assert.equal(binding.allowed(), true);
      assert.equal(first.settings.sameConnection(), false);
      const next = await device.open();
      if (networkFirst) {
        next.settings.start();
        await setImmediate();
        assert.deepEqual(device.requests, ['settings.get', 'settings.update']);
        assert.equal(next.settings.ready, false);
        next.settings.update(list('paste'));
        delayed.resolve();
        await setImmediate();
      }
      assert.equal(next.settings.ready, true);
      assert.deepEqual(next.items, list(denied ? 'copy' : 'save'));
      assert.deepEqual(device.requests, ['settings.get', 'settings.update', 'settings.get']);
      assert.deepEqual(first.errors, []);
      assert.deepEqual(next.errors, []);
      assert.equal(device.writes.length, 1);
    });
  }
}

test('signed-out directly paired phone manages shortcuts; only unverified accounts fail and recover cleanly', async t => {
  // 1. Signed-out direct pairing works on both new hosts and old hosts (isolated owner='' bucket)
  const newHost = computer({ mac: list('copy') });
  for (const error of ['', 'expired']) {
    const hostForCase = computer({ mac: list('copy') });
    const device = phone(t, hostForCase, { account: '' });
    device.accountSession.state = { status: 'signedOut', error };
    const view = await device.open();
    assert.equal(view.settings.hasOwner(), true);
    assert.equal(view.settings.ready, true);
    assert.deepEqual(view.items, list('copy'));
    view.settings.update(list('copy', 'save'));
    await setImmediate();
    assert.deepEqual(hostForCase.settings.remoteDesktop.shortcuts.mac, list('copy', 'save'));
  }

  // 2. Unverified account states (loading, signingIn, storage error) fail read without writing
  for (const state of [
    { status: 'loading', error: '' },
    { status: 'signingIn', error: '' },
    { status: 'signedOut', error: 'storage' },
  ]) {
    const device = phone(t, newHost, { account: null });
    device.accountSession.state = state;
    const view = await device.open();
    assert.equal(view.settings.hasOwner(), false);
    assert.equal(view.settings.ready, false);
    assert.deepEqual(view.errors, ['read']);
    view.settings.update(list('paste'));
    await setImmediate();
    assert.deepEqual(device.requests, []);
  }

  // 3. DesktopStage recovers an open Manage sheet when unverified loading settles to signedOut,
  //    and closes the Manage sheet if a verified signedOut user later signs in.
  const host = computer({ mac: list('switchApp') });
  const device = phone(t, host, { account: null });
  const { store, DesktopShortcutSettings } = device;
  const closed = [];
  const { DesktopStage } = load('pages/RemoteDesktopPage.ets', {
    ...kit, DesktopShortcutSettings, backSteps: { open: () => 11, close: id => closed.push(id) },
  });
  const stage = Object.assign(Object.create(DesktopStage.struct.prototype), {
    store, hostId: 'h1', visible: true, foreground: true, security: {}, choices: {}, chrome: true,
    info: { phase: 'live', control: true, hasPicture: true }, platform: () => 'darwin',
    arrange() {}, refreshShading() {}, shortcutItems: [], shortcutOS: 'mac', shortcutPlan: { shortcuts: {} },
  });
  t.after(() => stage.stopShortcuts());
  stage.syncShortcuts();
  await setImmediate();
  stage.editShortcuts();
  assert.equal(stage.shortcutStep, 11);
  assert.equal(stage.shortcutStatus, 'failed');
  assert.equal(stage.shortcutSettings.hasOwner(), false);

  // Account verification completes as signedOut (directly paired): sheet stays open and loads!
  device.accountSession.state = { status: 'signedOut', error: '' };
  stage.accountState = device.accountSession.state;
  stage.syncShortcuts();
  await setImmediate();
  assert.equal(stage.shortcutStep, 11, 'open Manage sheet stays open when unverified resolves');
  assert.deepEqual(closed, []);
  assert.equal(stage.shortcutStatus, 'ready');
  assert.equal(stage.shortcutSettings.hasOwner(), true);
  assert.deepEqual(stage.shortcutItems, list('switchApp'));

  // Now a real account change (signedOut -> signedIn) closes the open Manage sheet immediately
  device.accountSession.state = { status: 'signedIn', reading: { account: { id: 'alice' } }, error: '' };
  stage.accountState = device.accountSession.state;
  stage.syncShortcuts();
  await setImmediate();
  assert.equal(stage.shortcutStep, 0);
  assert.deepEqual(closed, [11]);
});
