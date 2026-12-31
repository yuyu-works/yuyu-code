// HostedRelay client-side relay preference: localStorage persistence, endpoint ordering with
// token isolation for own relays, relay.own handling (filtering pinned IP-only relays), speed
// testing, snapshot generation, and change notifications.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HostLink, LinkState } from '@shared/remote/link'
import { makeFakeOpened } from '@shared/remote/testing-link'
import { decodeRelayBytes, encodeRelayBytes, importRelayKey } from '@shared/remote/relay'
import {
  REGIONS_CHANNEL_FEATURE,
  REGION_KEYS,
  SPONSOR_LIST_CONTEXT,
  type ListedRegion,
} from '@shared/remote/relay-regions'
import vectors from '@shared/remote/relay-vectors.json'
import nodeVectors from '@shared/remote/node-vectors.json'
import { HostedAccount, type AccountEnv } from './account'
import { HostedRelay, RELAY_PREFERENCE_STORAGE_KEY, RELAY_REST_STORAGE_KEY } from './relay-regions'

vi.mock(import('@shared/yuyu/features'), async (original) => ({
  ...(await original()),
  PRO_RELAY: true,
}))

vi.mock(import('../storage'), async (original) => ({
  ...(await original()),
  run: vi.fn(async () => null as never),
}))

const MAIN = vectors.regions.main
const HK = 'https://hk-1.relay.kettu.sh'
const SH_PINNED = 'https://203.0.113.7:7443'
const OWN_DOMAIN = 'https://own.example.com'
const OWN_IP = 'https://203.0.113.9:8443'
const PIN = vectors.regions.list.regions[1]!.pin!
const KEYS = { ...REGION_KEYS, [vectors.regions.key.id]: vectors.regions.key.publicKey }

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value)
    },
  }
}

function fakeLink() {
  let state: LinkState = { kind: 'connecting' }
  const messageListeners = new Set<(message: Record<string, unknown>) => void>()
  const stateListeners = new Set<(state: LinkState) => void>()
  const sent: Record<string, unknown>[] = []
  const link = {
    get state() {
      return state
    },
    onMessage: (listener: (message: Record<string, unknown>) => void) => {
      messageListeners.add(listener)
      return () => messageListeners.delete(listener)
    },
    onState: (listener: (s: LinkState) => void) => {
      stateListeners.add(listener)
      listener(state)
      return () => stateListeners.delete(listener)
    },
    send: (message: Record<string, unknown>) => {
      sent.push(message)
    },
  } as unknown as HostLink
  return {
    link,
    sent,
    connect: () => {
      state = {
        kind: 'connected',
        welcome: {
          type: 'welcome',
          protocol: 3,
          role: 'owner',
          host: { name: 'Studio', platform: 'darwin', version: '1.0.0' },
          device: { id: 'dev-1', name: 'Browser' },
          addresses: [],
          terminal: false,
          features: [REGIONS_CHANNEL_FEATURE],
        },
      }
      for (const listener of stateListeners) listener(state)
    },
    emit: (message: Record<string, unknown>) => {
      for (const listener of messageListeners) listener(message)
    },
  }
}

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

function exchangeClock() {
  const start = Date.now()
  const wall = vi.spyOn(Date, 'now').mockReturnValue(start)
  const monotonic = vi.spyOn(performance, 'now').mockReturnValue(1000)
  return (elapsed: number, wallElapsed = elapsed) => {
    wall.mockReturnValue(start + wallElapsed)
    monotonic.mockReturnValue(1000 + elapsed)
  }
}

function mockNetwork(
  options: {
    pingDelays?: Record<string, number>
    features?: string[]
    relayToken?: string
    relayTokenGroups?: unknown
    exchange?: () => Promise<Response>
    signedRegions?: unknown
  } = {},
) {
  const pinged: string[] = []
  let regionFetches = 0
  const pingDelays = options.pingDelays ?? {}
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    const { origin, pathname } = new URL(url)
    if (pathname === '/v1') {
      return new Response(
        JSON.stringify({
          relay: 'kettu',
          protocol: 1,
          regions: [],
          features: options.features ?? ['regions', 'relay-tokens'],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    if (pathname === '/v1/regions') {
      regionFetches++
      return new Response(JSON.stringify(options.signedRegions ?? vectors.regions.signed), {
        status: 200,
        headers: { 'content-type': 'application/json', etag: '"42"' },
      })
    }
    if (pathname === '/v1/ping') {
      pinged.push(origin)
      const delay = pingDelays[origin] ?? 0
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
      return new Response(null, { status: 204 })
    }
    if (pathname === '/api/v1/relay/token') {
      if (options.exchange) return options.exchange()
      return new Response(
        JSON.stringify({
          token: options.relayToken ?? 'relay-token',
          expiresAt: Date.now() + 3_600_000,
          ...(options.relayTokenGroups !== undefined
            ? { relayGroups: options.relayTokenGroups }
            : {}),
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    return new Response(null, { status: 404 })
  }) as unknown as typeof fetch
  return { pinged, getRegionFetches: () => regionFetches }
}

describe('HostedRelay preference persistence, routing, and relay.own handling', () => {
  const fakeAccount = {
    accessToken: async () => 'account-access-token',
    hasAccess: (token: string) => token === 'account-access-token',
  } as unknown as HostedAccount

  it('leaves a delayed dial and a late renewal with no credentials after sign-out', async () => {
    const at = exchangeClock()
    const pending = Promise.withResolvers<Response>()
    const exchange = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          token: 'main',
          expiresAt: Date.now() + 600_000,
          validUntil: Date.now() + 7_200_000,
        }),
      )
      .mockReturnValueOnce(pending.promise)
    mockNetwork({ exchange })
    let invalidate: () => void = () => {}
    const account = {
      accountId: 'first' as string | null,
      accessToken: async () => account.accountId && 'access',
      onRelayInvalidated: (listener: () => void) => {
        invalidate = listener
      },
    }
    const relay = new HostedRelay(
      account as unknown as HostedAccount,
      MAIN,
      'https://account.test',
      KEYS,
      memoryStorage(),
    )
    const credential = await relay.token()
    const dial = relay.credentials(() => credential)
    expect(dial.tokenFor(MAIN)).toBe('main')
    expect(dial.tokenFor(HK)).toBeNull()
    at(1)
    expect(await relay.token()).toBe('main')
    await vi.waitFor(() => expect(exchange).toHaveBeenCalledTimes(2))
    account.accountId = null
    invalidate()
    pending.resolve(Response.json({ token: 'late', expiresAt: Date.now() + 3_600_000 }))
    await pending.promise
    expect(dial.tokenFor(MAIN)).toBeNull()
    expect(await relay.token()).toBeNull()
  })

  it('uses a valid grant while one background renewal waits for access', async () => {
    const at = exchangeClock()
    const pending = Promise.withResolvers<string | null>()
    const accessToken = vi.fn().mockResolvedValueOnce('access').mockReturnValue(pending.promise)
    mockNetwork({
      exchange: async () =>
        Response.json({
          token: 'ready',
          expiresAt: Date.now() + 600_000,
          validUntil: Date.now() + 7_200_000,
        }),
    })
    const relay = new HostedRelay(
      { accountId: 'a', accessToken } as unknown as HostedAccount,
      MAIN,
      'https://account.test',
      KEYS,
      memoryStorage(),
    )
    expect(await relay.token()).toBe('ready')
    at(1)
    const fast = Promise.all([relay.token(), relay.token()])
    await expect(fast).resolves.toEqual(['ready', 'ready'])
    expect(accessToken).toHaveBeenCalledTimes(2)
    pending.resolve(null)
  })

  it('clears a legacy grant immediately when access cannot be obtained', async () => {
    const accessToken = vi.fn().mockResolvedValueOnce('access').mockResolvedValue(null)
    mockNetwork()
    const relay = new HostedRelay(
      { accountId: 'a', accessToken } as unknown as HostedAccount,
      MAIN,
      'https://account.test',
      KEYS,
      memoryStorage(),
    )
    expect(await relay.token()).toBe('relay-token')
    const dial = relay.credentials(() => 'relay-token')
    expect(await relay.token()).toBeNull()
    expect(dial.tokenFor(MAIN)).toBeNull()
  })

  it('restores trusted legacy regions after the main relay stops taking relay grants', async () => {
    const at = exchangeClock()
    mockNetwork({
      exchange: async () =>
        Response.json({
          token: 'main',
          expiresAt: Date.now() + 3_600_000,
          nodeTokens: {},
        }),
    })
    const relay = new HostedRelay(fakeAccount, MAIN, 'https://account.test', KEYS, memoryStorage())
    expect(await relay.token()).toBe('main')
    mockNetwork({ features: ['regions'] })
    at(601_000)
    const token = await relay.token()
    expect(token).toBe('account-access-token')
    expect(relay.credentials(() => token).tokenFor(HK)).toBe(token)
  })

  it('renews on schedule and uses each credential until its own cutoff while offline', async () => {
    const at = exchangeClock()
    const hour = 3_600_000
    const expiresAt = Date.now() + hour
    const node = 'kr2.' + encodeRelayBytes(new TextEncoder().encode('{"n":"hk-1"}')) + '.sig'
    const exchange = vi
      .fn(async () => Response.json({ token: 'renewed', expiresAt: Date.now() + hour }))
      .mockResolvedValueOnce(
        Response.json({
          token: 'relay',
          expiresAt,
          validUntil: expiresAt + hour,
          nodeTokens: { 'hk-1': { token: node, expiresAt, validUntil: expiresAt + 2 * hour } },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ error: 'rate_limited', retryAfter: 9000 }, { status: 429 }),
      )
    mockNetwork({ exchange })
    const account = {
      accountId: 'a',
      accessToken: vi.fn(async (): Promise<string | null> => 'access'),
    }
    const relay = new HostedRelay(
      account as unknown as HostedAccount,
      MAIN,
      'https://account.test',
      KEYS,
      memoryStorage(),
    )
    expect(await relay.token()).toBe('relay')
    await relay.refreshSpeeds()
    at(hour - 600_001)
    expect(await relay.token()).toBe('relay')
    expect(exchange).toHaveBeenCalledTimes(1)
    at(hour - 599_999)
    expect(await relay.token()).toBe('relay')
    await vi.waitFor(() => expect(exchange).toHaveBeenCalledTimes(2))
    await relay['exchanging']
    at(hour + 1)
    expect(await relay.token()).toBe('relay')
    account.accessToken.mockResolvedValue(null)
    at(2 * hour - 1)
    expect(await relay.token()).toBe('relay')
    at(2 * hour)
    expect(await relay.token()).toBeNull()
    const endpoints = () => relay.endpoints('host', [MAIN, HK])
    expect(endpoints()).toContainEqual({ url: HK, token: node, node: true })
    at(3 * hour)
    expect(endpoints().some(({ url }) => url === HK)).toBe(false)
    expect(exchange).toHaveBeenCalledTimes(2)
    account.accessToken.mockResolvedValue('access')
    at(4 * hour)
    expect(await relay.token()).toBe('renewed')
    expect(exchange).toHaveBeenCalledTimes(3)
  })

  it.each([401, 403])('drops the entire grant after a sign-in refusal (%i)', async (status) => {
    const at = exchangeClock()
    const exchange = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          token: 'initial',
          expiresAt: Date.now() + 600_000,
          validUntil: Date.now() + 7_200_000,
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ error: status === 401 ? 'invalid_token' : 'account_disabled' }, { status }),
      )
    mockNetwork({ exchange })
    const relay = new HostedRelay(fakeAccount, MAIN, 'https://account.test', KEYS, memoryStorage())
    expect(await relay.token()).toBe('initial')
    const original = relay.credentials(() => 'initial')
    at(1)
    expect(await relay.token()).toBe('initial')
    await vi.waitFor(() => expect(original.current()).toBe(false))
    expect(original.tokenFor(MAIN)).toBeNull()
    expect(relay.allowed([MAIN, HK])).toEqual([MAIN])
  })

  it.each(['profile', 'exchange'])('keeps node refusals after a 401 (%s)', async (source) => {
    const at = exchangeClock()
    const expiresAt = Date.now() + 3_600_000
    const node = { token: 'kr2.eyJuIjoiaGstMSJ9.sig', expiresAt }
    const grant = { token: 'main', expiresAt, nodeTokens: { 'hk-1': node } }
    const exchange = vi.fn(async () => Response.json(grant))
    mockNetwork({ exchange })
    let invalidate: () => void = () => {}
    const account = {
      ...fakeAccount,
      accountId: 'first' as string | null,
      onRelayInvalidated: (listener: () => void) => {
        invalidate = listener
      },
    }
    const relay = new HostedRelay(
      account as unknown as HostedAccount,
      MAIN,
      'https://account.test',
      KEYS,
      memoryStorage(),
    )
    expect(await relay.token()).toBe('main')
    await relay.refreshSpeeds()
    expect(relay.credentials(() => null).tokenFor(HK)).toBe(node.token)
    relay.refused(HK, node.token)
    if (source === 'profile') {
      invalidate()
    } else {
      exchange.mockResolvedValueOnce(new Response(null, { status: 401 }))
      expect(await relay.token()).toBeNull()
      at(15_000)
    }
    expect(await relay.token()).toBe('main')
    expect(relay.credentials(() => null).tokenFor(HK)).toBeNull()
    account.accountId = null
    invalidate()
    account.accountId = 'first'
    expect(await relay.token()).toBe('main')
    expect(relay.credentials(() => null).tokenFor(HK)).toBe(node.token)
  })

  it('forgets only a refused node and ignores a late refusal after rotation', async () => {
    const at = exchangeClock()
    const grant = (version: number) => {
      const token =
        'kr2.' + encodeRelayBytes(new TextEncoder().encode('{"n":"hk-1"}')) + '.' + version
      const expiresAt = Date.now() + 3_600_000
      return {
        token: 'main-' + version,
        expiresAt,
        validUntil: expiresAt + 3_600_000,
        nodeTokens: { 'hk-1': { token, expiresAt, validUntil: expiresAt + 1_800_000 } },
      }
    }
    const exchange = vi
      .fn(async () => Response.json(grant(2)))
      .mockResolvedValueOnce(Response.json(grant(1)))
      .mockRejectedValueOnce(new Error('offline'))
    mockNetwork({ exchange })
    const relay = new HostedRelay(fakeAccount, MAIN, 'https://account.test', KEYS, memoryStorage())
    expect(await relay.token()).toBe('main-1')
    await relay.refreshSpeeds()
    const endpoints = () => relay.endpoints('host', [MAIN, HK])
    const previous = grant(1).nodeTokens['hk-1'].token
    expect(endpoints()).toContainEqual({ url: HK, token: previous, node: true })
    relay.refused(HK, previous)
    expect(await relay.token()).toBe('main-1')
    expect(endpoints().map(({ url }) => url)).toEqual([MAIN])
    await vi.waitFor(() => expect(exchange).toHaveBeenCalledTimes(2))
    await relay['exchanging']
    at(15_000)
    expect(await relay.token()).toBe('main-1')
    await vi.waitFor(() => expect(relay.credentials(() => null).tokenFor(MAIN)).toBe('main-2'))
    relay.refused(HK, previous)
    relay.refused(MAIN, 'main-1')
    expect(endpoints()).toContainEqual({
      url: HK,
      token: grant(2).nodeTokens['hk-1'].token,
      node: true,
    })
    expect(await relay.token()).toBe('main-2')
    expect(exchange).toHaveBeenCalledTimes(3)
    exchange.mockResolvedValueOnce(Response.json(grant(1)))
    at(3_100_000)
    expect(await relay.token()).toBe('main-2')
    await relay['exchanging']
    expect(relay.credentials(() => null).tokenFor(MAIN)).toBe('main-2')
    expect(relay.credentials(() => null).tokenFor(HK)).toBe(grant(2).nodeTokens['hk-1'].token)
  })

  it('remembers rests across page loads while leaving manual and last-resort routes usable', async () => {
    const { pinged } = mockNetwork()
    const storage = memoryStorage()
    const load = async () => {
      const relay = new HostedRelay(fakeAccount, MAIN, 'https://account.test', KEYS, storage)
      await relay.token()
      await relay.refreshSpeeds()
      return relay
    }
    const other = 'https://other.relay.kettu.sh'
    const urls = (relay: HostedRelay, named = [MAIN, HK, other]) =>
      relay.endpoints('h', named).map((entry) => entry.url)
    const first = await load()
    first.dialed(HK, 'answered')
    first.dialed(HK, 'unreachable')
    first.dialed(HK, 'joined')
    first.failed(HK)
    expect(urls(first)).toContain(HK)
    first.failed(HK)
    expect(urls(first)).not.toContain(HK)
    pinged.length = 0
    const next = await load()
    expect(pinged).toContain(HK)
    expect(urls(next)).not.toContain(HK)
    expect(urls(next, [MAIN, HK])).toContain(HK)
    next.setPreference('official:hk-1')
    expect(urls(next)[0]).toBe(HK)
    next.setPreference('auto')
    const saved = storage.data.get(RELAY_REST_STORAGE_KEY)!
    for (const contents of ['bad', saved.replace('"version":1', '"version":2')]) {
      storage.setItem(RELAY_REST_STORAGE_KEY, contents)
      expect(urls(await load())).toContain(HK)
    }
  })

  it('loads and persists RelayPreference safely in storage and handles storage errors', () => {
    const storage = memoryStorage({ [RELAY_PREFERENCE_STORAGE_KEY]: 'official:hk-1' })
    const relay = new HostedRelay(fakeAccount, MAIN, 'https://account.test', KEYS, storage)
    expect(relay.preference()).toEqual({ kind: 'official', id: 'hk-1' })

    let notifications = 0
    relay.onChanged(() => notifications++)
    relay.setPreference('own:https://own.example.com/')
    expect(relay.preference()).toEqual({ kind: 'own', origin: OWN_DOMAIN })
    expect(storage.data.get(RELAY_PREFERENCE_STORAGE_KEY)).toBe(`own:${OWN_DOMAIN}`)
    expect(notifications).toBe(1)

    // Throwing storage never breaks initialization or updates.
    const brokenStorage = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('quota')
      },
    }
    const safe = new HostedRelay(fakeAccount, MAIN, 'https://account.test', KEYS, brokenStorage)
    expect(safe.preference()).toEqual({ kind: 'automatic' })
    expect(() => safe.setPreference('official:main')).not.toThrow()
    expect(safe.preference()).toEqual({ kind: 'official', id: 'main' })
  })

  it('filters pinned IP-only own relays, supports domain own relays with token: null, and orders endpoints by preference', async () => {
    const { pinged, getRegionFetches } = mockNetwork()
    const storage = memoryStorage()
    const relay = new HostedRelay(fakeAccount, MAIN, 'https://account.test', KEYS, storage)

    // Fetch relay token and signed region list.
    expect(await relay.token()).toBe('relay-token')
    await relay.refreshSpeeds()
    expect(relay.source.list).not.toBeNull()

    const { link, sent, connect, emit } = fakeLink()
    relay.attach(link, { id: 'host-1', urls: [MAIN, HK] })
    connect()

    // Host announces its active official regions (pinned SH is dropped in browser).
    emit({
      type: 'relay.regions',
      list: vectors.regions.signed,
      regions: [
        { id: 'main', rtt: 150 },
        { id: 'hk-1', rtt: 20 },
        { id: 'sh-1', rtt: 5 },
      ],
    })
    await expect
      .poll(() => relay.devices.ranked('host-1')?.map((r) => r.id))
      .toEqual(['hk-1', 'main'])

    // Pinned IP-only own relay is ignored by browser.
    emit({
      type: 'relay.own',
      own: { url: OWN_IP, pin: PIN, rtt: 5 },
    })
    expect(relay.snapshot(HK).own).toEqual([])

    // Standard HTTPS domain own relay is accepted and probed without token.
    emit({
      type: 'relay.own',
      own: { url: OWN_DOMAIN, rtt: 5 },
    })
    await expect.poll(() => pinged.includes(OWN_DOMAIN)).toBe(true)

    // Snapshot sorts in-use official regions first, then measured RTT ascending, and filters pinned nodes.
    const snap = relay.snapshot(HK)
    expect(snap.preference).toBe('auto')
    expect(snap.official.map((n) => ({ id: n.id, inUse: n.inUse }))).toEqual([
      { id: 'hk-1', inUse: true },
      { id: 'main', inUse: false },
    ])
    expect(snap.official.some((n) => n.url === SH_PINNED)).toBe(false)
    expect(snap.own).toEqual([{ origin: OWN_DOMAIN, rtt: expect.any(Number), inUse: false }])

    // Manual own preference places own relay first with token: null (credential isolation).
    relay.setPreference(`own:${OWN_DOMAIN}`)
    expect(relay.endpoints('host-1', [MAIN, HK])).toEqual([
      { url: OWN_DOMAIN, token: null },
      { url: HK },
      { url: MAIN },
    ])
    expect(relay.preferredRouteKey('host-1', [MAIN, HK])).toBe(`relay ${OWN_DOMAIN}`)

    // Manual official:main places MAIN first ahead of HK and keeps own as fallback.
    relay.setPreference('official:main')
    expect(relay.endpoints('host-1', [MAIN, HK])).toEqual([
      { url: MAIN },
      { url: HK },
      { url: OWN_DOMAIN, token: null },
    ])
    expect(relay.preferredRouteKey('host-1', [MAIN, HK])).toBe(`relay ${MAIN}`)

    // Manual official:hk-1 pushes updated relay.prefer immediately to connected links.
    const sentBefore = sent.length
    relay.setPreference('official:hk-1')
    expect(sent.length).toBeGreaterThan(sentBefore)
    expect(sent.at(-1)).toMatchObject({
      type: 'relay.prefer',
      regions: ['hk-1', 'main'],
    })

    // refreshSpeeds 即使已有本地清单也会先强制刷新 /v1/regions，再重测官方与自建节点。
    pinged.length = 0
    const fetchesBefore = getRegionFetches()
    await relay.refreshSpeeds()
    expect(getRegionFetches()).toBeGreaterThan(fetchesBefore)
    expect(pinged).toContain(MAIN)
    expect(pinged).toContain(HK)
    expect(pinged).toContain(OWN_DOMAIN)
    expect(pinged).not.toContain(SH_PINNED)

    // Clearing own relay via relay.own removes it from snapshot and endpoints.
    emit({ type: 'relay.own', own: null })
    expect(relay.snapshot(HK).own).toEqual([])

    // Repeated failures on HK deprioritize HK in endpoints() and steer relay.prefer away from HK.
    relay.setPreference('auto')
    expect(relay.endpoints('host-1', [MAIN, HK]).map((e) => e.url)).toEqual([HK, MAIN])
    const sentBeforeFail = sent.length
    relay.failed(HK)
    expect(relay.endpoints('host-1', [MAIN, HK]).map((e) => e.url)).toEqual([MAIN, HK])
    relay.failed(HK)
    expect(sent.length).toBeGreaterThan(sentBeforeFail)
    expect(sent.at(-1)).toMatchObject({
      type: 'relay.prefer',
      regions: ['main'],
    })
  })

  it('supports multi-relay owns, policy priority ordering, and token: null isolation', async () => {
    const OWN_TWO = 'https://own-2.example.com'
    const { pinged } = mockNetwork()
    const storage = memoryStorage()
    const relay = new HostedRelay(fakeAccount, MAIN, 'https://account.test', KEYS, storage)

    expect(await relay.token()).toBe('relay-token')
    await relay.refreshSpeeds()

    const { link, connect, emit } = fakeLink()
    relay.attach(link, { id: 'host-2', urls: [MAIN, HK] })
    connect()

    emit({
      type: 'relay.regions',
      list: vectors.regions.signed,
      regions: [
        { id: 'main', rtt: 150 },
        { id: 'hk-1', rtt: 20 },
      ],
    })
    await expect
      .poll(() => relay.devices.ranked('host-2')?.map((r) => r.id))
      .toEqual(['hk-1', 'main'])

    emit({
      type: 'relay.own',
      own: { url: OWN_DOMAIN, rtt: 30 },
      owns: [
        { id: 'home', name: 'Home VPS', url: OWN_DOMAIN, rtt: 30 },
        { id: 'ip-only', url: OWN_IP, pin: PIN, rtt: 5 },
        { id: 'backup', name: 'Backup VPS', url: OWN_TWO, rtt: 50 },
      ],
      groups: ['community'],
      policy: { mode: 'priority', order: [`own:${OWN_TWO}`, 'community', `own:${OWN_DOMAIN}`] },
    })
    await expect.poll(() => pinged.includes(OWN_TWO)).toBe(true)

    const snap = relay.snapshot(OWN_TWO)
    expect(snap.own).toEqual([
      { id: 'home', name: 'Home VPS', origin: OWN_DOMAIN, rtt: expect.any(Number), inUse: false },
      { id: 'backup', name: 'Backup VPS', origin: OWN_TWO, rtt: expect.any(Number), inUse: true },
    ])

    // Priority policy puts OWN_TWO first, then community cloud regions, then OWN_DOMAIN — all own endpoints keep token: null.
    expect(relay.endpoints('host-2', [MAIN, HK])).toEqual([
      { url: OWN_TWO, token: null },
      { url: HK },
      { url: MAIN },
      { url: OWN_DOMAIN, token: null },
    ])
  })

  it('falls back to verified domain-based active official regions on cold start when ranked is empty', async () => {
    const OFFICIAL_DOMAIN = 'https://sg-official.relay.kettu.sh'
    const OFFICIAL_IP = 'https://203.0.113.8:7443'
    const key = await importRelayKey(decodeRelayBytes(vectors.regions.key.seed)!)
    const payload = encodeRelayBytes(
      new TextEncoder().encode(
        JSON.stringify({
          v: 1,
          serial: vectors.regions.list.serial + 1,
          issuedAt: 1763300000000,
          place: { country: 'SG', asn: 13335 },
          regions: [
            {
              id: 'sg-off',
              name: 'Singapore Official',
              url: OFFICIAL_DOMAIN,
              group: 'official',
              state: 'active',
            },
            {
              id: 'sh-off-ip',
              name: 'Shanghai Official IP',
              url: OFFICIAL_IP,
              pin: PIN,
              group: 'official',
              state: 'active',
            },
            {
              id: 'hk-1',
              name: 'Hong Kong',
              url: HK,
              group: 'community',
              state: 'active',
            },
            {
              id: 'main',
              name: 'Global',
              url: MAIN,
              state: 'active',
            },
          ],
          stun: [],
        }),
      ),
    )
    const sig = encodeRelayBytes(
      await key.sign(new TextEncoder().encode(`${vectors.regions.context}${payload}`)),
    )
    const signedRegions = { key: vectors.regions.key.id, payload, signature: sig }

    mockNetwork({ signedRegions })
    const relay = new HostedRelay(fakeAccount, MAIN, 'https://account.test', KEYS, memoryStorage())
    expect(await relay.token()).toBe('relay-token')
    await relay.refreshSpeeds()
    expect(relay.source.list).not.toBeNull()

    // Official-only host on cold start (no relay.regions received yet, named has only MAIN or empty):
    // must pick verified domain-based official region, exclude pinned bare-IP, and exclude community/MAIN.
    const offLink = fakeLink()
    relay.attach(offLink.link, {
      id: 'host-official-cold',
      urls: [],
      groups: ['official'],
      policy: { mode: 'priority', order: ['official'] },
    })
    expect(relay.devices.ranked('host-official-cold')).toBeNull()
    expect(relay.endpoints('host-official-cold', [MAIN])).toEqual([{ url: OFFICIAL_DOMAIN }])
    expect(relay.endpoints('host-official-cold', [])).toEqual([{ url: OFFICIAL_DOMAIN }])

    // Hybrid official + community host on cold start includes domain official first (priority) then community + MAIN.
    const hybridLink = fakeLink()
    relay.attach(hybridLink.link, {
      id: 'host-hybrid-cold',
      urls: [MAIN],
      groups: ['official', 'community'],
      policy: { mode: 'priority', order: ['official', 'community'] },
    })
    expect(relay.endpoints('host-hybrid-cold', [MAIN])).toEqual([
      { url: OFFICIAL_DOMAIN },
      { url: HK },
      { url: MAIN },
    ])
  })

  it('counts only usable node grants towards the cold start limit', async () => {
    const key = await importRelayKey(decodeRelayBytes(vectors.regions.key.seed)!)
    const regions = ['c1', 'c2', 'c3', 'c4'].map((id) => ({
      id,
      name: id,
      url: 'https://' + id + '.o.relay.kettu.sh:24443',
      group: 'community',
      state: 'active',
    }))
    const payload = encodeRelayBytes(
      new TextEncoder().encode(
        JSON.stringify({
          v: 1,
          serial: 3,
          issuedAt: Date.now(),
          place: { country: 'CN', asn: 4134 },
          regions,
          stun: [],
        }),
      ),
    )
    const signature = encodeRelayBytes(
      await key.sign(new TextEncoder().encode(vectors.regions.context + payload)),
    )
    const token = 'kr2.' + encodeRelayBytes(new TextEncoder().encode('{"n":"c4"}')) + '.sig'
    const expiresAt = Date.now() + 3_600_000
    mockNetwork({
      signedRegions: { key: vectors.regions.key.id, payload, signature },
      exchange: async () =>
        Response.json({ token: 'main', expiresAt, nodeTokens: { c4: { token, expiresAt } } }),
    })
    const relay = new HostedRelay(fakeAccount, MAIN, 'https://account.test', KEYS, memoryStorage())
    await relay.token()
    await relay.refreshSpeeds()
    vi.spyOn(relay.times, 'rtt').mockReturnValue(5)
    expect(relay.endpoints('host', [])).toContainEqual({ url: regions[3]!.url, token, node: true })
  })

  it('scores named non-main relays with measured RTT instead of leaving them unmeasured on cold start', async () => {
    const C1 = 'https://c1.o.relay.kettu.sh:24443'
    const C2 = 'https://c2.o.relay.kettu.sh:24443'
    const C3 = 'https://c3.o.relay.kettu.sh:24443'
    const NAMED = 'https://hz-2.cn.relay.kettu.sh:24443'
    const key = await importRelayKey(decodeRelayBytes(vectors.regions.key.seed)!)
    const payload = encodeRelayBytes(
      new TextEncoder().encode(
        JSON.stringify({
          v: 1,
          serial: 3,
          issuedAt: Date.now(),
          place: { country: 'CN', asn: 4134 },
          regions: [
            { id: 'c1', name: 'C1', url: C1, group: 'community', state: 'active' },
            { id: 'c2', name: 'C2', url: C2, group: 'community', state: 'active' },
            { id: 'c3', name: 'C3', url: C3, group: 'community', state: 'active' },
            { id: 'hz-2', name: 'HZ2', url: NAMED, group: 'community', state: 'active' },
            { id: 'main', name: 'Global', url: MAIN, state: 'active' },
          ],
          stun: [],
        }),
      ),
    )
    const sig = encodeRelayBytes(
      await key.sign(new TextEncoder().encode(`${vectors.regions.context}${payload}`)),
    )
    const signedRegions = { key: vectors.regions.key.id, payload, signature: sig }

    mockNetwork({
      signedRegions,
      pingDelays: { [C1]: 30, [C2]: 40, [C3]: 50, [NAMED]: 0 },
    })
    const relay = new HostedRelay(fakeAccount, MAIN, 'https://account.test', KEYS, memoryStorage())
    expect(await relay.token()).toBe('relay-token')
    await relay.refreshSpeeds()
    // Simulate a fast named relay whose RTT was measured directly even if cold-start community cap skipped it.
    vi.spyOn(relay.times, 'rtt').mockImplementation((region) => {
      if (region.url === NAMED) return 5
      if (region.url === C1) return 80
      if (region.url === C2) return 90
      if (region.url === C3) return 100
      return null
    })

    const endpoints = relay.endpoints('host-named-fast', [NAMED, MAIN]).map((e) => e.url)
    expect(endpoints[0]).toBe(NAMED)
  })

  it('propagates relayGroups from /api/v1/relay/token response and kr1 g claim back to HostedAccount', async () => {
    const kr1ProPayload = encodeRelayBytes(
      new TextEncoder().encode(
        JSON.stringify({ k: 'k1', a: 'acct_1', g: ['official', 'community'] }),
      ),
    )
    const kr1ProToken = `kr1.${kr1ProPayload}.sig`

    let storedRecord: unknown = {
      refreshToken: 'r1',
      profile: { id: 'acct_1', email: 'pro@example.com', name: 'Pro', avatarUrl: null },
      subscription: 'active',
      plan: null,
      usage: null,
    }
    const env: AccountEnv = {
      api: {
        exchangeCode: vi.fn(),
        refresh: vi.fn(async () => ({
          accessToken: 'access-1',
          refreshToken: 'r2',
          accessExpiresAt: Date.now() + 3_600_000,
        })),
        revoke: vi.fn(async () => {}),
        me: vi.fn(),
      },
      record: {
        get: async () => storedRecord,
        put: async (value) => {
          storedRecord = structuredClone(value)
        },
        replace: async (value) => {
          storedRecord = structuredClone(value)
          return true
        },
        remove: async () => {
          storedRecord = undefined
        },
      },
      session: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      lock: (work) => work(),
      page: {
        origin: 'https://app.kettu.sh',
        pathname: '/',
        href: 'https://app.kettu.sh/',
        assign: () => {},
      },
      broadcast: () => {},
      changed: () => {},
    }
    const account = new HostedAccount({
      accountUrl: 'https://account.test',
      client: { name: 'Safari', os: 'iPhone', version: '1.0.0' },
      locale: () => 'en',
      env,
    })
    await account.load()
    const before = account.status()
    expect(before.state === 'signed-in' ? before.relayGroups : null).toBeUndefined()

    const emitted: ReturnType<HostedAccount['status']>[] = []
    account.onChanged((status) => emitted.push(status))

    mockNetwork({ relayToken: kr1ProToken, relayTokenGroups: [] })
    const relay = new HostedRelay(account, MAIN, 'https://account.test', KEYS, memoryStorage())
    expect(await relay.token()).toBe(kr1ProToken)
    expect(account.status()).toMatchObject({
      state: 'signed-in',
      relayGroups: ['official', 'community'],
    })
    expect(emitted.at(-1)).toMatchObject({
      state: 'signed-in',
      relayGroups: ['official', 'community'],
    })

    // Also propagates explicit response body relayGroups for non-kr1 tokens.
    const updateRelayGroups = vi.fn(async () => {})
    const freeAccount = {
      accountId: 'acct_free',
      accessToken: async () => 'access-free',
      updateRelayGroups,
    } as unknown as HostedAccount
    mockNetwork({ relayToken: 'opaque-token', relayTokenGroups: ['community'] })
    const freeRelay = new HostedRelay(
      freeAccount,
      MAIN,
      'https://account.test',
      KEYS,
      memoryStorage(),
    )
    expect(await freeRelay.token()).toBe('opaque-token')
    expect(updateRelayGroups).toHaveBeenCalledWith(['community'])

    // Discards token and skips propagation if account signed out while relayToken() was in flight.
    let activeAccountId: string | null = 'acct_race'
    const racedUpdate = vi.fn(async () => {})
    const racedAccount = {
      get accountId() {
        return activeAccountId
      },
      accessToken: async () => 'access-race',
      updateRelayGroups: racedUpdate,
    } as unknown as HostedAccount
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input))
      if (pathname === '/v1') {
        return new Response(
          JSON.stringify({
            relay: 'kettu',
            protocol: 1,
            regions: [],
            features: ['regions', 'relay-tokens'],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (pathname === '/api/v1/relay/token') {
        activeAccountId = null
        return new Response(
          JSON.stringify({
            token: kr1ProToken,
            expiresAt: Date.now() + 3_600_000,
            relayGroups: ['official', 'community'],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response(null, { status: 404 })
    }) as unknown as typeof fetch
    const racedRelay = new HostedRelay(
      racedAccount,
      MAIN,
      'https://account.test',
      KEYS,
      memoryStorage(),
    )
    expect(await racedRelay.token()).toBeNull()
    expect(racedUpdate).not.toHaveBeenCalled()
  })

  it('loads signed regions on demand via ensureRegions() and scopes initial pairing endpoints to v5 groups respecting entitlement (#11361)', async () => {
    const OFFICIAL_DOMAIN = 'https://sg-official.relay.kettu.sh'
    const REMOTE_OFFICIAL = 'https://hz-2.cn.relay.kettu.sh:24443'
    const OFFICIAL_IP = 'https://203.0.113.8:7443'
    const key = await importRelayKey(decodeRelayBytes(vectors.regions.key.seed)!)
    const payload = encodeRelayBytes(
      new TextEncoder().encode(
        JSON.stringify({
          v: 1,
          serial: vectors.regions.list.serial + 2,
          issuedAt: 1763300000000,
          place: { country: 'SG', asn: 13335 },
          regions: [
            {
              id: 'sg-off',
              name: 'Singapore Official',
              url: OFFICIAL_DOMAIN,
              group: 'official',
              state: 'active',
            },
            {
              id: 'sh-off-ip',
              name: 'Shanghai Official IP',
              url: OFFICIAL_IP,
              pin: PIN,
              group: 'official',
              state: 'active',
            },
            { id: 'hk-1', name: 'Hong Kong', url: HK, group: 'community', state: 'active' },
            { id: 'main', name: 'Global', url: MAIN, state: 'active' },
          ],
          stun: [],
        }),
      ),
    )
    const sig = encodeRelayBytes(
      await key.sign(new TextEncoder().encode(`${vectors.regions.context}${payload}`)),
    )
    const signedRegions = { key: vectors.regions.key.id, payload, signature: sig }

    const kr1ProPayload = encodeRelayBytes(
      new TextEncoder().encode(
        JSON.stringify({ k: 'k1', a: 'acct_pro', g: ['official', 'community'] }),
      ),
    )
    const kr1ProToken = `kr1.${kr1ProPayload}.sig`
    mockNetwork({ signedRegions, relayToken: kr1ProToken })

    const proAccount = {
      accountId: 'acct_pro',
      accessToken: async () => 'access-pro',
      status: () => ({ state: 'signed-in', relayGroups: ['official', 'community'] }),
    } as unknown as HostedAccount
    const proRelay = new HostedRelay(
      proAccount,
      MAIN,
      'https://account.test',
      KEYS,
      memoryStorage(),
    )
    expect(proRelay.source.list).toBeNull()
    expect(await proRelay.token()).toBe(kr1ProToken)
    expect(proRelay.entitledGroups()).toEqual(['official', 'community'])

    // ensureRegions loads the verified signed list on demand when not yet loaded.
    const loaded = await proRelay.ensureRegions()
    expect(loaded?.some((r) => r.url === OFFICIAL_DOMAIN)).toBe(true)

    // Before attach(), pairingRegions applies v5 official-only groups: excludes main/community,
    // keeps verified domain official nodes and trusted cross-region named official URLs, and
    // rejects untrusted external URLs.
    const officialPairing = proRelay.pairingRegions({ groups: ['official'] })
    expect(
      officialPairing.endpoints('unattached-host', [
        REMOTE_OFFICIAL,
        HK,
        MAIN,
        'https://evil.example.com',
      ]),
    ).toEqual([{ url: OFFICIAL_DOMAIN }, { url: REMOTE_OFFICIAL }])
    const { transport } = makeFakeOpened().opened
    transport.onClose = (close) => close()
    officialPairing.track?.(REMOTE_OFFICIAL, transport)
    expect(proRelay.relayFor(transport)).toBe(REMOTE_OFFICIAL)
    expect(officialPairing.endpoints('unattached-host', [MAIN])).toEqual([{ url: OFFICIAL_DOMAIN }])
    // Does not mutate attached host state for subsequent un-scoped queries.
    expect(proRelay.endpoints('unattached-host', [MAIN]).map((e) => e.url)).toContain(MAIN)

    // Confirmed community-only Free account never dials official nodes even for v5 official groups.
    const kr1FreePayload = encodeRelayBytes(
      new TextEncoder().encode(JSON.stringify({ k: 'k1', a: 'acct_free', g: ['community'] })),
    )
    const kr1FreeToken = `kr1.${kr1FreePayload}.sig`
    mockNetwork({ signedRegions, relayToken: kr1FreeToken })
    const freeAccount = {
      accountId: 'acct_free',
      accessToken: async () => 'access-free',
      status: () => ({ state: 'signed-in', relayGroups: ['community'] }),
    } as unknown as HostedAccount
    const freeRelay = new HostedRelay(
      freeAccount,
      MAIN,
      'https://account.test',
      KEYS,
      memoryStorage(),
    )
    expect(await freeRelay.token()).toBe(kr1FreeToken)
    await freeRelay.ensureRegions()
    expect(freeRelay.entitledGroups()).toEqual(['community'])
    expect(
      freeRelay
        .pairingRegions({ groups: ['official'] })
        .endpoints('unattached-host', [REMOTE_OFFICIAL, MAIN]),
    ).toEqual([])
  })

  it.each([200, 429])(
    'isolates a late %s exchange from the next account and its retry window',
    async (status) => {
      mockNetwork()
      const network = globalThis.fetch
      const started = Promise.withResolvers<void>()
      const delayed = Promise.withResolvers<Response>()
      let accountId = 'first'
      let exchanges = 0
      const account = {
        get accountId() {
          return accountId
        },
        accessToken: async () => `access-${accountId}`,
      } as unknown as HostedAccount
      globalThis.fetch = async (input, init) => {
        if (new URL(String(input)).pathname !== '/api/v1/relay/token') return network(input, init)
        if (accountId === 'first') {
          started.resolve()
          return delayed.promise
        }
        exchanges++
        return Response.json({
          token: `second-${exchanges}`,
          expiresAt: Date.now() + 120_000,
          relayGroups: ['community'],
        })
      }
      const relay = new HostedRelay(account, MAIN, 'https://account.test', KEYS, memoryStorage())
      const previous = relay.token()
      await started.promise
      accountId = 'second'
      expect(await relay.token()).toBe('second-1')
      delayed.resolve(
        Response.json(
          status === 429
            ? { error: 'rate_limited', retryAfter: 120 }
            : { token: 'first', expiresAt: Date.now() + 3_600_000 },
          { status },
        ),
      )
      expect(await previous).toBeNull()
      expect(relay.entitledGroups()).toEqual(['community'])
      expect(await relay.token()).toBe('second-2')
    },
  )

  it('deduplicates concurrent token() exchanges and honors 429 retryAfter backoff', async () => {
    const at = exchangeClock()
    const exchangeStarted = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const exchange = vi.fn(async () => {
      exchangeStarted.resolve()
      await release.promise
      return Response.json({
        token: 'relay-dedup',
        expiresAt: Date.now() + 12 * 3_600_000,
        expiresIn: 43_200,
      })
    })
    mockNetwork({ exchange })
    const relay = new HostedRelay(fakeAccount, MAIN, 'https://account.test', KEYS, memoryStorage())
    const pending = Promise.all([relay.token(), relay.token(), relay.token()])
    await exchangeStarted.promise
    release.resolve()
    const [t1, t2, t3] = await pending
    expect([t1, t2, t3]).toEqual(['relay-dedup', 'relay-dedup', 'relay-dedup'])
    expect(exchange).toHaveBeenCalledTimes(1)

    exchange.mockResolvedValueOnce(
      Response.json(
        { error: 'rate_limited', message: 'slow down', retryAfter: 120 },
        { status: 429, headers: { 'retry-after': '120' } },
      ),
    )
    const limited = new HostedRelay(
      fakeAccount,
      MAIN,
      'https://account.test',
      KEYS,
      memoryStorage(),
    )
    expect(await limited.token()).toBe('account-access-token')
    expect(exchange).toHaveBeenCalledTimes(2)
    expect(await limited.token()).toBe('account-access-token')
    expect(exchange).toHaveBeenCalledTimes(2)
    at(119_999)
    expect(await limited.token()).toBe('account-access-token')
    expect(limited.allowed([MAIN, HK])).toEqual([MAIN])
    expect(exchange).toHaveBeenCalledTimes(2)
    at(120_000)
    expect(await limited.token()).toBe('relay-dedup')
    expect(exchange).toHaveBeenCalledTimes(3)
  })

  it.each([-1, 1])('keeps the 429 wait when the clock moves by %i day', async (days) => {
    const at = exchangeClock()
    const shift = days * 86_400_000
    const exchange = vi
      .fn(async () => Response.json({ token: 'renewed', expiresAt: Date.now() + 3_600_000 }))
      .mockResolvedValueOnce(Response.json({ error: 'rate_limited' }, { status: 429 }))
    mockNetwork({ exchange })
    const relay = new HostedRelay(fakeAccount, MAIN, 'https://account.test', KEYS, memoryStorage())
    expect(await relay.token()).toBe('account-access-token')
    at(59_999, shift + 59_999)
    expect(await relay.token()).toBe('account-access-token')
    expect(exchange).toHaveBeenCalledTimes(1)
    at(60_000, shift + 60_000)
    expect(await relay.token()).toBe('renewed')
    expect(exchange).toHaveBeenCalledTimes(2)
  })

  it('renews on elapsed time after a rollback and drops an expired token after sleep', async () => {
    const at = exchangeClock()
    let issued = 0
    const exchange = vi.fn(async () =>
      Response.json({
        token: `relay-${++issued}`,
        expiresAt: Date.now() + 3_600_000,
        expiresIn: 3600,
      }),
    )
    mockNetwork({ exchange })
    const relay = new HostedRelay(fakeAccount, MAIN, 'https://account.test', KEYS, memoryStorage())
    expect(await relay.token()).toBe('relay-1')
    const day = 86_400_000
    at(2_999_999, 2_999_999 - day)
    expect(await relay.token()).toBe('relay-1')
    at(3_000_001, 3_000_001 - day)
    expect(await relay.token()).toBe('relay-2')
    // A second rollback followed by sleep with a paused monotonic clock.
    at(3_000_001, 3_000_001 - 2 * day)
    expect(await relay.token()).toBe('relay-2')
    at(3_000_001, 3_000_001 - 2 * day + 12 * 3_600_000)
    expect(await relay.token()).toBe('relay-3')
  })

  it.each([false, true])('applies the legacy renewal margin to nodes (equal %s)', async (equal) => {
    const at = exchangeClock()
    const expiresAt = Date.now() + 40_000
    const deadline = { expiresAt, ...(equal && { validUntil: expiresAt }) }
    const node = { token: 'kr2.eyJuIjoiaGstMSJ9.sig', ...deadline }
    const exchange = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ token: 'short', ...deadline, nodeTokens: { 'hk-1': node } }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
    mockNetwork({ exchange })
    const relay = new HostedRelay(fakeAccount, MAIN, 'https://account.test', KEYS, memoryStorage())
    expect(await relay.token()).toBe('short')
    await relay.refreshSpeeds()
    const dial = relay.credentials(() => null)
    expect(dial.tokenFor(HK)).toBe(node.token)
    at(30_000)
    await relay.token()
    expect(exchange).toHaveBeenCalledTimes(2)
    expect(dial.tokenFor(HK)).toBeNull()
    expect(relay.allowed([MAIN, HK])).toEqual([MAIN])
  })

  it('waits 15 seconds after a network failure and drops an expiring token meanwhile', async () => {
    const at = exchangeClock()
    const exchange = vi
      .fn(async () => Response.json({ token: 'renewed', expiresAt: Date.now() + 3_600_000 }))
      .mockResolvedValueOnce(Response.json({ token: 'short', expiresAt: Date.now() + 40_000 }))
      .mockRejectedValueOnce(new Error('offline'))
    mockNetwork({ exchange })
    const relay = new HostedRelay(fakeAccount, MAIN, 'https://account.test', KEYS, memoryStorage())
    expect(await relay.token()).toBe('short')
    expect(await relay.token()).toBe('short')
    at(14_999, 14_999 - 86_400_000)
    expect(await relay.token()).toBe('account-access-token')
    expect(relay.allowed([MAIN, HK])).toEqual([MAIN])
    expect(exchange).toHaveBeenCalledTimes(2)
    at(15_000, 15_000 - 86_400_000)
    expect(await relay.token()).toBe('renewed')
  })

  // yuyu: the active account owns both the in-flight exchange and its retry window.
  it.each([200, 429])('ignores a late %i from the previous account', async (status) => {
    const at = exchangeClock()
    const first = Promise.withResolvers<Response>()
    const exchange = vi
      .fn(async () => Response.json({ token: 'relay-b', expiresAt: Date.now() + 3_600_000 }))
      .mockReturnValueOnce(first.promise)
    mockNetwork({ exchange })
    const account = {
      accountId: 'a',
      accessToken: async (): Promise<string> => `access-${account.accountId}`,
      updateRelayGroups: vi.fn(async () => {}),
    }
    const relay = new HostedRelay(
      account as unknown as HostedAccount,
      MAIN,
      'https://account.test',
      KEYS,
      memoryStorage(),
    )
    const previous = relay.token()
    await vi.waitFor(() => expect(exchange).toHaveBeenCalledTimes(1))
    account.accountId = 'b'
    expect(await relay.token()).toBe('relay-b')
    first.resolve(
      status === 429
        ? Response.json({ error: 'rate_limited', retryAfter: 7200 }, { status })
        : Response.json({
            token: 'relay-a',
            expiresAt: Date.now() + 3_600_000,
            relayGroups: ['community'],
          }),
    )
    expect(await previous).toBeNull()
    expect(account.updateRelayGroups).not.toHaveBeenCalled()
    expect(relay.allowed([MAIN, HK])).toEqual([MAIN, HK])
    expect(await relay.token()).toBe('relay-b')
    expect(exchange).toHaveBeenCalledTimes(2)
    at(3_600_000)
    expect(await relay.token()).toBe('relay-b')
    expect(exchange).toHaveBeenCalledTimes(3)
  })
})

describe('HostedRelay signed sponsor pools and Pro ranking', () => {
  async function signList(
    body: Record<string, unknown>,
    context: string = vectors.regions.context,
  ) {
    const key = await importRelayKey(decodeRelayBytes(vectors.regions.key.seed)!)
    const payload = encodeRelayBytes(new TextEncoder().encode(JSON.stringify(body)))
    const signature = encodeRelayBytes(
      await key.sign(new TextEncoder().encode(`${context}${payload}`)),
    )
    return { key: vectors.regions.key.id, payload, signature }
  }

  function sponsorCatalogBody(
    serial: number,
    entries: Array<{ id: string; url: string; pool?: string; pro?: unknown }>,
  ) {
    return {
      v: 1,
      serial,
      issuedAt: 1763300000000,
      place: { country: 'CN', asn: 4134 },
      regions: entries.map((entry) => ({
        id: entry.id,
        name: entry.id,
        country: 'CN',
        url: entry.url,
        pin: PIN,
        state: 'active',
        group: 'community',
        operator: 'sponsor',
        ...(entry.pool !== undefined ? { pool: entry.pool } : {}),
        ...(entry.pro !== undefined ? { pro: entry.pro } : {}),
      })),
      stun: [],
    }
  }

  it('sends Authorization only to main, verifies signed sponsor pools for Pro, and keeps non-Pro and legacy views unchanged', async () => {
    const PREMIUM_URL = 'https://203.0.113.10:7443'
    const ORDINARY_URL = 'https://203.0.113.11:7443'
    const FUTURE_URL = 'https://203.0.113.12:7443'
    const OMITTED_POOL_URL = 'https://203.0.113.13:7443'

    const proSponsors = await signList(
      sponsorCatalogBody(10, [
        { id: 's-prem', url: PREMIUM_URL, pool: 'premium', pro: true },
        { id: 's-ord', url: ORDINARY_URL, pool: 'sponsor', pro: true },
        { id: 's-fut', url: FUTURE_URL, pool: 'future', pro: true },
        { id: 's-none', url: OMITTED_POOL_URL, pro: true },
      ]),
      SPONSOR_LIST_CONTEXT,
    )
    const freeSponsors = await signList(
      sponsorCatalogBody(11, [
        { id: 's-prem', url: PREMIUM_URL, pool: 'premium', pro: false },
        { id: 's-ord', url: ORDINARY_URL, pool: 'sponsor', pro: 'true' },
        { id: 's-fut', url: FUTURE_URL, pool: 'premium' },
      ]),
      SPONSOR_LIST_CONTEXT,
    )
    const legacySponsors = await signList(
      sponsorCatalogBody(12, [
        { id: 's-prem', url: PREMIUM_URL },
        { id: 's-ord', url: ORDINARY_URL },
      ]),
      SPONSOR_LIST_CONTEXT,
    )

    let currentResponse: Record<string, unknown> = {
      ...vectors.regions.signed,
      sponsors: proSponsors,
    }
    let currentEtag = '"pro-v10"'
    const regionRequests: Array<{ url: string; auth: string | null; ifNoneMatch: string | null }> =
      []
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const { pathname } = new URL(url)
      const headers = new Headers(init?.headers)
      if (pathname === '/v1') {
        return new Response(
          JSON.stringify({
            relay: 'kettu',
            protocol: 1,
            regions: [],
            features: ['regions', 'relay-tokens'],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (pathname === '/api/v1/relay/token') {
        return new Response(
          JSON.stringify({ token: 'kr1.pro-token.sig', expiresAt: Date.now() + 3_600_000 }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (pathname === '/v1/regions') {
        regionRequests.push({
          url,
          auth: headers.get('authorization'),
          ifNoneMatch: headers.get('if-none-match'),
        })
        return new Response(JSON.stringify(currentResponse), {
          status: 200,
          headers: { 'content-type': 'application/json', etag: currentEtag },
        })
      }
      if (pathname === '/v1/ping') return new Response(null, { status: 204 })
      return new Response(null, { status: 404 })
    }) as unknown as typeof fetch

    let currentAccountId: string | null = 'acct-pro'
    let access: string | null = 'access-pro'
    const listeners = new Set<(status: ReturnType<HostedAccount['status']>) => void>()
    const account = {
      get accountId() {
        return currentAccountId
      },
      accessToken: async () => access,
      onChanged: (fn: (status: ReturnType<HostedAccount['status']>) => void) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
    } as unknown as HostedAccount

    const relay = new HostedRelay(account, MAIN, 'https://account.test', KEYS, memoryStorage())
    await relay.refreshSpeeds()

    expect(regionRequests).toHaveLength(1)
    expect(regionRequests[0]).toEqual({
      url: `${MAIN}/v1/regions`,
      auth: 'Bearer kr1.pro-token.sig',
      ifNoneMatch: null,
    })
    expect(relay.proPool(PREMIUM_URL)).toBe('premium')
    expect(relay.proPool(ORDINARY_URL)).toBe('sponsor')
    expect(relay.proPool(FUTURE_URL)).toBe('sponsor')
    expect(relay.proPool(OMITTED_POOL_URL)).toBe('sponsor')
    expect(relay.isSponsor(PREMIUM_URL)).toBe(true)
    expect(relay.isSponsor(MAIN)).toBe(false)
    expect(relay.proPool(MAIN)).toBeUndefined()

    // Signing out immediately clears pool preferences without losing verified sponsor nodes,
    // and clears ETag so the next login fetches its own view without reusing the prior ETag.
    currentAccountId = null
    access = null
    for (const listener of listeners) {
      listener({ state: 'signed-out', reason: null, failure: null })
    }
    expect(relay.proPool(PREMIUM_URL)).toBeUndefined()
    expect(relay.proPool(ORDINARY_URL)).toBeUndefined()
    expect(relay.sponsors?.list?.regions).toHaveLength(4)

    // Unauthenticated refresh keeps verified nodes but NEVER restores proPool.
    currentEtag = '"unauth-v10"'
    await relay.refreshSpeeds()
    expect(regionRequests.at(-1)).toEqual({
      url: `${MAIN}/v1/regions`,
      auth: null,
      ifNoneMatch: null,
    })
    expect(relay.proPool(PREMIUM_URL)).toBeUndefined()

    // Non-Pro account (pro: false / string 'true' / omitted) leaves proPool undefined.
    currentAccountId = 'acct-free'
    access = 'access-free'
    currentResponse = { ...vectors.regions.signed, sponsors: freeSponsors }
    currentEtag = '"free-v11"'
    for (const listener of listeners) {
      listener({
        state: 'signed-in',
        account: { id: 'acct-free', email: 'free@example.com', name: 'Free', avatar: null },
        subscription: 'free',
        plan: null,
        usage: null,
        points: null,
        manageUrl: '',
        pointsUrl: '',
        plainText: false,
      })
    }
    await relay.refreshSpeeds()
    expect(regionRequests.at(-1)?.ifNoneMatch).toBeNull()
    expect(relay.proPool(PREMIUM_URL)).toBeUndefined()
    expect(relay.proPool(ORDINARY_URL)).toBeUndefined()
    expect(relay.proPool(FUTURE_URL)).toBeUndefined()

    // Legacy sponsor catalog without pool/pro fields still verifies cleanly with no proPool.
    currentResponse = { ...vectors.regions.signed, sponsors: legacySponsors }
    currentEtag = '"legacy-v12"'
    await relay.refreshSpeeds()
    expect(relay.sponsors?.list?.regions.map((r) => r.id)).toEqual(['s-prem', 's-ord'])
    expect(relay.proPool(PREMIUM_URL)).toBeUndefined()
  })

  it('rejects tampered, wrong-key, and cross-context sponsor lists without parsing premium pools', async () => {
    const PREMIUM_URL = 'https://203.0.113.20:7443'
    const validPro = await signList(
      sponsorCatalogBody(20, [{ id: 's-prem', url: PREMIUM_URL, pool: 'premium', pro: true }]),
      SPONSOR_LIST_CONTEXT,
    )
    const tamperedPayload = {
      ...validPro,
      payload: encodeRelayBytes(
        new TextEncoder().encode(
          JSON.stringify(
            sponsorCatalogBody(20, [
              { id: 's-prem', url: PREMIUM_URL, pool: 'premium', pro: true },
              { id: 's-evil', url: 'https://203.0.113.99:7443', pool: 'premium', pro: true },
            ]),
          ),
        ),
      ),
    }
    const tamperedSig = {
      ...validPro,
      signature: (validPro.signature[0] === 'A' ? 'B' : 'A') + validPro.signature.slice(1),
    }
    const unknownKey = { ...validPro, key: 'yr9' }
    // Official list signed with REGION_LIST_CONTEXT placed into `sponsors` must be rejected.
    const crossContext = vectors.regions.signed

    for (const badSponsors of [tamperedPayload, tamperedSig, unknownKey, crossContext]) {
      mockNetwork({ signedRegions: { ...vectors.regions.signed, sponsors: badSponsors } })
      const account = {
        accountId: 'acct-1',
        accessToken: async () => 'access-1',
      } as unknown as HostedAccount
      const relay = new HostedRelay(account, MAIN, 'https://account.test', KEYS, memoryStorage())
      await relay.refreshSpeeds()
      expect(relay.source.list).not.toBeNull()
      expect(relay.sponsors?.list).toBeNull()
      expect(relay.proPool(PREMIUM_URL)).toBeUndefined()
    }

    // Shared cross-client node-vectors: tampered sponsors never replace a valid sponsor list.
    const vectorKeys = { [nodeVectors.key.id]: nodeVectors.key.publicKey }
    const badCase = nodeVectors.lists.cases.find(
      (c) => c.name === "a bit of the sponsors' signature changed",
    )!
    mockNetwork({
      signedRegions: { ...nodeVectors.lists.response, sponsors: badCase.signed },
    })
    const account = {
      accountId: 'acct-vec',
      accessToken: async () => 'access-vec',
    } as unknown as HostedAccount
    const relay = new HostedRelay(
      account,
      nodeVectors.lists.main,
      'https://account.test',
      vectorKeys,
      memoryStorage(),
    )
    await relay.refreshSpeeds()
    expect(relay.source.list?.regions.map((r) => r.id)).toEqual(['gz-1', 'jp-1', 'main'])
    expect(relay.sponsors?.list).toBeNull()
  })

  it('orders Pro endpoints by speed, a premium node 30 ms ahead, while preserving health, manual pick, priority slot, and non-Pro behavior', async () => {
    const S_PREM = 'https://s-prem.relay.kettu.sh'
    const S_ORD = 'https://s-ord.relay.kettu.sh'

    mockNetwork()
    const account = {
      accountId: 'acct-1',
      accessToken: async () => 'access-1',
    } as unknown as HostedAccount
    const relay = new HostedRelay(account, MAIN, 'https://account.test', KEYS, memoryStorage())
    expect(await relay.token()).toBe('relay-token')

    const rankedRegions = [
      {
        id: 's-ord',
        url: S_ORD,
        rtt: 5,
        group: 'community' as const,
        operator: 'sponsor' as const,
      },
      {
        id: 's-prem',
        url: S_PREM,
        rtt: 80,
        group: 'community' as const,
        operator: 'sponsor' as const,
      },
      { id: 'main', url: MAIN, rtt: 120 },
    ]
    vi.spyOn(relay.devices, 'ranked').mockReturnValue(rankedRegions)

    // Non-Pro (no proPool): fastest RTT wins, both sponsors carry sponsor: true (late-start handicap).
    expect(relay.endpoints('host-pro', [MAIN])).toEqual([
      { url: S_ORD, sponsor: true },
      { url: S_PREM, sponsor: true },
      { url: MAIN },
    ])

    // Pro view: a premium node starts no later than others, and is behind a much faster ordinary one.
    const proMap: Record<string, ListedRegion['proPool']> = {
      [S_PREM]: 'premium',
      [S_ORD]: 'sponsor',
    }
    vi.spyOn(relay, 'proPool').mockImplementation((url) => proMap[url])
    expect(relay.endpoints('host-pro', [MAIN])).toEqual([
      { url: S_ORD, sponsor: true },
      { url: S_PREM },
      { url: MAIN },
    ])

    // About as fast as the ordinary one, which counts 30 ms slower, the premium one goes first.
    const nearRegions = rankedRegions.map((r) => (r.id === 's-prem' ? { ...r, rtt: 30 } : r))
    vi.spyOn(relay.devices, 'ranked').mockReturnValue(nearRegions)
    expect(relay.endpoints('host-pro', [MAIN]).map((e) => e.url)).toEqual([S_PREM, S_ORD, MAIN])

    // Draining premium yields to the healthy ones, however slow.
    relay.drained(S_PREM, () => {})
    expect(relay.endpoints('host-pro', [MAIN]).map((e) => e.url)).toEqual([S_ORD, MAIN, S_PREM])

    // Fresh relay to verify manual preference and priority policy slot isolation.
    const relay2 = new HostedRelay(account, MAIN, 'https://account.test', KEYS, memoryStorage())
    expect(await relay2.token()).toBe('relay-token')
    vi.spyOn(relay2.devices, 'ranked').mockReturnValue(rankedRegions)
    vi.spyOn(relay2, 'proPool').mockImplementation((url) => proMap[url])

    // A node picked by hand goes before faster ones while it is healthy.
    relay2.setPreference('official:s-prem')
    expect(relay2.endpoints('host-pro', [MAIN]).map((e) => e.url)).toEqual([S_PREM, S_ORD, MAIN])

    // Priority policy goes by speed within the community slot, ahead of a lower-priority own relay.
    relay2.setPreference('auto')
    const { link, connect, emit } = fakeLink()
    relay2.attach(link, { id: 'host-prio', urls: [MAIN] })
    connect()
    emit({
      type: 'relay.own',
      own: { url: OWN_DOMAIN, rtt: 1 },
      policy: { mode: 'priority', order: ['community', `own:${OWN_DOMAIN}`] },
    })
    expect(relay2.endpoints('host-prio', [MAIN])).toEqual([
      { url: S_ORD, sponsor: true },
      { url: S_PREM },
      { url: MAIN },
      { url: OWN_DOMAIN, token: null },
    ])
  })

  it('gives Pro no endpoint over 30 ms slower than Free gets, whatever the speeds', async () => {
    mockNetwork()
    const account = {
      accountId: 'acct-1',
      accessToken: async () => 'access-1',
    } as unknown as HostedAccount
    const relay = new HostedRelay(account, MAIN, 'https://account.test', KEYS, memoryStorage())
    expect(await relay.token()).toBe('relay-token')
    await relay.refreshSpeeds()
    const list = relay.source.list!
    const listed = list.regions.find((region) => region.url === HK)!
    const ranked = vi.spyOn(relay.devices, 'ranked')
    const measured = vi.spyOn(relay.times, 'rtt')
    const proPool = vi.spyOn(relay, 'proPool')
    let seed = 920
    const random = (below: number): number => (seed = (seed * 48_271) % 2_147_483_647) % below
    for (let round = 0; round < 600; round++) {
      const nodes = Array.from({ length: 2 + random(7) }, (_, i) => ({
        id: `n-${i}`,
        url: `https://n-${i}.relay.kettu.sh`,
        rtt: random(400),
        pool: ([undefined, 'premium', 'sponsor'] as const)[random(3)],
      }))
      const nodeAt = (url: string) => nodes.find((node) => node.url === url)!
      const regions = nodes.map(({ id, url, pool }) => ({
        id,
        url,
        ...(pool ? { operator: 'sponsor' as const } : {}),
      }))
      // By the host's regions, or on a cold start by the three fastest of the list.
      const cold = round % 2 === 1
      ranked.mockReturnValue(cold ? null : regions.map((r) => ({ ...r, rtt: nodeAt(r.url).rtt })))
      relay.source.list = { ...list, regions: regions.map((r) => ({ ...listed, ...r })) }
      measured.mockImplementation(({ url }) => nodeAt(url).rtt)
      const speeds = (pro: boolean): number[] => {
        proPool.mockImplementation((url) => (pro ? nodeAt(url).pool : undefined))
        return relay.endpoints('host-any', []).map(({ url }) => nodeAt(url).rtt)
      }
      const free = speeds(false)
      expect(free).toHaveLength(cold ? Math.min(3, nodes.length) : nodes.length)
      expect(speeds(true).filter((ms, n) => ms - free[n]! > 30)).toEqual([])
    }
  })

  it('re-probes failed relay within 10m while visible and keeps hourly /v1 cadence', async () => {
    vi.useFakeTimers()
    const visibilityState: 'visible' | 'hidden' = 'visible'
    vi.stubGlobal('document', {
      get visibilityState() {
        return visibilityState
      },
      addEventListener: () => {},
    })
    let relay: HostedRelay | null = null
    try {
      const pinged: string[] = []
      let v1Calls = 0
      let failHk = true
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const { origin, pathname } = new URL(String(input))
        if (pathname === '/v1') {
          v1Calls += 1
          return new Response(
            JSON.stringify({
              relay: 'kettu',
              protocol: 1,
              regions: [],
              features: ['regions', 'relay-tokens'],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        if (pathname === '/v1/regions') {
          return new Response(JSON.stringify(vectors.regions.signed), {
            status: 200,
            headers: { 'content-type': 'application/json', etag: '"42"' },
          })
        }
        if (pathname === '/v1/ping') {
          pinged.push(origin)
          if (origin === HK && failHk) return new Response(null, { status: 503 })
          return new Response(null, { status: 204 })
        }
        if (pathname === '/api/v1/relay/token') {
          return new Response(
            JSON.stringify({ token: 'relay-token', expiresAt: Date.now() + 3_600_000 }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        return new Response(null, { status: 404 })
      }) as unknown as typeof fetch

      const account = {
        accountId: 'acct-1',
        accessToken: async () => 'access-1',
      } as unknown as HostedAccount
      relay = new HostedRelay(account, MAIN, 'https://account.test', KEYS, memoryStorage())
      await relay.start()
      await relay.refreshSpeeds()

      expect(relay.times.failed({ url: HK })).toBe(true)
      expect(relay.times.rtt({ url: HK })).toBeNull()
      expect(v1Calls).toBe(1)

      failHk = false
      pinged.length = 0

      // Failed region is re-probed once within 10m (warmup + RTT) without re-probing healthy nodes.
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(pinged).toEqual([HK, HK])
      expect(relay.times.rtt({ url: HK })).not.toBeNull()
      expect(v1Calls).toBe(1)

      // No extra pings or GET /v1 requests occur before the 60-minute baseline tick.
      pinged.length = 0
      await vi.advanceTimersByTimeAsync(49 * 60_000)
      expect(pinged).toEqual([])
      expect(v1Calls).toBe(1)

      // Reaching 60 minutes runs only the baseline hourly GET /v1 cadence.
      await vi.advanceTimersByTimeAsync(60_000)
      expect(v1Calls).toBeGreaterThanOrEqual(2)
      expect(v1Calls).toBeLessThanOrEqual(3)
    } finally {
      relay?.source.stop()
      vi.clearAllTimers()
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })

  it('sends no extra probes or /v1 requests while hidden or signed out', async () => {
    vi.useFakeTimers()
    let visibilityState: 'visible' | 'hidden' = 'visible'
    vi.stubGlobal('document', {
      get visibilityState() {
        return visibilityState
      },
      addEventListener: () => {},
    })
    let relay: HostedRelay | null = null
    try {
      const pinged: string[] = []
      let v1Calls = 0
      let tokenCalls = 0
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const { origin, pathname } = new URL(String(input))
        if (pathname === '/v1') {
          v1Calls += 1
          return new Response(
            JSON.stringify({
              relay: 'kettu',
              protocol: 1,
              regions: [],
              features: ['regions', 'relay-tokens'],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        if (pathname === '/v1/regions') {
          return new Response(JSON.stringify(vectors.regions.signed), {
            status: 200,
            headers: { 'content-type': 'application/json', etag: '"42"' },
          })
        }
        if (pathname === '/v1/ping') {
          pinged.push(origin)
          if (origin === HK) return new Response(null, { status: 503 })
          return new Response(null, { status: 204 })
        }
        if (pathname === '/api/v1/relay/token') {
          tokenCalls += 1
          return new Response(
            JSON.stringify({ token: 'relay-token', expiresAt: Date.now() + 3_600_000 }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        return new Response(null, { status: 404 })
      }) as unknown as typeof fetch

      let accountId: string | null = 'acct-1'
      const statusListeners: Array<(status: { state: 'signed-out' }) => void> = []
      const account = {
        get accountId() {
          return accountId
        },
        accessToken: async () => (accountId ? 'access-1' : null),
        onChanged: (listener: (status: { state: 'signed-out' }) => void) => {
          statusListeners.push(listener)
          return () => {
            const idx = statusListeners.indexOf(listener)
            if (idx !== -1) statusListeners.splice(idx, 1)
          }
        },
      } as unknown as HostedAccount

      relay = new HostedRelay(account, MAIN, 'https://account.test', KEYS, memoryStorage())
      await relay.start()
      await relay.refreshSpeeds()
      expect(relay.times.failed({ url: HK })).toBe(true)

      // Background tab: 10-minute intervals send zero probes, GET /v1, or token calls.
      visibilityState = 'hidden'
      pinged.length = 0
      v1Calls = 0
      tokenCalls = 0
      await vi.advanceTimersByTimeAsync(25 * 60_000)
      expect(pinged).toEqual([])
      expect(v1Calls).toBe(0)
      expect(tokenCalls).toBe(0)

      // Signed out while visible: 10-minute intervals still send zero extra calls.
      visibilityState = 'visible'
      accountId = null
      for (const listener of statusListeners) listener({ state: 'signed-out' })
      await vi.advanceTimersByTimeAsync(25 * 60_000)
      expect(pinged).toEqual([])
      expect(v1Calls).toBe(0)
      expect(tokenCalls).toBe(0)
    } finally {
      relay?.source.stop()
      vi.clearAllTimers()
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })
})
