import { AUDIO_MUTE } from '@shared/remote-desktop-mute'
import { REMOTE_DESKTOP_AUDIO_CHANNEL } from '@shared/remote-desktop-audio'
import { FILE_CAPABILITY, type FileGrant } from '@shared/remote-desktop-files'
import { CLIP_CHANNEL, CLIP_WINDOW } from '@shared/remote-desktop-clip'
import {
  REMOTE_DESKTOP_CONTROL_CHANNEL,
  REMOTE_DESKTOP_VIDEO_CHANNEL,
} from '@shared/remote-desktop'
import type { VideoDelivery } from './video-delivery'
import { REMOTE_DESKTOP_PRIVACY_CAPABILITY } from '@shared/remote-desktop-privacy'
import type { PortChannel } from '@shared/port-channel'
import type { PortError } from '@shared/port-rpc'
import type { RemoteDesktopHostToPluginControl, RemoteDesktopQuality } from '@shared/remote-desktop'

/** Messages carried over a cross-process binary Data Lane bridge port (`remote-host` <-> `main`). */
export type RemoteDesktopLanePortMessage =
  | { type: 'lane.data'; data: Uint8Array }
  | { type: 'lane.written'; withdrawn?: true }
  | { type: 'lane.files'; grant?: FileGrant }
  | { type: 'lane.picture'; bytes: number }
  | { type: 'lane.side'; data: Uint8Array }
  | { type: 'lane.backpressure'; bufferedBytes: number; stalled?: boolean; startedSeq?: number }
  | { type: 'lane.limits'; bitrateBps: number; fps: number }
  | { type: 'lane.rate'; bitrateBps?: number; fps?: number }
  | { type: 'lane.keyframe' }
  | { type: 'lane.discardPictures' }
  | { type: 'lane.end' }
  | { type: 'lane.close'; error?: PortError }
  | { type: 'lane.ack'; ok: true }
  | { type: 'lane.ack'; ok: false; error: PortError }

export interface DataLaneOutputSink {
  laneId?: symbol | undefined
  files?: boolean
  grant?(grant?: FileGrant): void
  delivery?: VideoDelivery
  picture?(bytes: number): void
  media?: boolean
  limits?(quality: RemoteDesktopQuality): void
  side?(data: Uint8Array): void
  /** Gives false for a frame that was withdrawn before any of it was sent. */
  write(data: Uint8Array): Promise<false | void>
  discardPictures?(): void
  close(error?: PortError): void
  bufferedBytes?(): number
}

export const RD_CHANNELS = [
  REMOTE_DESKTOP_CONTROL_CHANNEL,
  REMOTE_DESKTOP_VIDEO_CHANNEL,
  REMOTE_DESKTOP_AUDIO_CHANNEL,
  CLIP_CHANNEL,
] as const
export const isDesktopLane = (name: string): name is (typeof RD_CHANNELS)[number] =>
  RD_CHANNELS.some((channel) => channel === name)
export const laneWindow = (channel: string): number =>
  channel === REMOTE_DESKTOP_VIDEO_CHANNEL
    ? 1048576
    : channel === CLIP_CHANNEL
      ? CLIP_WINDOW
      : 262144

type Attached = { afterAccept(): void }
interface MediaControls extends Attached {
  current(): boolean
  quality(): RemoteDesktopQuality
  rate(message: Extract<RemoteDesktopHostToPluginControl, { type: 'video.rate' }>): void
  requestKey(): void
  side(data: Uint8Array): void
  setOpen(open: boolean): void
}

export function viewerCapabilities(
  capabilities: string[],
  sink?: DataLaneOutputSink | null,
  privacy = false,
  literal = false,
  images = false,
): string[] {
  const offered = capabilities.filter(
    (name) =>
      name !== FILE_CAPABILITY &&
      name !== 'clipboard.image' &&
      name !== REMOTE_DESKTOP_PRIVACY_CAPABILITY &&
      name !== 'screen.cover' &&
      name !== 'input.literal' &&
      name !== 'audio.capture' &&
      name !== 'audio.listen' &&
      name !== AUDIO_MUTE &&
      (name !== 'video.rate' || sink?.media),
  )
  if (capabilities.includes('audio.capture')) {
    offered.push('audio.listen')
    if (capabilities.includes(AUDIO_MUTE)) offered.push(AUDIO_MUTE)
  }
  if (sink?.files && images) offered.push(FILE_CAPABILITY)
  if (sink && images) offered.push('clipboard.image')
  if (sink && privacy) offered.push(REMOTE_DESKTOP_PRIVACY_CAPABILITY)
  if (literal) offered.push('input.literal')
  return offered
}

type MediaRoute = 'direct' | 'p2p' | 'rd-relay'

function preset(quality: RemoteDesktopQuality, route: MediaRoute) {
  if (route === 'rd-relay' && quality !== 'smooth') return { bitrateBps: 8_000_000, fps: 60 }
  switch (quality) {
    case 'auto':
      return { bitrateBps: route === 'direct' ? 20_000_000 : 12_000_000, fps: 60 }
    case 'smooth':
      return { bitrateBps: 2_500_000, fps: 30 }
    case 'crisp':
      return { bitrateBps: 14_000_000, fps: 60 }
    case 'native':
      return { bitrateBps: 24_000_000, fps: 60 }
  }
}

export function connectLanePort(
  port: PortChannel<RemoteDesktopLanePortMessage>,
  route: MediaRoute | undefined,
  attach: (
    sink: DataLaneOutputSink,
    onData: (listener: (chunk: Uint8Array) => void) => void,
    onClose: (listener: () => void) => void,
    accepted: () => boolean,
  ) => Promise<Attached | MediaControls>,
  asError: (error: unknown) => PortError,
  maxBitrateBps?: unknown,
  waitForWrite = false,
  files = false,
): void {
  const ceiling =
    typeof maxBitrateBps === 'number' && Number.isSafeInteger(maxBitrateBps) && maxBitrateBps > 0
      ? Math.max(500_000, maxBitrateBps)
      : Infinity
  const limits = (quality: RemoteDesktopQuality, path: MediaRoute) => {
    const { bitrateBps, fps } = preset(quality, path)
    return { bitrateBps: Math.min(bitrateBps, ceiling), fps }
  }
  const media = route !== undefined
  const dataListeners = new Set<(chunk: Uint8Array) => void>()
  const closeListeners = new Set<() => void>()
  let closed = false
  let handshakeAckSent = false
  const writes: ((result?: false) => void)[] = []
  let reportedBufferedBytes = 0
  // A replacement lane may see an already running encoder before attach resolves.
  const pending: Uint8Array[] = []

  const notifyClosed = (): void => {
    if (closed) return
    closed = true
    release()
    dataListeners.clear()
    const listeners = [...closeListeners]
    closeListeners.clear()
    for (const listener of listeners) listener()
  }

  let active: MediaControls | undefined
  let pacing: 'media' | 'auto' = 'auto'
  function release(): void {
    if (pacing === 'media') {
      pacing = 'auto'
      sink.delivery?.setMedia(false)
      active?.setOpen(false)
      active?.rate({ type: 'video.rate' })
    }
    if (closed) {
      for (const resolve of writes.splice(0)) resolve()
      sink.delivery?.close()
      active = undefined
    }
  }
  const sendSide = (data: Uint8Array) => port.send({ type: 'lane.side', data })
  const sink: DataLaneOutputSink = {
    files,
    grant: (grant) => {
      if (!closed) port.send({ type: 'lane.files', grant })
    },
    get side() {
      return pacing === 'media' && active?.current() ? sendSide : undefined
    },
    media,
    write: async (data) => {
      if (closed) return
      if (media && !handshakeAckSent) pending.push(data)
      else if (waitForWrite)
        return await new Promise<false | void>((resolve) => {
          writes.push(resolve)
          port.send({ type: 'lane.data', data })
        })
      else port.send({ type: 'lane.data', data })
    },
    discardPictures: () => {
      if (closed) return
      pending.length = 0
      if (!media || handshakeAckSent) port.send({ type: 'lane.discardPictures' })
    },
    close: (error) => {
      if (closed) return
      closed = true
      release()
      dataListeners.clear()
      closeListeners.clear()
      port.send({ type: 'lane.close', ...(error ? { error } : {}) })
      port.close()
    },
    // A delta may follow the switching key in the same read, before a zero can arrive.
    bufferedBytes: () => (pacing === 'media' ? 0 : reportedBufferedBytes),
  }

  port.onMessage((raw) => {
    if (closed || !raw || typeof raw !== 'object') return
    const msg = raw as RemoteDesktopLanePortMessage
    if (msg.type === 'lane.picture') {
      if (Number.isSafeInteger(msg.bytes) && msg.bytes > 0) sink.picture?.(msg.bytes)
      return
    }
    if (msg.type === 'lane.written') {
      writes.shift()?.(msg.withdrawn === true ? false : undefined)
      return
    }
    if (msg.type === 'lane.side') {
      if (active?.current() && msg.data instanceof Uint8Array) active.side(msg.data)
    } else if (msg.type === 'lane.rate' || msg.type === 'lane.keyframe') {
      if (!route || !active?.current()) return
      if (msg.type === 'lane.keyframe') return active.requestKey()
      const { bitrateBps, fps } = msg
      const max = limits(active.quality(), route)
      if (!('bitrateBps' in msg) && !('fps' in msg)) {
        release()
      } else if (
        typeof bitrateBps === 'number' &&
        Number.isInteger(bitrateBps) &&
        bitrateBps > 0 &&
        bitrateBps <= max.bitrateBps &&
        typeof fps === 'number' &&
        Number.isInteger(fps) &&
        fps >= 0 &&
        fps <= max.fps
      ) {
        pacing = 'media'
        sink.delivery?.setMedia(true)
        active.setOpen(true)
        active.rate({ type: 'video.rate', bitrateBps, fps })
      }
    } else if (msg.type === 'lane.data' && msg.data instanceof Uint8Array) {
      for (const listener of [...dataListeners]) listener(msg.data)
    } else if (
      msg.type === 'lane.backpressure' &&
      typeof msg.bufferedBytes === 'number' &&
      Number.isFinite(msg.bufferedBytes) &&
      msg.bufferedBytes >= 0
    ) {
      reportedBufferedBytes = msg.bufferedBytes
      if (typeof msg.stalled === 'boolean') sink.delivery?.pressure(msg.stalled, msg.startedSeq)
    } else if (msg.type === 'lane.end' || msg.type === 'lane.close') {
      notifyClosed()
      if (waitForWrite && msg.type === 'lane.close') port.close()
    }
  })
  port.onClose(() => {
    notifyClosed()
  })

  void attach(
    sink,
    (listener) => {
      if (closed) return
      dataListeners.add(listener)
    },
    (listener) => {
      if (closed) {
        listener()
        return
      }
      closeListeners.add(listener)
    },
    () => handshakeAckSent,
  ).then(
    (attached) => {
      if (!closed) {
        handshakeAckSent = true
        port.send({ type: 'lane.ack', ok: true })
        if (route && 'quality' in attached && attached.current()) {
          active = attached
          sink.limits = (quality) => {
            if (active?.current()) port.send({ type: 'lane.limits', ...limits(quality, route) })
          }
          sink.limits(active.quality())
        }
        for (const data of pending.splice(0)) if (!closed) port.send({ type: 'lane.data', data })
        attached.afterAccept()
      }
    },
    (error) => {
      const portErr = asError(error)
      if (!closed) {
        closed = true
        dataListeners.clear()
        closeListeners.clear()
        port.send({ type: 'lane.ack', ok: false, error: portErr })
        port.close()
      }
    },
  )
}
