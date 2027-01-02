import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, mountedComponents, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { BackSteps } from '../main/ets/state/BackSteps.ts';
import * as choiceMenu from '../main/ets/state/ChoiceMenuModel.ts';
import { yuyuInstanceCopy } from '../main/ets/yuyu/YuyuInstanceText.ts';
import * as splashScene from '../main/ets/components/LaunchSplashScene.ts';
import * as seaLayout from '../main/ets/components/OnboardingSeaLayout.ts';
import * as welcome from '../main/ets/yuyu/parity/YuyuWelcomeSteps.ts';
import { openApp } from './app-store.mjs';

const account = ['welcome', 'choose', 'computers'];
const local = ['welcome', 'choose', 'localNetwork'];

test('only known step paths persist, with their way and back stack but no pending permission or pairing data', () => {
  for (const path of [local, [...local, 'scan'], [...local, 'scan', 'install'], account,
    [...account, 'scan', 'install'], ['welcome', 'choose', 'signIn', 'deviceLimit']]) {
    const value = welcome.savedWelcomeSteps(path);
    assert.equal(value, path.join(','));
    const restored = welcome.restoreWelcomeSteps(value);
    assert.deepEqual(restored, path);
    assert.equal(welcome.welcomeWay(restored), path[2] === 'localNetwork' ? 'local' : 'account');
  }
  assert.equal(welcome.savedWelcomeSteps([...account, 'notifications']), account.join(','));
  assert.equal(welcome.savedWelcomeSteps([...local, 'scan', 'private input']), '');
  for (const invalid of ['', 'scan', 'welcome,choose,deviceLimit', 'welcome,choose,localNetwork,scan,private input']) {
    assert.deepEqual(welcome.restoreWelcomeSteps(invalid), ['welcome']);
  }
});

test('a restored sign-in waits for the account, never retries it or keeps a signed-out account on Computers', () => {
  const signIn = ['welcome', 'choose', 'signIn'];
  assert.deepEqual(welcome.accountWelcomeSteps(account, { status: 'loading' }), account);
  assert.deepEqual(welcome.accountWelcomeSteps(account, { status: 'signedOut' }), signIn);
  assert.deepEqual(welcome.accountWelcomeSteps([...signIn, 'deviceLimit'], { status: 'signedIn' }), account);
  assert.deepEqual(welcome.accountWelcomeSteps(local, { status: 'signedIn' }), local);
});

test('the notification offer needs a paired computer with push support', () => {
  for (const host of [[], [{}], [{ pushSupported: false }], [{ pushSupported: true, connectionReason: 'removed' }],
    [{ pushSupported: true, connectionReason: 'other_account' }]]) {
    assert.equal(welcome.welcomeOffersNotifications(host), false);
  }
  assert.equal(welcome.welcomeOffersNotifications([{ pushSupported: false }, { pushSupported: true }]), true);
});

function welcomeStore(disk = new Map(), enabled = true) {
  const { store } = openApp(disk, {
    ...welcome, IOS_PARITY_UI: enabled, writeAppearancePref: (key, value) => disk.set(key, value),
    loadStoredStringPref: (key, fallback) => disk.get(key) ?? fallback,
    loadAppearancePrefs: () => ({ textSizeFollowsSystem: true }),
    themeStore: { refreshLanguage() {} }, setTextSizePinned() {}, TEXT_SCALE_STEPS: ui.TEXT_SCALE_STEPS,
    loadHomeFolds: () => ({}), loadStoredStringListPref: () => [], loadStoredOptionalBooleanPref: () => undefined,
    loadStoredBooleanPref: (_, fallback) => fallback, loadPersistedDeviceName: () => '', resolvePlanLimitDisplayMode: () => '',
    APPEARANCE_KEY_HOST_FILTER: 'host', APPEARANCE_KEY_HOME_BOT_ORDER: 'order',
    APPEARANCE_KEY_HOME_BOT_ORDER_UNSENT: 'unsent', APPEARANCE_KEY_SHOW_FINISHED_SUBAGENTS: 'finished',
  });
  store.hosts = [];
  store.hostsUnread = false;
  store.unreadableHostIds = [];
  store.effectiveAppLanguage = () => 'en';
  store.defaultDeviceName = () => 'phone';
  store.restoreCacheNotices = () => {};
  store.loadStarRecord = () => {};
  store.loadAppearance();
  return store;
}

test('a paired computer stays in the account flow until Continue, while local and legacy pairing finish', () => {
  for (const path of [account, [...account, 'scan'], [...local, 'scan'], []]) {
    const disk = new Map();
    const store = welcomeStore(disk);
    if (path.length) store.rememberWelcomeSteps(path);
    assert.equal(store.showsOnboarding, true);
    store.hosts = [{ id: 'h', pushSupported: true }];
    store.finishPairingOnboarding();
    const stays = path[2] === 'computers';
    assert.equal(store.showsOnboarding, stays);
    if (stays) {
      assert.equal(disk.get(welcome.WELCOME_PATH_KEY), path.join(','));
      store.finishOnboarding();
    }
    assert.equal(store.showsOnboarding, false);
    assert.ok(!disk.has(welcome.WELCOME_PATH_KEY));
  }
});

const { stringsFor } = load('theme/Strings.ets');
const { LIGHT_PALETTE, DARK_PALETTE } = load('theme/Palette.ets', kit);
const ui = {
  ...kit, ...welcome, ...seaLayout, ...choiceMenu, yuyuInstanceCopy,
  ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }),
  ...load('theme/Typography.ets'), ...load('theme/SystemTabletStrings.ets', kit),
  ...load('components/ChoiceMenu.ets', choiceMenu),
  TransitionEffect: { OPACITY: { animation() {} } },
  $r: key => key,
};
const signedIn = { status: 'signedIn', error: '', reading: { account: { email: 'user@example.org' } } };
const signedOut = { status: 'signedOut', error: '' };

function show({ disk = new Map(), enabled = true, teams = false, lang = 'en', state = signedOut,
  initialStep = '', dark = false, scan, permission } = {}) {
  const store = welcomeStore(disk, enabled);
  const backSteps = new BackSteps();
  const events = [];
  const session = { state, sessionGeneration: 1, signOut: () => events.push('out'), cancel: () => events.push('cancel') };
  const lock = { isLocked: false, lockCount: 0 };
  const server = { scope: 'official' };
  Object.assign(store, {
    refreshDevices: () => {}, refreshOwnRelayDevices: () => {},
    openPairingSheet: () => events.push('pair sheet'), submitPairingLink: raw => events.push(raw),
    setLanguagePreference: key => events.push(key),
  });
  const seaStage = load('components/OnboardingSeaStage.ets', ui);
  const parts = {
    ...ui, ...load('components/GlassParts.ets', ui), ...load('components/YuyuControls.ets', ui),
    ...seaStage,
    ...load('components/BackStep.ets', { backSteps }),
    IOS_PARITY_UI: enabled, TEAM_INSTANCES: teams, accountMessage: () => '',
    emptyNotificationSnapshot: () => ({ enabled: false, permissionRequested: false, prefs: {} }),
    notificationController: { refreshPermission() {}, requestPermission: permission ?? (async () => events.push('permission')),
      setRequestsEnabled: value => events.push(['requests', value]) },
    instanceStore: { activePolicy: () => ({}), markServerChosen() {}, activeScopeKey: () => server.scope },
    accountSession: session, securityLock: lock,
    signInAccount: () => events.push('sign in'), openAccountDevices: async () => events.push('devices'),
    confirmAccountSignOut: async () => events.push('confirm sign out'),
    isValidPairingInput: text => text.startsWith('pair:'), scanPairingQrDetailed: scan ??
      (async () => ({ status: 'ok', rawValue: 'pair:scanned' })),
  };
  const { YuyuWelcomePage } = load('yuyu/parity/YuyuWelcomePage.ets', parts);
  const emptyAccountComputers = () => ({ status: 'loading', computers: [] });
  const { AccountComputersSection } = load('components/AccountComputersSection.ets', {
    ...parts, emptyAccountComputers, emptyOwnRelayDiscoverySummary: () => ({ configured: false }),
    emptyOwnRelayComputers: () => ({ computers: [] }), sessionStrings: () => ({ loading: 'Loading' }),
  }, { get account() { return page.account; }, get devices() { return page.devices; } });
  const { WelcomeView } = load('pages/WelcomeView.ets', {
    ...parts, YuyuWelcomePage, emptyAccountComputers, AccountComputersSection,
  });
  const page = open(WelcomeView, {
    store, initialStep, strings: stringsFor(lang), palette: dark ? DARK_PALETTE : LIGHT_PALETTE,
    isDark: dark, account: state, getUIContext: () => ({ getHostContext: () => ({}) }),
    onOpenAddCompanyServer: () => events.push('server'), onTeamInvite: () => events.push('team'),
  });
  const find = label => controls(page).find(c => c.label === label || c.label.includes(label));
  const tap = label => {
    const button = find(label);
    assert.ok(button, 'Missing ' + label + ' in ' + textOn(page));
    button.press();
    textOn(page);
  };
  textOn(page);
  return { store, disk, page, backSteps, events, find, tap, s: ui.systemTabletStrings(lang), session, lock, server, seaStage, welcomePage: { YuyuWelcomePage } };
}

test('the switch leaves the original welcome, language and choice controls untouched', () => {
  const disk = new Map([[welcome.WELCOME_PATH_KEY, account.join(',')]]);
  const { page, tap, s, events } = show({ disk, enabled: false });
  assert.equal(all(page, 'YuyuWelcomePage').length, 0);
  assert.equal(all(page, 'GlassButton').length, 0);
  tap('English');
  tap(s.onbGetStarted);
  tap(s.onbWayLocalTitle);
  tap(s.onbContinue);
  assert.deepEqual(page.stepStack, local);
  assert.deepEqual(events, ['en']);
  assert.equal(disk.get(welcome.WELCOME_PATH_KEY), account.join(','));
});

test('the choice page gates the company and team links and the system back step goes home', () => {
  for (const teams of [false, true]) {
    const { page, find, tap, events, backSteps, s, disk } = show({ lang: 'zh-CN', dark: true, teams });
    tap(s.onbGetStarted);
    assert.equal(find(s.onbContinue), undefined);
    const server = yuyuInstanceCopy('zh-CN').welcomeCompanyServerTitle;
    assert.equal(!!find(server), teams);
    assert.equal(!!find('查看团队邀请'), teams);
    if (teams) {
      tap(server);
      tap('查看团队邀请');
      assert.deepEqual(events, ['server', 'team']);
    }
    assert.equal(backSteps.back(), true);
    assert.ok(textOn(page).includes(page.strings.onbWelcomeTitle));
    assert.equal(backSteps.back(), false);
    assert.equal(disk.size, 0);
  }
});

test('local scan and install keep the original manual and camera actions, only the steps survive a restart', async () => {
  const { page, tap, s, disk, events } = show();
  tap(s.onbGetStarted);
  tap(s.onbWayLocalTitle);
  tap(s.onbContinue);
  assert.ok(textOn(page).includes(s.onbLocalNetTitle));
  tap(s.onbContinue);
  assert.equal(all(page, 'OwnRelayDiscoveryCard').length, 1);
  all(page, 'TextArea')[0].onChange[0](' pair:typed ');
  tap(page.strings.onbPairComputer);
  assert.deepEqual(events, ['pair sheet', 'pair:typed']);
  tap(s.onbNoKettuYet);
  assert.ok(textOn(page).includes(s.onbInstallLeadLocal));
  assert.deepEqual([...disk.values()], [[...local, 'scan', 'install'].join(',')]);
  const next = show({ disk });
  assert.ok(textOn(next.page).includes(s.onbInstallTitle));
  next.tap(s.onbIveInstalledIt);
  assert.deepEqual(next.page.stepStack, [...local, 'scan']);
  assert.equal(next.page.pairingInput, '');
  assert.deepEqual(next.events, []);
  next.tap(s.onbScanCodeAction);
  await Promise.resolve();
  assert.deepEqual(next.events, ['pair sheet', 'pair:scanned']);
  next.store.hosts = [{ id: 'h', pushSupported: true }];
  next.store.finishPairingOnboarding();
  assert.equal(next.store.showsOnboarding, false);
  assert.equal(disk.size, 0);
});

test('a local scan cannot write input or pair after Back and a change of account', async () => {
  const camera = Promise.withResolvers();
  const { page, tap, s, backSteps, events, session } = show({ scan: () => camera.promise });
  tap(s.onbGetStarted);
  tap(s.onbWayLocalTitle);
  tap(s.onbContinue);
  tap(s.onbContinue);
  all(page, 'TextArea')[0].onChange[0]('pair:typed');
  tap(s.onbScanCodeAction);
  assert.equal(backSteps.back(), true);
  page.account = session.state = signedIn;
  session.sessionGeneration++;
  textOn(page);
  assert.deepEqual(page.stepStack, local);
  camera.resolve({ status: 'ok', rawValue: 'pair:late' });
  await Promise.resolve();
  assert.deepEqual(events, []);
  assert.equal(page.pairingInput, 'pair:typed');
});

test('a scanner result belongs only to the original visit, account, server and lock interval', async () => {
  for (const change of ['visit', 'server', 'account', 'generation', 'lock', 'page']) {
    const disk = new Map([[welcome.WELCOME_PATH_KEY, [...local, 'scan'].join(',')]]);
    const camera = Promise.withResolvers();
    const { page, events, session, server, lock } = show({ disk, scan: () => camera.promise });
    const pending = page.scan();
    if (change === 'visit') {
      page.goBack();
      page.pushStep('scan');
    }
    if (change === 'server') server.scope = 'other';
    if (change === 'account') session.state = signedIn;
    if (change === 'generation') session.sessionGeneration++;
    if (change === 'lock') lock.lockCount++;
    if (change === 'page') page.aboutToDisappear();
    camera.resolve({ status: 'ok', rawValue: 'pair:old' });
    await pending;
    assert.deepEqual(events, [], change);
    assert.equal(page.pairingInput, '', change);
  }
});

test('a later pairing attempt invalidates the camera even after the sheet closes on the same step', async () => {
  for (const cancel of [false, true]) {
    const disk = new Map([[welcome.WELCOME_PATH_KEY, [...local, 'scan'].join(',')]]);
    const camera = Promise.withResolvers();
    const { page, store, events } = show({ disk, scan: () => camera.promise });
    page.pairingInput = 'pair:current';
    const pending = page.scan();
    // A link opened outside the welcome page goes through the store without changing steps.
    delete store.openPairingSheet;
    store.openPairingSheet();
    const discarded = [];
    store.pendingPair = { discardPairing: async () => discarded.push('new') };
    if (cancel) store.closePairingSheet();
    camera.resolve({ status: 'ok', rawValue: 'pair:old' });
    await pending;
    assert.deepEqual(discarded, cancel ? ['new'] : []);
    assert.equal(store.pairing.active, !cancel);
    assert.equal(page.pairingInput, 'pair:current');
    assert.deepEqual(events, []);
  }
});

test('a superseded camera response cannot replace a newer scan or show an old error', async () => {
  const disk = new Map([[welcome.WELCOME_PATH_KEY, [...local, 'scan'].join(',')]]);
  const camera = Promise.withResolvers();
  let first = true;
  const { page, events } = show({ disk, scan: () => first ? camera.promise :
    Promise.resolve({ status: 'ok', rawValue: 'pair:new' }) });
  const pending = page.scan();
  first = false;
  await page.scan();
  camera.resolve({ status: 'permission_denied' });
  await pending;
  assert.equal(page.scanBannerError, '');
  assert.deepEqual(events, ['pair sheet', 'pair:new']);
  assert.equal(page.pairingInput, 'pair:new');
});

test('a late permission result cannot finish onboarding after leaving Notifications or changing owner', async () => {
  for (const change of ['back', 'server', 'lock', 'account', 'page']) {
    const disk = new Map([[welcome.WELCOME_PATH_KEY, account.join(',')]]);
    const permission = Promise.withResolvers();
    const { page, store, tap, s, backSteps, server, lock, session } =
      show({ disk, state: signedIn, permission: () => permission.promise });
    store.hosts = [{ id: 'h', pushSupported: true }];
    tap(s.onbContinue);
    assert.equal(page.currentStep(), 'notifications');
    tap(s.onbNotifTurnOn);
    if (change === 'back') assert.equal(backSteps.back(), true);
    if (change === 'server') server.scope = 'other';
    if (change === 'lock') lock.lockCount++;
    if (change === 'account') session.sessionGeneration++;
    if (change === 'page') page.aboutToDisappear();
    permission.resolve();
    await Promise.resolve();
    assert.equal(store.showsOnboarding, true, change);
    assert.equal(disk.get(welcome.WELCOME_PATH_KEY), account.join(','), change);
  }
});

test('sign-in, cancellation and device limit use the original actions, and a retry can reach Computers', () => {
  const { page, tap, s, events, disk } = show();
  tap(s.onbGetStarted);
  tap(s.onbWayAccountTitle);
  tap(s.onbContinue);
  tap(s.onbContinueWithKettu);
  page.account = { ...signedOut, status: 'signingIn' };
  tap(s.onbCancel);
  page.account = { ...signedOut, error: 'device_limit' };
  tap(s.onbManageDevices);
  tap(s.onbTryAgain);
  assert.deepEqual(events, ['sign in', 'cancel', 'devices', 'sign in']);
  const limit = show({ disk: new Map(disk) });
  assert.ok(textOn(limit.page).includes(s.onbDeviceLimitTitle));
  limit.tap(s.onbUseLocalInstead);
  assert.deepEqual(limit.page.stepStack, local);
  assert.deepEqual(limit.events, []);
  page.account = signedIn;
  assert.ok(textOn(page).includes('user@example.org'));
  assert.deepEqual(page.stepStack, account);
  assert.equal(all(page, 'AccountComputersSection').length, 1);
  tap('Sign out');
  assert.equal(events.at(-1), 'confirm sign out');
  tap(s.onbInstallRowTitle);
  assert.ok(textOn(page).includes(s.onbInstallLeadAccount));
  tap('back');
  tap(s.onbScanCodeRowTitle);
  assert.deepEqual(page.stepStack, [...account, 'scan']);
});

test('a restored account path waits for sign-in state and never replays a pending action', () => {
  const path = [...account, 'scan', 'install'];
  const disk = new Map([[welcome.WELCOME_PATH_KEY, path.join(',')]]);
  const { page, s, events, tap } = show({ disk, state: kit.initialAccountState() });
  assert.deepEqual(page.stepStack, path);
  page.account = signedOut;
  textOn(page);
  assert.ok(textOn(page).includes(s.onbSignInTitle));
  assert.equal(disk.get(welcome.WELCOME_PATH_KEY), 'welcome,choose,signIn');
  assert.deepEqual(events, []);
  page.account = { ...signedOut, error: 'storage' };
  tap('Clear saved sign-in');
  assert.deepEqual(events, ['out']);
  const resumed = show({ disk, state: signedIn });
  assert.deepEqual(resumed.page.stepStack, account);
  assert.deepEqual(resumed.events, []);
});

test('the account scanner returns to the same scan after install, then offers only a supported notification', () => {
  for (const granted of [false, true]) {
    const disk = new Map([[welcome.WELCOME_PATH_KEY, account.join(',')]]);
    const { page, store, events, s, tap, find, backSteps } = show({ disk, state: signedIn });
    tap(s.onbScanCodeRowTitle);
    all(page, 'TextArea')[0].onChange[0]('pair:pending');
    tap(s.onbNoKettuYet);
    assert.equal(backSteps.back(), true);
    assert.ok(textOn(page).includes(s.onbScanStepsTitle));
    assert.equal(page.pairingInput, 'pair:pending');
    store.hosts = [{ id: 'h', pushSupported: true }];
    store.finishPairingOnboarding();
    page.notifState = { enabled: granted, permissionRequested: true, prefs: {} };
    tap(s.onbContinue);
    assert.deepEqual(page.stepStack, [...account, 'scan', 'notifications']);
    assert.equal(find(s.onbNotifTurnOn), undefined);
    assert.equal(textOn(page).includes(s.onbNotifDeniedNote), !granted);
    assert.equal(disk.get(welcome.WELCOME_PATH_KEY), [...account, 'scan'].join(','));
    tap(s.onbDone);
    assert.deepEqual(events, []);
    assert.equal(disk.size, 0);
    assert.equal(store.showsOnboarding, false);
  }
});

test('an explicit preview never overwrites first-run progress', () => {
  const disk = new Map([[welcome.WELCOME_PATH_KEY, local.join(',')]]);
  const { page, tap, s } = show({ disk, state: signedIn, initialStep: 'choose' });
  assert.deepEqual(page.stepStack, ['welcome', 'choose']);
  tap(s.onbContinue);
  assert.deepEqual(page.stepStack, account);
  assert.equal(disk.get(welcome.WELCOME_PATH_KEY), local.join(','));
});

test('Continue consults current support, and a restart before permission checks the computers again', async () => {
  for (const pushSupported of [false, true]) {
    const { page, store, disk, tap, find, s, events } = show({ state: signedIn });
    tap(s.onbGetStarted);
    tap(s.onbContinue);
    assert.equal(find(s.onbContinue), undefined);
    store.hosts = [{ id: 'h', pushSupported }];
    store.finishPairingOnboarding();
    tap(s.onbContinue);
    if (pushSupported) {
      assert.ok(textOn(page).includes(s.onbNotifTitle));
      assert.equal(disk.get(welcome.WELCOME_PATH_KEY), account.join(','));
      const next = show({ disk: new Map(disk), state: signedIn });
      assert.deepEqual(next.page.stepStack, account);
      assert.deepEqual(next.events, []);
      all(page, 'Toggle')[0].onChange[0](true);
      tap(s.onbNotifTurnOn);
      await Promise.resolve();
      assert.deepEqual(events, [['requests', true], 'permission']);
    } else {
      assert.deepEqual(events, []);
    }
    assert.equal(store.showsOnboarding, false);
    assert.equal(disk.size, 0);
  }
});

test('a late account read cannot change the restored local install instructions', () => {
  const path = [...local, 'scan', 'install'];
  const disk = new Map([[welcome.WELCOME_PATH_KEY, path.join(',')]]);
  const { page, s, tap, events } = show({ disk, state: kit.initialAccountState() });
  page.account = signedIn;
  textOn(page);
  assert.ok(textOn(page).includes(s.onbInstallLeadLocal));
  tap(s.onbIveInstalledIt);
  assert.deepEqual(page.stepStack, [...local, 'scan']);
  assert.deepEqual(events, []);
});

test('the greeting fits the clipped picture on a 320 vp phone and keeps its wide position', () => {
  const { page } = show({ lang: 'zh-CN' });
  assert.match(page.strings.onbGreeting, /你好/);
  for (const height of [600, 900]) {
    page.viewportHeight = height;
    page.stageWidth = 320 - 48;
    for (const width of [155, 310]) {
      page.bubbleWidth = width;
      const bubble = textNodes(page).find(node => node.text === page.strings.onbGreeting).set;
      const x = bubble.position[0].x;
      assert.ok(x >= 10);
      assert.ok(x + Math.min(width, bubble.constraintSize[0].maxWidth) <= page.stageWidth - 10);
    }
    page.stageWidth = 400;
    page.bubbleWidth = 150;
    const wideLeft = page.greetingLeft();
    assert.ok(wideLeft >= 10 && wideLeft + 150 <= page.stageWidth - 10);
    assert.ok(wideLeft < seaLayout.arriveBoatCenterX(400, page.welcomeStageHeight()));
  }
});

function walkSourceFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkSourceFiles(full, out);
    else if (entry.name.endsWith('.ets') || entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

test('every welcome step uses the expected sea illustration, keeps boats visible, and removes fox/snow references', () => {
  const expected = {
    welcome: 'arrive',
    choose: 'light',
    signIn: 'calm',
    deviceLimit: 'calm',
    computers: 'harbor',
    install: 'calm',
    notifications: 'calm',
    localNetwork: 'calm',
    scan: 'calm',
  };
  for (const enabled of [true, false]) {
    const { page, seaStage } = show({ enabled });
    for (const [step, scene] of Object.entries(expected)) {
      page.stepStack = step === 'welcome' ? ['welcome'] : ['welcome', step];
      page.store.onboardingStep = step === 'welcome' ? 'welcome' : 'pair';
      const stages = mountedComponents(page, seaStage.OnboardingSeaStage);
      assert.equal(stages.length, 1, `enabled=${enabled} step=${step} must render one sea stage`);
      assert.equal(stages[0].scene, scene, `enabled=${enabled} step=${step}`);
      assert.equal(seaStage.seaSceneMedia(stages[0].scene), `app.media.onboarding_sea_${scene}`);
      const seaImages = all(page, 'Image').filter(set => set.syncLoad?.[0] === false && set.autoResize?.[0] === true);
      assert.equal(seaImages.length, 1, `enabled=${enabled} step=${step} must render one sea image`);
      assert.deepEqual(seaImages[0].accessibilityLevel, ['no']);
      if (step === 'welcome') {
        // 1 sea image + 4 agent tiles (no 3D fox image).
        assert.equal(all(page, 'Image').length, 5, `enabled=${enabled} welcome image count`);
      }
      if (step === 'choose') assert.equal(all(page, 'OnboardingChooseTiles').length, 1);
      if (step === 'computers') assert.equal(all(page, 'OnboardingHarborTile').length, 1);
    }
  }

  // Framing covers every viewport without gaps and keeps the subject boat(s) inside the frame.
  const subjects = {
    arrive: [0.63, 0.70, 0.512, 0.61],
    light: [0.35, 0.41, 0.55, 0.59],
    harbor: [0.155, 0.46, 0.53, 0.573],
    calm: [0.05, 0.10, 0.45, 0.55],
  };
  for (const [scene, [sx0, sx1, sy0, sy1]] of Object.entries(subjects)) {
    for (const [w, h] of [[272, 340], [342, 340], [372, 398], [512, 340], [342, 220], [342, 165], [342, 120], [342, 110], [342, 90], [512, 120]]) {
      const f = seaLayout.computeSeaFrame(scene, w, h);
      assert.ok(Math.abs(f.width / f.height - seaLayout.SEA_ASPECT) < 1e-6);
      assert.ok(f.x <= 1e-6 && f.y <= 1e-6 && f.x + f.width >= w - 1e-6 && f.y + f.height >= h - 1e-6, `${scene} ${w}x${h} exposed backdrop`);
      assert.ok(f.x + sx0 * f.width >= -0.5 && f.x + sx1 * f.width <= w + 0.5, `${scene} ${w}x${h} clipped subject X`);
      assert.ok(f.y + sy0 * f.height >= -0.5 && f.y + sy1 * f.height <= h + 0.5, `${scene} ${w}x${h} clipped subject Y`);
    }
  }

  // LaunchSplash ignores landsInSnow and always dissolves upward.
  for (const reduceMotion of [false, true]) {
    const withSnow = splashScene.evaluateSplashFrame(0.85, true, reduceMotion, 390, 844);
    const withoutSnow = splashScene.evaluateSplashFrame(0.85, false, reduceMotion, 390, 844);
    assert.deepEqual(withSnow, withoutSnow);
  }

  // Day and night sea webp assets exist; old 3D fox image and snow stage are gone and unreferenced.
  const resRoot = fileURLToPath(new URL('../main/resources', import.meta.url));
  const etsRoot = fileURLToPath(new URL('../main/ets', import.meta.url));
  for (const name of ['arrive', 'light', 'calm', 'harbor']) {
    assert.ok(existsSync(join(resRoot, 'base/media', `onboarding_sea_${name}.webp`)), `missing day ${name}`);
    assert.ok(existsSync(join(resRoot, 'dark/media', `onboarding_sea_${name}.webp`)), `missing night ${name}`);
  }
  assert.equal(existsSync(join(resRoot, 'base/media/onboarding_fox.png')), false);
  assert.equal(existsSync(join(etsRoot, 'components/OnboardingSnowStage.ets')), false);

  for (const file of walkSourceFiles(etsRoot)) {
    const content = readFileSync(file, 'utf8');
    assert.ok(!content.includes('onboarding_fox'), `stale onboarding_fox reference in ${file}`);
    assert.ok(!content.includes('OnboardingSnowStage'), `stale OnboardingSnowStage reference in ${file}`);
  }
  for (const rel of ['components/LaunchSplash.ets', 'pages/Index.ets', 'components/NewSessionBlocks.ets', 'yuyu/parity/YuyuNewSessionPage.ets']) {
    const content = readFileSync(join(etsRoot, rel), 'utf8');
    assert.ok(content.includes('YuyuFish'), `expected YuyuFish in ${rel}`);
  }
});

function unpairedStore(accountSession, deps = {}) {
  const { store } = openApp(new Map(), { accountSession, ...deps });
  store.hosts = [];
  store.clients.clear();
  store.connections.clear();
  store.closePairingSheet = () => {};
  return store;
}

test('offline discovery settles even when every failure publishes a new signed-in snapshot', async () => {
  const { page, tap, s } = show({ state: kit.initialAccountState(), lang: 'zh-CN' });
  const reading = { account: { id: 'one', email: 'one@example.invalid' }, subscription: { status: 'active' } };
  const vault = { read: () => JSON.stringify({ reading, refreshToken: 'saved', pending: null }), write() {} };
  let requests = 0;
  let publications = 0;
  let online = false;
  let lists = 0;
  const service = new kit.AccountService({
    async request(path) {
      requests++;
      if (!online) throw new Error('offline');
      if (path === '/api/v1/me/clients') {
        lists++;
        return { status: 200, body: '{"clients":[]}' };
      }
      return { status: 200, body: JSON.stringify({ access_token: 'access', refresh_token: 'new', expires_in: 3600 }) };
    },
  });
  const session = new kit.AccountSession(service, vault, {}, state => {
    // Bound a broken feedback loop so a regression fails without starving the test runner.
    if (++publications > 64) return;
    store.accountChanged();
    page.account = state;
    textOn(page);
  });
  const relayRegions = {
    accountChanged() {}, registerOwnRelays() {}, relayOn: true,
    discoveryEndpoints: () => [{ url: kit.RELAY_URL }],
    mainCredential: () => session.mainRelayCredential(), relayCredentialCheck: () => ({ canSend: () => true }),
  };
  const computers = load('state/AccountComputers.ets', {
    ...kit, accountSession: session, relayRegions,
    http: { RequestMethod: {}, HttpDataType: {}, createHttp: () => ({
      request: async () => ({ responseCode: 200, result: '{"hosts":[]}' }), destroy() {},
    }) },
    AppStorage: { get: () => page.devices, setOrCreate: (_, state) => { page.devices = state; } },
  });
  const store = unpairedStore(session, {
    relayRegions, refreshAccountComputers: computers.refreshAccountComputers, refreshOwnRelayComputers() {},
  });
  page.store.refreshDevices = () => store.refreshDevices();
  assert.ok(session.initialize());
  for (let i = 0; i < 40; i++) await Promise.resolve();
  const first = requests;
  assert.ok(first > 0 && publications > 1);
  for (let i = 0; i < 80; i++) await Promise.resolve();
  assert.equal(requests, first);
  assert.ok(publications < 64);
  assert.equal(page.devices.status, 'unavailable');
  assert.ok(textOn(page).includes(page.strings.acctUnreachable));
  tap(s.onbGetStarted);
  assert.deepEqual(page.stepStack, ['welcome', 'choose']);
  page.goBack();
  online = true;
  store.networkChanged(false);
  for (let i = 0; i < 80; i++) await Promise.resolve();
  assert.equal(lists, 1);
  assert.equal(page.devices.status, 'ready');
  assert.ok(!textOn(page).includes(page.strings.acctUnreachable));
});

test('welcome and host account observers share one refresh per login, switch and foreground return', () => {
  const { page, session } = show();
  const store = unpairedStore(session, { relayRegions: { accountChanged() {} } });
  const reads = [];
  page.store.refreshDevices = store.refreshDevices = () => {
    if (session.state.status === 'signedIn') reads.push(session.state.reading.account.id);
  };
  function publish(id) {
    page.account = session.state = id ? { ...signedIn, reading: { account: { id } } } : { ...signedOut };
    store.accountChanged();
    textOn(page);
  }
  publish('one');
  publish('one');
  publish('two');
  publish('two');
  publish('');
  publish('two');
  assert.deepEqual(reads, ['one', 'two', 'two']);
  store.foreground = false;
  store.setForeground(true);
  publish('two');
  assert.deepEqual(reads, ['one', 'two', 'two', 'two']);
});

test('entering Computers retries an unavailable list once per visit on the same network', async () => {
  const state = { ...signedIn, reading: { account: { id: 'one' } } };
  const { page, store, s, tap, backSteps } = show({ state, lang: 'zh-CN' });
  const failed = { owner: 'one', status: 'unavailable', computers: [] };
  page.devices = failed;
  let reads = 0;
  let online = false;
  store.refreshDevices = async () => {
    if (++reads > 3) return;
    await Promise.resolve();
    page.devices = { ...failed, status: online ? 'ready' : 'unavailable' };
    page.account = { ...state };
    textOn(page);
  };
  assert.ok(textOn(page).includes(page.strings.acctUnreachable));
  tap(s.onbGetStarted);
  assert.equal(reads, 0);
  tap(s.onbContinue);
  assert.equal(page.currentStep(), 'computers');
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assert.equal(reads, 1);
  assert.ok(textOn(page).includes(page.strings.acctUnreachable));
  assert.ok(textOn(page).includes(page.strings.retry));
  page.resumeSteps([...account]);
  online = true;
  page.account = structuredClone(state);
  textOn(page);
  assert.equal(reads, 1);
  assert.ok(backSteps.back());
  tap(s.onbContinue);
  await Promise.resolve();
  assert.equal(reads, 2);
  assert.ok(!textOn(page).includes(page.strings.acctUnreachable));
  assert.ok(backSteps.back());
  tap(s.onbContinue);
  assert.equal(reads, 2);
});

test('entering Computers never retries another account’s unavailable list or an ongoing read', () => {
  for (const [owner, status] of [['two', 'unavailable'], ['one', 'loading']]) {
    const state = { ...signedIn, reading: { account: { id: 'one' } } };
    const { page, store, s, tap } = show({ state });
    page.devices = { owner, status, computers: [] };
    store.refreshDevices = () => assert.fail('unexpected discovery');
    tap(s.onbGetStarted);
    tap(s.onbContinue);
    assert.equal(page.currentStep(), 'computers');
  }
});


test('landscape phone keeps the sea stage visible beside the text across steps and rotation', () => {
  const { page, seaStage, welcomePage } = show({ lang: 'zh-CN' });
  const welcomeRoot = all(page, 'YuyuWelcomePage')[0];
  assert.ok(welcomeRoot?.onAreaChange?.[0], 'WelcomeView should observe viewport size changes');

  // Tablet landscape (1280 x 800) on scan step: opening the keyboard shrinks the page to 1280 x 450
  // while the window stays 1280 x 800. Layout must remain vertical so the pairing TextArea is never torn down.
  page.windowWidthVp = 1280;
  page.windowHeightVp = 800;
  page.stepStack = ['welcome', 'choose', 'localNetwork', 'scan'];
  page.store.onboardingStep = 'pair';
  welcomeRoot.onAreaChange[0]({}, { width: 1280, height: 800 });
  textOn(page);
  const scanPageBefore = mountedComponents(page, welcomePage.YuyuWelcomePage)[0];
  assert.equal(scanPageBefore.isSideBySide(), false);
  const inputBefore = all(page, 'TextArea')[0];
  assert.ok(inputBefore, 'scan step should render pairing TextArea');

  // Keyboard shrinks page height to 450 while window stays 1280 x 800.
  welcomeRoot.onAreaChange[0]({}, { width: 1280, height: 450 });
  textOn(page);
  const scanPageKeyboard = mountedComponents(page, welcomePage.YuyuWelcomePage)[0];
  assert.equal(scanPageKeyboard.isSideBySide(), false, 'keyboard resize must not flip tablet landscape into side-by-side');
  assert.equal(scanPageKeyboard, scanPageBefore, 'YuyuWelcomePage instance stays mounted across keyboard resize');
  assert.equal(all(page, 'TextArea').length, 1, 'pairing TextArea stays mounted when keyboard opens');

  // Portrait/tablet vertical Actions scroll sits directly under outer Column (45% of full page height, matching dev).
  const directScrolls = all(scanPageKeyboard, 'Scroll').filter(node => node.constraintSize?.[0]?.maxHeight === '45%');
  assert.equal(directScrolls.length, 1, 'vertical Actions scroll must use 45% maxHeight');
  const outerColChildren = all(scanPageKeyboard, 'Column')[0];
  assert.ok(outerColChildren, 'expected root Column');

  // When the window actually becomes a landscape phone (844 x 390), switch to side-by-side even if pictureLimit hit 0.
  page.pictureLimit = 0;
  page.windowWidthVp = 844;
  page.windowHeightVp = 390;
  welcomeRoot.onAreaChange[0]({}, { width: 844, height: 390 });
  textOn(page);
  const sidePage = mountedComponents(page, welcomePage.YuyuWelcomePage)[0];
  assert.equal(sidePage.isSideBySide(), true, 'real 844x390 window should use side-by-side layout');

  // Landscape side inset reserves camera cutout width on both edges.
  sidePage.sideInset = 36;
  textOn(sidePage);
  const paddedSideRow = all(sidePage, 'Row').find(row => row.padding?.[0]?.left === 56 && row.padding?.[0]?.right === 56);
  assert.ok(paddedSideRow, 'side-by-side row must include SIDE_INSET_KEY on both edges');
  const paddedTopBar = all(sidePage, 'Row').find(row => row.padding?.[0]?.left === ui.BarSize.edge + 36 && row.padding?.[0]?.right === ui.BarSize.edge + 36);
  assert.ok(paddedTopBar, 'landscape top bar must include SIDE_INSET_KEY on both edges');

  for (const [step, scene] of [['welcome', 'arrive'], ['choose', 'light'], ['computers', 'harbor'], ['signIn', 'calm']]) {
    page.stepStack = step === 'welcome' ? ['welcome'] : ['welcome', step];
    page.store.onboardingStep = step === 'welcome' ? 'welcome' : 'pair';
    textOn(page);
    const stages = mountedComponents(page, seaStage.OnboardingSeaStage);
    assert.equal(stages.length, 1, `landscape step=${step} must keep the sea stage visible`);
    assert.equal(stages[0].scene, scene, `landscape step=${step} scene`);
    assert.ok(stages[0].stageHeight >= 120, `landscape step=${step} stageHeight=${stages[0].stageHeight} too small`);
  }

  // Rotate back to portrait phone (390 x 844), tablet (1024 x 768), and small landscape (640 x 320).
  page.stepStack = ['welcome'];
  page.store.onboardingStep = 'welcome';
  for (const [w, h] of [[390, 844], [1024, 768], [640, 320]]) {
    page.windowWidthVp = w;
    page.windowHeightVp = h;
    welcomeRoot.onAreaChange[0]({}, { width: w, height: h });
    textOn(page);
    const stages = mountedComponents(page, seaStage.OnboardingSeaStage);
    assert.equal(stages.length, 1, `${w}x${h} must keep the sea stage visible`);
    assert.ok(stages[0].stageHeight >= 120, `${w}x${h} stageHeight=${stages[0].stageHeight} too small`);
  }
});

test('OnboardingSeaStage decodes off the UI thread with themed backdrop and swaps only after decode completes', () => {
  const { page, seaStage } = show({ dark: false });
  const stage = mountedComponents(page, seaStage.OnboardingSeaStage)[0];
  assert.ok(stage, 'expected OnboardingSeaStage');

  const rootStack = all(stage, 'Stack')[0];
  assert.deepEqual(rootStack.backgroundColor, ['#EAF3FA'], 'light backdrop should match the sea sky tone');

  let imgs = all(stage, 'Image');
  assert.equal(imgs.length, 1);
  assert.deepEqual(imgs[0].syncLoad, [false], 'sea image must not block the UI thread with syncLoad(true)');
  assert.deepEqual(imgs[0].autoResize, [true], 'sea image should downsample to display bounds');
  assert.deepEqual(imgs[0].interpolation, ['ImageInterpolation.Medium']);
  assert.deepEqual(imgs[0].opacity, [0], 'sea image stays hidden over the backdrop until decoded');

  // loadingStatus 0 (data ready, not decoded) must not reveal the image yet.
  imgs[0].onComplete[0]({ loadingStatus: 0 });
  textOn(stage);
  assert.deepEqual(all(stage, 'Image')[0].opacity, [0]);

  // loadingStatus 1 (decoded) reveals the image.
  imgs[0].onComplete[0]({ loadingStatus: 1 });
  textOn(stage);
  assert.deepEqual(all(stage, 'Image')[0].opacity, [1]);

  // Switching scene keeps the decoded image visible while the replacement decodes off-thread.
  stage.scene = 'light';
  stage.onVisualChanged();
  textOn(stage);
  imgs = all(stage, 'Image');
  assert.equal(imgs.length, 2);
  assert.deepEqual(imgs[0].opacity, [1], 'previous decoded scene stays visible during replacement decode');
  assert.deepEqual(imgs[1].opacity, [0], 'incoming scene stays hidden until decoded');
  const staleComplete = imgs[1].onComplete[0];

  // Superseding with another scene ignores the stale decode callback.
  stage.scene = 'harbor';
  stage.onVisualChanged();
  textOn(stage);
  staleComplete({ loadingStatus: 1 });
  textOn(stage);
  imgs = all(stage, 'Image');
  assert.equal(imgs.length, 2);
  assert.deepEqual(imgs[1].opacity, [0]);

  // Completing the active replacement swaps cleanly to a single visible layer.
  imgs[1].onComplete[0]({ loadingStatus: 1 });
  textOn(stage);
  imgs = all(stage, 'Image');
  assert.equal(imgs.length, 1);
  assert.deepEqual(imgs[0].opacity, [1]);

  // Switching to dark mode immediately updates the backdrop to night sea tone without flashing light artwork.
  stage.dark = true;
  stage.onVisualChanged();
  textOn(stage);
  assert.deepEqual(all(stage, 'Stack')[0].backgroundColor, ['#0E233A']);
  imgs = all(stage, 'Image');
  assert.equal(imgs.length, 1);
  assert.deepEqual(imgs[0].opacity, [0]);
  imgs[0].onComplete[0]({ loadingStatus: 1 });
  textOn(stage);
  assert.deepEqual(all(stage, 'Image')[0].opacity, [1]);
});

test('gitattributes protects HarmonyOS onboarding sea webps instead of the removed fox asset', () => {
  const gitattributes = readFileSync(new URL('../../../../../.gitattributes', import.meta.url), 'utf8');
  assert.ok(gitattributes.includes('apps/harmonyos/entry/src/main/resources/*/media/onboarding_sea_*.webp merge=ours'));
  assert.equal(gitattributes.includes('apps/harmonyos/entry/src/main/resources/base/media/onboarding_fox.png'), false);
});
