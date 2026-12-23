import { describe, expect, it, vi } from 'vitest'
import type { PortChannel } from '@shared/port-channel'
import { PortRequestError } from '@shared/port-rpc'
import type {
  RemoteDesktopRouteKind,
  RemoteDesktopViewerInbound,
  RemoteDesktopViewerOutbound,
} from '@shared/remote-desktop'
import type { MuxStream } from '@shared/remote/stream-mux'
import type { LogFn } from '../agent-host/storage'
import { classifyRouteKind, type HostClient, type HostRouteInfo } from './client'
import type { DataLaneLeg, DataLaneRouteKind } from './data-lane'
import { RdRelayFailure } from './rd-relay'
import { attachRemoteDesktopViewerPort } from './rd-viewer-bridge'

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
