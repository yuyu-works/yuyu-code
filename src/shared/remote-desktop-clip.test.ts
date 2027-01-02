import { describe, expect, it, vi } from 'vitest'
import { Channel } from './remote/channel'
import { RelayPace } from './remote/relay-pace'
import { StreamMux, type MuxStream, type StreamMuxTransport } from './remote/stream-mux'
import { ViewerClipLane, writeClipFrame } from './remote-desktop-clip-lane'
import {
  encodeRemoteDesktopVideoFrame,
  RemoteDesktopVideoStreamDecoder,
  REMOTE_DESKTOP_ID,
  REMOTE_DESKTOP_VIDEO_HEADER_BYTES,
  type RemoteDesktopHostToViewerControl,
} from './remote-desktop'
import vectors from './remote/rd-clip-vectors.json'
import {
  CLIP_CHANNEL,
  CLIP_WINDOW,
  ClipDecoder,
  ClipTransfer,
  clipFrame,
  imageInfo,
  ClipPace,
} from './remote-desktop-clip'
import { ViewerClipboard, type ClipboardNotice } from './remote-desktop-viewer-clipboard'
const png = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  ),
)
const offer = (id: number, change = {}) =>
  clipFrame(
    1,
    id,
    png.length,
    new TextEncoder().encode(
      JSON.stringify({ kind: 'image', mime: 'image/png', width: 1, height: 1, ...change }),
    ),
  )
describe('rd/clip', () => {
  it('offers a storage-only image without a control marker', () => {
    const aim = vi.fn()
    const write = vi.fn<(bytes: Uint8Array) => Promise<void>>(async () => {})
    const link = new ClipTransfer({ aim, write, image: async () => {} })
    try {
      link.offer(png, false)
      expect(write).toHaveBeenCalledWith(offer(2))
      expect(aim).not.toHaveBeenCalled()
    } finally {
      link.close()
    }
  })
  it('wraps host offers from the last even number to two', () => {
    const host = new ClipTransfer({ write: async () => {}, image: async () => {} })
    try {
      host['next'] = 0xfffffffc
      expect([host.offer(png), host.offer(png), host.offer(png)]).toEqual([0xfffffffe, 2, 4])
    } finally {
      host.close()
    }
  })
  it('wraps viewer offers from the last odd number to one across lanes', async () => {
    const ids: number[] = []
    const viewer = new ViewerClipboard({
      own: { read: async () => ({ kind: 'none' }), write: async () => {} },
      send() {},
      say() {},
      type() {},
    })
    try {
      viewer['nextOfferId'] = 0xfffffffd
      for (const viewerId of ['v', 'next', 'v']) {
        viewer.lane({ type: 'clip', viewerId, open: true }, async (_, data) => {
          if (data[1] === 1) ids.push(new DataView(data.buffer, data.byteOffset).getUint32(4))
        })
        await viewer.pasteImage(new Blob([png]))
      }
      expect(ids).toEqual([0xffffffff, 1, 3])
    } finally {
      viewer.reset()
    }
  })
  it.each(['drain', 'credit', 'partial', 'queue'])(
    'withdraws a pending last frame at %s',
    async (stall) => {
      const chunks: Uint8Array[] = []
      let blocked = false,
        released = false
      const drained = Promise.withResolvers<void>()
      const waiting = Promise.withResolvers<void>()
      let server!: MuxStream
      let opened = 0
      const client = new StreamMux({
        role: 'initiator',
        transport: {
          sendJson: async (msg) => {
            queueMicrotask(() => host.handleJson(msg))
          },
          sendBytes: async (id, bytes, start) => {
            if (stall === 'queue' && bytes[1] === 3) {
              waiting.resolve()
              await drained.promise
            }
            if (start && !start()) return
            queueMicrotask(() => host.handleBytes(id, bytes.slice()))
          },
          buffered: () => (blocked ? 1e7 : 0),
          drained: () => {
            waiting.resolve()
            return drained.promise
          },
        },
      })
      const host = new StreamMux({
        role: 'responder',
        transport: {
          sendJson: async (msg) => {
            queueMicrotask(() => client.handleJson(msg))
          },
          sendBytes: async (id, bytes) => {
            queueMicrotask(() => client.handleBytes(id, bytes.slice()))
          },
        },
        onIncoming: (req) => {
          server = req.accept({ initWindow: stall === 'partial' ? 20 : 32 })
          const receiver = server
          server.onData((bytes) => {
            chunks.push(bytes)
            if (released) receiver.consume(bytes.length)
          })
        },
      })
      const lane = new ViewerClipLane(
        'v',
        (event) => {
          if (event.open) opened++
        },
        (target, meta, initWindow) => client.openStream(target, { meta, initWindow }),
      )
      try {
        lane.ready({
          type: 'session.ready',
          clipboard: true,
          capabilities: ['clipboard.image'],
        } as RemoteDesktopHostToViewerControl)
        lane.video()
        await vi.waitFor(() => expect(opened).toBe(1))
        if (stall === 'credit') await lane.write('v', new Uint8Array(32))
        blocked = stall === 'drain'
        const last = lane.write('v', clipFrame(3, 7, 0, png))
        if (blocked || stall === 'queue') await waiting.promise
        await new Promise<void>((resolve) => setImmediate(resolve))
        const first = server
        const stop = lane.write('v', clipFrame(4, 7))
        released = true
        blocked = false
        drained.resolve()
        if (stall === 'partial' || stall === 'credit') first.consume(stall === 'credit' ? 32 : 20)
        await Promise.all([last, stop])
        if (stall === 'partial') {
          expect(first.closed).toBe(false)
          expect(opened).toBe(1)
          const decoder = new ClipDecoder()
          expect(chunks.flatMap((bytes) => [...decoder.push(bytes)]).map((f) => f.kind)).toEqual([
            3, 4,
          ])
          await lane.write('v', clipFrame(2, 8))
          expect(chunks.at(-1)?.[1]).toBe(2)
        } else {
          expect(chunks.filter((b) => b[1] === 3)).toHaveLength(0)
          expect(chunks.at(-1)?.[1]).toBe(4)
          expect(opened).toBe(1)
        }
      } finally {
        lane.close()
        client.close()
        host.close()
      }
    },
  )
  it('does not echo cancellation onto the opposite direction with the same number', async () => {
    const gate = Promise.withResolvers<void>()
    const chunks: number[] = []
    let active = true
    const host = new ClipTransfer({
      active: () => active,
      write: async (bytes) => {
        chunks.push(bytes[1]!)
        if (bytes[1] === 3) await gate.promise
      },
      image: async () => {},
    })
    try {
      host.offer(png)
      host.read(clipFrame(2, 2))
      await vi.waitFor(() => expect(chunks).toEqual([1, 3]))
      active = false
      host.read(clipFrame(4, 2))
      active = true
      host.read(offer(2))
      expect(chunks).toEqual([1, 3, 2])
    } finally {
      gate.resolve()
      host.close()
    }
  })
  it('times out after thirty seconds without a complete frame', async () => {
    vi.useFakeTimers()
    const chunks: number[] = []
    const link = new ClipTransfer({
      image: async () => {},
      write: async (b) => {
        chunks.push(b[1]!)
      },
    })
    try {
      link.read(offer(7))
      await vi.advanceTimersByTimeAsync(20000)
      link.read(clipFrame(3, 7, 0, png).subarray(0, 20))
      await vi.advanceTimersByTimeAsync(10001)
      expect(chunks).toEqual([2, 4])
    } finally {
      link.close()
      vi.useRealTimers()
    }
  })
  for (const side of ['host', 'viewer'])
    it.each([
      [7000, 0, false],
      [7000, 730, false],
      [4090, 0, false],
      [4089, 0, false],
      [100, 0, false],
      [9000, 0, false],
      [17000, 0, false],
      [7000, 0, true],
      [9000, 0, true],
      [17000, 0, true],
    ] as const)(
      `limits ${side} clipboard traffic at the channel outlet for %i video bytes and %i ms credit delay (sound: %s)`,
      async (size, delay, sound) => {
        vi.useFakeTimers()
        const pace = new ClipPace()
        let video = 0,
          images = 0
        const channel = (count: (n: number) => void) =>
          new Channel(
            {
              send: { encrypt: async (frame: Uint8Array) => new Uint8Array(frame.length + 16) },
            } as never,
            { write: (frame) => count(frame.length), message() {}, end() {} },
          )
        const screen = channel((n) => (video += n)),
          clip = channel((n) => (images += n))
        const transport = (peer: () => StreamMux): StreamMuxTransport => ({
          sendJson: async (msg) => {
            if (delay && msg.type === 'lane.credit' && msg.stream === clipboard.id)
              setTimeout(() => peer().handleJson(msg), delay)
            else peer().handleJson(msg)
          },
          sendBytes: async (stream, data, start) => {
            if (start && !start()) return
            const outlet = stream === clipboard.id ? clip : screen
            await outlet.send({ kind: 'bytes', stream, data })
            peer().handleBytes(stream, data)
          },
        })
        const client: StreamMux = new StreamMux({
          role: 'initiator',
          transport: transport(() => host),
          rateLimiter: new RelayPace({ ping() {} }),
        })
        const host: StreamMux = new StreamMux({
          role: 'responder',
          transport: transport(() => client),
          rateLimiter: new RelayPace({ ping() {} }),
          onIncoming(req) {
            const stream = req.accept({ initWindow: CLIP_WINDOW })
            stream.onData((part) => stream.consume(part.length))
          },
        })
        const open = (channel: string, initWindow?: number) =>
          client.openStream(
            { kind: 'plugin', pluginId: REMOTE_DESKTOP_ID, channel },
            { initWindow },
          )
        const videoStream = await open('rd/video', 1_048_576)
        if (sound) await open('rd/audio')
        const clipboard = await open(CLIP_CHANNEL, CLIP_WINDOW)
        clipboard.onData((part) => clipboard.consume(part.length))
        const stream = side === 'host' ? host.getStream(clipboard.id)! : clipboard
        const write = async (data: Uint8Array) => {
          if (data[1] === 3) await writeClipFrame(stream, data)
        }
        const link = new ClipTransfer({ pace, image: async () => {}, write })
        const viewer = new ViewerClipboard({
          own: { read: async () => ({ kind: 'none' }), write: async () => {} },
          send() {},
          type() {},
          say() {},
        })
        const lane = { type: 'clip', viewerId: 'v' } as const
        const send = async (_id: string, data: Uint8Array) => write(data)
        const image = new Uint8Array(5_000_000)
        image.set(png)
        const decoder = new RemoteDesktopVideoStreamDecoder()
        let decoded = 0
        videoStream.onData((chunk) => {
          videoStream.consume(chunk.length)
          const result = decoder.push(chunk)
          if (!result.ok) throw new Error(result.message)
          for (const packet of result.packets) {
            if (side === 'viewer') viewer.picture(packet.payload.length)
            decoded++
          }
        })
        const picture = host.getStream(videoStream.id)!
        const frame = encodeRemoteDesktopVideoFrame({
          kind: 'key',
          seq: 1,
          displayIndex: 0,
          width: 1920,
          height: 1080,
          timestampUs: 0,
          cursorIncluded: false,
          hardwareEncoded: false,
          payload: new Uint8Array(size - REMOTE_DESKTOP_VIDEO_HEADER_BYTES),
        })
        try {
          if (side === 'host') {
            link.offer(image)
            link.read(clipFrame(2, 2))
          } else {
            viewer.lane({ ...lane, open: true }, send)
            await viewer.pasteImage(new Blob([image]))
            viewer.lane({ ...lane, data: clipFrame(2, 1) }, send)
          }
          for (let i = 0; i < 100; i++) {
            await picture.write(frame, {
              picture: side === 'host' ? (bytes) => pace.picture(bytes) : undefined,
            })
            await vi.advanceTimersByTimeAsync(size === 100 ? 200 : 100)
          }
          expect(decoded).toBe(100)
          if (side === 'viewer' && size === 9000)
            expect(video).toBe(100 * (sound ? 8208 + 1040 : 16400))
          // A hundred 100-byte pictures buy 4000 bytes, enough for 14 minimum frames.
          if (side === 'viewer' && size === 100) expect(images).toBe(14 * 272)
          expect(images).toBeGreaterThan(0)
          expect(images / (images + video)).toBeLessThanOrEqual(0.3)
        } finally {
          viewer.reset()
          link.close()
          client.close()
          host.close()
          vi.useRealTimers()
        }
      },
    )
  it.each([
    { at: 'before its first piece', free: true },
    { at: 'in the queue', free: true },
    { at: 'in the queue after a pause', free: false },
    { at: 'half sent', free: false },
  ])('charges the next image for one withdrawn $at: $free', async ({ at, free }) => {
    vi.useFakeTimers()
    const held = Promise.withResolvers<void>()
    const pieces: number[] = []
    const client: StreamMux = new StreamMux({
      role: 'initiator',
      transport: {
        sendJson: async (message) => {
          host.handleJson(message)
        },
        sendBytes: async (id, bytes, start) => {
          if (bytes[1] !== 3) return host.handleBytes(id, bytes)
          if (at === 'half sent') start?.()
          await held.promise
          if (at !== 'half sent' && start && !start()) return
          pieces.push(new DataView(bytes.buffer, bytes.byteOffset).getUint32(4))
          host.handleBytes(id, bytes)
        },
      },
    })
    const host: StreamMux = new StreamMux({
      role: 'responder',
      transport: {
        sendJson: async (message) => {
          client.handleJson(message)
        },
        sendBytes: async (id, bytes) => client.handleBytes(id, bytes),
      },
      onIncoming(request) {
        const stream = request.accept({ initWindow: 1_048_576 })
        stream.onData((bytes) => stream.consume(bytes.length))
      },
    })
    const pace = new ClipPace()
    const stream = await client.openStream({
      kind: 'plugin',
      pluginId: REMOTE_DESKTOP_ID,
      channel: CLIP_CHANNEL,
    })
    const link = new ClipTransfer({
      pace,
      image: async () => {},
      write: (bytes) => writeClipFrame(stream, bytes),
    })
    const image = new Uint8Array(100_000)
    image.set(png)
    const start = () => link.read(clipFrame(2, link.offer(image)!))
    try {
      // Credit for one whole piece.
      pace.picture(20_520)
      for (let i = 0; i < 10; i++) {
        start()
        if (at !== 'before its first piece') await vi.advanceTimersByTimeAsync(4)
        if (at === 'half sent') break
      }
      if (at === 'in the queue after a pause') {
        await vi.advanceTimersByTimeAsync(400)
        pace.picture(1)
      }
      const next = link.offer(image)!
      held.resolve()
      await vi.advanceTimersByTimeAsync(1)
      pieces.length = 0
      link.read(clipFrame(2, next))
      await vi.advanceTimersByTimeAsync(100)
      expect(pieces).toEqual(free ? [next] : [])
      pace.picture(20_520)
      await vi.advanceTimersByTimeAsync(4)
      expect(pieces).toEqual(free ? [next, next] : [next])
    } finally {
      link.close()
      client.close()
      host.close()
      vi.useRealTimers()
    }
  })
  it.each(['request', 'receipt'])(
    'times out a missing %s and lets the next paste start',
    async (stage) => {
      vi.useFakeTimers()
      try {
        const frames: Uint8Array[] = []
        const notices: (ClipboardNotice | null)[] = []
        const viewer = new ViewerClipboard({
          own: { read: async () => ({ kind: 'none' }), write: async () => {} },
          send() {},
          type() {},
          say: (n) => notices.push(n),
        })
        const write = async (_id: string, data: Uint8Array) => {
          frames.push(data)
        }
        viewer.lane({ type: 'clip', viewerId: 'v', open: true }, write)
        await viewer.pasteImage(new Blob([png]))
        if (stage === 'receipt')
          viewer.lane({ type: 'clip', viewerId: 'v', data: clipFrame(2, 1) }, write)
        await vi.advanceTimersByTimeAsync(510)
        expect(notices.at(-1)?.kind).toBe('progress')
        await vi.advanceTimersByTimeAsync(30000)
        expect(notices.at(-1)).toBeNull()
        expect(frames.at(-1)?.[1]).toBe(4)
        await viewer.pasteImage(new Blob([png]))
        expect(frames.filter((frame) => frame[1] === 1)).toHaveLength(2)
        viewer.reset()
      } finally {
        vi.useRealTimers()
      }
    },
  )

  it('stops a last chunk cancelled by a synchronous progress listener', async () => {
    vi.useFakeTimers()
    try {
      const writeImage = vi.fn(async () => {})
      const viewer = new ViewerClipboard({
        own: { read: async () => ({ kind: 'none' }), write: async () => {}, writeImage },
        send() {},
        type() {},
        say: (notice) => {
          if (notice?.kind === 'progress' && notice.percent === 100) notice.cancel()
        },
      })
      const lane = { type: 'clip', viewerId: 'v' } as const
      const write = async () => {}
      viewer.lane({ ...lane, open: true }, write)
      viewer.lane({ ...lane, data: offer(1) }, write)
      await vi.advanceTimersByTimeAsync(510)
      viewer.lane({ ...lane, data: clipFrame(3, 1, 0, png) }, write)
      await vi.advanceTimersByTimeAsync(0)
      expect(writeImage).not.toHaveBeenCalled()
      viewer.reset()
    } finally {
      vi.useRealTimers()
    }
  })

  it('offers the same text again after the host acknowledges an image', async () => {
    const sent: string[] = []
    let text = 'A'
    const viewer = new ViewerClipboard({
      own: {
        read: async () => (text ? { kind: 'text', text } : { kind: 'none' }),
        write: async () => {},
      },
      send: (part) => sent.push(part.text),
      type() {},
      say() {},
    })
    viewer.lane({ type: 'clip', viewerId: 'v', open: true }, async () => {})
    await viewer.offer()
    text = ''
    await viewer.pasteImage(new Blob([png]))
    viewer.imageStatus('pasted', 1)
    text = 'A'
    await viewer.offer()
    expect(sent).toEqual(['A', 'A'])
    viewer.reset()
  })

  it.each(['disconnect', 'cancel', 'replace', 'copy', 'normal'])(
    'checks an image waiting behind text on %s',
    async (reason) => {
      let stamp = 1
      const end = Promise.withResolvers<void>()
      const writes: string[] = []
      const viewer = new ViewerClipboard({
        own: {
          sequence: async () => stamp,
          read: async () => ({ kind: 'none' }),
          write: async () => {
            await end.promise
            writes.push('text')
          },
          writeImage: async () => {
            writes.push('image')
          },
        },
        say() {},
        type() {},
        send() {},
      })
      const lane = { type: 'clip', viewerId: 'v' } as const
      const write = async () => {}
      viewer.lane({ ...lane, open: true }, write)
      const text = viewer.receive({ type: 'clipboard', id: 1, part: 0, parts: 1, text: 'text' })
      const push = (data: Uint8Array) => viewer.lane({ ...lane, data }, write)
      push(offer(1))
      await Promise.resolve()
      push(clipFrame(3, 1, 0, png))
      if (reason === 'disconnect') viewer.lane({ ...lane, open: false }, write)
      if (reason === 'cancel') push(clipFrame(4, 1))
      if (reason === 'replace') push(offer(2))
      if (reason === 'copy') stamp++
      expect.soft(writes).toEqual([])
      end.resolve()
      await text
      await new Promise<void>((r) => setImmediate(r))
      viewer.reset()
      expect(writes).toEqual(reason === 'normal' ? ['text', 'image'] : ['text'])
    },
  )
  it.each([50, 100, 101, 200])(
    'checks the age of a blur sample returned after %i ms',
    async (delay) => {
      vi.useFakeTimers()
      let stamp = 1
      let local = 'A'
      const sample = Promise.withResolvers<number>()
      const notices: (ClipboardNotice | null)[] = []
      const writeImage = vi.fn(async () => {
        local = 'image'
      })
      const viewer = new ViewerClipboard({
        own: {
          sequence: vi.fn(async () => stamp).mockReturnValueOnce(sample.promise),
          read: async () => ({ kind: 'text', text: local }),
          write: async () => {},
          writeImage,
        },
        say: (n) => notices.push(n),
        type() {},
        send() {},
      })
      const lane = { type: 'clip', viewerId: 'v' } as const
      const write = async () => {}
      try {
        viewer.lane({ ...lane, open: true }, write)
        viewer.windowFocus(false)
        if (delay === 200) {
          await vi.advanceTimersByTimeAsync(100)
          local = 'B'
          stamp++
        }
        await vi.advanceTimersByTimeAsync(delay === 200 ? 100 : delay)
        sample.resolve(stamp)
        await vi.advanceTimersByTimeAsync(350 - delay)
        viewer.lane({ ...lane, data: offer(1) }, write)
        await vi.advanceTimersByTimeAsync(6)
        viewer.lane({ ...lane, data: clipFrame(3, 1, 0, png) }, write)
        await vi.advanceTimersByTimeAsync(0)
        const prompts = notices.filter((n) => n?.kind === 'imageBlocked')
        if (delay > 100) {
          expect(local).toBe(delay === 200 ? 'B' : 'A')
          expect(writeImage).not.toHaveBeenCalled()
          expect(prompts).toHaveLength(1)
          await prompts[0]!.retry()
        } else expect(prompts).toHaveLength(0)
        expect(writeImage).toHaveBeenCalledOnce()
        expect(local).toBe('image')
      } finally {
        viewer.reset()
        vi.useRealTimers()
      }
    },
  )

  it.each(['before', 'after', 'changed', 'pending', 'screen'])(
    'keeps receiving across a viewer focus change %s',
    async (when) => {
      let stamp = 1
      const sample = Promise.withResolvers<number>()
      const writes = vi.fn(async () => {})
      const notices: (ClipboardNotice | null)[] = []
      const viewer = new ViewerClipboard({
        own: {
          sequence: () => (when === 'pending' ? sample.promise : Promise.resolve(stamp)),
          read: async () => ({ kind: 'none' }),
          write: async () => {},
          writeImage: writes,
        },
        say: (n) => notices.push(n),
        type() {},
        send() {},
      })
      const lane = { type: 'clip', viewerId: 'v' } as const
      const want = Promise.withResolvers<void>()
      const write = async (_: string, bytes: Uint8Array) => {
        if (bytes[1] === 2) want.resolve()
      }
      const push = (data: Uint8Array) => viewer.lane({ ...lane, data }, write)
      viewer.lane({ ...lane, open: true }, write)
      if (when === 'after' || when === 'screen') {
        push(offer(1))
        await want.promise
      }
      viewer.cancelInput()
      if (when !== 'screen') viewer.windowFocus(false)
      await Promise.resolve()
      if (when === 'changed' || when === 'pending') stamp++
      if (when !== 'after' && when !== 'screen') {
        push(offer(1))
        if (when === 'pending') {
          const asked = vi.fn()
          void want.promise.then(asked)
          await new Promise((resolve) => setImmediate(resolve))
          expect.soft(asked).toHaveBeenCalledOnce()
          sample.resolve(stamp)
        }
        await want.promise
      }
      push(clipFrame(3, 1, 0, png))
      await new Promise((resolve) => setImmediate(resolve))
      viewer.windowFocus(true)
      if (when === 'changed' || when === 'pending') {
        expect(writes).not.toHaveBeenCalled()
        const notice = notices.at(-1)
        expect(notice?.kind).toBe('imageBlocked')
        if (notice?.kind === 'imageBlocked') await notice.retry()
      }
      expect(writes).toHaveBeenCalledOnce()
      viewer.reset()
    },
  )
  it('does not submit an image converted after cancellation', async () => {
    const start = Promise.withResolvers<void>()
    const end = Promise.withResolvers<void>()
    const commit = vi.fn()
    const viewer = new ViewerClipboard({
      own: {
        sequence: async () => 2,
        read: async () => ({ kind: 'none' }),
        write: async () => {},
        writeImage: async (_, signal) => {
          start.resolve()
          await end.promise
          if (!signal?.aborted) commit()
        },
      },
      say() {},
      send() {},
      type() {},
    })
    const lane = { type: 'clip', viewerId: 'v' } as const
    const write = async () => {}
    viewer.lane({ ...lane, open: true }, write)
    viewer.lane({ ...lane, data: offer(1) }, write)
    await Promise.resolve()
    viewer.lane({ ...lane, data: clipFrame(3, 1, 0, png) }, write)
    await start.promise
    viewer.lane({ ...lane, data: clipFrame(4, 1) }, write)
    end.resolve()
    await new Promise<void>((r) => setImmediate(r))
    expect(commit).not.toHaveBeenCalled()
    viewer.reset()
  })
  it('offers a click before the first browser write and retires a stale click', async () => {
    const writeImage = vi.fn(async () => {})
    const notices: (ClipboardNotice | null)[] = []
    const viewer = new ViewerClipboard({
      own: {
        sequence: async () => null,
        read: async () => ({ kind: 'none' }),
        write: async () => {},
        writeImage,
      },
      say: (n) => notices.push(n),
      type() {},
      send() {},
    })
    const lane = { type: 'clip', viewerId: 'v' } as const
    const write = async () => {}
    viewer.lane({ ...lane, open: true }, write)
    for (const id of [1, 2]) {
      viewer.lane({ ...lane, data: offer(id) }, write)
      await Promise.resolve()
      viewer.lane({ ...lane, data: clipFrame(3, id, 0, png) }, write)
      await new Promise<void>((r) => setImmediate(r))
      expect(writeImage).not.toHaveBeenCalled()
      const notice = notices.at(-1)
      expect(notice?.kind).toBe('imageBlocked')
      if (id === 1) viewer.lane({ ...lane, data: clipFrame(4, 1) }, write)
      if (notice?.kind === 'imageBlocked') await notice.retry()
    }
    expect(writeImage).toHaveBeenCalledOnce()
    viewer.reset()
  })
  it('orders incoming images and text on the same viewer clipboard', async () => {
    const end = Promise.withResolvers<void>()
    const written: string[] = []
    const viewer = new ViewerClipboard({
      own: {
        read: async () => ({ kind: 'none' }),
        sequence: async () => 1,
        write: async (text) => {
          written.push(text)
        },
        writeImage: async () => {
          await end.promise
          written.push('image')
        },
      },
      send() {},
      type() {},
      say() {},
    })
    const write = async () => {}
    const lane = { type: 'clip', viewerId: 'v' } as const
    viewer.lane({ ...lane, open: true }, write)
    viewer.lane({ ...lane, data: offer(1) }, write)
    await Promise.resolve()
    viewer.lane({ ...lane, data: clipFrame(3, 1, 0, png) }, write)
    await new Promise<void>((r) => setImmediate(r))
    const text = viewer.receive({ type: 'clipboard', id: 1, part: 0, parts: 1, text: 'last' })
    expect.soft(written).toEqual([])
    end.resolve()
    await text
    expect(written).toEqual(['image', 'last'])
    viewer.reset()
  })

  for (const test of vectors)
    it(test.name, () => {
      const decoder = new ClipDecoder()
      const cancelled: number[] = []
      const received: Uint8Array[] = []
      const link = new ClipTransfer({
        write: async (bytes) => {
          if (bytes[1] === 4) cancelled.push(new DataView(bytes.buffer).getUint32(4))
        },
        image: async (bytes) => {
          received.push(bytes)
        },
      })
      for (const id of test.offers ?? []) link.read(offer(id))
      const result: string[] = []
      const read = () => {
        for (const hex of test.chunks) {
          const bytes = Buffer.from(hex, 'hex')
          for (const frame of decoder.push(bytes)) result.push(frame.kind + ':' + frame.id)
          link.read(bytes)
        }
      }
      if (test.invalid) expect(read).toThrow()
      else {
        read()
        expect(result).toEqual(test.events)
        expect(cancelled).toEqual(test.cancelled ?? [])
      }
      expect(received).toEqual([])
    })
  it('matches the advertised type and dimensions, and ignores unknown offers', () => {
    const written: Uint8Array[] = []
    const link = new ClipTransfer({
      write: async () => {},
      image: async (bytes) => {
        written.push(bytes)
      },
    })
    for (const change of [{ width: 2 }, { mime: 'image/jpeg' }, { kind: 'unknown' }, {}]) {
      link.read(offer(7, change))
      link.read(clipFrame(3, 7, 0, png))
    }
    expect(written).toEqual([png])
    expect(imageInfo(Buffer.from('ffd8ffc0000b080001000201011100ffd9', 'hex'))).toMatchObject({
      width: 2,
      height: 1,
      mime: 'image/jpeg',
    })
  })
  it.each(['ready first', 'video first'])(
    'opens only after both streams, once, tolerating refusal (%s)',
    async (order) => {
      const calls: unknown[] = []
      const lane = new ViewerClipLane(
        'x',
        () => {},
        async (target, meta) => {
          calls.push([target.channel, meta])
          throw new Error('Unavailable')
        },
      )
      const ready = {
        type: 'session.ready',
        clipboard: true,
        capabilities: ['clipboard.image'],
      } as RemoteDesktopHostToViewerControl
      lane.ready({ ...ready, capabilities: [] } as RemoteDesktopHostToViewerControl)
      if (order === 'ready first') lane.ready(ready)
      else lane.video()
      expect(calls).toEqual([])
      lane.video()
      lane.ready(ready)
      lane.ready(ready)
      await Promise.resolve()
      expect(calls).toEqual([['rd/clip', { viewerId: 'x', v: 1 }]])
      expect(lane.connected).toBe(false)
    },
  )
  it('does not read an oversized browser image or reuse input from a prior lane', async () => {
    const events: unknown[] = []
    const viewer = new ViewerClipboard({
      own: { read: async () => ({ kind: 'none' }), write: async () => {} },
      send() {},
      type() {},
      say: (m) => events.push(m),
    })
    const attach = (id: string) =>
      viewer.lane({ type: 'clip', viewerId: id, open: true }, async () => {
        events.push('sent')
      })
    attach('a')
    await viewer.pasteImage({
      size: 20 * 1024 * 1024 + 1,
      arrayBuffer: async () => {
        events.push('read')
        return png.buffer
      },
    })
    const reading = viewer.pasteImage(new Blob([png]))
    attach('b')
    await reading
    expect(events.filter(Boolean)).toEqual([{ kind: 'large' }])
  })
  it('gates browser pastes on a negotiated stream, rejects private, text and oversized copies and retries blocked writes on click', async () => {
    const frames: Uint8Array[] = []
    const said: (ClipboardNotice | null)[] = []
    let blocked = true
    let held: 'none' | 'private' | 'long' = 'none'
    const viewer = new ViewerClipboard({
      own: {
        read: async () => ({ kind: held }),
        write: async () => {},
        writeImage: async () => {
          if (blocked) throw new Error('needs click')
        },
      },
      say: (m) => said.push(m),
      send() {},
      type() {},
    })
    const paste = () => viewer.pasteImage(new Blob([png]))
    await paste()
    const read = (data: Uint8Array) => viewer.lane({ type: 'clip', viewerId: 'a', data }, send)
    const send = async (_id: string, data: Uint8Array) => {
      frames.push(data)
    }
    viewer.lane({ type: 'clip', viewerId: 'a', open: true }, send)
    held = 'private'
    await paste()
    held = 'long'
    await paste()
    held = 'none'
    const large = png.slice()
    new DataView(large.buffer).setUint32(16, 40000001)
    await viewer.pasteImage(new Blob([large]))
    expect(said.at(-1)?.kind).toBe('large')
    expect(frames).toEqual([])
    await paste()
    expect(frames[0]?.[1]).toBe(1)
    expect(frames[0]?.[3]).toBe(1)
    read(offer(5))
    read(clipFrame(3, 5, 0, png))
    await vi.waitFor(() => expect(said.at(-1)?.kind).toBe('imageBlocked'))
    const notice = said.at(-1)
    expect(notice?.kind).toBe('imageBlocked')
    blocked = false
    if (notice?.kind === 'imageBlocked') await notice.retry()
    expect(said.at(-1)).toBeNull()
  })
})
