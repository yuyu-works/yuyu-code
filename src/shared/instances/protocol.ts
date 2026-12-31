// Pure protocol parsing and validation for C1 instance discovery, version floors,
// certificate fingerprints, config imports, and team invite links.

import { fingerprint, parseInvite } from '../team-crypto/identity'
import { validKEMKey, validSigningKey } from '../team-crypto/suite'
import type {
  CertificateComparison,
  CertificateSummary,
  CertificateTrustRecord,
  InstanceCompanyRecoveryKey,
  InstanceDiscoveryDocument,
  InstanceEgress,
  InstanceEndpoints,
  InstanceIdentityProvider,
  InstanceMode,
  InstancePolicyDocument,
  InstanceRecovery,
  ManagedDevicePolicy,
  SavedInstanceRecord,
  ServerProbeErrorCode,
} from './types'

/** Company servers a client saves at most, the same on every client. The official service is extra. */
export const MAX_COMPANY_SERVERS = 31

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const STRICT_SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/
const SHA256_HEX_RE = /^[0-9a-f]{64}$/
const HOSTED_PROVIDERS = new Set(['email', 'github', 'google', 'apple'])
const MAX_URL_LENGTH = 2048
const MAX_NAME_LENGTH = 120
const MAX_ARRAY_ITEMS = 64

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cleanText(value: unknown, maxLen: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > maxLen) return null
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return null
  }
  return trimmed
}

function isSafeRelativePath(value: unknown): value is string {
  if (typeof value !== 'string') return false
  if (!value.startsWith('/') || value.startsWith('//')) return false
  if (value.length > 512 || value.includes('\\') || value.includes('?') || value.includes('#')) {
    return false
  }
  const segments = value.split('/')
  if (segments.some((seg) => seg === '..' || seg === '.')) return false
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x20 || code === 0x7f) return false
  }
  return true
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return lower === '127.0.0.1' || lower === 'localhost' || lower === '[::1]' || lower === '::1'
}

export interface NormalizeOriginOptions {
  /** Only for isolated local tests; production requires HTTPS. */
  allowLoopbackHttp?: boolean
}

/** Bare hostnames (e.g. `yuyu.company.example`) default to https:// for convenience. */
function parseAddress(trimmed: string): URL | null {
  if (!trimmed || trimmed.length > MAX_URL_LENGTH || /\s/.test(trimmed)) return null
  const parsed = URL.parse(
    /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`,
  )
  // URL also takes the `{"origin"` of cut-off setup text for a host, which would then be contacted.
  return parsed && /^(?:[a-z\d._-]+|\[[a-f\d:]+\])$/.test(parsed.hostname) ? parsed : null
}

/**
 * Normalizes a server address into a canonical origin (`https://host[:port]`), rejecting
 * credentials, non-root paths, query strings, fragments, and plaintext non-loopback HTTP.
 */
export function normalizeInstanceOrigin(
  raw: string,
  options?: NormalizeOriginOptions,
): string | null {
  const parsed = parseAddress(raw.trim())
  if (!parsed) return null
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null
  if (parsed.pathname !== '/' && parsed.pathname !== '') return null
  if (parsed.protocol === 'https:') {
    const port = parsed.port && parsed.port !== '443' ? `:${parsed.port}` : ''
    return `https://${parsed.hostname.toLowerCase()}${port}`
  }
  if (
    options?.allowLoopbackHttp &&
    parsed.protocol === 'http:' &&
    isLoopbackHost(parsed.hostname)
  ) {
    const port = parsed.port && parsed.port !== '80' ? `:${parsed.port}` : ''
    return `http://${parsed.hostname.toLowerCase()}${port}`
  }
  return null
}

/** What to tell the user about text that is neither a server address nor setup text. */
export function serverAddressError(raw: string): ServerProbeErrorCode {
  const trimmed = raw.trim()
  if (trimmed.startsWith('{') || /^yuyu:\/\//i.test(trimmed)) return 'invalid-config'
  if (/^http:\/\//i.test(trimmed)) return 'http-not-allowed'
  // An https address is refused only for what surrounds its origin: a path, a query or a user name.
  return parseAddress(trimmed)?.protocol === 'https:' ? 'has-path' : 'invalid-url'
}

/** Parses three-part numeric semver (`major.minor.patch`) into integers, or null. */
export function parseClientVersion(
  version: string,
  strict = false,
): [number, number, number] | null {
  const match = (strict ? STRICT_SEMVER_RE : SEMVER_RE).exec(version.trim())
  if (!match) return null
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return null
  }
  return [major, minor, patch]
}

/**
 * Compares two client versions numerically by `major.minor.patch`.
 * Returns negative if `current < minimum`, 0 if equal, positive if greater, or null if malformed.
 */
export function compareClientVersions(current: string, minimum: string): number | null {
  const a = parseClientVersion(current, false)
  const b = parseClientVersion(minimum, true)
  if (!a || !b) return null
  if (a[0] !== b[0]) return a[0] - b[0]
  if (a[1] !== b[1]) return a[1] - b[1]
  return a[2] - b[2]
}

function parseStringList(value: unknown, maxLen = 256): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_ARRAY_ITEMS) return null
  const out: string[] = []
  for (const item of value) {
    const text = cleanText(item, maxLen)
    if (!text) return null
    out.push(text)
  }
  return out
}

function parseOptionalBool(value: unknown): boolean | undefined | 'invalid' {
  if (value === undefined) return undefined
  return typeof value === 'boolean' ? value : 'invalid'
}

/** Discovery uses canonical origins, not the more forgiving addresses people can type. */
function isRelayOrigin(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 256) return false
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.origin !== value || url.port === '0') return false
  const host = url.hostname
  if (host === 'localhost' || host.endsWith('.localhost')) return false
  if (host.startsWith('[')) return /^\[f[cd][\da-f]{2}:/.test(host)
  if (/^[\d.]+$/.test(host)) return /^(?:10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\./.test(host)
  return host.split('.').every((part) => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/.test(part))
}

export function parsePolicyDocument(raw: unknown): InstancePolicyDocument | null {
  if (!isRecord(raw)) return null
  const policyVersion = raw.policyVersion
  if (
    typeof policyVersion !== 'number' ||
    !Number.isSafeInteger(policyVersion) ||
    policyVersion < 1
  ) {
    return null
  }
  const expiresAt = raw.expiresAt
  if (expiresAt !== undefined) {
    if (typeof expiresAt !== 'string' || !Number.isFinite(Date.parse(expiresAt))) return null
  }
  const boolFields = [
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
  ] as const
  const doc: InstancePolicyDocument = {
    policyVersion,
    ...(typeof expiresAt === 'string' ? { expiresAt } : {}),
  }
  for (const field of boolFields) {
    const parsed = parseOptionalBool(raw[field])
    if (parsed === 'invalid') return null
    if (parsed !== undefined) doc[field] = parsed
  }
  if (raw.minimumClientVersion !== undefined) {
    if (
      typeof raw.minimumClientVersion !== 'string' ||
      !parseClientVersion(raw.minimumClientVersion, true)
    ) {
      return null
    }
    doc.minimumClientVersion = raw.minimumClientVersion.trim()
  }
  if (raw.allowedModelEndpoints !== undefined) {
    const list = parseStringList(raw.allowedModelEndpoints)
    if (!list) return null
    doc.allowedModelEndpoints = list
  }
  if (raw.allowedGitHosts !== undefined) {
    const list = parseStringList(raw.allowedGitHosts)
    if (!list) return null
    doc.allowedGitHosts = list
  }
  if (raw.allowedRelayOrigins !== undefined) {
    const list = raw.allowedRelayOrigins
    if (
      !Array.isArray(list) ||
      list.length > 32 ||
      !list.every(isRelayOrigin) ||
      new Set(list).size !== list.length
    )
      return null
    doc.allowedRelayOrigins = [...list]
  }
  if (raw.requiredCapabilities !== undefined) {
    const list = parseStringList(raw.requiredCapabilities, 64)
    if (!list) return null
    doc.requiredCapabilities = list
  }
  if (raw.retentionDays !== undefined) {
    if (!isRecord(raw.retentionDays)) return null
    const { tasks, audit } = raw.retentionDays
    if (
      typeof tasks !== 'number' ||
      !Number.isSafeInteger(tasks) ||
      tasks < 1 ||
      typeof audit !== 'number' ||
      !Number.isSafeInteger(audit) ||
      audit < 1
    ) {
      return null
    }
    doc.retentionDays = { tasks, audit }
  }
  return doc
}

export function parseManagedDevicePolicy(
  raw: unknown,
  options?: NormalizeOriginOptions,
): ManagedDevicePolicy | null {
  if (!isRecord(raw)) return null
  if (raw.schemaVersion !== 1) return null
  const base = parsePolicyDocument(raw)
  if (!base) return null
  const out: ManagedDevicePolicy = {
    schemaVersion: 1,
    ...base,
  }
  if (raw.lockedInstanceOrigin !== undefined) {
    if (typeof raw.lockedInstanceOrigin !== 'string') return null
    const origin = normalizeInstanceOrigin(raw.lockedInstanceOrigin, options)
    if (!origin) return null
    out.lockedInstanceOrigin = origin
  }
  if (raw.lockedInstanceId !== undefined) {
    if (typeof raw.lockedInstanceId !== 'string' || !UUID_RE.test(raw.lockedInstanceId)) {
      return null
    }
    out.lockedInstanceId = raw.lockedInstanceId
  }
  if (raw.lockedInstanceName !== undefined) {
    const name = cleanText(raw.lockedInstanceName, MAX_NAME_LENGTH)
    if (!name) return null
    out.lockedInstanceName = name
  }
  if (raw.lockedCertificateSha256 !== undefined) {
    if (typeof raw.lockedCertificateSha256 !== 'string') return null
    const hex = normalizeFingerprintInput(raw.lockedCertificateSha256)
    if (!hex) return null
    out.lockedCertificateSha256 = hex
  }
  return out
}

export function isValidInstanceId(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value)
}

export type EndpointsParseResult =
  | { ok: true; endpoints: InstanceEndpoints }
  | { ok: false; code: 'invalid-discovery' | 'origin-mismatch'; reason: string }

/** Validates discovery or persisted endpoints against the expected canonical instance origin. */
export function parseInstanceEndpoints(
  raw: unknown,
  expectedOrigin: string,
  options?: NormalizeOriginOptions,
): EndpointsParseResult {
  if (!isRecord(raw)) {
    return { ok: false, code: 'invalid-discovery', reason: 'Missing endpoints object' }
  }
  const accountOrigin =
    typeof raw.account === 'string' ? normalizeInstanceOrigin(raw.account, options) : null
  if (!accountOrigin) {
    return { ok: false, code: 'invalid-discovery', reason: 'Invalid endpoints.account' }
  }
  const normalizedExpected = normalizeInstanceOrigin(expectedOrigin, options)
  if (!normalizedExpected || accountOrigin !== normalizedExpected) {
    return {
      ok: false,
      code: 'origin-mismatch',
      reason: `Instance endpoints.account (${accountOrigin}) does not match trusted origin (${expectedOrigin})`,
    }
  }
  const { token, revoke, me } = raw
  if (!isSafeRelativePath(token) || !isSafeRelativePath(revoke) || !isSafeRelativePath(me)) {
    return {
      ok: false,
      code: 'invalid-discovery',
      reason: 'Instance endpoints must be same-origin relative paths',
    }
  }
  return { ok: true, endpoints: { account: accountOrigin, token, revoke, me } }
}

/** Validates discovery or persisted identity providers (ensuring OIDC start paths stay same-origin). */
export function parseInstanceIdentityProviders(
  raw: unknown,
  mode: InstanceMode,
  options?: NormalizeOriginOptions,
): { ok: true; providers: InstanceIdentityProvider[] } | { ok: false; reason: string } {
  if (!Array.isArray(raw) || raw.length > MAX_ARRAY_ITEMS) {
    return { ok: false, reason: 'Invalid identityProviders list' }
  }
  const identityProviders: InstanceIdentityProvider[] = []
  for (const item of raw) {
    if (!isRecord(item) || typeof item.type !== 'string') {
      return { ok: false, reason: 'Malformed identity provider entry' }
    }
    if (item.type === 'oidc') {
      const issuer = typeof item.issuer === 'string' ? cleanText(item.issuer, MAX_URL_LENGTH) : null
      const parsedIssuer = issuer ? URL.parse(issuer) : null
      const validIssuer =
        parsedIssuer &&
        (parsedIssuer.protocol === 'https:' ||
          (options?.allowLoopbackHttp &&
            parsedIssuer.protocol === 'http:' &&
            isLoopbackHost(parsedIssuer.hostname))) &&
        !parsedIssuer.username &&
        !parsedIssuer.password &&
        !parsedIssuer.search &&
        !parsedIssuer.hash
      if (!issuer || !validIssuer || !isSafeRelativePath(item.start)) {
        return { ok: false, reason: 'Invalid OIDC provider definition' }
      }
      identityProviders.push({ type: 'oidc', issuer, start: item.start })
    } else if (HOSTED_PROVIDERS.has(item.type)) {
      identityProviders.push({
        type: item.type as 'email' | 'github' | 'google' | 'apple',
      })
    } else {
      return { ok: false, reason: `Unknown provider type: ${item.type}` }
    }
  }
  if (mode === 'self-hosted' && !identityProviders.some((p) => p.type === 'oidc')) {
    return { ok: false, reason: 'Self-hosted instance must advertise an OIDC provider' }
  }
  return { ok: true, providers: identityProviders }
}

export type DiscoveryParseResult =
  | { ok: true; document: InstanceDiscoveryDocument }
  | { ok: false; code: 'invalid-discovery' | 'origin-mismatch'; reason: string }

/**
 * Validates `GET /api/v1/instance` strictly against the C1 native protocol contract and verifies
 * that `endpoints.account` matches `expectedOrigin` exactly.
 */
export function parseInstanceDiscovery(
  raw: unknown,
  expectedOrigin: string,
  options?: NormalizeOriginOptions,
): DiscoveryParseResult {
  if (!isRecord(raw)) {
    return { ok: false, code: 'invalid-discovery', reason: 'Discovery response is not an object' }
  }
  if (raw.schemaVersion !== 1) {
    return { ok: false, code: 'invalid-discovery', reason: 'Unsupported discovery schemaVersion' }
  }
  if (typeof raw.instanceId !== 'string' || !UUID_RE.test(raw.instanceId)) {
    return { ok: false, code: 'invalid-discovery', reason: 'Invalid instanceId UUID' }
  }
  const mode = raw.mode
  if (mode !== 'hosted' && mode !== 'self-hosted') {
    return { ok: false, code: 'invalid-discovery', reason: 'Invalid instance mode' }
  }
  const name = cleanText(raw.name, MAX_NAME_LENGTH)
  if (!name) {
    return { ok: false, code: 'invalid-discovery', reason: 'Missing instance name' }
  }
  const egress = raw.egress
  if (egress !== 'hosted' && egress !== 'internal') {
    return { ok: false, code: 'invalid-discovery', reason: 'Invalid egress policy' }
  }
  const recovery = raw.recovery
  if (recovery !== 'members-only' && recovery !== 'company-optional') {
    return { ok: false, code: 'invalid-discovery', reason: 'Invalid recovery policy' }
  }
  // Hosted installations never advertise company recovery escrow.
  if (mode === 'hosted' && recovery !== 'members-only') {
    return {
      ok: false,
      code: 'invalid-discovery',
      reason: 'Hosted instances cannot declare company recovery',
    }
  }
  if (
    typeof raw.minimumClientVersion !== 'string' ||
    !parseClientVersion(raw.minimumClientVersion, true)
  ) {
    return { ok: false, code: 'invalid-discovery', reason: 'Invalid minimumClientVersion' }
  }
  const modules = parseStringList(raw.modules, 64)
  if (!modules || !modules.includes('account')) {
    return { ok: false, code: 'invalid-discovery', reason: 'Missing account module' }
  }
  const parsedEndpoints = parseInstanceEndpoints(raw.endpoints, expectedOrigin, options)
  if (!parsedEndpoints.ok) return parsedEndpoints
  const endpoints = parsedEndpoints.endpoints

  const parsedProviders = parseInstanceIdentityProviders(
    raw.identityProviders,
    mode as InstanceMode,
    options,
  )
  if (!parsedProviders.ok) {
    return { ok: false, code: 'invalid-discovery', reason: parsedProviders.reason }
  }
  const identityProviders = parsedProviders.providers

  let policy: InstancePolicyDocument | undefined
  if (raw.policy !== undefined) {
    const parsedPolicy = parsePolicyDocument(raw.policy)
    if (!parsedPolicy) {
      return { ok: false, code: 'invalid-discovery', reason: 'Malformed instance policy document' }
    }
    policy = parsedPolicy
  }

  let receiptPk: string | undefined
  if (raw.receiptPk !== undefined) {
    const parsedKey = parseReceiptSigningKey(raw.receiptPk)
    if (!parsedKey) {
      return { ok: false, code: 'invalid-discovery', reason: 'Invalid receiptPk' }
    }
    receiptPk = parsedKey
  }

  let receiptVerifyKeys: string[] | undefined
  if (raw.receiptVerifyKeys !== undefined) {
    const parsedKeys = parseReceiptVerifyKeyList(raw.receiptVerifyKeys)
    if (!parsedKeys) {
      return { ok: false, code: 'invalid-discovery', reason: 'Invalid receiptVerifyKeys' }
    }
    receiptVerifyKeys = parsedKeys
  }

  let companyRecoveryKey: InstanceCompanyRecoveryKey | undefined
  if (raw.companyRecoveryKey !== undefined) {
    if (mode !== 'self-hosted' || recovery !== 'company-optional') {
      return {
        ok: false,
        code: 'invalid-discovery',
        reason: 'companyRecoveryKey is only allowed for self-hosted company-optional instances',
      }
    }
    const parsedCompany = parseCompanyRecoveryKey(raw.companyRecoveryKey)
    if (!parsedCompany) {
      return { ok: false, code: 'invalid-discovery', reason: 'Invalid companyRecoveryKey' }
    }
    companyRecoveryKey = parsedCompany
  }

  return {
    ok: true,
    document: {
      schemaVersion: 1,
      instanceId: raw.instanceId,
      mode: mode as InstanceMode,
      name,
      identityProviders,
      endpoints,
      minimumClientVersion: raw.minimumClientVersion,
      modules,
      egress: egress as InstanceEgress,
      recovery: recovery as InstanceRecovery,
      ...(receiptPk ? { receiptPk } : {}),
      ...(receiptVerifyKeys ? { receiptVerifyKeys } : {}),
      ...(companyRecoveryKey ? { companyRecoveryKey } : {}),
      ...(policy ? { policy } : {}),
      // A kind of renewal this app does not know is one it cannot do, not a broken server.
      ...(isRecord(raw.session) && raw.session.renewal === 'idp'
        ? { session: { renewal: 'idp' } }
        : {}),
    },
  }
}

/** Decodes a canonical 44-char standard base64 string into 32 bytes, or returns null. */
export function decodeCanonicalBase64Key32(raw: unknown): Uint8Array | null {
  if (typeof raw !== 'string' || raw.length !== 44 || !/^[A-Za-z0-9+/]{43}=$/.test(raw)) {
    return null
  }
  try {
    const bin = atob(raw)
    if (bin.length !== 32) return null
    const out = new Uint8Array(32)
    for (let i = 0; i < 32; i++) out[i] = bin.charCodeAt(i)
    if (btoa(bin) !== raw) return null
    return out
  } catch {
    return null
  }
}

/** Validates a canonical base64 Ed25519 receipt verification public key against prime-order checks. */
export function parseReceiptSigningKey(raw: unknown): string | null {
  const key = decodeCanonicalBase64Key32(raw)
  if (!key || !validSigningKey(key)) return null
  return raw as string
}

/** Validates an array of historical receipt verification public keys. */
export function parseReceiptVerifyKeyList(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_ARRAY_ITEMS) return null
  const out: string[] = []
  for (const item of raw) {
    const key = parseReceiptSigningKey(item)
    if (!key) return null
    out.push(key)
  }
  return out
}

/** Validates discovery `companyRecoveryKey` public keys and recomputes its 6-group fingerprint. */
export function parseCompanyRecoveryKey(raw: unknown): InstanceCompanyRecoveryKey | null {
  if (!isRecord(raw)) return null
  const sign = decodeCanonicalBase64Key32(raw.signPk)
  const kem = decodeCanonicalBase64Key32(raw.kemPk)
  if (!sign || !kem || !validSigningKey(sign) || !validKEMKey(kem)) return null
  if (typeof raw.fingerprint !== 'string') return null
  const expected = fingerprint({ sign, kem })
  if (raw.fingerprint !== expected) return null
  return {
    signPk: raw.signPk as string,
    kemPk: raw.kemPk as string,
    fingerprint: expected,
  }
}

export interface ParsedNativeTeamInviteDeepLink {
  instanceId: string
  token: string
  method: 3 | 4
  secret?: string
  seq?: number
  hash?: string
  rawFragment: string
}

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/**
 * Parses a native deep-link team invite (`yuyu://team/invite/<instanceId>#<token>[.<v>.<seq>.<hash>]`).
 * Only 1-part (method 4 SAS) and 4-part (method 3 directed link verification) fragments are accepted.
 */
export function parseNativeTeamInviteDeepLink(raw: string): ParsedNativeTeamInviteDeepLink | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > MAX_URL_LENGTH || /\s/.test(trimmed)) return null
  const match = /^yuyu:\/\/team\/invite\/([0-9a-f-]{36})#([^\s]+)$/.exec(trimmed)
  if (!match) return null
  const instanceId = match[1]!
  const rawFragment = match[2]!
  if (!UUID_V4_RE.test(instanceId)) return null
  const parts = rawFragment.split('.')
  if (parts.length !== 1 && parts.length !== 4) return null
  try {
    const parsed = parseInvite(trimmed, instanceId, parts.length === 4)
    if (parsed.method === 3) {
      return {
        instanceId,
        token: parts[0]!,
        method: 3,
        secret: parts[1]!,
        seq: parsed.anchor[0],
        hash: parts[3]!,
        rawFragment,
      }
    }
    return {
      instanceId,
      token: parts[0]!,
      method: 4,
      rawFragment,
    }
  } catch {
    return null
  }
}

/** Normalizes a user-typed or pasted SHA-256 certificate fingerprint into 64 lowercase hex chars. */
export function normalizeFingerprintInput(raw: string): string | null {
  const stripped = raw
    .trim()
    .replace(/^sha-?256\s*[:=]\s*/i, '')
    .replace(/[\s:-]+/g, '')
    .toLowerCase()
  return SHA256_HEX_RE.test(stripped) ? stripped : null
}

/** The 30 digits of a company recovery key's fingerprint, in whatever way they were written down. */
export function companyFingerprintDigits(raw: string): string | null {
  const digits = raw.replace(/\D+/g, '')
  return digits.length === 30 ? digits : null
}

/** The line that marks copied text as coming from a page that shows the server's fingerprint. */
const PAGE_FINGERPRINT_MARK = 'Copied from Yuyu Code, not a fingerprint from IT'

/**
 * Marks a fingerprint the user copies before checking it. Pasted back, it would only compare the
 * server with itself, so `isPageFingerprint` has to recognize it.
 */
export function markPageFingerprint(text: string): string {
  return `${text}\n${PAGE_FINGERPRINT_MARK}`
}

/** Whether pasted text came from the page that shows the fingerprint, instead of from IT. */
export function isPageFingerprint(raw: string): boolean {
  return raw.replace(/\s+/g, ' ').toLowerCase().includes(PAGE_FINGERPRINT_MARK.toLowerCase())
}

/** Formats a 64-char SHA-256 hex digest into two lines of eight 4-char groups. */
export function formatCertificateFingerprintLines(hex: string): [string, string] {
  const normalized = normalizeFingerprintInput(hex) ?? hex.toLowerCase()
  const groups = normalized.match(/.{1,4}/g) ?? [normalized]
  return [groups.slice(0, 8).join(' '), groups.slice(8, 16).join(' ')]
}

/** Formats a short display code for an instance UUID (e.g. `SQ-7F3A-21C9` style or `0000-0001`). */
export function shortInstanceCode(instanceId: string): string {
  const clean = instanceId.replace(/-/g, '').toUpperCase()
  if (clean.length < 12) return instanceId.toUpperCase()
  return `${clean.slice(0, 4)}-${clean.slice(4, 8)}-${clean.slice(-4)}`
}

/** Constant-time style comparison for normalized 64-hex SHA-256 fingerprints. */
export function fingerprintsMatch(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (!a || !b) return false
  const left = normalizeFingerprintInput(a)
  const right = normalizeFingerprintInput(b)
  if (!left || !right || left.length !== right.length) return false
  let diff = 0
  for (let i = 0; i < left.length; i++) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i)
  }
  return diff === 0
}

/**
 * The saved servers within the limit, in their order. No client writes more, so a longer list was
 * edited by hand: the server in use and the ones the company locked stay.
 */
export function withinServerLimit(
  servers: SavedInstanceRecord[],
  activeInstanceId: string,
): SavedInstanceRecord[] {
  const rank = (server: SavedInstanceRecord): number =>
    server.id === activeInstanceId ? 0 : server.managedLocked ? 1 : 2
  const kept = new Set([...servers].sort((a, b) => rank(a) - rank(b)).slice(0, MAX_COMPANY_SERVERS))
  return servers.filter((server) => kept.has(server))
}

/** Classifies a probed peer certificate against validity checks and any previously trusted record. */
export function classifyCertificate(
  cert: CertificateSummary,
  previous: CertificateTrustRecord | null,
): CertificateComparison {
  if (!cert.hostnameMatch) return 'invalid-hostname'
  if (cert.expired) return 'invalid-expired'
  if (cert.notYetValid) return 'invalid-not-yet-valid'
  if (previous) {
    if (fingerprintsMatch(cert.sha256, previous.sha256)) {
      return previous.trustedBy === 'system' && cert.authorized ? 'trusted-system' : 'trusted-pin'
    }
    return 'changed-mismatch'
  }
  return cert.authorized ? 'trusted-system' : 'untrusted-new'
}

/**
 * Parses a team invite link (`https://<host>/team/invite#<token>`).
 * Strict security invariant: token MUST come exclusively from the URL fragment; tokens in
 * query strings or paths are rejected.
 */
export function parseTeamInviteLink(
  raw: string,
  options?: NormalizeOriginOptions,
): { origin: string; token: string } | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > MAX_URL_LENGTH || /\s/.test(trimmed)) return null
  const parsed = URL.parse(trimmed)
  if (!parsed) return null
  if (parsed.username || parsed.password || parsed.search) return null
  const origin = normalizeInstanceOrigin(parsed.origin, options)
  if (!origin) return null
  const path = parsed.pathname.replace(/\/+$/, '')
  if (path !== '/team/invite' && path !== '/join') return null
  const rawHash = parsed.hash.startsWith('#') ? parsed.hash.slice(1) : ''
  // Cloud single-use invite token is 43-char base64url (or general 16..128 base64url token).
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(rawHash)) return null
  return { origin, token: rawHash }
}

/** Strips the fragment token from an invite URL before logging or display. */
export function redactTeamInviteUrl(raw: string): string {
  const parsed = URL.parse(raw.trim())
  if (!parsed) return '<invalid-invite-url>'
  return `${parsed.origin}${parsed.pathname}`
}

export interface ImportedServerConfig {
  origin: string
  fingerprint: string | null
  name: string | null
}

/**
 * Parses a pasted company server configuration snippet (JSON object or `yuyu://server?...` link).
 * Never auto-trusts a server: only extracts canonical origin and optional expected fingerprint
 * to prefill the certificate verification page.
 */
export function parseServerConfigImport(
  raw: string,
  options?: NormalizeOriginOptions,
): ImportedServerConfig | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 8192) return null

  if (trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (!isRecord(parsed)) return null
      const urlValue =
        typeof parsed.origin === 'string'
          ? parsed.origin
          : typeof parsed.url === 'string'
            ? parsed.url
            : typeof parsed.server === 'string'
              ? parsed.server
              : null
      if (!urlValue) return null
      const origin = normalizeInstanceOrigin(urlValue, options)
      if (!origin) return null
      const fpRaw =
        typeof parsed.fingerprint === 'string'
          ? parsed.fingerprint
          : typeof parsed.sha256 === 'string'
            ? parsed.sha256
            : typeof parsed.certificateSha256 === 'string'
              ? parsed.certificateSha256
              : null
      const fingerprint = fpRaw ? normalizeFingerprintInput(fpRaw) : null
      if (fpRaw && !fingerprint) return null
      const name = typeof parsed.name === 'string' ? cleanText(parsed.name, MAX_NAME_LENGTH) : null
      return { origin, fingerprint, name }
    } catch {
      return null
    }
  }

  if (/^yuyu:\/\/server(?:\/add)?\?/i.test(trimmed)) {
    const parsed = URL.parse(trimmed)
    if (!parsed) return null
    const urlValue = parsed.searchParams.get('origin') ?? parsed.searchParams.get('url')
    if (!urlValue) return null
    const origin = normalizeInstanceOrigin(urlValue, options)
    if (!origin) return null
    const fpRaw = parsed.searchParams.get('sha256') ?? parsed.searchParams.get('fingerprint')
    const fingerprint = fpRaw ? normalizeFingerprintInput(fpRaw) : null
    if (fpRaw && !fingerprint) return null
    const nameRaw = parsed.searchParams.get('name')
    const name = nameRaw ? cleanText(nameRaw, MAX_NAME_LENGTH) : null
    return { origin, fingerprint, name }
  }

  return null
}

/** Builds the C1 OIDC sign-in start URL for a self-hosted instance. */
export function buildInstanceOidcStartUrl(params: {
  origin: string
  startPath: string
  clientId: string
  clientVersion: string
  redirectUri: string
  codeChallenge: string
  state: string
  /** Hash of the key that will prove renewals. Only for a server that says it renews sign-ins. */
  bindPkSha256?: string
}): string {
  const url = new URL(params.startPath, `${params.origin}/`)
  url.search = new URLSearchParams({
    client_id: params.clientId,
    client_version: params.clientVersion,
    redirect_uri: params.redirectUri,
    code_challenge_method: 'S256',
    code_challenge: params.codeChallenge,
    state: params.state,
    ...(params.bindPkSha256 ? { bind_pk_sha256: params.bindPkSha256 } : {}),
  }).toString()
  return url.toString()
}
