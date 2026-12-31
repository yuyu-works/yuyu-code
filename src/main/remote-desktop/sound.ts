import {
  AUDIO_CAPTURE,
  AUDIO_VERSION,
  encodeRemoteDesktopAudioPacket,
  RemoteDesktopAudioStreamDecoder,
} from '@shared/remote-desktop-audio'
import { isPortError, PortRequestError } from '@shared/port-rpc'
import type { ViewerRecord } from './host-viewer'
import type { DataLaneOutputSink } from './lane-port'
import type { RemoteDesktopPluginBridge } from './plugin-bridge'

interface Listener {
  sink: DataLaneOutputSink
  seq: number
  pending: number
  gap: boolean
}

/** Only the first listener opens a capture stream. A slow listener cannot stall another. */
export class DesktopSound {
  private listeners = new Map<ViewerRecord, Listener>()
  private capture: AbortController | undefined

  attach(
    viewer: ViewerRecord,
    version: unknown,
    sink: DataLaneOutputSink,
    bridge: RemoteDesktopPluginBridge,
    onClose: (cb: () => void) => void,
    onData: (cb: () => void) => void,
  ) {
    if (!bridge.state.capabilities.includes(AUDIO_CAPTURE) || !bridge.openAudio)
      throw new PortRequestError({
        code: 'audio_unsupported',
        message: 'Audio capture unavailable',
      })
    const control = viewer.dataLaneControl
    const paired = () =>
      !!control &&
      !viewer.closing &&
      viewer.dataLaneControl === control &&
      viewer.dataLaneVideo?.controlId === control.id &&
      control.laneId === sink.laneId &&
      viewer.dataLaneVideo.laneId === sink.laneId
    if (viewer.caller.kind === 'agent' || version !== AUDIO_VERSION || !paired())
      throw new PortRequestError({
        code: 'forbidden',
        message: 'Expected an active viewer on this connection',
      })
    let ended = false
    const stop = () => {
      ended = true
      if (this.listeners.get(viewer)?.sink === sink) this.stop(viewer)
    }
    onClose(stop)
    onData(stop)
    return {
      viewer,
      created: false,
      afterAccept: () => {
        if (ended || !paired()) return sink.close()
        const old = this.listeners.get(viewer)
        this.listeners.set(viewer, { sink, seq: 0, pending: 0, gap: false })
        old?.sink.close()
        if (!this.capture) {
          this.capture = new AbortController()
          void this.start(viewer, bridge, this.capture.signal)
        }
      },
    }
  }

  stop(viewer: ViewerRecord): void {
    const listener = this.listeners.get(viewer)
    if (!listener) return
    this.listeners.delete(viewer)
    if (!this.listeners.size) {
      const old = this.capture
      this.capture = undefined
      old?.abort()
    }
    listener.sink.close()
  }

  private async start(
    viewer: ViewerRecord,
    bridge: RemoteDesktopPluginBridge,
    signal: AbortSignal,
  ) {
    const finish = (reason?: unknown, clean = false) => {
      if (signal.aborted) return
      const code =
        isPortError(reason) &&
        (reason.code === 'audio_denied' || reason.code === 'audio_unsupported')
          ? reason.code
          : 'audio_failed'
      const current = [...this.listeners.values()]
      this.listeners.clear()
      this.capture?.abort()
      this.capture = undefined
      for (const { sink } of current) sink.close(clean ? undefined : { code, message: code })
    }
    try {
      const { caller, viewerId } = viewer
      const stream = await bridge.openAudio!(
        {
          viewerId,
          peerDeviceId: caller.deviceId,
          peerDeviceName: caller.deviceName,
          via: caller.via === 'p2p' ? 'direct' : caller.via,
        },
        signal,
      )
      const cancel = () => void stream.cancel().catch(() => {})
      if (signal.aborted) return cancel()
      signal.addEventListener('abort', cancel, { once: true })
      const decoder = new RemoteDesktopAudioStreamDecoder()
      stream.onClose((error) => finish(error, !error))
      stream.onEnd(() => finish(undefined, true))
      stream.onData((chunk) => {
        if (signal.aborted) return
        stream.consume(chunk.length)
        const decoded = decoder.push(chunk)
        if (!decoded.ok) return finish()
        for (const packet of decoded.packets) {
          for (const [viewer, listener] of this.listeners) {
            if (listener.pending >= 5) {
              listener.gap = true
              continue
            }
            const bytes = encodeRemoteDesktopAudioPacket({
              ...packet,
              seq: listener.seq,
              flags: packet.flags | Number(listener.gap),
            })
            listener.seq = (listener.seq + 1) >>> 0
            listener.gap = false
            listener.pending++
            void listener.sink
              .write(bytes)
              .catch(() => {
                if (this.listeners.get(viewer) === listener) this.stop(viewer)
              })
              .finally(() => {
                listener.pending--
              })
          }
        }
      })
    } catch (error) {
      finish(error)
    }
  }
}
