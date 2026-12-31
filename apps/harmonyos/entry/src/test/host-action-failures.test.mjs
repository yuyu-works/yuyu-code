import { computersWords } from '../main/ets/yuyu/parity/YuyuComputersText.ts';
import { yuyuAppText } from '../main/ets/yuyu/YuyuAppText.ts';
// The buttons of the plugin, sharing and update pages (#1089), pressed on a computer that refuses them. Its
// answers go through the app's own reader and store, so a refusal is read here as it is on a phone.

import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { contrastRatio, parseColor } from '../../../../../tools/lint/contrast.mjs';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { formatAppActionFailure } from '../main/ets/state/ActionFeedback.ts';
import { HostSessions } from '../main/ets/state/HostSessions.ts';
import * as marketText from '../main/ets/yuyu/YuyuMarketText.ts';
import { friendlyErrorWords, friendlyToastErrorWords } from '../main/ets/state/ErrorWords.ts';
import * as serverCopy from '../main/ets/yuyu/YuyuServerCopy.ts';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';
import { openApp } from './app-store.mjs';
import { tabComputers } from '../main/ets/yuyu/parity/YuyuComputersModel.ts';
import * as batchUpdates from '../main/ets/yuyu/YuyuUpdateBatch.ts';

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
  yuyuAppText,
  formatAppActionFailure,
  computersWords, friendlyErrorWords, friendlyToastErrorWords, ...kit, ...serverCopy, ...marketText, ...batchUpdates, yuyuUiCopy, scaledFont: (size) => size, setTimeout: () => 0, clearTimeout() {},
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
async function paired(status = READY, system = {}) {
  const lock = { isLocked: false, lockCount: 0 };
  const { store } = openApp(new Map(), { rpcFailureWords: serverCopy.rpcFailureWords, ...marketText,
    // The store's restart deadline can outlive the test.
    setTimeout: (run, delayMs) => setTimeout(run, delayMs).unref(),
    ...batchUpdates, tabComputers, ...system, securityLock: lock, LiveHost: { pairingKey: id => id + '/' + mac.pairing } });
  const mac = {
    store, lock, pairing: 1, answered: [], asked: [], refuse: undefined, plugin, applied: [],
    hostInfo: { name: 'Mac', system: 'darwin', arch: 'arm64', version: '1.0.0', kind: 'desktop', deviceId: 'h1' },
  };
  const answers = {
    'host.info': () => mac.hostInfo,
    'plugins.setSecret': ({ key, value }) => {
      mac.plugin = {
        ...mac.plugin, updatedAt: (mac.plugin.updatedAt ?? 0) + 1, secretsSet: value === null ? [] : [key],
      };
      return mac.plugin;
    },
    'plugins.list': () => ({ plugins: [mac.plugin] }), 'sharing.status': () => sharing, 'updates.status': () => status,
    'sharing.refresh': () => sharing, 'sharing.remove': () => ({ ...sharing, cloudflare: null }),
    'sharing.unpublish': () => ({ status: { ...sharing, published: [] } }),
    'sharing.openLink': () => ({ url: 'https://example.com/once' }),
    'updates.dismiss': () => null,
  };
  const client = new HostSessions('h1', 'Mac', async (raw) => {
    const { id, method, params } = JSON.parse(raw);
    if (method === 'plugins.setSecret' || method === 'plugins.setSetting') mac.setting = params;
    if (method === 'plugins.applyUpdate') mac.applied.push(params);
    if (method === 'updates.confirm') mac.answered.push(params);
    mac.asked.push(method);
    const reply = (rest) => client.receive(JSON.parse(JSON.stringify({ id, ...rest })));
    if (mac.refuse === undefined || method === 'plugins.list') {
      const answer = answers[method] ?? (method.startsWith('updates.') ? () => mac.updateReply ?? status : () => plugin);
      return reply({ type: 'response', result: answer(params) });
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
    getUIContext: () => ({ getFocusController: () => ({ clearFocus() {} }) }),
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

test('Library writes check the offer at send time and never replay unanswered calls', async () => {
  const mac = await paired();
  mac.plugin = { ...plugin, held: null, availableUpdate: { revision: 'r2', version: '2.0.0' } };
  const [shown] = await mac.store.refreshHostPlugins('h1');
  const client = mac.store.clients.get('h1');
  const send = client.send;
  const writes = [];
  let ready = true;
  client.send = async (raw, upload, timeout, current, mode) => {
    const { id, method } = JSON.parse(raw);
    if (method === 'plugins.list') return send(raw, upload, timeout, current, mode);
    writes.push([method, current(), mode]);
    if (method === 'tasks.retry') {
      client.receive({ type: 'response', id, result: { id: 't', status: 'running', updatedAt: 2, needs: [] } });
      return;
    }
    throw new Error('No reply');
  };
  const valid = () => ready && !mac.store.tasks.length;
  const view = await mac.store.retryTaskStep('h1', 't', 'step', 'note', valid);
  assert.equal(view.summary.id, 't');
  assert.equal(valid(), false);
  await assert.rejects(mac.store.applyHostPluginUpdate('h1', shown, () => ready), /No reply/);
  ready = false;
  await assert.rejects(mac.store.applyHostPluginUpdate('h1', shown, () => ready), /No reply/);
  await assert.rejects(mac.store.requestHost('h1', 'market.addSkill', {}, undefined, () => ready, 'noReplay'), /No reply/);
  assert.deepEqual(writes, [
    ['tasks.retry', true, 'noReplay'], ['plugins.applyUpdate', true, 'noReplay'],
    ['plugins.applyUpdate', false, 'noReplay'], ['market.addSkill', false, 'noReplay'],
  ]);
});

test('an available plugin update cannot leave the queue after it needs review', async () => {
  const mac = await paired();
  mac.plugin = { ...plugin, held: null, availableUpdate: { revision: 'r2', version: '2.0.0' } };
  const [shown] = await mac.store.refreshHostPlugins('h1');
  await mac.store.applyHostPluginUpdate('h1', shown);
  assert.deepEqual(mac.applied.splice(0), [{ pluginId: 'p1' }]);
  const client = mac.store.clients.get('h1');
  const send = client.send;
  client.send = async (raw, upload, timeout, canSend) => {
    if (JSON.parse(raw).method === 'plugins.applyUpdate') {
      assert.equal(canSend(), true);
      mac.plugin = plugin;
      await mac.store.refreshHostPlugins('h1');
      if (!canSend()) throw new Error('Offer changed');
    }
    return send(raw, upload, timeout, canSend);
  };
  await assert.rejects(mac.store.applyHostPluginUpdate('h1', shown), /Offer changed/);
  assert.deepEqual(mac.applied, []);
});

/** The plugin page with its only plugin opened. */
async function plugins(mac) {
  const page = await show(HostPluginsSettingsPage, mac);
  page.expandedPluginId = 'p1';
  page.secretDrafts = { 'p1:token': 'abc' };
  return page;
}

async function marketplace(mac) {
  mac.plugin = { ...plugin, secretsSet: ['token'], contents: { ...plugin.contents,
    settings: [...plugin.contents.settings, { key: 'visible', type: 'boolean', title: 'Visible' }] } };
  const strings = load('theme/MarketplaceStrings.ets', parts);
  const { MarketplacePluginPage } = load('pages/MarketplacePluginPage.ets', { ...parts, ...strings });
  const page = await show(MarketplacePluginPage, mac);
  page.pluginId = plugin.id;
  mac.store.showToast = message => told.push(message);
  mac.asked.length = 0;
  return page;
}

test('marketplace settings keep a saved secret until Clear is pressed', async () => {
  const mac = await paired();
  const page = await marketplace(mac);
  await press(page, copy.save);
  all(page, 'TextInput')[0].onChange[0]('   ');
  await press(page, copy.save);
  assert.deepEqual([mac.asked, told, mac.plugin.secretsSet], [[], [], ['token']]);
  await press(page, copy.agentClearApiKey);
  assert.deepEqual(mac.setting, { pluginId: 'p1', key: 'token', value: null });
  assert.deepEqual(mac.plugin.secretsSet, []);
  assert.deepEqual(told, [copy.done]);
  assert.ok(!controls(page).some(c => c.label === copy.agentClearApiKey));
  all(page, 'TextInput')[0].onChange[0]('  replacement  ');
  await press(page, copy.save);
  assert.deepEqual(mac.setting, { pluginId: 'p1', key: 'token', value: 'replacement' });
  assert.equal(page.secretDrafts.token, '');
  assert.ok(controls(page).some(c => c.label === copy.agentClearApiKey));
  assert.doesNotMatch(told.join(), /replacement/);
});

test('marketplace settings roll back a refused switch and explain every refused write', async () => {
  const mac = await paired();
  const page = await marketplace(mac);
  mac.refuse = ERROR;
  const toggle = mountedComponent(page, parts.HostSwitch);
  assert.ok(toggle);
  all(toggle, 'Toggle')[0].onChange[0](true);
  assert.equal(toggle.shown, true);
  await settled();
  assert.equal(toggle.shown, false);
  assert.deepEqual(mac.setting, { pluginId: 'p1', key: 'visible', value: true });
  assert.deepEqual(told.splice(0), [REASON]);
  all(page, 'TextInput')[0].onChange[0]('replacement');
  for (const [label, at, key, value] of [
    ['Large', 0, 'size', 'large'], [copy.save, 1, 'name', 'Ann'],
    [copy.save, 0, 'token', 'replacement'], [copy.agentClearApiKey, 0, 'token', null],
  ]) {
    await press(page, label, at);
    assert.deepEqual(mac.setting, { pluginId: 'p1', key, value });
    assert.deepEqual(told.splice(0), [REASON]);
  }
  mac.refuse = { code: 'internal', message: 'Rejected replacement' };
  await press(page, copy.save);
  assert.deepEqual(told, ['Rejected ••••']);
  assert.equal(page.secretDrafts.token, 'replacement');
  assert.deepEqual(mac.plugin.secretsSet, ['token']);
});

test('a first plugin script needs computer review on both pages with or without a token', async () => {
  const mac = await paired();
  const settings = await plugins(mac);
  const strings = load('theme/MarketplaceStrings.ets', parts);
  const { MarketplacePluginPage } = load('pages/MarketplacePluginPage.ets', { ...parts, ...strings });
  const detail = await show(MarketplacePluginPage, mac);
  detail.pluginId = plugin.id;
  const approve = strings.marketplaceStrings('en').pluginApproveUpdate;
  assert.ok(controls(detail).some((control) => control.label === approve));
  for (const updateToken of [undefined, 'review']) {
    mac.plugin = { ...plugin, held: { ...plugin.held, script: true, updateToken } };
    const [shown] = await mac.store.refreshHostPlugins('h1');
    for (const [page, label] of [[settings, copy.pluginsApplyUpdate], [detail, approve]]) {
      assert.ok(textOn(page).includes(marketText.yuyuPluginUpdateOnComputer('en')));
      assert.equal(controls(page).some((control) => control.label === label), false);
    }
    await assert.rejects(mac.store.applyHostPluginUpdate('h1', shown), {
      message: marketText.yuyuPluginUpdateOnComputer('en'),
    });
  }
  assert.deepEqual(mac.applied, []);
});

test('plugin approval sends the displayed token once and rereads a changed update', async () => {
  const mac = await paired();
  const offer = (token) => ({ ...plugin, held: { ...plugin.held, updateToken: token } });
  mac.plugin = offer('first');
  const page = await plugins(mac);
  const approve = () => controls(page).find((control) => control.label === copy.pluginsApplyUpdate);
  const original = approve();
  assert.ok(original);
  mac.asked.length = 0;
  mac.plugin = offer('second');
  mac.refuse = { code: 'conflict', message: 'Review again' };
  original.press();
  await settled();
  assert.deepEqual(mac.asked, ['plugins.applyUpdate', 'plugins.list']);
  assert.deepEqual(mac.applied, [{ pluginId: 'p1', updateToken: 'first' }]);
  assert.equal(mac.store.hostPlugins('h1')[0].held.updateToken, 'second');
  original.press();
  await settled();
  assert.equal(mac.applied.length, 1);
  await press(page, copy.pluginsApplyUpdate);
  assert.deepEqual(mac.applied[1], { pluginId: 'p1', updateToken: 'second' });
  mac.plugin = { ...plugin, held: { ...plugin.held, contents: plugin.contents } };
  await mac.store.refreshHostPlugins('h1');
  assert.equal(approve(), undefined);
  assert.ok(textOn(page).includes(marketText.yuyuPluginUpdateOnComputer('en')));
});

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
    const message = method === 'checkUpdates' ? `Could not check for plugin updates. ${REASON}` : REASON;
    assert.deepEqual([mac.asked, told], [[`plugins.${method}`], [message]]);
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
    const message = method === 'openLink' ? `Could not get shared link. ${REASON}` : REASON;
    assert.deepEqual([mac.asked, told], [[`sharing.${method}`], [message]]);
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

function statusEvent(mac, status) {
  mac.store.clients.get('h1').receive({ type: 'event', event: { type: 'updates.changed', status } });
}

const changedQuestion = (patch) => ({ ...ASKING, confirmation: { ...ASKING.confirmation, ...patch } });

test('update answers belong to the question and computer shown when the button was drawn', async () => {
  for (const type of [HostUpdatesPage, FleetUpdateSheet]) {
    for (const change of ['gone', 'request', 'choices', 'unsaved', 'connection', 'pairing', 'lock']) {
      const mac = await paired(ASKING);
      const page = await show(type, mac);
      const old = controls(page).filter(c => c.label === copy.updateRestartNow).at(-1);
      if (change === 'gone') statusEvent(mac, READY);
      if (change === 'request') statusEvent(mac, changedQuestion({ requestId: 'r2' }));
      if (change === 'choices') statusEvent(mac, changedQuestion({ choices: ['now', 'cancel'] }));
      if (change === 'unsaved') statusEvent(mac, changedQuestion({ busy: { ...ASKING.confirmation.busy, unsavedFiles: 1 } }));
      if (change === 'connection') mac.store.connections.get('h1').connectionGeneration = 2;
      if (change === 'pairing') mac.pairing++;
      if (change === 'lock') mac.lock.lockCount++;
      old.press();
      await settled();
      assert.deepEqual(mac.asked, [], change);
      if (change === 'unsaved') assert.ok(textOn(page).includes(copy.updateUnsavedWarning));
      if (change === 'request') {
        await press(page, copy.updateRestartNow, -1);
        assert.deepEqual(mac.answered, [{ requestId: 'r2', action: 'now' }]);
      }
    }
  }
});

// Hold the first write as an earlier attachment would, then use the link's send check.
function holdUpdate(mac) {
  const client = mac.store.clients.get('h1');
  client.isAppLocked = () => mac.store.isAppLocked();
  const send = client.send;
  const gate = Promise.withResolvers();
  let queued = false;
  client.send = async (raw, upload, timeout, current, mode) => {
    if (JSON.parse(raw).method.startsWith('updates.')) {
      queued = true;
      await gate.promise;
      if (!current()) throw new Error('cancelled');
    }
    return send(raw, upload, timeout, current, mode);
  };
  return async () => {
    assert.ok(queued);
    gate.resolve();
    await settled();
  };
}

test('individual update buttons keep the computer and unlocked session seen at render and first write', async () => {
  for (const pageType of [HostUpdatesPage, FleetUpdateSheet]) {
    for (const change of ['lock', 'background', 'connection', 'pairing', 'account']) {
      const mac = await paired(READY);
      const page = await show(pageType, mac);
      const release = holdUpdate(mac);
      await press(page, pageType === HostUpdatesPage ? copy.updateRestartToInstall : copy.updateRestartNow, -1);
      if (change === 'lock') {
        mac.lock.isLocked = true;
        mac.lock.lockCount++;
      }
      if (change === 'background') mac.store.foreground = false;
      if (change === 'connection') mac.store.connections.get('h1').connectionGeneration = 2;
      if (change === 'pairing') mac.pairing++;
      if (change === 'account') mac.store.accountConnectionEpoch++;
      await release();
      assert.deepEqual(mac.asked, [], change);
      assert.equal(mac.store.hostUpdateBusy('h1'), false);
    }
    const mac = await paired(AVAILABLE);
    const page = await show(pageType, mac);
    const old = controls(page).find(c => c.label === copy.updateDownloadNow);
    mac.pairing++;
    old.press();
    await settled();
    assert.deepEqual(mac.asked, []);
    await press(page, copy.updateDownloadNow);
    assert.deepEqual(mac.asked, ['updates.download']);
  }
});

test('update answers recheck the choices and unsaved work as the send queue drains', async () => {
  const mac = await paired(ASKING);
  const page = await show(HostUpdatesPage, mac);
  const release = holdUpdate(mac);
  await press(page, copy.updateRestartNow);
  statusEvent(mac, changedQuestion({ busy: { ...ASKING.confirmation.busy, unsavedFiles: 1 } }));
  await release();
  assert.deepEqual(mac.asked, []);
  assert.equal(mac.store.hostUpdateErrorByHost.h1, undefined);
  assert.ok(textOn(page).includes(copy.updateUnsavedWarning));
});

const started = { ...DOWNLOADING, phase: 'downloading', requestId: 'r1', initiator: ASKING.confirmation.initiator };
const prompt = { ...ASKING, requestId: 'r1', initiator: started.initiator };

async function beginBatch(reply = started, rejected = false) {
  const mac = await paired(AVAILABLE);
  mac.store.hostDeviceIds.set('h1', 'me');
  const sheet = await show(FleetUpdateSheet, mac);
  await press(sheet, copy.fleetStrategyNow);
  mac.refuse = rejected ? ERROR : undefined;
  mac.updateReply = reply;
  await press(sheet, copy.fleetUpdateAll);
  mac.refuse = undefined;
  mac.updateReply = READY;
  return { mac, sheet };
}

test('a cancelled or refused batch cannot answer a later individual update', async () => {
  for (const rejected of [false, true]) {
    const { mac, sheet } = await beginBatch(started, rejected);
    if (!rejected) await press(sheet, copy.updateCancel);
    statusEvent(mac, AVAILABLE);
    const single = await show(HostUpdatesPage, mac);
    await press(single, copy.updateDownloadNow);
    statusEvent(mac, changedQuestion({ requestId: 'solo-2' }));
    await settled();
    assert.deepEqual(mac.asked, rejected ? ['updates.download', 'updates.download'] :
      ['updates.download', 'updates.cancel', 'updates.download']);
  }
});

test('a batch answers only its own acknowledged update once, including an immediate question', async () => {
  for (const reply of [started, prompt]) {
    const { mac } = await beginBatch(reply);
    statusEvent(mac, prompt);
    await settled();
    statusEvent(mac, prompt);
    await settled();
    assert.deepEqual(mac.answered, [{ requestId: 'r1', action: 'now' }]);
  }
});

test('a batch stops at a new request, version, owner, pairing, cancellation or completion', async () => {
  for (const change of ['request', 'version', 'device', 'pairing', 'owner', 'cancel', 'complete', 'missing', 'unsaved']) {
    const { mac } = await beginBatch(change === 'missing' ? DOWNLOADING : started);
    if (change === 'request') statusEvent(mac, changedQuestion({ requestId: 'another' }));
    if (change === 'version') statusEvent(mac, changedQuestion({ version: '3.0.0' }));
    if (change === 'device') statusEvent(mac, changedQuestion({ initiator: { kind: 'remote', deviceId: 'elsewhere' } }));
    if (change === 'pairing') mac.pairing++;
    if (change === 'owner') mac.store.accountConnectionEpoch++;
    if (change === 'cancel') statusEvent(mac, { ...started, phase: 'cancelled' });
    if (change === 'complete') statusEvent(mac, update({ kind: 'idle' }, { current: '1.1.0' }));
    if (change === 'unsaved') statusEvent(mac, changedQuestion({ busy: { ...ASKING.confirmation.busy, unsavedFiles: 1 } }));
    statusEvent(mac, prompt);
    await settled();
    assert.deepEqual(mac.answered, [], change);
  }
});

function leaveAndReturn(mac) {
  const { store } = mac;
  Object.assign(store.connections.get('h1'), { setForeground() {} });
  Object.assign(store, { refreshDevices: async () => {}, readChangingLists() {}, connectDeferredPairs() {} });
  store.setForeground(false);
  store.setForeground(true);
}

test('backgrounding retires queued update choices even on the same connection', async () => {
  for (const [type, status, label] of [
    [HostUpdatesPage, prompt, copy.updateRestartNow],
    [HostUpdatesPage, READY, copy.updateRestartToInstall],
    [HostUpdatesPage, READY, copy.updateDismiss],
    [FleetUpdateSheet, READY, copy.fleetUpdateAll],
  ]) {
    const mac = await paired(status);
    const page = await show(type, mac);
    const release = holdUpdate(mac);
    const old = controls(page).find(c => c.label === label);
    await press(page, label);
    leaveAndReturn(mac);
    await release();
    const updates = () => mac.asked.filter(method => method.startsWith('updates.'));
    assert.deepEqual(updates(), [], label);
    old.press();
    await settled();
    assert.deepEqual(updates(), [], label);
    await press(page, label);
    assert.equal(updates().length, 1);
  }
});

test('dismiss keeps the displayed offer through the first write', async () => {
  for (const next of [update({ kind: 'ready', version: '1.2.0' }), prompt, { ...READY, requestId: 'another' }]) {
    const mac = await paired();
    const page = await show(HostUpdatesPage, mac);
    const old = controls(page).find(c => c.label === copy.updateDismiss);
    const release = holdUpdate(mac);
    old.press();
    statusEvent(mac, next);
    await release();
    assert.deepEqual(mac.asked, []);
    assert.equal(mac.store.hostUpdateBusy('h1'), false);
    old.press();
    await settled();
    assert.deepEqual(mac.asked, []);
  }
});

test('dismissing a local completion leaves a newer offer on the computer', async () => {
  const mac = await paired();
  statusEvent(mac, restarting);
  statusEvent(mac, update({ kind: 'ready', version: '1.2.0' }, { current: '1.1.0', updatedFrom: '1.0.0' }));
  const page = await show(HostUpdatesPage, mac);
  assert.equal(mac.store.hostUpdateTrackersByHost.h1.completedUpdate.toVersion, '1.1.0');
  await press(page, copy.updateDismiss);
  assert.equal(mac.store.hostUpdateTrackersByHost.h1.completedUpdate, undefined);
  assert.deepEqual(mac.asked, []);
  await press(page, copy.updateDismiss);
  assert.deepEqual(mac.asked, ['updates.dismiss']);
});

test('a matching completion is dismissed on the computer only while it still matches', async () => {
  for (const replaced of [true, false]) {
    const mac = await paired();
    statusEvent(mac, restarting);
    statusEvent(mac, update({ kind: 'idle' }, { current: '1.1.0', updatedFrom: '1.0.0' }));
    const page = await show(HostUpdatesPage, mac);
    const release = holdUpdate(mac);
    await press(page, copy.updateDismiss);
    if (replaced) statusEvent(mac, update({ kind: 'idle' }, { current: '1.2.0', updatedFrom: '1.1.0' }));
    await release();
    assert.equal(mac.store.hostUpdateTrackersByHost.h1.completedUpdate, undefined);
    assert.deepEqual(mac.asked, replaced ? [] : ['updates.dismiss']);
  }
});

test('download-only fleet sends updates.downloadOnly to supported hosts and never falls back on older ones', async () => {
  // 1. Supported host: sends updates.downloadOnly via Update all and per-row button, never updates.download.
  const supported = await paired(AVAILABLE);
  supported.hostInfo = { ...supported.hostInfo, remoteDownloadOnly: true };
  const sheet = await show(FleetUpdateSheet, supported);
  assert.ok(controls(sheet).some(c => c.label === copy.fleetStrategyDownloadOnly));
  const stale = { ...supported.store.updateBatch()[0], strategy: 'downloadOnly' };
  await press(sheet, copy.fleetStrategyDownloadOnly);
  assert.equal(supported.store.hostDetailsByHost.h1?.remoteDownloadOnly, true);
  assert.ok(!textOn(sheet).includes("Doesn't support download only"));
  supported.asked.length = 0;

  // A stale batch item with action='download' and strategy='downloadOnly' still sends nothing.
  await supported.store.downloadHostUpdate('h1', stale);
  await settled();
  assert.deepEqual(supported.asked, []);

  // Fleet "Update all" sends updates.downloadOnly, never updates.download.
  supported.updateReply = update({ kind: 'available', version: '1.1.0' }, {
    phase: 'accepted', requestId: 'r-dl', initiator: { kind: 'remote', deviceId: 'me' },
  });
  supported.store.hostDeviceIds.set('h1', 'me');
  await press(sheet, copy.fleetUpdateAll);
  assert.deepEqual(supported.asked, ['updates.downloadOnly']);
  assert.equal(supported.store.fleetInBatchHosts.has('h1'), true);
  // Once downloaded and ready, the batch entry retires without triggering restart or confirmation.
  statusEvent(supported, update({ kind: 'ready', version: '1.1.0' }, {
    phase: 'ready', requestId: 'r-dl', initiator: { kind: 'remote', deviceId: 'me' },
  }));
  await settled();
  assert.equal(supported.store.fleetInBatchHosts.has('h1'), false);
  assert.deepEqual(supported.answered, []);

  // Per-row download button in downloadOnly strategy also sends updates.downloadOnly.
  statusEvent(supported, AVAILABLE);
  supported.asked.length = 0;
  await press(sheet, copy.updateDownloadNow);
  assert.deepEqual(supported.asked, ['updates.downloadOnly']);

  // 2. Older host (remoteDownloadOnly omitted) & host with remoteDownloadOnly: false: skipped with row note.
  for (const hostInfo of [
    { name: 'Old Mac', system: 'darwin', arch: 'arm64', version: '0.2.16', kind: 'desktop', deviceId: 'h1' },
    { name: 'ReadOnly Mac', system: 'darwin', arch: 'arm64', version: '0.2.19', kind: 'desktop', deviceId: 'h1', remoteDownloadOnly: false },
  ]) {
    const older = await paired(AVAILABLE);
    older.hostInfo = hostInfo;
    const olderSheet = await show(FleetUpdateSheet, older);
    const oldButton = controls(olderSheet).find(c => c.label === copy.fleetUpdateAll);
    await press(olderSheet, copy.fleetStrategyDownloadOnly);
    assert.ok(textOn(olderSheet).includes("Doesn't support download only"));
    assert.ok(!controls(olderSheet).some(c => c.label === copy.fleetUpdateAll));
    assert.ok(!controls(olderSheet).some(c => c.label === copy.updateDownloadNow));
    older.asked.length = 0;
    oldButton.press();
    await older.store.fleetUpdateAll();
    await settled();
    assert.deepEqual(older.asked, []);
    // Chinese row explanation matches.
    const zhSheet = open(FleetUpdateSheet, {
      getUIContext: () => ({ getFocusController: () => ({ clearFocus() {} }) }),
      store: older.store, hostId: 'h1', palette: {}, strings: { language: 'zh-CN' }, language: 'zh-CN',
    });
    await settled();
    assert.ok(textOn(zhSheet).includes('不支持仅下载'));
  }

  // 3. Mixed fleet: new host downloads only; older host and already-ready host receive no requests.
  const mixed = await paired(AVAILABLE);
  mixed.hostInfo = { ...mixed.hostInfo, remoteDownloadOnly: true };
  const { store } = mixed;
  const legacyAsked = [];
  const readyAsked = [];
  const addHost = (id, name, initStatus, info, log) => {
    const client = new HostSessions(id, name, async raw => {
      const req = JSON.parse(raw);
      log.push(req.method);
      const result = req.method === 'host.info' ? info : initStatus;
      client.receive({ type: 'response', id: req.id, result });
    }, changed => store.receiveUpdate(id, changed));
    store.hosts.push({ ...store.hosts[0], id, name });
    store.clients.set(id, client);
    client.receive({ type: 'event', event: { type: 'updates.changed', status: initStatus } });
    return client;
  };
  const cLegacy = addHost('h2', 'Legacy', AVAILABLE,
    { name: 'Legacy', system: 'darwin', arch: 'arm64', version: '0.2.15', kind: 'desktop', deviceId: 'h2' }, legacyAsked);
  const cReady = addHost('h3', 'Ready', READY,
    { name: 'Ready', system: 'darwin', arch: 'arm64', version: '0.2.19', kind: 'desktop', deviceId: 'h3', remoteDownloadOnly: true }, readyAsked);
  const cDownloading = addHost('h4', 'Busy', DOWNLOADING,
    { name: 'Busy', system: 'darwin', arch: 'arm64', version: '0.2.19', kind: 'desktop', deviceId: 'h4', remoteDownloadOnly: true }, readyAsked);
  const mixedSheet = await show(FleetUpdateSheet, mixed);
  await press(mixedSheet, copy.fleetStrategyDownloadOnly);
  mixed.asked.length = 0;
  legacyAsked.length = 0;
  readyAsked.length = 0;
  const sum = store.fleetUpdateSummary();
  assert.equal(sum.hosts.find(h => h.id === 'h1').canTrigger, true);
  assert.equal(sum.hosts.find(h => h.id === 'h1').downloadOnlyUnsupported, false);
  assert.equal(sum.hosts.find(h => h.id === 'h2').canTrigger, false);
  assert.equal(sum.hosts.find(h => h.id === 'h2').downloadOnlyUnsupported, true);
  assert.equal(sum.hosts.find(h => h.id === 'h3').canTrigger, false);
  assert.equal(sum.hosts.find(h => h.id === 'h3').downloadOnlyUnsupported, false);
  assert.equal(sum.hosts.find(h => h.id === 'h4').canTrigger, false);
  assert.ok(textOn(mixedSheet).includes("Doesn't support download only"));
  await press(mixedSheet, copy.fleetUpdateAll);
  assert.deepEqual(mixed.asked, ['updates.downloadOnly']);
  assert.deepEqual(legacyAsked, []);
  assert.deepEqual(readyAsked, []);
  cLegacy.close();
  cReady.close();
  cDownloading.close();

  // 4. Standalone single-computer Update button continues to download & install even in downloadOnly mode.
  const single = await paired(AVAILABLE);
  single.hostInfo = { ...single.hostInfo, remoteDownloadOnly: true };
  single.store.setFleetUpdateStrategy('downloadOnly');
  await settled();
  single.asked.length = 0;
  const hostPage = await show(HostUpdatesPage, single);
  await press(hostPage, copy.updateDownloadNow);
  assert.deepEqual(single.asked, ['updates.download']);

  // 5. Conflict when someone else already started downloading refreshes status cleanly without error.
  const raced = await paired(AVAILABLE);
  raced.hostInfo = { ...raced.hostInfo, remoteDownloadOnly: true };
  const racedSheet = await show(FleetUpdateSheet, raced);
  await press(racedSheet, copy.fleetStrategyDownloadOnly);
  raced.asked.length = 0;
  const racedClient = raced.store.clients.get('h1');
  const origSend = racedClient.send;
  racedClient.send = async raw => {
    const req = JSON.parse(raw);
    raced.asked.push(req.method);
    if (req.method === 'updates.downloadOnly') {
      racedClient.receive({ type: 'error', id: req.id, error: { code: 'conflict', message: 'Nothing to download' } });
      return;
    }
    if (req.method === 'updates.status') {
      racedClient.receive({ type: 'response', id: req.id, result: DOWNLOADING });
      return;
    }
    return origSend(raw);
  };
  await press(racedSheet, copy.fleetUpdateAll);
  assert.deepEqual(raced.asked, ['updates.downloadOnly', 'updates.status']);
  assert.equal(raced.store.hostUpdateTrackersByHost.h1.status.stateKind, 'downloading');
  assert.equal(raced.store.hostUpdateErrorByHost.h1, undefined);

  // 6. When idle and Restart now strategies keep sending updates.download / updates.restart as before.
  for (const [strategyLabel, initStatus, expected] of [
    [copy.fleetStrategyWhenIdle, AVAILABLE, 'updates.download'],
    [copy.fleetStrategyNow, AVAILABLE, 'updates.download'],
    [copy.fleetStrategyWhenIdle, READY, 'updates.restart'],
    [copy.fleetStrategyNow, READY, 'updates.restart'],
  ]) {
    const normal = await paired(initStatus);
    const normalSheet = await show(FleetUpdateSheet, normal);
    await press(normalSheet, strategyLabel);
    await press(normalSheet, copy.fleetUpdateAll);
    assert.deepEqual(normal.asked, [expected], `${strategyLabel} on ${initStatus.state.kind}`);
  }
});

test('backgrounding retires an accepted batch decision before the timing question arrives', async () => {
  const { mac, sheet } = await beginBatch();
  leaveAndReturn(mac);
  statusEvent(mac, prompt);
  await settled();
  assert.deepEqual(mac.answered, []);
  await press(sheet, copy.updateRestartNow, -1);
  assert.deepEqual(mac.answered, [{ requestId: 'r1', action: 'now' }]);
});

test('update all uses only the computers, actions and strategy shown together', async () => {
  for (const change of ['add', 'replace', 'strategy', 'version', 'action', 'device', 'pairing', 'connection', 'account']) {
    const mac = await paired(READY);
    const { store } = mac;
    const calls = [];
    const other = new HostSessions('h2', 'Other', async raw => {
      const req = JSON.parse(raw);
      calls.push(req.method);
      other.receive({ type: 'response', id: req.id, result: READY });
    }, update => store.receiveUpdate('h2', update));
    store.hosts.push({ ...store.hosts[0], id: 'h2', name: 'Other' });
    store.clients.set('h2', other);
    const sheet = await show(FleetUpdateSheet, mac);
    const old = controls(sheet).find(c => c.label === copy.fleetUpdateAll);
    assert.deepEqual(store.fleetUpdateSummary().primaryHosts.map(h => h.id), ['h1']);
    if (change === 'add' || change === 'replace') {
      other.receive({ type: 'event', event: { type: 'updates.changed', status: READY } });
      if (change === 'replace') statusEvent(mac, update({ kind: 'idle' }, { current: '1.1.0' }));
    }
    if (change === 'strategy') await press(sheet, copy.fleetStrategyNow);
    if (change === 'version') statusEvent(mac, update({ kind: 'ready', version: '1.2.0' }));
    if (change === 'action') statusEvent(mac, AVAILABLE);
    if (change === 'device') store.hostDeviceIds.set('h1', 'another');
    if (change === 'pairing') mac.pairing++;
    if (change === 'connection') store.connections.get('h1').connectionGeneration = 2;
    if (change === 'account') store.accountConnectionEpoch++;
    old.press();
    await settled();
    assert.deepEqual([mac.asked, calls], [[], []], change);
    await press(sheet, copy.fleetUpdateAll);
    assert.deepEqual(mac.asked, change === 'replace' ? [] : [change === 'action' ? 'updates.download' : 'updates.restart']);
    assert.deepEqual(calls, ['add', 'replace'].includes(change) ? ['updates.restart'] : []);
    other.close();
  }
});

test('update starts keep the offered version and phase through the first write', async () => {
  for (const [status, label, type] of [
    [READY, copy.updateRestartToInstall, HostUpdatesPage],
    [READY, copy.updateRestartNow, FleetUpdateSheet],
    [READY, copy.fleetUpdateAll, FleetUpdateSheet],
    [AVAILABLE, copy.updateDownloadNow, HostUpdatesPage],
    [AVAILABLE, copy.updateDownloadNow, FleetUpdateSheet],
    [AVAILABLE, copy.fleetUpdateAll, FleetUpdateSheet],
  ]) {
    const changes = [update({ kind: status.state.kind, version: '1.2.0' }), status === READY ? prompt : started];
    if (status === AVAILABLE) changes.push(update({ ...status.state, mode: 'link' }));
    for (const next of changes) {
      const mac = await paired(status);
      const page = await show(type, mac);
      const old = controls(page).filter(c => c.label === label).at(-1);
      const release = holdUpdate(mac);
      await press(page, label, -1);
      statusEvent(mac, next);
      await release();
      old.press();
      await settled();
      assert.deepEqual(mac.asked, [], label);
      assert.equal(mac.store.hostUpdateBusy('h1'), false);
      assert.equal(mac.store.hostUpdateErrorByHost.h1, undefined);
      assert.equal(mac.store.hostUpdateTrackersByHost.h1.status.stateKind, next.state.kind);
    }
  }
});

test('update cancellation stays with the displayed timing question', async () => {
  const mac = await paired(prompt);
  mac.store.hostDeviceIds.set('h1', 'me');
  const page = await show(HostUpdatesPage, mac);
  const old = controls(page).find(c => c.label === copy.updateCancel);
  const release = holdUpdate(mac);
  await press(page, copy.updateCancel);
  statusEvent(mac, { ...prompt, requestId: 'r2', confirmation: { ...prompt.confirmation, requestId: 'r2' } });
  await release();
  old.press();
  await settled();
  assert.deepEqual(mac.asked, []);
  await press(page, copy.updateCancel);
  assert.deepEqual(mac.asked, ['updates.confirm']);
  assert.deepEqual(mac.answered, [{ requestId: 'r2', action: 'cancel' }]);
});

test('update cancellation tracks a download or idle wait, allowing progress on the same request', async () => {
  const waiting = { ...READY, phase: 'waiting_for_idle', requestId: 'r1', initiator: started.initiator,
    restartWhenIdle: { sessions: 1, terminals: 0 } };
  for (const type of [HostUpdatesPage, FleetUpdateSheet]) {
    for (const next of [{ ...started, requestId: 'r2' }, waiting, { ...started, progress: 40 }]) {
      const mac = await paired(started);
      mac.store.hostDeviceIds.set('h1', 'me');
      const page = await show(type, mac);
      const release = holdUpdate(mac);
      await press(page, copy.updateCancel);
      statusEvent(mac, next);
      await release();
      assert.deepEqual(mac.asked, next.progress === 40 ? ['updates.cancel'] : []);
      if (next === waiting) {
        const old = controls(page).find(c => c.label === copy.updateCancel);
        statusEvent(mac, { ...waiting, requestId: 'r2' });
        old.press();
        await settled();
        assert.deepEqual(mac.asked, []);
        await press(page, copy.updateCancel);
        assert.deepEqual(mac.asked, ['updates.cancel']);
      }
    }
  }
});

test('accepted updates show progress on the single page until the next phase', async () => {
  const accepted = { ...READY, requestId: 'r1', initiator: started.initiator, phase: 'accepted' };
  for (const [type, status, label] of [
    [HostUpdatesPage, READY, copy.updateRestartToInstall],
    [FleetUpdateSheet, READY, copy.fleetUpdateAll],
    [HostUpdatesPage, prompt, copy.updateRestartNow],
  ]) {
    const mac = await paired(status);
    const page = await show(HostUpdatesPage, mac);
    const first = type === HostUpdatesPage ? page : await show(type, mac);
    mac.updateReply = accepted;
    await press(first, label);
    assert.equal(mac.store.hostUpdateBusy('h1'), false);
    const again = controls(page).find(c => c.label === copy.updateRestartToInstall);
    if (again) await press(page, copy.updateRestartToInstall);
    assert.deepEqual(mac.asked, [status === prompt ? 'updates.confirm' : 'updates.restart']);
    assert.equal(again, undefined);
    assert.ok(textOn(page).includes(batchUpdates.updateProcessingText('en')));
    if (type === FleetUpdateSheet) {
      assert.ok(textOn(first).includes(batchUpdates.updateProcessingText('en')));
      assert.ok(!controls(first).some(c => c.label === copy.fleetUpdateAll || c.label === copy.updateCancel));
    }
    statusEvent(mac, READY);
    assert.ok(controls(page).some(c => c.label === copy.updateRestartToInstall));
  }
});

test('update actions share one pending call per computer across both pages', async () => {
  for (const [status, label, method] of [
    [READY, copy.updateRestartToInstall, 'restart'], [AVAILABLE, copy.updateDownloadNow, 'download'],
    [ASKING, copy.updateRestartNow, 'confirm'], [DOWNLOADING, copy.updateCancel, 'cancel'],
    [READY, copy.updateCheckNow, 'check'], [READY, copy.updateDismiss, 'dismiss'],
  ]) {
    const mac = await paired(status);
    const page = await show(HostUpdatesPage, mac);
    const sheet = await show(FleetUpdateSheet, mac);
    const button = controls(page).find(c => c.label === label);
    const client = mac.store.clients.get('h1');
    const original = client.send;
    const gate = Promise.withResolvers();
    const writes = [];
    client.send = async (raw, ...args) => {
      writes.push(JSON.parse(raw).method);
      await gate.promise;
      return original(raw, ...args);
    };
    try {
      button.press();
      statusEvent(mac, status);
      button.press();
      void mac.store.fleetUpdateAll();
      await settled();
      assert.deepEqual(writes, ['updates.' + method]);
      assert.ok(!controls(page).some(c => c.label === label));
      assert.ok(!controls(sheet).some(c => c.label === copy.fleetUpdateAll || c.label === copy.fleetCheckAll));
    } finally {
      gate.resolve();
      await settled();
    }
    assert.equal(controls(page).some(c => c.label === label), method !== 'dismiss', method);
    assert.ok(!mac.store.hostUpdateBusy('h1'));
  }
});

test('update actions on another computer proceed, and disconnect retires only the old call', async () => {
  const mac = await paired(READY);
  const { store } = mac;
  const calls = [];
  const other = new HostSessions('h2', 'Other', async raw => {
    const req = JSON.parse(raw);
    calls.push(req.method);
    other.receive({ type: 'response', id: req.id, result: READY });
  }, change => store.receiveUpdate('h2', change));
  store.hosts.push({ ...store.hosts[0], id: 'h2' });
  store.clients.set('h2', other);
  await other.call(other.wire.updatesStatus());
  const old = Promise.withResolvers();
  const next = Promise.withResolvers();
  const client = store.clients.get('h1');
  let started = 0;
  client.call = () => ++started === 1 ? old.promise : next.promise;
  const first = store.fleetUpdateAll();
  await settled();
  assert.deepEqual(calls, ['updates.status', 'updates.restart']);
  store.markHostUpdateDisconnected('h1');
  const second = store.restartHostUpdate('h1');
  old.reject(new Error('offline'));
  await first;
  const duplicate = store.restartHostUpdate('h1');
  assert.equal(started, 2);
  assert.equal(store.hostUpdateErrorByHost.h1, undefined);
  next.resolve({ updateStatus: store.hostUpdateTrackersByHost.h1.status });
  await Promise.all([second, duplicate]);
  assert.equal(store.hostUpdateBusy('h1'), false);
});

async function switchingComputer() {
  const accountSession = { state: { status: 'signedIn', reading: { account: { id: 'A' } } } };
  const mac = await paired(READY, { relayRegions: { accountChanged() {} }, accountSession, shownHostName: h => h.name });
  const { store } = mac;
  store.signedInAccount = 'A';
  store.botShareQueue = () => ({ accountChanged() {} });
  store.selectNewSessionDraft = store.syncSelection = store.updateUsageHosts = () => {};
  store.refreshDevices = async () => {};
  store.connections.get('h1').accountChanged = () => {
    store.showHost({ id: 'h1', name: 'Computer A', addresses: [], platform: 'darwin', version: '1.0', account: 'A' },
      'unreachable', 'other_account');
    store.connections.get('h1').carriesBytes = false;
  };
  mac.changeAccount = signedOut => {
    accountSession.state = signedOut ? { status: 'signedOut' } : { status: 'signedIn', reading: { account: { id: 'B' } } };
    store.accountChanged();
  };
  return mac;
}

test('a signed-out fleet can still act on both kinds of direct pairing', async () => {
  const mac = await switchingComputer();
  const { store } = mac;
  store.connections.get('h1').accountChanged = () => {};
  store.savedHosts.set('h1', { id: 'h1', account: 'A' });
  mac.changeAccount(true);
  statusEvent(mac, READY);
  const calls = [];
  const other = new HostSessions('h2', 'Other', async raw => {
    const req = JSON.parse(raw);
    calls.push(req.method);
    other.receive({ type: 'response', id: req.id, result: READY });
  }, change => store.receiveUpdate('h2', change));
  store.hosts.push({ ...store.hosts[0], id: 'h2', name: 'Other' });
  store.clients.set('h2', other);
  other.receive({ type: 'event', event: { type: 'updates.changed', status: READY } });
  const sheet = await show(FleetUpdateSheet, mac);
  await press(sheet, copy.fleetUpdateAll);
  assert.deepEqual(mac.asked, ['bots.list', 'updates.restart']);
  assert.deepEqual(calls, ['updates.restart']);
  other.close();
});

test('account updates exclude the previous computer, its error and its batch choices after logout or a switch', async () => {
  for (const signedOut of [false, true]) {
    const mac = await switchingComputer();
    const { store } = mac;
    mac.refuse = ERROR;
    await assert.rejects(store.checkHostUpdate('h1'));
    store.setFleetUpdateStrategy('now');
    store.setFleetHostSkipped('h1', true);
    mac.changeAccount(signedOut);
    store.hosts.push({ id: 'h2', name: 'Computer B', connection: 'direct', signal: 'connected' });
    const sheet = await show(FleetUpdateSheet, mac);
    assert.doesNotMatch(textOn(sheet), /Computer A|The disk is full/);
    assert.deepEqual(store.fleetUpdateSummary().hosts.map(h => h.id), ['h2']);
    assert.deepEqual(store.hostUpdateErrorByHost, {});
    assert.deepEqual(store.hostUpdateTrackersByHost, {});
    assert.deepEqual(store.hostUpdateSupportedByHost, {});
    assert.deepEqual(store.fleetSkippedHosts, {});
    assert.equal(store.fleetStrategy, 'whenIdle');
    statusEvent(mac, READY);
    assert.deepEqual(store.hostUpdateTrackersByHost, {});
  }
});

test('account updates ignore late responses and events even when the next account uses the same computer', async () => {
  const mac = await switchingComputer();
  const { store } = mac;
  const client = store.clients.get('h1');
  const pending = [];
  client.send = async raw => { pending.push(JSON.parse(raw)); };
  const check = store.fleetCheckAll();
  const read = store.reconcileHostUpdateOnConnect('h1', '1.0.0');
  await settled();
  assert.deepEqual(pending.map(r => r.method), ['updates.check', 'updates.status']);
  mac.changeAccount(false);
  Object.assign(store.hosts[0], { signal: 'connected', connectionReason: undefined, connection: 'direct' });
  statusEvent(mac, AVAILABLE);
  const fresh = store.fleetCheckAll();
  await settled();
  for (const req of pending.slice(0, 2)) client.receive({ type: 'response', id: req.id, result: READY });
  await Promise.all([check, read]);
  assert.equal(store.hostUpdateTrackersByHost.h1.status.stateKind, 'available');
  assert.equal(store.fleetCheckingAll, true);
  assert.equal(pending.length, 3);
  client.receive({ type: 'response', id: pending[2].id, result: DOWNLOADING });
  await fresh;
  assert.equal(store.hostUpdateTrackersByHost.h1.status.stateKind, 'downloading');
  assert.equal(store.fleetCheckingAll, false);
});

test('account updates drop a resolved read and a rejected action that resume after the switch', async () => {
  const mac = await switchingComputer();
  const { store } = mac;
  const client = store.clients.get('h1');
  const status = store.hostUpdateTrackersByHost.h1.status;
  client.call = async req => {
    if (req.method === 'updates.status') return { updateStatus: status };
    throw new Error(REASON);
  };
  const action = store.fleetUpdateAll();
  const read = store.reconcileHostUpdateOnConnect('h1', '1.0.0');
  mac.changeAccount(false);
  await Promise.all([read, action]);
  assert.deepEqual(store.hostUpdateTrackersByHost, {});
  assert.deepEqual(store.hostUpdateSupportedByHost, {});
  assert.deepEqual(store.hostUpdateErrorByHost, {});
});

const restarting = { ...READY, phase: 'restarting', requestId: 'restart-1' };

async function restartPage(mac, delay = 0) {
  const timers = new Map();
  let now = (mac.store.hostUpdateTrackersByHost.h1.restartSession?.startedAt ?? Date.now()) + delay;
  let id = 0;
  const { HostUpdatesPage: Page } = load('pages/HostUpdatesPage.ets', {
    ...parts, Date: { now: () => now },
    setTimeout: (run, ms) => { timers.set(++id, { run, at: now + ms }); return id; },
    clearTimeout: key => timers.delete(key),
  });
  const page = await show(Page, mac);
  page.strings.hostsReconnect = 'Reconnect';
  const advanceTo = when => {
    now = when;
    for (const [key, timer] of [...timers]) {
      if (timer.at <= now) {
        timers.delete(key);
        timer.run();
      }
    }
  };
  return { page, timers, advanceTo };
}

function disconnectForRestart(mac) {
  mac.store.markHostUpdateDisconnected('h1');
  Object.assign(mac.store.hosts[0], { signal: 'unreachable', connection: 'offline' });
}

test('restart timeout refreshes the open page and reconnects only the original computer without another install', async () => {
  const mac = await paired();
  const { page, timers, advanceTo } = await restartPage(mac);
  textOn(page);
  statusEvent(mac, restarting);
  disconnectForRestart(mac);
  const end = mac.store.hostUpdateTrackersByHost.h1.restartSession.startedAt + kit.DEFAULT_RESTART_TIMEOUT_MS;
  assert.ok(textOn(page).includes(copy.updateRestarting));
  assert.equal(timers.size, 1);
  advanceTo(end - 1);
  assert.ok(textOn(page).includes(copy.updateRestarting));
  advanceTo(end);
  assert.equal(timers.size, 0);
  assert.match(textOn(page), /check the computer/i);
  assert.ok(!controls(page).some(c => c.label === copy.updateRestartToInstall));
  const retried = [];
  mac.store.reconnect = async id => retried.push(id);
  const retry = controls(page).find(c => c.label === 'Reconnect');
  retry.press();
  mac.pairing++;
  retry.press();
  await settled();
  assert.deepEqual(retried, ['h1']);
  assert.deepEqual(mac.asked, []);
  mac.store.hosts[0].signal = 'connected';
  statusEvent(mac, update({ kind: 'idle' }, { current: '1.1.0' }));
  assert.ok(textOn(page).includes(copy.updateCompleted));
  assert.ok(!controls(page).some(c => c.label === 'Reconnect'));
});

test('restart timeout already elapsed on entry, or retired on departure or a completed update', async () => {
  const mac = await paired(restarting);
  disconnectForRestart(mac);
  const expired = await restartPage(mac, 3600000);
  expired.page.strings.language = 'zh-CN';
  assert.match(textOn(expired.page), /可能还没装好.*电脑/);
  assert.equal(expired.timers.size, 0);
  const open = await restartPage(mac);
  assert.equal(open.timers.size, 1);
  open.page.aboutToDisappear();
  assert.equal(open.timers.size, 0);
  const active = await restartPage(mac);
  textOn(active.page);
  mac.store.hosts[0].signal = 'connected';
  statusEvent(mac, update({ kind: 'idle' }, { current: '1.1.0' }));
  assert.ok(textOn(active.page).includes(copy.updateCompleted));
  assert.equal(active.timers.size, 0);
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

Object.assign(parts, load('theme/ProvidersThemesStrings.ets', parts), await import('../main/ets/yuyu/YuyuRoutineText.ts'));
Object.assign(parts, load('components/SettingChoices.ets', parts));
Object.assign(parts, load('theme/GitFilesStrings.ets', parts), await import('../main/ets/yuyu/YuyuHostText.ts'));
const { HostGeneralSettingsPage } = load('pages/HostGeneralSettingsPage.ets', parts);

async function computerSettings(light) {
  const auth = Promise.withResolvers();
  const lock = { isLocked: false, lockCount: 0, attempts: 0, verifySensitiveAction() {
    this.attempts++;
    return auth.promise;
  } };
  const account = { state: { status: 'signedIn', reading: { account: { id: 'one' } } }, sessionGeneration: 1 };
  const { store } = openApp(new Map(), { securityLock: lock, accountSession: account });
  const settings = { general: { strictPermissions: true, agentPasswords: false },
    terminal: { shellPath: '/bin/zsh' },
    git: { worktreeRoot: '/trees', backgroundFetch: false, autoFixMaxFailures: 4 } };
  const sent = [];
  const mac = { store, lock, auth, account, settings, sent };
  if (light) settings.general.lightModel = light.saved;
  const client = new HostSessions('h1', 'Mac', async (raw, _bytes, _receive, canSend) => {
    const { id, method, params } = JSON.parse(raw);
    if (method === 'agents.lightAgents' || method === 'agents.options') {
      if (light.fail === method) throw new Error('Timed out');
      const result = method === 'agents.lightAgents' ? { agents: light.agents } : light.options;
      client.receive({ type: 'response', id, result });
      return;
    }
    if (method === 'settings.setShellPath') {
      sent.push(params);
      if (mac.failShell) throw new Error('Invalid shell');
      settings.terminal.shellPath = params.path;
    }
    if (method === 'settings.update') {
      if (mac.queue) await mac.queue.promise;
      const guarded = ['strictPermissions', 'agentPasswords'].some(key => key in (params.patch.general ?? {})) ||
        ['backgroundFetch', 'autoFixMaxFailures'].some(key => key in (params.patch.git ?? {}));
      if (mac.unsent || (guarded && !canSend?.())) throw new Error('offline');
      if (mac.refuse) {
        client.receive({ type: 'error', id, error: { code: 'restricted', message: 'Denied' } });
        return;
      }
      sent.push(params);
      if (mac.failFolder && params.patch.git) throw new Error('Invalid folder');
      for (const [group, fields] of Object.entries(params.patch)) Object.assign(settings[group], fields);
      if (mac.disconnect) {
        store.hosts[0].signal = 'offline';
        store.notifyHostConnectionChanged('h1');
      }
      if (mac.responseError) throw mac.responseError;
      if (mac.drop || mac.disconnect) throw new Error('Request cancelled');
    }
    if (method === 'settings.get') {
      mac.reads = (mac.reads ?? 0) + 1;
      if (mac.failRead) throw new Error('host_restarted');
      if (mac.holdRead) {
        const snapshot = structuredClone(settings);
        await mac.holdRead.promise;
        client.receive({ type: 'response', id, result: snapshot });
        return;
      }
    }
    client.receive({ type: 'response', id, result: structuredClone(settings) });
  }, change => store.receiveUpdate('h1', change));
  store.clients.set('h1', client);
  store.refreshHostAgents = async () => {};
  store.fetchIdleRelease = async () => undefined;
  if (!light) store.fetchHostLightAgents = async () => [];
  mac.page = await show(HostGeneralSettingsPage, mac);
  return mac;
}

test('computer shortcuts isolate permission and developer controls without changing settings', async () => {
  const { page, sent } = await computerSettings();
  page.section = 'permissions';
  assert.match(textOn(page), /Strict permissions/);
  assert.doesNotMatch(textOn(page), /Fetch Git updates/);
  page.section = 'developerTools';
  assert.match(textOn(page), /Fetch Git updates/);
  assert.doesNotMatch(textOn(page), /Strict permissions/);
  assert.deepEqual(sent, []);
  page.aboutToDisappear();
});

test('general settings read shows loading, a failed first read and a working retry', async t => {
  const mac = await computerSettings();
  const { store, page } = mac;
  page.aboutToDisappear();
  store.hostSettingsByHost = {};
  const old = Promise.withResolvers();
  mac.holdRead = old;
  t.after(() => old.resolve());
  const cold = await show(HostGeneralSettingsPage, mac);
  assert.match(textOn(cold), /Loading/);
  mac.failRead = true;
  await cold.load(false);
  assert.match(textOn(cold), /Could not load settings/);
  assert.equal(cold.canChange(), false);
  mac.holdRead = undefined;
  mac.failRead = false;
  mac.settings.git.worktreeRoot = '/new';
  await press(cold, copy.retry);
  assert.equal(cold.worktreeDirDraft, '/new');
  assert.equal(cold.canChange(), true);
  old.resolve();
  await settled();
  assert.equal(cold.worktreeDirDraft, '/new');
  assert.doesNotMatch(textOn(cold), /Could not load settings|Retry/);
});

test('a settings push during the first read enables editing and loads models without a retry', async () => {
  const mac = await computerSettings();
  const { store, settings } = mac;
  mac.page.aboutToDisappear();
  store.hostSettingsByHost = {};
  let modelReads = 0;
  store.fetchHostLightAgents = async () => { modelReads++; return []; };
  const hold = mac.holdRead = Promise.withResolvers();
  const page = await show(HostGeneralSettingsPage, mac);
  settings.git.worktreeRoot = '/new';
  settings.general.promptSuggestions = false;
  pushSettings(mac);
  hold.resolve();
  await settled();
  assert.equal(page.canChange(), true);
  assert.doesNotMatch(textOn(page), /cached settings|Retry/i);
  assert.equal(page.worktreeDirDraft, '/new');
  assert.equal(store.promptSuggestionsByHost.h1, false);
  assert.equal(modelReads, 1);
});

test('an older read continuation does not reapply settings after a newer push', async () => {
  const mac = await computerSettings();
  const read = mac.store.refreshHostSettings('h1');
  mac.settings.general.promptSuggestions = false;
  pushSettings(mac);
  assert.equal(await read, true);
  assert.equal(mac.store.promptSuggestionsByHost.h1, false);
});

test('only a successful read with fresh settings on the same connection can enable editing', async () => {
  for (const reason of ['cache', 'offline', 'reconnected', 'replaced', 'failed']) {
    const mac = await computerSettings();
    const { store } = mac;
    const hold = mac.holdRead = Promise.withResolvers();
    const reading = store.refreshHostSettings('h1');
    await settled();
    if (reason === 'cache') {
      store.clients.get('h1').receive({ type: 'settings.changed', settings: 'invalid' });
    } else {
      pushSettings(mac);
    }
    if (reason === 'offline') store.hosts[0].signal = 'offline';
    if (reason === 'reconnected') store.connections.get('h1').connectionGeneration = 1;
    if (reason === 'replaced') store.clients.delete('h1');
    if (reason === 'failed') hold.reject(new Error('Timed out'));
    else hold.resolve();
    assert.equal(await reading, false, reason);
  }
});

test('general settings read labels cached values, preserves drafts and separates offline from failure', async () => {
  const mac = await computerSettings();
  const { store, page } = mac;
  all(page, 'TextInput')[0].onChange[0]('/draft');
  mac.failRead = true;
  await page.load(false);
  assert.match(textOn(page), /cached settings/i);
  assert.equal(page.worktreeDirDraft, '/trees');
  assert.equal(page.canChange(), false);
  mac.failRead = false;
  mac.settings.git.worktreeRoot = '/fresh';
  await press(page, copy.retry);
  assert.equal(page.shellPathDraft, '/draft');
  assert.equal(page.worktreeDirDraft, '/fresh');
  assert.equal(page.canChange(), true);
  store.hosts[0].signal = 'offline';
  store.hostSettingsByHost = {};
  store.notifyHostConnectionChanged('h1');
  await settled();
  assert.match(textOn(page), /Offline/);
  assert.doesNotMatch(textOn(page), /Loading|Could not load|Retry/);
});

function lightChoices() {
  return {
    saved: { mode: 'small' },
    agents: [{ agentId: 'codex', name: 'Codex' }, { agentId: 'claude-code', name: 'Claude' }],
    options: [
      { agentId: 'claude-code', config: [{ id: 'model', category: 'model', choices: [{ value: 'a', name: 'A' }] }] },
      { agentId: 'codex', config: [{ id: 'speed', category: 'other', choices: [{ value: 'bad', name: 'Wrong' }] },
        { id: 'model', category: 'model', choices: [{ value: 'b', name: 'B' }, { value: 'c', name: 'C' }] }] },
    ],
  };
}

test('lightweight task model choices use the same English and Chinese labels as on iPhone', async () => {
  const { page } = await computerSettings(lightChoices());
  assert.match(textOn(page), /Model for lightweight tasks Pick a small model Same as the session A specific model/);
  page.strings = { language: 'zh-CN' };
  assert.match(textOn(page), /轻量任务的模型 选一个小模型 和会话一样 指定一个模型/);
});

test('lightweight models save all three modes and only pin the chosen agent and model', async () => {
  const { page, sent } = await computerSettings(lightChoices());
  assert.deepEqual(page.settings().general.lightModel, { mode: 'small' });
  await press(page, 'A specific model');
  await press(page, 'Claude');
  assert.ok(controls(page).some(c => c.label === 'A'));
  await press(page, 'Codex');
  assert.ok(!controls(page).some(c => ['A', 'Wrong'].includes(c.label)));
  assert.deepEqual(sent, []);
  await press(page, 'C');
  const pinned = { mode: 'pinned', agentId: 'codex', model: 'c' };
  assert.deepEqual(page.settings().general.lightModel, pinned);
  await press(page, 'Same as the session');
  assert.deepEqual(page.settings().general.lightModel, { mode: 'session' });
  await press(page, 'Pick a small model');
  assert.deepEqual(sent, [pinned, { mode: 'session' }, { mode: 'small' }]
    .map(lightModel => ({ patch: { general: { lightModel } } })));
});

test('lightweight models restore the pinned agent and distinguish a failed read from no models', async () => {
  for (const fail of ['agents.lightAgents', 'agents.options']) {
    const light = { ...lightChoices(), saved: { mode: 'pinned', agentId: 'codex', model: 'c' }, fail };
    const { page, sent } = await computerSettings(light);
    assert.match(textOn(page), /Could not load/);
    light.fail = undefined;
    await press(page, copy.retry);
    assert.ok(controls(page).some(c => c.label === 'C'));
    assert.deepEqual(sent, []);
  }
  const { page } = await computerSettings({ ...lightChoices(), options: [] });
  await press(page, 'A specific model');
  await press(page, 'Codex');
  assert.match(textOn(page), /No models/);
});

test('asking each time clears the default agent explicitly and other changes omit it', async () => {
  const { page, settings, sent, store } = await computerSettings();
  settings.disabledAgents = [];
  settings.general.defaultAgent = 'codex';
  await page.load(false);
  await press(page, parts.providersThemesStrings('en').askEachTimeLabel);
  assert.deepEqual(sent.splice(0), [{ patch: { general: { defaultAgent: null } } }]);
  assert.equal(settings.general.defaultAgent, null);
  assert.equal(page.settings().general.defaultAgent, '');
  await store.updateHostSettingsPatch('h1', { general: { promptSuggestions: true } });
  assert.deepEqual(sent, [{ patch: { general: { promptSuggestions: true } } }]);
});

test('computers with a last-used option can switch back to asking without selecting an account', async () => {
  const { page, settings, sent } = await computerSettings();
  settings.disabledAgents = [];
  settings.general.defaultAgent = 'codex';
  settings.general.defaultAgentUnset = 'ask';
  await page.load(false);
  await press(page, parts.hostAdminStrings('en').generalLastUsedAgent);
  assert.equal(page.unsetSelected('last'), true);
  await press(page, parts.providersThemesStrings('en').askEachTimeLabel);
  assert.equal(page.unsetSelected('ask'), true);
  assert.deepEqual(sent, ['last', 'ask'].map(defaultAgentUnset =>
    ({ patch: { general: { defaultAgent: null, defaultAgentUnset } } })));
});

for (const [index, draft, edited, refreshed] of [
  [0, 'shellPathDraft', 'shellEdited', '/bin/sh'],
  [1, 'worktreeDirDraft', 'worktreeEdited', '/new'],
]) {
  test(`a ${draft} refill does not count as an edit until the user changes it`, async () => {
    const { page, settings } = await computerSettings();
    const change = all(page, 'TextInput')[index].onChange[0];
    change(page[draft]);
    assert.equal(page[edited](), false);
    settings.terminal.shellPath = '/bin/sh';
    settings.git.worktreeRoot = '/new';
    await page.load(false);
    assert.equal(page[draft], refreshed);
    assert.equal(page.canSavePaths(), false);
    change('/edited');
    assert.equal(page[edited](), true);
    await page.load(false);
    assert.equal(page[draft], '/edited');
    assert.equal(page.canSavePaths(), true);
  });
}

function pushSettings(mac) {
  mac.store.clients.get('h1').receive({ type: 'settings.changed', settings: structuredClone(mac.settings) });
}

test('reverting either path follows later computer edits and saves only the other field', async () => {
  for (const index of [0, 1]) {
    const mac = await computerSettings();
    const { page, settings, sent } = mac;
    const inputs = all(page, 'TextInput');
    inputs[index].onChange[0]('/temporary');
    inputs[index].onChange[0](index === 0 ? '/bin/zsh' : '/trees');
    inputs[1 - index].onChange[0]('/mine');
    if (index === 0) settings.terminal.shellPath = '/bin/sh';
    else settings.git.worktreeRoot = '/remote';
    pushSettings(mac);
    assert.deepEqual([page.shellPathDraft, page.worktreeDirDraft],
      index === 0 ? ['/bin/sh', '/mine'] : ['/mine', '/remote']);
    await press(page, copy.save);
    assert.deepEqual(sent, [index === 0 ? { patch: { git: { worktreeRoot: '/mine' } } } : { path: '/mine' }]);
  }
});

test('a path supplied with surrounding spaces is never normalized by saving its neighbor', async () => {
  for (const index of [0, 1]) {
    const mac = await computerSettings();
    const { page, settings, sent } = mac;
    settings.terminal.shellPath = '/bin/zsh ';
    settings.git.worktreeRoot = '/trees ';
    pushSettings(mac);
    const inputs = all(page, 'TextInput');
    inputs[1 - index].onChange[0]('/temporary');
    inputs[1 - index].onChange[0](index === 0 ? '/trees ' : '/bin/zsh ');
    assert.equal(page.canSavePaths(), false);
    inputs[index].onChange[0]('/mine');
    await page.saveTextFields();
    assert.deepEqual(sent, [index === 0 ? { path: '/mine' } : { patch: { git: { worktreeRoot: '/mine' } } }]);
  }
});

test('a path conflict requires a choice for the value currently shown on the computer', async () => {
  const mac = await computerSettings();
  const { page, settings, sent } = mac;
  const [shell, folder] = all(page, 'TextInput');
  shell.onChange[0]('/local/sh');
  folder.onChange[0]('/mine');
  settings.terminal.shellPath = '/bin/bash';
  settings.git.worktreeRoot = '/remote';
  pushSettings(mac);
  assert.equal(page.canSavePaths(), false);
  await page.saveTextFields();
  assert.deepEqual(sent, []);
  assert.match(textOn(page), /\/bin\/bash/);
  await press(page, 'Reload');
  assert.equal(page.shellPathDraft, '/bin/bash');
  const stale = controls(page).find(control => control.label === 'Keep mine');
  settings.git.worktreeRoot = '/newer';
  pushSettings(mac);
  stale.press();
  assert.equal(page.canSavePaths(), false);
  assert.match(textOn(page), /\/newer/);
  await press(page, 'Keep mine');
  assert.equal(page.worktreeDirDraft, '/mine');
  await press(page, copy.save);
  assert.deepEqual(sent, [{ patch: { git: { worktreeRoot: '/mine' } } }]);
  settings.git.worktreeRoot = '/later';
  pushSettings(mac);
  assert.equal(page.worktreeDirDraft, '/later');
});

test('saving paths checks for changes since the last push and between the two writes', async () => {
  const mac = await computerSettings();
  const { page, settings, sent, store } = mac;
  const [shell, folder] = all(page, 'TextInput');
  shell.onChange[0]('/local/sh');
  folder.onChange[0]('/mine');
  settings.terminal.shellPath = '/bin/bash';
  await page.saveTextFields();
  assert.deepEqual(sent, []);
  await press(page, 'Keep mine');
  const saveShell = store.setHostShellPath.bind(store);
  store.setHostShellPath = async (...args) => {
    settings.git.worktreeRoot = '/remote';
    await saveShell(...args);
  };
  await page.saveTextFields();
  assert.deepEqual(sent, [{ path: '/local/sh' }]);
  assert.equal(page.canSavePaths(), false);
  folder.onChange[0]('/trees');
  assert.equal(page.worktreeDirDraft, '/remote');
  assert.equal(page.canSavePaths(), false);
});

test('saving both paths waits for the latest computer values and never resends a saved edit', async () => {
  const mac = await computerSettings();
  const { page, settings, sent } = mac;
  const [shell, folder] = all(page, 'TextInput');
  shell.onChange[0](' /bin/sh ');
  folder.onChange[0](' /new ');
  const hold = mac.holdRead = Promise.withResolvers();
  await press(page, copy.save);
  assert.equal(page.saving, true);
  settings.git.worktreeRoot = '/remote';
  pushSettings(mac);
  mac.holdRead = undefined;
  hold.resolve();
  await settled();
  assert.deepEqual(sent, []);
  assert.equal(page.worktreeDirDraft, ' /new ');
  await press(page, 'Keep mine');
  await press(page, copy.save);
  assert.deepEqual(sent, [{ path: '/bin/sh' }, { patch: { git: { worktreeRoot: '/new' } } }]);
  assert.equal(told.at(-1), 'Saved');
  assert.equal(page.canSavePaths(), false);
  await page.saveTextFields();
  assert.equal(sent.length, 2);
});

test('a failed read after saving the shell cannot overwrite a newer worktree folder', async () => {
  const mac = await computerSettings();
  const { page, settings, sent, store } = mac;
  const [shell, folder] = all(page, 'TextInput');
  shell.onChange[0]('/bin/sh');
  folder.onChange[0]('/mine');
  const saveShell = store.setHostShellPath.bind(store);
  store.setHostShellPath = async (...args) => {
    settings.git.worktreeRoot = '/remote';
    mac.failRead = true;
    await saveShell(...args);
  };
  await press(page, copy.save);
  assert.deepEqual(sent, [{ path: '/bin/sh' }]);
  assert.equal(settings.git.worktreeRoot, '/remote');
  assert.equal(page.worktreeDirDraft, '/mine');
  assert.equal(page.canSavePaths(), false);
  mac.failRead = false;
  await press(page, copy.retry);
  assert.match(textOn(page), /\/remote/);
  await press(page, 'Reload');
  assert.equal(page.worktreeDirDraft, '/remote');
  assert.equal(page.canSavePaths(), false);
});

test('computer paths read the host fields, save only edits and clear with null', async () => {
  const { page, sent, settings } = await computerSettings();
  page.palette = { ink2: '#aaaaaa' };
  assert.deepEqual([page.shellPathDraft, page.worktreeDirDraft], ['/bin/zsh', '/trees']);
  assert.deepEqual(all(page, 'TextInput').map(input => input.placeholderColor?.[0]), [page.palette.ink2, page.palette.ink2]);
  await page.saveTextFields();
  assert.deepEqual(sent, []);
  all(page, 'TextInput')[0].onChange[0](' /bin/sh ');
  await press(page, copy.save);
  assert.deepEqual(sent.splice(0), [{ path: '/bin/sh' }]);
  all(page, 'TextInput')[1].onChange[0]('/new');
  await press(page, copy.save);
  assert.deepEqual(sent.splice(0), [{ patch: { git: { worktreeRoot: '/new' } } }]);
  for (const input of all(page, 'TextInput')) input.onChange[0]('');
  await press(page, copy.save);
  assert.deepEqual(sent, [{ patch: { terminal: { shellPath: null } } }, { patch: { git: { worktreeRoot: null } } }]);
  assert.deepEqual([settings.terminal.shellPath, settings.git.worktreeRoot], [null, null]);
});

test('computer paths report partial saves, keep unsaved edits and retry just that field', async () => {
  for (const failShell of [false, true]) {
    const mac = await computerSettings();
    const { page, sent } = mac;
    all(page, 'TextInput')[0].onChange[0]('/bin/sh');
    all(page, 'TextInput').at(-1).onChange[0]('/new');
    mac.failShell = failShell;
    mac.failFolder = !failShell;
    await page.saveTextFields();
    assert.match(told.at(-1), failShell ? /Worktree folder saved.*Shell/i : /Shell saved.*Worktree folder/i);
    assert.equal(sent.splice(0).length, 2);
    await page.load(false);
    assert.deepEqual([page.shellPathDraft, page.worktreeDirDraft], ['/bin/sh', '/new']);
    mac.failShell = mac.failFolder = false;
    await page.saveTextFields();
    assert.deepEqual(sent, [failShell ? { path: '/bin/sh' } : { patch: { git: { worktreeRoot: '/new' } } }]);
  }
});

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
  all(mac.page, 'TextInput').at(-1).onChange[0]('unsaved');
  mac.drop = true;
  await mac.page.changeSetting('backgroundFetch', true);
  await mac.page.changeSetting('autoFixMaxFailures', 5);
  assert.equal(mac.reads, 3);
  assert.equal(mac.lock.attempts, 0);
  assert.equal(mac.page.worktreeDirDraft, 'unsaved');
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
    assert.match(textOn(page), language === 'zh-CN' ? /不会再次询问/ : /without asking again/);
    for (const field of ['agentPasswords', 'strictPermissions']) {
      assert.equal(page.switchNote(field), general[field].description);
    }
  }
});

for (const [field, next] of [['strictPermissions', false], ['agentPasswords', true],
  ['backgroundFetch', true], ['autoFixMaxFailures', 5]]) {
  test(`a disconnected ${field} stays unconfirmed until this computer answers a fresh read`, async () => {
    const mac = await computerSettings();
    const { store, page, auth, sent } = mac;
    auth.resolve('success');
    mac.disconnect = true;
    await page.changeSetting(field, next);
    assert.match(store.hostSwitchStatus('h1', 'settings', field), /check.*reconnect/i);
    assert.match(textOn(page), /check.*reconnect/i);
    assert.equal(store.hostSwitchStatus('h2', 'settings'), '');
    assert.equal(page.canChange(), false);
    assert.equal(mac.reads, 1);
    mac.holdRead = Promise.withResolvers();
    store.hosts[0].signal = 'connected';
    store.notifyHostConnectionChanged('h1');
    await settled();
    const waiting = textOn(page);
    await page.changeSetting(field, next);
    assert.equal(sent.length, 1);
    mac.holdRead.resolve();
    await settled();
    assert.match(waiting, /checking/i);
    assert.equal(page.setting(field), next);
    assert.equal(page.canChange(), true);
    assert.equal(store.hostSwitchStatus('h1', 'settings'), '');
    assert.equal(mac.reads, 2);
    assert.deepEqual(told, []);
    page.aboutToDisappear();
  });
}

test('an unreadable receipt and failed read survive leaving the page until an authoritative read, even if unchanged', async () => {
  const mac = await computerSettings();
  const { store, page, sent } = mac;
  mac.responseError = new kit.HostResponseError('invalid_message');
  mac.failRead = true;
  await page.changeSetting('backgroundFetch', true);
  assert.equal(page.canChange(), false);
  assert.equal(mac.reads, 2);
  page.aboutToDisappear();
  store.effectiveAppLanguage = () => 'zh-CN';
  const back = await show(HostGeneralSettingsPage, mac);
  assert.match(store.hostSwitchStatus('h1', 'settings'), /核对/);
  assert.match(textOn(back), /点按核对/);
  await back.changeSetting('backgroundFetch', true);
  assert.equal(sent.length, 1);
  mac.failRead = false;
  mac.settings.git.backgroundFetch = false;
  await back.load(false);
  assert.equal(back.setting('backgroundFetch'), false);
  assert.equal(back.canChange(), true);
  assert.equal(store.hostSwitchStatus('h1', 'settings'), '');
  assert.equal(sent.length, 1);
  back.aboutToDisappear();
});

test('only a definitely unsent switch offers retry and a host refusal keeps its own reason', async () => {
  const mac = await computerSettings();
  mac.unsent = true;
  await assert.rejects(mac.page.changeSetting('backgroundFetch', true), /not sent.*try again/i);
  mac.unsent = false;
  mac.refuse = true;
  await assert.rejects(mac.page.changeSetting('backgroundFetch', true), /Denied/);
  assert.equal(mac.reads, 1);
  assert.equal(mac.store.hostSwitchStatus('h1', 'settings'), '');
  assert.equal(mac.page.canChange(), true);
  mac.page.aboutToDisappear();
});

test('a read already in flight before the missing receipt cannot settle a new write', async () => {
  const mac = await computerSettings();
  const hold = mac.holdRead = Promise.withResolvers();
  const oldRead = mac.store.refreshHostSettings('h1');
  await settled();
  mac.holdRead = undefined;
  mac.failRead = mac.drop = true;
  try {
    await mac.page.changeSetting('backgroundFetch', true);
  } finally {
    hold.resolve();
    await oldRead;
  }
  assert.match(textOn(mac.page), /tap to check/i);
  assert.equal(mac.sent.length, 1);
  mac.failRead = false;
  await mac.page.load(false);
  assert.equal(mac.page.setting('backgroundFetch'), true);
  assert.equal(mac.page.canChange(), true);
  mac.page.aboutToDisappear();
});

test('Update all uses contrasting ink for both fills', async () => {
  const mac = await paired();
  const sheet = await show(FleetUpdateSheet, mac);
  const { LIGHT_PALETTE, DARK_PALETTE } = load('theme/Palette.ets', kit);
  for (const palette of [LIGHT_PALETTE, DARK_PALETTE]) {
    sheet.palette = palette;
    for (const enabled of [true, false]) {
      sheet.canUpdateAll = () => enabled;
      const fill = enabled ? palette.control : palette.disabled;
      const button = all(sheet, 'Button').find(b => b.backgroundColor?.[0] === fill && b.layoutWeight);
      assert.equal(button.enabled[0], enabled);
      const ink = button.fontColor[0];
      assert.ok(contrastRatio(parseColor(ink), parseColor(fill)) >= 4.5, ink + ' on ' + fill);
      assert.equal(ink, enabled ? palette.onFill : palette.ink);
    }
  }
});

test('dismissing an update hides only that version and keeps manual installation', async () => {
  for (const status of [READY, AVAILABLE]) {
    const mac = await paired(status);
    const page = await show(HostUpdatesPage, mac);
    const visible = label => controls(page).some(c => c.label === label);
    const action = status === READY ? copy.updateRestartToInstall : copy.updateDownloadNow;
    const old = controls(page).find(c => c.label === copy.updateDismiss);
    mac.refuse = ERROR;
    await press(page, copy.updateDismiss);
    assert.equal(told.at(-1), REASON);
    assert.ok(visible(copy.updateDismiss));
    mac.refuse = undefined;
    await press(page, copy.updateDismiss);
    assert.ok(!visible(copy.updateDismiss));
    assert.ok(visible(action));
    old.press();
    await settled();
    assert.deepEqual(mac.asked, ['updates.dismiss', 'updates.dismiss']);
    statusEvent(mac, { ...status, dismissed: '1.1.0' });
    assert.ok(!visible(copy.updateDismiss));
    statusEvent(mac, update({ kind: status.state.kind, version: '1.2.0' }, { dismissed: '1.1.0' }));
    assert.ok(visible(copy.updateDismiss));
    assert.ok(visible(action));
  }
});
