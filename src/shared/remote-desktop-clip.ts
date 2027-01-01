import { parseFileOffer, type FileOffer, type ClipFileHandler } from './remote-desktop-files'
import { streamBytesForBudget, streamFrameBytes } from './remote/channel'
import { iconSize, iconType } from './image-header'

export const CLIP_CHANNEL = 'rd/clip'
export const IMAGE_CAPABILITY = 'clipboard.image'
export const IMAGE_PASTE_WAIT_MS = 8_000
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
  *push(chunk: Uint8Array): Generator<Frame> {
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

const MAX_CREDIT = 32 * 1024

export class ClipPace {
  private last = -Infinity
  private credit = 0
  private run = 0
  picture(bytes: number): void {
    const now = performance.now()
    if (now - this.last > 300) {
      this.credit = 0
      this.run++
    }
    this.last = now
    // Leave room for extra padding when stream credit splits a clipboard frame.
    this.credit = Math.min(MAX_CREDIT, this.credit + (bytes * 2) / 5)
  }
  /** How much may be sent now. `undo` gives its credit back when none of it was. */
  async take(
    limit: number,
    current: () => boolean,
  ): Promise<{ bytes: number; undo(): void } | undefined> {
    while (current()) {
      await new Promise<void>((resolve) => setTimeout(resolve, 2))
      if (performance.now() - this.last > 300) return { bytes: limit, undo() {} }
      const bytes = Math.min(limit, streamBytesForBudget(this.credit) - HEADER)
      const cost = streamFrameBytes(bytes + HEADER)
      if (cost > this.credit) continue
      this.credit -= cost
      const { run } = this
      return {
        bytes,
        undo: () => {
          // A pause in the picture has cleared that credit already.
          if (run === this.run) this.credit = Math.min(MAX_CREDIT, this.credit + cost)
        },
      }
    }
    return undefined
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
  files?: ClipFileHandler
  /** Gives false for a frame that was withdrawn before any of it was sent. */
  write(bytes: Uint8Array): Promise<false | void>
  image(bytes: Uint8Array, offer: IncomingClip): Promise<void>
  /** The viewer supplies odd IDs across lanes. The host uses even IDs. */
  nextId?(): number
  offered?(id: number, kind: 'image' | 'files'): void
  ended?(id: number): void
  sequence?(id: number): Promise<number | null>
  aim?(id: number): void
  waitForReceipt?: boolean
  active?(): boolean
  progress?(fraction: number | null): void
  large?(): void
  pace?: ClipPace
  failed?(): void
}

export class ClipTransfer {
  private readonly decoder = new ClipDecoder()
  private incoming?: Transfer
  private outgoing?: Transfer
  private following?: Transfer
  private files?: { id: number; incoming: boolean }
  private next = 0
  private idle?: ReturnType<typeof setTimeout>
  private committing?: AbortController
  private closed = false
  constructor(private readonly options: ClipOptions) {}
  private active(): boolean {
    return !this.closed && (this.options.active?.() ?? true)
  }
  offerFiles(offer: FileOffer, paste: boolean, begin: (id: number) => void): void {
    if (!this.active() || !this.options.files || !parseFileOffer(offer)) return
    this.cancel()
    const id = this.nextId()
    this.files = { id, incoming: false }
    begin(id)
    if (this.files?.id !== id || !this.active()) return
    this.send(
      clipFrame(
        OFFER,
        id,
        Math.min(offer.total, 0xffffffff),
        new TextEncoder().encode(JSON.stringify(offer)),
        paste,
      ),
    )
  }
  wantFiles(id: number): void {
    if (this.active() && this.files?.incoming && this.files.id === id)
      this.send(clipFrame(WANT, id))
  }
  filesDone(id: number): void {
    if (this.files?.id === id) this.files = undefined
  }
  private nextId(): number {
    return this.options.nextId?.() ?? (this.next = (this.next + 2) >>> 0 || 2)
  }
  get sending(): Uint8Array | undefined {
    return this.following?.bytes ?? this.outgoing?.bytes
  }
  offer(bytes: Uint8Array, paste = false, consecutive = false): number | undefined {
    if (!this.active()) return
    const image = imageInfo(bytes)
    if (!image || image === 'large') {
      if (image === 'large') this.options.large?.()
      return
    }
    // Mark the next paste on the control stream now. The other end can only receive
    // one image at a time, so do not replace its unfinished write with another offer.
    const defer = consecutive && paste && this.outgoing?.paste && this.options.waitForReceipt
    if (!defer) this.cancel()
    const id = this.nextId()
    const item = { id, bytes, offset: 0, paste, image }
    if (defer) {
      if (this.following) this.send(clipFrame(CANCEL, this.following.id))
      this.following = item
      this.options.aim?.(id)
      return id
    }
    this.startImage(item, paste)
    return this.outgoing === item ? id : undefined
  }
  private startImage(item: Transfer, aim: boolean): void {
    const { id, bytes, paste, image } = item
    this.outgoing = item
    this.progress(0)
    if (this.outgoing?.id !== id || !this.active()) return
    if (aim) this.options.aim?.(id)
    this.send(
      clipFrame(OFFER, id, bytes.length, new TextEncoder().encode(JSON.stringify(image)), paste),
    )
  }
  read(chunk: Uint8Array): void {
    if (this.closed) return
    try {
      for (const frame of this.decoder.push(chunk)) {
        if (frame.kind !== CANCEL && !this.active()) {
          this.cancel()
          if (frame.kind === OFFER) this.decline(frame.id)
          continue
        }
        this.receive(frame)
      }
    } catch {
      this.fail()
    }
  }
  private decline(id: number): void {
    this.options.ended?.(id)
    this.send(clipFrame(CANCEL, id))
  }
  private receive({ kind, id, value, data, paste }: Frame): void {
    if (kind === OFFER) {
      this.cancel()
      let image: ClipImage
      try {
        image = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)) as ClipImage
      } catch {
        this.options.ended?.(id)
        return
      }
      if (image?.kind !== 'image') {
        const offer = parseFileOffer(image)
        if (offer && this.options.files && Math.min(offer.total, 0xffffffff) === value) {
          this.options.offered?.(id, 'files')
          this.files = { id, incoming: true }
          this.options.files.offered(offer, id, paste)
        } else this.options.ended?.(id)
        return
      }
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
        this.decline(id)
        return
      }
      this.options.offered?.(id, 'image')
      const item: Transfer = { id, offset: 0, bytes: new Uint8Array(value), paste, image }
      this.incoming = item
      const want = (stamp: number | null) => {
        if (this.incoming !== item || !this.active()) return
        item.stamp = stamp
        this.send(clipFrame(WANT, id))
      }
      this.progress(0)
      if (this.options.sequence) void this.options.sequence(id).then(want, () => want(null))
      else want(null)
      return
    }
    if (kind === CANCEL) {
      if (this.incoming?.id === id || this.outgoing?.id === id || this.files?.id === id)
        this.clear()
      else this.options.ended?.(id)
      return
    }
    if (kind === WANT) {
      if (this.files?.id === id && !this.files.incoming) this.options.files?.want(id)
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
      const piece = await pace.take(Math.min(PART, item.bytes.length - at), current)
      if (!piece) return
      const end = at + piece.bytes
      const sent =
        current() &&
        (await this.options.write(clipFrame(CONTENT, item.id, at, item.bytes.subarray(at, end))))
      if (sent === false) piece.undo()
      if (!current()) return
      at = end
      item.offset = at
      this.renew()
      this.options.progress?.(at / item.bytes.length)
    }
    if (current() && !this.options.waitForReceipt) this.clear()
  }
  receipt(id: number): boolean {
    if (this.outgoing?.id !== id) return false
    const next = this.following
    this.following = undefined
    this.clear()
    if (next && this.active()) this.startImage(next, false)
    return true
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
    if (this.following && !this.closed) this.send(clipFrame(CANCEL, this.following.id))
    this.following = undefined
    const notify = this.incoming || this.outgoing
    if (this.incoming) this.options.ended?.(this.incoming.id)
    this.incoming = this.outgoing = undefined
    const files = this.files
    this.files = undefined
    clearTimeout(this.idle)
    this.idle = undefined
    const committing = this.committing
    this.committing = undefined
    committing?.abort()
    if (notify) this.options.progress?.(null)
    if (files) this.options.files?.cancel(files.id)
  }
  cancel(): void {
    // A stale file ID must not send a cancellation ahead of its final control message.
    if (this.files && this.options.files?.activeBatch === false) this.files = undefined
    const item = this.incoming ?? this.outgoing ?? this.files
    this.clear()
    if (item && !this.closed) this.send(clipFrame(CANCEL, item.id))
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
