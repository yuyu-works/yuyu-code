// Built-in balance readers for official vendors, common open-source gateways (Sub2API, New-API / One-API),
// and user-configured JSON endpoints. Local loopback gateways and providers without a balance spec return null.

import {
  deriveBalanceEndpointUrl,
  deriveProviderOriginBase,
  NO_BALANCE_ENDPOINT_ERROR,
  parseBalanceJsonPath,
  type ModelProvider,
  type ProviderAuthKind,
  type ProviderBalance,
  type ProviderBalancePart,
  type ProviderBalanceSpec,
  type ProviderEndpoints,
} from '@shared/providers'
import { hostFetch } from '../network'
import type { Fetch } from '../proxy-fetch'
import { readLimited } from '../registry'
import { providerErrorRedactor } from './headers'
import { readProviderEndpoint } from './read-endpoint'

const BALANCE_TIMEOUT_MS = 10_000
const AUTO_DETECT_TIMEOUT_MS = 5_000
const MAX_BALANCE_BYTES = 128 * 1024
const NEW_API_DEFAULT_QUOTA_PER_UNIT = 500_000
// One-API / New-API report exactly this as an unlimited token's hard_limit_usd, while a token's
// quota in raw units, when the gateway does not convert it to currency, can be larger yet finite.
const NEW_API_UNLIMITED_HARD_LIMIT = 100_000_000
// Amounts are kept to four decimals, so two closer than this are the same amount.
const SAME_AMOUNT = 0.0001
const CURRENCY_CODE_RE = /^[A-Z]{3,8}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

function roundAmount(value: number): number {
  return Number(value.toFixed(4))
}

function normalizeCurrency(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback
  const trimmed = raw.trim()
  if (!trimmed) return fallback
  if (trimmed === '$') return 'USD'
  if (trimmed === '¥' || trimmed === '￥') return 'CNY'
  if (trimmed === '€') return 'EUR'
  if (trimmed === '£') return 'GBP'
  const upper = trimmed.toUpperCase()
  if (upper === 'RMB') return 'CNY'
  return CURRENCY_CODE_RE.test(upper) ? upper : fallback
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
  const target = name.toLowerCase()
  return Object.keys(headers).some((key) => key.toLowerCase() === target)
}

function buildBalanceHeaders(
  extraHeaders: Record<string, string> | undefined,
  authKind: ProviderAuthKind,
  apiKey: string | null,
): Record<string, string> {
  const headers: Record<string, string> = { ...(extraHeaders ?? {}) }
  if (!hasHeader(headers, 'accept')) {
    headers['Accept'] = 'application/json'
  }
  if (apiKey) {
    if (authKind === 'x-api-key') {
      if (!hasHeader(headers, 'x-api-key')) headers['x-api-key'] = apiKey
    } else if (authKind === 'bearer') {
      if (!hasHeader(headers, 'authorization')) headers['Authorization'] = `Bearer ${apiKey}`
    }
  }
  return headers
}

type JsonFetchResult = { ok: true; body: unknown } | { ok: false; status?: number; error: string }

async function fetchBalanceJson(
  url: string,
  headers: Record<string, string>,
  fetchFn: Fetch,
  timeout: number | AbortSignal,
): Promise<JsonFetchResult> {
  const response = await readProviderEndpoint(
    fetchFn,
    url,
    headers,
    typeof timeout === 'number' ? AbortSignal.timeout(timeout) : timeout,
  )
  if (!response.ok) {
    void response.body?.cancel()
    return {
      ok: false,
      status: response.status,
      error:
        response.status >= 300 && response.status < 400
          ? 'Blocked redirect from the balance endpoint.'
          : `Balance request failed (HTTP ${response.status}).`,
    }
  }
  const text = await readLimited(response, MAX_BALANCE_BYTES)
  if (text === null) {
    return { ok: false, error: 'Balance response was too large.' }
  }
  try {
    return { ok: true, body: JSON.parse(text) as unknown }
  } catch {
    return { ok: false, error: 'Balance response format was not recognized.' }
  }
}

function parseDeepSeekBalance(body: unknown, now: number): ProviderBalance | null {
  if (!isRecord(body) || !Array.isArray(body.balance_infos) || body.balance_infos.length === 0) {
    return null
  }
  const preferred =
    body.balance_infos.find((item) => isRecord(item) && item.currency === 'CNY') ??
    body.balance_infos[0]
  if (!isRecord(preferred)) return null
  const currency = typeof preferred.currency === 'string' ? preferred.currency : 'CNY'
  const total = toNumber(preferred.total_balance)
  const toppedUp = toNumber(preferred.topped_up_balance)
  const granted = toNumber(preferred.granted_balance)
  const parts: ProviderBalancePart[] = []
  if (toppedUp !== null) parts.push({ kind: 'topped_up', amount: toppedUp, currency })
  if (granted !== null) parts.push({ kind: 'granted', amount: granted, currency })
  return {
    total,
    currency,
    scope: 'account',
    ...(parts.length > 0 ? { parts } : {}),
    fetchedAt: now,
    error: null,
  }
}

function parseOpenRouterBalance(body: unknown, now: number): ProviderBalance | null {
  if (!isRecord(body) || !isRecord(body.data)) return null
  const totalCredits = toNumber(body.data.total_credits)
  const totalUsage = toNumber(body.data.total_usage)
  if (totalCredits === null || totalUsage === null) return null
  const remaining = Math.max(0, roundAmount(totalCredits - totalUsage))
  return {
    total: remaining,
    currency: 'USD',
    scope: 'account',
    parts: [{ kind: 'remaining', amount: remaining, currency: 'USD' }],
    fetchedAt: now,
    error: null,
  }
}

function parseSiliconFlowBalance(body: unknown, now: number): ProviderBalance | null {
  if (!isRecord(body) || !isRecord(body.data)) return null
  const total = toNumber(body.data.totalBalance) ?? toNumber(body.data.balance)
  const charge = toNumber(body.data.chargeBalance)
  const grant = toNumber(body.data.balance)
  const parts: ProviderBalancePart[] = []
  if (charge !== null) parts.push({ kind: 'topped_up', amount: charge, currency: 'CNY' })
  if (grant !== null && total !== null && charge !== null) {
    parts.push({ kind: 'granted', amount: grant, currency: 'CNY' })
  }
  return {
    total,
    currency: 'CNY',
    scope: 'account',
    ...(parts.length > 0 ? { parts } : {}),
    fetchedAt: now,
    error: null,
  }
}

function parseMoonshotBalance(body: unknown, now: number): ProviderBalance | null {
  if (!isRecord(body) || !isRecord(body.data)) return null
  const total = toNumber(body.data.available_balance)
  const cash = toNumber(body.data.cash_balance)
  const voucher = toNumber(body.data.voucher_balance)
  const parts: ProviderBalancePart[] = []
  if (cash !== null) parts.push({ kind: 'topped_up', amount: cash, currency: 'CNY' })
  if (voucher !== null) parts.push({ kind: 'granted', amount: voucher, currency: 'CNY' })
  return {
    total,
    currency: 'CNY',
    scope: 'account',
    ...(parts.length > 0 ? { parts } : {}),
    fetchedAt: now,
    error: null,
  }
}

/**
 * An API key's quota: what is left and, when the gateway names it, the cap it is left of, both in
 * currency units once divided.
 */
function keyQuota(
  remaining: number,
  cap: number | null,
  currency: string,
  now: number,
  divisor = 1,
): ProviderBalance {
  const total = roundAmount(remaining / divisor)
  const limit = cap === null ? null : roundAmount(cap / divisor)
  return {
    total,
    // A cap below what is left would read as more than all of it used.
    ...(limit !== null && limit > 0 && limit >= total ? { limit } : {}),
    currency,
    scope: 'key',
    parts: [{ kind: 'remaining', amount: total, currency }],
    fetchedAt: now,
    error: null,
  }
}

interface QuotaLeft {
  remaining: number
  cap: number | null
}

/** What a quota record leaves, with its cap only when that record names one. */
function windowRemaining(value: unknown): QuotaLeft | null {
  if (!isRecord(value)) return null
  const cap = toNumber(value.limit) ?? toNumber(value.total)
  const direct = toNumber(value.remaining)
  if (direct !== null) return { remaining: direct, cap }
  const used = toNumber(value.used)
  if (cap !== null && used !== null) return { remaining: Math.max(0, roundAmount(cap - used)), cap }
  return null
}

/** A field read on its own: a balance, or what is left with no record of its cap beside it. */
function leftOf(value: unknown, cap: unknown = null): QuotaLeft | null {
  const remaining = toNumber(value)
  return remaining === null ? null : { remaining, cap: toNumber(cap) }
}

const SUBSCRIPTION_WINDOWS = ['daily', 'weekly', 'monthly'] as const

/** What each limit of a Sub2API subscription leaves of its cap; a limit of 0 or none is unset. */
function subscriptionWindows(value: unknown): QuotaLeft[] {
  if (!isRecord(value)) return []
  return SUBSCRIPTION_WINDOWS.flatMap((window) => {
    const cap = toNumber(value[`${window}_limit_usd`])
    const used = toNumber(value[`${window}_usage_usd`])
    if (cap === null || cap <= 0 || used === null) return []
    return [{ remaining: Math.max(0, roundAmount(cap - used)), cap }]
  })
}

/** What each rate limit of a Sub2API key leaves of its cap. */
function rateLimitWindows(value: unknown): QuotaLeft[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    const left = windowRemaining(entry)
    return left !== null && left.cap !== null ? [left] : []
  })
}

function tightest(windows: readonly QuotaLeft[]): QuotaLeft | null {
  let least: QuotaLeft | null = null
  for (const window of windows) {
    if (least === null || window.remaining < least.remaining) least = window
  }
  return least
}

/**
 * What is left with the cap of the limit that leaves the same: Sub2API repeats at its top level
 * what the tightest of a key's limits leaves, without that limit's cap.
 */
function withCapOf(left: QuotaLeft | null, limits: readonly QuotaLeft[]): QuotaLeft | null {
  if (left === null || left.cap !== null) return left
  const same = limits.find((limit) => Math.abs(limit.remaining - left.remaining) < SAME_AMOUNT)
  return same ? { remaining: left.remaining, cap: same.cap } : left
}

function parseSub2ApiBalance(
  body: unknown,
  spec: ProviderBalanceSpec,
  fallbackCurrency: string,
  now: number,
): ProviderBalance | null {
  if (!isRecord(body)) return null
  const data = isRecord(body.data) ? body.data : null
  const root = body
  const quota = isRecord(root.quota) ? root.quota : isRecord(data?.quota) ? data.quota : null
  const subscription = isRecord(root.subscription)
    ? root.subscription
    : isRecord(data?.subscription)
      ? data.subscription
      : null
  const windows = isRecord(root.windows)
    ? root.windows
    : isRecord(data?.windows)
      ? data.windows
      : null

  const payloadCurrency = normalizeCurrency(
    root.unit ?? quota?.unit ?? subscription?.unit ?? root.currency ?? data?.unit ?? data?.currency,
    fallbackCurrency,
  )
  const currency = spec.currency
    ? normalizeCurrency(spec.currency, payloadCurrency)
    : payloadCurrency

  if (
    root.unlimited === true ||
    root.unlimited_quota === true ||
    data?.unlimited === true ||
    data?.unlimited_quota === true ||
    quota?.unlimited === true
  ) {
    return {
      total: null,
      currency,
      unlimited: true,
      scope: 'key',
      fetchedAt: now,
      error: null,
    }
  }

  const reported = toNumber(root.remaining) ?? toNumber(data?.remaining)
  // A subscription that sets none of its limits reports -1 left.
  if (subscription && reported === -1) {
    return {
      total: null,
      currency,
      unlimited: true,
      scope: 'key',
      fetchedAt: now,
      error: null,
    }
  }

  const divisor =
    spec.scale !== undefined && Number.isFinite(spec.scale) && spec.scale > 0 ? spec.scale : 1
  const rateLimits = rateLimitWindows(root.rate_limits ?? data?.rate_limits)
  // A key without limits of its own spends the account's wallet, which the gateway reports as its
  // balance.
  const wallet = toNumber(root.balance) ?? toNumber(data?.balance)
  if (wallet !== null && !quota && !subscription && !windows && rateLimits.length === 0) {
    return {
      total: roundAmount((reported ?? wallet) / divisor),
      currency,
      scope: 'account',
      fetchedAt: now,
      error: null,
    }
  }

  const limits = [
    windowRemaining(quota),
    ...subscriptionWindows(subscription),
    ...rateLimits,
  ].filter((limit): limit is QuotaLeft => limit !== null && limit.cap !== null)
  // A record's own cap goes with the amount read from it: another record's may be another window's,
  // and a balance has none.
  const left = withCapOf(
    leftOf(root.remaining, root.limit) ??
      (toNumber(quota?.remaining) !== null ? windowRemaining(quota) : null) ??
      leftOf(root.balance) ??
      (toNumber(subscription?.remaining) !== null ? windowRemaining(subscription) : null) ??
      leftOf(data?.remaining, data?.limit) ??
      leftOf(data?.balance) ??
      windowRemaining(quota) ??
      windowRemaining(subscription) ??
      (windows
        ? (windowRemaining(windows.daily) ??
          windowRemaining(windows.weekly) ??
          windowRemaining(windows.monthly))
        : null) ??
      // A key with only rate limits reports no amount of its own.
      tightest(rateLimits),
    limits,
  )
  if (left === null) return null
  return keyQuota(left.remaining, left.cap, currency, now, divisor)
}

function parseNewApiTokenUsage(
  body: unknown,
  spec: ProviderBalanceSpec,
  currency: string,
  now: number,
): ProviderBalance | null {
  if (!isRecord(body)) return null
  if (body.code === false || body.success === false) return null
  const d = isRecord(body.data) ? body.data : body
  const divisor =
    spec.scale !== undefined && Number.isFinite(spec.scale) && spec.scale > 0
      ? spec.scale
      : NEW_API_DEFAULT_QUOTA_PER_UNIT
  if (d.unlimited_quota === true) {
    const quota = isRecord(d.user_quota) ? toNumber(d.user_quota.total_available) : null
    const tokenUrl = !spec.url || /\/api\/usage\/token\/?$/.test(new URL(spec.url).pathname)
    if (tokenUrl && quota !== null) {
      return {
        total: roundAmount(Math.max(0, quota) / divisor),
        currency,
        scope: 'account',
        fetchedAt: now,
        error: null,
      }
    }
    return {
      total: null,
      currency,
      unlimited: true,
      scope: 'key',
      fetchedAt: now,
      error: null,
    }
  }
  // New-API grants a token what it has left plus what it used.
  const granted = toNumber(d.total_granted)
  const available = toNumber(d.total_available)
  if (available !== null) return keyQuota(available, granted, currency, now, divisor)
  const used = toNumber(d.total_used)
  if (granted === null || used === null) return null
  return keyQuota(Math.max(0, granted - used), granted, currency, now, divisor)
}

function parseOpenAiBillingSubscription(
  body: unknown,
): { unlimited: true } | { unlimited: false; hardLimit: number; hasPaymentMethod: boolean } | null {
  if (!isRecord(body)) return null
  const hardLimit =
    toNumber(body.hard_limit_usd) ??
    toNumber(body.system_hard_limit_usd) ??
    toNumber(body.soft_limit_usd)
  if (hardLimit === null) return null
  if (hardLimit === NEW_API_UNLIMITED_HARD_LIMIT) {
    return { unlimited: true }
  }
  return { unlimited: false, hardLimit, hasPaymentMethod: body.has_payment_method === true }
}

function formatIsoDateUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

function billingUsageUrlFromSubscription(
  subscriptionUrl: string,
  now: number,
  hasPaymentMethod: boolean,
): string | null {
  try {
    const parsed = new URL(subscriptionUrl)
    if (!/\/subscription\/?$/i.test(parsed.pathname)) return null
    parsed.pathname = parsed.pathname.replace(/\/subscription\/?$/i, '/usage')
    // The limit is set against the usage New-API would ask for: the month to date with a payment
    // method, else the 100 days OpenAI's billing allows. One-API/New-API ignore the dates.
    const end = formatIsoDateUtc(hasPaymentMethod ? now : now + 24 * 60 * 60 * 1000)
    const start = hasPaymentMethod
      ? `${end.slice(0, 7)}-01`
      : formatIsoDateUtc(now - 99 * 24 * 60 * 60 * 1000)
    parsed.searchParams.set('start_date', start)
    parsed.searchParams.set('end_date', end)
    return parsed.toString()
  } catch {
    return null
  }
}

async function fetchOpenAiBillingBalance(
  subscriptionUrl: string,
  currency: string,
  headers: Record<string, string>,
  fetchFn: Fetch,
  now: number,
  timeoutMs: number,
  subscriptionSignal: AbortSignal,
): Promise<{ ok: true; balance: ProviderBalance } | { ok: false; error: string }> {
  const subRes = await fetchBalanceJson(subscriptionUrl, headers, fetchFn, subscriptionSignal)
  if (!subRes.ok) return { ok: false, error: subRes.error }
  const sub = parseOpenAiBillingSubscription(subRes.body)
  if (!sub) return { ok: false, error: 'Balance response format was not recognized.' }
  if (sub.unlimited) {
    return {
      ok: true,
      balance: {
        total: null,
        currency,
        unlimited: true,
        scope: 'key',
        fetchedAt: now,
        error: null,
      },
    }
  }
  const usageUrl = billingUsageUrlFromSubscription(subscriptionUrl, now, sub.hasPaymentMethod)
  if (!usageUrl) return { ok: false, error: 'Balance response format was not recognized.' }
  const usageRes = await fetchBalanceJson(usageUrl, headers, fetchFn, timeoutMs)
  if (!usageRes.ok) return { ok: false, error: usageRes.error }
  const totalUsageCents = isRecord(usageRes.body) ? toNumber(usageRes.body.total_usage) : null
  if (totalUsageCents === null) {
    return { ok: false, error: 'Balance response format was not recognized.' }
  }
  const remaining = Math.max(0, roundAmount(sub.hardLimit - totalUsageCents / 100))
  return { ok: true, balance: keyQuota(remaining, sub.hardLimit, currency, now) }
}

async function readNewApiBalance(
  spec: ProviderBalanceSpec,
  endpoints: ProviderEndpoints,
  currency: string,
  headers: Record<string, string>,
  apiKey: string | null,
  fetchFn: Fetch,
  now: number,
  timeoutMs = BALANCE_TIMEOUT_MS,
): Promise<ProviderBalance> {
  // New-API / One-API billing and token usage middleware require Bearer auth even when Anthropic uses x-api-key.
  const effectiveHeaders =
    apiKey && !hasHeader(headers, 'authorization')
      ? { ...headers, Authorization: `Bearer ${apiKey}` }
      : headers

  if (spec.url) {
    const res = await fetchBalanceJson(spec.url, effectiveHeaders, fetchFn, timeoutMs)
    if (!res.ok) {
      return { total: null, currency, fetchedAt: now, error: res.error }
    }
    const tokenParsed = parseNewApiTokenUsage(res.body, spec, currency, now)
    if (tokenParsed) return tokenParsed

    const sub = parseOpenAiBillingSubscription(res.body)
    if (sub) {
      if (sub.unlimited) {
        return { total: null, currency, unlimited: true, scope: 'key', fetchedAt: now, error: null }
      }
      const usageUrl = billingUsageUrlFromSubscription(spec.url, now, sub.hasPaymentMethod)
      if (usageUrl) {
        const usageRes = await fetchBalanceJson(usageUrl, effectiveHeaders, fetchFn, timeoutMs)
        if (!usageRes.ok) {
          return { total: null, currency, fetchedAt: now, error: usageRes.error }
        }
        const totalUsageCents = isRecord(usageRes.body) ? toNumber(usageRes.body.total_usage) : null
        if (totalUsageCents !== null) {
          const remaining = Math.max(0, roundAmount(sub.hardLimit - totalUsageCents / 100))
          return keyQuota(remaining, sub.hardLimit, currency, now)
        }
      }
    }
    return {
      total: null,
      currency,
      fetchedAt: now,
      error: 'Balance response format was not recognized.',
    }
  }

  const base = deriveProviderOriginBase(endpoints)
  if (!base) {
    return {
      total: null,
      currency,
      fetchedAt: now,
      error: 'Balance endpoint URL could not be derived.',
    }
  }

  // An optional account lookup must fit within the subscription request's deadline.
  const signal = AbortSignal.timeout(timeoutMs)
  const billing = await fetchOpenAiBillingBalance(
    `${base}/v1/dashboard/billing/subscription`,
    currency,
    effectiveHeaders,
    fetchFn,
    now,
    timeoutMs,
    signal,
  )
  if (billing.ok && !billing.balance.unlimited) return billing.balance

  let tokenRes: JsonFetchResult
  try {
    tokenRes = await fetchBalanceJson(
      `${base}/api/usage/token`,
      effectiveHeaders,
      fetchFn,
      billing.ok ? signal : timeoutMs,
    )
  } catch (error) {
    if (billing.ok) return billing.balance
    throw error
  }
  if (tokenRes.ok) {
    const parsed = parseNewApiTokenUsage(tokenRes.body, spec, currency, now)
    if (parsed && (!billing.ok || parsed.scope === 'account')) return parsed
  }
  if (billing.ok) return billing.balance

  // One endpoint being absent says nothing of the other: an endpoint that could not be asked wins.
  const tokenError = tokenRes.ok ? 'Balance response format was not recognized.' : tokenRes.error
  return {
    total: null,
    currency,
    fetchedAt: now,
    error: [billing.error, tokenError].find(failedInTransit) ?? billing.error,
  }
}

function readJsonPathValue(root: unknown, segments: readonly string[]): unknown {
  let cursor: unknown = root
  for (const segment of segments) {
    if (Array.isArray(cursor) && /^\d+$/.test(segment)) {
      const idx = Number(segment)
      if (!Number.isSafeInteger(idx) || idx < 0 || idx >= cursor.length) return undefined
      cursor = cursor[idx]
    } else if (isRecord(cursor) && Object.hasOwn(cursor, segment)) {
      cursor = cursor[segment]
    } else {
      return undefined
    }
  }
  return cursor
}

function parseCustomJsonBalance(
  body: unknown,
  spec: ProviderBalanceSpec,
  currency: string,
  now: number,
): ProviderBalance | null {
  const segments = spec.jsonPath ? parseBalanceJsonPath(spec.jsonPath) : null
  if (!segments) return null
  const value = readJsonPathValue(body, segments)
  const raw = toNumber(value)
  if (raw === null) return null
  const divisor =
    spec.scale !== undefined && Number.isFinite(spec.scale) && spec.scale > 0 ? spec.scale : 1
  const total = roundAmount(raw / divisor)
  return {
    total,
    currency,
    parts: [{ kind: 'remaining', amount: total, currency }],
    fetchedAt: now,
    error: null,
  }
}

interface ReaderDef {
  defaultUrl?: string
  defaultCurrency: string
  parse(
    body: unknown,
    spec: ProviderBalanceSpec,
    currency: string,
    now: number,
  ): ProviderBalance | null
}

const SINGLE_REQUEST_READERS: Readonly<Record<string, ReaderDef>> = {
  deepseek: {
    defaultUrl: 'https://api.deepseek.com/user/balance',
    defaultCurrency: 'CNY',
    parse: (body, _spec, _currency, now) => parseDeepSeekBalance(body, now),
  },
  openrouter: {
    defaultUrl: 'https://openrouter.ai/api/v1/credits',
    defaultCurrency: 'USD',
    parse: (body, _spec, _currency, now) => parseOpenRouterBalance(body, now),
  },
  siliconflow: {
    defaultUrl: 'https://api.siliconflow.cn/v1/user/info',
    defaultCurrency: 'CNY',
    parse: (body, _spec, _currency, now) => parseSiliconFlowBalance(body, now),
  },
  moonshot: {
    defaultUrl: 'https://api.moonshot.cn/v1/users/me/balance',
    defaultCurrency: 'CNY',
    parse: (body, _spec, _currency, now) => parseMoonshotBalance(body, now),
  },
  sub2api: {
    defaultCurrency: 'USD',
    parse: parseSub2ApiBalance,
  },
  custom: {
    defaultCurrency: 'USD',
    parse: parseCustomJsonBalance,
  },
}

/** yuyu: The vendor's address a reader asks when the spec names none. */
export function readerBalanceUrl(reader: string): string | undefined {
  return SINGLE_REQUEST_READERS[reader]?.defaultUrl
}

export function hasBalanceReader(spec: ProviderBalanceSpec | null | undefined): boolean {
  if (!spec) return false
  if (spec.reader === 'auto' || spec.reader === 'new-api') return true
  if (spec.reader === 'custom') {
    return Boolean(spec.url && spec.jsonPath && parseBalanceJsonPath(spec.jsonPath))
  }
  return Object.hasOwn(SINGLE_REQUEST_READERS, spec.reader)
}

function isUsableBalance(balance: ProviderBalance | null): balance is ProviderBalance {
  return Boolean(balance && !balance.error && (balance.total !== null || balance.unlimited))
}

const AUTO_DETECT_CANDIDATES = ['sub2api', 'new-api'] as const

const HTTP_STATUS_RE = /\(HTTP (\d{3})\)/
// What a provider answers when it has no such endpoint, or none that reads as a balance.
const NOT_A_BALANCE_ENDPOINT = new Set([
  'Balance response format was not recognized.',
  'Balance response was too large.',
  'Balance endpoint URL could not be derived.',
])

/**
 * Whether a candidate's read failed before the provider could answer for its endpoint: a server
 * error, a timeout, too many requests or no connection says nothing about whether it has one.
 */
function failedInTransit(error: string | null | undefined): boolean {
  if (!error) return false
  const status = HTTP_STATUS_RE.exec(error)?.[1]
  if (status !== undefined) {
    const code = Number(status)
    return code >= 500 || code === 408 || code === 429
  }
  return !NOT_A_BALANCE_ENDPOINT.has(error)
}

/**
 * What detection found: a reader and its balance, or, when none could be asked, why. Null means the
 * provider answered without a balance endpoint, or cannot be asked at all.
 */
export type BalanceDetection =
  { spec: ProviderBalanceSpec; balance: ProviderBalance } | { spec: null; error: string }

/**
 * Probes common open-source gateway balance endpoints (Sub2API and New-API / One-API) in parallel
 * and returns the first matching reader and parsed balance.
 */
export async function detectProviderBalance(
  provider: Pick<ModelProvider, 'isLocal' | 'currency' | 'headers'> &
    Partial<Pick<ModelProvider, 'endpoints' | 'authKind' | 'balanceSpec'>>,
  apiKey: string | null,
  fetchFn: Fetch = hostFetch,
  now = Date.now(),
): Promise<BalanceDetection | null> {
  if (provider.isLocal) return null
  const authKind: ProviderAuthKind = provider.authKind ?? 'bearer'
  if (authKind !== 'none' && !apiKey) return null
  const endpoints = provider.endpoints ?? {}
  if (!deriveProviderOriginBase(endpoints)) return null

  const overrideCurrency = provider.balanceSpec?.currency
  const attempts = await Promise.all(
    AUTO_DETECT_CANDIDATES.map(async (reader) => {
      const candidateSpec: ProviderBalanceSpec = {
        reader,
        ...(overrideCurrency ? { currency: overrideCurrency } : {}),
      }
      const balance = await readProviderBalanceWithTimeout(
        { ...provider, balanceSpec: candidateSpec },
        apiKey,
        fetchFn,
        now,
        AUTO_DETECT_TIMEOUT_MS,
      )
      return { spec: candidateSpec, balance }
    }),
  )

  for (const attempt of attempts) {
    if (isUsableBalance(attempt.balance)) {
      return { spec: attempt.spec, balance: attempt.balance }
    }
  }
  const error = attempts.map((attempt) => attempt.balance?.error).find(failedInTransit)
  return error ? { spec: null, error } : null
}

async function readProviderBalanceWithTimeout(
  provider: Pick<ModelProvider, 'isLocal' | 'balanceSpec' | 'currency' | 'headers'> &
    Partial<Pick<ModelProvider, 'endpoints' | 'authKind'>>,
  apiKey: string | null,
  fetchFn: Fetch,
  now: number,
  timeoutMs: number,
): Promise<ProviderBalance | null> {
  const spec = provider.balanceSpec
  if (provider.isLocal || !spec) return null
  if (!hasBalanceReader(spec)) return null

  const authKind: ProviderAuthKind = provider.authKind ?? 'bearer'
  if (authKind !== 'none' && !apiKey) return null

  if (spec.reader === 'auto') {
    const detected = await detectProviderBalance(provider, apiKey, fetchFn, now)
    if (detected !== null && detected.spec !== null) return detected.balance
    const currency = normalizeCurrency(spec.currency ?? provider.currency, 'USD')
    return {
      total: null,
      currency,
      fetchedAt: now,
      error: detected?.error ?? NO_BALANCE_ENDPOINT_ERROR,
    }
  }

  const headers = buildBalanceHeaders(provider.headers, authKind, apiKey)
  const redact = providerErrorRedactor(apiKey, provider, true)
  const endpoints = provider.endpoints ?? {}

  if (spec.reader === 'new-api') {
    const currency = normalizeCurrency(spec.currency ?? provider.currency, 'USD')
    try {
      return await readNewApiBalance(
        spec,
        endpoints,
        currency,
        headers,
        apiKey,
        fetchFn,
        now,
        timeoutMs,
      )
    } catch (error) {
      return {
        total: null,
        currency,
        fetchedAt: now,
        error: redact((error as Error).message).slice(0, 300),
      }
    }
  }

  const def = SINGLE_REQUEST_READERS[spec.reader]
  if (!def) return null

  const currency = normalizeCurrency(spec.currency ?? provider.currency, def.defaultCurrency)
  const url = spec.url ?? def.defaultUrl ?? deriveBalanceEndpointUrl(spec.reader, endpoints)
  if (!url) {
    return {
      total: null,
      currency,
      fetchedAt: now,
      error: 'Balance endpoint URL could not be derived.',
    }
  }

  try {
    const res = await fetchBalanceJson(url, headers, fetchFn, timeoutMs)
    if (!res.ok) {
      return { total: null, currency, fetchedAt: now, error: res.error }
    }
    const parsed = def.parse(res.body, spec, currency, now)
    if (!parsed) {
      return {
        total: null,
        currency,
        fetchedAt: now,
        error: 'Balance response format was not recognized.',
      }
    }
    return parsed
  } catch (error) {
    return {
      total: null,
      currency,
      fetchedAt: now,
      error: redact((error as Error).message).slice(0, 300),
    }
  }
}

export async function readProviderBalance(
  provider: Pick<ModelProvider, 'isLocal' | 'balanceSpec' | 'currency' | 'headers'> &
    Partial<Pick<ModelProvider, 'endpoints' | 'authKind'>>,
  apiKey: string | null,
  fetchFn: Fetch = hostFetch,
  now = Date.now(),
): Promise<ProviderBalance | null> {
  return readProviderBalanceWithTimeout(provider, apiKey, fetchFn, now, BALANCE_TIMEOUT_MS)
}
