import Foundation
import Testing

@testable import YuyuKit

struct RDMediaReceiverTests {
  @Test func picturesAndConfigMatches() throws {
    struct Video: Decodable {
      let kind: String
      let seq: UInt32
      let timestampUs: UInt64
      let width, height, displayIndex: Int
      let cursorIncluded, hardwareEncoded: Bool
      let payload: Data

      func packet() throws -> RemoteDesktopVideoPacket {
        let frameKind = try #require(RemoteDesktopFrame.Kind(rawValue: kind))
        return RemoteDesktopVideoPacket(
          kind: frameKind, displayIndex: displayIndex, cursorIncluded: cursorIncluded,
          hardwareEncoded: hardwareEncoded, seq: seq, timestampUs: timestampUs,
          width: width, height: height, payload: payload)
      }
    }
    struct Picture: Decodable {
      let bytes: Data
      let config, frame: Video?
    }
    struct Match: Decodable {
      let config, frame: Video
      let matches: Bool
    }
    struct Vectors: Decodable {
      let pictures: [Picture]
      let matchesConfig: [Match]
    }
    let vectors: Vectors = try rdMediaVectors().decode()
    for p in vectors.pictures {
      let actual = RDMediaPicture.decode((Data([0, 1, 2]) + p.bytes).dropFirst(3))
      let config = try p.config?.packet()
      let frame = try p.frame?.packet()
      #expect(actual?.config == config)
      #expect(actual?.frame == frame)
    }
    for pair in vectors.matchesConfig {
      let config = try pair.config.packet()
      let frame = try pair.frame.packet()
      #expect(RDMediaPicture.matchesConfig(config, frame) == pair.matches)
    }
    var badTime = try video(bytes: 64)
    badTime[8] = 255
    #expect(RDMediaPicture.decode(badTime) == nil)
  }

  @Test func replayEveryReceiveAndTick() throws {
    struct Shown: Decodable, Equatable {
      let bytes: Data
      let captured: Double
    }
    struct Step: Decodable {
      let at: Double
      let packet: Data?
      let hidden: Bool
      let send: [Data]
      let show: [Shown]
      let waitingSince, lastReceived: Double?
    }
    struct Trace: Decodable {
      let name: String
      let steps: [Step]
    }
    let vectors = try rdMediaVectors()
    let traces = try #require(vectors["traces"]).decode(as: [Trace].self)
    #expect(traces.count >= 8)
    for trace in traces {
      let receiver = RDMediaReceiver()
      for step in trace.steps {
        var show: [Shown] = []
        var send: [Data] = []
        if let packet = step.packet {
          for picture in receiver.receive(packet, now: step.at) {
            var bytes = Data()
            if let config = picture.config { bytes.append(try RemoteDesktopBinaryCodec.encodeVideoPacket(config)) }
            bytes.append(try RemoteDesktopBinaryCodec.encodeVideoPacket(picture.frame))
            show.append(Shown(bytes: bytes, captured: picture.captured))
          }
        } else if let report = receiver.tick(now: step.at, hidden: step.hidden) {
          send.append(report)
        }
        #expect(show == step.show, "\(trace.name) at \(step.at)")
        #expect(send == step.send, "\(trace.name) at \(step.at)")
        #expect(receiver.waitingSince == step.waitingSince, "\(trace.name) at \(step.at)")
        #expect(receiver.lastReceived == step.lastReceived, "\(trace.name) at \(step.at)")
      }
    }
  }

  private func video(bytes: Int) throws -> Data {
    let packet = RemoteDesktopVideoPacket(
      kind: .key, displayIndex: 1, cursorIncluded: false, hardwareEncoded: true, seq: 2,
      timestampUs: 123, width: 640, height: 480,
      payload: Data((0..<(bytes - 24)).map { UInt8(truncatingIfNeeded: ($0 * 9) ^ ($0 >> 8)) }))
    return try RemoteDesktopBinaryCodec.encodeVideoPacket(packet)
  }

  @Test func reassembleThreeBlocksInReverseAndOnlyRequestTheMissingBlock() throws {
    let receiver = RDMediaReceiver()
    let bytes = try video(bytes: 111_111)
    // Three groups of 35 data shards, 1059 bytes each. Only the last shard is padded.
    func shard(_ i: Int) -> Data {
      var payload = Data(bytes.dropFirst(i * 1059).prefix(1059))
      payload.append(Data(repeating: 0, count: 1059 - payload.count))
      return rdTestShard(
        frame: 1, sequence: UInt32(i), key: true, bytes: bytes.count, block: i / 35, index: i % 35, payload: payload)
    }
    for i in (0..<105).reversed() where i / 35 != 1 {
      let packet = shard(i)
      #expect(receiver.receive(packet, now: 10).isEmpty)
      #expect(receiver.receive(packet, now: 20).isEmpty)
    }
    let report = try #require(receiver.tick(now: 24).flatMap(RDMediaFeedback.decode))
    #expect(report.requests == [.init(frame: 1, block: 1, value: 255)])
    var pictures: [RDMediaPicture] = []
    for i in 35..<70 { pictures += receiver.receive(shard(i), now: 30) }
    #expect(pictures.count == 1)
    let picture = try #require(pictures.first)
    #expect(try RemoteDesktopBinaryCodec.encodeVideoPacket(picture.frame) == bytes)
    #expect(receiver.waitingSince == nil)
  }

  @Test func serialWrapAndOldFrameRejection() throws {
    let receiver = RDMediaReceiver()
    let bytes = try video(bytes: 500)
    let ids: [UInt32] = [1, 0x7000_0000, 0xe000_0000, .max, 0, 1, .max]
    for (i, id) in ids.enumerated() {
      let packet = rdTestShard(
        frame: id, sequence: UInt32(i), key: true, bytes: bytes.count,
        segment: UInt16(truncatingIfNeeded: 65533 + i), payload: bytes)
      let pictures = receiver.receive(packet, now: Double(i))
      #expect(pictures.count == (i == ids.count - 1 ? 0 : 1))
    }
    let report = try #require(receiver.tick(now: 10).flatMap(RDMediaFeedback.decode))
    #expect(report.samples.map(\.segment) == [0, 1, 2, 3])
  }

  @Test func distantDeltasCannotEvictAKeyAndDuplicatesDoNotExtendItsDeadline() throws {
    let receiver = RDMediaReceiver()
    let bytes = try video(bytes: 2000)
    func shard(_ sequence: UInt32, _ index: Int, captured: Double = 10.25) -> Data {
      rdTestShard(
        frame: 1, sequence: sequence, key: true, bytes: bytes.count, index: index, captured: captured,
        payload: bytes.dropFirst(index * 1000).prefix(1000))
    }
    #expect(receiver.receive(shard(1, 0), now: 10).isEmpty)
    let distant = rdTestShard(
      frame: 0x7000_0000, sequence: 2, key: false, bytes: 24, payload: Data(repeating: 0, count: 24))
    #expect(receiver.receive(distant, now: 100).isEmpty)
    #expect(receiver.receive(shard(3, 1, captured: 11), now: 300).isEmpty)
    #expect(receiver.receive(shard(4, 0), now: 500).isEmpty)
    let before = try #require(receiver.tick(now: 660).flatMap(RDMediaFeedback.decode))
    #expect(before.key == nil)
    let after = try #require(receiver.tick(now: 701).flatMap(RDMediaFeedback.decode))
    #expect(after.key == 1)
    #expect(receiver.waitingSince == 10)
  }
}
