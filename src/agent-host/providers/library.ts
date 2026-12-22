// Host-local model provider library: persistence (without secrets), signed preset manifest
// refresh, balance lookup, `/v1/models` sync, and loopback local gateway handling.

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { noteStamp, stamped } from '@shared/file-stamp'
import { addLogSecret, removeLogSecret } from '@shared/log/process-log'
import { uniqueAtomicTempPath } from '../settings-file'
import { corruptName } from '../storage'
import type { HostSyncModelProviderItem, HostSyncSnapshot } from '@shared/config-sync-bridge'
import {
  isSensitiveProviderHeader,
  LEFT_OUT,
  providerQueryCredentials,
  sanitizeProviderUrl,
} from '@shared/left-out-values'
import { providerNameMask } from '@shared/yuyu/provider-secrets'
import {
  PROVIDER_ID_RE,
  PROVIDER_MAX_BALANCE_SCALE,
  PROVIDER_MAX_COUNT,
  PROVIDER_MAX_MODELS,
  PROVIDER_PROTOCOLS,
  isLocalEndpoints,
  isLoopbackUrl,
  isProviderAuthKind,
  maskKeyLast4,
  NO_BALANCE_ENDPOINT_ERROR,
  normalizeProtocolEndpointUrl,
  normalizeProviderEndpoints,
  parseBalanceJsonPath,
  providerKeyAddress,
  providerKeyAddresses,
  providerModelsCleared,
  withProviderModels,
  type ModelPrice,
  type ModelProvider,
  type ProviderAuthKind,
  type ProviderBalance,
  type ProviderBalanceSpec,
  type ProviderBudget,
  type ProviderCreateInput,
  type ProviderDiscoveredModel,
  type ProviderEndpoints,
  type ProviderErrorKind,
  type ProviderKind,
  type ProviderModel,
  type ProviderPreset,
  type ProviderPresetModel,
  type ProviderPresetManifest,
  type ProviderPresetsState,
  type ProviderProtocol,
  type ProviderProtocolTestResult,
  type ProviderQuotaSpec,
  type ProviderRefreshModelsInput,
  type ProviderRefreshModelsResult,
  type ProviderStatus,
  type ProviderSyncApplyInput,
  type ProviderSyncModelsResult,
  type ProviderTestInput,
  type ProviderTestResult,
  type ProviderUpdatePatch,
} from '@shared/providers'
import {
  isHeldProviderQueries,
  keyOriginsOf,
  type HeldProviderQueries,
} from '@shared/yuyu/key-origins'
import { orderProviderModels } from '@shared/yuyu/model-order'
import { hasSameDetails, modelsHere } from '@shared/yuyu/provider-choices'
import { HostError } from '../errors'
import { t } from '../i18n'
import type { Fetch } from '../proxy-fetch'
import { detectProviderBalance, readProviderBalance } from './balance'
import { clientProvider, clientTestResult, resolveProviderUrl } from './client-view'
import { maskProviderSecretsInLogs, providerErrorRedactor, resolveHeaders } from './headers'
import { probeProviderQuota } from './quota'
import type { ProviderLibraryService } from './index'
import {
  allowedOrigins,
  holdCredentials,
  mayGoTo,
  mayReadBalance,
  ownBalanceSpec,
  parseHeldCredentials,
  presetListsEndpoints,
  presetOriginsOf,
  textsOf,
  type HeldCredentials,
} from './key-hosts'
import { legacyKeysToHold } from './legacy-keys'
import {
  detailsBesidePreset,
  PROVIDERS_MANIFEST_KEYS,
  PROVIDERS_MANIFEST_URL,
  endpointsMatchRoute,
  fetchProviderManifest,
  hasLegacyYuyuEndpoints,
  inferPresetRoute,
  loadBundledProviderManifest,
  mergePresetIntoProvider,
  parseProviderManifest,
  presetModelsToProviderModels,
  verifyProviderManifest,
  type SignedProviderManifest,
} from './manifest'
import { fetchProviderModels, testProviderConnection } from './probe'

const STORE_VERSION = 1
const MANIFEST_REFRESH_TIMEOUT_MS = 15_000
const MANIFEST_INITIAL_DELAY_MS = 60_000
const MANIFEST_REFRESH_INTERVAL_MS = 60 * 60_000
/** Minimum interval between automatic `/v1/models` checks for loopback local proxies. */
export const LOCAL_MODELS_FRESH_MS = 5_000
/** Minimum interval between automatic `/v1/models` checks for remote providers. */
export const REMOTE_MODELS_FRESH_MS = 60_000
const AUTO_ENABLE_MAX_ADDED = 20
const AUTO_ENABLE_CURATED_MAX_UPSTREAM = 30
<<<<<<< HEAD
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
/** 敏感请求头名识别正则（与主进程 provider.ts 保持一致，避免同步覆盖本机敏感头或写入远端凭据）。 */
const SENSITIVE_HEADER_NAME_RE =
  /(?:^|[_-])(?:api[_-]?key|apikey|token|secret|password|passwd|passphrase|credential|private[_-]?key|auth|authorization|bearer|cookie|session[_-]?key|gateway[_-]?key|access[_-]?key|client[_-]?secret|pat|jwt)(?:$|[_-])/i
/** 疑似密钥/令牌值特征（与主进程 provider.ts 保持一致）。 */
const SECRET_HEADER_VALUE_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /^Bearer\s+\S{8,}/i,
  /^Basic\s+[A-Za-z0-9+/=]{8,}/i,
  /^sk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}/,
  /^gh[pousr]_[A-Za-z0-9]{20,}/,
  /^github_pat_[A-Za-z0-9_]{20,}/,
  /^xox[baprs]-[A-Za-z0-9-]{10,}/,
  /^AIza[0-9A-Za-z_-]{20,}/,
  /^eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
]

function isSensitiveHeader(name: string, value: string): boolean {
  if (SENSITIVE_HEADER_NAME_RE.test(name.trim())) return true
  const trimmed = value.trim()
  return trimmed.length > 0 && SECRET_HEADER_VALUE_PATTERNS.some((re) => re.test(trimmed))
}

function sanitizeSyncEndpointUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim())
    parsed.username = ''
    parsed.password = ''
    return parsed.toString()
  } catch {
    return rawUrl.trim()
  }
}
=======
/** 敏感请求头名识别正则（与主进程 provider.ts 保持一致，避免同步覆盖本机敏感头或写入远端凭据）。 */
const SENSITIVE_HEADER_NAME_RE =
  /(?:^|[_-])(?:api[_-]?key|apikey|token|secret|password|passwd|passphrase|credential|private[_-]?key|auth|authorization|bearer|cookie|session[_-]?key|gateway[_-]?key|access[_-]?key|client[_-]?secret|pat|jwt)(?:$|[_-])/i
/** 疑似密钥/令牌值特征（与主进程 provider.ts 保持一致）。 */
const SECRET_HEADER_VALUE_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /^Bearer\s+\S{8,}/i,
  /^Basic\s+[A-Za-z0-9+/=]{8,}/i,
  /^sk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}/,
  /^gh[pousr]_[A-Za-z0-9]{20,}/,
  /^github_pat_[A-Za-z0-9_]{20,}/,
  /^xox[baprs]-[A-Za-z0-9-]{10,}/,
  /^AIza[0-9A-Za-z_-]{20,}/,
  /^eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
]

function isSensitiveHeader(name: string, value: string): boolean {
  if (SENSITIVE_HEADER_NAME_RE.test(name.trim())) return true
  const trimmed = value.trim()
  return trimmed.length > 0 && SECRET_HEADER_VALUE_PATTERNS.some((re) => re.test(trimmed))
}

export function withoutSensitiveHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(([name, value]) => !isSensitiveHeader(name, value)),
  )
}

function sanitizeSyncEndpointUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim())
    parsed.username = ''
    parsed.password = ''
    return parsed.toString()
  } catch {
    return rawUrl.trim()
  }
}
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)

/** Persisted provider record; never contains API keys. */
interface StoredProvider {
  id: string
  name: string
  icon: string
  kind: ProviderKind
  presetId: string | null
  routeId?: string | null
  endpointsModified?: boolean
  /** yuyu: Whether the preset listed the addresses when they were stored. Unset by 0.2.0. */
  presetEndpoints?: boolean
  followPresetUpdates: boolean
  endpoints: ProviderEndpoints
  authKind: ProviderAuthKind
  headers: Record<string, string>
<<<<<<< HEAD
  /** yuyu: The key and headers here that were given for other addresses than these. */
  held?: HeldCredentials
  /** Only restore queries for a provider that saved them, even if its id is reused. */
  hasHeldQueries?: true
  waitingForKey?: true
  /** yuyu: Where newer presets on other computers have the vendor. */
  vendorOrigins?: string[]
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
=======
  /** The addresses the headers that hold a key were entered for; absent when they still apply. */
  headerAddresses?: string[]
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  currency: string | null
  balanceSpec: ProviderBalanceSpec | null
  balance: ProviderBalance | null
  quotaSpec?: ProviderQuotaSpec | null
  budget: ProviderBudget | null
  status: ProviderStatus
  models: ProviderModel[]
<<<<<<< HEAD
  /** Only a user's removal of a listed model counts as a change for sync. */
  removedModels?: string[]
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
=======
  modelsPicked?: boolean
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  createdAt: number
  updatedAt: number
}

interface StoredProvidersFile {
  version: typeof STORE_VERSION
  checkedProviderKeys: true
  providers: StoredProvider[]
}

interface StoredManifestCache {
  version: 1
  readAt: number
  payload: string
  signature: string
}

export interface ProviderLibraryDeps {
  userDataPath: string
<<<<<<< HEAD
  saveSecretKey(providerId: string, apiKey: string | null, removeProvider?: true): Promise<void>
  saveHeldQueries?(providerId: string, queries: HeldProviderQueries): Promise<void>
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  saveSecretKey(providerId: string, apiKey: string | null): Promise<void>
=======
  /** Keeps a key with the addresses it was entered for, or clears it with null. */
  saveSecretKey(
    providerId: string,
    apiKey: string | null,
    addresses?: readonly string[],
  ): Promise<void>
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  fetch?: Fetch
  userAgent?: string
  manifestUrl?: string
  manifestKeys?: readonly string[]
  bundledManifest?: ProviderPresetManifest
  /** When false (for example GitHub-only or offline local mode), skips remote manifest requests. */
  canUseDownloadService?: () => boolean
  now?: () => number
  log?: (level: 'info' | 'warn' | 'error', message: string) => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function writeAtomicJson(file: string, data: unknown, mode = 0o600): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true })
  const temp = uniqueAtomicTempPath(file)
  try {
    await writeFile(temp, `${JSON.stringify(data, null, 2)}\n`, { mode })
    await rename(temp, file)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {})
    throw error
  }
}

function slugifyProviderId(raw: string): string {
  const base = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 48)
  return base && PROVIDER_ID_RE.test(base) ? base : 'provider'
}

const VALID_ERROR_KINDS = new Set<ProviderErrorKind>([
  'auth_invalid',
  'auth_forbidden',
  'insufficient_balance',
  'rate_limited',
  'invalid_address',
  'timeout',
  'not_running',
  'error',
])

function sanitizeProtocolResults(
  raw: unknown,
): Partial<Record<ProviderProtocol, ProviderProtocolTestResult>> | undefined {
  if (!isRecord(raw)) return undefined
  const out: Partial<Record<ProviderProtocol, ProviderProtocolTestResult>> = {}
  let count = 0
  for (const proto of PROVIDER_PROTOCOLS) {
    const entry = raw[proto]
    if (!isRecord(entry)) continue
    const st = entry.status
    if (st !== 'ok' && st !== 'error' && st !== 'skipped' && st !== 'unsupported') continue
    out[proto] = {
      protocol: proto,
      status: st,
      url: typeof entry.url === 'string' ? entry.url : null,
      latencyMs: typeof entry.latencyMs === 'number' ? entry.latencyMs : null,
      ...(typeof entry.httpStatus === 'number' ? { httpStatus: entry.httpStatus } : {}),
      ...(typeof entry.error === 'string' ? { error: entry.error } : {}),
      ...(typeof entry.errorKind === 'string' &&
      VALID_ERROR_KINDS.has(entry.errorKind as ProviderErrorKind)
        ? { errorKind: entry.errorKind as ProviderErrorKind }
        : {}),
    }
    count++
  }
  return count > 0 ? out : undefined
}

function timedOutProtocol(provider: Pick<StoredProvider, 'status'>): boolean {
  return Object.values(provider.status.protocols ?? {}).some(
    (probe) => probe.status === 'error' && probe.errorKind === 'timeout',
  )
}

function defaultStatus(): ProviderStatus {
  return { state: 'unknown', checkedAt: null, latencyMs: null, error: null }
}

function cloneBalanceSpec(
  spec: ProviderBalanceSpec | null | undefined,
): ProviderBalanceSpec | null {
  if (!spec) return null
  return {
    reader: spec.reader,
    ...(spec.url !== undefined ? { url: spec.url } : {}),
    ...(spec.jsonPath !== undefined ? { jsonPath: spec.jsonPath } : {}),
    ...(spec.currency !== undefined ? { currency: spec.currency } : {}),
    ...(spec.scale !== undefined ? { scale: spec.scale } : {}),
  }
}

function resolveBalanceSpec(
  input: ProviderBalanceSpec | null | undefined,
  stored: ProviderBalanceSpec | null | undefined,
): ProviderBalanceSpec | null {
  const spec = cloneBalanceSpec(input === undefined ? stored : input)
  if (input && spec?.url) spec.url = resolveProviderUrl(spec.url, stored?.url)
  return spec
}

function resolveEndpoints(input: ProviderEndpoints, stored?: ProviderEndpoints): ProviderEndpoints {
  const next = { ...input }
  for (const protocol of PROVIDER_PROTOCOLS) {
    const url = input[protocol]
    if (url) next[protocol] = resolveProviderUrl(url, stored?.[protocol])
  }
  return next
}

/** As with headers, swap the held credentials on return. A local sync snapshot takes precedence. */
function moveEndpointQueries(
  input: ProviderEndpoints,
  current: ProviderEndpoints,
  held: HeldProviderQueries | undefined,
  original?: ProviderEndpoints,
): { endpoints: ProviderEndpoints; queries: HeldProviderQueries } {
  const sources = { ...current }
  const queries = { ...held }
  for (const protocol of PROVIDER_PROTOCOLS) {
    const origin = URL.parse(input[protocol] ?? '')?.origin
    const slot = protocol + ':' + origin
    const waiting = queries[slot]
    if (waiting && origin && URL.parse(waiting)?.origin === origin) {
      sources[protocol] = waiting
      // Consume it even when the incoming URL explicitly replaces or clears the key.
      delete queries[slot]
    }
    const previous = URL.parse(current[protocol] ?? '')
    if (previous?.search && previous.origin !== origin) {
      const credentials = providerQueryCredentials(previous)
      if (credentials) queries[protocol + ':' + previous.origin] = credentials
    }
  }
  return { endpoints: resolveEndpoints(input, original ?? sources), queries }
}

/** Cached probe results can still contain the old URL, including its credentials. */
function clearChangedProbes(
  status: ProviderStatus,
  previous: ProviderEndpoints,
  next: ProviderEndpoints,
): void {
  if (sameEndpoints(previous, next)) return
  // A failed probe can also echo the old address in the provider-wide error.
  Object.assign(status, defaultStatus())
  delete status.errorKind
  delete status.httpStatus
  if (status.protocols) {
    for (const protocol of PROVIDER_PROTOCOLS) {
      if ((previous[protocol]?.trim() ?? '') !== (next[protocol]?.trim() ?? '')) {
        delete status.protocols[protocol]
      }
    }
    if (Object.keys(status.protocols).length === 0) delete status.protocols
  }
  if (previous.responses !== next.responses) delete status.codexCatalog
}

function cloneQuotaSpec(spec: ProviderQuotaSpec | null | undefined): ProviderQuotaSpec | null {
  if (!spec) return null
  return {
    mode: spec.mode,
    ...(spec.url !== undefined ? { url: spec.url } : {}),
  }
}

function deserializeQuotaSpec(raw: unknown): ProviderQuotaSpec | null {
  if (!isRecord(raw)) return null
  if (raw.mode !== 'off' && raw.mode !== 'auto' && raw.mode !== 'kettu-v1') return null
  const spec: ProviderQuotaSpec = { mode: raw.mode }
  if (typeof raw.url === 'string' && raw.url.trim().length > 0) {
    spec.url = raw.url.trim()
  }
  if (spec.mode === 'kettu-v1' && !spec.url) return null
  return spec
}

function sameBalanceSpec(
  a: ProviderBalanceSpec | null | undefined,
  b: ProviderBalanceSpec | null | undefined,
): boolean {
  const left = a ?? null
  const right = b ?? null
  if (left === null && right === null) return true
  if (left === null || right === null) return false
  return (
    left.reader === right.reader &&
    (left.url ?? '') === (right.url ?? '') &&
    (left.jsonPath ?? '') === (right.jsonPath ?? '') &&
    (left.currency ?? '') === (right.currency ?? '') &&
    left.scale === right.scale
  )
}

function sameEndpoints(a: ProviderEndpoints, b: ProviderEndpoints): boolean {
  for (const proto of PROVIDER_PROTOCOLS) {
    if ((a[proto]?.trim() ?? '') !== (b[proto]?.trim() ?? '')) return false
  }
  return true
}

<<<<<<< HEAD
function sensitiveHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(
      ([name, value]) => value.trim() !== LEFT_OUT && isSensitiveProviderHeader(name, value),
    ),
  )
}

function sameStringMap(a: Record<string, string>, b: Record<string, string>): boolean {
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
function sameHeaders(a: Record<string, string>, b: Record<string, string>): boolean {
=======
function hasSensitiveHeaders(headers: Record<string, string>): boolean {
  return Object.entries(headers).some(([name, value]) => isSensitiveHeader(name, value))
}

function originOf(address: string): string | null {
  const match = /^([a-z][a-z0-9+.-]*:\/\/[^/]+)/i.exec(address)
  return match ? match[1]! : null
}

/** Notes what the headers that hold a key were entered for, once the addresses change. */
function keptHeaderAddresses(
  current: Pick<StoredProvider, 'endpoints' | 'headers' | 'headerAddresses'>,
  next: ProviderEndpoints,
): Pick<StoredProvider, 'headerAddresses'> {
  if (current.headerAddresses || !hasSensitiveHeaders(current.headers)) return {}
  return sameEndpoints(current.endpoints, next)
    ? {}
    : { headerAddresses: providerKeyAddresses(current.endpoints) }
}

/** Whether every header that holds a key is new, so all were entered for the addresses given with them. */
function headersReentered(current: Record<string, string>, next: Record<string, string>): boolean {
  const kept = Object.entries(next).filter(([name, value]) => isSensitiveHeader(name, value))
  return kept.length > 0 && kept.every(([name, value]) => current[name] !== value)
}

export function unconfirmedKeyError(name: string): HostError {
  return new HostError('unavailable', t('modelProviders.keyUnconfirmed', { name }))
}

function sameHeaders(a: Record<string, string>, b: Record<string, string>): boolean {
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) return false
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || a[key] !== b[key]) return false
  }
  return true
}

function deserializeBalanceSpec(raw: unknown): ProviderBalanceSpec | null {
  if (!isRecord(raw) || typeof raw.reader !== 'string' || !PROVIDER_ID_RE.test(raw.reader)) {
    return null
  }
  const spec: ProviderBalanceSpec = { reader: raw.reader }
  if (typeof raw.url === 'string' && raw.url.trim().length > 0) {
    spec.url = raw.url.trim()
  }
  if (typeof raw.jsonPath === 'string' && parseBalanceJsonPath(raw.jsonPath)) {
    spec.jsonPath = raw.jsonPath.trim()
  }
  if (typeof raw.currency === 'string' && /^[A-Z]{3,8}$/.test(raw.currency.trim().toUpperCase())) {
    spec.currency = raw.currency.trim().toUpperCase()
  }
  if (
    typeof raw.scale === 'number' &&
    Number.isFinite(raw.scale) &&
    raw.scale > 0 &&
    raw.scale <= PROVIDER_MAX_BALANCE_SCALE
  ) {
    spec.scale = raw.scale
  }
  if (spec.reader === 'custom' && (!spec.url || !spec.jsonPath)) return null
  return spec
}

/** yuyu: What stays held once a key is given for the addresses the provider has. */
function keyGiven({ held }: StoredProvider): HeldCredentials | undefined {
  return held?.headers && { headers: held.headers }
}

function removedByUser(
  current: StoredProvider,
  next: readonly ProviderModel[],
): string[] | undefined {
  const removed = new Set(current.removedModels)
  for (const model of current.models) {
    if (model.source === 'synced') removed.add(model.id)
  }
  for (const model of next) removed.delete(model.id)
  return removed.size ? [...removed] : undefined
}

function cloneProvider(provider: StoredProvider): StoredProvider {
  return structuredClone(provider)
}

/**
 * Reconciles a provider's cached models against a fresh upstream `/v1/models` listing:
 * - When `complete` is true (default), removes missing `synced` models only if unedited.
 *   Other missing models keep their settings and are marked `missingUpstream` until they return.
 * - When `complete` is false (partial discovery across multi-endpoint providers), preserves absent
 *   models and their flags/enabled state while still refreshing matched models and adding new ones.
 * - Refreshes metadata on unchanged models unless the user edited them (`userModified`).
 * - Appends newly discovered models, auto-enabling them for local/curated catalogs while
 *   keeping explicit user toggles untouched.
 */
export function mergeUpstreamModels(
  currentModels: readonly ProviderModel[],
  upstream: readonly ProviderDiscoveredModel[],
  options: {
    isLocal: boolean
    isLocalPreset?: boolean
    presetId: string | null
    complete?: boolean
<<<<<<< HEAD
    /** What the preset gives, for a provider that follows it. */
    presetModels?: readonly ProviderPresetModel[]
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
=======
    /** The user unticked every model, so new ones arrive unticked too. */
    cleared?: boolean
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  },
): { changed: boolean; models: ProviderModel[] } {
  const presetById = new Map(options.presetModels?.map((model) => [model.id, model]))
  const complete = options.complete !== false
  if (upstream.length === 0) {
    if (!complete || !options.isLocal || currentModels.length === 0) {
      return { changed: false, models: [...currentModels] }
    }
    let changed = false
    const nextModels = currentModels.map((model) => {
      if (model.missingUpstream) return model
      changed = true
      return { ...model, missingUpstream: true }
    })
    return { changed, models: nextModels }
  }

  const upstreamById = new Map<string, ProviderDiscoveredModel>()
  for (const item of upstream) {
    if (!upstreamById.has(item.id)) upstreamById.set(item.id, item)
  }

  const existingIds = new Set(currentModels.map((m) => m.id))
  let addedCount = 0
  for (const id of upstreamById.keys()) {
    if (!existingIds.has(id)) addedCount++
  }

  const existingEnabled = currentModels.filter((m) => m.enabled).length
  const allExistingEnabled = currentModels.length === 0 || existingEnabled === currentModels.length
  const isLocalLike = options.isLocal || options.isLocalPreset === true
  const catalogSize = complete
    ? upstreamById.size
    : Math.max(upstreamById.size, currentModels.length)
  const isSmallCuratedCatalog =
    addedCount <= AUTO_ENABLE_MAX_ADDED &&
    (allExistingEnabled || catalogSize <= AUTO_ENABLE_CURATED_MAX_UPSTREAM)
  const shouldAutoEnableNew =
    options.cleared !== true &&
    (isLocalLike ||
      (options.presetId === null && isSmallCuratedCatalog) ||
      (allExistingEnabled && addedCount <= AUTO_ENABLE_MAX_ADDED))

  const nextModels: ProviderModel[] = []
  for (const model of currentModels) {
    const match = upstreamById.get(model.id)
    if (!match) {
      if (!complete) {
        nextModels.push(model)
        continue
      }
      if (model.source === 'synced' && !model.userModified) {
        continue
      }
      nextModels.push(model.missingUpstream ? model : { ...model, missingUpstream: true })
      continue
    }
    const base: ProviderModel = { ...model }
    if (base.missingUpstream !== undefined) delete base.missingUpstream
    if (!model.userModified) {
      Object.assign(base, detailsBesidePreset(match, presetById.get(model.id)))
    }
    nextModels.push(base)
  }

  for (const discovered of upstreamById.values()) {
    if (existingIds.has(discovered.id)) continue
    if (nextModels.length >= PROVIDER_MAX_MODELS) break
    nextModels.push({
      id: discovered.id,
      ...(discovered.name !== undefined ? { name: discovered.name } : {}),
      contextWindow: discovered.contextWindow,
      ...(discovered.maxOutputTokens !== undefined
        ? { maxOutputTokens: discovered.maxOutputTokens }
        : {}),
      ...(discovered.reasoning !== undefined ? { reasoning: discovered.reasoning } : {}),
      ...(discovered.reasoningLevels !== undefined
        ? { reasoningLevels: [...discovered.reasoningLevels] }
        : {}),
      ...(discovered.protocols !== undefined ? { protocols: [...discovered.protocols] } : {}),
      price: null,
      enabled: shouldAutoEnableNew,
      isNew: true,
      source: 'synced',
    })
  }

  const changed = JSON.stringify(nextModels) !== JSON.stringify(currentModels)
  return { changed, models: changed ? nextModels : [...currentModels] }
}

export class ProviderLibrary implements ProviderLibraryService {
  private readonly providersFile: string
  private readonly manifestCacheFile: string
  private readonly bundledManifest: ProviderPresetManifest
  private readonly manifestKeys: readonly string[]
  private readonly manifestUrl: string
  private readonly fetchFn: Fetch
  private readonly now: () => number
  private readonly log: (level: 'info' | 'warn' | 'error', message: string) => void

  private cachedManifest: ProviderPresetManifest | null = null
  private manifestReadAt = 0
  private inFlightRefresh: Promise<boolean> | null = null
  private refreshTimer: ReturnType<typeof setTimeout> | null = null
  private stopped = false
  private readonly entries = new Map<string, StoredProvider>()
  // Keep inactive URL credentials out of providers.json and sync snapshots.
  private readonly heldQueries = new Map<string, HeldProviderQueries>()
  private readonly secretKeys = new Map<string, string>()
  /** The addresses each key was entered for. A key is not used with any other. */
  private readonly keyAddresses = new Map<string, readonly string[]>()
  /** The addresses found on disk, which keys saved without any were in use with. */
  private readonly loadedAddresses = new Map<string, readonly string[]>()
  private nextConfigGeneration = 0
  private readonly configGeneration = new Map<string, number>()
  private readonly modelsCheckedAt = new Map<string, number>()
  private readonly inFlightModelRefresh = new Map<
    string,
    { generation: number; promise: Promise<boolean> }
  >()
  private readonly inFlightRemovals = new Map<string, Promise<void>>()
  private readonly pendingRemovalNotify = new Set<string>()
  /** Ids given to providers whose key is still being saved, so another create picks its own. */
  private readonly creatingIds = new Set<string>()
  private secretKeysHydrated = false
  private readonly retestedTimeouts = new Set<string>()
  private keysPlainText = false
  /** Why providers.json was not read; it is never written over then. */
  private fileProblem: 'unreadable' | 'newer' | null = null
  private readonly listeners = new Set<() => void>()
  private writeQueue: Promise<void> = Promise.resolve()
  private landed = true

  private getConfigGeneration(providerId: string): number {
    return this.configGeneration.get(providerId) ?? 0
  }

  private bumpConfigGeneration(providerId: string): number {
    const next = ++this.nextConfigGeneration
    this.configGeneration.set(providerId, next)
    return next
  }

  private async writeProviderUpdate(
    updated: StoredProvider,
    queries?: HeldProviderQueries,
  ): Promise<void> {
    const { id } = updated
    const previous = this.heldQueries.get(id) ?? {}
    const changed = queries && !sameStringMap(previous, queries)
    if (changed) {
      await this.deps.saveHeldQueries?.(id, queries)
      if (Object.keys(queries).length) updated.hasHeldQueries = true
      else delete updated.hasHeldQueries
    }
    try {
      await this.writeEntriesSnapshot(this.withEntry(id, updated))
    } catch (error) {
      if (changed) await this.deps.saveHeldQueries?.(id, previous)
      throw error
    }
    this.entries.set(id, updated)
    if (changed) {
      if (Object.keys(queries).length) this.heldQueries.set(id, queries)
      else this.heldQueries.delete(id)
    }
  }

  private invalidateConnectionCache(providerId: string): void {
    this.bumpConfigGeneration(providerId)
    this.modelsCheckedAt.delete(providerId)
    this.inFlightModelRefresh.delete(providerId)
  }

  constructor(private readonly deps: ProviderLibraryDeps) {
    this.providersFile = path.join(deps.userDataPath, 'state', 'providers.json')
    this.manifestCacheFile = path.join(deps.userDataPath, 'state', 'providers-manifest.json')
    this.bundledManifest = deps.bundledManifest ?? loadBundledProviderManifest()
    this.manifestKeys = deps.manifestKeys ?? PROVIDERS_MANIFEST_KEYS
    this.manifestUrl = deps.manifestUrl ?? PROVIDERS_MANIFEST_URL
    this.fetchFn = deps.fetch ?? fetch
    this.now = deps.now ?? (() => Date.now())
    this.log = deps.log ?? (() => {})
  }

  async load(): Promise<void> {
    await Promise.all([this.loadManifestCache(), this.loadProvidersFile()])
    await this.reconcileLoadedProviders()
  }

  /**
   * Schedules background manifest checks after startup and hourly thereafter, staying out of the
   * critical startup path and respecting `canUseDownloadService`.
   */
  scheduleManifestRefresh(
    delayMs = MANIFEST_INITIAL_DELAY_MS,
    intervalMs = MANIFEST_REFRESH_INTERVAL_MS,
  ): void {
    if (this.stopped || this.refreshTimer) return
    const elapsed = this.manifestReadAt > 0 ? this.now() - this.manifestReadAt : Infinity
    const nextDelay =
      this.manifestReadAt > 0 && elapsed < intervalMs
        ? Math.max(delayMs, intervalMs - elapsed)
        : delayMs
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null
      void this.refreshManifest().then(() => {
        if (!this.stopped) this.scheduleManifestRefresh(intervalMs, intervalMs)
      })
    }, nextDelay)
    this.refreshTimer.unref?.()
  }

  stop(): void {
    this.stopped = true
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer)
      this.refreshTimer = null
    }
  }

  private async loadManifestCache(): Promise<void> {
    try {
      const raw = await readFile(this.manifestCacheFile, 'utf8')
      const parsed = JSON.parse(raw) as unknown
      if (
        !isRecord(parsed) ||
        typeof parsed.payload !== 'string' ||
        typeof parsed.signature !== 'string'
      ) {
        return
      }
      const verified = verifyProviderManifest(
        { payload: parsed.payload, signature: parsed.signature },
        this.bundledManifest.sequence,
        this.manifestKeys,
      )
      if (!verified.ok) {
        this.log('warn', `Ignored cached provider manifest: ${verified.reason}`)
        return
      }
      this.cachedManifest = verified.manifest
      this.manifestReadAt = typeof parsed.readAt === 'number' ? parsed.readAt : 0
    } catch {
      // Missing or unreadable cache falls back cleanly to bundled presets.
    }
  }

  private async loadProvidersFile(): Promise<void> {
    let raw: string
    try {
<<<<<<< HEAD
      raw = await readFile(this.providersFile, 'utf8')
    } catch (error) {
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
      const raw = await readFile(this.providersFile, 'utf8')
      const parsed = JSON.parse(raw) as unknown
      if (
        !isRecord(parsed) ||
        parsed.version !== STORE_VERSION ||
        !Array.isArray(parsed.providers)
      ) {
        return
      }
      this.entries.clear()
      this.configGeneration.clear()
      this.modelsCheckedAt.clear()
      this.inFlightModelRefresh.clear()
      this.pendingRemovalNotify.clear()
      for (const item of parsed.providers) {
        const sanitized = this.sanitizeStored(item)
        if (sanitized && !this.entries.has(sanitized.id)) {
          this.entries.set(sanitized.id, sanitized)
          this.bumpConfigGeneration(sanitized.id)
        }
      }
    } catch {
=======
      const raw = await readFile(this.providersFile, 'utf8')
      const parsed = JSON.parse(raw) as unknown
      if (
        !isRecord(parsed) ||
        parsed.version !== STORE_VERSION ||
        !Array.isArray(parsed.providers)
      ) {
        return
      }
      this.entries.clear()
      this.configGeneration.clear()
      this.modelsCheckedAt.clear()
      this.inFlightModelRefresh.clear()
      this.pendingRemovalNotify.clear()
      this.loadedAddresses.clear()
      for (const item of parsed.providers) {
        const sanitized = this.sanitizeStored(item)
        if (sanitized && !this.entries.has(sanitized.id)) {
          this.entries.set(sanitized.id, sanitized)
          this.loadedAddresses.set(sanitized.id, providerKeyAddresses(sanitized.endpoints))
          this.bumpConfigGeneration(sanitized.id)
        }
      }
      this.adoptEarlierKeys()
    } catch {
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
      // First start without providers.json starts empty.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      this.fileProblem = 'unreadable'
      this.log('warn', 'providers.json could not be read; it is left untouched')
      return
    }
    let parsed: unknown = null
    try {
      parsed = JSON.parse(raw)
      noteStamp(this.providersFile, parsed)
    } catch {
      // Not JSON, so it is moved aside below.
    }
    if (isRecord(parsed) && typeof parsed.version === 'number' && parsed.version > STORE_VERSION) {
      this.fileProblem = 'newer'
      this.log('warn', 'providers.json is from a newer version; it is left untouched')
      return
    }
    const listed =
      isRecord(parsed) && parsed.version === STORE_VERSION && Array.isArray(parsed.providers)
        ? parsed.providers
        : null
    this.entries.clear()
    this.heldQueries.clear()
    this.configGeneration.clear()
    this.modelsCheckedAt.clear()
    this.inFlightModelRefresh.clear()
    this.pendingRemovalNotify.clear()
    let dropped = listed === null
    for (const item of listed ?? []) {
      const sanitized = this.sanitizeStored(item)
      if (!sanitized) dropped = true
      else if (!this.entries.has(sanitized.id)) {
        this.entries.set(sanitized.id, sanitized)
        this.bumpConfigGeneration(sanitized.id)
      }
    }
    if (listed && isRecord(parsed) && parsed.checkedProviderKeys !== true && this.entries.size) {
      const hold = await legacyKeysToHold(this.deps.userDataPath, this.entries)
      for (const id of hold) {
        const entry = this.entries.get(id)!
        entry.held = { ...entry.held, keyOrigins: [] }
      }
      if (!dropped && hold.size) await this.persist()
    }
    if (!dropped) return
    // The next save would lose what could not be read, so the file is kept beside it. Sync sees
    // the copy and takes the missing providers back from the cloud.
    const backup = corruptName(this.providersFile, this.now())
    await writeFile(backup, raw, { mode: 0o600 })
    await this.persist()
    this.log('warn', `providers.json was damaged; a copy is in ${path.basename(backup)}`)
  }

  private sanitizeStored(raw: unknown): StoredProvider | null {
    if (!isRecord(raw)) return null
    if (typeof raw.id !== 'string' || !PROVIDER_ID_RE.test(raw.id)) return null
    if (typeof raw.name !== 'string' || raw.name.trim().length === 0) return null
    if (!isRecord(raw.endpoints)) return null
    const endpoints: ProviderEndpoints = {}
    for (const protocol of PROVIDER_PROTOCOLS) {
      if (typeof raw.endpoints[protocol] === 'string' && raw.endpoints[protocol].trim()) {
        endpoints[protocol] = normalizeProtocolEndpointUrl(raw.endpoints[protocol], protocol)
      }
    }
    const local = isLocalEndpoints(endpoints)
    const kind: ProviderKind =
      raw.kind === 'preset' ||
      raw.kind === 'custom' ||
      raw.kind === 'local' ||
      raw.kind === 'plugin'
        ? raw.kind
        : local
          ? 'local'
          : 'custom'
    const authKind: ProviderAuthKind =
      raw.authKind === 'bearer' || raw.authKind === 'x-api-key' || raw.authKind === 'none'
        ? raw.authKind
        : local
          ? 'none'
          : 'bearer'
    const headers: Record<string, string> = {}
    if (isRecord(raw.headers)) {
      for (const [k, v] of Object.entries(raw.headers)) {
        if (typeof v === 'string') headers[k] = v
      }
    }
    const protocols = isRecord(raw.status)
      ? sanitizeProtocolResults(raw.status.protocols)
      : undefined
    const status: ProviderStatus = isRecord(raw.status)
      ? {
          state:
            raw.status.state === 'connected' ||
            raw.status.state === 'unreachable' ||
            raw.status.state === 'auth_error' ||
            raw.status.state === 'error'
              ? raw.status.state
              : 'unknown',
          checkedAt: typeof raw.status.checkedAt === 'number' ? raw.status.checkedAt : null,
          latencyMs: typeof raw.status.latencyMs === 'number' ? raw.status.latencyMs : null,
          error: typeof raw.status.error === 'string' ? raw.status.error : null,
          ...(typeof raw.status.errorKind === 'string' &&
          VALID_ERROR_KINDS.has(raw.status.errorKind as ProviderErrorKind)
            ? { errorKind: raw.status.errorKind as ProviderErrorKind }
            : {}),
          ...(typeof raw.status.httpStatus === 'number'
            ? { httpStatus: raw.status.httpStatus }
            : {}),
          ...(protocols ? { protocols } : {}),
          ...(raw.status.codexCatalog === true ? { codexCatalog: true } : {}),
        }
      : defaultStatus()
    const held = parseHeldCredentials(raw.held)
    const balanceSpec = !local ? deserializeBalanceSpec(raw.balanceSpec) : null
    const fields = { headers, endpoints, balanceSpec, status }
    maskProviderSecretsInLogs(fields)
    // Older versions could cache an upstream error that echoed a header or URL.
    const redact = providerErrorRedactor(null, fields)
    if (status.error) status.error = redact(status.error)
    for (const result of Object.values(protocols ?? {})) {
      if (result.error) result.error = redact(result.error)
    }
    if (isRecord(raw.balance) && typeof raw.balance.error === 'string') {
      raw.balance.error = redact(raw.balance.error)
    }

    return {
      id: raw.id,
      name: raw.name.trim(),
      icon: typeof raw.icon === 'string' && PROVIDER_ID_RE.test(raw.icon) ? raw.icon : 'custom',
      kind,
      presetId:
        typeof raw.presetId === 'string' && PROVIDER_ID_RE.test(raw.presetId) ? raw.presetId : null,
      ...(typeof raw.routeId === 'string' && PROVIDER_ID_RE.test(raw.routeId)
        ? { routeId: raw.routeId }
        : {}),
      ...(typeof raw.endpointsModified === 'boolean'
        ? { endpointsModified: raw.endpointsModified }
        : {}),
      ...(typeof raw.presetEndpoints === 'boolean' ? { presetEndpoints: raw.presetEndpoints } : {}),
      followPresetUpdates: raw.followPresetUpdates === true,
      endpoints,
      authKind,
      headers,
<<<<<<< HEAD
      ...(held ? { held } : {}),
      ...(raw.hasHeldQueries === true ? { hasHeldQueries: true } : {}),
      ...(raw.waitingForKey === true ? { waitingForKey: true } : {}),
      ...(raw.vendorOrigins ? { vendorOrigins: textsOf(raw.vendorOrigins) } : {}),
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
=======
      ...(Array.isArray(raw.headerAddresses)
        ? { headerAddresses: raw.headerAddresses.filter((each) => typeof each === 'string') }
        : {}),
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
      currency: typeof raw.currency === 'string' ? raw.currency : null,
      balanceSpec,
      balance: !local && isRecord(raw.balance) ? (raw.balance as unknown as ProviderBalance) : null,
      quotaSpec: deserializeQuotaSpec(raw.quotaSpec),
      budget: isRecord(raw.budget) ? (raw.budget as unknown as ProviderBudget) : null,
      status,
      ...(raw.removedModels ? { removedModels: textsOf(raw.removedModels) } : {}),
      models: Array.isArray(raw.models) ? (raw.models as ProviderModel[]) : [],
      ...(raw.modelsPicked === true ? { modelsPicked: true } : {}),
      createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : this.now(),
      updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : this.now(),
    }
  }

  /** Replaces in-memory provider API keys pushed from main/daemon encrypted store. */
  setSecretKeys(
    keys: Readonly<Record<string, string>>,
    plainText = false,
<<<<<<< HEAD
    providerQueries?: unknown,
  ): void {
    this.heldQueries.clear()
    if (isRecord(providerQueries)) {
      for (const [id, queries] of Object.entries(providerQueries)) {
        if (!this.entries.get(id)?.hasHeldQueries || !isHeldProviderQueries(queries)) continue
        this.heldQueries.set(id, { ...queries })
        maskProviderSecretsInLogs({ endpoints: queries })
      }
    }
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  setSecretKeys(keys: Readonly<Record<string, string>>, plainText = false): void {
=======
    addresses: Readonly<Record<string, readonly string[]>> = {},
  ): void {
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
    const nextPlainText = Boolean(plainText)
    const nextKeys = new Map<string, string>()
    for (const [id, secret] of Object.entries(keys)) {
      if (PROVIDER_ID_RE.test(id) && typeof secret === 'string' && secret.length > 0) {
        nextKeys.set(id, secret)
      }
    }

    const changedKeyIds = new Set<string>()
    for (const [id, oldSecret] of this.secretKeys) {
      if (nextKeys.get(id) !== oldSecret) changedKeyIds.add(id)
    }
    for (const [id, newSecret] of nextKeys) {
      if (this.secretKeys.get(id) !== newSecret) changedKeyIds.add(id)
    }

    const heldBefore = this.heldIds()
    for (const id of [...this.keyAddresses.keys()]) {
      if (nextKeys.get(id) !== this.secretKeys.get(id)) this.keyAddresses.delete(id)
    }
    for (const id of nextKeys.keys()) {
      const entered = Object.hasOwn(addresses, id) ? addresses[id] : undefined
      if (entered) this.keyAddresses.set(id, [...entered])
    }

    const wasHydrated = this.secretKeysHydrated
    const hadPreviousSecret = new Set(this.secretKeys.keys())
    const changed = nextPlainText !== this.keysPlainText || changedKeyIds.size > 0

    for (const id of changedKeyIds) {
      const entry = this.entries.get(id)
      if (entry) {
        entry.name = providerNameMask(
          { apiKey: this.secretKeys.get(id) },
          { apiKey: nextKeys.get(id) },
        )(entry.name)
      }
    }
    for (const old of this.secretKeys.values()) removeLogSecret(old)
    this.secretKeys.clear()
    for (const [id, secret] of nextKeys) {
      this.secretKeys.set(id, secret)
      addLogSecret(secret)
    }
    this.keysPlainText = nextPlainText
    this.secretKeysHydrated = true
    this.adoptEarlierKeys()
    const heldAfter = this.heldIds()
    const heldChanged = [...new Set([...heldBefore, ...heldAfter])].filter(
      (id) => heldBefore.has(id) !== heldAfter.has(id),
    )
    for (const id of heldChanged) this.invalidateConnectionCache(id)

    let balanceCleared = false
    for (const id of changedKeyIds) {
      this.invalidateConnectionCache(id)
      // Preserve persisted balances during the first startup hydration, but clear cached
      // balances whenever a live secret is replaced or cleared.
      if (wasHydrated || hadPreviousSecret.has(id)) {
        const entry = this.entries.get(id)
        if (entry && entry.balance !== null) {
          entry.balance = null
          entry.updatedAt = this.now()
          balanceCleared = true
        }
      }
    }

    if (balanceCleared) {
      void this.persist().catch(() => {})
    }
    if (changed || heldChanged.length > 0) this.notify()
  }

  /**
   * Keys saved before addresses were kept with them belong to the addresses this device had them
   * in use with, which is what is on disk before a preset update or a sync changes it.
   */
  private adoptEarlierKeys(): void {
    for (const [id, secret] of this.secretKeys) {
      const loaded = this.loadedAddresses.get(id)
      if (!loaded || this.keyAddresses.has(id)) continue
      this.keyAddresses.set(id, loaded)
      this.deps.saveSecretKey(id, secret, loaded).catch((error: unknown) => {
        this.log('warn', `Could not keep the address of a key: ${(error as Error).message}`)
      })
    }
  }

  /**
   * Whether what was entered for `entered` may go to `urls`. A preset's own address at a host the
   * key was entered for counts as the same, so an update of its path does not ask again.
   */
  private coversUrls(
    stored: Pick<StoredProvider, 'presetId'>,
    entered: readonly string[],
    urls: readonly string[],
  ): boolean {
    let presetAddresses: Set<string> | null = null
    let origins: Set<string> | null = null
    return urls.map(providerKeyAddress).every((address) => {
      if (entered.includes(address)) return true
      if (!presetAddresses) {
        const preset = stored.presetId ? this.findPreset(stored.presetId) : null
        const own = preset ? [preset, ...(preset.routes ?? [])] : []
        presetAddresses = new Set(own.flatMap((each) => providerKeyAddresses(each.endpoints)))
      }
      origins ??= new Set(entered.map(originOf).filter((origin) => origin !== null))
      const origin = originOf(address)
      return presetAddresses.has(address) && origin !== null && origins.has(origin)
    })
  }

  /** Whether the provider's key, or a header that holds one, was entered for another address. */
  private isHeld(stored: StoredProvider): boolean {
    const urls = providerKeyAddresses(stored.endpoints)
    return (
      (this.secretKeys.has(stored.id) &&
        !this.coversUrls(stored, this.keyAddresses.get(stored.id) ?? [], urls)) ||
      (stored.headerAddresses !== undefined &&
        hasSensitiveHeaders(stored.headers) &&
        !this.coversUrls(stored, stored.headerAddresses, urls))
    )
  }

  private heldIds(): Set<string> {
    return new Set([...this.entries.values()].filter((e) => this.isHeld(e)).map((e) => e.id))
  }

  private assertNotHeld(stored: StoredProvider): void {
    if (this.isHeld(stored)) throw unconfirmedKeyError(stored.name)
  }

  private activeManifest(): { manifest: ProviderPresetManifest; source: 'bundled' | 'cached' } {
    if (this.cachedManifest && this.cachedManifest.sequence >= this.bundledManifest.sequence) {
      return { manifest: this.cachedManifest, source: 'cached' }
    }
    return { manifest: this.bundledManifest, source: 'bundled' }
  }

  findPreset(presetId: string): ProviderPreset | null {
    return this.activeManifest().manifest.presets.find((preset) => preset.id === presetId) ?? null
  }

  private toPublicView(stored: StoredProvider): ModelProvider {
    return clientProvider(this.toHostView(stored))
  }

  private toHostView(stored: StoredProvider): ModelProvider {
    const isLocal = isLocalEndpoints(stored.endpoints)
    const secret = this.usableKey(stored)
    const keyOrigins = secret === null ? undefined : stored.held?.keyOrigins
    const preset = stored.presetId ? this.findPreset(stored.presetId) : null
    const activeHeaders = new Set(Object.keys(stored.headers).map((name) => name.toLowerCase()))
    const headersHeld = stored.held?.headers?.some((set) =>
      Object.keys(set.values).some((name) => !activeHeaders.has(name.toLowerCase())),
    )
    return {
      id: stored.id,
      name: providerNameMask(stored, {
        apiKey: this.secretKeys.get(stored.id),
        endpoints: this.heldQueries.get(stored.id),
      })(stored.name),
      icon: stored.icon,
      kind: isLocal && stored.kind !== 'plugin' ? 'local' : stored.kind,
      presetId: stored.presetId,
      ...(stored.routeId ? { routeId: stored.routeId } : {}),
      ...(stored.endpointsModified ? { endpointsModified: true } : {}),
      followPresetUpdates: stored.followPresetUpdates,
      isLocal,
      endpoints: { ...stored.endpoints },
      authKind: stored.authKind,
      headers: { ...stored.headers },
      key: {
        set: secret !== null,
        last4: maskKeyLast4(secret),
        ...(secret !== null && this.keysPlainText ? { plainText: true } : {}),
<<<<<<< HEAD
        ...(secret === null && (this.secretKeys.has(stored.id) || stored.waitingForKey)
          ? { held: true }
          : {}),
        ...(headersHeld ? { headersHeld: true } : {}),
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
=======
        ...(this.isHeld(stored) ? { unconfirmed: true } : {}),
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
      },
      credentialOrigins: allowedOrigins(
        keyOrigins ?? keyOriginsOf(stored.endpoints),
        preset,
        stored.vendorOrigins,
      ),
      currency: stored.currency,
      balanceSpec: isLocal ? null : cloneBalanceSpec(stored.balanceSpec),
      balance: isLocal ? null : stored.balance ? structuredClone(stored.balance) : null,
      quotaSpec: cloneQuotaSpec(stored.quotaSpec),
      budget: stored.budget ? { ...stored.budget } : null,
      status: structuredClone(stored.status),
<<<<<<< HEAD
      models: orderProviderModels(structuredClone(stored.models)),
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
      models: structuredClone(stored.models),
=======
      models: structuredClone(stored.models),
      ...(stored.modelsPicked ? { modelsPicked: true } : {}),
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
      createdAt: stored.createdAt,
      updatedAt: stored.updatedAt,
    }
  }

  /** The providers for sync; throws while the file on disk was not read. */
  async listForSync(): Promise<HostSyncSnapshot['modelProviders']> {
    if (this.fileProblem) throw new Error(`providers.json: ${this.fileProblem}`)
    return this.listForHost().map((provider) => {
      const preset = provider.presetId ? this.findPreset(provider.presetId) : null
      const { removedModels, vendorOrigins: others = [], held } = this.entries.get(provider.id)!
      // Main may have the key before the host's first key-store update.
      if (!this.secretKeysHydrated && held?.keyOrigins) provider.key.held = true
      const snapshot = removedModels ? { ...provider, removedModels: [...removedModels] } : provider
      if (!preset) return snapshot
      const presetOrigins = [...new Set([...presetOriginsOf(preset), ...others])]
      return { ...snapshot, presetOrigins }
    })
  }

  listForHost(): ModelProvider[] {
    return [...this.entries.values()].map((entry) => this.toHostView(entry))
  }

  getForHost(providerId: string): ModelProvider | null {
    const entry = this.entries.get(providerId)
    return entry ? this.toHostView(entry) : null
  }

  list(): ModelProvider[] {
    return [...this.entries.values()].map((entry) => this.toPublicView(entry))
  }

  get(providerId: string): ModelProvider | null {
    const entry = this.entries.get(providerId)
    return entry ? this.toPublicView(entry) : null
  }

  /** The key to use with the provider's addresses, or null while it was entered for others. */
  getSecretKey(providerId: string): string | null {
    const entry = this.entries.get(providerId)
<<<<<<< HEAD
    return entry ? this.usableKey(entry) : (this.secretKeys.get(providerId) ?? null)
  }

  /** yuyu: The stored key, unless it was given for other addresses than the provider has. */
  private usableKey(provider: StoredProvider): string | null {
    const { id, endpoints, presetId, held, vendorOrigins } = provider
    const preset = presetId ? this.findPreset(presetId) : null
    if (held?.keyOrigins && !mayGoTo(held.keyOrigins, endpoints, preset, vendorOrigins)) return null
    return this.secretKeys.get(id) ?? null
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
    return this.secretKeys.get(providerId) ?? null
=======
    if (entry && this.isHeld(entry)) return null
    return this.secretKeys.get(providerId) ?? null
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  }

  getModelPrice(providerId: string, modelId: string): ModelPrice | null {
    const entry = this.entries.get(providerId)
    if (!entry) return null
    const model = entry.models.find((m) => m.id === modelId)
    return model?.price ? { ...model.price } : null
  }

  async presets(options?: { refresh?: boolean }): Promise<ProviderPresetsState> {
    if (options?.refresh) {
      await this.refreshManifest()
    }
    const { manifest, source } = this.activeManifest()
    return {
      sequence: manifest.sequence,
      updatedAt: manifest.updatedAt,
      pricesAsOf: manifest.pricesAsOf,
      source,
      presets: structuredClone(manifest.presets),
    }
  }

  async refreshManifest(): Promise<boolean> {
    if (this.deps.canUseDownloadService && !this.deps.canUseDownloadService()) {
      return false
    }
    if (this.inFlightRefresh) return this.inFlightRefresh
    const task = this.runManifestRefresh()
    this.inFlightRefresh = task
    try {
      return await task
    } finally {
      if (this.inFlightRefresh === task) this.inFlightRefresh = null
    }
  }

  private async runManifestRefresh(): Promise<boolean> {
    try {
      const body = await fetchProviderManifest({
        timeoutMs: MANIFEST_REFRESH_TIMEOUT_MS,
        url: this.manifestUrl,
        userAgent: this.deps.userAgent,
        fetch: this.fetchFn,
      })
      const currentSequence = this.activeManifest().manifest.sequence
      const verified = parseProviderManifest(body, currentSequence, this.manifestKeys)
      if (!verified.ok) {
        this.log('warn', `Rejected fetched provider manifest: ${verified.reason}`)
        return false
      }
      await this.saveManifestCache(verified.signed)
      this.cachedManifest = verified.manifest
      const entriesChanged = await this.applyPresetUpdates(verified.manifest, { notify: false })
      if (entriesChanged || verified.manifest.sequence > currentSequence) {
        this.notify()
      }
      return true
    } catch (error) {
      this.log('warn', `Could not refresh provider manifest: ${(error as Error).message}`)
      return false
    }
  }

  private async saveManifestCache(signed: SignedProviderManifest): Promise<void> {
    const readAt = this.now()
    const cache: StoredManifestCache = {
      version: 1,
      readAt,
      payload: signed.payload,
      signature: signed.signature,
    }
    this.manifestReadAt = readAt
    await writeAtomicJson(this.manifestCacheFile, cache)
  }

  private isPresetStandardEndpoints(preset: ProviderPreset, endpoints: ProviderEndpoints): boolean {
    if (endpointsMatchRoute(endpoints, preset.endpoints)) return true
    if (preset.routes?.some((r) => endpointsMatchRoute(endpoints, r.endpoints))) return true
    return false
  }

  /**
   * yuyu: Whether the addresses are the user's own. `endpointsModified` alone does not tell: sync
   * leaves it out, and 0.2.0 stored it as false beside addresses that came from the cloud.
   */
  private hasOwnEndpoints(stored: StoredProvider, preset: ProviderPreset): boolean {
    if (hasLegacyYuyuEndpoints(stored.endpoints)) return false
    if (stored.endpointsModified) return true
    return !stored.presetEndpoints && !presetListsEndpoints(preset, stored.endpoints)
  }

  private async reconcileLoadedProviders(): Promise<void> {
    const manifest = this.activeManifest().manifest
    const yuyuPreset = manifest.presets.find((p) => p.id === 'yuyu') ?? null
    let healed = false
    if (yuyuPreset) {
      for (const [id, stored] of this.entries) {
        const legacyEndpoints = hasLegacyYuyuEndpoints(stored.endpoints)
        const needsBalance =
          stored.presetId === 'yuyu' &&
          stored.balanceSpec === null &&
          Boolean(yuyuPreset.balance) &&
          !isLocalEndpoints(stored.endpoints)
        if (!legacyEndpoints && !needsBalance) continue
        const route = yuyuPreset.routes?.[0] ?? null
        this.entries.set(id, {
          ...stored,
          ...(legacyEndpoints
            ? {
                endpoints: { ...yuyuPreset.endpoints },
                ...(route ? { routeId: route.id } : {}),
                endpointsModified: false,
                ...keptHeaderAddresses(stored, yuyuPreset.endpoints),
              }
            : {}),
          ...(needsBalance ? { balanceSpec: cloneBalanceSpec(yuyuPreset.balance) } : {}),
          updatedAt: this.now(),
        })
        healed = true
      }
    }
    const updatedFromManifest = await this.applyPresetUpdates(manifest, { notify: false })
    if (healed && !updatedFromManifest) {
      await this.persist()
    }
  }

  private async applyPresetUpdates(
    manifest: ProviderPresetManifest,
    options?: { notify?: boolean },
  ): Promise<boolean> {
    const byId = new Map(manifest.presets.map((preset) => [preset.id, preset]))
    let anyChanged = false
    for (const [id, stored] of this.entries) {
      if (!stored.followPresetUpdates || !stored.presetId) continue
      const preset = byId.get(stored.presetId)
      if (!preset) continue
      const view = this.toHostView(stored)
      const ownEndpoints = this.hasOwnEndpoints(stored, preset)
      const merged = mergePresetIntoProvider(view, preset, { endpointsModified: ownEndpoints })
      const nextIsLocal = isLocalEndpoints(merged.endpoints)
      const balanceSpec = nextIsLocal
        ? stored.balanceSpec
        : ownBalanceSpec(stored.balanceSpec ?? preset.balance, merged.endpoints, preset)
      const balanceSpecChanged = !sameBalanceSpec(stored.balanceSpec, balanceSpec)
      if (!merged.changed && !balanceSpecChanged) {
        if (stored.presetEndpoints === !ownEndpoints) continue
        this.entries.set(id, { ...stored, presetEndpoints: !ownEndpoints })
        anyChanged = true
        continue
      }
      const endpointsChanged = !sameEndpoints(stored.endpoints, merged.endpoints)
      this.entries.set(id, {
        ...stored,
        endpoints: merged.endpoints,
        ...keptHeaderAddresses(stored, merged.endpoints),
        routeId: merged.routeId,
        ...(hasLegacyYuyuEndpoints(stored.endpoints) ? { endpointsModified: false } : {}),
        presetEndpoints: !ownEndpoints,
        balanceSpec: cloneBalanceSpec(balanceSpec),
        ...(endpointsChanged || balanceSpecChanged || nextIsLocal ? { balance: null } : {}),
        models: merged.models,
        updatedAt: this.now(),
      })
      if (endpointsChanged) {
        this.invalidateConnectionCache(id)
      }
      anyChanged = true
    }
    if (anyChanged) {
      await this.persist()
      if (options?.notify !== false) this.notify()
    }
    return anyChanged
  }

  /** Stops masking `secret` in the log, unless another provider still has the same key. */
  private releaseLogSecret(secret: string): void {
    for (const held of this.secretKeys.values()) if (held === secret) return
    removeLogSecret(secret)
  }

  private allocateId(preferred?: string, presetId?: string | null, name?: string): string {
    const taken = (id: string) => this.entries.has(id) || this.creatingIds.has(id)
    if (preferred) {
      if (taken(preferred)) {
        throw new HostError('invalid_params', `Provider "${preferred}" already exists.`)
      }
      return preferred
    }
    // Config sync matches providers by id, so one added on another computer must not get the same.
    const base = slugifyProviderId(presetId || name || 'provider')
    for (;;) {
      const candidate = `${base}-${randomUUID().slice(0, 8)}`
      if (!taken(candidate)) return candidate
    }
  }

  async create(input: ProviderCreateInput): Promise<ModelProvider> {
    if (this.entries.size >= PROVIDER_MAX_COUNT) {
      throw new HostError(
        'invalid_params',
        `At most ${PROVIDER_MAX_COUNT} providers are supported.`,
      )
    }
    const preset = input.presetId ? this.findPreset(input.presetId) : null
    const normalizedEndpoints = normalizeProviderEndpoints(input.endpoints)
    const isLocal = isLocalEndpoints(normalizedEndpoints)
    const now = this.now()
    const apiKey = input.apiKey?.trim() || null
<<<<<<< HEAD
    const headers = resolveHeaders({ ...preset?.headers, ...input.headers }, {})
    // IDs travel with every reference to this provider, even where no name is displayed.
    const name = providerNameMask({ ...input, apiKey, headers })(input.name)
    const id = this.allocateId(
      input.id,
      preset?.id ?? input.presetId,
      name === input.name ? name : 'provider',
    )
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
=======
    const addresses = providerKeyAddresses(normalizedEndpoints)
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)

    if (apiKey) {
      addLogSecret(apiKey)
      this.creatingIds.add(id)
      try {
        await this.deps.saveSecretKey(id, apiKey, addresses)
      } finally {
        this.creatingIds.delete(id)
      }
      this.secretKeys.set(id, apiKey)
      this.keyAddresses.set(id, addresses)
    }

    const models: ProviderModel[] = input.models
      ? structuredClone([...input.models])
      : preset
        ? presetModelsToProviderModels(preset.models)
        : []

    const resolvedRoute = preset
      ? inferPresetRoute(preset, normalizedEndpoints, input.routeId)
      : null
    const endpointsModified =
      preset && !isLocal ? !this.isPresetStandardEndpoints(preset, normalizedEndpoints) : false

    const stored: StoredProvider = {
      id,
      name,
      icon: input.icon ?? preset?.icon ?? (isLocal ? 'local' : 'custom'),
      kind: isLocal ? 'local' : preset ? 'preset' : 'custom',
      presetId: preset ? preset.id : (input.presetId ?? null),
      ...(resolvedRoute
        ? { routeId: resolvedRoute.id }
        : input.routeId
          ? { routeId: input.routeId }
          : {}),
      ...(endpointsModified ? { endpointsModified: true } : {}),
      ...(preset ? { presetEndpoints: presetListsEndpoints(preset, input.endpoints) } : {}),
      followPresetUpdates: input.followPresetUpdates ?? Boolean(preset),
      endpoints: normalizedEndpoints,
      // 本机反代（如 Magpie / CLIProxy / OneAPI）可能要求 Bearer / x-api-key 鉴权，
      // 仅当未提供密钥且未显式指定 authKind 时才默认 none，避免强清本地反代令牌。
      authKind: input.authKind ?? preset?.authKind ?? (isLocal && !apiKey ? 'none' : 'bearer'),
      headers,
      // A key of a provider that was here before is not for the addresses of this one.
      ...(!apiKey && this.secretKeys.has(id) ? { held: { keyOrigins: [] } } : {}),
      currency: input.currency !== undefined ? input.currency : (preset?.currency ?? null),
      balanceSpec: isLocal
        ? null
        : cloneBalanceSpec(
            ownBalanceSpec(
              input.balanceSpec !== undefined ? input.balanceSpec : preset?.balance,
              input.endpoints,
              preset,
            ),
          ),
      balance: null,
      quotaSpec: input.quotaSpec !== undefined ? cloneQuotaSpec(input.quotaSpec) : null,
      budget: input.budget ?? null,
      status: defaultStatus(),
      models,
      ...(input.modelsPicked === true ? { modelsPicked: true } : {}),
      createdAt: now,
      updatedAt: now,
    }

    try {
      maskProviderSecretsInLogs(stored)
      this.entries.set(id, stored)
      this.pendingRemovalNotify.delete(id)
      this.bumpConfigGeneration(id)
      await this.persist()
    } catch (error) {
      this.entries.delete(id)
      this.configGeneration.delete(id)
      if (apiKey) {
        this.secretKeys.delete(id)
        this.keyAddresses.delete(id)
        await this.deps.saveSecretKey(id, null).catch(() => {})
      }
      throw error
    }

    this.notify()
    return this.toPublicView(stored)
  }

  async update(providerId: string, patch: ProviderUpdatePatch): Promise<ModelProvider> {
    const result = await this.runSerializedWrite(async () => {
      const current = this.entries.get(providerId)
      if (!current) throw new HostError('not_found', `Provider "${providerId}" was not found.`)

      const heldQueries = this.heldQueries.get(providerId)
      const movedQueries = patch.endpoints
        ? moveEndpointQueries(
            normalizeProviderEndpoints(patch.endpoints),
            current.endpoints,
            heldQueries,
          )
        : undefined
      const nextEndpoints = movedQueries?.endpoints ?? current.endpoints
      const isLocal = isLocalEndpoints(nextEndpoints)
      const preset = current.presetId ? this.findPreset(current.presetId) : null
      const inferredRoute = preset
        ? inferPresetRoute(
            preset,
            nextEndpoints,
            patch.routeId !== undefined ? patch.routeId : current.routeId,
          )
        : null
      const nextRouteId =
        patch.routeId !== undefined
          ? patch.routeId
          : patch.endpoints && preset
            ? (inferredRoute?.id ?? null)
            : (current.routeId ?? null)
      const nextEndpointsModified =
        patch.endpoints && preset && !isLocal
          ? !this.isPresetStandardEndpoints(preset, nextEndpoints)
          : (current.endpointsModified ?? false)

      const nextAuthKind = patch.authKind ?? current.authKind
      let held = current.held
      let nextHeaders = patch.headers
        ? resolveHeaders(patch.headers, current.headers)
        : current.headers
      if (patch.endpoints) {
        // Saving an address does not authorize sending stored credentials to a new host.
        const rows = Object.entries(nextHeaders)
        const retained = ([name, value]: [string, string]) =>
          current.headers[name] === value && isSensitiveProviderHeader(name, value)
        const moved = holdCredentials(
          {
            ...current,
            headers: sensitiveHeaders(current.headers),
            retainedHeaders: Object.fromEntries(rows.filter(retained)),
          },
          nextEndpoints,
          preset,
          current.vendorOrigins,
        )
        held = moved.held
        const supplied = rows.filter((row) => !retained(row))
        const replaced = new Set(supplied.map(([name]) => name.toLowerCase()))
        nextHeaders = Object.fromEntries([
          ...Object.entries(moved.headers).filter(([name]) => !replaced.has(name.toLowerCase())),
          ...supplied,
        ])
      }
      const endpointsChanged = !sameEndpoints(current.endpoints, nextEndpoints)
      const authKindChanged = nextAuthKind !== current.authKind
      const headersChanged = !sameStringMap(current.headers, nextHeaders)
      const connectionConfigChanged = endpointsChanged || authKindChanged || headersChanged

      const balanceSpec = resolveBalanceSpec(patch.balanceSpec, current.balanceSpec)
      const nextBalanceSpec = isLocal ? null : ownBalanceSpec(balanceSpec, nextEndpoints, preset)
      const balanceSpecChanged = !sameBalanceSpec(current.balanceSpec, nextBalanceSpec)

<<<<<<< HEAD
      const updated: StoredProvider = {
        ...cloneProvider(current),
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
      const nextEntry: StoredProvider = {
        ...cloneProvider(current),
=======
      const nextEntry: StoredProvider = {
        ...(patch.models !== undefined
          ? withProviderModels(cloneProvider(current), structuredClone([...patch.models]))
          : cloneProvider(current)),
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
        routeId: nextRouteId,
        endpointsModified: nextEndpointsModified,
        ...(patch.endpoints
          ? { presetEndpoints: preset !== null && presetListsEndpoints(preset, nextEndpoints) }
          : {}),
        ...(patch.followPresetUpdates !== undefined
          ? { followPresetUpdates: patch.followPresetUpdates }
          : {}),
        endpoints: nextEndpoints,
        authKind: nextAuthKind,
        headers: { ...nextHeaders },
<<<<<<< HEAD
        held,
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
=======
        ...(headersReentered(current.headers, nextHeaders)
          ? { headerAddresses: undefined }
          : keptHeaderAddresses(current, nextEndpoints)),
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
        ...(patch.currency !== undefined ? { currency: patch.currency } : {}),
        ...(patch.budget !== undefined
          ? { budget: patch.budget ? { ...patch.budget } : null }
          : {}),
<<<<<<< HEAD
        ...(patch.models !== undefined
          ? {
              models: structuredClone([...patch.models]),
              removedModels: removedByUser(current, patch.models),
            }
          : {}),
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
        ...(patch.models !== undefined ? { models: structuredClone([...patch.models]) } : {}),
=======
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
        kind:
          isLocal && current.kind !== 'plugin'
            ? 'local'
            : current.kind === 'local' && !isLocal
              ? 'custom'
              : current.kind,
        balanceSpec: nextBalanceSpec,
        balance: isLocal || balanceSpecChanged || connectionConfigChanged ? null : current.balance,
        quotaSpec:
          patch.quotaSpec !== undefined
            ? cloneQuotaSpec(patch.quotaSpec)
            : cloneQuotaSpec(current.quotaSpec),
        updatedAt: this.now(),
      }

      if (patch.endpoints) clearChangedProbes(updated.status, current.endpoints, nextEndpoints)
      updated.name = providerNameMask(current, updated, {
        apiKey: this.secretKeys.get(providerId),
        endpoints: heldQueries,
      })(updated.name)
      if (headersChanged || endpointsChanged || balanceSpecChanged)
        maskProviderSecretsInLogs(updated)
      await this.writeProviderUpdate(updated, movedQueries?.queries)
      if (connectionConfigChanged) {
        this.invalidateConnectionCache(providerId)
      }
      return updated
    })
    this.notify()
    return this.toPublicView(result)
  }

  async setKey(providerId: string, apiKey: string): Promise<ModelProvider> {
    const current = this.entries.get(providerId)
    if (!current) throw new HostError('not_found', `Provider "${providerId}" was not found.`)

    const trimmed = apiKey.trim()
    const origins = keyOriginsOf(current.endpoints)
    const preset = current.presetId ? this.findPreset(current.presetId) : null
    const prevSecret = this.secretKeys.get(providerId)
    const prevAddresses = this.keyAddresses.get(providerId) ?? []
    const prevBalance = current.balance ? structuredClone(current.balance) : null
    const prevUpdatedAt = current.updatedAt
    // The addresses it was entered for, even when a sync changes them while it is being saved.
    const addresses = providerKeyAddresses(current.endpoints)
    addLogSecret(trimmed)
    await this.deps.saveSecretKey(providerId, trimmed, addresses)

    let updated: StoredProvider
    try {
      updated = await this.runSerializedWrite(async () => {
        const latest = this.entries.get(providerId)
        if (!latest) {
          throw new HostError('not_found', `Provider "${providerId}" was not found.`)
        }
        const nextEntry: StoredProvider = {
          ...cloneProvider(latest),
          name: providerNameMask(
            { apiKey: prevSecret },
            { apiKey: this.secretKeys.get(providerId) },
            { apiKey: trimmed },
          )(latest.name),
          // The address may have changed while the key store was writing.
          held: mayGoTo(origins, latest.endpoints, preset, current.vendorOrigins)
            ? keyGiven(latest)
            : { ...latest.held, keyOrigins: origins },
          // Auto-switch local proxies from `none` to `bearer` when a key is added later.
          authKind: latest.authKind === 'none' ? 'bearer' : latest.authKind,
          balance: null,
          updatedAt: this.now(),
        }
        delete nextEntry.waitingForKey
        await this.writeEntriesSnapshot(this.withEntry(providerId, nextEntry))
        const currentSecret = this.secretKeys.get(providerId)
        this.secretKeys.set(providerId, trimmed)
        this.keyAddresses.set(providerId, addresses)
        if (prevSecret && prevSecret !== trimmed) this.releaseLogSecret(prevSecret)
        if (currentSecret && currentSecret !== trimmed && currentSecret !== prevSecret) {
          this.releaseLogSecret(currentSecret)
        }
        this.entries.set(providerId, nextEntry)
        this.invalidateConnectionCache(providerId)
        return nextEntry
      })
    } catch (error) {
      const stillPresent = this.entries.has(providerId)
      const rollbackKey = stillPresent ? (prevSecret ?? null) : null
      await this.deps.saveSecretKey(providerId, rollbackKey, prevAddresses).catch(() => {})
      if (stillPresent) {
        if (prevSecret !== undefined) {
          addLogSecret(prevSecret)
          this.secretKeys.set(providerId, prevSecret)
          this.keyAddresses.set(providerId, prevAddresses)
        } else {
          this.secretKeys.delete(providerId)
        }
        const latest = this.entries.get(providerId)
        if (latest === current) {
          latest.balance = prevBalance
          latest.updatedAt = prevUpdatedAt
        }
      } else {
        this.secretKeys.delete(providerId)
        if (prevSecret) this.releaseLogSecret(prevSecret)
      }
      throw error
    }

    this.notify()
    return this.toPublicView(updated)
  }

  /**
   * Uses the saved key, and the headers that hold one, with `endpoints` from now on. They have to
   * be the provider's own still: the user confirmed what they were shown.
   */
  async confirmKey(providerId: string, endpoints: ProviderEndpoints): Promise<ModelProvider> {
    const current = this.entries.get(providerId)
    if (!current) throw new HostError('not_found', `Provider "${providerId}" was not found.`)
    if (!sameEndpoints(current.endpoints, endpoints)) {
      throw new HostError('invalid_params', t('modelProviders.addressChanged'))
    }
    const confirmed = providerKeyAddresses(current.endpoints)
    const secret = this.secretKeys.get(providerId)
    if (secret !== undefined) {
      const addresses = [
        ...new Set([...(this.keyAddresses.get(providerId) ?? []), ...confirmed]),
      ].sort()
      await this.deps.saveSecretKey(providerId, secret, addresses)
      if (this.secretKeys.get(providerId) === secret) this.keyAddresses.set(providerId, addresses)
    }
    const updated = await this.runSerializedWrite(async () => {
      const latest = this.entries.get(providerId)
      if (!latest) throw new HostError('not_found', `Provider "${providerId}" was not found.`)
      if (latest.headerAddresses === undefined) return latest
      const nextEntry: StoredProvider = {
        ...cloneProvider(latest),
        headerAddresses: [...new Set([...latest.headerAddresses, ...confirmed])].sort(),
      }
      await this.writeEntriesSnapshot(this.withEntry(providerId, nextEntry))
      this.entries.set(providerId, nextEntry)
      return nextEntry
    })
    this.invalidateConnectionCache(providerId)
    this.notify()
    return this.toPublicView(updated)
  }

  async clearKey(providerId: string): Promise<ModelProvider> {
    const current = this.entries.get(providerId)
    if (!current) throw new HostError('not_found', `Provider "${providerId}" was not found.`)

    const prevSecret = this.secretKeys.get(providerId)
    const prevAddresses = this.keyAddresses.get(providerId) ?? []
    const prevBalance = current.balance ? structuredClone(current.balance) : null
    const prevUpdatedAt = current.updatedAt
    await this.deps.saveSecretKey(providerId, null)

    let updated: StoredProvider
    try {
      updated = await this.runSerializedWrite(async () => {
        const latest = this.entries.get(providerId)
        if (!latest) {
          throw new HostError('not_found', `Provider "${providerId}" was not found.`)
        }
        const nextEntry: StoredProvider = {
          ...cloneProvider(latest),
          name: providerNameMask(
            { apiKey: prevSecret },
            { apiKey: this.secretKeys.get(providerId) },
          )(latest.name),
          held: keyGiven(latest),
          balance: null,
          updatedAt: this.now(),
        }
        delete nextEntry.waitingForKey
        await this.writeEntriesSnapshot(this.withEntry(providerId, nextEntry))
        const currentSecret = this.secretKeys.get(providerId)
        this.secretKeys.delete(providerId)
        this.keyAddresses.delete(providerId)
        if (prevSecret) this.releaseLogSecret(prevSecret)
        if (currentSecret && currentSecret !== prevSecret) this.releaseLogSecret(currentSecret)
        this.entries.set(providerId, nextEntry)
        this.invalidateConnectionCache(providerId)
        return nextEntry
      })
    } catch (error) {
      const stillPresent = this.entries.has(providerId)
      if (stillPresent) {
        if (prevSecret !== undefined) {
          await this.deps.saveSecretKey(providerId, prevSecret, prevAddresses).catch(() => {})
          addLogSecret(prevSecret)
          this.secretKeys.set(providerId, prevSecret)
          this.keyAddresses.set(providerId, prevAddresses)
        }
        const latest = this.entries.get(providerId)
        if (latest === current) {
          latest.balance = prevBalance
          latest.updatedAt = prevUpdatedAt
        }
      } else {
        this.secretKeys.delete(providerId)
        if (prevSecret) this.releaseLogSecret(prevSecret)
      }
      throw error
    }

    this.notify()
    return this.toPublicView(updated)
  }

  async remove(providerId: string): Promise<void> {
    const prev = this.inFlightRemovals.get(providerId)
    const run = (prev ? prev.catch(() => {}) : Promise.resolve()).then(() =>
      this.removeOnce(providerId),
    )
    this.inFlightRemovals.set(providerId, run)
    try {
      await run
    } finally {
      if (this.inFlightRemovals.get(providerId) === run) {
        this.inFlightRemovals.delete(providerId)
      }
    }
  }

  private async removeOnce(providerId: string): Promise<void> {
    const existing = this.entries.get(providerId)
    if (existing) {
      this.entries.delete(providerId)
      try {
        await this.persist()
      } catch (error) {
        if (!this.entries.has(providerId)) {
          this.entries.set(providerId, existing)
        }
        throw error
      }
      this.modelsCheckedAt.delete(providerId)
      this.inFlightModelRefresh.delete(providerId)
      this.configGeneration.delete(providerId)
      this.pendingRemovalNotify.add(providerId)
    }

    // Always clear any stored secret even if metadata was already missing.
    this.heldQueries.delete(providerId)
    await this.deps.saveSecretKey(providerId, null, true)
    const prevSecret = this.secretKeys.get(providerId)
    this.secretKeys.delete(providerId)
    this.keyAddresses.delete(providerId)
    this.loadedAddresses.delete(providerId)
    if (prevSecret) this.releaseLogSecret(prevSecret)

    if (this.pendingRemovalNotify.delete(providerId)) {
      this.notify()
    }
  }

  /**
   * 应用来自云同步的脱敏模型服务商结构（无 API Key）：
   * - 若本机已存在同 ID 服务商：仅更新脱敏结构，完整保留本机已有 API Key 与本机敏感 Header，绝不清空或覆盖；
   *   地址变更后，用户确认或重新输入前不使用它们；
   * - 若本机不存在：写入脱敏后的服务商结构（无 API Key，自动呈现待补凭据状态）。
   */
  async syncUpsertStructure(
    item: HostSyncModelProviderItem,
  ): Promise<{ status: 'created' | 'updated' | 'skipped'; warning?: string }> {
    if (
      typeof item.id !== 'string' ||
      !PROVIDER_ID_RE.test(item.id) ||
      typeof item.name !== 'string' ||
      item.name.trim().length === 0
    ) {
      return {
        status: 'skipped',
        warning: `Skipped invalid synced model provider: ${String(item?.id)}`,
      }
    }

<<<<<<< HEAD
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
    const endpoints: ProviderEndpoints = {}
    for (const protocol of PROVIDER_PROTOCOLS) {
      const raw = item.endpoints?.[protocol]
      if (typeof raw === 'string' && raw.trim().length > 0) {
        endpoints[protocol] = normalizeProtocolEndpointUrl(sanitizeSyncEndpointUrl(raw), protocol)
      }
    }
    if (Object.keys(endpoints).length === 0) {
      return {
        status: 'skipped',
        warning: `Skipped synced model provider "${item.id}" without valid endpoints`,
      }
    }

    const remoteSafeHeaders: Record<string, string> = {}
    for (const [k, v] of Object.entries(item.headers ?? {})) {
      if (typeof v !== 'string' || isSensitiveHeader(k, v)) continue
      remoteSafeHeaders[k] = v
    }

    const isLocal = isLocalEndpoints(endpoints)
    const authKind: ProviderAuthKind = isProviderAuthKind(item.authKind)
      ? item.authKind
      : isLocal
        ? 'none'
        : 'bearer'
    const presetId =
      typeof item.presetId === 'string' && PROVIDER_ID_RE.test(item.presetId) ? item.presetId : null
    const icon =
      typeof item.icon === 'string' && PROVIDER_ID_RE.test(item.icon) ? item.icon : 'custom'
    const models: ProviderModel[] = Array.isArray(item.models)
      ? item.models
          .filter((m) => m && typeof m.id === 'string' && m.id.trim().length > 0)
          .map((m) => ({
            id: m.id,
            ...(m.name !== undefined ? { name: m.name } : {}),
            contextWindow: typeof m.contextWindow === 'number' ? m.contextWindow : null,
            ...(m.maxOutputTokens !== undefined ? { maxOutputTokens: m.maxOutputTokens } : {}),
            ...(m.reasoning !== undefined ? { reasoning: Boolean(m.reasoning) } : {}),
            ...(m.reasoningLevels !== undefined ? { reasoningLevels: [...m.reasoningLevels] } : {}),
            ...(m.protocols !== undefined ? { protocols: [...m.protocols] } : {}),
            price: m.price ? structuredClone(m.price) : null,
            enabled: Boolean(m.enabled),
            ...(m.recommended !== undefined ? { recommended: Boolean(m.recommended) } : {}),
            source:
              m.source === 'preset' || m.source === 'synced' || m.source === 'custom'
                ? m.source
                : 'custom',
          }))
      : []

=======
    const endpoints: ProviderEndpoints = {}
    for (const protocol of PROVIDER_PROTOCOLS) {
      const raw = item.endpoints?.[protocol]
      if (typeof raw === 'string' && raw.trim().length > 0) {
        endpoints[protocol] = normalizeProtocolEndpointUrl(sanitizeSyncEndpointUrl(raw), protocol)
      }
    }
    if (Object.keys(endpoints).length === 0) {
      return {
        status: 'skipped',
        warning: `Skipped synced model provider "${item.id}" without valid endpoints`,
      }
    }

    const remoteSafeHeaders: Record<string, string> = {}
    for (const [k, v] of Object.entries(item.headers ?? {})) {
      if (typeof v !== 'string' || isSensitiveHeader(k, v)) continue
      remoteSafeHeaders[k] = v
    }

    const isLocal = isLocalEndpoints(endpoints)
    const authKind: ProviderAuthKind = isProviderAuthKind(item.authKind)
      ? item.authKind
      : isLocal
        ? 'none'
        : 'bearer'
    const presetId =
      typeof item.presetId === 'string' && PROVIDER_ID_RE.test(item.presetId) ? item.presetId : null
    const preset = presetId ? this.findPreset(presetId) : null
    // Computers on 0.1.94 and earlier leave the mark out, so an address no preset has is the user's.
    const endpointsModified =
      typeof item.endpointsModified === 'boolean'
        ? item.endpointsModified
        : presetId !== null &&
          !isLocal &&
          !hasLegacyYuyuEndpoints(endpoints) &&
          !(preset && this.isPresetStandardEndpoints(preset, endpoints))
    const routeId =
      typeof item.routeId === 'string' && PROVIDER_ID_RE.test(item.routeId)
        ? item.routeId
        : preset
          ? (inferPresetRoute(preset, endpoints)?.id ?? null)
          : null
    const icon =
      typeof item.icon === 'string' && PROVIDER_ID_RE.test(item.icon) ? item.icon : 'custom'
    const models: ProviderModel[] = Array.isArray(item.models)
      ? item.models
          .filter((m) => m && typeof m.id === 'string' && m.id.trim().length > 0)
          .map((m) => ({
            id: m.id,
            ...(m.name !== undefined ? { name: m.name } : {}),
            contextWindow: typeof m.contextWindow === 'number' ? m.contextWindow : null,
            ...(m.maxOutputTokens !== undefined ? { maxOutputTokens: m.maxOutputTokens } : {}),
            ...(m.reasoning !== undefined ? { reasoning: Boolean(m.reasoning) } : {}),
            ...(m.reasoningLevels !== undefined ? { reasoningLevels: [...m.reasoningLevels] } : {}),
            ...(m.protocols !== undefined ? { protocols: [...m.protocols] } : {}),
            price: m.price ? structuredClone(m.price) : null,
            enabled: Boolean(m.enabled),
            ...(m.recommended !== undefined ? { recommended: Boolean(m.recommended) } : {}),
            source:
              m.source === 'preset' || m.source === 'synced' || m.source === 'custom'
                ? m.source
                : 'custom',
          }))
      : []

>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
    const result = await this.runSerializedWrite<{
      status: 'created' | 'updated' | 'skipped'
      warning?: string
    }>(async () => {
      const current = this.entries.get(item.id)
      const heldQueries = current && this.heldQueries.get(item.id)
      const name = providerNameMask(item, current, item.original, {
        apiKey: this.secretKeys.get(item.id),
        endpoints: heldQueries,
      })(item.name.trim())
      const input: ProviderEndpoints = {}
      for (const protocol of PROVIDER_PROTOCOLS) {
        const raw = item.endpoints?.[protocol]
        if (typeof raw === 'string' && raw.trim().length > 0) {
          const clean = sanitizeProviderUrl(raw)
          if (clean) input[protocol] = clean.url
        }
      }
      if (Object.keys(input).length === 0) {
        return {
          status: 'skipped',
          warning: `Skipped synced model provider "${item.id}" without valid endpoints`,
        }
      }

      const { endpoints, queries } = moveEndpointQueries(
        input,
        current?.endpoints ?? {},
        heldQueries,
        item.original?.endpoints,
      )
      const remoteSafeHeaders: Record<string, string> = {}
      for (const [k, v] of Object.entries(item.headers ?? {})) {
        if (typeof v !== 'string' || isSensitiveProviderHeader(k, v)) continue
        remoteSafeHeaders[k] = v
      }
      const presetId =
        typeof item.presetId === 'string' && PROVIDER_ID_RE.test(item.presetId)
          ? item.presetId
          : null
      const preset = presetId ? this.findPreset(presetId) : null
      // Headers that hold keys never upload, so the ones here stay, though like the key only for
      // the addresses they were given for.
      const known = current?.presetId === presetId ? (current.vendorOrigins ?? []) : []
      const vendorOrigins = [...new Set([...known, ...(item.presetOrigins ?? [])])]
      const { headers: keptHeaders, held } = holdCredentials(
        {
          // Nothing here says where a key that outlived its provider may go.
          endpoints: current?.endpoints ?? {},
          headers: sensitiveHeaders(current?.headers ?? {}),
          held: current?.held,
        },
        endpoints,
        preset,
        vendorOrigins,
      )
      const headers = {
        ...remoteSafeHeaders,
        ...(item.original ? sensitiveHeaders(item.original.headers) : keptHeaders),
      }
      const isLocal = isLocalEndpoints(endpoints)
      const authKind: ProviderAuthKind = isProviderAuthKind(item.authKind)
        ? item.authKind
        : isLocal
          ? 'none'
          : 'bearer'
      const icon =
        typeof item.icon === 'string' && PROVIDER_ID_RE.test(item.icon) ? item.icon : 'custom'
      const editedHere = current?.models.filter((model) => model.userModified) ?? []
      const models: ProviderModel[] = Array.isArray(item.models)
        ? item.models
            .filter((m) => m && typeof m.id === 'string' && m.id.trim().length > 0)
            .map((m) => ({
              id: m.id,
              ...(m.name !== undefined ? { name: m.name } : {}),
              contextWindow: typeof m.contextWindow === 'number' ? m.contextWindow : null,
              ...(m.maxOutputTokens !== undefined ? { maxOutputTokens: m.maxOutputTokens } : {}),
              ...(m.reasoning !== undefined ? { reasoning: Boolean(m.reasoning) } : {}),
              ...(m.reasoningLevels !== undefined
                ? { reasoningLevels: [...m.reasoningLevels] }
                : {}),
              ...(m.protocols !== undefined ? { protocols: [...m.protocols] } : {}),
              price: m.price ? structuredClone(m.price) : null,
              enabled: Boolean(m.enabled),
              ...(m.recommended !== undefined ? { recommended: Boolean(m.recommended) } : {}),
              // yuyu: versions before 0.2.2 do not say what their user edited.
              ...((
                item.editedModels
                  ? item.editedModels.includes(m.id)
                  : editedHere.some((own) => own.id === m.id && hasSameDetails(own, m))
              )
                ? { userModified: true }
                : {}),
              source:
                m.source === 'preset' || m.source === 'synced' || m.source === 'custom'
                  ? m.source
                  : 'custom',
            }))
        : []
      // yuyu: what this computer found by itself never uploads, so the item says nothing about it.
      if (!item.original) {
        const listed = new Set(models.map(({ id }) => id))
        const { found } = modelsHere(current?.models ?? [])
        const own = current?.models.filter(({ id }) => found.has(id) && !listed.has(id)) ?? []
        models.push(...structuredClone(own.slice(0, PROVIDER_MAX_MODELS - models.length)))
      }

      const now = this.now()
      // yuyu: the cloud does not say whose addresses these are, so new ones are compared. The same
      // ones keep what is known here, such as that the user removed one of the preset's.
      const origin =
        current && current.presetId === presetId && sameEndpoints(current.endpoints, endpoints)
          ? {}
          : {
              endpointsModified: false,
              presetEndpoints: preset !== null && presetListsEndpoints(preset, endpoints),
              // The route picked before would bring its addresses back at the next start.
              routeId: preset ? (inferPresetRoute(preset, endpoints)?.id ?? null) : null,
            }
      if (current) {
        const nextKind: ProviderKind =
          isLocal && item.providerKind !== 'plugin'
            ? 'local'
            : item.providerKind === 'preset' ||
                item.providerKind === 'custom' ||
                item.providerKind === 'local' ||
                item.providerKind === 'plugin'
              ? item.providerKind
              : current.kind

        const connectionConfigChanged =
          !sameEndpoints(current.endpoints, endpoints) ||
          current.authKind !== authKind ||
          !sameStringMap(current.headers, headers)

        const updated: StoredProvider = {
          ...cloneProvider(current),
          name,
          icon,
          kind: nextKind,
          presetId,
<<<<<<< HEAD
          ...origin,
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
=======
          routeId,
          endpointsModified,
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
          followPresetUpdates: Boolean(item.followPresetUpdates),
          endpoints,
          authKind,
<<<<<<< HEAD
          headers,
          held,
          vendorOrigins,
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
          headers: mergedHeaders,
=======
          headers: mergedHeaders,
          ...keptHeaderAddresses(current, endpoints),
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
          currency: typeof item.currency === 'string' ? item.currency : null,
          budget: item.budget ? { ...item.budget } : null,
          models,
<<<<<<< HEAD
          removedModels: undefined,
          balanceSpec: isLocal
            ? null
            : ownBalanceSpec(
                // yuyu: an address typed for the balance is for the relay that was here.
                mayGoTo(keyOriginsOf(current.endpoints), endpoints, preset, vendorOrigins)
                  ? current.balanceSpec
                  : preset?.balance,
                endpoints,
                preset,
              ),
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
          balanceSpec: isLocal ? null : current.balanceSpec,
=======
          ...(item.modelsPicked === true ? { modelsPicked: true } : {}),
          balanceSpec: isLocal ? null : current.balanceSpec,
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
          balance: isLocal || connectionConfigChanged ? null : current.balance,
          updatedAt: now,
        }
        clearChangedProbes(updated.status, current.endpoints, endpoints)
        maskProviderSecretsInLogs(updated)
        await this.writeProviderUpdate(updated, queries)
        if (connectionConfigChanged) {
          this.invalidateConnectionCache(item.id)
        }
        return { status: 'updated' }
      }

      if (this.entries.size >= PROVIDER_MAX_COUNT) {
        return {
          status: 'skipped',
          warning: `Skipped synced model provider "${item.id}": provider limit reached`,
        }
      }

      const kind: ProviderKind =
        isLocal && item.providerKind !== 'plugin'
          ? 'local'
          : item.providerKind === 'preset' ||
              item.providerKind === 'custom' ||
              item.providerKind === 'local' ||
              item.providerKind === 'plugin'
            ? item.providerKind
            : preset
              ? 'preset'
              : 'custom'

      const created: StoredProvider = {
        id: item.id,
        name,
        icon,
        kind,
        presetId,
<<<<<<< HEAD
        ...origin,
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
=======
        ...(routeId ? { routeId } : {}),
        ...(endpointsModified ? { endpointsModified: true } : {}),
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
        followPresetUpdates: Boolean(item.followPresetUpdates),
        endpoints,
        authKind,
        headers,
        held,
        vendorOrigins,
        currency: typeof item.currency === 'string' ? item.currency : (preset?.currency ?? null),
        balanceSpec: isLocal
          ? null
          : cloneBalanceSpec(ownBalanceSpec(preset?.balance, endpoints, preset)),
        balance: null,
        budget: item.budget ? { ...item.budget } : null,
        status: defaultStatus(),
        models,
        ...(item.modelsPicked === true ? { modelsPicked: true } : {}),
        createdAt: now,
        updatedAt: now,
      }
      maskProviderSecretsInLogs(created)
      await this.writeEntriesSnapshot(this.withEntry(item.id, created))
      this.entries.set(item.id, created)
      this.pendingRemovalNotify.delete(item.id)
      this.bumpConfigGeneration(item.id)
      return { status: 'created' }
    })
    if (result.status !== 'skipped') this.notify()
    return result
  }

<<<<<<< HEAD
  /** Sync has a key but no evidence it belongs here. Only its waiting status reaches the host. */
  async syncHoldKey(providerId: string, waiting: boolean): Promise<void> {
    const entry = this.entries.get(providerId)
    if (!entry || this.secretKeys.has(providerId) || Boolean(entry.waitingForKey) === waiting)
      return
    if (waiting) entry.waitingForKey = true
    else delete entry.waitingForKey
    await this.persist()
    this.notify()
  }

  /** yuyu: Sync stored a key that was given for the addresses the provider has here now. */
  async syncKeyGiven(providerId: string): Promise<void> {
    const entry = this.entries.get(providerId)
    if (!entry?.held?.keyOrigins && !entry?.waitingForKey) return
    delete entry.waitingForKey
    this.entries.set(providerId, { ...entry, held: keyGiven(entry) })
    this.invalidateConnectionCache(providerId)
    await this.persist()
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
=======
  /**
   * Gives a provider another id and moves its key there. The old id must not keep the key, which
   * would go to the address of whichever provider takes that id next, so a key that cannot be
   * moved leaves everything as it was.
   */
  async move(fromId: string, toId: string): Promise<void> {
    if (!PROVIDER_ID_RE.test(toId) || this.entries.has(toId)) {
      throw new HostError('invalid_params', `Provider id "${toId}" cannot be used.`)
    }
    await this.runSerializedWrite(async () => {
      const current = this.entries.get(fromId)
      if (!current) throw new HostError('not_found', `Provider "${fromId}" was not found.`)
      if (!this.secretKeysHydrated) {
        throw new HostError('unavailable', 'The provider keys are not loaded yet.')
      }
      const secret = this.secretKeys.get(fromId)
      const addresses = this.keyAddresses.get(fromId) ?? []
      const before = [...this.entries.values()].map(cloneProvider)
      const moved: StoredProvider = { ...cloneProvider(current), id: toId, updatedAt: this.now() }
      try {
        if (secret !== undefined) await this.deps.saveSecretKey(toId, secret, addresses)
        await this.writeEntriesSnapshot(
          before.map((entry) => (entry.id === fromId ? moved : entry)),
        )
        if (secret !== undefined) await this.deps.saveSecretKey(fromId, null)
      } catch (error) {
        await this.writeEntriesSnapshot(before).catch(() => {})
        if (secret !== undefined) {
          // The old key first: the provider is back under its old id.
          await this.deps.saveSecretKey(fromId, secret, addresses).catch(() => {})
          await this.deps.saveSecretKey(toId, null).catch(() => {})
        }
        throw error
      }
      const entries = [...this.entries.values()]
      this.entries.clear()
      for (const entry of entries) {
        if (entry.id === fromId) this.entries.set(toId, moved)
        else this.entries.set(entry.id, entry)
      }
      this.secretKeys.delete(fromId)
      this.keyAddresses.delete(fromId)
      this.loadedAddresses.delete(fromId)
      if (secret !== undefined) {
        this.secretKeys.set(toId, secret)
        this.keyAddresses.set(toId, addresses)
      }
      this.modelsCheckedAt.delete(fromId)
      this.inFlightModelRefresh.delete(fromId)
      this.configGeneration.delete(fromId)
      this.bumpConfigGeneration(toId)
    })
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
    this.notify()
  }

  /** 移除远端同步删除的模型服务商结构，并按安全规范清理对应孤儿密钥与广播刷新。 */
  async syncRemoveStructure(providerId: string): Promise<boolean> {
    if (!this.entries.has(providerId) && !this.pendingRemovalNotify.has(providerId)) return false
    await this.remove(providerId)
    return true
  }

  // A test can probe several addresses with the same credentials. Only the stored preset
  // can authorize another origin, never a preset selected by the caller for this test.
  private canReuseTestCredentials(
    stored: StoredProvider,
    input: ProviderTestInput,
    preset: ProviderPreset | null,
  ): boolean {
    const origins = keyOriginsOf(stored.endpoints)
    const allowed = (targets: ProviderEndpoints) =>
      mayGoTo(origins, targets, preset, stored.vendorOrigins)
    if (input.endpoints && !allowed(input.endpoints)) return false
    return !input.baseUrl || allowed({ chat: input.baseUrl })
  }

  async test(input: ProviderTestInput): Promise<ProviderTestResult> {
    const existing = input.providerId ? this.entries.get(input.providerId) : undefined
    if (input.providerId && !existing) {
      throw new HostError('not_found', `Provider "${input.providerId}" was not found.`)
    }
    const startGeneration = existing ? this.getConfigGeneration(existing.id) : null
    const startBalanceSpec = existing ? cloneBalanceSpec(existing.balanceSpec) : null
    const presetId = existing ? existing.presetId : input.presetId
    const preset = presetId ? this.findPreset(presetId) : null
    const reusable =
      existing && this.canReuseTestCredentials(existing, input, preset) ? existing : undefined
    const storedApiKey = reusable ? this.usableKey(reusable) : null
    const endpoints = input.endpoints
      ? resolveEndpoints(normalizeProviderEndpoints(input.endpoints), reusable?.endpoints)
      : input.baseUrl
        ? {}
        : (existing?.endpoints ?? {})
    const balanceSpec = resolveBalanceSpec(
      input.balanceSpec,
      existing ? reusable?.balanceSpec : preset?.balance,
    )
    const isLocal = input.baseUrl ? isLoopbackUrl(input.baseUrl) : isLocalEndpoints(endpoints)
    const apiKey = input.apiKey !== undefined ? input.apiKey?.trim() || null : storedApiKey
    const authKind =
      input.authKind ?? existing?.authKind ?? (isLocal && !apiKey ? 'none' : 'bearer')
    const headers = input.headers
      ? resolveHeaders(input.headers, reusable?.headers ?? {})
      : { ...reusable?.headers }
    maskProviderSecretsInLogs({ headers, endpoints, baseUrl: input.baseUrl, balanceSpec })
    const overridesConnection = Boolean(
      existing &&
      (!reusable ||
        input.baseUrl !== undefined ||
        (input.endpoints !== undefined && !sameEndpoints(endpoints, existing.endpoints)) ||
        (input.authKind !== undefined && input.authKind !== existing.authKind) ||
        (input.headers !== undefined && !sameStringMap(headers, existing.headers)) ||
        (input.apiKey !== undefined && apiKey !== storedApiKey)),
    )
    const overridesBalanceSpec = Boolean(
      existing &&
      input.balanceSpec !== undefined &&
      !sameBalanceSpec(balanceSpec, existing.balanceSpec),
    )

    if (existing) {
      const urls = input.baseUrl ? [input.baseUrl] : providerKeyAddresses(endpoints)
      const usesKey = input.apiKey === undefined && storedApiKey !== null
      const usesHeaders = input.headers === undefined && hasSensitiveHeaders(existing.headers)
      const headerAddresses = existing.headerAddresses ?? providerKeyAddresses(existing.endpoints)
      if (
        (usesKey && !this.coversUrls(existing, this.keyAddresses.get(existing.id) ?? [], urls)) ||
        (usesHeaders && !this.coversUrls(existing, headerAddresses, urls))
      ) {
        throw unconfirmedKeyError(existing.name)
      }
    }

    if (apiKey) addLogSecret(apiKey)
    const result = await testProviderConnection({
      ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
      endpoints,
      balanceSpec,
      authKind,
      headers,
      apiKey,
      modelId: input.modelId,
      ...(!overridesConnection && reusable ? { preferredModels: reusable.models } : {}),
      probeMode: input.probeMode,
      fetch: this.fetchFn,
    })

    // Optionally read balance on a passing non-local connection test so Add dialog / Detail view show it immediately.
    const balanceEndpoints: ProviderEndpoints =
      Object.keys(endpoints).length > 0
        ? endpoints
        : (result.detectedEndpoints ?? (input.baseUrl ? { chat: input.baseUrl } : {}))
    const hasNonGeminiEndpoint = Boolean(
      endpoints.anthropic || endpoints.chat || endpoints.responses || input.baseUrl,
    )
    const shouldAutoDetectBalance =
      balanceSpec?.reader === 'auto' ||
      (Boolean(existing) &&
        balanceSpec === null &&
        input.balanceSpec === undefined &&
        !preset?.noBalanceApi &&
        hasNonGeminiEndpoint)
    const testStillCurrent =
      !existing ||
      overridesConnection ||
      (!this.stopped &&
        this.entries.has(existing.id) &&
        this.getConfigGeneration(existing.id) === startGeneration)
    let balance: ProviderBalance | null | undefined
    let detectedBalanceSpec: ProviderBalanceSpec | null = null
    // A detection that could not ask says nothing about whether the provider has a balance endpoint.
    let detectionFailed = false
    if (
      testStillCurrent &&
      result.outcome === 'ok' &&
      !result.isLocal &&
      (balanceSpec || shouldAutoDetectBalance) &&
      mayReadBalance(
        balanceSpec,
        reusable?.endpoints ?? balanceEndpoints,
        preset,
        reusable?.vendorOrigins,
      ) &&
      (apiKey || authKind === 'none')
    ) {
      try {
        if (shouldAutoDetectBalance) {
          const detected = await detectProviderBalance(
            {
              isLocal: false,
              endpoints: balanceEndpoints,
              authKind,
              balanceSpec,
              currency: existing?.currency ?? preset?.currency ?? null,
              headers,
            },
            apiKey,
            this.fetchFn,
            this.now(),
          )
          if (detected !== null && detected.spec !== null) {
            balance = detected.balance
            detectedBalanceSpec = detected.spec
            result.balance = detected.balance
            result.detectedBalanceSpec = detected.spec
          }
          detectionFailed = detected !== null && detected.spec === null
        } else if (balanceSpec) {
          balance = await readProviderBalance(
            {
              isLocal: false,
              endpoints: balanceEndpoints,
              authKind,
              balanceSpec,
              currency: existing?.currency ?? preset?.currency ?? null,
              headers,
            },
            apiKey,
            this.fetchFn,
            this.now(),
          )
          if (balance && (balance.total !== null || balance.unlimited)) {
            result.balance = balance
          }
        }
      } catch {
        // Balance lookup is best-effort and must not fail a passing connection test.
        detectionFailed = true
      }
      // A provider not saved yet keeps the spec its test settled, so say when nothing was.
      if (shouldAutoDetectBalance && detectionFailed) result.balanceDetectionFailed = true
    }

    const effectiveQuotaSpec =
      input.quotaSpec !== undefined ? input.quotaSpec : (reusable?.quotaSpec ?? null)
    if (effectiveQuotaSpec && effectiveQuotaSpec.mode !== 'off') {
      const quotaEndpoints: ProviderEndpoints =
        Object.keys(endpoints).length > 0
          ? endpoints
          : (result.detectedEndpoints ?? (input.baseUrl ? { chat: input.baseUrl } : {}))
      try {
        const quotaProbe = await probeProviderQuota(
          {
            providerId: existing?.id,
            name: existing?.name,
            endpoints: quotaEndpoints,
            authKind,
            headers,
            quotaSpec: effectiveQuotaSpec,
            baseUrl: input.baseUrl,
          },
          apiKey,
          this.fetchFn,
          this.now(),
        )
        if (quotaProbe) result.quotaProbe = quotaProbe
      } catch {
        // Quota probing is best-effort and must not fail a passing connection test.
      }
    }

    if (existing && !overridesConnection) {
      const current = this.entries.get(existing.id)
      if (current && !this.stopped && this.getConfigGeneration(existing.id) === startGeneration) {
        const checkedAt = this.now()
        const state: ProviderStatus['state'] =
          result.outcome === 'ok'
            ? 'connected'
            : result.outcome === 'auth_error'
              ? 'auth_error'
              : result.outcome === 'unreachable'
                ? 'unreachable'
                : 'error'
        current.status = {
          state,
          checkedAt,
          latencyMs: result.latencyMs,
          error: state === 'connected' ? null : result.message,
          errorKind: state === 'connected' ? null : (result.errorKind ?? null),
          httpStatus: result.httpStatus ?? null,
          ...(result.protocols ? { protocols: result.protocols } : {}),
          ...((result.codexCatalog ?? current.status.codexCatalog) ? { codexCatalog: true } : {}),
        }
        const balanceSpecMatches =
          !overridesBalanceSpec && sameBalanceSpec(current.balanceSpec, startBalanceSpec)
        if (balanceSpecMatches) {
          if (
            detectedBalanceSpec &&
            (!current.balanceSpec || current.balanceSpec.reader === 'auto')
          ) {
            current.balanceSpec = cloneBalanceSpec(detectedBalanceSpec)
          } else if (
            shouldAutoDetectBalance &&
            !detectedBalanceSpec &&
            !detectionFailed &&
            (result.outcome === 'ok' || result.outcome === 'no_models_endpoint') &&
            current.balanceSpec?.reader === 'auto'
          ) {
            current.balanceSpec = null
          }
          const hasValidExistingBalance =
            current.balance !== null &&
            (current.balance.total !== null || current.balance.unlimited === true)
          if (
            balance &&
            (balance.total !== null || balance.unlimited || !hasValidExistingBalance)
          ) {
            current.balance = balance
          }
        }
        if (
          result.outcome === 'ok' &&
          input.probeMode !== 'minimal_request' &&
          input.endpoints === undefined &&
          input.baseUrl === undefined
        ) {
          this.modelsCheckedAt.set(current.id, checkedAt)
          const merged = mergeUpstreamModels(current.models, result.models, {
            isLocal: isLocalEndpoints(current.endpoints),
            isLocalPreset: preset?.category === 'local',
            presetId: current.presetId,
            complete: result.modelsComplete !== false,
<<<<<<< HEAD
            ...(current.followPresetUpdates && preset ? { presetModels: preset.models } : {}),
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
=======
            cleared: providerModelsCleared(current),
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
          })
          if (merged.changed) {
            current.models = merged.models
            current.updatedAt = checkedAt
          }
        }
        await this.persist()
        this.notify()
      }
    }
    return clientTestResult(result)
  }

  async refreshBalance(providerId: string): Promise<ProviderBalance | null> {
    const current = this.entries.get(providerId)
    if (!current) throw new HostError('not_found', `Provider "${providerId}" was not found.`)
    const view = this.toHostView(current)
    const preset = current.presetId ? this.findPreset(current.presetId) : null
    if (view.isLocal || !view.balanceSpec) return null
<<<<<<< HEAD
    if (!mayReadBalance(view.balanceSpec, view.endpoints, preset, current.vendorOrigins))
      return null
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
=======
    this.assertNotHeld(current)
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)

    const generation = this.getConfigGeneration(providerId)
    const balanceSpecSnapshot = cloneBalanceSpec(current.balanceSpec)
    const apiKey = this.getSecretKey(providerId)
    const now = this.now()
    let balance: ProviderBalance | null
    let detectedSpec: ProviderBalanceSpec | null = null
    if (view.balanceSpec.reader === 'auto') {
      const detected = await detectProviderBalance(view, apiKey, this.fetchFn, now)
      if (detected !== null && detected.spec !== null) {
        detectedSpec = detected.spec
        balance = detected.balance
      } else {
        balance = {
          total: null,
          currency: view.balanceSpec.currency ?? view.currency ?? 'USD',
          fetchedAt: now,
          error: detected?.error ?? NO_BALANCE_ENDPOINT_ERROR,
        }
      }
    } else {
      balance = await readProviderBalance(view, apiKey, this.fetchFn, now)
    }

    const latest = this.entries.get(providerId)
    if (
      !latest ||
      this.stopped ||
      this.getConfigGeneration(providerId) !== generation ||
      !sameBalanceSpec(latest.balanceSpec, balanceSpecSnapshot)
    ) {
      return latest?.balance ? structuredClone(latest.balance) : null
    }

    if (detectedSpec) {
      latest.balanceSpec = cloneBalanceSpec(detectedSpec)
    }
    latest.balance = balance
    await this.persist()
    this.notify()
    return balance
  }

  async syncModels(providerId: string): Promise<ProviderSyncModelsResult> {
    const current = this.entries.get(providerId)
    if (!current) throw new HostError('not_found', `Provider "${providerId}" was not found.`)
    this.assertNotHeld(current)
    const generation = this.getConfigGeneration(providerId)
    const apiKey = this.getSecretKey(providerId)
    const probe = await fetchProviderModels({
      endpoints: { ...current.endpoints },
      balanceSpec: current.balanceSpec,
      authKind: current.authKind,
      headers: { ...current.headers },
      apiKey,
      fetch: this.fetchFn,
    })

    if (probe.outcome !== 'ok') {
      throw new HostError(
        'unavailable',
        probe.message ?? 'Could not fetch /v1/models from provider.',
      )
    }

    const latest = this.entries.get(providerId)
    if (!latest) throw new HostError('not_found', `Provider "${providerId}" was not found.`)
    if (this.stopped || this.getConfigGeneration(providerId) !== generation) {
      throw new HostError('unavailable', 'Provider configuration changed while syncing models.')
    }

    const checkedAt = this.now()
    this.modelsCheckedAt.set(providerId, checkedAt)

    const catalogComplete = probe.modelsComplete !== false
    const upstreamIds = new Set(probe.models.map((model) => model.id))
    const currentIds = new Set(latest.models.map((model) => model.id))

    const added = probe.models.filter((model) => !currentIds.has(model.id))
    const missing: string[] = []
    const unchanged: string[] = []
    for (const model of latest.models) {
      if (upstreamIds.has(model.id)) {
        unchanged.push(model.id)
      } else if (catalogComplete) {
        missing.push(model.id)
      }
    }

    // Flag missing models in state so UI reflects them immediately even before removal.
    let flaggedChanged = false
    for (const model of latest.models) {
      if (upstreamIds.has(model.id)) {
        if (model.missingUpstream) {
          delete model.missingUpstream
          flaggedChanged = true
        }
      } else if (catalogComplete && !model.missingUpstream) {
        model.missingUpstream = true
        flaggedChanged = true
      }
    }
    // `/v1/models` sync never probes inference routes, so preserve existing per-protocol probe
    // results instead of overwriting verified `unsupported`/`error`/`ok` states.
    latest.status = {
      state: 'connected',
      checkedAt,
      latencyMs: probe.latencyMs,
      error: null,
      errorKind: null,
      httpStatus: probe.httpStatus ?? 200,
      ...(latest.status.protocols ? { protocols: latest.status.protocols } : {}),
      ...((probe.codexCatalog ?? latest.status.codexCatalog) ? { codexCatalog: true } : {}),
    }
    if (flaggedChanged) {
      latest.updatedAt = checkedAt
    }
    await this.persist()
    this.notify()

    return {
      providerId,
      upstreamCount: probe.models.length,
      added,
      missing,
      unchanged,
      modelsComplete: catalogComplete,
    }
  }

  async applyModelSync(input: ProviderSyncApplyInput): Promise<ModelProvider> {
    const updated = await this.runSerializedWrite(async () => {
      const current = this.entries.get(input.providerId)
      if (!current)
        throw new HostError('not_found', `Provider "${input.providerId}" was not found.`)

      const removeSet = new Set(input.remove ?? [])
      const nextModels = current.models.filter((model) => !removeSet.has(model.id))
      const existingIds = new Set(nextModels.map((model) => model.id))

      for (const model of input.add ?? []) {
        if (!existingIds.has(model.id)) {
          // A selection made by the user syncs even when the listing marked it as new.
          nextModels.push({ ...structuredClone(model), isNew: undefined })
          existingIds.add(model.id)
        }
      }

      // Taking away the last ticked model must not offer all the unticked ones instead.
      const lastTickedRemoved =
        current.models.some((m) => m.enabled) && !nextModels.some((m) => m.enabled)
      const nextEntry: StoredProvider = {
        ...cloneProvider(current),
        models: nextModels,
<<<<<<< HEAD
        removedModels: removedByUser(current, nextModels),
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
=======
        ...(lastTickedRemoved ? { modelsPicked: true } : {}),
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
        updatedAt: this.now(),
      }
      await this.writeEntriesSnapshot(this.withEntry(input.providerId, nextEntry))
      this.entries.set(input.providerId, nextEntry)
      return nextEntry
    })
    this.notify()
    return this.toPublicView(updated)
  }

  /**
   * Refreshes upstream `/v1/models` for selected (or all) providers using per-provider freshness
   * cooldowns and in-flight deduplication, persisting and notifying only when models or reachability
   * actually changed.
   */
  async refreshModels(input?: ProviderRefreshModelsInput): Promise<ProviderRefreshModelsResult> {
    if (this.stopped) return { updatedIds: [] }
    const force = input?.force === true
    const targetIds = input?.providerIds
      ? [...new Set(input.providerIds)].filter((id) => this.entries.has(id))
      : [...this.entries.keys()]
    if (targetIds.length === 0) return { updatedIds: [] }

    const results = await Promise.allSettled(
      targetIds.map(async (providerId) => {
        const updated = await this.refreshSingleProviderModels(providerId, force)
        return updated ? providerId : null
      }),
    )

    const updatedIds: string[] = []
    for (const res of results) {
      if (res.status === 'fulfilled' && res.value !== null) {
        updatedIds.push(res.value)
      }
    }
    return { updatedIds }
  }

  /**
   * Routing avoids a protocol whose last test ran out of time, which one slow moment would
   * otherwise settle until the user tests by hand. A session asks once a run: a protocol that
   * never answers takes its full time again.
   */
  async retestTimedOut(providerId: string): Promise<void> {
    const entry = this.entries.get(providerId)
    if (!entry || !timedOutProtocol(entry) || this.retestedTimeouts.has(providerId)) return
    this.retestedTimeouts.add(providerId)
    await this.test({ providerId }).catch((error: unknown) =>
      this.log('warn', `Could not test ${providerId} again: ${String(error)}`),
    )
  }

  private refreshSingleProviderModels(providerId: string, force: boolean): Promise<boolean> {
    const entry = this.entries.get(providerId)
    if (!entry) return Promise.resolve(false)
    const generation = this.getConfigGeneration(providerId)
    const existingTask = this.inFlightModelRefresh.get(providerId)
    if (existingTask && existingTask.generation === generation) {
      return existingTask.promise
    }

    const isLocal = isLocalEndpoints(entry.endpoints)
    const freshMs = isLocal ? LOCAL_MODELS_FRESH_MS : REMOTE_MODELS_FRESH_MS
    const lastChecked = this.modelsCheckedAt.get(providerId) ?? 0
    if (!force && lastChecked > 0 && this.now() - lastChecked < freshMs) {
      return Promise.resolve(false)
    }

    // A listing does not ask the protocols; a local gateway is listed too often to test each time.
    const promise =
      timedOutProtocol(entry) && !isLocal
        ? this.test({ providerId }).then(() => {
            if (this.getConfigGeneration(providerId) === generation) {
              this.modelsCheckedAt.set(providerId, this.now())
            }
            return true
          })
        : this.runSingleProviderModelsRefresh(providerId, generation)
    const inFlight = { generation, promise }
    this.inFlightModelRefresh.set(providerId, inFlight)
    return promise.finally(() => {
      if (this.inFlightModelRefresh.get(providerId) === inFlight) {
        this.inFlightModelRefresh.delete(providerId)
      }
    })
  }

  private async runSingleProviderModelsRefresh(
    providerId: string,
    generation: number,
  ): Promise<boolean> {
    const snapshot = this.entries.get(providerId)
    if (!snapshot || this.getConfigGeneration(providerId) !== generation) return false
    if (this.isHeld(snapshot)) return false
    const endpointsSnapshot = { ...snapshot.endpoints }
    const isLocal = isLocalEndpoints(endpointsSnapshot)
    const apiKey = this.getSecretKey(providerId)
    const authKind = snapshot.authKind
    const headers = { ...snapshot.headers }

    const probe = await fetchProviderModels({
      endpoints: endpointsSnapshot,
      balanceSpec: snapshot.balanceSpec,
      authKind,
      headers,
      apiKey,
      fetch: this.fetchFn,
    })

    const current = this.entries.get(providerId)
    // Skip applying stale probe results (and avoid stamping freshness) if the provider's
    // endpoints, auth configuration, or API key changed while the request was in flight.
    if (!current || this.stopped || this.getConfigGeneration(providerId) !== generation) {
      return false
    }

    const checkedAt = this.now()
    this.modelsCheckedAt.set(providerId, checkedAt)

    if (probe.outcome === 'ok') {
      const preset = current.presetId ? this.findPreset(current.presetId) : null
      const merged = mergeUpstreamModels(current.models, probe.models, {
        isLocal: isLocalEndpoints(current.endpoints),
        isLocalPreset: preset?.category === 'local',
        presetId: current.presetId,
        complete: probe.modelsComplete !== false,
<<<<<<< HEAD
        ...(current.followPresetUpdates && preset ? { presetModels: preset.models } : {}),
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
=======
        cleared: providerModelsCleared(current),
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
      })
      const statusChanged =
        current.status.state !== 'connected' ||
        (probe.codexCatalog === true && !current.status.codexCatalog)
      if (!merged.changed && !statusChanged) {
        return false
      }
      if (merged.changed) {
        current.models = merged.models
        current.updatedAt = checkedAt
      }
      if (statusChanged) {
        current.status = {
          state: 'connected',
          checkedAt,
          latencyMs: probe.latencyMs,
          error: null,
          errorKind: null,
          httpStatus: probe.httpStatus ?? 200,
          ...(current.status.protocols ? { protocols: current.status.protocols } : {}),
          ...((probe.codexCatalog ?? current.status.codexCatalog) ? { codexCatalog: true } : {}),
        }
      }
      await this.persist()
      this.notify()
      return true
    }

    if (probe.outcome === 'unreachable' && isLocal && current.status.state !== 'unreachable') {
      current.status = {
        state: 'unreachable',
        checkedAt,
        latencyMs: probe.latencyMs,
        error: probe.message,
        errorKind: probe.errorKind ?? 'not_running',
        httpStatus: null,
        ...(current.status.protocols ? { protocols: current.status.protocols } : {}),
      }
      await this.persist()
      this.notify()
      return true
    }

    return false
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private notify(): void {
    for (const listener of this.listeners) listener()
  }

  private runSerializedWrite<T>(task: () => Promise<T>): Promise<T> {
    const next = this.writeQueue.then(task)
    this.writeQueue = next.then(
      () => {},
      () => {},
    )
    return next
  }

  private withEntry(providerId: string, entry: StoredProvider): StoredProvider[] {
    const providers: StoredProvider[] = []
    let replaced = false
    for (const [id, existing] of this.entries) {
      if (id === providerId) {
        providers.push(cloneProvider(entry))
        replaced = true
      } else {
        providers.push(cloneProvider(existing))
      }
    }
    if (!replaced) {
      providers.push(cloneProvider(entry))
    }
    return providers
  }

  private async writeEntriesSnapshot(providers: StoredProvider[]): Promise<void> {
    const snapshot: StoredProvidersFile = {
      version: STORE_VERSION,
      checkedProviderKeys: true,
      providers,
    }
    if (this.fileProblem) throw new Error(`providers.json: ${this.fileProblem}`)
    this.landed = false
    await writeAtomicJson(this.providersFile, stamped(this.providersFile, snapshot))
    this.landed = true
  }

  private async persist(): Promise<void> {
    if (this.fileProblem) return
    await this.runSerializedWrite(async () => {
      await this.writeEntriesSnapshot([...this.entries.values()].map(cloneProvider))
    })
  }

  async flush(): Promise<void> {
    await this.writeQueue
  }

  /** Resolves to whether the file holds all that memory does, after another try if it did not. */
  async flushWritten(): Promise<boolean> {
    await this.writeQueue
    if (!this.landed) await this.persist().catch(() => {})
    return this.landed
  }
}
