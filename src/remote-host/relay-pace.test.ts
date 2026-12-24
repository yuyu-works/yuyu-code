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
import {
  DATA_LANE_FEATURE,
  DEFAULT_STREAM_WINDOW_BYTES,
  type LaneTarget,
} from '@shared/remote/data-lane'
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
/** What a sender writes at a time, and what a window has widened to on a long line. */
const PART = STREAM_READ_BYTES
const WINDOW = 1024 * 1024
/** What a lane lets go before any answer. */
const OPENING = 128 * 1024
const FILE: LaneTarget = { kind: 'core', service: 'file-transfer' }

type Pass = (bytes: number, arrive: () => void) => void

let relays = 0

/** One speed for all, first come, first served; of each socket one message at a time waits for it. */
class Relay {
  readonly url = `wss://relay-${++relays}.test`
  bytesPerMs: number
  private freeAt = -Infinity

  constructor(mbps: number) {
    this.bytesPerMs = (mbps * 1e6) / 8 / 1000 / 1.05
  }

  socket(): Pass {
    const queue: { bytes: number; arrive: () => void }[] = []
    let busy = false
    const next = (): void => {
      for (;;) {
        const message = queue.shift()
        busy = message !== undefined
        if (!message) return
        const now = performance.now()
        this.freeAt = Math.max(this.freeAt, now - 250) + message.bytes / this.bytesPerMs
        const passes = (): void => {
          message.arrive()
          next()
        }
        const waitMs = Math.ceil(this.freeAt - now)
        if (waitMs > 0) return void setTimeout(passes, waitMs)
        message.arrive()
      }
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

interface ConnectOptions {
  route?: DataLaneRouteKind
  /** Whose device and computer these are. */
  person?: string
  /** False if the computer cannot tell which relay it is. */
  known?: boolean
  /** What may be on its way before the first of it is read. */
  window?: number
  /** The protocol of both ends. */
  protocol?: number
  extraMs?: () => number
  rateLimiter?: StreamRateLimiter
}

interface Connection {
  host: HostDataLane
  client: ClientDataLane
  router: DataLaneRouter
  window: number
  /** What each end handed over to be sent. */
  handed: Record<'host' | 'client', { bytes: number; pings: number; pieces: number[] }>
}

const cleanups: (() => void)[] = []

function connect(relay: Relay, options: ConnectOptions = {}): Connection {
  const route = options.route ?? 'community-relay'
  const relayed = route.endsWith('-relay')
  const protocol = options.protocol ?? PROTOCOL_VERSION
  const up = line(relay, options.extraMs)
  const down = line(relay, options.extraMs)
  const router = new DataLaneRouter()
  const person = options.person ?? 'somebody'
  const handed: Connection['handed'] = {
    host: { bytes: 0, pings: 0, pieces: [] },
    client: { bytes: 0, pings: 0, pieces: [] },
  }
  const isPing = (value: unknown): boolean => (value as { type?: unknown }).type === 'ping'
  let onJson: (value: unknown) => void = () => {}
  let onBytes: (stream: number, data: Uint8Array) => void = () => {}
  const steady = { quietMs: 600_000, answerMs: 60_000 }
  const idle = { buffered: () => 0, drained: () => Promise.resolve(), close: () => {} }

  const host = new HostDataLane({
    device: {
      id: `device-of-${person}`,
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
    relay: relayed && options.known !== false ? relay.url : null,
    acceptVia: route,
    version: protocol,
    channel: {
      send: async (message: ChannelMessage) => {
        if (message.kind === 'bytes') {
          const data = message.data.slice()
          handed.host.bytes += data.length
          handed.host.pieces.push(data.length)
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
    hostId: `host-of-${person}`,
    channel: {
      ...idle,
      handshakeHash: new Uint8Array(32),
      handshakeMs: 0,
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
        handed.client.pieces.push(data.length)
        up(frame(data.length + 7), () => host.receive({ kind: 'bytes', stream, data }))
      },
    } satisfies DeviceChannel,
    via: relayed ? { relay: relay.url } : { address: { host: '127.0.0.1', port: 47821 } },
    routeKind: route,
    welcome: {
      type: 'welcome',
      protocol,
      host: { name: 'BuildBox', platform: 'linux', version: '1.0.0-test' },
      features: [DATA_LANE_FEATURE],
      role: 'owner',
      device: { id: `device-of-${person}`, name: 'Laptop' },
      terminal: false,
      addresses: [],
    },
    rateLimited: options.rateLimiter !== undefined,
    rateLimiter: options.rateLimiter ?? null,
    log: () => {},
    keepalive: steady,
    onEnded: () => {},
  })
  const connection = { host, client, router, window: options.window ?? WINDOW, handed }
  cleanups.push(() => end(connection))
  return connection
}

function end({ host, client }: Connection): void {
  client.close()
  host.end()
}

interface Transfer {
  arrived: number
  connection: Connection
  stop(): void
}

type Writes = { write(data: Uint8Array): Promise<void> }

/** Each part goes once the last one has. */
async function writeAll(stream: Writes, bytes: number): Promise<void> {
  for (let left = bytes; left > 0; left -= PART) {
    await stream.write(new Uint8Array(Math.min(left, PART)))
  }
}

/** A file without end from the host, or to it. */
function transfer(relay: Relay, way: 'pull' | 'push', options: ConnectOptions = {}): Transfer {
  const connection = connect(relay, options)
  const { client, router, window: initWindow } = connection
  let stopped = false
  const file: Transfer = { arrived: 0, connection, stop: () => (stopped = true) }
  const write = async (stream: Writes): Promise<void> => {
    while (!stopped) await writeAll(stream, PART)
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
    const stream = request.accept({ initWindow })
    if (way === 'pull') void write(stream).catch(() => {})
    else read(stream)
  })
  void client
    .openStream(FILE, undefined, { initWindow })
    .then((stream) => (way === 'pull' ? read(stream) : write(stream)))
    .catch(() => {})
  return file
}

/**
 * A host that sends files of the size it is asked for, or says so many bytes every so often, and
 * takes those it gets.
 */
function serve({ router, window: initWindow }: Connection): void {
  const answer = (request: MuxIncomingRequest): void => {
    const { bytes, everyMs } = (request.meta ?? {}) as { bytes?: number; everyMs?: number }
    const stream = request.accept({ initWindow })
    if (bytes === undefined) {
      stream.onData((chunk) => stream.consume(chunk.length))
      return void stream.onEnd(() => void stream.end().catch(() => {}))
    }
    const write = (): Promise<void> => writeAll(stream, bytes).catch(() => {})
    if (everyMs === undefined) return void write().then(() => stream.end().catch(() => {}))
    const again = setInterval(() => void write(), everyMs)
    cleanups.push(() => clearInterval(again))
  }
  router.registerCore('file-transfer', answer)
  router.registerCore('forward', answer)
}

/** Settles once a file of `bytes` has arrived from that host. */
async function pull({ client, window }: Connection, bytes: number): Promise<void> {
  const stream = await client.openStream(FILE, { bytes }, { initWindow: window })
  stream.onData((chunk) => stream.consume(chunk.length))
  await new Promise<void>((resolve) => stream.onEnd(resolve))
  await stream.end()
}

/** Settles once a file of `bytes` has arrived at that host, and it said so. */
async function push({ client, window }: Connection, bytes: number): Promise<void> {
  const stream = await client.openStream(FILE, undefined, { initWindow: window })
  const whole = new Promise<void>((resolve) => stream.onEnd(resolve))
  await writeAll(stream, bytes)
  await stream.end()
  await whole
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

interface Hand {
  pace: RelayPace
  ping(): void
  /** Answers all that wait, or the `count` oldest. */
  answer(count?: number): void
  /** After how long each ping from now on is answered, unless a test does it. */
  tripMs?: number
}

/** A pace whose pings are answered when a test says so. */
function byHand(): Hand {
  let waiting = 0
  const hand: Hand = {
    pace: new RelayPace({ ping: () => hand.ping() }),
    ping: () => {
      waiting++
      hand.pace.pinged()
      if (hand.tripMs !== undefined) setTimeout(() => hand.answer(1), hand.tripMs)
    },
    answer: (count = waiting) => {
      waiting -= count
      for (; count > 0; count--) hand.pace.answered()
    },
  }
  cleanups.push(() => hand.pace.close())
  return hand
}

/** As many pieces of a file as it takes to send `bytes`. */
async function send(pace: RelayPace, bytes: number): Promise<void> {
  let piece = 1
  for (let sent = 0; sent < bytes && piece > 0; sent += piece) {
    piece = await pace.acquire(PART, undefined, FILE)
  }
}

/** One that heard back after 20 ms. */
async function started(): Promise<Hand> {
  const hand = byHand()
  await send(hand.pace, OPENING / 4)
  await run(20)
  hand.answer()
  return hand
}

/** One that then found its pace: 90% of `bytes` in the `ms` after the first late answer. */
async function paced(bytes: number, ms: number): Promise<Hand> {
  const hand = await started()
  hand.ping()
  await send(hand.pace, bytes)
  hand.ping()
  await send(hand.pace, 110_000 - bytes)
  for (const waitMs of [400, ms]) {
    await run(waitMs)
    hand.answer(1)
  }
  hand.answer()
  // Until those answers are forgotten.
  await run(9_000)
  hand.ping()
  await run(20)
  hand.answer()
  return hand
}

/** Sends all the time, until a test says stop. */
function busy({ pace }: Hand): { pieces(): number; stop(): void } {
  const stopped = new AbortController()
  let pieces = 0
  void (async () => {
    while (await pace.acquire(PART, stopped.signal)) pieces++
  })()
  return { pieces: () => pieces, stop: () => stopped.abort() }
}

/** One that sent all the time and fell, since for a second nobody answered. */
async function fallen(): Promise<{ goesOn(ms: number): Promise<boolean> }> {
  const hand = await paced(20_000, 300)
  const { pieces } = busy(hand)
  hand.tripMs = 20
  await run(2_000)
  hand.tripMs = undefined
  await run(1_000)
  hand.answer()
  return {
    goesOn: async (ms) => {
      const before = pieces()
      await run(ms)
      return pieces() > before
    },
  }
}

const mean = (values: number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length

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

const MB = 1_000_000
const ends = [
  ['a computer', 'pull'],
  ['a device', 'push'],
] as const

const file =
  (bytes: number, way: 'pull' | 'push' = 'pull') =>
  (lane: Connection): Promise<void> =>
    way === 'pull' ? pull(lane, bytes) : push(lane, bytes)

/** Thirty files of 40 KB, six at a time. */
async function page(lane: Connection): Promise<void> {
  let left = 30
  const next = async (): Promise<void> => {
    while (left-- > 0) await pull(lane, 40_000)
  }
  await Promise.all(Array.from({ length: 6 }, next))
}

/** How long `use` takes on a lane of its own, which then ends, and in what pieces it goes. */
async function onLane(
  relay: Relay,
  use: (lane: Connection) => Promise<unknown>,
  options?: ConnectOptions,
): Promise<{ ms: number; pieces: number[] }> {
  const lane = connect(relay, options)
  serve(lane)
  await run(1_000)
  const ms = await took(use(lane))
  end(lane)
  await run(1_000)
  const { host, client } = lane.handed
  return { ms, pieces: [...host.pieces, ...client.pieces] }
}

/** Fires the timers of the next `ms` one by one, each with all that follows from it. */
async function run(ms: number): Promise<void> {
  const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
  let over = false
  setTimeout(() => (over = true), ms)
  await settled()
  while (!over) {
    vi.advanceTimersToNextTimer()
    await settled()
  }
}

/** How long that takes. */
async function took(done: Promise<unknown>): Promise<number> {
  const from = performance.now()
  let over = false
  void done.then(() => (over = true))
  while (!over) await run(1)
  return performance.now() - from
}

/** Whether that is over `ms` later. */
async function within(ms: number, done: Promise<unknown>): Promise<boolean> {
  let over = false
  void done.then(() => (over = true))
  await run(ms)
  return over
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
  vi.useRealTimers()
  vi.restoreAllMocks()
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

  it('leave a tap room while twelve people get small ones all the time', async () => {
    const relay = new Relay(5)
    for (let person = 0; person < 12; person++) {
      const connection = connect(relay)
      serve(connection)
      pullAll(connection, 64 * 1024).catch(() => {})
    }
    await run(10_000)
    const waits = taps(relay)
    await run(20_000)
    expect(median(waits)).toBeLessThan(150)
  })

  // Without a pace it is 0.89 and 0.59 of the line.
  it.each([
    [WINDOW, 0.72],
    [DEFAULT_STREAM_WINDOW_BYTES, 0.51],
  ])('fill a long line where answers are late now and then, by %s bytes', async (window, least) => {
    const shares: number[] = []
    for (const phase of [0, 1_500, 3_000, 4_500]) {
      const relay = new Relay(30)
      const from = performance.now() - phase
      const extraMs = (): number => 70 + ((performance.now() - from) % 6_000 < 4_000 ? 0 : 150)
      for (const way of ['pull', 'push'] as const) {
        const file = transfer(relay, way, { extraMs, window })
        await run(12_000)
        shares.push((await speed([file], 12_000)) / relay.bytesPerMs)
        end(file.connection)
      }
    }
    expect(mean(shares)).toBeGreaterThan(least)
  })

  it.each([
    [5, DEFAULT_STREAM_WINDOW_BYTES],
    [30, WINDOW],
  ])('go on as before once a relay that stood still does, at %s Mbps', async (mbps, window) => {
    const relay = new Relay(mbps)
    const file = transfer(relay, 'push', { window })
    for (let moment = 0; moment < 4; moment++) {
      await run(10_000 + 300 * moment)
      relay.socket()(7_000 * relay.bytesPerMs, () => {})
      await run(8_000)
      expect(await speed([file], 2_000)).toBeGreaterThan(0.8 * relay.bytesPerMs)
    }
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

  it.each([
    [5, 0.95],
    [10, 0.75],
  ])('leave one who joins its half, at %s Mbps', async (mbps, least) => {
    const shares: number[] = []
    for (const way of both(16)) {
      const relay = new Relay(mbps)
      const first = transfer(relay, 'pull')
      await run(8_000 + 617 * shares.length)
      const second = transfer(relay, way)
      await run(5_000)
      shares.push((await speed([second], 10_000)) / (relay.bytesPerMs / 2))
      end(first.connection)
      end(second.connection)
    }
    expect(mean(shares)).toBeGreaterThan(least)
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

describe.each(ends)('%s that sends a file', (_sender, way) => {
  /** What it hands over before it hears that any of it arrived. */
  const handedAtOnce = async (options: ConnectOptions) => {
    const { connection } = transfer(new Relay(1_000), way, options)
    await run(80)
    return connection.handed[way === 'pull' ? 'host' : 'client']
  }
  const all = expect.objectContaining({ bytes: WINDOW, pings: 0 }) as unknown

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

  it('keeps what someone watches to that limit too', async () => {
    const limiter = { acquire: () => Promise.resolve(500) }
    const pace = new RelayPace({ ping: () => {}, limiter })
    const live: LaneTarget = { kind: 'core', service: 'computer-live' }
    expect(await pace.acquire(PART, undefined, live)).toBe(500)
  })

  it('lets what someone watches or steers pass a file that waits', async () => {
    const { pace, answer } = byHand()
    await send(pace, OPENING)
    const next = pace.acquire(PART, undefined, FILE)
    const live: LaneTarget[] = [
      { kind: 'core', service: 'computer-live' },
      { kind: 'plugin', pluginId: 'remote-desktop', channel: 'rd/control' },
      { kind: 'plugin', pluginId: 'remote-desktop', channel: 'rd/video' },
    ]
    for (const target of live) expect(await pace.acquire(PART, undefined, target)).toBe(PART)
    expect(await within(200, next)).toBe(false)
    answer()
    expect(await within(1, next)).toBe(true)
  })
})

describe('a piece', () => {
  it('fills its frame, or else a smaller one', async () => {
    const { pace } = byHand()
    const pieces: number[] = []
    for (let left = 7_000; left > 0; left -= pieces.at(-1)!) pieces.push(await pace.acquire(left))
    expect(pieces).toEqual([streamBytesWithin(4_096), streamBytesWithin(2_048), 870])
  })

  it('takes about 40 ms at the pace, one with another', async () => {
    const relay = new Relay(5)
    const { host } = transfer(relay, 'pull').connection.handed
    await run(10_000)
    const before = host.pieces.length
    await run(10_000)
    const ms = mean(host.pieces.slice(before)) / relay.bytesPerMs
    expect(ms).toBeGreaterThan(35)
    expect(ms).toBeLessThan(46)
  })
})

describe('a piece that waits', () => {
  it('goes no more once its file is cancelled, and holds up no other', async () => {
    const { pace, answer } = byHand()
    await send(pace, OPENING)
    const cancelled = new AbortController()
    const first = pace.acquire(PART, cancelled.signal)
    const second = pace.acquire(PART)
    cancelled.abort()
    expect(await first).toBe(0)
    answer()
    expect(await second).toBeGreaterThan(0)
  })

  it('fails once its connection ends', async () => {
    const { client, router } = connect(new Relay(5))
    const initWindow = WINDOW
    router.registerCore('file-transfer', (request) => void request.accept({ initWindow }))
    const opening = client.openStream(FILE, undefined, { initWindow })
    await run(100)
    const written = writeAll(await opening, 2 * OPENING)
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
    expect(onItsWay()).toBeLessThan(128 * 1024)
  })

  it('goes sooner once the pace has grown', async () => {
    const { pace, answer } = await paced(12_000, 1_400)
    let ms = 0
    for (let time = 0; time < 2; time++) {
      await run(5_000)
      // The second one waits, at last for 194 ms by the pace that was.
      const two = send(pace, 3_000)
      await run(20)
      answer()
      ms = await took(two)
    }
    expect(ms).toBeGreaterThan(125)
    expect(ms).toBeLessThan(150)
  })

  it('goes no sooner after answers for which none waited', async () => {
    const { pace, answer } = await paced(12_000, 1_400)
    for (let time = 0; time < 3; time++) {
      await run(1_100)
      await pace.acquire(PART)
      await run(20)
      answer()
    }
    // One 209 ms later, and another 259 ms after that.
    const ms = await took(send(pace, 3_000))
    expect(ms).toBeGreaterThan(450)
    expect(ms).toBeLessThan(485)
  })

  it('goes no later for one late answer now and another later', async () => {
    const { pace, ping, answer } = await paced(12_000, 400)
    for (const ms of [400, 20, 400]) {
      ping()
      await run(ms)
      answer()
    }
    // Five of them, each 74 ms after the one before.
    const ms = await took(send(pace, 10_000))
    expect(ms).toBeGreaterThan(240)
    expect(ms).toBeLessThan(300)
  })

  it('goes on once what was on its way when the pace fell has had its time', async () => {
    const { goesOn } = await fallen()
    expect(await goesOn(300)).toBe(true)
  })
})

describe('a pace', () => {
  it('falls again only once answers have been late for a while again', async () => {
    const { goesOn } = await fallen()
    await run(700)
    // If it fell, nothing goes until all of those are answered.
    expect(await goesOn(100)).toBe(true)
  })

  it('falls while each answer comes a little later than the one before', async () => {
    const hand = await paced(12_000, 400)
    await run(100)
    for (let count = 1; count <= 7; count++) {
      hand.tripMs = 20 + 40 * count
      hand.ping()
      await run(100)
    }
    await run(201)
    // Nothing had been sent, so that leaves none, and it begins as at first.
    expect(await within(5, send(hand.pace, PART))).toBe(true)
    expect(await within(5, send(hand.pace, 2 * OPENING))).toBe(false)
  })

  it('does not fall to what got through while the relay stood still', async () => {
    const hand = await paced(20_000, 300)
    const { stop } = busy(hand)
    hand.tripMs = 20
    await run(2_000)
    hand.tripMs = 2_500
    await run(480)
    stop()
    await run(3_000)
    expect(await within(5, send(hand.pace, PART))).toBe(true)
  })

  it('falls to what gets through with breaks, if that is much', async () => {
    const hand = await paced(20_000, 300)
    for (const tripMs of [20, 20, 20, 20, 450, 450, 450, 450]) {
      hand.tripMs = tripMs
      await took(send(hand.pace, 45_000))
      await run(100)
    }
    expect(await within(5, send(hand.pace, PART))).toBe(false)
  })

  it('falls to what got through of late, not before the relay became slower', async () => {
    const queued: number[] = []
    for (const way of both(4)) {
      const relay = new Relay(5)
      const file = transfer(relay, way)
      const { host, client } = file.connection.handed
      await run(5_000 + 137 * queued.length)
      relay.bytesPerMs /= 5
      await run(8_000)
      let most = 0
      for (let time = 0; time < 20; time++) {
        await run(100)
        most = Math.max(most, (way === 'pull' ? host : client).bytes - file.arrived)
      }
      queued.push(most / relay.bytesPerMs)
      end(file.connection)
    }
    expect(mean(queued)).toBeLessThan(2_200)
  })

  it.each([
    ['there is none', started],
    ['answers are late', () => paced(20_000, 300)],
  ])('is asked about more often while %s', async (_when, start) => {
    const hand = await start()
    hand.ping()
    await run(400)
    hand.answer()
    const pinged = vi.spyOn(hand.pace, 'pinged')
    await run(60)
    await took(send(hand.pace, 13_000))
    expect(pinged).toHaveBeenCalled()
  })
})

describe.each([
  ['', false],
  [' after a lot', true],
])('a lane that carried little%s while answers were late', (_, lot) => {
  let slow = false
  let lane: Connection

  beforeEach(async () => {
    slow = false
    lane = connect(new Relay(30), { extraMs: () => (slow ? 200 : 0) })
    serve(lane)
    if (lot) await took(Promise.all([pull(lane, 5 * MB), pull(lane, 5 * MB)]))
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
    ['3 KB every 0.1 s', says(3_000, 100, 'forward'), 1],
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
    expect(await within(1_000, pull(lane, MB))).toBe(true)
  })

  it('sends one that began meanwhile soon afterwards', async () => {
    void says(50, 1_100, 'forward')()
    await run(10_000)
    slow = true
    await run(3_000)
    const file = pull(lane, MB)
    await run(1_500)
    slow = false
    expect(await within(5_000, file)).toBe(true)
  })

  it('begins with small pieces again', async () => {
    void says(50, 1_100, 'forward')()
    await run(10_000)
    slow = true
    await run(5_000)
    slow = false
    await run(3_000)
    const { pieces } = lane.handed.host
    const before = pieces.length
    await took(pull(lane, MB))
    expect(mean(pieces.slice(before, before + 10))).toBeLessThan(30 * 1024)
  })
})

describe('a lane that starts', () => {
  it.each([
    ['a file', 60, file(MB)],
    ['a file', 60, file(MB, 'push')],
    ['a file', 200, file(MB)],
    ['a page', 60, page],
    ['a page', 200, page],
  ])('is two round trips behind one without a pace: %s, %s ms away', async (_what, trip, use) => {
    const relay = new Relay(30)
    const extraMs = (): number => (trip - 4 * HOP_MS) / 2
    const options = { extraMs, window: DEFAULT_STREAM_WINDOW_BYTES }
    const unpaced = await onLane(relay, use, { ...options, route: 'main-relay' })
    expect((await onLane(relay, use, options)).ms).toBeLessThan(unpaced.ms + 2.5 * trip)
  })

  it.each([
    [5, 0],
    [5, 5],
    [30, 0],
    [30, 5],
  ])('leaves a tap room beside eleven more, at %s Mbps after %s MB', async (mbps, before) => {
    const relay = new Relay(mbps)
    const people = both(12).map((way, index) => {
      return { way, options: { person: `person-${index}`, window: DEFAULT_STREAM_WINDOW_BYTES } }
    })
    for (const { way, options } of before ? people : []) {
      await onLane(relay, file(before * MB, way), options)
    }
    const waits = taps(relay)
    const files = people.map(({ way, options }) => transfer(relay, way, options))
    for (let part = 0; part < 3; part++) {
      const total = await speed(files, 4_000)
      expect(median(waits)).toBeLessThan(170)
      expect(Math.max(...waits.splice(0))).toBeLessThan(300)
      expect(total).toBeGreaterThan(0.85 * relay.bytesPerMs)
    }
  })
})

describe('a lane without a pace', () => {
  it('goes on once all has arrived, however late', async () => {
    const { pace, answer } = await started()
    await send(pace, OPENING)
    for (let late = 0; late < 10; late++) {
      await run(400)
      answer()
      expect(await within(5, send(pace, PART))).toBe(true)
    }
  })

  it('finds one by what arrives in a while', async () => {
    const { pace, ping, answer } = await started()
    ping()
    await send(pace, OPENING)
    for (const ms of [400, 10, 390]) {
      await run(ms)
      answer(1)
    }
    answer()
    // That was 40 KB in 400 ms.
    const next = pace.acquire(PART)
    expect(await within(2_500, next)).toBe(true)
    expect(await next).toBeLessThan(8 * 1024)
  })

  it('finds none while little is on its way', async () => {
    const { pace, ping, answer } = await started()
    ping()
    await send(pace, 60_000)
    for (const ms of [400, 400]) {
      await run(ms)
      answer(1)
    }
    answer()
    expect(await within(5, send(pace, PART))).toBe(true)
  })

  it('finds none where the relay stands still', async () => {
    const { pace, ping, answer } = await started()
    ping()
    ping()
    await send(pace, OPENING)
    for (const ms of [400, 400, 1_200]) {
      await run(ms)
      answer(1)
    }
    answer()
    expect(await within(5, send(pace, PART))).toBe(true)
  })

  it('finds none by what went since, which may be all there was to send', async () => {
    const { pace, ping, answer } = await started()
    ping()
    await send(pace, 100_000)
    await run(400)
    answer(1)
    await run(50)
    await send(pace, 4_000)
    await run(50)
    answer(4)
    await run(400)
    answer()
    expect(await within(5, send(pace, PART))).toBe(true)
  })

  it('finds none once an answer came in time again', async () => {
    const { pace, ping, answer } = await started()
    for (const bytes of [20_000, 20_000, OPENING / 2]) {
      ping()
      await send(pace, bytes)
      await run(60)
    }
    for (const ms of [220, 5, 315]) {
      await run(ms)
      answer(1)
    }
    answer()
    expect(await within(5, send(pace, PART))).toBe(true)
  })
})

describe('a lane that follows another on its way', () => {
  describe('is as quick as one without a pace', () => {
    const compare = async (
      relay: Relay,
      use: (lane: Connection) => Promise<void>,
      extraMs = (): number => 0,
      befores = [use],
    ): Promise<void> => {
      const options = { extraMs, window: DEFAULT_STREAM_WINDOW_BYTES }
      const unpaced = await onLane(relay, use, { ...options, route: 'main-relay' })
      for (const before of befores) {
        await onLane(relay, before, options)
        expect((await onLane(relay, use, options)).ms).toBeLessThan(1.15 * unpaced.ms)
      }
    }

    it.each(ends)('with a file: %s sends', async (_sender, way) => {
      const befores = [file(MB, way), file(5 * MB, way)]
      for (const mbps of [5, 30]) await compare(new Relay(mbps), file(MB, way), undefined, befores)
    })

    it('with a small file', async () => {
      await compare(new Relay(30), file(40_000))
    })

    it('with a page far away', async () => {
      await compare(new Relay(30), page, () => 70)
    })
  })

  it.each([
    [5, 200_000],
    [10, 5 * MB],
    [30, 10 * MB],
  ])('waits for an answer soon, at %s Mbps after %s bytes', async (mbps, bytes) => {
    const relay = new Relay(mbps)
    await onLane(relay, (lane) => Promise.all([pull(lane, bytes / 2), pull(lane, bytes / 2)]))
    const { connection } = transfer(relay, 'pull')
    await run(80)
    const ms = connection.handed.host.bytes / relay.bytesPerMs
    expect(ms).toBeGreaterThan(200)
    expect(ms).toBeLessThan(400)
  })

  it.each([5, 30, 100])('begins with pieces for a dozen like it, at %s Mbps', async (mbps) => {
    const relay = new Relay(mbps)
    await onLane(relay, file(20 * MB))
    // Too little to tell how fast the line is.
    await onLane(relay, async (lane) => {
      for (let part = 0; part < 3; part++) await pull(lane, 40_000)
    })
    const { pieces } = await onLane(relay, file(MB))
    const ms = (12 * mean(pieces.slice(0, 20))) / relay.bytesPerMs
    expect(ms).toBeGreaterThan(50)
    expect(ms).toBeLessThan(100)
  })

  it('begins with small ones while nothing tells how fast the line is', async () => {
    const relay = new Relay(30)
    await onLane(relay, file(100_000))
    const { pieces } = await onLane(relay, file(MB))
    expect(Math.max(...pieces.slice(0, 20))).toBe(streamBytesWithin(4_096))
  })

  it.each([
    [5, 1, 0.5],
    [30, 3, 0.8],
  ])('gets its share, at %s Mbps beside %s who sent before', async (mbps, others, least) => {
    const window = DEFAULT_STREAM_WINDOW_BYTES
    const shares: number[] = []
    for (let moment = 0; moment < 5; moment++) {
      const relay = new Relay(mbps)
      await onLane(relay, file(5 * MB), { window })
      const files = both(others).map((way, index) =>
        transfer(relay, way, { person: `person-${index}`, window }),
      )
      await run(10_000 + 300 * moment)
      files.push(transfer(relay, 'pull', { window }))
      const mine = await speed(files.slice(-1), 15_000)
      shares.push((mine / relay.bytesPerMs) * files.length)
      for (const { connection } of files) end(connection)
    }
    expect(mean(shares)).toBeGreaterThan(least)
  })

  it('goes by what gets through once the relay is slower than it was', async () => {
    const relay = new Relay(100)
    await onLane(relay, file(5 * MB))
    relay.bytesPerMs /= 20
    const mine = transfer(relay, 'pull')
    await run(3_500)
    expect(mine.connection.handed.host.bytes - mine.arrived).toBeLessThan(WINDOW / 8)
  })

  it('is no slower after a crowd than on a relay not used before', async () => {
    const first = await onLane(new Relay(5), file(MB))
    const relay = new Relay(5)
    const files = both(12).map((way, index) =>
      transfer(relay, way, index ? { person: `person-${index}` } : {}),
    )
    await run(10_000)
    for (const { connection } of files) end(connection)
    await run(5_000)
    expect((await onLane(relay, file(MB))).ms).toBeLessThan(1.05 * first.ms)
  })

  describe.each(ends)('goes by it: %s sends', (_sender, way) => {
    const network = (
      ...some: { address: string; internal?: boolean; scopeid?: number }[]
    ): void => {
      const en0 = some.map((one) => ({ internal: false, ...one }) as os.NetworkInterfaceInfo)
      vi.spyOn(os, 'networkInterfaces').mockReturnValue({ en0 })
    }
    const before = file(5 * MB, way)
    let relay: Relay

    /** What the next lane hands over before it hears that any of it arrived. */
    const atOnce = async (on = relay, options?: ConnectOptions): Promise<number> => {
      const { connection } = transfer(on, way, options)
      await run(80)
      end(connection)
      return connection.handed[way === 'pull' ? 'host' : 'client'].bytes
    }

    beforeEach(async () => {
      network({ address: '192.168.1.5' })
      relay = new Relay(30)
      await onLane(relay, before)
    })

    it('for ten minutes', async () => {
      await run(9 * 60_000)
      expect(await atOnce()).toBeGreaterThan(WINDOW / 2)
      await run(11 * 60_000)
      expect(await atOnce()).toBeLessThan(WINDOW / 4)
    })

    it('for ten minutes since one that sent something', async () => {
      await run(9 * 60_000)
      await onLane(relay, async () => {})
      await run(2 * 60_000)
      expect(await atOnce()).toBeLessThan(WINDOW / 4)
    })

    it('only on the same relay', async () => {
      expect(await atOnce(new Relay(30))).toBeLessThan(WINDOW / 4)
    })

    it('only with the same other end', async () => {
      expect(await atOnce(relay, { person: 'somebody-else' })).toBeLessThan(WINDOW / 4)
    })

    it('only on the same network', async () => {
      const loopback = { address: '127.0.0.1', internal: true }
      network(loopback, { address: '192.168.1.5' }, { address: 'fe80::1', scopeid: 4 })
      expect(await atOnce()).toBeGreaterThan(WINDOW / 2)
      network({ address: '10.0.0.5' })
      expect(await atOnce()).toBeLessThan(WINDOW / 4)
    })

    it('only if it can tell the network', async () => {
      vi.spyOn(os, 'networkInterfaces').mockImplementation(() => {
        throw new Error('uv_interface_addresses returned Unknown system error 13')
      })
      await onLane(relay, before)
      expect(await atOnce()).toBeLessThan(WINDOW / 4)
    })
  })

  it('goes by none if the computer cannot tell the relay', async () => {
    const relay = new Relay(30)
    const { ms } = await onLane(relay, file(MB), { known: false })
    await onLane(relay, file(5 * MB), { known: false })
    expect((await onLane(relay, file(MB), { known: false })).ms).toBe(ms)
  })
})
