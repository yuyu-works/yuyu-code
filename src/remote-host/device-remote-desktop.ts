import { REMOTE_DESKTOP_AUDIO_CHANNEL as AUDIO } from '@shared/remote-desktop-audio'
// Bridges a paired remote device's `remoteDesktop.*` RPC requests and `sh.kettu.remote-desktop`
// Data Lane streams (`rd/control`, `rd/video`) to the host's `RemoteDesktopHostService` in main.

import { grantFiles } from './clipboard-files'
import { writeClipFrame } from '@shared/remote-desktop-clip-lane'
import { CLIP_CHANNEL, CLIP_WINDOW } from '@shared/remote-desktop-clip'
import { desktopReason } from '@shared/message-templates'
import { portError } from '@shared/hosts-text'
import type { PortChannel } from '@shared/port-channel'
import type { PortError } from '@shared/port-rpc'
import type { ChannelMessage } from '@shared/remote/channel'
import type { PortDevice } from '@shared/remote/device'
import {
  REMOTE_DESKTOP_ID,
  isRemoteDesktopLocalMethod,
  isRemoteDesktopMethod,
  REMOTE_DESKTOP_CONTROL_CHANNEL,
  REMOTE_DESKTOP_VIDEO_CHANNEL,
  type RemoteDesktopEvent,
} from '@shared/remote-desktop'
import type { LogFn } from '../agent-host/storage'
import type { RemoteDesktopLanePortMessage } from '../main/remote-desktop/host-service'
import { PictureWrites } from './rd-picture-writes'
import { MediaHost } from './rd-media/host'
import { MEDIA_CHANNEL, type MediaConnection } from './rd-media/line'
import { mediaDevice, mediaRoute } from './rd-media-route'
import type { DataLaneRouter, IncomingLaneRequest } from './data-lane'

const MAX_WAITING = 1024

/**
 * The longest a dedicated connection stays open for its viewer to hear why it ends. A viewer that
 * hears closes it within a round trip; a busy node takes about this long to pass the goodbye on.
 * The viewer's slot at the node stays taken meanwhile.
 */
export const FAREWELL_MS = 1_000

const unavailable = (): PortError => ({
  code: 'unavailable',
  message: 'Remote desktop is unavailable on this host',
  data: desktopReason('rd_unavailable'),
})

const tooMany = (): PortError => ({
  code: 'busy',
  message: 'Too many remote desktop requests in flight',
  data: desktopReason('rd_too_many_requests', 'too_many_requests'),
})

const forbiddenLocalOnly = (method: string): PortError => ({
  code: 'forbidden',
  message: `Method "${method}" is only allowed locally on the host computer`,
  data: { ...desktopReason('rd_local_only'), params: { method } },
})

const officialRelayRestricted = (): PortError => ({
  ...portError('restricted', 'remoteDesktop.officialRelayRestricted'),
  data: desktopReason('rd_restricted'),
})

function isRemoteDesktopFrameEvent(data: unknown): data is { event: { viewerId?: unknown } } {
  if (typeof data !== 'object' || data === null) return false
  const message = data as Record<string, unknown>
  if (message.type !== 'event') return false
  const event = message.event as Record<string, unknown> | null
  return event?.type === 'remoteDesktop.frame'
}

/** Queued and unacknowledged RPC frames keep their sequence number across a path change. */
export function withoutRemoteDesktopFrame(message: ChannelMessage): ChannelMessage {
  if (message.kind !== 'json' || !isRemoteDesktopFrameEvent(message.value)) return message
  const { viewerId } = message.value.event
  const event: RemoteDesktopEvent = {
    type: 'remoteDesktop.closed',
    viewerId: typeof viewerId === 'string' ? viewerId : '',
    reason: 'host_disconnected',
  }
  return { kind: 'json', value: { type: 'event', event } }
}

type Request = { type: 'request'; id?: unknown; method: string; params?: unknown }

/** True when `method` belongs to the `remoteDesktop.*` namespace. */
export function isRemoteDesktopRpcMethod(method: unknown): method is string {
  return isRemoteDesktopMethod(method)
}

function base64(value: unknown): string | null {
  if (value instanceof ArrayBuffer) return Buffer.from(value).toString('base64')
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64')
  }
  return null
}

/** Converts `remoteDesktop.frame.data` binary payloads to base64 strings for JSON channels. */
export function forRemoteDesktopChannel(data: unknown): unknown {
  if (typeof data !== 'object' || data === null) return data
  const message = data as Record<string, unknown>
  if (message.type === 'event') {
    const event = message.event as Record<string, unknown> | null
    if (event?.type === 'remoteDesktop.frame' && typeof event.data !== 'string') {
      const encoded = base64(event.data)
      return { ...message, event: { ...event, data: encoded ?? '' } }
    }
  }
  return data
}

export interface DeviceRemoteDesktopOptions {
  device: PortDevice
  /** Current network path of the paired device's session (`direct`, `p2p`, or `relay`). */
  via(): 'direct' | 'p2p' | 'relay'
  /**
   * Authoritative 7-way Remote Desktop gate: true when the active connection runs over a blocked
   * relay tier (`community-relay` or `main-relay`). Paid `official-relay`, `own-relay`, `p2p`,
   * `ssh`, `direct`, and `lan-direct` are permitted.
   */
  viaBlockedRelay?: () => boolean
  /** Legacy fallback used only when `viaBlockedRelay` is omitted. */
  viaOfficialRelay?: () => boolean
  /** Legacy alias for `viaBlockedRelay`; kept for callers that only report the primary relay. */
  viaMainRelay?: () => boolean
  open(device: PortDevice, via: 'direct' | 'p2p' | 'relay'): Promise<PortChannel | null>
  send(value: unknown): void
  log: LogFn
}

export class DeviceRemoteDesktop {
  private state: 'idle' | 'opening' | 'open' | 'ended' = 'idle'
  private port: PortChannel | null = null
  private generation = 0
  private readonly queued: Request[] = []
  private readonly waiting = new Set<number>()

  constructor(private readonly options: DeviceRemoteDesktopOptions) {}

  private isBlockedRelay(): boolean {
    if (this.options.viaBlockedRelay) return this.options.viaBlockedRelay() === true
    return this.options.viaOfficialRelay?.() === true || this.options.viaMainRelay?.() === true
  }

  request(request: Request): void {
    if (this.state === 'ended') return
    if (isRemoteDesktopLocalMethod(request.method)) {
      this.refuse(request.id, forbiddenLocalOnly(request.method))
      return
    }
    if (request.method === 'remoteDesktop.open' && this.isBlockedRelay()) {
      this.refuse(request.id, officialRelayRestricted())
      return
    }
    if (this.queued.length + this.waiting.size >= MAX_WAITING) {
      this.refuse(request.id, tooMany())
      return
    }
    if (this.state === 'open') {
      this.forward(request)
      return
    }
    this.queued.push(request)
    if (this.state === 'idle') void this.openPort()
  }

  /**
   * Stops any active or opening Remote Desktop session immediately when the paired device
   * moves onto a blocked relay tier (`community-relay` or `main-relay`).
   */
  movedToBlockedRelay(): void {
    if (this.state === 'open' || this.state === 'opening') {
      this.close(officialRelayRestricted())
    }
  }

  /** Legacy alias for `movedToBlockedRelay()`. */
  movedToOfficialRelay(): void {
    this.movedToBlockedRelay()
  }

  /** Legacy alias for `movedToBlockedRelay()`. */
  movedToMainRelay(): void {
    this.movedToBlockedRelay()
  }

  close(error: PortError | null): void {
    if (this.state === 'ended') return
    const port = this.port
    this.port = null
    this.generation++
    this.state = error ? 'idle' : 'ended'
    this.reset(error ?? unavailable())
    port?.close()
  }

  private async openPort(): Promise<void> {
    this.state = 'opening'
    const generation = ++this.generation
    const port = await this.options.open(this.options.device, this.options.via()).catch(() => null)
    if (generation !== this.generation) {
      port?.close()
      return
    }
    if (!port) {
      this.state = 'idle'
      this.reset(unavailable())
      return
    }
    this.port = port
    this.state = 'open'

    port.onMessage((data) => {
      if (this.port !== port) return
      const { type, id } = (data ?? {}) as Record<string, unknown>
      if ((type === 'response' || type === 'error') && typeof id === 'number') {
        this.waiting.delete(id)
      }
      if (this.isBlockedRelay() && isRemoteDesktopFrameEvent(data)) {
        return
      }
      this.options.send(forRemoteDesktopChannel(data))
    })

    port.onClose(() => {
      if (this.port !== port) return
      this.options.log(
        'info',
        `The remote desktop port of paired device ${this.options.device.id} closed`,
      )
      this.port = null
      this.state = 'idle'
      this.reset(unavailable())
    })

    for (const req of this.queued.splice(0)) this.forward(req)
  }

  private forward(request: Request): void {
    if (typeof request.id === 'number' && Number.isSafeInteger(request.id)) {
      this.waiting.add(request.id)
    }
    this.port?.send(request)
  }

  private refuse(id: unknown, error: PortError): void {
    if (typeof id === 'number') {
      this.options.send({ type: 'error', id, error })
    }
  }

  private reset(error: PortError): void {
    for (const req of this.queued.splice(0)) this.refuse(req.id, error)
    for (const id of this.waiting) this.refuse(id, error)
    this.waiting.clear()
  }
}

export type OpenRemoteDesktopLanePort = (params: {
  device: PortDevice
  via: 'direct' | 'p2p' | 'relay'
  channel: string
  rdSessionId?: string
  meta?: Record<string, unknown>
}) => Promise<PortChannel<RemoteDesktopLanePortMessage> | null>

/**
 * Authoritative 7-way Data Lane gate for Remote Desktop streams:
 * blocks `community-relay` and `main-relay`, allows `official-relay`, `own-relay`, `p2p`,
 * `ssh`, `direct`, and `lan-direct`.
 */
export function isBlockedRemoteDesktopLane(request: IncomingLaneRequest): boolean {
  if (request.acceptVia !== undefined) {
    return (
      request.acceptVia === 'rd-relay' ||
      request.acceptVia === 'community-relay' ||
      request.acceptVia === 'main-relay'
    )
  }
  return (
    request.viaCommunityRelay === true ||
    request.viaMainRelay === true ||
    request.viaOfficialRelay === true
  )
}

/**
 * Registers `sh.kettu.remote-desktop` (`rd/control` and `rd/video`) on `DataLaneRouter`,
 * forwarding raw binary frames to main's `RemoteDesktopHostService` over MessagePort with zero base64.
 */
export function bridgeRemoteDesktopDataLane(
  router: DataLaneRouter,
  openLanePort: OpenRemoteDesktopLanePort,
  log: LogFn,
  dedicated?: {
    viewerId: string
    rdSessionId: string
    media?: MediaConnection
    signal: AbortSignal
    active(): void
    /** This computer began to end the viewer: `release` or `rejected` follows in FAREWELL_MS. */
    leaving(): void
    /** A stream ended, by the device or by this computer's own side of the viewer. */
    release(by: 'device' | 'here'): void
    /** A stream was refused FAREWELL_MS ago. */
    rejected(): void
  },
  connection?: () => MediaConnection | null,
): () => void {
  const videos = new Map<string, { lane?: symbol; host: MediaHost; started?: number }>()
  const attempts = new Map<string, number[]>()
  const leaving = new AbortController()
  const mediaConnection = dedicated
    ? () => dedicated.media?.register && dedicated.media
    : connection
  const keyOf = (request: IncomingLaneRequest): string | undefined => {
    const id = request.meta?.viewerId
    if (!mediaDevice(request.device.kind) || typeof id !== 'string' || !id || id !== id.trim())
      return
    if (dedicated) {
      if (
        request.acceptVia !== 'rd-relay' ||
        request.via !== 'relay' ||
        id !== dedicated.viewerId ||
        dedicated.signal.aborted ||
        leaving.signal.aborted
      )
        return
    } else if (!mediaRoute(request.acceptVia)) return
    return JSON.stringify([request.device.id, id])
  }
  const acceptMedia = (request: IncomingLaneRequest): void => {
    const stage = `Data lane: ${request.acceptVia ?? request.via} ${MEDIA_CHANNEL}`
    const reject = (error: PortError): void => {
      log('info', `${stage} rejected (${error.code})`)
      request.reject(error)
    }
    if (!dedicated && isBlockedRemoteDesktopLane(request)) return reject(officialRelayRestricted())
    const key = keyOf(request)
    const options = mediaConnection?.()
    if (!options) return reject({ code: 'unsupported', message: 'Media unavailable' })
    const video = key ? videos.get(key) : undefined
    if (!key || !video || video.lane !== request.laneId)
      return reject({ code: 'forbidden', message: 'No matching video stream' })
    const now = performance.now()
    for (const [id, times] of attempts)
      if (now - times[times.length - 1]! >= 60_000) attempts.delete(id)
    const recent = (attempts.get(key) ?? []).filter((t) => now - t < 60_000)
    if (recent.length >= 6) return reject(tooMany())
    attempts.set(key, [...recent, now])
    const stream = request.accept({ initWindow: 262_144 })
    log('info', `${stage} accepted`)
    video.started = undefined
    video.host.connect(stream, options)
  }
  // Only a control/video pair acknowledged on this connection may add audio.
  const active = new Set<IncomingLaneRequest>()
  const paired = (request: IncomingLaneRequest) =>
    [REMOTE_DESKTOP_CONTROL_CHANNEL, REMOTE_DESKTOP_VIDEO_CHANNEL].every((channel) =>
      [...active].some(
        (peer) =>
          peer.laneId === request.laneId &&
          peer.device.id === request.device.id &&
          peer.meta?.viewerId === request.meta?.viewerId &&
          peer.target.kind === 'plugin' &&
          peer.target.channel === channel,
      ),
    )
  const optional = new Set<string>()
  let expected: string | null = REMOTE_DESKTOP_CONTROL_CHANNEL
  dedicated?.signal.addEventListener('abort', () => leaving.abort(), { once: true })
  // Main says goodbye on rd/control and closes both streams at once, on ports with no order between
  // them. The picture and input stop here at once, but the connection stays until the device, having
  // heard, closes it: releasing it drops what this computer has not encrypted yet and what the node
  // still queues, and no write here tells when the node has passed the goodbye on. The device hears
  // of no closed stream before it, since a viewer takes that for a lost connection.
  const leave = (): void => {
    if (!dedicated || leaving.signal.aborted) return
    leaving.abort()
    dedicated.leaving()
    setTimeout(() => dedicated.release('here'), FAREWELL_MS).unref?.()
  }
  // A refusal needs the same time as a goodbye, or the device sees a lost line and tries again.
  const refused = (channel: string): void => {
    if (!dedicated || leaving.signal.aborted) return
    if (channel === AUDIO) return
    if (channel === CLIP_CHANNEL) return void optional.add(channel)
    leaving.abort()
    dedicated.leaving()
    setTimeout(() => dedicated.rejected(), FAREWELL_MS).unref?.()
  }
  const handle = async (request: IncomingLaneRequest, channel: string): Promise<void> => {
    const stage = `Data lane: ${request.acceptVia ?? request.via} ${channel}`
    const audio = channel === AUDIO
    if (audio && (request.meta?.v !== 1 || !request.meta.viewerId || !paired(request))) {
      request.reject({
        code: 'forbidden',
        message: 'Audio requires this viewer on this connection',
      })
      return
    }
    const clip = channel === CLIP_CHANNEL
    const extra = audio || clip
    if (dedicated) {
      if (
        request.acceptVia !== 'rd-relay' ||
        dedicated.signal.aborted ||
        leaving.signal.aborted ||
        request.target.kind !== 'plugin' ||
        request.target.pluginId !== REMOTE_DESKTOP_ID ||
        request.target.channel !== channel ||
        request.meta?.viewerId !== dedicated.viewerId ||
        (extra ? !optional.has(channel) || request.meta?.v !== 1 : channel !== expected)
      ) {
        log('info', `${stage} rejected`)
        request.reject({ code: 'forbidden', message: 'Invalid Remote Desktop stream' })
        return
      }
      // Reserve before crossing the process boundary, including while waiting for lane.ack.
      if (clip) optional.delete(channel)
      else if (!audio) expected = null
    } else if (isBlockedRemoteDesktopLane(request)) {
      log('info', `${stage} blocked by relay policy`)
      request.reject(officialRelayRestricted())
      return
    }
    const key =
      !extra && request.meta?.media === true && mediaConnection?.() ? keyOf(request) : undefined
    // Media negotiates its own route. File grants require a paired desktop.
    const files = request.device.kind === 'desktop'
    let meta =
      !key && request.meta?.media === true ? { ...request.meta, media: false } : request.meta
    if (meta?.clipboardFiles === true && !files) meta = { ...meta, clipboardFiles: false }
    log('info', `${stage} opening`)
    const port = await openLanePort({
      device: { id: request.device.id, name: request.device.name },
      via: request.acceptVia === 'p2p' ? 'p2p' : request.via,
      channel,
      ...(dedicated ? { rdSessionId: dedicated.rdSessionId } : {}),
      ...(meta !== undefined ? { meta } : {}),
    }).catch(() => null)

    if (dedicated?.signal.aborted || leaving.signal.aborted) {
      port?.close()
      return
    }
    if (!port) {
      log('info', `${stage} unavailable`)
      request.reject(unavailable())
      refused(channel)
      return
    }

    await new Promise<void>((resolve) => {
      let settled = false
      let stream: ReturnType<IncomingLaneRequest['accept']> | null = null
      let media: MediaHost | undefined
      let revoke: (() => void) | undefined
      let ended = false
      // One report per short interval, even for a burst of small media packets.
      let report: ReturnType<typeof setTimeout> | undefined
      let pictureBytes = 0
      const picture =
        request.via === 'relay' && channel === REMOTE_DESKTOP_VIDEO_CHANNEL
          ? (bytes: number) => {
              if (ended) return
              pictureBytes += bytes
              report ??= setTimeout(() => {
                report = undefined
                if (!ended) port.send({ type: 'lane.picture', bytes: pictureBytes })
                pictureBytes = 0
              }, 32)
            }
          : undefined
      const closeMedia = (): void => {
        active.delete(request)
        revoke?.()
        revoke = undefined
        ended = true
        clearTimeout(report)
        pictures?.close()
        if (!media) return
        media.close()
        if (key && videos.get(key)?.host === media) videos.delete(key)
      }
      if (dedicated && key && channel === REMOTE_DESKTOP_VIDEO_CHANNEL)
        leaving.signal.addEventListener('abort', closeMedia, { once: true })
      const pictures =
        channel === REMOTE_DESKTOP_VIDEO_CHANNEL
          ? new PictureWrites(
              () => request.bufferedBytes?.() ?? 0,
              (bufferedBytes, stalled, startedSeq) => {
                if (!ended && !media?.onMedia && !leaving.signal.aborted)
                  port.send({ type: 'lane.backpressure', bufferedBytes, stalled, startedSeq })
              },
            )
          : undefined
      let audioPending = 0
      let audioGap = false
      const write = (to: NonNullable<typeof stream>, data: Uint8Array): void => {
        if (audio) {
          if (audioPending >= 5) {
            audioGap = true
            return
          }
          if (audioGap && data.length > 1) data[1] = data[1]! | 1
          audioGap = false
          audioPending++
          void to
            .write(data)
            .catch(() => port.close())
            .finally(() => {
              audioPending--
            })
          return
        }
        if (!pictures) {
          if (clip) {
            void writeClipFrame(to, data)
              .then((result) => {
                if (!ended)
                  port.send(
                    result === false
                      ? { type: 'lane.written', withdrawn: true }
                      : { type: 'lane.written' },
                  )
              })
              .catch(() => endHere(unavailable()))
            return
          }
          void to
            .write(data)
            .then(reportBackpressure)
            .catch(() => {})
          return
        }
        pictures.push(data, (part, start) =>
          to
            .write(part, { signal: dedicated ? leaving.signal : undefined, start, picture })
            .then(reportBackpressure),
        )
      }
      const endHere = (error?: PortError): void => {
        closeMedia()
        if (dedicated && !extra) leave()
        else void stream?.cancel(error).catch(() => {})
      }
      const pendingFromMain: Uint8Array[] = []
      let lastReportedBucket = 0
      const reportBackpressure = (): void => {
        if (!request.bufferedBytes || ended) return
        const bufferedBytes = media?.onMedia ? 0 : request.bufferedBytes()
        const bucket = bufferedBytes === 0 ? 0 : Math.floor(bufferedBytes / 65_536) + 1
        if (bucket !== lastReportedBucket) {
          lastReportedBucket = bucket
          port.send({ type: 'lane.backpressure', bufferedBytes })
        }
      }

      const limits = (bitrateBps: number, fps: number): void => {
        if (!key || ended || !stream || stream.closed || channel !== REMOTE_DESKTOP_VIDEO_CHANNEL)
          return
        const rate = { bps: bitrateBps, fps }
        if (media) return media.setLimits(rate)
        const to = stream
        media = new MediaHost({
          limits: rate,
          side: (data) => {
            if (!ended && !to.closed) port.send({ type: 'lane.side', data })
          },
          writeVideo: (bytes) => write(to, bytes),
          picture,
          target: (next) => {
            port.send(
              next
                ? { type: 'lane.rate', bitrateBps: Math.round(next.bps), fps: next.fps }
                : { type: 'lane.rate' },
            )
            if (!next) {
              reportBackpressure()
              // Switching to media cleared the reliable stall on the main side.
              pictures?.reportStall()
            }
          },
          requestKey: () => port.send({ type: 'lane.keyframe' }),
          back: (reason) => {
            const started = videos.get(key)?.started
            const seconds =
              started === undefined ? 0 : Math.round((performance.now() - started) / 1000)
            log('info', `${stage} back from media (${reason}) after ${seconds} s`)
          },
        })
        videos.get(key)?.host.close()
        videos.set(key, { lane: request.laneId, host: media })
      }

      const aborted = (): void => {
        done()
        port.close()
      }
      const done = (): void => {
        if (settled) return
        settled = true
        dedicated?.signal.removeEventListener('abort', aborted)
        if (!stream && !dedicated?.signal.aborted) refused(channel)
        resolve()
      }
      dedicated?.signal.addEventListener('abort', aborted, { once: true })

      port.onMessage((raw) => {
        if (!raw || typeof raw !== 'object') return
        const msg = raw as RemoteDesktopLanePortMessage
        if (msg.type === 'lane.ack') {
          if (settled) return
          if (!msg.ok) {
            log('info', `${stage} rejected`)
            request.reject(msg.error)
            port.close()
            done()
            return
          }
          log('info', `${stage} accepted`)
          stream = request.accept({
            initWindow:
              channel === REMOTE_DESKTOP_VIDEO_CHANNEL ? 1_048_576 : clip ? CLIP_WINDOW : 262_144,
          })
          if (!extra) active.add(request)
          if (dedicated && !extra) {
            if (channel === REMOTE_DESKTOP_CONTROL_CHANNEL) expected = REMOTE_DESKTOP_VIDEO_CHANNEL
            else {
              optional.add(AUDIO).add(CLIP_CHANNEL)
              dedicated.active()
            }
          }
          done()
          for (const chunk of pendingFromMain.splice(0)) write(stream, chunk)
          stream.onData((chunk) => {
            if (leaving.signal.aborted) return
            stream?.consume(chunk.byteLength)
            port.send({ type: 'lane.data', data: chunk })
          })
          stream.onEnd(() => {
            if (audio) return void stream?.cancel().catch(() => {})
            // The peer only closed its sending half. Main can still have replies in transit.
            active.delete(request)
            if (media || extra) closeMedia()
            port.send({ type: 'lane.end' })
            if (!extra) dedicated?.release('device')
          })
          stream.onClose((error) => {
            closeMedia()
            if (clip && dedicated) optional.add(channel)
            port.send({ type: 'lane.close', ...(error ? { error } : {}) })
            port.close()
            if (!extra) dedicated?.release('device')
          })
          return
        }

        if (msg.type === 'lane.files') {
          if (!clip || ended || !files) return
          revoke?.()
          revoke = msg.grant ? grantFiles(request.device.id, msg.grant) : undefined
        } else if (msg.type === 'lane.discardPictures') {
          if (!pictures || ended) return
          pendingFromMain.length = 0
          media?.discardPictures()
          if (pictures.discard()) {
            closeMedia()
            void stream?.cancel().catch(() => {})
          }
        } else if (msg.type === 'lane.side') {
          if (!ended && msg.data instanceof Uint8Array) media?.sendSide(msg.data)
        } else if (msg.type === 'lane.limits') {
          limits(msg.bitrateBps, msg.fps)
        } else if (msg.type === 'lane.data' && msg.data instanceof Uint8Array) {
          if (channel === REMOTE_DESKTOP_VIDEO_CHANNEL && leaving.signal.aborted) return
          if (media) {
            if (ended) return
            const wasMedia = media.onMedia
            if (!media.video(msg.data)) {
              endHere({ code: 'invalid_params', message: 'Malformed video' })
              port.close()
              return
            }
            if (key && !wasMedia && media.onMedia) {
              const video = videos.get(key)
              if (video?.host === media) video.started = performance.now()
            }
            reportBackpressure()
          } else if (stream) {
            reportBackpressure()
            write(stream, msg.data)
          } else {
            pendingFromMain.push(msg.data)
          }
        } else if (msg.type === 'lane.end') {
          closeMedia()
          void stream?.end().catch(() => {})
        } else if (msg.type === 'lane.close') {
          if (!settled) {
            request.reject(msg.error ?? unavailable())
            done()
          } else {
            endHere(msg.error)
          }
          port.close()
        }
      })

      port.onClose(() => {
        closeMedia()
        if (!settled) {
          request.reject(unavailable())
          done()
        } else if (stream && !stream.closed) {
          endHere(unavailable())
        }
      })
    }).catch(() => {
      log('warn', `${stage} bridge failed`)
    })
  }

  const offControl = router.registerPlugin(
    REMOTE_DESKTOP_ID,
    REMOTE_DESKTOP_CONTROL_CHANNEL,
    (req) => handle(req, REMOTE_DESKTOP_CONTROL_CHANNEL),
  )
  const offClip = router.registerPlugin(REMOTE_DESKTOP_ID, CLIP_CHANNEL, (req) =>
    handle(req, CLIP_CHANNEL),
  )
  const offVideo = router.registerPlugin(REMOTE_DESKTOP_ID, REMOTE_DESKTOP_VIDEO_CHANNEL, (req) =>
    handle(req, REMOTE_DESKTOP_VIDEO_CHANNEL),
  )

  const offAudio = router.registerPlugin(REMOTE_DESKTOP_ID, AUDIO, (req) => handle(req, AUDIO))
  const offMedia =
    dedicated && !dedicated.media?.register
      ? undefined
      : router.registerPlugin(REMOTE_DESKTOP_ID, MEDIA_CHANNEL, acceptMedia)
  return () => {
    offAudio()
    active.clear()
    offMedia?.()
    for (const { host } of videos.values()) host.close()
    videos.clear()
    attempts.clear()
    offControl()
    offClip()
    offVideo()
  }
}
