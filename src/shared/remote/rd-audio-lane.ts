import { isPortError } from '../port-rpc'
import { REMOTE_DESKTOP_ID, type RemoteDesktopViewerInbound } from '../remote-desktop'
import {
  AUDIO_VERSION,
  REMOTE_DESKTOP_AUDIO_CHANNEL,
  RemoteDesktopAudioStreamDecoder,
} from '../remote-desktop-audio'
import type { MuxStream } from './stream-mux'

export const audioTarget = {
  kind: 'plugin',
  pluginId: REMOTE_DESKTOP_ID,
  channel: REMOTE_DESKTOP_AUDIO_CHANNEL,
} as const
export const audioMeta = (viewerId: string) => ({ viewerId, v: AUDIO_VERSION })

/** Audio is optional. Neither a refusal nor a malformed packet ends the picture. */
export class ViewerAudioLane {
  private current?: AbortController | undefined
  private open?: ((signal: AbortSignal) => Promise<MuxStream>) | undefined
  private wanted = false
  private requestId: number | undefined

  constructor(private readonly send: (message: RemoteDesktopViewerInbound) => void) {}

  route(open?: (signal: AbortSignal) => Promise<MuxStream>): void {
    this.current?.abort()
    this.current = undefined
    this.open = open
    this.listen(this.wanted, this.requestId)
  }

  listen(on: boolean, requestId?: number): void {
    this.requestId = requestId
    this.wanted = on
    if (!on) {
      this.current?.abort()
      this.current = undefined
    } else if (!this.current && this.open) {
      this.current = new AbortController()
      void this.receive(this.open, this.current)
    }
  }

  private async receive(
    open: (signal: AbortSignal) => Promise<MuxStream>,
    attempt: AbortController,
  ) {
    const signal = attempt.signal
    const requestId = this.requestId
    const finish = (reason?: unknown, clean = false) => {
      if (signal.aborted) return
      attempt.abort()
      this.current = undefined
      this.wanted = false
      if (clean) return this.send({ type: 'audio-ended', requestId })
      const code =
        isPortError(reason) &&
        (reason.code === 'audio_denied' || reason.code === 'audio_unsupported')
          ? reason.code
          : 'audio_failed'
      this.send({ type: 'audio-error', code, requestId })
    }
    try {
      const stream = await open(signal)
      const stop = () => void stream.cancel().catch(() => {})
      if (signal.aborted) return stop()
      signal.addEventListener('abort', stop, { once: true })
      const decoder = new RemoteDesktopAudioStreamDecoder()
      stream.onClose((error) => finish(error, !error))
      stream.onEnd(() => finish(undefined, true))
      let first = true
      stream.onData((chunk) => {
        if (signal.aborted) return
        stream.consume(chunk.byteLength)
        const decoded = decoder.push(chunk)
        if (!decoded.ok) return finish()
        for (const packet of decoded.packets) {
          if (signal.aborted) return
          this.send({
            type: 'audio',
            requestId,
            packet: {
              ...packet,
              timestampUs: Number(packet.timestampUs),
              flags: packet.flags | Number(first),
            },
          })
          first = false
        }
      })
    } catch (error) {
      finish(error)
    }
  }
}
