import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  encodeRemoteDesktopVideoFrame,
  REMOTE_DESKTOP_SCTP_MAX_BUFFERED_BYTES,
} from '@shared/remote-desktop'
import { PictureWrites } from '../../remote-host/rd-picture-writes'
import type { ViewerRecord } from './host-viewer'
import { connectLanePort } from './lane-port'
import { VideoDelivery } from './video-delivery'
import { deliverDataLaneVideoBytes } from './video-packets'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
})

it('withdraws queued writes and isolates their completions after a capture pause', async () => {
  const writes = new PictureWrites(() => 0, vi.fn())
  const frame = (seq: number) =>
    encodeRemoteDesktopVideoFrame({
      kind: 'jpeg',
      seq,
      displayIndex: 0,
      width: 16,
      height: 16,
      timestampUs: 0,
      cursorIncluded: false,
      hardwareEncoded: false,
      payload: Uint8Array.of(1, 2),
    })
  const credit = Promise.withResolvers<void>()
  const sent: number[] = []
  writes.push(frame(1), async (_, start) => {
    await credit.promise
    if (start()) sent.push(1)
  })
  expect(writes.discard()).toBe(false)
  writes.push(frame(2), async (_, start) => {
    if (start()) sent.push(2)
  })
  credit.resolve()
  await vi.advanceTimersByTimeAsync(0)
  expect(sent).toEqual([2])
  expect(writes.discard()).toBe(false)
  const complete = frame(3)
  const drain = Promise.withResolvers<void>()
  writes.push(complete, async (_, start) => {
    if (start()) await drain.promise
  })
  expect(writes.discard()).toBe(false)
  expect(writes).toMatchObject({ pending: complete.length })
  drain.resolve()
  await vi.advanceTimersByTimeAsync(0)
  expect(writes).toMatchObject({ pending: 0 })
  writes.push(frame(4).subarray(0, 25), async (_, start) => {
    start()
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(writes.discard()).toBe(true)
  writes.close()
})

it('forgets flight and drain timers on a capture pause', () => {
  const key = vi.fn()
  const delivery = new VideoDelivery(key, vi.fn(), true)
  delivery.accept(1, 1500000, false, true)
  delivery.pressure(true, 1)
  delivery.pressure(false)
  delivery.discard()
  delivery.ack(1)
  vi.advanceTimersByTime(25000)
  expect(key).not.toHaveBeenCalled()
  expect(delivery.stalled).toBe(false)
  expect(delivery.accept(2, 128, true)).toBe(true)
  expect(delivery.accept(3, 1500000, false, true)).toBe(true)
  delivery.close()
})

it('withdraws pending media writes on a capture pause before the lane opens', async () => {
  const messages: unknown[] = []
  const ready = Promise.withResolvers<void>()
  connectLanePort(
    { send: (msg) => messages.push(msg), onMessage() {}, onClose() {}, close() {} },
    'direct',
    async (sink) => {
      await sink.write(Uint8Array.of(1))
      sink.discardPictures?.()
      await sink.write(Uint8Array.of(2))
      return { afterAccept: () => ready.resolve() }
    },
    () => ({ code: 'unavailable', message: 'Closed' }),
  )
  await ready.promise
  expect(messages).toEqual([
    { type: 'lane.ack', ok: true },
    { type: 'lane.data', data: Uint8Array.of(2) },
  ])
})

it.each([
  [40, 10],
  [230, 20],
  [230, 150],
  [320, 60],
  [400, 20],
  [600, 50],
  [1000, 0],
  [40, 0, 500],
])(
  'keeps every picture at %i ms RTT with %i ms jitter (later %s)',
  (rtt, jitter, later?: number) => {
    for (const capable of [true, false]) {
      const key = vi.fn()
      const rate = vi.fn()
      const delivery = new VideoDelivery(key, capable ? rate : undefined)
      let seed = 7
      let due = 0
      let sent = 0
      for (let seq = 1; seq <= 1800; seq++) {
        vi.advanceTimersByTime(1000 / 30)
        if (!delivery.accept(seq, seq === 1 ? 120_000 : 8000, false)) continue
        sent++
        seed = (seed * 1103515245 + 12345) & 0x7fffffff
        const delay = seq > 900 ? (later ?? rtt) : rtt
        due = Math.max(due, performance.now() + delay + (jitter * seed) / 0x7fffffff)
        setTimeout(() => delivery.ack(seq), due - performance.now())
      }
      vi.runAllTimers()
      delivery.close()
      expect({ sent, keys: key.mock.calls.length, rates: rate.mock.calls.length }).toEqual({
        sent: 1800,
        keys: 0,
        rates: 0,
      })
    }
  },
)

// A single serial writer: credit stays occupied until the previous write completes.
// With a receiver, the acknowledgement clock includes both queuing and transit.
async function simulate(
  keyBytes: number,
  deltaBytes: number,
  speed: number | ((now: number) => number),
  fps: number,
  rtt?: number,
  outage = false,
  adaptive = false,
) {
  let nextKey = true
  let keys = 0
  let slow = false
  const changes: number[] = []
  let stalls = 0
  let sent = 0
  let offered = 0
  let pending = 0
  let peak = 0
  let latest = 0
  let firstAfter = Infinity
  const restart = () => {
    keys++
    nextKey = true
  }
  const receiver =
    rtt === undefined
      ? undefined
      : new VideoDelivery(restart, (rate) => {
          slow = !!rate.bitrateBps
          changes.push(performance.now())
        })
  const writes = new PictureWrites(
    () => 0,
    (_, stalled, startedSeq) => {
      if (stalled) stalls++
      if (receiver) receiver.pressure(stalled, startedSeq)
      else if (!stalled) restart()
    },
  )
  let tail = Promise.resolve()
  const duration = typeof speed === 'function' ? 100000 : adaptive ? 60000 : 20000
  for (let seq = 1; seq <= (duration * fps) / 1000; seq++) {
    await vi.advanceTimersByTimeAsync(1000 / fps)
    if (adaptive && slow && seq % (fps / 10)) continue
    offered++
    const at = performance.now()
    const kind = nextKey ? 'key' : 'delta'
    const size = adaptive && slow ? (nextKey ? 12000 : 3000) : nextKey ? keyBytes : deltaBytes
    const packet = encodeRemoteDesktopVideoFrame({
      kind,
      seq,
      displayIndex: 0,
      cursorIncluded: false,
      hardwareEncoded: true,
      timestampUs: Math.round(at * 1000),
      width: 2560,
      height: 1440,
      payload: new Uint8Array(size),
    })
    if (receiver && !receiver.accept(seq, packet.length, false, nextKey)) continue
    nextKey = false
    writes.push(packet, (part, start) => {
      pending += part.length
      peak = Math.max(peak, pending)
      tail = tail.then(async () => {
        if (start()) {
          const pause = outage && at >= 5000 ? Math.max(0, 8000 - performance.now()) : 0
          const capacity = typeof speed === 'number' ? speed : speed(performance.now())
          await new Promise<void>((resolve) => setTimeout(resolve, pause + part.length / capacity))
          sent++
          latest = at
          if (at >= 8000) firstAfter = Math.min(firstAfter, performance.now() - 8000)
          if (receiver) setTimeout(() => receiver.ack(seq), rtt)
        }
        pending -= part.length
      })
      return tail
    })
  }
  const age = performance.now() - latest
  await vi.runAllTimersAsync()
  await tail
  writes.close()
  const rateChanges = changes.slice()
  receiver?.close()
  return {
    sent,
    offered,
    keys,
    stalls,
    changes: rateChanges.length,
    rateChanges,
    peak,
    age,
    firstAfter,
  }
}

it.each([
  [120000, 8000, 625, 30],
  [250000, 8000, 625, 30],
  [250000, 12000, 1500, 60],
  [400000, 16000, 1500, 60],
  [400000, 16000, 3000, 60],
  [400000, 16000, 300, 15, 1000],
  [1500000, 16000, 1200, 60, 1000],
  [1500000, 8000, 300, 30, 1000],
  [120000, 8000, 150, 15, 1000],
])(
  'drains a %i byte key followed by %i byte deltas at %i B/ms and %i fps (RTT %s)',
  async (k, d, line, fps, rtt?: number) => {
    for (const delay of rtt === undefined ? [undefined, 400] : [rtt]) {
      const result = await simulate(k, d, line, fps, delay)
      expect(result).toMatchObject({ sent: result.offered, keys: 0, stalls: 0, changes: 0 })
      expect(result.age).toBeLessThan(2000)
    }
  },
)

it('drains a three second interruption without discarding the queued pictures', async () => {
  const result = await simulate(120000, 8000, 625, 30, 500, true)
  expect(result.sent).toBe(result.offered)
  expect(result.keys).toBe(0)
  expect(result.changes).toBe(0)
  expect(result.firstAfter).toBeLessThan(5000)
  expect(result.age).toBeLessThan(2000)
})

it('backs off retries on a half-speed link', async () => {
  const result = await simulate(120000, 8000, 120, 30, 230, false, true)
  expect(result.keys).toBeGreaterThan(0)
  expect(result.changes).toBeGreaterThan(0)
  expect(result.changes).toBeLessThanOrEqual(3)
  expect(result.peak).toBeLessThan(REMOTE_DESKTOP_SCTP_MAX_BUFFERED_BYTES)
  expect(result.age).toBeLessThan(2000)
})

it('restores quality within a minute of a sustained recovery', async () => {
  const speed = (now: number) => (now < 15000 || now >= 33000 ? 625 : 120)
  const { rateChanges } = await simulate(120000, 8000, speed, 30, 230, false, true)
  expect(rateChanges).toHaveLength(4)
  expect(rateChanges[3]).toBeGreaterThan(33000)
  expect(rateChanges[3]).toBeLessThanOrEqual(93000)
})

it('bounds outstanding writes when the encoder ignores rate requests', async () => {
  const result = await simulate(120000, 8000, 120, 30, 230)
  expect(result.sent).toBeGreaterThan(0)
  expect(result.sent).toBeLessThan(result.offered)
  expect(result.keys).toBeGreaterThan(0)
  expect(result.peak).toBeLessThan(REMOTE_DESKTOP_SCTP_MAX_BUFFERED_BYTES)
  expect(result.age).toBeLessThan(2000)
})

it('waits for the last started picture even after local writes drain', () => {
  const key = vi.fn()
  const receiver = new VideoDelivery(key)
  receiver.accept(1, 41667, false, true)
  receiver.accept(2, 41667, false)
  receiver.accept(3, 41667, false)
  receiver.pressure(true, 2)
  receiver.pressure(false)
  receiver.ack(1)
  expect(key).not.toHaveBeenCalled()
  vi.advanceTimersByTime(3000)
  receiver.ack(2)
  expect(key).toHaveBeenCalledTimes(1)
  expect(receiver.accept(4, 41667, false, true)).toBe(true)
  expect(receiver.accept(5, 41667, false)).toBe(true)
  receiver.close()
})

it.each([false, true])('leaves the congested startup link free for media (opens %s)', (opens) => {
  const key = vi.fn()
  const receiver = new VideoDelivery(key, vi.fn(), true)
  receiver.accept(1, 400000, false, true)
  receiver.pressure(true, 1)
  vi.advanceTimersByTime(15000)
  receiver.pressure(false)
  vi.advanceTimersByTime(12000)
  receiver.ack(1)
  vi.advanceTimersByTime(5000)
  expect(key).not.toHaveBeenCalled()
  if (opens) receiver.setMedia(true)
  vi.advanceTimersByTime(4000)
  expect(key).toHaveBeenCalledTimes(opens ? 0 : 1)
  receiver.close()
})

it('eventually retries a missing startup acknowledgement', () => {
  const key = vi.fn()
  const receiver = new VideoDelivery(key, vi.fn(), true)
  receiver.accept(1, 1500000, false, true)
  receiver.pressure(true, 1)
  receiver.pressure(false)
  vi.advanceTimersByTime(25000)
  expect(key).toHaveBeenCalledTimes(1)
  receiver.close()
})

it('does not loop on two keys from a fixed encoder', () => {
  let need = true
  let tail = 0
  let keys = 0
  let sent = 0
  const delivery = new VideoDelivery(() => {
    need = true
    keys++
  })
  for (let seq = 1; seq <= 900; seq++) {
    vi.advanceTimersByTime(67)
    const key = need || seq === 2
    need = false
    const size = key ? 400024 : 16024
    if (!delivery.accept(seq, size, false, key)) continue
    sent++
    tail = Math.max(tail, performance.now()) + size / 350
    setTimeout(() => delivery.ack(seq), Math.ceil(tail - performance.now() + 400))
  }
  delivery.close()
  expect([sent, keys]).toEqual([900, 0])
})

it('resumes with a key after the last ACK was lost', () => {
  const delivery = new VideoDelivery(vi.fn())
  delivery.accept(1, 16024, false)
  delivery.ack(1)
  delivery.accept(2, 16024, false)
  vi.advanceTimersByTime(2000)
  expect(delivery.accept(3, 400024, false, true)).toBe(true)
  delivery.close()
})

it.each([false, true])(
  'accepts fresh config and key only after local drain (blocked %s)',
  (blocked) => {
    const key = vi.fn()
    const delivery = new VideoDelivery(key)
    delivery.accept(1, 16024, false)
    delivery.ack(1)
    delivery.accept(2, 16024, false)
    if (blocked) delivery.pressure(true, 2)
    vi.advanceTimersByTime(2000)
    expect(delivery.accept(3, 64, true)).toBe(!blocked)
    expect(delivery.accept(4, 400024, false, true)).toBe(!blocked)
    expect(delivery.accept(5, 16024, false)).toBe(!blocked)
    expect(key).not.toHaveBeenCalled()
    delivery.close()
  },
)

it('keeps forwarding deltas from a fixed encoder after a three second outage', async () => {
  let nextKey = true
  const requestKey = vi.fn(() => {
    nextKey = true
  })
  const delivery = new VideoDelivery(requestKey)
  const writes = new PictureWrites(
    () => 0,
    (_, stalled, startedSeq) => delivery.pressure(stalled, startedSeq),
  )
  const received: number[] = []
  let tail = Promise.resolve()
  const viewer: Partial<ViewerRecord> = {
    dataLaneHeaderPending: new Uint8Array(),
    dataLanePacketRemaining: 0,
    dataLaneConfigPending: null,
    dataLaneNeedsConfig: false,
    dataLaneSkippingPacket: false,
    dataLaneWaitingForKeyframe: false,
    lastConfigPacket: null,
    dataLaneVideo: {
      delivery,
      close: () => writes.close(),
      write: async (chunk: Uint8Array) => {
        writes.push(chunk, (data, start) => {
          tail = tail.then(async () => {
            if (!start()) return
            const seq = new DataView(data.buffer, data.byteOffset).getUint32(4)
            const now = performance.now()
            const duration = data.length / 350
            const pause = now + duration > 5000 && now < 8000 ? 8000 - Math.max(now, 5000) : 0
            await new Promise<void>((resolve) => setTimeout(resolve, duration + pause))
            received.push(seq)
            setTimeout(() => delivery.ack(seq), 400)
          })
          return tail
        })
      },
    },
  }
  for (let seq = 1; seq <= 900; seq++) {
    await vi.advanceTimersByTimeAsync(67)
    const packet = encodeRemoteDesktopVideoFrame({
      kind: nextKey ? 'key' : 'delta',
      seq,
      displayIndex: 0,
      cursorIncluded: false,
      hardwareEncoded: true,
      timestampUs: Math.round(performance.now() * 1000),
      width: 2560,
      height: 1440,
      payload: new Uint8Array(nextKey ? 400000 : 16000),
    })
    nextKey = false
    deliverDataLaneVideoBytes(viewer as ViewerRecord, packet, requestKey)
  }
  await vi.runAllTimersAsync()
  await tail
  writes.close()
  delivery.close()
  expect(requestKey.mock.calls.length).toBeLessThanOrEqual(2)
  expect(received.filter((seq) => seq * 67 > 13000)).toHaveLength(900 - Math.floor(13000 / 67))
})

const restartFrame = (kind: 'config' | 'key', seq: number, size: number) =>
  encodeRemoteDesktopVideoFrame({
    kind,
    seq,
    displayIndex: 0,
    width: 2560,
    height: 1440,
    timestampUs: 0,
    cursorIncluded: false,
    hardwareEncoded: true,
    payload: new Uint8Array(size),
  })

it('does not put a large restart back into a loop when its config is still queued', async () => {
  const writes = new PictureWrites(() => 0, vi.fn())
  const pair = Buffer.concat([restartFrame('config', 1, 40), restartFrame('key', 2, 4194304)])
  let sent = 0
  writes.push(pair, async (data, begin) => {
    if (begin()) sent += data.length
  })
  await Promise.resolve()
  expect(sent).toBe(pair.length)
  writes.close()
})

it('leaves room for media when a slow first ACK precedes local drain', () => {
  const request = vi.fn()
  const d = new VideoDelivery(request, vi.fn(), true)
  d.accept(1, 400024, false, true)
  d.pressure(true, 1)
  vi.advanceTimersByTime(2000)
  d.ack(1)
  vi.advanceTimersByTime(500)
  d.pressure(false)
  expect(request).not.toHaveBeenCalled()
  vi.advanceTimersByTime(7500)
  expect(request).toHaveBeenCalledTimes(1)
  d.close()
})

it('allows a burst larger than one payload limit within a single round trip', () => {
  const request = vi.fn()
  const receiver = new VideoDelivery(request)
  for (let seq = 1; seq <= 3; seq++) {
    expect(receiver.accept(seq, 1500024, false, true)).toBe(true)
    vi.advanceTimersByTime(17)
  }
  receiver.ack(3)
  expect(request).not.toHaveBeenCalled()
  receiver.close()
})

it('admits a new config and key while a started picture over budget finishes', async () => {
  const pressure = vi.fn()
  const writes = new PictureWrites(() => 0, pressure)
  const drain = Promise.withResolvers<void>()
  let tail = Promise.resolve()
  const sequences: number[] = []
  function send(data: Uint8Array) {
    writes.push(data, (part, start) => {
      tail = tail.then(async () => {
        if (!start()) return
        sequences.push(new DataView(part.buffer, part.byteOffset).getUint32(4))
        await drain.promise
      })
      return tail
    })
  }
  send(restartFrame('key', 1, REMOTE_DESKTOP_SCTP_MAX_BUFFERED_BYTES))
  await vi.advanceTimersByTimeAsync(0)
  expect(writes.discard()).toBe(false)
  expect(writes.discard()).toBe(false)
  send(restartFrame('config', 2, 40))
  send(restartFrame('key', 3, 300000))
  await vi.advanceTimersByTimeAsync(2000)
  drain.resolve()
  await tail
  expect(sequences).toEqual([1, 2, 3])
  expect(writes).toMatchObject({ pending: 0 })
  expect(pressure).not.toHaveBeenCalled()
  writes.close()
})

it('does not replace a lone key that has already started writing', async () => {
  const pressure = vi.fn()
  const writes = new PictureWrites(() => 0, pressure)
  const key = encodeRemoteDesktopVideoFrame({
    kind: 'key',
    seq: 1,
    displayIndex: 0,
    width: 2560,
    height: 1440,
    timestampUs: 0,
    cursorIncluded: false,
    hardwareEncoded: true,
    payload: new Uint8Array(400000),
  })
  const written = Promise.withResolvers<void>()
  writes.push(key, async (_, begin) => {
    if (begin()) await written.promise
  })
  await vi.advanceTimersByTimeAsync(2000)
  written.resolve()
  await vi.advanceTimersByTimeAsync(100)
  expect(pressure).not.toHaveBeenCalled()
  writes.close()
})

it('keeps the first media handshake free even if the very first picture was fast', () => {
  const request = vi.fn()
  const delivery = new VideoDelivery(request, vi.fn(), true)
  delivery.accept(1, 41691, false, true)
  delivery.accept(2, 41691, false)
  vi.advanceTimersByTime(900)
  delivery.ack(1)
  vi.advanceTimersByTime(2200)
  delivery.pressure(true, 2)
  delivery.pressure(false)
  vi.advanceTimersByTime(11500)
  delivery.ack(2)
  vi.advanceTimersByTime(2000)
  expect(request).not.toHaveBeenCalled()
  delivery.setMedia(true)
  vi.advanceTimersByTime(8000)
  expect(request).not.toHaveBeenCalled()
  delivery.close()
})

it('accepts a fresh display key after the last write clears during media negotiation', () => {
  const request = vi.fn()
  const delivery = new VideoDelivery(request, vi.fn(), true)
  delivery.accept(1, 41691, false, true)
  delivery.pressure(true, 1)
  vi.advanceTimersByTime(2000)
  delivery.pressure(false)
  delivery.ack(1)
  vi.advanceTimersByTime(2000)
  expect(delivery.accept(2, 64, true)).toBe(true)
  expect(delivery.accept(3, 400024, false, true)).toBe(true)
  vi.advanceTimersByTime(8000)
  expect(request).not.toHaveBeenCalled()
  delivery.close()
})

it('does not repeat media startup after sustained healthy delivery', () => {
  const request = vi.fn()
  const delivery = new VideoDelivery(request, vi.fn(), true)
  for (let seq = 1; seq <= 100; seq++) {
    delivery.accept(seq, 41691, false, seq === 1)
    vi.advanceTimersByTime(100)
    delivery.ack(seq)
  }
  delivery.accept(101, 41691, false)
  delivery.pressure(true, 101)
  vi.advanceTimersByTime(3000)
  delivery.pressure(false)
  delivery.ack(101)
  expect(request).toHaveBeenCalledTimes(1)
  delivery.close()
})
