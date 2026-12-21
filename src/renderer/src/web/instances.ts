// Browser-side per-instance manager for the shared web renderer.
// Mirrors the desktop InstanceManager contract while using browser-scoped isolated storage,
// standard WebCrypto PKCE, same-origin discovery, strict policy enforcement, and egress guards.

import {
  buildInstanceOidcStartUrl,
  checkInstanceEgress,
  compareClientVersions,
  evaluateEffectivePolicy,
  normalizeInstanceOrigin,
  OFFICIAL_INSTANCE_ID,
  parseInstanceDiscovery,
  parseServerConfigImport,
  parseTeamInviteLink,
  type CertificateSummary,
  type EffectiveInstancePolicy,
  type InstanceAccountSession,
  type InstanceDiscoveryDocument,
  type InstancesSnapshot,
  type InviteActionErrorCode,
  type InviteClaimResult,
  type InviteDeclineResult,
  type InvitePreviewResult,
  type ManagedDevicePolicy,
  type SavedInstanceRecord,
  type ServerProbeResult,
  type SwitchInstanceResult,
  type TeamInvitePreview,
  type TrustServerInput,
  type TrustServerResult,
} from '@shared/instances'
import { encodeRelayBytes } from '@shared/remote/relay'
import { WEB_CLIENT_ID } from '@shared/yuyu/brand'

const REGISTRY_KEY = 'yuyu.instances.v1.registry'
const PENDING_OIDC_KEY = 'yuyu.instances.v1.pending-oidc'
const MAX_SELF_HOSTED_LIFETIME_SEC = 15 * 60
const PROBE_TTL_MS = 10 * 60_000

interface WebRegistry {
  version: 1
  activeInstanceId: string
  instances: SavedInstanceRecord[]
}

interface PendingWebOidc {
  instanceId: string
  origin: string
  state: string
  verifier: string
  redirectUri: string
  back: string
  createdAt: number
}

interface WebProbeCache {
  origin: string
  discovery: InstanceDiscoveryDocument
  probedAt: number
}

export interface WebInstanceManagerOptions {
  clientVersion: string
  officialAccountOrigin: string
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
  sessionStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
  fetcher?: (url: string, init?: RequestInit) => Promise<Response>
  navigate?: (url: string) => void
  pageOrigin?: () => string
  pageLocation?: () => { pathname: string; search: string; hash: string }
  officialAccessToken?: () => Promise<string | null>
  managedPolicy?: ManagedDevicePolicy | null
  managedPolicyUnreadable?: boolean
  now?: () => number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Deterministic hex key for partitioning browser storage per (origin, instanceId). */
export function webInstanceStorageKey(origin: string, instanceId: string): string {
  // FNV-1a 128-bit style deterministic 32-hex partition key (no async WebCrypto needed).
  const input = `${origin}\0${instanceId}`
  let h1 = 0x811c9dc5
  let h2 = 0x811c9dc5 ^ 0x9e3779b9
  let h3 = 0x811c9dc5 ^ 0x85ebca6b
  let h4 = 0x811c9dc5 ^ 0xc2b2ae35
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 0x01000193)
    h2 = Math.imul(h2 ^ (ch + i), 0x01000193)
    h3 = Math.imul(h3 ^ (ch ^ 0xa5), 0x01000193)
    h4 = Math.imul(h4 ^ (ch + (i << 1)), 0x01000193)
  }
  return [h1, h2, h3, h4].map((n) => (n >>> 0).toString(16).padStart(8, '0')).join('')
}

function accountStorageKey(storageKey: string): string {
  return `yuyu.instances.v1.${storageKey}.account`
}

function cacheStorageKey(storageKey: string, name: string): string {
  return `yuyu.instances.v1.${storageKey}.cache.${name}`
}

function emptySession(
  instanceId: string,
  state: InstanceAccountSession['state'] = 'signed-out',
): InstanceAccountSession {
  return {
    instanceId,
    state,
    account: null,
    expiresAt: null,
    failure: null,
  }
}

function randomBase64Url(bytes: number): string {
  return encodeRelayBytes(crypto.getRandomValues(new Uint8Array(bytes)))
}

async function s256Challenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return encodeRelayBytes(new Uint8Array(digest))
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

export class WebInstanceManager {
  private activeInstanceId: string = OFFICIAL_INSTANCE_ID
  private instances: SavedInstanceRecord[] = []
  private accounts = new Map<string, InstanceAccountSession>()
  private tokens = new Map<string, { accessToken: string; expiresAt: number }>()
  private probes = new Map<string, WebProbeCache>()
  private listeners = new Set<(snapshot: InstancesSnapshot) => void>()
  private readonly now: () => number
  private readonly storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
  private readonly sessionStore: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
  private readonly fetcher: (url: string, init?: RequestInit) => Promise<Response>

  constructor(private readonly options: WebInstanceManagerOptions) {
    this.now = options.now ?? Date.now
    this.storage =
      options.storage !== undefined
        ? options.storage
        : typeof localStorage !== 'undefined'
          ? localStorage
          : null
    this.sessionStore =
      options.sessionStorage !== undefined
        ? options.sessionStorage
        : typeof sessionStorage !== 'undefined'
          ? sessionStorage
          : null
    this.fetcher = options.fetcher ?? ((url, init) => fetch(url, init))
    this.loadFromStorage()
  }

  private loadFromStorage(): void {
    try {
      const raw = this.storage?.getItem(REGISTRY_KEY)
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<WebRegistry>
        if (parsed.version === 1 && Array.isArray(parsed.instances)) {
          this.instances = parsed.instances.filter(
            (item): item is SavedInstanceRecord =>
              isRecord(item) &&
              typeof item.id === 'string' &&
              typeof item.origin === 'string' &&
              typeof item.storageKey === 'string',
          )
          if (typeof parsed.activeInstanceId === 'string') {
            this.activeInstanceId = parsed.activeInstanceId
          }
        }
      }
    } catch {
      this.instances = []
      this.activeInstanceId = OFFICIAL_INSTANCE_ID
    }

    for (const instance of this.instances) {
      try {
        const rawAcct = this.storage?.getItem(accountStorageKey(instance.storageKey))
        if (rawAcct) {
          const parsed = JSON.parse(rawAcct) as Record<string, unknown>
          if (
            parsed.instanceId === instance.id &&
            parsed.origin === instance.origin &&
            typeof parsed.accountId === 'string'
          ) {
            this.accounts.set(instance.id, {
              instanceId: instance.id,
              state: 'expired',
              account: {
                id: parsed.accountId,
                instanceAdmin: parsed.instanceAdmin === true,
                name: typeof parsed.name === 'string' ? parsed.name : null,
                email: typeof parsed.email === 'string' ? parsed.email : null,
                avatar: null,
              },
              expiresAt: null,
              failure: null,
            })
            continue
          }
        }
      } catch {
        // Ignore corrupted isolated account entry.
      }
      this.accounts.set(instance.id, emptySession(instance.id))
    }

    if (
      this.activeInstanceId !== OFFICIAL_INSTANCE_ID &&
      !this.instances.some((item) => item.id === this.activeInstanceId)
    ) {
      this.activeInstanceId = OFFICIAL_INSTANCE_ID
    }
    if (
      this.activeInstanceId === OFFICIAL_INSTANCE_ID &&
      (this.options.managedPolicy?.disallowPersonalSpace === true ||
        this.options.managedPolicyUnreadable === true)
    ) {
      const first = this.instances[0]
      if (first) this.activeInstanceId = first.id
    }
  }

  private saveRegistry(): void {
    try {
      const payload: WebRegistry = {
        version: 1,
        activeInstanceId: this.activeInstanceId,
        instances: this.instances,
      }
      this.storage?.setItem(REGISTRY_KEY, JSON.stringify(payload))
    } catch {
      // Ignore quota / private browsing errors.
    }
  }

  activeInstance(): SavedInstanceRecord | null {
    if (this.activeInstanceId === OFFICIAL_INSTANCE_ID) return null
    return this.instances.find((item) => item.id === this.activeInstanceId) ?? null
  }

  effectivePolicy(): EffectiveInstancePolicy {
    return evaluateEffectivePolicy({
      activeInstance: this.activeInstance(),
      managedPolicy: this.options.managedPolicy ?? null,
      managedPolicyUnreadable: this.options.managedPolicyUnreadable === true,
      clientVersion: this.options.clientVersion,
      now: this.now(),
    })
  }

  /** Enforces private-instance egress rules for any web request. */
  guardedFetch(url: string, init?: RequestInit): Promise<Response> {
    const policy = this.effectivePolicy()
    const active = this.activeInstance()
    const check = checkInstanceEgress(url, {
      allowPublicEgress: policy.allowPublicEgress,
      allowedInstanceOrigin:
        active?.origin ?? this.options.managedPolicy?.lockedInstanceOrigin ?? null,
      officialOrigins: [this.options.officialAccountOrigin],
    })
    if (!check.allowed) {
      return Promise.reject(
        new Error(`Blocked outbound request in private instance mode: ${check.reason}`),
      )
    }
    return this.fetcher(url, { ...init, redirect: 'error' })
  }

  snapshot(): InstancesSnapshot {
    const accounts: Record<string, InstanceAccountSession> = {}
    for (const instance of this.instances) {
      accounts[instance.id] = this.accounts.get(instance.id) ?? emptySession(instance.id)
    }
    return {
      activeInstanceId: this.activeInstanceId,
      instances: this.instances.map((item) => ({ ...item })),
      accounts,
      effectivePolicy: this.effectivePolicy(),
      managedPolicyActive:
        this.options.managedPolicy != null || this.options.managedPolicyUnreadable === true,
      managedPolicyError: this.options.managedPolicyUnreadable ? 'Managed policy unreadable' : null,
      clientVersion: this.options.clientVersion,
    }
  }

  onChanged(listener: (snapshot: InstancesSnapshot) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(): void {
    const snap = this.snapshot()
    for (const listener of this.listeners) listener(snap)
  }

  /** Reads an instance-scoped cache key, isolated strictly from other instances. */
  readCache<T>(instanceId: string, name: string): T | null {
    const instance = this.instances.find((item) => item.id === instanceId)
    if (!instance) return null
    try {
      const raw = this.storage?.getItem(cacheStorageKey(instance.storageKey, name))
      return raw ? (JSON.parse(raw) as T) : null
    } catch {
      return null
    }
  }

  /** Writes an instance-scoped cache key, isolated strictly from other instances. */
  writeCache(instanceId: string, name: string, value: unknown): void {
    const instance = this.instances.find((item) => item.id === instanceId)
    if (!instance) return
    try {
      this.storage?.setItem(cacheStorageKey(instance.storageKey, name), JSON.stringify(value))
    } catch {
      // Ignore quota errors.
    }
  }

  /**
   * Probes a company server from the browser: HTTPS certificate verification is enforced by the
   * browser's trust store (company CA must be installed in OS/browser).
   */
  async probeServer(rawInput: string): Promise<ServerProbeResult> {
    const imported = parseServerConfigImport(rawInput)
    const normalizedOrigin = imported?.origin ?? normalizeInstanceOrigin(rawInput)
    if (!normalizedOrigin) {
      const trimmed = rawInput.trim()
      const errorCode =
        trimmed.startsWith('{') || /^yuyu:\/\//i.test(trimmed)
          ? 'invalid-config'
          : /^http:\/\//i.test(trimmed)
            ? 'http-not-allowed'
            : 'invalid-url'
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
        errorCode,
      }
    }

    if (
      this.options.managedPolicy?.lockedInstanceOrigin &&
      this.options.managedPolicy.lockedInstanceOrigin !== normalizedOrigin
    ) {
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
        errorCode: 'managed-mismatch',
      }
    }

    let response: Response
    try {
      response = await this.fetcher(`${normalizedOrigin}/api/v1/instance`, {
        method: 'GET',
        headers: { accept: 'application/json' },
        credentials: 'omit',
        redirect: 'error',
      })
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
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
        importedFingerprint: imported?.fingerprint ?? null,
        errorCode: 'unreachable',
        errorDetail: detail,
      }
    }

    if (!response.ok) {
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
        errorCode: 'invalid-discovery',
        errorDetail: `HTTP ${response.status}`,
      }
    }

    const body = await readJsonSafe(response)
    const parsed = parseInstanceDiscovery(body, normalizedOrigin)
    if (!parsed.ok) {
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
        errorCode: parsed.code,
        errorDetail: parsed.reason,
      }
    }

    const discovery = parsed.document
    const existing =
      this.instances.find(
        (item) => item.id === discovery.instanceId || item.origin === normalizedOrigin,
      ) ?? null
    const policyEvaluation = evaluateEffectivePolicy({
      activeInstance: existing,
      probedDiscovery: discovery,
      managedPolicy: this.options.managedPolicy ?? null,
      managedPolicyUnreadable: this.options.managedPolicyUnreadable === true,
      clientVersion: this.options.clientVersion,
      now: this.now(),
    })
    const versionCmp = compareClientVersions(
      this.options.clientVersion,
      policyEvaluation.minimumClientVersion,
    )
    const versionSupported = versionCmp !== null && versionCmp >= 0

    // Browser verified the TLS chain natively through the OS/browser CA store.
    const host = new URL(normalizedOrigin).hostname
    const browserCert: CertificateSummary = {
      sha256: '',
      spkiSha256: '',
      subject: `CN=${host}`,
      issuer: 'Browser trusted CA',
      dnsNames: [host],
      validFrom: new Date(this.now()).toISOString(),
      validTo: new Date(this.now()).toISOString(),
      authorized: true,
      authorizationError: null,
      hostnameMatch: true,
      expired: false,
      notYetValid: false,
      selfSigned: false,
    }

    this.probes.set(normalizedOrigin, {
      origin: normalizedOrigin,
      discovery,
      probedAt: this.now(),
    })

    return {
      ok: true,
      normalizedOrigin,
      certificate: browserCert,
      previousCertificate: existing?.certificate ?? null,
      comparison: 'trusted-system',
      discovery,
      existingInstanceId: existing?.id ?? null,
      clientVersion: this.options.clientVersion,
      versionSupported,
      policyEvaluation,
      importedFingerprint: imported?.fingerprint ?? null,
    }
  }

  async trustAndAddServer(input: TrustServerInput): Promise<TrustServerResult> {
    const normalizedOrigin = normalizeInstanceOrigin(input.origin)
    if (!normalizedOrigin) return { ok: false, code: 'not-probed' }
    const probe = this.probes.get(normalizedOrigin)
    if (
      !probe ||
      probe.discovery.instanceId !== input.instanceId ||
      this.now() - probe.probedAt > PROBE_TTL_MS
    ) {
      return { ok: false, code: 'not-probed' }
    }

    const existing =
      this.instances.find(
        (item) => item.id === probe.discovery.instanceId || item.origin === normalizedOrigin,
      ) ?? null
    const policyEval = evaluateEffectivePolicy({
      activeInstance: existing,
      probedDiscovery: probe.discovery,
      managedPolicy: this.options.managedPolicy ?? null,
      managedPolicyUnreadable: this.options.managedPolicyUnreadable === true,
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

    const now = this.now()
    const storageKey = webInstanceStorageKey(normalizedOrigin, probe.discovery.instanceId)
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
      certificate: null,
      policy: probe.discovery.policy ?? null,
      lastPolicyVersion: Math.max(
        existing?.lastPolicyVersion ?? 0,
        probe.discovery.policy?.policyVersion ?? 0,
      ),
      managedLocked: Boolean(
        this.options.managedPolicy?.lockedInstanceOrigin === normalizedOrigin ||
        this.options.managedPolicy?.lockedInstanceId === probe.discovery.instanceId,
      ),
      addedAt: existing?.addedAt ?? now,
      lastVerifiedAt: now,
    }

    const idx = this.instances.findIndex(
      (item) => item.id === record.id || item.origin === record.origin,
    )
    if (idx >= 0) this.instances[idx] = record
    else this.instances.push(record)
    if (!this.accounts.has(record.id)) this.accounts.set(record.id, emptySession(record.id))

    this.probes.delete(normalizedOrigin)
    if (input.activate !== false) {
      if (this.activeInstanceId !== record.id) this.tokens.delete(this.activeInstanceId)
      this.activeInstanceId = record.id
    }
    this.saveRegistry()
    this.emit()
    return { ok: true, instance: { ...record }, snapshot: this.snapshot() }
  }

  async switchInstance(targetId: string): Promise<SwitchInstanceResult> {
    const policy = this.effectivePolicy()
    if (targetId === OFFICIAL_INSTANCE_ID) {
      if (
        !policy.allowPersonalSpace ||
        this.options.managedPolicy?.disallowPersonalSpace === true
      ) {
        return { ok: false, code: 'personal-space-disabled', reason: policy.blockedReason }
      }
      if (policy.managedLocked && (policy.lockedInstanceOrigin || policy.lockedInstanceId)) {
        return { ok: false, code: 'managed-locked', reason: policy.blockedReason }
      }
      this.tokens.delete(this.activeInstanceId)
      this.activeInstanceId = OFFICIAL_INSTANCE_ID
      this.saveRegistry()
      this.emit()
      return { ok: true, snapshot: this.snapshot() }
    }

    const target = this.instances.find((item) => item.id === targetId)
    if (!target) return { ok: false, code: 'not-found' }

    const nextPolicy = evaluateEffectivePolicy({
      activeInstance: target,
      managedPolicy: this.options.managedPolicy ?? null,
      managedPolicyUnreadable: this.options.managedPolicyUnreadable === true,
      clientVersion: this.options.clientVersion,
      now: this.now(),
    })
    if (nextPolicy.blockedReason === 'managed-instance-mismatch') {
      return { ok: false, code: 'managed-locked', reason: nextPolicy.blockedReason }
    }

    if (this.activeInstanceId !== target.id) this.tokens.delete(this.activeInstanceId)
    this.activeInstanceId = target.id
    this.saveRegistry()
    this.emit()
    return { ok: true, snapshot: this.snapshot() }
  }

  async removeInstance(instanceId: string): Promise<{ ok: boolean; snapshot: InstancesSnapshot }> {
    const target = this.instances.find((item) => item.id === instanceId)
    if (!target || target.managedLocked) return { ok: false, snapshot: this.snapshot() }

    this.tokens.delete(instanceId)
    this.accounts.delete(instanceId)
    try {
      this.storage?.removeItem(accountStorageKey(target.storageKey))
    } catch {
      // Ignore storage errors.
    }
    this.instances = this.instances.filter((item) => item.id !== instanceId)
    if (this.activeInstanceId === instanceId) {
      this.activeInstanceId =
        this.options.managedPolicy?.disallowPersonalSpace === true
          ? (this.instances[0]?.id ?? OFFICIAL_INSTANCE_ID)
          : OFFICIAL_INSTANCE_ID
    }
    this.saveRegistry()
    this.emit()
    return { ok: true, snapshot: this.snapshot() }
  }

  getAccessToken(instanceId: string): string | null {
    const entry = this.tokens.get(instanceId)
    if (!entry) return null
    if (this.now() >= entry.expiresAt) {
      this.tokens.delete(instanceId)
      const current = this.accounts.get(instanceId)
      if (current && current.state === 'signed-in') {
        this.accounts.set(instanceId, { ...current, state: 'expired', expiresAt: null })
        this.emit()
      }
      return null
    }
    return entry.accessToken
  }

  async signIn(instanceId: string): Promise<InstancesSnapshot> {
    const instance = this.instances.find((item) => item.id === instanceId)
    if (!instance) return this.snapshot()
    const oidc = instance.identityProviders.find(
      (p): p is { type: 'oidc'; issuer: string; start: string } => p.type === 'oidc',
    )
    if (!oidc) return this.snapshot()

    const verifier = randomBase64Url(32)
    const state = randomBase64Url(24)
    const challenge = await s256Challenge(verifier)
    const pageOrigin =
      this.options.pageOrigin?.() ?? (typeof location !== 'undefined' ? location.origin : '')
    const redirectUri = `${pageOrigin}/signin/callback`
    const loc =
      this.options.pageLocation?.() ??
      (typeof location !== 'undefined'
        ? { pathname: location.pathname, search: location.search, hash: location.hash }
        : { pathname: '/', search: '', hash: '' })

    const pending: PendingWebOidc = {
      instanceId: instance.id,
      origin: instance.origin,
      state,
      verifier,
      redirectUri,
      back: `${loc.pathname}${loc.search}`,
      createdAt: this.now(),
    }
    try {
      this.sessionStore?.setItem(PENDING_OIDC_KEY, JSON.stringify(pending))
    } catch {
      // Ignore storage failure.
    }

    this.accounts.set(instance.id, {
      ...(this.accounts.get(instance.id) ?? emptySession(instance.id)),
      state: 'signing-in',
      failure: null,
    })
    this.emit()

    const startUrl = buildInstanceOidcStartUrl({
      origin: instance.origin,
      startPath: oidc.start,
      clientId: WEB_CLIENT_ID,
      clientVersion: this.options.clientVersion,
      redirectUri,
      codeChallenge: challenge,
      state,
    })
    if (this.options.navigate) {
      this.options.navigate(startUrl)
    } else if (typeof location !== 'undefined') {
      location.assign(startUrl)
    }
    return this.snapshot()
  }

  /** Completes a pending web OIDC callback using the stored state and verifier. */
  async completeOidcCallback(searchParams: URLSearchParams): Promise<boolean> {
    let pending: PendingWebOidc | null = null
    try {
      const raw = this.sessionStore?.getItem(PENDING_OIDC_KEY)
      this.sessionStore?.removeItem(PENDING_OIDC_KEY)
      if (raw) pending = JSON.parse(raw) as PendingWebOidc
    } catch {
      return false
    }
    if (!pending) return false

    const instance = this.instances.find(
      (item) => item.id === pending!.instanceId && item.origin === pending!.origin,
    )
    if (!instance) return false

    const returnedState = searchParams.get('state')
    const code = searchParams.get('code')
    if (!returnedState || returnedState !== pending.state || !code) return false

    const tokenRes = await this.fetcher(`${instance.origin}${instance.endpoints.token}`, {
      method: 'POST',
      headers: { accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: WEB_CLIENT_ID,
        redirect_uri: pending.redirectUri,
        code,
        code_verifier: pending.verifier,
      }),
      redirect: 'error',
    })
    const tokenBody = await readJsonSafe(tokenRes)
    if (!tokenRes.ok || !tokenBody) return false
    const accessToken = typeof tokenBody.access_token === 'string' ? tokenBody.access_token : ''
    const expiresIn = typeof tokenBody.expires_in === 'number' ? tokenBody.expires_in : 0
    if (!accessToken || expiresIn <= 0) return false
    const expiresAt = this.now() + Math.min(expiresIn, MAX_SELF_HOSTED_LIFETIME_SEC) * 1000

    const meRes = await this.fetcher(`${instance.origin}${instance.endpoints.me}`, {
      method: 'GET',
      headers: { accept: 'application/json', authorization: `Bearer ${accessToken}` },
      redirect: 'error',
    })
    const meBody = await readJsonSafe(meRes)
    if (!meRes.ok || !meBody || meBody.instanceId !== instance.id) return false
    const acct = isRecord(meBody.account) ? meBody.account : null
    const accountId = typeof acct?.id === 'string' ? acct.id : ''
    if (!accountId) return false

    const rawName = typeof acct?.name === 'string' ? acct.name.trim() : ''
    const rawEmail = typeof acct?.email === 'string' ? acct.email.trim() : ''
    const safeEmail = rawEmail && !rawEmail.toLowerCase().endsWith('.invalid') ? rawEmail : null

    this.tokens.set(instance.id, { accessToken, expiresAt })
    try {
      this.storage?.setItem(
        accountStorageKey(instance.storageKey),
        JSON.stringify({
          instanceId: instance.id,
          origin: instance.origin,
          accountId,
          instanceAdmin: acct?.instanceAdmin === true,
          name: rawName || null,
          email: safeEmail,
        }),
      )
    } catch {
      // Ignore storage error.
    }

    this.accounts.set(instance.id, {
      instanceId: instance.id,
      state: 'signed-in',
      account: {
        id: accountId,
        instanceAdmin: acct?.instanceAdmin === true,
        name: rawName || null,
        email: safeEmail,
        avatar: null,
      },
      expiresAt,
      failure: null,
    })
    this.emit()
    return true
  }

  cancelSignIn(instanceId: string): InstancesSnapshot {
    try {
      this.sessionStore?.removeItem(PENDING_OIDC_KEY)
    } catch {
      // Ignore.
    }
    const prev = this.accounts.get(instanceId)
    if (prev?.state === 'signing-in') {
      this.accounts.set(instanceId, {
        ...prev,
        state: prev.account ? 'expired' : 'signed-out',
        failure: null,
      })
      this.emit()
    }
    return this.snapshot()
  }

  async signOut(instanceId: string): Promise<InstancesSnapshot> {
    const instance = this.instances.find((item) => item.id === instanceId)
    if (!instance) return this.snapshot()
    const mem = this.tokens.get(instanceId)
    if (mem) {
      await this.fetcher(`${instance.origin}${instance.endpoints.revoke}`, {
        method: 'POST',
        body: new URLSearchParams({ client_id: WEB_CLIENT_ID, token: mem.accessToken }),
        redirect: 'error',
      }).catch(() => undefined)
    }
    this.tokens.delete(instanceId)
    try {
      this.storage?.removeItem(accountStorageKey(instance.storageKey))
    } catch {
      // Ignore.
    }
    this.accounts.set(instanceId, emptySession(instanceId))
    this.emit()
    return this.snapshot()
  }

  async checkSession(instanceId: string): Promise<InstancesSnapshot> {
    const instance = this.instances.find((item) => item.id === instanceId)
    if (!instance) return this.snapshot()
    const token = this.getAccessToken(instanceId)
    if (!token) return this.snapshot()
    try {
      const res = await this.fetcher(`${instance.origin}${instance.endpoints.me}`, {
        method: 'GET',
        headers: { accept: 'application/json', authorization: `Bearer ${token}` },
        redirect: 'error',
      })
      if (res.status === 401) {
        this.tokens.delete(instanceId)
        const prev = this.accounts.get(instanceId)
        if (prev) this.accounts.set(instanceId, { ...prev, state: 'expired', expiresAt: null })
        this.emit()
      } else if (res.status === 403) {
        this.tokens.delete(instanceId)
        const prev = this.accounts.get(instanceId)
        if (prev) {
          this.accounts.set(instanceId, {
            ...prev,
            state: 'disabled',
            expiresAt: null,
            failure: 'disabled',
          })
        }
        this.emit()
      }
    } catch {
      // Leave current state on transient network failure.
    }
    return this.snapshot()
  }

  private async resolveInvite(rawLink: string): Promise<
    | {
        ok: true
        token: string
        origin: string
        instanceId: string
        instanceName: string
        egress: 'hosted' | 'internal'
        bearer: string
      }
    | {
        ok: false
        code: InviteActionErrorCode
        origin?: string
        instanceId?: string
        instanceName?: string
      }
  > {
    const parsed = parseTeamInviteLink(rawLink)
    if (!parsed) return { ok: false, code: 'invalid-link' }

    const officialOrigin = normalizeInstanceOrigin(this.options.officialAccountOrigin)
    if (officialOrigin && parsed.origin === officialOrigin) {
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
      return {
        ok: true,
        token: parsed.token,
        origin: parsed.origin,
        instanceId: OFFICIAL_INSTANCE_ID,
        instanceName: 'Yuyu Code',
        egress: 'hosted',
        bearer,
      }
    }

    const instance = this.instances.find((item) => item.origin === parsed.origin)
    if (!instance) return { ok: false, code: 'needs-server', origin: parsed.origin }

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
      bearer,
    }
  }

  async previewInvite(rawLink: string): Promise<InvitePreviewResult> {
    const resolved = await this.resolveInvite(rawLink)
    if (!resolved.ok) return resolved
    try {
      const res = await this.fetcher(`${resolved.origin}/api/v1/team-invites/preview`, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          authorization: `Bearer ${resolved.bearer}`,
        },
        body: JSON.stringify({ token: resolved.token }),
        redirect: 'error',
      })
      const body = await readJsonSafe(res)
      if (!res.ok || !body) {
        return {
          ok: false,
          code: res.status === 401 ? 'needs-sign-in' : res.status === 403 ? 'forbidden' : 'expired',
          origin: resolved.origin,
          instanceId: resolved.instanceId,
          instanceName: resolved.instanceName,
        }
      }
      const preview: TeamInvitePreview = {
        origin: resolved.origin,
        instanceId: resolved.instanceId,
        instanceName: resolved.instanceName,
        egress: resolved.egress,
        teamId: String(body.teamId ?? ''),
        teamName: String(body.teamName ?? ''),
        inviterId: String(body.inviterId ?? ''),
        inviterName: typeof body.inviterName === 'string' ? body.inviterName : null,
        projectId: typeof body.projectId === 'string' ? body.projectId : null,
        projectCode: typeof body.projectCode === 'string' ? body.projectCode : null,
        projectName: typeof body.projectName === 'string' ? body.projectName : null,
        recovery:
          body.recovery === 'company'
            ? 'company'
            : body.recovery === 'members-only'
              ? 'members-only'
              : null,
        expiresAt: String(body.expiresAt ?? ''),
        retentionDays: null,
      }
      if (!preview.teamId || !preview.teamName || !preview.expiresAt) {
        return { ok: false, code: 'service', origin: resolved.origin }
      }
      return { ok: true, preview }
    } catch {
      return { ok: false, code: 'network', origin: resolved.origin }
    }
  }

  async claimInvite(rawLink: string): Promise<InviteClaimResult> {
    const resolved = await this.resolveInvite(rawLink)
    if (!resolved.ok) return resolved
    try {
      const res = await this.fetcher(`${resolved.origin}/api/v1/team-invites/claim`, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          authorization: `Bearer ${resolved.bearer}`,
        },
        body: JSON.stringify({ token: resolved.token }),
        redirect: 'error',
      })
      const body = await readJsonSafe(res)
      if (!res.ok || !body) {
        return {
          ok: false,
          code:
            res.status === 401
              ? 'needs-sign-in'
              : res.status === 409
                ? 'already-member'
                : 'expired',
          origin: resolved.origin,
          instanceId: resolved.instanceId,
        }
      }
      const status = body.status === 'active' || body.status === 'pending' ? body.status : null
      const teamId = typeof body.teamId === 'string' ? body.teamId : ''
      if (!status || !teamId) return { ok: false, code: 'service', origin: resolved.origin }
      return { ok: true, status, teamId, instanceId: resolved.instanceId }
    } catch {
      return { ok: false, code: 'network', origin: resolved.origin }
    }
  }

  async declineInvite(rawLink: string): Promise<InviteDeclineResult> {
    const resolved = await this.resolveInvite(rawLink)
    if (!resolved.ok) return { ok: false, code: resolved.code }
    try {
      const res = await this.fetcher(`${resolved.origin}/api/v1/team-invites/decline`, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          authorization: `Bearer ${resolved.bearer}`,
        },
        body: JSON.stringify({ token: resolved.token }),
        redirect: 'error',
      })
      return res.ok ? { ok: true } : { ok: false, code: 'service' }
    } catch {
      return { ok: false, code: 'network' }
    }
  }
}
