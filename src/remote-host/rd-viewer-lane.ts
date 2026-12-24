// One viewer the host has for a Remote Desktop window here: its control and picture streams on one
// connection. A window that moves to a better connection has a second one for a moment.

import { REMOTE_DESKTOP_PLUGIN_ID } from '@shared/native-plugins'
import type { PortError } from '@shared/port-rpc'
import {
  encodeRemoteDesktopControlMessage,
  REMOTE_DESKTOP_CONTROL_CHANNEL,
  REMOTE_DESKTOP_VIDEO_CHANNEL,
  RemoteDesktopControlDecoder,
  RemoteDesktopVideoStreamDecoder,
  type RemoteDesktopHostToViewerControl,
  type RemoteDesktopOpenParams,
  type RemoteDesktopVideoPacket,
  type RemoteDesktopViewerToHostControl,
} from '@shared/remote-desktop'
import { remoteDesktopClosedFor } from '@shared/remote-desktop-comeback'
import type { MuxStream } from '@shared/remote/stream-mux'
import type { ClientDataLane } from './data-lane'

export type ViewerLane = Pick<ClientDataLane, 'routeKind' | 'closed' | 'openStream' | 'answers'>

export interface HostViewerEvents {
  control(message: RemoteDesktopHostToViewerControl): void
  packet(packet: RemoteDesktopVideoPacket): void
  /** Either stream ended, with the connection or for no reason the host named. */
  closed(): void
  warn(message: string): void
}

/** Out of the way of the ids a window gives its own pings, which count up from 1. */
const FIRST_BARRIER = -1
const MAX_UNSENT = 128

export class HostViewer {
  private control: MuxStream | null = null
  private video: MuxStream | null = null
  private over = false
  /** What was said before the control stream was there. */
  private readonly unsent: RemoteDesktopViewerToHostControl[] = []
  private barrier = FIRST_BARRIER
  private readonly barriers = new Map<number, () => void>()

  constructor(
    readonly id: string,
    readonly lane: ViewerLane,
    private readonly events: HostViewerEvents,
  ) {}

  get closed(): boolean {
    return this.over || this.lane.closed
  }

  /** `replaces` is the window's viewer whose line broke. */
  async openControl(
    params: RemoteDesktopOpenParams & { replaces?: string },
    signal: AbortSignal,
  ): Promise<void> {
    const stream = await this.lane.openStream(
      {
        kind: 'plugin',
        pluginId: REMOTE_DESKTOP_PLUGIN_ID,
        channel: REMOTE_DESKTOP_CONTROL_CHANNEL,
      },
      { viewerId: this.id, ...params },
      { signal, initWindow: 262_144 },
    )
    if (this.over) return void stream.cancel().catch(() => {})
    this.control = stream
    const decoder = new RemoteDesktopControlDecoder()
    stream.onData((chunk) => {
      stream.consume(chunk.byteLength)
      const decoded = decoder.push(chunk)
      if (!decoded.ok) return this.events.warn(`Invalid rd/control packet: ${decoded.message}`)
      for (const message of decoded.messages) {
        if (message && typeof message === 'object') {
          this.receive(message as RemoteDesktopHostToViewerControl)
        }
      }
    })
    stream.onClose((error) => this.end(error))
    for (const message of this.unsent.splice(0)) this.write(message)
  }

  async openVideo(signal: AbortSignal): Promise<void> {
    const stream = await this.lane.openStream(
      {
        kind: 'plugin',
        pluginId: REMOTE_DESKTOP_PLUGIN_ID,
        channel: REMOTE_DESKTOP_VIDEO_CHANNEL,
      },
      { viewerId: this.id },
      { signal, initWindow: 1_048_576 },
    )
    if (this.over) return void stream.cancel().catch(() => {})
    this.video = stream
    const decoder = new RemoteDesktopVideoStreamDecoder()
    stream.onData((chunk) => {
      stream.consume(chunk.byteLength)
      const decoded = decoder.push(chunk)
      if (!decoded.ok) return this.events.warn(`Invalid rd/video packet: ${decoded.message}`)
      for (const packet of decoded.packets) if (!this.over) this.events.packet(packet)
    })
    stream.onClose((error) => this.end(error))
  }

  write(message: RemoteDesktopViewerToHostControl): void {
    if (!this.control) {
      if (this.unsent.length < MAX_UNSENT) this.unsent.push(message)
      return
    }
    if (this.control.closed) return
    try {
      void this.control.write(encodeRemoteDesktopControlMessage(message)).catch(() => {})
    } catch {
      // Ignore malformed outbound control frames.
    }
  }

  /** Whether the host has read all that was written here before, asked `within` milliseconds. */
  readUp(within: number): Promise<boolean> {
    if (this.closed) return Promise.resolve(false)
    const id = this.barrier--
    return new Promise((resolve) => {
      const done = (answered: boolean): void => {
        clearTimeout(timer)
        this.barriers.delete(id)
        resolve(answered)
      }
      const timer = setTimeout(() => done(false), within)
      this.barriers.set(id, () => done(true))
      this.write({ type: 'session.ping', id, sentAtMs: 0 })
    })
  }

  close(): void {
    if (this.over) return
    this.over = true
    for (const stream of [this.video, this.control]) {
      if (stream && !stream.closed) void stream.cancel().catch(() => {})
    }
  }

  private receive(message: RemoteDesktopHostToViewerControl): void {
    if (this.over) return
    if (message.type === 'session.pong' && message.id <= FIRST_BARRIER) {
      return this.barriers.get(message.id)?.()
    }
    this.events.control(message)
  }

  private end(error?: PortError): void {
    if (this.over) return
    this.close()
    const reason = remoteDesktopClosedFor(error)
    if (reason) this.events.control({ type: 'session.closed', viewerId: this.id, reason })
    else this.events.closed()
  }
}
