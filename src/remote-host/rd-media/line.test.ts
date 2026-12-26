import { expect, it, vi } from 'vitest'
import { encodeRemoteDesktopVideoFrame } from '@shared/remote-desktop'
import { MediaSender } from './sender'
import { MediaReceiver } from './receiver'

// The lines use a simulated clock, so slower computation says nothing about line quality.
vi.setConfig({ testTimeout: 60_000 })

// Five seconds of warm-up, twenty of measurement, a five-second outage,
// then twelve seconds to observe the first fresh picture. All times are ms.
const START = 1000
const FROM = 6000
const CUT = 26_000
const BACK = 31_000
const END = 43_000

interface Path {
  mbps: number
  loss: number
  rtt?: number
  tickMs?: number
  burst?: number
  queue?: number
  dip?: number
  jitter?: number
  sway?: number
  wifi?: boolean
}

function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let word = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    word ^= word + Math.imul(word ^ (word >>> 7), 61 | word)
    return ((word ^ (word >>> 14)) >>> 0) / 2 ** 32
  }
}

function normal(draw: () => number, floor: number): number {
  return Math.sqrt(-2 * Math.log(Math.max(floor, draw()))) * Math.cos(2 * Math.PI * draw())
}

function direction(path: Path, seed: number, now: () => number) {
  const halfRtt = (path.rtt ?? 230) / 2
  const loss = path.loss / 100
  const draw = random(seed)
  const variation = random(seed + 7)
  let bad = false
  let updated = START
  let delay = 0
  let capacity = 0
  let available = 0
  let arrival = 0
  const queue: { at: number; packet: Uint8Array }[] = []

  function drop(t: number): boolean {
    if (t >= CUT && t < BACK) return true
    if (!path.burst) return draw() < loss
    bad = bad ? draw() >= 1 / path.burst : draw() < loss / path.burst / (1 - loss)
    return bad
  }

  function send(packet: Uint8Array): void {
    const t = now()
    let width = path.dip && t >= 12_000 && t < 17_000 ? path.dip : path.mbps
    let extra = 0
    if (path.jitter || path.sway) {
      const step = (previous: number, decay: number) => {
        const weight = Math.exp((updated - t) / decay)
        return weight * previous + Math.sqrt(1 - weight * weight) * normal(variation, 1e-9)
      }
      delay = step(delay, 80)
      capacity = step(capacity, 1000)
      updated = t
      extra = Math.max(0, (path.jitter ?? 0) * (1 + 0.7 * delay))
      width *= Math.max(0.2, 1 + (path.sway ?? 0) * Math.max(-2, Math.min(2, capacity)))
    }
    const duration = ((packet.length + 64) * 8) / (width * 1000)
    const limit = Math.ceil((((halfRtt + 100) / 1000) * width * 1e6) / 8 / 1200)
    if (drop(t) || queue.length >= limit || (path.queue && available - t > path.queue * duration))
      return
    available = Math.max(t, available) + duration
    let at = available + halfRtt + extra
    if (path.wifi) {
      // A short pause every 525 ms, then drain the backlog at 60 Mbps.
      const phase = at % 525
      if (phase < 100) at += 100 - phase
    }
    arrival = Math.max(arrival, at) + (path.wifi ? ((packet.length + 64) * 8) / 60_000 : 0)
    queue.push({ at: arrival, packet })
  }

  return { send, next: () => queue[0]?.at ?? Infinity, take: () => queue.shift()!.packet }
}

function simulate(path: Path, seed: number, limits?: { bps: number; fps: number }) {
  let time = START
  const now = () => time
  const out = direction(path, seed * 31 + 1, now)
  const back = direction(path, seed * 31 + 2, now)
  const draw = random(seed)
  const sender = new MediaSender({ now, random: random(seed), send: out.send })
  if (limits) sender.setLimits(limits)
  let bytes = 0
  let gap = 0
  let last = FROM
  const delays: number[] = []
  let fresh = Infinity
  let lowest = Infinity
  let lastFps: number | undefined
  let changes = 0
  const originals = new Map<number, Uint8Array>()
  const receiver = new MediaReceiver({
    now,
    send: back.send,
    show(frame, captured) {
      const original = originals.get(captured)
      if (!original || Buffer.compare(frame, original) !== 0) throw new Error('Frame mismatch')
      if (time >= FROM && time < CUT) {
        delays.push(time - captured)
        bytes += frame.length
        gap = Math.max(gap, time - last)
        last = time
      }
      if (time >= BACK && captured >= BACK) fresh = Math.min(fresh, time - BACK)
    },
  })
  let seq = 0
  let capture = START
  let tx = START
  let rx = START
  while (time < END) {
    time = Math.min(tx, rx, out.next(), back.next())
    if (time === out.next()) receiver.receive(out.take())
    else if (time === back.next()) {
      sender.receive(back.take())
      if (time >= FROM && time < CUT) {
        const { bps, fps } = sender.target
        lowest = Math.min(lowest, bps)
        if (lastFps !== undefined && lastFps !== fps) changes++
        lastFps = fps
      }
    } else if (time === tx) {
      if (time >= capture) {
        const { bps, fps, key, ready } = sender.target
        capture = Math.max(time, capture + 1000 / fps)
        if (ready) {
          const mean = (bps / 8) * (1 / fps)
          const length = Math.round(
            key
              ? Math.max(60_000, mean * 8)
              : Math.max(200, mean * Math.exp(0.25 * normal(draw, 1e-6) - 0.03125)),
          )
          const frame = encodeRemoteDesktopVideoFrame({
            kind: key ? 'key' : 'delta',
            seq: ++seq,
            timestampUs: Math.round(time * 1000),
            width: 1920,
            height: 1080,
            cursorIncluded: false,
            hardwareEncoded: true,
            displayIndex: 0,
            payload: new Uint8Array(length - 24).fill(seq),
          })
          originals.set(time, frame)
          if (originals.size > 128) originals.delete(originals.keys().next().value!)
          if (!sender.enqueue(frame, time)) throw new Error('Rejected an admitted frame')
        }
      }
      sender.tick()
      tx += path.tickMs ?? 3
    } else {
      receiver.tick()
      rx += path.tickMs ?? 8
    }
  }
  return {
    fps: (delays.length * 1000) / (CUT - FROM),
    mbps: (bytes * 8) / (CUT - FROM) / 1000,
    delay: delays.sort((a, b) => a - b)[Math.floor(delays.length / 2)] ?? Infinity,
    gap: Math.max(gap, CUT - last),
    fresh,
    lowest,
    changes,
  }
}

interface Scenario extends Path {
  name: string
  minimum: number
  maximumGap: number
}

const scenarios: Scenario[] = [
  { name: 'wide', mbps: 20, loss: 3, minimum: 7, maximumGap: 300 },
  { name: 'high loss', mbps: 20, loss: 17, minimum: 6.5, maximumGap: 400 },
  { name: 'narrow', mbps: 2, loss: 0, minimum: 1.1, maximumGap: 300 },
  { name: 'moderate', mbps: 5, loss: 3, minimum: 3, maximumGap: 300 },
  { name: 'shallow', mbps: 5, loss: 3, queue: 10, minimum: 2.8, maximumGap: 500 },
  { name: 'bursts', mbps: 20, loss: 3, burst: 5, minimum: 6.5, maximumGap: 500 },
  { name: 'capacity drop', mbps: 20, loss: 3, dip: 3, minimum: 4.5, maximumGap: 800 },
  { name: 'variable', mbps: 5, loss: 3, jitter: 20, sway: 0.3, minimum: 2.2, maximumGap: 800 },
]

const nineSeeds = [1, 2, 3, 4, 5, 6, 7, 8, 9]

for (const path of scenarios) {
  it('delivers fresh pictures over a 230 ms path: ' + path.name, () => {
    // Three seeds overstate narrow stalls, and the variable path already exceeded
    // a 700 ms median gap across 40 seeds before probing on still desktops.
    const seeds = path.name === 'variable' || path.name === 'narrow' ? nineSeeds : [1, 2, 3]
    const results = seeds.map((seed) => simulate(path, seed))
    const median = (key: keyof (typeof results)[number]) =>
      results.map((row) => row[key]).sort((a, b) => a - b)[Math.floor(results.length / 2)]
    const summary = [
      median('mbps').toFixed(2) + ' Mbps',
      Math.round(median('delay')) + ' ms median delay',
      Math.round(median('gap')) + ' ms longest gap',
      Math.round(median('fresh')) + ' ms recovery',
    ]
    console.info(path.name, summary.join(', '))
    expect(median('mbps')).toBeGreaterThanOrEqual(path.minimum)
    expect(median('delay')).toBeLessThanOrEqual(200)
    expect(median('gap')).toBeLessThanOrEqual(path.maximumGap)
    for (const result of results) expect(result.fresh).toBeLessThan(1000)
  })
}

it('raises the frame rate on a wide path without increasing delay or the longest gap', () => {
  const run = (fps: number) => {
    const rows = [1, 2, 3].map((seed) =>
      simulate({ mbps: 30, loss: 3 }, seed, { bps: 12_000_000, fps }),
    )
    const median = (key: keyof (typeof rows)[number]) =>
      rows.map((row) => row[key]).sort((a, b) => a - b)[1]
    return { fps: median('fps'), delay: median('delay'), gap: median('gap'), mbps: median('mbps') }
  }
  const standard = run(30)
  const fast = run(60)
  console.info('Frame rate comparison', { standard, fast })
  expect(fast.fps).toBeGreaterThan(55)
  expect(fast.mbps).toBeGreaterThan(10)
  expect(fast.delay).toBeLessThanOrEqual(standard.delay)
  expect(fast.gap).toBeLessThanOrEqual(standard.gap)
})

it('keeps the encoder rate up through short Wi-Fi pauses followed by a burst', () => {
  const rates = nineSeeds.map(
    (seed) => simulate({ mbps: 20, loss: 4, wifi: true }, seed).lowest / 1e6,
  )
  console.info('Wi-Fi minimum Mbps by seed', rates)
  expect(rates.every(Number.isFinite)).toBe(true)
  expect(Math.min(...rates)).toBeGreaterThanOrEqual(7)
})

it.each([11.5, 3.8])('limits frame rate changes on a %s Mbps path', (mbps) => {
  const rows = [1, 2, 3].map((seed) =>
    simulate({ mbps, loss: 3 }, seed, { bps: 12_000_000, fps: 60 }),
  )
  console.info(
    mbps,
    'Mbps frame rate changes',
    rows.map(({ changes, fps }) => ({ changes, fps })),
  )
  for (const row of rows) expect(row.changes).toBeLessThanOrEqual(10)
})

it('maintains delivery with 15.6 ms timers on both peers', () => {
  const run = (tickMs: number) => {
    const path = { rtt: 205, mbps: 30, loss: 4, tickMs }
    const rates = [1, 2, 3].map((seed) => simulate(path, seed, { bps: 12_000_000, fps: 60 }).mbps)
    return rates.sort((a, b) => a - b)[1]
  }
  const standard = run(3)
  const coarse = run(15.6)
  console.info('Delivered Mbps by timer interval', { standard, coarse })
  expect(standard).toBeGreaterThan(10)
  expect(coarse).toBeGreaterThanOrEqual(standard * 0.9)
})
