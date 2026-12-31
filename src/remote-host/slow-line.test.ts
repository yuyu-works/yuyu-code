// A connection that is slow but works while it carries what takes longer than either side waits for
// a sign of life: it stays, with the desktop's client and the browser's, and carries it once. Each
// has another path, which neither tries: pings that wait behind something long tell nothing.

import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi, type TestContext } from 'vitest'
import type { PortChannel } from '@shared/port-channel'
import {
  BEAT_MS,
  DEVICE_KEEPALIVE,
  DEVICE_RELAY_KEEPALIVE,
  HOST_KEEPALIVE,
  type KeepaliveTimings,
} from '@shared/remote/keepalive'
import { hello, HostLink, type LinkRoute } from '@shared/remote/link'
import { generateKeyPair, type KeyPair } from '@shared/remote/noise'
import type { Transport } from '@shared/remote/transport'
import { ActivityLog } from './activity'
import { HostClient } from './client'
import { DeviceStore } from './devices'
import { HostStore } from './hosts'
import { PairingCodes } from './pairing'
import { RemoteServer, type AcceptVia } from './server'
import { clearUploads } from './uploads'
import { memoryPorts, memoryTransports } from './testing/memory'
import { shaped } from './testing/shaped'

/** The tests play a line of 20 KiB/s, and how long each side waits on it, this much faster. */
const FASTER = 10
const SLOW = { bytesPerSec: 20 * 1024 * FASTER }
/** A line on which a single frame takes longer than a device waits for an answer. */
const SLOWER = { bytesPerSec: 12 * 1024 * FASTER }
const faster = (timings: KeepaliveTimings): KeepaliveTimings => ({
  quietMs: timings.quietMs / FASTER,
  answerMs: timings.answerMs / FASTER,
  ...(timings.waitingQuietMs ? { waitingQuietMs: timings.waitingQuietMs / FASTER } : {}),
  ...(timings.waitingAnswerMs ? { waitingAnswerMs: timings.waitingAnswerMs / FASTER } : {}),
  beatMs: BEAT_MS / FASTER,
  ...(timings.steady ? { steady: true } : {}),
})

/** On its way for 25 s, longer than either side waits. */
const LONG = 512 * 1024

const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')
const digest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
/** Text that compression brings back to LONG. */
const longText = (): string => base64(randomBytes(LONG))
const log = (): void => {}

interface Client {
  start(): Promise<void>
  stop(): Promise<void> | void
  request(method: string, params: unknown): Promise<unknown>
  /** The agent host's events, as they came. */
  events: unknown[]
}

interface ClientOptions {
  /** The test's own, as others run beside it. */
  expect: TestContext['expect']
  dir: string
  key: KeyPair
  hostKey: Uint8Array
  connect: () => Promise<Transport>
}

async function desktop(options: ClientOptions): Promise<Client> {
  const { expect, dir, key, hostKey, connect } = options
  const hosts = await HostStore.load(path.join(dir, 'client'), log)
  const address = { host: '192.168.1.8', port: 47821 }
  const { id: hostId } = (await hosts.add({
    publicKey: base64(hostKey),
    name: 'Studio',
    platform: 'darwin',
    version: '1.0.0-test',
    addresses: [address],
    deviceName: 'Laptop',
  }))!
  const [port, main] = memoryPorts()
  const events: unknown[] = []
  const answers = new Map<unknown, (message: Record<string, unknown>) => void>()
  main.onMessage((data) => {
    const message = data as Record<string, unknown>
    if (message.type === 'event') events.push(message.event)
    // Only these two answer a request, as in main: `progress` says that its answer still comes.
    else if (message.type === 'response' || message.type === 'error') {
      answers.get(message.id)?.(message)
    }
  })
  const client = new HostClient({
    key,
    hosts,
    client: { kind: 'desktop', version: '1.0.0-test', platform: 'macOS' },
    name: () => 'Laptop',
    openMainPort: async () => port,
    changed: () => {},
    pairing: () => {},
    log,
    networkCheckMs: null,
    keepalive: faster(DEVICE_KEEPALIVE),
    connect,
  })
  let id = 0
  return {
    events,
    start: async () => {
      client.start()
      await expect.poll(() => client.list()[0]?.connection.state).toBe('online')
      hosts.update(hostId, { addresses: [address, { ...address, host: '192.168.1.9' }] })
    },
    stop: () => client.stop(),
    request: (method, params) =>
      new Promise((resolve, reject) => {
        answers.set(++id, (message) =>
          message.type === 'response' ? resolve(message.result) : reject(message.error),
        )
        main.send({ type: 'request', id, method, params })
      }),
  }
}

async function browser({ expect, key, hostKey, connect }: ClientOptions): Promise<Client> {
  const routes = ['relay here', 'relay there'].map((key): LinkRoute => ({
    key,
    relay: true,
    dial: connect,
  }))
  const link: HostLink = new HostLink({
    dial: connect,
    routes: () => (link.state.kind === 'connected' ? routes : routes.slice(0, 1)),
    hostKey,
    key,
    hello: hello({ kind: 'web', version: '1.0.0-test', platform: 'Chrome' }),
    keepalive: faster(DEVICE_KEEPALIVE),
  })
  const events: unknown[] = []
  link.onHostEvent((event) => events.push(event))
  return {
    events,
    start: async () => {
      link.start()
      await expect.poll(() => link.state.kind).toBe('connected')
    },
    stop: () => link.stop(),
    request: (method, params) => link.request(method, params),
  }
}

/** A client on a slow line to a host whose agent host answers as `answer` does. */
async function connect(
  { expect, onTestFinished }: TestContext,
  make: (options: ClientOptions) => Promise<Client>,
  answer: (agent: PortChannel, request: { id: number; params: unknown }) => void = () => {},
  line = SLOW,
  via: AcceptVia = 'direct',
) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'yuyu-slow-line-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  await clearUploads(path.join(dir, 'uploads'))
  const hostKey = await generateKeyPair()
  const key = await generateKeyPair()
  const devices = await DeviceStore.load(dir, log)
  await devices.add({
    publicKey: base64(key.publicKey),
    name: 'Laptop',
    kind: 'desktop',
    platform: 'macOS',
    model: '',
  })
  const agents: PortChannel[] = []
  const server = new RemoteServer({
    staticKey: hostKey,
    devices,
    activity: await ActivityLog.load(dir, log),
    pairing: new PairingCodes({ hostKey: hostKey.publicKey, addresses: () => [], send: () => {} }),
    host: { name: 'Studio', platform: 'darwin', version: '1.0.0-test' },
    uploads: path.join(dir, 'uploads'),
    keepalive: faster(HOST_KEEPALIVE),
    openAgentPort: async () => {
      const [port, agent] = memoryPorts()
      agent.onMessage((message) => {
        const request = message as { type: string; id: number; params: unknown }
        if (request.type === 'request') answer(agent, request)
      })
      agents.push(agent)
      return port
    },
    changed: () => {},
    log,
  })
  onTestFinished(() => server.stop('stopping'))
  let connections = 0
  const client = await make({
    expect,
    dir,
    key,
    hostKey: hostKey.publicKey,
    connect: async () => {
      connections++
      const [deviceEnd, hostEnd] = memoryTransports()
      server.accept(shaped(hostEnd, line), via)
      return shaped(deviceEnd, line)
    },
  })
  onTestFinished(() => client.stop())
  await client.start()
  return { client, agent: agents[0]!, connections: () => connections }
}

describe.each([
  { name: 'desktop', make: desktop },
  { name: 'browser', make: browser },
])("a slow line to the $name's client", ({ make }) => {
  // A busy worker must not turn a pause between frames into silence on this
  // ten-times-faster line. Advance the line and its keepalives together, including
  // while awaiting a request. The clock is shared, so these tests run one at a time.
  beforeEach(({ onTestFinished }) => {
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 5 })
    onTestFinished(() => {
      vi.useRealTimers()
    })
  })

  it('stays while a long event comes in', { timeout: 20_000 }, async (context) => {
    const { client, agent, connections } = await connect(context, make)
    const event = { type: 'test.long', text: longText() }
    agent.send({ type: 'event', event })
    await context.expect.poll(() => client.events, { timeout: 10_000 }).toEqual([event])
    expect(connections()).toBe(1)
  })

  it('lets what is short pass a long answer', { timeout: 20_000 }, async (context) => {
    const text = longText()
    const short = { type: 'test.short' }
    const { client, connections } = await connect(context, make, (agent, { id }) => {
      agent.send({ type: 'response', id, result: { text } })
      agent.send({ type: 'event', event: short })
    })
    const result = await client.request('test.long', {})
    expect(client.events).toEqual([short])
    expect(result).toEqual({ text })
    expect(connections()).toBe(1)
  })

  it('brings the session on screen first', { timeout: 20_000 }, async (context) => {
    const patches = (sessionId: string) => ({
      type: 'session.patches',
      batch: { sessionId, seq: 1, patches: [{ op: 'test', text: base64(randomBytes(3072)) }] },
    })
    const { client, agent } = await connect(context, make, (agent, { id }) => {
      agent.send({ type: 'response', id, result: null })
    })
    await client.request('sessions.show', { sessionIds: ['shown'] })
    // 1 MB of the others, of which the line takes 128 KB at once.
    for (let i = 0; i < 256; i++) agent.send({ type: 'event', event: patches(`hidden-${i}`) })
    const shown = patches('shown')
    agent.send({ type: 'event', event: shown })
    await context.expect.poll(() => client.events, { timeout: 10_000 }).toContainEqual(shown)
    expect(client.events.length).toBeLessThan(128)
  })

  it('opens a session before states kept back', { timeout: 20_000 }, async (context) => {
    const snapshot = base64(randomBytes(30 * 1024))
    const { client, agent } = await connect(context, make, (agent, { id }) => {
      agent.send({ type: 'response', id, result: { snapshot } })
    })
    const names = Array.from({ length: 128 }, () => base64(randomBytes(1536)))
    /** The sessions and Bots at work: from one time to the next only how far they are changes. */
    const send = (updatedAt: number) => {
      const events = names.map((title, i) =>
        i % 4 === 0
          ? { type: 'bot.changed', bot: { id: `bot-${i}`, name: title, updatedAt } }
          : {
              type: 'session.summary',
              rev: updatedAt * names.length + i,
              summary: { id: `session-${i}`, title, updatedAt },
            },
      )
      for (const event of events) agent.send({ type: 'event', event })
      return events
    }
    const first = send(1)
    const came = (count: number) =>
      context.expect.poll(() => client.events, { timeout: 10_000 }).toHaveLength(count)
    await came(first.length)
    const later = send(2)
    await expect(client.request('sessions.open', { sessionId: 'session-1' })).resolves.toEqual({
      snapshot,
    })
    // The states go out before the answer, 256 KB of which the line takes 128 KB at once.
    expect(client.events.length - first.length).toBeLessThan(later.length * 0.75)
    await came(first.length + later.length)
    expect(client.events.slice(first.length)).toEqual(expect.arrayContaining(later))
  })

  it('carries a picture once', { timeout: 20_000 }, async (context) => {
    const picture = new Uint8Array(randomBytes(LONG))
    const { client, connections } = await connect(context, make, (agent, { id }) => {
      agent.send({ type: 'response', id, result: { data: picture.slice().buffer } })
    })
    const { data } = (await client.request('test.picture', {})) as { data: ArrayBuffer }
    expect(digest(new Uint8Array(data))).toBe(digest(picture))
    expect(connections()).toBe(1)
  })

  it('carries a long upload once', { timeout: 20_000 }, async (context) => {
    const { client, connections } = await connect(context, make, (agent, { id, params }) => {
      const { data } = params as { data: ArrayBuffer }
      agent.send({ type: 'response', id, result: digest(new Uint8Array(data)) })
    })
    const data = new Uint8Array(randomBytes(LONG))
    await expect(client.request('test.upload', { data: data.buffer })).resolves.toBe(digest(data))
    expect(connections()).toBe(1)
  })

  it('carries an upload and the long request for it once', { timeout: 20_000 }, async (context) => {
    // As a picture goes, with its thumbnail in the request: its first frame comes a while after
    // the upload's end.
    const { client, connections } = await connect(
      context,
      make,
      (agent, { id, params }) => {
        const { data, thumb } = params as { data: ArrayBuffer; thumb: string }
        agent.send({ type: 'response', id, result: [digest(new Uint8Array(data)), thumb.length] })
      },
      SLOWER,
    )
    const data = new Uint8Array(randomBytes(LONG / 2))
    const thumb = base64(randomBytes(LONG / 4))
    await expect(client.request('test.upload', { data: data.buffer, thumb })).resolves.toEqual([
      digest(data),
      thumb.length,
    ])
    expect(connections()).toBe(1)
  })
})

/** What is left of a line of 350 ms and 15 to 20% loss: a full frame takes it 13 s. */
const LOSSY = { bytesPerSec: 5 * 1024 * FASTER }

/** The browser's link with the waits that the phones and it have on a relay. */
const phone =
  (waits: KeepaliveTimings) =>
  async ({ expect, key, hostKey, connect }: ClientOptions): Promise<Client> => {
    const link: HostLink = new HostLink({
      dial: connect,
      routes: () => [{ key: 'the only relay', relay: true, dial: connect }],
      hostKey,
      key,
      hello: hello({ kind: 'web', version: '1.0.0-test', platform: 'Chrome' }),
      keepalive: faster(waits),
    })
    return {
      events: [],
      start: async () => {
        link.start()
        await expect.poll(() => link.state.kind).toBe('connected')
      },
      stop: () => link.stop(),
      request: (method, params) => link.request(method, params),
    }
  }

describe.each([
  { name: 'a phone', waits: DEVICE_RELAY_KEEPALIVE },
  // Up to 0.2.9 it gave up 9 s after the last whole frame, so only shorter frames help it.
  { name: 'an older phone', waits: { ...DEVICE_RELAY_KEEPALIVE, waitingAnswerMs: 6_000 } },
])('$name on the only relay it has', ({ waits }) => {
  it('stays while a session of 33 KB comes in', { timeout: 20_000 }, async (context) => {
    const text = base64(randomBytes(33 * 1024))
    const { client, connections } = await connect(
      context,
      phone(waits),
      (agent, { id }) => agent.send({ type: 'response', id, result: { text } }),
      LOSSY,
      'own-relay',
    )
    const answer = client.request('sessions.open', { sessionId: 's' })
    answer.catch(() => {})
    // The answer, or a second connection, which has to carry the same frame again.
    await Promise.race([answer, vi.waitUntil(() => connections() > 1, { timeout: 15_000 })])
    expect(connections()).toBe(1)
    await expect(answer).resolves.toEqual({ text })
  })
})
