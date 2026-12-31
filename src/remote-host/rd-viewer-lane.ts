// One viewer the host has for a Remote Desktop window here: its control and picture streams on one
// connection. A window that moves to a better connection has a second one for a moment.

import type { PortError } from '@shared/port-rpc'
import {
  REMOTE_DESKTOP_CONTROL_CHANNEL,
  REMOTE_DESKTOP_MEDIA_FEATURE,
  REMOTE_DESKTOP_ID,
  REMOTE_DESKTOP_VIDEO_CHANNEL,
  RemoteDesktopControlDecoder,
  RemoteDesktopVideoStreamDecoder,
  type RemoteDesktopHostToViewerControl,
  type RemoteDesktopOpenParams,
  type RemoteDesktopVideoPacket,
  type RemoteDesktopViewerToHostControl,
} from '@shared/remote-desktop'
import { CursorGate, InputCopies } from '@shared/remote-desktop-copies'
import type { CursorState } from '@shared/remote-desktop-cursor'
import { MoveWriter } from '@shared/remote-desktop-moves'
import { remoteDesktopClosedFor } from '@shared/remote-desktop-comeback'
import type { MuxStream } from '@shared/remote/stream-mux'
import { MEDIA_CHANNEL, systemClock, type MediaConnection, type BackReason } from './rd-media/line'
import { MediaViewer } from './rd-media/viewer'
import { mediaRoute } from './rd-media-route'
import type { ClientDataLane } from './data-lane'

export type ViewerLane = Pick<ClientDataLane, 'routeKind' | 'closed' | 'openStream' | 'answers'> & {
  welcome?: { features: readonly string[]; protocol?: number }
  readonly received?: number
  markDraining?(): void
}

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
  private readonly moves = new MoveWriter()
  private control: MuxStream | null = null
  private video: MuxStream | null = null
  private over = false
  private readonly ending = new AbortController()
  private readonly media?: MediaViewer
  private readonly inputs?: InputCopies
  private readonly cursors?: CursorGate
  private readingVideo = false
  private switched?: (path: 'direct' | 'node') => void
  private back?: (reason: BackReason) => void
  private lastAck?: number
  /** What was said before the control stream was there. */
  private readonly unsent: RemoteDesktopViewerToHostControl[] = []
  private holder?: string | null
  private grant?: { changed(holder: string | null): boolean; cancel(): void }
  private barrier = FIRST_BARRIER
  private readonly barriers = new Map<number, (answered: boolean) => void>()

  constructor(
    readonly id: string,
    readonly lane: ViewerLane,
    private readonly events: HostViewerEvents,
    private readonly connection?: MediaConnection | null,
  ) {
    if (
      connection &&
      (mediaRoute(lane.routeKind) || lane.routeKind === 'rd-relay') &&
      lane.welcome?.features.includes(REMOTE_DESKTOP_MEDIA_FEATURE)
    ) {
      this.inputs = new InputCopies(systemClock, (data) => this.media?.sendSide(data))
      this.cursors = new CursorGate()
      this.media = new MediaViewer({
        open: () => this.inputs?.setOpen(true),
        side: (data) => {
          const cursor = this.cursors?.copy(data)
          if (cursor && !this.over) this.showCursor(cursor)
        },
        show: (packet) => {
          // MediaViewer.video delivers synchronously. Only the track can show a picture outside it.
          if (!this.readingVideo && this.switched) {
            this.lastAck = -Infinity
            this.switched(this.media?.viaNode ? 'node' : 'direct')
            this.switched = undefined
          }
          this.events.packet(packet)
        },
        back: (reason) => {
          this.inputs?.setOpen(false)
          this.back?.(reason)
        },
      })
    }
  }

  get supportsMedia(): boolean {
    return !!this.media
  }

  get signal(): AbortSignal {
    return this.ending.signal
  }

  async openMedia(switched: (path: 'direct' | 'node') => void): Promise<BackReason> {
    if (!this.media || !this.connection || this.closed) return 'closed'
    const media = this.media
    const connection = this.connection
    try {
      const stream = await this.lane.openStream(
        { kind: 'plugin', pluginId: REMOTE_DESKTOP_ID, channel: MEDIA_CHANNEL },
        { viewerId: this.id },
        { signal: this.signal, initWindow: 262_144 },
      )
      if (this.closed) {
        void stream.cancel().catch(() => {})
        return 'closed'
      }
      return new Promise<BackReason>((resolve) => {
        this.switched = switched
        this.back = (reason) => {
          this.switched = undefined
          this.back = undefined
          this.lastAck = undefined
          resolve(reason)
        }
        media.connect(stream, connection)
      })
    } catch {
      return 'failed'
    }
  }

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
        pluginId: REMOTE_DESKTOP_ID,
        channel: REMOTE_DESKTOP_CONTROL_CHANNEL,
      },
      { viewerId: this.id, ...params, ...(this.media ? { media: true } : {}) },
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
        pluginId: REMOTE_DESKTOP_ID,
        channel: REMOTE_DESKTOP_VIDEO_CHANNEL,
      },
      { viewerId: this.id, ...(this.media ? { media: true } : {}) },
      { signal, initWindow: 1_048_576 },
    )
    if (this.over) return void stream.cancel().catch(() => {})
    this.video = stream
    const decoder = new RemoteDesktopVideoStreamDecoder()
    stream.onData((chunk) => {
      stream.consume(chunk.byteLength)
      const decoded = decoder.push(chunk)
      if (!decoded.ok) return this.events.warn(`Invalid rd/video packet: ${decoded.message}`)
      for (const packet of decoded.packets) {
        if (this.over) break
        if (this.media) {
          this.readingVideo = true
          try {
            this.media.video(packet)
          } finally {
            this.readingVideo = false
          }
        } else this.events.packet(packet)
      }
    })
    stream.onClose((error) => this.end(error))
  }

  write(message: RemoteDesktopViewerToHostControl): void {
    if (message.type === 'session.setMode' && message.mode === 'view') this.grant?.cancel()
    if (message.type === 'video.pause') this.media?.setHidden(message.paused)
    if (message.type === 'video.ack' && this.lastAck !== undefined) {
      const now = performance.now()
      if (message.decodeMs === undefined || now - this.lastAck < 500) return
      this.lastAck = now
    }
    if (!this.control) {
      if (this.unsent.length < MAX_UNSENT) this.unsent.push(message)
      return
    }
    if (this.control.closed) return
    this.moves.control(this.control, this.inputs?.take(message) ?? message)
  }

  /** Recovering from a lost route never displaces another controller. */
  requestControl(within: number, returningFrom?: string): Promise<boolean> {
    if (this.closed) return Promise.resolve(false)
    return new Promise((resolve) => {
      let retry: ReturnType<typeof setInterval> | undefined
      const done = (ok: boolean) => {
        clearTimeout(timer)
        clearInterval(retry)
        this.grant = undefined
        resolve(ok)
      }
      const timer = setTimeout(() => done(false), within)
      const request = () => this.write({ type: 'session.setMode', mode: 'control' })
      let requestRead = false
      const grant = {
        cancel: () => done(false),
        changed: (holder: string | null) => {
          if (holder === this.id) done(true)
          else if (returningFrom && !holder && this.holder === returningFrom) {
            clearInterval(retry)
            if (requestRead) request()
            return true
          } else if (returningFrom && holder !== returningFrom) done(false)
          return false
        },
      }
      this.grant = grant
      if (!returningFrom) return this.write({ type: 'session.takeOver' })
      request()
      // An unchanged controller gets no mode notification. The ordered reply confirms that
      // prior changes have arrived. Once demoted, only a new grant can authorize input.
      void this.readUp(within).then((answered) => {
        if (!answered || this.grant !== grant) return
        requestRead = true
        if (this.holder === this.id) done(true)
        else if (this.holder === null) request()
        // Older hosts silently release the lost viewer. Keep the original deadline.
        else if (this.holder === returningFrom) {
          retry = setInterval(() => {
            if (this.holder === returningFrom) request()
            else clearInterval(retry)
          }, 400)
        }
      })
    })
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
      this.barriers.set(id, done)
      this.write({ type: 'session.ping', id, sentAtMs: 0 })
    })
  }

  close(): void {
    if (this.over) return
    this.over = true
    this.ending.abort()
    this.grant?.cancel()
    for (const done of this.barriers.values()) done(false)
    this.inputs?.setOpen(false)
    this.media?.close()
    this.back?.('closed')
    this.moves.clear()
    for (const stream of [this.video, this.control]) {
      if (stream && !stream.closed) void stream.cancel().catch(() => {})
    }
  }

  private receive(message: RemoteDesktopHostToViewerControl): void {
    if (this.over) return
    if (message.type === 'session.pong' && message.id <= FIRST_BARRIER) {
      return this.barriers.get(message.id)?.(true)
    }
    if (message.type === 'session.ready' || message.type === 'mode.changed') {
      const holder =
        message.mode === 'control' ? this.id : (message.activeController?.viewerId ?? null)
      const released = message.type === 'mode.changed' && this.grant?.changed(holder)
      this.holder = holder
      if (released) return
    }
    if (message.type === 'cursor.image') this.cursors?.image(message.id)
    if (message.type === 'cursor.state' && this.cursors) {
      if (this.cursors.reliable(message)) this.showCursor(message)
      return
    }
    this.events.control(message)
  }

  private showCursor({ x, y, visible, shape, image }: CursorState): void {
    this.events.control({
      type: 'cursor.state',
      x,
      y,
      visible,
      shape,
      ...(image !== undefined ? { image } : {}),
    })
  }

  private end(error?: PortError): void {
    if (this.over) return
    this.close()
    const reason = remoteDesktopClosedFor(error)
    if (reason) this.events.control({ type: 'session.closed', viewerId: this.id, reason })
    else this.events.closed()
  }
}
