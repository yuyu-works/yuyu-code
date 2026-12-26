import { MAX_LOSSES, MAX_PACKETS, MAX_SAMPLES, type Feedback, type Sample } from './feedback'
import { HEADER, MAX_RTT, newer, type Shard } from './packet'

interface Observed {
  sample: Sample
  delays: number[]
}

interface Arrival {
  frame: number
  block: number
  total: number
  indices: Set<number>
}

function low(delays: number[]): number {
  return delays.slice().sort((a, b) => a - b)[Math.floor(delays.length / 5)]
}

export class Accounting {
  private segments: Observed[] = []
  private arrivals = new Map<number, Arrival>()
  private delays: number[] = []
  private sequences = new Array<number>(MAX_PACKETS)
  private last?: { sent: number; at: number }
  private sequence = 0

  record(s: Shard, now: number): boolean {
    const slot = s.sequence % MAX_PACKETS
    if (this.sequences[slot] === s.sequence) return false
    this.sequences[slot] = s.sequence
    if (this.delays.length < MAX_PACKETS) this.delays.push(now - s.sent)
    this.last = { sent: s.sent, at: now }

    let entry = this.segments.find(({ sample }) => sample.segment === s.segment)
    if (!entry) {
      const latest = this.segments.at(-1)?.sample.segment
      // A packet reordered over a boundary belongs to the existing segment,
      // never to a second copy of that segment.
      const age = latest === undefined ? 0 : (latest - s.segment) & 0xffff
      if (age >= MAX_SAMPLES && age <= 0x8000) return true
      entry = {
        sample: {
          segment: s.segment,
          count: 0,
          bytes: 0,
          first: now,
          last: now,
          firstSent: s.sent,
          lastSent: s.sent,
          delay: 0,
          idle: 0,
        },
        delays: [],
      }
      this.segments.push(entry)
      if (age > 0 && age < MAX_SAMPLES && latest !== undefined) {
        this.segments.sort(
          (a, b) => ((latest - b.sample.segment) & 0xffff) - ((latest - a.sample.segment) & 0xffff),
        )
      }
      if (this.segments.length > MAX_SAMPLES) this.segments.shift()
    }
    const sample = entry.sample
    if (sample.count < MAX_PACKETS) {
      if (sample.count) {
        sample.bytes += HEADER + s.payload.length
        sample.idle = Math.max(sample.idle, now - sample.last)
      }
      sample.count++
      sample.last = now
      sample.lastSent = s.sent
      entry.delays.push(now - s.sent)
    }

    // Keep counting original shards after display. Otherwise the trailing
    // parity would look lost on every successfully repaired frame.
    if (!s.resent) {
      const id = s.frame * 256 + s.block
      let received = this.arrivals.get(id)
      if (!received) {
        received = { frame: s.frame, block: s.block, total: s.data + s.parity, indices: new Set() }
        this.arrivals.set(id, received)
        if (this.arrivals.size > 256) this.arrivals.delete(this.arrivals.keys().next().value!)
      }
      if (s.index < received.total) received.indices.add(s.index)
    }
    return true
  }

  report(now: number, key: number | null, requests: Feedback['requests']): Feedback {
    const losses: Feedback['losses'] = []
    const latest = Array.from(this.arrivals.values()).at(-1)
    if (latest) {
      for (const [id, group] of this.arrivals) {
        if (
          !newer(latest.frame, group.frame) &&
          !(latest.frame === group.frame && latest.block > group.block)
        )
          continue
        losses.push([group.frame, group.block, group.total - group.indices.size])
        this.arrivals.delete(id)
        if (losses.length === MAX_LOSSES) break
      }
    }
    const echo = this.last && now - this.last.at <= MAX_RTT ? this.last : null
    const delay = this.delays.length ? low(this.delays) : null
    this.delays = []
    this.last = undefined
    this.sequence = (this.sequence + 1) >>> 0
    return {
      sequence: this.sequence,
      key,
      requests,
      losses,
      echo: echo?.sent ?? null,
      held: echo ? now - echo.at : 0,
      delay,
      samples: this.segments.map(({ sample, delays }) => ({ ...sample, delay: low(delays) })),
    }
  }
}
