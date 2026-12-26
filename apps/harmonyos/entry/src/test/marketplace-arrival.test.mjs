import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as copy from '../main/ets/yuyu/YuyuMarketText.ts';

// Run both system entry points and their real Want parser. Stub only platform initialization.
function abilityFor(page) {
  const source = readFileSync(new URL('../main/ets/entryability/EntryAbility.ets', import.meta.url), 'utf8');
  const code = stripTypeScriptTypes(source.replace(/^import\b[\s\S]*?;$/gm, '')
    .replace(/^export (?:default )?/gm, ''));
  const noop = () => {};
  const startup = { initialize: noop, ensureStorageInitialized: noop };
  const names = {
    ...kit, UIAbility: class {}, PENDING_NOTIFICATION_ACTION_STORAGE_KEY: 'notice', BuildProfile: { DEBUG: false },
    AppStorage: { setOrCreate: (_key, value) => { page.pendingDeepLink = value; } },
    securityLock: { ...startup, lockIfDue() {} }, notificationController: { ...startup, takePress: () => null },
    registerHarmonyCrypto: noop, initializeAppearancePrefs: noop, initializeDeviceCache: noop,
    accountSession: {}, SecureAccountVault: { relayVault: () => ({}) },
    initializeOwnRelayDiscovery: noop, initializeInstanceStore: noop, readManagedDevicePolicy: noop,
    accountAvatarStore: startup, botAvatarImageStore: startup, observeAccountState: noop, initializeDrafts: noop,
    initializeOfflineShares: noop, appUpdateStore: startup, themeStore: startup, initializeAccount: noop,
    initializeTeams: noop, relayRegions: startup,
  };
  const ability = new Function(...Object.keys(names), code + '\nreturn new EntryAbility();')(...Object.values(names));
  return Object.assign(ability, {
    context: {}, applyAppPreferredLanguage: noop, observeNetwork: noop, observeFoldStatus: noop,
    observeSystemReduceMotion: noop, completeSignInFrom: noop, syncColorMode: noop, syncFontScale: noop, syncLanguage: noop,
  });
}

function launch() {
  let seq = 0;
  const restored = Promise.withResolvers();
  const messages = [];
  const store = {
    selectedHostId: null, hosts: [], accountChanged() {}, dropArtifactLink() {},
    restoreHosts: () => restored.promise, showToast: message => messages.push(message),
    setDesktopLocked() {}, attachBotAvatarImages() {}, attachArtifactTitles() {},
    onHostEvent() {}, loadAppearance() {}, loadOfflineBotShares() {}, syncNotificationsNow() {},
  };
  const { Index } = load('pages/Index.ets', {
    ...kit, ...copy, accountSession: { state: {} }, backSteps: { tick: () => ++seq },
    emptyInstanceSnapshot: () => ({}), emptySecuritySnapshot: () => ({ locked: false }),
    closedShareSheet: () => ({}), deviceCache: () => null, botAvatarImageStore: {}, artifactTitles: {},
    notificationController: {}, updateSessionCard() {},
    themeStore: { attachUIContext() {}, initialize() {} }, instanceStore: { activePolicy: () => ({}) },
    appUpdateStore: { checkForUpdates() {} }, $rawfile: () => '',
  });
  const page = Object.assign(new Index.struct(), {
    store, strings: () => ({ language: 'en' }), getUIContext: () => ({
      setKeyboardAvoidMode() {}, getFont: () => ({ registerFont() {} }),
    }),
    syncStatusBar() {}, syncHostForeground() {}, syncHostNetwork() {}, syncActiveMainTab() {},
    applyDemoLaunch() {}, consumePairingLink() {}, consumeTeamInvite() {}, consumeNotificationAction() {},
    consumeSystemShare() {}, onTeamsChanged() {}, splashActive: false,
  });
  const ability = abilityFor(page);
  const want = (path, cold = false) => {
    const input = { uri: 'yuyu://marketplace/' + path };
    if (cold) ability.onCreate(input);
    else ability.onNewWant(input);
  };
  return { page, messages, restored, want };
}

test('a cold link waits for both the restored computers and the account in either order', async () => {
  for (const accountFirst of [true, false]) {
    const { page, restored, want } = launch();
    want('@Alex/Report', true);
    page.aboutToAppear();
    const account = () => {
      page.account = { status: 'signedOut' };
      page.syncHostAccount();
    };
    const computers = async () => {
      page.store.hosts = [{ id: 'A' }];
      page.store.selectedHostId = 'A';
      restored.resolve();
      await settle();
    };
    if (accountFirst) account();
    else await computers();
    assert.equal(page.navStack.length, 0);
    assert.ok(page.pendingDeepLink);
    if (accountFirst) await computers();
    else account();
    assert.equal(page.pendingDeepLink, '');
    assert.equal(page.navStack.length, 1);
    assert.equal(page.topRoute().kind, 'market');
    assert.equal(page.topRoute().marketplaceAddress, '@alex/report');
    assert.equal(page.topRoute().hostId, 'A');
  }
});

test('unlock consumes the latest link once without guessing which computer to use', async () => {
  const { page, messages, restored, want } = launch();
  page.account.status = 'signedIn';
  page.security.locked = true;
  page.store.hosts = [{ id: 'A' }, { id: 'B' }];
  page.aboutToAppear();
  restored.resolve();
  await settle();
  for (const path of ['@alex/old', '%40Alex/Report']) {
    want(path);
    page.consumeDeepLink();
  }
  assert.deepEqual(messages, []);
  assert.deepEqual(page.navStack, []);
  page.security.locked = false;
  page.onSecurityChange();
  const route = page.topRoute();
  assert.equal(route.marketplaceAddress, '@alex/report');
  assert.equal(route.hostId, '');
  want('@alex/report');
  page.consumeDeepLink();
  assert.equal(page.topRoute().id, route.id);
  want('@alex/other');
  page.consumeDeepLink();
  assert.equal(page.navStack.length, 1);
  assert.equal(page.topRoute().marketplaceAddress, '@alex/other');
  assert.notEqual(page.topRoute().id, route.id);
});

test('a malformed warm link is only a notice after unlocking', async () => {
  const { page, messages, restored, want } = launch();
  page.account.status = 'signedOut';
  page.aboutToAppear();
  restored.resolve();
  await settle();
  page.security.locked = true;
  want('@alex/report?install=true');
  page.consumeDeepLink();
  assert.deepEqual(messages, []);
  page.security.locked = false;
  page.onSecurityChange();
  assert.deepEqual(messages, ['Invalid Marketplace link. Check the author and listing name.']);
  assert.deepEqual(page.navStack, []);
});
