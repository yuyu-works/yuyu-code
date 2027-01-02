import { randomFillSync } from 'node:crypto'
import { imageInfo } from '@shared/remote-desktop-clip'
import { convertToPng } from './clipboard-png'
import { env } from 'node:process'
import { encodeBgraToPng } from '../browser/png-codec'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RemoteDesktopInputEvent } from '@shared/remote-desktop'
import {
  clipboardParts,
  REMOTE_DESKTOP_CLIPBOARD_CHARS,
  writesElsewhere,
  writesNewest,
  type ClipboardText,
} from '@shared/remote-desktop-clipboard'
import type { SafeIpcHandle } from '../native-plugins/ipc'
import { ClipboardShare, ownClipboard, registerPageClipboardIpc } from './clipboard'

const COPY: RemoteDesktopInputEvent = { kind: 'key', code: 'KeyC', action: 'down' }

class FakeClipboard {
  held: ClipboardText = { kind: 'text', text: 'from before' }
  reads = 0
  written: string[] = []
  read = async (): Promise<ClipboardText> => {
    this.reads += 1
    return this.held
  }
  write = async (text: string): Promise<void> => {
    this.written.push(text)
    this.held = { kind: 'text', text }
  }
}

describe('ClipboardShare', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const setUp = async () => {
    const clipboard = new FakeClipboard()
    const warn = vi.fn()
    const share = new ClipboardShare(clipboard, warn)
    const sent: unknown[] = []
    const peer = { viewerId: 'a', send: (message: unknown) => void sent.push(message) }
    share.follow(peer)
    await vi.advanceTimersByTimeAsync(0)
    return { clipboard, share, sent, peer, warn }
  }

  it('sends copied text on schedule while the first read is pending', async () => {
    const board = new FakeClipboard()
    const first = Promise.withResolvers<ClipboardText>()
    const read = vi.fn(board.read).mockReturnValueOnce(first.promise)
    const send = vi.fn()
    const share = new ClipboardShare({ ...board, read }, vi.fn())
    share.follow({ viewerId: 'a', send })
    await vi.advanceTimersByTimeAsync(1)
    board.held = { kind: 'text', text: 'after' }
    share.noteInput(COPY)
    await vi.advanceTimersByTimeAsync(100)
    expect.soft(send).toHaveBeenCalledExactlyOnceWith(clipboardParts(0, 'after')[0])
    await vi.advanceTimersByTimeAsync(50)
    first.resolve(board.held)
    await vi.advanceTimersByTimeAsync(1350)
    expect(read).toHaveBeenCalledTimes(5)
    expect(send).toHaveBeenCalledOnce()
  })

  it('keeps known text across a failed first read for another viewer', async () => {
    const { clipboard, share, peer, sent } = await setUp()
    vi.spyOn(clipboard, 'read').mockRejectedValueOnce(Error('busy'))
    share.follow({ ...peer, viewerId: 'b' })
    share.noteInput({ kind: 'mouseButton', action: 'up', button: 'left' })
    await vi.advanceTimersByTimeAsync(1500)
    expect(sent).toEqual([])
  })

  it('sends the first text copied after an initial clipboard read failed', async () => {
    const board = new FakeClipboard()
    const share = new ClipboardShare(
      { ...board, read: vi.fn(board.read).mockRejectedValueOnce(Error('busy')) },
      vi.fn(),
    )
    const send = vi.fn()
    share.follow({ viewerId: 'v', send })
    await vi.advanceTimersByTimeAsync(1)
    board.held = { kind: 'text', text: 'after' }
    share.noteInput(COPY)
    await vi.advanceTimersByTimeAsync(1600)
    expect(send).toHaveBeenCalledExactlyOnceWith(clipboardParts(0, 'after')[0])
  })
  const imageViewer = async (sequence: () => Promise<number | null>) => {
    const readImage = vi.fn(async () => null)
    const board = new FakeClipboard()
    const send = vi.fn()
    const share = new ClipboardShare(
      {
        ...board,
        sequence,
        readImage,
        writeImage: async () => {},
      },
      vi.fn(),
    )
    const viewer = {
      viewerId: 'v',
      clipboard: true,
      mode: 'control',
      caller: { via: 'direct' },
      dataLaneControl: { id: 1 },
      dataLaneVideo: { controlId: 1 },
    } as unknown as Parameters<ClipboardShare['attach']>[0]
    share.followViewer(viewer, send)
    await vi.advanceTimersByTimeAsync(0)
    const clip = share.attach(
      viewer,
      1,
      { write: async () => {}, close() {} },
      () => {},
      () => true,
      async () => false,
    )
    return { share, viewer, clip, readImage, board, send }
  }
  it('uses the first available image change number as a baseline after a timeout', async () => {
    const sequence = vi.fn(async (): Promise<number | null> => 1).mockResolvedValueOnce(null)
    const { board, share, clip, readImage } = await imageViewer(sequence)
    board.held = { kind: 'none' }
    clip.start()
    share.noteInput(COPY)
    await vi.advanceTimersByTimeAsync(1600)
    expect(readImage).not.toHaveBeenCalled()
    sequence.mockResolvedValue(2)
    share.noteInput(COPY)
    await vi.advanceTimersByTimeAsync(1600)
    expect(readImage).toHaveBeenCalledOnce()
    clip.close()
  })
  it.each(['before', 'during'])(
    'keeps the scheduled text copy %s image lane startup',
    async (when) => {
      const gate = Promise.withResolvers<number>()
      const { board, share, send, viewer, clip } = await imageViewer(() => gate.promise)
      if (when === 'before') share.noteInput(COPY)
      clip.start()
      if (when === 'during') share.noteInput(COPY)
      board.held = { kind: 'text', text: 'just copied' }
      await vi.advanceTimersByTimeAsync(120)
      expect.soft(send).toHaveBeenCalledOnce()
      gate.resolve(2)
      await vi.advanceTimersByTimeAsync(1600)
      expect(send).toHaveBeenCalledExactlyOnceWith(viewer, clipboardParts(0, 'just copied')[0])
      clip.close()
    },
  )
  it('does not probe for screenshots without an image stream', async () => {
    const { clipboard, share } = await setUp()
    for (const code of ['KeyS', 'Digit3', 'Digit4', 'PrintScreen']) {
      share.noteInput({ kind: 'key', code, action: 'down', modifiers: ['meta', 'shift'] })
      await vi.advanceTimersByTimeAsync(1600)
    }
    expect(clipboard.reads).toBe(1)
  })
  it('sends what is copied after an input, once, and nothing from before', async () => {
    const { clipboard, share, sent } = await setUp()
    share.noteInput(COPY)
    await vi.advanceTimersByTimeAsync(150)
    expect(sent).toEqual([])
    clipboard.held = { kind: 'text', text: 'copied' }
    await vi.advanceTimersByTimeAsync(5_000)
    expect(sent).toEqual(clipboardParts(0, 'copied'))
    share.noteInput(COPY)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(sent).toHaveLength(1)
  })

  it('does not look at the clipboard between inputs, nor for one that copies nothing', async () => {
    const { clipboard, share } = await setUp()
    share.noteInput(COPY)
    await vi.advanceTimersByTimeAsync(5_000)
    const { reads } = clipboard
    share.noteInput({ kind: 'mouseMove', x: 0, y: 0 })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(clipboard.reads).toBe(reads)
  })

  it('looks for a copy after a shortcut or a click, not after typing', async () => {
    const { clipboard, share } = await setUp()
    const readsAfter = async (...events: RemoteDesktopInputEvent[]) => {
      const { reads } = clipboard
      for (const event of events) {
        share.noteInput(event)
        await vi.advanceTimersByTimeAsync(2_000)
      }
      return clipboard.reads - reads
    }
    const typed = { ...COPY, modifiers: [] }
    expect(await readsAfter(...Array<typeof typed>(10).fill(typed))).toBe(0)
    expect(await readsAfter({ ...typed, modifiers: ['meta'] })).toBe(4)
    expect(await readsAfter({ ...typed, code: 'MetaLeft' }, COPY)).toBe(4)
    expect(await readsAfter({ kind: 'mouseButton', action: 'up', button: 'left' })).toBe(4)
  })

  it('keeps what is private, and says so of what is too long', async () => {
    const { clipboard, share, sent } = await setUp()
    clipboard.held = { kind: 'private' }
    share.noteInput(COPY)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(sent).toEqual([])
    clipboard.held = { kind: 'long' }
    share.noteInput(COPY)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(sent).toEqual([{ type: 'clipboard.long' }])
  })

  it('takes what comes without sending it back', async () => {
    const { clipboard, share, sent } = await setUp()
    share.noteInput(COPY)
    const [part] = clipboardParts(0, 'theirs')
    expect(await share.keep(share.receive(part!)!)).toBe(true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(clipboard.written).toEqual(['theirs'])
    expect(sent).toEqual([])
  })

  const counted = async () => {
    const state = { stamp: 1 as number | null }
    const board = new FakeClipboard()
    const sent: unknown[] = []
    const copy = (text: string) => {
      board.held = { kind: 'text', text }
      if (state.stamp !== null) state.stamp++
    }
    const share = new ClipboardShare(
      {
        read: board.read,
        write: async (text) => {
          board.written.push(text)
          copy(text)
        },
        sequence: async () => state.stamp,
      },
      vi.fn(),
    )
    share.follow({ viewerId: 'a', send: (message: unknown) => void sent.push(message) })
    await vi.advanceTimersByTimeAsync(0)
    const look = async (copied?: string) => {
      share.noteInput(COPY)
      if (copied !== undefined) copy(copied)
      await vi.advanceTimersByTimeAsync(2_000)
      return sent.length
    }
    return { state, board, share, sent, copy, look }
  }

  it('sends the same text again once it was copied again', async () => {
    const { state, share, sent, copy, look } = await counted()
    expect(await look()).toBe(0)
    expect(await look('from before')).toBe(1)
    expect(await look()).toBe(1)
    expect(await share.keep(share.receive(clipboardParts(0, 'theirs')[0]!)!)).toBe(true)
    expect(await look()).toBe(1)
    expect(await look('theirs')).toBe(2)
    expect(sent).toMatchObject([{ text: 'from before' }, { text: 'theirs' }])
    // Without a change number the text alone tells.
    state.stamp = null
    expect(await look()).toBe(2)
  })

  const RELEASE: RemoteDesktopInputEvent = { kind: 'mouseButton', action: 'up', button: 'left' }

  it('sends the same text for a change that comes after the operation', async () => {
    const { state, share, sent, look } = await counted()
    expect(await look('X')).toBe(1)
    state.stamp!++
    share.noteInput(RELEASE)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(sent).toHaveLength(1)
    expect(await look('X')).toBe(2)
    // The number before the operation is not known.
    const { stamp } = state
    state.stamp = null
    share.noteInput(COPY)
    await vi.advanceTimersByTimeAsync(0)
    state.stamp = stamp! + 1
    await vi.advanceTimersByTimeAsync(2_000)
    expect(sent).toHaveLength(2)
  })

  it.each(['X', 'from before'])('sends %s once however often its number changes', async (text) => {
    const { state, board, share, sent } = await counted()
    share.noteInput(COPY)
    board.held = { kind: 'text', text }
    for (const ms of [50, 150, 300, 400]) {
      state.stamp!++
      await vi.advanceTimersByTimeAsync(ms)
    }
    await vi.advanceTimersByTimeAsync(2_000)
    expect(sent).toMatchObject([{ text }])
  })

  it.each([50, 200])('sends a copy when a click follows within %i ms', async (ms) => {
    const { share, sent, copy } = await counted()
    share.noteInput(COPY)
    await vi.advanceTimersByTimeAsync(ms)
    copy('from before')
    share.noteInput(RELEASE)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(sent).toHaveLength(1)
    share.noteInput(RELEASE)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(sent).toHaveLength(1)
  })

  it('sends two copies of the same text that follow each other', async () => {
    const { share, sent, copy } = await counted()
    for (let i = 1; i <= 2; i++) {
      share.noteInput(COPY)
      copy('from before')
      await vi.advanceTimersByTimeAsync(150)
      expect(sent).toHaveLength(i)
    }
    await vi.advanceTimersByTimeAsync(2_000)
    expect(sent).toHaveLength(2)
  })

  it('keeps a pasted text to itself when its number changes', async () => {
    const { state, share, sent } = await counted()
    share.noteInput(RELEASE)
    await share.keep(share.receive(clipboardParts(0, 'theirs', true)[0]!)!)
    state.stamp!++
    await vi.advanceTimersByTimeAsync(2_000)
    share.noteInput(RELEASE)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(sent).toEqual([])
  })

  it('keeps what was copied here while a sync waited behind a pasted text', async () => {
    const { board, share, copy } = await counted()
    const came = (text: string, paste = false) => share.receive(clipboardParts(0, text, paste)[0]!)!
    const pasted = came('pasted', true)
    const first = came('first')
    expect(await share.keep(pasted)).toBe(true)
    expect(await share.keep(first)).toBe(true)
    const second = came('second')
    await vi.advanceTimersByTimeAsync(0)
    copy('mine')
    expect(await share.keep(second)).toBe(false)
    expect(board.held).toEqual({ kind: 'text', text: 'mine' })
  })

  it('stays away from it while an app pastes, and then goes on', async () => {
    const { clipboard, share, sent } = await setUp()
    share.noteInput(COPY)
    await vi.advanceTimersByTimeAsync(90)
    share.noteInput({ kind: 'key', code: 'KeyV', action: 'press', modifiers: ['ctrl'] })
    const { reads } = clipboard
    await vi.advanceTimersByTimeAsync(150)
    expect(clipboard.reads).toBe(reads)
    clipboard.held = { kind: 'text', text: 'copied' }
    await vi.advanceTimersByTimeAsync(100)
    expect(sent).toEqual(clipboardParts(0, 'copied'))

    share.noteInput(COPY)
    await share.keep(share.receive(clipboardParts(0, 'theirs')[0]!)!)
    const before = clipboard.reads
    await vi.advanceTimersByTimeAsync(150)
    expect(clipboard.reads).toBe(before)
  })

  it('says that the clipboard cannot be written', async () => {
    const { clipboard, share, warn } = await setUp()
    const [part] = clipboardParts(0, 'theirs')
    clipboard.write = () => Promise.reject(new Error('busy'))
    expect(await share.keep(share.receive(part!)!)).toBe(false)
    expect(warn).toHaveBeenCalledOnce()
  })

  it('leaves out what a newer text took the place of, but never one to be pasted', async () => {
    const { clipboard, share, warn } = await setUp()
    const came = (text: string, paste = false) => share.receive(clipboardParts(0, text, paste)[0]!)!
    const [first, pasted, third] = [came('first'), came('pasted', true), came('third')]
    expect(await share.keep(first)).toBe(false)
    expect(await share.keep(pasted)).toBe(true)
    expect(await share.keep(third)).toBe(true)
    expect(clipboard.written).toEqual(['pasted', 'third'])
    expect(warn).not.toHaveBeenCalled()
  })

  it('never sends what an older look found after a newer one', async () => {
    const { clipboard, share, sent } = await setUp()
    const answers: ((held: ClipboardText) => void)[] = []
    clipboard.read = () => new Promise((resolve) => void answers.push(resolve))
    share.noteInput(COPY)
    await vi.advanceTimersByTimeAsync(350)
    expect(answers).toHaveLength(2)
    answers[1]!({ kind: 'text', text: 'newest' })
    await vi.advanceTimersByTimeAsync(0)
    answers[0]!({ kind: 'text', text: 'older' })
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toEqual(clipboardParts(0, 'newest'))
  })

  it('stops with the device, and starts anew with the next', async () => {
    const { clipboard, share, sent } = await setUp()
    share.noteInput(COPY)
    share.follow(null)
    clipboard.held = { kind: 'text', text: 'copied here meanwhile' }
    await vi.advanceTimersByTimeAsync(5_000)
    const next: unknown[] = []
    share.follow({ viewerId: 'b', send: (message) => void next.push(message) })
    await vi.advanceTimersByTimeAsync(0)
    share.noteInput(COPY)
    await vi.advanceTimersByTimeAsync(5_000)
    expect([...sent, ...next]).toEqual([])
  })
})

describe("the clipboard of the app's own pages", () => {
  it('ends the write of a page for the next one, which it writes after it', async () => {
    const handlers = new Map<string, (event: never, ...args: unknown[]) => unknown>()
    const written: string[] = []
    const ends: (() => void)[] = []
    registerPageClipboardIpc(
      ((channel: string, _: number, handler: never) =>
        void handlers.set(channel, handler)) as unknown as SafeIpcHandle,
      {
        has: async () => false,
        readText: async () => written.at(-1) ?? '',
        writeText: (text) => {
          written.push(text)
          return new Promise((resolve) => void ends.push(resolve))
        },
      },
    )
    const ask = (text: string) =>
      handlers.get('remote-desktop:write-clipboard')!(undefined as never, text) as Promise<void>
    // As the page does it, which stops waiting for one as soon as a newer one comes.
    const write = writesNewest(writesElsewhere(ask))
    const copies = [write('first'), write('second'), write('third')]
    // The page has asked for the third by now, which waits for the clipboard to be done.
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(written).toEqual(['first'])
    ends[0]!()
    await vi.waitFor(() => expect(written).toEqual(['first', 'third']), { timeout: 3_000 })
    ends[1]!()
    await vi.waitFor(() => ends.at(-1)!())
    await Promise.all(copies)
    expect(written.at(-1)).toBe('third')
  })
})

describe('ownClipboard', () => {
  it('keeps copied file paths out of automatic text offers and shares ordinary links', async () => {
    let text = 'https://example.org/'
    const own = ownClipboard(
      {
        has: async (format) => format === 'text/uri-list',
        readText: async () => text,
        writeText: async () => {},
        read: async () => [
          {
            types: ['text/uri-list'],
            getType: async () => new Blob([text]),
          } as unknown as Electron.ClipboardItem,
        ],
      },
      'darwin',
    )
    expect(await own.read()).toEqual({ kind: 'text', text })
    text = 'file:///tmp/clip%20name.txt'
    expect(await own.read()).toEqual({ kind: 'none' })
    text = 'file://other-computer/share/item'
    expect(await own.read()).toEqual({ kind: 'none' })
  })
  it('checks formats and private marks before requesting a 4000 x 3000 screenshot asynchronously', async () => {
    let format = false,
      secret = false,
      text = ''
    const bytes = new Uint8Array(12 * 1024 * 1024)
    bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82])
    const header = new DataView(bytes.buffer)
    header.setUint32(16, 4000)
    header.setUint32(20, 3000)
    const read = vi.fn(async () => bytes)
    const mainThread = vi.fn(async () => [])
    const own = ownClipboard(
      {
        read: mainThread,
        write: async () => {},
        has: async (type) => (type === 'image/png' ? format : secret),
        readText: async () => text,
        writeText: async () => {},
      },
      'darwin',
      read,
    )
    expect(await own.readImage!()).toBeNull()
    format = true
    secret = true
    expect(await own.readImage!()).toBeNull()
    secret = false
    text = 'label'
    expect(await own.readImage!()).toBeNull()
    expect(read).not.toHaveBeenCalled()
    text = ''
    const result = await own.readImage!()
    expect(mainThread).not.toHaveBeenCalled()
    expect(result).toBe(bytes)
    expect(read).toHaveBeenCalledTimes(1)
  })
  it.runIf(env.YUYU_RD_REAL_MACHINE === '1')(
    'bounds stalls throughout a full screenshot read',
    async () => {
      // A full-size frame with a noisy region goes through the native converter
      // and the entire reader, without ever touching a user's clipboard.
      const pixels = new Uint8Array(4000 * 3000 * 4)
      randomFillSync(pixels.subarray(0, 12 * 1024 * 1024))
      for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255
      const bytes = encodeBgraToPng(pixels, 4000, 3000)
      const own = ownClipboard(
        {
          read: async () => [],
          write: async () => {},
          has: async (type) => type === 'image/png',
          readText: async () => '',
          writeText: async () => {},
        },
        process.platform,
        () => convertToPng(bytes),
      )
      let start = performance.now(),
        max = 0
      const measure = () => {
        const now = performance.now()
        max = Math.max(max, now - start)
        start = now
      }
      const timer = setInterval(measure, 1)
      try {
        const value = await own.readImage!()
        measure()
        expect(value instanceof Uint8Array && imageInfo(value)).toMatchObject({
          width: 4000,
          height: 3000,
        })
        expect(max).toBeLessThan(50)
      } finally {
        clearInterval(timer)
      }
    },
    20000,
  )
  const system = (text: string, marks: string[] = []) => {
    const state = { text }
    return {
      state,
      has: async (format: string) => marks.some((mark) => format.includes(`"${mark}"`)),
      readText: async () => state.text,
      writeText: async (next: string) => {
        state.text = next
      },
    }
  }

  it('has the line ends of its system, and line feeds on the way', async () => {
    const clipboard = system('a\r\nb')
    const windows = ownClipboard(clipboard, 'win32')
    expect(await windows.read()).toEqual({ kind: 'text', text: 'a\nb' })
    await windows.write('c\nd\r\ne')
    expect(clipboard.state.text).toBe('c\r\nd\r\ne')
    await ownClipboard(clipboard, 'darwin').write('c\nd')
    expect(clipboard.state.text).toBe('c\nd')
  })

  it('tells what it does not give', async () => {
    const secret = system('secret', ['org.nspasteboard.ConcealedType'])
    expect(await ownClipboard(secret, 'darwin').read()).toEqual({ kind: 'private' })
    const noted = system('secret', ['CanIncludeInClipboardHistory'])
    expect(await ownClipboard(noted, 'win32').read()).toEqual({ kind: 'private' })
    const long = system('x'.repeat(REMOTE_DESKTOP_CLIPBOARD_CHARS + 1))
    expect(await ownClipboard(long, 'linux').read()).toEqual({ kind: 'long' })
    expect(await ownClipboard(system(''), 'linux').read()).toEqual({ kind: 'none' })
  })
})
