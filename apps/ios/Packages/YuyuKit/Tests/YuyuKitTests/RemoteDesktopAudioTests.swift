import Foundation
import Testing

@testable import YuyuKit

@MainActor @Suite struct RemoteDesktopAudioTests {
  private struct Vectors: Decodable {
    struct Packet: Decodable {
      let flags: UInt8
      let seq: UInt32
      let timestampUs: UInt64
      let payload: String
    }
    struct Case: Decodable {
      let name: String
      let chunks: [String]
      let packets: [Packet]
      let error: String?
    }
    let cases: [Case]
  }

  private func hex(_ text: String) throws -> Data {
    var rest = text[...]
    var bytes = Data()
    while !rest.isEmpty {
      bytes.append(try #require(UInt8(rest.prefix(2), radix: 16)))
      rest = rest.dropFirst(2)
    }
    return bytes
  }

  @Test func sharedAudioVectors() throws {
    var root = URL(fileURLWithPath: #filePath)
    for _ in 0..<7 { root.deleteLastPathComponent() }
    let file = root.appending(path: "src/shared/remote/rd-audio-vectors.json")
    let vectors = try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: file))
    #expect(!vectors.cases.isEmpty)
    for item in vectors.cases {
      var stream = RemoteDesktopAudioStreamDecoder()
      var packets: [RemoteDesktopAudioStreamDecoder.Packet] = []
      var errorCode: String?
      do {
        for chunk in item.chunks { packets += try stream.push(hex(chunk)) }
      } catch let failure as RemoteDesktopAudioStreamDecoder.Failure {
        errorCode = failure.rawValue
      }
      let expected = try item.packets.map {
        RemoteDesktopAudioStreamDecoder.Packet(
          flags: $0.flags, seq: $0.seq, timestampUs: $0.timestampUs, payload: try hex($0.payload))
      }
      #expect(packets == expected, "\(item.name)")
      #expect(errorCode == item.error, "\(item.name)")
      if item.error != nil {
        #expect(throws: RemoteDesktopAudioStreamDecoder.Failure.failed) {
          try stream.push(packet(1, 10))
        }
      }
    }
  }

  @Test func maximumPacketOneByteAtATime() throws {
    let header = try hex("010004fb00000001ffffffffffffffff")
    let payload = Data(repeating: 0xFE, count: 1_275)
    var stream = RemoteDesktopAudioStreamDecoder()
    for byte in (header + payload).dropLast() {
      let received = try stream.push(Data([byte]))
      #expect(received.isEmpty)
    }
    let last = try stream.push(payload.suffix(1))
    #expect(last == [.init(flags: 0, seq: 1, timestampUs: .max, payload: payload)])
  }

  private func packet(_ seq: UInt32, _ level: UInt8, flags: UInt8 = 0) -> Data {
    var bytes = Data([1, flags, 0, 1])
    withUnsafeBytes(of: seq.bigEndian) { bytes.append(contentsOf: $0) }
    withUnsafeBytes(of: (UInt64(seq) * 20_000).bigEndian) { bytes.append(contentsOf: $0) }
    bytes.append(level)
    return bytes
  }

  /// The payload names the level of both channels. Read in the middle, away from fades.
  @MainActor final class Sound: RemoteDesktopAudioDecoding, RemoteDesktopAudioPlaying {
    enum Failure: Error, Equatable { case decode, play }
    var failure: Failure?
    var decoded: [UInt8] = []
    var played: [[Float]] = []
    var delayRendering = false
    var pending: [[Float]] = []
    var pendingPackets: Int { pending.count }
    var resets = 0
    var stops = 0
    var levels: [Int] { played.map { Int($0[960] * 128) } }

    func decode(_ payload: Data) throws -> [Float] {
      guard failure != .decode, let level = payload.first, level != 255 else { throw Failure.decode }
      decoded.append(level)
      return Array(repeating: Float(level) / 128, count: 1_920)
    }

    func play(_ samples: [Float]) throws {
      if failure == .play { throw Failure.play }
      pending.append(samples)
      if !delayRendering { render() }
    }

    func render() {
      played.append(contentsOf: pending)
      pending.removeAll()
    }

    func discardPending() { pending.removeAll() }
    func reset() { resets += 1 }
    func stop() {
      stops += 1
      discardPending()
    }
  }

  @Test func waitsForSixtyMillisecondsAndStaysIdleWithoutPackets() throws {
    let sound = Sound()
    let buffer = RemoteDesktopAudioBuffer(decoder: sound, player: sound)
    for _ in 0..<100 { try buffer.tick() }
    let packets = packet(0, 10) + packet(1, 20) + packet(2, 30)
    try buffer.receive(packets.dropLast(), atMs: 0)
    try buffer.tick()
    #expect(sound.played.isEmpty)
    try buffer.receive(packets.suffix(1), atMs: 20)
    try buffer.tick()
    #expect(sound.levels == [10])
    for _ in 0..<100 { try buffer.tick() }
    #expect(sound.levels == [10, 20, 30])
    #expect(sound.stops == 0)
    #expect(sound.played.allSatisfy { $0.count == 1_920 })
  }

  @Test(arguments: [false, true])
  func unstartedOutputCountsTowardTwoHundredMilliseconds(afterUnderrun: Bool) throws {
    let sound = Sound()
    sound.delayRendering = true
    let buffer = RemoteDesktopAudioBuffer(decoder: sound, player: sound)
    try buffer.receive(packet(0, 0) + packet(1, 10) + packet(2, 20), atMs: 0)
    let pending = afterUnderrun ? 3 : 1
    for _ in 0..<pending { try buffer.tick() }
    #expect(sound.pending.count == pending)
    for seq in 3...11 {
      try buffer.receive(packet(UInt32(seq), UInt8(seq * 10)), atMs: afterUnderrun ? 300 : 20)
      #expect(buffer.bufferedFrames + sound.pending.count <= 10)
    }
    #expect(buffer.bufferedFrames == 10 - pending)
    sound.render()
    sound.delayRendering = false
    for _ in pending..<10 { try buffer.tick() }
    let first = afterUnderrun ? [0, 10, 20] : [0, 30, 40]
    #expect(sound.levels == first + [50, 60, 70, 80, 90, 100, 110])
  }

  @Test func delayedPacketsRaiseTheTargetButNeverPastTwoHundredMilliseconds() throws {
    let sound = Sound()
    let buffer = RemoteDesktopAudioBuffer(decoder: sound, player: sound)
    try buffer.receive(packet(0, 10), atMs: 0)
    for n in 1...8 {
      try buffer.receive(packet(UInt32(n), 20), atMs: 300 + Int64(n * 20))
      try buffer.tick()
    }
    #expect(sound.played.isEmpty)
    try buffer.receive(packet(9, 30), atMs: 480)
    try buffer.tick()
    #expect(sound.levels == [10])
    for n in 10...29 {
      try buffer.receive(packet(UInt32(n), UInt8(n)), atMs: 500)
    }
    for _ in 0..<30 { try buffer.tick() }
    #expect(sound.levels == [10] + Array(20...29))
  }

  @Test func anUnderrunPrimesAgainAtTheHigherTarget() throws {
    let sound = Sound()
    let buffer = RemoteDesktopAudioBuffer(decoder: sound, player: sound)
    for n in 0...2 {
      try buffer.receive(packet(UInt32(n), 10), atMs: Int64(n * 20))
    }
    for _ in 0..<3 { try buffer.tick() }
    // Packet 3 arrived 60 ms late. Keep six packets ready on this restart.
    for n in 3...7 {
      try buffer.receive(packet(UInt32(n), 20), atMs: Int64(n * 20 + 60))
      try buffer.tick()
    }
    #expect(sound.levels == [10, 10, 10])
    try buffer.receive(packet(8, 30), atMs: 220)
    try buffer.tick()
    #expect(sound.levels == [10, 10, 10, 20])
  }

  @Test func catchesUpOneQuietFrameAtATimeWithoutChangingLoudFrames() throws {
    let sound = Sound()
    let buffer = RemoteDesktopAudioBuffer(decoder: sound, player: sound)
    for (n, level) in [10, 0, 20, 0, 30, 40].enumerated() {
      try buffer.receive(packet(UInt32(n), UInt8(level)), atMs: Int64(n * 20))
    }
    for _ in 0..<6 { try buffer.tick() }
    #expect(sound.decoded == [10, 0, 20, 0, 30, 40])
    #expect(sound.levels == [10, 20, 0, 30, 40])
  }

  @Test func fillsLossWithSilenceAndSoftensBothEdges() throws {
    let sound = Sound()
    let buffer = RemoteDesktopAudioBuffer(decoder: sound, player: sound)
    try buffer.receive(packet(0, 80), atMs: 0)
    try buffer.receive(packet(2, 80), atMs: 40)
    for _ in 0..<3 { try buffer.tick() }
    #expect(sound.levels == [80, 0, 80])
    #expect(sound.decoded == [80, 80])
    try #require(sound.played.count == 3)
    #expect(sound.played[1].allSatisfy { $0 == 0 })
    #expect(sound.played[0].suffix(2).allSatisfy { $0 == 0 })
    #expect(sound.played[2].prefix(2).allSatisfy { $0 == 0 })
  }

  @Test func sequenceWrapAndUnknownFlagsDoNotInterruptPlayback() throws {
    let sound = Sound()
    let buffer = RemoteDesktopAudioBuffer(decoder: sound, player: sound)
    try buffer.receive(packet(.max, 10) + packet(0, 20, flags: 128), atMs: 0)
    try buffer.receive(packet(.max, 90) + packet(0, 90) + packet(1, 30), atMs: 20)
    for _ in 0..<3 { try buffer.tick() }
    #expect(sound.levels == [10, 20, 30])
    #expect(sound.resets == 0)
  }

  @Test func discontinuityDiscardsOldSoundAndPrimesAgain() throws {
    let sound = Sound()
    let buffer = RemoteDesktopAudioBuffer(decoder: sound, player: sound)
    try buffer.receive(packet(8, 10) + packet(9, 20) + packet(10, 30), atMs: 0)
    try buffer.tick()
    try buffer.receive(packet(0, 40, flags: 129) + packet(1, 50), atMs: 60_000)
    try buffer.tick()
    #expect(sound.levels == [10])
    #expect(sound.resets == 1)
    try buffer.receive(packet(2, 60), atMs: 60_020)
    for _ in 0..<3 { try buffer.tick() }
    #expect(sound.levels == [10, 40, 50, 60])
  }

  @Test func discontinuityDropsScheduledSoundAndKeepsTheSplitPacket() throws {
    let sound = Sound()
    sound.delayRendering = true
    let buffer = RemoteDesktopAudioBuffer(decoder: sound, player: sound)
    try buffer.receive(packet(0, 10) + packet(1, 20) + packet(2, 30), atMs: 0)
    try buffer.tick()
    #expect(sound.pending.count == 1)
    let fifth = packet(5, 60)
    try buffer.receive(packet(3, 40, flags: 1) + packet(4, 50) + fifth.prefix(9), atMs: 20)
    try buffer.tick()
    sound.render()
    #expect(sound.played.isEmpty && sound.stops == 0)
    try buffer.receive(fifth.dropFirst(9), atMs: 40)
    for _ in 0..<3 { try buffer.tick() }
    sound.render()
    #expect(sound.levels == [40, 50, 60])
  }

  @Test(arguments: [true, false])
  func onlyDecodesTheLastSegmentEvenWhenItsPayloadIsSplit(split: Bool) throws {
    let sound = Sound()
    let buffer = RemoteDesktopAudioBuffer(decoder: sound, player: sound)
    // 255 throws if the obsolete packet reaches the decoder.
    let old = packet(0, 10) + packet(1, 255, flags: 1) + packet(2, 30)
    let fresh = packet(3, 40, flags: 129) + packet(4, 50) + packet(5, 60)
    let count = split ? 16 : fresh.count
    try buffer.receive(old + fresh.prefix(count), atMs: 0)
    try buffer.receive(fresh.dropFirst(count), atMs: 20)
    for _ in 0..<3 { try buffer.tick() }
    #expect(sound.decoded == [40, 50, 60] && sound.resets == 1)
    #expect(sound.levels == [40, 50, 60])
  }

  @Test func invalidHeaderBeforeDiscontinuityStillFailsTheStream() throws {
    let sound = Sound()
    let buffer = RemoteDesktopAudioBuffer(decoder: sound, player: sound)
    let bad = packet(0, 10) + Data(repeating: 0, count: 16) + packet(2, 30, flags: 1)
    #expect(throws: RemoteDesktopAudioStreamDecoder.Failure.failed) { try buffer.receive(bad, atMs: 0) }
    #expect(sound.decoded.isEmpty && sound.resets == 0)
  }

  @Test func rendererFinishesOnlyThePacketAlreadyInProgress() throws {
    var queue = RemoteDesktopAudioRenderQueue()
    for level in 1...5 {
      let queued = queue.enqueue(Array(repeating: Float(level), count: 1_920))
      try #require(queued)
    }
    let full = queue.enqueue(Array(repeating: 6, count: 1_920))
    #expect(!full)
    #expect(queue.pendingPackets == 5)
    var heard: [Float] = []
    // Cross a packet boundary, leaving 720 stereo frames of packet 2.
    _ = queue.render(1_200) { _, left, _ in heard.append(left) }
    #expect(queue.pendingPackets == 3)
    queue.discardPending()
    #expect(queue.pendingPackets == 0)
    let queued = queue.enqueue(Array(repeating: 7, count: 1_920))
    try #require(queued)
    let written = queue.render(2_000) { _, _, right in heard.append(right) }
    #expect(written == 720 + 960)
    #expect(heard == [Float(1), 2, 7].flatMap { Array(repeating: $0, count: 960) })
    let next = queue.enqueue(Array(repeating: 8, count: 1_920))
    try #require(next)
    queue.discardPending()
    let empty = queue.render(960) { _, _, _ in Issue.record("Played a discarded packet") }
    #expect(empty == 0)
  }

  @Test func resetDropsSplitPacketsAndStopsThePlayer() throws {
    let sound = Sound()
    let buffer = RemoteDesktopAudioBuffer(decoder: sound, player: sound)
    let bytes = packet(0, 10) + packet(1, 20) + packet(2, 30)
    try buffer.receive(bytes + packet(3, 40).prefix(5), atMs: 0)
    try buffer.tick()
    buffer.reset()
    try buffer.tick()
    #expect(sound.stops == 1)
    #expect(sound.resets == 1)
    try buffer.receive(bytes, atMs: 40)
    for _ in 0..<3 { try buffer.tick() }
    #expect(sound.levels == [10, 10, 20, 30])
  }

  @Test func malformedAudioAndDeviceFailuresReachTheListener() throws {
    let sound = Sound()
    let buffer = RemoteDesktopAudioBuffer(decoder: sound, player: sound)
    let bytes = packet(0, 10) + packet(1, 20) + packet(2, 30)
    #expect(throws: RemoteDesktopAudioStreamDecoder.Failure.failed) {
      try buffer.receive(bytes + Data(repeating: 0, count: 16), atMs: 0)
    }
    try buffer.tick()
    #expect(sound.played.isEmpty)
    buffer.reset()
    sound.failure = .decode
    #expect(throws: Sound.Failure.decode) { try buffer.receive(bytes, atMs: 0) }
    buffer.reset()
    sound.failure = .play
    try buffer.receive(bytes, atMs: 0)
    #expect(throws: Sound.Failure.play) { try buffer.tick() }
    #expect(sound.played.isEmpty)
  }
}
