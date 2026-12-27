import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { load, open } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { openApp } from './app-store.mjs';
import { launch } from './external-arrival.mjs';
import { yuyuInstanceCopy } from '../main/ets/yuyu/YuyuInstanceText.ts';

const shortcuts = ['new_session', 'overview', 'usage', 'scan_pair'];
const input = yuyuShortcut => ({ parameters: { yuyuShortcut } });

function phone() {
  const policy = { isPrivateInstance: false };
  const instanceStore = { activePolicy: () => policy, markServerChosen: assert.fail };
  const securityLock = { isLocked: false };
  const accountSession = { state: { status: 'signedOut' }, sessionGeneration: 1 };
  const { page, ability, restored, messages } = launch({
    TEAM_INSTANCES: true, instanceStore, securityLock, accountSession, SUBSCRIPTION_DATES: false, yuyuInstanceCopy,
    showComputers() {}, emptyInstanceSnapshot: () => ({ gate: '', certAlert: null }),
  });
  const { store } = openApp(undefined, { accountSession, securityLock });
  Object.assign(store, page.store, { closeSession() {}, showArtifactLibrary() {} });
  Object.assign(page, { store, isSplitLayout: () => false, tabsController: { changeIndex() {} } });
  const tap = kind => {
    ability.onNewWant(input(kind));
    page.consumeDeepLink();
  };
  return { page, ability, restored, messages, store, policy, instanceStore, securityLock, accountSession, tap };
}

test('only four exact shortcut values navigate and no extra fields reach the destination', () => {
  const { page, ability } = phone();
  for (const kind of ['session', 'pairing_link', 'notification_action', 'search', 'APPROVE', 'usage ', '', ['usage'], 3]) {
    ability.onNewWant({ parameters: { yuyuShortcut: kind, kettuSessionId: 'other' } });
    assert.equal(page.pendingDeepLink, '');
  }
  for (const kind of shortcuts) {
    ability.onNewWant({ parameters: {
      yuyuShortcut: kind, kettuSessionId: 'other', hostId: 'other', action: 'approve',
      rawUri: 'pairing material', kettuReplyText: 'send me',
    } });
    assert.ok(page.pendingDeepLink);
    assert.deepEqual(JSON.parse(page.pendingDeepLink).link, { kind, fromShortcut: true });
  }
  ability.onNewWant({ uri: 'yuyu://overview', ...input('scan_pair') });
  assert.deepEqual(JSON.parse(page.pendingDeepLink).link, { kind: 'overview', rawUri: 'yuyu://overview' });
});

function checkDestination(page, kind) {
  assert.equal(page.pendingDeepLink, '');
  const route = kind === 'new_session' ? 'create' : kind;
  assert.deepEqual(page.navStack.map(item => item.kind), ['usage', 'scan_pair'].includes(kind) ? [] : [route]);
  assert.equal(page.currentTab, kind === 'usage' ? 3 : 0);
  assert.equal(page.store.pairing.active, kind === 'scan_pair');
  if (kind === 'scan_pair') assert.equal(page.store.pairingScanRequested, true);
}

for (const kind of shortcuts) {
  test(kind + ' waits for cold restoration and unlock, then a warm repeat keeps the same page', async () => {
    const { page, ability, restored, store, tap } = phone();
    page.security.locked = true;
    ability.onCreate(input(kind));
    page.aboutToAppear();
    page.account.status = 'signedOut';
    page.syncHostAccount();
    store.hosts = [{ id: 'A' }];
    restored.resolve();
    await settle();
    assert.ok(page.pendingDeepLink);
    assert.deepEqual(page.navStack, []);
    assert.equal(page.currentTab, 0);
    assert.equal(store.pairing.active, false);
    page.security.locked = false;
    page.onSecurityChange();
    checkDestination(page, kind);
    const top = page.topRoute();
    const sheet = store.pairing;
    tap(kind);
    checkDestination(page, kind);
    assert.equal(page.topRoute(), top);
    assert.equal(store.pairing, sheet);
  });
}

test('an empty first launch waits for the account and splash, then opens the requested destination', async () => {
  for (const kind of shortcuts) {
    const { page, ability, restored, store, tap } = phone();
    page.splashActive = true;
    ability.onCreate(input(kind));
    page.aboutToAppear();
    restored.resolve();
    await settle();
    page.splashActive = false;
    page.consumeDeepLink();
    assert.ok(page.pendingDeepLink);
    page.account.status = 'signedOut';
    page.syncHostAccount();
    if (kind === 'new_session') {
      const sheet = store.pairing;
      assert.ok(sheet.active);
      assert.ok(!store.pairingScanRequested);
      tap(kind);
      assert.equal(store.pairing, sheet);
    } else {
      checkDestination(page, kind);
      if (kind !== 'scan_pair') assert.equal(store.showsOnboarding, false);
    }
  }
});

test('a cold shortcut waits for computers even when signed in, and a warm one waits for foreground', async () => {
  const { page, ability, store, restored, tap } = phone();
  ability.onCreate(input('new_session'));
  page.account.status = 'signedIn';
  page.aboutToAppear();
  assert.ok(page.pendingDeepLink);
  assert.equal(store.pairing.active, false);
  store.hosts = [{ id: 'A' }];
  restored.resolve();
  await settle();
  checkDestination(page, 'new_session');
  page.hostForeground = false;
  tap('usage');
  assert.ok(page.pendingDeepLink);
  page.hostForeground = true;
  page.syncHostForeground();
  checkDestination(page, 'usage');
});

test('a shortcut on a company server explains the restriction and never replays', async () => {
  const { page, policy, store, tap, restored, instanceStore, messages } = phone();
  page.account.status = 'signedIn';
  page.aboutToAppear();
  page.hostForeground = false;
  tap('usage');
  tap('new_session');
  assert.ok(page.pendingDeepLink);
  restored.resolve();
  await settle();
  assert.ok(page.pendingDeepLink);
  page.security.locked = true;
  page.hostForeground = true;
  page.syncHostForeground();
  page.splashActive = true;
  page.security.locked = false;
  page.onSecurityChange();
  assert.ok(page.pendingDeepLink);
  page.instanceState.gate = 'recovery';
  page.splashActive = false;
  page.consumeDeepLink();
  assert.ok(page.pendingDeepLink);
  policy.isPrivateInstance = true;
  page.instanceState.gate = '';
  page.onInstanceStateChanged();
  assert.equal(page.pendingDeepLink, '');
  assert.match(messages.at(-1), /official/i);
  for (const kind of shortcuts) {
    tap(kind);
    assert.equal(page.pendingDeepLink, '');
  }
  assert.equal(messages.length, 1 + shortcuts.length);
  const personal = Promise.withResolvers();
  store.handleInstanceSwitched = () => personal.promise;
  policy.isPrivateInstance = false;
  instanceStore.onInstanceSwitched();
  page.onInstanceStateChanged();
  assert.equal(page.pendingDeepLink, '');
  store.hosts = [{ id: 'A' }];
  personal.resolve();
  await settle();
  assert.deepEqual(page.navStack, []);
  assert.equal(page.currentTab, 0);
  assert.equal(store.pairing.active, false);
});

test('a new shortcut while returning to the official service waits for the computers', async () => {
  const { page, store, tap, restored, instanceStore } = phone();
  page.account.status = 'signedIn';
  page.aboutToAppear();
  restored.resolve();
  await settle();
  const switching = Promise.withResolvers();
  store.handleInstanceSwitched = () => switching.promise;
  instanceStore.onInstanceSwitched();
  tap('new_session');
  assert.ok(page.pendingDeepLink);
  store.hosts = [{ id: 'A' }];
  switching.resolve();
  await settle();
  checkDestination(page, 'new_session');
});

test('scan uses the pairing sheet once, ignores injected data and discards a result after closing', async () => {
  const { page, store, restored, accountSession, securityLock, tap } = phone();
  page.account.status = 'signedOut';
  page.aboutToAppear();
  restored.resolve();
  await settle();
  const scans = [];
  const submitted = [];
  store.submitPairingLink = async value => submitted.push(value);
  const { PairingSheet } = load('pages/PairingSheet.ets', {
    accountSession, securityLock, canScanQr: () => true,
    scanPairingQrDetailed() {
      const scan = Promise.withResolvers();
      scans.push(scan);
      return scan.promise;
    },
  });
  tap('scan_pair');
  const sheet = open(PairingSheet, {
    store, scanRequested: store.pairingScanRequested, getUIContext: () => ({ getHostContext: () => ({}) }),
  });
  assert.equal(scans.length, 1);
  assert.equal(store.pairingScanRequested, false);
  tap('scan_pair');
  sheet.consumeScanRequest();
  assert.equal(scans.length, 1);
  assert.deepEqual(submitted, []);
  scans[0].resolve({ status: 'cancelled' });
  await settle();
  tap('scan_pair');
  sheet.consumeScanRequest();
  scans[1].resolve({ status: 'ok', rawValue: 'only from scanner' });
  await settle();
  assert.deepEqual(submitted, ['only from scanner']);
  tap('scan_pair');
  sheet.consumeScanRequest();
  accountSession.sessionGeneration++;
  scans[2].resolve({ status: 'ok', rawValue: 'previous account' });
  await settle();
  tap('scan_pair');
  sheet.consumeScanRequest();
  securityLock.isLocked = true;
  scans[3].resolve({ status: 'ok', rawValue: 'locked' });
  await settle();
  securityLock.isLocked = false;
  tap('scan_pair');
  sheet.consumeScanRequest();
  store.closePairingSheet();
  store.openPairingSheet();
  scans[4].resolve({ status: 'ok', rawValue: 'late' });
  await settle();
  assert.deepEqual(submitted, ['only from scanner']);
});
