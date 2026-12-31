import { X509Certificate } from 'node:crypto'
import { getEventListeners } from 'node:events'
import https from 'node:https'
import type { NetworkInterfaceInfo } from 'node:os'
import type { Socket } from 'node:net'
import { describe, expect, it, vi, onTestFinished } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import { RD_RELAY_FEATURE, type RdRelayGrant } from '@shared/remote/rd-relay'
import { importRelayKey, relayHostId, signInText, verifyRelaySignature } from '@shared/remote/relay'
import type { Transport } from '@shared/remote/transport'
import {
  encodeRemoteDesktopVideoFrame,
  encodeRemoteDesktopControlMessage,
  parseRemoteDesktopViewerControl,
  RemoteDesktopControlDecoder,
  type RemoteDesktopBinaryViewerOpenParams,
  type RemoteDesktopViewerInbound,
} from '@shared/remote-desktop'
import type { PortChannel } from '@shared/port-channel'
import vector from '@shared/remote/rd-relay-vectors.json'
import type { HostClientOptions } from './client'
import { systemClock } from './rd-media/line'
import type { RegisterUdp } from './rd-relay-udp'
import { ClientDataLane } from './data-lane'
import { RdRelay, RdRelayFailure } from './rd-relay'
import { registrationLost } from './rd-relay-preparations'
import * as relayNet from './relay-net'
import { attachRemoteDesktopViewerPort } from './rd-viewer-bridge'
import { selfSigned } from './testing/certificate'
import { memoryPorts, memoryTransports } from './testing/memory'
import { mediaNode } from './testing/rd-udp'
import { setupRdRelayClient, setupRdRelayServer } from './testing/rd-relay'

const generation = 2 ** 40 + 5
const nonce = 'test_nonce_for_a_challenge'
const ticket = 'single_use_join_token'
const frameNumbered = (seq: number, kind: 'config' | 'key' = 'key'): Uint8Array =>
  encodeRemoteDesktopVideoFrame({
    kind,
    displayIndex: 0,
    cursorIncluded: false,
    hardwareEncoded: true,
    seq,
    timestampUs: 1_000,
    width: 640,
    height: 480,
    payload: Uint8Array.of(7, 11, 13),
  })
const frame = frameNumbered(1)

// A local issuer and pinned TLS listener. The listener sees only encrypted frames.
// Simulate legacy protocol support independently of the catalog returned to each login.
type Peer = 'legacy-old' | 'legacy-marked' | 'current-old' | 'current-marked'
const peers: Peer[] = ['legacy-old', 'legacy-marked', 'current-old', 'current-marked']

async function setup(
  hostMode: Peer = 'current-marked',
  viewerMode: Peer = 'current-marked',
  options: Partial<HostClientOptions> = {},
  missed?: () => Transport,
) {
  const key = await importRelayKey(new Uint8Array(32).fill(1))
  const id = await relayHostId(key.publicKey)
  const path = '/v1/rd/hosts/' + id
  const credentials = selfSigned()
  const paths: string[] = []
  const messages: { type: string; token: string; signature?: string }[] = []
  const udp = {
    supported: false,
    node: undefined as Awaited<ReturnType<typeof mediaNode>> | undefined,
    answer: 'register' as 'register' | 'refuse' | 'silent',
    keys: 0,
    register: undefined as RegisterUdp | undefined,
    messages: [] as unknown[],
    reply: (port?: number) => accepted?.send(JSON.stringify({ type: 'udp', port })),
  }
  const policy = { supported: true, redirect: false, code: 0, retry: false, unanswered: 0 }
  const held: { info?: Promise<void> } = {}
  const lines: { path: string; line: Socket }[] = []
  const server = https.createServer(credentials, async (req, res) => {
    paths.push(req.url!)
    lines.push({ path: req.url!, line: req.socket })
    await held.info
    if (policy.redirect) {
      res.writeHead(302, { Location: '/redirected' })
      return res.end()
    }
    res.end(
      JSON.stringify({
        relay: 'yuyu',
        protocol: 1,
        features: policy.supported
          ? [RD_RELAY_FEATURE, ...(udp.supported ? ['rd-udp-v1'] : [])]
          : [],
      }),
    )
  })
  const sockets = new WebSocketServer({ server })
  let registration: WebSocket | undefined
  let viewer: WebSocket | undefined
  let accepted: WebSocket | undefined
  let bytes = 0
  sockets.on('connection', (ws, req) => {
    paths.push(req.url!)
    lines.push({ path: req.url!, line: req.socket })
    ws.on('error', () => {})
    if (req.url === path) {
      registration = ws
      ws.send(JSON.stringify({ type: 'challenge', nonce }))
    } else if (req.url === path + '/connect') viewer = ws
    else if (req.url === path + '/accept/' + ticket && viewer) {
      const paired = viewer
      const unanswered = policy.unanswered-- > 0
      // Nor does the node hear the device any more, not even that it leaves.
      if (unanswered) paired.pause()
      accepted = ws
      ws.on('close', () => paired.close())
      paired.on('close', () => ws.close())
      ws.on('message', (data, binary) => {
        if (!binary) {
          const request = JSON.parse(data.toString())
          udp.messages.push(request)
          if (udp.answer === 'refuse') udp.reply()
          else if (udp.node && udp.answer !== 'silent') udp.reply(udp.node.register(request))
        }
        if (binary && !unanswered) {
          bytes += Buffer.byteLength(data.toString())
          paired.send(data)
        }
      })
      paired.on('message', (data, binary) => {
        if (binary) ws.send(data)
      })
      paired.send(JSON.stringify({ type: 'joined' }))
      return
    } else return ws.close(4404)
    ws.on('message', (data, binary) => {
      if (binary) return
      if (data.toString() === 'ping') return ws.send('pong')
      const msg = JSON.parse(data.toString())
      messages.push(msg)
      if (msg.type === 'sign-in') ws.send(JSON.stringify({ type: 'ready' }))
      if (msg.type === 'connect') {
        if (policy.code) {
          ws.close(policy.code)
          if (policy.retry) policy.code = 0
        } else registration?.send(JSON.stringify({ type: 'incoming', token: ticket }))
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No listener')
  const url = 'https://127.0.0.1:' + address.port
  const pin = relayNet.certificatePin(new X509Certificate(credentials.cert))
  const issue = (family: string, keyId = 'k1', regionId = vector.regionId): RdRelayGrant => {
    const now = Date.now()
    const expiresAt = now + 3_600_000
    const claims = {
      k: keyId,
      n: regionId,
      a: vector.a,
      f: family,
      rd: generation,
      i: now,
      e: expiresAt,
    }
    const token =
      'kr2.' +
      Buffer.from(JSON.stringify(claims)).toString('base64url') +
      '.' +
      Buffer.alloc(64).toString('base64url')
    return {
      id: regionId,
      url,
      pin,
      name: 'Bluebird',
      generation,
      maxStreams: 3,
      token,
      expiresAt,
      account: vector.a,
      family,
    }
  }
  const grants = { viewer: issue(vector.f), host: issue('b'.repeat(32)) }
  const hostRelay = new RdRelay({ rdCurrent: () => grants.host, rdGrant: async () => grants.host })
  const rdRelay = new RdRelay({
    rdCurrent: () => grants.viewer,
    rdGrant: async (_region, rejected) => {
      if (rejected) grants.viewer = issue(vector.f, 'k2')
      return grants.viewer
    },
  })
  const log: string[] = []
  const viewerLog: string[] = []
  let picture: PortChannel | undefined
  let viewers = 0
  let goodbye: (() => void) | undefined
  const env = await setupRdRelayServer({
    remoteDesktopMedia: true,
    log: (_level, message) => void log.push(message),
    relay: () => ({ id, urls: ['https://main.example.test'], groups: ['community'] }),
    prepareRdRelay: (binding, signal) =>
      hostRelay.prepare(
        {
          id,
          key,
          accept: (transport, grant, register) => {
            udp.register = register
            env.server.acceptRdRelay(
              transport,
              {
                regionId: grant.id,
                generation: grant.generation,
              },
              register && udp.node ? { ...udp.node.host, register } : undefined,
            )
          },
          lost: (reason, code) => env.server.resetRdRelay(binding, registrationLost(reason, code)),
        },
        binding,
        signal,
      ),
    openRemoteDesktopLanePort: async ({ channel, meta }) => {
      if (channel === 'rd/control') viewers++
      const [remote, main] = memoryPorts()
      main.send({ type: 'lane.ack', ok: true })
      if (channel === 'rd/video') {
        picture = main
        if (meta?.media === true) {
          main.onMessage((raw) => {
            if ((raw as { type: string }).type === 'lane.keyframe') udp.keys++
          })
          main.send({ type: 'lane.limits', bitrateBps: 8_000_000, fps: 60 })
          main.send({ type: 'lane.data', data: frameNumbered(0, 'config') })
        }
        main.send({ type: 'lane.data', data: frame })
      } else if (meta?.media === true) {
        const send = (message: unknown) =>
          main.send({ type: 'lane.data', data: encodeRemoteDesktopControlMessage(message) })
        const decoder = new RemoteDesktopControlDecoder()
        main.onMessage((raw) => {
          const msg = raw as { type: string; data: Uint8Array }
          if (msg.type !== 'lane.data') return
          const result = decoder.push(msg.data)
          if (!result.ok) throw new Error(result.message)
          for (const value of result.messages) {
            const ping = parseRemoteDesktopViewerControl(value)
            if (ping?.type === 'session.ping')
              setTimeout(() => send({ ...ping, type: 'session.pong', hostTimeMs: 0 }), 30)
          }
        })
        send({
          type: 'session.ready',
          viewerId: meta.viewerId,
          codec: 'h264',
          capabilities: ['video.rate'],
          width: 640,
          height: 480,
          displays: [],
          activeDisplayIndex: 0,
          hardware: true,
        })
        goodbye = () => {
          send({ type: 'session.closed', viewerId: meta.viewerId, reason: 'kicked_by_owner' })
          main.send({ type: 'lane.close' })
        }
      }
      return remote
    },
  })
  if (hostMode.startsWith('legacy-')) delete env.server.options.prepareRdRelay
  const unmarked = { rdCurrent: () => null, rdGrant: async () => null }
  if (hostMode.endsWith('-old')) Object.assign(hostRelay.catalog, unmarked)
  if (viewerMode.endsWith('-old')) Object.assign(rdRelay.catalog, unmarked)
  const { client, hostId, move, hang } = await setupRdRelayClient(
    env,
    viewerMode.startsWith('legacy-') ? options : { ...options, rdRelay },
    missed,
  )
  await vi.waitFor(() => expect(client.hostRouteInfo(hostId).online).toBe(true))
  const view = (params: RemoteDesktopBinaryViewerOpenParams = {}) => {
    const [bridge, ui] = memoryPorts()
    const events: RemoteDesktopViewerInbound[] = []
    ui.onMessage((raw) => events.push(raw as RemoteDesktopViewerInbound))
    const heard = (_level: string, line: string): void => void viewerLog.push(line)
    attachRemoteDesktopViewerPort(client, hostId, params, bridge, heard, env.dir, udp.node?.device)
    return { events, ui }
  }
  /** A window that shows its first picture, which the user agreed to. */
  const watch = async (params?: RemoteDesktopBinaryViewerOpenParams) => {
    const { events, ui } = view(params)
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('rd-consent'))
    ui.send({ type: 'rd-consent', allow: true })
    await vi.waitFor(() => expect(events.some((m) => m.type === 'video')).toBe(true))
    return { events, ui }
  }
  /** The connection that carries a picture, without its window. */
  const reach = () =>
    client.openRdRelay(hostId, {
      viewerId: 'rd_reached',
      signal: new AbortController().signal,
      allowed: async () => true,
      comesBack: false,
      reached: () => {},
    })
  const session = () => client['links'].get(hostId)!['session']!
  /** Has the viewer take the host for a newer one that names `feature`, or an older one. */
  const names = (feature: string, named: boolean): void => {
    const welcome = session().welcome!
    const others = welcome.features.filter((one) => one !== feature)
    welcome.features = named ? [...others, feature] : others
  }
  const close = async (): Promise<void> => {
    for (const socket of sockets.clients) socket.terminate()
    sockets.close()
    server.closeAllConnections()
    server.close()
    await client.stop()
    await env.close()
  }
  return {
    key,
    id,
    path,
    url,
    view,
    watch,
    client,
    hostId,
    reach,
    session,
    names,
    move,
    hang,
    goodbye: () => goodbye!(),
    unpair: () => env.server.removeDevice(env.device.id),
    disconnectDevice: () => env.server.disconnectDevice(env.device.id),
    showFrame: (seq: number) => picture?.send({ type: 'lane.data', data: frameNumbered(seq) }),
    grants,
    udp,
    policy,
    held,
    messages,
    paths,
    /** Whether what came for `path` came on a connection the node was asked about itself on. */
    onWarmLine: (path: string) => {
      const line = lines.findLast((one) => one.path === path)?.line
      return lines.some((one) => one.path === '/v1' && one.line === line)
    },
    /** Resolves once whatever the host was about to send the node has come. */
    heardOut: async () => {
      for (let i = 0; i < 5; i++) {
        await new Promise((resolve) => setTimeout(resolve, 5))
        await new Promise((resolve) => {
          registration!.once('pong', resolve)
          registration!.ping()
        })
      }
    },
    hostRelay,
    rdRelay,
    issue,
    close,
    disconnect: (code: number) => viewer?.close(code),
    // What the node does to the host's end of the pair, or to the host itself.
    refuse: (end: 'pair' | 'host', code: number) =>
      (end === 'pair' ? accepted : registration)?.close(code),
    log,
    viewerLog,
    online: () => client.hostRouteInfo(hostId).online,
    viewers: () => viewers,
    live: () => sockets.clients.size,
    videoBytes: () => bytes,
  }
}

describe('bringing a desktop back', () => {
  async function returning(delay = 1_000) {
    const env = await setup(undefined, undefined, { retryDelay: () => delay })
    onTestFinished(async () => {
      vi.useRealTimers()
      vi.restoreAllMocks()
      await env.close()
    })
    const connect = env.client.connectDataLane.bind(env.client)
    const dial = vi.spyOn(env.client, 'connectDataLane').mockImplementation((id, leg, signal) => {
      if (leg !== 'direct') return connect(id, leg, signal)
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    })
    return { ...env, dial, node: vi.spyOn(env.client, 'openRdRelay') }
  }

  it.each([true, false])(
    'rejoins when a late grant arrives while direct is trying (known node: %s)',
    async (known) => {
      const t = await returning()
      if (known) await t.rdRelay.pick(true)
      let ready = false
      const current = () => (ready ? t.grants.viewer : null)
      t.rdRelay.catalog.rdCurrent = current
      if (!known) t.rdRelay.catalog.rdAvailable = current
      t.rdRelay.catalog.rdGrant = async () => current()
      vi.useFakeTimers()
      const { events, ui } = t.view({ lastRoute: 'rd-relay' })
      await vi.advanceTimersByTimeAsync(5_000)
      expect(t.node).toHaveBeenCalledTimes(1)
      t.rdRelay.changed()
      await vi.advanceTimersByTimeAsync(10)
      expect(t.node).toHaveBeenCalledTimes(1)
      ready = true
      t.rdRelay.changed()
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe('rd-consent'))
      expect(t.node).toHaveBeenCalledTimes(2)
      ui.send({ type: 'rd-consent', allow: false })
      await vi.advanceTimersByTimeAsync(50)
      t.grants.viewer = t.issue(vector.f, 'later')
      t.rdRelay.changed()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(t.node).toHaveBeenCalledTimes(2)
      ui.close()
    },
  )

  it('keeps the same preparation when the host grant follows the viewer grant', async () => {
    const t = await returning()
    let available = false
    const current = () => (available ? t.grants.host : null)
    t.hostRelay.catalog.rdCurrent = current
    const grant = vi.spyOn(t.hostRelay.catalog, 'rdGrant').mockImplementation(async () => current())
    const controller = new AbortController()
    onTestFinished(() => controller.abort())
    vi.useFakeTimers()
    const prepare = () =>
      t.hostRelay.prepare(
        { id: t.id, key: t.key, accept: () => {}, lost: () => {} },
        { generation, regionId: vector.regionId, viewerId: 'viewer' },
        controller.signal,
      )
    const first = prepare()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await first).toBe('unavailable')
    const pending = prepare()
    await vi.advanceTimersByTimeAsync(160)
    t.hostRelay.changed()
    expect(grant).toHaveBeenCalledTimes(2)
    available = true
    t.hostRelay.changed()
    vi.useRealTimers()
    expect(await pending).toBeNull()
    expect(grant).toHaveBeenCalledTimes(3)
  })

  it('tries a late session before the direct dial times out', async () => {
    const t = await returning(12_000)
    vi.useFakeTimers()
    t.move()
    await vi.waitFor(() => expect(t.online()).toBe(false))
    const { events, ui } = t.view({ lastRoute: 'rd-relay' })
    await vi.advanceTimersByTimeAsync(11_000)
    expect(t.node).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.waitFor(() => expect(t.online()).toBe(true))
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('rd-consent'))
    expect(t.node).toHaveBeenCalledTimes(2)
    expect(t.dial.mock.calls.filter(([, leg]) => leg === 'p2p')).toHaveLength(2)
    ui.close()
  })

  it('finds a host that resumes after a minute without resetting the long outage backoff', async () => {
    const t = await returning()
    const connect = t.client.connect
    let paused = true
    vi.spyOn(t.client, 'retryDelay').mockImplementation((n) => Math.min(60_000, 900 * 2 ** (n - 1)))
    const attempts = vi.spyOn(t.client, 'connect').mockImplementation(async (...args) => {
      if (paused) throw new Error('Host asleep')
      return connect(...args)
    })
    vi.useFakeTimers()
    const { ui } = t.view({ lastRoute: 'rd-relay' })
    t.move()
    await vi.waitFor(() => expect(t.online()).toBe(false))
    await vi.advanceTimersByTimeAsync(60_000)
    const before = attempts.mock.calls.length
    expect(before).toBeGreaterThan(1)
    expect(before).toBeLessThan(20)
    paused = false
    await vi.advanceTimersByTimeAsync(9_000)
    expect(attempts.mock.calls.length).toBeGreaterThan(before)
    await vi.waitFor(() => expect(t.online()).toBe(true))
    ui.close()
  })

  it('keeps the short delay between picture attempts only during the first minute', async () => {
    const t = await returning(12_000)
    const recovery = t.client.viewerRecovery(t.hostId)!
    vi.spyOn(t.client, 'connect').mockRejectedValue(new Error('Host asleep'))
    vi.useFakeTimers()
    t.move()
    await vi.waitFor(() => expect(t.online()).toBe(false))
    expect(recovery.retryDelay(60_000)).toBe(60_000)
    const first = t.view({ lastRoute: 'rd-relay' })
    first.ui.close()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(recovery.retryDelay(60_000)).toBe(5_000)
    const next = t.view({ lastRoute: 'rd-relay' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(recovery.retryDelay(60_000)).toBe(60_000)
    next.ui.close()
  })

  it.each(['forbidden', 'busy', 'account-limit', 'policy', 'signed-out'] as const)(
    'does not retry %s when the catalog changes',
    async (reason) => {
      const t = await returning()
      vi.useFakeTimers()
      vi.spyOn(t.rdRelay, 'connect').mockRejectedValue(new RdRelayFailure(reason))
      const { events, ui } = t.view({ lastRoute: 'rd-relay' })
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe('rd-consent'))
      ui.send({ type: 'rd-consent', allow: true })
      await vi.waitFor(() => expect(t.rdRelay.connect).toHaveBeenCalledOnce())
      t.grants.viewer = t.issue(vector.f, 'later')
      t.rdRelay.changed()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(t.node).toHaveBeenCalledTimes(1)
      ui.close()
    },
  )

  it('limits fresh attempts on flapping grants and stops listening when closed', async () => {
    const t = await returning()
    vi.useFakeTimers()
    vi.spyOn(t.rdRelay, 'connect').mockRejectedValue(new RdRelayFailure('unavailable'))
    const { events, ui } = t.view({ lastRoute: 'rd-relay' })
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('rd-consent'))
    ui.send({ type: 'rd-consent', allow: true })
    await vi.waitFor(() => expect(t.rdRelay.connect).toHaveBeenCalledOnce())
    t.rdRelay.changed()
    await vi.advanceTimersByTimeAsync(500)
    expect(t.node).toHaveBeenCalledOnce()
    for (let i = 0; i < 120; i++) {
      await vi.advanceTimersByTimeAsync(200)
      t.grants.viewer = t.issue(vector.f, 'new' + i)
      t.rdRelay.changed()
    }
    const count = t.node.mock.calls.length
    expect(count).toBeGreaterThan(1)
    expect(count).toBeLessThanOrEqual(6)
    ui.close()
    await vi.advanceTimersByTimeAsync(10)
    t.grants.viewer = t.issue(vector.f, 'last')
    t.rdRelay.changed()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(t.node).toHaveBeenCalledTimes(count)
  })

  it('does not dial after a grant arrives for a window that has gone', async () => {
    const t = await returning()
    let ready = false
    t.rdRelay.catalog.rdAvailable = () => (ready ? t.grants.viewer : null)
    t.rdRelay.catalog.rdGrant = async () => null
    vi.useFakeTimers()
    const { ui } = t.view({ lastRoute: 'rd-relay' })
    await vi.advanceTimersByTimeAsync(500)
    expect(t.node).toHaveBeenCalledOnce()
    ui.close()
    await vi.advanceTimersByTimeAsync(50)
    ready = true
    t.rdRelay.changed()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(t.node).toHaveBeenCalledOnce()
  })

  it('notices address changes sooner only while showing a desktop', async () => {
    const t = await returning()
    const { ui } = await t.watch({ lastRoute: 'rd-relay' })
    vi.useFakeTimers()
    const read = vi.fn(() => ({}))
    t.client.options.networkInterfaces = read
    t.client.options.networkCheckMs = undefined
    t.client.start()
    read.mockClear()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(read).toHaveBeenCalledOnce()
    ui.close()
    await vi.advanceTimersByTimeAsync(2_000)
    read.mockClear()
    await vi.advanceTimersByTimeAsync(4_999)
    expect(read).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(read).toHaveBeenCalledOnce()
  })

  async function changeNetwork(picture: 'quiet' | 'lost') {
    const t = await returning()
    const { events, ui } = await t.watch({ lastRoute: 'rd-relay' })
    const session = t.session()
    const path = t.node.mock.settledResults[0]!
    if (path.type !== 'fulfilled') throw new Error('No picture lane')
    const { lane } = path.value
    vi.useFakeTimers()
    // Deliver the pongs on the same clock as the probes, independently of socket scheduling.
    const ping = vi.spyOn(session.channel, 'send').mockImplementationOnce(async () => {
      setTimeout(() => session['receive']({ type: 'pong' }), 400)
    })
    const probe = vi.spyOn(lane['channel'], 'send').mockImplementationOnce(async () => {
      if (picture === 'quiet') setTimeout(() => lane['receiveJson']({ type: 'pong' }), 400)
    })
    t.client.options.networkInterfaces = () => ({
      en0: [{ address: '198.51.100.5', internal: false } as NetworkInterfaceInfo],
    })
    t.client.resume()
    expect(ping).toHaveBeenCalledWith(expect.objectContaining({ type: 'ping' }))
    expect(probe).toHaveBeenCalledWith({ type: 'ping' })
    await vi.advanceTimersByTimeAsync(350)
    expect(session.pingPending).toBe(true)
    expect(lane.closed).toBe(false)
    expect(t.viewers()).toBe(1)
    await vi.advanceTimersByTimeAsync(100)
    expect(session.pingPending).toBe(false)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(t.session()).toBe(session)
    expect(session.open).toBe(true)
    expect(t.viewers()).toBe(1)
    vi.useRealTimers()
    return { t, events, ui, session, lane }
  }

  it('keeps both connections and one viewer on a static desktop with a 400 ms round trip', async () => {
    const { t, events, ui, lane } = await changeNetwork('quiet')
    expect(lane.closed).toBe(false)
    expect(lane.draining).toBe(false)
    expect(events.some((m) => m.type === 'closed' || m.type === 'error')).toBe(false)
    t.showFrame(2)
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ packet: { seq: 2 } }))
    ui.close()
  })

  it('replaces only a silent picture lane when the session answers its ping', async () => {
    const { t, events, lane, session } = await changeNetwork('lost')
    expect(events.at(-1)).toMatchObject({ type: 'closed', transportDropped: true })
    expect(lane.draining).toBe(true)
    const next = t.view({ lastRoute: 'rd-relay' })
    await vi.waitFor(() => expect(next.events.some((m) => m.type === 'video')).toBe(true))
    expect(t.viewers()).toBe(2)
    expect(t.session()).toBe(session)
    expect(session.open).toBe(true)
    next.ui.close()
  })

  it.each(['dead', 'answering', 'still sending frames'])(
    'probes the picture on wake when the old lane is %s',
    async (state) => {
      const t = await returning()
      const { events, ui } = await t.watch({ lastRoute: 'rd-relay' })
      const probes = vi.spyOn(ClientDataLane.prototype, 'answers').mockImplementation(
        (within) =>
          new Promise((resolve) => {
            setTimeout(() => resolve(state === 'answering'), state === 'answering' ? 40 : within)
          }),
      )
      vi.useFakeTimers()
      t.dial.mockClear()
      t.client.resume()
      t.client.resume()
      expect(probes).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(500)
      if (state === 'still sending frames') {
        t.showFrame(2)
        await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ packet: { seq: 2 } }))
      }
      expect(events.some((m) => m.type === 'closed')).toBe(false)
      if (state === 'dead') expect(t.dial.mock.calls.some(([, leg]) => leg === 'direct')).toBe(true)
      await vi.advanceTimersByTimeAsync(3_000)
      expect(events.some((m) => m.type === 'closed')).toBe(state === 'dead')
      expect(t.node).toHaveBeenCalledTimes(1)
      ui.close()
    },
  )
})

describe('the paired desktop relay path', () => {
  it.each(peers.flatMap((host) => peers.map((viewer) => ({ host, viewer }))))(
    'restricts the paired path for host $host and viewer $viewer',
    async ({ host, viewer }) => {
      const env = await setup(host, viewer)
      onTestFinished(env.close)
      const { ui, events } = env.view()
      await vi.waitFor(() => expect(['rd-consent', 'error']).toContain(events.at(-1)?.type))
      if (events.at(-1)?.type === 'rd-consent') ui.send({ type: 'rd-consent', allow: true })
      const permitted = host === 'current-marked' && viewer === 'current-marked'
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe(permitted ? 'video' : 'error'))
      expect(env.videoBytes() > 0).toBe(permitted)
      expect(env.paths.some((path) => path !== '/v1')).toBe(permitted)
      if (viewer !== 'current-marked') expect(env.paths).toEqual([])
      expect(env.online()).toBe(true)
      if (viewer !== 'current-marked')
        expect(events.some((evt) => evt.type === 'rd-consent')).toBe(false)
      ui.close()
    },
  )

  const hostIce = { ufrag: 'host', pwd: 'h'.repeat(24) }
  const deviceIce = { ufrag: 'device', pwd: 'd'.repeat(24) }

  it('registers UDP on the accepted socket and withdraws only its newest pair', async () => {
    const env = await setup()
    onTestFinished(env.close)
    const { udp } = env
    udp.supported = true
    await env.reach()
    expect(udp.register).toBeTypeOf('function')
    const old = new AbortController()
    const first = udp.register!(hostIce, deviceIce, old.signal)
    await vi.waitFor(() =>
      expect(udp.messages).toEqual([{ type: 'udp', host: hostIce, device: deviceIce }]),
    )
    udp.reply(3478)
    await expect(first).resolves.toEqual({ address: '127.0.0.1', port: 3478 })
    const current = new AbortController()
    const next = udp.register!({ ...hostIce, ufrag: 'next' }, deviceIce, current.signal)
    old.abort()
    await vi.waitFor(() => expect(udp.messages).toHaveLength(2))
    udp.reply(4000)
    await expect(next).resolves.toEqual({ address: '127.0.0.1', port: 4000 })
    current.abort()
    const last = udp.register!(hostIce, deviceIce, new AbortController().signal)
    await vi.waitFor(() => expect(udp.messages).toHaveLength(4))
    expect(udp.messages[2]).toEqual({ type: 'udp' })
    udp.reply()
    udp.reply(5000)
    await expect(last).resolves.toEqual({ address: '127.0.0.1', port: 5000 })
  })

  it('treats UDP refusal, timeout, late replies and disconnection as optional', async () => {
    const env = await setup()
    onTestFinished(env.close)
    const { udp } = env
    udp.supported = true
    const { lane } = await env.reach()
    expect(udp.register).toBeTypeOf('function')
    const ask = () => udp.register!(hostIce, deviceIce, new AbortController().signal)
    const refused = ask()
    await vi.waitFor(() => expect(udp.messages).toHaveLength(1))
    udp.reply()
    await expect(refused).resolves.toBeNull()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const timed = ask()
      vi.advanceTimersByTime(5000)
      await expect(timed).resolves.toBeNull()
    } finally {
      vi.useRealTimers()
    }
    expect(lane.closed).toBe(false)
    const pending = ask()
    await vi.waitFor(() => expect(udp.messages).toHaveLength(4))
    udp.reply(3478)
    udp.reply()
    env.refuse('pair', 1000)
    await expect(pending).resolves.toBeNull()
    await expect(ask()).resolves.toBeNull()
  })

  it.each([
    ['node', 'rebind'],
    ['node', 'owner'],
    ['node', 'unpair'],
    ['node', 'disconnect'],
    ['node', 'expire'],
    ['direct', 'register'],
    ['direct', 'refuse'],
    ['direct', 'silent'],
  ] as const)(
    'delivers native media on %s (%s)',
    async (path, action) => {
      const node = await mediaNode(path === 'direct')
      onTestFinished(node.close)
      const env = await setup()
      onTestFinished(env.close)
      env.udp.supported = true
      env.udp.node = node
      if (action === 'refuse' || action === 'silent') env.udp.answer = action
      if (action === 'rebind' || action === 'silent') {
        // Keep the 30 ms probe replies and the viewer's 25 ms threshold on the same
        // clock. A real-time measurement can otherwise make the relay look too fast.
        if (action === 'silent') {
          // Only the registration is silent. Native media stays live while the
          // registration expires, so its silence detector must follow real I/O.
          const realNow = performance.now.bind(performance)
          const mediaTime = vi.spyOn(systemClock, 'now').mockImplementation(realNow)
          onTestFinished(() => {
            mediaTime.mockRestore()
          })
        }
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
        onTestFinished(() => {
          vi.useRealTimers()
        })
      }
      const { events } = await env.watch()
      // The window numbers the initial config and key from one.
      const frames = () =>
        events.flatMap((m) => (m.type === 'video' && m.packet.kind === 'key' ? [m.packet.seq] : []))
      await vi.waitFor(() => expect(env.udp.keys, env.viewerLog.join(' ')).toBeGreaterThan(0), {
        timeout: 4000,
      })
      env.showFrame(2)
      await vi.waitFor(() => expect(frames()).toEqual([2, 3]), { timeout: 1500 })
      const switches = () => env.viewerLog.filter((s) => s.includes('switched to media'))
      expect(switches()).toEqual([expect.stringContaining(`(${path})`)])
      expect(switches()[0]).not.toContain('127.0.0.1')
      expect(env.udp.messages.length).toBe(1)
      if (path === 'node') {
        expect(node.relayCandidates).toEqual(new Set(['host', 'device']))
        expect(node.forwarded()).toBeGreaterThan(0)
      }
      if (action === 'rebind') {
        let keys = env.udp.keys
        const back = () => env.viewerLog.some((s) => s.includes('back from media'))
        node.rebind()
        // The next authenticated ICE check can land on either side of the silence deadline.
        await vi.advanceTimersByTimeAsync(4100)
        await vi.waitFor(() => expect(back() || node.rebound(), env.viewerLog.join(' ')).toBe(true))
        const retry = back()
        if (retry) {
          expect(env.viewerLog).toContainEqual(expect.stringContaining('back from media (silent)'))
          await vi.waitFor(() => {
            expect(env.udp.keys).toBeGreaterThan(keys)
            expect(node.closed).toEqual(new Set(['host', 'device']))
          })
          node.closed.clear()
          env.showFrame(3)
          await vi.waitFor(() => expect(frames()).toEqual([2, 3, 4]))
          keys = env.udp.keys
          // A short first run uses the initial retry delay.
          await vi.advanceTimersByTimeAsync(30_000)
        }
        await vi.waitFor(
          () => {
            expect(node.rebound(), env.viewerLog.join(' ')).toBe(true)
            expect(env.udp.keys).toBeGreaterThan(keys)
          },
          { timeout: 3000 },
        )
        env.showFrame(retry ? 4 : 3)
        await vi.waitFor(() => expect(frames()).toEqual(retry ? [2, 3, 4, 5] : [2, 3, 4]))
        expect(switches()).toHaveLength(retry ? 2 : 1)
        expect(switches().at(-1)).toContain('(node)')
      }
      if (action === 'silent') {
        vi.advanceTimersByTime(5000)
        await vi.waitFor(() => expect(env.udp.messages[1]).toEqual({ type: 'udp' }))
        env.showFrame(3)
        await vi.waitFor(() => expect(frames()).toEqual([2, 3, 4]), { timeout: 1200 })
        expect(switches()).toHaveLength(1)
        expect(env.viewerLog.some((s) => s.includes('back from media'))).toBe(false)
      }
      if (action === 'owner') {
        env.goodbye()
        await vi.waitFor(() =>
          expect(events).toContainEqual(
            expect.objectContaining({
              type: 'control',
              message: expect.objectContaining({
                type: 'session.closed',
                reason: 'kicked_by_owner',
              }),
            }),
          ),
        )
      } else if (action === 'unpair' || action === 'disconnect') {
        const done = action === 'unpair' ? env.unpair() : env.disconnectDevice()
        expect(node.closed.has('host')).toBe(true)
        expect(await done).toBe(true)
      } else if (action === 'expire') {
        env.grants.host.expiresAt = Date.now()
        env.hostRelay.changed()
        expect(node.closed.has('host')).toBe(true)
      } else env.refuse('pair', 1000)
      await vi.waitFor(() => expect(node.closed).toEqual(new Set(['host', 'device'])))
      expect(events.some((m) => m.type === 'error')).toBe(false)
    },
    9500,
  )

  it('respects a node dropping UDP while its host registration is shared', async () => {
    const env = await setup()
    onTestFinished(env.close)
    env.udp.supported = true
    const { lane } = await env.reach()
    const { register } = env.udp
    expect(register).toBeTypeOf('function')
    env.udp.supported = false
    const other = new AbortController()
    onTestFinished(() => other.abort())
    expect(
      await env.hostRelay.prepare(
        { id: env.id, key: env.key, accept: () => {}, lost: () => {} },
        { generation, regionId: vector.regionId, viewerId: 'another' },
        other.signal,
      ),
    ).toBeNull()
    await expect(register!(hostIce, deviceIce, new AbortController().signal)).resolves.toBeNull()
    expect(env.udp.messages).toEqual([])
    expect(lane.closed).toBe(false)
  })

  const overlappingChecks = async () => {
    const env = await setup()
    onTestFinished(env.close)
    const { udp, hostRelay } = env
    udp.supported = true
    udp.answer = 'refuse'
    const { lane } = await env.reach()
    const { register } = udp
    expect(register).toBeTypeOf('function')
    const info = vi.spyOn(relayNet, 'readRelayInfo')
    onTestFinished(() => {
      info.mockRestore()
    })
    const check = (viewerId: string) => {
      const reply = Promise.withResolvers<unknown>()
      info.mockReturnValueOnce(reply.promise)
      const viewer = new AbortController()
      onTestFinished(() => viewer.abort())
      const ready = hostRelay.prepare(
        { id: env.id, key: env.key, accept: () => {}, lost: () => {} },
        { generation, regionId: vector.regionId, viewerId },
        viewer.signal,
      )
      return { reply, ready }
    }
    const expectDisabled = async () => {
      await expect(register!(hostIce, deviceIce, new AbortController().signal)).resolves.toBeNull()
      expect(udp.messages).toEqual([])
      expect(lane.closed).toBe(false)
    }
    return { earlier: check('earlier'), later: check('later'), expectDisabled }
  }

  const noUdp = { relay: 'yuyu', protocol: 1, features: [RD_RELAY_FEATURE] }

  it('keeps UDP disabled when a later check fails', async () => {
    const { earlier, later, expectDisabled } = await overlappingChecks()
    earlier.reply.resolve(noUdp)
    expect(await earlier.ready).toBeNull()
    await expectDisabled()
    later.reply.reject(new Error('unreachable'))
    expect(await later.ready).toBe('failed')
    await expectDisabled()
  })

  it('keeps UDP disabled when an earlier check returns late', async () => {
    const { earlier, later, expectDisabled } = await overlappingChecks()
    later.reply.resolve(noUdp)
    expect(await later.ready).toBeNull()
    earlier.reply.resolve({ ...noUdp, features: [RD_RELAY_FEATURE, 'rd-udp-v1'] })
    expect(await earlier.ready).toBeNull()
    await expectDisabled()
  })

  it('shares a ready registration until the last pending viewer leaves', async () => {
    const env = await setup()
    onTestFinished(env.close)
    const viewers = [new AbortController(), new AbortController()]
    const host = { id: env.id, key: env.key, accept: () => {}, lost: () => {} }
    const ready = await Promise.all(
      viewers.map(({ signal }, i) =>
        env.hostRelay.prepare(
          host,
          {
            generation,
            regionId: vector.regionId,
            viewerId: 'viewer_' + i,
          },
          signal,
        ),
      ),
    )
    expect(ready).toEqual([null, null])
    expect(env.paths.filter((path) => path !== '/v1')).toEqual([env.path])
    viewers[0]!.abort()
    expect(env.live()).toBe(1)
    viewers[1]!.abort()
    await vi.waitFor(() => expect(env.live()).toBe(0))
  })

  /** The host at the node, with what main and the node say about it held back. */
  const preparing = async () => {
    const env = await setup()
    onTestFinished(env.close)
    const info = Promise.withResolvers<void>()
    const main = Promise.withResolvers<RdRelayGrant | null>()
    env.held.info = info.promise
    env.hostRelay.catalog.rdGrant = () => main.promise
    const controller = new AbortController()
    onTestFinished(() => controller.abort())
    const ready = env.hostRelay.prepare(
      { id: env.id, key: env.key, accept: () => {}, lost: () => {} },
      { generation, regionId: vector.regionId, viewerId: 'viewer' },
      controller.signal,
    )
    await vi.waitFor(() => expect([...env.paths].sort()).toEqual(['/v1', env.path]))
    return { env, info, main, ready }
  }

  it('is at the node by the time main and the node have answered, and logs in after both', async () => {
    const { env, info, main, ready } = await preparing()
    await env.heardOut()
    expect(env.messages).toEqual([])
    info.resolve()
    await env.heardOut()
    expect(env.messages).toEqual([])
    main.resolve(env.grants.host)
    expect(await ready).toBeNull()
    expect(env.messages.map((m) => m.type)).toEqual(['sign-in'])
  })

  it('leaves the node without a word when main no longer lists it', async () => {
    const { env, info, main, ready } = await preparing()
    info.resolve()
    main.resolve(null)
    expect(await ready).toBe('unavailable')
    await vi.waitFor(() => expect(env.live()).toBe(0))
    expect(env.messages).toEqual([])
  })

  it('goes to the node again when main took longer than the node waits for a login', async () => {
    const { env, info, main, ready } = await preparing()
    info.resolve()
    env.refuse('host', 4408)
    await vi.waitFor(() => expect(env.live()).toBe(0))
    main.resolve(env.grants.host)
    expect(await ready).toBeNull()
    expect(env.messages.map((m) => m.type)).toEqual(['sign-in'])
  })

  it('asks main and the node while the host gets ready, and goes on over that connection', async () => {
    const env = await setup()
    onTestFinished(env.close)
    const [host, info] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    env.held.info = info.promise
    const { prepare } = env.hostRelay
    env.hostRelay.prepare = async (...args) => {
      await host.promise
      return prepare.apply(env.hostRelay, args)
    }
    const { ui, events } = env.view()
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('rd-consent'))
    const asked = vi.spyOn(env.rdRelay.catalog, 'rdGrant')
    ui.send({ type: 'rd-consent', allow: true })
    await vi.waitFor(() => expect(env.paths).toEqual(['/v1']))
    expect(asked).toHaveBeenCalled()
    host.resolve()
    // Both ends run here and share their connections, so the host has to need one of its own.
    await vi.waitFor(() => expect(env.paths.filter((path) => path === '/v1')).toHaveLength(2))
    info.resolve()
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('video'))
    expect(env.onWarmLine(env.path + '/connect')).toBe(true)
    expect(env.onWarmLine(env.path + '/accept/' + ticket)).toBe(true)
  })

  it('sets out with the node it had when it comes back, or when that was picked lately', async () => {
    const env = await setup()
    onTestFinished(env.close)
    let [clock, best] = [0, 'near']
    const node = (id: string) => env.issue(vector.f, 'k1', id)
    const catalog = { rdCurrent: node, rdGrant: async () => node(best) }
    const relay = new RdRelay(catalog, () => clock)
    const pick = async (comesBack: boolean) => (await relay.pick(comesBack))?.id
    expect(await pick(false)).toBe('near')
    best = 'nearer'
    clock = 9 * 60_000
    expect(await pick(false)).toBe('near')
    clock = 11 * 60_000
    expect(await pick(true)).toBe('near')
    expect(await pick(false)).toBe('nearer')
    catalog.rdCurrent = (id) => (id === 'far' ? node(id) : (null as never))
    best = 'far'
    expect(await pick(true)).toBe('far')
  })

  it.each([true, false])(
    'comes back through the node it had before main has answered: still listed %s',
    async (listed) => {
      const env = await setup()
      onTestFinished(env.close)
      const { events } = await env.watch()
      env.disconnect(1011)
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe('closed'))
      const main = Promise.withResolvers<RdRelayGrant | null>()
      env.rdRelay.catalog.rdGrant = () => main.promise
      const again = env.view({ lastRoute: 'rd-relay' })
      const said = (type: string) => env.messages.filter((m) => m.type === type).length
      await vi.waitFor(() => expect(said('sign-in')).toBe(2))
      expect(said('connect')).toBe(1)
      main.resolve(listed ? env.grants.viewer : null)
      await vi.waitFor(() => expect(again.events.at(-1)?.type).toBe(listed ? 'video' : 'error'))
      expect(said('connect')).toBe(listed ? 2 : 1)
    },
  )

  it('bounds concurrent accepts and returns slots on close', async () => {
    const env = await setup()
    onTestFinished(env.close)
    const open = vi.spyOn(relayNet, 'openRelaySocket')
    onTestFinished(() => {
      open.mockRestore()
    })
    const controller = new AbortController()
    onTestFinished(() => controller.abort())
    const host = { id: env.id, key: env.key, accept: () => {}, lost: () => {} }
    const binding = { generation, regionId: vector.regionId, viewerId: 'viewer' }
    expect(await env.hostRelay.prepare(host, binding, controller.signal)).toBeNull()
    const socket = open.mock.results[0]!.value as unknown as WebSocket
    const incoming = (i: number): void => {
      socket.emit(
        'message',
        Buffer.from(JSON.stringify({ type: 'incoming', token: ticket + i })),
        false,
      )
    }
    const limit = env.grants.host.maxStreams + 2
    for (let i = 0; i <= limit; i++) incoming(i)
    expect(open).toHaveBeenCalledTimes(1 + limit)
    await vi.waitFor(() => expect(open.mock.results[1]!.value.readyState).toBe(socket.CLOSED))
    incoming(limit + 1)
    expect(open).toHaveBeenCalledTimes(2 + limit)
  })

  it('registers at the requested node and withdraws only that node, regardless of ranking', async () => {
    const a = await setup()
    const b = await setup()
    onTestFinished(a.close)
    onTestFinished(b.close)
    const other = b.issue(b.grants.host.family, 'k2', 'other')
    const grants = new Map([
      [a.grants.host.id, a.grants.host],
      [other.id, other],
    ])
    const relay = new RdRelay({
      rdCurrent: (id) => grants.get(id) ?? null,
      rdGrant: async (id) => grants.get(id ?? other.id) ?? null,
    })
    const lost = vi.fn()
    const host = { id: a.id, key: a.key, accept: () => {}, lost }
    const prepare = (regionId: string) =>
      relay.prepare(
        host,
        { regionId, generation, viewerId: 'viewer_' + regionId },
        new AbortController().signal,
      )
    expect(await prepare(vector.regionId)).toBeNull()
    expect(await prepare(other.id)).toBeNull()
    expect(a.messages.map((m) => m.token)).toEqual([a.grants.host.token])
    expect(b.messages.map((m) => m.token)).toEqual([other.token])
    grants.delete(vector.regionId)
    const renewed = b.issue(other.family, 'k3', other.id)
    grants.set(other.id, renewed)
    relay.changed()
    await vi.waitFor(() => expect(a.live()).toBe(0))
    await vi.waitFor(() =>
      expect(b.messages.at(-1)).toEqual({ type: 'token', token: renewed.token }),
    )
    expect(lost).toHaveBeenCalledTimes(1)
    expect(await prepare(vector.regionId)).toBe('unavailable')
    expect(b.live()).toBe(1)
    grants.clear()
    relay.changed()
    await vi.waitFor(() => expect(b.live()).toBe(0))
  })

  it('asks before disclosing either grant, then carries both streams over one pinned pair', async () => {
    const env = await setup()
    onTestFinished(env.close)
    const declined = env.view()
    await vi.waitFor(() =>
      expect(declined.events).toContainEqual({ type: 'rd-consent', nodeName: 'Bluebird' }),
    )
    declined.ui.send({ type: 'rd-consent', allow: false })
    await vi.waitFor(() => expect(declined.events.at(-1)?.type).toBe('error'))
    expect(env.paths).toEqual([])
    const { ui, events } = env.view()
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('rd-consent'))
    ui.send({ type: 'rd-consent', allow: true })
    await vi.waitFor(() =>
      expect(events).toContainEqual(expect.objectContaining({ type: 'video' })),
    )
    expect(events).toContainEqual({
      type: 'phase',
      phase: 'live',
      routeKind: 'rd-relay',
      viewerId: expect.stringMatching(/^rd_/),
      nodeName: 'Bluebird',
    })
    const video = events.find((v) => v.type === 'video')!
    expect([...video.packet.payload]).toEqual([7, 11, 13])
    expect(env.videoBytes()).toBeGreaterThan(frame.length)
    expect(env.paths.filter((path) => path !== '/v1')).toEqual([
      env.path,
      env.path + '/connect',
      env.path + '/accept/' + ticket,
    ])
    expect(env.messages.map((m) => [m.type, m.token])).toEqual([
      ['sign-in', env.grants.host.token],
      ['connect', env.grants.viewer.token],
    ])
    expect(
      await verifyRelaySignature(
        env.key.publicKey,
        Buffer.from(env.messages[0]!.signature!, 'base64url'),
        signInText(env.url, env.id, nonce),
      ),
    ).toBe(true)
    env.grants.host = env.issue(env.grants.host.family, 'k2')
    env.grants.viewer = env.issue(vector.f, 'k2')
    env.hostRelay.changed()
    env.rdRelay.changed()
    await vi.waitFor(() =>
      expect(env.messages.slice(2)).toEqual(
        expect.arrayContaining([
          { type: 'token', token: env.grants.host.token },
          { type: 'token', token: env.grants.viewer.token },
        ]),
      ),
    )
    expect(env.messages).toHaveLength(4)
    expect(env.udp.register).toBeUndefined()
    expect(env.udp.messages).toEqual([])
    env.grants.host = env.issue('d'.repeat(32))
    env.hostRelay.changed()
    await vi.waitFor(() => expect(env.live()).toBe(0))
    expect(env.online()).toBe(true)
    const again = env.view()
    await vi.waitFor(() => expect(again.events.some((m) => m.type === 'video')).toBe(true))
    expect(again.events.some((m) => m.type === 'rd-consent')).toBe(false)
    env.grants.viewer.generation++
    env.rdRelay.changed()
    await vi.waitFor(() => expect(env.live()).toBe(0))
  })

  it.each([4430, 4431, 4429, 4403])(
    'keeps close %i distinct, with no automatic capacity retry',
    async (code) => {
      const env = await setup()
      onTestFinished(env.close)
      env.policy.code = code
      const { ui, events } = env.view()
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe('rd-consent'))
      ui.send({ type: 'rd-consent', allow: true })
      const reason =
        code === 4430
          ? 'busy'
          : code === 4431
            ? 'account-limit'
            : code === 4403
              ? 'forbidden'
              : 'failed'
      await vi.waitFor(() =>
        expect(events.at(-1)).toMatchObject({
          type: 'error',
          error: {
            relayReason: reason,
            nodeName: 'Bluebird',
            maxStreams: 3,
            directReason: 'failed',
            p2pReason: 'unsupported',
          },
        }),
      )
      expect(env.messages.filter((m) => m.type === 'connect')).toHaveLength(code === 4403 ? 2 : 1)
      expect(env.videoBytes()).toBe(0)
      expect(env.online()).toBe(true)
      await vi.waitFor(() => expect(env.live()).toBe(0))
    },
  )

  it.each([
    ['pair', 1000, 'by the device (node code 1000)'],
    ['pair', 4430, 'by the node (code 4430)'],
    ['host', 4401, 'by the node (code 4401)'],
    ['host', null, 'by this computer (authorization withdrawn)'],
  ] as const)('logs who closed an open picture: %s, code %s', async (end, code, why) => {
    const env = await setup()
    onTestFinished(env.close)
    await env.watch()
    if (code !== null) env.refuse(end, code)
    else {
      env.hostRelay.catalog.rdCurrent = () => null
      env.hostRelay.changed()
    }
    const closed = () => env.log.filter((line) => line.startsWith('Data lane: rd-relay closed'))
    await vi.waitFor(() => expect(closed()).toHaveLength(1))
    expect(closed()[0]).toMatch(/, watched \d+ s$/)
    expect(closed()[0]).toContain(`rd-relay closed ${why}, `)
    for (const secret of [env.url, env.grants.host.token, env.grants.host.account]) {
      expect(env.log.join('\n')).not.toContain(secret)
    }
  })

  it('takes a connection that ends in the handshake for no refusal, as a proxy here ends one', async () => {
    const env = await setup(undefined, undefined, {}, () => {
      const [taken, ended] = memoryTransports()
      ended.close()
      return taken
    })
    onTestFinished(env.close)
    env.policy.code = 4430
    const { ui, events } = env.view()
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('rd-consent'))
    ui.send({ type: 'rd-consent', allow: true })
    const error = { code: 'restricted', relayReason: 'busy' }
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'error', error }))
  })

  it('takes ssh that ends without reaching the computer for no refusal either', async () => {
    const env = await setupRdRelayServer()
    onTestFinished(env.close)
    const ssh = { command: process.execPath, args: ['-e', 'process.exit(255)', '--'] }
    const { client, hosts, hostId } = await setupRdRelayClient(env, { ssh })
    onTestFinished(() => client.stop())
    hosts.update(hostId, { ssh: { target: 'studio', port: 47_821 } })
    const { signal } = new AbortController()
    await expect(client.connectDataLane(hostId, 'direct', signal)).rejects.toMatchObject({
      code: 'host_offline',
    })
  })

  it('rechecks the signed view after the prompt before contacting the node', async () => {
    const env = await setup()
    onTestFinished(env.close)
    const { ui, events } = env.view()
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('rd-consent'))
    env.rdRelay.catalog.rdGrant = async () => null
    ui.send({ type: 'rd-consent', allow: true })
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('error'))
    expect(env.messages.some((m) => m.type === 'connect')).toBe(false)
    await vi.waitFor(() => expect(env.live()).toBe(0))
  })

  it('refreshes one refusal, then names bandwidth pressure in the log after joining', async () => {
    const env = await setup()
    onTestFinished(env.close)
    env.policy.code = 4403
    env.policy.retry = true
    const { events } = await env.watch()
    env.disconnect(4430)
    await vi.waitFor(() =>
      expect(events.at(-1)).toEqual({
        type: 'closed',
        transportDropped: true,
        routeKind: 'rd-relay',
      }),
    )
    expect(env.viewerLog.at(-1)).toMatch(/: rd-relay dropped after \d+ s \(busy\)$/)
    await vi.waitFor(() => expect(env.live()).toBe(0))
  })

  it.each([
    [1000, true],
    [4404, true],
    [1001, false],
    [1011, false],
    [4430, false],
  ])('tells a host that left the node from a line that broke: code %i', async (code, left) => {
    const env = await setup()
    onTestFinished(env.close)
    const path = await env.reach()
    env.disconnect(code)
    await vi.waitFor(() => expect(path.lane.closed).toBe(true))
    expect(await path.hostLeft()).toBe(left)
  })

  it.each([
    ['one that keeps to what its owner did', true, { transportDropped: true }],
    ['any other', false, { reason: 'host_disconnected' }],
  ])('leaves it to a host that left the node whether to come back: %s', async (_, named, told) => {
    const env = await setup()
    onTestFinished(env.close)
    env.names('remote-desktop-replaces', named)
    const { events } = await env.watch()
    env.disconnect(1000)
    await vi.waitFor(() =>
      expect(events.at(-1)).toEqual({ type: 'closed', routeKind: 'rd-relay', ...told }),
    )
  })

  it.each(['hangs', 'moves'] as const)(
    'takes a host for gone from the node with its line when its session %s',
    async (how) => {
      const env = await setup(undefined, undefined, { rdAnswerMs: 300 })
      onTestFinished(env.close)
      const path = await env.reach()
      env[how === 'hangs' ? 'hang' : 'move']()
      if (how === 'moves') {
        await vi.waitFor(() => expect(env.online()).toBe(false))
        await vi.waitFor(() => expect(env.online()).toBe(true), { timeout: 5_000 })
      }
      env.disconnect(1000)
      await vi.waitFor(() => expect(path.lane.closed).toBe(true))
      expect(await path.hostLeft()).toBe(false)
    },
  )

  it('keeps the picture while the session moves to another connection', async () => {
    const env = await setup()
    onTestFinished(env.close)
    const { ui, events } = await env.watch()
    env.move()
    await vi.waitFor(() => expect(env.online()).toBe(false))
    await vi.waitFor(() => expect(env.online()).toBe(true), { timeout: 5_000 })
    env.showFrame(2)
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ packet: { seq: 2 } }))
    expect(events.some(({ type }) => type === 'closed' || type === 'error')).toBe(false)
    // The host hears over the new connection that the picture is no longer wanted.
    ui.close()
    await vi.waitFor(() => expect(env.live()).toBe(0))
  })

  it('leaves nothing on the session of a host whose node keeps failing', async () => {
    const env = await setup()
    onTestFinished(env.close)
    env.policy.code = 4430
    const { signal } = env.session().rd
    for (let i = 0; i < 5; i++) await expect(env.reach()).rejects.toThrow()
    expect(env.messages.filter((m) => m.type === 'connect')).toHaveLength(5)
    expect(env.session().rd.signal).toBe(signal)
    expect(getEventListeners(signal, 'abort')).toHaveLength(0)
  })

  it('waits for the place of its last picture, whose line broke', async () => {
    const env = await setup()
    onTestFinished(env.close)
    const { events } = await env.watch()
    env.disconnect(1011)
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('closed'))
    env.policy.code = 4431
    env.policy.retry = true
    const again = env.view()
    await vi.waitFor(() => expect(again.events.at(-1)?.type).toBe('video'), { timeout: 5_000 })
    expect(env.messages.filter((m) => m.type === 'connect')).toHaveLength(3)
  })

  it.each([false, true])(
    'goes to the node again when no answer comes there: its place still taken %s',
    async (taken) => {
      const env = await setup(undefined, undefined, { rdAnswerMs: 500 })
      onTestFinished(env.close)
      const connects = (): number => env.messages.filter((m) => m.type === 'connect').length
      env.policy.unanswered = 1
      const { ui, events } = env.view()
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe('rd-consent'))
      ui.send({ type: 'rd-consent', allow: true })
      await vi.waitFor(() => expect(connects()).toBe(1))
      if (taken) Object.assign(env.policy, { code: 4431, retry: true })
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe('video'), { timeout: 8_000 })
      expect(connects()).toBeGreaterThanOrEqual(taken ? 3 : 2)
    },
    15_000,
  )

  it('does not disclose grants on a redirect, pin mismatch, missing capability or wrong scope', async () => {
    const env = await setup()
    onTestFinished(env.close)
    const { signal } = new AbortController()
    const attempt = () =>
      env.rdRelay.connect(env.id, env.grants.viewer, signal, () => {}, Promise.resolve())
    const host = { id: env.id, key: env.key, accept: () => {}, lost: () => {} }
    const binding = { generation, regionId: vector.regionId, viewerId: 'viewer' }
    env.policy.redirect = true
    await expect(attempt()).rejects.toThrow()
    env.policy.redirect = false
    env.policy.supported = false
    await expect(attempt()).rejects.toThrow()
    expect(env.paths).toEqual(['/v1', '/v1'])
    expect(await env.hostRelay.prepare(host, binding, signal)).toBe('failed')
    env.policy.supported = true
    env.paths.length = 0
    env.grants.viewer.pin = 'wrong'
    await expect(attempt()).rejects.toThrow()
    for (const token of ['kr1.access', 'access', vector.ordinary, vector.token]) {
      env.grants.viewer = { ...env.issue(vector.f), token }
      await expect(attempt()).rejects.toThrow()
    }
    expect(env.paths).toEqual([])
    expect(env.messages).toEqual([])
  })
})
