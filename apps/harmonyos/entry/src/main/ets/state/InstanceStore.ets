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
  CertificateEvaluationResult,
  constantTimeHexEqual,
  createOfficialInstanceRecord,
  defaultAccountInstanceConfig,
  displayHostOfOrigin,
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
import { resetAccountComputersForInstanceSwitch, setOfficialDiscoveryAllowed } from './AccountComputers';
import { AccountInstanceBinding, applyAccountInstanceBinding, leaveActiveSelfHostedAccount } from './AccountState';
import { SecureAccountVault } from './AccountVault';
import { appUpdateStore } from './AppUpdateStore';
import { getAppVersionName } from './AppVersion';
import { botAvatarImageStore } from './BotAvatarImageStore';
import { purgeInstanceCache, setDeviceCacheScope } from './DeviceCacheStore';
import { LiveHost, setHostStorageScope } from './LiveHost';
import { ownRelayDiscoveryStore } from './OwnRelayDiscoveryStore';
import { relayRegions } from './RelayRegionStore';
import { siteIcons } from './SiteIconStore';

export const INSTANCE_STATE_KEY: string = 'yuyu_instance_state';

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

export interface InstanceViewSnapshot {
  initialized: boolean;
  onboardingPending: boolean;
  activeId: string;
  activeInstance: SavedInstanceRecord;
  instances: SavedInstanceRecord[];
  policy: EffectiveInstancePolicy;
  managedLocked: boolean;
  certAlert: RuntimeCertificateAlert | null;
  rev: number;
}

export type CompanyProbeErrorCode =
  | ''
  | 'empty'
  | 'not_https'
  | 'invalid_url'
  | 'has_credentials'
  | 'has_path_or_query'
  | 'official_domain'
  | 'managed_locked'
  | 'network'
  | 'invalid_certificate'
  | 'hostname_mismatch'
  | 'expired'
  | 'not_yet_valid'
  | 'redirect_refused'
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
  private certAlert: RuntimeCertificateAlert | null = null;
  private readonly observedPolicyVersions: Map<string, number> = new Map();
  private rev: number = 0;

  initialize(
    context: common.Context,
    filesDir: string,
    managedPolicy: LocalManagedPolicyOverride | null = null,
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
      this.installStoreGates();
      this.publish();
      return;
    }

    try {
      this.prefs = preferences.getPreferencesSync(context, { name: PREFS_NAME });
    } catch {
      this.prefs = undefined;
    }

    const rawRegistry = this.readString(KEY_REGISTRY_JSON);
    if (rawRegistry.length > 0) {
      this.registry.restoreFromJson(rawRegistry);
    }

    // Managed policy comes ONLY from a caller-provided read-only enterprise MDM config,
    // never from locally writable app preferences or environment overrides.
    this.managedOverride = managedPolicy;
    if (this.managedOverride !== null && this.managedOverride.lockedToInstanceId !== null) {
      this.registry.setManagedLock(this.managedOverride.lockedToInstanceId);
    }

    const savedInstances = this.registry.listInstances();
    for (let i = 0; i < savedInstances.length; i++) {
      const item = savedInstances[i];
      this.observedPolicyVersions.set(item.id, item.policy.policyVersion);
    }

    // Enforce managed lockedCertificateSha256 at startup (fail-closed if saved cert mismatches).
    const activeAtStart = this.registry.activeInstance();
    const lockedFp = this.normalizedLockedCertSha256();
    if (lockedFp !== null && activeAtStart.mode === 'self-hosted' && activeAtStart.certificate !== null) {
      if (!constantTimeHexEqual(activeAtStart.certificate.fingerprintSha256.trim().toLowerCase(), lockedFp)) {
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
    if (chosen || hasCompanyServer || hasLegacyOfficialVault) {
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
    setOfficialDiscoveryAllowed((): boolean => {
      const policy = this.activePolicy();
      return policy.allowOfficialRelay && policy.allowDeviceListManagement;
    });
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
    return this.registry.isManagedLocked();
  }

  isOnboardingPending(): boolean {
    return this.onboardingPending;
  }

  currentCertAlert(): RuntimeCertificateAlert | null {
    return this.certAlert;
  }

  activePolicy(nowMs: number = Date.now()): EffectiveInstancePolicy {
    const active = this.registry.activeInstance();
    const hasCertAlert = this.certAlert !== null && this.certAlert.recordId === active.id;
    return evaluateInstancePolicy(active, getAppVersionName(), nowMs, {
      previousPolicyVersion: this.observedPolicyVersions.get(active.id),
      localOverride: this.managedOverride ?? undefined,
      onboardingPending: this.onboardingPending,
      certificateChanged: hasCertAlert,
    });
  }

  policyForInstance(record: SavedInstanceRecord, nowMs: number = Date.now()): EffectiveInstancePolicy {
    const hasCertAlert = this.certAlert !== null && this.certAlert.recordId === record.id;
    return evaluateInstancePolicy(record, getAppVersionName(), nowMs, {
      previousPolicyVersion: this.observedPolicyVersions.get(record.id),
      localOverride: this.managedOverride ?? undefined,
      onboardingPending: this.onboardingPending && record.id === OFFICIAL_INSTANCE_ID,
      certificateChanged: hasCertAlert,
    });
  }

  isUrlAllowed(rawUrl: string, context: OutboundRequestContext): boolean {
    return isOutboundUrlAllowed(rawUrl, context, this.activePolicy()).allowed;
  }

  /** Marks initial server choice complete (e.g., user chose Official, paired host restored, or skipped). */
  markServerChosen(): void {
    if (!this.onboardingPending) {
      return;
    }
    this.onboardingPending = false;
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
    const parsedInput = parseCompanyServerInput(rawInput);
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
      const locked = this.registry.activeInstance();
      if (locked.origin !== validOrigin) {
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
    const host = displayHostOfOrigin(validOrigin);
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
        probe.error === 'redirect_refused' || probe.error === 'http_error' || probe.error === 'network') {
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
    if (!probe.ok || probe.certificate === null || probe.discovery === null) {
      return { ok: false, error: 'probe_incomplete', record: null, policy: null };
    }
    const existing = this.registry.findByOrigin(probe.origin);
    const evaluation = evaluateCertificateTrust({
      certificate: probe.certificate,
      hostname: displayHostOfOrigin(probe.origin),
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
    });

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
    const transition = this.registry.select(okUpsert.record.id);
    if (!transition.ok) {
      return { ok: false, error: transition.error, record: null, policy };
    }

    const switchingAway = previousActive.id !== okUpsert.record.id;
    if (switchingAway && previousActive.mode === 'self-hosted') {
      leaveActiveSelfHostedAccount();
    }

    this.onboardingPending = false;
    this.writePref(KEY_SERVER_CHOSEN, true);
    if (this.certAlert !== null && this.certAlert.recordId === okUpsert.record.id) {
      this.certAlert = null;
    }
    this.persistRegistry();
    this.applyActiveScope(switchingAway || okUpsert.replacedExisting);
    this.publish();
    return { ok: true, error: '', record: okUpsert.record, policy: this.activePolicy(nowMs) };
  }

  /** Switches active server instance (Official Hosted or a saved Company Server). */
  switchInstance(id: string): InstanceSwitchTransition {
    const previousActive = this.registry.activeInstance();
    const transition = this.registry.select(id);
    if (!transition.ok) {
      return transition;
    }
    this.onboardingPending = false;
    this.writePref(KEY_SERVER_CHOSEN, true);
    this.persistRegistry();
    if (transition.error !== 'unchanged') {
      if (previousActive.mode === 'self-hosted') {
        leaveActiveSelfHostedAccount();
      }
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
    const previousActive = this.registry.activeInstance();
    const result = this.registry.remove(id);
    if (!result.removed) {
      return false;
    }
    if (previousActive.id === id && previousActive.mode === 'self-hosted') {
      leaveActiveSelfHostedAccount();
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
    const binding: AccountInstanceBinding = {
      scopeKey,
      config,
      isOutboundAllowed: (url: string, context: 'account_api' | 'oidc_browser'): boolean =>
        this.isUrlAllowed(url, context),
    };
    if (instance.mode === 'self-hosted') {
      binding.pinnedRequest = async (
        path: string,
        method: string,
        headers: Record<string, string>,
        body: string,
      ): Promise<AccountResponse> => {
        const latest = this.registry.findById(instance.id);
        if (latest === null || latest.certificate === null) {
          throw new AccountError('certificate_changed');
        }
        if (this.certAlert !== null && this.certAlert.recordId === latest.id) {
          throw new AccountError('certificate_changed');
        }
        const lockedFp = this.normalizedLockedCertSha256();
        if (lockedFp !== null &&
          !constantTimeHexEqual(latest.certificate.fingerprintSha256.trim().toLowerCase(), lockedFp)) {
          this.reportRuntimeCertificateChange(latest, null, 'certificate_changed');
          throw new AccountError('certificate_changed');
        }
        try {
          const response = await pinnedInstanceHttpRequest(
            latest.origin,
            latest.certificate,
            method,
            path,
            headers,
            body,
            15000,
            lockedFp,
          );
          return { status: response.status, body: response.body };
        } catch (error) {
          if (error instanceof PinnedCertificateError) {
            this.reportRuntimeCertificateChange(latest, error.observed, error.reason);
            throw new AccountError('certificate_changed');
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
      managedLocked: this.registry.isManagedLocked(),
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

export function initializeInstanceStore(context: common.Context, filesDir: string): void {
  instanceStore.initialize(context, filesDir);
}
