// What is in use on a session's connection while this computer finds a faster way to the host: a
// remote desktop on a relay of its own and the connections of forwards end with a move, so a
// comparison waits for them, unless the path they are on fails or somebody picks another.

import { mkdtemp, rm } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PortChannel } from '@shared/port-channel'
import { setCompression } from '@shared/remote/channel'
import { FakeRelays } from '@shared/remote/fake-relay'
import type { HostAdminEvent } from '@shared/remote/host-admin'
import type { HostConnection } from '@shared/remote/hosts'
import { noblePrimitives } from '@shared/remote/noble-primitives'
import { setPrimitives, webCryptoPrimitives } from '@shared/remote/primitives'
import type { RdRelayGrant } from '@shared/remote/rd-relay'
import { importRelayKey, newRelaySeed, relayHostId, type RelayRegion } from '@shared/remote/relay'
import { RelayHost } from '@shared/remote/relay-host'
import type { Transport } from '@shared/remote/transport'
import { webSocketTransport } from '@shared/remote/websocket-transport'
import {
  encodeRemoteDesktopVideoFrame,
  type RemoteDesktopViewerInbound,
} from '@shared/remote-desktop'
import { HostClient } from './client'
import { FORWARD_USE_MS } from './client-forwards'
import { HostStore } from './hosts'
import { nodeCompression } from './node-channel'
import type { RdRelay } from './rd-relay'
import { attachRemoteDesktopViewerPort } from './rd-viewer-bridge'
import { memoryPorts, memoryTransports } from './testing/memory'
import { setupRdRelayServer } from './testing/rd-relay'

const MAIN = 'https://relay.test'
const HK = 'https://hk-1.relay.test'
const SESSION = 'session-1'
const log = (): void => {}
const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** Has the clock and every timer go by the test, and what other threads would do be done at once. */
function runClock(): void {
  setPrimitives(noblePrimitives)
  const compression = setCompression(nodeCompression)
  cleanups.push(() => {
    setPrimitives(webCryptoPrimitives)
    setCompression(compression)
  })
  vi.useFakeTimers()
}

/** Has the clock go on until `check` passes, `ms` at most. */
async function until(check: () => void, ms = 15_000): Promise<void> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    try {
      return check()
    } catch {
      await vi.advanceTimersByTimeAsync(10)
    }
  }
  check()
}

const frame = (seq: number): Uint8Array =>
  encodeRemoteDesktopVideoFrame({
    kind: 'key',
    displayIndex: 0,
    cursorIncluded: false,
    hardwareEncoded: true,
    seq,
    timestampUs: seq,
    width: 640,
    height: 480,
    payload: Uint8Array.of(7, 11, 13),
  })

/**
 * This computer on the relay at MAIN, 250 ms from a host that is also on HK, which is 20 ms away
 * unless `hkMs` says so, and which nothing has tried yet.
 */
async function setup(hkMs = 20) {
  runClock()
  const relays = new FakeRelays()
  relays.accounts.set('host-token', 'account')
  relays.accounts.set('laptop-token', 'account')
  const key = await importRelayKey(await newRelaySeed())
  const id = await relayHostId(key.publicKey)

  const videos: PortChannel[] = []
  const agents: PortChannel[] = []
  const env = await setupRdRelayServer({
    relay: () => ({ id, urls: [MAIN] }),
    openAgentPort: async () => {
      const [ours, theirs] = memoryPorts()
      agents.push(theirs)
      return ours
    },
    openRemoteDesktopLanePort: async ({ channel }) => {
      const [remote, main] = memoryPorts()
      main.send({ type: 'lane.ack', ok: true })
      if (channel === 'rd/video') videos.push(main)
      return remote
    },
  })
  cleanups.push(env.close)

  // How the host hears each relay, where nothing passes once it is `dead`, its connections there, and how often HK was tried.
  const lines: Record<string, { ms: number; dead: boolean }> = {
    [MAIN]: { ms: 250, dead: false },
    [HK]: { ms: hkMs, dead: false },
  }
  const ends: Record<string, Transport[]> = { [MAIN]: [], [HK]: [] }
  const relay = new RelayHost({
    main: MAIN,
    id,
    key,
    openSocket: relays.openSocket,
    fetchInfo: relays.fetchInfo,
    accepted: (socket, origin) =>
      void webSocketTransport(socket, true).then((transport) => {
        const line = lines[origin]!
        ends[origin]!.push(transport)
        env.server.accept(
          {
            ...transport,
            send: (message) => {
              if (!line.dead) transport.send(message)
            },
            onMessage: (listener) =>
              transport.onMessage(
                (message) =>
                  void setTimeout(() => {
                    if (!line.dead) listener(message)
                  }, line.ms),
              ),
          },
          'official-relay',
        )
      }),
    profile: () => null,
    changed: () => {},
    log,
  })
  const plan: RelayRegion[] = [
    { id: 'main', url: MAIN },
    { id: 'hk-1', url: HK },
  ]
  relay.setPlan(plan)
  relay.start()
  relay.setToken('host-token')
  cleanups.push(() => relay.stop())
  for (const { url } of plan) await until(() => expect(relays.relay(url).hosts.has(id)).toBe(true))

  const dir = await mkdtemp(path.join(os.tmpdir(), 'moves-in-use-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  const hosts = await HostStore.load(dir, log)
  const host = (await hosts.add({
    ...env.server.options.host,
    publicKey: Buffer.from(env.hostKey.publicKey).toString('base64'),
    addresses: [],
    deviceName: env.device.name,
    relay: { id, urls: [MAIN] },
    account: env.account,
  }))!
  const grant: RdRelayGrant = {
    id: 'desktops',
    url: 'https://desktops.test',
    pin: 'pin',
    name: 'Bluebird',
    generation: 1,
    maxStreams: 3,
    token: 'token',
    expiresAt: Date.now() + 86_400_000,
    account: env.account,
    family: 'family',
  }
  const states: HostConnection['state'][] = []
  let main: PortChannel | null = null
  const client: HostClient = new HostClient({
    key: env.deviceKey,
    hosts,
    account: () => env.account,
    client: { kind: 'desktop', version: '1.0.0-test', platform: 'macOS' },
    name: () => env.device.name,
    openMainPort: async () => {
      const [ours, theirs] = memoryPorts()
      main = theirs
      return ours
    },
    changed: () => {
      const state = client.list()[0]?.connection.state
      if (state && state !== states.at(-1)) states.push(state)
    },
    pairing: () => {},
    log,
    connect: async () => {
      throw new Error('No route to the host')
    },
    relay: {
      main: MAIN,
      token: () => 'laptop-token',
      openSocket: relays.openSocket,
      fetchJson: relays.fetchJson,
      regions: {
        hostRegions: async () => {},
        ranked: () => plan.map((region) => ({ ...region, rtt: null })),
        preferMessage: () => null,
        dialed: () => {},
        drained: () => {},
        allowed: (urls) => urls,
      },
    },
    // The node for remote desktops alone, whose own tests are rd-relay.test.ts.
    rdRelay: {
      catalog: { rdGrant: async () => grant, rdCurrent: () => grant },
      watch: () => {},
      pick: async () => grant,
      connect: async (...[, , , , there]) => {
        await there
        const [device, hostEnd] = memoryTransports()
        env.server.acceptRdRelay(hostEnd, { regionId: grant.id, generation: grant.generation })
        return device
      },
    } satisfies Partial<RdRelay> as unknown as RdRelay,
    retryDelay: () => 20,
    networkCheckMs: null,
    compareAfterMs: 50,
  })
  cleanups.push(() => client.stop())
  client.start()
  const connection = (): HostConnection => client.list()[0]!.connection
  await until(() => expect(connection()).toMatchObject({ relay: MAIN }))
  await until(() => expect(main).not.toBeNull())
  // The handshake and the ping that checks it.
  await vi.advanceTimersByTimeAsync(1_000)

  /** Opens the host's desktop, whose picture goes on for as long as `live` is asked. */
  const desktop = async () => {
    const [bridge, ui] = memoryPorts()
    const events: RemoteDesktopViewerInbound[] = []
    ui.onMessage((raw) => events.push(raw as RemoteDesktopViewerInbound))
    attachRemoteDesktopViewerPort(client, host.id, {}, bridge, log)
    await until(() => expect(events.at(-1)?.type).toBe('rd-consent'))
    ui.send({ type: 'rd-consent', allow: true })
    await until(() => expect(events.at(-1)).toMatchObject({ type: 'phase', phase: 'live' }))
    let seq = 0
    return {
      live: async () => {
        const n = ++seq
        videos.at(-1)!.send({ type: 'lane.data', data: frame(n) })
        await until(() => expect(events.at(-1)).toMatchObject({ type: 'video' }), 1_000)
        expect(events.some(({ type }) => type === 'closed' || type === 'error')).toBe(false)
      },
      close: () => ui.close(),
    }
  }

  /** Opens a connection to a server on the host through a forward, and both its ends. */
  const forward = async () => {
    const accepted: net.Socket[] = []
    const server = net.createServer((socket) => {
      socket.on('error', () => {})
      accepted.push(socket)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => {
      for (const socket of accepted) socket.destroy()
      server.close()
    })
    const { port } = server.address() as net.AddressInfo
    const target = { host: '127.0.0.1' as const, port }
    agents.at(-1)!.send({
      type: 'event',
      event: { type: 'browser.call', call: { sessionId: SESSION, forward: target } },
    })
    await vi.advanceTimersByTimeAsync(500)
    let local: number | null = null
    void client.forward(host.id, SESSION, target, [port]).then((bound) => (local = bound))
    await until(() => expect(local).not.toBeNull())
    const page = net.connect(local!, '127.0.0.1')
    const got = { page: 0, server: 0, closed: false }
    page.on('error', () => {})
    page.on('close', () => (got.closed = true))
    page.on('data', (data) => (got.page += data.length))
    cleanups.push(() => void page.destroy())
    /** Sends from the page to the server, or the other way, until it is there. */
    const ask = async (text: string): Promise<void> => {
      const before = got.server
      page.write(text, 'latin1')
      await until(() => expect(got.server).toBeGreaterThan(before))
    }
    const answer = async (text: string): Promise<void> => {
      const before = got.page
      accepted[0]!.write(text, 'latin1')
      await until(() => expect(got.page).toBeGreaterThan(before))
    }
    await until(() => expect(accepted).toHaveLength(1))
    accepted[0]!.on('data', (data) => (got.server += data.length))
    const close = async (): Promise<void> => {
      // A local destroy reports close while the forward is still in use. Wait for the
      // other end over the real loopback sockets before timing the relay comparison.
      page.end()
      await until(() => expect(got.closed).toBe(true))
    }
    return { ask, answer, got, close }
  }

  return {
    client,
    connection,
    states,
    lines,
    ends,
    relays,
    desktop,
    forward,
    tries: () => ends[HK]!.length,
    /** Has the paths compared, as after the regions were timed again. */
    compare: () => client.regionsChanged(false),
    event: () => env.server.adminEvent({ type: 'test' } as unknown as HostAdminEvent, null),
    request: () => main!.send({ type: 'request', id: 1, method: 'test', params: {} }),
  }
}

type Setup = Awaited<ReturnType<typeof setup>>

const GET = 'GET /file HTTP/1.1\r\nHost: localhost\r\n\r\n'
const FILE = 'HTTP/1.1 200 OK\r\nContent-Length: 1000000\r\n\r\n'

/** What a move would cut off, and how to tell that it goes on. */
const USES = [
  { what: 'a remote desktop', begin: (t: Setup) => t.desktop() },
  {
    what: 'a download through a forward',
    begin: async (t: Setup) => {
      const { ask, answer, got, close } = await t.forward()
      await ask(GET)
      await answer(FILE)
      return {
        live: async () => {
          await answer('x'.repeat(100))
          expect(got.closed).toBe(false)
        },
        close,
      }
    },
  },
]

describe.each(USES)('a faster relay beside $what', ({ begin }) => {
  it('waits for its end, trying nothing, and is moved to then', { timeout: 60_000 }, async () => {
    const t = await setup()
    const use = await begin(t)
    const before = t.tries()
    for (let i = 0; i < 20; i++) {
      t.compare()
      await vi.advanceTimersByTimeAsync(10_000)
      await use.live()
    }
    expect(t.tries()).toBe(before)
    expect(t.connection()).toMatchObject({ relay: MAIN })

    await use.close()
    // The relay is asked twenty times first what it holds up.
    await until(() => expect(t.connection()).toMatchObject({ relay: HK }), 3_000)
    expect(t.tries()).toBe(before + 1)
    expect(t.states).toEqual(['online'])
  })

  it('is tried at its end alone when it is no faster', { timeout: 60_000 }, async () => {
    const t = await setup(250)
    const use = await begin(t)
    const before = t.tries()
    for (let i = 0; i < 5; i++) {
      t.compare()
      await vi.advanceTimersByTimeAsync(10_000)
      await use.live()
    }
    await use.close()
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    // Once, and once more to check a first handshake that was slow.
    expect(t.tries()).toBe(before + 2)
    expect(t.connection()).toMatchObject({ relay: MAIN })
  })

  it.each([
    {
      why: 'the connection drops',
      act: (t: Setup) => t.ends[MAIN]!.forEach((end) => end.close()),
      within: 2_000,
    },
    { why: 'the relay drains', act: (t: Setup) => t.relays.relay(MAIN).drain(), within: 2_000 },
    {
      why: 'somebody picks the other',
      act: (t: Setup) => t.client.setRelayPreference('official:hk-1'),
      within: 2_000,
    },
    {
      // Sooner than the 15 s after which the connection is given up.
      why: 'a request goes unanswered',
      act: async (t: Setup) => {
        // Past the time a ping before this one has for its answer.
        for (let i = 0; i < 6; i++) {
          t.event()
          await vi.advanceTimersByTimeAsync(1_000)
        }
        t.lines[MAIN]!.dead = true
        t.request()
      },
      within: 7_000,
    },
    {
      // Sooner than the 5 s after which the ping is given up.
      why: 'the network changes and the connection is gone',
      act: (t: Setup) => {
        t.lines[MAIN]!.dead = true
        t.client.resume()
      },
      within: 4_000,
    },
  ])('is moved to at once when $why', { timeout: 60_000 }, async ({ act, within }) => {
    const t = await setup()
    const use = await begin(t)
    t.compare()
    await vi.advanceTimersByTimeAsync(1_000)
    await use.live()
    expect(t.connection()).toMatchObject({ relay: MAIN })

    await act(t)
    await until(() => expect(t.connection()).toMatchObject({ relay: HK }), within)
  })
})

describe('a faster relay beside a connection of a forward', () => {
  it('waits until it has been quiet for a while', { timeout: 60_000 }, async () => {
    const t = await setup()
    const database = await t.forward()
    await database.ask('select 1')
    await database.answer('1')
    t.compare()
    await vi.advanceTimersByTimeAsync(FORWARD_USE_MS - 2_000)
    expect(t.tries()).toBe(0)
    // Another query, and it is in use for as long again.
    await database.ask('select 2')
    await database.answer('2')
    await vi.advanceTimersByTimeAsync(FORWARD_USE_MS - 2_000)
    expect(t.tries()).toBe(0)
    expect(database.got.closed).toBe(false)

    await until(() => expect(t.connection()).toMatchObject({ relay: HK }), 5_000)
  })

  it('waits for a use that began while it was tried', { timeout: 60_000 }, async () => {
    const t = await setup(100)
    const database = await t.forward()
    t.compare()
    await until(() => expect(t.tries()).toBe(1))
    await database.ask('select 1')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(t.connection()).toMatchObject({ relay: MAIN })
    expect(database.got.closed).toBe(false)
    await until(() => expect(t.connection()).toMatchObject({ relay: HK }), FORWARD_USE_MS)
  })

  it.each([
    { what: 'a WebSocket', header: 'Upgrade: websocket\r\nConnection: Upgrade', status: 101 },
    { what: 'an event stream', header: 'Accept: text/event-stream', status: 200 },
  ])('does not wait for the heartbeats of $what', { timeout: 60_000 }, async (listens) => {
    const t = await setup()
    const reload = await t.forward()
    await reload.ask(`GET /hot HTTP/1.1\r\nHost: localhost\r\n${listens.header}\r\n\r\n`)
    await reload.answer(`HTTP/1.1 ${listens.status} OK\r\n\r\n`)
    for (let i = 0; i < 20; i++) {
      await reload.answer('data: ping\n\n')
      await vi.advanceTimersByTimeAsync(2_500)
    }
    expect(t.connection()).toMatchObject({ relay: MAIN })
    t.compare()
    await until(() => expect(t.connection()).toMatchObject({ relay: HK }), 2_000)
  })

  it('waits for a WebSocket that carries more than those', { timeout: 60_000 }, async () => {
    const t = await setup()
    const feed = await t.forward()
    await feed.ask('GET /feed HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\n\r\n')
    await feed.answer('HTTP/1.1 101 OK\r\n\r\n')
    for (let i = 0; i < 10; i++) {
      await feed.answer('x'.repeat(5_000))
      t.compare()
      await vi.advanceTimersByTimeAsync(10_000)
    }
    expect(t.tries()).toBe(0)
    expect(t.connection()).toMatchObject({ relay: MAIN })
  })
})
