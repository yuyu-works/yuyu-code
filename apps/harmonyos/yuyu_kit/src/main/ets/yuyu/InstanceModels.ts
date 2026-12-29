// Pure ArkTS models and registry for multi-instance selection (Official Hosted vs Company Server),
// canonical HTTPS origin normalization, GET /api/v1/instance discovery parsing, version floor
// comparison, and deterministic per-instance storage scope keys. Zero platform imports.

import { isForbiddenOwnRelayHost, YUYU_CHINESE_NAME, YUYU_NAME, YUYU_SITE } from './YuyuBrand';
import type { InstanceTrustMode, TrustedCertificateRecord } from './CertificateVerification';
import { decodeBase64, encodeBase64 } from '../crypto/BaseEncoding';
import { isValidTeamSigningKey } from '../crypto/TeamEd25519';

export const OFFICIAL_INSTANCE_ID: string = 'official';
export const OFFICIAL_INSTANCE_ORIGIN: string = YUYU_SITE;
/** Saved as the active server, and used as storage scope, while no server may be used until the user picks one. */
export const RECOVERY_INSTANCE_ID: string = 'recovery-blocked';
export const MAX_SAVED_COMPANY_INSTANCES: number = 31;
export const INSTANCE_DISCOVERY_PATH: string = '/api/v1/instance';
const MAX_RECEIPT_KEYS: number = 64;
export const DEFAULT_TOKEN_PATH: string = '/api/oauth/token';
export const DEFAULT_REVOKE_PATH: string = '/api/oauth/revoke';
export const DEFAULT_ME_PATH: string = '/api/v1/me';
export const DEFAULT_OIDC_START_PATH: string = '/api/auth/oidc/start';

export type InstanceMode = 'hosted' | 'self-hosted';
export type InstanceEgress = 'hosted' | 'internal';
export type InstanceRecovery = 'members-only' | 'company-optional';

export interface InstanceIdentityProvider {
  type: string;
  issuer: string;
  start: string;
}

export interface InstanceEndpoints {
  account: string;
  token: string;
  revoke: string;
  me: string;
}

export interface InstancePolicyDocument {
  minimumClientVersion: string;
  modules: string[];
  egress: InstanceEgress;
  recovery: InstanceRecovery;
  policyVersion: number;
  policyExpiresAtMs: number | null;
  allowOfficialRelay: boolean | null;
  allowPublicMarketplace: boolean | null;
  allowPublicUpdateCheck: boolean | null;
  allowExternalAvatars: boolean | null;
  allowExternalSiteIcons: boolean | null;
  allowVendorPush: boolean | null;
  allowPersonalMode: boolean | null;
  allowedRelayOrigins: string[];
  requiredCapabilities: string[];
}

export interface InstanceDiscoveryDocument {
  schemaVersion: number;
  instanceId: string;
  mode: InstanceMode;
  name: string;
  identityProviders: InstanceIdentityProvider[];
  endpoints: InstanceEndpoints;
  minimumClientVersion: string;
  modules: string[];
  egress: InstanceEgress;
  recovery: InstanceRecovery;
  policy: InstancePolicyDocument;
  /** Whether the server renews sign-ins made with a key of their own. */
  renewsSignIns: boolean;
  /** The keys that sign the receipts of its teams, in base64: the one in use, then those before it. */
  receiptKeys: string[];
}

/** A local directory can be retired without changing the identity the server presents. */
interface InstanceAddress {
  origin: string;
  instanceId: string;
  storageGeneration?: string;
}

export interface SavedInstanceRecord extends InstanceAddress {
  id: string;
  name: string;
  mode: InstanceMode;
  egress: InstanceEgress;
  recovery: InstanceRecovery;
  oidcIssuer: string;
  oidcStartPath: string;
  tokenPath: string;
  revokePath: string;
  mePath: string;
  minimumClientVersion: string;
  modules: string[];
  policy: InstancePolicyDocument;
  certificate: TrustedCertificateRecord | null;
  addedAtMs: number;
  lastCheckedAtMs: number;
}

export interface InstanceRegistrySnapshot {
  activeId: string;
  managedInstanceId: string | null;
  managedOrigin?: string | null;
  instances: SavedInstanceRecord[];
  pendingRemovals?: string[];
  removalInstallations?: Record<string, string>;
  storageGeneration?: string;
  retiredAddresses?: InstanceAddress[];
}

export type OriginParseError =
  | 'empty'
  | 'not_https'
  | 'invalid_url'
  | 'has_credentials'
  | 'has_path_or_query'
  | 'official_domain';

export interface CanonicalOriginOk {
  ok: true;
  origin: string;
  host: string;
  port: number;
}

export interface CanonicalOriginFail {
  ok: false;
  error: OriginParseError;
}

export type CanonicalOriginResult = CanonicalOriginOk | CanonicalOriginFail;

export interface ParsedServerInput {
  originRaw: string;
  suggestedFingerprint: string;
  suggestedName: string;
  fromDeepLink: boolean;
  badConfig: boolean;
}

export type DiscoveryParseError =
  | 'invalid_json'
  | 'unsupported_schema'
  | 'invalid_instance_id'
  | 'invalid_mode'
  | 'invalid_name'
  | 'origin_mismatch'
  | 'invalid_endpoints'
  | 'invalid_providers'
  | 'invalid_version'
  | 'invalid_modules'
  | 'invalid_egress'
  | 'invalid_recovery'
  | 'invalid_policy'
  | 'invalid_receipt_keys'
  | 'hosted_company_recovery_forbidden';

export interface DiscoveryParseOk {
  ok: true;
  document: InstanceDiscoveryDocument;
}

export interface DiscoveryParseFail {
  ok: false;
  error: DiscoveryParseError;
}

export type DiscoveryParseResult = DiscoveryParseOk | DiscoveryParseFail;

export interface UpsertInstanceOk {
  ok: true;
  record: SavedInstanceRecord;
  replacedExisting: boolean;
}

export interface UpsertInstanceFail {
  ok: false;
  error: 'invalid_record' | 'instance_id_changed' | 'managed_locked' | 'limit_reached' | 'cleanup_pending';
}

export type RegistryRestoreError =
  | ''
  | 'invalid_json'
  | 'unsupported_version'
  | 'active_instance_lost'
  | 'corrupted_records';

export interface RegistryRestoreResult {
  ok: boolean;
  error: RegistryRestoreError;
  lostActiveId: string;
}

export type UpsertInstanceResult = UpsertInstanceOk | UpsertInstanceFail;

export interface RemoveInstanceResult {
  removed: boolean;
  removedScope: string;
  transition: InstanceSwitchTransition | null;
}

interface SerializedInstanceRegistry {
  version: number;
  activeId: string;
  managedInstanceId: string | null;
  managedOrigin?: string | null;
  instances: SavedInstanceRecord[];
  pendingRemovals?: string[];
  removalInstallations?: Record<string, string>;
  storageGeneration?: string;
  retiredAddresses?: InstanceAddress[];
}

export interface InstanceSwitchTransition {
  ok: boolean;
  error: '' | 'not_found' | 'managed_locked' | 'unchanged';
  previousId: string;
  nextId: string;
  previousScope: string;
  nextScope: string;
}

const UUID_RE: RegExp = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STABLE_VERSION_RE: RegExp = /^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/;
const HOSTNAME_RE: RegExp = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const IPV4_RE: RegExp = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6_BRACKET_RE: RegExp = /^\[([0-9a-f:]+)\]$/;

export function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function cleanDisplayText(raw: string, maxLen: number): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += raw.charAt(i);
      if (out.length >= maxLen) {
        break;
      }
    }
  }
  return out.trim();
}

function isValidHttpsOriginInternal(raw: string): CanonicalOriginOk | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 512 || hasControlChars(trimmed)) {
    return null;
  }
  const lowerScheme = trimmed.slice(0, 8).toLowerCase();
  if (lowerScheme !== 'https://') {
    return null;
  }
  let rest = trimmed.slice(8);
  if (rest.endsWith('/')) {
    rest = rest.slice(0, rest.length - 1);
  }
  if (rest.length === 0 || rest.includes('/') || rest.includes('?') || rest.includes('#') || rest.includes('@')) {
    return null;
  }
  let host = '';
  let port = 443;
  if (rest.startsWith('[')) {
    const closeBracket = rest.indexOf(']');
    if (closeBracket < 2) {
      return null;
    }
    const bracketed = rest.slice(0, closeBracket + 1).toLowerCase();
    const m = IPV6_BRACKET_RE.exec(bracketed);
    if (m === null || !m[1].includes(':')) {
      return null;
    }
    host = m[1];
    const after = rest.slice(closeBracket + 1);
    if (after.length > 0) {
      if (!after.startsWith(':') || !/^[0-9]{1,5}$/.test(after.slice(1))) {
        return null;
      }
      port = parseInt(after.slice(1), 10);
      if (port < 1 || port > 65535) {
        return null;
      }
    }
    const formattedHost = `[${host}]`;
    const origin = port === 443 ? `https://${formattedHost}` : `https://${formattedHost}:${port}`;
    return { ok: true, origin, host, port };
  }
  const colon = rest.indexOf(':');
  if (colon >= 0) {
    if (rest.indexOf(':', colon + 1) >= 0) {
      return null;
    }
    const portStr = rest.slice(colon + 1);
    if (!/^[0-9]{1,5}$/.test(portStr)) {
      return null;
    }
    port = parseInt(portStr, 10);
    if (port < 1 || port > 65535) {
      return null;
    }
    host = rest.slice(0, colon).toLowerCase();
  } else {
    host = rest.toLowerCase();
  }
  if (host.endsWith('.')) {
    host = host.slice(0, host.length - 1);
  }
  if (host.length === 0 || host.length > 253) {
    return null;
  }
  const isIp4 = IPV4_RE.test(host);
  if (!isIp4 && (!HOSTNAME_RE.test(host) || /^[0-9.]+$/.test(host))) {
    return null;
  }
  const origin = port === 443 ? `https://${host}` : `https://${host}:${port}`;
  return { ok: true, origin, host, port };
}

const EXPLICIT_SCHEME_RE: RegExp = /^[a-z][a-z0-9+.-]*:\/\//i;

/**
 * Validates and canonicalizes a user-entered company server origin:
 * - Rejects plaintext/non-HTTPS schemes (`http://`, `ftp://`, etc.) with `'not_https'`
 * - Defaults bare dotted hostnames / IP literals (e.g. `yuyu.shanque.example[:8443]`) to `https://`
 * - Rejects non-URLs, credentials (`@`), non-root paths, query strings, fragments, and control chars
 * - Lowercases hostname and strips explicit `:443` and single trailing `/`
 * - Rejects official Yuyu Code and upstream service domains
 */
export function canonicalizeCompanyServerOrigin(raw: string): CanonicalOriginResult {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: 'empty' };
  }
  if (hasControlChars(trimmed) || trimmed.includes(' ') || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    // Allow bracketed IPv6 bare host like `[fd00::1]:9443`, reject JSON/arrays.
    if (!(trimmed.startsWith('[') && trimmed.includes(']'))) {
      return { ok: false, error: 'invalid_url' };
    }
  }
  const lower = trimmed.toLowerCase();
  let candidate = trimmed;
  if (EXPLICIT_SCHEME_RE.test(trimmed)) {
    if (!lower.startsWith('https://')) {
      return { ok: false, error: 'not_https' };
    }
  } else {
    // Bare hostname or IP literal without explicit scheme: require a dot or bracketed IPv6
    // so non-URL strings like "not-a-url" report invalid_url instead of not_https.
    if (trimmed.includes('://')) {
      return { ok: false, error: 'invalid_url' };
    }
    const bareCandidate = `https://${trimmed}`;
    let bareRest = trimmed;
    if (bareRest.endsWith('/')) {
      bareRest = bareRest.slice(0, bareRest.length - 1);
    }
    const firstSepIdx = bareRest.search(/[/?#]/);
    const bareAuthority = firstSepIdx >= 0 ? bareRest.slice(0, firstSepIdx) : bareRest;
    const hostOnly = bareAuthority.includes('@')
      ? bareAuthority.slice(bareAuthority.lastIndexOf('@') + 1)
      : bareAuthority;
    const looksLikeBracketIpv6 = hostOnly.startsWith('[') && hostOnly.includes(']');
    const looksLikeDottedHost = !looksLikeBracketIpv6 && hostOnly.includes('.') &&
      !hostOnly.startsWith('.') && !hostOnly.endsWith('.');
    if (!looksLikeBracketIpv6 && !looksLikeDottedHost) {
      return { ok: false, error: 'invalid_url' };
    }
    candidate = bareCandidate;
  }
  let rest = candidate.slice(8);
  if (rest.endsWith('/')) {
    rest = rest.slice(0, rest.length - 1);
  }
  if (rest.includes('@')) {
    return { ok: false, error: 'has_credentials' };
  }
  if (rest.includes('/') || rest.includes('?') || rest.includes('#')) {
    return { ok: false, error: 'has_path_or_query' };
  }
  const parsed = isValidHttpsOriginInternal(candidate);
  if (parsed === null) {
    return { ok: false, error: 'invalid_url' };
  }
  if (isForbiddenOwnRelayHost(parsed.host)) {
    return { ok: false, error: 'official_domain' };
  }
  return parsed;
}

/** The origin of an HTTPS address the way a saved server has it, or '' for anything else. Official ones count too. */
export function canonicalHttpsOrigin(raw: string): string {
  return isValidHttpsOriginInternal(raw)?.origin ?? '';
}

/**
 * Parses either a plain HTTPS URL, a pasted JSON company server config payload, or a
 * `yuyu://server?url=...` link into origin + display hint.
 * Security invariant: external `yuyu://` deep links NEVER populate `suggestedFingerprint` so
 * certificate verification always requires explicit out-of-band human confirmation.
 */
export function parseCompanyServerInput(raw: string): ParsedServerInput {
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    if (trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed) as Record<string, Object>;
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const urlVal = typeof parsed['origin'] === 'string' ? (parsed['origin'] as string)
            : (typeof parsed['url'] === 'string' ? (parsed['url'] as string)
              : (typeof parsed['server'] === 'string' ? (parsed['server'] as string) : ''));
          const fpVal = typeof parsed['fingerprint'] === 'string' ? (parsed['fingerprint'] as string)
            : (typeof parsed['sha256'] === 'string' ? (parsed['sha256'] as string)
              : (typeof parsed['certificateSha256'] === 'string' ? (parsed['certificateSha256'] as string)
                : (typeof parsed['certFingerprint'] === 'string' ? (parsed['certFingerprint'] as string) : '')));
          const nameVal = typeof parsed['name'] === 'string' ? (parsed['name'] as string) : '';
          const cleanUrl = urlVal.trim();
          if (cleanUrl.length > 0 && canonicalizeCompanyServerOrigin(cleanUrl).ok) {
            return {
              originRaw: cleanUrl,
              suggestedFingerprint: fpVal.trim(),
              suggestedName: cleanDisplayText(nameVal, 100),
              fromDeepLink: false,
              badConfig: false,
            };
          }
        }
      } catch {
        // Malformed JSON config text.
      }
    }
    return { originRaw: '', suggestedFingerprint: '', suggestedName: '', fromDeepLink: false, badConfig: true };
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('yuyu://server?') || lower.startsWith('yuyu://server/add?') || lower.startsWith('yuyu://instance?')) {
    const qIdx = trimmed.indexOf('?');
    const query = trimmed.slice(qIdx + 1);
    const pairs = query.split('&');
    let originRaw = '';
    let suggestedName = '';
    for (let i = 0; i < pairs.length; i++) {
      const eq = pairs[i].indexOf('=');
      if (eq < 1) continue;
      try {
        const k = decodeURIComponent(pairs[i].slice(0, eq)).trim().toLowerCase();
        const v = decodeURIComponent(pairs[i].slice(eq + 1).replace(/\+/g, ' ')).trim();
        if (k === 'url' || k === 'origin' || k === 'server') originRaw = v;
        else if (k === 'name') suggestedName = cleanDisplayText(v, 100);
      } catch {
        // Ignore malformed parameter encoding.
      }
    }
    return {
      originRaw,
      suggestedFingerprint: '',
      suggestedName,
      fromDeepLink: true,
      badConfig: originRaw.length === 0,
    };
  }
  return { originRaw: trimmed, suggestedFingerprint: '', suggestedName: '', fromDeepLink: false, badConfig: false };
}

function isValidHttpsIssuerUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 512 || hasControlChars(trimmed) ||
    trimmed.includes(' ') || trimmed.includes('@') || trimmed.includes('?') || trimmed.includes('#')) {
    return false;
  }
  if (!trimmed.toLowerCase().startsWith('https://')) {
    return false;
  }
  const rest = trimmed.slice(8);
  const slash = rest.indexOf('/');
  const originPart = slash >= 0 ? `https://${rest.slice(0, slash)}` : trimmed;
  return isValidHttpsOriginInternal(originPart) !== null;
}

function isSafeRelativePath(value: string): boolean {
  if (value.length === 0 || value.length > 256 || !value.startsWith('/')) {
    return false;
  }
  if (value.startsWith('//') || value.includes('..') || value.includes('?') || value.includes('#') ||
    value.includes('\\') || value.includes(' ') || hasControlChars(value)) {
    return false;
  }
  return true;
}

function asObj(value: Object | null | undefined): Record<string, Object> | null {
  if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, Object>;
}

function readOptionalBool(obj: Record<string, Object>, key: string): boolean | null {
  const val = obj[key];
  return typeof val === 'boolean' ? val : null;
}

function readStringArray(value: Object | undefined, maxItems: number): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: string[] = [];
  for (let i = 0; i < value.length && out.length < maxItems; i++) {
    const item = value[i];
    if (typeof item === 'string') {
      const cleaned = item.trim();
      if (cleaned.length > 0 && !out.includes(cleaned)) {
        out.push(cleaned);
      }
    }
  }
  return out;
}

/** Parses three-part numeric stable version `major.minor.patch`. */
export function parseStableVersionParts(raw: string): number[] | null {
  const clean = raw.trim().replace(/^v/i, '');
  const hyphen = clean.indexOf('-');
  const plus = clean.indexOf('+');
  let cut = clean.length;
  if (hyphen >= 0 && hyphen < cut) cut = hyphen;
  if (plus >= 0 && plus < cut) cut = plus;
  const base = clean.slice(0, cut);
  const match = STABLE_VERSION_RE.exec(base);
  if (match === null) {
    return null;
  }
  return [parseInt(match[1], 10), parseInt(match[2], 10), parseInt(match[3], 10)];
}

/** Strictly checks `major.minor.patch` matching cloud's `validVersion`. */
export function isValidStableVersion(raw: string): boolean {
  return STABLE_VERSION_RE.test(raw.trim());
}

export function isValidInstanceId(raw: string): boolean {
  return UUID_RE.test(raw);
}

/** Compares two three-part numeric versions: < 0 if a < b, 0 if equal, > 0 if a > b. */
export function compareStableVersion(a: string, b: string): number {
  const pa = parseStableVersionParts(a);
  const pb = parseStableVersionParts(b);
  if (pa === null || pb === null) {
    return a === b ? 0 : (a < b ? -1 : 1);
  }
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) {
      return pa[i] < pb[i] ? -1 : 1;
    }
  }
  return 0;
}

/** True iff `clientVersion` is strictly below `minimumVersion` (or invalid when floor > 0.0.0). */
export function isClientVersionBelowMinimum(clientVersion: string, minimumVersion: string): boolean {
  const minParts = parseStableVersionParts(minimumVersion);
  if (minParts === null) {
    return true;
  }
  if (minParts[0] === 0 && minParts[1] === 0 && minParts[2] === 0) {
    return false;
  }
  const clientParts = parseStableVersionParts(clientVersion);
  if (clientParts === null) {
    return true;
  }
  return compareStableVersion(clientVersion, minimumVersion) < 0;
}

/** Host name a certificate has to be valid for: never carries the port. */
export function certificateHostOfOrigin(origin: string): string {
  const parsed = isValidHttpsOriginInternal(origin);
  return parsed === null ? '' : parsed.host;
}

/** Host of a canonical HTTPS origin for UI labels, with the port unless it is 443. */
export function displayHostOfOrigin(origin: string): string {
  const parsed = isValidHttpsOriginInternal(origin);
  if (parsed === null) {
    return origin;
  }
  return parsed.port === 443 ? parsed.host : `${parsed.host}:${parsed.port}`;
}

/**
 * Strictly parses `GET /api/v1/instance` discovery responses:
 * - schemaVersion === 1
 * - lowercase UUID instanceId
 * - endpoints.account MUST exactly equal `expectedOrigin`
 * - relative same-origin paths for token / revoke / me / oidc start
 * - hosted mode forbids `company-optional` recovery
 * - self-hosted mode requires at least one OIDC provider with HTTPS issuer and safe start path
 */
/** Null when a key is not one that a signature can be checked with. */
function readReceiptKeys(root: Record<string, Object>): string[] | null {
  const older = root['receiptVerifyKeys'];
  if (older !== undefined && (!Array.isArray(older) || older.length > MAX_RECEIPT_KEYS)) {
    return null;
  }
  const named: Object[] = root['receiptPk'] !== undefined ? [root['receiptPk']] : [];
  if (older !== undefined) {
    named.push(...(older as Object[]));
  }
  const keys: string[] = [];
  for (let i = 0; i < named.length; i++) {
    const text = typeof named[i] === 'string' ? named[i] as string : '';
    const key = decodeBase64(text);
    if (key === null || encodeBase64(key) !== text || !isValidTeamSigningKey(key)) {
      return null;
    }
    if (!keys.includes(text)) {
      keys.push(text);
    }
  }
  return keys;
}

export function parseInstanceDiscovery(jsonText: string, expectedOrigin: string): DiscoveryParseResult {
  const expected = isValidHttpsOriginInternal(expectedOrigin);
  if (expected === null) {
    return { ok: false, error: 'origin_mismatch' };
  }
  let raw: Object;
  try {
    raw = JSON.parse(jsonText) as Object;
  } catch {
    return { ok: false, error: 'invalid_json' };
  }
  const root = asObj(raw);
  if (root === null) {
    return { ok: false, error: 'invalid_json' };
  }
  if (root['schemaVersion'] !== 1) {
    return { ok: false, error: 'unsupported_schema' };
  }
  const instanceId = typeof root['instanceId'] === 'string' ? (root['instanceId'] as string).trim() : '';
  if (!UUID_RE.test(instanceId)) {
    return { ok: false, error: 'invalid_instance_id' };
  }
  const modeRaw = root['mode'];
  if (modeRaw !== 'hosted' && modeRaw !== 'self-hosted') {
    return { ok: false, error: 'invalid_mode' };
  }
  const mode: InstanceMode = modeRaw === 'hosted' ? 'hosted' : 'self-hosted';
  const nameRaw = typeof root['name'] === 'string' ? (root['name'] as string) : '';
  const name = cleanDisplayText(nameRaw, 100);
  if (name.length === 0) {
    return { ok: false, error: 'invalid_name' };
  }

  const endpointsObj = asObj(root['endpoints']);
  if (endpointsObj === null) {
    return { ok: false, error: 'invalid_endpoints' };
  }
  const accountEndpoint = typeof endpointsObj['account'] === 'string' ? (endpointsObj['account'] as string).trim() : '';
  if (accountEndpoint !== expected.origin) {
    return { ok: false, error: 'origin_mismatch' };
  }
  const tokenPath = typeof endpointsObj['token'] === 'string' ? (endpointsObj['token'] as string).trim() : '';
  const revokePath = typeof endpointsObj['revoke'] === 'string' ? (endpointsObj['revoke'] as string).trim() : '';
  const mePath = typeof endpointsObj['me'] === 'string' ? (endpointsObj['me'] as string).trim() : '';
  if (!isSafeRelativePath(tokenPath) || !isSafeRelativePath(revokePath) || !isSafeRelativePath(mePath)) {
    return { ok: false, error: 'invalid_endpoints' };
  }

  const minVersion = typeof root['minimumClientVersion'] === 'string'
    ? (root['minimumClientVersion'] as string).trim()
    : '';
  if (!isValidStableVersion(minVersion)) {
    return { ok: false, error: 'invalid_version' };
  }

  const modules = readStringArray(root['modules'], 32);
  if (modules.length === 0 || !modules.includes('account')) {
    return { ok: false, error: 'invalid_modules' };
  }

  const egressRaw = root['egress'];
  if (egressRaw !== 'hosted' && egressRaw !== 'internal') {
    return { ok: false, error: 'invalid_egress' };
  }
  const egress: InstanceEgress = egressRaw === 'hosted' ? 'hosted' : 'internal';
  if (mode === 'self-hosted' && egress !== 'internal') {
    return { ok: false, error: 'invalid_egress' };
  }

  const recoveryRaw = root['recovery'];
  if (recoveryRaw !== 'members-only' && recoveryRaw !== 'company-optional') {
    return { ok: false, error: 'invalid_recovery' };
  }
  const recovery: InstanceRecovery = recoveryRaw === 'members-only' ? 'members-only' : 'company-optional';
  if (mode === 'hosted' && recovery !== 'members-only') {
    return { ok: false, error: 'hosted_company_recovery_forbidden' };
  }

  const providersRaw = root['identityProviders'];
  if (!Array.isArray(providersRaw)) {
    return { ok: false, error: 'invalid_providers' };
  }
  const providers: InstanceIdentityProvider[] = [];
  let hasValidOidc = false;
  for (let i = 0; i < providersRaw.length && i < 16; i++) {
    const item = asObj(providersRaw[i] as Object);
    if (item === null) {
      return { ok: false, error: 'invalid_providers' };
    }
    const pType = typeof item['type'] === 'string' ? (item['type'] as string).trim() : '';
    if (pType.length === 0) {
      return { ok: false, error: 'invalid_providers' };
    }
    if (pType === 'oidc') {
      const issuerRaw = typeof item['issuer'] === 'string' ? (item['issuer'] as string).trim() : '';
      const startRaw = typeof item['start'] === 'string' ? (item['start'] as string).trim() : '';
      if (!isValidHttpsIssuerUrl(issuerRaw) || !isSafeRelativePath(startRaw)) {
        return { ok: false, error: 'invalid_providers' };
      }
      providers.push({ type: 'oidc', issuer: issuerRaw, start: startRaw });
      hasValidOidc = true;
    } else {
      providers.push({ type: pType, issuer: '', start: '' });
    }
  }
  if (mode === 'self-hosted' && !hasValidOidc) {
    return { ok: false, error: 'invalid_providers' };
  }

  // Optional extended server policy block (strict fail-closed).
  let effectiveMinVersion = minVersion;
  let policyVersion = 1;
  let policyExpiresAtMs: number | null = null;
  let allowOfficialRelay: boolean | null = null;
  let allowPublicMarketplace: boolean | null = null;
  let allowPublicUpdateCheck: boolean | null = null;
  let allowExternalAvatars: boolean | null = null;
  let allowExternalSiteIcons: boolean | null = null;
  let allowVendorPush: boolean | null = null;
  let allowPersonalMode: boolean | null = null;
  let allowedRelayOrigins: string[] = [];
  let requiredCapabilities: string[] = [];

  if (root['policy'] !== undefined) {
    const policyObj = asObj(root['policy'] as Object | null | undefined);
    if (policyObj === null) {
      return { ok: false, error: 'invalid_policy' };
    }
    const rawVer = policyObj['policyVersion'] !== undefined ? policyObj['policyVersion'] : policyObj['version'];
    if (typeof rawVer !== 'number' || !Number.isSafeInteger(rawVer) || rawVer < 1) {
      return { ok: false, error: 'invalid_policy' };
    }
    policyVersion = rawVer;

    if (policyObj['minimumClientVersion'] !== undefined) {
      if (typeof policyObj['minimumClientVersion'] !== 'string') {
        return { ok: false, error: 'invalid_policy' };
      }
      const policyMinRaw = (policyObj['minimumClientVersion'] as string).trim();
      if (!isValidStableVersion(policyMinRaw)) {
        return { ok: false, error: 'invalid_policy' };
      }
      if (compareStableVersion(policyMinRaw, effectiveMinVersion) > 0) {
        effectiveMinVersion = policyMinRaw;
      }
    }

    if (policyObj['expiresAt'] !== undefined) {
      const rawExp = policyObj['expiresAt'];
      if (typeof rawExp === 'number') {
        if (!Number.isFinite(rawExp) || rawExp <= 0) {
          return { ok: false, error: 'invalid_policy' };
        }
        policyExpiresAtMs = Math.floor(rawExp);
      } else if (typeof rawExp === 'string') {
        const expTrimmed = (rawExp as string).trim();
        const parsedExp = expTrimmed.length > 0 ? Date.parse(expTrimmed) : NaN;
        if (!Number.isFinite(parsedExp) || parsedExp <= 0) {
          return { ok: false, error: 'invalid_policy' };
        }
        policyExpiresAtMs = Math.floor(parsedExp);
      } else {
        return { ok: false, error: 'invalid_policy' };
      }
    }

    const strictBoolKeys: string[] = [
      'allowPublicEgress',
      'allowOfficialRelay',
      'allowOfficialMarketplace',
      'allowPublicMarketplace',
      'allowPublicUpdates',
      'allowPublicUpdateCheck',
      'allowExternalAvatars',
      'allowSiteIcons',
      'allowExternalSiteIcons',
      'allowVendorPush',
      'disallowPersonalSpace',
      'allowPersonalMode',
      'allowCloudSync',
      'allowPublicSharing',
      'allowNativePluginDownloads',
    ];
    for (let i = 0; i < strictBoolKeys.length; i++) {
      const val = policyObj[strictBoolKeys[i]];
      if (val !== undefined && typeof val !== 'boolean') {
        return { ok: false, error: 'invalid_policy' };
      }
    }

    const allowPublicEgress = readOptionalBool(policyObj, 'allowPublicEgress');
    allowOfficialRelay = readOptionalBool(policyObj, 'allowOfficialRelay');
    allowPublicMarketplace = readOptionalBool(policyObj, 'allowOfficialMarketplace') ??
      readOptionalBool(policyObj, 'allowPublicMarketplace');
    allowPublicUpdateCheck = readOptionalBool(policyObj, 'allowPublicUpdates') ??
      readOptionalBool(policyObj, 'allowPublicUpdateCheck');
    allowExternalAvatars = readOptionalBool(policyObj, 'allowExternalAvatars');
    allowExternalSiteIcons = readOptionalBool(policyObj, 'allowSiteIcons') ??
      readOptionalBool(policyObj, 'allowExternalSiteIcons');
    allowVendorPush = readOptionalBool(policyObj, 'allowVendorPush');
    const disallowPersonal = readOptionalBool(policyObj, 'disallowPersonalSpace');
    allowPersonalMode = disallowPersonal === true
      ? false
      : readOptionalBool(policyObj, 'allowPersonalMode');
    if (allowPublicEgress === false) {
      allowOfficialRelay = false;
      allowPublicMarketplace = false;
      allowPublicUpdateCheck = false;
      allowExternalAvatars = false;
      allowExternalSiteIcons = false;
      allowVendorPush = false;
    }

    if (policyObj['allowedRelayOrigins'] !== undefined) {
      const rawRelays = policyObj['allowedRelayOrigins'];
      if (!Array.isArray(rawRelays) || rawRelays.length > 64) {
        return { ok: false, error: 'invalid_policy' };
      }
      const parsedRelays: string[] = [];
      for (let i = 0; i < rawRelays.length; i++) {
        if (typeof rawRelays[i] !== 'string') {
          return { ok: false, error: 'invalid_policy' };
        }
        const parsedOrigin = isValidHttpsOriginInternal(rawRelays[i] as string);
        if (parsedOrigin === null) {
          return { ok: false, error: 'invalid_policy' };
        }
        if (!parsedRelays.includes(parsedOrigin.origin)) {
          parsedRelays.push(parsedOrigin.origin);
        }
      }
      allowedRelayOrigins = parsedRelays;
    }

    if (policyObj['requiredCapabilities'] !== undefined) {
      const rawCaps = policyObj['requiredCapabilities'];
      if (!Array.isArray(rawCaps) || rawCaps.length > 64) {
        return { ok: false, error: 'invalid_policy' };
      }
      const parsedCaps: string[] = [];
      for (let i = 0; i < rawCaps.length; i++) {
        if (typeof rawCaps[i] !== 'string') {
          return { ok: false, error: 'invalid_policy' };
        }
        const cap = (rawCaps[i] as string).trim();
        if (cap.length === 0 || cap.length > 64 || hasControlChars(cap)) {
          return { ok: false, error: 'invalid_policy' };
        }
        if (!parsedCaps.includes(cap)) {
          parsedCaps.push(cap);
        }
      }
      requiredCapabilities = parsedCaps;
    }

    if (policyObj['retentionDays'] !== undefined) {
      const retObj = asObj(policyObj['retentionDays'] as Object | null | undefined);
      if (retObj === null) {
        return { ok: false, error: 'invalid_policy' };
      }
      const tasks = retObj['tasks'];
      const audit = retObj['audit'];
      if (typeof tasks !== 'number' || !Number.isSafeInteger(tasks) || tasks < 1 ||
        typeof audit !== 'number' || !Number.isSafeInteger(audit) || audit < 1) {
        return { ok: false, error: 'invalid_policy' };
      }
    }
  }

  const receiptKeys = readReceiptKeys(root);
  if (receiptKeys === null) {
    return { ok: false, error: 'invalid_receipt_keys' };
  }

  const policy: InstancePolicyDocument = {
    minimumClientVersion: effectiveMinVersion,
    modules,
    egress,
    recovery,
    policyVersion,
    policyExpiresAtMs,
    allowOfficialRelay,
    allowPublicMarketplace,
    allowPublicUpdateCheck,
    allowExternalAvatars,
    allowExternalSiteIcons,
    allowVendorPush,
    allowPersonalMode,
    allowedRelayOrigins,
    requiredCapabilities,
  };

  return {
    ok: true,
    document: {
      schemaVersion: 1,
      instanceId,
      mode,
      name,
      identityProviders: providers,
      endpoints: {
        account: accountEndpoint,
        token: tokenPath,
        revoke: revokePath,
        me: mePath,
      },
      minimumClientVersion: effectiveMinVersion,
      modules,
      egress,
      recovery,
      policy,
      // Renewal of a kind this version does not know is as good as none.
      renewsSignIns: mode === 'self-hosted' && asObj(root['session'])?.['renewal'] === 'idp',
      receiptKeys,
    },
  };
}

/** Creates the built-in Official Hosted instance record. */
export function createOfficialInstanceRecord(): SavedInstanceRecord {
  const policy: InstancePolicyDocument = {
    minimumClientVersion: '0.0.0',
    modules: ['account', 'relay', 'marketplace', 'updates', 'push'],
    egress: 'hosted',
    recovery: 'members-only',
    policyVersion: 1,
    policyExpiresAtMs: null,
    allowOfficialRelay: true,
    allowPublicMarketplace: true,
    allowPublicUpdateCheck: true,
    allowExternalAvatars: true,
    allowExternalSiteIcons: true,
    allowVendorPush: true,
    allowPersonalMode: true,
    allowedRelayOrigins: [],
    requiredCapabilities: [],
  };
  return {
    id: OFFICIAL_INSTANCE_ID,
    instanceId: '',
    origin: OFFICIAL_INSTANCE_ORIGIN,
    name: YUYU_NAME,
    mode: 'hosted',
    egress: 'hosted',
    recovery: 'members-only',
    oidcIssuer: '',
    oidcStartPath: '',
    tokenPath: DEFAULT_TOKEN_PATH,
    revokePath: DEFAULT_REVOKE_PATH,
    mePath: DEFAULT_ME_PATH,
    minimumClientVersion: '0.0.0',
    modules: ['account', 'relay', 'marketplace', 'updates', 'push'],
    policy,
    certificate: null,
    addedAtMs: 0,
    lastCheckedAtMs: 0,
  };
}

function fnv1a32Hex(input: string, seed: number): string {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * Deterministic safe ASCII storage scope key bound to BOTH canonical origin AND installation UUID.
 * - Official hosted uses `'official'` (preserving existing official vault & cache paths).
 * - Every company server gets an isolated scope (`inst_<24-hex>`) so two servers or a reinstalled
 *   server with a new instanceId can never read each other's vault, AssetStore key, or disk cache.
 */
export function storageScopeKeyForInstance(instance: SavedInstanceRecord): string {
  if (instance.id === OFFICIAL_INSTANCE_ID && instance.mode === 'hosted' && instance.origin === OFFICIAL_INSTANCE_ORIGIN) {
    return OFFICIAL_INSTANCE_ID;
  }
  return addressScope(instance);
}

function addressScope(address: InstanceAddress, generation: string = address.storageGeneration ?? ''): string {
  const suffix = generation ? '\u0000' + generation : '';
  return computeInstanceScopeKey(address.origin, address.instanceId + suffix);
}

export function computeInstanceScopeKey(origin: string, instanceId: string): string {
  const seed = `${origin.trim().toLowerCase()}\u0000${instanceId.trim().toLowerCase()}`;
  const h1 = fnv1a32Hex(seed, 0x811c9dc5);
  const h2 = fnv1a32Hex(seed + '\u0001', 0x9e3779b9);
  const h3 = fnv1a32Hex(seed + '\u0002', 0x85ebca6b);
  return `inst_${h1}${h2}${h3}`;
}

export function instanceDisplayName(instance: SavedInstanceRecord, zh: boolean): string {
  if (instance.id === OFFICIAL_INSTANCE_ID) {
    return zh ? `${YUYU_CHINESE_NAME} 官方服务` : `${YUYU_NAME} Official`;
  }
  return instance.name.length > 0 ? instance.name : displayHostOfOrigin(instance.origin);
}

/** Short human-readable installation ID snippet for cards & headers. */
export function shortInstanceCode(instanceId: string): string {
  const clean = instanceId.trim().toUpperCase();
  if (clean.length === 0) {
    return '';
  }
  const parts = clean.split('-');
  if (parts.length >= 5) {
    return `${parts[0].slice(0, 4)}-${parts[4].slice(-4)}`;
  }
  return clean.slice(0, 12);
}

/** Finds the OIDC provider in a parsed discovery document. */
export function findOidcProvider(doc: InstanceDiscoveryDocument): InstanceIdentityProvider | null {
  for (let i = 0; i < doc.identityProviders.length; i++) {
    if (doc.identityProviders[i].type === 'oidc') {
      return doc.identityProviders[i];
    }
  }
  return null;
}

/** Builds a `SavedInstanceRecord` from a verified discovery document + user-confirmed certificate. */
export function buildCompanyInstanceRecord(
  doc: InstanceDiscoveryDocument,
  certificate: TrustedCertificateRecord,
  nowMs: number,
  existingAddedAtMs?: number,
): SavedInstanceRecord {
  const oidc = findOidcProvider(doc);
  const id = computeInstanceScopeKey(doc.endpoints.account, doc.instanceId);
  return {
    id,
    instanceId: doc.instanceId,
    origin: doc.endpoints.account,
    name: doc.name,
    mode: doc.mode,
    egress: doc.egress,
    recovery: doc.recovery,
    oidcIssuer: oidc !== null ? oidc.issuer : '',
    oidcStartPath: oidc !== null ? oidc.start : DEFAULT_OIDC_START_PATH,
    tokenPath: doc.endpoints.token,
    revokePath: doc.endpoints.revoke,
    mePath: doc.endpoints.me,
    minimumClientVersion: doc.minimumClientVersion,
    modules: doc.modules.slice(),
    policy: clonePolicy(doc.policy),
    certificate: cloneCertificate(certificate),
    addedAtMs: existingAddedAtMs !== undefined && existingAddedAtMs > 0 ? existingAddedAtMs : nowMs,
    lastCheckedAtMs: nowMs,
  };
}

function clonePolicy(p: InstancePolicyDocument): InstancePolicyDocument {
  return {
    minimumClientVersion: p.minimumClientVersion,
    modules: p.modules.slice(),
    egress: p.egress,
    recovery: p.recovery,
    policyVersion: p.policyVersion,
    policyExpiresAtMs: p.policyExpiresAtMs,
    allowOfficialRelay: p.allowOfficialRelay,
    allowPublicMarketplace: p.allowPublicMarketplace,
    allowPublicUpdateCheck: p.allowPublicUpdateCheck,
    allowExternalAvatars: p.allowExternalAvatars,
    allowExternalSiteIcons: p.allowExternalSiteIcons,
    allowVendorPush: p.allowVendorPush,
    allowPersonalMode: p.allowPersonalMode,
    allowedRelayOrigins: p.allowedRelayOrigins.slice(),
    requiredCapabilities: p.requiredCapabilities.slice(),
  };
}

function cloneCertificate(c: TrustedCertificateRecord | null): TrustedCertificateRecord | null {
  if (c === null) {
    return null;
  }
  return {
    fingerprintSha256: c.fingerprintSha256,
    spkiPin: c.spkiPin,
    issuer: c.issuer,
    subject: c.subject,
    sans: c.sans.slice(),
    notBeforeMs: c.notBeforeMs,
    notAfterMs: c.notAfterMs,
    trustMode: c.trustMode,
    trustedAtMs: c.trustedAtMs,
    verifiedOutOfBand: c.verifiedOutOfBand,
  };
}

export function cloneInstanceRecord(r: SavedInstanceRecord): SavedInstanceRecord {
  const copy: SavedInstanceRecord = {
    id: r.id,
    instanceId: r.instanceId,
    origin: r.origin,
    name: r.name,
    mode: r.mode,
    egress: r.egress,
    recovery: r.recovery,
    oidcIssuer: r.oidcIssuer,
    oidcStartPath: r.oidcStartPath,
    tokenPath: r.tokenPath,
    revokePath: r.revokePath,
    mePath: r.mePath,
    minimumClientVersion: r.minimumClientVersion,
    modules: r.modules.slice(),
    policy: clonePolicy(r.policy),
    certificate: cloneCertificate(r.certificate),
    addedAtMs: r.addedAtMs,
    lastCheckedAtMs: r.lastCheckedAtMs,
  };
  if (r.storageGeneration) copy.storageGeneration = r.storageGeneration;
  return copy;
}

/**
 * Pure in-memory instance registry managing Official Hosted + saved company servers.
 * Enforces installation-ID immutability, managed-device lock, and deterministic scope transitions.
 */
export class InstanceRegistry {
  private instances: SavedInstanceRecord[] = [createOfficialInstanceRecord()];
  private storageGeneration?: string;
  private retiredAddresses: InstanceAddress[] = [];
  private readonly removed = new Set<string>();
  private readonly removalOwners = new Map<string, string>();
  private activeId: string = OFFICIAL_INSTANCE_ID;
  private managedInstanceId: string | null = null;
  private managedOrigin: string | null = null;
  private recoveryPending: boolean = false;

  constructor(initial?: InstanceRegistrySnapshot) {
    if (initial !== undefined) {
      this.restoreSnapshot(initial);
    }
  }

  /** True while the saved server in use is unknown. Only selecting a server ends it. */
  isRecoveryPending(): boolean {
    return this.recoveryPending;
  }

  enterRecovery(): void {
    this.recoveryPending = true;
  }

  hasStorageGeneration(generation: string): boolean {
    return (this.storageGeneration ?? '') === generation;
  }

  /** A copy can identify pending cleanup and old directories, never a sign-in or a trusted certificate. */
  isolateForRepair(generation: string): void {
    for (const item of this.instances) {
      if (item.mode !== 'self-hosted') continue;
      this.retiredAddresses.push({
        origin: item.origin, instanceId: item.instanceId, storageGeneration: item.storageGeneration,
      });
    }
    this.instances = [createOfficialInstanceRecord()];
    this.activeId = OFFICIAL_INSTANCE_ID;
    this.storageGeneration = generation;
    this.enterRecovery();
  }

  private storedActiveId(): string {
    return this.recoveryPending ? RECOVERY_INSTANCE_ID : this.activeId;
  }

  snapshot(): InstanceRegistrySnapshot {
    const list: SavedInstanceRecord[] = [];
    for (let i = 0; i < this.instances.length; i++) {
      list.push(cloneInstanceRecord(this.instances[i]));
    }
    return {
      activeId: this.storedActiveId(),
      managedInstanceId: this.managedInstanceId,
      managedOrigin: this.managedOrigin,
      instances: list,
      pendingRemovals: this.pendingRemovals(),
      removalInstallations: this.removalInstallations(),
      storageGeneration: this.storageGeneration,
      retiredAddresses: this.retiredAddresses.slice(),
    };
  }

  /** Only an explicit removal can authorize cleanup. A hidden server still owns its files. */
  pendingRemovals(record?: SavedInstanceRecord): string[] {
    if (record === undefined) return Array.from(this.removed);
    // A freshly probed address has no local generation until the registry accepts it.
    const directory = addressScope(record, this.storageGeneration);
    return Array.from(this.removed).filter((scope: string): boolean =>
      scope === record.id || scope === directory || this.removalOwners.get(scope) === record.instanceId);
  }

  private removalInstallations(): Record<string, string> {
    const owners: Record<string, string> = {};
    for (const [scope, installation] of this.removalOwners) owners[scope] = installation;
    return owners;
  }

  finishRemoval(scope: string): void {
    this.removed.delete(scope);
    this.removalOwners.delete(scope);
  }

  activeInstance(): SavedInstanceRecord {
    const found = this.findById(this.activeId);
    if (found !== null) {
      return cloneInstanceRecord(found);
    }
    return createOfficialInstanceRecord();
  }

  listInstances(): SavedInstanceRecord[] {
    const out: SavedInstanceRecord[] = [];
    for (let i = 0; i < this.instances.length; i++) {
      out.push(cloneInstanceRecord(this.instances[i]));
    }
    return out;
  }

  findById(id: string): SavedInstanceRecord | null {
    for (let i = 0; i < this.instances.length; i++) {
      if (this.instances[i].id === id) {
        return cloneInstanceRecord(this.instances[i]);
      }
    }
    return null;
  }

  findByOrigin(origin: string): SavedInstanceRecord | null {
    const lower = origin.trim().toLowerCase();
    for (let i = 0; i < this.instances.length; i++) {
      if (this.instances[i].origin.toLowerCase() === lower) {
        return cloneInstanceRecord(this.instances[i]);
      }
    }
    return null;
  }

  isManagedLocked(): boolean {
    return this.managedInstanceId !== null || this.managedOrigin !== null;
  }

  managedLockedOrigin(): string | null {
    if (this.managedOrigin !== null) {
      return this.managedOrigin;
    }
    const target = this.lockedInstance();
    return target !== null ? target.origin : null;
  }

  private lockedInstance(): SavedInstanceRecord | null {
    if (!this.isManagedLocked()) {
      return null;
    }
    for (let i = 0; i < this.instances.length; i++) {
      if (this.matchesManagedLock(this.instances[i])) {
        return this.instances[i];
      }
    }
    return null;
  }

  private matchesManagedLock(record: SavedInstanceRecord): boolean {
    if (!this.isManagedLocked()) {
      return true;
    }
    if (record.mode !== 'self-hosted') {
      return false;
    }
    if (this.managedOrigin !== null && record.origin.toLowerCase() !== this.managedOrigin.toLowerCase()) {
      return false;
    }
    if (this.managedInstanceId !== null &&
      record.id !== this.managedInstanceId &&
      record.instanceId !== this.managedInstanceId) {
      return false;
    }
    return true;
  }

  /** No other company server can be saved. */
  isFull(): boolean {
    return this.instances.length - 1 >= MAX_SAVED_COMPANY_INSTANCES;
  }

  /** Whether a server that is not saved yet may be added on this device. */
  allowsServer(record: SavedInstanceRecord): boolean {
    return this.matchesManagedLock(record);
  }

  canSelect(id: string): boolean {
    const target = this.findById(id);
    if (target === null) {
      return false;
    }
    return !this.isManagedLocked() || this.matchesManagedLock(target);
  }

  /** Each verified address has its own vault, even when several belong to the same installation. */
  installationScopes(id: string): string[] {
    const target = this.findById(id);
    if (target === null || target.mode !== 'self-hosted') return [];
    const scopes = new Set<string>();
    const addresses: InstanceAddress[] = this.retiredAddresses.slice();
    for (const item of this.instances) {
      if (item.mode === 'self-hosted') addresses.push(item);
    }
    for (const address of addresses) {
      if (address.instanceId !== target.instanceId) continue;
      // An explicit removal covers both a pre-repair directory and its isolated replacement.
      scopes.add(computeInstanceScopeKey(address.origin, address.instanceId));
      scopes.add(addressScope(address));
    }
    return Array.from(scopes);
  }

  canRemove(id: string): boolean {
    const scopes = this.installationScopes(id);
    return scopes.length > 0 && (!this.isManagedLocked() || !this.instances.some((item: SavedInstanceRecord): boolean =>
      scopes.includes(item.id) && this.matchesManagedLock(item)));
  }

  /**
   * Registers a user-verified company server (or updates an existing entry with the SAME origin
   * and SAME instanceId after explicit certificate confirmation). Rejects silent instanceId swap
   * and rejects non-designated origins when device is managed-locked.
   */
  upsertCompanyInstance(record: SavedInstanceRecord): UpsertInstanceResult {
    if (record.id === OFFICIAL_INSTANCE_ID || record.mode !== 'self-hosted' || record.certificate === null ||
      !UUID_RE.test(record.instanceId)) {
      return { ok: false, error: 'invalid_record' };
    }
    if (this.isManagedLocked() && !this.matchesManagedLock(record)) {
      return { ok: false, error: 'managed_locked' };
    }
    // A confirmation page can predate the removal or a previous cleanup attempt.
    if (this.pendingRemovals(record).length > 0) {
      return { ok: false, error: 'cleanup_pending' };
    }
    let existingByOriginIdx = -1;
    for (let i = 0; i < this.instances.length; i++) {
      if (this.instances[i].origin === record.origin) {
        existingByOriginIdx = i;
        break;
      }
    }
    if (existingByOriginIdx >= 0) {
      const existing = this.instances[existingByOriginIdx];
      if (existing.instanceId !== record.instanceId) {
        // An existing origin reporting a different installation UUID is a binding violation;
        // the user must explicitly remove the old server first so credentials never cross over.
        return { ok: false, error: 'instance_id_changed' };
      }
      const updated = cloneInstanceRecord(record);
      updated.storageGeneration = this.storageGeneration;
      updated.addedAtMs = existing.addedAtMs;
      this.instances[existingByOriginIdx] = updated;
      return { ok: true, record: cloneInstanceRecord(updated), replacedExisting: true };
    }
    if (this.isFull()) {
      return { ok: false, error: 'limit_reached' };
    }
    const added = cloneInstanceRecord(record);
    added.storageGeneration = this.storageGeneration;
    this.instances.push(added);
    return { ok: true, record: cloneInstanceRecord(added), replacedExisting: false };
  }

  /** Selects an instance as active, returning the storage scope transition. */
  select(id: string): InstanceSwitchTransition {
    const previous = this.activeInstance();
    const target = this.findById(id);
    if (target === null) {
      return {
        ok: false,
        error: 'not_found',
        previousId: previous.id,
        nextId: previous.id,
        previousScope: storageScopeKeyForInstance(previous),
        nextScope: storageScopeKeyForInstance(previous),
      };
    }
    if (this.isManagedLocked() && !this.matchesManagedLock(target)) {
      return {
        ok: false,
        error: 'managed_locked',
        previousId: previous.id,
        nextId: previous.id,
        previousScope: storageScopeKeyForInstance(previous),
        nextScope: storageScopeKeyForInstance(previous),
      };
    }
    if (target.id === previous.id && !this.recoveryPending) {
      return {
        ok: true,
        error: 'unchanged',
        previousId: previous.id,
        nextId: target.id,
        previousScope: storageScopeKeyForInstance(previous),
        nextScope: storageScopeKeyForInstance(target),
      };
    }
    this.activeId = target.id;
    this.recoveryPending = false;
    return {
      ok: true,
      error: '',
      previousId: previous.id,
      nextId: target.id,
      previousScope: storageScopeKeyForInstance(previous),
      nextScope: storageScopeKeyForInstance(target),
    };
  }

  /** Removes a saved company server; switches back to Official if it was active. */
  remove(id: string): RemoveInstanceResult {
    if (!this.canRemove(id)) {
      return { removed: false, removedScope: '', transition: null };
    }
    const target = this.findById(id);
    if (target === null) {
      return { removed: false, removedScope: '', transition: null };
    }
    const removedScope = storageScopeKeyForInstance(target);
    const scopes = this.installationScopes(id);
    const wasActive = scopes.includes(this.activeId);
    const previousId = this.activeId;
    const nextList: SavedInstanceRecord[] = [];
    for (let i = 0; i < this.instances.length; i++) {
      if (!scopes.includes(this.instances[i].id)) {
        nextList.push(this.instances[i]);
      }
    }
    this.instances = nextList;
    this.retiredAddresses = this.retiredAddresses.filter((item: InstanceAddress): boolean =>
      item.instanceId !== target.instanceId);
    for (const scope of scopes) {
      this.removed.add(scope);
      this.removalOwners.set(scope, target.instanceId);
    }
    if (wasActive) {
      this.activeId = OFFICIAL_INSTANCE_ID;
      const official = this.activeInstance();
      return {
        removed: true,
        removedScope,
        transition: {
          ok: true,
          error: '',
          previousId,
          nextId: official.id,
          previousScope: previousId,
          nextScope: storageScopeKeyForInstance(official),
        },
      };
    }
    return { removed: true, removedScope, transition: null };
  }

  /**
   * Locks this device to a specific managed company instance or origin (cannot switch to Official
   * or add any other server). Works on fresh devices even before the server is saved locally.
   */
  setManagedLock(instanceId: string | null, lockedOrigin: string | null = null): boolean {
    const cleanId = instanceId !== null ? instanceId.trim() : '';
    const cleanOriginRaw = lockedOrigin !== null ? lockedOrigin.trim() : '';
    if (cleanId.length === 0 && cleanOriginRaw.length === 0) {
      this.managedInstanceId = null;
      this.managedOrigin = null;
      return true;
    }
    if (cleanId === OFFICIAL_INSTANCE_ID) {
      return false;
    }
    let canonicalOrigin: string | null = null;
    if (cleanOriginRaw.length > 0) {
      const parsed = canonicalizeCompanyServerOrigin(cleanOriginRaw);
      if (parsed.ok === false) {
        return false;
      }
      canonicalOrigin = (parsed as CanonicalOriginOk).origin;
    }
    this.managedInstanceId = cleanId.length > 0 ? cleanId : null;
    this.managedOrigin = canonicalOrigin;
    const matched = this.lockedInstance();
    if (matched !== null) {
      // The company already picked the server.
      this.activeId = matched.id;
      this.recoveryPending = false;
    }
    return true;
  }

  serialize(): string {
    const payload: SerializedInstanceRegistry = {
      version: 1,
      activeId: this.storedActiveId(),
      managedInstanceId: this.managedInstanceId,
      managedOrigin: this.managedOrigin,
      instances: this.instances,
    };
    if (this.removed.size > 0) payload.pendingRemovals = this.pendingRemovals();
    if (this.removalOwners.size > 0) payload.removalInstallations = this.removalInstallations();
    if (this.storageGeneration) payload.storageGeneration = this.storageGeneration;
    if (this.retiredAddresses.length > 0) payload.retiredAddresses = this.retiredAddresses;
    return JSON.stringify(payload);
  }

  restoreFromJson(raw: string): boolean {
    return this.restoreFromJsonDetailed(raw).ok;
  }

  /**
   * Restores persisted instances with strict validation and unified capacity limits.
   * Prioritizes preserving active and managed company records; NEVER silently falls back to
   * Official Hosted when the previously active company record is missing, dropped, or corrupted:
   * a restore that fails leaves the registry in recovery.
   */
  restoreFromJsonDetailed(raw: string): RegistryRestoreResult {
    const result = this.restoreSaved(raw);
    this.recoveryPending = !result.ok;
    return result;
  }

  private restoreSaved(raw: string): RegistryRestoreResult {
    let parsed: Record<string, Object>;
    try {
      const val = JSON.parse(raw) as Object;
      const obj = asObj(val);
      if (obj === null) {
        return { ok: false, error: 'invalid_json', lostActiveId: '' };
      }
      parsed = obj;
    } catch {
      return { ok: false, error: 'invalid_json', lostActiveId: '' };
    }
    if (parsed['version'] !== 1) {
      return { ok: false, error: 'unsupported_version', lostActiveId: '' };
    }
    const listRaw = parsed['instances'];
    if (!Array.isArray(listRaw)) {
      return { ok: false, error: 'corrupted_records', lostActiveId: '' };
    }
    const rawActive = typeof parsed['activeId'] === 'string' ? (parsed['activeId'] as string).trim() : '';
    const generation = parsed['storageGeneration'] as string | undefined;
    const retired = parsed['retiredAddresses'] as InstanceAddress[] | undefined;
    if ((generation !== undefined && (typeof generation !== 'string' || !/^[0-9a-f]{24}$/.test(generation))) ||
      (retired !== undefined && (!generation || !Array.isArray(retired) || !retired.every(validRetiredAddress)))) {
      return { ok: false, error: 'corrupted_records', lostActiveId: rawActive };
    }
    const rawManaged = typeof parsed['managedInstanceId'] === 'string'
      ? (parsed['managedInstanceId'] as string).trim() : null;
    const rawManagedOrigin = typeof parsed['managedOrigin'] === 'string'
      ? (parsed['managedOrigin'] as string).trim() : null;

    const validCompanies: SavedInstanceRecord[] = [];
    const savedIds = new Set<string>([rawActive, rawManaged ?? '']);
    let droppedCorrupted = 0;
    for (let i = 0; i < listRaw.length; i++) {
      const id = asObj(listRaw[i] as Object)?.['id'];
      if (typeof id === 'string') savedIds.add(id.trim());
      const rec = parseStoredInstanceRecord(listRaw[i] as Object);
      if (rec === null) {
        droppedCorrupted++;
        continue;
      }
      if (rec.id === OFFICIAL_INSTANCE_ID) {
        continue;
      }
      if (asObj(listRaw[i] as Object)?.['storageGeneration'] !== generation) {
        return { ok: false, error: 'corrupted_records', lostActiveId: rawActive };
      }
      if (generation) rec.storageGeneration = generation;
      savedIds.add(addressScope(rec));
      if (!validCompanies.some((item: SavedInstanceRecord): boolean => item.id === rec.id || item.origin === rec.origin)) {
        validCompanies.push(rec);
      }
    }

    // Enforce unified cap while prioritizing activeId and managedInstanceId so they are never evicted.
    const prioritized: SavedInstanceRecord[] = [];
    const pushIfRoom = (rec: SavedInstanceRecord): void => {
      if (prioritized.length >= MAX_SAVED_COMPANY_INSTANCES) {
        return;
      }
      if (!prioritized.some((item: SavedInstanceRecord): boolean => item.id === rec.id)) {
        prioritized.push(rec);
      }
    };
    for (let i = 0; i < validCompanies.length; i++) {
      const item = validCompanies[i];
      if (item.id === rawActive ||
        (rawManaged !== null && (item.id === rawManaged || item.instanceId === rawManaged)) ||
        (rawManagedOrigin !== null && item.origin.toLowerCase() === rawManagedOrigin.toLowerCase())) {
        pushIfRoom(item);
      }
    }
    for (let i = 0; i < validCompanies.length; i++) {
      pushIfRoom(validCompanies[i]);
    }

    const pending: string[] = [];
    let unreadable = false;
    const removed = parsed['pendingRemovals'];
    if (removed !== undefined) {
      if (!Array.isArray(removed)) return { ok: false, error: 'corrupted_records', lostActiveId: rawActive };
      for (let i = 0; i < removed.length; i++) {
        const scope = removed[i] as Object;
        // A malformed record or an older registry may also name a saved or managed server.
        if (typeof scope !== 'string' || !/^inst_[0-9a-f]{24}$/.test(scope) || savedIds.has(scope)) {
          unreadable = true;
          continue;
        }
        pending.push(scope);
      }
    }
    // Earlier releases only stored individual scopes. Never discard a damaged list or its address bindings.
    const owners: Record<string, string> = {};
    if (parsed['removalInstallations'] !== undefined) {
      const raw = asObj(parsed['removalInstallations']);
      if (raw === null) return { ok: false, error: 'corrupted_records', lostActiveId: rawActive };
      for (const scope of Object.keys(raw)) {
        const owner = raw[scope];
        if (!pending.includes(scope) || typeof owner !== 'string' || !UUID_RE.test(owner)) {
          unreadable = true;
          continue;
        }
        owners[scope] = owner;
      }
    }
    const loaded: SavedInstanceRecord[] = [createOfficialInstanceRecord()];
    for (let i = 0; i < prioritized.length; i++) {
      loaded.push(prioritized[i]);
    }
    this.restoreSnapshot({
      activeId: rawActive,
      managedInstanceId: rawManaged && rawManaged.length > 0 ? rawManaged : null,
      managedOrigin: rawManagedOrigin && rawManagedOrigin.length > 0 ? rawManagedOrigin : null,
      instances: loaded,
      pendingRemovals: unreadable ? [] : pending,
      removalInstallations: owners,
      storageGeneration: generation,
      retiredAddresses: retired,
    });

    if (unreadable) return { ok: false, error: 'corrupted_records', lostActiveId: rawActive };
    if (this.recoveryPending || (rawActive !== OFFICIAL_INSTANCE_ID && this.activeId !== rawActive)) {
      return { ok: false, error: 'active_instance_lost', lostActiveId: rawActive };
    }
    if (droppedCorrupted > 0 && rawActive !== OFFICIAL_INSTANCE_ID) {
      return { ok: false, error: 'corrupted_records', lostActiveId: rawActive };
    }
    return { ok: true, error: '', lostActiveId: '' };
  }

  private restoreSnapshot(snap: InstanceRegistrySnapshot): void {
    const next: SavedInstanceRecord[] = [createOfficialInstanceRecord()];
    for (let i = 0; i < snap.instances.length; i++) {
      const item = snap.instances[i];
      if (item.id === OFFICIAL_INSTANCE_ID) {
        continue;
      }
      if (!next.some((existing: SavedInstanceRecord): boolean => existing.id === item.id || existing.origin === item.origin)) {
        next.push(cloneInstanceRecord(item));
      }
    }
    this.instances = next;
    this.storageGeneration = snap.storageGeneration;
    this.retiredAddresses = snap.retiredAddresses?.slice() ?? [];
    this.removed.clear();
    this.removalOwners.clear();
    for (const scope of snap.pendingRemovals ?? []) {
      if (!/^inst_[0-9a-f]{24}$/.test(scope) || this.findById(scope) !== null) continue;
      this.removed.add(scope);
      const owner = snap.removalInstallations?.[scope];
      if (owner !== undefined) this.removalOwners.set(scope, owner);
    }
    let restoredOrigin: string | null = null;
    if (snap.managedOrigin !== undefined && snap.managedOrigin !== null && snap.managedOrigin.trim().length > 0) {
      const check = canonicalizeCompanyServerOrigin(snap.managedOrigin);
      if (check.ok) {
        restoredOrigin = (check as CanonicalOriginOk).origin;
      }
    }
    const managedMatch = snap.managedInstanceId !== null
      ? this.instances.find((item: SavedInstanceRecord): boolean =>
        (item.id === snap.managedInstanceId || item.instanceId === snap.managedInstanceId) &&
        item.mode === 'self-hosted')
      : (restoredOrigin !== null
        ? this.instances.find((item: SavedInstanceRecord): boolean =>
          item.origin === restoredOrigin && item.mode === 'self-hosted')
        : undefined);
    this.managedInstanceId = managedMatch !== undefined
      ? managedMatch.id
      : (snap.managedInstanceId !== null && snap.managedInstanceId !== OFFICIAL_INSTANCE_ID && restoredOrigin !== null
        ? snap.managedInstanceId
        : null);
    this.managedOrigin = restoredOrigin !== null ? restoredOrigin : (managedMatch !== undefined ? managedMatch.origin : null);
    this.recoveryPending = false;
    if (managedMatch !== undefined) {
      this.activeId = managedMatch.id;
    } else if (this.instances.some((item: SavedInstanceRecord): boolean => item.id === snap.activeId)) {
      this.activeId = snap.activeId;
    } else {
      this.activeId = OFFICIAL_INSTANCE_ID;
      this.recoveryPending = true;
    }
  }
}

function validRetiredAddress(item: InstanceAddress): boolean {
  if (!item || typeof item.origin !== 'string' || typeof item.instanceId !== 'string' ||
    !UUID_RE.test(item.instanceId)) return false;
  const parsed = canonicalizeCompanyServerOrigin(item.origin);
  return parsed.ok && parsed.origin === item.origin && (item.storageGeneration === undefined ||
    (typeof item.storageGeneration === 'string' && /^[0-9a-f]{24}$/.test(item.storageGeneration)));
}

function parseStoredCertificate(raw: Object | undefined): TrustedCertificateRecord | null {
  const obj = asObj(raw);
  if (obj === null) {
    return null;
  }
  const fp = typeof obj['fingerprintSha256'] === 'string' ? (obj['fingerprintSha256'] as string).trim().toLowerCase() : '';
  const pin = typeof obj['spkiPin'] === 'string' ? (obj['spkiPin'] as string).trim() : '';
  const trustModeRaw = obj['trustMode'];
  const trustMode: InstanceTrustMode | null =
    trustModeRaw === 'system' ? 'system' : (trustModeRaw === 'pinned' ? 'pinned' : null);
  const notBeforeMs = typeof obj['notBeforeMs'] === 'number' && Number.isFinite(obj['notBeforeMs'] as number)
    ? (obj['notBeforeMs'] as number) : 0;
  const notAfterMs = typeof obj['notAfterMs'] === 'number' && Number.isFinite(obj['notAfterMs'] as number)
    ? (obj['notAfterMs'] as number) : 0;
  const trustedAtMs = typeof obj['trustedAtMs'] === 'number' && Number.isFinite(obj['trustedAtMs'] as number)
    ? (obj['trustedAtMs'] as number) : 0;
  if (!/^[0-9a-f]{64}$/.test(fp) || pin.length === 0 || trustMode === null || notAfterMs < notBeforeMs) {
    return null;
  }
  return {
    fingerprintSha256: fp,
    spkiPin: pin,
    issuer: typeof obj['issuer'] === 'string' ? cleanDisplayText(obj['issuer'] as string, 200) : '',
    subject: typeof obj['subject'] === 'string' ? cleanDisplayText(obj['subject'] as string, 200) : '',
    sans: readStringArray(obj['sans'], 64),
    notBeforeMs,
    notAfterMs,
    trustMode,
    trustedAtMs,
    verifiedOutOfBand: obj['verifiedOutOfBand'] === true,
  };
}

function parseStoredInstanceRecord(raw: Object): SavedInstanceRecord | null {
  const obj = asObj(raw);
  if (obj === null) {
    return null;
  }
  const id = typeof obj['id'] === 'string' ? (obj['id'] as string).trim() : '';
  if (id === OFFICIAL_INSTANCE_ID) {
    return createOfficialInstanceRecord();
  }
  const instanceId = typeof obj['instanceId'] === 'string' ? (obj['instanceId'] as string).trim() : '';
  const originRaw = typeof obj['origin'] === 'string' ? (obj['origin'] as string).trim() : '';
  const originCheck = canonicalizeCompanyServerOrigin(originRaw);
  if (!UUID_RE.test(instanceId) || !originCheck.ok) {
    return null;
  }
  const expectedId = computeInstanceScopeKey(originCheck.origin, instanceId);
  if (id !== expectedId) {
    return null;
  }
  const mode = obj['mode'];
  if (mode !== 'self-hosted') {
    return null;
  }
  const cert = parseStoredCertificate(obj['certificate']);
  if (cert === null) {
    return null;
  }
  const egressRaw = obj['egress'];
  if (egressRaw !== 'internal') {
    return null;
  }
  const egress: InstanceEgress = 'internal';
  const recoveryRaw = obj['recovery'];
  if (recoveryRaw !== 'members-only' && recoveryRaw !== 'company-optional') {
    return null;
  }
  const recovery: InstanceRecovery = recoveryRaw === 'company-optional' ? 'company-optional' : 'members-only';
  const name = typeof obj['name'] === 'string' ? cleanDisplayText(obj['name'] as string, 100) : '';
  const minVerRaw = typeof obj['minimumClientVersion'] === 'string' ? (obj['minimumClientVersion'] as string).trim() : '';
  if (!isValidStableVersion(minVerRaw)) {
    return null;
  }
  const minVer = minVerRaw;
  const tokenPath = typeof obj['tokenPath'] === 'string' ? (obj['tokenPath'] as string).trim() : '';
  const revokePath = typeof obj['revokePath'] === 'string' ? (obj['revokePath'] as string).trim() : '';
  const mePath = typeof obj['mePath'] === 'string' ? (obj['mePath'] as string).trim() : '';
  const oidcStartPath = typeof obj['oidcStartPath'] === 'string' ? (obj['oidcStartPath'] as string).trim() : '';
  const oidcIssuer = typeof obj['oidcIssuer'] === 'string' ? (obj['oidcIssuer'] as string).trim() : '';
  if (!isSafeRelativePath(tokenPath) || !isSafeRelativePath(revokePath) ||
    !isSafeRelativePath(mePath) || !isSafeRelativePath(oidcStartPath) ||
    !isValidHttpsIssuerUrl(oidcIssuer)) {
    return null;
  }
  const modules = readStringArray(obj['modules'], 32);
  if (modules.length === 0 || !modules.includes('account')) {
    return null;
  }
  const policyObj = asObj(obj['policy']);
  const rawAllowedRelays = policyObj !== null ? readStringArray(policyObj['allowedRelayOrigins'], 32) : [];
  const validAllowedRelays: string[] = [];
  for (let i = 0; i < rawAllowedRelays.length; i++) {
    const parsedRelay = isValidHttpsOriginInternal(rawAllowedRelays[i]);
    if (parsedRelay !== null && !validAllowedRelays.includes(parsedRelay.origin)) {
      validAllowedRelays.push(parsedRelay.origin);
    }
  }
  const policy: InstancePolicyDocument = {
    minimumClientVersion: minVer,
    modules,
    egress,
    recovery,
    policyVersion: policyObj !== null && typeof policyObj['policyVersion'] === 'number' &&
      Number.isSafeInteger(policyObj['policyVersion'] as number) && (policyObj['policyVersion'] as number) >= 1
      ? (policyObj['policyVersion'] as number) : 1,
    policyExpiresAtMs: policyObj !== null && typeof policyObj['policyExpiresAtMs'] === 'number' &&
      Number.isFinite(policyObj['policyExpiresAtMs'] as number)
      ? (policyObj['policyExpiresAtMs'] as number) : null,
    allowOfficialRelay: policyObj !== null ? readOptionalBool(policyObj, 'allowOfficialRelay') : null,
    allowPublicMarketplace: policyObj !== null ? readOptionalBool(policyObj, 'allowPublicMarketplace') : null,
    allowPublicUpdateCheck: policyObj !== null ? readOptionalBool(policyObj, 'allowPublicUpdateCheck') : null,
    allowExternalAvatars: policyObj !== null ? readOptionalBool(policyObj, 'allowExternalAvatars') : null,
    allowExternalSiteIcons: policyObj !== null ? readOptionalBool(policyObj, 'allowExternalSiteIcons') : null,
    allowVendorPush: policyObj !== null ? readOptionalBool(policyObj, 'allowVendorPush') : null,
    allowPersonalMode: policyObj !== null ? readOptionalBool(policyObj, 'allowPersonalMode') : null,
    allowedRelayOrigins: validAllowedRelays,
    requiredCapabilities: policyObj !== null ? readStringArray(policyObj['requiredCapabilities'], 32) : [],
  };
  return {
    id: expectedId,
    instanceId,
    origin: originCheck.origin,
    name: name.length > 0 ? name : displayHostOfOrigin(originCheck.origin),
    mode: 'self-hosted',
    egress,
    recovery,
    oidcIssuer,
    oidcStartPath,
    tokenPath,
    revokePath,
    mePath,
    minimumClientVersion: minVer,
    modules: policy.modules.slice(),
    policy,
    certificate: cert,
    addedAtMs: typeof obj['addedAtMs'] === 'number' && Number.isFinite(obj['addedAtMs'] as number)
      ? (obj['addedAtMs'] as number) : 0,
    lastCheckedAtMs: typeof obj['lastCheckedAtMs'] === 'number' && Number.isFinite(obj['lastCheckedAtMs'] as number)
      ? (obj['lastCheckedAtMs'] as number) : 0,
  };
}
