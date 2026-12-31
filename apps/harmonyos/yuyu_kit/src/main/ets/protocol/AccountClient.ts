// Kettu account client: OAuth PKCE sign-in, token storage and refresh, profile,
// relay tokens, and the account's device list. Pure ArkTS: the platform injects
// the HTTP transport, the credential vault, and the PKCE randomness.

import { concatBytes, decodeBase64, encodeBase64, utf8Encode } from '../crypto/BaseEncoding';
import { REPORT_MAX_BYTES, safeReportText, validReportId } from '../yuyu/PhoneReport';
import type { PhoneReport } from '../yuyu/PhoneReport';
import { currentCryptoPrimitives } from '../crypto/Primitives';
import type { Ed25519KeyPair } from '../crypto/Primitives';
import { SESSION_PROOF_HEADER, sessionKeyHash, signSessionProof } from '../crypto/SessionProof';
import type { RelayGroup } from './ProtocolTypes';
import { effectiveRelayGroups, parseRelayGroups, relayTokenGroups, relayTokenMatchesAccount, relayTokenNode } from './Relay';
import type { RenewalView, SessionRenewal, SessionVault } from './SessionRenewal';
import {
  YUYU_ACCOUNT_CLIENT_ID,
  YUYU_DAEMON_CLIENT_ID,
  YUYU_REDIRECT_URI,
  YUYU_SITE,
  yuyuSitePrefix,
} from '../yuyu/YuyuBrand';
import {
  DEFAULT_ME_PATH,
  DEFAULT_OIDC_START_PATH,
  DEFAULT_REVOKE_PATH,
  DEFAULT_TOKEN_PATH,
  INSTANCE_DISCOVERY_PATH,
  isClientVersionBelowMinimum,
  OFFICIAL_INSTANCE_ID,
  parseInstanceDiscovery,
  parseStableVersionParts,
} from '../yuyu/InstanceModels';
import type { InstanceDiscoveryDocument, InstanceMode } from '../yuyu/InstanceModels';

// This app's public OAuth client: PKCE S256 and a private-use redirect scheme (RFC 8252).
export const ACCOUNT_ORIGIN: string = YUYU_SITE;
export const ACCOUNT_CLIENT_ID: string = YUYU_ACCOUNT_CLIENT_ID;
export const ACCOUNT_DAEMON_CLIENT_ID: string = YUYU_DAEMON_CLIENT_ID;
export const ACCOUNT_REDIRECT_URI: string = YUYU_REDIRECT_URI;
/** How long a sign-out waits before it asks a service that was away once more. */
export const REVOKE_RETRY_DELAY_MS = 1500;
export const RELAY_TOKEN_RENEW_MS = 10 * 60 * 1000;
const MAX_RELAY_LIFETIME_MS = 24 * 60 * 60 * 1000;
const LEGACY_MARGIN_MS = 30000;
export const SELF_HOSTED_MAX_TOKEN_LIFETIME_S = 15 * 60;

export interface AccountInstanceConfig {
  /** Reserve the order before sending. Deliver only a verified document from this installation. */
  beginDiscovery?: () => (document: InstanceDiscoveryDocument) => void;
  /** Recheck existing routes before observers reconnect with the new account. */
  onAccountChanged?: () => void;
  instanceId: string;
  origin: string;
  mode: InstanceMode;
  oidcStartPath: string;
  tokenPath: string;
  revokePath: string;
  mePath: string;
  minimumClientVersion: string;
}

export function defaultAccountInstanceConfig(): AccountInstanceConfig {
  return {
    instanceId: OFFICIAL_INSTANCE_ID,
    origin: ACCOUNT_ORIGIN,
    mode: 'hosted',
    oidcStartPath: DEFAULT_OIDC_START_PATH,
    tokenPath: DEFAULT_TOKEN_PATH,
    revokePath: DEFAULT_REVOKE_PATH,
    mePath: DEFAULT_ME_PATH,
    minimumClientVersion: '0.0.0',
  };
}

/** Who signs what a server recorded. */
export interface ServerSigner {
  /** The server's own ID. */
  instanceId: string;
  /** The key in use first. None on a server without teams. */
  receiptKeys: Uint8Array[];
}

/** What the sign-in page learns of this app on this device: `client_info`. */
export interface ClientInfo {
  kind: string;
  name: string;
  os: string;
  arch: string;
  version: string;
}

export interface AccountProfile {
  id: string;
  email: string;
  name?: string | null;
  avatarUrl?: string | null;
  instanceAdmin?: boolean;
}

export interface DaemonClientInfo {
  name: string;
  os: string;
  arch: string;
  version: string | null;
  user?: string;
}

export type DaemonDelegationMode = 'new' | 'existing';

export interface DelegatedDaemon {
  familyId: string;
  refreshToken: string;
  account: AccountProfile;
  subscription: string;
}

/** A reservation stays on the issuing phone and never goes to the computer. */
export interface DaemonReservation {
  familyId: string;
  ticket: string;
  account: AccountProfile;
  subscription: string;
}

interface DaemonDelivery {
  refreshToken: string;
}

interface DaemonMetadata extends DaemonClientInfo {
  kind: string;
  device_id: string;
}

interface DaemonPreparation {
  client_info: DaemonMetadata;
  mode: DaemonDelegationMode;
}

interface DaemonHandoff {
  familyId: string;
  ticket: string;
  action: 'deliver' | 'discard';
}

interface DaemonResponse {
  familyId?: string;
  ticket?: string;
  refresh_token?: string;
  account?: AccountProfile;
  subscription?: AccountSubscription;
}

const DAEMON_PREPARE = '/api/v1/me/clients/daemon/prepare';
const DAEMON_HANDOFF = '/api/v1/me/clients/daemon/handoff';

export interface AccountPlan {
  id: string;
  name: string;
  /** Null when unlimited. */
  maxDevices: number | null;
  storageBytes: number;
}

export interface AccountUsage {
  devices: number;
  storageBytes: number;
}

export interface AccountReading {
  account: AccountProfile;
  subscription: AccountSubscription;
  plan?: AccountPlan | null;
  usage?: AccountUsage | null;
  /** Relay pool groups granted to this account (`'official'`, `'community'`). */
  relayGroups?: RelayGroup[];
  instanceId?: string;
  mode?: InstanceMode;
}

interface SelfHostedMeAccount {
  id?: string;
  instanceAdmin?: boolean;
  name?: string | null;
}

export function sanitizeSelfHostedDisplayName(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    // Strip ASCII control chars, DEL, line/paragraph separators, and Unicode bidi/format controls.
    if (code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029 ||
      (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069) ||
      code === 0x200e || code === 0x200f || code === 0xfeff) {
      continue;
    }
    out += raw.charAt(i);
  }
  const trimmed = out.trim();
  // Check for email-shaped '@' BEFORE truncating to 100 chars.
  if (trimmed.length === 0 || trimmed.includes('@')) {
    return null;
  }
  return trimmed.slice(0, 100).trim();
}

interface SelfHostedMeResponse {
  instanceId?: string;
  account?: SelfHostedMeAccount;
}

interface AccountMeResponse {
  account: AccountProfile;
  subscription: AccountSubscription;
  plan?: AccountPlan | null;
  usage?: AccountUsage | null;
  relayGroups?: unknown;
  relay_groups?: unknown;
}

interface AccountSubscription {
  status: string;
}

export interface AccountTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  /** From a company server: how long the access lasts, and how long the sign-in can be renewed. */
  lifetimeMs?: number;
  sessionEndsInMs?: number;
}

export interface AccountRelayToken {
  token: string;
  /** Renew at the usual time, even when the signer permits longer offline use. */
  expiresAt: number;
  validUntil?: number;
  serverTime?: number;
  /** Relay groups authorized by the relay token (or response payload). */
  relayGroups?: RelayGroup[];
  /** The tokens made for one node each, by the node's region id. */
  nodeTokens?: Map<string, RelayNodeCredential>;
}

interface NodeTokenResponse {
  token: string;
  expiresAt: number;
  validUntil?: number;
}

interface RelayNodeCredential extends RdCredential {
  validUntil?: number;
}

interface RelayReceipt {
  server?: number;
  wall: number;
  uptime: number;
}

export interface RdCredential {
  token: string;
  expiresAtMs: number;
}

export interface RdCredentialSet extends RdCredential {
  nodeTokens: Map<string, RdCredential>;
}

interface RdTokenResponse {
  token: string;
  expiresAt: number;
  nodeTokens?: Record<string, NodeTokenResponse>;
}

interface RelayTokenResponse {
  token: string;
  expiresAt: number;
  validUntil?: number;
  receipt?: RelayReceipt;
  relayGroups?: unknown;
  relay_groups?: unknown;
  nodeTokens?: Record<string, NodeTokenResponse>;
}

const MAX_NODE_TOKENS = 48;

function validDeadline(until: number | undefined, expires: number, received: number): number | undefined {
  return until !== undefined && count(until) && until >= expires && until <= received + MAX_RELAY_LIFETIME_MS
    ? until : undefined;
}

// Equality check only. The refusal list never retains a bearer string.
function refusalKey(token: string): string {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < token.length; i++) {
    a = Math.imul(a ^ token.charCodeAt(i), 0x01000193);
    b = Math.imul(b ^ token.charCodeAt(i), 0x85ebca6b);
  }
  return `${a}:${b}`;
}

function mainDeadline(held: AccountRelayToken, margin: number = LEGACY_MARGIN_MS): number {
  return held.token ? (held.validUntil ?? held.expiresAt - margin) : 0;
}

function nodeDeadline(node: RelayNodeCredential): number {
  return node.validUntil ?? node.expiresAtMs - LEGACY_MARGIN_MS;
}

// The desktop exchange never supplies a receipt time and retains its original expiry rules.
function readNodeTokens(raw: Record<string, NodeTokenResponse> | undefined, now: number,
  received?: number): Map<string, RelayNodeCredential> {
  const nodes = new Map<string, RelayNodeCredential>();
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const id of Object.keys(raw)) {
      if (nodes.size >= MAX_NODE_TOKENS) break;
      const item = raw[id];
      if (id !== 'main' && /^[a-z0-9][a-z0-9-]{0,31}$/.test(id) && item && nonempty(item.token) &&
        item.token.startsWith('kr2.') && item.token.length <= 4096 && count(item.expiresAt)) {
        const until = received === undefined ? undefined : validDeadline(item.validUntil, item.expiresAt, received);
        if ((until ?? item.expiresAt) <= now ||
          (received !== undefined && item.expiresAt > received + MAX_RELAY_LIFETIME_MS)) continue;
        const node: RelayNodeCredential = { token: item.token, expiresAtMs: item.expiresAt };
        if (until !== undefined) node.validUntil = until;
        nodes.set(id, node);
      }
    }
  }
  return nodes;
}

export interface AccountResponse {
  status: number;
  body: string;
  /** Under lower-case names, from a transport that passes them on. */
  headers?: Record<string, string>;
}

// A team departure must not be replayed after an authentication refusal.
export function isTeamLeaveStep(path: string): boolean {
  return /^\/api\/v1\/teams\/[^/]+\/leave\/(preview|confirm)$/.test(path);
}

export const REPORT_PATH = '/api/v1/reports';

interface ReportCapabilities {
  assistantConsent?: string;
}

interface ReportReceipt {
  id?: string;
}

export interface AccountTransport {
  /**
   * `quiet` marks a request the app repeats by itself, whose failure no page may show yet. `maxAnswerBytes` is for
   * what can answer at more length than a sign-in does.
   */
  request(path: string, method: string, headers: Record<string, string>, body: string | ArrayBuffer,
    quiet?: boolean, maxAnswerBytes?: number): Promise<AccountResponse>;
}

/** What one of the app's features asks as the signed-in account. */
export interface AccountRequest {
  method: string;
  path: string;
  /** JSON, or a binary form for the problem report endpoint only. */
  body?: string | ArrayBuffer;
  canSend?: () => boolean;
  headers?: Record<string, string>;
  quiet?: boolean;
  maxAnswerBytes?: number;
}

/** A client signed in to the account: a device as `GET /api/v1/me/clients` lists it. */
export interface ListedClient {
  id: string;
  /** Undefined for a kind this app does not know yet; the row is kept. */
  kind: string | undefined;
  name: string;
  os: string;
  version: string | null;
  /** Unix milliseconds of the last use, null when the service never said. */
  lastUsedAt: number | null;
  current: boolean;
}

export function isComputerClient(client: ListedClient): boolean {
  return client.kind === 'desktop' || client.kind === 'daemon';
}

interface TokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  session_expires_in?: number;
}

export interface ServiceFailure {
  error?: string;
  reason?: string;
  devices?: number;
  maxDevices?: number;
  /** Unix seconds, with a proof refused for its time. */
  serverTime?: number;
}

/** What a company server lists this device under. */
interface ClientName {
  name: string;
  os: string;
  arch: string;
  version: string;
}

export class AccountError extends Error {
  code: string;
  reason: string;
  status: number;
  devices?: number;
  maxDevices?: number;
  retryAfterMs?: number;

  constructor(code: string, reason: string = '', status: number = 0) {
    // Only stable local codes may reach the UI or diagnostics.
    super('Account request failed');
    this.code = code;
    this.reason = reason;
    this.status = status;
  }
}

export function accountForm(fields: Record<string, string>): string {
  return Object.keys(fields).map((key: string) =>
    `${encodeURIComponent(key)}=${encodeURIComponent(fields[key])}`).join('&');
}

function nonempty(value: string): boolean {
  return typeof value === 'string' && value.length > 0;
}

function count(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function validPlan(plan: AccountPlan | null | undefined): boolean {
  return plan !== null && typeof plan === 'object' && nonempty(plan.id) && nonempty(plan.name) &&
    (plan.maxDevices === null || count(plan.maxDevices)) && count(plan.storageBytes);
}

function validUsage(usage: AccountUsage | null | undefined): boolean {
  return usage !== null && typeof usage === 'object' && count(usage.devices) && count(usage.storageBytes);
}

export function resolveAccountAvatarUrl(raw: string | null | undefined, origin: string = ACCOUNT_ORIGIN): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    return trimmed;
  }
  if (trimmed.startsWith('/')) {
    const base = origin.endsWith('/') ? origin.slice(0, origin.length - 1) : origin;
    return base + trimmed;
  }
  return null;
}

export function validSelfHostedAccount(reading: AccountReading, expectedInstanceId: string): boolean {
  return reading !== null && typeof reading === 'object' &&
    reading.mode === 'self-hosted' &&
    typeof reading.instanceId === 'string' && reading.instanceId === expectedInstanceId &&
    reading.account !== null && typeof reading.account === 'object' &&
    nonempty(reading.account.id) && typeof reading.account.instanceAdmin === 'boolean';
}

export function validAccount(reading: AccountReading): boolean {
  return reading !== null && typeof reading === 'object' &&
    reading.account !== null && typeof reading.account === 'object' &&
    nonempty(reading.account.id) && nonempty(reading.account.email) &&
    (reading.account.name === undefined || reading.account.name === null || typeof reading.account.name === 'string') &&
    (reading.account.avatarUrl === undefined || reading.account.avatarUrl === null || typeof reading.account.avatarUrl === 'string') &&
    reading.subscription !== null && typeof reading.subscription === 'object' && nonempty(reading.subscription.status) &&
    (reading.plan === undefined || reading.plan === null || validPlan(reading.plan)) &&
    (reading.usage === undefined || reading.usage === null || validUsage(reading.usage)) &&
    (reading.relayGroups === undefined || Array.isArray(reading.relayGroups));
}

const CLIENT_KINDS: string[] = ['desktop', 'daemon', 'ios', 'android', 'harmonyos', 'web'];
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/;

/** An ISO 8601 time as the service writes it, in unix milliseconds; null when it is not one. */
export function parseServiceDate(text: string): number | null {
  if (!ISO_DATE_RE.test(text)) {
    return null;
  }
  const parsed = Date.parse(text);
  return Number.isNaN(parsed) ? null : parsed;
}

/** One row of `GET /api/v1/me/clients`, or null when it is not a client row. */
export function parseListedClient(value: unknown): ListedClient | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const rec = value as Record<string, unknown>;
  const id = rec['id'];
  const name = rec['name'];
  if (typeof id !== 'string' || id.length === 0 || typeof name !== 'string') {
    return null;
  }
  const rawKind = rec['kind'];
  const kind = typeof rawKind === 'string' && CLIENT_KINDS.includes(rawKind) ? rawKind : undefined;
  const os = rec['os'];
  const version = rec['version'];
  const lastUsed = rec['lastUsedAt'];
  return {
    id,
    kind,
    name,
    os: typeof os === 'string' ? os : '',
    version: typeof version === 'string' ? version : null,
    lastUsedAt: typeof lastUsed === 'string' ? parseServiceDate(lastUsed) : null,
    current: rec['current'] === true,
  };
}

/** Every valid row of a `/me/clients` answer; invalid rows are dropped. */
export function parseClientList(value: unknown): ListedClient[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return [];
  }
  const rows = (value as Record<string, unknown>)['clients'];
  if (!Array.isArray(rows)) {
    return [];
  }
  const clients: ListedClient[] = [];
  for (let i = 0; i < rows.length; i++) {
    const client = parseListedClient(rows[i]);
    if (client !== null) {
      clients.push(client);
    }
  }
  return clients;
}

function daemonFailure(response: AccountResponse, preparing: boolean): AccountError {
  let body: ServiceFailure | null = null;
  try {
    body = JSON.parse(response.body) as ServiceFailure;
  } catch {
    // Even a truncated 409 is a conflict. It cannot prove revocation.
  }
  const status = response.status;
  if (status === 409) {
    if (preparing && body?.error === 'device_limit') {
      const limit = new AccountError('device_limit', '', status);
      if (typeof body.devices === 'number' && count(body.devices) &&
        typeof body.maxDevices === 'number' && count(body.maxDevices)) {
        limit.devices = body.devices;
        limit.maxDevices = body.maxDevices;
      }
      return limit;
    }
    const revoked = preparing && body?.error === 'device_conflict' && body.reason === 'request_revoked';
    return new AccountError('device_conflict', revoked ? 'request_revoked' : '', status);
  }
  if (status === 401 && body?.error === 'invalid_token') return new AccountError('invalid_token', '', status);
  if (status === 400 && body?.error === 'invalid_request') return new AccountError('invalid_request', '', status);
  return new AccountError('service', '', status);
}

/** The service's own word on a failure, or null when something in between answered. */
export function readServiceFailure(response: AccountResponse): ServiceFailure | null {
  try {
    const failure = JSON.parse(response.body) as ServiceFailure | null;
    return failure !== null && typeof failure === 'object' && typeof failure.error === 'string' ? failure : null;
  } catch {
    return null;
  }
}

function accountFailure(response: AccountResponse): AccountError {
  if (response.status === 426) {
    return new AccountError('client_upgrade_required', '', 426);
  }
  const failure = readServiceFailure(response);
  const codes: string[] = [
    'invalid_grant', 'invalid_token', 'account_disabled', 'device_limit', 'client_upgrade_required',
  ];
  const code = failure !== null && codes.includes(failure.error as string) ? failure.error as string : 'service';
  const reasons: string[] = ['signed_out_from_account_page', 'signed_out_by_admin', 'account_disabled',
    'refresh_token_reused', 'authorization_code_reused', 'expired'];
  const reason = failure !== null && typeof failure.reason === 'string' && reasons.includes(failure.reason)
    ? failure.reason : '';
  return new AccountError(code, reason, response.status);
}

/** The tokens in a company server's answer, or null when it holds none that can be used. */
export function readCompanyTokens(body: string, now: number): AccountTokens | null {
  let answer: TokenResponse | null;
  try {
    answer = JSON.parse(body) as TokenResponse | null;
  } catch {
    return null;
  }
  if (answer === null || typeof answer !== 'object' || !nonempty(answer.access_token) ||
    typeof answer.expires_in !== 'number' || !Number.isFinite(answer.expires_in) || answer.expires_in <= 0) {
    return null;
  }
  const lifetimeMs = Math.min(answer.expires_in, SELF_HOSTED_MAX_TOKEN_LIFETIME_S) * 1000;
  const ends = answer.session_expires_in;
  return {
    accessToken: answer.access_token,
    refreshToken: nonempty(answer.refresh_token) ? answer.refresh_token : '',
    expiresAt: now + lifetimeMs,
    lifetimeMs: lifetimeMs,
    sessionEndsInMs: typeof ends === 'number' && Number.isFinite(ends) && ends > 0 ? ends * 1000 : 0,
  };
}

/** Whether a sign-in was renewed for no time at all, as a company server does in the last second of one. */
export function isRenewedForNothing(body: string): boolean {
  try {
    const answer = JSON.parse(body) as TokenResponse | null;
    return answer !== null && typeof answer === 'object' && answer.session_expires_in === 0;
  } catch {
    return false;
  }
}

function stableClientVersion(version: string): string {
  const parts = parseStableVersionParts(version);
  return parts !== null ? `${parts[0]}.${parts[1]}.${parts[2]}` : '0.0.0';
}

function boundedClientInfo(client: ClientInfo): ClientInfo {
  return {
    kind: 'harmonyos',
    name: client.name.trim().slice(0, 100) || 'unknown',
    os: client.os.trim().slice(0, 40) || 'unknown',
    arch: client.arch.trim().slice(0, 40) || 'unknown',
    version: client.version.slice(0, 40),
  };
}

export class AccountService {
  private transport: AccountTransport;
  private now: () => number;
  private instance: AccountInstanceConfig;
  // How far the server's clock is ahead of this device's. Used for signing and nothing else.
  private clockAheadMs: number = 0;

  constructor(
    transport: AccountTransport,
    now: () => number = Date.now,
    instance?: AccountInstanceConfig,
  ) {
    this.transport = transport;
    this.now = now;
    this.instance = instance !== undefined ? instance : defaultAccountInstanceConfig();
  }

  instanceConfig(): AccountInstanceConfig {
    return this.instance;
  }

  /** `keyHash` binds the sign-in to a key, and goes only to a company server that said it renews sign-ins. */
  signInUrl(challenge: string, state: string, client: ClientInfo, language: string, keyHash: string = ''): string {
    if (this.instance.mode === 'self-hosted') {
      const stableVersion = stableClientVersion(client.version);
      if (isClientVersionBelowMinimum(stableVersion, this.instance.minimumClientVersion)) {
        throw new AccountError('client_upgrade_required', '', 426);
      }
      // GET /api/auth/oidc/start refuses any parameter it does not know.
      const fields: Record<string, string> = {
        client_id: ACCOUNT_CLIENT_ID,
        client_version: stableVersion,
        redirect_uri: ACCOUNT_REDIRECT_URI,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state: state,
      };
      if (keyHash.length > 0) {
        fields['bind_pk_sha256'] = keyHash;
      }
      return `${this.instance.origin}${this.instance.oidcStartPath}?${accountForm(fields)}`;
    }
    const normalized = boundedClientInfo(client);
    const fields: Record<string, string> = {
      client_id: ACCOUNT_CLIENT_ID,
      redirect_uri: ACCOUNT_REDIRECT_URI,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: state,
      client_info: JSON.stringify(normalized),
    };
    return `${this.instance.origin}${yuyuSitePrefix(language === 'zh-CN')}/signin/app/?${accountForm(fields)}`;
  }

  /**
   * Whether a company server renews sign-ins, which it can start or stop doing between two of them. Throws when it
   * gives no answer that can be read, which is not a no: a sign-in for 15 minutes would take the place of one for days.
   */
  async renewsSignIns(): Promise<boolean> {
    return (await this.discover()).renewsSignIns;
  }

  async signer(): Promise<ServerSigner> {
    const { instanceId, receiptKeys } = await this.discover();
    return {
      instanceId, receiptKeys: receiptKeys.map((key: string): Uint8Array => decodeBase64(key) as Uint8Array),
    };
  }

  private async discover(): Promise<InstanceDiscoveryDocument> {
    const accept = this.instance.beginDiscovery?.();
    const answer = await this.send(INSTANCE_DISCOVERY_PATH, 'GET', {}, '');
    const discovery = parseInstanceDiscovery(answer, this.instance.origin);
    if (!discovery.ok) {
      throw new AccountError('service');
    }
    // The official service is known by its address. The ID this app has for it is not its own.
    if (this.instance.mode === 'self-hosted') {
      if (discovery.document.instanceId !== this.instance.instanceId) throw new AccountError('instance_mismatch');
      accept?.(discovery.document);
    }
    return discovery.document;
  }

  /** Hands back whatever answered. What a refusal means is for the feature that asked to say. */
  async forward(accessToken: string, asked: AccountRequest): Promise<AccountResponse> {
    const headers: Record<string, string> = {};
    if (asked.headers !== undefined) {
      for (const name of Object.keys(asked.headers)) {
        headers[name] = asked.headers[name];
      }
    }
    headers['Authorization'] = `Bearer ${accessToken}`;
    const body = asked.body !== undefined ? asked.body : '';
    if (typeof body !== 'string') {
      if (asked.path !== REPORT_PATH || asked.method !== 'POST' || this.instance.mode !== 'hosted' ||
        this.instance.instanceId !== OFFICIAL_INSTANCE_ID || this.instance.origin !== ACCOUNT_ORIGIN ||
        asked.canSend?.() !== true) throw new AccountError('policy_blocked');
    } else if (body.length > 0) {
      headers['Content-Type'] = 'application/json';
    }
    return this.request(asked.path, asked.method, headers, body, asked.quiet, asked.maxAnswerBytes);
  }

  /** `key` is the one a company sign-in started with. */
  async exchange(code: string, verifier: string, key: Ed25519KeyPair | null = null): Promise<AccountTokens> {
    const fields: Record<string, string> = {
      grant_type: 'authorization_code', client_id: ACCOUNT_CLIENT_ID,
      redirect_uri: ACCOUNT_REDIRECT_URI, code: code, code_verifier: verifier,
    };
    if (key === null) {
      return this.tokens(fields);
    }
    fields['bind_pk'] = encodeBase64(key.publicKey);
    const answer = await this.signedForm(fields, key.seed);
    if (answer.status < 200 || answer.status >= 300) {
      throw accountFailure(answer);
    }
    const tokens = readCompanyTokens(answer.body, this.now());
    if (tokens === null) {
      throw new AccountError('service');
    }
    return tokens;
  }

  /** Asks a company server to go on with a sign-in. Each refusal means something else, so it comes back as it is. */
  async renew(refreshToken: string, seed: Uint8Array, clientVersion: string): Promise<AccountResponse> {
    const fields: Record<string, string> = {
      grant_type: 'refresh_token', refresh_token: refreshToken,
      client_id: ACCOUNT_CLIENT_ID, client_version: stableClientVersion(clientVersion),
    };
    return this.signedForm(fields, seed, true);
  }

  /** Names this device in a company server's list of signed-in devices, which knows only its kind until then. */
  async nameClient(accessToken: string, client: ClientInfo): Promise<void> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json',
    };
    const bounded = boundedClientInfo(client);
    const name: ClientName = {
      name: bounded.name, os: bounded.os, arch: bounded.arch, version: stableClientVersion(client.version),
    };
    await this.send('/api/v1/me/clients/current', 'PATCH', headers, JSON.stringify(name));
  }

  async refresh(refreshToken: string): Promise<AccountTokens> {
    if (this.instance.mode === 'self-hosted') {
      throw new AccountError('expired');
    }
    const fields: Record<string, string> = {
      grant_type: 'refresh_token', client_id: ACCOUNT_CLIENT_ID, refresh_token: refreshToken,
    };
    return this.tokens(fields);
  }

  async revoke(token: string): Promise<void> {
    if (this.instance.mode === 'self-hosted') {
      const fields: Record<string, string> = {
        token: token, client_id: ACCOUNT_CLIENT_ID,
      };
      await this.form(this.instance.revokePath, fields);
      return;
    }
    const fields: Record<string, string> = {
      token: token, token_type_hint: 'refresh_token', client_id: ACCOUNT_CLIENT_ID,
    };
    await this.form(this.instance.revokePath, fields);
  }

  async prepareDaemon(accessToken: string, info: DaemonClientInfo, mode: DaemonDelegationMode,
    requestId: string): Promise<DaemonReservation> {
    if (this.instance.mode === 'self-hosted') {
      throw new AccountError('unsupported');
    }
    if (typeof requestId !== 'string' || !/^d1_[A-Za-z0-9_-]{43}$/.test(requestId) ||
      (mode !== 'new' && mode !== 'existing')) {
      throw new AccountError('invalid_request');
    }
    const metadata: DaemonMetadata = {
      kind: 'daemon', device_id: requestId,
      name: info.name.trim().slice(0, 100) || 'unknown',
      os: info.os.trim().slice(0, 40) || 'unknown',
      arch: info.arch.trim().slice(0, 40) || 'unknown',
      version: info.version ? info.version.slice(0, 40) : null,
    };
    if (info.user?.trim()) metadata.user = info.user.trim().slice(0, 40);
    const payload: DaemonPreparation = { client_info: metadata, mode };
    const body = await this.daemonPost(DAEMON_PREPARE, accessToken, payload);
    const account = body.account;
    const status = body.subscription?.status;
    if (Object.keys(body).length !== 4 ||
      typeof body.familyId !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(body.familyId) ||
      typeof body.ticket !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.ticket) ||
      !account || !nonempty(account.id) || !nonempty(account.email) || account.email.length > 320 ||
      (account.name != null && (typeof account.name !== 'string' || account.name.length > 100)) ||
      (account.avatarUrl != null && (typeof account.avatarUrl !== 'string' || account.avatarUrl.length > 2048)) ||
      typeof status !== 'string' || !nonempty(status) || status.length > 64) {
      throw new AccountError('service');
    }
    return {
      familyId: body.familyId, ticket: body.ticket,
      account: { id: account.id, email: account.email, name: account.name || null, avatarUrl: account.avatarUrl || null },
      subscription: status,
    };
  }

  async deliverDaemon(accessToken: string, reservation: DaemonReservation): Promise<DaemonDelivery> {
    if (this.instance.mode === 'self-hosted') {
      throw new AccountError('unsupported');
    }
    const payload: DaemonHandoff = { familyId: reservation.familyId, ticket: reservation.ticket, action: 'deliver' };
    const body = await this.daemonPost(DAEMON_HANDOFF, accessToken, payload);
    if (Object.keys(body).length !== 1 || typeof body.refresh_token !== 'string' ||
      !/^ycr_[A-Za-z0-9_-]{43}$/.test(body.refresh_token)) {
      throw new AccountError('service');
    }
    return { refreshToken: body.refresh_token };
  }

  /** A 204 does not establish whether the ticket still existed. */
  async discardDaemon(accessToken: string, reservation: DaemonReservation): Promise<void> {
    if (this.instance.mode === 'self-hosted') {
      throw new AccountError('unsupported');
    }
    const payload: DaemonHandoff = { familyId: reservation.familyId, ticket: reservation.ticket, action: 'discard' };
    await this.daemonPost(DAEMON_HANDOFF, accessToken, payload, 204);
  }

  private async daemonPost(path: string, accessToken: string, payload: DaemonPreparation | DaemonHandoff,
    expectedStatus: number = 200): Promise<DaemonResponse> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json',
    };
    const raw = await this.send(path, 'POST', headers, JSON.stringify(payload), expectedStatus);
    if (expectedStatus === 204 && raw === '') return {};
    let body: DaemonResponse;
    try {
      body = JSON.parse(raw) as DaemonResponse;
    } catch {
      throw new AccountError('service');
    }
    if (expectedStatus === 204 || !body || typeof body !== 'object' || Array.isArray(body)) {
      throw new AccountError('service');
    }
    return body;
  }

  async me(accessToken: string, language: string): Promise<AccountReading> {
    const headers: Record<string, string> = { Authorization: `Bearer ${accessToken}`, 'Accept-Language': language };
    if (this.instance.mode === 'self-hosted') {
      const rawSelf = JSON.parse(await this.send(this.instance.mePath, 'GET', headers, '')) as SelfHostedMeResponse;
      if (rawSelf === null || typeof rawSelf !== 'object' || typeof rawSelf.instanceId !== 'string') {
        throw new AccountError('service');
      }
      if (rawSelf.instanceId !== this.instance.instanceId) {
        throw new AccountError('instance_mismatch');
      }
      const acct = rawSelf.account;
      if (acct === undefined || acct === null || typeof acct !== 'object' ||
        !nonempty(acct.id ?? '') || typeof acct.instanceAdmin !== 'boolean') {
        throw new AccountError('service');
      }
      const displayName = sanitizeSelfHostedDisplayName(acct.name);
      return {
        instanceId: rawSelf.instanceId,
        mode: 'self-hosted',
        account: {
          id: acct.id as string,
          email: '',
          name: displayName,
          avatarUrl: null,
          instanceAdmin: acct.instanceAdmin,
        },
        subscription: { status: 'self_hosted' },
        plan: null,
        usage: null,
      };
    }
    const rawReading = JSON.parse(await this.send(this.instance.mePath, 'GET', headers, '')) as AccountMeResponse;
    const reading: AccountReading = rawReading as AccountReading;
    // Optional plan readings can be absent or malformed without ending a valid sign-in, as on iOS.
    if (reading !== null && typeof reading === 'object') {
      reading.plan = validPlan(reading.plan) ? reading.plan : null;
      reading.usage = validUsage(reading.usage) ? reading.usage : null;
      const parsedGroups = parseRelayGroups(rawReading.relayGroups ?? rawReading.relay_groups);
      reading.relayGroups = parsedGroups;
    }
    if (!validAccount(reading)) {
      throw new AccountError('service');
    }
    // Keep only fields consumed by the app in secure persistence and UI state.
    const normalizedName: string | null | undefined =
      typeof reading.account.name === 'string'
        ? (reading.account.name.length > 0 ? reading.account.name : null)
        : reading.account.name;
    const profile: AccountProfile = { id: reading.account.id, email: reading.account.email, name: normalizedName };
    const resolvedAvatar = resolveAccountAvatarUrl(reading.account.avatarUrl, this.instance.origin);
    if (resolvedAvatar !== null) {
      profile.avatarUrl = resolvedAvatar;
    } else if (reading.account.avatarUrl === null) {
      profile.avatarUrl = null;
    }
    const plan: AccountPlan | null = reading.plan ? {
      id: reading.plan.id, name: reading.plan.name,
      maxDevices: reading.plan.maxDevices, storageBytes: reading.plan.storageBytes,
    } : null;
    const usage: AccountUsage | null = reading.usage ? {
      devices: reading.usage.devices, storageBytes: reading.usage.storageBytes,
    } : null;
    const normalized: AccountReading = {
      account: profile,
      subscription: { status: reading.subscription.status },
      plan: plan,
      usage: usage,
    };
    if (reading.relayGroups !== undefined) {
      normalized.relayGroups = reading.relayGroups;
    }
    return normalized;
  }

  // A dedicated exchange never populates the ordinary relay credential cache.
  async rdRelayToken(accessToken: string): Promise<RdCredentialSet> {
    if (this.instance.mode === 'self-hosted') {
      throw new AccountError('unsupported');
    }
    const headers: Record<string, string> = { Authorization: `Bearer ${accessToken}` };
    const raw = JSON.parse(await this.send('/api/v1/relay/token?rd=1', 'POST', headers, '')) as RdTokenResponse;
    const now = this.now();
    if (!raw || !nonempty(raw.token) || !raw.token.startsWith('kr1.') || raw.token.length > 4096 ||
      !count(raw.expiresAt) || raw.expiresAt <= now) throw new AccountError('service');
    return { token: raw.token, expiresAtMs: raw.expiresAt, nodeTokens: readNodeTokens(raw.nodeTokens, now) };
  }

  async relayToken(accessToken: string): Promise<AccountRelayToken> {
    if (this.instance.mode === 'self-hosted') {
      throw new AccountError('unsupported');
    }
    const headers: Record<string, string> = { Authorization: `Bearer ${accessToken}` };
    const response = await this.request('/api/v1/relay/token', 'POST', headers, '');
    if (response.status < 200 || response.status >= 300) {
      const failure = accountFailure(response);
      if (response.status === 429) {
        const delay = response.headers?.['retry-after'] ?? response.headers?.['Retry-After'] ?? '';
        const server = Date.parse(response.headers?.['date'] ?? response.headers?.['Date'] ?? '');
        const ms = /^\d+$/.test(delay) ? Number(delay) * 1000 :
          Date.parse(delay) - (count(server) ? server : this.now());
        if (count(ms) && ms > 0) failure.retryAfterMs = ms;
      }
      throw failure;
    }
    const raw = JSON.parse(response.body) as RelayTokenResponse;
    const wall = this.now();
    const date = Date.parse(response.headers?.['date'] ?? response.headers?.['Date'] ?? '');
    const extended = raw?.validUntil !== undefined || (raw?.nodeTokens !== undefined && raw.nodeTokens !== null &&
      Object.values(raw.nodeTokens).some((node: NodeTokenResponse): boolean => node?.validUntil !== undefined));
    const now = extended && count(date) ? date : wall;
    if (raw === null || !nonempty(raw.token) || raw.token.startsWith('kr2.') || raw.token.length > 4096 ||
      !count(raw.expiresAt) || raw.expiresAt > now + MAX_RELAY_LIFETIME_MS) {
      throw new AccountError('service');
    }
    const until = validDeadline(raw.validUntil, raw.expiresAt, now);
    if ((until ?? raw.expiresAt) <= now) throw new AccountError('service');
    const result: AccountRelayToken = { token: raw.token, expiresAt: raw.expiresAt };
    if (until !== undefined) {
      result.validUntil = until;
      result.serverTime = now;
    }
    const bodyGroups = parseRelayGroups(raw.relayGroups ?? raw.relay_groups);
    if (bodyGroups !== undefined) {
      result.relayGroups = bodyGroups;
    } else if (raw.token.startsWith('kr1.')) {
      result.relayGroups = effectiveRelayGroups(relayTokenGroups(raw.token));
    }
    // A nonempty table remains authoritative even if all its entries fail validation.
    const emptyTable = raw.nodeTokens === undefined || (raw.nodeTokens !== null && typeof raw.nodeTokens === 'object' &&
      !Array.isArray(raw.nodeTokens) && Object.keys(raw.nodeTokens).length === 0);
    const nodes = readNodeTokens(raw.nodeTokens, now, now);
    // Only one that names the node it was listed under may go there.
    for (const id of Array.from(nodes.keys())) {
      if (relayTokenNode(nodes.get(id)?.token) !== id) nodes.delete(id);
    }
    if (!emptyTable) {
      result.nodeTokens = nodes;
      for (const node of nodes.values()) {
        if (node.validUntil !== undefined) result.serverTime = now;
      }
    }
    return result;
  }

  /** The account's signed-in clients, computers and phones alike. */
  async clients(accessToken: string): Promise<ListedClient[]> {
    if (this.instance.mode === 'self-hosted') {
      throw new AccountError('unsupported');
    }
    const headers: Record<string, string> = { Authorization: `Bearer ${accessToken}` };
    return parseClientList(JSON.parse(await this.send('/api/v1/me/clients', 'GET', headers, '')));
  }

  /** Signs one of the account's clients out, as the account page's devices do. */
  async signOutClient(accessToken: string, id: string): Promise<void> {
    if (this.instance.mode === 'self-hosted') {
      throw new AccountError('unsupported');
    }
    const headers: Record<string, string> = { Authorization: `Bearer ${accessToken}` };
    await this.send(`/api/v1/me/clients/${encodeURIComponent(id)}`, 'DELETE', headers, '');
  }

  private async tokens(fields: Record<string, string>): Promise<AccountTokens> {
    const body = await this.form(this.instance.tokenPath, fields);
    if (this.instance.mode === 'self-hosted') {
      const tokens = readCompanyTokens(body, this.now());
      if (tokens === null) {
        throw new AccountError('service');
      }
      tokens.refreshToken = '';
      return tokens;
    }
    const result = JSON.parse(body) as TokenResponse;
    if (result === null || !nonempty(result.access_token) || !nonempty(result.refresh_token) ||
      typeof result.expires_in !== 'number' || !Number.isFinite(result.expires_in) || result.expires_in < 0) {
      throw new AccountError('service');
    }
    return {
      accessToken: result.access_token, refreshToken: result.refresh_token,
      expiresAt: this.now() + Math.max(0, result.expires_in - 60) * 1000,
    };
  }

  private async form(path: string, fields: Record<string, string>): Promise<string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded' };
    return this.send(path, 'POST', headers, accountForm(fields));
  }

  /**
   * A token request with a proof over its exact bytes. One refused for its time or its number has used up neither a
   * code nor a refresh token, so it is signed again, once for each.
   */
  private async signedForm(fields: Record<string, string>, seed: Uint8Array,
    quiet: boolean = false): Promise<AccountResponse> {
    const body = accountForm(fields);
    const refused: string[] = [];
    while (true) {
      const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded' };
      headers[SESSION_PROOF_HEADER] = await signSessionProof({
        seed: seed,
        instanceId: this.instance.instanceId,
        path: this.instance.tokenPath,
        body: body,
        time: Math.max(0, Math.floor((this.now() + this.clockAheadMs) / 1000)),
      });
      const response = await this.request(this.instance.tokenPath, 'POST', headers, body, quiet);
      const failure = readServiceFailure(response);
      const reason = failure !== null && typeof failure.reason === 'string' ? failure.reason : '';
      if (failure === null || failure.error !== 'invalid_session_proof' || refused.includes(reason)) {
        return response;
      }
      refused.push(reason);
      const serverTime = failure.serverTime;
      if (reason === 'clock_skew' && typeof serverTime === 'number' && Number.isFinite(serverTime) && serverTime > 0) {
        this.clockAheadMs = serverTime * 1000 - this.now();
      } else if (reason !== 'replayed') {
        return response;
      }
    }
  }

  private async request(path: string, method: string, headers: Record<string, string>, body: string | ArrayBuffer,
    quiet: boolean = false, maxAnswerBytes?: number): Promise<AccountResponse> {
    headers['Accept'] = 'application/json';
    try {
      return await this.transport.request(path, method, headers, body, quiet, maxAnswerBytes);
    } catch (error) {
      // A transport timeout can follow a successful upload. Token renewal uses a different path.
      if (path === REPORT_PATH && typeof body !== 'string' &&
        (!(error instanceof AccountError) || error.code === 'network')) {
        throw new AccountError('report_unconfirmed');
      }
      if (error instanceof AccountError) {
        throw error;
      }
      throw new AccountError('network');
    }
  }

  private async send(path: string, method: string, headers: Record<string, string>, body: string,
    daemonStatus?: number): Promise<string> {
    const response = await this.request(path, method, headers, body);
    if (daemonStatus !== undefined && response.status !== daemonStatus) {
      throw daemonFailure(response, path === DAEMON_PREPARE);
    }
    if (response.status >= 200 && response.status < 300) {
      return response.body;
    }
    throw accountFailure(response);
  }
}

export interface AccountVault {
  read(): string | null;
  write(value: string): void;
}

/** The binding is authenticated data, not part of the record. */
export interface RelayVault {
  read(binding: string): string | null;
  readAsync?: (binding: string) => Promise<string | null>;
  readInvalidation?: (binding: string) => string | null;
  writeInvalidation?: (binding: string, marker: string | null) => void;
  write(binding: string, value: string): void;
  remove(): void;
}

export interface AccountCrypto {
  randomToken(bytes: number): string;
  challenge(verifier: string): Promise<string>;
}

interface PendingSignIn {
  verifier: string;
  state: string;
  expiresAt: number;
  instanceId?: string;
  /** The address of the server it began at. */
  origin?: string;
  /** It started with a key of its own, which the session vault keeps until the browser comes back. */
  hasKey?: boolean;
  /** What the company server then lists this device under. */
  client?: ClientInfo;
}

/** One browser sign-in on its way. Switching servers leaves it running; cancelling it does not. */
interface SignInAttempt {
  cancelled: boolean;
}

interface SavedAccount {
  refreshToken: string;
  /** Private to this encrypted login. Only authorized refresh rotation carries the binding forward. */
  relayScope?: string;
  relayRotation?: string;
  reading: AccountReading | null;
  pending: PendingSignIn | null;
  accessToken?: string;
  accessExpiresAt?: number;
  instanceId?: string;
  origin?: string;
  expiredOnLeave?: boolean;
  /** The company server renews this sign-in, whose secrets are in the session vault and never here. */
  renews?: boolean;
  /** Why the company server ended the last sign-in, for the page until the next one. */
  endedBy?: string;
}

/** What a request can fail with once its sign-in is over. */
const SIGN_IN_ENDS: string[] = ['invalid_grant', 'invalid_token', 'account_disabled', 'expired', 'instance_mismatch'];

/** What `SessionRenewal` says when a company server ends a sign-in. */
const COMPANY_SIGN_IN_ENDS: string[] = ['expired', 'no_access', 'account_disabled', 'signed_out_for_safety',
  'signed_out_elsewhere', 'signed_out_by_admin'];

export interface AccountViewState {
  status: 'loading' | 'signedOut' | 'signingIn' | 'signedIn';
  busy: boolean;
  reading: AccountReading | null;
  error: string;
  reason?: string;
  /** Effective relay pool groups authorized for this account (`[]` when signed out). */
  relayGroups?: RelayGroup[];
  instanceId?: string;
  mode?: InstanceMode;
  accessExpiresAt?: number;
  /** Why a company sign-in that still stands gives no access for now. */
  accessTrouble?: string;
  /** When the company server asks for the browser again whatever happens, in unix milliseconds. */
  sessionEndsAt?: number;
  /** Populated ONLY when launching the system browser fails (`error === 'browser'`) for copy-link fallback. */
  lastSignInUrl?: string;
}

export function initialAccountState(): AccountViewState {
  return { status: 'loading', busy: false, reading: null, error: '' };
}

function emptyAccount(): SavedAccount {
  return { refreshToken: '', reading: null, pending: null };
}

function sameServer(a: AccountInstanceConfig, b: AccountInstanceConfig): boolean {
  return a.mode === b.mode && a.instanceId === b.instanceId && a.origin === b.origin;
}

/** Whether nothing was saved since a sign-in cleared this vault to finish. */
function isVacant(vault: AccountVault): boolean {
  const raw = vault.read();
  const saved = raw === null ? emptyAccount() : JSON.parse(raw) as SavedAccount;
  return saved !== null && saved.refreshToken === '' && saved.reading === null && saved.pending === null;
}

/** Puts a rotated token in place of the one it replaces, if that vault still holds it. */
function replaceRefreshToken(vault: AccountVault, spent: string, rotated: string): boolean {
  try {
    const raw = vault.read();
    const saved = raw === null ? null : JSON.parse(raw) as SavedAccount;
    if (saved === null || saved.refreshToken !== spent) {
      return false;
    }
    if (saved.relayScope && saved.relayRotation === refusalKey(spent)) saved.relayRotation = refusalKey(rotated);
    saved.refreshToken = rotated;
    vault.write(JSON.stringify(saved));
    return true;
  } catch {
    return false;
  }
}

/** What a sign-in comes back with from the browser. */
export interface AccountCallback {
  state?: string;
  code?: string;
  error?: string;
  /** Each server it says it is from, for the sign-in to check. */
  servers: string[];
}

export function accountCallback(uri: string): AccountCallback | null {
  if (!uri.startsWith(`${ACCOUNT_REDIRECT_URI}?`) || uri.includes('#') || uri.length > 16384) {
    return null;
  }
  const result: AccountCallback = { servers: [] };
  const seen: string[] = [];
  try {
    for (const field of uri.slice(ACCOUNT_REDIRECT_URI.length + 1).split('&')) {
      const separator = field.indexOf('=');
      if (separator < 1) {
        return null;
      }
      const key = decodeURIComponent(field.slice(0, separator).replace(/\+/g, ' '));
      const value = decodeURIComponent(field.slice(separator + 1).replace(/\+/g, ' '));
      if (key === 'iss') {
        result.servers.push(value);
        continue;
      }
      if (seen.includes(key)) {
        return null;
      }
      seen.push(key);
      if (key === 'state') {
        result.state = value;
      } else if (key === 'code') {
        result.code = value;
      } else if (key === 'error') {
        result.error = value;
      }
    }
  } catch {
    return null;
  }
  return result;
}

export class AccountSession {
  state: AccountViewState = initialAccountState();
  private service: AccountService;
  private vault: AccountVault;
  private crypto: AccountCrypto;
  private changed: (state: AccountViewState) => void;
  private now: () => number;
  private readonly renewal: SessionRenewal | null;
  private readonly log: (line: string) => void;
  private readonly after: (delayMs: number, run: () => void) => void;
  /** The secrets of the active company server's sign-in. Null where none may be kept. */
  private secrets: SessionVault | null = null;
  private saved: SavedAccount = emptyAccount();
  private access: AccountTokens | null = null;
  private relay: AccountRelayToken | null = null;
  private relayReceipt: RelayReceipt | null = null;
  relayVault?: RelayVault;
  private relayReadId: number = 0;
  private readonly relayWaiters = new Set<() => void>();
  private relayServiceError: boolean = false;
  private unreadRelayBinding: string | null = null;
  private relayRetryAt: number | null = null;
  private relayRepairAt: number | null = null;
  private relayNextAttempt: number = 0;
  private relayServerWait: number = 0;
  private relayBackoff: number = 60000;
  private refusedCredentials: Map<string, number> = new Map();
  relayTokenAllowed?: () => boolean;
  onRelayTokenChanged?: () => void;
  private initialized: boolean = false;
  private dirty: boolean = false;
  private generation: number = 0;
  private refreshing: Promise<string> | null = null;
  // By the refresh token each one spends.
  private rotations: Map<string, Promise<AccountTokens>> = new Map();
  private signInAttempt: SignInAttempt | null = null;
  private exchanging: Promise<AccountRelayToken | null> | null = null;
  private checking: Promise<void> | null = null;
  private language: string = 'en';
  private failedBrowserUrl: string = '';
  private earlySignInError: string = '';

  constructor(service: AccountService, vault: AccountVault, crypto: AccountCrypto,
    changed: (state: AccountViewState) => void, now: () => number = Date.now,
    renewal: SessionRenewal | null = null, log: (line: string) => void = (): void => {},
    after: (delayMs: number, run: () => void) => void = (delayMs: number, run: () => void): void => {
      setTimeout(run, delayMs);
    }) {
    this.service = service;
    this.vault = vault;
    this.crypto = crypto;
    this.changed = changed;
    this.now = now;
    this.renewal = renewal;
    this.log = log;
    this.after = after;
    if (renewal !== null) {
      renewal.listener = {
        changed: (scope: string): void => this.renewalChanged(scope),
        renewsNoMore: (scope: string, accessToken: string, leftMs: number): void =>
          this.renewalOff(scope, accessToken, leftMs),
        ended: (scope: string, code: string): void => this.renewalEnded(scope, code),
      };
    }
  }

  /**
   * Switches this session cleanly to a different instance's service and isolated vault. Requests already out finish
   * with the service and the vault they started with.
   */
  reconfigure(service: AccountService, vault: AccountVault, secrets: SessionVault | null = null): boolean {
    const same = sameServer(this.service.instanceConfig(), service.instanceConfig()) &&
      this.secrets?.scope === secrets?.scope;
    if (!same) {
      // Leaving a company server signs out there. An official sign-in finishes on its own.
      if (this.isSelfHosted()) {
        this.dropSignIn();
      }
      this.signInAttempt = null;
    }
    this.renewal?.leave();
    this.advanceGeneration(same);
    this.service = service;
    this.vault = vault;
    this.secrets = secrets;
    this.saved = emptyAccount();
    this.access = null;
    this.relay = null;
    this.dirty = false;
    this.initialized = false;
    this.failedBrowserUrl = '';
    return this.initialize();
  }

  private isSelfHosted(): boolean {
    return this.service.instanceConfig().mode === 'self-hosted';
  }

  initialize(): boolean {
    if (this.initialized) {
      return true;
    }
    try {
      const cfg = this.service.instanceConfig();
      const raw = this.vault.read();
      const saved = raw === null ? emptyAccount() : JSON.parse(raw) as SavedAccount;
      const validPending = saved !== null && (saved.pending === null || (typeof saved.pending === 'object' &&
        typeof saved.pending.verifier === 'string' && /^[A-Za-z0-9_-]{43}$/.test(saved.pending.verifier) &&
        typeof saved.pending.state === 'string' && /^[A-Za-z0-9_-]{32}$/.test(saved.pending.state) &&
        Number.isSafeInteger(saved.pending.expiresAt)));
      if (saved === null || typeof saved.refreshToken !== 'string' || !validPending) {
        throw new AccountError('storage');
      }
      if (saved.pending !== null && saved.pending.expiresAt <= this.now()) {
        saved.pending = null;
        this.clearSignInKey();
        this.vault.write(JSON.stringify(saved));
      }
      if (cfg.mode === 'self-hosted') {
        const hasSignedIn = saved.reading !== null;
        const renews = saved.renews === true;
        const accessTok = typeof saved.accessToken === 'string' ? saved.accessToken : '';
        const accessExp = typeof saved.accessExpiresAt === 'number' && Number.isSafeInteger(saved.accessExpiresAt)
          ? saved.accessExpiresAt : 0;
        if (hasSignedIn) {
          if (saved.instanceId !== cfg.instanceId || saved.origin !== cfg.origin ||
            (!renews && (accessTok.length === 0 || accessExp <= 0)) ||
            !validSelfHostedAccount(saved.reading as AccountReading, cfg.instanceId)) {
            throw new AccountError('storage');
          }
        }
        if (saved.pending !== null && saved.pending.instanceId !== undefined &&
          (saved.pending.instanceId !== cfg.instanceId || saved.pending.origin !== cfg.origin)) {
          throw new AccountError('storage');
        }
        const stands = hasSignedIn &&
          (renews ? this.restoreRenewal((saved.reading as AccountReading).account.id) : accessExp > this.now());
        this.saved = saved;
        if (!stands) {
          this.clearLeftovers(saved.pending !== null && saved.pending.hasKey === true);
        }
        if (hasSignedIn && !stands) {
          this.saved = emptyAccount();
          this.saved.pending = saved.pending;
          this.access = null;
          this.persist();
          this.initialized = true;
          this.publish('expired');
          return true;
        }
        if (hasSignedIn && !renews) {
          this.access = { accessToken: accessTok, refreshToken: '', expiresAt: accessExp };
        }
        const endedBy = saved.expiredOnLeave === true ? 'expired' : saved.endedBy ?? '';
        if (!hasSignedIn && COMPANY_SIGN_IN_ENDS.includes(endedBy) && saved.pending === null) {
          this.initialized = true;
          this.publish(endedBy);
          return true;
        }
      } else {
        if ((saved.reading !== null && !validAccount(saved.reading)) ||
          (saved.refreshToken.length > 0) !== (saved.reading !== null)) {
          throw new AccountError('storage');
        }
        this.saved = saved;
        this.restoreRelay();
      }
      this.initialized = true;
      this.publish();
      return true;
    } catch {
      this.publish('storage');
      return false;
    }
  }

  setLanguage(language: string): void {
    this.language = language === 'zh-CN' ? 'zh-CN' : 'en';
  }

  /** A company sign-in that is renewed can be made again early. The one before it stands until then. */
  async signIn(client: ClientInfo, open: (url: string) => Promise<void>): Promise<void> {
    if (!this.initialize() || this.state.status === 'signingIn' ||
      (this.saved.reading !== null && this.saved.renews !== true)) {
      return;
    }
    const generation = this.advanceGeneration();
    this.failedBrowserUrl = '';
    this.publish('', true, true);
    let launchedUrl = '';
    try {
      const verifier = this.crypto.randomToken(32);
      const state = this.crypto.randomToken(24);
      const challenge = await this.crypto.challenge(verifier);
      if (generation !== this.generation) {
        return;
      }
      const cfg = this.service.instanceConfig();
      const pending: PendingSignIn = {
        verifier: verifier, state: state, expiresAt: this.now() + 10 * 60 * 1000, origin: cfg.origin,
      };
      let keyHash = '';
      if (cfg.mode === 'self-hosted') {
        pending.instanceId = cfg.instanceId;
        const key = await this.newSignInKey();
        const hash = key !== null ? await sessionKeyHash(key.publicKey) : '';
        if (generation !== this.generation) {
          return;
        }
        this.clearSignInKey();
        if (key !== null && this.renewal !== null && this.secrets !== null && this.renewal.keepKey(this.secrets, key)) {
          keyHash = hash;
          pending.hasKey = true;
          pending.client = client;
        }
      }
      const signInTarget = this.service.signInUrl(challenge, state, client, this.language, keyHash);
      launchedUrl = signInTarget;
      this.saved.pending = pending;
      this.saved.expiredOnLeave = undefined;
      this.saved.endedBy = undefined;
      this.persist();
      this.publish();
      try {
        await open(signInTarget);
      } catch (openError) {
        if (openError instanceof AccountError && openError.code === 'policy_blocked') {
          throw openError;
        }
        throw new AccountError('browser');
      }
    } catch (error) {
      if (generation === this.generation) {
        const code = this.errorCode(error as Error, true);
        if (this.saved.reading !== null ? this.dropPending() : this.cancel()) {
          this.failedBrowserUrl = code === 'browser' ? launchedUrl : '';
          this.signInFailed(code);
        }
      }
    }
  }

  private signInFailed(code: string): void {
    // Returning from the browser also checks the old sign-in. Its success says nothing about this attempt.
    if (this.isSelfHosted() && this.saved.reading !== null) {
      this.earlySignInError = code;
    }
    this.publish(code);
  }

  /** A key for the next sign-in, or null when nothing here could renew it: the server, the store or the device. */
  private async newSignInKey(): Promise<Ed25519KeyPair | null> {
    if (this.renewal === null || this.secrets === null || !(await this.service.renewsSignIns())) {
      return null;
    }
    try {
      const crypto = currentCryptoPrimitives();
      const key = await crypto.generateEd25519KeyPair();
      // Tried out first: a sign-in started with a key that does not sign could not be finished at all.
      const text = crypto.randomBytes(32);
      const works = await crypto.ed25519Verify(key.publicKey, await crypto.ed25519Sign(key.seed, text), text);
      return works ? key : null;
    } catch {
      return null;
    }
  }

  /** Ends a sign-in that was made early. The one before it goes on. */
  private dropPending(): boolean {
    this.saved.pending = null;
    this.clearSignInKey();
    try {
      this.persist();
      return true;
    } catch {
      this.signInFailed('storage');
      return false;
    }
  }

  cancel(): boolean {
    if (this.state.status !== 'signingIn') {
      return true;
    }
    try {
      // Synchronous vault writes make cancellation and credential commits atomic on the UI thread.
      this.vault.write(JSON.stringify(emptyAccount()));
    } catch {
      this.publish('storage', this.state.busy, true);
      return false;
    }
    this.clearSignInKey();
    this.dropSignIn();
    this.advanceGeneration();
    this.saved = emptyAccount();
    this.access = null;
    this.relay = null;
    this.dirty = false;
    this.failedBrowserUrl = '';
    this.publish();
    return true;
  }

  /**
   * Checks which server answered: it has to be the one the sign-in began at, which is where its code goes. Only the
   * app's own account service may leave its name out, and no added server is that, whatever it says of itself.
   */
  private isFromItsServer(callback: AccountCallback, pending: PendingSignIn): boolean {
    const cfg = this.service.instanceConfig();
    const isOfficial = cfg.instanceId === OFFICIAL_INSTANCE_ID && cfg.origin === ACCOUNT_ORIGIN;
    // Older versions did not write down where a sign-in to it began.
    const origin = pending.origin ?? (isOfficial ? ACCOUNT_ORIGIN : '');
    if (origin !== cfg.origin) {
      return false;
    }
    return callback.servers.length === 0 ? isOfficial :
      callback.servers.length === 1 && callback.servers[0] === origin;
  }

  async completeSignIn(uri: string): Promise<boolean> {
    const callback = accountCallback(uri);
    if (callback === null || !this.initialize()) {
      return false;
    }
    const pending = this.saved.pending;
    const cfg = this.service.instanceConfig();
    // A sign-in made early comes back to one that still stands, and its being checked is in nobody's way.
    const isAgain = this.saved.reading !== null;
    if (pending === null || (this.state.busy && !isAgain) || callback.state !== pending.state) {
      return false;
    }
    if (pending.instanceId !== undefined &&
      (pending.instanceId !== cfg.instanceId || pending.origin !== cfg.origin)) {
      return false;
    }
    if (pending.expiresAt <= this.now()) {
      if (isAgain) {
        if (this.dropPending()) {
          this.signInFailed('service');
        }
      } else if (this.cancel()) {
        this.publish('expired');
      }
      return true;
    }
    if (!this.isFromItsServer(callback, pending)) {
      // Never the address, which holds the code.
      this.log(`A sign-in came back ${callback.servers.length === 0 ? 'without its server' : 'from another server'}`);
      // Over for good, even where that cannot be stored now.
      this.saved.pending = null;
      if (isAgain ? this.dropPending() : this.cancel()) {
        this.signInFailed('wrong_server');
      }
      return true;
    }
    const secrets = this.secrets;
    let key: Ed25519KeyPair | null = null;
    // Consume before exchanging so duplicate callbacks cannot reuse the authorization code.
    try {
      if (isAgain) {
        this.saved.pending = null;
        this.persist();
      } else {
        this.vault.write(JSON.stringify(emptyAccount()));
      }
      if (pending.hasKey === true && this.renewal !== null && secrets !== null) {
        key = this.renewal.takeKey(secrets);
      }
    } catch {
      this.signInFailed('storage');
      return true;
    }
    this.saved.pending = null;
    // The callback owns completion now, including a late failure to open the browser.
    const generation = this.advanceGeneration();
    const service = this.service;
    const vault = this.vault;
    const attempt: SignInAttempt = { cancelled: false };
    this.signInAttempt = attempt;
    let tokens: AccountTokens | null = null;
    try {
      this.publish('', true, true);
      const error = callback.error;
      if (error !== undefined) {
        throw new AccountError(error === 'access_denied' ? 'cancelled' :
          error === 'device_limit' || error === 'account_disabled' ||
          error === 'client_upgrade_required' || error === 'group_not_allowed' ||
          error === 'provider_failed'
            ? error : 'service');
      }
      if (!callback.code || (pending.hasKey === true && key === null)) {
        throw new AccountError('service');
      }
      const sentAt = this.renewal !== null ? this.renewal.uptime() : 0;
      tokens = await service.exchange(callback.code, pending.verifier, key);
      if (attempt.cancelled) {
        throw new AccountError('cancelled');
      }
      const reading = await service.me(tokens.accessToken, this.language);
      if (attempt.cancelled || (generation !== this.generation && !isAgain && !isVacant(vault))) {
        throw new AccountError('cancelled');
      }
      const renews = key !== null && tokens.refreshToken.length > 0;
      const saved: SavedAccount = cfg.mode === 'self-hosted'
        ? {
            refreshToken: '',
            accessToken: renews ? undefined : tokens.accessToken,
            accessExpiresAt: renews ? undefined : tokens.expiresAt,
            instanceId: cfg.instanceId,
            origin: cfg.origin,
            reading: reading,
            pending: null,
            renews: renews ? true : undefined,
          }
        : { refreshToken: tokens.refreshToken, reading: reading, pending: null };
      try {
        vault.write(JSON.stringify(saved));
      } catch {
        throw new AccountError('storage');
      }
      // Another server may be active by now. Its session stays as it is, and this sign-in is read on the way back.
      if (sameServer(this.service.instanceConfig(), cfg)) {
        const before = this.endRenewal();
        if (renews && this.renewal !== null && secrets !== null) {
          this.renewal.begin(this.service, secrets, reading.account.id, (key as Ed25519KeyPair).seed, tokens, sentAt);
        }
        this.saved = saved;
        this.access = renews ? null : tokens;
        this.advanceGeneration();
        this.publish();
        if (before.length > 0) {
          void this.revokeUnused(service, before);
        }
        if (renews && pending.client !== undefined) {
          void this.nameDevice(service, tokens.accessToken, pending.client);
        }
      }
    } catch (error) {
      if (generation === this.generation) {
        this.signInFailed(this.errorCode(error as Error, true));
      }
      if (tokens !== null) {
        const revokeToken = tokens.refreshToken.length > 0 ? tokens.refreshToken : tokens.accessToken;
        if (revokeToken.length > 0) {
          await this.revokeUnused(service, revokeToken);
        }
      }
    } finally {
      if (this.signInAttempt === attempt) {
        this.signInAttempt = null;
      }
    }
    return true;
  }

  /**
   * Called when switching away from an active self-hosted company server: immediately clears the
   * scoped company vault and transitions state to `'expired'` (preventing fake signed-in state on
   * return), and best-effort revokes the short-lived bearer token on the server. Never touches
   * official hosted accounts.
   */
  async expireAndRevokeSelfHostedOnLeave(): Promise<void> {
    if (!this.isSelfHosted()) {
      return;
    }
    const token = this.endRenewal() || (this.access?.accessToken ?? this.saved.accessToken ?? '');
    const hadSession = this.saved.reading !== null || this.saved.pending !== null || token.length > 0;
    const leavingService = this.service;
    this.dropSignIn();
    this.advanceGeneration();
    this.saved = emptyAccount();
    this.access = null;
    this.relay = null;
    this.dirty = false;
    if (hadSession) {
      const cleared: SavedAccount = token.length > 0
        ? { refreshToken: '', reading: null, pending: null, expiredOnLeave: true }
        : emptyAccount();
      try {
        this.vault.write(JSON.stringify(cleared));
      } catch {
        // Best-effort clear of scoped company vault on leave.
      }
      this.publish(token.length > 0 ? 'expired' : '');
    }
    if (token.length > 0) {
      try {
        await leavingService.revoke(token);
      } catch {
        // Best-effort remote revocation; local session is already cleared and marked expired.
      }
    }
  }

  /**
   * Forgets the sign-in here, then ends it at the service. One that is away or fails is asked once more, which
   * nobody waits for.
   */
  async signOut(): Promise<boolean> {
    if (!this.initialized) {
      this.initialize();
    }
    if (this.state.status === 'signingIn') {
      return this.cancel();
    }
    const service = this.service;
    let token = this.isSelfHosted()
      ? (this.access?.accessToken ?? this.saved.accessToken ?? '')
      : this.saved.refreshToken;
    try {
      if (this.renewal !== null && this.secrets !== null) {
        token = this.renewal.tokenOf(this.service, this.secrets) || token;
        this.renewal.erase(this.secrets);
      }
      this.vault.write(JSON.stringify(emptyAccount()));
    } catch {
      this.publish('storage');
      return false;
    }
    this.endRenewal();
    this.dropSignIn();
    const generation = this.advanceGeneration();
    this.saved = emptyAccount();
    this.access = null;
    this.relay = null;
    this.dirty = false;
    this.initialized = true;
    this.publish();
    if (token.length > 0) {
      const failure = await this.revokeFailure(service, token);
      if (failure !== null && (failure.code === 'network' || failure.status >= 500)) {
        this.after(REVOKE_RETRY_DELAY_MS, (): void => {
          void this.revokeFailure(service, token).then((again: AccountError | null): void =>
            this.revocationEnded(again, generation));
        });
      } else {
        this.revocationEnded(failure, generation);
      }
    }
    return true;
  }

  /** Why `service`, the one that issued the token, did not end the sign-in, or null once it did. */
  private async revokeFailure(service: AccountService, token: string): Promise<AccountError | null> {
    try {
      await service.revoke(token);
      return null;
    } catch (error) {
      return error instanceof AccountError ? error : new AccountError('service');
    }
  }

  /** The page hears of a failure only while nothing has begun since the sign-out. */
  private revocationEnded(failure: AccountError | null, generation: number): void {
    if (failure === null) {
      return;
    }
    this.log(`Signed out here, but not at the account service: ${failure.status} ${failure.code}`);
    if (generation === this.generation) {
      this.publish('revocation');
    }
  }

  async confirmSignOut(confirm: () => Promise<boolean>, current: () => boolean = (): boolean => true): Promise<boolean> {
    if (this.state.status !== 'signedIn') {
      return false;
    }
    const generation = this.generation;
    if (await confirm() && generation === this.generation && current()) {
      return this.signOut();
    }
    return false;
  }

  async check(): Promise<void> {
    if (!this.initialize() || this.saved.reading === null) {
      return;
    }
    if (this.isSelfHosted() && this.saved.renews !== true &&
      (this.access === null || this.access.accessToken.length === 0 || this.access.expiresAt <= this.now())) {
      this.advanceGeneration();
      this.saved = emptyAccount();
      this.access = null;
      this.dirty = false;
      try {
        this.vault.write(JSON.stringify(emptyAccount()));
      } catch {
        // Best-effort clear of expired self-hosted session.
      }
      this.publish('expired');
      return;
    }
    if (this.checking !== null) {
      return this.checking;
    }
    const generation = this.generation;
    // Publish busy only after sharing the task, since observers can request another check.
    const checking = Promise.resolve().then(async (): Promise<void> => {
      if (generation === this.generation) {
        await this.checkAccount();
      }
    });
    this.checking = checking;
    try {
      await checking;
    } finally {
      if (this.checking === checking) {
        this.checking = null;
      }
    }
  }

  /** The account's signed-in clients; an invalid access token is refreshed and retried once. */
  async clients(): Promise<ListedClient[] | null> {
    return this.authorized(async (token: string): Promise<ListedClient[]> => this.service.clients(token));
  }

  /** Signs one of the account's clients out of the account. */
  async signOutClient(id: string): Promise<boolean> {
    const done = await this.authorized(async (token: string): Promise<boolean> => {
      await this.service.signOutClient(token, id);
      return true;
    });
    return done !== null;
  }

  async grantDaemon(info: DaemonClientInfo, mode: DaemonDelegationMode, requestId: string,
    current: () => boolean, canDeliver: () => Promise<boolean>): Promise<DelegatedDaemon> {
    const owner = this.saved.reading?.account.id;
    const generation = this.generation;
    const active = (): boolean =>
      this.generation === generation && this.saved.reading?.account.id === owner && current();
    if (!owner || !active()) throw new AccountError('cancelled');
    let issuer = '';
    const reservation = await this.daemonRequest(active, (access: string): Promise<DaemonReservation> => {
      issuer = access;
      return this.service.prepareDaemon(access, info, mode, requestId);
    });
    if (!active() || reservation.account.id !== owner) throw new AccountError('cancelled');

    let delivering = false;
    try {
      const delivery = await this.daemonRequest(active, async (access: string): Promise<DaemonDelivery> => {
        let ready = false;
        try {
          ready = await canDeliver();
        } catch {
          // A failed host check cannot authorize a replacement request.
        }
        if (!ready || !active()) throw new AccountError('cancelled');
        delivering = true;
        return this.service.deliverDaemon(access, reservation);
      });
      if (!active()) throw new AccountError('unconfirmed');
      return {
        familyId: reservation.familyId, account: reservation.account,
        subscription: reservation.subscription, refreshToken: delivery.refreshToken,
      };
    } catch (error) {
      if (delivering) {
        // A lost reply may mean the ticket has already been consumed.
        if (error instanceof AccountError && error.code === 'device_conflict') throw error;
        throw new AccountError('unconfirmed');
      }
      if (error instanceof AccountError) throw error;
      throw new AccountError('service');
    } finally {
      if (!delivering && active()) {
        try {
          await this.service.discardDaemon(issuer, reservation);
        } catch {
          // Cleanup is best effort with the original bearer and ticket only.
        }
      }
    }
  }

  // A handoff refusal concerns the ticket. It must never sign the phone out.
  private async daemonRequest<T>(active: () => boolean, send: (access: string) => Promise<T>): Promise<T> {
    let refused = '';
    while (true) {
      if (!active()) throw new AccountError('cancelled');
      let access: string;
      try {
        access = await this.accessToken(refused);
      } catch (error) {
        if (!active()) throw new AccountError('cancelled');
        if (error instanceof AccountError && (error.code === 'network' || error.code === 'storage')) throw error;
        throw new AccountError('service');
      }
      if (!active()) throw new AccountError('cancelled');
      try {
        return await send(access);
      } catch (error) {
        if (!active()) throw new AccountError('cancelled');
        if (!(error instanceof AccountError)) throw new AccountError('service');
        if (refused || error.status !== 401 || error.code !== 'invalid_token') throw error;
        refused = access;
      }
    }
  }

  async rdRelayToken(): Promise<RdCredentialSet | null> {
    return this.authorized((token: string): Promise<RdCredentialSet> => this.service.rdRelayToken(token));
  }

  private relayBinding(): string {
    const cfg = this.service.instanceConfig();
    const stable = this.saved.relayScope && this.saved.relayRotation === refusalKey(this.saved.refreshToken);
    const scope = stable ? this.saved.relayScope : this.saved.refreshToken;
    return JSON.stringify([cfg.origin, cfg.instanceId, this.saved.reading?.account.id, scope]);
  }

  private prepareRelayScope(): void {
    if (!this.relayVault || !this.saved.reading || this.isSelfHosted() || this.saved.relayScope) return;
    // Never retain a spent refresh token to unlock a grant after a restart.
    try {
      this.saved.relayScope = this.crypto.randomToken(32);
      this.saved.relayRotation = refusalKey(this.saved.refreshToken);
      this.vault.write(JSON.stringify(this.saved));
    } catch {
      this.saved.relayScope = undefined;
      this.saved.relayRotation = undefined;
    }
  }

  private receipt(server?: number): RelayReceipt {
    const wall = this.now();
    return { wall, uptime: this.renewal?.uptime() ?? wall, server };
  }

  // STARTUP includes sleep. Only a reboot requires the wall clock again.
  private relayNow(): number {
    const start = this.relayReceipt;
    if (start?.server === undefined) return this.now();
    const now = this.receipt();
    const elapsed = now.uptime - start.uptime;
    return start.server + (elapsed >= 0 ? elapsed : Math.max(0, now.wall - start.wall));
  }

  private restoreRelay(): void {
    if (!this.relayVault) return;
    if (!this.saved.reading) {
      this.removeKeptRelay();
      return;
    }
    const vault = this.relayVault;
    // Access refresh rotates the key material, but a locked record is still bound to the old reading.
    const binding = this.unreadRelayBinding ?? this.relayBinding();
    this.unreadRelayBinding = binding;
    const generation = this.generation;
    const readId = ++this.relayReadId;
    this.relayRetryAt = null;
    const current = (): boolean => generation === this.generation && readId === this.relayReadId &&
      this.relayVault === vault && this.relay === null && this.saved.reading !== null;
    const accept = (value: string | null): void => {
      if (!current()) return;
      if (value === null) {
        this.unreadRelayBinding = null;
        return;
      }
      const marker = this.readInvalidation(binding);
      this.unreadRelayBinding = null;
      if (marker === '*') {
        this.removeKeptRelay();
        return;
      }
      this.restoreRecord(value, !!marker || binding !== this.relayBinding());
      if (vault.readAsync && this.relay !== null) {
        // Recovery only clears the error from this sign-in's relay request, never another action.
        if (this.relayServiceError && this.relayTokenAllowed?.() !== false && this.availableRelay() !== null) {
          this.publish();
        }
        this.onRelayTokenChanged?.();
        this.relayWaiters.forEach((ready: () => void): void => ready());
      }
    };
    const unavailable = (error: Error): void => {
      if (!current()) return;
      if (error instanceof AccountError && error.code === 'relay_binding') {
        this.removeKeptRelay();
      } else {
        this.relayRetryAt = this.receipt().uptime + 5000;
      }
    };
    try {
      if (vault.readAsync) {
        void vault.readAsync(binding).then(accept).catch(unavailable);
      } else {
        accept(vault.read(binding));
      }
    } catch (error) {
      unavailable(error as Error);
    }
  }

  private restoreRecord(value: string, rebind: boolean): void {
    try {
      const raw = JSON.parse(value) as RelayTokenResponse;
      const groups = parseRelayGroups(raw.relayGroups);
      // Older records have only expiresAt. They can never acquire an extension on restore.
      const saved = raw.receipt;
      const issued = saved?.server ?? saved?.wall ?? this.now();
      this.relayReceipt = saved ?? this.receipt();
      if (saved && saved.server === undefined && raw.validUntil !== undefined) saved.server = issued;
      const reboot = saved?.server !== undefined && this.receipt().uptime < saved.uptime;
      const now = this.relayNow();
      if (reboot) this.relayReceipt = this.receipt(now);
      if ((raw.token === '' || (nonempty(raw.token) && raw.token.startsWith('kr1.') && raw.token.length <= 4096)) &&
        relayTokenMatchesAccount(raw.token, this.saved.reading?.account.id) &&
        count(raw.expiresAt) && raw.expiresAt <= issued + MAX_RELAY_LIFETIME_MS && groups !== undefined &&
        groups.length === (raw.relayGroups as RelayGroup[]).length) {
        const nodes = readNodeTokens(raw.nodeTokens, now, saved ? issued : undefined);
        for (const [id, node] of nodes) {
          if (this.isRelayCredentialRefused(node.token) || relayTokenNode(node.token, this.saved.reading?.account.id) !== id ||
            nodeDeadline(node) <= now ||
            node.expiresAtMs > issued + MAX_RELAY_LIFETIME_MS) nodes.delete(id);
        }
        const held: AccountRelayToken = {
          token: raw.token, expiresAt: raw.expiresAt, relayGroups: groups, nodeTokens: nodes,
        };
        const until = raw.receipt ? validDeadline(raw.validUntil, raw.expiresAt, issued) : undefined;
        if (until !== undefined) held.validUntil = until;
        this.relay = held;
        if (this.isRelayCredentialRefused(held.token)) this.refuseRelayCredential(held.token);
        else if (this.availableRelay() && (reboot || rebind || (raw.nodeTokens && Object.keys(raw.nodeTokens).length !== nodes.size))) {
          this.keepRelay();
        }
        if (reboot && this.relay === held) {
          void Promise.resolve().then((): void => {
            if (this.relay === held && this.exchanging === null) void this.renewRelayToken();
          });
        }
        return;
      }
    } catch {
      // Only an already unsealed record with invalid contents reaches this point.
    }
    this.forgetRelay();
  }

  private keepRelay(): void {
    this.relayReadId++;
    this.unreadRelayBinding = null;
    this.relayRetryAt = null;
    if (!this.relayVault) return;
    const held = this.availableRelay();
    if (held !== null && (held.token === '' || held.token.startsWith('kr1.')) && this.saved.reading && !this.isSelfHosted()) {
      try {
        const nodes: Record<string, NodeTokenResponse> = {};
        const now = this.relayNow();
        held.nodeTokens?.forEach((node: RelayNodeCredential, id: string): void => {
          if (nodeDeadline(node) > now) {
            nodes[id] = { token: node.token, expiresAt: node.expiresAtMs, validUntil: node.validUntil };
          }
        });
        const record: RelayTokenResponse = {
          token: held.token, expiresAt: held.expiresAt, relayGroups: held.relayGroups, nodeTokens: nodes,
          validUntil: held.validUntil, receipt: this.relayReceipt ?? undefined,
        };
        this.relayVault.write(this.relayBinding(), JSON.stringify(record));
        this.relayRepairAt = null;
        this.markInvalid(null);
        return;
      } catch {
        // Keep any unrelated credentials. A future read will filter the refused ones and retry the rewrite.
        this.relayRepairAt = this.receipt().uptime + 5000;
        this.markRefusals();
        return;
      }
    }
    if (held !== null) this.removeKeptRelay();
  }

  private markRefusals(): void {
    if (this.refusedCredentials.size > 0) this.markInvalid(Array.from(this.refusedCredentials.keys()).join(','));
  }

  private readInvalidation(binding: string): string | null {
    const marker = this.relayVault?.readInvalidation?.(binding) ?? null;
    if (marker && marker !== '*') {
      const until = this.receipt().uptime + MAX_RELAY_LIFETIME_MS;
      for (const key of marker.split(',')) this.refusedCredentials.set(key, until);
    }
    return marker;
  }

  private markInvalid(marker: string | null): void {
    try {
      this.relayVault?.writeInvalidation?.(this.relayBinding(), marker);
    } catch {
      // Memory remains authoritative when neither store is writable.
    }
  }

  private removeKeptRelay(explicit: boolean = true): void {
    this.relayRepairAt = null;
    this.relayReadId++;
    this.unreadRelayBinding = null;
    this.relayRetryAt = null;
    try {
      this.relayVault?.remove();
    } catch {
      try {
        this.relayVault?.write(this.relayBinding(), '');
      } catch {
        if (!explicit && this.refusedCredentials.size > 0) this.markRefusals();
        else this.markInvalid('*');
        this.relayRetryAt = this.receipt().uptime + 5000;
        return;
      }
    }
    this.markInvalid(null);
  }

  /** A usable regional route can outlive the credential accepted by the main relay. */
  private availableRelay(margin: number = LEGACY_MARGIN_MS): AccountRelayToken | null {
    if (this.relay !== null && this.relayRepairAt !== null && this.receipt().uptime >= this.relayRepairAt) {
      this.relayRepairAt = null;
      this.keepRelay();
    }
    if (this.relay === null && this.relayRetryAt !== null && this.receipt().uptime >= this.relayRetryAt) {
      this.restoreRelay();
    }
    const held = this.relay;
    if (held === null) return null;
    const now = this.relayNow();
    if (mainDeadline(held, margin) > now) return held;
    if (held.nodeTokens) {
      for (const node of held.nodeTokens.values()) {
        if (node.validUntil !== undefined && node.validUntil > now) return held;
      }
    }
    this.forgetRelay();
    return null;
  }

  get hasRelayToken(): boolean {
    return this.availableRelay(0) !== null;
  }

  private forgetRelay(explicit: boolean = false): void {
    this.relay = null;
    this.relayReceipt = null;
    if (!explicit && this.relayRepairAt !== null) {
      // The current value was never saved. Its refusal does not invalidate the earlier record.
      this.relayRepairAt = null;
      this.markRefusals();
      return;
    }
    this.removeKeptRelay(explicit);
  }

  discardRelayToken(): void {
    this.resetRelayRenewal();
    this.relayWaiters.clear();
    this.exchanging = null;
    this.forgetRelay(true);
  }

  get usableRelayToken(): AccountRelayToken | null {
    const held = this.availableRelay();
    return held !== null && this.relayTokenUsable(held) ? held : null;
  }

  relayTokenUsable(held: AccountRelayToken): boolean {
    return mainDeadline(held) > this.relayNow() && !this.isRelayCredentialRefused(held.token) &&
      this.relayTokenAllowed?.() !== false;
  }

  isCurrentAccess(token: string): boolean {
    return this.access !== null && this.access.accessToken === token &&
      this.access.expiresAt > this.now() && !this.isRelayCredentialRefused(token);
  }

  isRelayCredentialRefused(token: string): boolean {
    const key = refusalKey(token);
    const deadline = this.refusedCredentials.get(key);
    if (deadline === undefined) return false;
    if (deadline > this.receipt().uptime) return true;
    this.refusedCredentials.delete(key);
    return false;
  }

  private rememberRefusal(token: string): void {
    this.refusedCredentials.set(refusalKey(token), this.receipt().uptime + MAX_RELAY_LIFETIME_MS);
  }

  /** A refusal applies to every dial, including those sharing an exchange already in flight. */
  refuseRelayCredential(token: string, expiresAt?: number): void {
    if (!token) return;
    if (expiresAt !== undefined || token.startsWith('kr1.')) {
      this.rememberRefusal(token);
    }
    if (this.relay !== null && this.relay.token === token) {
      this.rememberRefusal(token);
      // An opaque legacy credential has no local record or node grants. It can share
      // an existing exchange for its one retry, but the refused value still cannot return.
      if (this.relayReceipt !== null) this.exchanging = null;
      // An empty main value is never sent. Independently signed regional grants may still work.
      this.relay.token = '';
      if (this.availableRelay() !== null) this.keepRelay();
      this.onRelayTokenChanged?.();
    } else if (token.startsWith('kr1.') && (this.relay === null || this.relayRepairAt !== null)) {
      this.markRefusals();
    } else if (this.access?.accessToken === token) {
      this.rememberRefusal(token);
      this.access = null;
    }
  }

  /** The token made for the node `id` alone, or null; no other token may stand in for it. */
  nodeToken(id: string): string | null {
    return this.nodeCredential(id)?.token ?? null;
  }

  nodeCredential(id: string): RelayNodeCredential | null {
    if (this.saved.reading === null || this.relayTokenAllowed?.() === false) {
      return null;
    }
    const held = this.availableRelay()?.nodeTokens?.get(id);
    return held !== undefined && nodeDeadline(held) > this.relayNow() ? held : null;
  }

  /** A refusal can arrive after a renewal replaced the token used for this dial. */
  dropNodeToken(id: string, sent: RelayNodeCredential): boolean {
    this.rememberRefusal(sent.token);
    if (this.relay?.nodeTokens?.get(id)?.token !== sent.token) {
      if (this.relay === null || this.relayRepairAt !== null) this.markRefusals();
      return false;
    }
    this.exchanging = null;
    this.relay.nodeTokens.delete(id);
    this.keepRelay();
    return true;
  }

  /** Exchanges for new relay tokens, keeping those in hand until then and when it fails. */
  async renewRelayToken(manual: boolean = true): Promise<void> {
    if (manual) this.resetRelayRenewal();
    await this.relayToken('', true);
  }

  /** A new network or an explicit retry can skip a local delay, never a server hold. */
  resetRelayRenewal(): void {
    this.relayNextAttempt = 0;
    this.relayBackoff = 60000;
  }

  private paceRelayRenewal(success: boolean): void {
    if (this.relayReceipt?.server === undefined || !this.hasRelayToken) return;
    const now = this.receipt().uptime;
    this.relayNextAttempt = now + (success || now < this.relayServerWait ? 60000 : this.relayBackoff);
    this.relayBackoff = success ? 60000 : Math.min(600000, this.relayBackoff * 2);
  }

  /** Effective relay pool groups for the signed-in account (defaults to `['community']`). */
  get relayGroups(): RelayGroup[] {
    if (this.saved.reading === null) {
      return [];
    }
    if (this.relay !== null && this.relay.relayGroups !== undefined && this.relay.relayGroups.length > 0) {
      return this.relay.relayGroups.slice();
    }
    if (this.saved.reading.relayGroups !== undefined && this.saved.reading.relayGroups.length > 0) {
      return this.saved.reading.relayGroups.slice();
    }
    return ['community'];
  }

  /** Changes across sign-in replacement, including signing back in to the same account. */
  get sessionGeneration(): number {
    return this.generation;
  }

  /**
   * Credential for the fixed main relay only. It can be an account access token, which must
   * never be sent to regional or owner-hosted relays. Unknown features use the access token.
   */
  async mainRelayCredential(refused: string = '', useRelayToken: boolean = false,
    onIndependent?: () => void, allowRestore: boolean = useRelayToken): Promise<string | null> {
    if (!this.initialize() || this.saved.reading === null) {
      return null;
    }
    const generation = this.generation;
    this.refuseRelayCredential(refused);
    if (useRelayToken) {
      await this.relayToken(refused);
      if (generation !== this.generation || this.relayTokenAllowed?.() === false) return null;
      const held = this.usableRelayToken;
      if (held !== null) return held.token;
      if (this.hasRelayToken) onIndependent?.();
    }
    // A second OAuth refresh may still be pending when the vault opens. Keep it running
    // for other callers, but let this dial use the restored grant immediately.
    const access = this.mainAccessCredential(refused, generation);
    if (!allowRestore) return access;
    const result = await this.withRelayRestore<string | null>(access, (): string | null | undefined => {
      if (this.usableRelayToken !== null) return null;
      if (this.hasRelayToken) onIndependent?.();
      return undefined;
    });
    if (generation !== this.generation) return null;
    return this.usableRelayToken?.token ?? result;
  }

  private async mainAccessCredential(refused: string, generation: number): Promise<string | null> {
    try {
      const current = await this.accessToken(refused);
      if (generation !== this.generation) return null;
      if (this.isRelayCredentialRefused(current)) {
        this.refuseRelayCredential(current);
        return null;
      }
      return current !== refused ? current : null;
    } catch (error) {
      this.handleError(error as Error, generation, true);
      return null;
    }
  }

  /**
   * The relay token the account's relays take in place of the access token, renewed once less
   * than ten minutes of it are left. `refused` forces a fresh token when a relay rejected the
   * one it names, for one retry after a 4403 close. `renew` asks for one whatever is left.
   */
  relayToken(refused: string = '', renew: boolean = false): Promise<AccountRelayToken | null> {
    const request = this.requestRelayToken(refused, renew);
    if (renew || this.exchanging === null) return request;
    return this.withRelayRestore<AccountRelayToken | null>(request, (): AccountRelayToken | null | undefined => {
      const held = this.usableRelayToken;
      // A node-only restore releases the main lookup to prepare access, never a node token.
      return held !== null || this.hasRelayToken ? held : undefined;
    });
  }

  /** An unknown capability need not hold up a restored main grant. The probe keeps running. */
  async waitForMainRelayOrProbe(probe: Promise<void>): Promise<void> {
    await this.withRelayRestore<boolean>(probe.then((): boolean => true),
      (): boolean | undefined => this.usableRelayToken !== null ? true : undefined);
  }

  /** Undefined leaves a caller waiting for the network after an unusable restore. */
  private withRelayRestore<T>(request: Promise<T>, restored: () => T | undefined): Promise<T> {
    if (!this.relayVault?.readAsync || this.unreadRelayBinding === null) return request;
    const generation = this.generation;
    return new Promise<T>((resolve, reject) => {
      const ready = (): void => {
        if (generation !== this.generation || this.relayTokenAllowed?.() === false) return;
        const value = restored();
        if (value !== undefined) {
          this.relayWaiters.delete(ready);
          resolve(value);
        }
      };
      this.relayWaiters.add(ready);
      request.then(resolve, reject).finally((): void => { this.relayWaiters.delete(ready); });
    });
  }

  private async requestRelayToken(refused: string, renew: boolean): Promise<AccountRelayToken | null> {
    if (!this.initialize() || this.saved.reading === null) {
      return null;
    }
    const generation = this.generation;
    this.refuseRelayCredential(refused);
    if (this.relayTokenAllowed?.() === false) return null;
    try {
      const held = this.usableRelayToken;
      if (!renew && held !== null) {
        if (held.expiresAt - RELAY_TOKEN_RENEW_MS <= this.relayNow() && this.exchanging === null) {
          void this.renewRelayToken(false);
        }
        return held;
      }
      if (this.exchanging !== null) {
        await this.exchanging;
        return generation === this.generation ? this.usableRelayToken : null;
      }
      if (this.relayReceipt?.server !== undefined && this.hasRelayToken) {
        // A refusal can skip local backoff, but not Retry-After while a node still has a grant.
        const elapsed = this.receipt().uptime;
        if (elapsed < this.relayServerWait || (!refused && elapsed < this.relayNextAttempt)) return held;
      }
      // Refreshing access can rotate the binding while the secure-store read is still pending.
      const binding = this.unreadRelayBinding ?? this.relayBinding();
      const service = this.service;
      const exchanging = this.authorized(async (token: string): Promise<AccountRelayToken> => {
        try {
          return await service.relayToken(token);
        } catch (error) {
          // A refusal can retire this exchange, but its Retry-After still applies to this sign-in.
          if (generation === this.generation && service === this.service &&
            error instanceof AccountError && error.retryAfterMs !== undefined) {
            this.relayServerWait = Math.max(this.relayServerWait, this.receipt().uptime + error.retryAfterMs);
          }
          throw error;
        }
      }, true);
      this.exchanging = exchanging;
      try {
        const result = await exchanging;
        if (generation !== this.generation || this.exchanging !== exchanging ||
          this.relayTokenAllowed?.() === false) return null;
        if (result && this.relayVault?.readInvalidation) {
          this.readInvalidation(binding);
          if (binding !== this.relayBinding()) this.readInvalidation(this.relayBinding());
        }
        const now = result?.serverTime ?? this.now();
        for (const [token, expiry] of this.refusedCredentials) {
          if (expiry <= this.receipt().uptime) this.refusedCredentials.delete(token);
        }
        const previous = this.relay;
        if (result !== null && mainDeadline(result) > now && !this.isRelayCredentialRefused(result.token) &&
          relayTokenMatchesAccount(result.token, this.saved.reading?.account.id)) {
          if (result.nodeTokens === undefined && previous?.nodeTokens) {
            const oldNow = this.relayNow();
            const kept = new Map<string, RelayNodeCredential>();
            for (const [id, node] of previous.nodeTokens) {
              if (nodeDeadline(node) <= oldNow || this.isRelayCredentialRefused(node.token)) continue;
              // Translate the remaining duration if this reply lacks a usable server Date.
              const next: RelayNodeCredential = {
                token: node.token, expiresAtMs: Math.max(1, now + (node.expiresAtMs - oldNow)),
              };
              if (node.validUntil !== undefined) {
                next.validUntil = now + (node.validUntil - oldNow);
                result.serverTime = now;
              }
              kept.set(id, next);
            }
            if (kept.size > 0) result.nodeTokens = kept;
          }
          result.nodeTokens?.forEach((node: RdCredential, id: string): void => {
            if (this.isRelayCredentialRefused(node.token) || relayTokenNode(node.token, this.saved.reading?.account.id) !== id) {
              result.nodeTokens?.delete(id);
            }
          });
          this.relay = result;
          // Preserve the legacy clock when a transport has neither scoped grants nor an uptime source.
          const scoped = result.token.startsWith('kr1.') || result.validUntil !== undefined || result.nodeTokens !== undefined;
          this.relayReceipt = scoped || this.renewal !== null ? this.receipt(result.serverTime) : null;
          if (result.serverTime !== undefined) this.prepareRelayScope();
          this.keepRelay();
        }
        this.paceRelayRenewal(result !== null && result === this.relay);
        if (previous?.token !== this.relay?.token) this.onRelayTokenChanged?.();
        return generation === this.generation ? this.usableRelayToken : null;
      } finally {
        if (this.exchanging === exchanging) {
          this.exchanging = null;
        }
      }
    } catch (error) {
      if (generation === this.generation && this.hasRelayToken &&
        !(error instanceof AccountError && SIGN_IN_ENDS.includes(error.code))) return this.usableRelayToken;
      this.handleError(error as Error, generation, true);
      return null;
    }
  }

  async supportsReportAssistant(canSend: () => boolean): Promise<boolean> {
    const config = this.service.instanceConfig();
    if (!canSend() || config.mode !== 'hosted' || config.origin !== ACCOUNT_ORIGIN ||
      config.instanceId !== OFFICIAL_INSTANCE_ID) return false;
    try {
      const response = await this.request({
        method: 'GET', path: REPORT_PATH + '/capabilities', quiet: true, canSend,
      });
      if (response.status !== 200 || !canSend()) return false;
      const capabilities = JSON.parse(response.body) as ReportCapabilities | null;
      return capabilities?.assistantConsent === 'v1';
    } catch {
      return false;
    }
  }

  async submitReport(report: PhoneReport, version: string, computerId: string, canSend: () => boolean,
    assistantConsent: boolean = false, submissionId: string = ''): Promise<string> {
    const config = this.service.instanceConfig();
    if (!canSend() || config.mode !== 'hosted' || config.origin !== ACCOUNT_ORIGIN ||
      config.instanceId !== OFFICIAL_INSTANCE_ID) throw new AccountError('policy_blocked');
    if (computerId.length > 0 && !validReportId(computerId)) throw new AccountError('invalid_request');
    const description = report.description + (computerId.length > 0 ? '\n\nComputer: ' + computerId : '');
    if (!/^[a-zA-Z0-9.+_-]{1,40}$/.test(version) || report.description.length === 0 ||
      safeReportText(report.description) !== report.description || report.bytes.length === 0) {
      throw new AccountError('invalid_request');
    }
    if (description.length > 10000 || report.bytes.length > REPORT_MAX_BYTES) throw new AccountError('report_too_large');
    const boundary = 'YuyuReport-' + this.crypto.randomToken(24);
    const field = (name: string, value: string): string =>
      '--' + boundary + '\r\nContent-Disposition: form-data; name="' + name + '"\r\n\r\n' + value + '\r\n';
    const head = field('description', description) + field('version', version) + field('platform', 'harmonyos') +
      (submissionId ? field('submissionId', submissionId) : '') +
      (submissionId && assistantConsent === true ? field('assistantConsent', 'v1') : '') +
      '--' + boundary + '\r\nContent-Disposition: form-data; name="bundle"; filename="report.zip"\r\n' +
      'Content-Type: application/zip\r\n\r\n';
    const body = concatBytes([utf8Encode(head), report.bytes, utf8Encode('\r\n--' + boundary + '--\r\n')]);
    const headers: Record<string, string> = { 'Content-Type': 'multipart/form-data; boundary=' + boundary };
    const response = await this.request({
      method: 'POST', path: REPORT_PATH, body: body.buffer as ArrayBuffer, headers, canSend,
    });
    if (response.status === 408) throw new AccountError('report_unconfirmed');
    if (response.status < 200 || response.status >= 300) {
      const code = readServiceFailure(response)?.error ?? '';
      if (['report_quota_exceeded', 'report_too_large', 'reports_full', 'rate_limited', 'invalid_request'].includes(code)) {
        throw new AccountError(code);
      }
      // A gateway failure can hide a successful upload unless the service explicitly refused it.
      if (response.status >= 500 && response.status < 600) throw new AccountError('report_unconfirmed');
      if (response.status === 429) throw new AccountError('rate_limited');
      if (response.status === 413) throw new AccountError('report_too_large');
      throw new AccountError('service');
    }
    let receipt: ReportReceipt | null = null;
    try {
      receipt = JSON.parse(response.body) as ReportReceipt | null;
    } catch {
      throw new AccountError('report_unconfirmed');
    }
    if (typeof receipt?.id !== 'string' || !validReportId(receipt.id)) throw new AccountError('report_unconfirmed');
    return receipt.id;
  }

  /**
   * Sends what a feature asks as the signed-in account and hands back the answer as it is. Access that the server
   * knows no more is renewed once. Throws when nothing answered, as `expired` without a sign-in, and as `cancelled`
   * when it was another one by the time the answer came.
   */
  async request(asked: AccountRequest): Promise<AccountResponse> {
    if (!this.initialize() || this.saved.reading === null) {
      throw new AccountError('expired');
    }
    const generation = this.generation;
    const service = this.service;
    const forward = async (refused: string): Promise<AccountResponse> => {
      if (asked.canSend !== undefined && !asked.canSend()) throw new AccountError('policy_blocked');
      const access = await this.accessToken(refused);
      this.checkStillCurrent(generation, service);
      const leave = isTeamLeaveStep(asked.path);
      if ((leave || (asked.canSend !== undefined && asked.path.startsWith('/api/v1/teams'))) &&
        asked.canSend?.() !== true) throw new AccountError('cancelled');
      const answer = await service.forward(access, asked);
      this.checkStillCurrent(generation, service);
      if (leave || answer.status !== 401 || readServiceFailure(answer)?.error !== 'invalid_token') {
        return answer;
      }
      if (refused.length > 0) {
        throw accountFailure(answer);
      }
      return forward(access);
    };
    try {
      return await forward('');
    } catch (error) {
      this.checkStillCurrent(generation, service);
      if (error instanceof AccountError && SIGN_IN_ENDS.includes(error.code)) {
        this.handleError(error, generation);
      }
      throw error as Error;
    }
  }

  private checkStillCurrent(generation: number, service: AccountService): void {
    if (generation !== this.generation) {
      throw new AccountError(service === this.service && this.saved.reading === null ? 'expired' : 'cancelled');
    }
  }

  /** Who signs what the server of this sign-in recorded. */
  async serverSigner(): Promise<ServerSigner> {
    const generation = this.generation;
    const service = this.service;
    const signer = await service.signer();
    this.checkStillCurrent(generation, service);
    return signer;
  }

  /** Runs an access-token request, refreshing and retrying once when the token is refused. */
  private async authorized<T>(run: (token: string) => Promise<T>, renewingRelay: boolean = false): Promise<T | null> {
    if (!this.initialize() || this.saved.reading === null) {
      return null;
    }
    const generation = this.generation;
    try {
      let token = await this.accessToken();
      if (generation !== this.generation) {
        return null;
      }
      let result: T;
      try {
        result = await run(token);
      } catch (error) {
        if (!(error instanceof AccountError) || error.code !== 'invalid_token') {
          throw error;
        }
        if (generation !== this.generation) {
          return null;
        }
        token = await this.accessToken(token);
        if (generation !== this.generation) {
          return null;
        }
        result = await run(token);
      }
      return generation === this.generation ? result : null;
    } catch (error) {
      if (renewingRelay && generation === this.generation && this.hasRelayToken &&
        !(error instanceof AccountError && SIGN_IN_ENDS.includes(error.code))) return null;
      this.handleError(error as Error, generation, renewingRelay);
      return null;
    }
  }

  private async checkAccount(): Promise<void> {
    let generation = this.generation;
    this.publish('', true);
    try {
      if (this.saved.renews === true) {
        await this.renewal?.resume();
      }
      const reading = await this.authorized(async (token: string): Promise<AccountReading> =>
        this.service.me(token, this.language));
      if (reading !== null && generation === this.generation) {
        if (reading.account.id !== this.saved.reading?.account.id) generation = this.advanceGeneration();
        this.saved.reading = reading;
        this.persist();
        this.publish();
      }
    } catch (error) {
      this.handleError(error as Error, generation);
    }
  }

  private async accessToken(refused: string = ''): Promise<string> {
    if (this.saved.reading === null) {
      throw new AccountError('cancelled');
    }
    if (this.dirty) {
      this.persist();
    }
    if (this.access !== null && this.access.accessToken !== refused && this.access.expiresAt > this.now()) {
      return this.access.accessToken;
    }
    if (this.saved.renews === true && this.renewal !== null && this.secrets !== null) {
      return this.renewal.accessToken(this.secrets.scope, refused);
    }
    if (this.isSelfHosted()) {
      throw new AccountError('expired');
    }
    if (this.refreshing !== null) {
      return this.refreshing;
    }
    const refreshing = this.refreshAccess();
    this.refreshing = refreshing;
    try {
      return await refreshing;
    } finally {
      if (this.refreshing === refreshing) {
        this.refreshing = null;
      }
    }
  }

  private async refreshAccess(): Promise<string> {
    const generation = this.generation;
    const spent = this.saved.refreshToken;
    // Switching away and back joins the request already out, since the service refuses a token spent twice.
    let rotation = this.rotations.get(spent);
    if (rotation === undefined) {
      rotation = this.rotate(this.service, this.vault, spent);
      this.rotations.set(spent, rotation);
    }
    const tokens = await rotation;
    if (generation !== this.generation) {
      throw new AccountError('cancelled');
    }
    return tokens.accessToken;
  }

  /** The new token goes to the session or the vault that held the spent one, or back to the server that issued it. */
  private async rotate(service: AccountService, vault: AccountVault, spent: string): Promise<AccountTokens> {
    try {
      const tokens = await service.refresh(spent);
      if (this.saved.refreshToken === spent) {
        // Keep rotated credentials in memory even when persistence fails, never reuse the old refresh token.
        if (this.saved.relayScope && this.saved.relayRotation === refusalKey(spent)) {
          this.saved.relayRotation = refusalKey(tokens.refreshToken);
        }
        this.saved.refreshToken = tokens.refreshToken;
        this.access = tokens;
        this.persist();
        if (this.relay !== null) this.keepRelay();
      } else if (!replaceRefreshToken(vault, spent, tokens.refreshToken)) {
        await this.revokeUnused(service, tokens.refreshToken);
      }
      return tokens;
    } finally {
      this.rotations.delete(spent);
    }
  }

  private persist(): void {
    this.dirty = true;
    try {
      this.vault.write(JSON.stringify(this.saved));
      this.dirty = false;
    } catch {
      throw new AccountError('storage');
    }
  }

  private handleError(error: Error, generation: number, fromRelay: boolean = false): void {
    if (generation !== this.generation) {
      return;
    }
    if (error instanceof AccountError && SIGN_IN_ENDS.includes(error.code)) {
      const kept = this.endRenewal();
      // Another server in the place of this one must not get to see it.
      if (kept.length > 0 && error.code !== 'instance_mismatch') {
        void this.revokeUnused(this.service, kept);
      }
      this.advanceGeneration();
      this.saved = emptyAccount();
      this.access = null;
      this.relay = null;
      try {
        this.persist();
      } catch {
        this.publish('storage');
        return;
      }
    }
    const code = this.errorCode(error);
    // OAuth can finish after the dial has already recovered a usable credential.
    if (fromRelay && code === 'service' && (this.state.error.length > 0 ||
      (this.relayTokenAllowed?.() !== false && this.availableRelay() !== null))) return;
    // Why a sign-in gives no access for now has a place of its own in the state.
    this.publish(code === this.renewalView()?.trouble ? '' : code, false, false,
      error instanceof AccountError ? error.reason : '', fromRelay);
  }

  private errorCode(error: Error, surfacingNetwork: boolean = false): string {
    if (error instanceof AccountError) {
      if (error.reason === 'account_disabled') {
        return 'account_disabled';
      }
      // A network failure of a background check keeps the sign-in without surfacing an error,
      // as Kettu for iOS does: the cached reading stays on screen and the next foreground check
      // retries, instead of a red banner the user can do nothing about between two connectivity
      // hiccups. A network failure of an action the user just took still tells them.
      if (error.code === 'cancelled' || (error.code === 'network' && !surfacingNetwork)) {
        return '';
      }
      return error.code;
    }
    return 'service';
  }

  /** `service` is the one that issued the token, never the active one: that may be another server by now. */
  private async revokeUnused(service: AccountService, token: string): Promise<void> {
    try {
      await service.revoke(token);
    } catch {
      // No local credential remains. Revocation can still be done from the account's devices page.
    }
  }

  /** Goes on with the renewed sign-in kept for this server. False without one. Throws when that cannot be told. */
  private restoreRenewal(accountId: string): boolean {
    return this.renewal !== null && this.secrets !== null &&
      this.renewal.restore(this.service, this.secrets, accountId);
  }

  /** Lets go of a renewed sign-in and deletes its secrets. The result ends it on the server, or is '' without one. */
  private endRenewal(): string {
    if (this.renewal === null || this.secrets === null) {
      return '';
    }
    const token = this.renewal.tokenOf(this.service, this.secrets);
    this.renewal.release(this.secrets);
    try {
      this.renewal.erase(this.secrets);
    } catch {
      // The next start without a sign-in here deletes them.
    }
    return token;
  }

  /** Deletes what a sign-in that nobody finished, or that could not be deleted before, left behind. */
  private clearLeftovers(keepsKey: boolean): void {
    if (this.renewal === null || this.secrets === null) {
      return;
    }
    const token = this.renewal.tokenOf(this.service, this.secrets);
    this.renewal.release(this.secrets);
    if (!keepsKey) {
      this.clearSignInKey();
    }
    try {
      this.secrets.remove('session');
    } catch {
      // Tried again at the next start.
    }
    if (token.length > 0) {
      void this.revokeUnused(this.service, token);
    }
  }

  private clearSignInKey(): void {
    try {
      this.secrets?.remove('signIn');
    } catch {
      // It fits no sign-in any more, and the next one replaces it.
    }
  }

  private async nameDevice(service: AccountService, accessToken: string, client: ClientInfo): Promise<void> {
    try {
      await service.nameClient(accessToken, client);
    } catch {
      // The server lists this device by its kind.
    }
  }

  private isRenewed(scope: string): boolean {
    return this.saved.renews === true && this.secrets?.scope === scope;
  }

  private renewalView(): RenewalView | null {
    return this.saved.reading !== null && this.saved.renews === true && this.secrets !== null
      ? this.renewal?.view(this.secrets.scope) ?? null : null;
  }

  private renewalChanged(scope: string): void {
    if (this.isRenewed(scope)) {
      this.publish('', this.state.busy);
    }
  }

  /** From now on the sign-in lasts only as long as its access, as on a server that renews none. */
  private renewalOff(scope: string, accessToken: string, leftMs: number): void {
    if (!this.isRenewed(scope)) {
      return;
    }
    const expiresAt = Math.floor(this.now() + leftMs);
    this.access = { accessToken: accessToken, refreshToken: '', expiresAt: expiresAt };
    this.saved.renews = undefined;
    this.saved.accessToken = accessToken;
    this.saved.accessExpiresAt = expiresAt;
    try {
      this.persist();
    } catch {
      // Kept in memory, and written with the next request.
    }
    this.publish('', this.state.busy);
  }

  private renewalEnded(scope: string, code: string): void {
    if (!this.isRenewed(scope)) {
      return;
    }
    // One that was made early and is still in the browser takes its place.
    const pending = this.saved.pending;
    this.advanceGeneration();
    this.saved = emptyAccount();
    this.saved.pending = pending;
    this.saved.endedBy = code;
    this.access = null;
    try {
      this.persist();
    } catch {
      this.publish('storage');
      return;
    }
    this.publish(code);
  }

  /** A company sign-in is renewed while the app is in front, or when something needs it. */
  setForeground(isForeground: boolean): void {
    this.renewal?.setForeground(isForeground);
  }

  /** What kept a company sign-in from being renewed may be gone, such as a missing network. */
  wake(): void {
    this.renewal?.wake();
  }

  private dropSignIn(): void {
    if (this.signInAttempt !== null) {
      this.signInAttempt.cancelled = true;
      this.signInAttempt = null;
    }
  }

  private advanceGeneration(keepStoredRelay: boolean = false): number {
    // A retry, sign-out or change of account starts without the previous attempt's message.
    this.earlySignInError = '';
    this.relayReadId++;
    this.unreadRelayBinding = null;
    this.relayRetryAt = null;
    this.relayRepairAt = null;
    if (!keepStoredRelay) this.removeKeptRelay();
    this.relay = null;
    this.relayReceipt = null;
    this.resetRelayRenewal();
    this.relayServerWait = 0;
    this.relayServiceError = false;
    this.refusedCredentials.clear();
    this.relayWaiters.clear();
    this.refreshing = null;
    this.exchanging = null;
    this.checking = null;
    return ++this.generation;
  }

  private publish(error: string = '', busy: boolean = false, signingIn: boolean = false, reason: string = '',
    fromRelay: boolean = false): void {
    const cfg = this.service.instanceConfig();
    const status = this.saved.reading !== null ? 'signedIn' :
      signingIn || this.saved.pending !== null ? 'signingIn' : 'signedOut';
    const next: AccountViewState = {
      status: status,
      busy: busy,
      reading: this.saved.reading,
      error: error || this.earlySignInError,
      reason: reason,
    };
    if (cfg.mode === 'self-hosted') {
      next.instanceId = cfg.instanceId;
      next.mode = 'self-hosted';
      if (status === 'signedIn' && this.access !== null) {
        next.accessExpiresAt = this.access.expiresAt;
      }
      const renewal = this.renewalView();
      if (renewal !== null) {
        next.accessTrouble = renewal.trouble;
        next.sessionEndsAt = renewal.endsAt;
      }
    }
    if (error === 'browser' && this.failedBrowserUrl.length > 0) {
      next.lastSignInUrl = this.failedBrowserUrl;
    } else if (error !== 'browser') {
      this.failedBrowserUrl = '';
    }
    if (status === 'signedIn') {
      next.relayGroups = cfg.mode === 'self-hosted' ? [] : this.relayGroups;
    }
    const previousAccount = this.state.reading?.account.id;
    this.relayServiceError = fromRelay && error === 'service';
    this.state = next;
    if (cfg.mode === 'self-hosted' && previousAccount !== next.reading?.account.id) cfg.onAccountChanged?.();
    this.changed(this.state);
  }
}
