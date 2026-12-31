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

  @Test func lockRetiresPendingMediaAndRejectsLatePicturesOnBothRoutes() async throws {
    let host = try RDMediaDesktop()
    defer { host.close() }
    let peer = try await host.start()
    host.holdDecode = true
    try peer.picture(40, frame: 1)
    try await waitForMedia { host.decoding.count == 1 }
    let pending = try #require(host.decoding.first)
    let count = host.controls.count
    try await host.say(["type": "notice", "code": "screen_locked", "afterSeq": 42])
    try await waitForMedia { host.controls.count > count }
    #expect(!pending.isCurrent)
    host.holdDecode = false
    try peer.picture(41, frame: 2)
    try await host.picture(42)
    try await waitForMedia { host.acks.contains { $0["seq"] == 42 } }
    try peer.picture(43, frame: 3)
    try await waitForMedia { host.pictures.last?.seq == 43 }
    #expect(host.pictures.map(\.seq) == [1, 43])
    #expect(!peer.closed && host.session.videoRoute == .p2p)
    peer.event(.closed)
    try await waitForMedia { host.session.videoRoute == .direct }
    try await host.picture(44, kind: .config)
    try await host.picture(45)
    try await waitForMedia { host.pictures.last?.seq == 45 }
    #expect(host.pictures.map(\.seq) == [1, 43, 44, 45])
  }

  @Test(arguments: [false, true])
  func lockAndSleepKeepTheReliableWakeSignal(lockFirst: Bool) async throws {
    let host = try RDMediaDesktop()
    defer { host.close() }
    try await host.ready()
    try await host.picture(1)
    try await waitForMedia { host.pictures.count == 1 }
    let lock: JSONValue = ["type": "notice", "code": "screen_locked", "afterSeq": 2]
    let sleep: JSONValue = ["type": "notice", "code": "display_asleep"]
    try await host.say(lockFirst ? lock : sleep)
    try await host.say(lockFirst ? sleep : lock)
    try await host.barrier()
    try await host.picture(2)
    try await host.picture(3, kind: .delta)
    try await host.picture(4)
    try await waitForMedia { host.pictures.last?.seq == 4 }
    #expect(host.pictures.map(\.seq) == [1, 3, 4])
    #expect(host.pictures[1].kind == .delta)
  }

  @Test func repairingAGapDeliversFortyWaitingPicturesInOrder() async throws {
    let host = try RDMediaDesktop()
    defer { host.close() }
    let peer = try await host.start()
    try peer.picture(2)
    try await waitForMedia { host.pictures.last?.seq == 2 }
    host.holdDecode = true
    for frame: UInt32 in 3...42 { try peer.picture(frame + 1, frame: frame, kind: .delta) }
    try await host.barrier()
    #expect(host.decoding.isEmpty && !peer.closed)
    try peer.picture(3, frame: 2, kind: .delta)
    try await waitForMedia { host.decoding.count == 41 }
    let received = host.decoding.compactMap { job in
      defer { job.finish() }
      return job.packet?.seq
    }
    #expect(received == Array(UInt32(3)...43))
    #expect(host.overflows == 0 && !peer.closed && host.session.videoRoute == .p2p)
  }

  @Test(arguments: [27, 4 * 1024 * 1024])
  func fullDecoderDropsOneGenerationButKeepsControl(_ wireBytes: Int) async throws {
    let host = try RDMediaDesktop()
    defer { host.close() }
    let peer = try await host.start()
    host.holdDecode = true
    let count = wireBytes == 27 ? 64 : 2
    let control = try #require(host.control)
    host.session.send(.input(.key(code: "ShiftLeft", action: .down)))
    var sequence: UInt32 = 0
    for index in 1...count {
      try packet(peer, frame: UInt32(index), wireBytes: wireBytes, sequence: &sequence)
    }
    try await waitForMedia { host.decoding.count == count }
    if count == 2 {
      for _ in 0..<4 {
        try peer.receive(Data([3, 0, 0, 0, 2]))
        try await host.barrier()
        let previous = peer.sent.count
        host.time.skip(.milliseconds(2500))
        try await waitForMedia { peer.sent.count > previous && host.time.isSlept }
      }
    }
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
    try await host.picture(1, kind: .config)
    try await host.picture(2)
    try await host.picture(100, kind: .delta)
    try await host.picture(101)
    try await host.picture(102, kind: .config)
    try await host.picture(103)
    try await waitForMedia { host.pictures.last?.seq == 103 }
    #expect(host.pictures.map(\.seq) == [1, 102, 103])
    try await waitForMedia { host.time.isSlept && host.acks.count >= 5 }
    #expect(host.acks.compactMap { $0["seq"]?.intValue } == [1, 2, 100, 101, 102])
    #expect(host.acks.allSatisfy { $0["decodeMs"] == nil })
    host.session.send(.input(.key(code: "ShiftLeft", action: .up)))
    try await waitForMedia { host.messages.contains { $0["event"]?["action"] == "up" } }
    let delay = count == 2 ? 3000 : 30_000
    host.time.skip(.milliseconds(delay - 1))
    try await host.barrier()
    #expect(host.channels == ["rd/control", "rd/video", "rd/media"] && host.pings.count == 3)
    host.time.skip(.milliseconds(1))
    _ = try await host.openTrack(attempt: 2)
    #expect(host.overflows == 1 && host.control === control && !control.isClosed)
    #expect(host.messages.compactMap { $0["event"]?["action"]?.stringValue } == ["down", "up"])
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

  @Test func lateDisplayMetadataAndSleepKeepTheSameVideoPort() async throws {
    let host = try RDMediaDesktop()
    defer { host.close() }
    try await waitForMedia { host.video != nil }
    let original = try #require(host.video)
    try await host.say(["type": "session.ready", "viewerId": host.viewer, "mode": "control"])
    try await host.barrier()
    try await host.picture(1)
    try await waitForMedia { host.pictures.last?.seq == 1 }
    host.holdVideo = true
    try await host.say(["type": "displays.changed", "activeDisplayIndex": 0, "displays": [["id": 5, "index": 0]]])
    try await host.say(["type": "notice", "code": "display_asleep", "message": "asleep"])
    try await host.say(["type": "notice", "code": "display_ready", "message": "ready"])
    try await host.barrier()
    try await host.picture(1)
    try await host.picture(2)
    try await waitForMedia { host.pictures.last?.seq == 2 && host.acks.count == 1 }
    #expect(host.pictures.map(\.seq) == [1, 2] && host.acks.first?["seq"] == 1)
    #expect(host.pendingVideo == nil && host.video === original && !original.isClosed)
  }

  @Test(arguments: [false, true])
  func reliableWakeDeltasRequestOneKeyframe(stale: Bool) async throws {
    let host = try RDMediaDesktop()
    defer { host.close() }
    try await host.ready()
    try await host.picture(20_000)
    try await host.probe(rtts: [24, 50, 100])
    #expect(!host.session.legacyVideo && host.media.isEmpty)
    let original = try #require(host.video)
    let time = DesktopClock()
    let recovery = RemoteDesktopKeyframeRecovery(clock: time.clock)
    var screen = RemoteDesktopDisplaySwitch()
    var gate = RemoteDesktopFrameGate()
    func request(_ delay: Duration?) {
      recovery.request(binary: true, retryAfter: delay, stillWaiting: { screen.needsPicture },
        send: { host.session.send(.videoRequestKeyframe) })
    }
    func receive(_ packet: RemoteDesktopVideoPacket) -> RemoteDesktopFrameGate.Step? {
      let job = gate.receive(packet.asFrame(viewerId: "viewer"), display: screen, showingJPEG: false,
        atUs: Int64(time.now / .microseconds(1)), requestKeyframe: { request($0) })
      if job?.step == .skip { request(nil) }
      return job?.step
    }
    _ = screen.receive(try #require(host.controls.first), foreground: true)
    time.skip(.milliseconds(120))
    let initial = receive(try #require(host.pictures.first))
    try #require(initial == .decode)
    screen.rendered()
    let count = host.controls.count
    time.skip(.milliseconds(40))
    try await host.say(["type": "notice", "code": "display_asleep", "message": "asleep"])
    try await waitForMedia { host.controls.count > count }
    let loss = screen.receive(host.controls[count], foreground: true, atUs: 160_000)
    try #require(loss.lostPicture && !loss.armWatchdog)
    gate.lost()
    time.skip(.milliseconds(40))
    // The fixture uses the sequence as capture time. The cutoff is 60,000 on the host clock.
    let first: UInt32 = stale ? 50_000 : 70_000
    for seq in first..<(first + 5) { try await host.picture(seq, kind: .delta) }
    try await waitForMedia { host.pictures.count + host.acks.count == 6 }
    try #require(host.pictures.dropFirst().map(\.seq) == Array(first..<(first + 5)))
    let expected: RemoteDesktopFrameGate.Step? = stale ? nil : .skip
    for packet in host.pictures.dropFirst() {
      let step = receive(packet)
      #expect(step == expected)
    }
    #expect(screen.needsPicture && gate.waitingForKey && recovery.isPending == stale)
    try await waitForMedia { host.messages.contains { $0["type"] == "video.requestKeyframe" } }
    time.skip(.milliseconds(10))
    try await host.picture(90_000)
    try await waitForMedia { host.pictures.last?.seq == 90_000 }
    let reply = receive(try #require(host.pictures.last))
    try #require(reply == .decode)
    screen.rendered()
    time.skip(.seconds(1))
    try await waitForMedia { !recovery.isPending }
    host.session.send(.sessionPing(id: 99, sentAtMs: 0))
    try await waitForMedia { host.pings.last == 99 }
    #expect(host.messages.filter { $0["type"] == "video.requestKeyframe" }.count == 1)
    #expect(!screen.needsPicture && host.video === original && host.media.isEmpty && host.acks.isEmpty)
  }

  @Test func sleepAfterMediaRejectsReliableDeltasUntilTheNextKeyframe() async throws {
    let host = try RDMediaDesktop()
    defer { host.close() }
    let peer = try await host.start()
    try peer.picture(2)
    try await waitForMedia { host.pictures.last?.seq == 2 }
    let original = try #require(host.video)
    try await host.say(["type": "notice", "code": "display_asleep", "message": "asleep"])
    try await host.barrier()
    try await waitForMedia { peer.closed }
    for seq: UInt32 in 3...7 { try await host.picture(seq, kind: .delta) }
    try await waitForMedia { host.acks.count + host.pictures.count == 7 }
    #expect(host.pictures.map(\.seq) == [1, 2])
    #expect(host.acks.compactMap { $0["seq"]?.intValue } == Array(3...7))
    try await host.picture(8, kind: .config)
    try await host.picture(9)
    try await host.picture(10, kind: .delta)
    try await waitForMedia { host.pictures.last?.seq == 10 }
    #expect(host.pictures.map(\.seq) == [1, 2, 8, 9, 10])
    #expect(host.video === original && host.session.videoRoute == .direct)
  }

  @Test(arguments: [true, false])
  func legacyVideoKeepsPlayingUntilTheRemainingDisplayIsSelected(metadata: Bool) async throws {
    let host = try RDMediaDesktop(advertised: false)
    defer { host.close() }
    try await waitForMedia { host.video != nil }
    var screen = RemoteDesktopDisplaySwitch()
    var gate = RemoteDesktopFrameGate()
    var ready: JSONObject = ["type": "session.ready", "viewerId": host.viewer, "activeDisplayIndex": 1]
    if metadata { ready["displays"] = [["index": 0, "id": 10], ["index": 1, "id": 11]] }
    try await host.say(.object(ready))
    try await waitForMedia { host.controls.count == 1 }
    _ = screen.receive(host.controls[0], foreground: true, legacyVideo: host.session.legacyVideo)
    @MainActor func receive(_ seq: UInt32, _ display: Int, _ kind: RemoteDesktopFrame.Kind) async throws
      -> RemoteDesktopFrameGate.Job?
    {
      try await host.picture(seq, kind: kind, display: display)
      try await waitForMedia { host.pictures.last?.seq == seq }
      let packet = try #require(host.pictures.last)
      return gate.receive(packet.asFrame(viewerId: "viewer"), display: screen, showingJPEG: false)
    }
    let first = try await receive(1, 1, .key)
    try #require(first?.step == .decode)
    screen.rendered()
    try await host.say(["type": "displays.changed", "activeDisplayIndex": 1, "displays": [["index": 0, "id": 10]]])
    try await waitForMedia { host.controls.count == 2 }
    let change = screen.receive(host.controls[1], foreground: true, legacyVideo: host.session.legacyVideo)
    #expect(change.select == nil && !change.clearPicture && !screen.needsPicture && !screen.missing)
    host.time.skip(.seconds(60))
    let next = try await receive(2, 1, .delta)
    #expect(next?.step == .decode && screen.canSwitchDisplay)
    let choice = try #require(screen.displays.first { $0.index != screen.activeIndex })
    screen.begin(index: choice.index)
    gate.lost()
    host.session.send(.sessionSelectDisplay(displayIndex: choice.index))
    try await waitForMedia { host.messages.last?["type"] == "session.selectDisplay" }
    let stale = try await receive(3, 1, .key)
    let selected = try await receive(4, 0, .key)
    #expect(stale == nil && selected?.step == .decode)
    #expect(host.messages.filter { $0["type"] == "session.selectDisplay" }.map { $0["displayIndex"] } == [0])
    screen.rendered()
    #expect(!screen.canSwitchDisplay && screen.shown?.id == 10)
    let partial = RemoteDesktopEvent.displays(viewerId: "viewer", displays: [
      .init(id: 11, index: 1, name: "", width: 640, height: 480)
    ], activeDisplayIndex: 0)
    let rpc = screen.receive(partial, foreground: true)
    #expect(!rpc.clearPicture && rpc.select == nil && screen.canSwitchDisplay)
    var reused = screen
    let replacement = RemoteDesktopEvent.displays(viewerId: "viewer", displays: [
      .init(id: 20, index: 0, name: "", width: 640, height: 480)
    ], activeDisplayIndex: 0)
    let swap = reused.receive(replacement, foreground: true, atUs: 300_000)
    #expect(swap.clearPicture && reused.lostAtUs == 300_000)
    let empty = screen.receive(.displays(viewerId: "viewer", displays: [], activeDisplayIndex: 0), foreground: true)
    #expect(empty.clearPicture && screen.missing && !screen.canSwitchDisplay)
  }

  @Test(arguments: ["session.ready", "displays.changed"], [24, 25])
  func replacingAnUnpluggedDisplayRenewsOnlyVideo(_ type: String, rtt: Int) async throws {
    let host = try RDMediaDesktop()
    defer { host.close() }
    try await host.ready()
    try await host.say(["type": "displays.changed", "activeDisplayIndex": 1, "displays": [["id": 11, "index": 1]]])
    try await host.barrier()
    try await host.picture(90, display: 1)
    try await host.probe(rtts: [rtt, 50, 100])
    if rtt == 25 { _ = try await host.openTrack() }
    let control = try #require(host.control)
    let old = try #require(host.video)
    host.session.send(.input(.key(code: "ShiftLeft", action: .down)))
    host.holdVideo = true
    try await host.say(["type": "displays.changed", "activeDisplayIndex": 1, "displays": []])
    try await host.barrier()
    // An index alone is not a new display list, even after the normal first-frame deadline.
    host.time.skip(.seconds(16))
    try await host.say(["type": "session.ready", "viewerId": host.viewer, "activeDisplayIndex": 0,
      "codec": "h264", "mode": "control", "capabilities": ["video.rate"]])
    try await host.barrier()
    for seq: UInt32 in 91...94 { try await host.picture(seq, display: 1) }
    try await waitForMedia { host.acks.count == 4 }
    #expect(host.acks.compactMap { $0["seq"]?.intValue } == Array(91...94))
    #expect(host.acks.allSatisfy { $0["bytes"] == 27 && $0["recvAtUs"] != nil && $0["decodeMs"] == nil })
    #expect(host.pendingVideo == nil && host.pictures.map(\.seq) == [90] && host.pings.count == 3)
    let restored: JSONValue = ["type": .string(type), "viewerId": host.viewer, "activeDisplayIndex": 0,
      "displays": [["id": 22, "index": 0]], "codec": "h264", "mode": "control", "capabilities": ["video.rate"]]
    try await host.say(restored)
    try await host.say(restored)
    try await host.barrier()
    try await waitForMedia { host.pendingVideo != nil }
    try host.peers.first?.picture(150)
    try await old.write(RemoteDesktopBinaryCodec.encodeVideoPacket(rdMediaFrame(151)))
    try await waitForMedia { host.acks.last?["seq"] == 151 }
    try host.acceptVideo()
    try await host.picture(1, kind: .config)
    try await host.picture(2)
    try await waitForMedia { host.pictures.last?.seq == 2 && old.isClosed }
    host.session.send(.input(.key(code: "ShiftLeft", action: .up)))
    try await waitForMedia { host.messages.contains { $0["event"]?["action"] == "up" } }
    #expect(host.pictures.map(\.seq) == [90, 1, 2])
    #expect(host.channels.filter { $0 == "rd/video" }.count == 2 && host.pendingVideo == nil)
    #expect(host.control === control && !control.isClosed && host.endedVideo == 0)
    #expect(host.messages.compactMap { $0["event"]?["action"]?.stringValue } == ["down", "up"])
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
