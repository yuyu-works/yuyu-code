// Native HarmonyOS security & biometric app-lock controller using @kit.UserAuthenticationKit,
// @kit.CryptoArchitectureKit (challenge generation), @kit.ArkData preferences, and @kit.ArkUI
// window privacy mode. Publishes immutable SecurityLockSnapshot objects into AppStorage.

import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { window } from '@kit.ArkUI';
import { BusinessError, systemDateTime } from '@kit.BasicServicesKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { userAuth } from '@kit.UserAuthenticationKit';
import type { AppLockWindow } from './AppLockWindow';
import { downgradePendingAllowEnvelope, PENDING_NOTIFICATION_ACTION_KEY } from './NotificationAnswers';
import {
  applyGuardedPinFallbackChange,
  applyGuardedTimeoutChange,
  approvalAuthDecision,
  authResultMayUnlockAppLock,
  AuthAttemptOutcome,
  AuthMethodKind,
  BiometricCapability,
  BiometricStatus,
  defaultSecurityPrefs,
  emptyCapability,
  emptySecuritySnapshot,
  hasAnyEnrolledAuth,
  hasNoDeviceAuth,
  mapUserAuthResultCode,
  normalizeTimeoutMs,
  SecurityLockPrefs,
  SecurityLockSnapshot,
  selectAuthMethods,
  shouldLockOnForeground,
  shouldLockOnLaunch,
  USER_AUTH_CANCELED,
  USER_AUTH_GENERAL_ERROR,
  USER_AUTH_NOT_ENROLLED,
  USER_AUTH_SUCCESS,
  USER_AUTH_TRUST_LEVEL_NOT_SUPPORT,
  USER_AUTH_TYPE_NOT_SUPPORT,
} from './SecurityLockModel';

export const SECURITY_LOCK_STATE_KEY: string = 'kettu_security_lock_state';

const PREFS_NAME: string = 'kettu-security';
const KEY_CONFIRM_FULL_ACCESS: string = 'confirmFullAccess';
const KEY_ENABLED: string = 'lockEnabled';
const KEY_TIMEOUT_MS: string = 'lockTimeoutMs';
const KEY_ALLOW_PIN_FALLBACK: string = 'allowPinFallback';
const KEY_HIDE_IN_RECENTS: string = 'hideInRecents';

const LOG_DOMAIN: number = 0x0000;
const LOG_TAG: string = 'YuyuSecurity';

interface ProbeResult {
  status: BiometricStatus;
  trustLevel: userAuth.AuthTrustLevel;
}

function errorCodeOf(err: Object | null | undefined): number {
  if (err === null || err === undefined) {
    return USER_AUTH_GENERAL_ERROR;
  }
  const biz = err as BusinessError;
  return typeof biz.code === 'number' ? biz.code : USER_AUTH_GENERAL_ERROR;
}

class SecurityLockStore {
  private prefs: preferences.Preferences | undefined;
  private mainWindow: window.Window | undefined;
  private lockWindow?: AppLockWindow;
  private inactive: boolean = false;
  private cancelActive?: () => void;
  private locks: number = 0;
  private authEpoch: number = 0;
  private backgroundedAt: number | null = null;
  private config: SecurityLockPrefs = defaultSecurityPrefs();
  private capability: BiometricCapability = emptyCapability();
  private faceTrust: userAuth.AuthTrustLevel = userAuth.AuthTrustLevel.ATL2;
  private fingerprintTrust: userAuth.AuthTrustLevel = userAuth.AuthTrustLevel.ATL2;
  private pinTrust: userAuth.AuthTrustLevel = userAuth.AuthTrustLevel.ATL2;
  private confirmFullAccess: boolean = false;
  private loaded: boolean = false;
  private locked: boolean = false;
  private authenticating: boolean = false;
  private lastErrorCode: number = 0;
  private rev: number = 0;

  initialize(context: common.Context): void {
    try {
      this.prefs = preferences.getPreferencesSync(context, { name: PREFS_NAME });
    } catch {
      this.prefs = undefined;
    }
    this.invalidateAuth();
    this.config = this.readPrefs();
    this.confirmFullAccess = this.readBoolean(KEY_CONFIRM_FULL_ACCESS, false);
    this.probeCapabilities();
    this.loaded = true;
    this.locked = shouldLockOnLaunch(this.config, this.capability);
    if (this.locked) this.locks++;
    this.lastErrorCode = 0;
    this.publish();
    this.applyWindowPrivacy();
  }

  attachWindow(win: window.Window, cover: AppLockWindow): void {
    this.mainWindow = win;
    this.lockWindow = cover;
    this.syncCover();
    this.applyWindowPrivacy();
  }

  detachWindow(): void {
    this.lockWindow?.update(false, false);
    this.lockWindow = undefined;
    this.mainWindow = undefined;
  }

  setWindowInactive(inactive: boolean): void {
    this.inactive = inactive;
    this.syncCover();
    if (this.config.enabled) this.applyWindowPrivacy();
  }

  syncCover(): void {
    this.lockWindow?.update(this.locked, this.config.enabled && this.inactive);
  }

  get lockCount(): number {
    return this.locks;
  }

  get isLocked(): boolean {
    return this.locked;
  }

  snapshot(): SecurityLockSnapshot {
    return {
      loaded: this.loaded,
      confirmFullAccess: this.confirmFullAccess,
      enabled: this.config.enabled,
      locked: this.locked,
      authenticating: this.authenticating,
      timeoutMs: this.config.timeoutMs,
      allowPinFallback: this.config.allowPinFallback,
      hideInRecents: this.config.hideInRecents,
      capability: {
        face: this.capability.face,
        fingerprint: this.capability.fingerprint,
        pin: this.capability.pin,
      },
      lastErrorCode: this.lastErrorCode,
      rev: this.rev,
    };
  }

  // A notification can be consumed immediately, before onForeground publishes the next snapshot.
  get notificationAllowNeedsReview(): boolean {
    return this.config.enabled && !this.locked && !hasAnyEnrolledAuth(this.capability);
  }

  private releaseWithoutCredentials(): void {
    if (!this.locked || !hasNoDeviceAuth(this.capability)) return;
    this.downgradePendingNotificationAllow();
    this.invalidateAuth();
    this.locked = false;
    this.backgroundedAt = null;
    this.lastErrorCode = 0;
  }

  refreshCapability(): BiometricCapability {
    this.probeCapabilities();
    this.releaseWithoutCredentials();
    this.publish();
    this.applyWindowPrivacy();
    return this.capability;
  }

  nowMs(): number {
    return this.monotonicMs();
  }

  onBackground(): void {
    this.setWindowInactive(true);
    this.downgradePendingNotificationAllow();
    if (!this.loaded) {
      return;
    }
    if (this.config.enabled && !this.locked) {
      this.backgroundedAt = this.monotonicMs();
    }
  }

  /**
   * Locks the app if it was away for as long as the setting allows. Whatever opens the app from outside
   * calls this before it is taken in: it can arrive before the app is in front again.
   */
  lockIfDue(): void {
    if (!this.loaded || this.locked || this.backgroundedAt === null) {
      return;
    }
    this.probeCapabilities();
    if (!shouldLockOnForeground(
      this.config.enabled,
      this.backgroundedAt,
      this.monotonicMs(),
      this.config.timeoutMs,
      this.capability,
    )) {
      return;
    }
    this.backgroundedAt = null;
    this.locks++;
    this.locked = true;
    this.invalidateAuth();
    this.lastErrorCode = 0;
    this.publish();
    this.applyWindowPrivacy();
  }

  onForeground(): void {
    if (!this.loaded) {
      return;
    }
    this.lockIfDue();
    this.inactive = false;
    this.backgroundedAt = null;
    this.probeCapabilities();
    this.releaseWithoutCredentials();
    this.publish();
    this.applyWindowPrivacy();
  }

  lockNow(): void {
    this.downgradePendingNotificationAllow();
    this.probeCapabilities();
    if (!this.config.enabled) return;
    if (hasNoDeviceAuth(this.capability)) {
      this.releaseWithoutCredentials();
      this.publish();
      this.applyWindowPrivacy();
      return;
    }
    this.backgroundedAt = null;
    this.locks++;
    this.locked = true;
    this.invalidateAuth();
    this.lastErrorCode = 0;
    this.publish();
    this.applyWindowPrivacy();
  }

  cancelAuthentication(): void {
    this.downgradePendingNotificationAllow();
    this.invalidateAuth();
  }

  // Check the epoch again after awaiting: a lock can arrive between the result and its consumer.
  private invalidateAuth(): void {
    this.authEpoch++;
    this.cancelActive?.();
  }

  async unlock(promptTitle: string): Promise<AuthAttemptOutcome> {
    this.probeCapabilities();
    if (!this.locked) {
      return 'success';
    }
    if (hasNoDeviceAuth(this.capability)) {
      this.releaseWithoutCredentials();
      this.publish();
      this.applyWindowPrivacy();
      return 'success';
    }
    if (this.authenticating) return 'busy';
    if (selectAuthMethods(this.capability, this.config.allowPinFallback).length === 0) {
      // The lock stays interactive. A tap probes again without showing an authentication error.
      this.lastErrorCode = 0;
      this.publish();
      return 'canceled';
    }
    const epoch = this.authEpoch;
    const outcome = await this.authenticate(promptTitle, this.config.allowPinFallback);
    if (epoch !== this.authEpoch) return 'canceled';
    if (outcome === 'success') {
      this.locked = false;
      this.backgroundedAt = null;
      this.lastErrorCode = 0;
      this.publish();
      this.applyWindowPrivacy();
    } else {
      this.downgradePendingNotificationAllow();
    }
    return outcome;
  }

  /**
   * Verifies device owner identity via biometrics or lock-screen passcode before approving
   * sensitive remote actions (such as same-account discovery pairing). Falls back gracefully
   * only when UserAuthenticationKit reports all auth methods unsupported (Previewer/emulator).
   */
  async confirmIdentity(promptTitle: string, allowUnavailable: boolean = true): Promise<AuthAttemptOutcome> {
    this.probeCapabilities();
    if (this.locked) return 'canceled';
    const decision = approvalAuthDecision(this.capability);
    if (decision === 'fallback_unavailable') {
      if (!allowUnavailable) return 'unsupported';
      hilog.warn(LOG_DOMAIN, LOG_TAG, 'userAuth unavailable in this environment; allowing graceful fallback');
      return 'success';
    }
    if (decision === 'not_enrolled') {
      this.lastErrorCode = USER_AUTH_NOT_ENROLLED;
      this.publish();
      return 'notEnrolled';
    }
    const epoch = this.authEpoch;
    const result = await this.authenticate(promptTitle, true);
    return epoch === this.authEpoch && !this.locked ? result : 'canceled';
  }

  async verifySensitiveAction(promptTitle: string): Promise<AuthAttemptOutcome> {
    this.probeCapabilities();
    if (!this.loaded || this.locked || this.authenticating) return 'busy';
    if (!hasAnyEnrolledAuth(this.capability)) return 'notEnrolled';
    const epoch = this.authEpoch;
    const result = await this.authenticate(promptTitle, this.config.allowPinFallback);
    return epoch === this.authEpoch && !this.locked ? result : 'canceled';
  }

  async setConfirmFullAccess(next: boolean, promptTitle: string): Promise<AuthAttemptOutcome> {
    const epoch = this.authEpoch;
    const result = await this.verifySensitiveAction(promptTitle);
    if (epoch !== this.authEpoch || this.locked) return 'canceled';
    if (result === 'success') {
      this.confirmFullAccess = next;
      this.writePref(KEY_CONFIRM_FULL_ACCESS, next);
    }
    this.publish();
    return result;
  }

  async mayChooseFullAccess(promptTitle: string): Promise<boolean> {
    if (this.locked) return false;
    if (!this.confirmFullAccess) return true;
    return (await this.verifySensitiveAction(promptTitle)) === 'success' && !this.locked;
  }

  async confirmRoutineFullAccess(promptTitle: string): Promise<boolean> {
    if (!this.config.enabled && !this.confirmFullAccess) return true;
    return (await this.verifySensitiveAction(promptTitle)) === 'success' && !this.locked;
  }

  async setEnabled(next: boolean, promptTitle: string): Promise<AuthAttemptOutcome> {
    this.probeCapabilities();
    if (this.locked) return 'canceled';
    if (next === this.config.enabled) {
      this.publish();
      return 'success';
    }
    if (!hasAnyEnrolledAuth(this.capability) && !hasNoDeviceAuth(this.capability)) {
      this.publish();
      return 'canceled';
    }
    if (next && !hasAnyEnrolledAuth(this.capability)) {
      this.lastErrorCode = USER_AUTH_NOT_ENROLLED;
      this.publish();
      return 'notEnrolled';
    }
    // Disabling while the user removed all system credentials must remain possible so they are never stuck.
    if (!next && hasNoDeviceAuth(this.capability)) {
      this.config = {
        enabled: false,
        timeoutMs: this.config.timeoutMs,
        allowPinFallback: this.config.allowPinFallback,
        hideInRecents: this.config.hideInRecents,
      };
      this.locked = false;
      this.backgroundedAt = null;
      this.lastErrorCode = 0;
      this.writePref(KEY_ENABLED, false);
      this.publish();
      this.applyWindowPrivacy();
      return 'success';
    }
    const epoch = this.authEpoch;
    const outcome = await this.authenticate(promptTitle, true);
    if (epoch !== this.authEpoch || this.locked) return 'canceled';
    if (outcome === 'success') {
      this.config = {
        enabled: next,
        timeoutMs: this.config.timeoutMs,
        allowPinFallback: this.config.allowPinFallback,
        hideInRecents: this.config.hideInRecents,
      };
      if (!next) {
        this.locked = false;
        this.backgroundedAt = null;
      }
      this.lastErrorCode = 0;
      this.writePref(KEY_ENABLED, next);
      this.publish();
      this.applyWindowPrivacy();
    } else {
      // Republish so the UI Toggle snaps back to the persisted state.
      this.publish();
    }
    return outcome;
  }

  async setTimeoutMs(ms: number, promptTitle: string): Promise<AuthAttemptOutcome> {
    this.probeCapabilities();
    const epoch = this.authEpoch;
    const result = await applyGuardedTimeoutChange(
      this.config,
      ms,
      this.locked,
      this.capability,
      (allowPin: boolean): Promise<AuthAttemptOutcome> => this.authenticate(promptTitle, allowPin),
    );
    if (epoch !== this.authEpoch || this.locked) return 'canceled';
    if (result.changed) {
      this.config = result.prefs;
      this.lastErrorCode = 0;
      this.writePref(KEY_TIMEOUT_MS, result.prefs.timeoutMs);
      this.publish();
    } else {
      if (result.outcome === 'notEnrolled') {
        this.lastErrorCode = USER_AUTH_NOT_ENROLLED;
      }
      this.publish();
    }
    return result.outcome;
  }

  async setAllowPinFallback(allow: boolean, promptTitle: string): Promise<AuthAttemptOutcome> {
    this.probeCapabilities();
    const epoch = this.authEpoch;
    const result = await applyGuardedPinFallbackChange(
      this.config,
      allow,
      this.locked,
      this.capability,
      (allowPin: boolean): Promise<AuthAttemptOutcome> => this.authenticate(promptTitle, allowPin),
    );
    if (epoch !== this.authEpoch || this.locked) return 'canceled';
    if (result.changed) {
      this.config = result.prefs;
      this.lastErrorCode = 0;
      this.writePref(KEY_ALLOW_PIN_FALLBACK, result.prefs.allowPinFallback);
      this.publish();
    } else {
      if (result.outcome === 'notEnrolled') {
        this.lastErrorCode = USER_AUTH_NOT_ENROLLED;
      }
      // Republish so the UI Toggle snaps back to the persisted state.
      this.publish();
    }
    return result.outcome;
  }

  setHideInRecents(hide: boolean): void {
    if (this.locked || this.config.hideInRecents === hide) {
      return;
    }
    this.config = {
      enabled: this.config.enabled,
      timeoutMs: this.config.timeoutMs,
      allowPinFallback: this.config.allowPinFallback,
      hideInRecents: hide,
    };
    this.writePref(KEY_HIDE_IN_RECENTS, hide);
    this.publish();
    this.applyWindowPrivacy();
  }

  private authenticate(promptTitle: string, allowPinFallback: boolean): Promise<AuthAttemptOutcome> {
    if (this.authenticating) {
      return Promise.resolve('busy');
    }
    const methods = selectAuthMethods(this.capability, allowPinFallback);
    if (methods.length === 0) {
      this.lastErrorCode = USER_AUTH_NOT_ENROLLED;
      this.publish();
      return Promise.resolve('notEnrolled');
    }
    const authTypes = this.toUserAuthTypes(methods);
    const trustLevel = this.selectTrustLevel(methods);
    const authParam: userAuth.AuthParam = {
      challenge: this.generateChallenge(),
      authType: authTypes,
      authTrustLevel: trustLevel,
      skipLockedBiometricAuth: methods.includes('pin'),
    };
    const widgetParam: userAuth.WidgetParam = {
      title: promptTitle.length > 0 ? promptTitle : 'Yuyu Code',
    };

    return new Promise<AuthAttemptOutcome>((resolve: (value: AuthAttemptOutcome) => void): void => {
      let settled = false;
      let instance: userAuth.UserAuthInstance | null = null;
      const finish = (code: number, usedMethod?: AuthMethodKind): void => {
        if (settled) {
          return;
        }
        settled = true;
        this.cancelActive = undefined;
        this.authenticating = false;
        const mayUnlockAppLock = authResultMayUnlockAppLock(
          allowPinFallback,
          this.config.allowPinFallback,
          usedMethod,
        );
        const outcome = mapUserAuthResultCode(code);
        if (outcome === 'success' && mayUnlockAppLock) {
          this.backgroundedAt = null;
        }
        this.lastErrorCode = outcome === 'success' || outcome === 'canceled' ? 0 : code;
        this.publish();
        resolve(outcome);
      };

      try {
        instance = userAuth.getUserAuthInstance(authParam, widgetParam);
        const callback: userAuth.IAuthCallback = {
          onResult: (result: userAuth.UserAuthResult): void => {
            try {
              instance?.off('result', callback);
            } catch {
              // Ignore listener cleanup errors.
            }
            const code = result !== undefined && typeof result.result === 'number' ?
              result.result : USER_AUTH_GENERAL_ERROR;
            const usedMethod = result !== undefined ? this.mapUserAuthType(result.authType) : undefined;
            hilog.info(LOG_DOMAIN, LOG_TAG, 'userAuth result code %{public}d', code);
            finish(code, usedMethod);
          },
        };
        instance.on('result', callback);
        this.cancelActive = (): void => {
          finish(USER_AUTH_CANCELED);
          try {
            instance?.cancel();
          } catch {
            // The system may already have closed its prompt.
          }
        };
        this.authenticating = true;
        this.lastErrorCode = 0;
        this.publish();
        if (!settled) instance.start();
      } catch (err) {
        const code = errorCodeOf(err as Object);
        hilog.warn(LOG_DOMAIN, LOG_TAG, 'userAuth start failed code %{public}d', code);
        finish(code);
      }
    });
  }

  private mapUserAuthType(authType: userAuth.UserAuthType | undefined): AuthMethodKind | undefined {
    if (authType === userAuth.UserAuthType.FACE) {
      return 'face';
    }
    if (authType === userAuth.UserAuthType.FINGERPRINT) {
      return 'fingerprint';
    }
    if (authType === userAuth.UserAuthType.PIN) {
      return 'pin';
    }
    return undefined;
  }

  private toUserAuthTypes(methods: AuthMethodKind[]): userAuth.UserAuthType[] {
    const out: userAuth.UserAuthType[] = [];
    for (const method of methods) {
      if (method === 'face') {
        out.push(userAuth.UserAuthType.FACE);
      } else if (method === 'fingerprint') {
        out.push(userAuth.UserAuthType.FINGERPRINT);
      } else if (method === 'pin') {
        out.push(userAuth.UserAuthType.PIN);
      }
    }
    return out;
  }

  private selectTrustLevel(methods: AuthMethodKind[]): userAuth.AuthTrustLevel {
    let level: userAuth.AuthTrustLevel = userAuth.AuthTrustLevel.ATL2;
    for (const method of methods) {
      const candidate = method === 'face' ? this.faceTrust :
        method === 'fingerprint' ? this.fingerprintTrust : this.pinTrust;
      if (candidate < level) {
        level = candidate;
      }
    }
    return level;
  }

  private probeCapabilities(): void {
    const face = this.probeOne(userAuth.UserAuthType.FACE);
    const fingerprint = this.probeOne(userAuth.UserAuthType.FINGERPRINT);
    const pin = this.probeOne(userAuth.UserAuthType.PIN);
    this.faceTrust = face.trustLevel;
    this.fingerprintTrust = fingerprint.trustLevel;
    this.pinTrust = pin.trustLevel;
    this.capability = {
      face: face.status,
      fingerprint: fingerprint.status,
      pin: pin.status,
    };
  }

  private probeOne(authType: userAuth.UserAuthType): ProbeResult {
    const levels: userAuth.AuthTrustLevel[] = authType === userAuth.UserAuthType.PIN ?
      [userAuth.AuthTrustLevel.ATL2] :
      [userAuth.AuthTrustLevel.ATL2, userAuth.AuthTrustLevel.ATL1];
    for (const level of levels) {
      try {
        userAuth.getAvailableStatus(authType, level);
        return { status: 'available', trustLevel: level };
      } catch (err) {
        const code = errorCodeOf(err as Object);
        if (code === USER_AUTH_TRUST_LEVEL_NOT_SUPPORT) {
          continue;
        }
        if (code === USER_AUTH_NOT_ENROLLED) {
          return { status: 'notEnrolled', trustLevel: level };
        }
        if (code === USER_AUTH_TYPE_NOT_SUPPORT) {
          return { status: 'unsupported', trustLevel: level };
        }
        hilog.warn(LOG_DOMAIN, LOG_TAG, 'getAvailableStatus(%{public}d) error %{public}d', authType, code);
        return { status: 'unknown', trustLevel: level };
      }
    }
    return { status: 'unsupported', trustLevel: userAuth.AuthTrustLevel.ATL2 };
  }

  private generateChallenge(): Uint8Array {
    try {
      // @SuppressWarnings syscap
      const rand = cryptoFramework.createRandom();
      // @SuppressWarnings syscap
      const blob = rand.generateRandomSync(16);
      if (blob !== undefined && blob.data !== undefined && blob.data.length > 0) {
        return blob.data;
      }
    } catch {
      // Fallback below keeps authentication usable even if hardware RNG throws.
    }
    const fallback = new Uint8Array(16);
    for (let i = 0; i < fallback.length; i++) {
      fallback[i] = Math.floor(Math.random() * 256);
    }
    return fallback;
  }

  private applyWindowPrivacy(): void {
    const win = this.mainWindow;
    if (win === undefined) {
      return;
    }
    const privacy = this.config.hideInRecents || this.locked || (this.config.enabled && this.inactive);
    void win.setWindowPrivacyMode(privacy).catch((err: BusinessError): void => {
      hilog.warn(LOG_DOMAIN, LOG_TAG, 'setWindowPrivacyMode(%{public}s) failed %{public}d',
        privacy ? 'true' : 'false', err.code ?? 0);
    });
  }

  private monotonicMs(): number {
    try {
      return systemDateTime.getUptime(systemDateTime.TimeType.STARTUP);
    } catch {
      return Date.now();
    }
  }

  private readPrefs(): SecurityLockPrefs {
    const defaults = defaultSecurityPrefs();
    if (this.prefs === undefined) {
      return defaults;
    }
    return {
      enabled: this.readBoolean(KEY_ENABLED, defaults.enabled),
      timeoutMs: normalizeTimeoutMs(this.readNumber(KEY_TIMEOUT_MS, defaults.timeoutMs)),
      allowPinFallback: this.readBoolean(KEY_ALLOW_PIN_FALLBACK, defaults.allowPinFallback),
      hideInRecents: this.readBoolean(KEY_HIDE_IN_RECENTS, defaults.hideInRecents),
    };
  }

  private writePref(key: string, value: boolean | number): void {
    if (this.prefs === undefined) {
      return;
    }
    try {
      this.prefs.putSync(key, value);
      void this.prefs.flush().catch((): void => {});
    } catch {
      // Ignore transient preference flush failures.
    }
  }

  private readBoolean(key: string, fallback: boolean): boolean {
    try {
      const value = this.prefs?.getSync(key, fallback);
      return typeof value === 'boolean' ? value : fallback;
    } catch {
      return fallback;
    }
  }

  private readNumber(key: string, fallback: number): number {
    try {
      const value = this.prefs?.getSync(key, fallback);
      return typeof value === 'number' ? value : fallback;
    } catch {
      return fallback;
    }
  }

  private downgradePendingNotificationAllow(): void {
    const pending = AppStorage.get<string>(PENDING_NOTIFICATION_ACTION_KEY);
    if (pending === undefined || pending.length === 0) {
      return;
    }
    const next = downgradePendingAllowEnvelope(pending);
    if (next !== pending) {
      AppStorage.setOrCreate<string>(PENDING_NOTIFICATION_ACTION_KEY, next);
    }
  }

  private publish(): void {
    this.syncCover();
    this.rev += 1;
    AppStorage.setOrCreate<SecurityLockSnapshot>(SECURITY_LOCK_STATE_KEY, this.snapshot());
  }
}

export const securityLock: SecurityLockStore = new SecurityLockStore();
export { emptySecuritySnapshot, SecurityLockSnapshot };
