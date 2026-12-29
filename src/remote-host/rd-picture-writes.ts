import {
  byteToFrameKind,
  REMOTE_DESKTOP_VIDEO_HEADER_BYTES as HEADER,
} from '@shared/remote-desktop'

const MAX_WAIT_MS = 250
const MAX_PENDING = 256 * 1024
const LOW_WATER = 64 * 1024

interface Picture {
  since: number
  remaining: number
  started: boolean
  dropped: boolean
}

// The mux can be waiting for credit with an empty socket. Keep a decision per picture,
// shared by every write belonging to it, even if credit runs out halfway through.
export class PictureWrites {
  private pending = 0
  private readonly writes = new Set<{ picture: Picture }>()
  private partial?: Picture
  private timer?: ReturnType<typeof setTimeout>
  private stalled = false
  private waitingForKey = false
  private closed = false

  constructor(
    private readonly buffered: () => number,
    private readonly report: (bytes: number, stalled: boolean) => void,
  ) {}

  push(chunk: Uint8Array, write: (data: Uint8Array, start: () => boolean) => Promise<void>): void {
    // Main always holds a split header. A single chunk can end one picture and start another.
    while (chunk.length && !this.closed) {
      let picture = this.partial
      if (!picture) {
        const kind = chunk.length >= HEADER && byteToFrameKind(chunk[1]!)
        const length = kind
          ? HEADER + new DataView(chunk.buffer, chunk.byteOffset, HEADER).getUint32(20)
          : chunk.length
        // A config and its key can arrive together. Always admit one restart,
        // even when the key on its own is larger than the queue budget.
        if (
          this.pending >= MAX_PENDING ||
          (this.pending && this.pending + length > MAX_PENDING && kind === 'delta')
        )
          this.stop()
        if (!this.stalled && (kind === 'key' || kind === 'jpeg')) this.waitingForKey = false
        picture = {
          since: performance.now(),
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
        if (performance.now() - picture.since >= MAX_WAIT_MS || this.buffered() >= MAX_PENDING)
          this.stop()
        if (picture.dropped) return false
        picture.started = true
        return true
      }).then(done, done)
      this.check()
    }
  }

  private stop(): void {
    if (this.stalled || this.closed) return
    this.stalled = this.waitingForKey = true
    for (const { picture } of this.writes) if (!picture.started) picture.dropped = true
    this.report(Math.max(this.pending, this.buffered()), true)
  }

  private check(): void {
    if (this.closed) return
    const first = this.writes.values().next().value?.picture
    const left = first ? MAX_WAIT_MS - (performance.now() - first.since) : 0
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
