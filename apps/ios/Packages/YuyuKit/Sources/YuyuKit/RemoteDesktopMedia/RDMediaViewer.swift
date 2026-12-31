import Foundation

/// One sequence space across both transports, including the time between track attempts.
/// All times use the same monotonic millisecond clock as feedback.
final class RDMediaViewer {
  private enum Source { case video, media }
  private var source: Source?
  private var config: RemoteDesktopVideoPacket?
  private var last: UInt32?
  // Keep the source so a reliable wake delta can still trigger recovery at the decoder.
  var afterSeq: Int? {
    didSet { config = nil }
  }
  private var receiver: RDMediaReceiver?
  private var openedAt = 0.0
  private var hidden = false
  private var visibleSince = -Double.infinity
  private var busyUntil = 0.0
  private var slow = false
  private(set) var nextTick: Double?

  func open(now: Double) -> Data? {
    disconnect()
    openedAt = now
    let receiver = RDMediaReceiver()
    self.receiver = receiver
    wake(now)
    return receiver.tick(now: now)
  }

  func disconnect() {
    nextTick = nil
    receiver = nil
    if source == .media { source = nil }
  }

  func forgetDisplay(newPort: Bool = false) {
    if newPort { last = nil }
    config = nil
    source = nil
  }

  func video(_ packet: RemoteDesktopVideoPacket, requireConfig: Bool = false) -> [RemoteDesktopVideoPacket] {
    if packet.kind == .config {
      config = packet
      return []
    }
    defer { config = nil }
    if requireConfig && packet.kind != .jpeg && (config == nil || packet.kind != .key) { return [] }
    return display(.video, packet, packet.kind == .key ? config : nil)
  }

  func receive(_ packet: Data, now: Double) -> [RemoteDesktopVideoPacket] {
    guard let receiver else { return [] }
    let pictures = receiver.receive(packet, now: now)
    if packet.count > RDMediaPacket.header || (!hidden && receiver.waitingSince != nil) { wake(now) }
    return pictures.flatMap { display(.media, $0.frame, $0.config) }
  }

  private func display(_ from: Source, _ frame: RemoteDesktopVideoPacket, _ config: RemoteDesktopVideoPacket?)
    -> [RemoteDesktopVideoPacket]
  {
    if let afterSeq, Int(frame.seq) <= afterSeq { return [] }
    if let last, !RDMediaPacket.newer(frame.seq, last) { return [] }
    guard frame.kind != .delta || source == from else { return [] }
    if let config, !RDMediaPicture.matchesConfig(config, frame) { return [] }
    last = frame.seq
    source = from
    if let config, frame.kind == .key, afterSeq.map({ Int(config.seq) > $0 }) ?? true { return [config, frame] }
    return [frame]
  }

  func setHidden(_ value: Bool, now: Double) {
    if hidden && !value {
      visibleSince = now
      if receiver?.waitingSince != nil { wake(now) }
    }
    hidden = value
  }

  private func wake(_ now: Double) {
    busyUntil = now + 500
    if nextTick != nil && !slow { return }
    slow = false
    nextTick = now + 8
  }

  func tick(now: Double) -> (report: Data?, back: RDMediaBack?) {
    guard let receiver else { return (nil, nil) }
    if now - (receiver.lastReceived ?? openedAt) >= 4000 {
      disconnect()
      return (nil, .silent)
    }
    if !hidden, let waiting = receiver.waitingSince, now - max(visibleSince, waiting) >= 5000 {
      disconnect()
      return (nil, .stuck)
    }
    let report = receiver.tick(now: now, hidden: hidden)
    slow = (hidden || receiver.waitingSince == nil) && now >= busyUntil
    nextTick = now + (slow ? 50 : 8)
    return (report, nil)
  }
}
