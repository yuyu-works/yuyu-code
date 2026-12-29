// Main-process manager for server instances, per-instance certificate trust, C1 OIDC sign-in,
// C2 team invite preview/claim/decline, policy enforcement, and egress isolation.

import { isDeepStrictEqual } from 'node:util'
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
  type FailedSignIn,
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
  type StartSignInResult,
  type SwitchInstanceResult,
  type TeamInvitePreview,
  type TrustServerInput,
  type TrustServerResult,
} from '@shared/instances'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text'
import { isYuyuServiceUrl } from '@shared/yuyu-hosts'
import { listenLoopback, type Loopback } from '../account/loopback'
import { newPkce, newState } from '../account/service'
import { UnreadFileError } from '../json-file'
import { describeError, type Logger } from '../log'
import type { IdentityCipher } from '../remote-identity'
import type { TeamAccount, TeamReceiptKeys, TeamTransportContext } from '../teams/manager'
import { forgetUnread, noteUnread } from '../unread-files'
import { ServerCleanup } from './cleanup'
import { InstanceDiscovery } from './discovery'
import { RelayPolicy } from './relay-policy'
import { newSessionSeed, sessionPublicKey } from './session-proof'
import {
  errorOf,
  readJson,
  readRenewalAnswer,
  SessionRenewal,
  TOKEN_TIMEOUT_MS,
  type RenewalTrouble,
  type TokenAnswer,
} from './session-renewal'
import { SessionStore, type StoredSession } from './session-store'
import {
  clearInstanceCache,
  loadManagedPolicy,
  readInstanceAccountMeta,
  readInstanceRegistry,
  registryFilePath,
  removeInstanceAccountMeta,
  savedServer,
  writeInstanceAccountMeta,
  writeInstanceRegistry,
  type InstanceRegistryFile,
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

/** Local loopback sign-in window. */
const SIGN_IN_TIMEOUT_MS = 10 * 60_000
/** How long a sign-in waits for the server to say whether it renews sign-ins. */
const SERVER_INFO_TIMEOUT_MS = 15_000
/** How long a check of the session, which a page waits for, gives a renewal. */
const CHECK_RENEWAL_MS = 10_000
/** Running tasks move to a new sign-in within 20 seconds. The one before it ends after that. */
const REPLACED_SIGN_IN_MS = 30_000
/** How long quitting waits for a renewal to be saved and for servers to hear of a sign-out. */
const FLUSH_MS = 3_000
/** Cached probe results expire after 10 minutes to prevent stale certificate trust commits. */
const PROBE_TTL_MS = 10 * 60_000

interface CachedProbe {
  order: number
  origin: string
  certificate: CertificateSummary | null
  discovery: InstanceDiscoveryDocument
  probedAt: number
}

interface MemoryToken {
  accessToken: string
  expiresAt: number
  /** The same moment by a clock that a change of the system's time leaves alone. */
  expiresAtTick: number
  timer: ReturnType<typeof setTimeout> | null
}

interface PendingOidcSignIn {
  instanceId: string
  /** A successful removal cancels this sign-in. A failed write lets it finish. */
  removal?: Promise<void>
  /** Null until it listens. */
  loopback: Loopback | null
  /** Aborted by Cancel, and by whatever else ends the sign-in before it is done. */
  cancel: AbortController
}

/** Details that go with a failure. */
interface FailureDetails {
  state?: InstanceAccountSession['state']
  minimumClientVersion?: string | null
  changedCertificate?: CertificateSummary | null
}

interface SignInFailed extends FailureDetails {
  failure: InstanceSignInFailure
}

/** What a server says of itself right before a sign-in. */
interface ServerInfo {
  /** Whether it renews sign-ins. */
  renews: boolean
  minimumClientVersion: string
}

/** What the sign-in page sends back instead of a code. */
const CALLBACK_FAILURES = new Map<string, InstanceSignInFailure>([
  ['account_disabled', 'disabled'],
  ['client_upgrade_required', 'upgrade-required'],
  ['group_not_allowed', 'not-provisioned'],
  ['provider_failed', 'provider-failed'],
  ['upgrade_required', 'upgrade-required'],
])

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
  /** Encrypts the sign-ins that are kept. Without one, each lasts 15 minutes. */
  cipher?: IdentityCipher
  /** How this computer is called in the list of a company account's devices. */
  deviceInfo?: () => Promise<{ name: string; os: string; arch: string; version: string | null }>
  invalidateTeamInstance?: (key: string) => Promise<void> | undefined
  changed: (snapshot: InstancesSnapshot) => void
  /** A new sign-in failed in the browser, and the one from before still holds. */
  signInFailed?: (failed: FailedSignIn) => void
  /** Called whenever active instance or effective policy changes so main can refresh guards. */
  onPolicyOrInstanceChanged?: () => void
  /** Changes to the signed-in company's relay grant, including its expiry. */
  onRelayPolicyChanged?: () => void
  log: Logger
  now?: () => number
  /** Milliseconds of a clock the user cannot set. */
  monotonic?: () => number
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

/** Resolves with `work`, or once `ms` have passed. The work itself goes on. */
async function within(ms: number, work: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms)
  })
  await Promise.race([work, late]).finally(() => clearTimeout(timer))
}

/** Rejects with the signal's reason once it aborts. The work itself goes on. */
async function orAborted<T>(work: Promise<T>, signal: AbortSignal | null | undefined): Promise<T> {
  if (!signal) return work
  signal.throwIfAborted()
  let stop: (() => void) | undefined
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason as Error)
    signal.addEventListener('abort', stop, { once: true })
  })
  return Promise.race([work, aborted]).finally(() => signal.removeEventListener('abort', stop!))
}

function emptySession(
  instanceId: string,
  state: InstanceAccountSession['state'] = 'signed-out',
  failure: InstanceSignInFailure | null = null,
): InstanceAccountSession {
  return { instanceId, state, account: null, expiresAt: null, failure }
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
  private registryUnread = false
  private stopped = false
  private readonly store: SessionStore
  private readonly cleanup: ServerCleanup
  private readonly renewal: SessionRenewal
  private readonly discovery: InstanceDiscovery
  private readonly relays = new RelayPolicy()
  /** Sign-ins that a new one took the place of, until their servers hear of it. */
  private readonly replaced = new Map<
    StoredSession,
    { instance: SavedInstanceRecord; timer: ReturnType<typeof setTimeout> }
  >()
  /** Sign-ins being finished and tokens being given back, which quitting waits a moment for. */
  private readonly closing = new Set<Promise<void>>()
  private readonly now: () => number
  private readonly monotonic: () => number
  private readonly inspectCert: typeof inspectServerCertificate
  private readonly makeFetch: typeof createInstanceFetch
  private readonly makeProbedFetch: typeof createProbedInstanceFetch

  private constructor(private readonly options: InstanceManagerOptions) {
    this.discovery = new InstanceDiscovery(options.originOptions)
    this.now = options.now ?? Date.now
    this.monotonic = options.monotonic ?? (() => performance.now())
    this.inspectCert = options.inspectCertificate ?? inspectServerCertificate
    this.makeFetch = options.createFetch ?? createInstanceFetch
    this.makeProbedFetch = options.createProbedFetch ?? createProbedInstanceFetch
    this.store = new SessionStore({
      userDataPath: options.userDataPath,
      cipher: options.cipher ?? null,
      log: options.log,
    })
    this.cleanup = new ServerCleanup(
      options.userDataPath,
      this.store,
      () => this.persistRegistry(),
      options.log,
      options.invalidateTeamInstance,
    )
    this.renewal = new SessionRenewal({
      clientVersion: options.clientVersion,
      store: this.store,
      log: options.log,
      now: this.now,
      monotonic: this.monotonic,
      instance: (id) => this.usableInstance(id),
      refreshPolicy: (id) => this.refreshRelayPolicy(id),
      fetch: (instance, timeoutMs) => this.instanceFetch(instance, timeoutMs),
      revoke: (instance, refreshToken) => this.revokeTokenBestEffort(instance, refreshToken),
      accessLeftMs: (id) => this.accessLeftMs(id),
      renewed: (id, accessToken, lifetimeMs) => {
        if (this.stopped) return
        this.setMemoryToken(id, accessToken, this.now() + lifetimeMs)
        void this.refreshRelayPolicy(id)
        const current = this.accounts.get(id)
        if (current) this.accounts.set(id, { ...current, lastConnectedAt: this.now() })
      },
      ended: (id, failure) => {
        this.clearMemoryToken(id)
        this.showEnd(id, failure)
      },
      changed: (id) => this.showSession(id),
    })
  }

  static async load(options: InstanceManagerOptions): Promise<InstanceManager> {
    const manager = new InstanceManager(options)
    await manager.init()
    // Not waited for: the app starts at once, and a company server may be out of reach.
    manager.wake()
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

    const regPath = registryFilePath(this.options.userDataPath)
    let registry: InstanceRegistryFile
    try {
      registry = await readInstanceRegistry(
        this.options.userDataPath,
        (msg) => this.options.log.warn(msg),
        this.options.originOptions,
      )
      this.registryUnread = false
    } catch (error) {
      if (!(error instanceof UnreadFileError)) throw error
      this.registryUnread = true
      this.instances = []
      this.activeInstanceId = OFFICIAL_INSTANCE_ID
      this.options.log.error(
        `Could not read ${regPath}: ${describeError(error)}; keeping the file as is and refusing writes until it reads`,
      )
      noteUnread(regPath, async () => {
        if (this.stopped) return true
        let retried: InstanceRegistryFile
        try {
          retried = await readInstanceRegistry(
            this.options.userDataPath,
            (msg) => this.options.log.warn(msg),
            this.options.originOptions,
          )
        } catch (retryError) {
          if (retryError instanceof UnreadFileError) return false
          throw retryError
        }
        if (this.stopped) return true
        // A retry can run after the window opens. Finish resuming cleanup before any new add.
        await this.store.exclusive('registry', async () => {
          this.registryUnread = false
          await this.applyLoadedRegistry(retried)
        })
        this.emit()
        this.options.onPolicyOrInstanceChanged?.()
        void this.renewal.wake()
        return true
      })
      return
    }
    await this.applyLoadedRegistry(registry)
  }

  private async applyLoadedRegistry(registry: InstanceRegistryFile): Promise<void> {
    this.instances = registry.instances
    this.activeInstanceId = registry.activeInstanceId
    this.accounts.clear()
    await this.cleanup.resume(registry)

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

    // Load non-sensitive per-instance account metadata. Access tokens are never written to disk, so
    // a sign-in outlives a restart only where the server renews it.
    for (const instance of this.instances) {
      const meta = await readInstanceAccountMeta(this.options.userDataPath, instance).catch(
        () => undefined,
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
      // Without a reliable account read we can neither renew nor discard this sign-in.
      if (meta === undefined) continue
      const kept = await this.store.read(instance)
      if (kept && kept.accountId === meta?.accountId) {
        this.renewal.hold(instance, kept, null)
        if (!certMismatchesManagedPin) this.showSession(instance.id)
      } else if (kept) {
        this.options.log.warn('Removed a saved company sign-in without its account')
        await this.store.remove(instance.storageKey)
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
    const active = this.activeInstance()
    const policy = this.policyFor(active)
    if (active && !this.holdsSignIn(active.id)) delete policy.allowedRelayOrigins
    return policy
  }

  private policyFor(
    activeInstance: SavedInstanceRecord | null,
    probedDiscovery?: InstanceDiscoveryDocument,
  ): EffectiveInstancePolicy {
    return evaluateEffectivePolicy({
      activeInstance,
      probedDiscovery,
      managedPolicy: this.managedPolicy,
      managedPolicyUnreadable: this.managedPolicyError !== null,
      registryUnreadable: this.registryUnread,
      clientVersion: this.options.clientVersion,
      now: this.now(),
    })
  }

  /** A saved server, unless a policy keeps this app from using it. */
  private usableInstance(instanceId: string): SavedInstanceRecord | null {
    const instance = this.instances.find((item) => item.id === instanceId)
    if (!instance) return null
    const policy = this.policyFor(instance)
    return policy.blockedReason === null ? instance : null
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

  allowedRelayOrigins(): string[] | undefined {
    const active = this.activeInstance()
    if (!active || !this.holdsSignIn(active.id)) return undefined
    return this.policyFor(active).allowedRelayOrigins ?? []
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
      ...(this.cleanup.failed.size && { pendingServerCleanups: this.cleanup.failed.size }),
      effectivePolicy: this.effectivePolicy(),
      managedPolicyActive: this.managedPolicy !== null || this.managedPolicyError !== null,
      managedPolicyError: this.managedPolicyError,
      clientVersion: this.options.clientVersion,
    }
  }

  private refreshRelayPolicy(id: string) {
    const active = this.activeInstance()
    if (this.stopped || !active || active.id !== id || !this.holdsSignIn(id)) return
    // Only the server's own expiry can be ignored for this public request.
    const policy = active.policy ? { ...active.policy, expiresAt: undefined } : null
    if (this.policyFor({ ...active, policy }).blockedReason) return
    return this.relays.refresh(
      active,
      this.monotonic(),
      () => this.discovery.read(active.origin, this.instanceFetch(active)),
      (doc, order) => this.takePolicy(active, doc, order),
    )
  }

  private refreshRelays(): void {
    if (this.stopped || this.options.disabled) return
    const changed = this.relays.observe(
      this.allowedRelayOrigins(),
      this.activeInstance(),
      this.managedPolicy,
      this.accounts.get(this.activeInstanceId)?.account?.id,
      this.now(),
      () => this.refreshRelays(),
    )
    if (changed) this.options.onRelayPolicyChanged?.()
  }

  private emit(): void {
    if (this.stopped) return
    this.refreshRelays()
    this.options.changed(this.snapshot())
  }

  private async persistRegistry(): Promise<void> {
    if (this.registryUnread) {
      throw new Error(
        'Could not read the saved company server list yet; refusing to overwrite it until the file can be read again.',
      )
    }
    await writeInstanceRegistry(this.options.userDataPath, {
      version: 1,
      activeInstanceId: this.activeInstanceId,
      instances: this.instances,
      ...this.cleanup.records(),
    })
  }

  /** A late reply cannot replace the current installation or a newer policy on disk. */
  private async takePolicy(
    instance: SavedInstanceRecord,
    doc: InstanceDiscoveryDocument,
    order: number,
  ) {
    await this.store.exclusive('registry', async () => {
      if (this.stopped || !this.instances.includes(instance)) return
      if (!this.relays.take(instance, doc, order)) return
      this.emit()
      await this.persistRegistry().catch((error) =>
        this.options.log.warn('Could not save the latest instance policy', error),
      )
    })
  }

  /**
   * Probes a company server URL (or imported config snippet): inspects TLS certificate first,
   * then fetches same-origin `GET /api/v1/instance` without credentials or redirects.
   * Never saves trust or sends credentials during probing.
   */
  async probeServer(rawInput: string): Promise<ServerProbeResult> {
    const order = this.relays.sent()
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

    const body = await readJson(response)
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
      if (certificate) {
        const trust = classifyCertificate(certificate, this.effectiveTrustFor(existingByOrigin))
        if (trust === 'trusted-pin' || trust === 'trusted-system')
          await this.takePolicy(existingByOrigin, discovery, order)
      }
      this.emit()
    }
    const existingById = this.instances.find((item) => item.id === discovery.instanceId) ?? null
    const existing = existingByOrigin ?? existingById
    const effectivePreviousCert = existing?.certificate ?? previousCertificate
    if (certificate) {
      comparison = classifyCertificate(certificate, effectivePreviousCert)
    }

    const policyEvaluation = this.policyFor(existing, discovery)

    const versionCmp = compareClientVersions(
      this.options.clientVersion,
      policyEvaluation.minimumClientVersion,
    )
    const versionSupported = versionCmp !== null && versionCmp >= 0

    // Cache probe so trustAndAddServer binds strictly to what the user verified on screen.
    this.probes.set(normalizedOrigin, {
      order,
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
  trustAndAddServer(input: TrustServerInput): Promise<TrustServerResult> {
    // Serialize registry changes so a new sign-in cannot race removal of the same directory.
    return this.store.exclusive('registry', () => this.addServer(input))
  }

  private async addServer(input: TrustServerInput): Promise<TrustServerResult> {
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
    // A refresh at the old address cannot supersede a probe of a different address.
    const sameOrigin = existing?.origin === normalizedOrigin
    if (sameOrigin && !probe.discovery.policy && this.relays.outdated(existing, probe.order))
      return { ok: false, code: 'not-probed' }

    const policyEval = this.policyFor(existing, probe.discovery)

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

    const record = savedServer(
      probe.discovery,
      normalizedOrigin,
      trustRecord,
      existing,
      this.managedPolicy,
      this.now(),
    )
    if (!(await this.cleanup.finishInstallation(record))) {
      return { ok: false, code: 'cleanup-pending' }
    }

    // Two when one saved server took the address of another.
    const replaced = this.instances.filter(
      (item) => item.id === record.id || item.origin === record.origin,
    )
    const previousActiveId = this.activeInstanceId
    // Another installation or address must never get what signs in to the one before it.
    const outgoing = replaced
      .filter((item) => item.id !== record.id || item.origin !== record.origin)
      .map((item) => {
        this.cancelSignIn(item.id)
        return { item, token: this.tokens.get(item.id), kept: this.renewal.release(item.id) }
      })
    for (const { item } of outgoing) this.tokens.delete(item.id)
    const index = replaced[0] ? this.instances.indexOf(replaced[0]) : this.instances.length
    this.instances = this.instances
      .filter((item) => !replaced.includes(item))
      .toSpliced(index, 0, record)
    if (input.activate !== false) this.activeInstanceId = record.id
    try {
      await this.cleanup.replace(replaced, record)
    } catch (error) {
      // Not saved, so not added either. The probe stays, so that trying again can work.
      this.instances = this.instances.flatMap((item) => (item === record ? replaced : [item]))
      if (this.activeInstanceId === record.id) this.activeInstanceId = previousActiveId
      for (const { item, token, kept } of outgoing) {
        if (token) this.tokens.set(item.id, token)
        if (kept) this.renewal.hold(item, kept, this.accessLeftMs(item.id))
        if (this.holdsSignIn(item.id)) this.showSession(item.id)
      }
      throw error
    }
    this.probes.delete(normalizedOrigin)

    for (const { item, token } of outgoing) {
      if (token?.timer) clearTimeout(token.timer)
      this.accounts.delete(item.id)
      await this.store.remove(item.storageKey)
    }
    for (const { item, token, kept } of outgoing) {
      const issued = kept?.refreshToken ?? token?.accessToken
      if (!issued || item.origin === record.origin) continue
      await this.revokeTokenBestEffort(item, issued, 2_000)
    }
    if (!this.accounts.has(record.id)) {
      this.accounts.set(record.id, emptySession(record.id))
    }
    // A sign-in that waited for the user to trust the new certificate goes on.
    void this.renewal.wake(record.id)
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
  switchInstance(targetId: string): Promise<SwitchInstanceResult> {
    return this.store.exclusive('registry', () => this.switchSpace(targetId))
  }

  private async switchSpace(targetId: string): Promise<SwitchInstanceResult> {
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

    const nextPolicy = this.policyFor(target)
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
  async removeInstance(
    instanceId: string,
    myAccountId = this.accounts.get(instanceId)?.account?.id ?? null,
  ) {
    // The same id can be added back while a second removal is waiting its turn.
    const target = this.instances.find((item) => item.id === instanceId)
    const { revoke, ...result } = await this.store.exclusive('registry', () =>
      this.removeServer(target, myAccountId),
    )
    // A slow reply must not hold up another server or return an outdated snapshot.
    await revoke?.()
    return { ...result, snapshot: this.snapshot() }
  }

  private async removeServer(target: SavedInstanceRecord | undefined, myAccountId: string | null) {
    if (!target || target.managedLocked) return { ok: false }
    const instanceId = target.id
    const current = this.accounts.get(instanceId)?.account?.id ?? null
    if (!this.instances.includes(target) || current !== myAccountId) {
      return { ok: false, code: 'account-changed' as const }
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
    const pending = this.pendingSignIns.get(instanceId)
    const removal = this.cleanup.register(target)
    if (pending) pending.removal = removal
    try {
      await removal
    } catch (error) {
      if (pending) delete pending.removal
      this.instances = this.instances.toSpliced(index, 0, target)
      if (wasActive && this.activeInstanceId === nextActiveId) this.activeInstanceId = instanceId
      throw error
    }

    this.cancelSignIn(instanceId)
    const token = this.letGo(instanceId)
    // Before the request, which can take seconds the user may quit in.
    await this.store.remove(target.storageKey)
    await this.cleanup.finishInstallation(target)
    this.accounts.delete(instanceId)
    this.options.onPolicyOrInstanceChanged?.()
    this.emit()
    return { ok: true, revoke: token ? () => this.revokeTokenBestEffort(target, token) : undefined }
  }

  private setMemoryToken(instanceId: string, accessToken: string, expiresAt: number): void {
    this.clearMemoryToken(instanceId)
    const remainingMs = Math.max(0, expiresAt - this.now())
    const timer = setTimeout(() => {
      this.handleTokenExpired(instanceId)
    }, remainingMs)
    timer.unref?.()
    const expiresAtTick = this.monotonic() + remainingMs
    this.tokens.set(instanceId, { accessToken, expiresAt, expiresAtTick, timer })
  }

  private clearMemoryToken(instanceId: string): void {
    const existing = this.tokens.get(instanceId)
    if (!existing) return
    if (existing.timer) clearTimeout(existing.timer)
    this.tokens.delete(instanceId)
  }

  /**
   * How long the access in memory lasts, by whichever clock says less: the system's time can be set
   * back, and the other one may stand still while the computer sleeps.
   */
  private accessLeftMs(instanceId: string): number {
    const mem = this.tokens.get(instanceId)
    if (!mem) return 0
    return Math.max(0, Math.min(mem.expiresAt - this.now(), mem.expiresAtTick - this.monotonic()))
  }

  /** Whether a sign-in holds, which one the app keeps also does while it has no access. */
  private holdsSignIn(instanceId: string): boolean {
    return this.renewal.view(instanceId) !== null || this.accessLeftMs(instanceId) > 0
  }

  /** What a sign-in that holds cannot be used for now because of, if anything. */
  private troubleOf(instanceId: string): RenewalTrouble | null {
    const trouble = this.renewal.view(instanceId)?.trouble ?? null
    return trouble && (trouble.blocks || this.accessLeftMs(instanceId) <= 0) ? trouble : null
  }

  /** Drops what signs in to a server from memory. Returns what the server can end the sign-in by. */
  private letGo(instanceId: string): string | null {
    const held = this.renewal.release(instanceId)
    const accessToken = this.tokens.get(instanceId)?.accessToken ?? null
    this.clearMemoryToken(instanceId)
    return held?.refreshToken ?? accessToken
  }

  private handleTokenExpired(instanceId: string): void {
    this.clearMemoryToken(instanceId)
    if (this.renewal.view(instanceId)) {
      void this.renewal.renew(instanceId)
      this.showSession(instanceId)
      return
    }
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
    if (this.accessLeftMs(instanceId) <= 0) {
      this.handleTokenExpired(instanceId)
      return null
    }
    return mem.accessToken
  }

  /** The bearer token to send now. One that ran out, as while the computer slept, renews first. */
  async freshAccessToken(instanceId: string): Promise<string | null> {
    const token = this.getAccessToken(instanceId)
    if (token || !this.renewal.view(instanceId)) return token
    await this.renewal.renew(instanceId)
    return this.getAccessToken(instanceId)
  }

  /**
   * Sends requests as the account that is signed in now to the server as it is saved now, and never
   * as one that signs in later: what that one may see says nothing about this one. When the server
   * turns the token away, it renews once for all the requests this happened to, and sends each of
   * them once more.
   */
  private signedInFetch(instance: SavedInstanceRecord): InstanceFetch {
    const accountId = this.accounts.get(instance.id)?.account?.id
    const send = async (
      accessToken: string,
      url: string,
      init?: RequestInit,
    ): Promise<Response> => {
      const isSame =
        this.instances.some(({ storageKey }) => storageKey === instance.storageKey) &&
        this.accounts.get(instance.id)?.account?.id === accountId
      if (!isSame) throw new Error('Another account or server took the place of this one')
      const headers = new Headers(init?.headers)
      headers.set('authorization', `Bearer ${accessToken}`)
      return this.instanceFetch(instance)(url, { ...init, headers })
    }
    const turnedAway = async (response: Response): Promise<boolean> =>
      response.status === 401 &&
      this.renewal.view(instance.id) !== null &&
      errorOf(await readJson(response.clone())) === 'invalid_token'
    return async (url, init) => {
      const accessToken = await orAborted(this.freshAccessToken(instance.id), init?.signal)
      if (!accessToken) throw new Error('The company sign-in has no access for now')
      const response = await send(accessToken, url, init)
      if (!(await turnedAway(response))) return response
      const next = await orAborted(this.replaceAccess(instance.id, accessToken), init?.signal)
      if (!next) {
        // Over, and shown as such, or only out of reach, which is no answer to this request.
        if (!this.renewal.view(instance.id)) return response
        throw new Error('The company sign-in could not be renewed for now')
      }
      const again = await send(next, url, init)
      const isOver = await turnedAway(again)
      if (isOver && this.tokens.get(instance.id)?.accessToken === next) {
        this.endSession(instance, null)
      }
      return again
    }
  }

  /** Renews because the server turned `refused` away, unless that has led to a new token already. */
  private async replaceAccess(instanceId: string, refused: string): Promise<string | null> {
    const current = this.tokens.get(instanceId)?.accessToken ?? null
    if (current === null || current === refused) {
      this.clearMemoryToken(instanceId)
      await this.renewal.renew(instanceId, current !== null)
    }
    return this.getAccessToken(instanceId)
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

  private instanceFetch(instance: SavedInstanceRecord, timeoutMs?: number): InstanceFetch {
    return this.makeFetch(
      instance.origin,
      this.effectiveTrustFor(instance),
      timeoutMs === undefined ? this.options.tlsOptions : { ...this.options.tlsOptions, timeoutMs },
    )
  }

  /**
   * Ends the outgoing instance's sign-in on this computer, transitions its UI state to `'expired'`,
   * and best-effort revokes it on the server so no live credential lingers.
   */
  private async revokeAndExpireInstance(instanceId: string): Promise<void> {
    if (instanceId === OFFICIAL_INSTANCE_ID) return
    const prevInstance = this.instances.find((item) => item.id === instanceId) ?? null
    // One still in the browser would sign in to the server the user has just left.
    this.cancelSignIn(instanceId)
    const held = this.renewal.view(instanceId) !== null
    const token = this.letGo(instanceId)
    const current = this.accounts.get(instanceId)
    if (current && (held || current.state === 'signed-in')) {
      this.accounts.set(instanceId, {
        ...current,
        state: 'expired',
        expiresAt: null,
        sessionEndsAt: null,
        failure: null,
      })
    }
    if (!prevInstance) return
    await this.store.remove(prevInstance.storageKey)
    if (token) await this.revokeTokenBestEffort(prevInstance, token, 2_000)
  }

  /**
   * Shows a sign-in that still holds as it is: in use, or kept from its access and why. While a
   * renewal is being tried it counts as in use, so that no page flashes by.
   */
  private showSession(instanceId: string): void {
    const current = this.accounts.get(instanceId)
    // A sign-in in the browser has the page until it ends, and then asks for this again.
    if (!current?.account || this.pendingSignIns.has(instanceId)) return
    const held = this.renewal.view(instanceId)
    const trouble = this.troubleOf(instanceId)
    const next: InstanceAccountSession = {
      instanceId,
      state: !trouble && this.holdsSignIn(instanceId) ? 'signed-in' : 'expired',
      account: current.account,
      expiresAt: held ? null : (this.tokens.get(instanceId)?.expiresAt ?? null),
      sessionEndsAt: held?.endsAt ?? null,
      failure: trouble?.failure ?? null,
      minimumClientVersion: trouble?.minimumClientVersion ?? null,
      changedCertificate: trouble?.changedCertificate ?? null,
      lastConnectedAt: current.lastConnectedAt ?? null,
    }
    if (isDeepStrictEqual(next, current)) return
    this.accounts.set(instanceId, next)
    this.emit()
  }

  /** Shows that a sign-in is over, unless the user is already making a new one in the browser. */
  private showEnd(instanceId: string, failure: InstanceSignInFailure | null): void {
    if (this.pendingSignIns.has(instanceId) || !this.accounts.get(instanceId)?.account) return
    this.setSessionFailure(instanceId, failure, failure === 'disabled' ? { state: failure } : {})
  }

  /** Ends a sign-in on this computer because of what its server said. */
  private endSession(instance: SavedInstanceRecord, failure: InstanceSignInFailure | null): void {
    this.letGo(instance.id)
    void this.store.remove(instance.storageKey)
    this.showEnd(instance.id, failure)
  }

  private setSessionFailure(
    instanceId: string,
    failure: InstanceSignInFailure | null,
    extra?: FailureDetails,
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
  async signIn(instanceId: string): Promise<StartSignInResult> {
    const notStarted = await this.startSignIn(instanceId)
    return { snapshot: this.snapshot(), notStarted }
  }

  private async startSignIn(instanceId: string): Promise<InstanceSignInFailure | null> {
    const instance = this.instances.find((item) => item.id === instanceId)
    if (!instance) return null

    const policy = this.policyFor(instance)
    if (policy.blockedReason === 'client-version-too-old') {
      this.setSessionFailure(instanceId, 'upgrade-required', {
        minimumClientVersion: policy.requiredMinimumVersion ?? policy.minimumClientVersion,
      })
      return 'upgrade-required'
    }
    if (policy.blockedReason !== null) {
      this.setSessionFailure(instanceId, 'policy-blocked')
      return 'policy-blocked'
    }

    const oidc = instance.identityProviders.find(
      (p): p is { type: 'oidc'; issuer: string; start: string } => p.type === 'oidc',
    )
    if (!oidc) {
      this.setSessionFailure(instanceId, 'service')
      return 'service'
    }

    // Cancel any previous in-flight sign-in for this instance.
    this.cancelSignIn(instanceId)

    // Known from the start, so that Cancel finds it at any moment from here on.
    const pending: PendingOidcSignIn = { instanceId, loopback: null, cancel: new AbortController() }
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

    const pkce = newPkce()
    const state = newState()
    let loopback: Loopback
    try {
      loopback = await listenLoopback({
        state,
        signInServer: instance.origin,
        mustNameServer: true,
        timeoutMs: this.options.signInTimeoutMs ?? SIGN_IN_TIMEOUT_MS,
      })
    } catch (error) {
      this.options.log.warn(`Could not start loopback for instance sign-in: ${String(error)}`)
      return this.failSignIn(pending, { failure: 'local' })
    }
    if (!this.isWanted(pending)) {
      loopback.close()
      return null
    }
    pending.loopback = loopback

    const [server, canKeep] = await Promise.all([
      this.askServer(instance, pending.cancel.signal),
      this.store.canSave(),
    ])
    if (!this.isWanted(pending)) return null
    if ('failure' in server) {
      loopback.close()
      return this.failSignIn(pending, server)
    }
    // A key of its own for each sign-in, which renewals are signed with.
    const seed = server.renews && canKeep ? newSessionSeed() : null
    const startUrl = buildInstanceOidcStartUrl({
      origin: instance.origin,
      startPath: oidc.start,
      clientId: DESKTOP_CLIENT_ID,
      clientVersion: this.options.clientVersion,
      redirectUri: loopback.redirectUri,
      codeChallenge: pkce.challenge,
      state,
      ...(seed ? { bindPkSha256: sessionPublicKey(seed).bindPkSha256 } : {}),
    })

    try {
      await this.options.openBrowser(startUrl)
    } catch (error) {
      this.options.log.warn(`Could not open browser for instance sign-in: ${String(error)}`)
      if (!this.isWanted(pending)) return null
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
    }
    void this.untilClosed(
      this.finishOidcSignIn(instance, pending, loopback, pkce.verifier, seed, server),
    )
    return null
  }

  /** Whether a sign-in is still the one the user waits for. Asked again after every wait. */
  private isWanted(pending: PendingOidcSignIn): boolean {
    return !pending.cancel.signal.aborted && !this.stopped
  }

  /**
   * Ends a sign-in without a session, or with the one from before, where that still holds. Returns
   * why, unless nobody waits for it any more.
   */
  private failSignIn(
    pending: PendingOidcSignIn,
    { failure, ...details }: SignInFailed,
  ): InstanceSignInFailure | null {
    if (!this.isWanted(pending)) return null
    const { instanceId } = pending
    this.pendingSignIns.delete(instanceId)
    if (this.holdsSignIn(instanceId)) {
      this.options.log.info(`Kept the company sign-in from before: ${failure}`)
      this.showSession(instanceId)
    } else {
      this.setSessionFailure(instanceId, failure, details)
    }
    return failure
  }

  /**
   * Asks the server, right before a sign-in, whether it renews sign-ins, which it can start or stop
   * doing at any time. An older server turns away a sign-in with a parameter it does not know. Only
   * a description that this app can read is an answer, and every server has one. Anything else stops
   * the sign-in: taken as a no, it would trade one that lasts for days for one of 15 minutes.
   */
  private async askServer(
    instance: SavedInstanceRecord,
    signal: AbortSignal,
  ): Promise<ServerInfo | SignInFailed> {
    const order = this.relays.sent()
    try {
      const { status, document } = await this.discovery.ask(
        instance.origin,
        this.instanceFetch(instance, SERVER_INFO_TIMEOUT_MS),
        AbortSignal.any([signal, AbortSignal.timeout(SERVER_INFO_TIMEOUT_MS)]),
      )
      if (!document) {
        this.options.log.info(`A company server did not say if it renews sign-ins: HTTP ${status}`)
        return { failure: 'service' }
      }
      if (document.instanceId !== instance.id) return { failure: 'instance-mismatch' }
      await this.takePolicy(instance, document, order)
      if (this.policyFor(instance).blockedReason) return { failure: 'policy-blocked' }
      return {
        renews: document.session !== undefined,
        minimumClientVersion: document.minimumClientVersion,
      }
    } catch (error) {
      if (error instanceof InstanceCertificateChangedError) {
        return { failure: 'certificate-changed', changedCertificate: error.certificate }
      }
      this.options.log.info(`A company server did not say if it renews sign-ins: ${String(error)}`)
      return { failure: 'network' }
    }
  }

  private async finishOidcSignIn(
    instance: SavedInstanceRecord,
    pending: PendingOidcSignIn,
    loopback: Loopback,
    verifier: string,
    seed: Uint8Array | null,
    { renews, minimumClientVersion }: ServerInfo,
  ): Promise<void> {
    // What the server has issued, for as long as this sign-in has not taken it on.
    let issued: string | null = null
    const end = (failed: SignInFailed): void => {
      const failure = this.failSignIn(pending, failed)
      if (!failure || !this.holdsSignIn(instance.id)) return
      const { minimumClientVersion } = failed
      this.options.signInFailed?.({ instanceId: instance.id, failure, minimumClientVersion })
    }
    const fail = (status: number, failed: SignInFailed): void => {
      loopback.answer({ status, text: this.options.failureText() })
      end(failed)
    }
    const failRequest = (error: unknown): void =>
      fail(
        502,
        error instanceof InstanceCertificateChangedError
          ? { failure: 'certificate-changed', changedCertificate: error.certificate }
          : { failure: 'network' },
      )
    try {
      const callback = await loopback.result
      if (!this.isWanted(pending)) return
      if (callback.kind === 'closed') {
        end({ failure: 'cancelled' })
        return
      }
      if (callback.kind === 'timeout') {
        end({ failure: 'timeout' })
        return
      }
      if (callback.kind === 'wrong-server') {
        // Only which of the two it was. The address the browser came back to has the code in it.
        this.options.log.warn(
          `The company sign-in came back ${callback.named ? 'from another server' : 'without its server'}`,
        )
        fail(400, { failure: 'wrong-server' })
        return
      }
      if (callback.kind === 'denied') {
        fail(200, { failure: 'cancelled' })
        return
      }
      if (callback.kind === 'error') {
        const failure = CALLBACK_FAILURES.get(callback.error) ?? 'service'
        fail(400, {
          failure,
          state: failure === 'disabled' ? 'disabled' : 'signed-out',
          ...(failure === 'upgrade-required' ? { minimumClientVersion } : {}),
        })
        return
      }

      let answer: TokenAnswer
      try {
        // Never cut short by Cancel: what the server issues has to arrive here to be given back.
        answer = await this.renewal.request(instance, seed, {
          grant_type: 'authorization_code',
          client_id: DESKTOP_CLIENT_ID,
          redirect_uri: loopback.redirectUri,
          code: callback.code,
          code_verifier: verifier,
          ...(seed ? { bind_pk: sessionPublicKey(seed).bindPk } : {}),
        })
      } catch (error) {
        failRequest(error)
        return
      }
      const grant = readRenewalAnswer(answer)
      if (grant.kind === 'renewed') issued = grant.refreshToken ?? grant.accessToken
      if (!this.isWanted(pending)) return
      if (grant.kind !== 'renewed') {
        const status = answer.status >= 400 ? answer.status : 502
        if (grant.kind === 'trouble' && grant.trouble.failure === 'upgrade-required') {
          fail(status, {
            failure: 'upgrade-required',
            minimumClientVersion:
              grant.trouble.minimumClientVersion ?? instance.minimumClientVersion,
          })
        } else if (grant.kind === 'ended' && grant.failure === 'disabled') {
          fail(status, { failure: 'disabled', state: 'disabled' })
        } else if (grant.kind === 'ended' && grant.failure === 'no-access') {
          fail(status, { failure: 'not-provisioned' })
        } else {
          fail(status, { failure: 'service' })
        }
        return
      }
      const issuedAt = this.now()

      // Immediately verify identity and installation UUID via GET /api/v1/me.
      const fetcher = this.instanceFetch(instance)
      let meResponse: Response
      try {
        meResponse = await fetcher(`${instance.origin}${instance.endpoints.me}`, {
          method: 'GET',
          headers: {
            accept: 'application/json',
            authorization: `Bearer ${grant.accessToken}`,
          },
          signal: AbortSignal.any([pending.cancel.signal, AbortSignal.timeout(TOKEN_TIMEOUT_MS)]),
        })
      } catch (error) {
        failRequest(error)
        return
      }

      const meBody = await readJson(meResponse)
      // Let removal cancel the callback or restore the server before committing the account.
      if (pending.removal) await pending.removal.catch(() => {})
      if (!this.isWanted(pending)) return
      if (meResponse.status === 403 && meBody?.error === 'account_disabled') {
        fail(403, { failure: 'disabled', state: 'disabled' })
        return
      }
      if (!meResponse.ok || !meBody) {
        fail(502, { failure: 'service' })
        return
      }

      // Cross-installation confusion check: returned instanceId must match the bound installation.
      const returnedInstanceId = typeof meBody.instanceId === 'string' ? meBody.instanceId : null
      if (returnedInstanceId !== instance.id) {
        fail(400, { failure: 'instance-mismatch' })
        return
      }

      const accountObj = isRecord(meBody.account) ? meBody.account : null
      const accountId = typeof accountObj?.id === 'string' ? accountObj.id : ''
      if (!accountId) {
        fail(502, { failure: 'service' })
        return
      }

      const instanceAdmin = accountObj?.instanceAdmin === true
      const name = (typeof accountObj?.name === 'string' ? accountObj.name.trim() : '') || null
      // Self-hosted placeholder emails (.invalid) are never surfaced in UI.
      const rawEmail = typeof accountObj?.email === 'string' ? accountObj.email.trim() : ''
      const email = rawEmail && !rawEmail.toLowerCase().endsWith('.invalid') ? rawEmail : null

      // Signed in from here on, with nothing to wait for before that is so everywhere: Cancel
      // comes either before this line, and then nothing is left of the sign-in, or too late.
      this.pendingSignIns.delete(instance.id)
      issued = null
      const before = this.renewal.release(instance.id, 'replaced')
      const lifetimeMs = Math.max(0, grant.lifetimeMs - (this.now() - issuedAt))
      this.setMemoryToken(instance.id, grant.accessToken, issuedAt + grant.lifetimeMs)
      // Without a refresh token the company's sign-in service renews nothing. The key is dropped.
      const session: StoredSession | null =
        seed && grant.refreshToken
          ? {
              accountId,
              seed,
              refreshToken: grant.refreshToken,
              endsAt: issuedAt + (grant.endsInMs ?? grant.lifetimeMs),
            }
          : null
      if (session) this.renewal.hold(instance, session, lifetimeMs)
      const saved = Promise.all([
        session ? this.store.save(instance, session) : this.store.remove(instance.storageKey),
        this.store.exclusive(instance.storageKey, () =>
          writeInstanceAccountMeta(this.options.userDataPath, instance.storageKey, {
            version: 1,
            instanceId: instance.id,
            origin: instance.origin,
            accountId,
            instanceAdmin,
            name,
            email,
            signedInAt: this.now(),
          }),
        ),
      ])
      this.accounts.set(instance.id, {
        instanceId: instance.id,
        state: 'signed-in',
        account: { id: accountId, instanceAdmin, name, email, avatar: null },
        expiresAt: session ? null : issuedAt + grant.lifetimeMs,
        sessionEndsAt: session?.endsAt ?? null,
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
      if (before) {
        this.endReplaced(instance, before, before.accountId === accountId ? REPLACED_SIGN_IN_MS : 0)
      }
      if (renews) void this.nameThisDevice(instance, grant.accessToken)
      await saved.catch((error: unknown) => {
        this.options.log.warn(`Could not save the company account: ${describeError(error)}`)
      })
    } finally {
      if (this.pendingSignIns.get(instance.id) === pending) {
        this.pendingSignIns.delete(instance.id)
      }
      // Cancelled or turned down after the server had signed it in: that must not live on there.
      if (issued) await this.revokeTokenBestEffort(instance, issued)
    }
  }

  /** Ends the sign-in a new one took the place of, once tasks running on it have moved over. */
  private endReplaced(instance: SavedInstanceRecord, before: StoredSession, delayMs: number): void {
    const timer = setTimeout(() => {
      this.replaced.delete(before)
      void this.revokeTokenBestEffort(instance, before.refreshToken)
    }, delayMs)
    timer.unref?.()
    this.replaced.set(before, { instance, timer })
  }

  /** Lets the user recognize this computer in the company account's list of devices. */
  private async nameThisDevice(instance: SavedInstanceRecord, accessToken: string): Promise<void> {
    try {
      const device = await this.options.deviceInfo?.()
      if (!device) return
      const { name, os, arch, version } = device
      await this.instanceFetch(instance)(`${instance.origin}/api/v1/me/clients/current`, {
        method: 'PATCH',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ name, os, arch, version }),
      })
    } catch (error) {
      this.options.log.info(`Could not name this device: ${describeError(error)}`)
    }
  }

  cancelSignIn(instanceId: string): InstancesSnapshot {
    const pending = this.pendingSignIns.get(instanceId)
    if (pending) {
      this.pendingSignIns.delete(instanceId)
      pending.cancel.abort(new Error('The sign-in was cancelled'))
      pending.loopback?.close()
      const prev = this.accounts.get(instanceId)
      if (prev?.state === 'signing-in' || prev?.failure === 'local') {
        if (this.holdsSignIn(instanceId)) {
          this.showSession(instanceId)
          return this.snapshot()
        }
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
    const sent = this.instanceFetch(instance)(`${instance.origin}${instance.endpoints.revoke}`, {
      method: 'POST',
      body: new URLSearchParams({
        client_id: DESKTOP_CLIENT_ID,
        token,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    }).then(
      () => undefined,
      // Sign-out / switch always clears local state even when offline.
      () => undefined,
    )
    await this.untilClosed(sent)
  }

  private async untilClosed(work: Promise<void>): Promise<void> {
    this.closing.add(work)
    await work.finally(() => this.closing.delete(work))
  }

  /** Signs out of `instanceId`: wipes the sign-in, account file, and cache, then revokes it. */
  async signOut(instanceId: string): Promise<InstancesSnapshot> {
    const instance = this.instances.find((item) => item.id === instanceId)
    if (!instance) return this.snapshot()

    this.cancelSignIn(instanceId)
    const token = this.letGo(instanceId)
    this.accounts.set(instanceId, emptySession(instanceId))
    this.emit()
    // Here first: the server may be out of reach, and the user may quit while it is asked.
    await Promise.all([
      this.store.remove(instance.storageKey),
      this.store
        .exclusive(instance.storageKey, () =>
          removeInstanceAccountMeta(this.options.userDataPath, instance.storageKey),
        )
        .catch(() => undefined),
      clearInstanceCache(this.options.userDataPath, instance.storageKey).catch(() => undefined),
    ])
    if (token) await this.revokeTokenBestEffort(instance, token)
    return this.snapshot()
  }

  /**
   * Re-validates the active session against `GET /api/v1/me` (detects disablement or expiry). A
   * sign-in that is due for renewal, or whose renewal is in trouble, is renewed first.
   */
  async checkSession(instanceId: string): Promise<InstancesSnapshot> {
    const instance = this.instances.find((item) => item.id === instanceId)
    if (!instance) return this.snapshot()
    if (this.policyFor(instance).blockedReason === 'policy-expired') {
      await this.refreshRelayPolicy(instanceId)
    }
    await within(CHECK_RENEWAL_MS, this.renewal.wake(instanceId))
    const token = this.getAccessToken(instanceId)
    if (!token) {
      if (this.renewal.view(instanceId)) return this.snapshot()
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

    const accountId = this.accounts.get(instanceId)?.account?.id
    try {
      const res = await this.signedInFetch(instance)(`${instance.origin}${instance.endpoints.me}`, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      })
      if (res.status === 401) {
        const isUsed = this.tokens.get(instanceId)?.accessToken === token
        if (isUsed && !this.renewal.view(instanceId)) this.handleTokenExpired(instanceId)
        return this.snapshot()
      }
      const body = await readJson(res)
      // The user may have signed in as someone else while the server was asked.
      if (this.accounts.get(instanceId)?.account?.id !== accountId) return this.snapshot()
      if (errorOf(body) === 'account_disabled') {
        this.endSession(instance, 'disabled')
      } else if (res.ok && body && body.instanceId !== instance.id) {
        this.endSession(instance, 'instance-mismatch')
      }
    } catch (error) {
      if (error instanceof InstanceCertificateChangedError) {
        const trouble = {
          failure: 'certificate-changed' as const,
          changedCertificate: error.certificate,
        }
        if (this.renewal.view(instanceId)) {
          this.renewal.block(instanceId, trouble)
        } else {
          this.clearMemoryToken(instanceId)
          this.setSessionFailure(instanceId, trouble.failure, trouble)
        }
      }
    }
    return this.snapshot()
  }

  /**
   * The computer woke up or its clock jumped: what is due renews now, before anything asks for it.
   */
  wake(): void {
    this.refreshRelays()
    void this.refreshRelayPolicy(this.activeInstanceId)
    void this.renewal.wake()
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

    const policy = this.policyFor(instance)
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

    const bearer = await this.freshAccessToken(instance.id)
    if (!bearer) {
      const trouble = this.renewal.view(instance.id)?.trouble?.failure
      return {
        ok: false,
        code: !this.renewal.view(instance.id)
          ? 'needs-sign-in'
          : trouble === 'upgrade-required' || trouble === 'certificate-changed'
            ? trouble
            : 'network',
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
      fetcher: this.signedInFetch(instance),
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
      if (instanceId !== OFFICIAL_INSTANCE_ID && !this.renewal.view(instanceId)) {
        this.handleTokenExpired(instanceId)
      }
      return { ok: false, code: 'needs-sign-in', origin, instanceId, instanceName }
    }
    if (status === 426) {
      return { ok: false, code: 'upgrade-required', origin, instanceId, instanceName }
    }
    if (errCode === 'account_disabled') {
      const instance = this.instances.find((item) => item.id === instanceId)
      if (instance) this.endSession(instance, 'disabled')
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

    const body = await readJson(response)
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

    const body = await readJson(response)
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
      const body = await readJson(response)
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
      const trouble = this.troubleOf(id)
      const isOut = trouble ? trouble.blocks : !this.holdsSignIn(id)
      accounts.push({
        instanceId: id,
        storageKey,
        origin,
        name,
        mode,
        accountId: session.account.id,
        access: isOut ? 'signed-out' : trouble ? 'away' : 'open',
      })
    }
    return accounts
  }

  /**
   * Asks a server which keys it names for its receipts now, since it may change them as planned.
   * The same trusted discovery can supply a newer policy. Null when it did not answer, or
   * another server did.
   */
  async readReceiptKeys(instanceId: string): Promise<TeamReceiptKeys | null> {
    const order = this.relays.sent()
    const transport = await this.resolveTeamTransport(instanceId)
    if (!transport) return null
    const { origin, instanceUuid, mode } = transport
    const company = this.instances.find((item) => item.id === instanceId)
    // Open to everyone, so it is asked without the account.
    const fetcher = company ? this.instanceFetch(company) : transport.fetcher
    const named = await this.discovery.read(origin, fetcher)
    if (!named || named.instanceId !== instanceUuid || named.mode !== mode) return null
    const { receiptPk, receiptVerifyKeys } = named
    if (instanceId === OFFICIAL_INSTANCE_ID) {
      this.officialDiscovery = named
    } else {
      if (company && this.instances.includes(company) && company.origin === origin) {
        Object.assign(company, { receiptPk, receiptVerifyKeys })
        await this.takePolicy(company, named, order)
      }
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
      this.officialDiscovery ??= await this.discovery.read(origin, fetcher)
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
    const policy = this.policyFor(instance)
    if (policy.blockedReason !== null) return null
    const bearer = await this.freshAccessToken(instance.id)
    const account = this.accounts.get(instance.id)?.account
    if (!account || !bearer || this.troubleOf(instance.id)) return null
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
      accountId: account.id,
      accountName: account.name,
      instanceAdmin: account.instanceAdmin,
      bearer,
      fetcher: this.signedInFetch(instance),
    }
  }

  stop(): void {
    this.stopped = true
    this.relays.stop()
    if (this.registryUnread) forgetUnread(registryFilePath(this.options.userDataPath))
    this.renewal.stop()
    for (const pending of this.pendingSignIns.values()) {
      pending.cancel.abort(new Error('The app is quitting'))
      pending.loopback?.close()
    }
    this.pendingSignIns.clear()
    for (const mem of this.tokens.values()) {
      if (mem.timer) clearTimeout(mem.timer)
    }
    this.tokens.clear()
  }

  /**
   * After `stop`, waits a moment for a renewal under way to be saved, without which the next start
   * could not go on with it, and for servers to hear which sign-ins are over.
   */
  async flush(): Promise<void> {
    for (const [before, { instance, timer }] of this.replaced) {
      clearTimeout(timer)
      void this.revokeTokenBestEffort(instance, before.refreshToken, FLUSH_MS)
    }
    this.replaced.clear()
    const saved = this.renewal
      .settled()
      .then(() => this.relays.settled())
      .then(() => this.store.settled())
    await within(FLUSH_MS, Promise.all([saved, ...this.closing]))
  }
}

export {
  InstanceCertificateChangedError,
  InstanceCertificateInvalidError,
  InstanceRedirectRefusedError,
}
