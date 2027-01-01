import { describe, expect, it } from 'vitest'
import {
  ClipboardAssembler,
  clipboardParts,
  mayCopy,
  parseClipboardPart,
  REMOTE_DESKTOP_CLIPBOARD_CHARS,
  typedText,
} from './remote-desktop-clipboard'
import {
  encodeRemoteDesktopControlMessage,
  parseRemoteDesktopViewerControl,
  RemoteDesktopControlDecoder,
} from './remote-desktop'

const join = (parts: ReturnType<typeof clipboardParts>): (string | null)[] => {
  const assembler = new ClipboardAssembler()
  return parts.map((part) => assembler.push(part))
}

describe('clipboard parts', () => {
  it('carry the longest text whole, pairs and escapes included', () => {
    for (const unit of ['a', '😀', '\u0001', '中\n']) {
      const text = unit.repeat(REMOTE_DESKTOP_CLIPBOARD_CHARS / unit.length)
      const decoder = new RemoteDesktopControlDecoder()
      const came = clipboardParts(3, text).map((part) => {
        const decoded = decoder.push(encodeRemoteDesktopControlMessage(part))
        if (!decoded.ok) throw new Error('not decoded')
        const parsed = parseRemoteDesktopViewerControl(decoded.messages[0])
        if (parsed?.type !== 'clipboard') throw new Error('not a part')
        expect(parsed.text.isWellFormed()).toBe(true)
        return parsed
      })
      expect(join(came).at(-1) === text).toBe(true)
    }
  })

  it('give a text once, and drop one that another cuts short', () => {
    const long = clipboardParts(1, 'x'.repeat(25_000))
    const next = clipboardParts(2, 'next', true)
    expect(join([...long.slice(0, 2), ...next, ...long.slice(2)])).toEqual([
      null,
      null,
      'next',
      null,
    ])
    expect(next[0]!.paste).toBe(true)
  })

  it('refuse what is not one', () => {
    const good = { type: 'clipboard', id: 0, part: 0, parts: 1, text: 'a' }
    expect(parseClipboardPart(good)).toEqual(good)
    for (const wrong of [
      { id: -1 },
      { part: 1 },
      { parts: 0 },
      { parts: 1_000 },
      { text: '' },
      { text: 'x'.repeat(10_001) },
      { text: 1 },
    ]) {
      expect(parseClipboardPart({ ...good, ...wrong })).toBeNull()
    }
  })
})

it('types a long text in events the computer takes', () => {
  const text = '中😀'.repeat(3_000)
  const events = typedText(text)
  const texts = events.map((event) => (event.kind === 'text' ? event.text : ''))
  expect(texts.join('')).toBe(text)
  for (const piece of texts) expect(new TextEncoder().encode(piece).length).toBeLessThan(4_096)
})

it('knows the input that may copy', () => {
  expect(mayCopy({ kind: 'key', code: 'KeyC', action: 'down' })).toBe(true)
  expect(mayCopy({ kind: 'key', code: 'KeyC', action: 'up' })).toBe(false)
  expect(mayCopy({ kind: 'key', code: 'KeyA', action: 'down' })).toBe(false)
  expect(mayCopy({ kind: 'mouseButton', button: 'left', action: 'up', x: 0, y: 0 })).toBe(true)
  expect(mayCopy({ kind: 'mouseButton', button: 'back', action: 'up' })).toBe(false)
  expect(mayCopy({ kind: 'zoom', phase: 'end', amount: 0 })).toBe(false)
  expect(mayCopy({ kind: 'mouseMove', x: 0, y: 0 })).toBe(false)
})

it.each(['KeyC', 'KeyX'])('tells a shortcut with %s from typing', (code) => {
  const key = { kind: 'key', code, action: 'down' } as const
  for (const modifier of ['meta', 'ctrl'] as const)
    expect(mayCopy({ ...key, modifiers: [modifier] }, new Set())).toBe(true)
  for (const held of ['MetaLeft', 'MetaRight', 'ControlLeft', 'ControlRight'])
    for (const event of [key, { ...key, modifiers: [] }])
      expect(mayCopy(event, new Set([held]))).toBe(true)
  expect(mayCopy(key, new Set(['ShiftLeft', code]))).toBe(false)
  expect(mayCopy({ ...key, modifiers: ['shift'] })).toBe(false)
  expect(mayCopy({ ...key, modifiers: [] })).toBe(false)
})
