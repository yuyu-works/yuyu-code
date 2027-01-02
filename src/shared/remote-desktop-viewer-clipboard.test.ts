import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { RemoteDesktopInputEvent } from './remote-desktop'
import { clipFrame } from './remote-desktop-clip'
import {
  clipboardParts,
  REMOTE_DESKTOP_CLIPBOARD_CHARS,
  type ClipboardText,
  type RemoteDesktopClipboardPart,
  type RemoteDesktopOwnClipboard,
} from './remote-desktop-clipboard'
import { ViewerClipboard, type ClipboardNotice } from './remote-desktop-viewer-clipboard'

function setUp(held: ClipboardText = { kind: 'none' }) {
  const state: { held: ClipboardText | null } = { held }
  const written: string[] = []
  const sent: RemoteDesktopClipboardPart[] = []
  const typed: RemoteDesktopInputEvent[] = []
  const said: (ClipboardNotice | null)[] = []
  const write = vi.fn<RemoteDesktopOwnClipboard['write']>(async (text) => void written.push(text))
  const clipboard = new ViewerClipboard({
    own: { read: async () => state.held ?? Promise.reject(new Error('in use')), write },
    send: (part) => void sent.push(part),
    type: (event) => void typed.push(event),
    say: (notice) => void said.push(notice),
  })
  return { state, clipboard, written, sent, typed, said, write }
}

describe('ViewerClipboard', () => {
  it('pastes through the clipboard of a computer that shares it', async () => {
    const { clipboard, sent, typed } = setUp()
    await clipboard.paste('hello', true)
    expect(sent).toEqual(clipboardParts(0, 'hello', true))
    expect(typed).toEqual([])
  })

  it('types out what is private, and everything for a computer that does not share', async () => {
    const { state, clipboard, sent, typed } = setUp()
    await clipboard.paste('hello', false)
    state.held = { kind: 'private' }
    await clipboard.paste('secret', true)
    state.held = null
    await clipboard.paste('perhaps secret', true)
    expect(sent).toEqual([])
    expect(typed).toEqual([
      { kind: 'text', text: 'hello' },
      { kind: 'text', text: 'secret' },
      { kind: 'text', text: 'perhaps secret' },
    ])
  })

  it('goes before the input that follows it', async () => {
    const { clipboard, sent } = setUp()
    const order: string[] = []
    const pastes = [clipboard.paste('one', true), clipboard.paste('two', true)]
    void clipboard.pending!.then(() => order.push(`Enter after ${sent.length}`))
    await Promise.all(pastes)
    expect(order).toEqual(['Enter after 2'])
    expect(sent.map((part) => part.text)).toEqual(['one', 'two'])
    expect(clipboard.pending).toBeNull()
  })

  it('says that a text is too long', async () => {
    const { clipboard, sent, typed, said } = setUp()
    await clipboard.paste('x'.repeat(REMOTE_DESKTOP_CLIPBOARD_CHARS + 1), true)
    expect([...sent, ...typed]).toEqual([])
    expect(said).toEqual([{ kind: 'long' }])
  })

  it('offers what was copied here once, never what is private or came from there', async () => {
    const { state, clipboard, sent, written } = setUp({ kind: 'private' })
    await clipboard.offer()
    state.held = { kind: 'text', text: 'mine' }
    await clipboard.offer()
    await clipboard.offer()
    expect(sent).toEqual(clipboardParts(0, 'mine'))
    for (const part of clipboardParts(0, 'theirs')) await clipboard.receive(part)
    expect(written).toEqual(['theirs'])
    state.held = { kind: 'text', text: 'theirs' }
    await clipboard.offer()
    expect(sent).toHaveLength(1)
    clipboard.reset()
    await clipboard.offer()
    expect(sent).toHaveLength(2)
  })

  it('goes back to what was shared before a text that never left', async () => {
    const { state, clipboard, sent } = setUp()
    const copy = async (text: string) => {
      state.held = { kind: 'text', text }
      await clipboard.offer()
      return sent.length
    }
    const lost = (unsent: number) =>
      clipboard.lane({ type: 'clip', viewerId: 'one', unsent }, async () => {})
    for (const text of ['a', 'b', 'c']) await copy(text)
    lost(1)
    expect(await copy('c')).toBe(3)
    lost(2)
    expect(await copy('a')).toBe(3)
    expect(await copy('c')).toBe(4)
    lost(2)
    expect(await copy('c')).toBe(4)
    for (const part of clipboardParts(0, 'c')) await clipboard.receive(part)
    lost(3)
    expect(await copy('c')).toBe(4)
  })

  const png = Uint8Array.from(
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ),
  )
  const enter = { kind: 'key', code: 'Enter', action: 'press' } as const
  const click = { kind: 'mouseButton', button: 'left', action: 'down' } as const

  it.each([
    ['cancelled', true, true],
    ['stored', true, true],
    ['clicked away', true, true],
    ['pasted', true, false],
    ['cancelled', false, false],
  ])('knows a text left out after a picture (%s, Enter: %s)', async (end, cut, again) => {
    const { state, clipboard, sent } = setUp()
    const lane = (data?: Uint8Array) =>
      clipboard.lane(
        { type: 'clip', viewerId: 'one', ...(data ? { data } : { open: true }) },
        async () => {},
      )
    lane()
    onTestFinished(() => clipboard.reset())
    await clipboard.pasteImage(new Blob([png]))
    if (cut) void clipboard.afterPaste(enter, () => {})
    await clipboard.paste('caption', true)
    if (end === 'cancelled') lane(clipFrame(4, 1))
    else if (end === 'clicked away') void clipboard.afterPaste(click, () => {})
    else clipboard.imageStatus(end as 'stored' | 'pasted', 1)
    // A receipt clears the mark as the computer then holds the picture.
    if (end === 'pasted') {
      expect(sent).toHaveLength(1)
      return
    }
    state.held = { kind: 'text', text: 'caption' }
    await clipboard.offer()
    expect(sent).toHaveLength(again ? 2 : 1)
  })

  it('goes on after a paste that failed', async () => {
    const setup = setUp()
    const clipboard = new ViewerClipboard({
      own: { read: async () => ({ kind: 'none' }), write: setup.write },
      send: () => {
        throw new Error('closed')
      },
      type: () => {},
      say: () => {},
    })
    onTestFinished(() => clipboard.reset())
    clipboard.lane({ type: 'clip', viewerId: 'one', open: true }, async () => {})
    const key = vi.fn()
    const failed = clipboard.paste('hello', true)
    const settled = expect(failed).rejects.toThrow('closed')
    void clipboard.afterPaste({ ...enter, action: 'up' }, key)
    const picture = clipboard.pasteImage(new Blob([png]))
    await expect(clipboard.offer()).resolves.toBeUndefined()
    await settled
    await picture
    expect(key).toHaveBeenCalledOnce()
  })

  /** A clipboard whose writes end when the test says so. */
  function slow() {
    const setup = setUp()
    const writes: { text: string; signal?: AbortSignal; end(error?: Error): void }[] = []
    setup.write.mockImplementation(
      (text: string, signal?: AbortSignal) =>
        new Promise<void>((resolve, reject) => {
          writes.push({
            text,
            signal,
            end: (error) => {
              if (error) return reject(error)
              setup.written.push(text)
              resolve()
            },
          })
        }),
    )
    const copy = (text: string) => setup.clipboard.receive(clipboardParts(0, text)[0]!)
    return { ...setup, writes, copy }
  }

  it('writes one text at a time, and tells the one being written that a newer one came', async () => {
    const { writes, written, said, copy } = slow()
    const copies = [copy('first'), copy('second')]
    expect(writes.map(({ text }) => text)).toEqual(['first'])
    expect(writes[0]!.signal?.aborted).toBe(true)
    writes[0]!.end()
    await vi.waitFor(() => expect(writes).toHaveLength(2))
    expect(writes[1]!.signal?.aborted).toBe(false)
    writes[1]!.end()
    await Promise.all(copies)
    expect(written).toEqual(['first', 'second'])
    expect(said).toEqual([null])
  })

  it('keeps only the newest of the texts that wait, and says nothing of the others', async () => {
    const { writes, written, said, copy } = slow()
    const copies = [copy('first'), copy('second'), copy('third')]
    writes[0]!.end(new Error('gave up'))
    await vi.waitFor(() => expect(writes).toHaveLength(2))
    writes[1]!.end()
    await Promise.all(copies)
    expect(written).toEqual(['third'])
    expect(said).toEqual([null])
  })

  it('offers nothing before the newest text is there', async () => {
    const { state, clipboard, writes, sent, copy } = slow()
    void copy('first')
    void copy('second')
    state.held = { kind: 'text', text: 'first' }
    const offer = clipboard.offer()
    writes[0]!.end()
    await vi.waitFor(() => expect(writes).toHaveLength(2))
    state.held = { kind: 'text', text: 'second' }
    writes[1]!.end()
    await offer
    expect(sent).toEqual([])
  })

  it('leaves a text for the user to copy when it may not write', async () => {
    const { clipboard, write, said } = setUp()
    write.mockRejectedValueOnce(new Error('not focused'))
    await clipboard.receive(clipboardParts(0, 'theirs')[0]!)
    expect(said).toEqual([{ kind: 'blocked', text: 'theirs' }])
    await clipboard.write('theirs')
    expect(said.at(-1)).toBeNull()
  })
})
