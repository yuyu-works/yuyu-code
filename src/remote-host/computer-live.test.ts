import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PortChannel } from '@shared/port-channel'
import type { PairedDevice } from '@shared/remote/device'
import type { MuxStream } from '@shared/remote/stream-mux'
import { ComputerLiveViewers } from './computer-live'
import type { IncomingLaneRequest } from './data-lane'
import type { RemoteServerOptions } from './server'

async function setup() {
  const device = { id: 'phone' } as PairedDevice
  const control = { device, supportsRdRelay: true, helloAccount: null }
  const owner = { control, livePortId: 'port-id', showing: vi.fn(() => true), send: vi.fn() }
  let receive!: (value: unknown) => void
  const port: PortChannel = {
    onMessage: (listener) => {
      receive = listener
    },
    onClose: vi.fn(),
    send: vi.fn(),
    close: vi.fn(),
  }
  const devices = {
    isCurrent: () => true,
    isProvisional: () => false,
  } as unknown as RemoteServerOptions['devices']
  const viewers = new ComputerLiveViewers({ devices, openComputerLive: async () => port }, vi.fn())
  viewers.handle(owner, { type: 'computer.live.subscribe', requestId: 'r', sessionId: 's' })
  await Promise.resolve()
  receive({ type: 'status', state: { state: 'ready', rev: 1, retryable: false, extra: 'private' } })
  const viewerId = owner.send.mock.calls[0]![0].viewerId as string
  const stream = {
    write: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
    onEnd: vi.fn(),
    onData: vi.fn(),
    onClose: vi.fn(),
  } as unknown as MuxStream
  const request: IncomingLaneRequest = {
    streamId: 1,
    device,
    via: 'direct',
    acceptVia: 'direct',
    target: { kind: 'core', service: 'computer-live' },
    meta: { v: 1, viewerId },
    initWindow: 1024,
    accept: vi.fn(() => stream),
    reject: vi.fn(),
  }
  return { owner, viewers, request, receive, stream, port, viewerId }
}

afterEach(() => vi.useRealTimers())

describe('private window lanes', () => {
  it('never starts capture on an unknown, inconsistent or ordinary cloud route', async () => {
    const { owner, viewers, request, port } = await setup()
    for (const route of [
      { acceptVia: undefined },
      { acceptVia: 'official-relay', via: 'relay' },
      { acceptVia: 'community-relay', via: 'relay' },
      { acceptVia: 'main-relay', via: 'relay' },
      { acceptVia: 'own-relay', via: 'direct' },
      { acceptVia: 'rd-relay', via: 'relay' },
      { acceptVia: 'direct', viaOfficialRelay: true },
      { acceptVia: 'p2p', viaMainRelay: true },
      { via: 'relay' },
    ] as Partial<IncomingLaneRequest>[]) {
      viewers.open({ ...request, ...route })
      expect(request.reject).toHaveBeenLastCalledWith(
        expect.objectContaining({ data: { reason: 'relay_restricted' } }),
      )
    }
    expect(request.accept).not.toHaveBeenCalled()
    expect(port.send).not.toHaveBeenCalled()
    viewers.revoke(owner.control)
  })

  it.each(['direct', 'lan-direct', 'ssh', 'p2p', 'own-relay'] as const)(
    'binds one %s stream to the paired device and clears it on exit',
    async (acceptVia) => {
      const { owner, viewers, request, port, stream, receive } = await setup()
      viewers.open({ ...request, device: { ...request.device, id: 'another' } })
      expect(request.accept).not.toHaveBeenCalled()
      viewers.open({ ...request, acceptVia, via: acceptVia === 'own-relay' ? 'relay' : 'direct' })
      viewers.open(request)
      expect(request.accept).toHaveBeenCalledTimes(1)
      expect(port.send).toHaveBeenCalledWith({ type: 'start' })
      const packet = { type: 'packet', data: Uint8Array.of(1, 2, 3) }
      receive(packet)
      expect(stream.write).toHaveBeenCalledWith(packet.data)
      expect(owner.send).toHaveBeenCalledTimes(1)
      expect(owner.send.mock.calls[0]![0]).not.toHaveProperty('extra')
      owner.showing.mockReturnValue(false)
      receive(packet)
      expect(stream.write).toHaveBeenCalledTimes(1)
      expect(port.close).toHaveBeenCalledOnce()
      expect(stream.cancel).toHaveBeenCalledOnce()
    },
  )

  it('only renews from the original control connection for 15 seconds', async () => {
    vi.useFakeTimers()
    const { owner, viewers, viewerId, port } = await setup()
    const renew = { type: 'computer.live.renew', viewerId } as const
    vi.advanceTimersByTime(10000)
    viewers.handle(owner, renew)
    vi.advanceTimersByTime(10000)
    expect(port.close).not.toHaveBeenCalled()
    viewers.handle({ ...owner, control: { ...owner.control } }, renew)
    vi.advanceTimersByTime(5000)
    expect(port.close).toHaveBeenCalledOnce()
    expect(viewers.owns(viewerId)).toBe(false)
  })
})
