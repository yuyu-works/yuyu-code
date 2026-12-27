import type { Feedback, Sample } from './feedback'
import { BLOCK, MAX_RTT, MTU, PAYLOAD } from './packet'
import { Protection } from './protection'

const FLOOR = 150_000
export interface MediaLimits {
  bps: number
  fps: number
}

// Changing fps changes parity overhead. Leave room for that change before stepping down.
const STEPS = [
  { fps: 60, bps: 8_000_000 },
  { fps: 30, bps: 2_500_000 },
  { fps: 24, bps: 1_200_000 },
  { fps: 15, bps: 0 },
]
const USE = 0.9
const PROBE_INTERVAL = 6

interface Segment {
  serial: number
  start: number
  probe: boolean
  packets: number
  bytes: number
  offered: number
}

interface Measurement {
  sent: number
  received: number
  bytes: number
  duration: number
}

export class MediaRate {
  bps = 2_500_000
  rtt = 0
  readonly protection = new Protection()
  private limits: MediaLimits = { bps: 8_000_000, fps: 30 }
  private width = 3_250_000
  private step = 24
  private resendShare = 0
  private starting = true
  private previousWidth = 0
  private recoverUntil = 0
  private probeInterval = PROBE_INTERVAL
  private nextProbe = 2
  private current: Segment
  private segments = new Map<number, Segment>()
  private judged = 0
  private baseline: { at: number; low: number }[] = []
  private recent: { at: number; low: number }[] = []
  private normal = 5
  private variation = 5
  private measurements: Measurement[] = []
  private cut?: { after: number; width: number; loss: number }
  private draining?: { at: number; width: number }

  constructor(now: number) {
    this.current = this.open(1, now)
  }

  setLimits(limits: MediaLimits): void {
    this.limits = limits
    this.retarget()
  }

  get fps(): number {
    return Math.min(this.limits.fps, this.draining ? 30 : 60, this.step)
  }

  get spare(): boolean {
    return this.bps >= this.limits.bps * 0.95
  }

  get segment(): number {
    return this.current.serial & 0xffff
  }

  private get gain(): number {
    if (!this.current.probe || this.spare || this.draining || this.cut) return 1
    return Math.max(1, Math.min(this.starting ? 1.8 : 1.25, this.maximum / this.width))
  }

  get probing(): boolean {
    return this.gain > 1
  }

  hungry(now: number): boolean {
    const gain = this.gain
    if (gain <= 1) return false
    const { start, bytes } = this.current
    const latest = this.recent.at(-1)
    if (latest && this.backedUp(latest.low)) return false
    // Budget a full packet before filling. After startup leave an idle burst
    // for the next picture instead.
    const reserve = this.starting ? MTU : 3 * MTU
    return (bytes + reserve) * 8000 < this.width * gain * (now - start)
  }

  get bytesPerSecond(): number {
    return (this.width * 1.1 * this.gain) / 8
  }

  private get overhead(): number {
    const k = Math.max(1, Math.min(BLOCK, Math.round(this.bps / 8 / this.fps / PAYLOAD)))
    return ((1 + this.protection.count(k, this.spare) / k) * (1 + this.resendShare) * MTU) / PAYLOAD
  }

  private get maximum(): number {
    return (this.limits.bps * this.overhead * 1.25) / USE
  }

  private retarget(): void {
    this.width = Math.max(FLOOR, Math.min(this.maximum, this.width))
    const usable = this.width * (this.draining ? 0.7 : USE)
    this.bps = Math.max(FLOOR, Math.min(this.limits.bps, usable / this.overhead))
    const room = this.limits.bps * 0.95
    this.step = STEPS.find(({ fps, bps }) => {
      // A cap right at a step's threshold still lets the rate reach that step.
      const needed = fps <= this.step ? bps * 0.75 : Math.min(bps, Math.max(room, bps * 0.95))
      return this.bps >= needed
    })!.fps
  }

  private open(serial: number, start: number): Segment {
    const probe = serial >= this.nextProbe && !this.draining && !this.spare
    if (probe) this.nextProbe = serial + (this.starting ? 2 : this.probeInterval)
    const segment = { serial, start, probe, packets: 0, bytes: 0, offered: 0 }
    this.segments.set(serial & 0xffff, segment)
    this.segments.delete((serial - 50) & 0xffff)
    return segment
  }

  tick(now: number): void {
    if (now > this.recoverUntil) this.previousWidth = 0
    const duration = this.current.probe ? 200 : Math.max(200, this.rtt)
    const elapsed = now - this.current.start
    if (elapsed < duration) return
    // Count what actually left the sender, including packets a full queue dropped.
    this.current.offered = (this.current.bytes * 8000) / elapsed
    this.current = this.open(this.current.serial + 1, now)
  }

  sent(bytes: number, resent: boolean): void {
    this.current.packets++
    this.current.bytes += bytes
    this.resendShare += (Number(resent) - this.resendShare) / 1000
  }

  resume(now: number): void {
    this.width *= 0.7
    this.starting = true
    this.previousWidth = 0
    this.draining = this.cut = undefined
    this.baseline = []
    this.recent = []
    this.measurements = []
    this.segments.clear()
    this.judged = this.current.serial
    this.nextProbe = this.judged + 2
    this.probeInterval = PROBE_INTERVAL
    this.current = this.open(this.judged + 1, now)
    this.retarget()
  }

  private queue(low: number): number {
    return low - this.baseline.reduce((best, s) => Math.min(best, s.low), low)
  }

  private backedUp(low: number): boolean {
    return this.queue(low) > this.normal + Math.max(20, 3 * this.variation)
  }

  private delivered(bytes: number, duration: number): number {
    return (bytes * 8000) / duration / (1 - this.protection.loss)
  }

  // Wi-Fi goes quiet for about 100 ms now and then and delivers the backlog in
  // a burst. A narrower path spreads the packets out instead.
  private span(s: Sample): number {
    const spread = s.last - s.first
    return spread - (s.idle * s.count > 4 * spread ? s.idle : 0)
  }

  private drain(now: number, delivered: number): void {
    this.draining ??= { at: now, width: this.width }
    this.previousWidth = Math.max(this.previousWidth, this.width)
    this.width = Math.min(this.width, delivered)
    this.measurements = []
    this.starting = false
    // Retry sooner after a large drop while the previous delivery rate is still recent.
    this.recoverUntil = now + 10_000
    this.nextProbe =
      this.current.serial + (this.width < 0.7 * this.draining.width ? 3 : PROBE_INTERVAL)
    this.probeInterval = PROBE_INTERVAL
  }

  get congested(): boolean {
    return !!this.draining
  }

  receive(report: Feedback, now: number): void {
    if (report.echo !== null) {
      const sample = now - report.echo - report.held
      if (sample > 0 && sample <= MAX_RTT) this.rtt += (sample - this.rtt) * (this.rtt ? 0.1 : 1)
    }
    if (report.delay !== null) {
      // Until the first full segment, compare with the first report.
      if (!this.baseline.length) this.baseline.push({ at: now, low: report.delay })
      this.recent.push({ at: now, low: report.delay })
    }
    this.recent = this.recent.filter((s) => now - s.at <= 150).slice(-2)
    const samples: { local: Segment; remote: Sample }[] = []
    for (const remote of report.samples) {
      const local = this.segments.get(remote.segment)
      if (
        !local ||
        local.serial <= this.judged ||
        remote.count > local.packets ||
        remote.bytes > local.bytes ||
        remote.firstSent < local.start ||
        remote.lastSent < local.start ||
        remote.firstSent > now ||
        remote.lastSent > now
      )
        continue
      samples.push({ local, remote })
    }
    samples.sort((a, b) => a.local.serial - b.local.serial)
    const latest = samples.pop()
    if (!latest) return
    // A growing queue and a stretched packet train together can signal a
    // sudden capacity drop before the first full segment has been reported.
    const tail = latest.remote
    const span = this.span(tail)
    const offered = tail.lastSent - tail.firstSent
    const carried = span > 0 ? this.delivered(tail.bytes, span) : 0
    const severe = offered < span * 0.4 && carried < this.width * 0.45
    const checks = severe ? 1 : 2
    if (
      !this.draining &&
      span >= (severe ? 50 : 80) &&
      offered >= 0 &&
      offered < span * 0.75 &&
      this.recent.length >= checks &&
      this.recent.slice(-checks).every((s) => this.backedUp(s.low)) &&
      carried < this.width * 0.75
    ) {
      this.drain(now, carried)
      this.retarget()
    }
    // On a still desktop there may be no later packet to mark the end of
    // this probe. A closed segment with every packet accounted for is final.
    if (latest.local.probe && latest.local !== this.current && tail.count === latest.local.packets)
      samples.push(latest)
    for (const { local, remote } of samples) {
      this.judged = local.serial
      if (local.packets >= 5 && remote.last - remote.first >= 50) this.evaluate(local, remote, now)
    }
  }

  private observeLoss(local: Segment, sample: Sample, full: boolean): void {
    // Queue overflow and probe losses would inflate the random loss estimate,
    // which in turn overstates how much capacity the path can deliver.
    if (full || this.draining || local.probe || (this.cut && local.serial <= this.cut.after)) return
    const history = this.measurements
    history.push({
      sent: local.packets,
      received: sample.count,
      bytes: sample.bytes,
      duration: sample.last - sample.first,
    })
    if (history.length > 4) history.shift()
    const total = history.reduce((a, b) => ({
      sent: a.sent + b.sent,
      received: a.received + b.received,
      bytes: a.bytes + b.bytes,
      duration: a.duration + b.duration,
    }))
    const lost = 1 - total.received / total.sent
    const fec = this.protection
    if (this.cut && history.length > 1) {
      // If reducing the rate didn't reduce loss, learn the path's new loss floor.
      if (lost > fec.loss + 0.6 * (this.cut.loss - fec.loss)) {
        fec.loss = Math.min(0.5, lost)
        this.width = Math.max(this.width, this.cut.width)
      }
      this.cut = undefined
    }
    const sigma = Math.sqrt((fec.loss * (1 - fec.loss)) / total.sent) * fec.dispersion()
    if (history.length > 1 && lost > fec.loss + Math.max(0.08, 3 * sigma)) {
      this.cut = { after: this.current.serial, loss: lost, width: this.width }
      this.width = Math.min(this.width, this.delivered(total.bytes, total.duration))
      this.measurements = []
      this.starting = false
      this.nextProbe = this.current.serial + PROBE_INTERVAL
    } else {
      fec.loss = Math.min(0.5, fec.loss * 0.9 + 0.1 * (1 - sample.count / local.packets))
    }
  }

  private evaluate(local: Segment, sample: Sample, now: number): void {
    this.baseline = this.baseline.filter((s) => now - s.at <= 10_000)
    this.baseline.push({ at: now, low: sample.delay })
    const queue = this.queue(sample.delay)
    // The queue of a segment caught in such a silence is gone by the time the
    // backlog has arrived. A narrower path still has it in the latest report.
    const newest = this.recent.at(-1)
    const gone = !!newest && this.queue(newest.low) < this.normal + Math.max(10, this.variation)
    const full = !gone && queue > this.normal + Math.max(40, 3 * this.variation)
    const delivered = this.delivered(sample.bytes, sample.last - sample.first)
    this.observeLoss(local, sample, full)
    if (full && this.draining && now - this.draining.at > Math.max(1000, 4 * this.rtt)) {
      // A persistent delay shift survived a drain. Rebase on the longer path.
      this.baseline = [{ at: now, low: sample.delay }]
      this.width = Math.max(this.width, this.draining.width)
      this.draining = undefined
    } else if (full) {
      this.drain(now, delivered)
    } else {
      if (queue < this.normal + Math.max(10, this.variation)) this.draining = undefined
      if (!this.draining) {
        this.normal += (Math.min(queue, 80) - this.normal) * 0.05
        this.variation += (Math.abs(queue - this.normal) - this.variation) * 0.05
      }
      if (local.probe && !this.draining && !this.cut) {
        const span = this.span(sample)
        const carried = this.starting
          ? Math.min(local.offered, span > 0 ? this.delivered(sample.bytes, span) : local.offered)
          : delivered
        if (carried > this.width * 1.1) {
          this.probeInterval = PROBE_INTERVAL
          this.nextProbe = Math.min(
            this.nextProbe,
            this.current.serial + (this.width < this.previousWidth ? 1 : 2),
          )
        } else if (local.offered > this.width * 1.1) {
          // A probe that never went out any faster says nothing about the path.
          this.starting = false
          // Keep trying at the normal interval while recovering a recent rate.
          if (this.width >= this.previousWidth) {
            this.probeInterval = Math.min(40, this.probeInterval * 2)
          }
          this.nextProbe = Math.max(this.nextProbe, local.serial + this.probeInterval)
        }
        this.width = Math.max(
          this.width,
          Math.min(carried, this.width * (this.starting ? 1.8 : 1.25)),
        )
      }
    }
    this.retarget()
  }
}
