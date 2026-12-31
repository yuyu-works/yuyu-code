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
  private draining = 0
  private readonly writes = new Set<{ picture: Picture; bytes: number; draining: boolean }>()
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
        // The previous display's last write still owns its bytes but must
        // leave room for the new display's configuration and key.
        const limit = MAX_PENDING + this.keyBytes + this.draining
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
      const entry = { picture, bytes: data.length, draining: false }
      this.writes.add(entry)
      const done = () => {
        if (!this.writes.delete(entry)) return
        this.pending -= data.length
        if (entry.draining) {
          this.draining -= entry.bytes
          if (!this.draining && this.latest) this.latest.since = performance.now()
        }
        this.check()
      }
      void write(data, () => {
        if (picture.dropped) return false
        if (picture.started) return true
        // The socket can include part of an outstanding write. Either watermark
        // is enough; adding them would charge the same bytes twice.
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
    // A key burst adds a fixed wait to the deltas behind it. Measure only
    // the extra delay accumulated during an uninterrupted run of deltas.
    const previous = this.sample
    if (!picture.delta || !previous || now - previous.at >= BACKLOG_MS) {
      this.sample = picture.delta ? { at: now, age } : undefined
      return false
    }
    previous.at = now
    previous.age = Math.min(previous.age, age)
    // Allow the key burst to account for at most half the early-warning
    // threshold. Even behind a very slow key we can still send some deltas.
    return age >= BACKLOG_MS && age - previous.age >= BACKLOG_MS / 2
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
    const idle = !this.draining && this.latest && !this.latest.started ? now - this.latest.since : 0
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

  /** Only a started picture whose tail never arrived needs a new stream. */
  discard(): boolean {
    const incomplete = this.partial?.started === true
    for (const entry of this.writes) {
      if (!entry.picture.started) entry.picture.dropped = true
      else if (!entry.draining) {
        entry.draining = true
        this.draining += entry.bytes
      }
    }
    clearTimeout(this.timer)
    this.timer = undefined
    this.latest = this.partial = undefined
    this.sample = undefined
    this.startedSeq = undefined
    this.keyBytes = 0
    this.waitingForKey = true
    if (this.stalled) {
      this.stalled = false
      this.report(this.buffered(), false)
    }
    return incomplete
  }

  close(): void {
    this.closed = true
    clearTimeout(this.timer)
  }
}
