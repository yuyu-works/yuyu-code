import { describe, expect, it, vi } from 'vitest'
import { StreamMux, type MuxStream } from './remote/stream-mux'
import { ViewerClipLane } from './remote-desktop-clip-lane'
import type { RemoteDesktopHostToViewerControl } from './remote-desktop'
import vectors from './remote/rd-clip-vectors.json'
import { ClipDecoder, ClipTransfer, clipFrame, imageInfo, ClipPace } from './remote-desktop-clip'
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
          expect(first.closed).toBe(true)
          await vi.waitFor(() => expect(opened).toBe(2))
          expect(chunks.map((b) => b.length)).toEqual([20])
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
  it('replaces a partial frame without dropping the new paste or reusing its old target', async () => {
    const aims: number[] = []
    const chunks: Uint8Array[] = []
    const viewer = new ViewerClipboard({
      own: { read: async () => ({ kind: 'none' }), write: async () => {} },
      aim: (id) => aims.push(id),
      send() {},
      type() {},
      say() {},
    })
    const open = vi.fn(async () => {
      let closed: ((error: { code: string }) => void) | undefined
      return {
        onClose(fn: typeof closed) {
          closed = fn
        },
        onData() {},
        async cancel(error: { code: string }) {
          closed?.(error)
        },
        async write(
          bytes: Uint8Array,
          options?: { signal: AbortSignal; sent?: (n: number) => void },
        ) {
          if (bytes[1] === 3 && options) {
            chunks.push(bytes.subarray(0, 20))
            options.sent?.(20)
            await new Promise<void>((resolve) =>
              options.signal.addEventListener('abort', () => resolve()),
            )
          } else chunks.push(bytes)
        },
      } as unknown as MuxStream
    })
    const lane = new ViewerClipLane('v', (e) => viewer.lane(e, (id, b) => lane.write(id, b)), open)
    try {
      lane.ready({
        type: 'session.ready',
        clipboard: true,
        capabilities: ['clipboard.image'],
      } as RemoteDesktopHostToViewerControl)
      lane.video()
      await vi.waitFor(() => expect(viewer.connected).toBe(true))
      await viewer.pasteImage(new Blob([png]))
      viewer.lane({ type: 'clip', viewerId: 'v', data: clipFrame(2, 1) }, (id, b) =>
        lane.write(id, b),
      )
      await vi.waitFor(() => expect(chunks.length).toBe(2))
      viewer.noteInput({ kind: 'key', code: 'ControlLeft', action: 'down' })
      await viewer.pasteImage(new Blob([png]))
      await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(2))
      await vi.waitFor(() => expect(chunks.map((b) => b[1])).toEqual([1, 3, 1]))
      expect(aims).toEqual([1, 2])
      expect(viewer.connected).toBe(true)
    } finally {
      lane.close()
    }
  })
  it('does not echo cancellation onto the opposite direction with the same number', async () => {
    const gate = Promise.withResolvers<void>()
    const chunks: number[] = []
    const host = new ClipTransfer({
      write: async (bytes, localOnly) => {
        if (!localOnly) chunks.push(bytes[1]!)
        if (bytes[1] === 3) await gate.promise
      },
      image: async () => {},
    })
    try {
      host.offer(png)
      host.read(clipFrame(2, 1))
      await vi.waitFor(() => expect(chunks).toEqual([1, 3]))
      host.read(clipFrame(4, 1))
      host.read(offer(1))
      expect(chunks).toEqual([1, 3, 2])
    } finally {
      gate.resolve()
      host.close()
    }
  })
  it.each(['cancel', 'stall'])('withdraws a blocked sender on peer %s', async (reason) => {
    vi.useFakeTimers()
    const gate = Promise.withResolvers<void>()
    const chunks: number[] = []
    const link = new ClipTransfer({
      write: async (bytes, localOnly) => {
        chunks.push(localOnly ? -bytes[1]! : bytes[1]!)
        if (bytes[1] === 3) await gate.promise
      },
      image: async () => {},
    })
    try {
      link.offer(png)
      link.read(clipFrame(2, 1))
      await vi.advanceTimersByTimeAsync(10)
      if (reason === 'stall') await vi.advanceTimersByTimeAsync(30001)
      else link.read(clipFrame(4, 1))
      expect(chunks).toEqual([1, 3, reason === 'stall' ? 4 : -4])
      expect(link.sending).toBeUndefined()
    } finally {
      gate.resolve()
      link.close()
      vi.useRealTimers()
    }
  })
  it('extends the sender deadline only for drained content with the current number', async () => {
    vi.useFakeTimers()
    const gate = Promise.withResolvers<void>()
    const link = new ClipTransfer({
      write: async (b) => {
        if (b[1] === 3) await gate.promise
      },
      image: async () => {},
    })
    try {
      link.offer(png)
      link.read(clipFrame(2, 1))
      for (let i = 0; i < 3; i++) {
        await vi.advanceTimersByTimeAsync(20000)
        expect(link.sending).toBe(png)
        link.sent(1)
      }
      await vi.advanceTimersByTimeAsync(20000)
      link.sent(2)
      await vi.advanceTimersByTimeAsync(10001)
      expect(link.sending).toBeUndefined()
    } finally {
      gate.resolve()
      link.close()
      vi.useRealTimers()
    }
  })
  it('renews the idle deadline on partial content only for the current offset and id', async () => {
    vi.useFakeTimers()
    const image = vi.fn(async () => {})
    const write = vi.fn(async (_frame: Uint8Array) => {})
    const link = new ClipTransfer({ write, image })
    try {
      for (const id of [1, 2]) {
        link.read(offer(id))
        const frame = clipFrame(3, id === 1 ? 1 : 99, 0, png)
        for (let i = 0; i < 4; i++) {
          await vi.advanceTimersByTimeAsync(10000)
          link.read(frame.subarray(i * 21, i === 3 ? undefined : (i + 1) * 21))
        }
        await Promise.resolve()
        expect(image).toHaveBeenCalledTimes(1)
      }
      expect(write.mock.calls.map(([b]) => b[1])).toEqual([2, 2, 4])
    } finally {
      link.close()
      vi.useRealTimers()
    }
  })
  it('uses small complete fragments when moving picture credit is scarce', async () => {
    vi.useFakeTimers()
    const pace = new ClipPace()
    const sent: number[] = []
    const link = new ClipTransfer({
      pace,
      image: async () => {},
      write: async (bytes) => {
        if (bytes[1] === 3) sent.push(bytes.length)
      },
    })
    try {
      const image = new Uint8Array(20000)
      image.set(png)
      pace.picture(100)
      link.offer(image)
      link.read(clipFrame(2, 1))
      for (let i = 0; i < 15; i++) {
        await vi.advanceTimersByTimeAsync(200)
        pace.picture(100)
      }
      expect(sent.length).toBeGreaterThan(0)
      expect(sent.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual((1600 * 3) / 7)
    } finally {
      link.close()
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
          if (notice?.kind === 'progress' && notice.percent === 100) viewer.cancelInput()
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
      const text = viewer.write('text')
      const push = (data: Uint8Array) => viewer.lane({ ...lane, data }, write)
      push(offer(1))
      await Promise.resolve()
      push(clipFrame(3, 1, 0, png))
      if (reason === 'disconnect') viewer.lane({ ...lane, open: false }, write)
      if (reason === 'cancel') viewer.cancelInput()
      if (reason === 'replace') push(offer(2))
      if (reason === 'copy') stamp++
      end.resolve()
      await text
      await new Promise<void>((r) => setImmediate(r))
      viewer.reset()
      expect(writes).toEqual(reason === 'normal' ? ['text', 'image'] : ['text'])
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
    viewer.cancelInput()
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
      if (id === 1) viewer.cancelInput()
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

  it('waits for an in-flight text write before committing an incoming image', async () => {
    const end = Promise.withResolvers<void>()
    const written: string[] = []
    const viewer = new ViewerClipboard({
      own: {
        read: async () => ({ kind: 'none' }),
        sequence: async () => 1,
        write: async (text) => {
          await end.promise
          written.push(text)
        },
        writeImage: async () => {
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
    const text = viewer.receive({ type: 'clipboard', id: 1, part: 0, parts: 1, text: 'first' })
    viewer.lane({ ...lane, data: offer(2) }, write)
    await Promise.resolve()
    viewer.lane({ ...lane, data: clipFrame(3, 2, 0, png) }, write)
    expect.soft(written).toEqual([])
    end.resolve()
    await text
    await vi.waitFor(() => expect(written).toEqual(['first', 'image']))
    viewer.reset()
  })

  it.each(['host', 'viewer'])('paces %s image chunks on actual picture credit', async (side) => {
    vi.useFakeTimers()
    try {
      const frames: Uint8Array[] = []
      const write = async (data: Uint8Array) => {
        frames.push(data)
      }
      const pace = new ClipPace()
      const host = new ClipTransfer({ pace, write, image: async () => {} })
      const viewer = new ViewerClipboard({
        own: { read: async () => ({ kind: 'none' }), write: async () => {} },
        send() {},
        type() {},
        say() {},
      })
      const lane = { type: 'clip', viewerId: 'v' } as const
      const send = async (_id: string, data: Uint8Array) => write(data)
      viewer.lane({ ...lane, open: true }, send)
      const credit = (bytes: number) =>
        side === 'host' ? pace.picture(bytes) : viewer.picture(bytes)
      const image = new Uint8Array(25000)
      image.set(png)
      credit(35000)
      if (side === 'host') {
        host.offer(image)
        host.read(clipFrame(2, 1))
      } else {
        await viewer.pasteImage(new Blob([image]))
        viewer.lane({ ...lane, data: clipFrame(2, 1) }, send)
      }
      const sent = () =>
        frames.filter((frame) => frame[1] === 3).reduce((n, frame) => n + frame.length, 0)
      await vi.advanceTimersByTimeAsync(60)
      expect(sent()).toBeGreaterThan(0)
      expect(sent()).toBeLessThanOrEqual(15000)
      credit(35000)
      await vi.advanceTimersByTimeAsync(60)
      expect(sent()).toBeGreaterThanOrEqual(image.length)
      expect(sent()).toBeLessThanOrEqual(30000)
      viewer.reset()
      host.close()
    } finally {
      vi.useRealTimers()
    }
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
  it('accounts for no more than 30% of moving relay traffic', () => {
    const pace = new ClipPace()
    pace.picture(70000)
    expect(pace.allow(30000)).toBe(true)
    expect(pace.allow(1)).toBe(false)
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
