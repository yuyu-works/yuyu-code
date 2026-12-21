// Kettu account client: OAuth PKCE sign-in, token storage and refresh, profile,
// relay tokens, and the account's device list. Pure ArkTS: the platform injects
// the HTTP transport, the credential vault, and the PKCE randomness.

import type { RelayGroup } from './ProtocolTypes';
import { effectiveRelayGroups, parseRelayGroups, relayTokenGroups } from './Relay';
import {
  YUYU_ACCOUNT_CLIENT_ID,
  YUYU_DAEMON_CLIENT_ID,
  YUYU_REDIRECT_URI,
  YUYU_SITE,
  yuyuSitePrefix,
} from '../yuyu/YuyuBrand';

// This app's public OAuth client: PKCE S256 and a private-use redirect scheme (RFC 8252).
export const ACCOUNT_ORIGIN: string = YUYU_SITE;
export const ACCOUNT_CLIENT_ID: string = YUYU_ACCOUNT_CLIENT_ID;
export const ACCOUNT_DAEMON_CLIENT_ID: string = YUYU_DAEMON_CLIENT_ID;
export const ACCOUNT_REDIRECT_URI: string = YUYU_REDIRECT_URI;
export const RELAY_TOKEN_RENEW_MS = 10 * 60 * 1000;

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
}

export interface AccountRelayToken {
  token: string;
  expiresAt: number;
  /** Relay groups authorized by the relay token (or response payload). */
  relayGroups?: RelayGroup[];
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
  nodeTokens?: Record<string, AccountRelayToken>;
}

interface RelayTokenResponse {
  token: string;
  expiresAt: number;
  relayGroups?: unknown;
  relay_groups?: unknown;
}

export interface AccountResponse {
  status: number;
  body: string;
}

export interface AccountTransport {
  request(path: string, method: string, headers: Record<string, string>, body: string): Promise<AccountResponse>;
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
}

interface ServiceFailure {
  error?: string;
  reason?: string;
  devices?: number;
  maxDevices?: number;
}

export class AccountError extends Error {
  code: string;
  reason: string;
  status: number;
  devices?: number;
  maxDevices?: number;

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

export class AccountService {
  private transport: AccountTransport;
  private now: () => number;

  constructor(transport: AccountTransport, now: () => number = Date.now) {
    this.transport = transport;
    this.now = now;
  }

  signInUrl(challenge: string, state: string, client: ClientInfo, language: string): string {
    const normalized: ClientInfo = {
      kind: 'harmonyos',
      name: client.name.trim().slice(0, 100) || 'unknown',
      os: client.os.trim().slice(0, 40) || 'unknown',
      arch: client.arch.trim().slice(0, 40) || 'unknown',
      version: client.version.slice(0, 40),
    };
    const fields: Record<string, string> = {
      client_id: ACCOUNT_CLIENT_ID,
      redirect_uri: ACCOUNT_REDIRECT_URI,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: state,
      client_info: JSON.stringify(normalized),
    };
    return `${ACCOUNT_ORIGIN}${yuyuSitePrefix(language === 'zh-CN')}/signin/app/?${accountForm(fields)}`;
  }

  async exchange(code: string, verifier: string): Promise<AccountTokens> {
    const fields: Record<string, string> = {
      grant_type: 'authorization_code', client_id: ACCOUNT_CLIENT_ID,
      redirect_uri: ACCOUNT_REDIRECT_URI, code: code, code_verifier: verifier,
    };
    return this.tokens(fields);
  }

  async refresh(refreshToken: string): Promise<AccountTokens> {
    const fields: Record<string, string> = {
      grant_type: 'refresh_token', client_id: ACCOUNT_CLIENT_ID, refresh_token: refreshToken,
    };
    return this.tokens(fields);
  }

  async revoke(refreshToken: string): Promise<void> {
    const fields: Record<string, string> = {
      token: refreshToken, token_type_hint: 'refresh_token', client_id: ACCOUNT_CLIENT_ID,
    };
    await this.form('/api/oauth/revoke', fields);
  }

  async prepareDaemon(accessToken: string, info: DaemonClientInfo, mode: DaemonDelegationMode,
    requestId: string): Promise<DaemonReservation> {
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
    const rawReading = JSON.parse(await this.send('/api/v1/me', 'GET', headers, '')) as AccountMeResponse;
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
    const resolvedAvatar = resolveAccountAvatarUrl(reading.account.avatarUrl);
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
    const headers: Record<string, string> = { Authorization: `Bearer ${accessToken}` };
    const raw = JSON.parse(await this.send('/api/v1/relay/token?rd=1', 'POST', headers, '')) as RdTokenResponse;
    const now = this.now();
    if (!raw || !nonempty(raw.token) || !raw.token.startsWith('kr1.') || raw.token.length > 4096 ||
      !count(raw.expiresAt) || raw.expiresAt <= now) throw new AccountError('service');
    const nodes = new Map<string, RdCredential>();
    if (raw.nodeTokens && typeof raw.nodeTokens === 'object' && !Array.isArray(raw.nodeTokens)) {
      for (const id of Object.keys(raw.nodeTokens)) {
        if (nodes.size >= 48) break;
        const item = raw.nodeTokens[id];
        if (id !== 'main' && /^[a-z0-9][a-z0-9-]{0,31}$/.test(id) && item && nonempty(item.token) &&
          item.token.startsWith('kr2.') && item.token.length <= 4096 && count(item.expiresAt) && item.expiresAt > now) {
          nodes.set(id, { token: item.token, expiresAtMs: item.expiresAt });
        }
      }
    }
    return { token: raw.token, expiresAtMs: raw.expiresAt, nodeTokens: nodes };
  }

  async relayToken(accessToken: string): Promise<AccountRelayToken> {
    const headers: Record<string, string> = { Authorization: `Bearer ${accessToken}` };
    const raw = JSON.parse(await this.send('/api/v1/relay/token', 'POST', headers, '')) as RelayTokenResponse;
    if (raw === null || !nonempty(raw.token) || raw.token.length > 4096 ||
      !count(raw.expiresAt) || raw.expiresAt <= this.now()) {
      throw new AccountError('service');
    }
    const result: AccountRelayToken = { token: raw.token, expiresAt: raw.expiresAt };
    const bodyGroups = parseRelayGroups(raw.relayGroups ?? raw.relay_groups);
    if (bodyGroups !== undefined) {
      result.relayGroups = bodyGroups;
    } else if (raw.token.startsWith('kr1.')) {
      result.relayGroups = effectiveRelayGroups(relayTokenGroups(raw.token));
    }
    return result;
  }

  /** The account's signed-in clients, computers and phones alike. */
  async clients(accessToken: string): Promise<ListedClient[]> {
    const headers: Record<string, string> = { Authorization: `Bearer ${accessToken}` };
    return parseClientList(JSON.parse(await this.send('/api/v1/me/clients', 'GET', headers, '')));
  }

  /** Signs one of the account's clients out, as the account page's devices do. */
  async signOutClient(accessToken: string, id: string): Promise<void> {
    const headers: Record<string, string> = { Authorization: `Bearer ${accessToken}` };
    await this.send(`/api/v1/me/clients/${encodeURIComponent(id)}`, 'DELETE', headers, '');
  }

  private async tokens(fields: Record<string, string>): Promise<AccountTokens> {
    const result = JSON.parse(await this.form('/api/oauth/token', fields)) as TokenResponse;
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

  private async send(path: string, method: string, headers: Record<string, string>, body: string,
    daemonStatus?: number): Promise<string> {
    headers['Accept'] = 'application/json';
    let response: AccountResponse;
    try {
      response = await this.transport.request(path, method, headers, body);
    } catch {
      throw new AccountError('network');
    }
    if (daemonStatus !== undefined && response.status !== daemonStatus) {
      throw daemonFailure(response, path === DAEMON_PREPARE);
    }
    if (response.status >= 200 && response.status < 300) {
      return response.body;
    }
    let failure: ServiceFailure;
    try {
      failure = JSON.parse(response.body) as ServiceFailure;
    } catch {
      throw new AccountError('service');
    }
    const codes: string[] = ['invalid_grant', 'invalid_token', 'account_disabled', 'device_limit'];
    const code = failure !== null && typeof failure.error === 'string' && codes.includes(failure.error)
      ? failure.error : 'service';
    const reasons: string[] = ['signed_out_from_account_page', 'signed_out_by_admin', 'account_disabled',
      'refresh_token_reused', 'authorization_code_reused', 'expired'];
    const reason = failure !== null && typeof failure.reason === 'string' && reasons.includes(failure.reason)
      ? failure.reason : '';
    throw new AccountError(code, reason);
  }
}

export interface AccountVault {
  read(): string | null;
  write(value: string): void;
}

export interface AccountCrypto {
  randomToken(bytes: number): string;
  challenge(verifier: string): Promise<string>;
}

interface PendingSignIn {
  verifier: string;
  state: string;
  expiresAt: number;
}

interface SavedAccount {
  refreshToken: string;
  reading: AccountReading | null;
  pending: PendingSignIn | null;
}

export interface AccountViewState {
  status: 'loading' | 'signedOut' | 'signingIn' | 'signedIn';
  busy: boolean;
  reading: AccountReading | null;
  error: string;
  reason?: string;
  /** Effective relay pool groups authorized for this account (`[]` when signed out). */
  relayGroups?: RelayGroup[];
}

export function initialAccountState(): AccountViewState {
  return { status: 'loading', busy: false, reading: null, error: '' };
}

function emptyAccount(): SavedAccount {
  return { refreshToken: '', reading: null, pending: null };
}

export function accountCallback(uri: string): Record<string, string> | null {
  if (!uri.startsWith(`${ACCOUNT_REDIRECT_URI}?`) || uri.includes('#') || uri.length > 16384) {
    return null;
  }
  const result: Record<string, string> = {};
  const seen: string[] = [];
  try {
    for (const field of uri.slice(ACCOUNT_REDIRECT_URI.length + 1).split('&')) {
      const separator = field.indexOf('=');
      if (separator < 1) {
        return null;
      }
      const key = decodeURIComponent(field.slice(0, separator).replace(/\+/g, ' '));
      const value = decodeURIComponent(field.slice(separator + 1).replace(/\+/g, ' '));
      if (seen.includes(key)) {
        return null;
      }
      seen.push(key);
      if (key === 'state' || key === 'code' || key === 'error') {
        result[key] = value;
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
  private saved: SavedAccount = emptyAccount();
  private access: AccountTokens | null = null;
  private relay: AccountRelayToken | null = null;
  private initialized: boolean = false;
  private dirty: boolean = false;
  private generation: number = 0;
  private refreshing: Promise<string> | null = null;
  private exchanging: Promise<AccountRelayToken | null> | null = null;
  private checking: Promise<void> | null = null;
  private language: string = 'en';

  constructor(service: AccountService, vault: AccountVault, crypto: AccountCrypto,
    changed: (state: AccountViewState) => void, now: () => number = Date.now) {
    this.service = service;
    this.vault = vault;
    this.crypto = crypto;
    this.changed = changed;
    this.now = now;
  }

  initialize(): boolean {
    if (this.initialized) {
      return true;
    }
    try {
      const raw = this.vault.read();
      const saved = raw === null ? emptyAccount() : JSON.parse(raw) as SavedAccount;
      if (saved === null || typeof saved.refreshToken !== 'string' ||
        (saved.reading !== null && !validAccount(saved.reading)) ||
        (saved.refreshToken.length > 0) !== (saved.reading !== null) ||
        (saved.pending !== null && (typeof saved.pending !== 'object' ||
          typeof saved.pending.verifier !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(saved.pending.verifier) ||
          typeof saved.pending.state !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(saved.pending.state) ||
          !Number.isSafeInteger(saved.pending.expiresAt)))) {
        throw new AccountError('storage');
      }
      this.saved = saved;
      if (saved.pending !== null && saved.pending.expiresAt <= this.now()) {
        saved.pending = null;
        this.persist();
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

  async signIn(client: ClientInfo, open: (url: string) => Promise<void>): Promise<void> {
    if (!this.initialize() || this.state.status === 'signingIn' || this.saved.reading !== null) {
      return;
    }
    const generation = this.advanceGeneration();
    this.publish('', true, true);
    try {
      const verifier = this.crypto.randomToken(32);
      const state = this.crypto.randomToken(24);
      const challenge = await this.crypto.challenge(verifier);
      if (generation !== this.generation) {
        return;
      }
      this.saved.pending = { verifier: verifier, state: state, expiresAt: this.now() + 10 * 60 * 1000 };
      this.persist();
      this.publish();
      try {
        await open(this.service.signInUrl(challenge, state, client, this.language));
      } catch {
        throw new AccountError('browser');
      }
    } catch (error) {
      if (generation === this.generation) {
        if (this.cancel()) {
          this.publish(this.errorCode(error as Error, true));
        }
      }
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
    this.advanceGeneration();
    this.saved = emptyAccount();
    this.access = null;
    this.relay = null;
    this.dirty = false;
    this.publish();
    return true;
  }

  async completeSignIn(uri: string): Promise<boolean> {
    const callback = accountCallback(uri);
    if (callback === null || !this.initialize()) {
      return false;
    }
    const pending = this.saved.pending;
    if (pending === null || this.state.busy || callback['state'] !== pending.state) {
      return false;
    }
    if (pending.expiresAt <= this.now()) {
      if (this.cancel()) {
        this.publish('expired');
      }
      return true;
    }
    // Consume before exchanging so duplicate callbacks cannot reuse the authorization code.
    try {
      this.vault.write(JSON.stringify(emptyAccount()));
    } catch {
      this.publish('storage');
      return true;
    }
    this.saved.pending = null;
    // The callback owns completion now, including a late failure to open the browser.
    const generation = this.advanceGeneration();
    let tokens: AccountTokens | null = null;
    try {
      this.publish('', true, true);
      const error = callback['error'];
      if (error !== undefined) {
        throw new AccountError(error === 'access_denied' ? 'cancelled' :
          error === 'device_limit' || error === 'account_disabled' ? error : 'service');
      }
      if (!callback['code']) {
        throw new AccountError('service');
      }
      tokens = await this.service.exchange(callback['code'], pending.verifier);
      if (generation !== this.generation) {
        throw new AccountError('cancelled');
      }
      const reading = await this.service.me(tokens.accessToken, this.language);
      if (generation !== this.generation) {
        throw new AccountError('cancelled');
      }
      const saved: SavedAccount = { refreshToken: tokens.refreshToken, reading: reading, pending: null };
      try {
        this.vault.write(JSON.stringify(saved));
      } catch {
        throw new AccountError('storage');
      }
      this.saved = saved;
      this.access = tokens;
      this.advanceGeneration();
      this.publish();
    } catch (error) {
      if (generation === this.generation) {
        this.publish(this.errorCode(error as Error, true));
      }
      if (tokens !== null) {
        await this.revokeUnused(tokens.refreshToken);
      }
    }
    return true;
  }

  async signOut(): Promise<boolean> {
    if (!this.initialized) {
      this.initialize();
    }
    if (this.state.status === 'signingIn') {
      return this.cancel();
    }
    const token = this.saved.refreshToken;
    try {
      this.vault.write(JSON.stringify(emptyAccount()));
    } catch {
      this.publish('storage');
      return false;
    }
    const generation = this.advanceGeneration();
    this.saved = emptyAccount();
    this.access = null;
    this.relay = null;
    this.dirty = false;
    this.initialized = true;
    this.publish();
    if (token.length > 0) {
      try {
        await this.service.revoke(token);
      } catch {
        if (generation === this.generation) {
          this.publish('revocation');
        }
      }
    }
    return true;
  }

  async confirmSignOut(confirm: () => Promise<boolean>): Promise<boolean> {
    if (this.state.status !== 'signedIn') {
      return false;
    }
    const generation = this.generation;
    if (await confirm() && generation === this.generation) {
      return this.signOut();
    }
    return false;
  }

  async check(): Promise<void> {
    if (!this.initialize() || this.saved.reading === null) {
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

  get hasRelayToken(): boolean {
    return this.relay !== null && this.relay.expiresAt > this.now();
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
  async mainRelayCredential(refused: string = '', useRelayToken: boolean = false): Promise<string | null> {
    if (!this.initialize() || this.saved.reading === null) {
      return null;
    }
    const generation = this.generation;
    const refusedRelay = this.relay !== null && this.relay.token === refused;
    if (refusedRelay) {
      this.relay = null;
    }
    try {
      const access = await this.accessToken(refusedRelay ? '' : refused);
      if (generation !== this.generation) {
        return null;
      }
      if (!useRelayToken) {
        return access;
      }
      const relay = await this.relayToken(refused);
      if (generation !== this.generation) {
        return null;
      }
      if (relay !== null) {
        return relay.token;
      }
      // The exchange may have refreshed a refused access token before failing.
      const current = await this.accessToken();
      return generation === this.generation ? current : null;
    } catch (error) {
      this.handleError(error as Error, generation);
      return null;
    }
  }

  /**
   * The relay token the account's relays take in place of the access token, renewed once less
   * than ten minutes of it are left. `refused` forces a fresh token when a relay rejected the
   * one it names, for one retry after a 4403 close.
   */
  async relayToken(refused: string = ''): Promise<AccountRelayToken | null> {
    if (!this.initialize() || this.saved.reading === null) {
      return null;
    }
    const generation = this.generation;
    if (this.relay !== null && this.relay.token === refused) {
      this.relay = null;
    }
    try {
      if (this.relay !== null && this.relay.token !== refused &&
        this.relay.expiresAt - RELAY_TOKEN_RENEW_MS > this.now()) {
        return this.relay;
      }
      if (this.exchanging !== null) {
        const shared = await this.exchanging;
        return generation === this.generation ? shared : null;
      }
      const exchanging = this.authorized(async (token: string): Promise<AccountRelayToken> =>
        this.service.relayToken(token));
      this.exchanging = exchanging;
      try {
        const result = await exchanging;
        if (generation === this.generation) {
          if (result !== null) {
            this.relay = result;
          } else if (this.relay !== null && this.relay.expiresAt - 30000 <= this.now()) {
            this.relay = null;
          }
        }
        return generation === this.generation ? this.relay : null;
      } finally {
        if (this.exchanging === exchanging) {
          this.exchanging = null;
        }
      }
    } catch (error) {
      this.handleError(error as Error, generation);
      return null;
    }
  }

  /** Runs an access-token request, refreshing and retrying once when the token is refused. */
  private async authorized<T>(run: (token: string) => Promise<T>): Promise<T | null> {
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
      this.handleError(error as Error, generation);
      return null;
    }
  }

  private async checkAccount(): Promise<void> {
    const generation = this.generation;
    this.publish('', true);
    try {
      const reading = await this.authorized(async (token: string): Promise<AccountReading> =>
        this.service.me(token, this.language));
      if (reading !== null && generation === this.generation) {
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
    const tokens = await this.service.refresh(this.saved.refreshToken);
    if (generation !== this.generation) {
      await this.revokeUnused(tokens.refreshToken);
      throw new AccountError('cancelled');
    }
    // Keep rotated credentials in memory even when persistence fails, never reuse the old refresh token.
    this.saved.refreshToken = tokens.refreshToken;
    this.access = tokens;
    this.persist();
    return tokens.accessToken;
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

  private handleError(error: Error, generation: number): void {
    if (generation !== this.generation) {
      return;
    }
    if (error instanceof AccountError &&
      ['invalid_grant', 'invalid_token', 'account_disabled'].includes(error.code)) {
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
    this.publish(this.errorCode(error), false, false, error instanceof AccountError ? error.reason : '');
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

  private async revokeUnused(token: string): Promise<void> {
    try {
      await this.service.revoke(token);
    } catch {
      // No local credential remains. Revocation can still be done from the account's devices page.
    }
  }

  private advanceGeneration(): number {
    this.refreshing = null;
    this.exchanging = null;
    this.checking = null;
    return ++this.generation;
  }

  private publish(error: string = '', busy: boolean = false, signingIn: boolean = false, reason: string = ''): void {
    const status = this.saved.reading !== null ? 'signedIn' :
      signingIn || this.saved.pending !== null ? 'signingIn' : 'signedOut';
    const next: AccountViewState = {
      status: status,
      busy: busy,
      reading: this.saved.reading,
      error: error,
      reason: reason,
    };
    if (status === 'signedIn') {
      next.relayGroups = this.relayGroups;
    }
    this.state = next;
    this.changed(this.state);
  }
}
