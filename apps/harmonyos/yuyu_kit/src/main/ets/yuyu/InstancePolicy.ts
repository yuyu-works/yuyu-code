// Pure ArkTS client-side policy evaluator and outbound egress firewall for HarmonyOS.
// Enforces server-delivered policies (minimum client version, egress=internal, modules, recovery,
// expiry, rollback, required capabilities) and local managed-device narrowing, and guarantees that
// private/self-hosted instances (and first-launch before choosing Official) emit zero requests to
// official Yuyu Code or public fallback domains.

import {
  isForbiddenOwnRelayHost,
  YUYU_DOWNLOAD_REDIRECT_HOSTS,
  YUYU_SERVICE_DOMAINS,
} from './YuyuBrand';
import {
  constantTimeHexEqual,
  normalizeFingerprintInput,
} from './CertificateVerification';
import {
  canonicalizeCompanyServerOrigin,
  compareStableVersion,
  hasControlChars,
  isClientVersionBelowMinimum,
  isValidInstanceId,
  isValidStableVersion,
  OFFICIAL_INSTANCE_ID,
  OFFICIAL_INSTANCE_ORIGIN,
} from './InstanceModels';
import type {
  CanonicalOriginOk,
  InstanceEgress,
  InstanceMode,
  InstanceRecovery,
  SavedInstanceRecord,
} from './InstanceModels';

export type PolicyBlockReason =
  | 'client_upgrade_required'
  | 'policy_expired'
  | 'policy_version_rollback'
  | 'policy_missing_fields'
  | 'policy_unsupported_capability'
  | 'instance_id_mismatch'
  | 'managed_instance_mismatch'
  | 'certificate_changed'
  | 'managed_policy_corrupted'
  | 'registry_recovery_required';

export type OutboundRequestContext =
  | 'account_api'
  | 'account_revoke'
  | 'oidc_browser'
  | 'update_check'
  | 'official_relay'
  | 'own_relay'
  | 'avatar'
  | 'site_icon'
  | 'marketplace'
  | 'push'
  | 'external_link';

/** What the company set for this device, in the schema the desktop app reads (`src/shared/instances/protocol.ts`). */
export interface ManagedDevicePolicy {
  policyVersion: number;
  expiresAtMs?: number;
  minimumClientVersion?: string;
  requiredCapabilities?: string[];
  lockedInstanceOrigin?: string;
  lockedInstanceId?: string;
  lockedInstanceName?: string;
  lockedCertificateSha256?: string;
  disallowPersonalSpace?: boolean;
  allowPublicEgress?: boolean;
  allowPublicUpdates?: boolean;
  allowOfficialMarketplace?: boolean;
  allowOfficialRelay?: boolean;
  allowCloudSync?: boolean;
  allowPublicSharing?: boolean;
  allowExternalAvatars?: boolean;
  allowSiteIcons?: boolean;
}

/** Why the company's settings for this device let no server be used, whichever it is. */
export type ManagedPolicyHold = '' | 'expired' | 'unsupported_capability' | 'client_too_old';

export interface PolicyEvaluationOptions {
  /** Highest previously observed policy version for this instance (detects rollback). */
  previousPolicyVersion?: number;
  /** The company's settings for this device (always take precedence and can only narrow). */
  managedPolicy?: ManagedDevicePolicy;
  /** True during first-run onboarding before the user selects Official Hosted. */
  onboardingPending?: boolean;
  /** True if the runtime detected a server certificate mismatch on this instance. */
  certificateChanged?: boolean;
  /** True if a refresh returned a different instanceId than stored. */
  instanceIdMismatch?: boolean;
  /** True if read-only managed device configuration is unreadable or malformed (fail-closed). */
  managedPolicyCorrupted?: boolean;
  /** True if registry restore failed to recover the previously active company instance. */
  registryRecoveryPending?: boolean;
}

export interface EffectiveInstancePolicy {
  instanceId: string;
  origin: string;
  oidcIssuerOrigin: string;
  mode: InstanceMode;
  egress: InstanceEgress;
  recovery: InstanceRecovery;
  isPrivateInstance: boolean;
  onboardingPending: boolean;
  minimumClientVersion: string;
  clientUpgradeRequired: boolean;
  policyBlocked: boolean;
  policyBlockReasons: PolicyBlockReason[];
  unsupportedCapabilities: string[];
  allowOfficialAccount: boolean;
  allowOfficialRelay: boolean;
  allowPublicUpdateCheck: boolean;
  allowPublicMarketplace: boolean;
  allowCloudSync: boolean;
  allowPublicSharing: boolean;
  allowExternalAvatars: boolean;
  allowExternalSiteIcons: boolean;
  allowVendorPush: boolean;
  allowOfficialWebsiteLinks: boolean;
  allowPersonalMode: boolean;
  allowDaemonDelegation: boolean;
  allowDeviceListManagement: boolean;
  allowedRelayOrigins: string[];
}

export interface OutboundDecision {
  allowed: boolean;
  reason: string;
}

/** Limits this version keeps, by the names the desktop app uses. A name that is not here closes every server. */
export const SUPPORTED_HARMONYOS_POLICY_CAPABILITIES: ReadonlyArray<string> = [
  'egress-internal',
  'disallow-personal-space',
  'min-client-version',
  'cert-pinning',
  'disable-public-updates',
  'disable-official-marketplace',
  'disable-official-relay',
  'disable-cloud-sync',
  'disable-public-sharing',
  'disable-external-avatars',
  'disable-site-icons',
  'disable-native-plugin-downloads',
];

const MANAGED_FLAGS: ReadonlyArray<string> = [
  'disallowPersonalSpace',
  'allowPublicEgress',
  'allowPublicUpdates',
  'allowOfficialMarketplace',
  'allowOfficialRelay',
  'allowCloudSync',
  'allowPublicSharing',
  'allowExternalAvatars',
  'allowSiteIcons',
  'allowNativePluginDownloads',
];

/** The company's sign-in may still be revoked at its own server when only these keep that server from being used. */
const LAPSED_POLICY_REASONS: ReadonlyArray<PolicyBlockReason> = [
  'client_upgrade_required',
  'policy_expired',
  'policy_version_rollback',
  'policy_unsupported_capability',
];

const PUBLIC_FALLBACK_DOMAINS: ReadonlyArray<string> = [
  ...YUYU_SERVICE_DOMAINS,
  ...YUYU_DOWNLOAD_REDIRECT_HOSTS,
  'github.com',
  'api.github.com',
  'raw.githubusercontent.com',
  'avatars.githubusercontent.com',
  'objects.githubusercontent.com',
  'gravatar.com',
  'googleusercontent.com',
  'google.com',
  'www.google.com',
];

interface ParsedUrlOriginHost {
  origin: string;
  host: string;
}

function extractUrlHostAndOrigin(rawUrl: string): ParsedUrlOriginHost | null {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) {
    return null;
  }
  const lower = trimmed.toLowerCase();
  let schemeLen = 0;
  let scheme = '';
  if (lower.startsWith('https://')) {
    schemeLen = 8;
    scheme = 'https';
  } else if (lower.startsWith('http://')) {
    schemeLen = 7;
    scheme = 'http';
  } else {
    return null;
  }
  const rest = trimmed.slice(schemeLen);
  let authorityEnd = rest.length;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest.charAt(i);
    if (ch === '/' || ch === '?' || ch === '#') {
      authorityEnd = i;
      break;
    }
  }
  const authority = rest.slice(0, authorityEnd);
  if (authority.length === 0 || authority.includes('@')) {
    return null;
  }
  let host = '';
  let portPart = '';
  if (authority.startsWith('[')) {
    const close = authority.indexOf(']');
    if (close < 2) return null;
    host = authority.slice(1, close).toLowerCase();
    portPart = authority.slice(close + 1);
  } else {
    const colon = authority.indexOf(':');
    if (colon >= 0) {
      host = authority.slice(0, colon).toLowerCase();
      portPart = authority.slice(colon);
    } else {
      host = authority.toLowerCase();
    }
  }
  if (host.endsWith('.')) {
    host = host.slice(0, host.length - 1);
  }
  if (host.length === 0) {
    return null;
  }
  let normalizedPort = '';
  if (portPart.length > 0) {
    if (!/^:[0-9]{1,5}$/.test(portPart)) return null;
    const portNum = parseInt(portPart.slice(1), 10);
    if (portNum < 1 || portNum > 65535) return null;
    if (!((scheme === 'https' && portNum === 443) || (scheme === 'http' && portNum === 80))) {
      normalizedPort = `:${portNum}`;
    }
  }
  const formattedHost = host.includes(':') ? `[${host}]` : host;
  return {
    origin: `${scheme}://${formattedHost}${normalizedPort}`,
    host,
  };
}

/** True iff `hostname` belongs to official Yuyu Code or public fallback domains (GitHub, Google s2, etc.). */
export function isOfficialOrPublicFallbackHost(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (clean.length === 0) {
    return false;
  }
  if (isForbiddenOwnRelayHost(clean)) {
    return true;
  }
  for (let i = 0; i < PUBLIC_FALLBACK_DOMAINS.length; i++) {
    const domain = PUBLIC_FALLBACK_DOMAINS[i].toLowerCase();
    if (clean === domain || clean.endsWith(`.${domain}`)) {
      return true;
    }
  }
  return false;
}

function narrowBool(base: boolean, serverFlag: boolean | null, localFlag: boolean | undefined): boolean {
  let result = base;
  if (serverFlag === false) {
    result = false;
  }
  if (localFlag === false) {
    result = false;
  }
  return result;
}

function readTextList(value: Object | undefined, maxLength: number): string[] | null {
  if (!Array.isArray(value) || value.length > 64) {
    return null;
  }
  const out: string[] = [];
  for (let i = 0; i < value.length; i++) {
    if (typeof value[i] !== 'string') {
      return null;
    }
    const text = (value[i] as string).trim();
    if (text.length === 0 || text.length > maxLength || hasControlChars(text)) {
      return null;
    }
    out.push(text);
  }
  return out;
}

function isWholeDays(value: Object | undefined): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

/**
 * Parses the company's settings for this device by the desktop app's rules. One value of the wrong kind makes the
 * whole document unreadable (null), so that a limit is never dropped unnoticed.
 */
export function parseManagedDevicePolicyJson(rawJson: string): ManagedDevicePolicy | null {
  let parsed: Object;
  try {
    parsed = JSON.parse(rawJson) as Object;
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const obj = parsed as Record<string, Object>;
  const policyVersion = obj['policyVersion'];
  if (obj['schemaVersion'] !== 1 || typeof policyVersion !== 'number' ||
    !Number.isSafeInteger(policyVersion) || policyVersion < 1) {
    return null;
  }
  for (let i = 0; i < MANAGED_FLAGS.length; i++) {
    const flag = obj[MANAGED_FLAGS[i]];
    if (flag !== undefined && typeof flag !== 'boolean') {
      return null;
    }
  }
  const out: ManagedDevicePolicy = {
    policyVersion,
    disallowPersonalSpace: obj['disallowPersonalSpace'] === true,
    allowPublicEgress: obj['allowPublicEgress'] !== false,
    allowPublicUpdates: obj['allowPublicUpdates'] !== false,
    allowOfficialMarketplace: obj['allowOfficialMarketplace'] !== false,
    allowOfficialRelay: obj['allowOfficialRelay'] !== false,
    allowCloudSync: obj['allowCloudSync'] !== false,
    allowPublicSharing: obj['allowPublicSharing'] !== false,
    allowExternalAvatars: obj['allowExternalAvatars'] !== false,
    allowSiteIcons: obj['allowSiteIcons'] !== false,
  };

  const expiresAt = obj['expiresAt'];
  if (expiresAt !== undefined) {
    const time = typeof expiresAt === 'string' ? Date.parse(expiresAt) : NaN;
    if (!Number.isFinite(time)) {
      return null;
    }
    out.expiresAtMs = time;
  }
  const minimum = obj['minimumClientVersion'];
  if (minimum !== undefined) {
    if (typeof minimum !== 'string' || !isValidStableVersion(minimum)) {
      return null;
    }
    out.minimumClientVersion = minimum.trim();
  }
  if (obj['requiredCapabilities'] !== undefined) {
    const capabilities = readTextList(obj['requiredCapabilities'], 64);
    if (capabilities === null) {
      return null;
    }
    out.requiredCapabilities = capabilities;
  }

  // Agents, Git and stored tasks live on computers, which keep these limits themselves. Nothing here uses them.
  if (obj['allowedModelEndpoints'] !== undefined && readTextList(obj['allowedModelEndpoints'], 256) === null) {
    return null;
  }
  if (obj['allowedGitHosts'] !== undefined && readTextList(obj['allowedGitHosts'], 256) === null) {
    return null;
  }
  const retention = obj['retentionDays'];
  if (retention !== undefined) {
    if (retention === null || typeof retention !== 'object' || Array.isArray(retention)) {
      return null;
    }
    const days = retention as Record<string, Object>;
    if (!isWholeDays(days['tasks']) || !isWholeDays(days['audit'])) {
      return null;
    }
  }

  const lockedOrigin = obj['lockedInstanceOrigin'];
  if (lockedOrigin !== undefined) {
    const canonical = typeof lockedOrigin === 'string' ? canonicalizeCompanyServerOrigin(lockedOrigin) : null;
    if (canonical === null || canonical.ok === false) {
      return null;
    }
    out.lockedInstanceOrigin = (canonical as CanonicalOriginOk).origin;
  }
  const lockedId = obj['lockedInstanceId'];
  if (lockedId !== undefined) {
    if (typeof lockedId !== 'string' || !isValidInstanceId(lockedId)) {
      return null;
    }
    out.lockedInstanceId = lockedId;
  }
  const lockedName = obj['lockedInstanceName'];
  if (lockedName !== undefined) {
    const name = typeof lockedName === 'string' ? lockedName.trim() : '';
    if (name.length === 0 || name.length > 120 || hasControlChars(name)) {
      return null;
    }
    out.lockedInstanceName = name;
  }
  const lockedCertificate = obj['lockedCertificateSha256'];
  if (lockedCertificate !== undefined) {
    const fingerprint = typeof lockedCertificate === 'string' ? normalizeFingerprintInput(lockedCertificate) : null;
    if (fingerprint === null) {
      return null;
    }
    out.lockedCertificateSha256 = fingerprint;
  }
  return out;
}

function unsupportedCapabilitiesOf(required: string[] | undefined): string[] {
  return (required ?? []).filter((name: string): boolean => !SUPPORTED_HARMONYOS_POLICY_CAPABILITIES.includes(name));
}

function hasRunOut(expiresAtMs: number | null | undefined, nowMs: number): boolean {
  return expiresAtMs !== null && expiresAtMs !== undefined && (!Number.isFinite(nowMs) || nowMs >= expiresAtMs);
}

export function managedPolicyHold(policy: ManagedDevicePolicy, clientVersion: string, nowMs: number): ManagedPolicyHold {
  if (hasRunOut(policy.expiresAtMs, nowMs)) {
    return 'expired';
  }
  if (unsupportedCapabilitiesOf(policy.requiredCapabilities).length > 0) {
    return 'unsupported_capability';
  }
  if (policy.minimumClientVersion !== undefined &&
    isClientVersionBelowMinimum(clientVersion, policy.minimumClientVersion)) {
    return 'client_too_old';
  }
  return '';
}

/** Whether the company's settings for this device rule out the official service and the user's own computers. */
export function managedPolicyForbidsPersonalUse(policy: ManagedDevicePolicy): boolean {
  return policy.disallowPersonalSpace === true || policy.lockedInstanceOrigin !== undefined ||
    policy.lockedInstanceId !== undefined;
}

/**
 * Evaluates the effective client policy for an instance by intersecting:
 * 1) Hard product invariants (private/self-hosted/internal => zero public egress)
 * 2) Server-delivered instance discovery & policy fields
 * 3) The company's settings for this device (its lock always wins and it only narrows)
 */
export function evaluateInstancePolicy(
  instance: SavedInstanceRecord,
  clientVersion: string,
  nowMs: number,
  options?: PolicyEvaluationOptions,
): EffectiveInstancePolicy {
  const onboardingPending = options?.onboardingPending === true;
  const managedPolicyCorrupted = options?.managedPolicyCorrupted === true;
  const registryRecoveryPending = options?.registryRecoveryPending === true;
  const managed = options?.managedPolicy;
  const managedHold = managed !== undefined ? managedPolicyHold(managed, clientVersion, nowMs) : '';
  const forbidsPersonalUse = managed !== undefined && managedPolicyForbidsPersonalUse(managed);
  const isPrivateInstance = instance.mode === 'self-hosted' || instance.egress === 'internal';
  const blockReasons: PolicyBlockReason[] = [];

  if (managedPolicyCorrupted) {
    blockReasons.push('managed_policy_corrupted');
  }
  if (registryRecoveryPending) {
    blockReasons.push('registry_recovery_required');
  }
  if (options?.certificateChanged === true) {
    blockReasons.push('certificate_changed');
  }
  if (options?.instanceIdMismatch === true) {
    blockReasons.push('instance_id_mismatch');
  }

  // Required fields and the server and certificate the company named for this device.
  if (isPrivateInstance) {
    if (instance.instanceId.trim().length === 0 || instance.origin.trim().length === 0 ||
      instance.oidcStartPath.trim().length === 0 || instance.certificate === null) {
      blockReasons.push('policy_missing_fields');
    }
    if (managed !== undefined &&
      ((managed.lockedInstanceOrigin !== undefined && managed.lockedInstanceOrigin !== instance.origin) ||
        (managed.lockedInstanceId !== undefined && managed.lockedInstanceId !== instance.instanceId))) {
      blockReasons.push('managed_instance_mismatch');
    }
    if (managed !== undefined && managed.lockedCertificateSha256 !== undefined) {
      const lockedFp = normalizeFingerprintInput(managed.lockedCertificateSha256);
      const savedFp = instance.certificate !== null ? instance.certificate.fingerprintSha256.trim().toLowerCase() : '';
      if ((lockedFp === null || savedFp.length === 0 || !constantTimeHexEqual(savedFp, lockedFp)) &&
        !blockReasons.includes('certificate_changed')) {
        blockReasons.push('certificate_changed');
      }
    }
  } else if (forbidsPersonalUse) {
    blockReasons.push('managed_instance_mismatch');
  }

  const minimumClientVersion = managed?.minimumClientVersion !== undefined &&
    compareStableVersion(managed.minimumClientVersion, instance.minimumClientVersion) > 0
    ? managed.minimumClientVersion
    : instance.minimumClientVersion;
  const clientUpgradeRequired = isClientVersionBelowMinimum(clientVersion, minimumClientVersion);
  if (clientUpgradeRequired) {
    blockReasons.push('client_upgrade_required');
  }

  if (options?.previousPolicyVersion !== undefined &&
    instance.policy.policyVersion < options.previousPolicyVersion) {
    blockReasons.push('policy_version_rollback');
  }

  if (hasRunOut(instance.policy.policyExpiresAtMs, nowMs) || managedHold === 'expired') {
    blockReasons.push('policy_expired');
  }

  const unsupportedCapabilities = unsupportedCapabilitiesOf(
    instance.policy.requiredCapabilities.concat(managed?.requiredCapabilities ?? []),
  );
  if (unsupportedCapabilities.length > 0) {
    blockReasons.push('policy_unsupported_capability');
  }

  // The official service and everything public that comes with it.
  const allowOfficialAccount = !isPrivateInstance && !managedPolicyCorrupted && !registryRecoveryPending &&
    !forbidsPersonalUse && managed?.allowPublicEgress !== false &&
    (managedHold === '' || managedHold === 'client_too_old');
  const allowPublic = allowOfficialAccount && !onboardingPending && !clientUpgradeRequired;
  const hasRelayModule = !isPrivateInstance || instance.modules.includes('relay');
  const hasMarketModule = !isPrivateInstance || instance.modules.includes('marketplace');
  const hasPushModule = !isPrivateInstance || instance.modules.includes('push');

  const allowOfficialRelay = narrowBool(
    allowPublic && hasRelayModule,
    instance.policy.allowOfficialRelay,
    managed?.allowOfficialRelay,
  );
  // An app that is too old may still look for the update it needs.
  const allowPublicUpdateCheck = narrowBool(
    allowOfficialAccount && !onboardingPending,
    instance.policy.allowPublicUpdateCheck,
    managed?.allowPublicUpdates,
  );
  const allowPublicMarketplace = narrowBool(
    allowPublic && hasMarketModule,
    instance.policy.allowPublicMarketplace,
    managed?.allowOfficialMarketplace,
  );
  const allowCloudSync = narrowBool(allowPublic, null, managed?.allowCloudSync);
  const allowPublicSharing = narrowBool(allowPublic, null, managed?.allowPublicSharing);
  const allowExternalAvatars = narrowBool(
    allowPublic,
    instance.policy.allowExternalAvatars,
    managed?.allowExternalAvatars,
  );
  const allowExternalSiteIcons = narrowBool(
    allowPublic,
    instance.policy.allowExternalSiteIcons,
    managed?.allowSiteIcons,
  );
  const allowVendorPush = narrowBool(allowPublic && hasPushModule, instance.policy.allowVendorPush, undefined);
  const allowOfficialWebsiteLinks = allowOfficialAccount;
  const allowPersonalMode = narrowBool(
    !forbidsPersonalUse && !managedPolicyCorrupted,
    instance.policy.allowPersonalMode,
    undefined,
  );
  // Self-hosted instances expose account OIDC + /api/v1/me only (no daemon handoff or /me/clients).
  const allowDaemonDelegation = allowOfficialAccount;
  const allowDeviceListManagement = allowOfficialAccount;

  const issuerParsed = instance.oidcIssuer.trim().length > 0
    ? extractUrlHostAndOrigin(instance.oidcIssuer)
    : null;
  return {
    instanceId: instance.id === OFFICIAL_INSTANCE_ID ? OFFICIAL_INSTANCE_ID : instance.instanceId,
    origin: instance.origin,
    oidcIssuerOrigin: issuerParsed !== null ? issuerParsed.origin : '',
    mode: instance.mode,
    egress: instance.egress,
    recovery: instance.recovery,
    isPrivateInstance,
    onboardingPending,
    minimumClientVersion,
    clientUpgradeRequired,
    policyBlocked: blockReasons.length > 0,
    policyBlockReasons: blockReasons,
    unsupportedCapabilities,
    allowOfficialAccount,
    allowOfficialRelay,
    allowPublicUpdateCheck,
    allowPublicMarketplace,
    allowCloudSync,
    allowPublicSharing,
    allowExternalAvatars,
    allowExternalSiteIcons,
    allowVendorPush,
    allowOfficialWebsiteLinks,
    allowPersonalMode,
    allowDaemonDelegation,
    allowDeviceListManagement,
    allowedRelayOrigins: instance.policy.allowedRelayOrigins.slice(),
  };
}

/**
 * Central egress firewall checked before every outbound HTTP/WebSocket/browser request.
 * Proves zero official/public fallback traffic under private instances and pre-onboarding launch.
 */
export function isOutboundUrlAllowed(
  rawUrl: string,
  context: OutboundRequestContext,
  policy: EffectiveInstancePolicy,
): OutboundDecision {
  const parsed = extractUrlHostAndOrigin(rawUrl);
  if (parsed === null) {
    return { allowed: false, reason: 'invalid_url' };
  }

  // Fail-closed: when policy is blocked (certificate change, corrupted managed config,
  // version floor, expiry, rollback, unsupported capability, or registry recovery), block account
  // API and OIDC browser sign-in requests uniformly. Ending a sign-in still reaches the server that
  // issued it unless that server itself is in doubt.
  if (policy.policyBlocked) {
    if (context === 'account_api' || context === 'oidc_browser') {
      return { allowed: false, reason: 'policy_blocked' };
    }
    if (context === 'account_revoke' &&
      policy.policyBlockReasons.some((reason: PolicyBlockReason): boolean => !LAPSED_POLICY_REASONS.includes(reason))) {
      return { allowed: false, reason: 'policy_blocked' };
    }
  }

  // First-run before user chooses Official: block background official update checks, relays,
  // site icons, and push calls. Explicit user sign-in on Official still works when chosen.
  if (policy.onboardingPending) {
    if (context === 'update_check' || context === 'official_relay' || context === 'site_icon' || context === 'push') {
      return { allowed: false, reason: 'onboarding_pending' };
    }
  }

  if (policy.isPrivateInstance || !policy.allowOfficialAccount) {
    // Hard barrier: NEVER contact official Yuyu Code domains or public fallbacks (GitHub, Google s2, etc.).
    if (isOfficialOrPublicFallbackHost(parsed.host)) {
      return { allowed: false, reason: 'private_instance_blocks_official_domain' };
    }
    if (context === 'update_check') {
      return { allowed: false, reason: 'update_check_disabled_by_policy' };
    }
    if (context === 'official_relay') {
      return { allowed: false, reason: 'official_relay_disabled_by_policy' };
    }
    if (context === 'site_icon') {
      return { allowed: false, reason: 'site_icons_disabled_by_policy' };
    }
    if (context === 'push' && !policy.allowVendorPush) {
      return { allowed: false, reason: 'push_disabled_by_policy' };
    }
    if (context === 'marketplace' && !policy.allowPublicMarketplace) {
      return { allowed: false, reason: 'marketplace_disabled_by_policy' };
    }
    if (context === 'account_api' || context === 'oidc_browser' || context === 'account_revoke') {
      if (!policy.isPrivateInstance || parsed.origin !== policy.origin) {
        return { allowed: false, reason: 'cross_origin_account_request' };
      }
      return { allowed: true, reason: '' };
    }
    if (context === 'avatar') {
      if (!policy.allowExternalAvatars && (!policy.isPrivateInstance || parsed.origin !== policy.origin)) {
        return { allowed: false, reason: 'external_avatar_disabled_by_policy' };
      }
      return { allowed: true, reason: '' };
    }
    if (context === 'own_relay') {
      if (!policy.isPrivateInstance) {
        return { allowed: false, reason: 'blocked_by_private_policy' };
      }
      if (!policy.allowedRelayOrigins.includes(parsed.origin)) {
        return { allowed: false, reason: 'relay_origin_not_in_allowlist' };
      }
      return { allowed: true, reason: '' };
    }
    if (context === 'external_link') {
      if (policy.isPrivateInstance &&
        (parsed.origin === policy.origin ||
          (policy.oidcIssuerOrigin.length > 0 && parsed.origin === policy.oidcIssuerOrigin))) {
        return { allowed: true, reason: '' };
      }
      return { allowed: false, reason: 'external_link_disabled_by_policy' };
    }
    return { allowed: false, reason: 'blocked_by_private_policy' };
  }

  // Hosted mode checks
  if ((context === 'account_api' || context === 'account_revoke') && parsed.origin !== OFFICIAL_INSTANCE_ORIGIN) {
    return { allowed: false, reason: 'cross_origin_account_request' };
  }
  if (context === 'update_check' && !policy.allowPublicUpdateCheck) {
    return { allowed: false, reason: 'update_check_disabled_by_policy' };
  }
  if (context === 'official_relay' && !policy.allowOfficialRelay) {
    return { allowed: false, reason: 'official_relay_disabled_by_policy' };
  }
  if (context === 'marketplace' && !policy.allowPublicMarketplace) {
    return { allowed: false, reason: 'marketplace_disabled_by_policy' };
  }
  if (context === 'site_icon' && !policy.allowExternalSiteIcons) {
    return { allowed: false, reason: 'site_icons_disabled_by_policy' };
  }
  if (context === 'push' && !policy.allowVendorPush) {
    return { allowed: false, reason: 'push_disabled_by_policy' };
  }
  return { allowed: true, reason: '' };
}
