import { FILE_CAPABILITY } from './remote-desktop-files'
import { clipFrame, CLIP_CHANNEL, CLIP_WINDOW, IMAGE_CAPABILITY } from './remote-desktop-clip'
import { REMOTE_DESKTOP_ID, type RemoteDesktopHostToViewerControl } from './remote-desktop'
import type { MuxStream } from './remote/stream-mux'

export type ClipEvent = {
  type: 'clip'
  viewerId: string
  open?: boolean
  files?: boolean
  data?: Uint8Array
  /** The text with this number never left for the computer. */
  unsent?: number
}

export type ClipWrite = (viewerId: string, data: Uint8Array) => Promise<false | void>

// Both ends pass complete frames through here, including cancellation from another
// process. Keep the guard next to the mux: it may still be waiting for credit or drain.
const pending = new WeakMap<MuxStream, { id: number; stop: AbortController; started: boolean }>()

/** Gives false for a frame that was withdrawn before any of it was sent. */
export async function writeClipFrame(stream: MuxStream, bytes: Uint8Array): Promise<false | void> {
  if (bytes.length < 16) return stream.write(bytes)
  const id = new DataView(bytes.buffer, bytes.byteOffset).getUint32(4)
  if (bytes[1] === 4) {
    const old = pending.get(stream)
    // The mux serializes writes. Finish a started frame before the cancel marker.
    if (old?.id === id && !old.started) old.stop.abort()
    return stream.write(bytes)
  }
  const item = { id, stop: new AbortController(), started: false }
  pending.set(stream, item)
  const { signal } = item.stop
  let withdrawn = false
  const dequeue = () => {
    withdrawn = signal.aborted
    return (item.started = !withdrawn)
  }
  try {
    await stream.write(bytes, { signal, dequeue })
  } catch (error) {
    if (!signal.aborted) throw error
    withdrawn = true
  } finally {
    if (pending.get(stream) === item) pending.delete(stream)
  }
  if (withdrawn) return false
}

/** The host can announce its capabilities before or after video starts. */
export class ViewerClipLane {
  private supported = false
  private files = false
  private started = false
  private stream?: MuxStream
  private tried = false
  private closed = false
  constructor(
    readonly id: string,
    private readonly emit: (message: ClipEvent) => void,
    private readonly open: (
      target: { kind: 'plugin'; pluginId: string; channel: string },
      meta: { viewerId: string; v: 1 },
      initWindow: number,
    ) => Promise<MuxStream>,
  ) {}
  ready(message: RemoteDesktopHostToViewerControl): void {
    if (
      message.type === 'session.ready' &&
      message.clipboard === true &&
      Array.isArray(message.capabilities) &&
      message.capabilities.includes(IMAGE_CAPABILITY)
    ) {
      this.supported = true
      this.files = message.capabilities.includes(FILE_CAPABILITY)
      this.connect()
    }
  }
  video(): void {
    this.started = true
    this.connect()
  }
  get available(): ClipEvent {
    return { type: 'clip', viewerId: this.id, open: true, files: this.files }
  }
  get connected(): boolean {
    return !!this.stream && !this.closed
  }
  private connect(): void {
    if (!this.started || !this.supported || this.tried || this.closed) return
    this.tried = true
    void this.open(
      { kind: 'plugin', pluginId: REMOTE_DESKTOP_ID, channel: CLIP_CHANNEL },
      { viewerId: this.id, v: 1 },
      CLIP_WINDOW,
    )
      .then((stream) => {
        if (this.closed) {
          void stream.cancel().catch(() => {})
          return
        }
        this.stream = stream
        this.emit(this.available)
        stream.onData((data) => {
          stream.consume(data.length)
          if (this.stream === stream && !this.closed)
            this.emit({ type: 'clip', viewerId: this.id, data })
        })
        stream.onClose(() => this.close())
        stream.onEnd?.(() => this.close())
      })
      .catch(() => this.close())
  }
  async write(id: string, data: Uint8Array): Promise<false | void> {
    if (
      !this.stream ||
      this.closed ||
      this.id !== id ||
      !(data instanceof Uint8Array) ||
      data.length > 65552
    )
      throw new Error('Clipboard stream unavailable')
    const stream = this.stream
    try {
      return await writeClipFrame(stream, data)
    } catch (error) {
      if (this.stream !== stream) return
      this.close()
      throw error
    }
  }
  withdraw(): void {
    const frame = this.stream && pending.get(this.stream)
    if (frame) void this.write(this.id, clipFrame(4, frame.id)).catch(() => {})
  }
  close(): void {
    if (this.closed) return
    this.closed = true
    if (this.stream) {
      if (!this.stream.closed) void this.stream.cancel().catch(() => {})
      this.emit({ type: 'clip', viewerId: this.id, open: false })
      this.stream = undefined
    }
  }
}
