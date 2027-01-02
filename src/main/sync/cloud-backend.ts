// 官方 Yuyu 云端加密密文库后端客户端：实现 SyncStorageBackend 契约，
// 对接 `<accountUrl>/api/v1/sync` REST 接口并清晰处理 403/409/410/412 等业务响应。

import { ACCOUNT_URL } from '@shared/account-api'
import {
  CONFIG_SYNC_SCHEMA_VERSION,
  encodeSyncItemId,
  isConfigSyncDomain,
  isOwnRelaySyncBackendId,
  type ConfigSyncDomain,
  type SyncDeleteResult,
  type SyncPutResult,
  type SyncRemoteGetResult,
  type SyncRemoteItemMeta,
  type SyncRemoteStatus,
  type SyncStorageBackend,
} from '@shared/config-sync'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text'

const DEFAULT_TIMEOUT_MS = 30_000
/** Largest ciphertext the official cloud takes for one item. */
export const MAX_SYNC_CIPHERTEXT_BYTES = 2 * 1024 * 1024
const MAX_RETRIES = 3
const DEFAULT_RETRY_AFTER_MS = 5_000
const MAX_RETRY_AFTER_MS = 60_000

export type SyncBackendErrorCode =
  | 'pro_required'
  | 'unauthorized'
  /** The signed-in account is no longer the one the request was made for. */
  | 'account_changed'
  | 'vault_erased'
  | 'sync_disabled'
  | 'etag_mismatch'
  | 'vault_generation_mismatch'
  | 'reset_unsupported'
  | 'key_mismatch'
  | 'quota_exceeded'
  | 'blob_missing'
  | 'blob_pending'
  | 'unavailable'
  | 'http_error'
  | 'network'
  | 'aborted'
  /** This computer could not save what sync needs on its own disk. */
  | 'write_failed'
  /** The system's keychain is locked or missing, and sync goes on once it opens. */
  | 'keyring_unavailable'

export class SyncBackendError extends Error {
  readonly code: SyncBackendErrorCode
  readonly status?: number
  readonly currentEtag?: string | null
  readonly serverGeneration?: number

  constructor(
    code: SyncBackendErrorCode,
    message: string,
    extra: { status?: number; currentEtag?: string | null; serverGeneration?: number } = {},
  ) {
    super(message)
    this.name = 'SyncBackendError'
    this.code = code
    this.status = extra.status
    this.currentEtag = extra.currentEtag
    this.serverGeneration = extra.serverGeneration
  }
}

/** What a log may say about an error: its messages can carry paths, names or item IDs. */
export function syncErrorKind(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  if (typeof code === 'string') return code
  return error instanceof Error ? error.name : 'unknown'
}

export interface YuyuCloudSyncBackendOptions {
  /** 可选自定义后端 ID（默认 `'kettu-cloud'`；自建 Relay 使用 `'own-relay'`）。 */
  id?: string
  /** 账号服务基地址，默认 `ACCOUNT_URL`。 */
  accountUrl?: string
  /** 可选直接指定同步 API 基地址（如自建 Relay 的 `${ownRelayUrl}/v1/sync`），覆盖 `accountUrl`。 */
  syncBaseUrl?: string
  /**
   * The account every request is made for. Set for the official cloud only, which checks it
   * against the token; a self-hosted relay has no accounts.
   */
  accountId?: string
  /**
   * The bearer token to send: the account's access token, or a self-hosted relay's access key.
   * `refused` is a token the service just rejected, which must not be returned again.
   */
  getAccessToken: (refused?: string) => Promise<string | null>
  /** 当前安装设备的稳定标识，随写请求透传至 `X-Sync-Device-Id`。 */
  deviceId?: string
  /** 可注入自定义 fetch 以便测试、代理或自签证书 TLS Pin 校验适配。 */
  fetch?: typeof fetch
  /** Limit for one whole request, including reading its body. */
  timeoutMs?: number
  /** Waits between retries; tests replace it. */
  sleep?: (ms: number) => Promise<void>
}

interface ParsedBody {
  error?: string
  code?: string
  message?: string
  currentEtag?: string | null
  etag?: string | null
  vaultGeneration?: number
  serverGeneration?: number
  keyId?: string | null
  usedBytes?: number
  quotaBytes?: number | null
  revision?: number
  updatedAt?: number
}

interface SyncResponse {
  status: number
  ok: boolean
  headers: Headers
  bytes: Uint8Array
}

interface SyncRequestInit {
  method: string
  headers?: Record<string, string>
  body?: Uint8Array<ArrayBuffer>
}

/** Etags are compared bare: the JSON bodies carry them unquoted and the `ETag` header quoted. */
function normalizeEtag(raw: string | null | undefined): string | null {
  if (!raw) return null
  const bare = raw
    .trim()
    .replace(/^W\//, '')
    .replace(/^"(.*)"$/, '$1')
  return bare.length > 0 ? bare : null
}

function quoteEtag(etag: string): string {
  return `"${normalizeEtag(etag) ?? ''}"`
}

function parseIntHeader(headers: Headers, name: string, fallback = 0): number {
  const raw = headers.get(name)
  if (!raw) return fallback
  const n = Number(raw)
  return Number.isFinite(n) ? Math.trunc(n) : fallback
}

function readJson(response: SyncResponse): ParsedBody | null {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(response.bytes)) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as ParsedBody) : null
  } catch {
    return null
  }
}

function errorTag(body: ParsedBody | null): string {
  return String(body?.error ?? body?.code ?? '').toLowerCase()
}

function isProRequired(status: number, tag: string): boolean {
  return status === 403 && (tag === 'pro_required' || tag === 'subscription_required')
}

function isRetryable(status: number, tag: string): boolean {
  if (status === 503) return tag !== 'sync_disabled'
  return status === 429 || status === 504
}

function retryDelay(headers: Headers): number {
  const seconds = Number(headers.get('Retry-After') ?? '')
  if (!Number.isFinite(seconds) || seconds <= 0) return DEFAULT_RETRY_AFTER_MS
  return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS)
}

/** 复制为独立的 ArrayBuffer 视图，确保严格类型下可直接作为 fetch BodyInit 传入。 */
function toFetchBody(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength))
  copy.set(bytes)
  return copy
}

/** Rejects as soon as `signal` aborts, whether or not `work` ever settles. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = (): void => reject(new Error('aborted'))
    if (signal.aborted) {
      work.catch(() => {})
      stop()
      return
    }
    signal.addEventListener('abort', stop, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}

export class YuyuCloudSyncBackend implements SyncStorageBackend {
  readonly id: string
  private readonly syncBaseUrl: string
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly lifetime = new AbortController()

  constructor(private readonly options: YuyuCloudSyncBackendOptions) {
    this.id = options.id ?? 'kettu-cloud'
    if (options.syncBaseUrl) {
      this.syncBaseUrl = options.syncBaseUrl.replace(/\/+$/, '')
    } else {
      const base = (options.accountUrl ?? ACCOUNT_URL).replace(/\/+$/, '')
      this.syncBaseUrl = `${base}/api/v1/sync`
    }
    this.fetchImpl = options.fetch ?? fetch
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  }

  abort(): void {
    this.lifetime.abort()
  }

  private checkAborted(): void {
    if (this.lifetime.signal.aborted) {
      throw new SyncBackendError('aborted', 'Cloud sync was stopped')
    }
  }

  private checkAllowed(canSend?: () => boolean, signal?: AbortSignal): void {
    this.checkAborted()
    if (signal?.aborted || (canSend && !canSend())) {
      throw new SyncBackendError('aborted', 'Cloud sync was stopped')
    }
  }

  /** Sends one request and reads its whole body within the time limit. */
  private async send(path: string, init: SyncRequestInit, token: string): Promise<SyncResponse> {
    const controller = new AbortController()
    const stop = (): void => controller.abort()
    this.lifetime.signal.addEventListener('abort', stop, { once: true })
    const timer = setTimeout(stop, this.timeoutMs)
    try {
      const exchange = async (): Promise<SyncResponse> => {
        const response = await this.fetchImpl(`${this.syncBaseUrl}${path}`, {
          method: init.method,
          headers: {
            Authorization: `Bearer ${token}`,
            ...(this.options.accountId ? { 'X-Sync-Account': this.options.accountId } : {}),
            ...init.headers,
          },
          body: init.body,
          redirect: 'error',
          signal: controller.signal,
        })
        const bytes = new Uint8Array(await response.arrayBuffer())
        const declared = Number(response.headers.get('Content-Length') ?? NaN)
        if (
          Number.isFinite(declared) &&
          !response.headers.get('Content-Encoding') &&
          declared !== bytes.byteLength
        ) {
          throw new Error('The response ended early')
        }
        return { status: response.status, ok: response.ok, headers: response.headers, bytes }
      }
      return await untilAborted(exchange(), controller.signal)
    } catch (error) {
      this.checkAborted()
      const reason = controller.signal.aborted
        ? `no complete answer within ${this.timeoutMs} ms`
        : error instanceof Error
          ? error.message
          : String(error)
      throw new SyncBackendError('network', `Cloud sync request failed: ${reason}`)
    } finally {
      clearTimeout(timer)
      this.lifetime.signal.removeEventListener('abort', stop)
    }
  }

  private async token(
    refused: string | undefined,
    waitSignal: AbortSignal,
    canSend?: () => boolean,
    signal?: AbortSignal,
  ): Promise<string> {
    const token = await untilAborted(this.options.getAccessToken(refused), waitSignal).catch(
      (error: unknown) => {
        if (waitSignal.aborted) {
          throw new SyncBackendError('aborted', 'Cloud sync was stopped')
        }
        throw error
      },
    )
    this.checkAllowed(canSend, signal)
    if (!token || token === refused) {
      throw new SyncBackendError('unauthorized', `Missing ${PRODUCT_NAME} account access token`, {
        status: 401,
      })
    }
    return token
  }

  /** Sends a request, renewing a refused token once and waiting out a busy service. */
  private async request(
    path: string,
    init: SyncRequestInit,
    guard?: { canSend?: () => boolean; signal?: AbortSignal; onUnanswered?: () => void },
  ): Promise<SyncResponse> {
    const { canSend, signal } = guard ?? {}
    const waitSignal = signal
      ? AbortSignal.any([this.lifetime.signal, signal])
      : this.lifetime.signal
    this.checkAllowed(canSend, signal)
    let token = await this.token(undefined, waitSignal, canSend, signal)
    let renewed = false
    for (let retries = 0; ;) {
      this.checkAllowed(canSend, signal)
      const response = await this.send(path, init, token)
      if (response.ok) return response
      const body = readJson(response)
      const tag = errorTag(body)
      if (response.status === 401) {
        if (renewed) {
          throw new SyncBackendError('unauthorized', body?.message ?? 'Unauthorized', {
            status: 401,
          })
        }
        renewed = true
        this.checkAllowed(canSend, signal)
        token = await this.token(token, waitSignal, canSend, signal)
        continue
      }
      // A proxy timeout can follow a successful erase. Retrying would hide it behind a 409.
      if (path !== '/reset' && isRetryable(response.status, tag) && retries < MAX_RETRIES) {
        retries += 1
        // Too many requests are turned away; a proxy can also give up on one that arrived.
        if (response.status !== 429) guard?.onUnanswered?.()
        this.checkAllowed(canSend, signal)
        await untilAborted(this.sleep(retryDelay(response.headers)), waitSignal).catch(() => {})
        this.checkAllowed(canSend, signal)
        continue
      }
      this.throwIfFinal(response.status, tag, body)
      return response
    }
  }

  /** Errors that mean the same for every request: they stop the round, whatever it was doing. */
  private throwIfFinal(status: number, tag: string, body: ParsedBody | null): void {
    const message = body?.message ?? `Cloud sync failed with HTTP ${status}`
    if (tag === 'account_mismatch') {
      throw new SyncBackendError('account_changed', message, { status })
    }
    if (tag === 'vault_erased') throw new SyncBackendError('vault_erased', message, { status })
    if (tag === 'sync_disabled') throw new SyncBackendError('sync_disabled', message, { status })
    if (isRetryable(status, tag)) throw new SyncBackendError('unavailable', message, { status })
  }

  private failure(action: string, response: SyncResponse, body: ParsedBody | null): Error {
    if (isProRequired(response.status, errorTag(body))) {
      return new SyncBackendError(
        'pro_required',
        body?.message ?? 'Cloud sync is unavailable for this account.',
        {
          status: 403,
        },
      )
    }
    return new SyncBackendError(
      'http_error',
      body?.message ?? `Sync ${action} failed with HTTP ${response.status}`,
      { status: response.status },
    )
  }

  private itemPath(domain: ConfigSyncDomain, itemId: string): string {
    const wireItemId = encodeSyncItemId(itemId)
    return `/items/${encodeURIComponent(domain)}/${encodeURIComponent(wireItemId)}`
  }

  async status(): Promise<SyncRemoteStatus> {
    const res = await this.request('/status', { method: 'GET' })
    const body = readJson(res) as (Partial<SyncRemoteStatus> & ParsedBody) | null
    if (isProRequired(res.status, errorTag(body))) {
      return {
        enabled: false,
        proRequired: true,
        vaultGeneration: 0,
        cursor: 0,
        usedBytes: 0,
        quotaBytes: null,
      }
    }
    if (!res.ok || !body) throw this.failure('status', res, body)
    const fallbackCursor = isOwnRelaySyncBackendId(this.id) ? null : 0
    return {
      enabled: body.enabled ?? true,
      ...(body.proRequired ? { proRequired: true } : {}),
      vaultGeneration: typeof body.vaultGeneration === 'number' ? body.vaultGeneration : 1,
      cursor: typeof body.cursor === 'number' ? body.cursor : fallbackCursor,
      usedBytes: typeof body.usedBytes === 'number' ? body.usedBytes : 0,
      quotaBytes: typeof body.quotaBytes === 'number' ? body.quotaBytes : null,
      ...(typeof body.itemCount === 'number' ? { itemCount: body.itemCount } : {}),
      ...(body.keyId !== undefined ? { keyId: body.keyId } : {}),
    }
  }

  async list(
    params: { domain?: ConfigSyncDomain; since?: number; includeDeleted?: boolean } = {},
  ): Promise<{
    vaultGeneration: number
    nextCursor: number
    items: SyncRemoteItemMeta[]
    keyId?: string | null
  }> {
    const query = new URLSearchParams()
    if (params.domain) query.set('domain', params.domain)
    if (params.since !== undefined) query.set('since', String(params.since))
    if (params.includeDeleted) query.set('includeDeleted', '1')
    const suffix = query.toString() ? `?${query.toString()}` : ''
    const res = await this.request(`/items${suffix}`, { method: 'GET' })
    const body = readJson(res) as (ParsedBody & { nextCursor?: number; items?: unknown[] }) | null
    if (!res.ok || !body) throw this.failure('list', res, body)
    // A relay's list may be the only evidence of its progress. Never substitute our own.
    if (
      isOwnRelaySyncBackendId(this.id) &&
      (body.nextCursor === undefined ||
        !Number.isSafeInteger(body.nextCursor) ||
        body.nextCursor < 0)
    ) {
      throw new SyncBackendError('http_error', 'Missing or invalid relay sync cursor')
    }
    const items: SyncRemoteItemMeta[] = []
    for (const raw of Array.isArray(body.items) ? body.items : []) {
      if (!raw || typeof raw !== 'object') continue
      const entry = raw as Record<string, unknown>
      if (!isConfigSyncDomain(entry.domain) || typeof entry.itemId !== 'string') continue
      items.push({
        domain: entry.domain,
        itemId: entry.itemId,
        schemaVersion:
          typeof entry.schemaVersion === 'number'
            ? entry.schemaVersion
            : CONFIG_SYNC_SCHEMA_VERSION,
        etag: normalizeEtag(typeof entry.etag === 'string' ? entry.etag : null) ?? '',
        revision: typeof entry.revision === 'number' ? entry.revision : 0,
        updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : 0,
        deleted: Boolean(entry.deleted),
        sizeBytes: typeof entry.sizeBytes === 'number' ? entry.sizeBytes : 0,
        deviceId: typeof entry.deviceId === 'string' ? entry.deviceId : null,
      })
    }
    return {
      vaultGeneration: typeof body.vaultGeneration === 'number' ? body.vaultGeneration : 1,
      nextCursor: typeof body.nextCursor === 'number' ? body.nextCursor : (params.since ?? 0),
      items,
      ...(body.keyId !== undefined ? { keyId: body.keyId } : {}),
    }
  }

  async get(domain: ConfigSyncDomain, itemId: string): Promise<SyncRemoteGetResult> {
    const wireItemId = encodeSyncItemId(itemId)
    const res = await this.request(this.itemPath(domain, wireItemId), { method: 'GET' })
    const headers = res.headers

    if (!res.ok) {
      const body = readJson(res)
      if (res.status === 410) {
        return {
          deleted: true,
          revision: body?.revision ?? parseIntHeader(headers, 'X-Sync-Revision', 0),
          updatedAt: body?.updatedAt ?? parseIntHeader(headers, 'X-Sync-Updated-At', 0),
          etag: normalizeEtag(body?.etag ?? headers.get('ETag')),
        }
      }
      if (res.status === 404) {
        if (errorTag(body) === 'blob_missing') {
          throw new SyncBackendError('blob_missing', 'The cloud lost this item', { status: 404 })
        }
        return null
      }
      throw this.failure('get', res, body)
    }

    let ciphertext = res.bytes
    let body: (ParsedBody & Record<string, unknown>) | null = null
    if ((headers.get('Content-Type') ?? '').toLowerCase().includes('application/json')) {
      body = readJson(res) as (ParsedBody & Record<string, unknown>) | null
      if (typeof body?.ciphertext !== 'string') throw this.failure('get', res, null)
      ciphertext = new Uint8Array(Buffer.from(body.ciphertext, 'base64'))
    }
    return {
      deleted: false,
      domain,
      itemId: wireItemId,
      schemaVersion:
        typeof body?.schemaVersion === 'number'
          ? body.schemaVersion
          : parseIntHeader(headers, 'X-Sync-Schema-Version', CONFIG_SYNC_SCHEMA_VERSION),
      vaultGeneration:
        body?.vaultGeneration ?? parseIntHeader(headers, 'X-Sync-Vault-Generation', 1),
      etag: normalizeEtag(body?.etag ?? headers.get('ETag')) ?? '',
      revision: body?.revision ?? parseIntHeader(headers, 'X-Sync-Revision', 0),
      updatedAt: body?.updatedAt ?? parseIntHeader(headers, 'X-Sync-Updated-At', 0),
      ciphertext,
      deviceId:
        typeof body?.deviceId === 'string' ? body.deviceId : headers.get('X-Sync-Device-Id'),
    }
  }

  async put(params: {
    domain: ConfigSyncDomain
    itemId: string
    schemaVersion: number
    vaultGeneration: number
    ciphertext: Uint8Array
    ifMatch?: string
    ifNoneMatch?: '*'
    deviceId?: string
    keyId?: string
    canWrite?: () => boolean
    signal?: AbortSignal
    onUnanswered?: () => void
  }): Promise<SyncPutResult> {
    if (this.options.accountId && params.ciphertext.byteLength > MAX_SYNC_CIPHERTEXT_BYTES) {
      return { ok: false, reason: 'item_too_large' }
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/octet-stream',
      'X-Sync-Schema-Version': String(params.schemaVersion),
      'X-Sync-Vault-Generation': String(params.vaultGeneration),
    }
    if (params.keyId) headers['X-Sync-Key-Id'] = params.keyId
    if (params.ifMatch) headers['If-Match'] = quoteEtag(params.ifMatch)
    if (params.ifNoneMatch) headers['If-None-Match'] = params.ifNoneMatch
    const deviceId = params.deviceId ?? this.options.deviceId
    if (deviceId) headers['X-Sync-Device-Id'] = deviceId

    const res = await this.request(
      this.itemPath(params.domain, params.itemId),
      {
        method: 'PUT',
        headers,
        body: toFetchBody(params.ciphertext),
      },
      {
        canSend: params.canWrite,
        signal: params.signal,
        onUnanswered: params.onUnanswered,
      },
    )
    const body = readJson(res)
    if (!res.ok) {
      const tag = errorTag(body)
      if (isProRequired(res.status, tag)) return { ok: false, reason: 'pro_required' }
      const shared = this.preconditionFailure(res, body)
      if (shared) return shared
      if (tag === 'item_limit_exceeded') return { ok: false, reason: 'item_limit' }
      if (tag === 'storage_quota_exceeded' || tag === 'quota_exceeded') {
        return {
          ok: false,
          reason: 'quota_exceeded',
          usedBytes: body?.usedBytes,
          quotaBytes: body?.quotaBytes,
        }
      }
      if (res.status === 507) return { ok: false, reason: 'store_full' }
      // A proxy in front of the service refuses a large body with an error tag of its own.
      if (res.status === 413) return { ok: false, reason: 'item_too_large' }
      if (res.status === 400) return { ok: false, reason: 'invalid_request' }
      throw this.failure('put', res, body)
    }

    const etag = normalizeEtag(body?.etag ?? res.headers.get('ETag'))
    if (!etag) throw new SyncBackendError('network', 'Cloud sync answered without an etag')
    return {
      ok: true,
      etag,
      revision: body?.revision ?? parseIntHeader(res.headers, 'X-Sync-Revision', 0),
      updatedAt: body?.updatedAt ?? parseIntHeader(res.headers, 'X-Sync-Updated-At', Date.now()),
      vaultGeneration:
        body?.vaultGeneration ??
        parseIntHeader(res.headers, 'X-Sync-Vault-Generation', params.vaultGeneration),
      ...(typeof body?.usedBytes === 'number' ? { usedBytes: body.usedBytes } : {}),
    }
  }

  /** The refusals a conditional write and a conditional delete share. */
  private preconditionFailure(
    res: SyncResponse,
    body: ParsedBody | null,
  ):
    | { ok: false; reason: 'etag_mismatch'; currentEtag: string | null }
    | { ok: false; reason: 'vault_generation_mismatch'; serverGeneration: number }
    | { ok: false; reason: 'key_mismatch'; serverKeyId: string | null }
    | null {
    if (res.status === 412) {
      return {
        ok: false,
        reason: 'etag_mismatch',
        currentEtag: normalizeEtag(body?.currentEtag ?? body?.etag ?? res.headers.get('ETag')),
      }
    }
    if (res.status !== 409) return null
    const tag = errorTag(body)
    if (tag === 'key_mismatch') {
      return { ok: false, reason: 'key_mismatch', serverKeyId: body?.keyId ?? null }
    }
    const serverGeneration =
      body?.serverGeneration ??
      body?.vaultGeneration ??
      parseIntHeader(res.headers, 'X-Sync-Vault-Generation', 0)
    if (tag !== 'vault_generation_mismatch' && serverGeneration === 0) return null
    return { ok: false, reason: 'vault_generation_mismatch', serverGeneration }
  }

  async delete(params: {
    domain: ConfigSyncDomain
    itemId: string
    vaultGeneration: number
    ifMatch?: string
    keyId?: string
    canWrite?: () => boolean
    signal?: AbortSignal
  }): Promise<SyncDeleteResult> {
    const headers: Record<string, string> = {
      'X-Sync-Vault-Generation': String(params.vaultGeneration),
    }
    if (params.keyId) headers['X-Sync-Key-Id'] = params.keyId
    if (params.ifMatch) headers['If-Match'] = quoteEtag(params.ifMatch)
    if (this.options.deviceId) headers['X-Sync-Device-Id'] = this.options.deviceId

    const res = await this.request(
      this.itemPath(params.domain, params.itemId),
      {
        method: 'DELETE',
        headers,
      },
      { canSend: params.canWrite, signal: params.signal },
    )
    const body = readJson(res)
    if (!res.ok) {
      if (isProRequired(res.status, errorTag(body))) return { ok: false, reason: 'pro_required' }
      if (res.status === 404) return { ok: false, reason: 'not_found' }
      const shared = this.preconditionFailure(res, body)
      if (shared) return shared
      if (res.status === 400) return { ok: false, reason: 'invalid_request' }
      throw this.failure('delete', res, body)
    }
    const revision = body?.revision ?? parseIntHeader(res.headers, 'X-Sync-Revision', 0)
    if (revision === 0) {
      throw new SyncBackendError('network', 'Cloud sync answered without a revision')
    }
    return {
      ok: true,
      revision,
      updatedAt: body?.updatedAt ?? parseIntHeader(res.headers, 'X-Sync-Updated-At', Date.now()),
      vaultGeneration:
        body?.vaultGeneration ??
        parseIntHeader(res.headers, 'X-Sync-Vault-Generation', params.vaultGeneration),
      ...(typeof body?.usedBytes === 'number' ? { usedBytes: body.usedBytes } : {}),
    }
  }

  async reset(params: { vaultGeneration: number }): Promise<{
    vaultGeneration: number
    usedBytes: number
  }> {
    const res = await this.request('/reset', {
      method: 'POST',
      headers: { 'X-Sync-Vault-Generation': String(params.vaultGeneration) },
    })
    const body = readJson(res)
    if (res.status === 409) {
      throw new SyncBackendError(
        'vault_generation_mismatch',
        body?.message ?? 'The sync vault has changed',
        { status: 409, serverGeneration: body?.vaultGeneration },
      )
    }
    if (!res.ok || typeof body?.vaultGeneration !== 'number') {
      throw this.failure('reset', res, body)
    }
    return {
      vaultGeneration: body.vaultGeneration,
      usedBytes: typeof body.usedBytes === 'number' ? body.usedBytes : 0,
    }
  }
}
