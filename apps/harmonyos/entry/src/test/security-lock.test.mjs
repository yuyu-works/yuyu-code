import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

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
  assert.match(ability, /securityLock\.attachWindow\(win\)/);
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
