import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as model from '../main/ets/yuyu/parity/YuyuYouModel.ts';

import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';
import { youWords } from '../main/ets/yuyu/parity/YuyuYouText.ts';
import { resolveEffectiveDeviceName } from '../main/ets/state/DeviceNameModel.ts';

const { stringsFor } = load('theme/Strings.ets');
function mount(t, options = {}) {
  const accountSession = { sessionGeneration: 1 };
  const connections = new Set(), actions = [], generation = { a: 1, b: 1, c: 1 };
  const reads = { granted: true, bytes: 13, ...options };
  const messages = [];
  const store = {
    textSizeIndex: 2, defaultDeviceName: () => 'Tablet', chosenDeviceName: '',
    hostOnline: id => id !== 'c', shouldShowStarPrompt: () => true, starBusy: false,
    showToast: msg => messages.push(msg), setChosenDeviceName: name => actions.push(['name', name]),
    async starViaHost(id) { actions.push(id); return true; },
    markStarOpened: () => actions.push('read'), dismissStarPrompt: () => actions.push('dismiss'),
    hosts: ['a', 'b', 'c'].map(id => ({ id, signal: id === 'c' ? 'offline' : 'connected' })),
    hostPairingKey: id => JSON.stringify(['official', id, 0]),
    selectedHostId: 'b', hostConnectionGeneration: id => generation[id],
    starStateByHost: { a: { ghInstalled: true, ghAccount: 'A' }, b: { gh: false },
      c: { ghInstalled: true, ghAccount: 'C' } },
    onHostConnectionChange(fn) { connections.add(fn); return () => connections.delete(fn); },
  };
  let child;
  const cache = { size: () => 7, pictures: { async size() {
    if (reads.bytes === null) throw new Error('Cannot measure');
    return reads.bytes;
  } } };
  const parts = {
    yuyuUiCopy, youWords, resolveEffectiveDeviceName, ...load('theme/Typography.ets'), Scrim: () => {},
    ...kit, ...model, accountSession, deviceCache: () => cache,
    emptyInstanceSnapshot: () => ({ activeId: 'official', activeInstance: { name: 'Site' }, policy: { allowVendorPush: true, allowOfficialWebsiteLinks: true, isPrivateInstance: false } }),
    emptyNotificationSnapshot: () => ({ rev: 0, enabled: false }),
    folderSize: () => 5, artifactCacheRoot: () => 'artifacts', linkIconCacheRoot: () => 'links',
    accountAvatarCacheRoot: () => 'accounts', botAvatarCacheRoot: () => 'bots',
    canIUse: () => reads.supported !== false,
    notificationManager: { async isNotificationEnabled() {
      if (reads.granted === null) throw new Error('Cannot query');
      return reads.granted;
    } },
    async openAccountDevices() { actions.push('devices'); if (reads.error) throw new Error('Failed'); },
    openGuardedExternalLink(ctx, url, lang, options) {
      actions.push(url);
      if (reads.error) options.onOpenFailed();
      return !reads.error;
    },
    showAppToast: msg => messages.push(msg),
  };
  const { YuyuYouRoute } = load('yuyu/parity/YuyuYouRoute.ets', {
    ...parts, ...load('yuyu/parity/YuyuYouActions.ets', parts), ...load('components/DeviceNameDialog.ets', parts),
    YuyuYouPage: props => { child = props; },
  });
  const page = open(YuyuYouRoute, { store, strings: stringsFor('en'), palette: {},
    account: { ...kit.initialAccountState(), status: 'signedOut' }, getUIContext: () => ({ getHostContext: () => ({}) }),
    onOpen: key => actions.push(key) });
  t.after(() => page.aboutToDisappear());
  const props = () => { textOn(page); return child; };
  props();
  return { page, props, store, reads, generation, accountSession, connections, actions, messages };
}

test('device readings are independent of missing and disconnected computers', async t => {
  const f = mount(t, { granted: null });
  await settle();
  assert.equal(f.props().storageBytes, 40);
  assert.equal(f.props().notificationAccess, 'failed');
  const data = f.props().store;
  const connections = model.youConnections(data.hosts, data.starStateByHost, data.selectedHostId);
  assert.deepEqual(connections.hosts.map(host => host.id), ['a', 'b', 'c']);
  assert.equal(connections.via, 'a');
  f.props().onOpen('security');
  f.props().onStar('a');
  assert.deepEqual(f.actions, ['security', 'a']);
});

test('retry can distinguish an unreadable cache and denied access from an unsupported system', async t => {
  const f = mount(t, { bytes: null, granted: false });
  await settle();
  assert.equal(f.props().notificationAccess, 'off');
  assert.equal(f.props().storageFailed, true);
  f.reads.bytes = 14;
  f.reads.granted = true;
  f.props().onRefresh();
  await settle();
  assert.equal(f.props().notificationAccess, 'on');
  assert.equal(f.props().storageBytes, 41);
  assert.equal(f.props().storageFailed, false);
  f.reads.supported = false;
  f.props().onRefresh();
  await settle();
  assert.equal(f.props().notificationAccess, 'unsupported');
});

test('You ignores previous device reads on account, selection, connection or attempt changes', async t => {
  const f = mount(t);
  for (const change of ['account', 'selection', 'reconnect', 'retry']) {
    const gate = Promise.withResolvers();
    f.reads.bytes = gate.promise;
    f.props().onRefresh();
    f.reads.bytes = 13;
    if (change === 'account') { f.accountSession.sessionGeneration++; f.page.account = {}; }
    if (change === 'selection') f.page.selected = 'storage';
    if (change === 'reconnect') { f.generation.a++; for (const fn of f.connections) fn('a'); }
    if (change === 'retry') f.props().onRefresh();
    f.props();
    await settle();
    gate.resolve(999);
    await settle();
    assert.equal(f.props().storageBytes, 40);
  }
});

test('dismissal stops listening and drops both outstanding device reads', async t => {
  const gate = Promise.withResolvers();
  const f = mount(t, { granted: gate.promise, bytes: gate.promise });
  f.page.aboutToDisappear();
  gate.resolve(900);
  await settle();
  assert.equal(f.connections.size, 0);
  assert.equal(f.props().notificationAccess, 'unknown');
  assert.equal(f.props().storageBytes, -1);
});

test('starring uses the displayed computer, marks browser fallback and drops stale results', async t => {
  for (const outcome of ['starred', 'fallback', 'browserError', 'account', 'connection', 'gone', 'offline']) {
    const f = mount(t, { error: outcome === 'browserError' });
    const gate = Promise.withResolvers();
    f.store.starViaHost = (id, current) => { f.actions.push(id); f.guard = current; return gate.promise; };
    const star = f.props().onStar;
    if (outcome === 'offline') f.store.hostOnline = () => false;
    star('a');
    star('a');
    if (outcome === 'offline') {
      assert.deepEqual(f.actions, []);
      continue;
    }
    assert.deepEqual(f.actions, ['a']);
    if (outcome === 'account') f.accountSession.sessionGeneration++;
    if (outcome === 'connection') f.generation.a++;
    if (outcome === 'gone') f.store.hosts.shift();
    const fallback = outcome === 'fallback' || outcome === 'browserError';
    assert.equal(f.guard(), outcome === 'starred' || fallback);
    gate.resolve(outcome === 'starred');
    await settle();
    assert.deepEqual(f.actions, fallback ? ['a', 'read', kit.YUYU_REPOSITORY_URL] : ['a']);
    assert.equal(f.messages.length, outcome === 'starred' || outcome === 'browserError' ? 1 : 0);
  }
  const f = mount(t);
  f.store.hosts = [];
  f.page.sync();
  f.props().onStar('');
  await settle();
  assert.deepEqual(f.actions, ['read', kit.YUYU_REPOSITORY_URL]);
});

test('dismiss and manage devices are local, single and scoped to the displayed account', async t => {
  for (const action of ['onDismissStar', 'onManageDevices']) {
    for (const outcome of ['ok', 'failed', 'stale', 'hidden']) {
      const f = mount(t, { error: outcome === 'failed' });
      f.page.account = { ...f.page.account, error: 'device_limit' };
      const press = f.props()[action];
      if (outcome === 'stale') f.accountSession.sessionGeneration++;
      if (outcome === 'hidden') f.page.instance.policy.isPrivateInstance = true;
      if (outcome === 'failed') f.store.dismissStarPrompt = () => { throw new Error('Failed'); };
      press();
      press();
      await settle();
      const devices = action === 'onManageDevices';
      const ran = outcome === 'ok' || (devices && outcome === 'failed');
      assert.deepEqual(f.actions, ran ? [devices ? 'devices' : 'dismiss'] : []);
      assert.equal(f.messages.length, outcome === 'failed' ? 1 : 0);
    }
  }
  const f = mount(t);
  for (const intent of ['signIn', 'signOut', 'retry', 'clearSignIn']) f.props().onAccount(intent);
  assert.deepEqual(f.actions, Array(4).fill('account'));
});

test('the shared name dialog saves once, leaves failures editable and discards stale saves', async t => {
  for (const outcome of ['ok', 'failed', 'account', 'cancel']) {
    const f = mount(t);
    f.props().onOpen('name');
    const input = all(f.page, 'TextInput')[0];
    input.onChange[0]('Handset');
    const tap = label => controls(f.page).find(c => c.label === label).press;
    const save = tap(f.page.strings.actionSave);
    if (outcome === 'account') f.accountSession.sessionGeneration++;
    if (outcome === 'cancel') tap(f.page.strings.actionCancel)();
    if (outcome === 'failed') f.store.setChosenDeviceName = () => { throw new Error('Failed'); };
    save();
    save();
    await settle();
    assert.deepEqual(f.actions, outcome === 'ok' ? [['name', 'Handset']] : []);
    if (outcome === 'failed') assert.equal(all(f.page, 'TextInput').length, 1);
    assert.equal(f.messages.length, ['ok', 'failed'].includes(outcome) ? 1 : 0);
  }
});

test('a device name edit survives another computer reconnecting', async t => {
  const f = mount(t);
  const key = f.props().actionKey;
  f.props().onOpen('name');
  all(f.page, 'TextInput')[0].onChange[0]('Handset');
  f.generation.b++;
  for (const fn of f.connections) fn('b');
  assert.equal(all(f.page, 'TextInput').length, 1);
  assert.equal(f.props().actionKey, key);
  controls(f.page).find(c => c.label === f.page.strings.actionSave).press();
  await settle();
  assert.deepEqual(f.actions, [['name', 'Handset']]);
});

for (const change of ['other computer', 'replacement', 'GitHub account', 'policy']) {
  test('a pending star follows its own target on a change of ' + change, async t => {
    const f = mount(t);
    const gate = Promise.withResolvers();
    f.store.starViaHost = (id, current) => { f.actions.push(id); f.guard = current; return gate.promise; };
    f.props().onStar('a');
    assert.equal(f.guard(), true);
    if (change === 'other computer') {
      f.generation.b++;
      f.store.starStateByHost.b = { ghInstalled: true, ghAccount: 'B' };
      for (const fn of f.connections) fn('b');
    }
    if (change === 'replacement') f.store.hostPairingKey = id => JSON.stringify(['official', id, 1]);
    if (change === 'GitHub account') f.store.starStateByHost.a.ghAccount = 'new';
    if (change === 'policy') f.page.instance.policy.isPrivateInstance = true;
    assert.equal(f.guard(), change === 'other computer');
    gate.resolve(false);
    await settle();
    assert.deepEqual(f.actions, change === 'other computer' ? ['a', 'read', kit.YUYU_REPOSITORY_URL] : ['a']);
  });
}
