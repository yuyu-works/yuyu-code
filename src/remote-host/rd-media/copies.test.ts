import { expect, it } from 'vitest'
import {
  encodeRemoteDesktopControlMessage,
  type RemoteDesktopInputEvent,
  type RemoteDesktopViewerToHostControl as Control,
} from '@shared/remote-desktop'
import { CursorCopies, CursorGate, InputCopies, InputGate } from '@shared/remote-desktop-copies'
import { clock } from './testing'

const input = (event: RemoteDesktopInputEvent): Control => ({ type: 'input', event })
const move = (x: number) => input({ kind: 'mouseMove', x, y: 0 })
const down = input({ kind: 'mouseButton', button: 'left', action: 'down' })
const key = input({ kind: 'key', action: 'press', code: 'KeyA' })
const barriers: Control[] = [
  { type: 'clipboard', id: 1, part: 0, parts: 1, text: 'a' },
  { type: 'input.releaseAll' },
  { type: 'session.setMode', mode: 'view' },
  { type: 'session.takeOver' },
  { type: 'session.selectDisplay', displayIndex: 1 },
  { type: 'video.pause', paused: true },
]
const plain: Control[] = [
  { type: 'video.ack', seq: 1 },
  { type: 'video.requestKeyframe' },
  { type: 'session.ping', id: 1, sentAtMs: 1 },
  { type: 'session.setQuality', quality: 'auto' },
  { type: 'session.setLocalCursor', localCursor: true },
]
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
const unpack = (data: Uint8Array) => JSON.parse(new TextDecoder().decode(data)) as unknown[]

function pair() {
  const { timer, advance } = clock()
  const sent: Uint8Array[] = []
  const used: Record<string, unknown>[] = []
  const writer = new InputCopies(timer, (data) => sent.push(data))
  const gate = new InputGate((message) => used.push(message))
  return { gate, writer, sent, used, advance }
}

it('keeps legacy bytes and waits for the first numbered reliable write, even for a move', () => {
  const { gate, writer, sent, used, advance } = pair()
  for (const m of [...plain, ...barriers, move(0), key]) {
    const original = encodeRemoteDesktopControlMessage(m)
    expect(writer.take(m)).toBe(m)
    expect(encodeRemoteDesktopControlMessage(m)).toEqual(original)
  }
  writer.setOpen(true)
  for (const m of plain) expect(writer.take(m)).toBe(m)
  const first = writer.take(move(0.1))
  expect(first.n).toBe(1)
  advance(110)
  expect(sent).toHaveLength(0)
  const second = writer.take(move(0.2))
  expect(second.n).toBe(2)
  expect(unpack(sent[0])).toEqual([{ n: 2, after: 1, event: { kind: 'mouseMove', x: 0.2, y: 0 } }])
  gate.copies(sent[0])
  gate.reliable({ ...key })
  expect(used).toEqual([key])
  gate.reliable({ ...first })
  gate.reliable({ ...second })
  expect(used).toEqual([key, move(0.1), move(0.2)])
  writer.setOpen(false)
  expect(writer.take(down).n).toBe(3)
  advance(110)
  expect(sent).toHaveLength(1)
  writer.setOpen(true)
  expect(writer.take(key).n).toBe(4)
  expect(unpack(sent[1])).toMatchObject([{ n: 4, after: 3 }])
})

it('accepts a gap left by a superseded first move and sends while reliable writes wait', () => {
  const { gate, writer, sent, used } = pair()
  writer.setOpen(true)
  writer.take(move(0.1))
  const latest = writer.take(move(0.2))
  const press = writer.take(down)
  gate.copies(sent[1])
  expect(used).toEqual([])
  gate.reliable({ ...latest })
  expect(used).toEqual([move(0.2), down])
  writer.take(move(0.3))
  writer.take(move(0.4))
  gate.copies(sent[3])
  gate.reliable({ ...press })
  expect(used).toEqual([move(0.2), down, move(0.3), move(0.4)])
})

for (const barrier of barriers) {
  it('holds early input behind ' + barrier.type, () => {
    const { gate, writer, sent, used } = pair()
    writer.setOpen(true)
    gate.reliable({ ...writer.take(key) })
    const wait = writer.take(barrier)
    const later = writer.take(down)
    expect(sent).toHaveLength(1)
    expect(unpack(sent[0])).toMatchObject([{ n: 3, after: 2 }])
    gate.copies(sent[0])
    expect(used).toEqual([key])
    gate.reliable({ ...wait })
    expect(used).toEqual([key, barrier, down])
    gate.reliable({ ...later })
    expect(used).toHaveLength(3)
  })
}

it('recovers five missing drag points in order and keeps only the latest free position', () => {
  const { gate, writer, sent, used, advance } = pair()
  writer.setOpen(true)
  gate.reliable({ ...writer.take(down) })
  const points = Array.from({ length: 6 }, (_, i) => move(i / 10))
  for (const point of points) {
    advance(16)
    writer.take(point)
  }
  gate.copies(sent[5])
  expect(used).toEqual([down, ...points])
  writer.take({ type: 'input.releaseAll' })
  writer.take(move(0.8))
  writer.take(move(0.9))
  expect(unpack(sent.at(-1)!)).toMatchObject([{ n: 10, after: 8 }])
})

it('limits batches by age, count and UTF-8 bytes, dropping the oldest first', () => {
  const { writer, sent, advance } = pair()
  writer.setOpen(true)
  writer.take(key)
  for (let i = 0; i < 10; i++) writer.take(key)
  expect(unpack(sent.at(-1)!)).toMatchObject(Array.from({ length: 8 }, (_, i) => ({ n: i + 4 })))
  advance(100)
  writer.take(key)
  expect(unpack(sent.at(-1)!)).toMatchObject([{ n: 12 }])
  const text = input({ kind: 'text', text: '\u20ac'.repeat(160) })
  writer.take(text)
  writer.take(text)
  expect(unpack(sent.at(-1)!)).toMatchObject([{ n: 14 }])
  expect(sent.every((packet) => packet.length <= 1000)).toBe(true)
})

it('leaves long text on the control stream and holds the next key until it arrives', () => {
  const { gate, writer, sent, used, advance } = pair()
  writer.setOpen(true)
  gate.reliable({ ...writer.take(key) })
  const long = input({ kind: 'text', text: '\u20ac'.repeat(340) })
  const reliable = writer.take(long)
  advance(150)
  expect(sent).toEqual([])
  writer.take(key)
  gate.copies(sent[0])
  expect(used).toEqual([key])
  gate.reliable({ ...reliable })
  expect(used).toEqual([key, long, key])
})

it('repeats only the last packet at 20, 50 and 100 ms of idle time', () => {
  const { timer, advance } = clock()
  const times: number[] = []
  const packets: Uint8Array[] = []
  const writer = new InputCopies(timer, (data) => {
    times.push(timer.now())
    packets.push(data)
  })
  writer.setOpen(true)
  writer.take(key)
  writer.take(move(0))
  advance(10)
  writer.take(move(1))
  advance(200)
  expect(times).toEqual([0, 10, 30, 60, 110])
  expect(packets.slice(2)).toEqual(Array(3).fill(packets[1]))
})

it('rejects an entire malformed batch without consuming any reliable numbers', () => {
  const { gate, used } = pair()
  gate.reliable({ ...key, n: 1 })
  const good = { n: 2, after: 1, event: { kind: 'text', text: 'ok' } }
  for (const bad of [
    new Uint8Array([91]),
    bytes(good),
    bytes(Array(9).fill(good)),
    bytes([good, null]),
    bytes([good, { n: 3, after: 2, type: 'session.takeOver' }]),
    bytes([good, { ...good, type: 'clipboard' }]),
    bytes([good, { ...good, n: 0 }]),
    bytes([good, { ...good, n: 3.5 }]),
    bytes([good, { ...good, n: Number.MAX_SAFE_INTEGER + 1 }]),
    bytes([good, { ...good, after: 0 }]),
    bytes([good, { ...good, after: 1.5 }]),
    bytes([good, { ...good, after: 2 }]),
    bytes([good, { ...good, after: 3 }]),
    bytes([good, { ...good, event: { text: 'x'.repeat(1000) } }]),
    bytes([good, { n: 3, after: 2, event: { type: 'session.takeOver' } }]),
    bytes([good, { n: 3, after: 2, event: { kind: 'key', action: 'down', code: '' } }]),
  ])
    gate.copies(bad)
  expect(used).toEqual([key])
  gate.reliable({ ...down, n: 2 })
  gate.reliable({ ...key, n: 3 })
  expect(used).toEqual([key, down, key])
})

it('leaves the same number available to reliable input after an invalid copy', () => {
  const { gate, used } = pair()
  gate.reliable({ ...down, n: 1 })
  gate.copies(bytes([{ n: 3, after: 2, event: { kind: 'text', text: 'held' } }]))
  gate.copies(bytes([{ n: 2, after: 1, event: { kind: 'unknown' } }]))
  expect(used).toEqual([down])
  gate.reliable({ ...key, n: 2 })
  expect(used).toEqual([down, key, input({ kind: 'text', text: 'held' })])
})

it('holds 64 distinct copies and still delivers every reliable event exactly once', () => {
  const { gate, used } = pair()
  const all = Array.from({ length: 80 }, (_, i) => input({ kind: 'text', text: String(i) }))
  for (let i = 1; i < all.length; i++) {
    const data = bytes([{ n: i + 1, after: i, event: { kind: 'text', text: String(i) } }])
    gate.copies(data)
    gate.copies(data)
  }
  expect(used).toEqual([])
  gate.reliable({ ...all[0], n: 1 })
  expect(used).toEqual(all.slice(0, 65))
  all.forEach((m, i) => gate.reliable({ ...m, n: i + 1 }))
  expect(used).toEqual(all)
})

function sample(i: number, pick: number): Control {
  const x = i / 300
  if (pick < 0.7) return move(x)
  if (pick < 0.75) return input({ kind: 'mouseMoveRel', dx: i, dy: 1 })
  if (pick < 0.8) return input({ kind: 'wheel', deltaX: i, deltaY: 1 })
  if (pick < 0.85) return input({ kind: 'key', code: 'Key' + i, action: 'press' })
  if (pick < 0.9) return input({ kind: 'text', text: String(i) })
  if (pick < 0.95)
    return input({ kind: 'mouseButton', button: 'left', action: i % 2 ? 'down' : 'up', x, y: 0 })
  return { type: 'clipboard', id: i, part: 0, parts: 1, text: 'paste' }
}

it('orders input across stalled writes and lost, reordered and duplicate copies', () => {
  for (let seed = 1; seed <= 200; seed++) {
    let state = seed
    const draw = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32
    const { timer, advance } = clock()
    const loss = draw() * 0.5
    const sent = new Map<string, number>()
    const required: number[] = []
    const used: number[] = []
    const gate = new InputGate((message) => used.push(sent.get(JSON.stringify(message))!))
    const writer = new InputCopies(timer, (data) => {
      for (let tries = draw() < 0.1 ? 2 : 1; tries > 0; tries--) {
        if (draw() >= loss)
          timer.after(50 + draw() * (draw() < 0.2 ? 200 : 20), () => gate.copies(data))
      }
    })
    writer.setOpen(true)
    let arrival = 0
    for (let i = 1; i <= 300; i++) {
      advance(draw() < 0.1 ? 300 : Math.floor(draw() * 20))
      const message = i === 300 ? move(1) : sample(i, draw())
      sent.set(JSON.stringify(message), i)
      if (message.type !== 'input' || message.event.kind !== 'mouseMove') required.push(i)
      const ordered = writer.take(message)
      arrival = Math.max(arrival, timer.now() + 50 + (draw() < 0.05 ? 300 : 0))
      timer.after(arrival - timer.now(), () => gate.reliable({ ...ordered }))
    }
    advance(500)
    expect(
      used.every((n, i) => n > (used[i - 1] ?? 0)),
      'seed ' + seed,
    ).toBe(true)
    const must = new Set(required)
    expect(
      used.filter((n) => must.has(n)),
      'seed ' + seed,
    ).toEqual(required)
    expect(used.at(-1), 'seed ' + seed).toBe(300)
  }
})

const cursor = { type: 'cursor.state', x: 0, y: 1, visible: true, shape: 'arrow' } as const

it('repeats the newest cursor and never regresses to a stale or unnumbered state', () => {
  const { timer, advance } = clock()
  const sent: Uint8Array[] = []
  const writer = new CursorCopies(timer, (data) => sent.push(data))
  const gate = new CursorGate()
  expect(writer.take(cursor)).toBe(cursor)
  expect(gate.reliable(cursor)).toBe(true)
  writer.setOpen(true)
  const first = writer.take(cursor)
  const last = writer.take({ ...cursor, visible: false, shape: 'ibeam' })
  advance(110)
  expect(sent).toEqual([bytes(first), ...Array(4).fill(bytes(last))])
  expect(gate.copy(sent[1])).toEqual(last)
  expect(gate.copy(sent[0])).toBeNull()
  expect(gate.reliable(first)).toBe(false)
  expect(gate.reliable(last)).toBe(false)
  expect(gate.reliable(cursor)).toBe(false)
  writer.setOpen(false)
  expect(gate.reliable(writer.take(cursor))).toBe(true)
  expect(sent).toHaveLength(5)
})

it('waits for a named cursor image without consuming the reliable state or trusting other types', () => {
  const gate = new CursorGate()
  const state = { ...cursor, image: '0123456789abcdef', n: 1 }
  expect(gate.copy(bytes({ ...cursor, n: 9, type: 'session.closed' }))).toBeNull()
  expect(gate.copy(bytes(cursor))).toBeNull()
  expect(gate.copy(bytes(state))).toBeNull()
  gate.image(state.image)
  expect(gate.reliable(state)).toBe(true)
  expect(gate.copy(bytes({ ...state, n: 2 }))).toEqual({ ...state, n: 2 })
})
