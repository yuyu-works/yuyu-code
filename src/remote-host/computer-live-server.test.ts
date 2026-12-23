import { afterEach, describe, expect, it, vi } from 'vitest'
import { COMPUTER_LIVE_FEATURE } from '@shared/remote/computer-live'
import { DATA_LANE_FEATURE } from '@shared/remote/data-lane'
import { BACKGROUND_PACE_MS, PROTOCOL_VERSION, type Welcome } from '@shared/remote/protocol'
import { RD_RELAY_FEATURE, type RdRelayBinding } from '@shared/remote/rd-relay'
import type { AcceptVia, RemoteServerOptions } from './server'
import { connectDevice, type TestDevice } from './testing/device'
import { memoryPorts, memoryTransports } from './testing/memory'
import { setupRdRelayServer } from './testing/rd-relay'

const features = [DATA_LANE_FEATURE, COMPUTER_LIVE_FEATURE, RD_RELAY_FEATURE]
const subscribe = { type: 'computer.live.subscribe', requestId: 'req_1', sessionId: 's' }
const ready = { state: 'ready', retryable: false, rev: 1 }
const status = { type: 'computer.live.status', requestId: subscribe.requestId, ...ready }
const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const close of cleanups.splice(0)) await close()
})

async function setup(options: Partial<RemoteServerOptions> = {}) {
  const closed = vi.fn()
  const commands = vi.fn()
  const openComputerLive = vi.fn<NonNullable<RemoteServerOptions['openComputerLive']>>(async () => {
    const [remote, agent] = memoryPorts()
    agent.onMessage(commands)
    agent.onClose(closed)
    agent.send({ type: 'status', state: ready })
    return remote
  })
  const openAgentPort = vi.fn<RemoteServerOptions['openAgentPort']>(async () => {
    const [remote, agent] = memoryPorts()
    agent.onMessage((value) => {
      const { method, id } = value as { method: string; id: number }
      if (method === 'sessions.show') agent.send({ type: 'response', id })
    })
    return remote
  })
  const env = await setupRdRelayServer({ openAgentPort, openComputerLive, ...options })
  cleanups.push(env.close)
  const connect = async (
    hello: Record<string, unknown> = {},
    via: AcceptVia | RdRelayBinding | null = 'official-relay',
  ) => {
    const [local, remote] = memoryTransports()
    if (via === null) env.server.accept(remote)
    else if (typeof via === 'string') env.server.accept(remote, via)
    else env.server.acceptRdRelay(remote, via)
    const device = await connectDevice({
      transport: local,
      hostKey: env.hostKey.publicKey,
      key: env.deviceKey,
      hello: {
        protocol: { min: 1, max: PROTOCOL_VERSION },
        account: env.account,
        features,
        ...hello,
      },
    })
    expect(await device.first).toMatchObject({ type: 'welcome' })
    return device
  }
  const watch = async () => {
    const control = await connect()
    expect(await control.first).toMatchObject({ features: expect.arrayContaining(features) })
    await control.port.request('sessions.show', { sessionIds: [subscribe.sessionId] })
    await control.send(subscribe)
    const result = await vi.waitFor(
      () => {
        const message = control.messages.find((m) => (m as { state?: string }).state === 'ready')
        expect(message).toMatchObject({ ...status, viewerId: expect.any(String) })
        return message as { viewerId: string }
      },
      { interval: 5 },
    )
    return { control, viewerId: result.viewerId }
  }
  return { ...env, closed, commands, openComputerLive, openAgentPort, connect, watch }
}

async function openStream(lane: TestDevice, viewerId: string, ok: boolean, stream = 1) {
  await lane.send({
    type: 'lane.open',
    stream,
    target: { kind: 'core', service: 'computer-live' },
    meta: { v: 1, viewerId },
    initWindow: 262_144,
  })
  await vi.waitFor(
    () => {
      expect(lane.messages).toContainEqual(
        expect.objectContaining({ type: 'lane.ack', stream, ok }),
      )
    },
    { interval: 5 },
  )
}

describe('Computer live on a paired connection', () => {
  it('does not advertise a window service without an agent bridge', async () => {
    const env = await setup({ openComputerLive: undefined })
    const control = await env.connect()
    expect(((await control.first) as Welcome).features).not.toContain(COMPUTER_LIVE_FEATURE)
  })

  it('keeps old clients on the existing session protocol', async () => {
    const env = await setup()
    for (const offered of [[DATA_LANE_FEATURE], [COMPUTER_LIVE_FEATURE]]) {
      const control = await env.connect({ features: offered })
      expect(((await control.first) as Welcome).features).not.toContain(COMPUTER_LIVE_FEATURE)
      await control.port.request('sessions.show', { sessionIds: ['s'] })
      await control.send(subscribe)
      // A second RPC on this connection orders the check after the subscription.
      await control.port.request('sessions.show', { sessionIds: ['s'] })
      expect(env.openComputerLive).not.toHaveBeenCalled()
      expect(control.messages).not.toContainEqual(expect.objectContaining({ type: status.type }))
    }
  })

  it('checks visibility and ownership per connection even for the same paired device', async () => {
    const env = await setup()
    const { control, viewerId } = await env.watch()
    const other = await env.connect()
    await other.send(subscribe)
    await other.send({ type: 'computer.live.unsubscribe', viewerId })
    await other.port.request('sessions.show', { sessionIds: [] })
    expect(other.messages).toContainEqual(
      expect.objectContaining({
        type: 'computer.live.status',
        requestId: subscribe.requestId,
        reason: 'forbidden',
      }),
    )
    expect(env.openComputerLive).toHaveBeenCalledOnce()
    const livePortId = env.openAgentPort.mock.calls[0]![0].livePortId
    expect(livePortId).toBeTruthy()
    expect(env.openComputerLive).toHaveBeenCalledWith({
      deviceId: env.device.id,
      sessionId: 's',
      livePortId,
    })
    await control.send({ type: 'computer.live.renew', viewerId })
    await vi.waitFor(
      () => {
        const matching = control.messages.filter((m) => (m as { state?: string }).state === 'ready')
        expect(matching).toHaveLength(2)
        expect(matching[1]).toMatchObject({ ...status, viewerId })
      },
      { interval: 5 },
    )
    expect(env.closed).not.toHaveBeenCalled()
  })

  it('admits one negotiated direct stream and never starts capture over ordinary cloud relays', async () => {
    const env = await setup()
    const { viewerId } = await env.watch()
    for (const via of ['official-relay', 'main-relay', 'community-relay', null] as const) {
      const lane = await env.connect({ role: 'data' }, via)
      await openStream(lane, viewerId, false)
      expect(lane.streams.size).toBe(0)
    }
    const old = await env.connect({ role: 'data', features: [DATA_LANE_FEATURE] }, 'direct')
    await openStream(old, viewerId, false)
    expect(env.commands).not.toHaveBeenCalled()
    const direct = await env.connect({ role: 'data' }, 'direct')
    await openStream(direct, viewerId, true)
    await openStream(direct, viewerId, false, 3)
    await vi.waitFor(() => expect(env.commands).toHaveBeenCalledWith({ type: 'start' }), {
      interval: 5,
    })
    expect(env.commands).toHaveBeenCalledOnce()
  })

  it('discards an agent port that arrives after the viewer leaves the session', async () => {
    const [remote, agent] = memoryPorts()
    const pending = Promise.withResolvers<typeof remote>()
    const closed = vi.fn()
    agent.onClose(closed)
    const openComputerLive = vi.fn(() => pending.promise)
    const env = await setup({ openComputerLive })
    const control = await env.connect()
    await control.port.request('sessions.show', { sessionIds: ['s'] })
    await control.send(subscribe)
    await vi.waitFor(() => expect(openComputerLive).toHaveBeenCalledOnce(), { interval: 5 })
    await control.port.request('sessions.show', { sessionIds: [] })
    agent.send({ type: 'status', state: ready })
    pending.resolve(remote)
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce(), { interval: 5 })
    expect(control.messages).not.toContainEqual(expect.objectContaining(status))
  })

  it.each(['background', 'switch', 'unfocus', 'disconnect', 'unpair'])(
    'revokes the window on %s',
    async (action) => {
      const env = await setup()
      const { control } = await env.watch()
      if (action === 'background') await control.send({ type: 'pace', ms: BACKGROUND_PACE_MS })
      if (action === 'switch')
        await control.port.request('sessions.show', { sessionIds: ['other'] })
      if (action === 'unfocus')
        await control.port.request('sessions.show', { sessionIds: ['s'], focused: false })
      if (action === 'disconnect') control.close()
      if (action === 'unpair') await env.server.removeDevice(env.device.id)
      await vi.waitFor(() => expect(env.closed).toHaveBeenCalledOnce(), { interval: 5 })
    },
  )

  it('requires a new subscription after a live control connection is replaced', async () => {
    const env = await setup()
    const { control, viewerId } = await env.watch()
    const { resume } = (await control.first) as Welcome
    const next = await env.connect(
      {
        resume: { token: resume, received: control.received() },
        standby: 'keep',
      },
      'direct',
    )
    expect(await next.first).toMatchObject({ resumed: expect.any(Object) })
    await vi.waitFor(() => expect(env.closed).toHaveBeenCalledOnce(), { interval: 5 })
    await next.send({ type: 'computer.live.renew', viewerId })
    await next.port.request('sessions.show', { sessionIds: ['s'] })
    const lane = await env.connect({ role: 'data' }, 'direct')
    await openStream(lane, viewerId, false)
    expect(env.openComputerLive).toHaveBeenCalledOnce()
  })

  async function prepareWindow() {
    const env = await setup()
    const { control, viewerId } = await env.watch()
    const rd = {
      viewerId,
      regionId: 'test-node',
      generation: 17,
      purpose: COMPUTER_LIVE_FEATURE,
    } as const
    await control.send({ type: 'rd.prepare', ...rd })
    await vi.waitFor(
      () => expect(control.messages).toContainEqual({ type: 'rd.prepared', ...rd }),
      { interval: 5 },
    )
    const [offer] = env.server.rdRelay.candidates(rd)
    return { env, control, viewerId, rd, signal: offer!.abort.signal }
  }

  it.each(['prepared', 'claimed'])(
    'releases a %s window relay as soon as a direct stream wins',
    async (phase) => {
      const { env, viewerId, rd, signal } = await prepareWindow()
      const relay = phase === 'claimed' ? await env.connect({ role: 'data', rd }, rd) : null
      const cloud = await env.connect({ role: 'data' }, 'official-relay')
      await openStream(cloud, viewerId, false)
      expect(signal.aborted).toBe(false)

      const direct = await env.connect({ role: 'data' }, 'direct')
      await openStream(direct, viewerId, true)
      expect(signal.aborted).toBe(true)
      expect(env.server.rdRelay.candidates(rd)).toHaveLength(0)
      if (relay) await relay.closing
      expect(env.server.computerLive.owns(viewerId)).toBe(true)
      expect(env.closed).not.toHaveBeenCalled()
      expect(env.opens).toEqual([])
    },
  )

  it.each([
    ['claimed', 'drops'],
    ['claimed', 'moves'],
    ['open', 'drops'],
    ['open', 'moves'],
  ])('ends a dedicated window lane that is %s when its connection %s', async (phase, how) => {
    const { env, control, viewerId, rd, signal } = await prepareWindow()
    const lane = await env.connect({ role: 'data', rd }, rd)
    if (phase === 'open') await openStream(lane, viewerId, true)
    const { resume: token } = (await control.first) as Welcome
    if (how === 'drops') control.close()
    else {
      const resume = { token, received: control.received() }
      await env.connect({ resume, standby: 'keep' }, 'direct')
    }
    await lane.closing
    expect(signal.aborted).toBe(true)
    expect(env.server.online()).toHaveLength(how === 'drops' ? 0 : 1)
  })

  it('releases a dedicated window lane without opening the desktop plugin', async () => {
    const { env, control, viewerId, rd, signal } = await prepareWindow()
    const lane = await env.connect({ role: 'data', rd }, rd)
    await openStream(lane, viewerId, true)
    expect(signal.aborted).toBe(false)
    await control.send({ type: 'computer.live.unsubscribe', viewerId })
    await lane.closing
    await vi.waitFor(() => expect(env.closed).toHaveBeenCalledOnce(), { interval: 5 })
    expect(env.opens).toEqual([])
  })
})
