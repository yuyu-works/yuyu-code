import { describe, expect, it } from 'vitest'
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
    await Promise.resolve()
    const notice = said.at(-1)
    expect(notice?.kind).toBe('imageBlocked')
    blocked = false
    if (notice?.kind === 'imageBlocked') await notice.retry()
    expect(said.at(-1)).toBeNull()
  })
})
