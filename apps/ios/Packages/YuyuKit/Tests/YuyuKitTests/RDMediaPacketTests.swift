import Foundation
import Testing

@testable import YuyuKit

/// Build a host datagram, keeping the sent bytes independent of the receiver's decoder.
func rdTestShard(
  frame: UInt32, sequence: UInt32, key: Bool, bytes: Int, block: Int = 0, parity: Int = 0,
  index: Int = 0, segment: UInt16 = 0, captured: Double = 10.25, sent: Double = 12.5,
  rtt: UInt16 = 200, resent: Bool = false, payload: Data
) -> Data {
  let count = (bytes + 1059) / 1060
  let blocks = (count + 47) / 48
  let data = count * (block + 1) / blocks - count * block / blocks
  var packet = Data([
    1, (key ? 1 : 0) | (resent ? 2 : 0), UInt8(block), UInt8(blocks), UInt8(data), UInt8(parity), UInt8(index), 0,
  ])
  packet.appendNetwork(sequence)
  packet.appendNetwork(frame)
  packet.appendNetwork(UInt32(bytes))
  packet.appendNetwork(captured.bitPattern)
  packet.appendNetwork(sent.bitPattern)
  packet.appendNetwork(rtt)
  packet.appendNetwork(segment)
  packet.append(payload)
  return packet
}

struct RDMediaPacketTests {
  @Test func shardsAndPings() throws {
    struct Shard: Decodable {
      let frame, sequence: UInt32
      let bytes, blocks, block, data, parity, index: Int
      let segment, rtt: UInt16
      let key, resent: Bool
      let captured, sent: Double
      let payload: Data
    }
    struct Sample: Decodable {
      let bytes: Data
      let shard: Shard?
    }
    struct Ping: Decodable {
      let bytes: Data
      let frame: UInt32?
    }
    struct Vectors: Decodable {
      let shards: [Sample]
      let pings: [Ping]
    }
    let vectors: Vectors = try rdMediaVectors().decode()
    for sample in vectors.shards {
      let actual = RDMediaPacket.shard((Data([0, 1, 2]) + sample.bytes).dropFirst(3))
      guard let expected = sample.shard else {
        #expect(actual == nil)
        continue
      }
      let s = try #require(actual)
      #expect(s.frame == expected.frame)
      #expect(s.sequence == expected.sequence)
      #expect(s.bytes == expected.bytes)
      #expect(s.blocks == expected.blocks)
      #expect(s.block == expected.block)
      #expect(s.data == expected.data)
      #expect(s.parity == expected.parity)
      #expect(s.index == expected.index)
      #expect(s.key == expected.key)
      #expect(s.resent == expected.resent)
      #expect(s.sent == expected.sent)
      #expect(s.captured == expected.captured)
      #expect(s.segment == expected.segment)
      #expect(s.rtt == expected.rtt)
      #expect(s.payload == expected.payload)
      let bytes = rdTestShard(
        frame: s.frame, sequence: s.sequence, key: s.key, bytes: s.bytes, block: s.block, parity: s.parity,
        index: s.index, segment: s.segment, captured: s.captured, sent: s.sent, rtt: s.rtt,
        resent: s.resent, payload: s.payload)
      #expect(bytes == sample.bytes)
    }
    for ping in vectors.pings {
      #expect(RDMediaPacket.ping(ping.bytes) == ping.frame)
    }
    #expect(RDMediaPacket.newer(0, .max))
    #expect(!RDMediaPacket.newer(.max, 0))
    #expect(!RDMediaPacket.newer(0x8000_0000, 0))
  }

  @Test func rejectMalformedLayoutAndTimes() {
    let payload = Data(repeating: 1, count: 531)
    let good = rdTestShard(frame: 0, sequence: 1, key: true, bytes: 1061, index: 1, payload: payload)
    #expect(RDMediaPacket.shard(good) != nil)
    for size in 0..<good.count {
      #expect(RDMediaPacket.shard(good.prefix(size)) == nil)
    }
    for offset in [0, 1, 2, 3, 4, 5, 6, 7, 16, 36] {
      var invalid = good
      invalid[offset] = 255
      #expect(RDMediaPacket.shard(invalid) == nil)
    }
    for sent in [Double.nan, .infinity, 0, 9_007_199_254_740_992] {
      let invalid = rdTestShard(frame: 0, sequence: 1, key: true, bytes: 1061, sent: sent, payload: payload)
      #expect(RDMediaPacket.shard(invalid) == nil)
    }
  }

  @Test func parityReconstructsMissingData() throws {
    struct Sample: Decodable {
      let data, parity: [Data]
      let missing: [Int]
      let repaired: Bool
    }
    let vectors = try rdMediaVectors()
    let cases = try #require(vectors["parity"]).decode(as: [Sample].self)
    for sample in cases {
      let all = sample.data + sample.parity
      var shards: [Int: Data] = [:]
      for (index, payload) in all.enumerated() where !sample.missing.contains(index) {
        shards[index] = (Data([1]) + payload).dropFirst()
      }
      let repaired = RDMediaParity.repair(&shards, count: sample.data.count)
      #expect(repaired == sample.repaired)
      if repaired {
        for (index, data) in sample.data.enumerated() { #expect(shards[index] == data) }
      }
    }
  }
}
