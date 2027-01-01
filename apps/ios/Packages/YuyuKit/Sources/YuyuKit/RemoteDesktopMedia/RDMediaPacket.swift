import Foundation

enum RDMediaPacket {
  static let header = 40
  static let payload = RDMediaLine.mtu - header
  static let blockSize = 48
  static let maxFrame =
    RemoteDesktopBinaryConstants.videoHeaderBytes + RemoteDesktopBinaryConstants.maxVideoPayloadBytes
  static let maxBlocks = layout(maxFrame).blocks
  static let maxRTT = 10_000

  static func newer(_ a: UInt32, _ b: UInt32) -> Bool {
    Int32(bitPattern: a &- b) > 0
  }

  static func validTime(_ value: Double) -> Bool {
    value >= 0 && value <= 9_007_199_254_740_991
  }

  struct Layout {
    let count, blocks, size: Int

    func start(_ block: Int) -> Int {
      count * block / blocks
    }
  }

  // The host distributes data evenly across blocks and pads only the last shard.
  static func layout(_ bytes: Int) -> Layout {
    let count = (bytes + payload - 1) / payload
    return Layout(count: count, blocks: (count + blockSize - 1) / blockSize, size: (bytes + count - 1) / count)
  }

  struct Shard {
    let frame, sequence: UInt32
    let bytes, blocks, block, data, parity, index: Int
    let segment, rtt: UInt16
    let key, resent: Bool
    let captured, sent: Double
    let payload: Data
  }

  static func shard(_ packet: Data) -> Shard? {
    guard packet.count > header, packet.count <= RDMediaLine.mtu, packet.first == 1 else { return nil }
    let base = packet.startIndex
    let flags = packet[base + 1]
    let block = Int(packet[base + 2])
    let blocks = Int(packet[base + 3])
    let data = Int(packet[base + 4])
    let parity = Int(packet[base + 5])
    let index = Int(packet[base + 6])
    guard flags <= 3, packet[base + 7] == 0, block < blocks, parity <= 127, index < data + parity else { return nil }
    let bytes = Int(packet.network(UInt32.self, 16))
    guard (RemoteDesktopBinaryConstants.videoHeaderBytes...maxFrame).contains(bytes) else { return nil }
    let shape = layout(bytes)
    guard blocks == shape.blocks, packet.count == header + shape.size,
      data == shape.start(block + 1) - shape.start(block)
    else { return nil }
    let captured = Double(bitPattern: packet.network(UInt64.self, 20))
    let sent = Double(bitPattern: packet.network(UInt64.self, 28))
    let rtt = packet.network(UInt16.self, 36)
    guard validTime(captured), validTime(sent), sent >= captured, rtt <= maxRTT else { return nil }
    return Shard(
      frame: packet.network(UInt32.self, 12), sequence: packet.network(UInt32.self, 8), bytes: bytes,
      blocks: blocks, block: block, data: data, parity: parity, index: index,
      segment: packet.network(UInt16.self, 38), rtt: rtt, key: flags & 1 != 0, resent: flags & 2 != 0,
      captured: captured, sent: sent, payload: packet.dropFirst(header))
  }

  static func ping(_ packet: Data) -> UInt32? {
    guard packet.count == 5, packet.first == 3 else { return nil }
    return packet.network(UInt32.self, 1)
  }
}
