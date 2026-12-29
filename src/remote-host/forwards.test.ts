import { EventEmitter } from 'node:events'
import type net from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StreamCancel, StreamEnd } from '@shared/remote/streams'
import { HostForwards } from './forwards'

class FakeSocket extends EventEmitter {
  writableLength = 0
  destroyed = false
  ended = false
  paused = false
  writeReturns = true
  readonly written: Buffer[] = []

  write(data: Uint8Array | Buffer): boolean {
    this.written.push(Buffer.from(data))
    return this.writeReturns
  }

  end(): this {
    this.ended = true
    return this
  }

  pause(): this {
    this.paused = true
    return this
  }

  resume(): this {
    this.paused = false
    return this
  }

  destroy(): this {
    if (this.destroyed) return this
    this.destroyed = true
    this.emit('close')
    return this
  }
}

function createHarness(
  options: {
    max?: number
    highWater?: number
    halfCloseTimeoutMs?: number
    buffered?: () => number
    drained?: () => Promise<void>
  } = {},
) {
  const sockets: FakeSocket[] = []
  const sent: (StreamEnd | StreamCancel)[] = []
  const sentBytes: Array<{ stream: number; data: Uint8Array }> = []
  const host = new HostForwards({
    send: (msg) => sent.push(msg),
    sendBytes: (stream, data) => sentBytes.push({ stream, data: new Uint8Array(data) }),
    transport: {
      buffered: options.buffered ?? (() => 0),
      drained: options.drained ?? (() => Promise.resolve()),
    },
    ...(options.max !== undefined ? { max: options.max } : {}),
    ...(options.highWater !== undefined ? { highWater: () => options.highWater! } : {}),
    ...(options.halfCloseTimeoutMs !== undefined
      ? { halfCloseTimeoutMs: options.halfCloseTimeoutMs }
      : {}),
    connect: () => {
      const socket = new FakeSocket()
      sockets.push(socket)
      return socket as unknown as net.Socket
    },
    log: () => {},
  })
  host.observe({
    type: 'event',
    event: {
      type: 'browser.call',
      call: { sessionId: 's1', forward: { host: '127.0.0.1', port: 5173 } },
    },
  })
  const open = (stream: number) =>
    host.open(stream, { sessionId: 's1', host: '127.0.0.1', port: 5173 })
  return { host, sockets, sent, sentBytes, open }
}

describe('HostForwards half-close handling', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('delivers a reply after 75 seconds of silence following the device end', () => {
    const { host, sockets, sent, sentBytes, open } = createHarness({ max: 2 })
    open(1)
    expect(host.end(1)).toBe(true)
    expect(sockets[0]!.ended).toBe(true)
    vi.advanceTimersByTime(75_000)
    open(3)
    expect(host.has(3)).toBe(true)
    expect(sockets[0]!.destroyed).toBe(false)
    sockets[0]!.emit('data', Buffer.from('reply'))
    sockets[0]!.emit('end')
    sockets[0]!.emit('close')
    expect(sentBytes).toEqual([{ stream: 1, data: new Uint8Array(Buffer.from('reply')) }])
    expect(sent).toEqual([{ type: 'stream.end', stream: 1 }])
    host.close()
  })

  it('reclaims only the longest silent half-close when an authorized open needs a slot', () => {
    const { host, sockets, sent, open } = createHarness({ max: 2 })
    open(1)
    open(3)
    host.end(3)
    vi.advanceTimersByTime(1_000)
    host.end(1)
    vi.advanceTimersByTime(58_999)
    open(5)
    expect(host.has(5)).toBe(false)
    expect(sent.at(-1)).toMatchObject({ stream: 5, error: { code: 'busy' } })

    vi.advanceTimersByTime(1_001)
    host.open(7, { sessionId: 'other', host: '127.0.0.1', port: 5173 })
    expect(sent.at(-1)).toMatchObject({ stream: 7, error: { code: 'forbidden' } })
    expect(host.has(3)).toBe(true)
    open(9)
    expect(host.has(9)).toBe(true)
    expect(host.has(1)).toBe(true)
    expect(host.has(3)).toBe(false)
    expect(sockets[1]!.destroyed).toBe(true)
    expect(sent.at(-1)).toMatchObject({
      type: 'stream.cancel',
      stream: 3,
      error: { code: 'timeout' },
    })
    host.close()
  })

  it('counts silence from the last bytes in either open direction', () => {
    const { host, sockets, sent, open } = createHarness({ max: 2 })
    open(1)
    host.end(1)
    open(3)
    sockets[1]!.emit('end')
    vi.advanceTimersByTime(75_000)
    sockets[0]!.emit('data', Buffer.from('chunk'))
    expect(host.bytes(3, new Uint8Array([1, 2, 3]))).toBe(true)
    expect(sockets[1]!.written).toEqual([Buffer.from([1, 2, 3])])

    vi.advanceTimersByTime(59_999)
    open(5)
    expect(sent.at(-1)).toMatchObject({ stream: 5, error: { code: 'busy' } })
    expect(host.has(1)).toBe(true)
    expect(host.has(3)).toBe(true)
    vi.advanceTimersByTime(1)
    open(7)
    open(9)
    expect(host.has(7)).toBe(true)
    expect(host.has(9)).toBe(true)
    expect(host.has(1)).toBe(false)
    expect(host.has(3)).toBe(false)
    host.close()
  })

  it('does not count time paused for slow-reader backpressure as silence', async () => {
    let buffered = 0
    let resolveDrain: (() => void) | null = null
    const { host, sockets, open } = createHarness({
      max: 1,
      highWater: 10,
      buffered: () => buffered,
      drained: () =>
        new Promise<void>((resolve) => {
          resolveDrain = resolve
        }),
    })

    // Direction A: gotEnd, then transport backpressure pauses the socket for 5 minutes.
    open(1)
    host.end(1)
    buffered = 100
    sockets[0]!.emit('data', Buffer.from('payload'))
    expect(sockets[0]!.paused).toBe(true)
    vi.advanceTimersByTime(300_000)
    open(3)
    expect(host.has(1)).toBe(true)

    // Transport drains: count silence from resume.
    buffered = 0
    resolveDrain!()
    await Promise.resolve()
    expect(sockets[0]!.paused).toBe(false)
    vi.advanceTimersByTime(59_999)
    open(5)
    expect(host.has(1)).toBe(true)
    vi.advanceTimersByTime(1)
    open(7)
    expect(host.has(1)).toBe(false)

    // Direction B: sentEnd, then socket.write returns false (dev server reading slowly) for 5 minutes.
    sockets[1]!.emit('end')
    sockets[1]!.writeReturns = false
    host.bytes(7, new Uint8Array([9, 8, 7]))
    vi.advanceTimersByTime(300_000)
    open(9)
    expect(host.has(7)).toBe(true)

    // Once socket drains, the grace window begins.
    sockets[1]!.writeReturns = true
    sockets[1]!.emit('drain')
    vi.advanceTimersByTime(59_999)
    open(11)
    expect(host.has(7)).toBe(true)
    vi.advanceTimersByTime(1)
    open(13)
    expect(host.has(7)).toBe(false)
    expect(host.has(13)).toBe(true)

    host.close()
  })

  it('never times out an open connection where neither side has ended', () => {
    const { host, sent, open } = createHarness({ max: 1 })
    open(1)
    vi.advanceTimersByTime(3_600_000)
    open(3)
    expect(host.has(1)).toBe(true)
    expect(sent.at(-1)).toMatchObject({ stream: 3, error: { code: 'busy' } })
    host.close()
  })

  it('sends no cancel when both sides end cleanly or the device drops a forward', () => {
    const { host, sockets, sent, open } = createHarness()
    open(1)
    host.end(1)
    vi.advanceTimersByTime(30_000)
    sockets[0]!.emit('end')
    sockets[0]!.emit('close')
    expect(host.has(1)).toBe(false)
    expect(sent).toEqual([{ type: 'stream.end', stream: 1 }])

    // Advancing past original deadline must not send a stray cancel.
    vi.advanceTimersByTime(60_000)
    expect(sent).toEqual([{ type: 'stream.end', stream: 1 }])

    open(2)
    host.end(2)
    host.cancel(2)
    expect(host.has(2)).toBe(false)

    open(3)
    host.end(3)
    host.dropConnections()
    expect(host.has(3)).toBe(false)

    open(4)
    host.end(4)
    host.close()
    expect(host.has(4)).toBe(false)
    vi.advanceTimersByTime(60_000)
    expect(sent).toEqual([{ type: 'stream.end', stream: 1 }])
  })
})
