import { iconSize, iconType } from './image-header'

export const CLIP_CHANNEL = 'rd/clip'
export const IMAGE_CAPABILITY = 'clipboard.image'
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_PIXELS = 40_000_000
const HEADER = 16
const OFFER = 1,
  WANT = 2,
  CONTENT = 3,
  CANCEL = 4
const PART = 8 * 1024 - 128
export const CLIP_WINDOW = 32 * 1024

export interface ClipImage {
  kind: 'image'
  mime: 'image/png' | 'image/jpeg'
  width: number
  height: number
}

export function imageInfo(bytes: Uint8Array): ClipImage | 'large' | null {
  if (bytes.length > MAX_IMAGE_BYTES) return 'large'
  const mime = iconType(bytes)
  if (mime !== 'image/png' && mime !== 'image/jpeg') return null
  const size = iconSize(bytes, mime)
  if (!size) return null
  if (size.width * size.height > MAX_PIXELS) return 'large'
  return { kind: 'image', mime, ...size }
}

interface Frame {
  kind: number
  id: number
  value: number
  paste: boolean
  data: Uint8Array
}

export function clipFrame(
  kind: number,
  id: number,
  value = 0,
  data: Uint8Array = new Uint8Array(),
  paste = false,
): Uint8Array {
  const bytes = new Uint8Array(HEADER + data.length)
  const head = new DataView(bytes.buffer)
  head.setUint8(0, 1)
  head.setUint8(1, kind)
  head.setUint16(2, paste ? 1 : 0)
  head.setUint32(4, id)
  head.setUint32(8, value)
  head.setUint32(12, data.length)
  bytes.set(data, HEADER)
  return bytes
}

/** Bound allocation before waiting for any payload, even with a byte at a time. */
export class ClipDecoder {
  private readonly head = new DataView(new ArrayBuffer(HEADER))
  private offset = 0
  private data: Uint8Array = new Uint8Array();
  *push(chunk: Uint8Array, partial?: (id: number, offset: number) => void): Generator<Frame> {
    let at = 0
    while (at < chunk.length) {
      const h = this.head
      if (this.offset < HEADER) {
        const take = Math.min(chunk.length - at, HEADER - this.offset)
        new Uint8Array(h.buffer).set(chunk.subarray(at, at + take), this.offset)
        this.offset += take
        at += take
        if (this.offset < HEADER) break
        const kind = h.getUint8(1),
          flags = h.getUint16(2),
          length = h.getUint32(12)
        if (
          h.getUint8(0) !== 1 ||
          kind < 1 ||
          kind > 4 ||
          flags > (kind === OFFER ? 1 : 0) ||
          (kind === OFFER
            ? length > 4096 || !length
            : kind === CONTENT
              ? length > 65536 || !length
              : length !== 0 || h.getUint32(8) !== 0)
        )
          throw new Error('Invalid clipboard frame')
        this.data = new Uint8Array(length)
      }
      const take = Math.min(chunk.length - at, HEADER + this.data.length - this.offset)
      this.data.set(chunk.subarray(at, at + take), this.offset - HEADER)
      at += take
      this.offset += take
      if (take && this.offset < HEADER + this.data.length && h.getUint8(1) === CONTENT)
        partial?.(h.getUint32(4), h.getUint32(8))
      if (this.offset === HEADER + this.data.length) {
        this.offset = 0
        yield {
          kind: h.getUint8(1),
          paste: h.getUint16(2) === 1,
          id: h.getUint32(4),
          value: h.getUint32(8),
          data: this.data,
        }
      }
    }
  }
}

export class ClipPace {
  private last = -Infinity
  private credit = 0
  picture(bytes: number): void {
    const now = performance.now()
    if (now - this.last > 300) this.credit = 0
    this.last = now
    // Seven picture bytes buy three clipboard bytes, with at most a small burst.
    this.credit = Math.min(32 * 1024, this.credit + (bytes * 3) / 7)
  }
  allow(bytes: number): boolean {
    if (performance.now() - this.last > 300) return true
    if (bytes > this.credit) return false
    this.credit -= bytes
    return true
  }
  async take(limit: number, current: () => boolean): Promise<number> {
    while (current()) {
      await new Promise<void>((resolve) => setTimeout(resolve, 2))
      if (performance.now() - this.last > 300) return limit
      const bytes = Math.min(limit, Math.floor(this.credit) - HEADER)
      if (bytes >= Math.min(256, limit) && this.allow(bytes + HEADER)) return bytes
    }
    return 0
  }
}

interface Transfer {
  id: number
  bytes: Uint8Array
  offset: number
  paste: boolean
  image: ClipImage
  stamp?: number | null
}
export interface IncomingClip {
  stamp: number | null
  id: number
  paste: boolean
  current(): boolean
  signal: AbortSignal
}

interface ClipOptions {
  write(bytes: Uint8Array, localOnly?: boolean): Promise<void>
  image(bytes: Uint8Array, offer: IncomingClip): Promise<void>
  nextId?(): number
  offered?(id: number): void
  sequence?(): Promise<number | null>
  aim?(id: number): void
  waitForReceipt?: boolean
  active?(): boolean
  progress?(fraction: number | null): void
  large?(): void
  pace?: ClipPace
  failed?(): void
}

export class ClipTransfer {
  private decoder = new ClipDecoder()
  private withdrawn?: Promise<void>
  reopened(): void {
    this.decoder = new ClipDecoder()
  }
  /** A prefix of the current content frame actually left the transport. */
  sent(id: number): void {
    if (this.outgoing?.id === id) this.renew()
  }
  private incoming?: Transfer
  private outgoing?: Transfer
  private next = 0
  private idle?: ReturnType<typeof setTimeout>
  private committing?: AbortController
  private closed = false
  constructor(private readonly options: ClipOptions) {}
  private active(): boolean {
    return !this.closed && (this.options.active?.() ?? true)
  }
  get sending(): Uint8Array | undefined {
    return this.outgoing?.bytes
  }
  offer(bytes: Uint8Array, paste = false): number | undefined {
    if (!this.active()) return
    const image = imageInfo(bytes)
    if (!image || image === 'large') {
      if (image === 'large') this.options.large?.()
      return
    }
    this.cancel()
    const id = this.options.nextId?.() ?? (this.next = (this.next + 1) >>> 0)
    const item = (this.outgoing = { id, bytes, offset: 0, paste, image })
    this.progress(0)
    const begin = () => {
      if (this.outgoing !== item || !this.active()) return
      this.options.aim?.(id)
      this.send(
        clipFrame(OFFER, id, bytes.length, new TextEncoder().encode(JSON.stringify(image)), paste),
      )
    }
    // A withdrawn prefix may need a fresh stream before even the target can be sent.
    if (this.withdrawn) void this.withdrawn.then(begin)
    else begin()
    return id
  }
  read(chunk: Uint8Array): void {
    if (this.closed) return
    try {
      for (const frame of this.decoder.push(chunk, (id, offset) => {
        if (this.incoming?.id === id && this.incoming.offset === offset) this.renew()
      })) {
        if (!this.active()) {
          this.cancel()
          if (frame.kind === OFFER) this.send(clipFrame(CANCEL, frame.id))
          continue
        }
        this.receive(frame)
      }
    } catch {
      this.fail()
    }
  }
  private receive({ kind, id, value, data, paste }: Frame): void {
    if (kind === OFFER) {
      this.cancel()
      let image: ClipImage
      try {
        image = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)) as ClipImage
      } catch {
        return
      }
      if (image?.kind !== 'image') return
      const { width, height, mime } = image
      if (
        (mime !== 'image/png' && mime !== 'image/jpeg') ||
        !Number.isInteger(width) ||
        !Number.isInteger(height) ||
        width <= 0 ||
        height <= 0 ||
        value === 0 ||
        width * height > MAX_PIXELS ||
        value > MAX_IMAGE_BYTES
      ) {
        this.send(clipFrame(CANCEL, id))
        return
      }
      this.options.offered?.(id)
      const item: Transfer = { id, offset: 0, bytes: new Uint8Array(value), paste, image }
      this.incoming = item
      const want = (stamp: number | null) => {
        if (this.incoming !== item || !this.active()) return
        item.stamp = stamp
        this.send(clipFrame(WANT, id))
      }
      this.progress(0)
      if (this.options.sequence) void this.options.sequence().then(want, () => want(null))
      else want(null)
      return
    }
    if (kind === CANCEL) {
      const out = this.outgoing
      // A number may also belong to a new paste in the other direction. Never
      // echo the peer's cancellation back across the wire.
      if (out?.id === id && out.offset !== 0 && out.offset < out.bytes.length) this.stop(true)
      else if (this.incoming?.id === id || out?.id === id) this.clear()
      return
    }
    if (kind === WANT) {
      const out = this.outgoing
      if (out?.id === id && out.offset === 0) {
        out.offset = -1
        this.renew()
        void this.transmit(out).catch(() => this.fail())
      }
      return
    }
    const item = this.incoming
    if (item?.id !== id || item.stamp === undefined) return
    if (item.offset !== value || value + data.length > item.bytes.length) return this.cancel()
    item.bytes.set(data, value)
    item.offset += data.length
    this.progress(item.offset / item.bytes.length)
    // A progress callback can synchronously switch displays or cancel this transfer.
    if (this.incoming !== item || item.offset !== item.bytes.length) return
    clearTimeout(this.idle)
    const info = imageInfo(item.bytes)
    if (
      !info ||
      info === 'large' ||
      info.mime !== item.image.mime ||
      info.width !== item.image.width ||
      info.height !== item.image.height
    )
      return this.cancel()
    const current = () => this.incoming === item && this.active()
    this.committing = new AbortController()
    void this.options
      .image(item.bytes, {
        id,
        stamp: item.stamp,
        paste: item.paste,
        current,
        signal: this.committing.signal,
      })
      .then(
        () => {
          if (current()) this.clear()
        },
        () => {
          if (current()) this.cancel()
        },
      )
  }
  private async transmit(item: Transfer): Promise<void> {
    const current = () => this.outgoing === item && this.active()
    const pace = this.options.pace ?? this.unpaced
    for (let at = 0; at < item.bytes.length;) {
      const length = await pace.take(Math.min(PART, item.bytes.length - at), current)
      if (!current() || !length) return
      await this.options.write(
        clipFrame(CONTENT, item.id, at, item.bytes.subarray(at, at + length)),
      )
      if (!current()) return
      at += length
      item.offset = at
      this.renew()
      this.options.progress?.(at / item.bytes.length)
    }
    if (current() && !this.options.waitForReceipt) this.clear()
  }
  receipt(id: number): void {
    if (this.outgoing?.id === id) this.clear()
  }
  private readonly unpaced = new ClipPace()
  private send(bytes: Uint8Array): void {
    void this.options.write(bytes).catch(() => this.fail())
  }
  private renew(): void {
    clearTimeout(this.idle)
    this.idle = setTimeout(() => this.cancel(), 30_000)
  }
  private progress(fraction: number): void {
    this.renew()
    this.options.progress?.(fraction)
  }
  private clear(): void {
    const notify = this.incoming || this.outgoing
    this.incoming = this.outgoing = undefined
    clearTimeout(this.idle)
    this.idle = undefined
    const committing = this.committing
    this.committing = undefined
    committing?.abort()
    if (notify) this.options.progress?.(null)
  }
  cancel(): void {
    this.stop(false)
  }
  private stop(localOnly: boolean): void {
    const item = this.incoming ?? this.outgoing
    this.clear()
    if (item && !this.closed) {
      const done = this.options
        .write(clipFrame(CANCEL, item.id), localOnly)
        .catch(() => this.fail())
      this.withdrawn = done
      void done.then(() => {
        if (this.withdrawn === done) this.withdrawn = undefined
      })
    }
  }
  close(): void {
    this.closed = true
    this.clear()
  }
  private fail(): void {
    if (this.closed) return
    this.close()
    this.options.failed?.()
  }
}
