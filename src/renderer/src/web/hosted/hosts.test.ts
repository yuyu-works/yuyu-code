// Tests for hosted web relayDial: signed-out dual-relay hosts still dial tokenless own relays.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RelayProblem } from '@shared/remote/hosts'
import { FakeRelays, FakeSocket } from '@shared/remote/fake-relay'
import type { HostRelay } from '@shared/remote/relay'
import { RelayHost } from '@shared/remote/relay-host'
import { importRelayKey, newRelaySeed, RELAY_CLOSE, relayHostId } from '@shared/remote/relay'

vi.mock('./config', () => ({
  relayUrl: 'https://relay.kettu.sh',
}))

const { RelayMiss, prioritizeRelays, relayDial } = await import('./hosts')
import type { DialRegions } from './hosts'

const MAIN = 'https://relay.kettu.sh'
const OWN = 'https://own.example.com'
const OWN_ACCESS_KEY = 'krk_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('hosted relayDial when signed out', () => {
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
  it.each([
    { first: 0, expected: 'unreachable' },
    { first: RELAY_CLOSE.tooMany, expected: null },
    { first: RELAY_CLOSE.timeout, expected: null },
    { first: RELAY_CLOSE.offline, expected: 'host_offline' },
  ])('adds fresh routes after a pairing miss ($first)', async ({ first, expected }) => {
    const loaded = Promise.withResolvers<void>()
    const opened: string[] = []
    class PairingSocket extends FakeSocket {
      constructor(url: string) {
        super(url)
        const main = new URL(url).hostname === 'relay.kettu.sh'
        opened.push(new URL(url).hostname)
        this.onSend = () => (main ? this.closed(first) : this.receive('{"type":"joined"}'))
        queueMicrotask(() => {
          if (main ? !first : expected !== null) this.closed(1006)
          else this.opened()
        })
      }
    }
    vi.stubGlobal('WebSocket', PairingSocket)
    const missed = vi.fn()
    const available = [{ url: MAIN }]
    const regions: DialRegions = {
      endpoints: () => available,
      dialed: () => {},
      drained: () => {},
    }
    const dial = relayDial(
      { id: 'host-1', urls: [MAIN], groups: ['official', 'community'] },
      async () => 'token',
      missed,
      regions,
      undefined,
      loaded.promise,
    )
    const result = dial().then(
      (transport) => transport.close(),
      (error: unknown) => error,
    )
    await vi.waitFor(() => expect(opened).toEqual(['relay.kettu.sh']))
    available.push({ url: 'https://sg.relay.kettu.sh' })
    loaded.resolve()
    if (expected === null) expect(await result).toBeUndefined()
    else expect(await result).toBeInstanceOf(RelayMiss)
    expect(missed.mock.calls).toEqual([[expected]])
    expect(opened).toEqual(['relay.kettu.sh', 'sg.relay.kettu.sh'])
  })

  it('does not join after a pending ticket outlives the connection attempt', async () => {
    const ticket = Promise.withResolvers<string>()
    const attempt = new AbortController()
    const endpoints = vi.fn(() => [{ url: MAIN }])
    const dial = relayDial({ id: 'host-1', urls: [MAIN] }, () => ticket.promise, vi.fn(), {
      endpoints,
      dialed: vi.fn(),
      drained: vi.fn(),
    })
    const result = dial(attempt.signal)
    attempt.abort()
    ticket.resolve('token')
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    expect(endpoints).not.toHaveBeenCalled()
  })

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
