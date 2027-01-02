import Foundation

/// A single rd/clip v1 frame. Only an offer can request a paste.
struct RDClipFrame: Sendable {
  enum Kind: UInt8, Sendable { case offer = 1, want, content, cancel }
  let kind: Kind
  let id: Int
  let value: Int
  let paste: Bool
  let data: Data

  init(_ kind: Kind, _ id: Int, value: Int = 0, paste: Bool = false, data: Data = Data()) {
    self.kind = kind
    self.id = id
    self.value = value
    self.paste = paste
    self.data = data
  }

  var encoded: Data {
    var bytes = Data([1, kind.rawValue, 0, paste ? 1 : 0])
    for word in [id, value, data.count] {
      withUnsafeBytes(of: UInt32(word).bigEndian) { bytes.append(contentsOf: $0) }
    }
    bytes.append(data)
    return bytes
  }
}

/// Check the complete header before accepting any part of the body.
struct RDClipDecoder {
  private var buffer = Data()
  private var needed = 16
  enum Failure: Error { case invalid }

  mutating func push(_ chunk: Data) throws -> [RDClipFrame] {
    var frames: [RDClipFrame] = []
    var rest = chunk
    while !rest.isEmpty {
      let take = min(needed - buffer.count, rest.count)
      buffer.append(rest.prefix(take))
      rest = rest.dropFirst(take)
      guard buffer.count == needed else { break }
      guard buffer[0] == 1, let kind = RDClipFrame.Kind(rawValue: buffer[1]) else { throw Failure.invalid }
      let flags = RemoteDesktopBinaryCodec.readUInt16BE(buffer, at: 2)
      let value = Int(RemoteDesktopBinaryCodec.readUInt32BE(buffer, at: 8))
      if needed == 16 {
        let length = Int(RemoteDesktopBinaryCodec.readUInt32BE(buffer, at: 12))
        guard flags <= (kind == .offer ? 1 : 0) else { throw Failure.invalid }
        switch kind {
        case .offer: guard (1...4096).contains(length) else { throw Failure.invalid }
        case .content: guard (1...65536).contains(length) else { throw Failure.invalid }
        case .want, .cancel: guard length == 0, value == 0 else { throw Failure.invalid }
        }
        needed += length
        if length != 0 { continue }
      }
      let id = Int(RemoteDesktopBinaryCodec.readUInt32BE(buffer, at: 4))
      frames.append(.init(kind, id, value: value, paste: flags == 1, data: Data(buffer.dropFirst(16))))
      buffer.removeAll(keepingCapacity: true)
      needed = 16
    }
    return frames
  }
}

/// Seven video bytes buy three clipboard bytes. Idle video never stalls a paste.
struct RDClipPace {
  private var last: ContinuousClock.Instant?
  private var credit = 0

  mutating func picture(_ bytes: Int, now: ContinuousClock.Instant = .now) {
    if let last, now - last > .milliseconds(300) { credit = 0 }
    last = now
    credit = min(32768 * 7, credit + bytes * 3)
  }

  mutating func allow(_ bytes: Int, now: ContinuousClock.Instant = .now) -> Bool {
    guard let last, now - last <= .milliseconds(300) else { return true }
    guard credit >= bytes * 7 else { return false }
    credit -= bytes * 7
    return true
  }
}
