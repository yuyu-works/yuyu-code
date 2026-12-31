import Testing

@testable import YuyuKit

@MainActor struct RDMediaNetworkTests {
  @Test func eachNewMeteredAutoViewerCapsOnlyItsVideoStream() async throws {
    for (expensive, constrained, quality, advertised, limited) in [
      (false, false, RemoteDesktopQuality.auto, true, false), (true, false, .auto, true, true),
      (false, true, .auto, true, true),
      (true, true, .crisp, true, false), (true, true, .native, true, false), (true, false, .smooth, true, false),
      (true, true, .auto, false, false), (false, false, .auto, true, false),
    ] {
      let host = try RDMediaDesktop(
        advertised: advertised,
        params: .init(quality: quality, isExpensive: expensive, isConstrained: constrained))
      defer { host.close() }
      try await host.ready()
      #expect(host.control?.meta?["maxBitrateBps"] == nil)
      #expect(host.video?.meta?["maxBitrateBps"] == (limited ? JSONValue.int(4_000_000) : nil))
      #expect(host.channels == ["rd/control", "rd/video"])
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
