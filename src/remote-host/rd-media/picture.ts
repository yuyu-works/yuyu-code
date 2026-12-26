import {
  decodeRemoteDesktopVideoFrame,
  REMOTE_DESKTOP_VIDEO_HEADER_BYTES as HEADER,
  type RemoteDesktopVideoPacket,
} from '@shared/remote-desktop'

export function decodePicture(
  bytes: Uint8Array,
): { config?: RemoteDesktopVideoPacket; frame: RemoteDesktopVideoPacket } | null {
  if (bytes.length < HEADER) return null
  const length = HEADER + new DataView(bytes.buffer, bytes.byteOffset, HEADER).getUint32(20)
  const first = decodeRemoteDesktopVideoFrame(bytes.subarray(0, length))
  if (!first) return null
  if (first.kind !== 'config') return length === bytes.length ? { frame: first } : null
  const frame = decodeRemoteDesktopVideoFrame(bytes.subarray(length))
  if (!frame || frame.kind !== 'key' || frame.displayIndex !== first.displayIndex) return null
  return { config: first, frame }
}
