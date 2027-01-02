// What is sent through a relay gives way to everyone else on it. Both ends of real lanes run here
// over a simulated relay before 0.2.8, which hands on one message after another whoever sent it, on
// a clock of the tests' own.

import os from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  STREAM_READ_BYTES,
  streamBytesWithin,
  type Channel,
  type ChannelMessage,
} from '@shared/remote/channel'
import { REMOTE_DESKTOP_ID } from '@shared/remote-desktop'
import { DATA_LANE_FEATURE, type LaneTarget } from '@shared/remote/data-lane'
import type { DeviceChannel } from '@shared/remote/device-channel'
import { PROTOCOL_VERSION } from '@shared/remote/protocol'
import {
  TokenBucketRateLimiter,
  type MuxIncomingRequest,
  type StreamRateLimiter,
} from '@shared/remote/stream-mux'
import type { Transport } from '@shared/remote/transport'
import { ClientDataLane, DataLaneRouter, HostDataLane, type DataLaneRouteKind } from './data-lane'
import { RelayPace } from './relay-pace'

const HOP_MS = 15
/** What a sender writes at a time, and what may be on its way before the first of it is read. */
const PART = STREAM_READ_BYTES
const WINDOW = 1024 * 1024
const FILE: LaneTarget = { kind: 'core', service: 'file-transfer' }

type Pass = (bytes: number, arrive: () => void) => void

/** One speed for all, first come, first served; of each socket one message at a time waits for it. */
class Relay {
  bytesPerMs: number
  private freeAt = -Infinity

  constructor(mbps: number) {
    this.bytesPerMs = (mbps * 1e6) / 8 / 1000 / 1.05
  }

  socket(): Pass {
    const queue: { bytes: number; arrive: () => void }[] = []
    let busy = false
    const next = (): void => {
      const message = queue.shift()
      busy = message !== undefined
      if (!message) return
      const now = performance.now()
      this.freeAt = Math.max(this.freeAt, now - 250) + message.bytes / this.bytesPerMs
      setTimeout(
        () => {
          message.arrive()
          next()
        },
        Math.max(0, Math.ceil(this.freeAt - now)),
      )
    }
    return (bytes, arrive) => {
      queue.push({ bytes, arrive })
      if (!busy) next()
    }
  }
}

/** In order, `HOP_MS` and whatever `extraMs` adds later. */
function hop(extraMs: () => number = () => 0): (arrive: () => void) => void {
  let due = 0
  return (arrive) => {
    const now = performance.now()
    due = Math.max(due, now + HOP_MS + extraMs())
    setTimeout(arrive, Math.ceil(due - now))
  }
}

/** One direction of a connection through `relay`; the hop beside the sender takes `extraMs` more. */
function line(relay: Relay, extraMs?: () => number): Pass {
  const near = hop(extraMs)
  const pass = relay.socket()
  const far = hop()
  return (bytes, arrive) => near(() => pass(bytes, () => far(arrive)))
}

/** A frame that holds `bytes`: padded to 256, 512 and so on, and sealed. */
const frame = (bytes: number): number =>
  Math.min(65_519, 2 ** Math.max(8, Math.ceil(Math.log2(bytes)))) + 16

let nextRelay = 0

interface ConnectOptions {
  relayUrl?: string
  peer?: string
  observe?: (message: ChannelMessage, high: boolean) => void
  route?: DataLaneRouteKind
  /** The protocol of both ends. */
  protocol?: number
  extraMs?: () => number
  rateLimiter?: StreamRateLimiter
}

interface Connection {
  host: HostDataLane
  client: ClientDataLane
  router: DataLaneRouter
  /** What each end handed over to be sent. */
  handed: Record<'host' | 'client', { bytes: number; pings: number }>
}

const cleanups: (() => void)[] = []

function connect(relay: Relay, options: ConnectOptions = {}): Connection {
  const route = options.route ?? 'community-relay'
  const relayUrl = options.relayUrl ?? `wss://relay-${++nextRelay}.test`
  const relayed = route.endsWith('-relay')
  const protocol = options.protocol ?? PROTOCOL_VERSION
  const up = line(relay, options.extraMs)
  const down = line(relay, options.extraMs)
  const router = new DataLaneRouter()
  const handed = { host: { bytes: 0, pings: 0 }, client: { bytes: 0, pings: 0 } }
  const isPing = (value: unknown): boolean => (value as { type?: unknown }).type === 'ping'
  let onJson: (value: unknown) => void = () => {}
  let onBytes: (stream: number, data: Uint8Array) => void = () => {}
  const steady = { quietMs: 600_000, answerMs: 60_000 }
  const idle = { buffered: () => 0, drained: () => Promise.resolve(), close: () => {} }

  const host = new HostDataLane({
    device: {
      id: options.peer ?? 'device-1',
      publicKey: 'key-1',
      name: 'Laptop',
      kind: 'desktop',
      platform: 'macOS',
      model: 'MacBook Pro',
      addedAt: 0,
      lastConnectedAt: null,
      account: null,
    },
    via: relayed ? 'relay' : 'direct',
    relay: relayUrl,
    acceptVia: route,
    version: protocol,
    channel: {
      send: async (message: ChannelMessage, sendOptions?: { priority?: string }) => {
        options.observe?.(message, sendOptions?.priority === 'high')
        if (message.kind === 'bytes') {
          const data = message.data.slice()
          handed.host.bytes += data.length
          return down(frame(data.length + 7), () => onBytes(message.stream, data))
        }
        if (isPing(message.value)) handed.host.pings++
        down(frame(100), () => onJson(message.value))
      },
    } as unknown as Channel,
    transport: idle as unknown as Transport,
    router,
    log: () => {},
    keepalive: steady,
    onEnded: () => {},
  })
  const client = new ClientDataLane({
    hostId: options.peer ?? 'host-1',
    channel: {
      ...idle,
      handshakeHash: new Uint8Array(32),
      handshakeMs: 0,
      received: 0,
      onMessage: (listener) => (onJson = listener),
      onBytes: (listener) => (onBytes = listener),
      onPart: () => {},
      closed: new Promise(() => {}),
      send: async (value) => {
        if (isPing(value)) handed.client.pings++
        up(frame(100), () => host.receive({ kind: 'json', value }))
      },
      sendBytes: async (stream, bytes) => {
        const data = bytes.slice()
        handed.client.bytes += data.length
        up(frame(data.length + 7), () => host.receive({ kind: 'bytes', stream, data }))
      },
    } satisfies DeviceChannel,
    via: relayed ? { relay: relayUrl } : { address: { host: '127.0.0.1', port: 47821 } },
    routeKind: route,
    welcome: {
      type: 'welcome',
      protocol,
      host: { name: 'BuildBox', platform: 'linux', version: '1.0.0-test' },
      features: [DATA_LANE_FEATURE],
      role: 'owner',
      device: { id: options.peer ?? 'device-1', name: 'Laptop' },
      terminal: false,
      addresses: [],
    },
    rateLimited: options.rateLimiter !== undefined,
    rateLimiter: options.rateLimiter ?? null,
    log: () => {},
    keepalive: steady,
    onEnded: () => {},
  })
  cleanups.push(() => {
    client.close()
    host.end()
  })
  return { host, client, router, handed }
}

interface Transfer {
  arrived: number
  connection: Connection
  stop(): void
}

/** A file without end from the host, or to it, each part written once the last one has gone. */
function transfer(relay: Relay, way: 'pull' | 'push', options: ConnectOptions = {}): Transfer {
  const connection = connect(relay, options)
  const { client, router } = connection
  let stopped = false
  const file: Transfer = { arrived: 0, connection, stop: () => (stopped = true) }
  const write = async (stream: { write(data: Uint8Array): Promise<void> }): Promise<void> => {
    const part = new Uint8Array(PART)
    while (!stopped) await stream.write(part)
  }
  const read = (stream: {
    onData(listener: (chunk: Uint8Array) => void): unknown
    consume(bytes: number): void
  }): void => {
    stream.onData((chunk) => {
      file.arrived += chunk.length
      stream.consume(chunk.length)
    })
  }
  router.registerCore('file-transfer', (request) => {
    const stream = request.accept({ initWindow: WINDOW })
    if (way === 'pull') void write(stream).catch(() => {})
    else read(stream)
  })
  void client
    .openStream(FILE, undefined, { initWindow: WINDOW })
    .then((stream) => (way === 'pull' ? read(stream) : write(stream)))
    .catch(() => {})
  return file
}

/** A host that sends files of the size it is asked for, or says so many bytes every so often. */
function serve({ router }: Connection): void {
  const answer = (request: MuxIncomingRequest): void => {
    const { bytes, everyMs } = request.meta as { bytes: number; everyMs?: number }
    const stream = request.accept({ initWindow: WINDOW })
    const write = (): Promise<void> => stream.write(new Uint8Array(bytes)).catch(() => {})
    if (everyMs === undefined) return void write().then(() => stream.end().catch(() => {}))
    const again = setInterval(() => void write(), everyMs)
    cleanups.push(() => clearInterval(again))
  }
  router.registerCore('file-transfer', answer)
  router.registerCore('forward', answer)
}

/** Settles once a file of `bytes` has arrived from that host. */
async function pull({ client }: Connection, bytes: number): Promise<void> {
  const stream = await client.openStream(FILE, { bytes }, { initWindow: WINDOW })
  stream.onData((chunk) => stream.consume(chunk.length))
  await new Promise<void>((resolve) => stream.onEnd(resolve))
  await stream.end()
}

/** One file after another, for as long as the connection lasts. */
async function pullAll(connection: Connection, bytes: number): Promise<void> {
  for (;;) await pull(connection, bytes)
}

const both = (count: number): ('pull' | 'push')[] =>
  Array.from({ length: count }, (_, index) => (index % 2 ? 'push' : 'pull'))

const arrived = (files: Transfer[]): number => files.reduce((sum, file) => sum + file.arrived, 0)

/** Somebody else's taps, one after another: how much longer than the way itself each one took. */
function taps(relay: Relay): number[] {
  const waits: number[] = []
  const up = line(relay)
  const down = line(relay)
  const tap = (): void => {
    const at = performance.now()
    up(272, () =>
      down(272, () => {
        waits.push(performance.now() - at - 4 * HOP_MS)
        setTimeout(tap, 100)
      }),
    )
  }
  tap()
  return waits
}

const median = (values: number[]): number =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!

/** The same sequence every run, from 0 to 1. */
function random(seed: number): () => number {
  let state = seed
  return () => (state = (state * 16_807) % 2_147_483_647) / 2_147_483_647
}

/** A round trip that takes 50 to 300 ms more, another amount every 200 ms. */
function unsteady(seed: number): () => number {
  const next = random(seed)
  let until = 0
  let ms = 0
  return () => {
    if (performance.now() >= until) {
      until = performance.now() + 200
      ms = (50 + next() * 250) / 2
    }
    return ms
  }
}

/** Fires the timers of the next `ms` one by one, each with all that follows from it. */
async function run(ms: number): Promise<void> {
  let over = false
  setTimeout(() => (over = true), ms)
  while (!over) {
    vi.advanceTimersToNextTimer()
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}

/** How many bytes of `files` arrive a millisecond while `ms` pass. */
async function speed(files: Transfer[], ms: number): Promise<number> {
  const from = performance.now()
  const before = arrived(files)
  await run(ms)
  return (arrived(files) - before) / (performance.now() - from)
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  })
})

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('reopening a paced lane', () => {
  const network = (address: string) => ({
    en0: [{ address, family: 'IPv4', internal: false } as os.NetworkInterfaceInfo],
  })

  for (const way of ['pull', 'push'] as const) {
    it(`starts the next ${way} faster with small pieces through the first round trip`, async () => {
      const interfaces = vi.spyOn(os, 'networkInterfaces').mockReturnValue(network('192.0.2.1'))
      const relay = new Relay(30)
      const relayUrl = `wss://${way}.test`
      const first = transfer(relay, way, { relayUrl })
      await run(700)
      first.connection.client.close()
      first.connection.host.end()
      await run(1_000)

      const opening = async (url: string, peer?: string): Promise<number> => {
        const pieces: number[] = []
        const file = transfer(relay, way, {
          relayUrl: url,
          peer,
          observe(message) {
            if (message.kind === 'bytes') pieces.push(message.data.length)
          },
        })
        await run(way === 'pull' ? 85 : 115)
        if (way === 'pull') expect(Math.max(...pieces)).toBeLessThanOrEqual(8192)
        return file.connection.handed[way === 'pull' ? 'host' : 'client'].bytes
      }

      expect(await opening('wss://elsewhere.test')).toBeLessThanOrEqual(16_384)
      expect(await opening(relayUrl, 'another')).toBeLessThanOrEqual(16_384)
      const next = await opening(relayUrl)
      expect(next).toBeGreaterThan(64_000)
      if (way === 'push') interfaces.mockReturnValue(network('192.0.2.2'))
      else vi.setSystemTime(Date.now() + 600_001)
      expect(await opening(relayUrl)).toBeLessThanOrEqual(16_384)
    })
  }

  it('delivers the first megabyte sooner after a large file', async () => {
    vi.spyOn(os, 'networkInterfaces').mockReturnValue(network('192.0.2.1'))
    const relay = new Relay(30)
    const options = { relayUrl: 'https://large.test' }
    const first = connect(relay, options)
    serve(first)
    const large = pull(first, 20_000_000)
    await run(10_000)
    await large
    first.client.close()
    first.host.end()
    await run(1_000)
    const next = connect(relay, options)
    serve(next)
    const start = performance.now()
    const took = pull(next, 1_000_000).then(() => performance.now() - start)
    await run(1_000)
    expect(await took).toBeLessThan(500)
  })

  // Four answers 100 ms apart double the pace from 128 to 2048 kB/s. With the
  // last answer 95 or 96 ms later the closing pace is just under or over 4000.
  async function remember(
    way: 'pull' | 'push',
    relayUrl: string,
    peer: string,
    lastMs: number,
  ): Promise<void> {
    const pace = new RelayPace({
      route: [way === 'pull' ? 'host' : 'client', relayUrl, peer],
      ping: () => {},
    })
    const sending = Promise.all(Array.from({ length: 20 }, () => pace.acquire(PART)))
    await new Promise<void>((resolve) => setImmediate(resolve))
    for (const ms of [100, 100, 100, 100, lastMs]) {
      pace.pinged()
      await run(ms)
      pace.answered()
    }
    pace.close()
    await sending
  }

  for (const way of ['pull', 'push'] as const) {
    it(`forgets a ${way} that used another network and returned before closing`, async () => {
      const home = network('192.0.2.1')
      const interfaces = vi.spyOn(os, 'networkInterfaces').mockReturnValue(home)
      const options = { relayUrl: `wss://return-${way}.test` }
      const first = transfer(new Relay(30), way, options)
      interfaces.mockReturnValue(network('192.0.2.2'))
      await run(700)
      interfaces.mockReturnValue(home)
      first.connection.client.close()
      first.connection.host.end()

      const next = transfer(new Relay(30), way, options)
      await run(way === 'pull' ? 85 : 115)
      const sender = next.connection.handed[way === 'pull' ? 'host' : 'client']
      expect(sender.bytes).toBe(2 * streamBytesWithin(8 * 1024))
    })
  }

  it('forgets a lane closed on another network when the original network returns', async () => {
    const home = network('192.0.2.1')
    const interfaces = vi.spyOn(os, 'networkInterfaces').mockReturnValue(home)
    const options = { relayUrl: 'wss://away.test' }
    const first = transfer(new Relay(30), 'pull', options)
    await run(700)
    interfaces.mockReturnValue(network('192.0.2.2'))
    first.connection.host.end()
    interfaces.mockReturnValue(home)
    first.connection.client.close()

    const next = transfer(new Relay(30), 'pull', options)
    await run(85)
    expect(next.connection.handed.host.bytes).toBe(2 * streamBytesWithin(8 * 1024))
  })

  it('starts at 128 kB/s below 4 MB/s and reuses a pace just above it', async () => {
    vi.spyOn(os, 'networkInterfaces').mockReturnValue(network('192.0.2.1'))
    const relayUrl = 'https://threshold.test'
    await remember('pull', relayUrl, 'slow', 95)
    await remember('pull', relayUrl, 'fast', 96)
    const slow = transfer(new Relay(34), 'pull', { relayUrl, peer: 'slow' })
    const fast = transfer(new Relay(34), 'pull', { relayUrl, peer: 'fast' })
    // Skip the initial burst and count 45 ms of sending before the first answer.
    await run(40)
    const before = fast.connection.handed.host.bytes
    await run(45)
    const piece = streamBytesWithin(8 * 1024)
    expect(slow.connection.handed.host.bytes).toBe(2 * piece)
    const expected = 4_014 * 0.75 * 45
    const sent = fast.connection.handed.host.bytes - before
    expect(sent).toBeGreaterThanOrEqual(expected - piece)
    expect(sent).toBeLessThanOrEqual(expected + piece)
  })

  it('starts at 128 kB/s after closing while falling above 4 MB/s', async () => {
    vi.spyOn(os, 'networkInterfaces').mockReturnValue(network('192.0.2.1'))
    const options = { relayUrl: 'wss://falling.test', peer: 'fast' }
    const pace = new RelayPace({
      route: ['host', options.relayUrl, options.peer],
      ping: () => {},
    })
    const sending = (async () => {
      while (await pace.acquire(PART)) {
        // Keep the sender busy until the lane closes.
      }
    })()
    // Ten timely answers grow the pace. Six missing answers bring it down
    // to the recent throughput times 0.9, still well above the reuse threshold.
    for (let i = 0; i < 16; i++) {
      pace.pinged()
      await run(100)
      if (i < 10) pace.answered()
    }
    pace.close()
    await sending

    const next = transfer(new Relay(100), 'pull', options)
    await run(85)
    expect(next.connection.handed.host.bytes).toBe(2 * streamBytesWithin(8 * 1024))
  })

  for (const mbps of [5, 34]) {
    it(`leaves a tap room when twelve senders return together at ${mbps} Mbps`, async () => {
      vi.spyOn(os, 'networkInterfaces').mockReturnValue(network('192.0.2.1'))
      const people = both(12).map((way, i) => ({
        way,
        options: { relayUrl: `https://shared-${mbps}.test`, peer: `peer-${i}` },
      }))
      if (mbps === 5) {
        const alone = people.map(({ way, options }) => transfer(new Relay(mbps), way, options))
        await run(3_000)
        for (const { connection } of alone) {
          connection.host.end()
          connection.client.close()
        }
      } else {
        for (const { way, options } of people) {
          await remember(way, options.relayUrl, options.peer, 96)
        }
      }
      await run(1_000)
      const relay = new Relay(mbps)
      const files = people.map(({ way, options }) => transfer(relay, way, options))
      const waits = taps(relay)
      await run(115)
      for (const { connection } of files) {
        const { host, client } = connection.handed
        expect(host.bytes + client.bytes > 64_000).toBe(mbps === 34)
      }
      await run(11_885)
      expect(median(waits)).toBeLessThan(150)
    })
  }
})

it('queues the desktop control ack and bytes together ahead of video', async () => {
  const sent = new Map<number, { part: string | number; high: boolean }[]>()
  const { client, router } = connect(new Relay(30), {
    route: 'p2p',
    observe(message, high) {
      const frame =
        message.kind === 'bytes'
          ? { stream: message.stream, type: message.data[0]! }
          : (message.value as { stream: number; type: string })
      const list = sent.get(frame.stream) ?? []
      list.push({ part: frame.type, high })
      sent.set(frame.stream, list)
    },
  })
  const open = (pluginId: string, channel: string) => {
    router.registerPlugin(pluginId, channel, async (req) => {
      const stream = req.accept()
      await stream.write(Uint8Array.of(1))
      await stream.write(Uint8Array.of(2))
      await stream.end()
    })
    return client.openStream({ kind: 'plugin', pluginId, channel })
  }
  const opened = Promise.all([
    open(REMOTE_DESKTOP_ID, 'rd/video'),
    open(REMOTE_DESKTOP_ID, 'rd/control'),
    open('another', 'rd/control'),
    open(REMOTE_DESKTOP_ID, 'rd/audio'),
  ])
  await run(400)
  const [video, control, other, audio] = await opened
  const parts = (high: boolean) => ['lane.ack', 1, 2, 'stream.end'].map((part) => ({ part, high }))
  expect(sent.get(video.id)).toEqual(parts(false))
  expect(sent.get(other.id)).toEqual(parts(false))
  expect(sent.get(control.id)).toEqual(parts(true))
  expect(sent.get(audio.id)).toEqual(parts(false))
})

describe('files through a relay that serves all alike', () => {
  for (const mbps of [5, 30]) {
    it(`leave a tap room while twelve people send at once, at ${mbps} Mbps`, async () => {
      const relay = new Relay(mbps)
      const files = both(12).map((way) => transfer(relay, way))
      await run(10_000)
      const waits = taps(relay)
      const total = await speed(files, 20_000)
      expect(median(waits)).toBeLessThan(150)
      expect(total).toBeGreaterThan(0.8 * relay.bytesPerMs)
    })

    it(`have it all again once the others are done, at ${mbps} Mbps`, async () => {
      const relay = new Relay(mbps)
      const [mine, ...others] = both(12).map((way) => transfer(relay, way))
      await run(10_000)
      const waits = taps(relay)
      await run(5_000)
      expect(median(waits)).toBeLessThan(150)
      for (const file of others) file.stop()
      await run(6_000)
      expect(await speed([mine!], 15_000)).toBeGreaterThan(0.9 * relay.bytesPerMs)
    })

    it(`keep going on a line that wavers, at ${mbps} Mbps`, async () => {
      const relay = new Relay(mbps)
      const files = both(12).map((way, index) =>
        transfer(relay, way, { extraMs: unsteady(index + 1) }),
      )
      await run(10_000)
      const waits = taps(relay)
      for (let part = 0; part < 4; part++) {
        expect(await speed(files, 5_000)).toBeGreaterThan(0.8 * relay.bytesPerMs)
      }
      expect(median(waits)).toBeLessThan(150)
      for (const file of files.slice(1)) file.stop()
      await run(6_000)
      for (let part = 0; part < 3; part++) {
        expect(await speed([files[0]!], 5_000)).toBeGreaterThan(0.8 * relay.bytesPerMs)
      }
    })
  }

  it('leave a tap some room while twelve people get small ones one after another', async () => {
    const relay = new Relay(5)
    for (let person = 0; person < 12; person++) {
      const connection = connect(relay)
      serve(connection)
      pullAll(connection, 64 * 1024).catch(() => {})
    }
    await run(10_000)
    const waits = taps(relay)
    await run(20_000)
    expect(median(waits)).toBeLessThan(250)
  })

  it('fill a long line on which answers come late now and then', async () => {
    const relay = new Relay(30)
    const extraMs = (): number => 70 + (performance.now() % 6_000 < 4_000 ? 0 : 150)
    const file = transfer(relay, 'pull', { extraMs })
    await run(12_000)
    expect(await speed([file], 12_000)).toBeGreaterThan(0.8 * relay.bytesPerMs)
  })

  it('go on as fast as before once a relay that stood still does', async () => {
    const relay = new Relay(30)
    const file = transfer(relay, 'push')
    await run(10_000)
    relay.socket()(7_000 * relay.bytesPerMs, () => {})
    await run(8_000)
    expect(await speed([file], 2_000)).toBeGreaterThan(0.9 * relay.bytesPerMs)
  })

  it('are not worn down by others who send now and then', async () => {
    const relay = new Relay(5)
    const mine = transfer(relay, 'pull')
    const [up, down] = [line(relay), line(relay)]
    // A version that does not give way sends 1 MB, then rests for three seconds, over and over.
    const send = (): void => {
      let left = 16
      for (let part = 0; part < 16; part++) {
        up(65_535, () => {
          if (--left === 0) down(272, () => setTimeout(send, 3_000))
        })
      }
    }
    send()
    await run(20_000)
    // It has a good third of the line itself.
    for (let part = 0; part < 4; part++) {
      expect(await speed([mine], 10_000)).toBeGreaterThan(0.4 * relay.bytesPerMs)
    }
  })

  it('go on beside a version that does not give way', async () => {
    const relay = new Relay(5)
    const old = transfer(relay, 'push', { route: 'direct' })
    const files = both(2).map((way) => transfer(relay, way))
    await run(10_000)
    for (let part = 0; part < 3; part++) {
      for (const file of [...files, old]) {
        expect(await speed([file], 5_000)).toBeGreaterThan(0)
      }
    }
    old.stop()
    await run(8_000)
    expect(await speed(files, 10_000)).toBeGreaterThan(0.8 * relay.bytesPerMs)
  })
})

describe.each([
  ['a computer', 'pull'],
  ['a device', 'push'],
] as const)('%s that sends a file', (_sender, way) => {
  /** What it hands over before it hears that any of it arrived. */
  const handedAtOnce = async (options: ConnectOptions) => {
    const { connection } = transfer(new Relay(1_000), way, options)
    await run(80)
    return connection.handed[way === 'pull' ? 'host' : 'client']
  }
  const all = { bytes: WINDOW, pings: 0 }

  it.each(['community-relay', 'own-relay'] as const)('gives way on %s', async (route) => {
    const { bytes, pings } = await handedAtOnce({ route })
    expect(bytes).toBeLessThan(WINDOW / 4)
    expect(pings).toBeGreaterThan(0)
  })

  it.each([
    'main-relay',
    'official-relay',
    'rd-relay',
    'lan-direct',
    'direct',
    'ssh',
    'p2p',
  ] as const)('sends all it may at once over %s', async (route) => {
    expect(await handedAtOnce({ route })).toEqual(all)
  })

  it('sends all it may at once to a version that answers no pings', async () => {
    expect(await handedAtOnce({ protocol: 2 })).toEqual(all)
  })
})

describe('what the pace leaves alone', () => {
  it('keeps to the limit of a donated relay as well', async () => {
    const bytesPerSecond = 200 * 1024
    const relay = new Relay(30)
    const file = transfer(relay, 'push', {
      rateLimiter: new TokenBucketRateLimiter({ bytesPerSecond, now: () => performance.now() }),
    })
    await run(5_000)
    const reached = await speed([file], 10_000)
    expect(reached).toBeLessThan((1.05 * bytesPerSecond) / 1_000)
    expect(reached).toBeGreaterThan((0.9 * bytesPerSecond) / 1_000)
  })

  it('lets what someone watches or steers pass a file that waits', async () => {
    const pace = new RelayPace({ ping: () => {} })
    cleanups.push(() => pace.close())
    expect(await pace.acquire(PART, undefined, FILE)).toBeLessThan(PART)
    let gone = false
    void pace.acquire(PART, undefined, FILE).then(() => (gone = true))
    const live: LaneTarget[] = [
      { kind: 'core', service: 'computer-live' },
      { kind: 'plugin', pluginId: 'remote-desktop', channel: 'rd/control' },
      { kind: 'plugin', pluginId: 'remote-desktop', channel: 'rd/video' },
    ]
    for (const target of live) expect(await pace.acquire(PART, undefined, target)).toBe(PART)
    expect(gone).toBe(false)
    await run(200)
    expect(gone).toBe(true)
  })
})

describe('a piece that waits', () => {
  it('goes no more once its file is cancelled, and holds up no other', async () => {
    const pace = new RelayPace({ ping: () => {} })
    cleanups.push(() => pace.close())
    await pace.acquire(PART)
    const cancelled = new AbortController()
    const first = pace.acquire(PART, cancelled.signal)
    const second = pace.acquire(PART)
    cancelled.abort()
    expect(await first).toBe(0)
    await run(200)
    expect(await second).toBeGreaterThan(0)
  })

  it('fails once its connection ends', async () => {
    const { client, router } = connect(new Relay(5))
    router.registerCore('file-transfer', (request) => void request.accept())
    const opening = client.openStream(FILE)
    await run(100)
    const written = (await opening).write(new Uint8Array(PART))
    written.catch(() => {})
    await run(10)
    client.close()
    await expect(written).rejects.toMatchObject({ message: 'Data lane closed' })
  })

  it('waits until what went before the pace fell has arrived', async () => {
    const relay = new Relay(5)
    const file = transfer(relay, 'pull')
    const { host } = file.connection.handed
    const onItsWay = (): number => host.bytes - file.arrived
    await run(10_000)
    // What is on its way now takes far longer than the longest pause.
    relay.bytesPerMs /= 20
    await run(4_000)
    expect(onItsWay()).toBeGreaterThan(256 * 1024)
    const { bytes } = host
    while (host.bytes === bytes) await run(10)
    expect(onItsWay()).toBeLessThan(64 * 1024)
  })

  it('goes sooner once the pace has grown', async () => {
    let waiting = 0
    const pace: RelayPace = new RelayPace({
      ping: () => {
        waiting++
        pace.pinged()
      },
    })
    cleanups.push(() => pace.close())
    const answer = (count = waiting): void => {
      waiting -= count
      for (; count > 0; count--) pace.answered()
    }
    let pieces = 0
    const send = async (): Promise<void> => {
      while (await pace.acquire(PART)) pieces++
    }
    void send()
    await run(20)
    answer()
    // A line on which two pieces take eight seconds, and then no time.
    await run(8_000)
    answer(1)
    await run(100)
    answer()
    while (!waiting) await run(10)
    await run(20)
    answer()
    const before = pieces
    await run(700)
    expect(pieces).toBe(before + 1)
  })
})

describe('a lane that carried little while answers were late', () => {
  let slow = false
  let lane: Connection

  beforeEach(() => {
    slow = false
    lane = connect(new Relay(30), { extraMs: () => (slow ? 200 : 0) })
    serve(lane)
  })

  /** What a web socket or a slow disk does. */
  const says = (bytes: number, everyMs: number, service: 'forward' | 'file-transfer') => () =>
    lane.client.openStream({ kind: 'core', service }, { bytes, everyMs })
  const files = (bytes: number) => () => pullAll(lane, bytes)

  it.each([
    ['50 bytes every 1.1 s', says(50, 1_100, 'forward'), 1],
    ['files of 600 bytes', files(600), 1],
    ['100 bytes every 0.5 s', says(100, 500, 'forward'), 5],
    ['20 bytes every 1.5 s', says(20, 1_500, 'forward'), 5],
    ['files of 16 KiB', files(16 * 1024), 10],
    ['40 KB of a file every 7 s', says(40_000, 7_000, 'file-transfer'), 10],
  ])('sends a file at once afterwards: %s', async (_little, start, times) => {
    start().catch(() => {})
    await run(10_000)
    for (let time = 0; time < times; time++) {
      slow = true
      await run(5_000)
      slow = false
      await run(3_000)
    }
    let whole = false
    void pull(lane, 1_000_000).then(() => (whole = true))
    await run(1_000)
    expect(whole).toBe(true)
  })

  it('sends one that began meanwhile soon afterwards', async () => {
    void says(50, 1_100, 'forward')()
    await run(10_000)
    slow = true
    await run(3_000)
    let whole = false
    void pull(lane, 1_000_000).then(() => (whole = true))
    await run(1_500)
    slow = false
    await run(5_000)
    expect(whole).toBe(true)
  })
})
