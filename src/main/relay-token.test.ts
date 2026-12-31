import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AccountApi, AccountServiceError } from '@shared/account-api'
import { FakeRelays } from '@shared/remote/fake-relay'
import { encodeRelayBytes, importRelayKey, newRelaySeed, relayHostId } from '@shared/remote/relay'
import { RelayHost } from '@shared/remote/relay-host'
import { CLOCK_JUMP_POLL_MS, CLOCK_JUMP_THRESHOLD_MS, watchClockJump } from './clock-jump'
import {
  RELAY_TOKEN_RENEW_MS,
  RelayFeatures,
  RelayToken,
  UNAUTHORIZED_COOLDOWN_MS,
  type Expiring,
} from './relay-token'

const HOUR = 60 * 60_000

describe('the tokens the remote host holds', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function tokens(options: { relayTokens: boolean; exchange?: () => Promise<Expiring | null> }) {
    let accessCount = 0
    let relayCount = 0
    const sent: [string | null, string | null][] = []
    const current = vi.fn(async (): Promise<Expiring> => ({
      token: `access-${++accessCount}`,
      expiresAt: Date.now() + HOUR,
    }))
    const exchange = vi.fn(
      options.exchange ??
        (async (): Promise<Expiring | null> =>
          options.relayTokens
            ? { token: `relay-${++relayCount}`, expiresAt: Date.now() + HOUR }
            : null),
    )
    const token = new RelayToken({
      current,
      exchange,
      signedIn: () => true,
      needed: () => true,
      send: (access, relay) => sent.push([access, relay]),
    })
    return { token, sent, current, exchange }
  }

  it.each([undefined, 1, 12])('counts short renewals and ordinary probes (%s)', async (hours) => {
    const paths: string[] = []
    const api = new AccountApi('https://accounts.example.test', async (url) => {
      const rd = String(url).includes('?rd=1')
      paths.push(rd ? 'rd' : 'ordinary')
      if (!rd && hours !== 12 && Date.now() >= 6 * HOUR) {
        if (hours === 1)
          return new Response(null, { status: 429, headers: { 'retry-after': '25200' } })
        return new Response(null, { status: 503 })
      }
      const expiresAt = Date.now() + HOUR
      return Response.json({
        token: rd ? 'short' : 'ordinary',
        expiresAt,
        expiresIn: 3600,
        ...(hours && { validUntil: Date.now() + hours * HOUR }),
      })
    })
    const send = vi.fn()
    const features = new RelayFeatures(async () => ['relay-tokens'])
    const tokens = new RelayToken({
      current: async () => ({ token: 'access', expiresAt: Date.now() + HOUR }),
      ...features.exchanges({ relayToken: (_, rd) => api.relayToken('access', rd) }),
      signedIn: () => true,
      needed: () => true,
      send,
    })
    await Promise.all([tokens.ready(), tokens.ready()])
    expect(paths).toEqual(['rd', 'ordinary'])
    expect(send.mock.lastCall?.[1]).toBe('short')
    expect(send.mock.lastCall?.[5]?.token).toBe(hours === 12 ? 'ordinary' : undefined)
    await vi.advanceTimersByTimeAsync(4 * HOUR)
    expect(paths.filter((p) => p === 'rd')).toHaveLength(5)
    expect(paths.filter((p) => p === 'ordinary')).toHaveLength(hours === 12 ? 2 : 1)
    await vi.advanceTimersByTimeAsync(2 * HOUR)
    expect(paths.filter((p) => p === 'rd')).toHaveLength(8)
    expect(paths.filter((p) => p === 'ordinary')).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    expect(paths.filter((p) => p === 'ordinary')).toHaveLength(2)
    if (hours !== 12) {
      const next = (hours === 1 ? 13 : 12) * HOUR
      await vi.advanceTimersByTimeAsync(next - Date.now() - 1)
      expect(paths.filter((p) => p === 'ordinary')).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(1)
      expect(paths.filter((p) => p === 'ordinary')).toHaveLength(3)
    }
    tokens.stop()
  })

  it('can fetch ordinary credentials while the short exchange is unavailable', async () => {
    const send = vi.fn()
    const token = new RelayToken({
      current: async () => ({ token: 'access', expiresAt: HOUR }),
      exchange: async () => {
        throw new AccountServiceError('unavailable', 'Offline', 503)
      },
      ordinary: async () => ({ token: 'ordinary', expiresAt: HOUR, validUntil: 12 * HOUR }),
      signedIn: () => true,
      needed: () => true,
      send,
    })
    await token.ready()
    expect(send.mock.lastCall?.[1]).toBeNull()
    expect(send.mock.lastCall?.[5]?.token).toBe('ordinary')
    token.stop()
  })

  it('retries a refused ordinary grant on reconnect without renewing the short grant', async () => {
    const send = vi.fn()
    const exchange = vi.fn(async () => ({ token: 'short', expiresAt: HOUR }))
    const grant = { token: 'ordinary', expiresAt: HOUR, validUntil: 12 * HOUR }
    const ordinary = vi
      .fn(async () => ({ ...grant, token: 'replacement' }))
      .mockResolvedValueOnce(grant)
      .mockRejectedValueOnce(new Error('offline'))
    const tokens = new RelayToken({
      current: async () => ({ token: 'access', expiresAt: HOUR }),
      exchange,
      ordinary,
      signedIn: () => true,
      needed: () => true,
      send,
    })
    await tokens.ready()
    tokens.unauthorized('ordinary')
    await tokens.ready()
    expect(ordinary).toHaveBeenCalledTimes(2)
    expect(send.mock.lastCall?.[5]?.token).toBeUndefined()
    tokens.reconnect()
    await tokens.ready()
    expect(send.mock.lastCall?.[5]?.token).toBe('replacement')
    expect(exchange).toHaveBeenCalledTimes(1)
    tokens.stop()
  })

  it('keeps B if A is refused late and the service sends A again', async () => {
    const t = tokens({ relayTokens: true })
    t.exchange
      .mockResolvedValueOnce({ token: 'A', expiresAt: HOUR })
      .mockResolvedValueOnce({ token: 'B', expiresAt: 2 * HOUR })
      .mockResolvedValueOnce({ token: 'A', expiresAt: 2 * HOUR })
    await t.token.ready()
    t.token.nodeTokensMissing()
    await t.token.ready()
    t.token.unauthorized('A')
    await vi.advanceTimersByTimeAsync(60_000)
    t.token.nodeTokensMissing()
    await t.token.ready()
    expect(t.sent.at(-1)?.[1]).toBe('B')
    t.token.stop()
  })

  it('preserves ordinary node deadlines only for an entirely empty table', async () => {
    const send = vi.fn()
    const node = { token: 'node', expiresAt: HOUR, validUntil: 18 * HOUR }
    const ordinary = vi.fn()
    for (const nodeTokens of [{ first: node }, {}, { other: node }]) {
      ordinary.mockResolvedValueOnce({
        token: 'ordinary',
        expiresAt: HOUR,
        validUntil: 18 * HOUR,
        nodeTokens,
      })
    }
    const tokens = new RelayToken({
      current: async () => ({ token: 'access', expiresAt: Date.now() + HOUR }),
      exchange: async () => ({ token: 'short', expiresAt: Date.now() + HOUR }),
      ordinary,
      signedIn: () => true,
      needed: () => true,
      send,
    })
    await tokens.ready()
    const nodes = () => send.mock.lastCall?.[5]?.nodeTokens
    const original = nodes().first.monotonicUntil
    await vi.advanceTimersByTimeAsync(4 * HOUR)
    expect(nodes().first.monotonicUntil).toBe(original)
    await vi.advanceTimersByTimeAsync(4 * HOUR)
    expect(Object.keys(nodes())).toEqual(['other'])
    tokens.stop()
  })

  it('drops missing ordinary nodes when the server disables extended validity', async () => {
    const send = vi.fn()
    const first = { token: 'first', expiresAt: HOUR, validUntil: 18 * HOUR }
    const other = { ...first, token: 'other' }
    const ordinary = vi
      .fn()
      .mockResolvedValueOnce({ ...first, nodeTokens: { first, other } })
      .mockResolvedValueOnce({
        token: 'legacy',
        expiresAt: 5 * HOUR,
        nodeTokens: { first: { token: 'short', expiresAt: 5 * HOUR } },
      })
    const tokens = new RelayToken({
      current: async () => ({ token: 'access', expiresAt: Date.now() + HOUR }),
      exchange: async () => ({ token: 'short', expiresAt: Date.now() + HOUR }),
      ordinary,
      signedIn: () => true,
      needed: () => true,
      send,
    })
    await tokens.ready()
    const nodes = () => send.mock.lastCall?.[5]?.nodeTokens
    expect(Object.keys(nodes())).toEqual(['first', 'other'])
    await vi.advanceTimersByTimeAsync(4 * HOUR)
    expect(Object.keys(nodes())).toEqual(['first'])
    tokens.stop()
  })

  it('keeps the independent short grant if only ordinary access needs a retry', async () => {
    const send = vi.fn()
    let token = 'first'
    const tokens = new RelayToken({
      current: async () => ({ token, expiresAt: HOUR }),
      exchange: async () => ({ token: 'short', expiresAt: HOUR }),
      ordinary: async (_, _current, invalidate) => {
        invalidate(true, token)
        token = 'next'
        return { token: 'ordinary', expiresAt: HOUR, validUntil: 12 * HOUR }
      },
      signedIn: () => true,
      needed: () => true,
      send,
    })
    await tokens.ready()
    expect(send.mock.lastCall?.slice(0, 2)).toEqual(['next', 'short'])
    expect(send.mock.lastCall?.[5]?.token).toBe('ordinary')
    tokens.stop()
  })

  it('gives the relays a relay token once the main relay takes them, renewed 10 minutes early', async () => {
    const t = tokens({ relayTokens: true })
    await t.token.ready()
    expect(t.sent).toEqual([['access-1', 'relay-1']])

    await vi.advanceTimersByTimeAsync(HOUR - RELAY_TOKEN_RENEW_MS - 1)
    expect(t.sent).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(t.sent.at(-1)).toEqual(['access-2', 'relay-2'])
    t.token.stop()
  })

  it('renews an hour-long relay token after 50 minutes on a clock two hours fast', async () => {
    const serverNow = Date.UTC(2026, 11, 28, 12)
    vi.setSystemTime(serverNow + 2 * HOUR)
    const api = new AccountApi('https://accounts.example.test', async () =>
      Response.json({ token: 'relay', expiresAt: serverNow + HOUR, expiresIn: 3600 }),
    )
    const t = tokens({ relayTokens: true, exchange: () => api.relayToken('access') })
    await t.token.ready()
    t.exchange.mockRejectedValueOnce(new Error('offline'))
    await vi.advanceTimersByTimeAsync(HOUR - RELAY_TOKEN_RENEW_MS - 1)
    expect(t.exchange).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(t.exchange).toHaveBeenCalledTimes(2)
    expect(t.sent.at(-1)).toEqual(['access-2', 'relay'])
    t.token.stop()
  })

  it('gives the relays the access token where the main relay takes no relay token', async () => {
    const t = tokens({ relayTokens: false })
    await t.token.ready()
    expect(t.sent).toEqual([['access-1', null]])
    await vi.advanceTimersByTimeAsync(HOUR)
    expect(t.sent.at(-1)).toEqual(['access-2', null])
    t.token.stop()
  })

  it('renews on schedule but keeps a usable relay during a rate limit and replaces it on recovery', async () => {
    const t = tokens({ relayTokens: true })
    t.exchange
      .mockResolvedValueOnce({ token: 'initial', expiresAt: HOUR, validUntil: 2 * HOUR })
      .mockRejectedValueOnce({ status: 429, retryAfter: 1200 })
    await t.token.ready()
    await vi.advanceTimersByTimeAsync(HOUR - RELAY_TOKEN_RENEW_MS - 1)
    expect(t.exchange).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(t.exchange).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1_200_000 - 1)
    expect(t.sent.at(-1)?.[1]).toBe('initial')
    expect(t.exchange).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(t.sent.at(-1)?.[1]).toBe('relay-1')
    expect(t.exchange).toHaveBeenCalledTimes(3)
    t.token.stop()
  })

  it('expires the main and individual node credentials independently through sleep and rollback', async () => {
    const send = vi.fn()
    const exchange = vi
      .fn()
      .mockResolvedValueOnce({
        token: 'main',
        expiresAt: HOUR,
        validUntil: 2 * HOUR,
        nodeTokens: {
          old: { token: 'legacy', expiresAt: HOUR },
          near: { token: 'nearby', expiresAt: HOUR, validUntil: 3 * HOUR },
        },
      })
      .mockRejectedValue(new Error('offline'))
    const token = new RelayToken({
      current: async () => ({ token: 'access', expiresAt: Date.now() + HOUR }),
      exchange,
      signedIn: () => true,
      needed: () => true,
      send,
    })
    await token.ready()
    vi.setSystemTime(HOUR)
    token.resume(true)
    await token.ready()
    expect(send.mock.calls.at(-1)?.[1]).toBe('main')
    expect(Object.keys(send.mock.calls.at(-1)?.[2])).toEqual(['near'])
    vi.setSystemTime(2 * HOUR)
    token.resume(true)
    await token.ready()
    expect(send.mock.calls.at(-1)?.[1]).toBeNull()
    expect(send.mock.calls.at(-1)?.[2]?.near?.token).toBe('nearby')
    vi.setSystemTime(-HOUR)
    token.resume()
    await vi.advanceTimersByTimeAsync(HOUR)
    expect(send.mock.calls.at(-1)?.[1]).toBeNull()
    expect(send.mock.calls.at(-1)?.[2]?.near).toBeUndefined()
    token.stop()
  })

  it('keeps a usable node even when the main grant arrives expired', async () => {
    const send = vi.fn()
    const token = new RelayToken({
      current: async () => ({ token: 'access', expiresAt: HOUR }),
      exchange: async () => ({
        token: 'expired',
        expiresAt: 0,
        nodeTokens: { nearby: { token: 'nearby', expiresAt: 0, validUntil: HOUR } },
      }),
      signedIn: () => true,
      needed: () => true,
      send,
    })
    await token.ready()
    expect(send.mock.calls.at(-1)?.[1]).toBeNull()
    expect(send.mock.calls.at(-1)?.[2]?.nearby?.token).toBe('nearby')
    token.stop()
  })

  it('propagates a fallback access refusal while a node survives a stalled renewal', async () => {
    const send = vi.fn()
    const pending = Promise.withResolvers<Expiring>()
    const token = new RelayToken({
      current: async () => ({ token: 'access', expiresAt: 2 * HOUR }),
      exchange: vi
        .fn()
        .mockResolvedValueOnce({
          token: 'main',
          expiresAt: HOUR,
          nodeTokens: { near: { token: 'node', expiresAt: HOUR, validUntil: 2 * HOUR } },
        })
        .mockReturnValueOnce(pending.promise),
      signedIn: () => true,
      needed: () => true,
      send,
    })
    await token.ready()
    await vi.advanceTimersByTimeAsync(HOUR + 1)
    token.unauthorized('access')
    const during = send.mock.calls.at(-1)
    pending.reject(new Error('offline'))
    await token.ready()
    expect(during?.[1]).toBeNull()
    expect(during?.[2]?.near?.token).toBe('node')
    expect(during?.[4]).toBe(true)
    token.stop()
  })

  it('drops a refused node even during renewal and keeps the other credentials', async () => {
    const send = vi.fn()
    const renewal = Promise.withResolvers<Expiring>()
    const exchange = vi
      .fn()
      .mockResolvedValueOnce({
        token: 'main',
        expiresAt: HOUR,
        validUntil: 2 * HOUR,
        nodeTokens: {
          a: { token: 'one', expiresAt: HOUR },
          b: { token: 'two', expiresAt: HOUR },
        },
      })
      .mockReturnValueOnce(renewal.promise)
    const token = new RelayToken({
      current: async () => ({ token: 'access', expiresAt: Date.now() + HOUR }),
      exchange,
      signedIn: () => true,
      needed: () => true,
      send,
    })
    await token.ready()
    token.nodeTokensMissing()
    await vi.advanceTimersByTimeAsync(0)
    token.nodeTokensMissing({ id: 'a', token: 'one' })
    token.nodeTokensMissing({ id: 'b', token: 'stale' })
    expect(Object.keys(send.mock.calls.at(-1)?.[2])).toEqual(['b'])
    renewal.reject(new Error('offline'))
    await token.ready()
    expect(exchange).toHaveBeenCalledTimes(2)
    expect(send.mock.calls.at(-1)?.[1]).toBe('main')
    expect(Object.keys(send.mock.calls.at(-1)?.[2])).toEqual(['b'])
    token.stop()
  })

  it.each([
    new AccountServiceError('invalid_token', 'Unauthorized', 401),
    new AccountServiceError('account_disabled', 'Disabled', 403),
  ])('clears all tokens on an explicit sign-in refusal ($code)', async (error) => {
    const t = tokens({ relayTokens: true })
    t.exchange
      .mockResolvedValueOnce({ token: 'initial', expiresAt: HOUR, validUntil: 2 * HOUR })
      .mockRejectedValueOnce(error)
    await t.token.ready()
    await vi.advanceTimersByTimeAsync(HOUR - RELAY_TOKEN_RENEW_MS)
    expect(t.sent.at(-1)).toEqual([null, null])
    t.token.stop()
  })

  it.each([
    new AccountServiceError('account_disabled', 'Disabled', 403),
    new AccountServiceError('signed_out', 'Signed out', 401),
  ])('blocks the rejected access after $code even if the next renewal fails', async (error) => {
    const t = tokens({ relayTokens: true })
    t.current.mockResolvedValue({ token: 'old', expiresAt: 2 * HOUR })
    t.exchange
      .mockResolvedValueOnce({ token: 'first', expiresAt: HOUR })
      .mockRejectedValueOnce(error)
      .mockRejectedValueOnce(new AccountServiceError('unavailable', 'Service unavailable', 503))
    await t.token.ready()
    await vi.advanceTimersByTimeAsync(HOUR - RELAY_TOKEN_RENEW_MS + 60_000)
    expect(t.sent.at(-1)).toEqual([null, null])
    expect(t.current).toHaveBeenLastCalledWith('old')
    expect(t.exchange).toHaveBeenCalledTimes(2)
    t.current.mockResolvedValue({ token: 'new', expiresAt: 2 * HOUR })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(t.sent.at(-1)).toEqual(['new', null])
    t.token.stop()
  })

  it('clears the previous account on a direct switch and ignores its late exchange', async () => {
    let account = 'a'
    const send = vi.fn()
    const late = Promise.withResolvers<Expiring>()
    const exchange = vi
      .fn()
      .mockResolvedValueOnce({ token: 'relay-a', expiresAt: HOUR, validUntil: 2 * HOUR })
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce({ token: 'relay-b', expiresAt: 2 * HOUR })
    const token = new RelayToken({
      current: async () => ({ token: account, expiresAt: Date.now() + HOUR }),
      exchange,
      signedIn: () => account,
      needed: () => true,
      send,
    })
    await token.ready()
    await vi.advanceTimersByTimeAsync(HOUR - RELAY_TOKEN_RENEW_MS)
    account = 'b'
    token.update()
    expect(send.mock.calls.at(-1)?.slice(0, 2)).toEqual([null, null])
    await token.ready()
    late.resolve({ token: 'late', expiresAt: 2 * HOUR })
    await vi.advanceTimersByTimeAsync(0)
    expect(send.mock.calls.at(-1)?.slice(0, 2)).toEqual(['b', 'relay-b'])
    token.stop()
  })

  it('withdraws a refused relay immediately even when a renewal is still in flight', async () => {
    const t = tokens({ relayTokens: true })
    const pending = Promise.withResolvers<Expiring>()
    t.exchange
      .mockResolvedValueOnce({ token: 'initial', expiresAt: HOUR, validUntil: 2 * HOUR })
      .mockReturnValueOnce(pending.promise)
    await t.token.ready()
    expect(t.sent).toEqual([['access-1', 'initial']])
    await vi.advanceTimersByTimeAsync(HOUR - RELAY_TOKEN_RENEW_MS)
    expect(t.exchange).toHaveBeenCalledTimes(2)
    t.token.unauthorized('initial')
    expect(t.sent.at(-1)?.[1]).toBeNull()
    pending.reject(new Error('offline'))
    await t.token.ready()
    expect(t.sent.at(-1)?.[1]).toBeNull()
    t.token.stop()
  })

  it('keeps a relay token that still lasts when a new one cannot be had, and tries again soon', async () => {
    let fail = false
    let count = 0
    const t = tokens({
      relayTokens: true,
      exchange: async () => {
        if (fail) throw new Error('offline')
        return { token: `relay-${++count}`, expiresAt: Date.now() + HOUR }
      },
    })
    await t.token.ready()
    fail = true
    await vi.advanceTimersByTimeAsync(HOUR - RELAY_TOKEN_RENEW_MS)
    expect(t.sent.at(-1)).toEqual(['access-2', 'relay-1'])

    // Once it has lapsed the relays get the access token, which the main relay alone takes.
    await vi.advanceTimersByTimeAsync(RELAY_TOKEN_RENEW_MS)
    expect(t.sent.at(-1)).toEqual([expect.stringMatching(/^access-/), null])

    fail = false
    await vi.advanceTimersByTimeAsync(60_000)
    expect(t.sent.at(-1)?.[1]).toBe('relay-2')
    t.token.stop()
  })

  it('keeps a 12h relay token across hourly access refreshes and transient offline blips until actual expiry', async () => {
    const TWELVE_HOURS = 12 * HOUR
    let offlineAccess = false
    let failExchange = false
    let accessCount = 0
    let relayCount = 0
    const sent: [string | null, string | null][] = []
    const exchange = vi.fn(async (): Promise<Expiring> => {
      if (failExchange) throw new Error('offline')
      return { token: `relay-${++relayCount}`, expiresAt: Date.now() + TWELVE_HOURS }
    })
    const token = new RelayToken({
      current: async () => {
        if (offlineAccess) return null
        return { token: `access-${++accessCount}`, expiresAt: Date.now() + HOUR }
      },
      exchange,
      signedIn: () => true,
      needed: () => true,
      send: (access, relay) => sent.push([access, relay]),
    })
    await token.ready()
    expect(sent).toEqual([['access-1', 'relay-1']])
    expect(exchange).toHaveBeenCalledTimes(1)

    // At 1h, access token expires transiently while offline: must NOT wipe the valid 12h relay token.
    offlineAccess = true
    failExchange = true
    await vi.advanceTimersByTimeAsync(HOUR)
    expect(sent).toHaveLength(1)

    // 60s later access token recovers, exchange still fails: existing 12h relay token is still fresh
    // so exchange is not even needed and regional nodes stay active.
    offlineAccess = false
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sent.at(-1)).toEqual(['access-2', 'relay-1'])
    expect(exchange).toHaveBeenCalledTimes(1)

    // Advance to the 10-minute renewal window (11h50m total) while exchange is offline: keeps relay-1
    // until it actually expires at 12h (not dropping 30s early).
    await vi.advanceTimersByTimeAsync(TWELVE_HOURS - HOUR - 60_000 - RELAY_TOKEN_RENEW_MS)
    expect(sent.at(-1)?.[1]).toBe('relay-1')
    expect(exchange.mock.calls.length).toBeGreaterThanOrEqual(2)

    await vi.advanceTimersByTimeAsync(RELAY_TOKEN_RENEW_MS - 5_000)
    expect(sent.at(-1)?.[1]).toBe('relay-1')

    // At exact expiry (12h), falls back to access token until exchange recovers.
    await vi.advanceTimersByTimeAsync(5_000)
    expect(sent.at(-1)?.[1]).toBeNull()

    failExchange = false
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sent.at(-1)?.[1]).toBe('relay-2')
    token.stop()
  })

  it('hands on neither once signed out', async () => {
    let signedIn = true
    const sent: [string | null, string | null][] = []
    const token = new RelayToken({
      current: async () => ({ token: 'access', expiresAt: Date.now() + HOUR }),
      exchange: async () => ({ token: 'relay', expiresAt: Date.now() + HOUR }),
      signedIn: () => signedIn,
      needed: () => true,
      send: (access, relay) => sent.push([access, relay]),
    })
    await token.ready()
    signedIn = false
    token.update()
    expect(sent).toEqual([
      ['access', 'relay'],
      [null, null],
    ])
    token.stop()
  })

  it('hands on the tokens of a new sign-in, not those a read of the last one brings', async () => {
    let signedIn = true
    let answerFirst!: (value: Expiring) => void
    const first = new Promise<Expiring>((resolve) => {
      answerFirst = resolve
    })
    const current = vi
      .fn<() => Promise<Expiring>>()
      .mockReturnValueOnce(first)
      .mockImplementation(async () => ({ token: 'access-b', expiresAt: Date.now() + HOUR }))
    const sent: [string | null, string | null][] = []
    const token = new RelayToken({
      current,
      signedIn: () => signedIn,
      needed: () => true,
      send: (access, relay) => sent.push([access, relay]),
    })
    token.update()
    signedIn = false
    token.update()
    signedIn = true
    await token.ready()
    answerFirst({ token: 'access-a', expiresAt: Date.now() + HOUR })
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toEqual([
      [null, null],
      ['access-b', null],
    ])
    token.stop()
  })

  it("reads the main relay's features at most every 10 minutes, keeping the last answer", async () => {
    let answer: string[] | Error = ['hosts', 'relay-tokens']
    const read = vi.fn(async () => {
      if (answer instanceof Error) throw answer
      return answer
    })
    const features = new RelayFeatures(read)
    expect(await features.has('relay-tokens')).toBe(true)
    answer = new Error('offline')
    expect(await features.has('relay-tokens')).toBe(true)
    expect(read).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(await features.has('relay-tokens')).toBe(true)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('refreshes immediately when a relay refuses the active relay token and ignores stale refusals', async () => {
    const t = tokens({ relayTokens: true })
    await t.token.ready()
    expect(t.sent).toEqual([['access-1', 'relay-1']])

    // Multiple regions reporting 4401 for the same stale token coalesce into a single refresh.
    t.token.unauthorized('relay-1')
    t.token.unauthorized('relay-1')
    await vi.advanceTimersByTimeAsync(0)
    expect(t.sent).toEqual([
      ['access-1', 'relay-1'],
      ['access-1', null],
      ['access-2', 'relay-2'],
    ])
    expect(t.exchange).toHaveBeenCalledTimes(2)

    // A late 4401 for the superseded token does not trigger another refresh.
    t.token.unauthorized('relay-1')
    await vi.advanceTimersByTimeAsync(0)
    expect(t.exchange).toHaveBeenCalledTimes(2)
    t.token.stop()
  })

  it('passes the refused access token to current() when relays take access tokens directly', async () => {
    const refusedArgs: Array<string | null | undefined> = []
    let count = 0
    const sent: [string | null, string | null][] = []
    const token = new RelayToken({
      current: async (refused) => {
        refusedArgs.push(refused)
        return { token: `access-${++count}`, expiresAt: Date.now() + HOUR }
      },
      exchange: async () => null,
      signedIn: () => true,
      needed: () => true,
      send: (access, relay) => sent.push([access, relay]),
    })
    await token.ready()
    expect(sent).toEqual([['access-1', null]])

    token.unauthorized('access-1')
    await vi.advanceTimersByTimeAsync(0)
    expect(refusedArgs).toEqual([undefined, 'access-1'])
    expect(sent).toEqual([
      ['access-1', null],
      [null, null],
      ['access-2', null],
    ])
    token.stop()
  })

  it('rate-limits repeated 4401 refusals to avoid spin-looping the account service', async () => {
    const t = tokens({ relayTokens: true })
    await t.token.ready()

    // First refusal refreshes immediately.
    t.token.unauthorized('relay-1')
    await vi.advanceTimersByTimeAsync(0)
    expect(t.sent.at(-1)).toEqual(['access-2', 'relay-2'])

    // Immediate refusal of the freshly minted token waits out the cooldown.
    t.token.unauthorized('relay-2')
    t.token.unauthorized('relay-2')
    await vi.advanceTimersByTimeAsync(UNAUTHORIZED_COOLDOWN_MS - 1)
    expect(t.sent).toHaveLength(4)
    expect(t.sent.at(-1)).toEqual(['access-2', null])
    expect(t.exchange).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(1)
    expect(t.sent).toHaveLength(5)
    expect(t.exchange).toHaveBeenCalledTimes(3)
    expect(t.sent.at(-1)).toEqual(['access-3', 'relay-3'])
    t.token.stop()
  })

  it('still recovers on 4401 after a transient offline read failure', async () => {
    let offline = false
    let count = 0
    const sent: [string | null, string | null][] = []
    const token = new RelayToken({
      current: async () => {
        if (offline) return null
        return { token: `access-${++count}`, expiresAt: Date.now() + HOUR }
      },
      exchange: async () => ({ token: `relay-${count}`, expiresAt: Date.now() + HOUR }),
      signedIn: () => true,
      needed: () => true,
      send: (access, relay) => sent.push([access, relay]),
    })
    await token.ready()
    expect(sent).toEqual([['access-1', 'relay-1']])

    // Scheduled renewal fails while offline; remote-host still holds relay-1.
    offline = true
    await vi.advanceTimersByTimeAsync(HOUR - RELAY_TOKEN_RENEW_MS)
    expect(sent).toHaveLength(1)

    // Network returns before the next 60s retry and a relay rejects stale relay-1.
    offline = false
    await vi.advanceTimersByTimeAsync(5_000)
    token.unauthorized('relay-1')
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toEqual([
      ['access-1', 'relay-1'],
      ['access-1', null],
      ['access-2', 'relay-2'],
    ])
    token.stop()
  })

  it('does not keep a refused relay token when exchange fails transiently', async () => {
    let failExchange = false
    let count = 0
    const sent: [string | null, string | null][] = []
    const token = new RelayToken({
      current: async () => ({ token: `access-${++count}`, expiresAt: Date.now() + HOUR }),
      exchange: async () => {
        if (failExchange) throw new Error('offline')
        return { token: `relay-${count}`, expiresAt: Date.now() + HOUR }
      },
      signedIn: () => true,
      needed: () => true,
      send: (access, relay) => sent.push([access, relay]),
    })
    await token.ready()
    expect(sent).toEqual([['access-1', 'relay-1']])

    failExchange = true
    token.unauthorized('relay-1')
    await vi.advanceTimersByTimeAsync(0)
    expect(sent.at(-1)).toEqual(['access-2', null])
    token.stop()
  })

  it('refreshes immediately on resume() when the wall clock jumped past renewal without timers advancing', async () => {
    let wallNow = 1_000_000
    let count = 0
    const sent: [string | null, string | null][] = []
    const token = new RelayToken({
      current: async () => ({ token: `access-${++count}`, expiresAt: wallNow + HOUR }),
      exchange: async () => ({ token: `relay-${count}`, expiresAt: wallNow + HOUR }),
      signedIn: () => true,
      needed: () => true,
      send: (access, relay) => sent.push([access, relay]),
      now: () => wallNow,
    })
    await token.ready()
    expect(sent).toEqual([['access-1', 'relay-1']])

    // Simulate a 2-hour VM suspend: wall clock jumps +2h while monotonic timers do not advance.
    wallNow += 2 * HOUR
    token.resume()
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toEqual([
      ['access-1', 'relay-1'],
      ['access-1', null],
      ['access-2', 'relay-2'],
    ])
    token.stop()
  })

  it('re-arms the renewal timer for remaining wall-clock time after a shorter suspend', async () => {
    let wallNow = 1_000_000
    let count = 0
    const sent: [string | null, string | null][] = []
    const token = new RelayToken({
      current: async () => ({ token: `access-${++count}`, expiresAt: wallNow + HOUR }),
      exchange: async () => ({ token: `relay-${count}`, expiresAt: wallNow + HOUR }),
      signedIn: () => true,
      needed: () => true,
      send: (access, relay) => sent.push([access, relay]),
      now: () => wallNow,
    })
    await token.ready()
    expect(sent).toHaveLength(1)

    // Simulate a 20-minute suspend inside the 50-minute renewal window: wall clock advances 20m,
    // monotonic timer does not. resume() should re-arm for the remaining 30 minutes.
    wallNow += 20 * 60_000
    token.resume()
    await vi.advanceTimersByTimeAsync(30 * 60_000 - 1)
    expect(sent).toHaveLength(1)

    wallNow += 30 * 60_000
    await vi.advanceTimersByTimeAsync(1)
    expect(sent).toHaveLength(2)
    expect(sent.at(-1)).toEqual(['access-2', 'relay-2'])
    token.stop()
  })

  it('honors 429 retryAfter and skips exchange during the rate-limit window even on unauthorized()', async () => {
    let rateLimited = true
    let calls = 0
    const sent: [string | null, string | null][] = []
    const exchange = vi.fn(async (): Promise<Expiring> => {
      calls++
      if (rateLimited) {
        const err = Object.assign(new Error('Too many requests'), {
          status: 429,
          code: 'rate_limited',
          retryAfter: 300,
        })
        throw err
      }
      return { token: `relay-${calls}`, expiresAt: Date.now() + HOUR }
    })
    const token = new RelayToken({
      current: async () => ({ token: 'access-1', expiresAt: Date.now() + HOUR }),
      exchange,
      signedIn: () => true,
      needed: () => true,
      send: (access, relay) => sent.push([access, relay]),
    })
    await token.ready()
    expect(exchange).toHaveBeenCalledTimes(1)
    expect(sent.at(-1)).toEqual(['access-1', null])

    // Calling unauthorized() or advancing less than 300s must NOT hit /api/v1/relay/token again.
    token.unauthorized('access-1')
    await vi.advanceTimersByTimeAsync(299_000)
    expect(exchange).toHaveBeenCalledTimes(1)

    rateLimited = false
    await vi.advanceTimersByTimeAsync(1_000)
    expect(exchange).toHaveBeenCalledTimes(2)
    expect(sent.at(-1)).toEqual(['access-1', 'relay-2'])
    token.stop()
  })

  it.each([-1, 1])('waits all 60 seconds across a clock correction (%i day)', async (sign) => {
    const now = Date.UTC(2026, 11, 28)
    vi.setSystemTime(now + sign * 24 * HOUR)
    const t = tokens({ relayTokens: true })
    t.exchange.mockRejectedValueOnce({ status: 429, retryAfter: 60 })
    await t.token.ready()
    await vi.advanceTimersByTimeAsync(10_000)
    vi.setSystemTime(now + 10_000)
    t.token.resume()
    t.token.unauthorized('access-1')
    await vi.advanceTimersByTimeAsync(49_999)
    expect(t.exchange).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(t.exchange).toHaveBeenCalledTimes(2)
    t.token.stop()
  })

  it('does not renew late or reuse an expired relay token after a clock rollback', async () => {
    const t = tokens({ relayTokens: true })
    await t.token.ready()
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    vi.setSystemTime(Date.now() - 24 * HOUR)
    t.token.resume()
    t.exchange.mockRejectedValue(new Error('offline'))
    await vi.advanceTimersByTimeAsync(30 * 60_000 - 1)
    expect(t.exchange).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(t.exchange).toHaveBeenCalledTimes(2)
    expect(t.sent.at(-1)?.[1]).toBe('relay-1')
    await vi.advanceTimersByTimeAsync(RELAY_TOKEN_RENEW_MS)
    expect(t.sent.at(-1)?.[1]).toBeNull()
    t.token.stop()
  })

  it('renews immediately after twelve hours of sleep with suspended timers', async () => {
    const t = tokens({ relayTokens: true })
    await t.token.ready()
    vi.setSystemTime(Date.now() + 12 * HOUR)
    t.token.resume()
    await vi.advanceTimersByTimeAsync(0)
    expect(t.exchange).toHaveBeenCalledTimes(2)
    expect(t.sent.at(-1)?.[1]).toBe('relay-2')
    t.token.stop()
  })

  it('notices sleep after the clock has already been corrected backwards', async () => {
    const t = tokens({ relayTokens: true })
    await t.token.ready()
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    vi.setSystemTime(Date.now() - 24 * HOUR)
    t.token.resume()
    vi.setSystemTime(Date.now() + 12 * HOUR)
    t.token.resume()
    await vi.advanceTimersByTimeAsync(0)
    expect(t.exchange).toHaveBeenCalledTimes(2)
    t.token.stop()
  })

  it('retries a refused relay credential once on an OS wake', async () => {
    const t = tokens({ relayTokens: true })
    await t.token.ready()
    t.token.unauthorized('relay-1')
    await t.token.ready()
    t.token.unauthorized('relay-2')
    expect(t.exchange).toHaveBeenCalledTimes(2)
    vi.setSystemTime(Date.now() + 2 * HOUR)
    t.token.resume(true)
    t.token.resume(true)
    await t.token.ready()
    expect(t.sent.at(-1)).toEqual(['access-3', 'relay-3'])
    t.token.unauthorized('relay-3')
    await vi.advanceTimersByTimeAsync(UNAUTHORIZED_COOLDOWN_MS - 1)
    expect(t.exchange).toHaveBeenCalledTimes(3)
    t.token.stop()
  })

  it('retries a pending refusal on reconnect and coalesces repeated network changes', async () => {
    const t = tokens({ relayTokens: true })
    await t.token.ready()
    t.token.unauthorized('relay-1')
    await t.token.ready()
    t.token.unauthorized('relay-2')
    t.token.reconnect()
    await t.token.ready()
    expect(t.sent.at(-1)?.[1]).toBe('relay-3')
    t.token.unauthorized('relay-3')
    for (let i = 0; i < 29; i++) {
      await vi.advanceTimersByTimeAsync(1_000)
      t.token.reconnect()
    }
    expect(t.current).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1_000)
    await t.token.ready()
    expect(t.sent.at(-1)?.[1]).toBe('relay-4')
    t.token.reconnect()
    expect(t.current).toHaveBeenCalledTimes(4)
    t.token.stop()
  })

  it('coalesces a wake and its network change even if the next relay refuses immediately', async () => {
    const t = tokens({ relayTokens: true })
    await t.token.ready()
    t.token.unauthorized('relay-1')
    await t.token.ready()
    t.token.unauthorized('relay-2')
    t.token.resume(true)
    await t.token.ready()
    t.token.unauthorized('relay-3')
    t.token.reconnect()
    await vi.advanceTimersByTimeAsync(29_999)
    expect(t.exchange).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(t.exchange).toHaveBeenCalledTimes(4)
    t.token.stop()
  })

  it('retries once if the old connection fails after a network change', async () => {
    const t = tokens({ relayTokens: true })
    await t.token.ready()
    const old = Promise.withResolvers<Expiring>()
    t.current.mockReturnValueOnce(old.promise)
    t.token.unauthorized('relay-1')
    t.token.reconnect()
    t.token.reconnect()
    expect(t.current).toHaveBeenCalledTimes(2)
    old.reject(new Error('offline'))
    await vi.advanceTimersByTimeAsync(0)
    expect(t.current).toHaveBeenCalledTimes(3)
    expect(t.sent.at(-1)?.[1]).toBe('relay-2')
    t.token.stop()
  })

  it.each([
    ['offline', new Error('offline'), 0],
    ['429', { status: 429 }, 60_000],
    ['Retry-After', { retryAfter: 300 }, 300_000],
  ] as const)(
    'coalesces network changes during a failed exchange (%s)',
    async (_, error, delay) => {
      const t = tokens({ relayTokens: true })
      await t.token.ready()
      const old = Promise.withResolvers<Expiring>()
      t.exchange.mockReturnValueOnce(old.promise)
      t.token.unauthorized('relay-1')
      await vi.advanceTimersByTimeAsync(0)
      expect(t.exchange).toHaveBeenCalledTimes(2)
      t.token.reconnect()
      t.token.reconnect()
      old.reject(error)
      if (delay) {
        await vi.advanceTimersByTimeAsync(delay - 1)
        expect(t.exchange).toHaveBeenCalledTimes(2)
      }
      await vi.advanceTimersByTimeAsync(delay ? 1 : 0)
      expect(t.sent).toEqual([
        ['access-1', 'relay-1'],
        ['access-1', null],
        ['access-2', null],
        ['access-3', 'relay-2'],
      ])
      await vi.advanceTimersByTimeAsync(60_000)
      expect(t.exchange).toHaveBeenCalledTimes(3)
      t.token.stop()
    },
  )

  it('does not shorten Retry-After on reconnect', async () => {
    const t = tokens({ relayTokens: true })
    t.exchange.mockRejectedValueOnce({ status: 429, retryAfter: 300 })
    await t.token.ready()
    t.token.unauthorized('access-1')
    t.token.reconnect()
    await vi.advanceTimersByTimeAsync(299_999)
    expect(t.current).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(t.exchange).toHaveBeenCalledTimes(2)
    t.token.stop()
  })

  it.each(['wake', 'timer'])('keeps a refusal across early access renewal on %s', async (when) => {
    const t = tokens({ relayTokens: true })
    await t.token.ready()
    t.token.unauthorized('relay-1')
    await t.token.ready()
    t.current.mockResolvedValueOnce({ token: 'short', expiresAt: Date.now() + 105_000 })
    t.token.unauthorized('relay-2')
    await vi.advanceTimersByTimeAsync(60_000)
    // Access is due in 45 seconds, before the 60-second refusal cooldown.
    t.token.unauthorized('relay-3')
    if (when === 'wake') t.token.resume(true)
    else await vi.advanceTimersByTimeAsync(45_000)
    await t.token.ready()
    expect(t.sent.at(-1)?.[1]).toBe('relay-4')
    t.token.stop()
  })

  it('keeps consecutive 4401 waits at one minute while 429 waits increase', async () => {
    const t = tokens({ relayTokens: true })
    await t.token.ready()
    t.token.unauthorized('relay-1')
    await t.token.ready()
    for (let i = 0; i < 3; i++) {
      t.token.unauthorized(`relay-${i + 2}`)
      await vi.advanceTimersByTimeAsync(59_999)
      expect(t.exchange).toHaveBeenCalledTimes(i + 2)
      await vi.advanceTimersByTimeAsync(1)
      expect(t.exchange).toHaveBeenCalledTimes(i + 3)
    }
    t.token.stop()

    const limited = tokens({ relayTokens: true })
    limited.exchange.mockRejectedValue({ status: 429 })
    await limited.token.ready()
    await vi.advanceTimersByTimeAsync(60_000 + 120_000 + 240_000 - 1)
    expect(limited.exchange).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(limited.exchange).toHaveBeenCalledTimes(4)
    limited.token.stop()
  })

  it('keeps a server retry delay on an OS wake after a relay refusal', async () => {
    const t = tokens({ relayTokens: true })
    t.exchange.mockRejectedValueOnce({ status: 429, retryAfter: 300 })
    await t.token.ready()
    t.token.unauthorized('access-1')
    vi.setSystemTime(Date.now() + 2 * HOUR)
    t.token.resume(true)
    await vi.advanceTimersByTimeAsync(299_999)
    expect(t.current).toHaveBeenCalledTimes(1)
    expect(t.exchange).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(t.exchange).toHaveBeenCalledTimes(2)
    t.token.stop()
  })

  it('replaces a refused relay when access renews before the retry timer', async () => {
    const t = tokens({ relayTokens: true })
    await t.token.ready()
    t.current.mockResolvedValueOnce({ token: 'short', expiresAt: 30_000 })
    t.token.unauthorized('relay-1')
    await vi.advanceTimersByTimeAsync(0)
    t.token.unauthorized('relay-2')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(t.current).toHaveBeenCalledTimes(3)
    expect(t.exchange).toHaveBeenCalledTimes(3)
    expect(t.sent.at(-1)).toEqual(['access-2', 'relay-3'])
    await vi.advanceTimersByTimeAsync(30_000)
    expect(t.exchange).toHaveBeenCalledTimes(3)
    t.token.stop()
  })

  it('keeps the 4401 cooldown when the wall clock jumps forward', async () => {
    const t = tokens({ relayTokens: true })
    await t.token.ready()
    t.token.unauthorized('relay-1')
    await vi.advanceTimersByTimeAsync(0)
    t.token.unauthorized('relay-2')
    vi.setSystemTime(Date.now() + 24 * HOUR)
    t.token.resume()
    await vi.advanceTimersByTimeAsync(UNAUTHORIZED_COOLDOWN_MS - 1)
    expect(t.exchange).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(t.exchange).toHaveBeenCalledTimes(3)
    t.token.stop()
  })

  it('does not send a token with no lifetime left at receipt', async () => {
    const t = tokens({ relayTokens: true })
    t.exchange.mockResolvedValueOnce({ token: 'expired', expiresAt: Date.now() })
    await t.token.ready()
    expect(t.sent).toEqual([['access-1', null]])
    t.token.stop()
  })

  it('still renews access during a longer relay rate limit', async () => {
    const t = tokens({ relayTokens: true })
    t.exchange.mockRejectedValueOnce({ status: 429, retryAfter: 4000 })
    await t.token.ready()
    await vi.advanceTimersByTimeAsync(HOUR)
    expect(t.sent.at(-1)).toEqual(['access-2', null])
    expect(t.exchange).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(400_000)
    expect(t.exchange).toHaveBeenCalledTimes(2)
    expect(t.sent.at(-1)?.[1]).toBe('relay-1')
    t.token.stop()
  })

  it('does not restart the node retry cooldown when the wall clock rolls back', async () => {
    const t = tokens({ relayTokens: true })
    await t.token.ready()
    t.token.nodeTokensMissing()
    await vi.advanceTimersByTimeAsync(0)
    expect(t.exchange).toHaveBeenCalledTimes(2)
    vi.setSystemTime(Date.now() - 24 * HOUR)
    await vi.advanceTimersByTimeAsync(UNAUTHORIZED_COOLDOWN_MS - 1)
    t.token.nodeTokensMissing()
    await vi.advanceTimersByTimeAsync(0)
    expect(t.exchange).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    t.token.nodeTokensMissing()
    await vi.advanceTimersByTimeAsync(0)
    expect(t.exchange).toHaveBeenCalledTimes(3)
    t.token.stop()
  })

  it('keeps the same cooldown after a third consecutive 4401 refusal', async () => {
    const t = tokens({ relayTokens: true })
    await t.token.ready()

    // 1st refusal: immediate.
    t.token.unauthorized('relay-1')
    await vi.advanceTimersByTimeAsync(0)
    expect(t.exchange).toHaveBeenCalledTimes(2)

    // The second refusal waits a minute.
    t.token.unauthorized('relay-2')
    await vi.advanceTimersByTimeAsync(UNAUTHORIZED_COOLDOWN_MS - 1)
    expect(t.exchange).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(t.exchange).toHaveBeenCalledTimes(3)

    // The third waits exactly as long as the second.
    t.token.unauthorized('relay-3')
    await vi.advanceTimersByTimeAsync(UNAUTHORIZED_COOLDOWN_MS - 1)
    expect(t.exchange).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(t.exchange).toHaveBeenCalledTimes(4)
    t.token.stop()
  })

  it('keeps a scheduled refusal when a node refresh gets the first timer slot', async () => {
    const t = tokens({ relayTokens: true })
    await t.token.ready()
    t.token.unauthorized('relay-1')
    await t.token.ready()
    t.token.unauthorized('relay-2')
    await vi.advanceTimersByTimeAsync(60_000)

    // The node's timer was registered first, so it runs before the pending refusal is retried.
    setTimeout(() => t.token.nodeTokensMissing(), 60_000)
    t.token.unauthorized('relay-3')
    t.exchange.mockRejectedValueOnce(new Error('offline'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(t.exchange).toHaveBeenCalledTimes(4)
    expect(t.sent).toEqual([
      ['access-1', 'relay-1'],
      ['access-1', null],
      ['access-2', 'relay-2'],
      ['access-2', null],
      ['access-3', 'relay-3'],
      ['access-3', null],
      ['access-4', null],
    ])
    t.token.reconnect()
    await t.token.ready()
    expect(t.sent.slice(7)).toEqual([['access-5', 'relay-4']])
    t.token.stop()
  })

  it('skips a cached relay refused during ordinary access renewal', async () => {
    const t = tokens({ relayTokens: true })
    t.current.mockResolvedValueOnce({ token: 'first', expiresAt: Date.now() + 30_000 })
    await t.token.ready()
    const access = Promise.withResolvers<Expiring>()
    t.current.mockReturnValueOnce(access.promise)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(t.current).toHaveBeenCalledTimes(2)
    t.token.unauthorized('relay-1')
    access.resolve({ token: 'next', expiresAt: Date.now() + HOUR })
    await vi.advanceTimersByTimeAsync(0)
    expect(t.sent).toEqual([
      ['first', 'relay-1'],
      ['first', null],
      ['next', 'relay-2'],
    ])
    await vi.advanceTimersByTimeAsync(100)
    t.token.unauthorized('relay-2')
    await vi.advanceTimersByTimeAsync(59_999 - 100)
    expect(t.exchange).toHaveBeenCalledTimes(2)
    expect(t.sent).toHaveLength(4)
    expect(t.sent.at(-1)).toEqual(['next', null])
    await vi.advanceTimersByTimeAsync(1)
    expect(t.exchange).toHaveBeenCalledTimes(3)
    expect(t.sent.slice(4)).toEqual([['access-1', 'relay-3']])
    t.token.stop()
  })

  it.each(['same token', 'offline', '429'])(
    'never sends a relay refused during a node exchange (%s)',
    async (outcome) => {
      const t = tokens({ relayTokens: true })
      await t.token.ready()
      const node = Promise.withResolvers<Expiring>()
      t.exchange.mockReturnValueOnce(node.promise)
      t.token.nodeTokensMissing()
      await vi.advanceTimersByTimeAsync(0)
      expect(t.exchange).toHaveBeenCalledTimes(2)
      t.token.unauthorized('relay-1')
      if (outcome === 'same token') node.resolve({ token: 'relay-1', expiresAt: Date.now() + HOUR })
      else if (outcome === '429') node.reject({ status: 429, retryAfter: 300 })
      else node.reject(new Error('offline'))
      await vi.advanceTimersByTimeAsync(0)
      expect(t.sent).toEqual([
        ['access-1', 'relay-1'],
        ['access-1', null],
        ['access-2', null],
      ])
      const delay = outcome === '429' ? 300_000 : 60_000
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(t.exchange).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(1)
      expect(t.sent.slice(3)).toEqual([['access-3', 'relay-2']])
      t.token.stop()
    },
  )

  it('skips a refused access credential when there is no relay replacement', async () => {
    const t = tokens({ relayTokens: false })
    await t.token.ready()
    t.current.mockResolvedValueOnce({ token: 'access-1', expiresAt: Date.now() + HOUR })
    t.token.unauthorized('access-1')
    await t.token.ready()
    expect(t.sent).toEqual([
      ['access-1', null],
      [null, null],
    ])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(t.current.mock.calls.at(-1)).toEqual(['access-1'])
    expect(t.sent.slice(2)).toEqual([['access-2', null]])
    t.token.stop()
  })

  // yuyu: a missing node token forces renewal even when the main relay token is fresh.
  it('retries a forced node token exchange after the rate limit without dropping the relay', async () => {
    const t = tokens({ relayTokens: true })
    await t.token.ready()
    t.exchange.mockRejectedValueOnce({ status: 429, retryAfter: 300 })
    t.token.nodeTokensMissing()
    await vi.advanceTimersByTimeAsync(0)
    expect(t.exchange).toHaveBeenCalledTimes(2)
    expect(t.sent.at(-1)?.[1]).toBe('relay-1')

    await vi.advanceTimersByTimeAsync(UNAUTHORIZED_COOLDOWN_MS)
    t.token.nodeTokensMissing()
    await vi.advanceTimersByTimeAsync(300_000 - UNAUTHORIZED_COOLDOWN_MS - 1)
    expect(t.exchange).toHaveBeenCalledTimes(2)
    expect(t.sent.at(-1)?.[1]).toBe('relay-1')
    await vi.advanceTimersByTimeAsync(1)
    expect(t.exchange).toHaveBeenCalledTimes(3)
    expect(t.sent.at(-1)?.[1]).toBe('relay-2')
    t.token.stop()
  })

  it('remembers a relay refusal during a rate-limited node renewal', async () => {
    const t = tokens({ relayTokens: true })
    await t.token.ready()
    t.exchange.mockRejectedValueOnce({ status: 429, retryAfter: 300 })
    t.token.nodeTokensMissing()
    await vi.advanceTimersByTimeAsync(0)
    t.token.unauthorized('relay-1')
    t.exchange.mockRejectedValueOnce(new Error('offline'))
    await vi.advanceTimersByTimeAsync(300_000)
    expect(t.exchange).toHaveBeenCalledTimes(3)
    expect(t.sent.at(-1)?.[1]).toBeNull()
    t.token.stop()
  })

  it('ignores a late 429 from a previous sign-in', async () => {
    let signedIn = true
    const first = Promise.withResolvers<Expiring>()
    const exchange = vi
      .fn(async () => ({ token: 'relay-b', expiresAt: Date.now() + HOUR }))
      .mockReturnValueOnce(first.promise)
    const send = vi.fn()
    const token = new RelayToken({
      current: async () => ({ token: 'access', expiresAt: Date.now() + HOUR }),
      exchange,
      signedIn: () => signedIn,
      needed: () => true,
      send,
    })
    const previous = token.ready()
    await vi.advanceTimersByTimeAsync(0)
    expect(exchange).toHaveBeenCalledTimes(1)
    signedIn = false
    token.update()
    first.reject({ status: 429, retryAfter: 300 })
    await previous

    signedIn = true
    await token.ready()
    expect(send).toHaveBeenLastCalledWith(
      'access',
      'relay-b',
      undefined,
      expect.objectContaining({ expiresAt: HOUR }),
    )
    token.stop()
  })
})

describe('watchClockJump', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('detects forward wall-clock jumps beyond the threshold and ignores steady ticks and backward steps', () => {
    let wallNow = 1_000_000
    const jumps: number[] = []
    const watcher = watchClockJump((drift) => jumps.push(drift), { now: () => wallNow })

    // Normal steady tick: wall clock advances by pollMs.
    wallNow += CLOCK_JUMP_POLL_MS
    vi.advanceTimersByTime(CLOCK_JUMP_POLL_MS)
    expect(jumps).toEqual([])

    // Backward NTP step: ignored and baseline updated.
    wallNow -= 120_000
    vi.advanceTimersByTime(CLOCK_JUMP_POLL_MS)
    expect(jumps).toEqual([])

    // 40s VM pause between ticks: forward drift >= 30s fires onJump.
    wallNow += CLOCK_JUMP_POLL_MS + CLOCK_JUMP_THRESHOLD_MS + 10_000
    vi.advanceTimersByTime(CLOCK_JUMP_POLL_MS)
    expect(jumps).toEqual([CLOCK_JUMP_THRESHOLD_MS + 10_000])

    // Resetting after an OS resume event suppresses duplicate firing on the next tick.
    wallNow += 2 * HOUR
    watcher.reset()
    wallNow += CLOCK_JUMP_POLL_MS
    vi.advanceTimersByTime(CLOCK_JUMP_POLL_MS)
    expect(jumps).toHaveLength(1)

    watcher.stop()
  })
})

describe('multi-relay recovery after stale sign-in refusal', () => {
  it('coalesces 4401 refusals across multiple relays into one refresh and reconnects all relays', async () => {
    const MAIN = 'https://relay.kettu.sh'
    const NODE_A = 'https://a.relay.kettu.sh'
    const NODE_B = 'https://b.relay.kettu.sh'
    const relays = new FakeRelays()
    const key = await importRelayKey(await newRelaySeed())
    const id = await relayHostId(key.publicKey)

    let mintCount = 0
    const mint = (): string => {
      const tok = `relay-${++mintCount}`
      relays.accounts.set(tok, 'acct-1')
      return tok
    }

    let host: RelayHost | null = null
    const exchange = vi.fn(async () => ({ token: mint(), expiresAt: Date.now() + HOUR }))
    const relayToken = new RelayToken({
      current: async () => ({ token: `access-${mintCount + 1}`, expiresAt: Date.now() + HOUR }),
      exchange,
      signedIn: () => true,
      needed: () => true,
      send: (access, relay) => host?.setToken(access ? (relay ?? access) : null),
    })

    host = new RelayHost({
      main: MAIN,
      id,
      key,
      openSocket: relays.openSocket,
      fetchInfo: relays.fetchInfo,
      accepted: () => {},
      changed: () => {},
      unauthorized: (_region, token) => relayToken.unauthorized(token),
      log: () => {},
      timings: { refusedMs: 60_000, retryMs: 10 },
    })
    host.setPlan([
      { id: 'main', url: MAIN },
      { id: 'node-a', url: NODE_A },
      { id: 'node-b', url: NODE_B },
    ])

    try {
      host.start()
      await relayToken.ready()
      await expect
        .poll(() => host!.status.map((r) => r.connection.state))
        .toEqual(['connected', 'connected', 'connected'])
      expect(exchange).toHaveBeenCalledTimes(1)

      // Simulate VM suspend past token expiry: relay-1 is expired on every relay and the old
      // connections drop with 1006, causing all three relays to reconnect and hit 4401.
      relays.accounts.delete('relay-1')
      for (const url of [MAIN, NODE_A, NODE_B]) {
        const entry = relays.relay(url).hosts.get(id)
        entry?.socket.closed(1006)
      }

      // All three relays recover with freshly minted relay-2 via a single coalesced exchange.
      await expect
        .poll(() => host!.status.map((r) => r.connection.state), { timeout: 5_000 })
        .toEqual(['connected', 'connected', 'connected'])
      expect(exchange).toHaveBeenCalledTimes(2)
      expect(host.token).toBe('relay-2')
    } finally {
      host.stop()
      relayToken.stop()
    }
  })

  it('extracts relayGroups from kr1 g claim when relayGroups field is omitted or empty', async () => {
    const payload = encodeRelayBytes(
      new TextEncoder().encode(
        JSON.stringify({ k: 'k1', a: 'acct-1', g: ['official', 'community'] }),
      ),
    )
    const kr1 = `kr1.${payload}.sig`
    const relayToken = new RelayToken({
      current: async () => ({ token: 'access-1', expiresAt: Date.now() + HOUR }),
      exchange: async () => ({ token: kr1, expiresAt: Date.now() + HOUR, relayGroups: [] }),
      signedIn: () => true,
      needed: () => true,
      send: () => {},
    })

    expect(relayToken.relayGroups()).toBeNull()
    await relayToken.ready()
    expect(relayToken.relayGroups()).toEqual(['official', 'community'])
    relayToken.stop()
  })
})
