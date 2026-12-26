import { describe, expect, it } from 'vitest'
import { decodeFeedback, encodeFeedback, type Feedback, WHOLE } from './feedback'
import { decodeShard, encodeShard, encodeMove, MouseMoves, MTU, type Shard } from './packet'
import { parityShard, repair } from './parity'

const shard: Shard = {
  frame: 0xffffffff,
  key: true,
  bytes: 1061,
  blocks: 1,
  block: 0,
  data: 2,
  parity: 1,
  index: 2,
  sequence: 1,
  segment: 65535,
  captured: 100.5,
  sent: 104,
  rtt: 230,
  resent: true,
  payload: new Uint8Array(531).fill(23),
}
const feedback: Feedback = {
  sequence: 0xffffffff,
  key: 0,
  echo: 0,
  held: 3,
  delay: -22,
  samples: [
    {
      segment: 65535,
      count: 3,
      bytes: 2134,
      first: 0,
      last: 3,
      firstSent: 20,
      lastSent: 23,
      idle: 2,
      delay: -20,
    },
  ],
  requests: [
    [0, WHOLE, 0],
    [1, 0, 2],
  ],
  losses: [[2, 1, 10]],
}

describe('media datagrams', () => {
  it('decodes slices, different clock origins and serial zero', () => {
    const packet = new Uint8Array(MTU + 3)
    const encoded = encodeShard(shard)
    packet.set(encoded, 3)
    expect(decodeShard(packet.subarray(3, 3 + encoded.length))).toEqual(shard)
    expect(decodeFeedback(encodeFeedback(feedback))).toEqual(feedback)
  })

  it('rejects truncated, oversized and inconsistent shards before allocation', () => {
    const packet = encodeShard(shard)
    for (let size = 0; size < packet.length; size++)
      expect(decodeShard(packet.subarray(0, size))).toBeNull()
    for (const patch of [
      { bytes: 0xffffffff },
      { captured: NaN },
      { sent: Infinity },
      { sent: 90 },
      { blocks: 2 },
      { block: 1 },
      { data: 0 },
      { parity: 255 },
      { index: 3 },
      { rtt: 65535 },
      { payload: new Uint8Array(MTU) },
    ]) {
      expect(decodeShard(encodeShard({ ...shard, ...patch }))).toBeNull()
    }
    for (const index of [0, 1, 7]) {
      const bad = packet.slice()
      bad[index] = 255
      expect(decodeShard(bad)).toBeNull()
    }
  })

  it('checks feedback sizes, timing, counts and repair coordinates', () => {
    const packet = encodeFeedback(feedback)
    for (let size = 0; size < packet.length; size++)
      expect(decodeFeedback(packet.subarray(0, size))).toBeNull()
    for (const patch of [
      { echo: NaN },
      { held: 65535 },
      { delay: Infinity },
      { requests: [[3, WHOLE, 4]] },
      { losses: [[0, 120, 1]] },
      { requests: Array(200).fill([0, 0, 0]) },
    ] satisfies Partial<Feedback>[]) {
      expect(decodeFeedback(encodeFeedback({ ...feedback, ...patch }))).toBeNull()
    }
    for (const patch of [
      { count: 0 },
      { bytes: 2300 },
      { first: 4 },
      { lastSent: NaN },
      { idle: 4 },
      { delay: Infinity },
    ]) {
      const samples = [{ ...feedback.samples[0], ...patch }]
      expect(decodeFeedback(encodeFeedback({ ...feedback, samples }))).toBeNull()
    }
  })

  it('accepts only the latest absolute mouse position across wrap and packet loss', () => {
    const moves = new MouseMoves()
    expect(moves.receive(encodeMove(0xfffffffe, 0, 1))).toBeTruthy()
    expect(moves.receive(encodeMove(0, 0.5, 0.25))).toEqual({ kind: 'mouseMove', x: 0.5, y: 0.25 })
    for (const invalid of [
      encodeMove(0xffffffff, 1, 0),
      encodeMove(0, 1, 0),
      encodeMove(1, -1, 1),
      encodeMove(1, 0, NaN),
      encodeShard(shard),
      new Uint8Array(12),
    ])
      expect(moves.receive(invalid)).toBeNull()
    expect(moves.receive(encodeMove(1, 1, 0))).toBeTruthy()
  })
})

it('repairs every three of six shards and a full block with non-consecutive erasures', () => {
  for (const count of [3, 48]) {
    const data = Array.from({ length: count }, (_, i) =>
      Uint8Array.from({ length: 93 }, (_, j) => (i + 5) * (j ^ i)),
    )
    const all = [...data, ...data.map((_, i) => parityShard(data, count + i))]
    for (let mask = 0; mask < (count === 3 ? 64 : 2); mask++) {
      const received = new Map<number, Uint8Array>()
      all.forEach((payload, i) => {
        if (count === 3 ? mask & (1 << i) : i % 2 === mask) received.set(i, payload)
      })
      const enough = received.size >= count
      expect(repair(received, count)).toBe(enough)
      if (enough) expect(data.map((_, i) => received.get(i))).toEqual(data)
    }
  }
})
