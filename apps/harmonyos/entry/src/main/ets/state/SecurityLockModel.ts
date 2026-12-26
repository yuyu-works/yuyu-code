// Pure security & biometric app-lock model shared between the HarmonyOS native store and Node tests.
// Kept free of HarmonyOS kit imports so timeout, capability, and error-code rules are unit-testable.

import { appLockLaunch } from '../../../../../yuyu_kit/src/main/ets/model/AppLockLaunch';
export { appLockLaunch };

export type BiometricStatus = 'available' | 'notEnrolled' | 'unsupported' | 'unknown';

export type AuthMethodKind = 'face' | 'fingerprint' | 'pin';

export type PrimaryAuthKind = 'face' | 'fingerprint' | 'faceAndFingerprint' | 'pin' | 'none';

export type AuthAttemptOutcome =
  'success' | 'canceled' | 'failed' | 'timeout' | 'lockedOut' | 'notEnrolled' | 'unsupported' | 'busy' | 'pinExpired' |
  'saveFailed' | 'privacyFailed' | 'error';

export type ApprovalAuthDecision = 'authenticate' | 'fallback_unavailable' | 'not_enrolled';

export const LOCK_TIMEOUT_IMMEDIATE: number = 0;
export const LOCK_TIMEOUT_1_MIN: number = 60_000;
export const LOCK_TIMEOUT_5_MIN: number = 300_000;
export const LOCK_TIMEOUT_15_MIN: number = 900_000;

export const LOCK_TIMEOUT_OPTIONS: number[] = [
  LOCK_TIMEOUT_IMMEDIATE,
  LOCK_TIMEOUT_1_MIN,
  LOCK_TIMEOUT_5_MIN,
  LOCK_TIMEOUT_15_MIN,
];

// Matches @ohos.userIAM.userAuth.UserAuthResultCode numeric values.
export const USER_AUTH_SUCCESS: number = 12500000;
export const USER_AUTH_FAIL: number = 12500001;
export const USER_AUTH_GENERAL_ERROR: number = 12500002;
export const USER_AUTH_CANCELED: number = 12500003;
export const USER_AUTH_TIMEOUT: number = 12500004;
export const USER_AUTH_TYPE_NOT_SUPPORT: number = 12500005;
export const USER_AUTH_TRUST_LEVEL_NOT_SUPPORT: number = 12500006;
export const USER_AUTH_BUSY: number = 12500007;
export const USER_AUTH_INVALID_PARAMETERS: number = 12500008;
export const USER_AUTH_LOCKED: number = 12500009;
export const USER_AUTH_NOT_ENROLLED: number = 12500010;
export const USER_AUTH_CANCELED_FROM_WIDGET: number = 12500011;
export const USER_AUTH_PIN_EXPIRED: number = 12500013;

export interface BiometricCapability {
  face: BiometricStatus;
  fingerprint: BiometricStatus;
  pin: BiometricStatus;
}

export interface SecurityLockPrefs {
  enabled: boolean;
  timeoutMs: number;
  allowPinFallback: boolean;
  hideInRecents: boolean;
}

export interface SecurityLockSnapshot {
  loaded: boolean;
  readFailed: boolean;
  confirmFullAccess: boolean;
  enabled: boolean;
  locked: boolean;
  authenticating: boolean;
  timeoutMs: number;
  allowPinFallback: boolean;
  hideInRecents: boolean;
  windowPrivacyApplied: boolean;
  windowPrivacyFailed: boolean;
  capability: BiometricCapability;
  lastErrorCode: number;
  /** Increments on every published change so ArkUI toggles resync after cancelled prompts. */
  rev: number;
}

export function defaultSecurityPrefs(): SecurityLockPrefs {
  return {
    enabled: false,
    timeoutMs: LOCK_TIMEOUT_IMMEDIATE,
    allowPinFallback: true,
    hideInRecents: false,
  };
}

export function emptyCapability(): BiometricCapability {
  return {
    face: 'unsupported',
    fingerprint: 'unsupported',
    pin: 'unsupported',
  };
}

export function emptySecuritySnapshot(): SecurityLockSnapshot {
  const prefs = defaultSecurityPrefs();
  return {
    loaded: false,
    readFailed: false,
    confirmFullAccess: false,
    enabled: prefs.enabled,
    locked: false,
    authenticating: false,
    timeoutMs: prefs.timeoutMs,
    allowPinFallback: prefs.allowPinFallback,
    hideInRecents: prefs.hideInRecents,
    windowPrivacyApplied: false,
    windowPrivacyFailed: false,
    capability: emptyCapability(),
    lastErrorCode: 0,
    rev: 0,
  };
}

export function normalizeTimeoutMs(value: number): number {
  for (const option of LOCK_TIMEOUT_OPTIONS) {
    if (value === option) {
      return option;
    }
  }
  return LOCK_TIMEOUT_IMMEDIATE;
}

export function hasBiometricAvailable(cap: BiometricCapability): boolean {
  return cap.face === 'available' || cap.fingerprint === 'available';
}

export function hasAnyEnrolledAuth(cap: BiometricCapability): boolean {
  return hasBiometricAvailable(cap) || cap.pin === 'available';
}

export function hasNoDeviceAuth(cap: BiometricCapability): boolean {
  return !hasAnyEnrolledAuth(cap) && cap.face !== 'unknown' && cap.fingerprint !== 'unknown' && cap.pin !== 'unknown';
}

export function isAuthUnavailable(cap: BiometricCapability): boolean {
  return cap.face === 'unsupported' && cap.fingerprint === 'unsupported' && cap.pin === 'unsupported';
}

/**
 * Decides how sensitive approval actions gate on HarmonyOS UserAuthenticationKit:
 * - Any enrolled biometric or lock-screen passcode: strictly authenticate.
 * - No auth types supported at all (Previewer / unsupported emulator): graceful fallback.
 * - Supported device with no enrolled credential: require setup before approving.
 */
export function approvalAuthDecision(cap: BiometricCapability): ApprovalAuthDecision {
  if (hasAnyEnrolledAuth(cap)) {
    return 'authenticate';
  }
  if (isAuthUnavailable(cap)) {
    return 'fallback_unavailable';
  }
  return 'not_enrolled';
}

/** Whether a completed prompt met the app lock policy before the app returned to the foreground. */
export function authResultMayUnlockAppLock(
  promptAllowedPin: boolean,
  appLockAllowsPin: boolean,
  usedMethod: AuthMethodKind | undefined,
): boolean {
  if (!promptAllowedPin || appLockAllowsPin) {
    return true;
  }
  return usedMethod === 'face' || usedMethod === 'fingerprint';
}

export function selectAuthMethods(cap: BiometricCapability, allowPinFallback: boolean): AuthMethodKind[] {
  const methods: AuthMethodKind[] = [];
  if (cap.face === 'available') {
    methods.push('face');
  }
  if (cap.fingerprint === 'available') {
    methods.push('fingerprint');
  }
  const onlyPin = methods.length === 0 && cap.face !== 'unknown' && cap.fingerprint !== 'unknown';
  if (cap.pin === 'available' && (allowPinFallback || onlyPin)) {
    methods.push('pin');
  }
  return methods;
}

export function canAuthenticateWith(cap: BiometricCapability, allowPinFallback: boolean): boolean {
  return selectAuthMethods(cap, allowPinFallback).length > 0;
}

export function primaryAuthKind(cap: BiometricCapability, allowPinFallback: boolean): PrimaryAuthKind {
  const methods = selectAuthMethods(cap, allowPinFallback);
  const hasFace = methods.includes('face');
  const hasFp = methods.includes('fingerprint');
  if (hasFace && hasFp) {
    return 'faceAndFingerprint';
  }
  if (hasFace) {
    return 'face';
  }
  if (hasFp) {
    return 'fingerprint';
  }
  if (methods.includes('pin')) {
    return 'pin';
  }
  return 'none';
}

export function shouldLockOnLaunch(prefs: SecurityLockPrefs, cap: BiometricCapability): boolean {
  return appLockLaunch(prefs.enabled, hasNoDeviceAuth(cap)).locked;
}

export function shouldLockOnForeground(
  enabled: boolean,
  backgroundedAt: number | null,
  nowMs: number,
  timeoutMs: number,
  cap: BiometricCapability,
): boolean {
  if (!enabled || backgroundedAt === null || hasNoDeviceAuth(cap)) {
    return false;
  }
  const normalized = normalizeTimeoutMs(timeoutMs);
  if (normalized <= 0) {
    return true;
  }
  const elapsed = nowMs >= backgroundedAt ? nowMs - backgroundedAt : 0;
  return elapsed >= normalized;
}

export function mapUserAuthResultCode(code: number): AuthAttemptOutcome {
  switch (code) {
    case USER_AUTH_SUCCESS:
      return 'success';
    case USER_AUTH_CANCELED:
    case USER_AUTH_CANCELED_FROM_WIDGET:
      return 'canceled';
    case USER_AUTH_FAIL:
      return 'failed';
    case USER_AUTH_TIMEOUT:
      return 'timeout';
    case USER_AUTH_LOCKED:
      return 'lockedOut';
    case USER_AUTH_NOT_ENROLLED:
      return 'notEnrolled';
    case USER_AUTH_TYPE_NOT_SUPPORT:
    case USER_AUTH_TRUST_LEVEL_NOT_SUPPORT:
      return 'unsupported';
    case USER_AUTH_BUSY:
      return 'busy';
    case USER_AUTH_PIN_EXPIRED:
      return 'pinExpired';
    default:
      return 'error';
  }
}

export interface GuardedPrefsChange {
  prefs: SecurityLockPrefs;
  changed: boolean;
  outcome: AuthAttemptOutcome;
}

export async function applyGuardedTimeoutChange(
  current: SecurityLockPrefs,
  nextMs: number,
  locked: boolean,
  cap: BiometricCapability,
  authenticate: (allowPinFallback: boolean) => Promise<AuthAttemptOutcome>,
): Promise<GuardedPrefsChange> {
  const normalized = normalizeTimeoutMs(nextMs);
  if (current.timeoutMs === normalized) {
    return { prefs: current, changed: false, outcome: 'success' };
  }
  if (current.enabled) {
    if (locked) {
      return { prefs: current, changed: false, outcome: 'canceled' };
    }
    if (!hasAnyEnrolledAuth(cap)) {
      return { prefs: current, changed: false, outcome: 'notEnrolled' };
    }
    const outcome = await authenticate(current.allowPinFallback);
    if (outcome !== 'success') {
      return { prefs: current, changed: false, outcome };
    }
  }
  return {
    prefs: {
      enabled: current.enabled,
      timeoutMs: normalized,
      allowPinFallback: current.allowPinFallback,
      hideInRecents: current.hideInRecents,
    },
    changed: true,
    outcome: 'success',
  };
}

export async function applyGuardedPinFallbackChange(
  current: SecurityLockPrefs,
  nextAllow: boolean,
  locked: boolean,
  cap: BiometricCapability,
  authenticate: (allowPinFallback: boolean) => Promise<AuthAttemptOutcome>,
): Promise<GuardedPrefsChange> {
  if (current.allowPinFallback === nextAllow) {
    return { prefs: current, changed: false, outcome: 'success' };
  }
  if (current.enabled) {
    if (locked) {
      return { prefs: current, changed: false, outcome: 'canceled' };
    }
    if (!hasAnyEnrolledAuth(cap)) {
      return { prefs: current, changed: false, outcome: 'notEnrolled' };
    }
    const outcome = await authenticate(current.allowPinFallback);
    if (outcome !== 'success') {
      return { prefs: current, changed: false, outcome };
    }
  }
  return {
    prefs: {
      enabled: current.enabled,
      timeoutMs: current.timeoutMs,
      allowPinFallback: nextAllow,
      hideInRecents: current.hideInRecents,
    },
    changed: true,
    outcome: 'success',
  };
}
