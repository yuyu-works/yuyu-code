import { FILE_CAPABILITY } from './remote-desktop-files'
import { CLIP_CHANNEL, CLIP_WINDOW, IMAGE_CAPABILITY } from './remote-desktop-clip'
import { REMOTE_DESKTOP_ID, type RemoteDesktopHostToViewerControl } from './remote-desktop'
import type { MuxStream } from './remote/stream-mux'

export type ClipEvent = {
  type: 'clip'
  viewerId: string
  open?: boolean
  files?: boolean
  data?: Uint8Array
}

export type ClipWrite = (viewerId: string, data: Uint8Array) => Promise<void>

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
          if (!this.closed) this.emit({ type: 'clip', viewerId: this.id, data })
        })
        stream.onClose(() => this.close())
        stream.onEnd?.(() => this.close())
      })
      .catch(() => this.close())
  }
  async write(id: string, data: Uint8Array): Promise<void> {
    if (
      !this.stream ||
      this.closed ||
      this.id !== id ||
      !(data instanceof Uint8Array) ||
      data.length > 65552
    )
      throw new Error('Clipboard stream unavailable')
    try {
      await this.stream.write(data)
    } catch (error) {
      this.close()
      throw error
    }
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
