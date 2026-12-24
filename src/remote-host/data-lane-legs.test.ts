// Remote Desktop dials each way to a host on its own: which connection a way may use, what its
// caller giving up ends, and a connection that is there but no longer answers.

import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { DATA_LANE_FEATURE } from '@shared/remote/data-lane'
import type { DeviceChannel } from '@shared/remote/device-channel'
import { PROTOCOL_VERSION, type Welcome } from '@shared/remote/protocol'
import {
  ClientDataLanePool,
  type DataLaneRouteKind,
  type DialDataLaneOptions,
  type DialedDataLane,
} from './data-lane'

afterEach(() => {
  vi.useRealTimers()
})

const HOST = 'host-1'
const welcome: Welcome = {
  type: 'welcome',
  protocol: PROTOCOL_VERSION,
  host: { name: 'Studio', platform: 'darwin', version: '1.0.0-test' },
  features: [DATA_LANE_FEATURE],
  role: 'owner',
  device: { id: 'dev-1', name: 'Laptop' },
  terminal: false,
  addresses: [],
}

/** A connection whose other side answers pings while `alive`. */
function dialed(routeKind: DataLaneRouteKind, line = { alive: true }): DialedDataLane {
  let hear: ((value: unknown) => void) | undefined
  let end!: () => void
  const closed = new Promise<void>((resolve) => (end = resolve))
  const channel: Partial<DeviceChannel> = {
    handshakeHash: new Uint8Array(32),
    handshakeMs: 0,
    onMessage: (listener) => (hear = listener),
    onBytes: () => {},
    onPart: () => {},
    closed,
    send: async (value) => {
      if (line.alive && (value as { type?: string }).type === 'ping') hear?.({ type: 'pong' })
    },
    sendBytes: async () => {},
    buffered: () => 0,
    drained: async () => {},
    close: () => end(),
  }
  return {
    channel: channel as DeviceChannel,
    via:
      routeKind === 'p2p'
        ? { peer: true }
        : routeKind === 'own-relay'
          ? { relay: 'https://relay.example.test', own: true }
          : { address: { host: '192.0.2.1', port: 47821 } },
    routeKind,
    welcome,
    rateLimited: false,
    alreadyDrained: false,
    onDrained: () => () => {},
  }
}

function setup(
  dial: (options: DialDataLaneOptions, signal: AbortSignal) => Promise<DialedDataLane>,
) {
  const dials: DialDataLaneOptions[] = []
  const pool = new ClientDataLanePool({
    dial: (_host, signal, options = {}) => {
      dials.push(options)
      return dial(options, signal)
    },
    log: () => {},
  })
  onTestFinished(() => pool.closeAll())
  const signal = new AbortController().signal
  return { pool, dials, signal }
}

describe('one way to a host at a time', () => {
  it('uses only a connection of its own way, and leaves the best one to the rest', async () => {
    const { pool, dials, signal } = setup(async ({ leg }) =>
      dialed(leg === 'p2p' ? 'p2p' : leg === 'relay' ? 'own-relay' : 'lan-direct'),
    )
    const direct = await pool.connect(HOST, { leg: 'direct', signal })
    const peer = await pool.connect(HOST, { leg: 'p2p', signal })
    const relay = await pool.connect(HOST, { leg: 'relay', signal })
    expect([direct, peer, relay].map((lane) => lane.routeKind)).toEqual([
      'lan-direct',
      'p2p',
      'own-relay',
    ])
    expect(dials.map((options) => options.leg)).toEqual(['direct', 'p2p', 'relay'])
    expect(pool.getActiveLane(HOST)).toBe(direct)
    expect(await pool.connect(HOST, { leg: 'direct', signal })).toBe(direct)
    expect(await pool.connect(HOST, { leg: 'relay', signal })).toBe(relay)
    expect(dials).toHaveLength(3)
  })

  it('ends a dial once the last caller waiting for that way gave up', async () => {
    const seen: AbortSignal[] = []
    const { pool } = setup((_options, signal) => {
      seen.push(signal)
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('Dial given up')))
      })
    })
    const callers = [new AbortController(), new AbortController()]
    const waiting = callers.map(({ signal }) => pool.connect(HOST, { leg: 'p2p', signal }))
    const results = Promise.allSettled(waiting)
    callers[0]!.abort()
    expect(seen).toHaveLength(1)
    expect(seen[0]!.aborted).toBe(false)
    callers[1]!.abort()
    expect(seen[0]!.aborted).toBe(true)
    expect((await results).map((result) => result.status)).toEqual(['rejected', 'rejected'])
  })

  it('does not hand out a connection that stopped answering, as after a sleep', async () => {
    vi.useFakeTimers()
    const line = { alive: true }
    const { pool, dials, signal } = setup(async () => dialed('p2p', line))
    const first = await pool.connect(HOST, { leg: 'p2p', signal })
    expect(await pool.connect(HOST, { leg: 'p2p', signal })).toBe(first)
    line.alive = false
    const next = pool.connect(HOST, { leg: 'p2p', signal })
    await vi.runOnlyPendingTimersAsync()
    expect(await next).not.toBe(first)
    expect(dials.map((options) => options.newPeer ?? false)).toEqual([false, true])
    expect(first.closed).toBe(true)
  })
})
