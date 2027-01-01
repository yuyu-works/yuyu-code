import { decodeFeedback, WHOLE, type Feedback } from './feedback'
import {
  blockStart,
  encodePing,
  encodeShard,
  HEADER,
  layout,
  MAX_FRAME,
  MTU,
  newer,
  validTime,
} from './packet'
import { parityShard } from './parity'
import { decodePicture } from './picture'
import { MediaRate, type MediaLimits } from './rate'

const MAX_HISTORY = 90
const MAX_BYTES = 12 * 1024 * 1024
const MAX_RETRIES = 256

interface OutBlock {
  data: Uint8Array[]
  parity: number
  sent: number
  requested: Map<number, number>
  reported: boolean
}
interface Frame {
  id: number
  captured: number
  key: boolean
  probe: boolean
  bytes: number
  blocks: OutBlock[]
}
interface Pending {
  frame: Frame
  block: number
  index: number
  repeat?: boolean
}

export interface MediaIO {
  now: () => number
  send: (packet: Uint8Array) => void
}

export class MediaSender {
  private readonly io: MediaIO
  private readonly rate: MediaRate
  private history = new Map<number, Frame>()
  private retained = 0
  private queue: Pending[] = []
  private retries: Pending[] = []
  private repairs: { at: number; bytes: number }[] = []
  private sequence: number
  private frame = 0
  private lastReport?: number
  private keyWanted = true
  private keyFrame = 0
  private keySent = -Infinity
  private heard: number
  private silent = false
  private pictured = -Infinity
  private lastSent: number
  private announce = false
  private keySeq = 0
  private ticked: number
  private budget = 0
  private filled = 0

  constructor(io: MediaIO & { random: () => number }) {
    this.io = io
    this.lastSent = this.heard = this.ticked = io.now()
    this.rate = new MediaRate(this.ticked)
    this.sequence = (io.random() * 2 ** 32) >>> 0
  }

  setLimits(limits: MediaLimits): void {
    this.rate.setLimits(limits)
  }

  get lastReceived(): number | null {
    return this.lastReport === undefined ? null : this.heard
  }

  get queuedMs(): number {
    return ((this.queue.length + this.retries.length) * MTU * 1000) / this.rate.bytesPerSecond
  }

  // Consult before encoding. Dropping a delta after encoding would break
  // the next frame's reference chain.
  get target() {
    return {
      ready: !this.silent && (this.keyWanted ? this.keySent !== Infinity : this.queuedMs <= 60),
      key: this.keyWanted,
      bps: this.rate.bps,
      fps: this.rate.fps,
    }
  }

  private clear(): void {
    this.history.clear()
    this.retained = 0
    this.queue = []
    this.retries = []
    this.repairs = []
  }

  /** Keep media numbering and congestion feedback across capture changes. */
  discardPictures(): void {
    this.clear()
    this.keyWanted = true
    this.keySent = this.pictured = -Infinity
    this.announce = false
  }

  enqueue(bytes: Uint8Array, captured: number): boolean {
    if (this.silent || !validTime(captured) || captured > this.io.now() || bytes.length > MAX_FRAME)
      return false
    const video = decodePicture(bytes)?.frame
    if (!video) return false
    const key = video.kind === 'key'
    // Capture can be a couple of frames ahead of a pause command.
    if (!key && this.queuedMs >= 250) {
      this.keyWanted = true
      return false
    }
    if (!key && this.keyWanted) return false
    if (key) {
      if (this.keySent === Infinity && !newer(video.seq, this.keySeq)) return false
      this.keySeq = video.seq
      this.clear()
      this.keyWanted = false
      this.keySent = Infinity
    }
    this.frame = (this.frame + 1) >>> 0
    this.announce = true
    const id = this.frame
    if (key) this.keyFrame = id
    const { count, size, blocks } = layout(bytes.length)
    const padded = new Uint8Array(size * count)
    padded.set(bytes)
    const frame: Frame = {
      id,
      captured,
      key,
      probe: this.rate.probing,
      bytes: bytes.length,
      blocks: [],
    }
    for (let b = 0; b < blocks; b++) {
      const start = blockStart(count, blocks, b)
      const k = blockStart(count, blocks, b + 1) - start
      const data = Array.from({ length: k }, (_, i) =>
        padded.subarray((start + i) * size, (start + i + 1) * size),
      )
      const parity = this.rate.protection.count(k, this.rate.spare)
      frame.blocks.push({ data, parity, sent: 0, requested: new Map(), reported: false })
      for (let index = 0; index < k + parity; index++) this.queue.push({ frame, block: b, index })
    }
    this.history.set(id, frame)
    this.retained += bytes.length
    for (const [old, entry] of this.history) {
      if (this.history.size <= MAX_HISTORY && this.retained <= MAX_BYTES) break
      this.history.delete(old)
      this.retained -= entry.bytes
    }
    this.pictured = this.io.now()
    return true
  }

  // The window can be hidden or the desktop still for hours. Probe only for a while after a picture.
  get probing(): boolean {
    return !this.silent && this.rate.probing && this.io.now() - this.pictured < 3000
  }

  // Repeat data shards with fresh packet numbers so even a still desktop can probe.
  private filler(now: number): Pending | undefined {
    if (!this.probing || !this.rate.hungry(now)) return
    let frame: Frame | undefined
    for (const sent of this.history.values()) if (!frame || sent.bytes > frame.bytes) frame = sent
    if (!frame) return
    const at = this.filled++
    const block = at % frame.blocks.length
    const index = Math.floor(at / frame.blocks.length) % frame.blocks[block].data.length
    return { frame, block, index }
  }

  tick(): void {
    const now = this.io.now()
    const elapsed = now - this.ticked
    this.ticked = now
    if (!this.silent && now - this.heard > Math.max(1000, 4 * this.rate.rtt)) {
      this.silent = true
      this.clear()
    }
    const idle = !this.queue.length && !this.retries.length
    if (idle && now - this.lastSent >= (this.announce ? 40 : 250)) {
      this.lastSent = now
      const last = this.announce ? this.history.get(this.frame) : undefined
      this.announce = false
      // Nothing follows the last picture to reveal its loss. Repeat a small one.
      if (last && last.blocks.length === 1 && last.blocks[0].data.length <= 4)
        last.blocks[0].data.forEach((_, index) =>
          this.retries.push({ frame: last, block: 0, index, repeat: true }),
        )
      else this.io.send(encodePing(this.frame))
    }
    if (this.silent) return
    this.rate.tick(now)
    const pace = this.rate.bytesPerSecond
    // Allow a full coarse timer tick without increasing bursts on fast timers.
    const burst = elapsed > 8 ? pace * 0.02 : pace * 0.008
    this.budget = Math.min(this.budget + (pace * elapsed) / 1000, Math.max(3 * MTU, burst))
    while (this.budget > 0) {
      const retry = this.retries.shift()
      const original = retry ? undefined : this.queue.shift()
      const next = retry ?? original ?? this.filler(now)
      if (!next) {
        this.budget = Math.min(this.budget, 3 * MTU)
        return
      }
      const { frame, block, index } = next
      const group = frame.blocks[block]
      if (original) group.sent++
      else if (retry && !retry.repeat) group.requested.set(index, now)
      const payload = group.data[index] ?? parityShard(group.data, index)
      this.sequence = (this.sequence + 1) >>> 0
      const packet = encodeShard({
        sequence: this.sequence,
        frame: frame.id,
        key: frame.key,
        captured: frame.captured,
        bytes: frame.bytes,
        segment: this.rate.segment,
        sent: now,
        rtt: this.rate.rtt,
        resent: !original,
        block,
        blocks: frame.blocks.length,
        index,
        data: group.data.length,
        parity: group.parity,
        payload,
      })
      if (
        frame.key &&
        original &&
        block === frame.blocks.length - 1 &&
        index === group.data.length + group.parity - 1
      )
        this.keySent = now
      this.budget -= packet.length
      this.rate.sent(packet.length, !!retry && !retry.repeat)
      // Filler must not postpone the final picture's repeat or announcement.
      if (original || retry) this.lastSent = now
      this.io.send(packet)
    }
  }

  receive(packet: Uint8Array): void {
    const report = decodeFeedback(packet)
    if (!report || (this.lastReport !== undefined && !newer(report.sequence, this.lastReport)))
      return
    const now = this.io.now()
    if (report.echo !== null && report.echo > now) return
    this.lastReport = report.sequence
    this.heard = now
    if (this.silent) {
      this.silent = false
      this.keyWanted = true
      this.keySent = -Infinity
      this.rate.resume(now)
    }
    if (report.key !== null && !newer(report.key, this.frame)) {
      const timeout = newer(this.keyFrame, report.key)
        ? 3 * this.rate.rtt + 500
        : this.rate.rtt + 300
      if (now - this.keySent > timeout) this.keyWanted = true
    }
    for (const [id, b, missing] of report.losses) {
      const frame = this.history.get(id)
      const group = frame?.blocks[b]
      if (this.rate.congested || !group || group.reported || frame?.probe || missing > group.sent)
        continue
      group.reported = true
      this.rate.protection.record(group.data.length + group.parity, missing)
    }
    this.rate.receive(report, now)
    this.resend(report.requests, now)
  }

  private resend(requests: Feedback['requests'], now: number): void {
    const keyCost = Math.max(60_000, this.rate.bps / this.rate.fps)
    // A short transmit queue hides the repairs already on the wire. During
    // congestion include one round trip of requested deltas in the comparison.
    this.repairs = this.repairs.filter((r) => now - r.at < this.rate.rtt)
    let expense = this.repairs.reduce((sum, r) => sum + r.bytes, 0)
    if (this.rate.congested && expense > keyCost && this.keySent !== Infinity) this.keyWanted = true
    for (const [id, block, index] of requests) {
      const frame = this.history.get(id)
      if (!frame || this.keyWanted) continue
      if (!frame.key && now - frame.captured > Math.max(1000, 4 * this.rate.rtt)) continue
      const whole = block === WHOLE
      for (let b = whole ? 0 : block; b < (whole ? frame.blocks.length : block + 1); b++) {
        const group = frame.blocks[b]
        if (!group) continue
        const all = whole || index === WHOLE
        const end = Math.min(group.sent, all ? group.data.length : index + 1)
        for (let i = all ? 0 : index; i < end; i++) {
          if (now - (group.requested.get(i) ?? -Infinity) < Math.max(40, this.rate.rtt * 0.8))
            continue
          if (this.retries.length >= MAX_RETRIES) return
          group.requested.set(i, Infinity)
          this.retries.push({ frame, block: b, index: i })
          if (!frame.key) {
            this.repairs.push({ at: now, bytes: group.data[0].length + HEADER })
            if (this.repairs.length > MAX_RETRIES) this.repairs.shift()
            expense += group.data[0].length + HEADER
          }
          if (
            !frame.key &&
            this.keySent !== Infinity &&
            (this.rate.congested ? expense : this.retries.length * MTU) > 1.2 * keyCost
          ) {
            this.keyWanted = true
            return
          }
        }
      }
    }
  }
}
