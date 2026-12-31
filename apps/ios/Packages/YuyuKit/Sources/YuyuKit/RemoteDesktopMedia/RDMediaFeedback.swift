import Foundation

struct RDMediaFeedback {
  static let maxSamples = 4
  static let maxRequests = 96
  static let maxLosses = 40
  static let maxPackets = 8192
  static let whole = 255

  struct Sample: Equatable {
    let segment: UInt16
    var count, bytes: Int
    let first: Double
    var last: Double
    let firstSent: Double
    var lastSent, delay, idle: Double
  }

  // The final byte is a shard index for a request and a missing count for a loss report.
  struct Coordinate: Equatable {
    let frame: UInt32
    let block, value: Int
  }

  let sequence: UInt32
  let key: UInt32?
  let echo: Double?
  let held: Double
  let delay: Double?
  let samples: [Sample]
  let requests, losses: [Coordinate]

  func encode() -> Data {
    let flags: UInt8 = (key == nil ? 0 : 1) | (echo == nil ? 0 : 2) | (delay == nil ? 0 : 4)
    var packet = Data(capacity: 32 + 50 * samples.count + 6 * (requests.count + losses.count))
    packet.append(contentsOf: [2, flags, UInt8(samples.count), UInt8(requests.count), UInt8(losses.count), 0])
    packet.appendNetwork(UInt16(held.rounded()))
    packet.appendNetwork(sequence)
    packet.appendNetwork(key ?? 0)
    packet.appendNetwork((echo ?? 0).bitPattern)
    packet.appendNetwork((delay ?? 0).bitPattern)
    for sample in samples {
      packet.appendNetwork(sample.segment)
      packet.appendNetwork(UInt16(sample.count))
      packet.appendNetwork(UInt32(sample.bytes))
      packet.appendNetwork(sample.first.bitPattern)
      packet.appendNetwork(sample.last.bitPattern)
      packet.appendNetwork(sample.firstSent.bitPattern)
      packet.appendNetwork(sample.lastSent.bitPattern)
      packet.appendNetwork(sample.delay.bitPattern)
      packet.appendNetwork(UInt16(min(65535, sample.idle.rounded())))
    }
    for list in [requests, losses] {
      for coordinate in list {
        packet.appendNetwork(coordinate.frame)
        packet.append(UInt8(coordinate.block))
        packet.append(UInt8(coordinate.value))
      }
    }
    return packet
  }
}
