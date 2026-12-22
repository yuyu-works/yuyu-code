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
  isClientVersionBelowMinimum,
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
  | 'certificate_changed'
  | 'managed_policy_corrupted'
  | 'registry_recovery_required';

export type OutboundRequestContext =
  | 'account_api'
  | 'oidc_browser'
  | 'update_check'
  | 'official_relay'
  | 'own_relay'
  | 'avatar'
  | 'site_icon'
  | 'marketplace'
  | 'push'
  | 'external_link';

export interface LocalManagedPolicyOverride {
  lockedToInstanceId: string | null;
  lockedInstanceOrigin?: string | null;
  lockedCertificateSha256?: string | null;
  allowPersonalMode?: boolean;
  allowOfficialRelay?: boolean;
  allowPublicMarketplace?: boolean;
  allowPublicUpdateCheck?: boolean;
  allowExternalAvatars?: boolean;
  allowExternalSiteIcons?: boolean;
  allowVendorPush?: boolean;
}

export interface PolicyEvaluationOptions {
  /** Highest previously observed policy version for this instance (detects rollback). */
  previousPolicyVersion?: number;
  /** Local managed device policy (always takes precedence and can only narrow). */
  localOverride?: LocalManagedPolicyOverride;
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
  /** True if device is managed-locked to a company target not yet added locally. */
  managedTargetUnregistered?: boolean;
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

/** Capabilities enforced by this HarmonyOS client version. */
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
  'internal-egress',
  'tls-pinning',
  'instance-isolation',
  'no-public-updates',
  'no-official-relay',
  'no-public-marketplace',
  'no-vendor-push',
  'no-external-avatars',
  'no-external-site-icons',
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

/** Strictly parses a read-only enterprise managed policy JSON payload; returns null on any malformed field. */
export function parseManagedDevicePolicyJson(rawJson: string): LocalManagedPolicyOverride | null {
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
  if (obj['schemaVersion'] !== 1) {
    return null;
  }
  const ver = obj['policyVersion'];
  if (ver !== undefined && (typeof ver !== 'number' || !Number.isSafeInteger(ver) || ver < 1)) {
    return null;
  }
  let lockedToInstanceId: string | null = null;
  if (obj['lockedToInstanceId'] !== undefined && obj['lockedToInstanceId'] !== null) {
    if (typeof obj['lockedToInstanceId'] !== 'string') {
      return null;
    }
    const cleanId = (obj['lockedToInstanceId'] as string).trim();
    if (cleanId.length === 0 || cleanId === OFFICIAL_INSTANCE_ID) {
      return null;
    }
    lockedToInstanceId = cleanId;
  }
  let lockedInstanceOrigin: string | null = null;
  if (obj['lockedInstanceOrigin'] !== undefined && obj['lockedInstanceOrigin'] !== null) {
    if (typeof obj['lockedInstanceOrigin'] !== 'string') {
      return null;
    }
    const canon = canonicalizeCompanyServerOrigin(obj['lockedInstanceOrigin'] as string);
    if (canon.ok === false) {
      return null;
    }
    lockedInstanceOrigin = (canon as CanonicalOriginOk).origin;
  }
  let lockedCertificateSha256: string | null = null;
  if (obj['lockedCertificateSha256'] !== undefined && obj['lockedCertificateSha256'] !== null) {
    if (typeof obj['lockedCertificateSha256'] !== 'string') {
      return null;
    }
    const normFp = normalizeFingerprintInput(obj['lockedCertificateSha256'] as string);
    if (normFp === null) {
      return null;
    }
    lockedCertificateSha256 = normFp;
  }
  const out: LocalManagedPolicyOverride = {
    lockedToInstanceId,
    lockedInstanceOrigin,
    lockedCertificateSha256,
  };
  const readStrictBool = (key: string): boolean | undefined | 'invalid' => {
    const val = obj[key];
    if (val === undefined) return undefined;
    return typeof val === 'boolean' ? val : 'invalid';
  };
  const personal = readStrictBool('allowPersonalMode');
  const disallowPersonal = readStrictBool('disallowPersonalSpace');
  const officialRelay = readStrictBool('allowOfficialRelay');
  const market = readStrictBool('allowPublicMarketplace');
  const officialMarket = readStrictBool('allowOfficialMarketplace');
  const updates = readStrictBool('allowPublicUpdateCheck');
  const publicUpdates = readStrictBool('allowPublicUpdates');
  const avatars = readStrictBool('allowExternalAvatars');
  const siteIcons = readStrictBool('allowExternalSiteIcons');
  const shortIcons = readStrictBool('allowSiteIcons');
  const push = readStrictBool('allowVendorPush');
  if (personal === 'invalid' || disallowPersonal === 'invalid' || officialRelay === 'invalid' ||
    market === 'invalid' || officialMarket === 'invalid' || updates === 'invalid' ||
    publicUpdates === 'invalid' || avatars === 'invalid' || siteIcons === 'invalid' ||
    shortIcons === 'invalid' || push === 'invalid') {
    return null;
  }
  if (disallowPersonal === true || personal === false) out.allowPersonalMode = false;
  else if (personal === true) out.allowPersonalMode = true;
  if (officialRelay !== undefined) out.allowOfficialRelay = officialRelay;
  if (officialMarket === false || market === false) out.allowPublicMarketplace = false;
  else if (officialMarket === true || market === true) out.allowPublicMarketplace = true;
  if (publicUpdates === false || updates === false) out.allowPublicUpdateCheck = false;
  else if (publicUpdates === true || updates === true) out.allowPublicUpdateCheck = true;
  if (avatars !== undefined) out.allowExternalAvatars = avatars;
  if (shortIcons === false || siteIcons === false) out.allowExternalSiteIcons = false;
  else if (shortIcons === true || siteIcons === true) out.allowExternalSiteIcons = true;
  if (push !== undefined) out.allowVendorPush = push;
  return out;
}

/**
 * Evaluates the effective client policy for an instance by intersecting:
 * 1) Hard product invariants (private/self-hosted/internal => zero public egress)
 * 2) Server-delivered instance discovery & policy fields
 * 3) Local managed-device lock/narrowing overrides (local lock always wins and only narrows)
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
  const managedTargetUnregistered = options?.managedTargetUnregistered === true;
  const isPrivateInstance = instance.mode === 'self-hosted' || instance.egress === 'internal';
  const blockReasons: PolicyBlockReason[] = [];
  const unsupportedCapabilities: string[] = [];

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

  // Required fields & managed certificate/origin pin checks (non-empty invalid locked cert always fails closed).
  const local = options?.localOverride;
  if (local !== undefined && local.lockedCertificateSha256 !== undefined && local.lockedCertificateSha256 !== null &&
    local.lockedCertificateSha256.trim().length > 0 && normalizeFingerprintInput(local.lockedCertificateSha256) === null) {
    if (!blockReasons.includes('managed_policy_corrupted')) {
      blockReasons.push('managed_policy_corrupted');
    }
    if (!blockReasons.includes('certificate_changed')) {
      blockReasons.push('certificate_changed');
    }
  }
  if (isPrivateInstance) {
    if (instance.instanceId.trim().length === 0 || instance.origin.trim().length === 0 ||
      instance.oidcStartPath.trim().length === 0 || instance.certificate === null) {
      blockReasons.push('policy_missing_fields');
    }
    if (local !== undefined && local.lockedInstanceOrigin !== undefined && local.lockedInstanceOrigin !== null &&
      local.lockedInstanceOrigin.trim().length > 0 && instance.origin !== local.lockedInstanceOrigin.trim().toLowerCase()) {
      if (!blockReasons.includes('instance_id_mismatch')) {
        blockReasons.push('instance_id_mismatch');
      }
    }
    if (local !== undefined && local.lockedCertificateSha256 !== undefined && local.lockedCertificateSha256 !== null &&
      local.lockedCertificateSha256.trim().length > 0) {
      const normalizedLocked = normalizeFingerprintInput(local.lockedCertificateSha256);
      const savedFp = instance.certificate !== null ? instance.certificate.fingerprintSha256.trim().toLowerCase() : '';
      if (normalizedLocked === null || savedFp.length === 0 || !constantTimeHexEqual(savedFp, normalizedLocked)) {
        if (!blockReasons.includes('certificate_changed')) {
          blockReasons.push('certificate_changed');
        }
      }
    }
  }

  const clientUpgradeRequired = isClientVersionBelowMinimum(clientVersion, instance.minimumClientVersion);
  if (clientUpgradeRequired) {
    blockReasons.push('client_upgrade_required');
  }

  if (options?.previousPolicyVersion !== undefined &&
    instance.policy.policyVersion < options.previousPolicyVersion) {
    blockReasons.push('policy_version_rollback');
  }

  if (instance.policy.policyExpiresAtMs !== null &&
    (!Number.isFinite(nowMs) || nowMs >= instance.policy.policyExpiresAtMs)) {
    blockReasons.push('policy_expired');
  }

  for (let i = 0; i < instance.policy.requiredCapabilities.length; i++) {
    const cap = instance.policy.requiredCapabilities[i];
    if (!SUPPORTED_HARMONYOS_POLICY_CAPABILITIES.includes(cap)) {
      unsupportedCapabilities.push(cap);
    }
  }
  if (unsupportedCapabilities.length > 0) {
    blockReasons.push('policy_unsupported_capability');
  }

  const lockedOutOfOfficial = managedPolicyCorrupted || registryRecoveryPending || managedTargetUnregistered;
  const basePublic = !isPrivateInstance && !onboardingPending && !lockedOutOfOfficial;
  const hasRelayModule = !isPrivateInstance || instance.modules.includes('relay');
  const hasMarketModule = !isPrivateInstance || instance.modules.includes('marketplace');
  const hasPushModule = !isPrivateInstance || instance.modules.includes('push');

  const allowOfficialAccount = !isPrivateInstance && !lockedOutOfOfficial;
  const allowOfficialRelay = narrowBool(
    basePublic && hasRelayModule,
    instance.policy.allowOfficialRelay,
    local?.allowOfficialRelay,
  );
  const allowPublicUpdateCheck = narrowBool(
    basePublic,
    instance.policy.allowPublicUpdateCheck,
    local?.allowPublicUpdateCheck,
  );
  const allowPublicMarketplace = narrowBool(
    basePublic && hasMarketModule,
    instance.policy.allowPublicMarketplace,
    local?.allowPublicMarketplace,
  );
  const allowExternalAvatars = narrowBool(
    basePublic,
    instance.policy.allowExternalAvatars,
    local?.allowExternalAvatars,
  );
  const allowExternalSiteIcons = narrowBool(
    basePublic,
    instance.policy.allowExternalSiteIcons,
    local?.allowExternalSiteIcons,
  );
  const allowVendorPush = narrowBool(
    basePublic && hasPushModule,
    instance.policy.allowVendorPush,
    local?.allowVendorPush,
  );
  const allowOfficialWebsiteLinks = !isPrivateInstance && !lockedOutOfOfficial;
  const hasManagedLock = local !== undefined &&
    ((local.lockedToInstanceId !== null && local.lockedToInstanceId.trim().length > 0) ||
      (local.lockedInstanceOrigin !== undefined && local.lockedInstanceOrigin !== null &&
        local.lockedInstanceOrigin.trim().length > 0));
  const allowPersonalMode = narrowBool(
    !hasManagedLock && !managedPolicyCorrupted,
    instance.policy.allowPersonalMode,
    local?.allowPersonalMode,
  );
  // Self-hosted instances expose account OIDC + /api/v1/me only (no daemon handoff or /me/clients).
  const allowDaemonDelegation = !isPrivateInstance && !lockedOutOfOfficial;
  const allowDeviceListManagement = !isPrivateInstance && !lockedOutOfOfficial;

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
    minimumClientVersion: instance.minimumClientVersion,
    clientUpgradeRequired,
    policyBlocked: blockReasons.length > 0,
    policyBlockReasons: blockReasons,
    unsupportedCapabilities,
    allowOfficialAccount,
    allowOfficialRelay,
    allowPublicUpdateCheck,
    allowPublicMarketplace,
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
  // API and OIDC browser sign-in requests uniformly.
  if (policy.policyBlocked && (context === 'account_api' || context === 'oidc_browser')) {
    return { allowed: false, reason: 'policy_blocked' };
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
    if (context === 'account_api' || context === 'oidc_browser') {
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
      if (policy.allowedRelayOrigins.length > 0 && !policy.allowedRelayOrigins.includes(parsed.origin)) {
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
  if (context === 'account_api' && parsed.origin !== OFFICIAL_INSTANCE_ORIGIN) {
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
