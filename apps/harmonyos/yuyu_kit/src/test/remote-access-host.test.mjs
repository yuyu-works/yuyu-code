// The Remote access page's requests, answered by the computer's own code: its checks on what a phone may
// change, its settings file and its record of what each device did.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as kit from '../main/ets/index.ts';
import { hostModule } from './host-source.mjs';
import { HostCallError, HostSessions } from '../../../entry/src/main/ets/state/HostSessions.ts';
import { SessionSendCoordinator } from '../../../entry/src/main/ets/state/SessionSendCoordinator.ts';
import { withSessionChanges, withThread } from '../../../entry/src/main/ets/state/SessionUpdates.ts';
import { deviceActivityText, phoneMayChangeRemote } from '../../../entry/src/main/ets/yuyu/YuyuRemoteAccess.ts';

const { ActivityLog } = await hostModule('remote-host/activity.ts');
const { HostAdmin } = await hostModule('main/host-admin.ts');
const { SettingsStore } = await hostModule('main/settings.ts');
const { hostSettingsPart } = await hostModule('shared/remote/host-admin.ts');

const PHONE = '0123456789abcdef'.repeat(2);
const TABLET = 'fedcba9876543210'.repeat(2);
const read = (path) => readFileSync(new URL(`../../../entry/src/main/ets/${path}`, import.meta.url), 'utf8');

/** A computer with two paired devices, and the store of the phone among them. */
async function computer(t) {
  const home = await mkdtemp(join(tmpdir(), 'remote-access-'));
  const settings = await SettingsStore.load(home);
  const activity = await ActivityLog.load(home, () => {});
  t.after(async () => {
    await activity.flush();
    await rm(home, { recursive: true, force: true });
  });
  const mac = { settings, activity, sent: [], devices: new Set([PHONE, TABLET]) };
  const admin = new HostAdmin({
    platform: 'darwin',
    settings,
    remote: {
      activity: async (id) => activity.list(id),
      renameDevice: async (id) => mac.devices.has(id),
      removeDevice: async (id) => mac.devices.delete(id),
    },
    remoteStatus: () => ({ state: 'on', hostName: settings.get().remote.name ?? 'Mac', devices: [], online: [] }),
    send: () => {},
  });
  mac.answer = (method, params) => admin.answer(PHONE, method, params);

  const client = new HostSessions('mac', 'Mac', async (raw) => {
    const { id, method, params } = JSON.parse(raw);
    mac.sent.push([method, params]);
    const { result, error } = mac.answers?.[method] ?? await mac.answer(method, params);
    client.receive(JSON.parse(JSON.stringify(error ? { type: 'error', id, error } : { type: 'response', id, result: result ?? null })));
  }, (update) => mac.store.receiveUpdate('mac', update));
  mac.store = phoneStore();
  const saved = { id: 'mac', name: 'Mac', platform: 'darwin', version: '1', route: 'direct', addresses: [] };
  mac.store.savedHosts.set('mac', saved);
  mac.store.showHost(saved, 'connected');
  mac.store.hostDeviceIds.set('mac', PHONE);
  mac.store.clients.set('mac', client);
  return mac;
}

/** The app's own store, without the system services it does not reach here. */
function phoneStore() {
  const source = stripTypeScriptTypes(read('state/AppStore.ets').replace(/^@Observed\r?\n/gm, ''))
    .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');
  const parts = {
    ...kit, HostCallError, SessionSendCoordinator, withSessionChanges, withThread,
    LiveHost: { updatePairedHost: async () => {} },
    accountSession: { state: { status: 'signedOut' } },
    relayRegions: {},
  };
  const Store = new Function(...Object.keys(parts), `${source}\nreturn AppStore;`)(...Object.values(parts));
  return new Store();
}

test('the page offers the remote settings the computer lets a phone change, and no others', async (t) => {
  const mac = await computer(t);
  const { relayChoice: _, ...remote } = hostSettingsPart(mac.settings.get()).remote;
  for (const [key, value] of Object.entries(remote)) {
    const { error } = await mac.answer('settings.update', { patch: { remote: { [key]: value } } });
    assert.equal(phoneMayChangeRemote(key), error === undefined, `${key}: ${error?.message}`);
  }

  // The page asks before it offers a setting the computer refuses.
  const page = read('pages/RemoteAccessPage.ets');
  const asked = [...page.matchAll(/canChange\('(\w+)'\)/g)].map(([, key]) => key);
  assert.deepEqual(asked.filter((key) => !(key in remote)), []);
  const part = { lan: 'direct', directPort: 'direct', inboxRequireConfirm: 'inbox' };
  const written = [...page.matchAll(/applyHostRemotePatch\(\{[^}]*\}|: RemoteSettingsPatch =[^;]*;/g)]
    .flatMap(([change]) => [...change.matchAll(/\{ (\w+):/g)].map(([, key]) => part[key] ?? key));
  assert.ok(written.includes('direct') && written.includes('officialRelay') && written.includes('inbox'));
  assert.deepEqual(written.filter((key) => !phoneMayChangeRemote(key) && !asked.includes(key)), []);
});

test("a new name reaches the computer's settings and the phone's list", async (t) => {
  const mac = await computer(t);
  mac.store.hostDetailsByHost = { mac: { name: 'Mac', kind: 'desktop', multiRelay: true, remoteDataControl: true } };
  await mac.store.renameHost('mac', 'Studio');
  assert.equal(mac.settings.get().remote.name, 'Studio');
  assert.equal(mac.store.hostById('mac').name, 'Studio');
  assert.deepEqual(mac.store.hostDetailsByHost.mac,
    { name: 'Studio', kind: 'desktop', multiRelay: true, remoteDataControl: true });
});

test('a name the computer does not save stays as it was, and says why', async (t) => {
  const mac = await computer(t);
  mac.answers = { 'settings.update': { error: { code: 'internal', message: 'The disk is full' } } };
  await assert.rejects(mac.store.renameHost('mac', 'Studio'), /The disk is full/);
  assert.equal(mac.store.hostById('mac').name, 'Mac');
});

test("a device's activity is its own, newest first, in words", async (t) => {
  const mac = await computer(t);
  for (const event of [
    { kind: 'paired' }, { kind: 'connected' }, { kind: 'renamed', from: 'Phone', to: 'Mate', by: 'owner' },
    { kind: 'session-created', sessionId: 's1', title: 'Fix the login' },
    { kind: 'session-archived', sessionId: 's2', title: null },
    { kind: 'session-deleted', sessionId: 's1', title: 'Fix the login' },
    { kind: 'terminal-opened', projectPath: '/work/site' }, { kind: 'terminal-closed', projectPath: '/work/site' },
    { kind: 'removed', by: 'owner' },
  ]) mac.activity.record(PHONE, event);
  mac.activity.record(TABLET, { kind: 'connected' });

  const done = await mac.store.fetchHostDeviceActivity('mac', PHONE);
  assert.deepEqual(mac.sent, [['remote.activity', { id: PHONE }]]);
  assert.ok(done.every(({ at }) => Date.now() - at < 60_000));
  const words = (language) => done.map((entry) =>
    deviceActivityText(entry, mac.store.projectNameFor('mac', entry.projectPath ?? ''), language));
  assert.deepEqual(words('en'), [
    'Removed', 'Closed a terminal in site', 'Opened a terminal in site', 'Deleted Fix the login',
    'Archived New session', 'Started Fix the login', 'Renamed to Mate', 'Connected', 'Paired',
  ]);
  assert.deepEqual(words('zh-CN'), [
    '已移除', '在 site 关闭了终端', '在 site 打开了终端', '删除了 Fix the login',
    '归档了 新建会话', '新建了 Fix the login', '改名为 Mate', '已连接', '已配对',
  ]);
  assert.equal((await mac.store.fetchHostDeviceActivity('mac', TABLET)).length, 1);
});

test('activity that could not be read is a failure, not an empty record', async (t) => {
  const mac = await computer(t);
  assert.deepEqual(await mac.store.fetchHostDeviceActivity('mac', PHONE), []);
  mac.answers = { 'remote.activity': { result: null } };
  await assert.rejects(mac.store.fetchHostDeviceActivity('mac', PHONE));
  mac.answers = { 'remote.activity': { error: { code: 'unavailable', message: 'Busy' } } };
  await assert.rejects(mac.store.fetchHostDeviceActivity('mac', PHONE), /Busy/);
});

test('a device the computer did not rename or remove is a failure', async (t) => {
  const mac = await computer(t);
  await mac.store.renameHostPairedDevice('mac', TABLET, 'Tablet');
  mac.devices.clear();
  await assert.rejects(mac.store.renameHostPairedDevice('mac', TABLET, 'Tablet'));
  await assert.rejects(mac.store.removeHostPairedDevice('mac', PHONE));
  mac.devices.add(PHONE);
  assert.equal(await mac.store.removeHostPairedDevice('mac', PHONE), true);
});

test('the settings only the computer changes read as they are there', async (t) => {
  const mac = await computer(t);
  mac.settings.update({ remote: {
    terminal: false, preventSleep: 'ac',
    direct: { enabled: false, web: true, port: 41990 },
  } });
  await mac.store.requestHost('mac', 'settings.get', null);
  const { terminal, preventSleep, direct, lan, directPort } = mac.store.hostSettingsByHost.mac.remote;
  assert.deepEqual({ terminal, preventSleep, direct, lan, directPort },
    { terminal: false, preventSleep: 'ac', direct: false, lan: true, directPort: 41990 });
});
