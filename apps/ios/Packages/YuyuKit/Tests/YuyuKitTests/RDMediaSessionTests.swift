import Foundation
import Testing

@testable import YuyuKit

@MainActor struct RDMediaSessionTests {
  @Test func onlyAnnouncedDirectAndPunchPathsOfferMedia() async throws {
    for (route, advertised, native, allowed) in [
      (DataLaneRouteKind.lanDirect, true, true, true), (.direct, true, true, true), (.p2p, true, true, true),
      (.ownRelay, true, true, false), (.officialRelay, true, true, false), (.ssh, true, true, false),
      (.direct, false, true, false), (.direct, true, false, false),
      (.rdRelay, true, true, true), (.rdRelay, false, true, false),
    ] {
      let host = try RDMediaDesktop(route: route, advertised: advertised, native: native)
      defer { host.close() }
      try await host.ready()
      try await host.picture(1)
      try await waitForMedia { host.pictures.count == 1 }
      let flag: JSONValue? = allowed ? true : nil
      #expect(host.control?.meta?["media"] == flag)
      #expect(host.video?.meta?["media"] == flag)
      if allowed {
        try await host.probe()
        _ = try await host.openTrack()
        #expect(host.channels == ["rd/control", "rd/video", "rd/media"])
      } else {
        let input = RemoteDesktopViewerToHostControl.input(.key(code: "Tab", action: .press))
        host.session.send(input)
        try await waitForMedia { host.messages.contains(input.json) }
        #expect(host.pings.isEmpty)
        #expect(host.channels == ["rd/control", "rd/video"])
        #expect(host.video?.meta == ["viewerId": host.viewer])
      }
    }
  }

  @Test func onlyMatchingReadyAndFirstPictureCanStartProbes() async throws {
    let host = try RDMediaDesktop()
    defer { host.close() }
    try await host.ready(codec: nil)
    try await host.picture(1)
    try await waitForMedia { host.pictures.count == 1 }
    try await host.ready(codec: "jpeg")
    try await host.ready(rate: false)
    try await host.ready(id: "stale")
    try await host.barrier()
    #expect(host.pings.isEmpty)
    try await host.ready()
    try await host.say(["type": "session.pong", "id": -123])
    try await host.probe(rtts: [60, 24, 100])
    host.time.skip(.seconds(5))
    try await host.barrier()
    #expect(host.media.isEmpty)
    #expect(host.pings == [-1, -2, -3])
    #expect(!host.controls.contains { if case .sessionPong(let id, _, _) = $0 { id < 0 } else { false } })
  }

  @Test func trackOpeningDoesNotSwitchBeforeAcceptedPicture() async throws {
    let host = try RDMediaDesktop()
    defer { host.close() }
    try await host.ready()
    #expect(host.pings.isEmpty)
    try await host.picture(1)
    try await host.probe()
    let peer = try await host.openTrack(open: false)
    try peer.picture(2)
    try await host.picture(2, kind: .delta)
    try await waitForMedia { host.pictures.count == 2 }
    #expect(host.pictures.last?.kind == .delta)
    #expect(peer.sent.isEmpty)
    peer.event(.open)
    try await waitForMedia { !peer.sent.isEmpty }
    try peer.picture(1)
    host.session.send(.videoAck(seq: 2, recvAtUs: 10, bytes: 27))
    try await waitForMedia { host.acks.count == 1 }
    #expect(host.acks.first?["bytes"] == 27)
    #expect(host.session.videoRoute == .direct)
    try peer.picture(3, frame: 2)
    try await waitForMedia { host.pictures.last?.seq == 3 }
    #expect(host.session.videoRoute == .p2p)
    #expect(host.session.routeKind == .direct)
    try await host.picture(4, kind: .delta)
    try peer.picture(5, frame: 3, kind: .delta)
    try await waitForMedia { host.pictures.last?.seq == 5 }
    #expect(host.pictures.map(\.seq) == [1, 2, 3, 5])
    #expect(!peer.usedMain)
  }

  @Test func losingAllProbeRepliesStillTriesOneTrack() async throws {
    let host = try RDMediaDesktop()
    defer { host.close() }
    try await host.ready()
    try await host.picture(1)
    for n in 1...3 {
      try await waitForMedia { host.pings.count == n && host.time.isSlept }
      try await host.say(["type": "session.pong", "id": .int(-100 - n)])
      try await host.barrier()
      try await host.time.pass(.seconds(2))
      if n < 3 { try await host.time.pass(.milliseconds(200)) }
    }
    _ = try await host.openTrack()
    #expect(host.pings == [-1, -2, -3])
  }
}
