// Tests for hosted web relayDial: signed-out dual-relay hosts still dial tokenless own relays.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RelayProblem } from '@shared/remote/hosts'
import { FakeRelays, FakeSocket } from '@shared/remote/fake-relay'
import type { HostRelay } from '@shared/remote/relay'
import { RelayHost } from '@shared/remote/relay-host'
import { importRelayKey, newRelaySeed, relayHostId } from '@shared/remote/relay'

vi.mock('./config', () => ({
  relayUrl: 'https://relay.kettu.sh',
}))

const { RelayMiss, prioritizeRelays, relayDial } = await import('./hosts')
import type { HostedAccount } from './account'
import { HostedRelay } from './relay-regions'
import type { DialRegions } from './hosts'

const MAIN = 'https://relay.kettu.sh'
const OWN = 'https://own.example.com'
const OWN_ACCESS_KEY = 'krk_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('hosted relayDial when signed out', () => {
  it('waits for renewal on the first retry with only an unverified node', async () => {
    const expiresAt = Date.now() + 3_600_000
    const validUntil = expiresAt + 3_600_000
    const node = { token: 'kr2.eyJuIjoiaGstMSJ9.sig', expiresAt, validUntil }
    const pending = Promise.withResolvers<Response>()
    const exchange = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ token: 'first', expiresAt, validUntil, nodeTokens: { 'hk-1': node } }),
      )
      .mockReturnValueOnce(pending.promise)
    vi.stubGlobal('fetch', async (url: string) =>
      url.endsWith('/v1')
        ? Response.json({ relay: 'kettu', protocol: 1, features: ['relay-tokens'], regions: [] })
        : exchange(),
    )
    const opened = vi.fn()
    class BrowserSocket extends FakeSocket {
      constructor(url: string) {
        super(url)
        opened()
        this.onSend = () => this.closed(4401)
        queueMicrotask(() => this.opened())
      }
    }
    vi.stubGlobal('WebSocket', BrowserSocket)
    const account = { accessToken: async () => 'access' } as unknown as HostedAccount
    const regions = new HostedRelay(account, MAIN, 'https://account.test', {}, null)
    expect(await regions.token()).toBe('first')
    regions.refused(MAIN, 'first')
    const dial = relayDial(
      { id: 'a'.repeat(26), urls: [MAIN] },
      () => regions.token(),
      () => {},
      prioritizeRelays(regions, [MAIN]),
    )
    const result = expect(dial()).rejects.toThrow(RelayMiss)
    await vi.waitFor(() => expect(exchange).toHaveBeenCalledTimes(2))
    pending.resolve(Response.json({ token: 'second', expiresAt, validUntil }))
    await result
    expect(opened).toHaveBeenCalledOnce()
  })

  it('never borrows another login for a dial waiting on renewal', async () => {
    let login = 'first'
    const opened = vi.fn()
    vi.stubGlobal(
      'WebSocket',
      class {
        constructor() {
          opened()
          throw new Error('unexpected dial')
        }
      },
    )
    const dial = relayDial(
      { id: 'a'.repeat(26), urls: [MAIN] },
      async () => {
        login = 'second'
        return null
      },
      () => {},
      {
        credentials: () => {
          const original = login
          return { tokenFor: () => (original === login ? login : null), refused: () => {} }
        },
        endpoints: () => [{ url: MAIN }],
        dialed: () => {},
        drained: () => {},
      },
    )
    await expect(dial()).rejects.toThrow(RelayMiss)
    expect(opened).not.toHaveBeenCalled()
  })

  it('dials with a remaining node grant alone and reports a refusal to its owner', async () => {
    const url = 'https://hk-1.relay.kettu.sh'
    const refused = vi.fn()
    class BrowserSocket extends FakeSocket {
      constructor(url: string) {
        super(url)
        this.onSend = () => this.closed(4401)
        queueMicrotask(() => this.opened())
      }
    }
    vi.stubGlobal('WebSocket', BrowserSocket)
    const regions = prioritizeRelays(
      {
        endpoints: () => [{ url, node: true, token: 'previous' }],
        credentials: () => ({ tokenFor: () => 'current', refused }),
        dialed: () => {},
        drained: () => {},
      },
      [url],
    )
    const dial = relayDial(
      { id: 'a'.repeat(26), urls: [url] },
      async () => null,
      () => {},
      regions,
    )
    await expect(dial()).rejects.toThrow(RelayMiss)
    expect(refused).toHaveBeenCalledWith(url, 'current')
  })

  it('fails with signed_out when no tokenless own-relay endpoint is available', async () => {
    const opened: string[] = []
    class RecordingSocket {
      constructor(url: string) {
        opened.push(url)
      }
    }
    vi.stubGlobal('WebSocket', RecordingSocket)

    const problems: (RelayProblem | null)[] = []
    const relay: HostRelay = { id: 'host-1', urls: [MAIN] }
    const regions: DialRegions = {
      endpoints: () => [{ url: MAIN }],
      dialed: () => {},
      drained: () => {},
    }

    const dial = relayDial(
      relay,
      async () => null,
      (p) => problems.push(p),
      regions,
    )
    await expect(dial()).rejects.toThrow(RelayMiss)
    expect(problems).toEqual(['signed_out'])
    expect(opened).toEqual([])
  })

  it('dials a dual-relay host via its tokenless own relay even when signed out', async () => {
    const relays = new FakeRelays()
    relays.relay(MAIN).mode = 'silent'
    relays.relay(OWN).useAccessKey(OWN_ACCESS_KEY)

    const key = await importRelayKey(await newRelaySeed())
    const id = await relayHostId(key.publicKey)
    const host = new RelayHost({
      main: OWN,
      own: { id: 'own', url: OWN },
      id,
      key,
      openSocket: relays.openSocket,
      fetchInfo: relays.fetchInfo,
      accepted: () => {},
      changed: () => {},
      log: () => {},
    })
    host.start()
    host.setToken(OWN_ACCESS_KEY)
    await expect.poll(() => relays.relay(OWN).hosts.has(id)).toBe(true)

    const openedUrls: string[] = []
    class FakeBrowserWebSocket {
      constructor(url: string) {
        openedUrls.push(url)
        return relays.openSocket(url) as unknown as FakeBrowserWebSocket
      }
    }
    vi.stubGlobal('WebSocket', FakeBrowserWebSocket)

    try {
      const problems: (RelayProblem | null)[] = []
      const relay: HostRelay = { id, urls: [MAIN], own: { url: OWN } }
      const regions: DialRegions = {
        endpoints: () => [{ url: MAIN }, { url: OWN, token: null }],
        dialed: () => {},
        drained: () => {},
      }

      const dial = relayDial(
        relay,
        async () => null,
        (p) => problems.push(p),
        regions,
      )
      const transport = await dial()
      transport.close()

      expect(problems).toEqual([null])
      expect(openedUrls).toHaveLength(1)
      expect(openedUrls[0]).toContain('own.example.com')
      expect(relays.relay(MAIN).deviceTokens).toEqual([])
      expect(relays.relay(OWN).deviceTokens).toEqual([null])
    } finally {
      host.stop()
    }
  })
})

describe('prioritizeRelays for discovery and code pairing', () => {
  it('places confirmed host relays before speculative cold-start regions while preserving relative order', () => {
    const COLD_A = 'https://la-1.o.relay.kettu.sh:24443'
    const COLD_B = 'https://hk-1.o.relay.kettu.sh:24443'
    const FOUND_REGION = 'https://hz-2.cn.relay.kettu.sh:24443'
    const dialed: string[] = []
    const drained: string[] = []
    const base: DialRegions = {
      endpoints: () => [{ url: COLD_A }, { url: COLD_B }, { url: FOUND_REGION }, { url: MAIN }],
      dialed: (url) => dialed.push(url),
      drained: (url) => drained.push(url),
    }

    // Main-only discovery puts MAIN first instead of waiting behind cold-start regions.
    const mainOnly = prioritizeRelays(base, [MAIN])
    expect(mainOnly.endpoints('host-1', [MAIN]).map((e) => e.url)).toEqual([
      MAIN,
      COLD_A,
      COLD_B,
      FOUND_REGION,
    ])

    // Multi-relay discovery keeps the base relative order among confirmed endpoints, then fallbacks.
    const multi = prioritizeRelays(base, [MAIN, FOUND_REGION, 'https://unlisted.example.com'])
    expect(multi.endpoints('host-1', [FOUND_REGION, MAIN]).map((e) => e.url)).toEqual([
      FOUND_REGION,
      MAIN,
      COLD_A,
      COLD_B,
    ])

    // Callbacks delegate cleanly to the wrapped DialRegions.
    multi.dialed(FOUND_REGION, 'joined')
    multi.drained(FOUND_REGION, () => {})
    expect(dialed).toEqual([FOUND_REGION])
    expect(drained).toEqual([FOUND_REGION])
  })

  it('returns the underlying DialRegions unchanged when confirmed list is empty', () => {
    const base: DialRegions = {
      endpoints: () => [{ url: MAIN }],
      dialed: () => {},
      drained: () => {},
    }
    expect(prioritizeRelays(base, [])).toBe(base)
  })
})
