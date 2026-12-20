import { afterEach, describe, expect, it, vi } from 'vitest'
import { REMOTE_DESKTOP_PLUGIN_ID } from '@shared/native-plugins'
import {
  REMOTE_DESKTOP_CONTROL_CHANNEL,
  REMOTE_DESKTOP_VIDEO_CHANNEL,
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
import type { IncomingLaneRequest } from './data-lane'
import { RdRelayPreparations } from './rd-relay-preparations'
import type { RemoteServerOptions } from './server'
import { connectDevice, type TestDevice } from './testing/device'
import { memoryPorts, memoryTransports } from './testing/memory'
import { setupRdRelayServer } from './testing/rd-relay'

const binding = { viewerId: 'rd_viewer', regionId: 'test-node', generation: 17 }
const prepare = { type: 'rd.prepare', ...binding }
const prepared = { type: 'rd.prepared', ...binding }
const data = { role: 'data', rd: binding }
const controlTarget: LaneTarget = {
  kind: 'plugin',
  pluginId: REMOTE_DESKTOP_PLUGIN_ID,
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
  ) => {
    const [local, remote] = memoryTransports()
    if (dedicated) env.server.acceptRdRelay(remote, binding)
    else env.server.accept(remote, 'community-relay')
    return connectDevice({
      transport: local,
      hostKey: env.hostKey.publicKey,
      key,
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

describe('Paired Remote Desktop relay admission', () => {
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
      await offers.prepare(control, request, send)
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
    await offers.prepare(owner, window, send)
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
    await offers.prepare(owner, window, vi.fn())
    const lane = offers.claim(offers.candidates(window), env.device, window, drop, vi.fn())!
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
    lane.release()
    expect(drop).toHaveBeenCalledOnce()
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
      await relay.prepare(control, { ...binding, viewerId: 'pending_' + i }, answer)
    }
    await relay.prepare({ ...control }, binding, answer)
    expect(answer).toHaveBeenLastCalledWith({ ...prepared, reason: 'failed' })
    expect(register).toHaveBeenCalledTimes(8)
    await relay.prepare({ ...control, device: other }, binding, answer)
    expect(answer).toHaveBeenLastCalledWith(prepared)
    relay.cancel(control, { ...binding, viewerId: 'pending_0' })
    await relay.prepare(control, { ...binding, viewerId: 'replacement' }, answer)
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
    ) => {
      await lane.send({
        type: 'lane.open',
        target,
        stream,
        initWindow: 262_144,
        meta: { viewerId, rdSessionId: 'forged' },
      })
      await received(lane, expect.objectContaining({ type: 'lane.ack', stream, ok }))
    }
    await lane.send({ type: 'request', id: 1, method: 'remoteDesktop.open', params: {} })
    await open(1, { kind: 'core', service: 'file-transfer' }, false)
    await open(3, { kind: 'plugin', pluginId: 'other', channel: 'rd/control' }, false)
    await open(5, videoTarget, false)
    await open(7, controlTarget, false, 'another')
    await open(9, controlTarget, true)
    await open(11, controlTarget, false)
    await open(13, videoTarget, false, 'another')
    await open(15, videoTarget, true)
    await open(17, videoTarget, false)
    expect(rpc).not.toHaveBeenCalled()
    expect(wildcard).not.toHaveBeenCalled()
    expect(env.opens.map((p) => p.channel)).toEqual(['rd/control', 'rd/video'])
    expect(env.opens[0]!.rdSessionId).toBeTruthy()
    expect(env.opens[0]!.rdSessionId).not.toBe('forged')
    expect(env.opens[0]!.rdSessionId).toBe(env.opens[1]!.rdSessionId)
    await lane.send({ type: 'stream.cancel', stream: 9 })
    await lane.closing
    expect(await (await env.connect(true, data)).answered).toBe(false)
  })

  it('invalidates the old data socket when the control channel resumes', async () => {
    const env = await setup()
    const control = await env.reserve()
    const lane = await env.connect(true, data)
    await lane.first
    const { resume } = (await control.first) as Welcome
    const next = await env.connect(false, {
      resume: { token: resume, received: control.received() },
      standby: 'keep',
    })
    expect(await next.first).toMatchObject({ type: 'welcome', resumed: expect.any(Object) })
    await lane.closing
    expect(await (await env.connect(true, data)).answered).toBe(false)
  })

  it.each(['logout', 'unpair', 'withdrawal', 'disconnect'])('releases on %s', async (cause) => {
    const register = vi.fn<(binding: RdRelayBinding, signal: AbortSignal) => Promise<null>>(
      async () => null,
    )
    const env = await setup({ prepareRdRelay: register })
    const control = await env.reserve()
    const lane = await env.connect(true, data)
    await lane.first
    if (cause === 'logout') {
      env.server.options.account = () => null
      env.server.accountChanged()
    } else if (cause === 'unpair') await env.server.removeDevice(env.device.id)
    else if (cause === 'withdrawal') env.server.resetRdRelay()
    else control.close()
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
    await env.server.rdRelay.prepare(control, binding, () => {})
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
