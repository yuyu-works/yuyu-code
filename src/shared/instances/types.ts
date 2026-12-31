// Shared contracts for Yuyu Code server instances, certificate pinning, policy enforcement,
// per-instance accounts, and team invitation confirmation.

export const OFFICIAL_INSTANCE_ID = 'official' as const

export type InstanceMode = 'hosted' | 'self-hosted'
export type InstanceEgress = 'hosted' | 'internal'
export type InstanceRecovery = 'members-only' | 'company-optional'

export type InstanceIdentityProvider =
  | { type: 'oidc'; issuer: string; start: string }
  | { type: 'email' | 'github' | 'google' | 'apple' }

export interface InstanceEndpoints {
  /** Canonical HTTPS origin of the account service; must match the trusted origin. */
  account: string
  /** Same-origin relative path for OAuth token exchange (e.g. `/api/oauth/token`). */
  token: string
  /** Same-origin relative path for OAuth token revocation (e.g. `/api/oauth/revoke`). */
  revoke: string
  /** Same-origin relative path for identity lookup (e.g. `/api/v1/me`). */
  me: string
}

export interface InstancePolicyDocument {
  /** Monotonic positive integer policy revision; rollbacks are rejected fail-closed. */
  policyVersion: number
  /** Optional ISO-8601 expiry timestamp; expired policies block instance operations. */
  expiresAt?: string
  /** When true, prevents switching to or using personal / official hosted spaces. */
  disallowPersonalSpace?: boolean
  /** Explicitly controls whether public internet egress is allowed (false for internal). */
  allowPublicEgress?: boolean
  /** Controls public software and extension update checks. */
  allowPublicUpdates?: boolean
  /** Controls access to the official marketplace. */
  allowOfficialMarketplace?: boolean
  /** Controls access to official relays and push gateways. */
  allowOfficialRelay?: boolean
  /** Controls personal cloud sync. */
  allowCloudSync?: boolean
  /** Controls public page sharing. */
  allowPublicSharing?: boolean
  /** Controls third-party/external avatar fetches (GitHub/Google/Gravatar). */
  allowExternalAvatars?: boolean
  /** Controls third-party site icon / favicon fetches. */
  allowSiteIcons?: boolean
  /** Controls downloading native plugins from public mirrors or GitHub. */
  allowNativePluginDownloads?: boolean
  /** Optional minimum stable client version (`major.minor.patch`). */
  minimumClientVersion?: string
  /** Optional allowlist of approved model endpoints shown in server overview. */
  allowedModelEndpoints?: string[]
  /** Optional allowlist of approved Git hosts shown in server overview. */
  allowedGitHosts?: string[]
  /** Canonical internal HTTPS origins for self-hosted relays. */
  allowedRelayOrigins?: string[]
  /** Optional retention summary in days for tasks and audit records. */
  retentionDays?: { tasks: number; audit: number }
  /** Policy capabilities this server requires the client to enforce; unknown entries fail-closed. */
  requiredCapabilities?: string[]
}

export interface ManagedDevicePolicy {
  /** Schema version of the managed device policy file (currently 1). */
  schemaVersion: 1
  /** Monotonic positive integer revision. */
  policyVersion: number
  /** Optional ISO-8601 expiry timestamp. */
  expiresAt?: string
  /** When true, locks the client out of personal / official hosted spaces. */
  disallowPersonalSpace?: boolean
  /** Optional locked company instance origin (canonical HTTPS origin). */
  lockedInstanceOrigin?: string
  /** Optional locked instance UUID matching the managed server. */
  lockedInstanceId?: string
  /** Optional display name used before first discovery completes. */
  lockedInstanceName?: string
  /** Optional pre-provisioned leaf certificate SHA-256 fingerprint (64 hex chars). */
  lockedCertificateSha256?: string
  allowPublicEgress?: boolean
  allowPublicUpdates?: boolean
  allowOfficialMarketplace?: boolean
  allowOfficialRelay?: boolean
  allowCloudSync?: boolean
  allowPublicSharing?: boolean
  allowExternalAvatars?: boolean
  allowSiteIcons?: boolean
  allowNativePluginDownloads?: boolean
  minimumClientVersion?: string
  allowedModelEndpoints?: string[]
  allowedGitHosts?: string[]
  allowedRelayOrigins?: string[]
  requiredCapabilities?: string[]
}

export interface InstanceCompanyRecoveryKey {
  /** Standard base64-encoded 32-byte Ed25519 public key (44 chars). */
  signPk: string
  /** Standard base64-encoded 32-byte X25519 public key (44 chars). */
  kemPk: string
  /** 6 groups of 5 decimal digits matching `fingerprint({ sign, kem })`. */
  fingerprint: string
}

export interface InstanceDiscoveryDocument {
  schemaVersion: 1
  instanceId: string
  mode: InstanceMode
  name: string
  identityProviders: InstanceIdentityProvider[]
  endpoints: InstanceEndpoints
  minimumClientVersion: string
  modules: string[]
  egress: InstanceEgress
  recovery: InstanceRecovery
  /** Standard base64-encoded 32-byte Ed25519 receipt verification key. */
  receiptPk?: string
  /** Historical standard base64-encoded 32-byte Ed25519 receipt verification keys. */
  receiptVerifyKeys?: string[]
  /** Present only on self-hosted instances with `recovery: 'company-optional'`. */
  companyRecoveryKey?: InstanceCompanyRecoveryKey
  policy?: InstancePolicyDocument
  /** Present while the server lets an app renew its sign-in without the browser. */
  session?: { renewal: 'idp' }
}

export interface CertificateSummary {
  /** Lowercase 64-char SHA-256 hex digest of the DER-encoded leaf certificate. */
  sha256: string
  /** Base64url SHA-256 digest of the leaf certificate's SubjectPublicKeyInfo (SPKI). */
  spkiSha256: string
  subject: string
  issuer: string
  dnsNames: string[]
  validFrom: string
  validTo: string
  /** Whether the OS / system trust store validated the chain without pinning. */
  authorized: boolean
  authorizationError: string | null
  hostnameMatch: boolean
  expired: boolean
  notYetValid: boolean
  selfSigned: boolean
}

export interface CertificateTrustRecord {
  sha256: string
  spkiSha256: string
  subject: string
  issuer: string
  validFrom: string
  validTo: string
  trustedAt: number
  trustedBy: 'system' | 'user-pin' | 'managed-policy'
  previousSha256?: string
}

export type CertificateComparison =
  | 'trusted-system'
  | 'trusted-pin'
  | 'untrusted-new'
  | 'changed-mismatch'
  | 'invalid-hostname'
  | 'invalid-expired'
  | 'invalid-not-yet-valid'

export type PolicyBlockReason =
  | 'policy-expired'
  | 'policy-version-rollback'
  | 'policy-missing-fields'
  | 'policy-unsupported-capability'
  | 'client-version-too-old'
  | 'managed-instance-mismatch'
  | 'managed-policy-unreadable'
  | 'registry-unreadable'

export interface EffectiveInstancePolicy {
  allowPersonalSpace: boolean
  allowPublicEgress: boolean
  allowPublicUpdates: boolean
  allowOfficialMarketplace: boolean
  allowOfficialRelay: boolean
  allowCloudSync: boolean
  allowPublicSharing: boolean
  allowExternalAvatars: boolean
  allowSiteIcons: boolean
  allowNativePluginDownloads: boolean
  minimumClientVersion: string
  /** Null while neither the computer nor the server has a list. An empty list allows nothing. */
  allowedModelEndpoints: string[] | null
  /** The same for code servers. */
  allowedGitHosts: string[] | null
  /** Company relay origins after applying device restrictions. */
  allowedRelayOrigins?: string[]
  retentionDays: { tasks: number; audit: number } | null
  managedLocked: boolean
  lockedInstanceOrigin: string | null
  lockedInstanceId: string | null
  blockedReason: PolicyBlockReason | null
  unsupportedCapabilities: string[]
  requiredMinimumVersion: string | null
}

export type InstanceSignInFailure =
  | 'timeout'
  | 'network'
  | 'service'
  | 'disabled'
  | 'upgrade-required'
  | 'certificate-changed'
  | 'policy-blocked'
  | 'cancelled'
  | 'local'
  | 'instance-mismatch'
  /** The answer did not come from the server the sign-in began at. */
  | 'wrong-server'
  /** The company's own sign-in service could not finish. */
  | 'provider-failed'
  /** The company has not let this account use the server yet. */
  | 'not-provisioned'
  /** The company took the account's access away, which ended the sign-in. */
  | 'no-access'
  /** The server ended the sign-in because a renewal reached it twice, as after a lost answer. */
  | 'signed-out-for-safety'
  | 'signed-out-elsewhere'
  | 'signed-out-by-admin'
  /** The server cannot reach the company's sign-in service. The app keeps asking. */
  | 'sign-in-unconfirmed'

export type InstanceAccountState =
  'signed-out' | 'signing-in' | 'signed-in' | 'expired' | 'disabled'

export interface InstanceAccountSession {
  instanceId: string
  state: InstanceAccountState
  account: {
    id: string
    instanceAdmin: boolean
    name: string | null
    email: string | null
    avatar: string | null
  } | null
  /** Unix ms when the short-lived self-hosted bearer expires (max 15 min), or null. */
  expiresAt: number | null
  /**
   * Unix ms when the server will ask for the browser again. Present only for a sign-in the app
   * renews by itself: whatever `failure` says, it is still held, and signing in again may not help.
   */
  sessionEndsAt?: number | null
  /** Present when sign-in failed or ended due to a known reason. */
  failure: InstanceSignInFailure | null
  /** Present when the server rejected with 426 and advertised a minimum version. */
  minimumClientVersion?: string | null
  /** Present when certificate changed during a sign-in or refresh attempt. */
  changedCertificate?: CertificateSummary | null
  /** Active browser sign-in URL for reopening or copying when browser launch fails. */
  signInUrl?: string | null
  /** Unix ms when the current browser sign-in flow began. */
  signInStartedAt?: number | null
  /** Unix ms of the last confirmed successful connection to this server. */
  lastConnectedAt?: number | null
}

export interface SavedInstanceRecord {
  /** Server installation UUID. */
  id: string
  /** Isolated local storage directory key derived from origin + instanceId. */
  storageKey: string
  origin: string
  name: string
  mode: InstanceMode
  egress: InstanceEgress
  recovery: InstanceRecovery
  minimumClientVersion: string
  identityProviders: InstanceIdentityProvider[]
  endpoints: InstanceEndpoints
  modules: string[]
  receiptPk?: string
  receiptVerifyKeys?: string[]
  companyRecoveryKey?: InstanceCompanyRecoveryKey
  certificate: CertificateTrustRecord | null
  policy: InstancePolicyDocument | null
  lastPolicyVersion: number
  managedLocked: boolean
  addedAt: number
  lastVerifiedAt: number
}

export interface InstancesSnapshot {
  /** Company servers off the list whose local cleanup needs another try. */
  pendingServerCleanups?: number
  /** Either `'official'` (personal / hosted) or a saved company instance UUID. */
  activeInstanceId: string
  instances: SavedInstanceRecord[]
  accounts: Record<string, InstanceAccountSession>
  effectivePolicy: EffectiveInstancePolicy
  managedPolicyActive: boolean
  /** True while the desktop/web client has a managed policy file that failed validation. */
  managedPolicyError: string | null
  clientVersion: string
}

export type ServerProbeErrorCode =
  | 'invalid-url'
  | 'http-not-allowed'
  | 'has-path'
  | 'official-service'
  | 'invalid-config'
  | 'unreachable'
  | 'redirect-refused'
  | 'invalid-discovery'
  | 'origin-mismatch'
  | 'certificate-invalid'
  | 'managed-mismatch'
  | 'server-limit'
  | 'timeout'

export interface ServerProbeResult {
  ok: boolean
  normalizedOrigin: string | null
  certificate: CertificateSummary | null
  previousCertificate: CertificateTrustRecord | null
  comparison: CertificateComparison | null
  discovery: InstanceDiscoveryDocument | null
  existingInstanceId: string | null
  clientVersion: string
  versionSupported: boolean
  policyEvaluation: EffectiveInstancePolicy | null
  /** Optional pre-filled expected fingerprint from an imported config snippet. */
  importedFingerprint?: string | null
  errorCode?: ServerProbeErrorCode
  errorDetail?: string
}

export interface TrustServerInput {
  origin: string
  instanceId: string
  /**
   * Required when the certificate is not system-trusted or has changed since last trust.
   * Must match the probed leaf certificate SHA-256 hex digest.
   */
  expectedSha256?: string
  /** Must be true when replacing a previously pinned certificate fingerprint. */
  confirmedCertificateChange?: boolean
  /** When true, switches active instance to the newly trusted server immediately. */
  activate?: boolean
}

export type TrustServerResult =
  | { ok: true; instance: SavedInstanceRecord; snapshot: InstancesSnapshot }
  | {
      ok: false
      code:
        | 'not-probed'
        | 'cleanup-pending'
        | 'invalid-certificate'
        | 'fingerprint-required'
        | 'fingerprint-mismatch'
        | 'change-confirmation-required'
        | 'version-too-old'
        | 'policy-blocked'
        | 'managed-mismatch'
        | 'server-limit'
      message?: string
    }

export type SwitchInstanceResult =
  | { ok: true; snapshot: InstancesSnapshot }
  | {
      ok: false
      code: 'not-found' | 'personal-space-disabled' | 'managed-locked' | 'policy-blocked'
      reason?: PolicyBlockReason | null
    }

export interface StartSignInResult {
  snapshot: InstancesSnapshot
  /**
   * Why the sign-in did not get as far as the browser, unless the user gave it up. The snapshot does
   * not say while a sign-in from before still holds.
   */
  notStarted: InstanceSignInFailure | null
}

/** A sign-in that came to nothing, and why. */
export interface FailedSignIn {
  instanceId: string
  failure: InstanceSignInFailure
  /** The version the server asks for, where the app is too old for it. */
  minimumClientVersion?: string | null
}

export interface TeamInvitePreview {
  origin: string
  instanceId: string
  instanceName: string
  egress: InstanceEgress
  teamId: string
  teamName: string
  inviterId: string
  inviterName: string | null
  projectId: string | null
  projectCode: string | null
  projectName: string | null
  recovery: 'members-only' | 'company' | null
  expiresAt: string
  retentionDays: { tasks: number; audit: number } | null
}

export type InviteActionErrorCode =
  | 'client_upgrade_required'
  | 'invalid-link'
  | 'needs-server'
  | 'needs-sign-in'
  | 'expired'
  | 'revoked'
  | 'used'
  | 'already-member'
  | 'forbidden'
  | 'disabled'
  | 'upgrade-required'
  | 'certificate-changed'
  | 'policy-blocked'
  | 'network'
  | 'service'

export type InvitePreviewResult =
  | { ok: true; preview: TeamInvitePreview }
  | {
      ok: false
      code: InviteActionErrorCode
      origin?: string
      instanceId?: string
      instanceName?: string
      minimumClientVersion?: string | null
      changedCertificate?: CertificateSummary | null
      detail?: string
    }

export type InviteClaimResult =
  | { ok: true; status: 'active' | 'pending'; teamId: string; instanceId: string }
  | {
      ok: false
      code: InviteActionErrorCode
      origin?: string
      instanceId?: string
      instanceName?: string
      detail?: string
    }

export type InviteDeclineResult =
  | { ok: true }
  | {
      ok: false
      code: InviteActionErrorCode
      detail?: string
    }
