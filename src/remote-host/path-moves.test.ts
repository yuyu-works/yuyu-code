// This computer as a device moving its session between paths: from the relay to a direct address
// once the host is reachable there, keeping the relay on standby, and back to the standby once the
// direct path goes; and between relay regions, to a faster one and off one that drains. Nothing
// the host sent is lost or repeated, and no drop shows meanwhile.

import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import os, { type NetworkInterfaceInfo } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { logLevel, setLogLevel } from '@shared/log/process-log'
import type { PortChannel } from '@shared/port-channel'
import { setCompression } from '@shared/remote/channel'
import { FakeRelays } from '@shared/remote/fake-relay'
import type { HostAdminEvent } from '@shared/remote/host-admin'
import type { HostConnection } from '@shared/remote/hosts'
import type { KeepaliveTimings } from '@shared/remote/keepalive'
import { noblePrimitives } from '@shared/remote/noble-primitives'
import { generateKeyPair } from '@shared/remote/noise'
import { SLOW_COMPARE_GAP_MS } from '@shared/remote/paths'
import { setPrimitives, webCryptoPrimitives } from '@shared/remote/primitives'
import type { DirectAddress, Welcome } from '@shared/remote/protocol'
import type { RelayRegion } from '@shared/remote/relay'
import {
  awaitWelcome,
  hello,
  HostLink,
  openChannel,
  type HostLinkOptions,
  type Later,
  type LinkRoute,
  type LinkState,
} from '@shared/remote/link'
import { importRelayKey, newRelaySeed, relayHostId } from '@shared/remote/relay'
import { RelayHost } from '@shared/remote/relay-host'
import { rankRegions } from '@shared/remote/relay-regions'
import type { Transport } from '@shared/remote/transport'
import { TIMED_MS } from '@shared/remote/trial'
import { webSocketTransport } from '@shared/remote/websocket-transport'
import { ActivityLog } from './activity'
import { HostClient, type ClientRegions, type HostClientOptions } from './client'
import { DeviceStore } from './devices'
import { DiscoveryRequests } from './discovery'
import { HostStore } from './hosts'
import { nodeCompression } from './node-channel'
import { PairingCodes } from './pairing'
import { RemoteServer } from './server'
import { hangingTransports, memoryPorts, memoryTransports } from './testing/memory'
import { shaped, ShapedLinkState } from './testing/shaped'

const MAIN = 'https://relay.test'
const HK = 'https://hk-1.relay.test'
const SH = 'https://sh-1.relay.test'
const TK = 'https://tk-1.relay.test'
const LAN: DirectAddress = { host: '192.168.1.8', port: 47821 }
/** What either end logged, with what goes along. */
let logged: { message: string; data: unknown }[] = []
const log = (_: string, message: string, data?: unknown): void =>
  void logged.push({ message, data })
const cleanups: (() => Promise<void> | void)[] = []
const LONG = { timeout: 60_000 }

afterEach(async () => {
  // First, as what is cleaned up may wait for timers.
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  logged = []
})

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kettu-path-moves-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** What a stopped clock shows; null while paths are timed by the machine's. */
let clock: number | null = null

/**
 * Stops the clock until the test ends. Only `pass` moves it then, so a path is as fast as the test
 * says and no answer is overdue, however long the machine stalls. Timers still fire in real time.
 */
function stopClock(): void {
  clock = Date.now()
  // Each look is a little later than the last, which tells a ping from the answer before it.
  const now = vi.spyOn(Date, 'now').mockImplementation(() => (clock! += 0.001))
  cleanups.push(() => {
    now.mockRestore()
    clock = null
  })
}

/** Moves a stopped clock on. */
function pass(ms: number): void {
  if (clock !== null) clock += ms
}

/**
 * Has the clock and every timer go by the test until it ends: a path takes what the test says and
 * no wait is over sooner, however long the machine stalls. What the platform does on other threads,
 * in the machine's time, is done at once then: the channel's cryptography and compression. Not for
 * a test that waits for the disk, as one that pairs does, for time would go on meanwhile.
 */
function runClock(): void {
  setPrimitives(noblePrimitives)
  const compression = setCompression(nodeCompression)
  cleanups.push(() => {
    setPrimitives(webCryptoPrimitives)
    setCompression(compression)
  })
  vi.useFakeTimers()
}

/** Has a running clock go on until `check` passes, `ms` at most. */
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

/** The messages a device times the path by: its handshake, and the ping that follows its hello. */
const isTimed = (n: number): boolean => n === 0 || n === 2

/**
 * The host hears what comes through the relay `ms` late, as a relay far away; sends `sendMs`. On a
 * stopped clock what times the path takes as long.
 */
function late(transport: Transport, ms: number, sendMs = 0): Transport {
  let heard = 0
  return {
    ...transport,
    ...(sendMs > 0
      ? { send: (message: Uint8Array) => void setTimeout(() => transport.send(message), sendMs) }
      : {}),
    onMessage: (listener) =>
      transport.onMessage(
        (message) =>
          void setTimeout(() => {
            if (isTimed(heard++)) pass(ms + sendMs)
            listener(message)
          }, ms),
      ),
    onClose: (listener) => transport.onClose(() => void setTimeout(listener, ms)),
  }
}

/** What times the path takes `ms` by the test's clock alone, and the test no longer. */
function takes(transport: Transport, ms: number): Transport {
  if (vi.isFakeTimers()) return late(transport, ms)
  let heard = 0
  return {
    ...transport,
    onMessage: (listener) =>
      transport.onMessage((message) => {
        if (isTimed(heard++)) pass(ms)
        listener(message)
      }),
  }
}

/**
 * A line 10 ms long by the stopped clock, on which each message the host hears that `slow` picks,
 * by its number, takes `slowMs`. The test waits `lagMs` for each.
 */
function jitteryLine({ slowMs = 200, lagMs = 0 } = {}) {
  const line = {
    slow: (() => false) as (n: number) => boolean,
    heard: 0,
    slowed: 0,
    through: (transport: Transport): Transport => ({
      ...transport,
      onMessage: (listener) => {
        const hear = (message: Uint8Array): void => {
          const slow = line.slow(line.heard++)
          if (slow) line.slowed++
          pass(slow ? slowMs : 10)
          listener(message)
        }
        transport.onMessage((message) => {
          if (lagMs > 0) setTimeout(() => hear(message), lagMs)
          else hear(message)
        })
      },
    }),
  }
  return line
}

/**
 * A line `ms` long by a running clock, on which each message to the host that `slow` picks, by its
 * number, takes `slowMs`. None passes another.
 */
function unevenLine({ ms = 10, slowMs = 200 } = {}) {
  let sent = 0
  const line = {
    slow: (() => false) as (n: number) => boolean,
    heard: 0,
    slowed: 0,
    through: (transport: Transport): Transport => {
      let free = 0
      return {
        ...transport,
        onMessage: (listener) =>
          transport.onMessage((message) => {
            const slow = line.slow(sent++)
            free = Math.max(free, Date.now() + (slow ? slowMs : ms))
            setTimeout(() => {
              line.heard++
              if (slow) line.slowed++
              listener(message)
            }, free - Date.now())
          }),
      }
    },
  }
  return line
}

/**
 * A line whose first handshake was held up. The ping that shows it is answered after a comparison
 * is asked for, yet however the machine stalls long before that takes as long as the handshake.
 */
function heldUpLine() {
  const line = jitteryLine({ slowMs: 3_000, lagMs: 100 })
  line.slow = (n) => n === 0
  return line
}

/**
 * A connection far away by a running clock, which carries `bytesPerSec` of what the host sends. The
 * share `loss` of the messages is lost either way and sent again, the ones after it waiting.
 */
function farLine(line: { ms: number; bytesPerSec: number; loss?: number }) {
  const { ms, bytesPerSec, loss = 0 } = line
  const link = new ShapedLinkState()
  const resendMs = ms + 200
  return (transport: Transport): Transport => {
    let free = 0
    return {
      ...shaped(transport, { delayMs: ms / 2, bytesPerSec, loss, resendMs }, link),
      // The system takes at once what goes, however long it is on its way.
      buffered: () => transport.buffered(),
      drained: () => transport.drained(),
      onMessage: (listener) =>
        transport.onMessage((message) => {
          free = Math.max(free, Date.now()) + (link.random() < loss ? resendMs : 0)
          setTimeout(() => listener(message), free + ms / 2 - Date.now())
        }),
    }
  }
}

/** A ping every 300 ms, which is longer than a slow one takes. */
const PINGS: KeepaliveTimings = { quietMs: 0, answerMs: 300 }

/** Pings like PINGS, and none besides while something long comes in. */
const NO_BEATS: KeepaliveTimings = { ...PINGS, beatMs: 60_000 }

/** How a path gets slower, in ms, what the one beside it takes, and how soon the device is there. */
const SLOWER = [
  { how: 'far slower', ms: 60, slowMs: 400, beside: 90, within: 15_000 },
  { how: 'less than twice as slow', ms: 150, slowMs: 290, beside: 120, within: 35_000 },
]

/** Has the host send something every 2 s, so its device has no quiet spell to ping after. */
function keepSending(server: RemoteServer): void {
  let sent = 0
  const sending = setInterval(() => {
    server.adminEvent({ type: 'test', n: ++sent } as unknown as HostAdminEvent, null)
  }, 2_000)
  cleanups.push(() => clearInterval(sending))
}

/** Has the host send something too long for one frame of the channel. */
function sendLong(server: RemoteServer): void {
  const text = randomBytes(100_000).toString('base64')
  server.adminEvent({ type: 'test', text } as unknown as HostAdminEvent, null)
}

/** Has the host's agents say `bytesPerSec` from now on, `bytes` at a time that compress no further. */
function keepSaying(agents: readonly PortChannel[], bytesPerSec: number, bytes = 6_000) {
  const text = randomBytes((bytes * 3) / 4).toString('base64')
  const talk = { said: 0, stop: () => clearInterval(saying) }
  const saying = setInterval(
    () => {
      const event = { type: 'test.said', n: ++talk.said, text }
      for (const agent of agents) agent.send({ type: 'event', event })
    },
    (text.length * 1000) / bytesPerSec,
  )
  cleanups.push(talk.stop)
  return talk
}

/** The relay a connection goes through, and nothing for one that goes through none. */
const relayOf = (connection: HostConnection): string =>
  ('relay' in connection && connection.relay) || ''

/** Each path `now` names from now on, as the session gets there. */
function trailOf(now: () => string): string[] {
  const trail = [now()]
  const watching = setInterval(() => {
    if (now() !== trail.at(-1)) trail.push(now())
  }, 1_000)
  cleanups.push(() => clearInterval(watching))
  return trail
}

/** A web client's route `key` to `server`, over the line `through` makes of a connection. */
function serverRoute(
  server: RemoteServer,
  key: string,
  through: (transport: Transport) => Transport,
): LinkRoute {
  return {
    key,
    relay: true,
    dial: async () => {
      const [deviceEnd, hostEnd] = memoryTransports()
      server.accept(through(hostEnd), 'official-relay')
      return deviceEnd
    },
  }
}

/** Has the clock go by the test, and the host keep to itself how long each message waited. */
function begin(): void {
  runClock()
  const level = logLevel()
  setLogLevel('error')
  cleanups.push(() => setLogLevel(level))
}

/** Long enough for several more looks, were any to come `SECOND_LOOK` after another. */
const SECOND_LOOK = 30
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10 * SECOND_LOOK))

/**
 * A host on the relay at MAIN, which it hears through 250 ms late and sends through `sendsLate` ms
 * late unless `main` says how, and with `regions` also on HK, which it hears at once unless
 * `hkTakes` gives the n-th handshake there a time; the device then ranks both, MAIN first. It is
 * on those of `more` as well, which it hears through that many ms late and the device ranks last.
 * What `lines` has for a relay goes before all that; with one for `lan`, the device begins there.
 * With `legs` it ranks the relays by what the two ends timed to each.
 */
async function setup({
  regions = false,
  sendsLate = 0,
  main: mainThrough = (transport) => late(transport, 250, sendsLate),
  hkTakes = () => 0,
  more = {},
  lines = {},
  legs,
  keepalive,
  networkInterfaces,
  welcomeTimeoutMs,
}: {
  regions?: boolean
  sendsLate?: number
  main?: (transport: Transport) => Transport
  hkTakes?: (n: number) => number
  more?: Record<string, number>
  lines?: Record<string, (transport: Transport) => Transport>
  legs?: Record<string, number>
  keepalive?: KeepaliveTimings
  networkInterfaces?: HostClientOptions['networkInterfaces']
  welcomeTimeoutMs?: number
} = {}) {
  if (!vi.isFakeTimers()) stopClock()
  const relays = new FakeRelays()
  relays.accounts.set('host-token', 'account')
  relays.accounts.set('laptop-token', 'account')

  const hostDir = tempDir()
  const hostKey = await generateKeyPair()
  const laptopKey = await generateKeyPair()
  const relayKey = await importRelayKey(await newRelaySeed())
  const relayId = await relayHostId(relayKey.publicKey)
  const devices = await DeviceStore.load(hostDir, log)
  await devices.add({
    publicKey: Buffer.from(laptopKey.publicKey).toString('base64'),
    name: 'Laptop',
    kind: 'desktop',
    platform: 'darwin',
    model: '',
  })
  const agents: PortChannel[] = []
  const server: RemoteServer = new RemoteServer({
    staticKey: hostKey,
    devices,
    activity: await ActivityLog.load(hostDir, log),
    pairing: new PairingCodes({ hostKey: hostKey.publicKey, addresses: () => [], send: () => {} }),
    discovery: new DiscoveryRequests({ send: () => {} }),
    host: { name: 'Studio', platform: 'darwin', version: '0.0.0-test' },
    uploads: path.join(hostDir, 'uploads'),
    openAgentPort: async () => {
      const [port, agent] = memoryPorts()
      agents.push(agent)
      return port
    },
    relay: () => ({ id: relayId, urls: [MAIN] }),
    changed: () => {},
    log,
  })
  // What the device opens to HK and LAN, in order, and what of it to HK is over.
  const opened: string[] = []
  const over: string[] = []
  const relay = new RelayHost({
    main: MAIN,
    id: relayId,
    key: relayKey,
    openSocket: relays.openSocket,
    fetchInfo: relays.fetchInfo,
    accepted: (socket) =>
      void webSocketTransport(socket, true).then((transport) => {
        const line = lines[new URL(socket.url).origin.replace('wss', 'https')]
        if (line) return server.accept(line(transport), 'official-relay')
        for (const [url, ms] of Object.entries(more)) {
          if (!socket.url.startsWith(url.replace('https', 'wss'))) continue
          return server.accept(takes(transport, ms), 'official-relay')
        }
        if (!socket.url.startsWith(HK.replace('https', 'wss'))) {
          return server.accept(mainThrough(transport), 'official-relay')
        }
        transport.onClose(() => over.push('hk'))
        opened.push('hk')
        const n = opened.filter((to) => to === 'hk').length
        server.accept(takes(transport, hkTakes(n)), 'official-relay')
      }),
    profile: () => null,
    changed: () => {},
    log,
  })
  const plan: RelayRegion[] = [
    { id: 'main', url: MAIN },
    { id: 'hk-1', url: HK },
    ...Object.keys(more).map((url) => ({ id: new URL(url).hostname.split('.')[0]!, url })),
  ]
  if (regions) relay.setPlan(plan)
  relay.start()
  relay.setToken('host-token')
  cleanups.push(async () => {
    relay.stop()
    await server.stop('stopping')
  })

  // The host's address on the network this computer may join, and its connections there.
  // With `cut`, the direct path goes as soon as the session is on it, before the standby notice.
  // With `stops`, the host stops there once the handshake is done and answers no hello, until `wake`.
  const lan = {
    up: 'lan' in lines,
    cut: false,
    cuts: 0,
    ends: [] as Transport[],
    stops: false,
    wake: null as (() => void) | null,
  }
  const hosts = await HostStore.load(tempDir(), log)
  const host = (await hosts.add({
    publicKey: Buffer.from(hostKey.publicKey).toString('base64'),
    name: 'Studio',
    platform: 'darwin',
    version: '0.0.0-test',
    addresses: lan.up ? [LAN] : [],
    deviceName: 'Laptop',
    relay: { id: relayId, urls: [MAIN] },
  }))!
  // What reached main, how it asks what nobody answers, and every connection state the host had.
  const main: unknown[] = []
  let ask = (): void => {}
  const states: HostConnection['state'][] = []
  const client: HostClient = new HostClient({
    key: laptopKey,
    hosts,
    client: { kind: 'desktop', version: '1.0.0', platform: 'macOS 26.1' },
    name: () => 'Laptop',
    openMainPort: async () => {
      const [ours, theirs] = memoryPorts()
      theirs.onMessage((message) => main.push(message))
      ask = () => theirs.send({ type: 'request', id: 1, method: 'test.never', params: {} })
      return ours
    },
    changed: () => {
      const state = client.list()[0]?.connection.state
      if (state && state !== states.at(-1)) states.push(state)
      if (lan.cut && via() === 'direct') {
        lan.up = false
        lan.cuts++
        for (const end of lan.ends) end.close()
      }
    },
    pairing: () => {},
    log,
    connect: async (address) => {
      opened.push('lan')
      if (!lan.up || address.host !== LAN.host) throw new Error('No route to the host')
      if (lan.stops) {
        const { device, host: hostEnd, hang, wake } = hangingTransports()
        let sent = 0
        server.accept(hostEnd)
        return {
          ...device,
          send: (message) => {
            // The handshake is the first message, the hello the second.
            if (++sent === 2) {
              hang()
              lan.wake = wake
            }
            device.send(message)
          },
        }
      }
      const [deviceEnd, hostEnd] = memoryTransports()
      lan.ends.push(hostEnd)
      server.accept(lines.lan ? lines.lan(hostEnd) : hostEnd)
      return deviceEnd
    },
    relay: {
      main: MAIN,
      token: () => 'laptop-token',
      openSocket: relays.openSocket,
      fetchJson: relays.fetchJson,
      ...(regions ? { regions: deviceRegions(plan, legs) } : {}),
    },
    ...(keepalive ? { keepalive } : {}),
    timeoutMs: 5000,
    ...(networkInterfaces ? { networkInterfaces } : { networkCheckMs: null }),
    compareAfterMs: 50,
    compareAgainMs: SECOND_LOOK,
    ...(welcomeTimeoutMs ? { welcomeTimeoutMs } : {}),
  })
  cleanups.push(() => client.stop())
  await expect.poll(() => relays.relay(MAIN).hosts.has(relayId), { timeout: 15_000 }).toBe(true)
  if (regions) {
    for (const { url } of plan) {
      await expect.poll(() => relays.relay(url).hosts.has(relayId), { timeout: 15_000 }).toBe(true)
    }
  }

  const connection = () => client.list().find((known) => known.id === host.id)!.connection
  const via = (): string => {
    const current = connection()
    if (current.state !== 'online') return current.state
    return 'relay' in current ? 'relay' : 'direct'
  }
  const events = (): number[] =>
    main
      .filter((message) => (message as { type?: unknown }).type === 'event')
      .map((message) => (message as { event: { n: number } }).event.n)
  const keys = { hostKey: hostKey.publicKey, key: laptopKey }
  return {
    relays,
    server,
    agents,
    client,
    keys,
    opened,
    over,
    lan,
    via,
    connection,
    events,
    states,
    ask: () => ask(),
  }
}

/** The device's regions: the host's by `legs`, or in the plan's order while those are unknown. */
function deviceRegions(plan: RelayRegion[], legs: Record<string, number> = {}): ClientRegions {
  const names: Record<string, string> = { [MAIN]: 'Main', [HK]: 'Hong Kong' }
  const timed = plan.map((region) => ({ ...region, hostRtt: legs[region.url] ?? null }))
  return {
    hostRegions: async () => {},
    ranked: () => rankRegions(timed, () => 0),
    preferMessage: () => null,
    dialed: () => {},
    drained: () => {},
    allowed: (urls) => urls,
    regionName: (url) => names[url] ?? null,
  }
}

/**
 * A browser's link to a host by a relay 250 ms away unless `hereThrough` says how the host hears
 * by it, or on the connection of a pairing. Once connected it has two more: one is down, and the
 * n-th handshake by the other takes what `thereTakes` gives.
 */
function browserLink(
  { server, keys }: Awaited<ReturnType<typeof setup>>,
  thereTakes: (n: number) => number,
  hereThrough = (transport: Transport): Transport => takes(transport, 250),
  adopt?: HostLinkOptions['adopt'],
  keepalive?: KeepaliveTimings,
) {
  // What the link opens to those two, in order, and what of it is over.
  const opened: string[] = []
  const over: string[] = []
  const accepted = (through: (hostEnd: Transport) => Transport, ended = (): void => {}) => {
    const [deviceEnd, hostEnd] = memoryTransports()
    hostEnd.onClose(ended)
    server.accept(through(hostEnd), 'official-relay')
    return deviceEnd
  }
  const here: LinkRoute = {
    key: 'relay here',
    relay: true,
    dial: async () => accepted(hereThrough),
  }
  const down: LinkRoute = {
    key: 'relay down',
    relay: true,
    dial: async () => {
      opened.push('down')
      throw new Error('The region is down')
    },
  }
  const there: LinkRoute = {
    key: 'relay there',
    relay: true,
    dial: async () => {
      opened.push('there')
      const n = opened.filter((to) => to === 'there').length
      return accepted(
        (hostEnd) => takes(hostEnd, thereTakes(n)),
        () => over.push('there'),
      )
    },
  }
  const said = hello({ kind: 'web', version: '1.0.0', platform: 'Chrome' })
  const link: HostLink = new HostLink({
    dial: here.dial,
    routes: () => (link.state.kind === 'connected' ? [here, down, there] : [here]),
    ...keys,
    hello: said,
    compareAgainMs: SECOND_LOOK,
    ...(adopt ? { adopt } : {}),
    ...(keepalive ? { keepalive } : {}),
  })
  cleanups.push(() => link.stop())
  return { link, opened, over, here, hello: said }
}

describe('a device moving its session between paths', () => {
  it(
    'moves to the direct path and back to the relay standby, losing and repeating nothing',
    {
      timeout: 60_000,
    },
    async () => {
      const t = await setup()
      t.client.start()
      await expect.poll(t.via, { timeout: 15_000 }).toBe('relay')

      // The host keeps sending while the session moves under it.
      let sent = 0
      const sending = setInterval(() => {
        t.server.adminEvent({ type: 'test', n: ++sent } as unknown as HostAdminEvent, null)
      }, 3)
      cleanups.push(() => clearInterval(sending))
      await expect.poll(() => t.events().length, { timeout: 15_000 }).toBeGreaterThan(5)

      // This computer joins the host's network.
      t.lan.up = true
      t.server.setAddresses([LAN])
      t.client.resume()
      await expect.poll(t.via, { timeout: 15_000 }).toBe('direct')
      const moved = sent
      await expect.poll(() => t.events().length, { timeout: 15_000 }).toBeGreaterThan(moved + 5)

      // It leaves it: the direct path goes, and the relay standby takes the session over.
      t.lan.up = false
      for (const end of t.lan.ends) end.close()
      await expect.poll(t.via, { timeout: 15_000 }).toBe('relay')
      const back = sent
      await expect.poll(() => t.events().length, { timeout: 15_000 }).toBeGreaterThan(back + 5)

      clearInterval(sending)
      const last = sent
      await expect.poll(() => t.events().at(-1), { timeout: 15_000 }).toBe(last)
      expect(t.events()).toEqual(Array.from({ length: last }, (_, i) => i + 1))
      // Online throughout: no move or promotion showed a drop.
      expect(t.states).toEqual(['online'])
    },
  )

  it(
    'takes the session back on the relay when the direct path goes before it is the standby',
    { timeout: 60_000 },
    async () => {
      // The relay is far both ways, so its standby notice comes well after the direct welcome.
      const t = await setup({ sendsLate: 120 })
      t.client.start()
      await expect.poll(t.via, { timeout: 15_000 }).toBe('relay')

      let sent = 0
      const sending = setInterval(() => {
        t.server.adminEvent({ type: 'test', n: ++sent } as unknown as HostAdminEvent, null)
      }, 3)
      cleanups.push(() => clearInterval(sending))
      await expect.poll(() => t.events().length, { timeout: 15_000 }).toBeGreaterThan(5)

      // The session moves to the direct path, which goes before the relay hears it is the standby.
      t.lan.cut = true
      t.lan.up = true
      t.server.setAddresses([LAN])
      t.client.resume()
      await expect.poll(() => t.lan.cuts, { timeout: 15_000 }).toBeGreaterThan(0)
      await expect.poll(t.via, { timeout: 15_000 }).toBe('relay')
      const back = sent
      await expect.poll(() => t.events().length, { timeout: 15_000 }).toBeGreaterThan(back + 5)

      clearInterval(sending)
      const last = sent
      await expect.poll(() => t.events().at(-1), { timeout: 15_000 }).toBe(last)
      expect(t.events()).toEqual(Array.from({ length: last }, (_, i) => i + 1))
      expect(t.states).toEqual(['online'])
    },
  )

  it(
    'takes the session back on the relay when the host stops before its welcome on the direct path',
    { timeout: 60_000 },
    async () => {
      const t = await setup({ welcomeTimeoutMs: 1000 })
      t.client.start()
      await expect.poll(t.via, { timeout: 15_000 }).toBe('relay')

      let sent = 0
      const sending = setInterval(() => {
        t.server.adminEvent({ type: 'test', n: ++sent } as unknown as HostAdminEvent, null)
      }, 3)
      cleanups.push(() => clearInterval(sending))
      await expect.poll(() => t.events().length, { timeout: 15_000 }).toBeGreaterThan(5)

      t.lan.stops = true
      t.lan.up = true
      t.server.setAddresses([LAN])
      t.client.resume()
      await expect.poll(() => t.lan.wake, { timeout: 15_000 }).not.toBeNull()
      t.lan.up = false
      // Its end of the connection does not close either, which the device must not wait for.
      const stopped = sent
      await expect.poll(() => t.events().length, { timeout: 15_000 }).toBeGreaterThan(stopped + 5)
      expect(t.via()).toBe('relay')

      // It goes on and reads the hello of the connection the device gave up.
      t.lan.wake!()
      const woken = sent
      await expect.poll(() => sent, { timeout: 15_000 }).toBeGreaterThan(woken + 300)

      clearInterval(sending)
      const last = sent
      await expect.poll(() => t.events().at(-1), { timeout: 15_000 }).toBe(last)
      expect(t.events()).toEqual(Array.from({ length: last }, (_, i) => i + 1))
      expect(t.via()).toBe('relay')
    },
  )

  it(
    'moves to a faster relay region, and off one that drains, losing and repeating nothing',
    { timeout: 60_000 },
    async () => {
      const t = await setup({ regions: true })
      t.client.start()
      await expect.poll(() => t.connection(), { timeout: 15_000 }).toMatchObject({ relay: MAIN })
      expect(t.connection()).toMatchObject({ region: 'Main' })

      let sent = 0
      const sending = setInterval(() => {
        t.server.adminEvent({ type: 'test', n: ++sent } as unknown as HostAdminEvent, null)
      }, 3)
      cleanups.push(() => clearInterval(sending))
      await expect.poll(() => t.events().length, { timeout: 15_000 }).toBeGreaterThan(5)

      // The regions were timed again: the device tries the other and moves to it, being faster.
      t.client.regionsChanged(false)
      await expect.poll(() => t.connection(), { timeout: 15_000 }).toMatchObject({ relay: HK })
      expect(t.connection()).toMatchObject({ region: 'Hong Kong' })
      const moved = sent
      await expect.poll(() => t.events().length, { timeout: 15_000 }).toBeGreaterThan(moved + 5)

      // That region drains: the session moves back rather than reconnecting.
      t.relays.relay(HK).drain()
      await expect.poll(() => t.connection(), { timeout: 15_000 }).toMatchObject({ relay: MAIN })
      const back = sent
      await expect.poll(() => t.events().length, { timeout: 15_000 }).toBeGreaterThan(back + 5)

      clearInterval(sending)
      const last = sent
      await expect.poll(() => t.events().at(-1), { timeout: 15_000 }).toBe(last)
      expect(t.events()).toEqual(Array.from({ length: last }, (_, i) => i + 1))
      expect(t.states).toEqual(['online'])
    },
  )

  it('logs which relay it is on and how quick, by name and for this computer alone', async () => {
    runClock()
    const t = await setup({ regions: true, hkTakes: () => 40 })
    t.client.start()
    await until(() => expect(t.connection()).toMatchObject({ relay: MAIN }))
    t.client.regionsChanged(false)
    await until(() => expect(t.connection()).toMatchObject({ relay: HK }))
    const path = (node: string, extraMs: number | null = null) => ({
      node,
      ms: expect.any(Number),
      extraMs,
      bytesPerSec: null,
    })
    // The host's own lines begin with the device.
    const own = () =>
      logged.flatMap(({ message, data }) => (/^Device/.test(message) ? [] : (data ?? [])))
    await until(() => expect(own()).toHaveLength(3))
    expect(own()).toEqual([
      { local: path('Main') },
      // It was timed before the session moved there.
      { local: { ...path('Hong Kong', 0), from: path('Main'), behindMs: 0 } },
      { local: path('Hong Kong', 0) },
    ])
    expect(JSON.stringify(logged)).not.toContain('relay.test')
    expect(logged.map(({ message }) => message).join()).not.toMatch(/Main|Hong Kong/)
  })

  it.each([
    { to: HK, how: 'a far faster ordinary sponsor', ms: 250, hkMs: 20, shMs: 230 },
    {
      to: SH,
      how: 'a premium one, not an ordinary one about as fast',
      ms: 250,
      hkMs: 20,
      shMs: 40,
    },
    { to: HK, how: 'the one of two worth a move, though ordinary', ms: 120, hkMs: 40, shMs: 60 },
  ])('moves Pro off a slower official node to $how', { timeout: 60_000 }, async (nodes) => {
    runClock()
    const t = await setup({
      regions: true,
      main: (transport) => late(transport, nodes.ms),
      hkTakes: () => nodes.hkMs,
      more: { [SH]: nodes.shMs },
    })
    const regions = t.client.options.relay!.regions!
    regions.isSponsor = (url) => url !== MAIN
    regions.proPool = (url) => (url === HK ? 'sponsor' : url === SH ? 'premium' : undefined)
    t.client.start()
    await until(() => expect(t.connection()).toMatchObject({ relay: MAIN }))

    t.client.regionsChanged(false)
    await until(() => expect(t.connection()).toMatchObject({ relay: nodes.to }))
    expect(t.states).toEqual(['online'])
  })

  it(
    'tries a sponsor worth a move before two official nodes that rank higher but are not',
    { timeout: 60_000 },
    async () => {
      runClock()
      const ms: Record<string, number> = { [MAIN]: 120, [HK]: 40, [SH]: 60, [TK]: 62 }
      const t = await setup({
        regions: true,
        main: (transport) => late(transport, ms[MAIN]!),
        hkTakes: () => ms[HK]!,
        more: { [SH]: ms[SH]!, [TK]: ms[TK]! },
      })
      const regions = t.client.options.relay!.regions!
      regions.isSponsor = (url) => url === HK
      t.client.start()
      await until(() => expect(t.connection()).toMatchObject({ relay: MAIN }))

      const { ranked } = regions
      regions.ranked = (id) => ranked(id)!.map((region) => ({ ...region, rtt: ms[region.url]! }))
      t.client.regionsChanged(false)
      await until(() => expect(t.connection()).toMatchObject({ relay: HK }))
      expect(t.states).toEqual(['online'])
    },
  )

  it(
    'moves to a faster region once a second handshake shows the first was held up',
    { timeout: 60_000 },
    async () => {
      runClock()
      const t = await setup({ regions: true, hkTakes: (n) => (n === 1 ? 600 : 0) })
      t.client.start()
      await until(() => expect(t.connection()).toMatchObject({ relay: MAIN }))

      // The host's address it hears of does not answer, which one try settles.
      t.server.setAddresses([LAN])
      await until(() => expect(t.connection()).toMatchObject({ relay: HK }))
      expect(t.opened.slice(0, 3)).toEqual(['lan', 'hk', 'hk'])
      expect(t.states).toEqual(['online'])
    },
  )

  it('tries a region that is slow twice and then stays', { timeout: 60_000 }, async () => {
    const t = await setup({ regions: true, hkTakes: () => 600 })
    t.client.start()
    await expect.poll(t.connection, { timeout: 15_000 }).toMatchObject({ relay: MAIN })

    t.client.regionsChanged(false)
    await expect.poll(() => t.over, { timeout: 15_000 }).toEqual(['hk', 'hk'])
    await settled()
    expect(t.opened).toEqual(['hk', 'hk'])
    expect(t.connection()).toMatchObject({ relay: MAIN })
  })

  it(
    'keeps the region it came by when only the handshake there was held up',
    { timeout: 60_000 },
    async () => {
      const t = await setup({
        regions: true,
        main: heldUpLine().through,
        hkTakes: () => 60,
      })
      // With an address of the host's to try, the device compares its paths once it is connected.
      t.server.setAddresses([LAN])
      t.client.start()
      await expect.poll(() => t.opened, { timeout: 15_000 }).toEqual(['lan', 'hk'])
      await expect.poll(() => t.over, { timeout: 15_000 }).toEqual(['hk'])
      await settled()
      expect(t.connection()).toMatchObject({ relay: MAIN })
      expect(t.over).toEqual(['hk'])
    },
  )

  it('keeps the region a pairing came by, being the faster', { timeout: 60_000 }, async () => {
    const t = await setup({ regions: true, main: heldUpLine().through, hkTakes: () => 60 })
    t.server.setAddresses([LAN])
    const { relay } = t.client.list()[0]!
    const link = { version: 2, secret: new Uint8Array(32), addresses: [], relay: relay! }
    t.client.pair(1, { ...link, hostKey: t.keys.hostKey }, 'MacBook Air')
    await expect.poll(() => t.opened, { timeout: 15_000 }).toEqual(['lan', 'hk'])
    await expect.poll(() => t.over, { timeout: 15_000 }).toEqual(['hk'])
    await settled()
    expect(t.connection()).toMatchObject({ relay: MAIN })
    expect(t.over).toEqual(['hk'])
  })

  it(
    'leaves the region it came by when the ping after the handshake is as slow',
    { timeout: 60_000 },
    async () => {
      runClock()
      const line = unevenLine({ ms: 200 })
      const t = await setup({ regions: true, main: line.through, hkTakes: () => 60 })
      t.server.setAddresses([LAN])
      t.client.start()
      await until(() => expect(t.connection()).toMatchObject({ relay: HK }))
      expect(t.states).toEqual(['online'])
    },
  )

  it('leaves a region for two slow pings in a row, not for one', { timeout: 60_000 }, async () => {
    runClock()
    const line = unevenLine()
    const t = await setup({
      regions: true,
      main: line.through,
      hkTakes: () => 60,
      keepalive: PINGS,
    })
    t.client.start()
    await until(() => expect(t.connection()).toMatchObject({ relay: MAIN }))
    // A few quick pings first, so the region has a median to be slower than.
    await until(() => expect(line.heard).toBeGreaterThanOrEqual(6))

    line.slow = (n) => n % 3 === 0
    await until(() => expect(line.slowed >= 3 || t.opened.length > 0).toBe(true))
    expect(t.opened).toEqual([])
    expect(t.connection()).toMatchObject({ relay: MAIN })

    // Sooner than the region's median could rise.
    line.slow = () => true
    await until(() => expect(t.opened).toEqual(['hk']), 1_000)
    await until(() => expect(t.connection()).toMatchObject({ relay: HK }))
    expect(t.states).toEqual(['online'])
  })

  it.each(SLOWER)(
    'leaves a region that gets $how while the host keeps sending',
    { timeout: 60_000 },
    async ({ ms, slowMs, beside, within }) => {
      runClock()
      const line = unevenLine({ ms, slowMs })
      const t = await setup({ regions: true, main: line.through, hkTakes: () => beside })
      t.client.start()
      // The handshake, the hello and the ping that checks the handshake.
      await until(() => expect(line.heard).toBeGreaterThanOrEqual(3))
      expect(t.connection()).toMatchObject({ relay: MAIN })

      line.slow = () => true
      keepSending(t.server)
      await until(() => expect(t.connection()).toMatchObject({ relay: HK }), within)
      expect(t.states).toEqual(['online'])
    },
  )

  it('compares once for a slower region beside none faster', { timeout: 60_000 }, async () => {
    runClock()
    const line = unevenLine({ ms: 150, slowMs: 290 })
    const t = await setup({ regions: true, main: line.through, hkTakes: () => 290 })
    t.client.start()
    await until(() => expect(line.heard).toBeGreaterThanOrEqual(3))

    line.slow = () => true
    await until(() => expect(t.over).toEqual(['hk']), 35_000)
    // Slow pings may ask for the next comparison long before this is over.
    await vi.advanceTimersByTimeAsync(3 * SLOW_COMPARE_GAP_MS)
    expect(t.opened).toEqual(['hk'])
    expect(t.connection()).toMatchObject({ relay: MAIN })
  })

  it('stays on a region whose pings wait behind something long', { timeout: 60_000 }, async () => {
    runClock()
    const line = unevenLine()
    const t = await setup({
      regions: true,
      main: line.through,
      hkTakes: () => 60,
      keepalive: NO_BEATS,
    })
    t.client.start()
    await until(() => expect(line.heard).toBeGreaterThanOrEqual(6))

    // The host begins to send that before it hears each ping, so the answer comes after it.
    line.slow = () => {
      sendLong(t.server)
      return true
    }
    await until(() => expect(line.slowed >= 6 || t.opened.length > 0).toBe(true))
    expect(t.opened).toEqual([])

    // With nothing ahead of them, the same pings show that the region is slow.
    line.slow = () => true
    await until(() => expect(t.connection()).toMatchObject({ relay: HK }))
  })

  it(
    'avoids reconnecting into a just-dropped low-RTT relay and moves off a penalized low-RTT relay onto a higher-RTT healthy backup',
    { timeout: 60_000 },
    async () => {
      stopClock()
      const relays = new FakeRelays()
      relays.accounts.set('host-token', 'account')
      relays.accounts.set('laptop-token', 'account')

      const hostDir = tempDir()
      const hostKey = await generateKeyPair()
      const laptopKey = await generateKeyPair()
      const relayKey = await importRelayKey(await newRelaySeed())
      const relayId = await relayHostId(relayKey.publicKey)
      const devices = await DeviceStore.load(hostDir, log)
      await devices.add({
        publicKey: Buffer.from(laptopKey.publicKey).toString('base64'),
        name: 'Laptop',
        kind: 'desktop',
        platform: 'darwin',
        model: '',
      })
      const server = new RemoteServer({
        staticKey: hostKey,
        devices,
        activity: await ActivityLog.load(hostDir, log),
        pairing: new PairingCodes({
          hostKey: hostKey.publicKey,
          addresses: () => [],
          send: () => {},
        }),
        discovery: new DiscoveryRequests({ send: () => {} }),
        host: { name: 'Studio', platform: 'darwin', version: '0.0.0-test' },
        uploads: path.join(hostDir, 'uploads'),
        openAgentPort: async () => memoryPorts()[0],
        relay: () => ({ id: relayId, urls: [MAIN, HK] }),
        changed: () => {},
        log,
      })

      const serverTransports = new Map<string, Transport[]>()
      const relay = new RelayHost({
        main: MAIN,
        id: relayId,
        key: relayKey,
        openSocket: relays.openSocket,
        fetchInfo: relays.fetchInfo,
        accepted: (socket, origin) =>
          void webSocketTransport(socket, true).then((transport) => {
            const list = serverTransports.get(origin) ?? []
            list.push(transport)
            serverTransports.set(origin, list)
            // HK is fast (10ms) and MAIN is a slower overseas backup (40ms).
            server.accept(
              origin === HK ? late(transport, 10) : late(transport, 40),
              'official-relay',
            )
          }),
        profile: () => null,
        changed: () => {},
        log,
      })
      relay.setPlan([
        { id: 'main', url: MAIN },
        { id: 'hk-1', url: HK },
      ])
      relay.start()
      relay.setToken('host-token')
      cleanups.push(async () => {
        relay.stop()
        await server.stop('stopping')
      })
      await expect.poll(() => relays.relay(MAIN).hosts.has(relayId), { timeout: 15_000 }).toBe(true)
      await expect.poll(() => relays.relay(HK).hosts.has(relayId), { timeout: 15_000 }).toBe(true)

      let hkPenalty = 0
      const regions: ClientRegions = {
        hostRegions: async () => {},
        ranked: () => [
          { id: 'hk-1', url: HK, rtt: 20, penaltyMs: hkPenalty },
          { id: 'main', url: MAIN, rtt: 140, penaltyMs: 0 },
        ],
        preferMessage: () => null,
        dialed: () => {},
        drained: () => {},
        allowed: (urls) => urls,
        regionPenalty: (url) => (url === HK ? hkPenalty : 0),
        regionName: (url) => (url === HK ? 'Hong Kong' : 'Main'),
      }

      const hosts = await HostStore.load(tempDir(), log)
      const host = (await hosts.add({
        publicKey: Buffer.from(hostKey.publicKey).toString('base64'),
        name: 'Studio',
        platform: 'darwin',
        version: '0.0.0-test',
        addresses: [],
        deviceName: 'Laptop',
        relay: { id: relayId, urls: [MAIN, HK] },
      }))!
      const client = new HostClient({
        key: laptopKey,
        hosts,
        client: { kind: 'desktop', version: '1.0.0', platform: 'macOS 26.1' },
        name: () => 'Laptop',
        openMainPort: async () => memoryPorts()[0],
        changed: () => {},
        pairing: () => {},
        log,
        connect: async () => {
          throw new Error('No direct route')
        },
        relay: {
          main: MAIN,
          token: () => 'laptop-token',
          openSocket: relays.openSocket,
          fetchJson: relays.fetchJson,
          regions,
        },
        retryDelay: () => 20,
        timeoutMs: 5_000,
        networkCheckMs: null,
        compareAfterMs: 30,
      })
      cleanups.push(() => client.stop())
      const connection = () => client.list().find((known) => known.id === host.id)!.connection

      // 1. Starts on fast HK (20ms).
      client.start()
      await expect
        .poll(connection, { timeout: 15_000 })
        .toMatchObject({ state: 'online', relay: HK })

      // 2. HK gets server load penaltyMs = 400: regionCandidates must NOT filter out higher-RTT
      // healthy MAIN (140ms), and background compare smoothly moves onto MAIN.
      hkPenalty = 400
      client.regionsChanged(false)
      await expect
        .poll(connection, { timeout: 15_000 })
        .toMatchObject({ state: 'online', relay: MAIN })

      // 3. Clear HK penalty and drop MAIN abruptly: MAIN enters 90s drop cooldown, so reconnect
      // immediately dials healthy HK instead of looping back onto MAIN.
      hkPenalty = 0
      for (const tr of serverTransports.get(MAIN) ?? []) tr.close()
      await expect
        .poll(connection, { timeout: 15_000 })
        .toMatchObject({ state: 'online', relay: HK })
    },
  )

  it(
    'moves seamlessly via early background compare when a waiting relay request goes silent',
    { timeout: 60_000 },
    async () => {
      const relays = new FakeRelays()
      relays.accounts.set('host-token', 'account')
      relays.accounts.set('laptop-token', 'account')

      const hostDir = tempDir()
      const hostKey = await generateKeyPair()
      const laptopKey = await generateKeyPair()
      const relayKey = await importRelayKey(await newRelaySeed())
      const relayId = await relayHostId(relayKey.publicKey)
      const devices = await DeviceStore.load(hostDir, log)
      await devices.add({
        publicKey: Buffer.from(laptopKey.publicKey).toString('base64'),
        name: 'Laptop',
        kind: 'desktop',
        platform: 'darwin',
        model: '',
      })
      const [agentOurs, agentTheirs] = memoryPorts()
      agentTheirs.onMessage((message) => {
        const req = message as { type?: unknown; id?: unknown }
        if (req.type === 'request' && typeof req.id === 'number') {
          agentTheirs.send({ type: 'response', id: req.id, result: { ok: true } })
        }
      })
      const server = new RemoteServer({
        staticKey: hostKey,
        devices,
        activity: await ActivityLog.load(hostDir, log),
        pairing: new PairingCodes({
          hostKey: hostKey.publicKey,
          addresses: () => [],
          send: () => {},
        }),
        discovery: new DiscoveryRequests({ send: () => {} }),
        host: { name: 'Studio', platform: 'darwin', version: '0.0.0-test' },
        uploads: path.join(hostDir, 'uploads'),
        openAgentPort: async () => agentOurs,
        relay: () => ({ id: relayId, urls: [MAIN, HK] }),
        changed: () => {},
        log,
      })

      let blackholeHk = false
      const wrapHk = (inner: Transport): Transport => ({
        ...inner,
        send: (data) => {
          if (!blackholeHk) inner.send(data)
        },
        onMessage: (listener) =>
          inner.onMessage((data) => {
            if (!blackholeHk) listener(data)
          }),
      })
      const relay = new RelayHost({
        main: MAIN,
        id: relayId,
        key: relayKey,
        openSocket: relays.openSocket,
        fetchInfo: relays.fetchInfo,
        accepted: (socket, origin) =>
          void webSocketTransport(socket, true).then((transport) =>
            server.accept(
              origin === HK ? wrapHk(transport) : late(transport, 30),
              'official-relay',
            ),
          ),
        profile: () => null,
        changed: () => {},
        log,
      })
      relay.setPlan([
        { id: 'main', url: MAIN },
        { id: 'hk-1', url: HK },
      ])
      relay.start()
      relay.setToken('host-token')
      cleanups.push(async () => {
        relay.stop()
        await server.stop('stopping')
      })
      await expect.poll(() => relays.relay(MAIN).hosts.has(relayId), { timeout: 15_000 }).toBe(true)
      await expect.poll(() => relays.relay(HK).hosts.has(relayId), { timeout: 15_000 }).toBe(true)

      const hosts = await HostStore.load(tempDir(), log)
      const host = (await hosts.add({
        publicKey: Buffer.from(hostKey.publicKey).toString('base64'),
        name: 'Studio',
        platform: 'darwin',
        version: '0.0.0-test',
        addresses: [],
        deviceName: 'Laptop',
        relay: { id: relayId, urls: [MAIN, HK] },
      }))!
      const states: HostConnection['state'][] = []
      const [mainOurs, mainTheirs] = memoryPorts()
      const responses: unknown[] = []
      mainTheirs.onMessage((msg) => responses.push(msg))
      const client: HostClient = new HostClient({
        key: laptopKey,
        hosts,
        client: { kind: 'desktop', version: '1.0.0', platform: 'macOS 26.1' },
        name: () => 'Laptop',
        openMainPort: async () => mainOurs,
        changed: () => {
          const state = client.list()[0]?.connection.state
          if (state && state !== states.at(-1)) states.push(state)
        },
        pairing: () => {},
        log,
        connect: async () => {
          throw new Error('No direct route')
        },
        relay: {
          main: MAIN,
          token: () => 'laptop-token',
          openSocket: relays.openSocket,
          fetchJson: relays.fetchJson,
          regions: {
            hostRegions: async () => {},
            ranked: () => [
              { id: 'hk-1', url: HK, rtt: 10, penaltyMs: 0 },
              { id: 'main', url: MAIN, rtt: 120, penaltyMs: 0 },
            ],
            preferMessage: () => null,
            dialed: () => {},
            drained: () => {},
            allowed: (urls) => urls,
          },
        },
        // Accelerated two-tier timings: 60ms quiet -> ping -> +50ms early compare -> +10s hard drop.
        keepalive: {
          quietMs: 60_000,
          answerMs: 60_000,
          waitingQuietMs: 60,
          waitingEarlyCompareMs: 50,
          waitingAnswerMs: 10_000,
        },
        timeoutMs: 5_000,
        networkCheckMs: null,
        compareAfterMs: 60_000,
      })
      cleanups.push(() => client.stop())
      const connection = () => client.list().find((known) => known.id === host.id)!.connection

      client.start()
      await expect
        .poll(connection, { timeout: 15_000 })
        .toMatchObject({ state: 'online', relay: HK })

      // Blackhole HK and send a request: early compare triggers at 60+50=110ms (well before 560ms
      // hard drop), smoothly moves onto MAIN, and delivers the request answer without dropping online.
      blackholeHk = true
      mainTheirs.send({ type: 'request', id: 1, method: 'ping.test', params: {} })
      await expect
        .poll(connection, { timeout: 15_000 })
        .toMatchObject({ state: 'online', relay: MAIN })
      await expect
        .poll(() => responses.some((m) => (m as { type?: unknown; id?: unknown }).id === 1), {
          timeout: 15_000,
        })
        .toBe(true)
      expect(states).toEqual(['online'])
    },
  )
})

describe('a session whose host has more to say than its path carries', () => {
  const KB = 1024
  const direct = { ms: 230, bytesPerSec: 18 * KB, loss: 0.15 }
  const main = { ms: 250, bytesPerSec: 30 * KB, loss: 0.17 }
  const far = { ms: 520, bytesPerSec: 286 * KB, loss: 0.03 }
  const poor = { ms: 700, bytesPerSec: 10 * KB, loss: 0.17 }
  const MINUTE = 60_000

  /** A session on the direct path to a host on `relays`, the main one of which is its standby. */
  async function onDirect(
    relays: Record<string, (transport: Transport) => Transport>,
    networkInterfaces?: HostClientOptions['networkInterfaces'],
  ) {
    begin()
    const lines = { lan: farLine(direct), ...relays }
    const t = await setup({ regions: HK in relays, lines, networkInterfaces })
    t.client.start()
    await until(() => expect(t.via()).toBe('direct'))
    const trail = trailOf(() => relayOf(t.connection()) || t.via())
    return { ...t, trail }
  }

  it('moves no more than thrice an hour between two bad lines', { timeout: 60_000 }, async () => {
    const t = await onDirect({ [MAIN]: farLine(main) })
    keepSaying(t.agents, 20 * KB)
    await vi.advanceTimersByTimeAsync(60 * MINUTE)
    expect(t.trail.length - 1).toBeLessThanOrEqual(3)
  })

  it('moves to the path that gets it through, and stays', { timeout: 60_000 }, async () => {
    const t = await onDirect({ [MAIN]: farLine(main), [HK]: farLine(far) })
    const talk = keepSaying(t.agents, 24 * KB)
    await vi.advanceTimersByTimeAsync(2 * MINUTE)
    expect(t.trail).toEqual(['direct', HK])
    // What had waited is through, and what comes now waits for nothing.
    expect(t.events().length).toBeGreaterThan(talk.said - 10)
    // Half an hour later it looks again, and the direct path would still be too slow for it.
    await vi.advanceTimersByTimeAsync(35 * MINUTE)
    expect(t.trail).toEqual(['direct', HK])
    expect(t.events().length).toBeGreaterThan(talk.said - 10)
  })

  it('goes back to the path that answers soonest later on', { timeout: 60_000 }, async () => {
    const t = await onDirect({ [MAIN]: farLine(poor), [HK]: farLine(far) })
    const talk = keepSaying(t.agents, 24 * KB)
    await vi.advanceTimersByTimeAsync(2 * MINUTE)
    talk.stop()
    await vi.advanceTimersByTimeAsync(20 * MINUTE)
    expect(t.trail).toEqual(['direct', HK])
    // Soon after half an hour, unless what it lost just then made it seem no better.
    for (let i = 0; i < 100 && t.trail.length < 3; i++) await vi.advanceTimersByTimeAsync(MINUTE)
    expect(t.trail).toEqual(['direct', HK, 'direct'])
  })

  it('tries again later a path that did badly once', { timeout: 60_000 }, async () => {
    let hk = farLine(poor)
    const t = await onDirect({ [MAIN]: farLine(poor), [HK]: (transport) => hk(transport) })
    keepSaying(t.agents, 24 * KB)
    await vi.advanceTimersByTimeAsync(3 * MINUTE)
    hk = farLine(far)
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    expect(t.trail).toEqual(['direct'])
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    expect(t.trail).toEqual(['direct', HK])
  })

  it('goes back at once on another network', { timeout: 60_000 }, async () => {
    let address = '192.0.2.5'
    let lan = farLine(direct)
    const lines = { [MAIN]: farLine(poor), [HK]: farLine(far) }
    const t = await onDirect({ ...lines, lan: (transport) => lan(transport) }, () => ({
      en0: [{ address, internal: false } as NetworkInterfaceInfo],
    }))
    const talk = keepSaying(t.agents, 24 * KB)
    await vi.advanceTimersByTimeAsync(2 * MINUTE)
    talk.stop()
    t.client.resume()
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(t.trail).toEqual(['direct', HK])
    // The computer was asleep meanwhile.
    address = '198.51.100.5'
    lan = farLine({ ...direct, loss: 0 })
    t.client.resume()
    await until(() => expect(t.trail).toEqual(['direct', HK, 'direct']))
  })

  it('has the web client move there too', { timeout: 60_000 }, async () => {
    begin()
    const t = await setup()
    let near = farLine(direct)
    const routes = [
      serverRoute(t.server, 'relay near', (transport) => near(transport)),
      serverRoute(t.server, 'relay far', farLine(far)),
    ]
    const trail: string[] = []
    const link: HostLink = new HostLink({
      dial: routes[0]!.dial,
      routes: () => (link.state.kind === 'connected' ? routes : routes.slice(0, 1)),
      onRoute: (route) => {
        if (route) trail.push(route.key)
      },
      ...t.keys,
      hello: hello({ kind: 'web', version: '1.0.0', platform: 'Chrome' }),
    })
    cleanups.push(() => link.stop())
    link.start()
    await until(() => expect(link.state.kind).toBe('connected'))
    const talk = keepSaying(t.agents, 24 * KB)
    await vi.advanceTimersByTimeAsync(3 * MINUTE)
    expect(trail).toEqual(['relay near', 'relay far'])
    talk.stop()
    near = farLine({ ...direct, loss: 0.03 })
    // It looks every ten minutes, and most of the last handshakes may have been held up.
    for (let i = 0; i < 120 && trail.length < 3; i++) await vi.advanceTimersByTimeAsync(MINUTE)
    expect(trail).toEqual(['relay near', 'relay far', 'relay near'])

    // On another network, what was learnt on the last one keeps it from nothing.
    const more = keepSaying(t.agents, 24 * KB)
    await vi.advanceTimersByTimeAsync(3 * MINUTE)
    more.stop()
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(trail.at(-1)).toBe('relay far')
    near = farLine({ ...direct, loss: 0 })
    link.wake(true)
    await until(() => expect(trail.at(-1)).toBe('relay near'))
  })

  it('moves at most twice an hour when nothing waits', { timeout: 60_000 }, async () => {
    const t = await onDirect({ [MAIN]: farLine(main), [HK]: farLine(far) })
    keepSaying(t.agents, 1 * KB)
    await vi.advanceTimersByTimeAsync(4 * 60 * MINUTE)
    expect(t.trail.length - 1).toBeLessThanOrEqual(8)
  })

  // One that carries so little takes a trial all its time.
  const slow = { ms: 600, bytesPerSec: 8 * KB }
  type Setup = Awaited<ReturnType<typeof setup>>

  it('moves there though the trial ran out of time', { timeout: 60_000 }, async () => {
    const lan = farLine({ ms: 230, bytesPerSec: 4 * KB })
    const relay = farLine({ ms: 700, bytesPerSec: 4 * KB })
    const t = await onDirect({ lan, [MAIN]: relay, [HK]: farLine(slow) })
    keepSaying(t.agents, 24 * KB)
    await vi.advanceTimersByTimeAsync(2 * MINUTE)
    expect(t.trail).toEqual(['direct', HK])
  })

  const drains = (t: Setup): void => t.relays.relay(MAIN).drain()
  const picks = (t: Setup): void => void t.client.setRelayPreference('official:hk-1')
  const steady = { ms: 700, bytesPerSec: 286 * KB }
  const quicker = { ...steady, ms: 400 }

  const leaving = [
    { when: 'its relay drains', act: drains, tries: 'tries a path', here: main, there: slow },
    { when: 'another is picked', act: picks, tries: 'tries a path', here: main, there: slow },
    { when: 'its relay drains', act: drains, tries: 'times one', here: steady, there: quicker },
    { when: 'another is picked', act: picks, tries: 'times one', here: steady, there: quicker },
  ].flatMap((one) => [
    { ...one, tries: `opens and ${one.tries}`, afterMs: 0 },
    { ...one, afterMs: 1_000 },
  ])

  it.each(leaving)('leaves at once when $when, though it $tries', LONG, async (one) => {
    const { act, here, there, afterMs } = one
    begin()
    const dialed: number[] = []
    const t = await setup({
      regions: true,
      lines: {
        [MAIN]: farLine(here),
        [HK]: (transport) => {
          dialed.push(Date.now())
          return farLine(there)(transport)
        },
      },
    })
    t.client.start()
    await until(() => expect(t.connection()).toMatchObject({ relay: MAIN }))
    if (here === main) keepSaying(t.agents, 40 * KB)
    else t.client.regionsChanged(false)
    await until(() => expect(dialed).toHaveLength(1), MINUTE)
    await vi.advanceTimersByTimeAsync(afterMs)
    act(t)
    await vi.advanceTimersByTimeAsync(here === main ? 3_000 : 2_000)
    expect(t.connection()).toMatchObject({ relay: HK })
    expect(t.states).toEqual(['online'])
  })

  /** Hears nothing of what the device says, so a handshake there takes all the time it has. */
  const deaf = (end: Transport): Transport => ({ ...end, onMessage: () => {} })
  const near = { ms: 200, bytesPerSec: 286 * KB }

  it.each([
    { when: 'before an address answers', changes: false },
    { when: 'right before the network changes', changes: true },
  ])('leaves for one that is picked $when', LONG, async ({ changes }) => {
    begin()
    let address = '192.0.2.5'
    const t = await setup({
      regions: true,
      lines: { [MAIN]: farLine(steady), [HK]: farLine(quicker), lan: deaf },
      networkInterfaces: () => ({ en0: [{ address, internal: false } as NetworkInterfaceInfo] }),
    })
    t.client.start()
    await until(() => expect(t.opened).toEqual(['lan', 'lan']))
    await vi.advanceTimersByTimeAsync(1_000)
    picks(t)
    await vi.advanceTimersByTimeAsync(100)
    if (changes) {
      address = '198.51.100.5'
      t.client.resume()
    }
    await vi.advanceTimersByTimeAsync(2_000)
    expect(t.connection()).toMatchObject({ relay: HK })
    expect(t.states).toEqual(['online'])
  })

  it('leaves one that goes silent while another opens', LONG, async () => {
    begin()
    const line = new ShapedLinkState()
    const here = (end: Transport): Transport => shaped(end, { bytesPerSec: 286 * KB }, line)
    const there = farLine({ ...steady, ms: 1_500 })
    const t = await setup({ regions: true, lines: { [MAIN]: here, [HK]: there } })
    t.client.start()
    await until(() => expect(t.connection()).toMatchObject({ relay: MAIN }))
    await vi.advanceTimersByTimeAsync(5_000)
    line.stall()
    t.ask()
    // It asks for another way 5 s later, when the one that opens has not answered yet.
    await vi.advanceTimersByTimeAsync(4_000)
    t.client.regionsChanged(false)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(t.connection()).toMatchObject({ relay: HK })
    expect(t.states).toEqual(['online'])
  })

  it('compares anew on another network before an address answers', LONG, async () => {
    begin()
    let address = '192.0.2.5'
    let lan = deaf
    const t = await setup({
      lines: { [MAIN]: farLine(near), lan: (end) => lan(end) },
      networkInterfaces: () => ({ en0: [{ address, internal: false } as NetworkInterfaceInfo] }),
    })
    t.client.start()
    await until(() => expect(t.opened).toEqual(['lan', 'lan']))
    address = '198.51.100.5'
    lan = (end) => end
    t.client.resume()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(t.via()).toBe('direct')
  })

  it.each([
    { when: 'its connection went', leave: (_: Setup, end: Transport) => end.close() },
    {
      when: 'the user left and came back',
      leave: ({ client }: Setup) => {
        const { id } = client.list()[0]!
        client.disconnect(id)
        void client.reconnect(id)
      },
    },
  ])('compares again once $when before an address answered', LONG, async ({ leave }) => {
    begin()
    let lan = deaf
    const ends: Transport[] = []
    const here = (end: Transport): Transport => {
      ends.push(end)
      return farLine(near)(end)
    }
    const t = await setup({ lines: { [MAIN]: here, lan: (end) => lan(end) } })
    t.client.start()
    await until(() => expect(t.opened).toEqual(['lan', 'lan']))
    leave(t, ends.at(-1)!)
    await until(() => expect(t.opened).toHaveLength(3))
    lan = (end) => end
    await vi.advanceTimersByTimeAsync(4_000)
    expect(t.via()).toBe('direct')
  })

  /** A browser's link on the first of `lines`, with the others once it is connected. */
  async function browserOn(lines: Record<string, (end: Transport) => Transport>) {
    begin()
    const t = await setup()
    const web = { picked: null as string | null, trail: [] as string[], opened: [] as string[] }
    const routes = Object.entries(lines).map(([key, through]) =>
      serverRoute(t.server, key, (end) => {
        web.opened.push(key)
        return through(end)
      }),
    )
    const link: HostLink = new HostLink({
      dial: routes[0]!.dial,
      routes: () => (link.state.kind === 'connected' ? routes : routes.slice(0, 1)),
      onRoute: (route) => {
        if (route) web.trail.push(route.key)
      },
      preferredRelay: () => web.picked,
      retryDelay: () => 100,
      ...t.keys,
      hello: hello({ kind: 'web', version: '1.0.0', platform: 'Chrome' }),
    })
    cleanups.push(() => link.stop())
    link.start()
    await until(() => expect(link.state.kind).toBe('connected'))
    return { ...web, web, link }
  }

  it('has the web client leave one that drains while another opens', LONG, async () => {
    const t = await browserOn({ here: farLine(steady), there: farLine(quicker) })
    t.link.wake()
    await until(() => expect(t.opened).toEqual(['here', 'there']))
    const left = vi.fn()
    t.link.drained('here', left)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(t.trail).toEqual(['here', 'there'])
    expect(left).not.toHaveBeenCalled()
  })

  it('has it leave for one that is picked before another answers', LONG, async () => {
    const lines = { here: farLine(steady), there: farLine(quicker), deaf }
    const t = await browserOn(lines)
    t.link.wake()
    await until(() => expect(t.opened).toEqual(['here', 'there', 'deaf']))
    await vi.advanceTimersByTimeAsync(1_000)
    t.web.picked = 'there'
    t.link.recheckRoutes()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(t.trail).toEqual(['here', 'there'])
  })

  it.each([
    { when: 'on another network', leave: null },
    { when: 'once its connection went', leave: (end: Transport) => end.close() },
  ])('has it compare anew $when before the other answers', LONG, async ({ leave }) => {
    let line = deaf
    const ends: Transport[] = []
    const here = (end: Transport): Transport => {
      ends.push(end)
      return farLine(steady)(end)
    }
    const t = await browserOn({ here, there: (end) => line(end) })
    t.link.wake()
    await until(() => expect(t.opened).toEqual(['here', 'there']))
    line = farLine(quicker)
    leave?.(ends[0]!)
    if (leave) {
      await until(() => expect(t.link.state.kind).not.toBe('connected'))
      await until(() => expect(t.link.state.kind).toBe('connected'))
    }
    t.link.wake(leave === null)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(t.trail.at(-1)).toBe('there')
  })

  it('has the web client leave one that goes silent then', { timeout: 60_000 }, async () => {
    begin()
    const t = await setup()
    const line = new ShapedLinkState()
    const states: LinkState['kind'][] = []
    const trail: string[] = []
    let dialed = 0
    const slowly = (end: Transport) => shaped(end, { bytesPerSec: 30 * KB }, line)
    const here = serverRoute(t.server, 'here', slowly)
    const there = serverRoute(t.server, 'there', (end) => {
      dialed++
      line.stall()
      return farLine(slow)(end)
    })
    const link: HostLink = new HostLink({
      dial: here.dial,
      routes: () => (link.state.kind === 'connected' ? [here, there] : [here]),
      onRoute: (route) => {
        if (route) trail.push(route.key)
      },
      ...t.keys,
      hello: hello({ kind: 'web', version: '1.0.0', platform: 'Chrome' }),
    })
    cleanups.push(() => link.stop())
    link.onState((state) => states.push(state.kind))
    link.start()
    await until(() => expect(link.state.kind).toBe('connected'))
    link.request('test.never', {}).catch(() => {})
    keepSaying(t.agents, 40 * KB)
    await until(() => expect(dialed).toBe(1), MINUTE)
    await vi.advanceTimersByTimeAsync(8_000)
    expect(trail).toEqual(['here', 'there'])
    expect(states.at(-1)).toBe('connected')
  })
})

describe('a session between a line that loses packets and a longer steady one', () => {
  const MINUTE = 60_000
  // The nearer one holds up one round trip in seven.
  const lines = {
    [MAIN]: farLine({ ms: 230, bytesPerSec: 200 * 1024, loss: 0.08 }),
    [HK]: farLine({ ms: 300, bytesPerSec: 200 * 1024 }),
  }
  // The ends timed the nearer one while it lost packets, or before.
  const known = { [MAIN]: 428, [HK]: 300 }
  const before = { [MAIN]: 230, [HK]: 300 }

  /** The paths a session is on for three hours in which its host says little. */
  async function threeHours(agents: readonly PortChannel[], now: () => string) {
    const trail = trailOf(now)
    const minutes: string[] = []
    keepSaying(agents, 1024)
    for (let i = 0; i < 180; i++) {
      await vi.advanceTimersByTimeAsync(MINUTE)
      minutes.push(now())
    }
    return { trail, minutes }
  }

  it('begins on the steady one by what both ends timed, and stays', async () => {
    runClock()
    const t = await setup({ regions: true, lines, legs: known })
    t.client.start()
    await until(() => expect(t.via()).toBe('relay'))
    const { trail } = await threeHours(t.agents, () => relayOf(t.connection()))
    expect(trail).toEqual([HK])
  })

  it('moves there when the other lost nothing as they timed it', { timeout: 60_000 }, async () => {
    runClock()
    const t = await setup({ regions: true, lines, legs: before })
    t.client.start()
    await until(() => expect(t.via()).toBe('relay'))
    const { trail, minutes } = await threeHours(t.agents, () => relayOf(t.connection()))
    expect(trail.slice(0, 2)).toEqual([MAIN, HK])
    // Every hour it forgets how the other one was, and soon finds that out again.
    expect(trail.length - 1).toBeLessThanOrEqual(6)
    expect(minutes.filter((on) => on === HK).length).toBeGreaterThan(160)
  })

  it('has the web client move there too', { timeout: 60_000 }, async () => {
    runClock()
    const t = await setup()
    const routes = [
      serverRoute(t.server, 'near', lines[MAIN]),
      serverRoute(t.server, 'far', lines[HK]),
    ]
    const link: HostLink = new HostLink({
      dial: routes[0]!.dial,
      routes: () => (link.state.kind === 'connected' ? routes : routes.slice(0, 1)),
      ...t.keys,
      hello: hello({ kind: 'web', version: '1.0.0', platform: 'Chrome' }),
    })
    cleanups.push(() => link.stop())
    link.start()
    await until(() => expect(link.state.kind).toBe('connected'))
    const { trail, minutes } = await threeHours(t.agents, () => link.currentRoute?.key ?? '')
    expect(trail.slice(0, 2)).toEqual(['near', 'far'])
    expect(trail.length - 1).toBeLessThanOrEqual(6)
    expect(minutes.filter((on) => on === 'far').length).toBeGreaterThan(160)
  })
})

describe('a session whose messages a relay brings in several frames each', () => {
  const KB = 1024
  const MINUTE = 60_000
  const steady = farLine({ ms: 300, bytesPerSec: 286 * KB })
  const cases = [
    { which: 'carries too little', here: { ms: 250, bytesPerSec: 30 * KB }, says: 40 * KB },
    { which: 'loses packets', here: { ms: 230, bytesPerSec: 200 * KB, loss: 0.15 }, says: 10 * KB },
  ]

  it.each(cases)('leaves one that $which', { timeout: 60_000 }, async ({ here, says }) => {
    begin()
    const t = await setup({ regions: true, lines: { [MAIN]: farLine(here), [HK]: steady } })
    t.client.start()
    await until(() => expect(t.connection()).toMatchObject({ relay: MAIN }))
    const trail = trailOf(() => relayOf(t.connection()))
    keepSaying(t.agents, says, 16_000)
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    expect(trail).toEqual([MAIN, HK])
  })

  it.each(cases)('has the web client leave one that $which', { timeout: 60_000 }, async (one) => {
    begin()
    const t = await setup()
    const routes = [
      serverRoute(t.server, 'near', farLine(one.here)),
      serverRoute(t.server, 'far', steady),
    ]
    const link: HostLink = new HostLink({
      dial: routes[0]!.dial,
      routes: () => (link.state.kind === 'connected' ? routes : routes.slice(0, 1)),
      ...t.keys,
      hello: hello({ kind: 'web', version: '1.0.0', platform: 'Chrome' }),
    })
    cleanups.push(() => link.stop())
    link.start()
    await until(() => expect(link.state.kind).toBe('connected'))
    const trail = trailOf(() => link.currentRoute?.key ?? '')
    keepSaying(t.agents, one.says, 16_000)
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    expect(trail).toEqual(['near', 'far'])
  })
})

describe("the web client's link moving between relay regions", () => {
  it(
    'moves to a faster route, and off one that drains, losing and repeating nothing',
    { timeout: 60_000 },
    async () => {
      stopClock()
      const hostDir = tempDir()
      const hostKey = await generateKeyPair()
      const browserKey = await generateKeyPair()
      const devices = await DeviceStore.load(hostDir, log)
      await devices.add({
        publicKey: Buffer.from(browserKey.publicKey).toString('base64'),
        name: 'Browser',
        kind: 'web',
        platform: 'darwin',
        model: '',
      })
      const server = new RemoteServer({
        staticKey: hostKey,
        devices,
        activity: await ActivityLog.load(hostDir, log),
        pairing: new PairingCodes({
          hostKey: hostKey.publicKey,
          addresses: () => [],
          send: () => {},
        }),
        host: { name: 'Studio', platform: 'darwin', version: '0.0.0-test' },
        uploads: path.join(hostDir, 'uploads'),
        openAgentPort: async () => memoryPorts()[0],
        changed: () => {},
        log,
      })
      cleanups.push(() => server.stop('stopping'))

      // Two regions: the slow one's host side hears 250 ms late, the fast one is down at first.
      const dials = { slow: 0, fast: 0 }
      let fastUp = false
      const route = (key: 'slow' | 'fast'): LinkRoute => ({
        key: `relay ${key}`,
        relay: true,
        dial: async () => {
          if (key === 'fast' && !fastUp) throw new Error('The region is down')
          dials[key]++
          const [deviceEnd, hostEnd] = memoryTransports()
          server.accept(key === 'slow' ? late(hostEnd, 250) : hostEnd, 'official-relay')
          return deviceEnd
        },
      })
      const link = new HostLink({
        dial: route('slow').dial,
        routes: () => [route('slow'), route('fast')],
        hostKey: hostKey.publicKey,
        key: browserKey,
        hello: hello({ kind: 'web', version: '1.0.0', platform: 'Chrome' }),
      })
      cleanups.push(() => link.stop())
      const states: LinkState['kind'][] = []
      link.onState((state) => {
        if (state.kind !== states.at(-1)) states.push(state.kind)
      })
      const events: number[] = []
      link.onHostEvent((event) => events.push((event as { n: number }).n))
      link.start()
      await expect.poll(() => link.state.kind, { timeout: 15_000 }).toBe('connected')
      expect(dials).toEqual({ slow: 1, fast: 0 })

      let sent = 0
      const sending = setInterval(() => {
        server.adminEvent({ type: 'test', n: ++sent } as unknown as HostAdminEvent, null)
      }, 3)
      cleanups.push(() => clearInterval(sending))
      // Enough for the ping that checks the handshake to be heard: the clock is one for all routes,
      // so its 250 ms would count for the fast one's handshake too.
      await expect.poll(() => events.length, { timeout: 15_000 }).toBeGreaterThan(100)

      // The fast region comes up and the network changed: the link moves there.
      fastUp = true
      link.wake()
      await expect.poll(() => dials.fast, { timeout: 15_000 }).toBe(1)
      // The dial only starts the move; until it ends, events still come over the old route.
      await expect.poll(() => link.currentRoute?.key, { timeout: 15_000 }).toBe('relay fast')
      const moved = sent
      await expect.poll(() => events.length, { timeout: 15_000 }).toBeGreaterThan(moved + 5)

      // It drains: the link moves back to the slow one instead of leaving and reconnecting.
      let left = false
      link.drained('relay fast', () => (left = true))
      await expect.poll(() => dials.slow, { timeout: 15_000 }).toBe(2)
      await expect.poll(() => link.currentRoute?.key, { timeout: 15_000 }).toBe('relay slow')
      const back = sent
      await expect.poll(() => events.length, { timeout: 15_000 }).toBeGreaterThan(back + 5)

      clearInterval(sending)
      const last = sent
      await expect.poll(() => events.at(-1), { timeout: 15_000 }).toBe(last)
      expect(events).toEqual(Array.from({ length: last }, (_, i) => i + 1))
      expect(left).toBe(false)
      // Connected once and throughout: neither move showed a drop.
      expect(states).toEqual(['connecting', 'connected'])
    },
  )

  it(
    'compares once for pings that come back slow two in a row, and at once when woken',
    { timeout: 60_000 },
    async () => {
      runClock()
      const hostDir = tempDir()
      const hostKey = await generateKeyPair()
      const browserKey = await generateKeyPair()
      const devices = await DeviceStore.load(hostDir, log)
      await devices.add({
        publicKey: Buffer.from(browserKey.publicKey).toString('base64'),
        name: 'Browser',
        kind: 'web',
        platform: 'darwin',
        model: '',
      })
      const server = new RemoteServer({
        staticKey: hostKey,
        devices,
        activity: await ActivityLog.load(hostDir, log),
        pairing: new PairingCodes({
          hostKey: hostKey.publicKey,
          addresses: () => [],
          send: () => {},
        }),
        host: { name: 'Studio', platform: 'darwin', version: '0.0.0-test' },
        uploads: path.join(hostDir, 'uploads'),
        openAgentPort: async () => memoryPorts()[0],
        changed: () => {},
        log,
      })
      cleanups.push(() => server.stop('stopping'))

      const line = unevenLine()
      // Connecting and every comparison try the other route, which is down.
      const tries = { other: 0 }
      const states: LinkState['kind'][] = []
      const link = new HostLink({
        dial: async () => {
          const [deviceEnd, hostEnd] = memoryTransports()
          server.accept(line.through(hostEnd), 'official-relay')
          return deviceEnd
        },
        routes: () => [
          {
            key: 'relay here',
            relay: true,
            dial: async () => {
              const [deviceEnd, hostEnd] = memoryTransports()
              server.accept(line.through(hostEnd), 'official-relay')
              return deviceEnd
            },
          },
          {
            key: 'relay there',
            relay: true,
            dial: async () => {
              tries.other++
              throw new Error('The region is down')
            },
          },
        ],
        hostKey: hostKey.publicKey,
        key: browserKey,
        hello: hello({ kind: 'web', version: '1.0.0', platform: 'Chrome' }),
        keepalive: PINGS,
      })
      link.onState((state) => {
        if (state.kind !== states.at(-1)) states.push(state.kind)
      })
      cleanups.push(() => link.stop())
      link.start()
      await until(() => expect(link.state.kind).toBe('connected'))
      const dialed = tries.other
      const compared = (): number => tries.other - dialed
      // A few quick pings first, so the route has a median to be slower than.
      await until(() => expect(line.heard).toBeGreaterThanOrEqual(5))

      // One held up now and then, as the ping after it shows, is no reason to compare.
      line.slow = (n) => n % 3 === 0
      await until(() => expect(line.slowed >= 3 || compared() > 0).toBe(true))
      expect(compared()).toBe(0)

      // However many come back slow twice in a row, the routes are compared once within the gap.
      // As many are quick, so the median stays low.
      line.slow = (n) => n % 4 < 2
      await until(() => expect(compared()).toBe(1))
      const { slowed } = line
      await until(() => expect(line.slowed).toBeGreaterThanOrEqual(slowed + 4))
      expect(compared()).toBe(1)

      // Coming to the front compares at once, however soon after the last comparison. The pings are
      // quick by then, so none of them asks for another.
      line.slow = () => false
      const { heard } = line
      await until(() => expect(line.heard).toBeGreaterThanOrEqual(heard + 2))
      link.wake()
      await until(() => expect(compared()).toBe(2))
      expect(link.state.kind).toBe('connected')
      // That one times the route in use too, which the slow pings had put in question.
      await vi.advanceTimersByTimeAsync(TIMED_MS)
      expect(compared()).toBe(2)

      // So does the route failing: it drains, and with nowhere to move the link leaves it.
      let left = false
      link.drained('relay here', () => (left = true))
      await until(() => expect(compared()).toBe(3))
      await until(() => expect(left).toBe(true))
      expect(states).toEqual(['connecting', 'connected'])
    },
  )

  it(
    'moves to a faster route once a second handshake shows the first was held up',
    { timeout: 60_000 },
    async () => {
      runClock()
      const { link, opened } = browserLink(await setup(), (n) => (n === 1 ? 600 : 0))
      link.start()
      await until(() => expect(link.currentRoute?.key).toBe('relay here'))

      link.recheckRoutes()
      await until(() => expect(link.currentRoute?.key).toBe('relay there'))
      expect(opened).toEqual(['down', 'there', 'there'])
    },
  )

  it(
    'keeps the route it came by when only the handshake there was held up',
    { timeout: 60_000 },
    async () => {
      const t = await setup()
      const { link, opened, over } = browserLink(t, () => 60, heldUpLine().through)
      link.start()
      link.recheckRoutes()
      await expect.poll(() => opened, { timeout: 15_000 }).toEqual(['down', 'there'])
      await expect.poll(() => over, { timeout: 15_000 }).toEqual(['there'])
      await settled()
      expect(link.currentRoute?.key).toBe('relay here')
      expect(over).toEqual(['there'])
    },
  )

  it('keeps the route a pairing came by, being the faster', { timeout: 60_000 }, async () => {
    const t = await setup()
    const paired = browserLink(t, () => 60, heldUpLine().through)
    const connection = await openChannel(paired.here.dial, { ...t.keys, hello: paired.hello })
    const answer = (await awaitWelcome(connection, null)) as { welcome: Welcome; later: Later[] }
    const { link, opened, over } = browserLink(t, () => 60, undefined, {
      ...answer,
      opened: connection,
    })
    link.start()
    link.recheckRoutes()
    await expect.poll(() => opened, { timeout: 15_000 }).toEqual(['down', 'there'])
    await expect.poll(() => over, { timeout: 15_000 }).toEqual(['there'])
    await settled()
    expect(link.currentRoute?.key).toBe('relay here')
    expect(over).toEqual(['there'])
  })

  it(
    'leaves the route it came by when the ping after the handshake is as slow',
    { timeout: 60_000 },
    async () => {
      runClock()
      const line = unevenLine({ ms: 200 })
      const { link } = browserLink(await setup(), () => 60, line.through)
      link.start()
      link.recheckRoutes()
      await until(() => expect(link.currentRoute?.key).toBe('relay there'))
    },
  )

  it.each(SLOWER)(
    'leaves a route that gets $how while the host keeps sending',
    { timeout: 60_000 },
    async ({ ms, slowMs, beside, within }) => {
      runClock()
      const line = unevenLine({ ms, slowMs })
      const t = await setup()
      const { link } = browserLink(t, () => beside, line.through)
      link.start()
      await until(() => expect(line.heard).toBeGreaterThanOrEqual(3))
      expect(link.currentRoute?.key).toBe('relay here')

      line.slow = () => true
      keepSending(t.server)
      await until(() => expect(link.currentRoute?.key).toBe('relay there'), within)
    },
  )

  it('compares once for a slower route beside none faster', { timeout: 60_000 }, async () => {
    runClock()
    const line = unevenLine({ ms: 150, slowMs: 290 })
    const { link, opened, over } = browserLink(await setup(), () => 290, line.through)
    link.start()
    await until(() => expect(line.heard).toBeGreaterThanOrEqual(3))

    line.slow = () => true
    await until(() => expect(over).toEqual(['there']), 35_000)
    await vi.advanceTimersByTimeAsync(3 * SLOW_COMPARE_GAP_MS)
    expect(opened).toEqual(['down', 'there'])
    expect(link.currentRoute?.key).toBe('relay here')
  })

  it('stays on a route whose pings wait behind something long', { timeout: 60_000 }, async () => {
    runClock()
    const line = unevenLine()
    const t = await setup()
    const { link, opened } = browserLink(t, () => 60, line.through, undefined, NO_BEATS)
    link.start()
    await until(() => expect(line.heard).toBeGreaterThanOrEqual(6))

    line.slow = () => {
      sendLong(t.server)
      return true
    }
    await until(() => expect(line.slowed >= 6 || opened.length > 0).toBe(true))
    expect(opened).toEqual([])

    line.slow = () => true
    await until(() => expect(link.currentRoute?.key).toBe('relay there'))
  })

  it('tries a route that is slow twice and then stays', { timeout: 60_000 }, async () => {
    const { link, opened, over } = browserLink(await setup(), () => 600)
    link.start()
    await expect.poll(() => link.currentRoute?.key, { timeout: 15_000 }).toBe('relay here')

    link.recheckRoutes()
    await expect.poll(() => over, { timeout: 15_000 }).toEqual(['there', 'there'])
    await settled()
    expect(opened).toEqual(['down', 'there', 'there'])
    expect(link.currentRoute?.key).toBe('relay here')
  })
})
