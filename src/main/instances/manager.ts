// Main-process manager for server instances, per-instance certificate trust, C1 OIDC sign-in,
// C2 team invite preview/claim/decline, policy enforcement, and egress isolation.

import { DESKTOP_CLIENT_ID } from '@shared/yuyu/brand'
import {
  buildInstanceOidcStartUrl,
  classifyCertificate,
  compareClientVersions,
  evaluateEffectivePolicy,
  fingerprintsMatch,
  isExternalLinkAllowed,
  MAX_COMPANY_SERVERS,
  normalizeInstanceOrigin,
  OFFICIAL_INSTANCE_ID,
  parseInstanceDiscovery,
  parseServerConfigImport,
  parseTeamInviteLink,
  redactTeamInviteUrl,
  serverAddressError,
  type CertificateSummary,
  type CertificateTrustRecord,
  type EffectiveInstancePolicy,
  type EgressGuardState,
  type InstanceAccountSession,
  type InstanceDiscoveryDocument,
  type InstanceSignInFailure,
  type InstancesSnapshot,
  type InviteActionErrorCode,
  type InviteClaimResult,
  type InviteDeclineResult,
  type InvitePreviewResult,
  type ManagedDevicePolicy,
  type NormalizeOriginOptions,
  type SavedInstanceRecord,
  type ServerProbeResult,
  type SwitchInstanceResult,
  type TeamInvitePreview,
  type TrustServerInput,
  type TrustServerResult,
} from '@shared/instances'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text'
import { isYuyuServiceUrl } from '@shared/yuyu-hosts'
import { listenLoopback, type Loopback } from '../account/loopback'
import { newPkce, newState } from '../account/service'
import type { Logger } from '../log'
import type { TeamAccount, TeamReceiptKeys, TeamTransportContext } from '../teams/manager'
import {
  clearInstanceCache,
  instanceStorageKey,
  loadManagedPolicy,
  readInstanceAccountMeta,
  readInstanceRegistry,
  removeInstanceAccountMeta,
  removeInstanceStorage,
  writeInstanceAccountMeta,
  writeInstanceRegistry,
} from './storage'
import {
  createInstanceFetch,
  createProbedInstanceFetch,
  inspectServerCertificate,
  InstanceCertificateChangedError,
  InstanceCertificateInvalidError,
  InstanceRedirectRefusedError,
  type InspectCertificateOptions,
  type InstanceFetch,
  type InstanceTransportOptions,
} from './tls'

/** Self-hosted OIDC tokens last at most 15 minutes with no refresh grant. */
const MAX_SELF_HOSTED_LIFETIME_SEC = 15 * 60
/** Local loopback sign-in window. */
const SIGN_IN_TIMEOUT_MS = 10 * 60_000
/** Local OIDC code must be exchanged within 60 seconds per C1 protocol. */
const CODE_EXCHANGE_TIMEOUT_MS = 15_000
/** Cached probe results expire after 10 minutes to prevent stale certificate trust commits. */
const PROBE_TTL_MS = 10 * 60_000

interface CachedProbe {
  origin: string
  certificate: CertificateSummary | null
  discovery: InstanceDiscoveryDocument
  probedAt: number
}

interface MemoryToken {
  accessToken: string
  expiresAt: number
  timer: ReturnType<typeof setTimeout> | null
}

interface PendingOidcSignIn {
  instanceId: string
  loopback: Loopback
  cancelled: boolean
}

export interface InstanceManagerOptions {
  userDataPath: string
  clientVersion: string
  /** Official account origin for invite links pointing at the hosted service. */
  officialAccountOrigin: string
  /** Reads the current official hosted account Bearer token (if signed in & cloud enabled). */
  officialAccessToken?: () => Promise<string | null>
  /** Reads the current official hosted account identity (if signed in). */
  officialAccount?: () => { id: string; name: string | null } | null
  /** Official hosted fetch (subject to official cloud guard). */
  officialFetch?: InstanceFetch
  openBrowser: (url: string) => Promise<void>
  bringToFront: () => void
  failureText: () => string
  /** Registers sensitive tokens (such as invite fragment secrets) with the log redactor. */
  registerSecret?: (secret: string) => void
  changed: (snapshot: InstancesSnapshot) => void
  /** Called whenever active instance or effective policy changes so main can refresh guards. */
  onPolicyOrInstanceChanged?: () => void
  log: Logger
  now?: () => number
  /** When true, runs in official-only pass-through mode without reading disk registry or policies. */
  disabled?: boolean
  /** True in packaged production builds; disables YUYU_MANAGED_POLICY_FILE env override. */
  isPackaged?: boolean
  managedPolicyPath?: string
  /** Test-only hooks for deterministic TLS/HTTP and loopback verification. */
  originOptions?: NormalizeOriginOptions
  tlsOptions?: InspectCertificateOptions & InstanceTransportOptions
  inspectCertificate?: typeof inspectServerCertificate
  createFetch?: typeof createInstanceFetch
  createProbedFetch?: typeof createProbedInstanceFetch
  signInTimeoutMs?: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function readJsonSafe(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const text = await response.text()
    if (!text) return null
    const parsed: unknown = JSON.parse(text)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

function emptySession(
  instanceId: string,
  state: InstanceAccountSession['state'] = 'signed-out',
  failure: InstanceSignInFailure | null = null,
): InstanceAccountSession {
  return {
    instanceId,
    state,
    account: null,
    expiresAt: null,
    failure,
  }
}

export class InstanceManager {
  private activeInstanceId: string = OFFICIAL_INSTANCE_ID
  private instances: SavedInstanceRecord[] = []
  private accounts = new Map<string, InstanceAccountSession>()
  /** Short-lived bearer tokens kept strictly in memory, partitioned by instanceId. */
  private tokens = new Map<string, MemoryToken>()
  private probes = new Map<string, CachedProbe>()
  private pendingSignIns = new Map<string, PendingOidcSignIn>()
  private managedPolicy: ManagedDevicePolicy | null = null
  private managedPolicyError: string | null = null
  private officialDiscovery: InstanceDiscoveryDocument | null = null
  private stopped = false
  private readonly now: () => number
  private readonly inspectCert: typeof inspectServerCertificate
  private readonly makeFetch: typeof createInstanceFetch
  private readonly makeProbedFetch: typeof createProbedInstanceFetch

  private constructor(private readonly options: InstanceManagerOptions) {
    this.now = options.now ?? Date.now
    this.inspectCert = options.inspectCertificate ?? inspectServerCertificate
    this.makeFetch = options.createFetch ?? createInstanceFetch
    this.makeProbedFetch = options.createProbedFetch ?? createProbedInstanceFetch
  }

  static async load(options: InstanceManagerOptions): Promise<InstanceManager> {
    const manager = new InstanceManager(options)
    await manager.init()
    return manager
  }

  private async init(): Promise<void> {
    if (this.options.disabled) {
      this.activeInstanceId = OFFICIAL_INSTANCE_ID
      this.instances = []
      return
    }
    const managed = await loadManagedPolicy({
      policyPath: this.options.managedPolicyPath,
      originOptions: this.options.originOptions,
      isPackaged: this.options.isPackaged,
    })
    if (managed.kind === 'ok') {
      this.managedPolicy = managed.policy
      this.managedPolicyError = null
      this.options.log.info(`Loaded managed device policy from ${managed.path}`)
    } else if (managed.kind === 'invalid') {
      this.managedPolicy = null
      this.managedPolicyError = managed.reason
      this.options.log.warn(
        `Managed device policy at ${managed.path} is invalid: ${managed.reason}`,
      )
    }

    const registry = await readInstanceRegistry(
      this.options.userDataPath,
      (msg) => this.options.log.warn(msg),
      this.options.originOptions,
    )
    this.instances = registry.instances
    this.activeInstanceId = registry.activeInstanceId

    // Ensure managed locked instance is marked locked and check managed certificate lock at startup.
    const managedLockedInstances = new Set<string>()
    if (this.managedPolicy) {
      for (const item of this.instances) {
        if (this.matchesManagedCertificateScope(item)) {
          if (this.managedPolicy.lockedInstanceOrigin || this.managedPolicy.lockedInstanceId) {
            item.managedLocked = true
          }
          managedLockedInstances.add(item.id)
        }
      }
    }

    // Load non-sensitive per-instance account metadata; self-hosted sessions always require fresh
    // sign-in after app restart since short-lived 15-minute access tokens are never written to disk.
    for (const instance of this.instances) {
      const meta = await readInstanceAccountMeta(this.options.userDataPath, instance).catch(
        () => null,
      )
      const lockedSha =
        managedLockedInstances.has(instance.id) && this.managedPolicy?.lockedCertificateSha256
          ? this.managedPolicy.lockedCertificateSha256
          : null
      const certMismatchesManagedPin =
        lockedSha !== null &&
        (!instance.certificate || !fingerprintsMatch(instance.certificate.sha256, lockedSha))
      if (meta) {
        this.accounts.set(instance.id, {
          instanceId: instance.id,
          state: 'expired',
          account: {
            id: meta.accountId,
            instanceAdmin: meta.instanceAdmin,
            name: meta.name,
            email: meta.email,
            avatar: null,
          },
          expiresAt: null,
          failure: certMismatchesManagedPin ? 'certificate-changed' : null,
        })
      } else {
        this.accounts.set(
          instance.id,
          emptySession(
            instance.id,
            'signed-out',
            certMismatchesManagedPin ? 'certificate-changed' : null,
          ),
        )
      }
    }

    // Enforce active instance invariant against registry and managed policy before any network runs.
    if (
      this.activeInstanceId !== OFFICIAL_INSTANCE_ID &&
      !this.instances.some((item) => item.id === this.activeInstanceId)
    ) {
      this.activeInstanceId = OFFICIAL_INSTANCE_ID
    }
    const disallowedPersonal =
      this.managedPolicy?.disallowPersonalSpace === true || this.managedPolicyError !== null
    if (this.activeInstanceId === OFFICIAL_INSTANCE_ID && disallowedPersonal) {
      const locked = this.findManagedLockedInstance() ?? this.instances[0] ?? null
      if (locked) {
        this.activeInstanceId = locked.id
      }
    }
  }

  private findManagedLockedInstance(): SavedInstanceRecord | null {
    if (!this.managedPolicy) return null
    const { lockedInstanceOrigin, lockedInstanceId } = this.managedPolicy
    if (!lockedInstanceOrigin && !lockedInstanceId) return null
    return (
      this.instances.find(
        (item) =>
          (!lockedInstanceOrigin || item.origin === lockedInstanceOrigin) &&
          (!lockedInstanceId || item.id === lockedInstanceId),
      ) ?? null
    )
  }

  activeInstance(): SavedInstanceRecord | null {
    if (this.activeInstanceId === OFFICIAL_INSTANCE_ID) return null
    return this.instances.find((item) => item.id === this.activeInstanceId) ?? null
  }

  effectivePolicy(): EffectiveInstancePolicy {
    return evaluateEffectivePolicy({
      activeInstance: this.activeInstance(),
      managedPolicy: this.managedPolicy,
      managedPolicyUnreadable: this.managedPolicyError !== null,
      clientVersion: this.options.clientVersion,
      now: this.now(),
    })
  }

  /** True when any private/internal instance or internal-only managed policy is active. */
  isPrivateInstanceActive(): boolean {
    const active = this.activeInstance()
    if (active && (active.egress === 'internal' || active.mode === 'self-hosted')) return true
    const policy = this.effectivePolicy()
    return !policy.allowPublicEgress
  }

  /** Current egress guard state for wrapping main-process fetchers. */
  egressState(): EgressGuardState {
    const policy = this.effectivePolicy()
    const active = this.activeInstance()
    const allowedExternalOrigins: string[] = []
    if (active) {
      for (const provider of active.identityProviders) {
        if (provider.type === 'oidc') {
          const parsed = URL.parse(provider.issuer)
          if (parsed && !allowedExternalOrigins.includes(parsed.origin)) {
            allowedExternalOrigins.push(parsed.origin)
          }
        }
      }
    }
    return {
      allowPublicEgress: policy.allowPublicEgress,
      allowedInstanceOrigin: active?.origin ?? this.managedPolicy?.lockedInstanceOrigin ?? null,
      officialOrigins: [this.options.officialAccountOrigin],
      allowedExternalOrigins,
    }
  }

  /** Whether personal space (and personal account/remote hosts) is permitted by effective policy. */
  allowsPersonalSpace(): boolean {
    return this.effectivePolicy().allowPersonalSpace
  }

  allowsOfficialCloud(): boolean {
    const policy = this.effectivePolicy()
    return (
      this.activeInstanceId === OFFICIAL_INSTANCE_ID &&
      policy.allowPersonalSpace &&
      policy.allowPublicEgress
    )
  }

  allowsOfficialRelay(): boolean {
    return this.allowsOfficialCloud()
  }

  allowsOwnRelayProbes(): boolean {
    const policy = this.effectivePolicy()
    return policy.allowPersonalSpace && policy.allowPublicEgress
  }

  isExternalLinkAllowed(rawUrl: string): boolean {
    return isExternalLinkAllowed(rawUrl, this.egressState())
  }

  allowsPublicUpdates(): boolean {
    return this.effectivePolicy().allowPublicUpdates
  }

  allowsOfficialMarketplace(): boolean {
    return this.effectivePolicy().allowOfficialMarketplace
  }

  allowsExternalAvatars(): boolean {
    return this.effectivePolicy().allowExternalAvatars
  }

  allowsSiteIcons(): boolean {
    return this.effectivePolicy().allowSiteIcons
  }

  allowsNativePluginDownloads(): boolean {
    return this.effectivePolicy().allowNativePluginDownloads
  }

  snapshot(): InstancesSnapshot {
    const accountsRecord: Record<string, InstanceAccountSession> = {}
    for (const instance of this.instances) {
      accountsRecord[instance.id] = this.accounts.get(instance.id) ?? emptySession(instance.id)
    }
    return {
      activeInstanceId: this.activeInstanceId,
      instances: this.instances.map((item) => ({ ...item })),
      accounts: accountsRecord,
      effectivePolicy: this.effectivePolicy(),
      managedPolicyActive: this.managedPolicy !== null || this.managedPolicyError !== null,
      managedPolicyError: this.managedPolicyError,
      clientVersion: this.options.clientVersion,
    }
  }

  private emit(): void {
    if (this.stopped) return
    this.options.changed(this.snapshot())
  }

  private async persistRegistry(): Promise<void> {
    await writeInstanceRegistry(this.options.userDataPath, {
      version: 1,
      activeInstanceId: this.activeInstanceId,
      instances: this.instances,
    })
  }

  /**
   * Probes a company server URL (or imported config snippet): inspects TLS certificate first,
   * then fetches same-origin `GET /api/v1/instance` without credentials or redirects.
   * Never saves trust or sends credentials during probing.
   */
  async probeServer(rawInput: string): Promise<ServerProbeResult> {
    const imported = parseServerConfigImport(rawInput, this.options.originOptions)
    const normalizedOrigin =
      imported?.origin ?? normalizeInstanceOrigin(rawInput, this.options.originOptions)

    if (!normalizedOrigin) {
      return {
        ok: false,
        normalizedOrigin: null,
        certificate: null,
        previousCertificate: null,
        comparison: null,
        discovery: null,
        existingInstanceId: null,
        clientVersion: this.options.clientVersion,
        versionSupported: false,
        policyEvaluation: null,
        errorCode: serverAddressError(rawInput),
      }
    }

    // Refuse any other server when managed device policy locks the origin, and the official service,
    // which needs no adding.
    const lockedOrigin = this.managedPolicy?.lockedInstanceOrigin
    const refusal =
      lockedOrigin && lockedOrigin !== normalizedOrigin
        ? 'managed-mismatch'
        : isYuyuServiceUrl(normalizedOrigin, [this.options.officialAccountOrigin])
          ? 'official-service'
          : null
    if (refusal) {
      return {
        ok: false,
        normalizedOrigin,
        certificate: null,
        previousCertificate: null,
        comparison: null,
        discovery: null,
        existingInstanceId: null,
        clientVersion: this.options.clientVersion,
        versionSupported: false,
        policyEvaluation: null,
        errorCode: refusal,
      }
    }

    const existingByOrigin = this.instances.find((item) => item.origin === normalizedOrigin) ?? null
    // Say so before the user checks a fingerprint for a server that cannot be saved.
    if (!existingByOrigin && this.instances.length >= MAX_COMPANY_SERVERS) {
      return {
        ok: false,
        normalizedOrigin,
        certificate: null,
        previousCertificate: null,
        comparison: null,
        discovery: null,
        existingInstanceId: null,
        clientVersion: this.options.clientVersion,
        versionSupported: false,
        policyEvaluation: null,
        errorCode: 'server-limit',
      }
    }
    const previousCertificate = existingByOrigin?.certificate ?? null
    const parsedUrl = new URL(normalizedOrigin)

    let certificate: CertificateSummary | null = null
    let comparison = null

    if (parsedUrl.protocol === 'https:') {
      try {
        certificate = await this.inspectCert(normalizedOrigin, this.options.tlsOptions)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return {
          ok: false,
          normalizedOrigin,
          certificate: null,
          previousCertificate,
          comparison: null,
          discovery: null,
          existingInstanceId: existingByOrigin?.id ?? null,
          clientVersion: this.options.clientVersion,
          versionSupported: false,
          policyEvaluation: null,
          importedFingerprint: imported?.fingerprint ?? null,
          errorCode: /timed out/i.test(message) ? 'timeout' : 'unreachable',
          errorDetail: message,
        }
      }

      comparison = classifyCertificate(certificate, previousCertificate)
      // Hard reject invalid hostname, expired, or not-yet-valid certificates before any HTTP request.
      if (
        comparison === 'invalid-hostname' ||
        comparison === 'invalid-expired' ||
        comparison === 'invalid-not-yet-valid'
      ) {
        return {
          ok: false,
          normalizedOrigin,
          certificate,
          previousCertificate,
          comparison,
          discovery: null,
          existingInstanceId: existingByOrigin?.id ?? null,
          clientVersion: this.options.clientVersion,
          versionSupported: false,
          policyEvaluation: null,
          importedFingerprint: imported?.fingerprint ?? null,
          errorCode: 'certificate-invalid',
        }
      }
    }

    // Fetch unauthenticated GET /api/v1/instance pinned to the exact inspected certificate.
    const fetcher = certificate
      ? this.makeProbedFetch(normalizedOrigin, certificate, this.options.tlsOptions)
      : this.makeFetch(normalizedOrigin, null, this.options.tlsOptions)

    let response: Response
    try {
      response = await fetcher(`${normalizedOrigin}/api/v1/instance`, {
        method: 'GET',
        headers: { accept: 'application/json' },
        redirect: 'error',
      })
    } catch (error) {
      if (error instanceof InstanceRedirectRefusedError) {
        return {
          ok: false,
          normalizedOrigin,
          certificate,
          previousCertificate,
          comparison,
          discovery: null,
          existingInstanceId: existingByOrigin?.id ?? null,
          clientVersion: this.options.clientVersion,
          versionSupported: false,
          policyEvaluation: null,
          importedFingerprint: imported?.fingerprint ?? null,
          errorCode: 'redirect-refused',
        }
      }
      const message = error instanceof Error ? error.message : String(error)
      return {
        ok: false,
        normalizedOrigin,
        certificate,
        previousCertificate,
        comparison,
        discovery: null,
        existingInstanceId: existingByOrigin?.id ?? null,
        clientVersion: this.options.clientVersion,
        versionSupported: false,
        policyEvaluation: null,
        importedFingerprint: imported?.fingerprint ?? null,
        errorCode: /timed out/i.test(message) ? 'timeout' : 'unreachable',
        errorDetail: message,
      }
    }

    if (!response.ok) {
      return {
        ok: false,
        normalizedOrigin,
        certificate,
        previousCertificate,
        comparison,
        discovery: null,
        existingInstanceId: existingByOrigin?.id ?? null,
        clientVersion: this.options.clientVersion,
        versionSupported: false,
        policyEvaluation: null,
        importedFingerprint: imported?.fingerprint ?? null,
        errorCode: 'invalid-discovery',
        errorDetail: `HTTP ${response.status}`,
      }
    }

    const body = await readJsonSafe(response)
    const parsed = parseInstanceDiscovery(body, normalizedOrigin, this.options.originOptions)
    if (!parsed.ok) {
      return {
        ok: false,
        normalizedOrigin,
        certificate,
        previousCertificate,
        comparison,
        discovery: null,
        existingInstanceId: existingByOrigin?.id ?? null,
        clientVersion: this.options.clientVersion,
        versionSupported: false,
        policyEvaluation: null,
        importedFingerprint: imported?.fingerprint ?? null,
        errorCode: parsed.code,
        errorDetail: parsed.reason,
      }
    }

    const discovery = parsed.document
    const { instanceId, mode, recovery, companyRecoveryKey } = discovery
    if (
      existingByOrigin?.id === instanceId &&
      existingByOrigin.mode === mode &&
      comparison !== 'changed-mismatch'
    ) {
      // The company may offer recovery only now, or with another key. What is saved is taken back
      // only when both fit together. An owner still has to have the key's fingerprint from IT.
      Object.assign(existingByOrigin, { recovery, companyRecoveryKey })
      this.emit()
    }
    const existingById = this.instances.find((item) => item.id === discovery.instanceId) ?? null
    const existing = existingByOrigin ?? existingById
    const effectivePreviousCert = existing?.certificate ?? previousCertificate
    if (certificate) {
      comparison = classifyCertificate(certificate, effectivePreviousCert)
    }

    const policyEvaluation = evaluateEffectivePolicy({
      activeInstance: existing,
      probedDiscovery: discovery,
      managedPolicy: this.managedPolicy,
      managedPolicyUnreadable: this.managedPolicyError !== null,
      clientVersion: this.options.clientVersion,
      now: this.now(),
    })

    const versionCmp = compareClientVersions(
      this.options.clientVersion,
      policyEvaluation.minimumClientVersion,
    )
    const versionSupported = versionCmp !== null && versionCmp >= 0

    // Cache probe so trustAndAddServer binds strictly to what the user verified on screen.
    this.probes.set(normalizedOrigin, {
      origin: normalizedOrigin,
      certificate,
      discovery,
      probedAt: this.now(),
    })

    const isExternalDeepLink = /^yuyu:\/\//i.test(rawInput.trim())
    const importedFingerprint =
      comparison === 'changed-mismatch' || isExternalDeepLink
        ? null
        : (imported?.fingerprint ?? this.managedPolicy?.lockedCertificateSha256 ?? null)

    return {
      ok: true,
      normalizedOrigin,
      certificate,
      previousCertificate: effectivePreviousCert,
      comparison,
      discovery,
      existingInstanceId: existing?.id ?? null,
      clientVersion: this.options.clientVersion,
      versionSupported,
      policyEvaluation,
      importedFingerprint,
    }
  }

  /**
   * Commits user-verified certificate trust and adds (or updates) a company server instance.
   * Refuses untrusted/changed certificates unless the user supplied the exact matching fingerprint
   * and explicitly confirmed any certificate replacement.
   */
  async trustAndAddServer(input: TrustServerInput): Promise<TrustServerResult> {
    const normalizedOrigin = normalizeInstanceOrigin(input.origin, this.options.originOptions)
    if (!normalizedOrigin) return { ok: false, code: 'not-probed' }

    const probe = this.probes.get(normalizedOrigin)
    if (
      !probe ||
      probe.discovery.instanceId !== input.instanceId ||
      this.now() - probe.probedAt > PROBE_TTL_MS
    ) {
      return { ok: false, code: 'not-probed' }
    }

    // The same one as in the check, whose comparison the user has seen.
    const existing =
      this.instances.find((item) => item.origin === normalizedOrigin) ??
      this.instances.find((item) => item.id === probe.discovery.instanceId) ??
      null
    if (!existing && this.instances.length >= MAX_COMPANY_SERVERS) {
      return { ok: false, code: 'server-limit' }
    }
    const previousCert = existing?.certificate ?? null

    const policyEval = evaluateEffectivePolicy({
      activeInstance: existing,
      probedDiscovery: probe.discovery,
      managedPolicy: this.managedPolicy,
      managedPolicyUnreadable: this.managedPolicyError !== null,
      clientVersion: this.options.clientVersion,
      now: this.now(),
    })

    if (policyEval.blockedReason === 'managed-instance-mismatch') {
      return { ok: false, code: 'managed-mismatch' }
    }
    if (policyEval.blockedReason === 'client-version-too-old') {
      return { ok: false, code: 'version-too-old' }
    }
    if (policyEval.blockedReason !== null) {
      return { ok: false, code: 'policy-blocked', message: policyEval.blockedReason }
    }

    let trustRecord: CertificateTrustRecord | null = null
    if (probe.certificate) {
      const comparison = classifyCertificate(probe.certificate, previousCert)
      if (
        comparison === 'invalid-hostname' ||
        comparison === 'invalid-expired' ||
        comparison === 'invalid-not-yet-valid'
      ) {
        return { ok: false, code: 'invalid-certificate' }
      }

      // Managed policy pinned fingerprint check.
      if (
        this.managedPolicy?.lockedCertificateSha256 &&
        !fingerprintsMatch(probe.certificate.sha256, this.managedPolicy.lockedCertificateSha256)
      ) {
        return { ok: false, code: 'fingerprint-mismatch' }
      }

      const needsExplicitPin = comparison === 'untrusted-new' || comparison === 'changed-mismatch'
      if (comparison === 'changed-mismatch' && input.confirmedCertificateChange !== true) {
        return { ok: false, code: 'change-confirmation-required' }
      }
      if (needsExplicitPin) {
        if (!input.expectedSha256) {
          return { ok: false, code: 'fingerprint-required' }
        }
        if (!fingerprintsMatch(input.expectedSha256, probe.certificate.sha256)) {
          return { ok: false, code: 'fingerprint-mismatch' }
        }
      }

      const trustedBy: CertificateTrustRecord['trustedBy'] = this.managedPolicy
        ?.lockedCertificateSha256
        ? 'managed-policy'
        : probe.certificate.authorized && comparison !== 'changed-mismatch'
          ? 'system'
          : 'user-pin'

      trustRecord = {
        sha256: probe.certificate.sha256,
        spkiSha256: probe.certificate.spkiSha256,
        subject: probe.certificate.subject,
        issuer: probe.certificate.issuer,
        validFrom: probe.certificate.validFrom,
        validTo: probe.certificate.validTo,
        trustedAt: this.now(),
        trustedBy,
        ...(previousCert && !fingerprintsMatch(previousCert.sha256, probe.certificate.sha256)
          ? { previousSha256: previousCert.sha256 }
          : {}),
      }
    }

    const storageKey = instanceStorageKey(normalizedOrigin, probe.discovery.instanceId)
    const now = this.now()
    const record: SavedInstanceRecord = {
      id: probe.discovery.instanceId,
      storageKey,
      origin: normalizedOrigin,
      name: probe.discovery.name,
      mode: probe.discovery.mode,
      egress: probe.discovery.egress,
      recovery: probe.discovery.recovery,
      minimumClientVersion: probe.discovery.minimumClientVersion,
      identityProviders: probe.discovery.identityProviders,
      endpoints: probe.discovery.endpoints,
      modules: probe.discovery.modules,
      ...(probe.discovery.receiptPk ? { receiptPk: probe.discovery.receiptPk } : {}),
      ...(probe.discovery.receiptVerifyKeys
        ? { receiptVerifyKeys: probe.discovery.receiptVerifyKeys }
        : {}),
      ...(probe.discovery.companyRecoveryKey
        ? { companyRecoveryKey: probe.discovery.companyRecoveryKey }
        : {}),
      certificate: trustRecord,
      policy: probe.discovery.policy ?? null,
      lastPolicyVersion: Math.max(
        existing?.lastPolicyVersion ?? 0,
        probe.discovery.policy?.policyVersion ?? 0,
      ),
      managedLocked: Boolean(
        this.managedPolicy?.lockedInstanceOrigin === normalizedOrigin ||
        this.managedPolicy?.lockedInstanceId === probe.discovery.instanceId,
      ),
      addedAt: existing?.addedAt ?? now,
      lastVerifiedAt: now,
    }

    // Two when one saved server took the address of another.
    const replaced = this.instances.filter(
      (item) => item.id === record.id || item.origin === record.origin,
    )
    const previousActiveId = this.activeInstanceId
    // Another installation or address must never get what signs in to the one before it.
    const outgoing = replaced
      .filter((item) => item.id !== record.id || item.origin !== record.origin)
      .map((item) => ({ item, token: this.tokens.get(item.id) }))
    for (const { item } of outgoing) this.tokens.delete(item.id)
    const index = replaced[0] ? this.instances.indexOf(replaced[0]) : this.instances.length
    this.instances = this.instances
      .filter((item) => !replaced.includes(item))
      .toSpliced(index, 0, record)
    if (input.activate !== false) this.activeInstanceId = record.id
    try {
      await this.persistRegistry()
    } catch (error) {
      // Not saved, so not added either. The probe stays, so that trying again can work.
      this.instances = this.instances.flatMap((item) => (item === record ? replaced : [item]))
      if (this.activeInstanceId === record.id) this.activeInstanceId = previousActiveId
      for (const { item, token } of outgoing) if (token) this.tokens.set(item.id, token)
      throw error
    }
    this.probes.delete(normalizedOrigin)

    for (const { item, token } of outgoing) {
      this.cancelSignIn(item.id)
      if (token?.timer) clearTimeout(token.timer)
      this.accounts.delete(item.id)
    }
    for (const { item, token } of outgoing) {
      if (!token || item.origin === record.origin) continue
      await this.revokeTokenBestEffort(item, token.accessToken, 2_000)
    }
    if (!this.accounts.has(record.id)) {
      this.accounts.set(record.id, emptySession(record.id))
    }
    if (this.activeInstanceId !== previousActiveId) {
      await this.revokeAndExpireInstance(previousActiveId)
    }
    this.options.onPolicyOrInstanceChanged?.()
    this.emit()
    return { ok: true, instance: { ...record }, snapshot: this.snapshot() }
  }

  /**
   * Switches the active space between `'official'` (personal) and a saved company server.
   * Enforces `allowPersonalSpace` and managed locks. Once the switch is saved, revokes the
   * outgoing instance's bearer token on its server and transitions its local session to
   * `'expired'` so stale credentials never linger across instances.
   */
  async switchInstance(targetId: string): Promise<SwitchInstanceResult> {
    const policy = this.effectivePolicy()
    if (targetId === OFFICIAL_INSTANCE_ID) {
      if (!policy.allowPersonalSpace || this.managedPolicy?.disallowPersonalSpace === true) {
        return {
          ok: false,
          code: 'personal-space-disabled',
          reason: policy.blockedReason,
        }
      }
      if (policy.managedLocked && (policy.lockedInstanceOrigin || policy.lockedInstanceId)) {
        return { ok: false, code: 'managed-locked', reason: policy.blockedReason }
      }
      await this.activate(OFFICIAL_INSTANCE_ID)
      return { ok: true, snapshot: this.snapshot() }
    }

    const target = this.instances.find((item) => item.id === targetId)
    if (!target) return { ok: false, code: 'not-found' }

    const nextPolicy = evaluateEffectivePolicy({
      activeInstance: target,
      managedPolicy: this.managedPolicy,
      managedPolicyUnreadable: this.managedPolicyError !== null,
      clientVersion: this.options.clientVersion,
      now: this.now(),
    })
    if (nextPolicy.blockedReason === 'managed-instance-mismatch') {
      return { ok: false, code: 'managed-locked', reason: nextPolicy.blockedReason }
    }

    await this.activate(target.id)
    return { ok: true, snapshot: this.snapshot() }
  }

  /** Makes `instanceId` the active space, or changes nothing when that cannot be saved. */
  private async activate(instanceId: string): Promise<void> {
    const previousActiveId = this.activeInstanceId
    this.activeInstanceId = instanceId
    try {
      await this.persistRegistry()
    } catch (error) {
      if (this.activeInstanceId === instanceId) this.activeInstanceId = previousActiveId
      throw error
    }
    if (previousActiveId !== instanceId) await this.revokeAndExpireInstance(previousActiveId)
    this.options.onPolicyOrInstanceChanged?.()
    this.emit()
  }

  /**
   * Removes a saved company instance, then signs out of it and wipes its isolated account and cache
   * directory. Changes nothing when the removal cannot be saved.
   */
  async removeInstance(instanceId: string): Promise<{ ok: boolean; snapshot: InstancesSnapshot }> {
    const target = this.instances.find((item) => item.id === instanceId)
    if (!target || target.managedLocked) {
      return { ok: false, snapshot: this.snapshot() }
    }

    const index = this.instances.indexOf(target)
    this.instances = this.instances.filter((item) => item !== target)
    const wasActive = this.activeInstanceId === instanceId
    if (wasActive) {
      const canGoPersonal = this.managedPolicy?.disallowPersonalSpace !== true
      this.activeInstanceId = canGoPersonal
        ? OFFICIAL_INSTANCE_ID
        : (this.instances[0]?.id ?? OFFICIAL_INSTANCE_ID)
    }
    const nextActiveId = this.activeInstanceId
    try {
      await this.persistRegistry()
    } catch (error) {
      this.instances = this.instances.toSpliced(index, 0, target)
      if (wasActive && this.activeInstanceId === nextActiveId) this.activeInstanceId = instanceId
      throw error
    }

    this.cancelSignIn(instanceId)
    // Before the request, which can take seconds the user may quit in.
    await removeInstanceStorage(this.options.userDataPath, target.storageKey).catch(() => undefined)
    await this.revokeMemoryTokenBestEffort(target)
    this.clearMemoryToken(instanceId)
    this.accounts.delete(instanceId)
    this.options.onPolicyOrInstanceChanged?.()
    this.emit()
    return { ok: true, snapshot: this.snapshot() }
  }

  private setMemoryToken(instanceId: string, accessToken: string, expiresAt: number): void {
    this.clearMemoryToken(instanceId)
    const remainingMs = Math.max(0, expiresAt - this.now())
    const timer = setTimeout(() => {
      this.handleTokenExpired(instanceId)
    }, remainingMs)
    timer.unref?.()
    this.tokens.set(instanceId, { accessToken, expiresAt, timer })
  }

  private clearMemoryToken(instanceId: string): void {
    const existing = this.tokens.get(instanceId)
    if (!existing) return
    if (existing.timer) clearTimeout(existing.timer)
    this.tokens.delete(instanceId)
  }

  private handleTokenExpired(instanceId: string): void {
    this.clearMemoryToken(instanceId)
    const current = this.accounts.get(instanceId)
    if (!current || current.state !== 'signed-in') return
    this.accounts.set(instanceId, {
      ...current,
      state: 'expired',
      expiresAt: null,
      failure: null,
    })
    this.emit()
  }

  /** Returns the active non-expired in-memory bearer token for `instanceId`, or null. */
  getAccessToken(instanceId: string): string | null {
    const mem = this.tokens.get(instanceId)
    if (!mem) return null
    if (this.now() >= mem.expiresAt) {
      this.handleTokenExpired(instanceId)
      return null
    }
    return mem.accessToken
  }

  private matchesManagedCertificateScope(instance: SavedInstanceRecord): boolean {
    if (!this.managedPolicy) return false
    const { lockedInstanceOrigin, lockedInstanceId } = this.managedPolicy
    if (lockedInstanceOrigin && instance.origin !== lockedInstanceOrigin) return false
    if (lockedInstanceId && instance.id !== lockedInstanceId) return false
    return Boolean(
      lockedInstanceOrigin || lockedInstanceId || this.managedPolicy.lockedCertificateSha256,
    )
  }

  /**
   * Computes the effective TLS trust record for runtime requests, enforcing
   * `managedPolicy.lockedCertificateSha256` even when an instance was saved earlier or with system trust.
   */
  private effectiveTrustFor(instance: SavedInstanceRecord): CertificateTrustRecord | null {
    const lockedSha =
      this.managedPolicy?.lockedCertificateSha256 && this.matchesManagedCertificateScope(instance)
        ? this.managedPolicy.lockedCertificateSha256
        : null
    if (lockedSha) {
      return {
        sha256: lockedSha,
        spkiSha256: instance.certificate?.spkiSha256 ?? '',
        subject: instance.certificate?.subject ?? '',
        issuer: instance.certificate?.issuer ?? '',
        validFrom: instance.certificate?.validFrom ?? '',
        validTo: instance.certificate?.validTo ?? '',
        trustedAt: instance.certificate?.trustedAt ?? this.now(),
        trustedBy: 'managed-policy',
      }
    }
    return instance.certificate
  }

  private instanceFetch(instance: SavedInstanceRecord): InstanceFetch {
    return this.makeFetch(
      instance.origin,
      this.effectiveTrustFor(instance),
      this.options.tlsOptions,
    )
  }

  /**
   * Clears the outgoing instance's in-memory token, transitions its UI state to `'expired'`,
   * and best-effort revokes the token on the server so no live bearer credential lingers.
   */
  private async revokeAndExpireInstance(instanceId: string): Promise<void> {
    if (instanceId === OFFICIAL_INSTANCE_ID) return
    const prevInstance = this.instances.find((item) => item.id === instanceId) ?? null
    const mem = this.tokens.get(instanceId)
    this.clearMemoryToken(instanceId)
    const current = this.accounts.get(instanceId)
    if (current && current.state === 'signed-in') {
      this.accounts.set(instanceId, {
        ...current,
        state: 'expired',
        expiresAt: null,
      })
    }
    if (prevInstance && mem) {
      await this.revokeTokenBestEffort(prevInstance, mem.accessToken, 2_000)
    }
  }

  private setSessionFailure(
    instanceId: string,
    failure: InstanceSignInFailure,
    extra?: {
      state?: InstanceAccountSession['state']
      minimumClientVersion?: string | null
      changedCertificate?: CertificateSummary | null
    },
  ): void {
    const prev = this.accounts.get(instanceId)
    this.accounts.set(instanceId, {
      instanceId,
      state: extra?.state ?? (prev?.account ? 'expired' : 'signed-out'),
      account: prev?.account ?? null,
      expiresAt: null,
      failure,
      ...(extra?.minimumClientVersion !== undefined
        ? { minimumClientVersion: extra.minimumClientVersion }
        : {}),
      ...(extra?.changedCertificate !== undefined
        ? { changedCertificate: extra.changedCertificate }
        : {}),
    })
    this.emit()
  }

  /**
   * Executes the C1 self-hosted OIDC PKCE sign-in flow for `instanceId`:
   * system browser -> loopback callback -> 60s token exchange -> GET /api/v1/me verification.
   */
  async signIn(instanceId: string): Promise<InstancesSnapshot> {
    const instance = this.instances.find((item) => item.id === instanceId)
    if (!instance) return this.snapshot()

    const policy = evaluateEffectivePolicy({
      activeInstance: instance,
      managedPolicy: this.managedPolicy,
      managedPolicyUnreadable: this.managedPolicyError !== null,
      clientVersion: this.options.clientVersion,
      now: this.now(),
    })
    if (policy.blockedReason === 'client-version-too-old') {
      this.setSessionFailure(instanceId, 'upgrade-required', {
        minimumClientVersion: policy.requiredMinimumVersion ?? policy.minimumClientVersion,
      })
      return this.snapshot()
    }
    if (policy.blockedReason !== null) {
      this.setSessionFailure(instanceId, 'policy-blocked')
      return this.snapshot()
    }

    const oidc = instance.identityProviders.find(
      (p): p is { type: 'oidc'; issuer: string; start: string } => p.type === 'oidc',
    )
    if (!oidc) {
      this.setSessionFailure(instanceId, 'service')
      return this.snapshot()
    }

    // Cancel any previous in-flight sign-in for this instance.
    this.cancelSignIn(instanceId)

    const pkce = newPkce()
    const state = newState()
    let loopback: Loopback
    try {
      loopback = await listenLoopback({
        state,
        timeoutMs: this.options.signInTimeoutMs ?? SIGN_IN_TIMEOUT_MS,
      })
    } catch (error) {
      this.options.log.warn(`Could not start loopback for instance sign-in: ${String(error)}`)
      this.setSessionFailure(instanceId, 'local')
      return this.snapshot()
    }

    const startUrl = buildInstanceOidcStartUrl({
      origin: instance.origin,
      startPath: oidc.start,
      clientId: DESKTOP_CLIENT_ID,
      clientVersion: this.options.clientVersion,
      redirectUri: loopback.redirectUri,
      codeChallenge: pkce.challenge,
      state,
    })

    const pending: PendingOidcSignIn = { instanceId, loopback, cancelled: false }
    this.pendingSignIns.set(instanceId, pending)
    this.accounts.set(instanceId, {
      ...(this.accounts.get(instanceId) ?? emptySession(instanceId)),
      state: 'signing-in',
      failure: null,
      changedCertificate: null,
      // Do not broadcast signInUrl across windows while browser launch succeeds; only expose
      // it for manual copy if openBrowser() fails locally.
      signInUrl: null,
      signInStartedAt: this.now(),
    })
    this.emit()

    try {
      await this.options.openBrowser(startUrl)
    } catch (error) {
      this.options.log.warn(`Could not open browser for instance sign-in: ${String(error)}`)
      // Keep the loopback open briefly if user copies the URL manually; expose signInUrl on failure.
      const prev = this.accounts.get(instanceId)
      this.accounts.set(instanceId, {
        ...(prev ?? emptySession(instanceId)),
        state: prev?.account ? 'expired' : 'signed-out',
        failure: 'local',
        signInUrl: startUrl,
        signInStartedAt: null,
      })
      this.emit()
      void this.finishOidcSignIn(instance, pending, pkce.verifier, loopback)
      return this.snapshot()
    }

    void this.finishOidcSignIn(instance, pending, pkce.verifier, loopback)
    return this.snapshot()
  }

  private async finishOidcSignIn(
    instance: SavedInstanceRecord,
    pending: PendingOidcSignIn,
    verifier: string,
    loopback: Loopback,
  ): Promise<void> {
    try {
      const callback = await loopback.result
      if (pending.cancelled || this.stopped) return
      if (callback.kind === 'closed') {
        this.setSessionFailure(instance.id, 'cancelled')
        return
      }
      if (callback.kind === 'timeout') {
        this.setSessionFailure(instance.id, 'timeout')
        return
      }
      if (callback.kind === 'denied') {
        loopback.answer({ status: 200, text: this.options.failureText() })
        this.setSessionFailure(instance.id, 'cancelled')
        return
      }
      if (callback.kind === 'error') {
        loopback.answer({ status: 400, text: this.options.failureText() })
        const failure: InstanceSignInFailure =
          callback.error === 'account_disabled'
            ? 'disabled'
            : callback.error === 'upgrade_required'
              ? 'upgrade-required'
              : 'service'
        this.setSessionFailure(instance.id, failure, {
          state: failure === 'disabled' ? 'disabled' : 'signed-out',
        })
        return
      }

      const fetcher = this.instanceFetch(instance)
      const tokenUrl = `${instance.origin}${instance.endpoints.token}`
      let tokenResponse: Response
      try {
        tokenResponse = await fetcher(tokenUrl, {
          method: 'POST',
          headers: { accept: 'application/json' },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: DESKTOP_CLIENT_ID,
            redirect_uri: loopback.redirectUri,
            code: callback.code,
            code_verifier: verifier,
          }),
          signal: AbortSignal.timeout(CODE_EXCHANGE_TIMEOUT_MS),
        })
      } catch (error) {
        loopback.answer({ status: 502, text: this.options.failureText() })
        if (error instanceof InstanceCertificateChangedError) {
          this.setSessionFailure(instance.id, 'certificate-changed', {
            changedCertificate: error.certificate,
          })
          return
        }
        this.setSessionFailure(instance.id, 'network')
        return
      }

      const tokenBody = await readJsonSafe(tokenResponse)
      if (tokenResponse.status === 426) {
        loopback.answer({ status: 426, text: this.options.failureText() })
        const minVer =
          typeof tokenBody?.minimumClientVersion === 'string'
            ? tokenBody.minimumClientVersion
            : instance.minimumClientVersion
        this.setSessionFailure(instance.id, 'upgrade-required', { minimumClientVersion: minVer })
        return
      }
      if (tokenResponse.status === 403 && tokenBody?.error === 'account_disabled') {
        loopback.answer({ status: 403, text: this.options.failureText() })
        this.setSessionFailure(instance.id, 'disabled', { state: 'disabled' })
        return
      }
      if (!tokenResponse.ok || !tokenBody) {
        loopback.answer({ status: 400, text: this.options.failureText() })
        this.setSessionFailure(instance.id, 'service')
        return
      }

      const accessToken = typeof tokenBody.access_token === 'string' ? tokenBody.access_token : ''
      const expiresInRaw = typeof tokenBody.expires_in === 'number' ? tokenBody.expires_in : 0
      if (!accessToken || !Number.isFinite(expiresInRaw) || expiresInRaw <= 0) {
        loopback.answer({ status: 502, text: this.options.failureText() })
        this.setSessionFailure(instance.id, 'service')
        return
      }
      // Enforce C1 15-minute hard cap on self-hosted tokens regardless of larger server value.
      const boundedExpiresInSec = Math.min(expiresInRaw, MAX_SELF_HOSTED_LIFETIME_SEC)
      const expiresAt = this.now() + boundedExpiresInSec * 1000

      // Immediately verify identity and installation UUID via GET /api/v1/me.
      const meUrl = `${instance.origin}${instance.endpoints.me}`
      let meResponse: Response
      try {
        meResponse = await fetcher(meUrl, {
          method: 'GET',
          headers: {
            accept: 'application/json',
            authorization: `Bearer ${accessToken}`,
          },
          signal: AbortSignal.timeout(CODE_EXCHANGE_TIMEOUT_MS),
        })
      } catch (error) {
        loopback.answer({ status: 502, text: this.options.failureText() })
        if (error instanceof InstanceCertificateChangedError) {
          this.setSessionFailure(instance.id, 'certificate-changed', {
            changedCertificate: error.certificate,
          })
          return
        }
        this.setSessionFailure(instance.id, 'network')
        return
      }

      const meBody = await readJsonSafe(meResponse)
      if (meResponse.status === 403 && meBody?.error === 'account_disabled') {
        loopback.answer({ status: 403, text: this.options.failureText() })
        this.setSessionFailure(instance.id, 'disabled', { state: 'disabled' })
        return
      }
      if (!meResponse.ok || !meBody) {
        loopback.answer({ status: 502, text: this.options.failureText() })
        this.setSessionFailure(instance.id, 'service')
        return
      }

      // Cross-installation confusion check: returned instanceId must match the bound installation.
      const returnedInstanceId = typeof meBody.instanceId === 'string' ? meBody.instanceId : null
      if (returnedInstanceId !== instance.id) {
        loopback.answer({ status: 400, text: this.options.failureText() })
        this.setSessionFailure(instance.id, 'instance-mismatch')
        return
      }

      const accountObj = isRecord(meBody.account) ? meBody.account : null
      const accountId = typeof accountObj?.id === 'string' ? accountObj.id : ''
      if (!accountId) {
        loopback.answer({ status: 502, text: this.options.failureText() })
        this.setSessionFailure(instance.id, 'service')
        return
      }

      const instanceAdmin = accountObj?.instanceAdmin === true
      const rawName = typeof accountObj?.name === 'string' ? accountObj.name.trim() : ''
      // Self-hosted placeholder emails (.invalid) are never surfaced in UI.
      const rawEmail = typeof accountObj?.email === 'string' ? accountObj.email.trim() : ''
      const safeEmail = rawEmail && !rawEmail.toLowerCase().endsWith('.invalid') ? rawEmail : null

      this.setMemoryToken(instance.id, accessToken, expiresAt)
      await writeInstanceAccountMeta(this.options.userDataPath, instance.storageKey, {
        version: 1,
        instanceId: instance.id,
        origin: instance.origin,
        accountId,
        instanceAdmin,
        name: rawName || null,
        email: safeEmail,
        signedInAt: this.now(),
      })

      this.accounts.set(instance.id, {
        instanceId: instance.id,
        state: 'signed-in',
        account: {
          id: accountId,
          instanceAdmin,
          name: rawName || null,
          email: safeEmail,
          avatar: null,
        },
        expiresAt,
        failure: null,
        changedCertificate: null,
        signInUrl: null,
        signInStartedAt: null,
        lastConnectedAt: this.now(),
      })

      loopback.answer({
        status: 200,
        text: 'Signed in. You can close this tab and return to Yuyu Code.',
      })
      this.options.bringToFront()
      this.emit()
    } finally {
      if (this.pendingSignIns.get(instance.id) === pending) {
        this.pendingSignIns.delete(instance.id)
      }
    }
  }

  cancelSignIn(instanceId: string): InstancesSnapshot {
    const pending = this.pendingSignIns.get(instanceId)
    if (pending) {
      pending.cancelled = true
      this.pendingSignIns.delete(instanceId)
      pending.loopback.close()
      const prev = this.accounts.get(instanceId)
      if (prev?.state === 'signing-in' || prev?.failure === 'local') {
        this.accounts.set(instanceId, {
          ...prev,
          state: prev.account ? 'expired' : 'signed-out',
          failure: null,
          signInUrl: null,
          signInStartedAt: null,
        })
        this.emit()
      }
    }
    return this.snapshot()
  }

  private async revokeTokenBestEffort(
    instance: SavedInstanceRecord,
    token: string,
    timeoutMs = 5_000,
  ): Promise<void> {
    try {
      const fetcher = this.instanceFetch(instance)
      await fetcher(`${instance.origin}${instance.endpoints.revoke}`, {
        method: 'POST',
        body: new URLSearchParams({
          client_id: DESKTOP_CLIENT_ID,
          token,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch {
      // Sign-out / switch always clears local state even when offline.
    }
  }

  private async revokeMemoryTokenBestEffort(instance: SavedInstanceRecord): Promise<void> {
    const mem = this.tokens.get(instance.id)
    if (!mem) return
    await this.revokeTokenBestEffort(instance, mem.accessToken)
  }

  /** Signs out of `instanceId`: revokes token, wipes in-memory token, account file, and cache. */
  async signOut(instanceId: string): Promise<InstancesSnapshot> {
    const instance = this.instances.find((item) => item.id === instanceId)
    if (!instance) return this.snapshot()

    this.cancelSignIn(instanceId)
    await this.revokeMemoryTokenBestEffort(instance)
    this.clearMemoryToken(instanceId)
    await Promise.all([
      removeInstanceAccountMeta(this.options.userDataPath, instance.storageKey).catch(
        () => undefined,
      ),
      clearInstanceCache(this.options.userDataPath, instance.storageKey).catch(() => undefined),
    ])
    this.accounts.set(instanceId, emptySession(instanceId))
    this.emit()
    return this.snapshot()
  }

  /** Re-validates the active session against `GET /api/v1/me` (detects disablement or expiry). */
  async checkSession(instanceId: string): Promise<InstancesSnapshot> {
    const instance = this.instances.find((item) => item.id === instanceId)
    if (!instance) return this.snapshot()
    const token = this.getAccessToken(instanceId)
    if (!token) {
      const current = this.accounts.get(instanceId)
      if (current && current.state === 'signed-in') {
        this.accounts.set(instanceId, {
          ...current,
          state: 'expired',
          expiresAt: null,
        })
        this.emit()
      }
      return this.snapshot()
    }

    try {
      const res = await this.instanceFetch(instance)(`${instance.origin}${instance.endpoints.me}`, {
        method: 'GET',
        headers: { accept: 'application/json', authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10_000),
      })
      if (res.status === 401) {
        this.handleTokenExpired(instanceId)
        return this.snapshot()
      }
      const body = await readJsonSafe(res)
      if (res.status === 403 || body?.error === 'account_disabled') {
        this.clearMemoryToken(instanceId)
        this.setSessionFailure(instanceId, 'disabled', { state: 'disabled' })
        return this.snapshot()
      }
      if (res.ok && body && body.instanceId !== instance.id) {
        this.clearMemoryToken(instanceId)
        this.setSessionFailure(instanceId, 'instance-mismatch')
      }
    } catch (error) {
      if (error instanceof InstanceCertificateChangedError) {
        this.clearMemoryToken(instanceId)
        this.setSessionFailure(instanceId, 'certificate-changed', {
          changedCertificate: error.certificate,
        })
      }
    }
    return this.snapshot()
  }

  private async resolveInviteTarget(rawLink: string): Promise<
    | {
        ok: true
        token: string
        origin: string
        instanceId: string
        instanceName: string
        egress: 'hosted' | 'internal'
        retentionDays: { tasks: number; audit: number } | null
        fetcher: InstanceFetch
        bearer: string
      }
    | {
        ok: false
        code: InviteActionErrorCode
        origin?: string
        instanceId?: string
        instanceName?: string
        minimumClientVersion?: string | null
      }
  > {
    const parsed = parseTeamInviteLink(rawLink, this.options.originOptions)
    if (!parsed) return { ok: false, code: 'invalid-link' }
    // Register fragment token with the log redactor before any further processing.
    this.options.registerSecret?.(parsed.token)
    this.options.log.info(`Processing team invite for ${redactTeamInviteUrl(rawLink)}`)

    const normalizedOfficial = normalizeInstanceOrigin(
      this.options.officialAccountOrigin,
      this.options.originOptions,
    )

    // Official hosted instance path.
    if (normalizedOfficial && parsed.origin === normalizedOfficial) {
      const policy = this.effectivePolicy()
      if (!policy.allowPersonalSpace || !policy.allowPublicEgress) {
        return { ok: false, code: 'policy-blocked', origin: parsed.origin }
      }
      const bearer = (await this.options.officialAccessToken?.().catch(() => null)) ?? null
      if (!bearer) {
        return {
          ok: false,
          code: 'needs-sign-in',
          origin: parsed.origin,
          instanceId: OFFICIAL_INSTANCE_ID,
          instanceName: 'Yuyu Code',
        }
      }
      if (!this.options.officialFetch) {
        return { ok: false, code: 'service', origin: parsed.origin }
      }
      return {
        ok: true,
        token: parsed.token,
        origin: parsed.origin,
        instanceId: OFFICIAL_INSTANCE_ID,
        instanceName: 'Yuyu Code',
        egress: 'hosted',
        retentionDays: { tasks: 90, audit: 365 },
        fetcher: this.options.officialFetch,
        bearer,
      }
    }

    // Saved company instance path.
    const instance = this.instances.find((item) => item.origin === parsed.origin)
    if (!instance) {
      return { ok: false, code: 'needs-server', origin: parsed.origin }
    }

    const policy = evaluateEffectivePolicy({
      activeInstance: instance,
      managedPolicy: this.managedPolicy,
      managedPolicyUnreadable: this.managedPolicyError !== null,
      clientVersion: this.options.clientVersion,
      now: this.now(),
    })
    if (policy.blockedReason === 'client-version-too-old') {
      return {
        ok: false,
        code: 'upgrade-required',
        origin: instance.origin,
        instanceId: instance.id,
        instanceName: instance.name,
        minimumClientVersion: policy.requiredMinimumVersion,
      }
    }
    if (policy.blockedReason !== null) {
      return { ok: false, code: 'policy-blocked', origin: instance.origin, instanceId: instance.id }
    }

    const bearer = this.getAccessToken(instance.id)
    if (!bearer) {
      return {
        ok: false,
        code: 'needs-sign-in',
        origin: instance.origin,
        instanceId: instance.id,
        instanceName: instance.name,
      }
    }

    return {
      ok: true,
      token: parsed.token,
      origin: instance.origin,
      instanceId: instance.id,
      instanceName: instance.name,
      egress: instance.egress,
      retentionDays: policy.retentionDays,
      fetcher: this.instanceFetch(instance),
      bearer,
    }
  }

  private mapInviteHttpError(
    status: number,
    body: Record<string, unknown> | null,
    instanceId: string,
    instanceName: string,
    origin: string,
  ): {
    ok: false
    code: InviteActionErrorCode
    origin: string
    instanceId: string
    instanceName: string
  } {
    const errCode = typeof body?.error === 'string' ? body.error : ''
    if (status === 401) {
      if (instanceId !== OFFICIAL_INSTANCE_ID) this.handleTokenExpired(instanceId)
      return { ok: false, code: 'needs-sign-in', origin, instanceId, instanceName }
    }
    if (status === 426) {
      return { ok: false, code: 'upgrade-required', origin, instanceId, instanceName }
    }
    if (errCode === 'account_disabled') {
      if (instanceId !== OFFICIAL_INSTANCE_ID) {
        this.clearMemoryToken(instanceId)
        this.setSessionFailure(instanceId, 'disabled', { state: 'disabled' })
      }
      return { ok: false, code: 'disabled', origin, instanceId, instanceName }
    }
    if (errCode === 'expired' || status === 410) {
      return { ok: false, code: 'expired', origin, instanceId, instanceName }
    }
    if (errCode === 'revoked') {
      return { ok: false, code: 'revoked', origin, instanceId, instanceName }
    }
    if (errCode === 'already_claimed' || errCode === 'used') {
      return { ok: false, code: 'used', origin, instanceId, instanceName }
    }
    if (status === 409) {
      return { ok: false, code: 'already-member', origin, instanceId, instanceName }
    }
    if (status === 403) {
      return { ok: false, code: 'forbidden', origin, instanceId, instanceName }
    }
    if (status === 404) {
      return { ok: false, code: 'expired', origin, instanceId, instanceName }
    }
    return { ok: false, code: 'service', origin, instanceId, instanceName }
  }

  /** Previews a single-use team invite via POST `/api/v1/team-invites/preview` (JSON token only). */
  async previewInvite(rawLink: string): Promise<InvitePreviewResult> {
    const resolved = await this.resolveInviteTarget(rawLink)
    if (!resolved.ok) return resolved

    let response: Response
    try {
      response = await resolved.fetcher(`${resolved.origin}/api/v1/team-invites/preview`, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          authorization: `Bearer ${resolved.bearer}`,
        },
        body: JSON.stringify({ token: resolved.token }),
        signal: AbortSignal.timeout(12_000),
      })
    } catch (error) {
      if (error instanceof InstanceCertificateChangedError) {
        return {
          ok: false,
          code: 'certificate-changed',
          origin: resolved.origin,
          instanceId: resolved.instanceId,
          instanceName: resolved.instanceName,
          changedCertificate: error.certificate,
        }
      }
      return {
        ok: false,
        code: 'network',
        origin: resolved.origin,
        instanceId: resolved.instanceId,
        instanceName: resolved.instanceName,
      }
    }

    const body = await readJsonSafe(response)
    if (!response.ok || !body) {
      return this.mapInviteHttpError(
        response.status,
        body,
        resolved.instanceId,
        resolved.instanceName,
        resolved.origin,
      )
    }

    const teamId = typeof body.teamId === 'string' ? body.teamId : ''
    const teamName = typeof body.teamName === 'string' ? body.teamName : ''
    const inviterId = typeof body.inviterId === 'string' ? body.inviterId : ''
    const expiresAt = typeof body.expiresAt === 'string' ? body.expiresAt : ''
    const recoveryRaw = body.recovery
    const recovery: TeamInvitePreview['recovery'] =
      recoveryRaw === 'company' ? 'company' : recoveryRaw === 'members-only' ? 'members-only' : null

    if (!teamId || !teamName || !expiresAt) {
      return {
        ok: false,
        code: 'service',
        origin: resolved.origin,
        instanceId: resolved.instanceId,
        instanceName: resolved.instanceName,
      }
    }

    return {
      ok: true,
      preview: {
        origin: resolved.origin,
        instanceId: resolved.instanceId,
        instanceName: resolved.instanceName,
        egress: resolved.egress,
        teamId,
        teamName,
        inviterId,
        inviterName:
          typeof body.inviterName === 'string' && body.inviterName ? body.inviterName : null,
        projectId: typeof body.projectId === 'string' && body.projectId ? body.projectId : null,
        projectCode:
          typeof body.projectCode === 'string' && body.projectCode ? body.projectCode : null,
        projectName:
          typeof body.projectName === 'string' && body.projectName ? body.projectName : null,
        recovery,
        expiresAt,
        retentionDays: resolved.retentionDays,
      },
    }
  }

  /** Claims a single-use team invite via POST `/api/v1/team-invites/claim`. */
  async claimInvite(rawLink: string): Promise<InviteClaimResult> {
    const resolved = await this.resolveInviteTarget(rawLink)
    if (!resolved.ok) return resolved

    let response: Response
    try {
      response = await resolved.fetcher(`${resolved.origin}/api/v1/team-invites/claim`, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          authorization: `Bearer ${resolved.bearer}`,
        },
        body: JSON.stringify({ token: resolved.token }),
        signal: AbortSignal.timeout(12_000),
      })
    } catch (error) {
      if (error instanceof InstanceCertificateChangedError) {
        return {
          ok: false,
          code: 'certificate-changed',
          origin: resolved.origin,
          instanceId: resolved.instanceId,
          instanceName: resolved.instanceName,
        }
      }
      return {
        ok: false,
        code: 'network',
        origin: resolved.origin,
        instanceId: resolved.instanceId,
      }
    }

    const body = await readJsonSafe(response)
    if (!response.ok || !body) {
      return this.mapInviteHttpError(
        response.status,
        body,
        resolved.instanceId,
        resolved.instanceName,
        resolved.origin,
      )
    }

    const status = body.status === 'active' || body.status === 'pending' ? body.status : null
    const teamId = typeof body.teamId === 'string' ? body.teamId : ''
    if (!status || !teamId) {
      return {
        ok: false,
        code: 'service',
        origin: resolved.origin,
        instanceId: resolved.instanceId,
      }
    }

    return { ok: true, status, teamId, instanceId: resolved.instanceId }
  }

  /** Declines a single-use team invite via POST `/api/v1/team-invites/decline`. */
  async declineInvite(rawLink: string): Promise<InviteDeclineResult> {
    const resolved = await this.resolveInviteTarget(rawLink)
    if (!resolved.ok) return { ok: false, code: resolved.code }

    let response: Response
    try {
      response = await resolved.fetcher(`${resolved.origin}/api/v1/team-invites/decline`, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          authorization: `Bearer ${resolved.bearer}`,
        },
        body: JSON.stringify({ token: resolved.token }),
        signal: AbortSignal.timeout(12_000),
      })
    } catch (error) {
      if (error instanceof InstanceCertificateChangedError) {
        return { ok: false, code: 'certificate-changed' }
      }
      return { ok: false, code: 'network' }
    }

    if (!response.ok) {
      const body = await readJsonSafe(response)
      return {
        ok: false,
        code: this.mapInviteHttpError(
          response.status,
          body,
          resolved.instanceId,
          resolved.instanceName,
          resolved.origin,
        ).code,
      }
    }
    return { ok: true }
  }

  /** Every account that may have teams saved here, its sign-in still good or not. Asks nobody. */
  teamAccounts(): TeamAccount[] {
    const accounts: TeamAccount[] = []
    const official = this.options.officialAccount?.() ?? null
    const officialOrigin = normalizeInstanceOrigin(
      this.options.officialAccountOrigin,
      this.options.originOptions,
    )
    if (official && officialOrigin && this.allowsPersonalSpace()) {
      accounts.push({
        instanceId: OFFICIAL_INSTANCE_ID,
        storageKey: OFFICIAL_INSTANCE_ID,
        origin: officialOrigin,
        name: this.officialDiscovery?.name ?? PRODUCT_NAME,
        mode: 'hosted',
        accountId: official.id,
        access: this.allowsOfficialCloud() ? 'open' : 'closed',
      })
    }
    for (const { id, storageKey, origin, name, mode } of this.instances) {
      const session = this.accounts.get(id)
      if (!session?.account) continue
      const signedIn = session.state === 'signed-in' && this.getAccessToken(id) !== null
      accounts.push({
        instanceId: id,
        storageKey,
        origin,
        name,
        mode,
        accountId: session.account.id,
        access: signedIn ? 'open' : 'signed-out',
      })
    }
    return accounts
  }

  /** What a server says of itself now. Null when it did not answer. */
  private async readDiscovery(
    origin: string,
    fetcher: InstanceFetch,
  ): Promise<InstanceDiscoveryDocument | null> {
    try {
      const res = await fetcher(`${origin}/api/v1/instance`, {
        method: 'GET',
        headers: { accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) return null
      const body = await readJsonSafe(res)
      const parsed = parseInstanceDiscovery(body, origin, this.options.originOptions)
      return parsed.ok ? parsed.document : null
    } catch {
      return null
    }
  }

  /**
   * Asks a server which keys it names for its receipts now, since it may change them as planned.
   * Those known here are from when it was added. Nothing else it says is taken over. Null when it
   * did not answer, or another server did.
   */
  async readReceiptKeys(instanceId: string): Promise<TeamReceiptKeys | null> {
    const transport = await this.resolveTeamTransport(instanceId)
    if (!transport) return null
    const { origin, fetcher, instanceUuid, mode } = transport
    const named = await this.readDiscovery(origin, fetcher)
    if (!named || named.instanceId !== instanceUuid || named.mode !== mode) return null
    const { receiptPk, receiptVerifyKeys } = named
    if (instanceId === OFFICIAL_INSTANCE_ID) {
      this.officialDiscovery = named
    } else {
      const saved = this.instances.find((item) => item.id === instanceId && item.origin === origin)
      if (saved) Object.assign(saved, { receiptPk, receiptVerifyKeys })
    }
    return { receiptPk, receiptVerifyKeys }
  }

  /** Resolves an authenticated transport context for `TeamManager` against `instanceId`. */
  async resolveTeamTransport(instanceId: string): Promise<TeamTransportContext | null> {
    if (instanceId === OFFICIAL_INSTANCE_ID) {
      if (!this.allowsOfficialCloud()) return null
      const account = this.options.officialAccount?.() ?? null
      const fetcher = this.options.officialFetch
      if (!account || !fetcher) return null
      const bearer = (await this.options.officialAccessToken?.().catch(() => null)) ?? null
      if (!bearer) return null
      const origin = normalizeInstanceOrigin(
        this.options.officialAccountOrigin,
        this.options.originOptions,
      )
      if (!origin) return null
      this.officialDiscovery ??= await this.readDiscovery(origin, fetcher)
      const disc = this.officialDiscovery
      if (!disc) return null
      const policy = this.effectivePolicy()
      return {
        instanceId: OFFICIAL_INSTANCE_ID,
        instanceUuid: disc.instanceId,
        storageKey: OFFICIAL_INSTANCE_ID,
        origin,
        name: disc.name,
        mode: disc.mode,
        egress: disc.egress,
        recovery: disc.recovery,
        ...(disc.receiptPk ? { receiptPk: disc.receiptPk } : {}),
        ...(disc.receiptVerifyKeys ? { receiptVerifyKeys: disc.receiptVerifyKeys } : {}),
        ...(disc.companyRecoveryKey ? { companyRecoveryKey: disc.companyRecoveryKey } : {}),
        ...(policy.allowedGitHosts ? { allowedGitHosts: policy.allowedGitHosts } : {}),
        ...(policy.allowedModelEndpoints
          ? { allowedModelEndpoints: policy.allowedModelEndpoints }
          : {}),
        accountId: account.id,
        accountName: account.name,
        instanceAdmin: false,
        bearer,
        fetcher,
      }
    }

    const instance = this.instances.find((item) => item.id === instanceId)
    if (!instance) return null
    const policy = evaluateEffectivePolicy({
      activeInstance: instance,
      managedPolicy: this.managedPolicy,
      managedPolicyUnreadable: this.managedPolicyError !== null,
      clientVersion: this.options.clientVersion,
      now: this.now(),
    })
    if (policy.blockedReason !== null) return null
    const session = this.accounts.get(instance.id)
    const bearer = this.getAccessToken(instance.id)
    if (!session?.account || !bearer) return null
    return {
      instanceId: instance.id,
      instanceUuid: instance.id,
      storageKey: instance.storageKey,
      origin: instance.origin,
      name: instance.name,
      mode: instance.mode,
      egress: instance.egress,
      recovery: instance.recovery,
      ...(instance.receiptPk ? { receiptPk: instance.receiptPk } : {}),
      ...(instance.receiptVerifyKeys ? { receiptVerifyKeys: instance.receiptVerifyKeys } : {}),
      ...(instance.companyRecoveryKey ? { companyRecoveryKey: instance.companyRecoveryKey } : {}),
      ...(policy.allowedGitHosts ? { allowedGitHosts: policy.allowedGitHosts } : {}),
      ...(policy.allowedModelEndpoints
        ? { allowedModelEndpoints: policy.allowedModelEndpoints }
        : {}),
      accountId: session.account.id,
      accountName: session.account.name,
      instanceAdmin: session.account.instanceAdmin,
      bearer,
      fetcher: this.instanceFetch(instance),
    }
  }

  stop(): void {
    this.stopped = true
    for (const pending of this.pendingSignIns.values()) {
      pending.cancelled = true
      pending.loopback.close()
    }
    this.pendingSignIns.clear()
    for (const mem of this.tokens.values()) {
      if (mem.timer) clearTimeout(mem.timer)
    }
    this.tokens.clear()
  }
}

export {
  InstanceCertificateChangedError,
  InstanceCertificateInvalidError,
  InstanceRedirectRefusedError,
}
