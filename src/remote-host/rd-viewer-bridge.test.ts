import type { ViewerLane } from './rd-viewer-lane'
import { audioPair } from '@shared/remote/testing/audio-pair'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { PortChannel } from '@shared/port-channel'
import { PortRequestError } from '@shared/port-rpc'
import {
  encodeRemoteDesktopControlMessage,
  encodeRemoteDesktopVideoFrame,
  parseRemoteDesktopViewerControl,
  RemoteDesktopControlDecoder,
  REMOTE_DESKTOP_CONTROL_CHANNEL,
  REMOTE_DESKTOP_ID,
  REMOTE_DESKTOP_VIDEO_CHANNEL,
  type RemoteDesktopRouteKind,
  type RemoteDesktopViewerInbound,
  type RemoteDesktopViewerOutbound,
} from '@shared/remote-desktop'
import { BYTES_PER_FRAME } from '@shared/remote/channel'
import type { MuxStream } from '@shared/remote/stream-mux'
import type { LogFn } from '../agent-host/storage'
import { classifyRouteKind, type HostClient, type HostRouteInfo } from './client'
import { DataLaneRouter, type DataLaneLeg, type DataLaneRouteKind } from './data-lane'
import { bridgeRemoteDesktopDataLane } from './device-remote-desktop'
import { loadMediaPeers } from './peers'
import { MEDIA_CHANNEL } from './rd-media/line'
import { RdRelayFailure } from './rd-relay'
import { attachRemoteDesktopViewerPort } from './rd-viewer-bridge'
import { heldTransports, memoryPorts, type HeldTransports } from './testing/memory'
import { setupRdRelayClient, setupRdRelayServer } from './testing/rd-relay'

const noopLog: LogFn = () => {}

/** What the client says when no relay marked for Remote Desktop applies. */
const noRelay: HostClient['openRdRelay'] = async () => {
  throw new RdRelayFailure('unavailable')
}

function makePort(): {
  port: PortChannel<RemoteDesktopViewerInbound>
  sent: RemoteDesktopViewerInbound[]
  closed: () => boolean
  emitInbound: (msg: RemoteDesktopViewerOutbound) => void
  emitClose: () => void
} {
  const sent: RemoteDesktopViewerInbound[] = []
  const msgListeners = new Set<(message: unknown) => void>()
  const closeListeners = new Set<() => void>()
  let isClosed = false

  const port: PortChannel<RemoteDesktopViewerInbound> = {
    send(message) {
      sent.push(message)
    },
    onMessage(listener) {
      msgListeners.add(listener)
    },
    onClose(listener) {
      closeListeners.add(listener)
    },
    close() {
      isClosed = true
    },
  }

  return {
    port,
    sent,
    closed: () => isClosed,
    emitInbound: (msg) => {
      for (const listener of msgListeners) listener(msg)
    },
    emitClose: () => {
      for (const listener of closeListeners) listener()
    },
  }
}

function makeMuxStream(): MuxStream {
  let closed = false
  return {
    id: 1,
    get closed() {
      return closed
    },
    write: vi.fn(async () => {}),
    end: vi.fn(async () => {}),
    cancel: vi.fn(async () => {
      closed = true
    }),
    consume: vi.fn(),
    onData: vi.fn(),
    onEnd: vi.fn(),
    onClose: vi.fn(),
  } as unknown as MuxStream
}

function makeRouteInfo(overrides: Partial<HostRouteInfo> = {}): HostRouteInfo {
  return {
    online: true,
    supportsDataLane: true,
    supportsP2p: true,
    onOfficialRelay: false,
    onBlockedRdRelay: false,
    routeKind: 'lan-direct',
    ...overrides,
  }
}

describe('classifyRouteKind', () => {
  it('classifies ssh, p2p, relays, lan-direct, and direct routes accurately', () => {
    expect(
      classifyRouteKind(
        { address: { host: '127.0.0.1', port: 2222 } },
        { ssh: true, onCloudRelay: false, cloudGroup: null },
      ),
    ).toBe('ssh')
    expect(
      classifyRouteKind({ peer: true }, { ssh: false, onCloudRelay: false, cloudGroup: null }),
    ).toBe('p2p')
    expect(
      classifyRouteKind(
        { relay: 'https://relay.example.com', own: true },
        { ssh: false, onCloudRelay: false, cloudGroup: null },
      ),
    ).toBe('own-relay')
    expect(
      classifyRouteKind(
        { relay: 'https://main.relay.test', own: false },
        { ssh: false, onCloudRelay: true, cloudGroup: 'main' },
      ),
    ).toBe('main-relay')
    expect(
      classifyRouteKind(
        { relay: 'https://community.relay.test', own: false },
        { ssh: false, onCloudRelay: true, cloudGroup: 'community' },
      ),
    ).toBe('community-relay')
    expect(
      classifyRouteKind(
        { relay: 'https://official.relay.test', own: false },
        { ssh: false, onCloudRelay: true, cloudGroup: 'official' },
      ),
    ).toBe('official-relay')
    expect(
      classifyRouteKind(
        { address: { host: '192.168.1.42', port: 4444 } },
        { ssh: false, onCloudRelay: false, cloudGroup: null },
      ),
    ).toBe('lan-direct')
    expect(
      classifyRouteKind(
        { address: { host: '203.0.113.10', port: 4444 } },
        { ssh: false, onCloudRelay: false, cloudGroup: null },
      ),
    ).toBe('direct')
  })
})

describe('attachRemoteDesktopViewerPort', () => {
  it('reports error instead of falling back to RPC when a Data-Lane-capable host returns unavailable', async () => {
    const unavailableError = new PortRequestError({
      code: 'unavailable',
      message: 'Host closed data lane: stopping',
    })
    const connectDataLane = vi.fn<HostClient['connectDataLane']>(async () => {
      throw unavailableError
    })
    const client = {
      openRdRelay: noRelay,
      hostRouteInfo: vi.fn(() =>
        makeRouteInfo({
          online: true,
          supportsDataLane: true,
          onOfficialRelay: false,
          onBlockedRdRelay: false,
          routeKind: 'lan-direct',
        }),
      ),
      connectDataLane,
    } as unknown as HostClient

    const { port, sent, closed } = makePort()
    attachRemoteDesktopViewerPort(client, 'host-1', undefined, port, noopLog)

    await vi.waitFor(() => {
      expect(closed()).toBe(true)
    })

    expect(connectDataLane.mock.calls.map(([, leg]) => leg)).toEqual(['direct', 'p2p', 'relay'])
    expect(sent).toEqual([
      { type: 'phase', phase: 'connecting' },
      {
        type: 'error',
        error: {
          code: 'unavailable',
          message: 'Host closed data lane: stopping',
        },
      },
    ])
  })

  it('reports error instead of falling back to RPC when host goes offline during Data Lane dial', async () => {
    const infoCalls = [
      makeRouteInfo({
        online: true,
        supportsDataLane: true,
        routeKind: 'own-relay',
      }),
      makeRouteInfo({
        online: false,
        supportsDataLane: false,
        onOfficialRelay: false,
        onBlockedRdRelay: false,
        routeKind: null,
      }),
    ]
    let index = 0
    const client = {
      openRdRelay: noRelay,
      hostRouteInfo: vi.fn(() => infoCalls[Math.min(index++, infoCalls.length - 1)]!),
      connectDataLane: vi.fn(async () => {
        throw new PortRequestError({
          code: 'unavailable',
          message: 'Data lane closed',
        })
      }),
    } as unknown as HostClient

    const { port, sent, closed } = makePort()
    attachRemoteDesktopViewerPort(client, 'host-1', undefined, port, noopLog)

    await vi.waitFor(() => {
      expect(closed()).toBe(true)
    })

    expect(sent).toEqual([
      { type: 'phase', phase: 'connecting' },
      {
        type: 'error',
        error: {
          code: 'unavailable',
          message: 'Data lane closed',
        },
      },
    ])
  })

  it.each<[DataLaneRouteKind, RemoteDesktopRouteKind]>([
    ['ssh', 'ssh'],
    ['own-relay', 'own-relay'],
    ['lan-direct', 'lan-direct'],
    ['direct', 'direct'],
    ['p2p', 'p2p'],
    ['official-relay', 'relay'],
  ])(
    'reports accurate routeKind (%s -> %s) on pre-check RPC fallback for legacy hosts',
    async (controlRoute, expectedViewerRoute) => {
      const connectDataLane = vi.fn()
      const client = {
        hostRouteInfo: vi.fn(() =>
          makeRouteInfo({
            online: true,
            supportsDataLane: false,
            onOfficialRelay: controlRoute === 'official-relay',
            onBlockedRdRelay: false,
            routeKind: controlRoute,
          }),
        ),
        connectDataLane,
      } as unknown as HostClient

      const { port, sent, closed } = makePort()
      attachRemoteDesktopViewerPort(client, 'host-legacy', undefined, port, noopLog)

      await vi.waitFor(() => {
        expect(closed()).toBe(true)
      })

      expect(connectDataLane).not.toHaveBeenCalled()
      expect(sent).toEqual([{ type: 'fallback-rpc', routeKind: expectedViewerRoute }])
    },
  )

  it.each<[DataLaneRouteKind, RemoteDesktopRouteKind]>([
    ['ssh', 'ssh'],
    ['own-relay', 'own-relay'],
    ['lan-direct', 'lan-direct'],
    ['official-relay', 'relay'],
  ])(
    'falls back to RPC with accurate routeKind (%s -> %s) when unavailable hits a late-discovered legacy host',
    async (controlRoute, expectedViewerRoute) => {
      const infoCalls = [
        // Offline during pre-check so the bridge tries every way.
        makeRouteInfo({
          online: false,
          supportsDataLane: false,
          onOfficialRelay: false,
          onBlockedRdRelay: false,
          routeKind: null,
        }),
        // Online legacy host on an RD-permitted route when unavailable is caught.
        makeRouteInfo({
          online: true,
          supportsDataLane: false,
          onOfficialRelay: controlRoute === 'official-relay',
          onBlockedRdRelay: false,
          routeKind: controlRoute,
        }),
      ]
      let index = 0
      const client = {
        openRdRelay: noRelay,
        hostRouteInfo: vi.fn(() => infoCalls[Math.min(index++, infoCalls.length - 1)]!),
        connectDataLane: vi.fn(async () => {
          throw new PortRequestError({
            code: 'unavailable',
            message: 'Host host-legacy does not support data lanes',
          })
        }),
      } as unknown as HostClient

      const { port, sent, closed } = makePort()
      attachRemoteDesktopViewerPort(client, 'host-legacy', undefined, port, noopLog)

      await vi.waitFor(() => {
        expect(closed()).toBe(true)
      })

      expect(sent).toEqual([
        { type: 'phase', phase: 'connecting' },
        { type: 'fallback-rpc', routeKind: expectedViewerRoute },
      ])
    },
  )

  it('stays fail-closed without RPC fallback when a legacy host is on a blocked relay', async () => {
    const client = {
      openRdRelay: noRelay,
      hostRouteInfo: vi.fn(() =>
        makeRouteInfo({
          online: true,
          supportsDataLane: false,
          onOfficialRelay: true,
          onBlockedRdRelay: true,
          routeKind: 'community-relay',
        }),
      ),
      connectDataLane: vi.fn(async () => {
        throw new PortRequestError({
          code: 'unavailable',
          message: 'Host host-legacy does not support data lanes',
        })
      }),
    } as unknown as HostClient

    const { port, sent, closed } = makePort()
    attachRemoteDesktopViewerPort(client, 'host-legacy', undefined, port, noopLog)

    await vi.waitFor(() => {
      expect(closed()).toBe(true)
    })

    expect(sent).toEqual([
      { type: 'phase', phase: 'p2p' },
      {
        type: 'error',
        error: {
          code: 'unavailable',
          message: 'Host host-legacy does not support data lanes',
        },
      },
    ])
  })

  it('never falls back to RPC on non-unavailable errors even if host lacks Data Lane', async () => {
    const infoCalls = [
      makeRouteInfo({ online: false, supportsDataLane: false, routeKind: null }),
      makeRouteInfo({ online: true, supportsDataLane: false, routeKind: 'lan-direct' }),
    ]
    let index = 0
    const client = {
      openRdRelay: noRelay,
      hostRouteInfo: vi.fn(() => infoCalls[Math.min(index++, infoCalls.length - 1)]!),
      connectDataLane: vi.fn(async () => {
        throw new PortRequestError({
          code: 'restricted',
          message: 'Official relay restricted',
          data: { officialRelayRestricted: true, p2pReason: 'ice_failed' },
        })
      }),
    } as unknown as HostClient

    const { port, sent, closed } = makePort()
    attachRemoteDesktopViewerPort(client, 'host-1', undefined, port, noopLog)

    await vi.waitFor(() => {
      expect(closed()).toBe(true)
    })

    expect(sent).toEqual([
      { type: 'phase', phase: 'connecting' },
      {
        type: 'error',
        error: {
          code: 'restricted',
          message: 'Official relay restricted',
          officialRelayRestricted: true,
          p2pReason: 'ice_failed',
        },
      },
    ])
  })

  it('ends sound quietly on END and clean CANCEL through the desktop mux', async () => {
    const { host, viewer, taps, ready, streams } = audioPair()
    const lane = {
      routeKind: 'lan-direct',
      closed: false,
      openStream: ((target, meta, opts) =>
        viewer.openStream(target, {
          ...opts,
          ...(meta ? { meta } : {}),
        })) satisfies ViewerLane['openStream'],
      close: () => viewer.close(),
    }
    const client = {
      openRdRelay: noRelay,
      hostRouteInfo: () => makeRouteInfo(),
      connectDataLane: async (_id: string, leg: DataLaneLeg) => {
        if (leg === 'direct') return lane
        throw new PortRequestError({ code: 'unavailable', message: 'Not connected' })
      },
    } as unknown as HostClient
    const { port, sent, emitInbound, emitClose } = makePort()
    onTestFinished(() => {
      emitClose()
      host.close()
      viewer.close()
    })
    attachRemoteDesktopViewerPort(client, 'host-1', undefined, port, noopLog)
    await vi.waitFor(() => expect(streams.has('rd/video')).toBe(true))
    await ready()
    for (const [i, action] of (['end', 'cancel'] as const).entries()) {
      emitInbound({ type: 'listen', on: true, requestId: i + 42 })
      await vi.waitFor(() => expect(taps).toHaveLength(i + 1))
      await taps[i]![action]()
      await vi.waitFor(() =>
        expect(sent.at(-1)).toMatchObject({ type: 'audio-ended', requestId: i + 42 }),
      )
      await ready()
      expect(host.activeCount).toBe(2)
      expect(taps).toHaveLength(i + 1)
    }
    expect(sent.some((m) => m.type === 'audio-error' || m.type === 'closed')).toBe(false)
  })

  it('emits live phase with mapped routeKind when binary Data Lane streams open', async () => {
    const lane = {
      routeKind: 'official-relay' as DataLaneRouteKind,
      closed: false,
      openStream: vi.fn(async () => makeMuxStream()),
    }
    const client = {
      openRdRelay: noRelay,
      hostRouteInfo: vi.fn(() =>
        makeRouteInfo({
          online: true,
          supportsDataLane: true,
          onOfficialRelay: true,
          onBlockedRdRelay: false,
          routeKind: 'official-relay',
        }),
      ),
      connectDataLane: vi.fn(async (_hostId: string, leg: DataLaneLeg) => {
        if (leg === 'relay') return lane
        throw new PortRequestError({ code: 'unavailable', message: 'Data lane closed' })
      }),
    } as unknown as HostClient

    const { port, sent, emitClose } = makePort()
    attachRemoteDesktopViewerPort(client, 'host-1', undefined, port, noopLog)

    await vi.waitFor(() => {
      expect(sent).toContainEqual(
        expect.objectContaining({ type: 'phase', phase: 'live', routeKind: 'relay' }),
      )
    })

    expect(lane.openStream).toHaveBeenCalledTimes(2)
    emitClose()
  })
})

describe('a computer that ends a picture on a line full of it', () => {
  it.each([
    ['picture', [REMOTE_DESKTOP_VIDEO_CHANNEL, REMOTE_DESKTOP_CONTROL_CHANNEL]],
    ['control', [REMOTE_DESKTOP_CONTROL_CHANNEL, REMOTE_DESKTOP_VIDEO_CHANNEL]],
  ])('is not taken for a broken line, %s first', async (_first, order) => {
    const main = new Map<string, PortChannel>()
    const router = new DataLaneRouter()
    const open = async ({ channel }: { channel: string }) => {
      const [remote, end] = memoryPorts()
      main.set(channel, end)
      end.send({ type: 'lane.ack', ok: true })
      return remote
    }
    bridgeRemoteDesktopDataLane(router, open, noopLog)
    const env = await setupRdRelayServer({ dataLaneRouter: router })
    onTestFinished(env.close)
    let line!: HeldTransports
    const { client, hostId } = await setupRdRelayClient(env, {}, () => {
      line = heldTransports()
      env.server.accept(line.host, 'direct')
      return line.device
    })
    onTestFinished(() => client.stop())
    await vi.waitFor(() => expect(client.hostRouteInfo(hostId).online).toBe(true))
    const { port, sent } = makePort()
    attachRemoteDesktopViewerPort(client, hostId, {}, port, noopLog)
    await vi.waitFor(() => expect(sent.at(-1)).toMatchObject({ phase: 'live' }))

    line.hold()
    const picture = encodeRemoteDesktopVideoFrame({
      kind: 'key',
      displayIndex: 0,
      cursorIncluded: false,
      hardwareEncoded: true,
      seq: 1,
      timestampUs: 1_000,
      width: 640,
      height: 480,
      payload: new Uint8Array(600_000),
    })
    main.get(REMOTE_DESKTOP_VIDEO_CHANNEL)!.send({ type: 'lane.data', data: picture })
    await vi.waitFor(() => expect(line.host.buffered()).toBeGreaterThan(4 * BYTES_PER_FRAME))
    // As main ends every viewer: a goodbye, and both streams closed at once.
    const reason = 'host_disconnected'
    const goodbye = { type: 'session.closed', viewerId: 'rd_1', reason } as const
    const data = encodeRemoteDesktopControlMessage(goodbye)
    main.get(REMOTE_DESKTOP_CONTROL_CHANNEL)!.send({ type: 'lane.data', data })
    const waiting = line.waiting().length
    for (const channel of order) {
      const error = { code: 'unavailable', message: `Closed: ${reason}` }
      main.get(channel)!.send({ type: 'lane.close', error })
      main.get(channel)!.close()
    }
    await vi.waitFor(() => expect(line.waiting().length).toBe(waiting + 2))
    line.release()
    await vi.waitFor(() =>
      expect(sent.at(-1)).toMatchObject({ message: { type: 'session.closed', reason } }),
    )
    expect(sent.some(({ type }) => type === 'closed')).toBe(false)
  })
})

async function switchToMedia() {
  const peers = await loadMediaPeers(noopLog)
  if (!peers) throw new Error('Missing media support')
  const media = { peers, stun: [] }
  const router = new DataLaneRouter()
  const events: unknown[] = []
  const probes: number[] = []
  const logs: string[] = []
  let viewerId!: string
  let video!: PortChannel
  let line!: HeldTransports
  let backlog = 0
  const picture = (kind: 'config' | 'key' | 'delta', seq: number) => ({
    type: 'lane.data',
    data: encodeRemoteDesktopVideoFrame({
      kind,
      seq,
      displayIndex: 0,
      width: 640,
      height: 480,
      cursorIncluded: false,
      hardwareEncoded: true,
      timestampUs: seq * 33000,
      payload: new Uint8Array(500).fill(seq),
    }),
  })
  const off = bridgeRemoteDesktopDataLane(
    router,
    async ({ channel, meta }) => {
      const [remote, main] = memoryPorts()
      main.send({ type: 'lane.ack', ok: true })
      if (channel === REMOTE_DESKTOP_CONTROL_CHANNEL) {
        const decoder = new RemoteDesktopControlDecoder()
        main.onMessage((raw) => {
          const msg = raw as { type: string; data: Uint8Array }
          if (msg.type !== 'lane.data') return
          const decoded = decoder.push(msg.data)
          if (!decoded.ok) throw new Error(decoded.message)
          for (const message of decoded.messages) {
            const ping = parseRemoteDesktopViewerControl(message)
            if (ping?.type !== 'session.ping') continue
            probes.push(ping.id)
            main.send({
              type: 'lane.data',
              data: encodeRemoteDesktopControlMessage({
                ...ping,
                type: 'session.pong',
                hostTimeMs: 0,
              }),
            })
          }
        })
        main.send({
          type: 'lane.data',
          data: encodeRemoteDesktopControlMessage({
            type: 'session.ready',
            viewerId: meta!.viewerId,
            codec: 'h264',
            capabilities: ['video.rate'],
            width: 640,
            height: 480,
            displays: [],
            activeDisplayIndex: 0,
            hardware: true,
          }),
        })
      } else {
        viewerId = meta!.viewerId as string
        video = main
        main.onMessage((msg) => events.push(msg))
        main.send({ type: 'lane.limits', bitrateBps: 20_000_000, fps: 60 })
        main.send(picture('config', 1))
        main.send(picture('key', 2))
      }
      return remote
    },
    noopLog,
    undefined,
    () => media,
  )
  onTestFinished(off)
  const env = await setupRdRelayServer({ dataLaneRouter: router, remoteDesktopMedia: true })
  onTestFinished(env.close)
  const { client, hostId } = await setupRdRelayClient(env, {}, () => {
    line = heldTransports()
    const { host } = line
    env.server.accept(
      {
        ...host,
        buffered: () => backlog + host.buffered(),
        close: () => setTimeout(() => host.close(), 30),
        send: (bytes) => {
          setTimeout(() => host.send(bytes), 30)
        },
      },
      'direct',
    )
    return line.device
  })
  onTestFinished(() => client.stop())
  await vi.waitFor(() => expect(client.hostRouteInfo(hostId).online).toBe(true))
  const { port, sent, emitClose } = makePort()
  onTestFinished(emitClose)
  attachRemoteDesktopViewerPort(
    client,
    hostId,
    {},
    port,
    (_, message) => logs.push(message),
    undefined,
    media,
  )
  const frames = () => sent.flatMap((m) => (m.type === 'video' ? [m.packet.seq] : []))
  await vi.waitFor(() => expect(frames()).toEqual([1, 2]), { timeout: 2000 })
  await vi.waitFor(() => expect(events).toContainEqual({ type: 'lane.keyframe' }), {
    timeout: 4500,
  })
  expect(events).toContainEqual(
    expect.objectContaining({ type: 'lane.rate', bitrateBps: expect.any(Number) }),
  )
  expect(new Set(probes).size).toBe(3)
  backlog = 12345
  video.send(picture('delta', 3))
  await vi.waitFor(() => expect(frames()).toEqual([1, 2, 3]))
  line.hold()
  try {
    video.send(picture('key', 4))
    await vi.waitFor(() => expect(frames()).toEqual([1, 2, 3, 1, 4]), { timeout: 1500 })
    expect(events).toContainEqual({ type: 'lane.backpressure', bufferedBytes: 12345 })
    expect(events).toContainEqual({ type: 'lane.backpressure', bufferedBytes: 0 })
    expect(logs.some((line) => line.includes('switched to media'))).toBe(true)
  } finally {
    line.release()
  }
  return { env, client, hostId, viewerId, emitClose, events, video, picture, frames }
}

it('switches a paired desktop to a native media track and closes it from the viewer', async () => {
  const { emitClose, events } = await switchToMedia()
  emitClose()
  await vi.waitFor(() =>
    expect(events).toContainEqual(expect.objectContaining({ type: 'lane.close' })),
  )
}, 9500)

async function holdDeviceClosing() {
  const { env, client, hostId, ...desktop } = await switchToMedia()
  const lane = client.dataLane(hostId)!
  const host = [...env.server['dataLanes']][0]!
  const channel = host['channel']
  const send = channel.send.bind(channel)
  const held = Promise.withResolvers<void>()
  onTestFinished(() => held.resolve())
  const writes = vi.spyOn(channel, 'send').mockImplementation(async (message, options) => {
    if (message.kind === 'json' && (message.value as { type: string }).type === 'closing') {
      await held.promise
    }
    return send(message, options)
  })
  const disconnect = () => env.server.disconnectDevice(env.device.id)
  return { ...desktop, host, lane, writes, disconnect, release: held.resolve }
}

it('stops native video as soon as the owner disconnects a device, before closing can go out', async () => {
  const { video, picture, frames, events, lane, writes, disconnect, release } =
    await holdDeviceClosing()
  const done = disconnect()
  video.send(picture('delta', 5))
  await vi.waitFor(() => {
    expect(writes.mock.calls.map(([message]) => message)).toContainEqual({
      kind: 'json',
      value: expect.objectContaining({ type: 'closing' }),
    })
    expect(events).toContainEqual(expect.objectContaining({ type: 'lane.close' }))
  })
  expect(frames()).toEqual([1, 2, 3, 1, 4])
  expect(lane.closed).toBe(false)
  release()
  expect(await done).toBe(true)
  await vi.waitFor(() => expect(lane.closingReason).toBe('unavailable'))
  expect(frames()).toEqual([1, 2, 3, 1, 4])
}, 9500)

it('cannot accept a media open queued in the same turn as disconnectDevice', async () => {
  const { viewerId, host, writes, disconnect, release } = await holdDeviceClosing()
  const before = host.activeStreams
  const stream = 101
  host.receive({
    kind: 'json',
    value: {
      type: 'lane.open',
      stream,
      target: { kind: 'plugin', pluginId: REMOTE_DESKTOP_ID, channel: MEDIA_CHANNEL },
      meta: { viewerId },
      initWindow: 262_144,
    },
  })
  expect(host.activeStreams).toBe(before + 1)
  const done = disconnect()
  await Promise.resolve()
  expect(writes.mock.calls.map(([message]) => message)).not.toContainEqual({
    kind: 'json',
    value: expect.objectContaining({ type: 'lane.ack', stream, ok: true }),
  })
  expect(host.activeStreams).toBe(0)
  release()
  await done
}, 9500)
