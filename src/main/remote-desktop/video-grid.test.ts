import { expect, it, vi } from 'vitest'
import { encodeRemoteDesktopVideoFrame } from '@shared/remote-desktop'
import { clock } from '../../remote-host/rd-media/testing'
import { PictureWrites } from '../../remote-host/rd-picture-writes'
import type { ViewerRecord } from './host-viewer'
import { VideoDelivery } from './video-delivery'
import { deliverDataLaneVideoBytes } from './video-packets'

const interval = 67
const frames = 900
const packet = (size: number) =>
  encodeRemoteDesktopVideoFrame({
    kind: size === 16000 ? 'delta' : 'key',
    seq: 1,
    displayIndex: 0,
    width: 2560,
    height: 1440,
    timestampUs: 0,
    cursorIncluded: false,
    hardwareEncoded: true,
    payload: new Uint8Array(size),
  })
const delta = packet(16000)
const ok = Promise.resolve()

interface Link {
  rtt: number
  jitter: number
  factor: number
  outage: boolean
  capable: boolean
  ack: 'each' | 'late' | 'missing'
}

function viewer(
  write: (chunk: Uint8Array) => Promise<void>,
  delivery?: VideoDelivery,
): ViewerRecord {
  return {
    lastConfigPacket: null,
    dataLaneHeaderPending: new Uint8Array(),
    dataLanePacketRemaining: 0,
    dataLaneVideo: { write, close: () => {}, bufferedBytes: () => 0, delivery },
  } as ViewerRecord
}

// The original reliable path checks only the socket, which stays empty
// when the serial bottleneck is after it. It does not wait for video ACKs.
function baseline(key: Uint8Array, count: number) {
  let sent = 0
  const original = viewer(() => {
    sent++
    return ok
  })
  for (let i = 0; i < frames; i++)
    deliverDataLaneVideoBytes(original, i < count ? key : delta, () => {})
  return sent
}

async function replay(key: Uint8Array, count: number, link: Link, time: ReturnType<typeof clock>) {
  const { timer, advance } = time
  const speed =
    ((count * key.length + (frames - count) * delta.length) * link.factor) / (frames * interval)
  const start = timer.now()
  const windows = [0, 0, 0, 0, 0, 0]
  let sent = 0,
    received = 0,
    requests = 0,
    rates = 0,
    peak = 0,
    lag = 0,
    previous = 0
  let wantKey = false,
    finish = 0,
    lastAck = 0,
    serial = 0,
    lastGap = 0
  const request = () => {
    requests++
    wantKey = true
  }
  // Keep offering full-size pictures even when the host can request a rate
  // change. Count the requests separately from the bytes actually written.
  const delivery = new VideoDelivery(
    request,
    link.capable
      ? () => {
          rates++
        }
      : undefined,
  )
  const writes = new PictureWrites(
    () => 0,
    (_, stalled, seq) => delivery.pressure(stalled, seq),
  )
  const queue: { seq: number; bytes: number; begin: () => boolean; done: () => void }[] = []
  let afterOutage = Infinity
  let active = false
  let deltas = 0
  let held = 0
  const pump = (at: number) => {
    while (!active && queue.length) {
      const next = queue[0]!
      if (!next.begin()) {
        next.done()
        queue.shift()
        continue
      }
      active = true
      finish = at + next.bytes / speed
      if (link.outage && at < 8000 && finish > 5000) finish += 8000 - Math.max(at, 5000)
      // At constant speed the fraction of busy time is also the byte
      // utilization. Split a frame crossing a ten-second boundary.
      for (let i = Math.floor(at / 10000); i < 6 && 10000 * i < finish; i++) {
        const from = Math.max(at, i * 10000),
          to = Math.min(finish, (i + 1) * 10000)
        const idle = link.outage ? Math.max(0, Math.min(to, 8000) - Math.max(from, 5000)) : 0
        windows[i]! += to - from - idle
      }
    }
  }
  let now = 0
  const sink = viewer((chunk) => {
    sent++
    writes.push(
      chunk,
      (data, begin) =>
        new Promise<void>((done) => {
          queue.push({ seq: serial, bytes: data.length, begin, done })
          pump(now)
        }),
    )
    return ok
  }, delivery)
  const header = [delta, key].map((p) => new DataView(p.buffer, p.byteOffset))
  for (let tick = 1; tick <= frames || active; tick++) {
    now = tick * interval
    while (active && finish <= now) {
      advance(start + finish - timer.now())
      const frame = queue.shift()!
      active = false
      const { seq } = frame
      received++
      if (finish >= 8000) afterOutage = Math.min(afterOutage, finish - 8000)
      if (seq * interval > previous + interval) lastGap = (seq - 1) * interval
      if (frame.bytes === delta.length) deltas++
      peak = Math.max(peak, finish - previous)
      previous = seq * interval
      lag = Math.max(lag, finish - previous)
      const jitter = (link.jitter * ((seq * 137) % 151)) / 150
      if (link.ack === 'late' && received % 60 === 0) held = 6
      lastAck = Math.max(lastAck, finish + link.rtt + jitter)
      if (held) held--
      else if (link.ack !== 'missing' || seq !== frames)
        timer.after(lastAck - finish, () => delivery.ack(seq))
      frame.done()
      await ok
      pump(finish)
      if (!active) await ok
    }
    advance(start + now - timer.now())
    if (tick > frames) continue
    serial = tick
    const isKey = wantKey || serial <= count
    wantKey = false
    header[Number(isKey)]!.setUint32(4, serial)
    const before = sent
    deliverDataLaneVideoBytes(sink, isKey ? key : delta, request)
    if (sent === before) lastGap = now
  }
  if (previous < frames * interval) lastGap = frames * interval
  peak = Math.max(peak, frames * interval - previous)
  // The viewer may discard its last deferred ACK when switching displays.
  let restarted = true
  if (link.ack === 'missing') {
    advance(2000)
    restarted = delivery.accept(frames + 1, key.length, false, true)
  }
  time.alarms.clear()
  writes.close()
  delivery.close()
  const usage = Math.min(...windows.map((ms, i) => ms / (link.outage && i === 0 ? 7000 : 10000)))
  return {
    afterOutage,
    sent,
    received,
    requests,
    rates,
    usage,
    lag,
    peak,
    lastGap,
    deltas,
    restarted,
  }
}

function* links(): Generator<Link> {
  for (const rtt of [40, 230, 400, 600])
    for (const jitter of [0, 150])
      for (const factor of [1.1, 1.5, 3, 0.5, 0.8])
        for (const outage of [false, true])
          for (const capable of [false, true])
            for (const ack of ['each', 'late', 'missing'] as const)
              yield { rtt, jitter, factor, outage, capable, ack }
}

it.each([100, 250, 400])(
  'compares reliable delivery with the socket-only path (%i KB keys)',
  async (kb) => {
    // Advance at each write completion, ACK and capture without wall time or rounding.
    const time = clock()
    vi.stubGlobal('performance', { now: time.timer.now })
    vi.stubGlobal('setTimeout', (run: () => void, ms: number) => time.timer.after(ms, run))
    vi.stubGlobal('clearTimeout', (cancel?: () => void) => cancel?.())
    try {
      const key = packet(kb * 1000)
      const failures: string[] = []
      let cases = 0
      for (const n of [1, 2, 3]) {
        const dev = baseline(key, n)
        expect(dev).toBe(frames)
        for (const link of links()) {
          const { factor, outage, capable } = link
          const result = await replay(key, n, link, time)
          const { sent, received, requests, usage, peak, lastGap, deltas, restarted, afterOutage } =
            result
          // A series of large keys can keep the line busy on its own. Require
          // at least one delta per ten captures even on the half-speed link.
          const pass =
            restarted &&
            (factor > 1
              ? Math.min(sent, received) >= dev * 0.99 &&
                requests <= (outage ? 2 : 1) &&
                result.rates === 0 &&
                (!outage || (lastGap <= 13000 && afterOutage <= 5000))
              : peak <= 16000 && deltas >= frames / 10 && (capable || usage >= 0.6))
          cases++
          if (!pass) failures.push(JSON.stringify({ kb, n, ...link, dev, ...result }))
        }
      }
      expect(cases).toBe(1440)
      expect(failures.length, failures.slice(0, 5).join('\n')).toBe(0)
    } finally {
      vi.unstubAllGlobals()
    }
  },
  60000,
)
