// Tests for hosted web relayDial: signed-out dual-relay hosts still dial tokenless own relays.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RelayProblem } from '@shared/remote/hosts'
import { FakeRelays, FakeSocket } from '@shared/remote/fake-relay'
import type { HostRelay } from '@shared/remote/relay'
import vectors from '@shared/remote/relay-vectors.json'
import { RELAY_STAGGER_MS } from '@shared/remote/relay-device'
import { RelayHost } from '@shared/remote/relay-host'
import { importRelayKey, newRelaySeed, RELAY_CLOSE, relayHostId } from '@shared/remote/relay'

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
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('hosted pairing with a late directory', () => {
  const hk = 'https://hk-1.relay.kettu.sh'
  const node = 'kr2.eyJuIjoiaGstMSJ9.sig'
  const target = { id: 'a'.repeat(26), urls: [hk] }

  async function pairing(urls = target.urls, extended = false, silent = false, connecting = false) {
    vi.useFakeTimers()
    const page = new EventTarget()
    vi.stubGlobal('window', page)
    const controller = new AbortController()
    const directory = Promise.withResolvers<Response>()
    const expiresAt = Date.now() + 3_600_000
    const deadline = { expiresAt, ...(extended && { validUntil: expiresAt + 3_600_000 }) }
    const fetchList = vi.fn(() => directory.promise)
    const exchange = vi.fn()
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/v1/regions')) return fetchList()
      if (url.endsWith('/v1/ping')) return new Response(null, { status: 204 })
      if (url.endsWith('/v1'))
        return Response.json({ relay: 'kettu', protocol: 1, features: ['regions', 'relay-tokens'] })
      exchange()
      return Response.json({
        token: 'main',
        ...deadline,
        nodeTokens: { 'hk-1': { token: node, ...deadline } },
      })
    })
    let invalidate: () => void = () => {}
    const account = {
      accountId: 'first',
      accessToken: async () => 'access',
      onRelayInvalidated: (listener: () => void) => {
        invalidate = listener
      },
    }
    const regions = new HostedRelay(
      account as unknown as HostedAccount,
      MAIN,
      'https://account.test',
      { [vectors.regions.key.id]: vectors.regions.key.publicKey },
      null,
    )
    const opened: FakeSocket[] = []
    class Socket extends FakeSocket {
      constructor(url: string) {
        super(url)
        opened.push(this)
        if (connecting && opened.length === 1) return
        if (!silent && opened.length > 1) this.onSend = () => this.receive('{"type":"joined"}')
        queueMicrotask(() => this.opened())
      }
    }
    vi.stubGlobal('WebSocket', Socket)
    await regions.token()
    regions.source.start()
    const reading = regions.source.refresh()
    const publish = async () => {
      directory.resolve(Response.json(vectors.regions.signed))
      await reading
      regions.source.stop()
      expect(fetchList).toHaveBeenCalledOnce()
    }
    const missed = vi.fn()
    const dial = relayDial(
      { ...target, urls },
      () => regions.token(),
      missed,
      prioritizeRelays(regions, urls),
      controller.signal,
    )
    const outcome = vi.fn()
    const joined = vi.fn()
    const done = dial().then(
      (transport) => {
        joined(regions.relayFor(transport))
        transport.close()
        outcome('joined')
      },
      (error) => outcome(error instanceof RelayMiss ? error.problem : error.name),
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(opened).toHaveLength(1)
    const main = opened[0]!
    expect(main.url).toContain('wss://relay.kettu.sh/')
    expect(main.sent).toHaveLength(connecting ? 0 : 1)
    const stop = (reason: string) => {
      if (reason === 'cancel') controller.abort()
      else if (reason === 'pagehide') page.dispatchEvent(new Event('pagehide'))
      else {
        account.accountId = 'second'
        invalidate()
      }
    }
    return {
      regions,
      opened,
      main,
      publish,
      stop,
      missed,
      outcome,
      joined,
      exchange,
      fetchList,
      done,
    }
  }

  it.each(['before', 'after'])('joins a named node verified %s the main miss', async (when) => {
    const t = await pairing()
    if (when === 'before') await t.publish()
    t.main.closed(4404)
    await vi.advanceTimersByTimeAsync(0)
    if (when === 'after') {
      expect(t.outcome).not.toHaveBeenCalled()
      await t.publish()
    }
    await t.done
    expect(t.outcome).toHaveBeenCalledWith('joined')
    expect(t.missed.mock.calls).toEqual([[null]])
    expect(t.opened).toHaveLength(2)
    expect(t.opened[1]!.url).toContain('wss://hk-1.relay.kettu.sh/')
    expect(JSON.parse(String(t.opened[1]!.sent[0])).token).toBe(node)
  })

  it.each(['silent', 'connecting'])('staggers past a %s main relay', async (state) => {
    const t = await pairing([hk], false, false, state === 'connecting')
    await vi.advanceTimersByTimeAsync(1_000)
    await t.publish()
    await vi.advanceTimersByTimeAsync(RELAY_STAGGER_MS - 1_001)
    expect(t.opened).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(t.opened).toHaveLength(2)
    expect(t.opened[1]!.url).toContain('wss://hk-1.relay.kettu.sh/')
    expect(JSON.parse(String(t.opened[1]!.sent[0])).token).toBe(node)
    expect(t.joined.mock.calls).toEqual([[hk]])
    expect(t.main.readyState).toBe(t.main.CLOSED)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(t.outcome.mock.calls).toEqual([['joined']])
    expect(t.missed.mock.calls).toEqual([[null]])
    expect(t.fetchList).toHaveBeenCalledOnce()
    expect(t.exchange).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('dials immediately when verification finishes after the stagger', async () => {
    const t = await pairing()
    await vi.advanceTimersByTimeAsync(RELAY_STAGGER_MS + 500)
    expect(t.opened).toHaveLength(1)
    await t.publish()
    await vi.advanceTimersByTimeAsync(0)
    expect(t.joined.mock.calls).toEqual([[hk]])
    expect(t.main.readyState).toBe(t.main.CLOSED)
  })

  it('stops the stagger when main joins just before it', async () => {
    const t = await pairing()
    await t.publish()
    await vi.advanceTimersByTimeAsync(RELAY_STAGGER_MS - 1)
    t.main.receive('{"type":"joined"}')
    await vi.advanceTimersByTimeAsync(15_000)
    expect(t.opened).toHaveLength(1)
    expect(t.joined.mock.calls).toEqual([[MAIN]])
    expect(t.missed.mock.calls).toEqual([[null]])
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([0, 1])('keeps only the first near-simultaneous join (socket %i)', async (first) => {
    const t = await pairing([hk], false, true)
    await t.publish()
    await vi.advanceTimersByTimeAsync(RELAY_STAGGER_MS)
    expect(t.opened).toHaveLength(2)
    t.opened[first]!.receive('{"type":"joined"}')
    t.opened[1 - first]!.receive('{"type":"joined"}')
    await vi.advanceTimersByTimeAsync(0)
    expect(t.joined.mock.calls).toEqual([[first === 0 ? MAIN : hk]])
    expect(t.missed.mock.calls).toEqual([[null]])
    expect(t.opened[1 - first]!.readyState).toBe(FakeSocket.CLOSED)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('closes both silent sockets at one deadline', async () => {
    const t = await pairing([hk], false, true)
    await t.publish()
    await vi.advanceTimersByTimeAsync(14_999)
    expect(t.opened).toHaveLength(2)
    expect(t.outcome).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(t.outcome.mock.calls).toEqual([['unreachable']])
    expect(t.missed.mock.calls).toEqual([['unreachable']])
    expect(t.opened.every((s) => s.readyState === s.CLOSED)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['cancel', 'pagehide', 'login'])('aborts both active sockets on %s', async (why) => {
    const t = await pairing([hk], false, true)
    await t.publish()
    await vi.advanceTimersByTimeAsync(RELAY_STAGGER_MS)
    expect(t.opened).toHaveLength(2)
    t.stop(why)
    await vi.advanceTimersByTimeAsync(0)
    expect(t.outcome.mock.calls).toEqual([['AbortError']])
    expect(t.missed).not.toHaveBeenCalled()
    expect(t.opened.every((s) => s.readyState === s.CLOSED)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('returns a main join without waiting for the directory', async () => {
    const t = await pairing()
    t.main.receive('{"type":"joined"}')
    await vi.advanceTimersByTimeAsync(0)
    expect(t.outcome).toHaveBeenCalledWith('joined')
    await t.publish()
    expect(t.opened).toHaveLength(1)
  })

  it.each(['missing', 'pinned', 'refused', 'expired'])('skips a %s late node', async (reason) => {
    const t = await pairing(reason === 'missing' ? ['https://absent.relay.kettu.sh'] : [hk])
    t.main.closed(4404)
    await vi.advanceTimersByTimeAsync(0)
    expect(t.outcome).not.toHaveBeenCalled()
    if (reason === 'refused') t.regions.refused(hk, node)
    if (reason === 'expired') vi.setSystemTime(Date.now() + 3_600_001)
    if (reason === 'pinned') {
      const lookup = t.regions.source.regionByUrl.bind(t.regions.source)
      vi.spyOn(t.regions.source, 'regionByUrl').mockImplementation((url) => {
        const entry = lookup(url)
        const pin = vectors.regions.list.regions[1]!.pin!
        return entry && url === hk ? { ...entry, pin } : entry
      })
    }
    await t.publish()
    await t.done
    expect(t.outcome).toHaveBeenCalledWith('host_offline')
    expect(t.opened).toHaveLength(1)
  })

  it.each(['cancel', 'pagehide', 'login'])('ends a directory wait on %s', async (reason) => {
    const t = await pairing()
    t.main.closed(4404)
    await vi.advanceTimersByTimeAsync(0)
    expect(t.outcome).not.toHaveBeenCalled()
    t.stop(reason)
    await vi.advanceTimersByTimeAsync(0)
    expect(t.outcome).toHaveBeenCalledWith('AbortError')
    await t.publish()
    expect(t.opened).toHaveLength(1)
    expect(t.missed).not.toHaveBeenCalled()
  })

  it('keeps the original miss at the original deadline', async () => {
    const t = await pairing()
    await vi.advanceTimersByTimeAsync(10_000)
    t.main.closed(4404)
    await vi.advanceTimersByTimeAsync(4_999)
    expect(t.outcome).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(t.outcome).toHaveBeenCalledWith('host_offline')
    await t.publish()
    expect(t.opened).toHaveLength(1)
  })

  it('gives a late socket only the remaining dial budget', async () => {
    const t = await pairing([hk], false, true)
    await vi.advanceTimersByTimeAsync(10_000)
    t.main.closed(4404)
    await vi.advanceTimersByTimeAsync(2_000)
    await t.publish()
    await vi.advanceTimersByTimeAsync(0)
    expect(t.opened).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(t.outcome.mock.calls).toEqual([['host_offline']])
    expect(t.missed.mock.calls).toEqual([['host_offline']])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not defer a miss for an extended grant', async () => {
    const t = await pairing([hk], true)
    t.main.closed(4404)
    await vi.advanceTimersByTimeAsync(0)
    expect(t.outcome).toHaveBeenCalledWith('host_offline')
    await t.publish()
    expect(t.opened).toHaveLength(1)
  })

  it.each(['cancel', 'pagehide', 'timeout'])('ends one renewal wait on %s', async (why) => {
    vi.useFakeTimers()
    const page = new EventTarget()
    vi.stubGlobal('window', page)
    const controller = new AbortController()
    const pending = Promise.withResolvers<string | null>()
    const opened = vi.fn()
    vi.stubGlobal('WebSocket', opened)
    const renewal = vi.fn(() => pending.promise)
    const dial = relayDial(
      target,
      async () => null,
      () => {},
      {
        credentials: (read) => ({ tokenFor: read, renewal, refused: () => {} }),
        endpoints: () => [{ url: MAIN }],
        dialed: () => {},
        drained: () => {},
      },
      controller.signal,
    )
    const outcome = vi.fn()
    void dial().catch((error) => outcome(error.name))
    await vi.advanceTimersByTimeAsync(0)
    expect(renewal).toHaveBeenCalledOnce()
    if (why === 'cancel') controller.abort()
    if (why === 'pagehide') page.dispatchEvent(new Event('pagehide'))
    await vi.advanceTimersByTimeAsync(why === 'timeout' ? 15_000 : 0)
    expect(outcome).toHaveBeenCalledWith(why === 'timeout' ? 'RelayMiss' : 'AbortError')
    expect(vi.getTimerCount()).toBe(0)
    pending.resolve('renewed')
    await expect(pending.promise).resolves.toBe('renewed')
    await vi.advanceTimersByTimeAsync(0)
    expect(opened).not.toHaveBeenCalled()
  })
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
