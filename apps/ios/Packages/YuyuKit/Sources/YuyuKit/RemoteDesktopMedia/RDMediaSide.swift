import Foundation

/// Side messages bypass the video receiver so they cannot keep a stalled picture alive.
enum RDMediaSide {
  private static let tag: UInt8 = 4

  static func encode(_ data: Data) -> Data? {
    guard data.count < RDMediaLine.mtu else { return nil }
    var packet = Data(capacity: data.count + 1)
    packet.append(tag)
    packet.append(data)
    return packet
  }

  static func decode(_ packet: Data) -> Data? {
    guard packet.first == tag, packet.count <= RDMediaLine.mtu else { return nil }
    return packet.dropFirst()
  }
}
