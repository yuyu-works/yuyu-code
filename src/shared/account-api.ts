// The HTTP interface of the Kettu account service that Kettu's clients speak: the OAuth 2.0
// endpoints of its public clients (RFC 6749, 7009, 8252, 8628) and the account. Imports nothing of
// Node.js, since the hosted web client speaks it too.

import type { AccountPlan, AccountUsage, SignedOutReason, SignInFailure } from '@shared/account'
import {
  parseAccountRelayGroups,
  parseNodeTokens,
  relayTokenGroups,
  relayTokenLifetime,
  type NodeTokens,
  type RelayGroup,
} from '@shared/remote/relay'
import { relayValidity } from '@shared/remote/relay-time'
import { REPORT_ID, reportSubmitError, type ReportSubmitError } from '@shared/report'
import {
  isBetaGateStatus,
  isBetaSettlementStatus,
  isBetaVerdict,
  type BetaVerificationMyVote,
  type BetaVerificationRewards,
  type BetaVerificationStatus,
  type BetaVerificationSummary,
  type BetaVoteInput,
} from '@shared/updates'
import * as yuyu from '@shared/yuyu/brand'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text'

export const ACCOUNT_URL = yuyu.ACCOUNT_URL

export const DESKTOP_CLIENT = yuyu.DESKTOP_CLIENT_ID
export const DAEMON_CLIENT = yuyu.DAEMON_CLIENT_ID
export const WEB_CLIENT = yuyu.WEB_CLIENT_ID

const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'
const TIMEOUT_MS = 15_000
export const DAEMON_REQUEST_TIMEOUT_MS = TIMEOUT_MS
/**
 * Refresh token rotation needs a generous HTTP timeout so slow proxies can finish delivering the
 * newly rotated token; aborting mid-flight leaves the server rotated while the client still holds
 * the superseded token.
 */
export const REFRESH_TIMEOUT_MS = 30_000
/**
 * Bounded prompt backoff delays after a transient refresh failure, keeping retries well inside the
 * account service's 120s refresh-token reuse grace window.
 */
export const REFRESH_RETRY_DELAYS_MS: readonly number[] = [2_000, 5_000, 10_000]
/**
 * Never start another refresh retry once this much time has elapsed since the initial attempt,
 * staying strictly inside the server's 120s grace window.
 */
export const REFRESH_RETRY_WINDOW_MS = 100_000
/**
 * Escalating cooldowns after an exhausted transient refresh round, preventing tight retry storms
 * while the device is completely offline.
 */
export const REFRESH_FAILURE_COOLDOWN_MS: readonly number[] = [15_000, 30_000, 60_000]
/** A report's bundle on a slow connection. */
const UPLOAD_TIMEOUT_MS = 5 * 60_000
// An access token is treated as expired this long before the service says, for clock drift.
const EXPIRY_MARGIN_MS = 60_000
const MAX_NAME = 100
const MAX_FIELD = 40
const DEVICE_ID = /^[A-Za-z0-9_-]{16,64}$/

export type AccountFetch = (url: string, init: RequestInit) => Promise<Response>

/** How the account page lists this client. */
export interface ClientInfo {
  kind: 'desktop' | 'daemon' | 'web'
  name: string
  os: string
  arch: string
  version: string | null
  /** The system user signing in, which the daemon's confirm page names. */
  user?: string
  /** Optional stable installation identifier used to deduplicate re-sign-ins from this device. */
  device_id?: string
}

/** Optional metadata fields sent to `PATCH /api/v1/me/clients/current`. */
export interface CurrentClientPatch {
  name?: string
  version?: string | null
  os?: string | null
  arch?: string | null
  deviceId?: string | null
}

/**
 * Trims and strips control characters from a client display name, capping it to what the account
 * service accepts without splitting UTF-16 surrogate pairs; returns null when nothing remains.
 */
export function normalizeClientName(name: string): string | null {
  let kept = ''
  for (const char of name.trim()) {
    const code = char.codePointAt(0) ?? 0
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue
    if (kept.length + char.length > MAX_NAME) break
    kept += char
  }
  kept = kept.trim()
  return kept || null
}

/** Trims and strips control characters from a short client metadata field (version, os, arch). */
export function normalizeClientField(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  let kept = ''
  for (const char of value.trim()) {
    const code = char.codePointAt(0) ?? 0
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue
    if (kept.length + char.length > MAX_FIELD) break
    kept += char
  }
  kept = kept.trim()
  return kept || null
}

/** Returns a valid installation device identifier, or null when absent or malformed. */
export function normalizeDeviceId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return DEVICE_ID.test(trimmed) ? trimmed : null
}

/** Cuts each field to what the service takes. */
export function clientInfo(info: ClientInfo): ClientInfo {
  const cut = (text: string, max: number): string => text.trim().slice(0, max) || 'unknown'
  const deviceId = normalizeDeviceId(info.device_id)
  return {
    kind: info.kind,
    name: cut(info.name, MAX_NAME),
    os: cut(info.os, MAX_FIELD),
    arch: cut(info.arch, MAX_FIELD),
    version: info.version ? info.version.slice(0, MAX_FIELD) : null,
    ...(info.user?.trim() ? { user: cut(info.user, MAX_FIELD) } : {}),
    ...(deviceId ? { device_id: deviceId } : {}),
  }
}

export interface TokenSet {
  accessToken: string
  refreshToken: string
  /** When to stop using the access token, in Unix milliseconds. */
  accessExpiresAt: number
}

export interface Me {
  marketPublishing?: boolean
  account: { id: string; email: string; name: string | null; avatarUrl: string | null }
  subscription: string
  /** Null from a service that does not report them. */
  plan: AccountPlan | null
  usage: AccountUsage | null
  /** The points balance; null from a service that does not report it. */
  points: number | null
  /** Cloud relay groups entitled for this account when reported by the account service. */
  relayGroups?: RelayGroup[]
}

/** A client signed in to the account, as the account service lists them. */
export interface AccountClient {
  /** The sign-in's id at the service. */
  id: string
  /** Stable installation ID, absent for older sign-ins. */
  deviceId?: string
  kind: 'desktop' | 'daemon' | 'web' | 'ios' | 'android' | 'harmonyos'
  name: string
  /** The system it said it runs, as "macOS 26.1". */
  os: string
  /** The Kettu version it last reported, or null when unreported. */
  version?: string | null
  /** When it last used its sign-in, in Unix milliseconds. */
  lastUsedAt: number
  /** It is the client that asked. */
  current: boolean
}

/** 代签发 daemon 凭证的请求模式：`new` 严格校验设备额度，`existing` 用于存量已配对设备平滑补登。 */
export type DaemonDelegationMode = 'new' | 'existing'

export interface DaemonReservation {
  familyId: string
  ticket: string
  account: Me['account']
  subscription: string
}

export interface DaemonDelivery {
  refreshToken: string
}

export function isDaemonRequestId(value: unknown): value is string {
  return typeof value === 'string' && /^d1_[A-Za-z0-9_-]{43}$/.test(value)
}

const DAEMON_PREPARE = '/api/v1/me/clients/daemon/prepare'
const DAEMON_HANDOFF = '/api/v1/me/clients/daemon/handoff'

/** The most signed-in clients read from one answer. */
const MAX_CLIENTS = 200

const CLIENT_KINDS: readonly string[] = ['desktop', 'daemon', 'web', 'ios', 'android', 'harmonyos']

function clientOf(value: unknown): AccountClient | null {
  const client = record(value)
  if (!client || !isText(client.id) || !CLIENT_KINDS.includes(client.kind as string)) return null
  const deviceId = normalizeDeviceId(client.deviceId)
  const name = typeof client.name === 'string' ? client.name.slice(0, MAX_NAME) : ''
  const os = typeof client.os === 'string' ? client.os.slice(0, MAX_FIELD) : ''
  const version =
    typeof client.version === 'string' && client.version.trim().length > 0
      ? client.version.trim().slice(0, MAX_FIELD)
      : null
  const lastUsedAt = typeof client.lastUsedAt === 'string' ? Date.parse(client.lastUsedAt) : NaN
  if (!Number.isFinite(lastUsedAt)) return null
  return {
    id: client.id,
    ...(deviceId ? { deviceId } : {}),
    kind: client.kind as AccountClient['kind'],
    name,
    os,
    ...(version !== null ? { version } : {}),
    lastUsedAt,
    current: client.current === true,
  }
}

export interface DeviceCode {
  deviceCode: string
  userCode: string
  verificationUri: string
  verificationUriComplete: string | null
  /** Seconds the code is valid. */
  expiresIn: number
  /** Seconds to wait between polls. */
  interval: number
}

/** A problem report as it is submitted: the bundle the user reviewed, and what it is about. */
export interface ReportUpload {
  bundle: Uint8Array<ArrayBuffer>
  description: string
  version: string
  /** The system and its version, then the architecture. */
  platform: string
}

/** An answer the service gave, by its stable code. */
export class AccountServiceError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    /** Why `invalid_grant` signed the client out, when the service says. */
    readonly reason: string | null = null,
    /** The interval `slow_down` asks for, in seconds. */
    readonly interval: number | null = null,
    /** 当返回 `device_limit` 时附带的当前设备占用数与套餐上限。 */
    readonly deviceLimit: { devices: number; maxDevices: number } | null = null,
    /** Seconds to wait before retrying, when the service answers `429` or sets `Retry-After`. */
    readonly retryAfter: number | null = null,
  ) {
    super(message)
    this.name = 'AccountServiceError'
  }
}

/** The service could not be reached, or did not answer in time. */
export class AccountNetworkError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AccountNetworkError'
  }
}

/** An unavailable service can be retried with the current grant. A revoked login cannot. */
export function isRelaySignInError(error: unknown): boolean {
  if (!(error instanceof AccountServiceError)) return false
  if (error.status === 401) return true
  if (error.status < 400 || error.status >= 500 || error.status === 429 || error.status === 408)
    return false
  return (
    error.code === 'signed_out' || error.code === 'invalid_token' || isRevokedRefreshError(error)
  )
}

/** How long a sign-out waits before it asks a service that was away once more. */
export const REVOKE_RETRY_DELAY_MS = 1_500

/** Whether the service could not be reached or failed, so that asking again can help. */
export function isServiceAway(error: unknown): boolean {
  return (
    error instanceof AccountNetworkError ||
    (error instanceof AccountServiceError && error.status >= 500)
  )
}

const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0

/** The longest relay token taken, as long as a relay message carries. */
const MAX_RELAY_TOKEN = 4096

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

const isFiniteNonNegative = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0

function parseRetryAfterSeconds(
  bodyValue: unknown,
  headerValue: string | null,
  relay: boolean,
): number | null {
  const seconds = isFiniteNonNegative(bodyValue) && bodyValue > 0 ? bodyValue : null
  if (seconds !== null && !relay) return seconds
  if (headerValue) {
    const trimmed = headerValue.trim()
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const parsed = Number(trimmed)
      if (Number.isFinite(parsed) && parsed > 0) return Math.max(seconds ?? 0, parsed)
    }
  }
  return seconds
}

function betaSummaryOf(value: unknown): BetaVerificationSummary | null {
  const summary = record(value)
  if (
    !summary ||
    !isCount(summary.approves) ||
    !isCount(summary.blocks) ||
    !isCount(summary.totalVoters) ||
    !isFiniteNonNegative(summary.approvalRate) ||
    !isCount(summary.minVoters) ||
    !isFiniteNonNegative(summary.minApprovalRate) ||
    typeof summary.gateMet !== 'boolean'
  ) {
    return null
  }
  return {
    approves: summary.approves,
    blocks: summary.blocks,
    totalVoters: summary.totalVoters,
    approvalRate: summary.approvalRate,
    minVoters: summary.minVoters,
    minApprovalRate: summary.minApprovalRate,
    gateMet: summary.gateMet,
  }
}

function betaRewardsOf(value: unknown): BetaVerificationRewards | null {
  const rewards = record(value)
  if (
    !rewards ||
    !isCount(rewards.approveAccuratePoints) ||
    !isCount(rewards.blockAccuratePoints) ||
    !isCount(rewards.wrongConsolationPoints) ||
    !isCount(rewards.settleObserveHours)
  ) {
    return null
  }
  return {
    approveAccuratePoints: rewards.approveAccuratePoints,
    blockAccuratePoints: rewards.blockAccuratePoints,
    wrongConsolationPoints: rewards.wrongConsolationPoints,
    settleObserveHours: rewards.settleObserveHours,
  }
}

function betaMyVoteOf(value: unknown): BetaVerificationMyVote | null | undefined {
  if (value === null) return null
  const vote = record(value)
  if (
    !vote ||
    !isBetaVerdict(vote.verdict) ||
    (vote.reason !== null && typeof vote.reason !== 'string') ||
    (vote.reportId !== null && typeof vote.reportId !== 'string') ||
    !isCount(vote.activeMinutes) ||
    !isText(vote.updatedAt) ||
    !isBetaSettlementStatus(vote.settlementStatus) ||
    (vote.settledPoints !== null && !isCount(vote.settledPoints))
  ) {
    return undefined
  }
  return {
    verdict: vote.verdict,
    reason: vote.reason,
    reportId: vote.reportId,
    activeMinutes: vote.activeMinutes,
    updatedAt: vote.updatedAt,
    settlementStatus: vote.settlementStatus,
    settledPoints: vote.settledPoints,
  }
}

function betaStatusOf(value: unknown): BetaVerificationStatus | null {
  const body = record(value)
  if (
    !body ||
    !isText(body.version) ||
    typeof body.isActiveBeta !== 'boolean' ||
    (body.gateStatus !== null && !isBetaGateStatus(body.gateStatus)) ||
    !isCount(body.minActiveMinutes)
  ) {
    return null
  }
  const summary = betaSummaryOf(body.summary)
  const rewards = betaRewardsOf(body.rewards)
  const myVote = betaMyVoteOf(body.myVote)
  if (!summary || !rewards || myVote === undefined) return null
  return {
    version: body.version,
    isActiveBeta: body.isActiveBeta,
    gateStatus: body.gateStatus,
    minActiveMinutes: body.minActiveMinutes,
    summary,
    rewards,
    myVote,
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function planOf(value: unknown): AccountPlan | null {
  const plan = record(value)
  if (!plan || !isText(plan.id) || !isText(plan.name)) return null
  if ((plan.maxDevices !== null && !isCount(plan.maxDevices)) || !isCount(plan.storageBytes)) {
    return null
  }
  return {
    id: plan.id,
    name: plan.name,
    maxDevices: plan.maxDevices,
    storageBytes: plan.storageBytes,
    ...(plan.source === 'node' || plan.source === 'manual' ? { source: plan.source } : {}),
    ...(isText(plan.until) && Number.isFinite(Date.parse(plan.until)) ? { until: plan.until } : {}),
  }
}

function usageOf(value: unknown): AccountUsage | null {
  const usage = record(value)
  if (!usage || !isCount(usage.devices) || !isCount(usage.storageBytes)) return null
  return { devices: usage.devices, storageBytes: usage.storageBytes }
}

function pointsOf(value: unknown): number | null {
  const balance = record(value)?.balance
  return isCount(balance) ? balance : null
}

function parseJson(text: string): Record<string, unknown> | null {
  try {
    return text ? record(JSON.parse(text)) : null
  } catch {
    return null
  }
}

export interface AccountApiOptions {
  /** HTTP timeout for `grant_type=refresh_token` requests; defaults to `REFRESH_TIMEOUT_MS`. */
  refreshTimeoutMs?: number
}

export class AccountApi {
  readonly refreshTimeoutMs: number

  constructor(
    readonly base: string,
    private readonly fetch: AccountFetch,
    private readonly now: () => number = Date.now,
    options?: AccountApiOptions,
  ) {
    this.refreshTimeoutMs = options?.refreshTimeoutMs ?? REFRESH_TIMEOUT_MS
  }

  exchangeCode(input: {
    code: string
    redirectUri: string
    verifier: string
    clientId?: string
  }): Promise<TokenSet> {
    return this.token({
      grant_type: 'authorization_code',
      client_id: input.clientId ?? DESKTOP_CLIENT,
      code: input.code,
      redirect_uri: input.redirectUri,
      code_verifier: input.verifier,
    })
  }

  refresh(clientId: string, refreshToken: string): Promise<TokenSet> {
    return this.token(
      {
        grant_type: 'refresh_token',
        client_id: clientId,
        refresh_token: refreshToken,
      },
      this.refreshTimeoutMs,
    )
  }

  pollDevice(deviceCode: string): Promise<TokenSet> {
    return this.token({
      grant_type: DEVICE_GRANT,
      client_id: DAEMON_CLIENT,
      device_code: deviceCode,
    })
  }

  async startDevice(info: ClientInfo): Promise<DeviceCode> {
    const body = await this.form('/api/oauth/device', {
      client_id: DAEMON_CLIENT,
      client_info: JSON.stringify(clientInfo(info)),
    })
    const { device_code, user_code, verification_uri, verification_uri_complete } = body
    const { expires_in, interval } = body
    if (
      !isText(device_code) ||
      !isText(user_code) ||
      !isText(verification_uri) ||
      typeof expires_in !== 'number' ||
      typeof interval !== 'number'
    ) {
      throw this.unexpected('/api/oauth/device')
    }
    return {
      deviceCode: device_code,
      userCode: user_code,
      verificationUri: verification_uri,
      verificationUriComplete: isText(verification_uri_complete) ? verification_uri_complete : null,
      expiresIn: expires_in,
      interval: Math.max(1, interval),
    }
  }

  /** Signs the client out at the service, revoking the token's whole family (RFC 7009). */
  async revoke(clientId: string, token: string, signal?: AbortSignal): Promise<void> {
    await this.request('/api/oauth/revoke', {
      method: 'POST',
      body: new URLSearchParams({ token, token_type_hint: 'refresh_token', client_id: clientId }),
      signal,
    })
  }

  async me(accessToken: string): Promise<Me> {
    const body = await this.request('/api/v1/me', {
      method: 'GET',
      headers: { authorization: `Bearer ${accessToken}` },
    })
    const account = record(body?.account)
    const subscription = record(body?.subscription)
    const name = account?.name
    const avatarUrl = account?.avatarUrl
    if (
      !account ||
      !isText(account.id) ||
      !isText(account.email) ||
      (name !== null && typeof name !== 'string') ||
      (avatarUrl !== null && typeof avatarUrl !== 'string') ||
      !isText(subscription?.status)
    ) {
      throw this.unexpected('/api/v1/me')
    }
    const relayGroups =
      parseAccountRelayGroups(body?.relayGroups) ?? parseAccountRelayGroups(body?.relay_groups)
    return {
      account: {
        id: account.id,
        email: account.email,
        name: name || null,
        avatarUrl: avatarUrl || null,
      },
      subscription: subscription.status,
      plan: planOf(body?.plan),
      usage: usageOf(body?.usage),
      points: pointsOf(body?.points),
      ...(record(body?.marketplace)?.publishing === true ? { marketPublishing: true } : {}),
      ...(relayGroups ? { relayGroups } : {}),
    }
  }

  /** The clients signed in to the account, most recently used first; the asking one is `current`. */
  async clients(accessToken: string): Promise<AccountClient[]> {
    const body = await this.request('/api/v1/me/clients', {
      method: 'GET',
      headers: { authorization: `Bearer ${accessToken}` },
    })
    const list = body?.clients
    if (!Array.isArray(list)) throw this.unexpected('/api/v1/me/clients')
    return list
      .slice(0, MAX_CLIENTS)
      .map(clientOf)
      .filter((client): client is AccountClient => client !== null)
  }

  /** Updates this signed-in client's metadata (name, version, os, arch, deviceId) at the account service. */
  async updateCurrentClient(accessToken: string, patch: CurrentClientPatch): Promise<void> {
    const payload: Record<string, string> = {}
    const name = patch.name !== undefined ? normalizeClientName(patch.name) : null
    if (name) payload.name = name
    const version = normalizeClientField(patch.version)
    if (version) payload.version = version
    const os = normalizeClientField(patch.os)
    if (os) payload.os = os
    const arch = normalizeClientField(patch.arch)
    if (arch) payload.arch = arch
    const deviceId = normalizeDeviceId(patch.deviceId)
    if (deviceId) payload.deviceId = deviceId
    if (Object.keys(payload).length === 0) return
    await this.request('/api/v1/me/clients/current', {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload),
    })
  }

  /** Updates this signed-in client's display name at the account service. */
  async updateCurrentClientName(accessToken: string, name: string): Promise<void> {
    await this.updateCurrentClient(accessToken, { name })
  }

  async prepareDaemon(
    accessToken: string,
    info: ClientInfo,
    mode: DaemonDelegationMode,
    requestId: string,
  ): Promise<DaemonReservation> {
    if (!isDaemonRequestId(requestId)) throw new Error('Invalid daemon request id')
    const body = await this.daemonRequest(accessToken, DAEMON_PREPARE, {
      client_info: clientInfo({ ...info, kind: 'daemon', device_id: requestId }),
      mode,
    })
    const account = record(body?.account)
    const subscription = record(body?.subscription)
    const name = account?.name
    const avatarUrl = account?.avatarUrl
    if (
      !body ||
      Object.keys(body).length !== 4 ||
      !isText(body.familyId) ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(body.familyId) ||
      !isText(body.ticket) ||
      !/^[A-Za-z0-9_-]{43}$/.test(body.ticket) ||
      !account ||
      !isText(account.id) ||
      !isText(account.email) ||
      account.email.length > 320 ||
      (name != null && (typeof name !== 'string' || name.length > 100)) ||
      (avatarUrl != null && (typeof avatarUrl !== 'string' || avatarUrl.length > 2048)) ||
      !isText(subscription?.status) ||
      subscription.status.length > 64
    ) {
      throw this.unexpected(DAEMON_PREPARE)
    }
    return {
      familyId: body.familyId,
      ticket: body.ticket,
      account: {
        id: account.id,
        email: account.email,
        name: typeof name === 'string' && name ? name : null,
        avatarUrl: typeof avatarUrl === 'string' && avatarUrl ? avatarUrl : null,
      },
      subscription: subscription.status,
    }
  }

  async deliverDaemon(
    accessToken: string,
    { familyId, ticket }: DaemonReservation,
  ): Promise<DaemonDelivery> {
    const body = await this.daemonRequest(accessToken, DAEMON_HANDOFF, {
      familyId,
      ticket,
      action: 'deliver',
    })
    if (
      !body ||
      Object.keys(body).length !== 1 ||
      !isText(body.refresh_token) ||
      !/^ycr_[A-Za-z0-9_-]{43}$/.test(body.refresh_token)
    )
      throw this.unexpected(DAEMON_HANDOFF)
    return { refreshToken: body.refresh_token }
  }

  // Even a 204 does not say whether the reservation still existed.
  async discardDaemon(accessToken: string, { familyId, ticket }: DaemonReservation): Promise<void> {
    await this.daemonRequest(
      accessToken,
      DAEMON_HANDOFF,
      { familyId, ticket, action: 'discard' },
      204,
    )
  }

  private daemonRequest(accessToken: string, path: string, payload: object, status = 200) {
    return this.request(
      path,
      {
        method: 'POST',
        headers: { authorization: 'Bearer ' + accessToken, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      },
      TIMEOUT_MS,
      status,
    )
  }

  async supportsReportAssistant(accessToken: string): Promise<boolean> {
    if (this.base !== ACCOUNT_URL) return false
    try {
      const body = await this.request(
        '/api/v1/reports/capabilities',
        { method: 'GET', headers: { authorization: `Bearer ${accessToken}` }, cache: 'no-store' },
        5000,
        200,
      )
      return body?.assistantConsent === 'v1'
    } catch {
      return false
    }
  }

  /** Submits a problem report; the id it was given, such as KR-7F3K2Q. */
  async submitReport(
    accessToken: string,
    upload: ReportUpload,
    assistantConsent = false,
    submissionId?: string,
  ): Promise<string> {
    const form = new FormData()
    form.set('bundle', new Blob([upload.bundle], { type: 'application/zip' }), 'report.zip')
    form.set('description', upload.description)
    form.set('version', upload.version)
    form.set('platform', upload.platform)
    if (submissionId && this.base === ACCOUNT_URL) {
      form.set('submissionId', submissionId)
      if (assistantConsent === true) form.set('assistantConsent', 'v1')
    }
    const body = await this.request(
      '/api/v1/reports',
      { method: 'POST', headers: { authorization: `Bearer ${accessToken}` }, body: form },
      UPLOAD_TIMEOUT_MS,
    )
    const id = body?.id
    if (typeof id !== 'string' || !REPORT_ID.test(id)) throw this.unexpected('/api/v1/reports')
    return id
  }

  /** Reads beta verification gate status and the signed-in user's vote for `version`. */
  async betaStatus(accessToken: string, version: string): Promise<BetaVerificationStatus> {
    const path = `/api/v1/beta/status?version=${encodeURIComponent(version)}`
    const body = await this.request(path, {
      method: 'GET',
      headers: { authorization: `Bearer ${accessToken}` },
    })
    const parsed = betaStatusOf(body)
    if (!parsed) throw this.unexpected('/api/v1/beta/status')
    return parsed
  }

  /** Submits or updates the signed-in user's beta verification verdict and returns fresh status. */
  async betaVote(accessToken: string, input: BetaVoteInput): Promise<BetaVerificationStatus> {
    const payload: Record<string, unknown> = {
      version: input.version,
      verdict: input.verdict,
      os: input.os,
      arch: input.arch,
      activeMinutes: Math.max(0, Math.floor(input.activeMinutes)),
    }
    if (input.reason !== undefined) payload.reason = input.reason
    if (input.reportId !== undefined) payload.reportId = input.reportId
    const body = await this.request('/api/v1/beta/vote', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload),
    })
    const parsed = betaStatusOf(body)
    if (!parsed) throw this.unexpected('/api/v1/beta/vote')
    return parsed
  }

  /**
   * A relay token for the access token: only the relays take it, and it expires in hours, so the
   * relays never hold anything that can act on the account. Normalizes expiry to the local clock
   * via `expiresIn` or the HTTP `Date` response header so skewed system clocks do not loop.
   */
  async relayToken(
    accessToken: string,
    rd = false,
  ): Promise<{
    token: string
    expiresAt: number
    validUntil?: number
    relayGroups?: RelayGroup[]
    /** What each listed relay node gets instead, by region id. */
    nodeTokens?: NodeTokens
  }> {
    const path = rd ? '/api/v1/relay/token?rd=1' : '/api/v1/relay/token'
    const { body, response } = await this.requestWithResponse(path, {
      method: 'POST',
      headers: { authorization: `Bearer ${accessToken}` },
    })
    const token = body?.token
    const expiresAt = body?.expiresAt
    if (!isText(token) || token.length > MAX_RELAY_TOKEN || !isCount(expiresAt)) {
      throw this.unexpected('/api/v1/relay/token')
    }
    // The latest plausible service time gives the shortest remaining lifetime. A proxy
    // may have cached Date, so even that estimate cannot predate the token's issuance.
    const now = this.now()
    const date = Date.parse(response.headers.get('date') ?? '')
    const expiresIn = body?.expiresIn
    const hintedNow = Math.max(
      Number.isFinite(date) ? date : -Infinity,
      isFiniteNonNegative(expiresIn) ? expiresAt - Math.floor(expiresIn * 1000) : -Infinity,
    )
    const estimatedNow = Math.max(
      Number.isFinite(hintedNow) ? hintedNow : now,
      expiresAt - relayTokenLifetime(token),
    )
    const validUntil = rd ? undefined : relayValidity(body?.validUntil, expiresAt, estimatedNow)
    const serverNow =
      validUntil === undefined
        ? estimatedNow
        : Math.max(estimatedNow, expiresAt - relayTokenLifetime(token, expiresAt))
    const nodeTokens =
      body?.nodeTokens === undefined
        ? undefined
        : parseNodeTokens(body.nodeTokens, rd ? 'rd' : undefined, serverNow)
    // yuyu: Keep the signed expiry intact for Remote Desktop. Only ordinary relay selection
    // uses the local cutoff, calculated from the same response as the main token.
    for (const node of Object.values(nodeTokens ?? {})) {
      node.localExpiresAt =
        now +
        Math.min(
          node.expiresAt - serverNow,
          relayTokenLifetime(
            node.token,
            node.validUntil === undefined ? undefined : node.expiresAt,
          ),
        )
    }
    const relayGroups =
      parseAccountRelayGroups(body?.relayGroups) ??
      parseAccountRelayGroups(body?.relay_groups) ??
      relayTokenGroups(token) ??
      undefined
    return {
      token,
      expiresAt: now + (expiresAt - serverNow),
      ...(validUntil !== undefined ? { validUntil: now + (validUntil - serverNow) } : {}),
      ...(relayGroups ? { relayGroups } : {}),
      ...(nodeTokens ? { nodeTokens } : {}),
    }
  }

  private async token(fields: Record<string, string>, timeoutMs?: number): Promise<TokenSet> {
    const body = await this.form('/api/oauth/token', fields, timeoutMs)
    const { access_token, refresh_token, expires_in } = body
    if (!isText(access_token) || !isText(refresh_token) || typeof expires_in !== 'number') {
      throw this.unexpected('/api/oauth/token')
    }
    return {
      accessToken: access_token,
      refreshToken: refresh_token,
      accessExpiresAt: this.now() + Math.max(0, expires_in * 1000 - EXPIRY_MARGIN_MS),
    }
  }

  private async form(path: string, fields: Record<string, string>, timeoutMs?: number) {
    const body = await this.request(
      path,
      { method: 'POST', body: new URLSearchParams(fields) },
      timeoutMs,
    )
    if (!body) throw this.unexpected(path)
    return body
  }

  /** The answer's JSON, null for an empty one; any error the service gives as `AccountServiceError`. */
  private async request(
    path: string,
    init: RequestInit,
    timeoutMs = TIMEOUT_MS,
    expectedStatus?: number,
  ): Promise<Record<string, unknown> | null> {
    const { body } = await this.requestWithResponse(path, init, timeoutMs, expectedStatus)
    return body
  }

  private async requestWithResponse(
    path: string,
    init: RequestInit,
    timeoutMs = TIMEOUT_MS,
    expectedStatus?: number,
  ): Promise<{ body: Record<string, unknown> | null; response: Response }> {
    const relay = path === '/api/v1/relay/token' || path === '/api/v1/relay/token?rd=1'
    let response: Response
    try {
      const timeout = AbortSignal.timeout(timeoutMs)
      response = await this.fetch(`${this.base}${path}`, {
        ...init,
        headers: { accept: 'application/json', ...init.headers },
        redirect: 'error',
        signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
      })
    } catch (error) {
      if (relay) throw new AccountNetworkError('Could not reach the relay token service')
      throw new AccountNetworkError(`Could not reach ${this.base}: ${(error as Error).message}`)
    }
    let text: string
    try {
      text = await response.text()
    } catch (error) {
      if (relay) {
        if (!response.ok) {
          const retryAfter = parseRetryAfterSeconds(
            undefined,
            response.headers.get('retry-after'),
            true,
          )
          throw new AccountServiceError(
            'server_error',
            'Relay exchange failed',
            response.status,
            null,
            null,
            null,
            retryAfter,
          )
        }
        throw new AccountNetworkError('Could not read the relay token response')
      }
      if (path === '/api/v1/me' && response.status === 401) {
        throw new AccountServiceError('server_error', 'Account request refused', response.status)
      }
      // A truncated conflict or old endpoint is still a definite HTTP rejection.
      if (expectedStatus && !response.ok) {
        throw new AccountServiceError('server_error', 'Daemon request refused', response.status)
      }
      throw new AccountNetworkError(`Could not reach ${this.base}: ${(error as Error).message}`)
    }
    const body = parseJson(text)
    if (response.ok) {
      if ((expectedStatus !== undefined && response.status !== expectedStatus) || (text && !body))
        throw this.unexpected(path)
      return { body, response }
    }
    const retryAfter = parseRetryAfterSeconds(
      body?.retryAfter,
      response.headers.get('retry-after'),
      relay,
    )
    const code = body?.error
    if (relay) {
      // Never copy an echoed bearer from the service into an exception or a diagnostic.
      const safe = [
        'invalid_token',
        'invalid_grant',
        'account_disabled',
        'signed_out',
        'rate_limited',
      ]
      const reason = isText(code) && safe.includes(code) ? code : 'server_error'
      throw new AccountServiceError(reason, reason, response.status, null, null, null, retryAfter)
    }
    if (!isText(code)) {
      throw new AccountServiceError(
        'server_error',
        `${path} answered ${response.status}`,
        response.status,
        null,
        null,
        null,
        retryAfter,
      )
    }
    if (path === '/api/v1/reports' && code !== 'report_quota_exceeded') {
      const safeCode = reportErrorCode(code)
      throw new AccountServiceError(safeCode, safeCode, response.status)
    }
    // For report quotas only message is localized. error_description just spells out the code.
    const description = code === 'report_quota_exceeded' ? undefined : body?.error_description
    const message = description ?? body?.message
    const deviceLimit =
      isCount(body?.devices) && isCount(body?.maxDevices)
        ? { devices: body.devices, maxDevices: body.maxDevices }
        : null
    throw new AccountServiceError(
      code,
      typeof message === 'string' ? message : code,
      response.status,
      isText(body?.reason) ? body.reason : null,
      typeof body?.interval === 'number' ? body.interval : null,
      deviceLimit,
      retryAfter,
    )
  }

  private unexpected(path: string): AccountServiceError {
    return new AccountServiceError(
      'server_error',
      `${path} gave an answer ${PRODUCT_NAME} cannot read`,
      200,
    )
  }
}

function reportErrorCode(code: string): string {
  return /^[a-z_]{1,48}$/.test(code) ? code : 'server_error'
}

/** Service messages may include text from the report. */
export function reportFailureLog(error: unknown): string {
  const detail =
    error instanceof AccountServiceError
      ? `${reportErrorCode(error.code)} (${error.status})`
      : error instanceof AccountNetworkError
        ? 'network'
        : 'failed'
  return `Could not submit a problem report: ${detail}`
}

/** A timeout, a gateway error or an unreadable success can hide a completed upload. */
export function isReportRefused(error: unknown): boolean {
  return (
    error instanceof AccountServiceError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408
  )
}

/** Only a refused access token warrants another upload with a fresh token. */
export function isReportTokenRefused(error: unknown): boolean {
  return (
    error instanceof AccountServiceError &&
    (error.code === 'unauthorized' || error.code === 'invalid_token')
  )
}

/** Why a report was not submitted, as the dialog and `kettu report` say it. */
export function submitFailure(error: unknown): ReportSubmitError {
  if (error instanceof AccountNetworkError) return reportSubmitError('network')
  if (!(error instanceof AccountServiceError)) return reportSubmitError('failed')
  switch (error.code) {
    case 'report_quota_exceeded':
      return reportSubmitError(error.code, error.message)
    case 'report_too_large':
      return reportSubmitError('too_large')
    case 'rate_limited':
      return reportSubmitError('rate_limited')
    case 'unauthorized':
    case 'invalid_token':
    case 'invalid_grant':
    case 'account_disabled':
      return reportSubmitError('unauthorized')
    default:
      return reportSubmitError('failed')
  }
}

/** Why the service signed this client out, from the `reason` of its `invalid_grant`. */
export function signedOutReason(reason: string | null): SignedOutReason {
  switch (reason) {
    case 'signed_out_from_account_page':
      return 'account-page'
    case 'signed_out_by_admin':
      return 'admin'
    case 'account_disabled':
      return 'disabled'
    case 'refresh_token_reused':
    case 'authorization_code_reused':
      return 'reused'
    case 'expired':
      return 'expired'
    default:
      return 'invalid'
  }
}

/** The service's answer when the account's plan allows no more signed-in clients. */
export const DEVICE_LIMIT = 'device_limit'

/**
 * Whether the answer to a sign-in names `server`, the address the sign-in began at, as the one it
 * comes from (RFC 9207), another one, or none. A server writes its address in one way, which is
 * how the app keeps it, so anything but the same text is another one. So are two of them.
 */
export function answeredBy(answer: URLSearchParams, server: string): 'server' | 'another' | 'none' {
  const named = answer.getAll('iss')
  if (named.length === 0) return 'none'
  return named.length === 1 && named[0] === server ? 'server' : 'another'
}

/** Why a sign-in did not finish, from the error the service or the network gave. */
export function signInFailure(error: unknown): SignInFailure {
  if (error instanceof AccountNetworkError) return 'network'
  if (error instanceof AccountServiceError) {
    if (error.code === DEVICE_LIMIT) return 'device-limit'
    return error.code === 'account_disabled' || error.reason === 'account_disabled'
      ? 'disabled'
      : 'service'
  }
  return 'local'
}

/**
 * True when a token refresh failed for a transient transport or server reason (timeout, abort,
 * DNS/proxy drop, HTTP 408, or HTTP 5xx). Saved credentials must never be cleared on these errors.
 */
export function isTransientRefreshError(error: unknown): boolean {
  if (error instanceof AccountNetworkError) return true
  if (error instanceof AccountServiceError) {
    return error.status >= 500 || error.status === 408
  }
  return false
}

/**
 * True only when the account service explicitly rejected the sign-in with a 4xx revocation
 * (`invalid_grant` or `account_disabled`). Never true for timeouts, network drops, or 5xx errors.
 */
export function isRevokedRefreshError(error: unknown): error is AccountServiceError {
  if (!(error instanceof AccountServiceError)) return false
  if (error.status < 400 || error.status >= 500 || error.status === 408 || error.status === 429)
    return false
  return error.code === 'invalid_grant' || error.code === 'account_disabled'
}

/** Why the service ended the sign-in, from the refusal `isRevokedRefreshError` tells. */
export function revokedReason(error: AccountServiceError): SignedOutReason {
  return error.code === 'account_disabled' ? 'disabled' : signedOutReason(error.reason)
}

export interface RefreshRetryOptions {
  delaysMs?: readonly number[]
  windowMs?: number
  now?: () => number
  signal?: AbortSignal
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}

function waitForRetry(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new Error('Aborted'))
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new Error('Aborted'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    ;(timer as { unref?: () => void }).unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Retries a refresh request on transient network/timeout/5xx failures using short bounded backoff
 * that stays strictly within the server's grace window. Non-transient errors (such as explicit
 * `invalid_grant`) propagate immediately without retrying.
 */
export async function retryRefresh<T>(
  attempt: () => Promise<T>,
  options: RefreshRetryOptions = {},
): Promise<T> {
  const delays = options.delaysMs ?? REFRESH_RETRY_DELAYS_MS
  const windowMs = options.windowMs ?? REFRESH_RETRY_WINDOW_MS
  const now = options.now ?? Date.now
  const sleep = options.sleep ?? waitForRetry
  const signal = options.signal
  const startedAt = now()
  for (let retry = 0; ; retry++) {
    try {
      return await attempt()
    } catch (error) {
      if (!isTransientRefreshError(error) || retry >= delays.length) throw error
      if (signal?.aborted) throw error
      const delay = delays[retry]!
      const elapsedBeforeSleep = now() - startedAt
      if (elapsedBeforeSleep < 0 || elapsedBeforeSleep + delay >= windowMs) throw error
      try {
        await sleep(delay, signal)
      } catch {
        throw error
      }
      if (signal?.aborted) throw error
      // Re-check elapsed wall-clock time after waking from sleep: if the machine suspended during
      // backoff, the server grace window may have lapsed and retrying the old token would trigger
      // reuse protection.
      const elapsedAfterSleep = now() - startedAt
      if (elapsedAfterSleep < 0 || elapsedAfterSleep >= windowMs) throw error
    }
  }
}
