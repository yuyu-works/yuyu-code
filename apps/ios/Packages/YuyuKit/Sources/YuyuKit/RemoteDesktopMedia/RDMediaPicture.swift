import Foundation

struct RDMediaPicture: Sendable {
  let config: RemoteDesktopVideoPacket?
  let frame: RemoteDesktopVideoPacket
  let captured: Double

  static func matchesConfig(_ config: RemoteDesktopVideoPacket, _ frame: RemoteDesktopVideoPacket) -> Bool {
    config.displayIndex == frame.displayIndex
      && (config.width == 0 || config.width == frame.width)
      && (config.height == 0 || config.height == frame.height)
  }

  static func decode(_ bytes: Data, captured: Double = 0) -> Self? {
    guard let first = packet(bytes), first.kind != .jpeg else { return nil }
    let remaining = bytes.dropFirst(first.wireByteCount)
    if first.kind != .config {
      guard remaining.isEmpty else { return nil }
      return Self(config: nil, frame: first, captured: captured)
    }
    guard let key = packet(remaining), key.kind == .key, key.wireByteCount == remaining.count, matchesConfig(first, key)
    else { return nil }
    return Self(config: first, frame: key, captured: captured)
  }

  // Slice the one assembled buffer. Creating new Data for each payload would copy every access unit.
  private static func packet(_ bytes: Data) -> RemoteDesktopVideoPacket? {
    guard let h = try? RemoteDesktopBinaryCodec.parseVideoHeader(bytes), h.timestampUs <= 9_007_199_254_740_991 else {
      return nil
    }
    let payload = bytes.dropFirst(RemoteDesktopBinaryConstants.videoHeaderBytes)
    guard h.payloadLen <= payload.count else { return nil }
    return RemoteDesktopVideoPacket(
      kind: h.kind, displayIndex: Int(h.displayIndex), cursorIncluded: h.cursorIncluded,
      hardwareEncoded: h.hardwareEncoded, seq: h.seq, timestampUs: h.timestampUs,
      width: Int(h.width), height: Int(h.height), payload: payload.prefix(Int(h.payloadLen)))
  }
}
