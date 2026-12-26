import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

import { TerminalLockMachine } from '../../../yuyu_kit/src/main/ets/model/TerminalModels.ts';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as securityModel from '../main/ets/state/SecurityLockModel.ts';
import {
  LOCK_TIMEOUT_15_MIN,
  LOCK_TIMEOUT_1_MIN,
  LOCK_TIMEOUT_5_MIN,
  LOCK_TIMEOUT_IMMEDIATE,
  USER_AUTH_BUSY,
  USER_AUTH_CANCELED,
  USER_AUTH_CANCELED_FROM_WIDGET,
  USER_AUTH_FAIL,
  USER_AUTH_GENERAL_ERROR,
  USER_AUTH_LOCKED,
  USER_AUTH_NOT_ENROLLED,
  USER_AUTH_PIN_EXPIRED,
  USER_AUTH_SUCCESS,
  USER_AUTH_TIMEOUT,
  USER_AUTH_TRUST_LEVEL_NOT_SUPPORT,
  USER_AUTH_TYPE_NOT_SUPPORT,
  canAuthenticateWith,
  defaultSecurityPrefs,
  emptyCapability,
  emptySecuritySnapshot,
  hasAnyEnrolledAuth,
  hasBiometricAvailable,
  mapUserAuthResultCode,
  normalizeTimeoutMs,
  primaryAuthKind,
  selectAuthMethods,
  shouldLockOnForeground,
  shouldLockOnLaunch,
} from '../main/ets/state/SecurityLockModel.ts';

test('defaults, timeout normalization and capability helpers', () => {
  const prefs = defaultSecurityPrefs();
  assert.equal(prefs.enabled, false);
  assert.equal(prefs.timeoutMs, LOCK_TIMEOUT_IMMEDIATE);
  assert.equal(prefs.allowPinFallback, true);
  assert.equal(prefs.hideInRecents, false);

  const snap = emptySecuritySnapshot();
  assert.equal(snap.loaded, false);
  assert.equal(snap.locked, false);
  assert.equal(snap.rev, 0);

  assert.equal(normalizeTimeoutMs(LOCK_TIMEOUT_IMMEDIATE), 0);
  assert.equal(normalizeTimeoutMs(LOCK_TIMEOUT_1_MIN), 60_000);
  assert.equal(normalizeTimeoutMs(LOCK_TIMEOUT_5_MIN), 300_000);
  assert.equal(normalizeTimeoutMs(LOCK_TIMEOUT_15_MIN), 900_000);
  assert.equal(normalizeTimeoutMs(42_000), LOCK_TIMEOUT_IMMEDIATE);
  assert.equal(normalizeTimeoutMs(-10), LOCK_TIMEOUT_IMMEDIATE);

  const none = emptyCapability();
  assert.equal(hasBiometricAvailable(none), false);
  assert.equal(hasAnyEnrolledAuth(none), false);
  assert.equal(canAuthenticateWith(none, true), false);
  assert.equal(primaryAuthKind(none, true), 'none');
});

test('selectAuthMethods prioritizes enrolled biometrics and handles PIN fallback safely', () => {
  const faceAndPin = { face: 'available', fingerprint: 'unsupported', pin: 'available' };
  assert.deepEqual(selectAuthMethods(faceAndPin, true), ['face', 'pin']);
  assert.deepEqual(selectAuthMethods(faceAndPin, false), ['face']);
  assert.equal(primaryAuthKind(faceAndPin, true), 'face');

  const bothBioAndPin = { face: 'available', fingerprint: 'available', pin: 'available' };
  assert.deepEqual(selectAuthMethods(bothBioAndPin, true), ['face', 'fingerprint', 'pin']);
  assert.deepEqual(selectAuthMethods(bothBioAndPin, false), ['face', 'fingerprint']);
  assert.equal(primaryAuthKind(bothBioAndPin, true), 'faceAndFingerprint');

  const fpOnly = { face: 'notEnrolled', fingerprint: 'available', pin: 'notEnrolled' };
  assert.deepEqual(selectAuthMethods(fpOnly, true), ['fingerprint']);
  assert.equal(primaryAuthKind(fpOnly, true), 'fingerprint');

  // If no biometrics remain enrolled, PIN must still be selectable even if fallback toggle was off.
  const pinOnly = { face: 'notEnrolled', fingerprint: 'unsupported', pin: 'available' };
  assert.deepEqual(selectAuthMethods(pinOnly, false), ['pin']);
  assert.equal(primaryAuthKind(pinOnly, false), 'pin');
  assert.equal(hasBiometricAvailable(pinOnly), false);
  assert.equal(hasAnyEnrolledAuth(pinOnly), true);
});

test('launch and foreground auto-lock rules enforce timeouts and avoid credential lockouts', () => {
  const enrolled = { face: 'available', fingerprint: 'unsupported', pin: 'available' };
  const none = { face: 'notEnrolled', fingerprint: 'unsupported', pin: 'notEnrolled' };

  assert.equal(shouldLockOnLaunch({ ...defaultSecurityPrefs(), enabled: true }, enrolled), true);
  assert.equal(shouldLockOnLaunch({ ...defaultSecurityPrefs(), enabled: false }, enrolled), false);
  assert.equal(shouldLockOnLaunch({ ...defaultSecurityPrefs(), enabled: true }, none), false);

  // Immediate timeout locks on any background -> foreground cycle.
  assert.equal(shouldLockOnForeground(true, 10_000, 10_001, LOCK_TIMEOUT_IMMEDIATE, enrolled), true);
  assert.equal(shouldLockOnForeground(true, null, 10_001, LOCK_TIMEOUT_IMMEDIATE, enrolled), false);
  assert.equal(shouldLockOnForeground(false, 10_000, 999_000, LOCK_TIMEOUT_IMMEDIATE, enrolled), false);
  assert.equal(shouldLockOnForeground(true, 10_000, 999_000, LOCK_TIMEOUT_IMMEDIATE, none), false);

  // Timed auto-lock waits until elapsed >= timeoutMs.
  assert.equal(shouldLockOnForeground(true, 100_000, 159_999, LOCK_TIMEOUT_1_MIN, enrolled), false);
  assert.equal(shouldLockOnForeground(true, 100_000, 160_000, LOCK_TIMEOUT_1_MIN, enrolled), true);
  assert.equal(shouldLockOnForeground(true, 100_000, 399_999, LOCK_TIMEOUT_5_MIN, enrolled), false);
  assert.equal(shouldLockOnForeground(true, 100_000, 400_000, LOCK_TIMEOUT_5_MIN, enrolled), true);
  assert.equal(shouldLockOnForeground(true, 100_000, 999_999, LOCK_TIMEOUT_15_MIN, enrolled), false);
  assert.equal(shouldLockOnForeground(true, 100_000, 1_000_000, LOCK_TIMEOUT_15_MIN, enrolled), true);

  // Clock rollback does not spuriously trigger a timed lock.
  assert.equal(shouldLockOnForeground(true, 500_000, 400_000, LOCK_TIMEOUT_1_MIN, enrolled), false);
});

test('mapUserAuthResultCode covers all HarmonyOS UserAuthResultCode values', () => {
  assert.equal(mapUserAuthResultCode(USER_AUTH_SUCCESS), 'success');
  assert.equal(mapUserAuthResultCode(USER_AUTH_CANCELED), 'canceled');
  assert.equal(mapUserAuthResultCode(USER_AUTH_CANCELED_FROM_WIDGET), 'canceled');
  assert.equal(mapUserAuthResultCode(USER_AUTH_FAIL), 'failed');
  assert.equal(mapUserAuthResultCode(USER_AUTH_TIMEOUT), 'timeout');
  assert.equal(mapUserAuthResultCode(USER_AUTH_LOCKED), 'lockedOut');
  assert.equal(mapUserAuthResultCode(USER_AUTH_NOT_ENROLLED), 'notEnrolled');
  assert.equal(mapUserAuthResultCode(USER_AUTH_TYPE_NOT_SUPPORT), 'unsupported');
  assert.equal(mapUserAuthResultCode(USER_AUTH_TRUST_LEVEL_NOT_SUPPORT), 'unsupported');
  assert.equal(mapUserAuthResultCode(USER_AUTH_BUSY), 'busy');
  assert.equal(mapUserAuthResultCode(USER_AUTH_PIN_EXPIRED), 'pinExpired');
  assert.equal(mapUserAuthResultCode(USER_AUTH_GENERAL_ERROR), 'error');
  assert.equal(mapUserAuthResultCode(999), 'error');
});

test('HarmonyOS manifest, EntryAbility, Index, Settings and Search wire native security lock', () => {
  const source = (path) => readFileSync(new URL(`../main/${path}`, import.meta.url), 'utf8');
  const manifest = JSON.parse(source('module.json5'));
  const perms = manifest.module.requestPermissions.map((p) => p.name);
  assert.ok(perms.includes('ohos.permission.ACCESS_BIOMETRIC'));
  assert.ok(perms.includes('ohos.permission.PRIVACY_WINDOW'));

  const ability = source('ets/entryability/EntryAbility.ets');
  assert.match(ability, /securityLock\.initialize\(this\.context\)/);
  assert.match(ability, /securityLock\.attachWindow\(win, new AppLockWindow\(win, windowStage\)\)/);
  assert.match(ability, /securityLock\.onForeground\(\)/);
  assert.match(ability, /securityLock\.onBackground\(\)/);

  const index = source('ets/pages/Index.ets');
  assert.match(index, /@StorageLink\(SECURITY_LOCK_STATE_KEY\)/);
  assert.match(index, /onSecurityChange\(\): void \{\s*this\.store\.setDesktopLocked\(this\.security\.locked\)/);
  assert.match(index, /AppLockOverlay\(/);
  assert.match(index, /if \(this\.security\.locked\)/);

  const settings = source('ets/pages/SettingsPage.ets');
  assert.match(settings, /'security'/);
  assert.match(settings, /SecuritySettings\(/);
  assert.doesNotMatch(settings, /youSecurity[\s\S]{0,80}comingSoon/);

  const search = source('ets/pages/GlobalSearchPage.ets');
  assert.match(search, /page: 'security'/);

  const store = source('ets/state/SecurityLockStore.ets');
  assert.match(store, /@kit\.UserAuthenticationKit/);
  assert.match(store, /userAuth\.getAvailableStatus/);
  assert.match(store, /userAuth\.getUserAuthInstance/);
  assert.match(store, /setWindowPrivacyMode/);
});

test('changing auto-lock timeout or PIN fallback requires identity verification while App Lock is enabled', async () => {
  const enrolled = { face: 'available', fingerprint: 'unsupported', pin: 'available' };
  const base = { enabled: true, timeoutMs: LOCK_TIMEOUT_IMMEDIATE, allowPinFallback: false, hideInRecents: false };

  let authCalls = 0;
  let lastAllowPin = null;
  const rejectWith = (outcome) => async (allowPin) => {
    authCalls += 1;
    lastAllowPin = allowPin;
    return outcome;
  };

  // Unverified changes (canceled / failed / busy) leave timeoutMs and allowPinFallback unchanged.
  for (const outcome of ['canceled', 'failed', 'timeout', 'busy']) {
    const t = await securityModel.applyGuardedTimeoutChange(base, LOCK_TIMEOUT_15_MIN, false, enrolled, rejectWith(outcome));
    assert.equal(t.changed, false);
    assert.equal(t.outcome, outcome);
    assert.equal(t.prefs.timeoutMs, LOCK_TIMEOUT_IMMEDIATE);
    assert.equal(lastAllowPin, false);

    const p = await securityModel.applyGuardedPinFallbackChange(base, true, false, enrolled, rejectWith(outcome));
    assert.equal(p.changed, false);
    assert.equal(p.outcome, outcome);
    assert.equal(p.prefs.allowPinFallback, false);
    assert.equal(lastAllowPin, false);
  }
  assert.equal(authCalls, 8);

  // While locked or with no enrolled credentials, neither setting changes and auth is not bypassed.
  const lockedTimeout = await securityModel.applyGuardedTimeoutChange(base, LOCK_TIMEOUT_5_MIN, true, enrolled, rejectWith('success'));
  assert.equal(lockedTimeout.changed, false);
  assert.equal(lockedTimeout.prefs.timeoutMs, LOCK_TIMEOUT_IMMEDIATE);
  const lockedPin = await securityModel.applyGuardedPinFallbackChange(base, true, true, enrolled, rejectWith('success'));
  assert.equal(lockedPin.changed, false);
  assert.equal(lockedPin.prefs.allowPinFallback, false);

  const none = emptyCapability();
  const unenrolledTimeout = await securityModel.applyGuardedTimeoutChange(base, LOCK_TIMEOUT_5_MIN, false, none, rejectWith('success'));
  assert.equal(unenrolledTimeout.changed, false);
  assert.equal(unenrolledTimeout.outcome, 'notEnrolled');
  assert.equal(unenrolledTimeout.prefs.timeoutMs, LOCK_TIMEOUT_IMMEDIATE);
  const unenrolledPin = await securityModel.applyGuardedPinFallbackChange(base, true, false, none, rejectWith('success'));
  assert.equal(unenrolledPin.changed, false);
  assert.equal(unenrolledPin.outcome, 'notEnrolled');
  assert.equal(unenrolledPin.prefs.allowPinFallback, false);

  // Verified changes succeed and update only the requested field.
  const okTimeout = await securityModel.applyGuardedTimeoutChange(base, LOCK_TIMEOUT_5_MIN, false, enrolled, rejectWith('success'));
  assert.equal(okTimeout.changed, true);
  assert.equal(okTimeout.outcome, 'success');
  assert.equal(okTimeout.prefs.timeoutMs, LOCK_TIMEOUT_5_MIN);
  assert.equal(okTimeout.prefs.allowPinFallback, false);

  const okPin = await securityModel.applyGuardedPinFallbackChange(okTimeout.prefs, true, false, enrolled, rejectWith('success'));
  assert.equal(okPin.changed, true);
  assert.equal(okPin.outcome, 'success');
  assert.equal(okPin.prefs.allowPinFallback, true);
  assert.equal(okPin.prefs.timeoutMs, LOCK_TIMEOUT_5_MIN);

  // Store & UI wiring must go through the guarded async methods and resync the PIN fallback toggle on rev.
  const storeSrc = readFileSync(new URL('../main/ets/state/SecurityLockStore.ets', import.meta.url), 'utf8');
  assert.match(storeSrc, /async setTimeoutMs\(ms: number, promptTitle: string\): Promise<AuthAttemptOutcome>/);
  assert.match(storeSrc, /async setAllowPinFallback\(allow: boolean, promptTitle: string\): Promise<AuthAttemptOutcome>/);
  assert.match(storeSrc, /applyGuardedTimeoutChange\(/);
  assert.match(storeSrc, /applyGuardedPinFallbackChange\(/);

  const uiSrc = readFileSync(new URL('../main/ets/pages/SecuritySettings.ets', import.meta.url), 'utf8');
  assert.match(uiSrc, /this\.handleTimeoutChange\(ms\)/);
  assert.match(uiSrc, /this\.handlePinFallbackToggle\(on\)/);
  assert.match(uiSrc, /pin:\$\{rev\}:\$\{this\.security\.allowPinFallback\}/);
  assert.doesNotMatch(uiSrc, /securityLock\.setTimeoutMs\(ms\)/);
  assert.doesNotMatch(uiSrc, /securityLock\.setAllowPinFallback\(on\)/);
});


function createSecurityLockHarness(initialPrefs = { lockEnabled: true, lockTimeoutMs: LOCK_TIMEOUT_IMMEDIATE }) {
  const raw = readFileSync(new URL('../main/ets/state/SecurityLockStore.ets', import.meta.url), 'utf8');
  const withoutImports = raw
    .replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, '')
    .replace(/^export\s+\{[^}]*\};\s*$/gm, '')
    .replace(/^export\s+const\s+SECURITY_LOCK_STATE_KEY/m, 'const SECURITY_LOCK_STATE_KEY')
    .replace(/^export\s+const\s+securityLock\s*:/m, 'const securityLock:');
  const js = `${stripTypeScriptTypes(withoutImports, { mode: 'strip' })}\nreturn securityLock;`;

  let now = 10_000;
  let pendingCallback = null;
  const prefMap = new Map(Object.entries(initialPrefs));
  const appStorageMap = new Map();
  let privacyCalls = 0;

  const preferences = {
    getPreferencesSync: () => ({
      hasSync: (k) => prefMap.has(k),
      deleteSync: (k) => prefMap.delete(k),
      getSync: (k, fallback) => (prefMap.has(k) ? prefMap.get(k) : fallback),
      putSync: (k, v) => { prefMap.set(k, v); },
      flush: async () => {},
    }),
  };
  const systemDateTime = {
    TimeType: { STARTUP: 1 },
    getUptime: () => now,
  };
  const cryptoFramework = {
    createRandom: () => ({
      generateRandomSync: (n) => ({ data: new Uint8Array(n) }),
    }),
  };
  const hilog = { info: () => {}, warn: () => {}, error: () => {} };
  const userAuth = {
    AuthTrustLevel: { ATL1: 10000, ATL2: 20000 },
    UserAuthType: { PIN: 1, FACE: 2, FINGERPRINT: 4 },
    getAvailableStatus: () => {},
    getUserAuthInstance: () => {
      let cb = null;
      return {
        on: (_ev, callback) => { cb = callback; },
        off: () => { cb = null; },
        start: () => { pendingCallback = cb; },
        cancel: () => {
          // The platform can deliver a result already in its queue.
          cb = null;
        },
      };
    },
  };
  const AppStorage = {
    get: (k) => appStorageMap.get(k),
    setOrCreate: (k, v) => { appStorageMap.set(k, v); },
  };
  const downgradePendingAllowEnvelope = (s) => s;
  const PENDING_NOTIFICATION_ACTION_KEY = 'pending_notification_action';

  const modelKeys = Object.keys(securityModel);
  const modelValues = modelKeys.map((k) => securityModel[k]);
  const factory = new Function(
    'preferences',
    'systemDateTime',
    'cryptoFramework',
    'hilog',
    'userAuth',
    'AppStorage',
    'downgradePendingAllowEnvelope',
    'PENDING_NOTIFICATION_ACTION_KEY',
    ...modelKeys,
    js,
  );
  const store = factory(
    preferences,
    systemDateTime,
    cryptoFramework,
    hilog,
    userAuth,
    AppStorage,
    downgradePendingAllowEnvelope,
    PENDING_NOTIFICATION_ACTION_KEY,
    ...modelValues,
  );
  store.attachWindow({
    setWindowPrivacyMode: async () => { privacyCalls += 1; },
  });
  store.initialize({});
  return {
    store, userAuth, preferences, prefMap,
    advance(ms) { now += ms; },
    emitAuthResult(code, authType) {
      assert.ok(pendingCallback, 'expected active userAuth prompt callback');
      const cb = pendingCallback;
      pendingCallback = null;
      cb.onResult(authType !== undefined ? { result: code, authType } : { result: code });
    },
    privacyCalls: () => privacyCalls,
  };
}

async function unlockFreshStore(h) {
  assert.equal(h.store.snapshot().locked, true);
  const p = h.store.unlock('Unlock');
  h.emitAuthResult(USER_AUTH_SUCCESS);
  assert.equal(await p, 'success');
  assert.equal(h.store.snapshot().locked, false);
}

test('The lock screen covers every page (11)', async () => {
  for (const manual of [true, false]) {
    const h = createSecurityLockHarness();
    await unlockFreshStore(h);
    const result = h.store.confirmIdentity('Confirm');
    if (manual) {
      h.store.lockNow();
    } else {
      h.store.onBackground();
      h.advance(200);
      h.store.onForeground();
    }
    h.emitAuthResult(USER_AUTH_SUCCESS);
    assert.notEqual(await result, 'success');
    assert.equal(h.store.snapshot().locked, true);
    assert.equal(h.store.snapshot().authenticating, false);
    await unlockFreshStore(h);
  }
});

test('immediate lock: auth success before foreground keeps app unlocked', async () => {
  const h = createSecurityLockHarness();
  await unlockFreshStore(h);

  const authPromise = h.store.confirmIdentity('Confirm');
  h.store.onBackground();
  h.advance(150);

  // Auth result arrives BEFORE onForeground.
  h.emitAuthResult(USER_AUTH_SUCCESS);
  assert.equal(await authPromise, 'success');
  assert.equal(h.store.snapshot().locked, false);

  // Now onForeground runs -> backgroundedAt was cleared, so app must stay unlocked.
  h.store.onForeground();
  assert.equal(h.store.snapshot().locked, false, 'onForeground after auth success must not re-lock');
});

test('immediate lock: auth failure leaves lock engaged regardless of foreground ordering', async () => {
  // Ordering 1: onForeground before failure
  const h1 = createSecurityLockHarness();
  await unlockFreshStore(h1);
  const p1 = h1.store.confirmIdentity('Confirm');
  h1.store.onBackground();
  h1.advance(100);
  h1.store.onForeground();
  assert.equal(h1.store.snapshot().locked, true);
  h1.emitAuthResult(USER_AUTH_FAIL);
  assert.equal(await p1, 'canceled');
  assert.equal(h1.store.snapshot().locked, true, 'failed auth must not unlock');

  // Ordering 2: failure before onForeground
  const h2 = createSecurityLockHarness();
  await unlockFreshStore(h2);
  const p2 = h2.store.confirmIdentity('Confirm');
  h2.store.onBackground();
  h2.advance(100);
  h2.emitAuthResult(USER_AUTH_FAIL);
  assert.equal(await p2, 'failed');
  h2.store.onForeground();
  assert.equal(h2.store.snapshot().locked, true, 'failed auth must keep backgroundedAt so onForeground locks');
});

test('immediate lock: auth cancel leaves lock engaged regardless of foreground ordering', async () => {
  // Ordering 1: onForeground before cancel
  const h1 = createSecurityLockHarness();
  await unlockFreshStore(h1);
  const p1 = h1.store.confirmIdentity('Confirm');
  h1.store.onBackground();
  h1.advance(100);
  h1.store.onForeground();
  assert.equal(h1.store.snapshot().locked, true);
  h1.emitAuthResult(USER_AUTH_CANCELED);
  assert.equal(await p1, 'canceled');
  assert.equal(h1.store.snapshot().locked, true, 'canceled auth must not unlock');

  // Ordering 2: cancel before onForeground
  const h2 = createSecurityLockHarness();
  await unlockFreshStore(h2);
  const p2 = h2.store.confirmIdentity('Confirm');
  h2.store.onBackground();
  h2.advance(100);
  h2.emitAuthResult(USER_AUTH_CANCELED_FROM_WIDGET);
  assert.equal(await p2, 'canceled');
  h2.store.onForeground();
  assert.equal(h2.store.snapshot().locked, true, 'canceled auth must keep backgroundedAt so onForeground locks');
});


test('The lock screen covers every page (12)', async () => {
  for (const allowPinFallback of [true, false]) {
    for (const method of [1, 2, 4, undefined]) {
      const h = createSecurityLockHarness({ lockEnabled: true, lockTimeoutMs: LOCK_TIMEOUT_1_MIN, allowPinFallback });
      await unlockFreshStore(h);
      const result = h.store.confirmIdentity('Confirm');
      h.store.onBackground();
      h.advance(LOCK_TIMEOUT_1_MIN + 500);
      h.store.onForeground();
      assert.equal(h.store.snapshot().locked, true);
      h.emitAuthResult(USER_AUTH_SUCCESS, method);
      assert.notEqual(await result, 'success');
      assert.equal(h.store.snapshot().locked, true);
    }
  }
});

test('The lock screen covers every page (13)', async () => {
  for (const method of [1, 2, 4, undefined]) {
    const h = createSecurityLockHarness({ lockEnabled: true, lockTimeoutMs: LOCK_TIMEOUT_1_MIN, allowPinFallback: false });
    await unlockFreshStore(h);
    const result = h.store.confirmIdentity('Confirm');
    h.store.onBackground();
    h.advance(LOCK_TIMEOUT_1_MIN + 500);
    h.emitAuthResult(USER_AUTH_SUCCESS, method);
    assert.equal(await result, 'success');
    h.store.onForeground();
    assert.equal(h.store.snapshot().locked, method !== 2 && method !== 4);
  }
});

test('The lock screen covers every page (14)', async () => {
  const h = createSecurityLockHarness();
  assert.equal(await h.store.mayChooseFullAccess('Grant'), false);
  assert.equal(await h.store.confirmIdentity('Confirm'), 'canceled');
  assert.equal(await h.store.setEnabled(false, 'Disable'), 'canceled');
  assert.equal(h.store.snapshot().locked, true);
});

for (const [index, change] of [
  (store) => store.setTimeoutMs(LOCK_TIMEOUT_5_MIN, 'Change'),
  (store) => store.setAllowPinFallback(false, 'Change'),
  (store) => store.setEnabled(false, 'Change'),
  (store) => store.setConfirmFullAccess(true, 'Change'),
].entries()) {
  test(`The lock screen covers every page (${index + 15})`, async () => {
    for (const early of [true, false]) {
      const h = createSecurityLockHarness();
      await unlockFreshStore(h);
      const result = change(h.store);
      assert.equal(h.store.snapshot().authenticating, true);
      if (early) h.emitAuthResult(USER_AUTH_SUCCESS);
      h.store.lockNow();
      if (!early) h.emitAuthResult(USER_AUTH_SUCCESS);
      assert.notEqual(await result, 'success');
      assert.equal(h.store.snapshot().locked, true);
      h.store.initialize({});
      const prefs = h.store.snapshot();
      assert.equal(prefs.enabled, true);
      assert.equal(prefs.timeoutMs, LOCK_TIMEOUT_IMMEDIATE);
      assert.equal(prefs.allowPinFallback, true);
      assert.equal(prefs.confirmFullAccess, false);
    }
  });
}

test('The lock screen covers every page (19)', async () => {
  const h = createSecurityLockHarness();
  const pending = h.store.unlock('Unlock');
  h.store.lockNow();
  h.emitAuthResult(USER_AUTH_SUCCESS);
  assert.notEqual(await pending, 'success');
  await unlockFreshStore(h);
});

test('verification settings default off and Full access still honors app lock', async () => {
  const h = createSecurityLockHarness({});
  assert.equal(h.store.snapshot().confirmFullAccess, false);
  assert.equal(await h.store.confirmRoutineFullAccess('Grant'), true);
  const change = h.store.setConfirmFullAccess(true, 'Change');
  h.emitAuthResult(USER_AUTH_SUCCESS);
  assert.equal(await change, 'success');
  h.store.initialize({});
  assert.equal(h.store.snapshot().confirmFullAccess, true);
  const disable = h.store.setConfirmFullAccess(false, 'Change');
  h.emitAuthResult(USER_AUTH_CANCELED);
  assert.equal(await disable, 'canceled');
  assert.equal(h.store.snapshot().confirmFullAccess, true);
  const mode = h.store.mayChooseFullAccess('Mode');
  h.emitAuthResult(USER_AUTH_CANCELED);
  assert.equal(await mode, false);
  const pick = h.store.confirmRoutineFullAccess('Grant');
  h.emitAuthResult(USER_AUTH_CANCELED);
  assert.equal(await pick, false);
  const locked = createSecurityLockHarness();
  await unlockFreshStore(locked);
  assert.equal(await locked.store.mayChooseFullAccess('Mode'), true);
  const existing = locked.store.confirmRoutineFullAccess('Grant');
  locked.emitAuthResult(USER_AUTH_CANCELED);
  assert.equal(await existing, false);
});

test('sensitive switches are independent and require verification to change', async () => {
  const { load, open, textOn } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
  const { yuyuSecurityText } = await import('../main/ets/yuyu/YuyuSecurityText.ts');
  const h = createSecurityLockHarness({});
  const updates = [];
  const { SecuritySettings } = load('pages/SecuritySettings.ets', {
    ...securityModel, securityLock: h.store, yuyuSecurityText,
    emptyNotificationSnapshot: () => ({ prefs: { requireAuthBeforeAllow: false } }),
    notificationController: { setRequireAuthBeforeAllow: async (on) => { updates.push(on); return true; } },
    providersThemesStrings: () => ({}), scaledFont: (size) => size,
  });
  const page = open(SecuritySettings, {
    store: { textSizeIndex: 1 }, palette: {}, strings: { language: 'en' }, security: h.store.snapshot(),
  });
  assert.match(textOn(page), /Require verification to allow a request/);
  page.strings = { language: 'zh-CN' };
  assert.match(textOn(page), /切换至「完全访问」前需要验证/);
  const chinese = open(SecuritySettings, { store: page.store, palette: {}, strings: page.strings, security: h.store.snapshot() });
  assert.match(textOn(chinese), /通知上只有「拒绝」/);
  const denied = page.changeVerification(false, true);
  h.emitAuthResult(USER_AUTH_CANCELED);
  await denied;
  assert.deepEqual(updates, []);
  const allowed = page.changeVerification(false, true);
  h.emitAuthResult(USER_AUTH_SUCCESS);
  await allowed;
  assert.deepEqual(updates, [true]);
  assert.equal(h.store.snapshot().confirmFullAccess, false);
});

test('The lock screen covers every page (25)', async () => {
  const h = createSecurityLockHarness();
  const pending = h.store.unlock('Unlock');
  h.store.cancelAuthentication();
  h.emitAuthResult(USER_AUTH_SUCCESS);
  assert.notEqual(await pending, 'success');
  await unlockFreshStore(h);
});

test('The lock button retries a pending credential check quietly', async () => {
  const { load, open } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
  const h = createSecurityLockHarness();
  h.userAuth.getAvailableStatus = (type) => {
    throw Object.assign(new Error('status'), { code: type === 1 ? USER_AUTH_BUSY : USER_AUTH_NOT_ENROLLED });
  };
  h.store.refreshCapability();
  const { AppLockOverlay } = load('components/AppLockOverlay.ets', {
    ...securityModel, securityLock: h.store, securityOutcomeMessage: () => 'Error',
  });
  const overlay = open(AppLockOverlay, { security: h.store.snapshot(), strings: { retry: 'Retry', secPromptUnlock: 'Unlock' } });
  assert.equal(overlay.unlockHint(), 'Retry');
  overlay.requestUnlock();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(overlay.statusNote, '');
  assert.equal(h.store.snapshot().locked, true);
  h.userAuth.getAvailableStatus = () => {};
  overlay.requestUnlock();
  h.emitAuthResult(USER_AUTH_SUCCESS);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.store.snapshot().locked, false);
});

test('Keep the selected biometric policy until the device reports its methods', async () => {
  const cap = { face: 'unknown', fingerprint: 'notEnrolled', pin: 'available' };
  assert.deepEqual(selectAuthMethods(cap, false), []);
  assert.deepEqual(selectAuthMethods(cap, true), ['pin']);
  const h = createSecurityLockHarness();
  await unlockFreshStore(h);
  h.userAuth.getAvailableStatus = () => { throw Object.assign(new Error('status'), { code: USER_AUTH_TIMEOUT }); };
  assert.notEqual(await h.store.setEnabled(false, 'Disable'), 'success');
  assert.equal(h.store.snapshot().enabled, true);
});

test('lock settings distinguish first launch, saved choices and a retryable read', async () => {
  const h = createSecurityLockHarness({});
  assert.equal(h.store.snapshot().locked, false);
  const open = h.preferences.getPreferencesSync;
  h.preferences.getPreferencesSync = () => { throw new Error('open'); };
  h.store.initialize({});
  assert.equal(h.store.snapshot().locked, true);
  assert.equal(h.store.snapshot().readFailed, true);
  h.preferences.getPreferencesSync = open;
  h.prefMap.set('lockEnabled', false);
  assert.equal(await h.store.unlock('Retry'), 'success');
  assert.equal(h.store.snapshot().readFailed, false);
  assert.equal(h.store.snapshot().enabled, false);

  const prefs = open();
  h.preferences.getPreferencesSync = () => ({
    ...prefs, getSync(key, fallback) {
      if (key === 'lockEnabled') throw new Error('read');
      return prefs.getSync(key, fallback);
    },
  });
  h.store.initialize({});
  assert.equal(h.store.snapshot().locked, true);
  h.prefMap.set('lockEnabled', true);
  h.prefMap.set('lockTimeoutMs', LOCK_TIMEOUT_5_MIN);
  h.preferences.getPreferencesSync = open;
  const retry = h.store.unlock('Retry');
  assert.equal(h.store.snapshot().locked, true);
  h.emitAuthResult(USER_AUTH_SUCCESS);
  assert.equal(await retry, 'success');
  assert.equal(h.store.snapshot().timeoutMs, LOCK_TIMEOUT_5_MIN);
  assert.equal(h.store.snapshot().readFailed, false);
});

test('tools open after device verification while App Lock settings are still unavailable', async () => {
  const h = createSecurityLockHarness();
  h.preferences.getPreferencesSync = () => { throw new Error('unavailable'); };
  h.userAuth.getAvailableStatus = type => {
    if (type !== h.userAuth.UserAuthType.PIN) throw Object.assign(new Error('none'), { code: USER_AUTH_NOT_ENROLLED });
  };
  h.store.initialize({});
  const { deviceDisconnectLabel } = load('components/LiveSurfaceParts.ets');
  const { SurfacesPage } = load('pages/SurfacesPage.ets', {
    securityLock: h.store, emptySecuritySnapshot, TerminalLockMachine, deviceDisconnectLabel,
  });
  let opened = 0;
  const page = Object.assign(new SurfacesPage.struct(), { terminalPresent: true, openFirst() { opened++; } });
  page.securityChanged();
  const retry = h.store.unlock('Retry');
  page.securityChanged();
  assert.equal(opened, 0);
  h.emitAuthResult(USER_AUTH_SUCCESS, h.userAuth.UserAuthType.PIN);
  assert.equal(await retry, 'success');
  assert.equal(h.store.snapshot().readFailed, true);
  assert.equal(h.store.snapshot().enabled, true);
  page.securityChanged();
  assert.equal(opened, 1);
});

test('persistent read errors allow device verification or confirmed absence of credentials', async () => {
  const h = createSecurityLockHarness();
  h.preferences.getPreferencesSync = () => { throw new Error('unavailable'); };
  h.userAuth.getAvailableStatus = (type) => {
    if (type !== 1) throw Object.assign(new Error('none'), { code: USER_AUTH_NOT_ENROLLED });
  };
  h.store.initialize({});
  const retry = h.store.unlock('Retry');
  h.emitAuthResult(USER_AUTH_CANCELED);
  assert.equal(await retry, 'canceled');
  await unlockFreshStore(h);
  assert.equal(h.store.snapshot().readFailed, true);
  h.store.onBackground();
  h.store.onForeground();
  assert.equal(h.store.snapshot().locked, true);
  h.userAuth.getAvailableStatus = () => { throw Object.assign(new Error('busy'), { code: USER_AUTH_BUSY }); };
  assert.equal(await h.store.unlock('Retry'), 'canceled');
  assert.equal(h.store.snapshot().locked, true);
  h.userAuth.getAvailableStatus = () => { throw Object.assign(new Error('none'), { code: USER_AUTH_NOT_ENROLLED }); };
  h.store.onForeground();
  assert.equal(h.store.snapshot().locked, true);
  assert.equal(await h.store.unlock('Retry'), 'success');
  assert.equal(h.store.snapshot().locked, false);
  assert.equal(h.store.snapshot().readFailed, true);
});

test('lock settings reflect only flushed values, including when disabling without credentials', async () => {
  for (const [initial, key, field, next, change] of [
    [false, 'lockEnabled', 'enabled', true, (s) => s.setEnabled(true, 'Enable')],
    [true, 'lockEnabled', 'enabled', false, (s) => s.setEnabled(false, 'Disable')],
    [true, 'lockTimeoutMs', 'timeoutMs', LOCK_TIMEOUT_5_MIN, (s) => s.setTimeoutMs(LOCK_TIMEOUT_5_MIN, 'Delay')],
    [true, 'allowPinFallback', 'allowPinFallback', false, (s) => s.setAllowPinFallback(false, 'PIN')],
  ]) {
    for (const failure of ['put', 'flush', 'none']) {
      const h = createSecurityLockHarness({ lockEnabled: initial });
      if (initial) await unlockFreshStore(h);
      const old = h.store.snapshot()[field];
      const previous = h.prefMap.get(key);
      const prefs = h.store.prefs;
      const pending = Promise.withResolvers();
      const flushing = Promise.withResolvers();
      if (failure === 'put') prefs.putSync = () => { throw new Error('put'); };
      prefs.flush = () => { flushing.resolve(); return pending.promise; };
      const result = change(h.store);
      h.emitAuthResult(USER_AUTH_SUCCESS);
      if (failure !== 'put') {
        await flushing.promise;
        assert.equal(h.store.snapshot()[field], old);
        if (failure === 'flush') pending.reject(new Error('flush'));
        else pending.resolve();
      }
      assert.equal(await result, failure === 'none' ? 'success' : 'saveFailed');
      assert.equal(h.store.snapshot()[field], failure === 'none' ? next : old);
      assert.equal(h.prefMap.get(key), failure === 'none' ? next : previous);
    }
  }
  const h = createSecurityLockHarness();
  h.userAuth.getAvailableStatus = () => { throw Object.assign(new Error('none'), { code: USER_AUTH_NOT_ENROLLED }); };
  h.store.refreshCapability();
  h.store.prefs.flush = async () => { throw new Error('flush'); };
  assert.equal(await h.store.setEnabled(false, 'Disable'), 'saveFailed');
  assert.equal(h.store.snapshot().enabled, true);
});

test('the approval switch explains a failed read, retries it, and reports a rejected write', async () => {
  const { controls, load, open, textOn } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
  const { yuyuSecurityText } = await import('../main/ets/yuyu/YuyuSecurityText.ts');
  const h = createSecurityLockHarness({});
  let retries = 0;
  const notificationController = {
    retryApprovalPreference() { retries++; },
    async setRequireAuthBeforeAllow() { return false; },
  };
  const { SecuritySettings } = load('pages/SecuritySettings.ets', {
    ...securityModel, securityLock: h.store, yuyuSecurityText, notificationController,
    emptyNotificationSnapshot: () => ({ approvalReadFailed: true, prefs: { requireAuthBeforeAllow: true }, rev: 1 }),
    providersThemesStrings: () => ({}), scaledFont: size => size,
  });
  const page = open(SecuritySettings, {
    store: { textSizeIndex: 1 }, palette: {}, strings: { language: 'en', retry: 'Retry' }, security: h.store.snapshot(),
  });
  assert.match(textOn(page), /could not read.*verification/i);
  controls(page).find(it => it.label === 'Retry').press();
  assert.equal(retries, 1);
  page.notifState = { approvalReadFailed: false, prefs: { requireAuthBeforeAllow: true }, rev: 2 };
  const messages = [];
  page.toast = text => messages.push(text);
  const pending = page.changeVerification(false, false);
  h.emitAuthResult(USER_AUTH_SUCCESS);
  await pending;
  assert.equal(page.notifState.prefs.requireAuthBeforeAllow, true);
  assert.deepEqual(messages, [yuyuSecurityText('en').saveFailed]);
});

test('window privacy waits for the system, reports an unapplied choice and retries without another preference write', async () => {
  const { load, open, controls, textOn } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
  const { yuyuSecurityText } = await import('../main/ets/yuyu/YuyuSecurityText.ts');
  const h = createSecurityLockHarness({});
  const pending = Promise.withResolvers();
  const modes = [];
  let supported = false;
  h.store.attachWindow({
    async setWindowPrivacyMode(on) {
      modes.push(on);
      if (on && !supported) await pending.promise;
    },
  });
  await new Promise(setImmediate);
  assert.equal(h.store.snapshot().enabled, false);
  const settled = [];
  const saving = h.store.setHideInRecents(true).then(result => settled.push(result));
  await new Promise(setImmediate);
  assert.deepEqual(modes, [false, true]);
  assert.deepEqual(settled, [], 'success waits for the active window');
  pending.reject(new Error('unavailable'));
  await saving;
  assert.deepEqual(settled, ['privacyFailed']);
  assert.equal(h.prefMap.get('hideInRecents'), true);
  assert.equal(h.store.snapshot().hideInRecents, true);
  assert.equal(h.store.snapshot().windowPrivacyApplied, false);
  const { SecuritySettings } = load('pages/SecuritySettings.ets', {
    ...securityModel, securityLock: h.store, yuyuSecurityText,
    emptyNotificationSnapshot: () => ({ prefs: { requireAuthBeforeAllow: false } }),
    providersThemesStrings: () => ({}), scaledFont: size => size,
  });
  const page = open(SecuritySettings, {
    store: { textSizeIndex: 1 }, palette: {}, strings: { language: 'zh-CN', retry: '重试' }, security: h.store.snapshot(),
  });
  await new Promise(setImmediate);
  page.security = h.store.snapshot();
  assert.match(textOn(page), /这项还没生效/);
  supported = true;
  h.store.prefs.putSync = () => assert.fail('retry should use the saved choice');
  controls(page).find(c => c.label === '重试').press();
  await new Promise(setImmediate);
  page.security = h.store.snapshot();
  assert.equal(page.security.windowPrivacyApplied, true);
  assert.equal(page.security.windowPrivacyFailed, false);
  assert.doesNotMatch(textOn(page), /这项还没生效/);
});

test('a detached window cannot mark the current window as protected', async () => {
  const h = createSecurityLockHarness({ hideInRecents: true });
  const previous = Promise.withResolvers();
  h.store.attachWindow({ setWindowPrivacyMode: () => previous.promise });
  h.store.detachWindow();
  h.store.attachWindow({ setWindowPrivacyMode: async () => { throw new Error('not supported'); } });
  await new Promise(setImmediate);
  previous.resolve();
  await new Promise(setImmediate);
  assert.equal(h.store.snapshot().windowPrivacyFailed, true);
  assert.equal(h.store.snapshot().windowPrivacyApplied, false);
});

test('a rejected privacy change keeps the last confirmed window mode separate from the choice', async () => {
  const h = createSecurityLockHarness({ hideInRecents: true });
  h.store.attachWindow({
    setWindowPrivacyMode(on) {
      if (!on) throw new Error('unavailable');
      return Promise.resolve();
    },
  });
  await new Promise(setImmediate);
  assert.equal(h.store.snapshot().windowPrivacyApplied, true);
  assert.equal(await h.store.setHideInRecents(false), 'privacyFailed');
  assert.equal(h.store.snapshot().hideInRecents, false);
  assert.equal(h.store.snapshot().windowPrivacyApplied, true);
  assert.equal(h.store.snapshot().windowPrivacyFailed, true);
});

test('sharing waits for foreground and any unlock due on return', async () => {
  const h = createSecurityLockHarness({ lockEnabled: true, lockTimeoutMs: LOCK_TIMEOUT_1_MIN });
  assert.equal(h.store.canProcessShares, false);
  await unlockFreshStore(h);
  assert.equal(h.store.canProcessShares, true);
  h.store.onBackground();
  h.advance(100);
  assert.equal(h.store.canProcessShares, false);
  h.store.onForeground();
  assert.equal(h.store.canProcessShares, true);
  h.store.onBackground();
  h.advance(LOCK_TIMEOUT_1_MIN);
  h.store.lockIfDue();
  h.store.onForeground();
  assert.equal(h.store.canProcessShares, false);
  await unlockFreshStore(h);
  assert.equal(h.store.canProcessShares, true);
  const off = createSecurityLockHarness({ lockEnabled: false });
  off.store.onBackground();
  assert.equal(off.store.canProcessShares, true);
});
