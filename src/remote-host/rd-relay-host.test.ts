import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PortChannel } from '@shared/port-channel'
import {
  REMOTE_DESKTOP_CONTROL_CHANNEL,
  REMOTE_DESKTOP_ID,
  REMOTE_DESKTOP_REPLACES_FEATURE,
  REMOTE_DESKTOP_VIDEO_CHANNEL,
  RemoteDesktopControlDecoder,
  encodeRemoteDesktopControlMessage,
} from '@shared/remote-desktop'
import type { LaneTarget } from '@shared/remote/data-lane'
import { generateKeyPair } from '@shared/remote/noise'
import { PROTOCOL_VERSION, type Welcome } from '@shared/remote/protocol'
import {
  RD_RELAY_FEATURE,
  parseRdRelayBinding,
  parseRdRelayPrepared,
  type RdRelayBinding,
} from '@shared/remote/rd-relay'
import { DataLaneRouter, type IncomingLaneRequest } from './data-lane'
import {
  bridgeRemoteDesktopDataLane,
  FAREWELL_MS,
  type OpenRemoteDesktopLanePort,
} from './device-remote-desktop'
import type { MediaConnection } from './rd-media/line'
import { RdRelayPreparations } from './rd-relay-preparations'
import type { AcceptVia, RemoteServerOptions } from './server'
import { connectDevice, type TestDevice } from './testing/device'
import { memoryPorts, memoryTransports } from './testing/memory'
import { setupRdRelayServer } from './testing/rd-relay'

const binding = { viewerId: 'rd_viewer', regionId: 'test-node', generation: 17 }
const prepare = { type: 'rd.prepare', ...binding }
const prepared = { type: 'rd.prepared', ...binding }
const data = { role: 'data', rd: binding }
const controlTarget: LaneTarget = {
  kind: 'plugin',
  pluginId: REMOTE_DESKTOP_ID,
  channel: REMOTE_DESKTOP_CONTROL_CHANNEL,
}
const videoTarget: LaneTarget = { ...controlTarget, channel: REMOTE_DESKTOP_VIDEO_CHANNEL }
const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  vi.useRealTimers()
  for (const close of cleanups.splice(0).reverse()) await close()
  vi.restoreAllMocks()
})

async function setup(options: Partial<RemoteServerOptions> = {}) {
  const env = await setupRdRelayServer(options)
  cleanups.push(env.close)
  const connect = async (
    dedicated: boolean,
    hello: Record<string, unknown> = {},
    key = env.deviceKey,
    {
      via = 'community-relay',
      pongs = true,
      media,
    }: { via?: AcceptVia; pongs?: boolean; media?: MediaConnection } = {},
  ) => {
    const [local, remote] = memoryTransports()
    // A node closes the host's end with 1000 once the device's end went.
    const relayed = {
      ...remote,
      onClose: (closed: (code?: number) => void) => remote.onClose(() => closed(1000)),
    }
    if (dedicated) env.server.acceptRdRelay(relayed, binding, media)
    else env.server.accept(remote, via)
    return connectDevice({
      transport: local,
      hostKey: env.hostKey.publicKey,
      key,
      pongs,
      received: (hello.resume as { received: number } | undefined)?.received,
      hello: {
        protocol: { min: 1, max: PROTOCOL_VERSION },
        features: [RD_RELAY_FEATURE],
        account: env.account,
        ...hello,
      },
    })
  }
  const reserve = async () => {
    const control = await connect(false)
    expect(await control.first).toMatchObject({
      type: 'welcome',
      features: expect.arrayContaining([RD_RELAY_FEATURE]),
    })
    await control.send(prepare)
    await received(control, prepared)
    return control
  }
  return { ...env, connect, reserve }
}

async function received(device: TestDevice, message: unknown): Promise<void> {
  await vi.waitFor(() => expect(device.messages).toContainEqual(message), { interval: 5 })
}

it.each(['ios', 'android', 'harmonyos', 'web', 'unknown'])(
  'advertises media on native data routes according to the paired %s identity',
  async (kind) => {
    const env = await setup({ remoteDesktopMedia: true })
    const key = await generateKeyPair()
    await env.server.options.devices.add({
      publicKey: Buffer.from(key.publicKey).toString('base64'),
      name: 'Viewer',
      kind,
      platform: 'Mobile',
      model: 'Test',
      account: env.account,
    })
    for (const via of ['direct', 'lan-direct', 'p2p', 'own-relay'] as const) {
      const lane = await env.connect(false, { role: 'data' }, key, { via })
      const welcome = (await lane.first) as Welcome
      expect(welcome.features.includes('remote-desktop-media'), via).toBe(
        kind !== 'web' && kind !== 'unknown' && via !== 'own-relay',
      )
      lane.close()
    }
  },
)

describe('Paired Remote Desktop relay admission', () => {
  const media: MediaConnection = {
    peers: {} as MediaConnection['peers'],
    stun: [],
    register: async () => null,
  }

  it.each([
    ['desktop', 'direct', true, true, true],
    ['desktop', 'direct', false, false, true],
    ['android', 'direct', true, true, false],
    ['ios', 'direct', false, false, false],
    ['desktop', 'own-relay', true, false, false],
    ['harmonyos', 'official-relay', true, false, false],
  ] as const)(
    'filters simultaneous media and files requests for %s on %s with media available %s',
    async (kind, acceptVia, available, capture, files) => {
      const router = new DataLaneRouter()
      const open = vi.fn<OpenRemoteDesktopLanePort>(async () => null)
      const off = bridgeRemoteDesktopDataLane(router, open, vi.fn(), undefined, () =>
        available ? media : null,
      )
      const meta = { viewerId: binding.viewerId, media: true, clipboardFiles: true }
      await router.dispatch({
        streamId: 1,
        target: controlTarget,
        device: { id: 'paired', name: 'Viewer', kind } as IncomingLaneRequest['device'],
        via: acceptVia === 'direct' ? 'direct' : 'relay',
        acceptVia,
        initWindow: 262_144,
        meta,
        accept: vi.fn(),
        reject: vi.fn(),
      })
      off()
      expect(open).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ meta: { ...meta, media: capture, clipboardFiles: files } }),
      )
    },
  )

  it.each([
    [true, true],
    [true, false],
    [false, true],
  ])('advertises media only with a capable node (%s) and library (%s)', async (udp, library) => {
    const env = await setup({ remoteDesktopMedia: library })
    await env.reserve()
    const lane = await env.connect(true, data, env.deviceKey, { media: udp ? media : undefined })
    const welcome = (await lane.first) as Welcome
    expect(welcome.features.includes('remote-desktop-media')).toBe(udp && library)
    await lane.send({
      type: 'lane.open',
      target: controlTarget,
      stream: 1,
      initWindow: 262_144,
      meta: { viewerId: binding.viewerId, media: true },
    })
    await received(lane, expect.objectContaining({ type: 'lane.ack', ok: true }))
    expect(env.opens[0]!.meta?.media).toBe(udp && library)
  })

  it('requires the same window subscription and purpose through preparation and claim', async () => {
    const register = vi.fn(async () => null)
    const env = await setup({ prepareRdRelay: register })
    const owner = { device: env.device, supportsRdRelay: true, helloAccount: env.account }
    const window = { ...binding, purpose: 'computer-live-v1' as const }
    const send = vi.fn()
    let visible = true
    const offers = new RdRelayPreparations(env.server.options, {
      owns: (id) => id === window.viewerId,
      allowed: (control, id) => control === owner && id === window.viewerId && visible,
      open: vi.fn(),
    })
    const refused = async (control: typeof owner, request: RdRelayBinding) => {
      await offers.prepare({}, control, request, send)
      expect(send).toHaveBeenLastCalledWith({ ...prepared, ...request, reason: 'forbidden' })
    }
    await refused(owner, binding)
    await refused({ ...owner }, window)
    await refused(owner, { ...window, viewerId: 'unknown' })
    expect(register).not.toHaveBeenCalled()
    const pending = refused(owner, window)
    visible = false
    await pending
    expect(offers.candidates(window)).toHaveLength(0)
    visible = true
    await offers.prepare({}, owner, window, send)
    expect(send).toHaveBeenLastCalledWith({ ...prepared, purpose: window.purpose })
    expect(parseRdRelayPrepared({ ...prepared, purpose: window.purpose })).toEqual({
      ...prepared,
      purpose: window.purpose,
    })
    expect(parseRdRelayPrepared({ ...prepared, purpose: 'unknown' })).toBeNull()
    offers.cancel(owner, binding)
    const candidates = offers.candidates(window)
    expect(candidates).toHaveLength(1)
    expect(offers.claim(candidates, env.device, binding, vi.fn(), vi.fn())).toBeNull()
    visible = false
    expect(offers.claim(candidates, env.device, window, vi.fn(), vi.fn())).toBeNull()
    offers.reset()
  })

  it('isolates one window stream from desktop, files, other viewers and repeated opens', async () => {
    const env = await setup()
    vi.useFakeTimers()
    const owner = { device: env.device, supportsRdRelay: true, helloAccount: env.account }
    const window = { ...binding, purpose: 'computer-live-v1' as const }
    const open = vi.fn((request: IncomingLaneRequest) => {
      request.accept()
    })
    const drop = vi.fn()
    let visible = true
    const offers = new RdRelayPreparations(env.server.options, {
      owns: () => true,
      allowed: (control) => control === owner && visible,
      open,
    })
    const session = {}
    const claim = async () => {
      await offers.prepare(session, owner, window, vi.fn())
      return offers.claim(offers.candidates(window), env.device, window, drop, vi.fn(), media)!
    }
    const lane = await claim()
    const request: IncomingLaneRequest = {
      streamId: 1,
      device: env.device,
      via: 'relay',
      acceptVia: 'rd-relay',
      viaOfficialRelay: true,
      target: { kind: 'core', service: 'computer-live' },
      initWindow: 262_144,
      meta: { v: 1, viewerId: window.viewerId },
      accept: vi.fn(),
      reject: vi.fn(),
    }
    expect(lane.router.resolve(controlTarget)).toBeNull()
    expect(lane.router.hasPlugin(REMOTE_DESKTOP_ID, 'rd/media')).toBe(false)
    expect(lane.router.resolve({ kind: 'core', service: 'file-transfer' })).toBeNull()
    await lane.router.dispatch({ ...request, acceptVia: 'official-relay' })
    await lane.router.dispatch({ ...request, meta: { v: 1, viewerId: 'other' } })
    await lane.router.dispatch({ ...request, viaMainRelay: true })
    visible = false
    await lane.router.dispatch(request)
    expect(open).not.toHaveBeenCalled()
    visible = true
    await lane.router.dispatch(request)
    await lane.router.dispatch({ ...request, streamId: 3 })
    expect(open).toHaveBeenCalledTimes(1)
    expect(request.accept).toHaveBeenCalledTimes(1)
    expect(request.reject).toHaveBeenCalledTimes(5)
    await vi.advanceTimersByTimeAsync(31_000)
    offers.cancelViewer({ ...owner }, window.viewerId)
    expect(drop).not.toHaveBeenCalled()
    offers.cancelViewer(owner, window.viewerId)
    expect(drop).toHaveBeenCalledOnce()
    lane.release('with its connection')
    expect(drop).toHaveBeenCalledOnce()
    // Unlike a desktop, it does not wait for the session's next connection.
    await claim()
    offers.move(session, null)
    expect(drop).toHaveBeenCalledTimes(2)
  })

  it('keeps addresses, route hints and credentials out of the binding', () => {
    expect(parseRdRelayBinding({ ...binding, url: 'https://example.test', token: 'fake' })).toEqual(
      binding,
    )
    for (const extra of [
      { regionId: 'main' },
      { regionId: '../other' },
      { generation: 0 },
      { generation: 1.5 },
      { generation: Number.MAX_SAFE_INTEGER + 1 },
      { viewerId: ' ' },
      { viewerId: 'v'.repeat(129) },
    ]) {
      expect(parseRdRelayBinding({ ...binding, ...extra })).toBeNull()
    }
    expect(parseRdRelayPrepared({ ...prepared, reason: 'unknown' })).toBeNull()
  })

  it('does not announce readiness until registration succeeds and drops cancelled work', async () => {
    const ready = Promise.withResolvers<null>()
    const register = vi.fn<(binding: RdRelayBinding, signal: AbortSignal) => Promise<null>>(
      () => ready.promise,
    )
    const env = await setup({ prepareRdRelay: register })
    const control = await env.connect(false)
    await control.first
    await control.send({ ...prepare, url: 'https://example.test', token: 'fake' })
    await control.send(prepare)
    await vi.waitFor(() => expect(register).toHaveBeenCalledTimes(1))
    const [actual, signal] = register.mock.calls[0]!
    expect(actual).toEqual(binding)
    expect(await (await env.connect(true, data)).answered).toBe(false)
    expect(control.messages).not.toContainEqual(prepared)
    await control.send({ type: 'rd.cancel', ...binding })
    await vi.waitFor(() => expect(signal.aborted).toBe(true))
    ready.resolve(null)
    expect(await (await env.connect(true, data)).answered).toBe(false)
    expect(control.messages).not.toContainEqual(prepared)
  })

  it('refuses non-negotiated or unauthorized requests and reports only the local reason', async () => {
    const register = vi.fn(async () => 'policy' as const)
    const env = await setup({ prepareRdRelay: register })
    const old = await env.connect(false, { features: [] })
    await old.first
    await old.send(prepare)
    await received(old, { ...prepared, reason: 'forbidden' })
    expect(register).not.toHaveBeenCalled()
    const control = await env.connect(false)
    await control.first
    await control.send(prepare)
    await received(control, { ...prepared, reason: 'policy' })
    expect(await (await env.connect(true, data)).answered).toBe(false)
  })

  it('leaves pending slots for other devices across control reconnects', async () => {
    const register = vi.fn(async () => null)
    const env = await setup({ prepareRdRelay: register })
    const other = await env.server.options.devices.add({
      publicKey: Buffer.from((await generateKeyPair()).publicKey).toString('base64'),
      name: 'Other',
      kind: 'desktop',
      platform: 'macOS',
      model: 'Test',
    })
    const relay = env.server.rdRelay
    const control = { device: env.device, supportsRdRelay: true, helloAccount: env.account }
    const answer = vi.fn()
    for (let i = 0; i < 8; i++) {
      await relay.prepare({}, control, { ...binding, viewerId: 'pending_' + i }, answer)
    }
    await relay.prepare({}, { ...control }, binding, answer)
    expect(answer).toHaveBeenLastCalledWith({ ...prepared, reason: 'failed' })
    expect(register).toHaveBeenCalledTimes(8)
    await relay.prepare({}, { ...control, device: other }, binding, answer)
    expect(answer).toHaveBeenLastCalledWith(prepared)
    relay.cancel(control, { ...binding, viewerId: 'pending_0' })
    await relay.prepare({}, control, { ...binding, viewerId: 'replacement' }, answer)
    expect(answer).toHaveBeenLastCalledWith({ ...prepared, viewerId: 'replacement' })
    relay.reset()
  })

  it('requires the paired device, dedicated socket, matching generation and data role', async () => {
    const env = await setup()
    const other = await generateKeyPair()
    await env.server.options.devices.add({
      publicKey: Buffer.from(other.publicKey).toString('base64'),
      name: 'Other viewer',
      kind: 'desktop',
      platform: 'macOS',
      model: 'Other',
    })
    await env.reserve()
    expect(await (await env.connect(true, data, other)).answered).toBe(false)
    expect(await (await env.connect(true, data, await generateKeyPair())).answered).toBe(false)
    for (const hello of [
      {},
      { role: 'data' },
      { ...data, role: 'control' },
      { ...data, features: [] },
      { ...data, account: 'another-account' },
      { ...data, rd: { ...binding, viewerId: 'other' } },
      { ...data, rd: { ...binding, generation: 18 } },
      { ...data, rd: { ...binding, regionId: 'other' } },
    ]) {
      expect(await (await env.connect(true, hello)).first).toMatchObject({ type: 'closing' })
    }
    expect(await (await env.connect(false, data)).first).toMatchObject({ type: 'closing' })
    expect(await (await env.connect(true, data)).first).toMatchObject({ type: 'welcome' })
    expect(await (await env.connect(true, data)).answered).toBe(false)
  })

  it('accepts only one ordered stream pair for this viewer and closes on stream end', async () => {
    const rpc = vi.fn(async () => memoryPorts()[0])
    const env = await setup({ openRemoteDesktopPort: rpc })
    const wildcard = vi.fn()
    env.server.dataLaneRouter.registerCore('file-transfer', wildcard)
    env.server.dataLaneRouter.registerPluginWildcard(wildcard)
    await env.reserve()
    const lane = await env.connect(true, data)
    expect(await lane.first).toMatchObject({ type: 'welcome', terminal: false, addresses: [] })
    const open = async (
      stream: number,
      target: LaneTarget,
      ok: boolean,
      viewerId = binding.viewerId,
      v = 1,
    ) => {
      await lane.send({
        type: 'lane.open',
        target,
        stream,
        initWindow: 262_144,
        meta: { viewerId, v, rdSessionId: 'forged' },
      })
      await received(lane, expect.objectContaining({ type: 'lane.ack', stream, ok }))
    }
    await lane.send({ type: 'request', id: 1, method: 'remoteDesktop.open', params: {} })
    await open(1, { kind: 'core', service: 'file-transfer' }, false)
    await open(3, { kind: 'plugin', pluginId: 'other', channel: 'rd/control' }, false)
    await open(5, videoTarget, false)
    await open(7, controlTarget, false, 'another')
    const clip = { ...controlTarget, channel: 'rd/clip' }
    const audio = { ...controlTarget, channel: 'rd/audio' }
    await open(9, controlTarget, true)
    await open(11, controlTarget, false)
    await open(13, videoTarget, false, 'another')
    await open(15, clip, false)
    await open(17, audio, false)
    await open(19, videoTarget, true)
    await open(21, videoTarget, false)
    await open(23, clip, false, 'another')
    await open(25, clip, false, binding.viewerId, 2)
    await open(27, audio, false, 'another')
    await open(29, clip, true)
    await open(31, audio, true)
    await open(33, clip, false)
    await lane.send({
      type: 'stream.cancel',
      stream: 29,
      error: { code: 'conflict', message: 'Interrupted frame' },
    })
    await open(35, clip, true)
    await lane.send({ type: 'stream.cancel', stream: 31 })
    await open(37, audio, true)
    await lane.send({ type: 'stream.end', stream: 37 })
    await received(lane, expect.objectContaining({ type: 'stream.cancel', stream: 37 }))
    await open(39, audio, true)
    await open(41, { ...controlTarget, channel: 'rd/other' }, false)
    await open(43, clip, false)
    expect(rpc).not.toHaveBeenCalled()
    expect(wildcard).not.toHaveBeenCalled()
    expect(env.opens.map((p) => p.channel)).toEqual([
      'rd/control',
      'rd/video',
      'rd/clip',
      'rd/audio',
      'rd/clip',
      'rd/audio',
      'rd/audio',
    ])
    expect(env.opens[0]!.rdSessionId).toBeTruthy()
    expect(env.opens[0]!.rdSessionId).not.toBe('forged')
    expect(env.opens[0]!.rdSessionId).toBe(env.opens[1]!.rdSessionId)
    await lane.send({ type: 'stream.cancel', stream: 9 })
    await lane.closing
    expect(await (await env.connect(true, data)).answered).toBe(false)
  })

  describe.each(['rd/clip', 'rd/audio'])('%s', (channel) => {
    it.each(['port', 'ack'])(
      'leaves the other lane openable and retries after a failed %s',
      async (failure) => {
        let attempts = 0
        const { lane } = await watch({
          openRemoteDesktopLanePort: async ({ channel: requested }) => {
            const fail = requested === channel && ++attempts === 1
            if (fail && failure === 'port') return null
            const [remote, main] = memoryPorts()
            main.send({
              type: 'lane.ack',
              ok: !fail,
              ...(fail && { error: { code: 'forbidden', message: 'Unavailable' } }),
            })
            return remote
          },
        })
        const other = channel === 'rd/clip' ? 'rd/audio' : 'rd/clip'
        for (const stream of [5, 7, 9]) {
          await lane.send({
            type: 'lane.open',
            target: { ...controlTarget, channel: stream === 7 ? other : channel },
            stream,
            initWindow: 32_768,
            meta: { viewerId: binding.viewerId, v: 1 },
          })
          await received(
            lane,
            expect.objectContaining({ type: 'lane.ack', stream, ok: stream !== 5 }),
          )
        }
        expect(attempts).toBe(2)
      },
    )
  })

  it.each(['logout', 'unpair', 'withdrawal'])('releases on %s', async (cause) => {
    const register = vi.fn<(binding: RdRelayBinding, signal: AbortSignal) => Promise<null>>(
      async () => null,
    )
    const env = await setup({ prepareRdRelay: register })
    await env.reserve()
    const lane = await env.connect(true, data)
    await lane.first
    if (cause === 'logout') {
      env.server.options.account = () => null
      env.server.accountChanged()
    } else if (cause === 'unpair') await env.server.removeDevice(env.device.id)
    else env.server.resetRdRelay()
    await lane.closing
    expect(register.mock.calls[0]![1].aborted).toBe(true)
  })

  it('drops only viewers of the withdrawn registration', async () => {
    const env = await setup()
    const control = await env.reserve()
    const lane = await env.connect(true, data)
    expect(await lane.first).toMatchObject({ type: 'welcome' })
    const second = { ...binding, viewerId: 'viewer_b', regionId: 'second' }
    await control.send({ type: 'rd.prepare', ...second })
    await received(control, { type: 'rd.prepared', ...second })
    env.server.resetRdRelay(binding)
    await lane.closing
    expect(env.server.rdRelay.candidates(second)).toHaveLength(1)
    env.server.resetRdRelay(second)
    expect(env.server.rdRelay.candidates(second)).toHaveLength(0)
  })

  it('expires an unused reservation and releases its registration', async () => {
    const register = vi.fn<(binding: RdRelayBinding, signal: AbortSignal) => Promise<null>>(
      async () => null,
    )
    const env = await setup({ prepareRdRelay: register })
    vi.useFakeTimers()
    const control = { device: env.device, supportsRdRelay: true, helloAccount: env.account }
    await env.server.rdRelay.prepare({}, control, binding, () => {})
    await vi.advanceTimersByTimeAsync(31_000)
    expect(register.mock.calls[0]![1].aborted).toBe(true)
    expect(env.server.rdRelay.candidates(binding)).toHaveLength(0)
  })

  it('does not reuse an accepted socket for a later preparation of the same id', async () => {
    const env = await setup()
    const control = await env.reserve()
    const [local, remote] = memoryTransports()
    env.server.acceptRdRelay(remote, binding)
    await control.send({ type: 'rd.cancel', ...binding })
    await control.send(prepare)
    await vi.waitFor(() => expect(control.messages).toEqual([prepared, prepared]))
    const stale = await connectDevice({
      transport: local,
      hostKey: env.hostKey.publicKey,
      key: env.deviceKey,
      hello: { ...data, account: env.account, features: [RD_RELAY_FEATURE] },
    })
    expect(await stale.answered).toBe(false)
    expect(await (await env.connect(true, data)).first).toMatchObject({ type: 'welcome' })
  })
})

/** Waits as long as a test may take, so a busy machine fails none. */
const patiently = { interval: 5, timeout: 4_000 }

/** A desktop watched over the node: its session, its own lane, and main's ends of both streams. */
async function watch(options: Partial<RemoteServerOptions> = {}, pongs = true) {
  const streams = [
    [1, controlTarget],
    [3, videoTarget],
  ] as const
  const log: string[] = []
  const main: PortChannel[] = []
  const agents: PortChannel[] = []
  const fromDevice: Uint8Array[][] = [[], []]
  const clock = { now: 1_000_000 }
  let signal: AbortSignal | undefined
  const env = await setup({
    log: (_level, message) => void log.push(message),
    now: () => clock.now,
    prepareRdRelay: async (_binding, aborted) => {
      signal ??= aborted
      return null
    },
    openAgentPort: async () => {
      const [remote, agent] = memoryPorts()
      agents.push(agent)
      return remote
    },
    openRemoteDesktopLanePort: async () => {
      const [remote, end] = memoryPorts()
      const bytes = fromDevice[main.push(end) - 1]!
      end.onMessage((raw) => {
        const { type, data } = raw as { type: string; data: Uint8Array }
        if (type === 'lane.data') bytes.push(data)
      })
      end.send({ type: 'lane.ack', ok: true })
      return remote
    },
    ...options,
  })
  const control = await env.reserve()
  const lane = await env.connect(true, data, env.deviceKey, { pongs })
  expect(await lane.first).toMatchObject({ type: 'welcome' })
  for (const [stream, target] of streams) {
    const { viewerId } = binding
    await lane.send({ type: 'lane.open', target, stream, initWindow: 262_144, meta: { viewerId } })
    await received(lane, expect.objectContaining({ type: 'lane.ack', stream, ok: true }))
  }
  clock.now += 25_000

  let mark = 0
  /** Something crosses both streams in both directions, so the picture is open. */
  const flows = async () => {
    const sent = Uint8Array.of(++mark)
    for (const [i, [stream]] of streams.entries()) {
      main[i]!.send({ type: 'lane.data', data: sent })
      await lane.sendBytes(stream, sent)
    }
    await vi.waitFor(() => {
      for (const [i, [stream]] of streams.entries()) {
        expect(lane.streams.get(stream)?.parts.at(-1)).toEqual(sent)
        expect(fromDevice[i]!.at(-1)).toEqual(sent)
      }
    }, patiently)
    expect(signal!.aborted).toBe(false)
  }
  /** The picture closed, and its one line in the log says who closed it and why. */
  const ended = async (why: string) => {
    await vi.waitFor(() => expect(signal!.aborted, 'still open').toBe(true), patiently)
    await lane.closing
    expect(log.filter((line) => line.startsWith('Data lane: rd-relay closed'))).toEqual([
      `Data lane: rd-relay closed ${why}, watched 25 s`,
    ])
  }
  const drop = async (connection = control) => {
    connection.close()
    await vi.waitFor(() => expect(env.server.online()).toEqual([]), patiently)
  }
  const token = async (from: TestDevice) => ((await from.first) as Welcome).resume
  const resume = async (from = control, hello: Record<string, unknown> = {}) => {
    const next = await env.connect(
      false,
      { resume: { token: await token(from), received: from.received() }, ...hello },
      env.deviceKey,
      { via: 'direct' },
    )
    expect(await next.first).toMatchObject({ type: 'welcome', resumed: expect.any(Object) })
    return next
  }
  const join = async (hello: Record<string, unknown> = {}) => {
    const standby = await env.connect(false, {
      resume: { token: await token(control), received: 0 },
      standby: 'join',
      ...hello,
    })
    expect(await standby.first).toEqual({ type: 'standby' })
    return standby
  }
  const promote = async (standby: TestDevice) => {
    await standby.send({ type: 'standby.promote', received: control.received() })
    await received(standby, expect.objectContaining({ type: 'welcome' }))
    return standby
  }
  const open = () => !signal!.aborted
  return {
    env,
    log,
    main,
    agents,
    control,
    lane,
    fromDevice,
    open,
    flows,
    ended,
    drop,
    token,
    resume,
    join,
    promote,
  }
}

type Watched = Awaited<ReturnType<typeof watch>>

describe('an open picture while its session changes connection', () => {
  const withdrawn = 'by this computer (authorization withdrawn)'

  const moves: Record<string, (t: Watched) => Promise<TestDevice>> = {
    'comes back after a drop': async (t) => {
      await t.drop()
      await t.flows()
      return t.resume()
    },
    'comes back twice': async (t) => {
      await t.drop()
      const next = await t.resume()
      await t.flows()
      await t.drop(next)
      await t.flows()
      return t.resume(next)
    },
    'comes back before the drop is noticed': (t) => t.resume(),
    'moves to another path': (t) => t.resume(t.control, { standby: 'keep' }),
    'falls back to its standby after a drop': async (t) => {
      const standby = await t.join()
      await t.drop()
      await t.flows()
      return t.promote(standby)
    },
    'changes to its standby': async (t) => t.promote(await t.join()),
  }
  it.each(Object.keys(moves))('stays open when the session %s', async (move) => {
    const t = await watch()
    const next = await moves[move]!(t)
    await t.flows()
    // The connection it left no longer speaks for it, and the one it is on now does.
    await t.control.send({ type: 'rd.cancel', ...binding }).catch(() => {})
    await t.flows()
    await next.send({ type: 'rd.cancel', ...binding })
    await t.ended('by the device (canceled)')
    const lines = t.log.join('\n')
    for (const secret of [t.env.account, await t.token(t.control), 'relay.example.test']) {
      expect(lines).not.toContain(secret)
    }
  })

  it('closes with a session that does not come back in time', async () => {
    const t = await watch({ resumeMs: 50 })
    t.control.close()
    await t.ended('by this computer (session did not come back)')
  })

  const revocations: Record<string, [(t: Watched) => unknown, string]> = {
    'the device is unpaired': [(t) => t.env.server.removeDevice(t.env.device.id), withdrawn],
    'the device is approved anew': [
      ({ env }) => env.server.addDevice({ ...env.device, name: 'Viewer again' }),
      withdrawn,
    ],
    'the device comes back with another account': [
      async (t) => {
        const resume = { token: await t.token(t.control), received: t.control.received() }
        const other = await t.env.connect(false, { resume, account: 'another-account' })
        expect(await other.first).toEqual({ type: 'closing', reason: 'other_account' })
      },
      withdrawn,
    ],
    'the device comes back signed out': [
      async (t) => {
        const other = await t.env.connect(false, { account: undefined })
        expect(await other.first).toMatchObject({ type: 'welcome' })
      },
      withdrawn,
    ],
    'the host signs out': [
      ({ env }) => {
        env.server.options.account = () => null
        env.server.accountChanged()
      },
      withdrawn,
    ],
    'the host changes account': [
      ({ env }) => {
        env.server.options.account = () => 'another-account'
        env.server.accountChanged()
      },
      withdrawn,
    ],
    'the relay or its node is withdrawn': [(t) => t.env.server.resetRdRelay(binding), withdrawn],
    'remote desktop is turned off': [
      ({ main }) => {
        main[0]!.send({ type: 'lane.close' })
        main[0]!.close()
      },
      'by this computer (canceled here)',
    ],
    'the session is closed': [(t) => t.agents[0]!.close(), 'by this computer (unavailable)'],
    'remote access is turned off': [
      (t) => t.env.server.stop('remote_off'),
      'by this computer (remote_off)',
    ],
    'the device ends a stream': [
      (t) => t.lane.send({ type: 'stream.cancel', stream: 3 }),
      'by the device (stream closed)',
    ],
    'the device leaves the node': [(t) => t.lane.close(), 'by the device (node code 1000)'],
  }
  it.each(Object.keys(revocations))('closes at once while it waits when %s', async (cause) => {
    const t = await watch()
    await t.drop()
    await t.flows()
    const [revoke, why] = revocations[cause]!
    await revoke(t)
    await t.ended(why)
  })

  it.each<[string, (t: Watched) => Promise<unknown>]>([
    ['without an account', (t) => t.resume(t.control, { account: undefined })],
    ['without the relay feature', (t) => t.resume(t.control, { features: [] })],
    [
      'on a standby without an account',
      async (t) => t.promote(await t.join({ account: undefined })),
    ],
  ])('closes when its session goes on %s', async (_how, goOn) => {
    const t = await watch()
    await t.flows()
    await goOn(t)
    await t.ended(withdrawn)
  })

  it('goes by the account of its own connection while it has one', async () => {
    const t = await watch()
    for (const account of [undefined, 'another-account']) {
      await (
        await t.env.connect(false, { account })
      ).first
      await t.flows()
    }
  })

  it.each(['another session of the device', 'another device'])(
    'cannot be taken, canceled or prepared again by %s',
    async (who) => {
      const t = await watch()
      const { server, deviceKey } = t.env
      const resume = { token: await t.token(t.control), received: 0 }
      const theirs = who === 'another device' ? await generateKeyPair() : deviceKey
      if (theirs !== deviceKey) {
        await server.options.devices.add({
          publicKey: Buffer.from(theirs.publicKey).toString('base64'),
          name: 'Other viewer',
          kind: 'desktop',
          platform: 'macOS',
          model: 'Other',
        })
      }
      await t.drop()
      // Even another device that learned the token gets a session of its own.
      const other = await t.env.connect(false, theirs === deviceKey ? {} : { resume }, theirs)
      expect(await other.first).not.toHaveProperty('resumed')
      await other.send({ type: 'rd.cancel', ...binding })
      await other.send(prepare)
      await received(other, { ...prepared, reason: 'forbidden' })
      expect(await (await t.env.connect(true, data, theirs)).answered).toBe(false)
      await t.flows()
      // It ends with the session that opened it, not with theirs.
      t.agents[0]!.close()
      await t.ended('by this computer (unavailable)')
      expect(server.online()).toHaveLength(1)
    },
  )

  it.each(['drops', 'moves'])('gives up what is only prepared when it %s', async (how) => {
    let signal: AbortSignal | undefined
    const env = await setup({
      prepareRdRelay: async (_binding, aborted) => {
        signal = aborted
        return null
      },
    })
    const control = await env.reserve()
    const { resume: token } = (await control.first) as Welcome
    const resume = { token, received: control.received() }
    if (how === 'drops') control.close()
    else await env.connect(false, { resume, standby: 'keep' })
    await vi.waitFor(() => expect(signal!.aborted).toBe(true), patiently)
    expect(env.server.rdRelay.candidates(binding)).toHaveLength(0)
  })

  it('gives way to the next picture the session prepares on its new connection', async () => {
    const t = await watch()
    await t.drop()
    const next = await t.resume()
    await t.flows()
    const again = { ...binding, viewerId: 'rd_again' }
    await next.send({ type: 'rd.prepare', ...again })
    await t.ended('by this computer (replaced by a newer picture)')
    await received(next, { type: 'rd.prepared', ...again })
  })

  it('says in the log when the device went silent', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const t = await watch({}, false)
    await vi.advanceTimersByTimeAsync(30_000)
    await t.ended('by this computer (device stopped answering)')
  })
})

describe('a picture this computer refuses', () => {
  const error = {
    code: 'forbidden',
    message: 'Disconnected',
    data: { reason: 'rd_owner_disconnected', errorReason: 'owner_disconnected' },
  }
  const refuse = async () => {
    let signal!: AbortSignal
    const metas: unknown[] = []
    const env = await setup({
      prepareRdRelay: async (_binding, aborted) => {
        signal = aborted
        return null
      },
      openRemoteDesktopLanePort: async ({ meta }) => {
        metas.push(meta)
        const [remote, main] = memoryPorts()
        main.send({ type: 'lane.ack', ok: false, error })
        return remote
      },
    })
    const control = await env.reserve()
    expect(await control.first).toMatchObject({
      features: expect.arrayContaining([REMOTE_DESKTOP_REPLACES_FEATURE]),
    })
    const lane = await env.connect(true, data)
    await lane.first
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const meta = { viewerId: binding.viewerId, replaces: 'rd_before' }
    const open = { type: 'lane.open', target: controlTarget, stream: 1, initWindow: 262_144, meta }
    await lane.send(open)
    const ack = { type: 'lane.ack', stream: 1, ok: false, error }
    await vi.waitFor(() => expect(lane.messages).toContainEqual(ack), { interval: 1 })
    expect(metas).toEqual([meta])
    return { lane, open: () => !signal.aborted }
  }

  it('stays until the device has heard why', async () => {
    const t = await refuse()
    // The node drops what it still queues once this computer closes.
    await vi.advanceTimersByTimeAsync(100)
    expect(t.open()).toBe(true)
    t.lane.close()
    await vi.advanceTimersByTimeAsync(10)
    expect(t.open()).toBe(false)
  })

  it('closes in time when the device does not', async () => {
    const t = await refuse()
    await vi.advanceTimersByTimeAsync(FAREWELL_MS + 100)
    await vi.waitFor(() => expect(t.open()).toBe(false), { interval: 1 })
  })
})

describe('a picture this computer ends itself', () => {
  const here = 'by this computer (canceled here)'
  const goodbye = { type: 'session.closed', viewerId: binding.viewerId, reason: 'kicked_by_owner' }

  /** Main's side of ending a viewer: it says so, then closes both streams without waiting. */
  const end = ({ main }: Watched, order: readonly number[] = [1, 0]) => {
    const data = encodeRemoteDesktopControlMessage(goodbye as never)
    main[0]!.send({ type: 'lane.data', data })
    for (const i of order) {
      main[i]!.send({ type: 'lane.close', error: { code: 'unavailable', message: 'Closed' } })
      main[i]!.close()
    }
  }
  const heard = ({ lane }: Watched): unknown[] => {
    const decoder = new RemoteDesktopControlDecoder()
    return (lane.streams.get(1)?.parts ?? []).flatMap((part) => {
      const decoded = decoder.push(part)
      return decoded.ok ? decoded.messages : []
    })
  }
  /** The device takes no more control bytes, so the goodbye cannot leave this computer. */
  const stuck = async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true })
    const t = await watch()
    t.main[0]!.send({ type: 'lane.data', data: new Uint8Array(262_144) })
    await vi.waitFor(() => expect(t.lane.streams.get(1)?.received).toBe(262_144), patiently)
    const since = Date.now()
    end(t)
    await vi.advanceTimersByTimeAsync(100)
    return { t, since }
  }

  /** The device has the goodbye, while the clock stands still but for what a message takes. */
  const told = async (order?: readonly number[]) => {
    const t = await watch()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const since = Date.now()
    end(t, order)
    await vi.waitFor(() => expect(heard(t)).toEqual([goodbye]), { interval: 1, timeout: 4_000 })
    return { t, since }
  }

  it.each([
    ['picture', [1, 0]],
    ['control', [0, 1]],
  ] as const)('tells the device why, which then closes it, %s first', async (_first, order) => {
    const { t } = await told(order)
    // The goodbye left this computer, yet the node may still hold it: only the device can tell.
    await vi.advanceTimersByTimeAsync(100)
    expect(t.open()).toBe(true)
    // A viewer told of a closed stream first would take it for a lost connection.
    expect(t.lane.cancels).toEqual([])
    t.lane.close()
    await vi.advanceTimersByTimeAsync(10)
    expect(t.open()).toBe(false)
    await t.ended(here)
  })

  it('closes in time when the device heard and does not', async () => {
    const { t, since } = await told()
    // Main's messages take a moment to get here, and the wait begins with them.
    await vi.advanceTimersByTimeAsync(since + FAREWELL_MS - 10 - Date.now())
    expect(t.open()).toBe(true)
    await vi.advanceTimersByTimeAsync(20)
    expect(t.open()).toBe(false)
    await t.ended(here)
  })

  it('closes in time when the device takes nothing', async () => {
    const { t, since } = await stuck()
    expect(t.open()).toBe(true)
    await vi.advanceTimersByTimeAsync(Math.max(0, since + FAREWELL_MS + 100 - Date.now()))
    expect(t.open()).toBe(false)
    await t.ended(here)
    expect(t.lane.streams.get(1)!.received).toBe(262_144)
  })

  it.each<[string, (t: Watched) => unknown]>([
    ['the relay is withdrawn', ({ env }) => env.server.resetRdRelay(binding)],
    ['the device is unpaired', ({ env }) => env.server.removeDevice(env.device.id)],
    [
      'the host changes account',
      ({ env }) => {
        env.server.options.account = () => 'another-account'
        env.server.accountChanged()
      },
    ],
    ['remote access is turned off', ({ env }) => env.server.stop('remote_off')],
    ['the session is closed', ({ agents }) => agents[0]!.close()],
  ])('does not wait once %s', async (_cause, revoke) => {
    const { t } = await stuck()
    expect(t.open()).toBe(true)
    // This drops the timers there were, so only the revocation can close it.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    void revoke(t)
    await vi.advanceTimersByTimeAsync(5)
    for (let i = 0; i < 200 && t.open(); i++) await new Promise((next) => setImmediate(next))
    expect(t.open()).toBe(false)
  })

  it('takes no more input or picture while it says goodbye', async () => {
    const t = await watch()
    t.main[1]!.send({ type: 'lane.data', data: new Uint8Array(262_144 + 100) })
    await vi.waitFor(() => expect(t.lane.streams.get(3)?.received).toBe(262_144), patiently)
    // Main's two ports are not ordered between them, so the picture's close can come first.
    t.main[1]!.send({ type: 'lane.close' })
    await new Promise((next) => setTimeout(next, 50))
    expect(t.open()).toBe(true)
    await t.lane.send({ type: 'lane.credit', stream: 3, addBytes: 1000 })
    await t.lane.sendBytes(1, Uint8Array.of(9))
    await t.ended(here)
    expect(t.fromDevice[0]).toEqual([])
    expect(t.lane.streams.get(3)!.received).toBe(262_144)
  })
})
