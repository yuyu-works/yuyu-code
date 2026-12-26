import { describe, expect, it } from 'vitest'
import { encodeRemoteDesktopVideoFrame, frameKindToByte } from '@shared/remote-desktop'
import { decodeFeedback, encodeFeedback, type Feedback, WHOLE } from './feedback'
import { decodePing, decodeShard, encodePing, encodeShard, MAX_FRAME, MTU, PING } from './packet'
import { MediaReceiver } from './receiver'
import { MediaSender } from './sender'
import { clock } from './testing'

function video(bytes: number, key = true, seq = 2) {
  return encodeRemoteDesktopVideoFrame({
    kind: key ? 'key' : 'delta',
    displayIndex: 0,
    cursorIncluded: false,
    hardwareEncoded: true,
    seq,
    timestampUs: 123,
    width: 640,
    height: 480,
    payload: Uint8Array.from({ length: bytes - 24 }, (_, i) => (i * 9) ^ (i >>> 8)),
  })
}

function pair() {
  let time = 0
  const now = () => time
  const packets: Uint8Array[] = []
  const reports: Feedback[] = []
  const shown: Uint8Array[] = []
  const sender = new MediaSender({
    now,
    random: () => 0xfffffffe / 2 ** 32,
    send: (p) => packets.push(p),
  })
  // Keep packet counts deterministic in the repair tests by starting at the cap.
  sender.setLimits({ bps: 2_000_000, fps: 30 })
  const receiver = new MediaReceiver({
    now,
    send: (p) => reports.push(decodeFeedback(p)!),
    show: (bytes) => shown.push(bytes),
  })
  function advance(ms: number) {
    for (let i = 0; i < ms; i += 3) {
      time += 3
      sender.tick()
    }
    return packets.splice(0)
  }
  return { sender, receiver, shown, reports, now, advance }
}

// A lossless link with a 60 ms round trip and a serialized forward queue.
function desktop(mbps = 50, tickMs = 3) {
  const { timer, advance } = clock()
  const { now } = timer
  const frames: Uint8Array[] = []
  const shown: Uint8Array[] = []
  const repeats: number[] = []
  const stats = { peak: 0, bytes: 0, fills: 0, probeTicks: 0, requests: 0, keyEnd: 0, deltaEnd: 0 }
  const path = { mbps }
  let free = 0
  const sender = new MediaSender({
    now,
    random: timer.random,
    send(packet) {
      const shard = decodeShard(packet)
      // Keys here exceed the four-packet limit for a routine idle repeat.
      if (shard?.key) {
        if (shard.resent) stats.fills++
        else stats.keyEnd = now()
      } else if (shard) {
        if (shard.resent) repeats.push(now())
        else stats.deltaEnd = now()
      }
      stats.bytes += packet.length
      free = Math.max(free, now()) + ((packet.length + 64) * 8) / (path.mbps * 1000)
      stats.peak = Math.max(stats.peak, free - now())
      timer.after(30 + free - now(), () => receiver.receive(packet))
    },
  })
  sender.setLimits({ bps: 12_000_000, fps: 60 })
  const receiver = new MediaReceiver({
    now,
    send(packet) {
      const report = decodeFeedback(packet)!
      stats.requests += report.requests.length + Number(report.key !== null)
      stats.bytes += packet.length
      timer.after(30, () => sender.receive(packet))
    },
    show: (frame) => shown.push(frame),
  })
  function capture(size: number) {
    const frame = video(size, !frames.length, frames.length + 1)
    if (!sender.enqueue(frame, now())) throw new Error('Rejected picture')
    frames.push(frame)
  }
  function run(ms: number) {
    const end = now() + ms
    while (now() < end) {
      advance(1)
      if (now() % tickMs === 0) {
        sender.tick()
        if (sender.probing) stats.probeTicks++
      }
      if (now() % 8 === 0) receiver.tick()
    }
  }
  function motion(duration: number) {
    let next = 0
    for (let ms = 0; ms < duration; ms++) {
      if (ms >= next) {
        const { bps, fps } = sender.target
        capture(Math.round(bps / 8 / fps))
        next += 1000 / fps
      }
      run(1)
    }
  }
  return {
    sender,
    capture,
    run,
    motion,
    frames,
    shown,
    repeats,
    path,
    stats,
    queued: () => Math.max(0, free - now()),
  }
}

describe('still desktop probes', () => {
  it('reaches the cap and 60 fps in the first second of motion', () => {
    const d = desktop()
    for (const size of [6000, 500, 800, 500]) {
      d.capture(size)
      d.run(750)
    }
    d.motion(1000)
    expect(d.sender.target).toMatchObject({ bps: 12_000_000, fps: 60 })
    expect(d.shown.length - 4).toBeGreaterThan(55)
  })

  it('reaches 60 fps within two seconds when the first probe catches only the key tail', () => {
    const d = desktop()
    d.run(150)
    d.capture(60_000)
    d.run(1850)
    expect(d.stats.keyEnd).toBeGreaterThan(200)
    expect(d.stats.keyEnd).toBeLessThan(400)
    expect(d.sender.target.fps).toBe(60)
  })

  it('stops filling at the cap and stays quiet between small updates', () => {
    const d = desktop()
    d.capture(6000)
    for (let ms = 0; ms < 3000 && d.sender.target.bps < 12_000_000; ms++) d.run(1)
    expect(d.sender.target.bps).toBe(12_000_000)
    const { bytes, fills } = d.stats
    d.capture(500)
    d.run(1000)
    expect(d.stats.fills).toBe(fills)
    // 25 reports, one small update with parity and a repeat, and idle pings.
    expect(d.stats.bytes - bytes).toBeLessThan(10_000)
  })

  it('keeps the queue below 250 ms on a 3 Mbps path and lets it drain', () => {
    const d = desktop(3)
    d.capture(6000)
    d.run(1000)
    expect(d.stats.fills).toBeGreaterThan(0)
    expect(d.stats.peak).toBeLessThanOrEqual(250)
    expect(d.queued()).toBe(0)
  })

  it('delivers every picture once without requesting repairs during probes', () => {
    const d = desktop()
    d.capture(12_000)
    d.run(250)
    for (const size of [500, 2000, 8000, 600]) {
      d.capture(size)
      d.run(30)
    }
    d.run(500)
    expect(d.stats.fills).toBeGreaterThan(0)
    expect(d.shown).toEqual(d.frames)
    expect(d.stats.requests).toBe(0)
  })

  it('reaches 60 fps within two seconds at an 8 Mbps cap', () => {
    const d = desktop(50)
    d.sender.setLimits({ bps: 8_000_000, fps: 60 })
    d.motion(2000)
    expect(d.sender.target.fps).toBe(60)
  })

  it('stops filling while draining after a drop from 20 to 3 Mbps', () => {
    // A 6 ms tick puts the first congestion report just inside a probe.
    const d = desktop(20, 6)
    d.capture(60_000)
    d.run(900)
    d.path.mbps = 3
    d.capture(24_000)
    d.run(100)
    const rate = d.sender['rate']
    let sawDrain = false
    let fillsWhileDraining = 0
    for (let ms = 0; ms < 1000; ms++) {
      if (ms % 33 === 0) d.capture(1000)
      const before = d.stats.fills
      d.run(1)
      if (rate.congested) {
        sawDrain = true
        fillsWhileDraining += d.stats.fills - before
      }
    }
    expect(sawDrain).toBe(true)
    expect(rate.congested).toBe(false)
    expect(d.stats.requests).toBe(0)
    expect(fillsWhileDraining).toBe(0)
  })

  it.each([
    [3, 300],
    [2, 500],
  ])('bounds the queue on a %i Mbps path when a large picture follows the key', (mbps, limit) => {
    const d = desktop(mbps)
    d.capture(6000)
    d.run(330)
    d.capture(120_000)
    d.run(1670)
    expect(d.stats.peak).toBeLessThanOrEqual(limit)
  })

  it('stops probing after three seconds without a picture and resumes on motion', () => {
    const d = desktop(5)
    d.capture(6000)
    d.run(3500)
    const { bps } = d.sender.target
    const { fills, probeTicks } = d.stats
    expect(fills).toBeGreaterThan(0)
    d.run(6500)
    expect(d.stats.fills).toBe(fills)
    expect(d.stats.probeTicks).toBe(probeTicks)
    expect(d.stats.requests).toBe(0)
    d.motion(2000)
    expect(d.stats.probeTicks).toBeGreaterThan(probeTicks)
    expect(d.sender.target.bps).toBeGreaterThanOrEqual(0.8 * bps)
  })

  it('never probes before the first picture', () => {
    const d = desktop()
    d.run(3500)
    expect(d.stats.probeTicks).toBe(0)
  })

  it('repeats the last small picture after 40 ms even during a probe', () => {
    const d = desktop(50, 1)
    d.capture(6000)
    d.run(250)
    expect(d.sender.probing).toBe(true)
    d.capture(500)
    d.run(1)
    const { fills, deltaEnd } = d.stats
    d.run(250)
    expect(d.stats.fills).toBeGreaterThan(fills)
    expect(d.stats.requests).toBe(0)
    expect(d.repeats).toEqual([deltaEnd + 40])
  })
})

it('paces a multi-block key frame, repairs actual bytes and ignores duplicates and reordered parity', () => {
  const { sender, receiver, shown, reports, advance } = pair()
  const original = video(111_111)
  expect(sender.enqueue(original, 0)).toBe(true)
  const first = advance(3)
  expect(first.length).toBeLessThanOrEqual(3)
  const packets = first.concat(advance(450)).filter((p) => p[0] !== PING)
  expect(packets.every((p) => p.length <= MTU)).toBe(true)
  expect(packets.slice(0, 2).map((p) => decodeShard(p)?.sequence)).toEqual([0xffffffff, 0])
  for (const p of packets.reverse()) {
    if (decodeShard(p)!.index === 2) continue
    receiver.receive(p)
    receiver.receive(p)
  }
  receiver.tick()
  expect(reports[0].samples.reduce((n, s) => n + s.count, 0)).toBe(packets.length - 3)
  expect(shown).toHaveLength(1)
  expect(Buffer.compare(original, shown[0])).toBe(0)
})

it('holds subsequent deltas, requests a lost frame twice and sends each repair only once', () => {
  const { sender, receiver, shown, reports, advance, now } = pair()
  const frames = [video(3333), video(4444, false), video(5555, false)]
  for (const [index, frame] of frames.entries()) {
    expect(sender.enqueue(frame, now())).toBe(true)
    const packets = advance(45)
    if (index !== 1) packets.forEach((p) => receiver.receive(p))
  }
  receiver.tick()
  advance(9)
  receiver.tick()
  expect(shown).toHaveLength(1)
  expect(reports.map((f) => f.requests)).toEqual([[[2, WHOLE, 0]], [[2, WHOLE, 0]]])
  for (const f of reports) sender.receive(encodeFeedback(f))
  const resent = advance(60).filter((p) => p[0] !== PING)
  expect(resent).toHaveLength(5)
  for (const p of resent) {
    expect(decodeShard(p)?.resent).toBe(true)
    receiver.receive(p)
  }
  expect(shown).toEqual(frames)
})

it('waits for a progressing key frame but gives up when only duplicates arrive', () => {
  const { sender, receiver, shown, advance, reports } = pair()
  sender.enqueue(video(3000), 0)
  const [a, b, c] = advance(30)
  receiver.receive(a)
  advance(450)
  receiver.receive(b)
  receiver.tick()
  advance(450)
  receiver.receive(c)
  receiver.tick()
  expect(shown).toHaveLength(1)
  expect(reports.every((r) => r.key === null)).toBe(true)
  const next = (sequence: number) => encodeShard({ ...decodeShard(a)!, frame: 2, sequence })
  receiver.receive(next(10))
  advance(500)
  receiver.receive(next(11))
  receiver.tick()
  advance(200)
  receiver.tick()
  expect(reports.at(-1)?.key).toBe(2)
})

it('bounds distant frame gaps and ignores bad feedback or conflicting frame metadata', () => {
  const { sender, receiver, shown, advance, reports } = pair()
  expect(sender.enqueue(new Uint8Array(MAX_FRAME + 1), 0)).toBe(false)
  sender.enqueue(video(2000), 0)
  const [a, b] = advance(60)
  receiver.receive(a)
  receiver.receive(encodeShard({ ...decodeShard(b)!, captured: 0.5 }))
  expect(shown).toEqual([])
  receiver.receive(encodeShard({ ...decodeShard(b)!, sequence: 21 }))
  expect(shown).toHaveLength(1)
  for (let i = 0; i < 1000; i++) {
    receiver.receive(
      encodeShard({ ...decodeShard(a)!, key: false, frame: 0x70000000 + i, sequence: 30 + i }),
    )
  }
  receiver.tick()
  expect(reports[0].key).toBe(0x70000000)
  sender.receive(
    encodeFeedback({
      ...reports[0],
      requests: [
        [1, 1, 0],
        [1, 0, 50],
      ],
    }),
  )
  expect(advance(60)).toEqual([])
  const key = video(777)
  sender.enqueue(key, 0)
  for (const p of advance(60))
    receiver.receive(encodeShard({ ...decodeShard(p)!, frame: 0x70001000, sequence: 2000 }))
  expect(shown.at(-1)).toEqual(key)
})

it('stops even if no feedback ever arrived and resumes with a fresh key', () => {
  const { sender, receiver, advance, reports } = pair()
  sender.enqueue(video(60_000), 0)
  advance(1100)
  const probes = advance(5000)
  expect(probes.length).toBeLessThanOrEqual(50)
  expect(probes.every((p) => decodePing(p) === 1)).toBe(true)
  expect(sender.target.ready).toBe(false)
  receiver.receive(probes[0])
  receiver.tick()
  sender.receive(encodeFeedback(reports[0]))
  expect(sender.target).toMatchObject({ key: true, ready: true })
  expect(sender.enqueue(video(500, false), 0)).toBe(false)
})

it('requests only the lost block, and skips old deltas when a newer key is complete', () => {
  const { sender, receiver, advance, shown, reports, now } = pair()
  sender.enqueue(video(103_000), 0)
  const original = advance(400)
  for (const p of original) if (decodeShard(p)?.block !== 1) receiver.receive(p)
  receiver.tick()
  expect(reports[0].requests).toEqual([[1, 1, WHOLE]])
  sender.receive(encodeFeedback(reports[0]))
  const repairs = advance(210)
  expect(repairs.length).toBeGreaterThan(0)
  expect(repairs.every((p) => decodeShard(p)?.block === 1)).toBe(true)
  repairs.forEach((p) => receiver.receive(p))
  expect(shown).toHaveLength(1)
  sender.enqueue(video(1000, false), now())
  const stale = advance(40)
  sender.enqueue(video(1200, false), now())
  advance(40).forEach((p) => receiver.receive(p))
  const next = video(2900)
  sender.enqueue(next, now())
  advance(40).forEach((p) => receiver.receive(p))
  stale.forEach((p) => receiver.receive(p))
  expect(shown).toHaveLength(2)
  expect(shown[1]).toEqual(next)
})

it('rejects corrupted inner headers and keeps in-flight key frames ahead of requests', () => {
  const { sender, receiver, advance, shown, reports } = pair()
  sender.enqueue(video(800_000), 0)
  const first = decodeShard(advance(450)[0])!
  const corrupt = video(800)
  corrupt[0] = 255
  receiver.receive(
    encodeShard({ ...first, bytes: 800, blocks: 1, block: 0, data: 1, index: 0, payload: corrupt }),
  )
  receiver.tick()
  expect(shown).toHaveLength(0)
  expect(reports[0].key).toBe(1)
  sender.receive(encodeFeedback(reports[0]))
  expect(sender.target.key).toBe(false)
  expect(sender.enqueue(video(4000), 0)).toBe(false)
})

it('compares frame and feedback serials across zero and rejects old reports', () => {
  const { sender, receiver, advance, reports, shown } = pair()
  sender.enqueue(video(500), 0)
  const first = decodeShard(advance(50)[0])!
  for (const [index, frame] of [
    1, 0x70000000, 0xe0000000, 0xffffffff, 0, 1, 0xffffffff,
  ].entries()) {
    receiver.receive(
      encodeShard({ ...first, frame, sequence: index, segment: (65533 + index) & 65535 }),
    )
  }
  receiver.tick()
  expect(shown.length).toBe(6)
  expect(reports[0].samples.map((s) => s.segment)).toEqual([0, 1, 2, 3])
  advance(400)
  sender.receive(
    encodeFeedback({ ...reports[0], echo: null, held: 0, sequence: 0xffffffff, key: null }),
  )
  sender.receive(encodeFeedback({ ...reports[0], echo: null, held: 0, sequence: 0, key: null }))
  sender.receive(
    encodeFeedback({ ...reports[0], echo: null, held: 0, sequence: 0xffffffff, key: 1 }),
  )
  expect(sender.target.key).toBe(false)
  sender.receive(encodeFeedback({ ...reports[0], echo: null, held: 0, sequence: 1, key: 1 }))
  expect(sender.target.key).toBe(true)
})

it('keeps the repair queue bounded when a peer repeats a whole-frame request', () => {
  const { sender, receiver, advance, reports } = pair()
  sender.enqueue(video(300_000), 0)
  advance(970)
  receiver.tick()
  for (let i = 0; i < 20; i++) {
    sender.receive(encodeFeedback({ ...reports[0], sequence: i, requests: [[1, WHOLE, 0]] }))
  }
  const sent = advance(990)
  const resent = sent.filter((packet) => packet[0] !== PING)
  expect(sent.slice(256)).toEqual([encodePing(1)])
  expect(advance(160)).toEqual([encodePing(1)])
  expect(resent).toHaveLength(256)
  expect(resent.every((packet) => decodeShard(packet)?.resent)).toBe(true)
})

it('reports every 40 ms without requiring matching clock origins', () => {
  const { sender, advance } = pair()
  sender.enqueue(video(1000), 0)
  const [a] = advance(30)
  let time = 0
  const reports: Feedback[] = []
  const receiver = new MediaReceiver({
    now: () => time,
    send: (p) => reports.push(decodeFeedback(p)!),
    show: () => {},
  })
  receiver.receive(a)
  for (; time <= 80; time += 8) receiver.tick()
  expect(reports).toHaveLength(3)
  expect(reports[0].delay).toBeLessThan(0)
  expect(reports[1].echo).toBeNull()
  expect(reports[2].samples[0].count).toBe(1)
})

it('carries a config and its key as one recoverable picture and rejects other pairs', () => {
  const { sender, receiver, shown, advance } = pair()
  const config = video(64, true, 1)
  config[1] = frameKindToByte('config')
  const key = video(3000)
  const bytes = Buffer.concat([config, key])
  for (const invalid of [
    config,
    Buffer.concat([config, video(64, false)]),
    Buffer.concat([key, key]),
    bytes.subarray(0, -1),
  ]) {
    expect(sender.enqueue(invalid, 0)).toBe(false)
  }
  expect(sender.enqueue(bytes, 0)).toBe(true)
  for (const packet of advance(45).slice(1)) receiver.receive(packet)
  expect(shown).toEqual([new Uint8Array(bytes)])
})

it('rejects JPEG on both ends of the media track', () => {
  const { sender, receiver, shown, advance } = pair()
  const jpeg = video(500)
  jpeg[1] = frameKindToByte('jpeg')
  expect(sender.enqueue(jpeg, 0)).toBe(false)
  sender.enqueue(video(500), 0)
  const shard = decodeShard(advance(3)[0])!
  receiver.receive(encodeShard({ ...shard, payload: jpeg }))
  expect(shown).toEqual([])
})

it('accepts two late deltas beyond the ready threshold before enforcing the hard limit', () => {
  const { sender } = pair()
  sender.enqueue(video(32_000), 0)
  expect(sender.target.ready).toBe(false)
  for (let i = 0; i < 2; i++) expect(sender.enqueue(video(12_000, false), 0)).toBe(true)
  expect(sender.target.key).toBe(false)
  expect(sender.enqueue(video(60_000, false), 0)).toBe(true)
  expect(sender.enqueue(video(500, false), 0)).toBe(false)
  expect(sender.target.key).toBe(true)
})

it('replaces an in-flight key with a newer key even across sequence wrap', () => {
  const { sender, receiver, shown, advance, now } = pair()
  sender.enqueue(video(100_000, true, 0xffffffff), 0)
  const stale = advance(6)
  const fresh = video(4000, true, 0)
  expect(sender.enqueue(fresh, now())).toBe(true)
  const delta = video(2000, false, 1)
  expect(sender.enqueue(delta, now())).toBe(true)
  for (const packet of [...advance(45), ...stale]) receiver.receive(packet)
  expect(shown).toEqual([fresh, delta])
})

it('updates encoder limits in place and immediately respects lower caps', () => {
  const { sender } = pair()
  sender.setLimits({ bps: 1_500_000, fps: 15 })
  expect(sender.target).toMatchObject({ bps: 1_500_000, fps: 15 })
  sender.setLimits({ bps: 24_000_000, fps: 60 })
  expect(sender.target.bps).toBeGreaterThan(1_500_000)
  expect(sender.target.fps).toBeLessThanOrEqual(30)
})

it.each([500, 4100, 30_000])(
  'recovers a lost final %i-byte delta without a later picture',
  (size) => {
    const { timer, advance } = clock()
    const { now } = timer
    const oneWay = 100
    let drained = 0
    const sent: Uint8Array[] = []
    const shown: { bytes: Uint8Array; at: number }[] = []
    const sender = new MediaSender({
      now,
      random: timer.random,
      send(packet) {
        const shard = decodeShard(packet)
        if (shard?.frame === 2 && !shard.resent) {
          drained = now()
          return
        }
        sent.push(packet)
        timer.after(oneWay, () => receiver.receive(packet))
      },
    })
    const receiver = new MediaReceiver({
      now,
      send: (packet) => timer.after(oneWay, () => sender.receive(packet)),
      show: (bytes) => shown.push({ bytes, at: now() }),
    })
    function run(ms: number) {
      for (let i = 0; i < ms; i++) {
        advance(1)
        sender.tick()
        receiver.tick()
      }
    }
    // Isolate the last picture's repeat and pings from startup probes.
    sender.setLimits({ bps: 2_000_000, fps: 30 })
    sender.enqueue(video(6000), now())
    run(500)
    const last = video(size, false, 3)
    sent.length = 0
    expect(sender.enqueue(last, now())).toBe(true)
    run(1000)
    expect(drained).toBeGreaterThan(500)
    expect(shown).toHaveLength(2)
    expect(Buffer.compare(shown[1].bytes, last)).toBe(0)
    expect(shown[1].at - drained).toBeLessThanOrEqual(
      40 + (size <= 4100 ? oneWay : 3 * oneWay + 100),
    )
    if (size <= 4100) {
      const repeats = sent.filter((p) => decodeShard(p))
      expect(repeats).toHaveLength(size === 500 ? 1 : 4)
      expect(repeats.every((p) => decodeShard(p)?.sent === drained + 40)).toBe(true)
    }
    sent.length = 0
    run(1000)
    expect(sent.length).toBeLessThanOrEqual(5)
    expect(sent.every((p) => p[0] === PING)).toBe(true)
    expect(shown).toHaveLength(2)
  },
)

it('tracks gaps announced by pings and requests a key beyond the window', () => {
  const { sender, receiver, advance, now, reports } = pair()
  receiver.receive(Uint8Array.of(PING))
  expect(receiver.lastReceived).toBeNull()
  expect(encodePing(0x12345678)).toEqual(Uint8Array.of(PING, 0x12, 0x34, 0x56, 0x78))
  receiver.receive(encodePing(0))
  expect(receiver.waitingSince).toBeNull()
  receiver.receive(encodePing(2))
  expect(receiver.waitingSince).toBe(now())
  receiver.tick()
  expect(reports[0].requests).toEqual([
    [1, WHOLE, 0],
    [2, WHOLE, 0],
  ])
  sender.enqueue(video(500), now())
  advance(15).forEach((p) => receiver.receive(p))
  expect(receiver.waitingSince).not.toBeNull()
  receiver.receive(encodePing(66))
  receiver.receive(encodePing(67))
  advance(45)
  receiver.tick()
  expect(reports.at(-1)).toMatchObject({ key: 66, requests: [] })
})

it('pings after 250 ms of inactivity even with feedback flowing', () => {
  const { sender, receiver, reports, advance } = pair()
  receiver.tick()
  sender.receive(encodeFeedback(reports[0]))
  expect(advance(249)).toEqual([])
  expect(advance(3)).toEqual([encodePing(0)])
  sender.enqueue(video(500), 0)
  expect(decodeShard(advance(45).at(-1)!)?.resent).toBe(true)
  expect(advance(249)).toEqual([])
  expect(advance(3)).toEqual([encodePing(1)])
})

it('tracks peer activity separately from undelivered pictures through key requests', () => {
  const { sender, receiver, advance, now } = pair()
  expect(receiver.waitingSince).toBeNull()
  expect(receiver.lastReceived).toBeNull()
  sender.enqueue(video(6000), 0)
  const [first] = advance(60)
  receiver.receive(first)
  const since = now()
  expect(receiver.waitingSince).toBe(since)
  advance(700)
  receiver.tick()
  receiver.receive(encodePing(1))
  expect(receiver.lastReceived).toBe(now())
  advance(15)
  receiver.receive(Uint8Array.of(0))
  expect(receiver.lastReceived).toBe(now() - 15)
  expect(receiver.waitingSince).toBe(since)
  sender.enqueue(video(500), now())
  advance(30).forEach((p) => receiver.receive(p))
  expect(receiver.waitingSince).toBeNull()
})
