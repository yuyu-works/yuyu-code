import type { RemoteDesktopVideoPacket } from '@shared/remote-desktop'
import {
  MEDIA_SILENCE_MS,
  MediaLine,
  systemClock,
  type MediaClock,
  type MediaStream,
  type MediaConnection,
  type BackReason,
} from './line'
import { HEADER, newer } from './packet'
import { decodePicture, matchesConfig } from './picture'
import { MediaReceiver } from './receiver'
import { MediaTicks } from './ticks'

interface ViewerOptions {
  show(packet: RemoteDesktopVideoPacket): void
  clock?: MediaClock
  open?(): void
  side?(data: Uint8Array): void
  back?(reason: BackReason): void
}

export class MediaViewer {
  private readonly clock: MediaClock
  private readonly ticks: MediaTicks
  private line?: MediaLine
  private receiver?: MediaReceiver
  private openedAt = 0
  private closed = false
  private hidden = false
  private visibleSince = -Infinity
  private config?: RemoteDesktopVideoPacket
  private last?: number
  private source?: 'video' | 'media'

  constructor(private readonly options: ViewerOptions) {
    this.clock = options.clock ?? systemClock
    this.ticks = new MediaTicks(this.clock, 8, () => this.tick())
  }

  connect(stream: MediaStream, connection: MediaConnection): void {
    if (this.closed) return void stream.cancel().catch(() => {})
    this.disconnect()
    const line = new MediaLine(
      connection,
      {
        open: () => {
          this.openedAt = this.clock.now()
          this.receiver = new MediaReceiver({
            now: () => this.clock.now(),
            send: (p) => line.send(p),
            show: (bytes) => {
              const picture = decodePicture(bytes)
              if (picture && this.line === line)
                this.display('media', picture.frame, picture.config)
            },
          })
          this.ticks.wake()
          this.receiver.tick()
          if (this.line === line) this.options.open?.()
        },
        side: this.options.side,
        packet: (bytes) => {
          const receiver = this.receiver
          if (!receiver) return
          receiver.receive(bytes)
          if (
            this.receiver === receiver &&
            (bytes.length > HEADER || (!this.hidden && receiver.waitingSince !== null))
          )
            this.ticks.wake()
        },
        back: (reason) => {
          this.disconnect()
          this.options.back?.(reason)
        },
      },
      this.clock,
    )
    this.line = line
    line.start('viewer', stream)
  }

  sendSide(data: Uint8Array): boolean {
    return this.line?.sendSide(data) ?? false
  }

  /** Feed the existing rd/video decoder's output here before handing it to the window. */
  video(packet: RemoteDesktopVideoPacket): void {
    if (this.closed) return
    if (packet.kind === 'config') {
      this.config = packet
      return
    }
    const config = packet.kind === 'key' ? this.config : undefined
    this.config = undefined
    this.display('video', packet, config)
  }

  private display(
    source: 'video' | 'media',
    frame: RemoteDesktopVideoPacket,
    config?: RemoteDesktopVideoPacket,
  ): void {
    if (this.closed || (this.last !== undefined && !newer(frame.seq, this.last))) return
    // Config packets also consume sequence numbers. Each transport already orders deltas.
    if (frame.kind === 'delta' && source !== this.source) return
    if (config && !matchesConfig(config, frame)) return
    this.last = frame.seq
    this.source = source
    if (frame.kind === 'key' && config) this.options.show(config)
    if (!this.closed) this.options.show(frame)
  }

  get viaNode(): boolean {
    return this.line?.viaNode === true
  }

  setHidden(hidden: boolean): void {
    if (this.hidden && !hidden) {
      this.visibleSince = this.clock.now()
      if (this.receiver && this.receiver.waitingSince !== null) this.ticks.wake()
    }
    this.hidden = hidden
  }

  private tick(): boolean {
    const receiver = this.receiver
    if (!receiver) return false
    const now = this.clock.now()
    if (now - (receiver.lastReceived ?? this.openedAt) >= MEDIA_SILENCE_MS)
      this.line?.back('silent')
    else if (
      !this.hidden &&
      receiver.waitingSince !== null &&
      now - Math.max(this.visibleSince, receiver.waitingSince) >= 5000
    )
      this.line?.back('stuck')
    else receiver.tick(this.hidden)
    return !this.hidden && receiver.waitingSince !== null
  }

  private disconnect(): void {
    this.ticks.stop()
    this.line?.close()
    this.line = undefined
    this.receiver = undefined
    if (this.source === 'media') this.source = undefined
  }

  close(): void {
    this.closed = true
    this.disconnect()
    this.config = undefined
  }
}
