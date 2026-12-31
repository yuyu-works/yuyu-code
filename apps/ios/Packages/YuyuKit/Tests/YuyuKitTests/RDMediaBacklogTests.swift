import Foundation
import Testing

@testable import YuyuKit

@MainActor struct RDMediaBacklogTests {
  private func packet(
    _ peer: TestMediaPeer, frame: UInt32, wireBytes: Int, sequence: inout UInt32
  ) throws {
    var video = rdMediaFrame(frame + 1, kind: frame == 1 ? .key : .delta)
    video.payload = Data(repeating: 1, count: wireBytes - RemoteDesktopBinaryConstants.videoHeaderBytes)
    var data = try RemoteDesktopBinaryCodec.encodeVideoPacket(video)
    let shape = RDMediaPacket.layout(wireBytes)
    data.append(Data(repeating: 0, count: shape.size * shape.count - data.count))
    var line = RDMediaLine()
    for block in 0..<shape.blocks {
      for index in shape.start(block)..<shape.start(block + 1) {
        sequence += 1
        let start = index * shape.size
        let shard = rdTestShard(
          frame: frame, sequence: sequence, key: frame == 1, bytes: wireBytes, block: block,
          index: index - shape.start(block), payload: data[start..<(start + shape.size)])
        guard let packet = line.wrap(shard, now: 1) else { throw CancellationError() }
        peer.event(.packet(packet))
      }
    }
  }

  @Test(arguments: [27, 4 * 1024 * 1024])
  func fullDecoderDropsOneGenerationButKeepsControl(_ wireBytes: Int) async throws {
    let host = try RDMediaDesktop()
    defer { host.close() }
    let peer = try await host.start()
    host.holdDecode = true
    let count = wireBytes == 27 ? 12 : 2
    var sequence: UInt32 = 0
    for index in 1...count {
      try packet(peer, frame: UInt32(index), wireBytes: wireBytes, sequence: &sequence)
    }
    try await waitForMedia { host.decoding.count == count }
    #expect(host.decoding.allSatisfy { $0.isCurrent })
    #expect(!peer.closed && host.pictures.map(\.seq) == [1])
    try packet(peer, frame: UInt32(count + 1), wireBytes: 27, sequence: &sequence)
    try await host.barrier()
    try await waitForMedia { peer.closed && host.overflows == 1 }
    #expect(host.decoding.allSatisfy { !$0.isCurrent && $0.packet == nil })
    #expect(host.session.videoRoute == .direct)
    #expect(host.pictures.map(\.seq) == [1])
    host.session.send(.input(.text("still here")))
    try await waitForMedia { host.messages.last?["event"]?["text"] == "still here" }
    try peer.picture(500, frame: UInt32(count + 2))
    try await host.picture(100, kind: .delta)
    try await host.picture(101)
    try await host.picture(102, kind: .config)
    try await host.picture(103)
    try await waitForMedia { host.pictures.last?.seq == 103 }
    #expect(host.pictures.map(\.seq) == [1, 102, 103])
    #expect(host.channels == ["rd/control", "rd/video", "rd/media"])
    #expect(!host.session.isClosed)
  }

  @Test func idleTrackWithOneQueuedPictureStaysOpen() async throws {
    let host = try RDMediaDesktop()
    defer { host.close() }
    let peer = try await host.start()
    host.holdDecode = true
    try peer.picture(2)
    try await waitForMedia { host.decoding.count == 1 }
    for _ in 0..<3 {
      try peer.receive(Data([3, 0, 0, 0, 1]))
      try await host.barrier()
      try await host.time.pass(.seconds(3))
      try await host.barrier()
    }
    #expect(host.decoding.first?.isCurrent == true && host.overflows == 0 && !peer.closed)
  }

  @Test(arguments: [true, false])
  func recycledIndexCannotCompleteAnOldDecode(_ removed: Bool) async throws {
    let host = try RDMediaDesktop()
    defer { host.close() }
    let peer = try await host.start()
    let old = try #require(host.video)
    host.holdDecode = true
    try peer.picture(2)
    try await waitForMedia { host.decoding.count == 1 }
    host.holdVideo = true
    try await host.say(["type": "displays.changed", "activeDisplayIndex": 0,
      "displays": removed ? [] : [["index": 0, "id": 99]]])
    try await host.barrier()
    #expect(peer.closed && host.decoding.first?.packet == nil)
    try peer.picture(99, frame: 2)
    if removed {
      try await host.say(["type": "displays.changed", "activeDisplayIndex": 0, "displays": [["index": 0, "id": 99]]])
    }
    try await waitForMedia { host.pendingVideo != nil }
    try await old.write(RemoteDesktopBinaryCodec.encodeVideoPacket(rdMediaFrame(100)))
    try host.acceptVideo()
    try await host.picture(3)
    try await waitForMedia { host.pictures.last?.seq == 3 }
    #expect(host.pictures.map(\.seq) == [1, 3])
    #expect(host.control?.isClosed == false)
  }
}
