import { streamFrameBytes } from '@shared/remote/channel'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { PortError } from '@shared/port-rpc'
import { StreamMux, type MuxStream } from '@shared/remote/stream-mux'
import {
  encodeRemoteDesktopControlMessage,
  encodeRemoteDesktopVideoFrame,
  REMOTE_DESKTOP_ID,
  type RemoteDesktopVideoPacket,
} from '@shared/remote-desktop'
import { DataLaneRouter, type IncomingLaneRequest, type DataLaneRouteKind } from './data-lane'
import { bridgeRemoteDesktopDataLane } from './device-remote-desktop'
import { loadMediaPeers } from './peers'
import { MEDIA_CHANNEL, systemClock, type MediaConnection } from './rd-media/line'
import { path, signals } from './rd-media/testing'
import { MediaViewer } from './rd-media/viewer'
import { HostViewer } from './rd-viewer-lane'

const viewerId = 'rd_viewer'
const connection: MediaConnection = { peers: {} as MediaConnection['peers'], stun: [] }
const target = (channel: string) => ({
  kind: 'plugin' as const,
  pluginId: REMOTE_DESKTOP_ID,
  channel,
})
function picture(kind: RemoteDesktopVideoPacket['kind'], seq: number): RemoteDesktopVideoPacket {
  return {
    kind,
    seq,
    width: 640,
    height: 480,
    displayIndex: 0,
    cursorIncluded: false,
    hardwareEncoded: true,
    timestampUs: 1000,
    payload: Uint8Array.of(4, 5, 6),
  }
}

function bridge(
  dedicated = false,
  peers: MediaConnection | null = connection,
  requestedViewer = viewerId,
) {
  const router = new DataLaneRouter()
  const owner = new AbortController()
  const messages: unknown[] = []
  const opened: unknown[] = []
  const ports = new Map<string, { send(message: unknown): void; close(): void }>()
  const off = bridgeRemoteDesktopDataLane(
    router,
    async (params) => {
      opened.push(params)
      const port: { send(message: unknown): void; close(): void } = {
        send: () => {},
        close: () => {},
      }
      ports.set(params.channel, port)
      return {
        send: (msg) => messages.push(msg),
        onMessage: (fn) => {
          port.send = fn
          fn({ type: 'lane.ack', ok: true })
        },
        onClose: (fn) => {
          port.close = fn
        },
        close: () => {},
      }
    },
    () => {},
    dedicated
      ? {
          viewerId: requestedViewer,
          rdSessionId: 'session',
          media: peers?.register ? peers : undefined,
          signal: owner.signal,
          active: () => {},
          leaving: () => {},
          release: () => {},
          rejected: () => {},
        }
      : undefined,
    () => peers,
  )
  let buffered = 0
  async function open(
    channel: string,
    route: DataLaneRouteKind = 'direct',
    kind = 'desktop',
    id = 'one',
    media = false,
    laneId?: symbol,
    viewer = requestedViewer,
  ) {
    const stream = signals()
    Object.assign(stream.host, { end: async () => {} })
    const wrote: Uint8Array[] = []
    stream.host.write = async (bytes) => {
      wrote.push(bytes)
      stream.viewer.push(bytes)
    }
    const accept = vi.fn(() => stream.host as unknown as MuxStream)
    const reject = vi.fn<(error?: PortError) => void>()
    await router.dispatch({
      laneId,
      streamId: 1,
      initWindow: 1024,
      device: { id, kind, name: 'Viewer' } as IncomingLaneRequest['device'],
      target: target(channel),
      meta: { viewerId: viewer, ...(media ? { media: true } : {}) },
      via: route.endsWith('-relay') ? 'relay' : 'direct',
      acceptVia: route,
      bufferedBytes: () => buffered,
      accept,
      reject,
    })
    return {
      stream: stream.host,
      viewer: stream.viewer,
      wrote,
      accept,
      reject,
      port: ports.get(channel)!,
    }
  }
  return {
    router,
    owner,
    off,
    open,
    messages,
    opened,
    buffer: (n: number) => {
      buffered = n
    },
  }
}

describe('reliable picture backlog', () => {
  async function limitCredit(video: ReturnType<typeof signals>['host']) {
    vi.useFakeTimers()
    const received: Uint8Array[] = []
    let unfinished = 0
    const mux = new StreamMux({
      role: 'responder',
      transport: {
        sendJson: async () => {},
        sendBytes: async (_, bytes) => {
          received.push(bytes)
        },
      },
      onIncoming(request) {
        const stream = request.accept()
        video.write = (data, options) => {
          unfinished += data.length
          return stream.write(data, options).finally(() => {
            unfinished -= data.length
          })
        }
      },
    })
    onTestFinished(() => {
      mux.close()
      vi.useRealTimers()
    })
    mux.handleJson({
      type: 'lane.open',
      stream: 1,
      target: target('rd/video'),
      initWindow: 1024,
    })
    await Promise.resolve()
    return {
      received,
      unfinished: () => unfinished,
      release: () => mux.handleJson({ type: 'lane.credit', stream: 1, addBytes: 1_048_576 }),
    }
  }

  it.each([
    ['direct', 'before'],
    ['rd-relay', 'before'],
    ['direct', 'after'],
    ['rd-relay', 'after'],
  ] as const)(
    'finishes the started picture across consecutive capture pauses over %s with a key %s credit',
    async (route, when) => {
      const b = bridge(route === 'rd-relay')
      onTestFinished(b.off)
      const control = await b.open('rd/control', route, 'ios')
      const video = await b.open('rd/video', route, 'ios')
      const { received, unfinished, release } = await limitCredit(video.stream)
      const send = (data: Uint8Array) => video.port.send({ type: 'lane.data', data })
      const first = encodeRemoteDesktopVideoFrame({
        ...picture('key', 3),
        payload: new Uint8Array(2000),
      })
      const last = encodeRemoteDesktopVideoFrame({ ...picture('key', 6), displayIndex: 1 })
      send(first)
      await vi.advanceTimersByTimeAsync(0)
      expect(Buffer.concat(received)).toEqual(Buffer.from(first.subarray(0, 1024)))
      send(encodeRemoteDesktopVideoFrame(picture('delta', 4)))
      video.port.send({ type: 'lane.discardPictures' })
      expect(video.stream.closed).toBe(false)
      send(encodeRemoteDesktopVideoFrame(picture('key', 5)))
      video.port.send({ type: 'lane.discardPictures' })
      expect(video.stream.closed).toBe(false)
      expect(control.stream.closed).toBe(false)
      if (when === 'before') send(last)
      await vi.advanceTimersByTimeAsync(2000)
      release()
      if (when === 'after') {
        await vi.advanceTimersByTimeAsync(0)
        send(last)
      }
      await vi.advanceTimersByTimeAsync(0)
      expect(unfinished()).toBe(0)
      expect(Buffer.concat(received)).toEqual(Buffer.concat([first, last]))
      expect(b.messages).not.toContainEqual(expect.objectContaining({ stalled: true }))
    },
  )

  it.each(['bytes', 'age'])(
    'sheds whole pictures on %s while control still flows',
    async (limit) => {
      const b = bridge()
      const control = await b.open('rd/control', 'own-relay')
      const video = await b.open('rd/video', 'own-relay')
      onTestFinished(b.off)
      const { received, unfinished, release } = await limitCredit(video.stream)
      const frame = (kind: 'key' | 'delta', seq: number, bytes = 100) =>
        encodeRemoteDesktopVideoFrame({ ...picture(kind, seq), payload: new Uint8Array(bytes) })
      const send = (data: Uint8Array) => video.port.send({ type: 'lane.data', data })
      const first = frame('key', 1, 2000)
      send(first.subarray(0, 1500))
      await vi.advanceTimersByTimeAsync(0)
      expect(Buffer.concat(received)).toEqual(Buffer.from(first.subarray(0, 1024)))
      send(Buffer.concat([first.subarray(1500), frame('delta', 2)]))
      if (limit === 'age') await vi.advanceTimersByTimeAsync(1600)
      else {
        send(frame('delta', 3, 1_572_864))
        for (let i = 4; i < 100; i++) send(frame('delta', i, 41_667))
      }
      send(frame('key', 100))
      const cursor = Uint8Array.of(7)
      control.port.send({ type: 'lane.data', data: cursor })
      expect(control.wrote).toEqual([cursor])
      const pressure = () =>
        b.messages.filter((m) => (m as { type: string }).type === 'lane.backpressure')
      expect(unfinished()).toBeLessThanOrEqual(256 * 1024)
      expect(pressure().at(-1)).toMatchObject({ stalled: true, bufferedBytes: unfinished() })
      expect(pressure()).not.toContainEqual(expect.objectContaining({ stalled: false }))
      release()
      await vi.advanceTimersByTimeAsync(50)
      expect(unfinished()).toBe(0)
      expect(Buffer.concat(received)).toEqual(Buffer.from(first))
      const credited = () =>
        b.messages.reduce<number>((total, raw) => {
          const message = raw as { type: string; bytes: number }
          return total + (message.type === 'lane.picture' ? message.bytes : 0)
        }, 0)
      expect(credited()).toBe(received.reduce((n, b) => n + streamFrameBytes(b.byteLength), 0))
      expect(pressure().at(-1)).toMatchObject({ stalled: false })
      send(frame('delta', 101))
      send(frame('key', 102))
      await vi.advanceTimersByTimeAsync(0)
      expect(Buffer.concat(received)).toEqual(Buffer.concat([first, frame('key', 102)]))
      await vi.advanceTimersByTimeAsync(50)
      expect(credited()).toBe(received.reduce((n, b) => n + streamFrameBytes(b.byteLength), 0))
    },
  )
})

describe('existing Remote Desktop traffic', () => {
  it.each<[DataLaneRouteKind, string, boolean]>([
    ['direct', 'desktop', false],
    ['p2p', 'desktop', true],
    ['direct', 'ios', false],
    ['direct', 'android', false],
    ['direct', 'harmonyos', false],
    ['direct', 'web', false],
    ['own-relay', 'desktop', false],
    ['official-relay', 'desktop', false],
    ['ssh', 'desktop', false],
    ['rd-relay', 'desktop', false],
  ])(
    'keeps every chunk and port message on %s for %s (opt-in %s, no limits)',
    async (route, kind, media) => {
      const dedicated = route === 'rd-relay'
      const b = bridge(dedicated)
      if (dedicated) expect(b.router.hasPlugin(REMOTE_DESKTOP_ID, MEDIA_CHANNEL)).toBe(false)
      const control = await b.open('rd/control', route, kind, 'one', media)
      const video = await b.open('rd/video', route, kind, 'one', media)
      expect(b.opened).toEqual(
        ['rd/control', 'rd/video'].map((channel) => ({
          channel,
          device: { id: 'one', name: 'Viewer' },
          via: route.endsWith('-relay') ? 'relay' : route === 'p2p' ? 'p2p' : 'direct',
          meta: { viewerId, ...(media ? { media: true } : {}) },
          ...(dedicated ? { rdSessionId: 'session' } : {}),
        })),
      )
      const key = encodeRemoteDesktopVideoFrame(picture('key', 1))
      const chunks = [key.subarray(0, 7), key.subarray(7)]
      const ack = encodeRemoteDesktopControlMessage({ type: 'video.ack', seq: 1 })
      control.stream.push(ack)
      control.port.send({ type: 'lane.data', data: ack })
      await Promise.resolve()
      b.buffer(12345)
      for (const data of chunks) video.port.send({ type: 'lane.data', data })
      await Promise.resolve()
      video.stream.finish()
      await video.stream.cancel()
      expect(control.wrote).toEqual([ack])
      expect(video.wrote).toEqual(chunks)
      expect(b.messages).toEqual([
        { type: 'lane.data', data: ack },
        { type: 'lane.backpressure', bufferedBytes: 12345 },
        { type: 'lane.end' },
        { type: 'lane.close' },
      ])
      b.off()
    },
  )

  it.each<[DataLaneRouteKind, boolean, boolean]>([
    ['direct', false, true],
    ['lan-direct', true, false],
    ['p2p', false, true],
    ['own-relay', true, true],
    ['official-relay', true, true],
    ['rd-relay', false, true],
    ['rd-relay', true, false],
    ['ssh', true, true],
  ])(
    'keeps viewer packets, stream opens and acks on %s (feature %s, library %s)',
    async (routeKind, feature, library) => {
      const control = signals()
      const video = signals()
      const sent: Uint8Array[] = []
      control.viewer.write = async (bytes) => {
        sent.push(bytes)
      }
      const opens: unknown[] = []
      const lane = {
        routeKind,
        closed: false,
        welcome: { features: feature ? ['remote-desktop-media'] : [] },
        answers: vi.fn(),
        openStream: async (t: unknown, meta?: unknown) => {
          opens.push([t, meta])
          return (opens.length === 1 ? control : video).viewer as unknown as MuxStream
        },
      }
      const packets: RemoteDesktopVideoPacket[] = []
      const viewer = new HostViewer(
        viewerId,
        lane,
        { control: () => {}, closed: () => {}, packet: (p) => packets.push(p), warn: () => {} },
        library ? connection : null,
      )
      const { signal } = new AbortController()
      await viewer.openControl({ mode: 'view' }, signal)
      await viewer.openVideo(signal)
      const frames = [picture('config', 0), picture('key', 1), picture('delta', 2)]
      for (const packet of frames) {
        await video.host.write(encodeRemoteDesktopVideoFrame(packet))
        expect(packets.at(-1)).toEqual(packet)
      }
      const acks = [
        { type: 'video.ack', seq: 1 },
        { type: 'video.ack', seq: 2, decodeMs: 5 },
      ] as const
      for (const ack of acks) viewer.write(ack)
      expect(opens).toEqual([
        [target('rd/control'), { viewerId, mode: 'view' }],
        [target('rd/video'), { viewerId }],
      ])
      expect(sent).toEqual(acks.map((ack) => encodeRemoteDesktopControlMessage(ack)))
      expect(packets).toEqual(frames)
      viewer.close()
    },
  )
})

const limits = { type: 'lane.limits', bitrateBps: 12_000_000, fps: 60 }

it.each(['ios', 'android', 'harmonyos'])(
  'binds %s media to its active opted-in video',
  async (kind) => {
    for (const route of ['direct', 'lan-direct', 'p2p'] as const) {
      const b = bridge()
      onTestFinished(b.off)
      const lane = Symbol()
      const open = (channel: string, media = false, owner = lane, viewer = viewerId) =>
        b.open(channel, route, kind, 'one', media, owner, viewer)
      await open('rd/control', true)
      const video = await open('rd/video', true)
      expect((await open(MEDIA_CHANNEL)).reject).toHaveBeenCalledOnce()
      video.port.send(limits)
      expect((await open(MEDIA_CHANNEL, false, Symbol())).reject).toHaveBeenCalledOnce()
      expect((await open(MEDIA_CHANNEL, false, lane, 'other')).reject).toHaveBeenCalledOnce()
      const media = await open(MEDIA_CHANNEL)
      expect(media.accept).toHaveBeenCalledWith({ initWindow: 262144 })
      video.port.close()
      expect(media.stream.closed).toBe(true)
    }
  },
)

it.each<[DataLaneRouteKind, string, boolean]>([
  ['direct', 'web', true],
  ['direct', 'unknown', true],
  ['own-relay', 'ios', true],
  ['official-relay', 'android', true],
  ['direct', 'harmonyos', false],
])('declines media for %s / %s with opt-in %s', async (route, kind, optIn) => {
  const b = bridge()
  onTestFinished(b.off)
  const video = await b.open('rd/video', route, kind, 'one', optIn)
  video.port.send(limits)
  expect(b.opened).toMatchObject([{ meta: { viewerId, ...(optIn ? { media: false } : {}) } }])
  expect((await b.open(MEDIA_CHANNEL, route, kind)).reject).toHaveBeenCalledOnce()
})

it('reports the outstanding reliable stall again when media falls back before drain', async () => {
  vi.useFakeTimers()
  const { peers, link } = path(systemClock)
  link.loss = 0
  const media = { peers, stun: [] }
  const b = bridge(false, media)
  const show = vi.fn()
  const viewer = new MediaViewer({ show })
  const video = await b.open('rd/video', 'p2p', 'desktop', 'one', true)
  const mux = new StreamMux({
    role: 'responder',
    transport: { sendJson: async () => {}, sendBytes: async () => {} },
    onIncoming(request) {
      const stream = request.accept()
      video.stream.write = (bytes, options) => stream.write(bytes, options)
    },
  })
  onTestFinished(() => {
    viewer.close()
    mux.close()
    b.off()
    vi.useRealTimers()
  })
  mux.handleJson({ type: 'lane.open', stream: 1, target: target('rd/video'), initWindow: 1024 })
  await Promise.resolve()
  video.port.send(limits)
  const send = (frame: RemoteDesktopVideoPacket) =>
    video.port.send({ type: 'lane.data', data: encodeRemoteDesktopVideoFrame(frame) })
  send(picture('config', 0))
  send(picture('key', 1))
  send({ ...picture('delta', 2), payload: new Uint8Array(2000) })
  send(picture('delta', 3))
  await vi.advanceTimersByTimeAsync(1600)
  const stalled = expect.objectContaining({ type: 'lane.backpressure', stalled: true })
  expect(b.messages).toContainEqual(stalled)

  const signaling = await b.open(MEDIA_CHANNEL, 'p2p')
  viewer.connect(signaling.viewer, media)
  vi.advanceTimersByTime(120)
  send(picture('key', 4))
  vi.advanceTimersByTime(150)
  expect(show).toHaveBeenLastCalledWith(picture('key', 4))

  b.messages.length = 0
  await signaling.stream.cancel()
  expect(b.messages[0]).toEqual({ type: 'lane.rate' })
  expect(b.messages.slice(1)).toContainEqual(stalled)
  const drained = expect.objectContaining({ type: 'lane.backpressure', stalled: false })
  expect(b.messages).not.toContainEqual(drained)
  mux.handleJson({ type: 'lane.credit', stream: 1, addBytes: 4096 })
  await vi.advanceTimersByTimeAsync(50)
  expect(b.messages).toContainEqual(drained)
})

describe('the signaling stream belongs to one live video stream', () => {
  const relay = { ...connection, register: async () => null }

  it('requires the dedicated viewer and its accepted video before allowing six attempts', async () => {
    const b = bridge(true, relay)
    const open = (channel: string, viewer = viewerId) =>
      b.open(channel, 'rd-relay', 'desktop', 'one', true, undefined, viewer)
    await open('rd/control')
    expect((await open(MEDIA_CHANNEL)).accept).not.toHaveBeenCalled()
    const video = await open('rd/video')
    video.port.send(limits)
    expect((await open(MEDIA_CHANNEL, 'stranger')).accept).not.toHaveBeenCalled()
    for (let i = 0; i < 6; i++) {
      const media = await open(MEDIA_CHANNEL)
      expect(media.accept).toHaveBeenCalledOnce()
      await media.stream.cancel()
    }
    expect((await open(MEDIA_CHANNEL)).reject).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'busy' }),
    )
    b.off()
  })

  it.each(['control', 'video', 'revoked'])(
    'stops dedicated media and both directions of side traffic immediately on %s close',
    async (cause) => {
      vi.useFakeTimers()
      const { peers, link } = path(systemClock)
      link.relay = true
      link.loss = 0
      const b = bridge(true, { ...relay, peers })
      const show = vi.fn()
      const side = vi.fn()
      const viewer = new MediaViewer({ show, side })
      onTestFinished(() => {
        viewer.close()
        b.off()
        vi.useRealTimers()
      })
      const open = (channel: string) => b.open(channel, 'rd-relay', 'desktop', 'one', true)
      const control = await open('rd/control')
      const video = await open('rd/video')
      video.port.send(limits)
      const media = await open(MEDIA_CHANNEL)
      expect(media.accept).toHaveBeenCalledOnce()
      viewer.connect(media.viewer, { peers, stun: [] })
      vi.advanceTimersByTime(120)
      const send = (frame: RemoteDesktopVideoPacket) =>
        video.port.send({ type: 'lane.data', data: encodeRemoteDesktopVideoFrame(frame) })
      send(picture('config', 0))
      send(picture('key', 1))
      vi.advanceTimersByTime(150)
      expect(viewer.viaNode).toBe(true)
      expect(show).toHaveBeenLastCalledWith(picture('key', 1))

      const input = Buffer.from('input')
      const cursor = { type: 'lane.side', data: Buffer.from('cursor') }
      expect(viewer.sendSide(input)).toBe(true)
      video.port.send(cursor)
      vi.advanceTimersByTime(120)
      expect(b.messages).toContainEqual({ type: 'lane.side', data: input })
      expect(side).toHaveBeenCalledExactlyOnceWith(cursor.data)

      // Copies still in flight must also stop when the host starts saying goodbye.
      b.messages.length = 0
      side.mockClear()
      viewer.sendSide(input)
      video.port.send(cursor)
      if (cause === 'revoked') b.owner.abort()
      else (cause === 'control' ? control : video).port.send({ type: 'lane.close' })
      expect(media.stream.closed).toBe(true)
      const sent = link.sent
      expect(viewer.sendSide(input)).toBe(false)
      video.port.send(cursor)
      video.port.send(limits)
      send(picture('key', 2))
      vi.advanceTimersByTime(120)
      expect(link.sent).toBe(sent)
      expect(b.messages).toEqual([])
      expect(side).not.toHaveBeenCalled()
      expect(video.wrote).toEqual([])
      expect((await open(MEDIA_CHANNEL)).accept).not.toHaveBeenCalled()
      expect(control.stream.closed).toBe(false)
    },
  )

  it.each([` ${viewerId}`, `${viewerId}\t`])(
    'refuses media for a padded viewer id %j',
    async (id) => {
      const b = bridge(false, connection, id)
      const video = await b.open('rd/video', 'direct', 'desktop', 'one', true)
      video.port.send(limits)
      const attempt = await b.open(MEDIA_CHANNEL)
      expect(attempt.reject).toHaveBeenCalledWith(expect.objectContaining({ code: 'forbidden' }))
      expect(attempt.accept).not.toHaveBeenCalled()
      expect(b.opened).toMatchObject([{ meta: { viewerId: id, media: false } }])
      video.port.close()
    },
  )

  it('refuses strangers, routes without media and a seventh attempt', async () => {
    const b = bridge()
    const refused = async (
      route: DataLaneRouteKind,
      id: string,
      code: string,
      kind = 'desktop',
    ) => {
      const attempt = await b.open(MEDIA_CHANNEL, route, kind, id)
      expect(attempt.reject).toHaveBeenCalledWith(expect.objectContaining({ code }))
      expect(attempt.accept).not.toHaveBeenCalled()
    }
    await refused('direct', 'one', 'forbidden')
    const video = await b.open('rd/video', 'direct', 'desktop', 'one', true)
    await refused('direct', 'one', 'forbidden')
    video.port.send(limits)
    await refused('direct', 'two', 'forbidden')
    expect(
      (await b.open(MEDIA_CHANNEL, 'direct', 'desktop', 'one', false, Symbol())).accept,
    ).not.toHaveBeenCalled()
    await refused('direct', 'one', 'forbidden', 'web')
    await refused('own-relay', 'one', 'forbidden')
    await refused('ssh', 'one', 'forbidden')
    await refused('main-relay', 'one', 'restricted')
    for (let n = 0; n < 6; n++) {
      const attempt = await b.open(MEDIA_CHANNEL)
      expect(attempt.accept).toHaveBeenCalledOnce()
      await attempt.stream.cancel()
    }
    await refused('direct', 'one', 'busy')
    const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 60_001)
    try {
      const retry = await b.open(MEDIA_CHANNEL)
      expect(retry.accept).toHaveBeenCalledOnce()
      await retry.stream.cancel()
    } finally {
      clock.mockRestore()
    }
    video.port.close()
    const absent = bridge(false, null)
    expect((await absent.open(MEDIA_CHANNEL)).reject).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'unsupported' }),
    )
  })

  it.each(['end', 'cancel', 'owner', 'port', 'eof', 'bad video', 'detach'])(
    'cancels signaling immediately on %s',
    async (reason) => {
      const b = bridge()
      const video = await b.open('rd/video', 'direct', 'desktop', 'one', true)
      video.port.send(limits)
      const media = await b.open(MEDIA_CHANNEL)
      expect(media.accept).toHaveBeenCalledOnce()
      switch (reason) {
        case 'end':
          video.stream.finish()
          break
        case 'cancel':
          void video.stream.cancel()
          break
        case 'owner':
          video.port.send({ type: 'lane.close' })
          break
        case 'port':
          video.port.close()
          break
        case 'eof':
          video.port.send({ type: 'lane.end' })
          break
        case 'bad video':
          video.port.send({ type: 'lane.data', data: new Uint8Array(64) })
          break
        case 'detach':
          b.off()
          break
      }
      expect(media.stream.closed).toBe(true)
      expect((await b.open(MEDIA_CHANNEL)).accept).not.toHaveBeenCalled()
    },
  )
})

it('restores reliable backlog and every ack on fallback', async () => {
  const peers = await loadMediaPeers(() => {})
  if (!peers) throw new Error('Missing media support')
  const media = { peers, stun: [] }
  const b = bridge(false, media)
  const video = await b.open('rd/video', 'p2p', 'desktop', 'one', true)
  const control = await b.open('rd/control', 'p2p', 'desktop', 'one', true)
  const acks: Uint8Array[] = []
  control.viewer.write = async (bytes) => {
    acks.push(bytes)
  }
  const packets: number[] = []
  let stop!: () => Promise<void>
  const viewer = new HostViewer(
    viewerId,
    {
      routeKind: 'p2p',
      closed: false,
      welcome: { features: ['remote-desktop-media'] },
      answers: vi.fn(),
      openStream: async (t, meta) => {
        if (t.kind !== 'plugin') throw new Error('Unexpected stream')
        if (t.channel === 'rd/control') return control.viewer as unknown as MuxStream
        if (t.channel === 'rd/video') return video.viewer as unknown as MuxStream
        expect(t.channel).toBe(MEDIA_CHANNEL)
        expect(meta).toEqual({ viewerId })
        const signaling = await b.open(MEDIA_CHANNEL, 'p2p')
        stop = () => signaling.stream.cancel()
        return signaling.viewer as unknown as MuxStream
      },
    },
    {
      control: () => {},
      packet: (p) => {
        if (p.kind !== 'config') packets.push(p.seq)
      },
      warn: () => {},
      closed: () => {},
    },
    media,
  )
  const send = (kind: RemoteDesktopVideoPacket['kind'], seq: number) =>
    video.port.send({ type: 'lane.data', data: encodeRemoteDesktopVideoFrame(picture(kind, seq)) })
  try {
    const { signal } = new AbortController()
    await viewer.openControl({}, signal)
    await viewer.openVideo(signal)
    video.port.send(limits)
    const high = { type: 'lane.backpressure', bufferedBytes: 2_000_000 }
    b.buffer(high.bufferedBytes)
    send('config', 1)
    send('key', 2)
    expect(b.messages).toContainEqual(high)
    const switched = vi.fn()
    const back = viewer.openMedia(switched)
    await vi.waitFor(() => expect(b.messages).toContainEqual({ type: 'lane.keyframe' }), {
      timeout: 4500,
    })
    send('key', 3)
    await vi.waitFor(() => expect(packets).toEqual([2, 3]), { timeout: 2000 })
    expect(switched).toHaveBeenCalledExactlyOnceWith('direct')
    expect(b.messages).toContainEqual({ type: 'lane.backpressure', bufferedBytes: 0 })
    const timed = { type: 'video.ack', seq: 3, decodeMs: 0 } as const
    viewer.write({ type: 'video.ack', seq: 3 })
    viewer.write(timed)
    viewer.write({ ...timed, decodeMs: 3 })
    expect(acks).toEqual([encodeRemoteDesktopControlMessage({ type: 'video.ack', seq: 3 })])
    await stop()
    expect(await back).toBe('closed')
    expect(b.messages.slice(-3)).toEqual([{ type: 'lane.rate' }, high, { type: 'lane.keyframe' }])
    send('key', 4)
    send('delta', 5)
    expect(packets).toEqual([2, 3, 4, 5])
    for (const seq of [4, 5]) viewer.write({ type: 'video.ack', seq })
    expect(acks.slice(1)).toEqual(
      [4, 5].map((seq) => encodeRemoteDesktopControlMessage({ type: 'video.ack', seq })),
    )
  } finally {
    viewer.close()
    b.off()
  }
}, 9500)
