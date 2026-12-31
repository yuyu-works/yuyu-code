import { once } from 'node:events'
import { createServer } from 'node:http'
import { setImmediate } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { encodeRelayBytes } from './remote/relay'
import rdVector from './remote/rd-relay-vectors.json'
import {
  AccountApi,
  AccountNetworkError,
  AccountServiceError,
  DESKTOP_CLIENT,
  REFRESH_RETRY_DELAYS_MS,
  REFRESH_RETRY_WINDOW_MS,
  REFRESH_TIMEOUT_MS,
  clientInfo,
  isRevokedRefreshError,
  isTransientRefreshError,
  normalizeDeviceId,
  retryRefresh,
  type AccountFetch,
} from './account-api'

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

it('requests Remote Desktop grants only when supported and keeps them in the node map', async () => {
  const { token, ordinary, now, regionId } = rdVector
  const fetch = vi.fn<AccountFetch>(async (url) => {
    const expiresAt = now + 3_600_000
    return json({
      token: 'kr1.main.signature',
      expiresAt,
      nodeTokens: { [regionId]: { token: url.endsWith('?rd=1') ? token : ordinary, expiresAt } },
    })
  })
  const api = new AccountApi('https://accounts.example.test', fetch)
  expect((await api.relayToken('access')).nodeTokens?.[regionId]?.token).toBe(ordinary)
  const result = await api.relayToken('access', true)
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    'https://accounts.example.test/api/v1/relay/token',
    'https://accounts.example.test/api/v1/relay/token?rd=1',
  ])
  expect(fetch.mock.calls[1]?.[1]).toMatchObject({
    method: 'POST',
    headers: { authorization: 'Bearer access' },
    redirect: 'error',
  })
  expect(result.token).toBe('kr1.main.signature')
  expect(result.nodeTokens?.[regionId]?.token).toBe(token)
})

function issuedGrant(minutes: number, serverNow = rdVector.now) {
  const expiresAt = serverNow + minutes * 60_000
  const claims = { k: 'k1', a: 'account', f: 'login', i: serverNow, e: expiresAt }
  const payload = encodeRelayBytes(new TextEncoder().encode(JSON.stringify(claims)))
  return { token: `kr1.${payload}.sig`, expiresAt }
}

describe('AccountApi relay tokens', () => {
  const serverNow = rdVector.now
  const minute = 60_000
  const hour = 3_600_000
  const skewedLocalNow = serverNow + 2 * hour
  const grant = { token: 'kr1.a.b', expiresAt: serverNow + hour }

  it('keeps separate relay and node validity windows on a skewed clock', async () => {
    const { regionId, ordinary } = rdVector
    const validUntil = serverNow + 12 * hour
    const node = { token: ordinary, expiresAt: grant.expiresAt, validUntil: serverNow + 24 * hour }
    const api = new AccountApi(
      'https://accounts.example.test',
      async () => json({ ...grant, expiresIn: 3600, validUntil, nodeTokens: { [regionId]: node } }),
      () => skewedLocalNow,
    )
    expect(await api.relayToken('access')).toEqual({
      token: grant.token,
      expiresAt: skewedLocalNow + hour,
      validUntil: skewedLocalNow + 12 * hour,
      nodeTokens: { [regionId]: { ...node, localExpiresAt: skewedLocalNow + hour } },
    })
  })

  it.each([
    null,
    '123',
    true,
    grant.expiresAt - 1,
    grant.expiresAt + 0.5,
    serverNow + 24 * hour + 1,
  ])('ignores invalid relay and node validity %s without losing the tokens', async (validUntil) => {
    const { regionId, ordinary } = rdVector
    const node = { token: ordinary, expiresAt: grant.expiresAt }
    const api = new AccountApi(
      'https://accounts.example.test',
      async () =>
        json({ ...grant, validUntil, nodeTokens: { [regionId]: { ...node, validUntil } } }),
      () => serverNow,
    )
    expect(await api.relayToken('access')).toEqual({
      ...grant,
      nodeTokens: { [regionId]: { ...node, localExpiresAt: grant.expiresAt } },
    })
  })

  it('does not repeat a credential echoed by a failed relay exchange', async () => {
    const secret = 'synthetic-relay-secret'
    const api = new AccountApi('https://accounts.example.test', async () =>
      json({ error: 'invalid_token', error_description: secret, reason: secret }, 401),
    )
    const error = await api.relayToken(secret).catch((error: unknown) => error)
    expect(error).toMatchObject({ status: 401, code: 'invalid_token' })
    expect(String(error) + JSON.stringify(error)).not.toContain(secret)
  })

  describe.each([
    { skew: 10, unhinted: 50 },
    { skew: -10, unhinted: 60 },
    { skew: 1440, unhinted: -1380 },
    { skew: -1440, unhinted: 60 },
  ])('with a local clock offset of $skew minutes', ({ skew, unhinted }) => {
    it.each([
      { hint: 'both hints', expiresIn: 3600, date: serverNow },
      { hint: 'expiresIn only', expiresIn: 3600, date: null },
      { hint: 'Date only', expiresIn: undefined, date: serverNow },
      { hint: 'neither hint', expiresIn: undefined, date: null },
      { hint: 'a stale Date', expiresIn: undefined, date: serverNow - 20 * minute },
    ])('bounds the remaining lifetime with $hint', async ({ expiresIn, date }) => {
      const localNow = serverNow + skew * minute
      const headers = new Headers()
      if (date !== null) headers.set('date', new Date(date).toUTCString())
      const fetchMock = vi.fn<AccountFetch>(async () =>
        Response.json({ ...issuedGrant(60), expiresIn }, { headers }),
      )
      const api = new AccountApi('https://accounts.example.test', fetchMock, () => localNow)
      const remaining = date === null && expiresIn === undefined ? unhinted : 60
      expect((await api.relayToken('access')).expiresAt).toBe(localNow + remaining * minute)
    })
  })

  it.each([
    { kind: 'short', issued: issuedGrant(15), remaining: 15 },
    { kind: 'long', issued: issuedGrant(90), remaining: 90 },
    { kind: 'unreadable', issued: grant, remaining: 60 },
  ])('caps a stale Date by the lifetime of a $kind token', async ({ issued, remaining }) => {
    const fetchMock = vi.fn<AccountFetch>(async () =>
      Response.json(issued, { headers: { date: new Date(serverNow - 20 * minute).toUTCString() } }),
    )
    const api = new AccountApi('https://accounts.example.test', fetchMock, () => skewedLocalNow)
    expect((await api.relayToken('access')).expiresAt).toBe(skewedLocalNow + remaining * minute)
  })

  it('uses the shorter Date lifetime and preserves signed node expiries', async () => {
    const { regionId, token } = rdVector
    const nodeTokens = { [regionId]: { token, expiresAt: serverNow + hour } }
    const fetchMock = vi.fn<AccountFetch>(async () =>
      Response.json(
        { ...grant, expiresIn: 3600, nodeTokens, relayGroups: ['community'] },
        { headers: { date: new Date(serverNow + 60_000).toUTCString() } },
      ),
    )
    const api = new AccountApi('https://accounts.example.test', fetchMock, () => skewedLocalNow)
    // yuyu: Remote Desktop checks each node's original expiry against its signed claim.
    expect(await api.relayToken('access', true)).toEqual({
      token: grant.token,
      expiresAt: skewedLocalNow + 59 * minute,
      nodeTokens: {
        [regionId]: {
          token,
          expiresAt: serverNow + hour,
          localExpiresAt: skewedLocalNow + 59 * minute,
        },
      },
      relayGroups: ['community'],
    })
  })

  it('uses expiresIn when it gives a shorter lifetime than Date', async () => {
    const fetchMock = vi.fn<AccountFetch>(async () =>
      Response.json(
        { ...issuedGrant(60), expiresIn: 1800 },
        { headers: { date: new Date(serverNow).toUTCString() } },
      ),
    )
    const api = new AccountApi('https://accounts.example.test', fetchMock, () => skewedLocalNow)
    expect((await api.relayToken('access')).expiresAt).toBe(skewedLocalNow + 30 * minute)
  })

  it('caps an unreadable token at one hour on a slow clock without either hint', async () => {
    const localNow = serverNow - 24 * hour
    const fetchMock = vi.fn<AccountFetch>(async () => json(grant))
    const api = new AccountApi('https://accounts.example.test', fetchMock, () => localNow)
    expect((await api.relayToken('access')).expiresAt).toBe(localNow + hour)
  })

  it('uses Date alone and preserves an expired value without either hint', async () => {
    const fetchMock = vi
      .fn<AccountFetch>()
      .mockResolvedValueOnce(
        Response.json(grant, { headers: { date: new Date(serverNow).toUTCString() } }),
      )
      .mockResolvedValueOnce(json(grant))
    const api = new AccountApi('https://accounts.example.test', fetchMock, () => skewedLocalNow)
    expect((await api.relayToken('access')).expiresAt).toBe(skewedLocalNow + hour)
    expect(await api.relayToken('access')).toEqual(grant)
  })

  it('keeps Retry-After on a 429 with an interrupted response body', async () => {
    const response = new Response(null, { status: 429, headers: { 'retry-after': '1800' } })
    vi.spyOn(response, 'text').mockRejectedValue(new Error('disconnected'))
    const api = new AccountApi('https://accounts.example.test', async () => response)
    await expect(api.relayToken('access')).rejects.toMatchObject({ status: 429, retryAfter: 1800 })
  })

  it('reads retryAfter from a 429 body or Retry-After from a plain text refusal', async () => {
    const fetchMock = vi
      .fn<AccountFetch>()
      .mockResolvedValueOnce(json({ error: 'rate_limited', retryAfter: 1800 }, 429))
      .mockResolvedValueOnce(
        new Response('Too Many Requests', { status: 429, headers: { 'retry-after': '120' } }),
      )
    const api = new AccountApi('https://accounts.example.test', fetchMock)
    for (const retryAfter of [1800, 120]) {
      const request = api.relayToken('access')
      await expect(request).rejects.toBeInstanceOf(AccountServiceError)
      await expect(request).rejects.toMatchObject({ status: 429, retryAfter })
    }
  })

  it.each([
    { body: 120, header: '1800' },
    { body: 1800, header: '120' },
  ])('honors the longer 429 wait for body $body and header $header', async ({ body, header }) => {
    const fetchMock = vi.fn<AccountFetch>(async () =>
      Response.json(
        { error: 'rate_limited', retryAfter: body },
        { status: 429, headers: { 'retry-after': header } },
      ),
    )
    const api = new AccountApi('https://accounts.example.test', fetchMock)
    await expect(api.relayToken('access')).rejects.toMatchObject({ status: 429, retryAfter: 1800 })
  })
})

it('aborts a pending revoke and closes the connection to a silent service', async () => {
  const received = Promise.withResolvers<void>()
  const closed = Promise.withResolvers<void>()
  const server = createServer((request) => {
    request.socket.once('close', () => closed.resolve())
    received.resolve()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected a TCP address')
    const send = vi.fn<AccountFetch>((url, init) => fetch(url, init))
    const api = new AccountApi(`http://127.0.0.1:${address.port}`, send)
    const controller = new AbortController()
    const result = api
      .revoke(DESKTOP_CLIENT, 'refresh-1', controller.signal)
      .catch((error) => error)
    await received.promise
    controller.abort()
    expect(send.mock.calls[0]![1].signal?.aborted).toBe(true)
    expect(await Promise.race([result, setImmediate()])).toBeInstanceOf(AccountNetworkError)
    await closed.promise
  } finally {
    server.close()
    server.closeAllConnections()
  }
})

describe('AccountApi refresh timeout and error classification', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('uses a generous refresh timeout (>= 30s) for refresh_token grants and default timeout for other calls', async () => {
    const timeouts: number[] = []
    const origTimeout = AbortSignal.timeout.bind(AbortSignal)
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      timeouts.push(ms)
      return origTimeout(ms)
    })

    const fetchMock = vi.fn<AccountFetch>(async (url) => {
      const path = new URL(url).pathname
      if (path === '/api/oauth/token') {
        return json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 })
      }
      return json({
        account: { id: 'acct-1', email: 'me@example.com', name: null, avatarUrl: null },
        subscription: { status: 'active' },
      })
    })

    const api = new AccountApi('https://www.kettu.sh', fetchMock)
    expect(REFRESH_TIMEOUT_MS).toBeGreaterThanOrEqual(30_000)

    await api.refresh(DESKTOP_CLIENT, 'refresh-1')
    await api.me('access-2')

    expect(timeouts).toEqual([REFRESH_TIMEOUT_MS, 15_000])
  })

  it('throws AccountNetworkError when the response body times out or drops mid-stream', async () => {
    const fetchMock = vi.fn<AccountFetch>(async () => {
      const response = new Response('', { status: 200 })
      vi.spyOn(response, 'text').mockRejectedValue(
        Object.assign(new Error('The operation was aborted due to timeout'), {
          name: 'TimeoutError',
        }),
      )
      return response
    })

    const api = new AccountApi('https://www.kettu.sh', fetchMock)
    await expect(api.refresh(DESKTOP_CLIENT, 'refresh-1')).rejects.toBeInstanceOf(
      AccountNetworkError,
    )
  })

  it('classifies network, timeout, 408, and 5xx errors as transient and never as revocation', () => {
    const network = new AccountNetworkError('Could not reach https://www.kettu.sh: timeout')
    const badGateway = new AccountServiceError('server_error', '/api/oauth/token answered 502', 502)
    const unavailable = new AccountServiceError('temporarily_unavailable', 'overloaded', 503)
    const gatewayTimeout = new AccountServiceError('server_error', 'timeout', 504)
    const requestTimeout = new AccountServiceError('server_error', 'timeout', 408)
    const fiveHundredWithOddCode = new AccountServiceError('invalid_grant', 'proxy bug', 500)
    const rateLimited = new AccountServiceError('rate_limited', 'slow down', 429)
    const invalidGrant = new AccountServiceError(
      'invalid_grant',
      'revoked',
      400,
      'signed_out_from_account_page',
    )
    const disabled = new AccountServiceError('account_disabled', 'disabled', 403)

    for (const transient of [
      network,
      badGateway,
      unavailable,
      gatewayTimeout,
      requestTimeout,
      fiveHundredWithOddCode,
    ]) {
      expect(isTransientRefreshError(transient)).toBe(true)
      expect(isRevokedRefreshError(transient)).toBe(false)
    }

    expect(isTransientRefreshError(rateLimited)).toBe(false)
    expect(isRevokedRefreshError(rateLimited)).toBe(false)

    expect(isTransientRefreshError(invalidGrant)).toBe(false)
    expect(isRevokedRefreshError(invalidGrant)).toBe(true)

    expect(isTransientRefreshError(disabled)).toBe(false)
    expect(isRevokedRefreshError(disabled)).toBe(true)
  })

  it('retries transient refresh errors with short in-window backoff until success', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)

    const attempts: number[] = []
    const attempt = vi.fn(async () => {
      attempts.push(Date.now())
      if (attempts.length <= 2) {
        throw new AccountNetworkError('timeout')
      }
      return 'rotated-access'
    })

    const promise = retryRefresh(attempt)
    await vi.advanceTimersByTimeAsync(2_000)
    await vi.advanceTimersByTimeAsync(5_000)

    await expect(promise).resolves.toBe('rotated-access')
    expect(attempts).toEqual([0, 2_000, 7_000])
    expect(REFRESH_RETRY_DELAYS_MS).toEqual([2_000, 5_000, 10_000])
  })

  it('stops retrying when the next retry would exceed the server grace window budget', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)

    const attempts: number[] = []
    const attempt = vi.fn(async () => {
      attempts.push(Date.now())
      // Simulate each request taking a full 30s timeout before failing.
      await new Promise((resolve) => setTimeout(resolve, REFRESH_TIMEOUT_MS))
      throw new AccountNetworkError('timeout')
    })

    const promise = retryRefresh(attempt)
    const handled = expect(promise).rejects.toBeInstanceOf(AccountNetworkError)

    await vi.advanceTimersByTimeAsync(REFRESH_RETRY_WINDOW_MS + REFRESH_TIMEOUT_MS)
    await handled

    // Attempts at 0s (fails 30s), 32s (fails 62s), 67s (fails 97s).
    // Next retry at 107s would exceed the 100s budget inside the 120s grace window.
    expect(attempts).toEqual([0, 32_000, 67_000])
  })

  it('does not retry explicit invalid_grant errors', async () => {
    const attempt = vi.fn(async () => {
      throw new AccountServiceError('invalid_grant', 'revoked', 400, 'signed_out_from_account_page')
    })

    await expect(retryRefresh(attempt)).rejects.toBeInstanceOf(AccountServiceError)
    expect(attempt).toHaveBeenCalledTimes(1)
  })

  it('cancels retry backoff immediately when the abort signal fires', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)

    const abort = new AbortController()
    const attempt = vi.fn(async () => {
      throw new AccountNetworkError('offline')
    })

    const promise = retryRefresh(attempt, { signal: abort.signal })
    const handled = expect(promise).rejects.toBeInstanceOf(AccountNetworkError)

    await Promise.resolve()
    abort.abort()
    await handled

    expect(attempt).toHaveBeenCalledTimes(1)
  })

  it('aborts retry after sleep when a wall-clock jump pushes elapsed time past the server grace window', async () => {
    let wallNow = 1_700_000_000_000
    let attempts = 0
    const attempt = vi.fn(async () => {
      attempts++
      throw new AccountNetworkError('The operation was aborted due to timeout')
    })

    const sleep = vi.fn(async (ms: number) => {
      // Simulate the machine sleeping 257s during a 2s retry backoff before waking up.
      wallNow += ms + 257_000
    })

    await expect(
      retryRefresh(attempt, {
        now: () => wallNow,
        sleep,
      }),
    ).rejects.toBeInstanceOf(AccountNetworkError)

    expect(attempts).toBe(1)
    expect(sleep).toHaveBeenCalledTimes(1)
  })
})

describe('AccountApi client metadata and installation deviceId', () => {
  it('preserves valid device_id in clientInfo and drops malformed values', () => {
    const valid = 'install-uuid-0123456789abcdef'
    expect(normalizeDeviceId(valid)).toBe(valid)
    expect(normalizeDeviceId('short')).toBeNull()
    expect(normalizeDeviceId('has spaces 0123456789')).toBeNull()

    expect(
      clientInfo({
        kind: 'desktop',
        name: 'MacBook-Pro.local',
        os: 'macOS 27.0.0',
        arch: 'arm64',
        version: '0.1.39',
        device_id: valid,
      }),
    ).toMatchObject({ device_id: valid })

    expect(
      clientInfo({
        kind: 'desktop',
        name: 'MacBook-Pro.local',
        os: 'macOS 27.0.0',
        arch: 'arm64',
        version: '0.1.39',
        device_id: 'bad',
      }),
    ).not.toHaveProperty('device_id')
  })

  it('keeps installation IDs distinct from sign-ins and accepts older clients without one', async () => {
    const client = { kind: 'desktop', name: 'Studio', lastUsedAt: '2026-12-01T00:56:00Z' }
    const deviceId = 'install-uuid-0123456789abcdef'
    const api = new AccountApi('https://example.com', async () =>
      Response.json({
        clients: [
          { ...client, id: 'one', deviceId },
          { ...client, id: 'two' },
          { ...client, id: 'three', deviceId: 'bad' },
        ],
      }),
    )
    const clients = await api.clients('access-1')
    expect(clients.map(({ id, deviceId }) => [id, deviceId])).toEqual([
      ['one', deviceId],
      ['two', undefined],
      ['three', undefined],
    ])
  })

  it('parses client version from GET /api/v1/me/clients and sends metadata fields in PATCH /api/v1/me/clients/current', async () => {
    const sent: unknown[] = []
    const fetchMock = vi.fn<AccountFetch>(async (url, init) => {
      const path = new URL(url).pathname
      if (path === '/api/v1/me/clients' && init.method === 'GET') {
        return new Response(
          JSON.stringify({
            clients: [
              {
                id: 'fam-1',
                kind: 'desktop',
                name: 'MacBook-Pro.local',
                os: 'macOS 27.0.0',
                version: '0.1.35',
                lastUsedAt: '2026-12-01T00:56:00.000Z',
                current: true,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (path === '/api/v1/me/clients/current' && init.method === 'PATCH') {
        sent.push(JSON.parse(String(init.body)))
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(null, { status: 404 })
    })

    const api = new AccountApi('https://www.kettu.sh', fetchMock)
    const listed = await api.clients('access-1')
    expect(listed).toEqual([
      {
        id: 'fam-1',
        kind: 'desktop',
        name: 'MacBook-Pro.local',
        os: 'macOS 27.0.0',
        version: '0.1.35',
        lastUsedAt: Date.parse('2026-12-01T00:56:00.000Z'),
        current: true,
      },
    ])

    await api.updateCurrentClient('access-1', {
      name: 'MacBook-Pro.local',
      version: '0.1.39',
      os: 'macOS 27.0.0',
      arch: 'arm64',
      deviceId: 'install-uuid-0123456789abcdef',
    })
    expect(sent).toEqual([
      {
        name: 'MacBook-Pro.local',
        version: '0.1.39',
        os: 'macOS 27.0.0',
        arch: 'arm64',
        deviceId: 'install-uuid-0123456789abcdef',
      },
    ])
  })

  it('parses plan.maxDevices = null as unlimited devices', async () => {
    const fetchMock = vi.fn<AccountFetch>(async () => {
      return new Response(
        JSON.stringify({
          account: { id: 'u1', email: 'ada@example.com', name: 'Ada', avatarUrl: null },
          subscription: { status: 'none' },
          plan: { id: 'free', name: 'Free', maxDevices: null, storageBytes: 1073741824 },
          usage: { devices: 7, storageBytes: 1024 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    })

    const api = new AccountApi('https://www.kettu.sh', fetchMock)
    const me = await api.me('access-1')
    expect(me.plan).toEqual({
      id: 'free',
      name: 'Free',
      maxDevices: null,
      storageBytes: 1073741824,
    })
    expect(me.usage).toEqual({ devices: 7, storageBytes: 1024 })
  })

  it('parses relayGroups from /api/v1/me and /api/v1/relay/token without turning empty arrays into known entitlements', async () => {
    const kr1ProPayload = encodeRelayBytes(
      new TextEncoder().encode(JSON.stringify({ k: 'k1', a: 'u1', g: ['official', 'community'] })),
    )
    const kr1ProToken = `kr1.${kr1ProPayload}.sig`

    let meBody: Record<string, unknown> = {
      account: { id: 'u1', email: 'pro@example.com', name: 'Pro', avatarUrl: null },
      subscription: { status: 'active' },
      relayGroups: ['official', 'community'],
    }
    let tokenBody: Record<string, unknown> = {
      token: kr1ProToken,
      expiresAt: 1_900_000_000_000,
    }
    const fetchMock = vi.fn<AccountFetch>(async (url) => {
      const path = new URL(url).pathname
      if (path === '/api/v1/me') return json(meBody)
      if (path === '/api/v1/relay/token') return json(tokenBody)
      return new Response(null, { status: 404 })
    })
    const api = new AccountApi('https://www.kettu.sh', fetchMock)

    expect((await api.me('a1')).relayGroups).toEqual(['official', 'community'])

    meBody = { ...meBody, relayGroups: undefined, relay_groups: ['community'] }
    expect((await api.me('a1')).relayGroups).toEqual(['community'])

    meBody = { ...meBody, relayGroups: [], relay_groups: undefined }
    expect((await api.me('a1')).relayGroups).toBeUndefined()

    meBody = { ...meBody, relayGroups: ['unknown_tier'] }
    expect((await api.me('a1')).relayGroups).toBeUndefined()

    meBody = {
      account: { id: 'u1', email: 'pro@example.com', name: 'Pro', avatarUrl: null },
      subscription: { status: 'active' },
    }
    expect((await api.me('a1')).relayGroups).toBeUndefined()

    // /api/v1/relay/token falls back to the kr1 `g` claim when body relayGroups is omitted or empty.
    expect((await api.relayToken('a1')).relayGroups).toEqual(['official', 'community'])

    tokenBody = { token: kr1ProToken, expiresAt: 1_900_000_000_000, relayGroups: [] }
    expect((await api.relayToken('a1')).relayGroups).toEqual(['official', 'community'])

    tokenBody = { token: kr1ProToken, expiresAt: 1_900_000_000_000, relayGroups: ['bogus'] }
    expect((await api.relayToken('a1')).relayGroups).toEqual(['official', 'community'])

    tokenBody = { token: 'opaque-token', expiresAt: 1_900_000_000_000, relayGroups: [] }
    expect((await api.relayToken('a1')).relayGroups).toBeUndefined()

    tokenBody = { token: 'opaque-token', expiresAt: 1_900_000_000_000, relay_groups: ['community'] }
    expect((await api.relayToken('a1')).relayGroups).toEqual(['community'])
  })

  it('parses /api/v1/beta/status and submits /api/v1/beta/vote payloads', async () => {
    const calls: Array<{ url: string; method: string; auth: string | null; body: unknown }> = []
    const sampleStatus = {
      version: '0.1.78',
      isActiveBeta: true,
      gateStatus: 'testing',
      minActiveMinutes: 10,
      summary: {
        approves: 4,
        blocks: 1,
        totalVoters: 5,
        approvalRate: 0.8,
        minVoters: 5,
        minApprovalRate: 0.8,
        gateMet: true,
      },
      rewards: {
        approveAccuratePoints: 2,
        blockAccuratePoints: 3,
        wrongConsolationPoints: 0,
        settleObserveHours: 24,
      },
      myVote: null,
    }
    const votedStatus = {
      ...sampleStatus,
      myVote: {
        verdict: 'block',
        reason: 'Window flickers',
        reportId: 'KR-7F3K2Q',
        activeMinutes: 12,
        updatedAt: '2026-12-16T03:00:00Z',
        settlementStatus: 'pending',
        settledPoints: null,
      },
    }
    const fetchMock = vi.fn<AccountFetch>(async (url, init) => {
      const headers = new Headers(init.headers)
      const parsedBody = typeof init.body === 'string' ? JSON.parse(init.body) : null
      calls.push({
        url,
        method: init.method ?? 'GET',
        auth: headers.get('authorization'),
        body: parsedBody,
      })
      const parsedUrl = new URL(url)
      if (parsedUrl.pathname === '/api/v1/beta/status') return json(sampleStatus)
      if (parsedUrl.pathname === '/api/v1/beta/vote') return json(votedStatus)
      return new Response(null, { status: 404 })
    })

    const api = new AccountApi('https://www.kettu.sh', fetchMock)
    const status = await api.betaStatus('tok-1', '0.1.78')
    expect(status).toEqual(sampleStatus)
    expect(calls[0]).toEqual({
      url: 'https://www.kettu.sh/api/v1/beta/status?version=0.1.78',
      method: 'GET',
      auth: 'Bearer tok-1',
      body: null,
    })

    const voted = await api.betaVote('tok-1', {
      version: '0.1.78',
      verdict: 'block',
      os: 'darwin',
      arch: 'arm64',
      activeMinutes: 12.8,
      reason: 'Window flickers',
      reportId: 'KR-7F3K2Q',
    })
    expect(voted).toEqual(votedStatus)
    expect(calls[1]).toEqual({
      url: 'https://www.kettu.sh/api/v1/beta/vote',
      method: 'POST',
      auth: 'Bearer tok-1',
      body: {
        version: '0.1.78',
        verdict: 'block',
        os: 'darwin',
        arch: 'arm64',
        activeMinutes: 12,
        reason: 'Window flickers',
        reportId: 'KR-7F3K2Q',
      },
    })

    const badFetch = vi.fn<AccountFetch>(async () => json({ version: '0.1.78' }))
    const badApi = new AccountApi('https://www.kettu.sh', badFetch)
    await expect(badApi.betaStatus('tok-1', '0.1.78')).rejects.toBeInstanceOf(AccountServiceError)
  })

  it('normalizes relayToken expiry to local clock via expiresIn or Date header and parses retryAfter on 429', async () => {
    const serverNow = Date.UTC(2026, 11, 28, 12, 0, 0)
    const skewedLocalNow = serverNow + 15 * 3_600_000 // +15h ahead of real time
    const twelveHoursMs = 12 * 3_600_000
    // An unreadable token has a one-hour cap. Use a grant issued for the full twelve hours.
    const longGrant = issuedGrant(12 * 60, serverNow)

    let mode: 'expiresIn' | 'dateHeader' | 'rateLimitBody' | 'rateLimitHeader' = 'expiresIn'
    const fetchMock = vi.fn<AccountFetch>(async () => {
      if (mode === 'expiresIn') {
        return json({ ...longGrant, expiresIn: 43_200 })
      }
      if (mode === 'dateHeader') {
        return new Response(JSON.stringify(longGrant), {
          status: 200,
          headers: {
            'content-type': 'application/json',
            date: new Date(serverNow).toUTCString(),
          },
        })
      }
      if (mode === 'rateLimitBody') {
        return new Response(
          JSON.stringify({ error: 'rate_limited', message: 'Too many requests', retryAfter: 1800 }),
          {
            status: 429,
            headers: { 'content-type': 'application/json', 'retry-after': '1800' },
          },
        )
      }
      return new Response('Too Many Requests', {
        status: 429,
        headers: { 'retry-after': '120' },
      })
    })

    const api = new AccountApi('https://www.kettu.sh', fetchMock, () => skewedLocalNow)

    const viaExpiresIn = await api.relayToken('a1')
    expect(viaExpiresIn.expiresAt).toBe(skewedLocalNow + twelveHoursMs)

    mode = 'dateHeader'
    const viaDate = await api.relayToken('a1')
    expect(viaDate.expiresAt).toBe(skewedLocalNow + twelveHoursMs)

    mode = 'rateLimitBody'
    const bodyErr = await api.relayToken('a1').catch((e) => e)
    expect(bodyErr).toBeInstanceOf(AccountServiceError)
    expect((bodyErr as AccountServiceError).status).toBe(429)
    expect((bodyErr as AccountServiceError).retryAfter).toBe(1800)

    mode = 'rateLimitHeader'
    const headerErr = await api.relayToken('a1').catch((e) => e)
    expect(headerErr).toBeInstanceOf(AccountServiceError)
    expect((headerErr as AccountServiceError).status).toBe(429)
    expect((headerErr as AccountServiceError).retryAfter).toBe(120)
  })
})
