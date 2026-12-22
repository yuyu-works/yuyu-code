// Central HarmonyOS multi-instance store coordinating Official Hosted and Company Self-Hosted
// servers: persists non-secret instance metadata + trusted certificate records, evaluates client
// policies and outbound egress rules, isolates per-instance vaults/caches/hosts on switch, and
// surfaces runtime certificate change alerts.

import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { fileIo } from '@kit.CoreFileKit';
import {
  AccountError,
  AccountInstanceConfig,
  AccountResponse,
  buildCompanyInstanceRecord,
  buildTrustedCertificateRecord,
  canonicalizeCompanyServerOrigin,
  CanonicalOriginFail,
  CanonicalOriginOk,
  certificateHostOfOrigin,
  CertificateEvaluationResult,
  constantTimeHexEqual,
  createOfficialInstanceRecord,
  defaultAccountInstanceConfig,
  EffectiveInstancePolicy,
  evaluateCertificateTrust,
  evaluateInstancePolicy,
  InstanceDiscoveryDocument,
  InstanceProbeResult,
  InstanceRegistry,
  InstanceSwitchTransition,
  isOutboundUrlAllowed,
  LocalManagedPolicyOverride,
  normalizeFingerprintInput,
  OFFICIAL_INSTANCE_ID,
  OutboundRequestContext,
  parseCompanyServerInput,
  ParsedCertificate,
  PinnedCertificateError,
  PinnedCertificateFailureReason,
  pinnedInstanceHttpRequest,
  probeInstanceServer,
  SavedInstanceRecord,
  storageScopeKeyForInstance,
  TEAM_INSTANCES,
  TrustedCertificateRecord,
  UpsertInstanceFail,
  UpsertInstanceOk,
} from '@yuyu/kit';
import { accountAvatarStore } from './AccountAvatarStore';
import {
  resetAccountComputersForInstanceSwitch,
  setOfficialDiscoveryAllowed,
  setOwnRelayAllowed,
} from './AccountComputers';
import { AccountInstanceBinding, applyAccountInstanceBinding, leaveActiveSelfHostedAccount } from './AccountState';
import { SecureAccountVault } from './AccountVault';
import { appUpdateStore } from './AppUpdateStore';
import { getAppVersionName } from './AppVersion';
import { botAvatarImageStore } from './BotAvatarImageStore';
import { purgeInstanceCache, setDeviceCacheScope } from './DeviceCacheStore';
import { LiveHost, setHostStorageScope } from './LiveHost';
import { ManagedPolicyLoadResult, unmanagedPolicyResult, validManagedPolicyResult } from './ManagedPolicySource';
import { ownRelayDiscoveryStore } from './OwnRelayDiscoveryStore';
import { relayRegions } from './RelayRegionStore';
import { siteIcons } from './SiteIconStore';

export const INSTANCE_STATE_KEY: string = 'yuyu_instance_state';
export const INSTANCE_VERIFY_TARGET_KEY: string = 'yuyu_instance_verify_target';

export interface InstanceVerifyTarget {
  origin: string;
  autoProbe: boolean;
  isReverify: boolean;
  rev: number;
}

let verifyTargetRev: number = 0;

export function emptyInstanceVerifyTarget(): InstanceVerifyTarget {
  return { origin: '', autoProbe: false, isReverify: false, rev: 0 };
}

export function setInstanceVerifyTarget(origin: string, autoProbe: boolean, isReverify: boolean): void {
  verifyTargetRev++;
  const next: InstanceVerifyTarget = { origin, autoProbe, isReverify, rev: verifyTargetRev };
  try {
    AppStorage.setOrCreate<InstanceVerifyTarget>(INSTANCE_VERIFY_TARGET_KEY, next);
  } catch {
    // Ignore outside UIAbility stage lifecycle.
  }
}

const PREFS_NAME: string = 'yuyu-instances';
const KEY_REGISTRY_JSON: string = 'registryJson';
const KEY_SERVER_CHOSEN: string = 'serverChosen';

export type RuntimeCertAlertReason = PinnedCertificateFailureReason;

export interface RuntimeCertificateAlert {
  instanceId: string;
  recordId: string;
  instanceName: string;
  origin: string;
  previous: TrustedCertificateRecord;
  observed: ParsedCertificate | null;
  reason: RuntimeCertAlertReason;
  detectedAtMs: number;
}

export type CompanyServerReachability = 'unknown' | 'reachable' | 'offline' | 'server_error';

export interface InstanceViewSnapshot {
  initialized: boolean;
  onboardingPending: boolean;
  activeId: string;
  activeInstance: SavedInstanceRecord;
  instances: SavedInstanceRecord[];
  policy: EffectiveInstancePolicy;
  managedLocked: boolean;
  managedCorrupted: boolean;
  registryRecoveryPending: boolean;
  serverReachability: CompanyServerReachability;
  certAlert: RuntimeCertificateAlert | null;
  rev: number;
}

export type CompanyProbeErrorCode =
  | ''
  | 'empty'
  | 'not_https'
  | 'invalid_url'
  | 'invalid_config'
  | 'has_credentials'
  | 'has_path_or_query'
  | 'official_domain'
  | 'managed_locked'
  | 'network'
  | 'timeout'
  | 'invalid_certificate'
  | 'hostname_mismatch'
  | 'expired'
  | 'not_yet_valid'
  | 'redirect_refused'
  | 'origin_mismatch'
  | 'server_error'
  | 'http_error'
  | 'discovery_invalid'
  | 'instance_id_changed';

export interface CompanyServerProbeOutcome {
  ok: boolean;
  error: CompanyProbeErrorCode;
  httpStatus: number;
  origin: string;
  suggestedFingerprint: string;
  certificate: ParsedCertificate | null;
  trustedBySystem: boolean;
  discovery: InstanceDiscoveryDocument | null;
  existing: SavedInstanceRecord | null;
  trust: CertificateEvaluationResult | null;
  policy: EffectiveInstancePolicy | null;
}

export interface ConfirmCompanyServerResult {
  ok: boolean;
  error: string;
  record: SavedInstanceRecord | null;
  policy: EffectiveInstancePolicy | null;
}

export function emptyInstanceSnapshot(): InstanceViewSnapshot {
  const official = createOfficialInstanceRecord();
  const policy = evaluateInstancePolicy(official, getAppVersionName(), Date.now(), {
    onboardingPending: TEAM_INSTANCES,
  });
  return {
    initialized: false,
    onboardingPending: TEAM_INSTANCES,
    activeId: OFFICIAL_INSTANCE_ID,
    activeInstance: official,
    instances: [official],
    policy,
    managedLocked: false,
    managedCorrupted: false,
    registryRecoveryPending: false,
    serverReachability: 'unknown',
    certAlert: null,
    rev: 0,
  };
}

function fileExistsSync(path: string): boolean {
  if (path.length === 0) {
    return false;
  }
  try {
    return fileIo.accessSync(path);
  } catch {
    return false;
  }
}

export class InstanceStore {
  /** Hook attached by AppStore to tear down old hosts/UI state and restore the newly active instance. */
  onInstanceSwitched: ((nextScopeKey: string) => void) | null = null;

  private readonly registry: InstanceRegistry = new InstanceRegistry();
  private prefs: preferences.Preferences | undefined = undefined;
  private filesDir: string = '';
  private initialized: boolean = false;
  private onboardingPending: boolean = TEAM_INSTANCES;
  private managedOverride: LocalManagedPolicyOverride | null = null;
  private managedCorrupted: boolean = false;
  private registryRecoveryPending: boolean = false;
  private managedTargetUnregistered: boolean = false;
  private serverReachability: CompanyServerReachability = 'unknown';
  private certAlert: RuntimeCertificateAlert | null = null;
  private readonly observedPolicyVersions: Map<string, number> = new Map();
  private rev: number = 0;

  private normalizeManagedInput(
    managedInput: ManagedPolicyLoadResult | LocalManagedPolicyOverride | null,
  ): ManagedPolicyLoadResult {
    if (managedInput === null) {
      return unmanagedPolicyResult();
    }
    const asLoad = managedInput as ManagedPolicyLoadResult;
    if (asLoad.kind === 'unmanaged' || asLoad.kind === 'valid' || asLoad.kind === 'corrupted') {
      return asLoad;
    }
    return validManagedPolicyResult(managedInput as LocalManagedPolicyOverride);
  }

  private hasValidManagedCertFormat(override: LocalManagedPolicyOverride | null): boolean {
    if (override === null || override.lockedCertificateSha256 === undefined || override.lockedCertificateSha256 === null) {
      return true;
    }
    const raw = override.lockedCertificateSha256.trim();
    if (raw.length === 0) {
      return true;
    }
    return normalizeFingerprintInput(raw) !== null;
  }

  initialize(
    context: common.Context,
    filesDir: string,
    managedPolicy: ManagedPolicyLoadResult | LocalManagedPolicyOverride | null = null,
  ): void {
    if (this.initialized) {
      return;
    }
    this.initialized = true;
    this.filesDir = filesDir;

    // Default-OFF feature gate: when TEAM_INSTANCES is disabled, stay strictly on Official Hosted
    // with zero behavioral change to existing onboarding, updates, relays, or account storage.
    if (!TEAM_INSTANCES) {
      this.onboardingPending = false;
      this.managedOverride = null;
      this.managedCorrupted = false;
      this.registryRecoveryPending = false;
      this.managedTargetUnregistered = false;
      this.installStoreGates();
      this.publish();
      return;
    }

    let prefsLoadFailed = false;
    try {
      this.prefs = preferences.getPreferencesSync(context, { name: PREFS_NAME });
    } catch {
      this.prefs = undefined;
      prefsLoadFailed = true;
    }

    let restoreFailed = false;
    if (prefsLoadFailed) {
      // Fail-closed: storage error must never silently fall back to Official public egress.
      this.registryRecoveryPending = true;
      restoreFailed = true;
    } else {
      const rawRegistry = this.readString(KEY_REGISTRY_JSON);
      if (rawRegistry.length > 0) {
        const restoreRes = this.registry.restoreFromJsonDetailed(rawRegistry);
        if (!restoreRes.ok) {
          this.registryRecoveryPending = true;
          restoreFailed = true;
        }
      }
    }

    // Managed policy comes ONLY from a caller-provided read-only enterprise config,
    // never from locally writable app preferences or environment overrides.
    const managedLoad = this.normalizeManagedInput(managedPolicy);
    if (managedLoad.kind === 'corrupted') {
      this.managedOverride = null;
      this.managedCorrupted = true;
    } else if (managedLoad.kind === 'valid' && managedLoad.policy !== null) {
      this.managedOverride = managedLoad.policy;
      if (!this.hasValidManagedCertFormat(this.managedOverride)) {
        // Non-empty malformed lockedCertificateSha256 fails closed rather than acting as unset.
        this.managedCorrupted = true;
      }
      const wantsLock = (this.managedOverride.lockedToInstanceId !== null &&
        this.managedOverride.lockedToInstanceId.trim().length > 0) ||
        (this.managedOverride.lockedInstanceOrigin !== undefined &&
          this.managedOverride.lockedInstanceOrigin !== null &&
          this.managedOverride.lockedInstanceOrigin.trim().length > 0);
      if (wantsLock) {
        const lockOk = this.registry.setManagedLock(
          this.managedOverride.lockedToInstanceId,
          this.managedOverride.lockedInstanceOrigin ?? null,
        );
        if (!lockOk) {
          this.managedCorrupted = true;
        }
      }
    } else {
      this.managedOverride = null;
      this.managedCorrupted = false;
    }

    const savedInstances = this.registry.listInstances();
    for (let i = 0; i < savedInstances.length; i++) {
      const item = savedInstances[i];
      this.observedPolicyVersions.set(item.id, item.policy.policyVersion);
    }

    const activeAtStart = this.registry.activeInstance();
    // If managed-locked to a company target not yet registered on this device (including upgrades
    // with a pre-existing legacy official vault), stay locked out of Official until verified.
    if (this.registry.isManagedLocked() && activeAtStart.mode !== 'self-hosted') {
      this.managedTargetUnregistered = true;
    }

    // Enforce managed lockedCertificateSha256 at startup (fail-closed if saved cert mismatches).
    const lockedFp = this.normalizedLockedCertSha256();
    if ((this.managedCorrupted || lockedFp !== null) &&
      activeAtStart.mode === 'self-hosted' && activeAtStart.certificate !== null) {
      if (this.managedCorrupted || lockedFp === null ||
        !constantTimeHexEqual(activeAtStart.certificate.fingerprintSha256.trim().toLowerCase(), lockedFp)) {
        this.certAlert = {
          instanceId: activeAtStart.instanceId,
          recordId: activeAtStart.id,
          instanceName: activeAtStart.name,
          origin: activeAtStart.origin,
          previous: activeAtStart.certificate,
          observed: null,
          reason: 'certificate_changed',
          detectedAtMs: Date.now(),
        };
      }
    }

    const chosen = this.readBool(KEY_SERVER_CHOSEN, false);
    const hasCompanyServer = savedInstances.length > 1;
    const hasLegacyOfficialVault = fileExistsSync(`${filesDir}/account-v1.sealed`);
    if (this.managedCorrupted || this.managedTargetUnregistered || restoreFailed) {
      // Never clear onboarding/recovery lock when managed config is corrupted, target is missing,
      // or persisted registry failed to restore.
      this.onboardingPending = true;
    } else if (chosen || hasCompanyServer || hasLegacyOfficialVault) {
      this.onboardingPending = false;
      if (!chosen) {
        this.writePref(KEY_SERVER_CHOSEN, true);
      }
    } else {
      this.onboardingPending = true;
    }

    this.installStoreGates();
    this.applyActiveScope(false);
    this.publish();
  }

  private normalizedLockedCertSha256(): string | null {
    const raw = this.managedOverride?.lockedCertificateSha256;
    if (raw === undefined || raw === null || raw.trim().length === 0) {
      return null;
    }
    return normalizeFingerprintInput(raw);
  }

  private installStoreGates(): void {
    appUpdateStore.setUpdateCheckAllowed((): boolean => this.activePolicy().allowPublicUpdateCheck);
    relayRegions.setOfficialRelayAllowed((): boolean => this.activePolicy().allowOfficialRelay);
    relayRegions.setOwnRelayAllowed((origin: string): boolean => this.isUrlAllowed(origin, 'own_relay'));
    setOfficialDiscoveryAllowed((): boolean => {
      const policy = this.activePolicy();
      return policy.allowOfficialRelay && policy.allowDeviceListManagement;
    });
    setOwnRelayAllowed((origin: string): boolean => this.isUrlAllowed(origin, 'own_relay'));
    siteIcons.setExternalFetchAllowed((): boolean => this.activePolicy().allowExternalSiteIcons);
    accountAvatarStore.setUrlAllowed((url: string): boolean => this.isUrlAllowed(url, 'avatar'));
  }

  activeInstance(): SavedInstanceRecord {
    return this.registry.activeInstance();
  }

  activeScopeKey(): string {
    return storageScopeKeyForInstance(this.registry.activeInstance());
  }

  listInstances(): SavedInstanceRecord[] {
    return this.registry.listInstances();
  }

  isManagedLocked(): boolean {
    return this.managedCorrupted || this.registry.isManagedLocked();
  }

  isManagedCorrupted(): boolean {
    return this.managedCorrupted;
  }

  isRegistryRecoveryPending(): boolean {
    return this.registryRecoveryPending;
  }

  isOnboardingPending(): boolean {
    return this.onboardingPending;
  }

  currentCertAlert(): RuntimeCertificateAlert | null {
    return this.certAlert;
  }

  setServerReachability(state: CompanyServerReachability): void {
    if (this.serverReachability === state) {
      return;
    }
    this.serverReachability = state;
    this.publish();
  }

  /** Re-probes the currently active company server to refresh reachability and certificate status. */
  async recheckActiveCompanyServer(nowMs: number = Date.now()): Promise<CompanyServerProbeOutcome | null> {
    const active = this.registry.activeInstance();
    if (active.mode !== 'self-hosted') {
      return null;
    }
    const outcome = await this.probeCompanyServer(active.origin, nowMs);
    if (outcome.ok) {
      if (outcome.trust !== null && outcome.trust.changeStatus === 'changed' && outcome.certificate !== null) {
        this.reportRuntimeCertificateChange(active, outcome.certificate, 'certificate_changed');
      } else {
        this.serverReachability = 'reachable';
        this.publish();
      }
    } else if (outcome.error === 'server_error') {
      this.serverReachability = 'server_error';
      this.publish();
    } else if (outcome.error === 'network' || outcome.error === 'timeout') {
      this.serverReachability = 'offline';
      this.publish();
    }
    return outcome;
  }

  activePolicy(nowMs: number = Date.now()): EffectiveInstancePolicy {
    const active = this.registry.activeInstance();
    const hasCertAlert = this.certAlert !== null && this.certAlert.recordId === active.id;
    return evaluateInstancePolicy(active, getAppVersionName(), nowMs, {
      previousPolicyVersion: this.observedPolicyVersions.get(active.id),
      localOverride: this.managedOverride ?? undefined,
      onboardingPending: this.onboardingPending,
      certificateChanged: hasCertAlert,
      managedPolicyCorrupted: this.managedCorrupted,
      registryRecoveryPending: this.registryRecoveryPending,
      managedTargetUnregistered: this.managedTargetUnregistered,
    });
  }

  policyForInstance(record: SavedInstanceRecord, nowMs: number = Date.now()): EffectiveInstancePolicy {
    const hasCertAlert = this.certAlert !== null && this.certAlert.recordId === record.id;
    return evaluateInstancePolicy(record, getAppVersionName(), nowMs, {
      previousPolicyVersion: this.observedPolicyVersions.get(record.id),
      localOverride: this.managedOverride ?? undefined,
      onboardingPending: this.onboardingPending && record.id === OFFICIAL_INSTANCE_ID,
      certificateChanged: hasCertAlert,
      managedPolicyCorrupted: this.managedCorrupted,
      registryRecoveryPending: this.registryRecoveryPending,
      managedTargetUnregistered: this.managedTargetUnregistered && record.id === OFFICIAL_INSTANCE_ID,
    });
  }

  isUrlAllowed(rawUrl: string, context: OutboundRequestContext): boolean {
    return isOutboundUrlAllowed(rawUrl, context, this.activePolicy()).allowed;
  }

  /** Marks initial server choice complete (refused when managed-locked or corrupted). */
  markServerChosen(): void {
    if (this.managedCorrupted || this.managedTargetUnregistered || this.registry.isManagedLocked()) {
      return;
    }
    if (!this.onboardingPending && !this.registryRecoveryPending) {
      return;
    }
    this.onboardingPending = false;
    this.registryRecoveryPending = false;
    this.writePref(KEY_SERVER_CHOSEN, true);
    this.publish();
    if (this.activePolicy().allowOfficialRelay) {
      relayRegions.accountChanged();
    }
  }

  clearCertificateAlert(): void {
    if (this.certAlert === null) {
      return;
    }
    this.certAlert = null;
    this.publish();
  }

  /** Probes a candidate company server (TLS leaf inspection + unauthenticated GET /api/v1/instance). */
  async probeCompanyServer(rawInput: string, nowMs: number = Date.now()): Promise<CompanyServerProbeOutcome> {
    if (this.managedCorrupted) {
      return {
        ok: false,
        error: 'managed_locked',
        httpStatus: 0,
        origin: '',
        suggestedFingerprint: '',
        certificate: null,
        trustedBySystem: false,
        discovery: null,
        existing: null,
        trust: null,
        policy: null,
      };
    }
    const parsedInput = parseCompanyServerInput(rawInput);
    if (parsedInput.badConfig) {
      return {
        ok: false,
        error: 'invalid_config',
        httpStatus: 0,
        origin: '',
        suggestedFingerprint: '',
        certificate: null,
        trustedBySystem: false,
        discovery: null,
        existing: null,
        trust: null,
        policy: null,
      };
    }
    const canonical = canonicalizeCompanyServerOrigin(parsedInput.originRaw);
    if (canonical.ok === false) {
      const fail = canonical as CanonicalOriginFail;
      return {
        ok: false,
        error: fail.error,
        httpStatus: 0,
        origin: '',
        suggestedFingerprint: parsedInput.suggestedFingerprint,
        certificate: null,
        trustedBySystem: false,
        discovery: null,
        existing: null,
        trust: null,
        policy: null,
      };
    }
    const validOrigin = (canonical as CanonicalOriginOk).origin;

    const existing = this.registry.findByOrigin(validOrigin);
    if (this.registry.isManagedLocked()) {
      const lockedOrigin = this.registry.managedLockedOrigin();
      if (lockedOrigin !== null && lockedOrigin.toLowerCase() !== validOrigin.toLowerCase()) {
        return {
          ok: false,
          error: 'managed_locked',
          httpStatus: 0,
          origin: validOrigin,
          suggestedFingerprint: parsedInput.suggestedFingerprint,
          certificate: null,
          trustedBySystem: false,
          discovery: null,
          existing,
          trust: null,
          policy: null,
        };
      }
    }

    const probe: InstanceProbeResult = await probeInstanceServer(validOrigin, 15000);
    const previousTrust = existing?.certificate ?? null;
    const host = certificateHostOfOrigin(validOrigin);
    const lockedCertFp = this.managedOverride?.lockedCertificateSha256 ?? null;

    if (!probe.ok) {
      const cert = probe.certificate;
      const trust = cert !== null
        ? evaluateCertificateTrust({
            certificate: cert,
            hostname: host,
            nowMs,
            trustedBySystem: probe.trustedBySystem,
            previous: previousTrust,
            userEnteredFingerprint: '',
            lockedCertificateSha256: lockedCertFp,
          })
        : null;
      let mappedError: CompanyProbeErrorCode = 'network';
      if (probe.error === 'invalid_certificate' || probe.error === 'hostname_mismatch' ||
        probe.error === 'expired' || probe.error === 'not_yet_valid' ||
        probe.error === 'redirect_refused' || probe.error === 'http_error' ||
        probe.error === 'network' || probe.error === 'timeout' ||
        probe.error === 'origin_mismatch' || probe.error === 'server_error') {
        mappedError = probe.error;
      } else {
        mappedError = 'discovery_invalid';
      }
      return {
        ok: false,
        error: mappedError,
        httpStatus: probe.httpStatus,
        origin: validOrigin,
        suggestedFingerprint: '',
        certificate: cert,
        trustedBySystem: probe.trustedBySystem,
        discovery: null,
        existing,
        trust,
        policy: null,
      };
    }

    const doc = probe.discovery!;
    const cert = probe.certificate!;
    if (existing !== null && existing.instanceId !== doc.instanceId) {
      return {
        ok: false,
        error: 'instance_id_changed',
        httpStatus: probe.httpStatus,
        origin: validOrigin,
        suggestedFingerprint: '',
        certificate: cert,
        trustedBySystem: probe.trustedBySystem,
        discovery: doc,
        existing,
        trust: evaluateCertificateTrust({
          certificate: cert,
          hostname: host,
          nowMs,
          trustedBySystem: probe.trustedBySystem,
          previous: previousTrust,
          userEnteredFingerprint: '',
          lockedCertificateSha256: lockedCertFp,
        }),
        policy: null,
      };
    }

    const trust = evaluateCertificateTrust({
      certificate: cert,
      hostname: host,
      nowMs,
      trustedBySystem: probe.trustedBySystem,
      previous: previousTrust,
      userEnteredFingerprint: '',
      lockedCertificateSha256: lockedCertFp,
    });
    const previewCert = buildTrustedCertificateRecord(
      cert,
      trust.resultingTrustMode,
      false,
      nowMs,
    );
    const previewRecord = buildCompanyInstanceRecord(doc, previewCert, nowMs, existing?.addedAtMs);
    const policy = evaluateInstancePolicy(previewRecord, getAppVersionName(), nowMs, {
      previousPolicyVersion: existing?.policy.policyVersion,
      localOverride: this.managedOverride ?? undefined,
      onboardingPending: false,
    });

    return {
      ok: true,
      error: '',
      httpStatus: probe.httpStatus,
      origin: validOrigin,
      suggestedFingerprint: '',
      certificate: cert,
      trustedBySystem: probe.trustedBySystem,
      discovery: doc,
      existing,
      trust,
      policy,
    };
  }

  /**
   * Commits an explicitly user-verified company server, saves its pinned certificate record,
   * and switches the app into its isolated storage scope.
   */
  confirmAndSelectCompanyServer(
    probe: CompanyServerProbeOutcome,
    userItFingerprint: string,
    nowMs: number = Date.now(),
  ): ConfirmCompanyServerResult {
    if (this.managedCorrupted) {
      return { ok: false, error: 'managed_policy_corrupted', record: null, policy: null };
    }
    if (!probe.ok || probe.certificate === null || probe.discovery === null) {
      return { ok: false, error: 'probe_incomplete', record: null, policy: null };
    }
    const existing = this.registry.findByOrigin(probe.origin);
    const evaluation = evaluateCertificateTrust({
      certificate: probe.certificate,
      hostname: certificateHostOfOrigin(probe.origin),
      nowMs,
      trustedBySystem: probe.trustedBySystem,
      previous: existing?.certificate ?? null,
      userEnteredFingerprint: userItFingerprint,
      lockedCertificateSha256: this.managedOverride?.lockedCertificateSha256 ?? null,
    });
    if (!evaluation.canConfirmTrust) {
      return {
        ok: false,
        error: evaluation.hardBlockReason !== 'none' ? evaluation.hardBlockReason : 'certificate_not_confirmed',
        record: null,
        policy: null,
      };
    }
    const trustedCert = buildTrustedCertificateRecord(
      probe.certificate,
      evaluation.resultingTrustMode,
      evaluation.userFingerprintStatus === 'matched',
      nowMs,
    );
    const record = buildCompanyInstanceRecord(probe.discovery, trustedCert, nowMs, existing?.addedAtMs);
    const policy = evaluateInstancePolicy(record, getAppVersionName(), nowMs, {
      previousPolicyVersion: existing?.policy.policyVersion,
      localOverride: this.managedOverride ?? undefined,
      onboardingPending: false,
      managedPolicyCorrupted: this.managedCorrupted,
    });
    if (policy.policyBlocked) {
      return {
        ok: false,
        error: policy.policyBlockReasons[0] ?? 'policy_blocked',
        record: null,
        policy,
      };
    }

    const upsert = this.registry.upsertCompanyInstance(record);
    if (upsert.ok === false) {
      const fail = upsert as UpsertInstanceFail;
      return { ok: false, error: fail.error, record: null, policy };
    }
    const okUpsert = upsert as UpsertInstanceOk;
    const prevVersion = this.observedPolicyVersions.get(okUpsert.record.id) ?? 0;
    if (okUpsert.record.policy.policyVersion > prevVersion) {
      this.observedPolicyVersions.set(okUpsert.record.id, okUpsert.record.policy.policyVersion);
    }

    const previousActive = this.registry.activeInstance();
    const switchingAway = previousActive.id !== okUpsert.record.id;
    if (switchingAway && previousActive.mode === 'self-hosted' && this.registry.canSelect(okUpsert.record.id)) {
      leaveActiveSelfHostedAccount();
    }
    const transition = this.registry.select(okUpsert.record.id);
    if (!transition.ok) {
      return { ok: false, error: transition.error, record: null, policy };
    }

    this.onboardingPending = false;
    this.registryRecoveryPending = false;
    this.managedTargetUnregistered = false;
    this.serverReachability = 'reachable';
    this.writePref(KEY_SERVER_CHOSEN, true);
    if (this.certAlert !== null && this.certAlert.recordId === okUpsert.record.id) {
      this.certAlert = null;
    }
    this.persistRegistry();
    this.applyActiveScope(switchingAway || okUpsert.replacedExisting);
    this.publish();
    return { ok: true, error: '', record: okUpsert.record, policy: this.activePolicy(nowMs) };
  }

  /** Records a successful certificate re-check when the saved certificate is unchanged (no re-paste required). */
  acknowledgeUnchangedCertificate(probe: CompanyServerProbeOutcome, nowMs: number = Date.now()): boolean {
    if (this.managedCorrupted || !probe.ok || probe.existing === null || probe.certificate === null || probe.discovery === null) {
      return false;
    }
    const existing = this.registry.findByOrigin(probe.origin);
    if (existing === null || existing.certificate === null) {
      return false;
    }
    const evaluation = evaluateCertificateTrust({
      certificate: probe.certificate,
      hostname: certificateHostOfOrigin(probe.origin),
      nowMs,
      trustedBySystem: probe.trustedBySystem,
      previous: existing.certificate,
      userEnteredFingerprint: '',
      lockedCertificateSha256: this.managedOverride?.lockedCertificateSha256 ?? null,
    });
    if (evaluation.hardBlocked || evaluation.changeStatus !== 'unchanged') {
      return false;
    }
    const refreshedCert: TrustedCertificateRecord = {
      fingerprintSha256: existing.certificate.fingerprintSha256,
      spkiPin: existing.certificate.spkiPin,
      issuer: probe.certificate.issuer,
      subject: probe.certificate.subject,
      sans: existing.certificate.sans.slice(),
      notBeforeMs: probe.certificate.notBeforeMs,
      notAfterMs: probe.certificate.notAfterMs,
      trustMode: existing.certificate.trustMode,
      trustedAtMs: existing.certificate.trustedAtMs,
      verifiedOutOfBand: existing.certificate.verifiedOutOfBand,
    };
    const updated = buildCompanyInstanceRecord(probe.discovery, refreshedCert, nowMs, existing.addedAtMs);
    const upsert = this.registry.upsertCompanyInstance(updated);
    if (!upsert.ok) {
      return false;
    }
    if (this.certAlert !== null && this.certAlert.recordId === existing.id) {
      this.certAlert = null;
    }
    if (this.registry.activeInstance().id === existing.id) {
      this.serverReachability = 'reachable';
    }
    this.persistRegistry();
    this.publish();
    return true;
  }

  /** Switches active server instance (Official Hosted or a saved Company Server). */
  switchInstance(id: string): InstanceSwitchTransition {
    const previousActive = this.registry.activeInstance();
    if (this.managedCorrupted) {
      return {
        ok: false,
        error: 'managed_locked',
        previousId: previousActive.id,
        nextId: previousActive.id,
        previousScope: storageScopeKeyForInstance(previousActive),
        nextScope: storageScopeKeyForInstance(previousActive),
      };
    }
    if (previousActive.id !== id && previousActive.mode === 'self-hosted' && this.registry.canSelect(id)) {
      leaveActiveSelfHostedAccount();
    }
    const transition = this.registry.select(id);
    if (!transition.ok) {
      return transition;
    }
    this.onboardingPending = false;
    this.registryRecoveryPending = false;
    this.serverReachability = 'unknown';
    this.writePref(KEY_SERVER_CHOSEN, true);
    this.persistRegistry();
    if (transition.error !== 'unchanged') {
      if (this.certAlert !== null && this.certAlert.recordId !== id) {
        this.certAlert = null;
      }
      this.applyActiveScope(true);
    }
    this.publish();
    return transition;
  }

  /** Removes a saved company server and purges its isolated vault, hosts, discovery links, and cache. */
  async removeCompanyServer(id: string): Promise<boolean> {
    if (this.managedCorrupted) {
      return false;
    }
    const previousActive = this.registry.activeInstance();
    if (!this.registry.canRemove(id)) {
      return false;
    }
    if (previousActive.id === id && previousActive.mode === 'self-hosted') {
      leaveActiveSelfHostedAccount();
    }
    const result = this.registry.remove(id);
    if (!result.removed) {
      return false;
    }
    if (this.certAlert !== null && this.certAlert.recordId === id) {
      this.certAlert = null;
    }
    this.observedPolicyVersions.delete(id);
    this.persistRegistry();

    // Purge all isolated per-instance data for the removed scope.
    SecureAccountVault.purgeScope(this.filesDir, result.removedScope);
    purgeInstanceCache(result.removedScope);
    await LiveHost.purgeScopeHosts(result.removedScope);
    await ownRelayDiscoveryStore.purgeScope(result.removedScope);

    if (result.transition !== null) {
      this.applyActiveScope(true);
    }
    this.publish();
    return true;
  }

  reportRuntimeCertificateChange(
    record: SavedInstanceRecord,
    observed: ParsedCertificate | null,
    reason: RuntimeCertAlertReason,
  ): void {
    if (record.certificate === null) {
      return;
    }
    this.certAlert = {
      instanceId: record.instanceId,
      recordId: record.id,
      instanceName: record.name,
      origin: record.origin,
      previous: record.certificate,
      observed,
      reason,
      detectedAtMs: Date.now(),
    };
    this.publish();
  }

  private buildAccountConfig(instance: SavedInstanceRecord): AccountInstanceConfig {
    if (instance.mode === 'hosted') {
      return defaultAccountInstanceConfig();
    }
    return {
      mode: 'self-hosted',
      instanceId: instance.instanceId,
      origin: instance.origin,
      oidcStartPath: instance.oidcStartPath,
      tokenPath: instance.tokenPath,
      revokePath: instance.revokePath,
      mePath: instance.mePath,
      minimumClientVersion: instance.minimumClientVersion,
    };
  }

  private buildAccountBinding(instance: SavedInstanceRecord): AccountInstanceBinding {
    const scopeKey = storageScopeKeyForInstance(instance);
    const config = this.buildAccountConfig(instance);
    const boundRecord = instance;
    const boundCert = instance.certificate;
    const boundPolicy = this.policyForInstance(instance);
    const binding: AccountInstanceBinding = {
      scopeKey,
      filesDir: this.filesDir,
      config,
      // Evaluate against THIS instance's captured policy so leaving/removing a server can still
      // deliver POST /api/oauth/revoke to its own origin after the active instance switches.
      isOutboundAllowed: (url: string, context: 'account_api' | 'oidc_browser'): boolean =>
        isOutboundUrlAllowed(url, context, boundPolicy).allowed,
    };
    if (boundRecord.mode === 'self-hosted') {
      binding.pinnedRequest = async (
        path: string,
        method: string,
        headers: Record<string, string>,
        body: string,
      ): Promise<AccountResponse> => {
        const latest = this.registry.findById(boundRecord.id);
        const cert = latest !== null ? latest.certificate : boundCert;
        const targetRecord = latest !== null ? latest : boundRecord;
        if (cert === null) {
          throw new AccountError('certificate_changed');
        }
        if (this.certAlert !== null && this.certAlert.recordId === targetRecord.id) {
          throw new AccountError('certificate_changed');
        }
        if (this.managedCorrupted) {
          throw new AccountError('policy_blocked');
        }
        const lockedFp = this.normalizedLockedCertSha256();
        if (lockedFp !== null &&
          !constantTimeHexEqual(cert.fingerprintSha256.trim().toLowerCase(), lockedFp)) {
          this.reportRuntimeCertificateChange(targetRecord, null, 'certificate_changed');
          throw new AccountError('certificate_changed');
        }
        try {
          const response = await pinnedInstanceHttpRequest(
            targetRecord.origin,
            cert,
            method,
            path,
            headers,
            body,
            15000,
            lockedFp,
          );
          if (this.registry.activeInstance().id === targetRecord.id) {
            if (response.status >= 500 && response.status < 600) {
              this.setServerReachability('server_error');
            } else {
              this.setServerReachability('reachable');
            }
          }
          return { status: response.status, body: response.body };
        } catch (error) {
          if (error instanceof PinnedCertificateError) {
            this.reportRuntimeCertificateChange(targetRecord, error.observed, error.reason);
            throw new AccountError('certificate_changed');
          }
          if (this.registry.activeInstance().id === targetRecord.id) {
            this.setServerReachability('offline');
          }
          throw error as Error;
        }
      };
    }
    return binding;
  }

  private applyActiveScope(isSwitch: boolean): void {
    const active = this.registry.activeInstance();
    const scopeKey = storageScopeKeyForInstance(active);
    setHostStorageScope(scopeKey);
    setDeviceCacheScope(scopeKey);
    if (isSwitch) {
      accountAvatarStore.onInstanceSwitched();
      botAvatarImageStore.clearMemory();
      siteIcons.clear();
      resetAccountComputersForInstanceSwitch();
      appUpdateStore.resetForInstanceSwitch();
    }
    ownRelayDiscoveryStore.switchScope(scopeKey);
    applyAccountInstanceBinding(this.buildAccountBinding(active));
    if (isSwitch) {
      relayRegions.onInstanceSwitched();
      this.onInstanceSwitched?.(scopeKey);
    }
  }

  private persistRegistry(): void {
    this.writePref(KEY_REGISTRY_JSON, this.registry.serialize());
  }

  private readString(key: string): string {
    const val = this.prefs?.getSync(key, '');
    return typeof val === 'string' ? val : '';
  }

  private readBool(key: string, fallback: boolean): boolean {
    const val = this.prefs?.getSync(key, fallback);
    return typeof val === 'boolean' ? val : fallback;
  }

  private writePref(key: string, value: string | boolean): void {
    if (this.prefs === undefined) {
      return;
    }
    try {
      this.prefs.putSync(key, value);
      void this.prefs.flush().catch((): void => {});
    } catch {
      // Non-fatal persistence error; in-memory state stays authoritative for this session.
    }
  }

  private publish(): void {
    this.rev++;
    const active = this.registry.activeInstance();
    const snapshot: InstanceViewSnapshot = {
      initialized: this.initialized,
      onboardingPending: this.onboardingPending,
      activeId: active.id,
      activeInstance: active,
      instances: this.registry.listInstances(),
      policy: this.activePolicy(),
      managedLocked: this.isManagedLocked(),
      managedCorrupted: this.managedCorrupted,
      registryRecoveryPending: this.registryRecoveryPending,
      serverReachability: this.serverReachability,
      certAlert: this.certAlert,
      rev: this.rev,
    };
    try {
      AppStorage.setOrCreate<InstanceViewSnapshot>(INSTANCE_STATE_KEY, snapshot);
    } catch {
      // Ignore outside UIAbility stage lifecycle (e.g. unit tests).
    }
  }
}

export const instanceStore: InstanceStore = new InstanceStore();

export function initializeInstanceStore(
  context: common.Context,
  filesDir: string,
  managedPolicy: ManagedPolicyLoadResult | LocalManagedPolicyOverride | null = null,
): void {
  instanceStore.initialize(context, filesDir, managedPolicy);
}
