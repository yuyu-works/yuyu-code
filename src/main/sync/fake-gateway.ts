// An in-memory stand-in for the account service's `/api/v1/sync`, behind the real
// `YuyuCloudSyncBackend`: tests replace only `fetch`.

import { createHash } from 'node:crypto'

const BASE = 'https://code.example.test'
const MAX_ITEM_BYTES = 2 * 1024 * 1024
const RECORD_OVERHEAD = 512

interface StoredItem {
  domain: string
  itemId: string
  schemaVersion: number
  etag: string
  revision: number
  updatedAt: number
  deleted: boolean
  deviceId: string | null
  blob: Uint8Array
}

interface VaultData {
  generation: number
  revision: number
  keyId: string | null
  items: Map<string, StoredItem>
}

export interface GatewayRequest {
  /** The account the token belongs to. */
  account: string
  method: string
  path: string
  /** `status`, `list`, `get`, `put`, `delete` or `reset`. */
  step: string
  headers: Record<string, string>
}

export interface GatewayFault {
  status: number
  error?: string
  extra?: Record<string, unknown>
  headers?: Record<string, string>
  /** Handle the request first and answer with the fault, as when the reply is lost. */
  afterApplying?: boolean
  /** Cut the reply's body short. */
  truncate?: boolean
}

function bare(tag: string): string {
  return tag.trim().replace(/^W\//, '').replace(/^"|"$/g, '')
}

export class FakeSyncGateway {
  readonly baseUrl = BASE
  readonly requests: GatewayRequest[] = []
  readonly revoked = new Set<string>()
  offline = false
  quotaBytes = 1024 ** 3
  maxItems = 20_000
  now = (): number => Date.now()
  /** Runs before a request is handled. */
  before: ((request: GatewayRequest) => Promise<void> | void) | null = null
  /** Answers a request with an error instead of, or after, handling it. */
  fault: ((request: GatewayRequest) => GatewayFault | null | undefined) | null = null

  private readonly vaults = new Map<string, VaultData>()

  tokenOf(account: string): string {
    return `token-${account}`
  }

  vault(account: string): VaultData {
    let vault = this.vaults.get(account)
    if (!vault) {
      vault = this.emptyVault(Math.floor(this.now() / 1000))
      this.vaults.set(account, vault)
    }
    return vault
  }

  private emptyVault(generation: number): VaultData {
    return { generation, revision: 0, keyId: null, items: new Map() }
  }

  /** The writes one account's vault took, as `PUT <item>` and `DELETE <item>`. */
  writes(account: string, domain = 'commands-roles'): string[] {
    return this.requests
      .filter((entry) => entry.account === account && /put|delete|reset/.test(entry.step))
      .filter((entry) => entry.step === 'reset' || entry.path.includes(`/items/${domain}/`))
      .map((entry) =>
        entry.step === 'reset'
          ? 'RESET'
          : `${entry.method} ${decodeURIComponent(entry.path.split('/').pop() ?? '')}`,
      )
  }

  live(account: string, domain = 'commands-roles'): string[] {
    return [...this.vault(account).items.values()]
      .filter((item) => item.domain === domain && !item.deleted)
      .map((item) => item.itemId)
  }

  item(account: string, text: string): StoredItem {
    const found = [...this.vault(account).items.values()].find((item) => item.itemId.includes(text))
    if (!found) throw new Error(`No stored item matches ${text}`)
    return found
  }

  snapshot(account: string): VaultData {
    const vault = this.vault(account)
    return {
      ...vault,
      items: new Map([...vault.items].map(([key, item]) => [key, { ...item }])),
    }
  }

  restore(account: string, data: VaultData): void {
    this.vaults.set(account, {
      ...data,
      items: new Map([...data.items].map(([key, item]) => [key, { ...item }])),
    })
  }

  /** Replaces a vault with an empty one, as a reset or a lost store does. */
  renew(account: string, generation?: number): number {
    const next =
      generation ?? Math.max(this.vault(account).generation + 1, Math.floor(this.now() / 1000))
    this.vaults.set(account, this.emptyVault(next))
    return next
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.toString())
    const headers = Object.fromEntries(new Headers(init?.headers).entries())
    const method = init?.method ?? 'GET'
    const path = url.pathname.replace('/api/v1/sync', '')
    const account = (headers.authorization ?? '').replace('Bearer token-', '')
    const step =
      path === '/status'
        ? 'status'
        : path === '/reset'
          ? 'reset'
          : path === '/items'
            ? 'list'
            : method.toLowerCase()
    const request: GatewayRequest = { account, method, path, step, headers }
    if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    await this.before?.(request)
    if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    if (this.offline) throw new TypeError('fetch failed')
    this.requests.push(request)

    const fault = this.fault?.(request)
    if (fault && !fault.afterApplying && !fault.truncate) return this.faultResponse(fault)
    const response = this.handle(request, url, init?.body)
    if (fault?.truncate) {
      const bytes = new Uint8Array(await response.arrayBuffer())
      const cut = new Headers(response.headers)
      cut.set('Content-Length', String(bytes.byteLength))
      return new Response(bytes.slice(0, Math.floor(bytes.byteLength / 2)), {
        status: response.status,
        headers: cut,
      })
    }
    return fault ? this.faultResponse(fault) : response
  }

  private faultResponse(fault: GatewayFault): Response {
    return this.json(
      fault.status,
      { error: fault.error ?? 'internal', message: 'fault', ...fault.extra },
      fault.headers,
    )
  }

  private json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', ...headers },
    })
  }

  private error(status: number, error: string, extra: Record<string, unknown> = {}): Response {
    return this.json(status, { error, message: error, ...extra })
  }

  private usedBytes(vault: VaultData): number {
    let used = 0
    for (const item of vault.items.values()) used += item.blob.byteLength + RECORD_OVERHEAD
    return used
  }

  private handle(request: GatewayRequest, url: URL, body: unknown): Response {
    const { account, step, headers } = request
    if (!account || this.revoked.has(account)) return this.error(401, 'invalid_token')
    if (!headers['x-sync-account']) return this.error(400, 'invalid_request')
    if (headers['x-sync-account'] !== account) return this.error(409, 'account_mismatch')

    const vault = this.vault(account)
    if (step === 'status') {
      return this.json(200, {
        enabled: true,
        vaultGeneration: vault.generation,
        keyId: vault.keyId,
        cursor: vault.revision,
        usedBytes: this.usedBytes(vault),
        quotaBytes: this.quotaBytes,
        itemCount: [...vault.items.values()].filter((item) => !item.deleted).length,
        updatedAt: this.now(),
      })
    }
    if (step === 'list') {
      const since = Number(url.searchParams.get('since') ?? 0)
      const items = [...vault.items.values()]
        .filter((item) => item.revision > since)
        .sort((a, b) => a.revision - b.revision)
        .map(({ blob, ...meta }) => ({ ...meta, sizeBytes: blob.byteLength }))
      return this.json(200, {
        vaultGeneration: vault.generation,
        keyId: vault.keyId,
        nextCursor: vault.revision,
        items,
      })
    }
    const generation = headers['x-sync-vault-generation']
    if (step === 'reset') {
      if (!generation) return this.error(400, 'invalid_request')
      if (Number(generation) !== vault.generation) {
        return this.error(409, 'vault_generation_mismatch', { vaultGeneration: vault.generation })
      }
      return this.json(200, { vaultGeneration: this.renew(account), usedBytes: 0 })
    }
    return this.handleItem(request, vault, body)
  }

  private handleItem(request: GatewayRequest, vault: VaultData, body: unknown): Response {
    const { step, headers } = request
    const [, , domain = '', rawId = ''] = request.path.split('/')
    const itemId = decodeURIComponent(rawId)
    if (!/^[a-zA-Z0-9._-]{1,128}$/.test(itemId) || itemId.includes('..') || itemId === '.') {
      return this.error(400, 'invalid_request')
    }
    const key = `${domain}/${itemId}`
    const stored = vault.items.get(key)

    if (step === 'get') {
      if (!stored) return this.error(404, 'not_found')
      if (stored.deleted) {
        return this.error(410, 'item_deleted', {
          revision: stored.revision,
          etag: stored.etag,
          updatedAt: stored.updatedAt,
          deviceId: stored.deviceId,
        })
      }
      return new Response(new Uint8Array(stored.blob), {
        status: 200,
        headers: {
          'Content-Type': 'application/octet-stream',
          ETag: `"${stored.etag}"`,
          'X-Sync-Revision': String(stored.revision),
          'X-Sync-Schema-Version': String(stored.schemaVersion),
          'X-Sync-Vault-Generation': String(vault.generation),
          'X-Sync-Updated-At': String(stored.updatedAt),
          ...(stored.deviceId ? { 'X-Sync-Device-Id': stored.deviceId } : {}),
        },
      })
    }

    const ifMatch = headers['if-match'] ? bare(headers['if-match']) : null
    const ifNoneMatch = headers['if-none-match'] === '*'
    const keyId = headers['x-sync-key-id'] ?? ''
    if (!headers['x-sync-vault-generation'] || !/^[0-9a-f]{32}$/.test(keyId)) {
      return this.error(400, 'invalid_request')
    }
    if (step === 'put' ? !ifMatch && !ifNoneMatch : !ifMatch) {
      return this.error(400, 'invalid_request')
    }
    if (Number(headers['x-sync-vault-generation']) !== vault.generation) {
      return this.error(409, 'vault_generation_mismatch', { vaultGeneration: vault.generation })
    }
    if (vault.keyId !== null && vault.keyId !== keyId) {
      return this.error(409, 'key_mismatch', { keyId: vault.keyId })
    }
    const mismatch =
      (ifNoneMatch && stored !== undefined && !stored.deleted) ||
      (ifMatch !== null && stored?.etag !== ifMatch)

    if (step === 'delete') {
      if (!stored) return this.error(404, 'not_found')
      if (mismatch) {
        return this.error(412, 'etag_mismatch', { etag: stored.etag, revision: stored.revision })
      }
      if (!stored.deleted) {
        vault.revision += 1
        stored.deleted = true
        stored.revision = vault.revision
        stored.etag = `deleted-${vault.revision}`
        stored.updatedAt = this.now()
        stored.blob = new Uint8Array()
      }
      return this.json(200, {
        domain,
        itemId,
        deleted: true,
        revision: stored.revision,
        updatedAt: stored.updatedAt,
        vaultGeneration: vault.generation,
        usedBytes: this.usedBytes(vault),
      })
    }

    const blob = new Uint8Array(body as Uint8Array)
    if (blob.byteLength > MAX_ITEM_BYTES) return this.error(413, 'item_too_large')
    if (mismatch) {
      return this.error(412, 'etag_mismatch', {
        etag: stored?.etag ?? null,
        revision: stored?.revision ?? 0,
      })
    }
    if (!stored && vault.items.size >= this.maxItems) return this.error(413, 'item_limit_exceeded')
    const used = this.usedBytes(vault)
    const grows = blob.byteLength - (stored?.blob.byteLength ?? -RECORD_OVERHEAD)
    if (grows > 0 && used + grows > this.quotaBytes) {
      return this.error(413, 'storage_quota_exceeded', {
        usedBytes: used,
        quotaBytes: this.quotaBytes,
      })
    }
    vault.keyId ??= keyId
    vault.revision += 1
    const next: StoredItem = {
      domain,
      itemId,
      schemaVersion: Number(headers['x-sync-schema-version'] ?? 1),
      etag: createHash('sha256')
        .update(blob)
        .update(String(vault.revision))
        .digest('hex')
        .slice(0, 32),
      revision: vault.revision,
      updatedAt: this.now(),
      deleted: false,
      deviceId: headers['x-sync-device-id'] ?? null,
      blob,
    }
    vault.items.set(key, next)
    return this.json(200, {
      domain,
      itemId,
      etag: next.etag,
      revision: next.revision,
      sizeBytes: blob.byteLength,
      updatedAt: next.updatedAt,
      vaultGeneration: vault.generation,
      usedBytes: this.usedBytes(vault),
    })
  }
}
