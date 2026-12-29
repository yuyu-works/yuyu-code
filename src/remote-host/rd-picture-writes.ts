import {
  byteToFrameKind,
  REMOTE_DESKTOP_SCTP_MAX_BUFFERED_BYTES as MAX_PENDING,
  REMOTE_DESKTOP_VIDEO_HEADER_BYTES as HEADER,
} from '@shared/remote-desktop'

// A key burst or a short outage can leave old pictures on a healthy
// connection. Shed a growing queue early, but let a shrinking one drain.
const MAX_WAIT_MS = 8000
const BACKLOG_MS = 1500
const LOW_WATER = 64 * 1024

interface Picture {
  seq?: number
  delta: boolean
  since: number
  remaining: number
  started: boolean
  dropped: boolean
}

// The mux can be waiting for credit with an empty socket. Keep a decision per picture,
// shared by every write belonging to it, even if credit runs out halfway through.
export class PictureWrites {
  private keyBytes = 0
  private latest?: Picture
  private sample?: { at: number; age: number }
  private startedSeq?: number
  private pending = 0
  private readonly writes = new Set<{ picture: Picture }>()
  private partial?: Picture
  private timer?: ReturnType<typeof setTimeout>
  private stalled = false
  private waitingForKey = false
  private closed = false

  constructor(
    private readonly buffered: () => number,
    private readonly report: (bytes: number, stalled: boolean, startedSeq?: number) => void,
  ) {}

  push(chunk: Uint8Array, write: (data: Uint8Array, start: () => boolean) => Promise<void>): void {
    // Main always holds a split header. A single chunk can end one picture and start another.
    while (chunk.length && !this.closed) {
      let picture = this.partial
      if (!picture) {
        const kind = chunk.length >= HEADER && byteToFrameKind(chunk[1]!)
        const header = kind ? new DataView(chunk.buffer, chunk.byteOffset, HEADER) : undefined
        const length = header ? HEADER + header.getUint32(20) : chunk.length
        // A config and its key can arrive together. Always admit one restart,
        // even when the key on its own is larger than the queue budget.
        const now = performance.now()
        if (kind === 'key') this.keyBytes = Math.min(MAX_PENDING, this.keyBytes + length)
        const limit = MAX_PENDING + this.keyBytes
        if (
          this.pending >= limit ||
          (kind === 'delta' && this.pending && this.pending + length > limit)
        )
          this.stop()
        if (!this.stalled && (kind === 'key' || kind === 'jpeg')) this.waitingForKey = false
        picture = {
          delta: kind === 'delta',
          seq: kind === 'config' ? undefined : header?.getUint32(4),
          since: now,
          remaining: length,
          started: false,
          dropped: this.stalled || (this.waitingForKey && kind === 'delta'),
        }
      }
      const data = chunk.subarray(0, picture.remaining)
      chunk = chunk.subarray(data.length)
      picture.remaining -= data.length
      this.partial = picture.remaining ? picture : undefined
      if (picture.dropped) continue
      this.latest = picture
      this.pending += data.length
      const entry = { picture }
      this.writes.add(entry)
      const done = () => {
        this.pending -= data.length
        this.writes.delete(entry)
        this.check()
      }
      void write(data, () => {
        if (picture.started) return true
        // The socket can include part of an outstanding write. Either watermark
        // is enough; adding them would charge the same bytes twice.
        if (picture.dropped) return false
        if (this.late(picture) || this.buffered() >= MAX_PENDING) this.stop()
        if (picture.dropped) return false
        picture.started = true
        if (picture.seq !== undefined) this.startedSeq = picture.seq
        return true
      }).then(done, done)
      this.check()
    }
  }

  private late(picture: Picture): boolean {
    const now = performance.now()
    const age = now - picture.since
    if (age >= MAX_WAIT_MS) return true
    // Only compare successive stretches of delta traffic. A key has its
    // own serialization cost, and a gap in writes is not a throughput sample.
    const previous = this.sample
    if (!picture.delta) this.sample = undefined
    else if (!previous || now - previous.at >= 500) {
      this.sample = { at: now, age }
      return age >= BACKLOG_MS && !!previous && now - previous.at < 1000 && age > previous.age + 50
    }
    return false
  }

  private stop(): void {
    if (this.stalled || this.closed) return
    this.stalled = this.waitingForKey = true
    for (const { picture } of this.writes) if (!picture.started) picture.dropped = true
    this.reportStall()
  }

  reportStall(): void {
    if (this.stalled) this.report(Math.max(this.pending, this.buffered()), true, this.startedSeq)
  }

  private check(): void {
    if (this.closed) return
    const first = this.writes.values().next().value?.picture
    // A static desktop may send just one large key. Once started it cannot
    // be cancelled, so only apply the short idle cut-off to queued pictures.
    const now = performance.now()
    const idle = this.latest && !this.latest.started ? now - this.latest.since : 0
    const left = first ? Math.min(first.since + MAX_WAIT_MS - now, BACKLOG_MS - idle) : 0
    if (first && left <= 0) this.stop()
    if (this.stalled) {
      if (this.pending || (this.partial && !this.partial.dropped)) return
      const buffered = this.buffered()
      if (buffered <= LOW_WATER) {
        this.stalled = false
        this.report(buffered, false)
      }
    }
    if (!first && !this.stalled) {
      this.latest = undefined
      this.keyBytes = 0
      this.sample = undefined
      clearTimeout(this.timer)
      this.timer = undefined
    } else if (!this.timer) {
      this.timer = setTimeout(
        () => {
          this.timer = undefined
          this.check()
        },
        this.stalled ? 30 : Math.ceil(left),
      )
      this.timer.unref?.()
    }
  }

  close(): void {
    this.closed = true
    clearTimeout(this.timer)
  }
}
