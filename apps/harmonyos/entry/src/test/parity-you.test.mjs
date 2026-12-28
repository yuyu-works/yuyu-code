import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { resolveEffectiveDeviceName } from '../main/ets/state/DeviceNameModel.ts';
import { formatBytes } from '../main/ets/state/DeviceCache.ts';
import { yuyuInstanceCopy } from '../main/ets/yuyu/YuyuInstanceText.ts';
import { partsWords } from '../main/ets/yuyu/YuyuParityText.ts';
import { voiceText } from '../main/ets/yuyu/YuyuVoiceText.ts';
import { youLanguageName, youWords } from '../main/ets/yuyu/parity/YuyuYouText.ts';
import * as model from '../main/ets/yuyu/parity/YuyuYouModel.ts';

const policy = { isPrivateInstance: false, allowOfficialAccount: true, allowOfficialRelay: true,
  allowOfficialWebsiteLinks: true, allowVendorPush: true, allowExternalAvatars: true,
  allowDeviceListManagement: true, allowPublicUpdateCheck: true };
const signedOut = { ...kit.initialAccountState(), status: 'signedOut' };
const signedIn = { ...signedOut, status: 'signedIn', instanceId: 'current', reading: {
  account: { id: 'user', name: 'River', email: 'person@example.org', avatarUrl: 'https://example.org/photo' },
  plan: { name: 'Example plan' },
} };

test('the account header distinguishes a read in progress, failure, offline, signed out and signed in', () => {
  const profile = account => model.youProfile(account, 'current', 'Test', policy, 'en');
  assert.equal(profile(kit.initialAccountState()).state, 'reading');
  assert.equal(profile({ ...signedIn, reading: null }).state, 'failed');
  assert.equal(profile({ ...signedOut, error: 'storage' }).state, 'failed');
  assert.equal(profile({ ...signedIn, error: 'network' }).state, 'offline');
  assert.equal(profile(signedOut).state, 'empty');
  assert.equal(profile(signedIn).state, 'ready');
  assert.equal(profile(signedIn).note, 'person@example.org');
  assert.equal(profile(signedIn).value, 'Example plan');
  const switched = profile({ ...signedIn, instanceId: 'previous' });
  assert.equal(switched.state, 'reading');
  assert.equal(switched.id, '');
  const stale = profile({ ...signedIn, reading: { ...signedIn.reading, instanceId: 'previous' } });
  assert.equal(stale.state, 'reading');
  assert.equal(stale.name, '');
  const company = model.youProfile(signedIn, 'current', 'Office', { ...policy, isPrivateInstance: true }, 'en');
  assert.equal(company.avatar, '');
  assert.match(company.note, /Office/);
  assert.doesNotMatch(JSON.stringify(company), /example.org|Example plan/);
});

function host(id, signal = 'connected') {
  return { id, signal, connection: signal === 'connected' ? 'relay' : 'offline' };
}

test('the relay sees both computers while a missing or failed Star request is local to its host', () => {
  const data = { hosts: [host('a', 'unreachable'), host('b')], selectedHostId: 'a',
    starStateByHost: { a: { ghInstalled: true, ghAccount: 'away' }, b: { ghInstalled: true, ghAccount: 'working' } } };
  const read = () => model.youConnections(data.hosts, data.starStateByHost, data.selectedHostId);
  assert.deepEqual(read().hosts.map(row => row.id), ['a', 'b']);
  assert.equal(read().via, 'b');
  data.hosts[0] = host('a');
  data.starStateByHost.a = { gh: false };
  assert.equal(read().via, 'b');
  data.starStateByHost.a = { ghInstalled: true, ghAccount: 'preferred' };
  assert.equal(read().via, 'a');
  data.hosts[0].connectionReason = 'other_account';
  assert.equal(read().via, 'b');
  delete data.starStateByHost.b;
  assert.equal(read().via, '');
  assert.equal(data.selectedHostId, 'a');
});

test('device settings keep the iPhone order, and the server is opt-in', () => {
  const rows = ['notifications', 'appearance', 'input', 'voice', 'language', 'security', 'storage',
    'server', 'connection', 'name'];
  assert.deepEqual(model.youDeviceRows(true), rows);
  assert.deepEqual(model.youDeviceRows(false), rows.filter(key => key !== 'server'));
  assert.deepEqual(model.youHelpRows(), ['help', 'report', 'whatsNew', 'about']);
  assert.equal(model.youStarAllowed(policy, true), true);
  assert.equal(model.youStarAllowed({ ...policy, isPrivateInstance: true }, true), false);
  assert.equal(model.youStarAllowed({ ...policy, allowOfficialWebsiteLinks: false }, true), false);
});

const { stringsFor } = load('theme/Strings.ets');
const parts = {
  ...kit, ...model, youLanguageName, youWords, yuyuInstanceCopy, partsWords, formatBytes, resolveEffectiveDeviceName, voiceText,
  ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }),
  ...load('theme/HostAdminStrings.ets'), ...load('theme/ProvidersThemesStrings.ets'), ...load('theme/SessionStrings.ets'),
  scaledFont: (n, index) => n * index / 2, $r: name => name, getAppVersionName: () => '1.0',
  securityLock: { lockCount: 0, isLocked: false }, emptySecuritySnapshot: () => ({ loaded: false }),
  emptyInstanceSnapshot: () => ({ activeId: 'current', activeInstance: { name: 'Office' }, policy: { ...policy } }),
  emptyRelaySnapshot: () => ({ relayOn: true, ownRows: [] }),
  accountMessage: () => 'Try later',
  companyAccountView: () => ({ title: 'Office', tone: 'normal', primaryActionKind: 'signIn', primaryActionLabel: 'Sign in' }),
  ConnectionSettings: load('pages/ConnectionSettings.ets', { ...kit, relayRegions: { hostRelayStatus: () => null } })
    .ConnectionSettings.struct,
};
Object.assign(parts, load('components/GlassParts.ets', parts), { PopEntry: load('components/PopMenu.ets', parts).PopEntry });

function mount(language, account = signedOut, enabled = true, teams = false) {
  const { YuyuYouPage } = load('yuyu/parity/YuyuYouPage.ets', { ...parts, IOS_PARITY_UI: enabled, TEAM_INSTANCES: teams });
  return open(YuyuYouPage, {
    account, strings: stringsFor(language), isDark: language === 'zh-CN', palette: { ink: 'ink', desk: 'desk' },
    store: { hosts: [], selectedHostId: 'a', textSizeIndex: 2, starStateByHost: {}, shouldShowStarPrompt: () => false,
      languagePreference: 'system', chosenDeviceName: '', defaultDeviceName: () => 'Tablet' },
    scroller: { currentOffset: () => ({ yOffset: 100 }) },
  });
}

function press(page, label) {
  const hit = controls(page).find(control => control.label.includes(label));
  assert.ok(hit, label + ' in ' + textOn(page));
  hit.press();
}

test('the page stays disabled, then renders signed out and full at large sizes in both languages', () => {
  assert.equal(textOn(mount('en', signedIn, false)), '');
  for (const language of ['en', 'zh-CN']) {
    const page = mount(language);
    const s = page.strings;
    const words = youWords(language);
    const clicked = [];
    page.onAccount = action => clicked.push(action);
    page.onOpen = action => clicked.push(action);
    for (const label of [words.local, words.discover, words.signIn, words.input, words.lock, 'Tablet']) {
      assert.ok(textOn(page).includes(label), label);
    }
    assert.equal(page.setting('storage').detail, '');
    assert.equal(page.setting('security').detail, parts.sessionStrings(language).loading);
    assert.equal(page.setting('notifications').detail, '');
    assert.ok(!textOn(page).includes(yuyuInstanceCopy(language).serverSectionTitle));
    press(page, words.signIn);
    page.account = signedIn;
    page.store.hosts = [host('a', 'unreachable'), host('b')];
    page.store.textSizeIndex = 6;
    page.store.chosenDeviceName = 'My device';
    page.security = { loaded: true, enabled: true };
    page.storageBytes = 4096;
    page.notificationAccess = 'on';
    page.update = { status: 'available', currentVersion: '1.0', release: { version: '1.1' } };
    for (const label of ['River', 'Example plan', 'My device', '1.1', s.connStatusConnected, formatBytes(4096)]) {
      assert.ok(textOn(page).includes(label), label);
    }
    assert.ok(all(page, 'Text').some(row => row.fontSize?.[0] > 40));
    assert.equal(page.setting('security').detail, s.youOn);
    page.security = { loaded: true, enabled: true, readFailed: true };
    assert.equal(page.setting('security').detail, language === 'zh-CN' ? '没读到' : 'Couldn’t read');
    assert.equal(page.setting('notifications').detail, s.youOn);
    const order = ['account', ...model.youDeviceRows(false), ...model.youHelpRows()];
    for (const target of order) press(page, page.setting(target).title);
    page.menu()[0].action();
    page.menu().find(row => row.danger).action();
    assert.deepEqual(clicked, ['signIn', ...order, 'appIcon', 'signOut']);
    all(page, 'Scroll')[0].onDidScroll[0]();
    assert.ok(page.compact);
    page.strings = stringsFor(language === 'en' ? 'zh-CN' : 'en');
    assert.ok(!textOn(page).includes(words.input));
    assert.equal(page.store.selectedHostId, 'a');
  }
});

test('a signed-out company profile shows the active server host below its name', () => {
  const page = mount('en', { ...signedOut, mode: 'self-hosted', instanceId: 'current' }, true, true);
  page.instance.policy = { ...policy, isPrivateInstance: true };
  page.instance.activeInstance = { name: 'Office', origin: 'https://work.example.org:8443' };
  assert.match(textOn(page), /Office work\.example\.org:8443/);
  assert.doesNotMatch(textOn(page), /https:\/\//);
  page.instance.activeInstance = { name: 'Studio', origin: 'https://studio.example.org' };
  assert.match(textOn(page), /Studio studio\.example\.org/);
  assert.doesNotMatch(textOn(page), /work\.example\.org/);
  page.account = { ...signedIn, mode: 'self-hosted' };
  assert.doesNotMatch(textOn(page), /studio\.example\.org/);
});

test('switching servers drops stale actions and respects company restrictions', () => {
  const page = mount('en', signedIn, true, true);
  const actions = [];
  page.onOpen = target => actions.push(target);
  page.onStar = hostId => actions.push(hostId);
  page.onAccount = action => actions.push(action);
  page.store.hosts = [host('a', 'unreachable'), host('b')];
  page.store.starStateByHost.b = { ghInstalled: true, ghAccount: 'working' };
  page.store.shouldShowStarPrompt = () => true;
  press(page, page.strings.youStarButton);
  const stale = page.menu().find(row => row.danger);
  page.instance.activeId = 'other';
  stale.action();
  assert.ok(!textOn(page).includes(page.strings.youStarButton));
  assert.ok(!textOn(page).includes('River'));
  page.instance.policy = { ...policy, isPrivateInstance: true, allowVendorPush: false, allowPublicUpdateCheck: false,
    allowOfficialRelay: false };
  page.account = { ...signedIn, instanceId: 'other', mode: 'self-hosted' };
  page.update = { status: 'available', currentVersion: '1.0', release: { version: '1.1' } };
  const copy = textOn(page);
  assert.ok(copy.includes('Office'));
  assert.ok(copy.includes(youWords('en').inApp));
  assert.ok(!copy.includes(page.strings.youStarButton));
  assert.doesNotMatch(copy, /example.org|Example plan|1\.1/);
  press(page, yuyuInstanceCopy('en').serverSectionTitle);
  press(page, page.strings.youAbout);
  assert.deepEqual(actions, ['b', 'server', 'about']);
});

test('loading and failure do not offer an empty account or a disallowed sign-in', () => {
  const page = mount('zh-CN', kit.initialAccountState());
  const words = youWords('zh-CN');
  assert.ok(!textOn(page).includes(words.local));
  page.account = { ...signedOut, error: 'storage' };
  assert.ok(!textOn(page).includes(words.local));
  const actions = [];
  page.onAccount = action => actions.push(action);
  page.menu().find(row => row.danger).action();
  press(page, page.strings.retry);
  assert.deepEqual(actions, ['clearSignIn', 'retry']);
  page.account = signedOut;
  page.instance.policy = { ...policy, allowOfficialAccount: false };
  assert.ok(!textOn(page).includes(page.strings.retry));
  assert.ok(!textOn(page).includes(words.signIn));
});

test('sign-in progress opens Account and binding errors offer device management only on the official instance', () => {
  for (const language of ['en', 'zh-CN']) {
    const page = mount(language, { ...signedOut, status: 'signingIn', busy: true });
    const events = [];
    page.onOpen = key => events.push(key);
    page.onManageDevices = () => events.push('devices');
    page.onAccount = action => events.push(action);
    press(page, page.strings.navAccount);
    press(page, page.strings.actionCancel);
    for (const error of ['device_limit', 'revocation']) {
      page.account = { ...signedOut, error };
      press(page, kit.YUYU_HOST);
    }
    assert.deepEqual(events, ['account', 'cancel', 'devices', 'devices']);
    page.instance.policy.isPrivateInstance = true;
    assert.ok(!textOn(page).includes(kit.YUYU_HOST));
  }
});

test('old star buttons cannot act for a replacement GitHub account', () => {
  const page = mount('en');
  page.store.hosts = [host('a')];
  page.store.shouldShowStarPrompt = () => true;
  page.store.starStateByHost = { a: { ghInstalled: true, ghAccount: 'before' } };
  const events = [];
  page.onStar = id => events.push(id);
  const star = controls(page).find(c => c.label.includes(page.strings.youStarButton));
  page.store.starStateByHost.a.ghAccount = 'after';
  star.press();
  assert.deepEqual(events, []);
});

test('a displayed account action cannot carry over to a later sign-in or an unlocked screen', () => {
  const page = mount('en', signedIn);
  const events = [];
  page.onAccount = intent => events.push(intent);
  page.actionKey = 'first';
  const signOut = page.menu().find(row => row.danger);
  page.actionKey = 'next';
  signOut.action();
  page.account = { ...signedOut, status: 'signingIn', busy: true };
  const cancel = controls(page).find(c => c.label === page.strings.actionCancel);
  page.actionKey = 'third';
  cancel.press();
  page.account = signedOut;
  const signIn = controls(page).find(c => c.label === youWords('en').signIn);
  parts.securityLock.lockCount++;
  signIn.press();
  assert.deepEqual(events, []);
  press(page, youWords('en').signIn);
  assert.deepEqual(events, ['signIn']);
});
