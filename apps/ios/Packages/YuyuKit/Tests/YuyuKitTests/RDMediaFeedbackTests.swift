import Foundation
import Testing

@testable import YuyuKit

struct RDMediaFeedbackTests {
  @Test func feedbackWireVectors() throws {
    struct Vector: Decodable {
      let bytes: Data
      let feedback: JSONValue?
    }
    let vectors = try rdMediaVectors()
    let cases = try #require(vectors["feedback"]).decode(as: [Vector].self)
    for sample in cases {
      let decoded = RDMediaFeedback.decode((Data([0]) + sample.bytes).dropFirst())
      guard let expected = sample.feedback else {
        #expect(decoded == nil)
        continue
      }
      let f = try #require(decoded)
      #expect(Int(f.sequence) == expected["sequence"]?.intValue)
      #expect(f.key.map(Int.init) == expected["key"]?.intValue)
      #expect(f.echo == expected["echo"]?.numberValue)
      #expect(f.held == expected["held"]?.numberValue)
      #expect(f.delay == expected["delay"]?.numberValue)
      let samples = try #require(expected["samples"]).decode(as: [JSONValue].self)
      #expect(f.samples.count == samples.count)
      for (entry, value) in zip(f.samples, samples) {
        #expect(Int(entry.segment) == value["segment"]?.intValue)
        #expect(entry.count == value["count"]?.intValue)
        #expect(entry.bytes == value["bytes"]?.intValue)
        #expect(entry.first == value["first"]?.numberValue)
        #expect(entry.last == value["last"]?.numberValue)
        #expect(entry.firstSent == value["firstSent"]?.numberValue)
        #expect(entry.lastSent == value["lastSent"]?.numberValue)
        #expect(entry.delay == value["delay"]?.numberValue)
        #expect(entry.idle == value["idle"]?.numberValue)
      }
      func coordinates(_ values: [RDMediaFeedback.Coordinate]) -> JSONValue {
        .array(values.map { [.int(Int($0.frame)), .int($0.block), .int($0.value)] })
      }
      #expect(coordinates(f.requests) == expected["requests"])
      #expect(coordinates(f.losses) == expected["losses"])
      #expect(f.encode() == sample.bytes)
    }
  }

  @Test func delayedParityAndSegmentWrap() throws {
    let accounting = RDMediaAccounting()
    func shard(_ n: UInt32, _ frame: UInt32, _ segment: UInt16, _ index: Int = 0, resent: Bool = false) throws
      -> RDMediaPacket.Shard
    {
      let packet = rdTestShard(
        frame: frame, sequence: n, key: false, bytes: 24, parity: 1, index: index, segment: segment,
        resent: resent, payload: Data(repeating: 0, count: 24))
      return try #require(RDMediaPacket.shard(packet))
    }
    let first = try shard(.max, .max, .max - 1)
    #expect(accounting.record(first, now: 0))
    #expect(!accounting.record(first, now: 1))
    #expect(try accounting.record(shard(0, 0, 0), now: 2))
    #expect(try accounting.record(shard(1, .max, .max, 1), now: 3))
    #expect(try accounting.record(shard(2, 0, 0, 1, resent: true), now: 5))
    #expect(try accounting.record(shard(3, 1, 0), now: 9))
    let f = accounting.report(now: 11, key: nil, requests: [])
    #expect(f.samples.map(\.segment) == [65534, 65535, 0])
    #expect(f.samples.last?.count == 3)
    #expect(f.samples.last?.bytes == 128)
    #expect(f.samples.last?.idle == 4)
    #expect(f.held == 2)
    #expect(f.delay == -10.5)
    #expect(f.losses == [.init(frame: .max, block: 0, value: 0), .init(frame: 0, block: 0, value: 1)])
    let idle = accounting.report(now: 100, key: 0, requests: [])
    #expect(idle.losses.isEmpty)
    #expect(idle.echo == nil && idle.delay == nil)
    #expect(idle.samples == f.samples)
    #expect(idle.sequence == f.sequence &+ 1)
  }

  @Test func boundLossesSamplesAndStaleEcho() throws {
    let accounting = RDMediaAccounting()
    for i in 0..<300 {
      let packet = rdTestShard(
        frame: UInt32(i), sequence: UInt32(i), key: true, bytes: 24, segment: UInt16(i),
        payload: Data(repeating: 0, count: 24))
      let shard = try #require(RDMediaPacket.shard(packet))
      #expect(accounting.record(shard, now: Double(i)))
    }
    let f = accounting.report(now: 10_300, key: nil, requests: [])
    #expect(f.losses.count == 40)
    #expect(f.losses.first?.frame == 44)
    #expect(f.echo == nil && f.held == 0)
    #expect(f.samples.map(\.segment) == [296, 297, 298, 299])
  }
}

// Only the host reads feedback. Decode here to verify both valid and rejected host fixtures.
extension RDMediaFeedback {
  static func decode(_ bytes: Data) -> Self? {
    guard (32...RDMediaLine.mtu).contains(bytes.count), bytes.first == 2 else { return nil }
    func byte(_ i: Int) -> Int { Int(bytes[bytes.startIndex + i]) }
    func short(_ i: Int) -> Int { Int(bytes.network(UInt16.self, i)) }
    func double(_ i: Int) -> Double { Double(bitPattern: bytes.network(UInt64.self, i)) }
    let flags = byte(1), segments = byte(2), wanted = byte(3), closed = byte(4)
    guard flags <= 7, byte(5) == 0, segments <= maxSamples, wanted <= maxRequests, closed <= maxLosses,
      bytes.count == 32 + 50 * segments + 6 * (wanted + closed)
    else { return nil }
    let held = short(6), key = bytes.network(UInt32.self, 12), echo = double(16), delay = double(24)
    guard held <= RDMediaPacket.maxRTT, RDMediaPacket.validTime(echo), RDMediaPacket.validTime(abs(delay)),
      flags & 1 != 0 || key == 0, flags & 2 != 0 || (echo == 0 && held == 0), flags & 4 != 0 || delay == 0
    else { return nil }
    var samples: [Sample] = []
    var offset = 32
    for _ in 0..<segments {
      let s = Sample(
        segment: bytes.network(UInt16.self, offset), count: short(offset + 2),
        bytes: Int(bytes.network(UInt32.self, offset + 4)), first: double(offset + 8), last: double(offset + 16),
        firstSent: double(offset + 24), lastSent: double(offset + 32), delay: double(offset + 40),
        idle: Double(short(offset + 48)))
      guard (1...maxPackets).contains(s.count), s.bytes >= (s.count - 1) * (RDMediaPacket.header + 1),
        s.bytes <= (s.count - 1) * RDMediaLine.mtu, RDMediaPacket.validTime(s.first),
        RDMediaPacket.validTime(s.last), s.last >= s.first, s.idle <= (s.last - s.first).rounded(),
        RDMediaPacket.validTime(s.firstSent), RDMediaPacket.validTime(s.lastSent),
        RDMediaPacket.validTime(abs(s.delay)), !samples.contains(where: { $0.segment == s.segment })
      else { return nil }
      samples.append(s)
      offset += 50
    }
    var requests: [Coordinate] = [], losses: [Coordinate] = []
    for i in 0..<(wanted + closed) {
      let block = byte(offset + 4), value = byte(offset + 5)
      let c = Coordinate(frame: bytes.network(UInt32.self, offset), block: block, value: value)
      if i < wanted {
        if block == whole {
          guard value == 0 else { return nil }
        } else {
          guard block < RDMediaPacket.maxBlocks, value == whole || value < RDMediaPacket.blockSize + 127 else {
            return nil
          }
        }
        requests.append(c)
      } else {
        guard block < RDMediaPacket.maxBlocks, value <= RDMediaPacket.blockSize + 127 else { return nil }
        losses.append(c)
      }
      offset += 6
    }
    return Self(
      sequence: bytes.network(UInt32.self, 8), key: flags & 1 == 0 ? nil : key,
      echo: flags & 2 == 0 ? nil : echo, held: Double(held), delay: flags & 4 == 0 ? nil : delay,
      samples: samples, requests: requests, losses: losses)
  }
}
