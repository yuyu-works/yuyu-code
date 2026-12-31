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
import { HEADER, MAX_FRAME } from './packet'
import { matchesConfig, VideoPackets } from './picture'
import type { MediaLimits } from './rate'
import { MediaSender } from './sender'
import { MediaTicks } from './ticks'

interface HostOptions {
  writeVideo(bytes: Uint8Array): void
  picture?(bytes: number): void
  target(rate: MediaLimits | null): void
  requestKey(): void
  limits?: MediaLimits
  clock?: MediaClock
  side?(data: Uint8Array): void
  back?(reason: BackReason): void
}

export class MediaHost {
  private readonly clock: MediaClock
  private readonly ticks: MediaTicks
  private packets = new VideoPackets()
  private line?: MediaLine
  private sender?: MediaSender
  private closed = false
  private openedAt = 0
  private route: 'video' | 'media' | 'returning' = 'video'
  private limits?: MediaLimits
  private last?: MediaLimits
  private updated = 0
  private cancelKey?: () => void
  private config?: { displayIndex: number; width: number; height: number; bytes: Uint8Array }
  private pendingConfig?: Uint8Array

  constructor(private readonly options: HostOptions) {
    this.clock = options.clock ?? systemClock
    this.limits = options.limits
    this.ticks = new MediaTicks(this.clock, 3, () => this.tick())
  }

  get onMedia(): boolean {
    return !this.closed && this.route === 'media'
  }

  connect(stream: MediaStream, connection: MediaConnection): void {
    if (this.closed) return void stream.cancel().catch(() => {})
    if (this.line) {
      this.line.close()
      this.fallback()
    }
    const line = new MediaLine(
      connection,
      {
        open: () => {
          this.openedAt = this.clock.now()
          this.sender = new MediaSender({
            now: () => this.clock.now(),
            random: () => this.clock.random(),
            send: (p) => {
              if (line.send(p) && p.length > HEADER) this.options.picture?.(p.length)
            },
          })
          if (this.limits) this.sender.setLimits(this.limits)
          this.ticks.wake()
        },
        side: this.options.side,
        packet: (bytes) => {
          const sender = this.sender
          if (!sender) return
          sender.receive(bytes)
          if (sender.queuedMs) this.ticks.wake()
          this.update()
        },
        back: (reason) => {
          this.fallback()
          this.options.back?.(reason)
        },
      },
      this.clock,
    )
    this.line = line
    line.start('host', stream)
  }

  sendSide(data: Uint8Array): boolean {
    return this.line?.sendSide(data) ?? false
  }

  setLimits(limits: MediaLimits): void {
    this.limits = limits
    this.sender?.setLimits(limits)
    this.update()
  }

  discardPictures(): void {
    this.clearKey()
    this.config = this.pendingConfig = undefined
    this.packets = new VideoPackets()
    this.sender?.discardPictures()
  }

  /** Feed the bytes from main before writing to rd/video. False ends a malformed stream. */
  video(chunk: Uint8Array): boolean {
    if (this.closed) return false
    if (!this.packets.push(chunk, (bytes, p) => this.picture(bytes, p))) {
      this.close()
      return false
    }
    return true
  }

  private picture(bytes: Uint8Array, packet: RemoteDesktopVideoPacket): void {
    if (this.closed) return
    const config =
      packet.kind === 'key' && this.config && matchesConfig(this.config, packet)
        ? this.config.bytes
        : undefined
    const pending = this.pendingConfig
    this.pendingConfig = undefined
    // Only a matching key can take its config off the reliable stream.
    if (pending && !config) {
      this.options.writeVideo(pending)
      if (this.closed) return
    }
    if (packet.kind === 'config') {
      const { displayIndex, width, height } = packet
      this.config = { displayIndex, width, height, bytes: new Uint8Array(bytes) }
      if (this.route === 'video') {
        if (this.line) this.pendingConfig = this.config.bytes
        else this.options.writeVideo(bytes)
      }
      return
    }
    // A JPEG can restart reliable video immediately, even during fallback.
    if (this.route === 'media' && packet.kind === 'jpeg') this.line?.back('failed')
    if (this.route === 'media' && packet.kind === 'key' && !config) {
      this.line?.back('failed')
      return
    }
    const sender = this.sender
    if (sender && this.last && (this.route === 'media' || config)) {
      // Keep a cached config with replacement keys, even when capture omitted a repeat.
      const frame = config ? Buffer.concat([config, bytes]) : bytes
      if (frame.length > MAX_FRAME) {
        this.line?.back('failed')
      } else if (sender.enqueue(frame, this.clock.now())) {
        this.route = 'media'
        this.ticks.wake()
        this.update()
        return
      } else if (this.route === 'media') {
        this.update()
        return
      }
    }
    if (this.route === 'returning') {
      if (!config && packet.kind !== 'jpeg') return
      this.route = 'video'
      this.clearKey()
      if (config) this.options.writeVideo(config)
    } else if (pending && config) this.options.writeVideo(config)
    if (!this.closed) this.options.writeVideo(bytes)
  }

  private tick(): boolean {
    const sender = this.sender
    if (!sender) return false
    if (this.clock.now() - (sender.lastReceived ?? this.openedAt) >= MEDIA_SILENCE_MS) {
      this.line?.back('silent')
      return false
    }
    sender.tick()
    this.update()
    return sender.queuedMs > 0 || sender.probing
  }

  private update(): void {
    const sender = this.sender
    if (!sender || sender.lastReceived === null || this.closed) return
    const now = this.clock.now()
    const { bps, fps, key } = sender.target
    const last = this.last
    const pause =
      now - sender.lastReceived >= 1000 ||
      (last?.fps === 0 ? sender.queuedMs >= 40 : sender.queuedMs > 120)
    const target = { bps, fps: pause ? 0 : fps }
    if (
      !last ||
      (pause && last.fps !== 0) ||
      (now - this.updated >= 50 &&
        (last.fps !== target.fps || Math.abs(last.bps - bps) >= last.bps * 0.05))
    ) {
      this.updated = now
      this.last = target
      this.options.target(target)
    }
    if (!key) this.clearKey()
    else if (!pause && this.sender === sender) this.askKey()
  }

  private askKey(): void {
    if (this.closed || this.cancelKey) return
    this.cancelKey = this.clock.after(500, () => {
      this.cancelKey = undefined
      if (this.route === 'returning' || (this.sender?.target.key && this.last?.fps)) this.askKey()
    })
    this.options.requestKey()
  }

  private clearKey(): void {
    this.cancelKey?.()
    this.cancelKey = undefined
  }

  private fallback(): void {
    this.line = undefined
    this.sender = undefined
    this.ticks.stop()
    if (!this.last) return
    this.last = undefined
    this.clearKey()
    if (this.route === 'media') this.route = 'returning'
    this.options.target(null)
    this.askKey()
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.clearKey()
    this.ticks.stop()
    this.line?.close()
    this.line = undefined
    this.sender = undefined
    this.config = undefined
    this.pendingConfig = undefined
  }
}
