import {
  decodeRemoteDesktopVideoFrame,
  REMOTE_DESKTOP_VIDEO_HEADER_BYTES as HEADER,
  type RemoteDesktopVideoPacket,
} from '@shared/remote-desktop'
import { MAX_FRAME } from './packet'

export function matchesConfig(
  config: Pick<RemoteDesktopVideoPacket, 'displayIndex' | 'width' | 'height'>,
  frame: RemoteDesktopVideoPacket,
): boolean {
  return (
    config.displayIndex === frame.displayIndex &&
    (!config.width || config.width === frame.width) &&
    (!config.height || config.height === frame.height)
  )
}

export function decodePicture(
  bytes: Uint8Array,
): { config?: RemoteDesktopVideoPacket; frame: RemoteDesktopVideoPacket } | null {
  if (bytes.length < HEADER) return null
  const length = HEADER + new DataView(bytes.buffer, bytes.byteOffset, HEADER).getUint32(20)
  const first = decodeRemoteDesktopVideoFrame(bytes.subarray(0, length))
  if (!first || first.kind === 'jpeg') return null
  if (first.kind !== 'config') return length === bytes.length ? { frame: first } : null
  const frame = decodeRemoteDesktopVideoFrame(bytes.subarray(length))
  if (!frame || frame.kind !== 'key' || !matchesConfig(first, frame)) return null
  return { config: first, frame }
}

// Preserve the original header on the reliable stream. Only a split packet needs a copy.
export class VideoPackets {
  private pending = new Uint8Array(HEADER)
  private used = 0
  private discarding = false

  discardPartial(): void {
    // Keep framing until the end of this packet, even if only part of its header arrived.
    if (this.used) this.discarding = true
  }

  push(
    chunk: Uint8Array,
    emit: (bytes: Uint8Array, packet: RemoteDesktopVideoPacket) => void,
  ): boolean {
    while (chunk.length) {
      if (this.used || chunk.length < HEADER) {
        const count = Math.min(chunk.length, this.pending.length - this.used)
        this.pending.set(chunk.subarray(0, count), this.used)
        this.used += count
        chunk = chunk.subarray(count)
        if (this.used < this.pending.length) break
        if (this.pending.length === HEADER) {
          const length = HEADER + new DataView(this.pending.buffer).getUint32(20)
          if (length > MAX_FRAME) return false
          if (length > HEADER) {
            const packet = new Uint8Array(length)
            packet.set(this.pending)
            this.pending = packet
            continue
          }
        }
        const bytes = this.pending
        this.pending = new Uint8Array(HEADER)
        this.used = 0
        if (this.discarding) {
          this.discarding = false
          continue
        }
        const packet = decodeRemoteDesktopVideoFrame(bytes)
        if (!packet) return false
        emit(bytes, packet)
        continue
      }
      const length = HEADER + new DataView(chunk.buffer, chunk.byteOffset, HEADER).getUint32(20)
      if (length > MAX_FRAME) return false
      if (length > chunk.length) {
        this.pending = new Uint8Array(length)
        this.pending.set(chunk)
        this.used = chunk.length
        break
      }
      const bytes = chunk.subarray(0, length)
      const packet = decodeRemoteDesktopVideoFrame(bytes)
      if (!packet) return false
      chunk = chunk.subarray(length)
      emit(bytes, packet)
    }
    return true
  }
}
