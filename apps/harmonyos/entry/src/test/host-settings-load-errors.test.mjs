// Computer settings pages distinguish a load failure, an older computer that does not know the
// method (by protocol error code), and a genuinely empty list, keep previously loaded data on
// refresh failure, and offer Retry to recover.

import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as artifactsProtocol from '../main/ets/state/ArtifactsProtocol.ts';
import { HostSessions } from '../main/ets/state/HostSessions.ts';
import * as mobileDeviceProtocol from '../main/ets/state/MobileDeviceProtocol.ts';
import * as providersProtocol from '../main/ets/state/ProvidersProtocol.ts';
import * as sshVaultProtocol from '../main/ets/state/SshVaultProtocol.ts';
import * as serverCopy from '../main/ets/yuyu/YuyuServerCopy.ts';
import * as sshText from '../main/ets/yuyu/YuyuSshText.ts';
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
  ...kit,
  ...serverCopy,
  ...artifactsProtocol,
  ...mobileDeviceProtocol,
  ...providersProtocol,
  ...sshVaultProtocol,
  ...sshText,
  yuyuUiCopy,
  scaledFont: (size) => size,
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
const { SshServersPage } = load('pages/SshServersPage.ets', parts);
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

function paired(handlers = {}) {
  const { store } = openApp(new Map(), {
    rpcFailureWords: serverCopy.rpcFailureWords,
    ...artifactsProtocol,
    ...mobileDeviceProtocol,
  });
  store.hosts = [{ id: 'h1', name: 'Studio Mac', platform: 'macos', connection: 'direct', signal: 'connected' }];
  const mac = { store, asked: [], handlers: { ...handlers } };
  const client = new HostSessions('h1', 'Studio Mac', async (raw) => {
    const { id, method } = JSON.parse(raw);
    mac.asked.push(method);
    const reply = (rest) => client.receive(JSON.parse(JSON.stringify({ id, ...rest })));
    const handler = mac.handlers[method];
    if (handler === undefined) {
      return reply({ type: 'error', error: { code: 'unknown_method', message: `Unknown method "${method}"` } });
    }
    const outcome = typeof handler === 'function' ? handler() : handler;
    if (outcome && outcome.__error !== undefined) {
      return reply({ type: 'error', error: outcome.__error });
    }
    return reply({ type: 'response', result: outcome });
  }, (changed) => store.receiveUpdate('h1', changed));
  store.clients.set('h1', client);
  store.hostOnline = () => true;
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
  assert.ok(textOn(page).includes(title), textOn(page));
  assert.ok(textOn(page).includes(REASON), textOn(page));
  assert.ok(!textOn(page).includes(pt.sshEmptyServers), textOn(page));

  mac.handlers['sshVault.get'] = SSH_VAULT;
  mac.handlers['sshVault.leases'] = [];
  mac.handlers['sshVault.forwards'] = [];
  await press(page, admin.retry);
  assert.ok(textOn(page).includes('prod-box'), textOn(page));
  assert.ok(!textOn(page).includes(REASON), textOn(page));

  // Refresh failure keeps previously loaded servers visible alongside the error and Retry.
  mac.handlers['sshVault.get'] = rpcError('internal', REASON);
  await page.reloadAll();
  await settled();
  assert.ok(textOn(page).includes('prod-box'), `prior server must stay: ${textOn(page)}`);
  assert.ok(textOn(page).includes(REASON), textOn(page));
  assert.ok(controls(page).some((c) => c.label === admin.retry));

  const oldMac = paired({ 'sshVault.get': rpcError('unknown_method', 'Unknown method') });
  const oldPage = await openPage(SshServersPage, oldMac, 'en');
  assert.ok(textOn(oldPage).includes(admin.olderHostNotice), textOn(oldPage));
  assert.ok(!textOn(oldPage).includes(pt.sshEmptyServers), textOn(oldPage));

  const emptyMac = paired({
    'sshVault.get': { enabled: true, servers: [], credentials: [], mismatchServerIds: [] },
    'sshVault.leases': [],
    'sshVault.forwards': [],
  });
  const emptyPage = await openPage(SshServersPage, emptyMac, 'en');
  assert.ok(textOn(emptyPage).includes(pt.sshEmptyServers), textOn(emptyPage));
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

  const emptyMac = paired({
    'providers.list': [],
    'providers.presets': [],
    'providers.discover': [],
    'providers.bindings': [],
  });
  const emptyPage = await openPage(ModelProvidersPage, emptyMac, 'en');
  assert.ok(textOn(emptyPage).includes(pt.providersEmptyTitle), textOn(emptyPage));
});
