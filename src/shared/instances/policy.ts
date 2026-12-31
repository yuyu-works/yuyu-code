// Policy evaluation engine for Yuyu Code instances.
// Invariants:
// 1. Managed device local policy always takes precedence; server policy can only narrow it.
// 2. Private / internal egress instances unconditionally disable all official/public fallbacks.
// 3. Policy expiry, version rollback, missing required fields, or unknown required capabilities
//    fail closed (blocking instance actions rather than degrading to permissive behavior).

import { modelOriginOf } from '../team-isolation'
import { gitHostOf } from '../teams/git-url'
import { compareClientVersions } from './protocol'
import { OFFICIAL_INSTANCE_ID } from './types'
import type {
  EffectiveInstancePolicy,
  InstanceDiscoveryDocument,
  InstancePolicyDocument,
  InstancesSnapshot,
  ManagedDevicePolicy,
  PolicyBlockReason,
  SavedInstanceRecord,
} from './types'

/** A saved server alone does not put personal publishing under company policy. */
export function allowsPagePublishing(
  snapshot: Pick<InstancesSnapshot, 'activeInstanceId' | 'accounts' | 'effectivePolicy'> | null,
): boolean {
  if (!snapshot || snapshot.activeInstanceId === OFFICIAL_INSTANCE_ID) return true
  const session = snapshot.accounts[snapshot.activeInstanceId]
  // The company still owns the space while its sign-in waits for renewal.
  if (session?.state !== 'signed-in' && session?.sessionEndsAt == null) return true
  return snapshot.effectivePolicy.allowPublicSharing
}

/** Capabilities this client version actually enforces. */
export const SUPPORTED_POLICY_CAPABILITIES: ReadonlySet<string> = new Set([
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
])

function maxVersion(a: string, b: string): string {
  const cmp = compareClientVersions(a, b)
  if (cmp === null) return a
  return cmp >= 0 ? a : b
}

/**
 * What both lists allow, or null when neither is set. Entries are compared by what they name,
 * since the same address can be written in more than one way.
 */
function intersectLists(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
  nameOf: (entry: string) => string | null,
): string[] | null {
  if (!a) return b ? [...b] : null
  if (!b) return [...a]
  const names = new Set(b.map(nameOf))
  return a.filter((entry) => {
    const name = nameOf(entry)
    return name !== null && names.has(name)
  })
}

export interface EvaluatePolicyInput {
  /** Active saved company instance, or null when in the official/personal space. */
  activeInstance: Pick<
    SavedInstanceRecord,
    'id' | 'origin' | 'mode' | 'egress' | 'minimumClientVersion' | 'policy' | 'lastPolicyVersion'
  > | null
  /** Optional freshly fetched discovery document (for pre-trust evaluation on the Add Server page). */
  probedDiscovery?: Pick<
    InstanceDiscoveryDocument,
    'instanceId' | 'mode' | 'egress' | 'minimumClientVersion' | 'endpoints' | 'policy'
  > | null
  /** Optional local managed device policy (highest authority). */
  managedPolicy: ManagedDevicePolicy | null
  /** True when a managed policy file exists on disk but could not be parsed/validated. */
  managedPolicyUnreadable?: boolean
  /** True when a saved company server registry exists on disk but could not be read temporarily. */
  registryUnreadable?: boolean
  /** Current running client version (e.g. `0.2.5`). */
  clientVersion: string
  /** Current timestamp in Unix ms (defaults to `Date.now()`). */
  now?: number
}

/**
 * Computes the effective policy for the active (or probed) instance by monotonically narrowing
 * managed local policy, instance egress mode, and server-supplied policy.
 */
export function evaluateEffectivePolicy(input: EvaluatePolicyInput): EffectiveInstancePolicy {
  const now = input.now ?? Date.now()
  const managed = input.managedPolicy
  const target = input.probedDiscovery
    ? {
        id: input.probedDiscovery.instanceId,
        origin: input.probedDiscovery.endpoints.account,
        mode: input.probedDiscovery.mode,
        egress: input.probedDiscovery.egress,
        minimumClientVersion: input.probedDiscovery.minimumClientVersion,
        policy: input.probedDiscovery.policy ?? null,
        lastPolicyVersion: input.activeInstance?.lastPolicyVersion ?? 0,
      }
    : input.activeInstance

  const isInternal = target?.egress === 'internal' || target?.mode === 'self-hosted'
  const serverPolicy: InstancePolicyDocument | null = target?.policy ?? null

  // Fail-closed if a managed policy or saved server registry exists on disk but cannot be read.
  if (input.managedPolicyUnreadable || input.registryUnreadable) {
    return {
      allowPersonalSpace: false,
      allowPublicEgress: false,
      allowPublicUpdates: false,
      allowOfficialMarketplace: false,
      allowOfficialRelay: false,
      allowCloudSync: false,
      allowPublicSharing: false,
      allowExternalAvatars: false,
      allowSiteIcons: false,
      allowNativePluginDownloads: false,
      minimumClientVersion: '0.0.0',
      allowedModelEndpoints: [],
      allowedGitHosts: [],
      ...(target && { allowedRelayOrigins: [] }),
      retentionDays: null,
      managedLocked: input.managedPolicyUnreadable === true,
      lockedInstanceOrigin: null,
      lockedInstanceId: null,
      blockedReason: input.managedPolicyUnreadable
        ? 'managed-policy-unreadable'
        : 'registry-unreadable',
      unsupportedCapabilities: [],
      requiredMinimumVersion: null,
    }
  }

  let blockedReason: PolicyBlockReason | null = null
  const unsupportedCapabilities: string[] = []

  // Check managed policy expiry & required capabilities first.
  if (managed) {
    if (managed.expiresAt !== undefined) {
      const exp = Date.parse(managed.expiresAt)
      if (!Number.isFinite(exp) || exp <= now) {
        blockedReason ??= 'policy-expired'
      }
    }
    if (managed.requiredCapabilities) {
      for (const cap of managed.requiredCapabilities) {
        if (!SUPPORTED_POLICY_CAPABILITIES.has(cap)) unsupportedCapabilities.push(cap)
      }
      if (unsupportedCapabilities.length > 0) {
        blockedReason ??= 'policy-unsupported-capability'
      }
    }
  }

  // Verify managed instance lock matches the target when a lock is configured.
  if (managed && (managed.lockedInstanceOrigin || managed.lockedInstanceId)) {
    if (target) {
      if (
        (managed.lockedInstanceOrigin && target.origin !== managed.lockedInstanceOrigin) ||
        (managed.lockedInstanceId && target.id !== managed.lockedInstanceId)
      ) {
        blockedReason ??= 'managed-instance-mismatch'
      }
    }
  }

  // Validate server policy fail-closed conditions (expiry, version rollback, unknown capabilities).
  if (serverPolicy) {
    if (!Number.isSafeInteger(serverPolicy.policyVersion) || serverPolicy.policyVersion < 1) {
      blockedReason ??= 'policy-missing-fields'
    } else if (target && serverPolicy.policyVersion < target.lastPolicyVersion) {
      blockedReason ??= 'policy-version-rollback'
    }
    if (serverPolicy.expiresAt !== undefined) {
      const exp = Date.parse(serverPolicy.expiresAt)
      if (!Number.isFinite(exp) || exp <= now) {
        blockedReason ??= 'policy-expired'
      }
    }
    if (serverPolicy.requiredCapabilities) {
      for (const cap of serverPolicy.requiredCapabilities) {
        if (!SUPPORTED_POLICY_CAPABILITIES.has(cap) && !unsupportedCapabilities.includes(cap)) {
          unsupportedCapabilities.push(cap)
        }
      }
      if (unsupportedCapabilities.length > 0) {
        blockedReason ??= 'policy-unsupported-capability'
      }
    }
  }

  // Compute monotonically narrowed minimum client version.
  let minimumClientVersion = target?.minimumClientVersion ?? '0.0.0'
  if (serverPolicy?.minimumClientVersion) {
    minimumClientVersion = maxVersion(minimumClientVersion, serverPolicy.minimumClientVersion)
  }
  if (managed?.minimumClientVersion) {
    minimumClientVersion = maxVersion(minimumClientVersion, managed.minimumClientVersion)
  }

  const versionCmp = compareClientVersions(input.clientVersion, minimumClientVersion)
  let requiredMinimumVersion: string | null = null
  if (minimumClientVersion !== '0.0.0' && (versionCmp === null || versionCmp < 0)) {
    blockedReason ??= 'client-version-too-old'
    requiredMinimumVersion = minimumClientVersion
  }

  // Monotonic boolean narrowing: false from any layer wins.
  const narrow = (
    baseAllowed: boolean,
    managedFlag: boolean | undefined,
    serverFlag: boolean | undefined,
  ): boolean => {
    if (!baseAllowed) return false
    if (managedFlag === false) return false
    if (serverFlag === false) return false
    return true
  }

  // Personal space is blocked if either managed policy or server policy disallows it.
  const allowPersonalSpace =
    managed?.disallowPersonalSpace !== true && serverPolicy?.disallowPersonalSpace !== true

  // Internal egress instances unconditionally forbid all public / official fallbacks.
  const publicBase = !isInternal
  const allowPublicEgress = narrow(
    publicBase,
    managed?.allowPublicEgress,
    serverPolicy?.allowPublicEgress,
  )
  const allowPublicUpdates = narrow(
    allowPublicEgress,
    managed?.allowPublicUpdates,
    serverPolicy?.allowPublicUpdates,
  )
  const allowOfficialMarketplace = narrow(
    allowPublicEgress,
    managed?.allowOfficialMarketplace,
    serverPolicy?.allowOfficialMarketplace,
  )
  const allowOfficialRelay = narrow(
    allowPublicEgress,
    managed?.allowOfficialRelay,
    serverPolicy?.allowOfficialRelay,
  )
  const allowCloudSync = narrow(
    allowPublicEgress,
    managed?.allowCloudSync,
    serverPolicy?.allowCloudSync,
  )
  const allowPublicSharing = narrow(
    allowPublicEgress,
    managed?.allowPublicSharing,
    serverPolicy?.allowPublicSharing,
  )
  const allowExternalAvatars = narrow(
    allowPublicEgress,
    managed?.allowExternalAvatars,
    serverPolicy?.allowExternalAvatars,
  )
  const allowSiteIcons = narrow(
    allowPublicEgress,
    managed?.allowSiteIcons,
    serverPolicy?.allowSiteIcons,
  )
  const allowNativePluginDownloads = narrow(
    allowPublicEgress,
    managed?.allowNativePluginDownloads,
    serverPolicy?.allowNativePluginDownloads,
  )

  // A device can only narrow the server's explicit grant. Both lists are canonical.
  const allowedRelayOrigins = blockedReason
    ? []
    : (serverPolicy?.allowedRelayOrigins ?? []).filter(
        (origin) => !managed?.allowedRelayOrigins || managed.allowedRelayOrigins.includes(origin),
      )

  return {
    allowPersonalSpace,
    allowPublicEgress,
    allowPublicUpdates,
    allowOfficialMarketplace,
    allowOfficialRelay,
    allowCloudSync,
    allowPublicSharing,
    allowExternalAvatars,
    allowSiteIcons,
    allowNativePluginDownloads,
    minimumClientVersion,
    allowedModelEndpoints: intersectLists(
      managed?.allowedModelEndpoints,
      serverPolicy?.allowedModelEndpoints,
      modelOriginOf,
    ),
    allowedGitHosts: intersectLists(
      managed?.allowedGitHosts,
      serverPolicy?.allowedGitHosts,
      gitHostOf,
    ),
    ...(target && { allowedRelayOrigins }),
    retentionDays: serverPolicy?.retentionDays ?? null,
    managedLocked: Boolean(
      managed &&
      (managed.disallowPersonalSpace || managed.lockedInstanceOrigin || managed.lockedInstanceId),
    ),
    lockedInstanceOrigin: managed?.lockedInstanceOrigin ?? null,
    lockedInstanceId: managed?.lockedInstanceId ?? null,
    blockedReason,
    unsupportedCapabilities,
    requiredMinimumVersion,
  }
}
