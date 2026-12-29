import {
  byteToFrameKind,
  REMOTE_DESKTOP_SCTP_MAX_BUFFERED_BYTES as MAX_PENDING,
  REMOTE_DESKTOP_VIDEO_HEADER_BYTES as HEADER,
} from '@shared/remote-desktop'

const MAX_WAIT_MS = 1500

// At 1.25 times the encoder throughput, a key can temporarily put another
// 80% of its size behind it. Estimate that serialization time from the deltas
// arriving behind this one key. Never stack allowances for successive keys.
export class PictureBudget {
  private burst?: { at: number; bytes: number; following: number }
  wait = MAX_WAIT_MS
  limit = MAX_PENDING

  reset(): void {
    this.burst = undefined
    this.wait = MAX_WAIT_MS
    this.limit = MAX_PENDING
  }

  offer(
    now: number,
    first: number | undefined,
    pending: number,
    bytes: number,
    key: boolean,
    transit = false,
  ): void {
    if (
      this.burst &&
      (first === undefined ||
        (first > this.burst.at && now - first < MAX_WAIT_MS && pending + bytes <= MAX_PENDING))
    )
      this.reset()
    if (!this.burst && key) {
      this.burst = { at: now, bytes: Math.min(bytes, MAX_PENDING), following: 0 }
      this.limit = MAX_PENDING + this.burst.bytes
    } else if (this.burst) {
      const burst = this.burst
      burst.following += bytes
      const queued = 0.8 * burst.bytes
      this.wait = MAX_WAIT_MS + Math.min(6000, (queued * (now - burst.at)) / burst.following)
      // Only the acknowledgement side includes both the key in transit
      // and deltas that have already left the local queue.
      this.limit =
        MAX_PENDING +
        queued +
        (transit && first !== undefined && first <= burst.at ? burst.bytes : 0)
    }
  }
}

const LOW_WATER = 64 * 1024

interface Picture {
  seq?: number
  since: number
  remaining: number
  started: boolean
  dropped: boolean
}

// The mux can be waiting for credit with an empty socket. Keep a decision per picture,
// shared by every write belonging to it, even if credit runs out halfway through.
export class PictureWrites {
  private readonly budget = new PictureBudget()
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
        const first = this.writes.values().next().value?.picture
        this.budget.offer(now, first?.since, this.pending, length, kind === 'key')
        if (
          this.pending >= this.budget.limit ||
          (this.pending && this.pending + length > this.budget.limit && kind === 'delta')
        )
          this.stop()
        if (!this.stalled && (kind === 'key' || kind === 'jpeg')) this.waitingForKey = false
        picture = {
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
        if (performance.now() - picture.since >= this.budget.wait || this.buffered() >= MAX_PENDING)
          this.stop()
        if (picture.dropped) return false
        picture.started = true
        if (picture.seq !== undefined) this.startedSeq = picture.seq
        return true
      }).then(done, done)
      this.check()
    }
  }

  private stop(): void {
    if (this.stalled || this.closed) return
    this.stalled = this.waitingForKey = true
    for (const { picture } of this.writes) if (!picture.started) picture.dropped = true
    this.report(Math.max(this.pending, this.buffered()), true, this.startedSeq)
  }

  private check(): void {
    if (this.closed) return
    const first = this.writes.values().next().value?.picture
    const left = first ? this.budget.wait - (performance.now() - first.since) : 0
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
