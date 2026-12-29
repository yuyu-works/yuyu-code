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
  displayHostOfOrigin,
  CertificateEvaluationResult,
  constantTimeHexEqual,
  createOfficialInstanceRecord,
  currentCryptoPrimitives,
  defaultAccountInstanceConfig,
  EffectiveInstancePolicy,
  encodeHex,
  evaluateCertificateTrust,
  evaluateInstancePolicy,
  InstanceDiscoveryDocument,
  InstanceProbeResult,
  InstanceRegistry,
  InstanceSwitchTransition,
  isOutboundUrlAllowed,
  ManagedDevicePolicy,
  managedPolicyForbidsPersonalUse,
  managedPolicyHold,
  OFFICIAL_INSTANCE_ID,
  OutboundRequestContext,
  OwnRelayAccess,
  parseCompanyServerInput,
  ParsedCertificate,
  PinnedCertificateError,
  PinnedCertificateFailureReason,
  pinnedInstanceHttpRequest,
  probeInstanceServer,
  RECOVERY_INSTANCE_ID,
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
import {
  AccountInstanceBinding,
  AccountOutboundContext,
  accountSession,
  applyAccountInstanceBinding,
  leaveActiveSelfHostedAccount,
} from './AccountState';
import { SecureAccountVault } from './AccountVault';
import { appUpdateStore } from './AppUpdateStore';
import { getAppVersionName } from './AppVersion';
import { botAvatarImageStore } from './BotAvatarImageStore';
import { purgeInstanceCache, setDeviceCacheScope } from './DeviceCacheStore';
import { purgeInstanceShares } from './OfflineShareStore';
import { purgeInstanceDrafts } from './DraftStore';
import { LiveHost, setHostStorageScope } from './LiveHost';
import { ManagedPolicyLoadResult, unmanagedPolicyResult } from './ManagedPolicySource';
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
const KEY_REGISTRY_COPY: string = 'registryCopy';
const KEY_REPAIR_GENERATION: string = 'registryRepair';
// The empty string is itself a damaged value. A storage fallback must remain distinguishable from it.
const REGISTRY_UNAVAILABLE: string = 'unavailable';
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

/**
 * Why the app opens no server, for the page that says so:
 * - `recovery`: which server was in use is not known; the user picks one
 * - `managed_server`: the company wants its own server used on this device, and none is in use yet
 * - `managed_*`: the company's settings for this device cannot be read, ran out, or ask for more than this version has
 */
export type InstanceGate =
  | ''
  | 'recovery'
  | 'managed_server'
  | 'managed_unreadable'
  | 'managed_expired'
  | 'managed_capability'
  | 'managed_version';

export type CompanyServerReachability = 'unknown' | 'reachable' | 'offline' | 'server_error';

export interface InstanceViewSnapshot {
  initialized: boolean;
  onboardingPending: boolean;
  activeId: string;
  activeInstance: SavedInstanceRecord;
  instances: SavedInstanceRecord[];
  policy: EffectiveInstancePolicy;
  gate: InstanceGate;
  /** This device may only use the server its company named. */
  managedLocked: boolean;
  managedOrigin: string;
  managedName: string;
  /** SHA-256 of the certificate the company named for its server, or ''. */
  managedFingerprint: string;
  /** The official service, and with it the user's own computers, may be picked. */
  personalAllowed: boolean;
  /** The app may look for a new version itself, here or after going back to the official service. */
  updatesAllowed: boolean;
  /** No other company server can be added. */
  listFull: boolean;
  serverReachability: CompanyServerReachability;
  certAlert: RuntimeCertificateAlert | null;
  /** The company server that is being removed, or ''. */
  leavingId: string;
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
  | 'limit_reached'
  | 'cleanup_pending'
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
  /** Assigned before contacting the server, including when confirmation waits for the user. */
  relayOrder?: number;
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
    gate: '',
    managedLocked: false,
    managedOrigin: '',
    managedName: '',
    managedFingerprint: '',
    personalAllowed: true,
    updatesAllowed: true,
    listFull: false,
    serverReachability: 'unknown',
    certAlert: null,
    leavingId: '',
    rev: 0,
  };
}

/** The outcome of a check refused by a local rule. */
function refusedProbe(
  error: CompanyProbeErrorCode,
  origin: string,
  suggestedFingerprint: string,
  existing: SavedInstanceRecord | null = null,
): CompanyServerProbeOutcome {
  return {
    ok: false,
    error,
    httpStatus: 0,
    origin,
    suggestedFingerprint,
    certificate: null,
    trustedBySystem: false,
    discovery: null,
    existing,
    trust: null,
    policy: null,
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

// Preferences can return an empty cache after failing to load an existing file.
// Only a new file, an empty store or the old choice marker alone proves absence.
function registryAbsent(dir: string, prefs: preferences.Preferences): boolean {
  if (!dir) return false;
  const files = fileIo.listFileSync(dir);
  if (files.some((name: string): boolean => name.startsWith(PREFS_NAME + '.') && name !== PREFS_NAME + '.lock')) {
    return false;
  }
  if (!files.includes(PREFS_NAME)) return true;
  const path = dir + '/' + PREFS_NAME;
  if (fileIo.statSync(path).size > 256) return false;
  const xml = fileIo.readTextSync(path).trim().replace(/^<\?xml version="1\.0" encoding="UTF-8"\?>\s*/, '');
  if (/^<preferences version="1\.0"\s*\/>$/.test(xml)) return true;
  const marker = /^<preferences version="1\.0">\s*<boolean key="serverChosen" value="(true|false)"\s*\/>\s*<\/preferences>$/.exec(xml);
  return marker !== null && prefs.getSync(KEY_SERVER_CHOSEN, '') === (marker[1] === 'true');
}

export class InstanceStore {
  /** Hook attached by AppStore to tear down old hosts/UI state and restore the newly active instance. */
  onInstanceSwitched: ((nextScopeKey: string) => void) | null = null;
  /** Told when the servers, or which of them may be used, can be different. */
  onServersChanged: (() => void) | null = null;
  /** Does what still takes the server in use before that is removed. */
  onServerLeaving: ((scopeKey: string) => Promise<void>) | null = null;
  /** Clears what else there is of a server that was removed. */
  onServerRemoved: ((scopeKey: string) => Promise<void>) | null = null;

  private registry: InstanceRegistry = new InstanceRegistry();
  private registryReadable: boolean = !TEAM_INSTANCES;
  private damagedRegistry?: string;
  private repairGeneration: string = '';
  private registryContext: common.Context | undefined = undefined;
  private prefs: preferences.Preferences | undefined = undefined;
  private filesDir: string = '';
  private initialized: boolean = false;
  private onboardingPending: boolean = TEAM_INSTANCES;
  private managedPolicy: ManagedDevicePolicy | null = null;
  private managedCorrupted: boolean = false;
  private openScopeKey: string = OFFICIAL_INSTANCE_ID;
  private serverReachability: CompanyServerReachability = 'unknown';
  private certAlert: RuntimeCertificateAlert | null = null;
  private leavingId: string = '';
  private readonly clearing = new Map<string, Promise<void>>();
  private relaySaveDeferred: boolean = false;
  private removalWrites: Promise<void> = Promise.resolve();
  // The account service and manual rechecks share the order in which they started.
  private relayRequest: number = 0;
  private readonly acceptedRelays = new Map<string, number>();
  private readonly observedPolicyVersions: Map<string, number> = new Map();
  private rev: number = 0;

  initialize(
    context: common.Context,
    filesDir: string,
    managedPolicy: ManagedPolicyLoadResult | null = null,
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
      this.installStoreGates();
      this.publish();
      return;
    }

    this.registryContext = context;
    this.ensureRegistry();

    this.applyManagedPolicy(managedPolicy ?? unmanagedPolicyResult());
    if (!this.registryReadable) this.registry.enterRecovery();

    const savedInstances = this.registry.listInstances();
    for (let i = 0; i < savedInstances.length; i++) {
      const item = savedInstances[i];
      this.observedPolicyVersions.set(item.id, item.policy.policyVersion);
    }

    const chosen = this.readBool(KEY_SERVER_CHOSEN, false);
    const hasCompanyServer = savedInstances.length > 1;
    const hasLegacyOfficialVault = fileExistsSync(`${filesDir}/account-v1.sealed`);
    this.onboardingPending = !chosen && !hasCompanyServer && !hasLegacyOfficialVault;
    if (!chosen && !this.onboardingPending) {
      this.writePref(KEY_SERVER_CHOSEN, true);
    }

    this.installStoreGates();
    this.applyActiveScope(false);
    this.publish();
  }

  /**
   * Takes over what the company set for this device. It comes only from the read-only configuration the caller read,
   * never from app storage, so a lock ends with the settings that set it.
   */
  private applyManagedPolicy(load: ManagedPolicyLoadResult): void {
    this.managedPolicy = load.kind === 'valid' ? load.policy : null;
    this.managedCorrupted = load.kind === 'corrupted' || (load.kind === 'valid' && load.policy === null);
    if (!this.registry.setManagedLock(
      this.managedPolicy?.lockedInstanceId ?? null,
      this.managedPolicy?.lockedInstanceOrigin ?? null,
    )) {
      this.managedCorrupted = true;
    }
    const active = this.registry.activeInstance();
    const lockedFp = this.lockedCertSha256();
    if (lockedFp !== null && active.certificate !== null &&
      !constantTimeHexEqual(active.certificate.fingerprintSha256.trim().toLowerCase(), lockedFp)) {
      this.certAlert = {
        instanceId: active.instanceId,
        recordId: active.id,
        instanceName: active.name,
        origin: active.origin,
        previous: active.certificate,
        observed: null,
        reason: 'certificate_changed',
        detectedAtMs: Date.now(),
      };
    }
  }

  /** Takes over the company's settings again after they could not be read. True once they can be. */
  recheckManagedPolicy(load: ManagedPolicyLoadResult): boolean {
    if (this.managedCorrupted) {
      this.applyManagedPolicy(load);
    }
    this.refreshPolicy();
    return !this.managedCorrupted;
  }

  /** Looks again at what time changes on its own, such as settings that ran out while the app was away. */
  refreshPolicy(): void {
    if (!this.initialized || !TEAM_INSTANCES) {
      return;
    }
    if (this.openScopeKey !== this.activeScopeKey()) {
      this.applyActiveScope(true);
    }
    this.publish();
  }

  gate(nowMs: number = Date.now()): InstanceGate {
    if (!TEAM_INSTANCES) {
      return '';
    }
    if (this.managedCorrupted) {
      return 'managed_unreadable';
    }
    const active = this.registry.activeInstance();
    const usesCompanyServer = active.mode === 'self-hosted' && this.registry.canSelect(active.id) &&
      !this.registry.isRecoveryPending();
    if (usesCompanyServer) {
      return ''; // Its own page says what is wrong.
    }
    if (this.managedPolicy !== null) {
      switch (managedPolicyHold(this.managedPolicy, getAppVersionName(), nowMs)) {
        case 'expired':
          return 'managed_expired';
        case 'unsupported_capability':
          return 'managed_capability';
        case 'client_too_old':
          return 'managed_version';
        default:
          break;
      }
      if (managedPolicyForbidsPersonalUse(this.managedPolicy)) {
        return 'managed_server';
      }
    }
    return this.registry.isRecoveryPending() ? 'recovery' : '';
  }

  private registryKey(): string {
    return this.repairGeneration ? KEY_REGISTRY_JSON + '.' + this.repairGeneration : KEY_REGISTRY_JSON;
  }

  /** Keep the damaged value in place. A new local namespace is published only with the new selection. */
  private prepareRepair(prefs: preferences.Preferences, damaged: string): boolean {
    const source = new InstanceRegistry();
    if (prefs.hasSync(KEY_REGISTRY_COPY)) {
      const copy = prefs.getSync(KEY_REGISTRY_COPY, REGISTRY_UNAVAILABLE);
      // Never authorize cleanup from an unrelated or partly readable copy.
      if (typeof copy !== 'string' || !copy.startsWith(damaged)) return false;
      const result = source.restoreFromJsonDetailed(copy);
      if ((!result.ok && result.error !== 'active_instance_lost') ||
        !source.hasStorageGeneration(this.repairGeneration)) return false;
      if (source.pendingRemovals().length > 0 && this.onServerRemoved === null) return false;
    }
    const generation = encodeHex(currentCryptoPrimitives().randomBytes(12));
    source.isolateForRepair(generation);
    this.registry = source;
    this.repairGeneration = generation;
    return true;
  }

  /** Reopen the preferences before acting on an explicit choice. A failed read is never evidence of damage. */
  private ensureRegistry(choosing: boolean = false): boolean {
    if (this.registryReadable) return true;
    if (this.registryContext === undefined) return false;
    const recovering = this.registry.isRecoveryPending();
    try {
      if (recovering && this.prefs !== undefined) {
        preferences.removePreferencesFromCacheSync(this.registryContext, PREFS_NAME);
      }
      const prefs = preferences.getPreferencesSync(this.registryContext, { name: PREFS_NAME });
      this.prefs = prefs;
      const repaired = prefs.hasSync(KEY_REPAIR_GENERATION);
      const generation = repaired ? prefs.getSync(KEY_REPAIR_GENERATION, REGISTRY_UNAVAILABLE) : '';
      if (typeof generation !== 'string' || (repaired && !/^[0-9a-f]{24}$/.test(generation))) {
        throw new Error('Invalid registry generation');
      }
      this.repairGeneration = generation;
      const key = this.registryKey();
      if (!prefs.hasSync(key)) {
        this.registryReadable = !generation && registryAbsent(this.registryContext.preferencesDir, prefs);
      } else {
        const saved = prefs.getSync(key, REGISTRY_UNAVAILABLE);
        if (typeof saved === 'string' && saved !== REGISTRY_UNAVAILABLE) {
          const result = this.registry.restoreFromJsonDetailed(saved);
          if (result.error === 'invalid_json') {
            if (choosing && recovering && !this.managedCorrupted && this.damagedRegistry === saved) {
              this.registryReadable = this.prepareRepair(prefs, saved);
            }
            this.damagedRegistry = saved;
          } else {
            this.registryReadable = (result.ok || result.error === 'active_instance_lost') &&
              this.registry.hasStorageGeneration(generation);
          }
        }
      }
    } catch {
      this.registryReadable = false;
    }
    if (recovering) {
      // Reopening storage must not by itself switch accounts or replace the device's current restrictions.
      this.registry.setManagedLock(this.managedPolicy?.lockedInstanceId ?? null, this.managedPolicy?.lockedInstanceOrigin ?? null);
      this.registry.enterRecovery();
      for (const item of this.registry.listInstances()) this.observedPolicyVersions.set(item.id, item.policy.policyVersion);
    }
    if (this.registryReadable) this.registryContext = undefined;
    else this.registry.enterRecovery();
    return this.registryReadable;
  }

  private lockedCertSha256(): string | null {
    return this.managedPolicy?.lockedCertificateSha256 ?? null;
  }

  /** The company may rule out personal use for this device or, while its server is in use, for whoever uses it. */
  isPersonalAllowed(): boolean {
    if (this.managedCorrupted || this.registry.isManagedLocked() || this.managedPolicy?.disallowPersonalSpace === true) {
      return false;
    }
    return this.registry.isRecoveryPending() || this.activePolicy().allowPersonalMode;
  }

  private isUpdateCheckAllowed(): boolean {
    if (this.activePolicy().allowPublicUpdateCheck) {
      return true;
    }
    return this.isPersonalAllowed() &&
      evaluateInstancePolicy(createOfficialInstanceRecord(), getAppVersionName(), Date.now(), {
        managedPolicy: this.managedPolicy ?? undefined,
      }).allowPublicUpdateCheck;
  }

  /**
   * Makes way for an update check the user asked for. It needs the public internet, so from a company server the app
   * goes back to the official service first.
   */
  prepareUpdateCheck(): void {
    if (!this.activePolicy().allowPublicUpdateCheck && this.isUpdateCheckAllowed()) {
      this.switchInstance(OFFICIAL_INSTANCE_ID);
    }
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

  /** While no server may be used, neither the official service's nor a company's saved data is opened. */
  activeScopeKey(): string {
    return this.gate() !== ''
      ? RECOVERY_INSTANCE_ID
      : storageScopeKeyForInstance(this.registry.activeInstance());
  }

  /** Check again on writes: a company can be added after the ability starts. */
  hasCompanyStorage(): boolean {
    return !this.registryReadable || !!this.repairGeneration ||
      this.registry.listInstances().length > 1 || this.registry.pendingRemovals().length > 0;
  }

  listInstances(): SavedInstanceRecord[] {
    return this.registry.listInstances();
  }

  canSelectInstance(id: string): boolean {
    return !this.managedCorrupted && this.registry.canSelect(id) &&
      (id !== OFFICIAL_INSTANCE_ID || this.isPersonalAllowed());
  }

  isManagedLocked(): boolean {
    return this.managedCorrupted || this.registry.isManagedLocked();
  }

  isManagedCorrupted(): boolean {
    return this.managedCorrupted;
  }

  isRegistryRecoveryPending(): boolean {
    return this.registry.isRecoveryPending();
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
    const access = relayRegions.companyRelays;
    const generation = accountSession.sessionGeneration;
    const order = ++this.relayRequest;
    const outcome = await this.checkCompanyServer(active.origin, nowMs);
    outcome.relayOrder = order;
    const current = this.registry.activeInstance();
    if (this.isLeaving(active.id) || current.id !== active.id || access !== relayRegions.companyRelays ||
      generation !== accountSession.sessionGeneration || order <= (this.acceptedRelays.get(active.id) ?? 0)) {
      return outcome;
    }
    if (outcome.ok) {
      if (outcome.trust !== null && outcome.trust.changeStatus === 'changed' && outcome.certificate !== null) {
        this.reportRuntimeCertificateChange(active, outcome.certificate, 'certificate_changed');
      } else {
        if (accountSession.state.status === 'signedIn' && outcome.trust?.changeStatus === 'unchanged' &&
          !outcome.trust.hardBlocked && outcome.discovery !== null && outcome.discovery.instanceId === active.instanceId &&
          outcome.discovery.mode === 'self-hosted' && outcome.discovery.endpoints.account === active.origin) {
          this.updateRelayOrigins(current, outcome.discovery, order);
        }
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
      managedPolicy: this.managedPolicy ?? undefined,
      onboardingPending: this.onboardingPending,
      certificateChanged: hasCertAlert,
      managedPolicyCorrupted: this.managedCorrupted,
      registryRecoveryPending: this.registry.isRecoveryPending(),
    });
  }

  policyForInstance(record: SavedInstanceRecord, nowMs: number = Date.now()): EffectiveInstancePolicy {
    const hasCertAlert = this.certAlert !== null && this.certAlert.recordId === record.id;
    return evaluateInstancePolicy(record, getAppVersionName(), nowMs, {
      previousPolicyVersion: this.observedPolicyVersions.get(record.id),
      managedPolicy: this.managedPolicy ?? undefined,
      onboardingPending: this.onboardingPending && record.id === OFFICIAL_INSTANCE_ID,
      certificateChanged: hasCertAlert,
      managedPolicyCorrupted: this.managedCorrupted,
      registryRecoveryPending: this.registry.isRecoveryPending(),
    });
  }

  isUrlAllowed(rawUrl: string, context: OutboundRequestContext): boolean {
    return isOutboundUrlAllowed(rawUrl, context, this.activePolicy()).allowed;
  }

  /** Ends the first onboarding on the official service. Picks no server, so it does not end recovery. */
  markServerChosen(): void {
    if (!this.onboardingPending || this.gate() !== '') {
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
    const access = relayRegions.companyRelays;
    const generation = accountSession.sessionGeneration;
    const order = ++this.relayRequest;
    const outcome = await this.checkCompanyServer(rawInput, nowMs);
    outcome.relayOrder = order;
    // A version warning can prevent confirmation. Apply withdrawals immediately
    // for the current pinned server, without granting any new access here.
    const current = this.registry.activeInstance();
    const doc = outcome.discovery;
    if (access && access === relayRegions.companyRelays && generation === accountSession.sessionGeneration &&
      accountSession.state.status === 'signedIn' && !this.isLeaving(current.id) &&
      outcome.ok && outcome.existing?.id === current.id && outcome.trust?.changeStatus === 'unchanged' &&
      !outcome.trust.hardBlocked && current.mode === 'self-hosted' && doc?.mode === 'self-hosted' &&
      doc.instanceId === current.instanceId && doc.endpoints.account === current.origin &&
      outcome.certificate?.fingerprintSha256 === current.certificate?.fingerprintSha256 &&
      this.updateRelayOrigins(current, doc, order, true) === 'changed') this.publish();
    return outcome;
  }

  private async checkCompanyServer(rawInput: string, nowMs: number): Promise<CompanyServerProbeOutcome> {
    if (!this.ensureRegistry(true)) return refusedProbe('cleanup_pending', '', '');
    if (this.managedCorrupted) {
      return refusedProbe('managed_locked', '', '');
    }
    const parsedInput = parseCompanyServerInput(rawInput);
    if (parsedInput.badConfig) {
      return refusedProbe('invalid_config', '', '');
    }
    const canonical = canonicalizeCompanyServerOrigin(parsedInput.originRaw);
    if (canonical.ok === false) {
      return refusedProbe((canonical as CanonicalOriginFail).error, '', parsedInput.suggestedFingerprint);
    }
    const validOrigin = (canonical as CanonicalOriginOk).origin;

    const existing = this.registry.findByOrigin(validOrigin);
    if (this.registry.isManagedLocked()) {
      const lockedOrigin = this.registry.managedLockedOrigin();
      if (lockedOrigin !== null && lockedOrigin.toLowerCase() !== validOrigin.toLowerCase()) {
        return refusedProbe('managed_locked', validOrigin, parsedInput.suggestedFingerprint, existing);
      }
    }
    if (existing === null && this.registry.isFull()) {
      return refusedProbe('limit_reached', validOrigin, parsedInput.suggestedFingerprint);
    }

    const probe: InstanceProbeResult = await probeInstanceServer(validOrigin, 15000);
    const previousTrust = existing?.certificate ?? null;
    const host = certificateHostOfOrigin(validOrigin);
    const lockedCertFp = this.lockedCertSha256();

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
    if (!this.registry.allowsServer(previewRecord)) {
      return {
        ok: false,
        error: 'managed_locked',
        httpStatus: probe.httpStatus,
        origin: validOrigin,
        suggestedFingerprint: '',
        certificate: cert,
        trustedBySystem: probe.trustedBySystem,
        discovery: null,
        existing,
        trust: null,
        policy: null,
      };
    }
    // Finish a previous removal before a confirmation can open its vault again.
    for (const scope of this.registry.pendingRemovals(previewRecord)) await this.retryRemoval(scope);
    if (this.registry.pendingRemovals(previewRecord).length > 0) {
      return refusedProbe('cleanup_pending', validOrigin, '');
    }
    const policy = evaluateInstancePolicy(previewRecord, getAppVersionName(), nowMs, {
      previousPolicyVersion: existing?.policy.policyVersion,
      managedPolicy: this.managedPolicy ?? undefined,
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

  /** A certificate can still be accepted without restoring a superseded relay list. */
  private keepNewerRelays(record: SavedInstanceRecord, existing: SavedInstanceRecord | null,
    probe: CompanyServerProbeOutcome): number {
    const accepted = this.acceptedRelays.get(record.id) ?? 0;
    const order = probe.relayOrder ?? 0;
    if (existing && (order === 0 || order < accepted)) {
      record.policy.allowedRelayOrigins = existing.policy.allowedRelayOrigins.slice();
    }
    return Math.max(accepted, order);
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
    if (this.leavingId !== '' || !this.ensureRegistry()) {
      return { ok: false, error: 'cleanup_pending', record: null, policy: null };
    }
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
      lockedCertificateSha256: this.lockedCertSha256(),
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
    const order = this.keepNewerRelays(record, existing, probe);
    const policy = evaluateInstancePolicy(record, getAppVersionName(), nowMs, {
      previousPolicyVersion: existing?.policy.policyVersion,
      managedPolicy: this.managedPolicy ?? undefined,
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
    this.acceptedRelays.set(record.id, order);
    const okUpsert = upsert as UpsertInstanceOk;
    const prevVersion = this.observedPolicyVersions.get(okUpsert.record.id) ?? 0;
    if (okUpsert.record.policy.policyVersion > prevVersion) {
      this.observedPolicyVersions.set(okUpsert.record.id, okUpsert.record.policy.policyVersion);
    }

    const previousActive = this.registry.activeInstance();
    const switchingAway = previousActive.id !== okUpsert.record.id || this.registry.isRecoveryPending();
    if (switchingAway && previousActive.mode === 'self-hosted' && this.registry.canSelect(okUpsert.record.id)) {
      leaveActiveSelfHostedAccount();
    }
    const transition = this.registry.select(okUpsert.record.id);
    if (!transition.ok) {
      return { ok: false, error: transition.error, record: null, policy };
    }

    this.onboardingPending = false;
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
    if (this.leavingId !== '' || !this.ensureRegistry()) return false;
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
      lockedCertificateSha256: this.lockedCertSha256(),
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
    if (updated.policy.policyVersion < existing.policy.policyVersion) return false;
    const order = this.keepNewerRelays(updated, existing, probe);
    const upsert = this.registry.upsertCompanyInstance(updated);
    if (!upsert.ok) {
      return false;
    }
    this.acceptedRelays.set(updated.id, order);
    this.observedPolicyVersions.set(updated.id, updated.policy.policyVersion);
    if (this.certAlert !== null && this.certAlert.recordId === existing.id) {
      this.certAlert = null;
    }
    const isActive = this.registry.activeInstance().id === existing.id;
    if (isActive) {
      this.serverReachability = 'reachable';
    }
    this.persistRegistry();
    this.publish();
    if (isActive) {
      accountSession.wake();
    }
    return true;
  }

  /** Switches active server instance (Official Hosted or a saved Company Server). */
  switchInstance(id: string): InstanceSwitchTransition {
    const readable = this.ensureRegistry(id === OFFICIAL_INSTANCE_ID && this.isPersonalAllowed());
    const previousActive = this.registry.activeInstance();
    if (!readable || this.leavingId !== '' || this.managedCorrupted || (id === OFFICIAL_INSTANCE_ID && !this.isPersonalAllowed())) {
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

  private mayRemove(id: string): boolean {
    return !this.managedCorrupted && this.registry.canRemove(id);
  }

  /** Removes a saved company server and purges its isolated vault, hosts, discovery links, and cache. */
  async removeCompanyServer(id: string): Promise<boolean> {
    if (!TEAM_INSTANCES || this.leavingId !== '' || !this.ensureRegistry() || !this.mayRemove(id)) {
      return false;
    }
    const scopes = this.registry.installationScopes(id);
    // Keep other registry writers out until the old session has finished leaving.
    this.leavingId = id;
    this.publish();
    try {
      if (!await this.recordRemoval(id, true)) return false;
    } finally {
      this.leavingId = '';
      if (this.relaySaveDeferred) {
        this.relaySaveDeferred = false;
        this.persistRegistry();
      }
      this.publish();
    }
    for (const scope of scopes) await this.retryRemoval(scope);
    return true;
  }

  /** Runs once the team store and all other owners are ready. Never infer removal from the visible list. */
  async retryRemovals(): Promise<void> {
    if (!TEAM_INSTANCES || !this.ensureRegistry()) return;
    for (const scope of this.registry.pendingRemovals()) await this.retryRemoval(scope);
  }

  private retryRemoval(scope: string): Promise<void> {
    const pending = this.clearing.get(scope);
    if (pending !== undefined) return pending;
    const work = this.purgeRemoved(scope).finally((): void => { this.clearing.delete(scope); });
    this.clearing.set(scope, work);
    return work;
  }

  private async purgeRemoved(scope: string): Promise<void> {
    if (!TEAM_INSTANCES || !this.registry.pendingRemovals().includes(scope) ||
      this.registry.findById(scope) !== null || this.openScopeKey === scope) return;
    // Independent stores can make progress while another is locked. Every operation is idempotent.
    let done = true;
    try { SecureAccountVault.purgeScope(this.filesDir, scope); } catch { done = false; }
    try { await LiveHost.purgeScopeHosts(scope); } catch { done = false; }
    try { await ownRelayDiscoveryStore.purgeScope(scope); } catch { done = false; }
    // An old avatar save may already be renaming the file when the switch invalidates its owner.
    try { await accountAvatarStore.pendingDiskWrites(); } catch { /* The purge checks the result. */ }
    try { await botAvatarImageStore.pendingDiskWrites(); } catch { /* The purge checks the result. */ }
    try { await purgeInstanceCache(scope); } catch { done = false; }
    try { await purgeInstanceShares(scope, purgeInstanceDrafts); } catch { done = false; }
    if (this.onServerRemoved === null) return;
    try { await this.onServerRemoved(scope); } catch { done = false; }
    if (done) await this.recordRemoval(scope, false);
  }

  private recordRemoval(scope: string, starting: boolean): Promise<boolean> {
    const result = this.removalWrites.then((): Promise<boolean> => this.writeRemoval(scope, starting));
    this.removalWrites = result.then((): void => {}, (): void => {});
    return result;
  }

  /** The registry and its retry list share a single value. A failed flush must leave both unchanged. */
  private async writeRemoval(scope: string, starting: boolean): Promise<boolean> {
    const prefs = this.prefs;
    if (!this.registryReadable || prefs === undefined) return false;
    const before = this.registry.serialize();
    const next = new InstanceRegistry(this.registry.snapshot());
    if (starting) {
      if (!this.mayRemove(scope) || !next.remove(scope).removed) return false;
    } else {
      if (!next.pendingRemovals().includes(scope)) return false;
      next.finishRemoval(scope);
    }
    const updated = next.serialize();
    let saved = false;
    try {
      this.putRegistry(prefs, updated);
      await prefs.flush();
      // A switch while finishing cleanup can write the old retry list even if it picked the same server.
      // While leaving, only the relay list of a different installation can change in memory.
      const unchanged = this.registry.serialize() === before || (starting && this.relaySaveDeferred);
      saved = prefs.getSync(this.registryKey(), '') === updated && prefs.getSync(KEY_REGISTRY_COPY, '') === updated &&
        prefs.getSync(KEY_REPAIR_GENERATION, '') === this.repairGeneration && unchanged && (!starting || this.mayRemove(scope));
    } catch {
      // getSync can still see an unflushed value. Replace it before another preference is written.
    }
    if (!saved) {
      this.persistRegistry();
      return false;
    }
    if (!starting) {
      this.registry.finishRemoval(scope);
      return true;
    }
    const scopes = this.registry.installationScopes(scope);
    const active = storageScopeKeyForInstance(this.registry.activeInstance());
    if (scopes.includes(active)) {
      // No remote revocation before the local removal is durable. The account still belongs to this server.
      if (this.onServerLeaving !== null && this.openScopeKey === active) {
        try {
          await this.onServerLeaving(active);
        } catch {
          // Revocation is best effort. The confirmed removal still has to clear this phone.
        }
      }
      leaveActiveSelfHostedAccount();
    }
    const removed = this.registry.remove(scope);
    if (this.certAlert !== null && scopes.includes(this.certAlert.recordId)) this.certAlert = null;
    for (const removedScope of scopes) {
      this.acceptedRelays.delete(removedScope);
      this.observedPolicyVersions.delete(removedScope);
    }
    // Retire writers before deleting data, including those attached to the selected server.
    if (removed.transition !== null) this.applyActiveScope(true);
    return removed.removed;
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

  // The durable removal already includes every address of this installation. Its old
  // account is still bound while revoking the device, but can no longer save policy.
  private isLeaving(id: string): boolean {
    return this.leavingId !== '' && this.registry.installationScopes(this.leavingId).includes(id);
  }

  /** Discovery may omit the rest of the stored policy, including its expiry. Only take the relay list. */
  private updateRelayOrigins(active: SavedInstanceRecord, document: InstanceDiscoveryDocument, order: number,
    withdrawOnly: boolean = false): 'changed' | 'same' | 'blocked' {
    if (order <= (this.acceptedRelays.get(active.id) ?? 0)) return 'same';
    const policy = document.policy;
    // Omitted policy decodes as version 1 with no permitted relays. It can withdraw access,
    // but never lower our version floor or restore an address from a superseded policy.
    if (policy.policyVersion < active.policy.policyVersion && policy.allowedRelayOrigins.length > 0) return 'blocked';
    const allowed = withdrawOnly ? active.policy.allowedRelayOrigins.filter(origin =>
      policy.allowedRelayOrigins.includes(origin)) : policy.allowedRelayOrigins;
    const version = Math.max(policy.policyVersion, active.policy.policyVersion);
    if (active.policy.policyVersion === version &&
      JSON.stringify(active.policy.allowedRelayOrigins) === JSON.stringify(allowed)) {
      // An unchanged answer still supersedes every earlier request.
      this.acceptedRelays.set(active.id, order);
      return 'same';
    }
    active.policy.allowedRelayOrigins = allowed.slice();
    active.policy.policyVersion = version;
    if (!this.registry.upsertCompanyInstance(active).ok) return 'blocked';
    this.acceptedRelays.set(active.id, order);
    this.observedPolicyVersions.set(active.id, version);
    // Another installation can be moving to pending removal in this same registry. Apply the
    // active list immediately but only persist it together with the result of that transaction.
    if (this.leavingId !== '') this.relaySaveDeferred = true;
    else this.persistRegistry();
    return 'changed';
  }

  private buildAccountBinding(instance: SavedInstanceRecord, scopeKey: string): AccountInstanceBinding {
    const config = this.buildAccountConfig(instance);
    const boundRecord = instance;
    const boundCert = instance.certificate;
    const binding: AccountInstanceBinding = {
      scopeKey,
      filesDir: this.filesDir,
      config,
      // Always this instance's own policy as it stands now: leaving or removing a server can still revoke at its
      // own origin after the active instance switches, and settings that ran out stop new requests at once.
      isOutboundAllowed: (url: string, context: AccountOutboundContext): boolean => {
        const record = this.registry.findById(boundRecord.id) ?? boundRecord;
        return isOutboundUrlAllowed(url, context, this.policyForInstance(record)).allowed;
      },
    };
    if (boundRecord.mode === 'self-hosted') {
      const access = relayRegions.companyRelays;
      config.onAccountChanged = (): void => {
        if (access !== relayRegions.companyRelays) return;
        this.acceptedRelays.set(boundRecord.id, ++this.relayRequest);
        access?.refresh();
      };
      config.beginDiscovery = (): (document: InstanceDiscoveryDocument) => void => {
        const generation = accountSession.sessionGeneration;
        const order = ++this.relayRequest;
        return (document: InstanceDiscoveryDocument): void => {
          // Only a pinned request from this binding may update it. A late answer after a switch
          // must not repopulate an old registry entry or change who may use an already-open socket.
          if (!access || access !== relayRegions.companyRelays || this.openScopeKey !== scopeKey) return;
          if (generation !== accountSession.sessionGeneration) return;
          const active = this.registry.activeInstance();
          if (active.id !== boundRecord.id || active.origin !== document.endpoints.account ||
            active.instanceId !== document.instanceId || document.mode !== 'self-hosted' || !active.certificate) {
            throw new AccountError('instance_mismatch');
          }
          // Device revocation can still need the server's receipt keys. Only the old registry
          // write has to stop while leaving this installation.
          if (this.isLeaving(boundRecord.id)) return;
          const result = this.updateRelayOrigins(active, document, order);
          if (result === 'blocked') throw new AccountError('policy_blocked');
          if (result === 'changed') this.publish();
        };
      };
      binding.pinnedRequest = async (
        path: string,
        method: string,
        headers: Record<string, string>,
        body: string,
        quiet: boolean,
        maxAnswerBytes?: number,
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
        const lockedFp = this.lockedCertSha256();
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
            maxAnswerBytes,
          );
          if (this.registry.activeInstance().id === targetRecord.id) {
            if (response.status < 500 || response.status >= 600) {
              this.setServerReachability('reachable');
            } else if (!quiet) {
              this.setServerReachability('server_error');
            }
          }
          return { status: response.status, body: response.body, headers: response.headers };
        } catch (error) {
          if (error instanceof PinnedCertificateError) {
            this.reportRuntimeCertificateChange(targetRecord, error.observed, error.reason);
            throw new AccountError('certificate_changed');
          }
          if (!quiet && this.registry.activeInstance().id === targetRecord.id) {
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
    const scopeKey = this.activeScopeKey();
    const previousScope = this.openScopeKey;
    this.openScopeKey = scopeKey;
    if (previousScope !== scopeKey) {
      const previous = relayRegions.companyRelays;
      if (TEAM_INSTANCES && active.mode === 'self-hosted' && scopeKey !== RECOVERY_INSTANCE_ID) {
        const access: OwnRelayAccess = new OwnRelayAccess((origin: string): boolean =>
          relayRegions.companyRelays === access && (accountSession.state.status !== 'signedIn' ||
            this.isUrlAllowed(origin, 'own_relay')), (): string | undefined => accountSession.state.reading?.account.id);
        relayRegions.companyRelays = access;
      } else {
        relayRegions.companyRelays = undefined;
      }
      previous?.refresh();
    }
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
    applyAccountInstanceBinding(this.buildAccountBinding(active, scopeKey));
    if (isSwitch) {
      relayRegions.onInstanceSwitched();
      this.onInstanceSwitched?.(scopeKey);
    }
  }

  /** A removal and the evidence needed to retry it belong to the same preferences flush. */
  private putRegistry(prefs: preferences.Preferences, value: string): void {
    prefs.putSync(this.registryKey(), value);
    // During removal the live registry still contains the company or the pending
    // directory until this flush succeeds. Never skip that last cleanup receipt.
    if (this.hasCompanyStorage()) prefs.putSync(KEY_REGISTRY_COPY, value);
    if (this.repairGeneration) prefs.putSync(KEY_REPAIR_GENERATION, this.repairGeneration);
  }

  private persistRegistry(): void {
    this.writePref(KEY_REGISTRY_JSON, this.registry.serialize());
  }

  private readBool(key: string, fallback: boolean): boolean {
    if (!this.registryReadable) return fallback;
    const val = this.prefs?.getSync(key, fallback);
    return typeof val === 'boolean' ? val : fallback;
  }

  private writePref(key: string, value: string | boolean): void {
    if (!this.registryReadable || this.prefs === undefined) {
      return;
    }
    try {
      if (key === KEY_REGISTRY_JSON && typeof value === 'string') this.putRegistry(this.prefs, value);
      else this.prefs.putSync(key, value);
      void this.prefs.flush().catch((): void => {});
    } catch {
      // Non-fatal persistence error; in-memory state stays authoritative for this session.
    }
  }

  private publish(): void {
    this.rev++;
    if (relayRegions.companyRelays) relayRegions.refreshCompanyRelays();
    const active = this.registry.activeInstance();
    const snapshot: InstanceViewSnapshot = {
      initialized: this.initialized,
      onboardingPending: this.onboardingPending,
      activeId: active.id,
      activeInstance: active,
      instances: this.registry.listInstances(),
      policy: this.activePolicy(),
      gate: this.gate(),
      managedLocked: this.isManagedLocked(),
      managedOrigin: this.registry.managedLockedOrigin() ?? '',
      managedName: this.managedPolicy?.lockedInstanceName ?? '',
      managedFingerprint: this.lockedCertSha256() ?? '',
      personalAllowed: this.isPersonalAllowed(),
      updatesAllowed: this.isUpdateCheckAllowed(),
      listFull: this.registry.isFull(),
      serverReachability: this.serverReachability,
      certAlert: this.certAlert,
      leavingId: this.leavingId,
      rev: this.rev,
    };
    try {
      AppStorage.setOrCreate<InstanceViewSnapshot>(INSTANCE_STATE_KEY, snapshot);
    } catch {
      // Ignore outside UIAbility stage lifecycle (e.g. unit tests).
    }
    this.onServersChanged?.();
  }
}

export const instanceStore: InstanceStore = new InstanceStore();

/** What to call the server a managed device is limited to. */
export function managedServerName(state: InstanceViewSnapshot): string {
  if (state.managedName.length > 0) {
    return state.managedName;
  }
  return state.managedOrigin.length > 0 ? displayHostOfOrigin(state.managedOrigin) : state.activeInstance.name;
}

export function initializeInstanceStore(
  context: common.Context,
  filesDir: string,
  managedPolicy: ManagedPolicyLoadResult | null = null,
): void {
  instanceStore.initialize(context, filesDir, managedPolicy);
}
