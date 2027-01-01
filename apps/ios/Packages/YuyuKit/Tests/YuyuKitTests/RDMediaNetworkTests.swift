import Testing

@testable import YuyuKit

@MainActor struct RDMediaNetworkTests {
  @Test func endingReplacedVideoKeepsAudioAndClipboardOpen() async throws {
    let host = try RDMediaDesktop(params: .init(quality: .auto, clipboard: true), expensive: true)
    defer { host.close() }
    let peer = try await host.start(sharing: true)
    let id = try #require(host.viewer.stringValue)
    let control = try #require(host.control)
    let original = try #require(host.video)
    let audio = try await host.session.openAudio(for: id)
    let clip = try await host.session.openClipboard(for: id)
    host.holdVideo = true
    host.session.send(.sessionSetQuality(.crisp))
    try await waitForMedia { host.pendingVideo != nil && peer.closed }
    try await original.end()
    try await host.barrier()
    #expect(host.session.canShareImage(on: clip) && host.session.audioPath?.viewerId == id)
    try host.acceptVideo()
    try await host.picture(2)
    try await waitForMedia { original.isClosed && host.pictures.last?.seq == 2 }
    #expect(!audio.isClosed && !clip.isClosed && host.session.canShareImage(on: clip))
    #expect(host.session.audioPath?.viewerId == id && host.endedVideo == 0)
    #expect(host.control === control && !control.isClosed)
    #expect(host.channels == ["rd/control", "rd/video", "rd/media", "rd/audio", "rd/clip", "rd/video"])
  }

  @Test func eachNewMeteredAutoViewerCapsOnlyItsVideoStream() async throws {
    let cases: [(Bool, Bool, RemoteDesktopQuality?, Bool, Bool)] = [
      (false, false, .auto, true, false), (true, false, .auto, true, true),
      (false, true, .auto, true, true),
      (false, false, nil, true, false), (true, false, nil, true, true),
      (false, true, nil, true, true), (true, true, nil, false, false),
      (true, true, .crisp, true, false), (true, true, .native, true, false), (true, false, .smooth, true, false),
      (true, true, .auto, false, false), (false, false, .auto, true, false),
    ]
    for (expensive, constrained, quality, advertised, limited) in cases {
      let host = try RDMediaDesktop(
        advertised: advertised,
        params: .init(quality: quality), expensive: expensive, constrained: constrained)
      defer { host.close() }
      try await host.ready()
      #expect(host.control?.meta?["maxBitrateBps"] == nil)
      let expected: JSONValue? = limited ? .int(4_000_000) : .none
      #expect(
        host.video?.meta?["maxBitrateBps"] == expected,
        "quality: \(String(describing: quality)), cost: \(expensive)/\(constrained)")
      #expect(host.channels == ["rd/control", "rd/video"])
    }
  }

  @Test func qualityBeforeControlAndCostDuringVideoOpenAreResampled() async throws {
    let host = try RDMediaDesktop(params: .init(quality: .crisp), expensive: true)
    defer { host.close() }
    host.holdControl = true
    host.holdVideo = true
    try await waitForMedia { host.pendingControl != nil }
    #expect(host.pendingControl?.meta?["quality"] == "crisp")
    host.session.send(.sessionSetQuality(.auto))
    try host.acceptControl()
    try await waitForMedia { host.pendingVideo != nil }
    #expect(host.pendingVideo?.meta?["maxBitrateBps"] == 4_000_000)
    // No notification between the request and reply. Admission itself must re-read the path.
    host.setCost(notify: false)
    try host.acceptVideo()
    try await waitForMedia { host.pendingVideo != nil }
    #expect(host.pendingVideo?.meta?["maxBitrateBps"] == nil)
    host.setCost(constrained: true)
    try host.acceptVideo()
    try await waitForMedia { host.pendingVideo != nil }
    #expect(host.pendingVideo?.meta?["maxBitrateBps"] == 4_000_000)
    host.session.send(.sessionSetQuality(.native))
    host.holdVideo = false
    try host.acceptVideo()
    try await waitForMedia { host.videos.count == 4 && host.lane.activeStreams == 2 }
    #expect(host.video?.meta?["maxBitrateBps"] == nil)
    #expect(host.channels.filter { $0 == "rd/control" }.count == 1)
    try await waitForMedia { host.messages.contains { $0["quality"] == "native" } }
    #expect(host.messages.filter { $0["type"] == "session.setQuality" }.map { $0["quality"] } == ["auto", "native"])
    try await host.ready()
    try await host.picture(1)
    try await waitForMedia { host.pictures.count == 1 }
  }

  @Test(arguments: [DataLaneRouteKind.direct, .lanDirect, .p2p])
  func changingLimitOnlyReplacesTheVideoPort(_ route: DataLaneRouteKind) async throws {
    let host = try RDMediaDesktop(route: route, params: .init(quality: .auto), expensive: true)
    defer { host.close() }
    let first = try await host.start()
    let control = try #require(host.control)
    let original = try #require(host.video)
    let down = RemoteDesktopViewerToHostControl.input(.key(code: "ShiftLeft", action: .down))
    let up = RemoteDesktopViewerToHostControl.input(.key(code: "ShiftLeft", action: .up))
    host.session.send(down)
    try await waitForMedia { host.messages.last?["n"] == 1 }
    host.holdVideo = true
    host.session.send(.sessionSetQuality(.crisp))
    try await waitForMedia { host.pendingVideo != nil && first.closed }
    #expect(host.pendingVideo?.meta?["maxBitrateBps"] == nil)
    // The host closes the old video while the new one still awaits acknowledgement.
    try await original.end()
    host.holdVideo = false
    try host.acceptVideo()
    try await host.picture(2)
    try await host.probe(start: 4)
    let current = try await host.openTrack(attempt: 2)
    try current.picture(3)
    try await waitForMedia { host.pictures.last?.seq == 3 }
    host.session.send(up)
    try await waitForMedia { host.messages.last?["n"] == 2 }
    #expect(host.messages.filter { $0["type"] == "input" }.compactMap { $0["event"] } == [down.json["event"], up.json["event"]].compactMap { $0 })
    #expect(host.control === control && !control.isClosed && !current.closed)
    #expect(host.endedVideo == 0)
    host.session.send(.sessionSetQuality(.native))
    host.session.send(.sessionSetQuality(.auto))
    try await waitForMedia { host.videos.count == 3 && host.video?.meta?["maxBitrateBps"] == 4_000_000 }
    host.setCost()
    try await waitForMedia { host.videos.count == 4 && host.video?.meta?["maxBitrateBps"] == nil }
    #expect(host.channels.filter { $0 == "rd/control" }.count == 1)
    #expect(host.videos.allSatisfy { $0.meta?["viewerId"] == host.viewer })
    #expect(!host.session.isClosed && !control.isClosed)
  }

  @Test func dedicatedOrLegacyViewerNeverCancelsItsOnlyVideo() async throws {
    for route in [DataLaneRouteKind.rdRelay, .direct] {
      let host = try RDMediaDesktop(route: route, advertised: route == .rdRelay, params: .init(quality: .auto), expensive: true)
      defer { host.close() }
      try await host.ready()
      host.session.send(.sessionSetQuality(.crisp))
      try await waitForMedia { host.messages.contains { $0["quality"] == "crisp" } }
      try await host.picture(1)
      try await waitForMedia { host.pictures.count == 1 }
      #expect(host.channels == ["rd/control", "rd/video"])
      #expect(host.pings.isEmpty && !host.lane.isClosed)
    }
  }

  @Test func diagnosticsFollowAcceptedPicturesAndRestoreOriginalRoute() async throws {
    for viaNode in [false, true] {
      let host = try RDMediaDesktop(route: .lanDirect, viaNode: viaNode)
      defer { host.close() }
      let peer = try await host.start()
      #expect(host.routes.isEmpty)
      try peer.picture(2)
      try await waitForMedia { host.pictures.last?.seq == 2 }
      let expected: RemoteDesktopRouteKind = viaNode ? .rdRelay : .p2p
      #expect(host.routes == [expected])
      #expect(host.session.videoRoute == expected)
      #expect(host.session.routeKind == .lanDirect)
      peer.event(.closed)
      try await waitForMedia { host.routes.count == 2 }
      #expect(host.routes == [expected, nil])
      #expect(host.session.videoRoute == .lanDirect)
    }
  }
}
