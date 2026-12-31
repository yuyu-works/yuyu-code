// Open after control and video on the same connection with { viewerId, v: 1 }.
// Viewers only receive bytes and cancel the stream to stop listening.
export const REMOTE_DESKTOP_AUDIO_CHANNEL = 'rd/audio'
export const AUDIO_CAPTURE = 'audio.capture'
export const AUDIO_LISTEN = 'audio.listen'
export const AUDIO_VERSION = 1
export const AUDIO_HEADER_BYTES = 16
export const AUDIO_MAX_PAYLOAD = 1275
export const AUDIO_DISCONTINUITY = 1
export const AUDIO_SAMPLE_RATE = 48000
export const AUDIO_CHANNELS = 2
export const AUDIO_FRAME_MS = 20
export const AUDIO_ERRORS = ['audio_unsupported', 'audio_denied', 'audio_failed'] as const
export type AudioFailure = (typeof AUDIO_ERRORS)[number]

export interface RemoteDesktopAudioPacket {
  flags: number
  seq: number
  timestampUs: bigint
  payload: Uint8Array
}

export type ViewerAudioPacket = Omit<RemoteDesktopAudioPacket, 'timestampUs'> & {
  timestampUs: number
}

export type ViewerAudioEvent =
  | { type: 'audio'; requestId?: number | undefined; packet: ViewerAudioPacket }
  | { type: 'audio-ended'; requestId?: number | undefined }
  | {
      type: 'audio-error'
      requestId?: number | undefined
      code: AudioFailure
    }

export function encodeRemoteDesktopAudioPacket(packet: RemoteDesktopAudioPacket): Uint8Array {
  const length = packet.payload.byteLength
  if (!length || length > AUDIO_MAX_PAYLOAD) throw new RangeError('Invalid Opus packet size')
  const bytes = new Uint8Array(AUDIO_HEADER_BYTES + length)
  const view = new DataView(bytes.buffer)
  view.setUint8(0, AUDIO_VERSION)
  view.setUint8(1, packet.flags)
  view.setUint16(2, length)
  view.setUint32(4, packet.seq)
  view.setBigUint64(8, packet.timestampUs)
  bytes.set(packet.payload, AUDIO_HEADER_BYTES)
  return bytes
}

type DecodeResult =
  { ok: true; packets: RemoteDesktopAudioPacket[] } | { ok: false; code: 'audio_failed' }

/** Holds at most one unfinished packet. A framing error permanently invalidates this stream. */
export class RemoteDesktopAudioStreamDecoder {
  private readonly bytes = new Uint8Array(AUDIO_HEADER_BYTES + AUDIO_MAX_PAYLOAD)
  private readonly header = new DataView(this.bytes.buffer)
  private used = 0
  private needed = AUDIO_HEADER_BYTES
  private failed = false

  push(chunk: Uint8Array): DecodeResult {
    if (this.failed) return { ok: false, code: 'audio_failed' }
    const packets: RemoteDesktopAudioPacket[] = []
    let offset = 0
    while (offset < chunk.length) {
      const count = Math.min(chunk.length - offset, this.needed - this.used)
      this.bytes.set(chunk.subarray(offset, offset + count), this.used)
      this.used += count
      offset += count
      if (this.used !== this.needed) continue
      if (this.needed === AUDIO_HEADER_BYTES) {
        const size = this.header.getUint16(2)
        if (this.bytes[0] !== AUDIO_VERSION || !size || size > AUDIO_MAX_PAYLOAD) {
          this.failed = true
          return { ok: false, code: 'audio_failed' }
        }
        this.needed += size
        continue
      }
      packets.push({
        flags: this.header.getUint8(1),
        seq: this.header.getUint32(4),
        timestampUs: this.header.getBigUint64(8),
        payload: this.bytes.slice(AUDIO_HEADER_BYTES, this.used),
      })
      this.used = 0
      this.needed = AUDIO_HEADER_BYTES
    }
    return { ok: true, packets }
  }
}
