// The buttons of the plugin, sharing and update pages (#1089), pressed on a computer that refuses them. Its
// answers go through the app's own reader and store, so a refusal is read here as it is on a phone.

import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { HostSessions } from '../main/ets/state/HostSessions.ts';
import * as serverCopy from '../main/ets/yuyu/YuyuServerCopy.ts';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';
import { openApp } from './app-store.mjs';

const REASON = 'The disk is full';
const settled = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };

let told = [];
const unhandled = [];
process.on('unhandledRejection', (error) => unhandled.push(error.message));
beforeEach(() => { told = []; });
afterEach(async () => {
  await settled();
  assert.deepEqual(unhandled.splice(0), []);
});

const parts = {
  ...kit, ...serverCopy, yuyuUiCopy, scaledFont: (size) => size, setTimeout: () => 0, clearTimeout() {},
  AppStorage: { setOrCreate: (_, toast) => told.push(toast.message), get: () => undefined },
  pasteboard: { getSystemPasteboard: () => ({ setData: async () => {} }), createData: () => ({}) },
};
Object.assign(parts, load('theme/HostAdminStrings.ets', parts));
const { showAppToast, toastFailure } = load('components/ToastOverlay.ets', parts);
Object.assign(parts, { showAppToast, toastFailure });
Object.assign(parts, load('components/HostSwitch.ets', parts));
const { HostPluginsSettingsPage } = load('pages/HostPluginsSettingsPage.ets', parts);
const { HostSharingSettingsPage } = load('pages/HostSharingSettingsPage.ets', parts);
const { HostUpdatesPage } = load('pages/HostUpdatesPage.ets', parts);
const { FleetUpdateSheet } = load('components/FleetUpdateSheet.ets', parts);
const copy = parts.hostAdminStrings('en');

const plugin = {
  id: 'p1', source: { kind: 'kettu', id: 'l1' }, enabled: true, previous: { version: '1.0.0', revision: 'r0' }, secretsSet: [],
  held: { version: '2.0.0', revision: 'r2', permissions: [] }, values: { size: 'small', name: 'Ann' },
  contents: {
    name: 'Linear', title: 'Linear', version: '1.1.0', permissions: [],
    settings: [
      { key: 'size', type: 'select', title: 'Size', options: [
        { value: 'small', title: 'Small' }, { value: 'large', title: 'Large' }] },
      { key: 'token', type: 'secret', title: 'Token' },
      { key: 'name', type: 'string', title: 'Name' },
    ],
  },
};
const sharing = {
  kettu: { account: { email: 'a@example.com' } }, cloudflare: { accountId: 'c1', subdomain: 'mine' },
  published: [{ id: 'art-1', url: 'https://example.com/art-1', version: 1, target: 'kettu', access: 'public' }],
};
const update = (state, more = {}) => ({ current: '1.0.0', mode: 'install', state, ...more });
const READY = update({ kind: 'ready', version: '1.1.0' });
const AVAILABLE = update({ kind: 'available', version: '1.1.0' });
const DOWNLOADING = update({ kind: 'downloading', version: '1.1.0', percent: 10 });
const ASKING = update({ kind: 'ready', version: '1.1.0' }, {
  phase: 'awaiting_confirmation',
  confirmation: {
    requestId: 'r1', initiator: { kind: 'remote', deviceId: 'me' }, choices: ['now', 'whenIdle', 'cancel'],
    busy: { sessions: 1, terminals: 0, unsavedFiles: 0 }, requestedAt: 1,
  },
});

/** A phone paired with one computer, which refuses with an error, or with `refusal` as its answer. */
async function paired(status = READY) {
  const { store } = openApp(new Map(), { rpcFailureWords: serverCopy.rpcFailureWords });
  const mac = { store, asked: [], refuse: undefined };
  const answers = {
    'plugins.list': () => [plugin], 'sharing.status': () => sharing, 'updates.status': () => status,
    'sharing.refresh': () => sharing, 'sharing.remove': () => ({ ...sharing, cloudflare: null }),
    'sharing.unpublish': () => ({ status: { ...sharing, published: [] } }),
    'sharing.openLink': () => ({ url: 'https://example.com/once' }),
    'updates.dismiss': () => null,
  };
  const client = new HostSessions('h1', 'Mac', async (raw) => {
    const { id, method } = JSON.parse(raw);
    mac.asked.push(method);
    const reply = (rest) => client.receive(JSON.parse(JSON.stringify({ id, ...rest })));
    if (mac.refuse === undefined) {
      const answer = answers[method] ?? (method.startsWith('updates.') ? () => status : () => plugin);
      return reply({ type: 'response', result: answer() });
    }
    if (mac.refuse.failed !== undefined) return reply({ type: 'response', result: mac.refuse });
    return reply({ type: 'error', error: mac.refuse });
  }, (changed) => store.receiveUpdate('h1', changed));
  store.clients.set('h1', client);
  store.loadHostAdminCore = async () => {};
  await store.refreshHostPlugins('h1');
  await store.loadHostSharingStatus('h1');
  await client.call(client.wire.updatesStatus());
  mac.asked.length = 0;
  return mac;
}

const show = async (page, mac) => {
  const shown = open(page, {
    store: mac.store, hostId: 'h1', palette: {}, strings: { language: 'en' }, language: 'en',
  });
  await settled();
  return shown;
};
async function press(page, label, at = 0) {
  const found = controls(page).filter((control) => control.label === label).at(at);
  assert.ok(found, `${label} is not among: ${controls(page).map((control) => control.label).join(' | ')}`);
  found.press();
  await settled();
}
const ERROR = { code: 'internal', message: REASON };

/** The plugin page with its only plugin opened. */
async function plugins(mac) {
  const page = await show(HostPluginsSettingsPage, mac);
  page.expandedPluginId = 'p1';
  page.secretDrafts = { 'p1:token': 'abc' };
  return page;
}

for (const [name, method, act] of [
  ['updates', 'applyUpdate', (page) => press(page, copy.pluginsApplyUpdate)],
  ['skips a version', 'declineUpdate', (page) => press(page, copy.pluginsDeclineUpdate)],
  ['rolls back', 'rollBack', (page) => press(page, copy.pluginsRollBack)],
  ['uninstalls', 'uninstall', async (page) => {
    await press(page, copy.pluginsUninstall);
    await press(page, copy.pluginsUninstall);
  }],
  ['changes a setting', 'setSetting', (page) => press(page, 'Large')],
  ['saves a key', 'setSecret', (page) => press(page, copy.save)],
  ['saves a text', 'setSetting', (page) => press(page, copy.save, 1)],
  ['checks for updates', 'checkUpdates', (page) => press(page, copy.pluginsCheckUpdates)],
]) {
  test(`the plugin page says why the computer refused when it ${name}`, async () => {
    const mac = await paired();
    const page = await plugins(mac);
    mac.asked.length = 0;
    mac.refuse = ERROR;
    await act(page);
    assert.deepEqual([mac.asked, told], [[`plugins.${method}`], [REASON]]);
    const [kept] = mac.store.hostPluginsByHost.h1;
    assert.deepEqual([kept.id, kept.values.size.textValue, kept.secretsSet], ['p1', 'small', []]);
    assert.ok(textOn(page).includes('Linear'));

    mac.refuse = undefined;
    told.length = 0;
    await act(page);
    assert.ok(!told.includes(REASON) && told.every((words) => [copy.save, copy.done].includes(words)), told.join());
  });
}

for (const [label, method] of [
  [copy.refresh, 'refresh'], [copy.sharingCloudflareDisconnect, 'remove'],
  [copy.sharingUnpublish, 'unpublish'], [copy.sharingOpenLink, 'openLink'],
]) {
  test(`the sharing page says why the computer refused ${method}`, async () => {
    const mac = await paired();
    const page = await show(HostSharingSettingsPage, mac);
    mac.asked.length = 0;
    mac.refuse = ERROR;
    await press(page, label);
    assert.deepEqual([mac.asked, told], [[`sharing.${method}`], [REASON]]);
    assert.ok(textOn(page).includes('art-1') && textOn(page).includes('mine.workers.dev'), textOn(page));
  });
}

test('a page the computer could not take back stays listed, and goes once it is', async () => {
  const mac = await paired();
  const page = await show(HostSharingSettingsPage, mac);
  // The computer refuses this one in an ordinary answer.
  mac.refuse = { failed: 'network', message: null };
  await press(page, copy.sharingUnpublish);
  assert.deepEqual(told, [serverCopy.sharingFailureCodeText('network', 'en')]);
  assert.ok(textOn(page).includes('art-1') && textOn(page).includes('a@example.com'), textOn(page));
  assert.equal(mac.store.publishedArtifacts.get('h1').length, 1);

  mac.refuse = undefined;
  told.length = 0;
  await press(page, copy.sharingUnpublish);
  assert.deepEqual(told, []);
  assert.ok(!textOn(page).includes('art-1') && textOn(page).includes(copy.sharingNoPublished), textOn(page));
});

const updates = [
  [copy.updateRestartToInstall, 'restart', READY], [copy.updateDismiss, 'dismiss', READY],
  [copy.updateDownloadNow, 'download', AVAILABLE], [copy.updateCancel, 'cancel', DOWNLOADING],
  [copy.updateRestartWhenIdle, 'confirm', ASKING], [copy.updateRestartNow, 'confirm', ASKING],
  [copy.updateCheckNow, 'check', READY],
];
for (const [label, method, status] of updates) {
  test(`the updates page says why the computer refused "${label}"`, async () => {
    const mac = await paired(status);
    const page = await show(HostUpdatesPage, mac);
    const before = textOn(page);
    mac.refuse = ERROR;
    await press(page, label);
    assert.deepEqual([mac.asked, told], [[`updates.${method}`], [REASON]]);
    assert.equal(textOn(page), before);

    mac.refuse = undefined;
    told.length = 0;
    await press(page, label);
    assert.deepEqual(told, []);
  });
}

for (const [label, method, status] of [
  [copy.updateRestartNow, 'restart', READY], [copy.updateDownloadNow, 'download', AVAILABLE],
  [copy.updateCancel, 'cancel', DOWNLOADING], [copy.updateRestartWhenIdle, 'confirm', ASKING],
  [copy.updateRestartNow, 'confirm', ASKING], [copy.cancel, 'confirm', ASKING],
  [copy.fleetUpdateAll, 'download', AVAILABLE], [copy.fleetUpdateAll, 'restart', READY],
  [copy.fleetCheckAll, 'check', READY],
]) {
  test(`the sheet of all computers says itself why one refused "${label}" (${method})`, async () => {
    const mac = await paired(status);
    const page = await show(FleetUpdateSheet, mac);
    mac.refuse = ERROR;
    // The strategy above the rows has the same words as a row's button.
    await press(page, label, -1);
    assert.deepEqual([mac.asked, told], [[`updates.${method}`], []]);
    assert.ok(textOn(page).includes(`Mac: ${REASON}`), textOn(page));

    mac.refuse = undefined;
    await press(page, label, -1);
    assert.ok(!textOn(page).includes(REASON), textOn(page));
  });
}

test('a computer that drops the connection to restart as asked did not refuse', async () => {
  const mac = await paired();
  const page = await show(HostUpdatesPage, mac);
  const client = mac.store.clients.get('h1');
  client.call = async () => {
    mac.store.receiveUpdate('h1', {
      updateStatus: { ...mac.store.hostUpdateTrackersByHost.h1.status, phase: 'restarting' },
    });
    throw new Error('offline');
  };
  await press(page, copy.updateRestartToInstall);
  assert.deepEqual([told, mac.store.hostUpdateErrorByHost.h1], [[], undefined]);
  assert.ok(textOn(page).includes(copy.updateRestarting));
});

const { HostGeneralSettingsPage } = load('pages/HostGeneralSettingsPage.ets', parts);

async function computerSettings() {
  const auth = Promise.withResolvers();
  const lock = { isLocked: false, lockCount: 0, attempts: 0, verifySensitiveAction() {
    this.attempts++;
    return auth.promise;
  } };
  const account = { state: { status: 'signedIn', reading: { account: { id: 'one' } } }, sessionGeneration: 1 };
  const { store } = openApp(new Map(), { securityLock: lock, accountSession: account });
  const settings = { general: { strictPermissions: true, agentPasswords: false },
    git: { defaultBranch: 'main', backgroundFetch: false, autoFixMaxFailures: 4 } };
  const sent = [];
  const mac = { store, lock, auth, account, settings, sent };
  const client = new HostSessions('h1', 'Mac', async (raw, _bytes, _receive, canSend) => {
    const { id, method, params } = JSON.parse(raw);
    if (method === 'settings.update') {
      if (mac.queue) await mac.queue.promise;
      if (!canSend?.()) throw new Error('offline');
      sent.push(params);
      for (const [group, fields] of Object.entries(params.patch)) Object.assign(settings[group], fields);
      if (mac.drop) throw new Error('Request cancelled');
    }
    if (method === 'settings.get') mac.reads = (mac.reads ?? 0) + 1;
    client.receive({ type: 'response', id, result: structuredClone(settings) });
  }, change => store.receiveUpdate('h1', change));
  store.clients.set('h1', client);
  store.loadHostAdminCore = async () => { await client.call(client.wire.getHostSettings()); };
  store.fetchIdleRelease = async () => undefined;
  store.fetchHostLightAgents = async () => [];
  mac.page = await show(HostGeneralSettingsPage, mac);
  mac.page.defaultBranchDraft = 'unsaved';
  return mac;
}

for (const [field, loose] of [['strictPermissions', false], ['agentPasswords', true]]) {
  test(`verify before relaxing ${field}, then send just the chosen permission once`, async () => {
    const { page, lock, auth, sent } = await computerSettings();
    await page.changeSetting(field, !loose);
    assert.equal(lock.attempts, 0);
    const change = page.changeSetting(field, loose);
    await settled();
    assert.equal(lock.attempts, 1);
    assert.deepEqual(sent, []);
    await page.changeSetting(field, loose);
    auth.resolve('success');
    await change;
    assert.deepEqual(sent, [{ patch: { general: { [field]: loose } } }]);
    await page.changeSetting(field, !loose);
    assert.equal(lock.attempts, 1);
    assert.deepEqual(sent[1], { patch: { general: { [field]: !loose } } });
  });

  test(`failed or stale verification never sends ${field}`, async () => {
    for (const reason of ['busy', 'canceled', 'failed', 'unavailable', 'notEnrolled', 'locked', 'relocked',
      'host', 'left', 'offline', 'reconnected', 'account', 'session', 'signedOut', 'value', 'queued']) {
      const mac = await computerSettings();
      const { page, store, lock, account, auth, sent } = mac;
      const change = page.changeSetting(field, loose).catch(() => {});
      if (reason === 'host') page.hostId = 'other';
      if (reason === 'left') page.aboutToDisappear();
      if (reason === 'locked') lock.isLocked = true;
      if (reason === 'relocked') lock.lockCount++;
      if (reason === 'offline') store.hosts = [];
      if (reason === 'reconnected') store.connections.get('h1').connectionGeneration = 1;
      if (reason === 'signedOut') account.state.status = 'signedOut';
      if (reason === 'account') account.state.reading.account.id = 'two';
      if (reason === 'session') account.sessionGeneration++;
      if (reason === 'value') store.hostSettingsByHost.h1.general[field] = loose;
      if (reason === 'queued') mac.queue = Promise.withResolvers();
      auth.resolve(['busy', 'canceled', 'failed', 'unavailable', 'notEnrolled'].includes(reason) ? reason : 'success');
      if (mac.queue) {
        await settled();
        page.aboutToDisappear();
        mac.queue.resolve();
      }
      await change;
      assert.equal(lock.attempts, 1, reason);
      assert.deepEqual(sent, [], reason);
    }
  });
}

test('Git changes leave drafts alone and read back after a lost response', async () => {
  const mac = await computerSettings();
  mac.drop = true;
  await mac.page.changeSetting('backgroundFetch', true);
  await mac.page.changeSetting('autoFixMaxFailures', 5);
  assert.equal(mac.reads, 3);
  assert.equal(mac.lock.attempts, 0);
  assert.equal(mac.page.defaultBranchDraft, 'unsaved');
  assert.deepEqual(mac.sent, [{ patch: { git: { backgroundFetch: true } } },
    { patch: { git: { autoFixMaxFailures: 5 } } }]);
});

test('never challenge unavailable permissions, or apply a late grant after a different settings snapshot', async () => {
  const { page, store, lock, auth, sent } = await computerSettings();
  const state = store.hostSettingsByHost.h1;
  delete state.general.strictPermissions;
  await page.changeSetting('strictPermissions', false);
  lock.isLocked = true;
  await page.changeSetting('agentPasswords', true).catch(() => {});
  assert.equal(lock.attempts, 0);
  lock.isLocked = false;
  const change = page.changeSetting('agentPasswords', true).catch(() => {});
  store.clients.get('h1').receive({ type: 'settings.changed', settings: structuredClone(state) });
  auth.resolve('success');
  await change;
  assert.deepEqual(sent, []);
});

test('permission switches disclose the same access and password handling as the computer in both languages', async () => {
  const { readFileSync } = await import('node:fs');
  const { page } = await computerSettings();
  for (const language of ['en', 'zh-CN']) {
    const file = new URL(`../../../../../src/shared/locales/${language}/settings.json`, import.meta.url);
    const { general } = JSON.parse(readFileSync(file, 'utf8'));
    page.strings = { language };
    for (const field of ['agentPasswords', 'strictPermissions']) {
      assert.equal(page.switchNote(field), general[field].description);
    }
  }
});
