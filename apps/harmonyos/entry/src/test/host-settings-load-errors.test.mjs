import { formatAppActionFailure, runSheetSubmit } from '../main/ets/state/ActionFeedback.ts';
import { friendlyServiceErrorWords, friendlyToastErrorWords } from '../main/ets/state/ErrorWords.ts';
// Computer settings pages distinguish a load failure, an older computer that does not know the
// method (by protocol error code), and a genuinely empty list, keep previously loaded data on
// refresh failure, and offer Retry to recover.

import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { tabComputers } from '../main/ets/yuyu/parity/YuyuComputersModel.ts';
import { all, controls, load, mountedComponents, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as artifactsProtocol from '../main/ets/state/ArtifactsProtocol.ts';
import { HostRequestNotStarted, HostSessions, isUnsentHostRequest } from '../main/ets/state/HostSessions.ts';
import * as mobileDeviceProblems from '../main/ets/state/MobileDeviceProblems.ts';
import * as mobileDeviceProtocol from '../main/ets/state/MobileDeviceProtocol.ts';
import * as providerEdits from '../main/ets/state/ProviderEdits.ts';
import * as providersProtocol from '../main/ets/state/ProvidersProtocol.ts';
import * as sshVaultEdits from '../main/ets/state/SshVaultEdits.ts';
import * as sshVaultProtocol from '../main/ets/state/SshVaultProtocol.ts';
import * as marketText from '../main/ets/yuyu/YuyuMarketText.ts';
import * as serverCopy from '../main/ets/yuyu/YuyuServerCopy.ts';
import { subscriptionExpiryTitle } from '../main/ets/yuyu/YuyuSoundText.ts';
import * as sshText from '../main/ets/yuyu/YuyuSshText.ts';
import { computerWaitingCount } from '../main/ets/yuyu/YuyuWaitingText.ts';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';
import { openApp } from './app-store.mjs';

const REASON = 'The disk is full';
const settled = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };

const unhandled = [];
process.on('unhandledRejection', (error) => unhandled.push(error?.message ?? String(error)));
afterEach(async () => {
  await settled();
  assert.deepEqual(unhandled.splice(0), []);
});

const parts = {
  formatAppActionFailure, runSheetSubmit, friendlyServiceErrorWords, friendlyToastErrorWords,
  tabComputers,
  SUBSCRIPTION_DATES: false, subscriptionExpiryTitle,
  HostRequestNotStarted, isUnsentHostRequest,
  ...kit,
  ...serverCopy, ...marketText,
  ...artifactsProtocol,
  ...mobileDeviceProblems,
  ...mobileDeviceProtocol,
  ...providerEdits,
  ...providersProtocol,
  ...sshVaultEdits,
  ...sshVaultProtocol,
  ...sshText,
  computerWaitingCount,
  yuyuUiCopy,
  scaledFont: (size) => size,
  LengthMetrics: { vp: n => n },
  setTimeout: () => 0,
  clearTimeout() {},
  AppStorage: { setOrCreate: () => {}, get: () => undefined },
  pasteboard: { getSystemPasteboard: () => ({ setData: async () => {} }), createData: () => ({}) },
};
Object.assign(parts, load('theme/HostAdminStrings.ets', parts));
Object.assign(parts, load('theme/ArtifactStrings.ets', parts));
Object.assign(parts, load('theme/TerminalDevicesStrings.ets', parts));
Object.assign(parts, load('theme/ProvidersThemesStrings.ets', parts));
const { showAppToast, toastFailure } = load('components/ToastOverlay.ets', parts);
Object.assign(parts, { showAppToast, toastFailure });
Object.assign(parts, load('components/HostSwitch.ets', parts));

const { HostPluginsSettingsPage } = load('pages/HostPluginsSettingsPage.ets', parts);
const { HostArtifactsPermissionsPage } = load('pages/HostArtifactsPermissionsPage.ets', parts);
const { HostDevicesSettingsPage } = load('pages/HostDevicesSettingsPage.ets', parts);
const { HostNotificationsSettingsPage } = load('pages/HostNotificationsSettingsPage.ets', parts);
const { HostSharingSettingsPage } = load('pages/HostSharingSettingsPage.ets', parts);
Object.assign(parts, load('state/SshConfigImport.ets', parts));
Object.assign(parts, load('components/SshConfigImportSheet.ets', parts));
const { SshServersPage } = load('pages/SshServersPage.ets', parts);
Object.assign(parts, load('components/ProviderAgents.ets', parts));
const { ModelProvidersPage } = load('pages/ModelProvidersPage.ets', parts);

const PLUGIN = {
  id: 'p1',
  source: { kind: 'kettu', id: 'l1' },
  enabled: true,
  secretsSet: [],
  values: {},
  contents: {
    name: 'Linear',
    title: 'Linear',
    description: 'Linear plugin',
    version: '1.1.0',
    permissions: [],
    settings: [],
  },
};

const CONSENT = {
  artifactId: 'art-1',
  title: 'Budget Sheet',
  project: '/work/app',
  capabilities: ['files'],
};

const NOTIF_STATE = {
  signedIn: true,
  choices: {
    permission: true,
    turnEnded: true,
    errors: true,
    routines: false,
    tasks: false,
    planLimits: false,
    updates: false,
    device: false,
    onlyAway: false,
    showDetails: true,
    muted: [],
  },
};

const SHARING_STATE = {
  kettu: { account: { email: 'a@example.com' } },
  cloudflare: null,
  published: [],
};

const SSH_VAULT = {
  enabled: true,
  servers: [
    {
      id: 'srv-1',
      alias: 'prod-box',
      host: '10.0.0.8',
      port: 22,
      username: 'root',
      tier: 'standard',
      archived: false,
    },
  ],
  credentials: [],
  mismatchServerIds: [],
};

const PROVIDER = {
  id: 'prov-1',
  name: 'OpenRouter',
  category: 'compatible',
  enabled: true,
  endpoints: { openai: 'https://openrouter.ai/api/v1' },
  models: [{ id: 'm1', name: 'Model One', enabled: true }],
};

function paired(handlers = {}, { online = true, subscriptionDates = false } = {}) {
  const { store } = openApp(new Map(), {
    SUBSCRIPTION_DATES: subscriptionDates,
    rpcFailureWords: serverCopy.rpcFailureWords,
    ...artifactsProtocol,
    ...mobileDeviceProtocol,
  });
  let connected = online;
  const setOnline = (next) => {
    connected = next;
    store.hosts = [{
      id: 'h1',
      name: 'Studio Mac',
      platform: 'macos',
      connection: next ? 'direct' : 'offline',
      signal: next ? 'connected' : 'offline',
    }];
    if (typeof store.notifyHostConnectionChanged === 'function') {
      store.notifyHostConnectionChanged('h1');
    }
  };
  setOnline(online);
  const mac = { store, asked: [], handlers: { ...handlers }, setOnline };
  const client = new HostSessions('h1', 'Studio Mac', async (raw) => {
    const { id, method, params } = JSON.parse(raw);
    mac.asked.push(method);
    const reply = (rest) => client.receive(JSON.parse(JSON.stringify({ id, ...rest })));
    const handler = mac.handlers[method];
    if (handler === undefined) {
      return reply({ type: 'error', error: { code: 'unknown_method', message: `Unknown method "${method}"` } });
    }
    const outcome = typeof handler === 'function' ? await handler(params) : handler;
    if (outcome && outcome.__error !== undefined) {
      return reply({ type: 'error', error: outcome.__error });
    }
    return reply({ type: 'response', result: outcome });
  }, (changed) => store.receiveUpdate('h1', changed));
  store.clients.set('h1', client);
  store.hostOnline = () => connected;
  store.isHostConnected = () => connected;
  store.retainDeviceListWatch = () => {};
  store.releaseDeviceListWatch = () => {};
  return mac;
}

const rpcError = (code, message) => ({ __error: { code, message } });

async function openPage(Component, mac, language = 'en') {
  const page = open(Component, {
    store: mac.store,
    hostId: 'h1',
    palette: {},
    strings: { language },
    language,
    lang: language,
  });
  await settled();
  return page;
}

async function press(page, label) {
  const found = controls(page).find((c) => c.label === label);
  assert.ok(found, `expected button "${label}" among: ${controls(page).map((c) => c.label).join(' | ')}`);
  found.press();
  await settled();
}

// ---------------------------------------------------------------------------
// HostPluginsSettingsPage (#1232)
// ---------------------------------------------------------------------------

test('HostPluginsSettingsPage shows failure title, reason, and Retry (not empty) and loads on retry', async () => {
  for (const lang of ['en', 'zh-CN']) {
    const admin = parts.hostAdminStrings(lang);
    const title = serverCopy.hostSettingsLoadFailedTitle('plugins', lang);
    const mac = paired({ 'plugins.list': rpcError('internal', REASON) });
    const page = await openPage(HostPluginsSettingsPage, mac, lang);
    const failedText = textOn(page);
    assert.ok(failedText.includes(title), `[${lang}] expected title "${title}" in: ${failedText}`);
    assert.ok(failedText.includes(REASON), `[${lang}] expected reason in: ${failedText}`);
    assert.ok(!failedText.includes(admin.pluginsEmpty), `[${lang}] must not show pluginsEmpty on error: ${failedText}`);
    assert.ok(!failedText.includes(admin.olderHostNotice), `[${lang}] must not blame older host on internal error: ${failedText}`);

    mac.handlers['plugins.list'] = [PLUGIN];
    await press(page, admin.retry);
    const recovered = textOn(page);
    assert.ok(recovered.includes('Linear'), `[${lang}] expected plugin after retry: ${recovered}`);
    assert.ok(!recovered.includes(REASON), `[${lang}] error should clear after retry: ${recovered}`);
    assert.ok(!recovered.includes(title), `[${lang}] error title should clear after retry: ${recovered}`);
  }
});

test('HostPluginsSettingsPage keeps previously loaded plugins when a later refresh fails', async () => {
  const admin = parts.hostAdminStrings('zh-CN');
  const title = serverCopy.hostSettingsLoadFailedTitle('plugins', 'zh-CN');
  const mac = paired({ 'plugins.list': [PLUGIN] });
  await mac.store.refreshHostPlugins('h1');

  mac.handlers['plugins.list'] = rpcError('transport', 'transport');
  const page = await openPage(HostPluginsSettingsPage, mac, 'zh-CN');
  const shown = textOn(page);
  assert.ok(shown.includes('Linear'), `previously loaded plugin must remain visible: ${shown}`);
  assert.ok(shown.includes(title), `failure title must be shown: ${shown}`);
  assert.ok(shown.includes('Studio Mac'), `localized transport reason must mention computer: ${shown}`);
  assert.ok(!shown.includes(admin.pluginsEmpty), `must not show empty notice: ${shown}`);
  assert.ok(controls(page).some((c) => c.label === admin.retry), 'must offer Retry button');
});

test('HostPluginsSettingsPage distinguishes older-host error codes from empty list and error text', async () => {
  for (const code of ['unknown_method', 'method_not_found']) {
    for (const lang of ['en', 'zh-CN']) {
      const admin = parts.hostAdminStrings(lang);
      const mac = paired({ 'plugins.list': rpcError(code, 'Unknown method "plugins.list"') });
      const page = await openPage(HostPluginsSettingsPage, mac, lang);
      const shown = textOn(page);
      assert.ok(shown.includes(admin.olderHostNotice), `[${lang}/${code}] expected olderHostNotice in: ${shown}`);
      assert.ok(!shown.includes(admin.pluginsEmpty), `[${lang}/${code}] must not show pluginsEmpty: ${shown}`);
      assert.ok(!controls(page).some((c) => c.label === admin.retry), `[${lang}/${code}] older host notice should not show Retry`);
    }
  }

  // Must rely on protocol error code, NOT message text.
  const admin = parts.hostAdminStrings('en');
  const mac = paired({ 'plugins.list': rpcError('internal', 'Unknown method inside proxy') });
  const page = await openPage(HostPluginsSettingsPage, mac, 'en');
  const shown = textOn(page);
  assert.ok(shown.includes('Unknown method inside proxy'), `should show actual failure message: ${shown}`);
  assert.ok(!shown.includes(admin.olderHostNotice), `must not guess older host from error text: ${shown}`);
  assert.ok(!shown.includes(admin.pluginsEmpty), `must not show pluginsEmpty: ${shown}`);
  assert.ok(controls(page).some((c) => c.label === admin.retry), 'should offer Retry for non-unknown_method errors');
});

test('HostPluginsSettingsPage shows pluginsEmpty only when the host really returns an empty list', async () => {
  for (const lang of ['en', 'zh-CN']) {
    const admin = parts.hostAdminStrings(lang);
    const mac = paired({ 'plugins.list': [] });
    const page = await openPage(HostPluginsSettingsPage, mac, lang);
    const shown = textOn(page);
    assert.ok(shown.includes(admin.pluginsEmpty), `[${lang}] expected pluginsEmpty in: ${shown}`);
    assert.ok(!shown.includes(admin.olderHostNotice), `[${lang}] must not show olderHostNotice: ${shown}`);
  }
});

// ---------------------------------------------------------------------------
// Sibling host settings pages with the same pattern
// ---------------------------------------------------------------------------

test('HostArtifactsPermissionsPage shows error + Retry, keeps prior list, handles older host and empty', async () => {
  const admin = parts.hostAdminStrings('en');
  const art = parts.artifactCopy('en');
  const title = serverCopy.hostSettingsLoadFailedTitle('pagePermissions', 'en');

  const mac = paired({ 'artifacts.consents': rpcError('internal', REASON) });
  const page = await openPage(HostArtifactsPermissionsPage, mac, 'en');
  assert.ok(textOn(page).includes(title), textOn(page));
  assert.ok(textOn(page).includes(REASON), textOn(page));
  assert.ok(!textOn(page).includes(art.noPagePermissions), textOn(page));

  mac.handlers['artifacts.consents'] = [CONSENT];
  await press(page, admin.retry);
  assert.ok(textOn(page).includes('Budget Sheet'), textOn(page));
  assert.ok(!textOn(page).includes(REASON), textOn(page));

  mac.handlers['artifacts.consents'] = rpcError('internal', REASON);
  await page.reload();
  await settled();
  assert.ok(textOn(page).includes('Budget Sheet'), `prior consents must stay: ${textOn(page)}`);
  assert.ok(textOn(page).includes(REASON), textOn(page));
  assert.ok(controls(page).some((c) => c.label === admin.retry));

  const oldMac = paired({ 'artifacts.consents': rpcError('unknown_method', 'Unknown method') });
  const oldPage = await openPage(HostArtifactsPermissionsPage, oldMac, 'en');
  assert.ok(textOn(oldPage).includes(admin.olderHostNotice), textOn(oldPage));
  assert.ok(!textOn(oldPage).includes(art.noPagePermissions), textOn(oldPage));

  const emptyMac = paired({ 'artifacts.consents': [] });
  const emptyPage = await openPage(HostArtifactsPermissionsPage, emptyMac, 'en');
  assert.ok(textOn(emptyPage).includes(art.noPagePermissions), textOn(emptyPage));
});

test('HostDevicesSettingsPage shows error + Retry, keeps prior list, handles older host and empty', async () => {
  const admin = parts.hostAdminStrings('en');
  const dev = parts.terminalDevicesCopy('en');
  const title = serverCopy.hostSettingsLoadFailedTitle('allowedDevices', 'en');

  const mac = paired({
    'devices.allowed': rpcError('internal', REASON),
    'devices.list': [],
    'devices.environment': { problems: [] },
  });
  const page = await openPage(HostDevicesSettingsPage, mac, 'en');
  assert.ok(textOn(page).includes(title), textOn(page));
  assert.ok(textOn(page).includes(REASON), textOn(page));
  assert.ok(!textOn(page).includes(dev.noAllowedDevices), textOn(page));

  mac.handlers['devices.allowed'] = { deviceIds: ['dev-1'] };
  mac.handlers['devices.list'] = [{ id: 'dev-1', name: 'Pixel 9', platform: 'android', kind: 'emulator', state: 'booted' }];
  await press(page, admin.retry);
  assert.ok(textOn(page).includes('Pixel 9'), textOn(page));
  assert.ok(!textOn(page).includes(REASON), textOn(page));

  mac.handlers['devices.allowed'] = rpcError('internal', REASON);
  await page.reload();
  await settled();
  assert.ok(textOn(page).includes('Pixel 9'), `prior device must stay: ${textOn(page)}`);
  assert.ok(textOn(page).includes(REASON), textOn(page));
  assert.ok(controls(page).some((c) => c.label === admin.retry));

  const oldMac = paired({
    'devices.allowed': rpcError('unknown_method', 'Unknown method'),
    'devices.list': rpcError('unknown_method', 'Unknown method'),
    'devices.environment': rpcError('unknown_method', 'Unknown method'),
  });
  const oldPage = await openPage(HostDevicesSettingsPage, oldMac, 'en');
  assert.ok(textOn(oldPage).includes(admin.olderHostNotice), textOn(oldPage));
  assert.ok(!textOn(oldPage).includes(dev.noAllowedDevices), textOn(oldPage));

  const emptyMac = paired({
    'devices.allowed': { deviceIds: [] },
    'devices.list': [],
    'devices.environment': { problems: [] },
  });
  const emptyPage = await openPage(HostDevicesSettingsPage, emptyMac, 'en');
  assert.ok(textOn(emptyPage).includes(dev.noAllowedDevices), textOn(emptyPage));
});

test('HostNotificationsSettingsPage shows error + Retry instead of olderHostNotice on general failure', async () => {
  const admin = parts.hostAdminStrings('en');
  const title = serverCopy.hostSettingsLoadFailedTitle('notifications', 'en');

  const mac = paired({ 'notifications.get': rpcError('internal', REASON) });
  const page = await openPage(HostNotificationsSettingsPage, mac, 'en');
  assert.ok(textOn(page).includes(title), textOn(page));
  assert.ok(textOn(page).includes(REASON), textOn(page));
  assert.ok(!textOn(page).includes(admin.olderHostNotice), textOn(page));

  mac.handlers['notifications.get'] = NOTIF_STATE;
  await press(page, admin.retry);
  assert.ok(textOn(page).includes(admin.notificationsEventsSection), textOn(page));
  assert.ok(!textOn(page).includes(REASON), textOn(page));

  mac.handlers['notifications.get'] = rpcError('internal', REASON);
  const page2 = await openPage(HostNotificationsSettingsPage, mac, 'en');
  assert.ok(textOn(page2).includes(admin.notificationsEventsSection), textOn(page2));
  assert.ok(textOn(page2).includes(REASON), textOn(page2));
  assert.ok(controls(page2).some((c) => c.label === admin.retry));

  const oldMac = paired({ 'notifications.get': rpcError('unknown_method', 'Unknown method') });
  const oldPage = await openPage(HostNotificationsSettingsPage, oldMac, 'en');
  assert.ok(textOn(oldPage).includes(admin.olderHostNotice), textOn(oldPage));
});

test('HostSharingSettingsPage does not blame older host on blank general failure and offers Retry', async () => {
  const admin = parts.hostAdminStrings('en');
  const title = serverCopy.hostSettingsLoadFailedTitle('sharing', 'en');

  const mac = paired({ 'sharing.status': rpcError('internal', '') });
  const page = await openPage(HostSharingSettingsPage, mac, 'en');
  assert.ok(textOn(page).includes(title), textOn(page));
  assert.ok(!textOn(page).includes(admin.olderHostNotice), `must not blame older host: ${textOn(page)}`);

  mac.handlers['sharing.status'] = SHARING_STATE;
  await press(page, admin.retry);
  assert.ok(textOn(page).includes('a@example.com'), textOn(page));

  const oldMac = paired({ 'sharing.status': rpcError('unknown_method', 'Unknown method') });
  const oldPage = await openPage(HostSharingSettingsPage, oldMac, 'en');
  assert.ok(textOn(oldPage).includes(admin.olderHostNotice), textOn(oldPage));
});

test('SshServersPage shows error + Retry instead of empty list, keeps prior list, handles older host', async () => {
  const admin = parts.hostAdminStrings('en');
  const pt = parts.providersThemesStrings('en');
  const title = serverCopy.hostSettingsLoadFailedTitle('sshServers', 'en');

  const mac = paired({ 'sshVault.get': rpcError('internal', REASON) });
  const page = await openPage(SshServersPage, mac, 'en');
  const firstFailText = textOn(page);
  assert.ok(firstFailText.includes(title), firstFailText);
  assert.ok(firstFailText.includes(REASON), firstFailText);
  assert.ok(!firstFailText.includes(pt.sshEmptyServers), firstFailText);
  assert.equal(all(page, 'Toggle').length, 0, 'first load failure must not render master toggle');
  assert.ok(!firstFailText.includes(pt.sshEnableTitle), firstFailText);
  assert.ok(!firstFailText.includes(pt.sshCredentialsRow), firstFailText);
  assert.ok(!firstFailText.includes(pt.sshAuditRow), firstFailText);
  assert.ok(!controls(page).some((c) => c.label.includes(pt.add)), 'first load failure must hide Add button');

  mac.handlers['sshVault.get'] = SSH_VAULT;
  mac.handlers['sshVault.leases'] = [];
  mac.handlers['sshVault.forwards'] = [];
  await press(page, admin.retry);
  assert.ok(textOn(page).includes('prod-box'), textOn(page));
  assert.ok(!textOn(page).includes(REASON), textOn(page));
  assert.equal(all(page, 'Toggle').length, 1, 'loaded vault should render master toggle');
  assert.ok(controls(page).some((c) => c.label.includes(pt.add)), 'loaded vault should show Add button');

  // Refresh failure keeps previously loaded vault (including toggle and servers) alongside error and Retry.
  mac.handlers['sshVault.get'] = rpcError('internal', REASON);
  await page.reloadAll();
  await settled();
  assert.ok(textOn(page).includes('prod-box'), `prior server must stay: ${textOn(page)}`);
  assert.equal(all(page, 'Toggle').length, 1, 'prior vault master toggle must stay on refresh failure');
  assert.ok(textOn(page).includes(REASON), textOn(page));
  assert.ok(controls(page).some((c) => c.label === admin.retry));

  const oldMac = paired({ 'sshVault.get': rpcError('unknown_method', 'Unknown method') });
  const oldPage = await openPage(SshServersPage, oldMac, 'en');
  const oldText = textOn(oldPage);
  assert.ok(oldText.includes(admin.olderHostNotice), oldText);
  assert.ok(!oldText.includes(pt.sshEmptyServers), oldText);
  assert.equal(all(oldPage, 'Toggle').length, 0, 'older host must not render master toggle');
  assert.ok(!oldText.includes(pt.sshCredentialsRow), oldText);
  assert.ok(!oldText.includes(pt.sshAuditRow), oldText);
  assert.ok(!controls(oldPage).some((c) => c.label.includes(pt.add)), 'older host must hide Add button');

  const emptyMac = paired({
    'sshVault.get': { enabled: true, servers: [], credentials: [], mismatchServerIds: [] },
    'sshVault.leases': [],
    'sshVault.forwards': [],
  });
  const emptyPage = await openPage(SshServersPage, emptyMac, 'en');
  assert.ok(textOn(emptyPage).includes(pt.sshEmptyServers), textOn(emptyPage));
});

const SSH_WEB = {
  alias: 'web', username: 'user', host: 'web.example', port: 2222, jumpAlias: 'gateway',
  source: 'ssh_config', configFile: 'config.d/web', future: { extra: true },
};

const SSH_DB = { ...SSH_VAULT.servers[0], id: 'db', alias: 'db', host: 'db.example', groups: [], note: '' };
const SSH_LOGIN = { id: 'login', name: 'Build', authType: 'managed_password', updatedAt: 123 };
const SSH_LIST = { ...SSH_VAULT, servers: [...SSH_VAULT.servers, SSH_DB], credentials: [SSH_LOGIN] };

test('SSH tier filters can grow to fit Production at large text sizes', async () => {
  const page = await openPage(SshServersPage, paired({ 'sshVault.get': SSH_LIST }));
  page.textScaleIndex = 5;
  const filters = all(page, 'Button').filter(b => b.borderRadius?.[0] === 999 && b.border);
  assert.equal(filters.length, 3);
  for (const filter of filters) {
    assert.equal(filter.layoutWeight, undefined);
    assert.equal(filter.height, undefined);
    assert.ok(filter.constraintSize[0].minHeight >= 32);
  }
  await press(page, 'Production');
  assert.equal(page.tierFilter, 'production');
});

const SSH_ADDED = { ...SSH_DB, id: 'app', alias: 'app', host: 'app.example' };

function startServer(page) {
  page.openAddServer();
  page.srvHost = SSH_ADDED.host;
}

test('a locked memory switch is retryable without checking a receipt', async () => {
  const { store, asked } = paired();
  const client = store.clients.get('h1');
  client.isAppLocked = () => true;
  await assert.rejects(store.setMemoryEnabled('h1', true), /Unlock the app|请先解锁应用/);
  assert.equal(store.hostSwitchStatus('h1', 'memory'), '');
  assert.deepEqual(asked, []);
});

test('SSH keeps a server edit ready to save again after an app lock', async () => {
  const mac = paired({ 'sshVault.get': SSH_LIST, 'sshVault.upsertServer': SSH_ADDED });
  const page = await openPage(SshServersPage, mac);
  const client = mac.store.clients.get('h1');
  startServer(page);
  client.isAppLocked = () => true;
  await page.saveServer();
  assert.equal(mac.asked.includes('sshVault.upsertServer'), false);
  assert.equal(page.srvHost, SSH_ADDED.host);
  assert.equal(page.canSave(), true);
  assert.match(textOn(page), /not sent/i);
  client.isAppLocked = () => false;
  await page.saveServer();
  assert.equal(mac.asked.filter(method => method === 'sshVault.upsertServer').length, 1);
  assert.equal(page.viewMode, 'main');
});

test('SSH retains the import selection when the app locks before submission', async () => {
  const { mac, page } = await chooseSshServer();
  const client = mac.store.clients.get('h1');
  const selected = [...page.importer.selected];
  client.isAppLocked = () => true;
  await press(page, 'Import 1');
  assert.equal(mac.asked.includes('sshVault.importServers'), false);
  assert.equal(page.importer.uncertain, false);
  assert.deepEqual(page.importer.selected, selected);
  assert.match(textOn(page), /Import request was not sent/);
});

test('SSH server edits clear the saved credential when None is selected', async () => {
  let record = { ...SSH_DB, credentialId: SSH_LOGIN.id };
  const mac = paired({
    'sshVault.get': () => ({ ...SSH_LIST, servers: [record] }),
    'sshVault.upsertServer': ({ input }) => {
      if (input.credentialId !== undefined) record.credentialId = input.credentialId || undefined;
      return record;
    },
  });
  const page = await openPage(SshServersPage, mac);
  page.openServerDetail(page.activeServers()[0]);
  assert.equal(page.srvCredentialId, SSH_LOGIN.id);
  await press(page, parts.providersThemesStrings('en').sshNoCredential);
  await page.saveServer();
  assert.equal(page.activeServers()[0].credentialId, undefined);
});

test('SSH server edits keep every group and only replace the first group when requested', async () => {
  const groups = ['team', 'prod', 'east'];
  let record = { ...SSH_DB, groups };
  const mac = paired({
    'sshVault.get': () => ({ ...SSH_VAULT, servers: [record] }),
    'sshVault.upsertServer': ({ input }) => {
      record = { ...record, ...input, groups: input.groups ?? [] };
      return record;
    },
  });
  const page = await openPage(SshServersPage, mac);
  for (const [field, value] of [['srvUsername', 'admin'], ['srvNote', 'updated'], ['srvGroup', 'new']]) {
    page.openServerDetail(page.activeServers()[0]);
    page[field] = value;
    await page.saveServer();
    const expected = field === 'srvGroup' ? ['new', 'prod', 'east'] : groups;
    assert.deepEqual(record.groups, expected);
    assert.equal('group' in record, false);
    assert.deepEqual(page.activeServers()[0].groups, expected);
  }
});

function startLogin(page, name = 'Deploy') {
  page.viewMode = 'credentials';
  page.openAddCredential();
  page.credAuthType = 'password';
  page.credLabel = name;
  page.credSecret = 'synthetic-input';
}

test('SSH reconnect checks a pending new login before another save and edits only its new id', async () => {
  const ids = [];
  const write = Promise.withResolvers();
  const read = Promise.withResolvers();
  const added = { ...SSH_LOGIN, id: 'new' };
  const mac = paired({ 'sshVault.get': SSH_LIST, 'sshVault.upsertCredential': ({ input }) => {
    ids.push(input.id);
    return ids.length === 1 ? write.promise : added;
  } });
  const page = await openPage(SshServersPage, mac);
  startLogin(page, SSH_LOGIN.name);
  const before = page.saveCredential();
  await settled();
  mac.setOnline(false);
  mac.handlers['sshVault.get'] = () => read.promise;
  mac.setOnline(true);
  const duplicate = page.saveCredential();
  await settled();
  const warning = textOn(page).match(/refresh/i) !== null;
  const retained = page.credSheetOpen && page.credSecret.length > 0;
  write.resolve(added);
  read.resolve({ ...SSH_LIST, credentials: [SSH_LOGIN, added] });
  await Promise.all([before, duplicate]);
  await settled();
  assert.deepEqual(ids, [undefined]);
  assert.ok(retained && warning);
  assert.equal(page.editingCredId, added.id);
  assert.equal(page.credSheetOpen, true);
  await page.saveCredential();
  assert.deepEqual(ids, [undefined, added.id]);
});

test('SSH an uncertain server save waits for a fresh list, including after a failed refresh', async () => {
  const ids = [];
  const mac = paired({ 'sshVault.get': SSH_LIST, 'sshVault.upsertServer': ({ input }) => {
    ids.push(input.id);
    return ids.length === 1 ? null : SSH_ADDED;
  } });
  const page = await openPage(SshServersPage, mac);
  startServer(page);
  page.srvAlias = SSH_ADDED.alias;
  const stale = Promise.withResolvers();
  mac.handlers['sshVault.get'] = () => stale.promise;
  const earlier = page.reloadAll();
  await page.saveServer();
  stale.resolve(SSH_LIST);
  await earlier;
  await page.saveServer();
  assert.deepEqual(ids, [undefined]);
  mac.handlers['sshVault.get'] = { servers: [] };
  await press(page, 'Refresh');
  assert.equal(page.viewMode, 'server');
  await page.saveServer();
  assert.deepEqual(ids, [undefined]);
  mac.handlers['sshVault.get'] = { ...SSH_LIST, servers: [...SSH_LIST.servers, SSH_ADDED] };
  await press(page, 'Refresh');
  assert.equal(page.editingServerId, SSH_ADDED.id);
  await page.saveServer();
  assert.deepEqual(ids, [undefined, SSH_ADDED.id]);
});

test('SSH a lost login reply permits another create only if a fresh list has no match', async () => {
  const mac = paired({ 'sshVault.get': SSH_LIST, 'sshVault.upsertCredential': rpcError('timeout', 'timeout') });
  const page = await openPage(SshServersPage, mac);
  startLogin(page);
  const saves = () => mac.asked.filter(m => m === 'sshVault.upsertCredential').length;
  await page.saveCredential();
  await page.saveCredential();
  assert.equal(saves(), 1);
  await press(page, 'Refresh');
  assert.equal(page.editingCredId, '');
  assert.equal(saves(), 1);
  await page.saveCredential();
  assert.equal(saves(), 2);
});

for (const [code, en, zh] of [
  ['invalid_params', /declined|rejected/i, /拒绝/],
  ['unknown_method', /doesn.t support/i, /不支持/],
  ['timeout', /confirm.*refresh/i, /确认.*刷新/],
]) {
  test(`SSH both editors explain ${code} inline without repeating the host message`, async () => {
    const marker = 'private host detail';
    const failure = rpcError(code, marker);
    const mac = paired({ 'sshVault.get': SSH_LIST, 'sshVault.upsertCredential': failure, 'sshVault.upsertServer': failure });
    const page = await openPage(SshServersPage, mac);
    const notices = [];
    mac.store.showToast = message => notices.push(message);
    for (const kind of ['credential', 'server']) {
      page.lang = 'en';
      if (kind === 'credential') {
        startLogin(page);
        await page.saveCredential();
        assert.equal(page.credSheetOpen, true);
      } else {
        startServer(page);
        await page.saveServer();
        assert.equal(page.viewMode, 'server');
      }
      assert.ok(textOn(page).match(en), code);
      assert.ok(!textOn(page).includes(marker) && !notices.some(s => s.includes(marker)));
      page.lang = 'zh-CN';
      assert.ok(textOn(page).match(zh), code);
      if (kind === 'credential') await dismissLogin(page);
    }
  });
}

async function dismissLogin(page) {
  const options = sshSheetOptions(page);
  options.onWillDisappear?.();
  page.credSheetOpen = false;
  options.onDisappear?.();
  await settled();
}

test('SSH dismiss and page exit both erase credential inputs', async () => {
  const page = await openPage(SshServersPage, paired({ 'sshVault.get': SSH_LIST }));
  for (const exit of [false, true]) {
    startLogin(page);
    page.credAuthType = 'key';
    page.credPassphrase = 'synthetic-phrase';
    if (exit) page.aboutToDisappear();
    else await dismissLogin(page);
    assert.ok(page.credSecret.length === 0 && page.credPassphrase.length === 0);
  }
});

for (const kind of ['server', 'password', 'key', 'agent']) {
  test(`SSH freezes the ${kind} form until a failed save releases the original fields`, async () => {
    const answer = Promise.withResolvers();
    const mac = paired({ 'sshVault.get': SSH_LIST,
      'sshVault.upsertCredential': () => answer.promise, 'sshVault.upsertServer': () => answer.promise });
    const page = await openPage(SshServersPage, mac);
    const server = kind === 'server';
    if (server) {
      page.openServerDetail(page.activeServers()[1]);
      page.srvNote = 'Initial note';
    } else {
      startLogin(page);
      page.credAuthType = kind;
      if (kind === 'key') page.credPassphrase = 'synthetic-phrase';
      if (kind === 'agent') page.credSecret = '';
    }
    const fields = () => server
      ? [page.srvAlias, page.srvName, page.srvHost, page.srvPort, page.srvUsername, page.srvGroup, page.srvNote,
        page.srvTier, page.srvCredentialId, page.srvBySshConfig]
      : [page.credLabel, page.credAuthType, page.credAgentProvider, page.credSecret, page.credPassphrase];
    const original = fields();
    const inputs = () => [...all(page, 'TextInput'), ...all(page, 'TextArea')];
    const choices = server ? ['Production', 'Build', 'Delete'] : ['Password', 'Private key', 'SSH agent'];
    if (kind === 'agent') choices.push(...page.agentProviders().map(provider => page.agentLabel(provider)));
    const buttons = controls(page).filter(c => choices.includes(c.label));
    assert.equal(buttons.length, choices.length);
    const saving = server ? page.saveServer() : page.saveCredential();
    await settled();
    const pending = inputs();
    const clickable = controls(page).map(c => c.label);
    for (const input of pending) input.onChange[0]('late input');
    for (const button of buttons) button.press();
    answer.resolve(rpcError('invalid_params', REASON));
    await saving;
    assert.ok(pending.length > 0 && pending.every(input => input.enabled?.[0] === false));
    assert.ok(choices.every(label => !clickable.includes(label)));
    assert.equal(page.deleteServerConfirmOpen, false);
    assert.deepEqual(fields(), original);
    assert.ok(inputs().every(input => input.enabled?.[0] !== false));
    const enabled = controls(page).map(c => c.label);
    assert.ok(choices.every(label => enabled.includes(label)));
  });
}

for (const kind of ['credential', 'server']) {
  test(`SSH a late ${kind} save refreshes the list without closing the next editor`, async () => {
    const answer = Promise.withResolvers();
    const mac = paired({ 'sshVault.get': SSH_LIST,
      'sshVault.upsertCredential': () => answer.promise, 'sshVault.upsertServer': () => answer.promise });
    const page = await openPage(SshServersPage, mac);
    const added = { ...SSH_LOGIN, id: 'new', name: 'Deploy' };
    let saving;
    if (kind === 'credential') {
      startLogin(page);
      saving = page.saveCredential();
      await dismissLogin(page);
      startLogin(page, 'Second');
      page.credAuthType = 'key';
      page.credPassphrase = 'synthetic-phrase';
    } else {
      startServer(page);
      saving = page.saveServer();
      page.goBack();
      page.openServerDetail(page.activeServers()[1]);
    }
    mac.handlers['sshVault.get'] = { ...SSH_LIST, servers: [SSH_ADDED], credentials: [added] };
    answer.resolve(kind === 'credential' ? added : SSH_ADDED);
    await saving;
    if (kind === 'credential') {
      assert.equal(page.credSheetOpen, true);
      assert.equal(page.credLabel, 'Second');
      assert.ok(page.credSecret.length > 0 && page.credPassphrase.length > 0);
    } else {
      assert.equal(page.viewMode, 'server');
      assert.equal(page.editingServerId, SSH_DB.id);
    }
    assert.equal(page.activeCredentials()[0].id, added.id);
    assert.equal(page.activeServers()[0].id, SSH_ADDED.id);
  });
}

for (const action of ['add server', 'edit server', 'add credential']) {
  test(`SSH ${action} reads the complete list once after a single-item reply`, async () => {
    const mac = paired({ 'sshVault.get': SSH_LIST });
    const page = await openPage(SshServersPage, mac);
    const credential = action === 'add credential';
    const editing = action === 'edit server';
    const method = credential ? 'sshVault.upsertCredential' : 'sshVault.upsertServer';
    const saved = credential ? { ...SSH_LOGIN, id: 'second', name: 'Deploy', authType: 'ssh_agent' }
      : editing ? { ...SSH_DB, host: 'edited.example' } : SSH_ADDED;
    const servers = editing ? [SSH_LIST.servers[0], saved] : credential ? SSH_LIST.servers : [...SSH_LIST.servers, saved];
    const credentials = credential ? [SSH_LOGIN, saved] : [SSH_LOGIN];
    mac.handlers[method] = saved;
    mac.handlers['sshVault.get'] = { vault: { enabled: false, servers, credentials } };
    const before = mac.asked.length;
    if (credential) {
      page.viewMode = 'credentials';
      page.openAddCredential();
      page.credLabel = saved.name;
      page.credAuthType = 'agent';
      await page.saveCredential();
      assert.equal(page.credSheetOpen, false);
    } else {
      if (editing) page.openServerDetail(page.vault.servers[1]);
      else startServer(page);
      page.srvHost = saved.host;
      await page.saveServer();
      assert.equal(page.viewMode, 'main');
    }
    assert.deepEqual(mac.asked.slice(before), [method, 'sshVault.get']);
    assert.equal(page.vault.enabled, false);
    assert.deepEqual(page.activeServers().map(s => s.host), servers.map(s => s.host));
    assert.deepEqual(page.activeCredentials().map(c => c.label), credentials.map(c => c.name));
    assert.ok(textOn(page).includes(credential ? saved.name : saved.host));
  });
}

for (const [kind, result] of [['server', null], ['credential', SSH_DB]]) {
  test(`SSH keeps the editor and both lists when the ${kind} reply cannot confirm the save`, async () => {
    const method = kind === 'server' ? 'sshVault.upsertServer' : 'sshVault.upsertCredential';
    const mac = paired({ 'sshVault.get': SSH_LIST, [method]: result });
    const messages = [];
    mac.store.showToast = message => messages.push(message);
    const page = await openPage(SshServersPage, mac);
    const previous = page.vault;
    const before = mac.asked.length;
    if (kind === 'server') {
      startServer(page);
      await page.saveServer();
      assert.equal(page.viewMode, 'server');
    } else {
      page.openEditCredential(page.vault.credentials[0]);
      await page.saveCredential();
      assert.equal(page.credSheetOpen, true);
    }
    assert.equal(page.vault, previous);
    assert.deepEqual(mac.asked.slice(before), [method]);
    assert.match(messages.join(' '), /refresh/i);
    assert.doesNotMatch(messages.join(' '), /^Saved/i);
  });
}

for (const [reason, response] of [['timeout', rpcError('timeout', 'Timed out')], ['missing table', { servers: [] }]]) {
  test(`SSH confirmed save followed by ${reason} keeps the list and retries only the read`, async () => {
    const mac = paired({ 'sshVault.get': SSH_LIST, 'sshVault.upsertServer': SSH_ADDED, 'sshVault.upsertCredential': SSH_LOGIN });
    const page = await openPage(SshServersPage, mac);
    const previous = page.vault;
    mac.handlers['sshVault.get'] = response;
    const before = mac.asked.length;
    if (reason === 'timeout') {
      startServer(page);
      await page.saveServer();
      assert.equal(page.viewMode, 'main');
    } else {
      page.viewMode = 'credentials';
      page.openEditCredential(page.vault.credentials[0]);
      await page.saveCredential();
      assert.equal(page.credSheetOpen, false);
    }
    assert.equal(page.vault, previous);
    assert.equal(page.loading, false);
    assert.match(textOn(page), /Saved.*[Rr]efresh/);
    page.lang = 'zh-CN';
    assert.match(textOn(page), /已保存.*刷新/);
    mac.handlers['sshVault.get'] = { ...SSH_LIST, servers: [SSH_ADDED] };
    await press(page, parts.hostAdminStrings(page.lang).retry);
    assert.deepEqual(mac.asked.slice(before).filter(m => m.startsWith('sshVault.upsert')),
      [reason === 'timeout' ? 'sshVault.upsertServer' : 'sshVault.upsertCredential']);
    assert.equal(page.activeServers()[0].id, SSH_ADDED.id);
    assert.equal(page.loadFailure, null);
    assert.doesNotMatch(textOn(page), /已保存/);
  });
}

test('SSH file keys stay on the computer and renaming an agent keeps its socket and key filter', async () => {
  const agent = { ...SSH_LOGIN, authType: 'ssh_agent', agentProvider: 'custom',
    agentSocketPath: '/example/socket', agentPublicKey: 'example-filter' };
  const file = { ...SSH_LOGIN, id: 'file', authType: 'key_file' };
  const mac = paired({ 'sshVault.get': { ...SSH_LIST, credentials: [file, agent] } });
  const page = await openPage(SshServersPage, mac);
  page.viewMode = 'credentials';
  page.openEditCredential(page.vault.credentials[0]);
  assert.equal(page.credSheetOpen, false);
  page.openEditCredential(page.vault.credentials[1]);
  page.credLabel = 'Renamed';
  let preserved = false;
  mac.handlers['sshVault.upsertCredential'] = ({ input }) => {
    preserved = input.agentSocketPath === agent.agentSocketPath && input.agentPublicKey === agent.agentPublicKey;
    return { ...agent, name: 'Renamed' };
  };
  await page.saveCredential();
  assert.ok(preserved);
});

test('SSH a rejected credential write keeps the editor and never echoes raw host details', async () => {
  const marker = 'untrusted host detail';
  const mac = paired({ 'sshVault.get': SSH_LIST, 'sshVault.upsertCredential': rpcError('invalid', marker) });
  let safe = false;
  mac.store.showToast = message => { safe = message.length > 0 && !message.includes(marker); };
  const page = await openPage(SshServersPage, mac);
  page.openEditCredential(page.vault.credentials[0]);
  page.credSecret = 'synthetic-test-value';
  const before = mac.asked.length;
  await page.saveCredential();
  assert.ok(safe);
  assert.equal(page.credSheetOpen, true);
  assert.deepEqual(mac.asked.slice(before), ['sshVault.upsertCredential']);
});

for (const action of ['delete', 'import', 'toggle', 'trust']) {
  test(`SSH ${action} supersedes a refresh waiting for leases`, async () => {
    const { mac, page } = await chooseSshServer();
    const leases = Promise.withResolvers();
    mac.handlers['ssh.listLeases'] = () => leases.promise;
    const old = page.reloadAll();
    await settled();
    assert.equal(mac.asked.at(-1), 'ssh.listLeases');
    const changed = { ...SSH_LIST, enabled: false };
    if (action === 'import') {
      page.tierFilter = 'production';
      mac.handlers['sshVault.importServers'] = () => {
        mac.handlers['sshVault.get'] = { ...SSH_LIST, servers: [{ ...SSH_WEB, id: 'w' }] };
        return { imported: [SSH_WEB], skipped: [] };
      };
      await press(page, 'Import 1');
      assert.equal(page.tierFilter, 'all');
      assert.equal(page.activeServers()[0].id, 'w');
    } else if (action === 'delete') {
      mac.handlers['sshVault.deleteServers'] = { ...SSH_VAULT, servers: [] };
      page.openServerDetail(page.vault.servers[0]);
      await page.confirmDeleteServer();
      assert.equal(page.activeServers().length, 0);
    } else if (action === 'toggle') {
      mac.handlers['sshVault.setEnabled'] = changed;
      all(page, 'Toggle')[0].onChange[0](false);
      await settled();
      assert.equal(page.vault.enabled, false);
    } else {
      mac.handlers['sshVault.trustHostKeys'] = SSH_LIST;
      page.probeResults = [{ serverId: 'srv-1', status: 'unverified', receivedFingerprint: 'SHA256:example' }];
      await page.commitTrustKeys();
      assert.equal(page.activeServers().length, 2);
    }
    const applied = page.vault;
    const loading = page.loading;
    leases.resolve([]);
    await old;
    assert.equal(page.vault, applied);
    assert.equal(loading, false);
    assert.equal(page.loadFailure, null);
  });
}

test('SSH credential deletion asks by name, allows cancellation and waits for the result', async () => {
  for (const lang of ['en', 'zh-CN']) {
    const answer = Promise.withResolvers();
    const ids = [];
    const mac = paired({ 'sshVault.get': SSH_LIST, 'sshVault.deleteCredential': ({ id }) => {
      ids.push(id);
      return answer.promise;
    } });
    const page = await openPage(SshServersPage, mac, lang);
    page.viewMode = 'credentials';
    const dialogs = [];
    page.getUIContext = () => ({ showAlertDialog: dialog => dialogs.push(dialog) });
    const words = parts.providersThemesStrings(lang);
    await press(page, words.deleteLabel);
    assert.deepEqual(ids, []);
    assert.ok(dialogs[0].title.includes(SSH_LOGIN.name));
    assert.ok(dialogs[0].title.includes(words.deleteLabel));
    dialogs[0].primaryButton.action();
    dialogs[0].secondaryButton.action();
    await press(page, words.deleteLabel);
    assert.deepEqual(ids, []);
    dialogs[1].secondaryButton.action();
    dialogs[1].secondaryButton.action();
    await settled();
    assert.deepEqual(ids, [SSH_LOGIN.id]);
    assert.ok(!controls(page).some(c => c.label === words.deleteLabel));
    answer.resolve(rpcError('internal', REASON));
    await settled();
    await press(page, words.deleteLabel);
    assert.equal(dialogs.length, 3);
  }
});

test('SSH a changed credential or connection invalidates a pending deletion', async () => {
  const mac = paired({ 'sshVault.get': SSH_LIST });
  const page = await openPage(SshServersPage, mac);
  page.viewMode = 'credentials';
  let dialog;
  page.getUIContext = () => ({ showAlertDialog: value => { dialog = value; } });
  await press(page, 'Delete');
  mac.handlers['sshVault.get'] = { ...SSH_LIST, credentials: [{ ...SSH_LOGIN, updatedAt: 124 }] };
  await page.reloadAll();
  dialog.secondaryButton.action();
  await press(page, 'Delete');
  mac.setOnline(false);
  mac.setOnline(true);
  await settled();
  dialog.secondaryButton.action();
  await settled();
  assert.ok(!mac.asked.includes('sshVault.deleteCredential'));
});

test('SSH deleting the last login and server leaves an empty list despite an older read failing', async () => {
  const mac = paired({ 'sshVault.get': { ...SSH_VAULT, credentials: [SSH_LOGIN] },
    'sshVault.deleteServers': { ...SSH_VAULT, servers: [], credentials: [SSH_LOGIN] },
    'sshVault.deleteCredential': { ...SSH_VAULT, servers: [] } });
  const page = await openPage(SshServersPage, mac);
  page.openServerDetail(page.vault.servers[0]);
  await page.confirmDeleteServer();
  assert.equal(page.activeCredentials().length, 1);
  const read = Promise.withResolvers();
  mac.handlers['sshVault.get'] = () => read.promise;
  const old = page.reloadAll();
  await page.removeCredential(SSH_LOGIN.id);
  read.resolve(rpcError('internal', REASON));
  await old;
  assert.equal(page.loadFailure, null);
  assert.equal(page.loading, false);
  assert.equal(page.activeCredentials().length, 0);
  assert.ok(textOn(page).includes(parts.providersThemesStrings('en').sshEmptyServers));
});

test('SSH a delayed read after saving cannot undo a later deletion', async () => {
  const mac = paired({ 'sshVault.get': SSH_LIST, 'sshVault.upsertServer': SSH_ADDED,
    'sshVault.deleteServers': { ...SSH_LIST, servers: [SSH_ADDED] } });
  const page = await openPage(SshServersPage, mac);
  const read = Promise.withResolvers();
  mac.handlers['sshVault.get'] = () => read.promise;
  startServer(page);
  const save = page.saveServer();
  await settled();
  assert.equal(page.viewMode, 'main');
  assert.equal(mac.asked.at(-1), 'sshVault.get');
  page.openServerDetail(SSH_DB);
  await page.confirmDeleteServer();
  read.resolve(SSH_LIST);
  await save;
  assert.deepEqual(page.activeServers().map(s => s.id), [SSH_ADDED.id]);
  assert.equal(page.loading, false);
});

for (const action of ['reconnect', 'reopen', 'change host']) {
  test(`SSH ignores a late write reply after ${action}`, async () => {
    const answer = Promise.withResolvers();
    const mac = paired({ 'sshVault.get': SSH_LIST, 'sshVault.upsertServer': () => answer.promise });
    const page = await openPage(SshServersPage, mac);
    startServer(page);
    const save = page.saveServer();
    mac.handlers['sshVault.get'] = SSH_VAULT;
    if (action === 'reconnect') {
      mac.setOnline(false);
      mac.setOnline(true);
    } else if (action === 'reopen') {
      page.aboutToDisappear();
      page.aboutToAppear();
    } else {
      mac.store.clients.set('h2', mac.store.clients.get('h1'));
      page.hostId = 'h2';
      page.changeHost();
    }
    await settled();
    const count = mac.asked.length;
    answer.resolve(SSH_ADDED);
    await save;
    assert.equal(page.activeServers()[0]?.id, 'srv-1');
    assert.equal(mac.asked.length, count);
    assert.equal(page.savingServer, false);
  });
}

test('SSH import stays hidden on old computers and distinguishes timeouts, unreadable and empty configs', async () => {
  const title = 'Import from SSH config';
  const mac = paired({ 'sshVault.get': SSH_VAULT });
  const page = await openPage(SshServersPage, mac);
  assert.ok(!textOn(page).includes(title));
  mac.handlers['sshVault.discoverConfig'] = rpcError('timeout', 'Unknown method');
  await page.reloadAll();
  await settled();
  const beforeOpen = mac.asked.length;
  await press(page, title);
  assert.deepEqual(mac.asked.slice(beforeOpen), ['sshVault.discoverConfig']);
  mac.handlers['sshVault.discoverConfig'] = { state: 'failed', reason: 'denied' };
  await press(page, 'Retry');
  assert.match(textOn(page), /denied/);
  mac.handlers['sshVault.discoverConfig'] = { state: 'ok', candidates: [] };
  await press(page, 'Retry');
  assert.match(textOn(page), /No servers in/);
  page.lang = 'zh-CN';
  assert.match(textOn(page), /没有服务器/);
});

test('SSH imports a filtered selection unchanged once, closes and shows the updated vault', async () => {
  const answer = Promise.withResolvers();
  let sent;
  const mac = paired({
    'sshVault.get': { ...SSH_VAULT, enabled: false },
    'sshVault.discoverConfig': { state: 'ok', candidates: [
      SSH_WEB, { ...SSH_WEB, alias: 'old', alreadyAdded: true },
      { ...SSH_WEB, alias: 'repo', gitOnly: true }, { ...SSH_WEB, alias: 'other', jumpAlias: 'elsewhere' }],
      nonAsciiHosts: ['主机'] },
    'sshVault.importServers': params => { sent = params; return answer.promise; },
  });
  const page = await openPage(SshServersPage, mac, 'zh-CN');
  await press(page, '从 SSH 配置导入');
  for (const word of ['user@web.example:2222', 'gateway', '已添加', '只用来收发代码', '主机', '名字里有中文等字符，导不进来']) {
    assert.ok(textOn(page).includes(word), word);
  }
  assert.ok(!controls(page).some(c => c.label.startsWith('old ')));
  assert.ok(!textOn(page).includes(SSH_WEB.configFile));
  all(page, 'TextInput')[0].onChange[0]('gate');
  assert.ok(!textOn(page).includes('elsewhere'));
  await press(page, '全选');
  const submit = controls(page).find(c => c.label === '导入 1 台');
  assert.ok(submit, textOn(page));
  submit.press();
  submit.press();
  await settled();
  assert.deepEqual(sent, { candidates: [SSH_WEB] });
  assert.equal(mac.asked.filter(m => m === 'sshVault.importServers').length, 1);
  const added = { ...SSH_WEB, id: 'w', alias: 'new-web' };
  mac.handlers['sshVault.get'] = { ...SSH_VAULT, servers: [added] };
  answer.resolve({ imported: [added], skipped: [] });
  await settled();
  assert.equal(all(page, 'TextInput').length, 0);
  assert.match(textOn(page), /new-web/);
});

async function chooseSshServer() {
  const mac = paired({
    'sshVault.get': SSH_VAULT,
    'sshVault.discoverConfig': { state: 'ok', candidates: [SSH_WEB] },
  });
  const page = await openPage(SshServersPage, mac);
  await press(page, 'Import from SSH config');
  await press(page, 'Select all');
  return { mac, page };
}

function sshSheetOptions(page) {
  return all(page, 'Column').find(c => c.bindSheet?.[0]).bindSheet[2];
}

function startSshSwipe(page) {
  const options = sshSheetOptions(page);
  assert.equal(options.onWillDismiss, undefined);
  options.onWillDisappear?.();
  // A swipe writes back the binding and unmounts the sheet when the animation ends.
  return () => {
    page.importOpen = false;
    assert.equal(all(page, 'SshConfigImportSheet').length, 0);
  };
}

async function closeSshSheet(page) {
  const options = sshSheetOptions(page);
  await press(page, 'Close');
  assert.equal(page.importOpen, false);
  options.onWillDisappear?.();
}

test('SSH swipe cancels a check that answers before the sheet unmounts', async () => {
  const { mac, page } = await chooseSshServer();
  const check = Promise.withResolvers();
  mac.handlers['sshVault.get'] = () => check.promise;
  await press(page, 'Import 1');
  assert.equal(page.importer.phase, 'checking');
  const finishSwipe = startSshSwipe(page);
  check.resolve(SSH_VAULT);
  await settled();
  assert.equal(mac.asked.filter(m => m === 'sshVault.importServers').length, 0);
  finishSwipe();
});

test('SSH swipe preserves skips that arrive before the sheet unmounts', async () => {
  const { mac, page } = await chooseSshServer();
  const answer = Promise.withResolvers();
  mac.handlers['sshVault.importServers'] = () => answer.promise;
  await press(page, 'Import 1');
  assert.equal(page.importer.phase, 'sending');
  const finishSwipe = startSshSwipe(page);
  answer.resolve({ imported: [], skipped: ['web'] });
  await settled();
  assert.deepEqual(page.importer.skipped.map(row => row.alias), ['web']);
  finishSwipe();
  await press(page, 'Import from SSH config');
  assert.match(textOn(page), /Skipped servers.*web.*rejected/);
  assert.equal(mac.asked.filter(m => m === 'sshVault.importServers').length, 1);
});

test('SSH swipe keeps an uncertain outcome received during the exit animation', async () => {
  const { mac, page } = await chooseSshServer();
  const answer = Promise.withResolvers();
  mac.handlers['sshVault.importServers'] = () => answer.promise;
  await press(page, 'Import 1');
  assert.equal(page.importer.phase, 'sending');
  const finishSwipe = startSshSwipe(page);
  answer.resolve(rpcError('timeout', 'timeout'));
  await settled();
  assert.equal(page.importer.uncertain, true);
  finishSwipe();
  await press(page, 'Import from SSH config');
  assert.match(textOn(page), /The import may have gone through/);
  assert.equal(mac.asked.filter(m => m === 'sshVault.importServers').length, 1);
});

test('SSH Close cancels the check before the write even if the sheet is still disappearing', async () => {
  const { mac, page } = await chooseSshServer();
  const check = Promise.withResolvers();
  mac.handlers['sshVault.get'] = () => check.promise;
  await press(page, 'Import 1');
  assert.equal(page.importer.phase, 'checking');
  await closeSshSheet(page);
  check.resolve(SSH_VAULT);
  await settled();
  assert.ok(!mac.asked.includes('sshVault.importServers'));
});

test('SSH Close leaves a sent import running and the late reply updates the page', async () => {
  const { mac, page } = await chooseSshServer();
  const answer = Promise.withResolvers();
  mac.handlers['sshVault.importServers'] = () => answer.promise;
  await press(page, 'Import 1');
  assert.equal(page.importer.phase, 'sending');
  await closeSshSheet(page);
  assert.equal(all(page, 'SshConfigImportSheet').length, 0);
  const added = { ...SSH_WEB, id: 'new' };
  mac.handlers['sshVault.get'] = { ...SSH_VAULT, servers: [added] };
  answer.resolve({ imported: [added], skipped: [] });
  await settled();
  assert.match(textOn(page), /web.example/);
  await press(page, 'Import from SSH config');
  assert.equal(all(page, 'TextInput').length, 1);
});

test('SSH swipe and reopen show the same import, then show background skips once', async () => {
  const { mac, page } = await chooseSshServer();
  const answer = Promise.withResolvers();
  mac.handlers['sshVault.importServers'] = () => answer.promise;
  await press(page, 'Import 1');
  const finishSwipe = startSshSwipe(page);
  finishSwipe();
  const requests = mac.asked.length;
  await press(page, 'Import from SSH config');
  assert.match(textOn(page), /Importing/);
  assert.equal(mac.asked.length, requests);
  assert.ok(!controls(page).some(c => c.label === 'Import 1'));
  await closeSshSheet(page);
  answer.resolve({ imported: [], skipped: ['web'] });
  await settled();
  assert.equal(all(page, 'SshConfigImportSheet').length, 0);
  const beforeResults = mac.asked.length;
  await press(page, 'Import from SSH config');
  assert.deepEqual(mac.asked.slice(beforeResults), ['sshVault.discoverConfig']);
  assert.match(textOn(page), /Skipped servers.*web.*rejected/);
  await closeSshSheet(page);
  await press(page, 'Import from SSH config');
  assert.doesNotMatch(textOn(page), /Skipped servers/);
  assert.equal(all(page, 'TextInput').length, 1);
  assert.equal(mac.asked.filter(m => m === 'sshVault.importServers').length, 1);
});

test('SSH closing during refresh preserves the receipt and retries only the failed read', async () => {
  const { mac, page } = await chooseSshServer();
  const refresh = Promise.withResolvers();
  mac.handlers['sshVault.importServers'] = () => {
    mac.handlers['sshVault.get'] = () => refresh.promise;
    return { imported: [], skipped: ['web'] };
  };
  await press(page, 'Import 1');
  assert.equal(page.importer.phase, 'refreshing');
  await closeSshSheet(page);
  assert.equal(all(page, 'SshConfigImportSheet').length, 0);
  const count = mac.asked.length;
  await press(page, 'Import from SSH config');
  assert.equal(page.importer.phase, 'refreshing');
  refresh.resolve(rpcError('timeout', 'timeout'));
  await settled();
  await closeSshSheet(page);
  await press(page, 'Import from SSH config');
  assert.match(textOn(page), /refresh the server list/);
  assert.equal(mac.asked.length, count);
  mac.handlers['sshVault.get'] = SSH_VAULT;
  await press(page, 'Retry');
  assert.deepEqual(mac.asked.slice(count), ['sshVault.get']);
  assert.match(textOn(page), /Skipped servers.*web/);
});

test('SSH shows background skips even when discovery fails', async () => {
  const { mac, page } = await chooseSshServer();
  const answer = Promise.withResolvers();
  mac.handlers['sshVault.importServers'] = () => answer.promise;
  await press(page, 'Import 1');
  await closeSshSheet(page);
  assert.equal(all(page, 'SshConfigImportSheet').length, 0);
  answer.resolve({ imported: [], skipped: ['web'] });
  await settled();
  mac.handlers['sshVault.discoverConfig'] = { state: 'failed', reason: 'denied' };
  await press(page, 'Import from SSH config');
  assert.match(textOn(page), /Skipped servers.*web/);
  assert.equal(page.importer.phase, 'failed');
  await closeSshSheet(page);
  await press(page, 'Import from SSH config');
  assert.match(textOn(page), /denied/);
  assert.doesNotMatch(textOn(page), /Skipped servers/);
});

test('SSH first open after deleting an added server lets the user pick it again', async () => {
  const saved = { ...SSH_WEB, id: 'w' };
  const mac = paired({
    'sshVault.get': { ...SSH_VAULT, servers: [saved] },
    'sshVault.discoverConfig': { state: 'ok', candidates: [{ ...SSH_WEB, alreadyAdded: true }] },
    'sshVault.deleteServers': { ...SSH_VAULT, servers: [] },
  });
  const page = await openPage(SshServersPage, mac);
  assert.ok(page.importer.added(0));
  page.openServerDetail(page.vault.servers[0]);
  await page.confirmDeleteServer();
  assert.equal(page.vault.servers.length, 0);
  mac.handlers['sshVault.discoverConfig'] = { state: 'ok', candidates: [SSH_WEB] };
  await press(page, 'Import from SSH config');
  await press(page, 'Select all');
  assert.ok(controls(page).some(c => c.label === 'Import 1'));
  assert.deepEqual(mac.asked.slice(-2), ['sshVault.deleteServers', 'sshVault.discoverConfig']);
});

test('SSH reopening during discovery waits for the same read without showing stale candidates', async () => {
  const mac = paired({
    'sshVault.get': SSH_VAULT,
    'sshVault.discoverConfig': { state: 'ok', candidates: [SSH_WEB] },
  });
  const page = await openPage(SshServersPage, mac);
  const discovery = Promise.withResolvers();
  mac.handlers['sshVault.discoverConfig'] = () => discovery.promise;
  const count = mac.asked.length;
  await press(page, 'Import from SSH config');
  assert.doesNotMatch(textOn(page), /web.example/);
  await closeSshSheet(page);
  await press(page, 'Import from SSH config');
  assert.deepEqual(mac.asked.slice(count), ['sshVault.discoverConfig']);
  discovery.resolve({ state: 'ok', candidates: [{ ...SSH_WEB, host: 'fresh.example' }] });
  await settled();
  assert.match(textOn(page), /fresh.example/);
});

test('SSH closing and reopening reads a fresh configuration and clears the old selection', async () => {
  const mac = paired({
    'sshVault.get': SSH_VAULT,
    'sshVault.discoverConfig': { state: 'ok', candidates: [SSH_WEB] },
  });
  const page = await openPage(SshServersPage, mac);
  await press(page, 'Import from SSH config');
  await press(page, 'Select all');
  await closeSshSheet(page);
  textOn(page);
  mac.handlers['sshVault.discoverConfig'] = { state: 'ok', candidates: [{ ...SSH_WEB, host: 'new.example' }] };
  await press(page, 'Import from SSH config');
  assert.match(textOn(page), /new.example/);
  assert.ok(!controls(page).some(c => c.label === 'Import 1'));
});

test('SSH keeps skipped hosts and their reasons on the sheet', async () => {
  const mac = paired({
    'sshVault.get': SSH_VAULT,
    'sshVault.discoverConfig': { state: 'ok', candidates: [SSH_WEB, { ...SSH_WEB, alias: 'invalid', port: -1 }] },
    'sshVault.importServers': () => {
      mac.handlers['sshVault.get'] = { ...SSH_VAULT, servers: [{ ...SSH_WEB, id: 'w' }] };
      return { imported: [], skipped: ['web', 'invalid'] };
    },
  });
  const page = await openPage(SshServersPage, mac, 'zh-CN');
  await press(page, '从 SSH 配置导入');
  await press(page, '全选');
  await press(page, '导入 2 台');
  assert.match(textOn(page), /web.*已经有了.*invalid.*名字、地址或端口电脑不收/);
  page.lang = 'en';
  assert.match(textOn(page), /Already added/);
});

test('SSH distinguishes a local refusal from a lost import reply', async () => {
  const { mac, page } = await chooseSshServer();
  const client = mac.store.clients.get('h1');
  const send = client.send;
  client.send = async raw => {
    if (JSON.parse(raw).method === 'sshVault.importServers') throw new Error('offline');
    return send(raw);
  };
  await press(page, 'Import 1');
  assert.equal(mac.asked.includes('sshVault.importServers'), false);
  assert.match(textOn(page), /Import request was not sent/);
  assert.doesNotMatch(textOn(page), /may have gone through/);
  page.lang = 'zh-CN';
  assert.match(textOn(page), /导入请求没有发出去/);
  assert.doesNotMatch(textOn(page), /不知道导进去没有/);
  client.send = send;
  mac.handlers['sshVault.importServers'] = () => { throw new Error('Request cancelled'); };
  await press(page, '导入 1 台');
  assert.match(textOn(page), /不知道导进去没有/);
  assert.doesNotMatch(textOn(page), /导入请求没有发出去/);
  assert.equal(mac.asked.filter(m => m === 'sshVault.importServers').length, 1);
});

for (const timing of ['before disconnect', 'while offline', 'after reload']) {
  test('SSH recovers only unchanged unsent picks when refusal arrives ' + timing, async () => {
    const changed = { ...SSH_WEB, alias: 'changed' };
    const existing = { ...SSH_WEB, alias: 'saved' };
    const mac = paired({
      'sshVault.get': SSH_VAULT,
      'sshVault.discoverConfig': { state: 'ok', candidates: [SSH_WEB, changed, existing] },
    });
    const page = await openPage(SshServersPage, mac);
    await press(page, 'Import from SSH config');
    await press(page, 'Select all');
    const client = mac.store.clients.get('h1');
    const send = client.send;
    const refused = Promise.withResolvers();
    client.send = raw => JSON.parse(raw).method === 'sshVault.importServers' ? refused.promise : send(raw);
    await press(page, 'Import 3');
    assert.equal(page.importer.phase, 'sending');
    if (timing === 'before disconnect') {
      refused.reject(new Error('offline'));
      await settled();
    }
    mac.setOnline(false);
    if (timing === 'while offline') {
      refused.reject(new Error('offline'));
      await settled();
    }
    mac.handlers['sshVault.get'] = { ...SSH_VAULT, servers: [{ ...existing, id: 'saved-1' }] };
    mac.handlers['sshVault.discoverConfig'] = { state: 'ok', candidates: [
      existing, { ...changed, jumpAlias: 'other' }, SSH_WEB,
    ] };
    mac.setOnline(true);
    await settled();
    if (timing === 'after reload') {
      refused.reject(new Error('offline'));
      await settled();
    }
    assert.match(textOn(page), /Import request was not sent/);
    assert.doesNotMatch(textOn(page), /may have gone through/);
    assert.deepEqual(page.importer.selected, [2]);
    assert.equal(mac.asked.includes('sshVault.importServers'), false);
    await page.importer.load(page.rpc());
    assert.equal(page.importer.notSent, false);
  });
}

test('a delayed SSH refusal cannot clear uncertainty for the next submission', async () => {
  const { mac, page } = await chooseSshServer();
  const client = mac.store.clients.get('h1');
  const send = client.send;
  const old = Promise.withResolvers();
  client.send = raw => JSON.parse(raw).method === 'sshVault.importServers' ? old.promise : send(raw);
  await press(page, 'Import 1');
  mac.setOnline(false);
  mac.setOnline(true);
  await settled();
  client.send = send;
  mac.handlers['sshVault.importServers'] = () => { throw new Error('Request cancelled'); };
  await press(page, 'Select all');
  await press(page, 'Import 1');
  old.reject(new Error('offline'));
  await settled();
  assert.equal(page.importer.notSent, false);
  assert.equal(page.importer.uncertain, true);
  assert.deepEqual(page.importer.selected, []);
});

test('SSH shows the uncertain outcome and reloads the config on reconnect without replay', async () => {
  const answer = Promise.withResolvers();
  const mac = paired({
    'sshVault.get': SSH_VAULT,
    'sshVault.discoverConfig': { state: 'ok', candidates: [SSH_WEB] },
    'sshVault.importServers': () => answer.promise,
  });
  const page = await openPage(SshServersPage, mac, 'zh-CN');
  const discoveries = () => mac.asked.filter(m => m === 'sshVault.discoverConfig').length;
  assert.equal(discoveries(), 1);
  await press(page, '从 SSH 配置导入');
  assert.equal(discoveries(), 2);
  await press(page, '全选');
  await press(page, '导入 1 台');
  mac.setOnline(false);
  assert.match(textOn(page), /不知道导进去没有/);
  mac.handlers['sshVault.discoverConfig'] = { state: 'ok', candidates: [
    { ...SSH_WEB, alreadyAdded: true }, { ...SSH_WEB, alias: 'next', host: 'next.example' }] };
  mac.setOnline(true);
  answer.resolve({ imported: [SSH_WEB], skipped: [] });
  await settled();
  assert.match(textOn(page), /已添加.*next.example/);
  assert.equal(mac.asked.filter(m => m === 'sshVault.importServers').length, 1);
  assert.equal(discoveries(), 3);
  assert.ok(!controls(page).some(c => c.label.startsWith('导入 ')));
});

test('ModelProvidersPage shows error + Retry without empty card, keeps prior list, handles older host', async () => {
  const admin = parts.hostAdminStrings('en');
  const pt = parts.providersThemesStrings('en');
  const title = serverCopy.hostSettingsLoadFailedTitle('providers', 'en');

  const mac = paired({ 'providers.list': rpcError('internal', REASON) });
  const page = await openPage(ModelProvidersPage, mac, 'en');
  assert.ok(textOn(page).includes(title), textOn(page));
  assert.ok(textOn(page).includes(REASON), textOn(page));
  assert.ok(!textOn(page).includes(pt.providersEmptyTitle), textOn(page));

  mac.handlers['providers.list'] = [PROVIDER];
  mac.handlers['providers.presets'] = [];
  mac.handlers['providers.discover'] = [];
  mac.handlers['providers.bindings'] = [];
  await press(page, admin.retry);
  assert.ok(textOn(page).includes('OpenRouter'), textOn(page));
  assert.ok(!textOn(page).includes(REASON), textOn(page));

  // Refresh failure keeps previously loaded providers visible alongside the error and Retry.
  mac.handlers['providers.list'] = rpcError('internal', REASON);
  await page.reloadAll();
  await settled();
  assert.ok(textOn(page).includes('OpenRouter'), `prior provider must stay: ${textOn(page)}`);
  assert.ok(textOn(page).includes(REASON), textOn(page));
  assert.ok(controls(page).some((c) => c.label === admin.retry));

  const oldMac = paired({ 'providers.list': rpcError('unknown_method', 'Unknown method') });
  const oldPage = await openPage(ModelProvidersPage, oldMac, 'en');
  assert.ok(textOn(oldPage).includes(admin.olderHostNotice), textOn(oldPage));
  assert.ok(!textOn(oldPage).includes(pt.providersEmptyTitle), textOn(oldPage));
  assert.ok(!controls(oldPage).some((c) => c.label.includes(pt.add)), 'older host must hide Add button');

  const emptyMac = paired({
    'providers.list': [],
    'providers.presets': [],
    'providers.discover': [],
    'providers.bindings': [],
  });
  const emptyPage = await openPage(ModelProvidersPage, emptyMac, 'en');
  assert.ok(textOn(emptyPage).includes(pt.providersEmptyTitle), textOn(emptyPage));
});

test('SshServersPage and ModelProvidersPage disable top-bar refresh while loading and hide SSH defaults', async () => {
  const pt = parts.providersThemesStrings('en');

  let releaseSsh;
  const sshMac = paired({ 'sshVault.get': () => new Promise((done) => { releaseSsh = () => done(SSH_VAULT); }), 'sshVault.leases': [], 'sshVault.forwards': [] });
  const sshPage = open(SshServersPage, {
    store: sshMac.store, hostId: 'h1', palette: {}, strings: { language: 'en' }, language: 'en', lang: 'en',
  });
  await Promise.resolve();
  assert.equal(all(sshPage, 'Toggle').length, 0, 'loading SSH page must not render master toggle');
  assert.ok(!textOn(sshPage).includes(pt.sshCredentialsRow), 'loading SSH page must not render credentials row');
  assert.ok(!controls(sshPage).some((c) => c.label.includes(pt.add)), 'loading SSH page must hide Add button');
  assert.ok(
    all(sshPage, 'Button').some((set) => set.enabled?.[0] === false),
    'top-bar refresh button must be disabled while SshServersPage is loading',
  );
  releaseSsh();
  await settled();
  assert.ok(textOn(sshPage).includes('prod-box'), textOn(sshPage));

  let releaseProv;
  const provMac = paired({
    'providers.list': () => new Promise((done) => { releaseProv = () => done([PROVIDER]); }),
    'providers.presets': [], 'providers.discover': [], 'providers.bindings': [],
  });
  const provPage = open(ModelProvidersPage, {
    store: provMac.store, hostId: 'h1', palette: {}, strings: { language: 'en' }, language: 'en', lang: 'en',
  });
  await Promise.resolve();
  assert.ok(
    all(provPage, 'Button').some((set) => set.enabled?.[0] === false),
    'top-bar refresh button must be disabled while ModelProvidersPage is loading',
  );
  releaseProv();
  await settled();
  assert.ok(textOn(provPage).includes('OpenRouter'), textOn(provPage));
});

test('SshServersPage and ModelProvidersPage opened offline load once when the computer reconnects', async () => {
  const pt = parts.providersThemesStrings('en');

  // SshServersPage: open offline -> reconnect -> loads once (never shows empty before read).
  const sshMac = paired({ 'sshVault.get': SSH_VAULT, 'sshVault.leases': [], 'sshVault.forwards': [] }, { online: false });
  const sshPage = await openPage(SshServersPage, sshMac, 'en');
  assert.ok(textOn(sshPage).includes(pt.offlineHint), textOn(sshPage));
  assert.equal(sshMac.asked.length, 0);

  let releaseSsh;
  sshMac.handlers['sshVault.get'] = () => new Promise((done) => { releaseSsh = () => done(SSH_VAULT); });
  sshMac.setOnline(true);
  // First draw after reconnecting must not fall into empty state or render master toggle before data arrives.
  const sshMid = textOn(sshPage);
  assert.ok(!sshMid.includes(pt.sshEmptyServers), `must not show empty before first read: ${sshMid}`);
  assert.equal(all(sshPage, 'Toggle').length, 0, 'must not show master toggle before first read');
  await settled();
  assert.deepEqual(sshMac.asked, ['sshVault.get'], 'reconnecting must trigger one sshVault.get load');
  releaseSsh();
  await settled();
  assert.ok(textOn(sshPage).includes('prod-box'), textOn(sshPage));
  assert.equal(sshMac.asked.filter((m) => m === 'sshVault.get').length, 1);

  // ModelProvidersPage: open offline -> reconnect -> loads once (never shows empty before read).
  const provMac = paired({
    'providers.list': [PROVIDER], 'providers.presets': [], 'providers.discover': [], 'providers.bindings': [],
  }, { online: false });
  const provPage = await openPage(ModelProvidersPage, provMac, 'en');
  assert.ok(textOn(provPage).includes(pt.offlineHint), textOn(provPage));
  assert.equal(provMac.asked.length, 0);

  let releaseProv;
  provMac.handlers['providers.list'] = () => new Promise((done) => { releaseProv = () => done([PROVIDER]); });
  provMac.setOnline(true);
  const provMid = textOn(provPage);
  assert.ok(!provMid.includes(pt.providersEmptyTitle), `must not show empty before first read: ${provMid}`);
  await settled();
  assert.deepEqual(provMac.asked, ['providers.list'], 'reconnecting must trigger one providers.list load');
  releaseProv();
  await settled();
  assert.ok(textOn(provPage).includes('OpenRouter'), textOn(provPage));
  assert.equal(provMac.asked.filter((m) => m === 'providers.list').length, 1);
});

test('HostSharingSettingsPage keeps explicit host message on code unavailable instead of saying host did not answer', async () => {
  for (const [lang, hostMsg] of [
    ['zh-CN', '这台电脑不支持发布'],
    ['en', 'This host does not publish'],
  ]) {
    const genericUnavailable = serverCopy.sharingFailureCodeText('unavailable', lang);
    const mac = paired({ 'sharing.status': rpcError('unavailable', hostMsg) });
    const page = await openPage(HostSharingSettingsPage, mac, lang);
    const shown = textOn(page);
    assert.ok(shown.includes(hostMsg), `[${lang}] expected host message "${hostMsg}" in: ${shown}`);
    assert.ok(!shown.includes(genericUnavailable), `[${lang}] must not overwrite with "${genericUnavailable}": ${shown}`);
  }

  // Generic / empty unavailable or explicit reason === 'unavailable' still maps to the localized fallback.
  for (const [lang, expected] of [
    ['zh-CN', serverCopy.sharingFailureCodeText('unavailable', 'zh-CN')],
    ['en', serverCopy.sharingFailureCodeText('unavailable', 'en')],
  ]) {
    const emptyMac = paired({ 'sharing.status': rpcError('unavailable', '') });
    const emptyPage = await openPage(HostSharingSettingsPage, emptyMac, lang);
    assert.ok(textOn(emptyPage).includes(expected), `[${lang}] blank unavailable should show fallback: ${textOn(emptyPage)}`);

    const genericMac = paired({ 'sharing.status': rpcError('unavailable', 'The agent host did not answer.') });
    const genericPage = await openPage(HostSharingSettingsPage, genericMac, lang);
    assert.ok(textOn(genericPage).includes(expected), `[${lang}] generic unavailable should show fallback: ${textOn(genericPage)}`);

    const reasonMac = paired({ 'sharing.status': { __error: { code: 'internal', message: 'Custom text', data: { reason: 'unavailable' } } } });
    const reasonPage = await openPage(HostSharingSettingsPage, reasonMac, lang);
    assert.ok(textOn(reasonPage).includes(expected), `[${lang}] reason=unavailable should map to fallback: ${textOn(reasonPage)}`);
  }
});


for (const held of [true, undefined]) {
  test(`an updated provider offers key re-entry without device confirmation (held=${held})`, async () => {
    const provider = { ...PROVIDER, key: { set: true }, endpoints: { anthropic: 'https://old.example' } };
    let keyParams;
    const mac = paired({
      'providers.list': [provider], 'providers.presets': [], 'providers.discover': [], 'providers.bindings': [],
      'providers.update': ({ patch }) => {
        provider.endpoints = patch.endpoints;
        provider.key = { set: false, held, unconfirmed: true };
        return provider;
      },
      'providers.confirmKey': rpcError('forbidden', 'Confirm on the computer'),
      'providers.setKey': params => {
        keyParams = params;
        provider.key = { set: true };
        return provider;
      },
    });
    const page = await openPage(ModelProvidersPage, mac);
    mac.store.showToast = () => {};
    page.openDetail(page.providers[0]);
    page.endpointAnthropic = 'https://new.example';
    await page.saveEndpoints(page.detail());
    assert.equal(provider.endpoints.anthropic, 'https://new.example');
    const words = parts.providersThemesStrings('en');
    assert.equal(page.detail().keyUnconfirmed, true);
    assert.ok(!controls(page).some(c => c.label === words.providersKeyUseSaved));
    assert.match(textOn(page), /enter.*key again.*computer/i);
    page.apiKeyDraft = 'replacement';
    await press(page, words.providersReplaceKey);
    assert.deepEqual(keyParams, { providerId: provider.id, apiKey: 'replacement' });
    assert.equal(page.detail().keyUnconfirmed, false);
    assert.equal(page.apiKeyDraft, '');
    assert.equal(mac.asked.includes('providers.confirmKey'), false);
    assert.equal(mac.asked.filter(m => m === 'providers.setKey').length, 1);
  });
}

test('ModelProvidersPage localizes new entries but keeps the name of a saved provider', async () => {
  const mac = paired({
    'providers.list': [{ id: 'saved', name: 'YUYU.API', presetId: 'yuyu' }],
    'providers.presets': [{
      id: 'yuyu', name: 'YUYU.API', zhName: '鱼鱼API', icon: 'yuyu', category: 'partner',
      description: 'Dual-route', zhDescription: '双线加速', keyUrl: 'https://example.com/keys',
      endpoints: { chat: 'https://example.com/v1' },
    }],
    'providers.discover': [],
  });
  const page = await openPage(ModelProvidersPage, mac, 'zh-CN');
  assert.match(textOn(page), /YUYU\.API/);
  page.startWizard();
  assert.match(textOn(page), /鱼鱼API 双线加速/);
  page.lang = 'en';
  assert.match(textOn(page), /YUYU\.API Dual-route/);
  page.lang = 'zh-CN';
  controls(page).find((row) => row.label.includes('鱼鱼API')).press();
  assert.equal(page.wizardName, '鱼鱼API');
  assert.equal(page.pageTitle(), '鱼鱼API');
  assert.match(textOn(page), /去鱼鱼API 获取 API 密钥/);
  assert.equal(page.providers[0].name, 'YUYU.API');
});

test('ModelProvidersPage keeps unsaved detail and wizard drafts across reconnect reload', async () => {
  const initial = {
    id: 'prov-1',
    name: 'OpenRouter',
    category: 'compatible',
    key: { set: false },
    endpoints: {
      anthropic: 'https://old.example',
      openaiChat: 'https://chat-old.example',
      openaiResponses: 'https://resp-old.example',
    },
    models: [{ id: 'm1', name: 'Model One', enabled: true }],
  };
  const refreshed = {
    ...initial,
    key: { set: true, last4: '9999' },
    endpoints: {
      anthropic: 'https://remote.example',
      openaiChat: 'https://chat-remote.example',
      openaiResponses: 'https://resp-remote.example',
    },
  };
  const mac = paired({
    'providers.list': [initial],
    'providers.presets': [],
    'providers.discover': [],
    'providers.bindings': [],
    'providers.update': refreshed,
  });
  const page = await openPage(ModelProvidersPage, mac, 'en');
  assert.equal(page.providers.length, 1);

  page.openDetail(page.providers[0]);
  assert.equal(page.viewMode, 'detail');
  assert.equal(page.endpointAnthropic, 'https://old.example');
  page.apiKeyDraft = 'sk-my-typed-key';
  page.endpointAnthropic = 'https://new-draft.example';
  page.endpointChat = 'https://chat-draft.example';
  page.endpointResponses = 'https://resp-draft.example';

  // Host state changes while offline; reconnecting auto-reloads saved state without wiping drafts.
  mac.handlers['providers.list'] = [refreshed];
  mac.setOnline(false);
  mac.setOnline(true);
  await settled();
  assert.equal(mac.asked.filter((m) => m === 'providers.list').length, 2);
  assert.equal(page.providers[0].hasKey, true, 'saved provider state should refresh on reconnect');
  assert.equal(page.apiKeyDraft, 'sk-my-typed-key', 'reconnect reload must keep unsaved apiKeyDraft');
  assert.equal(page.endpointAnthropic, 'https://new-draft.example', 'reconnect reload must keep unsaved endpointAnthropic');
  assert.equal(page.endpointChat, 'https://chat-draft.example', 'reconnect reload must keep unsaved endpointChat');
  assert.equal(page.endpointResponses, 'https://resp-draft.example', 'reconnect reload must keep unsaved endpointResponses');

  // Manual refresh also preserves unsaved edits when drafts are dirty.
  await page.reloadAll();
  await settled();
  assert.equal(page.apiKeyDraft, 'sk-my-typed-key', 'manual refresh must keep dirty apiKeyDraft');
  assert.equal(page.endpointAnthropic, 'https://new-draft.example', 'manual refresh must keep dirty endpointAnthropic');

  // Saving endpoints re-hydrates endpoint drafts from the saved provider without wiping an unsaved API key draft.
  const saved = {
    ...refreshed,
    endpoints: {
      anthropic: 'https://saved-normalized.example',
      openaiChat: 'https://chat-draft.example',
      openaiResponses: 'https://resp-draft.example',
    },
  };
  mac.handlers['providers.list'] = [saved];
  mac.handlers['providers.update'] = saved;
  await page.saveEndpoints(page.providers[0]);
  await settled();
  assert.equal(page.endpointAnthropic, 'https://saved-normalized.example');
  assert.equal(page.apiKeyDraft, 'sk-my-typed-key');

  // Once all drafts match saved state, manual refresh hydrates new server endpoints.
  page.apiKeyDraft = '';
  mac.handlers['providers.list'] = [{
    ...saved,
    endpoints: {
      anthropic: 'https://remote-clean.example',
      openaiChat: 'https://chat-draft.example',
      openaiResponses: 'https://resp-draft.example',
    },
  }];
  await page.reloadAll();
  await settled();
  assert.equal(page.endpointAnthropic, 'https://remote-clean.example');

  // Wizard drafts are also untouched across disconnect/reconnect.
  page.startWizard();
  page.wizardStep = 2;
  page.wizardName = 'My Gateway';
  page.wizardApiKey = 'sk-wiz-key';
  page.wizardAnthropic = 'https://wiz.example';
  mac.setOnline(false);
  mac.setOnline(true);
  await settled();
  assert.equal(page.viewMode, 'wizard');
  assert.equal(page.wizardStep, 2);
  assert.equal(page.wizardName, 'My Gateway');
  assert.equal(page.wizardApiKey, 'sk-wiz-key');
  assert.equal(page.wizardAnthropic, 'https://wiz.example');
});

test('SshServersPage and ModelProvidersPage reload automatically when disconnect interrupts a load and the host restarts', async () => {
  // SshServersPage: disconnect mid-load -> host_restarted rejects async while reconnect notifies sync -> reloads.
  let failFirstSsh;
  const sshMac = paired({
    'sshVault.get': () => new Promise((done) => {
      failFirstSsh = () => done(rpcError('host_restarted', 'host_restarted'));
    }),
    'sshVault.leases': [],
    'sshVault.forwards': [],
  });
  const sshPage = open(SshServersPage, {
    store: sshMac.store, hostId: 'h1', palette: {}, strings: { language: 'en' }, language: 'en', lang: 'en',
  });
  await Promise.resolve();
  assert.equal(sshPage.loading, true);
  assert.equal(sshMac.asked.length, 1);

  // Connection drops while request #1 is still in flight.
  sshMac.setOnline(false);
  assert.equal(sshPage.loading, false, 'disconnecting mid-load must stop SSH loading indicator');

  // Host restarts and reconnects: failRequests rejects #1 (microtask) right before sync onConnected.
  sshMac.handlers['sshVault.get'] = SSH_VAULT;
  failFirstSsh();
  sshMac.setOnline(true);
  await settled();
  assert.equal(sshMac.asked.filter((m) => m === 'sshVault.get').length, 2, 'reconnect after interrupted load must reload SSH vault');
  assert.equal(sshPage.loadFailure, null, 'stale host_restarted must not overwrite recovered SSH state');
  assert.ok(textOn(sshPage).includes('prod-box'), textOn(sshPage));

  // Extra notifications while already online must not trigger another reload.
  sshMac.store.notifyHostConnectionChanged('h1');
  await settled();
  assert.equal(sshMac.asked.filter((m) => m === 'sshVault.get').length, 2, 'staying online must not reload SSH vault again');

  // ModelProvidersPage: same mid-load disconnect + host_restarted reconnect sequence.
  let failFirstProv;
  const provMac = paired({
    'providers.list': () => new Promise((done) => {
      failFirstProv = () => done(rpcError('host_restarted', 'host_restarted'));
    }),
    'providers.presets': [],
    'providers.discover': [],
    'providers.bindings': [],
  });
  const provPage = open(ModelProvidersPage, {
    store: provMac.store, hostId: 'h1', palette: {}, strings: { language: 'en' }, language: 'en', lang: 'en',
  });
  await Promise.resolve();
  assert.equal(provPage.loading, true);
  assert.equal(provMac.asked.filter((m) => m === 'providers.list').length, 1);

  provMac.setOnline(false);
  assert.equal(provPage.loading, false, 'disconnecting mid-load must stop providers loading indicator');

  provMac.handlers['providers.list'] = [PROVIDER];
  failFirstProv();
  provMac.setOnline(true);
  await settled();
  assert.equal(provMac.asked.filter((m) => m === 'providers.list').length, 2, 'reconnect after interrupted load must reload providers');
  assert.equal(provPage.loadFailure, null, 'stale host_restarted must not overwrite recovered providers state');
  assert.ok(textOn(provPage).includes('OpenRouter'), textOn(provPage));

  provMac.store.notifyHostConnectionChanged('h1');
  await settled();
  assert.equal(provMac.asked.filter((m) => m === 'providers.list').length, 2, 'staying online must not reload providers again');
});

test('Unseen snake_case error codes fall back to localized copy instead of showing raw code', async () => {
  for (const [lang, expected] of [
    ['zh-CN', '请求失败，请重试。'],
    ['en', 'Request failed. Try again.'],
  ]) {
    const refusalMac = paired({ 'sharing.status': { failed: 'brand_new_reason', message: 'brand_new_reason' } });
    const refusalPage = await openPage(HostSharingSettingsPage, refusalMac, lang);
    const refusalText = textOn(refusalPage);
    assert.ok(refusalText.includes(expected), `[${lang}] expected "${expected}" in: ${refusalText}`);
    assert.ok(!refusalText.includes('brand_new_reason'), `[${lang}] must not expose raw code: ${refusalText}`);

    const rpcMac = paired({
      'sharing.status': { __error: { code: 'sharing_failed', message: 'brand_new_reason', data: { reason: 'brand_new_reason' } } },
    });
    const rpcPage = await openPage(HostSharingSettingsPage, rpcMac, lang);
    const rpcText = textOn(rpcPage);
    assert.ok(rpcText.includes(expected), `[${lang}] expected "${expected}" in: ${rpcText}`);
    assert.ok(!rpcText.includes('brand_new_reason'), `[${lang}] must not expose raw code: ${rpcText}`);

    const pluginMac = paired({ 'plugins.list': rpcError('brand_new_code', 'brand_new_code') });
    const pluginPage = await openPage(HostPluginsSettingsPage, pluginMac, lang);
    const pluginText = textOn(pluginPage);
    assert.ok(pluginText.includes(expected), `[${lang}] expected "${expected}" in: ${pluginText}`);
    assert.ok(!pluginText.includes('brand_new_code'), `[${lang}] must not expose raw code: ${pluginText}`);
  }
});


test('ModelProvidersPage refreshes clean detail drafts when endpoints change before reconnect', async () => {
  const initial = {
    id: 'prov-1',
    name: 'OpenRouter',
    category: 'compatible',
    key: { set: true, last4: '1111' },
    endpoints: {
      anthropic: 'https://old.example',
      openaiChat: 'https://chat-old.example',
      openaiResponses: 'https://resp-old.example',
    },
    models: [{ id: 'm1', name: 'Model One', enabled: true }],
  };
  const updatedOnOtherDevice = {
    ...initial,
    endpoints: {
      anthropic: 'https://updated-elsewhere.example',
      openaiChat: 'https://chat-updated.example',
      openaiResponses: 'https://resp-updated.example',
    },
  };
  const mac = paired({
    'providers.list': [initial],
    'providers.presets': [],
    'providers.discover': [],
    'providers.bindings': [],
  });
  const page = await openPage(ModelProvidersPage, mac, 'en');
  page.openDetail(page.providers[0]);
  assert.equal(page.viewMode, 'detail');
  assert.equal(page.endpointAnthropic, 'https://old.example');
  assert.equal(page.apiKeyDraft, '');

  // Provider endpoints change on another device while offline; untouched drafts must refresh on reconnect.
  mac.handlers['providers.list'] = [updatedOnOtherDevice];
  mac.setOnline(false);
  mac.setOnline(true);
  await settled();
  assert.equal(mac.asked.filter((m) => m === 'providers.list').length, 2);
  assert.equal(
    page.endpointAnthropic,
    'https://updated-elsewhere.example',
    'reconnect reload must update untouched endpointAnthropic to the new server value',
  );
  assert.equal(
    page.endpointChat,
    'https://chat-updated.example',
    'reconnect reload must update untouched endpointChat to the new server value',
  );
  assert.equal(
    page.endpointResponses,
    'https://resp-updated.example',
    'reconnect reload must update untouched endpointResponses to the new server value',
  );
  assert.equal(page.apiKeyDraft, '');
});

test('post-pairing setup dismisses silently only when notification settings are unsupported', async () => {
  const notices = [];
  const { HostAddedSetupSheet } = load('pages/HostsView.ets', {
    ...parts, showAppToast: message => notices.push(message),
  });
  for (const code of ['unknown_method', 'method_not_found', 'permission_denied']) {
    notices.length = 0;
    const mac = paired({ 'notifications.set': rpcError(code, 'unknown_method') });
    mac.store.showToast = message => notices.push(message);
    const page = await openPage(HostAddedSetupSheet, mac);
    let dismissed = false;
    page.onDismiss = () => { dismissed = true; };
    await page.finish();
    assert.deepEqual(mac.asked, ['notifications.set']);
    assert.equal(dismissed, code !== 'permission_denied', code);
    assert.equal(notices.length, code === 'permission_denied' ? 1 : 0);
    assert.equal(page.saving, false);
  }
});

test('post-pairing notification failures restore the choices and allow retry', async () => {
  const notices = [];
  const { HostAddedSetupSheet } = load('pages/HostsView.ets', {
    ...parts, runSheetSubmit,
  });
  const choices = { permission: true, turnEnded: false, errors: true };
  let dismissed = false;
  const store = {
    hostById: () => ({ name: 'Studio' }),
    hostNotificationsByHost: { h1: { choices } },
    showToast: message => notices.push(message),
    updateHostNotifications: async () => { throw new Error('offline'); },
  };
  const page = open(HostAddedSetupSheet, {
    store, hostId: 'h1', strings: { language: 'en' }, palette: {}, onDismiss: () => { dismissed = true; },
  });
  for (const pending of [false, true]) {
    if (pending) store.updateHostNotifications = async () => undefined;
    Object.assign(page, { notifyPermission: false, notifyTurnEnded: true, notifyErrors: false });
    await page.finish();
    assert.equal(dismissed, false);
    assert.match(notices.at(-1), /notification/i);
    assert.deepEqual([page.notifyPermission, page.notifyTurnEnded, page.notifyErrors], [true, false, true]);
    assert.equal(page.saving, false);
  }
  assert.equal(notices.length, 2);
  store.updateHostNotifications = async () => ({ choices });
  await page.finish();
  assert.equal(dismissed, true);
});

test('plan limits appear off on compatible computers and only the selected switch is sent', async () => {
  for (const [version, detail, reported, visible] of [
    ['0.2.13', '0.2.18', undefined, false], [undefined, undefined, undefined, false],
    ['nightly', undefined, undefined, false], ['0.0.0', undefined, undefined, false],
    ['0.2.14', undefined, undefined, true], ['v0.2.18+2500', undefined, undefined, true],
    ['', '0.2.15', undefined, true], [undefined, '0.2.16', undefined, true],
    ['0.2.12', undefined, false, true], [undefined, undefined, true, true],
  ]) {
    const choices = { ...NOTIF_STATE.choices, planLimits: reported };
    const writes = [];
    const mac = paired({
      'notifications.get': { ...NOTIF_STATE, choices },
      'notifications.set': params => {
        writes.push(params.choices);
        return { ...NOTIF_STATE, choices: { ...choices, ...params.choices } };
      },
    });
    mac.store.hosts[0].version = version;
    mac.store.hostDetailsByHost = { h1: { version: detail } };
    const page = await openPage(HostNotificationsSettingsPage, mac);
    const toggle = all(page, 'Toggle').find(row => row.accessibilityText[0] === 'Plan limits');
    assert.equal(!!toggle, visible, String(version));
    if (visible) {
      const control = mountedComponents(page, parts.HostSwitch).find(row => row.label === 'Plan limits');
      assert.equal(control.shown, reported === true);
      toggle.onChange[0](true);
      await settled();
    } else {
      await page.toggleKind('planLimits', true);
    }
    assert.deepEqual(writes, visible && !reported ? [{ planLimits: true }] : []);
    page.aboutToDisappear();
  }
});

test('subscription expiry is gated, follows the host and rolls back on disconnect before a retry', async () => {
  const Page = load('pages/HostNotificationsSettingsPage.ets', { ...parts, SUBSCRIPTION_DATES: true })
    .HostNotificationsSettingsPage;
  const state = { ...NOTIF_STATE, choices: { ...NOTIF_STATE.choices, subscriptionExpiry: false } };
  const mac = paired({ 'notifications.get': state }, { subscriptionDates: true });
  assert.doesNotMatch(textOn(await openPage(HostNotificationsSettingsPage, mac)), /Subscription expiry/);
  const older = paired({ 'notifications.get': NOTIF_STATE }, { subscriptionDates: true });
  assert.doesNotMatch(textOn(await openPage(Page, older)), /Subscription expiry/);
  const page = await openPage(Page, mac);
  assert.match(textOn(page), /Plan limits Subscription expiry/);
  const toggle = () => all(page, 'Toggle').find(row => row.accessibilityText[0] === 'Subscription expiry');
  const writes = [];
  mac.handlers['notifications.set'] = ({ choices }) => {
    writes.push(choices);
    return { ...state, choices: { ...state.choices, ...choices } };
  };
  mac.setOnline(false);
  toggle().onChange[0](true);
  await settled();
  assert.deepEqual(writes, []);
  mac.setOnline(true);
  toggle().onChange[0](true);
  await settled();
  assert.deepEqual(writes, [{ subscriptionExpiry: true }]);
  assert.equal(mac.store.hostNotificationsByHost.h1.choices.subscriptionExpiry, true);
  assert.equal(mac.store.hostNotificationsByHost.h1.choices.planLimits, false);
  assert.match(textOn(await openPage(Page, mac, 'zh-CN')), /套餐限额提醒 订阅到期/);
});

test('subscription reminders need an advertised choice and a host that can send them', async () => {
  const Page = load('pages/HostNotificationsSettingsPage.ets', { ...parts, SUBSCRIPTION_DATES: true })
    .HostNotificationsSettingsPage;
  for (const [version, choice, offered] of [
    ['0.2.14', true, false], ['v0.2.17+2550', false, false], ['0.2.17', true, false],
    ['0.2.18', undefined, false], ['0.2.18', false, true], ['0.3.0', true, true],
    ['0.0.0', true, true], ['nightly', false, true], [undefined, true, true],
  ]) {
    const state = { ...NOTIF_STATE, choices: { ...NOTIF_STATE.choices, subscriptionExpiry: choice } };
    const mac = paired({ 'notifications.get': state }, { subscriptionDates: true });
    mac.store.hosts[0].version = version;
    const page = await openPage(Page, mac);
    assert.match(textOn(page), /Plan limits/);
    assert.equal(textOn(page).includes('Subscription expiry'), offered, String(version));
    if (!offered) {
      await page.toggleKind('subscriptionExpiry', !choice);
      await mac.store.updateHostNotifications('h1', { subscriptionExpiry: !choice });
      assert.deepEqual(mac.asked, ['notifications.get']);
    }
  }
});

test('post-pairing retry reads back an uncertain save on the same connection before writing', async () => {
  const { HostAddedSetupSheet } = load('pages/HostsView.ets', { ...parts, showAppToast() {} });
  for (const applied of [true, false]) {
    const mac = paired({
      'notifications.set': {},
      'notifications.get': rpcError('internal', REASON),
    });
    const page = await openPage(HostAddedSetupSheet, mac);
    let dismissed = 0;
    page.onDismiss = () => { dismissed++; };
    page.notifyPermission = false;
    await page.finish();
    assert.equal(dismissed, 0);
    assert.deepEqual(mac.asked, ['notifications.set', 'notifications.get']);
    assert.ok(mac.store.hostSwitchStatus('h1', 'notifications'));
    page.notifyPermission = false;
    await page.finish();
    assert.equal(dismissed, 0);
    assert.deepEqual(mac.asked.splice(2), ['notifications.get']);
    const desired = { ...NOTIF_STATE, choices: { ...NOTIF_STATE.choices, permission: false } };
    mac.handlers['notifications.get'] = applied ? desired : NOTIF_STATE;
    mac.handlers['notifications.set'] = desired;
    page.notifyPermission = false;
    await page.finish();
    assert.deepEqual(mac.asked.slice(2), applied ? ['notifications.get'] : ['notifications.get', 'notifications.set']);
    assert.equal(mac.store.hostSwitchStatus('h1', 'notifications'), '');
    assert.equal(mac.store.hostNotificationsByHost.h1.choices.permission, false);
    assert.equal(dismissed, 1);
  }
});

test('the computer name stays disabled while either post-pairing save is waiting', async () => {
  const { HostAddedSetupSheet } = load('pages/HostsView.ets', { ...parts, showAppToast() {} });
  const renamed = Promise.withResolvers();
  const saved = Promise.withResolvers();
  const mac = paired({ 'notifications.set': () => saved.promise });
  mac.store.renameHost = () => renamed.promise;
  const page = await openPage(HostAddedSetupSheet, mac);
  const name = () => all(page, 'TextInput')[0];
  page.nameDraft = 'Desk';
  const saving = page.finish();
  assert.equal(name().enabled?.[0], false);
  name().onChange[0]('Late change');
  assert.equal(page.nameDraft, 'Desk');
  renamed.resolve('computer');
  await settled();
  assert.deepEqual(mac.asked, ['notifications.set']);
  assert.equal(name().enabled?.[0], false);
  saved.resolve(rpcError('internal', REASON));
  await saving;
  assert.equal(name().enabled[0], true);
  name().onChange[0]('New name');
  assert.equal(page.nameDraft, 'New name');
});

test('a pairing notification read that finishes offline cannot authorize another write', async () => {
  const { HostAddedSetupSheet } = load('pages/HostsView.ets', { ...parts, showAppToast() {} });
  const mac = paired({ 'notifications.set': {}, 'notifications.get': rpcError('internal', REASON) });
  const page = await openPage(HostAddedSetupSheet, mac);
  let dismissed = false;
  page.onDismiss = () => { dismissed = true; };
  page.notifyErrors = false;
  await page.finish();
  const read = Promise.withResolvers();
  mac.handlers['notifications.get'] = () => read.promise;
  page.notifyErrors = false;
  const saving = page.finish();
  await settled();
  mac.setOnline(false);
  read.resolve(NOTIF_STATE);
  await saving;
  assert.deepEqual(mac.asked, ['notifications.set', 'notifications.get', 'notifications.get']);
  assert.equal(dismissed, false);
  assert.ok(mac.store.hostSwitchStatus('h1', 'notifications'));
});

test('a panel link opens just its settings, survives retry and reports a removed plugin', async () => {
  const board = { ...PLUGIN, id: 'board', contents: { ...PLUGIN.contents, title: 'Board', description: '',
    settings: [{ key: 'summary', title: 'Show summary', type: 'boolean' }] } };
  for (const language of ['en', 'zh-CN']) {
    const missing = language === 'en' ? 'This plugin isn’t installed on this computer.' : '这台电脑上没有安装这个插件。';
    const mac = paired({ 'plugins.list': rpcError('internal', REASON) });
    const page = open(HostPluginsSettingsPage, {
      store: mac.store, hostId: 'h1', pluginId: 'board', palette: {}, strings: { language },
    });
    await settled();
    assert.ok(textOn(page).includes(REASON));
    assert.ok(!textOn(page).includes(missing));
    mac.handlers['plugins.list'] = [PLUGIN, board];
    await press(page, parts.hostAdminStrings(language).retry);
    assert.match(textOn(page), /Board.*Show summary/);
    assert.doesNotMatch(textOn(page), /Linear/);
    mac.handlers['plugins.list'] = [PLUGIN];
    await page.load();
    assert.ok(textOn(page).includes(missing));
    assert.doesNotMatch(textOn(page), /Linear|Show summary/);
  }
});


test('#2334: ModelProvidersPage returns to list and closes sheets when selected provider disappears on reconnect', async () => {
  const mac = paired({
    'providers.list': [PROVIDER],
    'providers.presets': [],
    'providers.discover': [],
    'providers.bindings': [],
  });
  const page = await openPage(ModelProvidersPage, mac, 'en');
  page.openDetail(page.providers[0]);
  page.syncSheetOpen = true;
  page.addModelSheetOpen = true;
  page.contextSheetOpen = true;
  page.removeConfirmOpen = true;

  mac.handlers['providers.list'] = [];
  mac.setOnline(false);
  mac.setOnline(true);
  await settled();

  assert.equal(page.viewMode, 'list');
  assert.equal(page.selectedId, '');
  assert.equal(page.syncSheetOpen, false);
  assert.equal(page.addModelSheetOpen, false);
  assert.equal(page.contextSheetOpen, false);
  assert.equal(page.removeConfirmOpen, false);
  const pt = parts.providersThemesStrings('en');
  assert.ok(textOn(page).includes(pt.providersEmptyTitle));
});

test('#2334: HostPluginsSettingsPage clears stale loadFailure after Check for updates succeeds', async () => {
  const mac = paired({
    'plugins.list': rpcError('internal', REASON),
    'plugins.checkUpdates': rpcError('internal', 'Check failed'),
  });
  const page = await openPage(HostPluginsSettingsPage, mac, 'en');
  const admin = parts.hostAdminStrings('en');
  assert.notEqual(page.loadFailure, null);
  assert.ok(textOn(page).includes(REASON));

  // A failed update check keeps the existing loadFailure intact.
  await press(page, admin.pluginsCheckUpdates);
  assert.notEqual(page.loadFailure, null);
  assert.ok(textOn(page).includes(REASON));

  // Once Check for updates succeeds, the stale load failure banner clears.
  mac.handlers['plugins.checkUpdates'] = [PLUGIN];
  await press(page, admin.pluginsCheckUpdates);
  assert.equal(page.loadFailure, null);
  assert.ok(textOn(page).includes('Linear'));
  assert.ok(!textOn(page).includes(REASON));
});

test('#2334: HostSharingSettingsPage clears stale loadFailure after card Refresh succeeds', async () => {
  const mac = paired({
    'sharing.status': SHARING_STATE,
    'sharing.refresh': rpcError('internal', 'Refresh failed'),
  });
  await mac.store.loadHostSharingStatus('h1');
  mac.handlers['sharing.status'] = rpcError('internal', REASON);
  const page = await openPage(HostSharingSettingsPage, mac, 'en');
  const admin = parts.hostAdminStrings('en');
  assert.notEqual(page.loadFailure, null);
  assert.ok(textOn(page).includes('a@example.com'));
  assert.ok(textOn(page).includes(REASON));

  // Failed Refresh preserves the loadFailure banner.
  await press(page, admin.refresh);
  assert.notEqual(page.loadFailure, null);
  assert.ok(textOn(page).includes(REASON));

  // Successful Refresh updates the card and clears the stale loadFailure banner.
  mac.handlers['sharing.refresh'] = {
    kettu: { account: { email: 'fresh@example.com' } },
    cloudflare: null,
    published: [],
  };
  await press(page, admin.refresh);
  assert.equal(page.loadFailure, null);
  assert.ok(textOn(page).includes('fresh@example.com'));
  assert.ok(!textOn(page).includes(REASON));
});
