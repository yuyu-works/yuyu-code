import {
  REMOTE_DESKTOP_RUNAWAY_IN_FLIGHT_FRAMES,
  type RemoteDesktopVideoPacket,
  type RemoteDesktopEvent,
  byteToFrameKind,
  decodeRemoteDesktopVideoFrame,
  REMOTE_DESKTOP_MAX_VIDEO_PAYLOAD_BYTES,
  REMOTE_DESKTOP_SCTP_MAX_BUFFERED_BYTES,
  REMOTE_DESKTOP_VIDEO_HEADER_BYTES,
  REMOTE_DESKTOP_VIDEO_PROTOCOL_VERSION,
  encodeRemoteDesktopVideoFrame,
} from '@shared/remote-desktop'
import type { ViewerRecord } from './host-viewer'

const EMPTY_U8 = new Uint8Array(0)

/**
 * Streams raw 24-byte-header `rd/video` chunks over the binary Data Lane with zero base64/JSON
 * wrapping. Cache configs even while dropping pictures and decide once at each header.
 */
export function deliverDataLaneVideoBytes(
  viewer: ViewerRecord,
  chunk: Uint8Array,
  requestKey: () => void,
  packet?: RemoteDesktopVideoPacket,
): void {
  const sink = viewer.dataLaneVideo
  if (chunk.byteLength === 0) return

  let bytes = chunk
  if (viewer.dataLaneHeaderPending.byteLength > 0) {
    const merged = new Uint8Array(viewer.dataLaneHeaderPending.byteLength + chunk.byteLength)
    merged.set(viewer.dataLaneHeaderPending, 0)
    merged.set(chunk, viewer.dataLaneHeaderPending.byteLength)
    viewer.dataLaneHeaderPending = EMPTY_U8
    bytes = merged
  }

  let offset = 0
  let forwardStart = -1
  const flushForward = (end: number): void => {
    if (sink && forwardStart >= 0 && end > forwardStart) {
      const slice =
        forwardStart === 0 && end === bytes.byteLength ? bytes : bytes.subarray(forwardStart, end)
      if (packet) viewer.capture?.delivered(packet)
      void sink.write(slice).catch(() => {})
    }
    forwardStart = -1
  }

  while (offset < bytes.byteLength) {
    if (viewer.dataLanePacketRemaining > 0) {
      const take = Math.min(viewer.dataLanePacketRemaining, bytes.byteLength - offset)
      if (viewer.dataLaneConfigPending) {
        viewer.dataLaneConfigPending.buf.set(
          bytes.subarray(offset, offset + take),
          viewer.dataLaneConfigPending.filled,
        )
        viewer.dataLaneConfigPending.filled += take
        if (viewer.dataLaneConfigPending.filled === viewer.dataLaneConfigPending.buf.byteLength) {
          const parsed = decodeRemoteDesktopVideoFrame(viewer.dataLaneConfigPending.buf)
          if (parsed) viewer.lastConfigPacket = parsed
          viewer.dataLaneConfigPending = null
        }
      }
      if (sink && !viewer.dataLaneSkippingPacket && forwardStart < 0) {
        forwardStart = offset
      }
      offset += take
      viewer.dataLanePacketRemaining -= take
      if (viewer.dataLanePacketRemaining === 0) {
        if (viewer.noPicture?.partial === viewer.displayIndex) viewer.noPicture.picture()
        viewer.dataLaneSkippingPacket = false
        viewer.dataLaneConfigPending = null
      }
      continue
    }

    const remaining = bytes.byteLength - offset
    if (remaining < REMOTE_DESKTOP_VIDEO_HEADER_BYTES) {
      flushForward(offset)
      viewer.dataLaneHeaderPending = bytes.slice(offset)
      return
    }

    const version = bytes[offset]!
    const kind = byteToFrameKind(bytes[offset + 1]!)
    const displayIndex = bytes[offset + 2]!
    const view = new DataView(
      bytes.buffer,
      bytes.byteOffset + offset,
      REMOTE_DESKTOP_VIDEO_HEADER_BYTES,
    )
    const payloadLength = view.getUint32(20, false)
    if (
      version !== REMOTE_DESKTOP_VIDEO_PROTOCOL_VERSION ||
      !kind ||
      payloadLength > REMOTE_DESKTOP_MAX_VIDEO_PAYLOAD_BYTES
    ) {
      viewer.dataLaneSkippingPacket = false
      viewer.dataLaneConfigPending = null
      if (sink) {
        if (forwardStart < 0) forwardStart = offset
        flushForward(bytes.byteLength)
      }
      return
    }

    const packetTotal = REMOTE_DESKTOP_VIDEO_HEADER_BYTES + payloadLength
    if (
      !viewer.capture &&
      viewer.noPicture &&
      kind !== 'config' &&
      displayIndex === viewer.displayIndex &&
      payloadLength
    ) {
      if (remaining >= packetTotal) viewer.noPicture.picture()
      else viewer.noPicture.partial = displayIndex
    }
    if (kind === 'config') {
      if (remaining >= packetTotal) {
        const parsed = decodeRemoteDesktopVideoFrame(bytes.subarray(offset, offset + packetTotal))
        if (parsed) viewer.lastConfigPacket = parsed
        viewer.dataLaneConfigPending = null
      } else {
        const buf = new Uint8Array(packetTotal)
        buf.set(bytes.subarray(offset), 0)
        viewer.dataLaneConfigPending = { buf, filled: remaining }
      }
    }

    // Keep parsing during a video lane gap, and never forward the remainder of an old packet.
    let skip =
      !sink ||
      viewer.dataLaneSkippingPacket ||
      (kind === 'delta' && viewer.dataLaneWaitingForKeyframe)
    viewer.dataLaneSkippingPacket = false
    if (sink && !skip) {
      if (
        !sink.delivery?.stalled &&
        kind === 'delta' &&
        (sink.bufferedBytes?.() ?? 0) >= REMOTE_DESKTOP_SCTP_MAX_BUFFERED_BYTES
      ) {
        flushForward(offset)
        skip = true
        requestKey()
      } else if (
        sink.delivery?.accept(
          view.getUint32(4),
          packetTotal,
          kind === 'config',
          kind === 'key' || kind === 'jpeg',
        ) === false
      ) {
        skip = true
      }
      if (skip) viewer.dataLaneWaitingForKeyframe = viewer.dataLaneNeedsConfig = true
    }
    if (sink && !skip) {
      if (kind === 'config') {
        viewer.dataLaneNeedsConfig = false
      } else if (kind === 'key' || kind === 'jpeg') {
        viewer.dataLaneWaitingForKeyframe = false
        if (kind === 'jpeg') {
          viewer.dataLaneNeedsConfig = false
        } else if (
          viewer.dataLaneNeedsConfig &&
          viewer.lastConfigPacket !== null &&
          viewer.lastConfigPacket.displayIndex === displayIndex
        ) {
          viewer.dataLaneNeedsConfig = false
          flushForward(offset)
          void sink.write(encodeRemoteDesktopVideoFrame(viewer.lastConfigPacket)).catch(() => {})
        }
      }
    }

    if (skip) {
      flushForward(offset)
      if (remaining >= packetTotal) {
        offset += packetTotal
      } else {
        viewer.dataLanePacketRemaining = packetTotal - remaining
        viewer.dataLaneSkippingPacket = true
        offset = bytes.byteLength
      }
    } else {
      if (forwardStart < 0) forwardStart = offset
      if (remaining >= packetTotal) {
        offset += packetTotal
      } else {
        viewer.dataLanePacketRemaining = packetTotal - remaining
        viewer.dataLaneSkippingPacket = false
        offset = bytes.byteLength
      }
    }
  }

  flushForward(bytes.byteLength)
}

// Limit the RPC queue at a keyframe boundary and preserve the decoder configuration.
export function enqueueRpcVideoPacket(
  viewer: ViewerRecord,
  packet: RemoteDesktopVideoPacket,
  requestKey: () => void,
  emit: (event: RemoteDesktopEvent) => void,
): void {
  const send = ({ payload, ...fields }: RemoteDesktopVideoPacket) =>
    emit({ type: 'remoteDesktop.frame', viewerId: viewer.viewerId, ...fields, data: payload })
  if (packet.kind === 'config') {
    viewer.lastConfigPacket = packet
    viewer.needsConfigReplay = viewer.lastDeliveredWasConfig = true
    return send(packet)
  }
  if (viewer.waitingForKeyframe) {
    if (packet.kind === 'delta') return
    viewer.waitingForKeyframe = false
    viewer.inFlightSeqs = []
  } else if (
    packet.kind === 'delta' &&
    viewer.inFlightSeqs.length >= REMOTE_DESKTOP_RUNAWAY_IN_FLIGHT_FRAMES
  ) {
    viewer.waitingForKeyframe = viewer.needsConfigReplay = true
    return requestKey()
  }
  if (
    packet.kind === 'key' &&
    viewer.needsConfigReplay &&
    viewer.lastConfigPacket !== null &&
    viewer.lastConfigPacket.displayIndex === packet.displayIndex &&
    (viewer.needsConfigReplay === 'requested' ||
      (!viewer.lastDeliveredWasConfig && packet.seq > viewer.lastConfigPacket.seq + 1))
  ) {
    viewer.needsConfigReplay = true
    send(viewer.lastConfigPacket)
  }
  if (viewer.capture && !viewer.capture.live) return
  viewer.lastDeliveredWasConfig = false
  viewer.inFlightSeqs.push(packet.seq)
  viewer.capture?.delivered(packet)
  send(packet)
}
