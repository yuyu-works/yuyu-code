import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { EXTERNAL_QUOTA_LIMITS } from '@shared/external-quotas'
import type { ModelProvider } from '@shared/providers'
import { probeProviderQuota, readProviderQuotas } from './quota'

let baseUrl = ''
let server: ReturnType<typeof createServer>
let lastHeaders: IncomingMessage['headers'] = {}
let lastMethod = ''

function makeProvider(overrides: Partial<ModelProvider> = {}): ModelProvider {
  return {
    id: 'local-gw',
    name: 'Local Gateway',
    icon: 'local',
    kind: 'local',
    presetId: null,
    isLocal: true,
    endpoints: { chat: `${baseUrl}/v1` },
    authKind: 'bearer',
    headers: { 'X-Custom-Header': 'custom-val' },
    key: { set: true, last4: '1234' },
    currency: 'USD',
    balanceSpec: null,
    quotaSpec: { mode: 'auto' },
    balance: null,
    followPresetUpdates: false,
    budget: null,
    models: [],
    status: { state: 'connected', checkedAt: Date.now(), latencyMs: 5, error: null },
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  }
}

beforeAll(async () => {
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    lastHeaders = req.headers
    lastMethod = req.method ?? ''
    if (req.url === '/v1/kettu/quotas') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          version: 1,
          nextRefreshSeconds: 90,
          cards: [
            {
              id: 'claude-work',
              title: 'Claude Work',
              brand: 'anthropic',
              accountEmail: 'alice@example.com',
              observedAt: 1_770_000_000_000,
              limits: [
                {
                  window: 'five_hour',
                  label: '5-hour',
                  usedPercent: 42,
                  resetsAt: 2_000_000_000_000,
                },
              ],
              route: { active: true },
            },
          ],
        }),
      )
      return
    }
    if (req.url === '/custom-quotas') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          version: 1,
          cards: [
            {
              id: 'pool-1',
              title: 'Shared Pool',
              brand: 'codex',
              pooled: { count: 3 },
              observedAt: 1_770_000_000_000,
              limits: [{ window: 'five_hour', label: '5-hour', usedPercent: 20, resetsAt: null }],
            },
          ],
        }),
      )
      return
    }
    if (req.url === '/oversized') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('x'.repeat(EXTERNAL_QUOTA_LIMITS.maxHttpBytes + 1024))
      return
    }
    if (req.url === '/secret-error') {
      res.writeHead(401, { 'content-type': 'text/plain' })
      res.end('invalid token sk-topsecret-token-value')
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const addr = server.address() as AddressInfo
  baseUrl = `http://127.0.0.1:${addr.port}`
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

describe('readProviderQuotas and probeProviderQuota', () => {
  it('reads standard /v1/kettu/quotas on an explicit loopback isLocal provider with auth and headers', async () => {
    const provider = makeProvider()
    const res = await readProviderQuotas(
      provider,
      'sk-topsecret-token-value',
      fetch,
      1_770_000_000_000,
    )

    expect(lastMethod).toBe('GET')
    expect(lastHeaders.authorization).toBe('Bearer sk-topsecret-token-value')
    expect(lastHeaders['x-custom-header']).toBe('custom-val')
    expect(res?.ok).toBe(true)
    if (!res?.ok) return
    expect(res.nextRefreshSeconds).toBe(90)
    expect(res.cards).toHaveLength(1)
    expect(res.cards[0]?.route).toEqual({ providerId: 'local-gw', active: true })
    expect(res.cards[0]?.accountIdentityHash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('supports custom read-only GET URL (mode: kettu-v1) and x-api-key auth', async () => {
    const provider = makeProvider({
      authKind: 'x-api-key',
      quotaSpec: { mode: 'kettu-v1', url: `${baseUrl}/custom-quotas` },
    })
    const res = await readProviderQuotas(provider, 'my-key-123', fetch, 1_770_000_000_000)
    expect(lastHeaders['x-api-key']).toBe('my-key-123')
    expect(res?.ok).toBe(true)
    if (!res?.ok) return
    expect(res.cards[0]?.pooled).toEqual({ count: 3 })
  })

  it('limits custom quota requests to the configured provider origins', async () => {
    const provider = makeProvider({
      quotaSpec: { mode: 'kettu-v1', url: 'https://other.example/quotas' },
    })
    const request = vi.fn<typeof fetch>()
    expect(await readProviderQuotas(provider, null, request)).toMatchObject({ ok: false })
    expect(await probeProviderQuota(provider, null, request)).toMatchObject({ ok: false })
    expect(request).not.toHaveBeenCalled()
  })

  it('returns null when quotaSpec is absent or off', async () => {
    const offProvider = makeProvider({ quotaSpec: { mode: 'off' } })
    expect(await readProviderQuotas(offProvider, null, fetch)).toBeNull()
    const nullProvider = makeProvider({ quotaSpec: null })
    expect(await readProviderQuotas(nullProvider, null, fetch)).toBeNull()
  })

  it('rejects embedded credentials in quota URL', async () => {
    const provider = makeProvider({
      quotaSpec: { mode: 'kettu-v1', url: `http://user:pass@127.0.0.1:8317/v1/kettu/quotas` },
    })
    const res = await readProviderQuotas(provider, null, fetch)
    expect(res?.ok).toBe(false)
  })

  it('enforces the 128 KiB response size limit', async () => {
    const provider = makeProvider({
      quotaSpec: { mode: 'kettu-v1', url: `${baseUrl}/oversized` },
    })
    const res = await readProviderQuotas(provider, null, fetch)
    expect(res?.ok).toBe(false)
  })

  it('redacts apiKey from error messages', async () => {
    const provider = makeProvider({
      quotaSpec: { mode: 'kettu-v1', url: `${baseUrl}/secret-error` },
    })
    const res = await readProviderQuotas(provider, 'sk-topsecret-token-value', fetch)
    expect(res?.ok).toBe(false)
    if (!res || res.ok) return
    expect(res.error).not.toContain('sk-topsecret-token-value')
  })

  it('masks provider credentials in quota errors and card details', async () => {
    const provider = makeProvider({
      headers: { 'X-Account': 'sample-header', 'X-Custom': 'opaque' },
      quotaSpec: { mode: 'kettu-v1', url: `${baseUrl}/quotas?key=sample%2Bquery` },
    })
    const error = 'Unavailable: sample-header sample+query sample%2Bquery opaque'
    const failed = await readProviderQuotas(provider, null, async () => {
      throw new Error(error)
    })
    expect(failed).toMatchObject({ ok: false, error: expect.stringContaining('Unavailable') })
    expect(JSON.stringify(failed)).not.toContain('sample')
    expect(JSON.stringify(failed)).not.toContain('opaque')

    const result = await readProviderQuotas(provider, null, async () =>
      Response.json({
        version: 1,
        cards: [
          { id: 'one', title: 'One', state: 'error', error },
          {
            id: 'two',
            title: 'Two',
            state: 'error',
            error: 'x'.repeat(EXTERNAL_QUOTA_LIMITS.maxErrorChars - 7) + 'sample-header',
          },
        ],
      }),
    )
    expect(result?.ok && result.cards[0]?.error).toContain('Unavailable')
    expect(result?.ok && result.cards[0]?.error).not.toContain('sample')
    expect(result?.ok && result.cards[1]?.error).not.toContain('sample')
  })

  it('reports only the quota origin and path for successful and failed probes', async () => {
    const url = `${baseUrl}/quotas?appKey=sample&sk=extra#tab`
    const provider = makeProvider({ quotaSpec: { mode: 'kettu-v1', url } })
    for (const status of [200, 401]) {
      const result = await probeProviderQuota(provider, null, async (input) => {
        expect(String(input)).toBe(url)
        return Response.json({ version: 1, cards: [] }, { status })
      })
      expect(result?.url).toBe(`${baseUrl}/quotas`)
      expect(result?.ok).toBe(status === 200)
    }
    expect(provider.quotaSpec?.url).toBe(url)
  })

  it('masks all quota parameter values in request and card errors', async () => {
    const url = `${baseUrl}/quotas?appKey=sample%2Bquery&ak=unit+data&ak=xyz&sk=example%3D`
    const provider = makeProvider({ quotaSpec: { mode: 'kettu-v1', url } })
    const error =
      'Unavailable: sample+query sample%2Bquery unit+data unit data xyz example%3D example='
    const failed = await readProviderQuotas(provider, null, async () => {
      throw new Error(error)
    })
    const result = await readProviderQuotas(provider, null, async () =>
      Response.json({ version: 1, cards: [{ id: 'one', title: 'One', state: 'error', error }] }),
    )
    for (const text of [
      failed && !failed.ok && failed.error,
      result?.ok && result.cards[0]?.error,
    ]) {
      expect(text).toContain('Unavailable')
      expect(text).not.toMatch(/sample|unit|xyz|example/)
    }
  })

  it('reads quotas after removing one trailing slash with the same query', async () => {
    const provider = makeProvider({
      quotaSpec: { mode: 'kettu-v1', url: `${baseUrl}/usage/?unit=usd` },
    })
    const calls: string[] = []
    const result = await readProviderQuotas(provider, 'test-key', async (input, init) => {
      calls.push(String(input))
      if (calls.length === 1) {
        return new Response(null, { status: 308, headers: { location: '/usage?unit=usd' } })
      }
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-key')
      return Response.json({ version: 1, cards: [{ id: 'one', title: 'One', state: 'error' }] })
    })
    expect(calls).toEqual([`${baseUrl}/usage/?unit=usd`, `${baseUrl}/usage?unit=usd`])
    expect(result?.ok).toBe(true)
  })

  it('probes quota endpoint during provider connection test', async () => {
    const okProbe = await probeProviderQuota(
      {
        endpoints: { chat: `${baseUrl}/v1` },
        authKind: 'bearer',
        quotaSpec: { mode: 'auto' },
      },
      'sk-test',
      fetch,
    )
    expect(okProbe?.ok).toBe(true)
    expect(okProbe?.cardCount).toBe(1)

    const offProbe = await probeProviderQuota(
      {
        endpoints: { chat: `${baseUrl}/v1` },
        authKind: 'none',
        quotaSpec: { mode: 'off' },
      },
      null,
      fetch,
    )
    expect(offProbe).toBeNull()
  })
})
